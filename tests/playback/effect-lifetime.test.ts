/**
 * DG1-WP2 (FR-DG1-03/04): a spotlight / laser lives for its following speech, survives a
 * pause, is restored on a seek, never clears from an obsolete timer, and follows speed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { StageStore } from '@/lib/api/stage-api';
import type { AudioPlayer } from '@/lib/utils/audio-player';

const canvas = vi.hoisted(() => {
  const state = {
    spotlightElementId: '',
    laserElementId: '',
    highlightedElementIds: [] as string[],
    setSpotlight: (id: string) => {
      state.spotlightElementId = id;
    },
    setLaser: (id: string) => {
      state.laserElementId = id;
    },
    clearSpotlight: () => {
      state.spotlightElementId = '';
    },
    clearLaser: () => {
      state.laserElementId = '';
    },
    clearAllEffects: () => {
      state.spotlightElementId = '';
      state.laserElementId = '';
      state.highlightedElementIds = [];
    },
    pauseVideo: () => {},
    setWhiteboardOpen: () => {},
    setWhiteboardClearing: () => {},
  };
  return state;
});

vi.mock('@/lib/store/canvas', () => ({ useCanvasStore: { getState: () => canvas } }));
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: { get: () => ({ success: false }), update: () => {} },
  }),
}));
vi.mock('@/lib/store/settings', () => ({
  useSettingsStore: { getState: () => ({ ttsEnabled: false }) },
}));

import { ActionEngine } from '@/lib/action/engine';
import { PlaybackEngine } from '@/lib/playback/engine';
import {
  EFFECT_FALLBACK_MS,
  LASER_MAX_MS,
  effectsAliveAt,
  planEffectLifetime,
  resolveActionTimeline,
} from '@/lib/choreography';

const stageStore = { getState: vi.fn(), setState: vi.fn(), subscribe: vi.fn() } as never;

const spotlight = (id: string, elementId = 'el-1'): Action =>
  ({ id, type: 'spotlight', elementId }) as Action;
const laser = (id: string, elementId = 'el-2'): Action =>
  ({ id, type: 'laser', elementId }) as Action;
/** No audio: the reading timer dwells 240 ms per word (floor 2000 ms). */
const speech = (id: string, words: number): Action =>
  ({ id, type: 'speech', text: Array.from({ length: words }, () => 'word').join(' ') }) as Action;
const discussion = (id: string): Action =>
  ({ id, type: 'discussion', topic: 't', prompt: 'p' }) as Action;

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

