// Mathematics teaching experience plan (20 Dec 2026), §14.4: coverage under a
// mathematics whiteboard instruction profile. The lesson 225 fixture holds ids, kinds and
// roles only, so the unit texts below are placeholders with the stored units' shape.
import { readFileSync } from 'node:fs';

import { whiteboardInstructionFeatures, whiteboardInstructionProfiles } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';

import {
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
  isExampleReferenceLabel,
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
