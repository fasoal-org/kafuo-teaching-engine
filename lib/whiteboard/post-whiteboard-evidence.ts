import {
  applySceneRevsResult,
  SCENE_REVS_RESULT_HEADER,
} from '@/lib/persistence/scene-revision-registry';
import {
  MAX_WHITEBOARD_EVIDENCE_BYTES,
  MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES,
  WHITEBOARD_EVIDENCE_CONTENT_TYPE,
  whiteboardEvidenceDeliveryDigest,
  type WhiteboardEvidenceCaptureBody,
  type WhiteboardEvidenceReply,
} from '@/lib/whiteboard/whiteboard-evidence-capture';
import { captureWhiteboardRendition } from '@/lib/whiteboard/whiteboard-pdf-capture';
import type { WhiteboardWebRuntimeArtifact } from '@/lib/playback/whiteboard-episode-bridge';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export interface WhiteboardEvidenceScope {
  readonly stageId: string;
  readonly sceneId: string;
  readonly stageRev: number;
  readonly sceneRev: number;
}

/** Called only by the trusted authoring preview, never by the sandboxed runtime. */
export async function postWhiteboardEvidence(
  scope: WhiteboardEvidenceScope,
  artifact: WhiteboardWebRuntimeArtifact,
  episodes: readonly WhiteboardBridgeEpisode[],
  evidence: WhiteboardEvidenceReply,
): Promise<void> {
  const { stageId, sceneId, stageRev, sceneRev } = scope;
  const { sha256: runtimeSha256 } = artifact;
  const path = `/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
  const capture: WhiteboardEvidenceCaptureBody = {
    stageRev,
    sceneRev,
    runtimeSha256,
    evidence,
    deliveryDigest: await whiteboardEvidenceDeliveryDigest(episodes),
  };
  const encoder = new TextEncoder();
  const evidenceBody = JSON.stringify(capture);
  if (encoder.encode(evidenceBody).byteLength > MAX_WHITEBOARD_EVIDENCE_BYTES) return;
  const target = episodes.at(-1);
  let body = evidenceBody;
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
        body = JSON.stringify({ ...capture, rendition });
    } catch {
      // A preview without a qualified still still supplies its ordinary measured evidence.
    }
  }
  const response = await fetch('/api/persistence' + path, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': WHITEBOARD_EVIDENCE_CONTENT_TYPE },
    body,
  });
  if (response.ok)
    applySceneRevsResult('PUT', path, response.headers.get(SCENE_REVS_RESULT_HEADER));
}
