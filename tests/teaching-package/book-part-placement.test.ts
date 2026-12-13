/**
 * g5.v12 book-part placement (plan `docs/frds/book-section-order-fix-plan-2026-11-25.md`,
 * owner 25 Nov 2026). Shaped after the production lesson «4-1 القوة والحركة»: more book
 * parts than objectives, and a planner that put a later part's slides into an earlier
 * objective's block (Newton's second law taught inside the first-law block).
 */
import { describe, expect, it } from 'vitest';

import {
  bookPartMapRefusal,
  bookPartsRequirement,
  buildBookPartMap,
  findBookOrderDiagnostics,
  placeCandidate,
  placeOutlinesByBookPart,
  placeWithGuard,
  SLIDE_OUT_OF_BOOK_ORDER,
  taughtAloneUnits,
  type BookPartMap,
} from '@/lib/server/teaching-package/book-part-placement';
import { withTypedPracticeUnits } from '@/lib/server/teaching-package/book-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

// g5.v11/v12 shape: no learning map; per objective, its slides then its quiz.
const FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_opener', instructions: 'cover' },
  { stage: 'outcome_visual_explanations', instructions: 'O1' },
  { stage: 'outcome_check_understanding', instructions: 'Q1' },
  { stage: 'outcome_visual_explanations', instructions: 'O2' },
  { stage: 'outcome_check_understanding', instructions: 'Q2' },
  { stage: 'outcome_visual_explanations', instructions: 'O3' },
  { stage: 'outcome_check_understanding', instructions: 'Q3' },
] as TeachingFlowEntry[];

const unit = (
  contentUnitId: string,
  element: string,
  partIndex?: number,
  extra: Partial<KafuoBookStructure['units'][number]> = {},
): KafuoBookStructure['units'][number] => ({
  contentUnitId,
  kind: null,
  element,
  required: element !== 'exercise' && element !== 'objective_source',
  ...(partIndex !== undefined ? { partIndex } : {}),
  ...extra,
});

// Book order: goals box, part 1 (force), part 2 (combining forces), part 3 (second law with
// its example and check), part 4 (first law), part 5 (inertia), then the lesson review.
const BOOK: KafuoBookStructure = {
  templateVersionId: '4',
  rules: [],
  units: [
    unit('goals', 'objective_source'),
    unit('p1-kc', 'key_concept', 1),
    unit('p1-note', 'supporting', 1),
    unit('p2-kc', 'key_concept', 2),
    unit('p3-kc', 'key_concept', 3),
    unit('p3-ex', 'worked_example', 3),
    unit('p3-check', 'try_it', 3, { pairedExampleUnitId: 'p3-ex' }),
    unit('p4-kc', 'key_concept', 4),
    unit('p5-kc', 'key_concept', 5),
    unit('rev-1', 'exercise', 5),
    unit('rev-2', 'exercise', 5),
  ],
};

// Objective 1 owns part 1; objective 2 owns parts 2–3; objective 3 owns parts 4–5 (and,
// as the backend sends it, the exercise units of its last part).
const OBJECTIVES: LearningObjectiveRef[] = [
  {
    objectiveRef: 'o1',
    snapshot: { statement: 'تعريف القوة' },
    contentUnitIds: ['p1-kc', 'p1-note'],
  },
  {
    objectiveRef: 'o2',
    snapshot: { statement: 'قانون نيوتن الثاني' },
    contentUnitIds: ['p2-kc', 'p3-kc', 'p3-ex', 'p3-check'],
  },
  {
    objectiveRef: 'o3',
    snapshot: { statement: 'قانون نيوتن الأول' },
    contentUnitIds: ['p4-kc', 'p5-kc', 'rev-1', 'rev-2'],
  },
];

const stage = (flowIndex: number) => ({ key: FLOW[flowIndex]!.stage, flowIndex });

const slide = (
  id: string,
  flowIndex: number,
  units: string[],
  extra: Partial<SceneOutline> = {},
): SceneOutline => ({
  id,
  type: 'slide',
  title: id,
  description: '',
  keyPoints: [],
  order: 0,
  slideType: 'content' as SceneOutline['slideType'],
  contentRole: 'explanation',
  teachingStage: stage(flowIndex),
  sourceContentUnitIds: units,
  ...extra,
});

const quiz = (id: string, flowIndex: number): SceneOutline => ({
  id,
  type: 'quiz',
  title: id,
  description: '',
  keyPoints: [],
  order: 0,
  teachingStage: stage(flowIndex),
});

const transition = (id: string, flowIndex: number, units: string[] = []) =>
  slide(id, flowIndex, units, { slideType: 'transition' as SceneOutline['slideType'] });

function map(): BookPartMap {
  const built = buildBookPartMap(BOOK, OBJECTIVES, FLOW);
  if (!built) throw new Error('expected a book part map');
  return built;
}

