/**
 * L3 correction B1 (GT-05, 7 Dec 2026), g5.v16 only: an in-slide activity is scored against a
 * teacher-guide item only when its prompt asks THAT item's task.
 *
 * Before B1 a prompt that cited the item's label verified whatever it asked next, so a
 * question with changed numbers, another question, or the neighbouring item of the same book
 * unit inherited the cited item's approved answer; and the generation gate let a neighbouring
 * item of the same unit stand in for a required assessment when the two shared topic words.
 *
 * The guide items here are read through the real builders — `guideAnswerContextOf`,
 * `guideAnswerGuardFor`, `activityGateFor` at generation and `sceneBindableGuideItemsOf` at
 * grade time — so the question text each side reads is the product's, not a literal.
 * Synthetic data; no model, provider or database call.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import type { SceneOutline } from '@openmaic/generation';

import {
  activityGateFor,
  requiredAssessmentObligationsOf,
  unsatisfiedRequiredObligations,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import {
  guideAnswerContextOf,
  guideAnswerGuardFor,
} from '@/lib/server/teaching-package/guide-answer-context';
import {
  gradeActivityInScenes,
  sceneBindableGuideItemsOf,
} from '@/lib/server/teaching-package/learner-activity';

const V16 = { key: 'g5', version: 'g5.v16' };

type Key = Record<string, unknown>;

interface SubjectCase {
  subject: 'MATH' | 'PHYSICS' | 'CHEMISTRY' | 'BIOLOGY';
  unitId: string;
  /** The book unit as the run's prompt unit text prints it: items 1A, 1B (and 1C). */
  unitText: string;
  guide: Array<{ label: string; answer: Record<string, unknown> }>;
  inputType: string;
  /** 1A's approved answer as an activity key, and a learner's right and wrong responses. */
  keyA: Key;
  rightA: string;
  wrongA: string;
  /** 1B's approved answer as a key, and a learner's right response to 1B. */
  keyB: Key;
  rightB: string;
  /** Cited prompts for 1A that keep its task: a paraphrase, and the book's own wording. */
  paraphraseA: string;
  restatedA: string;
  /** Cited as 1A, but asking something else. */
  changedNumbersA: string | null;
  differentTaskA: string;
  /** Cited as 1A, but asking the neighbouring item 1B. */
  siblingAsA: string;
  /** A faithful cited prompt for 1B. */
  promptB: string;
}

