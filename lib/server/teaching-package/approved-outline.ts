/**
 * The scene outline of an APPROVED (or pinned, now SUPERSEDED) Teaching Package
 * version, for Kafuo's guided teaching runner.
 *
 * Kafuo teaches a lesson one scene at a time inside its own runner (resume, checks,
 * remediation, completion stay Kafuo-owned). To do that it must know which scenes
 * exist, in what order, and which flow position each one fills. This module answers
 * exactly that and nothing else:
 *
 * - **Approved or superseded only**, tenant- and item-scoped, no "latest" fallback --
 *   the caller names the exact version its readiness verdict or a published item pinned.
 *   A superseded version is answered because Kafuo keeps serving a published item the
 *   version it was published with after a newer one is approved (the same statuses a
 *   learner handoff opens, `LEARNER_HANDOFF_STATUSES`). Draft, in-review, rejected and
 *   discarded versions never answer.
 * - **Structure, not content.** Ids, order, type, flow position, content role, title
 *   and whether narration exists. Qualified native episodes may also carry the immutable
 *   step IDs and authored hold ceiling. The learner renders the scene itself from the Stage
 *   document it receives through the learner handoff, where quiz answer keys are
 *   already stripped; nothing here could leak an answer.
 * - **Kafuo maps scenes to outcomes.** A scene's `teachingStage.flowIndex` indexes the
 *   retained expanded flow; which positions belong to which objective depends on the
 *   flow's stage scopes, which Kafuo owns. The retained objective order and flow stage
 *   keys are returned so the caller can expand its own flow and prove it reproduces
 *   this package's before trusting any mapping.
 */
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { Queryable } from '@openmaic/storage/document/pg';

import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import { readRetainedVersionContext, readVersion } from '@/lib/persistence/teaching-package';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import type { HeldActivity } from '@/lib/server/teaching-package/attempt-release';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { LEARNER_HANDOFF_STATUSES } from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  cachedStageReleaseContext,
  holdsAttempts,
  stageHeldSet,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import {
  deriveNativeEpisodeProgressMetadata,
  hasNativeParticipation,
  type NativeEpisodeProgressMetadata,
  type NativeEpisodeRevisionPin,
} from '@/lib/server/teaching-package/whiteboard-episode/progress-metadata';
import type { AppScene } from '@/lib/types/stage';
import type { LearningItemRef, TeachingModelLineage } from '@/lib/types/teaching-package';

export interface OutlineScene {
  sceneId: string;
  order: number;
  type: string;
  title: string;
  /** `teachingStage.key`; null for a scene outside the Kafuo flow. */
  stageKey: string | null;
  /** `teachingStage.flowIndex`; null for a scene outside the Kafuo flow. */
  flowIndex: number | null;
  /** Slide `contentRole`; null for non-slide scenes or an unannotated slide. */
  contentRole: string | null;
  hasNarration: boolean;
  /** B12 qualified native structure. Does not carry learner progress or a release. */
  nativeEpisode?: NativeEpisodeProgressMetadata;
  /**
   * The activities whose release this scene waits for, by the id the Backend records. Empty:
   * nothing is held. Absent: not known, so its title is not public yet.
   */
  heldActivityIds?: string[];
}

export interface ApprovedOutlineResult {
  versionId: string;
  stageId: string;
  teachingModel: TeachingModelLineage;
  /** Retained objective refs, in the order the package was generated for. */
  objectiveRefs: string[];
  /** Retained expanded flow, stage keys only, in flow-index order. */
  flowStages: string[];
  scenes: OutlineScene[];
}

export interface ApprovedOutlineRequest {
  versionId: string;
  tenantId: string;
  learningItem: LearningItemRef;
}

function hasSpeech(scene: AppScene): boolean {
  const actions = (scene as { actions?: Array<{ type?: string }> }).actions ?? [];
  return actions.some((action) => action.type === 'speech');
}

