/**
 * What P8 leaves alone (whiteboard plan §4.11 A, "Scope"; part E, last row but three): on
 * the legacy runtime nothing of the continuity rules exists.
 *
 * - No record ever has an owner or a failed state.
 * - No failure transition, bound, draft, token check or ownership question runs.
 * - The lecture epoch changes exactly where it changes today: a seek, an interrupt, the end
 *   of a question and a stop. A play, a pause, a resume, a released scene (adopted or
 *   refused) and a refused re-read leave it as it is.
 * - Every action is handed to the action engine with the options of today.
 *
 * The engines are built as every caller builds them today, with no runtime provider, and
 * once more with a provider that answers `legacy`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('@/lib/action/lecture-board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/action/lecture-board')>();
  const spied =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      spies.calls.push(name);
      return fn(...args);
    };
  return {
    ...actual,
    // Everything that exists for the expandable runtime only.
    failLectureBoard: spied('failLectureBoard', actual.failLectureBoard),
    lectureBoardFailed: spied('lectureBoardFailed', actual.lectureBoardFailed),
    lectureBoardOwnedBy: spied('lectureBoardOwnedBy', actual.lectureBoardOwnedBy),
    lectureBoardCreatedBy: spied('lectureBoardCreatedBy', actual.lectureBoardCreatedBy),
    lectureBoardTakes: spied('lectureBoardTakes', actual.lectureBoardTakes),
    raiseLectureBoardEpoch: spied('raiseLectureBoardEpoch', actual.raiseLectureBoardEpoch),
    reownLectureBoard: spied('reownLectureBoard', actual.reownLectureBoard),
    registerExpandableLectureBoard: spied(
      'registerExpandableLectureBoard',
      actual.registerExpandableLectureBoard,
    ),
    createLectureBoardDraft: spied('createLectureBoardDraft', actual.createLectureBoardDraft),
    publishLectureBoard: spied('publishLectureBoard', actual.publishLectureBoard),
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

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import {
  endLectureBoard,
  lectureBoardEpoch,
  lectureBoardRereadRefused,
} from '@/lib/action/lecture-board';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore, type LectureBoardState } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  act,
  ControlledAudio,
  legacyText,
  runScene,
  speech,
  type FakeClip,
} from './expandable-board-harness';

/**
 * 0 s0 · 1 open · 2 d1 · 3 d2 · 4 s1 · 5 delete d1 · 6 d3 · 7 transform d3 · 8 s2 ·
 * 9 clear · 10 close · 11 s3
 */
const scene = (): Action[] => [
  speech('s0', 'c0'),
  act('open', 'wb_open'),
  legacyText('d1', 40),
  legacyText('d2', 140),
  speech('s1', 'c1'),
  act('erase', 'wb_delete', { elementId: 'd1' }),
  legacyText('d3', 240),
  act('move', 'wb_transform', { elementId: 'd3', kind: 'geometric', dx: 10, dy: 0 }),
  speech('s2', 'c2'),
  act('clear', 'wb_clear'),
  act('close', 'wb_close'),
  speech('s3', 'c3'),
];
const clips = (): Record<string, FakeClip> => ({
  c0: { mediaMs: 1000 },
  c1: { mediaMs: 2500 },
  c2: { mediaMs: 3000 },
  c3: { mediaMs: 1000 },
});

/** The engines as every caller builds them today: no runtime provider is given. */
function engines() {
  const audio = new ControlledAudio(clips());
  const actions = scene();
  const played = { id: 'scene-1', actions } as unknown as Scene;
  const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: 'scene-1' }) };
  const actionEngine = new ActionEngine(
    stage as unknown as StageStore,
    audio.asPlayer(),
    null,
    'scene-1',
  );
  const handed: { type: string; options: Record<string, unknown> }[] = [];
  const execute = actionEngine.execute.bind(actionEngine);
  vi.spyOn(actionEngine, 'execute').mockImplementation((action, options = {}) => {
    handed.push({ type: action.type, options: { ...options } });
    return execute(action, options);
  });
  const engine = new PlaybackEngine([played], actionEngine, audio.asPlayer(), {
    getPlaybackSpeed: () => 1,
  });
  return { audio, engine, actionEngine, played, actions, handed };
}

const records: (LectureBoardState | null)[] = [];
let unsubscribe = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  records.length = 0;
  unsubscribe = useCanvasStore.subscribe((state) => records.push(state.lectureBoard));
  spies.calls.length = 0;
});
afterEach(() => {
  unsubscribe();
  endLectureBoard();
  vi.useRealTimers();
});

