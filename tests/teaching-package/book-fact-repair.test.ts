/**
 * F-W2 (fact-coverage plan, 28 Nov 2026): the one repair round for the printed facts no
 * slide of the plan carries (`book-fact-repair.ts`).
 *
 * Shaped after the teacher's report on chemistry lesson 309 «قصة مادتين» (approved snapshot
 * 59): a plan whose only slide on unit 5693 is about how ozone forms, and whose slide on
 * 5688 names the comfort of life but not what chemistry does for it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { AICallFn, OutlineDiagnostic } from '@openmaic/generation';

import {
  FACT_NOT_TAUGHT,
  factGapsInPlan,
  type BookFact,
} from '@/lib/server/teaching-package/book-fact-coverage';
import {
  cleanBookFactLine,
  FACT_AMEND_MAX_POINTS,
  FACT_GROUPS_MAX_PER_ROUND,
  repairFactGaps,
  V13_MAX_VISIBLE_KEY_POINTS,
} from '@/lib/server/teaching-package/book-fact-repair';
import {
  factGroupsOf,
  factSlidesOfOutlines,
} from '@/lib/server/teaching-package/book-fact-coverage';
import { normalizeGuideText } from '@/lib/server/teaching-package/guide-answer-compare';
import {
  teacherParityBook,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import type { BookCoverageRepairContext } from '@/lib/server/teaching-package/book-coverage-repair';
import type {
  PlanInsertedSlideInput,
  PlanInsertedSlideResult,
} from '@/lib/server/teaching-package/plan-inserted-slide';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  KafuoBookStructureUnit,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

interface Lesson309 {
  rules: KafuoBookStructure['rules'];
  units: KafuoBookStructureUnit[];
  objectives: LearningObjectiveRef[];
  texts: Record<string, string>;
}

const lesson = (): Lesson309 =>
  JSON.parse(
    readFileSync(
      join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
      'utf8',
    ),
  ) as Lesson309;

const V12 = { key: 'g5', version: 'g5.v12' } as const;

// g5.v11/v12 flow: the opener, then each objective's slides and its quiz.
const FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_opener', instructions: 'cover' },
  { stage: 'outcome_visual_explanations', instructions: 'O1' },
  { stage: 'outcome_check_understanding', instructions: 'Q1' },
  { stage: 'outcome_visual_explanations', instructions: 'O2' },
  { stage: 'outcome_check_understanding', instructions: 'Q2' },
  { stage: 'outcome_visual_explanations', instructions: 'O3' },
  { stage: 'outcome_check_understanding', instructions: 'Q3' },
] as TeachingFlowEntry[];

const BLOCK_OF: Record<string, number> = { '5688': 1, '5691': 3, '5693': 3, '5695': 5 };

const slide = (id: string, title: string, keyPoints: string[], cited: string[]): SceneOutline =>
  ({
    id,
    type: 'slide',
    slideType: 'content',
    contentRole: 'explanation',
    title,
    keyPoints,
    description: '',
    sourceContentUnitIds: cited,
    teachingStage: { key: 'outcome_visual_explanations', flowIndex: BLOCK_OF[cited[0]!] ?? 1 },
  }) as SceneOutline;

/** What a fact is called in the hand check: a definition by its term, else its text. */
const label = (fact: BookFact): string =>
  fact.kind === 'definition' ? fact.text.slice(0, fact.text.indexOf(':') + 1) : fact.text;

interface PlanCall {
  instruction: string;
  outlineId: string;
  order: number;
  unitIds: readonly string[];
}

/**
 * The insert planner as a test double: it answers the role its instruction names and
 * writes the facts the instruction lists into the slide's key points, as a model told to
 * does. Every call is recorded.
 */
