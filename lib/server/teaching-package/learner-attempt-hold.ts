/**
 * GTP DG1-WP3 T6 (D5): the learner read's withholding step, before the quiz-key strip, the
 * compliance overlay and media signing of `withLearnerDelivery` (persistence route), the
 * gated per-scene read, and both Help paths. Design note §2.2–§2.3.
 *
 * Review fixes (5 Dec 2026):
 * - **M1: one held set everywhere.** `stageHeldSet` is the only computation: the union of the
 *   structural and the book-map detection (`resolveHeldSet`). On an enforcing read (a
 *   capable client, or a Stage with new content) a failed context read **fails closed**
 *   (`AttemptHoldUnavailable` → 503, retryable), never a structural fallback that could
 *   deliver a context-only check whole.
 * - **Governing invariant (review N1–N4, R-291):** a client without `attempt_release_v1` on a
 *   Stage with no new content gets exactly today's behaviour on every path, including when
 *   the context read, the Stage load or the database fails. Its context read is best effort,
 *   not awaited, and only logs.
 * - **M3:** only activities with an approved release event are held; the others keep
 *   today's delivery for every client, logged per delivery (`attempt_release.no_release_event`).
 * - **Condition 2:** a Stage with new content (boundary markers, the DG4/DG5 actions, the
 *   DG5 typed question types) is withheld from a client without the capability too.
 * - A client with `attempt_release_v1` gets every held, unreleased activity withheld. The
 *   release state comes only from the backend (`POST /activity-releases`, `studentRef`
 *   mandatory); any failure, or a grant without the student block, reads as held.
 * - A client without it keeps today's delivery for existing packages (DEC-04 i), logged
 *   per delivery (`attempt_release.legacy_delivery`: version, held count; no student data).
 */
