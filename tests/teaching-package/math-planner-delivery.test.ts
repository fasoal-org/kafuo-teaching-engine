import { describe, expect, it, vi } from 'vitest';

import { restoreLearnerTurn } from '@/lib/server/teaching-package/math-planner-recovery';
import {
  episodeActions,
  type InteractiveEpisode,
} from '@/lib/server/teaching-package/whiteboard-episode/questions';
import { readAttempt } from '@/lib/server/teaching-package/math-planner-exercises';
import { insertAttemptQuizzes } from '@/lib/server/teaching-package/attempt-quizzes';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type {
  AssessmentBindingRecord,
  BoundAssessment,
  QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import {
  addedDefects,
  deliveredIdentityOf,
  plannerDefects,
  plannerStatementsOf,
  plannerWarningGroupsOf,
  type PlannerDefect,
  type PlannerDeliveryInput,
} from '@/lib/server/teaching-package/math-planner-delivery';
import {
  evidenceOf,
  sealed,
  sealedDuties,
  type AssessmentEvidence,
  type RetainedDuties,
} from '@/lib/server/teaching-package/math-planner-evidence';
import {
  embeddedHoldRecords,
  type EmbeddedHold,
  type EmbeddedHoldProblem,
  type EmbeddedHoldRecord,
} from '@/lib/server/teaching-package/math-planner-holds';
import { normalizeSceneDigits } from '@/lib/server/teaching-package/learner-first-source';
import { auditedQuestionDigest } from '@/lib/server/teaching-package/math-planner-counts';
import { shownQuestion } from '@/lib/server/teaching-package/math-planner-stem';
import { faultsInPlace } from '@/lib/server/teaching-package/math-planner-turn';
import type { SceneOutline } from '@/lib/types/generation';
import { mathLesson } from '@/tests/fixtures/math-planner-lesson';

// The real reader, which one case at a time can be told what to find.
vi.mock('@/lib/server/teaching-package/math-planner-holds', async (original) => {
  const real = await original<typeof import('@/lib/server/teaching-package/math-planner-holds')>();
  return { ...real, embeddedHoldRecords: vi.fn(real.embeddedHoldRecords) };
});

const lesson = mathLesson();
const evidence: AssessmentEvidence = lesson.evidence;

const OWNER = { objectiveRef: 'lo-1', assessmentPosition: 2 };
/** An entry bound the way the pools authorize it: whole, by the one reading of it. */
const bound = (
  ref: string,
  entry: Omit<BoundAssessment, 'ref' | 'evidence'>,
  from: AssessmentEvidence = evidence,
): BoundAssessment => ({ ref, ...entry, evidence: evidenceOf(entry, OWNER, from)!.digest });
const boundItem = (unitId: string, label: string, from: AssessmentEvidence = evidence) =>
  bound(
    `ref-${unitId}-${label}`,
    {
      priority: 1,
      use: 'application',
      unitIds: [unitId],
      identity: { kind: 'item', unitId, label },
      part: 1,
      skillUnitId: 'example-1',
    },
    from,
  );
const bindingOf = (...items: BoundAssessment[]): QuizBinding =>
  sealed({
    outlineId: 'q-1',
    ...OWNER,
    items,
    points: items.map((_, index) => `purpose ${index + 1}`),
  });
const choice = (question: string, right: string, ...wrong: string[]) => ({
  id: 'x',
  type: 'single' as const,
  question,
  options: [right, ...wrong].map((label, index) => ({ value: 'ABCD'[index]!, label })),
  answer: ['A'],
});
const slope = (points: string, right = '3', ...wrong: string[]) =>
  choice(
    `أوجد ميل المستقيم المار بالنقطتين ${points}`,
    right,
    ...(wrong.length > 0 ? wrong : ['4', '5']),
  );
/** A book item asked in the words the server puts on its quiz: the book's own. */
const inPrint = (unitId: string, label: string) =>
  choice(
    shownQuestion(evidenceOf(boundItem(unitId, label), OWNER, evidence)!.reference!.question!)!,
    '3',
    '4',
    '5',
  );
const SEVENTH = inPrint('practice-1', '7');
const EIGHTH = inPrint('practice-1', '8');
/** Item 7 in other words, which still ask it. */
const ANEW = slope('(31, 33)، (32, 36)');
/** Item 6 has the same answer as 7 and 8 and is bound to no quiz here. */
const SIXTH = slope('(21, 23)، (22, 26)');
const CHECKED = inPrint('check-1', '1A');
const FRANCE = choice('ما عاصمة فرنسا؟', 'باريس', 'لندن');

const IDEA = 'المستقيمات المتوازية لها الميل نفسه.';
const withIdea = { ...evidence, unitTexts: new Map([['idea', IDEA]]) };
const concept = () =>
  bindingOf(
    bound(
      'ref-idea',
      {
        priority: 5,
        use: 'conceptual_fallback',
        unitIds: ['idea'],
        identity: { kind: 'concept' },
      },
      withIdea,
    ),
  );
const PARALLEL = choice('ما العلاقة بين ميلي مستقيمين متوازيين؟', 'الميل نفسه', 'الميلان مختلفان');
const UNPROVED = choice(
  'لو توازى مستقيمان، فماذا تتوقع عن الميل نفسه لكل منهما؟',
  'لها الميل نفسه',
  'لا علاقة بين الميلين',
);

describe('what a quiz really delivered', () => {
  const binding = bindingOf(
    boundItem('practice-1', '7'),
    boundItem('practice-1', '8'),
    boundItem('check-1', '1A'),
  );
  const [ref7, ref8, ref1] = binding.items.map((item) => item.ref);

  it.each<[string, unknown[], { refs: (string | undefined)[]; unmatched: number }]>([
    [
      'whole, in the questions’ order',
      [EIGHTH, SEVENTH, CHECKED],
      { refs: [ref8, ref7, ref1], unmatched: 0 },
    ],
    ['shortened', [SEVENTH], { refs: [ref7], unmatched: 0 }],
    ['one item twice', [SEVENTH, SEVENTH], { refs: [ref7], unmatched: 1 }],
    [
      'a sibling of the same answer in place of one',
      [SEVENTH, SIXTH],
      { refs: [ref7], unmatched: 1 },
    ],
    [
      'the right question with a wrong key',
      [SEVENTH, slope('(41, 43)، (42, 46)', '4', '3', '5')],
      { refs: [ref7], unmatched: 1 },
    ],
    [
      'the approved answer beside a second one that states it',
      [slope('(31, 33)، (32, 36)', '3', '3.0', '5')],
      { refs: [], unmatched: 1 },
    ],
    [
      'a wrong key first and the same question well keyed after it',
      [slope('(31, 33)، (32, 36)', '5', '3', '4'), SEVENTH],
      { refs: [ref7], unmatched: 1 },
    ],
    ['empty', [], { refs: [], unmatched: 0 }],
    ['unreadable', [null, 'x', {}], { refs: [], unmatched: 3 }],
  ])('reads a quiz delivered %s', (_name, questions, delivered) => {
    expect(deliveredIdentityOf(binding, questions, evidence)).toEqual(delivered);
  });

  it('counts nothing for a missing or stale binding', () => {
    const stale = bindingOf({ ...boundItem('practice-1', '7'), evidence: 'other' });
    for (const none of [undefined, stale])
      expect(deliveredIdentityOf(none, [SEVENTH], evidence)).toEqual({ refs: [], unmatched: 1 });
  });

  it('gives two items printed in the same words to the questions their answers name', () => {
    const text = 'أوجد ميل المستقيم في كل مما يأتي:\n1) (1, 2)، (3, 8)';
    const keyed = (unitId: string, answer: number): KeyedGuideItem => ({
      contentUnitId: unitId,
      label: '1',
      element: 'exercise',
      number: 1,
      letter: null,
      display: 'س1',
      answer: { type: 'number', value: answer },
    });
    const from: AssessmentEvidence = {
      guide: { keyed: [keyed('a', 3), keyed('b', 4)] },
      guideItems: ['a', 'b'].map((contentUnitId) => ({
        contentUnitId,
        label: '1',
        status: 'approved' as const,
      })),
      unitTexts: new Map([
        ['a', text],
        ['b', text],
      ]),
      factUnits: [],
    };
    const both = bindingOf(boundItem('a', '1', from), boundItem('b', '1', from));
    const asked = (right: string) =>
      choice('أوجد ميل المستقيم في كل مما يأتي:\n(1, 2)، (3, 8)', right, '9');
    expect(deliveredIdentityOf(both, [asked('4'), asked('3')], from).refs).toEqual([
      'ref-b-1',
      'ref-a-1',
    ]);
  });

  it.each<[string, unknown[], { refs: string[]; unmatched: number }]>([
    ['its single question on the bound passage', [PARALLEL], { refs: ['ref-idea'], unmatched: 0 }],
    // One question is not enough: it has to stay on the passage the quiz was bound to.
    ['a single question on nothing the lesson teaches', [FRANCE], { refs: [], unmatched: 1 }],
    ['two questions', [PARALLEL, PARALLEL], { refs: [], unmatched: 2 }],
    ['a question with no key', [{ ...PARALLEL, answer: [] }], { refs: [], unmatched: 1 }],
    ['no question', [], { refs: [], unmatched: 0 }],
  ])('reads the conceptual quiz from %s', (_name, questions, delivered) => {
    expect(deliveredIdentityOf(concept(), questions, withIdea)).toEqual(delivered);
  });

  // It stays on its passage, and nobody can prove that it asks just that.
  it('counts a conceptual question in words nobody proved as delivered, and says so', () => {
    expect(deliveredIdentityOf(concept(), [UNPROVED], withIdea)).toEqual({
      refs: ['ref-idea'],
      unmatched: 0,
      unproved: 1,
    });
    const found = judged({
      plan: {
        mathPlannerAssessment: recordOf([concept()]),
        learningObjectives: [objective('lo-1')],
      } as never,
      evidence: withIdea,
      outlines: IDEA_TAUGHT,
      scenes: live([UNPROVED]).map((scene) =>
        scene.outlineId === 'q-1'
          ? { ...scene, auditedQuestions: [auditedQuestionDigest(UNPROVED)] }
          : scene,
      ),
    }).filter(({ code }) => code.startsWith('QUIZ_'));
    // A person reads it. The quiz is whole, so the episode that waits for it is not held.
    expect(found).toMatchObject([
      { code: 'QUIZ_QUESTION_NOT_PROVED', outlineId: 'q-1', blocking: false },
    ]);
    expect(found[0]!.message).not.toMatch(/الميل|ref-/);
  });
});

// ── The one judgement ───────────────────────────────────────────────────────────────

const HOLD: EmbeddedHold = {
  unitId: 'example-1',
  taskId: 'example-1#1',
  text: '1) أوجد ميل المستقيم المار بالنقطتين (51, 52)، (53, 58)',
};
const outline = (id: string, type: string, rest: object = {}) =>
  ({ id, type, title: id, description: '', keyPoints: [], order: 1, ...rest }) as SceneOutline;
const quizScene = (id: string, questions: readonly unknown[]) => ({
  id: `scene-${id}`,
  outlineId: id,
  content: { type: 'quiz', questions },
});
const step = (say: string, text: string) => ({
  id: say,
  say,
  sentences: [{ id: `${say}-s`, text: say }],
  ops: [{ op: 'write', id: `${say}-w`, text, x: 0, y: 0 }],
});
const ASK = step('جربوا هذا السؤال قبل الحل.', HOLD.text);
const SOLVE = step(
  'الآن نحسب الميل. المستقيمات المتوازية لها الميل نفسه.',
  '(58 - 52) / (53 - 51) = 3',
);
/** The host episode: the check on the board, then its solution, with or without a pause. */
const boardScene = (id: string, held = true) => ({
  id: `scene-${id}`,
  outlineId: id,
  content: { type: 'whiteboard-episode', program: { steps: [ASK, SOLVE] } },
  actions: [
    { type: 'speech', text: ASK.say },
    ...(held ? [{ type: 'pause', id: 'p', purpose: 'thinking', resume: 'learner' }] : []),
    { type: 'speech', text: SOLVE.say },
  ],
});

const QUIZ = bindingOf(boundItem('practice-1', '7'), boundItem('practice-1', '8'));
const recordOf = (
  bindings: QuizBinding[],
  {
    embeddedHolds = [],
    taskFigures = [],
    ...rest
  }: Partial<AssessmentBindingRecord & RetainedDuties> = {},
) => ({
  ...sealedDuties({ embeddedHolds, taskFigures }),
  bindings,
  rejected: [],
  untestedSkills: [],
  planned: ['host', 'q-1', 'later'],
  offered: [],
  applicationNotChosen: [],
  ...rest,
});
const objective = (objectiveRef: string) => ({ objectiveRef, snapshot: { statement: 'هدف' } });
const OUTLINES = [
  outline('host', 'whiteboard-episode', {
    teachingRole: 'worked_example',
    sourceContentUnitIds: ['example-1'],
  }),
  outline('q-1', 'quiz'),
  outline('later', 'whiteboard-episode', {
    teachingRole: 'explanation',
    prerequisiteQuizOutlineIds: ['q-1'],
  }),
];
it('restores only a provable learner turn before the solution', () => {
  const episode = { content: boardScene('host', false).content } as unknown as InteractiveEpisode;
  const recover = (input: InteractiveEpisode, holds = [HOLD]) =>
    restoreLearnerTurn(input, 'scene', 'host', OUTLINES, holds, () => HOLD.text, []);
  const result = recover(episode);
  expect(episodeActions('scene', result).map((a) => a.type)).toEqual(['speech', 'pause', 'speech']);
  expect(result.checks?.get(ASK.id)).toMatchObject({ resume: 'learner', purpose: 'thinking' });
  expect(result.content).toBe(episode.content);
  expect(recover(result)).toBe(result);
  expect(recover(episode, [HOLD, { ...HOLD, taskId: 'other' }])).toBe(episode);
  const early = {
    content: { type: 'whiteboard-episode', program: { steps: [SOLVE, ASK] } },
  } as unknown as InteractiveEpisode;
  expect(recover(early)).toBe(early);
});
/** The first episode also teaches the passage of the conceptual question. */
const IDEA_TAUGHT = [
  { ...OUTLINES[0]!, sourceContentUnitIds: ['example-1', 'idea'] },
  ...OUTLINES.slice(1),
];
const later = { id: 'scene-later', outlineId: 'later', content: { type: 'whiteboard-episode' } };
const live = (questions: readonly unknown[] | null, held = true) => [
  boardScene('host', held),
  ...(questions ? [quizScene('q-1', questions)] : []),
  later,
];
const judged = (change: Partial<PlannerDeliveryInput> = {}) =>
  plannerDefects({
    plan: {
      mathPlannerAssessment: recordOf([QUIZ], { embeddedHolds: [HOLD] }),
      learningObjectives: [objective('lo-1')],
    } as never,
    outlines: OUTLINES,
    scenes: live([SEVENTH, EIGHTH]),
    evidence,
    ...change,
  });
it('keeps unresolved source obligations at Submit even with every scene present', () => {
  const result = judged({
    plan: {
      mathPlannerAssessment: recordOf([QUIZ], { embeddedHolds: [HOLD] }),
      learningObjectives: [objective('lo-1')],
      mathSourceReview: {
        pendingUnitIds: ['unit-a'],
        questions: [],
        figures: [],
        pendingTaskIds: [],
        digest: 'a'.repeat(64),
      },
    } as never,
  });
  expect(result).toContainEqual(
    expect.objectContaining({ code: 'MATH_SOURCE_REVIEW', blocking: true, unitIds: ['unit-a'] }),
  );
});
const codes = (defects: readonly PlannerDefect[]) => defects.map(({ code }) => code);
const blocking = (defects: readonly PlannerDefect[]) =>
  defects.filter((defect) => defect.blocking).map(({ code }) => code);
const blockingOf = (defects: readonly PlannerDefect[]) =>
  defects.filter((defect) => defect.blocking);
const GATE = 'QUIZ_GATE_NOT_DELIVERED';

describe('what a lesson owes and does not deliver', () => {
  it('is nothing when every quiz, gate and pause is whole', () => {
    expect(blocking(judged())).toEqual([]);
  });

  it.each<[string, readonly unknown[], string[]]>([
    ['a question short', [SEVENTH], ['QUIZ_ITEM_MISSING']],
    [
      'another item of the same answer in place of one',
      [SEVENTH, SIXTH],
      ['QUIZ_ITEM_MISSING', 'QUIZ_QUESTION_FOREIGN'],
    ],
    ['out of order', [EIGHTH, SEVENTH], ['QUIZ_OUT_OF_ORDER']],
    ['one item asked again', [SEVENTH, EIGHTH, EIGHTH], ['QUIZ_QUESTION_REPEATED']],
    ['a question too many', [SEVENTH, EIGHTH, SIXTH], ['QUIZ_QUESTION_FOREIGN']],
    [
      'wrongly keyed',
      [SEVENTH, slope('(41, 43)، (42, 46)', '4', '3', '5')],
      ['QUIZ_ITEM_MISKEYED'],
    ],
    ['with no question', [], ['QUIZ_ITEM_MISSING', 'QUIZ_ITEM_MISSING']],
  ])('names a quiz delivered %s, and the gate that waits for it', (_name, questions, own) => {
    const defects = judged({ scenes: live(questions) });
    expect(blocking(defects)).toEqual([...own, GATE]);
    for (const defect of defects.filter((entry) => entry.blocking)) {
      const quiz = defect.code !== GATE;
      expect(defect).toMatchObject({
        outlineId: quiz ? 'q-1' : 'later',
        // The quiz, never the episode that waits for it.
        rewriteOutlineId: 'q-1',
        ...(quiz ? { objectiveRef: 'lo-1' } : {}),
      });
    }
  });

  it('names a conceptual quiz that asks about nothing its passage teaches', () => {
    const plan = {
      mathPlannerAssessment: recordOf([concept()]),
      learningObjectives: [objective('lo-1')],
    } as never;
    const asked = (question: unknown) =>
      blocking(
        judged({
          plan,
          evidence: withIdea,
          outlines: IDEA_TAUGHT,
          scenes: live([question]).map((scene) =>
            scene.outlineId === 'q-1'
              ? { ...scene, auditedQuestions: [auditedQuestionDigest(question as typeof PARALLEL)] }
              : scene,
          ),
        }),
      );
    expect(asked(PARALLEL)).toEqual([]);
    expect(asked(FRANCE)).toEqual(['QUIZ_ITEM_MISSING', 'QUIZ_QUESTION_FOREIGN', GATE]);
  });

  it('never names a book word, an answer or a reference in a message', () => {
    const said = JSON.stringify(
      judged({ scenes: live([SIXTH], false) }).map(({ message }) => message),
    );
    for (const secret of ['ref-', 'ميل', '51', '33', 'A'])
      expect(said.replace(/QUIZ|EMBEDDED/gu, '')).not.toContain(secret);
  });

  describe('a quiz that is not on the Stage', () => {
    const scenes = live(null);

    it('blocks, and is written again', () => {
      expect(judged({ scenes }).filter((defect) => defect.blocking)).toMatchObject([
        { code: 'QUIZ_NOT_ON_STAGE', outlineId: 'q-1', rewriteOutlineId: 'q-1' },
        { code: GATE, outlineId: 'later', rewriteOutlineId: 'q-1' },
      ]);
    });

    it('does not block when the run dropped and recorded it, but its gate does', () => {
      const droppedQuizIds = new Set(['q-1']);
      const defects = judged({ scenes, droppedQuizIds });
      expect(defects).toContainEqual(
        expect.objectContaining({ code: 'QUIZ_DROPPED', objectiveRef: 'lo-1', blocking: false }),
      );
      expect(blocking(defects)).toEqual([GATE]);
      const ungated = OUTLINES.map((entry) => ({ ...entry, prerequisiteQuizOutlineIds: [] }));
      expect(blocking(judged({ scenes, droppedQuizIds, outlines: ungated }))).toEqual([]);
    });

    it('is not excused by a mark on its plan entry alone', () => {
      const marked = OUTLINES.map((entry) => ({
        ...entry,
        checkQuizDropped: { reason: 'unverified_answer_key' as const, sceneId: 's' },
      }));
      expect(blocking(judged({ scenes, outlines: marked }))).toContain('QUIZ_NOT_ON_STAGE');
    });

    it('is waited for while the run has not written it yet', () => {
      expect(blocking(judged({ scenes, unwritten: new Set(['q-1']) }))).toEqual([]);
    });
  });

  it.each<[string, Partial<PlannerDeliveryInput>, string]>([
    [
      'was added after the plan',
      { scenes: [...live([SEVENTH, EIGHTH]), quizScene('q-new', [SIXTH])] },
      'QUIZ_UNBOUND',
    ],
    [
      'is on the Stage twice',
      { scenes: [...live([SEVENTH, EIGHTH]), quizScene('q-1', [SEVENTH, EIGHTH])] },
      'QUIZ_SECOND_SCENE',
    ],
    [
      'stands on evidence that changed',
      { evidence: { ...evidence, unitTexts: new Map() } },
      'QUIZ_EVIDENCE_CHANGED',
    ],
  ])('leaves a quiz that %s to a person', (_name, change, code) => {
    const found = judged(change).filter((defect) => defect.code === code);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ blocking: true });
    expect(found[0]).not.toHaveProperty('rewriteOutlineId');
  });

  it('names an objective the plan has no quiz for, however many Scenes there are', () => {
    const plan = {
      mathPlannerAssessment: recordOf([QUIZ]),
      learningObjectives: [objective('lo-1'), objective('lo-2')],
    } as never;
    const [defect, ...rest] = judged({ plan }).filter((entry) => entry.blocking);
    expect(rest).toEqual([]);
    expect(defect).toMatchObject({
      code: 'QUIZ_NOT_PLANNED',
      objectiveRef: 'lo-2',
      outlineId: null,
    });
    expect(defect).not.toHaveProperty('rewriteOutlineId');
  });

  it('asks an engine attempt for questions, and for no binding', () => {
    const plan = {
      mathPlannerAssessment: recordOf([QUIZ]),
      mathPlannerCounts: { origins: { planned: [], inserted: { 'x-attempt': 'attempt' } } },
      learningObjectives: [objective('lo-1')],
    } as never;
    const outlines = [
      ...OUTLINES.slice(0, 2),
      outline('x-attempt', 'quiz'),
      { ...OUTLINES[2]!, prerequisiteQuizOutlineIds: ['x-attempt'] },
    ];
    const withAttempt = (questions: unknown[]) => {
      const scenes = live([SEVENTH, EIGHTH]);
      scenes.splice(2, 0, quizScene('x-attempt', questions));
      return judged({ plan, outlines, scenes });
    };
    expect(blocking(withAttempt([SIXTH]))).toEqual(['ATTEMPT_KEY_UNVERIFIED', GATE]);
    expect(blocking(withAttempt([{ ...SIXTH, hasAnswer: false, answer: [] }]))).toEqual([]);
    // An attempt with no question is itself missing its turn, and lets nobody through.
    expect(withAttempt([]).filter((defect) => defect.blocking)).toMatchObject([
      { code: 'ATTEMPT_QUESTION_MISSING', rewriteOutlineId: 'x-attempt' },
      { code: GATE, rewriteOutlineId: 'x-attempt' },
    ]);
  });
});

