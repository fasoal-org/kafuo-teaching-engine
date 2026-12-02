/**
 * Experiment C5.17 (owner, 2 Dec 2026; spec "Preserve Textbook Key Concept Identity"): the
 * textbook key-concept boxes of lesson 214 keep their official titles, on the slide, in the
 * narration and through reviewer fixes. The unit texts are lesson 214's approved texts.
 */
import { describe, expect, it } from 'vitest';

import {
  guardKeyConceptHeading,
  keyConceptHeadingOf,
  keyConceptTitleNotSaid,
  keyConceptTitles,
  withKeyConceptTitles,
} from '@/lib/server/teaching-package/key-concept-titles';
import {
  KEEP_DEFINITIONS_LINE,
  KEEP_KEY_CONCEPT_TITLES_LINE,
  fixInstruction,
} from '@/lib/server/teaching-package/package-review-fix-loop';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import type { SceneOutline } from '@/lib/types/generation';

// Lesson 214, as extracted: the first box split (its title alone in unit 6825 with the
// «أضف إلى مطويتك» sticker), the second box whole (its title after the label).
const TEXTS = new Map<string, string>([
  ['6820', 'لماذا؟\nقدّمت إحدى شركات الاتصالات عرضًا.'],
  ['6825', 'أضف إلى\nطوبتك\nمعادلة المستقيم غير الرأسي'],
  [
    '6826',
    'مفهوم أساسي\nصيغة الميل والمقطع لمعادلة المستقيم هي y = mx + b، حيث m ميل المستقيم، و b مقطع المحور y.\n\nالميل \\rightarrow y = 3x + 8 \\rightarrow y = mx + b مقطع المحور y \\rightarrow\nصيغة الميل ونقطة لمعادلة المستقيم هي y - y_1 = m(x - x_1)، حيث (x_1, y_1) إحداثيًا أي نقطة على المستقيم، m ميل المستقيم.',
  ],
  ['6827', 'مثال 1\nاكتب معادلة المستقيم.'],
  [
    '6839',
    'مفهوم أساسي\nمعادلات المستقيمات الأفقية أو الرأسية\nأضف إلى\nمطوبتك\nمعادلة المستقيم الأفقي هي y = b، حيث b مقطع المحور y له.\nمثال: y = -3\nمعادلة المستقيم الرأسي هي x = a، حيث a مقطع المحور x له.\nمثال: x = -2',
  ],
]);
const UNITS = [
  { contentUnitId: '6820', element: 'supporting' },
  { contentUnitId: '6825', element: null },
  { contentUnitId: '6826', element: 'key_concept' },
  { contentUnitId: '6827', element: 'worked_example' },
  { contentUnitId: '6839', element: 'key_concept' },
];

const slide = (
  id: string,
  title: string,
  units: string[],
  extra: Partial<SceneOutline> = {},
): SceneOutline =>
  ({
    id,
    type: 'slide',
    title,
    description: 'planner note',
    keyPoints: [],
    order: 1,
    sourceContentUnitIds: units,
    contentRole: 'explanation',
    ...extra,
  }) as SceneOutline;

describe('C5.17: the official title of each textbook key concept', () => {
  it('reads the title after the box label, the sticker skipped, and a split box from the unit before', () => {
    const titles = keyConceptTitles(UNITS, TEXTS);
    expect(titles.get('6839')).toEqual({
      label: 'مفهوم أساسي',
      title: 'معادلات المستقيمات الأفقية أو الرأسية',
      heading: 'مفهوم أساسي: معادلات المستقيمات الأفقية أو الرأسية',
    });
    expect(titles.get('6826')?.heading).toBe('مفهوم أساسي: معادلة المستقيم غير الرأسي');
    expect(titles.size).toBe(2);
  });

  it('never invents a title: no box label, or no title the book prints', () => {
    const texts = new Map([
      ['a', 'شرح بلا عنوان\nالدالة هي علاقة.'],
      ['b', 'مفهوم أساسي\nالدالة هي علاقة تربط كل عنصر بعنصر واحد.'],
      ['c', 'نص طويل جدًا يشرح شيئًا هي فكرة.\nوسطر آخر.'],
      ['d', 'مفهوم أساسي\nالقوة هي مؤثر يغيّر حالة الجسم.'],
    ]);
    const titles = keyConceptTitles(
      [
        { contentUnitId: 'a', element: 'key_concept' },
        { contentUnitId: 'b', element: 'key_concept' },
        { contentUnitId: 'c', element: 'supporting' },
        { contentUnitId: 'd', element: 'key_concept' },
      ],
      texts,
    );
    expect(titles.size).toBe(0);
  });

  it('applies to any subject whose key concept is printed under the box label', () => {
    const titles = keyConceptTitles(
      [{ contentUnitId: 'p1', element: 'key_concept' }],
      new Map([
        ['p1', 'مفهوم أساسي\nقانون نيوتن الثاني\nالقوة المحصلة تساوي الكتلة في التسارع: F = ma.'],
      ]),
    );
    expect(titles.get('p1')?.heading).toBe('مفهوم أساسي: قانون نيوتن الثاني');
  });
});