/** Pure projection; exported for tests. Scenes come back sorted by `order`. */
export function projectOutlineScenes(
  scenes: AppScene[],
  nativePin?: NativeEpisodeRevisionPin,
  plan?: AppDocumentOutline['outlines'],
  held?: readonly HeldActivity[],
): OutlineScene[] {
  const sentencePin =
    nativePin && hasNativeParticipation(scenes)
      ? { ...nativePin, sentenceContinuation: true }
      : nativePin;
  return [...scenes]
    .sort((a, b) => a.order - b.order)
    .map((scene) => {
      const content = (scene as { content?: { type?: string; contentRole?: unknown } }).content;
      const stage = scene.teachingStage;
      let nativeEpisode = sentencePin && deriveNativeEpisodeProgressMetadata(scene, sentencePin);
      if (nativeEpisode && plan) {
        const targetOutlines = plan.filter(({ id }) => id === scene.outlineId);
        const quizOutlines = targetOutlines[0]?.prerequisiteQuizOutlineIds;
        if (targetOutlines.length > 1) {
          nativeEpisode = null;
        } else if (quizOutlines !== undefined) {
          const quizSceneIds = resolveNativePrerequisiteQuizzes(scene, quizOutlines, plan, scenes);
          if (!quizSceneIds) nativeEpisode = null;
          else if (quizSceneIds.length)
            nativeEpisode = { ...nativeEpisode, prerequisiteQuizSceneIds: quizSceneIds };
        }
      }
      return {
        sceneId: scene.id,
        order: scene.order,
        type: String(content?.type ?? (scene as { type?: string }).type ?? 'unknown'),
        title: scene.title ?? '',
        stageKey: stage?.key ?? null,
        flowIndex: stage?.flowIndex ?? null,
        contentRole:
          content?.type === 'slide' && typeof content.contentRole === 'string'
            ? content.contentRole
            : null,
        hasNarration: hasSpeech(scene),
        ...(nativeEpisode ? { nativeEpisode } : {}),
        ...(held && {
          heldActivityIds: held
            .filter(({ sceneId }) => sceneId === scene.id)
            .map(({ activityId }) => activityId),
        }),
      };
    });
}

function resolveNativePrerequisiteQuizzes(
  target: AppScene,
  quizOutlineIds: unknown,
  plan: AppDocumentOutline['outlines'],
  scenes: readonly AppScene[],
): string[] | null {
  if (
    !Array.isArray(quizOutlineIds) ||
    quizOutlineIds.length > 64 ||
    new Set(quizOutlineIds).size !== quizOutlineIds.length
  ) {
    return null;
  }

  const quizSceneIds: string[] = [];
  for (const id of quizOutlineIds) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const declared = plan.filter((outline) => outline.id === id);
    if (declared.length !== 1 || declared[0]?.type !== 'quiz') return null;
    const matching = scenes.filter((scene) => scene.outlineId === id);
    const quiz = matching[0];
    if (
      matching.length !== 1 ||
      quiz?.type !== 'quiz' ||
      quiz.content?.type !== 'quiz' ||
      quiz.stageId !== target.stageId ||
      quiz.order >= target.order ||
      scenes.filter(({ id }) => id === quiz.id).length !== 1
    ) {
      return null;
    }
    quizSceneIds.push(quiz.id);
  }
  return quizSceneIds;
}

/** One quiz Scene of an approved version, WITH its answer keys (server to server only). */
export interface ApprovedQuizScene {
  sceneId: string;
  order: number;
  stageKey: string | null;
  flowIndex: number | null;
  /** `'bank'` on a W6 placeholder (no questions of its own); null otherwise. */
  questionSource: string | null;
  questions: Array<{
    id: string;
    type: string;
    question: string;
    options: Array<{ value: string; label: string }>;
    answer: string[];
    analysis?: string;
    points?: number;
  }>;
}

export interface ApprovedQuizzesResult {
  versionId: string;
  stageId: string;
  scenes: ApprovedQuizScene[];
}

/** Pure projection; exported for tests. Quiz Scenes only, sorted by `order`. */
export function projectQuizScenes(scenes: AppScene[]): ApprovedQuizScene[] {
  return [...scenes]
    .sort((a, b) => a.order - b.order)
    .filter((scene) => (scene as { content?: { type?: string } }).content?.type === 'quiz')
    .map((scene) => {
      const content = (scene as { content: { questions?: unknown[] } }).content;
      const source = (scene as { questionSource?: unknown }).questionSource;
      return {
        sceneId: scene.id,
        order: scene.order,
        stageKey: scene.teachingStage?.key ?? null,
        flowIndex: scene.teachingStage?.flowIndex ?? null,
        questionSource: typeof source === 'string' ? source : null,
        questions: (content.questions ?? []).flatMap((raw) => {
          const q = raw as Record<string, unknown>;
          if (typeof q.id !== 'string' || typeof q.question !== 'string') return [];
          return [
            {
              id: q.id,
              type: String(q.type ?? 'single'),
              question: q.question,
              options: Array.isArray(q.options)
                ? q.options.flatMap((option) => {
                    const o = option as Record<string, unknown>;
                    return typeof o.value === 'string' && typeof o.label === 'string'
                      ? [{ value: o.value, label: o.label }]
                      : [];
                  })
                : [],
              answer: Array.isArray(q.answer)
                ? q.answer.filter((value): value is string => typeof value === 'string')
                : [],
              ...(typeof q.analysis === 'string' && q.analysis.trim() !== ''
                ? { analysis: q.analysis }
                : {}),
              ...(typeof q.points === 'number' ? { points: q.points } : {}),
            },
          ];
        }),
      };
    });
}

