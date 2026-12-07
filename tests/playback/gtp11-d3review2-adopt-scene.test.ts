/**
 * GTP fix-plan V1.1 D3-review-2 item 1 (6 Dec 2026): `PlaybackEngine.adoptScene` — the same
 * scene came back released (the held projection plus the solution; every kept action keeps
 * its id). The engine takes its actions IN PLACE: its position is mapped by the id of the
 * action it last took (the open activity while it waits on one), its mode, timers and the
 * open activity are untouched. Completing the activity then plays on into the released
 * actions after it (the solution), only when playing — exactly like `completeActivity`.
 * Nothing is adopted (no field changes) for another scene, a position whose action id is
 * not in the released scene, an interrupted lecture or a live session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackEngine } from '@/lib/playback/engine';
import { useLectureMarksStore } from '@/lib/store/lecture-marks';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { ActionEngine } from '@/lib/action/engine';
import type { AudioPlayer } from '@/lib/utils/audio-player';
import type { PlaybackEngineCallbacks } from '@/lib/playback/types';

const speech = (id: string): Action =>
  ({ id, type: 'speech', text: `speech ${id}` }) as unknown as Action;
const activity = (id: string): Action =>
  ({
    id,
    type: 'activity',
    pattern: 'independent_application',
    prompt: 'Solve',
    inputType: 'numeric',
    evaluation: 'deterministic',
  }) as unknown as Action;

const sceneOf = (actions: Action[], id = 'scene-1'): Scene =>
  ({
    id,
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  }) as unknown as Scene;

const held = sceneOf([speech('sp-1'), activity('act'), speech('sp-next')]);
const released = sceneOf([
  speech('sp-1'),
  activity('act'),
  speech('sp-solution'),
  speech('sp-next'),
]);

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

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function build(callbacks: PlaybackEngineCallbacks = {}) {
  const onSpeechStart = vi.fn();
  const engine = new PlaybackEngine([held], createActionEngine(), createAudioPlayer(), {
    onActivityStart: vi.fn(),
    onSpeechStart,
    ...callbacks,
  });
  return { engine, onSpeechStart };
}

/** Plays to the open activity (sp-1's reading timer elapses). */
async function toActivity(engine: PlaybackEngine) {
  engine.start();
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  await flush();
}

describe('D3-review-2: adoptScene takes the released scene in place', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('while waiting on the activity: Done plays on into the solution (playing)', async () => {
    const { engine, onSpeechStart } = build();
    await toActivity(engine);
    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    expect(engine.adoptScene(released)).toBe(true);
    // Still waiting on the same activity; nothing played.
    expect(engine.getMode()).toBe('playing');
    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-solution');
    expect(engine.getSnapshot().actionIndex).toBe(3);
  });

  it('paused stays paused; resume plays the solution', async () => {
    const { engine, onSpeechStart } = build();
    await toActivity(engine);
    engine.pause();
    expect(engine.adoptScene(released)).toBe(true);
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    expect(engine.getMode()).toBe('paused');
    engine.resume();
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-solution');
  });

  it('a recap after adopting replays the released scene from its start', async () => {
    const { engine, onSpeechStart } = build();
    await toActivity(engine);
    expect(engine.adoptScene(released)).toBe(true);
    expect(await engine.jumpToAction(0, { autoplay: true })).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-1');
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    // The activity again, then (after Done) the solution.
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-solution');
  });

  // GTP fix-plan V1.1 F4-review m3: adopted while the activity is open, the action after it has
  // not started, so a mark whose `until` names it stays on screen; the next step ends it.
  it('F4-review m3: a mark whose until is the next action survives adoption, then ends on time', async () => {
    const mark = {
      id: 'an-1',
      type: 'annotate',
      elementId: 'el-a',
      mark: 'box',
      until: 'sp-solution',
    } as unknown as Action;
    const heldWithMark = sceneOf([speech('sp-0'), mark, speech('sp-1'), activity('act')]);
    const releasedWithMark = sceneOf([
      speech('sp-0'),
      mark,
      speech('sp-1'),
      activity('act'),
      speech('sp-solution'),
      speech('sp-next'),
    ]);
    const onSpeechStart = vi.fn();
    const engine = new PlaybackEngine([heldWithMark], createActionEngine(), createAudioPlayer(), {
      onActivityStart: vi.fn(),
      onSpeechStart,
    });
    await toActivity(engine);
    expect(engine.getActiveActivityId()).toBe('act');
    expect(useLectureMarksStore.getState().annotations.map((a) => a.id)).toEqual(['an-1']);
    expect(engine.adoptScene(releasedWithMark)).toBe(true);
    expect(useLectureMarksStore.getState().annotations.map((a) => a.id)).toEqual(['an-1']);
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-solution');
    expect(useLectureMarksStore.getState().annotations).toEqual([]);
  });

  it('refuses, changing nothing: another scene, or the position is not in the released scene', async () => {
    const { engine, onSpeechStart } = build();
    await toActivity(engine);
    expect(engine.adoptScene(sceneOf(released.actions!, 'scene-2'))).toBe(false);
    expect(engine.adoptScene(sceneOf([speech('sp-1'), speech('sp-solution')]))).toBe(false);
    // Unchanged: Done plays the HELD scene's next action.
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-next');
  });
});
