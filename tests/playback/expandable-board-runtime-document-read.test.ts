/**
 * Vertical expandable whiteboard, plan §4.10 and §4.14: a Staff Preview session's player
 * runtime, from the document read to the board.
 *
 * The session's document read carries `x-kafuo-lecture-board-runtime: expandable` when the
 * server allows that read to carry the lecture board. The browser records it at the document
 * store's `fetch` (`lectureBoardRuntimeAwareFetch`), and the engines ask for it when a board
 * lifetime starts. So:
 *
 * - the document is read before playback can start, and the first lifetime is expandable;
 * - a later document read of the session WITHOUT the header clears the selection: the board
 *   that is shown keeps its runtime, and the next lifetime is on the legacy runtime;
 * - a stale response installs nothing, and a stored body field selects nothing.
 *
 * The engines are the real ones, on vitest's fake clock, built with the one-line provider
 * the player gives them (`components/edit/PlaybackChromeRoot.tsx`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: { get: () => ({ success: false }) },
  }),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ pushSnapshot: vi.fn() }) },
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import {
  lectureBoardRuntimeFor,
  resetStageOwnershipSignals,
} from '@/lib/classroom/stage-ownership-signal';
import { lectureBoardRuntimeAwareFetch } from '@/lib/persistence/lecture-board-runtime-fetch';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import { ControlledAudio, speech, text } from './expandable-board-harness';

const HEADER = 'x-kafuo-lecture-board-runtime';
const STAGE = 'stage-1';
const DOCUMENT_URL = `/api/persistence/documents/${STAGE}`;

/** Three steps: a drawing, then its sentence, three times. No clip: the reading timer. */
const lesson = (): Action[] => [
  text(1, 40),
  speech('s0'),
  text(2, 140),
  speech('s1'),
  text(3, 240),
  speech('s2'),
];

/** The session's document read through the store's `fetch`, as the server answered it. */
async function documentRead(runtime: string | null, status = 200, body: unknown = {}) {
  const response = Response.json(body, {
    status,
    headers: runtime === null ? {} : { [HEADER]: runtime },
  });
  await lectureBoardRuntimeAwareFetch((async () => response) as typeof fetch)(DOCUMENT_URL);
}

let engines: PlaybackEngine[] = [];

/** The two engines as the player builds them, on the Stage of the session. */
function player(actions: Action[], stored: Record<string, unknown> = {}) {
  const audio = new ControlledAudio({});
  const scene = {
    id: 'scene-1',
    stageId: STAGE,
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
    ...stored,
  } as unknown as Scene;
  const stageStore = {
    getState: () => ({
      stage: { id: STAGE, name: 'Lesson', ...stored },
      scenes: [scene],
      currentSceneId: 'scene-1',
    }),
  };
  const asked: string[] = [];
  const lectureBoardRuntime = () => {
    const runtime = lectureBoardRuntimeFor(STAGE);
    asked.push(runtime);
    return runtime;
  };
  const actionEngine = new ActionEngine(
    stageStore as unknown as StageStore,
    audio.asPlayer(),
    null,
    'scene-1',
    lectureBoardRuntime,
  );
  const engine = new PlaybackEngine(
    [scene],
    actionEngine,
    audio.asPlayer(),
    { getPlaybackSpeed: () => 1 },
    lectureBoardRuntime,
  );
  engines.push(engine);
  return { engine, asked };
}

const record = () => useCanvasStore.getState().lectureBoard;
const drawn = () => (record()?.whiteboard.elements ?? []).map((element) => element.id);

beforeEach(() => {
  vi.useFakeTimers();
  resetStageOwnershipSignals();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
});
afterEach(() => {
  for (const engine of engines) engine.stop();
  engines = [];
  endLectureBoard();
  resetStageOwnershipSignals();
  vi.useRealTimers();
});

describe('a Staff Preview session: the document read selects the runtime of the board', () => {
  it('the header on the document read: the first board lifetime is expandable', async () => {
    await documentRead('expandable');
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()!.runtime).toBe('expandable');
    expect(p.asked).toEqual(['expandable', 'expandable']);
  });

  it('no header on the document read: the legacy runtime', async () => {
    await documentRead(null);
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy']);
  });

  it('a later document read without the header: the board shown keeps its runtime, the next lifetime is legacy', async () => {
    await documentRead('expandable');
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(record()!.runtime).toBe('expandable');
    const shown = record()!.whiteboard.id;

    // The session reads its document again, and this time the server sends no header.
    await documentRead(null);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    await vi.advanceTimersByTimeAsync(2500);
    // Never inside a lifetime: the same board, on the runtime it was opened with.
    expect(record()!.whiteboard.id).toBe(shown);
    expect(record()!.runtime).toBe('expandable');
    expect(drawn()).toEqual(['wb_1', 'wb_2']);

    // The next lifetime (a seek) is on the legacy runtime.
    expect(await p.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['expandable', 'expandable', 'legacy']);
  });

  it.each([
    ['access revoked', 403],
    ['not admitted', 404],
    ['the check is unavailable', 503],
  ])(
    'a later document read that is refused (%s): the next lifetime is legacy',
    async (_name, status) => {
      await documentRead('expandable');
      const p = player(lesson());
      p.engine.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(record()!.runtime).toBe('expandable');
      await documentRead(null, status, { error: { code: 'REFUSED' } });
      p.engine.stop();
      p.engine.start(); // a replay: the next lifetime
      await vi.advanceTimersByTimeAsync(100);
      expect(drawn()).toEqual(['wb_1']);
      expect(record()).not.toHaveProperty('runtime');
    },
  );

  it('a stale response cannot install a selection: the next lifetime stays legacy', async () => {
    // An older read is still in flight when a newer one ends without the header.
    const older: { resolve: (response: Response) => void } = { resolve: () => {} };
    const reading = lectureBoardRuntimeAwareFetch(
      (() =>
        new Promise<Response>((resolve) => {
          older.resolve = resolve;
        })) as unknown as typeof fetch,
    )(DOCUMENT_URL);
    await documentRead(null);
    older.resolve(Response.json({}, { headers: { [HEADER]: 'expandable' } }));
    await reading;

    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy']);
  });

  it('a stored document that carries a field of that name selects nothing', async () => {
    const STORED = { lectureBoardRuntime: 'expandable', [HEADER]: 'expandable' };
    // The document read answers such a document, with no header.
    await documentRead(null, 200, { stage: { id: STAGE, ...STORED }, scenes: [STORED] });
    const p = player(lesson(), STORED);
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy']);
  });
});