const CASES: SubjectCase[] = [
  {
    subject: 'MATH',
    unitId: 'u-math',
    unitText: [
      '1A) أوجد طول ضلع المربع الذي محيطه 48 سم.',
      '1B) أوجد محيط المربع الذي طول ضلعه 5 سم.',
      '1C) أوجد طول ضلع المثلث المتطابق الأضلاع الذي محيطه 36 سم.',
    ].join('\n'),
    guide: [
      { label: '1A', answer: { type: 'number', value: 12, unit: 'سم' } },
      { label: '1B', answer: { type: 'number', value: 20, unit: 'سم' } },
      { label: '1C', answer: { type: 'number', value: 12, unit: 'سم' } },
    ],
    inputType: 'numeric',
    keyA: { kind: 'numeric', value: '12', unit: 'سم' },
    rightA: '12 سم',
    wrongA: '20 سم',
    keyB: { kind: 'numeric', value: '20', unit: 'سم' },
    rightB: '20 سم',
    paraphraseA: 'حل السؤال 1A: ما طول ضلع المربع إذا كان محيطه 48 سم؟',
    restatedA: 'السؤال 1A: أوجد طول ضلع المربع الذي محيطه 48 سم.',
    changedNumbersA: 'السؤال 1A: أوجد طول ضلع المربع الذي محيطه 60 سم.',
    differentTaskA: 'السؤال 1A: ما مساحة الدائرة التي نصف قطرها معلوم؟',
    siblingAsA: 'السؤال 1A: أوجد محيط المربع الذي طول ضلعه 5 سم.',
    promptB: 'حل السؤال 1B: ما محيط المربع الذي طول ضلعه 5 سم؟',
  },
  {
    subject: 'PHYSICS',
    unitId: 'u-physics',
    unitText: [
      '1A) احسب السرعة المتوسطة لسيارة قطعت مسافة 120 مترا خلال زمن 8 ثوان.',
      '1B) احسب المسافة التي تقطعها سيارة تتحرك بسرعة 25 خلال زمن 6 ثوان.',
    ].join('\n'),
    guide: [
      { label: '1A', answer: { type: 'number', value: 15 } },
      { label: '1B', answer: { type: 'number', value: 150 } },
    ],
    inputType: 'numeric',
    keyA: { kind: 'numeric', value: '15' },
    rightA: '15',
    wrongA: '150',
    keyB: { kind: 'numeric', value: '150' },
    rightB: '150',
    paraphraseA: 'في السؤال 1A: ما السرعة المتوسطة لسيارة قطعت 120 مترا خلال 8 ثوان؟',
    restatedA: 'السؤال 1A: احسب السرعة المتوسطة لسيارة قطعت مسافة 120 مترا خلال زمن 8 ثوان.',
    changedNumbersA: 'السؤال 1A: احسب السرعة المتوسطة لسيارة قطعت مسافة 200 متر خلال زمن 10 ثوان.',
    differentTaskA: 'السؤال 1A: ما تسارع الصاروخ عند الإقلاع؟',
    siblingAsA: 'السؤال 1A: احسب المسافة التي تقطعها سيارة تتحرك بسرعة 25 خلال زمن 6 ثوان.',
    promptB: 'حل السؤال 1B: ما المسافة التي تقطعها سيارة تتحرك بسرعة 25 خلال زمن 6 ثوان؟',
  },
  {
    subject: 'CHEMISTRY',
    unitId: 'u-chemistry',
    unitText: [
      '1A) احسب عدد المولات في عينة من الماء كتلتها 36 غراما.',
      '1B) احسب كتلة عينة من الماء تحتوي على 3 مولات.',
    ].join('\n'),
    guide: [
      { label: '1A', answer: { type: 'number', value: 2 } },
      { label: '1B', answer: { type: 'number', value: 54 } },
    ],
    inputType: 'numeric',
    keyA: { kind: 'numeric', value: '2' },
    rightA: '2',
    wrongA: '54',
    keyB: { kind: 'numeric', value: '54' },
    rightB: '54',
    paraphraseA: 'حل السؤال 1A: كم عدد المولات في عينة ماء كتلتها 36 غراما؟',
    restatedA: 'السؤال 1A: احسب عدد المولات في عينة من الماء كتلتها 36 غراما.',
    changedNumbersA: 'السؤال 1A: احسب عدد المولات في عينة من الماء كتلتها 90 غراما.',
    differentTaskA: 'السؤال 1A: ما درجة غليان الإيثانول عند الضغط الجوي؟',
    siblingAsA: 'السؤال 1A: احسب كتلة عينة من الماء تحتوي على 3 مولات.',
    promptB: 'حل السؤال 1B: ما كتلة عينة من الماء تحتوي على 3 مولات؟',
  },
  {
    subject: 'BIOLOGY',
    unitId: 'u-biology',
    unitText: [
      '1A) ما اسم العضية المسؤولة عن إنتاج الطاقة في الخلية؟',
      '1B) ما اسم العضية المسؤولة عن عملية البناء الضوئي في الخلية النباتية؟',
    ].join('\n'),
    guide: [
      { label: '1A', answer: { type: 'text', value: 'الميتوكندريا' } },
      { label: '1B', answer: { type: 'text', value: 'البلاستيدات الخضراء' } },
    ],
    inputType: 'free_text',
    keyA: { kind: 'text', accepted: ['الميتوكندريا'] },
    rightA: 'الميتوكندريا',
    wrongA: 'البلاستيدات الخضراء',
    keyB: { kind: 'text', accepted: ['البلاستيدات الخضراء'] },
    rightB: 'البلاستيدات الخضراء',
    paraphraseA: 'حل السؤال 1A: ما العضية المسؤولة عن إنتاج الطاقة في الخلية؟',
    restatedA: 'السؤال 1A: ما اسم العضية المسؤولة عن إنتاج الطاقة في الخلية؟',
    changedNumbersA: null,
    differentTaskA: 'السؤال 1A: ما وظيفة الكلية في جسم الإنسان؟',
    siblingAsA: 'السؤال 1A: ما اسم العضية المسؤولة عن عملية البناء الضوئي في الخلية النباتية؟',
    promptB: 'حل السؤال 1B: ما العضية المسؤولة عن عملية البناء الضوئي في الخلية النباتية؟',
  },
];