function plannerDouble(options: { fail?: boolean; oddRole?: boolean } = {}) {
  const calls: PlanCall[] = [];
  const plan = async (input: PlanInsertedSlideInput): Promise<PlanInsertedSlideResult> => {
    calls.push({
      instruction: input.instruction,
      outlineId: input.outlineId,
      order: input.order,
      unitIds: [...input.unitIds],
    });
    if (options.fail)
      return { ok: false, code: 'SCENE_CONTENT_GENERATION_FAILED', message: 'no plan', calls: 1 };
    const facts = [...input.instruction.matchAll(/«([^»]+)»/gu)].map((match) => match[1]!);
    return {
      ok: true,
      repairs: [],
      calls: 1,
      outline: {
        ...slide(input.outlineId, `قياس الأوزون (${input.outlineId})`, facts, [...input.unitIds]),
        order: input.order,
        teachingStage: { ...input.teachingStage },
        contentRole: options.oddRole ? 'example' : 'explanation',
      } as SceneOutline,
    };
  };
  return { calls, plan };
}

/** The repair's inputs on lesson 309: the book as a g5.v12 run reads it, and its units. */
function setup(
  plan: BookCoverageRepairContext['plan'],
  diagnose?: (outlines: SceneOutline[]) => {
    outlines: SceneOutline[];
    blocking: OutlineDiagnostic[];
  },
): { book: CoverageBookStructure; texts: Map<string, string>; context: BookCoverageRepairContext } {
  const { rules, units, texts } = lesson();
  const book = teacherParityBook(
    {
      templateVersionId: '7',
      rules,
      units: units.map((unit) =>
        unit.partIndex !== undefined ? { ...unit, required: true } : unit,
      ),
    },
    V12,
    undefined,
  )!;
  const unitTexts = new Map(Object.entries(texts));
  const plannerUnits = units.map((unit, order) => ({
    id: String(unit.contentUnitId),
    order,
    role: 'CONCEPT_EXPLANATION',
    subtype: unit.kind,
    title: null,
    text: texts[unit.contentUnitId] ?? '',
  }));
  const context: BookCoverageRepairContext = {
    book,
    flow: FLOW,
    units: plannerUnits,
    skillOptions: null,
    language: 'ar',
    languageDirective: 'Arabic',
    visuals: [],
    diagnose:
      diagnose ??
      ((outlines) => ({
        outlines: outlines.map((outline, index) => ({ ...outline, order: index + 1 })),
        blocking: [],
      })),
    plan,
  };
  return { book, texts: unitTexts, context };
}

const aiCall: AICallFn = async () => {
  throw new Error('the fact repair makes no model call of its own');
};

const FORMATION = slide(
  's1',
  'تكوُّن الأوزون',
  [
    'يتعرض غاز الأكسجين O₂ للأشعة فوق البنفسجية في الأجزاء العليا من الستراتوسفير',
    'تتحلل جزيئاته إلى ذرات منفردة O',
    'تتفاعل مع جزيئات غاز الأكسجين O₂ ليتكون غاز الأوزون O₃',
  ],
  ['5693'],
);

