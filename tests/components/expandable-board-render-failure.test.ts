// @vitest-environment jsdom

/**
 * A render error of the expandable lecture board (whiteboard plan §4.11 A, "The error
 * boundary"; part E, "The slide is shown after a failure").
 *
 * Everything on the way is real: the playback engine and the action engine play a scene;
 * the board component, its error boundary and the canvas draw the store's record; and the
 * parent canvas (`components/canvas/canvas-area.tsx`) decides between the board and the
 * teaching slide with its own condition, fed as the chrome root feeds it
 * (`components/edit/PlaybackChromeRoot.tsx:355-356`: `whiteboardOpen` is the shown
 * board's `visible`). Only the leaves are probes: the slide renderer, and the element
 * renderer, which throws for the drawings a test names.
 *
 * After the error: the slide is in the document and the board is not, for the rest of the
 * board's lifetime, whatever board action comes later; the narration is whole; no message
 * is shown; one line is logged, with codes and ids only.
 */
import { act, Component, createElement, forwardRef, Fragment, type ReactNode } from 'react';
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
vi.mock('motion/react', () => {
  const plain = (tag: string) =>
    forwardRef(function Motion(
      {
        initial: _initial,
        animate: _animate,
        exit: _exit,
        layout: _layout,
        transition: _transition,
        whileTap: _whileTap,
        children,
        ...rest
      }: Record<string, unknown> & { children?: ReactNode },
      ref,
    ) {
      return createElement(tag, { ...rest, ref }, children);
    });
  return {
    AnimatePresence: ({ children }: { children: ReactNode }) =>
      createElement(Fragment, null, children),
    motion: { div: plain('div'), button: plain('button'), span: plain('span') },
  };
});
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
import { endLectureBoard, setLectureBoardMinimized } from '@/lib/action/lecture-board';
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
import { CONTINUITY_SLIDES } from '../playback/expandable-board-slides';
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
const overlayShown = (): boolean =>
  container.querySelector('[title="whiteboard.minimize"]') !== null;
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

