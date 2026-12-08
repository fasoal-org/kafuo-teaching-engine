/**
 * The findings of the independent review of P8 (commit 9d5309eb) that are closed at the
 * playback engine, each with the sequence the review named:
 *
 * 1. a reference in the media time of a seek: on the legacy runtime a drawing before a
 *    reference is awaited, and the seek counts that against a capped effect as before; on
 *    the expandable runtime it lands with its speech;
 * 2. a reconstruction that is cancelled by something that does not take the lecture over
 *    leaves the lecture at the seek's destination, playing on if it was playing, and a
 *    dispatch that was held back is always issued;
 * 3. a question in the window of a seek returns to the place the seek was going to;
 * 4. the failure paths are total: a transition that throws itself stops nothing;
 * 6. a lifetime that is no longer the current one logs nothing.
 *
 * The scene scoping of a refused re-read (finding 2) is in
 * `tests/action/lecture-board-ownership.test.ts` and `expandable-board-release.test.ts`;
 * finding 5 in `expandable-board-recovery.test.ts`.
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

import { lectureStepRun, type BoardOperation } from '@openmaic/dsl';

import { LONG_BOARD_300, longBoardActions } from '../../e2e/board-shots/fixture-long-boards';
import type { ActionExecutionOptions } from '@/lib/action/engine';
import {
  endLectureBoard,
  lectureBoardEpoch,
  lectureBoardRereadRefused,
} from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  act,
  FAULT_TEXT,
  injectFault,
  isReplayCall,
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
let unsubscribes: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  mocks.warn.mockClear();
  mocks.error.mockClear();
});
afterEach(() => {
  for (const unsubscribe of unsubscribes) unsubscribe();
  unsubscribes = [];
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.useRealTimers();
});

const said = (r: Run): [string, number][] =>
  r.spoken.map((entry) => [entry.text.split(' ')[0]!, entry.at]);
const lines = (): unknown[][] => mocks.warn.mock.calls;
const both = ['legacy', 'expandable'] as const;

// ==================== Finding 1 ====================

describe('finding 1: a reference in the media time a seek counts', () => {
  /** The cap a seek gave the laser it restored, or null when it restored none. */
  function restoredCap(r: Run): number | null {
    const calls = vi.mocked(r.actionEngine.execute).mock.calls as [
      Action,
      ActionExecutionOptions | undefined,
    ][];
    const restore = calls.filter(
      ([action, options]) => action.type === 'laser' && options?.effectLifetime !== undefined,
    );
    const lifetime = restore[restore.length - 1]?.[1]?.effectLifetime as
      | { capMs: number | null }
      | undefined;
    return lifetime?.capMs ?? null;
  }
  const laser = act('l', 'laser', { elementId: 'e1' });

  /** 0 laser (its cap is 2,500 ms) · 1 a · 2 a reference to it · 3 s · 4 t */
  const withDrawing = (): Action[] => [
    laser,
    text(1, 40),
    refer('r', 'wb_1'),
    speech('s'),
    speech('t'),
  ];

  it('legacy: the drawing before the reference is awaited for 800 ms, and a seek to the sentence counts it, as before', async () => {
    const linear = run(withDrawing(), {}, { runtime: 'legacy' });
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(900);
    // The step run of the legacy runtime holds no reference: the drawing is not followed
    // by a speech, so it is drawn and awaited, and the sentence starts 800 ms in.
    expect(said(linear)).toEqual([['s', 800]]);
    linear.dispose();
    runs = [];
    endLectureBoard();

    const r = run(withDrawing(), {}, { runtime: 'legacy' });
    expect(await r.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    // 2,500 less the 800 ms linear play has used of it at the sentence.
    expect(restoredCap(r)).toBe(1700);
  });

  it('expandable: the drawing and the reference are one step with the sentence, so the whole cap is left', async () => {
    const linear = run(withDrawing());
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(said(linear)).toEqual([['s', 0]]);
    linear.dispose();
    runs = [];
    endLectureBoard();

    const r = run(withDrawing());
    expect(await r.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    expect(restoredCap(r)).toBe(2500);
  });

  it.each(both)(
    '%s: a reference no speech follows is passed at once, and the seek counts nothing for it',
    async (runtime) => {
      // 0 laser · 1 a reference · 2 close (700 ms) · 3 s · 4 t
      const actions = (): Action[] => [
        laser,
        refer('r', 'wb_1'),
        act('c', 'wb_close'),
        speech('s'),
        speech('t'),
      ];
      const linear = run(actions(), {}, { runtime });
      linear.engine.start();
      await vi.advanceTimersByTimeAsync(800);
      // Only the close holds the cursor.
      expect(said(linear)).toEqual([['s', 700]]);
      linear.dispose();
      runs = [];
      endLectureBoard();

      const r = run(actions(), {}, { runtime });
      expect(await r.engine.jumpToAction(3, { autoplay: false })).toBe(true);
      // 2,500 less the close's 700 ms.
      expect(restoredCap(r)).toBe(1800);
    },
  );
});

