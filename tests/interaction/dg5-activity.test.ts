/**
 * GTP DG5 pure rules: WP1 pause structure and ledger category; WP4 activity structure,
 * evaluation per input type and pattern, academic validation (key, leak, MATH limits);
 * WP2 timer state (start, extend, pause, expire, persist/restore, expiry release); WP5
 * feedback with its evidence class; WP6 recognition (five states + timeout + replay);
 * WP7-T1 explicit-event adaptation (neutral on weak evidence).
 */
import { describe, expect, it } from 'vitest';

import type { ActivityAction } from '@openmaic/dsl';

import {
  academicActivityFindings,
  activityGuardTexts,
  activityKeyEvaluable,
  activityStructureProblems,
  assessActivityKey,
  ungradedActivity,
  evaluateActivityResponse,
  mathPauseFinding,
  pauseStructureProblems,
} from '@/lib/interaction/activity';
import {
  canExtend,
  expiryRelease,
  openNextHelpRung,
  outcomeClassOf,
  persistableActivityState,
  reduceActivity,
  remainingMs,
  restoreActivityState,
  startActivity,
  wasAssisted,
} from '@/lib/interaction/activity-runtime';
import { adaptAfterActivity } from '@/lib/interaction/adaptation';
import { DG5_ROUTE_MAP, feedbackFor, recognitionFor } from '@/lib/interaction/feedback';
import { buildDurationLedger } from '@/lib/server/teaching-package/duration-ledger';

const act = (overrides: Partial<ActivityAction> = {}): ActivityAction => ({
  id: 'a1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5' },
  ...overrides,
});

const choice = (overrides: Partial<ActivityAction> = {}): ActivityAction =>
  act({
    pattern: 'decision_making',
    inputType: 'choice',
    options: [
      { label: 'التبخر', value: 'A' },
      { label: 'التكثف', value: 'B' },
    ],
    key: { kind: 'choice', values: ['B'] },
    prompt: 'أي عملية تحدث عند تبريد البخار؟',
    ...overrides,
  });

describe('WP1 — pause structure and the ledger category (DEC-02 a)', () => {
  it('accepts each purpose; refuses an automatic pause with no interval', () => {
    for (const purpose of [
      'thinking',
      'processing',
      'observation',
      'emphasis',
      'suspense',
      'transition',
      'reflection',
    ]) {
      expect(pauseStructureProblems({ purpose, resume: 'auto', durationMs: 2000 })).toEqual([]);
    }
    expect(pauseStructureProblems({ purpose: 'thinking', resume: 'auto' })[0]!.path).toBe(
      '/durationMs',
    );
    expect(pauseStructureProblems({ purpose: 'nap', resume: 'learner' })[0]!.path).toBe('/purpose');
    expect(pauseStructureProblems({ purpose: 'thinking', resume: 'learner' })).toEqual([]);
  });

  it('counts automatic pauses as authored time; learner pauses never', () => {
    const ledger = buildDurationLedger({
      scenes: [
        {
          type: 'slide',
          actions: [
            { type: 'pause', durationMs: 3000, resume: 'auto' },
            { type: 'pause', durationMs: 9000, resume: 'learner' },
          ],
        } as never,
      ],
    });
    expect(ledger.categories.authoredPauses).toMatchObject({
      counted: true,
      estimatedSeconds: 3,
    });
  });

  it('MATH authored pauses wait for DEC-12 (b) (queued, never guessed)', () => {
    expect(mathPauseFinding('MATH')).toEqual({
      code: 'ACTIVITY_MATH_DEC12_PENDING',
      where: 'pattern',
    });
    expect(mathPauseFinding('PHYSICS')).toBeNull();
  });
});

