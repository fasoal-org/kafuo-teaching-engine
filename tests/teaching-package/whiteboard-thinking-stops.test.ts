// Mathematics teaching experience plan (20 Dec 2026), Phase 6. An optional thinking stop
// inside an explanation uses the existing `think` form of the existing checks contract.
// Legacy boolean stops stay learner-controlled. Current optional stops can name a thinking task.
import { createHash } from 'node:crypto';

import type { WhiteboardProgram } from '@openmaic/dsl';
import { whiteboardInstructionFeatures, whiteboardInstructionProfiles } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';

import {
  describeWhiteboardHold,
  signedWhiteboardHoldCard,
  whiteboardHoldHeading,
  whiteboardHoldStep,
} from '@/lib/playback/whiteboard-hold-card';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { buildDurationLedger } from '@/lib/server/teaching-package/duration-ledger';
import {
  checkedQuestions,
  episodeActions,
  nativeQuestionScope,
  questionInstructions,
  type QuestionScope,
} from '@/lib/server/teaching-package/whiteboard-episode/questions';
import { sceneMaterialFingerprint } from '@/lib/server/teaching-package/alignment';
import { boardIssueWarnings } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import { isBoardReviewIssue } from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import { WHITEBOARD_UNGRADED_CHECK } from '@/lib/types/stage';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const numericItem = {
  contentUnitId: 'unit',
  number: 2,
  display: '2',
  ownQuestion: true,
  questionText: 'أوجد قياس الزاوية الثالثة.',
  answer: { type: 'number', value: 61 },
} as unknown as QuestionScope['items'][number];
const choiceItem = {
  ...numericItem,
  number: 3,
  display: '3',
  questionText: 'أي الزوايا أكبر؟',
  answer: { type: 'choice', value: 1 },
} as unknown as QuestionScope['items'][number];

// Every shape the check instructions branch on.
const scopes: Record<string, QuestionScope> = {
  'an explanation with no task': { items: [], required: false, subject: 'MATH' },
  'an open required task': { items: [], required: true, requireAnswer: false, subject: 'MATH' },
  'a required task with no key shape': { items: [], required: true, subject: 'MATH' },
  'a graded numeric guide item': {
    items: [numericItem],
    required: true,
    requireAnswer: true,
    subject: 'MATH',
  },
  'a graded calculation': { items: [], required: true, requireAnswer: true, subject: 'MATH' },
  'a graded choice item': {
    items: [choiceItem],
    required: true,
    requireAnswer: true,
    subject: 'MATH',
  },
  'another subject': { items: [], required: false, subject: 'PHYSICS' },
};

// SHA-256 of the instructions per shape, captured while `questions.ts` was still the
// file of 0eb268c2, before any profile could change this text.
const baseline: Record<string, string> = {
  'an explanation with no task': '55a178474ee93aa0b733deabfe37b103ee22a5af490e14597895693f6f6163ba',
  'an open required task': 'f909d4d3957fa1f617aa95bc4837637bb7cdc46f766840cc68637bd88ab3c800',
  'a required task with no key shape':
    '07c93562f3cc8cb203d728e428361d384646e57326af1a1eccc3abc42962ef7f',
  'a graded numeric guide item': '03b6520af6f1be4928c291b42e3ae11fd98566da88c840b2ec03e6aae11d3d98',
  'a graded calculation': '02ce18c5ef1afef61850a4535d93e1d320d87d58b4b9c068bcd75c83f10b7ef0',
  'a graded choice item': 'bdac40a5cfb605063cc204d301f3a4442e759dcf18686894de34bd788ee2dafd',
  'another subject': '55a178474ee93aa0b733deabfe37b103ee22a5af490e14597895693f6f6163ba',
};

const stopProfiles = whiteboardInstructionProfiles().filter(
  (profile) => whiteboardInstructionFeatures(profile)!.thinkingStops,
);
const otherLabels = [
  undefined,
  'math-board-999',
  ...whiteboardInstructionProfiles().filter(
    (profile) => !whiteboardInstructionFeatures(profile)!.thinkingStops,
  ),
];

describe('the check instructions', () => {
  it.each(Object.keys(scopes))('are unchanged without a stop profile for %s', (name) => {
    const scope = scopes[name]!;
    const text = questionInstructions(scope);
    expect(sha256(text)).toBe(baseline[name]);
    expect(text).toContain(
      'No manual pause instructions. No check on pure exposition. One stop per step.',
    );
    for (const label of otherLabels) expect(questionInstructions(scope, false, label)).toBe(text);
    // The reconstruction of an old saved input never takes a profile.
    const legacy = questionInstructions(scope, true);
    for (const label of [...otherLabels, ...stopProfiles])
      expect(questionInstructions(scope, true, label)).toBe(legacy);
  });

  // Owner decision (code review fix CR-02): optional prediction stops are kept apart from
  // required learner attempts. Only an explanation that cites no learner task is invited
  // to add one; an episode with a required attempt is told to keep that task's stops only;
  // every other episode reads the original sentence.
  const optionalSentence =
    'This explanation sets no learner task, so one optional ungraded prediction stop is allowed: {"afterStepId":"...","think":true} at a genuine decision. The question ends its own step, the player waits for the learner, and its answer is said and drawn only in later steps. Never a graded check, an added quiz or guided practice. The episode may have none.';
  const requiredSentence =
    "No check on pure exposition. This episode sets an assigned learner task: use only the stops that task requires and add no prediction stop before or beside it. Show the complete task with its givens and its figure before the task's own stop, and keep every hint, method and solution after it.";
  const eligible: QuestionScope = {
    items: [],
    required: false,
    subject: 'MATH',
    optionalStop: true,
  };

  it.each(stopProfiles)(
    'invite one optional stop under %s only in an eligible explanation',
    (profile) => {
      const before = questionInstructions(eligible).split('\n');
      const after = questionInstructions(eligible, false, profile).split('\n');
      expect(sha256(before.join('\n'))).toBe(baseline['an explanation with no task']);
      expect(after).toHaveLength(before.length);
      expect(after.flatMap((line, i) => (line === before[i] ? [] : [i]))).toEqual([4]);
      const instruction = whiteboardInstructionFeatures(profile)!.timedThinkingStops
        ? 'In this explanation, allow one optional ungraded thinking stop at a real decision. Never pause for rhetorical questions. Use {"afterStepId":"...","think":"prediction"}. Choose recall, prediction or relationship (5s), simpleCalculation (10s) or deeperReasoning (15s). End the step with the question. Only say or draw the answer in later steps. No extra quiz or guided practice.'
        : optionalSentence;
      expect(after[4]).toBe(before[4]!.replace('No check on pure exposition.', instruction));
      expect(after[4]).toContain('No manual pause instructions.');
      expect(after[4]).toContain('One stop per step.');
    },
  );

  it.each(stopProfiles)(
    'keep a required attempt apart from any optional stop under %s',
    (profile) => {
      for (const [name, scope] of Object.entries(scopes)) {
        if (!scope.required) continue;
        // Even a scope wrongly marked eligible: the required attempt takes precedence.
        for (const candidate of [scope, { ...scope, optionalStop: true }]) {
          const before = questionInstructions(candidate).split('\n');
          const after = questionInstructions(candidate, false, profile).split('\n');
          expect(sha256(before.join('\n')), name).toBe(baseline[name]);
          expect(after.flatMap((line, i) => (line === before[i] ? [] : [i]))).toEqual([4]);
          expect(after[4]).toBe(
            before[4]!.replace('No check on pure exposition.', requiredSentence),
          );
          expect(after.join('\n')).not.toContain('optional ungraded prediction');
          // The task's own instructions are the ones every attempt reads.
          expect(after.slice(0, 4)).toEqual(before.slice(0, 4));
          expect(after.slice(5)).toEqual(before.slice(5));
        }
      }
    },
  );

  it.each(stopProfiles)(
    'invite nothing under %s where eligibility is not established',
    (profile) => {
      for (const scope of Object.values(scopes)) {
        if (scope.required) continue;
        // No positive evidence of an explanation without a task: the original text.
        expect(questionInstructions(scope, false, profile)).toBe(questionInstructions(scope));
      }
    },
  );

  it('carry no quota and retain the manual stop under a stop profile', () => {
    for (const profile of stopProfiles)
      for (const scope of [...Object.values(scopes), eligible]) {
        const text = questionInstructions(scope, false, profile);
        expect(text).not.toMatch(/at least (?:one|two|\d+) (?:stop|prediction|question)s? per/i);
        // The only forms named are the ones the strict output already accepts.
        expect(text.match(/"think":true/g)!.length).toBeGreaterThan(0);
        expect(text).not.toContain('"predict"');
        expect(text).not.toContain('"optional"');
      }
  });
});

// One explanation episode: a short question, then its answer in the next step.
function program(extra: Partial<WhiteboardProgram['steps'][number]>[] = []): WhiteboardProgram {
  const step = (id: string, text: string, latex?: string) => ({
    id,
    title: id,
    say: text,
    sentences: [{ id: id + '-s', text }],
    ops: latex ? [{ op: 'equation' as const, id: id + '-eq', x: 100, y: 100, latex }] : [],
  });
  const steps = [
    step('setup', 'خمسة أكبر من اثنين.', '5 > 2'),
    step('predict', 'لو زدنا ثلاثة على الطرفين، أي واحد أكبر؟', '5 + 3 \\; ? \\; 2 + 3'),
    step('result', 'ثمانية أكبر من خمسة، نفس الاتجاه.', '8 > 5'),
  ];
  return {
    episodeId: 'explanation',
    title: 'خاصية الجمع',
    lang: 'ar-SA',
    steps: steps.map((s, i) => ({ ...s, ...extra[i] })),
  } as WhiteboardProgram;
}

const explanation = scopes['an explanation with no task']!;

const timedProfiles = stopProfiles.filter(
  (p) => whiteboardInstructionFeatures(p)!.timedThinkingStops,
);
describe.each(timedProfiles)('optional timed thinking in %s', (profile) => {
  const scope = { ...explanation, optionalStop: true };
  const row = { afterStepId: 'predict', think: 'prediction' };
  it.each([
    ['recall', 5000],
    ['prediction', 5000],
    ['relationship', 5000],
    ['simpleCalculation', 10000],
    ['deeperReasoning', 15000],
  ] as const)('holds the solution for %s', (think, durationMs) => {
    const board = program();
    const checked = checkedQuestions(board, [{ ...row, think }], scope, false, profile);
    expect(checked.questionWarning).toBeUndefined();
    const actions = episodeActions('scene', {
      content: { type: 'whiteboard-episode', formatVersion: 1, program: board },
      scientificIssueReports: [],
      ...checked,
    });
    expect(actions).toMatchObject([
      { type: 'speech', text: expect.stringContaining('أي واحد أكبر؟') },
      { type: 'pause', purpose: 'thinking', resume: 'auto', durationMs, allowContinue: true },
      { type: 'speech', text: 'ثمانية أكبر من خمسة، نفس الاتجاه.' },
    ]);
    expect(actions[0]).not.toHaveProperty('text', expect.stringContaining('ثمانية'));
  });
  it('does not infer a stop from a rhetorical question or time a legacy boolean stop', () => {
    expect(checkedQuestions(program(), [], scope, false, profile).checks.size).toBe(0);
    expect(
      checkedQuestions(program(), [{ ...row, think: true }], scope, false, profile).checks.get(
        'predict',
      ),
    ).toMatchObject({ resume: 'learner' });
  });
  it('keeps explicit attempts, assigned tasks, old profiles and uncertain stops learner-controlled', () => {
    for (const result of [
      checkedQuestions(program(), [row], { ...scope, required: true }, false, profile),
      checkedQuestions(program(), [row], { ...scope, subject: 'BIOLOGY' }, false, profile),
      checkedQuestions(program(), [row], explanation, false, profile),
      checkedQuestions(program(), [row], scope, false, 'math-board-3'),
      checkedQuestions(program([{}, { say: 'جرّب تحل بنفسك.' }]), [row], scope, false, profile),
      checkedQuestions(program(), [{ ...row, seconds: 1 }], scope, false, profile),
      checkedQuestions(program(), [{ ...row, afterStepId: 'result' }], scope, false, profile),
    ]) {
      expect([...result.checks.values()]).toMatchObject([{ resume: 'learner' }]);
    }
  });
  it('limits typed thinking stops to one in program order', () => {
    const result = checkedQuestions(
      program(),
      [row, { afterStepId: 'setup', think: 'simpleCalculation' }],
      scope,
      false,
      profile,
    );
    expect([...result.checks.keys()]).toEqual(['setup']);
    expect(result.checks.get('setup')).toMatchObject({ resume: 'auto', durationMs: 10000 });
  });
});

