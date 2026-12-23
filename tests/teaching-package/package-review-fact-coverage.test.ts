/**
 * g5.v12 fact coverage in the package review (fact-coverage plan, 28 Nov 2026): F-W3's
 * rubric item S8 and F-W2's written-text check, on chemistry lesson 309 «قصة مادتين»
 * (approved snapshot 59).
 *
 * The lesson as the teacher reported it: one slide on why we study chemistry that never
 * says what chemistry does for the comfort of life, and one slide on how ozone forms that
 * made unit 5693 count as taught while Dobson, the DU and the measurement methods were
 * taught nowhere.
 *
 * No model, no database, no paid call.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const reviewPool = {
  query: async () => ({ rows: [] }),
} as unknown as import('@openmaic/storage/server/reference').ConnectableQueryable;
const mocks = vi.hoisted(() => ({
  readAttemptById: vi.fn(),
  readContentUnitsForAttempt: vi.fn(),
  readAllContentUnitsForVersion: vi.fn(),
  readSectionCoverageForVersion: vi.fn(),
  readVersionById: vi.fn(),
  runReviewerCall: vi.fn(),
  claimReview: vi.fn(),
  renewReviewLease: vi.fn(),
  saveReviewProgress: vi.fn(),
  finishReview: vi.fn(),
  sumReviewSpend: vi.fn(),
  enqueueWebhookEvent: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readAttempt: mocks.readAttemptById,
  readAttemptById: mocks.readAttemptById,
  readContentUnitsForAttempt: mocks.readContentUnitsForAttempt,
  readAllContentUnitsForVersion: mocks.readAllContentUnitsForVersion,
  readVersionById: mocks.readVersionById,
}));
vi.mock('@/lib/server/teaching-package/successor-model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/successor-model')>()),
  readSectionCoverageForVersion: mocks.readSectionCoverageForVersion,
}));
vi.mock('@/lib/server/teaching-model/reviewer-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-model/reviewer-call')>()),
  runReviewerCall: mocks.runReviewerCall,
}));
vi.mock('@/lib/server/teaching-package/package-review-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/package-review-store')>()),
  claimReview: mocks.claimReview,
  renewReviewLease: mocks.renewReviewLease,
  saveReviewProgress: mocks.saveReviewProgress,
  finishReview: mocks.finishReview,
}));
vi.mock('@/lib/persistence/teaching-model-attempts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-model-attempts')>()),
  sumReviewSpend: mocks.sumReviewSpend,
}));
vi.mock('@/lib/server/teaching-package/webhook-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/webhook-events')>()),
  enqueueWebhookEvent: mocks.enqueueWebhookEvent,
}));
vi.mock('@openmaic/storage/server/reference', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openmaic/storage/server/reference')>()),
  nodePostgresTransaction: () => (work: (tx: unknown) => unknown) => work({}),
}));

import {
  factGapsInScenes,
  factIsTaught,
  factNamedIn,
  factUnitsOf,
  factUnitsOfParts,
  structuralSceneIds,
} from '@/lib/server/teaching-package/book-fact-coverage';
import { teacherParityBook } from '@/lib/server/teaching-package/book-coverage';
import {
  evidenceOf,
  sealed,
  sealedDuties,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { shortDigest } from '@/lib/server/teaching-package/math-planner-items';
import {
  factQuizReferences,
  QUIZ_UNIT_NOT_TESTED,
  quizUnitsNotTestedOf,
} from '@/lib/server/teaching-package/check-quiz-keys';
import {
  bookFactFindingsOf,
  duplicateStatedFact,
  planFactHintsOf,
  type FactSlideInsertRequest,
  type QuizUntested,
} from '@/lib/server/teaching-package/package-review-facts';
import {
  createPackageReviewFixLoop,
  FACT_INSERTS_HELD,
  FACT_INSERTS_MAX_PER_RUN,
  FACT_SLIDE_INSERTED,
  factInsertAnchor,
  factInsertIdempotencyKey,
  factInsertInstruction,
} from '@/lib/server/teaching-package/package-review-fix-loop';
import {
  reviewSlidesOf,
  sceneToReviewSlide,
  type ReviewBookUnit,
} from '@/lib/server/teaching-package/package-review-input';
import {
  runPackageReview,
  type FixLoopContext,
  type PackageReviewDeps,
  type ReviewCallRequest,
} from '@/lib/server/teaching-package/package-review';
import {
  BOOK_FACT_CHECK,
  BOOK_FACT_RULE,
  FACT_CHECK_HEADING,
  QUIZ_UNIT_CHECK,
  PACKAGE_REVIEW_CHECKS_V12,
  PACKAGE_REVIEW_SCHEMA_V2,
  PACKAGE_REVIEW_SCHEMA_V12,
  PACKAGE_REVIEW_SYSTEM,
  PACKAGE_REVIEW_SYSTEM_V2,
  PACKAGE_REVIEW_SYSTEM_V11,
  PACKAGE_REVIEW_SYSTEM_V12,
  parseReviewerAnswer,
  renderFactCheck,
  type ReviewerFinding,
} from '@/lib/server/teaching-package/package-review-prompt';
import {
  packageReviewWire,
  type PackageReview,
  type StoredFinding,
  type StoredFix,
} from '@/lib/server/teaching-package/package-review-store';
import { seedRefixFindings } from '@/lib/server/teaching-package/package-review-refix';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type {
  KafuoBookStructure,
  KafuoBookStructureUnit,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';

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

const FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_opener', instructions: 'cover' },
  { stage: 'outcome_visual_explanations', instructions: 'O1' },
  { stage: 'outcome_check_understanding', instructions: 'Q1' },
  { stage: 'outcome_visual_explanations', instructions: 'O2' },
  { stage: 'outcome_check_understanding', instructions: 'Q2' },
  { stage: 'outcome_visual_explanations', instructions: 'O3' },
  { stage: 'outcome_check_understanding', instructions: 'Q3' },
] as TeachingFlowEntry[];

const V12 = { key: 'g5', version: 'g5.v12' } as const;

/** The book as a g5.v12 run requires it: every listed unit with text is required. */
const bookOf = (): KafuoBookStructure => ({
  templateVersionId: '7',
  rules: lesson().rules,
  units: lesson().units.map((unit) =>
    unit.partIndex !== undefined ? { ...unit, required: true } : unit,
  ),
});

const textOf = (): Map<string, string> => new Map(Object.entries(lesson().texts));

function scene(
  id: string,
  order: number,
  role: string,
  cited: string[],
  lines: string[],
  extra: Record<string, unknown> = {},
): AppScene {
  return {
    id,
    order,
    outlineId: `o-${id}`,
    title: lines[0] ?? '',
    sourceContentUnitIds: cited,
    content: {
      type: 'slide',
      contentRole: role,
      canvas: {
        elements: lines.map((text, index) => ({ id: `e${index}`, type: 'text', content: text })),
      },
    },
    actions: [],
    ...extra,
  } as never;
}

const COVER = scene('cover', 1, 'orientation', ['5682'], ['قصة مادتين']);
/** The slide the teacher reported: the comfort of life, and what chemistry does for it unsaid. */
const COMFORT = scene(
  's1',
  2,
  'explanation',
  ['5688'],
  [
    'لماذا ندرس الكيمياء؟',
    'المادة كل شيء له كتلة ويشغل حيزًا',
    'وتوفر دراستها الكثير من الراحة والرفاهية للناس',
  ],
);
/** The one slide on unit 5693: how ozone forms, and nothing of Dobson or the DU. */
const FORMATION = scene(
  's2',
  4,
  'explanation',
  ['5693'],
  [
    'تكوُّن الأوزون',
    'يتعرض غاز الأكسجين O₂ للأشعة فوق البنفسجية في الأجزاء العليا من الستراتوسفير',
    'تتحلل جزيئاته إلى ذرات منفردة O',
    'تتفاعل مع جزيئات غاز الأكسجين O₂ ليتكون غاز الأوزون O₃',
  ],
);
const QUIZ = {
  id: 'q1',
  order: 5,
  outlineId: 'o-q1',
  title: 'اختبر فهمك',
  sourceContentUnitIds: ['5693'],
  content: { type: 'quiz', questions: [] },
  actions: [],
} as never;
const SCENES: AppScene[] = [COVER, COMFORT, FORMATION, QUIZ];

describe('F-W3: the rubric item S8 is g5.v12 only', () => {
  it('package-review-v12 states S8, and lets its fix_note add one slide; v1, v2 and v11 do not', () => {
    expect(PACKAGE_REVIEW_SYSTEM_V12).toContain(BOOK_FACT_RULE);
    expect(PACKAGE_REVIEW_SYSTEM_V12).toContain(
      'It must not ask to add, remove or move slides, with one exception: a fix_note for S8',
    );
    expect(PACKAGE_REVIEW_CHECKS_V12).toEqual([
      'S1',
      'S2',
      'S3',
      'S4',
      'S5',
      'S6',
      'S7',
      'Q1',
      'Q2',
      'Q5',
      'S8',
      // Experiment (1 Dec 2026, audit RC7): the advisory conceptual-teaching check.
      'S9',
    ]);
    expect(JSON.stringify(PACKAGE_REVIEW_SCHEMA_V12)).toContain('"S8"');
    for (const earlier of [
      PACKAGE_REVIEW_SYSTEM,
      PACKAGE_REVIEW_SYSTEM_V2,
      PACKAGE_REVIEW_SYSTEM_V11,
    ]) {
      expect(earlier).not.toContain('- S8:');
      expect(earlier).not.toContain('with one exception');
    }
    expect(JSON.stringify(PACKAGE_REVIEW_SCHEMA_V2)).not.toContain('"S8"');
  });

  it('the parser takes S8 under package-review-v12 only, at package level in a first review', () => {
    const s8 = {
      target_id: '',
      check: 'S8',
      severity: 'high',
      book_evidence: { quote: 'بدأ العالم دوبسون قياس كمية غاز الأوزون', unit_id: '5693' },
      what_is_wrong: 'الدرس لا يذكر دوبسون',
      fix_note: 'أضف شريحة عن دوبسون',
    };
    const raw = JSON.stringify({ summary: 's', findings: [s8] });
    const scope = { slideIds: new Set(['s1']), quizIds: new Set<string>() };
    expect(parseReviewerAnswer(raw, { ...scope, bookFacts: true }).findings).toHaveLength(1);
    // An earlier rubric never hears of it.
    expect(() => parseReviewerAnswer(raw, { ...scope, learnerFirst: true })).toThrow(
      'unknown check S8',
    );
    // A re-check judges one slide: a package-level finding is dropped, a slide's is kept.
    expect(
      parseReviewerAnswer(raw, { ...scope, bookFacts: true, focusIds: new Set(['s1']) }).findings,
    ).toEqual([]);
    expect(
      parseReviewerAnswer(
        JSON.stringify({ summary: 's', findings: [{ ...s8, target_id: 's1' }] }),
        {
          ...scope,
          bookFacts: true,
          focusIds: new Set(['s1']),
        },
      ).findings.map((finding) => finding.targetId),
    ).toEqual(['s1']);
  });
});