describe('WP4-T1 — activity structure', () => {
  it('a valid activity of every input type has no problem', () => {
    expect(activityStructureProblems(act() as never)).toEqual([]);
    expect(activityStructureProblems(choice() as never)).toEqual([]);
    expect(
      activityStructureProblems(
        act({ inputType: 'true_false', key: { kind: 'true_false', value: true } }) as never,
      ),
    ).toEqual([]);
    expect(
      activityStructureProblems(
        act({
          inputType: 'math_expression',
          key: { kind: 'math_expression', expression: '2x' },
        }) as never,
      ),
    ).toEqual([]);
    expect(
      activityStructureProblems(
        act({
          pattern: 'reflection',
          inputType: 'free_text',
          evaluation: 'ack',
          key: undefined,
        }) as never,
      ),
    ).toEqual([]);
  });

  it('refuses: a judged prediction, a key of the wrong kind, a lone option, a bad timer', () => {
    const paths = (action: ActivityAction) =>
      activityStructureProblems(action as never).map((problem) => problem.path);
    expect(paths(act({ pattern: 'prediction' }))).toContain('/evaluation');
    expect(paths(act({ key: { kind: 'choice', values: ['A'] } }))).toContain('/key');
    expect(paths(choice({ options: [{ label: 'x', value: 'A' }] }))).toContain('/options');
    expect(paths(act({ evaluation: 'ack' }))).toContain('/key');
    expect(paths(act({ timer: { durationMs: 0 } }))).toContain('/timer/durationMs');
    expect(paths(act({ timer: { durationMs: 1000, maxExtensions: 9, extensionMs: 1 } }))).toContain(
      '/timer/maxExtensions',
    );
  });
});

describe('WP4-T3 — evaluation per input type (formative always)', () => {
  it('deterministic numeric / choice / true-false / text', () => {
    expect(evaluateActivityResponse(act(), '٥')).toEqual({
      status: 'correct',
      code: 'MATCH',
      evidenceClass: 'formative',
    });
    expect(evaluateActivityResponse(act(), '6').status).toBe('incorrect');
    expect(evaluateActivityResponse(act(), '5,0').status).toBe('invalid');
    expect(evaluateActivityResponse(act(), '').status).toBe('unanswered');
    expect(evaluateActivityResponse(choice(), 'B').status).toBe('correct');
    expect(evaluateActivityResponse(choice(), 'A').status).toBe('incorrect');
    expect(evaluateActivityResponse(choice(), 'Z').status).toBe('invalid');
    const tf = act({ inputType: 'true_false', key: { kind: 'true_false', value: false } });
    expect(evaluateActivityResponse(tf, 'خطأ').status).toBe('correct');
    const text = act({ inputType: 'free_text', key: { kind: 'text', accepted: ['الكتلة'] } });
    // The backend's `normalize_text` (diacritics, hamza, digits, case), not a spelling fold.
    expect(evaluateActivityResponse(text, 'الكُتلة').status).toBe('correct');
    expect(evaluateActivityResponse(text, 'الحجم').status).toBe('incorrect');
  });

  it('ack is acknowledged, never judged; graded is kept for review, never scored', () => {
    const prediction = act({
      pattern: 'prediction',
      inputType: 'choice',
      evaluation: 'ack',
      key: undefined,
    });
    expect(evaluateActivityResponse(prediction, 'A').status).toBe('acknowledged');
    expect(
      evaluateActivityResponse(act({ evaluation: 'graded', key: undefined }), 'x').status,
    ).toBe('pending_review');
  });

  it('a stripped key (learner delivery) is never guessed', () => {
    expect(evaluateActivityResponse(act({ key: undefined }), '5').status).toBe('not_gradable');
  });
});

