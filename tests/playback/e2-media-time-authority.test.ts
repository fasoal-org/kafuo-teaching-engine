/**
 * GTP Fix Plan V1.1 E2 (WB12, FR-DG1-03, WB03/WB04): effects follow the active clip's
 * media time, not the wall clock. A cap measures media time on the clip
 * (`AudioPlayer.getCurrentTime`); a speed change (also while paused) keeps the media time a
 * cap, a reading timer or the Pi fallback has left; a seek restores a capped spotlight or
 * laser still inside its cap with only what is left of it. Synthetic clips, no TTS.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { StageStore } from '@/lib/api/stage-api';
import { FakeMediaAudio } from './fake-media-audio';

const canvas = vi.hoisted(() => {
  const state = {
    spotlightElementId: '',
    laserElementId: '',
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
  actionMediaMs,
} from '@/lib/choreography';

const stageStore = { getState: vi.fn(), setState: vi.fn(), subscribe: vi.fn() } as never;

const spotlight = (id: string): Action => ({ id, type: 'spotlight', elementId: 'el-s' }) as Action;
const laser = (id: string): Action => ({ id, type: 'laser', elementId: 'el-l' }) as Action;
/** A voiced line: its clip id is its own id. */
const voiced = (id: string, measuredMs?: number): Action =>
  ({
    id,
    type: 'speech',
    text: 'word '.repeat(10).trim(),
    audioId: id,
    ...(measuredMs ? { audioProvenance: { measuredDurationMs: measuredMs } } : {}),
  }) as Action;
/** No audio: the reading timer dwells 240 ms a word. */
const unvoiced = (id: string, words: number): Action =>
  ({ id, type: 'speech', text: Array.from({ length: words }, () => 'word').join(' ') }) as Action;
const pause = (id: string, durationMs: number): Action =>
  ({ id, type: 'pause', purpose: 'think', resume: 'auto', durationMs }) as unknown as Action;
/** An in-slide activity ends a hold search (the canvas goes to the learner) and is seekable. */
const activity = (id: string): Action => ({ id, type: 'activity' }) as Action;
/** GTP V1.1 E-review M1: the other waits a seek cannot measure. */
const learnerPause = (id: string): Action =>
  ({ id, type: 'pause', purpose: 'think', resume: 'learner' }) as unknown as Action;
const discussion = (id: string): Action =>
  ({ id, type: 'discussion', topic: 't', prompt: 'p' }) as unknown as Action;
const video = (id: string): Action =>
  ({ id, type: 'play_video', elementId: 'el-v' }) as unknown as Action;
const op = (id: string, type: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type, ...extra }) as unknown as Action;
/** A capped laser with no following speech (cap-only), then a seekable speech `b`. */
const capOnly = (pauseMs: number): Action[] => [
  voiced('a', 1000),
  laser('l'),
  pause('p', pauseMs),
  activity('act'),
  voiced('b', 6000),
];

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

function playback(actions: Action[], clips: Record<string, number>, speed = 1, startDelayMs = 0) {
  const audio = new FakeMediaAudio(clips, startDelayMs);
  const settings = { speed };
  audio.setPlaybackRate(speed);
  const actionEngine = new ActionEngine(stageStore as unknown as StageStore);
  // GTP V1.1 E-review M1: a runtime with activity and pause UI (the lecture waits on them;
  // without the callbacks the engine skips an activity).
  const engine = new PlaybackEngine([scene(actions)], actionEngine, audio.asPlayer(), {
    getPlaybackSpeed: () => settings.speed,
    onActivityStart: () => {},
    onAuthoredPauseStart: () => {},
  });
  /** What PlaybackChromeRoot does on a speed change: the audio rate, then the engine. */
  const setSpeed = (next: number) => {
    settings.speed = next;
    audio.setPlaybackRate(next);
    engine.setPlaybackSpeed(next);
  };
  return { engine, audio, setSpeed };
}

