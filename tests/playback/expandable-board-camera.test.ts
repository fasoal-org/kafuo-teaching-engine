/**
 * The camera on the expandable runtime (`lib/playback/engine.ts`): one camera event for
 * each landing, in stored order, and a presentation that keeps each focus until a frame
 * painted for it is reported. The board's state holds the logical view; the record is
 * given one view at a time. Nothing waits for the camera.
 *
 * The frame driver is `present()`: the canvas's report that it painted a frame for the
 * view the record holds. Views are stated by hand from the view rules, in a window of
 * 562.5: a target below the window moves the view to `bottom + 24 − 562.5`, one above it
 * to `top − 24`, a target inside the window leaves the view where it is, and the result
 * stays in `0 … height − 562.5`, the height being the lowest bottom reached + 20.5. So the
 * lowest drawing of a board (60 high at `y`) is shown at `y + 80.5 − 562.5`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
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

import { boardStateAt, type BoardOperation } from '@openmaic/dsl';

import { endLectureBoard, lectureBoardFramePresented } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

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

interface Scenario {
  name: string;
  actions: Action[];
  events: { index: number; extent: number; view: number }[];
}
const scenarios = (
  JSON.parse(
    readFileSync(
      join(process.cwd(), 'tests/fixtures/whiteboard-expandable/board-state.json'),
      'utf8',
    ),
  ) as { scenarios: Scenario[] }
).scenarios;
/** A reference to work at the top (view 16) and one new drawing far below (view 838). */
const TWO_TARGETS = scenarios.find((scenario) =>
  scenario.name.startsWith('a step with exactly two distant targets'),
)!;

let runs: Run[] = [];
function run(actions: Action[], clips: Record<string, FakeClip> = {}, options = {}): Run {
  const r = runScene(actions, clips, options);
  runs.push(r);
  return r;
}

/** Every teaching view the record was given, in order, with its time and its bound. */
function watchViews(r: Run): { view: number; at: number; moveMs: number | undefined }[] {
  const views: { view: number; at: number; moveMs: number | undefined }[] = [];
  const t0 = Date.now();
  let last: number | undefined = 0;
  const unsubscribe = useCanvasStore.subscribe((state) => {
    const board = state.lectureBoard;
    if (!board || board.view === last) return;
    last = board.view;
    views.push({ view: board.view!, at: Date.now() - t0, moveMs: board.viewMoveMs });
  });
  const dispose = r.dispose;
  r.dispose = () => {
    unsubscribe();
    dispose();
  };
  return views;
}

/** Time passes with a canvas that paints a frame every 20 ms. */
async function play(r: Run, ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += 20) {
    await vi.advanceTimersByTimeAsync(20);
    r.present();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  mocks.warn.mockClear();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  // The window of the tests: the base sheet's height.
  lectureBoardFramePresented({ boardId: 'no-board', view: 0, windowHeight: 562.5 });
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.useRealTimers();
});

describe('a step with exactly two distant targets and nothing after them', () => {
  // Without audio each speech is a reading timer of 2,000 ms. The open waits 500 ms, so
  // the cues are at 500, 2,500 and 4,500; the last step's second entry is 900 ms later.
  it('both are followed, in order: the first at the cue, the second at its slot', async () => {
    const r = run(TWO_TARGETS.actions);
    const views = watchViews(r);
    r.engine.start();
    await play(r, 7000);
    expect(views.map(({ view, at }) => [view, at])).toEqual([
      [438, 2500],
      [16, 4500],
      [838, 5400],
    ]);
    // One camera event for each landing, as the fixture states them.
    expect(r.state()!.events.map(({ index, extent, view }) => ({ index, extent, view }))).toEqual(
      TWO_TARGETS.events,
    );
    // The landings themselves: the reference at the cue, the drawing 900 ms later.
    expect([r.at('b5'), r.at('b6')]).toEqual([4500, 5400]);
  });

  it('with no canvas presenting the board the record takes each view as it is due', async () => {
    const r = run(TWO_TARGETS.actions);
    const views = watchViews(r);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(7000);
    expect(views.map(({ view, at }) => [view, at])).toEqual([
      [438, 2500],
      [16, 4500],
      [838, 5400],
    ]);
  });

  it('the camera never delays a landing, a speech or the cursor', async () => {
    const presented = run(TWO_TARGETS.actions);
    presented.engine.start();
    await play(presented, 7000);
    const times = presented.executed.map(({ id, at }) => [id, at]);
    const lines = [...presented.started.entries()];
    const cursor = presented.progress.map((snapshot) => snapshot.actionIndex);
    presented.dispose();
    runs = [];
    endLectureBoard();

    // A canvas that presents the board once and then never paints again: every later
    // focus waits, and nothing else does.
    const stuck = run(TWO_TARGETS.actions);
    const views = watchViews(stuck);
    stuck.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    stuck.present();
    await vi.advanceTimersByTimeAsync(5800); // wall 6,400: the last sentence is playing
    expect(stuck.executed.map(({ id, at }) => [id, at])).toEqual(times);
    expect([...stuck.started.entries()]).toEqual(lines);
    expect(stuck.progress.map((snapshot) => snapshot.actionIndex)).toEqual(cursor);
    // The first view after the report was written and is still waiting for its frame.
    expect(views.map(({ view }) => view)).toEqual([438]);
    // The state went on: its view is the last landing's.
    expect(stuck.state()!.view).toBe(838);
    // The frames come back: each focus in turn, one for each painted frame.
    stuck.present();
    expect(views.map(({ view }) => view)).toEqual([438, 16]);
    stuck.present();
    expect(views.map(({ view }) => view)).toEqual([438, 16, 838]);
  });
});

