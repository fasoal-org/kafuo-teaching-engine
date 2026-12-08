/**
 * The findings of the independent review of P6 (commit 20587e56) that are closed at the
 * playback engine, each with the sequence the review named:
 *
 * 1. nothing is dispatched beside a reconstruction that runs in slices: a pause, a resume
 *    and a play that come while it runs only decide whether the lecture plays on at its end;
 * 3. a lifetime that starts past the first action starts from the fold of the stored list;
 * 4. a step takes the audio the player holds as its clock only when that audio is its own
 *    speech's;
 * 5. a hidden document presents nothing, and a change of the window keeps every waiting focus;
 * 8. one reference naming several drawings (a group, a union, drawings that do not fit
 *    together), and a formation after a seek.
 *
 * Finding 6 (an engine dropped without a stop) is in `expandable-board-ownership.test.ts`;
 * finding 2 (the canvas) in `tests/components/whiteboard-expandable-camera-rest.test.ts`.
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

import { boardStateAt, lectureStepRun, type BoardOperation, type BoardState } from '@openmaic/dsl';

import { LONG_BOARD_300, longBoardActions } from '../../e2e/board-shots/fixture-long-boards';
import { endLectureBoard, lectureBoardFramePresented } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  act,
  refer,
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
  // The window a test reported does not reach the next one.
  lectureBoardFramePresented({ boardId: 'none', view: 0, windowHeight: 562.5 });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const stored = (actions: readonly Action[]): BoardOperation[] =>
  actions as unknown as BoardOperation[];
const lines = (): unknown[][] => mocks.warn.mock.calls;
const whole = (state: BoardState | null) =>
  state && {
    format: state.format,
    lifecycle: state.lifecycle,
    live: [...state.live.entries()],
    unnamed: state.unnamed,
    bindings: [...state.bindings.entries()],
    deleted: [...state.deleted].sort(),
    extent: state.extent,
    target: state.target,
    view: state.view,
    events: state.events,
  };

// ==================== Finding 1 ====================

describe('finding 1: nothing is dispatched beside a reconstruction in slices', () => {
  // 300 board operations: 272 of them stand before the last step, so the replay to it
  // gives the event loop back five times.
  const long = longBoardActions(LONG_BOARD_300) as unknown as Action[];
  const sentences = long.flatMap((action, index) => (action.type === 'speech' ? [index] : []));
  const last = sentences[sentences.length - 2]!;
  const cursor = lectureStepRun(stored(long), last).start;
  const step = long.slice(cursor, last);
  const fold = boardStateAt(stored(long), cursor, { height: 562.5 });
  const line = (long[last] as unknown as { text: string }).text;
  const opening = (long[0] as unknown as { text: string }).text;

  /** The board the store was given is the fold at the destination, in one write. */
  function expectPublished(r: Run, navigable: boolean): void {
    const boards = r.writes.filter((write) => write !== null);
    const published = boards[0]!;
    expect(published.whiteboard.elements.map((element) => element.id).sort()).toEqual(
      [...fold.live.keys()].sort(),
    );
    expect(published).toMatchObject({
      runtime: 'expandable',
      open: fold.lifecycle === 'open',
      extent: fold.extent,
      view: fold.view,
      navigable,
    });
    // Every later write is that same board.
    expect(new Set(boards.map((write) => write.whiteboard.id)).size).toBe(1);
  }

  /** The destination's sentence plays once, and each entry of its step is drawn once. */
  async function expectDestinationPlays(r: Run, spokenBefore: string[]): Promise<void> {
    await settle();
    expect(r.spoken.map((entry) => entry.text)).toEqual([...spokenBefore, line]);
    await vi.advanceTimersByTimeAsync(1900);
    const drawn = r.executed.filter((entry) => !entry.replay).map((entry) => entry.id);
    expect(drawn).toEqual(
      step.filter((entry) => entry.type !== 'wb_refer').map((entry) => entry.id),
    );
    const elements = r.elementIds();
    expect(new Set(elements).size).toBe(elements.length);
    expect(r.spoken.map((entry) => entry.text)).toEqual([...spokenBefore, line]);
    expect(lines()).toEqual([]);
  }

  it('the replay to the last step is in slices (the board is long enough)', () => {
    expect(
      long.slice(0, cursor).filter((a) => a.type.startsWith('wb_') && a.type !== 'wb_refer'),
    ).toHaveLength(272);
    expect(step.length).toBeGreaterThan(0);
  });

  it('a: playing, a seek, then a pause in the window: the seek completes, and the lecture rests at its destination', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100); // the opening line is spoken
    r.writes.length = 0;
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2); // between two slices
    expect(r.record()).toBeNull();
    r.engine.pause();
    expect(r.engine.getMode()).toBe('paused');
    await vi.advanceTimersByTimeAsync(50);
    // The pause did not cancel the seek.
    expect(await jump).toBe(true);
    expect(r.engine.getMode()).toBe('paused');
    expect(r.engine.getSnapshot().actionIndex).toBe(last);
    expectPublished(r, true);
    expect(r.elementIds().sort()).toEqual([...fold.live.keys()].sort());
    expect(whole(r.state())).toEqual(whole(fold));
    // Nothing was dispatched: no sentence, and no board operation outside the replay.
    expect(r.spoken.map((entry) => entry.text)).toEqual([opening]);
    expect(r.executed.filter((entry) => !entry.replay)).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.spoken.map((entry) => entry.text)).toEqual([opening]);
    // The resume plays from the destination, not from the first action.
    r.engine.resume();
    await expectDestinationPlays(r, [opening]);
    expect(r.modes).toEqual(['playing', 'paused', 'playing']);
  });

  it('b: idle, a seek, then a play in the window: one dispatch, at the destination, when the seek ends', async () => {
    const r = run(long);
    const jump = r.engine.jumpToAction(last, { autoplay: false });
    await vi.advanceTimersByTimeAsync(2);
    r.engine.continuePlayback();
    expect(r.engine.getMode()).toBe('playing');
    // The play dispatched nothing: the replay is still the only thing running.
    expect(r.spoken).toEqual([]);
    expect(r.progress).toEqual([]);
    expect(r.record()).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    expectPublished(r, false);
    // The position reported first is the destination's line.
    expect(r.progress[0]!.actionIndex).toBe(last);
    await expectDestinationPlays(r, []);
    expect(r.modes).toEqual(['playing']);
  });

  it('c: paused, a seek, then a resume in the window: linear play does not start beside the replay', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.engine.pause();
    r.writes.length = 0;
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2);
    r.engine.resume();
    expect(r.engine.getMode()).toBe('playing');
    expect(r.spoken.map((entry) => entry.text)).toEqual([opening]);
    expect(r.record()).toBeNull();
    expect(r.executed.filter((entry) => !entry.replay)).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    expectPublished(r, false);
    expect(r.engine.getMode()).toBe('playing');
    await expectDestinationPlays(r, [opening]);
  });

  it('a resume and a pause again in the window: the last one decides', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.engine.pause();
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2);
    r.engine.resume();
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    expect(r.engine.getMode()).toBe('paused');
    expect(r.engine.getSnapshot().actionIndex).toBe(last);
    expect(r.record()).toMatchObject({ navigable: true, view: fold.view });
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.spoken.map((entry) => entry.text)).toEqual([opening]);
  });

  it('a released scene in the window is refused: the draft is dropped, and the engine is left at the seek’s destination', async () => {
    // Playing, a seek, then the release. The engine refuses it (a rebuild is running), and
    // its owner rebuilds the engine on the released scene right afterwards. Until then
    // the engine is not left at action 0 in mode `playing` with nothing running.
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100); // the opening line is spoken
    r.writes.length = 0;
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2);
    expect(r.engine.adoptScene({ ...r.scene, actions: [...long] } as Scene)).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    // The seek was not taken over by anything: it completes, with no board.
    expect(await jump).toBe(true);
    expect(r.writes).toEqual([]);
    expect(r.record()).toBeNull();
    expect(lines()).toEqual([]);
    // The position: the destination's line was reported, the cursor has passed its step
    // and its sentence, and that sentence is being spoken.
    expect(r.engine.getMode()).toBe('playing');
    expect(r.progress.some((snapshot) => snapshot.actionIndex === last)).toBe(true);
    expect(r.engine.getSnapshot().actionIndex).toBe(last + 1);
    expect(r.spoken.map((entry) => entry.text)).toEqual([opening, line]);
    // And the lecture goes on from there. The sentence is read for 2,000 ms; the clear
    // finds no board; the close waits its own 700 ms; then the closing line.
    await vi.advanceTimersByTimeAsync(2600);
    expect(r.spoken.map((entry) => entry.text)).toEqual([opening, line]);
    await vi.advanceTimersByTimeAsync(100);
    expect(r.spoken.map((entry) => entry.text)).toEqual([
      opening,
      line,
      (long[sentences[sentences.length - 1]!] as unknown as { text: string }).text,
    ]);
    expect(r.writes).toEqual([]);
  });
});