// Review 3 (23 Dec 2026): what an edit after the run could change without any defect.
describe('a lesson changed after its run', () => {
  const saying = (analysis: string) => ({ ...SEVENTH, analysis });
  const [host, quiz, last] = live([SEVENTH, EIGHTH]);

  it('R3-core: is refused for a reworded question, another task’s explanation, a moved example', () => {
    expect(blocking(judged())).toEqual([]);
    const right = saying('الميل = (36 - 33) / (32 - 31) = 3');
    expect(blocking(judged({ scenes: live([right, EIGHTH]) }))).toEqual([]);

    const asked = judged({ scenes: live([ANEW, EIGHTH]) });
    expect(blocking(asked)).toEqual(['QUIZ_QUESTION_REWORDED', GATE]);
    const other = saying('الإجابة هي 5 لأن 2 + 3 = 5');
    const explained = judged({ scenes: live([other, EIGHTH]) });
    expect(blocking(explained)).toEqual(['QUIZ_EXPLANATION_CONTRADICTS', GATE]);
    for (const [defect] of [asked, explained])
      expect(defect).toMatchObject({ outlineId: 'q-1', rewriteOutlineId: 'q-1' });

    const ungated = OUTLINES.map((entry) => ({ ...entry, prerequisiteQuizOutlineIds: [] }));
    const placed = (scenes: PlannerDeliveryInput['scenes']) =>
      judged({ scenes, outlines: ungated }).filter(({ code }) => code === 'QUIZ_BEFORE_TEACHING');
    expect(placed([host!, quiz!, last!])).toEqual([]);
    const [moved] = placed([quiz!, host!, last!]);
    expect(moved).toMatchObject({ outlineId: 'q-1', unitIds: ['example-1'], blocking: true });
    // No writing moves a slide. One that is gone can be written.
    expect(moved).not.toHaveProperty('rewriteOutlineId');
    expect(placed([quiz!, last!])).toMatchObject([{ blocking: true, rewriteOutlineId: 'host' }]);
  });

  it('knows an example that left the plan too, and one the run still has to write', () => {
    const scenes = [quiz!, last!];
    const found = (change: Partial<PlannerDeliveryInput>) =>
      codes(judged({ scenes, ...change })).includes('QUIZ_BEFORE_TEACHING');
    expect(found({ outlines: OUTLINES.slice(1) })).toBe(true);
    expect(found({ unwritten: new Set(['host']) })).toBe(false);
    // An example that only opens or sums up the lesson solves nothing.
    const [example, ...others] = OUTLINES;
    const summed = [{ ...example!, teachingRole: 'summary' } as SceneOutline, ...others];
    expect(found({ scenes: [host!, quiz!, last!], outlines: summed })).toBe(true);
  });

  it('finds a conceptual question whose passage no episode before it teaches any more', () => {
    const teaching = (id: string, teachingRole = 'explanation') =>
      outline(id, 'whiteboard-episode', { teachingRole, sourceContentUnitIds: ['idea'] });
    const board = (id: string, text = IDEA) => ({
      id: `scene-${id}`,
      outlineId: id,
      content: { type: 'whiteboard-episode', program: { steps: [step('نشرح', text)] } },
    });
    const asked = quizScene('q-1', [PARALLEL]);
    const plan = {
      mathPlannerAssessment: recordOf([concept()]),
      learningObjectives: [objective('lo-1')],
    } as never;
    const outlines = [
      teaching('idea-1'),
      teaching('idea-2', 'worked_example'),
      teaching('closing', 'summary'),
      ...OUTLINES,
    ];
    const found = (
      scenes: PlannerDeliveryInput['scenes'],
      change: Partial<PlannerDeliveryInput> = {},
    ) =>
      judged({ plan, evidence: withIdea, outlines, scenes, ...change }).filter(
        ({ code }) => code === 'QUIZ_BEFORE_TEACHING',
      );
    // The whole lesson, and the passage taught by the second episode alone, in any role that does.
    expect(found([board('idea-1'), board('idea-2'), asked])).toEqual([]);
    expect(found([board('idea-1', 'المستقيمات'), board('idea-2', 'المتوازية'), asked])).toEqual([]);
    expect(
      found([board('idea-1', 'المستقيمات'), board('idea-2', 'المستقيمات'), asked]),
    ).toHaveLength(1);
    expect(found([board('idea-2'), asked, board('idea-1')])).toEqual([]);
    // Every one of them moved behind the quiz, or gone.
    const [moved, ...rest] = found([asked, board('idea-1'), board('idea-2')]);
    expect(rest).toEqual([]);
    expect(moved).toMatchObject({ outlineId: 'q-1', unitIds: ['idea'], blocking: true });
    expect(moved).not.toHaveProperty('rewriteOutlineId');
    expect(found([asked])).toMatchObject([{ rewriteOutlineId: 'idea-1' }]);
    // A summary and an episode on something else teach none of it.
    expect(found([board('closing'), host!, asked])).toHaveLength(1);
    // One the run still has to write is not missing yet.
    expect(found([asked], { unwritten: new Set(['idea-1']) })).toEqual([]);
    // Two passages, and nothing says on which one it asks: one of them is enough.
    const two = { ...evidence, unitTexts: new Map([...withIdea.unitTexts, ['other', IDEA]]) };
    const onBoth = bindingOf(
      bound(
        'ref-both',
        {
          priority: 5,
          use: 'conceptual_fallback',
          unitIds: ['other', 'idea'],
          identity: { kind: 'concept' },
        },
        two,
      ),
    );
    const both = {
      plan: {
        mathPlannerAssessment: recordOf([onBoth]),
        learningObjectives: [objective('lo-1')],
      } as never,
      evidence: two,
    };
    expect(found([board('idea-1'), asked], both)).toEqual([]);
    const short = (text: string) => ({
      ...board('idea-1'),
      content: { type: 'whiteboard-episode', program: { steps: [step(text, text)] } },
    });
    expect(found([short('مرحبا'), asked], both)).toHaveLength(1);
    expect(found([short('المثلث له ثلاثة أضلاع'), asked], both)).toHaveLength(1);
    expect(found([short('المستقيمات المتوازية متساوية الميل'), asked], both)).toEqual([]);
    expect(found([asked], both)).toMatchObject([{ unitIds: ['other', 'idea'] }]);
  });

  it('no longer stands on a check that read another question', () => {
    const plan = {
      mathPlannerAssessment: recordOf([concept()]),
      learningObjectives: [objective('lo-1')],
    } as never;
    const checked = (question: unknown, auditedQuestions?: string[] | null) =>
      judged({
        plan,
        evidence: withIdea,
        outlines: IDEA_TAUGHT,
        scenes: [
          host!,
          {
            ...quizScene('q-1', [question]),
            ...(auditedQuestions !== undefined ? { auditedQuestions } : {}),
          },
          last!,
        ],
      })
        .filter(({ code }) => code.startsWith('QUIZ_'))
        .map(({ code, blocking: stops }) => [code, stops]);
    const digest = auditedQuestionDigest(UNPROVED);
    expect(checked(UNPROVED, [digest])).toEqual([['QUIZ_QUESTION_NOT_PROVED', false]]);
    for (const proof of [undefined, null, []])
      expect(checked(UNPROVED, proof)).toEqual([
        ['QUIZ_CHECK_OUTDATED', true],
        [GATE, true],
      ]);
    const edited = { ...UNPROVED, analysis: 'لأن الميل واحد.' };
    expect(checked(edited, [digest])).toEqual([
      ['QUIZ_CHECK_OUTDATED', true],
      [GATE, true],
    ]);
    // Proved words say nothing of the key and the explanation: those stand on the check too.
    const proved = auditedQuestionDigest(PARALLEL);
    expect(checked(PARALLEL, [proved])).toEqual([]);
    expect(checked(PARALLEL)).toEqual([
      ['QUIZ_CHECK_OUTDATED', true],
      [GATE, true],
    ]);
    expect(checked({ ...PARALLEL, analysis: 'لأن الميلين مختلفان.' }, [proved])).toEqual([
      ['QUIZ_CHECK_OUTDATED', true],
      [GATE, true],
    ]);
  });

  it('is the question the check read when only its digits were put in the book’s style', () => {
    const scene = { type: 'quiz', content: { questions: [slope('(1.5, 2)، (3, 8)', '4')] } };
    const [read] = structuredClone(scene.content.questions);
    normalizeSceneDigits(scene, 'arabic-indic');
    const [stored] = scene.content.questions;
    expect(stored!.question).toContain('١٫٥');
    expect(auditedQuestionDigest(stored)).toBe(auditedQuestionDigest(read));
    expect(auditedQuestionDigest({ ...stored, answer: ['B'] })).not.toBe(
      auditedQuestionDigest(read),
    );
  });

  it('shows no private reference, and says where and never which', () => {
    const shown = saying('انظر ref-practice-1-7');
    const found = judged({ scenes: live([shown, EIGHTH]) }).filter(
      ({ code }) => code === 'PRIVATE_REFERENCE_SHOWN',
    );
    expect(found).toMatchObject([
      { outlineId: 'q-1', sceneId: 'scene-q-1', rewriteOutlineId: 'q-1', blocking: true },
    ]);
    expect(found[0]!.message).toContain('analysis');
    expect(found[0]!.message).not.toContain('ref-practice');
    // The same one in another place is no new fault.
    const before = judged({ scenes: live([shown, EIGHTH]) });
    const after = judged({ scenes: live([EIGHTH, shown]) });
    expect(codes(addedDefects(before, after))).not.toContain('PRIVATE_REFERENCE_SHOWN');
  });

  it('is said to a person in one statement for the quiz, which a new writing settles', () => {
    const defects = judged({ scenes: live([ANEW, EIGHTH]) });
    const [said] = plannerStatementsOf(
      defects,
      [{ id: 'scene-q-1', order: 1, title: 'س' }] as never,
      [],
      () => 'س7',
    );
    expect(said).toMatchObject({ rewritable: true, blocking: true, items: ['س7'] });
    expect(said!.text).toContain('يعرض بغير نص الكتاب المعتمد');
  });
});

