import { describe, expect, it } from 'vitest';

import type { SceneOutline } from '@/lib/types/generation';
import {
  findBookCoverageDiagnostics,
  findBookCoverageGaps,
  teacherParityBook,
  withTypedPracticeUnits,
} from '@/lib/server/teaching-package/book-coverage';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

// Lesson 2-5 (item 214): «تأكد» (6419) and a «تدرب» continuation (6423) came untyped, so
// their 67 guide answers were logged «not a check or exercise unit of this lesson».
const BOOK = {
  templateVersionId: '2',
  rules: [
    { kind: 'GUIDED_PRACTICE', element: 'exercise', required: true },
    { kind: 'PRACTICE', element: 'exercise', required: true },
  ],
  units: [
    { contentUnitId: '6419', kind: null, element: null, required: false },
    { contentUnitId: '6423', kind: null, element: null, required: false },
    { contentUnitId: '6431', kind: null, element: null, required: false },
  ],
} as unknown as KafuoBookStructure;

const SOURCE = [
  { id: '6419', role: 'PRACTICE_SET', subtype: 'GUIDED_PRACTICE' },
  { id: '6423', role: 'PRACTICE_SET', subtype: 'INDEPENDENT_PRACTICE' },
  { id: '6431', role: 'PRACTICE_SET', subtype: 'TEST_PREP' },
];

describe('withTypedPracticeUnits', () => {
  it('types the lesson’s own «تأكد» and «تدرب» units as exercises', () => {
    const units = withTypedPracticeUnits(BOOK, SOURCE)!.units;
    expect(units[0]).toMatchObject({ kind: 'GUIDED_PRACTICE', element: 'exercise' });
    expect(units[1]).toMatchObject({ kind: 'PRACTICE', element: 'exercise' });
  });

  it('leaves any other unit as the map sent it, and the same book when nothing changes', () => {
    expect(withTypedPracticeUnits(BOOK, SOURCE)!.units[2]).toMatchObject({ element: null });
    expect(withTypedPracticeUnits(BOOK, [SOURCE[2]!])).toBe(BOOK);
  });
});

