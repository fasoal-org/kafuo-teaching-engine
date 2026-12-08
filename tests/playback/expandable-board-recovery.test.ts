/**
 * Timeline-accurate recovery on the expandable runtime (`lib/playback/engine.ts`): a seek,
 * a replay and a resume rebuild the board of the sentence boundary, and the destination's
 * step then runs through the same code as linear play.
 *
 * The equivalence is checked at the start of every sentence of every scenario of
 * `tests/fixtures/whiteboard-expandable/board-state.json` (the counter-examples the fold
 * must pass, with hand-stated heights and views): the state linear play has there, the
 * state a seek reconstructs, the fold of the stored list, and the stated numbers are the
 * same; so are the drawings in the store, and the landings of the sentence that follows.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

import {
  boardStateAt,
  lectureStepRun,
  type BoardOperation,
  type BoardState,
  type PPTElement,
} from '@openmaic/dsl';

import { LONG_BOARD_300, longBoardActions } from '../../e2e/board-shots/fixture-long-boards';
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

interface StatedState {
  position: number;
  lifecycle?: 'closed' | 'open';
  live?: string[];
  extent?: number;
  view?: number;
  eventCount?: number;
}
interface Scenario {
  name: string;
  window: { height: number };
  actions: Action[];
  states: StatedState[];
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

const stored = (actions: readonly Action[]): BoardOperation[] =>
  actions as unknown as BoardOperation[];
const speechIndexes = (actions: readonly Action[]): number[] =>
  actions.flatMap((action, index) => (action.type === 'speech' ? [index] : []));
const runStartOf = (actions: readonly Action[], line: number): number =>
  lectureStepRun(stored(actions), line).start;

/**
 * The drawings of a record as they are compared: everything the renderer is given, less
 * what only a landing in linear play carries (the frames of a formation and the value a
 * transform cross-fades from), and with one name for every id the board minted itself.
 */
function drawingsOf(elements: readonly PPTElement[], actions: readonly Action[]): unknown[] {
  const ids = new Set<string>();
  for (const action of actions) {
    const id = (action as { elementId?: unknown }).elementId;
    if (typeof id === 'string' && id !== '') ids.add(id).add(`${id}_label`);
  }
  return elements.map((element) => {
    const {
      formation: _formation,
      transformFrom: _from,
      ...kept
    } = element as PPTElement & {
      formation?: unknown;
      transformFrom?: unknown;
    };
    return { ...kept, id: ids.has(element.id) ? element.id : '(minted by the board)' };
  });
}

/** What of a state the equivalence compares: the whole state. */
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

let runs: Run[] = [];
function run(actions: Action[], clips: Record<string, FakeClip> = {}, options = {}): Run {
  const r = runScene(actions, clips, options);
  runs.push(r);
  return r;
}
function close(r: Run): void {
  r.dispose();
  runs.splice(runs.indexOf(r), 1);
  endLectureBoard();
}
const windowIs = (height: number): void =>
  lectureBoardFramePresented({ boardId: 'no-board', view: 0, windowHeight: height });

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  windowIs(562.5);
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  windowIs(562.5);
  vi.useRealTimers();
});

/**
 * Linear play of a whole scene, in steps of 50 ms. For each sentence: the board in the
 * store and the state right after its cue, and when each board operation of its step was
 * handed to its executor, counted from the cue.
 */
async function playLinear(actions: Action[]) {
  const r = run(actions);
  const lines = speechIndexes(actions);
  const atCue = new Map<number, { drawings: unknown[]; state: BoardState | null; at: number }>();
  r.engine.start();
  for (let step = 0; step < 4000 && r.engine.getMode() !== 'idle'; step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    while (atCue.size < r.spoken.length) {
      const line = lines[atCue.size]!;
      atCue.set(line, {
        drawings: drawingsOf(r.record()?.whiteboard.elements ?? [], actions),
        state: r.state(),
        at: r.spoken[atCue.size]!.at,
      });
    }
  }
  expect(r.engine.getMode()).toBe('idle');
  const landings = new Map<number, [string, number][]>();
  for (const line of lines) {
    const start = runStartOf(actions, line);
    const cue = atCue.get(line)!.at;
    landings.set(
      line,
      actions
        .slice(start, line)
        .map((action): [string, number] => [action.id, r.at(action.id)! - cue]),
    );
  }
  const linear = { boundary: r.boundary, atCue, landings, lines };
  close(r);
  return linear;
}

