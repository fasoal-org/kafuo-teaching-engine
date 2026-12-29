/**
 * Experiment C5.5 (owner, 1 Dec 2026): the planner no longer writes `teachingStage`; on a
 * g5.v13 book-part run the code assigns it (`assignTeachingStages`), rules 1–5, with the C5.3
 * shape of lesson 214: an opener, Part 1's slides, a check quiz, Part 2's slides, the
 * exercises and the summary, the final quiz.
 */
import { describe, expect, it } from 'vitest';

import {
  buildBookPartMap,
  findBookOrderDiagnostics,
  placeOutlinesByBookPart,
  taughtAloneUnits,
  type BookPartMap,
} from '@/lib/server/teaching-package/book-part-placement';
import { assignTeachingStages } from '@/lib/server/teaching-package/plan-stage-assignment';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

// g5.v13 MATH: the opener, an objective block, its check, a second block, its check.
const FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_opener', instructions: 'opener' },
  { stage: 'outcome_visual_explanations', instructions: 'O1' },
  { stage: 'outcome_check_understanding', instructions: 'Q1' },
  { stage: 'outcome_visual_explanations', instructions: 'O2' },
  { stage: 'outcome_check_understanding', instructions: 'Q2' },
] as TeachingFlowEntry[];

const unit = (
  contentUnitId: string,
  element: string,
  partIndex: number,
  extra: Partial<KafuoBookStructure['units'][number]> = {},
): KafuoBookStructure['units'][number] => ({
  contentUnitId,
  kind: null,
  element,
  required: element !== 'exercise',
  partIndex,
  ...extra,
});

// Lesson 214's shape: two parts, each one objective's block, a check at the end of each;
// the exercises in the last part.
const BOOK: KafuoBookStructure = {
  templateVersionId: '3',
  rules: [],
  units: [
    unit('kc-1', 'key_concept', 1),
    unit('ex-1', 'worked_example', 1),
    unit('check-1', 'try_it', 1, { pairedExampleUnitId: 'ex-1' }),
    unit('kc-2', 'key_concept', 2),
    unit('ex-2', 'worked_example', 2),
    unit('check-2', 'try_it', 2, { pairedExampleUnitId: 'ex-2' }),
    unit('ex-a', 'exercise', 2),
    unit('ex-b', 'exercise', 2),
  ],
};

const OBJECTIVES: LearningObjectiveRef[] = [
  {
    objectiveRef: 'o1',
    snapshot: { statement: 'هدف أول' },
    contentUnitIds: ['kc-1', 'ex-1', 'check-1'],
  },
  {
    objectiveRef: 'o2',
    snapshot: { statement: 'هدف ثانٍ' },
    contentUnitIds: ['kc-2', 'ex-2', 'check-2', 'ex-a', 'ex-b'],
  },
];

function map(): BookPartMap {
  const built = buildBookPartMap(BOOK, OBJECTIVES, FLOW);
  if (!built) throw new Error('expected a book part map');
  return built;
}

/** A plan as the g5.v13 planner sends it: no id, order or stage (the code fills them). */
function plan(outlines: Array<Partial<SceneOutline>>): SceneOutline[] {
  return outlines.map(
    (outline, index): SceneOutline =>
      ({
        id: `scene_${index + 1}`,
        type: 'slide',
        slideType: 'content',
        contentRole: 'explanation',
        title: `شريحة ${index + 1}`,
        description: '',
        keyPoints: [],
        order: index + 1,
        ...outline,
      }) as SceneOutline,
  );
}

/** The flow position of every outline, in plan order. */
const positions = (outlines: readonly SceneOutline[]) =>
  outlines.map((outline) => outline.teachingStage?.flowIndex);

const OPENING = { slideType: 'cover', contentRole: 'orientation' } as const;
const teach = (...sourceContentUnitIds: string[]) => ({ sourceContentUnitIds });
/** The one-slide check of g5.v13 MATH: a worked_example slide that cites its try_it unit. */
const checkSlide = (...sourceContentUnitIds: string[]) => ({
  contentRole: 'worked_example',
  sourceContentUnitIds,
});
const quiz = (...sourceContentUnitIds: string[]) => ({ type: 'quiz', sourceContentUnitIds });
const exerciseSlide = (...sourceContentUnitIds: string[]) => ({
  contentRole: 'worked_example',
  sourceContentUnitIds,
});
const SUMMARY = { contentRole: 'summary' } as const;

