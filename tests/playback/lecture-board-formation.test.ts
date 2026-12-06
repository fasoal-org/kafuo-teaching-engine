import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { lectureDrawOffsets } from '@/lib/action/lecture-board-formation';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

/**
 * GTP DG4-L5 (WP2 §2.2–§2.3, W2-4): a step whose drawings carry a formation lands them on
 * cumulative offsets `Σ_{j<i}(900 + (parts_j − 1) · partMs)`; without formation the
 * offsets stay `(i + 1) · 900` (today's timing). Only linear play animates: a flush (the
 * speech ended first) writes final elements. A pause bumps `settle`.
 */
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

const speech = (id: string, text = `line ${id}`): Action =>
  ({ id, type: 'speech', text }) as Action;
/**
 * GTP V1.1 E2 (WB01): a formed step is fitted to the clip it lands in (here the text
 * estimate, 240 ms a word). The step below forms for 4,600 ms, so its speech is long
 * enough (20 words, 4,800 ms) for the authored timing to stand, as the generation fit rule
 * (`fitFormationToSpeech`) guarantees for a generated step.
 * EXPECTATION CHANGED (WB01 fit): `s1` was `line s1` (2 words) before E2; with the clip fit a
 * 2-word step would shrink the formation, so the fixture's step speech was lengthened to
 * keep the authored 700 ms parts these timing tests assert.
 */
const STEP_SPEECH = Array.from({ length: 20 }, () => 'word').join(' ');
const verb = (id: string, type: string): Action => ({ id, type }) as Action;
const formula = (id: string, parts?: string[]): Action =>
  ({
    id,
    type: 'wb_draw_latex',
    elementId: id,
    latex: 'y = 3(0) + 8 = 8',
    x: 60,
    y: 40,
    ...(parts ? { formation: { parts, partMs: 700 } } : {}),
  }) as Action;
const line = (id: string): Action =>
  ({ id, type: 'wb_draw_text', elementId: id, content: id, x: 60, y: 200 }) as Action;

const THREE = ['y =', '3(0) + 8', '= 8'];
const phase = (formed: boolean): Action[] => [
  speech('s0'),
  verb('o', 'wb_open'),
  formula('d1', formed ? THREE : undefined),
  line('d2'),
  formula('d3', formed ? THREE : undefined),
  speech('s1', STEP_SPEECH),
  verb('c', 'wb_clear'),
  verb('x', 'wb_close'),
];

const lectureBoard = () => useCanvasStore.getState().lectureBoard;
const elements = () => lectureBoard()?.whiteboard.elements ?? [];
const drawnIds = () => elements().map((el) => el.id);