describe.each(scenarios.map((scenario) => [scenario.name, scenario] as const))(
  'equivalence: %s',
  (_name, scenario) => {
    const { actions } = scenario;

    it('linear play holds the fold of the stored list, and the stated numbers, at every position it dispatches', async () => {
      windowIs(scenario.window.height);
      const linear = await playLinear(actions);
      let compared = 0;
      for (const [position, state] of linear.boundary) {
        // The cursor goes from a step's first entry to its speech, which is dispatched at
        // the cue: only entry 0 has landed then, and the step's height is reserved. Every
        // other position is dispatched with everything before it landed.
        const start = runStartOf(actions, position);
        const landed = start < position ? start + 1 : position;
        expect(whole(state), `position ${position}`).toEqual(
          whole(boardStateAt(stored(actions), landed, scenario.window)),
        );
        compared += 1;
      }
      expect(compared).toBeGreaterThanOrEqual(linear.lines.length);
      for (const stated of scenario.states) {
        // A stated position that is a step's speech is stated with the whole step landed.
        if (runStartOf(actions, stated.position) < stated.position) continue;
        const state = linear.boundary.get(stated.position);
        if (!state) continue;
        if (stated.lifecycle) expect(state.lifecycle).toBe(stated.lifecycle);
        if (stated.live) expect([...state.live.keys()]).toEqual(stated.live);
        if (stated.extent !== undefined) expect(state.extent).toBe(stated.extent);
        if (stated.view !== undefined) expect(state.view).toBe(stated.view);
        if (stated.eventCount !== undefined) expect(state.events).toHaveLength(stated.eventCount);
      }
    });

    it('a seek to each sentence reconstructs the state of that boundary, and the step then plays as in linear play', async () => {
      windowIs(scenario.window.height);
      const linear = await playLinear(actions);
      for (const line of linear.lines) {
        const start = runStartOf(actions, line);
        const fold = boardStateAt(stored(actions), start, scenario.window);
        const r = run(actions);
        if (!r.engine.canJumpToAction(line)) {
          close(r);
          continue;
        }
        expect(await r.engine.jumpToAction(line, { autoplay: false })).toBe(true);
        const label = `sentence at ${line}`;

        // The whole state: the reconstruction, the fold, and what linear play had there.
        expect(whole(r.state()), label).toEqual(whole(fold));
        expect(whole(r.state()), label).toEqual(whole(linear.boundary.get(start) ?? null));
        // One store write for the board, or none when no board operation stands before.
        expect(r.writes.length, label).toBeLessThanOrEqual(1);
        // Nothing of the destination's step is on the board, and nothing the timeline
        // removed: the drawings in the store are the fold's.
        const published = r.record();
        const ids = (published?.whiteboard.elements ?? []).map((element) => element.id);
        for (const id of ids.filter((id) => id.startsWith('wb_'))) {
          expect(fold.live.has(id), `${label}: ${id} is on the board in the fold`).toBe(true);
        }
        if (published) {
          expect(published.runtime).toBe('expandable');
          expect(published.open).toBe(fold.lifecycle === 'open');
          expect(published.extent).toBe(fold.extent);
          expect(published.view).toBe(fold.view);
          expect(published.navigable).toBe(true);
        } else {
          expect(fold.lifecycle).toBe('closed');
        }
        // The reported position is the sentence; the cursor waits where its step starts.
        expect(r.engine.getSnapshot().actionIndex).toBe(line);
        expect(r.progress.map((snapshot) => snapshot.actionIndex)).toEqual([line]);

        // The step runs through the linear code: right after the cue the store holds the
        // drawings linear play held there, and the state is the same.
        r.engine.continuePlayback();
        await settle();
        const cue = linear.atCue.get(line)!;
        expect(drawingsOf(r.record()?.whiteboard.elements ?? [], actions), label).toEqual(
          cue.drawings,
        );
        expect(whole(r.state()), label).toEqual(whole(cue.state));
        // And its later entries land at the same offsets from the cue.
        const resumedAt = r.spoken[0]!.at;
        await vi.advanceTimersByTimeAsync(1990);
        const landed = actions
          .slice(start, line)
          .map((action): [string, number | undefined] => [action.id, r.at(action.id)])
          .map(([id, at]) => [id, at === undefined ? undefined : at - resumedAt]);
        expect(landed, label).toEqual(linear.landings.get(line));
        // No position before the sentence was ever reported.
        expect(Math.min(...r.progress.map((snapshot) => snapshot.actionIndex))).toBe(line);
        close(r);
      }
    });
  },
);