// ==================== Finding 2 ====================

describe('finding 2: a reconstruction that is cancelled from outside', () => {
  const long = longBoardActions(LONG_BOARD_300) as unknown as Action[];
  const sentences = long.flatMap((action, index) => (action.type === 'speech' ? [index] : []));
  const last = sentences[sentences.length - 2]!;
  const textOf = (index: number): string => (long[index] as unknown as { text: string }).text;

  it('during a playing seek: the lecture is not left at action 0 with nothing running; it plays on at the destination, with no board', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100); // the opening line is spoken
    r.writes.length = 0;
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2); // between two slices of the replay
    // Access to this scene has ended: the epoch is raised under the running rebuild.
    lectureBoardRereadRefused('scene-1');
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    // No board: nothing published, nothing failed, nothing logged.
    expect(r.writes).toEqual([]);
    expect(r.record()).toBeNull();
    expect(lines()).toEqual([]);
    // The lesson: playing, at the destination, with its sentence spoken.
    expect(r.engine.getMode()).toBe('playing');
    expect(r.engine.getSnapshot().actionIndex).toBe(last + 1);
    expect(r.spoken.map((entry) => entry.text)).toEqual([textOf(0), textOf(last)]);
    // It goes on to the end: 2,000 ms of the sentence, the close's 700, the closing line.
    await vi.advanceTimersByTimeAsync(6000);
    expect(r.spoken.map((entry) => entry.text)).toEqual([
      textOf(0),
      textOf(last),
      textOf(sentences[sentences.length - 1]!),
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(r.writes).toEqual([]);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('during a paused seek: the lecture rests at the destination, and a resume plays it', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.engine.pause();
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2);
    lectureBoardRereadRefused('scene-1');
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(true);
    expect(r.engine.getMode()).toBe('paused');
    expect(r.engine.getSnapshot().actionIndex).toBe(last);
    expect(r.record()).toBeNull();
    r.engine.resume();
    await settle();
    expect(r.spoken.map((entry) => entry.text)).toEqual([textOf(0), textOf(last)]);
  });

  describe('the rebuild after a release adopted in place', () => {
    /**
     * 0 open · 1 wb_1 · 2 s0 · 3 s1 · 4 s2, and released: · 5 s3
     *
     * The board opens 0 … 500; wb_1 lands with s0 at 500; s1 is spoken 2,500 … 4,500. The
     * release comes at 4,300: the released list shows the board at that place, so it is
     * rebuilt. The replay of wb_1 takes 500 ms here, so the rebuild runs to 4,800 and s1
     * ends inside it: the dispatch of s2 is held back.
     */
    const held = (): Action[] => [
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      speech('s1'),
      speech('s2'),
    ];
    async function releasedMidSentence(): Promise<Run> {
      const r = run(held());
      let slow = false;
      injectFault(r, 'wb_draw_text', { lateMs: 500 }, (_action, options) => {
        return slow && isReplayCall(options);
      });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(4300);
      expect(r.elementIds()).toEqual(['wb_1']);
      slow = true;
      expect(r.engine.adoptScene({ ...r.scene, actions: [...held(), speech('s3')] } as Scene)).toBe(
        true,
      );
      // The old record is dropped; the store holds no board while the rebuild runs.
      expect(r.record()).toBeNull();
      await vi.advanceTimersByTimeAsync(250); // 4,550: s1 has ended, its dispatch is held
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
      ]);
      return r;
    }

    it('when it completes: the board is published, and the held-back sentence starts then', async () => {
      const r = await releasedMidSentence();
      await vi.advanceTimersByTimeAsync(300); // 4,850
      expect(r.elementIds()).toEqual(['wb_1']);
      expect(r.record()!.failed).toBeUndefined();
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4800],
      ]);
    });

    it('when it is cancelled from outside: no board, and the held-back sentence starts all the same', async () => {
      const r = await releasedMidSentence();
      lectureBoardRereadRefused('scene-1'); // at 4,550, inside the rebuild
      await vi.advanceTimersByTimeAsync(300); // 4,850
      expect(r.record()).toBeNull();
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4800],
      ]);
      // And the lecture goes on to its end.
      await vi.advanceTimersByTimeAsync(5000);
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4800],
        ['s3', 6800],
      ]);
      expect(r.modes).toEqual(['playing', 'idle']);
      expect(lines()).toEqual([]);
      expect(mocks.error).not.toHaveBeenCalled();
    });

    it('when a stop ends the lifetime inside it: nothing is dispatched afterwards', async () => {
      const r = await releasedMidSentence();
      r.engine.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
      ]);
      expect(r.record()).toBeNull();
      expect(r.engine.getMode()).toBe('idle');
    });
  });
});

