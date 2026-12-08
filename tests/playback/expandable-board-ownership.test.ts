/**
 * Ownership on the expandable runtime (whiteboard plan §4.11 A, "The token and the owner"):
 * a board operation writes only to the board of its own lifetime, and nothing that arrives
 * late can write to, open, reopen or fail the board that replaced its own.
 *
 * Every delayed path of §4.11 is put on both sides of each event that ends a lifetime:
 *
 * - the delayed part runs before the event: it lands, or it fails its own board;
 * - the delayed part runs after the event: not one store write, and no log line.
 *
 * The scenes share one start: the board opens 0 … 500, `wb_1` lands with the first
 * sentence at 500, and the operation of the path is dispatched at 2,500. The event comes at
 * 2,600, while that operation is in flight.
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

import { boardStateAt, type BoardOperation } from '@openmaic/dsl';

import { LONG_BOARD_300, longBoardActions } from '../../e2e/board-shots/fixture-long-boards';
import {
  endLectureBoard,
  lectureBoardEpoch,
  lectureBoardFramePresented,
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
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const lines = (): unknown[][] => mocks.warn.mock.calls;
const live = (...args: unknown[]): boolean => !isReplayCall(...args);
const contentOf = (r: Run, id: string): string =>
  (r.record()!.whiteboard.elements.find((element) => element.id === id) as { content: string })
    .content;

// ==================== The delayed paths ====================

interface DelayedPath {
  name: string;
  actions: Action[];
  clips?: Record<string, FakeClip>;
  /** Puts the delay into the action engine, where the path is not delayed by itself. */
  arm?: (r: Run) => void;
  /** Runs once the board exists (at 600). */
  ready?: (r: Run) => void;
  /** What is true of the board at 2,600, with the operation in flight. */
  inFlight: (r: Run) => void;
  /** How long after 2,600 the delayed part has run when nothing intervenes. */
  doneAfter: number;
  /** A callback of the path that arrives late, beside what the clock brings. */
  late?: (r: Run, old: { id: string; view: number }) => void;
  /** What the delayed part did to the board when nothing intervened. */
  landed: (r: Run) => void;
  /** The log line of a path whose delayed part is a board failure. */
  failure?: unknown[];
}

const start = (): Action[] => [act('open', 'wb_open'), text(1, 40), speech('s0')];
const end = (): Action[] => [speech('s1'), speech('s2')];
const erase = act('d', 'wb_delete', { elementId: 'wb_1' });