describe('a render error of the expandable lecture board, under the real parent canvas', () => {
  it('the slide is shown at once and stays shown through every later board action; the lesson plays on', async () => {
    const r = run(scene());
    await mount(r);
    // Before the lecture: the slide.
    expect(slideShown()).toBe(true);
    expect(boardShown()).toBe(false);
    await act(async () => r.engine.start());
    await later(600);
    // The board covers the slide, with its first drawing.
    expect(boardShown()).toBe(true);
    expect(slideShown()).toBe(false);
    expect(drawn()).toEqual(['wb_1']);

    mocks.throws.add('wb_2'); // the second drawing cannot be rendered
    await later(2000); // it landed at 2,500
    expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
    expect(slideShown()).toBe(true);
    expect(boardShown()).toBe(false);
    expect(overlayShown()).toBe(false);
    expect(container.querySelector('[data-uncaught]')).toBeNull();
    expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: 'scene-1' }]]);

    // The later board actions: a drawing at 4,500 and a close at 6,500. Nothing brings the
    // board back, at any moment of the rest of the lecture.
    for (let at = 2600; at < 9000; at += 100) {
      await later(100);
      expect(slideShown()).toBe(true);
      expect(boardShown()).toBe(false);
    }
    expect(r.record()).toMatchObject({ failed: true });
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    // Narration whole, no pause, the cursor at the end, no message, nothing else logged.
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 4500],
      ['s3', 6500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(r.progress.map((snapshot) => snapshot.actionIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('secret');
  });

  // The same on a slide of each standalone state: the player cannot tell them apart.
  //   0 open · 1 D1 · 2 s0 · 3 D2 · 4 s1 · 5 A · 6 D3 · 7 s2 · 8 close · 9 s3
  it.each(CONTINUITY_SLIDES)(
    'on a $state slide: the second drawing cannot be rendered, and the slide stays through the clear, the drawing and the close after it',
    async (slide) => {
      const r = run(slide.actions);
      await mount(r);
      await act(async () => r.engine.start());
      await later(600);
      expect(boardShown()).toBe(true);
      expect(slideShown()).toBe(false);
      expect(drawn()).toEqual(['wb_1']);

      mocks.throws.add(slide.secondElement);
      await later(2000); // D2 landed at 2,500 and was rendered
      expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
      expect(slideShown()).toBe(true);
      expect(boardShown()).toBe(false);
      for (let at = 2600; at < 9000; at += 100) {
        await later(100);
        expect(slideShown()).toBe(true);
        expect(boardShown()).toBe(false);
      }
      // A, D3 and the close were passed at once: none of their waits is in the timeline.
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4500],
        ['s3', 6500],
      ]);
      expect(r.modes).toEqual(['playing', 'idle']);
      expect(r.progress.map((snapshot) => snapshot.actionIndex)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
      ]);
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(mocks.error).not.toHaveBeenCalled();
      expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: 'scene-1' }]]);
    },
  );

  it('the failure ends with its lifetime: a seek mounts a new boundary, and the rebuilt board is shown', async () => {
    const r = run(scene());
    await mount(r);
    await act(async () => r.engine.start());
    await later(600);
    mocks.throws.add('wb_2');
    await later(2000);
    expect(slideShown()).toBe(true);

    mocks.throws.clear(); // the drawing can be rendered now
    await act(async () => {
      expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    });
    expect(r.record()!.failed).toBeUndefined();
    expect(boardShown()).toBe(true);
    expect(slideShown()).toBe(false);
    expect(drawn()).toEqual(['wb_1', 'wb_2']);
  });

  it('when the cause is in the stored content, the rebuilt board fails in the same way', async () => {
    const r = run(scene());
    await mount(r);
    mocks.throws.add('wb_2');
    await act(async () => {
      expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    });
    // The published board held the drawing: it was rendered once, and failed.
    expect(r.record()).toMatchObject({ failed: true });
    expect(slideShown()).toBe(true);
    expect(boardShown()).toBe(false);
    expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: 'scene-1' }]]);
    // Playing on: the destination's drawing and the close change nothing.
    await act(async () => r.engine.continuePlayback());
    await later(5000);
    expect(slideShown()).toBe(true);
    expect(said(r)).toEqual([
      ['s2', 0],
      ['s3', 2000],
    ]);
  });

  it('after a question kept the board on screen, a render error still takes it off', async () => {
    const r = run(scene());
    await mount(r);
    await act(async () => r.engine.start());
    await later(600);
    // An interrupt raises the epoch and keeps the record: the board stays over the slide.
    await act(async () => r.engine.handleUserInterrupt('why?'));
    expect(boardShown()).toBe(true);
    expect(r.record()!.failed).toBeUndefined();
    // The viewer hides the board and brings it back: its drawing is rendered again, and throws.
    mocks.throws.add('wb_1');
    await act(async () => setLectureBoardMinimized(true));
    expect(slideShown()).toBe(true);
    await act(async () => setLectureBoardMinimized(false));
    expect(r.record()).toMatchObject({ failed: true });
    expect(slideShown()).toBe(true);
    expect(boardShown()).toBe(false);
    expect(overlayShown()).toBe(false);
    expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: 'scene-1' }]]);
  });

  // The review of P8, finding 4: the transition runs every subscriber of the store. One
  // that throws must not turn the boundary's own handler into a second, uncaught error.
  it('a subscriber of the store throws on the failed record: the error still ends at the boundary', async () => {
    const r = run(scene());
    await mount(r);
    await act(async () => r.engine.start());
    await later(600);
    let thrown = 0;
    const unsubscribe = useCanvasStore.subscribe((state, before) => {
      if (state.lectureBoard?.failed && !before.lectureBoard?.failed) {
        thrown += 1;
        throw new Error('a subscriber threw: secret board text');
      }
    });
    try {
      mocks.throws.add('wb_2');
      await later(2000); // the drawing landed at 2,500
      expect(thrown).toBe(1);
      expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
      expect(container.querySelector('[data-uncaught]')).toBeNull();
      expect(slideShown()).toBe(true);
      expect(boardShown()).toBe(false);
      expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: 'scene-1' }]]);
      await later(6500);
      expect(slideShown()).toBe(true);
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4500],
        ['s3', 6500],
      ]);
      expect(r.modes).toEqual(['playing', 'idle']);
      expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('secret');
    } finally {
      unsubscribe();
    }
  });

  it('a board of the legacy runtime is not inside the boundary: nothing of P8 acts on it', async () => {
    const r = run(scene(), { runtime: 'legacy' });
    await mount(r);
    await act(async () => r.engine.start());
    await later(600);
    expect(drawn()).toEqual(['wb_1']);
    mocks.throws.add('wb_2');
    await later(2000);
    // As today: the error is not the board's to catch, and its record is not touched.
    expect(container.querySelector('[data-uncaught]')).not.toBeNull();
    expect(r.record()).not.toHaveProperty('failed');
    expect(r.record()).not.toHaveProperty('owner');
    expect(mocks.warn).not.toHaveBeenCalled();
  });
});
