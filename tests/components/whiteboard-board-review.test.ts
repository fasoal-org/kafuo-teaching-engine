// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { WhiteboardHostMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { BoardReview, type BoardReviewRequest } from '@/components/whiteboard/BoardReview';
import { whiteboardReplayMaterial } from '@/lib/playback/whiteboard-step-replay';
import {
  linkedBoardContent,
  linkedBoardTimeline,
  LINKED_BOARD_WINDOWS,
  wideLinkedBoardContent,
} from '../fixtures/whiteboard-episode/linked-board';

const sent = vi.hoisted(() => [] as unknown[]);
const page = vi.hoisted(() => ({ reply: (_message: unknown) => {} }));
vi.mock('@/components/scene-renderers/WhiteboardRuntimeHost', async () => {
  const { useEffect } = await import('react');
  return {
    /** The board's page: ready at once, and it only notes what it is told. */
    WhiteboardRuntimeHost: (props: {
      onTransport: (send: (message: unknown) => void) => void;
      onLoaded: () => void;
      onCameraMessage: (message: unknown) => void;
    }) => {
      useEffect(() => {
        props.onTransport((message) => sent.push(message));
        page.reply = props.onCameraMessage;
        props.onLoaded();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    },
  };
});

afterEach(() => vi.unstubAllGlobals());

const source = { target: { id: 'cause', text: 'heat', occurrence: 2 }, versions: [1] };

/** Opens a review of the lesson, on a board with or without an equation wider than its room. */
async function open(request: BoardReviewRequest, content = linkedBoardContent()) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sent.length = 0;
  const { program } = content;
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(BoardReview, {
        request,
        artifact: { html: '', sha256: '' },
        board: {
          size: { width: 1600, viewHeight: 900, scale: 1 },
          window: { width: 1600, height: 900 },
          episode: { episodeId: 'linked', program },
          predecessors: [],
        } as never,
        material: whiteboardReplayMaterial(
          'linked',
          [
            {
              durationMs: LINKED_BOARD_WINDOWS.at(-1)!.endMs,
              windows: LINKED_BOARD_WINDOWS,
              entries: linkedBoardTimeline().entries,
              open: async () => 'clip',
            },
          ],
          [],
        )!,
        audio: {
          open: async () => true,
          onEnded: () => {},
          onError: () => {},
          onInterrupted: () => {},
          setPlaybackRate: () => {},
          resume: () => {},
          pause: () => {},
          stop: () => {},
          isPlaying: () => true,
          getCurrentTime: () => 0,
        } as never,
        rate: 1,
        reduced: false,
        label: 'review',
        t: (key) => key,
        failureScope: { stageId: 'stage', sceneId: 'scene' },
        onTime: vi.fn(),
        onSentence: vi.fn(),
        onPlaying: vi.fn(),
        onInterrupted: vi.fn(),
        onEnd: vi.fn(),
      }),
    );
  });
  return { container, close: () => act(async () => root.unmount()) };
}

it.each<[string, BoardReviewRequest, object[]]>([
  ['an old source', { kind: 'still', atMs: 4500, source }, [{ x: 300, y: 1000, dx: 40 }]],
  [
    'a paused review',
    { kind: 'replay', segments: [{ startMs: 0, endMs: 1000 }], paused: true },
    [{ x: 300, y: 100, dx: 40 }],
  ],
  ['a review that plays', { kind: 'replay', segments: [{ startMs: 0, endMs: 1000 }] }, []],
])('moves a wide equation in %s only while it is still', async (_name, request, pans) => {
  const { container, close } = await open(request, wideLinkedBoardContent());
  const messages = sent as WhiteboardHostMessage[];
  const view = messages.findLast(({ kind }) => kind === 'view')!;
  await act(async () => page.reply({ ...view, kind: 'view-painted' }));
  const surface = container.querySelector('div[aria-hidden]')!;
  Object.assign(surface, { setPointerCapture: () => {}, hasPointerCapture: () => true });
  await act(async () => {
    for (const [type, clientX] of [
      ['pointerdown', 300],
      ['pointermove', 260],
    ] as const)
      surface.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY: 100 }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(
    messages.filter((message) => message.kind === 'trace' && message.action === 'pan'),
  ).toMatchObject(pans);
  await close();
});

it.each([
  ['the first', 's-ask', 500, 0],
  ['a later', 's-close', 4500, 900],
])('opens %s part of the lesson in the view it was taught in', async (_name, id, atMs, top) => {
  const { container, close } = await open({ kind: 'still', atMs, source });
  // Without a wide equation nothing lies over the page.
  expect(container.querySelector('div[aria-hidden]')).toBeNull();
  const board = container.querySelector('[data-testid=board-review]')!;
  const messages = sent as WhiteboardHostMessage[];
  const views = messages.filter((message) => message.kind === 'view');
  expect(messages.findLast(({ kind }) => kind === 'seek')).toMatchObject({ sentenceId: id });
  expect(messages.findLast(({ kind }) => kind === 'view')).toMatchObject({ top });
  // The old work is framed by the exact words the lesson named, which one included.
  expect(messages.findLast(({ kind }) => kind === 'trace')).toMatchObject({
    action: 'show',
    source: { target: { id: 'cause', text: 'heat', occurrence: 2 }, versions: [1] },
  });
  // The lesson's board stays in sight until this one stands on its own moment.
  const painted = (view: (typeof views)[number]) =>
    act(async () => page.reply({ ...view, kind: 'view-painted' }));
  await painted(views[0]!);
  expect(board.className).toContain('invisible');
  await painted(views.at(-1)!);
  expect(board.className).not.toContain('invisible');
  await close();
});