const PATHS: DelayedPath[] = [
  {
    // Real: the clear's cascade takes 380 + 55 ms; the board is emptied after it.
    name: 'the end of the clear animation (the rest of an awaited executor after its delay)',
    actions: [...start(), act('c', 'wb_clear'), ...end()],
    inFlight: (r) => {
      expect(r.record()).toMatchObject({ clearing: true });
      expect(r.elementIds()).toEqual(['wb_1']);
    },
    doneAfter: 400,
    landed: (r) => {
      expect(r.elementIds()).toEqual([]);
      expect(r.record()).toMatchObject({ clearing: false });
    },
  },
  {
    name: 'the result of an entry that was started without being awaited',
    actions: [...start(), text(2, 140), ...end()],
    arm: (r) =>
      injectFault(r, 'wb_draw_text', { lateMs: 1000 }, (action, options) => {
        return (action as Action).id === 'a-wb_2' && live(options);
      }),
    inFlight: (r) => expect(r.elementIds()).toEqual(['wb_1']),
    doneAfter: 1000,
    landed: (r) => expect(r.elementIds()).toEqual(['wb_1', 'wb_2']),
  },
  {
    // Real: a step of three on a clip of 3,000 ms lands at 0, 900 and 1,800 of the clip.
    name: 'a schedule timer of a step',
    actions: [
      ...start(),
      text(2, 140),
      text(3, 240),
      text(4, 340),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ],
    clips: { c1: { mediaMs: 3000 } },
    inFlight: (r) => expect(r.elementIds()).toEqual(['wb_1', 'wb_2']),
    doneAfter: 1800,
    landed: (r) => expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']),
  },
  {
    name: 'the end of a transform',
    actions: [
      ...start(),
      act('t', 'wb_transform', { elementId: 'wb_1', kind: 'text', content: 'again' }),
      ...end(),
    ],
    arm: (r) => injectFault(r, 'wb_transform', { lateMs: 1000 }, live),
    inFlight: (r) => expect(contentOf(r, 'wb_1')).toContain('line 1'),
    doneAfter: 1000,
    landed: (r) => expect(contentOf(r, 'wb_1')).toContain('again'),
  },
  {
    // Three distant drawings, with a canvas presenting: each view waits for a painted frame.
    name: 'a camera callback (a painted frame reported late)',
    actions: [
      ...start(),
      text(2, 3000),
      text(3, 6000),
      text(4, 9000),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ],
    clips: { c1: { mediaMs: 3000 } },
    ready: (r) => r.present(),
    // wb_2 at 3000 … 3060: its view is 3060 + 24 − 562.5. It waits for its frame.
    inFlight: (r) => expect(r.record()!.view).toBe(2521.5),
    doneAfter: 1800,
    late: (r, old) => {
      // The frame of the old board arrives now, and the canvas reports the board it shows.
      lectureBoardFramePresented({ boardId: old.id, view: old.view, windowHeight: 562.5 });
      r.present();
      r.present();
      r.present();
    },
    // Each frame releases the next view: 6060 + 24 − 562.5, then the end of the range
    // (9080.5 − 562.5).
    landed: (r) => expect(r.record()!.view).toBe(8518),
  },
  {
    name: 'a rejection that arrives late',
    actions: [...start(), erase, ...end()],
    arm: (r) => injectFault(r, 'wb_delete', { rejectAfterMs: 1000 }, live),
    inFlight: (r) => expect(r.record()!.failed).toBeUndefined(),
    doneAfter: 1000,
    landed: (r) => expect(r.record()).toMatchObject({ failed: true }),
    failure: ['WB_PLAYBACK_ACTION_FAILED', { sceneId: 'scene-1', index: 3, type: 'wb_delete' }],
  },
  {
    // A delete that never ends: its bound passes 300 + 2,000 ms after 2,500.
    name: 'a wait that never ends (its bound passes late)',
    actions: [...start(), erase, ...end()],
    arm: (r) => injectFault(r, 'wb_delete', 'hang', live),
    inFlight: (r) => expect(r.record()!.failed).toBeUndefined(),
    doneAfter: 2200,
    landed: (r) => expect(r.record()).toMatchObject({ failed: true }),
    failure: ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 3, type: 'wb_delete' }],
  },
];

/** Plays `path` to 2,600: its operation is in flight. */
async function inFlight(path: DelayedPath): Promise<Run> {
  const r = run(path.actions, path.clips);
  path.arm?.(r);
  r.engine.start();
  await vi.advanceTimersByTimeAsync(600);
  path.ready?.(r);
  await vi.advanceTimersByTimeAsync(2000);
  expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
  path.inFlight(r);
  return r;
}

// ==================== The events that end a lifetime ====================

interface LifetimeEnd {
  name: string;
  /** Ends the lifetime. Leaves the store's board as the next lifetime has it, at rest. */
  apply: (r: Run) => Promise<void>;
  /** What the store holds after it. */
  after: (r: Run) => void;
}

const EVENTS: LifetimeEnd[] = [
  {
    name: 'a seek',
    apply: async (r) => {
      // To the first sentence: the board is published open and empty, and the engine rests.
      expect(await r.engine.jumpToAction(2, { autoplay: false })).toBe(true);
    },
    after: (r) => {
      expect(r.record()).toMatchObject({ runtime: 'expandable', open: true });
      expect(r.record()!.failed).toBeUndefined();
      expect(r.elementIds()).toEqual([]);
    },
  },
  {
    name: 'a replay',
    apply: async (r) => {
      r.engine.stop();
      r.engine.start();
      await settle();
      r.engine.pause(); // the new lifetime has opened its board, and rests
    },
    after: (r) => {
      expect(r.record()).toMatchObject({ runtime: 'expandable', open: true });
      expect(r.record()!.failed).toBeUndefined();
      expect(r.elementIds()).toEqual([]);
    },
  },
  {
    name: 'a stop',
    apply: async (r) => {
      r.engine.stop();
    },
    after: (r) => expect(r.record()).toBeNull(),
  },
  {
    name: 'a slide change',
    apply: async (r) => {
      // The stage shows the next slide and its board is another engine's. The first engine
      // is dropped without a stop, so everything it still holds can fire.
      r.current.id = 'scene-2';
      endLectureBoard();
      const next = run(
        [act('open', 'wb_open'), speech('n0')],
        {},
        {
          sceneId: 'scene-2',
          current: r.current,
        },
      );
      next.engine.start();
      await settle();
      next.engine.pause();
    },
    after: (r) => {
      expect(r.record()).toMatchObject({ runtime: 'expandable', open: true, sceneId: 'scene-2' });
      expect(r.record()!.failed).toBeUndefined();
      expect(r.elementIds()).toEqual([]);
    },
  },
];