const ids = (outlines: readonly SceneOutline[]) => outlines.map((outline) => outline.id);
const stages = (outlines: readonly SceneOutline[]) =>
  Object.fromEntries(outlines.map((outline) => [outline.id, outline.teachingStage?.flowIndex]));

it('places native episodes in the same book order as equivalent teaching slides', () => {
  const slides = [
    slide('opener', 0, ['p1-kc'], { slideType: 'cover', contentRole: 'orientation' }),
    slide('part-3', 1, ['p3-kc']),
    slide('part-1', 3, ['p1-kc']),
    quiz('objective-1', 2),
    slide('part-2', 3, ['p2-kc']),
    quiz('objective-2', 4),
    slide('part-4', 5, ['p4-kc']),
    quiz('objective-3', 6),
  ];
  const episodes: SceneOutline[] = slides.map((row) => {
    if (row.type !== 'slide') return row;
    const { slideType: _slideType, contentRole, ...outline } = row;
    return {
      ...outline,
      type: 'whiteboard-episode',
      teachingRole: contentRole,
      narrationBeats: ['Explain this book element.'],
      boardNeeds: [],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    };
  });
  const bookMap = map();
  const legacy = placeOutlinesByBookPart(slides, bookMap, FLOW);
  const native = placeOutlinesByBookPart(episodes, bookMap, FLOW);
  if (!legacy || !native) throw new Error('expected a placeable book plan in both modes');
  expect(ids(native.outlines)).toEqual(ids(legacy.outlines));
  expect(stages(native.outlines)).toEqual(stages(legacy.outlines));
  expect(native.outlines.find((outline) => outline.id === 'part-3')).toMatchObject({
    type: 'whiteboard-episode',
    teachingRole: 'explanation',
    teachingStage: stage(3),
  });
});

describe('buildBookPartMap', () => {
  it('maps every part, in book order, to the objective block that owns it', () => {
    const built = map();
    expect(built.blocks).toEqual([1, 3, 5]);
    expect(built.parts.map((part) => [part.partIndex, part.flowIndex, part.objectiveRef])).toEqual([
      [1, 1, 'o1'],
      [2, 3, 'o2'],
      [3, 3, 'o2'],
      [4, 5, 'o3'],
      [5, 5, 'o3'],
    ]);
    // Exercises and the goals box are placed by rule, never listed as a part's units.
    expect(built.parts.flatMap((part) => part.unitIds)).not.toContain('rev-1');
    expect(built.parts.flatMap((part) => part.unitIds)).not.toContain('goals');
    expect([...built.exerciseUnitIds]).toEqual(['rev-1', 'rev-2']);
  });

  it('is null when the request cannot carry the parts', () => {
    expect(buildBookPartMap(undefined, OBJECTIVES, FLOW)).toBeNull();
    // An objective without its unit list (a pre-g5.v7 wire).
    const noUnits = OBJECTIVES.map(({ contentUnitIds: _units, ...rest }) => rest);
    expect(buildBookPartMap(BOOK, noUnits, FLOW)).toBeNull();
    // As many objective blocks as objectives, or nothing.
    expect(buildBookPartMap(BOOK, OBJECTIVES.slice(0, 2), FLOW)).toBeNull();
    // A part split between two objectives.
    const split = [
      { ...OBJECTIVES[0]!, contentUnitIds: ['p1-kc'] },
      { ...OBJECTIVES[1]!, contentUnitIds: ['p1-note', 'p2-kc', 'p3-kc', 'p3-ex', 'p3-check'] },
      OBJECTIVES[2]!,
    ];
    expect(buildBookPartMap(BOOK, split, FLOW)).toBeNull();
  });

  it('M4 (wave 1 review): each of those is a refusal, with its reason; nothing to lay is not', () => {
    const noUnits = OBJECTIVES.map(({ contentUnitIds: _units, ...rest }) => rest);
    expect(bookPartMapRefusal(BOOK, noUnits, FLOW)).toMatch(/carries no contentUnitIds/);
    expect(bookPartMapRefusal(BOOK, OBJECTIVES.slice(0, 2), FLOW)).toMatch(/objective block/);
    const split = [
      { ...OBJECTIVES[0]!, contentUnitIds: ['p1-kc'] },
      { ...OBJECTIVES[1]!, contentUnitIds: ['p1-note', 'p2-kc', 'p3-kc', 'p3-ex', 'p3-check'] },
      OBJECTIVES[2]!,
    ];
    expect(bookPartMapRefusal(BOOK, split, FLOW)).toMatch(/part 1 is split/);
    expect(bookPartMapRefusal(BOOK, OBJECTIVES, FLOW)).toBeNull();
    expect(bookPartMapRefusal(undefined, noUnits, FLOW)).toBeNull();
    // N3 (re-review): a book with no part content is never refused, whatever the objectives.
    const noParts: KafuoBookStructure = {
      ...BOOK,
      units: BOOK.units.map(({ partIndex: _part, ...rest }) => rest),
    };
    expect(bookPartMapRefusal(noParts, noUnits, FLOW)).toBeNull();
    expect(bookPartMapRefusal(noParts, OBJECTIVES.slice(0, 2), FLOW)).toBeNull();
  });
});