describe('WP4-T6 — academic validation', () => {
  // GT-05: a key that accepts itself is EVALUABLE, never verified; only a key with
  // authority (supplied by the server from trusted material) is verified.
  const guide = { keyAuthority: 'teacher_guide' as const };

  it('evaluability is the key accepting its own form; it is never authority (GT-05)', () => {
    expect(activityKeyEvaluable(act())).toBe(true);
    expect(activityKeyEvaluable(act({ key: { kind: 'numeric', value: '5,0' } }))).toBe(false);
    expect(activityKeyEvaluable(choice({ key: { kind: 'choice', values: ['Z'] } }))).toBe(false);
    // A self-consistent key alone is not gradable: no authority, no score, never mastery.
    expect(assessActivityKey(act())).toEqual({
      structural: true,
      expressionValid: true,
      evaluable: true,
      authority: null,
      gradable: false,
      masteryEligible: false,
    });
    expect(assessActivityKey(act(), 'teacher_guide').gradable).toBe(true);
    // Authority never rescues a key the evaluator cannot read.
    const unreadable = assessActivityKey(
      act({ key: { kind: 'numeric', value: '5,0' } }),
      'teacher_guide',
    );
    expect(unreadable.authority).toBeNull();
    expect(unreadable.gradable).toBe(false);
    expect(academicActivityFindings(act())).toEqual([
      { code: 'ACTIVITY_KEY_UNAUTHORITATIVE', where: 'key' },
    ]);
    expect(academicActivityFindings(act({ evaluation: 'graded', key: undefined }))).toEqual([
      { code: 'ACTIVITY_GRADED_UNAUTHORITATIVE', where: 'key' },
    ]);
  });

  it('the ungraded form drops the key and the generated explanation (GT-05)', () => {
    const graded = act({ help: { hint: 'h', explanation: 'شرح' } });
    const ungraded = ungradedActivity(graded);
    expect(ungraded.evaluation).toBe('ack');
    expect(ungraded.key).toBeUndefined();
    expect(ungraded.help).toEqual({ hint: 'h' });
    expect(activityStructureProblems(ungraded as unknown as Record<string, unknown>)).toEqual([]);
    expect(ungradedActivity(act({ help: { explanation: 'شرح' } })).help).toBeUndefined();
    const ack = act({ pattern: 'prediction', evaluation: 'ack', key: undefined });
    expect(ungradedActivity(ack)).toBe(ack);
  });

  it('flags a prompt or a hint that states the answer', () => {
    const leaky = act({ prompt: 'الجواب 5، اكتبه', key: { kind: 'numeric', value: '5' } });
    expect(academicActivityFindings(leaky, guide)).toContainEqual({
      code: 'ACTIVITY_ANSWER_LEAK',
      where: 'prompt',
    });
    const hintLeak = choice({ help: { hint: 'فكّر في التكثف' } });
    expect(academicActivityFindings(hintLeak, guide)).toContainEqual({
      code: 'ACTIVITY_ANSWER_LEAK',
      where: 'help',
    });
    // A digit inside another number is not a statement of the answer.
    expect(academicActivityFindings(act({ prompt: 'كم ناتج 15 ÷ 3؟' }), guide)).toEqual([]);
  });

  it('MATH: step completion only with a verified key; other patterns queued (DEC-12)', () => {
    const step = act({ pattern: 'step_completion' });
    expect(academicActivityFindings(step, { subject: 'MATH', ...guide })).toEqual([]);
    // GT-05: a step key that only accepts itself is not verified.
    expect(
      academicActivityFindings(step, { subject: 'MATH' }).map((finding) => finding.code),
    ).toEqual(['ACTIVITY_KEY_UNAUTHORITATIVE', 'ACTIVITY_MATH_STEP_KEY_UNVERIFIED']);
    expect(
      academicActivityFindings(
        act({ pattern: 'step_completion', key: { kind: 'numeric', value: '' } }),
        {
          subject: 'MATH',
        },
      ).map((finding) => finding.code),
    ).toContain('ACTIVITY_MATH_STEP_KEY_UNVERIFIED');
    expect(academicActivityFindings(act(), { subject: 'MATH' })).toContainEqual({
      code: 'ACTIVITY_MATH_DEC12_PENDING',
      where: 'pattern',
    });
    expect(academicActivityFindings(act(), { subject: 'PHYSICS', ...guide })).toEqual([]);
    // GT-05: PHYSICS keys need authority too.
    expect(academicActivityFindings(act(), { subject: 'PHYSICS' })).toEqual([
      { code: 'ACTIVITY_KEY_UNAUTHORITATIVE', where: 'key' },
    ]);
  });

  it('DG5 T1 — MATH with Skill v6: step completion keyed, guided discovery keyed or deferred, other patterns allowed', () => {
    const v6 = { subject: 'MATH', mathSkill: 'v6' as const, ...guide };
    const v6Unproven = { subject: 'MATH', mathSkill: 'v6' as const };
    expect(academicActivityFindings(act({ pattern: 'step_completion' }), v6)).toEqual([]);
    // GT-05: without authority, step completion and guided discovery fail their MATH rules.
    expect(
      academicActivityFindings(act({ pattern: 'step_completion' }), v6Unproven).map(
        (finding) => finding.code,
      ),
    ).toContain('ACTIVITY_MATH_STEP_KEY_UNVERIFIED');
    expect(
      academicActivityFindings(act({ pattern: 'guided_discovery' }), v6Unproven).map(
        (finding) => finding.code,
      ),
    ).toContain('ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED');
    expect(
      academicActivityFindings(
        act({ pattern: 'step_completion', key: { kind: 'numeric', value: '' } }),
        v6,
      ).map((finding) => finding.code),
    ).toContain('ACTIVITY_MATH_STEP_KEY_UNVERIFIED');
    expect(academicActivityFindings(act({ pattern: 'guided_discovery' }), v6)).toEqual([]);
    // GTP fix-plan V1.1 C1 (changed input): the unbound case now passes no authority
    // (`v6Unproven`); with a verified binding (`v6`) an open answer is not unauthoritative,
    // but MATH guided practice stays deferred either way (restriction unchanged).
    expect(
      academicActivityFindings(
        act({ pattern: 'guided_discovery', evaluation: 'graded', key: undefined }),
        v6Unproven,
      ),
    ).toEqual([
      { code: 'ACTIVITY_GRADED_UNAUTHORITATIVE', where: 'key' },
      { code: 'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED', where: 'pattern' },
    ]);
    expect(
      academicActivityFindings(
        act({ pattern: 'guided_discovery', evaluation: 'graded', key: undefined }),
        v6,
      ),
    ).toEqual([{ code: 'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED', where: 'pattern' }]);
    for (const pattern of ['understanding_check', 'error_detection', 'decision_making'] as const) {
      expect(academicActivityFindings(act({ pattern }), v6)).toEqual([]);
    }
    expect(
      academicActivityFindings(
        act({ pattern: 'prediction', evaluation: 'ack', key: undefined }),
        v6,
      ),
    ).toEqual([]);
    // Without v6 (every other version): today's DEC-12 queue, unchanged.
    expect(academicActivityFindings(act(), { subject: 'MATH' })).toContainEqual({
      code: 'ACTIVITY_MATH_DEC12_PENDING',
      where: 'pattern',
    });
  });

  it('DG5 T1 — MATH pause with Skill v6: one per scene, a second one is the limit', () => {
    expect(mathPauseFinding('MATH', { mathSkill: 'v6', pausesBefore: 0 })).toBeNull();
    expect(mathPauseFinding('MATH', { mathSkill: 'v6', pausesBefore: 1 })).toEqual({
      code: 'ACTIVITY_MATH_PAUSE_LIMIT',
      where: 'pattern',
    });
    expect(mathPauseFinding('PHYSICS', { mathSkill: 'v6', pausesBefore: 3 })).toBeNull();
    expect(mathPauseFinding('MATH', { pausesBefore: 0 })?.code).toBe('ACTIVITY_MATH_DEC12_PENDING');
  });

  it('the guard texts are what a learner sees before the attempt (never key/explanation)', () => {
    const texts = activityGuardTexts(
      choice({ help: { hint: 'h', help: 'p', explanation: 'SECRET' } }),
    ).map((entry) => entry.text);
    expect(texts).toEqual(['أي عملية تحدث عند تبريد البخار؟', 'التبخر', 'التكثف', 'h', 'p']);
  });
});