describe.each(PATHS)('$name', (path) => {
  it('with nothing in its way the delayed part lands', async () => {
    const r = await inFlight(path);
    await vi.advanceTimersByTimeAsync(path.doneAfter + 100);
    path.late?.(r, { id: r.record()!.whiteboard.id, view: r.record()!.view ?? 0 });
    path.landed(r);
    expect(lines()).toEqual(path.failure ? [path.failure] : []);
  });

  it.each(EVENTS)(
    'after $name it writes nothing: the board of the next lifetime is untouched',
    async (event) => {
      const r = await inFlight(path);
      const old = { id: r.record()!.whiteboard.id, view: r.record()!.view ?? 0 };
      await event.apply(r);
      event.after(r);
      const kept = r.record();
      const epoch = lectureBoardEpoch();
      // Everything the old lifetime still holds comes due.
      await vi.advanceTimersByTimeAsync(path.doneAfter + 100);
      path.late?.(r, old);
      await vi.advanceTimersByTimeAsync(12000);
      path.late?.(r, old);
      // Not one store write, no failure, no epoch raised, nothing logged.
      expect(r.record()).toBe(kept);
      expect(lectureBoardEpoch()).toBe(epoch);
      expect(lines()).toEqual([]);
      expect(mocks.error).not.toHaveBeenCalled();
    },
  );
});

describe.each(PATHS.filter((path) => path.failure))(
  '$name, when it has already failed its own board',
  (path) => {
    it.each(EVENTS)('$name starts a lifetime whose board has not failed', async (event) => {
      const r = await inFlight(path);
      await vi.advanceTimersByTimeAsync(path.doneAfter + 100);
      path.landed(r);
      expect(r.shown().visible).toBe(false);
      await event.apply(r);
      event.after(r);
      await vi.advanceTimersByTimeAsync(12000);
      event.after(r);
      expect(lines()).toEqual([path.failure]);
    });
  },
);

// ==================== A late open and a late reopen ====================

/** The whole of an operation, its implicit open included, arrives `ms` late. */
function delayOperation(r: Run, id: string, ms: number): void {
  const execute = vi.mocked(r.actionEngine.execute);
  const handed = execute.getMockImplementation()!;
  execute.mockImplementation((action, options) => {
    if (action.id !== id || isReplayCall(options)) return handed(action, options);
    return new Promise<void>((resolve) => setTimeout(resolve, ms)).then(() =>
      handed(action, options),
    );
  });
}

describe('a late open from an old lifetime creates nothing', () => {
  // No explicit open: the drawing opens the board itself, when it is handed over.
  const scene = (): Action[] => [text(1, 40), speech('s0'), speech('s1')];

  it('after a stop', async () => {
    const r = run(scene());
    delayOperation(r, 'a-wb_1', 1000);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.record()).toBeNull();
    r.engine.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.writes).toEqual([]);
    expect(lines()).toEqual([]);
  });

  it('after a seek to a place with no board', async () => {
    const r = run([speech('s'), ...scene()]);
    delayOperation(r, 'a-wb_1', 3000);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2100); // wb_1 was dispatched at 2,000
    expect(await r.engine.jumpToAction(0, { autoplay: false })).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.writes).toEqual([]);
    expect(r.record()).toBeNull();
  });

  it('after a slide change, with no board on the next slide', async () => {
    const r = run(scene());
    delayOperation(r, 'a-wb_1', 1000);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.current.id = 'scene-2';
    endLectureBoard();
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.writes).toEqual([]);
  });

  it('in its own lifetime the same late operation opens the board and draws', async () => {
    const r = run(scene());
    delayOperation(r, 'a-wb_1', 1000);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1100);
    expect(r.record()).toMatchObject({ runtime: 'expandable', open: true });
    expect(r.elementIds()).toEqual(['wb_1']);
  });
});