describe('bookPartsRequirement', () => {
  it('lists the parts in book order with the block each must carry', () => {
    const text = bookPartsRequirement(map(), FLOW);
    expect(text).toContain('LESSON PARTS IN BOOK ORDER');
    const lines = text.split('\n').filter((line) => line.startsWith('- Part '));
    expect(lines).toEqual([
      '- Part 1 → teachingStage { "key": "outcome_visual_explanations", "flowIndex": 1 } (objective [o1]): units p1-kc, p1-note',
      '- Part 2 → teachingStage { "key": "outcome_visual_explanations", "flowIndex": 3 } (objective [o2]): units p2-kc',
      '- Part 3 → teachingStage { "key": "outcome_visual_explanations", "flowIndex": 3 } (objective [o2]): units p3-kc, p3-ex, p3-check',
      '- Part 4 → teachingStage { "key": "outcome_visual_explanations", "flowIndex": 5 } (objective [o3]): units p4-kc',
      '- Part 5 → teachingStage { "key": "outcome_visual_explanations", "flowIndex": 5 } (objective [o3]): units p5-kc',
    ]);
  });

  it('H1 (wave 1 review): lists only the units the planner can read, and no part left empty', () => {
    const withText = new Set(['p1-kc', 'p3-kc', 'p3-check', 'p4-kc', 'p5-kc']);
    const lines = bookPartsRequirement(map(), FLOW, withText)
      .split('\n')
      .filter((line) => line.startsWith('- Part '));
    expect(lines.map((line) => line.replace(/ → .*: /, ': '))).toEqual([
      '- Part 1: units p1-kc',
      '- Part 3: units p3-kc, p3-check',
      '- Part 4: units p4-kc',
      '- Part 5: units p5-kc',
    ]);
    // Without the set, every listed unit, as before.
    expect(bookPartsRequirement(map(), FLOW, null)).toBe(bookPartsRequirement(map(), FLOW));
  });
});

describe('placeOutlinesByBookPart', () => {
  it('puts each slide in book order, in the block that owns its part (lesson 4-1 shape)', () => {
    // The planner put the second law (part 3) inside the first-law block and the first
    // law (part 4) before it; the second-law block holds only part 2.
    const planned = [
      slide('cover', 0, [], { slideType: 'cover' as SceneOutline['slideType'] }),
      transition('t1', 1),
      slide('force', 1, ['p1-kc', 'p1-note']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      transition('t4', 5),
      slide('first-law', 5, ['p4-kc']),
      slide('inertia', 5, ['p5-kc']),
      transition('t3', 5),
      slide('second-law', 5, ['p3-kc']),
      slide('example', 5, ['p3-ex'], { contentRole: 'worked_example' }),
      slide('try-it', 5, ['p3-check', 'p3-ex'], { contentRole: 'check_understanding' }),
      slide('solution', 5, ['p3-check'], { contentRole: 'worked_example' }),
      transition('exercises', 5),
      slide('ex-1', 5, ['rev-1', 'rev-2'], { contentRole: 'worked_example' }),
      slide('closing', 5, ['p4-kc', 'p5-kc'], { contentRole: 'summary' }),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW);
    expect(result).not.toBeNull();
    expect(ids(result!.outlines)).toEqual([
      'cover',
      't1',
      'force',
      'q1',
      'combining',
      't3',
      'second-law',
      'example',
      'try-it',
      'solution',
      'q2',
      't4',
      'first-law',
      'inertia',
      'exercises',
      'ex-1',
      'closing',
      'q3',
    ]);
    // The second-law part moved into the block of the objective that owns it.
    expect(stages(result!.outlines)).toMatchObject({
      t3: 3,
      'second-law': 3,
      example: 3,
      'try-it': 3,
      solution: 3,
      'first-law': 5,
      exercises: 5,
      closing: 5,
    });
    expect(result!.restaged).toBe(5);
    expect(result!.outlines.map((outline) => outline.order)).toEqual(
      planned.map((_, index) => index + 1),
    );
    expect(result!.mixedOutlineIds).toEqual([]);
  });

  it('never puts a solution before its try-it slide, even when the try-it cites the example', () => {
    const planned = [
      transition('t1', 1),
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc']),
      slide('example', 3, ['p3-ex'], { contentRole: 'worked_example' }),
      slide('try-it', 3, ['p3-ex', 'p3-check'], { contentRole: 'check_understanding' }),
      slide('solution', 3, ['p3-check'], { contentRole: 'worked_example' }),
      quiz('q2', 4),
      slide('first-law', 5, ['p4-kc']),
      quiz('q3', 6),
    ];
    // Already in book order and in the right blocks: nothing to change.
    expect(placeOutlinesByBookPart(planned, map(), FLOW)).toBeNull();
  });

  it('keeps an attempt quiz right after the slide it follows', () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('try-it', 3, ['p3-check'], { contentRole: 'check_understanding' }),
      quiz('attempt', 3),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      slide('first-law', 5, ['p4-kc']),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW);
    expect(ids(result!.outlines)).toEqual([
      'force',
      'q1',
      'combining',
      'try-it',
      'attempt',
      'q2',
      'first-law',
      'q3',
    ]);
  });

  it('places a slide teaching parts of two blocks by its first part and reports it', () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      slide('mixed', 5, ['p4-kc', 'p3-kc']),
      slide('inertia', 5, ['p5-kc']),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW);
    expect(stages(result!.outlines).mixed).toBe(3);
    expect(result!.mixedOutlineIds).toEqual(['mixed']);
  });

  it('leaves the plan as it is when a block would be left without any slide', () => {
    // Every slide of the second-law block teaches the first objective's part.
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('note', 3, ['p1-note']),
      quiz('q2', 4),
      slide('first-law', 5, ['p4-kc']),
      quiz('q3', 6),
    ];
    expect(placeOutlinesByBookPart(planned, map(), FLOW)).toBeNull();
  });

  it('never changes its input', () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('first-law', 3, ['p4-kc']),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      quiz('q3', 6),
    ];
    const copy = structuredClone(planned);
    const result = placeOutlinesByBookPart(planned, map(), FLOW);
    expect(planned).toEqual(copy);
    expect(ids(result!.outlines)).toEqual([
      'force',
      'q1',
      'combining',
      'q2',
      'first-law',
      'inertia',
      'q3',
    ]);
  });
});

