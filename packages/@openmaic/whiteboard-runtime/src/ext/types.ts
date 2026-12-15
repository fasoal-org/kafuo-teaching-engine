import type { WhiteboardBridgeColor, WhiteboardBridgeTextAnchor } from '../host-protocol';

export type WhiteboardRasterMime = 'image/png' | 'image/jpeg' | 'image/webp';
export type WhiteboardRasterResolver = (
  ref: string,
) => { mime: WhiteboardRasterMime; bytes: Uint8Array; sha256?: string } | undefined;

export interface WhiteboardInkBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WhiteboardExtensionDrawing {
  group: SVGGElement;
  color: string;
  raster?: WhiteboardRasterResolver;
  boxOf(id: string): WhiteboardInkBox | undefined;
  write(
    text: string,
    x: number,
    y: number,
    size: number,
    anchor?: WhiteboardBridgeTextAnchor,
  ): SVGTextElement;
  stroke(path: string, width: number, options?: { arrow?: boolean | 'both'; dash?: boolean }): void;
  reveal(element: SVGGraphicsElement, durationMs: number): void;
}

export interface WhiteboardTransformSource {
  box: WhiteboardInkBox;
  id: string;
  groupId?: string;
  x?: number;
  y?: number;
  size?: number;
  color?: WhiteboardBridgeColor;
  anchor?: WhiteboardBridgeTextAnchor;
}