/** The approved version and its live Stage document, after the scope checks. */
async function loadApprovedVersionDocument(pool: Queryable, request: ApprovedOutlineRequest) {
  const version = await readVersion(pool, request.versionId, { tenantId: request.tenantId });
  if (
    !version ||
    version.learningItem.type !== request.learningItem.type ||
    version.learningItem.id !== request.learningItem.id
  ) {
    throw new TeachingPackageError(
      'NOT_FOUND',
      `teaching package ${request.versionId} not found for this learning item`,
    );
  }
  if (!(LEARNER_HANDOFF_STATUSES as readonly string[]).includes(version.status)) {
    throw new TeachingPackageError(
      'TEACHING_PACKAGE_NOT_APPROVED',
      `the scene outline is read only from an approved or superseded teaching package, not ${version.status}`,
    );
  }
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  const document = await store.loadDocument(version.currentStageId);
  if (!document) {
    throw new TeachingPackageError('STAGE_NOT_LIVE', 'the approved version’s stage is not live');
  }
  return { version, document };
}

/**
 * The quiz Scenes of an approved version with their questions and answer keys,
 * for the Backend to save the reviewed check questions in its question bank at
 * approval (slide-questions plan rev 2). Same scope and status rules as the
 * outline. Keys leave the TE only on this service-authenticated read.
 */
export async function readApprovedQuizzes(
  pool: Queryable,
  request: ApprovedOutlineRequest,
): Promise<ApprovedQuizzesResult> {
  const { version, document } = await loadApprovedVersionDocument(pool, request);
  return {
    versionId: version.id,
    stageId: version.currentStageId,
    scenes: projectQuizScenes(document.scenes as AppScene[]),
  };
}

/** Read the version's outline. Tenant- and item-scoped; approved or superseded only. */
export async function readApprovedOutline(
  pool: Queryable,
  request: ApprovedOutlineRequest,
): Promise<ApprovedOutlineResult> {
  const { version, document } = await loadApprovedVersionDocument(pool, request);
  const context = await readRetainedVersionContext(pool, version.id, {
    tenantId: request.tenantId,
  });
  const scenes = document.scenes as AppScene[];
  const outline = document.outline as AppDocumentOutline | undefined;
  let nativePin: NativeEpisodeRevisionPin | undefined;
  if (
    process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED === 'true' &&
    isDevelopmentTeachingModel(version.teachingModel) &&
    version.teachingMode === 'whiteboard' &&
    document.stage?.teachingMode === 'whiteboard' &&
    document.stage.id === version.currentStageId &&
    version.submittedStageRev !== null &&
    scenes.some(({ type }) => type === 'whiteboard-episode')
  ) {
    // Approved and superseded Stages are immutable; the submitted revision pins this read.
    const manifest = await readStageFreshnessManifest(version.currentStageId, pool).catch(
      () => null,
    );
    if (manifest?.rev === version.submittedStageRev) {
      nativePin = {
        stageId: version.currentStageId,
        stageRevision: manifest.rev,
        submittedStageRevision: version.submittedStageRev,
      };
    }
  }
  // The same held set as the learner's own delivery. Without it nothing is said to be public.
  const held = holdsAttempts(scenes, version.teachingModel?.version ?? null)
    ? await cachedStageReleaseContext(pool, version.id, request.tenantId).then(
        (release) =>
          stageHeldSet(
            // The boundary reader accepts open records. Retain the typed
            // actions and canvas elements, including their optional fields.
            scenes.map((scene) => ({
              ...scene,
              actions: scene.actions?.map((action) => ({ ...action })),
              content:
                scene.type === 'slide'
                  ? {
                      ...scene.content,
                      canvas: {
                        ...scene.content?.canvas,
                        elements: scene.content?.canvas?.elements?.map((element) => ({ ...element })),
                      },
                    }
                  : scene.content,
            })),
            release,
            document.stage?.subjectCode ?? null,
          ).held,
        () => undefined,
      )
    : [];
  return {
    versionId: version.id,
    stageId: version.currentStageId,
    teachingModel: version.teachingModel,
    objectiveRefs: (context?.inputSnapshot.learningObjectives ?? []).map(
      (entry) => entry.objectiveRef,
    ),
    flowStages: (context?.inputSnapshot.teachingFlow ?? []).map((entry) => entry.stage),
    scenes: projectOutlineScenes(
      scenes,
      nativePin,
      Array.isArray(outline?.outlines) ? outline.outlines : undefined,
      held,
    ),
  };
}
