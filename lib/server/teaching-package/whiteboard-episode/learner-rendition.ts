import { readStageFreshnessManifest } from '@openmaic/storage';
import type { Queryable } from '@openmaic/storage/document/pg';

import type { VerifiedEditorGrant } from '@/lib/server/teaching-package/editor-grant';
import { isReviewStaleOn } from '@/lib/server/teaching-package/package-review-freshness';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import { readStageReview } from '@/lib/server/teaching-package/package-review-store';
import { whiteboardEvidenceDeliveryDigest } from '@/lib/whiteboard/whiteboard-evidence-capture';
import { whiteboardRenditionWidget } from '@/lib/whiteboard/whiteboard-rendition-widget';
import {
  WHITEBOARD_COMPLETION_HEADER,
  type WhiteboardFallback,
} from '@/lib/whiteboard/whiteboard-fallback-contract';
import type { AppScene } from '@/lib/types/stage';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import type { WhiteboardBridgeProgram } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  readLearnerNativeSentenceCheckpoint,
  readLearnerNativeStepCheckpoint,
  type LearnerAccessScope,
} from '@/lib/server/tutor/learner-access';
import { observedWhiteboardSentencePin } from '@/lib/server/tutor/whiteboard-observed-sentence';
import {
  selectWhiteboardDerivedRendition,
  whiteboardDerivedRenditionDigest,
} from './derived-rendition';
import { visibleBoardProgram, type WhiteboardLearnerPosition } from './learner-projection';
import type { VerifiedNativeSentenceCursor } from './step-narration';
import { currentWhiteboardRenderedEvidence, whiteboardEvidenceInput } from './rendered-evidence';
import { readRenditionCapture } from './rendition-capture';
import {
  readRenditionRasterDelivery,
  whiteboardProgramHasRaster,
  whiteboardRenditionRasterStepDigest,
} from './rendition-rasters';

export function readWhiteboardCompletionHeader(headers: Headers): object | null {
  const raw = headers.get(WHITEBOARD_COMPLETION_HEADER);
  if (!raw || raw.length > 5000) return null;
  try {
    const completion: unknown = JSON.parse(raw);
    return completion && typeof completion === 'object' && !Array.isArray(completion)
      ? completion
      : null;
  } catch {
    return null;
  }
}

interface LearnerRenditionInput {
  readonly pool: Queryable;
  readonly grant: VerifiedEditorGrant;
  readonly scope: LearnerAccessScope;
  readonly version: TeachingPackageVersion;
  readonly stageRevision: number;
  readonly scene: AppScene;
  readonly scenes: readonly AppScene[];
  readonly runtimeSha256: string;
  readonly programs: ReadonlyMap<string, WhiteboardBridgeProgram>;
  readonly projectImageRefs: (
    refs: ReadonlyMap<string, ReadonlyMap<string, string>>,
  ) => ReadonlyMap<string, WhiteboardBridgeProgram>;
  readonly position: WhiteboardLearnerPosition;
  readonly programDigest: string;
  readonly previousSceneIds: readonly string[];
  readonly observation: object;
  readonly sentenceCheckpoint?: { cursor: VerifiedNativeSentenceCursor; version?: number };
}

function visibleDrawing(steps: WhiteboardBridgeProgram['steps']) {
  const drawing = steps.map(({ id, ops }) => ({
    id,
    ops: ops.map(({ cue: _cue, ...op }) =>
      op.op === 'widget' ? whiteboardRenditionWidget(op) : op,
    ),
  }));
  return drawing.some(({ ops }) => ops.some((op) => op === null)) ? null : drawing;
}