/** One subject's real guide context, generation gate and grade-time evidence. */
function world(c: SubjectCase) {
  const outline = {
    id: `o-${c.subject}`,
    type: 'slide',
    title: 'تطبيق مستقل',
    description: 'تطبيق مستقل من الكتاب',
    keyPoints: ['تطبيق'],
    order: 1,
    slideType: 'content',
    contentRole: 'check_understanding',
    sourceContentUnitIds: [c.unitId],
  } as unknown as SceneOutline;
  const snapshot = {
    bookStructure: {
      templateVersionId: '3',
      rules: [],
      units: [
        {
          contentUnitId: c.unitId,
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it' as const,
          required: true,
          partIndex: 1,
        },
      ],
    },
    teacherGuide: {
      guideId: `tg-${c.subject}`,
      items: c.guide.map((item) => ({
        contentUnitId: c.unitId,
        label: item.label,
        status: 'approved',
        answer: item.answer,
      })),
    },
  };
  const units = [{ unitId: c.unitId, normalizedText: c.unitText }];
  const context = guideAnswerContextOf({
    teachingModel: V16,
    snapshot: snapshot as never,
    units: units as never,
    language: 'ar',
  })!;
  const gate = activityGateFor(V16, c.subject, guideAnswerGuardFor(context, [outline]), outline)!;
  const sceneOf = (actions: unknown[]) => ({
    id: 's1',
    outlineId: outline.id,
    title: 'تطبيق مستقل',
    type: 'slide',
    content: { type: 'slide' },
    sourceContentUnitIds: [c.unitId],
    actions,
  });
  /** The guide items the learner grading route reads for this scene (the real builder). */
  const runtimeItems = (): BindableGuideItem[] =>
    sceneBindableGuideItemsOf({
      teachingModel: V16,
      guideSource: { snapshot, units } as never,
      language: 'ar',
      outlines: [outline],
      scene: { id: 's1', outlineId: outline.id, sourceContentUnitIds: [c.unitId] } as never,
    }) ?? [];
  const grade = (activity: Record<string, unknown>, response: string) =>
    gradeActivityInScenes(
      [sceneOf([activity])] as never,
      's1',
      String(activity.id),
      response,
      false,
      {},
      { guideItems: runtimeItems() },
      { subjectCode: c.subject },
    ).result.status;
  return { gate, grade, runtimeItems };
}