// ==================== Finding 3 ====================

describe('finding 3: a question between two slices of a seek', () => {
  const long = longBoardActions(LONG_BOARD_300) as unknown as Action[];
  const sentences = long.flatMap((action, index) => (action.type === 'speech' ? [index] : []));
  const last = sentences[sentences.length - 2]!;
  /** The sentence before the destination: the action that stands just before its step. */
  const before = sentences[sentences.length - 3]!;
  const textOf = (index: number): string => (long[index] as unknown as { text: string }).text;

  it('the step of the destination starts right after the sentence before it', () => {
    expect(lectureStepRun(long as unknown as BoardOperation[], last).start).toBe(before + 1);
  });

  it('the question returns to the place the seek was going to, not to the first action', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2); // the cursor is 0 for the whole window
    r.engine.handleUserInterrupt('why?');
    await vi.advanceTimersByTimeAsync(50);
    // The question took the lecture over: the seek is dropped with its draft.
    expect(await jump).toBe(false);
    expect(r.record()).toBeNull();
    expect(r.engine.getMode()).toBe('live');
    r.engine.handleEndDiscussion();
    // The saved place is the action before the destination's step: the sentence before.
    // The board is rebuilt from there when the lecture plays on.
    expect(r.engine.getSnapshot().actionIndex).toBe(before);
    r.engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(50);
    expect(r.spoken.map((entry) => entry.text)).toEqual([textOf(0), textOf(before)]);
    expect(r.record()!.failed).toBeUndefined();
    expect(r.elementIds().length).toBeGreaterThan(50);
    // Then the destination itself, 2,000 ms on.
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.spoken.map((entry) => entry.text)).toEqual([textOf(0), textOf(before), textOf(last)]);
  });

  it('paused, a seek, then a question: the same place', async () => {
    const r = run(long);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.engine.pause();
    const jump = r.engine.jumpToAction(last);
    await vi.advanceTimersByTimeAsync(2);
    r.engine.handleUserInterrupt('why?');
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(false);
    r.engine.handleEndDiscussion();
    expect(r.engine.getSnapshot().actionIndex).toBe(before);
  });

  // For comparison: the question that comes once the seek is over. On the legacy runtime
  // no question can come inside a seek, so this is the only case it has.
  it.each(both)(
    '%s, for comparison: a question right after a seek that has ended',
    async (runtime) => {
      // Paused: the seek rests before the destination's line, the question saves the
      // action before that, and the return goes to the sentence there: the one before.
      const paused = run(long, {}, { runtime });
      paused.engine.start();
      await vi.advanceTimersByTimeAsync(100);
      paused.engine.pause();
      const rested = paused.engine.jumpToAction(last);
      await vi.advanceTimersByTimeAsync(50);
      expect(await rested).toBe(true);
      paused.engine.handleUserInterrupt('why?');
      paused.engine.handleEndDiscussion();
      expect(paused.engine.getSnapshot().actionIndex).toBe(before);
      paused.dispose();
      runs = [];
      endLectureBoard();
      // Playing: the destination's sentence has been dispatched when the question comes,
      // so the question saves that sentence and the return replays it.
      const playing = run(long, {}, { runtime });
      playing.engine.start();
      await vi.advanceTimersByTimeAsync(100);
      const played = playing.engine.jumpToAction(last);
      await vi.advanceTimersByTimeAsync(50);
      expect(await played).toBe(true);
      expect(playing.spoken.map((entry) => entry.text)).toEqual([textOf(0), textOf(last)]);
      playing.engine.handleUserInterrupt('why?');
      playing.engine.handleEndDiscussion();
      expect(playing.engine.getSnapshot().actionIndex).toBe(last);
    },
  );
});

// ==================== Finding 4 ====================

