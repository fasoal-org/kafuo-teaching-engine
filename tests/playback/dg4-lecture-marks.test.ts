/**
 * GTP DG4-WP3 T2/T3 and WP4 T1/T3 at runtime: `annotate` / `reveal` play without blocking,
 * a jump, a replay from the start and a reload all rebuild exactly the marks of the action
 * prefix (nothing after the playhead shows), marks never leak into another scene, and a
 * subpart target rides on its spotlight / laser (cleared with the effect). Scenes without
 * the additions never touch the marks store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { StageStore } from '@/lib/api/stage-api';
import type { AudioPlayer } from '@/lib/utils/audio-player';

const canvas = vi.hoisted(() => {
  const state = {
    spotlightElementId: '',
    spotlightOptions: null as Record<string, unknown> | null,
    laserElementId: '',
    laserOptions: null as Record<string, unknown> | null,
    setSpotlight: (id: string, options: Record<string, unknown>) => {
      state.spotlightElementId = id;
      state.spotlightOptions = options;
    },
    setLaser: (id: string, options: Record<string, unknown>) => {
      state.laserElementId = id;
      state.laserOptions = options;
    },
    clearSpotlight: () => {
      state.spotlightElementId = '';
      state.spotlightOptions = null;
    },
    clearLaser: () => {
      state.laserElementId = '';
      state.laserOptions = null;
    },
    clearAllEffects: () => {
      state.clearSpotlight();
      state.clearLaser();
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
import { hiddenElementIdsFor } from '@/lib/choreography/lecture-marks';
import {
  lectureMarksFor,
  resetLectureMarks,
  useLectureMarksStore,
} from '@/lib/store/lecture-marks';

const stageState = { currentSceneId: 'scene-1' as string | null };
const stageStore = {
  getState: () => stageState,
  setState: vi.fn(),
  subscribe: vi.fn(),
} as unknown as StageStore;

const speech = (id: string): Action => ({ id, type: 'speech', text: 'كلمة' }) as Action;

const MARKED: Action[] = [
  speech('s0'),
  { id: 'rv1', type: 'reveal', elementIds: ['el-step-1'] } as Action,
  { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'circle' } as Action,
  speech('s1'),
  { id: 'rv2', type: 'reveal', elementIds: ['el-step-2'] } as Action,
  speech('s2'),
];

function scene(id: string, actions: Action[]): Scene {
  return {
    id,
    stageId: 'stage-1',
    type: 'slide',
    title: id,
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

function playback(scenes: Scene[]) {
  const actionEngine = new ActionEngine(stageStore);
  return new PlaybackEngine(scenes, actionEngine, audioPlayer(), { getPlaybackSpeed: () => 1 });
}

const marksOf = (sceneId: string) => lectureMarksFor(useLectureMarksStore.getState(), sceneId);

beforeEach(() => {
  vi.useFakeTimers();
  canvas.clearAllEffects();
  resetLectureMarks();
  stageState.currentSceneId = 'scene-1';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('live playback (WP3 T3, WP4 T1)', () => {
  it('applies reveal and annotate in order, without blocking the next action', async () => {
    const engine = playback([scene('scene-1', MARKED)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(marksOf('scene-1').revealedElementIds).toEqual([]);
    // s0 dwells 2 s (no audio), then rv1 + an1 play at once and s1 starts.
    await vi.advanceTimersByTimeAsync(2000);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-step-1']);
    expect(marksOf('scene-1').annotations.map((a) => a.id)).toEqual(['an1']);
    expect(hiddenElementIdsFor(MARKED, marksOf('scene-1').revealedElementIds)).toEqual([
      'el-step-2',
    ]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-step-1', 'el-step-2']);
  });

  it('a marks state never applies to another scene', async () => {
    const engine = playback([scene('scene-1', MARKED)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(marksOf('scene-other')).toEqual({ revealedElementIds: [], annotations: [] });
  });
});

describe('jump, replay and reload rebuild the prefix only (WP4 T3)', () => {
  it('a jump back hides what was revealed after the target, a jump forward shows the prefix', async () => {
    const engine = playback([scene('scene-1', MARKED)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(4100);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-step-1', 'el-step-2']);
    expect(await engine.jumpToAction(0, { autoplay: false })).toBe(true);
    expect(marksOf('scene-1')).toEqual({ revealedElementIds: [], annotations: [] });
    expect(await engine.jumpToAction(3, { autoplay: false })).toBe(true);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-step-1']);
    expect(marksOf('scene-1').annotations.map((a) => a.id)).toEqual(['an1']);
  });

  it('a replay from the start begins with no marks', async () => {
    const engine = playback([scene('scene-1', MARKED)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(6100);
    expect(engine.getMode()).toBe('idle');
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-step-1', 'el-step-2']);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(marksOf('scene-1')).toEqual({ revealedElementIds: [], annotations: [] });
  });

  it('a reload mid-scene restores exactly the marks before the saved action', () => {
    const engine = playback([scene('scene-1', MARKED)]);
    engine.restoreFromSnapshot({
      sceneIndex: 0,
      actionIndex: 3,
      consumedDiscussions: [],
      sceneId: 'scene-1',
    });
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-step-1']);
    expect(marksOf('scene-1').annotations.map((a) => a.id)).toEqual(['an1']);
  });
});

// GTP fix-plan V1.1 E1 (WB05, WB11): `until` removes a mark (re-hides a reveal) when the
// named action starts; the live store equals the prefix rule at every cursor.
describe('E1: until removes a mark live, and a jump or reload restores the same', () => {
  const UNTIL: Action[] = [
    speech('s0'),
    { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'circle', until: 's2' } as Action,
    { id: 'rv1', type: 'reveal', elementIds: ['el-a', 'el-b'], until: 's2' } as Action,
    { id: 'rv2', type: 'reveal', elementIds: ['el-b'] } as Action,
    speech('s1'),
    speech('s2'),
  ];

  it('live: the mark and the reveal end when s2 starts; el-b stays shown by the other reveal', async () => {
    const engine = playback([scene('scene-1', UNTIL)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(marksOf('scene-1').annotations.map((a) => a.id)).toEqual(['an1']);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-a', 'el-b']);
    // s1 dwells 2 s, then s2 starts: an1 and rv1 end.
    await vi.advanceTimersByTimeAsync(2000);
    expect(marksOf('scene-1').annotations).toEqual([]);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-b']);
    expect(hiddenElementIdsFor(UNTIL, marksOf('scene-1').revealedElementIds)).toEqual(['el-a']);
  });

  it('jump and reload restore the prefix rule (shown before the until cursor, gone at it)', async () => {
    const engine = playback([scene('scene-1', UNTIL)]);
    expect(await engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect(marksOf('scene-1').annotations.map((a) => a.id)).toEqual(['an1']);
    engine.restoreFromSnapshot({
      sceneIndex: 0,
      actionIndex: 5,
      consumedDiscussions: [],
      sceneId: 'scene-1',
    });
    expect(marksOf('scene-1').annotations).toEqual([]);
    expect(marksOf('scene-1').revealedElementIds).toEqual(['el-b']);
  });

  it('a jump to the until action never shows the ended mark (no flash)', async () => {
    const writes: string[][] = [];
    const engine = playback([scene('scene-1', UNTIL)]);
    const unsubscribe = useLectureMarksStore.subscribe((state) =>
      writes.push(state.annotations.map((a) => a.id)),
    );
    expect(await engine.jumpToAction(5, { autoplay: true })).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    unsubscribe();
    expect(writes.flat()).not.toContain('an1');
  });
});

describe("today's scenes never touch the marks store", () => {
  it('plays, jumps and reloads a scene without reveal / annotate with no marks write', async () => {
    const writes = vi.fn();
    const unsubscribe = useLectureMarksStore.subscribe(writes);
    const plain = [
      { id: 'sp', type: 'spotlight', elementId: 'el-1' } as Action,
      speech('s0'),
      speech('s1'),
    ];
    const engine = playback([scene('scene-1', plain)]);
    engine.start();
    await vi.advanceTimersByTimeAsync(4100);
    await engine.jumpToAction(1, { autoplay: false });
    engine.restoreFromSnapshot({
      sceneIndex: 0,
      actionIndex: 2,
      consumedDiscussions: [],
      sceneId: 'scene-1',
    });
    unsubscribe();
    expect(writes).not.toHaveBeenCalled();
  });
});

describe('subpart targets ride on the effect (WP3 T2)', () => {
  it('passes the target to the canvas effect and leaves the call unchanged without one', () => {
    const engine = new ActionEngine(stageStore);
    engine.execute({ id: 'a', type: 'spotlight', elementId: 'el-1' } as Action);
    expect(canvas.spotlightOptions).toEqual({ dimness: 0.5 });
    engine.execute({
      id: 'b',
      type: 'spotlight',
      elementId: 'el-1',
      target: { kind: 'text', text: '2x' },
    } as Action);
    expect(canvas.spotlightOptions).toEqual({ dimness: 0.5, target: { kind: 'text', text: '2x' } });
    engine.execute({
      id: 'c',
      type: 'laser',
      elementId: 'el-2',
      target: { kind: 'region', x: 0, y: 0, width: 0.5, height: 0.5 },
    } as Action);
    expect(canvas.laserOptions).toEqual({
      color: '#ff0000',
      target: { kind: 'region', x: 0, y: 0, width: 0.5, height: 0.5 },
    });
    engine.clearEffects();
    expect(canvas.spotlightOptions).toBeNull();
    expect(canvas.laserOptions).toBeNull();
    engine.dispose();
  });

  it('an effect timing out never wipes the scene marks', () => {
    const engine = new ActionEngine(stageStore);
    engine.execute({ id: 'an', type: 'annotate', elementId: 'el-eq', mark: 'box' } as Action);
    engine.execute({ id: 'sp', type: 'spotlight', elementId: 'el-1' } as Action);
    vi.advanceTimersByTime(10_000);
    expect(canvas.spotlightElementId).toBe('');
    expect(marksOf('scene-1').annotations.map((a) => a.id)).toEqual(['an']);
    engine.dispose();
  });
});
