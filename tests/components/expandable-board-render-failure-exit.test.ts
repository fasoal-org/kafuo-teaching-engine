// @vitest-environment jsdom

/**
 * A render error of the expandable lecture board, with the real presence animation of the
 * board's shell (the review of P8, finding 7).
 *
 * `expandable-board-render-failure.test.ts` replaces `motion/react`, so the shell leaves
 * the document in the same render that hides the board. Here `motion/react` is the real
 * module: when the board stops being shown, the shell stays in the document for its exit
 * (0.5 s, `components/whiteboard/index.tsx`) around a boundary that renders nothing, and is
 * removed when the exit ends.
 *
 * jsdom has no `Element.animate`. Without it the module runs its exit on animation frames,
 * which the fake clock drives, and the exit completes. The canvas harness installs a fake
 * `Element.animate` for the camera that never reports its end; with that fake the module
 * hands the exit to it and the shell never leaves. So the fake is removed in this file,
 * and no scene here moves the camera.
 *
 * Everything else is as in the other file: the playback engine, the action engine, the
 * board component, its error boundary, the canvas and the parent canvas are real.
 */
import { act, Component, createElement, Fragment, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  toast: vi.fn(),
  /** The drawings whose element renderer throws. */
  throws: new Set<string>(),
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: mocks.error, debug: vi.fn() }),
}));
vi.mock('lucide-react', () => ({
  Eraser: () => null,
  History: () => null,
  Minimize2: () => null,
  PencilLine: () => null,
  RotateCcw: () => null,
  Play: () => null,
}));
vi.mock('@/components/slide-renderer/Editor/ScreenElement', () => ({
  ScreenElement: ({ elementInfo }: { elementInfo: { id: string } }) => {
    if (mocks.throws.has(elementInfo.id)) {
      throw new Error(`cannot draw: secret board text of ${elementInfo.id}`);
    }
    return createElement('div', { 'data-drawing': elementInfo.id });
  },
}));
vi.mock('@/components/stage/scene-renderer', () => ({
  SceneRenderer: ({ scene }: { scene: { id: string } }) =>
    createElement('div', { 'data-slide': scene.id }),
}));
vi.mock('@/lib/contexts/scene-context', () => ({
  SceneProvider: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
}));
vi.mock('@/components/canvas/canvas-toolbar', () => ({ CanvasToolbar: () => null }));
vi.mock('@/components/scene-renderers/classroom-complete', () => ({
  ClassroomCompletePageConnected: () => null,
}));
vi.mock('@/components/edit/ContainBox', () => ({
  ContainBox: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
}));
vi.mock('@/lib/workbench/panel-context', () => ({ useInWorkbenchPanel: () => false }));
vi.mock('@/components/canvas/slide-element-pick-overlay', () => ({
  SlideElementPickOverlay: () => null,
}));
vi.mock('@/components/whiteboard/whiteboard-history', () => ({ WhiteboardHistory: () => null }));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/whiteboard/runtime/browser-projection', () => ({
  refreshWhiteboardRuntimeProjection: vi.fn(async () => true),
}));
vi.mock('sonner', () => ({
  toast: Object.assign(mocks.toast, {
    success: mocks.toast,
    error: mocks.toast,
    info: mocks.toast,
    warning: mocks.toast,
  }),
}));
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: { get: () => ({ success: false }), delete: vi.fn() },
  }),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: Object.assign(
    (selector: (state: { snapshots: unknown[] }) => unknown) => selector({ snapshots: [] }),
    { getState: () => ({ pushSnapshot: vi.fn(), snapshots: [] }) },
  ),
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

import { CanvasArea } from '@/components/canvas/canvas-area';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import { useStageStore } from '@/lib/store/stage';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import { toggleShownBoard, useShownBoard } from '@/lib/whiteboard/shown-board';

import {
  act as action,
  runScene,
  speech,
  text,
  type Run,
} from '../playback/expandable-board-harness';
import { installBrowser, resetBrowser } from './whiteboard-canvas-harness';

/** What the chrome root does with the shown board: the parent's `whiteboardOpen` is its `visible`. */
function Parent({ scene }: { scene: Scene }) {
  const shown = useShownBoard();
  const nothing = () => {};
  return createElement(CanvasArea, {
    currentScene: scene,
    currentSceneIndex: 0,
    scenesCount: 1,
    mode: 'playback',
    engineState: 'playing',
    whiteboardOpen: shown.visible,
    onWhiteboardClose: () => toggleShownBoard(shown),
    onPrevSlide: nothing,
    onNextSlide: nothing,
    onPlayPause: nothing,
    hideToolbar: true,
  });
}

/** Catches what the board's own boundary does not: the test's view of an uncaught error. */
class Outer extends Component<{ children: ReactNode }, { caught: boolean }> {
  state = { caught: false };
  static getDerivedStateFromError() {
    return { caught: true };
  }
  render() {
    return this.state.caught
      ? createElement('div', { 'data-uncaught': 'true' })
      : this.props.children;
  }
}

let root: Root | null = null;
let container: HTMLElement;
let runs: Run[] = [];
let consoleError: ReturnType<typeof vi.spyOn>;

