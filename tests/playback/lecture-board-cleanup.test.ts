import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import {
  endLectureBoard,
  lectureBoardEpoch,
  setLectureBoardMinimized,
} from '@/lib/action/lecture-board';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

/**
 * Lecture whiteboard plan rev 4 §5.7. W1: the lecture board never rides into the next
 * scene, and a lecture clear waiting on its animation never empties a later board. W2:
 * the lecture draws on its own board, so the tutor's (Stage) board is never touched.
 */
const tutor = vi.hoisted(() => ({
  elements: [] as unknown[],
  update: vi.fn(),
  get: vi.fn(),
  pushSnapshot: vi.fn(),
}));

vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: {
      get: () => {
        tutor.get();
        return { success: true, data: { id: 'wb-1', elements: tutor.elements } };
      },
      addElement: (element: unknown) => tutor.elements.push(element),
      update: (patch: { elements: unknown[] }) => {
        tutor.update(patch);
        tutor.elements = patch.elements;
      },
    },
  }),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ pushSnapshot: tutor.pushSnapshot }) },
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

const lecture = { origin: 'lecture' } as const;
const draw = (id: string): Action =>
  ({ id, type: 'wb_draw_text', content: id, x: 60, y: 40 }) as Action;
const actionEngine = () => new ActionEngine({ getState: vi.fn() } as unknown as StageStore);
const lectureBoard = () => useCanvasStore.getState().lectureBoard;
const lectureTexts = () =>
  (lectureBoard()?.whiteboard.elements ?? []).map((el) => (el as { content?: string }).content);

async function run(promise: Promise<void>) {
  await vi.advanceTimersByTimeAsync(5000);
  await promise;
}

