/**
 * Unconditional playback continuity on the expandable runtime (whiteboard plan §4.11 A):
 * no board fault stops, pauses or delays the lesson beyond the bound of one operation, and
 * a board that failed is not on screen for the rest of its lifetime.
 *
 * Every case plays one scene with the real `PlaybackEngine` and the real `ActionEngine`,
 * and puts the fault into the action engine's own executor. In every case the test states
 * by hand: which sentences are spoken and when, that the mode never leaves `playing`
 * before the end, that the cursor passes every stored action once and in order, that
 * nothing is fetched or stored, and the one log line, which holds codes and ids only.
 *
 * Times: a sentence with no audio is read for 2,000 ms; a lecture `wb_open` waits 500 ms;
 * a delete waits 300, a close 700, a clear 380 + 55 for each drawing, a drawing no speech
 * follows 800. The bound of an awaited operation is that time plus 2,000 ms.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  /** A fault in the view rule at one landing of linear play. */
  rule: null as null | { index: number; how: 'view' | 'extent' | 'throw' },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: mocks.error, debug: vi.fn() }),
}));
vi.mock('@openmaic/dsl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@openmaic/dsl')>();
  return {
    ...actual,
    // The engine's own call of the transition function. The fold of a seek is untouched.
    applyBoardEvent: ((state, event) => {
      const fault = mocks.rule;
      if (!fault || event.type !== 'land' || event.index !== fault.index) {
        return actual.applyBoardEvent(state, event);
      }
      if (fault.how === 'throw') throw new Error('the view rule threw: secret board text');
      const next = actual.applyBoardEvent(state, event);
      return fault.how === 'view'
        ? { ...next, view: Number.NaN }
        : { ...next, extent: Number.POSITIVE_INFINITY };
    }) as typeof actual.applyBoardEvent,
  };
});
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

import { endLectureBoard, lectureBoardEpoch } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

import {
  act,
  BOARD_EXECUTORS,
  FAULT_TEXT,
  injectFault,
  isReplayCall,
  runScene,
  settle,
  speech,
  text,
  type BoardExecutorType,
  type BoardFault,
  type FakeClip,
  type Run,
} from './expandable-board-harness';
import { CONTINUITY_SLIDES } from './expandable-board-slides';

let runs: Run[] = [];
function run(actions: Action[], clips: Record<string, FakeClip> = {}, options = {}): Run {
  const r = runScene(actions, clips, options);
  runs.push(r);
  return r;
}