async function mount(r: Run): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Outer, null, createElement(Parent, { scene: r.scene })));
  });
}
async function later(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function run(actions: Action[], options = {}): Run {
  const r = runScene(actions, {}, options);
  runs.push(r);
  return r;
}

const slideShown = (): boolean => container.querySelector('[data-slide="scene-1"]') !== null;
const boardShown = (): boolean => container.querySelector('[data-board-layer]') !== null;
/** The shell of the board: the frame with its header, around the boundary and the canvas. */
const shell = (): HTMLElement | null => container.querySelector<HTMLElement>('.inset-4');
const shellShown = (): boolean => shell() !== null;
const opacity = (): number | null => {
  const node = shell();
  return node ? Number(node.style.opacity) : null;
};
const drawn = (): string[] =>
  [...container.querySelectorAll<HTMLElement>('[data-drawing]')].map(
    (node) => node.dataset.drawing!,
  );
const said = (r: Run): [string, number][] =>
  r.spoken.map((entry) => [entry.text.split(' ')[0]!, entry.at]);

/** 0 open · 1 wb_1 · 2 s0 · 3 wb_2 · 4 s1 · 5 wb_3 · 6 s2 · 7 close · 8 s3 */
const scene = (): Action[] => [
  action('open', 'wb_open'),
  text(1, 40),
  speech('s0'),
  text(2, 140),
  speech('s1'),
  text(3, 240),
  speech('s2'),
  action('close', 'wb_close'),
  speech('s3'),
];

beforeAll(() => {
  installBrowser();
  delete (Element.prototype as { animate?: unknown }).animate;
});
beforeEach(() => {
  vi.useFakeTimers();
  resetBrowser();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  useStageStore.setState({ stage: { id: 'stage-1' } as never, currentSceneId: 'scene-1' });
  mocks.warn.mockClear();
  mocks.error.mockClear();
  mocks.toast.mockClear();
  mocks.throws.clear();
  // React reports an error a boundary caught on the console itself; it is not the board's.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  useStageStore.setState({ stage: null, currentSceneId: null });
  consoleError.mockRestore();
  vi.useRealTimers();
});

describe('a render error of the expandable lecture board, with the real exit of its shell', () => {
  it('the slide is shown at once; the shell fades out empty and has left the document when its exit ends; nothing brings it back', async () => {
    const r = run(scene());
    await mount(r);
    await act(async () => r.engine.start());
    await later(600);
    // The board covers the slide, with its first drawing, inside its shell.
    expect(shellShown()).toBe(true);
    expect(boardShown()).toBe(true);
    expect(slideShown()).toBe(false);
    expect(drawn()).toEqual(['wb_1']);

    mocks.throws.add('wb_2'); // the second drawing cannot be rendered
    await later(1900); // it landed at 2,500
    expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
    // The slide is in the document in that same render.
    expect(slideShown()).toBe(true);
    // The shell is still there, for its exit, and the boundary renders nothing in it:
    // no board layer, no drawing, the first one included.
    expect(shellShown()).toBe(true);
    expect(boardShown()).toBe(false);
    expect(drawn()).toEqual([]);
    expect(container.querySelector('[data-uncaught]')).toBeNull();
    expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: 'scene-1' }]]);

    // Half of the exit's 0.5 s: the shell is fading, still empty, over the slide.
    await later(250); // 2,750
    expect(shellShown()).toBe(true);
    expect(opacity()).toBeGreaterThan(0);
    expect(opacity()).toBeLessThan(1);
    expect(boardShown()).toBe(false);
    expect(drawn()).toEqual([]);
    expect(slideShown()).toBe(true);
    await later(230); // 2,980: the exit has not ended
    expect(shellShown()).toBe(true);
    await later(60); // 3,040: it ended at 3,000, and the shell was removed
    expect(shellShown()).toBe(false);
    expect(container.querySelector('[data-uncaught]')).toBeNull();

    // The later board actions: a drawing at 4,500 and a close at 6,500. Neither the shell
    // nor the board comes back, at any moment of the rest of the lecture.
    for (let at = 3040; at < 9000; at += 100) {
      await later(100);
      expect(slideShown()).toBe(true);
      expect(shellShown()).toBe(false);
      expect(boardShown()).toBe(false);
    }
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 4500],
      ['s3', 6500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('secret');
  });

  it('for comparison, a board that is closed: its drawings stay in the shell while it fades', async () => {
    const r = run(scene());
    await mount(r);
    await act(async () => r.engine.start());
    await later(6450);
    expect(shellShown()).toBe(true);
    expect(boardShown()).toBe(true);
    expect(slideShown()).toBe(false);
    expect(drawn()).toEqual(['wb_1', 'wb_2', 'wb_3']);

    await later(300); // 6,750: the close came at 6,500, and the exit is half way
    expect(slideShown()).toBe(true);
    expect(shellShown()).toBe(true);
    expect(opacity()).toBeGreaterThan(0);
    expect(opacity()).toBeLessThan(1);
    // This is what the failed board must not do: the board is drawn inside the shell.
    expect(boardShown()).toBe(true);
    expect(drawn()).toEqual(['wb_1', 'wb_2', 'wb_3']);
    await later(230); // 6,980
    expect(shellShown()).toBe(true);
    await later(60); // 7,040
    expect(shellShown()).toBe(false);
    expect(boardShown()).toBe(false);
    expect(r.record()?.failed).toBeUndefined();
    expect(mocks.warn).not.toHaveBeenCalled();
  });
});
