import {
  applySceneRevsResult,
  SCENE_REVS_RESULT_HEADER,
} from '@/lib/persistence/scene-revision-registry';
import {
  MAX_WHITEBOARD_EVIDENCE_BYTES,
  WHITEBOARD_EVIDENCE_CONTENT_TYPE,
  whiteboardEvidenceDeliveryDigest,
  type WhiteboardEvidenceCaptureBody,
  type WhiteboardEvidenceReply,
} from '@/lib/whiteboard/whiteboard-evidence-capture';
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
  runtimeSha256: string,
  episodes: readonly WhiteboardBridgeEpisode[],
  evidence: WhiteboardEvidenceReply,
): Promise<void> {
  const { stageId, sceneId, stageRev, sceneRev } = scope;
  const path = `/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
  const capture: WhiteboardEvidenceCaptureBody = {
    stageRev,
    sceneRev,
    runtimeSha256,
    evidence,
    deliveryDigest: await whiteboardEvidenceDeliveryDigest(episodes),
  };
  const body = JSON.stringify(capture);
  if (new TextEncoder().encode(body).byteLength > MAX_WHITEBOARD_EVIDENCE_BYTES) return;
  const response = await fetch('/api/persistence' + path, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': WHITEBOARD_EVIDENCE_CONTENT_TYPE },
    body,
  });
  if (response.ok)
    applySceneRevsResult('PUT', path, response.headers.get(SCENE_REVS_RESULT_HEADER));
}
