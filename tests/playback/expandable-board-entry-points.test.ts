/**
 * Board code that the lesson's own code calls (whiteboard plan §4.11 A, "handlers around
 * dispatch, replay and detached entries"). The start of a sentence's clip, the reading
 * timer, a pause, a resume, a change of speed, a change of mode, a painted frame, a seek
 * and a released scene each call into the board's step, camera or state. A throw there is
 * a board failure and never the lesson's: the caller goes on as if the board code had
 * returned.
 *
 * Each case makes one private part of the engine's board code throw, and states by hand
 * what the lesson does: when each sentence starts, that it starts once, the mode, and that
 * nothing is reported as an error.
 *
 * The scene of most cases: three texts and their sentence on a clip of 3,000 ms (entries at
 * 0, 900 and 1,800), then a sentence that is read for 2,000 ms.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  /** The stored list cannot be scanned for a step's run. */
  runThrows: false,
  /** The stored list cannot be read for its board format. */
  formatThrows: false,
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: mocks.error, debug: vi.fn() }),
}));
vi.mock('@openmaic/dsl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@openmaic/dsl')>();
  return {
    ...actual,
    lectureStepRun: ((...args: Parameters<typeof actual.lectureStepRun>) => {
      if (mocks.runThrows) throw new Error('the list cannot be scanned: secret board text');
      return actual.lectureStepRun(...args);
    }) as typeof actual.lectureStepRun,
    boardFormatOf: ((...args: Parameters<typeof actual.boardFormatOf>) => {
      if (mocks.formatThrows) throw new Error('the format cannot be read: secret board text');
      return actual.boardFormatOf(...args);
    }) as typeof actual.boardFormatOf,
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

import { endLectureBoard, lectureBoardFramePresented } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  act,
  FAULT_TEXT,
  runScene,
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
  mocks.runThrows = false;
  mocks.formatThrows = false;
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  lectureBoardFramePresented({ boardId: 'none', view: 0, windowHeight: 562.5 });
  vi.useRealTimers();
});

/** Makes one private method of the engine's board code throw, for the calls `armed` accepts. */
function breakBoardCode(
  r: Run,
  name: string,
  armed: (...args: unknown[]) => boolean = () => true,
): { hits: number } {
  const target = r.engine as unknown as Record<string, (...args: unknown[]) => unknown>;
  const real = target[name]!.bind(r.engine);
  const seen = { hits: 0 };
  target[name] = (...args: unknown[]) => {
    if (!armed(...args)) return real(...args);
    seen.hits += 1;
    throw new Error(FAULT_TEXT);
  };
  return seen;
}

const said = (r: Run): [string, number][] =>
  r.spoken.map((entry) => [entry.text.split(' ')[0]!, entry.at]);
const cursor = (r: Run): number[] => r.progress.map((snapshot) => snapshot.actionIndex);
const lines = (): unknown[][] => mocks.warn.mock.calls;

/** The board is failed and off the screen; nothing was reported as an error, with no content. */
function expectBoardFailureOnly(r: Run): void {
  expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
  expect(r.shown()).toMatchObject({ source: 'tutor', visible: false });
  expect(mocks.error).not.toHaveBeenCalled();
  expect(lines().map((line) => line[0])).toEqual(['WB_PLAYBACK_ACTION_FAILED']);
  expect(JSON.stringify(lines())).not.toContain(FAULT_TEXT);
}

/** 0 wb_1 · 1 wb_2 · 2 wb_3 · 3 s1 on its clip · 4 s2 */
const scene = (): Action[] => [
  text(1, 40),
  text(2, 140),
  text(3, 240),
  speech('s1', 'c1', 3000),
  speech('s2'),
];
const clips = (): Record<string, FakeClip> => ({ c1: { mediaMs: 3000 } });

describe('the start of a lecture', () => {
  it('the stored list cannot be read for its board format: the lecture starts, and plays whole', async () => {
    const r = run(scene(), clips());
    mocks.formatThrows = true;
    expect(() => r.engine.start()).not.toThrow();
    await vi.advanceTimersByTimeAsync(6000);
    expect(r.record()).toMatchObject({ runtime: 'expandable', failed: true });
    expect(r.shown().visible).toBe(false);
    expect(mocks.error).not.toHaveBeenCalled();
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 3000],
    ]);
    // The board failed before the first action: each drawing is passed at its own position.
    expect(cursor(r)).toEqual([0, 1, 2, 3, 4]);
    expect(r.elementIds()).toEqual([]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(JSON.stringify(lines())).not.toContain('secret');
  });
});

describe('the start of a sentence', () => {
  it('its clip starts and the step cannot be armed: the clip plays to its end, and the next sentence starts once', async () => {
    const r = run(scene(), clips());
    const armed = breakBoardCode(r, 'armStep');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(armed.hits).toBe(1);
    expectBoardFailureOnly(r);
    // Not the reading timer beside the clip: one end of the sentence, at the clip's end.
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 3000],
    ]);
    expect(cursor(r)).toEqual([0, 3, 4]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(r.audio.plays).toEqual(['c1']);
  });

  it('the reading timer starts and the step cannot be armed: the sentence is read once', async () => {
    const r = run([text(1, 40), text(2, 140), speech('s1'), speech('s2')]);
    breakBoardCode(r, 'armStep');
    r.engine.start();
    await vi.advanceTimersByTimeAsync(5000);
    expectBoardFailureOnly(r);
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 2000],
    ]);
    expect(cursor(r)).toEqual([0, 2, 3]);
    expect(r.modes).toEqual(['playing', 'idle']);
  });

  it('the action cannot be landed in the board’s state: its executor is passed, and the lesson goes on', async () => {
    // 0 open · 1 wb_1 · 2 s0 · 3 delete · 4 s1
    const r = run([
      act('open', 'wb_open'),
      text(1, 40),
      speech('s0'),
      act('d', 'wb_delete', { elementId: 'wb_1' }),
      speech('s1'),
    ]);
    breakBoardCode(
      r,
      'landBoardEvent',
      (_lifetime, _index, action) => (action as Action).id === 'd',
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(6000);
    expectBoardFailureOnly(r);
    // The delete's 300 ms are not in the timeline: a failed board takes no board action.
    expect(said(r)).toEqual([
      ['s0', 500],
      ['s1', 2500],
    ]);
    expect(cursor(r)).toEqual([0, 1, 2, 3, 4]);
    expect(r.elementIds()).toEqual(['wb_1']);
  });
});

