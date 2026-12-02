/**
 * F-W2 (fact-coverage plan, 28 Nov 2026): the deterministic fact-coverage check, the pure
 * module.
 *
 * Shaped after the teacher's report on chemistry lesson 309 «قصة مادتين» (approved snapshot
 * 59): unit 5693 is kind-less and prints, in one unit, how ozone forms, how it is measured,
 * the scientist Dobson, the unit DU and the «ozone hole». A plan whose only slide on it is
 * about how ozone forms cited it, and the unit counted as taught.
 *
 * The five test lessons are the real ones, from the local throwaway DB `kafuo_s5_pilot`
 * (fixtures beside this test): chemistry 309 and 349, biology 310, maths 329 and 334. Every
 * fact the module prints on them was read by hand against the book; the hand check is
 * `hand-check.json`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  arabicNumberWordsToDigits,
  DEFINITION_TAUGHT_SHARE,
  extractBookFacts,
  FACT_NOT_TAUGHT,
  FACT_UNIT_MIN_CHARS,
  factGapsInPlan,
  factGapsInScenes,
  factIsTaught,
  factNamedIn,
  factSlidesOfOutlines,
  factSlidesOfScenes,
  factTextFromBlocks,
  findNarrationOnlyQuizFacts,
  isGeneratedImageDescriptionBlock,
  NARRATION_ONLY_QUIZ_FACT,
  factUnitsOf,
  factsDroppedByWriter,
  groupSlidesOf,
  writtenFactsDirective,
  type BookFact,
  type FactGap,
  type FactSceneLike,
  type FactSlide,
} from '@/lib/server/teaching-package/book-fact-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure, KafuoBookStructureUnit } from '@/lib/types/teaching-package';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'fact-coverage', name), 'utf8')) as T;

interface Unit extends KafuoBookStructureUnit {
  partIndex?: number;
}
interface LessonBook {
  rules: KafuoBookStructure['rules'];
  units: Unit[];
  texts: Record<string, string>;
}
interface HandCheck {
  real: string[];
  falsePositives: string[];
  missed: string[];
  /** A7, the maths lessons: concept-level facts in units the scope leaves out (never counted). */
  outOfScope?: Array<{ text: string; unitId: string; unit: string; why: string }>;
  /** A7, the maths lessons: numbers of an example or an exercise, no printed fact of the lesson. */
  exerciseData?: string[];
}

const lesson309 = fixture<LessonBook>('lesson-309-book.json');
const others = fixture<{
  lessons: Record<string, { units: Unit[]; texts: Record<string, string> }>;
}>('concept-units-349-310-329-334.json').lessons;
const hand = fixture<{ lessons: Record<string, HandCheck> }>('hand-check.json').lessons;

/** A lesson's book and texts as a g5.v12 run reads them: every listed part unit required. */
const lessonBook = (
  lesson: string,
  book: LessonBook,
): { book: KafuoBookStructure; texts: Map<string, string> } => ({
  book: {
    templateVersionId: '7',
    rules: book.rules ?? [],
    units: book.units.map((unit) =>
      unit.partIndex !== undefined ? { ...unit, required: true } : unit,
    ),
  },
  texts: new Map(Object.entries(book.texts)),
});
const BOOKS = {
  '309': lessonBook('309', lesson309),
  ...Object.fromEntries(
    Object.entries(others).map(([lesson, data]) => [
      lesson,
      lessonBook(lesson, data as LessonBook),
    ]),
  ),
} as Record<string, { book: KafuoBookStructure; texts: Map<string, string> }>;

/** Every fact the check reads in a lesson, with its unit. */
const factsOf = (lesson: string, unitId?: string): Array<{ unit: string; fact: BookFact }> =>
  factUnitsOf(BOOKS[lesson]!.book, BOOKS[lesson]!.texts)
    .flatMap(({ unit, facts }) => facts.map((fact) => ({ unit: String(unit.contentUnitId), fact })))
    .filter(({ unit }) => unitId === undefined || unit === unitId);

/** A definition is named by its term; any other fact by its text. */
const label = (fact: BookFact): string =>
  fact.kind === 'definition' ? fact.text.slice(0, fact.text.indexOf(':') + 1) : fact.text;