describe('a late reopen from an old lifetime leaves the board closed', () => {
  /** 0 open · 1 wb_1 · 2 s0 · 3 wb_2 · 4 s1 · 5 close · 6 s2 · 7 s3 */
  const scene = (): Action[] => [
    act('open', 'wb_open'),
    text(1, 40),
    speech('s0'),
    text(2, 140),
    speech('s1'),
    act('close', 'wb_close'),
    speech('s2'),
    speech('s3'),
  ];

  it('a drawing of the lifetime before arrives after a seek published the board closed', async () => {
    const r = run(scene());
    delayOperation(r, 'a-wb_2', 3000); // dispatched at 2,500, handed over at 5,500
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    // To the sentence after the close: the fold says closed, with both drawings.
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(r.record()).toMatchObject({ open: false });
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.shown()).toMatchObject({ source: 'tutor', visible: false });
    const kept = r.record();
    await vi.advanceTimersByTimeAsync(5000);
    // The late drawing neither reopened the board nor drew on it.
    expect(r.record()).toBe(kept);
    expect(lines()).toEqual([]);
  });

  it('in its own lifetime a drawing on a closed board reopens it, as before', async () => {
    const r = run([...scene().slice(0, 6), text(3, 240), speech('s2')]);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(5100); // the close ended at 5,200
    expect(r.record()).toMatchObject({ open: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(r.record()).toMatchObject({ open: true });
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });
});

// ==================== A pause is not the end of a lifetime ====================

describe('a pause in the middle of an operation', () => {
  it.each(['expandable', 'legacy'] as const)(
    'a clear completes, on the %s runtime: the board is emptied after its cascade',
    async (runtime) => {
      const r = run([...start(), act('c', 'wb_clear'), ...end()], {}, { runtime });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(2600);
      expect(r.record()).toMatchObject({ clearing: true });
      r.engine.pause();
      await vi.advanceTimersByTimeAsync(334); // 2,934: one ms before the cascade ends
      expect(r.elementIds()).toEqual(['wb_1']);
      await vi.advanceTimersByTimeAsync(1);
      expect(r.elementIds()).toEqual([]);
      expect(r.record()).toMatchObject({ clearing: false });
      expect(r.record()!.failed).toBeUndefined();
      // Nothing was dispatched while paused; the resume plays on from the next action.
      await vi.advanceTimersByTimeAsync(5000);
      expect(r.spoken.map((entry) => entry.text.split(' ')[0])).toEqual(['s0']);
      r.engine.resume();
      await settle();
      expect(r.spoken.map((entry) => entry.text.split(' ')[0])).toEqual(['s0', 's1']);
      expect(lines()).toEqual([]);
    },
  );

  it('a transform that was started before the pause writes its value after it', async () => {
    const r = run([
      ...start(),
      act('t', 'wb_transform', { elementId: 'wb_1', kind: 'text', content: 'again' }),
      ...end(),
    ]);
    injectFault(r, 'wb_transform', { lateMs: 1000 }, live);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    r.engine.pause(); // the generation advances; the epoch does not
    const owner = r.record()!.owner;
    await vi.advanceTimersByTimeAsync(1000);
    expect(contentOf(r, 'wb_1')).toContain('again');
    expect(r.record()!.owner).toEqual(owner);
    expect(r.record()!.failed).toBeUndefined();
    expect(lines()).toEqual([]);
  });

  it('a transform in the middle of its cross-fade is settled to its final value', async () => {
    const r = run([
      ...start(),
      act('t', 'wb_transform', { elementId: 'wb_1', kind: 'text', content: 'again' }),
      ...end(),
    ]);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2600);
    expect(contentOf(r, 'wb_1')).toContain('again');
    const settled = r.record()!.settle ?? 0;
    r.engine.pause();
    expect(r.record()!.settle).toBe(settled + 1);
    expect(contentOf(r, 'wb_1')).toContain('again');
  });

  it('nothing lands while paused: a step’s timers check the generation, as before', async () => {
    const path = PATHS[2]!;
    const r = await inFlight(path);
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(10000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    r.engine.resume();
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']);
  });
});

// ==================== Two engines, one store ====================

describe('an engine that was dropped without a stop', () => {
  it('writes no view and no flag into the board another engine drives', async () => {
    const first = await inFlight(PATHS[4]!); // three distant drawings, views waiting for frames
    first.current.id = 'scene-2';
    endLectureBoard();
    // The second engine starts at 2,600: its board opens to 3,100, and it plays four
    // sentences, to 11,100. The first engine's lecture ends at 7,500.
    const second = run(
      [
        act('open', 'wb_open'),
        text(1, 40),
        speech('n0'),
        text(2, 3000),
        speech('n1'),
        speech('n2'),
        speech('n3'),
      ],
      {},
      { sceneId: 'scene-2', current: first.current },
    );
    second.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    second.present(); // the canvas presents the second engine's board
    const views: (number | undefined)[] = [second.record()!.view];
    const unsubscribe = useCanvasStore.subscribe((state) => {
      const view = state.lectureBoard?.view;
      if (views[views.length - 1] !== view) views.push(view);
    });
    // To 8,000. The first engine's entries came due (3,400 and 4,300) and its mode became
    // idle (7,500), while the second engine is still playing.
    await vi.advanceTimersByTimeAsync(4800);
    second.present();
    unsubscribe();
    expect(first.modes).toEqual(['playing', 'idle']);
    // Only the second engine's own view was written: wb_2 at 3000, 3080.5 − 562.5.
    expect(views).toEqual([0, 2518]);
    // The flag that follows a mode is the second engine's: it plays, so the viewer cannot pan.
    expect(second.record()).toMatchObject({ sceneId: 'scene-2', navigable: false });
    expect(second.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(lines()).toEqual([]);
  });

  it('on the same slide: its later board actions write nothing into the board of the engine that replaced it', async () => {
    // Two engines of one scene, as after a rebuild on a released scene: the scene id and
    // the stage are the same, so only the lifetime tells their operations apart.
    const scene = (): Action[] => [
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      text(2, 140),
      speech('s1'),
      act('c', 'wb_clear'),
      speech('s2'),
    ];
    const first = run(scene());
    first.engine.start();
    await vi.advanceTimersByTimeAsync(600); // its board holds wb_1; s0 to 2,500
    // The second engine starts on the same scene without the first being stopped. Its
    // lifetime drops the board it finds and opens its own; it then rests.
    const second = run(scene());
    second.engine.start();
    await settle();
    second.engine.pause();
    const kept = second.record();
    expect(kept).toMatchObject({ runtime: 'expandable', open: true, sceneId: 'scene-1' });
    expect(second.elementIds()).toEqual([]);
    // The first engine plays on to its end: a drawing at 2,500 and a clear at 4,500, both
    // of which find no board of their own.
    await vi.advanceTimersByTimeAsync(8000);
    expect(first.modes).toEqual(['playing', 'idle']);
    expect(first.spoken.map((entry) => entry.text.split(' ')[0])).toEqual(['s0', 's1', 's2']);
    // Not one write reached the second engine's board.
    expect(second.record()).toBe(kept);
    expect(lines()).toEqual([]);
  });

  it('listens to no frame once its own lifetime is over', async () => {
    const r = await inFlight(PATHS[4]!);
    const id = r.record()!.whiteboard.id;
    r.engine.stop();
    lectureBoardFramePresented({ boardId: id, view: 2521.5, windowHeight: 562.5 });
    expect(r.record()).toBeNull();
    expect(r.state()).toBeNull();
  });
});

// ==================== A reconstruction is owned by its token ====================

describe('a reconstruction in slices', () => {
  const long = longBoardActions(LONG_BOARD_300) as unknown as Action[];
  const sentences = long.flatMap((action, index) => (action.type === 'speech' ? [index] : []));
  const last = sentences[sentences.length - 2]!;

  it('every store write from the reset to the publication is recorded: exactly one, the board', async () => {
    const r = run(long);
    const jump = r.engine.jumpToAction(last, { autoplay: false });
    for (let turn = 0; turn < 20; turn += 1) {
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(await jump).toBe(true);
    expect(r.writes).toHaveLength(1);
    expect(r.writes[0]).toMatchObject({ runtime: 'expandable', open: true });
    expect(r.writes[0]!.owner).toMatchObject({ sceneId: 'scene-1', epoch: lectureBoardEpoch() });
    expect(r.shown()).toMatchObject({ source: 'lecture', visible: true });
  });

  it('a seek during a reconstruction drops the draft and logs nothing', async () => {
    const r = run(long);
    const first = r.engine.jumpToAction(last, { autoplay: false });
    await vi.advanceTimersByTimeAsync(2); // between two slices
    expect(r.record()).toBeNull();
    const second = r.engine.jumpToAction(sentences[3]!, { autoplay: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(r.writes).toHaveLength(1);
    expect(r.record()!.failed).toBeUndefined();
    expect(lines()).toEqual([]);
  });

  it.each([
    ['a stop', (r: Run) => r.engine.stop()],
    [
      'a slide change',
      (r: Run) => {
        r.current.id = 'scene-2';
        endLectureBoard();
      },
    ],
    ['a question', (r: Run) => r.engine.handleUserInterrupt('why?')],
  ])(
    '%s during a reconstruction takes the lecture over: nothing is published, nothing fails, nothing is logged',
    async (_name, event) => {
      const r = run(long);
      const jump = r.engine.jumpToAction(last, { autoplay: false });
      await vi.advanceTimersByTimeAsync(2);
      event(r);
      await vi.advanceTimersByTimeAsync(50);
      expect(await jump).toBe(false);
      expect(r.writes).toEqual([]);
      expect(r.record()).toBeNull();
      expect(lines()).toEqual([]);
    },
  );

  // What cancels the rebuild without taking the lecture over. The seek still owns the
  // cursor, so it goes on at its destination; the board is absent for the rest of the
  // lifetime. A refused release is followed by the chrome root rebuilding the engine on
  // the released scene; until it does, the engine stands at a defined place.
  it.each([
    ['a refused re-read of the scene', () => lectureBoardRereadRefused('scene-1')],
    [
      'a released scene, which the engine refuses',
      (r: Run) => {
        const before = lectureBoardEpoch();
        expect(r.engine.adoptScene({ ...r.scene, actions: [...long] } as Scene)).toBe(false);
        // The epoch was raised before the refusal: the draft's token is stale.
        expect(lectureBoardEpoch()).toBe(before + 1);
      },
    ],
  ])(
    '%s during a reconstruction drops the draft, and the seek goes on at its destination with no board',
    async (_name, event) => {
      const r = run(long);
      const jump = r.engine.jumpToAction(last, { autoplay: false });
      await vi.advanceTimersByTimeAsync(2);
      event(r);
      await vi.advanceTimersByTimeAsync(50);
      expect(await jump).toBe(true);
      // Nothing was published, failed or logged.
      expect(r.writes).toEqual([]);
      expect(r.record()).toBeNull();
      expect(lines()).toEqual([]);
      // The engine stands at the destination, as after any paused seek.
      expect(r.engine.getMode()).toBe('idle');
      expect(r.engine.getSnapshot().actionIndex).toBe(last);
      expect(r.progress.map((snapshot) => snapshot.actionIndex)).toEqual([last]);
      // Play: the destination's sentence is spoken, and its drawings find no board.
      r.engine.continuePlayback();
      await vi.advanceTimersByTimeAsync(100);
      expect(r.spoken.map((entry) => entry.text)).toEqual([
        (long[last] as unknown as { text: string }).text,
      ]);
      expect(r.writes).toEqual([]);
      expect(lines()).toEqual([]);
    },
  );

  it('a refused re-read of another scene during a reconstruction changes nothing: the board is published', async () => {
    const r = run(long);
    const jump = r.engine.jumpToAction(last, { autoplay: false });
    await vi.advanceTimersByTimeAsync(2);
    const epoch = lectureBoardEpoch();
    lectureBoardRereadRefused('scene-x');
    expect(lectureBoardEpoch()).toBe(epoch);
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    expect(r.writes).toHaveLength(1);
    expect(r.record()).toMatchObject({ runtime: 'expandable', open: true });
    expect(r.record()!.failed).toBeUndefined();
  });

  it('the published board is the fold at the destination', async () => {
    const r = run(long);
    const jump = r.engine.jumpToAction(sentences[5]!, { autoplay: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    const fold = boardStateAt(long as unknown as BoardOperation[], r.engine['actionIndex'], {
      height: 562.5,
    });
    expect(r.elementIds().sort()).toEqual([...fold.live.keys()].sort());
    expect(r.record()).toMatchObject({ extent: fold.extent, view: fold.view });
  });
});