describe('an episode that waits for a quiz', () => {
  it('waits for ever when the quiz comes after it, and no new writing settles that', () => {
    const [host, quiz, waiting] = live([SEVENTH, EIGHTH]);
    const [defect] = judged({ scenes: [host!, waiting!, quiz!] }).filter((entry) => entry.blocking);
    expect(defect).toMatchObject({ code: GATE, outlineId: 'later' });
    expect(defect).not.toHaveProperty('rewriteOutlineId');
  });

  it.each(['gone', 'host'])('is never let through by %s, which is no quiz of the plan', (id) => {
    const outlines = [
      ...OUTLINES.slice(0, 2),
      { ...OUTLINES[2]!, prerequisiteQuizOutlineIds: [id] },
    ];
    const [defect] = judged({ outlines }).filter((entry) => entry.blocking);
    expect(defect).toMatchObject({ code: GATE, outlineId: 'later' });
    expect(defect).not.toHaveProperty('rewriteOutlineId');
  });

  it('is not judged once a person took it off the Stage', () => {
    const scenes = live([SEVENTH, EIGHTH]).filter(({ outlineId }) => outlineId !== 'later');
    const outlines = [
      ...OUTLINES.slice(0, 2),
      { ...OUTLINES[2]!, prerequisiteQuizOutlineIds: ['gone'] },
    ];
    expect(blocking(judged({ scenes, outlines }))).toEqual([]);
    // One the run still has to write is.
    expect(blocking(judged({ scenes, outlines, unwritten: new Set(['later']) }))).toEqual([GATE]);
  });
});