describe('the legacy runtime', () => {
  it('the epoch changes exactly where it changes today, a release and a refused re-read included', async () => {
    const { engine, played, actions } = engines();
    const epochs: [string, number][] = [];
    const base = lectureBoardEpoch();
    const mark = (name: string) => epochs.push([name, lectureBoardEpoch() - base]);

    engine.start();
    mark('play');
    await vi.advanceTimersByTimeAsync(2000); // the first step is landing
    mark('a step lands');
    engine.pause();
    mark('pause');
    engine.resume();
    mark('resume');
    // A released scene the engine refuses: its step's drawings are still landing.
    expect(engine.adoptScene({ ...played, actions: [...actions, speech('s4')] })).toBe(false);
    mark('a release the engine refuses');
    lectureBoardRereadRefused('scene-1');
    mark('a refused re-read');
    // To 9,000: the last sentence (8,490 … 9,490) is spoken, and no step is landing.
    await vi.advanceTimersByTimeAsync(7000);
    // A released scene the engine adopts in place.
    expect(engine.adoptScene({ ...played, actions: [...actions, speech('s4')] })).toBe(true);
    mark('a release the engine adopts');
    lectureBoardRereadRefused('scene-1');
    mark('a refused re-read, again');
    await engine.jumpToAction(4, { autoplay: true });
    mark('a seek');
    await vi.advanceTimersByTimeAsync(500);
    engine.handleUserInterrupt('a question');
    mark('a question');
    engine.handleEndDiscussion();
    mark('the end of the question');
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(200);
    mark('the play after it (a rebuild seek)');
    await vi.advanceTimersByTimeAsync(12000);
    mark('the lecture ends');
    engine.stop();
    mark('a stop');

    expect(epochs).toEqual([
      ['play', 0],
      ['a step lands', 0],
      ['pause', 0],
      ['resume', 0],
      ['a release the engine refuses', 0],
      ['a refused re-read', 0],
      ['a release the engine adopts', 0],
      ['a refused re-read, again', 0],
      ['a seek', 1],
      ['a question', 2],
      ['the end of the question', 3],
      ['the play after it (a rebuild seek)', 4],
      ['the lecture ends', 4],
      ['a stop', 5],
    ]);
    // Nothing of the expandable runtime ran.
    expect(spies.calls).toEqual([]);
    expect(engine.getLectureBoardState()).toBeNull();
  });

  it('no record ever has an owner, a failed state or a runtime', async () => {
    const { engine } = engines();
    engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    await engine.jumpToAction(8, { autoplay: true });
    await vi.advanceTimersByTimeAsync(6000);
    engine.stop();
    expect(records.some((record) => record !== null)).toBe(true);
    const keys = new Set(records.flatMap((record) => (record ? Object.keys(record) : [])));
    expect([...keys].sort()).toEqual([
      'clearing',
      'minimized',
      'open',
      'sceneId',
      'settle',
      'whiteboard',
    ]);
    expect(spies.calls).toEqual([]);
  });

  it('every board action is handed to the action engine with the options of today: no token, no bound', async () => {
    const { engine, handed } = engines();
    const bound = vi.spyOn(
      PlaybackEngine.prototype as unknown as { runBoardOperation: () => void },
      'runBoardOperation',
    );
    engine.start();
    await vi.advanceTimersByTimeAsync(12000);
    expect(engine.getMode()).toBe('idle');
    expect(bound).not.toHaveBeenCalled();
    bound.mockRestore();
    const board = handed.filter((entry) => entry.type.startsWith('wb_'));
    // In stored order, each once. The drawings of a step land while their speech plays.
    expect(board.map((entry) => entry.type)).toEqual([
      'wb_open',
      'wb_draw_text',
      'wb_draw_text',
      'wb_delete',
      'wb_draw_text',
      'wb_transform',
      'wb_clear',
      'wb_close',
    ]);
    expect(board.map((entry) => entry.options)).toEqual([
      { origin: 'lecture', speed: 1 },
      { origin: 'lecture', silent: true },
      { origin: 'lecture', silent: true },
      { origin: 'lecture' },
      { origin: 'lecture', silent: true },
      { origin: 'lecture', silent: true, formation: 'animate' },
      { origin: 'lecture' },
      { origin: 'lecture' },
    ]);
    expect(spies.calls).toEqual([]);
  });

  it('a provider that answers `legacy` is the same: a refused re-read and a release change nothing', async () => {
    const r = runScene(scene(), clips(), { runtime: 'legacy' });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(9000); // the last sentence: no step is landing
    const epoch = lectureBoardEpoch();
    const kept = r.record();
    lectureBoardRereadRefused('scene-1');
    expect(r.engine.adoptScene({ ...r.scene, actions: [...scene(), speech('s4')] })).toBe(true);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(r.record()).toBe(kept);
    expect(r.record()).not.toHaveProperty('owner');
    await vi.advanceTimersByTimeAsync(12000);
    expect(records.every((record) => record === null || !('failed' in record))).toBe(true);
    expect(spies.calls).toEqual([]);
    r.dispose();
  });
});

describe('the expandable runtime, for contrast', () => {
  it('the same journey goes through the token, the registration and the draft', async () => {
    const r = runScene(scene(), clips());
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    await r.engine.jumpToAction(8, { autoplay: true });
    await vi.advanceTimersByTimeAsync(6000);
    r.dispose();
    expect([...new Set(spies.calls)].sort()).toEqual([
      'createLectureBoardDraft',
      'lectureBoardCreatedBy',
      'lectureBoardFailed',
      'lectureBoardOwnedBy',
      'publishLectureBoard',
      'raiseLectureBoardEpoch',
      'registerExpandableLectureBoard',
    ]);
    expect(records.some((record) => record?.owner !== undefined)).toBe(true);
  });
});