describe('the facts a lesson prints (hand check on the five test lessons)', () => {
  const PINNED: Record<string, { extracted: number; precision: number; recall: number }> = {
    '309': { extracted: 55, precision: 54 / 55, recall: 54 / 70 },
    '349': { extracted: 58, precision: 1, recall: 58 / 77 },
    '310': { extracted: 39, precision: 1, recall: 39 / 67 },
    // The maths lessons, read whole for A7: every printed fact of the units the check reads.
    // What the scope leaves out is `outOfScope` in the fixture, and is counted in neither.
    '329': { extracted: 1, precision: 1, recall: 1 / 4 },
    '334': { extracted: 5, precision: 1, recall: 5 / 17 },
  };

  for (const lesson of Object.keys(PINNED)) {
    it(`lesson ${lesson}: prints exactly the hand-checked facts, and no other`, () => {
      const labels = factsOf(lesson).map(({ fact }) => label(fact));
      const { real, falsePositives, missed } = hand[lesson]!;
      expect(labels.filter((text) => !real.includes(text)).sort()).toEqual(
        [...falsePositives].sort(),
      );
      // Nothing the hand check counted real is missing from what the module prints.
      expect(real.filter((text) => !labels.includes(text))).toEqual([]);
      const pinned = PINNED[lesson]!;
      expect(labels).toHaveLength(pinned.extracted);
      expect(labels.length - falsePositives.length).toBe(real.length);
      expect(real.length + missed.length).toBeGreaterThan(real.length);
    });

    it(`lesson ${lesson}: precision and recall against the hand check`, () => {
      const { real, falsePositives, missed } = hand[lesson]!;
      const pinned = PINNED[lesson]!;
      expect((real.length / (real.length + falsePositives.length)).toFixed(4)).toBe(
        pinned.precision.toFixed(4),
      );
      expect((real.length / (real.length + missed.length)).toFixed(4)).toBe(
        pinned.recall.toFixed(4),
      );
    });
  }

  it('lesson 309, unit 5693: the teacher’s points are each a printed fact', () => {
    const texts = factsOf('309', '5693').map(({ fact }) => label(fact));
    expect(texts).toEqual(
      expect.arrayContaining([
        'دوبسون',
        'أجهزة موجودة على الأرض',
        'بالونات',
        'أقمار اصطناعية',
        'صواريخ',
        '300 دوبسون (DU)',
        'DU',
        'مطياف بريور',
        '125-200 DU',
        'ثقب الأوزون',
        '1976-1889م',
        '1990م',
      ]),
    );
  });

  it('lesson 309, unit 5688: chemistry’s role in the comfort of life', () => {
    const texts = factsOf('309', '5688').map(({ fact }) => label(fact));
    expect(texts).toEqual(
      expect.arrayContaining([
        'الرفاهية',
        'التبريد',
        'الثلاجات',
        'المكيفات',
        'الكريمات',
        'المادة:',
      ]),
    );
  });

  it('maths does not flood: 329 prints one fact, 334 five, none from an example', () => {
    expect(factsOf('329').map(({ unit, fact }) => [unit, label(fact)])).toEqual([
      ['6206', 'المثال المضاد'],
    ]);
    expect(
      factsOf('334')
        .map(({ fact }) => label(fact))
        .sort(),
    ).toEqual(['0°', '180°', '180°', '90°', 'الانعكاس للتطابق'].sort());
    // A7: the cost of it. 334's unit 6359, a key concept of 994 characters and five numbered
    // theorems, is in scope and prints nothing; the lessons' other named results sit in units
    // the scope leaves out. `hand-check.json` records both (`missed`, `outOfScope`).
    expect(factsOf('334').map(({ unit }) => unit)).not.toContain('6359');
  });
});

describe('what is in scope (F-5)', () => {
  it('a required concept unit of a lesson part, 200 characters or more', () => {
    const unit = (
      element: string | null,
      extra: Partial<KafuoBookStructureUnit> = {},
    ): KafuoBookStructureUnit => ({
      contentUnitId: 'u',
      kind: null,
      element,
      required: true,
      partIndex: 1,
      ...extra,
    });
    // Lesson 349, unit 6758: the three states of matter and their examples.
    const text = BOOKS['349']!.texts.get('6758')!;
    const of = (units: KafuoBookStructureUnit[], body: string = text): number =>
      factUnitsOf({ templateVersionId: '7', rules: [], units }, new Map([['u', body]])).length;
    expect(of([unit(null)])).toBeGreaterThan(0);
    expect(of([unit('key_concept')])).toBeGreaterThan(0);
    // Worked examples, checks, exercises and side notes are out, whatever their length.
    expect(of([unit('worked_example')])).toBe(0);
    expect(of([unit('try_it')])).toBe(0);
    expect(of([unit('exercise')])).toBe(0);
    expect(of([unit('supporting')])).toBe(0);
    // Not required, or not in a part: out.
    expect(of([unit(null, { required: false })])).toBe(0);
    expect(of([{ ...unit(null), partIndex: undefined }])).toBe(0);
    // A short concept box is out: its one slide holds all of it.
    expect(of([unit(null)], text.slice(0, 150))).toBe(0);
    expect(FACT_UNIT_MIN_CHARS).toBe(200);
    expect(
      factUnitsOf(
        { templateVersionId: '7', rules: [], units: [unit(null)] },
        new Map([['u', text.slice(0, 199)]]),
      ),
    ).toEqual([]);
  });

  it('a picture’s English description and a source credit print no fact (F-6)', () => {
    const english =
      'A photograph showing a large, yellowish rock specimen inside a cardboard box. A black circle highlights a specific point on the rock surface, with two black lines extending from it towards the left edge of the image.';
    expect(extractBookFacts(english)).toEqual([]);
    expect(
      extractBookFacts(
        'الشكل 1-2 لملح الطعام التركيب نفسه.\n* المصدر: موقع جائزة الملك فيصل / فرع العلوم',
      ),
    ).toEqual([]);
    // The book's own Arabic caption is its text.
    expect(
      extractBookFacts(
        'الشكل 4-1 يستعمل العلماء أنواعًا مختلفة من الأجهزة، ومنها مطياف بريور لقياس كمية غاز الأوزون.',
      ).map(label),
    ).toEqual(['مطياف بريور']);
  });
});

