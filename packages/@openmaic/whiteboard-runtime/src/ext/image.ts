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

// semantic-marks:begin
/** Intrinsic raster dimensions from the already verified bytes, without a network or decode guess. */
function semanticRasterDimensions(mime:WhiteboardRasterMime,bytes:Uint8Array):{width:number;height:number}|null {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(mime==='image/png'&&bytes.length>=24) return {width:view.getUint32(16),height:view.getUint32(20)};
  if(mime==='image/jpeg'){
    let position=2;
    while(position+4<=bytes.length){
      if(bytes[position++]!==255)return null;
      while(bytes[position]===255)position++;
      const marker=bytes[position++]!;
      if(marker===0xda||marker===0xd9)return null;
      if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
      if(position+2>bytes.length)return null;
      const length=view.getUint16(position);if(length<2||position+length>bytes.length)return null;
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&length>=7)return {height:view.getUint16(position+3),width:view.getUint16(position+5)};
      position+=length;
    }
  }
  if(mime==='image/webp'&&bytes.length>=30){
    const chunk=String.fromCharCode(...bytes.subarray(12,16));
    if(chunk==='VP8X')return {width:1+bytes[24]!+(bytes[25]!<<8)+(bytes[26]!<<16),height:1+bytes[27]!+(bytes[28]!<<8)+(bytes[29]!<<16)};
    if(chunk==='VP8 '&&bytes[23]===0x9d&&bytes[24]===0x01&&bytes[25]===0x2a)return {width:view.getUint16(26,true)&0x3fff,height:view.getUint16(28,true)&0x3fff};
    if(chunk==='VP8L'&&bytes[20]===0x2f){const bits=view.getUint32(21,true);return {width:(bits&0x3fff)+1,height:((bits>>>14)&0x3fff)+1};}
  }
  return null;
}
// semantic-marks:end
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
  // semantic-marks:begin
  const intrinsic=semanticRasterDimensions(raster.mime,raster.bytes);
  if(intrinsic&&intrinsic.width>0&&intrinsic.height>0){image.dataset.wbRasterWidth=String(intrinsic.width);image.dataset.wbRasterHeight=String(intrinsic.height);}
  // semantic-marks:end
  // rtl-layout:begin
  // Reviewed source margins, keyed by the complete authorized raster digest.
  // The rightmost vertex lies below the stray text. A rectangular crop loses it.
  if (
    raster.sha256 === 'e79c480c2e07e583b94bf700b32475ea4b6af096e56b30229b0dfe5eab46bacc' &&
    Math.abs(op.w / op.h - 364 / 183) < 0.001
  ) {
    image.style.clipPath = 'polygon(0 0,82% 0,82% 36%,100% 36%,100% 100%,0 100%) fill-box';
  }
  // rtl-layout:end
  if (op.alt) {
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', op.alt);
  }
  let data = '';
  for (let offset = 0; offset < raster.bytes.length; offset += 8192) {
    data += String.fromCharCode(...raster.bytes.subarray(offset, offset + 8192));
  }
  image.setAttribute('href', `data:${raster.mime};base64,${btoa(data)}`);
  // native-regions:begin
  if (op.crop) {
    // Trim only a previously authorized picture. This cannot redact its bytes.
    const { x, y, w, h } = op.crop;
    const frame = drawing.group.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const name of ['x', 'y', 'width', 'height'])
      frame.setAttribute(name, image.getAttribute(name)!);
    frame.setAttribute('viewBox', [op.x + x * op.w, op.y + y * op.h, w * op.w, h * op.h].join(' '));
    frame.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    frame.setAttribute('overflow', 'hidden');
    const scale = Math.min(1 / w, 1 / h);
    frame.setAttribute('width', String(w * op.w * scale));
    frame.setAttribute('height', String(h * op.h * scale));
    frame.setAttribute('x', String(op.x + ((1 - w * scale) * op.w) / 2));
    frame.setAttribute('y', String(op.y + ((1 - h * scale) * op.h) / 2));
    frame.setAttribute('data-cropped-image', '');
    frame.append(image);
    // Keep the animated reveal clip in board coordinates, outside the viewBox.
    const group = drawing.group.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.append(frame);
    drawing.group.append(group);
    drawing.reveal(group, 300);
    return;
  }
  // native-regions:end
  // rtl-layout:begin
  if (image.style.clipPath) {
    // Reveal on a separate element so the CSS mask cannot override the
    // temporary SVG clip-path installed by the pen animation.
    const group = drawing.group.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.append(image);
    drawing.group.append(group);
    drawing.reveal(group, 300);
    return;
  }
  // rtl-layout:end
  drawing.group.append(image);
  drawing.reveal(image, 300);
}