describe('a pause, a resume and a change of speed', () => {
  it('a pause whose board part throws still pauses: the mode, the clip and the later resume', async () => {
    const r = run(scene(), clips());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    let armed = true;
    breakBoardCode(r, 'disarmStep', () => armed);
    expect(() => r.engine.pause()).not.toThrow();
    armed = false;
    expect(r.engine.getMode()).toBe('paused');
    expect(r.audio.isPlaying()).toBe(false);
    expectBoardFailureOnly(r);
    await vi.advanceTimersByTimeAsync(5000);
    expect(said(r)).toEqual([['s1', 0]]);
    // The resume plays on: the clip has 2,500 ms left.
    r.engine.resume();
    expect(r.engine.getMode()).toBe('playing');
    await vi.advanceTimersByTimeAsync(5000);
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 8000],
    ]);
    expect(r.modes).toEqual(['playing', 'paused', 'playing', 'idle']);
  });

  it('a resume whose board part throws still resumes', async () => {
    const r = run(scene(), clips());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(1000);
    let armed = true;
    breakBoardCode(r, 'armStep', () => armed);
    expect(() => r.engine.resume()).not.toThrow();
    armed = false;
    expect(r.engine.getMode()).toBe('playing');
    expect(r.audio.isPlaying()).toBe(true);
    expectBoardFailureOnly(r);
    await vi.advanceTimersByTimeAsync(5000);
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 4000],
    ]);
  });

  it('a change of speed whose board part throws still changes the speed', async () => {
    const speed = { value: 1 };
    const r = run(scene(), clips(), { speed });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    let armed = true;
    breakBoardCode(r, 'armStep', () => armed);
    speed.value = 2;
    r.audio.setPlaybackRate(2);
    expect(() => r.engine.setPlaybackSpeed(2)).not.toThrow();
    armed = false;
    expectBoardFailureOnly(r);
    await vi.advanceTimersByTimeAsync(5000);
    // 2,500 ms of the clip are left: 1,250 ms at 2×.
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 1750],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
  });

  it('a change of mode whose camera part throws still changes the mode, and says so', async () => {
    const r = run(scene(), clips());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    let armed = true;
    breakBoardCode(r, 'presentCamera', () => armed);
    expect(() => r.engine.pause()).not.toThrow();
    armed = false;
    expect(r.engine.getMode()).toBe('paused');
    expect(r.modes).toEqual(['playing', 'paused']);
    expect(r.audio.isPlaying()).toBe(false);
    expectBoardFailureOnly(r);
  });
});

describe('what the canvas reports', () => {
  it('a painted frame whose handling throws does not reach the canvas', async () => {
    const r = run(scene(), clips());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    breakBoardCode(r, 'refoldWindow');
    // The frame reports another window, so the engine folds its views again.
    expect(() => r.present(800)).not.toThrow();
    expectBoardFailureOnly(r);
    await vi.advanceTimersByTimeAsync(6000);
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 3000],
    ]);
  });
});

describe('a seek and a released scene', () => {
  it('the stored list cannot be scanned for the destination’s step: the seek completes, and the destination plays', async () => {
    const r = run([text(1, 40), speech('s0'), text(2, 140), speech('s1'), speech('s2')]);
    mocks.runThrows = true;
    const jump = r.engine.jumpToAction(3, { autoplay: true });
    mocks.runThrows = false;
    expect(await jump).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.record()).toMatchObject({ runtime: 'expandable', open: false, failed: true });
    expect(r.elementIds()).toEqual([]);
    expect(r.shown().visible).toBe(false);
    expect(said(r)).toEqual([
      ['s1', 0],
      ['s2', 2000],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
    expect(mocks.error).not.toHaveBeenCalled();
    expect(lines()).toEqual([['WB_PLAYBACK_REPLAY_FAILED', { sceneId: 'scene-1' }]]);
  });

  it('a released scene whose board part throws is adopted all the same, and the lesson plays into it', async () => {
    // 0 open · 1 close · 2 s0 · 3 s1, and released: · 4 s2
    const held = [act('open', 'wb_open'), act('close', 'wb_close'), speech('s0'), speech('s1')];
    const r = run(held);
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1300); // s0 since 1,200
    let armed = true;
    breakBoardCode(r, 'writeBoardRecord', () => armed);
    let adopted = false;
    expect(() => {
      adopted = r.engine.adoptScene({ ...r.scene, actions: [...held, speech('s2')] } as Scene);
    }).not.toThrow();
    armed = false;
    expect(adopted).toBe(true);
    expect(r.record()).toMatchObject({ failed: true });
    expect(mocks.error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8000);
    expect(said(r)).toEqual([
      ['s0', 1200],
      ['s1', 3200],
      ['s2', 5200],
    ]);
    expect(r.modes).toEqual(['playing', 'idle']);
  });
});
