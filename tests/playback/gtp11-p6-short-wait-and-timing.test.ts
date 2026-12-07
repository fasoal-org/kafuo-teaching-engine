/**
 * GTP Fix Plan V1.1 P6 (V11-03): consistent effect state after short interactive waits
 * (~200 ms activity or learner pause), seek, replay, and interruption.
 *
 * Reproduces audit residual V1.1-V01:
 * - A capped laser (2500 ms cap) or cap-only spotlight fired before a ~200 ms activity or
 *   learner pause previously survived into the following speech during linear play, while
 *   `effectsAliveAt` seek cleared it (`isUnboundedWait`).
 * - A speech-held spotlight before a ~200 ms learner pause (with a following speech and no
 *   cap) MUST remain alive in both linear play and seek until that speech ends.
 * - An automatic pause (`resume: 'auto'`) is bounded media time, NOT an unbounded wait.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { actionMediaMs } from '@/lib/choreography';
import { effectsAliveAt } from '@/lib/choreography/effect-lifetime';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import { resetLectureMarks } from '@/lib/store/lecture-marks';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import { FakeMediaAudio } from './fake-media-audio';

vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({ whiteboard: { get: () => ({ success: false }) } }),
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
vi.mock('@/lib/store/settings', () => ({
  useSettingsStore: { getState: () => ({ ttsEnabled: false }) },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

const speech = (id: string, clipMs: number): Action =>
  ({
    id,
    type: 'speech',
    text: `line ${id} spoken words`,
    audioId: id,
    audioProvenance: { measuredDurationMs: clipMs },
  }) as unknown as Action;

function buildEngine(actions: Action[], waitMs: number, speed = 1) {
  const clips: Record<string, number> = {};
  for (const a of actions) {
    if (a.type === 'speech') {
      const ms = (a as { audioProvenance?: { measuredDurationMs?: number } }).audioProvenance
        ?.measuredDurationMs;
      if (ms) clips[a.id] = ms;
    }
  }
  const audio = new FakeMediaAudio(clips, 0);
  audio.setPlaybackRate(speed);
  const scene = {
    id: 'scene-p6-wait',
    stageId: 'stage-p6-wait',
    type: 'slide',
    title: 'Short wait parity',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
  const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
  const actionEngine = new ActionEngine(stage as unknown as StageStore);
  const spoken: string[] = [];
  const engine = new PlaybackEngine([scene], actionEngine, audio.asPlayer(), {
    getPlaybackSpeed: () => speed,
    onSpeechStart: (text) => spoken.push(text),
    onActivityStart: (activity) => {
      setTimeout(() => engine.completeActivity(activity.id), waitMs);
    },
    onAuthoredPauseStart: (pause) => {
      if (pause.resume === 'learner') {
        setTimeout(() => engine.continueAfterPause(), waitMs);
      }
    },
  });
  return { engine, actionEngine, audio, spoken };
}

function seekLiveKinds(actions: readonly Action[], cursor: number, speed = 1): string[] {
  const mediaOf = (a: Action, i: number) => actionMediaMs(a, speed, { actions, index: i });
  return effectsAliveAt(actions, cursor, mediaOf).map((e) => actions[e.index]!.type);
}

describe('GTP V1.1 P6 (V11-03): ~200 ms interactive waits match seek, replay, and interruption', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    resetLectureMarks();
    useCanvasStore.getState().clearAllEffects();
  });

  afterEach(() => {
    endLectureBoard();
    resetLectureMarks();
    useCanvasStore.getState().clearAllEffects();
    vi.useRealTimers();
  });

  it('clears a capped laser before a ~200 ms activity so linear play matches seek', async () => {
    const actions: Action[] = [
      { id: 'ls-1', type: 'laser', elementId: 'el-1' } as Action,
      { id: 'act-1', type: 'activity' } as unknown as Action,
      speech('s-after', 3000),
    ];

    expect(seekLiveKinds(actions, 2)).toEqual([]);

    const { engine } = buildEngine(actions, 200);
    engine.start();
    // Advance past the 200 ms activity wait and 50 ms into s-after.
    await vi.advanceTimersByTimeAsync(250);

    expect(useCanvasStore.getState().laserElementId).toBeFalsy();
    engine.stop();
  });

  it('clears a cap-only spotlight before a ~200 ms activity so linear play matches seek', async () => {
    const actions: Action[] = [
      { id: 'sp-1', type: 'spotlight', elementId: 'el-1' } as Action,
      { id: 'act-1', type: 'activity' } as unknown as Action,
      speech('s-after', 3000),
    ];

    expect(seekLiveKinds(actions, 2)).toEqual([]);

    const { engine } = buildEngine(actions, 200);
    engine.start();
    await vi.advanceTimersByTimeAsync(250);

    expect(useCanvasStore.getState().spotlightElementId).toBeFalsy();
    engine.stop();
  });

  it('clears a capped laser before a ~200 ms learner pause so linear play matches seek', async () => {
    const actions: Action[] = [
      { id: 'ls-1', type: 'laser', elementId: 'el-1' } as Action,
      { id: 'p-1', type: 'pause', purpose: 'think', resume: 'learner' } as unknown as Action,
      speech('s-after', 3000),
    ];

    expect(seekLiveKinds(actions, 2)).toEqual([]);

    const { engine } = buildEngine(actions, 200);
    engine.start();
    await vi.advanceTimersByTimeAsync(250);

    expect(useCanvasStore.getState().laserElementId).toBeFalsy();
    engine.stop();
  });

  it('keeps a speech-held spotlight across a ~200 ms learner pause (matching seek) and clears it when the speech ends', async () => {
    const actions: Action[] = [
      { id: 'sp-1', type: 'spotlight', elementId: 'el-1' } as Action,
      { id: 'p-1', type: 'pause', purpose: 'think', resume: 'learner' } as unknown as Action,
      speech('s-after', 1200),
    ];

    // Seek keeps speech-held spotlight alive at s-after (capMs is null).
    expect(seekLiveKinds(actions, 2)).toEqual(['spotlight']);

    const { engine } = buildEngine(actions, 200);
    engine.start();
    await vi.advanceTimersByTimeAsync(250);
    expect(useCanvasStore.getState().spotlightElementId).toBe('el-1');

    // After the 1200 ms speech finishes, the spotlight clears cleanly.
    await vi.advanceTimersByTimeAsync(1250);
    expect(useCanvasStore.getState().spotlightElementId).toBeFalsy();
    engine.stop();
  });

  it('matches seek across replay and mid-speech interruption after a ~200 ms learner pause', async () => {
    const actions: Action[] = [
      { id: 'ls-1', type: 'laser', elementId: 'el-1' } as Action,
      { id: 'p-1', type: 'pause', purpose: 'think', resume: 'learner' } as unknown as Action,
      speech('s-after', 1500),
    ];

    const { engine } = buildEngine(actions, 200);
    engine.start();
    await vi.advanceTimersByTimeAsync(250);
    expect(useCanvasStore.getState().laserElementId).toBeFalsy();

    // Seek back to s-after (replay/jump) — still no stale laser.
    await engine.jumpToAction(2, { autoplay: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(useCanvasStore.getState().laserElementId).toBeFalsy();

    // Interrupt playback — clean effect state.
    engine.handleUserInterrupt('wait');
    expect(useCanvasStore.getState().laserElementId).toBeFalsy();
    engine.stop();
  });
});

describe('GTP V1.1 P6 blocker 1: the exit fade runs at the speed the effect lives at', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    resetLectureMarks();
    useCanvasStore.getState().clearAllEffects();
    useCanvasStore.getState().setEffectPlaybackRate(1);
  });

  afterEach(() => {
    endLectureBoard();
    resetLectureMarks();
    useCanvasStore.getState().clearAllEffects();
    useCanvasStore.getState().setEffectPlaybackRate(1);
    vi.useRealTimers();
  });

  // A playback that STARTS at 1.5× never calls `setPlaybackSpeed`, so the overlay's exit
  // rate stayed 1 and the fade ended late in media time (13 of 28 in real Chromium).
  it.each([
    ['spotlight', 1.5],
    ['laser', 1.5],
    ['spotlight', 1],
    ['laser', 0.75],
  ] as const)('a %s fired in a playback started at %s× carries that rate', async (type, speed) => {
    const actions: Action[] = [
      { id: 'fx-1', type, elementId: 'el-1' } as Action,
      speech('s-1', 1200),
    ];
    const { engine } = buildEngine(actions, 200, speed);
    engine.start();
    await vi.advanceTimersByTimeAsync(50);

    const state = useCanvasStore.getState();
    expect(type === 'spotlight' ? state.spotlightElementId : state.laserElementId).toBe('el-1');
    expect(state.effectPlaybackRate).toBe(speed);
    engine.stop();
  });

  it('a speed change while the effect is live moves its exit rate too', async () => {
    const actions: Action[] = [
      { id: 'fx-1', type: 'spotlight', elementId: 'el-1' } as Action,
      speech('s-1', 3000),
    ];
    const { engine } = buildEngine(actions, 200, 1);
    engine.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(useCanvasStore.getState().effectPlaybackRate).toBe(1);

    engine.setPlaybackSpeed(1.5);
    expect(useCanvasStore.getState().effectPlaybackRate).toBe(1.5);
    engine.stop();
  });
});