describe('the publication', () => {
  // Three sentences, each with a drawing; the third has a step of two.
  const scene = (): Action[] => [
    act('open', 'wb_open'),
    text(1, 40),
    speech('s0'),
    text(2, 700),
    speech('s1'),
    text(3, 1400),
    text(4, 2100),
    speech('s2'),
    speech('s3'),
  ];

  it('is one store write: the store holds no lecture board from the reset to the publication', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(3000); // a board is in the store
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    r.writes.length = 0;
    const old = r.record()!.whiteboard.id;
    expect(await r.engine.jumpToAction(7, { autoplay: false })).toBe(true);
    // The reset settles the old board and drops it, as on the legacy runtime. From the
    // drop on the store holds no lecture board, until the one write that publishes.
    expect(r.writes).toHaveLength(3);
    expect(r.writes[0]!.whiteboard.id).toBe(old);
    expect(r.writes[1]).toBeNull();
    const published = r.writes[2]!;
    expect(published.whiteboard.id).not.toBe(old);
    expect(published.whiteboard.elements.map((element) => element.id)).toEqual(['wb_1', 'wb_2']);
    // The step of the destination (wb_3, wb_4) is not on it: it plays through the linear code.
    expect(published).toMatchObject({ runtime: 'expandable', open: true, navigable: true });
    // 700 + 60 + 20.5, and the view that showed the second drawing: the end of the range.
    expect(published.extent).toBe(780.5);
    expect(published.view).toBe(218);
    // Its band index is built with it.
    expect(published.index).toBeDefined();
  });

  it('writes nothing when no board operation stands before the destination', async () => {
    const r = run([speech('s0'), text(1, 40), speech('s1')]);
    expect(await r.engine.jumpToAction(2, { autoplay: false })).toBe(true);
    expect(r.writes).toEqual([]);
    expect(r.record()).toBeNull();
    // The step of the destination starts at action 1: nothing of it is drawn.
    expect(r.executed).toEqual([]);
    expect(r.engine.getSnapshot().actionIndex).toBe(2);
  });

  it('a board the fold says is closed is published closed, with its drawings', async () => {
    const r = run([
      text(1, 40),
      speech('s0'),
      act('close', 'wb_close'),
      speech('s1'),
      text(2, 140),
      speech('s2'),
    ]);
    expect(await r.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    expect(r.record()).toMatchObject({ open: false, runtime: 'expandable' });
    expect(r.elementIds()).toEqual(['wb_1']);
  });

  it('with autoplay the published board is not navigable, and the step starts at once', async () => {
    const r = run(scene());
    expect(await r.engine.jumpToAction(7, { autoplay: true })).toBe(true);
    await settle();
    expect(r.writes[0]).toMatchObject({ navigable: false });
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']);
  });

  it('a paused seek stays where the step starts: nothing of the destination is on the board', async () => {
    const r = run(scene());
    expect(await r.engine.jumpToAction(7, { autoplay: false })).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.engine.getSnapshot().actionIndex).toBe(7);
  });
});

