/**
 * The package reviewer's fix loop (ai-reviewer-layer plan D-1, §4.3, §4.4).
 *
 * For each slide with an auto-fixable open finding, ONCE:
 *   1. regenerate it through `regenerateSlideScene` under the system actor
 *      `system:package-reviewer`, with the finding's fix note as the
 *      instruction (the only text the slide writer sees);
 *   2. re-synthesise its narration through `scene-narration-audio.ts`, so a
 *      learner never hears old audio over a new slide;
 *   3. re-review ONLY that slide, with its neighbours (as they are now) as context.
 * A finding whose check the re-review no longer reports is `fixed` — unless the
 * slide's narration audio failed (`NARRATION_AUDIO_FAILED`, D-5), or (RV-4) it is
 * a HIGH finding and the re-review still reports any HIGH error on the slide. `fixed`
 * is written here only, always after a re-check of the regenerated slide. Reported
 * again, refused, not re-reviewed (`REREVIEW_UNAVAILABLE`) or not attempted →
 * it stays open with the reason the teacher reads; a new, different error the
 * re-review found is added open (`NOT_ATTEMPTED`).
 *
 * g5.v10 (quality plan W2): the re-review runs before the audio. A fix that made
 * the slide worse (`worseningFindings`) is restored from its pre-image and runs
 * once more with what it broke as «لا تفعل»; worse again → restored, and the
 * finding stays open (`STILL_WRONG`, fix code `FIX_ROLLED_BACK`).
 *
 * Teacher-only, never regenerated: S5 (a slide cannot be added or moved after
 * Scenes exist), a bank quiz, and a quiz check on a non-quiz Scene.
 *
 * g5.v12 (fact coverage, 28 Nov 2026): S8, a printed fact taught nowhere, is fixed
 * like any other finding -- the slide that teaches the paragraph is regenerated once
 * with the book's own sentence -- with two differences. A paragraph with no slide gets
 * ONE slide first, through the insertion service (`insertSlide`, the path the editor
 * and the Agent API use); the new slide is then judged as written, never regenerated.
 * And a fact the server stated itself (`factOf`) is decided by the word-for-word
 * re-check of the live slides (`factGapsOf`), as G1 and G2 are, never by the
 * reviewer's re-review alone.
 *
 * Stops cleanly — before any further paid call — when the version is no
 * longer the `draft` on the reviewed Stage, or a slide changed since the
 * review read it; every finding not yet handled stays open (`VERSION_CHANGED`).
 * The idempotency key is derived from the review and the Scene, so a resumed
 * review replays a finished regeneration instead of paying for it again.
 */
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import { isBoardReviewIssue } from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import { hasIntentDropMark } from '@/lib/server/teaching-package/intent-preservation';
import { labelScriptChanged } from '@/lib/server/teaching-package/label-script-check';
import {
  extractBookFacts,
  factGroupsOf,
  factIsTaught,
  factNamedIn,
  factSlidesOfScenes,
} from '@/lib/server/teaching-package/book-fact-coverage';
import { isLessonBudgetModel, isMathV5Path } from '@/lib/server/teaching-package/book-coverage';
import {
  canInsertSceneWithinBudget,
  LESSON_OVER_BUDGET,
  lessonBudgetLimits,
} from '@/lib/server/teaching-package/lesson-budget';
import { createLogger } from '@/lib/logger';
import { readVersionById } from '@/lib/persistence/teaching-package';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  namedBookImages,
  namedPages,
  reviewSlidesOf,
  sceneEditDigest,
  sceneToReviewSlide,
  type ReviewFigureEvidence,
  type ReviewSlide,
} from '@/lib/server/teaching-package/package-review-input';
import {
  duplicateStatedFact,
  insertFactSlide,
  type InsertFactSlide,
} from '@/lib/server/teaching-package/package-review-facts';
import {
  BOOK_FACT_CHECK,
  CONCEPT_TEACHING_CHECK,
  GENERATION_ISSUE_CHECK,
  QUIZ_UNIT_CHECK,
  LABEL_SCRIPT_CHECK,
  PACKAGE_QUIZ_CHECKS,
  type ReviewerFinding,
} from '@/lib/server/teaching-package/package-review-prompt';
import type {
  StoredFinding,
  StoredFix,
  TeacherReason,
} from '@/lib/server/teaching-package/package-review-store';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';
import { regenerateSceneNarrationAudio } from '@/lib/server/teaching-package/scene-narration-audio';
import type { ReviewEvidenceItem } from '@/lib/server/teaching-package/regenerate-one-scene';
import {
  regenerateSlideScene,
  restoreSlideScene,
  SCENE_REGENERATION_LIMITS,
  type RegenerationGrant,
} from '@/lib/server/teaching-package/scene-regeneration';
import {
  readLiveScene,
  sceneRegenerationLeaseSeconds,
} from '@/lib/server/teaching-package/scene-regeneration-store';
import type { AppScene } from '@/lib/types/stage';
import type {
  FixLoop,
  FixLoopContext,
  ReviewCallAnswer,
} from '@/lib/server/teaching-package/package-review';

const log = createLogger('PackageReviewFixLoop');

/** The system actor every reviewer regeneration is recorded under (plan §4.4). */
export const PACKAGE_REVIEWER_ACTOR = 'system:package-reviewer';

/**
 * The checks a regeneration may fix (plan §4.3); S5 is the teacher's. g5.v10's S6
 * (screen and narration disagree, an item left unexplained) is fixed by regenerating
 * the slide. Its S7 (a weak-student call: a letter read by its Arabic name, a claim
 * tested before it is stated, a drawing against its givens) is fixed the same way
 * since the quality plan W2 (owner: zero manual corrections, 15 Nov 2026). S6/S7
 * exist only in package-review-v2, so v1 reviews are unchanged.
 */
const AUTO_FIX_CHECKS: ReadonlySet<string> = new Set([
  // 21 Nov 2026: G1 is the server-stated "kept generation issue" finding; the slide is
  // regenerated once exactly like any other auto-fixable finding.
  'G1',
  'G2',
  'S1',
  'S2',
  'S3',
  'S4',
  'S6',
  'S7',
  // g5.v12 (fact coverage): a printed fact taught nowhere; a slide is regenerated with
  // the book's sentence, or one is inserted for a paragraph that has none.
  'S8',
  // g5.v12 (fact coverage F-W4): a check quiz tests no printed fact of one of its units;
  // the quiz is regenerated once from the unit's facts.
  QUIZ_UNIT_CHECK,
  'Q1',
  'Q2',
  'Q5',
  // GTP DG2-WP5 (g5.v16 only): authored-performance accuracy errors, each fixed by one
  // narration regeneration of its slide with the reviewer's fix note. Safe in the global
  // set: only the `package-review-v16` parser scope accepts AP codes, so no pinned review
  // can ever produce one. GTP Fix Plan V1.1 D2 (owner rule: zero manual corrections): an
  // unanswered question (AP1) is regenerated the same way, with its fix note, so
  // "Regenerate flagged" settles it without a manual edit.
  'AP1',
  'AP2',
  'AP3',
  'AP4',
  'AP5',
]);

const SEVERITY_RANK: Readonly<Record<string, number>> = { low: 1, medium: 2, high: 3 };

/**
 * RV-4: the server's own findings, each closed by a deterministic re-check of the
 * live scene (G1: no kept generation issue; G2: the book's Latin labels), never by
 * the reviewer's re-review alone. g5.v12: a stated fact (`StoredFinding.factOf`) is one
 * of them (its re-check is `FixLoopContext.factGapsOf`).
 */
const SERVER_CHECKS: ReadonlySet<string> = new Set([GENERATION_ISSUE_CHECK, LABEL_SCRIPT_CHECK]);
const isServerCheck = (finding: StoredFinding): boolean =>
  SERVER_CHECKS.has(finding.check) || finding.factOf !== undefined || finding.quizOf !== undefined;

/** g5.v12 (fact coverage): the fix code of a slide the loop inserted (S8) and kept. */
export const FACT_SLIDE_INSERTED = 'FACT_SLIDE_INSERTED';

/** The service's own limit on an insertion instruction. */
const FACT_INSERT_INSTRUCTION_MAX = 2_000;

/**
 * g5.v12 (fact coverage): where a slide for a paragraph the lesson has none goes, in
 * book order: after the last teaching slide citing its unit, else after the last
 * teaching slide of its lesson part, else after the last teaching slide of the lesson.
 */
export function factInsertAnchor(
  unitId: string,
  scenes: readonly AppScene[],
  parts?: ReadonlyMap<string, number>,
  /** The Scenes whose plan entry is a cover or a transition: never an anchor. */
  structural?: ReadonlySet<string>,
): string | null {
  const written = factSlidesOfScenes(scenes);
  const teaching = scenes
    .map((scene, index) => ({ scene, slide: written[index]! }))
    .filter((one) => one.slide.teaches && !structural?.has(one.scene.id))
    .sort((a, b) => (a.scene.order ?? 0) - (b.scene.order ?? 0))
    .reverse();
  const lastCiting = (test: (unitIds: readonly string[]) => boolean): string | null => {
    const found = teaching.find((one) => test(one.slide.unitIds));
    return found ? found.scene.id : null;
  };
  const part = parts?.get(unitId);
  return (
    lastCiting((unitIds) => unitIds.includes(unitId)) ??
    (part === undefined
      ? null
      : lastCiting((unitIds) => unitIds.some((id) => parts?.get(id) === part))) ??
    // The list runs newest first: its head is the lesson's last teaching slide.
    teaching[0]?.scene.id ??
    null
  );
}

/**
 * Review M8: the most slides one run inserts for paragraphs with none. A press inserts
 * the next few; the rest wait, unattempted.
 */
export const FACT_INSERTS_MAX_PER_RUN = 8;

/** The fix code of an S8 orphan a run left for the next press (the cap above). */
export const FACT_INSERTS_HELD = 'FACT_INSERTS_HELD';

