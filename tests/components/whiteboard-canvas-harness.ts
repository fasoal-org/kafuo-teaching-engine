/**
 * What the whiteboard canvas component tests share: a container of a fixed size, the
 * browser pieces jsdom does not have, and readers of what the canvas rendered.
 *
 * The canvas is mounted as the board component mounts it: with the lecture record of the
 * real canvas store. Each test file mocks `motion/react` and the screen element with the
 * probes read here (`data-motion-*`, `data-probe-*`), so a test sees what the canvas handed
 * to the animation library and to the element renderer.
 *
 * jsdom lays nothing out, so a position on screen is computed from the style values the
 * canvas wrote: the layer's `translate(…) scale(…)`, the offset of the content inside the
 * layer, and the element's own place.
 */
import { act, createElement, createRef, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PPTElement } from '@openmaic/dsl';

import {
  WhiteboardCanvas,
  type WhiteboardCanvasHandle,
} from '@/components/whiteboard/whiteboard-canvas';
import { openLectureBoard } from '@/lib/action/lecture-board';
import { useCanvasStore, type LectureBoardState } from '@/lib/store/canvas';

export interface FakeAnimation {
  keyframes: { transform: string }[];
  options: { duration: number; easing: string };
  cancelled: boolean;
}

/** The container's size, the motion preference, and what the canvas asked the browser for. */
export const env = {
  width: 1000,
  height: 562.5,
  reducedMotion: false,
  animations: [] as FakeAnimation[],
  observers: new Set<ResizeObserverCallback>(),
};

/** Installs the fixed container and the missing browser pieces. Call it once per file. */
export function installBrowser(): void {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => env.width,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => env.height,
  });
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(): void {
      env.observers.add(this.callback);
    }
    unobserve(): void {}
    disconnect(): void {
      env.observers.delete(this.callback);
    }
  } as unknown as typeof ResizeObserver;
  Element.prototype.animate = function animate(keyframes: unknown, options: unknown) {
    const animation: FakeAnimation = {
      keyframes: keyframes as FakeAnimation['keyframes'],
      options: options as FakeAnimation['options'],
      cancelled: false,
    };
    env.animations.push(animation);
    return {
      cancel: () => {
        animation.cancelled = true;
      },
    } as unknown as Animation;
  };
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion') && env.reducedMotion,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.hasPointerCapture = () => true;
}

/** Back to the default container, with nothing recorded and no board. */
export function resetBrowser(): void {
  env.width = 1000;
  env.height = 562.5;
  env.reducedMotion = false;
  env.animations.length = 0;
  env.observers.clear();
  document.body.innerHTML = '';
}

function Harness({
  handle,
  onModified,
  tutor,
}: {
  handle: RefObject<WhiteboardCanvasHandle | null>;
  onModified: (modified: boolean) => void;
  tutor: boolean;
}) {
  const board = useCanvasStore.use.lectureBoard();
  return createElement(WhiteboardCanvas, {
    ref: handle,
    whiteboard: board?.whiteboard,
    clearing: board?.clearing ?? false,
    onViewModifiedChange: onModified,
    // The tutor's board is drawn with no lecture record at all.
    ...(tutor ? {} : { lectureBoard: board }),
  });
}

export interface Mounted {
  container: HTMLElement;
  root: Root;
  handle: RefObject<WhiteboardCanvasHandle | null>;
  /** Every value the canvas reported to `onViewModifiedChange`, in order. */
  modified: boolean[];
}

export async function mountCanvas(options: { tutor?: boolean } = {}): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const handle = createRef<WhiteboardCanvasHandle>();
  const modified: boolean[] = [];
  const onModified = (value: boolean) => modified.push(value);
  await act(async () => {
    root.render(createElement(Harness, { handle, onModified, tutor: options.tutor === true }));
  });
  return { container, root, handle, modified };
}

/** The container becomes `width × height`, as the browser's resize observer reports it. */
export async function resizeContainer(width: number, height: number): Promise<void> {
  env.width = width;
  env.height = height;
  await act(async () => {
    for (const callback of env.observers) {
      callback([{ contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver);
    }
  });
}

const record = (): LectureBoardState => useCanvasStore.getState().lectureBoard!;

/** A lecture board of the expandable runtime: the record's runtime is set directly. */
export function openExpandableBoard(
  sceneId: string,
  state: Partial<Pick<LectureBoardState, 'extent' | 'view' | 'navigable'>> = {},
): void {
  openLectureBoard(sceneId);
  useCanvasStore.setState({ lectureBoard: { ...record(), runtime: 'expandable', ...state } });
}

// ==================== What the canvas rendered ====================

export const viewportOf = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('div[dir="ltr"]')!;

export const layerOf = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-board-layer]');

export const sheetOf = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-board-sheet]');