describe('finding 4: a failure transition that throws itself', () => {
  /** A subscriber of the store that throws when it sees the board marked failed. */
  function throwOnFailure(): { thrown: number } {
    const seen = { thrown: 0 };
    unsubscribes.push(
      useCanvasStore.subscribe((state, before) => {
        if (state.lectureBoard?.failed && !before.lectureBoard?.failed) {
          seen.thrown += 1;
          throw new Error(FAULT_TEXT);
        }
      }),
    );
    return seen;
  }

  /** 0 open · 1 wb_1 · 2 s0 · 3 delete · 4 s1 · 5 s2 */
  const scene = (): Action[] => [
    act('open', 'wb_open'),
    text(1, 40),
    speech('s0'),
    act('d', 'wb_delete', { elementId: 'wb_1' }),
    speech('s1'),
    speech('s2'),
  ];

  it('at the bound of an awaited wait: the lecture goes on at the bound', async () => {
    const r = run(scene());
    const subscriber = throwOnFailure();
    injectFault(r, 'wb_delete', 'hang');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(12000);
    expect(subscriber.thrown).toBe(1);
    // The delete was dispatched at 2,500; its bound is 300 + 2,000 ms.
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 4800],
      ['s2', 6800],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    // The store held the failed record before it told its subscribers, and the line was
    // written.
    expect(r.record()).toMatchObject({ failed: true });
    expect(r.shown().visible).toBe(false);
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 3, type: 'wb_delete' }],
    ]);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('when an awaited operation rejects: the lecture goes on at once', async () => {
    const r = run(scene());
    const subscriber = throwOnFailure();
    injectFault(r, 'wb_delete', 'reject');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(8000);
    expect(subscriber.thrown).toBe(1);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
      ['s2', 4500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
  });

  it('when the bound of a wait cannot be worked out: the wait is bounded by the margin alone', async () => {
    const r = run(scene());
    injectFault(r, 'wb_delete', 'hang');
    const internals = r.engine as unknown as { boardOperationBoundMs: () => number };
    internals.boardOperationBoundMs = () => {
      throw new Error(FAULT_TEXT);
    };
    r.engine.start();
    await vi.advanceTimersByTimeAsync(12000);
    // The open at 0 waited its own 500 ms. The delete was dispatched at 2,500 and never
    // ended: the lecture went on 2,000 ms later, the margin, without the delete's 300.
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 4500],
      ['s2', 6500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(r.record()).toMatchObject({ failed: true });
    expect(lines()).toEqual([
      ['WB_PLAYBACK_ACTION_TIMEOUT', { sceneId: 'scene-1', index: 3, type: 'wb_delete' }],
    ]);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('when a step cannot be built: its speech starts all the same', async () => {
    // 0 open · 1 wb_1 · 2 s0 · 3 wb_2 · 4 s1
    const r = run([act('open', 'wb_open'), text(1, 40), speech('s0'), text(2, 140), speech('s1')]);
    const subscriber = throwOnFailure();
    const internals = r.engine as unknown as { reserveStep: (...args: unknown[]) => void };
    const reserve = internals.reserveStep.bind(r.engine);
    let armed = false;
    internals.reserveStep = (...args: unknown[]) => {
      if (armed) throw new Error(FAULT_TEXT);
      reserve(...args);
    };
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2400);
    armed = true;
    await vi.advanceTimersByTimeAsync(6000);
    expect(subscriber.thrown).toBe(1);
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
  });

  it('at the end of a seek whose replay fails: the seek does not reject, and the destination plays', async () => {
    const r = run(scene());
    const subscriber = throwOnFailure();
    injectFault(r, 'wb_draw_text', 'throw', (_action, options) => isReplayCall(options));
    await expect(r.engine.jumpToAction(4, { autoplay: true })).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(subscriber.thrown).toBe(1);
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 2000],
    ]);
    expect(r.record()).toMatchObject({ failed: true, open: false });
  });

  it('when the record cannot be written and the operation rejects later: no rejection is left unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      // 0 open · 1 wb_1 · 2 s0 · 3 close · 4 s1 · 5 s2
      const r = run([
        act('open', 'wb_open'),
        text(1, 40),
        speech('s0'),
        act('c', 'wb_close'),
        speech('s1'),
        speech('s2'),
      ]);
      // The close answers with a rejection 1,000 ms after it was started. The action
      // engine is given a plain function here, not a spy: a spy keeps the outcome of every
      // promise it returns, which is a handler, and no rejection would be left unhandled.
      const fault = { hits: 0 };
      const action = r.actionEngine as unknown as {
        execute: (action: Action, options?: ActionExecutionOptions) => Promise<void>;
      };
      const execute = action.execute.bind(r.actionEngine);
      action.execute = (operation, options) => {
        if (operation.type !== 'wb_close') return execute(operation, options);
        fault.hits += 1;
        return new Promise<void>((_resolve, reject) => {
          setTimeout(() => reject(new Error(FAULT_TEXT)), 1000);
        });
      };
      // The write the engine makes right after it starts the operation throws.
      let armed = false;
      const internals = r.engine as unknown as { writeBoardRecord: (...args: unknown[]) => void };
      const write = internals.writeBoardRecord.bind(r.engine);
      internals.writeBoardRecord = (...args: unknown[]) => {
        if (armed) throw new Error(FAULT_TEXT);
        write(...args);
      };
      r.engine.start();
      await vi.advanceTimersByTimeAsync(2400);
      armed = true;
      await vi.advanceTimersByTimeAsync(200); // the close was started at 2,500
      armed = false;
      expect(fault.hits).toBe(1);
      // The board failed at once, and the lecture did not wait for the operation.
      expect(r.record()).toMatchObject({ failed: true });
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
      ]);
      await vi.advanceTimersByTimeAsync(6000); // the rejection came at 3,500
      expect(said(r)).toEqual([
        ['s0', 500],
        ['s1', 2500],
        ['s2', 4500],
      ]);
      // Give the process the turn in which it reports a rejection nobody handled.
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(lines()).toEqual([
        ['WB_PLAYBACK_ACTION_FAILED', { sceneId: 'scene-1', index: 3, type: 'wb_close' }],
      ]);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