/** Deliver one complete still only when the exact rendered prefix is safe for this session. */
export async function authorizedLearnerRendition(
  input: LearnerRenditionInput,
): Promise<WhiteboardFallback | null> {
  const {
    pool,
    grant,
    scope,
    version,
    stageRevision,
    scene,
    scenes,
    runtimeSha256,
    programs,
    position,
    observation,
    sentenceCheckpoint,
  } = input;
  const observed = observedWhiteboardSentencePin(observation, scene, stageRevision, grant);
  const current = programs.get(scene.id);
  if (
    scene.type !== 'whiteboard-episode' ||
    !observed?.isLastSentence ||
    !current ||
    current.episodeId !== observed.episodeId ||
    observed.programDigest !== input.programDigest ||
    observed.episodeId !== position.episodeId ||
    scene.content.program.steps.find(({ id }) => id === observed.stepId)?.sentences.at(-1)?.id !==
      observed.sentenceId
  )
    return null;
  const completedIndex = current.steps.findIndex(({ id }) => id === observed.stepId);
  if (completedIndex < 0) return null;

  const evidence = currentWhiteboardRenderedEvidence(grant.stageId, scene, scenes, runtimeSha256);
  const rendition = evidence?.rendition;
  if (
    !rendition ||
    rendition.scope.episodeId !== observed.episodeId ||
    rendition.scope.stageRev >= stageRevision
  )
    return null;
  const renderInput = whiteboardEvidenceInput(grant.stageId, scene.id, scenes, runtimeSha256);
  if (!renderInput) return null;
  const stepCount = completedIndex + 1;
  const visibleEpisodes = renderInput.prefix.map(({ id }, index) => {
    const episode = renderInput.delivery[index]!;
    return {
      id,
      episode:
        id === scene.id
          ? {
              ...episode,
              program: visibleBoardProgram(
                episode.program,
                episode.program.steps.slice(0, stepCount),
              ),
            }
          : episode,
    };
  });
  for (const { id, episode } of visibleEpisodes) {
    const authorized = programs.get(id);
    if (
      authorized?.episodeId !== episode.episodeId ||
      episode.program.steps.some(({ id }, index) => authorized.steps[index]?.id !== id)
    )
      return null;
  }

  let visibleDrawingPrograms = visibleEpisodes.map(({ episode }) => episode);
  let authorizedDrawingPrograms = programs;
  if (rendition.scope.rasterStepDigests) {
    const resolved = await readRenditionRasterDelivery(
      pool,
      grant.stageId,
      runtimeSha256,
      scenes,
      visibleEpisodes,
    );
    if (
      !resolved ||
      (await whiteboardRenditionRasterStepDigest(resolved.episodes, stepCount)) !==
        rendition.scope.rasterStepDigests[completedIndex]
    )
      return null;
    visibleDrawingPrograms = resolved.episodes;
    if (resolved.imageRefs.size)
      authorizedDrawingPrograms = input.projectImageRefs(resolved.imageRefs);
  } else if (
    renderInput.delivery.some(whiteboardProgramHasRaster) ||
    (await whiteboardEvidenceDeliveryDigest(renderInput.delivery)) !==
      rendition.scope.deliveryDigest
  ) {
    return null;
  }
  for (const [index, { id }] of visibleEpisodes.entries()) {
    const expected = visibleDrawingPrograms[index]?.program;
    const authorized = authorizedDrawingPrograms.get(id);
    if (!expected || authorized?.episodeId !== expected.episodeId) return null;
    const actual = id === scene.id ? authorized.steps.slice(0, stepCount) : authorized.steps;
    const expectedDrawing = visibleDrawing(expected.steps);
    if (
      !expectedDrawing ||
      canonicalJson(expectedDrawing) !== canonicalJson(visibleDrawing(actual))
    )
      return null;
  }

  const proof = { tenantId: grant.tenantId, versionId: grant.versionId, stageId: grant.stageId };
  const review = await readStageReview(pool, proof);
  const digest = whiteboardDerivedRenditionDigest(rendition);
  if (
    !review ||
    (review.status !== 'passed' && review.status !== 'fixed') ||
    review.reviewedStageRev !== stageRevision ||
    !digest ||
    !review.reviewBaseline?.renditionDigests?.includes(digest) ||
    (await isReviewStaleOn(pool, review, stageRevision, version))
  )
    return null;
  const still = selectWhiteboardDerivedRendition(rendition, {
    scope: rendition.scope,
    reviewedRenditionDigest: digest,
    authorizedStepIds: current.steps.map(({ id }) => id),
    lastCompletedStepId: observed.stepId,
    heldStepId: position.firstHeldStepId,
  });
  if (still?.stepId !== observed.stepId) return null;
  const capture = (await readRenditionCapture(rendition))?.find(
    ({ stepId }) => stepId === still.stepId,
  );
  if (!capture) return null;

  const latestSentence = sentenceCheckpoint
    ? await readLearnerNativeSentenceCheckpoint(grant, scope)
    : null;
  const latest = sentenceCheckpoint
    ? latestSentence
    : await readLearnerNativeStepCheckpoint(grant, scope);
  const latestPosition = latest?.nativeEpisode;
  if (
    latest?.currentSceneId !== scene.id ||
    latestPosition?.stageRevision !== stageRevision ||
    latestPosition.programDigest !== observed.programDigest ||
    latestPosition.episodeId !== observed.episodeId ||
    latestPosition.lastVisibleStepId !== position.lastVisibleStepId ||
    (sentenceCheckpoint &&
      (latestSentence?.nativeEpisode.lastVisibleSentenceId !==
        sentenceCheckpoint.cursor.lastVisibleSentenceId ||
        latestSentence?.nativeEpisode.activeHoldActionId !==
          sentenceCheckpoint.cursor.activeHoldActionId ||
        latestSentence?.nativeEpisode.cursorVersion !== sentenceCheckpoint.version)) ||
    latest.previousSceneIds.length !== input.previousSceneIds.length ||
    latest.previousSceneIds.some((id, index) => id !== input.previousSceneIds[index]) ||
    (await readStageFreshnessManifest(grant.stageId, pool)).rev !== stageRevision
  )
    return null;
  const currentReview = await readStageReview(pool, proof);
  if (
    currentReview?.id !== review.id ||
    currentReview.status !== review.status ||
    currentReview.reviewedStageRev !== stageRevision ||
    currentReview.reviewedStageDigest !== review.reviewedStageDigest ||
    !currentReview.reviewBaseline?.renditionDigests?.includes(digest)
  )
    return null;
  return capture;
}
