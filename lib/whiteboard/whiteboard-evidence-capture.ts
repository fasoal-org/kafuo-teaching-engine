import { sha256Canonical } from '@/lib/whiteboard/runtime/validate';
import type { WhiteboardPdfStepCapture } from '@/lib/whiteboard/whiteboard-pdf-contract';
import {
  type WhiteboardBridgeEpisode,
  type WhiteboardRuntimeMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export const WHITEBOARD_EVIDENCE_CONTENT_TYPE = 'application/vnd.kafuo.whiteboard-evidence+json';
export const MAX_WHITEBOARD_EVIDENCE_BYTES = 256 * 1024;
export const MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES = 2 * 1024 * 1024;

export type WhiteboardEvidenceReply = Extract<WhiteboardRuntimeMessage, { kind: 'evidence' }>;

export interface WhiteboardEvidenceCaptureBody {
  readonly stageRev: number;
  readonly sceneRev: number;
  readonly runtimeSha256: string;
  readonly deliveryDigest: string;
  readonly evidence: WhiteboardEvidenceReply;
  readonly rendition?: readonly WhiteboardPdfStepCapture[];
}

/** RT03 replay measures the delivered programs. The media timeline is not an input. */
export function whiteboardEvidenceDeliveryDigest(episodes: readonly WhiteboardBridgeEpisode[]) {
  return sha256Canonical(
    episodes.map(({ episodeId, program, rasters }) => ({
      episodeId,
      program,
      ...(rasters?.length && {
        rasters: rasters.map(({ ref, mime, sha256 }) => ({ ref, mime, sha256 })),
      }),
    })),
  );
}

/** Keep the wire budget. An unchanged object may refer only to the same
 * slot of the preceding snapshot, never to a different scene or revision. */
export function compactBoardEvidence(evidence: WhiteboardEvidenceReply) {
  let previous: string[] = [];
  const snapshots = evidence.snapshots.map(({ state, ...snapshot }) => {
    const keys = state.objects.map((object) => JSON.stringify(object));
    const objects = state.objects.map((object, i) => (keys[i] === previous[i] ? null : object));
    previous = keys;
    return { ...snapshot, state: { ...state, objects } };
  });
  return { ...evidence, snapshotEncoding: 'same-slot-v1', snapshots };
}