/**
 * Review M2: an insertion whose outcome this run cannot know -- evicted mid-insertion, its
 * key already naming a run (`IDEMPOTENCY_KEY_REUSED`), still running on the Stage, or its
 * lease lost -- is not a refusal. The finding is left unattempted, and the next press
 * tries again (a fresh first review states nothing for a fact a live slide already carries).
 */
const RETRIABLE_INSERT_CODES: ReadonlySet<string> = new Set([
  'SCENE_INSERTION_IN_PROGRESS',
  'INSERTION_LEASE_LOST',
  'IDEMPOTENCY_KEY_REUSED',
  'INSERTION_STAGE_BUSY',
  'STAGE_LOCKED',
  'DOCUMENT_NOT_CURRENT',
]);

/** Deterministic (the rules of `fixIdempotencyKey`): one insertion per review and paragraph. */
export function factInsertIdempotencyKey(reviewId: string, unitId: string, groupIndex?: number) {
  const key = `rvf-${reviewId}-${unitId}-${groupIndex === undefined ? 'p' : groupIndex}`.replace(
    /[^A-Za-z0-9_-]/g,
    '_',
  );
  return key.length > 128 ? key.slice(0, 128) : key;
}

/**
 * The instruction the insert planner reads for one paragraph (the plan repair's words).
 * For the reviewer's own finding, its quote is called the book's only when the unit
 * prints it (`printedQuotes`, review L6): the planner is never handed an unprinted fact.
 */
export function factInsertInstruction(
  unitId: string,
  groupIndex: number | undefined,
  findings: readonly StoredFinding[],
  printedQuotes: ReadonlySet<string> = new Set(),
): string {
  const facts = [
    ...new Set(findings.flatMap((finding) => (finding.factOf ? [finding.factOf.fact] : []))),
  ];
  // A quote the unit prints, in order and once.
  const quotes = [
    ...new Set(
      findings
        .map((finding) => finding.bookEvidence.quote.trim())
        .filter((quote) => quote !== '' && printedQuotes.has(quote)),
    ),
  ];
  const lines =
    facts.length > 0
      ? [
          `Plan the slide (contentRole explanation) that teaches paragraph ${
            groupIndex === undefined ? '?' : groupIndex + 1
          } of content unit ${unitId} as the book prints it.`,
          `Its key points must name these printed facts: ${facts.map((fact) => `«${fact}»`).join(', ')}.`,
        ]
      : [
          `Plan the slide (contentRole explanation) that teaches what the book prints in content unit ${unitId}${
            quotes.length > 0 ? `: ${quotes.map((quote) => `«${quote}»`).join(' ')}` : ''
          }.`,
          ...findings.map((finding) => `The reviewer found: ${finding.whatIsWrong}`),
          ...findings.map((finding) => finding.fixNote),
        ];
  const text = `${lines.join(' ')} Take every word and value from the unit: never invent a fact it does not print.`;
  return text.length > FACT_INSERT_INSTRUCTION_MAX
    ? `${text.slice(0, FACT_INSERT_INSTRUCTION_MAX - 1)}…`
    : text;
}

/**
 * RV-1/RV-4 (g5.v12): the fix code of a slide whose re-check did not see book figures
 * a finding needed, so it stayed open (`REREVIEW_UNAVAILABLE`). A flagged-slide
 * regeneration retries exactly these (`seedRefixFindings`).
 */
export const REREVIEW_FIGURES_HELD = 'REREVIEW_FIGURES_HELD';

/**
 * g5.v10 quality plan W2: the re-review findings that show a fix made its slide
 * WORSE — a new High, S2 (wrong working) or S6 (screen and voice disagree) that
 * the fix did not target, or a targeted check reported at a higher severity than
 * the finding it fixed (item 208's f1: a Low S6 note gave a High S6 misread time).
 * An error already open on the slide outside the fix is not "new".
 */
export function worseningFindings(
  rereview: readonly ReviewerFinding[],
  targeted: readonly StoredFinding[],
  alreadyOpenChecks: ReadonlySet<string>,
): ReviewerFinding[] {
  const targetedRank = new Map<string, number>();
  for (const finding of targeted) {
    const rank = SEVERITY_RANK[finding.severity] ?? 0;
    targetedRank.set(finding.check, Math.max(rank, targetedRank.get(finding.check) ?? 0));
  }
  return rereview.filter((finding) => {
    if (alreadyOpenChecks.has(finding.check)) return false;
    const rank = SEVERITY_RANK[finding.severity] ?? 0;
    const before = targetedRank.get(finding.check);
    if (before !== undefined) return rank > before;
    return finding.severity === 'high' || finding.check === 'S2' || finding.check === 'S6';
  });
}

/** Findings no regeneration can fix (plan §4.3): they go straight to the teacher. */
export function teacherOnlyReason(
  finding: StoredFinding,
  slides: readonly ReviewSlide[],
): TeacherReason | null {
  if (finding.check === 'S5') return 'S5_TEACHER_ONLY';
  // Experiment (1 Dec 2026, audit RC7): a conceptual-teaching note is advisory.
  if (finding.check === CONCEPT_TEACHING_CHECK) return 'TEACHING_NOTE';
  const slide = slides.find((candidate) => candidate.id === finding.targetId);
  // g5.v12 (fact coverage): an S8 with no slide names a paragraph the lesson has no
  // slide for. Nothing is regenerated: the fix loop inserts one.
  if (!slide) return finding.check === BOOK_FACT_CHECK ? null : 'S5_TEACHER_ONLY';
  if (slide.bankQuiz) return 'BANK_QUIZ_NOT_REGENERABLE';
  const isQuizCheck = (PACKAGE_QUIZ_CHECKS as readonly string[]).includes(finding.check);
  if (isQuizCheck && slide.sceneType !== 'quiz') return 'REGENERATION_REFUSED';
  if (!AUTO_FIX_CHECKS.has(finding.check)) return 'REGENERATION_REFUSED';
  return null;
}

/**
 * One instruction for one regeneration: every open note of the slide, within the
 * limits. W2's retry adds what the rolled-back attempt broke, as «لا تفعل».
 */
/** Experiment (1 Dec 2026): every reviewer fix keeps the book's definition sentences. */
export const KEEP_DEFINITIONS_LINE =
  'أبقِ كل جملة تعريف من الكتاب على الشريحة وفي التعليق كما هي حرفيًا، دون حذف كلمة أو اختصار.';
/**
 * Experiment C5.17 (owner, 2 Dec 2026): every reviewer fix keeps a textbook key concept's
 * official heading («مفهوم أساسي: …») exactly; it is never renamed, shortened or paraphrased.
 */
export const KEEP_KEY_CONCEPT_TITLES_LINE =
  'أبقِ عنوان «مفهوم أساسي» الرسمي من الكتاب على الشريحة كما هو حرفيًا، دون إعادة تسمية أو اختصار أو إعادة صياغة.';

