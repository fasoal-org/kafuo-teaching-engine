// Code review fix CR-01 (20 Dec 2026): one plan must read the same book order in every
// path that rebuilds the lesson's parts map — the run, a correction, a resume and Submit.
// The run marks the units that are cited but never place an episode (a printed section
// number, a bare example reference). A correction and Submit rebuilt the map without those
// marks, so a plan the run had placed correctly could be refused at Submit.
//
// Only the three persistence reads of Submit are replaced; the placement, the correction
// context and Submit's projection are the real ones.
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => ({
  snapshot: null as unknown,
  units: [] as unknown[],
  essential: [] as string[],
}));
vi.mock('@/lib/persistence/teaching-package', async (original) => ({
  ...(await original<typeof import('@/lib/persistence/teaching-package')>()),
  readRetainedVersionContext: async () => ({ inputSnapshot: stored.snapshot }),
  readAllContentUnitsForVersion: async () => ({
    lineageStatus: 'resolved',
    resolvedAttemptId: 'attempt',
    units: stored.units,
  }),
}));
vi.mock('@/lib/server/teaching-package/successor-model', async (original) => ({
  ...(await original<typeof import('@/lib/server/teaching-package/successor-model')>()),
  readSectionCoverageForVersion: async () => ({
    essentialContentUnitIds: stored.essential,
    gapContentUnitIds: [],
  }),
}));