describe('WP2 — activity timer, extension, persist/restore, expiry', () => {
  const timed = act({ timer: { durationMs: 10_000, extensionMs: 5_000, maxExtensions: 1 } });

  it('runs, extends once (same attempt, draft kept) and expires with no answer', () => {
    let state = startActivity(timed, 0);
    state = reduceActivity(state, { type: 'edit', draft: '4' });
    expect(remainingMs(state.timer!, 4_000)).toBe(6_000);
    expect(canExtend(state)).toBe(true);
    state = reduceActivity(state, { type: 'extend', now: 4_000 });
    expect(remainingMs(state.timer!, 4_000)).toBe(11_000);
    expect(canExtend(state)).toBe(false);
    expect(state.draft).toBe('4');
    expect(reduceActivity(state, { type: 'tick', now: 14_999 })).toBe(state);
    state = reduceActivity(state, { type: 'tick', now: 15_000 });
    expect(state.phase).toBe('timed_out');
    expect(state.response).toBeNull();
    expect(state.evaluation).toBeNull();
    expect(outcomeClassOf(state)).toBe('timed_out');
  });

  it('expires before late submit, extension or suspension even between display ticks', () => {
    const state = reduceActivity(startActivity(timed, 0), { type: 'edit', draft: '5' });
    for (const type of ['submit', 'extend', 'stopTimer'] as const) {
      expect(reduceActivity(state, { type, now: 10_000 })).toMatchObject({
        phase: 'timed_out',
        response: null,
        draft: '5',
      });
    }
    expect(reduceActivity(state, { type: 'submit', now: 9999 }).phase).toBe('submitting');
    expect(restoreActivityState(persistableActivityState(state, 10_000), 'a1')?.phase).toBe(
      'timed_out',
    );
  });

  it('the timer stops with the lecture and with a question to the teacher', () => {
    let state = startActivity(timed, 0);
    state = reduceActivity(state, { type: 'stopTimer', now: 3_000 });
    expect(remainingMs(state.timer!, 60_000)).toBe(7_000);
    state = reduceActivity(state, { type: 'startTimer', now: 60_000 });
    state = reduceActivity(state, { type: 'interrupted', now: 61_000 });
    expect(state.interruptions).toBe(1);
    expect(remainingMs(state.timer!, 99_000)).toBe(6_000);
  });

  it('a reload restores the draft and FROZEN time, stopped; a mid-submit comes back answering', () => {
    let state = startActivity(timed, 0);
    state = reduceActivity(state, { type: 'edit', draft: '٥' });
    const saved = JSON.parse(JSON.stringify(persistableActivityState(state, 2_500)));
    const restored = restoreActivityState(saved, 'a1')!;
    expect(restored.draft).toBe('٥');
    expect(restored.timer).toMatchObject({ remainingMs: 7_500, since: null });
    expect(remainingMs(restored.timer!, 10_000_000)).toBe(7_500);
    expect(reduceActivity(restored, { type: 'tick', now: 10_000_000 })).toBe(restored);

    const submitting = reduceActivity(state, { type: 'submit', now: 3_000 });
    const back = restoreActivityState(persistableActivityState(submitting, 3_000), 'a1')!;
    expect(back.phase).toBe('answering');
    expect(back.response).toBeNull();
    expect(restoreActivityState(saved, 'other')).toBeNull();
    expect(restoreActivityState({ v: 2 }, 'a1')).toBeNull();
  });

  it('submit → evaluated or grading unavailable; skip; blank submit is refused', () => {
    let state = startActivity(act(), 0);
    expect(reduceActivity(state, { type: 'submit', now: 1 })).toBe(state);
    state = reduceActivity(state, { type: 'edit', draft: '5' });
    state = reduceActivity(state, { type: 'submit', now: 1 });
    expect(state.phase).toBe('submitting');
    const failed = reduceActivity(state, { type: 'gradingFailed' });
    expect(failed.phase).toBe('grading_unavailable');
    expect(outcomeClassOf(failed)).toBe('answered');
    const evaluated = reduceActivity(state, {
      type: 'evaluated',
      result: evaluateActivityResponse(act(), '5'),
    });
    expect(evaluated.evaluation?.status).toBe('correct');
    const skipped = reduceActivity(startActivity(act(), 0), { type: 'skip', now: 1 });
    expect(outcomeClassOf(skipped)).toBe('skipped');
  });

  it('help rungs open in order (hint, then help) and mark the attempt assisted', () => {
    const helped = act({ help: { hint: 'h', help: 'p', explanation: 'e' } });
    let state = startActivity(helped, 0);
    state = openNextHelpRung(state, helped);
    state = openNextHelpRung(state, helped);
    expect(state.helpShown).toEqual(['hint', 'help']);
    expect(openNextHelpRung(state, helped)).toBe(state);
    expect(wasAssisted(state)).toBe(true);
  });

  it('expiry never releases a held solution; it may only offer show-solution (DEC-04)', () => {
    expect(expiryRelease(['show_solution'])).toEqual({
      autoRelease: false,
      offer: 'show_solution',
    });
    expect(expiryRelease(['verified_attempt'])).toEqual({ autoRelease: false, offer: null });
    expect(expiryRelease(null)).toEqual({ autoRelease: false, offer: null });
  });
});