describe('F-W3: the fact block the reviewer reads', () => {
  it('names what the server already reports and what it only hints', () => {
    const text = renderFactCheck({
      stated: [{ unitId: '5693', groupIndex: 2, kind: 'name', fact: 'دوبسون' }],
      hints: [{ unitId: '5688', groupIndex: 2, kind: 'term', fact: 'الرفاهية' }],
    });
    expect(text.split('\n')).toEqual([
      FACT_CHECK_HEADING,
      expect.stringContaining('never report a fact the book does not print'),
      '- ALREADY REPORTED under S8 (do not report these again):',
      '- unit_id=5693 | paragraph=3 | name: «دوبسون»',
      expect.stringContaining('TO JUDGE'),
      '- unit_id=5688 | paragraph=3 | term: «الرفاهية»',
    ]);
  });
});

describe('F-W2, written: the facts no written slide of lesson 309 carries, as S8 findings', () => {
  const book = teacherParityBook(bookOf(), V12, undefined)!;
  const texts = textOf();
  const gaps = factGapsInScenes(SCENES, [], book, texts);
  const stated = bookFactFindingsOf(gaps, SCENES, texts);

  it('a paragraph with a slide names it; a paragraph with none names no slide', () => {
    const comfort = stated.filter(
      (finding) => finding.factOf?.unitId === '5688' && finding.factOf.groupIndex === 2,
    );
    expect(comfort.map((finding) => finding.factOf?.fact)).toEqual(
      expect.arrayContaining(['التبريد', 'الثلاجات', 'المكيفات', 'الكريمات']),
    );
    expect(comfort.every((finding) => finding.targetId === 's1')).toBe(true);
    // Said on the slide, so not stated: «الرفاهية».
    expect(comfort.some((finding) => finding.factOf?.fact === 'الرفاهية')).toBe(false);

    const dobson = stated.find((finding) => finding.factOf?.fact === 'دوبسون')!;
    expect(dobson).toMatchObject({
      id: expect.stringMatching(/^b\d+$/),
      targetId: '',
      targetOrder: null,
      check: BOOK_FACT_CHECK,
      severity: 'high',
      status: 'open',
      teacherReason: null,
      bookEvidence: { unitId: '5693' },
      factOf: { unitId: '5693', groupIndex: 2, fact: 'دوبسون' },
    });
    expect(dobson.bookEvidence.quote).toContain('دوبسون');
    expect(dobson.fixNote).toContain(dobson.bookEvidence.quote);
    // Nothing of the formation paragraph is missing: it has its slide.
    expect(
      stated.filter(
        (finding) => finding.factOf?.unitId === '5693' && finding.factOf.groupIndex === 0,
      ),
    ).toEqual([]);
    // The unit ids are 1-based and unbroken, and the ids are the server's.
    expect(stated.map((finding) => finding.id)).toEqual(stated.map((_, index) => `b${index + 1}`));
  });

  it('review L5: a slide whose plan entry is a cover or a transition is never named the paragraph’s slide', () => {
    const gaps = factGapsInScenes(SCENES, [], book, texts);
    // s1 is the uses paragraph's slide, as long as its plan entry is a teaching slide's.
    expect(
      bookFactFindingsOf(gaps, SCENES, texts, [{ id: 'o-s1', slideType: 'content' } as never])
        .filter((finding) => finding.factOf?.unitId === '5688' && finding.factOf.groupIndex === 2)
        .every((finding) => finding.targetId === 's1'),
    ).toBe(true);
    // The same canvas behind a cover's plan entry teaches nothing: no slide is named.
    const cover = [{ id: 'o-s1', slideType: 'cover' } as never];
    expect(
      bookFactFindingsOf(gaps, SCENES, texts, cover)
        .filter((finding) => finding.factOf?.unitId === '5688' && finding.factOf.groupIndex === 2)
        .map((finding) => finding.targetId),
    ).toEqual(['', '', '', '']);
  });

  it('the plan’s record is the reviewer’s hints, less what is stated here', () => {
    const hints = planFactHintsOf(
      {
        checked: 16,
        taught: 9,
        missing: [
          { unitId: '5688', groupIndex: 2, kind: 'term', fact: 'الرفاهية' },
          { unitId: '5693', groupIndex: 2, kind: 'name', fact: 'دوبسون' },
        ],
        amended: 0,
        inserted: 0,
      },
      stated,
    );
    expect(hints).toEqual([{ unitId: '5688', groupIndex: 2, kind: 'term', fact: 'الرفاهية' }]);
    expect(planFactHintsOf(undefined, stated)).toEqual([]);
  });

  it('the reviewer’s own S8 is dropped when it names a fact the server states', () => {
    const again: ReviewerFinding = {
      targetId: 's1',
      check: 'S8',
      severity: 'high',
      bookEvidence: { quote: 'استعمالها في التبريد', unitId: '5688' },
      whatIsWrong: 'الشريحة لا تذكر التبريد',
      fixNote: 'أضف التبريد',
    };
    expect(duplicateStatedFact(again, stated)).toBe(true);
    expect(
      duplicateStatedFact(
        {
          ...again,
          bookEvidence: { quote: 'مطياف بريور', unitId: '5693' },
          whatIsWrong: 'لا يذكر بريور',
        },
        stated.filter((finding) => finding.factOf?.unitId === '5688'),
      ),
    ).toBe(false);
    expect(duplicateStatedFact({ ...again, check: 'S1' }, stated)).toBe(false);
    // Not an S8: never read as a fact.
    expect(duplicateStatedFact({ ...again, check: 'S1' }, stated)).toBe(false);
  });

  it('a fact the narration only says is taught', () => {
    const spoken = {
      ...COMFORT,
      actions: [{ type: 'speech', text: 'ومن ذلك استعمالها في التبريد كما في الثلاجات' }],
    } as AppScene;
    const withSpeech = [COVER, spoken, FORMATION, QUIZ];
    const facts = factGapsInScenes(SCENES, [], book, texts)
      .filter((gap) => gap.unitId === '5688')
      .map((gap) => gap.fact);
    const cooling = facts.find((fact) => fact.text === 'التبريد')!;
    expect(factIsTaught(cooling, [sceneToReviewSlide(COMFORT).narration])).toBe(false);
    expect(
      factGapsInScenes(withSpeech, [], book, texts).some(
        (gap) => gap.unitId === '5688' && gap.fact.text === cooling.text,
      ),
    ).toBe(false);
  });

  it('a cover slide teaches no fact, by its plan entry', () => {
    const outline = { id: 'o-cover', slideType: 'cover' };
    const cover = { ...COVER, sourceContentUnitIds: ['5688'] };
    const withOutline = factGapsInScenes([cover], [{ ...outline } as never], book, texts).length;
    expect(withOutline).toBe(factGapsInScenes([cover], [], book, texts).length);
  });
});

/** The lesson's units of part 2 (objective 211), which its check quiz cites. */
const PART2 = ['5690', '5691', '5692', '5693', '5694'];
/** A check quiz the question bank imports, at the check stage, with its written questions. */
const checkQuiz = (id: string, order: number, questions: unknown[]): AppScene =>
  ({
    id,
    order,
    outlineId: `o-${id}`,
    title: 'اختبر فهمك',
    type: 'quiz',
    teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
    sourceContentUnitIds: PART2,
    content: { type: 'quiz', questions },
    actions: [],
  }) as never;
/** A question naming none of the printed facts of 5691 and 5693. */
const NEUTRAL_QUESTION = {
  question: 'ما اسم الغلاف الجوي الذي توجد فيه طبقة الأوزون؟',
  options: [{ label: 'الستراتوسفير', value: 'A' }],
  answer: ['A'],
};
const QUIZ_OF = (
  id: string,
  unitId: string,
): Omit<StoredFinding, 'bookEvidence' | 'whatIsWrong' | 'fixNote'> => ({
  id,
  targetId: 'q2',
  targetTitle: 'اختبر فهمك',
  targetOrder: 5,
  check: QUIZ_UNIT_NOT_TESTED,
  severity: 'high',
  status: 'open',
  teacherReason: null,
  quizOf: { unitId },
});

/** A review row as a run claims it. */
const CLAIMED: PackageReview = {
  id: 'review-1',
  tenantId: 'tenant-1',
  learningItem: { type: 'lesson', id: '309' },
  versionId: 'version-1',
  attemptId: 'attempt-1',
  stageId: 'stage-1',
  subjectCode: 'CHEMISTRY',
  status: 'running',
  provider: null,
  model: null,
  summary: null,
  findings: [],
  fixes: [],
  errorCode: null,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  bookTruncated: false,
  runAttempts: 1,
  leaseOwner: 'w',
  leaseUntil: 2,
  reviewedAt: null,
  reviewedStageRev: null,
  reviewedStageDigest: null,
  reviewBaseline: null,
  createdAt: 1,
  startedAt: 1,
  completedAt: null,
};