export function fixInstruction(
  findings: readonly StoredFinding[],
  avoid: readonly ReviewerFinding[] = [],
): string {
  const lines = findings.map((finding) => `- (${finding.check}) ${finding.fixNote}`);
  let text = `صحّح هذه الشريحة حسب ملاحظات مراجعة الكتاب، ولا تغيّر غير ذلك:\n${lines.join('\n')}`;
  // Experiment (1 Dec 2026): a fix once dropped «أي نقطة» from a book definition.
  text += `\n${KEEP_DEFINITIONS_LINE}`;
  text += `\n${KEEP_KEY_CONCEPT_TITLES_LINE}`;
  if (avoid.length > 0) {
    const broke = avoid.map((finding) => `- ${finding.whatIsWrong}`);
    text += `\nمحاولة سابقة لهذا التصحيح أفسدت الشريحة؛ لا تفعل ذلك مرة أخرى، واحتفظ بكل ما كان صحيحًا:\n${broke.join('\n')}`;
  }
  const { max } = SCENE_REGENERATION_LIMITS.instruction;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Variant C (scientific evidence propagation): extract non-empty reviewer `bookEvidence`
 * items for the findings targeting one slide, deduplicated and preserving order.
 */
export function reviewEvidenceOf(findings: readonly StoredFinding[]): ReviewEvidenceItem[] {
  const seen = new Set<string>();
  const items: ReviewEvidenceItem[] = [];
  for (const finding of findings) {
    const quote = finding.bookEvidence?.quote?.trim() ?? '';
    if (!quote) continue;
    const unitId = finding.bookEvidence.unitId?.trim() || null;
    const key = `${finding.check}|${unitId ?? ''}|${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ check: finding.check, unitId, quote });
  }
  return items;
}

/** Deterministic, within the key rules (`[A-Za-z0-9_-]`, 8–128). */
export function fixIdempotencyKey(reviewId: string, sceneId: string): string {
  const key = `rv-${reviewId}-${sceneId}`.replace(/[^A-Za-z0-9_-]/g, '_');
  return key.length > SCENE_REGENERATION_LIMITS.idempotencyKey.max
    ? key.slice(0, SCENE_REGENERATION_LIMITS.idempotencyKey.max)
    : key;
}

/**
 * LOW-1: the reviewer's slide regenerations never hold a lease as long as the
 * review lease (40 min), whatever `SCENE_REGENERATION_LEASE_SECONDS` says, so
 * an evicted run's T2 can never commit after the review was resumed. A local
 * constant: importing the review lease from `package-review` would close an
 * import cycle. The editor's own regenerations are untouched.
 */
export const REVIEWER_REGENERATION_LEASE_MAX_SECONDS = 20 * 60;

/** The lease the reviewer's slide regenerations run under. */
export function reviewerRegenerationLeaseSeconds(): number {
  return Math.min(sceneRegenerationLeaseSeconds(), REVIEWER_REGENERATION_LEASE_MAX_SECONDS);
}

/**
 * MEDIUM-1 (D-13): the one derived key used after this slide's regeneration
 * was left uncommitted. Deterministic, so a later resume replays it too (a
 * succeeded K-r costs nothing again).
 */
export function fixRetryIdempotencyKey(reviewId: string, sceneId: string): string {
  const base = fixIdempotencyKey(reviewId, sceneId);
  const max = SCENE_REGENERATION_LIMITS.idempotencyKey.max;
  return `${base.length > max - 2 ? base.slice(0, max - 2) : base}-r`;
}

/** W2: the one derived key of the retry after a fix made the slide worse. */
export function fixWorseRetryIdempotencyKey(reviewId: string, sceneId: string): string {
  const base = fixIdempotencyKey(reviewId, sceneId);
  const max = SCENE_REGENERATION_LIMITS.idempotencyKey.max;
  return `${base.length > max - 2 ? base.slice(0, max - 2) : base}-w`;
}

/**
 * The stored failures of a regeneration left uncommitted — nothing of it was
 * ever committed: T2's scene write and the move to `succeeded` are one
 * transaction, and the failure write and the lease reclaim touch only
 * `running` rows. After an eviction (regeneration lease ≤ 20 min, review
 * lease 40 min) the resumed run usually finds the row reclaimed
 * (`LEASE_EXPIRED`) or its late commit refused (`REGENERATION_LEASE_LOST`);
 * `ABORTED` is a call the eviction stopped.
 */
const UNCOMMITTED_FAILURES: ReadonlySet<string> = new Set([
  'ABORTED',
  'LEASE_EXPIRED',
  'REGENERATION_LEASE_LOST',
]);

/** A replay of a regeneration left uncommitted. */
function isUncommittedReplay(error: unknown): boolean {
  if (!(error instanceof TeachingPackageError)) return false;
  const details = error.details as { replayed?: unknown; failureCode?: unknown } | undefined;
  return (
    details?.replayed === true &&
    typeof details.failureCode === 'string' &&
    UNCOMMITTED_FAILURES.has(details.failureCode)
  );
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/** The slide and its neighbours by display order, the changed slide replaced. */
function neighbourhood(slides: readonly ReviewSlide[], changed: ReviewSlide): ReviewSlide[] {
  const ordered = slides.map((slide) => (slide.id === changed.id ? changed : slide));
  const index = ordered.findIndex((slide) => slide.id === changed.id);
  return ordered.slice(Math.max(0, index - 1), index + 2);
}

/**
 * Review LOW: the same slide but for its narration audio references (and geometry), which
 * `sceneEditDigest` leaves out itself (review of 7d7dddc6).
 */
function sameMaterialWithoutAudio(a: AppScene, b: AppScene): boolean {
  return sceneEditDigest(a) === sceneEditDigest(b);
}

/** What the reviewer saw, compared with what the database holds now. */
function sceneChanged(live: AppScene, reviewed: AppScene | undefined): boolean {
  if (!reviewed) return true;
  // Review of 7d7dddc6 (MEDIUM-2): an edit is any change but geometry and narration audio
  // (`sceneEditDigest`, key-order-blind): an auto-height autosave or a move is none.
  return sceneEditDigest(live) !== sceneEditDigest(reviewed);
}

export interface FixLoopDeps {
  regenerate?: typeof regenerateSlideScene;
  /** W2: puts a regeneration's pre-image back (production: `restoreSlideScene`). */
  restore?: (
    pool: ConnectableQueryable,
    grant: RegenerationGrant,
    regenerationId: string,
  ) => Promise<{ scene: AppScene }>;
  regenerateAudio?: typeof regenerateSceneNarrationAudio;
  readVersion?: typeof readVersionById;
  readScene?: (
    pool: ConnectableQueryable,
    stageId: string,
    sceneId: string,
  ) => Promise<{ rev: number; scene: AppScene } | null>;
  /**
   * g5.v12 (fact coverage): one slide for a paragraph the lesson has none (production:
   * `insertFactSlide`, the insertion service).
   */
  insertSlide?: InsertFactSlide;
}

/**
 * W6 (g5.v13 lesson budget build plan, 29 Nov 2026): S8 repair ladder.
 * Strict order:
 *   1. re-check both channels (canvas + narration) in the same book part with W1 normalisation;
 *   2. re-link the source (`contentUnitChange`) if said on a fitting scene citing a sibling unit;
 *   3. `mode: 'narration'` regeneration if source is right and fact is missing in speech only;
 *   4. full regeneration when a visual is required (`VISUAL_REQUIRED`, quiz-cited fact);
 *   5. insert only when no fitting scene exists AND the lesson is below 20 scenes, else record for admin.
 */
export type S8RepairStep =
  | { step: 'already_covered'; sceneId: string; reason: string }
  | { step: 'relink_source'; targetSceneId: string; unitId: string }
  | { step: 'regenerate_narration'; targetSceneId: string }
  | { step: 'regenerate_full'; targetSceneId: string; reason: string }
  | { step: 'insert_slide'; unitId: string }
  | { step: 'record_for_admin'; code: typeof LESSON_OVER_BUDGET; reason: string };

export interface S8RepairLadderInput {
  unitId: string;
  factText: string;
  /** Book text of the unit (for W1-normalised fact extraction/matching). */
  unitText?: string;
  /** Scenes belonging to the same book part (teaching slides). */
  samePartScenes: readonly AppScene[];
  /** Optional explicit fitting target scene id when already identified. */
  fittingSceneId?: string | null;
  /** Total scene count of the lesson (slides + quizzes). */
  totalSceneCount: number;
  /** Experiment (1 Dec 2026): the lesson's scene maximum (MATH 30, others 20). */
  maxScenes?: number;
  /**
   * g5.v15 MATH (owner, 3 Dec 2026, D5): the scene number is a reference reported as a
   * warning on Submit and Approve, so a needed insert is never refused because of it.
   */
  scenesAreReference?: boolean;
  /** True when VISUAL_REQUIRED or a quiz-cited fact requires visible canvas changes. */
  visualRequired?: boolean;
  /** True when a quiz cites this fact (must be visible on canvas). */
  quizCitedFact?: boolean;
}

const NON_TEACHING_SLIDE_TYPES = new Set(['cover', 'contents', 'transition', 'end']);

/**
 * F2 (g5.v13): filter scenes to teaching slides in the SAME book part as `unitId`,
 * matching the scope of `book-fact-coverage.ts` (`findFactGaps`) and excluding
 * cover, summary, orientation, check_understanding, structural slides, and check-solution
 * slides (a `worked_example` preceded by its attempt quiz).
 */
export function sameBookPartTeachingScenes(
  scenes: readonly AppScene[],
  unitId: string,
  factParts?: ReadonlyMap<string, number>,
): AppScene[] {
  const ordered = [...scenes].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const targetPart = factParts?.get(unitId);

  return ordered.filter((scene, idx) => {
    const written = factSlidesOfScenes([scene])[0];
    if (!written || !written.teaches) return false;
    const content = scene.content as { slideType?: unknown; contentRole?: unknown } | undefined;
    if (NON_TEACHING_SLIDE_TYPES.has(String(content?.slideType ?? ''))) return false;
    // Exclude check-solution slides preceded by an attempt quiz sharing their cited units.
    if (content?.contentRole === 'worked_example' && idx > 0) {
      const prev = ordered[idx - 1];
      const cited = new Set((scene.sourceContentUnitIds ?? []).map(String));
      if (
        prev?.type === 'quiz' &&
        ((prev.outlineId?.endsWith('-attempt') ?? false) ||
          (prev.sourceContentUnitIds ?? []).some((id) => cited.has(String(id))))
      ) {
        return false;
      }
    }
    const sceneUnits = (scene.sourceContentUnitIds ?? []).map(String);
    if (targetPart !== undefined && factParts) {
      return sceneUnits.some((cited) => factParts.get(cited) === targetPart);
    }
    // Without factParts, only match scenes that cite this unit directly (never whole-lesson).
    return sceneUnits.includes(unitId);
  });
}

export function chooseS8RepairAction(input: S8RepairLadderInput): S8RepairStep {
  const {
    unitId,
    factText,
    unitText,
    samePartScenes,
    fittingSceneId,
    totalSceneCount,
    visualRequired = false,
    quizCitedFact = false,
  } = input;

  // Extract matching BookFact using W1 rules if unitText is available.
  const extractedFacts = unitText ? extractBookFacts(unitText) : [];
  const matchedFact =
    extractedFacts.find(
      (f) =>
        f.text === factText ||
        factNamedIn({ text: factText, aliases: [] }, f.text) ||
        factNamedIn({ text: f.text, aliases: f.aliases }, factText),
    ) ?? null;

  const sceneCoversFact = (scene: AppScene): boolean => {
    const written = factSlidesOfScenes([scene])[0];
    if (!written || !written.teaches) return false;
    if (matchedFact && factIsTaught(matchedFact, [written.text])) return true;
    return factNamedIn({ text: factText, aliases: [] }, written.text);
  };

  // Step 1: re-check both channels (canvas + narration) in the same book part with W1 normalisation.
  for (const scene of samePartScenes) {
    if (!sceneCoversFact(scene)) continue;
    const citesUnit = (scene.sourceContentUnitIds ?? []).some((id) => String(id) === unitId);
    if (citesUnit) {
      return {
        step: 'already_covered',
        sceneId: scene.id,
        reason: `fact «${factText}» is already covered across canvas+narration on scene ${scene.id}`,
      };
    }
    // Step 2: said on a fitting scene in the same book part citing a sibling unit -> re-link source.
    return {
      step: 'relink_source',
      targetSceneId: scene.id,
      unitId,
    };
  }

  // Find a fitting scene citing this unit (or explicit target).
  const targetScene =
    (fittingSceneId ? samePartScenes.find((s) => s.id === fittingSceneId) : undefined) ??
    samePartScenes.find(
      (s) =>
        factSlidesOfScenes([s])[0]?.teaches === true &&
        (s.sourceContentUnitIds ?? []).some((id) => String(id) === unitId),
    );

  if (targetScene) {
    // Step 4: visual required or quiz-cited fact -> full scene regeneration.
    if (visualRequired || quizCitedFact) {
      return {
        step: 'regenerate_full',
        targetSceneId: targetScene.id,
        reason: visualRequired ? 'VISUAL_REQUIRED' : 'QUIZ_CITED_FACT',
      };
    }
    // Step 3: source is right and fact is missing in speech only -> mode=narration regeneration.
    return {
      step: 'regenerate_narration',
      targetSceneId: targetScene.id,
    };
  }

  // Step 5: insert only when no fitting scene exists AND lesson is below 20 scenes.
  const budget = canInsertSceneWithinBudget(totalSceneCount, true, input.maxScenes);
  if (budget.allowed || input.scenesAreReference === true) {
    return { step: 'insert_slide', unitId };
  }
  return {
    step: 'record_for_admin',
    code: LESSON_OVER_BUDGET,
    reason: budget.message,
  };
}

export function createPackageReviewFixLoop(deps: FixLoopDeps = {}): FixLoop {
  const regenerate = deps.regenerate ?? regenerateSlideScene;
  const restore = deps.restore ?? restoreSlideScene;
  const regenerateAudio = deps.regenerateAudio ?? regenerateSceneNarrationAudio;
  const readVersion = deps.readVersion ?? readVersionById;
  const readScene =
    deps.readScene ?? ((pool, stageId, sceneId) => readLiveScene(pool, stageId, sceneId));
  const insertSlide = deps.insertSlide ?? insertFactSlide;

  return async (context: FixLoopContext) => {
    const { pool, review } = context;
    // g5.v12: a slide the loop inserts joins the list, in its place (its re-review reads
    // its real neighbours).
    let slides = context.slides;
    const findings = context.findings.map((finding) => ({ ...finding }));
    const fixes: StoredFix[] = [...review.fixes];
    const handled = new Set(fixes.map((fix) => fix.sceneId));
    const grant: RegenerationGrant = {
      tenantId: review.tenantId,
      versionId: review.versionId,
      stageId: review.stageId,
      learnerKey: PACKAGE_REVIEWER_ACTOR,
    };
    const scenesById = new Map(context.scenes.map((scene) => [scene.id, scene]));
    const initialVersion = await readVersion(pool, review.versionId);
    const isLessonBudget = isLessonBudgetModel(initialVersion?.teachingModel);
    // g5.v15 MATH (owner, 3 Dec 2026, D5): the scene number is a reference, never a refusal.
    const isMathV5Depth = isMathV5Path(initialVersion?.teachingModel, review.subjectCode);
    /** W6 (g5.v13): scenes explicitly routed by the S8 repair ladder to narration vs full regen. */
    const s8NarrationTargets = new Set<string>();
    const s8FullTargets = new Set<string>();
    /** g5.v12: the slides this run inserted (their fix entry names it). */
    const insertedIds = new Set<string>();

    // 1. Teacher-only findings are marked first and never regenerated.
    for (const finding of findings) {
      if (finding.status !== 'open' || finding.teacherReason !== null) continue;
      const reason = teacherOnlyReason(finding, slides);
      if (reason) finding.teacherReason = reason;
    }

    // 1b. g5.v12 (fact coverage): an S8 with no slide names a paragraph the lesson has
    // no slide for. ONE slide is inserted for it, by paragraph; its findings then wait
    // only for the re-check of the new slide (2), never for a regeneration.
    const orphans = findings.filter(
      (finding) =>
        finding.status === 'open' &&
        finding.teacherReason === null &&
        finding.check === BOOK_FACT_CHECK &&
        !slides.some((slide) => slide.id === finding.targetId),
    );
    // The lease, right before a paid step. Under a lost lease nothing is inserted and
    // the findings wait, unattempted, for the run that resumes.
    if (orphans.length > 0 && (await context.heartbeat())) {
      /**
       * The paragraph the reviewer's finding quotes, read off the unit's text as the
       * review's book prints it: the group that prints its quote. `undefined` when the
       * quote names none (the book text the review read is clipped).
       */
      const paragraphOf = (finding: StoredFinding, unitId: string): number | undefined => {
        const quote = finding.bookEvidence.quote.trim();
        const unit = context.units.find((candidate) => String(candidate.id) === unitId);
        if (quote === '' || !unit) return undefined;
        const index = factGroupsOf(unit.text ?? '').findIndex((group) =>
          factNamedIn({ text: quote, aliases: [] }, group.text),
        );
        return index >= 0 ? index : undefined;
      };
      /** The unit's text prints this quote (review L6): only then is it called the book's. */
      const printedIn = (quote: string, unitId: string): boolean => {
        const unit = context.units.find((candidate) => String(candidate.id) === unitId);
        return unit !== undefined && factNamedIn({ text: quote, aliases: [] }, unit.text ?? '');
      };
      const groups = new Map<
        string,
        { unitId: string; groupIndex?: number; findings: StoredFinding[] }
      >();
      for (const finding of orphans) {
        const unitId = finding.factOf?.unitId ?? finding.bookEvidence.unitId ?? '';
        // The server's finding names its paragraph; the reviewer's quotes it.
        const groupIndex =
          finding.factOf?.groupIndex ?? (unitId ? paragraphOf(finding, unitId) : undefined);
        const key = `${unitId}\u0000${groupIndex ?? ''}`;
        const group = groups.get(key) ?? { unitId, groupIndex, findings: [] };
        group.findings.push(finding);
        groups.set(key, group);
      }
      // The first answer's slides: a slide not among them is this review's own insert.
      const baseline = new Set(review.reviewBaseline?.sequence ?? []);
      const inserted: AppScene[] = [];
      let insertedCount = 0;
      for (const { unitId, groupIndex, findings: group } of groups.values()) {
        const findingIds = group.map((finding) => finding.id);
        // W6 (g5.v13): check S8 repair ladder before inserting — only `insert_slide` may
        // reach the insert path below. Every non-insert step runs its own guarded path,
        // records a fix entry, and re-checks the changed scene.
        if (isLessonBudget) {
          const unitText = context.units.find((u) => String(u.id) === unitId)?.text;
          const allScenes = [...scenesById.values()];
          const partScenes = sameBookPartTeachingScenes(allScenes, unitId, context.factParts);
          const firstFact = group[0]?.factOf?.fact ?? group[0]?.bookEvidence.quote ?? '';
          const visualRequired = group.some(
            (f) =>
              namedBookImages(f.bookEvidence?.quote).length > 0 ||
              /VISUAL_REQUIRED/i.test(`${f.fixNote ?? ''} ${f.whatIsWrong ?? ''}`),
          );
          const quizCitedFact = group.some((f) =>
            /QUIZ_UNIT_NOT_TESTED|NARRATION_ONLY_QUIZ_FACT/i.test(
              `${f.fixNote ?? ''} ${f.whatIsWrong ?? ''}`,
            ),
          );
          const step = chooseS8RepairAction({
            unitId,
            factText: firstFact,
            unitText,
            samePartScenes: partScenes,
            totalSceneCount: scenesById.size,
            maxScenes: lessonBudgetLimits(review.subjectCode).maxScenes,
            ...(isMathV5Depth ? { scenesAreReference: true } : {}),
            visualRequired,
            quizCitedFact,
          });
          if (step.step === 'already_covered') {
            for (const finding of group) finding.status = 'fixed';
            fixes.push({
              sceneId: step.sceneId,
              findingIds,
              outcome: 'fixed',
              code: 'ALREADY_COVERED',
            });
            await context.recordProgress(findings, fixes);
            continue;
          }
          if (step.step === 'relink_source') {
            const relinkAttempt = await settle(
              regenerate(
                grant,
                step.targetSceneId,
                {
                  instruction: fixInstruction(group),
                  contentUnitChange: { op: 'add', unitId: step.unitId },
                  reason: `مراجعة الذكاء الاصطناعي ${review.id}: S8 relink unit ${step.unitId}`,
                  idempotencyKey: `${fixIdempotencyKey(review.id, step.targetSceneId)}:relink:${step.unitId}`,
                },
                {
                  pool,
                  actor: { actorRef: PACKAGE_REVIEWER_ACTOR, sessionRef: null },
                  ...(context.signal ? { signal: context.signal } : {}),
                  leaseSeconds: reviewerRegenerationLeaseSeconds(),
                  voice: async (candidate) => candidate,
                  originPath: 'auto_fix',
                  existingFindings: findings,
                  existingReviewId: review.id,
                },
              ),
            );
            const relinkOk = relinkAttempt.ok && relinkAttempt.value.status === 200;
            const liveAfter = relinkOk
              ? await readScene(pool, review.stageId, step.targetSceneId)
              : null;
            const changedScene = liveAfter?.scene ?? scenesById.get(step.targetSceneId);
            if (liveAfter?.scene) scenesById.set(step.targetSceneId, liveAfter.scene);
            // Re-run the S8 server check on the changed scene.
            const recheckFacts = unitText ? extractBookFacts(unitText) : [];
            const matchedFact =
              recheckFacts.find(
                (f) =>
                  f.text === firstFact ||
                  factNamedIn({ text: firstFact, aliases: [] }, f.text) ||
                  factNamedIn({ text: f.text, aliases: f.aliases }, firstFact),
              ) ?? null;
            const writtenAfter = changedScene ? factSlidesOfScenes([changedScene])[0] : undefined;
            const coveredAfter =
              relinkOk &&
              writtenAfter?.teaches === true &&
              (changedScene?.sourceContentUnitIds ?? []).some((id) => String(id) === step.unitId) &&
              ((matchedFact !== null && factIsTaught(matchedFact, [writtenAfter.text])) ||
                factNamedIn({ text: firstFact, aliases: [] }, writtenAfter.text));
            if (coveredAfter) {
              for (const finding of group) {
                finding.targetId = step.targetSceneId;
                finding.status = 'fixed';
              }
              fixes.push({
                sceneId: step.targetSceneId,
                findingIds,
                outcome: 'fixed',
                code: 'RELINKED_SOURCE',
              });
            } else {
              for (const finding of group) {
                finding.targetId = step.targetSceneId;
                finding.teacherReason = relinkOk ? 'STILL_WRONG' : 'REGENERATION_REFUSED';
              }
              fixes.push({
                sceneId: step.targetSceneId,
                findingIds,
                outcome: relinkOk ? 'still_wrong' : 'refused',
                code: relinkOk ? 'STILL_WRONG' : 'RELINK_FAILED',
              });
            }
            await context.recordProgress(findings, fixes);
            continue;
          }
          if (step.step === 'regenerate_narration' || step.step === 'regenerate_full') {
            const target = scenesById.get(step.targetSceneId);
            if (step.step === 'regenerate_narration') {
              s8NarrationTargets.add(step.targetSceneId);
            } else {
              s8FullTargets.add(step.targetSceneId);
            }
            for (const finding of group) {
              finding.targetId = step.targetSceneId;
              finding.targetTitle = target?.title ?? finding.targetTitle;
              finding.targetOrder = target?.order ?? finding.targetOrder;
            }
            await context.recordProgress(findings, fixes);
            continue;
          }
          if (step.step === 'record_for_admin') {
            for (const finding of group) finding.teacherReason = 'SLIDE_NOT_INSERTED';
            fixes.push({
              sceneId: '',
              findingIds,
              outcome: 'stopped',
              code: LESSON_OVER_BUDGET,
            });
            await context.recordProgress(findings, fixes);
            continue;
          }
        }
        if (insertedCount >= FACT_INSERTS_MAX_PER_RUN) {
          // Review M8: a press inserts the next few; nothing is paid for them now.
          for (const finding of group) finding.teacherReason = 'NOT_ATTEMPTED';
          fixes.push({ sceneId: '', findingIds, outcome: 'stopped', code: FACT_INSERTS_HELD });
          await context.recordProgress(findings, fixes);
          continue;
        }
        /** A slide an earlier run of this review inserted for this paragraph (its progress was lost): not in the first answer's slides, citing the unit, carrying one of the group's facts. */
        const earlier =
          review.reviewBaseline !== null
            ? [...scenesById.values()].find((scene) => {
                if (baseline.has(scene.id)) return false;
                if (!(scene.sourceContentUnitIds ?? []).some((id) => String(id) === unitId)) {
                  return false;
                }
                const written = factSlidesOfScenes([scene])[0]!;
                return group.some((finding) =>
                  factNamedIn(
                    { text: finding.factOf?.fact ?? finding.bookEvidence.quote, aliases: [] },
                    written.text,
                  ),
                );
              })
            : undefined;
        if (earlier) {
          // Already among the run's scenes: only its findings move to it (re-check N2).
          insertedCount += 1;
          for (const finding of group) {
            finding.targetId = earlier.id;
            finding.targetTitle = earlier.title ?? '';
            finding.targetOrder = earlier.order ?? null;
            finding.recheckOnly = true;
          }
          await context.recordProgress(findings, fixes);
          continue;
        }
        const attempted = await settle(
          unitId
            ? insertSlide({
                review,
                unitId,
                groupIndex,
                afterSceneId: factInsertAnchor(
                  unitId,
                  [...scenesById.values()],
                  context.factParts,
                  context.structuralSceneIds,
                ),
                idempotencyKey: factInsertIdempotencyKey(review.id, unitId, groupIndex),
                instruction: factInsertInstruction(
                  unitId,
                  groupIndex,
                  group,
                  new Set(
                    group
                      .map((finding) => finding.bookEvidence.quote.trim())
                      .filter((quote) => printedIn(quote, unitId)),
                  ),
                ),
                reason: `مراجعة الذكاء الاصطناعي ${review.id}: S8، شريحة لفقرة لا توجد لها شريحة`,
                actorRef: PACKAGE_REVIEWER_ACTOR,
              })
            : Promise.reject(
                new TeachingPackageError('INSERTION_UNIT_INVALID', 'the finding names no unit'),
              ),
        );
        if (!attempted.ok) {
          const code =
            attempted.error instanceof TeachingPackageError
              ? attempted.error.code
              : 'INSERTION_PERSISTENCE_FAILED';
          // No book text and no reviewer text in the log (the code says what happened).
          log.warn(
            `review ${review.id}: the slide for a paragraph of unit ${unitId || '?'} could not be inserted (${code})`,
          );
          // Review M2: a run that was evicted mid-insertion, an insertion still running on
          // this Stage, or a lost lease is not a refusal -- the next press tries again.
          const retriable = RETRIABLE_INSERT_CODES.has(code);
          for (const finding of group) {
            finding.teacherReason = retriable ? 'NOT_ATTEMPTED' : 'SLIDE_NOT_INSERTED';
          }
          // No slide was touched: the entry names none, so no slide counts as handled.
          fixes.push({ sceneId: '', findingIds, outcome: retriable ? 'stopped' : 'refused', code });
          await context.recordProgress(findings, fixes);
          continue;
        }
        insertedCount += 1;
        inserted.push(attempted.value);
        insertedIds.add(attempted.value.id);
        scenesById.set(attempted.value.id, attempted.value);
        for (const finding of group) {
          finding.targetId = attempted.value.id;
          finding.targetTitle = attempted.value.title ?? '';
          finding.targetOrder = attempted.value.order ?? null;
          // Judged as it was written, once; a press that finds it still wrong regenerates it.
          finding.recheckOnly = true;
        }
        log.info(
          `review ${review.id}: a slide was inserted for a paragraph of unit ${unitId} (${findingIds.length} S8 finding(s))`,
        );
        // Review M2: saved at once, so a run evicted before the new slide's re-check
        // resumes on a re-check of it -- never on a second insertion.
        await context.recordProgress(findings, fixes);
      }
      if (inserted.length > 0) {
        // One slide once, whatever list brought it (re-check N2).
        const unique = new Map([...context.scenes, ...inserted].map((scene) => [scene.id, scene]));
        slides = reviewSlidesOf([...unique.values()]);
      }
    }

    // 2. One regeneration per slide, in display order.
    const targets = slides.filter((slide) =>
      findings.some(
        (finding) =>
          finding.targetId === slide.id &&
          finding.status === 'open' &&
          finding.teacherReason === null,
      ),
    );
    // L-3: the slides as they are now — a slide regenerated earlier in this loop
    // is shown to a later re-review in its new form.
    const currentSlides = new Map(slides.map((candidate) => [candidate.id, candidate]));
    const mark = (sceneId: string, reason: TeacherReason) => {
      for (const finding of findings) {
        if (
          finding.targetId === sceneId &&
          finding.status === 'open' &&
          finding.teacherReason === null
        ) {
          finding.teacherReason = reason;
        }
      }
    };
    let stopped = false;

    for (const slide of targets) {
      const sceneFindings = findings.filter(
        (finding) =>
          finding.targetId === slide.id &&
          finding.status === 'open' &&
          finding.teacherReason === null,
      );
      // Nothing left open for it at its turn (handled under another listing of the same
      // slide): there is nothing to fix, and nothing is paid for.
      if (sceneFindings.length === 0) continue;
      // Dead end (b), 27 Nov 2026: every finding of this slide waits only for the re-check
      // its regenerated slide never got (`seedRefixFindings`): re-check the live slide, and
      // pay for no regeneration and no narration audio. The marker is used once.
      let recheckOnly =
        sceneFindings.length > 0 && sceneFindings.every((finding) => finding.recheckOnly === true);
      // D2-rereview minor 3: whether this slide was already regenerated by an earlier press
      // (its findings wait only for that regeneration's re-check).
      const regeneratedBefore = recheckOnly;
      for (const finding of sceneFindings) {
        delete finding.recheckOnly;
        delete finding.heldFor;
      }
      /** What a finding left `REREVIEW_UNAVAILABLE` here waits for (`StoredFinding.heldFor`). */
      /**
       * g5.v12 (fact coverage): the re-review's own findings, less an S8 that names a fact
       * the server already states, on this slide or any other (the server's own re-check
       * decides those; a re-check of three slides sees no fact block, review M6).
       */
      const ownRechecks = (list: readonly ReviewerFinding[]): ReviewerFinding[] =>
        list.filter((finding) => !duplicateStatedFact(finding, findings));
      const holdFor = (kind: NonNullable<StoredFinding['heldFor']>) => {
        for (const finding of sceneFindings) {
          if (finding.teacherReason === 'REREVIEW_UNAVAILABLE') finding.heldFor = kind;
        }
      };
      /**
       * Review 27 Nov 2026: a run that stops before this slide's re-check (an earlier
       * stop, a resume, a changed version, a lost lease) leaves a re-check-only slide
       * waiting for its re-check, never for a regeneration it already had.
       */
      const markStopped = (reason: TeacherReason) => {
        if (!recheckOnly) return mark(slide.id, reason);
        mark(slide.id, 'REREVIEW_UNAVAILABLE');
        holdFor('recheck');
      };
      /**
       * Review 27 Nov 2026 (HIGH): the findings this fix judged record the slide as it last
       * saw it (`sceneDigest`), never as the Stage is when the run ends -- so a person's
       * edit made meanwhile stays visible to the next press, which leaves it alone. A slide
       * the fix wrote stamps every finding on it (the slide is now the fix's); a re-check
       * only (the live slide may be a person's edit) stamps only the findings it judged and
       * the ones it added, so a finding it never judged keeps the edit visible.
       */
      const seenAs = (scene: AppScene, added: readonly StoredFinding[] = []) => {
        const digest = sceneEditDigest(scene);
        const judged = recheckOnly ? new Set([...sceneFindings, ...added]) : null;
        for (const finding of findings) {
          if (finding.targetId !== slide.id || (judged && !judged.has(finding))) continue;
          finding.sceneDigest = digest;
        }
      };
      if (stopped) {
        markStopped('VERSION_CHANGED');
        continue;
      }
      if (handled.has(slide.id)) {
        // A resume: this slide was already handled by an earlier run.
        markStopped('STILL_WRONG');
        continue;
      }
      // The second guard (plan §4.6): still the draft on the reviewed Stage, and
      // the slide is what the reviewer read. Checked before every paid step.
      const version = await readVersion(pool, review.versionId);
      const live = await readScene(pool, review.stageId, slide.id);
      if (
        !version ||
        version.status !== 'draft' ||
        version.currentStageId !== review.stageId ||
        !live ||
        sceneChanged(live.scene, scenesById.get(slide.id))
      ) {
        stopped = true;
        markStopped('VERSION_CHANGED');
        fixes.push({
          sceneId: slide.id,
          findingIds: sceneFindings.map((f) => f.id),
          outcome: 'stopped',
          code: 'VERSION_CHANGED',
        });
        await context.recordProgress(findings, fixes);
        continue;
      }
      // Review of 97cc78c3..4f6f8ddb (M-2): the slide is not what its findings record the
      // review saw -- a person edited it before this run read it (a resume, or between a
      // press and the sweep). It is re-checked as it is, never regenerated over the edit.
      if (
        !recheckOnly &&
        sceneFindings.some(
          (finding) =>
            finding.sceneDigest !== undefined &&
            finding.sceneDigest !== sceneEditDigest(live.scene),
        )
      ) {
        recheckOnly = true;
      }
      // RV-4: a re-check also wants the figures this slide's findings were read from (page
      // images, 27 Nov 2026: and the whole pages they were read from).
      const alsoFigures = [
        ...new Set(
          sceneFindings.flatMap((finding) => namedBookImages(finding.bookEvidence?.quote)),
        ),
      ];
      // RV-1/RV-4 (g5.v12, review 27 Nov 2026): when this run can no longer show the
      // re-check the slide's readable figures (its budget is spent, or a resumed run),
      // a finding that needs them could not close: nothing is paid for the slide, and
      // its findings wait, never attempted, for the next fresh run (Regenerate flagged).
      const needsFigures = sceneFindings.some(
        (finding) =>
          !isServerCheck(finding) &&
          (finding.severity === 'high' || namedBookImages(finding.bookEvidence?.quote).length > 0),
      );
      if (
        context.figureRoom &&
        needsFigures &&
        !context.figureRoom({
          slides: [currentSlides.get(slide.id) ?? slide],
          focusIds: new Set([slide.id]),
          alsoFigures,
          // Review LOW: a page's crops may stand in for it only when they settle every
          // finding of the slide (none HIGH, none read from a whole page).
          cropsSuffice: !sceneFindings.some(
            (finding) =>
              finding.severity === 'high' || namedPages(finding.bookEvidence?.quote).length > 0,
          ),
        })
      ) {
        // A re-check-only slide keeps waiting for its re-check (the next press re-checks it).
        markStopped('NOT_ATTEMPTED');
        fixes.push({
          sceneId: slide.id,
          findingIds: sceneFindings.map((f) => f.id),
          outcome: 'stopped',
          code: recheckOnly ? 'REREVIEW_UNAVAILABLE' : REREVIEW_FIGURES_HELD,
        });
        await context.recordProgress(findings, fixes);
        continue;
      }
      // HIGH-1: the lease, renewed AFTER those reads and right before the paid
      // regeneration — a stall in the reads never pays under a lost lease.
      if (!(await context.heartbeat())) {
        stopped = true;
        markStopped('VERSION_CHANGED');
        continue;
      }

      // A re-check-only slide is judged as it is live now.
      let regenerated: AppScene = live.scene;
      let regenerationId: string | null = null;
      // RV-5: the model that served this slide's last answered re-review (an earlier,
      // answered one of this slide's fix when the last could not run).
      let served: Pick<StoredFix, 'reviewModel' | 'reviewProvider'> = {
        reviewModel: null,
        reviewProvider: null,
      };
      // RV-1/RV-4 (g5.v12): the book figures the deciding re-check could and could not see.
      let figureEvidence: ReviewFigureEvidence | null = null;
      const noteServed = (answered: ReviewCallAnswer) => {
        served = {
          reviewModel: answered.call.modelString ?? null,
          reviewProvider: answered.call.provider ?? null,
        };
        figureEvidence = answered.figureEvidence ?? null;
      };
      // W2 resume (review MED-3): this slide's fix is a replay whose live slide is no
      // longer its result — an evicted run already restored it (or retried it).
      let replayedAway = false;
      const reviewEvidence = reviewEvidenceOf(sceneFindings);
      const s8NarrationOnly =
        isLessonBudget &&
        !s8FullTargets.has(slide.id) &&
        (s8NarrationTargets.has(slide.id) ||
          (sceneFindings.length > 0 &&
            sceneFindings.every((f) => f.check === BOOK_FACT_CHECK) &&
            !needsFigures));
      // D2-rereview minor 5: this regeneration is for the teaching intent's own finding --
      // an AP1/AP4 (`INTENT_LOSS_CHECKS`), or the G1 of a slide carrying an intent mark.
      const intentFix = sceneFindings.some(
        (finding) =>
          finding.check === 'AP1' ||
          finding.check === 'AP4' ||
          (finding.check === 'G1' && hasIntentDropMark(live.scene)),
      );
      const regenerateWith = (idempotencyKey: string, avoid: readonly ReviewerFinding[] = []) =>
        regenerate(
          grant,
          slide.id,
          {
            ...(s8NarrationOnly ? { mode: 'narration' as const } : {}),
            instruction: fixInstruction(sceneFindings, avoid),
            ...(reviewEvidence.length > 0 ? { reviewEvidence } : {}),
            reason: `مراجعة الذكاء الاصطناعي ${review.id}: ${[...new Set(sceneFindings.map((f) => f.check))].join(', ')}`,
            idempotencyKey,
          },
          {
            pool,
            actor: { actorRef: PACKAGE_REVIEWER_ACTOR, sessionRef: null },
            // LOW-1: an evicted run's regeneration stops with its signal.
            ...(context.signal ? { signal: context.signal } : {}),
            // LOW-1 (last round): never a lease as long as the review lease.
            leaseSeconds: reviewerRegenerationLeaseSeconds(),
            // Owner, 25 Nov 2026: an editor regeneration is voiced before it is saved; this
            // loop voices a fix only after its re-review keeps it (no TTS paid for a fix
            // that is undone), so the regeneration itself stays silent here.
            voice: async (candidate) => candidate,
            // SCI-02: tag automatic-correction narration reports so they match existing
            // findings first and never auto-trigger another independent correction cycle.
            originPath: 'auto_fix',
            ...(intentFix ? { intentFix: true } : {}),
            existingFindings: findings,
            existingReviewId: review.id,
          },
        );
      if (!recheckOnly) {
        let attempt = await settle(regenerateWith(fixIdempotencyKey(review.id, slide.id)));
        if (!attempt.ok && isUncommittedReplay(attempt.error)) {
          // MEDIUM-1 (D-13, zero manual corrections): an evicted run's
          // regeneration of this slide ended without a commit, so its key
          // replays a failure. Regenerate ONCE more under the derived key; a
          // failure of that one goes to the teacher.
          log.warn(
            `review ${review.id}: ${slide.id} was left uncommitted by an evicted run; one retry`,
          );
          // LOW: the lease again, right before the paid retry (as before the first).
          if (!(await context.heartbeat())) {
            stopped = true;
            mark(slide.id, 'VERSION_CHANGED');
            continue;
          }
          attempt = await settle(regenerateWith(fixRetryIdempotencyKey(review.id, slide.id)));
        }
        try {
          if (!attempt.ok) throw attempt.error;
          const response = attempt.value;
          if (response.status !== 200) {
            throw new TeachingPackageError(
              'SCENE_REGENERATION_IN_PROGRESS',
              'another regeneration of this slide is in progress',
            );
          }
          regenerationId = response.body.regenerationId;
          regenerated = response.body.current?.scene ?? response.body.scene;
          replayedAway =
            response.body.replayed === true &&
            response.body.current != null &&
            response.body.current.rev !== response.body.resultSceneRev;
          // D2-rereview minor 3: only a regeneration that landed starts the slide's re-check
          // count afresh.
          for (const finding of sceneFindings) delete finding.recheckFailed;
        } catch (error) {
          const code = error instanceof TeachingPackageError ? error.code : 'REGENERATION_FAILED';
          log.warn(
            `review ${review.id}: regeneration of ${slide.id} refused (${code})`,
            JSON.stringify(describeErrorSafely(error)),
          );
          if (code === 'STAGE_LOCKED' || code === 'NOT_FOUND' || code === 'STAGE_NOT_LIVE') {
            stopped = true;
            mark(slide.id, 'VERSION_CHANGED');
            fixes.push({
              sceneId: slide.id,
              findingIds: sceneFindings.map((f) => f.id),
              outcome: 'stopped',
              code,
            });
          } else {
            mark(slide.id, 'REGENERATION_REFUSED');
            fixes.push({
              sceneId: slide.id,
              findingIds: sceneFindings.map((f) => f.id),
              outcome: 'refused',
              code,
            });
          }
          await context.recordProgress(findings, fixes);
          continue;
        }
      }

      // g5.v10 quality plan W2: re-review BEFORE the narration audio, so a fix that
      // made the slide worse is undone before any TTS is paid for it. Worse → the
      // pre-image is restored and the fix runs once more with «لا تفعل»; worse again
      // → restored for good. Item 208 kept f1 (times misread) and f15 (average change).
      let rereview: ReviewerFinding[] | null = null;
      let reviewed = false;
      if (context.learnerFirst && !recheckOnly) {
        const targetedIds = new Set(sceneFindings.map((finding) => finding.id));
        const openOutside = new Set(
          findings
            .filter(
              (finding) =>
                finding.targetId === slide.id &&
                finding.status === 'open' &&
                !targetedIds.has(finding.id),
            )
            .map((finding) => finding.check),
        );
        const rereviewOf = async (scene: AppScene): Promise<ReviewerFinding[] | null> => {
          const candidate = sceneToReviewSlide(scene);
          const around = slides.map((other) =>
            other.id === slide.id ? candidate : (currentSlides.get(other.id) ?? other),
          );
          try {
            if (!(await context.heartbeat())) throw new Error('lease lost');
            const answered = await context.callReviewer({
              review,
              units: context.units,
              slides: neighbourhood(around, candidate),
              focusIds: new Set([slide.id]),
              ...(alsoFigures.length > 0 ? { alsoFigures } : {}),
            });
            noteServed(answered);
            return ownRechecks(
              answered.answer.findings.filter((finding) => finding.targetId === slide.id),
            );
          } catch (error) {
            log.warn(
              `review ${review.id}: re-review of ${slide.id} failed`,
              JSON.stringify(describeErrorSafely(error)),
            );
            return null;
          }
        };
        /** Puts the pre-image back; null when the store refused (the slide stays as it is). */
        const restoreOf = async (id: string): Promise<AppScene | null> => {
          try {
            return (await restore(pool, grant, id)).scene;
          } catch (error) {
            log.warn(
              `review ${review.id}: restoring ${slide.id} failed`,
              JSON.stringify(describeErrorSafely(error)),
            );
            return null;
          }
        };
        const rollBack = async (restored: AppScene, id: string | null) => {
          scenesById.set(slide.id, restored);
          currentSlides.set(slide.id, sceneToReviewSlide(restored));
          for (const finding of sceneFindings) finding.teacherReason = 'STILL_WRONG';
          seenAs(restored);
          fixes.push({
            sceneId: slide.id,
            findingIds: sceneFindings.map((f) => f.id),
            outcome: 'still_wrong',
            code: 'FIX_ROLLED_BACK',
            regenerationId: id,
            ...served,
          });
          log.info(`review ${review.id}: ${slide.id} rolled back (the fix made it worse)`);
          await context.recordProgress(findings, fixes);
        };

        // A replay an earlier run already restored is never re-reviewed as the fix:
        // it goes straight to the one retry (whose `-w` replay returns and checks any
        // retry that run left unchecked).
        const first = replayedAway ? null : await rereviewOf(regenerated);
        // Review M6: an S8 is about the whole lesson, not about this fix -- it never
        // rolls a fix back (it is added as a finding of its own).
        const firstWorse = first
          ? worseningFindings(
              first.filter((finding) => finding.check !== BOOK_FACT_CHECK),
              sceneFindings,
              openOutside,
            )
          : [];
        if (first && firstWorse.length === 0) {
          rereview = first;
          reviewed = true;
        } else if ((first && regenerationId) || replayedAway) {
          const original = replayedAway ? regenerated : await restoreOf(regenerationId!);
          if (!original) {
            // The store refused the restore: the old flow (the new errors are recorded).
            rereview = first;
            reviewed = true;
          } else if (!(await context.heartbeat())) {
            stopped = true;
            scenesById.set(slide.id, original);
            mark(slide.id, 'VERSION_CHANGED');
            continue;
          } else {
            const retry = await settle(
              regenerateWith(fixWorseRetryIdempotencyKey(review.id, slide.id), firstWorse),
            );
            const retried =
              retry.ok && retry.value.status === 200
                ? {
                    scene: retry.value.body.current?.scene ?? retry.value.body.scene,
                    id: retry.value.body.regenerationId,
                  }
                : null;
            const second = retried ? await rereviewOf(retried.scene) : null;
            const secondWorse = second
              ? worseningFindings(
                  second.filter((finding) => finding.check !== BOOK_FACT_CHECK),
                  sceneFindings,
                  openOutside,
                )
              : [];
            if (retried && second && secondWorse.length === 0) {
              regenerated = retried.scene;
              regenerationId = retried.id;
              rereview = second;
              reviewed = true;
            } else {
              // The retry failed, went unchecked or was worse again: the slide the
              // review read stays live (its audio with it), and the finding stays open.
              const restored = retried ? await restoreOf(retried.id) : original;
              if (restored) {
                await rollBack(restored, retried?.id ?? regenerationId);
                continue;
              }
              // The retried slide could not be undone: keep it, with what was found.
              regenerated = retried!.scene;
              regenerationId = retried!.id;
              rereview = second;
              reviewed = second !== null;
            }
          }
        }
      }

      // LOW-4: the regeneration may have taken long; a run that lost its lease
      // never pays for the narration audio (TTS) — the run that took over does.
      let audioCode: string | null = null;
      let leaseKept: boolean;
      try {
        leaseKept = await context.heartbeat();
      } catch (error) {
        // L-3: the slide is already regenerated (paid); a lease check that
        // fails is an audio failure, never a review that ends without the
        // fix row of a live regenerated slide.
        log.warn(
          `review ${review.id}: lease check after regenerating ${slide.id} failed; no audio`,
          JSON.stringify(describeErrorSafely(error)),
        );
        // Review 27 Nov 2026: a re-check-only slide made no new slide and wants no audio.
        if (!recheckOnly) audioCode = 'NARRATION_AUDIO_FAILED';
        leaseKept = true;
      }
      if (!leaseKept) {
        stopped = true;
        markStopped('VERSION_CHANGED');
        continue;
      }

      // The new slide's narration audio (a regeneration never runs TTS). A re-check-only
      // slide keeps the audio it has.
      let editedDuringAudio = false;
      if (audioCode === null && !recheckOnly) {
        try {
          const audio = await regenerateAudio(grant, slide.id, {
            pool,
            actorRef: PACKAGE_REVIEWER_ACTOR,
            // LOW-1: an evicted run's TTS stops with its signal and writes no audio.
            ...(context.signal ? { signal: context.signal } : {}),
          });
          // Review of 97cc78c3..4f6f8ddb (LOW): the voiced slide is the store's re-read; only
          // its audio may differ from the slide the fix made. Anything else is a person's
          // edit made meanwhile: never judged or recorded as the fix (below).
          if (sameMaterialWithoutAudio(audio.scene, regenerated)) {
            regenerated = audio.scene;
          } else {
            editedDuringAudio = true;
          }
          if (audio.missing > 0) audioCode = 'NARRATION_AUDIO_PARTIAL';
        } catch (error) {
          audioCode = error instanceof TeachingPackageError ? error.code : 'NARRATION_AUDIO_FAILED';
          log.warn(
            `review ${review.id}: narration audio for ${slide.id} not regenerated (${audioCode})`,
          );
        }
      }
      if (editedDuringAudio) {
        // The slide is a person's now: it waits for them (the next press re-checks it as
        // they made it), and nothing this fix saw is stamped on its findings.
        markStopped('VERSION_CHANGED');
        fixes.push({
          sceneId: slide.id,
          findingIds: sceneFindings.map((f) => f.id),
          outcome: 'stopped',
          code: 'VERSION_CHANGED',
          regenerationId,
        });
        await context.recordProgress(findings, fixes);
        continue;
      }
      scenesById.set(slide.id, regenerated);

      // Re-review this slide only, with its neighbours (as they are now) as context.
      const changed = sceneToReviewSlide(regenerated);
      currentSlides.set(slide.id, changed);
      const nowSlides = slides.map((candidate) => currentSlides.get(candidate.id) ?? candidate);
      // W2: a v10 slide was already re-reviewed before its audio (the text is the same).
      if (!reviewed) {
        try {
          if (!(await context.heartbeat())) throw new Error('lease lost');
          const answered = await context.callReviewer({
            review,
            units: context.units,
            slides: neighbourhood(nowSlides, changed),
            focusIds: new Set([slide.id]),
            ...(alsoFigures.length > 0 ? { alsoFigures } : {}),
          });
          noteServed(answered);
          rereview = ownRechecks(
            answered.answer.findings.filter((finding) => finding.targetId === slide.id),
          );
        } catch (error) {
          log.warn(
            `review ${review.id}: re-review of ${slide.id} failed`,
            JSON.stringify(describeErrorSafely(error)),
          );
        }
      }

      if (rereview === null) {
        // L-2: the new slide was never checked again — not "still wrong" (the
        // finding's reason says so). LOW-2: an audio failure keeps its code here.
        mark(slide.id, 'REREVIEW_UNAVAILABLE');
        // The next press re-checks it, or regenerates it when its audio failed too.
        holdFor(audioCode !== null ? 'audio' : 'recheck');
        // GTP V1.1 D2 review M2 / D2-rereview minor 3: a press whose re-check failed after the
        // slide's regeneration (this press's, or an earlier press's), an audio hold included.
        if (regeneratedBefore || regenerationId !== null) {
          for (const finding of sceneFindings) {
            if (finding.teacherReason === 'REREVIEW_UNAVAILABLE') finding.recheckFailed = true;
          }
        }
        seenAs(regenerated);
        fixes.push({
          sceneId: slide.id,
          findingIds: sceneFindings.map((f) => f.id),
          outcome: 'still_wrong',
          code: audioCode ?? 'REREVIEW_UNAVAILABLE',
          regenerationId,
          ...served,
        });
        await context.recordProgress(findings, fixes);
        continue;
      }

      // L-2: an original finding stays wrong only when the re-review reports its
      // check again; a re-review with only different findings closes it.
      const reportedChecks = new Set(rereview.map((finding) => finding.check));
      // g5.v10 (learner-first plan W4): a fix that leaves the narration disagreeing
      // with the new canvas (a new S6, package-review-v2 only) did not fix the slide —
      // item 208's «اليمين»/«اليسار» fix was closed as fixed. Never reached on v1.
      const fixBrokeNarration = reportedChecks.has('S6');
      // 21 Nov 2026: a G1 (kept generation issue) is decided from the live scene, not
      // the re-review — the reviewer's rubric never reports it. Still broken after the
      // one regeneration ⇒ stays open for a person; clean ⇒ fixed.
      // D2-rereview minor 2: a note-only issue (`isAdvisorySceneIssue`) is no kept generation
      // issue, so it never holds a G1 open for another paid press.
      const liveIssueCodes = (regenerated.generationIssues ?? [])
        .filter(
          (issue) =>
            issue.code !== 'GUIDE_ANSWER_LEAK' &&
            !isAdvisorySceneIssue(issue) &&
            !(context.native && isBoardReviewIssue(regenerated, issue.code)),
        )
        .map((issue) => issue.code);
      // D2: a G2 (label script) is decided from the live scene too — the regenerated
      // canvas either kept the book's Latin labels or rewrote them again.
      const liveSlide = sceneToReviewSlide(regenerated);
      const unitTextOf = new Map(context.units.map((unit) => [String(unit.id), unit.text ?? '']));
      // g5.v12 (fact coverage): a fact the server stated is decided from the live slides,
      // as G1 and G2 are -- the regenerated slide prints the book's fact, or it does not.
      const liveFactGaps = context.factGapsOf ? context.factGapsOf([...scenesById.values()]) : null;
      // g5.v12 (fact coverage F-W4): the same for a quiz and the unit none of whose facts
      // it asked -- read off the live quiz's questions.
      const liveUntested = context.quizUntestedOf
        ? context.quizUntestedOf([...scenesById.values()])
        : null;
      const quizStillUntested = (finding: StoredFinding): boolean =>
        finding.quizOf !== undefined &&
        liveUntested !== null &&
        liveUntested.some(
          (quiz) => quiz.sceneId === slide.id && quiz.unitIds.includes(finding.quizOf!.unitId),
        );
      const decidedByRecheck = (finding: StoredFinding): boolean =>
        finding.factOf !== undefined || finding.quizOf !== undefined;
      const factStillMissing = (finding: StoredFinding): boolean =>
        finding.factOf !== undefined &&
        liveFactGaps !== null &&
        liveFactGaps.some(
          (gap) =>
            gap.unitId === finding.factOf?.unitId &&
            gap.groupIndex === finding.factOf?.groupIndex &&
            gap.fact.text === finding.factOf?.fact,
        );
      const liveLabelWrong = sceneFindings.some(
        (finding) =>
          finding.check === 'G2' &&
          labelScriptChanged(
            liveSlide.visibleText,
            (liveSlide.citedUnitIds ?? []).map((id) => unitTextOf.get(String(id)) ?? '').join('\n'),
          ),
      );
      // RV-4 (27 Nov 2026): a HIGH finding the reviewer raised is closed only by a
      // re-check that shows its slide clean of HIGH errors. Under L-2 alone, a
      // re-review that names the same error under another check code (S1 → S3,
      // say) closed the original; a HIGH one now stays open (`STILL_WRONG`) while
      // the re-check of its slide reports any HIGH error. G1/G2 keep their own
      // deterministic re-check from the live scene (above). Medium and low
      // findings keep L-2. No new status, no extra regeneration.
      // Review 27 Nov 2026: an error already open on this slide outside this fix (a
      // teacher-only check, say) is not this fix's failure: it never holds a fixed
      // finding open (else every Regenerate press would pay again for nothing).
      const openOutside = new Set(
        findings
          .filter(
            (finding) =>
              finding.targetId === slide.id &&
              finding.status === 'open' &&
              !sceneFindings.includes(finding),
          )
          .map((finding) => finding.check),
      );
      const rereviewHasHigh = rereview.some(
        (finding) => finding.severity === 'high' && !openOutside.has(finding.check),
      );
      const reviewerCheck = (finding: StoredFinding) => !isServerCheck(finding);
      const reviewerHigh = (finding: StoredFinding) =>
        finding.severity === 'high' && reviewerCheck(finding);
      const highStillOpen = (finding: StoredFinding) => reviewerHigh(finding) && rereviewHasHigh;
      // RV-1/RV-4 (g5.v12): a re-check that did not see the evidence is no proof; the
      // finding stays open as a re-check that could not run (`REREVIEW_UNAVAILABLE`):
      // - any finding read from a book figure (its quote names `src_N`) the re-check did
      //   not see;
      // - a HIGH finding whose re-check held back a readable figure it wanted (curable).
      // CURABLE holds (this run's budget ran out, a resumed run) are retried by the next
      // Regenerate press, which is a fresh first run; NOT CURABLE ones (unread, refused,
      // more than one call can carry) wait for a person, so no press pays for them again.
      // A figure no call may ever send holds nothing. Never on another package: only a
      // g5.v12 call reports `figureEvidence`.
      const evidence = figureEvidence as ReviewFigureEvidence | null;
      const curable = new Set(evidence?.held ?? []);
      const final = new Set(evidence?.unreadable ?? []);
      const holdOf = (finding: StoredFinding): 'final' | 'curable' | null => {
        if (evidence === null || !reviewerCheck(finding)) return null;
        // Page images: a page in the evidence lists the crops it covers too.
        const named = namedBookImages(finding.bookEvidence?.quote);
        const high = finding.severity === 'high';
        // An unread figure the finding does not name was not seen by the first review
        // either (the same file, the same limits): a text-read finding may close.
        if (named.some((name) => final.has(name))) return 'final';
        if (named.some((name) => curable.has(name)) || (high && curable.size > 0)) {
          return 'curable';
        }
        return null;
      };
      const retryForFigures: string[] = [];
      let heldOpen = false;
      let stillWrong = false;
      // GTP V1.1 D2-review B2 (m3): a regeneration that CREATED an intent mark (the slide no
      // longer voices its tagged question or thread, and was not marked before this fix)
      // fixed nothing: its findings stay open after their one regeneration (the gate's
      // warning path), never `fixed`. A slide marked before keeps its G1 open (the live
      // issue codes above); its other findings are decided as usual.
      const intentDropped = hasIntentDropMark(regenerated) && !hasIntentDropMark(live.scene);
      for (const finding of sceneFindings) {
        if (finding.check === 'G1' && liveIssueCodes.length > 0) {
          finding.teacherReason = 'STILL_WRONG';
          stillWrong = true;
        } else if (intentDropped) {
          finding.teacherReason = 'STILL_WRONG';
          stillWrong = true;
        } else if (finding.check === 'G2' && liveLabelWrong) {
          finding.teacherReason = 'STILL_WRONG';
          stillWrong = true;
        } else if (factStillMissing(finding) || quizStillUntested(finding)) {
          finding.teacherReason = 'STILL_WRONG';
          stillWrong = true;
        } else if (
          (finding.factOf !== undefined || finding.quizOf !== undefined) &&
          liveFactGaps === null &&
          liveUntested === null
        ) {
          // Review L7: with no word-for-word re-check (the facts could not be read on a
          // resumed run), the server's own finding waits for one -- the reviewer's
          // silence alone never closes it.
          finding.teacherReason = 'REREVIEW_UNAVAILABLE';
          finding.heldFor = 'recheck';
          heldOpen = true;
        } else if (
          // g5.v12 (fact coverage): a fact the server stated is decided by the
          // word-for-word re-check alone (above). A re-check's own S8 about another fact is
          // a finding of its own, never a reason to keep this one open.
          !decidedByRecheck(finding) &&
          (reportedChecks.has(finding.check) || fixBrokeNarration || highStillOpen(finding))
        ) {
          finding.teacherReason = 'STILL_WRONG';
          stillWrong = true;
        } else if (holdOf(finding)) {
          const curableHold = holdOf(finding) === 'curable';
          if (curableHold) retryForFigures.push(finding.id);
          finding.teacherReason = 'REREVIEW_UNAVAILABLE';
          // Review of c3f02fdc: kept on the finding (a flagged-slide run wipes `fixes`).
          // A curable hold whose audio also failed is regenerated next, never re-checked.
          finding.heldFor = curableHold ? (audioCode !== null ? 'audio' : 'recheck') : 'person';
          heldOpen = true;
        } else if (audioCode !== null) {
          // D-5: the content is fixed, but the slide has no (or partial) audio.
          finding.teacherReason = 'NARRATION_AUDIO_FAILED';
        } else {
          finding.status = 'fixed';
          finding.teacherReason = null;
        }
      }
      const originalChecks = new Set(sceneFindings.map((finding) => finding.check));
      // LOW-5: an error already open on this slide outside this regeneration
      // (a teacher-only S5, say) is not added a second time.
      const targetedIds = new Set(sceneFindings.map((finding) => finding.id));
      const alreadyOpen = new Set(
        findings
          .filter(
            (finding) =>
              finding.targetId === slide.id &&
              finding.status === 'open' &&
              !targetedIds.has(finding.id),
          )
          .map((finding) => finding.check),
      );
      // 15 Nov 2026: an id never repeats in one review. A flagged-slide
      // regeneration runs this loop again on findings an earlier run added
      // (`r-<order>-<n>`), so the plain id could already be taken.
      const usedIds = new Set(findings.map((finding) => finding.id));
      const freshId = (base: string) => {
        let id = base;
        for (let n = 2; usedIds.has(id); n += 1) id = `${base}-${n}`;
        usedIds.add(id);
        return id;
      };
      const addedFindings = rereview
        .filter((finding) => !alreadyOpen.has(finding.check))
        .map((finding, index) => {
          const added: StoredFinding = {
            id: freshId(`r-${slide.order}-${index + 1}`),
            targetId: slide.id,
            targetTitle: changed.title,
            targetOrder: changed.order,
            check: finding.check,
            severity: finding.severity,
            bookEvidence: finding.bookEvidence,
            whatIsWrong: finding.whatIsWrong,
            fixNote: finding.fixNote,
            status: 'open',
            teacherReason: null,
          };
          // A new error the one regeneration did not target was never attempted.
          added.teacherReason = originalChecks.has(finding.check)
            ? 'STILL_WRONG'
            : (teacherOnlyReason(added, nowSlides) ?? 'NOT_ATTEMPTED');
          return added;
        });
      findings.push(...addedFindings);
      seenAs(regenerated, addedFindings);
      fixes.push({
        sceneId: slide.id,
        findingIds: sceneFindings.map((f) => f.id),
        outcome: stillWrong || heldOpen ? 'still_wrong' : 'fixed',
        // A slide this run inserted and kept says so; one still wrong names why. A hold that
        // waits for no figure and no audio is a plain re-check (re-check N8).
        code: heldOpen
          ? retryForFigures.length > 0 ||
            sceneFindings.some(
              (finding) => finding.heldFor === 'audio' || finding.heldFor === 'person',
            )
            ? REREVIEW_FIGURES_HELD
            : 'REREVIEW_UNAVAILABLE'
          : (audioCode ?? (!stillWrong && insertedIds.has(slide.id) ? FACT_SLIDE_INSERTED : null)),
        regenerationId,
        ...served,
        // Only the curable holds: `seedRefixFindings` retries exactly these.
        ...(retryForFigures.length > 0 ? { retryForFigures } : {}),
      });
      await context.recordProgress(findings, fixes);
    }
    // A-34: the slides as this loop last saw them, for the reviewed Stage revision.
    return { findings, fixes, seenScenes: [...scenesById.values()] };
  };
}
