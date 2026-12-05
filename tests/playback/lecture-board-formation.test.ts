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

const speech = (id: string): Action => ({ id, type: 'speech', text: `line ${id}` }) as Action;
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
  speech('s1'),
  verb('c', 'wb_clear'),
  verb('x', 'wb_close'),
];

const lectureBoard = () => useCanvasStore.getState().lectureBoard;
const elements = () => lectureBoard()?.whiteboard.elements ?? [];
const drawnIds = () => elements().map((el) => el.id);

function harness(actions: Action[]) {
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
  const engine = new PlaybackEngine([scene], actionEngine, audio, {});
  const endSpeech = async (ms: number) => {
    ended?.();
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { engine, endSpeech };
}

/** Start, end the intro speech and let the lecture open (500 ms): d1 lands, s1 plays. */
async function toFirstDrawing(actions: Action[]) {
  const run = harness(actions);
  run.engine.start();
  await vi.advanceTimersByTimeAsync(0);
  await run.endSpeech(500);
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

  it('a pause bumps settle, so a line still forming shows its final value', async () => {
    const { engine } = await toFirstDrawing(phase(true));
    const before = lectureBoard()?.settle ?? 0;
    engine.pause();
    expect(lectureBoard()?.settle).toBe(before + 1);
  });
});
