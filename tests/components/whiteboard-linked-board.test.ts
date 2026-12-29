// @vitest-environment jsdom
import { act, createElement, useLayoutEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoardScroll } from '@/components/whiteboard/BoardScroll';
import { useLinkedBoard } from '@/components/whiteboard/use-linked-board';
import type { WhiteboardReplayEnd } from '@/lib/playback/whiteboard-step-replay';
import { whiteboardReplayMaterial } from '@/lib/playback/whiteboard-step-replay';
import type { WhiteboardHostMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  linkedBoardContent,
  linkedBoardTimeline,
  LINKED_BOARD_WINDOWS,
  wideLinkedBoardContent,
} from '../fixtures/whiteboard-episode/linked-board';

type Review = {
  request: { kind: string; source?: unknown };
  onEnd: (end: WhiteboardReplayEnd) => void;
  onInterrupted: () => void;
};
const opened = vi.hoisted(() => ({ review: null as unknown, paused: 0, toggled: 0 }));
vi.mock('@/components/whiteboard/BoardReview', async () => {
  const { useImperativeHandle } = await import('react');
  return {
    BoardReview: (props: { ref?: never }) => {
      opened.review = props;
      useImperativeHandle(
        props.ref,
        () => ({
          playPause: () => opened.toggled++,
          pause: () => opened.paused++,
          seek: () => {},
        }),
        [],
      );
      return null;
    },
  };
});

const box = { x: 600, y: 200, w: 200, h: 60 };
const effect = { episodeId: 'linked', id: 'effect', version: 1, label: 'air moves', ...box };