// Review 1 (25 Nov 2026) findings, each pinned.
describe('placeOutlinesByBookPart after review 1', () => {
  it('HIGH 1: a check quiz is grounded again on what its block now teaches', () => {
    const planned = [
      slide('force', 1, ['p1-kc'], { keyPoints: ['force'] }),
      slide('second-law', 1, ['p3-kc'], { keyPoints: ['second law'] }),
      {
        ...quiz('q1', 2),
        sourceContentUnitIds: ['p1-kc', 'p3-kc'],
        keyPoints: ['force', 'second law'],
      },
      slide('combining', 3, ['p2-kc'], { keyPoints: ['combining'] }),
      { ...quiz('q2', 4), sourceContentUnitIds: ['p2-kc'], keyPoints: ['combining'] },
      slide('first-law', 5, ['p4-kc'], { keyPoints: ['first law'] }),
      { ...quiz('q3', 6), sourceContentUnitIds: ['p4-kc'], keyPoints: ['first law'] },
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    const byId = Object.fromEntries(result.outlines.map((outline) => [outline.id, outline]));
    expect(byId['q1']!.sourceContentUnitIds).toEqual(['p1-kc']);
    expect(byId['q1']!.keyPoints).toEqual(['force']);
    expect(byId['q2']!.sourceContentUnitIds).toEqual(['p2-kc', 'p3-kc']);
    expect(byId['q2']!.keyPoints).toEqual(['combining', 'second law']);
    // A block whose taught parts did not change keeps its quiz as planned.
    expect(byId['q3']!.sourceContentUnitIds).toEqual(['p4-kc']);
    expect(result.regroundedQuizIds.sort()).toEqual(['q1', 'q2']);
  });

  it('MEDIUM 2: the transition before the closing slide stays with it', () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      slide('first-law', 5, ['p4-kc']),
      transition('to-summary', 5),
      slide('closing', 5, ['p1-kc', 'p4-kc'], { contentRole: 'summary' }),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    expect(ids(result.outlines)).toEqual([
      'force',
      'q1',
      'combining',
      'q2',
      'first-law',
      'inertia',
      'to-summary',
      'closing',
      'q3',
    ]);
    expect(stages(result.outlines)['to-summary']).toBe(5);
  });

  it('MEDIUM 4: a solution of two checks comes after the try-it of its last check', () => {
    const book: KafuoBookStructure = {
      ...BOOK,
      units: [
        ...BOOK.units.slice(0, 7),
        unit('p3-check2', 'try_it', 3, { pairedExampleUnitId: 'p3-ex' }),
        ...BOOK.units.slice(7),
      ],
    };
    const objectives = OBJECTIVES.map((objective) =>
      objective.objectiveRef === 'o2'
        ? { ...objective, contentUnitIds: [...objective.contentUnitIds!, 'p3-check2'] }
        : objective,
    );
    const twoChecks = buildBookPartMap(book, objectives, FLOW)!;
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('solution', 3, ['p3-check', 'p3-check2'], { contentRole: 'worked_example' }),
      slide('try-1', 3, ['p3-check'], { contentRole: 'check_understanding' }),
      slide('try-2', 3, ['p3-check2'], { contentRole: 'check_understanding' }),
      quiz('q2', 4),
      slide('first-law', 5, ['p4-kc']),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, twoChecks, FLOW)!;
    expect(ids(result.outlines).slice(2, 5)).toEqual(['try-1', 'try-2', 'solution']);
  });

  it('EN-3 (D-4, W1.5): a kind-less unit is part content, listed and placed by its book position', () => {
    // Lesson 227: 6758, 6760 and 6768 have no template element, and dropped out of the map.
    const book: KafuoBookStructure = {
      ...BOOK,
      units: [...BOOK.units.slice(0, 4), unit('p2-idea', null as never, 2), ...BOOK.units.slice(4)],
    };
    const objectives = OBJECTIVES.map((objective) =>
      objective.objectiveRef === 'o2'
        ? { ...objective, contentUnitIds: [...objective.contentUnitIds!, 'p2-idea'] }
        : objective,
    );
    const built = buildBookPartMap(book, objectives, FLOW)!;
    expect(built.units.get('p2-idea')).toMatchObject({ partIndex: 2, flowIndex: 3, element: null });
    expect(built.parts.find((part) => part.partIndex === 2)!.unitIds).toEqual(['p2-kc', 'p2-idea']);
    expect(bookPartsRequirement(built, FLOW)).toContain('units p2-kc, p2-idea');
  });

  it('MEDIUM 5: an untyped practice unit the runner types as an exercise is no part content', () => {
    const raw: KafuoBookStructure = {
      ...BOOK,
      rules: [{ kind: 'GUIDED_PRACTICE', element: 'exercise', required: false }],
      units: [
        ...BOOK.units.slice(0, 4),
        unit('p2-practice', null as never, 2),
        ...BOOK.units.slice(4),
      ],
    };
    // The runner retypes it BEFORE the map is built (`withTypedPracticeUnits`).
    const typed = withTypedPracticeUnits(raw, [
      { id: 'p2-practice', role: 'PRACTICE_SET', subtype: 'GUIDED_PRACTICE' },
    ])!;
    const objectives = OBJECTIVES.map((objective) =>
      objective.objectiveRef === 'o2'
        ? { ...objective, contentUnitIds: [...objective.contentUnitIds!, 'p2-practice'] }
        : objective,
    );
    const built = buildBookPartMap(typed, objectives, FLOW)!;
    expect(built.units.has('p2-practice')).toBe(false);
    expect(bookPartsRequirement(built, FLOW)).not.toContain('p2-practice');
    expect([...built.exerciseUnitIds]).toContain('p2-practice');
  });

  it('LOW 6: a slide that follows another stays right behind it, even on a tied key', () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('try-it', 3, ['p3-check'], { contentRole: 'check_understanding' }),
      quiz('attempt', 3),
      slide('solution', 3, ['p3-check'], { contentRole: 'worked_example' }),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      slide('first-law', 5, ['p4-kc']),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    expect(ids(result.outlines).slice(2, 6)).toEqual([
      'combining',
      'try-it',
      'attempt',
      'solution',
    ]);
  });

  it("LOW 7: a slide moved to another block teaches under that block's objective", () => {
    const planned = [
      slide('force', 1, ['p1-kc'], { teachingObjective: 'تعريف القوة' }),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc'], { teachingObjective: 'قانون نيوتن الثاني' }),
      quiz('q2', 4),
      slide('first-law', 5, ['p4-kc'], { teachingObjective: 'قانون نيوتن الأول' }),
      slide('second-law', 5, ['p3-kc'], { teachingObjective: 'قانون نيوتن الأول' }),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    const moved = result.outlines.find((outline) => outline.id === 'second-law')!;
    expect(moved.teachingStage?.flowIndex).toBe(3);
    expect(moved.teachingObjective).toBe('قانون نيوتن الثاني');
  });
});