describe('a check printed inside an example', () => {
  it('blocks without its pause, and its episode is written again', () => {
    expect(
      judged({ scenes: live([SEVENTH, EIGHTH], false) }).filter((defect) => defect.blocking),
    ).toMatchObject([
      { code: 'EMBEDDED_CHECK_NOT_HELD', outlineId: 'host', rewriteOutlineId: 'host' },
    ]);
  });

  it('is shown and does not block when its pause is there and no answer is graded', () => {
    const found = judged().filter(({ code }) => code === 'EMBEDDED_CHECK_UNGRADED');
    expect(found).toMatchObject([{ outlineId: 'host', blocking: false }]);
  });

  it('blocks when the board solves it to another value than the approved answer', () => {
    const answered = (status: string, value: number) =>
      judged({
        evidence: {
          ...evidence,
          guideItems: [
            ...evidence.guideItems,
            {
              contentUnitId: 'example-1',
              label: '1',
              element: 'try_it',
              status,
              answer: { type: 'number', value },
            },
          ] as never,
        },
      }).filter(({ code }) => code.startsWith('EMBEDDED_CHECK'));
    // The board of this lesson works it out to 3.
    expect(answered('approved', 3)).toMatchObject([
      { code: 'EMBEDDED_CHECK_UNGRADED', blocking: false },
    ]);
    expect(answered('approved', 5)).toMatchObject([
      { code: 'EMBEDDED_CHECK_NOT_HELD', problem: 'solution_missing', blocking: true },
    ]);
    // An answer that is only settled was never approved, so it judges nothing.
    expect(answered('settled', 5)).toMatchObject([
      { code: 'EMBEDDED_CHECK_UNGRADED', blocking: false },
    ]);
  });

  it('is left out while its episode is still to be written', () => {
    const scenes = live([SEVENTH, EIGHTH]).slice(1);
    // The episode is also the example whose skill the quiz applies.
    expect(codes(judged({ scenes }))).toEqual(['EMBEDDED_CHECK_NOT_HELD', 'QUIZ_BEFORE_TEACHING']);
    expect(judged({ scenes, unwritten: new Set(['host']) })).toEqual([]);
  });

  it('blocks when no episode of the plan can hold it', () => {
    const outlines = [{ ...OUTLINES[0]!, sourceContentUnitIds: [] }, ...OUTLINES.slice(1)];
    const [defect] = judged({ outlines }).filter((entry) => entry.blocking);
    expect(defect).toMatchObject({ code: 'EMBEDDED_CHECK_NOT_HELD', outlineId: null });
    expect(defect).not.toHaveProperty('rewriteOutlineId');
  });
});

