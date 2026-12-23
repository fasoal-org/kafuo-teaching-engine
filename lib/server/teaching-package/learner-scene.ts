/**
 * The Scene a learner grant may read for Stage Help (Kafuo R1 plan §4.3
 * rule 5, §8.3, P7): the grant's PINNED version (tenant-scoped, `approved |
 * superseded`, its current Stage is the granted one) → the Stage document
 * through the teaching-package owner → the Scene by id. Every miss is a
 * non-enumerating 404; a version a learner may no longer open is
 * `INVALID_TRANSITION` (the same rule the learner handoff applies).
 *
 * This is the only place the tutor runtime reaches a Stage document: the
 * teaching-package owner and its document store stay inside this surface
 * (`tests/teaching-package/cross-module-action-boundaries`).
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import type { AppDocument } from '@/lib/document-store/persistence-types';
import { readVersion } from '@/lib/persistence/teaching-package';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import {
  LEARNER_HANDOFF_STATUSES,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  isRecord,
  sanitizeLearnerDelivery,
} from '@/lib/server/teaching-package/learner-quiz-delivery';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { renderSceneText } from '@/lib/server/teaching-package/question-generation';
import type { AppScene } from '@/lib/types/stage';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';

export interface LearnerSceneDeps {
  pool: Queryable;
  /** Test seam; defaults to the owner-scoped teaching-package document store. */
  loadStageDocument?: (stageId: string) => Promise<AppDocument | null>;
  /**
   * GTP DG1-WP3 T6 (D7): the learner's view of a held scene (protected actions and elements
   * withheld until the backend records its release). Help then grounds on what the learner
   * may see. Absent → the stored scene, exactly as before. Review N3: it receives the
   * Stage's own subject (`stage.subjectCode`) for a retained run that has none.
   */
  hold?: (
    scenes: readonly AppScene[],
    scene: AppScene,
    stageSubjectCode?: string | null,
    teachingModelVersion?: string | null,
  ) => Promise<AppScene>;
  /**
   * GTP fix-plan V1.1 A1a: the learner audience decision on the pinned version, run before
   * the Stage is loaded (throws the non-enumerating 404). Absent → no audience decision
   * (the backend's Help card, which names the version itself).
   */
  admit?: (version: TeachingPackageVersion) => void;
}

export interface LearnerSceneInput {
  versionId: string;
  stageId: string;
  sceneId: string;
}

export interface LearnerScene {
  version: TeachingPackageVersion;
  document: AppDocument;
  scene: AppScene;
  sceneTitle: string;
  /**
   * The Scene's visible text (`renderSceneText`), for Help grounding and scope. Answer-free:
   * a quiz's `analysis` is left out (shown only after grading) and its `answer` is never
   * rendered (R1 FRD HLP-02, help-panel O-3).
   */
  sceneText: string;
}

function notFound(): TeachingPackageError {
  return new TeachingPackageError('NOT_FOUND', 'no Help anchor for this version and stage');
}

export function isNativeWhiteboardScene(scene: unknown): boolean {
  return (
    isRecord(scene) &&
    (scene.type === 'whiteboard-episode' ||
      (isRecord(scene.content) && scene.content.type === 'whiteboard-episode'))
  );
}

export async function loadLearnerStageDocument(
  deps: Pick<LearnerSceneDeps, 'loadStageDocument'>,
  stageId: string,
): Promise<AppDocument | null> {
  if (deps.loadStageDocument) return deps.loadStageDocument(stageId);
  const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
  return store.loadDocument(stageId);
}

/**
 * Read the Scene for a verified learner grant. The caller has already
 * matched `input` against the grant's pinned pair; this re-checks it against
 * the stored version (tenant, current Stage) and the learner statuses.
 */
export async function readLearnerScene(
  deps: LearnerSceneDeps,
  grant: Pick<VerifiedEditorGrant, 'tenantId' | 'versionId' | 'stageId'>,
  input: LearnerSceneInput,
): Promise<LearnerScene> {
  if (grant.versionId !== input.versionId || grant.stageId !== input.stageId) throw notFound();
  const version = await readVersion(deps.pool, input.versionId, { tenantId: grant.tenantId });
  if (!version || version.currentStageId !== input.stageId) throw notFound();
  if (!(LEARNER_HANDOFF_STATUSES as readonly string[]).includes(version.status)) {
    throw new TeachingPackageError(
      'INVALID_TRANSITION',
      `Help requires an approved or superseded version, not ${version.status}`,
    );
  }
  deps.admit?.(version);
  const document = await loadLearnerStageDocument(deps, input.stageId);
  if (!document) throw notFound();
  const scene = (document.scenes as AppScene[]).find((entry) => entry.id === input.sceneId);
  if (!scene) throw notFound();
  // WB-AS03: the learner's authorized step does not prove what was painted. Until Help
  // can verify a completed frame, return the learner refusal with no board text.
  if (isNativeWhiteboardScene(scene)) {
    const released = sanitizeLearnerDelivery(scene) as AppScene;
    return {
      version,
      document,
      scene: released,
      sceneTitle: typeof released.title === 'string' ? released.title : '',
      sceneText: '',
    };
  }
  const stageSubjectCode = (document as { stage?: { subjectCode?: unknown } }).stage?.subjectCode;
  const shown = deps.hold
    ? await deps.hold(
        document.scenes as AppScene[],
        scene,
        typeof stageSubjectCode === 'string' ? stageSubjectCode : null,
        version.teachingModel?.version ?? null,
      )
    : scene;
  const safe = shown.type === 'quiz' ? { ...shown, title: '' } : shown;
  return {
    version,
    document,
    scene: shown.type === 'quiz' ? safe : scene,
    sceneTitle: typeof safe.title === 'string' ? safe.title : '',
    sceneText: renderSceneText(safe, { quizAnalysis: false }),
  };
}

/**
 * The Scene a Kafuo-side Help card is anchored to (the D9 runner in slides mode). The
 * Backend is the caller, not a learner grant: it names the session's pinned version and
 * the committed slide, and the version's own current Stage is read here — never a Stage
 * the caller supplies. Same learner statuses and non-enumerating misses as above.
 */
export async function readVersionScene(
  deps: LearnerSceneDeps,
  input: { tenantId: string; versionId: string; sceneId: string },
): Promise<LearnerScene> {
  const version = await readVersion(deps.pool, input.versionId, { tenantId: input.tenantId });
  if (!version || !version.currentStageId) throw notFound();
  return readLearnerScene(
    deps,
    { tenantId: input.tenantId, versionId: version.id, stageId: version.currentStageId },
    { versionId: version.id, stageId: version.currentStageId, sceneId: input.sceneId },
  );
}