// Review 2 (25 Nov 2026) findings, each pinned.
describe('placeOutlinesByBookPart after review 2', () => {
  it('HIGH 1: a re-grounded quiz is described by its block and tests every slide of it', () => {
    const planned = [
      slide('force', 1, ['p1-kc'], { keyPoints: ['f1', 'f2'] }),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc'], { keyPoints: ['c1', 'c2', 'c3'] }),
      {
        ...quiz('q2', 4),
        description: 'about the first law',
        keyPoints: ['first law'],
        sourceContentUnitIds: ['p4-kc'],
      },
      slide('first-law', 5, ['p4-kc'], { keyPoints: ['l1'] }),
      slide('second-law', 5, ['p3-kc'], { keyPoints: ['s1', 's2'] }),
      slide('example', 5, ['p3-ex'], { contentRole: 'worked_example', keyPoints: ['e1'] }),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    const q2 = result.outlines.find((outline) => outline.id === 'q2')!;
    expect(q2.description).toBe('combining • second-law • example');
    // Every slide's first point, then every slide's second, …
    expect(q2.keyPoints).toEqual(['c1', 's1', 'e1', 'c2', 's2', 'c3']);
    expect(q2.description).not.toContain('first law');
  });

  it('MEDIUM 1: an exercise slide that also cites its rule stays in the exercises block', () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc']),
      slide('second-law', 3, ['p3-kc']),
      slide('example', 3, ['p3-ex'], { contentRole: 'worked_example' }),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      slide('first-law', 5, ['p4-kc']),
      transition('exercises', 5),
      slide('ex-1', 5, ['rev-1', 'p4-kc'], { contentRole: 'worked_example' }),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    expect(ids(result.outlines).slice(-4)).toEqual(['inertia', 'exercises', 'ex-1', 'q3']);
    expect(stages(result.outlines)['ex-1']).toBe(5);
  });

  it("MEDIUM 3: a block's opening transition stays first; a transition with nothing after it stays behind its slide", () => {
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      transition('open-2', 3),
      slide('combining', 3, ['p2-kc']),
      quiz('q2', 4),
      transition('open-3', 5),
      slide('first-law', 5, ['p4-kc']),
      slide('second-law', 5, ['p3-kc']),
      transition('trailing', 5),
      quiz('q3', 6),
    ];
    const result = placeOutlinesByBookPart(planned, map(), FLOW)!;
    expect(ids(result.outlines)).toEqual([
      'force',
      'q1',
      'open-2',
      'combining',
      'second-law',
      // It stays behind the slide it followed, wherever that slide's part belongs.
      'trailing',
      'q2',
      'open-3',
      'first-law',
      'q3',
    ]);
  });
});