// The request proves and attaches a task's figure. A lesson could still finish with it on no
// board at all, and say nothing.
describe('the figure a book task is set on', () => {
  const SHA = 'ab12cd34'.repeat(8);
  const picture = { op: 'image', id: 'fig', src: '/media/src_4_ab12cd34.png', x: 1, y: 1 };
  const figures = [{ id: 'src-4', sha256: SHA }];
  /** A standalone check at its own episode, or an example, whose board has this step first. */
  const setOn = (attempt: boolean, ops: unknown[], taskId?: string) => {
    const outlines = [
      ...OUTLINES,
      outline('task', 'whiteboard-episode', {
        teachingRole: 'worked_example',
        sourceContentUnitIds: ['pictured'],
      }),
    ];
    const ask = step('جربوا هذا السؤال قبل الحل.', 'أوجد ميل المستقيم في الشكل المجاور');
    const solve = step('الآن نحسب الميل.', 'الميل = 3');
    const scenes = [
      ...live([SEVENTH, EIGHTH]),
      {
        id: 'scene-task',
        outlineId: 'task',
        content: {
          type: 'whiteboard-episode',
          program: { steps: [{ ...ask, ops: [...ask.ops, ...ops] }, solve] },
        },
        actions: [
          { type: 'speech', text: ask.say },
          { type: 'pause', purpose: 'thinking', resume: 'learner' },
          { type: 'speech', text: solve.say },
        ],
      },
    ];
    const plan = recordOf([QUIZ], {
      embeddedHolds: [HOLD],
      taskFigures: [{ unitId: 'pictured', figures, attempt, ...(taskId ? { taskId } : {}) }],
    });
    return judged({
      outlines,
      scenes,
      plan: {
        mathPlannerAssessment: plan as never,
        learningObjectives: [objective('lo-1')] as never,
      },
    }).filter(({ outlineId }) => outlineId === 'task');
  };

  it('blocks a check the learner works on without it', () => {
    expect(setOn(true, [])).toMatchObject([
      { code: 'TASK_FIGURE_NOT_SHOWN', blocking: true, rewriteOutlineId: 'task' },
    ]);
    // Other bytes under the same name are another picture.
    expect(setOn(true, [{ ...picture, src: '/media/src_4_00000000.png' }])).toHaveLength(1);
    expect(setOn(true, [picture])).toEqual([]);
  });

  it('blocks an example with nothing in its place, and names a drawing there to a person', () => {
    const drawn = ['a', 'b', 'c'].map((id) => ({ op: 'line', id, x1: 0, y1: 0, x2: 90, y2: 0 }));
    const text = (ops: unknown[]) => plannerStatementsOf(setOn(false, ops), [], [])[0]!.text;
    expect(setOn(false, [])).toMatchObject([
      { code: 'TASK_FIGURE_NOT_SHOWN', blocking: true, rewriteOutlineId: 'task' },
    ]);
    expect(setOn(false, drawn)).toMatchObject([
      { code: 'TASK_FIGURE_NOT_SHOWN', blocking: false, rewriteOutlineId: 'task' },
    ]);
    // It is an example's figure, blocking or not, and never spoken of as a check's.
    expect(text([])).toContain('ولا رسمًا بديلًا له');
    expect(text(drawn)).toContain('راجع ما تعرضه مكانه لكل مسألة');
    // The learner works a check alone: no drawing stands for its picture.
    expect(setOn(true, drawn)).toMatchObject([{ code: 'TASK_FIGURE_NOT_SHOWN', blocking: true }]);
    expect(setOn(false, [picture])).toEqual([]);
  });

  it('is said once for a check inside an example, by the check’s own turn', () => {
    expect(setOn(true, [], HOLD.taskId)).toEqual([]);
  });
});

// ── The learner's own attempt before an exercise group ──────────────────────────────