/** Everything a failure path could use to store or send something. */
const outside = {
  fetch: vi.fn(),
  storage: vi.fn(),
};

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  mocks.warn.mockClear();
  mocks.error.mockClear();
  mocks.rule = null;
  outside.fetch.mockClear();
  outside.storage.mockClear();
  vi.stubGlobal('fetch', outside.fetch);
  const storage = {
    getItem: outside.storage,
    setItem: outside.storage,
    removeItem: outside.storage,
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const said = (r: Run): [string, number][] =>
  r.spoken.map((entry) => [entry.text.split(' ')[0]!, entry.at]);
const cursor = (r: Run): number[] => r.progress.map((snapshot) => snapshot.actionIndex);
const upTo = (count: number): number[] => Array.from({ length: count }, (_, index) => index);
const lines = (): unknown[][] => mocks.warn.mock.calls;

/** What holds in every case, whatever the board did. */
function expectLessonWhole(r: Run, sentences: [string, number][], actions: number): void {
  expect(said(r)).toEqual(sentences);
  // The mode: playing from the start to the end. No pause, at any point.
  expect(r.modes).toEqual(['playing', 'idle']);
  // The cursor passed every stored action once, in stored order.
  expect(cursor(r)).toEqual(upTo(actions));
  // Nothing was sent or stored, and nothing was reported as an error.
  expect(outside.fetch).not.toHaveBeenCalled();
  expect(outside.storage).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
  // No line holds content: not the fault's text, not a board text, not a narration.
  const logged = JSON.stringify(lines());
  expect(logged).not.toContain(FAULT_TEXT);
  expect(logged).not.toContain('secret');
  expect(logged).not.toContain('line ');
  expect(logged).not.toContain('word');
}

/** The board is failed: not a shown board, so the parent renders the slide. */
function expectBoardGone(r: Run): void {
  expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
  expect(r.shown()).toMatchObject({ source: 'tutor', visible: false });
}

// ==================== A fault in each board executor ====================

/**
 * The action under test, at position 3:
 *
 *   0 open · 1 text wb_1 · 2 s0 · 3 X · 4 s1 · 5 text wb_9 · 6 s2
 *
 * The board opens 0 … 500; wb_1 lands with s0 at 500; X is dispatched at 2,500.
 */
const X: Record<BoardExecutorType, Action> = {
  wb_open: act('x', 'wb_open'),
  wb_draw_text: text(2, 140),
  wb_draw_shape: act('x', 'wb_draw_shape', {
    elementId: 'wb_2',
    groupId: 'wbg_1',
    shape: 'circle',
    x: 800,
    y: 100,
    width: 10,
    height: 10,
  }),
  wb_draw_chart: act('x', 'wb_draw_chart', {
    elementId: 'wb_2',
    chartType: 'bar',
    x: 60,
    y: 140,
    width: 300,
    height: 200,
    data: { labels: ['a'], legends: ['l'], series: [[1]] },
  }),
  wb_draw_latex: act('x', 'wb_draw_latex', {
    elementId: 'wb_2',
    groupId: 'wbg_1',
    latex: 'x = 1',
    x: 60,
    y: 140,
  }),
  wb_draw_table: act('x', 'wb_draw_table', {
    elementId: 'wb_2',
    groupId: 'wbg_1',
    data: [
      ['a', 'b'],
      ['c', 'd'],
    ],
    x: 500,
    y: 400,
    width: 200,
    height: 80,
  }),
  wb_draw_line: act('x', 'wb_draw_line', {
    elementId: 'wb_2',
    groupId: 'wbg_1',
    startX: 500,
    startY: 300,
    endX: 700,
    endY: 300,
  }),
  wb_draw_code: act('x', 'wb_draw_code', {
    elementId: 'wb_2',
    language: 'python',
    code: 'print(1)',
    x: 60,
    y: 140,
  }),
  wb_edit_code: act('x', 'wb_edit_code', {
    elementId: 'wb_2',
    operation: 'insert_after',
    content: 'x',
  }),
  wb_transform: act('x', 'wb_transform', { elementId: 'wb_1', kind: 'text', content: 'again' }),
  wb_delete: act('x', 'wb_delete', { elementId: 'wb_1' }),
  wb_clear: act('x', 'wb_clear'),
  wb_close: act('x', 'wb_close'),
};
const around = (x: Action): Action[] => [
  act('open', 'wb_open'),
  text(1, 40),
  speech('s0'),
  { ...x, id: 'x' } as Action,
  speech('s1'),
  text(9, 340),
  speech('s2'),
];
const TYPES = Object.keys(BOARD_EXECUTORS) as BoardExecutorType[];

/** Plays to 2,400 with the real executors, then arms the fault for X. */
async function playWithFault(type: BoardExecutorType, fault: BoardFault) {
  const r = run(around(X[type]));
  let armed = false;
  const seen = injectFault(r, type, fault, () => armed);
  r.engine.start();
  await vi.advanceTimersByTimeAsync(2400);
  expect(r.elementIds()).toEqual(['wb_1']);
  expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
  armed = true;
  return { r, seen };
}

describe.each(['throw', 'reject'] as const)('a %s in a board executor', (fault) => {
  it.each(TYPES)(
    '%s: the board is failed at once and leaves the screen; the lesson plays on',
    async (type) => {
      const { r, seen } = await playWithFault(type, fault);
      const epoch = lectureBoardEpoch();
      await vi.advanceTimersByTimeAsync(101); // X was dispatched at 2,500 and failed
      expect(seen.hits).toBe(1);
      expectBoardGone(r);
      expect(lectureBoardEpoch()).toBe(epoch + 1);
      // The sentence after X started at 2,500: the lesson did not wait for the board.
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
      ]);
      const failed = r.record();
      await vi.advanceTimersByTimeAsync(10000);
      // No later board action reached an executor: wb_9 was passed over.
      expect(seen.hits).toBe(1);
      expect(r.executed.filter((entry) => entry.id === 'a-wb_9')).toEqual([]);
      expect(r.elementIds()).toEqual(['wb_1']);
      // The record is the failed one to the end; only its `navigable` flag followed the mode.
      expect({ ...r.record(), navigable: undefined }).toEqual({ ...failed, navigable: undefined });
      expectBoardGone(r);
      expectLessonWhole(
        r,
        [
          ['s0', 500],
          ['s1', 2500],
          ['s2', 4500],
        ],
        7,
      );
      expect(lines()).toEqual([
        ['WB_PLAYBACK_ACTION_FAILED', { sceneId: 'scene-1', index: 3, type: X[type].type }],
      ]);
    },
  );
});