describe('what a slide prints makes a fact taught', () => {
  const taught = (fact: BookFact, texts: string[]): boolean => factIsTaught(fact, texts);
  const find = (unitId: string, text: string, lesson = '309'): BookFact => {
    const hit = factsOf(lesson, unitId).find(({ fact }) => label(fact) === text);
    expect(hit, `${unitId} prints «${text}»`).toBeDefined();
    return hit!.fact;
  };

  it('a number with its unit, however the slide prints it', () => {
    const du = find('5693', '300 دوبسون (DU)');
    expect(taught(du, ['قياسات دوبسون، وهي 300 دوبسون (DU)'])).toBe(true);
    expect(taught(du, ['المستوى الطبيعي 300 DU'])).toBe(true);
    expect(taught(du, ['300 وحدة دوبسون'])).toBe(true);
    expect(taught(du, ['٣٠٠ دوبسون'])).toBe(true);
    expect(taught(du, ['300'])).toBe(false);
    expect(taught(du, ['1250 DU'])).toBe(false);
    const range = find('5693', '125-200 DU');
    expect(taught(range, ['بين 125-200 DU'])).toBe(true);
    expect(taught(range, ['من 125 إلى 200 وحدة دوبسون'])).toBe(true);
    expect(taught(range, ['125 DU'])).toBe(false);
  });

  it('a LaTeX degree on a slide, the way the canvas prints it', () => {
    const boiling = factsOf('349', '6773').find(({ fact }) => label(fact) === '1085°C')!.fact;
    expect(taught(boiling, ['درجة الانصهار = 1085°C'])).toBe(true);
    expect(taught(boiling, ['1085^\\circ\\text{C}'])).toBe(true);
    expect(taught(boiling, ['1085° C'])).toBe(true);
    expect(taught(boiling, ['1085'])).toBe(false);
  });

  it('a Latin acronym as itself, its plural being one fact with it', () => {
    expect(taught(find('5693', 'DU'), ['وحدة DU'])).toBe(true);
    expect(taught(find('5695', 'CFCs'), ['غازات CFC'])).toBe(true);
    expect(taught(find('5691', 'UVB'), ['أشعة UV'])).toBe(false);
    expect(taught(find('5693', 'O₃'), ['غاز الأوزون O₃ يتكون في الستراتوسفير'])).toBe(true);
  });

  it('a name, an instrument and a term as their words', () => {
    expect(taught(find('5693', 'دوبسون'), ['بدأ العالم دوبسون القياس'])).toBe(true);
    expect(taught(find('5695', 'توماس ميجلي'), ['أول مركب حضّره Thomas Midgley'])).toBe(true);
    expect(taught(find('5693', 'مطياف بريور'), ['ومنها مطياف بريور'])).toBe(true);
    expect(taught(find('5693', 'ثقب الأوزون'), ['ما يسمى بالثقب الأوزون'])).toBe(true);
    expect(taught(find('5693', 'ثقب الأوزون'), ['ثقب في طبقة الأوزون'])).toBe(false);
  });

  it('a list member with the article, the plural and the singular', () => {
    expect(taught(find('5693', 'أقمار اصطناعية'), ['الأقمار الاصطناعية'])).toBe(true);
    // A synonym of the book's word is not its form.
    expect(taught(find('5693', 'أقمار اصطناعية'), ['الأقمار الصناعية'])).toBe(false);
    expect(taught(find('5693', 'بالونات'), ['البالون'])).toBe(true);
    expect(taught(find('5693', 'صواريخ'), ['صاروخ'])).toBe(true);
    expect(taught(find('5688', 'الكريمات'), ['كريمات الوقاية من الشمس'])).toBe(true);
    expect(taught(find('5693', 'بالونات'), ['الأقمار'])).toBe(false);
    // The whole member: «على الأرض» is what tells the ground instruments apart.
    expect(taught(find('5693', 'أجهزة موجودة على الأرض'), ['أجهزة الأرض'])).toBe(false);
    expect(taught(find('6754', 'أكسجين', '349'), ['الأكسجين'])).toBe(true);
    expect(taught(find('5693', 'أجهزة موجودة على الأرض'), ['أجهزة موجودة على سطح الأرض'])).toBe(
      true,
    );
  });

  it('a definition: the term and most of the book’s words, never the term alone', () => {
    const matter = find('5688', 'المادة:');
    expect(taught(matter, ['المادة'])).toBe(false);
    expect(taught(matter, ['المادة كل شيء له كتلة ويشغل حيزًا'])).toBe(true);
    expect(taught(matter, ['المادة هي كل شيء له كتله ويشغل حيزا'])).toBe(true);
    // The term and nothing of what it says.
    expect(taught(matter, ['المادة وال تغيرات'])).toBe(false);
    expect(DEFINITION_TAUGHT_SHARE).toBe(0.6);
  });

  it('a key statement: most of its words', () => {
    const rust = factsOf('349', '6773').find(({ fact }) => fact.kind === 'statement')!.fact;
    expect(taught(rust, ['يكوّن النحاس مركب كربونات النحاس الأخضر عند تعرضه للهواء الرطب'])).toBe(
      true,
    );
    expect(taught(rust, ['النحاس مادة'])).toBe(false);
  });

  it('a year wherever it is printed', () => {
    expect(taught(find('5693', '1990م'), ['في أكتوبر من عام 1990'])).toBe(true);
    expect(taught(find('5693', '1976-1889م'), ['(1889-1976م)'])).toBe(true);
    expect(taught(find('5693', '1976-1889م'), ['ولد سنة 1889م'])).toBe(false);
  });
});

