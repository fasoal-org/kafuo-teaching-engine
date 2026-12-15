import {
  acknowledgeSceneEvidence,
  markUnconfirmedEvidence,
  readSceneRevResult,
  SCENE_REVS_RESULT_HEADER,
} from '@/lib/persistence/scene-revision-registry';
import {
  compactBoardEvidence,
  MAX_WHITEBOARD_EVIDENCE_BYTES,
  MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES,
  WHITEBOARD_EVIDENCE_CONTENT_TYPE,
  whiteboardEvidenceDeliveryDigest,
  type WhiteboardEvidenceCaptureBody,
  type WhiteboardEvidenceReply,
} from '@/lib/whiteboard/whiteboard-evidence-capture';
import {
  captureWhiteboardRendition,
  WhiteboardCaptureError,
} from '@/lib/whiteboard/whiteboard-pdf-capture';
import { pendingStageWrite, queueStageWrite } from './stage-write-queue';
import type { WhiteboardWebRuntimeArtifact } from '@/lib/playback/whiteboard-episode-bridge';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export interface WhiteboardEvidenceScope {
  readonly stageId: string;
  readonly sceneId: string;
  readonly stageRev: number;
  readonly sceneRev: number;
}

// A successful evidence-only write changes both revisions, but not the audio or
// drawing. Keep the original capture key stable, scoped to this preview instance.
const acknowledged = new WeakMap<WhiteboardEvidenceScope, WhiteboardEvidenceScope>();
// A PUT also advances the stage revision consumed by every other scene. Only
// active author previews and captures still in progress follow these writes.

type EvidenceListener = (from: WhiteboardEvidenceScope, saved?: WhiteboardEvidenceScope) => void;
const listeners = new Map<string, Set<EvidenceListener>>();

export function observeStageEvidence(stageId: string, listener: EvidenceListener) {
  const active = listeners.get(stageId) ?? new Set<EvidenceListener>();
  listeners.set(stageId, active);
  active.add(listener);
  return () => {
    active.delete(listener);
    if (!active.size && listeners.get(stageId) === active) listeners.delete(stageId);
  };
}

export function trackAuthorEvidenceScope(scope: WhiteboardEvidenceScope, refresh?: () => void) {
  return observeStageEvidence(scope.stageId, (from, saved) => {
    const current = playbackEvidenceScope(scope);
    if (current.stageRev !== from.stageRev) return;
    const sameScene = current.sceneId === from.sceneId;
    if (sameScene && current.sceneRev !== from.sceneRev) return;
    if (!saved) {
      // A lost reply cannot certify a newer revision. Re-read the other
      // preview from scratch while leaving this capture's retry visible.
      if (current !== from) refresh?.();
      return;
    }
    acknowledged.set(scope, {
      ...current,
      stageRev: saved.stageRev,
      sceneRev: sameScene ? saved.sceneRev : current.sceneRev,
    });
  });
}

export function playbackEvidenceScope(scope: WhiteboardEvidenceScope) {
  return acknowledged.get(scope) ?? scope;
}

export async function afterEvidenceWrite(scope: WhiteboardEvidenceScope) {
  await pendingStageWrite(scope.stageId);
  return playbackEvidenceScope(scope);
}