describe('lecture board cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
    tutor.elements = [];
    tutor.update.mockClear();
    tutor.get.mockClear();
    tutor.pushSnapshot.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('draws on the lecture board only, and drops it when the scene ends mid-phase', async () => {
    const engine = actionEngine();
    await run(engine.execute({ id: 'o', type: 'wb_open' } as Action, lecture));
    await run(engine.execute(draw('step-1'), lecture));
    expect(lectureBoard()).toMatchObject({ open: true, minimized: false });
    expect(lectureTexts()).toEqual([expect.stringContaining('step-1')]);
    expect(tutor.get).not.toHaveBeenCalled(); // F-20: no Stage whiteboard is created
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
    endLectureBoard();
    expect(lectureBoard()).toBeNull();
    expect(tutor.update).not.toHaveBeenCalled();
  });

  it('closes the lecture board on a lecture close, and leaves a chat-opened board alone', async () => {
    const engine = actionEngine();
    await run(engine.execute({ id: 'o', type: 'wb_open' } as Action, lecture));
    await run(engine.execute({ id: 'c', type: 'wb_close' } as Action, lecture));
    expect(lectureBoard()?.open).toBe(false);
    await run(engine.execute(draw('tutor')));
    endLectureBoard();
    expect(tutor.elements).toHaveLength(1);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    expect(tutor.update).not.toHaveBeenCalled();
  });

  it('never lets a stale lecture clear empty the next scene’s board', async () => {
    const engine = actionEngine();
    await run(engine.execute({ id: 'o', type: 'wb_open' } as Action, lecture));
    await run(engine.execute(draw('scene-a'), lecture));
    const clear = engine.execute({ id: 'x', type: 'wb_clear' } as Action, lecture);
    await vi.advanceTimersByTimeAsync(10); // the clear is now waiting on its animation
    expect(lectureBoard()?.clearing).toBe(true);
    endLectureBoard(); // skip to the next slide while the clear animates
    const next = actionEngine();
    // The next scene draws before the old clear's wait ends (its prefix, silently).
    await next.execute({ id: 'o2', type: 'wb_open' } as Action, { ...lecture, silent: true });
    await next.execute(draw('scene-b'), { ...lecture, silent: true });
    await run(clear);
    expect(lectureTexts()).toEqual([expect.stringContaining('scene-b')]);
    expect(lectureBoard()?.clearing).toBe(false);
    expect(tutor.pushSnapshot).not.toHaveBeenCalled(); // the tutor's history never holds it
  });

  it('fences a waiting clear on seek and on interrupt', async () => {
    const engine = actionEngine();
    await run(engine.execute(draw('a'), lecture));
    const seekClear = engine.execute({ id: 'x', type: 'wb_clear' } as Action, lecture);
    await vi.advanceTimersByTimeAsync(10);
    engine.resetPlaybackVisualState();
    await engine.execute(draw('rebuilt'), { ...lecture, silent: true });
    await run(seekClear);
    expect(lectureTexts()).toHaveLength(1);

    const interruptClear = engine.execute({ id: 'y', type: 'wb_clear' } as Action, lecture);
    await vi.advanceTimersByTimeAsync(10);
    const before = lectureBoardEpoch();
    playback([]).handleUserInterrupt('a question');
    expect(lectureBoardEpoch()).toBe(before + 1);
    expect(lectureBoard()?.clearing).toBe(false);
    await run(interruptClear);
    expect(lectureTexts()).toHaveLength(1);
  });

  it('drops a lecture drawing whose auto-open wait is fenced by a seek or a scene switch', async () => {
    const engine = actionEngine();
    const late = engine.execute(draw('late'), lecture); // closed board: auto-open waits
    await vi.advanceTimersByTimeAsync(10);
    engine.resetPlaybackVisualState(); // seek
    await engine.execute(draw('rebuilt'), { ...lecture, silent: true });
    await run(late);
    expect(lectureTexts()).toEqual([expect.stringContaining('rebuilt')]);

    endLectureBoard();
    const stale = engine.execute(draw('stale'), lecture);
    await vi.advanceTimersByTimeAsync(10);
    endLectureBoard(); // scene switch
    const next = actionEngine();
    await next.execute(draw('next-scene'), { ...lecture, silent: true });
    await run(stale);
    expect(lectureTexts()).toEqual([expect.stringContaining('next-scene')]);
  });

  it('keeps a tutor drawing through a lecture phase, a seek, a minimize and a question', async () => {
    const engine = actionEngine();
    await run(engine.execute(draw('tutor-1'))); // the tutor's board, open
    await run(engine.execute({ id: 'o', type: 'wb_open' } as Action, lecture));
    // W2 acceptance 6: the lecture hides the tutor's board, which stays saved.
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
    await run(engine.execute(draw('step-1'), lecture));
    setLectureBoardMinimized(true);
    expect(lectureBoard()).toMatchObject({ open: true, minimized: true });
    engine.resetPlaybackVisualState(); // seek
    await run(engine.execute({ id: 'o2', type: 'wb_open' } as Action, lecture));
    playback([]).handleEndDiscussion(); // a question ended inside the phase
    expect(lectureBoard()).toBeNull();
    endLectureBoard(); // next slide
    expect(tutor.elements).toHaveLength(1);
    expect(tutor.update).not.toHaveBeenCalled();
  });

  it('starts the speech with the first drawing and draws the rest while it plays', async () => {
    const execute = vi.fn(async () => {});
    const onSpeechStart = vi.fn();
    const speech = { id: 's', type: 'speech', text: 'the step' } as Action;
    const engine = playback([draw('d1'), draw('d2'), draw('d3'), speech], execute, {
      onSpeechStart,
    });
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(execute.mock.calls).toEqual([[draw('d1'), { origin: 'lecture', silent: true }]]);
    expect(onSpeechStart).toHaveBeenCalledWith('the step');
    await vi.advanceTimersByTimeAsync(900);
    expect(execute).toHaveBeenLastCalledWith(draw('d2'), { origin: 'lecture', silent: true });
    await vi.advanceTimersByTimeAsync(900);
    expect(execute).toHaveBeenLastCalledWith(draw('d3'), { origin: 'lecture', silent: true });
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('drops the drawings not yet drawn when the lecture stops or seeks', async () => {
    const execute = vi.fn(async () => {});
    const speech = { id: 's', type: 'speech', text: 'the step' } as Action;
    const stopped = playback([draw('d1'), draw('d2'), draw('d3'), speech], execute);
    stopped.start();
    await vi.advanceTimersByTimeAsync(0);
    stopped.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(execute).toHaveBeenCalledTimes(1);

    execute.mockClear();
    const sought = playback([draw('d1'), draw('d2'), speech, speech], execute);
    sought.start();
    await vi.advanceTimersByTimeAsync(0);
    await sought.jumpToAction(3, { autoplay: false }); // its prefix replays d1 and d2 silently
    const replayed = execute.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(execute).toHaveBeenCalledTimes(replayed); // the scheduled d2 never lands twice
  });

  it('draws a run with no speech after it one by one, as before', async () => {
    const execute = vi.fn(async () => {});
    const engine = playback(
      [draw('d1'), draw('d2'), { id: 'x', type: 'wb_clear' } as Action],
      execute,
    );
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(execute.mock.calls.slice(0, 2)).toEqual([
      [draw('d1'), { origin: 'lecture' }],
      [draw('d2'), { origin: 'lecture' }],
    ]);
  });

  it('runs lecture-origin board Actions on both execute sites and ends the board on stop', async () => {
    const execute = vi.fn(async () => {});
    const engine = playback(
      [draw('d1'), draw('d2'), { id: 's', type: 'speech', text: 't' } as Action],
      execute,
    );
    expect(await engine.jumpToAction(2, { autoplay: false })).toBe(true);
    expect(execute.mock.calls).toEqual([
      [draw('d1'), { silent: true, origin: 'lecture' }],
      [draw('d2'), { silent: true, origin: 'lecture' }],
    ]);
    const linear = playback([draw('d3')], execute);
    linear.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenLastCalledWith(draw('d3'), { origin: 'lecture' });

    const real = actionEngine();
    await run(real.execute({ id: 'o', type: 'wb_open' } as Action, lecture));
    linear.stop();
    expect(lectureBoard()).toBeNull();
  });

  it('drops the previous scene’s lecture writes while it plays on after a switch', async () => {
    const stage = { currentSceneId: 'scene-a' };
    const engine = new ActionEngine(
      { getState: () => stage } as unknown as StageStore,
      null,
      null,
      'scene-a',
    );
    await run(engine.execute({ id: 'o', type: 'wb_open' } as Action, lecture));
    await run(engine.execute(draw('a-1'), lecture));
    expect(lectureBoard()?.sceneId).toBe('scene-a');

    stage.currentSceneId = 'scene-b'; // the switch: scene entry ends the board first
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: true }); // a tutor board shown on the new slide
    await run(engine.execute(draw('a-2'), lecture)); // the old engine has not stopped yet
    await run(engine.execute({ id: 'c', type: 'wb_close' } as Action, lecture));
    expect(lectureBoard()).toBeNull();
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
  });
});

function playback(
  actions: Action[],
  execute = vi.fn(async () => {}),
  callbacks: ConstructorParameters<typeof PlaybackEngine>[3] = {},
): PlaybackEngine {
  const scene = {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
  // GTP landing: the DG1-WP2 effect-lifetime methods PlaybackEngine now calls on staging.
  const engine = {
    execute,
    clearEffects: vi.fn(),
    resetPlaybackVisualState: vi.fn(),
    pauseEffects: vi.fn(),
    resumeEffects: vi.fn(),
    releaseSpeechHeldEffects: vi.fn(),
    releaseSpeechHoldsToFallback: vi.fn(),
    setMediaClock: vi.fn(),
    setEffectSpeed: vi.fn(),
    rebaseEffectClocks: vi.fn(),
    holdEffectClocks: vi.fn(),
  };
  const audio = {
    play: vi.fn(async () => true),
    onEnded: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    isPlaying: vi.fn(() => false),
    hasActiveAudio: vi.fn(() => false),
  } as unknown as AudioPlayer;
  return new PlaybackEngine([scene], engine as unknown as ActionEngine, audio, callbacks);
}