const slide = (
  id: string,
  title: string,
  keyPoints: string[],
  cited: string[],
  role = 'explanation',
): SceneOutline =>
  ({
    id,
    type: 'slide',
    slideType: 'content',
    contentRole: role,
    title,
    keyPoints,
    sourceContentUnitIds: cited,
  }) as SceneOutline;

describe('F-W2 acceptance: lesson 309, a plan whose only slide on 5693 is about how ozone forms', () => {
  const { book, texts } = BOOKS['309']!;
  const gapsOf = (outlines: SceneOutline[]) => factGapsInPlan(outlines, book, texts);
  const missing = (outlines: SceneOutline[], unitId: string): string[] =>
    gapsOf(outlines)
      .filter((gap) => gap.unitId === unitId)
      .map((gap) => label(gap.fact));

  it('reports FACT_NOT_TAUGHT for Dobson, DU / 300 DU and the measurement methods', () => {
    const plan = [
      slide(
        's1',
        'تكوُّن الأوزون',
        [
          'يتعرض غاز الأكسجين O₂ للأشعة فوق البنفسجية في الأجزاء العليا من الستراتوسفير',
          'تتحلل جزيئاته إلى ذرات منفردة O',
          'تتفاعل مع جزيئات غاز الأكسجين O₂ ليتكون غاز الأوزون O₃',
        ],
        ['5693'],
      ),
    ];
    expect(missing(plan, '5693')).toEqual(
      expect.arrayContaining([
        'دوبسون',
        '300 دوبسون (DU)',
        'DU',
        'أجهزة موجودة على الأرض',
        'بالونات',
        'أقمار اصطناعية',
        'صواريخ',
        'مطياف بريور',
        '125-200 DU',
      ]),
    );
    // What the slide does teach is not reported.
    expect(missing(plan, '5693')).not.toContain('O₃');
    expect(missing(plan, '5693')).not.toContain('O₂');
    // Each finding names its unit and the paragraph group the fact lies in.
    const dobson = gapsOf(plan).find(
      (gap) => gap.unitId === '5693' && label(gap.fact) === 'دوبسون',
    );
    expect(dobson).toMatchObject({ code: FACT_NOT_TAUGHT, groupIndex: 2 });
    expect(dobson!.message).toContain('unit 5693 prints «دوبسون» (name)');
    const brewer = gapsOf(plan).find(
      (gap) => gap.unitId === '5693' && label(gap.fact) === 'مطياف بريور',
    );
    expect(brewer).toMatchObject({ code: FACT_NOT_TAUGHT, groupIndex: 3 });
  });

  it('reports «الرفاهية» and the cooling and sunscreen uses of 5688', () => {
    const plan = [
      slide('s1', 'لماذا ندرس الكيمياء؟', ['المادة كل شيء له كتلة ويشغل حيزًا'], ['5688']),
    ];
    expect(missing(plan, '5688')).toEqual(
      expect.arrayContaining(['الرفاهية', 'التبريد', 'الثلاجات', 'المكيفات', 'الكريمات']),
    );
  });

  it('once the facts are on the slides, nothing is reported', () => {
    const plan = [
      slide(
        's1',
        'لماذا ندرس الكيمياء؟',
        [
          'المادة كل شيء له كتلة ويشغل حيزًا، وتدرس الكيمياء المادة والتغيرات التي تطرأ عليها؛ والمواد مكونة من وحدات بنائية، ومن ذلك الأجسام والأشياء المحيطة بنا',
          'توفر دراستها الكثير من الراحة والرفاهية للناس: التبريد (الثلاجات والمكيفات) والكريمات التي تحمي من أشعة الشمس',
        ],
        ['5688'],
      ),
      slide(
        's2',
        'تكوُّن الأوزون واكتشافه',
        [
          'اكتُشف غاز الأوزون في أواخر القرن التاسع عشر فوق خط الاستواء',
          'يتكون غاز الأوزون O₃ من غاز الأكسجين O₂ في الستراتوسفير',
        ],
        ['5693'],
      ),
      slide(
        's3',
        'قياس الأوزون',
        [
          'بدأ العالم دوبسون (1889-1976م) في عشرينيات القرن الماضي قياس كمية الأوزون',
          'تقاس كمية الأوزون عن طريق أجهزة موجودة على الأرض، أو بالونات أو أقمار اصطناعية أو صواريخ',
          'ومنها مطياف بريور؛ والمقدار الطبيعي 300 دوبسون (DU)',
        ],
        ['5693'],
      ),
      slide(
        's4',
        'ثقب الأوزون',
        [
          'انخفاض الأوزون فوق القارة المتجمدة الجنوبية إلى 125-200 DU في أكتوبر 1990م، ويسمى ثقب الأوزون',
        ],
        ['5693'],
      ),
    ];
    expect(missing(plan, '5693')).toEqual([]);
    expect(missing(plan, '5688')).toEqual([]);
  });

  it('a fact taught on any teaching slide of the unit’s part counts (not only one citing it)', () => {
    const plan = [
      slide(
        's1',
        'طبقة الأوزون',
        ['طبقة الأوزون في الستراتوسفير، ووحدتها DU ويسميها العالم دوبسون'],
        ['5691'],
      ),
    ];
    // s1 cites 5691, not 5693; both are part 2, so Dobson and DU are taught.
    expect(missing(plan, '5693')).not.toContain('دوبسون');
    expect(missing(plan, '5693')).not.toContain('DU');
    // A slide of another part (5688 is part 1) teaches nothing of part 2.
    const otherPart = [slide('s1', 'علماء الكيمياء', ['العالم دوبسون ووحدة DU'], ['5688'])];
    expect(missing(otherPart, '5693')).toContain('دوبسون');
  });

  it('an orientation, a summary, a check or a structural slide never teaches a fact', () => {
    const facts = (role: string, slideType = 'content'): string[] =>
      missing(
        [
          {
            ...slide('s1', 'دوبسون و DU', ['العالم دوبسون ووحدة DU وبالونات'], ['5693']),
            contentRole: role,
            slideType,
          } as SceneOutline,
        ],
        '5693',
      );
    for (const role of ['orientation', 'summary', 'check_understanding']) {
      expect(facts(role)).toEqual(expect.arrayContaining(['دوبسون', 'DU', 'بالونات']));
    }
    for (const slideType of ['cover', 'transition', 'end', 'contents']) {
      expect(facts('explanation', slideType)).toEqual(expect.arrayContaining(['دوبسون']));
    }
    // A solution slide teaches: the learner reads it.
    expect(facts('worked_example')).not.toContain('دوبسون');
    expect(
      factSlidesOfOutlines([
        { ...slide('q', 't', ['k'], ['5693']), type: 'quiz' } as SceneOutline,
      ])[0]!.teaches,
    ).toBe(false);
  });

  it('the written slide: a key point the slide writer dropped is caught', () => {
    const outlines = [
      slide(
        's1',
        'قياس الأوزون',
        [
          'بدأ العالم دوبسون قياس كمية الأوزون في الغلاف الجوي عن طريق بالونات وأقمار اصطناعية، ووحدته DU (300 دوبسون)',
        ],
        ['5693'],
      ),
    ];
    // On the plan the slide names the scientist, the balloons, the satellites and the unit.
    expect(missing(outlines, '5693')).toEqual(
      expect.arrayContaining(['O₂', 'مطياف بريور', 'ثقب الأوزون']),
    );
    expect(missing(outlines, '5693')).not.toEqual(
      expect.arrayContaining(['دوبسون', 'DU', 'أقمار اصطناعية']),
    );
    // The slide shows the scientist and the balloons, but dropped the satellites and the unit.
    const scene = (id: string, elements: unknown[]): unknown => ({
      id,
      outlineId: 's1',
      title: 'قياس الأوزون',
      type: 'slide',
      content: { type: 'slide', contentRole: 'explanation', canvas: { elements } },
      sourceContentUnitIds: ['5693'],
    });
    const scenes = [
      scene('c1', [
        { type: 'text', content: '<p>بدأ <b>العالم دوبسون</b> قياس الأوزون</p>' },
        { type: 'latex', latex: 'O_3' },
        { type: 'shape', text: { content: 'عن طريق البالونات' } },
      ]),
    ];
    const gaps = factGapsInScenes(scenes as never[], outlines, book, texts).filter(
      (gap) => gap.unitId === '5693',
    );
    expect(gaps.map((gap) => label(gap.fact))).toEqual(
      expect.arrayContaining(['أقمار اصطناعية', 'DU', '300 دوبسون (DU)']),
    );
    expect(gaps.map((gap) => label(gap.fact))).not.toContain('دوبسون');
    expect(gaps.map((gap) => label(gap.fact))).not.toContain('بالونات');
    // An orientation slide's written text teaches nothing.
    const orientation = [
      {
        ...(scenes[0] as Record<string, unknown>),
        content: {
          type: 'slide',
          contentRole: 'orientation',
          canvas: { elements: [{ type: 'text', content: 'DU وبالونات وأقمار اصطناعية' }] },
        },
      },
    ];
    expect(
      factSlidesOfScenes(orientation as never[], outlines).map(({ teaches }) => teaches),
    ).toEqual([false]);
  });
});

