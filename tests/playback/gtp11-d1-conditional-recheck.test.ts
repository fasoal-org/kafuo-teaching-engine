/**
 * GTP fix-plan V1.1 D1 (6 Dec 2026): the engine's one new runtime capability — an authored
 * recheck (`conditional: { after, when: 'incorrect' }`, placed directly after the activity
 * it names) is SKIPPED in the normal flow. `completeActivity(id, { recheck: true })` arms it
 * once: the very next action plays only if it is the recheck naming `id`; the lecture then
 * continues at the authored next point (the action after the recheck). The recheck itself
 * can never arm another (bounded: one recheck per activity, no loop). A jump or stop drops
 * an armed recheck. The engine does not care about the input type (the decision does).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackEngine } from '@/lib/playback/engine';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { ActionEngine } from '@/lib/action/engine';
import type { AudioPlayer } from '@/lib/utils/audio-player';

const speech = (id: string): Action =>
  ({ id, type: 'speech', text: `speech ${id}` }) as unknown as Action;
const activity = (id: string, after?: string): Action =>
  ({
    id,
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'Check',
    inputType: 'numeric',
    evaluation: 'deterministic',
    ...(after ? { conditional: { after, when: 'incorrect' } } : {}),
  }) as unknown as Action;

const scene = {
  id: 'scene-1',
  stageId: 'stage-1',
  type: 'slide',
  title: 'Scene',
  order: 1,
  content: { type: 'slide', canvas: {} },
  actions: [speech('sp-1'), activity('act'), activity('act-recheck', 'act'), speech('sp-next')],
} as unknown as Scene;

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

function build() {
  const onSpeechStart = vi.fn();
  const onActivityStart = vi.fn();
  const engine = new PlaybackEngine([scene], createActionEngine(), createAudioPlayer(), {
    onActivityStart,
    onSpeechStart,
  });
  return { engine, onSpeechStart, onActivityStart };
}

async function toActivity(engine: PlaybackEngine) {
  engine.start();
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  await flush();
}

const started = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map((call) => (call[0] as { id: string }).id);

describe('D1: the engine skips an authored recheck unless the decision arms it', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('normal flow (no recheck asked): the recheck is skipped', async () => {
    const { engine, onSpeechStart, onActivityStart } = build();
    await toActivity(engine);
    expect(engine.getActiveActivityId()).toBe('act');
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    expect(started(onActivityStart)).toEqual(['act']);
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-next');
  });

  it('a recheck asked: it plays next, then the lecture continues at the authored next point', async () => {
    const { engine, onSpeechStart, onActivityStart } = build();
    await toActivity(engine);
    expect(engine.completeActivity('act', { recheck: true })).toBe(true);
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act-recheck']);
    expect(engine.getActiveActivityId()).toBe('act-recheck');
    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    // The recheck cannot arm another (bounded): it continues at sp-next.
    expect(engine.completeActivity('act-recheck', { recheck: true })).toBe(true);
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act-recheck']);
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-next');
  });

  it('paused: the armed recheck waits for resume', async () => {
    const { engine, onActivityStart } = build();
    await toActivity(engine);
    engine.pause();
    expect(engine.completeActivity('act', { recheck: true })).toBe(true);
    await flush();
    expect(started(onActivityStart)).toEqual(['act']);
    engine.resume();
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act-recheck']);
  });

  it('a jump drops an armed recheck', async () => {
    const { engine, onSpeechStart, onActivityStart } = build();
    await toActivity(engine);
    engine.pause();
    expect(engine.completeActivity('act', { recheck: true })).toBe(true);
    expect(await engine.jumpToAction(0, { autoplay: true })).toBe(true);
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-1');
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(engine.completeActivity('act')).toBe(true);
    await flush();
    // Only the two plays of `act`: the recheck armed before the jump never plays.
    expect(started(onActivityStart)).toEqual(['act', 'act']);
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-next');
  });
});
