import type { WhiteboardBridgeOp } from '../host-protocol';
import type { WhiteboardExtensionDrawing, WhiteboardRasterMime } from './types';

const MAX_RASTER_BYTES = 5 * 1024 * 1024;

export function whiteboardRasterSignature(mime: WhiteboardRasterMime, bytes: Uint8Array): boolean {
  if (mime === 'image/png') {
    return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte);
  }
  if (mime === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return (
    mime === 'image/webp' &&
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  );
}

export function drawWhiteboardImage(
  op: Extract<WhiteboardBridgeOp, { op: 'image' }>,
  drawing: WhiteboardExtensionDrawing,
): void {
  const raster = drawing.raster?.(op.src);
  if (
    !raster ||
    !(raster.bytes instanceof Uint8Array) ||
    raster.bytes.length > MAX_RASTER_BYTES ||
    !whiteboardRasterSignature(raster.mime, raster.bytes)
  ) {
    throw new Error(`No authorized raster for ${op.id}`);
  }
  const image = drawing.group.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'image');
  image.setAttribute('x', String(op.x));
  image.setAttribute('y', String(op.y));
  image.setAttribute('width', String(op.w));
  image.setAttribute('height', String(op.h));
  if (op.alt) {
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', op.alt);
  }
  let data = '';
  for (let offset = 0; offset < raster.bytes.length; offset += 8192) {
    data += String.fromCharCode(...raster.bytes.subarray(offset, offset + 8192));
  }
  image.setAttribute('href', `data:${raster.mime};base64,${btoa(data)}`);
  drawing.group.append(image);
  drawing.reveal(image, 300);
}