describe('A4, the written slide: the facts the plan named and the canvas dropped', () => {
  const { book, texts } = BOOKS['309']!;
  const units = factUnitsOf(book, texts);
  /** The book's own sentence of the unit and its normal value, as a slide's plan carries it. */
  const SENTENCE =
    'لقد ساعدت قياسات دوبسون العلماء على تقدير كمية غاز الأوزون التي يجب أن توجد في الجو، وهي 300 دوبسون (DU)';
  const plan = slide('s1', 'قياس الأوزون', [SENTENCE], ['5693']);
  const canvas = (lines: string[], role = 'explanation'): FactSceneLike => ({
    id: 'c1',
    outlineId: 's1',
    title: 'قياس الأوزون',
    sourceContentUnitIds: ['5693'],
    content: {
      type: 'slide',
      contentRole: role,
      elements: lines.map((content) => ({ type: 'text', content })),
    },
  });
  const withoutTheUnit = canvas(['ساعدت قياسات دوبسون العلماء على تقدير كمية غاز الأوزون في الجو']);

  it('a fact the plan carries and the canvas dropped is FACT_NOT_TAUGHT of its unit', () => {
    // The canvas kept the scientist and dropped the unit with its normal value.
    const gaps = factsDroppedByWriter(plan, withoutTheUnit, units);
    expect(gaps.map((gap) => [gap.code, gap.unitId, label(gap.fact)])).toEqual([
      [FACT_NOT_TAUGHT, '5693', '300 دوبسون (DU)'],
      [FACT_NOT_TAUGHT, '5693', 'DU'],
    ]);
    expect(gaps[0]!.fact.sentence).toContain('300 دوبسون (DU)');
    // The canvas shows it: nothing is dropped.
    expect(factsDroppedByWriter(plan, canvas([`${SENTENCE}.`]), units)).toEqual([]);
  });

  it('a fact the plan itself never carried is not the writer’s', () => {
    // The plan names neither the instrument nor the balloons: their absence is the plan's
    // own finding (`factGapsInPlan`), never a regeneration of this slide.
    expect(factsDroppedByWriter(plan, withoutTheUnit, units).map((gap) => label(gap.fact))).toEqual(
      ['300 دوبسون (DU)', 'DU'],
    );
    expect(factGapsInPlan([plan], book, texts).map((gap) => label(gap.fact))).toEqual(
      expect.arrayContaining(['مطياف بريور', 'بالونات']),
    );
  });

  it('only a teaching slide is read, and only the units it cites', () => {
    // An opener, a summary or a check with the same plan and canvas: never rewritten.
    for (const role of ['orientation', 'summary', 'check_understanding']) {
      const asRole = {
        ...plan,
        contentRole: role,
        sourceContentUnitIds: ['5693'],
      } as SceneOutline;
      const canvasAsRole: FactSceneLike = {
        ...withoutTheUnit,
        content: { ...withoutTheUnit.content!, contentRole: role },
      };
      expect(factsDroppedByWriter(asRole, canvasAsRole, units)).toEqual([]);
    }
    // The same canvas under a slide that cites another unit: nothing of 5693 is its own.
    const otherUnit = { ...plan, sourceContentUnitIds: ['5691'] };
    expect(factsDroppedByWriter(otherUnit, withoutTheUnit, units)).toEqual([]);
  });

  it('the correction is the book’s own sentence, once, however many facts it prints', () => {
    const gaps = factsDroppedByWriter(plan, withoutTheUnit, units);
    expect(writtenFactsDirective(gaps).split('\n')).toEqual([
      'اكتب على هذه الشريحة ما يطبعه الكتاب ولم تكتبه الشريحة، بجمل الكتاب نفسها كما هي، ولا تغيّر شيئًا غير ذلك:',
      `- «${SENTENCE}.»`,
    ]);
    // Never more than three sentences.
    const many: FactGap[] = units
      .flatMap(({ facts }) => facts)
      .slice(0, 6)
      .map(
        (fact): FactGap => ({
          code: FACT_NOT_TAUGHT,
          unitId: '5693',
          groupIndex: 0,
          fact,
          message: '',
        }),
      );
    expect(writtenFactsDirective(many).split('\n')).toHaveLength(4);
  });
});