describe('a throw outside the executors', () => {
  it('the action engine itself throws when it is handed the operation: the same transition', async () => {
    const r = run(around(X.wb_delete));
    const execute = vi.mocked(r.actionEngine.execute);
    const handed = execute.getMockImplementation()!;
    execute.mockImplementation((action, options) => {
      if (action.id === 'x') throw new Error(FAULT_TEXT);
      return handed(action, options);
    });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(12000);
    expectBoardGone(r);
    expectLessonWhole(
      r,
      [
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4500],
      ],
      7,
    );
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_FAILED', { sceneId: 'scene-1', index: 3, type: 'wb_delete' }],
    ]);
  });

  it('a throw while a step is built: the speech of the step starts all the same', async () => {
    // The step of X cannot be scheduled. The cursor still goes to its speech.
    const r = run(around(X.wb_draw_text));
    const internals = r.engine as unknown as { reserveStep: (...args: unknown[]) => void };
    let armed = false;
    const reserve = internals.reserveStep.bind(r.engine);
    internals.reserveStep = (...args: unknown[]) => {
      if (armed) throw new Error(FAULT_TEXT);
      reserve(...args);
    };
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2400);
    armed = true;
    await vi.advanceTimersByTimeAsync(12000);
    expectBoardGone(r);
    expectLessonWhole(
      r,
      [
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4500],
      ],
      7,
    );
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_FAILED', { sceneId: 'scene-1', index: 3, type: 'wb_draw_text' }],
    ]);
  });
});

// ==================== A wait that never ends, and one that ends late ====================

describe('a bound on every awaited operation', () => {
  /** The awaited operations, with the wall time each one's executor takes at 1×. */
  const awaited: [BoardExecutorType, number][] = [
    ['wb_open', 500],
    ['wb_delete', 300],
    ['wb_close', 700],
    ['wb_clear', 435], // one drawing on the board: 380 + 55
    ['wb_draw_chart', 800],
    ['wb_draw_code', 850], // one line: 800 + 50
    ['wb_edit_code', 600],
  ];

  it.each(awaited)(
    '%s that never ends: the lesson goes on at its nominal time + 2,000 ms, with the board failed',
    async (type, nominal) => {
      const { r, seen } = await playWithFault(type, 'hang');
      const bound = nominal + 2000;
      await vi.advanceTimersByTimeAsync(100 + bound - 1); // 2,500 + bound − 1
      // Inside the bound the board is still shown, and the lesson waits as for any operation.
      expect(seen.hits).toBe(1);
      expect(r.record()!.failed).toBeUndefined();
      expect(said(r)).toEqual([['s0', 500]]);
      expect(lines()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expectBoardGone(r);
      expect(lines()).toEqual([
        ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 3, type: X[type].type }],
      ]);
      await vi.advanceTimersByTimeAsync(10000);
      expectLessonWhole(
        r,
        [
          ['s0', 500],
          ['s1', 2500 + bound],
          ['s2', 4500 + bound],
        ],
        7,
      );
      expect(lines()).toHaveLength(1);
    },
  );

  it('a drawing no speech follows is awaited too: 800 ms + 2,000', async () => {
    const r = run([act('open', 'wb_open'), text(1, 40), speech('s0'), text(2, 140)]);
    let armed = false;
    injectFault(r, 'wb_draw_text', 'hang', () => armed);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2400);
    armed = true;
    await vi.advanceTimersByTimeAsync(100 + 2799);
    expect(r.record()!.failed).toBeUndefined();
    expect(r.modes).toEqual(['playing']);
    await vi.advanceTimersByTimeAsync(1);
    expectBoardGone(r);
    await settle();
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 3, type: 'wb_draw_text' }],
    ]);
  });

  it('the open wait is media time: at 2× its bound is 250 + 2,000 ms', async () => {
    const r = run(around(X.wb_open), {}, { speed: { value: 2 } });
    // At 2×: the first open takes 250 ms, and each sentence is read for 1,000.
    let armed = false;
    injectFault(r, 'wb_open', 'hang', () => armed);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1200);
    armed = true; // X is dispatched at 1,250
    await vi.advanceTimersByTimeAsync(50 + 2249);
    expect(r.record()!.failed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expectBoardGone(r);
    expect(said(r)).toEqual([
      ['s0', 250],
      ['s1', 3500],
    ]);
  });

  it('a completion that arrives after its bound writes nothing', async () => {
    // The delete answers after 5,000 ms and then does its real work: it would remove wb_1.
    const { r } = await playWithFault('wb_delete', { lateMs: 5000 });
    await vi.advanceTimersByTimeAsync(100 + 2300); // 4,800: the bound passed
    expectBoardGone(r);
    expect(r.elementIds()).toEqual(['wb_1']);
    const failed = r.record();
    await vi.advanceTimersByTimeAsync(2700); // 7,500: the executor does its work now
    await settle();
    expect(r.elementIds()).toEqual(['wb_1']);
    expect({ ...r.record(), navigable: undefined }).toEqual({ ...failed, navigable: undefined });
    await vi.advanceTimersByTimeAsync(5000);
    expectLessonWhole(
      r,
      [
        ['s0', 500],
        ['s1', 4800],
        ['s2', 6800],
      ],
      7,
    );
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 3, type: 'wb_delete' }],
    ]);
  });

  it('an operation that ends inside its bound is not a failure', async () => {
    // It starts its real work 1,900 ms late and takes its own 300: 100 ms inside the bound.
    const { r } = await playWithFault('wb_delete', { lateMs: 1900 });
    await vi.advanceTimersByTimeAsync(100 + 1900 + 300);
    await settle();
    expect(r.record()!.failed).toBeUndefined();
    expect(r.elementIds()).toEqual([]); // the delete landed
    await vi.advanceTimersByTimeAsync(10000);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 4700],
      ['s2', 6700],
    ]);
    expect(r.elementIds()).toEqual(['wb_9']);
    expect(lines()).toEqual([]);
  });

  it('an entry of a step that never ends holds nothing: no wait, no failure, and the board stays', async () => {
    // A step entry is not awaited, so nothing is bounded: the lesson never waited for it.
    const { r, seen } = await playWithFault('wb_draw_text', 'hang');
    await vi.advanceTimersByTimeAsync(12000);
    expect(seen.hits).toBe(2); // wb_2 and, later, wb_9: neither was written
    expect(r.record()!.failed).toBeUndefined();
    expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
    expect(r.elementIds()).toEqual(['wb_1']);
    expectLessonWhole(
      r,
      [
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4500],
      ],
      7,
    );
    expect(lines()).toEqual([]);
  });
});