describe('the attempt before a group of exercises', () => {
  const bookStructure = {
    units: lesson.units.map(({ id, element }) => ({ contentUnitId: id, element })),
  };
  const group = (teachingRole = 'worked_example') =>
    outline('group-1', 'whiteboard-episode', {
      teachingRole,
      sourceContentUnitIds: ['practice-1'],
    });
  const [, made, solution] = insertAttemptQuizzes([OUTLINES[1]!, group()], bookStructure as never, {
    unitTexts: evidence.unitTexts,
    exerciseSlideQuestions: [{ 'practice-1': [1, 2, 3] }],
    bookTextOnly: true,
    inlineQuestions: true,
    lessonBudget: true,
    oneSlideChecks: true,
  });
  /** The exercises as the engine lists them for the attempt, asked word for word. */
  const ASKED = made!.keyPoints!.map((point, index) =>
    index === 1 ? choice(point, '4', '3', '5') : choice(point, '3', '4', '5'),
  );
  const FOURTH = slope('(8, 10)، (9, 13)');
  const board = (id: string) => ({
    id: `scene-${id}`,
    outlineId: id,
    content: { type: 'whiteboard-episode' },
  });
  const judge = (
    questions: readonly unknown[] | null,
    change: { outlines?: SceneOutline[]; scenes?: PlannerDeliveryInput['scenes'] } = {},
  ) =>
    judged({
      plan: {
        mathPlannerAssessment: recordOf([QUIZ], { embeddedHolds: [HOLD] }),
        mathPlannerCounts: {
          origins: { planned: [], inserted: { 'group-1-attempt': 'attempt' } },
        },
        learningObjectives: [objective('lo-1')],
        bookStructure,
      } as never,
      outlines: change.outlines ?? [...OUTLINES, made!, solution!],
      scenes: change.scenes ?? [
        ...live([SEVENTH, EIGHTH]),
        ...(questions ? [quizScene('group-1-attempt', questions)] : []),
        board('group-1'),
      ],
    }).filter(({ blocking: stops }) => stops);

  it('asks the teacher about only an exact exercise without a key', () => {
    const noGuide = { ...evidence, guide: null, guideItems: [] };
    expect(readAttempt(made, ASKED, noGuide)).toEqual({
      lost: 0,
      pictured: 0,
      others: [],
      forReview: 3,
    });
    expect(readAttempt(made, [ASKED[0], ASKED[0]], noGuide)).toMatchObject({ invalid: 1 });
    expect(readAttempt(made, [FRANCE], noGuide)).toMatchObject({ invalid: 1 });
    expect(readAttempt(made, [{ ...ASKED[0], answer: ['Z'] }], noGuide)).toMatchObject({
      invalid: 1,
    });
  });
  it('requires one approved raw record even if the resolved key is still present', () => {
    const record = evidence.guideItems.find(
      (row) => row.contentUnitId === 'practice-1' && row.label === '1',
    )!;
    const rest = evidence.guideItems.filter((row) => row !== record);
    for (const guideItems of [
      rest,
      [...rest, { ...record, status: 'settled' as const }],
      [...rest, record, record],
    ]) {
      const reading = readAttempt(made, ASKED, { ...evidence, guideItems });
      expect(reading.invalid).toBe(1);
    }
  });
  it('is made for the three exercises of its group', () => {
    expect(made).toMatchObject({ id: 'group-1-attempt', quizConfig: { questionCount: 3 } });
    expect(ASKED).toHaveLength(3);
  });

  it.each<[string, unknown[]]>([
    ['the book’s own lines', ASKED],
    ['the same exercises in another order', [...ASKED].reverse()],
    [
      'its exercises in the learner’s words',
      [
        slope('(2, 4)، (5, 13)'),
        choice('ما ميل المستقيم المار بالنقطتين (1, 7)، (4, 19)؟', '4', '3', '5'),
        slope('(3, 6)، (6, 15)'),
      ],
    ],
    // Nothing shows what it asks. The writer is told to reword, so that alone is no fault.
    [
      'a question nobody can tie to an exercise',
      [
        ASKED[0],
        ASKED[1],
        {
          ...choice('أي خطوة تأتي أولًا في إيجاد هذا الميل؟', 'أ', 'ب'),
          hasAnswer: false,
          answer: [],
        },
      ],
    ],
    [
      'a question the teacher guide wrote',
      [
        ASKED[0],
        ASKED[1],
        {
          ...choice('ما المبرر؟', 'أ', 'ب'),
          hasAnswer: false,
          answer: [],
          id: 'q_guide_0a0a0a0a0a0a0a0a0a0a',
        },
      ],
    ],
  ])('is whole when it asks %s', (_name, questions) => {
    expect(judge(questions)).toEqual([]);
  });

  it.each<[string, unknown[], string[]]>([
    ...[
      { answer: ['B'] },
      { answer: ['B'], hasAnswer: false },
      {
        options: [
          { label: '3', value: 'A' },
          { label: '3', value: 'B' },
        ],
      },
      { analysis: 'الميل يساوي 17 لأن 34 ÷ 2 = 17.' },
    ].map((patch, i): [string, unknown[], string[]] => [
      'invalid practice ' + i,
      [{ ...ASKED[0], ...patch }, ...ASKED.slice(1)],
      ['ATTEMPT_KEY_UNVERIFIED'],
    ]),
    ['two questions for three exercises', ASKED.slice(1), ['ATTEMPT_QUESTION_MISSING']],
    [
      'one exercise twice',
      [ASKED[0], ASKED[1], slope('(1, 7)، (4, 19)')],
      ['ATTEMPT_QUESTION_MISSING', 'ATTEMPT_KEY_UNVERIFIED'],
    ],
    // Item 7 is what the objective's quiz asks as new.
    [
      'a question reserved for the quiz in place of an exercise',
      [ASKED[0], ASKED[1], ANEW],
      ['ATTEMPT_QUESTION_MISSING', 'ATTEMPT_OTHER_ITEM'],
    ],
    // Last independent check: three of these were no attempt at all, and nothing was said.
    [
      'a question on nothing of the lesson',
      [ASKED[0], ASKED[1], FRANCE],
      ['ATTEMPT_QUESTION_MISSING', 'ATTEMPT_KEY_UNVERIFIED'],
    ],
    [
      'an exercise with data nobody printed',
      [ASKED[0], ASKED[1], slope('(701, 702)، (703, 711)')],
      ['ATTEMPT_QUESTION_MISSING', 'ATTEMPT_KEY_UNVERIFIED'],
    ],
    ['a reserved question beside them', [...ASKED, ANEW], ['ATTEMPT_OTHER_ITEM']],
    [
      'an exercise of another group',
      [...ASKED.slice(0, 2), FOURTH],
      ['ATTEMPT_QUESTION_MISSING', 'ATTEMPT_OTHER_ITEM'],
    ],
  ])('blocks with %s, and is itself written again', (_name, questions, own) => {
    const found = judge(questions);
    expect(codes(found)).toEqual(own);
    for (const defect of found)
      expect(defect).toMatchObject({
        outlineId: 'group-1-attempt',
        sceneId: 'scene-group-1-attempt',
        rewriteOutlineId: 'group-1-attempt',
      });
  });

  it('is judged by the exercises it was made for, never by a count changed since', () => {
    const fewer = { ...made!, quizConfig: { ...made!.quizConfig!, questionCount: 1 } };
    const outlines = [...OUTLINES, fewer, solution!];
    expect(codes(judge(ASKED.slice(0, 1), { outlines }))).toEqual([
      'ATTEMPT_QUESTION_MISSING',
      'ATTEMPT_QUESTION_MISSING',
    ]);
  });

  it('owes four questions at most, the most an attempt has', () => {
    const more = { ...made!, keyPoints: [...made!.keyPoints!, 'أ', 'ب', 'ج'] };
    const outlines = [...OUTLINES, more, solution!];
    expect(judge([...ASKED, FOURTH], { outlines }).map(({ code }) => code)).toEqual([
      'ATTEMPT_QUESTION_MISSING',
      'ATTEMPT_OTHER_ITEM',
    ]);
    const step = choice('أي خطوة تأتي أولًا في إيجاد هذا الميل؟', 'أ', 'ب');
    expect(judge([...ASKED, step], { outlines })).toMatchObject([
      { code: 'ATTEMPT_KEY_UNVERIFIED' },
    ]);
    expect(judge([...ASKED, { ...step, hasAnswer: false, answer: [] }], { outlines })).toEqual([]);
  });

  it('blocks when it is gone and its group is there', () => {
    expect(judge(null)).toMatchObject([
      {
        code: 'ATTEMPT_MISSING',
        outlineId: 'group-1-attempt',
        // The attempt has no Scene. The person is shown the one that needs it.
        sceneId: 'scene-group-1',
        rewriteOutlineId: 'group-1-attempt',
      },
    ]);
    expect(judge(null, { scenes: live([SEVENTH, EIGHTH]) })).toEqual([]);
  });

  // What the run took out itself, because it gave an answer away, stays out of every resume.
  describe('that the run settled itself, and recorded', () => {
    const settle = (rest: object, generationRun = 1) => ({
      outlineId: 'group-1-attempt',
      action: 'questions_removed',
      dropped: [],
      removedQuestions: [],
      items: [],
      findings: [],
      generationRun,
      ...rest,
    });
    const after = (questions: readonly unknown[] | null, ...records: object[]) =>
      judged({
        plan: {
          mathPlannerAssessment: recordOf([QUIZ], { embeddedHolds: [HOLD] }),
          mathPlannerCounts: {
            origins: { planned: [], inserted: { 'group-1-attempt': 'attempt' } },
          },
          learningObjectives: [objective('lo-1')],
          bookStructure,
          guideAnswerSettlements: records,
        } as never,
        outlines: questions ? [...OUTLINES, made!, solution!] : [...OUTLINES, solution!],
        scenes: [
          ...live([SEVENTH, EIGHTH]),
          ...(questions ? [quizScene('group-1-attempt', questions)] : []),
          board('group-1'),
        ],
      })
        .filter(({ code }) => code.startsWith('ATTEMPT_'))
        .map(({ code, blocking: stops }) => [code, stops]);

    it('is a warning when all of it was dropped, and blocks when nothing says so', () => {
      const dropped = settle({ action: 'attempt_dropped', dropped: ['group-1-attempt'] });
      expect(after(null, dropped)).toEqual([['ATTEMPT_DROPPED', false]]);
      expect(after(null)).toEqual([['ATTEMPT_MISSING', true]]);
      // The record of a run that was thrown away says nothing of this one.
      expect(after(null, dropped, settle({ outlineId: 'other' }, 2))).toEqual([
        ['ATTEMPT_MISSING', true],
      ]);
    });

    it('is a warning for the questions it took out, and blocks for one more', () => {
      const one = settle({ removedQuestions: [0] });
      expect(after(ASKED.slice(1), one)).toEqual([['ATTEMPT_QUESTION_MISSING', false]]);
      expect(after(ASKED.slice(2), one)).toEqual([
        ['ATTEMPT_QUESTION_MISSING', false],
        ['ATTEMPT_QUESTION_MISSING', true],
      ]);
    });
  });

  it('does not stop the lesson for an exercise that no quiz can show the picture of', () => {
    const [first, ...others] = made!.keyPoints!;
    const pictured = {
      ...made!,
      keyPoints: [`${first} في الشكل المجاور`, ...others],
    } as SceneOutline;
    const outlines = [...OUTLINES, pictured, solution!];
    expect(judge(ASKED.slice(1), { outlines })).toEqual([]);
    expect(codes(judge(ASKED.slice(2), { outlines }))).toEqual(['ATTEMPT_QUESTION_MISSING']);
  });

  it('is no attempt once the solution comes first, and no new writing moves it', () => {
    const [defect, ...rest] = judge(null, {
      scenes: [...live([SEVENTH, EIGHTH]), board('group-1'), quizScene('group-1-attempt', ASKED)],
    });
    expect(rest).toEqual([]);
    expect(defect).toMatchObject({ code: 'ATTEMPT_MISSING', outlineId: 'group-1-attempt' });
    expect(defect).not.toHaveProperty('rewriteOutlineId');
  });

  it('blocks when it left the plan too, with nothing to write again', () => {
    const [defect, ...rest] = judge(null, { outlines: [...OUTLINES, solution!] });
    expect(rest).toEqual([]);
    expect(defect).toMatchObject({ code: 'ATTEMPT_MISSING', outlineId: 'group-1-attempt' });
    expect(defect).not.toHaveProperty('rewriteOutlineId');
  });

  it.each(['explanation', 'summary'])(
    'is owed by an episode on exercises alone that was turned into %s',
    (teachingRole) => {
      const turned = group(teachingRole);
      const plain = (outlines: SceneOutline[]) =>
        judged({
          plan: {
            mathPlannerAssessment: recordOf([QUIZ], { embeddedHolds: [HOLD] }),
            learningObjectives: [objective('lo-1')],
            bookStructure,
          } as never,
          outlines,
          scenes: [...live([SEVENTH, EIGHTH]), board('group-1')],
        }).filter(({ blocking: stops }) => stops);
      expect(plain([...OUTLINES, turned])).toMatchObject([
        { code: 'ATTEMPT_MISSING', outlineId: 'group-1-attempt', sceneId: 'scene-group-1' },
      ]);
      // The engine itself decided that this one has no question to put to the learner.
      expect(plain([...OUTLINES, group()])).toEqual([]);
      // An episode that teaches and only cites an exercise beside its own unit solves none.
      const teaches = { ...turned, sourceContentUnitIds: ['rule-1', 'practice-1'] };
      expect(plain([...OUTLINES, teaches])).toEqual([]);
    },
  );

  it('names no book word and no answer in a message', () => {
    const said = judge([ASKED[0], ANEW]).map(({ message }) => message);
    expect(said.join(' ')).toContain('item 7 of unit practice-1');
    expect(said.join(' ')).not.toMatch(/ميل|31|ref-/u);
  });
});