describe('F-W3: the review job on lesson 309', () => {
  /** The job with lesson 309's real book, units and slides; the reviewer answers `reviewer`. */
  function job(
    version: string,
    reviewerFindings: unknown[] = [],
    scenes: AppScene[] = SCENES,
    snapshot: object = {},
    deps: Partial<PackageReviewDeps> = {},
    claimed: PackageReview = CLAIMED,
  ) {
    const { rules, units, objectives, texts } = lesson();
    mocks.readAttemptById.mockReset().mockResolvedValue({
      teachingModel: { ...V12, version },
      inputSnapshot: {
        bookStructure: { templateVersionId: '7', rules, units },
        teachingFlow: FLOW,
        learningObjectives: objectives,
        // The plan's own record (F-W2): what its one repair round left.
        factCoverage: {
          checked: 55,
          taught: 53,
          missing: [
            { unitId: '5688', groupIndex: 2, kind: 'list', fact: 'الرفاهية' },
            { unitId: '5693', groupIndex: 2, kind: 'name', fact: 'دوبسون' },
          ],
          amended: 3,
          inserted: 6,
        },
        ...snapshot,
      },
    });
    mocks.readContentUnitsForAttempt.mockReset().mockResolvedValue(
      Object.entries(texts).map(([unitId, text]) => ({
        unitId,
        normalizedText: text,
        role: 'concept',
        title: null,
      })),
    );
    mocks.readAllContentUnitsForVersion.mockReset().mockResolvedValue({
      lineageStatus: 'own_attempt',
      resolvedAttemptId: 'attempt-1',
      units: Object.entries(texts).map(([unitId, text]) => ({
        unitId,
        role: 'CONCEPT_EXPLANATION',
        subtype: null,
        orderIndex: 0,
        title: null,
        normalizedText: text,
        textLength: text.length,
      })),
    });
    mocks.readSectionCoverageForVersion.mockReset().mockResolvedValue(null);
    mocks.readVersionById.mockReset().mockResolvedValue({
      id: 'version-1',
      tenantId: 'tenant-1',
      status: 'draft',
      currentStageId: 'stage-1',
    });
    mocks.claimReview.mockReset().mockResolvedValue(claimed);
    mocks.renewReviewLease.mockReset().mockResolvedValue(true);
    mocks.saveReviewProgress.mockReset().mockResolvedValue(true);
    mocks.sumReviewSpend.mockReset().mockResolvedValue({ rows: 0 });
    mocks.enqueueWebhookEvent.mockReset().mockResolvedValue(undefined);
    mocks.finishReview
      .mockReset()
      .mockImplementation(async (_tx: unknown, _id: string, _worker: string, outcome: object) => ({
        ...CLAIMED,
        ...outcome,
      }));
    mocks.runReviewerCall.mockReset().mockResolvedValue({
      parsed: { summary: 's', findings: reviewerFindings },
      provider: 'anthropic',
      modelString: 'anthropic:claude-opus-5-5',
      usage: null,
      attemptIds: [],
      switched: null,
    });
    const run = () =>
      runPackageReview('review-1', {
        pool: reviewPool,
        now: () => 5,
        workerId: 'w',
        loadScenes: async () => scenes,
        loadOutlines: async () => [],
        readStageRev: async () => Promise.reject(new Error('no revision')),
        ...deps,
      });
    /** The findings the review ended with. */
    const ended = () =>
      (mocks.finishReview.mock.calls.at(-1) as unknown as [unknown, string, string, object])[3] as {
        findings: StoredFinding[];
      };
    const sent = () =>
      mocks.runReviewerCall.mock.calls.at(-1)![0] as {
        system: string;
        prompt: string;
        output: { validate: (raw: string) => unknown; jsonSchema: Record<string, unknown> };
      };
    const firstSave = () =>
      (
        mocks.saveReviewProgress.mock.calls[0] as unknown as [
          unknown,
          string,
          string,
          { findings: StoredFinding[] },
        ]
      )[3];
    return { run, sent, firstSave, ended };
  }

  /**
   * The reviewer's own answer on the wire: a fact the server states (dropped), and a
   * fact only it sees (kept).
   */
  const REVIEWER_RAW = [
    {
      target_id: '',
      check: 'S8',
      severity: 'high',
      book_evidence: {
        quote: 'بدأ العالم دوبسون قياس كمية غاز الأوزون في الغلاف الجوي',
        unit_id: '5693',
      },
      what_is_wrong: 'الدرس لا يذكر العالم دوبسون',
      fix_note: 'أضف شريحة عن دوبسون',
    },
    {
      target_id: 's2',
      check: 'S8',
      severity: 'medium',
      book_evidence: {
        quote: 'وهي تمتص معظم الأشعة فوق البنفسجية قبل أن تصل إلى الأرض',
        unit_id: '5693',
      },
      what_is_wrong: 'الشريحة لا توضح أهمية الأوزون في حماية الأرض',
      fix_note: 'وضّح أهمية الأوزون في حماية الأرض',
    },
  ];

  /** The same answer once parsed (what `runReviewerCall` hands back). */
  const parsedOf = (raw: (typeof REVIEWER_RAW)[number]) => ({
    targetId: raw.target_id,
    check: raw.check,
    severity: raw.severity,
    bookEvidence: { quote: raw.book_evidence.quote, unitId: raw.book_evidence.unit_id },
    whatIsWrong: raw.what_is_wrong,
    fixNote: raw.fix_note,
  });

  it('g5.v12: the reviewer reads the S8 rule and the fact block, and the server’s findings are stored with the answer', async () => {
    const { run, sent, firstSave } = job('g5.v12', REVIEWER_RAW.map(parsedOf));
    const finished = await run();
    expect(finished?.status).toBe('needs_teacher');
    const request = sent();
    expect(request.system).toBe(PACKAGE_REVIEW_SYSTEM_V12);
    expect(request.system).toContain(BOOK_FACT_RULE);
    // The block follows the slides: what no slide carries, and the plan's own record.
    expect(request.prompt.indexOf(FACT_CHECK_HEADING)).toBeGreaterThan(
      request.prompt.indexOf('LESSON SLIDES, in order.'),
    );
    const block = request.prompt.slice(request.prompt.indexOf(FACT_CHECK_HEADING));
    expect(block).toContain('- ALREADY REPORTED under S8 (do not report these again):');
    expect(block).toContain('- unit_id=5693 | paragraph=3 | name: «دوبسون»');
    expect(block).toContain('- unit_id=5693 | paragraph=3 | number: «300 دوبسون (DU)»');
    expect(block).toContain('- unit_id=5688 | paragraph=3 | list: «التبريد»');
    expect(block).toContain('TO JUDGE');
    // The plan's check left «الرفاهية» out of its key points; the written slide says it,
    // so it is a hint, never a finding.
    expect(block).toContain('- unit_id=5688 | paragraph=3 | list: «الرفاهية»');
    expect(block.match(/unit_id=5688 \| paragraph=3 \| list: «الرفاهية»/g)).toHaveLength(1);
    // The answer may use S8.
    expect(JSON.stringify(request.output.jsonSchema)).toContain('"S8"');
    // The validator is the parser, on the wire's shape.
    const raw = { summary: 's', findings: [{ ...REVIEWER_RAW[0], target_id: 's1' }] };
    const validate = request.output.validate as (text: string) => { findings: unknown[] };
    expect(validate(JSON.stringify(raw)).findings).toHaveLength(1);
    expect(() =>
      validate(JSON.stringify({ ...raw, findings: [{ ...raw.findings[0], check: 'S10' }] })),
    ).toThrow('unknown check S10');
    // Experiment (1 Dec 2026): S9 is a v12/v13 code now (advisory conceptual note).
    expect(
      validate(JSON.stringify({ ...raw, findings: [{ ...raw.findings[0], check: 'S9' }] }))
        .findings,
    ).toHaveLength(1);

    // Stored with the first answer: the server's S8 findings, every fact no written
    // slide of the lesson carries (the book rebuilt as the run and Submit rebuild it).
    const stored = firstSave().findings;
    const stated = stored.filter((finding) => finding.id.startsWith('b'));
    expect(stated).toHaveLength(
      factGapsInScenes(SCENES, [], teacherParityBook(bookOf(), V12, undefined)!, textOf()).length,
    );
    const dobson = stated.find((finding) => finding.factOf?.fact === 'دوبسون')!;
    expect(dobson).toMatchObject({
      check: 'S8',
      targetId: '',
      targetOrder: null,
      severity: 'high',
      status: 'open',
      teacherReason: null,
      bookEvidence: { unitId: '5693' },
      factOf: { unitId: '5693', groupIndex: 2, fact: 'دوبسون' },
    });
    expect(dobson.whatIsWrong).toContain('«دوبسون»');
    const cooling = stated.find((finding) => finding.factOf?.fact === 'التبريد')!;
    expect(cooling).toMatchObject({
      check: 'S8',
      targetId: 's1',
      targetTitle: 'لماذا ندرس الكيمياء؟',
      severity: 'high',
    });
    // The reviewer's S8 for a fact the server states is dropped; its own, for a fact
    // only it sees, is kept.
    // (b19 is «دوبسون», b25 «300 دوبسون (DU)»; no reviewer finding names it.)
    expect(
      stored
        .filter((finding) => finding.whatIsWrong.includes('دوبسون'))
        .map((finding) => finding.id),
    ).toEqual(['b19', 'b25']);
    expect(
      stored.find((finding) => finding.whatIsWrong === REVIEWER_RAW[1]!.what_is_wrong),
    ).toMatchObject({
      id: 'f2',
      targetId: 's2',
      check: 'S8',
    });
    // No fix loop in this run: every S8 is the teacher's, never attempted; an orphan
    // is not "teacher-only" (a later press can still insert its slide).
    expect(finished?.findings.find((finding) => finding.id === dobson.id)?.teacherReason).toBe(
      'NOT_ATTEMPTED',
    );
    // The wire never sends the server's own marker.
    expect(packageReviewWire(finished!).findings.some((finding) => 'factOf' in finding)).toBe(
      false,
    );
  });

  it('g5.v12, F-W4: a check quiz that tests no printed fact of one of its units is a finding on it, one a unit', async () => {
    const { run, firstSave } = job(
      'g5.v12',
      [],
      [COVER, COMFORT, FORMATION, checkQuiz('q2', 5, [NEUTRAL_QUESTION])],
    );
    const finished = await run();
    const stored = firstSave().findings;
    const quizzes = stored.filter((finding) => finding.check === QUIZ_UNIT_CHECK);
    // One finding for each unit of the quiz's lesson part whose facts no question names:
    // 5691 and 5693 print facts (5690, 5692 and 5694 print none).
    expect(quizzes.map((finding) => [finding.id, finding.quizOf?.unitId])).toEqual([
      ['b48', '5691'],
      ['b49', '5693'],
    ]);
    expect(quizzes[1]).toMatchObject(QUIZ_OF('b49', '5693'));
    expect(quizzes[1]!.whatIsWrong).toBe(
      'الاختبار 4: «اختبر فهمك» لا يسأل عن ما يطبعه الكتاب: «300 دوبسون (DU)»، «دوبسون».',
    );
    expect(quizzes[1]!.fixNote).toContain('«300 دوبسون (DU)»، «دوبسون»');
    // No unit id reaches the teacher's note.
    expect(quizzes[1]!.whatIsWrong).not.toContain('5693');
    // The wire never sends the server's own marker.
    expect(packageReviewWire(finished!).findings.some((finding) => 'quizOf' in finding)).toBe(
      false,
    );
  });

  it('g5.v12, F-W4: a question that names a fact of a unit tests it', async () => {
    const { run, firstSave } = job(
      'g5.v12',
      [],
      [
        COVER,
        COMFORT,
        FORMATION,
        checkQuiz('q2', 5, [
          NEUTRAL_QUESTION,
          {
            question: 'من العالم الذي بدأ قياس غاز الأوزون في الغلاف الجوي؟',
            options: [
              { label: 'دوبسون', value: 'A' },
              { label: 'ديفي', value: 'B' },
            ],
            answer: ['A'],
          },
        ]),
      ],
    );
    await run();
    const quizzes = firstSave().findings.filter((finding) => finding.check === QUIZ_UNIT_CHECK);
    expect(quizzes.map((finding) => finding.quizOf?.unitId)).toEqual(['5691']);
  });

  describe('Planner V3: a quiz bound to two printed facts of one unit', () => {
    const factUnits = factUnitsOf(teacherParityBook(bookOf(), V12, undefined)!, textOf());
    const references = factQuizReferences(
      factUnits.filter(({ unit }) => String(unit.contentUnitId) === '5693'),
      new Set(),
    );
    const [first, ...others] = lesson().objectives;
    const objective = first!.objectiveRef;
    const owner = { objectiveRef: objective!, assessmentPosition: 2 };
    const items = references.map(({ fact }, index) => {
      const entry = {
        priority: 3 as const,
        use: 'printed_fact' as const,
        unitIds: ['5693'],
        identity: { kind: 'fact' as const, unitId: '5693', fact: shortDigest(fact!.text) },
        part: 2,
      };
      const evidence = { guide: null, guideItems: [], unitTexts: textOf(), factUnits };
      return {
        ref: `q1-${index}`,
        ...entry,
        evidence: evidenceOf(entry, owner, evidence)!.digest,
      };
    });
    const binding = sealed({ outlineId: 'o-q2', ...owner, items, points: ['الوحدة', 'العالم'] });
    // As a run retains it: this lesson prints no check inside an example, and says so.
    const recordOf = (bindings: object[], rejected: object[] = []) => ({
      ...sealedDuties({ embeddedHolds: [], taskFigures: [] }),
      bindings,
      rejected,
      untestedSkills: [],
      planned: ['o-q2'],
      offered: [],
      applicationNotChosen: [],
    });
    const asked = (question: string, right: string, wrong: string) => ({
      question,
      options: [
        { label: right, value: 'A' },
        { label: wrong, value: 'B' },
      ],
      answer: ['A'],
    });
    const AMOUNT = asked(
      'ما كمية غاز الأوزون التي يجب أن توجد في الجو؟',
      '300 دوبسون (DU)',
      '100 دوبسون (DU)',
    );
    const SCIENTIST = asked(
      'من العالم الذي بدأ قياس كمية غاز الأوزون في الغلاف الجوي؟',
      'دوبسون',
      'ديفي',
    );
    const V3 = {
      mathPlannerPromptVersion: 'whiteboard-math-lesson-planner-v3',
      mathPlannerAssessment: recordOf([binding]),
    };
    const loadPlannerStage = async () => ({
      outline: { outlines: [{ id: 'o-q2', type: 'quiz' } as SceneOutline] },
      language: 'ar-SA',
    });
    /** The findings on quizzes, without the objectives this lesson plans no quiz for. */
    const onQuizzes = (findings: readonly StoredFinding[]) =>
      findings.filter(
        ({ check, whatIsWrong }) =>
          check === QUIZ_UNIT_CHECK &&
          others.every(({ snapshot: { statement } }) => !whatIsWrong.includes(statement)),
      );
    const lessonWith = (...quizzes: AppScene[]) => [COVER, COMFORT, FORMATION, ...quizzes];
    const statedOf = async (quizzes: AppScene[], snapshot: object = {}) => {
      const { run, firstSave } = job(
        'g5.v12',
        [],
        lessonWith(...quizzes),
        { ...V3, ...snapshot },
        { loadPlannerStage },
      );
      await run();
      return onQuizzes(firstSave().findings);
    };

    it('has two facts to be told apart', () => {
      expect(references.map(({ fact }) => fact!.text)).toEqual(['300 دوبسون (DU)', 'دوبسون']);
    });

    it('states nothing when both are asked, in the order they were bound in', async () => {
      expect(await statedOf([checkQuiz('q2', 5, [AMOUNT, SCIENTIST])])).toEqual([]);
      // Nothing the writer reads names an order, so another order is a person's to put right.
      expect(await statedOf([checkQuiz('q2', 5, [SCIENTIST, AMOUNT])])).toMatchObject([
        { targetId: 'q2', severity: 'high', teacherReason: 'REGENERATION_REFUSED' },
      ]);
    });

    it('states a question whose key is not the approved answer, and asks for it again', async () => {
      const wrong = { ...SCIENTIST, answer: ['B'] };
      const [stated, ...rest] = await statedOf([checkQuiz('q2', 5, [AMOUNT, wrong])]);
      expect(rest).toEqual([]);
      expect(stated).toMatchObject({ targetId: 'q2', severity: 'high', teacherReason: null });
      expect(stated!.whatIsWrong).toContain('لا يسأل عن ما يطبعه الكتاب: «دوبسون».');
      // The writer is handed the wording it already has, and nothing new.
      expect(stated!.fixNote).toBe(
        'أعد كتابة الاختبار ليسأل سؤالًا إجابته كما يطبعها الكتاب: «دوبسون». لا تسأل عن أي شيء لا يطبعه الكتاب.',
      );
    });

    it.each([
      ['one is missing', [AMOUNT], ['«دوبسون»'], false],
      ['one is replaced', [AMOUNT, NEUTRAL_QUESTION], ['«دوبسون»'], true],
      ['one is asked twice', [AMOUNT, AMOUNT], ['«دوبسون»'], true],
      ['a question is added', [AMOUNT, SCIENTIST, NEUTRAL_QUESTION], [], true],
      ['the quiz is empty', [], ['«300 دوبسون (DU)»، «دوبسون»'], false],
    ])('states what is wrong when %s', async (_name, questions, missing, extra) => {
      const stated = await statedOf([checkQuiz('q2', 5, questions)], {
        // What the run saved is not what the Stage has now.
        mathPlannerCounts: {
          origins: { planned: ['o-q2'], inserted: {} },
          delivered: { assessments: [{ outlineId: 'o-q2', status: 'delivered' }] },
        },
      });
      expect(stated).toHaveLength(1);
      expect(stated[0]).toMatchObject(QUIZ_OF(stated[0]!.id, '5693'));
      for (const printed of missing)
        expect(stated[0]!.whatIsWrong).toContain(`لا يسأل عن ما يطبعه الكتاب: ${printed}.`);
      expect(stated[0]!.whatIsWrong.includes('ليست من الأسئلة المحددة له')).toBe(extra);
    });

    const quiz = checkQuiz('q2', 5, [AMOUNT, SCIENTIST]);
    it.each<[string, AppScene[], object, string]>([
      [
        'was added after the plan',
        [quiz, { ...quiz, id: 'q3', outlineId: 'o-q3', order: 6 } as AppScene],
        {},
        'q3',
      ],
      [
        'only looks like an attempt',
        [quiz, { ...quiz, id: 'q3', outlineId: 'o-q3-attempt', order: 6 } as AppScene],
        { mathPlannerCounts: { origins: { planned: [], inserted: {} } } },
        'q3',
      ],
      ['is there twice', [quiz, { ...quiz, id: 'q3', order: 6 } as AppScene], {}, 'q3'],
      [
        'stands on evidence that changed',
        [quiz],
        {
          mathPlannerAssessment: recordOf([
            sealed({ ...binding, items: [items[0]!, { ...items[1]!, evidence: 'before' }] }),
          ]),
        },
        'q2',
      ],
      ['has no record at all', [quiz], { mathPlannerAssessment: undefined }, 'q2'],
      ['is no longer on the Stage', [], {}, ''],
    ])('leaves a quiz that %s to a person', async (_name, quizzes, snapshot, targetId) => {
      const stated = (await statedOf(quizzes, snapshot)).filter(
        // A lesson with no record plans no quiz either: its objectives are stated apart.
        (finding) => finding.targetId === targetId,
      );
      expect(stated).toHaveLength(1);
      expect(stated[0]).toMatchObject({ status: 'open', teacherReason: 'REGENERATION_REFUSED' });
    });

    it('says when an objective has no quiz at all', async () => {
      const { run, firstSave } = job('g5.v12', [], lessonWith(quiz), V3, { loadPlannerStage });
      await run();
      const stated = firstSave().findings.filter(({ check }) => check === QUIZ_UNIT_CHECK);
      expect(stated).toHaveLength(others.length);
      expect(stated.every(({ targetId }) => targetId === '')).toBe(true);
    });

    it('takes no engine attempt for a quiz of the plan', async () => {
      const attempt = { ...quiz, id: 'q3', outlineId: 'o-x-attempt', order: 6 } as AppScene;
      const origins = { planned: ['o-q2'], inserted: { 'o-x-attempt': 'attempt' } };
      // This copy claims graded answers but has no assigned exercise or evidence.
      // It must not count as a planned quiz or invalidate the genuine one.
      const findings = await statedOf([quiz, attempt], { mathPlannerCounts: { origins } });
      expect(findings).toMatchObject([{
        targetId: 'q3',
        severity: 'high',
        teacherReason: 'REGENERATION_REFUSED',
        whatIsWrong: expect.stringContaining('لم نتحقق من إجابته'),
      }]);
    });

    it('is read as before in a lesson without the label, whatever its attempt holds', async () => {
      const stated = await statedOf([checkQuiz('q2', 5, [NEUTRAL_QUESTION])], {
        mathPlannerPromptVersion: undefined,
      });
      expect(stated.map(({ quizOf }) => quizOf?.unitId)).toEqual(['5691', '5693']);
      expect(stated[1]!.whatIsWrong).toBe(
        'الاختبار 4: «اختبر فهمك» لا يسأل عن ما يطبعه الكتاب: «300 دوبسون (DU)»، «دوبسون».',
      );
    });

    describe('once the review’s own repairs are done', () => {
      const short = checkQuiz('q2', 5, [AMOUNT]);
      /** A repair of one slide, and the lesson as the Stage holds it afterwards. */
      const repaired = (from: AppScene, to: AppScene): Partial<PackageReviewDeps> => {
        const loadScenes = vi
          .fn(async () => lessonWith(to))
          .mockResolvedValueOnce(lessonWith(from));
        return {
          loadPlannerStage,
          loadScenes,
          fixLoop: async ({ findings }) => ({
            findings: teacherOwned(findings),
            fixes: [{ sceneId: 's1', findingIds: [], outcome: 'fixed', code: null }],
            seenScenes: lessonWith(to),
          }),
        };
      };
      /** What the loop leaves of a finding it did not close. */
      const teacherOwned = (findings: StoredFinding[]) =>
        findings.map((finding) => ({
          ...finding,
          teacherReason: finding.teacherReason ?? ('STILL_WRONG' as const),
        }));
      const endedWith = async (
        scenes: AppScene[],
        deps: Partial<PackageReviewDeps>,
        snapshot: object = V3,
        claimed: PackageReview = CLAIMED,
      ) => {
        const { run, ended } = job('g5.v12', [], scenes, snapshot, deps, claimed);
        await run();
        return onQuizzes(ended().findings);
      };

      it('closes what a repair settled', async () => {
        const found = await endedWith(lessonWith(short), repaired(short, quiz));
        expect(found).toMatchObject([{ targetId: 'q2', status: 'fixed', teacherReason: null }]);
      });

      it('states what a repair of another slide broke', async () => {
        const found = await endedWith(lessonWith(quiz), repaired(quiz, short));
        expect(found).toMatchObject([
          { targetId: 'q2', status: 'open', teacherReason: 'NOT_ATTEMPTED' },
        ]);
        expect(found[0]!.whatIsWrong).toContain('«دوبسون»');
      });

      it('keeps one finding with its own story while the quiz stays wrong another way', async () => {
        const other = checkQuiz('q2', 5, [SCIENTIST]);
        const found = await endedWith(lessonWith(short), repaired(short, other));
        expect(found).toMatchObject([{ status: 'open', teacherReason: 'STILL_WRONG' }]);
        expect(found[0]!.whatIsWrong).toContain('«300 دوبسون (DU)»');
      });

      it.each([
        ['brought the whole quiz back', short, quiz, ['fixed']],
        ['brought a short quiz back', quiz, short, ['open']],
      ])(
        'reads a slide restored since the first answer that %s',
        async (_name, was, is, states) => {
          // The first answer is stored, as a run that resumes finds it.
          const before = await statedOf([was]);
          const claimed = { ...CLAIMED, reviewedAt: 4, summary: 's', findings: before };
          const found = await endedWith(lessonWith(is), { loadPlannerStage }, V3, claimed);
          expect(found.map(({ status }) => status)).toEqual(states);
        },
      );

      it.each<[string, object, Partial<PackageReviewDeps>]>([
        [
          'the saved lesson cannot be read',
          V3,
          { loadPlannerStage: async () => Promise.reject(new Error('no lesson')) },
        ],
        [
          'its Planner is one this build does not know',
          { ...V3, mathPlannerPromptVersion: 'later-planner' },
          { loadPlannerStage },
        ],
      ])('says that it could not check when %s', async (_name, snapshot, deps) => {
        const { run, firstSave, ended } = job('g5.v12', [], lessonWith(quiz), snapshot, deps);
        await run();
        for (const { findings } of [firstSave(), ended()]) {
          expect(onQuizzes(findings)).toMatchObject([
            {
              targetId: '',
              severity: 'high',
              status: 'open',
              teacherReason: 'REGENERATION_REFUSED',
            },
          ]);
          expect(onQuizzes(findings)[0]!.whatIsWrong).toContain('تعذّر التحقق');
          // The printed facts are checked as before.
          expect(findings.some(({ factOf }) => factOf !== undefined)).toBe(true);
        }
      });

      it('settles nothing by a check it could not do', async () => {
        const before = await statedOf([short]);
        const claimed = { ...CLAIMED, reviewedAt: 4, summary: 's', findings: before };
        const loadStage = async () => Promise.reject(new Error('no lesson'));
        const found = await endedWith(
          lessonWith(quiz),
          { loadPlannerStage: loadStage },
          V3,
          claimed,
        );
        expect(found.map(({ targetId, status }) => [targetId, status])).toEqual([
          ['q2', 'open'],
          ['', 'open'],
        ]);
      });

      it('never reads the saved lesson for a lesson without the label', async () => {
        const loadStage = vi.fn(loadPlannerStage);
        const found = await endedWith(
          lessonWith(quiz),
          { loadPlannerStage: loadStage },
          { ...V3, mathPlannerPromptVersion: undefined },
        );
        expect(loadStage).not.toHaveBeenCalled();
        expect(found.map(({ quizOf }) => quizOf?.unitId)).toEqual(['5691']);
      });
    });
  });

  it('g5.v11: no S8, no fact block, no stated finding — the review is exactly as before', async () => {
    const { run, sent, firstSave } = job('g5.v11');
    await run();
    const request = sent();
    expect(request.system).toBe(PACKAGE_REVIEW_SYSTEM_V11);
    expect(request.system).not.toContain('- S8:');
    expect(request.prompt).not.toContain(FACT_CHECK_HEADING);
    expect(JSON.stringify(request.output.jsonSchema)).not.toContain('"S8"');
    const stored = firstSave().findings;
    expect(stored).toEqual([]);
  });
});