export interface Probe {
  id: string;
  /** The `elementIndex` the renderer was given. */
  index: number;
  /** The `animate` flag the renderer was given. */
  animate: boolean;
  /** The element the renderer was given. */
  info: PPTElement & { height?: number };
  /** What the wrapper handed to the animation library. */
  initial: unknown;
  motion: {
    opacity?: number;
    rotate?: number;
    transition?: { delay?: number; duration?: number };
  };
  wrapper: HTMLElement;
}

/** Every element the canvas mounted, in DOM order (which is the paint order). */
export function probesOf(container: HTMLElement): Probe[] {
  return [...container.querySelectorAll<HTMLElement>('[data-probe-id]')].map((node) => {
    const wrapper = node.parentElement!.parentElement!;
    return {
      id: node.dataset.probeId!,
      index: Number(node.dataset.probeIndex),
      animate: node.dataset.probeAnimate === 'true',
      info: JSON.parse(node.dataset.probeInfo!),
      initial: JSON.parse(wrapper.dataset.motionInitial!),
      motion: JSON.parse(wrapper.dataset.motionAnimate!),
      wrapper,
    };
  });
}

export const mountedIds = (container: HTMLElement): string[] =>
  probesOf(container).map((probe) => probe.id);

/** `translate(Xpx, Ypx) scale(S)` as numbers. */
export function placeOf(transform: string): { x: number; y: number; scale: number } {
  const match = /^translate\((-?[0-9.e+-]+)px, (-?[0-9.e+-]+)px\) scale\((-?[0-9.e+-]+)\)$/.exec(
    transform,
  );
  if (!match) throw new Error(`not a place: ${transform}`);
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
}

const px = (value: string): number => (value === '' ? 0 : Number.parseFloat(value));

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The size the renderer draws an element at: a box by its box, a line by its two ends. */
function sizeOf(info: Probe['info']): { width: number; height: number } {
  if (info.type === 'line') {
    return {
      width: Math.abs(info.end[0] - info.start[0]),
      height: Math.abs(info.end[1] - info.start[1]),
    };
  }
  return { width: info.width, height: info.height ?? 0 };
}

/**
 * Where the expandable branch draws its elements and its sheet on screen: the layer's
 * place, the offset of the content inside the layer, and each element's local place.
 */
export function expandableScreen(container: HTMLElement): {
  sheet: Rect;
  elements: Map<string, Rect>;
} {
  const layer = layerOf(container)!;
  const at = placeOf(layer.style.transform);
  const sheet = sheetOf(container)!;
  const elements = new Map<string, Rect>();
  for (const probe of probesOf(container)) {
    const content = probe.wrapper.parentElement!;
    const size = sizeOf(probe.info);
    elements.set(probe.id, {
      x: at.x + at.scale * (px(content.style.left) + probe.info.left),
      y: at.y + at.scale * (px(content.style.top) + probe.info.top),
      width: at.scale * size.width,
      height: at.scale * size.height,
    });
  }
  return {
    sheet: {
      x: at.x + at.scale * px(sheet.style.left),
      y: at.y + at.scale * px(sheet.style.top),
      width: at.scale * px(sheet.style.width),
      height: at.scale * px(sheet.style.height),
    },
    elements,
  };
}

/**
 * Where the legacy branch draws its elements and its sheet on screen. Its sheet is the
 * transformed box itself, and its elements are laid out inside the sheet's one-unit border
 * (the `border` class), which is why each starts one unit in.
 */
export function legacyScreen(container: HTMLElement): { sheet: Rect; elements: Map<string, Rect> } {
  const sheet = viewportOf(container).firstElementChild as HTMLElement;
  if (!sheet.className.split(' ').includes('border'))
    throw new Error('the legacy sheet has a border');
  const at = placeOf(sheet.style.transform);
  const elements = new Map<string, Rect>();
  for (const probe of probesOf(container)) {
    const size = sizeOf(probe.info);
    elements.set(probe.id, {
      x: at.x + at.scale * (1 + probe.info.left),
      y: at.y + at.scale * (1 + probe.info.top),
      width: at.scale * size.width,
      height: at.scale * size.height,
    });
  }
  return {
    sheet: {
      x: at.x,
      y: at.y,
      width: at.scale * px(sheet.style.width),
      height: at.scale * px(sheet.style.height),
    },
    elements,
  };
}