describe('placeOutlinesByBookPart after the final review', () => {
  it('leaves the plan as it is when a block would keep only its transition', () => {
    const planned = [
      slide('force', 1, ['p1-kc', 'p2-kc']),
      slide('note', 1, ['p1-note', 'p3-kc']),
      quiz('q1', 2),
      transition('open-2', 3),
      slide('first-law', 3, ['p4-kc']),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      quiz('q3', 6),
    ];
    // Block 3 taught `first-law`; after a placement only its opening transition would
    // stay, so nothing is placed (its check quiz would test a part taught after it).
    expect(placeOutlinesByBookPart(planned, map(), FLOW)).toBeNull();
  });
});

/**
 * Experiment C5.4 (owner, 1 Dec 2026): a back-reference — a unit of an earlier block that
 * the slide cites again, and that another teaching slide teaches alone in its own block —
 * counts for nothing in the slide's placement. Without the set every result is as before.
 * A local book: part 1 also has a check, part 2 also a supporting unit.
 */
describe('back-references (C5.4)', () => {
  const localBook: KafuoBookStructure = {
    ...BOOK,
    units: [
      unit('goals', 'objective_source'),
      unit('p1-kc', 'key_concept', 1),
      unit('p1-note', 'supporting', 1),
      unit('p1-check', 'try_it', 1),
      unit('p2-kc', 'key_concept', 2),
      unit('p2-note', 'supporting', 2),
      ...BOOK.units.slice(4),
    ],
  };
  const localObjectives: LearningObjectiveRef[] = [
    { ...OBJECTIVES[0]!, contentUnitIds: ['p1-kc', 'p1-note', 'p1-check'] },
    {
      ...OBJECTIVES[1]!,
      contentUnitIds: ['p2-kc', 'p2-note', 'p3-kc', 'p3-ex', 'p3-check'],
    },
    OBJECTIVES[2]!,
  ];
  const localMap = (): BookPartMap => {
    const built = buildBookPartMap(localBook, localObjectives, FLOW);
    if (!built) throw new Error('expected a book part map');
    return built;
  };
  const orderFindings = (
    outlines: readonly SceneOutline[],
    map: BookPartMap,
    taughtAlone?: ReadonlySet<string>,
  ) =>
    findBookOrderDiagnostics(outlines, map, FLOW, taughtAlone).filter(
      (finding) => finding.code === SLIDE_OUT_OF_BOOK_ORDER,
    );

  it('passes: a Part 2 slide citing its Part 2 unit and Part 1’s supporting unit, which Part 1 teaches alone', () => {
    const map = localMap();
    const planned = [
      slide('force', 1, ['p1-kc']),
      slide('note', 1, ['p1-note']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc', 'p1-note']),
      slide('second-law', 3, ['p3-kc']),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      quiz('q3', 6),
    ];
    const alone = taughtAloneUnits(planned, map);
    expect(alone.has('p1-note')).toBe(true);
    // With the set, the order gate is clean; without it, exactly as before (mixed).
    expect(findBookOrderDiagnostics(planned, map, FLOW, alone)).toEqual([]);
    expect(orderFindings(planned, map)).toHaveLength(1);
    expect(orderFindings(planned, map)[0]).toMatchObject({
      outlineId: 'combining',
      field: 'sourceContentUnitIds',
    });
    // The placement keeps it in the Part 2 block, behind the Part 1 slides (the plan is
    // already in book order, so nothing moves). Without the set it was placed by the Part 1
    // unit: into the Part 1 block, before the Part 1 check quiz.
    expect(placeOutlinesByBookPart(planned, map, FLOW, alone)).toBeNull();
    const before = placeOutlinesByBookPart(planned, map, FLOW)!;
    expect(stages(before.outlines).combining).toBe(1);
    expect(ids(before.outlines)).toEqual([
      'force',
      'note',
      'combining',
      'q1',
      'second-law',
      'q2',
      'inertia',
      'q3',
    ]);
  });

  it('is placed by its own unit: planned too late, it goes back before the Part 2 slides after it', () => {
    const map = localMap();
    const planned = [
      slide('force', 1, ['p1-kc']),
      slide('note', 1, ['p1-note']),
      quiz('q1', 2),
      slide('second-law', 3, ['p3-kc']),
      slide('combining', 3, ['p2-kc', 'p1-note']),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      quiz('q3', 6),
    ];
    const placed = placeOutlinesByBookPart(planned, map, FLOW, taughtAloneUnits(planned, map))!;
    expect(ids(placed.outlines)).toEqual([
      'force',
      'note',
      'q1',
      'combining',
      'second-law',
      'q2',
      'inertia',
      'q3',
    ]);
    expect(stages(placed.outlines).combining).toBe(3);
    expect(placed.restaged).toBe(0);
    expect(placed.mixedOutlineIds).toEqual([]);
  });

  it('reaches placeCandidate and placeWithGuard only through the set', () => {
    const map = localMap();
    const planned = [
      slide('force', 1, ['p1-kc']),
      slide('note', 1, ['p1-note']),
      quiz('q1', 2),
      slide('second-law', 3, ['p3-kc']),
      slide('combining', 3, ['p2-kc', 'p1-note']),
      quiz('q2', 4),
      slide('inertia', 5, ['p5-kc']),
      quiz('q3', 6),
    ];
    const orderOnly = (candidate: SceneOutline[]) => ({
      outlines: candidate,
      blocking: findBookOrderDiagnostics(candidate, map, FLOW, taughtAloneUnits(candidate, map)),
    });
    const placed = placeCandidate(planned, map, FLOW, orderOnly, taughtAloneUnits(planned, map));
    expect(placed.placement).not.toBeNull();
    expect(placed.blocking).toEqual([]);
    expect(stages(placed.outlines).combining).toBe(3);
    expect(ids(placed.outlines)).toEqual([
      'force',
      'note',
      'q1',
      'combining',
      'second-law',
      'q2',
      'inertia',
      'q3',
    ]);
    // Without the set the guard's own placement is as before: by the Part 1 unit.
    const guarded = placeWithGuard(planned, map, FLOW, (candidate) =>
      orderOnly(candidate).blocking.map((issue) => issue.code),
    )!;
    expect(stages(guarded.outlines).combining).toBe(1);
  });

  it('is still rejected when no other slide teaches the earlier unit alone', () => {
    const map = localMap();
    const planned = [
      slide('force', 1, ['p1-kc']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc', 'p1-note']),
      slide('second-law', 3, ['p3-kc']),
      quiz('q2', 4),
    ];
    const alone = taughtAloneUnits(planned, map);
    expect(alone.has('p1-note')).toBe(false);
    const [finding, ...rest] = orderFindings(planned, map, alone);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      code: SLIDE_OUT_OF_BOOK_ORDER,
      outlineId: 'combining',
      field: 'sourceContentUnitIds',
    });
    expect(finding!.message).toContain('(part 1 and part 2)');
  });

  it('a forward reference is still rejected: a Part 1 slide citing Part 2’s supporting unit, which Part 2 teaches alone', () => {
    const map = localMap();
    const planned = [
      slide('force', 1, ['p1-kc', 'p2-note']),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc']),
      slide('note', 3, ['p2-note']),
      quiz('q2', 4),
    ];
    const alone = taughtAloneUnits(planned, map);
    expect(alone.has('p2-note')).toBe(true);
    const [finding, ...rest] = orderFindings(planned, map, alone);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      code: SLIDE_OUT_OF_BOOK_ORDER,
      outlineId: 'force',
      field: 'sourceContentUnitIds',
    });
    expect(finding!.message).toContain('(part 1 and part 2)');
    // Still reported when the slide's own unit is taught alone elsewhere too: then only the
    // forward reference places the slide, and it is named as outside that unit's block.
    const withOwn = [slide('force-own', 1, ['p1-kc']), ...planned];
    const [edge, ...open] = orderFindings(withOwn, map, taughtAloneUnits(withOwn, map));
    expect(open).toEqual([]);
    expect(edge).toMatchObject({
      code: SLIDE_OUT_OF_BOOK_ORDER,
      outlineId: 'force',
      field: 'teachingStage',
      flowIndex: 3,
    });
  });

  it('a slide that is still mixed is reported on the parts that still count, not on a back-reference of its own', () => {
    const map = localMap();
    const planned = [
      slide('note', 1, ['p1-note']),
      slide('first-law', 5, ['p4-kc']),
      // A Part 2 slide: its own unit, a forward reference to Part 4, and Part 1's note.
      slide('combining', 3, ['p2-kc', 'p4-kc', 'p1-note']),
    ];
    const [finding, ...rest] = orderFindings(planned, map, taughtAloneUnits(planned, map));
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({
      code: SLIDE_OUT_OF_BOOK_ORDER,
      outlineId: 'combining',
      field: 'sourceContentUnitIds',
    });
    expect(finding!.message).toContain('(part 2 and part 4)');
    expect(finding!.message).not.toContain('part 1');
  });

  it('a check is never a back-reference: a Part 2 slide citing Part 1’s try-it, which Part 1 also sets, is still rejected', () => {
    const map = localMap();
    const planned = [
      slide('force', 1, ['p1-kc']),
      slide('try', 1, ['p1-check'], { contentRole: 'check_understanding' }),
      quiz('q1', 2),
      slide('combining', 3, ['p2-kc', 'p1-check']),
      slide('second-law', 3, ['p3-kc']),
      quiz('q2', 4),
    ];
    const alone = taughtAloneUnits(planned, map);
    // Taught alone in Part 1, and still no back-reference.
    expect(alone.has('p1-check')).toBe(true);
    const findings = orderFindings(planned, map, alone);
    expect(findings.map((issue) => issue.outlineId)).toEqual(['combining']);
    expect(findings[0]).toMatchObject({ field: 'sourceContentUnitIds' });
    expect(findings[0]!.message).toContain('(part 1 and part 2)');
  });
});

