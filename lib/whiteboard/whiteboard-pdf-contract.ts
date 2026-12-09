import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export const WHITEBOARD_PDF_QUERY = 'whiteboardPdf';

/** Fresh signed scene projection. Earlier episodes are replay context, not export pages. */
export interface WhiteboardPdfExport {
  readonly formatVersion: 1;
  readonly stageId: string;
  readonly sceneId: string;
  readonly episodeId: string;
  readonly runtimeSha256: string;
  readonly exportDigest: string;
  readonly stepIds: readonly string[];
  readonly episodes: readonly WhiteboardBridgeEpisode[];
}

export interface WhiteboardPdfBand {
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** The PNG payload, base64 encoded without a data URL prefix. */
  readonly pngBase64: string;
}

export interface WhiteboardPdfStepCapture {
  readonly stepId: string;
  readonly boardHeight: number;
  readonly bands: readonly WhiteboardPdfBand[];
}
