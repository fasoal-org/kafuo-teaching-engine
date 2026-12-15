import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

export const WHITEBOARD_PDF_QUERY = 'whiteboardPdf';

// Limit total raster work across all steps. One long step can use the same
// bounded number of bands as several shorter ones, without a separate cutoff.
export const WHITEBOARD_MAX_BANDS = 64;
export const WHITEBOARD_BAND_HEIGHT = 900;
export const WHITEBOARD_MAX_CAPTURE_HEIGHT = WHITEBOARD_MAX_BANDS * WHITEBOARD_BAND_HEIGHT;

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
