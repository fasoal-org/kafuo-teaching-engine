import {
  isWhiteboardRuntimeDigest,
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { readGrantLearnerKeyCookie } from '@/lib/persistence/grant-session';
import {
  CLIENT_CAPABILITIES_HEADER,
  TE_WEB_DOCUMENT_CAPABILITIES,
} from '@/lib/playback/attempt-hold';
import type { WhiteboardWebRuntimeArtifact } from '@/lib/playback/whiteboard-episode-bridge';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  WHITEBOARD_BAND_HEIGHT,
  WHITEBOARD_MAX_BANDS,
  WHITEBOARD_MAX_CAPTURE_HEIGHT,
  WHITEBOARD_PDF_QUERY,
  type WhiteboardPdfExport,
  type WhiteboardPdfStepCapture,
} from './whiteboard-pdf-contract';

export type WhiteboardPdfCapture = (
  artifact: WhiteboardWebRuntimeArtifact,
  source: WhiteboardPdfExport,
  signal: AbortSignal,
) => Promise<readonly WhiteboardPdfStepCapture[]>;

export interface WhiteboardPdfSession {
  readonly stageId: string;
  readonly sceneId: string;
  readonly episodeId?: string;
  readonly stepId?: string;
  readonly learnerKey: string;
  readonly artifact: WhiteboardWebRuntimeArtifact;
}

interface DownloadPorts {
  readonly fetch?: typeof fetch;
  readonly readLearnerKey?: () => string | null;
  readonly save?: (pdf: Uint8Array) => void;
}

const MAX_BASE64_BYTES = 32 * 1024 * 1024;
const PAGE_WIDTH = 842;
const PAGE_HEIGHT = 595;
const PAGE_MARGIN = 24;

function readWhiteboardPdfSource(
  value: unknown,
  session: WhiteboardPdfSession,
): WhiteboardPdfExport | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Partial<WhiteboardPdfExport>;
  if (
    source.formatVersion !== 1 ||
    source.stageId !== session.stageId ||
    source.sceneId !== session.sceneId ||
    (session.episodeId !== undefined && source.episodeId !== session.episodeId) ||
    source.runtimeSha256 !== session.artifact.sha256 ||
    !isWhiteboardRuntimeDigest(source.exportDigest) ||
    !Array.isArray(source.episodes)
  )
    return null;

  const load = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', { episodes: source.episodes }),
  );
  if (load?.kind !== 'load') return null;
  const target = load.episodes.at(-1);
  const stepIds = target?.program.steps.map(({ id }) => id) ?? [];
  if (
    !target ||
    target.episodeId !== source.episodeId ||
    !stepIds.length ||
    (session.stepId !== undefined && stepIds.at(-1) !== session.stepId) ||
    !Array.isArray(source.stepIds) ||
    source.stepIds.length !== stepIds.length ||
    stepIds.some((id, index) => id !== source.stepIds?.[index]) ||
    load.episodes.some(
      ({ program, timeline }) =>
        timeline !== undefined ||
        program.steps.some(({ ops }) => ops.some(({ op }) => op === 'widget' || op === 'image')),
    )
  )
    return null;
  return {
    formatVersion: 1,
    stageId: session.stageId,
    sceneId: session.sceneId,
    episodeId: target.episodeId,
    runtimeSha256: session.artifact.sha256,
    exportDigest: source.exportDigest,
    stepIds,
    episodes: load.episodes,
  };
}

/** Check the PNG header before opening it in the decoder. Bounded dimensions limit decoded size. */
function decodeBand(base64: string, width: number, height: number): Uint8Array {
  if (base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error('Invalid Whiteboard snapshot');
  }
  const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  if (
    bytes.length < 33 ||
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 ||
    header.getUint32(12) !== 0x49484452 ||
    header.getUint32(16) !== width ||
    header.getUint32(20) !== height
  )
    throw new Error('Invalid Whiteboard snapshot');
  return bytes;
}