describe('g5.v16 book and source role reconciliation', () => {
  const model = { key: 'g5', version: 'g5.v16' };
  const book: KafuoBookStructure = {
    templateVersionId: '1',
    rules: [
      { kind: 'PRACTICE', element: 'exercise', required: false },
      { kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
      { kind: 'WORKED_EXAMPLE', element: 'worked_example', required: true },
    ],
    units: [
      ...['iff', 'example', 'check'].map((contentUnitId) => ({
        contentUnitId,
        kind: 'UNDERSTANDING_CHECK',
        element: 'try_it',
        partIndex: 1,
        required: true,
        pairedExampleUnitId: 'old',
      })),
      {
        contentUnitId: 'extra',
        kind: 'CONCEPT_DEVELOPMENT',
        element: 'supporting',
        partIndex: 1,
        required: false,
        attachesToUnitId: 'old',
      },
    ],
  };
  const refs = [
    { id: 'iff', role: 'CONCEPT_EXPLANATION', subtype: 'CORE_CONCEPT' },
    { id: 'example', role: 'WORKED_EXAMPLE', subtype: 'STANDARD_EXAMPLE' },
    { id: 'check', role: 'UNDERSTANDING_CHECK', subtype: 'CHECK_UNDERSTANDING' },
    { id: 'extra', role: 'PRACTICE_SET', subtype: 'INDEPENDENT_PRACTICE' },
  ];
  it('repairs the map before selection and pairs the genuine check with its actual example', () => {
    const fixed = withTypedPracticeUnits(book, refs, model)!;
    expect(fixed.units.map((u) => u.element)).toEqual([
      'key_concept',
      'worked_example',
      'try_it',
      'exercise',
    ]);
    expect(fixed.units.map((u) => u.pairedExampleUnitId)).toEqual([
      undefined,
      undefined,
      'example',
      undefined,
    ]);
    expect(fixed.units[3]).not.toHaveProperty('attachesToUnitId');
    expect(withTypedPracticeUnits(fixed, refs, model)).toBe(fixed);
    expect(book.units[0]?.element).toBe('try_it');
  });
  it('leaves older models, exclusions and templates without the rule alone', () => {
    expect(withTypedPracticeUnits(book, refs, { ...model, version: 'g5.v15' })).toBe(book);
    const ignored = { ...book, units: book.units.map((u) => ({ ...u, element: 'ignore' })) };
    expect(withTypedPracticeUnits(ignored, refs, model)).toBe(ignored);
    const noRules = { ...book, rules: [] };
    expect(withTypedPracticeUnits(noRules, refs, model)).toBe(noRules);
  });
  it('preserves required pre-upgrade applications and still rejects late teaching and missing coverage', () => {
    const legacy = {
      ...book,
      units: [
        {
          contentUnitId: 'idea',
          element: 'key_concept',
          kind: 'KEY_CONCEPT',
          partIndex: 1,
          required: true,
        },
        {
          contentUnitId: 'selected',
          element: 'exercise',
          kind: 'PRACTICE',
          partIndex: 1,
          required: false,
        },
        book.units[3]!,
      ],
    };
    const typed = withTypedPracticeUnits(legacy, refs, model, {
      taughtContentUnitIds: ['extra'],
      bookUnitFacts: {},
    })!;
    const coverage = teacherParityBook(typed, model, {}, undefined, 'MATH');
    const scene = (id: string, role = 'worked_example') =>
      ({
        id,
        type: 'whiteboard-episode',
        teachingRole: role,
        sourceContentUnitIds: [id],
      }) as SceneOutline;
    const idea = scene('idea', 'explanation'),
      selected = scene('selected'),
      extra = scene('extra');
    const codes = (plan: SceneOutline[]) =>
      findBookCoverageDiagnostics(plan, coverage).map((d) => d.code);
    expect(codes([idea, selected, extra])).toEqual([]);
    expect(codes([idea, selected])).toContain('BOOK_COVERAGE_INCOMPLETE');
    expect(codes([selected, extra, idea])).toContain('EXERCISES_MISPLACED');
    expect(codes([idea, selected, scene('extra', 'explanation')])).toContain('EXERCISES_MISPLACED');
  });

  it('anchors the opener explanation to the first teaching use, not the recap', () => {
    const units = [
      {
        contentUnitId: 'definition',
        kind: 'KEY_CONCEPT',
        element: 'key_concept',
        required: true,
        partIndex: 1,
      },
      {
        contentUnitId: 'why',
        kind: 'LESSON_OPENER',
        element: 'supporting',
        required: true,
        partIndex: 1,
        attachesToUnitId: 'definition',
      },
    ];
    const coverage = teacherParityBook({ ...book, units }, model, {}, undefined, 'MATH');
    const scene = (id: string, role: string) =>
      ({
        id: role,
        type: 'whiteboard-episode',
        teachingRole: role,
        sourceContentUnitIds: [id],
      }) as SceneOutline;
    const hook = {
      ...scene('why', 'orientation'),
      teachingStage: { key: 'lesson_opener', flowIndex: 0 },
    };
    const plan = [hook, scene('definition', 'explanation'), scene('definition', 'summary')];
    expect(findBookCoverageGaps(plan, coverage)).toMatchObject([
      { kind: 'missing_teaching', anchorIndex: 1, unit: { contentUnitId: 'why' } },
    ]);
    plan.splice(2, 0, scene('why', 'explanation'));
    expect(findBookCoverageGaps(plan, coverage)).toEqual([]);
  });
});

describe('printed order of attached opener units (lesson 200)', () => {
  const model = { key: 'g5', version: 'g5.v16' };
  const idea = {
    contentUnitId: '4480',
    partIndex: 1,
    element: 'key_concept',
    kind: 'KEY_CONCEPT',
    required: true,
  };
  const hook = {
    contentUnitId: '4479',
    partIndex: 1,
    element: 'supporting',
    kind: 'LESSON_OPENER',
    required: false,
    attachesToUnitId: '4480',
  };
  const book: KafuoBookStructure = {
    templateVersionId: '1',
    rules: [{ kind: 'KEY_CONCEPT', element: 'key_concept', required: true }],
    units: [idea, hook, { ...hook, contentUnitId: '4512' }],
  };
  const source = [
    { id: '4480', order: 6 },
    { id: '4479', order: 4 },
    { id: '4512', order: 5, role: 'CONCEPT_EXPLANATION', subtype: 'CORE_CONCEPT' },
  ];
  it('uses printed positions even when role recovery removes the attachment', () => {
    const fixed = withTypedPracticeUnits(book, source, model)!;
    expect(fixed.units.map((u) => u.contentUnitId)).toEqual(['4479', '4512', '4480']);
    expect(fixed.units[1]).toMatchObject({ element: 'key_concept', required: true });
    expect(withTypedPracticeUnits(fixed, source, model)).toBe(fixed);
    expect(book.units[0]).toBe(idea);
  });
  it('preserves older models, other parts and unverified positions', () => {
    const ids = (b: KafuoBookStructure) => b.units.map((u) => u.contentUnitId);
    expect(withTypedPracticeUnits(book, source, { ...model, version: 'g5.v12' })).toBe(book);
    expect(ids(withTypedPracticeUnits(book, source.slice(0, 2), model)!)).toEqual(ids(book));
    expect(
      ids(withTypedPracticeUnits(book, [...source, { id: '4480', order: 3 }], model)!),
    ).toEqual(ids(book));
    const other = { ...book, units: [idea, { ...hook, partIndex: 2 }] };
    expect(withTypedPracticeUnits(other, source, model)).toBe(other);
  });
});