/** The linked board of one lesson, with its player and camera noted. */
function lesson(mode: 'playing' | 'paused', { wide = false, before = false, chrome = false } = {}) {
  const { program } = linkedBoardContent();
  const earlier = { episodeId: 'before', program: wideLinkedBoardContent().program };
  // Only the program placed for this width has a wide equation. The delivered one does not say.
  const placed = wide ? wideLinkedBoardContent().program : program;
  const calls: string[] = [];
  const sent: WhiteboardHostMessage[] = [];
  const player = {
    mode: mode as string,
    seekable: true,
    opening: false,
    pause: () => {
      calls.push('pause');
      if (player.mode === 'playing') player.mode = 'paused';
    },
    playPause: () => {
      calls.push('resume');
      player.mode = 'playing';
    },
    seek: (ms: number) => calls.push(`seek ${ms}`),
    choose: (ms: number) => calls.push(`open at ${ms}`) > 0,
  };
  const camera = {
    ownView: null as { line: number; offset: number } | null,
    explore: vi.fn(),
    returnToTeacher: vi.fn(),
    showOwnView: vi.fn(),
  };
  const material = whiteboardReplayMaterial('linked', [
    {
      durationMs: LINKED_BOARD_WINDOWS.at(-1)!.endMs,
      windows: LINKED_BOARD_WINDOWS,
      entries: linkedBoardTimeline().entries,
      open: async () => 'clip',
    },
  ])!;
  const options = {
    enabled: true,
    context: {
      run: { audioId: 'clip', stepId: 'close', windows: LINKED_BOARD_WINDOWS },
      replay: material,
      replayAudio: {},
      artifact: { html: '', sha256: '' },
      ...(chrome && {
        lesson: {
          chrome: {
            tabsSlot: null,
            restartSlot: null,
            captions: false,
            muted: false,
            toggleCaptions: () => {},
            toggleMuted: () => {},
          },
        },
      }),
    },
    episode: { episodeId: 'linked', program, timeline: linkedBoardTimeline() },
    board: {
      size: { width: 1600, viewHeight: 900, scale: wide ? 0.5 : 1 },
      window: wide ? { width: 800, height: 450 } : { width: 1600, height: 900 },
      episode: { episodeId: 'linked', program: placed },
      predecessors: before ? [earlier] : [],
    },
    mode,
    rate: 1,
    reduced: false,
    t: (key: string) => key,
    failureScope: { stageId: 'stage', sceneId: 'scene' },
    playerRef: { current: player },
    cameraRef: { current: camera },
    transportRef: { current: (message: WhiteboardHostMessage) => sent.push(message) },
  };
  let board!: ReturnType<typeof useLinkedBoard>;
  const explore = vi.fn();
  function View(): ReactNode {
    const shown = useLinkedBoard(options as never);
    useLayoutEffect(() => {
      board = shown;
    });
    const scroll = createElement(BoardScroll, {
      view: { top: 100, maxTop: 500 },
      interactive: false,
      label: 'board',
      explore,
      onSlide: shown.slide,
    });
    const parts = shown.layer(100, false);
    const bar = shown.bar({
      disabled: false,
      playPause: () => {},
      restart: () => {},
      rate: 1,
      rates: [1],
      setRate: () => {},
      settings: { open: false, toggle: () => {} },
    });
    return createElement('div', null, shown.row, scroll, parts, shown.reviewBoard, bar);
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  const show = () => act(async () => root.render(createElement(View)));
  /** The page's answer to the last touch: this part, or nothing. */
  const touch = async (selection?: object) => {
    await act(async () => board.tap({ x: 700, y: 230 }, 0));
    const { requestId } = sent.findLast(({ kind }) => kind === 'trace') as { requestId: string };
    await act(async () =>
      board.onTraced({
        kind: 'traced',
        requestId,
        episodeId: 'linked',
        items: [],
        selection,
      } as never),
    );
  };
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      ({ textContent, title }) => textContent === label || title === label,
    );
  const press = (label: string) => act(async () => button(label)!.click());
  /** One finger moves over the window, and a frame passes. */
  const drag = (...points: number[][]) =>
    act(async () => {
      const surface = container.querySelector('div[aria-hidden]')!;
      Object.assign(surface, { setPointerCapture: () => {}, hasPointerCapture: () => true });
      points.forEach(([clientX, clientY], i) =>
        surface.dispatchEvent(
          new MouseEvent(i ? 'pointermove' : 'pointerdown', { bubbles: true, clientX, clientY }),
        ),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  const asked = (action: string) =>
    sent.filter((message) => message.kind === 'trace' && message.action === action) as {
      requestId: string;
    }[];
  const pans = () => asked('pan');
  /** The time bar is moved to this moment and let go. */
  const moveTo = async (ms: number) => {
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="whiteboard.lessonTime"]',
    )!;
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    await act(async () => {
      set!.call(input, String(ms));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    });
  };
  return {
    calls,
    player,
    moveTo,
    camera,
    container,
    explore,
    drag,
    asked,
    pans,
    show,
    cover: async (conditions: { reviewing?: boolean; outlineOpen?: boolean }) => {
      Object.assign(options.context.lesson!, conditions);
      await show();
    },
    touch,
    press,
    button,
    review: () => opened.review as Review,
    board: () => board,
    close: () => act(async () => root.unmount()),
  };
}
const picked = {
  ...effect,
  sources: [{ id: 'cause', version: 1, label: 'heat', live: true, ...box }],
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  opened.review = null;
  opened.paused = 0;
  opened.toggled = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('restores only the same uninterrupted review when the outline closes', async () => {
  const it = lesson('playing', { chrome: true });
  await it.show();
  await it.touch(picked);
  await it.press('whiteboard.trace.hear');
  const review = it.review() as Review & { onPlaying: (playing: boolean) => void };
  await act(async () => review.onPlaying(true));
  await it.cover({ outlineOpen: true });
  expect(opened.paused).toBe(1);
  await act(async () => review.onPlaying(false));
  await it.cover({ outlineOpen: false });
  expect(opened.toggled).toBe(1);
  await act(async () => review.onPlaying(true));
  await it.cover({ outlineOpen: true });
  await act(async () => review.onInterrupted());
  await it.cover({ outlineOpen: false });
  expect(opened.toggled).toBe(1);
  await it.cover({ reviewing: true });
  expect(opened.paused).toBe(3);
  await it.cover({ reviewing: false });
  expect(opened.toggled).toBe(1);
  expect(it.calls).not.toContain('resume');
  await it.close();
});

it('gives the lesson back once after a step that was heard in full', async () => {
  const it = lesson('playing');
  await it.show();
  await it.touch(picked);
  await it.press('whiteboard.trace.hear');
  await act(async () => it.review().onEnd('done'));
  expect(it.calls.filter((call) => call === 'resume')).toHaveLength(1);
  await it.close();
});

it.each([
  ['the page went away', () => hide()],
  ['the device took the sound', (review: Review) => review.onInterrupted()],
  ['the recording was refused', (review: Review) => review.onEnd('failed')],
])('starts nothing by itself after %s', async (_name, interrupt) => {
  const it = lesson('playing');
  await it.show();
  await it.touch(picked);
  await it.press('whiteboard.trace.hear');
  const review = it.review();
  await act(async () => interrupt(review));
  if (it.board().reviewing) await act(async () => review.onEnd('done'));
  if (it.button('whiteboard.trace.back')) await it.press('whiteboard.trace.back');
  expect(it.calls).not.toContain('resume');
  await it.close();
});
/** The learner goes to another app or tab. */
function hide() {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(opened.paused).toBe(1);
}

it('gives the learner their own place on the board back, however they close', async () => {
  const it = lesson('paused');
  const own = { line: 1, offset: 40 };
  it.camera.ownView = own;
  await it.show();
  await it.touch(picked);
  // Moving to a part is the player's view, not the learner's.
  it.camera.ownView = { line: 3, offset: 0 };
  await it.press('whiteboard.trace.back');
  expect(it.camera.showOwnView.mock.calls).toEqual([[own]]);
  expect(it.camera.returnToTeacher).not.toHaveBeenCalled();

  it.camera.ownView = own;
  await it.touch(picked);
  await it.touch();
  expect(it.camera.showOwnView).toHaveBeenCalledTimes(2);

  it.camera.ownView = null;
  await it.touch(picked);
  await it.press('whiteboard.trace.back');
  expect(it.camera.returnToTeacher).toHaveBeenCalledTimes(1);
  expect(it.calls).not.toContain('resume');
  await it.close();
});

it('moves a wide equation under the finger and keeps the open trace', async () => {
  const it = lesson('paused', { wide: true });
  await it.show();
  await it.touch(picked);
  const calls = it.calls.length;
  await it.drag([300, 100], [280, 102], [260, 120]);
  // 40 pixels at half size, at the point of the board where the drag began.
  expect(it.pans()).toMatchObject([{ episodeId: 'linked', action: 'pan', x: 600, y: 300, dx: 80 }]);
  const [{ requestId }] = it.pans();
  const items = [effect, { ...effect, id: 'cause' }];
  await act(async () =>
    it.board().onTraced({ kind: 'traced', requestId, episodeId: 'linked', items } as never),
  );
  expect(it.container.querySelectorAll('[role=group] button')).toHaveLength(2);
  expect(it.button('whiteboard.trace.back')).toBeDefined();
  expect(it.calls).toHaveLength(calls);
  expect(it.camera.returnToTeacher).not.toHaveBeenCalled();
  expect(it.explore).not.toHaveBeenCalled();
  await it.close();
});

it('brings a chosen source into the room of its wide equation', async () => {
  for (const wide of [true, false]) {
    const it = lesson('paused', { wide });
    await it.show();
    await it.touch(picked);
    await act(async () =>
      [...it.container.querySelectorAll('button')]
        .find(({ textContent }) => textContent?.includes('heat'))!
        .click(),
    );
    expect(it.asked('look')).toMatchObject(
      wide ? [{ episodeId: 'linked', id: 'effect', version: 1, index: 0 }] : [],
    );
    expect(it.button('whiteboard.trace.back')).toBeDefined();
    await it.close();
  }
});

it('moves a wide equation of an earlier part of the board too', async () => {
  const it = lesson('paused', { before: true });
  await it.show();
  await it.drag([300, 100], [260, 100]);
  expect(it.pans()).toHaveLength(1);
  await it.close();
});

it('asks for the names of the parts once for each still board', async () => {
  vi.useFakeTimers();
  const it = lesson('paused');
  await it.show();
  await act(async () => vi.advanceTimersByTime(300));
  for (let i = 0; i < 4; i++) {
    const { requestId } = it.asked('list').at(-1)!;
    await act(async () =>
      it.board().onTraced({
        kind: 'traced',
        requestId,
        episodeId: 'linked',
        items: [{ ...effect }],
      } as never),
    );
    await act(async () => vi.advanceTimersByTime(1_000));
  }
  expect(it.asked('list')).toHaveLength(1);
  await it.close();
  vi.useRealTimers();
});

it('does nothing with a sideways drag while the lesson plays', async () => {
  const it = lesson('playing', { wide: true });
  await it.show();
  await it.drag([300, 100], [260, 120]);
  expect(it.pans()).toEqual([]);
  expect(it.calls).toEqual([]);
  expect(it.explore).not.toHaveBeenCalled();
  await it.close();
});

it('offers no sideways movement where every equation fits', async () => {
  const it = lesson('paused');
  await it.show();
  expect(it.board().slide).toBeUndefined();
  await it.drag([300, 100], [260, 100]);
  expect(it.pans()).toEqual([]);
  await it.close();
});

it('keeps a moment that is chosen while the recording is still opening', async () => {
  const it = lesson('playing', { chrome: true });
  await it.show();
  await act(async () => it.board().onClock(4_000));
  // The lesson was started again: it plays, and its recording is not open yet.
  await act(async () => it.board().onRun(0));
  Object.assign(it.player, { seekable: false, opening: true });
  await it.moveTo(3_000);
  await it.moveTo(4_000);
  expect(it.board().reviewing).toBe(false);
  expect(it.calls).toEqual(['open at 3000', 'open at 4000']);
  // The player opens it there. Nothing is moved a second time once it is heard.
  Object.assign(it.player, { seekable: true, opening: false });
  await act(async () => it.board().onClock(4_000));
  expect(it.calls).toHaveLength(2);
  await it.close();
});

it('goes on after an earlier part that was chosen while a recording was opening', async () => {
  const it = lesson('playing', { chrome: true });
  await it.show();
  await act(async () => it.board().onClock(4_000));
  // The next recording is opening: this one was heard already.
  Object.assign(it.player, { seekable: false, opening: true });
  await it.moveTo(2_000);
  expect(it.calls).toEqual(['pause']);
  await act(async () => it.review().onEnd('done'));
  expect(it.calls).toEqual(['pause', 'resume']);
  await it.close();
});

it('looks at erased work by the exact words the lesson stored', async () => {
  const it = lesson('paused');
  await it.show();
  await it.touch({
    ...effect,
    sources: [{ id: 'cause', version: 1, label: 'heat', live: false }],
  });
  await it.press('whiteboard.trace.asItWas');
  const { boardLinks } = linkedBoardContent().program;
  expect(it.review().request).toMatchObject({
    kind: 'still',
    source: boardLinks!.links.find(({ id }) => id === 'effect')!.sources[0],
  });
  await it.close();
});