describe('F-W2 repair, lesson 309: one round, then the facts are in the key points', () => {
  it('a plan whose only slide on 5693 is about how ozone forms', async () => {
    const double = plannerDouble();
    const { book, texts, context } = setup(double.plan);
    const gaps = factGapsInPlan([FORMATION], book, texts);
    expect(gaps.filter((gap) => gap.unitId === '5693').map((gap) => gap.code)).toContain(
      FACT_NOT_TAUGHT,
    );
    const repaired = await repairFactGaps([FORMATION], gaps, aiCall, context, texts);
    // One round: the planner is asked once for each paragraph group with no slide of its
    // own (the formation group has one), never for a group that has.
    expect(double.calls).toHaveLength(6);
    expect(double.calls.every((call) => call.unitIds.join() === '5693')).toBe(true);
    // It is told the paragraph, and the facts the key points must name.
    const dobson = double.calls.find((call) => call.instruction.includes('«دوبسون»'))!;
    expect(dobson.instruction).toContain('teaches paragraph 3 of content unit 5693');
    expect(dobson.instruction).toContain('Its key points must name these printed facts:');
    for (const fact of [
      'دوبسون',
      '300 دوبسون (DU)',
      'أجهزة موجودة على الأرض',
      'بالونات',
      'أقمار اصطناعية',
      'صواريخ',
    ]) {
      expect(dobson.instruction).toContain(`«${fact}»`);
    }
    expect(dobson.instruction).toContain('never invent a fact it does not print');
    expect(
      double.calls.find((call) => call.instruction.includes('«مطياف بريور»'))!.instruction,
    ).toContain('teaches paragraph 4 of content unit 5693');
    // Each new slide goes right after the slide that teaches the unit, in book order.
    expect(double.calls.map((call) => call.order)).toEqual([2, 2, 2, 2, 2, 2]);
    expect(new Set(double.calls.map((call) => call.outlineId)).size).toBe(6);

    // After the repair the facts are in the key points.
    expect(repaired).toMatchObject({ amended: 0, inserted: 6, toPlan: 6 });
    expect(repaired.blocking).toEqual([]);
    expect(
      factGapsInPlan(repaired.outlines, book, texts).filter((gap) => gap.unitId === '5693'),
    ).toEqual([]);
    const inserted = repaired.outlines.filter((outline) => outline.id !== 's1');
    expect(inserted).toHaveLength(6);
    expect(inserted.every((outline) => outline.sourceContentUnitIds?.join() === '5693')).toBe(true);
    expect(repaired.outlines.findIndex((outline) => outline.id === 's1')).toBe(0);
    // The formation slide is not touched: no sentence is added to a slide that teaches its
    // own paragraph.
    // (read as the diagnosis numbers it)
    expect(repaired.outlines[0]).toEqual({ ...FORMATION, order: 1 });
    // Never mutated its input.
    expect(FORMATION.keyPoints).toHaveLength(3);
  });

  it('a slide that teaches the paragraph gains the book’s own sentence of each missing fact', async () => {
    const double = plannerDouble();
    const { book, texts, context } = setup(double.plan);
    const comfort = slide(
      'c1',
      'لماذا ندرس الكيمياء؟',
      [
        'المادة كل شيء له كتلة ويشغل حيزًا',
        'وتوفر دراستها الكثير من الراحة للناس، ومن ذلك استعمالها',
      ],
      ['5688'],
    );
    // The paragraph of the uses (its third), whose slide this is.
    const gaps = factGapsInPlan([comfort], book, texts).filter(
      (gap) => gap.unitId === '5688' && gap.groupIndex === 2,
    );
    expect(gaps.map((gap) => label(gap.fact))).toEqual(
      expect.arrayContaining(['الرفاهية', 'التبريد', 'الثلاجات', 'المكيفات', 'الكريمات']),
    );
    const repaired = await repairFactGaps([comfort], gaps, aiCall, context, texts);
    // The paragraph has its slide: nothing is inserted, the planner is not asked.
    expect(double.calls).toHaveLength(0);
    expect(repaired.inserted).toBe(0);
    expect(repaired.amended).toBeLessThanOrEqual(FACT_AMEND_MAX_POINTS);
    expect(repaired.amended).toBe(3);
    const keyPoints = repaired.outlines[0]!.keyPoints!;
    // The book's sentences, verbatim, after the planner's own points.
    expect(keyPoints.slice(0, 2)).toEqual(comfort.keyPoints);
    expect(keyPoints.slice(2)).toEqual([
      'وتوفر دراستها الكثير من الراحة والرفاهية للناس.',
      'ومن ذلك استعمالها في التبريد، كما في الثلاجات التي تستعمل في حفظ الأطعمة من التلف، والمكيفات في المنازل والمدارس وأماكن العمل.',
      'كما تُعنى الكيمياء بصناعة الكريمات التي تستعمل في الوقاية من بعض أشعة الشمس الضارة.',
    ]);
    // One sentence once, however many facts it prints.
    expect(new Set(keyPoints.slice(2)).size).toBe(3);
    // A figure caption with facts of its own has no slide here: it is left for the insert
    // path, not amended onto this one.
    expect(
      factGapsInPlan(repaired.outlines, book, texts)
        .filter((gap) => gap.unitId === '5688')
        .map((gap) => label(gap.fact)),
    ).toEqual(['وحدات بنائية', 'الأجسام', 'الأشياء المحيطة بنا']);
    expect(
      factGapsInPlan(repaired.outlines, book, texts).filter(
        (gap) => gap.unitId === '5688' && gap.groupIndex === 2,
      ),
    ).toEqual([]);
  });

  it('what one slide can gain in a round is capped; the rest is left for the reviewer', async () => {
    const double = plannerDouble();
    const { book, texts, context } = setup(double.plan);
    // The Dobson paragraph has a slide that says nothing of its facts but the scientist.
    const thin = slide(
      't1',
      'قياس الأوزون',
      ['بدأ العالم دوبسون قياس كمية غاز الأوزون في الغلاف الجوي'],
      ['5693'],
    );
    const gaps = factGapsInPlan([thin], book, texts).filter(
      (gap) => gap.unitId === '5693' && gap.groupIndex === 2,
    );
    expect(gaps.length).toBeGreaterThan(0);
    const repaired = await repairFactGaps([thin], gaps, aiCall, context, texts);
    expect(repaired.amended).toBe(FACT_AMEND_MAX_POINTS);
    expect(repaired.outlines[0]!.keyPoints!.slice(1)).toHaveLength(FACT_AMEND_MAX_POINTS);
  });

  it('the planner failing: the parity fallback builds the paragraph’s slide from the book', async () => {
    const double = plannerDouble({ fail: true });
    const { book, texts, context } = setup(double.plan);
    const gaps = factGapsInPlan([FORMATION], book, texts);
    const repaired = await repairFactGaps([FORMATION], gaps, aiCall, context, texts);
    // Asked once per group with no slide, and never again.
    expect(double.calls).toHaveLength(6);
    // The book's own lines are the slide's key points, so the facts are on the plan.
    expect(repaired.inserted).toBeGreaterThan(0);
    expect(
      factGapsInPlan(repaired.outlines, book, texts).filter((gap) => gap.unitId === '5693').length,
    ).toBeLessThan(gaps.filter((gap) => gap.unitId === '5693').length);
  });

  it('a repair whose plan fails a gate is handed back with what it fails, for the runner to roll back', async () => {
    const double = plannerDouble();
    const diagnose = (
      outlines: SceneOutline[],
    ): { outlines: SceneOutline[]; blocking: OutlineDiagnostic[] } => ({
      outlines: outlines.map((outline, index) => ({ ...outline, order: index + 1 })),
      blocking:
        outlines.length > 1
          ? [
              {
                code: 'SLIDE_OUT_OF_BOOK_ORDER',
                disposition: 'admin_correctable',
                field: 'order',
                message: 'a slide sits outside its block',
              },
            ]
          : [],
    });
    const { book, texts, context } = setup(double.plan, diagnose);
    const repaired = await repairFactGaps(
      [FORMATION],
      factGapsInPlan([FORMATION], book, texts),
      aiCall,
      context,
      texts,
    );
    expect(repaired.inserted).toBe(6);
    expect(repaired.blocking.map((issue) => issue.code)).toEqual(['SLIDE_OUT_OF_BOOK_ORDER']);
  });

  it('nothing to repair: no call, the plan as it was', async () => {
    const double = plannerDouble();
    const { book, texts, context } = setup(double.plan);
    const repaired = await repairFactGaps([FORMATION], [], aiCall, context, texts);
    expect(double.calls).toHaveLength(0);
    expect(repaired).toEqual({
      outlines: [FORMATION],
      blocking: [],
      amended: 0,
      inserted: 0,
      toPlan: 0,
    });
  });
});