// ==================== The viewer's hand ====================

function pointer(type: string, x: number, y: number): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: x,
    clientY: y,
  });
}

/** One drag of the board: the pointer goes down, moves by `(dx, dy)` and is released. */
export async function drag(container: HTMLElement, dx: number, dy: number): Promise<void> {
  const viewport = viewportOf(container);
  await act(async () => {
    viewport.dispatchEvent(pointer('pointerdown', 500, 300));
  });
  await act(async () => {
    viewport.dispatchEvent(pointer('pointermove', 500 + dx, 300 + dy));
  });
  await act(async () => {
    viewport.dispatchEvent(pointer('pointerup', 500 + dx, 300 + dy));
  });
}

/** `ticks` wheel steps at the cursor: up (zoom in) when `ticks` is positive. */
export async function wheel(
  container: HTMLElement,
  ticks: number,
  x: number,
  y: number,
): Promise<void> {
  const viewport = viewportOf(container);
  for (let tick = 0; tick < Math.abs(ticks); tick += 1) {
    await act(async () => {
      viewport.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: ticks > 0 ? -100 : 100,
          clientX: x,
          clientY: y,
        }),
      );
    });
  }
}

export async function doubleClick(container: HTMLElement): Promise<void> {
  await act(async () => {
    viewportOf(container).dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, cancelable: true }),
    );
  });
}

// ==================== Elements, as the lecture executors store them ====================

export const boardText = (id: string, top: number, height = 60, extra: object = {}): PPTElement =>
  ({
    id,
    type: 'text',
    content: '<p style="font-size: 18px;">x</p>',
    left: 60,
    top,
    width: 300,
    height,
    rotate: 0,
    defaultFontName: 'Microsoft YaHei',
    defaultColor: '#333333',
    ...extra,
  }) as unknown as PPTElement;

export const boardLatex = (id: string, top: number, height = 80): PPTElement =>
  ({
    id,
    type: 'latex',
    left: 40,
    top,
    width: 400,
    height,
    rotate: 0,
    latex: 'y = x',
    html: '<span class="katex">y = x</span>',
    color: '#000000',
    fixedRatio: true,
  }) as unknown as PPTElement;

export const boardTable = (id: string, top: number, height: number, rows: number): PPTElement =>
  ({
    id,
    type: 'table',
    left: 500,
    top,
    width: 300,
    height,
    rotate: 0,
    colWidths: [0.5, 0.5],
    cellMinHeight: 36,
    data: Array.from({ length: rows }, (_, row) => [
      { id: `${id}-${row}-0`, colspan: 1, rowspan: 1, text: `r${row}` },
      { id: `${id}-${row}-1`, colspan: 1, rowspan: 1, text: `${row}` },
    ]),
    outline: { width: 2, style: 'solid', color: '#eeece1' },
  }) as unknown as PPTElement;

/** A vertical line from `top` down `length` units, at `x`. */
export const boardLine = (
  id: string,
  top: number,
  length: number,
  extra: object = {},
  x = 20,
): PPTElement =>
  ({
    id,
    type: 'line',
    left: x,
    top,
    width: 2,
    start: [0, 0],
    end: [0, length],
    style: 'solid',
    color: '#333333',
    points: ['', ''],
    ...extra,
  }) as unknown as PPTElement;

/** The paths the lecture's shape executor stores, in its 1000 × 1000 view box. */
export const CIRCLE_PATH = 'M 500 0 A 500 500 0 1 1 499 0 Z';
export const TRIANGLE_PATH = 'M 500 0 L 1000 1000 L 0 1000 Z';

/** A filled shape 200 wide from `top` down `height` units, at x 300. */
export const boardShape = (id: string, top: number, height: number, path: string): PPTElement =>
  ({
    id,
    type: 'shape',
    viewBox: [1000, 1000],
    path,
    left: 300,
    top,
    width: 200,
    height,
    rotate: 0,
    fill: '#5b9bd5',
    fixedRatio: false,
  }) as unknown as PPTElement;