describe('WP5 — feedback carries the evidence class; route map', () => {
  it('every outcome names the formative note; a prediction shows no explanation', () => {
    expect(feedbackFor('answered', 'correct', 'understanding_check')).toEqual({
      key: 'activity.feedback.correct',
      evidenceNoteKey: 'activity.evidence.formative',
      showExplanation: true,
    });
    expect(feedbackFor('answered', 'acknowledged', 'prediction').showExplanation).toBe(false);
    expect(feedbackFor('timed_out', null, 'understanding_check').key).toBe(
      'activity.feedback.timedOut',
    );
    expect(feedbackFor('answered', 'not_gradable', 'x').key).toBe('activity.feedback.unavailable');
    expect(feedbackFor('answered', 'invalid', 'x').showExplanation).toBe(false);
  });

  it('the route map reuses backend help routes and queues the AI feedback path', () => {
    expect(DG5_ROUTE_MAP.filter((row) => row.dg5 === 'new').map((row) => row.owner)).toEqual([
      'TE',
      'TE',
    ]);
    expect(DG5_ROUTE_MAP.find((row) => row.need.startsWith('AI feedback'))!.dg5).toBe('queued');
  });
});

// GTP fix-plan V1.1 D3 (changed expectations, labelled): every verdict fixture is RECORDED
// (`recorded: true`; a provisional verdict claims nothing, gtp11-d3-recognition.test.ts), and an
// understanding check answered correctly is independent success (was: demonstrated
// understanding — the author's pattern plus correctness is no evidence).
describe('WP6 — recognition fixtures (five states + timeout + replay)', () => {
  const cases: Array<[string, Parameters<typeof recognitionFor>[0], string, boolean]> = [
    ['lesson completion', { outcome: 'lesson_completed' }, 'lesson_completion', false],
    [
      'an understanding check answered correctly (D3: no understanding claim)',
      { outcome: 'answered', status: 'correct', pattern: 'understanding_check', recorded: true },
      'independent_success',
      true,
    ],
    [
      'assisted success',
      {
        outcome: 'answered',
        status: 'correct',
        assisted: true,
        pattern: 'step_completion',
        recorded: true,
      },
      'assisted_success',
      true,
    ],
    [
      'independent success',
      {
        outcome: 'answered',
        status: 'correct',
        pattern: 'independent_application',
        recorded: true,
      },
      'independent_success',
      true,
    ],
    [
      'mastery (backend formal result only)',
      { outcome: 'answered', backendMastery: true },
      'demonstrated_mastery',
      true,
    ],
    ['timeout', { outcome: 'timed_out' }, 'encouragement', false],
    [
      'replay of a correct answer',
      { outcome: 'answered', status: 'correct', attemptNumber: 2, recorded: true },
      'independent_success',
      false,
    ],
    [
      'error recovered on retry',
      {
        outcome: 'answered',
        status: 'correct',
        attemptNumber: 2,
        previousIncorrect: true,
        recorded: true,
      },
      'error_recovery',
      false,
    ],
    [
      'incorrect',
      { outcome: 'answered', status: 'incorrect', recorded: true },
      'encouragement',
      false,
    ],
    [
      'prediction',
      { outcome: 'answered', status: 'acknowledged', pattern: 'prediction' },
      'none',
      false,
    ],
    ['skipped', { outcome: 'skipped' }, 'encouragement', false],
  ];
  it.each(cases)('%s', (_name, facts, claim, qualifying) => {
    const recognition = recognitionFor(facts);
    expect(recognition.claim).toBe(claim);
    expect(recognition.qualifying).toBe(qualifying);
    expect(recognition.key.startsWith('activity.recognition.')).toBe(true);
  });

  it('an activity alone never claims mastery; assisted and independent stay distinct', () => {
    const many = Array.from({ length: 20 }, () =>
      recognitionFor({ outcome: 'answered', status: 'correct', recorded: true }),
    );
    expect(many.every((r) => r.claim !== 'demonstrated_mastery')).toBe(true);
    expect(
      recognitionFor({ outcome: 'answered', status: 'correct', assisted: true, recorded: true })
        .key,
    ).not.toBe(recognitionFor({ outcome: 'answered', status: 'correct', recorded: true }).key);
  });
});