describe('which slide a paragraph group belongs to (for a repair)', () => {
  it('the slide sharing most of the group’s own words; none when the group has no slide', () => {
    const text = BOOKS['309']!.texts.get('5693')!;
    const slides: FactSlide[] = [
      {
        unitIds: ['5693'],
        teaches: true,
        text: 'تكوُّن الأوزون كيف يتكوّن غاز الأوزون في طبقة الستراتوسفير؟ عندما يتعرض غاز الأكسجين للأشعة فوق البنفسجية تتحلل جزيئاته إلى ذرات منفردة تتفاعل مع جزيئات غاز الأكسجين ليتكون غاز الأوزون',
      },
      {
        unitIds: ['5693'],
        teaches: true,
        text: 'قياس الأوزون بدأ العالم دوبسون قياس كمية غاز الأوزون في الغلاف الجوي عن طريق بالونات',
      },
      {
        unitIds: ['5693'],
        teaches: true,
        text: 'ثقب الأوزون ورغم أن تقلّص سُمك طبقة الأوزون يسمى ثقب الأوزون إلا أنه ليس ثقبًا',
      },
    ];
    const owners = groupSlidesOf(text, slides);
    // Seven groups: formation, discovery, Dobson and the methods, the figure 4-1 caption,
    // the figure 5-1 caption, the 1990 team, the «ozone hole».
    expect(owners).toHaveLength(7);
    expect(owners[0]).toBe(0);
    // The Dobson slide covers one sentence of a long paragraph: that is the group's slide.
    expect(owners[2]).toBe(1);
    // A group no slide is about has none: it needs a slide of its own.
    expect(owners[1]).toBeUndefined();
    expect(owners[5]).toBeUndefined();
  });
});