import {
  bookPartMapFor,
  CHECK_BEFORE_ITS_PART,
  findBookOrderDiagnostics,
  markPlacementOnlyUnits,
  personPlacedOutlines,
  placeOutlinesByBookPart,
  SLIDE_OUT_OF_BOOK_ORDER,
  taughtAloneUnits,
} from '@/lib/server/teaching-package/book-part-placement';
import {
  appOutlineDiagnostics,
  applyCorrectionOperations,
  diagnoseCandidateOutlines,
  diagnosisContextFromCheckpoint,
} from '@/lib/server/teaching-package/outline-correction';
import {
  bookOrderRefusal,
  checkSubmitBookRules,
} from '@/lib/server/teaching-package/submit-book-rules';
import {
  placementOnlyUnitIds,
  whiteboardProfileCoverage,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type {
  GenerationCheckpoint,
  KafuoBookStructure,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

const MODEL = { key: 'g5', version: 'g5.v16' };
const BLOCK = 'outcome_visual_explanations';
// As a real g5.v16 mathematics Flow: the objective block pins the mathematics Skill v6.
const MATH_SKILL = { skillId: 'mathematics-academic-teaching', version: 'v6' };
const FLOW = [
  { stage: 'lesson_opener', instructions: 'Open.' },
  {
    stage: BLOCK,
    instructions: 'Teach.',
    skillPolicy: {
      required: [{ role: 'primary', scope: 'every_instructional_scene', skill: MATH_SKILL }],
      preferred: [],
      allowed: [MATH_SKILL],
      combinationRestrictions: [],
    },
  },
  { stage: 'outcome_check_understanding', instructions: 'Check.' },
] as unknown as TeachingFlowEntry[];
const ORDER_CODES = new Set([SLIDE_OUT_OF_BOOK_ORDER, CHECK_BEFORE_ITS_PART]);

interface Unit {
  id: string;
  element: string | null;
  kind: string | null;
  role: string;
  subtype: string | null;
  text: string;
  required?: boolean;
  attachesToUnitId?: string;
  /** The lesson part that prints the unit (default: part 1, a one-part lesson). */
  part?: number;
}

function lesson(units: readonly Unit[]) {
  const book = {
    templateVersionId: '4',
    rules: [],
    units: units.map((unit) => ({
      contentUnitId: unit.id,
      kind: unit.kind,
      element: unit.element,
      required: unit.required ?? false,
      partIndex: unit.part ?? 1,
      ...(unit.attachesToUnitId ? { attachesToUnitId: unit.attachesToUnitId } : {}),
    })),
  } as unknown as KafuoBookStructure;
  const objectives = [
    {
      objectiveRef: 'o1',
      snapshot: { statement: 's1' },
      contentUnitIds: units.map((unit) => unit.id),
    },
  ] as never;
  const retained = units.map((unit, index) => ({
    unitId: unit.id,
    orderIndex: index + 1,
    role: unit.role,
    subtype: unit.subtype,
    title: null,
    normalizedText: unit.text,
  }));
  return { book, objectives, retained };
}

const episode = (id: string, ids: string[], role = 'explanation'): SceneOutline =>
  ({
    id,
    order: 0,
    type: 'whiteboard-episode',
    title: id,
    description: id,
    keyPoints: [],
    teachingRole: role,
    teachingStage: { key: BLOCK, flowIndex: 1 },
    sourceContentUnitIds: ids,
  }) as unknown as SceneOutline;

interface Case {
  units: readonly Unit[];
  /** The label the producing attempt stored, if any. */
  profile?: string;
  mode?: 'whiteboard' | 'slide';
}

/** The run's own marks, exactly as `generation-runner.ts` computes and applies them. */
function runMap(input: Case) {
  const { book, objectives } = lesson(input.units);
  const coverage = whiteboardProfileCoverage({
    profile: input.profile,
    book,
    units: input.units,
    essentialUnitIds: [],
  });
  const map = bookPartMapFor(MODEL, book, objectives, FLOW)!;
  const marks = placementOnlyUnitIds({
    whiteboard: (input.mode ?? 'whiteboard') === 'whiteboard',
    units: input.units,
    coverage,
  }).filter((id) => map.units.has(id));
  return { map: markPlacementOnlyUnits(map, marks), marks };
}

const codes = (diagnostics: readonly { code: string }[]) =>
  diagnostics.map((diagnostic) => diagnostic.code).filter((code) => ORDER_CODES.has(code));

function runOrder(input: Case, plan: readonly SceneOutline[]) {
  const { map } = runMap(input);
  return codes(findBookOrderDiagnostics(plan, map, FLOW, taughtAloneUnits(plan, map)));
}

/** The context of a checkpoint that went through JSON as a stored row does. */
function correctionContext(input: Case, pinned = true) {
  const { book, objectives } = lesson(input.units);
  const { marks } = runMap(input);
  const checkpoint = JSON.parse(
    JSON.stringify({
      phase: 'outline',
      sourceRefs: {
        contentUnitIds: null,
        essentialContentUnitIds: [],
        sourceImages: [],
        ...(pinned && marks.length > 0 ? { placementOnlyUnitIds: marks } : {}),
      },
    }),
  ) as GenerationCheckpoint;
  return diagnosisContextFromCheckpoint(
    checkpoint,
    FLOW,
    false,
    book,
    MODEL,
    undefined,
    objectives,
    'MATH',
  );
}

/** A correction's re-check: every finding of the one app-authority diagnosis. */
function correctionFindings(input: Case, plan: readonly SceneOutline[], pinned = true) {
  return appOutlineDiagnostics(
    plan.map((outline) => ({ ...outline })),
    correctionContext(input, pinned),
  );
}

function correctionOrder(input: Case, plan: readonly SceneOutline[], pinned = true) {
  return codes(correctionFindings(input, plan, pinned));
}

/** Each order finding with the slide it is about. */
const slides = (diagnostics: readonly { code: string; outlineId?: string }[]) =>
  diagnostics
    .filter((diagnostic) => ORDER_CODES.has(diagnostic.code))
    .map((diagnostic) => `${diagnostic.code}@${diagnostic.outlineId}`);

function runFindings(input: Case, plan: readonly SceneOutline[]) {
  const { map } = runMap(input);
  return slides(findBookOrderDiagnostics(plan, map, FLOW, taughtAloneUnits(plan, map)));
}

/** The book as printed (no unit marked): the reading every stage had before the marks. */
function printedFindings(input: Case, plan: readonly SceneOutline[]) {
  const { book, objectives } = lesson(input.units);
  const unmarked = bookPartMapFor(MODEL, book, objectives, FLOW)!;
  return slides(findBookOrderDiagnostics(plan, unmarked, FLOW, taughtAloneUnits(plan, unmarked)));
}

/** Submit's re-check of the live Stage that holds the plan's episodes in play order. */
async function submitOrder(input: Case, plan: readonly SceneOutline[]) {
  const { book, objectives, retained } = lesson(input.units);
  stored.snapshot = {
    teachingModel: MODEL,
    subjectCode: 'MATH',
    resolvedTeachingMode: input.mode ?? 'whiteboard',
    bookStructure: book,
    learningObjectives: objectives,
    teachingFlow: FLOW,
    ...(input.profile ? { whiteboardInstructionProfile: input.profile } : {}),
  };
  stored.units = retained;
  stored.essential = [];
  const scenes = plan.map(
    (outline, index) =>
      ({
        id: 'scene-' + outline.id,
        outlineId: outline.id,
        type: outline.type,
        title: outline.title,
        order: index,
        teachingStage: outline.teachingStage,
        sourceContentUnitIds: outline.sourceContentUnitIds,
      }) as unknown as AppScene,
  );
  const check = await checkSubmitBookRules(
    {} as never,
    { id: 'version', tenantId: 'tenant', teachingModel: MODEL as never },
    scenes,
    { outlines: plan },
  );
  return {
    codes: codes(check?.outOfOrder ?? []),
    slides: (check?.outOfOrder ?? []).map(
      (finding) => `${finding.code}@${finding.sceneId?.replace('scene-', '')}`,
    ),
    refusal: bookOrderRefusal(check),
  };
}

const concept = (id: string): Unit => ({
  id,
  element: 'key_concept',
  kind: 'KEY_CONCEPT',
  role: 'CONCEPT_EXPLANATION',
  subtype: 'CORE_CONCEPT',
  text: 'نص الفكرة ' + id + ' كما في الكتاب.',
  required: true,
});
const exampleLabel: Unit = {
  id: 'L',
  element: 'supporting',
  kind: 'REAL_WORLD_LINK',
  role: 'REFERENCE',
  subtype: 'REAL_WORLD_LINK',
  text: 'المثال 1',
  attachesToUnitId: 'A',
};
const sectionNumber: Unit = {
  id: 'N',
  element: null,
  kind: null,
  role: 'CONCEPT_EXPLANATION',
  subtype: 'CORE_CONCEPT',
  text: '5-3',
};
const check: Unit = {
  id: 'C',
  element: 'try_it',
  kind: 'UNDERSTANDING_CHECK',
  role: 'UNDERSTANDING_CHECK',
  subtype: 'CHECK_UNDERSTANDING',
  text: 'تحقق من فهمك: أوجد القيمة.',
  required: true,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the review case: an optional example label printed first, then two ideas', () => {
  const labelled: Case = {
    units: [exampleLabel, concept('A'), concept('B')],
    profile: 'math-board-1',
  };
  const planned = [episode('a', ['A']), episode('b', ['B', 'L'])];
  const inverse = [episode('b', ['B', 'L']), episode('a', ['A'])];

  it('marks the label as placement-only, and nothing else', () => {
    expect(runMap(labelled).marks).toEqual(['L']);
  });

  it('reproduces the old failure: the unmarked map refuses the order the run accepted', () => {
    const { book, objectives } = lesson(labelled.units);
    const unmarked = bookPartMapFor(MODEL, book, objectives, FLOW)!;
    expect(
      codes(findBookOrderDiagnostics(planned, unmarked, FLOW, taughtAloneUnits(planned, unmarked))),
    ).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
  });

  it('passes the run, a correction and Submit', async () => {
    expect(runOrder(labelled, planned)).toEqual([]);
    expect(correctionOrder(labelled, planned)).toEqual([]);
    const submit = await submitOrder(labelled, planned);
    expect(submit.codes).toEqual([]);
    expect(submit.refusal).toBeNull();
  });

  it('keeps the run’s placement stable: placing the accepted plan moves nothing', () => {
    const { map } = runMap(labelled);
    const placed = placeOutlinesByBookPart(planned, map, FLOW, taughtAloneUnits(planned, map));
    expect((placed?.outlines ?? planned).map((outline) => outline.id)).toEqual(['a', 'b']);
  });

  // Second review R2-04, owner decision Option B. The first fix made a correction refuse
  // this inverse plan, which a correction accepted before the marks were pinned (its only
  // difference is the bare label). Each stage keeps the cases it accepted before: the run
  // keeps its own protection, a correction and Submit keep their acceptance.
  it('keeps each stage’s earlier verdict on the inverse order', async () => {
    expect(runOrder(labelled, inverse)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
    expect(correctionOrder(labelled, inverse)).toEqual([]);
    const submit = await submitOrder(labelled, inverse);
    expect(submit.codes).toEqual([]);
    expect(submit.refusal).toBeNull();
  });

  it('carries both readings on a checkpoint that pinned a mark, and one reading otherwise', () => {
    const pinned = correctionContext(labelled);
    expect(pinned.bookParts?.units.get('L')?.labelOnly).toBe(true);
    expect(pinned.bookPartsAsPrinted?.units.get('L')?.labelOnly).toBeUndefined();
    expect(pinned.bookPartsAsPrinted).not.toBe(pinned.bookParts);
    // An old checkpoint, or a run that marked nothing: one map, read exactly as before.
    expect(correctionContext(labelled, false).bookPartsAsPrinted).toBeUndefined();
    expect(
      correctionContext({ units: [concept('A'), concept('B')] }).bookPartsAsPrinted,
    ).toBeUndefined();
  });

  it('passes a back-reference to an idea already taught, in every stage', async () => {
    const back = [episode('a', ['A']), episode('b', ['B', 'L', 'A'])];
    expect(runOrder(labelled, back)).toEqual([]);
    expect(correctionOrder(labelled, back)).toEqual([]);
    expect((await submitOrder(labelled, back)).refusal).toBeNull();
  });

  it('keeps the old reading for a checkpoint written before the marks were pinned', () => {
    expect(correctionOrder(labelled, planned, false)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
    expect(correctionOrder(labelled, inverse, false)).toEqual([]);
  });
});

describe('a genuine early check is still refused in every path', () => {
  const withCheck: Case = {
    units: [exampleLabel, concept('A'), concept('B'), check],
    profile: 'math-board-1',
  };
  const early = [
    episode('try', ['C'], 'check_understanding'),
    episode('a', ['A']),
    episode('b', ['B', 'L']),
  ];

  it('in the run, a correction and Submit, marks or not', async () => {
    expect(runOrder(withCheck, early)).toContain(CHECK_BEFORE_ITS_PART);
    expect(correctionOrder(withCheck, early)).toContain(CHECK_BEFORE_ITS_PART);
    const submit = await submitOrder(withCheck, early);
    expect(submit.codes).toContain(CHECK_BEFORE_ITS_PART);
    expect(submit.refusal?.code).toBe('TEACHING_MODEL_FLOW_MISMATCH');
    expect(submit.refusal?.details).toMatchObject({ reason: 'book_order' });
  });

  it('matches the independent check pair before choosing a single reason per slide', async () => {
    const book = { ...withCheck, units: [...withCheck.units, concept('D')] };
    const a = episode('a', ['A']);
    const b = episode('b', ['B']);
    const d = episode('d', ['D', 'L']);
    const c = episode('try', ['C'], 'check_understanding');
    const plan = [a, d, c, b];
    const findings = correctionFindings(book, plan);
    expect(slides(findings)).toEqual([CHECK_BEFORE_ITS_PART + '@try']);
    expect(findings.find((f) => f.code === CHECK_BEFORE_ITS_PART)?.message).toContain(
      'before outline #4',
    );
    expect((await submitOrder(book, plan)).slides).toEqual(slides(findings));
    const labelOnly = [a, b, d, c];
    expect(runOrder(book, labelOnly)).toContain(SLIDE_OUT_OF_BOOK_ORDER);
    expect(correctionOrder(book, labelOnly)).toEqual([]);
    expect((await submitOrder(book, labelOnly)).codes).toEqual([]);
  });

  it('and a genuinely late idea is still refused at Submit when no label is involved', async () => {
    const late = [episode('b', ['B']), episode('a', ['A'])];
    expect(runOrder(withCheck, late)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
    expect((await submitOrder(withCheck, late)).codes).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
  });
});

// Second review R2-04 (Option B): the comparison is slide by slide. It is never "one
// reading is clean, so everything passes" and never "some finding exists, so report all".
describe('a bare label beside a slide that is really out of place', () => {
  const book: Case = {
    units: [exampleLabel, concept('A'), concept('B'), concept('D'), concept('E')],
    profile: 'math-board-1',
  };
  const late = `${SLIDE_OUT_OF_BOOK_ORDER}@`;

  it('reports the slide that is out of place, and not the one only its label moved', async () => {
    // «d» after «e» is out of the book's order whatever the label says.
    const plan = [
      episode('a', ['A']),
      episode('b', ['B', 'L']),
      episode('e', ['E']),
      episode('d', ['D']),
    ];
    expect(runFindings(book, plan)).toEqual([late + 'd']);
    // As printed, «b» is refused as well (its label is printed first): only «d» is common.
    expect(slides(correctionFindings(book, plan, false))).toEqual([late + 'b', late + 'd']);
    expect(slides(correctionFindings(book, plan))).toEqual([late + 'd']);
    const submit = await submitOrder(book, plan);
    expect(submit.slides).toEqual([late + 'd']);
    expect(submit.refusal?.details).toMatchObject({
      reason: 'book_order',
      offendingSceneIds: ['scene-d'],
    });
  });

  it('keeps the real finding when the label disagreement is the other way round', async () => {
    const plan = [
      episode('b', ['B', 'L']),
      episode('a', ['A']),
      episode('e', ['E']),
      episode('d', ['D']),
    ];
    // The run keeps both of its findings.
    expect(runFindings(book, plan)).toEqual([late + 'a', late + 'd']);
    // A correction and Submit accepted «b» before «a» before the marks: they still do,
    // and still report «d».
    expect(slides(correctionFindings(book, plan, false))).toEqual([late + 'd']);
    expect(slides(correctionFindings(book, plan))).toEqual([late + 'd']);
    expect((await submitOrder(book, plan)).slides).toEqual([late + 'd']);
  });

  it('refuses a reversal with no label in it in every stage, with the same slide', async () => {
    const plan = [
      episode('b', ['B']),
      episode('a', ['A']),
      episode('d', ['D']),
      episode('e', ['E']),
    ];
    expect(runFindings(book, plan)).toEqual([late + 'a']);
    expect(slides(correctionFindings(book, plan))).toEqual([late + 'a']);
    expect(slides(correctionFindings(book, plan, false))).toEqual([late + 'a']);
    expect((await submitOrder(book, plan)).slides).toEqual([late + 'a']);
  });

  it('keeps every finding that is not about order', () => {
    const plan = [episode('a', ['A']), episode('b', ['B', 'L']), episode('e', ['E'])];
    const others = (pinned: boolean) =>
      correctionFindings(book, plan, pinned)
        .filter((diagnostic) => !ORDER_CODES.has(diagnostic.code))
        .map((diagnostic) => `${diagnostic.code}@${diagnostic.outlineId ?? ''}`);
    // «D» has no slide: the same findings with and without the second reading.
    expect(others(true)).toEqual(others(false));
  });

  it('on resume the run reads its own map, as it did before the marks were pinned', () => {
    // A corrected plan the run placed itself passes the run again.
    const kept = [
      episode('a', ['A']),
      episode('b', ['B', 'L']),
      episode('d', ['D']),
      episode('e', ['E']),
    ];
    expect(correctionOrder(book, kept)).toEqual([]);
    expect(runOrder(book, kept)).toEqual([]);
  });
});

// Round 4 F4-08. One objective owns two parts: part 1 prints the idea A and the bare
// example label L, part 2 prints the idea B and then its check C. In [A] [C] [B,L] the
// check is asked before B is taught. As printed, the last episode is anchored on L (part 1)
// and reads as a late slide; on the run's map it is anchored on B (part 2) and the try-it
// reads as a check asked too early. One reversed pair, named by two codes on two slides:
// comparing code and slide dropped it, and a correction and Submit accepted the plan.
describe('F4-08: one reversed pair the two readings name differently', () => {
  const inPart = (unit: Unit, part: number): Unit => ({ ...unit, part });
  const twoParts: Case = {
    units: [
      inPart(concept('A'), 1),
      inPart(exampleLabel, 1),
      inPart(concept('B'), 2),
      inPart(check, 2),
    ],
    profile: 'math-board-1',
  };
  const withD: Case = { ...twoParts, units: [...twoParts.units, inPart(concept('D'), 2)] };
  const a = episode('a', ['A']);
  const b = episode('b', ['B']);
  const bWithLabel = episode('b', ['B', 'L']);
  const dWithLabel = episode('d', ['D', 'L']);
  const tryIt = episode('try', ['C'], 'check_understanding');
  const early = [a, tryIt, bWithLabel];
  const late = `${SLIDE_OUT_OF_BOOK_ORDER}@`;
  const earlyCheck = `${CHECK_BEFORE_ITS_PART}@try`;

  it('is a late slide as printed and an early check on the run’s map', () => {
    expect(runMap(twoParts).marks).toEqual(['L']);
    expect(printedFindings(twoParts, early)).toEqual([late + 'b']);
    expect(runFindings(twoParts, early)).toEqual([earlyCheck]);
  });

  it('is reported by a correction and Submit as the run reports it', async () => {
    const findings = correctionFindings(twoParts, early);
    expect(slides(findings)).toEqual([earlyCheck]);
    expect(findings.find((f) => f.code === CHECK_BEFORE_ITS_PART)?.message).toContain(
      'before outline #3',
    );
    const submit = await submitOrder(twoParts, early);
    expect(submit.slides).toEqual([earlyCheck]);
    expect(submit.refusal?.code).toBe('TEACHING_MODEL_FLOW_MISMATCH');
    expect(submit.refusal?.details).toMatchObject({
      reason: 'book_order',
      offendingSceneIds: ['scene-try'],
    });
  });

  it('keeps the printed finding for a checkpoint written before the marks were pinned', () => {
    expect(slides(correctionFindings(twoParts, early, false))).toEqual([late + 'b']);
  });

  it('passes every stage once the check follows its part, where the run places it', async () => {
    const { map } = runMap(twoParts);
    const placed = placeOutlinesByBookPart(early, map, FLOW, taughtAloneUnits(early, map));
    expect(placed?.outlines.map((outline) => outline.id)).toEqual(['a', 'b', 'try']);
    const kept = [a, bWithLabel, tryIt];
    expect(printedFindings(twoParts, kept)).toEqual([]);
    expect(runOrder(twoParts, kept)).toEqual([]);
    expect(correctionOrder(twoParts, kept)).toEqual([]);
    expect((await submitOrder(twoParts, kept)).refusal).toBeNull();
  });

  // Option B is untouched: a pair only ONE reading reverses stays accepted where it was.
  it('still accepts a pair that only the label reverses, in both directions', async () => {
    // Only the run's reading reverses «d» and the check (D is printed after C).
    const runOnly = [a, b, dWithLabel, tryIt];
    expect(printedFindings(withD, runOnly)).toEqual([late + 'd']);
    expect(runFindings(withD, runOnly)).toEqual([late + 'try']);
    expect(correctionOrder(withD, runOnly)).toEqual([]);
    expect((await submitOrder(withD, runOnly)).refusal).toBeNull();
    // Only the printed reading reverses «d» (its label is printed in part 1).
    const printedOnly = [a, b, tryIt, dWithLabel];
    expect(printedFindings(withD, printedOnly)).toEqual([late + 'd']);
    expect(runFindings(withD, printedOnly)).toEqual([]);
    expect(correctionOrder(withD, printedOnly)).toEqual([]);
    expect((await submitOrder(withD, printedOnly)).refusal).toBeNull();
  });

  it('keeps the reversed pair when a label-only pair sits beside it', async () => {
    // «try» before «b» is reversed in both readings; «d» is moved by its label only.
    const plan = [a, tryIt, dWithLabel, b];
    expect(printedFindings(withD, plan)).toEqual([late + 'd', earlyCheck]);
    expect(runFindings(withD, plan)).toEqual([earlyCheck, late + 'b']);
    const findings = correctionFindings(withD, plan);
    expect(slides(findings)).toEqual([earlyCheck]);
    expect(findings.find((f) => f.code === CHECK_BEFORE_ITS_PART)?.message).toContain(
      'before outline #4',
    );
    expect((await submitOrder(withD, plan)).slides).toEqual([earlyCheck]);
  });

  // The disagreement the other way round: the printed reading names the check, the run's
  // reading the late episode. Part 1 prints L, the check C1 and then the idea X; part 2
  // prints the check C2. A try-it merged from both checks is placed by its last one.
  it('keeps the pair when the printed reading names the check and the run the episode', async () => {
    const mirror: Case = {
      units: [
        { ...exampleLabel, attachesToUnitId: 'X', part: 1 },
        { ...check, id: 'C1', part: 1 },
        inPart(concept('X'), 1),
        { ...check, id: 'C2', part: 2 },
      ],
      profile: 'math-board-1',
    };
    const merged = episode('try', ['C1', 'C2'], 'check_understanding');
    const x = episode('x', ['X', 'L']);
    expect(runMap(mirror).marks).toEqual(['L']);
    expect(printedFindings(mirror, [merged, x])).toEqual([earlyCheck]);
    expect(runFindings(mirror, [merged, x])).toEqual([late + 'x']);
    expect(slides(correctionFindings(mirror, [merged, x]))).toEqual([late + 'x']);
    expect(slides(correctionFindings(mirror, [merged, x], false))).toEqual([earlyCheck]);
    expect((await submitOrder(mirror, [merged, x])).slides).toEqual([late + 'x']);
    // The book's order passes every reading.
    expect(printedFindings(mirror, [x, merged])).toEqual([]);
    expect(runOrder(mirror, [x, merged])).toEqual([]);
    expect(correctionOrder(mirror, [x, merged])).toEqual([]);
    expect((await submitOrder(mirror, [x, merged])).codes).toEqual([]);
  });

  it('reads a printed section number the same way, with no profile', async () => {
    const numbered: Case = {
      units: [
        inPart(concept('A'), 1),
        inPart(sectionNumber, 1),
        inPart(concept('B'), 2),
        inPart(check, 2),
      ],
    };
    const plan = [a, tryIt, episode('b', ['B', 'N'])];
    expect(runMap(numbered).marks).toEqual(['N']);
    expect(printedFindings(numbered, plan)).toEqual([late + 'b']);
    expect(runFindings(numbered, plan)).toEqual([earlyCheck]);
    expect(slides(correctionFindings(numbered, plan))).toEqual([earlyCheck]);
    expect(slides(correctionFindings(numbered, plan, false))).toEqual([late + 'b']);
    expect((await submitOrder(numbered, plan)).slides).toEqual([earlyCheck]);
  });

  it('refuses the early check alike in every stage when no label is cited', async () => {
    const plan = [a, tryIt, b];
    expect(printedFindings(twoParts, plan)).toEqual([earlyCheck]);
    expect(runFindings(twoParts, plan)).toEqual([earlyCheck]);
    expect(slides(correctionFindings(twoParts, plan))).toEqual([earlyCheck]);
    expect(slides(correctionFindings(twoParts, plan, false))).toEqual([earlyCheck]);
    expect((await submitOrder(twoParts, plan)).slides).toEqual([earlyCheck]);
  });

  it('re-checks a person’s move to that order as the resumed run reads it', () => {
    const accepted = [a, bWithLabel, tryIt].map(
      (outline, index) =>
        ({ ...outline, order: index + 1, predecessorEpisodeIds: [] }) as unknown as SceneOutline,
    );
    const operations = [{ op: 'move' as const, outlineId: 'try', toIndex: 1 }];
    const moved = applyCorrectionOperations(accepted, operations, {
      phase: 'outline',
      flow: FLOW,
      sourceRefs: { contentUnitIds: null, sourceImages: [] } as never,
      pendingOutlineIds: null,
    });
    expect(moved.map((outline) => outline.id)).toEqual(['a', 'try', 'b']);
    // The edit's own re-check (`diagnoseCandidateOutlines`), on the pinned checkpoint.
    expect(slides(diagnoseCandidateOutlines(moved, correctionContext(twoParts)).blocking)).toEqual([
      earlyCheck,
    ]);
    // A person placed the plan, so the resumed run never places it again: it reads the
    // order on its own map and raises the same finding.
    expect(personPlacedOutlines([{ event: 'edited', operations }])).toBe(true);
    expect(runFindings(twoParts, moved)).toEqual([earlyCheck]);
  });
});

describe('a printed section number on a whiteboard attempt without any profile', () => {
  const numbered: Case = { units: [sectionNumber, concept('A'), concept('B')] };
  const planned = [episode('a', ['A']), episode('b', ['B', 'N'])];
  const inverse = [episode('b', ['B', 'N']), episode('a', ['A'])];

  it('is marked by the run as it always was, on a whiteboard attempt only', () => {
    expect(runMap(numbered).marks).toEqual(['N']);
    expect(runMap({ ...numbered, mode: 'slide' }).marks).toEqual([]);
  });

  it('passes the run, a new checkpoint’s correction and Submit', async () => {
    expect(runOrder(numbered, planned)).toEqual([]);
    expect(correctionOrder(numbered, planned)).toEqual([]);
    expect((await submitOrder(numbered, planned)).refusal).toBeNull();
  });

  it('keeps each stage’s earlier verdict on the inverse order', async () => {
    expect(runOrder(numbered, inverse)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
    expect(correctionOrder(numbered, inverse)).toEqual([]);
    expect(correctionOrder(numbered, inverse, false)).toEqual([]);
    expect((await submitOrder(numbered, inverse)).refusal).toBeNull();
  });

  it('leaves a slide lesson exactly as it was', async () => {
    const slide = { ...numbered, mode: 'slide' as const };
    expect(runOrder(slide, planned)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
    expect(correctionOrder(slide, planned)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
  });
});

describe('a baseline package after the admission switch changed', () => {
  const baseline: Case = { units: [exampleLabel, concept('A'), concept('B')] };
  const planned = [episode('a', ['A']), episode('b', ['B', 'L'])];
  const asBaselinePlaced = [episode('b', ['B', 'L']), episode('a', ['A'])];

  it('is judged by its own snapshot, never by the current switch', async () => {
    for (const current of ['math-board-3', 'math-board-1', 'baseline', '']) {
      vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', current);
      expect(runMap(baseline).marks).toEqual([]);
      // The baseline run reads the label as an ordinary unit, so it places «b» first.
      expect(runOrder(baseline, asBaselinePlaced)).toEqual([]);
      expect((await submitOrder(baseline, asBaselinePlaced)).refusal).toBeNull();
      // And the other order is refused for it exactly as before, in every path.
      expect(runOrder(baseline, planned)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
      expect(correctionOrder(baseline, planned)).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
      expect((await submitOrder(baseline, planned)).codes).toEqual([SLIDE_OUT_OF_BOOK_ORDER]);
    }
  });
});

describe('lesson 225 (ids, kinds and roles only)', () => {
  const fixture = JSON.parse(
    readFileSync('tests/fixtures/whiteboard-math-225/coverage.json', 'utf8'),
  ) as { book: KafuoBookStructure; outlines: SceneOutline[] };
  const evidence = (
    JSON.parse(readFileSync('tests/fixtures/whiteboard-math-225/evidence-pack.json', 'utf8')) as {
      units: { unitId: string; role: string; subtype: string | null }[];
    }
  ).units;
  const texts: Record<string, string> = {
    '6728': 'الربط مع الحياة\nملاحظة مطبوعة بجانب المثال بدون أي مهمة.',
    '6729': 'المثال 1',
    '6736': 'الربط مع الحياة\nمعلومة عامة ما بين 45–65 مرة.',
  };
  const byId = new Map(evidence.map((unit) => [unit.unitId, unit]));
  const units: Unit[] = fixture.book.units
    .filter((unit) => unit.partIndex !== undefined)
    .map((unit) => {
      const id = String(unit.contentUnitId);
      return {
        id,
        element: unit.element ?? null,
        kind: unit.kind ?? null,
        role: byId.get(id)?.role ?? 'CONCEPT_EXPLANATION',
        subtype: byId.get(id)?.subtype ?? null,
        text: texts[id] ?? 'نص الوحدة كما في الكتاب.',
        required: unit.required,
        ...(unit.attachesToUnitId ? { attachesToUnitId: String(unit.attachesToUnitId) } : {}),
      };
    });
  const stage = { key: BLOCK, flowIndex: 1 };
  const plan = fixture.outlines
    .filter((outline) => outline.type === 'whiteboard-episode' && outline.id !== 'opener')
    .map((outline) => ({ ...outline, title: outline.id, teachingStage: stage }) as SceneOutline);

  for (const profile of [undefined, 'math-board-1', 'math-board-2', 'math-board-3']) {
    it(`the run’s own placement passes a correction and Submit (${profile ?? 'baseline'})`, async () => {
      const input: Case = { units, profile };
      const { map } = runMap(input);
      const placed =
        placeOutlinesByBookPart(plan, map, FLOW, taughtAloneUnits(plan, map))?.outlines ?? plan;
      expect(runOrder(input, placed)).toEqual([]);
      expect(correctionOrder(input, placed)).toEqual([]);
      const submit = await submitOrder(input, placed);
      expect(submit.codes).toEqual([]);
      expect(submit.refusal).toBeNull();
    });
  }

  // The plan as planned, before any placement (third review: placing first hid this). The
  // bare reference 6729 sits on the «glider» episode, so only the run's reading holds the
  // first exercises episode behind it: the run refuses and re-places, a correction and
  // Submit keep their acceptance (Option B). Without a mark there is one reading.
  for (const profile of [undefined, 'math-board-1', 'math-board-2', 'math-board-3']) {
    it(`the plan as planned keeps each stage’s verdict (${profile ?? 'baseline'})`, async () => {
      const input: Case = { units, profile };
      expect(printedFindings(input, plan)).toEqual([]);
      expect(runFindings(input, plan)).toEqual(
        profile ? [`${SLIDE_OUT_OF_BOOK_ORDER}@exercises-1`] : [],
      );
      expect(correctionOrder(input, plan)).toEqual([]);
      const submit = await submitOrder(input, plan);
      expect(submit.codes).toEqual([]);
      expect(submit.refusal).toBeNull();
    });
  }

  it('under a profile the bare example reference 6729 is the only new mark', () => {
    expect(runMap({ units }).marks).toEqual([]);
    expect(runMap({ units, profile: 'math-board-3' }).marks).toEqual(['6729']);
  });
});