describe('the C5.3 shape (lesson 214)', () => {
  const SHAPE = plan([
    OPENING,
    teach('kc-1'),
    teach('ex-1'),
    checkSlide('check-1'),
    quiz('kc-1', 'ex-1', 'check-1'),
    teach('kc-2'),
    teach('ex-2'),
    checkSlide('check-2'),
    exerciseSlide('ex-a', 'ex-b'),
    SUMMARY,
    quiz('kc-2', 'ex-2', 'check-2'),
  ]);

  it('assigns: opener → 0; Part 1 → block 1; check quiz → 2; Part 2 → block 3; exercises and summary → block 3; final quiz → 4', () => {
    const assigned = assignTeachingStages(SHAPE, map(), FLOW);
    expect(positions(assigned.outlines)).toEqual([0, 1, 1, 1, 2, 3, 3, 3, 3, 3, 4]);
    expect(assigned.outlines.map((outline) => outline.teachingStage?.key)).toEqual([
      'lesson_opener',
      'outcome_visual_explanations',
      'outcome_visual_explanations',
      'outcome_visual_explanations',
      'outcome_check_understanding',
      'outcome_visual_explanations',
      'outcome_visual_explanations',
      'outcome_visual_explanations',
      'outcome_visual_explanations',
      'outcome_visual_explanations',
      'outcome_check_understanding',
    ]);
    // Nothing needed rule 5.
    expect(assigned.followedPrevious).toBe(0);
  });

  it('passes the order gate, and the placement (the safety net) has nothing to change', () => {
    const book = map();
    const { outlines } = assignTeachingStages(SHAPE, book, FLOW);
    const alone = taughtAloneUnits(outlines, book);
    expect(findBookOrderDiagnostics(outlines, book, FLOW, alone)).toEqual([]);
    expect(placeOutlinesByBookPart(outlines, book, FLOW, alone)).toBeNull();
  });

  it('replaces whatever stage the plan carried, and never mutates its input', () => {
    const stamped = SHAPE.map((outline) => ({
      ...outline,
      teachingStage: { key: 'lesson_opener', flowIndex: 0 },
    }));
    const { outlines } = assignTeachingStages(stamped, map(), FLOW);
    expect(positions(outlines)).toEqual([0, 1, 1, 1, 2, 3, 3, 3, 3, 3, 4]);
    expect(positions(SHAPE)).toEqual(SHAPE.map(() => undefined));
    expect(positions(stamped)).toEqual(stamped.map(() => 0));
  });
});