function harness(actions: Action[], speed = 1) {
  let ended: (() => void) | null = null;
  const audio = {
    play: vi.fn(async () => true),
    onEnded: vi.fn((cb: () => void) => (ended = cb)),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    isPlaying: vi.fn(() => false),
    hasActiveAudio: vi.fn(() => false),
  } as unknown as AudioPlayer;
  const scene = {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
  const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
  const actionEngine = new ActionEngine(stage as unknown as StageStore, audio);
  const engine = new PlaybackEngine([scene], actionEngine, audio, {
    getPlaybackSpeed: () => speed,
  });
  const endSpeech = async (ms: number) => {
    ended?.();
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { engine, endSpeech };
}

/**
 * Start, end the intro speech and let the lecture open (500 ms of media time, so 500 /
 * speed of wall time since GTP V1.1 E2): d1 lands, s1 plays.
 */
async function toFirstDrawing(actions: Action[], speed = 1) {
  const run = harness(actions, speed);
  run.engine.start();
  await vi.advanceTimersByTimeAsync(0);
  await run.endSpeech(Math.round(500 / speed));
  return run;
}

describe('lecture board formation timing (DG4-L5)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  });
  afterEach(() => vi.useRealTimers());

  it('the offset helper: cumulative with formation, i · 900 without', () => {
    expect(lectureDrawOffsets(phase(false).slice(2, 5))).toEqual([0, 900, 1800]);
    expect(lectureDrawOffsets(phase(true).slice(2, 5))).toEqual([0, 2300, 3200]);
  });

  it('without formation the drawings land at (i + 1) · 900, as before', async () => {
    await toFirstDrawing(phase(false));
    expect(drawnIds()).toEqual(['d1']);
    await vi.advanceTimersByTimeAsync(899);
    expect(drawnIds()).toEqual(['d1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await vi.advanceTimersByTimeAsync(900);
    expect(drawnIds()).toEqual(['d1', 'd2', 'd3']);
    expect(elements().some((el) => 'formation' in el)).toBe(false);
  });

  it('with formation each drawing waits for the previous one to finish forming', async () => {
    await toFirstDrawing(phase(true));
    expect(drawnIds()).toEqual(['d1']);
    const first = elements()[0] as unknown as { formation?: { frames: string[]; partMs: number } };
    expect(first.formation?.frames).toHaveLength(3);
    expect(first.formation?.partMs).toBe(700);
    await vi.advanceTimersByTimeAsync(2299); // 900 + 2 · 700
    expect(drawnIds()).toEqual(['d1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await vi.advanceTimersByTimeAsync(900);
    expect(drawnIds()).toEqual(['d1', 'd2', 'd3']);
    expect(elements()[2]).toHaveProperty('formation');
  });

  it('a speech that ends first flushes the rest final, without formation', async () => {
    const { endSpeech } = await toFirstDrawing(phase(true));
    await endSpeech(0);
    expect(drawnIds()).toEqual(['d1', 'd2', 'd3']);
    expect(elements()[2]).not.toHaveProperty('formation');
  });

  it('GTP V1.1 E2 (WB01): a formed step is fitted to the measured clip it lands in', async () => {
    // The clip measures 2,300 ms; the step forms for 4,600 ms: everything runs at half time.
    const actions = phase(true).map((action) =>
      action.id === 's1'
        ? ({ ...action, audioProvenance: { measuredDurationMs: 2300 } } as Action)
        : action,
    );
    await toFirstDrawing(actions);
    const first = elements()[0] as unknown as { formation?: { partMs: number } };
    expect(first.formation?.partMs).toBe(350);
    await vi.advanceTimersByTimeAsync(1149); // (900 + 2 · 700) / 2
    expect(drawnIds()).toEqual(['d1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await vi.advanceTimersByTimeAsync(450);
    expect(drawnIds()).toEqual(['d1', 'd2', 'd3']);
    expect((elements()[2] as unknown as { formation?: { partMs: number } }).formation?.partMs).toBe(
      350,
    );
  });

  it('GTP V1.1 E2: a step that fits its measured clip keeps the authored timing', async () => {
    const actions = phase(true).map((action) =>
      action.id === 's1'
        ? ({ ...action, audioProvenance: { measuredDurationMs: 9000 } } as Action)
        : action,
    );
    await toFirstDrawing(actions);
    expect((elements()[0] as unknown as { formation?: { partMs: number } }).formation?.partMs).toBe(
      700,
    );
    await vi.advanceTimersByTimeAsync(2300);
    expect(drawnIds()).toEqual(['d1', 'd2']);
  });

  it('GTP V1.1 E2: at 1.5× the offsets and part times are media time (÷ speed)', async () => {
    await toFirstDrawing(phase(true), 1.5);
    const first = elements()[0] as unknown as { formation?: { partMs: number } };
    expect(first.formation?.partMs).toBeCloseTo(700 / 1.5);
    await vi.advanceTimersByTimeAsync(1532); // 2,300 / 1.5 ≈ 1,533
    expect(drawnIds()).toEqual(['d1']);
    await vi.advanceTimersByTimeAsync(2);
    expect(drawnIds()).toEqual(['d1', 'd2']);
  });

  it('GTP V1.1 E2: a speed change reschedules the drawings still waiting to land', async () => {
    const { engine } = await toFirstDrawing(phase(false));
    await vi.advanceTimersByTimeAsync(450); // half of d2's 900 ms media offset
    engine.setPlaybackSpeed(1.5); // 450 media ms left → 300 wall ms
    await vi.advanceTimersByTimeAsync(299);
    expect(drawnIds()).toEqual(['d1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await vi.advanceTimersByTimeAsync(600); // d3: 1,800 media ms → 900 + 900/1.5
    expect(drawnIds()).toEqual(['d1', 'd2', 'd3']);
  });

  it('a pause bumps settle, so a line still forming shows its final value', async () => {
    const { engine } = await toFirstDrawing(phase(true));
    const before = lectureBoard()?.settle ?? 0;
    engine.pause();
    expect(lectureBoard()?.settle).toBe(before + 1);
  });
});