// ==================== Finding 3 ====================

describe('finding 3: a lifetime that starts past the first action', () => {
  /**
   * 0 wb_1 at 40 · 1 s0 · 2 wb_2 at 3000 · 3 s1 · 4 clear · 5 s2 · 6 wb_3 at 100 · 7 s3
   *
   * The board reaches 3080.5 with the view at 2518, and is then cleared. A question during
   * s2 drops the board; nothing stands on it since the clear, so the play after the
   * question asks for no rebuild and starts a lifetime at action 5.
   */
  const scene = (): Action[] => [
    text(1, 40),
    speech('s0'),
    text(2, 3000),
    speech('s1'),
    act('clear', 'wb_clear'),
    speech('s2'),
    text(3, 100),
    speech('s3'),
  ];

  it('starts from the fold of the stored list: the height and the view of linear play, with no drawing', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(5000); // s2 since 4,490
    r.engine.handleUserInterrupt('why?');
    r.engine.handleEndDiscussion();
    expect(r.record()).toBeNull();
    r.engine.continuePlayback();
    const started = r.state()!;
    expect(started).toMatchObject({ lifecycle: 'closed', extent: 3080.5, view: 2518 });
    expect([...started.live.keys()]).toEqual([]);
    expect(started.events).toHaveLength(2);
    // s2 is spoken again (2,000 ms), then wb_3 lands with s3: at 100 … 160, above the
    // window at 2518, so the view goes to its top less the margin, 76.
    await vi.advanceTimersByTimeAsync(2100);
    expect(r.elementIds()).toEqual(['wb_3']);
    expect(r.record()).toMatchObject({ extent: 3080.5, view: 76 });
    // The state is the one linear play and a seek have at that sentence.
    expect(whole(r.state())).toEqual(whole(boardStateAt(stored(scene()), 7, { height: 562.5 })));
  });

  it('a seek to the same sentence agrees with it', async () => {
    const r = run(scene());
    expect(await r.engine.jumpToAction(7, { autoplay: true })).toBe(true);
    await settle();
    expect(r.elementIds()).toEqual(['wb_3']);
    expect(r.record()).toMatchObject({ extent: 3080.5, view: 76 });
  });

  it('a first play, at the first action, starts from the base sheet as before', async () => {
    const r = run(scene());
    r.engine.start();
    expect(r.state()).toMatchObject({ extent: 562.5, view: 0 });
    expect(r.state()!.events).toHaveLength(1); // wb_1, which has landed
  });
});

