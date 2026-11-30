/**
 * A2 (fact coverage F-W2, "extracting facts"): the pure fact extractor, `extractUnitFacts`,
 * and its matcher, `factTaught` (`book-fact-coverage.ts`). No wiring, no model, no database.
 *
 * The text is the book's own: chemistry lesson 309 «قصة مادتين» as approved in snapshot 59 of
 * the local throwaway DB `kafuo_s5_pilot`. Every unit's included blocks are copied into
 * `tests/fixtures/fact-coverage/lesson-309-book.json`, and were read again on 28 Nov 2026:
 * identical for all 20 units. The teacher reported that unit 5693 counted as taught with one
 * slide on how ozone forms, while the scientist Dobson, the unit DU and the measurement
 * methods were taught nowhere, and that the slide on 5688 said nothing of the comfort
 * chemistry brings.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  extractUnitFacts,
  FACT_UNIT_MIN_CHARS,
  factTaught,
  factUnitsOf,
  type Fact,
} from '@/lib/server/teaching-package/book-fact-coverage';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

interface Lesson309 {
  lessonId: number;
  approvedSnapshotId: number;
  units: Array<{ contentUnitId: number; element: string | null; required: boolean }>;
  texts: Record<string, string>;
}
interface OtherLessons {
  lessons: Record<
    string,
    {
      units: Array<{ contentUnitId: number; element: string | null }>;
      texts: Record<string, string>;
    }
  >;
}

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'fact-coverage', name), 'utf8')) as T;

const lesson309 = (): Lesson309 => fixture<Lesson309>('lesson-309-book.json');
const OZONE = '5693';
const WHY_CHEMISTRY = '5688';

/** The facts of a unit of lesson 309, by the words the book prints them in. */
const factsOf = (unitId: string): Map<string, Fact> =>
  new Map(extractUnitFacts(lesson309().texts[unitId]!).map((fact) => [fact.text, fact]));

/** The scope rule on a lesson's own units: every listed unit is required on g5.v12. */
const bookOf = (
  units: Array<{ contentUnitId: number; element: string | null }>,
): KafuoBookStructure =>
  ({
    templateVersionId: '7',
    rules: [],
    units: units.map((unit) => ({ ...unit, required: true })),
  }) as unknown as KafuoBookStructure;

describe('the fixture is the book', () => {
  it('lesson 309, approved snapshot 59; the two units this task reads', () => {
    const lesson = lesson309();
    expect(lesson.lessonId).toBe(309);
    expect(lesson.approvedSnapshotId).toBe(59);
    expect(lesson.texts[OZONE]!).toHaveLength(2890);
    expect(lesson.texts[WHY_CHEMISTRY]!).toHaveLength(828);
    expect(lesson.texts[OZONE]).toContain('بدأ العالم البريطاني دوبسون');
    expect(lesson.texts[OZONE]).toContain('300 دوبسون (DU)');
    expect(lesson.texts[WHY_CHEMISTRY]).toContain(
      'وتوفر دراستها الكثير من الراحة والرفاهية للناس.',
    );
  });
});

describe('unit 5693: how ozone forms, is measured, and in what unit (2,890 characters)', () => {
  it('finds the scientist, the unit and its value, the measurement methods and the instrument', () => {
    const facts = factsOf(OZONE);
    // The scientist after his title («بدأ العالم البريطاني دوبسون»).
    expect(facts.get('دوبسون')?.kind).toBe('name');
    // The unit, alone and with its normal value («هي 300 دوبسون (DU)»).
    expect(facts.get('DU')?.kind).toBe('acronym');
    expect(facts.get('300 دوبسون (DU)')?.kind).toBe('number');
    // The methods («عن طريق بالونات أو أقمار اصطناعية أو صواريخ»).
    for (const method of ['بالونات', 'أقمار اصطناعية', 'صواريخ']) {
      expect(facts.get(method)?.kind).toBe('list');
    }
    // The instrument («ومنها مطياف بريور»).
    expect(facts.get('مطياف بريور')?.kind).toBe('instrument');
  });

  it('prints every fact as the book does, and reads the rest of the unit too', () => {
    const text = lesson309().texts[OZONE]!;
    const facts = extractUnitFacts(text);
    // Sixteen facts: the ozone formulas, the dates, the range over Antarctica, the «hole».
    expect(facts.map((fact) => fact.text)).toEqual([
      'O₂',
      'O₃',
      'أواخر القرن التاسع عشر',
      '1976-1889م',
      'دوبسون',
      'عشرينيات القرن الماضي',
      'أجهزة موجودة على الأرض',
      'بالونات',
      'أقمار اصطناعية',
      'صواريخ',
      '300 دوبسون (DU)',
      'DU',
      'مطياف بريور',
      '125-200 DU',
      '1990م',
      'ثقب الأوزون',
    ]);
    // Every fact is the book's own words: a bracket the book opened is closed with it. The
    // ozone formulas are printed in LaTeX (\text{O}_2, \text{O}_3) and read linearised.
    for (const fact of facts) {
      if (/^[Oo]/u.test(fact.text)) continue;
      expect(text).toContain(fact.text.replace(/\)$/u, ''));
    }
    expect(text).toContain('\\text{O}_2');
    expect(text).toContain('\\text{O}_3');
    // The picture's machine-written English description prints no fact.
    expect(facts.every((fact) => !/[a-z]{4,}/iu.test(fact.text))).toBe(true);
  });

  it('a fact is { kind, text, normalized }, and nothing else', () => {
    for (const fact of extractUnitFacts(lesson309().texts[OZONE]!)) {
      expect(Object.keys(fact).sort()).toEqual(['kind', 'normalized', 'text']);
      expect(fact.normalized).toMatch(/^[\p{L}\p{N}%° -]+$/u);
    }
  });
});

