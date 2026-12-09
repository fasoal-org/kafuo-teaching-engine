/**
 * GTP DG5-WP1 T2/T3 and WP4 (engine): authored `pause` and in-slide `activity` in the
 * PlaybackEngine — real intervals, freeze on pause, learner continue, the activity wait,
 * interruption returns to the same point, and consumers without a handler never stall.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackEngine } from '@/lib/playback/engine';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { ActionEngine } from '@/lib/action/engine';
import type { AudioPlayer } from '@/lib/utils/audio-player';
import type { PlaybackEngineCallbacks } from '@/lib/playback/types';
import { MAX_PAUSE_MS } from '@/lib/choreography/pause';
import { resolveActionTimeline } from '@/lib/choreography/timeline';
import { planEffectLifetime } from '@/lib/choreography/effect-lifetime';

function scene(actions: Action[]): Scene {
  return {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene 1',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
}

function createActionEngine(): ActionEngine {
  return {
    execute: vi.fn(async () => {}),
    clearEffects: vi.fn(),
    clearCappedEffects: vi.fn(),
    resetPlaybackVisualState: vi.fn(),
    pauseEffects: vi.fn(),
    resumeEffects: vi.fn(),
    releaseSpeechHeldEffects: vi.fn(),
    releaseSpeechHoldsToFallback: vi.fn(),
    setMediaClock: vi.fn(),
    setEffectSpeed: vi.fn(),
    rebaseEffectClocks: vi.fn(),
    holdEffectClocks: vi.fn(),
  } as unknown as ActionEngine;
}

function createAudioPlayer(): AudioPlayer {
  return {
    play: vi.fn(async () => false),
    onEnded: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    isPlaying: vi.fn(() => false),
    hasActiveAudio: vi.fn(() => false),
  } as unknown as AudioPlayer;
}

const pause = (id: string, resume: 'auto' | 'learner', durationMs?: number): Action =>
  ({
    id,
    type: 'pause',
    purpose: 'thinking',
    resume,
    ...(durationMs !== undefined ? { durationMs } : {}),
  }) as unknown as Action;

const activity = (id: string): Action =>
  ({
    id,
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'Is 4 even?',
    inputType: 'true_false',
    evaluation: 'deterministic',
    key: { kind: 'true_false', value: true },
  }) as unknown as Action;

const spotlight = (id: string): Action =>
  ({ id, type: 'spotlight', elementId: 'el-1' }) as unknown as Action;
const video = (id: string): Action =>
  ({ id, type: 'play_video', elementId: 'v-1' }) as unknown as Action;
const speech = (id: string): Action =>
  ({ id, type: 'speech', text: `speech ${id}` }) as unknown as Action;

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function build(actions: Action[], callbacks: PlaybackEngineCallbacks = {}) {
  const actionEngine = createActionEngine();
  const onComplete = vi.fn();
  const engine = new PlaybackEngine([scene(actions)], actionEngine, createAudioPlayer(), {
    onComplete,
    ...callbacks,
  });
  return { engine, actionEngine, onComplete };
}

describe('DG5-WP1 authored pause in the engine', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('an automatic pause is a real interval: nothing runs until it elapses', async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const { engine, actionEngine, onComplete } = build([pause('p1', 'auto', 3000), video('v')], {
      onAuthoredPauseStart: onStart,
      onAuthoredPauseEnd: onEnd,
    });
    engine.start();
    await flush();
    expect(onStart).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1', purpose: 'thinking', resume: 'auto', durationMs: 3000 }),
    );
    expect(engine.getAuthoredPauseId()).toBe('p1');
    await vi.advanceTimersByTimeAsync(2999);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(onEnd).toHaveBeenCalledWith('p1');
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
    await flush();
    expect(onComplete).toHaveBeenCalled();
  });

  it('pause() freezes the remaining interval and resume() continues it', async () => {
    const { engine, actionEngine } = build([pause('p1', 'auto', 3000), video('v')]);
    engine.start();
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    engine.pause();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    engine.resume();
    await vi.advanceTimersByTimeAsync(1999);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('a learner pause waits for continueAfterPause(), however long', async () => {
    const { engine, actionEngine } = build([pause('p1', 'learner'), video('v')], {
      onAuthoredPauseStart: vi.fn(),
    });
    engine.start();
    await flush();
    await vi.advanceTimersByTimeAsync(10 * MAX_PAUSE_MS);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    expect(engine.continueAfterPause()).toBe(true);
    await flush();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
    expect(engine.continueAfterPause()).toBe(false);
  });

  it('a learner pause with no handler is skipped (nothing could resume it)', async () => {
    const { engine, actionEngine } = build([pause('p1', 'learner'), video('v')]);
    engine.start();
    await flush();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('a malformed or over-long automatic pause is skipped', async () => {
    const { engine, actionEngine } = build([
      pause('p1', 'auto'),
      pause('p2', 'auto', MAX_PAUSE_MS + 1),
      video('v'),
    ]);
    engine.start();
    await flush();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('stop() ends the pause for the UI', async () => {
    const onEnd = vi.fn();
    const { engine } = build([pause('p1', 'learner'), video('v')], {
      onAuthoredPauseStart: vi.fn(),
      onAuthoredPauseEnd: onEnd,
    });
    engine.start();
    await flush();
    engine.stop();
    expect(onEnd).toHaveBeenCalledWith('p1');
    expect(engine.getAuthoredPauseId()).toBeNull();
  });

  it('effects stay through a pause (DG1-WP2 lifetime) and stop at an activity', () => {
    const withPause = [spotlight('s'), pause('p', 'auto', 2000), speech('a')];
    expect(planEffectLifetime(withPause, 0)).toEqual({ holdSpeechIndex: 2, capMs: null });
    const withActivity = [spotlight('s'), activity('act'), speech('a')];
    expect(planEffectLifetime(withActivity, 0)?.holdSpeechIndex).toBeNull();
  });

  it('the export timeline gives an automatic pause its interval and a learner wait none', () => {
    const segments = resolveActionTimeline([
      {
        id: 'sc',
        actions: [pause('p1', 'auto', 2500), pause('p2', 'learner', 4000), activity('a1')],
      } as never,
    ]);
    expect(segments.map((segment) => segment.durationMs)).toEqual([2500, 0, 0]);
  });
});

describe('DG5-WP4 activity wait in the engine', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits on the activity until completeActivity(id)', async () => {
    const onActivityStart = vi.fn();
    const onActivityEnd = vi.fn();
    const { engine, actionEngine } = build([activity('a1'), video('v')], {
      onActivityStart,
      onActivityEnd,
    });
    engine.start();
    await flush();
    expect(onActivityStart).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a1', sceneId: 'scene-1' }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(actionEngine.execute).not.toHaveBeenCalled();
    expect(engine.completeActivity('other')).toBe(false);
    expect(engine.completeActivity('a1')).toBe(true);
    await flush();
    expect(onActivityEnd).toHaveBeenCalledWith('a1');
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('a consumer without an activity UI skips it (no stall)', async () => {
    const { engine, actionEngine } = build([activity('a1'), video('v')]);
    engine.start();
    await flush();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('completing while paused continues on resume, not before', async () => {
    const { engine, actionEngine } = build([activity('a1'), video('v')], {
      onActivityStart: vi.fn(),
    });
    engine.start();
    await flush();
    engine.pause();
    expect(engine.completeActivity('a1')).toBe(true);
    await flush();
    expect(actionEngine.execute).not.toHaveBeenCalled();
    engine.resume();
    await flush();
    expect(actionEngine.execute).toHaveBeenCalledTimes(1);
  });

  it('resume() while the activity is open only resumes the mode', async () => {
    const { engine, actionEngine } = build([activity('a1'), video('v')], {
      onActivityStart: vi.fn(),
    });
    engine.start();
    await flush();
    engine.pause();
    engine.resume();
    await flush();
    expect(engine.getMode()).toBe('playing');
    expect(engine.getActiveActivityId()).toBe('a1');
    expect(actionEngine.execute).not.toHaveBeenCalled();
  });

  it('a question mid-activity closes it and the return presents it again (WP5-T3)', async () => {
    const onActivityStart = vi.fn();
    const onActivityEnd = vi.fn();
    const { engine } = build([activity('a1'), video('v')], { onActivityStart, onActivityEnd });
    engine.start();
    await flush();
    engine.handleUserInterrupt('why?');
    expect(onActivityEnd).toHaveBeenCalledWith('a1');
    expect(engine.getActiveActivityId()).toBeNull();
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await flush();
    expect(onActivityStart).toHaveBeenCalledTimes(2);
    expect(onActivityStart.mock.calls[1]![0]).toMatchObject({ id: 'a1' });
  });

  it('a reload restores to the activity (snapshot points at it while it waits)', async () => {
    const onProgress = vi.fn();
    const { engine } = build([speech('s0'), activity('a1')], {
      onProgress,
      onActivityStart: vi.fn(),
    });
    engine.restoreFromSnapshot({ sceneIndex: 0, actionIndex: 1, consumedDiscussions: [] });
    engine.continuePlayback();
    await flush();
    expect(engine.getActiveActivityId()).toBe('a1');
    expect(onProgress.mock.calls.at(-1)![0]).toMatchObject({ actionIndex: 1 });
  });
});