describe('C5.17: the plan carries the heading on the key concept’s first slide', () => {
  const titles = keyConceptTitles(UNITS, TEXTS);
  const plan = [
    slide('s1', 'صيغ معادلة المستقيم', ['6819'], {
      slideType: 'cover',
      contentRole: 'orientation',
    }),
    slide('s2', 'معادلة مستقيم: عرض الاتصالات', ['6820']),
    slide('s3', 'صيغتا الميل والمقطع والميل ونقطة', ['6825', '6826']),
    slide('s4', 'اختيار صيغة المعادلة', ['6826'], { contentRole: 'procedure' }),
    slide('s5', 'معادلات المستقيمات الأفقية والرأسية', ['6839']),
    slide('s6', 'الميل في التوازي والتعامد', ['6840', '6839']),
    slide('s7', 'خلاصة صيغ معادلة المستقيم', ['6826', '6839'], { contentRole: 'summary' }),
  ];

  it('gives the first teaching slide the exact heading and a writer/narration note', () => {
    const out = withKeyConceptTitles(plan, titles);
    expect(out[2]!.title).toBe('مفهوم أساسي: معادلة المستقيم غير الرأسي');
    expect(out[2]!.description).toContain(
      'KEY CONCEPT: this slide introduces the textbook key concept «معادلة المستقيم غير الرأسي»',
    );
    expect(out[2]!.description).toContain('In the narration, name it once as a key concept');
    expect(out[4]!.title).toBe('مفهوم أساسي: معادلات المستقيمات الأفقية أو الرأسية');
    expect(keyConceptHeadingOf(out[4]!)).toBe('مفهوم أساسي: معادلات المستقيمات الأفقية أو الرأسية');
  });

  it('a key concept spread over several slides keeps its full heading on the first only', () => {
    const out = withKeyConceptTitles(plan, titles);
    expect(out[3]!.title).toBe('اختيار صيغة المعادلة');
    expect(out[3]!.description).toContain('KEY CONCEPT (continued)');
    expect(out[5]!.title).toBe('الميل في التوازي والتعامد');
    expect(out[5]!.description).toContain(
      'continues the key concept «معادلات المستقيمات الأفقية أو الرأسية»',
    );
    // The summary and the opener are never retitled.
    expect(out[6]!.title).toBe('خلاصة صيغ معادلة المستقيم');
    expect(out[0]!.title).toBe('صيغ معادلة المستقيم');
  });

  it('is idempotent and never mutates its input', () => {
    const once = withKeyConceptTitles(plan, titles);
    const twice = withKeyConceptTitles(once, titles);
    expect(twice).toEqual(once);
    expect(plan[2]!.title).toBe('صيغتا الميل والمقطع والميل ونقطة');
  });

  it('no titles → the plan unchanged', () => {
    expect(withKeyConceptTitles(plan, new Map())).toEqual(plan);
  });
});

describe('C5.17: the canvas and the narration', () => {
  const heading = 'مفهوم أساسي: معادلة المستقيم غير الرأسي';

  it('writes the heading back onto the title element when the writer changed it', () => {
    const elements = [
      { id: 'shape', type: 'shape', top: 0 },
      {
        id: 'title',
        type: 'text',
        top: 20,
        content: '<p style="font-size:28px"><strong>صيغتا الميل والمقطع والميل ونقطة</strong></p>',
      },
      {
        id: 'def',
        type: 'text',
        top: 120,
        content: '<p>صيغة الميل والمقطع لمعادلة المستقيم هي y = mx + b</p>',
      },
    ];
    const kept = guardKeyConceptHeading(elements, heading);
    expect(kept.written).toBe(true);
    expect(kept.elements[1]!.content).toBe(
      `<p style="font-size:28px"><strong>${heading}</strong></p>`,
    );
    expect(kept.elements[2]).toBe(elements[2]);
  });

  it('leaves a canvas that already shows the heading unchanged', () => {
    const elements = [{ id: 'title', type: 'text', top: 10, content: `<p>${heading}</p>` }];
    const kept = guardKeyConceptHeading(elements, heading);
    expect(kept.written).toBe(false);
    expect(kept.elements).toEqual(elements);
  });

  it('notes a narration that never names the key concept, as an advisory issue only', () => {
    expect(
      keyConceptTitleNotSaid(
        ['طيب، هذا مفهوم أساسي: «معادلةُ المستقيمِ غيرِ الرأسي»، وفيه صيغتان.'],
        heading,
      ),
    ).toBe(false);
    expect(keyConceptTitleNotSaid(['عندنا صيغة الميل والمقطع.'], heading)).toBe(true);
    expect(isAdvisorySceneIssue({ code: 'KEY_CONCEPT_TITLE_NOT_SAID' })).toBe(true);
  });
});

describe('C5.17: reviewer fixes keep the heading', () => {
  it('every fix instruction carries the keep-key-concept-titles line next to the definitions line', () => {
    const text = fixInstruction([
      { id: 'f1', check: 'S4', fixNote: 'غيّر عنوان الشريحة.', status: 'open' } as never,
    ]);
    expect(text).toContain(KEEP_DEFINITIONS_LINE);
    expect(text).toContain(KEEP_KEY_CONCEPT_TITLES_LINE);
  });
});