function audioPlayer(): AudioPlayer {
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

function playback(actions: Action[], speed = 1) {
  const actionEngine = new ActionEngine(stageStore as unknown as StageStore);
  const engine = new PlaybackEngine([scene(actions)], actionEngine, audioPlayer(), {
    getPlaybackSpeed: () => speed,
  });
  return { engine, actionEngine };
}

beforeEach(() => {
  vi.useFakeTimers();
  canvas.clearAllEffects();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('planEffectLifetime (the shared rule)', () => {
  it('holds a spotlight for the speech that follows it, with no cap', () => {
    expect(planEffectLifetime([spotlight('s'), speech('a', 40)], 0)).toEqual({
      holdSpeechIndex: 1,
      capMs: null,
    });
  });

  it('caps a laser at LASER_MAX_MS even while its speech plays', () => {
    expect(planEffectLifetime([laser('l'), speech('a', 40)], 0)).toEqual({
      holdSpeechIndex: 1,
      capMs: LASER_MAX_MS,
    });
  });

  it('falls back to the fixed cap with no following speech', () => {
    expect(planEffectLifetime([spotlight('s')], 0)).toEqual({
      holdSpeechIndex: null,
      capMs: EFFECT_FALLBACK_MS,
    });
    expect(planEffectLifetime([spotlight('s'), discussion('d'), speech('a', 4)], 0)).toEqual({
      holdSpeechIndex: null,
      capMs: EFFECT_FALLBACK_MS,
    });
  });

  it('lets the next same-kind effect end the search, not the other kind', () => {
    expect(planEffectLifetime([spotlight('s1'), spotlight('s2'), speech('a', 4)], 0)).toEqual({
      holdSpeechIndex: null,
      capMs: EFFECT_FALLBACK_MS,
    });
    expect(planEffectLifetime([spotlight('s'), laser('l'), speech('a', 4)], 0)).toEqual({
      holdSpeechIndex: 2,
      capMs: null,
    });
  });

  it('finds the effects still visible at a seek target', () => {
    const actions = [spotlight('s'), speech('a', 10), speech('b', 10)];
    expect(effectsAliveAt(actions, 1).map((e) => e.index)).toEqual([0]);
    expect(effectsAliveAt(actions, 2)).toEqual([]);
  });
});

describe('ActionEngine effect lifetime', () => {
  it('keeps the 5 s fallback when the caller gives no lifetime (live chat actions)', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(spotlight('s'));
    vi.advanceTimersByTime(EFFECT_FALLBACK_MS - 1);
    expect(canvas.spotlightElementId).toBe('el-1');
    vi.advanceTimersByTime(1);
    expect(canvas.spotlightElementId).toBe('');
  });

  it('holds past 5 s until the following speech ends', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(spotlight('s'), {
      effectLifetime: { holdUntilSpeechEnd: true, capMs: null },
    });
    vi.advanceTimersByTime(12_000);
    expect(canvas.spotlightElementId).toBe('el-1');
    engine.releaseSpeechHeldEffects();
    expect(canvas.spotlightElementId).toBe('');
  });

  it('clears a laser at its cap while the spotlight stays (independent kinds)', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(spotlight('s'), {
      effectLifetime: { holdUntilSpeechEnd: true, capMs: null },
    });
    void engine.execute(laser('l'), {
      effectLifetime: { holdUntilSpeechEnd: true, capMs: LASER_MAX_MS },
    });
    vi.advanceTimersByTime(LASER_MAX_MS);
    expect(canvas.laserElementId).toBe('');
    expect(canvas.spotlightElementId).toBe('el-1');
  });

  it('suspends a cap during a 6 s pause and finishes the remaining time after', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(laser('l'), {
      effectLifetime: { holdUntilSpeechEnd: false, capMs: LASER_MAX_MS },
    });
    vi.advanceTimersByTime(1000);
    engine.pauseEffects();
    vi.advanceTimersByTime(6000);
    expect(canvas.laserElementId).toBe('el-2');
    engine.resumeEffects();
    vi.advanceTimersByTime(1499);
    expect(canvas.laserElementId).toBe('el-2');
    vi.advanceTimersByTime(1);
    expect(canvas.laserElementId).toBe('');
  });

  it('cancels the old timer when a new effect of the same kind replaces it', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(spotlight('old', 'el-old'));
    vi.advanceTimersByTime(4000);
    void engine.execute(spotlight('new', 'el-new'), {
      effectLifetime: { holdUntilSpeechEnd: true, capMs: null },
    });
    vi.advanceTimersByTime(10_000);
    expect(canvas.spotlightElementId).toBe('el-new');
  });

  it('scales a cap by playback speed (1.5×)', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(laser('l'), {
      effectLifetime: { holdUntilSpeechEnd: false, capMs: LASER_MAX_MS, speed: 1.5 },
    });
    vi.advanceTimersByTime(1600); // 2,500 / 1.5 ≈ 1,667 ms of wall time
    expect(canvas.laserElementId).toBe('el-2');
    vi.advanceTimersByTime(100);
    expect(canvas.laserElementId).toBe('');
  });

  it('gives a held effect the fallback from an interrupt instead of lingering', () => {
    const engine = new ActionEngine(stageStore as unknown as StageStore);
    void engine.execute(spotlight('s'), {
      effectLifetime: { holdUntilSpeechEnd: true, capMs: null },
    });
    vi.advanceTimersByTime(8000);
    engine.releaseSpeechHoldsToFallback();
    vi.advanceTimersByTime(EFFECT_FALLBACK_MS - 1);
    expect(canvas.spotlightElementId).toBe('el-1');
    vi.advanceTimersByTime(1);
    expect(canvas.spotlightElementId).toBe('');
  });
});