// ── An exercise given away before the quiz that asks it ─────────────────────────────

describe('a board before the quiz', () => {
  const QUESTION = 'أوجد ميل المستقيم المار بالنقطتين (31, 33)، (32, 36)';
  const WORK = 'الميل = (36 - 33) / (32 - 31) = 3';
  /** A teaching board that writes these texts, a step each, before the quiz or after it. */
  const written = (
    texts: readonly string[],
    {
      units = ['rule-1'],
      after = false,
      from = evidence,
    }: { units?: string[]; after?: boolean; from?: AssessmentEvidence } = {},
  ) => {
    const taught = {
      id: 'scene-taught',
      outlineId: 'taught',
      content: {
        type: 'whiteboard-episode',
        program: { steps: texts.map((text, index) => step(`نشرح ${index}`, text)) },
      },
    };
    const [host, quiz, last] = live([SEVENTH, EIGHTH]);
    return judged({
      outlines: [
        ...OUTLINES,
        outline('taught', 'whiteboard-episode', {
          teachingRole: 'explanation',
          sourceContentUnitIds: units,
        }),
      ],
      scenes: after ? [host!, quiz!, taught, last!] : [host!, taught, quiz!, last!],
      evidence: from,
    }).filter(({ blocking: stops }) => stops);
  };

  it.each<[string, string[]]>([
    ['in one line with its solution under it', [`${QUESTION}\n${WORK}`]],
    ['with the book’s number', [`7) ${QUESTION}`, WORK]],
    [
      'its request and its givens on two lines',
      ['أوجد ميل المستقيم المار بالنقطتين', '(31, 33)، (32, 36)', WORK],
    ],
  ])('blocks when it sets a question of that quiz %s', (_name, texts) => {
    const found = written(texts);
    expect(found).toMatchObject([
      {
        code: 'QUIZ_ITEM_SHOWN_BEFORE',
        outlineId: 'taught',
        sceneId: 'scene-taught',
        objectiveRef: 'lo-1',
        // The board, never the quiz that is right.
        rewriteOutlineId: 'taught',
      },
    ]);
    expect(found[0]!.message).toBe(
      'episode taught sets item 7 of unit practice-1 before quiz q-1 asks it as new',
    );
  });

  it.each<[string, string[]]>([
    ['another exercise', ['أوجد ميل المستقيم المار بالنقطتين (21, 23)، (22, 26)', '3 = 3 / 1']],
    ['its numbers in another task', ['مثّل النقطتين (31, 33)، (32, 36) على المستوى']],
    ['its working alone', [WORK]],
    ['the idea of it', ['نحسب الميل من نقطتين']],
  ])('says nothing of a board with %s', (_name, texts) => {
    expect(written(texts)).toEqual([]);
  });

  it('says nothing of a board after the quiz', () => {
    expect(written([QUESTION, WORK], { after: true })).toEqual([]);
  });

  it('never takes an example or a check of the book for the exercise', () => {
    // The book prints the very same question as an example the episode explains.
    const from = {
      ...evidence,
      unitTexts: new Map([
        ...evidence.unitTexts,
        ['example-1', `مثال 1\n${QUESTION}\nالميل هنا يساوي 3.`],
      ]),
    };
    expect(written([QUESTION, WORK], { units: ['example-1'], from })).toEqual([]);
    // The same example in other words is still the example.
    const asked = 'ما ميل المستقيم المار بالنقطتين (31, 33)، (32, 36)؟';
    const reworded = {
      ...evidence,
      unitTexts: new Map([...evidence.unitTexts, ['example-1', `مثال 1\n${asked}\nالحل`]]),
    };
    expect(written([QUESTION, WORK], { units: ['example-1'], from: reworded })).toEqual([]);
    expect(written([QUESTION, WORK], { from })).toHaveLength(1);
    // A check is recalled after it was solved: it is no new exercise.
    const recalled = bindingOf({
      ...bound('ref-check', {
        priority: 4,
        use: 'recall',
        unitIds: ['check-1'],
        identity: { kind: 'item', unitId: 'check-1', label: '1A' },
        part: 1,
        skillUnitId: 'example-1',
      }),
    });
    const [host, , last] = live(null);
    const solved = {
      id: 'scene-taught',
      outlineId: 'taught',
      content: {
        type: 'whiteboard-episode',
        program: { steps: [step('نشرح', 'أوجد ميل المستقيم المار بالنقطتين (1, 2)، (3, 8)')] },
      },
    };
    expect(
      judged({
        plan: {
          mathPlannerAssessment: recordOf([recalled], { embeddedHolds: [HOLD] }),
          learningObjectives: [objective('lo-1')],
        } as never,
        scenes: [host!, solved, quizScene('q-1', [CHECKED]), last ?? later],
      }).filter(({ blocking: stops }) => stops),
    ).toEqual([]);
  });
});

// ── A printed check with an episode of its own ──────────────────────────────────────

