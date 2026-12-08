/**
 * Release and denial on the expandable runtime (whiteboard plan §4.11 A, "Release and
 * denial"), at the engine:
 *
 * - `adoptScene` raises the lecture epoch as its first act for a scene of its own, before
 *   it adopts or refuses, so no board operation of the list it holds writes afterwards;
 * - an adoption in place takes the board again under the new epoch, or rebuilds it when
 *   the released list shows a board at the mapped position;
 * - a refused re-read raises the epoch at once, and keeps the record.
 *
 * In every case the lesson is not touched: the narration is whole, and the engine's mode
 * and position are its own. That the release paths call `adoptScene` before the store swap
 * is checked in `tests/components/expandable-board-release-epoch.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: mocks.error, debug: vi.fn() }),
}));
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

import {
  addLectureBoardElement,
  endLectureBoard,
  lectureBoardEpoch,
  lectureBoardRereadRefused,
} from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  act,
  injectFault,
  isReplayCall,
  runScene,
  settle,
  speech,
  text,
  type FakeClip,
  type Run,
} from './expandable-board-harness';

let runs: Run[] = [];
function run(actions: Action[], clips: Record<string, FakeClip> = {}, options = {}): Run {
  const r = runScene(actions, clips, options);
  runs.push(r);
  return r;
}

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  mocks.warn.mockClear();
  mocks.error.mockClear();
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.useRealTimers();
});

const said = (r: Run): [string, number][] =>
  r.spoken.map((entry) => [entry.text.split(' ')[0]!, entry.at]);
const released = (r: Run, actions: Action[]): Scene => ({ ...r.scene, actions }) as Scene;
const lines = (): unknown[][] => mocks.warn.mock.calls;

describe('the epoch is raised before the scene is adopted or refused', () => {
  it('an adoption in place: raised once, and the engine keeps its mode and its position', async () => {
    // A held list carries no board action; the released one adds the solution's board.
    const held = [speech('s0'), speech('s1')];
    const r = run(held);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    const epoch = lectureBoardEpoch();
    const at = r.engine.getSnapshot();
    expect(
      r.engine.adoptScene(
        released(r, [...held, act('open', 'wb_open'), text(5, 40), speech('s2')]),
      ),
    ).toBe(true);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    expect(r.engine.getMode()).toBe('playing');
    expect(r.engine.getSnapshot()).toEqual(at);
    expect(r.record()).toBeNull();
    // The lecture plays on into the released actions, and their board is the engine's own:
    // the open at 4,000, the drawing with its sentence at 4,500.
    await vi.advanceTimersByTimeAsync(4500);
    expect(r.record()!.owner).toMatchObject({ epoch: epoch + 1, sceneId: 'scene-1' });
    expect(r.elementIds()).toEqual(['wb_5']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(said(r)).toEqual([
      ['s0', 0],
      ['s1', 2000],
      ['s2', 4500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([]);
  });

  it('a refusal while a step is still landing: raised all the same, so its waiting entries never land', async () => {
    // A step of three on a clip of 3,000 ms: wb_2 at 2,500, wb_3 at 3,400, wb_4 at 4,300.
    const actions = [
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      text(2, 140),
      text(3, 240),
      text(4, 340),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ];
    const r = run(actions, { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    const epoch = lectureBoardEpoch();
    const kept = r.record();
    expect(r.engine.adoptScene(released(r, [...actions, speech('s3')]))).toBe(false);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    // Nothing was written by the refusal, and nothing of the old list writes after it: not
    // a timer of the step, not its flush at the sentence end.
    await vi.advanceTimersByTimeAsync(4000); // 6,600: the clip ended at 5,500
    expect(r.record()).toBe(kept);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    // The narration is whole. The engine is rebuilt by its owner after the store swap.
    await vi.advanceTimersByTimeAsync(2000);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 5500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([]);
  });

  it('a refusal during a live question: raised all the same', async () => {
    const actions = [act('open', 'wb_open'), text(1, 40), speech('s0'), speech('s1')];
    const r = run(actions);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    r.engine.handleUserInterrupt('why?');
    const epoch = lectureBoardEpoch();
    const kept = r.record();
    expect(r.engine.adoptScene(released(r, [...actions, speech('s2')]))).toBe(false);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    expect(r.record()).toBe(kept);
  });

  it('another scene is not this engine’s: nothing is raised', async () => {
    const r = run([act('open', 'wb_open'), text(1, 40), speech('s0')]);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    const epoch = lectureBoardEpoch();
    expect(r.engine.adoptScene({ ...r.scene, id: 'scene-9' } as Scene)).toBe(false);
    expect(lectureBoardEpoch()).toBe(epoch);
  });
});

describe('an adoption in place takes the board again', () => {
  it('a closed, empty board: owned under the new epoch, and a token of the old list is stale', async () => {
    // 0 open · 1 close · 2 s0 · 3 s1, and released: · 4 wb_5 · 5 s2
    const held = [act('open', 'wb_open'), act('close', 'wb_close'), speech('s0'), speech('s1')];
    const r = run(held);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1300); // open to 500, close to 1,200, s0 since
    const old = r.record()!.owner!;
    const id = r.record()!.whiteboard.id;
    const epoch = lectureBoardEpoch();
    expect(r.engine.adoptScene(released(r, [...held, text(5, 40), speech('s2')]))).toBe(true);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    // The same record, with a new owner.
    expect(r.record()!.whiteboard.id).toBe(id);
    expect(r.record()!.owner).toMatchObject({ epoch: epoch + 1, sceneId: 'scene-1' });
    expect(r.record()).toMatchObject({ open: false });
    const kept = r.record();
    addLectureBoardElement(
      { id: 'late', type: 'text', left: 0, top: 0, width: 10, height: 10 } as never,
      { token: old },
    );
    expect(r.record()).toBe(kept);
    // The released drawing lands on it, at 5,200 with its sentence, and reopens it.
    await vi.advanceTimersByTimeAsync(4000);
    expect(r.record()).toMatchObject({ open: true });
    expect(r.record()!.whiteboard.id).toBe(id);
    expect(r.elementIds()).toEqual(['wb_5']);
    expect(lines()).toEqual([]);
  });

  it('a board the released list shows at the position is rebuilt, in one publication, and play goes on', async () => {
    // 0 open · 1 wb_1 · 2 s0 · 3 s1, and released: · 4 wb_5 · 5 s2
    const held = [act('open', 'wb_open'), text(1, 40), speech('s0'), speech('s1')];
    const r = run(held);
    // The drawing's own executor is slow: at the release the record is open and empty.
    injectFault(r, 'wb_draw_text', { lateMs: 5000 }, (action, options) => {
      return (action as Action).id === 'a-wb_1' && !isReplayCall(options);
    });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600); // s1 since 2,500
    expect(r.elementIds()).toEqual([]);
    const id = r.record()!.whiteboard.id;
    const epoch = lectureBoardEpoch();
    r.writes.length = 0;
    expect(r.engine.adoptScene(released(r, [...held, text(5, 140), speech('s2')]))).toBe(true);
    await settle();
    // The engine took the old record again, then settled and dropped it, and the board of
    // the released list at the position was published: one write for the new board.
    expect(r.writes.map((write) => write?.whiteboard.id === id)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(r.writes[0]!.owner).toMatchObject({ epoch: epoch + 1 });
    expect(r.writes[2]).toBeNull();
    expect(r.writes[3]).toMatchObject({ runtime: 'expandable', open: true, navigable: false });
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(r.record()!.owner!.epoch).toBeGreaterThan(epoch);
    expect(r.record()!.owner!.epoch).toBe(lectureBoardEpoch());
    expect(r.engine.getMode()).toBe('playing');
    expect(r.engine.getSnapshot().actionIndex).toBe(4);
    // The released drawing lands with its sentence at 4,500.
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_5']);
    // The slow drawing of the old list answers at 5,500: it draws nothing a second time.
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_5']);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 4500],
    ]);
    expect(lines()).toEqual([]);
  });

  it('a board that failed stays failed: a release does not end its lifetime', async () => {
    const held = [act('open', 'wb_open'), text(1, 40), speech('s0'), speech('s1')];
    const r = run(held);
    injectFault(r, 'wb_draw_text', 'throw');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    expect(r.record()).toMatchObject({ failed: true });
    const kept = r.record();
    expect(r.engine.adoptScene(released(r, [...held, text(5, 140), speech('s2')]))).toBe(true);
    await settle();
    expect(r.record()).toBe(kept);
    await vi.advanceTimersByTimeAsync(5000);
    // The released drawing is passed over, like every board action of a failed board.
    expect(r.elementIds()).toEqual([]);
    expect(r.shown().visible).toBe(false);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 4500],
    ]);
  });
});

describe('a refused re-read', () => {
  it('raises the epoch at once: nothing of the list the engine holds writes afterwards, and the lesson goes on', async () => {
    const actions = [
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      text(2, 140),
      text(3, 240),
      text(4, 340),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ];
    const r = run(actions, { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    const epoch = lectureBoardEpoch();
    const kept = r.record();
    lectureBoardRereadRefused('scene-1');
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(r.record()).toBe(kept);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 5500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([]);
  });

  it('a refusal for another scene changes nothing for the scene that plays: its board, the epoch and its later drawings', async () => {
    // The entry re-read of a held scene X is not awaited. The learner has moved on to this
    // scene when the answer for X arrives: 401, 403 or 404.
    const actions = [
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      text(2, 140),
      text(3, 240),
      text(4, 340),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ];
    const r = run(actions, { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    const epoch = lectureBoardEpoch();
    const kept = r.record();
    lectureBoardRereadRefused('scene-x');
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(r.record()).toBe(kept);
    // The step goes on landing on its clip: wb_3 at 3,400 and wb_4 at 4,300.
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']);
    expect(r.record()!.owner).toEqual(kept!.owner);
    expect(r.record()!.failed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(4000);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 5500],
    ]);
    expect(lines()).toEqual([]);
  });

  it('nothing the engine dispatches later opens or draws a board either, until its next lifetime', async () => {
    // Not a held list: board actions stand after the refusal. None of them has a board.
    const actions = [speech('s0'), act('open', 'wb_open'), text(1, 40), speech('s1'), speech('s2')];
    const r = run(actions);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    lectureBoardRereadRefused('scene-1');
    await vi.advanceTimersByTimeAsync(8000);
    expect(r.writes).toEqual([]);
    expect(r.record()).toBeNull();
    // The open still takes its own 500 ms, as any open does: the lesson is not changed.
    expect(said(r)).toEqual([
      ['s0', 0],
      ['s1', 2500],
      ['s2', 4500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([]);
    // A seek starts a lifetime: the board is rebuilt from the stored list.
    expect(await r.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect(r.elementIds()).toEqual(['wb_1']);
  });

  it('acts only while a lifetime of the expandable runtime is driven: not before a play, not after a stop', async () => {
    const r = run([act('open', 'wb_open'), text(1, 40), speech('s0')]);
    const idle = lectureBoardEpoch();
    lectureBoardRereadRefused('scene-1');
    expect(lectureBoardEpoch()).toBe(idle);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    const playing = lectureBoardEpoch();
    lectureBoardRereadRefused('scene-1');
    expect(lectureBoardEpoch()).toBe(playing + 1);
    r.engine.stop();
    const stopped = lectureBoardEpoch();
    lectureBoardRereadRefused('scene-1');
    expect(lectureBoardEpoch()).toBe(stopped);
  });
});