describe('PlaybackEngine effect lifetime', () => {
  it('keeps a spotlight through its following speech and clears it at that speech’s end', async () => {
    // 40 words → 9,600 ms of reading time; real 214 clips are ~10.8 s (median).
    const { engine } = playback([spotlight('s'), speech('a', 40), speech('b', 40)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(canvas.spotlightElementId).toBe('el-1'); // past the old 5 s auto-clear
    await vi.advanceTimersByTimeAsync(3600);
    expect(canvas.spotlightElementId).toBe(''); // speech "a" ended; "b" is not its segment
  });

  it('survives a 6 s pause and clears at the segment end after resume', async () => {
    const { engine } = playback([spotlight('s'), speech('a', 40), speech('b', 40)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    engine.pause();
    await vi.advanceTimersByTimeAsync(6000);
    expect(canvas.spotlightElementId).toBe('el-1');
    engine.resume();
    await vi.advanceTimersByTimeAsync(5599);
    expect(canvas.spotlightElementId).toBe('el-1');
    await vi.advanceTimersByTimeAsync(1);
    expect(canvas.spotlightElementId).toBe('');
  });

  it('uses the 5 s fallback when no speech follows (silent beat)', async () => {
    const { engine } = playback([speech('a', 10), spotlight('s'), discussion('d')]);
    engine.start();
    await vi.advanceTimersByTimeAsync(2400 + EFFECT_FALLBACK_MS - 1);
    expect(canvas.spotlightElementId).toBe('el-1');
    await vi.advanceTimersByTimeAsync(1);
    expect(canvas.spotlightElementId).toBe('');
  });

  it('restores the effect on a seek inside its cue and not beyond it', async () => {
    const actions = [speech('a', 10), spotlight('s'), speech('b', 40), speech('c', 40)];
    const inside = playback(actions);
    expect(await inside.engine.jumpToAction(2, { autoplay: false })).toBe(true);
    expect(canvas.spotlightElementId).toBe('el-1');

    canvas.clearAllEffects();
    const beyond = playback(actions);
    expect(await beyond.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    expect(canvas.spotlightElementId).toBe('');
  });

  it('drops the earlier playback’s timers on a seek, so they never clear the restored effect', async () => {
    const actions = [laser('l0', 'el-old'), speech('a', 10), spotlight('s'), speech('b', 40)];
    const { engine } = playback(actions);
    engine.start(); // the laser's 2.5 s cap starts counting
    await vi.advanceTimersByTimeAsync(500);
    expect(await engine.jumpToAction(3, { autoplay: true })).toBe(true);
    await vi.advanceTimersByTimeAsync(LASER_MAX_MS);
    expect(canvas.spotlightElementId).toBe('el-1');
  });

  it('never lets a replaced scene’s engine clear the next scene’s effect', async () => {
    // One engine per scene (PlaybackChromeRoot): the old one is stopped on the switch.
    const first = playback([laser('l', 'el-old'), speech('a', 40)]);
    first.engine.start(); // its laser cap (2.5 s) is armed
    await vi.advanceTimersByTimeAsync(500);
    first.engine.stop();
    const second = playback([spotlight('s'), speech('b', 40)]);
    second.engine.start();
    await vi.advanceTimersByTimeAsync(LASER_MAX_MS + EFFECT_FALLBACK_MS);
    expect(canvas.spotlightElementId).toBe('el-1');
  });

  it('follows playback speed: the laser cap is media time (1.5×)', async () => {
    const { engine } = playback([laser('l'), speech('a', 40)], 1.5);
    engine.start();
    await vi.advanceTimersByTimeAsync(1600); // 2,500 / 1.5 ≈ 1,667 ms of wall time
    expect(canvas.laserElementId).toBe('el-2');
    await vi.advanceTimersByTimeAsync(100);
    expect(canvas.laserElementId).toBe(''); // the 6,400 ms speech is still playing
  });
});

describe('export parity (resolveActionTimeline)', () => {
  it('gives a spotlight its following speech, exactly as the engine', () => {
    const tl = resolveActionTimeline([scene([spotlight('s'), speech('a', 40), speech('b', 40)])]);
    expect(tl[0]).toMatchObject({ startMs: 0, durationMs: 9600 });
  });

  it('caps a laser at LASER_MAX_MS / speed', () => {
    const tl = resolveActionTimeline([scene([laser('l'), speech('a', 40)])], {
      playbackSpeed: 1.5,
    });
    expect(tl[0].durationMs).toBeCloseTo(LASER_MAX_MS / 1.5);
  });
});