async function putEvidence(scope: WhiteboardEvidenceScope, body: string) {
  const { stageId, sceneId, stageRev, sceneRev } = scope;
  const path = `/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch('/api/persistence' + path, {
      method: 'PUT',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': WHITEBOARD_EVIDENCE_CONTENT_TYPE },
      body,
    });
    if (!response.ok) throw new Error('Whiteboard evidence write failed');
    const saved = await response.json();
    // The server either kept identical evidence or updated exactly this scene.
    if (
      !Number.isSafeInteger(saved?.stageRev) ||
      !Number.isSafeInteger(saved?.sceneRev) ||
      !(
        (saved.stageRev === stageRev && saved.sceneRev === sceneRev) ||
        (saved.stageRev === stageRev + 1 && saved.sceneRev === sceneRev + 1)
      )
    )
      throw new Error('Invalid whiteboard evidence revisions');
    const header = response.headers.get(SCENE_REVS_RESULT_HEADER);
    if (header !== null && readSceneRevResult(header, sceneId) !== saved.sceneRev)
      throw new Error('Inconsistent evidence acknowledgement');
    acknowledgeSceneEvidence(stageId, sceneId, sceneRev, saved.sceneRev);
    return { ...scope, stageRev: saved.stageRev, sceneRev: saved.sceneRev };
  } finally {
    clearTimeout(timeout);
  }
}

// Only the transport may carry same-slot references. The server expands them
// before constructing the validated WhiteboardEvidenceCaptureBody.
type EvidenceWireBody = Omit<WhiteboardEvidenceCaptureBody, 'evidence'> & {
  readonly evidence: WhiteboardEvidenceReply | ReturnType<typeof compactBoardEvidence>;
};

async function prepareCapture(
  scope: WhiteboardEvidenceScope,
  artifact: WhiteboardWebRuntimeArtifact,
  episodes: readonly WhiteboardBridgeEpisode[],
  evidence: WhiteboardEvidenceReply,
): Promise<EvidenceWireBody> {
  const { stageRev, sceneRev } = scope;
  const { sha256: runtimeSha256 } = artifact;
  const capture: WhiteboardEvidenceCaptureBody = {
    stageRev,
    sceneRev,
    runtimeSha256,
    evidence,
    deliveryDigest: await whiteboardEvidenceDeliveryDigest(episodes),
  };
  const encoder = new TextEncoder();
  const wire =
    encoder.encode(JSON.stringify(capture)).byteLength > MAX_WHITEBOARD_EVIDENCE_BYTES
      ? { ...capture, evidence: compactBoardEvidence(evidence) }
      : capture;
  const evidenceBody = JSON.stringify(wire);
  if (encoder.encode(evidenceBody).byteLength > MAX_WHITEBOARD_EVIDENCE_BYTES)
    throw new Error('Whiteboard evidence exceeds the capture limit');
  const target = episodes.at(-1);
  if (target?.episodeId === evidence.episodeId) {
    try {
      const rendition = await captureWhiteboardRendition(
        artifact,
        {
          formatVersion: 1,
          runtimeSha256,
          episodeId: target.episodeId,
          stepIds: target.program.steps.map(({ id }) => id),
          episodes,
        },
        new AbortController().signal,
        MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES,
      );
      if (
        encoder.encode(JSON.stringify(rendition)).byteLength <=
        MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES
      )
        return { ...wire, rendition };
      throw new WhiteboardCaptureError('byte_limit');
    } catch (error) {
      // A still is optional. Never log the content, image data or exception text.
      console.warn(
        JSON.stringify({
          event: 'whiteboard_rendition_skipped',
          reason: error instanceof WhiteboardCaptureError ? error.reason : 'unavailable',
          steps: target.program.steps.length,
        }),
      );
    }
  }
  return wire;
}

async function saveAfterPreviousWrite(scope: WhiteboardEvidenceScope, capture: EvidenceWireBody) {
  const { stageId } = scope;
  const current = playbackEvidenceScope(scope);
  const { stageRev, sceneRev } = current;
  const body = JSON.stringify({ ...capture, stageRev, sceneRev });
  let saved: WhiteboardEvidenceScope | undefined;
  try {
    saved = await putEvidence(current, body);
  } finally {
    if (!saved) markUnconfirmedEvidence(stageId, current.sceneId);
    if (saved?.stageRev !== stageRev) {
      for (const notify of [...(listeners.get(stageId) ?? [])]) notify(current, saved);
    }
  }
}

/** Called only by the trusted authoring preview, never by the sandboxed runtime. */
export async function postWhiteboardEvidence(
  scope: WhiteboardEvidenceScope,
  artifact: WhiteboardWebRuntimeArtifact,
  episodes: readonly WhiteboardBridgeEpisode[],
  evidence: WhiteboardEvidenceReply,
): Promise<void> {
  const { stageId } = scope;
  let invalidated = false;
  const release = trackAuthorEvidenceScope(scope, () => {
    invalidated = true;
  });
  try {
    // Still capture can be slow. Only serialize the actual writes.
    const capture = await prepareCapture(scope, artifact, episodes, evidence);
    await queueStageWrite(stageId, async () => {
      if (invalidated) throw new Error('Refresh the preview before saving evidence');
      await saveAfterPreviousWrite(scope, capture);
    });
  } finally {
    release();
  }
}
