/**
 * GTP Fix Plan V1.1 E2 gaps (lead ruling, 6 Dec):
 * - a step's landing drawings run on the media clock of the clip they land in: a stalled
 *   clip holds them, and they land when the clip reaches their media offset;
 * - a formation already forming is rescaled on a speed change (the element's part time,
 *   and the frame schedule keeps the progress it had);
 * - a board a slide cue closed is reopened by a lecture operation without the 500 ms
 *   wall-clock wait (the open animation runs while the board is written, as a reopening
 *   drawing already does); an authored `wb_open` waits its 500 ms in media time (÷ speed).
 * Synthetic clips, no TTS.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { formationScheduleFrom } from '@/lib/action/lecture-board-formation';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import { FakeMediaAudio } from './fake-media-audio';

const WORDS = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
const speech = (id: string, audioId: string, words = 4): Action =>
  ({ id, type: 'speech', text: `${id} ${WORDS(words)}`, audioId }) as Action;
const act = (id: string, type: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type, ...extra }) as unknown as Action;
const text = (id: string, y: number): Action =>
  act(id, 'wb_draw_text', { elementId: id, content: id, x: 60, y });
const formula = (id: string): Action =>
  act(id, 'wb_draw_latex', {
    elementId: id,
    latex: 'y = 3(0) + 8 = 8',
    x: 60,
    y: 40,
    formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
  });

function run(
  actions: Action[],
  clips: Record<string, number>,
  speed = { value: 1 },
  startDelayMs = 0,
) {
  const audio = new FakeMediaAudio(clips, startDelayMs);
  audio.setPlaybackRate(speed.value);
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
  const t0 = Date.now();
  const started = new Map<string, number>();
  const landed = new Map<string, number>();
  const engine = new PlaybackEngine(
    [scene],
    new ActionEngine(stage as unknown as StageStore, audio.asPlayer()),
    audio.asPlayer(),
    {
      getPlaybackSpeed: () => speed.value,
      onSpeechStart: (line) => started.set(line.split(' ')[0]!, Date.now() - t0),
    },
  );
  const unsubscribe = useCanvasStore.subscribe((state) => {
    for (const element of state.lectureBoard?.whiteboard.elements ?? [])
      if (!landed.has(element.id)) landed.set(element.id, Date.now() - t0);
  });
  const element = (id: string) =>
    useCanvasStore.getState().lectureBoard?.whiteboard.elements.find((el) => el.id === id) as
      | (Record<string, unknown> & { formation?: { partMs: number } })
      | undefined;
  return { audio, engine, started, landed, element, dispose: unsubscribe };
}

describe('GTP V1.1 E2 gaps: the lecture board on the media clock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  });
  afterEach(() => {
    endLectureBoard();
    vi.useRealTimers();
  });

  it('a stalled clip holds the landing drawings; they land at their media offset', async () => {
    const r = run(
      [
        speech('s0', 'c0'),
        act('o', 'wb_open'),
        text('d1', 40),
        text('d2', 140),
        text('d3', 240),
        speech('s1', 'c1', 20),
      ],
      { c0: 1000, c1: 6000 },
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1800); // c1 started at 1,500: media 300
    expect(r.started.get('s1')).toBe(1500);
    r.audio.stall(true);
    await vi.advanceTimersByTimeAsync(3000); // wall 4,800, media still 300
    expect(r.landed.has('d2')).toBe(false);
    expect(r.landed.has('d3')).toBe(false);
    r.audio.stall(false);
    await vi.advanceTimersByTimeAsync(2000);
    // d2 at media 900 (wall 4,800 + 600), d3 at media 1,800 (wall 4,800 + 1,500).
    expect(r.landed.get('d2')).toBe(5400);
    expect(r.landed.get('d3')).toBe(6300);
    r.dispose();
    r.engine.stop();
  });

  it('without a stall the drawings land on their authored offsets (unchanged at 1×)', async () => {
    const r = run(
      [
        speech('s0', 'c0'),
        act('o', 'wb_open'),
        text('d1', 40),
        text('d2', 140),
        speech('s1', 'c1', 20),
      ],
      { c0: 1000, c1: 6000 },
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect([r.landed.get('d1'), r.landed.get('d2')]).toEqual([1500, 2400]);
    r.dispose();
    r.engine.stop();
  });

  it('a clip that starts late: the step is timed from the clip start, not the step start', async () => {
    const r = run(
      [
        speech('s0', 'c0'),
        act('o', 'wb_open'),
        text('d1', 40),
        text('d2', 140),
        text('d3', 240),
        speech('s1', 'c1', 20),
      ],
      { c0: 1000, c1: 6000 },
      { value: 1 },
      400,
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(6000);
    // c0 plays 400–1,400; the board opens by 1,900 (d1 lands); c1 starts at 2,300.
    expect(r.landed.get('d1')).toBe(1900);
    expect([r.landed.get('d2'), r.landed.get('d3')]).toEqual([3200, 4100]);
    r.dispose();
    r.engine.stop();
  });

  it('a formation already forming is rescaled on a speed change', async () => {
    const speed = { value: 1 };
    const r = run(
      [speech('s0', 'c0'), act('o', 'wb_open'), formula('f1'), speech('s1', 'c1', 20)],
      { c0: 1000, c1: 6000 },
      speed,
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1600); // f1 landed at 1,500 and is forming
    expect(r.element('f1')?.formation?.partMs).toBe(700);
    speed.value = 2;
    r.audio.setPlaybackRate(2);
    r.engine.setPlaybackSpeed(2);
    expect(r.element('f1')?.formation?.partMs).toBe(350);
    r.dispose();
    r.engine.stop();
  });

  it('the frame schedule keeps the progress it had when the part time changes', () => {
    const first = formationScheduleFrom(null, 1000, 700, 2);
    expect(first.timers).toEqual([
      [1, 700],
      [2, 1400],
    ]);
    // 350 ms later (half a part) the speed doubles: frame 1 is 175 ms away, frame 2 525.
    const next = formationScheduleFrom(first.clock, 1350, 350, 2);
    expect(next.timers).toEqual([
      [1, 175],
      [2, 525],
    ]);
    // Past the last frame nothing is left to schedule.
    expect(formationScheduleFrom(next.clock, 9000, 350, 2).timers).toEqual([]);
  });

  it('a slide cue closed the board: a lecture operation reopens it without the 500 ms wait', async () => {
    const r = run(
      [
        speech('s0', 'c0'),
        act('o', 'wb_open'),
        text('d1', 40),
        speech('s1', 'c1'),
        act('sp', 'spotlight', { elementId: 'el-1' }),
        act('del', 'wb_delete', { elementId: 'd1' }),
        speech('s2', 'c2'),
      ],
      { c0: 1000, c1: 1000, c2: 1000 },
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(5000);
    // s1 ends at 2,500; the erase reopens the board at once and takes its 300 ms.
    expect(r.started.get('s2')).toBe(2800);
    r.dispose();
    r.engine.stop();
  });

  it('an authored wb_open waits its 500 ms in media time (333 ms at 1.5×)', async () => {
    const r = run(
      [speech('s0', 'c0'), act('o', 'wb_open'), text('d1', 40), speech('s1', 'c1')],
      { c0: 1500, c1: 1000 },
      { value: 1.5 },
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.started.get('s1')).toBe(1333);
    r.dispose();
    r.engine.stop();
  });
});