const activityOf = (
  c: SubjectCase,
  id: string,
  label: '1A' | '1B',
  prompt: string,
  key: Key,
): Record<string, unknown> => ({
  id,
  type: 'activity',
  pattern: 'independent_application',
  prompt,
  inputType: c.inputType,
  evaluation: 'deterministic',
  key,
  authority: { source: 'guide_item', item: label },
});

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe.each(CASES)('B1 task binding — $subject', (c) => {
  const { gate, grade, runtimeItems } = world(c);
  const items = gate.bindableItems ?? [];
  const verifies = (activity: Record<string, unknown>) =>
    verifyActivityBinding(activity as never, items) !== null;
  const forA = (prompt: string) => activityOf(c, 'act-a', '1A', prompt, c.keyA);

  it('control: the real builders give 1A and 1B their own book question text', () => {
    const a = items.find((item) => item.display === '1A');
    const b = items.find((item) => item.display === '1B');
    expect(a?.questionText ?? '').not.toBe('');
    expect(b?.questionText ?? '').not.toBe('');
    expect(a?.questionText).not.toBe(b?.questionText);
    expect(a?.ownQuestion).toBeUndefined();
  });

  it('test 4: a cited paraphrase, the book wording and a plain reference keep the binding', () => {
    for (const prompt of [c.paraphraseA, c.restatedA, 'حل السؤال 1A', 'السؤال 1A: اكتب إجابتك']) {
      expect(verifies(forA(prompt)), prompt).toBe(true);
      expect(gate.check([clone(forA(prompt))] as unknown as Action[]), prompt).toEqual([]);
    }
  });

  // Not applicable where the subject's item carries no numerical value (reported as skipped,
  // never as a pass).
  it.skipIf(c.changedNumbersA === null)(
    'test 1: a question with changed numerical values cannot inherit the answer',
    () => {
      const changed = forA(c.changedNumbersA ?? '');
      expect(verifies(changed)).toBe(false);
      expect(gate.check([clone(changed)] as unknown as Action[]).length).toBeGreaterThan(0);
      expect(grade(changed, c.rightA)).toBe('not_gradable');
    },
  );

  it('test 2: a different question under the same citation is refused', () => {
    const different = forA(c.differentTaskA);
    expect(verifies(different)).toBe(false);
    expect(gate.check([clone(different)] as unknown as Action[]).length).toBeGreaterThan(0);
    expect(grade(different, c.rightA)).toBe('not_gradable');
  });

  it('test 3: the neighbouring item of the same unit cannot take the intended binding', () => {
    // Its question under 1A's label, keyed with 1A's approved answer.
    const sibling = forA(c.siblingAsA);
    expect(verifies(sibling)).toBe(false);
    expect(gate.check([clone(sibling)] as unknown as Action[]).length).toBeGreaterThan(0);
    expect(grade(sibling, c.rightA)).toBe('not_gradable');
    // And as a stand-in for a required assessment: a VALID 1B activity is not 1A's.
    const a = clone(forA(c.paraphraseA));
    const b = clone(activityOf(c, 'act-b', '1B', c.promptB, c.keyB));
    expect(gate.check([a, b] as unknown as Action[])).toEqual([]);
    const required = requiredAssessmentObligationsOf(
      [a] as unknown as Action[],
      { sourceContentUnitIds: [c.unitId] },
      items,
    );
    expect(required).toHaveLength(1);
    expect(unsatisfiedRequiredObligations(required, [b] as unknown as Action[], [], items)).toEqual(
      required,
    );
    // The intended item itself still answers it.
    expect(unsatisfiedRequiredObligations(required, [a] as unknown as Action[], [], items)).toEqual(
      [],
    );
  });

  it('tests 5 and 6: generation and grading read the same authority', () => {
    const a = clone(forA(c.paraphraseA));
    const b = clone(activityOf(c, 'act-b', '1B', c.promptB, c.keyB));
    // Generation: the gate verifies both and stores each canonical binding.
    expect(gate.check([a, b] as unknown as Action[])).toEqual([]);
    expect(a.authority).toEqual({
      source: 'guide_item',
      unitId: c.unitId,
      number: 1,
      letter: 'A',
    });
    expect(b.authority).toEqual({
      source: 'guide_item',
      unitId: c.unitId,
      number: 1,
      letter: 'B',
    });
    // Grade time: the route's own evidence resolves the stored binding to the same item,
    // with the same question text the gate read.
    for (const [stored, label] of [
      [a, '1A'],
      [b, '1B'],
    ] as const) {
      const atGeneration = verifyActivityBinding(stored as never, items);
      const atRuntime = verifyActivityBinding(stored as never, runtimeItems(), {
        requireBinding: true,
      });
      expect(atRuntime?.binding, label).toEqual(atGeneration?.binding);
      expect(atRuntime?.item?.display, label).toBe(label);
      expect(atRuntime?.item?.questionText, label).toBe(atGeneration?.item?.questionText);
      expect(atRuntime?.item?.answer, label).toEqual(atGeneration?.item?.answer);
    }
    // Each right response is right against its own item's answer, never the neighbour's.
    expect(grade(a, c.rightA)).toBe('correct');
    expect(grade(a, c.wrongA)).toBe('incorrect');
    expect(grade(b, c.rightB)).toBe('correct');
    expect(grade(b, c.rightA)).toBe('incorrect');
    // A stored prompt changed after the gate (an editor, a patch) loses its authority: the
    // learner's answer is not judged against the old item's answer.
    const drifted = { ...a, prompt: c.differentTaskA };
    expect(grade(drifted, c.rightA)).toBe('not_gradable');
  });
});