describe('unit 5688: why we study chemistry (828 characters)', () => {
  it('finds the book’s sentence on the comfort chemistry brings, الراحة والرفاهية', () => {
    const text = lesson309().texts[WHY_CHEMISTRY]!;
    const facts = factsOf(WHY_CHEMISTRY);
    // «وتوفر دراستها الكثير من الراحة والرفاهية للناس»: a list of what chemistry brings, read
    // as its two members.
    expect(facts.get('الراحة')?.kind).toBe('list');
    expect(facts.get('الرفاهية')?.kind).toBe('list');
    expect(text).toContain('الكثير من الراحة والرفاهية');
    // …and the uses the teacher named: refrigeration, air conditioning, sunscreen creams.
    for (const use of ['التبريد', 'الثلاجات', 'المكيفات', 'الكريمات']) {
      expect(facts.get(use)?.kind).toBe('list');
    }
    // The definition the unit opens with.
    expect(facts.get('المادة: كل شيء له كتلة ويشغل حيزًا')?.kind).toBe('definition');
  });
});

describe('normalisation', () => {
  /** The facts of a short text, as `[kind, text, normalized]`. */
  const read = (text: string): Array<[string, string, string]> =>
    extractUnitFacts(text).map((fact) => [fact.kind, fact.text, fact.normalized]);

  it('strips the diacritics and the tatweel', () => {
    // A list member written with every mark a school book carries, tatweel included.
    expect(read('عَـنْ طَـرِيـقِ البَالُونَاتِ.')).toEqual([
      ['list', 'البَالُونَاتِ', 'البالونات'],
    ]);
  });

  it('writes Western digits, and folds the letters around them', () => {
    expect(read('وَهِيَ ٣٠٠ دُوبْسُون (DU).')).toEqual([
      ['number', '٣٠٠ دُوبْسُون (DU)', '300 دوبسون du'],
      ['acronym', 'DU', 'du'],
    ]);
    expect(read('فِي عَامِ ١٩٩٠م.')).toEqual([['year', '١٩٩٠م', '1990م']]);
    // A name after its title keeps its marks in `text` and loses them in `normalized`.
    expect(read('وبدأ العالِمُ دوبسون (١٩٩٠م) القِياسَ.')).toEqual([
      ['year', '١٩٩٠م', '1990م'],
      ['name', 'دوبسون', 'دوبسون'],
    ]);
  });

  it('no normalised fact keeps a mark or an Eastern digit', () => {
    for (const fact of extractUnitFacts(lesson309().texts[OZONE]!)) {
      expect(fact.normalized).not.toMatch(/[\u064B-\u065F\u0670\u0640\u0660-\u0669]/u);
    }
  });

  it('one alef and one ta marbuta, as the book prints them in unit 5693', () => {
    const facts = factsOf(OZONE);
    expect(facts.get('أقمار اصطناعية')?.normalized).toBe('اقمار اصطناعيه');
    expect(facts.get('أجهزة موجودة على الأرض')?.normalized).toBe('اجهزه موجوده علي الارض');
  });

  it('a slide is read in the same form: its diacritics and Eastern digits are no difference', () => {
    const fact = factsOf(OZONE).get('300 دوبسون (DU)')!;
    expect(factTaught(fact, ['هُوَ ٣٠٠ دُوبسون'])).toBe(true);
    expect(factTaught(fact, ['الْمُسْتَوى الطَّبِيعِيُّ 300 DU'])).toBe(true);
  });
});

