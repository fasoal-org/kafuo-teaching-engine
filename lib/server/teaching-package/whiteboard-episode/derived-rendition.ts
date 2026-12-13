import { createHash } from 'node:crypto';

const SHA256 = /^[0-9a-f]{64}$/;
const DELIVERY_DIGEST = /^sha256:[0-9a-f]{64}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface WhiteboardDerivedRenditionScope {
  readonly stageId: string;
  readonly stageRev: number;
  readonly sceneId: string;
  readonly sceneRev: number;
  readonly episodeId: string;
  readonly runtimeSha256: string;
  readonly inputDigest: string;
  readonly deliveryDigest: string;
  /** Binds the stills to the exact narration track and hold schedule the review read. */
  readonly narrationDigest: string;
  /** Per-step source-figure proof, scoped to pixels which can already be visible. */
  readonly rasterStepDigests?: readonly string[];
}

export interface WhiteboardDerivedRenditionBand {
  readonly top: number;
  readonly height: number;
  readonly pngSha256: string;
}

export interface WhiteboardDerivedRenditionStep {
  readonly stepId: string;
  readonly boardHeight: number;
  readonly bands: readonly WhiteboardDerivedRenditionBand[];
}

export interface WhiteboardDerivedRendition {
  readonly scope: WhiteboardDerivedRenditionScope;
  /** Step-end captures in authored order, with contiguous views of the rendered board. */
  readonly steps: readonly WhiteboardDerivedRenditionStep[];
}

export interface WhiteboardDerivedRenditionFence {
  readonly scope: WhiteboardDerivedRenditionScope;
  /** Digest from the current, accepted review of this same package revision. */
  readonly reviewedRenditionDigest: string;
  /** Exact prefix that the current delivery authority allows the host to see. */
  readonly authorizedStepIds: readonly string[];
  /** From the existing authorized playback progress, after the entire step completed. */
  readonly lastCompletedStepId: string | null;
  /** Step at or within which the current hold prevents another still from appearing. */
  readonly heldStepId: string | null;
}

function scopeIdentity(scope: WhiteboardDerivedRenditionScope) {
  return [
    scope.stageId,
    scope.stageRev,
    scope.sceneId,
    scope.sceneRev,
    scope.episodeId,
    scope.runtimeSha256,
    scope.inputDigest,
    scope.deliveryDigest,
    scope.narrationDigest,
    ...(scope.rasterStepDigests ? [scope.rasterStepDigests] : []),
  ];
}

function validRevision(revision: number) {
  return Number.isSafeInteger(revision) && revision >= 0;
}

/** Bind the exact reviewed media digests and coverage to the native capture input. */
export function whiteboardDerivedRenditionDigest(
  rendition: WhiteboardDerivedRendition,
): string | null {
  const { scope, steps } = rendition;
  if (
    !scope.stageId ||
    !scope.sceneId ||
    !scope.episodeId ||
    !validRevision(scope.stageRev) ||
    !validRevision(scope.sceneRev) ||
    !SHA256.test(scope.runtimeSha256) ||
    !SHA256.test(scope.inputDigest) ||
    !DELIVERY_DIGEST.test(scope.deliveryDigest) ||
    !SHA256.test(scope.narrationDigest) ||
    (scope.rasterStepDigests !== undefined &&
      (!Array.isArray(scope.rasterStepDigests) ||
        scope.rasterStepDigests.length !== steps.length ||
        scope.rasterStepDigests.some((digest) => !DELIVERY_DIGEST.test(digest)))) ||
    steps.length === 0
  )
    return null;

  const seen = new Set<string>();
  for (const { stepId, boardHeight, bands } of steps) {
    if (!stepId || seen.has(stepId) || !(boardHeight > 0) || !Number.isFinite(boardHeight))
      return null;

    seen.add(stepId);
    let bottom = 0;
    for (const { top, height, pngSha256 } of bands) {
      const next = top + height;
      if (top !== bottom || !Number.isFinite(next) || next <= top || !SHA256.test(pngSha256))
        return null;
      bottom = next;
    }
    if (bottom !== boardHeight) return null;
  }

  return createHash('sha256')
    .update(
      JSON.stringify([
        'whiteboard-step-end-rendition-v1',
        scopeIdentity(scope),
        steps.map(({ stepId, boardHeight, bands }) => [
          stepId,
          boardHeight,
          bands.map(({ top, height, pngSha256 }) => [top, height, pngSha256]),
        ]),
      ]),
    )
    .digest('hex');
}

/** Select the single still allowed by both the accepted review and current playback scope. */
export function selectWhiteboardDerivedRendition(
  rendition: WhiteboardDerivedRendition,
  fence: WhiteboardDerivedRenditionFence,
): WhiteboardDerivedRenditionStep | null {
  if (
    !fence.lastCompletedStepId ||
    !SHA256.test(fence.reviewedRenditionDigest) ||
    JSON.stringify(scopeIdentity(rendition.scope)) !== JSON.stringify(scopeIdentity(fence.scope)) ||
    whiteboardDerivedRenditionDigest(rendition) !== fence.reviewedRenditionDigest ||
    fence.authorizedStepIds.some((id, index) => id !== rendition.steps[index]?.stepId)
  )
    return null;

  const completed = fence.authorizedStepIds.indexOf(fence.lastCompletedStepId);
  if (completed < 0) return null;

  let latest = completed;
  if (fence.heldStepId !== null) {
    const held = rendition.steps.findIndex(({ stepId }) => stepId === fence.heldStepId);
    if (held < 0) return null;
    latest = Math.min(completed, held - 1);
  }
  const step = rendition.steps[latest];
  return step
    ? {
        stepId: step.stepId,
        boardHeight: step.boardHeight,
        bands: step.bands.map(({ top, height, pngSha256 }) => ({ top, height, pngSha256 })),
      }
    : null;
}

/** Match immutable PNG bytes read through the existing media authority to one reviewed band. */
export function whiteboardDerivedRenditionPngMatches(
  band: WhiteboardDerivedRenditionBand,
  bytes: Buffer,
): boolean {
  return (
    bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) &&
    createHash('sha256').update(bytes).digest('hex') === band.pngSha256
  );
}