// ==================== A reconstruction that fails ====================

describe('a reconstruction that fails', () => {
  /** 0 open · 1 wb_1 · 2 s0 · 3 wb_2 · 4 s1 · 5 wb_3 · 6 s2 · 7 s3 */
  const scene = (): Action[] => [
    act('open', 'wb_open'),
    text(1, 40),
    speech('s0'),
    text(2, 140),
    speech('s1'),
    text(3, 240),
    speech('s2'),
    speech('s3'),
  ];

  it.each(['throw', 'reject'] as const)(
    'a replayed operation that %ss: an empty, closed, failed board in one write, and the destination plays',
    async (fault) => {
      const r = run(scene());
      // The second replayed drawing fails: the first is already in the draft.
      injectFault(r, 'wb_draw_text', fault, (action, options) => {
        return (action as Action).id === 'a-wb_2' && isReplayCall(options);
      });
      expect(await r.engine.jumpToAction(6, { autoplay: true })).toBe(true);
      await settle();
      // The draft was dropped: nothing of it reached the store.
      expect(r.writes[0]).toMatchObject({ runtime: 'expandable', open: false, failed: true });
      expect(r.writes.every((write) => write?.whiteboard.elements.length === 0)).toBe(true);
      expect(r.elementIds()).toEqual([]);
      expectBoardGone(r);
      expect(lines()).toEqual([
        ['WB_PLAYBACK_REPLAY_FAILED', { sceneId: 'scene-1', index: 3, type: 'wb_draw_text' }],
      ]);
      // The destination's step (wb_3 with s2) starts at once; its drawing opens nothing.
      await vi.advanceTimersByTimeAsync(6000);
      expect(said(r)).toEqual([
        ['s2', 0],
        ['s3', 2000],
      ]);
      expect(r.executed.filter((entry) => !entry.replay)).toEqual([]);
      expect(r.elementIds()).toEqual([]);
      expectBoardGone(r);
      expect(r.modes).toEqual(['playing', 'idle']);
      expect(r.engine.getSnapshot().actionIndex).toBe(8);
      expect(outside.fetch).not.toHaveBeenCalled();
      expect(JSON.stringify(lines())).not.toContain(FAULT_TEXT);
    },
  );

  it('a replayed operation that never ends is a failure after 2,000 ms, and the seek then completes', async () => {
    const r = run(scene());
    injectFault(r, 'wb_draw_text', 'hang', (action, options) => {
      return (action as Action).id === 'a-wb_2' && isReplayCall(options);
    });
    let done: boolean | null = null;
    void r.engine.jumpToAction(6, { autoplay: true }).then((result) => {
      done = result;
    });
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).toBeNull();
    expect(r.record()).toBeNull();
    expect(said(r)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expectBoardGone(r);
    expect(lines()).toEqual([
      ['WB_PLAYBACK_REPLAY_FAILED', { sceneId: 'scene-1', index: 3, type: 'wb_draw_text' }],
    ]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(said(r)).toEqual([
      ['s2', 2000],
      ['s3', 4000],
    ]);
  });

  it('a draft that does not agree with the fold: the same board, and one line with no position', async () => {
    const r = run([
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      act('erase', 'wb_delete', { elementId: 'wb_1' }),
      text(2, 140),
      speech('s1'),
      speech('s2'),
    ]);
    // The replay of the delete does nothing: the draft holds a drawing the timeline removed.
    r.dropped.when = (action, options) => action.id === 'erase' && options.silent === true;
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(r.writes).toHaveLength(1);
    expectBoardGone(r);
    expect(r.elementIds()).toEqual([]);
    expect(lines()).toEqual([['WB_PLAYBACK_REPLAY_FAILED', { sceneId: 'scene-1' }]]);
  });

  it('the failure stays with its lifetime: the next seek rebuilds the board', async () => {
    const r = run(scene());
    let armed = true;
    injectFault(r, 'wb_draw_text', 'throw', (action, options) => {
      return armed && (action as Action).id === 'a-wb_2' && isReplayCall(options);
    });
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expectBoardGone(r);
    armed = false;
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(r.record()!.failed).toBeUndefined();
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
  });

  it('when the cause is in the stored content, the rebuild fails again: the same fallback', async () => {
    const r = run(scene());
    injectFault(r, 'wb_draw_text', 'throw', (action, options) => {
      return (action as Action).id === 'a-wb_2' && isReplayCall(options);
    });
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(await r.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    // The step of the destination starts at wb_2, so the replay stops before it.
    expect(r.record()!.failed).toBeUndefined();
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(await r.engine.jumpToAction(7, { autoplay: false })).toBe(true);
    expectBoardGone(r);
    expect(lines().map((line) => line[0])).toEqual([
      'WB_PLAYBACK_REPLAY_FAILED',
      'WB_PLAYBACK_REPLAY_FAILED',
    ]);
  });
});

// ==================== A value that cannot be computed ====================

describe('a height or a view that cannot be computed', () => {
  /** 0 wb_1 at 40 · 1 s0 · 2 wb_2 at 3000 · 3 s1 · 4 wb_3 at 3100 · 5 s2 */
  const scene = (): Action[] => [
    text(1, 40),
    speech('s0'),
    text(2, 3000),
    speech('s1'),
    text(3, 3100),
    speech('s2'),
  ];
  const whole: [string, number][] = [
    ['s0', 0],
    ['s1', 2000],
    ['s2', 4000],
  ];

  it('a view that is not a finite number: the last valid view is kept, and the board stays shown', async () => {
    mocks.rule = { index: 2, how: 'view' };
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2100);
    // wb_2 landed and is drawn. Its view (3080.5 − 562.5 = 2518) could not be computed:
    // the view stays where it was, 0. The height is its own: 3000 + 60 + 20.5.
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.state()!.view).toBe(0);
    expect(r.record()).toMatchObject({ view: 0, extent: 3080.5 });
    expect(r.record()!.failed).toBeUndefined();
    expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
    expect(lines()).toEqual([
      ['WB_VIEW_COMPUTE_FAILED', { sceneId: 'scene-1', index: 2, type: 'wb_draw_text' }],
    ]);
    await vi.advanceTimersByTimeAsync(6000);
    // The next landing is computed again: wb_3 at 3100 … 3160, height 3180.5, view 2618.
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
    expect(r.record()).toMatchObject({ view: 2618, extent: 3180.5 });
    expectLessonWhole(r, whole, 6);
    expect(lines()).toHaveLength(1);
  });

  it('a height that is not a finite number: the last valid height is kept', async () => {
    mocks.rule = { index: 2, how: 'extent' };
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2100);
    // The step's height was reserved at its cue (3080.5): that is the last valid one.
    expect(r.state()!.extent).toBe(3080.5);
    expect(r.record()).toMatchObject({ extent: 3080.5, view: 2518 });
    expect(r.record()!.failed).toBeUndefined();
    expect(r.shown().visible).toBe(true);
    expect(lines()).toEqual([
      ['WB_VIEW_COMPUTE_FAILED', { sceneId: 'scene-1', index: 2, type: 'wb_draw_text' }],
    ]);
    await vi.advanceTimersByTimeAsync(6000);
    expectLessonWhole(r, whole, 6);
  });

  it('a throw inside the view rule: the state before is kept, and the drawing is still written', async () => {
    mocks.rule = { index: 2, how: 'throw' };
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2100);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.state()!.view).toBe(0);
    expect(r.record()!.view).toBe(0);
    expect(r.record()!.failed).toBeUndefined();
    expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
    expect(lines()).toEqual([
      ['WB_VIEW_COMPUTE_FAILED', { sceneId: 'scene-1', index: 2, type: 'wb_draw_text' }],
    ]);
    await vi.advanceTimersByTimeAsync(6000);
    expectLessonWhole(r, whole, 6);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });
});