describe('review fixes on the plan-stage repair (lesson 309)', () => {
  it('review H2: when the insert planner fails, each paragraph’s fallback slide is built from its own lines — never the whole unit once per group', async () => {
    const double = plannerDouble({ fail: true });
    const { book, texts, context } = setup(double.plan);
    const text = texts.get('5693')!;
    const repaired = await repairFactGaps(
      [FORMATION],
      factGapsInPlan([FORMATION], book, texts),
      aiCall,
      context,
      texts,
    );
    const inserted = repaired.outlines.filter((outline) => outline.id !== 's1');
    expect(inserted).toHaveLength(6);
    // Six paragraphs, six different slides: each titled by its own first sentence.
    expect(new Set(inserted.map((outline) => outline.title)).size).toBe(6);
    expect(inserted.every((outline) => outline.title !== 'قياس الأوزون')).toBe(true);
    const groups = factGroupsOf(text).map((group) => normalizeGuideText(group.text));
    // Every slide's lines are the book's own and come from ONE paragraph of the unit; the
    // six paragraphs come in book order.
    const paragraphOf = inserted.map((outline) => {
      const points = (outline.keyPoints ?? []).map((point) => normalizeGuideText(point));
      expect(points.length).toBeGreaterThan(0);
      expect(points.length).toBeLessThanOrEqual(6);
      const owners = groups
        .map((group, index) => ({ group, index }))
        .filter(({ group }) => points.every((point) => group.includes(point)));
      expect(owners).toHaveLength(1);
      return owners[0]!.index;
    });
    expect(paragraphOf).toEqual([1, 2, 3, 4, 5, 6]);
    // No slide prints the whole unit.
    for (const outline of inserted) {
      expect((outline.keyPoints ?? []).join(' ').length).toBeLessThan(text.length / 3);
    }
  });

  it('review M3: an orientation or a check slide is never the slide that gains the book’s sentences', async () => {
    const double = plannerDouble();
    const { book, texts, context } = setup(double.plan);
    // Its words come from the uses paragraph, but it only opens the part.
    const orientation = {
      ...slide('o1', 'هيا نتعرف', ['وتوفر دراستها الكثير من الراحة والرفاهية للناس'], ['5688']),
      contentRole: 'orientation',
    } as SceneOutline;
    const comfort = slide('c1', 'المادة', ['المادة كل شيء له كتلة ويشغل حيزًا'], ['5688']);
    expect(factSlidesOfOutlines([orientation])[0]!.teaches).toBe(false);
    const plan = [orientation, comfort];
    const repaired = await repairFactGaps(
      plan,
      factGapsInPlan(plan, book, texts),
      aiCall,
      context,
      texts,
    );
    // The orientation slide is untouched, and nothing is amended anywhere: the uses
    // paragraph has no teaching slide, so it gets one through the insert path.
    expect(repaired.outlines.find((outline) => outline.id === 'o1')!.keyPoints).toEqual(
      orientation.keyPoints,
    );
    // (The comfort slide, which teaches, may gain a sentence of its own paragraph.)
    expect(repaired.inserted).toBeGreaterThan(0);
    // Each new slide goes after a TEACHING slide citing the unit, never after the opener.
    expect(double.calls.every((call) => call.order >= 2)).toBe(true);
    expect(
      factGapsInPlan(repaired.outlines, book, texts).some(
        (gap) => gap.unitId === '5688' && gap.groupIndex === 2,
      ),
    ).toBe(false);
  });

  it('review M8: a round hands the insert planner at most eight paragraph groups; the rest are left for the reviewer', async () => {
    const double = plannerDouble();
    const { book, texts, context } = setup(double.plan);
    // A slide a unit, on four units: their other paragraphs have no slide.
    const plan = [
      FORMATION,
      slide('t1', 'الأشعة فوق البنفسجية', ['توجد طبقة الأوزون في الستراتوسفير'], ['5691']),
      slide('t2', 'مركبات الكلوروفلوروكربون', ['طوّرت مركبات جديدة'], ['5695']),
      slide('t3', 'بيانات الجدول', ['يبين الجدول كميات'], ['5697']),
    ];
    const gaps = factGapsInPlan(plan, book, texts);
    expect(gaps.length).toBeGreaterThan(FACT_GROUPS_MAX_PER_ROUND);
    const repaired = await repairFactGaps(plan, gaps, aiCall, context, texts);
    expect(double.calls).toHaveLength(FACT_GROUPS_MAX_PER_ROUND);
    expect(repaired.toPlan).toBe(FACT_GROUPS_MAX_PER_ROUND);
    // The planner is asked for the first groups in book order (unit 5691 before 5693).
    expect(double.calls[0]!.unitIds).toEqual(['5691']);
    // What the round could not take is still missing: the record the runner keeps.
    expect(factGapsInPlan(repaired.outlines, book, texts).length).toBeGreaterThan(0);
  });

  it('P2 (g5.v13): lesson-187 unit 6810 puts measuring tools, DU, and مطياف بريور into narrationPoints, avoids duplicates, strips captions/headings, caps keyPoints at 6, and passes coverage', async () => {
    const unit6810Text =
      'طبقة الأوزون The Ozone Layer إن التعرض الزائد للأشعة فوق البنفسجية يضر بالكائنات الحية. ' +
      'الشكل 3-1 الأشعة فوق البنفسجية الصادرة عن الشمس تمتص منها طبقة الأوزون نحو 90% على ارتفاع 10–50 km. ' +
      'وتقاس كمية غاز الأوزون بوحدة دوبسون (DU) التي وضعها العالم دوبسون، والكمية الطبيعية 300 دوبسون (DU)، وتنخفض في ثقب الأوزون إلى 125–200 DU عن طريق أجهزة موجودة على الأرض، أو بالونات، أو أقمار اصطناعية، أو صواريخ، باستخدام جهاز مطياف بريور.';
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6810',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 0,
        },
      ],
      bookPartPlacement: true,
      lessonBudget: true,
    };
    const texts = new Map([['6810', unit6810Text]]);
    const existingSlide: SceneOutline = {
      id: 'scene_6',
      type: 'slide',
      order: 1,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'قياس كمية غاز الأوزون',
      description: 'قياس الأوزون',
      keyPoints: [
        'الأوزون يمتص الأشعة فوق البنفسجية',
        'الكمية الطبيعية لغاز الأوزون ثلاثمئة دوبسون',
        'العالم دوبسون وضع وحدة قياس الأوزون',
        'تنخفض في ثقب الأوزون إلى 125–200 DU',
      ],
      sourceContentUnitIds: ['6810'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
      visualPlan: { mode: 'omitted', omissionReason: 'Text explanation only.' },
    };
    const ctx: BookCoverageRepairContext = {
      book: v13Book,
      flow: FLOW,
      visuals: [],
      units: [
        {
          id: '6810',
          order: 0,
          role: 'concept',
          title: 'تكوّن الأوزون وقياسه',
          text: unit6810Text,
        },
      ],
      language: 'ar',
      languageDirective: '',
      skillOptions: null,
      diagnose: (outlines: SceneOutline[]) => ({ outlines, blocking: [] }),
    };

    const gaps = factGapsInPlan([existingSlide], v13Book, texts, { includeNarrationPoints: true });
    expect(gaps.length).toBeGreaterThan(0);

    const repaired = await repairFactGaps([existingSlide], gaps, aiCall, ctx, texts);
    const updated = repaired.outlines[0]!;
    const kp: string[] = updated.keyPoints ?? [];
    const np: string[] =
      (updated as SceneOutline & { narrationPoints?: string[] }).narrationPoints ?? [];

    // Visible keyPoints stay <= 6.
    expect(kp.length).toBeLessThanOrEqual(V13_MAX_VISIBLE_KEY_POINTS);
    // Measuring tools / DU / مطياف بريور go to narrationPoints (not crowding keyPoints).
    const allNp = np.join(' | ');
    expect(allNp).toContain('مطياف بريور');
    expect(allNp).toMatch(/أجهزة موجودة على الأرض|بالونات|أقمار اصطناعية|صواريخ/);
    // No raw figure caption or English heading pasted into keyPoints or narrationPoints.
    const allPoints = [...kp, ...np].join('\n');
    expect(allPoints).not.toContain('الشكل 3-1');
    expect(allPoints).not.toContain('The Ozone Layer');
    // No duplicate Dobson / 300 DU / 125–200 DU lines added (300 matched «ثلاثمئة» via W1).
    expect(kp.filter((p: string) => p.includes('300'))).toHaveLength(0);
    expect(np.filter((p: string) => p.includes('300'))).toHaveLength(0);
    expect(kp.filter((p: string) => p.includes('125–200'))).toHaveLength(1);
    expect(np.filter((p: string) => p.includes('125–200'))).toHaveLength(0);
    // Plan coverage gate still passes after the move (counts keyPoints + narrationPoints).
    expect(
      factGapsInPlan(repaired.outlines, v13Book, texts, { includeNarrationPoints: true }),
    ).toEqual([]);

    // Sanity check on cleanBookFactLine for raw captions, English headings, and leading connectors.
    expect(cleanBookFactLine('الشكل 3-1 The Ozone Layer حيث وتقاس كمية الأوزون')).toBe(
      'تقاس كمية الأوزون',
    );
  });

  it('P2 (g5.v13): required-visible fact exceeding 6 keyPoints moves to narrationPoints with a plan warning; v12 stays unchanged', async () => {
    const unitText =
      'تعرف طبقة الأوزون بأنها طبقة غازية في الستراتوسفير تحمي الأرض من الأشعة فوق البنفسجية الضارة، وتقاس كميتها بواسطة جهاز مطياف بريور الذي يرصد التغيرات الموسمية بدقة عالية في الغلاف الجوي العلوي للأرض على ارتفاعات شاهقة فوق القطب الجنوبي.';
    const texts = new Map([['6811', unitText]]);
    const sixPoints = [
      'طبقة الأوزون توجد في الستراتوسفير',
      'تحمي الأرض من الأشعة الضارة',
      'نقطة 3',
      'نقطة 4',
      'نقطة 5',
      'نقطة 6',
    ];
    const baseSlide: SceneOutline = {
      id: 'scene_4',
      type: 'slide',
      order: 1,
      slideType: 'content',
      contentRole: 'explanation',
      title: 'طبقة الأوزون',
      description: 'شرح',
      keyPoints: [...sixPoints],
      sourceContentUnitIds: ['6811'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
    };
    const quiz: SceneOutline = {
      id: 'quiz_1',
      type: 'quiz',
      order: 2,
      title: 'اختبار',
      description: 'quiz',
      keyPoints: [],
      sourceContentUnitIds: ['6811'],
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    };

    // v13: slide already has 6 keyPoints -> quiz-cited fact moves to narrationPoints + warning.
    const v13Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6811',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 0,
        },
      ],
      bookPartPlacement: true,
      lessonBudget: true,
    };
    const v13Gaps = factGapsInPlan([baseSlide, quiz], v13Book, texts, {
      includeNarrationPoints: true,
    });
    const v13Repaired = await repairFactGaps(
      [baseSlide, quiz],
      v13Gaps,
      aiCall,
      {
        book: v13Book,
        flow: FLOW,
        visuals: [],
        units: [{ id: '6811', order: 0, role: 'concept', title: 'طبقة الأوزون', text: unitText }],
        language: 'ar',
        languageDirective: '',
        skillOptions: null,
        diagnose: (outlines: SceneOutline[]) => ({ outlines, blocking: [] }),
      },
      texts,
    );
    expect(v13Repaired.outlines[0]!.keyPoints).toHaveLength(V13_MAX_VISIBLE_KEY_POINTS);
    expect(
      (
        (v13Repaired.outlines[0]! as SceneOutline & { narrationPoints?: string[] })
          .narrationPoints ?? []
      ).length,
    ).toBeGreaterThan(0);
    expect(v13Repaired.warnings?.some((w) => w.code === 'VISIBLE_KEY_POINTS_CAP_REACHED')).toBe(
      true,
    );
    expect(
      factGapsInPlan(v13Repaired.outlines, v13Book, texts, { includeNarrationPoints: true }),
    ).toEqual([]);

    // v12: unchanged behaviour (pastes sentence into keyPoints, no narrationPoints, no warnings).
    const v12Book: CoverageBookStructure = {
      templateVersionId: 'tv-1',
      rules: [],
      units: [
        {
          contentUnitId: '6811',
          kind: 'concept',
          element: 'key_concept',
          required: true,
          partIndex: 0,
        },
      ],
      bookPartPlacement: true,
    };
    const v12Gaps = factGapsInPlan([baseSlide], v12Book, texts);
    const v12Repaired = await repairFactGaps(
      [baseSlide],
      v12Gaps,
      aiCall,
      {
        book: v12Book,
        flow: FLOW,
        visuals: [],
        units: [{ id: '6811', order: 0, role: 'concept', title: 'طبقة الأوزون', text: unitText }],
        language: 'ar',
        languageDirective: '',
        skillOptions: null,
        diagnose: (outlines: SceneOutline[]) => ({ outlines, blocking: [] }),
      },
      texts,
    );
    expect((v12Repaired.outlines[0]!.keyPoints ?? []).length).toBeGreaterThan(6);
    expect(
      (v12Repaired.outlines[0]! as SceneOutline & { narrationPoints?: string[] }).narrationPoints,
    ).toBeUndefined();
    expect(v12Repaired.warnings).toBeUndefined();
  });
});