describe('factTaught: light morphology', () => {
  const dobson = (): Fact => factsOf(OZONE).get('دوبسون')!;
  const balloons = (): Fact => factsOf(OZONE).get('بالونات')!;

  it('a name is taught by the name, whoever writes it; never by another name', () => {
    expect(factTaught(dobson(), ['بدأ العالم دوبسون قياس الأوزون'])).toBe(true);
    expect(factTaught(dobson(), ['قياسات دوبسون ساعدت العلماء'])).toBe(true);
    expect(factTaught(dobson(), ['العالم ديفيدسون'])).toBe(false);
    expect(factTaught(dobson(), ['قياس الأوزون من الفضاء'])).toBe(false);
  });

  it('the article: a list member with it or without it is the same member', () => {
    expect(factTaught(balloons(), ['البالونات'])).toBe(true);
    expect(factTaught(balloons(), ['رفعها البالون'])).toBe(true);
    expect(factTaught(balloons(), ['بالبالونات'])).toBe(true);
    expect(factTaught(balloons(), ['عن طريق الأقمار'])).toBe(false);
  });

  it('the singular and the plural of a list member: a sound plural, and a broken one', () => {
    // «بالونات» / «بالون», «صواريخ» / «الصاروخ».
    expect(factTaught(balloons(), ['بالون واحد'])).toBe(true);
    expect(factTaught(factsOf(OZONE).get('صواريخ')!, ['أطلقت الصاروخ'])).toBe(true);
    // «الأقمار الاصطناعية» is «أقمار اصطناعية»; one word of two is not the member.
    const satellites = factsOf(OZONE).get('أقمار اصطناعية')!;
    expect(factTaught(satellites, ['صور الأقمار الاصطناعية'])).toBe(true);
    expect(factTaught(satellites, ['الأقمار'])).toBe(false);
  });

  it('a number is taught by its value with either of its printed units, never by another value', () => {
    const fact = factsOf(OZONE).get('300 دوبسون (DU)')!;
    expect(factTaught(fact, ['300 DU هو المستوى الطبيعي'])).toBe(true);
    expect(factTaught(fact, ['300 وحدة دوبسون'])).toBe(true);
    expect(factTaught(fact, ['هو 300 دوبسون (DU)'])).toBe(true);
    expect(factTaught(fact, ['بين 125-200 DU'])).toBe(false);
    expect(factTaught(fact, ['300'])).toBe(false);
    expect(factTaught(fact, ['300 متر فوق سطح البحر'])).toBe(false);
    // The range is its own fact, and the bare unit its own.
    expect(factTaught(factsOf(OZONE).get('125-200 DU')!, ['يتراوح بين 125-200 DU'])).toBe(true);
    expect(factTaught(factsOf(OZONE).get('DU')!, ['وحدة دوبسون (DU)'])).toBe(true);
    expect(factTaught(factsOf(OZONE).get('DU')!, ['وحدة دوبسون'])).toBe(false);
  });

  it('an instrument is taught by its own name, a term by its words, a year by its date', () => {
    expect(factTaught(factsOf(OZONE).get('مطياف بريور')!, ['ومنها مطياف بريور'])).toBe(true);
    expect(factTaught(factsOf(OZONE).get('مطياف بريور')!, ['أجهزة موجودة على الأرض'])).toBe(false);
    expect(factTaught(factsOf(OZONE).get('ثقب الأوزون')!, ['يسمى ثقب الأوزون'])).toBe(true);
    expect(factTaught(factsOf(OZONE).get('1990م')!, ['أكتوبر من عام 1990م'])).toBe(true);
  });

  it('a slide that says nothing of the fact teaches it not; a fact with no word is taught by nothing', () => {
    expect(factTaught(dobson(), [])).toBe(false);
    expect(factTaught(dobson(), ['الأوزون في الستراتوسفير'])).toBe(false);
    expect(factTaught({ kind: 'name', text: '', normalized: '' }, ['أي شيء'])).toBe(false);
  });

  it('a fact built by hand, with only its kind, text and normalized, is read the same', () => {
    const book = factsOf(OZONE);
    const hand = (text: string): Fact => {
      const fact = book.get(text)!;
      return { kind: fact.kind, text: fact.text, normalized: fact.normalized };
    };
    expect(factTaught(hand('دوبسون'), ['بدأ العالم دوبسون قياس الأوزون'])).toBe(true);
    expect(factTaught(hand('300 دوبسون (DU)'), ['300 DU هو المستوى الطبيعي'])).toBe(true);
    expect(factTaught(hand('300 دوبسون (DU)'), ['بين 125-200 DU'])).toBe(false);
    expect(factTaught(hand('بالونات'), ['البالونات'])).toBe(true);
    expect(factTaught(hand('مطياف بريور'), ['مطياف بريور'])).toBe(true);
    expect(factTaught(hand('مطياف بريور'), ['أجهزة على الأرض'])).toBe(false);
  });
});

