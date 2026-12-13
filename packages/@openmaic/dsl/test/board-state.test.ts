/**
 * The lecture board's state against hand-stated expectations
 * (`tests/fixtures/whiteboard-expandable/board-state.json` and `camera-view.json`, at the
 * repository root): the state table with every counter-example the fold must pass, the
 * view rules with references and drawings as ordered events of a step, and determinism.
 * No expected value here is the code's own output.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  advanceTeachingView,
  applyBoardEvent,
  boardFormatOf,
  boardStateAt,
  cameraLimitationsOf,
  emptyBoardState,
  isLectureStepEntry,
  lectureStepRun,
  teachingTargetOf,
  teachingViewOf,
  validateAction,
  type BoardBinding,
  type BoardBox,
  type BoardCameraLimitation,
  type BoardFormat,
  type BoardGeometry,
  type BoardOperation,
  type BoardState,
  type BoardWindow,
  type TeachingTarget,
} from '@openmaic/dsl';

function fixture<T>(path: string): T {
  const url = new URL(`../../../../tests/fixtures/whiteboard-expandable/${path}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as T;
}

interface StatedState {
  position: number;
  lifecycle?: 'closed' | 'open';
  live?: string[];
  unnamed?: number;
  bindings?: Record<string, BoardBinding>;
  deleted?: string[];
  extent?: number;
  view?: number;
  target?: BoardBox | null;
  eventCount?: number;
  boxes?: Record<string, BoardBox>;
  geometry?: Record<string, BoardGeometry | null>;
  kinds?: Record<string, string>;
  groups?: Record<string, string | null>;
}

interface StatedEvent {
  index: number;
  extent: number;
  view: number;
  limitation?: BoardCameraLimitation;
  missing?: string[];
  /** The ids of the event's target; `null`: no target. Not asserted when absent. */
  elementIds?: string[] | null;
}

interface Scenario {
  name: string;
  format: BoardFormat;
  window: BoardWindow;
  actions: BoardOperation[];
  notStorableAt?: number[];
  lastStep?: { speechIndex: number; start: number; end: number };
  runBeforeSpeech9?: { speechIndex: number; start: number; end: number };
  states: StatedState[];
  events: StatedEvent[];
  limitations: { index: number; rule: BoardCameraLimitation; elementIds: string[] }[];
  otherWindows?: {
    window: BoardWindow;
    views: number[];
    limitations: { index: number; rule: BoardCameraLimitation; elementIds: string[] }[];
  }[];
}

interface CameraCase {
  name: string;
  view: number;
  window: BoardWindow;
  extent: number;
  target: TeachingTarget | null;
  expect: { view: number; box: BoardBox | null; limitation?: BoardCameraLimitation };
}

const { scenarios } = fixture<{ scenarios: Scenario[] }>('board-state.json');
const camera = fixture<{ cases: CameraCase[] }>('camera-view.json');

const scenario = (start: string): Scenario => {
  const found = scenarios.find((entry) => entry.name.startsWith(start));
  if (!found) throw new Error(`no scenario starts with "${start}"`);
  return found;
};