describe('placeWithGuard', () => {
  const planned = [
    slide('force', 1, ['p1-kc']),
    quiz('q1', 2),
    slide('first-law', 3, ['p4-kc']),
    slide('combining', 3, ['p2-kc']),
    quiz('q2', 4),
    slide('inertia', 5, ['p5-kc']),
    quiz('q3', 6),
  ];

  it('keeps the placement when the re-diagnosis finds nothing new', () => {
    const guarded = placeWithGuard(planned, map(), FLOW, () => ['SOME_OPEN_CODE']);
    expect(guarded.placement).not.toBeNull();
    expect(ids(guarded.outlines)).toContain('combining');
    expect(guarded.rolledBackFor).toEqual([]);
  });

  it('rolls back on a new code, and on one more of a code already open', () => {
    const newCode = placeWithGuard(planned, map(), FLOW, (candidate) =>
      candidate === planned ? [] : ['FLOW_SEQUENCE_INVALID'],
    );
    expect(newCode.outlines).toBe(planned);
    expect(newCode.rolledBackFor).toEqual(['FLOW_SEQUENCE_INVALID']);
    const oneMore = placeWithGuard(planned, map(), FLOW, (candidate) =>
      candidate === planned
        ? ['BOOK_COVERAGE_INCOMPLETE']
        : ['BOOK_COVERAGE_INCOMPLETE', 'BOOK_COVERAGE_INCOMPLETE'],
    );
    expect(oneMore.outlines).toBe(planned);
    expect(oneMore.rolledBackFor).toEqual(['BOOK_COVERAGE_INCOMPLETE']);
  });
});

it('orders a whiteboard definition by its substance rather than a section number', () => {
  const book = map();
  book.units.get('p2-kc')!.labelOnly = true;
  const definition = slide('definition', 3, ['p2-kc', 'p3-ex'], {
    type: 'whiteboard-episode',
    teachingRole: 'explanation',
  });
  const opener = slide('why', 3, ['p3-kc'], {
    type: 'whiteboard-episode',
    teachingRole: 'explanation',
  });
  expect(ids(placeOutlinesByBookPart([definition, opener], book, FLOW)!.outlines)).toEqual([
    'why',
    'definition',
  ]);
});