beforeEach(() => {
  vi.useFakeTimers();
  canvas.clearAllEffects();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('media-time authority (the active clip, not the wall clock)', () => {
  it('a laser cap counts the clip’s media time: a stalled clip holds it', async () => {
    const { engine, audio } = playback([laser('l'), voiced('a')], { a: 6000 });
    engine.start();
    await vi.advanceTimersByTimeAsync(1000); // media 1,000
    audio.stall(true);
    await vi.advanceTimersByTimeAsync(2000); // wall 3,000, media still 1,000
    expect(canvas.laserElementId).toBe('el-l');
    audio.stall(false);
    await vi.advanceTimersByTimeAsync(1400); // media 2,400
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(100); // media 2,500 = LASER_MAX_MS
    expect(canvas.laserElementId).toBe('');
  });

  it('E-review: a cap does not run while its clip loads (400 ms start delay)', async () => {
    const { engine } = playback([laser('l'), voiced('a')], { a: 6000 }, 1, 400);
    engine.start();
    // The clip starts at wall 400; the cap's 2,500 media ms end at wall 2,900.
    await vi.advanceTimersByTimeAsync(2890);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.laserElementId).toBe('');
  });

  it('E-review: a clip that fails to load falls back to the missing-audio path', async () => {
    // No clip `a`: the reading timer plays it; the cap counts wall × speed from the fire.
    const { engine } = playback([laser('l'), unvoiced('a', 40)], {}, 1, 400);
    engine.start();
    await vi.advanceTimersByTimeAsync(2490);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.laserElementId).toBe('');
  });

  it('E-review: a pause while the clip loads keeps the cap frozen until resume', async () => {
    const { engine } = playback([laser('l'), voiced('a')], { a: 6000 }, 1, 400);
    engine.start();
    await vi.advanceTimersByTimeAsync(200);
    engine.pause();
    await vi.advanceTimersByTimeAsync(3000);
    expect(canvas.laserElementId).toBe('el-l');
    engine.resume();
    await vi.advanceTimersByTimeAsync(1000);
    expect(canvas.laserElementId).toBe('el-l');
    engine.stop();
  });

  it('a held spotlight still ends on the clip’s `ended`', async () => {
    const { engine } = playback([spotlight('s'), voiced('a'), voiced('b')], { a: 7000, b: 7000 });
    engine.start();
    await vi.advanceTimersByTimeAsync(6990);
    expect(canvas.spotlightElementId).toBe('el-s');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.spotlightElementId).toBe('');
  });
});

describe('speed changes keep the media time left', () => {
  it('rescales an active laser cap (1× → 2× at 1 s: 1,500 media ms left → 750 wall ms)', async () => {
    const { engine, setSpeed } = playback([laser('l'), voiced('a')], { a: 6000 });
    engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    setSpeed(2);
    await vi.advanceTimersByTimeAsync(740);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.laserElementId).toBe('');
  });

  it('a speed change while paused applies on resume', async () => {
    const { engine, setSpeed } = playback([laser('l'), voiced('a')], { a: 6000 });
    engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    engine.pause();
    setSpeed(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(canvas.laserElementId).toBe('el-l');
    engine.resume();
    await vi.advanceTimersByTimeAsync(740);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.laserElementId).toBe('');
  });

  it('rescales the reading timer of a speech without audio (and its held spotlight)', async () => {
    // 40 words → 9,600 ms at 1×. At 4,800 ms the speed doubles: 4,800 media ms → 2,400 wall.
    const { engine, setSpeed } = playback([spotlight('s'), unvoiced('a', 40)], {});
    engine.start();
    await vi.advanceTimersByTimeAsync(4800);
    setSpeed(2);
    await vi.advanceTimersByTimeAsync(2390);
    expect(canvas.spotlightElementId).toBe('el-s');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.spotlightElementId).toBe('');
  });

  it('a reading timer rescaled while paused resumes with the new wall time', async () => {
    const { engine, setSpeed } = playback([spotlight('s'), unvoiced('a', 40)], {});
    engine.start();
    await vi.advanceTimersByTimeAsync(4800);
    engine.pause();
    setSpeed(0.75); // 4,800 media ms left → 6,400 wall ms
    await vi.advanceTimersByTimeAsync(10_000);
    engine.resume();
    await vi.advanceTimersByTimeAsync(6390);
    expect(canvas.spotlightElementId).toBe('el-s');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.spotlightElementId).toBe('');
  });

  it('the Pi interruption fallback is media time (÷ speed)', async () => {
    const { engine } = playback([spotlight('s'), voiced('a')], { a: 30_000 }, 2);
    engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    engine.handleUserInterrupt('a question');
    await vi.advanceTimersByTimeAsync(EFFECT_FALLBACK_MS / 2 - 10);
    expect(canvas.spotlightElementId).toBe('el-s');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.spotlightElementId).toBe('');
  });
});