describe('rule 1: the opening slide', () => {
  it('is the first outline with the orientation role, wherever it sits', () => {
    const { outlines } = assignTeachingStages(
      plan([teach('kc-1'), { ...OPENING, sourceContentUnitIds: ['kc-1'] }]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([1, 0]);
  });

  it('else the first cover slide', () => {
    const { outlines } = assignTeachingStages(
      plan([{ slideType: 'cover' }, teach('kc-1')]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1]);
  });
});

describe('rule 2: a check quiz', () => {
  it('goes to the check position after the block of its cited checks', () => {
    const { outlines } = assignTeachingStages(
      plan([OPENING, teach('kc-1'), quiz('check-1'), teach('kc-2'), quiz('check-2')]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1, 2, 3, 4]);
  });

  it('citing checks of two blocks goes after the last one', () => {
    const { outlines } = assignTeachingStages(
      plan([OPENING, teach('kc-1'), quiz('check-1', 'check-2')]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1, 4]);
  });

  // C5.16 (code review HIGH-1, owner 2 Dec 2026): a quiz never lands in a slide-only block.
  it('citing no check takes the check position after the block of its cited units', () => {
    const assigned = assignTeachingStages(
      plan([OPENING, teach('kc-1'), quiz('kc-1'), teach('kc-2')]),
      map(),
      FLOW,
    );
    expect(positions(assigned.outlines)).toEqual([0, 1, 2, 3]);
    expect(assigned.followedPrevious).toBe(0);
  });

  it('citing only worked examples (the C4 plan shape) goes to its block’s check position', () => {
    const assigned = assignTeachingStages(
      plan([
        OPENING,
        teach('kc-1'),
        teach('ex-1'),
        quiz('kc-1', 'ex-1'),
        teach('kc-2'),
        teach('ex-2'),
        quiz('ex-2'),
      ]),
      map(),
      FLOW,
    );
    expect(positions(assigned.outlines)).toEqual([0, 1, 1, 2, 3, 3, 4]);
    expect(assigned.followedPrevious).toBe(0);
  });

  it('citing no mapped unit takes the check position after the block of the outline before it', () => {
    const assigned = assignTeachingStages(
      plan([OPENING, teach('kc-1'), quiz(), teach('kc-2'), quiz()]),
      map(),
      FLOW,
    );
    expect(positions(assigned.outlines)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('rule 3: the block tail', () => {
  it('the «تمارين» transition, the exercise slides, the summary and the end slide take the last block', () => {
    const { outlines } = assignTeachingStages(
      plan([
        OPENING,
        teach('kc-1'),
        { slideType: 'transition', contentRole: undefined, title: 'تمارين: حل المسائل' },
        exerciseSlide('ex-a', 'ex-b'),
        SUMMARY,
        { slideType: 'end', contentRole: undefined },
        quiz('check-2'),
      ]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1, 3, 3, 3, 3, 4]);
  });

  it('a summary that also cites a unit is a tail slide, as the placement judges it', () => {
    const { outlines } = assignTeachingStages(
      plan([OPENING, teach('kc-1'), { ...SUMMARY, sourceContentUnitIds: ['kc-1'] }]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1, 3]);
  });
});

describe('rule 4: a teaching slide', () => {
  it('takes the block of its cited unit', () => {
    const { outlines } = assignTeachingStages(
      plan([OPENING, teach('kc-1', 'ex-1'), teach('kc-2', 'ex-2')]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1, 3]);
  });

  it('is placed by its last check when it cites one', () => {
    const { outlines } = assignTeachingStages(
      plan([OPENING, teach('kc-2', 'ex-2'), checkSlide('ex-1', 'check-1')]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 3, 1]);
  });

  it('a back-reference (C5.4) does not place it', () => {
    // kc-1 is taught alone in its own block, so a Part 2 slide that cites it again stays in
    // Part 2's block.
    const { outlines } = assignTeachingStages(
      plan([OPENING, teach('kc-1'), teach('kc-2', 'kc-1')]),
      map(),
      FLOW,
    );
    expect(positions(outlines)).toEqual([0, 1, 3]);
  });

  it('a slide citing two blocks, neither taught alone, takes its earliest own unit', () => {
    const { outlines } = assignTeachingStages(plan([OPENING, teach('kc-2', 'kc-1')]), map(), FLOW);
    expect(positions(outlines)).toEqual([0, 1]);
  });
});

describe('rule 5: anything else', () => {
  it('a slide citing no mapped unit takes the stage of the outline before it', () => {
    const assigned = assignTeachingStages(
      plan([OPENING, teach('kc-1'), teach('not-in-the-map'), teach('kc-2')]),
      map(),
      FLOW,
    );
    expect(positions(assigned.outlines)).toEqual([0, 1, 1, 3]);
    expect(assigned.followedPrevious).toBe(1);
  });

  it('a transition slide takes the stage of the outline before it', () => {
    const assigned = assignTeachingStages(
      plan([
        OPENING,
        teach('kc-1'),
        { slideType: 'transition', contentRole: undefined },
        teach('kc-2'),
      ]),
      map(),
      FLOW,
    );
    expect(positions(assigned.outlines)).toEqual([0, 1, 1, 3]);
    expect(assigned.followedPrevious).toBe(1);
  });

  it('the first outline, when there is no opening slide, takes flow position 0', () => {
    const assigned = assignTeachingStages(
      plan([{ slideType: 'contents', contentRole: undefined }, teach('kc-1')]),
      map(),
      FLOW,
    );
    expect(positions(assigned.outlines)).toEqual([0, 1]);
    expect(assigned.followedPrevious).toBe(1);
  });
});

it('keeps a whiteboard opener at position zero even if its hook cites a mapped concept', () => {
  const opener = {
    id: 'open',
    type: 'whiteboard-episode',
    teachingRole: 'orientation',
    sourceContentUnitIds: ['kc-1'],
  } as SceneOutline;
  expect(assignTeachingStages([opener], map(), FLOW).outlines[0]?.teachingStage).toEqual({
    flowIndex: 0,
    key: 'lesson_opener',
    // The part of the book the hook cites. It moves the opener nowhere.
    bookSection: { order: 1 },
  });
});

it('groups a return to the opening with its neighbours and gives a check quiz no section', () => {
  const { outlines } = assignTeachingStages(
    plan([
      { teachingRole: 'orientation', sourceContentUnitIds: ['kc-1'] },
      { sourceContentUnitIds: ['kc-2'] },
      { sourceContentUnitIds: ['kc-1', 'ex-2'] },
      { sourceContentUnitIds: ['ex-2'] },
      { type: 'quiz', sourceContentUnitIds: ['kc-1'] },
      { sourceContentUnitIds: ['kc-1', 'kc-2'] },
    ]),
    map(),
    FLOW,
  );
  const sections = outlines.map((o) => o.teachingStage?.bookSection?.order);
  expect(sections).toEqual([1, 2, 2, 2, undefined, undefined]);
});