describe('several camera events in one tick', () => {
  // A step of three: a reference to the top (view 16), a drawing far below
  // (4000 … 4060: view 3518) and a reference to the middle (2000 … 2060: view 1976).
  const burst = (): Action[] => [
    text(1, 40),
    speech('s0'),
    text(2, 2000),
    speech('s1'),
    refer('r1', 'wb_1'),
    text(3, 4000),
    refer('r2', 'wb_2'),
    speech('s2', 'c2', 3000),
    speech('s3'),
  ];

  it('a flush of two distant targets: both land at once, and each focus is kept until its frame', async () => {
    const r = run(burst(), { c2: { mediaMs: 3000, start: 'never' } });
    const views = watchViews(r);
    r.engine.start();
    await play(r, 4100); // the last step's cue is at 4,000: its clip never starts
    expect(views.map(({ view }) => view)).toEqual([1518, 16]);
    await vi.advanceTimersByTimeAsync(900); // wall 5,000, no frame in between
    r.audio.end(); // the sentence ends: the two waiting entries are flushed
    await settle();
    // Both landed in this tick.
    expect([r.at('a-wb_3'), r.at('r2')]).toEqual([5000, 5000]);
    expect(r.state()!.view).toBe(1976);
    // The first of them is on the record; the second waits for the first one's frame.
    expect(views.map(({ view }) => view)).toEqual([1518, 16, 3518]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(views.map(({ view }) => view)).toEqual([1518, 16, 3518]);
    r.present();
    expect(views.map(({ view, at }) => [view, at]).slice(-1)).toEqual([[1976, 6000]]);
    // A flushed focus that another one follows is set with no eased move; the last keeps
    // the default.
    expect(views.map(({ moveMs }) => moveMs).slice(-2)).toEqual([0, undefined]);
  });

  it('a focus that was written and not reported yet holds the ones after it, in order', async () => {
    const r = run(burst(), { c2: { mediaMs: 3000, start: 'never' } });
    const views = watchViews(r);
    r.engine.start();
    await play(r, 3980);
    await vi.advanceTimersByTimeAsync(20); // the cue at 4,000: view 16, not reported
    await vi.advanceTimersByTimeAsync(1000);
    r.audio.end();
    await settle();
    expect(views.map(({ view }) => view)).toEqual([1518, 16]);
    r.present();
    expect(views.map(({ view }) => view)).toEqual([1518, 16, 3518]);
    r.present();
    expect(views.map(({ view }) => view)).toEqual([1518, 16, 3518, 1976]);
  });

  it('a target that is already in the window is served at once and holds nothing', async () => {
    // A reference to a drawing in the window, then a drawing far below, in one flush.
    const r = run(
      [
        text(1, 40),
        text(2, 140),
        speech('s0'),
        text(3, 240),
        refer('r', 'wb_1'),
        text(4, 3000),
        speech('s1', 'c1', 3000),
        speech('s2'),
      ],
      { c1: { mediaMs: 3000, start: 'never' } },
    );
    const views = watchViews(r);
    r.engine.start();
    await play(r, 2100);
    r.audio.end();
    await settle();
    // The reference changed no view, so the drawing's view is written in the same tick.
    // 3000 … 3060 is the lowest drawing: the range ends at 3080.5 − 562.5 = 2518.
    expect(views.map(({ view, at }) => [view, at])).toEqual([[2518, 2100]]);
  });

  it('a queued focus whose drawing was cleared in the meantime is passed over', async () => {
    // Three drawings that no speech follows are dispatched one at a time: 2000 … 2060
    // (view 1518), 4000 … 4060 (view 3518), a clear, then 6000 … 6060 (view 5518).
    const r = run([
      text(1, 40),
      speech('s0'),
      text(2, 2000),
      text(3, 4000),
      act('clear', 'wb_clear'),
      text(4, 6000),
      speech('s1'),
    ]);
    const views = watchViews(r);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.present(); // a canvas presents the board; it paints nothing more for a while
    await vi.advanceTimersByTimeAsync(6000);
    expect(r.elementIds()).toEqual(['wb_4']);
    expect(views.map(({ view }) => view)).toEqual([1518]);
    r.present();
    // The focus of the drawing at 4000 is not painted: that drawing is gone.
    expect(views.map(({ view }) => view)).toEqual([1518, 5518]);
    expect(r.state()!.events.map((event) => event.view)).toEqual([0, 1518, 3518, 5518]);
  });
});

describe('a landing and its view', () => {
  it('the height and the view of a landing are on the record before its element is', async () => {
    // The first drawing of the slide, far below: the board is opened by this landing.
    const r = run([text(1, 3000), speech('s0')]);
    const seen: { extent: number | undefined; view: number | undefined }[] = [];
    const unsubscribe = useCanvasStore.subscribe((state) => {
      const board = state.lectureBoard;
      if (board?.whiteboard.elements.length === 1 && seen.length === 0) {
        seen.push({ extent: board.extent, view: board.view });
      }
    });
    r.engine.start();
    await settle();
    unsubscribe();
    // The height is 3000 + 60 + 20.5. The view asks for 3060 + 24 − 562.5 = 2521.5 and
    // stops at the end of the range, 3080.5 − 562.5.
    expect(seen).toEqual([{ extent: 3080.5, view: 2518 }]);
    expect(r.record()!.runtime).toBe('expandable');
  });

  it('the height is raised at the cue to hold the whole step, before the later entries land', async () => {
    const r = run([text(1, 40), text(2, 900), text(3, 1800), speech('s1', 'c1', 3000)], {
      c1: { mediaMs: 3000 },
    });
    r.engine.start();
    await settle();
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(r.record()!.extent).toBe(1880.5);
    expect(r.record()!.view).toBe(0);
  });

  it('bounds each eased move by the time before the next landing, less the time to paint', async () => {
    // Offsets 0, 225, 450 (a 900 ms clip that reports no length: tail 450, factor 0.25).
    // The targets are far apart, so every landing moves the view.
    const r = run([text(1, 1000), text(2, 3000), text(3, 5000), speech('s1', 'c1', 900)], {
      c1: { mediaMs: 3000, reportedMs: 0 },
    });
    const views = watchViews(r);
    r.engine.start();
    await play(r, 600);
    // 1060 + 24 − 562.5, 3060 + 24 − 562.5, and the end of the range, 5080.5 − 562.5.
    expect(views.map(({ view }) => view)).toEqual([521.5, 2521.5, 4518]);
    // 225 − 34 at the cue and at the second landing; the last landing has no bound.
    expect(views.map(({ moveMs }) => moveMs)).toEqual([191, 191, undefined]);
  });
});

describe('references', () => {
  it('a reference outside a step is resolved at its dispatch, and the engine continues at once', async () => {
    const r = run([
      text(1, 40),
      speech('s0'),
      text(2, 2000),
      speech('s1'),
      refer('r', 'wb_1'),
      act('close', 'wb_close'),
      speech('s2'),
    ]);
    const views = watchViews(r);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4100);
    // Dispatched at 4,000 with the close right behind it: no wait of its own.
    expect([r.at('r'), r.at('close')]).toEqual([4000, 4000]);
    expect(views.map(({ view, at }) => [view, at])).toEqual([
      [1518, 2000],
      [16, 4000],
    ]);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
  });

  it('a reference to a drawing that is not on the board holds the view and is logged', async () => {
    const r = run([text(1, 40), speech('s0'), refer('r', 'wb_9'), speech('s1')]);
    const views = watchViews(r);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4100);
    expect(views).toEqual([]);
    expect(r.state()!.events[1]).toMatchObject({
      index: 2,
      target: null,
      view: 0,
      missing: ['wb_9'],
    });
    expect(mocks.warn.mock.calls.map((call) => call[0])).toEqual(['WB_REFER_TARGET_MISSING']);
  });

  describe('a reference naming a drawing stored earlier in its own step', () => {
    // The drawing at 3000 … 3060 moves the view to the end of the range (2518); the
    // reference to it then holds: its target is in the window.
    const scene = (): Action[] => [
      text(1, 40),
      text(2, 3000),
      refer('r', 'wb_2'),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ];

    it('at a slot of its own: the drawing has landed, so the reference resolves', async () => {
      const r = run(scene(), { c1: { mediaMs: 3000 } });
      const views = watchViews(r);
      r.engine.start();
      await play(r, 2500);
      expect([r.at('a-wb_2'), r.at('r')]).toEqual([900, 1800]);
      expect(r.state()!.events.map(({ index, view, missing }) => [index, view, missing])).toEqual([
        [0, 0, undefined],
        [1, 2518, undefined],
        [2, 2518, undefined],
      ]);
      expect(r.state()!.events[2]!.target!.elementIds).toEqual(['wb_2']);
      expect(views.map(({ view }) => view)).toEqual([2518]);
      expect(mocks.warn).not.toHaveBeenCalled();
    });

    it('in the same tick as its drawing (a flush): it still resolves, though the element is written a moment later', async () => {
      const r = run(scene(), { c1: { mediaMs: 3000, start: 'never' } });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(1000);
      r.audio.end(); // the sentence ends: the drawing and the reference land at once
      // The reference is resolved in the state, where its drawing already stands.
      expect([r.at('a-wb_2'), r.at('r')]).toEqual([1000, 1000]);
      expect(r.state()!.events[2]).toMatchObject({ index: 2, view: 2518 });
      expect(r.state()!.events[2]!.target!.elementIds).toEqual(['wb_2']);
      expect(r.state()!.events[2]).not.toHaveProperty('missing');
      await settle();
      expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
      expect(mocks.warn).not.toHaveBeenCalled();
    });

    it('after a seek past it: resolved in the replay as well, and nothing is logged', async () => {
      const r = run(scene());
      expect(await r.engine.jumpToAction(4, { autoplay: false })).toBe(true);
      expect(r.state()!.events.map((event) => event.view)).toEqual([0, 2518, 2518]);
      expect(r.record()!.view).toBe(2518);
      expect(mocks.warn).not.toHaveBeenCalled();
      // A reference is handed to no executor.
      expect(r.executed.map((entry) => entry.id)).toEqual(['a-wb_1', 'a-wb_2']);
    });

    it('a reference to a drawing that stands later in the list is not resolved, in linear play and after a seek alike', async () => {
      const forward = (): Action[] => [
        text(1, 40),
        refer('r', 'wb_2'),
        text(2, 3000),
        speech('s1', 'c1', 3000),
        speech('s2'),
      ];
      const r = run(forward(), { c1: { mediaMs: 3000, start: 'never' } });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(1000);
      r.audio.end();
      await settle();
      expect(r.state()!.events[1]).toMatchObject({ index: 1, target: null, missing: ['wb_2'] });
      // One line (plan §4.11 B): the code, the scene, the action's position and type.
      const line = ['WB_REFER_TARGET_MISSING', { sceneId: 'scene-1', index: 1, type: 'wb_refer' }];
      expect(mocks.warn.mock.calls).toEqual([line]);
      r.dispose();
      runs = [];
      endLectureBoard();
      mocks.warn.mockClear();
      const seek = run(forward());
      expect(await seek.engine.jumpToAction(4, { autoplay: false })).toBe(true);
      expect(mocks.warn.mock.calls).toEqual([line]);
    });
  });

  it('a reference never opens a board', async () => {
    const r = run([refer('r', 'wb_1'), speech('s0')]);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.at('r')).toBe(0);
    expect(r.record()).toBeNull();
    expect(r.state()!.lifecycle).toBe('closed');
  });
});