describe('WP7-T1 — explicit-event adaptation (every path returns to the same point)', () => {
  it('normal, help-assisted, timed-out and interrupted paths all continue at the next action', () => {
    const paths = [
      adaptAfterActivity({ outcome: 'answered', status: 'correct' }),
      adaptAfterActivity({ outcome: 'answered', status: 'correct', helpRungsOpened: 2 }),
      adaptAfterActivity({ outcome: 'timed_out' }),
      adaptAfterActivity({ outcome: 'answered', status: 'incorrect', interruptions: 1 }),
    ];
    expect(paths.every((path) => path.continueAt === 'next_action')).toBe(true);
    expect(paths.map((path) => path.offer)).toEqual([
      'continue',
      'continue',
      'offer_explanation',
      'offer_recap',
    ]);
  });

  it('weak or absent evidence is neutral; a timeout is never read as wrong', () => {
    expect(adaptAfterActivity({ outcome: 'answered', status: 'pending_review' }).offer).toBe(
      'continue',
    );
    expect(adaptAfterActivity({ outcome: 'answered', status: null }).offer).toBe('continue');
    expect(adaptAfterActivity({ outcome: 'timed_out' }).reason).toBe('timed_out');
    expect(adaptAfterActivity({ outcome: 'skipped', extensionsUsed: 3 }).offer).toBe('continue');
  });
});