import { createLogger } from '@/lib/logger';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { carriesDevelopmentVisualActions } from '@/lib/delivery/visual-action-compatibility';
import { isTypedQuestionType } from '@/lib/delivery/interactive-compatibility';
import type { Queryable } from '@openmaic/storage/document/pg';
import {
  detectAttemptBoundaries,
  expectedAnswersFromTeacherGuide,
  type BoundaryBookUnit,
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import {
  carriesGeneratedBoundaries,
  heldSceneMediaPaths,
  PROOF_LINKED_CLASSES,
  proofActivityIdOf,
  releasedActivityIds,
  resolveHeldSet,
  withholdStageScenes,
  type HeldActivity,
} from '@/lib/server/teaching-package/attempt-release';
import {
  promptCalculationValue,
  statesGuideWrittenAnswer,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { allowsDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import { heldAnswerReplyGuard, type HeldAnswer } from '@/lib/server/tutor/held-answer-guard';
import type { LearnerAccessScope } from '@/lib/server/tutor/learner-access';
import type { KafuoTeacherGuideAnswer } from '@/lib/types/teaching-package';
import type {
  ActivityReleaseEntry,
  ActivityReleasesRequest,
} from '@/lib/server/tutor/kafuo-integration-client';

const log = createLogger('AttemptRelease');

type SceneLike = BoundarySceneInput & Record<string, unknown>;

export interface StageReleaseContext {
  detector: BoundaryDetectorContext;
  subjectCode: string | null;
  unitTexts: Map<string, string>;
  /**
   * GTP DG5 T4 (R-286, D-7): the guide's approved answers per content unit (truth values
   * included), for the reply guard of a held scene. Server-side only; never delivered.
   */
  guideAnswers?: Readonly<Record<string, readonly KafuoTeacherGuideAnswer[]>>;
  /**
   * GTP V1.1 P2 (GT-01c): the guide's approved/settled written model answers (proofs /
   * possible answers) per content unit, for delivery-time held-hint checks. Server-side only.
   */
  guideModelAnswers?: Readonly<
    Record<string, readonly Pick<BindableGuideItem, 'modelAnswer' | 'questionText'>[]>
  >;
  /**
   * GTP remediation round-3 fix 2: the retained run's input snapshot and content units, only
   * when the caller asks (the activity grader rebuilds the slide's guide plan from them, as a
   * regeneration does). Server-side only; never cached or delivered.
   */
  guideSource?: { snapshot: unknown; units: readonly unknown[] };
}

/** GTP V1.1 P2 (GT-01c): approved/settled written model answers per content unit. */
export function guideModelAnswersByUnit(
  guide:
    | {
        items?: ReadonlyArray<{
          contentUnitId?: unknown;
          status?: unknown;
          modelAnswer?: unknown;
        }>;
      }
    | null
    | undefined,
  unitTexts: ReadonlyMap<string, string>,
): Record<string, Pick<BindableGuideItem, 'modelAnswer' | 'questionText'>[]> {
  const out: Record<string, Pick<BindableGuideItem, 'modelAnswer' | 'questionText'>[]> = {};
  for (const item of guide?.items ?? []) {
    if (item.status !== 'approved' && item.status !== 'settled') continue;
    const raw = item.modelAnswer as { kind?: unknown; text?: unknown } | null | undefined;
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || raw.text.trim() === '') {
      continue;
    }
    const unitId = String(item.contentUnitId ?? '');
    if (!unitId) continue;
    (out[unitId] ??= []).push({
      modelAnswer: {
        kind: raw.kind === 'proof' ? 'proof' : 'possible',
        text: raw.text,
      },
      questionText: unitTexts.get(unitId) ?? '',
    });
  }
  return out;
}

/**
 * GTP V1.1 P2 (GT-01c): delivery-time predicate for a held proof activity's `help.hint` and
 * `help.help`. Returns `true` (strip) when the held-answer corpus is empty/unverifiable OR
 * when `text` states any held answer or written model answer beyond the prompt's own givens.
 */
export function heldHelpLeakCheckForScene(
  scene: { sourceContentUnitIds?: unknown; actions?: unknown },
  context: Pick<StageReleaseContext, 'guideAnswers' | 'guideModelAnswers' | 'unitTexts'>,
): (text: string, prompt: string) => boolean {
  const answers = heldAnswersOfScene(scene, context);
  const units = Array.isArray(scene.sourceContentUnitIds) ? scene.sourceContentUnitIds : [];
  const writtenItems = units.flatMap((unit) => context.guideModelAnswers?.[String(unit)] ?? []);
  if (answers.length === 0 && writtenItems.length === 0) {
    return () => true;
  }
  return (text: string, prompt: string) => {
    if (answers.length > 0 && heldAnswerReplyGuard(answers, [prompt])(text)) return true;
    return writtenItems.some((item) => statesGuideWrittenAnswer(text, item));
  };
}

/** GTP DG5 T4: the approved/settled answers of a guide, per unit (truth values included). */
export function guideAnswersByUnit(
  guide:
    | {
        items?: ReadonlyArray<{
          contentUnitId?: unknown;
          status?: unknown;
          answer?: KafuoTeacherGuideAnswer;
        }>;
      }
    | null
    | undefined,
): Record<string, KafuoTeacherGuideAnswer[]> {
  const out: Record<string, KafuoTeacherGuideAnswer[]> = {};
  for (const item of guide?.items ?? []) {
    if (item.status !== 'approved' && item.status !== 'settled') continue;
    const answer = item.answer;
    if (!answer || answer.value === undefined || answer.value === null) continue;
    const unitId = String(item.contentUnitId ?? '');
    if (!unitId) continue;
    (out[unitId] ??= []).push(answer);
  }
  return out;
}

/**
 * GTP DG5 T4: the held answers of one scene (its units' guide answers), never delivered.
 * GTP fix-plan V1.1 A2 (guard corpus): plus its activities' own stored keys and the value of
 * a closed calculation an activity prompt asks for ({@link activityHeldAnswers}). Provisional
 * until C2 binds each activity to its authority: today every stored key of a held scene is
 * guarded. Read from the STORED scene (a withheld view has no keys).
 */
export function heldAnswersOfScene(
  scene: { sourceContentUnitIds?: unknown; actions?: unknown },
  context: Pick<StageReleaseContext, 'guideAnswers' | 'unitTexts'>,
): HeldAnswer[] {
  const units = Array.isArray(scene.sourceContentUnitIds) ? scene.sourceContentUnitIds : [];
  const guide = units.flatMap((unit) => {
    const unitId = String(unit);
    return (context.guideAnswers?.[unitId] ?? []).map((answer) => ({
      answer,
      bookText: context.unitTexts.get(unitId) ?? '',
    }));
  });
  return [...guide, ...activityHeldAnswers(scene)];
}

const CHOICE_LETTER = /^[A-Da-dأبجد]$/u;

function numberAnswer(value: string, unit?: string): KafuoTeacherGuideAnswer | null {
  const parsed = Number(value.trim());
  if (value.trim() === '' || !Number.isFinite(parsed)) return null;
  return { type: 'number', value: parsed, ...(unit ? { unit } : {}) };
}

function textAnswer(value: string): KafuoTeacherGuideAnswer | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return numberAnswer(trimmed) ?? { type: 'text', value: trimmed };
}

/**
 * GTP fix-plan V1.1 A2: the answers an activity of a held scene must not state before the
 * learner's try: its stored key (every kind) and the value of the ONE closed calculation its
 * prompt asks for (`promptCalculationValue`). The prompt is the given (a value it shows is
 * not a leak).
 */
export function activityHeldAnswers(scene: { actions?: unknown }): HeldAnswer[] {
  const actions = Array.isArray(scene.actions) ? scene.actions : [];
  const out: HeldAnswer[] = [];
  for (const raw of actions) {
    const action = raw as {
      type?: unknown;
      prompt?: unknown;
      key?: unknown;
      options?: unknown;
    } | null;
    if (!action || action.type !== 'activity') continue;
    const prompt = typeof action.prompt === 'string' ? action.prompt : '';
    const push = (answer: KafuoTeacherGuideAnswer | null) => {
      if (answer) out.push({ answer, bookText: prompt });
    };
    const calculated = promptCalculationValue(prompt);
    if (calculated !== null) push({ type: 'number', value: calculated });
    const key = action.key as
      | { kind: 'choice'; values?: unknown }
      | { kind: 'true_false'; value?: unknown }
      | { kind: 'numeric'; value?: unknown; unit?: unknown }
      | { kind: 'math_expression'; expression?: unknown }
      | { kind: 'text'; accepted?: unknown }
      | null
      | undefined;
    if (!key || typeof key !== 'object') continue;
    if (key.kind === 'numeric' && typeof key.value === 'string') {
      push(numberAnswer(key.value, typeof key.unit === 'string' ? key.unit : undefined));
    } else if (key.kind === 'true_false' && typeof key.value === 'boolean') {
      push({ type: 'bool', value: key.value });
    } else if (key.kind === 'math_expression' && typeof key.expression === 'string') {
      push(textAnswer(key.expression));
    } else if (key.kind === 'text' && Array.isArray(key.accepted)) {
      for (const accepted of key.accepted) {
        if (typeof accepted === 'string') push(textAnswer(accepted));
      }
    } else if (key.kind === 'choice' && Array.isArray(key.values)) {
      const options = Array.isArray(action.options)
        ? (action.options as Array<{ label?: unknown; value?: unknown }>)
        : [];
      for (const value of key.values) {
        if (typeof value !== 'string') continue;
        if (CHOICE_LETTER.test(value.trim())) push({ type: 'choice', value: value.trim() });
        const label = options.find((option) => option?.value === value)?.label;
        push(textAnswer(typeof label === 'string' ? label : value));
      }
    }
  }
  return out;
}

/** Review M1: the context could not be read; the caller answers 503 (retryable). */
export class AttemptHoldUnavailable extends Error {
  constructor(cause?: unknown) {
    super('the attempt hold context could not be read');
    this.name = 'AttemptHoldUnavailable';
    if (cause !== undefined) this.cause = cause;
  }
}

export interface LearnerAttemptHoldDeps {
  /** Reads the retained book map, guide and unit texts (`readStageReleaseContext`). */
  context?: (versionId: string, tenantId: string) => Promise<StageReleaseContext>;
  /** The backend release read; `null` when the integration is not configured. */
  releases?: ((request: ActivityReleasesRequest) => Promise<ActivityReleaseEntry[]>) | null;
  /**
   * The whole Stage, for a per-scene read (detection needs the neighbours). Review N3: it
   * may carry the Stage's own subject, which the per-scene body does not.
   */
  loadScenes?: (
    stageId: string,
  ) => Promise<SceneLike[] | { scenes: SceneLike[]; stageSubjectCode: string | null } | null>;
  /**
   * GTP remediation GT-02: the durable new-content marker (`protected-stage-marker.ts`). A
   * per-scene read whose Stage cannot be loaded fails closed on a marked Stage; an error
   * reading it counts as marked. Absent: today's decision on the scene alone.
   */
  knownNewContent?: (stageId: string) => Promise<boolean>;
  /** GT-02: records an authoritative new-content classification (best effort). */
  markNewContent?: (stageId: string) => Promise<void>;
}

export interface LearnerAttemptHoldInput {
  body: unknown;
  stageId: string;
  versionId: string;
  tenantId: string;
  scope: LearnerAccessScope | null;
  capable: boolean;
  /** The Stage's own subject (`stage.subjectCode`), when the retained run has none. */
  stageSubjectCode?: string | null;
  /**
   * GTP V1.1 P2 (GT-02b): the grant's server-resolved Teaching Model version (e.g. `g5.v16`
   * vs pinned `g5.v15`, or `null` when unresolved on a learner read). Ensures marker-free
   * `g5.v16` Stages and per-scene cold Stage-load faults fail closed.
   */
  teachingModelVersion?: string | null;
}

/**
 * Every file of every candidate-able slide (a `worked_example` or a structural candidate):
 * the media route's superset for a new-content Stage that is no version's current Stage.
 */
export function candidateAbleMediaPaths(scenes: readonly SceneLike[]): Set<string> {
  return heldSceneMediaPaths(
    scenes,
    candidateAbleSceneIds(scenes).map((sceneId) => ({ sceneId }) as HeldActivity),
  );
}

function candidateAbleSceneIds(scenes: readonly SceneLike[]): string[] {
  const ids = new Set(
    detectAttemptBoundaries(scenes, {})
      .filter((detection) => detection.candidate !== 'none')
      .map((detection) => detection.sceneId),
  );
  for (const scene of scenes) {
    const role = (scene.content as { contentRole?: unknown } | null | undefined)?.contentRole;
    if (role === 'worked_example') ids.add(scene.id);
  }
  return [...ids];
}

export interface LearnerAttemptHoldResult {
  body: unknown;
  /** `<stageId>/<media|audio>/<file>` the held scenes reference (for signing). */
  protectedMedia: Set<string>;
  heldSceneIds: string[];
  /**
   * R-291/R-292: sign the learner's media links. True exactly where the media route
   * enforces (a Stage with new content); never on a Stage with no new content, which keeps
   * today's links for every client.
   */
  signLinks: boolean;
}

export interface StageHeldSet {
  held: HeldActivity[];
  ungated: HeldActivity[];
  newContent: boolean;
  protectedMedia: Set<string>;
  subjectCode: string | null;
  unitTexts: Map<string, string>;
}

/** The retained run's book map, guide answers and unit texts for a version (read-only). */
export async function readStageReleaseContext(
  pool: Queryable,
  versionId: string,
  tenantId: string,
  options: { guideSource?: boolean } = {},
): Promise<StageReleaseContext> {
  const { readRetainedVersionContext, readAllContentUnitsForVersion } =
    await import('@/lib/persistence/teaching-package');
  const retained = await readRetainedVersionContext(pool, versionId, { tenantId });
  const snapshot = (retained?.inputSnapshot ?? {}) as unknown as {
    bookStructure?: { units?: Array<{ contentUnitId: string | number; element: string | null }> };
    teacherGuide?: { items?: [] } | null;
    subjectCode?: string | null;
  };
  const units = await readAllContentUnitsForVersion(pool, versionId, { tenantId });
  const unitTexts = new Map(
    (units.lineageStatus === 'unavailable' ? [] : units.units).map(
      (unit) => [String(unit.unitId), unit.normalizedText ?? ''] as const,
    ),
  );
  const book: BoundaryBookUnit[] | undefined = snapshot.bookStructure?.units?.map((unit) => ({
    contentUnitId: String(unit.contentUnitId),
    element: unit.element ?? null,
    text: unitTexts.get(String(unit.contentUnitId)) ?? null,
  }));
  return {
    detector: {
      ...(book && book.length > 0 ? { units: book } : {}),
      expectedAnswers: expectedAnswersFromTeacherGuide(snapshot.teacherGuide ?? null),
    },
    subjectCode: snapshot.subjectCode ?? null,
    unitTexts,
    guideAnswers: guideAnswersByUnit(snapshot.teacherGuide ?? null),
    guideModelAnswers: guideModelAnswersByUnit(snapshot.teacherGuide ?? null, unitTexts),
    ...(options.guideSource && retained && units.lineageStatus !== 'unavailable'
      ? { guideSource: { snapshot: retained.inputSnapshot, units: units.units } }
      : {}),
  };
}

const CONTEXT_TTL_MS = 5 * 60_000;
const contextCache = new Map<string, { at: number; value: StageReleaseContext }>();

/**
 * `readStageReleaseContext`, cached per (tenant, version): a version's retained run never
 * changes. A failure is never cached.
 */
export async function cachedStageReleaseContext(
  pool: Queryable,
  versionId: string,
  tenantId: string,
  now: number = Date.now(),
): Promise<StageReleaseContext> {
  const key = `${tenantId}\u0000${versionId}`;
  const hit = contextCache.get(key);
  if (hit && now - hit.at < CONTEXT_TTL_MS) return hit.value;
  const value = await readStageReleaseContext(pool, versionId, tenantId);
  if (contextCache.size >= 256) contextCache.delete(contextCache.keys().next().value as string);
  contextCache.set(key, { at: now, value });
  return value;
}

/** Test seam. */
export function clearStageReleaseContextCache(): void {
  contextCache.clear();
}

/**
 * Condition 2: content only a development version generates is new. Boundary markers, the
 * DG4 visual additions, the DG5 `pause` / `activity` actions, and (review M1) the DG5 typed
 * question types (`numeric`, `math_expression`, `true_false`).
 */
export function isNewContentStage(scenes: readonly unknown[]): boolean {
  if (carriesGeneratedBoundaries(scenes as never) || carriesDevelopmentVisualActions(scenes)) {
    return true;
  }
  return scenes.some((scene) => {
    if (!scene || typeof scene !== 'object') return false;
    const { actions, content } = scene as { actions?: unknown; content?: unknown };
    if (
      Array.isArray(actions) &&
      actions.some((action) => {
        const type = (action as { type?: unknown } | null)?.type;
        return type === 'pause' || type === 'activity';
      })
    ) {
      return true;
    }
    const questions = (content as { questions?: unknown } | null)?.questions;
    return (
      Array.isArray(questions) &&
      questions.some((question) =>
        isTypedQuestionType((question as { type?: unknown } | null)?.type),
      )
    );
  });
}

/** Whether a learner read of this Stage holds its attempts. An older pinned package never does. */
export const holdsAttempts = (
  scenes: readonly unknown[],
  teachingModelVersion: string | null,
): boolean =>
  isNewContentStage(scenes) || allowsDevelopmentVisualActions({ version: teachingModelVersion });

/** Review M1: THE held set of a Stage (union detection, approved events only). */
export function stageHeldSet(
  scenes: readonly SceneLike[],
  context: StageReleaseContext,
  stageSubjectCode?: string | null,
): StageHeldSet {
  const subjectCode = context.subjectCode || stageSubjectCode || null;
  const resolved = resolveHeldSet(
    {
      structural: detectAttemptBoundaries(scenes, {}),
      context: detectAttemptBoundaries(scenes, context.detector),
    },
    subjectCode,
  );
  // Review N3: an unknown subject never ungates a one-slide check. It stays held, with no
  // release event until the subject is known (fail closed on the enforcing paths).
  const unknownSubject = !subjectCode || !subjectCode.trim();
  const held = unknownSubject
    ? [...resolved.held, ...resolved.ungated.filter((a) => a.activityClass === 'one_slide_check')]
    : resolved.held;
  const ungated = unknownSubject
    ? resolved.ungated.filter((a) => a.activityClass !== 'one_slide_check')
    : resolved.ungated;
  // GTP fix-plan V1.1 B-review Major 1 (K5): each in-slide held activity names its proof,
  // read from the STORED scene (the withheld view keeps no activity).
  const sceneById = new Map(scenes.map((scene) => [scene.id, scene] as const));
  for (const activity of held) {
    if (!PROOF_LINKED_CLASSES.has(activity.activityClass)) continue;
    const scene = sceneById.get(activity.sceneId);
    const proof = scene ? proofActivityIdOf(scene) : null;
    if (proof) activity.proofActivityId = proof;
  }
  return {
    held,
    ungated,
    newContent: isNewContentStage(scenes),
    protectedMedia: heldSceneMediaPaths(scenes, held),
    subjectCode,
    unitTexts: context.unitTexts,
  };
}

function scenesOf(body: unknown): SceneLike[] | null {
  if (body && typeof body === 'object' && Array.isArray((body as { scenes?: unknown }).scenes)) {
    return (body as { scenes: SceneLike[] }).scenes;
  }
  return null;
}

function isScene(body: unknown): body is SceneLike {
  return (
    !!body &&
    typeof body === 'object' &&
    typeof (body as { id?: unknown }).id === 'string' &&
    Array.isArray((body as { actions?: unknown }).actions)
  );
}

/**
 * The released subset of `held` for the learner `input.scope` (the backend release read).
 * Any failure, a missing scope or no client reads as nothing released (fail closed).
 * GTP fix-plan V1.1 A3: the media route reuses it for a held file (rule 3).
 */
export async function releasedFor(
  held: readonly HeldActivity[],
  input: Pick<LearnerAttemptHoldInput, 'scope' | 'versionId'>,
  deps: LearnerAttemptHoldDeps,
  subjectCode: string | null,
): Promise<Set<string>> {
  try {
    return await readReleased(held, input, deps, subjectCode);
  } catch (error) {
    log.warn(
      JSON.stringify({
        event: 'attempt_release.read_failed',
        versionId: input.versionId,
        held: held.length,
        error: error instanceof Error ? error.name : 'unknown',
      }),
    );
    return new Set();
  }
}

/**
 * GTP fix-plan V1.1 A-review minor 3: {@link releasedFor} that lets a release-read failure
 * through, so the media route can tell a FAULT (retryable 503) from "not released". No scope
 * or no client still reads as nothing released.
 */
export async function readReleased(
  held: readonly HeldActivity[],
  input: Pick<LearnerAttemptHoldInput, 'scope' | 'versionId'>,
  deps: LearnerAttemptHoldDeps,
  subjectCode: string | null,
): Promise<Set<string>> {
  if (held.length === 0 || !input.scope || !deps.releases) return new Set();
  const entries = await deps.releases({
    tenantId: input.scope.tenantId,
    learningItemId: input.scope.learningItemId,
    versionId: input.versionId,
    studentRef: input.scope.studentRef,
    activities: held.map((activity) => ({
      sceneId: activity.sceneId,
      activityId: activity.activityId,
      activityClass: activity.activityClass,
      ...(activity.attemptQuizSceneId ? { attemptQuizSceneId: activity.attemptQuizSceneId } : {}),
      // B-review Major 1 (K5): in-slide classes only; on an exercise the backend answers 422.
      ...(activity.proofActivityId && PROOF_LINKED_CLASSES.has(activity.activityClass)
        ? { proofActivityId: activity.proofActivityId }
        : {}),
    })),
  });
  return releasedActivityIds(held, entries, subjectCode);
}

/**
 * The Help grounding view of a scene, for BOTH Help paths (`help-service.ts`, and
 * `legacy-help-service.ts` → `readVersionScene`).
 *
 * Review N1 (R-291): the hold applies only where enforcement applies, a capable request or a
 * Stage that carries new content. Everywhere else (every existing package for a legacy
 * client, and the backend runner's Help card on existing packages) Help grounds on the
 * stored scene exactly as before: no access check, no context read, no release read, no new
 * failure mode. Where it applies: a held, unreleased activity is withheld (the release read
 * uses the student when there is one); a context failure fails closed.
 */
export function helpSceneHold(options: {
  stageId: string;
  versionId: string;
  tenantId: string;
  /** The request declared `attempt_release_v1`. */
  capable: boolean;
  scope: () => Promise<LearnerAccessScope | null>;
  deps: Pick<LearnerAttemptHoldDeps, 'context' | 'releases'>;
  /**
   * GTP DG5 T4 (R-286): told, server-side only, the guide answers of the scene when it comes
   * back held (unreleased), for the reply guard. Never called on the legacy early return
   * below (no extra read), nor for a scene that is not held.
   */
  onHeldAnswers?: (answers: HeldAnswer[]) => void;
}): <S extends SceneLike>(
  scenes: readonly S[],
  scene: S,
  stageSubjectCode?: string | null,
  teachingModelVersion?: string | null,
) => Promise<S> {
  return async (scenes, scene, stageSubjectCode, teachingModelVersion) => {
    // GTP remediation GT-09 / P2 GT-01b: enforce on new-content Stages AND whenever the
    // version's Teaching Model is g5.v16; a loaded non-g5.v16 (pinned/legacy) version with
    // no new content keeps today's early return (R-291).
    const isDevModel = allowsDevelopmentVisualActions({ version: teachingModelVersion });
    if (!isNewContentStage(scenes) && !isDevModel) return scene;
    const scope = await options.scope().catch(() => null);
    // The enforcing path's own context read, kept for the held answers (no second read).
    let read: StageReleaseContext | null = null;
    const deps: Pick<LearnerAttemptHoldDeps, 'context' | 'releases'> =
      options.onHeldAnswers && options.deps.context
        ? {
            ...options.deps,
            context: async (versionId, tenantId) => {
              read = await options.deps.context!(versionId, tenantId);
              return read;
            },
          }
        : options.deps;
    try {
      const result = await applyLearnerAttemptHold(
        {
          body: scene,
          stageId: options.stageId,
          versionId: options.versionId,
          tenantId: options.tenantId,
          scope,
          capable: options.capable,
          ...(stageSubjectCode ? { stageSubjectCode } : {}),
          ...(teachingModelVersion !== undefined ? { teachingModelVersion } : {}),
        },
        { ...deps, loadScenes: async () => scenes as unknown as SceneLike[] },
      );
      const context = read as StageReleaseContext | null;
      if (options.onHeldAnswers && context && result.heldSceneIds.includes(scene.id)) {
        // GTP fix-plan V1.1 A2: told even when the set is empty (a held scene with nothing
        // to compare gets the answer-free reply, never no guard).
        options.onHeldAnswers(heldAnswersOfScene(scene, context));
      }
      return result.body as typeof scene;
    } catch (error) {
      // Fail closed (enforcing paths only): no grounding on a scene whose held set cannot be
      // computed.
      if (error instanceof AttemptHoldUnavailable) {
        throw new TeachingPackageError(
          'SCENE_RUNTIME_UNAVAILABLE',
          'the scene cannot be read right now; retry',
        );
      }
      throw error;
    }
  };
}

/**
 * D5: withhold the held activities of a learner read (whole document or one scene).
 *
 * Governing invariant (R-291, DEC-04 i): a client without `attempt_release_v1` on a Stage
 * that carries no new content gets exactly today's body, whatever happens: the context read,
 * the Stage load or the database may fail and the output is unchanged (the context is read
 * only to log the DEC-04 (i) gap, best effort). Enforcement (withholding, and failing closed)
 * applies only to a capable client or a Stage with new content (condition 2).
 * GT-09: on a loaded Stage, only a Stage with new content; a declared capability there only
 * adds the release read. (A capable per-scene read whose Stage cannot be loaded still fails
 * closed: that acquires nothing.)
 */
export async function applyLearnerAttemptHold(
  input: LearnerAttemptHoldInput,
  deps: LearnerAttemptHoldDeps,
): Promise<LearnerAttemptHoldResult> {
  const unchanged: LearnerAttemptHoldResult = {
    body: input.body,
    protectedMedia: new Set<string>(),
    heldSceneIds: [],
    signLinks: false,
  };
  const documentScenes = scenesOf(input.body);
  const single = documentScenes ? null : isScene(input.body) ? input.body : null;
  if (!documentScenes && !single) return unchanged;
  let scenes: SceneLike[] | null = documentScenes;
  let stageSubjectCode = input.stageSubjectCode ?? null;
  if (!scenes) {
    try {
      const loaded = deps.loadScenes ? await deps.loadScenes(input.stageId) : null;
      if (Array.isArray(loaded)) {
        scenes = loaded;
      } else if (loaded) {
        scenes = loaded.scenes;
        stageSubjectCode = stageSubjectCode ?? loaded.stageSubjectCode;
      }
    } catch {
      scenes = null;
    }
  }
  const isDevModel = allowsDevelopmentVisualActions({ version: input.teachingModelVersion });
  const devOrUnknownModel = input.teachingModelVersion === null || isDevModel;
  if (!scenes || scenes.length === 0) {
    // Review N4 / GT-02 / P2 GT-02b: a per-scene read whose Stage cannot be loaded fails
    // closed for capable clients, new-content scenes, durably marked Stages, AND g5.v16 or
    // unresolved (`null`) Teaching Models. Only a positively confirmed pinned legacy read
    // (or unmarked legacy test call) returns unchanged.
    if (
      single &&
      (input.capable ||
        devOrUnknownModel ||
        isNewContentStage([single]) ||
        (deps.knownNewContent && (await deps.knownNewContent(input.stageId).catch(() => true))))
    ) {
      throw new AttemptHoldUnavailable();
    }
    return unchanged;
  }
  const newContent = isNewContentStage(scenes);
  const enforcing = newContent || isDevModel;
  if (enforcing && deps.markNewContent) {
    await deps.markNewContent(input.stageId).catch(() => undefined);
  }
  // GTP remediation GT-09: the client capability is never authorization. It is honoured only
  // on a new-content or g5.v16 Stage; on an existing pinned package a client declaring it
  // gets exactly the legacy client's body (no hold, no release read, links unchanged).
  if (!enforcing) {
    // Not awaited: the legacy read's latency and outcome stay today's.
    void logLegacyGap(scenes, { ...input, stageSubjectCode }, deps);
    return unchanged;
  }
  // Enforcing path: the book-map context is required; a failure fails closed (review M1).
  let context: StageReleaseContext;
  try {
    if (!deps.context) throw new Error('no context reader');
    context = await deps.context(input.versionId, input.tenantId);
  } catch (error) {
    throw new AttemptHoldUnavailable(error);
  }
  const set = stageHeldSet(scenes, context, stageSubjectCode);
  logUngated(set, input);
  // Review N2: the media route enforces on new-content / g5.v16 Stages (`protected-media.ts`,
  // which may protect a predecessor Stage's files too), so every learner link of such a
  // Stage is signed; never on a Stage with no new content and a pinned model.
  const signLinks = enforcing;
  if (set.held.length === 0) return { ...unchanged, signLinks };
  const released = input.capable
    ? await releasedFor(set.held, input, deps, set.subjectCode)
    : new Set<string>();
  const withheld = withholdStageScenes(scenes, set.held, {
    released,
    subjectCode: set.subjectCode,
    unitTexts: set.unitTexts,
    sanitizeHeldHelpForScene: (scene) => heldHelpLeakCheckForScene(scene, context),
  });
  if (documentScenes) {
    return {
      body: { ...(input.body as Record<string, unknown>), scenes: withheld.scenes },
      protectedMedia: set.protectedMedia,
      heldSceneIds: withheld.heldSceneIds,
      signLinks,
    };
  }
  // The gated per-scene read: the full scene once released, else its withheld form.
  const index = scenes.findIndex((scene) => scene.id === single!.id);
  const body =
    index >= 0 && withheld.heldSceneIds.includes(single!.id) ? withheld.scenes[index] : single;
  return {
    body,
    protectedMedia: set.protectedMedia,
    heldSceneIds: withheld.heldSceneIds,
    signLinks,
  };
}

function logUngated(set: StageHeldSet, input: LearnerAttemptHoldInput): void {
  if (set.ungated.length === 0) return;
  // Review M3: no approved release event → never held; the gap is logged per delivery.
  log.info(
    JSON.stringify({
      event: 'attempt_release.no_release_event',
      versionId: input.versionId,
      activities: set.ungated.length,
    }),
  );
}

/**
 * DEC-04 (i): the legacy delivery gap, logged per delivery. Best effort only: the body is
 * today's whatever this read does, and no failure here can change it.
 */
async function logLegacyGap(
  scenes: readonly SceneLike[],
  input: LearnerAttemptHoldInput,
  deps: LearnerAttemptHoldDeps,
): Promise<void> {
  try {
    if (!deps.context) return;
    const set = stageHeldSet(
      scenes,
      await deps.context(input.versionId, input.tenantId),
      input.stageSubjectCode ?? null,
    );
    logUngated(set, input);
    if (set.held.length > 0) {
      log.info(
        JSON.stringify({
          event: 'attempt_release.legacy_delivery',
          versionId: input.versionId,
          heldScenes: set.held.length,
        }),
      );
    }
  } catch {
    log.warn(
      JSON.stringify({
        event: 'attempt_release.context_unavailable_legacy',
        versionId: input.versionId,
      }),
    );
  }
}