// ==================== Finding 4 ====================

describe('finding 4: the clip a step takes as its clock is its own speech’s', () => {
  /** A is spoken; then a step of three with sentence B, whose clip loads slowly. */
  const scene = (): Action[] => [
    speech('a', 'ca', 1000),
    text(1, 40),
    text(2, 140),
    text(3, 240),
    speech('b', 'cb', 3000),
    speech('c'),
  ];
  const landings = (r: Run): (number | undefined)[] => [1, 2, 3].map((n) => r.at(`a-wb_${n}`));

  it('a pause and a resume while B’s clip still loads: nothing lands along the clip of the sentence before', async () => {
    // B's clip takes 2,000 ms to load. The player still holds A's ended clip meanwhile, and
    // the engine's resume plays that clip again, as the real player does (the `resume` of
    // the engine is as it was: this phase does not change it).
    const r = run(scene(), { ca: { mediaMs: 1000 }, cb: { mediaMs: 3000, start: 2000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1200); // the step's cue was at 1,000
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(100);
    r.engine.resume(); // at 1,300
    expect(r.audio.replays).toEqual(['ca']);
    // A's replay passes 900 ms at 2,200, the step's second offset. It is not B's clip, so
    // it is not the step's clock: nothing lands by it.
    await vi.advanceTimersByTimeAsync(950); // 2,250
    expect(landings(r)).toEqual([1000, undefined, undefined]);
    // Whenever the sentence ends, the waiting entries land then, in stored order.
    await vi.advanceTimersByTimeAsync(4000);
    expect(r.order()).toEqual(['a-wb_1', 'a-wb_2', 'a-wb_3']);
    expect(r.at('a-wb_2')).toBe(r.at('a-wb_3'));
  });

  it('a resume once B’s own clip has started: that clip is the clock', async () => {
    // B's clip loads for 600 ms and starts at 1,600, while the lecture is paused.
    const r = run(scene(), { ca: { mediaMs: 1000 }, cb: { mediaMs: 6000, start: 600 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1200);
    r.engine.pause(); // nothing plays, so the player is not paused: the load goes on
    await vi.advanceTimersByTimeAsync(500); // 1,700: B plays since 1,600
    r.audio.stall(true); // and stands at 100 ms
    r.engine.resume();
    expect(r.audio.replays).toEqual([]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(landings(r)).toEqual([1000, undefined, undefined]);
    r.audio.stall(false); // at 4,700
    await vi.advanceTimersByTimeAsync(2000);
    // 900 and 1,800 of B's clip: 800 and 1,700 ms after 4,700.
    expect(landings(r)).toEqual([1000, 5500, 6400]);
  });
});

// ==================== Finding 5 ====================

describe('finding 5: a hidden document, and a change of the window', () => {
  /** Three distant drawings in one step: views 2521.5, 5521.5 and 8518 in a window of 562.5. */
  const scene = (): Action[] => [
    act('open', 'wb_open'),
    text(1, 40),
    speech('s0'),
    text(2, 3000),
    text(3, 6000),
    text(4, 9000),
    speech('s1', 'c1', 3000),
    speech('s2'),
  ];
  const clips = { c1: { mediaMs: 3000 } };

  function watchViews(): { views: number[]; stop: () => void } {
    const views: number[] = [];
    const stop = useCanvasStore.subscribe((state) => {
      const view = state.lectureBoard?.view;
      if (view !== undefined && views[views.length - 1] !== view) views.push(view);
    });
    return { views, stop };
  }

  it('a visible canvas that reports no frame holds the next views back', async () => {
    const r = run(scene(), clips);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    r.present();
    const watch = watchViews();
    await vi.advanceTimersByTimeAsync(4000); // every entry has landed (2,500 3,400 4,300)
    watch.stop();
    expect(watch.views).toEqual([0, 2521.5]);
  });

  it('a hidden document counts as no canvas presenting: each view is written through, and nothing waits', async () => {
    const r = run(scene(), clips);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    r.present(); // the canvas presents the board
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    const watch = watchViews();
    await vi.advanceTimersByTimeAsync(4000);
    // No frame was reported, and every view was written when its drawing landed.
    expect(watch.views).toEqual([0, 2521.5, 5521.5, 8518]);
    // Visible again: nothing was kept, so the first frame releases nothing.
    vi.stubGlobal('document', { visibilityState: 'visible' });
    const kept = r.record();
    r.present();
    r.present();
    expect(r.record()).toBe(kept);
    watch.stop();
  });

  it('a change of the window keeps every waiting focus: each is presented, with its view in the new window', async () => {
    const r = run(scene(), clips);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    r.present();
    const watch = watchViews();
    await vi.advanceTimersByTimeAsync(4000);
    // One view written and waiting for its frame; two more waiting behind it.
    expect(watch.views).toEqual([0, 2521.5]);
    // The window becomes 800 high. The same three events, folded again: 3060 + 24 − 800,
    // 6060 + 24 − 800, and the end of the range, 9080.5 − 800.
    r.present(800);
    expect(r.record()).toMatchObject({ view: 2284, viewMoveMs: 0 }); // a resize is not animated
    expect(r.state()!.events.map((event) => event.view)).toEqual([0, 2284, 5284, 8280.5]);
    r.present(800);
    r.present(800);
    r.present(800);
    watch.stop();
    expect(watch.views).toEqual([0, 2521.5, 2284, 5284, 8280.5]);
  });

  it('a change of the window with nothing waiting sets the view', async () => {
    const r = run(scene(), clips);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    r.present();
    await vi.advanceTimersByTimeAsync(2000); // 2,600: wb_2 has landed, its view waits
    r.present(); // its frame
    r.present(800);
    expect(r.record()).toMatchObject({ view: 2284, viewMoveMs: 0 });
  });
});

// ==================== Finding 8 ====================

describe('finding 8: one reference that names several drawings', () => {
  /**
   * wb_1 at 40 and wb_2 at 140 in group 1; wb_3 at 2000 in group 2; wb_4 at 2200 in
   * group 3. Then four references, each with its own sentence.
   */
  const scene = (): Action[] => [
    text(1, 40),
    speech('s0'),
    text(2, 140),
    speech('s1'),
    text(3, 2000, { groupId: 'wbg_2' }),
    speech('s2'),
    text(4, 2200, { groupId: 'wbg_3' }),
    speech('s3'),
    refer('group', 'wb_1'),
    speech('s4'),
    refer('union', 'wb_3', 'wb_4'),
    speech('s5'),
    refer('apart', 'wb_1', 'wb_4'),
    speech('s6'),
    refer('apart-again', 'wb_4', 'wb_1'),
    speech('s7'),
  ];
  /**
   * The view after each camera event, in a window of 562.5 with a margin of 24:
   *
   * - wb_1, wb_2: inside the window at 0.
   * - wb_3 at 2000 … 2060: the end of the range, 2080.5 − 562.5 = 1518.
   * - wb_4 at 2200 … 2260: 2280.5 − 562.5 = 1718.
   * - `group` names wb_1 alone, in one group: its group as drawn so far, 40 … 200, fits.
   *   The view goes to its top less the margin: 16.
   * - `union` names two groups: their union, 2000 … 2260, fits: 1718 again.
   * - `apart`: 40 … 2260 does not fit. The first it names, wb_1, is framed: 16.
   * - `apart-again`: the first it names is wb_4: 1718.
   */
  const views = [0, 0, 1518, 1718, 16, 1718, 16, 1718];
  const limitations = [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'camera.unsequenced',
    'camera.unsequenced',
  ];

  it('as a group, as a union and as drawings that do not fit together: one camera event each, and the stated view', async () => {
    const r = run(scene());
    const seen: number[] = [];
    const stop = useCanvasStore.subscribe((state) => {
      const view = state.lectureBoard?.view;
      if (view !== undefined && seen[seen.length - 1] !== view) seen.push(view);
    });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(16100);
    stop();
    const events = r.state()!.events;
    expect(events.map((event) => event.index)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(events.map((event) => event.view)).toEqual(views);
    expect(events.map((event) => event.limitation)).toEqual(limitations);
    expect(events.slice(4).map((event) => event.target!.elementIds)).toEqual([
      ['wb_1'],
      ['wb_3', 'wb_4'],
      ['wb_1', 'wb_4'],
      ['wb_4', 'wb_1'],
    ]);
    // The record was given each view in turn (no canvas presents: written through).
    expect(seen).toEqual([0, 1518, 1718, 16, 1718, 16, 1718]);
    // A reference lands with its sentence, and changes no element.
    expect([r.at('group'), r.at('union'), r.at('apart'), r.at('apart-again')]).toEqual([
      8000, 10000, 12000, 14000,
    ]);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']);
    expect(r.executed.some((entry) => entry.type === 'wb_refer')).toBe(false);
  });

  it('drawings that do not fit together are logged once for each reference that names them', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(16100);
    expect(lines()).toEqual([
      [
        'WB_CAMERA_TARGET_OVERSIZED',
        { sceneId: 'scene-1', index: 12, type: 'wb_refer', rule: 'camera.unsequenced' },
      ],
      [
        'WB_CAMERA_TARGET_OVERSIZED',
        { sceneId: 'scene-1', index: 14, type: 'wb_refer', rule: 'camera.unsequenced' },
      ],
    ]);
  });

  it('a change of the window folds the same events again and logs none of them a second time', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(13000); // `apart` has landed and is logged
    expect(lines()).toHaveLength(1);
    r.present();
    r.present(3000); // a window that holds the whole board: nothing is apart any more
    expect(r.state()!.events.map((event) => event.limitation)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(lines()).toHaveLength(1);
  });

  it('after a seek past them the state is the fold, with the same views', async () => {
    const r = run(scene());
    expect(await r.engine.jumpToAction(15, { autoplay: false })).toBe(true);
    // The replay stops where the last step starts, at its reference.
    expect(r.state()!.events.map((event) => event.view)).toEqual(views.slice(0, 7));
    expect(r.record()).toMatchObject({ view: 16, extent: 2280.5 });
    expect(whole(r.state())).toEqual(whole(boardStateAt(stored(scene()), 14, { height: 562.5 })));
  });
});

describe('finding 8: a formation after a seek', () => {
  /**
   * 0 wb_9 · 1 s0 · 2 a formula of three parts (700 ms each) · 3 wb_2 · 4 s1 on a clip of
   * 1,150 ms · 5 s2. The step's board time is 2,300 ms, so it is fitted by 0.5: the parts
   * form at 350 ms, and wb_2 lands 1,150 ms into the clip (the P6 values).
   */
  const scene = (): Action[] => [
    text(9, 300),
    speech('s0'),
    act('a-wb_1', 'wb_draw_latex', {
      elementId: 'wb_1',
      groupId: 'wbg_1',
      latex: 'y = 3(0) + 8 = 8',
      x: 60,
      y: 40,
      formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
    }),
    text(2, 200),
    speech('s1', 'c1', 1150),
    speech('s2'),
  ];
  const formationOf = (r: Run, id: string) =>
    (
      r.record()!.whiteboard.elements.find((element) => element.id === id) as unknown as {
        formation?: { partMs: number; frames: unknown[] };
      }
    ).formation;

  it('the destination’s step forms from its first part, as in linear play; the drawings before it are in their final form', async () => {
    const linear = run(scene(), { c1: { mediaMs: 1150 } });
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(2100); // the step's cue was at 2,000
    const formed = formationOf(linear, 'wb_1')!;
    expect(formed.partMs).toBe(350);
    expect(formed.frames).toHaveLength(3);
    linear.dispose();
    runs = [];
    endLectureBoard();

    const r = run(scene(), { c1: { mediaMs: 1150 } });
    expect(await r.engine.jumpToAction(4, { autoplay: true })).toBe(true);
    await settle();
    // The drawing before the destination was replayed: no formation, its final form.
    expect(formationOf(r, 'wb_9')).toBeUndefined();
    // The formula landed with the seek and forms from its first part at the same pace.
    expect(r.at('a-wb_1')).toBe(0);
    expect(formationOf(r, 'wb_1')).toEqual(formed);
    await vi.advanceTimersByTimeAsync(1200);
    expect(r.at('a-wb_2')).toBe(1150);
  });

  it('a seek past the formula publishes it in its final form', async () => {
    const r = run(scene(), { c1: { mediaMs: 1150 } });
    expect(await r.engine.jumpToAction(5, { autoplay: false })).toBe(true);
    expect(r.elementIds()).toEqual(['wb_9', 'wb_1', 'wb_2']);
    expect(formationOf(r, 'wb_1')).toBeUndefined();
  });
});