describe('a maths unit does not flood the result', () => {
  const lessons = (): OtherLessons => fixture<OtherLessons>('concept-units-349-310-329-334.json');

  it('lesson 329: two concept units, one fact between them', () => {
    const { units, texts } = lessons().lessons['329']!;
    // A 75-character box prints nothing; a 224-character box prints its one definition.
    expect(
      units.map((unit) => [
        String(unit.contentUnitId),
        texts[String(unit.contentUnitId)]!.length,
        extractUnitFacts(texts[String(unit.contentUnitId)]!).map(
          (fact) => `${fact.kind}: ${fact.text}`,
        ),
      ]),
    ).toEqual([
      ['6202', 75, []],
      ['6206', 224, ['term: المثال المضاد']],
    ]);
  });

  it('lesson 334: four concept units, five facts: the angles and one term', () => {
    const { units, texts } = lessons().lessons['334']!;
    expect(
      units.map((unit) => [
        String(unit.contentUnitId),
        texts[String(unit.contentUnitId)]!.length,
        extractUnitFacts(texts[String(unit.contentUnitId)]!).map(
          (fact) => `${fact.kind}: ${fact.text}`,
        ),
      ]),
    ).toEqual([
      ['6342', 358, ['number: 0°', 'number: 180°']],
      ['6343', 140, []],
      ['6348', 1431, ['term: الانعكاس للتطابق', 'number: 180°', 'number: 90°']],
      ['6359', 994, []],
    ]);
  });

  it('under the scope rule both lessons read six facts in all: no worked example or check is read', () => {
    const read = (id: string): string[] => {
      const { units, texts } = lessons().lessons[id]!;
      return factUnitsOf(bookOf(units), new Map(Object.entries(texts))).flatMap((unit) =>
        unit.facts.map((fact) => fact.text),
      );
    };
    expect(read('329')).toEqual(['المثال المضاد']);
    expect(read('334')).toEqual(['0°', '180°', 'الانعكاس للتطابق', '180°', '90°']);
  });
});

describe('which units are read at all', () => {
  it('skips a unit shorter than the threshold, and a worked example, a check or a side note, however long', () => {
    const long = lesson309().texts[OZONE]!;
    const short = 'المادة: كل شيء له كتلة';
    expect(short.length).toBeLessThan(FACT_UNIT_MIN_CHARS);
    expect(long.length).toBeGreaterThan(600);
    const book: KafuoBookStructure = {
      templateVersionId: '7',
      rules: [],
      units: [
        // A key concept, and the kind-less text that continues a part: read.
        {
          contentUnitId: 'key',
          kind: 'CONCEPT_DEVELOPMENT',
          element: 'key_concept',
          required: true,
          partIndex: 1,
        },
        { contentUnitId: 'plain', kind: null, element: null, required: true, partIndex: 1 },
        // Too short: a title and a line.
        {
          contentUnitId: 'short',
          kind: 'CONCEPT_DEVELOPMENT',
          element: 'key_concept',
          required: true,
          partIndex: 1,
        },
        // A check, a worked example, an exercise, a side note: never.
        {
          contentUnitId: 'check',
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it',
          required: true,
          partIndex: 1,
        },
        {
          contentUnitId: 'worked',
          kind: 'WORKED_EXAMPLE',
          element: 'worked_example',
          required: true,
          partIndex: 1,
        },
        {
          contentUnitId: 'exercise',
          kind: 'SECTION_ASSESSMENT',
          element: 'exercise',
          required: true,
          partIndex: 1,
        },
        {
          contentUnitId: 'side',
          kind: 'CAREER_LINK',
          element: 'supporting',
          required: false,
          partIndex: 1,
        },
        // A unit no lesson part owns (an opening box): never.
        { contentUnitId: 'opening', kind: 'MAIN_IDEA', element: 'key_concept', required: true },
      ],
    };
    const texts = new Map(
      ['key', 'plain', 'check', 'worked', 'exercise', 'side', 'opening'].map(
        (id) => [id, long] as const,
      ),
    );
    texts.set('short', short);
    expect(factUnitsOf(book, texts).map((unit) => String(unit.unit.contentUnitId))).toEqual([
      'key',
      'plain',
    ]);
  });
});
