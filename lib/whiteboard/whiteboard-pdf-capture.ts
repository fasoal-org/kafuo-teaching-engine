import { verifyWhiteboardRuntimeArtifact } from '@/components/scene-renderers/WhiteboardRuntimeHost';
import type { WhiteboardWebRuntimeArtifact } from '@/lib/playback/whiteboard-episode-bridge';
import {
  WHITEBOARD_BAND_HEIGHT,
  WHITEBOARD_MAX_BANDS,
  WHITEBOARD_MAX_CAPTURE_HEIGHT,
  type WhiteboardPdfBand,
  type WhiteboardPdfExport,
  type WhiteboardPdfStepCapture,
} from '@/lib/whiteboard/whiteboard-pdf-contract';
import { whiteboardRenditionWidget } from '@/lib/whiteboard/whiteboard-rendition-widget';
import {
  decodeWhiteboardRasterBytes,
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { whiteboardRasterSignature } from '@/packages/@openmaic/whiteboard-runtime/src/ext/image';

const CAPTURE = {
  channel: 'kafuo-whiteboard-pdf',
  width: 1600,
  bandHeight: WHITEBOARD_BAND_HEIGHT,
  boardHeight: WHITEBOARD_MAX_CAPTURE_HEIGHT,
  maxBands: WHITEBOARD_MAX_BANDS,
  maxEncodedBytes: 32 * 1024 * 1024,
};

export class WhiteboardCaptureError extends Error {
  constructor(readonly reason: 'band_limit' | 'byte_limit' | 'timeout' | 'unavailable') {
    super('Whiteboard capture unavailable');
  }
}

interface CaptureRequest {
  channel: string;
  kind: 'capture';
  requestId: string;
  load: Extract<WhiteboardHostMessage, { kind: 'load' }>;
  stepIds: readonly string[];
}

// Runs only inside the export frame, after the verified runtime has installed its bridge.
// Keep the adapter self-contained so canonical playback bytes and the Flutter mirror stay intact.
function installPdfCapture(limits: typeof CAPTURE): void {
  const frame = window as unknown as Window & {
    __wb: {
      stepTo(stepCount: number): Promise<{ atStep: number; midStep: boolean }>;
      getBoardHeight(): number;
    };
    __kafuoWhiteboardReceive(message: WhiteboardHostMessage): Promise<void>;
    KafuoWhiteboard: { postMessage(message: string): void };
  };

  async function rasterize(svg: SVGSVGElement, top: number, height: number): Promise<string> {
    svg.setAttribute('viewBox', '0 ' + top + ' ' + limits.width + ' ' + height);
    svg.setAttribute('height', String(height));
    const image = new Image();
    image.src =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = limits.width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Rasterizer unavailable');
    context.fillStyle = '#fbfbfa';
    context.fillRect(0, 0, limits.width, height);
    context.drawImage(image, 0, 0);
    const png = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    if (!png.startsWith('data:image/png;base64,')) throw new Error('PNG capture failed');
    return png.slice('data:image/png;base64,'.length);
  }

  function cloneBoard(fontCss: string): SVGSVGElement {
    const board = document.querySelector<SVGSVGElement>('#board');
    const painted = board?.querySelector('#layer');
    const defs = board?.querySelector('#defs');
    if (!board || !painted || !defs) throw new Error('Whiteboard not rendered');
    const svg = board.cloneNode(false) as SVGSVGElement;
    const copied = painted.cloneNode(true) as SVGGElement;
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = fontCss;
    svg.setAttribute('width', String(limits.width));
    svg.append(style, defs.cloneNode(true), copied);

    // MathML lives in XHTML inside the SVG. Inherit the model's typography before detaching it.
    const liveMath = painted.querySelectorAll('foreignObject > div');
    copied.querySelectorAll<HTMLElement>('foreignObject > div').forEach((node, index) => {
      const computed = getComputedStyle(liveMath[index]!);
      node.style.fontFamily = computed.fontFamily;
      node.style.lineHeight = computed.lineHeight;
    });
    return svg;
  }

  async function takeCaptures(request: CaptureRequest): Promise<WhiteboardPdfStepCapture[]> {
    let loadedIds: string[] | undefined;
    let failed = false;
    frame.KafuoWhiteboard = {
      postMessage(raw) {
        const message = JSON.parse(raw) as WhiteboardRuntimeMessage;
        if (message.kind === 'loaded') loadedIds = message.episodeIds;
        if (message.kind === 'error') failed = true;
      },
    };
    await frame.__kafuoWhiteboardReceive(request.load);
    if (
      failed ||
      loadedIds?.length !== request.load.episodes.length ||
      !request.load.episodes.every(({ episodeId }, index) => loadedIds?.[index] === episodeId)
    ) {
      throw new Error('Authorized program did not load');
    }
    await document.fonts.ready;
    const fontCss = Array.from(document.querySelectorAll('style')).find((style) =>
      style.textContent?.startsWith('@font-face{font-family:"Playpen Sans Arabic"'),
    )?.textContent;
    if (!fontCss) throw new Error('Raster font unavailable');

    const captures: WhiteboardPdfStepCapture[] = [];
    const contextSteps = request.load.episodes
      .slice(0, -1)
      .reduce((count, episode) => count + episode.program.steps.length, 0);
    let bandsTaken = 0;
    let encodedBytes = 0;
    for (const [index, stepId] of request.stepIds.entries()) {
      const target = contextSteps + index + 1;
      const state = await frame.__wb.stepTo(target);
      const boardHeight = Math.ceil(frame.__wb.getBoardHeight());
      if (
        state.atStep !== target ||
        state.midStep ||
        failed ||
        !Number.isFinite(boardHeight) ||
        boardHeight <= 0
      )
        throw new Error('Step capture unavailable');
      const remainingSteps = request.stepIds.length - index - 1;
      if (
        boardHeight > limits.boardHeight ||
        bandsTaken + Math.ceil(boardHeight / limits.bandHeight) + remainingSteps > limits.maxBands
      )
        throw new Error('band_limit');
      const svg = cloneBoard(fontCss);
      const bands: WhiteboardPdfBand[] = [];
      for (let top = 0; top < boardHeight; top += limits.bandHeight) {
        bandsTaken++;
        const height = Math.min(limits.bandHeight, boardHeight - top);
        const pngBase64 = await rasterize(svg, top, height);
        encodedBytes += pngBase64.length;
        if (encodedBytes > limits.maxEncodedBytes) throw new Error('byte_limit');
        bands.push({ top, width: limits.width, height, pngBase64 });
      }
      captures.push({ stepId, boardHeight, bands });
    }
    return captures;
  }

  const receive = (event: MessageEvent<CaptureRequest>) => {
    const request = event.data;
    if (
      event.source !== parent ||
      request?.channel !== limits.channel ||
      request.kind !== 'capture'
    )
      return;
    window.removeEventListener('message', receive);
    const reply = { channel: limits.channel, requestId: request.requestId };
    const send = (data: unknown) =>
      parent.postMessage(data, event.origin === 'null' ? '*' : event.origin);
    void takeCaptures(request).then(
      (captures) => send({ ...reply, kind: 'captured', captures }),
      (error) => {
        const reason =
          error?.message === 'band_limit' || error?.message === 'byte_limit'
            ? error.message
            : 'unavailable';
        send({ ...reply, kind: 'failed', reason });
      },
    );
  };
  window.addEventListener('message', receive);
}

function validCaptures(
  value: unknown,
  stepIds: readonly string[],
  maxEncodedBytes: number,
): value is WhiteboardPdfStepCapture[] {
  if (!Array.isArray(value) || value.length !== stepIds.length) return false;
  let totalBands = 0;
  let encodedBytes = 0;
  return value.every((step, index) => {
    if (
      step?.stepId !== stepIds[index] ||
      !Number.isInteger(step.boardHeight) ||
      step.boardHeight <= 0 ||
      step.boardHeight > CAPTURE.boardHeight ||
      !Array.isArray(step.bands) ||
      !step.bands.length
    )
      return false;
    let bottom = 0;
    for (const band of step.bands) {
      if (
        band?.top !== bottom ||
        band.width !== CAPTURE.width ||
        !Number.isInteger(band.height) ||
        band.height <= 0 ||
        band.height > CAPTURE.bandHeight ||
        typeof band.pngBase64 !== 'string' ||
        !band.pngBase64.startsWith('iVBORw0KGgo')
      )
        return false;
      bottom += band.height;
      totalBands++;
      encodedBytes += band.pngBase64.length;
      if (totalBands > CAPTURE.maxBands || encodedBytes > maxEncodedBytes) return false;
    }
    return bottom === step.boardHeight;
  });
}

type CaptureSource = Pick<
  WhiteboardPdfExport,
  'formatVersion' | 'runtimeSha256' | 'episodeId' | 'stepIds' | 'episodes'
>;

export function captureWhiteboardPdf(
  artifact: WhiteboardWebRuntimeArtifact,
  source: CaptureSource,
  signal: AbortSignal,
): Promise<readonly WhiteboardPdfStepCapture[]> {
  return captureWhiteboardSteps(artifact, source, signal, CAPTURE.maxEncodedBytes, false);
}

/** Capture the authorized author snapshot, including exact, inline source rasters. */
export function captureWhiteboardRendition(
  artifact: WhiteboardWebRuntimeArtifact,
  source: CaptureSource,
  signal: AbortSignal,
  maxEncodedBytes: number,
): Promise<readonly WhiteboardPdfStepCapture[]> {
  return captureWhiteboardSteps(artifact, source, signal, maxEncodedBytes, true);
}

async function captureWhiteboardSteps(
  artifact: WhiteboardWebRuntimeArtifact,
  source: CaptureSource,
  signal: AbortSignal,
  maxEncodedBytes: number,
  allowRenditionAssets: boolean,
): Promise<readonly WhiteboardPdfStepCapture[]> {
  signal.throwIfAborted();
  if (source.stepIds.length > CAPTURE.maxBands) throw new WhiteboardCaptureError('band_limit');
  if (!Number.isSafeInteger(maxEncodedBytes) || maxEncodedBytes < 1)
    throw new WhiteboardCaptureError('byte_limit');
  const load = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', { episodes: [...source.episodes] }),
  );
  const active = load?.kind === 'load' ? load.episodes.at(-1) : undefined;
  if (
    load?.kind !== 'load' ||
    source.formatVersion !== 1 ||
    source.runtimeSha256 !== artifact.sha256 ||
    active?.episodeId !== source.episodeId ||
    !source.stepIds.length ||
    active.program.steps.length !== source.stepIds.length ||
    !active.program.steps.every(({ id }, index) => id === source.stepIds[index]) ||
    load.episodes.some(({ program, rasters }) =>
      program.steps.some(({ ops }) =>
        ops.some(
          (op) =>
            (op.op === 'widget' && (!allowRenditionAssets || !whiteboardRenditionWidget(op))) ||
            (op.op === 'image' &&
              (!allowRenditionAssets || !rasters?.some(({ ref }) => ref === op.src))),
        ),
      ),
    )
  )
    throw new Error('Invalid Whiteboard capture request');

  for (const episode of load.episodes) {
    for (const raster of episode.rasters ?? []) {
      const bytes = decodeWhiteboardRasterBytes(raster);
      if (!whiteboardRasterSignature(raster.mime, bytes)) throw new Error('Invalid capture raster');
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const checksum = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      if (checksum !== raster.sha256) throw new Error('Capture raster checksum mismatch');
    }
  }

  const verified = await verifyWhiteboardRuntimeArtifact(artifact);
  signal.throwIfAborted();
  const limits = {
    ...CAPTURE,
    maxEncodedBytes: Math.min(maxEncodedBytes, CAPTURE.maxEncodedBytes),
  };
  const script = '(' + installPdfCapture.toString() + ')(' + JSON.stringify(limits) + ');';
  const end = verified.lastIndexOf('</body>');
  if (end < 0 || /<\/script/i.test(script)) throw new Error('Invalid capture document');
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:1600px;height:900px;pointer-events:none;border:0';
  frame.srcdoc = verified.slice(0, end) + '<script>' + script + '</script>' + verified.slice(end);

  return new Promise((resolve, reject) => {
    const captureLoad = {
      ...load,
      episodes: load.episodes.map((episode) => ({
        ...episode,
        program: {
          ...episode.program,
          steps: episode.program.steps.map((step) => ({
            ...step,
            ops: step.ops.map((op) => (op.op === 'widget' ? whiteboardRenditionWidget(op)! : op)),
          })),
        },
      })),
    };
    const request: CaptureRequest = {
      channel: CAPTURE.channel,
      kind: 'capture',
      requestId: crypto.randomUUID(),
      load: captureLoad,
      stepIds: source.stepIds,
    };
    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      signal.removeEventListener('abort', onAbort);
      window.clearTimeout(timeout);
      frame.remove();
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    const onMessage = (event: MessageEvent) => {
      const reply = event.data;
      if (
        event.source !== frame.contentWindow ||
        event.origin !== 'null' ||
        reply?.channel !== CAPTURE.channel ||
        reply.requestId !== request.requestId
      )
        return;
      cleanup();
      if (
        reply.kind === 'captured' &&
        validCaptures(reply.captures, request.stepIds, limits.maxEncodedBytes)
      )
        resolve(reply.captures);
      else
        reject(
          new WhiteboardCaptureError(
            reply.reason === 'band_limit' || reply.reason === 'byte_limit'
              ? reply.reason
              : 'unavailable',
          ),
        );
    };
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new WhiteboardCaptureError('timeout'));
    }, 30000);
    window.addEventListener('message', onMessage);
    signal.addEventListener('abort', onAbort, { once: true });
    frame.addEventListener('load', () => frame.contentWindow?.postMessage(request, '*'), {
      once: true,
    });
    document.body.append(frame);
  });
}
