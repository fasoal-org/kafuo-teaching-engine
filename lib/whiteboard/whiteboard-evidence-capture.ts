import { sha256Canonical } from '@/lib/whiteboard/runtime/validate';
import {
  type WhiteboardBridgeEpisode,
  type WhiteboardRuntimeMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export const WHITEBOARD_EVIDENCE_CONTENT_TYPE = 'application/vnd.kafuo.whiteboard-evidence+json';
export const MAX_WHITEBOARD_EVIDENCE_BYTES = 256 * 1024;

export type WhiteboardEvidenceReply = Extract<WhiteboardRuntimeMessage, { kind: 'evidence' }>;

export interface WhiteboardEvidenceCaptureBody {
  readonly stageRev: number;
  readonly sceneRev: number;
  readonly runtimeSha256: string;
  readonly deliveryDigest: string;
  readonly evidence: WhiteboardEvidenceReply;
}

/** RT03 replay measures the delivered programs. The media timeline is not an input. */
export function whiteboardEvidenceDeliveryDigest(episodes: readonly WhiteboardBridgeEpisode[]) {
  return sha256Canonical(episodes.map(({ episodeId, program }) => ({ episodeId, program })));
}