describe('review L1 and L9: whole words, and one slide', () => {
  it('a free text names a fact by its whole words, never by a word that contains it', () => {
    // «الكيمياء» does not name «الكريمات»; «العالم دوبسون» names «دوبسون».
    expect(factNamedIn({ text: 'الكريمات', aliases: [] }, 'الكيمياء')).toBe(false);
    expect(factNamedIn({ text: 'الكريمات', aliases: [] }, 'صناعة الكريمات التي')).toBe(true);
    expect(factNamedIn({ text: 'دوبسون', aliases: [] }, 'بدأ العالم دوبسون قياس الأوزون')).toBe(
      true,
    );
    expect(factNamedIn({ text: '300 دوبسون (DU)', aliases: [] }, '300 دوبسون DU')).toBe(true);
    // A definition is named by its term, and a two-word fact needs both words in order.
    expect(factNamedIn({ text: 'المادة: كل شيء له كتلة', aliases: [] }, 'المادة الصلبة')).toBe(
      false,
    );
    expect(factNamedIn({ text: 'أقمار اصطناعية', aliases: [] }, 'الأقمار الاصطناعية')).toBe(false);
    expect(factNamedIn({ text: 'أقمار اصطناعية', aliases: [] }, 'بالأقمار اصطناعيةً')).toBe(false);
    expect(factNamedIn({ text: 'أقمار اصطناعية', aliases: [] }, 'أقمار اصطناعية')).toBe(true);
  });

  it('a phrase is taught by ONE slide, never by the last words of one and the first of the next', () => {
    const fact: BookFact = {
      kind: 'list',
      text: 'أقمار اصطناعية',
      aliases: [],
      key: 'phrase:x',
      groupIndex: 0,
      sentence: 'عن طريق الأقمار الاصطناعية',
      examinable: true,
      match: { type: 'phrase', tokens: ['اقمار', 'اصطناعيه'] },
    };
    expect(factIsTaught(fact, ['عن طريق أقمار اصطناعية'])).toBe(true);
    // Split across two slides: taught by neither.
    // Split across two slides -- «أقمار» the last word of one, «اصطناعية» the first of
    // the next -- and across three with an extra word between: taught by neither.
    expect(factIsTaught(fact, ['عن طريق أقمار', 'اصطناعية في الفضاء'])).toBe(false);
    expect(factIsTaught(fact, ['أقمار'])).toBe(false);
    expect(factIsTaught(fact, ['عن طريق أقمار'])).toBe(false);
  });
});

describe('W1: fact-extractor defects (every flow version, D-1)', () => {
  it('excludes generated image-description blocks by block type while keeping printed captions and data', () => {
    expect(isGeneratedImageDescriptionBlock({ blockType: 'figure', text: '30 m' })).toBe(true);
    expect(isGeneratedImageDescriptionBlock({ blockType: 'image_description', text: '25 A' })).toBe(
      true,
    );
    expect(isGeneratedImageDescriptionBlock({ blockType: 'picture', text: 'runner' })).toBe(true);
    expect(
      isGeneratedImageDescriptionBlock({ blockType: 'caption', text: 'الشكل 1-2: 300 DU' }),
    ).toBe(false);
    expect(isGeneratedImageDescriptionBlock({ blockType: 'table', text: 'الكتلة 25 g' })).toBe(
      false,
    );
    expect(isGeneratedImageDescriptionBlock({ blockType: 'paragraph', text: 'نص الكتاب' })).toBe(
      false,
    );

    const blocks = [
      { blockType: 'paragraph', text: 'تبلغ كمية الأوزون الطبيعية 300 دوبسون (DU) في الجو.' },
      {
        blockType: 'image_description',
        text: 'A diagram showing a runner at 25 meters and a lamp at 30 meters with 999 ppm.',
      },
      { blockType: 'figure', text: 'Generated alt text mentioning 888 km and 777 kg.' },
      { blockType: 'caption', text: 'الشكل 1-3: طبقة الأوزون على ارتفاع 25 km.' },
      { blockType: 'table', text: 'القيمة المطبوعة 150 DU في الجدول.' },
    ];
    const joined = factTextFromBlocks(blocks);
    expect(joined).not.toContain('999 ppm');
    expect(joined).not.toContain('888 km');
    expect(joined).toContain('300 دوبسون');
    expect(joined).toContain('25 km');
    expect(joined).toContain('150 DU');

    const facts = extractBookFacts('', blocks);
    const texts = facts.map((f) => f.text);
    expect(texts.some((t) => t.includes('999'))).toBe(false);
    expect(texts.some((t) => t.includes('888'))).toBe(false);
    expect(texts.some((t) => t.includes('300'))).toBe(true);
    expect(texts.some((t) => t.includes('25'))).toBe(true);
    expect(texts.some((t) => t.includes('150'))).toBe(true);
  });

  it('does not read «30. A» or «25. A» (unit 6866) as number + ampere unit', () => {
    const unit6866Snippet =
      'The positions are marked on a horizontal axis with values 0, 5, 10, 15, 20, 25, and 30. A street lamp is visible at the mark 25. A yellow triangle is in the corner.';
    const facts = extractBookFacts(unit6866Snippet);
    const bogusAmpere = facts.filter(
      (f) => f.kind === 'number' && f.match.type === 'number' && f.match.unit === 'a',
    );
    expect(bogusAmpere).toEqual([]);

    // Genuine ampere measurement (no full stop after the number) still extracts normally.
    const realAmpere = extractBookFacts('يمر تيار كهربائي شدته 30 A في الدائرة الكهربائية.');
    expect(
      realAmpere.some(
        (f) =>
          f.kind === 'number' &&
          f.match.type === 'number' &&
          f.match.value === '30' &&
          f.match.unit === 'a',
      ),
    ).toBe(true);
  });

  it('matches Arabic spoken cardinal number words against digits («ثلاثمئة وحدة دوبسون» = 300)', () => {
    expect(arabicNumberWordsToDigits('ثلاثمئه وحده دوبسون')).toBe('300 وحده دوبسون');
    expect(arabicNumberWordsToDigits('خمسه وعشرون متر')).toBe('25 متر');
    expect(arabicNumberWordsToDigits('مئتان وخمسون جرام')).toBe('250 جرام');
    expect(arabicNumberWordsToDigits('الف ومئتان كيلو')).toBe('1200 كيلو');
    expect(arabicNumberWordsToDigits('صفر درجه')).toBe('0 درجه');

    const bookText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const facts = extractBookFacts(bookText);
    const ozoneFact = facts.find(
      (f) => f.kind === 'number' && f.match.type === 'number' && f.match.value === '300',
    );
    expect(ozoneFact).toBeDefined();
    expect(factIsTaught(ozoneFact!, ['الكمية الطبيعية لغاز الأوزون هي ثلاثمئة وحدة دوبسون.'])).toBe(
      true,
    );
    expect(factIsTaught(ozoneFact!, ['الكمية الطبيعية هي ثلاثمائة دوبسون تقريبًا.'])).toBe(true);
    expect(factIsTaught(ozoneFact!, ['الكمية الطبيعية هي مئتا وحدة دوبسون.'])).toBe(false);
  });
});