/** A structure of numbers equal to the hand-stated one, to a millionth. */
function expectClose(actual: unknown, stated: unknown, path = 'value'): void {
  if (typeof stated === 'number') {
    expect(actual, path).toBeTypeOf('number');
    expect(Math.abs((actual as number) - stated), path).toBeLessThan(1e-6);
  } else if (stated !== null && typeof stated === 'object') {
    expect(actual, path).toBeTypeOf('object');
    expect(Object.keys(actual as object).sort(), path).toEqual(Object.keys(stated).sort());
    for (const [key, value] of Object.entries(stated)) {
      expectClose((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
    }
  } else {
    expect(actual, path).toBe(stated);
  }
}

function frozen<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

/**
 * Linear play, written the way a player drives the state: at the cue of a step the height
 * is reserved, then each action lands in stored order, one event at a time. Returns the
 * state before every position.
 */
function playLinearly(actions: readonly BoardOperation[], window: BoardWindow): BoardState[] {
  const before: BoardState[] = [];
  let state = emptyBoardState(boardFormatOf(actions));
  for (let index = 0; index < actions.length; index += 1) {
    before.push(state);
    const startsRun = isLectureStepEntry(actions[index]) && !isLectureStepEntry(actions[index - 1]);
    if (startsRun) {
      let speech = index;
      while (isLectureStepEntry(actions[speech])) speech += 1;
      const run = lectureStepRun(actions, speech);
      if (run.start === index && run.end > run.start) {
        state = applyBoardEvent(state, {
          type: 'reserve',
          entries: actions.slice(run.start, run.end),
        });
      }
    }
    state = applyBoardEvent(state, { type: 'land', index, action: actions[index]!, window });
  }
  before.push(state);
  return before;
}

describe.each(scenarios)('$name', (stated) => {
  const { actions, window } = stated;

  it('is a list of storable actions in the stated format', () => {
    actions.forEach((action, index) => {
      const storable = !(stated.notStorableAt ?? []).includes(index);
      expect(validateAction(action).valid, `actions[${index}]`).toBe(storable);
    });
    expect(boardFormatOf(actions)).toBe(stated.format);
  });

  it.each(stated.states)('the state before position $position', (at) => {
    const state = boardStateAt(actions, at.position, window);
    if (at.lifecycle !== undefined) expect(state.lifecycle).toBe(at.lifecycle);
    if (at.live !== undefined) expect([...state.live.keys()]).toEqual(at.live);
    if (at.unnamed !== undefined) expect(state.unnamed).toHaveLength(at.unnamed);
    if (at.bindings !== undefined) expect(Object.fromEntries(state.bindings)).toEqual(at.bindings);
    if (at.deleted !== undefined) expect([...state.deleted].sort()).toEqual([...at.deleted].sort());
    if (at.extent !== undefined) expect(state.extent).toBe(at.extent);
    if (at.view !== undefined) expect(state.view).toBe(at.view);
    if (at.target !== undefined) expect(state.target).toEqual(at.target);
    if (at.eventCount !== undefined) expect(state.events).toHaveLength(at.eventCount);
    for (const [id, box] of Object.entries(at.boxes ?? {})) {
      expectClose(state.live.get(id)?.box, box, `box of ${id}`);
    }
    for (const [id, geometry] of Object.entries(at.geometry ?? {})) {
      expectClose(state.live.get(id)?.geometry, geometry, `geometry of ${id}`);
    }
    for (const [id, kind] of Object.entries(at.kinds ?? {})) {
      expect(state.live.get(id)?.kind, id).toBe(kind);
    }
    for (const [id, groupId] of Object.entries(at.groups ?? {})) {
      expect(state.live.get(id)?.groupId, id).toBe(groupId);
    }
  });

  it('one ordered camera event for each landing, with the stated height and view', () => {
    const { events } = boardStateAt(actions, actions.length, window);
    expect(events.map(({ index, extent, view }) => ({ index, extent, view }))).toEqual(
      stated.events.map(({ index, extent, view }) => ({ index, extent, view })),
    );
    events.forEach((event, at) => {
      const expected = stated.events[at]!;
      expect(event.limitation, `events[${at}].limitation`).toBe(expected.limitation);
      expect(event.missing, `events[${at}].missing`).toEqual(expected.missing);
      if (expected.elementIds !== undefined) {
        expect(event.target?.elementIds ?? null, `events[${at}].target`).toEqual(
          expected.elementIds,
        );
      }
    });
    // Stored order: the events never go back in the list.
    const indexes = events.map((event) => event.index);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  });

  it('the positions with no sub-target to follow', () => {
    expect(cameraLimitationsOf(actions, window)).toEqual(stated.limitations);
  });

  it.each(stated.otherWindows ?? [])('another window: $window.height high', (other) => {
    const base = boardStateAt(actions, actions.length, window);
    const resized = boardStateAt(actions, actions.length, other.window);
    expect(resized.events.map((event) => event.view)).toEqual(other.views);
    expect(cameraLimitationsOf(actions, other.window)).toEqual(other.limitations);
    // A resize folds the same ordered events with the new window: no drawing is replayed.
    expect(teachingViewOf(base.events, other.window)).toBe(other.views.at(-1));
    expect(teachingViewOf(resized.events, window)).toBe(base.view);
    // Nothing but the camera depends on the window.
    expect([...resized.live.keys()]).toEqual([...base.live.keys()]);
    expect(resized.extent).toBe(base.extent);
  });

  it('linear play and the fold reach the same whole state before every position', () => {
    const linear = playLinearly(actions, window);
    for (let position = 0; position <= actions.length; position += 1) {
      expect(boardStateAt(actions, position, window), `position ${position}`).toEqual(
        linear[position],
      );
    }
  });

  it('is deterministic, and writes to no input', () => {
    const input = frozen(structuredClone(actions));
    const first = boardStateAt(input, input.length, window);
    const second = boardStateAt(input, input.length, window);
    expect(second).toEqual(first);
    expect(JSON.stringify([...second.live])).toBe(JSON.stringify([...first.live]));
    // An earlier state is not changed by the events that follow it.
    const early = boardStateAt(input, 2, window);
    const snapshot = JSON.stringify([early, [...early.live], [...early.deleted]]);
    boardStateAt(input, input.length, window);
    expect(JSON.stringify([early, [...early.live], [...early.deleted]])).toBe(snapshot);
  });

  it('the view stays inside its range at every event, in every container', () => {
    // The base window, a slightly taller one, a tall narrow container and a very tall one.
    for (const height of [window.height, 600, 800, 1200, 5000]) {
      const state = boardStateAt(actions, actions.length, { height });
      expect(state.events).toHaveLength(stated.events.length);
      for (const event of state.events) {
        expect(event.view).toBeGreaterThanOrEqual(0);
        expect(event.view).toBeLessThanOrEqual(Math.max(0, event.extent - height));
      }
      // The height of the board never depends on the window.
      expect(state.extent).toBe(stated.events.at(-1)!.extent);
    }
  });
});

describe('the counter-examples the fold must pass', () => {
  const window = { height: 562.5 };

  it('a delete just before a run is not part of the run, and has landed at its start', () => {
    const { actions, runBeforeSpeech9 } = scenario('the height is a high-water mark');
    const run = lectureStepRun(actions, runBeforeSpeech9!.speechIndex);
    expect(run).toEqual({ start: runBeforeSpeech9!.start, end: runBeforeSpeech9!.end });
    expect(actions[run.start - 1]!.type).toBe('wb_delete');
    const atRunStart = boardStateAt(actions, run.start, window);
    expect(atRunStart.live.has('wb_3')).toBe(false);
    expect([...atRunStart.deleted]).toEqual(['wb_3']);
  });

  it('a drawing below 562.5 that is later deleted still leaves its height', () => {
    const { actions } = scenario('the height is a high-water mark');
    expect(boardStateAt(actions, 6, window).extent).toBe(700.5);
    expect(boardStateAt(actions, 7, window).extent).toBe(700.5);
    expect(boardStateAt(actions, 7, window).live.has('wb_3')).toBe(false);
  });

  it('a transform that moves the lowest drawing upward does not lower the board', () => {
    const { actions } = scenario('the height is a high-water mark');
    const before = boardStateAt(actions, 10, window);
    const after = boardStateAt(actions, 11, window);
    expect(before.live.get('wb_4')!.box!.y).toBe(900);
    expect(after.live.get('wb_4')!.box!.y).toBe(500);
    expect(after.extent).toBe(before.extent);
  });

  it('a clear, a close and a reopen on the same slide keep the height', () => {
    const { actions } = scenario('the height is a high-water mark');
    const cleared = boardStateAt(actions, 13, window);
    const closed = boardStateAt(actions, 14, window);
    const reopened = boardStateAt(actions, 16, window);
    expect([cleared.extent, closed.extent, reopened.extent]).toEqual([920.5, 920.5, 920.5]);
    expect([cleared.lifecycle, closed.lifecycle, reopened.lifecycle]).toEqual([
      'open',
      'closed',
      'open',
    ]);
    expect([...reopened.live.keys()]).toEqual(['wb_6']);
  });

  it('a step whose later entries are still waiting: the height is reserved, nothing is drawn early', () => {
    const { actions, lastStep } = scenario('a step with exactly two distant targets');
    expect(lectureStepRun(actions, lastStep!.speechIndex)).toEqual({
      start: lastStep!.start,
      end: lastStep!.end,
    });
    const atCue = boardStateAt(actions, lastStep!.start, window);
    const afterEntry0 = boardStateAt(actions, lastStep!.start + 1, window);
    expect(atCue.extent).toBe(1000.5);
    expect(afterEntry0.extent).toBe(1400.5);
    expect(afterEntry0.live.has('wb_3')).toBe(false);
  });

  it('an earlier sentence with a reference only changes the target, the view and the events', () => {
    const { actions } = scenario('a reference: the group while it fits');
    const before = boardStateAt(actions, 6, window);
    const after = boardStateAt(actions, 7, window);
    expect(actions[6]!.type).toBe('wb_refer');
    expect(after.live).toEqual(before.live);
    expect(after.unnamed).toEqual(before.unnamed);
    expect(after.bindings).toEqual(before.bindings);
    expect(after.deleted).toEqual(before.deleted);
    expect(after.extent).toBe(before.extent);
    expect(after.lifecycle).toBe(before.lifecycle);
    expect([before.view, after.view]).toEqual([718, 16]);
    expect(after.events).toHaveLength(before.events.length + 1);
  });

  it('a step with a reference between two drawings: three events, in stored order', () => {
    const { actions } = scenario('a tall step with a reference between two drawings');
    const events = boardStateAt(actions, 6, window).events.slice(1);
    expect(events.map((event) => [event.index, actions[event.index]!.type, event.view])).toEqual([
      [3, 'wb_draw_latex', 441.5],
      [4, 'wb_refer', 16],
      [5, 'wb_draw_latex', 538],
    ]);
  });

  it('a step with two distant targets and nothing after them: both are followed, in order', () => {
    const { actions } = scenario('a step with exactly two distant targets');
    const state = boardStateAt(actions, actions.length, window);
    expect(actions.at(-1)!.type).toBe('speech');
    expect(state.events.slice(-2).map((event) => [event.index, event.view])).toEqual([
      [5, 16],
      [6, 838],
    ]);
    // The two targets are more than a window apart, so neither view shows the other one.
    expect(838 - 16).toBeGreaterThan(window.height);
  });

  it('a tall step with several landing moves before the destination is part of its view', () => {
    const { actions, lastStep } = scenario('a tall step with a reference between two drawings');
    const destination = boardStateAt(actions, lastStep!.start, window);
    expect(destination.view).toBe(538);
    expect(destination.events.map((event) => event.view)).toEqual([0, 441.5, 16, 538]);
  });

  it('a connector with a label, and a delete that removes both by cascade (legacy and expandable)', () => {
    for (const name of [
      'legacy format: connectors with labels',
      'expandable format: a connector',
    ]) {
      const { actions } = scenario(name);
      const at = actions.findIndex((action) => action.type === 'wb_delete');
      const before = boardStateAt(actions, at, window);
      const after = boardStateAt(actions, at + 1, window);
      expect(before.live.has('wb_3')).toBe(true);
      expect(before.live.get('wb_3_label')).toMatchObject({ kind: 'label', connector: 'wb_3' });
      expect(after.live.has('wb_3')).toBe(false);
      expect(after.live.has('wb_3_label')).toBe(false);
      expect(after.deleted.has('wb_3')).toBe(true);
      expect(after.deleted.has('wb_3_label')).toBe(true);
      expect(after.bindings.size).toBe(0);
    }
  });

  it('the fold has one view, the teaching view: a paused pan is no input to it', () => {
    const { actions } = scenario('a tall step with a reference between two drawings');
    const state = boardStateAt(actions, 5, window);
    expect(Object.keys(state).sort()).toEqual(
      [
        'bindings',
        'deleted',
        'events',
        'extent',
        'format',
        'lifecycle',
        'live',
        'target',
        'unnamed',
        'view',
      ].sort(),
    );
  });
});

describe('advanceTeachingView', () => {
  it.each(camera.cases)('$name', ({ view, window, extent, target, expect: stated }) => {
    const move = advanceTeachingView(view, target, window, extent);
    expect(move.view).toBe(stated.view);
    expect(move.box).toEqual(stated.box);
    expect(move.limitation).toBe(stated.limitation);
  });

  it('a result that is not finite keeps the view it had', () => {
    const window = { height: 562.5 };
    const target = (box: BoardBox): TeachingTarget => ({ elementIds: ['wb_1'], box });
    const box = { x: 60, y: 700, width: 400, height: 80 };
    expect(advanceTeachingView(120, target({ ...box, y: Number.NaN }), window, 2000).view).toBe(
      120,
    );
    expect(advanceTeachingView(120, target({ ...box, y: Infinity }), window, Infinity).view).toBe(
      120,
    );
    expect(advanceTeachingView(120, target(box), window, Number.NaN).view).toBe(120);
    expect(advanceTeachingView(120, target(box), { height: Number.NaN }, 2000).view).toBe(120);
    expect(advanceTeachingView(120, target(box), { height: 0 }, 2000).view).toBe(120);
  });

  it('never changes the scale: the result is a view and a box, nothing else', () => {
    const move = advanceTeachingView(
      0,
      { elementIds: ['wb_1'], box: { x: 60, y: 700, width: 400, height: 80 } },
      { height: 562.5 },
      2000,
    );
    expect(Object.keys(move).sort()).toEqual(['box', 'view']);
  });
});

describe('teachingTargetOf', () => {
  const window = { height: 562.5 };

  it('a drawing: its own box; a connector: the box of its line as it is routed then', () => {
    const { actions } = scenario('legacy format: connectors with labels');
    const state = boardStateAt(actions, 4, window);
    expect(teachingTargetOf(actions[4]!, state)).toEqual({
      elementIds: ['wb_3'],
      box: { x: 250, y: 126, width: 0, height: 168 },
    });
    // The stored ends are not trusted: the line is routed from the two boxes on the board.
    const stale = { ...actions[4]!, startX: 1, startY: 2, endX: 3, endY: 4 };
    expect(teachingTargetOf(stale, state)?.box).toEqual({ x: 250, y: 126, width: 0, height: 168 });
  });

  it('a transform: its target after the change; a delete: the drawing before it is removed', () => {
    const { actions } = scenario('the height is a high-water mark');
    expect(teachingTargetOf(actions[10]!, boardStateAt(actions, 10, window))).toEqual({
      elementIds: ['wb_4'],
      box: { x: 560, y: 500, width: 380, height: 0 },
    });
    expect(teachingTargetOf(actions[6]!, boardStateAt(actions, 6, window))).toEqual({
      elementIds: ['wb_3'],
      box: { x: 520, y: 600, width: 400, height: 80 },
    });
  });

  it('a reference: the group as drawn so far, the union and the first named drawing', () => {
    const { actions } = scenario('a reference: the group while it fits');
    // Before wb_3 is drawn the group holds two drawings; after it, three.
    expect(teachingTargetOf(actions[6]!, boardStateAt(actions, 6, window))).toEqual({
      elementIds: ['wb_2'],
      group: { x: 60, y: 40, width: 400, height: 320 },
      box: { x: 60, y: 300, width: 400, height: 60 },
    });
    expect(teachingTargetOf(actions[12]!, boardStateAt(actions, 12, window))).toEqual({
      elementIds: ['wb_1', 'wb_3'],
      group: { x: 60, y: 40, width: 400, height: 720 },
      box: { x: 60, y: 40, width: 400, height: 720 },
      first: { x: 60, y: 40, width: 400, height: 60 },
    });
    // Two groups: no group box.
    expect(teachingTargetOf(actions[14]!, boardStateAt(actions, 14, window))).toEqual({
      elementIds: ['wb_4', 'wb_1'],
      box: { x: 60, y: 40, width: 400, height: 1220 },
      first: { x: 60, y: 1200, width: 400, height: 60 },
    });
  });

  it('a reference may name a drawing stored earlier in its own step, never a later one', () => {
    const actions: BoardOperation[] = [
      {
        id: 'a',
        type: 'wb_draw_text',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        content: 'x',
        x: 60,
        y: 40,
      },
      { id: 'b', type: 'wb_refer', elementIds: ['wb_1', 'wb_2'] },
      {
        id: 'c',
        type: 'wb_draw_text',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        content: 'y',
        x: 60,
        y: 200,
      },
      { id: 'd', type: 'speech', text: 'x' },
    ];
    expect(lectureStepRun(actions, 3)).toEqual({ start: 0, end: 3 });
    const event = boardStateAt(actions, 2, window).events.at(-1)!;
    expect(event.index).toBe(1);
    expect(event.target?.elementIds).toEqual(['wb_1']);
    expect(event.missing).toEqual(['wb_2']);
  });

  it('nothing to follow: a missing target, a reference to nothing, a board control, a speech', () => {
    const state = boardStateAt(scenario('a long derivation').actions, 13, window);
    for (const entry of [
      { type: 'wb_transform', elementId: 'wb_99', kind: 'geometric', dx: 1, dy: 1 },
      { type: 'wb_transform', elementId: 'wb_1', kind: 'equivalence', latex: 'x' },
      { type: 'wb_delete', elementId: 'wb_99' },
      { type: 'wb_refer', elementIds: ['wb_99', 'graph', 7] },
      { type: 'wb_refer', elementIds: [] },
      { type: 'wb_refer' },
      { type: 'wb_clear' },
      { type: 'wb_open' },
      { type: 'speech', text: 'x' },
      {},
    ]) {
      expect(teachingTargetOf(entry, state), JSON.stringify(entry)).toBeNull();
    }
  });
});

describe('applyBoardEvent', () => {
  const window = { height: 562.5 };
  const text = (id: string, y: number, extra: Record<string, unknown> = {}): BoardOperation => ({
    id: `a_${id}`,
    type: 'wb_draw_text',
    elementId: id,
    content: 'x',
    x: 60,
    y,
    width: 400,
    height: 60,
    ...extra,
  });
  const land = (state: BoardState, action: BoardOperation, index = 0): BoardState =>
    applyBoardEvent(state, { type: 'land', index, action, window });

  it('a new slide starts closed, empty, at the base sheet, with the view at the top', () => {
    const state = emptyBoardState();
    expect(state).toMatchObject({
      format: 'legacy',
      lifecycle: 'closed',
      unnamed: [],
      extent: 562.5,
      target: null,
      view: 0,
      events: [],
    });
    expect([state.live.size, state.bindings.size, state.deleted.size]).toEqual([0, 0, 0]);
  });

  it('returns the same state when nothing changes', () => {
    const open = land(emptyBoardState(), { type: 'wb_open' });
    expect(land(open, { type: 'speech', text: 'x' })).toBe(open);
    expect(land(open, { type: 'wb_open' })).toBe(open);
    expect(land(emptyBoardState(), { type: 'wb_close' }).lifecycle).toBe('closed');
    expect(applyBoardEvent(open, { type: 'reserve', entries: [text('wb_1', 40)] })).toBe(open);
    expect(applyBoardEvent(open, { type: 'reserve', entries: [] })).toBe(open);
  });

  it('a reservation raises the height to what the whole step will reach, and lands nothing', () => {
    const open = land(emptyBoardState('expandable'), { type: 'wb_open' });
    const reserved = applyBoardEvent(open, {
      type: 'reserve',
      entries: [
        text('wb_1', 600, { groupId: 'wbg_1' }),
        { type: 'wb_refer', elementIds: ['wb_1'] },
        { type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dx: 0, dy: 300 },
      ],
    });
    // The text ends at 660; its transform ends it at 960: 960 + 20.5.
    expect(reserved.extent).toBe(980.5);
    expect({ ...reserved, extent: open.extent }).toEqual(open);
  });

  it('every board operation but a reference and a close opens a closed board', () => {
    const closed = emptyBoardState();
    expect(land(closed, { type: 'wb_refer', elementIds: ['wb_1'] }).lifecycle).toBe('closed');
    expect(land(closed, { type: 'wb_close' }).lifecycle).toBe('closed');
    for (const action of [
      { type: 'wb_open' },
      text('wb_1', 40),
      { type: 'wb_clear' },
      { type: 'wb_delete', elementId: 'wb_1' },
      { type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dx: 1, dy: 1 },
      { type: 'wb_edit_code', elementId: 'code', operation: 'delete_lines' },
    ]) {
      expect(land(closed, action).lifecycle, String(action.type)).toBe('open');
    }
  });

  it('a slide cue closes an open board and keeps its drawings; a speech does not', () => {
    const drawn = land(emptyBoardState(), text('wb_1', 40));
    for (const type of [
      'spotlight',
      'laser',
      'annotate',
      'reveal',
      'pause',
      'activity',
      'play_video',
    ]) {
      const closed = land(drawn, { type, elementId: 'el' });
      expect(closed.lifecycle, type).toBe('closed');
      expect([...closed.live.keys()], type).toEqual(['wb_1']);
    }
    expect(land(drawn, { type: 'speech', text: 'x' }).lifecycle).toBe('open');
  });

  it('a drawing lands whether or not a player would refuse it, and a number that is not finite is not applied', () => {
    const state = land(emptyBoardState(), text('wb_1', Number.NaN));
    expect([...state.live.keys()]).toEqual(['wb_1']);
    expect(state.live.get('wb_1')!.box).toBeNull();
    // Its box and its shape agree: no place, so no shape (never a box at the origin).
    expect(state.live.get('wb_1')!.geometry).toBeNull();
    expect(state.extent).toBe(562.5);
    expect(state.view).toBe(0);
    expect(state.events).toEqual([{ index: 0, target: null, extent: 562.5, view: 0 }]);
    // A move that is not finite changes nothing.
    const drawn = land(emptyBoardState(), text('wb_1', 40));
    const moved = land(
      drawn,
      { type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dy: Infinity },
      1,
    );
    expect(moved.live.get('wb_1')!.box).toEqual({ x: 60, y: 40, width: 400, height: 60 });
    expect(moved.extent).toBe(562.5);
  });

  it('a very large finite coordinate is valid: the height and the view follow it', () => {
    const far = 4e9;
    const state = land(emptyBoardState(), text('wb_1', far));
    expect(state.extent).toBe(far + 60 + 20.5);
    expect(state.view).toBe(far + 60 + 20.5 - 562.5);
    expect(state.target).toEqual({ x: 60, y: far, width: 400, height: 60 });
  });

  it('a sum that stops being finite is not applied: the height and the view keep their last value', () => {
    const drawn = land(emptyBoardState(), text('wb_1', 700));
    expect([drawn.extent, drawn.view]).toEqual([780.5, 218]);
    // Each number is finite; the drawing's bottom, their sum, is not.
    const huge = land(drawn, text('wb_2', Number.MAX_VALUE, { height: Number.MAX_VALUE }), 1);
    expect([...huge.live.keys()]).toEqual(['wb_1', 'wb_2']);
    expect(huge.extent).toBe(780.5);
    expect(Number.isFinite(huge.view)).toBe(true);
    expect(huge.view).toBeLessThanOrEqual(218);
  });

  it('a drawing without an id, or under an id already on the board, is counted and not addressable', () => {
    let state = land(emptyBoardState(), text('wb_1', 40));
    state = land(state, { ...text('wb_1', 200), content: 'again' }, 1);
    state = land(state, { type: 'wb_draw_text', content: 'no id', x: 60, y: 300 }, 2);
    expect([...state.live.keys()]).toEqual(['wb_1']);
    expect(state.live.get('wb_1')!.box!.y).toBe(40);
    expect(state.unnamed).toHaveLength(2);
    // A delete removes every drawing stored under the id, as the player does.
    const erased = land(state, { type: 'wb_delete', elementId: 'wb_1' }, 3);
    expect(erased.live.size).toBe(0);
    expect(erased.unnamed).toHaveLength(1);
  });

  it('a text transform keeps the box and re-measures the content; a result of the wrong kind changes nothing', () => {
    const wide = text('wb_1', 40, { height: 100, fontSize: 20 });
    const drawn = land(emptyBoardState(), wide);
    // One line of 1 character at font 20: 20 x 1.4 + 8 = 36 high.
    expect(drawn.live.get('wb_1')!.geometry).toEqual({
      shape: 'box',
      box: { x: 60, y: 40, width: 400, height: 36 },
    });
    // 80 characters at font 20 on 400 units: ceil(80 x 20 x 0.55 / 400) = 3 lines, 3 x 28 + 8 = 92.
    const longer = land(
      drawn,
      { type: 'wb_transform', elementId: 'wb_1', kind: 'representation', content: 'x'.repeat(80) },
      1,
    );
    expect(longer.live.get('wb_1')!.box).toEqual({ x: 60, y: 40, width: 400, height: 100 });
    expect(longer.live.get('wb_1')!.geometry).toEqual({
      shape: 'box',
      box: { x: 60, y: 40, width: 400, height: 92 },
    });
    const wrong = land(
      drawn,
      { type: 'wb_transform', elementId: 'wb_1', kind: 'equivalence', latex: 'x' },
      1,
    );
    expect(wrong.live).toEqual(drawn.live);
  });

  it('a connector whose end is not on the board keeps its stored line, and still lands', () => {
    const state = land(emptyBoardState(), {
      type: 'wb_draw_line',
      elementId: 'wb_3',
      from: 'wb_1',
      to: 'wb_2',
      label: 'إذن',
      startX: 10,
      startY: 20,
      endX: 10,
      endY: 120,
    });
    expect([...state.live.keys()]).toEqual(['wb_3', 'wb_3_label']);
    expect(state.live.get('wb_3')).toMatchObject({ kind: 'connector', from: 'wb_1', to: 'wb_2' });
    expect(state.live.get('wb_3')!.box).toEqual({ x: 10, y: 20, width: 0, height: 100 });
    // Legacy place: 8 right of the midpoint, 18 above it.
    expect(state.live.get('wb_3_label')!.box).toEqual({ x: 18, y: 52, width: 160, height: 36 });
    expect(Object.fromEntries(state.bindings)).toEqual({ wb_3: { from: 'wb_1', to: 'wb_2' } });
  });

  it('a connector without an id has no label; a label goes with its connector only under a minted id', () => {
    const noId = land(emptyBoardState(), {
      type: 'wb_draw_line',
      from: 'a',
      to: 'b',
      label: 'x',
      startX: 10,
      startY: 20,
      endX: 10,
      endY: 120,
    });
    expect(noId.live.size).toBe(0);
    expect(noId.unnamed).toHaveLength(1);
    let handMade = land(emptyBoardState(), {
      type: 'wb_draw_line',
      elementId: 'arrow',
      from: 'a',
      to: 'b',
      label: 'x',
      startX: 10,
      startY: 20,
      endX: 10,
      endY: 120,
    });
    expect([...handMade.live.keys()]).toEqual(['arrow', 'arrow_label']);
    handMade = land(handMade, { type: 'wb_delete', elementId: 'arrow' }, 1);
    expect([...handMade.live.keys()]).toEqual(['arrow_label']);
    expect([...handMade.deleted]).toEqual(['arrow']);
  });

  // A labelled connector between `wb_1` and `wb_2`, and a board that holds those two: texts
  // 60 … 460 wide at y 60 … 120 and y 300 … 360. The connector is routed down their shared
  // centre line, x 260, from 6 under the first (126) to 6 above the second (294): its
  // midpoint is (260, 210). Stored under an id that is already on the board, the player
  // draws it as a second line under that id, which nothing addresses, and draws its label
  // under `<id>_label`.
  const labelled = (id: string, extra: Record<string, unknown> = {}): BoardOperation => ({
    type: 'wb_draw_line',
    elementId: id,
    from: 'wb_1',
    to: 'wb_2',
    label: 'إذن',
    startX: 10,
    startY: 20,
    endX: 10,
    endY: 120,
    ...extra,
  });
  const ends = (format: BoardFormat = 'legacy'): BoardState =>
    land(
      land(emptyBoardState(format), text('wb_1', 60, { fontSize: 20 })),
      text('wb_2', 300, { fontSize: 20 }),
      1,
    );

  it('a labelled connector under an id already on the board lists its label, and the label is addressable', () => {
    const drawn = land(ends(), text('wb_3', 420), 2);
    const state = land(drawn, labelled('wb_3', { groupId: 'wbg_2' }), 3);
    // The first drawing keeps the id, the line is counted, and the label has its own id.
    expect([...state.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(state.live.get('wb_3')).toBe(drawn.live.get('wb_3'));
    expect(state.unnamed).toHaveLength(1);
    expect(state.unnamed[0]).toMatchObject({ kind: 'connector', from: 'wb_1', to: 'wb_2' });
    expect(state.unnamed[0]!.box).toEqual({ x: 260, y: 126, width: 0, height: 168 });
    // The id names the first drawing, so the line is not bound under it.
    expect(state.bindings.size).toBe(0);
    // The label of any connector: its connector's group, and on a legacy-format board the
    // legacy place, 8 right of the midpoint and 18 above it.
    expect(state.live.get('wb_3_label')).toMatchObject({
      kind: 'label',
      connector: 'wb_3',
      groupId: 'wbg_2',
      geometry: { shape: 'box', box: { x: 268, y: 192, width: 160, height: 36 } },
    });
    expect(state.live.get('wb_3_label')!.box).toEqual({ x: 268, y: 192, width: 160, height: 36 });
    expect(state.extent).toBe(562.5);
    // It is the only drawing under its id: a delete that names it removes it alone.
    const bare = land(state, { type: 'wb_delete', elementId: 'wb_3_label' }, 4);
    expect([...bare.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3']);
    expect(bare.unnamed).toHaveLength(1);
    expect([...bare.deleted]).toEqual(['wb_3_label']);
  });

  it('a delete of the first drawing under the id removes the second one, and its label under a minted id', () => {
    let minted = land(ends(), text('wb_3', 420), 2);
    minted = land(minted, labelled('wb_3'), 3);
    minted = land(minted, { type: 'wb_delete', elementId: 'wb_3' }, 4);
    expect([...minted.live.keys()]).toEqual(['wb_1', 'wb_2']);
    expect(minted.unnamed).toHaveLength(0);
    expect([...minted.deleted]).toEqual(['wb_3', 'wb_3_label']);
    // An id the guard did not mint does not own a label: the player leaves it on the board.
    let handMade = land(ends(), text('box', 420), 2);
    handMade = land(handMade, labelled('box'), 3);
    expect([...handMade.live.keys()]).toEqual(['wb_1', 'wb_2', 'box', 'box_label']);
    handMade = land(handMade, { type: 'wb_delete', elementId: 'box' }, 4);
    expect([...handMade.live.keys()]).toEqual(['wb_1', 'wb_2', 'box_label']);
    expect(handMade.unnamed).toHaveLength(0);
    expect([...handMade.deleted]).toEqual(['box']);
  });

  it('under an id already on the board, a connector with no label, a blank label, a plain line and a text list no label', () => {
    const drawn = land(ends(), text('wb_3', 420), 2);
    const seconds: BoardOperation[] = [
      labelled('wb_3', { label: undefined }),
      labelled('wb_3', { label: '   ' }),
      // Without an end it is a line, not a connector: the player draws no label for it.
      labelled('wb_3', { from: undefined, to: undefined }),
      { ...text('wb_3', 200), label: 'x' },
    ];
    for (const [at, second] of seconds.entries()) {
      const state = land(drawn, second, 3);
      expect([...state.live.keys()], String(at)).toEqual(['wb_1', 'wb_2', 'wb_3']);
      expect(state.live.get('wb_3'), String(at)).toBe(drawn.live.get('wb_3'));
      expect(state.unnamed, String(at)).toHaveLength(1);
      expect(state.deleted.size, String(at)).toBe(0);
    }
  });

  it('a second label under a label id that is already on the board is not listed', () => {
    const first = land(ends(), labelled('wb_3'), 2);
    expect([...first.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(first.live.get('wb_3_label')!.box).toEqual({ x: 268, y: 192, width: 160, height: 36 });
    // The same id again, with another text: the label on the board stays the first one.
    const second = land(first, labelled('wb_3', { label: 'ثم' }), 3);
    expect([...second.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(second.unnamed).toHaveLength(1);
    expect(second.live.get('wb_3_label')).toBe(first.live.get('wb_3_label'));
    expect(second.live.get('wb_3_label')!.operation.label).toBe('إذن');
    // What decides is the label's id: once it is free, the next label is listed.
    const freed = land(second, { type: 'wb_delete', elementId: 'wb_3_label' }, 4);
    expect([...freed.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3']);
    const third = land(freed, labelled('wb_3', { label: 'ثم' }), 5);
    expect([...third.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(third.unnamed).toHaveLength(2);
    expect(third.live.get('wb_3_label')!.operation.label).toBe('ثم');
    expect(third.live.get('wb_3_label')!.box).toEqual({ x: 268, y: 192, width: 160, height: 36 });
  });

  it('on an expandable-format board that label takes the readable place, against the first drawing under the id too', () => {
    // The places tried first are beside the midpoint (260, 210), 8 clear of the edge of the
    // 2-wide stroke and centred on the midpoint, so y = 210 − 18: to the right
    // x = 260 + 1 + 8 = 269, then to the left x = 260 − 1 − 8 − 160 = 91. The two ends are
    // one line of text at font 20, 36 high: 60 … 96 and 300 … 336, clear of both places.
    // The first drawing under the id stands in the right-hand place: 300 … 700 by 180 … 216.
    const taken = land(ends('expandable'), text('wb_3', 180, { x: 300, fontSize: 20 }), 2);
    expect(taken.live.get('wb_3')!.geometry).toEqual({
      shape: 'box',
      box: { x: 300, y: 180, width: 400, height: 36 },
    });
    const beside = land(taken, labelled('wb_3'), 3);
    expect([...beside.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(beside.unnamed).toHaveLength(1);
    expect(beside.unnamed[0]!.box).toEqual({ x: 260, y: 126, width: 0, height: 168 });
    expect(beside.live.get('wb_3_label')!.box).toEqual({ x: 91, y: 192, width: 160, height: 36 });
    // With the first drawing lower down, 420 … 456, the right-hand place is free.
    const free = land(ends('expandable'), text('wb_3', 420, { x: 300, fontSize: 20 }), 2);
    expect(land(free, labelled('wb_3'), 3).live.get('wb_3_label')!.box).toEqual({
      x: 269,
      y: 192,
      width: 160,
      height: 36,
    });
  });
});

describe('long boards (sizes are test inputs, not limits)', () => {
  const window = { height: 562.5 };
  const board = (count: number, pitch: number): BoardOperation[] => {
    const actions: BoardOperation[] = [{ id: 'open', type: 'wb_open' }];
    for (let k = 0; k < count; k += 1) {
      actions.push({
        id: `d${k}`,
        type: 'wb_draw_latex',
        elementId: `wb_${k + 1}`,
        groupId: `wbg_${k + 1}`,
        latex: `x = ${k}`,
        x: 60,
        y: 40 + pitch * k,
        width: 400,
        height: 60,
      });
      actions.push({ id: `s${k}`, type: 'speech', text: 'x' });
    }
    return actions;
  };

  it.each([
    // 60 lines 50 apart: the last one ends at 40 + 50 x 59 + 60 = 3050.
    { count: 60, pitch: 50, bottom: 3050 },
    // 300 lines 66 apart: the last one ends at 40 + 66 x 299 + 60 = 19834.
    { count: 300, pitch: 66, bottom: 19834 },
  ])(
    '$count operations down to $bottom: nothing is dropped for height',
    ({ count, pitch, bottom }) => {
      const actions = board(count, pitch);
      const state = boardStateAt(actions, actions.length, window);
      expect(state.live.size).toBe(count);
      expect(state.events).toHaveLength(count);
      expect(state.extent).toBe(bottom + 20.5);
      // The last line is framed with the margin, at the end of the range.
      expect(state.view).toBe(bottom + 20.5 - 562.5);
      // A seek to the last sentence, and back to the first.
      const lastSpeech = actions.length - 1;
      const runStart = lectureStepRun(actions, lastSpeech).start;
      expect(boardStateAt(actions, runStart, window).live.size).toBe(count - 1);
      expect(boardStateAt(actions, 1, window).live.size).toBe(0);
    },
  );

  it('ten targets in quick succession are ten events, each with a valid view', () => {
    const actions: BoardOperation[] = [{ id: 'open', type: 'wb_open' }];
    for (let k = 0; k < 10; k += 1) {
      actions.push({
        id: `d${k}`,
        type: 'wb_draw_latex',
        elementId: `wb_${k + 1}`,
        groupId: 'wbg_1',
        latex: 'x',
        x: 60,
        y: k % 2 === 0 ? 40 + 10 * k : 3000 + 10 * k,
        width: 400,
        height: 60,
      });
    }
    actions.push({ id: 's', type: 'speech', text: 'x' });
    const state = boardStateAt(actions, actions.length, window);
    expect(state.events).toHaveLength(10);
    // The step is reserved at its cue: 3000 + 90 + 60 + 20.5.
    expect(state.events.map((event) => event.extent)).toEqual(new Array(10).fill(3170.5));
    // Alternating targets at the top and far below: the view follows every one of them.
    expect(state.events.map((event) => event.view)).toEqual([
      0, 2531.5, 36, 2551.5, 56, 2571.5, 76, 2591.5, 96, 2608,
    ]);
  });
});