describe('one element taller than the window', () => {
  it('is logged once, however often it is the target', async () => {
    const tall = text(1, 100, { height: 900 });
    const r = run([
      tall,
      speech('s0'),
      refer('r1', 'wb_1'),
      speech('s1'),
      refer('r2', 'wb_1'),
      speech('s2'),
    ]);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(6100);
    expect(r.state()!.events.map((event) => event.limitation)).toEqual([
      'camera.oversized-element',
      'camera.oversized-element',
      'camera.oversized-element',
    ]);
    // One line (plan §4.11 B): the code, the scene, the action's position and type, and
    // the rule. It names the first landing that met the limitation.
    expect(mocks.warn.mock.calls).toEqual([
      [
        'WB_CAMERA_TARGET_OVERSIZED',
        { sceneId: 'scene-1', index: 0, type: 'wb_draw_text', rule: 'camera.oversized-element' },
      ],
    ]);
    // Fixed framing: the window's top on the element's top.
    expect(r.record()!.view).toBe(100);
  });
});

describe('the viewer and the teaching view', () => {
  it('`navigable` follows the mode, on the record the lifetime opened', async () => {
    const r = run([text(1, 40), speech('s0', 'c0', 2000), speech('s1')], {
      c0: { mediaMs: 2000 },
    });
    r.engine.start();
    await settle();
    expect(r.record()!.navigable).toBe(false);
    r.engine.pause();
    expect(r.record()!.navigable).toBe(true);
    r.engine.resume();
    expect(r.record()!.navigable).toBe(false);
    await vi.advanceTimersByTimeAsync(5000); // the lecture completes: idle
    expect(r.engine.getMode()).toBe('idle');
    expect(r.record()!.navigable).toBe(true);
  });

  it('a pause hands the view over: the record takes the state’s view, with no bound, and nothing stays queued', async () => {
    const r = run(
      [
        text(1, 40),
        speech('s0'),
        text(2, 2000),
        speech('s1'),
        refer('r1', 'wb_1'),
        text(3, 4000),
        refer('r2', 'wb_2'),
        speech('s2', 'c2', 3000),
        speech('s3'),
      ],
      { c2: { mediaMs: 3000, start: 'never' } },
    );
    const views = watchViews(r);
    r.engine.start();
    await play(r, 3980);
    await vi.advanceTimersByTimeAsync(1020);
    r.audio.end();
    await settle(); // the flush: 16 is written and not reported; 3518 and 1976 wait
    expect(views.map(({ view }) => view)).toEqual([1518, 16]);
    r.engine.pause();
    expect(r.record()!.view).toBe(1976);
    expect(r.record()).not.toHaveProperty('viewMoveMs');
    expect(r.record()!.navigable).toBe(true);
    // A frame that arrives now serves nothing: there is no queue any more.
    r.present();
    expect(views.map(({ view }) => view)).toEqual([1518, 16, 1976]);
    r.engine.resume();
    expect(r.record()!.navigable).toBe(false);
    expect(r.record()!.view).toBe(1976);
  });

  it('a resized container: the view is the fold of the same camera events in the new window', async () => {
    const r = run(TWO_TARGETS.actions);
    r.engine.start();
    await play(r, 7000);
    expect(r.record()!.view).toBe(838);
    const position = TWO_TARGETS.actions.length;
    // In a window of 1,000 the first three targets are all inside 0 … 1000, and the last
    // (1300 … 1380) asks for 1380 + 24 − 1000 = 404, which the range stops at
    // 1400.5 − 1000 = 400.5.
    r.present(1000);
    expect(r.record()!.view).toBe(400.5);
    expect(r.record()!.viewMoveMs).toBe(0);
    const folded = boardStateAt(TWO_TARGETS.actions as unknown as BoardOperation[], position, {
      height: 1000,
    });
    expect(r.state()!.view).toBe(folded.view);
    expect(r.state()!.target).toEqual(folded.target);
    expect(r.state()!.events).toEqual(folded.events);
    expect(r.state()!.events.map((event) => event.view)).toEqual([0, 0, 0, 400.5]);
    // The elements were not replayed.
    expect(r.executed.filter((entry) => entry.type === 'wb_draw_text')).toHaveLength(1);
  });

  it('a frame of another board serves nothing', async () => {
    const r = run(TWO_TARGETS.actions);
    const views = watchViews(r);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    r.present();
    await vi.advanceTimersByTimeAsync(5800); // 438 is written and waits; 16 and 838 queue
    lectureBoardFramePresented({ boardId: 'another-board', view: 438, windowHeight: 562.5 });
    expect(views.map(({ view }) => view)).toEqual([438]);
    // When the lecture ends the view is handed over: the record takes the state's view.
    await vi.advanceTimersByTimeAsync(600);
    expect(r.engine.getMode()).toBe('idle');
    expect(views.map(({ view }) => view)).toEqual([438, 838]);
  });
});