// ==================== Finding 6 ====================

describe('finding 6: a lifetime that is no longer the current one logs nothing', () => {
  /**
   * 0 open · 1 wb_1 · 2 s0 · 3 a reference to a drawing that is not on the board · 4 s1 ·
   * 5 a drawing with no usable place · 6 s2 · 7 a text taller than the window · 8 s3
   */
  const scene = (): Action[] => [
    act('open', 'wb_open'),
    text(1, 40),
    speech('s0'),
    refer('r', 'wb_9'),
    speech('s1'),
    text(2, 140, { x: 'left' }),
    speech('s2'),
    text(3, 700, { height: 900 }),
    speech('s3'),
  ];
  const whole: [string, number][] = [
    ['s0', 500],
    ['s1', 2500],
    ['s2', 4500],
    ['s3', 6500],
  ];

  it('the current lifetime writes each line, with codes and ids only', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(9000);
    expect(said(r)).toEqual(whole);
    expect(lines()).toEqual([
      ['WB_REFER_TARGET_MISSING', { sceneId: 'scene-1', index: 3, type: 'wb_refer' }],
      ['WB_DRAW_INVALID'],
      [
        'WB_CAMERA_TARGET_OVERSIZED',
        { sceneId: 'scene-1', index: 7, type: 'wb_draw_text', rule: 'camera.oversized-element' },
      ],
    ]);
  });

  it('after a refused re-read of the scene, the same list is dispatched to its end and no line is written', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    const kept = r.record();
    lectureBoardRereadRefused('scene-1');
    await vi.advanceTimersByTimeAsync(7400); // 8,000: every action was dispatched
    expect(said(r)).toEqual(whole);
    expect(r.record()).toBe(kept);
    expect(lines()).toEqual([]);
  });

  it('an engine that was dropped without a stop logs nothing while another engine drives the scene', async () => {
    const first = run(scene());
    first.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    // The second engine of the same scene starts, and rests on its own board.
    const second = run([act('open', 'wb_open'), speech('n0')]);
    second.engine.start();
    await settle();
    second.engine.pause();
    const kept = second.record();
    const epoch = lectureBoardEpoch();
    await vi.advanceTimersByTimeAsync(9000);
    expect(said(first)).toEqual(whole);
    expect(lines()).toEqual([]);
    expect(second.record()).toBe(kept);
    expect(lectureBoardEpoch()).toBe(epoch);
  });

  it('an operation that carries no token logs as before: the legacy runtime', async () => {
    const r = run(scene(), {}, { runtime: 'legacy' });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(600);
    lectureBoardRereadRefused('scene-1');
    await vi.advanceTimersByTimeAsync(9400);
    // The legacy runtime reads no reference and has no camera: the executor's own line.
    expect(lines()).toEqual([['WB_DRAW_INVALID']]);
  });
});