describe('seek restores capped effects with the cap they have left (WB03/WB04)', () => {
  it('the shared rule: elapsed media from the effect to the target', () => {
    const actions = capOnly(1000);
    const at = (target: number) => effectsAliveAt(actions, target, (a) => actionMediaMs(a));
    expect(at(2)).toEqual([{ index: 1, lifetime: { holdSpeechIndex: null, capMs: 2500 } }]);
    expect(at(3)).toEqual([{ index: 1, lifetime: { holdSpeechIndex: null, capMs: 1500 } }]);
    // M1: the activity between the laser and `b` is the learner's time; linear play has
    // cleared the laser by `b`, so the seek does not restore it.
    expect(at(4)).toEqual([]);
    // Without the resolver the rule is unchanged: cap-only effects are not restored.
    expect(effectsAliveAt(actions, 3)).toEqual([]);
    // Past the cap: nothing.
    expect(effectsAliveAt(capOnly(3000), 3, (a) => actionMediaMs(a))).toEqual([]);
    // A held effect whose speech already ended is gone, whatever its cap.
    const ended = [laser('l'), voiced('a', 500), voiced('b', 500)];
    expect(effectsAliveAt(ended, 2, (a) => actionMediaMs(a))).toEqual([]);
  });

  it('M1: a discussion, a video, an activity or a learner pause ends a capped effect', () => {
    const mediaOf = (actions: Action[]) => (a: Action, j: number) =>
      actionMediaMs(a, 1, { actions, index: j });
    for (const wait of [activity('w'), discussion('w'), video('w')]) {
      // A cap-only spotlight before the wait, a seek target after it.
      const actions = [voiced('a', 1000), spotlight('s'), wait, voiced('b', 6000)];
      expect(effectsAliveAt(actions, 2, mediaOf(actions))).toEqual([
        { index: 1, lifetime: { holdSpeechIndex: null, capMs: EFFECT_FALLBACK_MS } },
      ]);
      expect(effectsAliveAt(actions, 3, mediaOf(actions))).toEqual([]);
    }
    // A learner pause does not stop the hold search: a held spotlight (no cap) stays, a
    // held laser's cap cannot be known past it.
    const held = [spotlight('s'), laser('l'), learnerPause('p'), voiced('a', 6000)];
    expect(effectsAliveAt(held, 3, mediaOf(held))).toEqual([
      { index: 0, lifetime: { holdSpeechIndex: 3, capMs: null } },
    ]);
    // An automatic pause is a known interval: it counts, it does not end the cap.
    const auto = [laser('l'), pause('p', 1000), voiced('a', 6000)];
    expect(effectsAliveAt(auto, 2, mediaOf(auto))).toEqual([
      { index: 0, lifetime: { holdSpeechIndex: 2, capMs: 1500 } },
    ]);
  });

  it('M1: the lecture board waits use the cap (a partly used cap)', () => {
    const mediaOf =
      (actions: Action[], speed = 1) =>
      (a: Action, j: number) =>
        actionMediaMs(a, speed, { actions, index: j });
    const left = (actions: Action[], target: number, speed = 1) =>
      effectsAliveAt(actions, target, mediaOf(actions, speed)).map((e) => e.lifetime.capMs);
    // wb_open 500 media; a drawing landing with its speech holds nothing.
    const open = [laser('l'), op('o', 'wb_open'), op('d', 'wb_draw_text'), voiced('a', 6000)];
    expect(left(open, 3)).toEqual([2000]);
    // A drawing with no speech after it waits its 800 ms; a delete 300; a close 700.
    const ops = [
      laser('l'),
      op('d', 'wb_draw_text'),
      op('x', 'wb_delete'),
      op('c', 'wb_close'),
      voiced('a', 6000),
    ];
    expect(left(ops, 4)).toEqual([2500 - 800 - 300 - 700]);
    // At 2× those wall waits span twice the media time; the open stays 500 media ms.
    expect(left(open, 3, 2)).toEqual([2000]);
    expect(left(ops, 4, 2)).toEqual([]);
    // A clear's cascade counts the drawings on the board: 2 → 380 + 110 = 490.
    const clear = [
      op('d1', 'wb_draw_text'),
      op('d2', 'wb_draw_text'),
      op('o', 'wb_open'),
      laser('l'),
      op('k', 'wb_clear'),
      voiced('a', 6000),
    ];
    expect(left(clear, 5)).toEqual([2010]);
  });

  it('M1: a seek past an activity does not restore the cap-only laser (linear parity)', async () => {
    const seek = playback(capOnly(1000), { a: 1000, b: 6000 });
    expect(await seek.engine.jumpToAction(4, { autoplay: true })).toBe(true);
    expect(canvas.laserElementId).toBe('');
    seek.engine.stop();
    // Linear play: the laser clears during the activity, so `b` starts without it.
    const linear = playback(capOnly(1000), { a: 1000, b: 6000 });
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(1100);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(4000); // the learner works on the activity
    expect(linear.engine.completeActivity('act')).toBe(true);
    expect(canvas.laserElementId).toBe('');
    linear.engine.stop();
  });

  it('a held laser restored at its speech keeps only the cap it has left', async () => {
    const actions = [laser('l'), pause('p', 1000), voiced('a', 6000)];
    const { engine } = playback(actions, { a: 6000 });
    expect(await engine.jumpToAction(2, { autoplay: true })).toBe(true);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(1490);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.laserElementId).toBe('');
  });

  it('a restored cap rescales on a speed change made before playback resumes', async () => {
    // A held laser (seek targets are speeches; a cap-only effect never outlives the stop
    // before the next one, M1) with 1,500 media ms of its cap left at `b`.
    const actions = [voiced('a', 1000), laser('l'), pause('p', 1000), voiced('b', 6000)];
    const { engine, setSpeed } = playback(actions, { a: 1000, b: 6000 });
    expect(await engine.jumpToAction(3, { autoplay: false })).toBe(true);
    setSpeed(2);
    await vi.advanceTimersByTimeAsync(5000); // not playing: the cap does not count
    expect(canvas.laserElementId).toBe('el-l');
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(740);
    expect(canvas.laserElementId).toBe('el-l');
    await vi.advanceTimersByTimeAsync(20);
    expect(canvas.laserElementId).toBe('');
  });

  it('a seek fences the earlier clip: its timers never clear the restored effect', async () => {
    const actions = [laser('l0'), voiced('a'), spotlight('s'), voiced('b')];
    const { engine, setSpeed } = playback(actions, { a: 4000, b: 8000 });
    engine.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(await engine.jumpToAction(3, { autoplay: true })).toBe(true);
    setSpeed(1.5);
    // Clip b plays 8,000 media ms at 1.5× (≈5,333 wall ms); the old laser cap is long gone.
    await vi.advanceTimersByTimeAsync(LASER_MAX_MS + 2000);
    expect(canvas.spotlightElementId).toBe('el-s');
  });
});
