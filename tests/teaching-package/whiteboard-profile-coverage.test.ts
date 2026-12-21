// Mathematics teaching experience plan (20 Dec 2026), §14.4: coverage under a
// mathematics whiteboard instruction profile. The lesson 225 fixture holds ids, kinds and
// roles only, so the unit texts below are placeholders with the stored units' shape.
import { readFileSync } from 'node:fs';

import { whiteboardInstructionFeatures, whiteboardInstructionProfiles } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';

import {
  findBookCoverageDiagnostics,
  findBookCoverageGaps,
  requireTaughtUnits,
  SUBMIT_RECHECKED_GAP_KINDS,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import {
  bookPartMapFor,
  bookPartsRequirement,
} from '@/lib/server/teaching-package/book-part-placement';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import { correctionCoverageBook } from '@/lib/server/teaching-package/outline-correction';
import { isBoardReviewIssue } from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import {
  hasTaskMarker,
  hasTeachingContent,
  isExampleReferenceLabel,
  sideNoteSetsTask,
  versionProfileCoverage,
  whiteboardProfileCoverage,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type { GenerationInputSnapshot, KafuoBookStructure } from '@/lib/types/teaching-package';

const read = (name: string) =>
  JSON.parse(readFileSync('tests/fixtures/whiteboard-math-225/' + name, 'utf8'));
const lesson225 = read('coverage.json') as {
  book: KafuoBookStructure;
  taughtContentUnitIds: string[];
  outlines: SceneOutline[];
};
const stored = (
  read('evidence-pack.json') as {
    units: { unitId: string; role: string; subtype: string | null }[];
  }
).units;

const note = 'ملاحظة مطبوعة بجانب المثال تذكر معلومة عامة من واقع الحياة، بدون أي مهمة أو سؤال.';
const texts: Record<string, string> = {
  '6728': 'الربط مع الحياة\n' + note,
  '6729': 'المثال 1',
  '6736': 'الربط مع الحياة\nبينت إحدى الدراسات معلومة عامة ما بين 45–65 مرة.\n' + note,
};
const units = stored.map((unit) => ({
  id: unit.unitId,
  role: unit.role,
  subtype: unit.subtype,
  text: texts[unit.unitId] ?? 'نص الوحدة كما في الكتاب.',
}));
const model = { key: 'g5', version: 'g5.v16' };
const repaired = 'opposite-parts-book-missing_teaching-6719-r1';
const planned = lesson225.outlines.filter((outline) => outline.id !== repaired);

function coverageBook(profile: string | undefined) {
  const coverage = whiteboardProfileCoverage({
    profile,
    book: lesson225.book,
    units,
    essentialUnitIds: [],
  });
  const book = teacherParityBook(
    requireTaughtUnits(
      lesson225.book,
      lesson225.taughtContentUnitIds.filter((id) => !coverage.notRequiredIds.has(id)),
    ),
    model,
    null,
    null,
    'MATH',
  )!;
  return {
    coverage,
    book: coverage.explanationKeepsIdeaCredit
      ? { ...book, explanationKeepsIdeaCredit: true as const }
      : book,
  };
}
const untaught = (book: KafuoBookStructure, outlines: readonly SceneOutline[] = planned) =>
  findBookCoverageGaps(outlines, book)
    .filter((gap) => gap.kind === 'missing_teaching')
    .map((gap) => gap.unit.contentUnitId);

// A later profile adds drawing or thinking stops. Its coverage is the same as the first
// teaching profile's: the required set never depends on which later feature is on.
describe('coverage under every later teaching profile', () => {
  const later = whiteboardInstructionProfiles().filter(
    (profile) => profile !== 'math-board-1' && whiteboardInstructionFeatures(profile)?.teaching,
  );
  it.each(later)('is the same under %s as under math-board-1', (profile) => {
    const first = coverageBook('math-board-1');
    const own = coverageBook(profile);
    expect([...own.coverage.notRequiredIds].sort()).toEqual(
      [...first.coverage.notRequiredIds].sort(),
    );
    expect([...own.coverage.labelOnlyIds]).toEqual([...first.coverage.labelOnlyIds]);
    expect([...own.coverage.optionalSideNoteIds].sort()).toEqual(
      [...first.coverage.optionalSideNoteIds].sort(),
    );
    expect(own.coverage.explanationKeepsIdeaCredit).toBe(true);
    expect(untaught(own.book)).toEqual(untaught(first.book));
  });
});

describe('lesson 225 under math-board-1', () => {
  const { coverage, book } = coverageBook('math-board-1');

  it('classifies the bare example label and the two real-life links, and nothing else', () => {
    expect([...coverage.labelOnlyIds]).toEqual(['6729']);
    expect([...coverage.optionalSideNoteIds].sort()).toEqual(['6728', '6736']);
    expect(coverage.explanationKeepsIdeaCredit).toBe(true);
  });

  it('teaches idea 6719 on its own explanation, so no episode is inserted for it', () => {
    expect(untaught(book)).not.toContain('6719');
    expect(untaught(coverageBook(undefined).book)).toContain('6719');
  });

  it('requires neither the label nor the side notes, and still requires every idea', () => {
    const required = new Set(
      book.units.filter((unit) => unit.required).map((unit) => unit.contentUnitId),
    );
    for (const id of ['6728', '6729', '6736']) expect(required.has(id), id).toBe(false);
    for (const id of ['6713', '6714', '6715', '6716', '6717', '6718', '6719', '6720', '6721'])
      expect(required.has(id), id).toBe(true);
    // Leaving the notes out of the plan is not a gap, at plan time or at Submit.
    const withoutNotes = planned.map((outline) => ({
      ...outline,
      sourceContentUnitIds: (outline.sourceContentUnitIds ?? []).filter(
        (id) => !['6728', '6729', '6736'].includes(String(id)),
      ),
    }));
    const gaps = findBookCoverageGaps(withoutNotes, book);
    expect(gaps.map((gap) => gap.unit.contentUnitId)).not.toEqual(
      expect.arrayContaining(['6728', '6729', '6736']),
    );
    expect(
      gaps
        .filter((gap) => SUBMIT_RECHECKED_GAP_KINDS.has(gap.kind))
        .map((gap) => gap.unit.contentUnitId),
    ).not.toContain('6719');
  });

  it('changes nothing without a profile, or with one that has no teaching feature', () => {
    for (const profile of [undefined, 'math-board-0', 'math-board-999']) {
      const plain = coverageBook(profile);
      expect(plain.coverage.notRequiredIds.size).toBe(0);
      expect(plain.coverage.explanationKeepsIdeaCredit).toBe(false);
      expect('explanationKeepsIdeaCredit' in plain.book).toBe(false);
    }
  });

  it('marks the optional units in the planner’s parts list, and only then', () => {
    const flow = [
      { stage: 'lesson_opener', instructions: 'Open.' },
      { stage: 'outcome_visual_explanations', instructions: 'Teach.' },
    ] as never;
    // The lesson's one part, as the runner lists it: every unit the book map places in it.
    const parts = {
      parts: [
        {
          partIndex: 1,
          flowIndex: 1,
          objectiveRef: '269',
          unitIds: lesson225.taughtContentUnitIds,
        },
      ],
      units: new Map(),
    } as unknown as NonNullable<ReturnType<typeof bookPartMapFor>>;
    const plain = bookPartsRequirement(parts, flow, null, null, {});
    expect(plain).toContain('units 6708, 6709,');
    expect(plain).not.toMatch(/label only|optional side note/);
    const marked = bookPartsRequirement(parts, flow, null, null, {
      labelOnlyUnitIds: coverage.labelOnlyIds,
      optionalSideNoteUnitIds: coverage.optionalSideNoteIds,
    });
    expect(marked).toContain('6729 (label only)');
    expect(marked).toContain('6728 (optional side note)');
    expect(marked).toContain('6736 (optional side note)');
    expect(marked).toContain('leaving one out is never an omission');
    expect(marked.replace(/ \((label only|optional side note)\)/g, '').split('\n')).toEqual(
      expect.arrayContaining(plain.split('\n')),
    );
  });
});

describe('what never becomes optional', () => {
  const book = (unit: Record<string, unknown>, attached?: Record<string, unknown>) =>
    ({
      templateVersionId: '5',
      rules: [],
      units: [
        {
          contentUnitId: '1',
          kind: 'WORKED_EXAMPLE',
          element: 'worked_example',
          required: true,
          partIndex: 1,
        },
        ...(attached ? [attached] : []),
        {
          contentUnitId: '9',
          kind: 'REAL_WORLD_LINK',
          element: 'supporting',
          required: false,
          partIndex: 1,
          attachesToUnitId: '1',
          ...unit,
        },
      ],
    }) as unknown as KafuoBookStructure;
  const classify = (
    text: string,
    options: {
      unit?: Record<string, unknown>;
      attached?: Record<string, unknown>;
      role?: string;
      subtype?: string;
      essential?: string[];
    } = {},
  ) =>
    whiteboardProfileCoverage({
      profile: 'math-board-1',
      book: book(options.unit ?? {}, options.attached),
      units: [
        {
          id: '9',
          role: options.role ?? 'REFERENCE',
          subtype: options.subtype ?? 'REAL_WORLD_LINK',
          text,
        },
      ],
      essentialUnitIds: options.essential ?? [],
    });

  it('accepts a plain real-life link printed beside an example', () => {
    expect([...classify(note).optionalSideNoteIds]).toEqual(['9']);
  });

  it('keeps a link that carries its own question, numbered item or task', () => {
    for (const text of [
      note + ' كم ساعة يحتاج المتدرب؟',
      note + '\n1) بند مطلوب من الطالب',
      note + ' احسب عدد الساعات في أسبوعين.',
      'أوجد المدة الكلية. ' + note,
      note + '\nحل المسألة التالية باستعمال المعطيات.',
      note + ' ثم قارن بين القيمتين.',
    ])
      expect(classify(text).notRequiredIds.size, text).toBe(0);
  });

  it('reads ordinary words that only look like task verbs as ordinary words', () => {
    for (const text of [
      note + ' ما بين 30 إلى 37 ساعة، مثل البرك أو الشواطئ.',
      'بينت إحدى الدراسات أن الفريق يهاجم كثيرًا. ' + note,
      note + ' وهذا حل معروف عند المدربين.',
    ])
      expect([...classify(text).optionalSideNoteIds], text).toEqual(['9']);
    expect(hasTaskMarker('ما بين 45–65 مرة في المباراة')).toBe(false);
  });

  it('keeps a link attached to a check or an exercise, an essential unit and a required unit', () => {
    const check = {
      contentUnitId: '5',
      kind: 'UNDERSTANDING_CHECK',
      element: 'try_it',
      required: true,
      partIndex: 1,
    };
    const exercise = {
      contentUnitId: '5',
      kind: 'PRACTICE',
      element: 'exercise',
      required: false,
      partIndex: 1,
    };
    for (const attached of [check, exercise])
      expect(
        classify(note, { unit: { attachesToUnitId: '5' }, attached }).notRequiredIds.size,
      ).toBe(0);
    expect(classify(note, { essential: ['9'] }).notRequiredIds.size).toBe(0);
    expect(classify(note, { unit: { required: true } }).notRequiredIds.size).toBe(0);
  });

  // Code review fix CR-04. Synthetic texts with the shape of stored units 3410 and 3565 (a
  // real-life paragraph printed in one unit with a concept summary and definitions) and of
  // 6528 and 6553 (a numbered exercise, a proof table). No stored text is copied.
  const seasons =
    'الربط مع الحياة\nفصول السنة بالترتيب:\nالشتاء: 21 ديسمبر – 20 مارس\nالربيع: 21 مارس – 20 يونيو';
  const mixed = {
    'a concept summary with definitions':
      seasons +
      '\nملخص المفهوم: نفي العبارة وعبارة الوصل. نفي العبارة عبارة تفيد معنى مضادًا لمعنى العبارة الأصلية.',
    'definitions in symbols': seasons + '\nعبارة الوصل: p \\land q، وتُقرأ p و q',
    'a definition': note + '\nتسمى الزاوية التي قياسها تسعون درجة زاوية قائمة.',
    'a caution': note + '\nتنبيه: لا تخلط بين الضلع المقابل والضلع المجاور.',
    'a study tip': note + '\nإرشادات للدراسة: ارسم الشكل قبل البدء.',
    'a theorem': note + '\nنظرية: مجموع قياسات زوايا المثلث ثابت.',
    'a proof table': note + '\nالمبررات العبارات (1) معطى (2) تعريف نقطة المنتصف',
    notation: note + '\n\\angle A \\cong \\angle C',
    'an equation': note + ' حيث 3 × 4 = 12',
    'a second task after «ثم»': note + ' اقرأ الجدول ثم حل المعادلة.',
    'a numbered task, bracket first': note + '\n(2 حل المعادلة',
    'a numbered exercise in brackets':
      'الربط مع الحياة\n(12) دراجات هوائية: يشكّل أنبوب المقعد مثلثًا مع الدعامتين، فبيّن أن الدعامتين لهما الطول نفسه.',
    'a task after «ف»': note + ' فبيّن أن الضلعين متطابقان.',
  };

  it.each(Object.entries(mixed))('keeps a mixed unit required: %s', (_, text) => {
    const result = classify(text);
    expect(result.notRequiredIds.size).toBe(0);
    expect(result.optionalSideNoteIds.size).toBe(0);
  });

  it('reads the two task forms the review found unmatched', () => {
    expect(hasTaskMarker('ثم حل المعادلة')).toBe(true);
    expect(hasTaskMarker('(2 حل المعادلة')).toBe(true);
    expect(hasTaskMarker('(12) دراجات هوائية')).toBe(true);
    // Ordinary prose stays ordinary.
    expect(hasTaskMarker('وهذا حل معروف عند المدربين')).toBe(false);
    expect(hasTaskMarker('افتتح الملعب عام (2030) بحضور كبير')).toBe(false);
    expect(hasTeachingContent(seasons)).toBe(false);
    expect(hasTeachingContent(note)).toBe(false);
  });

  // Second review R2-07: a reminder, a plural task and a numbered or labelled statement
  // stay required. Fourth review (F4-06, F4-07): only what the unit PRINTS is read. The
  // ten sentences this list used to hold with no printed mark of any kind are below, under
  // «a plain sentence is not classified by its words».
  const curricular = {
    command: 'استعملوا القوارب في الصيد قديما. احسبي عدد القوارب.',
    colloquial: 'طلع قيمة س الحين.',
    'a study reminder': 'تذكر أن العدد الزوجي يقبل القسمة على اثنين.',
    'a reminder to the class': note + ' وتذكّروا أنّ الزاوية القائمة قياسها تسعون درجة.',
    'a remark': note + '\nلاحظ أن الضلع الأطول يقابل الزاوية الأكبر.',
    'a task addressed to the class, after the story': note + ' ثم احسبوا عدد الساعات.',
    'a numbered corollary': note + '\nنتيجة 5.1 الزاويتان الحادتان في المثلث القائم متتامتان.',
    'a rule under its heading': note + '\nقاعدة: حاصل ضرب عددين سالبين عدد موجب.',
  };

  it.each(Object.entries(curricular))('keeps curricular text required: %s', (_, text) => {
    const result = classify(text);
    expect(result.notRequiredIds.size).toBe(0);
    expect(result.optionalSideNoteIds.size).toBe(0);
  });

  // Fourth review, F4-06 and F4-07. These ten were expected required. Each was required
  // only through a count of mathematics words or through a plural that is also a past
  // tense, and the same two readings made «طول النهر يساوي عشرة أمتار» and «استعملوا
  // القوارب قديما في الصيد» required. No existing data tells «المربع مستطيل» from «الأسد
  // حيوان» or "use" from "they used", so a sentence with no printed mark is not gated: it
  // is an optional side note, and the planner, which reads it, decides. With or without
  // «هو», «كل» or a different noun the answer is the same.
  const unmarked = {
    definition: 'النصف هو أحد جزأين متساويين.',
    'the same definition without «هو»': 'النصف أحد جزأين متساويين.',
    property: 'كل مربع مستطيل.',
    'the same property without «كل»': 'المربع مستطيل.',
    relation: 'الوتر يقابل القائمة.',
    caution: 'لا تنس قلب الإشارة عند الضرب في سالب.',
    geometry: 'التوازي يمنع التقاطع.',
    mixed: 'طول الطريق يساوي عشرة أمتار. كل مربع مستطيل.',
    'a plural that is also a past tense': 'استعملوا المسطرة لرسم مثلث.',
    'a plain statement of mathematics': 'مجموع قياسات زوايا المثلث مئة وثمانون درجة.',
    'a statement of mathematics after the story':
      note + '\nفي المثلث القائم الزاوية يكون الوتر أطول الأضلاع.',
    'a second plural that is also a past tense': 'رتبوا زوايا المثلث من الأصغر إلى الأكبر',
  };

  it.each(Object.entries(unmarked))(
    'a plain sentence is not classified by its words: %s',
    (_, text) => {
      expect(hasTeachingContent(text)).toBe(false);
      expect(sideNoteSetsTask(text)).toBe(false);
      const result = classify(text);
      expect([...result.optionalSideNoteIds]).toEqual(['9']);
      expect([...result.notRequiredIds]).toEqual(['9']);
    },
  );

  it('reads a word of many meanings as ordinary prose away from a heading', () => {
    for (const text of [
      'بلغت نتيجة المباراة هدفين.',
      'نتيجة المباراة كانت فوز الفريق.',
      'طول الطريق يساوي عشرة أمتار.',
      'استعملوا القوارب في الصيد قديما.',
      note + ' وكانت نتيجة المباراة هدفين مقابل هدف.',
      'تقع قاعدة البرج على أرض صلبة، ويزوره الناس كل عام.',
      note + ' وهذا مثال على أهمية التدريب.',
      'دقة ساعة الرمل الزجاجية تعتمد على ثبات معدل تدفق الرمل الذي يعتمد على نسبة قطر الثقب إلى قطر حبات الرمل المستعملة.',
      'استعمال بعض المهارات الأساسية عند طي مناديل المائدة يضفي لمسة من الجمال. وكثير من هذه الطيات تأخذ شكل المثلث.',
      'يقوم هؤلاء الفنيون بالتأكد من أن الزوايا التي يشكلها الضوء في مواضعها الصحيحة.',
    ]) {
      expect(hasTeachingContent(text), text).toBe(false);
      expect([...classify(text).optionalSideNoteIds], text).toEqual(['9']);
    }
    // The same harmless note beside a worked example: optional, and nothing else moves.
    const beside = classify('بلغت نتيجة المباراة هدفين.');
    expect([...beside.notRequiredIds]).toEqual(['9']);
    expect(beside.labelOnlyIds.size).toBe(0);
  });

  it('still accepts pure background, with dates, ranges and plain numbers', () => {
    for (const text of [
      seasons,
      note + ' ما بين 45–65 مرة في المباراة الواحدة.',
      'الربط مع الحياة\nتتراوح مدة البرنامج عادة ما بين 30 إلى 37 ساعة، تبعًا لطبيعة الوسط المائي مثل البرك أو شواطئ البحار.',
      // A measurement, an abbreviation and an image caption are not notation.
      note + ' عند درجة حرارة تفوق 500^{\\circ}\\text{C}.',
      note + ' تصل إشارات بث إذاعة FM إلى (48 - 64)\\text{ km} تقريبًا.',
      note + '\nA 3D render of the building',
    ])
      expect([...classify(text).optionalSideNoteIds], text).toEqual(['9']);
  });

  it('keeps a unit whose own kind in the book map is not a real-life link', () => {
    for (const kind of ['STUDY_GUIDANCE', 'THEOREM', 'KEY_CONCEPT', 'CAUTION', null])
      expect(classify(note, { unit: { kind } }).notRequiredIds.size, String(kind)).toBe(0);
    for (const element of ['key_concept', 'worked_example', 'try_it', 'exercise', null])
      expect(classify(note, { unit: { element } }).notRequiredIds.size, String(element)).toBe(0);
  });

  it('keeps a unit another unit is attached to or paired with, or that is paired itself', () => {
    const tip = {
      contentUnitId: '5',
      kind: 'STUDY_GUIDANCE',
      element: 'supporting',
      required: false,
      partIndex: 1,
      attachesToUnitId: '9',
    };
    expect(classify(note, { attached: tip }).notRequiredIds.size).toBe(0);
    const paired = { ...tip, attachesToUnitId: undefined, pairedExampleUnitId: '9' };
    expect(classify(note, { attached: paired }).notRequiredIds.size).toBe(0);
    expect(classify(note, { unit: { pairedExampleUnitId: '1' } }).notRequiredIds.size).toBe(0);
  });

  it('never touches a caution, a study tip, a main idea or an idea unit', () => {
    for (const [role, subtype] of [
      ['REFERENCE', 'STUDY_GUIDANCE'],
      ['REFERENCE', 'CAUTION'],
      ['REFERENCE', 'MATH_READING'],
      ['CONCEPT_EXPLANATION', 'CORE_CONCEPT'],
      ['CONCEPT_EXPLANATION', 'REAL_WORLD_LINK'],
    ])
      expect(classify(note, { role, subtype }).notRequiredIds.size, subtype).toBe(0);
  });

  it('recognises a bare example reference and nothing longer', () => {
    for (const label of ['المثال 1', 'المثالان 2، 3', 'مثال ٤', ' الأمثلة 1-3 '])
      expect(isExampleReferenceLabel(label), label).toBe(true);
    for (const text of [
      'المثال 1: أوجد قيمة س',
      'مثال من واقع الحياة',
      '6-3',
      'انظر المثال 1 في الصفحة',
    ])
      expect(isExampleReferenceLabel(text), text).toBe(false);
    expect([...classify('المثال 1').labelOnlyIds]).toEqual(['9']);
    // A label the book map itself requires, or an essential one, stays required.
    expect(classify('المثال 1', { essential: ['9'] }).notRequiredIds.size).toBe(0);
  });
});

// Fourth review, F4-06 and F4-07, through the real consumers. Lesson 225 with the real-life
// link 6728 (printed beside worked example 6726) carrying the text under test, and a plan
// that leaves the note out. Read: the run's required set and coverage book (the
// BOOK_COVERAGE_INCOMPLETE diagnostic, which repair and the pause act on), a correction's
// re-check of the pinned set, Submit's rule for the stored package, and the unit list the
// planner is given. Every text is synthetic.
describe('a side note at the plan gate, a correction, Submit and the planner list', () => {
  type Book = KafuoBookStructure;
  const flow = [
    { stage: 'lesson_opener', instructions: 'Open.' },
    { stage: 'outcome_visual_explanations', instructions: 'Teach.' },
  ] as never;
  const parts = {
    parts: [
      { partIndex: 1, flowIndex: 1, objectiveRef: '269', unitIds: lesson225.taughtContentUnitIds },
    ],
    units: new Map(),
  } as unknown as NonNullable<ReturnType<typeof bookPartMapFor>>;
  const snapshot = {
    teachingModel: model,
    subjectCode: 'MATH',
    resolvedTeachingMode: 'whiteboard',
    whiteboardInstructionProfile: 'math-board-3',
    teachingFlow: [
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach.',
        skillPolicy: {
          required: [
            {
              role: 'primary',
              scope: 'every_instructional_scene',
              skill: { skillId: 'mathematics-academic-teaching', version: 'v6' },
            },
          ],
          preferred: [],
          allowed: [{ skillId: 'mathematics-academic-teaching', version: 'v6' }],
          combinationRestrictions: [],
        },
      },
    ],
  } as unknown as GenerationInputSnapshot;
  const unit = (book: Book, id: string, change: Record<string, unknown>): Book => ({
    ...book,
    units: book.units.map((placed) =>
      placed.contentUnitId === id
        ? ({ ...placed, ...change } as (typeof book.units)[number])
        : placed,
    ),
  });

  function through(
    text: string,
    change: {
      book?: (book: Book) => Book;
      essential?: string[];
      source?: { role?: string; subtype?: string };
      profile?: string;
    } = {},
  ) {
    const book = change.book ? change.book(lesson225.book) : lesson225.book;
    const essential = change.essential ?? [];
    const withText = units.map((each) =>
      each.id === '6728' ? { ...each, ...change.source, text } : each,
    );
    const coverage = whiteboardProfileCoverage({
      profile: change.profile ?? 'math-board-3',
      book,
      units: withText,
      essentialUnitIds: essential,
    });
    // The runner's required set: every listed unit the classification does not leave
    // out, and the essential set.
    const taught = [
      ...new Set([
        ...lesson225.taughtContentUnitIds.filter((id) => !coverage.notRequiredIds.has(id)),
        ...essential,
      ]),
    ];
    const run = {
      ...teacherParityBook(requireTaughtUnits(book, taught), model, null, null, 'MATH')!,
      explanationKeepsIdeaCredit: true as const,
    };
    const plan = planned.map((outline) => ({
      ...outline,
      sourceContentUnitIds: (outline.sourceContentUnitIds ?? []).filter(
        (id) => String(id) !== '6728',
      ),
    }));
    const incomplete = (judged: Parameters<typeof findBookCoverageDiagnostics>[1]) =>
      findBookCoverageDiagnostics(plan, judged).filter(
        (found) => found.code === 'BOOK_COVERAGE_INCOMPLETE' && found.message.includes('6728'),
      ).length;
    const pinned = (ids: string[], credit: boolean) =>
      correctionCoverageBook(
        {
          essentialContentUnitIds: essential,
          bookUnitFacts: undefined,
          taughtContentUnitIds: ids,
          ...(credit ? { explanationKeepsIdeaCredit: true } : {}),
        },
        book,
        model,
        undefined,
        { parts: [], units: new Map() } as never,
        'MATH',
      )!;
    // Submit: the same classification from the retained rows of the stored package.
    const stored = versionProfileCoverage({
      snapshot: { ...snapshot, whiteboardInstructionProfile: change.profile ?? 'math-board-3' },
      teachingModel: model,
      book,
      units: withText.map((each) => ({
        unitId: each.id,
        role: each.role,
        subtype: each.subtype,
        normalizedText: each.text,
      })),
      essentialUnitIds: essential,
    });
    const submitBook = pinned(
      [
        ...new Set([
          ...lesson225.taughtContentUnitIds.filter((id) => !stored.notRequiredIds.has(id)),
          ...essential,
        ]),
      ],
      stored.explanationKeepsIdeaCredit,
    );
    const list = bookPartsRequirement(parts, flow, null, null, {
      labelOnlyUnitIds: coverage.labelOnlyIds,
      optionalSideNoteUnitIds: coverage.optionalSideNoteIds,
    });
    return {
      required: taught.includes('6728'),
      planGap: incomplete(run),
      correctionGap: incomplete(pinned(taught, true)),
      submitGap: findBookCoverageGaps(plan, submitBook).filter(
        (gap) => SUBMIT_RECHECKED_GAP_KINDS.has(gap.kind) && gap.unit.contentUnitId === '6728',
      ).length,
      listedOptional: list.includes('6728 (optional side note)'),
    };
  }
  /** Left out freely: no required id, no gap anywhere, offered to the planner as optional. */
  const background = {
    required: false,
    planGap: 0,
    correctionGap: 0,
    submitGap: 0,
    listedOptional: true,
  };
  /** Protected: required, a gap at every gate when left out, listed as a unit to teach. */
  const protectedUnit = {
    required: true,
    planGap: 1,
    correctionGap: 1,
    submitGap: 1,
    listedOptional: false,
  };

  // F4-06, the five sentences of the review, then the same information said with other
  // objects, other measures, other verbs and every position of the adverb.
  const objects = ['الطريق', 'النهر', 'الوادي', 'الجسر', 'السور', 'القناة', 'الشاطئ', 'الممر'];
  const measured = [
    ...objects.map((object) => `طول ${object} يساوي عشرة أمتار.`),
    ...objects.map((object) => `يبلغ عرض ${object} عشرين مترًا.`),
    'ارتفاع الجبل يساوي ثلاثة آلاف متر.',
    'مساحة الحديقة تساوي مئة متر مربع.',
    'المدينة مربعة الشكل ولها أربعة أبواب.',
    'عدد اللاعبين في الفريق أحد عشر لاعبًا.',
  ];
  const narrated = ['استعملوا', 'استخدموا', 'واستعملوا'].flatMap((verb) => [
    `${verb} القوارب في الصيد قديما.`,
    `${verb} القوارب قديما في الصيد.`,
    `قديما ${verb} القوارب في الصيد.`,
    `${verb} قديما القوارب في الصيد.`,
    `في الماضي ${verb} الحبال لقياس الأرض.`,
    `${verb} الجمال في السفر منذ القدم.`,
    `${verb} الحجارة في بناء السور.`,
  ]);
  const otherPastPlurals = [
    'رتبوا الخيام حول البئر قبل الغروب.',
    'حددوا موعد الرحلة بعد صلاة الفجر.',
    'قارنوا بين المدن ثم اختاروا أقربها.',
    'أوجدوا طريقًا جديدًا إلى الساحل.',
    'سمي البرج بهذا الاسم منذ افتتاحه.',
    'جدي كان يعمل في صيد السمك.',
  ];
  const openers = [
    'نتيجة المباراة كانت فوز الفريق.',
    'كانت نتيجة المباراة فوز الفريق.',
    'نتيجة السباق كانت مفاجئة للجميع.',
    'نتيجة الاختبار ظهرت بعد أسبوع.',
    'قاعدة البرج عريضة ومتينة.',
    'مثال ذلك برج المملكة في الرياض.',
    'الحل الوحيد كان بناء جسر جديد.',
    'تمرين السباحة يقوي العضلات.',
    'خاصية التصوير الليلي جديدة في هذا الهاتف.',
  ];

  it.each([...measured, ...narrated, ...otherPastPlurals, ...openers])(
    'background with no printed mark is not required, whatever its noun or word order: %s',
    (text) => {
      expect(through(text)).toEqual(background);
      // Also under its printed heading, as the stored units carry it.
      expect(through('الربط مع الحياة\n' + text)).toEqual(background);
    },
  );

  // F4-07. What the unit prints keeps it protected at every gate.
  const printed = {
    'a definition by its formula': 'تسمى الزاوية التي قياسها تسعون درجة زاوية قائمة.',
    'a definition under its label': 'تعريف: النصف أحد جزأين متساويين.',
    'a property under its label': 'خاصية: كل مربع مستطيل.',
    'a numbered theorem': 'نظرية 3.1 الوتر يقابل الزاوية القائمة.',
    'a rule under its label': 'قاعدة: حاصل ضرب عددين سالبين عدد موجب.',
    'a warning under its label': 'تنبيه: لا تنس قلب الإشارة عند الضرب في سالب.',
    'a warning word': 'انتبه إلى قلب الإشارة عند الضرب في سالب.',
    'a study tip': 'إرشادات للدراسة\nالتوازي يمنع التقاطع.',
    'a reminder': 'تذكر أن التوازي يمنع التقاطع.',
    'a formula in symbols': 'A = l \\times w',
    'a formula in words and signs': 'المساحة = الطول × العرض',
    'a formula in letters': 'م = ل × ض',
    'an inequality': 'طول الضلع الثالث < مجموع طولي الضلعين الآخرين',
    'a command': 'أوجد طول الجسر.',
    'a command with an instrument': 'استعمل المسطرة لرسم مثلث.',
    'a command to order': 'رتب زوايا المثلث من الأصغر إلى الأكبر',
    'a command to the class': 'احسبوا عدد القوارب.',
    'a second command to the class': 'اكتبوا الناتج في الدفتر.',
    'a third command to the class': 'ارسموا مثلثًا قائم الزاوية.',
    'a command to a girl': 'احسبي عدد القوارب.',
    'a second command to a girl': 'استعملي المسطرة لرسم مثلث.',
    'a third command to a girl': 'حدّدي أكبر زاوية في الشكل.',
    'a fourth command to a girl': 'أوجدي طول الجسر.',
    'a command after a story': 'استعملوا القوارب في الصيد قديما. احسبي عدد القوارب.',
    'a command after a story, in one sentence': 'قديما استعملوا القوارب في الصيد ثم احسب عددها.',
    'a question': 'كم يبلغ طول النهر؟',
    'a numbered item': '(3) جسور: طول الجسر مئة متر.',
    'a numbered item, number first': '2) طول النهر عشرة أمتار',
    'a numbered item that opens with a plural': '(2 رتبوا الأعداد من الأصغر إلى الأكبر',
    'a show-that task': 'فبيّن أن الضلعين متطابقان.',
  };

  it.each(Object.entries(printed))('printed teaching content stays protected: %s', (_, text) => {
    expect(through(text)).toEqual(protectedUnit);
    expect(through('الربط مع الحياة\n' + text)).toEqual(protectedUnit);
    expect(through(note + '\n' + text)).toEqual(protectedUnit);
  });

  // The structure decides before any text is read: the same plain background note is
  // protected wherever the source or the book map says it is more than a side note.
  const structure: Record<string, Parameters<typeof through>[1]> = {
    'the book map requires it': { book: (book) => unit(book, '6728', { required: true }) },
    'it is essential': { essential: ['6728'] },
    'it is printed beside a check (the story of that check)': {
      book: (book) => unit(book, '6728', { attachesToUnitId: '6727' }),
    },
    'it is printed beside an exercise': {
      book: (book) => unit(book, '6728', { attachesToUnitId: '6735' }),
    },
    'another unit depends on it': {
      book: (book) => unit(book, '6720', { attachesToUnitId: '6728' }),
    },
    'an exercise is paired with it': {
      book: (book) => unit(book, '6735', { pairedExampleUnitId: '6728' }),
    },
    'it is paired itself': { book: (book) => unit(book, '6728', { pairedExampleUnitId: '6726' }) },
    'the book map names it a study tip': {
      book: (book) => unit(book, '6728', { kind: 'STUDY_GUIDANCE' }),
    },
    'the book map names it a theorem': { book: (book) => unit(book, '6728', { kind: 'THEOREM' }) },
    'the book map gives it another element': {
      book: (book) => unit(book, '6728', { element: 'key_concept' }),
    },
    'the source names it a caution': { source: { subtype: 'CAUTION' } },
    'the source names it an idea': { source: { role: 'CONCEPT_EXPLANATION' } },
  };

  it.each(Object.entries(structure))('a plain note stays protected when %s', (_, change) => {
    expect(through(note)).toEqual(background);
    expect(through(note, change)).toEqual(protectedUnit);
    expect(through('طول النهر يساوي عشرة أمتار.', change)).toEqual(protectedUnit);
  });

  // The limit of this rule, stated as a test so that it changes only on purpose (fourth
  // review, F4-07). A sentence of mathematics with no printed mark of any kind, inside a
  // unit the source AND the book map both name a real-life link beside an example, cannot
  // be told from background by any existing data. It is not gated; the planner reads it
  // and is told to cite it when it supports the mathematics. The same sentence in a unit of
  // its own kind, or under a label, a number or a symbol, is protected (above and below).
  const noPrintedMark = [
    'النصف هو أحد جزأين متساويين.',
    'النصف أحد جزأين متساويين.',
    'كل مربع مستطيل.',
    'المربع مستطيل.',
    'الوتر يقابل القائمة.',
    'التوازي يمنع التقاطع.',
    'لا تنس قلب الإشارة عند الضرب في سالب.',
    'القيمة المطلقة لا تكون سالبة.',
    'لا تقسم على صفر.',
    'مساحة المستطيل تساوي الطول في العرض.',
    'استعملوا المسطرة لرسم مثلث.',
    'رتبوا زوايا المثلث من الأصغر إلى الأكبر',
    'أوجدوا طول الجسر.',
  ];

  it.each(noPrintedMark)(
    'a sentence with no printed mark is left to the planner and never gated: %s',
    (text) => {
      expect(through(text)).toEqual(background);
      // In a unit of its own kind, required by the map or essential, it is protected.
      for (const change of [
        structure['the source names it a caution'],
        structure['the book map names it a theorem'],
        structure['the book map requires it'],
        structure['it is essential'],
        structure['it is printed beside a check (the story of that check)'],
      ])
        expect(through(text, change)).toEqual(protectedUnit);
    },
  );

  // The second limit, of the same kind. A heading word followed by more words is one shape
  // for a box label and for ordinary prose: «مفهوم أساسي» above its text and «نتيجة
  // المباراة» above a score, «خاصية التوزيع: …» and «نتيجة السباق: …». No form tells them
  // apart, so that shape decides nothing and none of them is required (independent review
  // F-R1: the score lines must not become a coverage gap). Only the word with its own
  // number or colon is a label.
  it('reads a heading word followed by more words as no label, on one line or on its own line', () => {
    for (const text of [
      'مفهوم أساسي الزاويتان المتقابلتان بالرأس متطابقتان.',
      'نظرية فيثاغورس تربط أضلاع المثلث القائم.',
      'نتيجة المباراة\nفاز الفريق بهدفين مقابل هدف.',
      'نتيجة المباراة: فاز الفريق بهدفين.',
      'نتيجة السباق النهائي:\nفاز المتسابق الأول.',
      'قاعدة البرج\nعريضة ومتينة.',
      // The same shape with mathematics under it: the known limit, kept on purpose.
      'مفهوم أساسي\nالزاويتان المتقابلتان بالرأس متطابقتان.',
      'مفهوم أساسي: الزاويتان المتقابلتان بالرأس متطابقتان.',
      'خاصية التوزيع: الضرب يتوزع على الجمع.',
    ]) {
      expect(through(text), text).toEqual(background);
      expect(through('الربط مع الحياة\n' + text), text).toEqual(background);
    }
    for (const text of [
      'نظرية 1.3 الزاويتان المتقابلتان بالرأس متطابقتان.',
      'نتيجة: الزاويتان الحادتان متتامتان.',
      'مفهوم: الزاويتان المتقابلتان بالرأس متطابقتان.',
    ])
      expect(through(text), text).toEqual(protectedUnit);
  });

  // The third limit (independent review F-R3). An opening-list word with «وا» or «ي» is
  // an ordinary word as often as a command («جدي», «سمي», «بيني», «مثلي», «حلي»), so in a
  // real-life note it is no evidence of a task. The same command with an item number or
  // a question mark, or in the list's own form, stays a task.
  it('reads an opening-list word with an ending as no task, and its numbered form as one', () => {
    for (const text of ['رتبي الأعداد تصاعديا.', 'حلوا المعادلة.', 'تحققوا من إجابتكم.'])
      expect(through(text), text).toEqual(background);
    for (const text of ['1) رتبي الأعداد تصاعديا.', 'رتب الأعداد تصاعديا.', 'حل المعادلة.'])
      expect(through(text), text).toEqual(protectedUnit);
  });

  it('keeps the check 6727 and its printed story required, with or without the note', () => {
    for (const text of [note, 'طول النهر يساوي عشرة أمتار.', 'أوجد طول الجسر.']) {
      const coverage = whiteboardProfileCoverage({
        profile: 'math-board-3',
        book: lesson225.book,
        units: units.map((each) => (each.id === '6728' ? { ...each, text } : each)),
        essentialUnitIds: [],
      });
      expect(coverage.notRequiredIds.has('6727')).toBe(false);
      const book = teacherParityBook(
        requireTaughtUnits(
          lesson225.book,
          lesson225.taughtContentUnitIds.filter((id) => !coverage.notRequiredIds.has(id)),
        ),
        model,
        null,
        null,
        'MATH',
      )!;
      const withoutCheck = planned.map((outline) => ({
        ...outline,
        sourceContentUnitIds: (outline.sourceContentUnitIds ?? []).filter(
          (id) => String(id) !== '6727',
        ),
      }));
      expect(
        findBookCoverageGaps(withoutCheck, book).map((gap) => gap.unit.contentUnitId),
      ).toContain('6727');
    }
  });

  it('changes nothing for an attempt without the teaching feature', () => {
    for (const profile of ['math-board-0', 'math-board-999']) {
      for (const text of [note, 'طول النهر يساوي عشرة أمتار.', 'المربع مستطيل.'])
        expect(through(text, { profile })).toEqual({ ...protectedUnit });
    }
  });

  // The form `hasTaskMarker` reads for the board's questions is not changed by this rule:
  // coverage reads its own, narrower evidence.
  it('reads a form of two readings as no task, and leaves `hasTaskMarker` as it is', () => {
    const commandOnly = ['احسبوا', 'اكتبوا', 'ارسموا', 'اذكروا', 'ابحثوا', 'اشرحوا', 'انسخوا'];
    for (const verb of commandOnly) {
      expect(sideNoteSetsTask(verb + ' ما في الجدول.'), verb).toBe(true);
      expect(hasTaskMarker(verb + ' ما في الجدول.'), verb).toBe(true);
    }
    const twoReadings = [
      'استعملوا',
      'استخدموا',
      'حددوا',
      'وضحوا',
      'فسروا',
      'صنفوا',
      'قارنوا',
      'ناقشوا',
      'أوجدوا',
      'أثبتوا',
      'أكملوا',
      'برهنوا',
      'رتبوا',
      'بينوا',
      'مثلوا',
      'قدروا',
      'سموا',
      'عينوا',
      'جدي',
      'سمي',
      'مثلي',
      'بيني',
    ];
    for (const form of twoReadings) {
      expect(sideNoteSetsTask(form + ' ما في الجدول.'), form).toBe(false);
      expect(hasTaskMarker(form + ' ما في الجدول.'), form).toBe(true);
    }
    // Whatever coverage reads as a task, the shared marker reads as one too.
    for (const text of [...Object.values(printed), ...measured, ...narrated, ...openers])
      if (sideNoteSetsTask(text)) expect(hasTaskMarker(text), text).toBe(true);
    // The singular of the fixed list is a task as approved, also in a story («حدد العلماء»):
    // the list is read broadly, and that reading is not new.
    expect(sideNoteSetsTask('حدد العلماء عمر الجبل بدقة.')).toBe(true);
    expect(sideNoteSetsTask('حدّد أكبر زاوية في الشكل.')).toBe(true);
  });

  it('reads a heading word as a label only where the book prints a label', () => {
    for (const text of ['نظرية 3.1 الوتر يقابل الزاوية القائمة.', 'نتيجة: الزاويتان متتامتان.'])
      expect(hasTeachingContent(text), text).toBe(true);
    for (const text of [
      'مفهوم أساسي\nالنصف أحد جزأين متساويين.',
      'خاصية التوزيع: الضرب يتوزع على الجمع.',
      'نتيجة المباراة\nفاز الفريق بهدفين.',
    ])
      expect(hasTeachingContent(text), text).toBe(false);
    // A check heading is still read, by the task rule: the unit stays required.
    expect(through(note + '\nتحقق من فهمك\nالوتر يقابل الزاوية القائمة.')).toEqual(protectedUnit);
    for (const text of openers) expect(hasTeachingContent(text), text).toBe(false);
    for (const text of measured) expect(hasTeachingContent(text), text).toBe(false);
  });
});

// Review of 27 Nov 2026 (unit 6758): the profile narrows the rule for explanations only.
describe('a slide that sets or solves a check still teaches no idea', () => {
  const book = {
    ...teacherParityBook(
      {
        templateVersionId: '5',
        rules: [],
        units: [
          {
            contentUnitId: '6757',
            kind: 'WORKED_EXAMPLE',
            element: 'worked_example',
            required: true,
            partIndex: 1,
          },
          { contentUnitId: '6758', kind: null, element: null, required: true, partIndex: 1 },
          {
            contentUnitId: '6759',
            kind: 'UNDERSTANDING_CHECK',
            element: 'try_it',
            required: true,
            partIndex: 1,
            pairedExampleUnitId: '6757',
          },
        ],
      } as KafuoBookStructure,
      model,
      null,
      null,
      'MATH',
    )!,
    explanationKeepsIdeaCredit: true as const,
  };
  const episode = (
    id: string,
    teachingRole: string,
    cited: string[],
    type = 'whiteboard-episode',
  ) =>
    ({
      id,
      type,
      title: id,
      order: 1,
      teachingRole,
      contentRole: teachingRole,
      slideType: 'content',
      sourceContentUnitIds: cited,
    }) as unknown as SceneOutline;

  it.each(['worked_example', 'check_understanding', 'practice', 'example', 'procedure'])(
    'on a %s episode',
    (role) => {
      expect(
        untaught(book, [
          episode('example', 'worked_example', ['6757']),
          episode('solution', role, ['6759', '6758']),
        ]),
      ).toEqual(['6758']);
    },
  );

  it('and on a slide of a slide lesson, whatever its role', () => {
    expect(
      untaught(book, [
        episode('example', 'worked_example', ['6757'], 'slide'),
        episode('explain', 'explanation', ['6759', '6758'], 'slide'),
      ]),
    ).toEqual(['6758']);
  });

  it('while a whiteboard explanation that also cites the check keeps its idea', () => {
    expect(
      untaught(book, [
        episode('example', 'worked_example', ['6757']),
        episode('explain', 'explanation', ['6759', '6758']),
      ]),
    ).toEqual([]);
  });
});

describe('a stored package is judged by the rule it was planned with', () => {
  const retained = units.map((unit) => ({
    unitId: unit.id,
    role: unit.role,
    subtype: unit.subtype,
    normalizedText: unit.text,
  }));
  const snapshot = (overrides: Record<string, unknown>) =>
    ({
      teachingModel: model,
      subjectCode: 'MATH',
      resolvedTeachingMode: 'whiteboard',
      // As a real g5.v16 mathematics Flow: it pins the mathematics Skill v6.
      teachingFlow: [
        {
          stage: 'outcome_visual_explanations',
          instructions: 'Teach.',
          skillPolicy: {
            required: [
              {
                role: 'primary',
                scope: 'every_instructional_scene',
                skill: { skillId: 'mathematics-academic-teaching', version: 'v6' },
              },
            ],
            preferred: [],
            allowed: [{ skillId: 'mathematics-academic-teaching', version: 'v6' }],
            combinationRestrictions: [],
          },
        },
      ],
      ...overrides,
    }) as unknown as GenerationInputSnapshot;
  const judge = (overrides: Record<string, unknown>, teachingModel = model) =>
    versionProfileCoverage({
      snapshot: snapshot(overrides),
      teachingModel,
      book: lesson225.book,
      units: retained,
      essentialUnitIds: [],
    });

  it('reads the label its producing attempt stored', () => {
    const labelled = judge({ whiteboardInstructionProfile: 'math-board-1' });
    expect([...labelled.notRequiredIds].sort()).toEqual(['6728', '6729', '6736']);
    expect(labelled.explanationKeepsIdeaCredit).toBe(true);
  });

  it('keeps today’s rule for a baseline package, another subject, slides and an older model', () => {
    for (const plain of [
      judge({}),
      judge({ whiteboardInstructionProfile: 'math-board-999' }),
      judge({ whiteboardInstructionProfile: 'math-board-1', subjectCode: 'PHYSICS' }),
      judge({ whiteboardInstructionProfile: 'math-board-1', resolvedTeachingMode: 'slide' }),
      judge({ whiteboardInstructionProfile: 'math-board-1' }, { key: 'g5', version: 'g5.v15' }),
    ]) {
      expect(plain.notRequiredIds.size).toBe(0);
      expect(plain.explanationKeepsIdeaCredit).toBe(false);
    }
  });

  it('re-checks a correction against the required set and the rule the run pinned', () => {
    const { coverage } = coverageBook('math-board-1');
    const pinned = lesson225.taughtContentUnitIds.filter((id) => !coverage.notRequiredIds.has(id));
    const book = correctionCoverageBook(
      {
        essentialContentUnitIds: [],
        bookUnitFacts: undefined,
        taughtContentUnitIds: pinned,
        explanationKeepsIdeaCredit: true,
      },
      lesson225.book,
      model,
      undefined,
      { parts: [], units: new Map() } as never,
      'MATH',
    )!;
    expect(book.explanationKeepsIdeaCredit).toBe(true);
    expect(untaught(book)).not.toContain('6719');
    // Without the pinned rule the same plan is judged as every other attempt's.
    const plain = correctionCoverageBook(
      { essentialContentUnitIds: [], bookUnitFacts: undefined, taughtContentUnitIds: pinned },
      lesson225.book,
      model,
      undefined,
      { parts: [], units: new Map() } as never,
      'MATH',
    )!;
    expect('explanationKeepsIdeaCredit' in plain).toBe(false);
    expect(untaught(plain)).toContain('6719');
  });
});

// Negative test N1: nothing a profile package can newly carry is outside the advisory and
// board-review lists, so no teacher warning can become a refusal at Submit or Approve.
describe('the marks a profile package may carry', () => {
  const scene = {
    type: 'whiteboard-episode',
    content: { type: 'whiteboard-episode' },
    actions: [{ type: 'pause', purpose: 'thinking', resume: 'learner' }],
  } as unknown as AppScene;

  it.each([
    'WHITEBOARD_UNGRADED_CHECK',
    'WHITEBOARD_OUT_OF_BOUNDS',
    'WHITEBOARD_DIALECT_NOTE',
    'WHITEBOARD_REGISTER_REVIEW',
    'WHITEBOARD_TOPIC_REVIEW',
    'WHITEBOARD_TIMING_REVIEW',
    'SYMBOL_READING_ARABIC_NAME',
  ])('%s is acceptable with a reason, never a new refusal', (code) => {
    expect(isAdvisorySceneIssue({ code }) || isBoardReviewIssue(scene, code)).toBe(true);
  });
});