describe('an optional thinking stop inside an explanation', () => {
  it('is a learner pause with no warning', () => {
    const result = checkedQuestions(
      program(),
      [{ afterStepId: 'predict', think: true }],
      explanation,
    );
    expect([...result.checks.keys()]).toEqual(['predict']);
    expect(result.checks.get('predict')).toMatchObject({
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    });
    expect(result.checks.get('predict')).not.toHaveProperty('durationMs');
    expect(result.initialPause).toBeUndefined();
    expect(result.questionWarning).toBeUndefined();
  });

  it('is not required: an explanation with no stop is accepted as it is today', () => {
    const result = checkedQuestions(program(), [], explanation);
    expect(result.checks.size).toBe(0);
    expect(result.initialPause).toBeUndefined();
    expect(result.questionWarning).toBeUndefined();
  });

  it('ends its speech action, so the answer is spoken only after the learner continues', () => {
    const checks = checkedQuestions(
      program(),
      [{ afterStepId: 'predict', think: true }],
      explanation,
    );
    const actions = episodeActions('scene', {
      content: { type: 'whiteboard-episode', formatVersion: 1, program: program() },
      scientificIssueReports: [],
      ...checks,
    });
    expect(actions.map((action) => action.type)).toEqual(['speech', 'pause', 'speech']);
    const [before, , after] = actions as { text?: string }[];
    expect(before!.text).toContain('أي واحد أكبر؟');
    expect(before!.text).not.toContain('ثمانية');
    expect(after!.text).toBe('ثمانية أكبر من خمسة، نفس الاتجاه.');
  });

  it.each([
    ['names a step that does not exist', [{ afterStepId: 'missing', think: true }]],
    ['is not an object row', [['predict']]],
  ])('falls back to a pause before the scene and a review mark when it %s', (_, rows) => {
    const result = checkedQuestions(program(), rows, explanation);
    expect(result.checks.size).toBe(0);
    expect(result.initialPause).toMatchObject({
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    });
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  it('falls back the same way when it names a silent step', () => {
    const silent = program([{}, { sentences: [], say: '' }]);
    const result = checkedQuestions(silent, [{ afterStepId: 'predict', think: true }], explanation);
    expect(result.checks.size).toBe(0);
    expect(result.initialPause?.type).toBe('pause');
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  it('keeps the first of two rows on one step and marks it for review', () => {
    const result = checkedQuestions(
      program(),
      [
        { afterStepId: 'predict', think: true },
        { afterStepId: 'predict', think: true },
      ],
      explanation,
    );
    expect([...result.checks.keys()]).toEqual(['predict']);
    expect(result.checks.get('predict')?.type).toBe('pause');
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    expect(result.questionWarning?.message).toContain('أكثر من سؤال');
  });

  it('gets a pause and a review mark when the teacher invites a try with no stop there', () => {
    const invited = program([{}, { say: 'جرّبوا تحلّونها بنفسكم قبل ما نشوف الحل.' }]);
    const result = checkedQuestions(invited, [], explanation);
    expect(result.checks.get('predict')?.type).toBe('pause');
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });
});

// Negative test N4: an optional stop never stands in for a required attempt.
describe('a required attempt in the same episode', () => {
  const required = nativeQuestionScope(
    {
      id: 'outline',
      type: 'whiteboard-episode',
      order: 1,
      title: 'تحقق من فهمك',
      teachingRole: 'check_understanding',
      description: 'A book check',
      keyPoints: [],
      sourceContentUnitIds: ['task'],
    },
    undefined,
    [
      {
        id: 'task',
        subtype: 'CHECK_UNDERSTANDING',
        text: 'رتّب زوايا المثلث من الأصغر إلى الأكبر.',
      },
    ],
    'MATH',
  );

  it('is still required when the writer returns no stop at all', () => {
    expect(required.required).toBe(true);
    const result = checkedQuestions(program(), [], required);
    expect(result.initialPause?.type).toBe('pause');
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  it('keeps its own stop beside an optional one', () => {
    const steps = program();
    const result = checkedQuestions(
      steps,
      [
        { afterStepId: 'setup', think: true },
        { afterStepId: 'predict', think: true },
      ],
      required,
    );
    expect([...result.checks.keys()]).toEqual(['setup', 'predict']);
    for (const hold of result.checks.values())
      expect(hold).toMatchObject({ type: 'pause', resume: 'learner' });
  });

  it('is still marked when a graded answer is required and only a thinking stop is given', () => {
    const graded = scopes['a graded calculation']!;
    const result = checkedQuestions(program(), [{ afterStepId: 'predict', think: true }], graded);
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    expect([...result.checks.values()].every((hold) => hold.type === 'pause')).toBe(true);
  });
});

// Negative test N5: a key the engine cannot verify is never graded, whatever the profile.
describe('an unverified key on an optional stop', () => {
  it.each([
    [
      'a choice with no trusted item',
      {
        afterStepId: 'predict',
        seconds: 30,
        prompt: 'أي واحد أكبر؟',
        labels: ['8', '5'],
        answer: 0,
      },
    ],
    [
      'a number the task does not establish',
      { afterStepId: 'predict', seconds: 30, prompt: 'كم الناتج؟', answer: '42' },
    ],
  ])('becomes an ungraded thinking pause with a review mark: %s', (_, row) => {
    const result = checkedQuestions(program(), [row], explanation);
    const holds = [
      ...result.checks.values(),
      ...(result.initialPause ? [result.initialPause] : []),
    ];
    expect(holds.length).toBeGreaterThan(0);
    expect(holds.every((hold) => hold.type === 'pause')).toBe(true);
    expect(holds.some((hold) => hold.type === 'activity')).toBe(false);
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });
});

// P6-T03 and negative test N9: on the web the stop is shown by the Phase 1 hold card. An
// explanation is not a book check, so the heading is the learner's turn, and the card is
// built from the question's own step only.
describe('the hold card of an optional stop inside an explanation', () => {
  const steps = program();
  const question = whiteboardHoldStep(steps, 'predict-s')!;

  it('is the learner’s turn, with the question’s own ink on the board', () => {
    expect(question.id).toBe('predict');
    const card = describeWhiteboardHold({ sceneTitle: steps.title, step: question });
    expect(card).toEqual({
      heading: 'turn',
      hasInk: true,
      generic: false,
      stepId: 'predict',
      inkIds: ['predict-eq'],
      namedIds: [],
    });
    expect(whiteboardHoldHeading(steps.title)).toBe('turn');
    // The same stop inside a book check keeps the book check heading.
    expect(describeWhiteboardHold({ sceneTitle: 'تحقق من فهمك', step: question }).heading).toBe(
      'check',
    );
  });

  it('discloses nothing of the answer step, under author preview or a signed cursor', () => {
    const answer = steps.steps[2]!;
    const guarded = {
      ...steps,
      steps: steps.steps.map((candidate) =>
        candidate === answer
          ? new Proxy(candidate, {
              get(target, key) {
                if (key === 'ops') throw new Error('The answer step was read');
                return Reflect.get(target, key);
              },
            })
          : candidate,
      ),
    };
    const preview = describeWhiteboardHold({
      sceneTitle: steps.title,
      step: whiteboardHoldStep(guarded, 'predict-s'),
    });
    const pause = { versionId: 'tpv-1', cursorVersion: 2 };
    const signed = signedWhiteboardHoldCard({
      sceneTitle: steps.title,
      leading: false,
      pause,
      // Signed delivery ends at the hold's step: the answer step is not on the device.
      delivered: {
        ...pause,
        lastVisibleSentenceId: 'predict-s',
        program: { steps: steps.steps.slice(0, 2) },
      },
    });
    expect(signed).toEqual(preview);
    for (const card of [preview, signed]) {
      const text = JSON.stringify(card);
      expect(text).not.toContain('result');
      expect(text).not.toContain('8 > 5');
    }
  });

  it('shows the generic card when the stop fell back to the start of the scene', () => {
    const result = checkedQuestions(steps, [{ afterStepId: 'missing', think: true }], explanation);
    expect(result.initialPause).toBeDefined();
    // An initial pause has no last sentence, so no step is read at all.
    expect(whiteboardHoldStep(steps, undefined)).toBeUndefined();
    expect(describeWhiteboardHold({ sceneTitle: steps.title })).toMatchObject({
      heading: 'turn',
      generic: true,
      inkIds: [],
      namedIds: [],
    });
  });
});

describe('the duration ledger', () => {
  const scene = (rows: unknown[]) => {
    const checks = checkedQuestions(program(), rows, explanation);
    return {
      id: 'scene',
      outlineId: 'outline',
      type: 'whiteboard-episode',
      title: 'خاصية الجمع',
      contentRole: 'explanation',
      sourceContentUnitIds: [],
      actions: episodeActions('scene', {
        content: { type: 'whiteboard-episode', formatVersion: 1, program: program() },
        scientificIssueReports: [],
        ...checks,
      }),
    };
  };
  const ledger = (rows: unknown[]) =>
    buildDurationLedger({
      scenes: [scene(rows)] as never,
      teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
      subjectCode: 'MATH',
    });

  it('counts zero authored seconds for the stop and the same spoken words', () => {
    const without = ledger([]);
    const withStop = ledger([{ afterStepId: 'predict', think: true }]);
    expect(withStop.categories.authoredPauses.estimatedSeconds).toBe(
      without.categories.authoredPauses.estimatedSeconds,
    );
    expect(withStop.categories.authoredPauses.totalItems).toBe(
      without.categories.authoredPauses.totalItems,
    );
    const spoken = without.categories.whiteboardEpisodeNarration?.words;
    expect(spoken).toBeGreaterThan(0);
    expect(withStop.categories.whiteboardEpisodeNarration?.words).toBe(spoken);
    expect(withStop.counted.estimatedMinutes).toBe(without.counted.estimatedMinutes);
    expect(withStop.categories.studentPauses.counted).toBe(false);
  });
});

// Code review fix CR-02 (owner decision): an optional prediction never stands in for the
// learner's own turn on the assigned book task. The task's place comes from the trusted
// source sentence, found whole in a spoken step.
describe('a prediction beside an assigned book task', () => {
  const TASK = 'رتّب زوايا المثلث من الأصغر إلى الأكبر.';
  const ANSWER = 'الترتيب ألف ثم باء ثم جيم.';
  const step = (id: string, text: string, latex?: string) => ({
    id,
    title: id,
    say: text,
    sentences: text ? [{ id: id + '-s', text }] : [],
    ops: latex ? [{ op: 'equation' as const, id: id + '-eq', x: 100, y: 100, latex }] : [],
  });
  const lesson = (
    steps: readonly object[] = [
      step('predict', 'أي ضلع أطول؟'),
      step('task', TASK),
      step('answer', ANSWER, 'A < B < C'),
    ],
  ) =>
    ({
      episodeId: 'check',
      title: 'تحقق من فهمك',
      lang: 'ar-SA',
      steps,
    }) as unknown as WhiteboardProgram;
  const outline = (teachingRole: string, title = 'تحقق من فهمك') =>
    ({
      id: 'outline',
      type: 'whiteboard-episode',
      order: 1,
      title,
      teachingRole,
      description: 'A book check',
      keyPoints: [],
      sourceContentUnitIds: ['task'],
    }) as never;
  const source = [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text: 'تحقق من فهمك\n' + TASK }];
  const assigned = nativeQuestionScope(outline('check_understanding'), undefined, source, 'MATH');
  it('does not add an initial stop for an exact multiline check, while guarding an extra solution', () => {
    const text =
      'تحقق من فهمك\nإذا كانت f(x) = 3x + 1، فأوجد قيمة الدالة في كل حالة مما يأتي:\nf(2) (4B\nf(12) (4A';
    const own = nativeQuestionScope(
      outline('check_understanding'),
      undefined,
      [{ ...source[0]!, text }],
      'MATH',
    );
    const read = (ink: string, scope = own) =>
      checkedQuestions(
        lesson([
          { ...step('a', 'حاولوا في هذا السؤال.'), ops: [{ op: 'write', id: 'copy', text: ink }] },
          step('b', 'نبدأ الحل.', 'f(2)=7'),
        ]),
        [{ afterStepId: 'a', think: true }],
        scope,
        false,
        'math-board-32',
      );
    expect(read(text).initialPause).toBeUndefined();
    expect(read(text.replace('3x + 1', '3x +\n1')).initialPause).toBeUndefined();
    // Keep the task sentence intact so it can still be located.
    expect(read(text.replace('f(2) (4B', 'f(2) = -7 (4B')).initialPause).toBeDefined();
    expect(read(text).checks.get('a')).toMatchObject({ type: 'pause', resume: 'learner' });
    const leaked = text + '\nf(2)=7';
    expect(read(leaked).initialPause).toBeDefined();
    const contaminated = nativeQuestionScope(
      outline('check_understanding'),
      undefined,
      [{ ...source[0]!, text: leaked }],
      'MATH',
    );
    expect(read(leaked, contaminated).initialPause).toBeDefined();
  });
  const think = (id: string) => ({ afterStepId: id, think: true });
  /** Reads one reply under exactly the label given: none when it is left out. */
  const read = (rows: unknown[], scope = assigned, program = lesson(), profile?: string) => {
    const checks = checkedQuestions(program, rows, scope, false, profile);
    const actions = episodeActions('scene', {
      content: { type: 'whiteboard-episode', formatVersion: 1, program },
      scientificIssueReports: [],
      ...checks,
    });
    return { ...checks, actions, order: actions.map((action) => action.type) };
  };
  /** The profile that invites an optional prediction stop. */
  const BOARD = 'math-board-3';
  // Round 4, F4-05. The task's own turn is protected only under the profile that invites
  // an optional prediction stop: every other label reads a reply as before this work. So
  // a reply read in this block with no label named is read under that profile. A call
  // that names a label, `undefined` included, is read under exactly that label.
  const run = (...args: Parameters<typeof read>) =>
    read(args[0], args[1], args[2], args.length > 3 ? args[3] : BOARD);
  const spoken = (actions: { type: string; text?: string }[]) =>
    actions.map((action) => (action.type === 'speech' ? action.text : '⏸')).join(' | ');
  // What the gates and the editor read from one reply: the material fingerprint, the
  // warnings at Submit and at Approve, and whether the scene holds anything but speech
  // (a held scene takes the restricted edit path and no static repair).
  const obligations = async (result: ReturnType<typeof run>, program: WhiteboardProgram) => {
    const scene = {
      id: 'scene',
      order: 1,
      type: 'whiteboard-episode',
      content: { type: 'whiteboard-episode', formatVersion: 1, program },
      actions: result.actions,
      generationIssues: result.questionWarning ? [result.questionWarning] : [],
    } as never;
    const gates: string[][] = [];
    for (const gate of ['submit', 'approve']) {
      const warnings = await boardIssueWarnings({
        gate,
        version: { teachingMode: 'whiteboard', teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL },
        scenes: async () => [scene],
      } as never);
      gates.push(warnings.map((warning) => warning.code));
    }
    return {
      material: sceneMaterialFingerprint(scene),
      submit: gates[0]!,
      approve: gates[1]!,
      held: result.actions.some((action) => action.type !== 'speech'),
      reviewIssue: !!result.questionWarning && isBoardReviewIssue(scene, WHITEBOARD_UNGRADED_CHECK),
    };
  };
  /** The ink of every step up to and including the one a stop follows. */
  const inkThrough = (program: WhiteboardProgram, stepId: string) => {
    const steps = program.steps as unknown as { id: string; ops: Record<string, unknown>[] }[];
    return steps
      .slice(0, steps.findIndex((s) => s.id === stepId) + 1)
      .flatMap((s) => s.ops.flatMap((op) => [op.latex, op.text]))
      .filter((ink): ink is string => typeof ink === 'string');
  };
  const everyLabel = [...otherLabels, ...stopProfiles];

  it('reads the assigned task from the trusted source only', () => {
    expect(assigned).toMatchObject({ required: true, requireAnswer: false });
    expect(assigned.taskLines).toEqual(['رتب زوايا المثلث من الاصغر الي الاكبر']);
    expect(assigned.optionalStop).toBeUndefined();
    // The instructions the model reads never carry these fields.
    expect(questionInstructions(assigned)).toBe(
      questionInstructions({ items: [], required: true, requireAnswer: false, subject: 'MATH' }),
    );
  });

  it('gives the task its own turn when only the earlier prediction has a stop', () => {
    const result = run([think('predict')]);
    // Before the fix the prediction's stop was the only one: the learner heard the task
    // and its answer with no turn between them, and nothing was flagged.
    expect([...result.checks.keys()]).toEqual(['predict', 'task']);
    expect(result.initialPause).toBeUndefined();
    expect(result.order).toEqual(['speech', 'pause', 'speech', 'pause', 'speech']);
    expect(spoken(result.actions as never)).toBe(`أي ضلع أطول؟ | ⏸ | ${TASK} | ⏸ | ${ANSWER}`);
    // The turn is after the complete task and before every word and stroke of the answer.
    const turn = result.actions.findIndex((action) => action === result.checks.get('task'));
    const before = result.actions.slice(0, turn) as { text?: string }[];
    expect(before.some((action) => action.text?.includes(ANSWER))).toBe(false);
    expect(before.at(-1)!.text).toBe(TASK);
    expect(result.checks.get('task')).toMatchObject({
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    });
    // The existing teacher warning, on the task's own step.
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    expect(result.questionWarning?.boardTargets).toEqual([
      { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
    ]);
  });

  // Second review R2-01: the first fix removed the earlier stop here, on the evidence that
  // its words did not resemble the task. That evidence is negative and incomplete (a short
  // or reworded task looks the same), so every stop the writer returned is kept.
  it('keeps every stop the writer returned when it stopped at both', () => {
    const result = run([think('predict'), think('task')]);
    expect([...result.checks.keys()]).toEqual(['predict', 'task']);
    expect(result.order).toEqual(['speech', 'pause', 'speech', 'pause', 'speech']);
    expect(spoken(result.actions as never)).toBe(`أي ضلع أطول؟ | ⏸ | ${TASK} | ⏸ | ${ANSWER}`);
    expect(result.questionWarning).toBeUndefined();
  });

  it('places the turn at the task, with the warning, when the writer returned no stop', () => {
    const result = run([]);
    expect([...result.checks.keys()]).toEqual(['task']);
    expect(result.initialPause).toBeUndefined();
    expect(result.order).toEqual(['speech', 'pause', 'speech']);
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  it('changes nothing when the writer stopped at the task alone', () => {
    const result = run([think('task')]);
    expect([...result.checks.keys()]).toEqual(['task']);
    expect(result.order).toEqual(['speech', 'pause', 'speech']);
    expect(result.questionWarning).toBeUndefined();
  });

  it('never resumes twice at one place and never adds a graded action', () => {
    for (const rows of [
      [think('predict')],
      [think('predict'), think('task')],
      [],
      [think('task')],
    ]) {
      const result = run(rows);
      const ids = result.actions.filter((action) => action.type !== 'speech').map((a) => a.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(result.actions.some((action) => action.type === 'activity')).toBe(false);
      // No two stops with nothing said between them.
      expect(result.order.join(' ')).not.toContain('pause pause');
    }
  });

  it('treats a book check inside a worked example as the assigned task', () => {
    const embedded = nativeQuestionScope(
      outline('worked_example', 'مثال'),
      undefined,
      source,
      'MATH',
    );
    expect(embedded.required).toBe(true);
    const result = run([think('predict')], embedded);
    expect([...result.checks.keys()]).toEqual(['predict', 'task']);
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  describe('an episode labelled explanation that holds a required book task', () => {
    const mislabelled = nativeQuestionScope(
      outline('explanation', 'شرح'),
      undefined,
      source,
      'MATH',
    );

    it('is never invited to add an optional stop', () => {
      expect(mislabelled).toMatchObject({ required: false });
      expect(mislabelled.optionalStop).toBeUndefined();
      for (const profile of stopProfiles)
        expect(questionInstructions(mislabelled, false, profile)).toBe(
          questionInstructions(mislabelled),
        );
    });

    it('gives the task its turn when a prediction was the only stop', () => {
      const result = run([think('predict')], mislabelled);
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });

    it('deletes no stop on the role’s word alone', () => {
      const result = run([think('predict'), think('task')], mislabelled);
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(result.questionWarning).toBeUndefined();
    });

    it.each([
      ['السؤال ده من الحصة اللي فاتت.', 'خلصنا مراجعته من قبل.'],
      ['في الكتاب سؤال.', 'لن نحله اليوم.'],
      ['في الكتاب سؤال.', 'لن نعرض الحل اليوم.'],
    ])('keeps a standalone quotation out of both warning gates: %s', async (intro, end) => {
      for (const rows of [[], [think('predict')]]) {
        const program = lesson([
          ...(rows.length ? [step('predict', 'أي ضلع أطول؟')] : []),
          step('intro', intro),
          step('quote', TASK),
          step('end', end),
        ]);
        const scene = (result: ReturnType<typeof run>) =>
          ({
            id: 'scene',
            order: 1,
            type: 'whiteboard-episode',
            content: { type: 'whiteboard-episode', formatVersion: 1, program },
            actions: result.actions,
            generationIssues: result.questionWarning ? [result.questionWarning] : [],
          }) as never;
        const control = run(rows, { required: false, items: [] }, program);
        for (const profile of [undefined, 'math-board-3']) {
          const result = run(rows, mislabelled, JSON.parse(JSON.stringify(program)), profile);
          expect(result.actions).toEqual(control.actions);
          expect(result.questionWarning).toBeUndefined();
          expect(result.initialPause).toBeUndefined();
          expect(sceneMaterialFingerprint(scene(result))).toEqual(
            sceneMaterialFingerprint(scene(control)),
          );
          for (const gate of ['submit', 'approve']) {
            const warnings = await boardIssueWarnings({
              gate,
              version: {
                teachingMode: 'whiteboard',
                teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
              },
              scenes: async () => [scene(result)],
            } as never);
            expect(warnings).toEqual([]);
          }
        }
      }
    });

    it('protects an embedded ask and its explicit answer in the same sentence', () => {
      const mixed = lesson([step('mixed', TASK + ' ' + ANSWER), step('end', 'نكمل.')]);
      const result = run([], mislabelled, mixed);
      expect(result.actions[0]?.type).toBe('pause');
      expect(result.questionWarning?.boardTargets?.[0]?.stepId).toBe('mixed');
    });
    it('gives a task asked as its own sentence and then solved its turn, with no other stop', () => {
      const result = run([], mislabelled);
      expect([...result.checks.keys()]).toEqual(['task']);
      expect(result.order).toEqual(['speech', 'pause', 'speech']);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });

    const quoted = () =>
      lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('answer', 'الضلع المقابل للزاوية الأكبر.'),
        step('quote', `في مثال سابق كان السؤال ${TASK}`),
        step('next', 'والآن نتابع.'),
      ]);

    it.each([
      ['with no profile', undefined],
      ...stopProfiles.map((profile) => ['under ' + profile, profile] as [string, string]),
    ])('adds no stop and no review mark for a task that is only quoted, %s', (_, profile) => {
      for (const rows of [[think('predict')], []]) {
        const checks = checkedQuestions(quoted(), rows, mislabelled, false, profile);
        expect([...checks.checks.keys()]).toEqual(rows.length ? ['predict'] : []);
        expect(checks.initialPause).toBeUndefined();
        // No warning means no review issue, no acceptance at Submit or Approve, no review
        // target and no hold the writer did not ask for.
        expect(checks.questionWarning).toBeUndefined();
        const actions = episodeActions('scene', {
          content: { type: 'whiteboard-episode', formatVersion: 1, program: quoted() },
          scientificIssueReports: [],
          ...checks,
        });
        // Exactly the actions of the same reply with the quoted sentence left out.
        const plain = lesson(quoted().steps.filter((s) => s.id !== 'quote'));
        const expected = episodeActions('scene', {
          content: { type: 'whiteboard-episode', formatVersion: 1, program: plain },
          scientificIssueReports: [],
          ...checkedQuestions(plain, rows, mislabelled, false, profile),
        });
        expect(actions.map((a) => a.type)).toEqual(expected.map((a) => a.type));
        expect(actions.filter((a) => a.type !== 'speech')).toEqual(
          expected.filter((a) => a.type !== 'speech'),
        );
      }
    });

    it('keeps the real embedded assignment apart from the quote', () => {
      // The same steps, but the teacher asks the task itself and then solves it.
      const real = lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('answer', 'الضلع المقابل للزاوية الأكبر.'),
        step('task', TASK),
        step('solution', ANSWER),
      ]);
      const result = run([think('predict')], mislabelled, real);
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(spoken(result.actions as never)).toBe(
        `أي ضلع أطول؟ | ⏸ | الضلع المقابل للزاوية الأكبر. ${TASK} | ⏸ | ${ANSWER}`,
      );
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      expect(result.questionWarning?.boardTargets).toEqual([
        { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
      ]);
      // The gates' own test of this mark: a real one still needs the teacher's decision,
      // and the quoted episode above carries no mark for the gates to ask about.
      const scene = (program: WhiteboardProgram, checks: ReturnType<typeof run>) =>
        ({
          id: 'scene',
          type: 'whiteboard-episode',
          content: { type: 'whiteboard-episode', formatVersion: 1, program },
          actions: checks.actions,
          ...(checks.questionWarning ? { generationIssues: [checks.questionWarning] } : {}),
        }) as never;
      expect(isBoardReviewIssue(scene(real, result), WHITEBOARD_UNGRADED_CHECK)).toBe(true);
      const mention = run([think('predict')], mislabelled, quoted());
      expect(
        (scene(quoted(), mention) as { generationIssues?: unknown[] }).generationIssues,
      ).toBeUndefined();
      // Nothing follows the task: there is no solution to protect, so nothing is added.
      const last = lesson(real.steps.slice(0, 3));
      const ends = run([think('predict')], mislabelled, last);
      expect([...ends.checks.keys()]).toEqual(['predict']);
      expect(ends.questionWarning).toBeUndefined();
    });

    // Round 4, F4-04. «الحل لن نعرضه اليوم.» added a pause, a review mark and two
    // acceptances, while «لن نعرض الحل اليوم.» added nothing: the same statement, read by
    // its first word. An episode that is not an assigned task by its role now needs an
    // answer that is actually stated (a value), never a sentence about the solution.
    describe('a sentence about the solution is not its answer (F4-04)', () => {
      const about = [
        // The reported sentence and the five it was compared with.
        'الحل لن نعرضه اليوم.',
        'لن نعرض الحل اليوم.',
        'لن نحله اليوم.',
        'الحل سبق وشرحناه.',
        'السؤال ده من الحصة اللي فاتت.',
        'الإجابة مش هنقولها دلوقتي.',
        // Other wordings: postponed, recalled, found elsewhere, set aside.
        'الحل موجود في آخر الكتاب.',
        'الناتج هنعرفه الحصة الجاية.',
        'الجواب عندكم في الواجب.',
        'الترتيب ده شرحناه قبل كده.',
        'الحل في صفحة خمسين.',
        'النتيجة مش مهمة دلوقتي.',
        'والحل نخليه للحصة الجاية.',
        'الحل هو نفسه اللي شرحناه.',
        'الحل نبدأ فيه الحصة الجاية.',
      ];
      const stated = [
        ANSWER,
        'الإجابة خمسة.',
        'الحل هو س تساوي ثلاثة.',
        'الناتج ١٢.',
        'الناتج يساوي سبعة.',
        'والجواب ألف ثم جيم ثم باء.',
      ];
      const told = (end: string, intro = 'في الكتاب سؤال.', prediction = false) =>
        lesson([
          ...(prediction ? [step('predict', 'أي ضلع أطول؟')] : []),
          step('intro', intro),
          step('quote', TASK),
          step('end', end),
        ]);

      it.each(about)('adds nothing for «%s»', async (end) => {
        const seen = new Set<string>();
        for (const prediction of [false, true]) {
          const rows = prediction ? [think('predict')] : [];
          const program = told(end, 'في الكتاب سؤال.', prediction);
          // The same reply read with no cited task at all, and the same reply with the
          // quoted sentence left out: the references the result must equal.
          const control = run(rows, { required: false, items: [] }, program);
          const unquoted = lesson(program.steps.filter((s) => s.id !== 'quote'));
          const plain = run(rows, mislabelled, unquoted);
          const expected = await obligations(control, program);
          for (const profile of everyLabel) {
            // Fresh, and restored from a saved reply with the scope rebuilt from its units.
            for (const [reply, scope] of [
              [program, mislabelled],
              [
                JSON.parse(JSON.stringify(program)) as WhiteboardProgram,
                nativeQuestionScope(
                  outline('explanation', 'شرح'),
                  undefined,
                  JSON.parse(JSON.stringify(source)),
                  'MATH',
                ),
              ],
            ] as const) {
              const result = run(rows, scope, reply, profile);
              expect([...result.checks.keys()]).toEqual(prediction ? ['predict'] : []);
              expect(result.initialPause).toBeUndefined();
              expect(result.questionWarning).toBeUndefined();
              expect(result.actions).toEqual(control.actions);
              expect(result.actions.filter((a) => a.type !== 'speech')).toEqual(
                plain.actions.filter((a) => a.type !== 'speech'),
              );
              const now = await obligations(result, reply);
              expect(now).toEqual(expected);
              expect(now).toMatchObject({ submit: [], approve: [], reviewIssue: false });
              expect(now.held).toBe(prediction);
              seen.add(JSON.stringify([now.submit, now.approve, now.held, result.order]));
            }
          }
        }
        // One result with a prediction stop and one without, whatever the label.
        expect(seen.size).toBe(2);
      });

      it('gives every such sentence the same obligations: none', async () => {
        const results = new Set<string>();
        for (const end of about) {
          const program = told(end);
          const result = run([], mislabelled, program);
          const { submit, approve, held, reviewIssue } = await obligations(result, program);
          results.add(JSON.stringify([result.order, submit, approve, held, reviewIssue]));
        }
        expect([...results]).toEqual([JSON.stringify([['speech'], [], [], false, false])]);
      });

      it.each(stated)('still gives the task its turn when «%s» answers it', async (end) => {
        // Whatever sentence introduced the task: a framing never removes a possible turn.
        for (const intro of ['في الكتاب سؤال.', 'السؤال ده من الحصة اللي فاتت.', 'والآن.'])
          for (const profile of stopProfiles) {
            const program = told(end, intro);
            const result = run([], mislabelled, program, profile);
            expect([...result.checks.keys()]).toEqual(['quote']);
            expect(result.initialPause).toBeUndefined();
            // The turn is after the complete task and before every word of the answer.
            expect(spoken(result.actions as never)).toBe(`${intro} ${TASK} | ⏸ | ${end}`);
            expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
            expect(result.questionWarning?.boardTargets).toEqual([
              { stepId: 'quote', message: expect.stringContaining('سؤال الكتاب') },
            ]);
            expect(await obligations(result, program)).toMatchObject({
              submit: [WHITEBOARD_UNGRADED_CHECK],
              approve: [WHITEBOARD_UNGRADED_CHECK],
              reviewIssue: true,
              held: true,
            });
          }
      });

      it('keeps an answer written on the board, or said in the task’s own step', () => {
        const written = lesson([
          step('quote', TASK),
          { ...step('end', 'نكمل.'), ops: [{ op: 'write', id: 'w', text: 'الإجابة: ٥' }] },
        ]);
        expect([...run([], mislabelled, written).checks.keys()]).toEqual(['quote']);
        const joined = lesson([step('mixed', TASK + ' الإجابة خمسة.'), step('end', 'نكمل.')]);
        const result = run([], mislabelled, joined);
        expect(result.actions[0]?.type).toBe('pause');
        expect(result.questionWarning?.boardTargets?.[0]?.stepId).toBe('mixed');
        // The same step with a sentence about the solution: nothing to protect.
        const talk = lesson([step('mixed', TASK + ' الحل لن نعرضه اليوم.'), step('end', 'نكمل.')]);
        const left = run([], mislabelled, talk);
        expect(left.order).toEqual(['speech']);
        expect(left.questionWarning).toBeUndefined();
      });

      it('adds nothing where an answer word states no value: the limit of this evidence', () => {
        // A method or an answer in words after «الحل» is not a stated value. In a role
        // that is not an assignment the reply is left as written, as it was before this
        // work (091bf428). An assigned role does not depend on this reading at all.
        for (const end of ['الحل نبدأ بطرح اثنين من الطرفين.', 'الحل هو المثلث قائم الزاوية.']) {
          const result = run([], mislabelled, told(end));
          expect(result.order).toEqual(['speech']);
          expect(result.questionWarning).toBeUndefined();
        }
      });

      it('never removes a stop the writer returned, whatever is said after the task', () => {
        for (const end of [...about, ...stated])
          for (const profile of everyLabel) {
            const result = run([think('quote')], mislabelled, told(end), profile);
            expect([...result.checks.keys()]).toEqual(['quote']);
            expect(result.questionWarning).toBeUndefined();
            expect(spoken(result.actions as never)).toBe(`في الكتاب سؤال. ${TASK} | ⏸ | ${end}`);
          }
      });

      it('leaves an assigned task exactly as protected as before', () => {
        // The role makes it an assignment: its turn never depended on what follows.
        for (const end of [...about, ...stated]) {
          const program = lesson([step('task', TASK), step('end', end)]);
          const none = run([], assigned, program);
          expect([...none.checks.keys()]).toEqual(['task']);
          expect(spoken(none.actions as never)).toBe(`${TASK} | ⏸ | ${end}`);
          expect(none.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
          const own = run([think('task')], assigned, program);
          expect([...own.checks.keys()]).toEqual(['task']);
          expect(own.questionWarning).toBeUndefined();
        }
      });
    });
  });

  it('keeps the stop of every assigned task, and the stop before them too', () => {
    const second = 'اكتب أضلاع المثلث مرتبة من الأقصر إلى الأطول.';
    const both = nativeQuestionScope(
      outline('check_understanding'),
      undefined,
      [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text: `1) ${TASK}\n2) ${second}` }],
      'MATH',
    );
    expect(both.taskLines).toHaveLength(2);
    const adjacent = lesson([
      step('one', TASK),
      step('two', second),
      step('answer', ANSWER + ' والأضلاع باء جيم ثم ألف جيم ثم ألف باء.'),
    ]);
    const together = run([think('two')], both, adjacent);
    expect(together.questionWarning).toBeUndefined();
    expect([...together.checks.keys()]).toEqual(['two']);
    expect(together.actions[0]).toMatchObject({ text: TASK + ' ' + second });
    const early = run([think('one')], both, adjacent);
    expect([...early.checks.keys()]).toEqual(['one', 'two']);
    const program = lesson([
      step('predict', 'أي ضلع أطول؟'),
      step('task', TASK),
      step('answer', ANSWER),
      step('task-2', second),
      step('answer-2', 'الأضلاع باء جيم ثم ألف جيم ثم ألف باء.'),
    ]);
    const kept = run([think('task'), think('task-2')], both, program);
    expect([...kept.checks.keys()]).toEqual(['task', 'task-2']);
    expect(kept.questionWarning).toBeUndefined();
    const withPrediction = run([think('predict'), think('task'), think('task-2')], both, program);
    expect([...withPrediction.checks.keys()]).toEqual(['predict', 'task', 'task-2']);
    expect(withPrediction.questionWarning).toBeUndefined();
    // A second assigned task that got no stop of its own is given one, with the warning:
    // the first task's stop never stands in for it.
    const firstOnly = run([think('task')], both, program);
    expect([...firstOnly.checks.keys()]).toEqual(['task', 'task-2']);
    expect(firstOnly.questionWarning?.boardTargets).toEqual([
      { stepId: 'task-2', message: expect.stringContaining('سؤال الكتاب') },
    ]);
    const secondOnly = run([think('task-2')], both, program);
    expect([...secondOnly.checks.keys()].sort()).toEqual(['task', 'task-2']);
    expect(spoken(secondOnly.actions as never)).toBe(
      `أي ضلع أطول؟ ${TASK} | ⏸ | ${ANSWER} ${second} | ⏸ | الأضلاع باء جيم ثم ألف جيم ثم ألف باء.`,
    );
    expect(secondOnly.questionWarning?.boardTargets).toEqual([
      { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
    ]);
  });

  it('keeps a full-task thinking stop followed by its verified numeric check', () => {
    const graded: QuestionScope = {
      items: [],
      required: true,
      requireAnswer: true,
      subject: 'MATH',
      taskLines: ['اوجد قياس الزاويه الثالثه في المثلث'],
    };
    const program = lesson([
      step('predict', 'أي زاوية تتوقعونها أكبر؟'),
      step('task', 'أوجد قياس الزاوية الثالثة في المثلث.'),
      step('number', 'اكتبوا قياس الزاوية الثالثة.'),
      step('work', 'نطرح مجموع الزاويتين من مئة وثمانين.', '180 - 119 = 61'),
    ]);
    const rows = [think('task'), { afterStepId: 'number', seconds: 45, equationId: 'work-eq' }];
    const pair = run(rows, graded, program);
    expect([...pair.checks.keys()]).toEqual(['task', 'number']);
    expect(pair.checks.get('task')?.type).toBe('pause');
    expect(pair.checks.get('number')).toMatchObject({
      type: 'activity',
      key: { kind: 'numeric', value: '61' },
    });
    expect(pair.questionWarning).toBeUndefined();
    // With a stop before it: the pair is untouched, and so is that stop (R2-01).
    const withPrediction = run([think('predict'), ...rows], graded, program);
    expect([...withPrediction.checks.keys()]).toEqual(['predict', 'task', 'number']);
    expect(withPrediction.checks.get('number')?.type).toBe('activity');
    expect(withPrediction.questionWarning).toBeUndefined();
  });

  it('never grades a key it cannot verify, with or without a prediction', () => {
    const invalid = { afterStepId: 'task', seconds: 30, prompt: 'كم الناتج؟', answer: '42' };
    for (const rows of [[invalid], [think('predict'), invalid]]) {
      const result = run(rows);
      expect(result.actions.some((action) => action.type === 'activity')).toBe(false);
      expect(result.checks.get('task')?.type).toBe('pause');
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    }
  });

  it('keeps today’s safe fallback when the task cannot be found whole in a spoken step', () => {
    // Asked in other words: every stop is kept and nothing is flagged, as today.
    const paraphrased = lesson([
      step('predict', 'أي ضلع أطول؟'),
      step('task', 'يلا نرتّب الزوايا من الصغيرة للكبيرة.'),
      step('answer', ANSWER),
    ]);
    const both = run([think('predict'), think('task')], assigned, paraphrased);
    expect([...both.checks.keys()]).toEqual(['predict', 'task']);
    expect(both.questionWarning).toBeUndefined();
    // No stop at all: the conservative pause before the scene, with the warning.
    const none = run([], assigned, paraphrased);
    expect(none.checks.size).toBe(0);
    expect(none.initialPause).toMatchObject({ type: 'pause', resume: 'learner' });
    expect(none.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  it('keeps the conservative pause for a foreign or a silent step', () => {
    const foreign = run([think('missing')]);
    expect(foreign.initialPause).toMatchObject({ type: 'pause', resume: 'learner' });
    expect(foreign.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    const silent = lesson([
      step('predict', 'أي ضلع أطول؟'),
      step('task', TASK),
      step('quiet', ''),
      step('answer', ANSWER),
    ]);
    const result = run([think('predict')], assigned, silent);
    expect(result.checks.size).toBe(0);
    expect(result.initialPause?.type).toBe('pause');
    expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
  });

  // Second review R2-06. The first version of this test accepted several optional
  // predictions under a stop profile, against the owner decision (zero or one). The limit
  // is applied by simply not holding a later one: never a refusal, a warning or a retry.
  describe('an eligible explanation that sets no learner task', () => {
    const free: QuestionScope = { items: [], required: false, subject: 'MATH', optionalStop: true };
    const talk = () =>
      lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('answer', 'الضلع المقابل للزاوية الأكبر.'),
        step('again', 'وأي زاوية أصغر؟'),
        step('answer-2', 'المقابلة للضلع الأقصر.'),
        step('more', 'وماذا لو تساوى ضلعان؟'),
        step('answer-3', 'تتساوى الزاويتان المقابلتان.'),
      ]);
    const three = [think('predict'), think('again'), think('more')];

    it('is read exactly as before with no stop profile, whatever the number of stops', () => {
      for (const label of otherLabels)
        for (const rows of [[], three.slice(0, 1), three.slice(0, 2), three]) {
          const result = checkedQuestions(talk(), rows, free, false, label);
          expect(result.checks.size).toBe(rows.length);
          expect(result.questionWarning).toBeUndefined();
        }
    });

    it.each(stopProfiles)('holds none, one, or the first of several under %s', (profile) => {
      for (const rows of [[], three.slice(0, 1), three.slice(0, 2), three]) {
        const result = checkedQuestions(talk(), rows, free, false, profile);
        expect([...result.checks.keys()]).toEqual(rows.length ? ['predict'] : []);
        expect(result.initialPause).toBeUndefined();
        expect(result.questionWarning).toBeUndefined();
      }
    });

    it.each(['طلع قيمة س الحين.', 'قوم بجمع ثلاثة واثنين.', TASK, 'أي زاوية أصغر؟'])(
      'keeps a second independent or ambiguous turn: %s',
      (task) => {
        for (const subtype of ['CORE_CONCEPT', 'REAL_WORLD_LINK']) {
          const scope = nativeQuestionScope(
            outline('explanation'),
            undefined,
            [{ id: 'task', subtype, text: subtype === 'CORE_CONCEPT' ? 'فكرة.' : task }],
            'MATH',
          );
          const program = lesson([
            step('predict', 'أي رقم تتوقع؟'),
            step('data', 'قدامك ثلاثة واثنين.'),
            step('ask', task),
            step('answer', 'الإجابة خمسة.', 'x=5'),
          ]);
          for (const label of [undefined, 'math-board-3']) {
            const result = checkedQuestions(
              program,
              [think('predict'), think('ask')],
              scope,
              false,
              label,
            );
            expect([...result.checks.keys()]).toEqual(['predict', 'ask']);
            expect(result.questionWarning).toBeUndefined();
            const actions = episodeActions('s', {
              content: { type: 'whiteboard-episode', formatVersion: 1, program },
              scientificIssueReports: [],
              ...result,
            });
            expect(actions.map((a) => a.type)).toEqual([
              'speech',
              'pause',
              'speech',
              'pause',
              'speech',
            ]);
            expect(actions[2]).toMatchObject({ text: 'قدامك ثلاثة واثنين. ' + task });
          }
        }
      },
    );

    it.each(stopProfiles)('never drops a stop that may be required under %s', (profile) => {
      // Not positively eligible: every stop stays.
      for (const scope of [
        { ...free, optionalStop: undefined },
        { ...free, optionalStop: false },
        assigned,
      ] as QuestionScope[]) {
        const result = checkedQuestions(talk(), three, scope, false, profile);
        expect([...result.checks.keys()]).toEqual(['predict', 'again', 'more']);
      }
      // The teacher words the second stop as an independent try: it stays.
      const invited = talk();
      invited.steps[2] = step('again', 'جرّبوا تحلّونها بنفسكم قبل ما نشوف الحل.') as never;
      const kept = checkedQuestions(invited, three, free, false, profile);
      expect([...kept.checks.keys()]).toEqual(['predict', 'again']);
      expect(kept.questionWarning).toBeUndefined();
      // A fallback or a review mark anywhere: nothing is normalised.
      const marked = checkedQuestions(talk(), [...three, think('missing')], free, false, profile);
      expect(marked.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      expect([...marked.checks.keys()]).toEqual(['predict', 'again', 'more']);
    });
  });

  // Second review R2-01: a short first task («صنّف المثلث.») is not a line the engine can
  // find, so "every task was found" was never true. Its stop was deleted and the learner
  // heard its answer with no turn.
  describe('two independent turns in one book check (R2-01)', () => {
    const SHORT = 'صنّف المثلث.';
    const SHORT_ANSWER = 'المثلث قائم الزاوية.';
    const two = (text: string) =>
      nativeQuestionScope(
        outline('check_understanding'),
        undefined,
        [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text }],
        'MATH',
      );
    const program = (first = SHORT, second = TASK) =>
      lesson([
        step('first', first),
        step('first-answer', SHORT_ANSWER),
        step('second', second),
        step('second-answer', ANSWER),
      ]);
    const expectBothTurns = (result: ReturnType<typeof run>, first = SHORT, second = TASK) => {
      expect([...result.checks.keys()]).toEqual(['first', 'second']);
      expect(result.order).toEqual(['speech', 'pause', 'speech', 'pause', 'speech']);
      // Each pause comes before its own answer is said.
      expect(spoken(result.actions as never)).toBe(
        `${first} | ⏸ | ${SHORT_ANSWER} ${second} | ⏸ | ${ANSWER}`,
      );
      expect(result.questionWarning).toBeUndefined();
    };

    it.each([
      ['with no profile', undefined],
      ...stopProfiles.map((profile) => ['under ' + profile, profile] as [string, string]),
    ])('keeps both learner pauses, each before its own answer, %s', (_, profile) => {
      const scope = two(`${SHORT}\n${TASK}`);
      // Only the long sentence can be located: the short one is not in the list.
      expect(scope.taskLines).toEqual(['رتب زوايا المثلث من الاصغر الي الاكبر']);
      const checks = checkedQuestions(
        program(),
        [think('first'), think('second')],
        scope,
        false,
        profile,
      );
      const actions = episodeActions('scene', {
        content: { type: 'whiteboard-episode', formatVersion: 1, program: program() },
        scientificIssueReports: [],
        ...checks,
      });
      expectBothTurns({ ...checks, actions, order: actions.map((a) => a.type) });
    });

    it('keeps both when the two tasks come from two source units', () => {
      const scope = nativeQuestionScope(
        {
          ...(outline('check_understanding') as object),
          sourceContentUnitIds: ['a', 'b'],
        } as never,
        undefined,
        [
          { id: 'a', subtype: 'CHECK_UNDERSTANDING', text: SHORT },
          { id: 'b', subtype: 'CHECK_UNDERSTANDING', text: TASK },
        ],
        'MATH',
      );
      expectBothTurns(run([think('first'), think('second')], scope, program()));
    });

    it('keeps both when both tasks are short, or both are asked in other words', () => {
      const short = two(`${SHORT}\nاذكر السبب.`);
      expect(short.taskLines).toBeUndefined();
      expectBothTurns(
        run([think('first'), think('second')], short, program(SHORT, 'اذكر السبب.')),
        SHORT,
        'اذكر السبب.',
      );
      const reworded = program('يلا نصنّف هذا المثلث.', 'ونرتّب زواياه من الصغيرة للكبيرة.');
      expectBothTurns(
        run([think('first'), think('second')], two(`${SHORT}\n${TASK}`), reworded),
        'يلا نصنّف هذا المثلث.',
        'ونرتّب زواياه من الصغيرة للكبيرة.',
      );
    });

    it('keeps a fallback pause beside a real turn', () => {
      // The second row cannot be verified: it becomes the existing ungraded pause.
      const invalid = { afterStepId: 'second', seconds: 30, prompt: 'كم الناتج؟', answer: '42' };
      const result = run([think('first'), invalid], two(`${SHORT}\n${TASK}`), program());
      expect([...result.checks.keys()]).toEqual(['first', 'second']);
      expect([...result.checks.values()].every((hold) => hold.type === 'pause')).toBe(true);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });
  });

  // Second review R2-02: a stop was credited to the task because its words resembled it,
  // or merely because it came somewhere after the task.
  describe('the turn of the task itself (R2-02)', () => {
    const expectTurnAtTask = (result: ReturnType<typeof run>, prediction: string) => {
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(spoken(result.actions as never)).toBe(`${prediction} | ⏸ | ${TASK} | ⏸ | ${ANSWER}`);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      expect(result.questionWarning?.boardTargets).toEqual([
        { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
      ]);
    };

    it.each(['ما علاقة زوايا المثلث بأضلاعه؟', 'أي ضلع أطول؟'])(
      'is not satisfied by a stop on the earlier question «%s»',
      (prediction) => {
        const program = lesson([
          step('predict', prediction),
          step('task', TASK),
          step('answer', ANSWER, 'A < B < C'),
        ]);
        expectTurnAtTask(run([think('predict')], assigned, program), prediction);
      },
    );

    it('is not satisfied by a stop that comes after the solution', () => {
      const result = run([think('answer')]);
      // The late stop is kept; the turn is placed after the task, before the answer.
      expect([...result.checks.keys()]).toEqual(['answer', 'task']);
      expect(spoken(result.actions as never)).toBe(`أي ضلع أطول؟ ${TASK} | ⏸ | ${ANSWER} | ⏸`);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });

    it('does not let a closing sentence validate a stop after the solution', () => {
      const program = lesson([
        step('task', TASK),
        step('answer', ANSWER),
        step('end', 'ننتقل الآن.'),
      ]);
      const result = run([think('answer')], assigned, program);
      expect(result.order).toEqual(['speech', 'pause', 'speech', 'pause', 'speech']);
      expect(result.actions[0]).toMatchObject({ text: TASK });
    });

    it.each([ANSWER, 'تبدأ من الضلع الأقصر دائماً.'])(
      'does not release a printed solution or hint as givens: %s',
      (line) => {
        const scope = nativeQuestionScope(
          outline('check_understanding'),
          undefined,
          [{ ...source[0]!, text: TASK + '\n' + line }],
          'MATH',
        );
        const program = lesson([step('task', TASK), step('hint', line), step('answer', ANSWER)]);
        const result = run([], scope, program);
        expect([...result.checks.keys()]).toEqual(['task']);
        expect(result.actions[0]).toMatchObject({ text: TASK });
      },
    );

    it('does not let a quote or written heading consume the later request', () => {
      const quote = { ...step('quote', 'سبق أن قلنا ' + TASK), ops: [{ op: 'write', text: TASK }] };
      const result = run(
        [think('predict')],
        assigned,
        lesson([
          quote,
          step('predict', 'أي ضلع أطول؟'),
          step('task', TASK),
          step('answer', ANSWER),
        ]),
      );
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
    });

    it('chooses the actual task after a standalone quotation and a prediction', () => {
      const result = run(
        [think('predict')],
        assigned,
        lesson([
          step('quote', TASK),
          step('predict', 'أي ضلع أطول؟'),
          step('task', TASK),
          step('answer', ANSWER),
        ]),
      );
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(result.actions.at(-1)).toMatchObject({ text: ANSWER });
    });

    it('leaves a neutral invitation alone and guards a late stop on a hint', () => {
      const ok = run(
        [think('task')],
        assigned,
        lesson([step('task', TASK + ' خذ وقتك.'), step('answer', ANSWER)]),
      );
      expect(ok.initialPause).toBeUndefined();
      expect(ok.questionWarning).toBeUndefined();
      const late = run(
        [think('hint')],
        assigned,
        lesson([
          step('task', TASK),
          step('hint', 'تبدأ من الضلع الأقصر دائماً.'),
          step('answer', ANSWER),
        ]),
      );
      expect(late.actions[0]).toMatchObject({ text: TASK });
      expect(late.actions[1]?.type).toBe('pause');
    });

    it('protects a joint speech or board reveal before the first step', () => {
      for (const mixed of [
        step('task', TASK + ' ' + ANSWER),
        step('task', TASK, 'A < B < C'),
        {
          ...step('task', TASK),
          ops: [{ op: 'transform', target: 'comparison', text: 'A < B < C' }],
        },
        {
          ...step('task', TASK + ' خذ وقتك. ' + ANSWER),
          sentences: [TASK, 'خذ وقتك.', ANSWER].map((text, i) => ({ id: 's' + i, text })),
        },
        { ...step('task', TASK), ops: [{ op: 'write', text: ANSWER }] },
      ]) {
        const result = run([], assigned, lesson([mixed, step('end', 'نكمل.')]));
        expect(result.actions[0]?.type).toBe('pause');
        expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      }
    });

    it('keeps a turn after the last given even with an earlier think', () => {
      for (const text of ['أطوال الأضلاع هي ثلاثة وأربعة وخمسة.', 'انظروا إلى الشكل.']) {
        const result = run(
          [think('task')],
          assigned,
          lesson([step('task', TASK), step('given', text), step('solution', ANSWER)]),
        );
        expect([...result.checks.keys()]).toEqual(['task', 'given']);
      }
    });

    it('finishes the question with its picture, keeping the earlier writer turn', () => {
      const diagram = {
        ...step('diagram', 'قدامك الآن المثلث.'),
        ops: [{ op: 'image', id: 'triangle', alt: 'مثلث' }],
      };
      const result = run(
        [think('task')],
        assigned,
        lesson([step('task', TASK), diagram, step('solution', ANSWER)]),
      );
      expect([...result.checks.keys()]).toEqual(['task', 'diagram']);
      expect(result.actions[2]).toMatchObject({ text: diagram.say });
      expect(result.actions[3]?.type).toBe('pause');
    });

    it('does not lend another task its printed equation', () => {
      const given = 'في المثلث ألف باء جيم الضلع ألف باء أقصر الأضلاع.';
      const scope = nativeQuestionScope(
        outline('check_understanding'),
        undefined,
        [
          {
            ...source[0]!,
            text: TASK + '\nاكتب أضلاع المثلث مرتبة من الأقصر إلى الأطول.\n' + given,
          },
        ],
        'MATH',
      );
      const result = run(
        [],
        scope,
        lesson([step('task', TASK), step('work', given, 'A < B < C'), step('solution', ANSWER)]),
      );
      expect([...result.checks.keys()]).toEqual(['task']);
    });

    it('comes after the book’s own givens when they follow the task', () => {
      const givens = 'في المثلث ألف باء جيم الضلع ألف باء أقصر الأضلاع.';
      const scope = nativeQuestionScope(
        outline('check_understanding'),
        undefined,
        [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text: `${TASK}\n${givens}` }],
        'MATH',
      );
      expect(scope.taskGivens).toHaveLength(1);
      const leaked = run(
        [think('givens')],
        scope,
        lesson([step('task', TASK), step('givens', givens, 'A < B < C'), step('answer', ANSWER)]),
      );
      expect(leaked.actions[0]).toMatchObject({ text: TASK });
      expect(leaked.actions[1]?.type).toBe('pause');
      const program = lesson([
        step('task', TASK),
        step('givens', givens, 'AB < BC'),
        step('answer', ANSWER),
      ]);
      // The writer stopped after the givens: that is the turn, nothing is added.
      const kept = run([think('givens')], scope, program);
      expect([...kept.checks.keys()]).toEqual(['givens']);
      expect(kept.questionWarning).toBeUndefined();
      // No stop at all: the engine's stop goes after the givens, never before them.
      const placed = run([], scope, program);
      expect([...placed.checks.keys()]).toEqual(['givens']);
      expect(spoken(placed.actions as never)).toBe(`${TASK} ${givens} | ⏸ | ${ANSWER}`);
      expect(placed.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });

    it('leaves the writer’s stop alone when a step of its own stands between', () => {
      // A figure or a reminder before the stop is not for wording to judge: log only.
      const program = lesson([
        step('task', TASK),
        step('figure', 'انظروا إلى الشكل.', '\\triangle ABC'),
        step('answer', ANSWER),
      ]);
      const result = run([think('figure')], assigned, program);
      expect([...result.checks.keys()]).toEqual(['figure']);
      expect(result.questionWarning).toBeUndefined();
    });

    it('finds a task split over two steps, and its turn after the second', () => {
      const program = lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('half', 'رتّب زوايا المثلث'),
        step('rest', 'من الأصغر إلى الأكبر.'),
        step('answer', ANSWER),
      ]);
      const result = run([think('predict')], assigned, program);
      expect([...result.checks.keys()]).toEqual(['predict', 'rest']);
      expect(spoken(result.actions as never)).toBe(
        `أي ضلع أطول؟ | ⏸ | رتّب زوايا المثلث من الأصغر إلى الأكبر. | ⏸ | ${ANSWER}`,
      );
      // A stop in the middle of the task is not the turn on the complete task.
      const middle = run([think('half')], assigned, program);
      expect([...middle.checks.keys()]).toEqual(['half', 'rest']);
      expect(middle.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });

    it.each([
      ['other diacritics', 'رَتِّبْ زوايا المثلث من الأصغر إلى الأكبر.'],
      ['the class addressed', 'رتّبوا زوايا المثلث من الأصغر إلى الأكبر.'],
      ['a lead-in', 'السؤال يقول: رتّب زوايا المثلث من الأصغر إلى الأكبر.'],
    ])('finds the task with %s', (_, wording) => {
      const program = lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('task', wording),
        step('answer', ANSWER),
      ]);
      const result = run([think('predict')], assigned, program);
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
    });

    it('reads Arabic and Latin digits as the same task', () => {
      const scope = nativeQuestionScope(
        outline('check_understanding'),
        undefined,
        [
          {
            id: 'task',
            subtype: 'CHECK_UNDERSTANDING',
            text: 'اكتب أضلاع المثلث الذي زواياه 30 و60 و90 مرتبة.',
          },
        ],
        'MATH',
      );
      const program = lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('task', 'اكتب أضلاع المثلث الذي زواياه ٣٠ و٦٠ و٩٠ مرتبة.'),
        step('answer', ANSWER),
      ]);
      const result = run([think('predict')], scope, program);
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
    });

    it('acts on nothing when the task is asked in other words: every stop stays', () => {
      const program = lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('task', 'يلا نرتّب الزوايا من الصغيرة للكبيرة.'),
        step('answer', ANSWER),
      ]);
      for (const rows of [[think('predict')], [think('task')], [think('predict'), think('task')]]) {
        const result = run(rows, assigned, program);
        expect([...result.checks.keys()]).toEqual(rows.map((row) => row.afterStepId));
        expect(result.questionWarning).toBeUndefined();
      }
    });

    it('finds a task that is only written on the board', () => {
      const written = {
        ...step('task', 'السؤال أمامكم على السبورة.'),
        ops: [{ op: 'write' as const, id: 'task-text', x: 100, y: 100, text: TASK }],
      };
      const program = lesson([step('predict', 'أي ضلع أطول؟'), written, step('answer', ANSWER)]);
      const result = run([think('predict')], assigned, program as never);
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      // A picture's description or a formula is never the task being asked.
      const described = {
        ...step('task', 'انظروا إلى الصورة.'),
        ops: [{ op: 'image' as const, id: 'pic', x: 0, y: 0, width: 10, height: 10, alt: TASK }],
      };
      const unseen = lesson([step('predict', 'أي ضلع أطول؟'), described, step('answer', ANSWER)]);
      const left = run([think('predict')], assigned, unseen as never);
      expect([...left.checks.keys()]).toEqual(['predict']);
      expect(left.questionWarning).toBeUndefined();
    });

    it('marks a task and its answer said in one step for the teacher, with no stop lost', () => {
      const program = lesson([
        step('predict', 'أي ضلع أطول؟'),
        step('task', `${TASK} ${ANSWER}`),
        step('next', 'ننتقل إلى الفكرة التالية.'),
      ]);
      const result = run([think('predict')], assigned, program);
      // The existing prediction is the last safe boundary before the mixed step.
      expect([...result.checks.keys()]).toEqual(['predict']);
      expect(result.actions[1]?.type).toBe('pause');
      expect(result.questionWarning?.boardTargets?.[0]?.stepId).toBe('task');
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      expect(result.actions.some((action) => action.type === 'activity')).toBe(false);
    });

    it('keeps a verified activity as the task’s turn', () => {
      const graded: QuestionScope = {
        items: [],
        required: true,
        requireAnswer: true,
        subject: 'MATH',
        taskLines: ['اوجد قياس الزاويه الثالثه في المثلث'],
      };
      const program = lesson([
        step('predict', 'ما علاقة قياس الزاوية الثالثة بالمثلث؟'),
        step('task', 'أوجد قياس الزاوية الثالثة في المثلث.'),
        step('work', 'نطرح مجموع الزاويتين من مئة وثمانين.', '180 - 119 = 61'),
      ]);
      const result = run(
        [think('predict'), { afterStepId: 'task', seconds: 45, equationId: 'work-eq' }],
        graded,
        program,
      );
      expect([...result.checks.keys()]).toEqual(['predict', 'task']);
      expect(result.checks.get('task')).toMatchObject({
        type: 'activity',
        key: { kind: 'numeric', value: '61' },
      });
      expect(result.questionWarning).toBeUndefined();
    });
  });

  // Round 4, F4-03. A task shown with the equation the book prints for it was read as a
  // task that discloses its own answer: any ink with «=» or «<» on the task's step counted.
  // The writer's safe stop was kept, a pause before the scene was added, and the teacher
  // and the reviewer both had to accept a mark. What the trusted source prints with the
  // task is its supplied data; ink the source does not print is still protected.
  describe('supplied data drawn with the task (F4-03)', () => {
    const SOLVE = 'حل المعادلة التالية لإيجاد قيمة س.';
    const SOLUTION = 'نطرح اثنين من الطرفين.';
    const scopeOf = (
      text: string,
      teachingRole = 'check_understanding',
      subject: string | null = null,
    ) =>
      nativeQuestionScope(
        outline(teachingRole),
        undefined,
        [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text }],
        subject,
      );
    const drawn = (id: string, text: string, ops: object[]) => ({ ...step(id, text), ops });
    const equation = (id: string, latex: string) => ({ op: 'equation', id, x: 100, y: 100, latex });
    const solved = step('solution', SOLUTION, 'x = 3');
    /** Exactly the reply as the writer returned it: its stop, no other, and no mark. */
    const expectUntouched = async (
      result: ReturnType<typeof run>,
      program: WhiteboardProgram,
      holds = ['task'],
    ) => {
      expect([...result.checks.keys()]).toEqual(holds);
      expect(result.initialPause).toBeUndefined();
      expect(result.questionWarning).toBeUndefined();
      // The reading of the same reply before any task sentence was located.
      const before = run(
        holds.map(think),
        { items: [], required: true, requireAnswer: false },
        program,
      );
      expect(result.actions).toEqual(before.actions);
      expect(await obligations(result, program)).toEqual(await obligations(before, program));
      expect(await obligations(result, program)).toMatchObject({
        submit: [],
        approve: [],
        reviewIssue: false,
      });
    };

    it.each(everyLabel)(
      'adds nothing when the printed equation is drawn with the task, under label %s',
      async (profile) => {
        const scope = scopeOf(SOLVE + '\nx + 2 = 5');
        expect(scope).toMatchObject({ required: true, requireAnswer: false });
        const program = lesson([step('task', SOLVE, 'x + 2 = 5'), solved]);
        const result = run([think('task')], scope, program, profile);
        await expectUntouched(result, program);
        expect(result.order).toEqual(['speech', 'pause', 'speech']);
        expect(spoken(result.actions as never)).toBe(`${SOLVE} | ⏸ | ${SOLUTION}`);
        // The given is on the board at the stop. The solution is not.
        expect(inkThrough(program, 'task')).toEqual(['x + 2 = 5']);
        // A saved reply read again, with the scope rebuilt from its units.
        const restored = JSON.parse(JSON.stringify(program)) as WhiteboardProgram;
        await expectUntouched(
          run([think('task')], scopeOf(SOLVE + '\nx + 2 = 5'), restored, profile),
          restored,
        );
      },
    );

    it('keeps the full-task stop and its verified numeric check beside the given', async () => {
      const scope = scopeOf(SOLVE + '\nx + 2 = 5', 'check_understanding', 'MATH');
      expect(scope).toMatchObject({ required: true, requireAnswer: true });
      const program = lesson([
        step('task', SOLVE, 'x + 2 = 5'),
        step('number', 'اكتبوا قيمة س.'),
        step('work', 'نطرح اثنين من خمسة.', '5 - 2 = 3'),
      ]);
      const rows = [think('task'), { afterStepId: 'number', seconds: 45, equationId: 'work-eq' }];
      for (const profile of everyLabel) {
        const result = run(rows, scope, program, profile);
        expect([...result.checks.keys()]).toEqual(['task', 'number']);
        expect(result.checks.get('number')).toMatchObject({
          type: 'activity',
          key: { kind: 'numeric', value: '3' },
        });
        expect(result.initialPause).toBeUndefined();
        expect(result.questionWarning).toBeUndefined();
        expect(result.order).toEqual(['speech', 'pause', 'speech', 'activity', 'speech']);
        expect(await obligations(result, program)).toMatchObject({ submit: [], approve: [] });
      }
      // The check the engine cannot grade is still marked, as before: only a thinking
      // stop where a graded answer is required.
      const ungraded = run([think('task')], scope, program);
      expect(ungraded.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      expect(ungraded.actions.some((action) => action.type === 'activity')).toBe(false);
    });

    const supplied: [string, string, object[]][] = [
      ['an inline equation', 'حل المعادلة x + 2 = 5 لإيجاد قيمة س.', [equation('g', 'x+2=5')]],
      ['an inequality', SOLVE + '\nx + 2 < 5', [equation('g', 'x + 2 \\lt 5')]],
      ['a plain inequality sign', SOLVE + '\nx + 2 > 5', [equation('g', 'x + 2 > 5')]],
      [
        'a written expression',
        SOLVE + '\nx + 2 = 5',
        [{ op: 'write', id: 'g', text: 'x + 2 = 5' }],
      ],
      [
        'transform text',
        SOLVE + '\nx + 2 = 5',
        [{ op: 'transform', target: 'slot', text: 'x + 2 = 5' }],
      ],
      [
        'transform LaTeX',
        SOLVE + '\nx + 2 = 5',
        [{ op: 'transform', target: 'slot', latex: 'x+2=5' }],
      ],
      ['Arabic letters and digits', SOLVE + '\nس + ٢ = ٥', [equation('g', 'س + 2 = 5')]],
      ['a fraction', SOLVE + '\nx/2 = 4', [equation('g', '\\frac{x}{2} = 4')]],
      ['a power', SOLVE + '\nx² = 9', [equation('g', 'x^{2} = 9')]],
      ['a product', SOLVE + '\n3 × x = 12', [equation('g', '3 \\times x = 12')]],
      ['a numbered line', `1) ${SOLVE}\n2) x + 2 = 5`, [equation('g', 'x + 2 = 5')]],
      [
        'several givens',
        SOLVE + '\nx + y = 10\nx - y = 2',
        [equation('g1', 'x + y = 10'), equation('g2', 'x - y = 2')],
      ],
      [
        'a figure beside the given',
        SOLVE + '\nx + 2 = 5',
        [{ op: 'image', id: 'figure', alt: 'ميزان' }, equation('g', 'x + 2 = 5')],
      ],
      ['a figure alone', SOLVE + '\nx + 2 = 5', [{ op: 'image', id: 'figure', alt: 'ميزان' }]],
    ];
    it.each(supplied)('reads %s as supplied data', async (_, text, ops) => {
      // The teacher says the task sentence as the source prints it.
      const task = text.includes(SOLVE) ? SOLVE : text;
      const program = lesson([drawn('task', task, ops), solved]);
      for (const profile of [undefined, ...stopProfiles])
        await expectUntouched(run([think('task')], scopeOf(text), program, profile), program);
    });

    it('lets the given be shown on its own step before the stop', async () => {
      const program = lesson([
        step('task', SOLVE),
        step('show', 'المعادلة قدامكم على السبورة.', 'x + 2 = 5'),
        solved,
      ]);
      const scope = scopeOf(SOLVE + '\nx + 2 = 5');
      await expectUntouched(run([think('show')], scope, program), program, ['show']);
      // No stop at all on an assigned task: the engine places one, with the warning,
      // and nothing of the solution is said or drawn before it.
      const none = run([], scope, program);
      expect(none.order.filter((type) => type === 'pause')).toHaveLength(1);
      expect(none.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      const at = none.actions.findIndex((action) => action.type === 'pause');
      expect(
        (none.actions.slice(0, at) as { text?: string }[]).some((a) => a.text?.includes(SOLUTION)),
      ).toBe(false);
      expect(inkThrough(program, [...none.checks.keys()][0]!)).not.toContain('x = 3');
    });

    describe('in an episode labelled explanation', () => {
      const scope = scopeOf(SOLVE + '\nx + 2 = 5', 'explanation', 'MATH');
      const answer = step('solution', 'الحل س تساوي ثلاثة.', 'x = 3');
      const program = lesson([step('task', SOLVE, 'x + 2 = 5'), answer]);

      it('adds nothing when the writer stopped after the task and its given', () => {
        expect(scope.required).toBe(false);
        for (const profile of everyLabel) {
          const result = run([think('task')], scope, program, profile);
          expect([...result.checks.keys()]).toEqual(['task']);
          expect(result.initialPause).toBeUndefined();
          expect(result.questionWarning).toBeUndefined();
          expect(result.actions).toEqual(
            run([think('task')], { required: false, items: [] }, program).actions,
          );
        }
      });

      it('places the missing turn after the task and its given, before the answer', () => {
        const result = run([], scope, program);
        expect([...result.checks.keys()]).toEqual(['task']);
        expect(result.initialPause).toBeUndefined();
        expect(spoken(result.actions as never)).toBe(`${SOLVE} | ⏸ | الحل س تساوي ثلاثة.`);
        expect(inkThrough(program, 'task')).toEqual(['x + 2 = 5']);
        expect(result.questionWarning?.boardTargets).toEqual([
          { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
        ]);
      });
    });

    // Negative controls: an answer drawn with the task is protected exactly as before.
    describe('ink the source does not print', () => {
      const expectProtected = (result: ReturnType<typeof run>) => {
        // No boundary inside the step: the conservative pause before the scene.
        expect(result.actions[0]?.type).toBe('pause');
        expect(result.initialPause).toMatchObject({ type: 'pause', resume: 'learner' });
        expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
        expect(result.questionWarning?.boardTargets).toEqual([
          { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
        ]);
      };

      const answers: [string, string, string[]][] = [
        ['the solution beside the given', SOLVE + '\nx + 2 = 5', ['x + 2 = 5', 'x = 3']],
        ['the solution alone', SOLVE + '\nx + 2 = 5', ['x = 3']],
        ['a piece of a longer printed term', SOLVE + '\n2x = 6', ['x = 6']],
        ['the end of a longer printed sum', SOLVE + '\ny + x = 3', ['x = 3']],
        ['other letters than the printed ones', SOLVE + '\na < b < c', ['A < B < C']],
        ['a solution the source prints as one', SOLVE + '\nx + 2 = 5\nالحل: x = 3', ['x = 3']],
        ['another value', SOLVE + '\nx + 2 = 5', ['x + 2 = 7']],
      ];
      it.each(answers)('stays protected: %s', async (_, text, inks) => {
        const scope = scopeOf(text);
        const program = lesson([
          drawn(
            'task',
            SOLVE,
            inks.map((latex, i) => equation('ink' + i, latex)),
          ),
          step('end', 'نكمل.'),
        ]);
        for (const profile of stopProfiles)
          for (const rows of [[], [think('task')]]) {
            const result = run(rows, scope, program, profile);
            expectProtected(result);
            expect(await obligations(result, program)).toMatchObject({
              submit: [WHITEBOARD_UNGRADED_CHECK],
              approve: [WHITEBOARD_UNGRADED_CHECK],
              reviewIssue: true,
            });
          }
      });

      it('still catches a stop that comes after the solution', () => {
        const program = lesson([step('task', SOLVE, 'x + 2 = 5'), solved, step('end', 'نكمل.')]);
        const result = run([think('solution')], scopeOf(SOLVE + '\nx + 2 = 5'), program);
        // The late stop is kept. The turn is placed after the task and its given.
        expect([...result.checks.keys()]).toEqual(['solution', 'task']);
        expect(spoken(result.actions as never)).toBe(`${SOLVE} | ⏸ | ${SOLUTION} | ⏸ | نكمل.`);
        expect(inkThrough(program, 'task')).toEqual(['x + 2 = 5']);
        expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      });

      it('still reads a solution said with the task, whatever is drawn', () => {
        const program = lesson([
          step('task', SOLVE + ' الحل س تساوي ثلاثة.', 'x + 2 = 5'),
          step('end', 'نكمل.'),
        ]);
        expectProtected(run([think('task')], scopeOf(SOLVE + '\nx + 2 = 5'), program));
      });
    });
  });

  /** One step that says several sentences, each with its own id. */
  const saying = (id: string, texts: string[], ops: object[] = []) => ({
    id,
    title: id,
    say: texts.join(' '),
    sentences: texts.map((text, i) => ({ id: `${id}-${i}`, text })),
    ops,
  });

  // Round 4, F4-01. Under a thinking-stops profile a second stop was dropped when its
  // step merely opened like a prediction: «ماذا لو زادت س باثنين، طلع قيمة س الحين.» lost
  // the learner's turn on the task it goes on to set. The opening words prove only
  // themselves. A stop is an extra only when its whole step is one short invitation to
  // predict; every other step keeps its stop.
  describe('a step that opens like a prediction and goes on (F4-01)', () => {
    const concept = {
      id: 'concept',
      subtype: 'CORE_CONCEPT',
      text: 'الضلع الأطول في المثلث يقابل الزاوية الأكبر.',
    };
    const story = {
      id: 'story',
      subtype: 'REAL_WORLD_LINK',
      text: 'يستعمل المهندسون المثلثات في بناء الجسور.',
    };
    const linkTask = {
      id: 'link',
      subtype: 'REAL_WORLD_LINK',
      text: 'دراجات: حل المعادلة لمعرفة عدد الدراجات المبيعة هذا الأسبوع.',
    };
    const scopeOf = (
      units: { id: string; subtype: string; text: string }[] | undefined,
      cited = (units ?? []).map((unit) => unit.id),
    ) =>
      nativeQuestionScope(
        { ...(outline('explanation', 'شرح') as object), sourceContentUnitIds: cited } as never,
        undefined,
        units,
        'MATH',
      );
    const talk = (fourth: object) =>
      lesson([
        step('s1', 'أي ضلع أطول؟'),
        step('s2', 'الضلع المقابل للزاوية الأكبر.'),
        step('s3', 'س تساوي ثلاثة.'),
        fourth,
        step('s5', 'الإجابة خمسة.'),
      ]);
    const rows = [think('s1'), think('s4')];
    const WHAT_IF = 'ماذا لو زادت س باثنين';
    const goesOn: [string, object][] = [
      ['a task after a comma (the reported step)', step('s4', `${WHAT_IF}، طلع قيمة س الحين.`)],
      ['the same with no comma', step('s4', `${WHAT_IF} طلع قيمة س الحين.`)],
      ['the same as a question', step('s4', `${WHAT_IF} طلع قيمة س الحين؟`)],
      ['the same after «ثم»', step('s4', `${WHAT_IF} ثم طلع قيمة س الحين.`)],
      ['the same after «و»', step('s4', `${WHAT_IF} وطلع قيمة س الحين.`)],
      ['a second sentence', saying('s4', [`${WHAT_IF}؟`, 'طلع قيمة س الحين.'])],
      ['a second question', step('s4', `${WHAT_IF}، كم تصير س؟`)],
      ['a standard command', step('s4', `${WHAT_IF} فاحسب قيمة س.`)],
      ['a command the engine reads only at a start', step('s4', `${WHAT_IF} وحل المعادلة؟`)],
      ['a command with a pronoun', step('s4', 'توقعوا الناتج ثم اكتبوه في الدفتر.')],
      ['a command the engine does not know', step('s4', `${WHAT_IF} هاتوا قيمتها الجديدة؟`)],
      ['two parts in one sentence', step('s4', 'ماذا تتوقعون؟ رتبوا الأضلاع.')],
      ['an invitation with an aside', step('s4', 'ماذا لو جربنا قيمة ثانية، خذوا وقتكم.')],
      ['a different question', step('s4', 'كم تصير س لو زادت باثنين؟')],
      ['a statement, not a question', step('s4', `${WHAT_IF}.`)],
      ['ink drawn with the question', step('s4', `${WHAT_IF}؟`, 'x + 2')],
    ];

    it.each(goesOn)('keeps both stops under every label: %s', (_, fourth) => {
      const scope = scopeOf([concept]);
      expect(scope.optionalStop).toBe(true);
      const program = talk(fourth);
      // The reply as it is read with no label at all.
      const baseline = read(rows, scope, program);
      expect([...baseline.checks.keys()]).toEqual(['s1', 's4']);
      for (const profile of everyLabel) {
        const result = run(rows, scope, program, profile);
        expect(result.actions).toEqual(baseline.actions);
        expect(result.order).toEqual(['speech', 'pause', 'speech', 'pause', 'speech']);
        // The learner's turn on the fourth step comes before its answer is said.
        expect(result.actions.at(-1)).toMatchObject({ text: 'الإجابة خمسة.' });
        expect(result.initialPause).toBeUndefined();
        expect(result.questionWarning).toBeUndefined();
      }
    });

    it.each([`${WHAT_IF}؟`, 'وماذا لو تساوى ضلعان؟', 'ماذا تتوقعون أن يحدث؟'])(
      'still holds only the first of two plain predictions: %s',
      (question) => {
        for (const units of [[concept], [concept, story]]) {
          const scope = scopeOf(units);
          const program = talk(step('s4', question));
          for (const profile of stopProfiles) {
            const result = run(rows, scope, program, profile);
            expect([...result.checks.keys()]).toEqual(['s1']);
            expect(result.questionWarning).toBeUndefined();
          }
          // Every other label reads the reply as it was returned.
          for (const profile of otherLabels)
            expect([...run(rows, scope, program, profile).checks.keys()]).toEqual(['s1', 's4']);
        }
      },
    );

    it('prunes nothing where the source is not known to set no task', () => {
      const program = talk(step('s4', `${WHAT_IF}؟`));
      for (const scope of [
        scopeOf([concept, linkTask]),
        scopeOf([concept], ['concept', 'gone']),
        scopeOf(undefined, ['concept']),
        scopeOf([concept], []),
      ]) {
        expect(scope.optionalStop).toBeUndefined();
        for (const profile of everyLabel)
          expect([...run(rows, scope, program, profile).checks.keys()]).toEqual(['s1', 's4']);
      }
    });

    it('keeps a verified activity and every stop beside a fallback', () => {
      const scope = scopeOf([concept]);
      const program = talk(step('s4', `${WHAT_IF}؟`));
      const graded = { afterStepId: 's4', seconds: 30, prompt: 'احسب 3 + 2', answer: '5' };
      for (const profile of everyLabel) {
        const activity = run([think('s1'), graded], scope, program, profile);
        expect([...activity.checks.keys()]).toEqual(['s1', 's4']);
        expect(activity.checks.get('s4')).toMatchObject({
          type: 'activity',
          key: { kind: 'numeric', value: '5' },
        });
        expect(activity.questionWarning).toBeUndefined();
        // A row the engine cannot place: the existing fallback, and nothing is pruned.
        const fallback = run([...rows, think('missing')], scope, program, profile);
        expect([...fallback.checks.keys()]).toEqual(['s1', 's4']);
        expect(fallback.initialPause).toMatchObject({ type: 'pause', resume: 'learner' });
        expect(fallback.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      }
    });
  });

  // Round 4, F4-02. T1 / A1 and T2 in one step / A2, with the only stop after the second
  // step: the two requests were read as one joint asking, so T1 and its answer were
  // released before any learner turn. Requests share a turn only when nothing that states
  // a result stands between them.
  describe('an answer said between two assigned tasks (F4-02)', () => {
    const T2 = 'اكتب أضلاع المثلث مرتبة من الأقصر إلى الأطول.';
    const A2 = 'الأضلاع باء جيم ثم ألف جيم ثم ألف باء.';
    const WORDLESS = 'ألف ثم باء ثم جيم.';
    const scopeOf = (teachingRole: string, text = `1) ${TASK}\n2) ${T2}`) =>
      nativeQuestionScope(
        outline(teachingRole),
        undefined,
        [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text }],
        'MATH',
      );
    const both = scopeOf('check_understanding');
    const cited = scopeOf('explanation');
    const reported = () =>
      lesson([step('one', TASK), saying('two', [ANSWER, T2]), step('three', A2)]);
    /** The same reply read before any task sentence was located. */
    const unlocated = (rows: unknown[], program: WhiteboardProgram, required = true) =>
      run(rows, { items: [], required, requireAnswer: false }, program, BOARD);

    it('gives the first task its own turn, before its answer', async () => {
      expect(both).toMatchObject({ required: true, requireAnswer: false });
      const program = reported();
      const result = run([think('two')], both, program, BOARD);
      // The writer's stop is kept. The first task gets the turn it never had.
      expect([...result.checks.keys()]).toEqual(['two', 'one']);
      expect(result.initialPause).toBeUndefined();
      expect(spoken(result.actions as never)).toBe(`${TASK} | ⏸ | ${ANSWER} ${T2} | ⏸ | ${A2}`);
      expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      expect(result.questionWarning?.boardTargets).toEqual([
        { stepId: 'one', message: expect.stringContaining('سؤال الكتاب') },
      ]);
      expect(await obligations(result, program)).toMatchObject({
        submit: [WHITEBOARD_UNGRADED_CHECK],
        approve: [WHITEBOARD_UNGRADED_CHECK],
        reviewIssue: true,
      });
      // No stop at all: each task gets its own turn.
      const none = run([], both, program, BOARD);
      expect([...none.checks.keys()]).toEqual(['one', 'two']);
      expect(spoken(none.actions as never)).toBe(`${TASK} | ⏸ | ${ANSWER} ${T2} | ⏸ | ${A2}`);
      expect(none.questionWarning?.boardTargets?.map((target) => target.stepId)).toEqual([
        'one',
        'two',
      ]);
      // The writer stopped at both: nothing is added and nothing is marked.
      const own = run([think('one'), think('two')], both, program, BOARD);
      expect(own.actions).toEqual(unlocated([think('one'), think('two')], program).actions);
      expect(own.questionWarning).toBeUndefined();
    });

    it('keeps an earlier prediction’s stop and a figure shown with the second task', () => {
      const predicted = lesson([step('predict', 'أي ضلع أطول؟'), ...reported().steps]);
      const result = run([think('predict'), think('two')], both, predicted, BOARD);
      expect([...result.checks.keys()]).toEqual(['predict', 'two', 'one']);
      expect(spoken(result.actions as never)).toBe(
        `أي ضلع أطول؟ | ⏸ | ${TASK} | ⏸ | ${ANSWER} ${T2} | ⏸ | ${A2}`,
      );
      const figure = lesson([
        step('one', TASK),
        saying('two', [ANSWER, T2], [{ op: 'image', id: 'figure', alt: 'مثلث' }]),
        step('three', A2),
      ]);
      expect([...run([think('two')], both, figure, BOARD).checks.keys()]).toEqual(['two', 'one']);
    });

    it('never replaces a verified activity that is the second task’s turn', () => {
      const G2 = 'أوجد قياس الزاوية الثالثة في المثلث.';
      const graded: QuestionScope = {
        items: [],
        required: true,
        requireAnswer: true,
        subject: 'MATH',
        taskLines: ['رتب زوايا المثلث من الاصغر الي الاكبر', 'اوجد قياس الزاويه الثالثه في المثلث'],
      };
      const program = lesson([
        step('one', TASK),
        saying('two', [ANSWER, G2]),
        step('work', 'نطرح مجموع الزاويتين من مئة وثمانين.', '180 - 119 = 61'),
      ]);
      const result = run(
        [{ afterStepId: 'two', seconds: 45, equationId: 'work-eq' }],
        graded,
        program,
        BOARD,
      );
      expect([...result.checks.keys()]).toEqual(['two', 'one']);
      expect(result.checks.get('two')).toMatchObject({
        type: 'activity',
        key: { kind: 'numeric', value: '61' },
      });
      expect(result.checks.get('one')).toMatchObject({ type: 'pause', resume: 'learner' });
      expect(result.order).toEqual(['speech', 'pause', 'speech', 'activity', 'speech']);
    });

    it('reads the first task, its answer and the second task said in one step', () => {
      const program = lesson([saying('all', [TASK, ANSWER, T2]), step('three', A2)]);
      // No boundary inside the step: the conservative pause before it, as before.
      const stopped = run([think('all')], both, program, BOARD);
      expect(stopped.initialPause).toMatchObject({ type: 'pause', resume: 'learner' });
      expect([...stopped.checks.keys()]).toEqual(['all']);
      expect(stopped.questionWarning?.boardTargets).toEqual([
        { stepId: 'all', message: expect.stringContaining('سؤال الكتاب') },
      ]);
      // With no stop the second task still gets its own turn, before its answer.
      const none = run([], both, program, BOARD);
      expect(none.initialPause).toBeDefined();
      expect([...none.checks.keys()]).toEqual(['all']);
      expect(spoken(none.actions as never)).toBe(`⏸ | ${TASK} ${ANSWER} ${T2} | ⏸ | ${A2}`);
      expect(none.questionWarning?.boardTargets?.map((target) => target.stepId)).toEqual([
        'all',
        'all',
      ]);
    });

    const jointly: [string, object[], string[]][] = [
      [
        'an answer with no answer word (the engine cannot know it is one)',
        [step('one', TASK), saying('two', [WORDLESS, T2]), step('three', A2)],
        ['two'],
      ],
      ['the same in one step', [saying('all', [TASK, WORDLESS, T2]), step('three', A2)], ['all']],
      [
        'two tasks asked in one step, answered together',
        [saying('all', [TASK, T2]), step('three', ANSWER + ' ' + A2)],
        ['all'],
      ],
      [
        'a value said before both tasks of one step, not between them',
        [saying('all', ['الناتج يساوي سبعة.', TASK, T2]), step('three', ANSWER + ' ' + A2)],
        ['all'],
      ],
      [
        'a neutral «خذ وقتك.» before the second task',
        [step('one', TASK), saying('two', ['خذ وقتك.', T2]), step('three', ANSWER + ' ' + A2)],
        ['two'],
      ],
      [
        'a sentence about the solution before the second task',
        [
          step('one', TASK),
          saying('two', ['الحل لن نعرضه اليوم.', T2]),
          step('three', ANSWER + ' ' + A2),
        ],
        ['two'],
      ],
      [
        'a method said before the second task',
        [
          step('one', TASK),
          saying('two', ['نبدأ من الزاوية الصغرى.', T2]),
          step('three', ANSWER + ' ' + A2),
        ],
        ['two'],
      ],
      [
        'two tasks in two steps, answered together',
        [step('one', TASK), step('two', T2), step('three', ANSWER + ' ' + A2)],
        ['two'],
      ],
      [
        'each task stopped at and solved in turn',
        [step('one', TASK), step('a', ANSWER), step('two', T2), step('three', A2)],
        ['one', 'two'],
      ],
    ];
    it.each(jointly)('adds nothing for %s', (_, steps, stops) => {
      const program = lesson(steps);
      for (const scope of [both, cited]) {
        const result = run(stops.map(think), scope, program, BOARD);
        expect(result.actions).toEqual(unlocated(stops.map(think), program).actions);
        expect(result.initialPause).toBeUndefined();
        expect(result.questionWarning).toBeUndefined();
      }
    });

    it('keeps the conservative pause when the first answer is drawn with the second task', () => {
      for (const ops of [
        [{ op: 'equation', id: 'ink', x: 100, y: 100, latex: 'A < B < C' }],
        [{ op: 'transform', target: 'slot', text: 'A < B < C' }],
        [{ op: 'transform', target: 'slot', latex: 'A \\lt B \\lt C' }],
      ]) {
        const program = lesson([step('one', TASK), saying('two', [T2], ops), step('three', A2)]);
        const result = run([think('two')], both, program, BOARD);
        expect(result.actions[0]?.type).toBe('pause');
        expect([...result.checks.keys()]).toEqual(['two']);
        expect(result.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
      }
    });

    it('needs a stated answer in an episode that is not an assignment by its role', () => {
      expect(cited.required).toBe(false);
      // Stated right before the next request: the first task was asked and answered.
      const result = run([think('two')], cited, reported(), BOARD);
      expect([...result.checks.keys()]).toEqual(['two', 'one']);
      expect(result.questionWarning?.boardTargets).toEqual([
        { stepId: 'one', message: expect.stringContaining('سؤال الكتاب') },
      ]);
      // The same reading as when the second request is worded differently.
      const reworded = lesson([
        step('one', TASK),
        saying('two', [ANSWER, 'يلا نكتب الأضلاع مرتبة.']),
        step('three', A2),
      ]);
      expect([...run([think('two')], cited, reworded, BOARD).checks.keys()]).toEqual([
        'two',
        'one',
      ]);
      // A sentence about the solution between the two requests states nothing.
      const about = lesson([
        step('one', TASK),
        saying('two', ['الحل لن نعرضه اليوم.', T2]),
        step('three', A2),
      ]);
      const left = run([think('two')], cited, about, BOARD);
      expect(left.actions).toEqual(unlocated([think('two')], about, false).actions);
      expect(left.questionWarning).toBeUndefined();
    });

    it('keeps the givens of both tasks when their requests share one turn', () => {
      const given = 'في المثلث ألف باء جيم الضلع ألف باء أقصر الأضلاع.';
      const scope = scopeOf('check_understanding', `${TASK}\n${given}\n${T2}`);
      const program = lesson([
        step('one', TASK),
        step('two', T2),
        step('given', given, 'AB < BC'),
        step('three', ANSWER + ' ' + A2),
      ]);
      // The given printed with the first task still belongs before the joint turn.
      const result = run([], scope, program, BOARD);
      expect([...result.checks.keys()]).toEqual(['given']);
      expect(spoken(result.actions as never)).toBe(`${TASK} ${T2} ${given} | ⏸ | ${ANSWER} ${A2}`);
    });

    it('reads a second task split over two steps after the first answer', () => {
      const program = lesson([
        step('one', TASK),
        saying('two', [ANSWER, 'اكتب أضلاع المثلث مرتبة']),
        step('rest', 'من الأقصر إلى الأطول.'),
        step('three', A2),
      ]);
      const result = run([think('rest')], both, program, BOARD);
      expect([...result.checks.keys()]).toEqual(['rest', 'one']);
      expect(spoken(result.actions as never)).toBe(
        `${TASK} | ⏸ | ${ANSWER} اكتب أضلاع المثلث مرتبة من الأقصر إلى الأطول. | ⏸ | ${A2}`,
      );
    });

    it('keeps the first task’s turn before a given that is drawn with its answer', () => {
      const given = 'في المثلث ألف باء جيم الضلع ألف باء أقصر الأضلاع.';
      const scope = scopeOf('check_understanding', `${TASK}\n${given}\n${T2}`);
      const program = lesson([
        step('one', TASK),
        step('given', given, 'A < B < C'),
        step('two', T2),
        step('three', A2),
      ]);
      const result = run([think('two')], scope, program, BOARD);
      expect([...result.checks.keys()]).toEqual(['two', 'one']);
      expect(result.actions[0]).toMatchObject({ text: TASK });
      expect(result.actions[1]?.type).toBe('pause');
      expect(result.questionWarning?.boardTargets).toEqual([
        { stepId: 'one', message: expect.stringContaining('سؤال الكتاب') },
      ]);
    });
  });

  // Round 4, independent review of the fixes above (Q1, Q2, Q4, Q6). Each case is read
  // under the thinking-stops profile, the only label that reads a located task at all.
  describe('what the independent review of Round 4 found', () => {
    const SOLVE = 'حل المعادلة التالية واكتب خطوات الحل.';
    const T2 = 'اكتب أضلاع المثلث مرتبة من الأقصر إلى الأطول.';
    const scopeOf = (teachingRole: string, text: string) =>
      nativeQuestionScope(
        outline(teachingRole),
        undefined,
        [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text }],
        'MATH',
      );
    const unlocated = (rows: unknown[], program: WhiteboardProgram) =>
      run(rows, { items: [], required: true, requireAnswer: false }, program, BOARD);

    // Q1. The writer stopped right after the task sentence and drew the printed equation
    // on the next step. That stop is the task's own turn: no second pause, no mark.
    it.each(['إذا كان ص ناقص أربعة يساوي تسعة.', 'لدينا المعادلة التالية.', 'هذه هي المعادلة.'])(
      'keeps a stop after the task sentence when «%s» draws the printed data next',
      (given) => {
        const scope = scopeOf('check_understanding', `${SOLVE}\ny - 4 = 9`);
        const program = lesson([
          step('one', SOLVE),
          step('two', given, 'y - 4 = 9'),
          step('three', 'نجمع أربعة للطرفين.', 'y = 13'),
        ]);
        const result = run([think('one')], scope, program, BOARD);
        expect(result.actions).toEqual(unlocated([think('one')], program).actions);
        expect([...result.checks.keys()]).toEqual(['one']);
        expect(result.initialPause).toBeUndefined();
        expect(result.questionWarning).toBeUndefined();
      },
    );

    // Q2. A sentence that opens with an answer word and a number, and is not an answer,
    // said between two requests: it creates no turn and no mark, in either role.
    it.each(['الحل ست خطوات.', 'الناتج سبعة في المثال السابق.', 'الحل خمس دقائق فقط.'])(
      'creates nothing for «%s» between two requests',
      (about) => {
        const text = `1) ${SOLVE}\n2) ${T2}`;
        const program = lesson([
          step('one', SOLVE),
          saying('two', [about, T2]),
          step('three', 'نكمل الدرس.'),
        ]);
        const cited = run([], scopeOf('explanation', text), program, BOARD);
        expect(cited.checks.size).toBe(0);
        expect(cited.initialPause).toBeUndefined();
        expect(cited.questionWarning).toBeUndefined();
        const both = run([think('two')], scopeOf('check_understanding', text), program, BOARD);
        expect(both.actions).toEqual(unlocated([think('two')], program).actions);
        expect(both.questionWarning).toBeUndefined();
      },
    );

    // Q4. The data of another task of the same unit is not this task's supplied data: it
    // can be this task's answer, and drawn with the task it stays protected.
    it('does not take the given of the next task for supplied data of this one', () => {
      const scope = scopeOf(
        'check_understanding',
        `1) ${SOLVE}\ny - 4 = 9\n2) إذا كان y = 13 فاكتب قيمة 2y.`,
      );
      const exposed = lesson([step('one', SOLVE, 'y = 13'), step('two', 'نكمل الدرس.')]);
      const result = run([think('one')], scope, exposed, BOARD);
      expect(result.actions[0]?.type).toBe('pause');
      expect(result.questionWarning?.message).toContain('افصل سؤال الكتاب عن الحل');
      // Its own printed equation is still supplied data.
      const supplied = lesson([step('one', SOLVE, 'y - 4 = 9'), step('two', 'نكمل الدرس.')]);
      const own = run([think('one')], scope, supplied, BOARD);
      expect(own.initialPause).toBeUndefined();
      expect(own.questionWarning?.message ?? '').not.toContain('افصل سؤال الكتاب عن الحل');
    });

    // Q6. «ماذا لو» followed by a verb addressed to the learners asks them to do
    // something: its stop is never dropped as a second prediction.
    it.each([
      'ماذا لو حاولتم حلها الآن؟',
      'ماذا لو حسبتم المساحة الآن؟',
      'ماذا لو تحسبون محيط المربع؟',
      'ماذا لو تحلون المسألة الآن؟',
    ])('keeps the stop of «%s»', (ask) => {
      const scope = nativeQuestionScope(
        { ...(outline('explanation', 'شرح') as object), sourceContentUnitIds: ['c'] } as never,
        undefined,
        [
          {
            id: 'c',
            subtype: 'CORE_CONCEPT',
            text: 'الضلع الأطول في المثلث يقابل الزاوية الأكبر.',
          },
        ],
        'MATH',
      );
      expect(scope.optionalStop).toBe(true);
      const program = lesson([
        step('p', 'ماذا تتوقعون أن يحدث؟'),
        step('s', 'نرسم المثلث أولًا.'),
        step('c', ask),
        step('e', 'نكمل الدرس.'),
      ]);
      const result = run([think('p'), think('c')], scope, program, BOARD);
      expect([...result.checks.keys()].sort()).toEqual(['c', 'p']);
      expect(result.questionWarning).toBeUndefined();
      // A plain second prediction in the same place is still the one extra that goes.
      const plain = lesson([
        step('p', 'ماذا تتوقعون أن يحدث؟'),
        step('s', 'نرسم المثلث أولًا.'),
        step('c', 'ماذا لو تساوى ضلعان؟'),
        step('e', 'نكمل الدرس.'),
      ]);
      expect([...run([think('p'), think('c')], scope, plain, BOARD).checks.keys()]).toEqual(['p']);
    });
  });

  it('leaves an exercise section to its own rule', () => {
    const section = checkedQuestions(lesson(), [think('predict')], assigned, true);
    expect([...section.checks.keys()]).toEqual(['predict']);
    expect(section.questionWarning).toBeUndefined();
  });
});

// Second review R2-06: the invitation, the required-task sentence and the handling of the
// returned stops read one scope, built from positive evidence only.
describe('who may be invited to add an optional stop (R2-06)', () => {
  const optional = 'optional ungraded';
  const requiredOnly = 'add no prediction stop before or beside it';
  const scopeOf = (
    teachingRole: string,
    cited: string[],
    units: { id: string; subtype: string; text: string }[] | undefined,
    title = 'شرح',
  ) =>
    nativeQuestionScope(
      {
        id: 'outline',
        type: 'whiteboard-episode',
        order: 1,
        title,
        teachingRole,
        description: 'episode',
        keyPoints: [],
        sourceContentUnitIds: cited,
      } as never,
      undefined,
      units,
      'MATH',
    );
  const concept = {
    id: 'concept',
    subtype: 'CORE_CONCEPT',
    text: 'الضلع الأطول في المثلث يقابل الزاوية الأكبر.',
  };
  const story = {
    id: 'story',
    subtype: 'REAL_WORLD_LINK',
    text: 'يستعمل المهندسون المثلثات في بناء الجسور.',
  };
  const linkTask = {
    id: 'link-task',
    subtype: 'REAL_WORLD_LINK',
    text: 'دراجات: (2 حل المعادلة لمعرفة عدد الدراجات المبيعة هذا الأسبوع.',
  };
  const check = {
    id: 'check',
    subtype: 'CHECK_UNDERSTANDING',
    text: 'رتّب زوايا المثلث من الأصغر إلى الأكبر.',
  };
  const practice = {
    id: 'practice',
    subtype: 'GUIDED_PRACTICE',
    text: 'تدرب: المثلث ألف باء جيم.',
  };
  const summary = { id: 'summary', subtype: 'SUMMARY', text: 'ملخص الدرس.' };

  const sentenceOf = (scope: QuestionScope, profile: string) => {
    const text = questionInstructions(scope, false, profile);
    return text.includes(optional)
      ? 'optional'
      : text.includes(requiredOnly)
        ? 'required'
        : text === questionInstructions(scope)
          ? 'original'
          : 'other';
  };

  it.each(stopProfiles)('invites only a known explanation with no task under %s', (profile) => {
    const cases: [string, QuestionScope, string][] = [
      ['a concept', scopeOf('explanation', ['concept'], [concept]), 'optional'],
      [
        'a concept beside a background story',
        scopeOf('explanation', ['concept', 'story'], [concept, story]),
        'optional',
      ],
      // A task printed inside a supporting unit is a learner task too.
      [
        'a real-life link that sets a task',
        scopeOf('explanation', ['concept', 'link-task'], [concept, linkTask]),
        'original',
      ],
      // Unknown is never eligible.
      [
        'a cited unit that is missing',
        scopeOf('explanation', ['concept', 'gone'], [concept]),
        'original',
      ],
      ['no source units at all', scopeOf('explanation', ['concept'], []), 'original'],
      ['an unread source', scopeOf('explanation', ['concept'], undefined), 'original'],
      ['no cited unit', scopeOf('explanation', [], [concept]), 'original'],
      // A reference to a check is not turned into an assignment, and is not invited.
      [
        'a cited book check',
        scopeOf('explanation', ['concept', 'check'], [concept, check]),
        'original',
      ],
      ['a cited practice', scopeOf('explanation', ['practice'], [practice]), 'original'],
      ['a worked example', scopeOf('worked_example', ['concept'], [concept], 'مثال'), 'original'],
      ['a summary', scopeOf('summary', ['summary'], [summary], 'ملخص'), 'original'],
      // An assigned task takes precedence over everything else.
      ['a book check', scopeOf('check_understanding', ['check'], [check], 'تحقق'), 'required'],
      [
        'a check inside a worked example',
        scopeOf('worked_example', ['concept', 'check'], [concept, check], 'مثال'),
        'required',
      ],
    ];
    for (const [name, scope, expected] of cases) {
      expect(sentenceOf(scope, profile), name).toBe(expected);
      expect(scope.optionalStop === true, name).toBe(expected === 'optional');
      // With no profile the model reads the original text, whatever the scope.
      expect(sha256(questionInstructions(scope)), name).toBe(
        sha256(questionInstructions({ ...scope, optionalStop: undefined })),
      );
    }
  });

  it('reads the task of a real-life link as a task, and a story as none', () => {
    const scope = scopeOf('explanation', ['concept', 'link-task'], [concept, linkTask]);
    expect(scope.required).toBe(false);
    // The printed line as it is, label and number included: found only when said whole.
    expect(scope.taskLines).toEqual([
      'دراجات 2 حل المعادله لمعرفه عدد الدراجات المبيعه هذا الاسبوع',
    ]);
    expect(
      scopeOf('explanation', ['concept', 'story'], [concept, story]).taskLines,
    ).toBeUndefined();
    // The question of a worked example is the teacher's to solve: never an assignment.
    const example = {
      id: 'example',
      subtype: 'WORKED_EXAMPLE',
      text: 'أوجد قيمة س في المعادلة التالية.',
    };
    expect(scopeOf('worked_example', ['example'], [example], 'مثال').taskLines).toBeUndefined();
  });

  it.each(stopProfiles)('agrees with how the returned stops are read under %s', (profile) => {
    const step = (id: string, text: string) => ({
      id,
      title: id,
      say: text,
      sentences: [{ id: id + '-s', text }],
      ops: [],
    });
    const program = {
      episodeId: 'explanation',
      title: 'شرح',
      lang: 'ar-SA',
      steps: [
        step('q1', 'أي ضلع أطول؟'),
        step('a1', 'المقابل للزاوية الأكبر.'),
        step('q2', 'وأي زاوية أصغر؟'),
        step('a2', 'المقابلة للضلع الأقصر.'),
      ],
    } as never;
    const rows = [
      { afterStepId: 'q1', think: true },
      { afterStepId: 'q2', think: true },
    ];
    // Invited to add one: one is held.
    const eligible = scopeOf('explanation', ['concept'], [concept]);
    expect([...checkedQuestions(program, rows, eligible, false, profile).checks.keys()]).toEqual([
      'q1',
    ]);
    // Not invited (a task may be set): every returned stop is kept.
    for (const scope of [
      scopeOf('explanation', ['concept', 'link-task'], [concept, linkTask]),
      scopeOf('explanation', ['concept', 'check'], [concept, check]),
      scopeOf('explanation', ['concept', 'gone'], [concept]),
      scopeOf('check_understanding', ['check'], [check], 'تحقق'),
    ]) {
      const result = checkedQuestions(program, rows, scope, false, profile);
      expect([...result.checks.keys()]).toEqual(['q1', 'q2']);
    }
  });
});

// Round 4, F4-05. The protection of a located book task ran for every subject and every
// label, so an unlabelled PHYSICS explanation got a new pause, a review mark and the
// teacher's and the reviewer's acceptance. That protection exists because a thinking-stops
// profile invites an optional prediction stop. It now runs under such a profile only:
// every other label, for every subject, reads a reply as it was read before this work.
describe('every other label and subject reads a reply as before this work (F4-05)', () => {
  const T1 = 'رتّب زوايا المثلث من الأصغر إلى الأكبر.';
  const T2 = 'اكتب أضلاع المثلث مرتبة من الأقصر إلى الأطول.';
  const A1 = 'الترتيب ألف ثم باء ثم جيم.';
  const SOLVE = 'حل المعادلة التالية لإيجاد قيمة س.';
  const step = (id: string, text: string, latex?: string) => ({
    id,
    title: id,
    say: text,
    sentences: text ? [{ id: id + '-s', text }] : [],
    ops: latex ? [{ op: 'equation' as const, id: id + '-eq', x: 100, y: 100, latex }] : [],
  });
  const lesson = (steps: readonly object[]) =>
    ({ episodeId: 'episode', title: 'مشهد', lang: 'ar-SA', steps }) as unknown as WhiteboardProgram;
  const think = (id: string) => ({ afterStepId: id, think: true });
  const scopeOf = (teachingRole: string, text: string, subject: string | null, title = 'مشهد') =>
    nativeQuestionScope(
      {
        id: 'outline',
        type: 'whiteboard-episode',
        order: 1,
        title,
        teachingRole,
        description: 'episode',
        keyPoints: [],
        sourceContentUnitIds: ['task'],
      } as never,
      undefined,
      [{ id: 'task', subtype: 'CHECK_UNDERSTANDING', text }],
      subject,
    );
  /** The fields a scope had before this work. Read with no label, they give the old reading. */
  const before = ({ items, required, requireAnswer, subject }: QuestionScope): QuestionScope => ({
    items,
    required,
    requireAnswer,
    subject,
  });
  const reading = (
    program: WhiteboardProgram,
    rows: unknown,
    scope: QuestionScope,
    profile?: string,
    section = false,
  ) => {
    const copy = JSON.parse(JSON.stringify(program)) as WhiteboardProgram;
    const checks = checkedQuestions(copy, rows, scope, section, profile);
    const actions = episodeActions('scene', {
      content: { type: 'whiteboard-episode', formatVersion: 1, program: copy },
      scientificIssueReports: [],
      ...checks,
    });
    const scene = {
      id: 'scene',
      order: 1,
      type: 'whiteboard-episode',
      content: { type: 'whiteboard-episode', formatVersion: 1, program: copy },
      actions,
      generationIssues: checks.questionWarning ? [checks.questionWarning] : [],
    } as never;
    return {
      holds: [...checks.checks.entries()],
      initialPause: checks.initialPause,
      questionWarning: checks.questionWarning,
      actions,
      material: sceneMaterialFingerprint(scene),
      scene,
    };
  };
  const gates = async (scene: unknown) => {
    const codes: string[][] = [];
    for (const gate of ['submit', 'approve']) {
      const warnings = await boardIssueWarnings({
        gate,
        version: { teachingMode: 'whiteboard', teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL },
        scenes: async () => [scene],
      } as never);
      codes.push(warnings.map((warning) => warning.code));
    }
    return codes;
  };
  const subjects = ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC', null];
  // No label, an unknown label, and every profile that does not invite a prediction stop.
  const isolated = otherLabels;

  it('adds nothing to the reported physics explanation', async () => {
    const waves = 'رتّب الموجات من الأقصر إلى الأطول.';
    const program = lesson([step('ask', waves), step('answer', A1)]);
    for (const subject of subjects) {
      const scope = scopeOf('explanation', waves, subject);
      expect(scope.required).toBe(false);
      for (const profile of isolated) {
        const result = reading(program, [], scope, profile);
        expect(result.actions).toEqual([
          { type: 'speech', id: 'wb-speech-scene', text: `${waves} ${A1}` },
        ]);
        expect(result.holds).toEqual([]);
        expect(result.initialPause).toBeUndefined();
        expect(result.questionWarning).toBeUndefined();
        expect(await gates(result.scene)).toEqual([[], []]);
      }
    }
  });

  const two = `1) ${T1}\n2) ${T2}`;
  const cases: [string, string, string, object[], unknown[]][] = [
    [
      'an assigned task with a stop only on an earlier prediction',
      'check_understanding',
      T1,
      [step('predict', 'أي ضلع أطول؟'), step('task', T1), step('answer', A1, 'A < B < C')],
      [think('predict')],
    ],
    [
      'an assigned task with no stop',
      'check_understanding',
      T1,
      [step('task', T1), step('answer', A1)],
      [],
    ],
    [
      'an assigned task with a stop only after its answer',
      'check_understanding',
      T1,
      [step('task', T1), step('answer', A1), step('end', 'نكمل.')],
      [think('answer')],
    ],
    [
      'an assigned task said with its answer in one step',
      'check_understanding',
      T1,
      [step('task', `${T1} ${A1}`), step('end', 'نكمل.')],
      [think('task')],
    ],
    [
      'a book check inside a worked example',
      'worked_example',
      T1,
      [step('predict', 'أي ضلع أطول؟'), step('task', T1), step('answer', A1)],
      [think('predict')],
    ],
    [
      'an explanation that asks a cited check and answers it',
      'explanation',
      T1,
      [step('task', T1), step('answer', A1)],
      [],
    ],
    [
      'an explanation that only quotes a cited check',
      'explanation',
      T1,
      [step('intro', 'في الكتاب سؤال.'), step('task', T1), step('end', 'الحل لن نعرضه اليوم.')],
      [],
    ],
    [
      'an answer said between two assigned tasks',
      'check_understanding',
      two,
      [step('one', T1), step('two', `${A1} ${T2}`), step('three', 'الأضلاع باء جيم ثم ألف جيم.')],
      [think('two')],
    ],
    [
      'a task drawn with its printed equation',
      'check_understanding',
      SOLVE + '\nx + 2 = 5',
      [step('task', SOLVE, 'x + 2 = 5'), step('solution', 'نطرح اثنين من الطرفين.', 'x = 3')],
      [think('task')],
    ],
    [
      'a task drawn with its answer',
      'check_understanding',
      SOLVE + '\nx + 2 = 5',
      [step('task', SOLVE, 'x = 3'), step('end', 'نكمل.')],
      [think('task')],
    ],
  ];
  it.each(cases)('reads %s as before under every other label', (_, role, text, steps, rows) => {
    const program = lesson(steps);
    for (const subject of subjects) {
      const scope = scopeOf(role, text, subject, role === 'worked_example' ? 'مثال' : 'مشهد');
      const { scene: _old, ...old } = reading(program, rows, before(scope));
      for (const profile of isolated) {
        // Fresh, and as a saved reply read again with the scope rebuilt from its units.
        const title = role === 'worked_example' ? 'مثال' : 'مشهد';
        for (const again of [scope, scopeOf(role, text, subject, title)]) {
          const { scene: _now, ...now } = reading(program, rows, again, profile);
          expect(now).toEqual(old);
        }
        // The text the model reads is the old text too.
        expect(questionInstructions(scope, false, profile)).toBe(
          questionInstructions(before(scope)),
        );
      }
    }
  });

  it('pins the old reading itself for an assigned task', async () => {
    for (const subject of subjects)
      for (const profile of isolated) {
        const scope = scopeOf('check_understanding', T1, subject);
        // A stop on an earlier prediction: kept, nothing added, nothing marked.
        const predicted = reading(
          lesson([step('predict', 'أي ضلع أطول؟'), step('task', T1), step('answer', A1)]),
          [think('predict')],
          scope,
          profile,
        );
        expect(predicted.holds.map(([id]) => id)).toEqual(['predict']);
        expect(predicted.initialPause).toBeUndefined();
        expect(predicted.questionWarning).toBeUndefined();
        expect(await gates(predicted.scene)).toEqual([[], []]);
        // No stop at all: the pause before the scene and the review mark with no target.
        const none = reading(lesson([step('task', T1), step('answer', A1)]), [], scope, profile);
        expect(none.holds).toEqual([]);
        expect(none.initialPause).toMatchObject({ type: 'pause', resume: 'learner' });
        expect(none.questionWarning?.code).toBe(WHITEBOARD_UNGRADED_CHECK);
        expect(none.questionWarning?.boardTargets).toBeUndefined();
        expect(none.actions.map((action) => action.type)).toEqual(['pause', 'speech']);
      }
  });

  it('keeps the protection under the profile that invites a prediction stop', () => {
    for (const profile of stopProfiles) {
      const scope = scopeOf('check_understanding', T1, 'MATH');
      const result = reading(
        lesson([step('predict', 'أي ضلع أطول؟'), step('task', T1), step('answer', A1)]),
        [think('predict')],
        scope,
        profile,
      );
      expect(result.holds.map(([id]) => id)).toEqual(['predict', 'task']);
      expect(result.questionWarning?.boardTargets).toEqual([
        { stepId: 'task', message: expect.stringContaining('سؤال الكتاب') },
      ]);
    }
  });

  it('reads an exercise section the same way under every label', () => {
    const program = lesson([step('task', T1), step('answer', A1)]);
    const scope = scopeOf('check_understanding', T1, 'MATH');
    const { scene: _old, ...old } = reading(
      program,
      [think('task')],
      before(scope),
      undefined,
      true,
    );
    for (const profile of [...isolated, ...stopProfiles]) {
      const { scene: _now, ...now } = reading(program, [think('task')], scope, profile, true);
      expect(now).toEqual(old);
    }
  });
});

describe.each(['math-board-32', 'math-board-34'])('%s worked example learner turns', (profile) => {
  const rows = [
    { afterStepId: 'setup', think: 'prediction' },
    { afterStepId: 'predict', think: 'simpleCalculation' },
  ];
  it('preserves multiple authored pauses in order, each before the next speech', () => {
    const board = program();
    const result = checkedQuestions(board, rows, explanation, false, profile, true);
    expect(result.questionWarning).toBeUndefined();
    const actions = episodeActions('scene', {
      content: { type: 'whiteboard-episode', formatVersion: 1, program: board },
      scientificIssueReports: [],
      ...result,
    });
    expect(actions).toMatchObject([
      { type: 'speech' },
      { type: 'pause', resume: 'auto', durationMs: 5000, allowContinue: true },
      { type: 'speech' },
      { type: 'pause', resume: 'auto', durationMs: 10000, allowContinue: true },
      { type: 'speech', text: 'ثمانية أكبر من خمسة، نفس الاتجاه.' },
    ]);
  });
  it('does not time legacy, unverified, required, terminal or malformed stops', () => {
    for (const result of [
      checkedQuestions(program(), rows, explanation, false, 'math-board-31', true),
      checkedQuestions(program(), rows, explanation, false, profile),
      checkedQuestions(
        program(),
        rows,
        { ...explanation, required: true },
        false,
        profile,
        true,
      ),
      checkedQuestions(
        program(),
        [{ afterStepId: 'result', think: 'prediction' }],
        explanation,
        false,
        profile,
        true,
      ),
      checkedQuestions(program(), [...rows, rows[1]], explanation, false, profile, true),
    ]) {
      expect(result.checks.size).toBeGreaterThan(0);
      expect(
        [...result.checks.values()].every((h) => h.type === 'pause' && h.resume === 'learner'),
      ).toBe(true);
    }
  });
});

describe('math-board-35 mandatory turns', () => {
  const profile = 'math-board-35';
  it('requires an explicit timed invitation with a later response', () => {
    const row = { afterStepId: 'predict', think: 'prediction' };
    for (const invalid of [[], [row, row], [{ ...row, think: true }],
      [{ ...row, afterStepId: 'result' }], [{ ...row, afterStepId: 'missing' }]]) {
      expect(() => checkedQuestions(program(), invalid, explanation, false, profile, true)).toThrow();
    }
    expect(checkedQuestions(program(), [], explanation, false, 'math-board-34', true).checks.size).toBe(0);
    expect(checkedQuestions(program(), [], explanation, false, profile).checks.size).toBe(0);
  });
  it('keeps all authored turns for examples and task-free explanations', () => {
    for (const scope of [explanation, { ...explanation, optionalStop: true }]) {
      const result = checkedQuestions(program(), [
        { afterStepId: 'setup', think: 'relationship' },
        { afterStepId: 'predict', think: 'simpleCalculation' },
      ], scope, false, profile, true);
      expect([...result.checks.values()]).toMatchObject([
        { type: 'pause', durationMs: 5000, resume: 'auto' },
        { type: 'pause', durationMs: 10000, resume: 'auto' },
      ]);
    }
  });
});
