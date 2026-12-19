// Mathematics teaching experience plan (20 Dec 2026), Phase 6. An optional thinking stop
// inside an explanation uses the existing `think` form of the existing checks contract.
// Nothing in the output schema, the action types, the validation or the ledger changes:
// these tests pin the wording a profile may change and the behaviour that already exists.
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

  it.each(stopProfiles)('change one sentence under %s and nothing else', (profile) => {
    for (const scope of Object.values(scopes)) {
      const before = questionInstructions(scope).split('\n');
      const after = questionInstructions(scope, false, profile).split('\n');
      expect(after).toHaveLength(before.length);
      const changed = after.flatMap((line, i) => (line === before[i] ? [] : [i]));
      expect(changed).toEqual([4]);
      expect(after[4]).toBe(
        before[4]!.replace(
          'No check on pure exposition.',
          'On pure exposition one optional {"afterStepId":"...","think":true} is allowed at a genuine decision: the question ends its own step, and its answer is said and drawn only in later steps. Never a graded check, an added quiz or guided practice there. A lesson may have none.',
        ),
      );
      expect(after[4]).toContain('No manual pause instructions.');
      expect(after[4]).toContain('One stop per step.');
    }
  });

  it('carry no quota and no new output form under a stop profile', () => {
    for (const profile of stopProfiles)
      for (const scope of Object.values(scopes)) {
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