describe('a draft that does not agree with the fold', () => {
  const scene = (): Action[] => [
    text(1, 40),
    speech('s0'),
    act('erase', 'wb_delete', { elementId: 'wb_1' }),
    text(2, 140),
    speech('s1'),
    text(3, 240),
    speech('s2'),
    text(4, 340),
    speech('s3'),
  ];

  /** A replayed operation does nothing: the draft is not the board the timeline describes. */
  function failingReplay(r: Run, id: string): void {
    r.dropped.when = (action, options) => action.id === id && options.silent === true;
  }

  /** What every board reader resolves: `visible` false means the slide is rendered. */
  const shown = (r: Run) => r.shown();

  // P8 (plan §4.11, "Reconstruction is atomic"): a draft that does not agree with the fold
  // is dropped and is a board failure. The record is published empty, closed and failed,
  // so no later action of that lifetime can open a board. It replaces the P6 stand-in,
  // which published nothing and kept the failure in the engine.
  it('is dropped: an empty, closed, failed board is published in one write, it is never shown, and the destination sentence plays', async () => {
    const r = run(scene());
    failingReplay(r, 'erase');
    expect(await r.engine.jumpToAction(6, { autoplay: true })).toBe(true);
    await settle();
    // One write creates the record. The only later write is its `navigable` flag, which
    // follows the engine's mode and is written directly (plan §4.11, "What is not checked").
    const boardOf = (write: (typeof r.writes)[number]) => ({
      id: write?.whiteboard.id,
      open: write?.open,
      failed: write?.failed,
      drawings: write?.whiteboard.elements.length,
    });
    const failedBoard = { id: r.writes[0]!.whiteboard.id, open: false, failed: true, drawings: 0 };
    expect(r.writes.map(boardOf)).toEqual([failedBoard, failedBoard]);
    expect(r.writes.map((write) => write?.navigable)).toEqual([undefined, false]);
    expect(r.record()).toMatchObject({
      sceneId: 'scene-1',
      runtime: 'expandable',
      open: false,
      failed: true,
    });
    expect(r.elementIds()).toEqual([]);
    expect(shown(r)).toMatchObject({ source: 'tutor', visible: false });
    // The sentence plays, and no board operation is dispatched for the rest of the lifetime.
    expect(r.spoken.map((entry) => entry.text.split(' ')[0])).toEqual(['s2']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.spoken.map((entry) => entry.text.split(' ')[0])).toEqual(['s2', 's3']);
    expect(r.executed.filter((entry) => !entry.replay)).toEqual([]);
    // The lecture ended (idle): the flag follows the mode once more, and nothing else changed.
    expect(r.writes.map(boardOf)).toEqual([failedBoard, failedBoard, failedBoard]);
    expect(r.writes.map((write) => write?.navigable)).toEqual([undefined, false, true]);
    expect(r.record()).toMatchObject({ open: false, failed: true });
    expect(r.elementIds()).toEqual([]);
    expect(shown(r).visible).toBe(false);
    expect(r.engine.getMode()).toBe('idle');
  });

  it('a board that was rebuilt with the wrong lifecycle is dropped in the same way', async () => {
    const r = run([
      text(1, 40),
      speech('s0'),
      act('close', 'wb_close'),
      speech('s1'),
      speech('s2'),
    ]);
    failingReplay(r, 'close');
    expect(await r.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect(r.writes).toHaveLength(1);
    expect(r.record()).toMatchObject({ runtime: 'expandable', open: false, failed: true });
    expect(r.elementIds()).toEqual([]);
    expect(shown(r).visible).toBe(false);
  });

  it('the next seek starts a new lifetime and publishes a board that has not failed', async () => {
    const r = run(scene());
    failingReplay(r, 'erase');
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(r.record()).toMatchObject({ failed: true });
    r.dropped.when = null;
    expect(await r.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(r.elementIds()).toEqual(['wb_2']);
    expect(r.record()!.failed).toBeUndefined();
    expect(shown(r)).toMatchObject({ source: 'lecture', visible: true });
  });
});

describe('a drawing the executor skips as invalid', () => {
  // The second drawing has no usable place: its executor refuses it. A connector to it is
  // refused in turn, with its label.
  const scene = (): Action[] => [
    text(1, 40),
    speech('s0'),
    text(2, 140, { x: 'left' }),
    speech('s1'),
    act('a-wb_3', 'wb_draw_line', {
      elementId: 'wb_3',
      groupId: 'wbg_1',
      from: 'wb_1',
      to: 'wb_2',
      label: 'ينتج',
    }),
    speech('s2'),
    text(4, 340),
    speech('s3'),
  ];

  it('is missing in linear play and after a seek alike, and the seek still publishes the board', async () => {
    const linear = run(scene());
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(6100); // the fourth sentence has started
    expect(linear.elementIds()).toEqual(['wb_1', 'wb_4']);
    const state = linear.state()!;
    // The state follows the stored list: the refused drawings are on the board in it.
    expect([...state.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label', 'wb_4']);
    close(linear);

    const seek = run(scene());
    expect(await seek.engine.jumpToAction(7, { autoplay: false })).toBe(true);
    expect(seek.writes).toHaveLength(1);
    expect(seek.elementIds()).toEqual(['wb_1']);
    expect([...seek.state()!.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    seek.engine.continuePlayback();
    await settle();
    expect(seek.elementIds()).toEqual(['wb_1', 'wb_4']);
    expect(whole(seek.state())).toEqual(whole(state));
  });
});

describe('a reconstruction in slices', () => {
  const long = longBoardActions(LONG_BOARD_300) as unknown as Action[];
  const lines = speechIndexes(long);

  it('gives the event loop back between slices, and the store holds no board until the publication', async () => {
    const r = run(long);
    const last = lines[lines.length - 2]!; // the last sentence with the board on it
    let done: boolean | null = null;
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    const jump = r.engine.jumpToAction(last, { autoplay: false }).then((result) => {
      done = result;
    });
    await settle();
    // The replay is not one block: it stopped at the end of its first slice.
    expect(done).toBeNull();
    for (let turn = 0; turn < 100 && done === null; turn += 1) {
      expect(r.record()).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
    }
    await jump;
    expect(done).toBe(true);
    // One wait of 0 ms after every 50 board operations handed to an executor. A reference
    // is resolved in the state and is handed to none.
    const operations = long
      .slice(0, runStartOf(long, last))
      .filter((action) => action.type.startsWith('wb_') && action.type !== 'wb_refer').length;
    // 272 of them stand before the last step: a wait before the 51st, the 101st, the
    // 151st, the 201st and the 251st.
    expect(operations).toBe(272);
    expect(timeouts.mock.calls.filter((call) => call[1] === 0)).toHaveLength(5);
    expect(r.executed.every((entry) => entry.replay && entry.type !== 'wb_refer')).toBe(true);
    timeouts.mockRestore();
    expect(r.writes).toHaveLength(1);
    const fold = boardStateAt(stored(long), runStartOf(long, last), { height: 562.5 });
    expect(whole(r.state())).toEqual(whole(fold));
    expect(r.elementIds().sort()).toEqual([...fold.live.keys()].sort());
    expect(r.record()!.extent).toBe(fold.extent);
    expect(r.record()!.extent).toBeGreaterThan(19000);
  });

  it('a seek to the last sentence and back to the first: one publication each, the state of each boundary', async () => {
    const r = run(long);
    const last = lines[lines.length - 2]!;
    const first = r.engine.jumpToAction(last, { autoplay: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(await first).toBe(true);
    expect(r.writes).toHaveLength(1);
    r.writes.length = 0;
    const back = r.engine.jumpToAction(lines[1]!, { autoplay: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(await back).toBe(true);
    // The tall board is settled and dropped; then the first sentence's board is published.
    expect(r.writes.map((write) => write === null)).toEqual([false, true, false]);
    const fold = boardStateAt(stored(long), runStartOf(long, lines[1]!), { height: 562.5 });
    expect(whole(r.state())).toEqual(whole(fold));
    expect(r.record()!.extent).toBe(fold.extent);
  });

  it('a seek during a reconstruction drops the first draft: only the newer one is published', async () => {
    const r = run(long);
    const last = lines[lines.length - 2]!;
    const first = r.engine.jumpToAction(last, { autoplay: false });
    await vi.advanceTimersByTimeAsync(2); // the first replay is between two slices
    const second = r.engine.jumpToAction(lines[3]!, { autoplay: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(r.writes).toHaveLength(1);
    const fold = boardStateAt(stored(long), runStartOf(long, lines[3]!), { height: 562.5 });
    expect(r.elementIds().sort()).toEqual([...fold.live.keys()].sort());
  });

  it('a stop during a reconstruction publishes nothing', async () => {
    const r = run(long);
    const jump = r.engine.jumpToAction(lines[lines.length - 2]!, { autoplay: false });
    await vi.advanceTimersByTimeAsync(2);
    r.engine.stop();
    await vi.advanceTimersByTimeAsync(50);
    expect(await jump).toBe(false);
    expect(r.writes).toEqual([]);
  });
});

describe('the board lifetime and its runtime', () => {
  const scene = (): Action[] => [
    text(1, 40),
    speech('s0'),
    text(2, 140),
    speech('s1'),
    text(3, 240),
    speech('s2'),
  ];

  it('asks each provider once at the start of each lifetime: a first play, a seek, and a play after a stop', async () => {
    const r = run(scene());
    expect(r.provider).toHaveBeenCalledTimes(0);
    r.engine.continuePlayback(); // a first play
    await settle();
    expect(r.provider).toHaveBeenCalledTimes(1);
    expect(r.actionProvider).toHaveBeenCalledTimes(1);
    r.engine.pause();
    r.engine.resume(); // a pause is not the end of a lifetime
    expect(r.provider).toHaveBeenCalledTimes(1);
    await r.engine.jumpToAction(3, { autoplay: false }); // a seek
    expect(r.provider).toHaveBeenCalledTimes(2);
    expect(r.actionProvider).toHaveBeenCalledTimes(2);
    r.engine.resume(); // the play after a paused seek continues the seek's lifetime
    await settle();
    expect(r.provider).toHaveBeenCalledTimes(2);
    r.engine.stop();
    r.engine.start();
    await settle();
    expect(r.provider).toHaveBeenCalledTimes(3);
    expect(r.actionProvider).toHaveBeenCalledTimes(3);
  });

  it('a play after a seek made while idle continues the board the seek published', async () => {
    const r = run(scene());
    expect(await r.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    expect(r.engine.getMode()).toBe('idle');
    const published = r.record()!.whiteboard.id;
    r.engine.continuePlayback();
    await settle();
    expect(r.provider).toHaveBeenCalledTimes(1);
    expect(r.record()!.whiteboard.id).toBe(published);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
  });

  it('is expandable only when both engines’ providers say so', async () => {
    const r = run(scene(), {}, { runtime: 'expandable', actionRuntime: 'legacy' });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.state()).toBeNull();
    expect(r.record()).not.toHaveProperty('runtime');
    expect(r.provider).toHaveBeenCalledTimes(1);
    expect(r.actionProvider).toHaveBeenCalledTimes(1);
  });

  it('a board never changes runtime while it is shown: the answer is kept for the lifetime', async () => {
    let answer: 'legacy' | 'expandable' = 'legacy';
    const r = run(scene());
    r.provider.mockImplementation(() => answer);
    r.actionProvider.mockImplementation(() => answer);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.record()).not.toHaveProperty('runtime');
    answer = 'expandable'; // the session's selection arrives late
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.record()).not.toHaveProperty('runtime');
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    // It applies from the next lifetime.
    await r.engine.jumpToAction(3, { autoplay: false });
    expect(r.record()!.runtime).toBe('expandable');
  });

  it('a restart on the expandable runtime starts on a record of its own', async () => {
    const r = run(scene());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(7000);
    expect(r.engine.getMode()).toBe('idle');
    const first = r.record()!.whiteboard.id;
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
    r.engine.start();
    await settle();
    expect(r.record()!.whiteboard.id).not.toBe(first);
    expect(r.elementIds()).toEqual(['wb_1']);
  });
});

describe('a connector’s label on a board that is not in the legacy format', () => {
  // The scenario states the label's place by hand: (259, 192) when the connector appears,
  // and (259, 242) once a transform has moved its lower end 100 down. The legacy place
  // beside the midpoint would be x 258.
  const READABLE = scenarios.find((scenario) =>
    scenario.name.startsWith('expandable format: a connector'),
  )!;
  const labelOf = (r: Run): { left: number; top: number } | undefined => {
    const element = r.record()?.whiteboard.elements.find((el) => el.id === 'wb_3_label') as
      | { left: number; top: number }
      | undefined;
    return element && { left: element.left, top: element.top };
  };

  it('stands where the state fold puts it when the connector appears, and again when it is routed again', async () => {
    const r = run(READABLE.actions);
    r.engine.start();
    // The open waits 500 ms; the step of three lands in a 2,000 ms reading timer (tail
    // 900, factor 1,100 ÷ 1,800): the connector at 500 + 1,100.
    await vi.advanceTimersByTimeAsync(1700);
    expect(labelOf(r)).toEqual({ left: 259, top: 192 });
    expect(r.state()!.live.get('wb_3_label')!.box).toMatchObject({ x: 259, y: 192 });
    // The transform is the next step's first entry: it lands at its cue, 2,500.
    await vi.advanceTimersByTimeAsync(1000);
    expect(labelOf(r)).toEqual({ left: 259, top: 242 });
    expect(r.state()!.live.get('wb_3_label')!.box).toMatchObject({ x: 259, y: 242 });
  });

  it('a seek rebuilds it at the same places', async () => {
    const before = run(READABLE.actions);
    expect(await before.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    // The destination's step is the transform: the board is the one before it.
    expect(labelOf(before)).toEqual({ left: 259, top: 192 });
    close(before);
    // With one more sentence the transform is part of the replay.
    const actions = [...READABLE.actions.slice(0, 7), speech('extra')];
    const after = run(actions);
    expect(await after.engine.jumpToAction(7, { autoplay: false })).toBe(true);
    expect(labelOf(after)).toEqual({ left: 259, top: 242 });
  });

  it('on the legacy runtime the same list keeps the legacy place', async () => {
    const r = run(READABLE.actions, {}, { runtime: 'legacy' });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2400);
    expect(labelOf(r)).toEqual({ left: 258, top: 192 });
    await vi.advanceTimersByTimeAsync(1600); // the transform has landed; the delete has not
    expect(labelOf(r)).toEqual({ left: 258, top: 242 });
  });
});

describe('a step whose later entries are still waiting when its sentence ends', () => {
  it('the next sentence starts from the fold of the stored list, in linear play and after a seek', async () => {
    // The clip never starts, so nothing after entry 0 is armed: the two later entries
    // land when the sentence ends, at the dispatch of the next action.
    const scene: Action[] = [
      text(1, 40),
      text(2, 900),
      text(3, 1800),
      speech('s1', 'c1', 3000),
      text(4, 2700),
      speech('s2'),
    ];
    const linear = run(scene, { c1: { mediaMs: 3000, start: 'never' } });
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(linear.elementIds()).toEqual(['wb_1']);
    linear.audio.end();
    await settle();
    const fold = boardStateAt(stored(scene), 4, { height: 562.5 });
    // Position 4 was dispatched with the whole first step landed.
    expect(whole(linear.boundary.get(4) ?? null)).toEqual(whole(fold));
    // 1800 + 60 + 20.5; the view followed each landing to the end of the range.
    expect(fold.extent).toBe(1880.5);
    expect(fold.events.map((event) => event.view)).toEqual([0, 421.5, 1318]);
    const drawings = drawingsOf(linear.record()!.whiteboard.elements, scene);
    close(linear);

    const seek = run(scene);
    expect(await seek.engine.jumpToAction(5, { autoplay: true })).toBe(true);
    await settle();
    expect(drawingsOf(seek.record()!.whiteboard.elements, scene)).toEqual(drawings);
    expect(seek.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_4']);
  });
});

describe('a window taller than the board', () => {
  it('the view is 0 whatever lands, in linear play and after a seek', async () => {
    windowIs(4000);
    const scene: Action[] = [text(1, 40), speech('s0'), text(2, 1500), speech('s1'), speech('s2')];
    const linear = run(scene);
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(4100);
    expect(linear.state()!.events.map((event) => event.view)).toEqual([0, 0]);
    expect(linear.record()!.view).toBe(0);
    expect(linear.record()!.extent).toBe(1580.5);
    close(linear);
    const seek = run(scene);
    expect(await seek.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect(seek.record()).toMatchObject({ view: 0, extent: 1580.5 });
  });
});

describe('a pause and a resume inside a tall step', () => {
  it('leave the state and the view of linear play', async () => {
    // A step of three lines far apart: 0, 900 and 1,800 ms after the clip starts.
    const scene: Action[] = [
      text(1, 400),
      text(2, 1600),
      refer('r', 'wb_1'),
      speech('s1', 'c1', 3000),
      speech('s2'),
    ];
    const clips = { c1: { mediaMs: 3000 } };
    const plain = run(scene, clips);
    plain.engine.start();
    await vi.advanceTimersByTimeAsync(3100);
    const expected = whole(plain.state());
    const views = plain.state()!.events.map((event) => event.view);
    close(plain);

    const paused = run(scene, clips);
    paused.engine.start();
    await vi.advanceTimersByTimeAsync(1000); // after the second landing
    paused.engine.pause();
    expect(paused.record()!.view).toBe(paused.state()!.view);
    await vi.advanceTimersByTimeAsync(4000);
    paused.engine.resume();
    await vi.advanceTimersByTimeAsync(2200);
    expect(whole(paused.state())).toEqual(expected);
    // 400 … 460 is in the first window; 1600 … 1660 is the lowest (1680.5 − 562.5 = 1118);
    // the reference goes back up to 400 − 24.
    expect(views).toEqual([0, 1118, 376]);
    expect(paused.record()!.view).toBe(376);
    expect([paused.at('a-wb_2'), paused.at('r')]).toEqual([900, 5800]);
  });
});