describe('W3: narrationPoints plan coverage and quiz-cited-fact guard (g5.v13)', () => {
  const unitText =
    'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي. ' +
    'ويقاس غاز الأوزون بواسطة أجهزة أرضية وبالونات وأقمار اصطناعية في طبقات الجو العليا لحماية الكائنات الحية من الأشعة فوق البنفسجية الضارة.';
  const book = {
    templateId: 't1',
    templateVersion: 1,
    rules: [],
    units: [
      {
        contentUnitId: 'u1',
        orderIndex: 0,
        kind: 'CORE_CONCEPT',
        element: 'key_concept',
        required: true,
        partIndex: 0,
      },
    ],
  } as unknown as Parameters<typeof factGapsInPlan>[1];

  it('plan coverage reads narrationPoints on v13 only, while v12 reads title + keyPoints only', () => {
    const outlines = [
      {
        id: 's1',
        type: 'slide' as const,
        order: 1,
        title: 'قياس الأوزون',
        description: 'شرح',
        keyPoints: ['يقاس الأوزون بأجهزة أرضية وبالونات وأقمار اصطناعية'],
        narrationPoints: ['الكمية الطبيعية 300 دوبسون (DU)'],
        slideType: 'content' as const,
        contentRole: 'explanation' as const,
        sourceContentUnitIds: ['u1'],
      },
    ];
    const unitTexts = new Map([['u1', unitText]]);

    const v12Gaps = factGapsInPlan(outlines, book, unitTexts, { includeNarrationPoints: false });
    expect(v12Gaps.some((g) => g.fact.text.includes('300'))).toBe(true);

    const v13Gaps = factGapsInPlan(outlines, book, unitTexts, { includeNarrationPoints: true });
    expect(v13Gaps.some((g) => g.fact.text.includes('300'))).toBe(false);
  });

  it('rejects a quiz-cited examinable fact sitting in narrationPoints only', () => {
    const outlines = [
      {
        id: 's1',
        type: 'slide' as const,
        order: 1,
        title: 'قياس الأوزون',
        description: 'شرح',
        keyPoints: ['يقاس الأوزون بأجهزة أرضية'],
        narrationPoints: ['تبلغ الكمية الطبيعية 300 دوبسون (DU)'],
        slideType: 'content' as const,
        contentRole: 'explanation' as const,
        sourceContentUnitIds: ['u1'],
      },
      {
        id: 'q1',
        type: 'quiz' as const,
        order: 2,
        title: 'تقويم الهدف',
        description: 'اختبار',
        keyPoints: ['اختبار الأوزون'],
        sourceContentUnitIds: ['u1'],
      },
    ];
    const unitTexts = new Map([['u1', unitText]]);
    const issues = findNarrationOnlyQuizFacts(outlines, book, unitTexts);
    expect(
      issues.some((i) => i.code === NARRATION_ONLY_QUIZ_FACT && i.fact.text.includes('300')),
    ).toBe(true);
  });
});