describe('B1 task binding — a neighbour with the same approved value (Mathematics)', () => {
  const c = CASES[0]!;
  const { gate, grade } = world(c);
  const items = gate.bindableItems ?? [];

  it('1C (also 12 سم) asked under 1A’s label is refused', () => {
    const asC = activityOf(
      c,
      'act-a',
      '1A',
      'السؤال 1A: أوجد طول ضلع المثلث المتطابق الأضلاع الذي محيطه 36 سم.',
      c.keyA,
    );
    expect(verifyActivityBinding(asC as never, items)).toBeNull();
    expect(grade(asC, '12 سم')).toBe('not_gradable');
  });

  it('a valid 1C activity does not answer the required 1A assessment', () => {
    const a = clone(activityOf(c, 'act-a', '1A', c.paraphraseA, c.keyA));
    const third = clone({
      ...activityOf(
        c,
        'act-c',
        '1A',
        'حل السؤال 1C: ما طول ضلع المثلث المتطابق الأضلاع الذي محيطه 36 سم؟',
        c.keyA,
      ),
      authority: { source: 'guide_item', item: '1C' },
    });
    expect(gate.check([a, third] as unknown as Action[])).toEqual([]);
    const required = requiredAssessmentObligationsOf(
      [a] as unknown as Action[],
      { sourceContentUnitIds: [c.unitId] },
      items,
    );
    expect(
      unsatisfiedRequiredObligations(required, [third] as unknown as Action[], [], items),
    ).toEqual(required);
  });
});