describe('F-W3: the fix loop on lesson 309', () => {
  const book = teacherParityBook(bookOf(), V12, undefined)!;
  const texts = textOf();
  const partOf = new Map<string, number>(
    book.units.flatMap((unit) =>
      unit.partIndex === undefined ? [] : [[String(unit.contentUnitId), unit.partIndex] as const],
    ),
  );
  const stated = () => bookFactFindingsOf(factGapsInScenes(SCENES, [], book, texts), SCENES, texts);
  /** The stated facts of paragraph 3 of unit 5693 (Dobson) and of paragraph 4 (the spectroscope). */
  const ORPHANS = ['دوبسون', 'بالونات', 'مطياف بريور'];
  const orphans = () =>
    stated().filter((finding) => finding.targetId === '' && ORPHANS.includes(finding.factOf!.fact));
  /** The stated facts of the uses of chemistry (unit 5688), on the slide that teaches that paragraph. */
  const uses = () =>
    stated().filter((finding) => finding.targetId === 's1' && finding.factOf?.unitId === '5688');

  /** A written slide whose canvas prints `lines`. */
  const makeScene = (id: string, order: number, cited: string[], lines: string[]): AppScene =>
    ({
      ...scene(id, order, 'explanation', cited, [`شريحة ${id}`, ...lines]),
      actions: [{ id: 'a', type: 'speech', text: 'شرح' }],
    }) as AppScene;

  /**
   * The loop with test seams: the insert path answers a slide printing the facts its
   * instruction names (as a planner told to does), nothing is regenerated unless a
   * `regenerated` slide is given, and every re-check answers `recheck`.
   */
  function loop(
    findings: StoredFinding[],
    options: {
      insert?: (request: FactSlideInsertRequest) => AppScene;
      /** The slide `s1` as its regeneration leaves it. */
      regenerated?: AppScene;
      recheck?: ReviewerFinding[];
      /** The review's book (the units the reviewer read). */
      units?: ReviewBookUnit[];
      /** The Stage as the run started (default: the lesson's four scenes). */
      scenes?: AppScene[];
      /** The claimed review row (default: a first run). */
      review?: PackageReview;
      /** Every progress save, in order. */
      onProgress?: (findings: StoredFinding[], fixes: StoredFix[]) => void;
      /** A resumed run whose fact check could not be read: no word-for-word re-check. */
      noFactCheck?: true;
    } = {},
  ) {
    const inserted: AppScene[] = [];
    let order = 4;
    const insertSlide = vi.fn(async (request: FactSlideInsertRequest): Promise<AppScene> => {
      if (options.insert) {
        const given = options.insert(request);
        inserted.push(given);
        return given;
      }
      order += 0.1;
      const facts = [...request.instruction.matchAll(/«([^»]+)»/gu)].map((match) => match[1]!);
      const created = makeScene(`ins-${inserted.length + 1}`, order, [request.unitId], facts);
      inserted.push(created);
      return created;
    });
    /** The slides a regeneration of this run replaced (read live from then on). */
    const regeneratedIds = new Set<string>();
    const regenerate = vi.fn(
      async (_grant: unknown, sceneId: string, _request: { instruction: string }) => {
        if (!options.regenerated) throw new Error('nothing is regenerated in this run');
        regeneratedIds.add(sceneId);
        return {
          status: 200,
          body: {
            regenerationId: `tpsr-${sceneId}`,
            status: 'succeeded',
            replayed: false,
            sceneId,
            scene: options.regenerated,
            resultSceneRev: 2,
            current: { rev: 2, scene: options.regenerated },
          },
        };
      },
    );
    const callReviewer = vi.fn(async (request: ReviewCallRequest) => ({
      answer: { summary: 's', findings: request.focusIds?.size ? (options.recheck ?? []) : [] },
      call: {
        provider: 'anthropic' as const,
        modelString: 'anthropic:claude-opus-5-5',
        usage: null,
      },
    }));
    const fix = createPackageReviewFixLoop({
      insertSlide,
      regenerate: regenerate as never,
      regenerateAudio: (async (_grant: unknown, sceneId: string) => ({
        sceneId,
        scene: options.regenerated,
        rev: 3,
        generated: 1,
        missing: 0,
      })) as never,
      readVersion: (async () => ({
        id: 'version-1',
        tenantId: 'tenant-1',
        status: 'draft',
        currentStageId: 'stage-1',
      })) as never,
      readScene: async (_pool, _stage, sceneId) => {
        // The reviewed slide, until this run's regeneration replaced it.
        const found =
          options.regenerated && regeneratedIds.has(sceneId)
            ? options.regenerated
            : [...(options.scenes ?? SCENES), ...inserted].find(
                (candidate) => candidate.id === sceneId,
              );
        return found ? { rev: 1, scene: found } : null;
      },
    });
    const scenes = options.scenes ?? SCENES;
    const context: FixLoopContext = {
      pool: reviewPool,
      review: options.review ?? CLAIMED,
      units: options.units ?? [],
      slides: reviewSlidesOf(scenes),
      scenes,
      findings,
      learnerFirst: true,
      heartbeat: async () => true,
      callReviewer: callReviewer as never,
      recordProgress: async (nextFindings, nextFixes) =>
        options.onProgress?.(
          nextFindings.map((finding) => ({ ...finding })),
          nextFixes.map((fix) => ({ ...fix })),
        ),
      now: () => 5,
      ...(options.noFactCheck
        ? {}
        : { factGapsOf: (live) => factGapsInScenes(live, [], book, texts) }),
      factParts: partOf,
    };
    return { run: () => fix(context), insertSlide, regenerate, callReviewer };
  }

  it('the fix loop can add a slide for an S8 finding: one per paragraph, after the unit’s last slide', async () => {
    const { run, insertSlide, regenerate, callReviewer } = loop(orphans());
    const result = await run();
    const before = orphans();
    expect(before.map((finding) => finding.factOf?.fact)).toEqual(ORPHANS);
    // Two paragraphs of unit 5693 have no slide: two slides, nothing regenerated.
    expect(regenerate).not.toHaveBeenCalled();
    expect(insertSlide.mock.calls.map(([request]) => request.groupIndex)).toEqual([2, 3]);
    const [dobson, spectroscope] = insertSlide.mock.calls.map(([request]) => request);
    expect(dobson).toMatchObject({
      unitId: '5693',
      groupIndex: 2,
      // After the last teaching slide citing the unit: the formation slide.
      afterSceneId: 's2',
      idempotencyKey: 'rvf-review-1-5693-2',
      actorRef: 'system:package-reviewer',
    });
    expect(dobson!.instruction).toBe(factInsertInstruction('5693', 2, before.slice(0, 2)));
    expect(dobson!.instruction).toContain('teaches paragraph 3 of content unit 5693');
    expect(dobson!.instruction).toContain('«دوبسون», «بالونات»');
    expect(dobson!.instruction).toContain('never invent a fact it does not print');
    // In book order: the second paragraph's slide goes after the first one's.
    expect(spectroscope).toMatchObject({ groupIndex: 3, afterSceneId: 'ins-1' });
    expect(factInsertIdempotencyKey('review-1', '5693', 3)).toBe('rvf-review-1-5693-3');
    // Each new slide is judged as written, once: a re-check of it alone, between its neighbours.
    expect(callReviewer).toHaveBeenCalledTimes(2);
    const first = callReviewer.mock.calls[0]![0];
    expect([...first.focusIds!]).toEqual(['ins-1']);
    expect(first.slides.map((slide) => slide.id)).toEqual(['s2', 'ins-1', 'ins-2']);
    // The facts are on the slides now: decided by the word-for-word re-check of the live slides.
    const after = result.findings.filter((finding) => ORPHANS.includes(finding.factOf?.fact ?? ''));
    expect(after.map((finding) => [finding.status, finding.targetId])).toEqual([
      ['fixed', 'ins-1'],
      ['fixed', 'ins-1'],
      ['fixed', 'ins-2'],
    ]);
    expect(after.every((finding) => finding.teacherReason === null)).toBe(true);
    expect(result.fixes).toEqual([
      {
        sceneId: 'ins-1',
        findingIds: [before[0]!.id, before[1]!.id],
        outcome: 'fixed',
        code: FACT_SLIDE_INSERTED,
        regenerationId: null,
        // The model that served the new slide's re-check.
        reviewModel: 'anthropic:claude-opus-5-5',
        reviewProvider: 'anthropic',
      },
      {
        sceneId: 'ins-2',
        findingIds: [before[2]!.id],
        outcome: 'fixed',
        code: FACT_SLIDE_INSERTED,
        regenerationId: null,
        // The model that served the new slide's re-check.
        reviewModel: 'anthropic:claude-opus-5-5',
        reviewProvider: 'anthropic',
      },
    ]);
    // The slides as the loop last saw them, its own insertions included.
    expect(result.seenScenes?.map((scene) => scene.id)).toEqual([
      'cover',
      's1',
      's2',
      'q1',
      'ins-1',
      'ins-2',
    ]);
  });

  it('an inserted slide that still leaves the fact out stays open for the teacher', async () => {
    const { run, callReviewer } = loop(orphans().slice(0, 1), {
      insert: (request) => makeScene('ins-1', 4.1, [request.unitId], ['قياس الأوزون مهم']),
    });
    const result = await run();
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect(result.findings[0]).toMatchObject({
      status: 'open',
      targetId: 'ins-1',
      teacherReason: 'STILL_WRONG',
    });
    expect(result.fixes[0]).toMatchObject({ sceneId: 'ins-1', outcome: 'still_wrong', code: null });
  });

  it('a refused insertion is the teacher’s: nothing regenerated, no re-check, the code kept', async () => {
    const { run, insertSlide, regenerate, callReviewer } = loop(orphans(), {
      insert: () => {
        throw new TeachingPackageError('INSERTION_POSITION_NOT_ALLOWED', 'not adjacent');
      },
    });
    const result = await run();
    expect(insertSlide).toHaveBeenCalledTimes(2);
    expect(regenerate).not.toHaveBeenCalled();
    expect(callReviewer).not.toHaveBeenCalled();
    expect(result.findings.map((finding) => finding.teacherReason)).toEqual([
      'SLIDE_NOT_INSERTED',
      'SLIDE_NOT_INSERTED',
      'SLIDE_NOT_INSERTED',
    ]);
    // No slide was touched, so no slide counts as handled by a later run.
    expect(result.fixes.map((fix) => [fix.sceneId, fix.outcome, fix.code])).toEqual([
      ['', 'refused', 'INSERTION_POSITION_NOT_ALLOWED'],
      ['', 'refused', 'INSERTION_POSITION_NOT_ALLOWED'],
    ]);
    expect(result.seenScenes?.map((scene) => scene.id)).toEqual(['cover', 's1', 's2', 'q1']);
  });

  it('a paragraph that has a slide: regenerated once with the book’s sentence, closed by the re-check', async () => {
    const before = uses();
    expect(before.map((finding) => finding.factOf?.fact)).toEqual([
      'التبريد',
      'الثلاجات',
      'المكيفات',
      'الكريمات',
    ]);
    // The regeneration writes the four book sentences on the slide.
    const regenerated = makeScene(
      's1',
      2,
      ['5688'],
      before.map((finding) => finding.factOf!.sentence),
    );
    const { run, insertSlide, regenerate, callReviewer } = loop(before, { regenerated });
    const result = await run();
    expect(insertSlide).not.toHaveBeenCalled();
    expect(regenerate).toHaveBeenCalledTimes(1);
    const instruction = (regenerate.mock.calls[0]![2] as { instruction: string }).instruction;
    for (const finding of before) {
      expect(instruction).toContain(
        `(S8) أضف إلى الشريحة جملة الكتاب كما هي: «${finding.factOf!.sentence}»`,
      );
    }
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect(result.findings.map((finding) => finding.status)).toEqual([
      'fixed',
      'fixed',
      'fixed',
      'fixed',
    ]);
    expect(result.fixes).toEqual([
      {
        sceneId: 's1',
        findingIds: before.map((finding) => finding.id),
        outcome: 'fixed',
        code: null,
        regenerationId: 'tpsr-s1',
        reviewModel: 'anthropic:claude-opus-5-5',
        reviewProvider: 'anthropic',
      },
    ]);
    // None of the four facts is missing from the live slides the loop hands back.
    const left = factGapsInScenes(result.seenScenes ?? [], [], book, texts);
    expect(
      left.filter((gap) =>
        before.some(
          (finding) =>
            gap.unitId === finding.factOf?.unitId && gap.fact.text === finding.factOf?.fact,
        ),
      ),
    ).toEqual([]);
  });

  it('a regeneration that still leaves the fact out is STILL_WRONG, whatever the re-check says', async () => {
    // The slide came back without the sentence, and the re-review reports nothing on it.
    const { run, callReviewer } = loop(uses().slice(0, 1), {
      regenerated: makeScene('s1', 2, ['5688'], ['شيء آخر']),
    });
    const result = await run();
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect(result.findings[0]).toMatchObject({ status: 'open', teacherReason: 'STILL_WRONG' });
    expect(result.fixes[0]).toMatchObject({ outcome: 'still_wrong' });
  });

  it('the re-review’s own S8 is not added again for a fact the fix already targets', async () => {
    const before = uses();
    // The re-review of s1 reports S8 again, for the cooling the slide does not print.
    const again: ReviewerFinding = {
      targetId: 's1',
      check: 'S8',
      severity: 'high',
      bookEvidence: { quote: 'استعمالها في التبريد', unitId: '5688' },
      whatIsWrong: 'الشريحة لا تذكر التبريد',
      fixNote: 'أضف التبريد',
    };
    const { run } = loop(before, {
      regenerated: makeScene('s1', 2, ['5688'], ['نص آخر']),
      recheck: [again],
    });
    const result = await run();
    // One finding per fact: the server's, left open; no copy the re-review added.
    expect(result.findings).toHaveLength(before.length);
    expect(result.findings.every((finding) => finding.id.startsWith('b'))).toBe(true);
  });

  it('the reviewer’s own S8 with no slide gets its slide too, from the book it quotes', async () => {
    // A sentence the book prints in paragraph 3 of unit 5693.
    const quote = 'قياس كمية غاز الأوزون في الغلاف الجوي';
    const reviewer: StoredFinding = {
      id: 'f1',
      targetId: '',
      targetTitle: '',
      targetOrder: null,
      check: 'S8',
      severity: 'high',
      bookEvidence: { quote, unitId: '5693' },
      whatIsWrong: 'الدرس لا يذكر كيف قاس دوبسون الأوزون',
      fixNote: 'أضف شريحة عن قياس الأوزون',
      status: 'open',
      teacherReason: null,
    };
    const units = [{ id: '5693', title: null, role: null, text: texts.get('5693')! }];
    const { run, insertSlide } = loop([reviewer], { units });
    const result = await run();
    const request = insertSlide.mock.calls[0]![0];
    expect(request).toMatchObject({ unitId: '5693', groupIndex: 2, afterSceneId: 's2' });
    expect(request.idempotencyKey).toBe('rvf-review-1-5693-2');
    expect(request.instruction).toContain(`«${quote}»`);
    expect(request.instruction).toContain(reviewer.fixNote);
    expect(result.findings[0]).toMatchObject({ status: 'fixed', targetId: 'ins-1' });
    // Without the book in the run, the quote is not called the book's: no paragraph is
    // named, and the planner reads only what the reviewer found (review L6).
    const blind = loop([reviewer], { units: [] });
    await blind.run();
    const bare = blind.insertSlide.mock.calls[0]![0];
    expect(bare.groupIndex).toBeUndefined();
    expect(bare.idempotencyKey).toBe('rvf-review-1-5693-p');
    expect(bare.instruction).not.toContain(`«${quote}»`);
    expect(bare.instruction).toContain(reviewer.fixNote);
  });

  /** The review's book for the loop: lesson 309's units as the reviewer reads them. */
  const reviewUnits = (): ReviewBookUnit[] =>
    Object.entries(lesson().texts).map(([id, text]) => ({ id, title: null, role: null, text }));

  it('review M1 and L6: the reviewer’s own S8 with no slide gets its paragraph from its quote; only a quote the unit prints reaches the planner', async () => {
    const printed = 'قياس كمية غاز الأوزون في الغلاف الجوي';
    const unprinted = 'اخترع دوبسون جهازًا لقياس الأوزون من الفضاء';
    expect(factNamedIn({ text: printed, aliases: [] }, texts.get('5693')!)).toBe(true);
    expect(factNamedIn({ text: unprinted, aliases: [] }, texts.get('5693')!)).toBe(false);
    const reviewer = (id: string, quote: string): StoredFinding => ({
      id,
      targetId: '',
      targetTitle: '',
      targetOrder: null,
      check: 'S8',
      severity: 'high',
      bookEvidence: { quote, unitId: '5693' },
      whatIsWrong: `الدرس لا يذكر الحقيقة رقم ${id}`,
      fixNote: `أضف شريحة عن الحقيقة رقم ${id}`,
      status: 'open',
      teacherReason: null,
    });
    const { run, insertSlide } = loop([reviewer('f1', printed), reviewer('f2', unprinted)], {
      units: reviewUnits(),
    });
    await run();
    expect(insertSlide).toHaveBeenCalledTimes(2);
    // The printed sentence lies in the unit's third paragraph: the slide is for it, and the
    // planner is told the sentence as the book prints it.
    const [quoted, bare] = insertSlide.mock.calls.map(([request]) => request);
    expect(quoted).toMatchObject({ unitId: '5693', groupIndex: 2 });
    expect(quoted!.instruction).toContain(`«${printed}»`);
    // A quote the book does not print is never called the book's (F-4): the planner reads
    // only what the reviewer found, and is told to take everything from the unit.
    expect(bare!.groupIndex).toBeUndefined();
    expect(bare!.instruction).not.toContain(`«${unprinted}»`);
    expect(bare!.instruction).toContain('what the book prints in content unit 5693.');
    expect(bare!.instruction).toContain(reviewer('f2', unprinted).whatIsWrong);
    expect(bare!.instruction).toContain('never invent a fact it does not print');
    // Two paragraphs, two keys.
    expect(new Set(insertSlide.mock.calls.map(([request]) => request.idempotencyKey)).size).toBe(2);
  });

  it('review M2: a successful insertion is saved at once; an insertion this run cannot judge waits for the next press', async () => {
    const saves: Array<{ findings: StoredFinding[]; fixes: StoredFix[] }> = [];
    const first = orphans().slice(0, 1);
    const { run, callReviewer } = loop(first, {
      onProgress: (f, x) => void saves.push({ findings: f, fixes: x }),
    });
    await run();
    // The first save comes right after the insertion, before its re-check: the finding
    // already names the new slide and waits only for a re-check of it -- so a run evicted
    // before that re-check never asks for the insertion a second time.
    expect(saves[0]!.findings[0]).toMatchObject({
      id: first[0]!.id,
      targetId: 'ins-1',
      recheckOnly: true,
    });
    expect(saves[0]!.fixes).toEqual([]);
    expect(callReviewer).toHaveBeenCalledTimes(1);
    // A run evicted mid-insertion, an insertion still running, a lost lease: not a refusal.
    for (const code of [
      'SCENE_INSERTION_IN_PROGRESS',
      'INSERTION_LEASE_LOST',
      'IDEMPOTENCY_KEY_REUSED',
      'INSERTION_STAGE_BUSY',
    ]) {
      const waiting = loop(first, {
        insert: () => {
          throw new TeachingPackageError(code as never, 'not now');
        },
      });
      const result = await waiting.run();
      expect(result.findings[0]).toMatchObject({ status: 'open', teacherReason: 'NOT_ATTEMPTED' });
      expect(result.fixes[0]).toMatchObject({ sceneId: '', outcome: 'stopped', code });
    }
    // A real refusal stays the teacher's.
    const refused = loop(first, {
      insert: () => {
        throw new TeachingPackageError('INSERTION_POSITION_NOT_ALLOWED', 'no');
      },
    });
    expect((await refused.run()).findings[0]).toMatchObject({
      teacherReason: 'SLIDE_NOT_INSERTED',
    });
  });

  it('review M2: a resumed run finds the slide an earlier run of this review inserted, and only re-checks it', async () => {
    const dobson = orphans().find((finding) => finding.factOf?.fact === 'دوبسون')!;
    // The first answer read four slides; a fifth citing 5693 and carrying «دوبسون» is this
    // review's own insert, whose progress was lost before its re-check.
    const earlier = makeScene(
      'ins-earlier',
      4.5,
      ['5693'],
      ['قياس الأوزون', 'بدأ العالم دوبسون قياس كمية غاز الأوزون في الغلاف الجوي'],
    );
    const { run, insertSlide, callReviewer, regenerate } = loop([dobson], {
      scenes: [COVER, COMFORT, FORMATION, QUIZ, earlier],
      review: {
        ...CLAIMED,
        reviewBaseline: {
          digest: 'd'.repeat(32),
          sequence: ['cover', 's1', 's2', 'q1'],
          slides: {},
        },
      },
    });
    const result = await run();
    expect(insertSlide).not.toHaveBeenCalled();
    // It is on the Stage already: listed once, never regenerated (re-check N2).
    expect(regenerate).not.toHaveBeenCalled();
    expect(result.fixes.filter((fix) => fix.sceneId === 'ins-earlier')).toHaveLength(1);
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect([...callReviewer.mock.calls[0]![0].focusIds!]).toEqual(['ins-earlier']);
    expect(result.findings[0]).toMatchObject({ status: 'fixed', targetId: 'ins-earlier' });
  });

  it('review M8: a run inserts at most eight slides; the rest wait for the next press', async () => {
    const every = stated().filter((finding) => finding.targetId === '');
    // More than eight paragraph groups across the lesson's units have no slide.
    expect(
      new Set(every.map((finding) => `${finding.factOf?.unitId} ${finding.factOf?.groupIndex}`))
        .size,
    ).toBeGreaterThan(FACT_INSERTS_MAX_PER_RUN);
    const { run, insertSlide, callReviewer } = loop(every);
    const result = await run();
    expect(insertSlide).toHaveBeenCalledTimes(FACT_INSERTS_MAX_PER_RUN);
    expect(callReviewer).toHaveBeenCalledTimes(FACT_INSERTS_MAX_PER_RUN);
    const waiting = result.fixes.filter((fix) => fix.code === FACT_INSERTS_HELD);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((fix) => fix.outcome === 'stopped')).toBe(true);
    for (const fix of waiting) {
      for (const id of fix.findingIds) {
        expect(result.findings.find((finding) => finding.id === id)).toMatchObject({
          status: 'open',
          teacherReason: 'NOT_ATTEMPTED',
        });
      }
    }
  });

  it('review M6: a re-review’s S8 never rolls a fix back, and never repeats a fact the server states elsewhere', async () => {
    const dobson = orphans().find((finding) => finding.factOf?.fact === 'دوبسون')!;
    const before = uses();
    // The re-check of s1 reports an S8 about Dobson -- a fact the server already states
    // for another paragraph: a duplicate, dropped; the fix of s1 stands.
    const duplicate: ReviewerFinding = {
      targetId: 's1',
      check: 'S8',
      severity: 'high',
      bookEvidence: { quote: 'بدأ العالم دوبسون قياس الأوزون', unitId: '5693' },
      whatIsWrong: 'الشريحة لا تذكر دوبسون',
      fixNote: 'أضف دوبسون',
    };
    const kept = loop([dobson, ...before], {
      regenerated: makeScene(
        's1',
        2,
        ['5688'],
        before.map((finding) => finding.factOf!.sentence),
      ),
      recheck: [duplicate],
    });
    const result = await kept.run();
    expect(kept.regenerate).toHaveBeenCalledTimes(1);
    expect(result.fixes.filter((fix) => fix.sceneId === 's1')).toEqual([
      expect.objectContaining({ outcome: 'fixed', code: null }),
    ]);
    expect(result.findings.filter((finding) => finding.check === 'S8')).toHaveLength(
      before.length + 1,
    );
    // An S8 about a fact nobody stated is a finding of its own -- never a reason to undo
    // the fix and pay for a second one.
    const fresh: ReviewerFinding = {
      targetId: 's1',
      check: 'S8',
      severity: 'high',
      bookEvidence: {
        quote: 'وهي تمتص معظم الأشعة فوق البنفسجية قبل أن تصل إلى الأرض',
        unitId: '5693',
      },
      whatIsWrong: 'الشريحة لا توضح أهمية الأوزون في حماية الأرض',
      fixNote: 'وضّح أهمية الأوزون',
    };
    const own = loop(before, {
      regenerated: makeScene(
        's1',
        2,
        ['5688'],
        before.map((finding) => finding.factOf!.sentence),
      ),
      recheck: [fresh],
    });
    const added = await own.run();
    expect(own.regenerate).toHaveBeenCalledTimes(1);
    expect(added.fixes).toEqual([expect.objectContaining({ sceneId: 's1', outcome: 'fixed' })]);
    expect(added.findings.filter((finding) => finding.check === 'S8')).toHaveLength(
      before.length + 1,
    );
    expect(added.findings.at(-1)).toMatchObject({
      targetId: 's1',
      check: 'S8',
      status: 'open',
      whatIsWrong: fresh.whatIsWrong,
    });
  });

  it('review L7: with no word-for-word re-check, a fact the server stated is never closed by the reviewer’s silence', async () => {
    const before = uses().slice(0, 1);
    const { run, callReviewer } = loop(before, {
      regenerated: makeScene('s1', 2, ['5688'], ['نص آخر']),
      noFactCheck: true,
    });
    const result = await run();
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect(result.findings[0]).toMatchObject({
      status: 'open',
      teacherReason: 'REREVIEW_UNAVAILABLE',
      heldFor: 'recheck',
    });
    // A plain re-check on the next press, never a figure hold (re-check N8).
    expect(result.fixes[0]).toMatchObject({
      outcome: 'still_wrong',
      code: 'REREVIEW_UNAVAILABLE',
    });
  });

  it('review L3 and L4: a press may fix an S8 with no slide, and keeps two findings of one quiz apart', () => {
    const slides = reviewSlidesOf(SCENES);
    const dobson = orphans().find((finding) => finding.factOf?.fact === 'دوبسون')!;
    expect(
      seedRefixFindings([{ ...dobson, teacherReason: 'NOT_ATTEMPTED' }], slides),
    ).toMatchObject({
      insertable: true,
      sceneIds: [],
    });
    expect(seedRefixFindings(uses(), slides).insertable).toBe(false);
    const quizFindings = [QUIZ_OF('b1', '5691'), QUIZ_OF('b2', '5693')].map((finding) => ({
      ...finding,
      bookEvidence: { quote: '', unitId: finding.quizOf!.unitId },
      whatIsWrong: 'w',
      fixNote: 'f',
    }));
    expect(seedRefixFindings(quizFindings, slides).findings.map((finding) => finding.id)).toEqual([
      'b1',
      'b2',
    ]);
    const quoted = (id: string, quote: string): StoredFinding => ({
      id,
      targetId: '',
      targetTitle: '',
      targetOrder: null,
      check: 'S8',
      severity: 'high',
      bookEvidence: { quote, unitId: '5693' },
      whatIsWrong: 'w',
      fixNote: 'f',
      status: 'open',
      teacherReason: null,
    });
    expect(
      seedRefixFindings(
        [quoted('f1', 'بدأ العالم دوبسون'), quoted('f2', 'عن طريق الأقمار الاصطناعية')],
        slides,
      ).findings.map((finding) => finding.id),
    ).toEqual(['f1', 'f2']);
  });

  it('a later press keeps two stated facts of one slide apart', () => {
    const before = uses();
    expect(
      seedRefixFindings(before, reviewSlidesOf(SCENES)).findings.map(
        (finding) => finding.factOf?.fact,
      ),
    ).toEqual(['التبريد', 'الثلاجات', 'المكيفات', 'الكريمات']);
    // Two of the reviewer's own S8 on one slide are two copies of one problem: the newest.
    // SCI-02 (9d932834): a copy says the same thing about the same unit; two different
    // problems on one slide are kept apart.
    const copies = before.slice(0, 2).map((finding, index) => ({
      ...finding,
      factOf: undefined,
      whatIsWrong: before[0]!.whatIsWrong,
      bookEvidence: before[0]!.bookEvidence,
      id: `f${index + 1}`,
    }));
    expect(
      seedRefixFindings(copies, reviewSlidesOf(SCENES)).findings.map((finding) => finding.id),
    ).toEqual(['f2']);
  });

  it('F-W4: a check quiz that tests no fact of a unit is regenerated once from the facts; the live quiz decides', async () => {
    const part2 = factUnitsOfParts(book, PART2, factUnitsOf(book, texts));
    const quizScene = (questions: unknown[]): AppScene =>
      ({
        ...checkQuiz('q2', 5, questions),
        actions: [{ id: 'a', type: 'speech', text: 'شرح' }],
      }) as AppScene;
    const before = quizScene([NEUTRAL_QUESTION]);
    /** The re-check the job hands the loop: read off the live quiz's questions. */
    const quizUntestedOf = (live: readonly AppScene[]): QuizUntested[] =>
      live.flatMap((scene) => {
        if (scene.id !== 'q2') return [];
        const unitIds = quizUnitsNotTestedOf(
          (scene.content as { questions?: unknown[] }).questions as never,
          part2,
          new Set(),
        );
        return unitIds.length > 0 ? [{ sceneId: scene.id, unitIds }] : [];
      });
    expect(quizUntestedOf([before]).map((quiz) => quiz.unitIds)).toEqual([['5691', '5693']]);
    const run = async (regenerated: AppScene) => {
      let replaced = false;
      const regenerate = vi.fn(
        async (_grant: unknown, sceneId: string, _request: { instruction: string }) => {
          replaced = true;
          return {
            status: 200,
            body: {
              regenerationId: `tpsr-${sceneId}`,
              status: 'succeeded',
              replayed: false,
              sceneId,
              scene: regenerated,
              resultSceneRev: 2,
              current: { rev: 2, scene: regenerated },
            },
          };
        },
      );
      const callReviewer = vi.fn(async () => ({
        answer: { summary: 's', findings: [] },
        call: {
          provider: 'anthropic' as const,
          modelString: 'anthropic:claude-opus-5-5',
          usage: null,
        },
      }));
      const fix = createPackageReviewFixLoop({
        regenerate: regenerate as never,
        regenerateAudio: (async (_grant: unknown, sceneId: string) => ({
          sceneId,
          scene: regenerated,
          rev: 3,
          generated: 1,
          missing: 0,
        })) as never,
        readVersion: (async () => ({
          id: 'version-1',
          tenantId: 'tenant-1',
          status: 'draft',
          currentStageId: 'stage-1',
        })) as never,
        readScene: async () => ({ rev: 1, scene: replaced ? regenerated : before }),
      });
      const result = await fix({
        pool: reviewPool,
        review: CLAIMED,
        units: [],
        slides: reviewSlidesOf([COVER, before]),
        scenes: [COVER, before],
        findings: [
          {
            ...QUIZ_OF('b1', '5693'),
            bookEvidence: { quote: '', unitId: '5693' },
            whatIsWrong: 'الاختبار لا يسأل عن ما يطبعه الكتاب: «300 دوبسون (DU)»، «دوبسون».',
            fixNote: 'أعد كتابة الاختبار ليسأل عن «300 دوبسون (DU)» و«دوبسون».',
          },
        ],
        learnerFirst: true,
        heartbeat: async () => true,
        callReviewer: callReviewer as never,
        recordProgress: async () => {},
        now: () => 5,
        quizUntestedOf,
      } as never);
      return { result, regenerate };
    };
    // The regenerated quiz asks about Dobson: the unit is tested, the finding fixed.
    const fixed = await run(
      quizScene([
        NEUTRAL_QUESTION,
        {
          question: 'من العالم الذي بدأ قياس غاز الأوزون في الغلاف الجوي؟',
          options: [
            { label: 'دوبسون', value: 'A' },
            { label: 'ديفي', value: 'B' },
          ],
          answer: ['A'],
        },
      ]),
    );
    expect(fixed.regenerate).toHaveBeenCalledTimes(1);
    expect((fixed.regenerate.mock.calls[0]![2] as { instruction: string }).instruction).toContain(
      '(QUIZ_UNIT_NOT_TESTED) أعد كتابة الاختبار ليسأل عن «300 دوبسون (DU)» و«دوبسون»',
    );
    expect(fixed.result.findings[0]).toMatchObject({ status: 'fixed', teacherReason: null });
    expect(fixed.result.fixes[0]).toMatchObject({ sceneId: 'q2', outcome: 'fixed' });
    // The regenerated quiz still asks nothing of the unit: STILL_WRONG, the teacher's.
    const still = await run(quizScene([NEUTRAL_QUESTION]));
    expect(still.regenerate).toHaveBeenCalledTimes(1);
    expect(still.result.findings[0]).toMatchObject({
      status: 'open',
      teacherReason: 'STILL_WRONG',
    });
  });

  it('where a new slide goes when its unit has no slide at all: after its lesson part’s last slide', () => {
    // 5693 is in part 2, with 5691 and 5692; the lesson's slide on that part cites 5691 only.
    const scenes = [
      COVER,
      scene('p1', 2, 'explanation', ['5688'], ['أ']),
      scene('p2', 4, 'explanation', ['5691'], ['ب']),
      QUIZ,
    ];
    expect(factInsertAnchor('5693', scenes, partOf)).toBe('p2');
    // No lesson part known: after the last teaching slide of the lesson.
    expect(factInsertAnchor('5693', scenes)).toBe('p2');
    // The quiz and the cover teach nothing.
    expect(factInsertAnchor('9999', [COVER, QUIZ], partOf)).toBeNull();
    // A transition's plan entry makes it no anchor either, though its role says teaching
    // (re-check N8): the slide goes after the formation slide.
    const transition = {
      ...scene('tr1', 4.5, 'explanation', ['5693'], ['إلى ما بعد']),
      outlineId: 'o-tr1',
    } as AppScene;
    const withTransition = [COVER, COMFORT, FORMATION, transition, QUIZ];
    const plan = [
      { id: 'o-tr1', slideType: 'transition' },
      { id: 'o-s2', slideType: 'content' },
    ] as never[];
    const structural = structuralSceneIds(withTransition, plan);
    expect([...structural]).toEqual(['tr1']);
    expect(factInsertAnchor('5693', withTransition, partOf, structural)).toBe('s2');
    expect(factInsertAnchor('5693', withTransition, partOf)).toBe('tr1');
  });
});