describe('a printed check', () => {
  const OWN = { ...HOLD, unitId: 'check-1', taskId: 'check-1#1', own: true } as EmbeddedHold;
  const found = (
    hold: EmbeddedHold,
    record: Partial<EmbeddedHoldRecord & { unproved: true }>,
    figures: RetainedDuties['taskFigures'] = [],
  ) => {
    vi.mocked(embeddedHoldRecords).mockReturnValueOnce([
      {
        unitId: hold.unitId,
        taskId: hold.taskId,
        outlineId: 'host',
        status: 'stopped',
        ...record,
      } as EmbeddedHoldRecord,
    ]);
    const defects = judged({
      plan: {
        mathPlannerAssessment: recordOf([QUIZ], { embeddedHolds: [hold], taskFigures: figures }),
        learningObjectives: [objective('lo-1')],
      } as never,
    });
    const scenes = [{ id: 'scene-host', order: 1, title: 'تحقق' }];
    return defects.map((defect) => ({
      ...defect,
      text: plannerStatementsOf([defect], scenes as never, [])[0]!.text,
    }));
  };
  const INSIDE = 'المطبوع داخل المثال';

  it('says nothing new when its own episode stops for it and grades nothing', () => {
    expect(found(OWN, {})).toEqual([]);
    expect(found(OWN, { status: 'graded' })).toEqual([]);
    // One inside an example is still shown.
    expect(codes(found(HOLD, {}))).toEqual(['EMBEDDED_CHECK_UNGRADED']);
  });

  it.each([
    ['of its own', OWN, false],
    ['inside an example', HOLD, true],
  ] as const)('%s that nobody can prove is a warning of its own', (_name, hold, inside) => {
    const [warning, ...rest] = found(hold, { unproved: true });
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({
      code: 'PRINTED_CHECK_NOT_PROVED',
      outlineId: 'host',
      blocking: false,
    });
    expect(warning).not.toHaveProperty('rewriteOutlineId');
    expect(warning!.text.includes(INSIDE)).toBe(inside);
  });

  const PROBLEMS: EmbeddedHoldProblem[] = [
    'missing_pause',
    'revealed_early',
    'wrong_task',
    'wrong_host',
    'duplicate',
    'figure_not_shown',
    'solution_missing',
  ];
  it.each(PROBLEMS)('blocks with a problem, in words of its own: %s', (problem) => {
    // A problem comes before everything else that is said of it.
    const [own] = found(OWN, { status: 'not_held', problem, unproved: true });
    const [embedded] = found(HOLD, { status: 'not_held', problem });
    for (const defect of [own!, embedded!])
      expect(defect).toMatchObject({ code: 'EMBEDDED_CHECK_NOT_HELD', blocking: true, problem });
    expect(own!.text).not.toContain('المثال');
    expect(own!.message).not.toContain('inside');
    expect(embedded!.text).toContain('المثال');
  });

  describe('whose answer an earlier Scene gives', () => {
    const early = outline('early', 'whiteboard-episode', { teachingRole: 'explanation' });
    const second = outline('second', 'whiteboard-episode', { teachingRole: 'explanation' });
    const board = (id: string) => ({
      id: `scene-${id}`,
      outlineId: id,
      content: { type: 'whiteboard-episode' },
    });
    const [host, quiz, last] = live([SEVENTH, EIGHTH]);
    const outlines = [early, second, ...OUTLINES];
    /** The lesson with this reading of its one check. */
    const told = (
      turn: Partial<EmbeddedHoldRecord>,
      change: Partial<PlannerDeliveryInput> = {},
    ): PlannerDefect[] => {
      vi.mocked(embeddedHoldRecords).mockReturnValueOnce([
        {
          unitId: HOLD.unitId,
          taskId: HOLD.taskId,
          outlineId: 'host',
          status: 'not_held',
          problem: 'revealed_early',
          ...turn,
        },
      ]);
      return judged({
        outlines,
        scenes: [board('early'), board('second'), host!, quiz!, last!],
        ...change,
      });
    };
    const titled = ['early', 'second', 'host', 'q-1', 'later'].map((id, index) => ({
      id: `scene-${id}`,
      order: index + 1,
      title: `عنوان ${id}`,
    })) as never;
    const said = (defects: PlannerDefect[]) => plannerStatementsOf(defects, titled, [])[0]!.text;

    it('blocks, and sends the teacher and the new writing to that Scene', () => {
      const [defect, ...rest] = blockingOf(told({ revealedIn: 'early' }));
      expect(rest).toEqual([]);
      expect(defect).toMatchObject({
        code: 'EMBEDDED_CHECK_NOT_HELD',
        outlineId: 'host',
        rewriteOutlineId: 'early',
      });
      expect(defect!.message).toContain('scene early');
      expect(said([defect!])).toContain('«عنوان early»');
      expect(said([defect!])).toContain('«عنوان host»');
      // Told inside the episode of the turn: as before.
      const [inside] = blockingOf(told({}));
      expect(inside).toMatchObject({ outlineId: 'host', rewriteOutlineId: 'host' });
      expect(said([inside!])).toContain('تكشف حل');
      expect(said([inside!])).not.toContain('«عنوان early»');
    });

    it('promises no new writing of a Scene the plan does not hold, and a quiz as a quiz', () => {
      const [added] = blockingOf(told({ revealedIn: 'early' }, { outlines: OUTLINES }));
      expect(added).toMatchObject({ code: 'EMBEDDED_CHECK_NOT_HELD', blocking: true });
      expect(added).not.toHaveProperty('rewriteOutlineId');
      const scenes = [board('early'), board('second'), quiz!, host!, last!];
      const byQuiz = told({ revealedIn: 'q-1' }, { scenes }).find(
        ({ code }) => code === 'EMBEDDED_CHECK_NOT_HELD',
      )!;
      expect(byQuiz).toMatchObject({ rewriteOutlineId: 'q-1' });
      expect(said([byQuiz])).toContain('الاختبار 4: «عنوان q-1»');
    });

    it('keeps no sound board out for a fault that is in another Scene', () => {
      const NEW = { ...host!, title: 'new' };
      const played = [board('early'), board('second'), host!, quiz!, last!];
      const inPlace = (before: PlannerDefect[], after: PlannerDefect[], fresh = NEW as object) =>
        faultsInPlace(
          (scenes) => (scenes.includes(fresh as never) ? after : before),
          played as never,
          fresh as never,
        );
      const [silent, first, next] = [
        told({ problem: 'missing_pause' }),
        told({ revealedIn: 'early' }),
        told({ revealedIn: 'second' }),
      ];
      // The host written again: its own fault keeps it out, and one elsewhere does not.
      expect(inPlace(first, silent)).toHaveLength(1);
      expect(inPlace(silent, first)).toEqual([]);
      expect(addedDefects(silent, first)).toEqual([]);
      expect(codes(addedDefects(first, silent))).toEqual(['EMBEDDED_CHECK_NOT_HELD']);
      // The earlier Scene written again, with a second one behind it that tells it too.
      const early2 = { ...board('early'), title: 'new' };
      const sound = told({ status: 'stopped', problem: undefined });
      expect(inPlace(first, sound, early2)).toEqual([]);
      expect(addedDefects(first, sound).filter(({ blocking: stops }) => stops)).toEqual([]);
      expect(addedDefects(first, next)).toEqual([]);
      // One that tells it now, and did not, is a new fault.
      expect(codes(addedDefects(next, first))).toEqual(['EMBEDDED_CHECK_NOT_HELD']);
      expect(codes(addedDefects(sound, first))).toEqual(['EMBEDDED_CHECK_NOT_HELD']);
    });
  });

  it('is said once when its figure is not there, and never lost', () => {
    const figures = [{ id: 'src-4', sha256: 'ab12cd34'.repeat(8) }];
    const task = { unitId: 'check-1', figures, attempt: true };
    const pictured = { ...OWN, figures };
    const outlinesOf = (hold: EmbeddedHold, record: object) => codes(found(hold, record, [task]));
    expect(outlinesOf(pictured, { status: 'not_held', problem: 'figure_not_shown' })).toEqual([
      'EMBEDDED_CHECK_NOT_HELD',
    ]);
    // Nobody read the turn, or the turn does not know the figure: the figure is still judged.
    expect(outlinesOf(pictured, { unproved: true })).toEqual([
      'PRINTED_CHECK_NOT_PROVED',
      'TASK_FIGURE_NOT_SHOWN',
    ]);
    expect(outlinesOf(OWN, {})).toEqual(['TASK_FIGURE_NOT_SHOWN']);
  });
});

describe('what a person reads of it', () => {
  it('is one warning for one thing about one episode, whatever number of checks it is said of', () => {
    const shown = (code: PlannerDefect['code'], outlineId: string, unitId: string) =>
      ({ code, outlineId, unitIds: [unitId], message: unitId, blocking: false }) as PlannerDefect;
    const [first, second] = [
      shown('PRINTED_CHECK_NOT_PROVED', 'a', 'u1'),
      shown('PRINTED_CHECK_NOT_PROVED', 'a', 'u2'),
    ];
    const others = [
      shown('PRINTED_CHECK_NOT_PROVED', 'b', 'u1'),
      shown('EMBEDDED_CHECK_UNGRADED', 'a', 'u1'),
    ];
    expect(
      plannerWarningGroupsOf([
        first!,
        others[0]!,
        { ...others[0]!, blocking: true },
        second!,
        others[1]!,
      ]),
    ).toEqual([[first, second], [others[0]], [others[1]]]);
  });

  it('counts the questions of an attempt in one sentence, and offers no automatic writing', () => {
    const defect = (code: PlannerDefect['code']): PlannerDefect => ({
      code,
      outlineId: 'x-attempt',
      sceneId: 'scene-x',
      rewriteOutlineId: 'x-attempt',
      message: '',
      blocking: true,
    });
    const statements = plannerStatementsOf(
      [
        defect('ATTEMPT_QUESTION_MISSING'),
        defect('ATTEMPT_QUESTION_MISSING'),
        defect('ATTEMPT_OTHER_ITEM'),
      ],
      [{ id: 'scene-x', order: 4, title: 'جرّب بنفسك' }] as never,
      [],
    );
    expect(statements).toMatchObject([{ sceneId: 'scene-x', blocking: true, rewritable: false }]);
    expect(statements[0]!.text).toBe(
      'الاختبار 1: «جرّب بنفسك» ينقصه 2 من أسئلة التمارين التي تُحل بعده. الاختبار 1: «جرّب بنفسك» فيه 1 من الأسئلة عن تمارين غير التي تُحل بعده.',
    );
  });

  const statementsOf = (questions: readonly unknown[], printed?: () => string) => {
    const scenes = live(questions);
    const titled = scenes.map((scene, order) => ({ id: scene.id, order, title: scene.outlineId }));
    return plannerStatementsOf(
      judged({ scenes }).filter(({ blocking: stops }) => stops),
      titled as never,
      [objective('lo-1')] as never,
      printed,
    );
  };
  const wrongKey = slope('(41, 43)، (42, 46)', '4', '3', '5');

  it('is one statement for a quiz, and one for the episode that waits for it', () => {
    const [quiz, gate, ...rest] = statementsOf([SEVENTH, wrongKey, SIXTH]);
    expect(rest).toEqual([]);
    expect(quiz).toMatchObject({ sceneId: 'scene-q-1', unitId: 'practice-1', rewritable: true });
    expect(quiz!.text).toBe(
      'الاختبار 2: «q-1» يصحّح بإجابة غير الإجابة المعتمدة في الأسئلة: 1. الاختبار 2: «q-1» فيه 1 من الأسئلة ليست من الأسئلة المحددة له.',
    );
    expect(gate).toMatchObject({ sceneId: 'scene-later', rewritable: false });
  });

  it('gives the book’s words only where the caller may show them', () => {
    expect(statementsOf([SEVENTH], () => 'س8')[0]).toMatchObject({ items: ['س8'] });
    expect(statementsOf([SEVENTH])[0]).toMatchObject({ items: [] });
  });

  it('asks for no new writing where only the order is wrong', () => {
    expect(statementsOf([EIGHTH, SEVENTH])[0]).toMatchObject({ rewritable: false });
  });
});

describe('what a change of one Scene adds', () => {
  const before = judged({ scenes: live([SEVENTH]) });

  it('is every defect that was not there, an item of the same quiz included', () => {
    expect(addedDefects(before, judged({ scenes: live([EIGHTH]) }))).toMatchObject([
      { code: 'QUIZ_ITEM_MISSING', outlineId: 'q-1' },
    ]);
    expect(codes(addedDefects(before, judged({ scenes: live([SEVENTH], false) })))).toContain(
      'EMBEDDED_CHECK_NOT_HELD',
    );
    const one = judged({ scenes: live([SEVENTH, SIXTH]) });
    const two = judged({ scenes: live([SEVENTH, SIXTH, FRANCE]) });
    expect(codes(addedDefects(one, two))).toEqual(['QUIZ_QUESTION_FOREIGN']);
  });

  it('is nothing when the lesson stayed as it was or got better', () => {
    expect(addedDefects(before, before)).toEqual([]);
    expect(addedDefects(before, judged())).toEqual([]);
  });
});
