import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import {
  getSafeSpeechAtOrBeforeActionIndex,
  isInsideLectureBoardPhase,
} from '@/lib/playback/action-navigation';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

/**
 * Lecture whiteboard plan rev 4 W2. §5.10 (R3-09): a question asked inside a board phase,
 * also during its clear, resumes at a safe line with the board rebuilt; a failed question
 * stays idle and retryable. §5.4 (R3-08): a slide cue inside a phase closes the board in
 * linear play and in prefix replay alike.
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
const draw = (id: string): Action =>
  ({ id, type: 'wb_draw_text', elementId: id, content: id, x: 60, y: 40 }) as Action;
const verb = (id: string, type: string): Action => ({ id, type }) as Action;

// intro, open, [d1 s1], [d2 s2], clear, close, outro
const PHASE: Action[] = [
  speech('s0'),
  verb('o', 'wb_open'),
  draw('d1'),
  speech('s1'),
  draw('d2'),
  speech('s2'),
  verb('c', 'wb_clear'),
  verb('x', 'wb_close'),
  speech('s3'),
];

const lectureBoard = () => useCanvasStore.getState().lectureBoard;
const drawnIds = () => (lectureBoard()?.whiteboard.elements ?? []).map((el) => el.id);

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
  const spoken: string[] = [];
  const scene = {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
  const actionEngine = new ActionEngine({ getState: vi.fn() } as unknown as StageStore, audio);
  const engine = new PlaybackEngine([scene], actionEngine, audio, {
    onSpeechStart: (text) => spoken.push(text),
  });
  const endSpeech = async () => {
    ended?.();
    await vi.advanceTimersByTimeAsync(600); // a lecture open waits 500 ms
  };
  return { engine, spoken, endSpeech };
}

describe('lecture board resume and cues', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  });
  afterEach(() => vi.useRealTimers());

  it('maps a cursor inside a phase to the safe speech at or before it', () => {
    expect(isInsideLectureBoardPhase(PHASE, 3)).toBe(true); // s1
    expect(isInsideLectureBoardPhase(PHASE, 1)).toBe(false); // the open itself
    expect(isInsideLectureBoardPhase(PHASE, 8)).toBe(false); // after the close
    expect(getSafeSpeechAtOrBeforeActionIndex(PHASE, 3)).toBe(3);
    expect(getSafeSpeechAtOrBeforeActionIndex(PHASE, 6)).toBe(5); // the clear → s2
    expect(getSafeSpeechAtOrBeforeActionIndex(PHASE, 2)).toBe(0); // d1 → the intro
  });

  it('resumes a question asked during a step at its line with the board rebuilt', async () => {
    const { engine, spoken, endSpeech } = harness(PHASE);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // s0 → open → d1 with s1
    expect(spoken.at(-1)).toBe('line s1');
    expect(drawnIds()).toEqual(['d1']);

    engine.handleUserInterrupt('why?');
    engine.handleEndDiscussion();
    expect(engine.getMode()).toBe('idle');
    expect(lectureBoard()).toBeNull(); // the board never outlives the question

    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.getMode()).toBe('playing');
    expect(drawnIds()).toEqual(['d1']);
    expect(lectureBoard()?.open).toBe(true);
    expect(spoken.at(-1)).toBe('line s1'); // the interrupted line plays again
  });

  it('resumes a question asked during the clear at the last step with every drawing back', async () => {
    const { engine, spoken, endSpeech } = harness(PHASE);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // → s1
    await endSpeech(); // → d2 with s2
    expect(drawnIds()).toEqual(['d1', 'd2']);
    ended(engine);
    await vi.advanceTimersByTimeAsync(10); // s2 ended: the clear now animates
    expect(lectureBoard()?.clearing).toBe(true);

    engine.handleUserInterrupt('wait');
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(spoken.at(-1)).toBe('line s2');
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await vi.advanceTimersByTimeAsync(3000); // the old clear's wait ends, fenced
    expect(drawnIds()).toEqual(['d1', 'd2']);
  });

  it('keeps a failed question idle and retryable, and still rebuilds on continue', async () => {
    const { engine, spoken, endSpeech } = harness(PHASE);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech();
    engine.handleUserInterrupt('why?');
    engine.handleDiscussionError();
    expect(engine.getMode()).toBe('idle');
    expect(engine.hasLectureInterruption()).toBe(false);
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(drawnIds()).toEqual(['d1']);
    expect(spoken.at(-1)).toBe('line s1');
  });

  it('closes the board at a slide cue the same way in linear play and after a seek', async () => {
    const legacy: Action[] = [
      verb('o', 'wb_open'),
      draw('d1'),
      speech('s1'),
      { id: 'sp', type: 'spotlight', elementId: 'el-1' } as Action,
      speech('s2'),
      draw('d2'),
      speech('s3'),
    ];
    const linear = harness(legacy);
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(600); // open → d1 with s1
    await linear.endSpeech(); // → spotlight → s2
    expect(linear.spoken.at(-1)).toBe('line s2');
    const atS2 = { open: lectureBoard()?.open, drawn: drawnIds() };
    expect(atS2).toEqual({ open: false, drawn: ['d1'] }); // the slide shows for the cue

    endLectureBoard();
    const sought = harness(legacy);
    expect(await sought.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect({ open: lectureBoard()?.open, drawn: drawnIds() }).toEqual(atS2);

    await linear.endSpeech(); // → d2 with s3: the next drawing reopens the board
    expect({ open: lectureBoard()?.open, drawn: drawnIds() }).toEqual({
      open: true,
      drawn: ['d1', 'd2'],
    });
  });
});

/** End the current speech of an engine whose audio mock holds the last onEnded. */
function ended(engine: PlaybackEngine) {
  const audio = (
    engine as unknown as { audioPlayer: { onEnded: { mock: { calls: unknown[][] } } } }
  ).audioPlayer;
  (audio.onEnded.mock.calls.at(-1)?.[0] as (() => void) | undefined)?.();
}