/** A page per contiguous band keeps all of a tall board legible, in authored step order. */
export async function packWhiteboardPdf(
  stepIds: readonly string[],
  captures: readonly WhiteboardPdfStepCapture[],
  signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  if (!stepIds.length || captures.length !== stepIds.length) {
    throw new Error('Incomplete Whiteboard snapshots');
  }
  const width = captures[0]?.bands[0]?.width;
  if (width === undefined || !Number.isInteger(width) || width < 1 || width > 1_600) {
    throw new Error('Invalid Whiteboard snapshot width');
  }

  let bandCount = 0;
  let encodedBytes = 0;
  let maxBandHeight = 0;
  for (const [index, step] of captures.entries()) {
    if (
      step.stepId !== stepIds[index] ||
      !step.bands.length ||
      step.boardHeight > WHITEBOARD_MAX_CAPTURE_HEIGHT
    )
      throw new Error('Invalid Whiteboard step snapshot');
    let top = 0;
    for (const band of step.bands) {
      bandCount++;
      encodedBytes += band.pngBase64.length;
      if (
        band.width !== width ||
        band.top !== top ||
        !Number.isInteger(band.height) ||
        band.height < 1 ||
        band.height > WHITEBOARD_BAND_HEIGHT ||
        bandCount > WHITEBOARD_MAX_BANDS ||
        encodedBytes > MAX_BASE64_BYTES
      )
        throw new Error('Invalid Whiteboard snapshot band');
      top += band.height;
      maxBandHeight = Math.max(maxBandHeight, band.height);
    }
    if (step.boardHeight !== top) throw new Error('Incomplete Whiteboard snapshot bands');
  }

  const { PDFDocument } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const scale = Math.min(
    (PAGE_WIDTH - 2 * PAGE_MARGIN) / width,
    (PAGE_HEIGHT - 2 * PAGE_MARGIN) / maxBandHeight,
  );
  for (const { bands } of captures) {
    for (const band of bands) {
      signal?.throwIfAborted();
      const image = await pdf.embedPng(decodeBand(band.pngBase64, width, band.height));
      const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      page.drawImage(image, {
        x: (PAGE_WIDTH - width * scale) / 2,
        y: PAGE_HEIGHT - PAGE_MARGIN - band.height * scale,
        width: width * scale,
        height: band.height * scale,
      });
    }
  }
  return pdf.save();
}

function saveWhiteboardPdf(bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'whiteboard.pdf';
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

/** Capture the frozen scope, then obtain a fresh signed authorization immediately before saving. */
export async function downloadWhiteboardPdf(
  session: WhiteboardPdfSession,
  capture: WhiteboardPdfCapture,
  signal: AbortSignal,
  ports: DownloadPorts = {},
): Promise<boolean> {
  const readLearnerKey = ports.readLearnerKey ?? readGrantLearnerKeyCookie;
  const stillCurrent = () => !signal.aborted && readLearnerKey() === session.learnerKey;

  try {
    if (
      !session.learnerKey ||
      !isWhiteboardRuntimeDigest(session.artifact.sha256) ||
      !stillCurrent()
    )
      return false;
    const route = `/api/persistence/documents/${encodeURIComponent(session.stageId)}/scenes/${encodeURIComponent(session.sceneId)}?${WHITEBOARD_PDF_QUERY}=1`;
    const readSource = async () => {
      const response = await (ports.fetch ?? fetch)(route, {
        headers: {
          'x-learner-key': session.learnerKey,
          [CLIENT_CAPABILITIES_HEADER]: [
            TE_WEB_DOCUMENT_CAPABILITIES,
            WHITEBOARD_EPISODE_CAPABILITY,
            whiteboardRuntimeCapability(session.artifact.sha256),
          ].join(','),
        },
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      });
      return response.ok ? readWhiteboardPdfSource(await response.json(), session) : null;
    };

    const source = await readSource();
    if (!source || !stillCurrent()) return false;
    const captures = await capture(session.artifact, source, signal);
    if (!stillCurrent()) return false;
    const bytes = await packWhiteboardPdf(source.stepIds, captures, signal);
    if (!stillCurrent()) return false;
    const fresh = await readSource();
    if (fresh?.exportDigest !== source.exportDigest || !stillCurrent()) return false;
    (ports.save ?? saveWhiteboardPdf)(bytes);
    return true;
  } catch {
    return false;
  }
}