describe('B1 task binding — the independent audit’s two probes (literals, as it wrote them)', () => {
  const guide = [
    {
      contentUnitId: 'unit-a',
      number: 1,
      letter: 'A',
      display: '1A',
      questionText: 'Find the side length of the shaded square.',
      answer: { type: 'number', value: 12, unit: 'cm' },
    },
    {
      contentUnitId: 'unit-a',
      number: 1,
      letter: 'B',
      display: '1B',
      questionText: 'Find the perimeter of the shaded square.',
      answer: { type: 'number', value: 48, unit: 'cm' },
    },
  ] as unknown as BindableGuideItem[];
  const activity = (i: 0 | 1) => ({
    id: `exercise-${i}`,
    type: 'activity',
    pattern: 'independent_application',
    inputType: 'numeric',
    evaluation: 'deterministic',
    prompt: `Question ${guide[i]!.display}: ${guide[i]!.questionText}`,
    key: {
      kind: 'numeric',
      value: String((guide[i]!.answer as { value: number }).value),
      unit: 'cm',
    },
    authority: { source: 'guide_item', unitId: 'unit-a', number: 1, letter: guide[i]!.letter },
  });
  const a = activity(0);
  const b = activity(1);
  const scene = (value: unknown) => ({
    id: 's1',
    title: 'Synthetic task',
    type: 'slide',
    content: { type: 'slide' },
    sourceContentUnitIds: ['unit-a'],
    actions: [value],
  });
  const status = (value: { id: string }, response: string) =>
    gradeActivityInScenes(
      [scene(value)] as never,
      's1',
      value.id,
      response,
      false,
      {},
      {
        guideItems: guide,
      },
    ).result.status;

  it('positive control: the source-aligned prompt and key verify and grade', () => {
    expect(verifyActivityBinding(a as never, guide, { requireBinding: true })?.binding).toEqual(
      a.authority,
    );
    expect(status(a, '12 cm')).toBe('correct');
  });

  it('probe 1: the cited label followed by a different task has no key authority', () => {
    const changed = { ...a, prompt: 'Question 1A: What is the acceleration of the rocket?' };
    expect(status(changed, '12 cm')).toBe('not_gradable');
  });

  it('probe 2: perimeter is not counted as the pre-existing side-length assessment', () => {
    const required = requiredAssessmentObligationsOf(
      [a] as never,
      { sourceContentUnitIds: ['unit-a'] },
      guide,
    );
    expect(
      unsatisfiedRequiredObligations(required, [b] as never, [], guide).map(
        (item) => item.taskIdentity,
      ),
    ).toEqual(['guide_item:unit-a:1:A']);
  });

  it('English: a paraphrase keeps the binding; a neighbour’s wording and new numbers lose it', () => {
    const prompts: Array<[string, boolean]> = [
      ['Question 1A: What is the length of one side of the shaded square?', true],
      ['Solve question 1A.', true],
      ['Question 1A: Find the perimeter of the shaded square.', false],
      ['Question 1A: Find the side length of a square whose area is 169.', false],
      ['Question 1A: Find the volume.', false],
    ];
    for (const [prompt, expected] of prompts) {
      expect(verifyActivityBinding({ ...a, prompt } as never, guide) !== null, prompt).toBe(
        expected,
      );
    }
  });

  it('fail closed: a rewording that shares too little with the book question has no authority', () => {
    // A known limit of a deterministic reading (no model call): «how many kilometres does
    // the car travel in an hour?» means «find the car's speed», but shares one word with
    // it. Its task cannot be established, so it is not scored (the C-R policy applies).
    const speed = {
      contentUnitId: 'u-1',
      number: 4,
      letter: null,
      display: '4',
      answer: { type: 'number', value: 90, unit: 'كم' },
      questionText: 'أوجد سرعة السيارة.',
    } as unknown as BindableGuideItem;
    const asked = (prompt: string) =>
      ({
        id: 'a',
        type: 'activity',
        pattern: 'independent_application',
        prompt,
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '90', unit: 'كم' },
        authority: { source: 'guide_item', unitId: 'u-1', number: 4 },
      }) as never;
    expect(verifyActivityBinding(asked('حل السؤال 4: ما سرعة السيارة؟'), [speed])).not.toBeNull();
    expect(
      verifyActivityBinding(asked('حل السؤال 4: كم كيلومترًا تقطع السيارة في ساعة؟'), [speed]),
    ).toBeNull();
  });

  it('owner C-R: a parallel exercise (same wording, other values) is a trusted alternative', () => {
    const parallel = [
      { ...guide[0]!, questionText: 'Find the side of a square whose perimeter is 48 cm.' },
      {
        ...guide[1]!,
        questionText: 'Find the side of a square whose perimeter is 60 cm.',
        answer: { type: 'number', value: 15, unit: 'cm' },
      },
    ] as unknown as BindableGuideItem[];
    const first = { ...a, prompt: 'Solve question 1A.' };
    const second = {
      ...b,
      prompt: 'Solve question 1B.',
      key: { kind: 'numeric', value: '15', unit: 'cm' },
    };
    const required = requiredAssessmentObligationsOf(
      [first] as never,
      { sourceContentUnitIds: ['unit-a'] },
      parallel,
    );
    expect(unsatisfiedRequiredObligations(required, [second] as never, [], parallel)).toEqual([]);
    // The inverse task uses the same words in another order: never an alternative.
    const inverse = [
      parallel[0]!,
      { ...parallel[1]!, questionText: 'Find the perimeter of a square whose side is 48 cm.' },
    ] as BindableGuideItem[];
    expect(unsatisfiedRequiredObligations(required, [second] as never, [], inverse)).toEqual(
      required,
    );
  });

  it('an item whose own question text is unknown binds by a plain reference only', () => {
    const unknown = guide.map((item) => ({ ...item, questionText: '' })) as BindableGuideItem[];
    const fallback = guide.map((item) => ({
      ...item,
      questionText: `${guide[0]!.questionText} ${guide[1]!.questionText}`,
      ownQuestion: false as const,
    })) as BindableGuideItem[];
    for (const evidence of [unknown, fallback]) {
      expect(
        verifyActivityBinding({ ...a, prompt: 'Solve question 1A.' } as never, evidence),
      ).not.toBeNull();
      expect(
        verifyActivityBinding(
          { ...a, prompt: 'Question 1A: Find the perimeter of the shaded square.' } as never,
          evidence,
        ),
      ).toBeNull();
    }
  });
});