// ==================== The same on a complete, a dependent and an unknown slide ====================

/**
 * The three slides of `expandable-board-slides.ts`, one for each standalone state:
 *
 *   0 open · 1 D1 · 2 s0 · 3 D2 · 4 s1 · 5 A · 6 D3 · 7 s2 · 8 close · 9 s3
 *
 * A is awaited for `a` ms: a clear of two drawings (490), a delete (300), a clear of one
 * drawing (435). Every case states the same thing for the three slides.
 */
describe.each(CONTINUITY_SLIDES)('on a $state slide', (slide) => {
  const { actions, second, awaited: awaitedType, awaitedMs: a } = slide;
  const healthy: [string, number][] = [
    ['s0', 500],
    ['s1', 2500],
    ['s2', 4500 + a],
    ['s3', 7200 + a],
  ];
  const afterFailure: [string, number][] = [
    ['s0', 500],
    ['s1', 2500],
    ['s2', 4500],
    ['s3', 6500],
  ];

  it('with no fault: every operation lands, and the timeline is the stored one', async () => {
    const r = run(actions);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(15000);
    expect(r.record()!.failed).toBeUndefined();
    expectLessonWhole(r, healthy, 10);
    expect(lines()).toEqual([]);
  });

  /**
   * Every board action of the slide, by its position, with the moment each sentence starts
   * when that action's executor fails. The failed action's own wait is not in the timeline,
   * and neither is the wait of any board action after it: each is passed at once.
   *
   * - The open (0) fails at 0: nothing opens, and s0 starts at once.
   * - D1 (1), D2 (3) and A (5) fail at 500, 2,500 and 4,500: the timeline up to there is the
   *   healthy one, and A's wait is gone.
   * - D3 (6) and the close (8) fail after A has taken its `a` ms.
   */
  const whenItFailsAt: [number, number[]][] = [
    [0, [0, 2000, 4000, 6000]],
    [1, [500, 2500, 4500, 6500]],
    [3, [500, 2500, 4500, 6500]],
    [5, [500, 2500, 4500, 6500]],
    [6, [500, 2500, 4500 + a, 6500 + a]],
    [8, [500, 2500, 4500 + a, 6500 + a]],
  ];

  describe.each(['throw', 'reject'] as const)('a %s in a board executor of the slide', (fault) => {
    it.each(whenItFailsAt)(
      'at action %s: one transition, and every later board action is passed over',
      async (index, starts) => {
        const failing = actions[index]!;
        const r = run(actions);
        // An executor that is handed its action fails for this action only. The open, the
        // clear and the close are handed none, and each runs once on these slides.
        injectFault(r, failing.type as BoardExecutorType, fault, (first) => {
          const id = (first as { id?: unknown } | undefined)?.id;
          return typeof id !== 'string' || id === failing.id;
        });
        r.engine.start();
        await vi.advanceTimersByTimeAsync(20000);
        expectBoardGone(r);
        expectLessonWhole(
          r,
          ['s0', 's1', 's2', 's3'].map((id, k) => [id, starts[k]!]),
          10,
        );
        expect(lines()).toEqual([
          ['WB_PLAYBACK_ACTION_FAILED', { sceneId: 'scene-1', index, type: failing.type }],
        ]);
      },
    );
  });

  it('the board is gone from the moment of the failure, not only at the end', async () => {
    const r = run(actions);
    injectFault(r, second, 'throw', (first) => (first as Action).id === 'a-wb_2');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2499);
    expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
    await vi.advanceTimersByTimeAsync(101);
    expectBoardGone(r);
    await vi.advanceTimersByTimeAsync(15000);
    expectBoardGone(r);
    expectLessonWhole(r, afterFailure, 10);
  });

  it('a rejection in the awaited operation: the lesson does not wait for it', async () => {
    const r = run(actions);
    injectFault(r, awaitedType, 'reject');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4600);
    expectBoardGone(r);
    expect(said(r)).toEqual(afterFailure.slice(0, 3));
  });

  it('a wait that never ends', async () => {
    const r = run(actions);
    injectFault(r, awaitedType, 'hang');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4500 + a + 2000 - 1);
    expect(r.record()!.failed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expectBoardGone(r);
    await vi.advanceTimersByTimeAsync(15000);
    expectLessonWhole(
      r,
      [
        ['s0', 500],
        ['s1', 2500],
        ['s2', 6500 + a],
        ['s3', 8500 + a],
      ],
      10,
    );
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 5, type: actions[5]!.type }],
    ]);
  });

  it('a completion that arrives after its bound writes nothing', async () => {
    // A answers 6,000 ms late and then does its real work, which would empty the board or
    // remove a drawing. Its bound passed at 4,500 + a + 2,000.
    const r = run(actions);
    injectFault(r, awaitedType, { lateMs: 6000 });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4500 + a + 2000);
    expectBoardGone(r);
    const drawings = r.elementIds();
    expect(drawings.length).toBeGreaterThan(0);
    const failed = r.record();
    await vi.advanceTimersByTimeAsync(15000); // the late work ran at 10,500
    expect(r.elementIds()).toEqual(drawings);
    expect({ ...r.record(), navigable: undefined }).toEqual({ ...failed, navigable: undefined });
    expectLessonWhole(
      r,
      [
        ['s0', 500],
        ['s1', 2500],
        ['s2', 6500 + a],
        ['s3', 8500 + a],
      ],
      10,
    );
    expect(lines()).toHaveLength(1);
  });

  it('a replay that throws, at a seek to the last sentence', async () => {
    const r = run(actions);
    injectFault(r, second, 'throw', (first, options) => {
      return (first as Action).id === 'a-wb_2' && isReplayCall(options);
    });
    expect(await r.engine.jumpToAction(9, { autoplay: true })).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expectBoardGone(r);
    expect(r.elementIds()).toEqual([]);
    expect(said(r)).toEqual([['s3', 0]]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([
      ['WB_PLAYBACK_REPLAY_FAILED', { sceneId: 'scene-1', index: 3, type: actions[3]!.type }],
    ]);
    expect(outside.fetch).not.toHaveBeenCalled();
  });

  it('a draft that does not agree with the fold, at a seek to the last sentence', async () => {
    // The replay of A does nothing: the draft holds what the timeline removed.
    const r = run(actions);
    r.dropped.when = (action, options) => action.id === 'a' && options.silent === true;
    expect(await r.engine.jumpToAction(9, { autoplay: true })).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expectBoardGone(r);
    expect(r.elementIds()).toEqual([]);
    expect(said(r)).toEqual([['s3', 0]]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(lines()).toEqual([['WB_PLAYBACK_REPLAY_FAILED', { sceneId: 'scene-1' }]]);
  });

  it('a view that is not a finite number: logged, and the board stays', async () => {
    mocks.rule = { index: 3, how: 'view' };
    const r = run(actions);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(15000);
    expect(r.record()!.failed).toBeUndefined();
    expectLessonWhole(r, healthy, 10);
    expect(lines()).toEqual([
      ['WB_VIEW_COMPUTE_FAILED', { sceneId: 'scene-1', index: 3, type: actions[3]!.type }],
    ]);
  });
});
