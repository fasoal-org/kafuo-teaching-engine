import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import {
  getSafeSpeechAtOrBeforeActionIndex,
  hasLectureBoardDrawingsBefore,
  isLectureBoardCue,
} from '@/lib/playback/action-navigation';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

/**
 * Lecture whiteboard plan rev 4 W2. §5.10 (R3-09): a question asked while lecture drawings
 * are on the board, also during the clear, resumes at a safe line with the board rebuilt,
 * never back past a video; a failed question stays idle and retryable. §5.4 (R3-08): a
 * slide cue inside a phase closes the board in linear play and in prefix replay alike, and
 * a step's drawings that had not landed when its speech ended land before the next Action.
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
const spotlight = { id: 'sp', type: 'spotlight', elementId: 'el-1' } as Action;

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
const boardState = () => ({ open: lectureBoard()?.open ?? false, drawn: drawnIds() });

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
  const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
  const actionEngine = new ActionEngine(stage as unknown as StageStore, audio);
  const engine = new PlaybackEngine([scene], actionEngine, audio, {
    onSpeechStart: (text) => spoken.push(text),
  });
  /** End the playing speech; `ms` covers a lecture open (500 ms) or a clear animation. */
  const endSpeech = async (ms = 600) => {
    ended?.();
    await vi.advanceTimersByTimeAsync(ms);
  };
  const times = (line: string) => spoken.filter((text) => text === `line ${line}`).length;
  return { engine, spoken, endSpeech, times };
}

describe('lecture board resume and cues', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  });
  afterEach(() => vi.useRealTimers());

  it('maps a cursor with drawings on the board to the safe speech at or before it', () => {
    expect(hasLectureBoardDrawingsBefore(PHASE, 3)).toBe(true); // s1
    expect(hasLectureBoardDrawingsBefore(PHASE, 6)).toBe(true); // the clear
    expect(hasLectureBoardDrawingsBefore(PHASE, 2)).toBe(false); // d1: nothing drawn yet
    expect(hasLectureBoardDrawingsBefore(PHASE, 7)).toBe(false); // the close, after the clear
    expect(getSafeSpeechAtOrBeforeActionIndex(PHASE, 3)).toBe(3);
    expect(getSafeSpeechAtOrBeforeActionIndex(PHASE, 6)).toBe(5); // the clear → s2
  });

  it('resumes a question asked during a step at its line with the board rebuilt', async () => {
    const { engine, endSpeech, times } = harness(PHASE);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // s0 → open → d1 with s1
    expect(times('s1')).toBe(1);
    expect(drawnIds()).toEqual(['d1']);

    engine.handleUserInterrupt('why?');
    engine.handleEndDiscussion();
    expect(engine.getMode()).toBe('idle');
    expect(lectureBoard()).toBeNull(); // the board never outlives the question

    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.getMode()).toBe('playing');
    expect(boardState()).toEqual({ open: true, drawn: ['d1'] });
    expect(times('s1')).toBe(2); // the interrupted line plays again
  });

  it('resumes a question asked during the clear at the last step with every drawing back', async () => {
    const { engine, endSpeech, times } = harness(PHASE);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // → s1
    await endSpeech(); // → d2 with s2
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await endSpeech(10); // s2 ended: the clear now animates
    expect(lectureBoard()?.clearing).toBe(true);

    engine.handleUserInterrupt('wait');
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(times('s2')).toBe(2);
    expect(drawnIds()).toEqual(['d1', 'd2']);
    await vi.advanceTimersByTimeAsync(3000); // the old clear's wait ends, fenced
    expect(drawnIds()).toEqual(['d1', 'd2']);
  });

  it('keeps a failed question idle and retryable, and still rebuilds on continue', async () => {
    const { engine, endSpeech, times } = harness(PHASE);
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
    expect(times('s1')).toBe(2);
  });

  it('resumes in place, never back past a video, when the prefix cannot be replayed', async () => {
    const list: Action[] = [
      speech('s0'),
      { id: 'v', type: 'play_video', elementId: 'vid' } as Action,
      speech('s1'),
      verb('o', 'wb_open'),
      draw('d1'),
      speech('s2'),
    ];
    expect(getSafeSpeechAtOrBeforeActionIndex(list, 5)).toBe(0); // only the intro is jumpable
    const { engine, endSpeech, times } = harness(list);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // → the video plays
    useCanvasStore.getState().pauseVideo(); // it ends
    await vi.advanceTimersByTimeAsync(0); // → s1
    await endSpeech(); // → open → d1 with s2
    expect(times('s2')).toBe(1);
    engine.handleUserInterrupt('why?');
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(times('s0')).toBe(1); // never replayed from the start
    expect(times('s2')).toBe(2);
  });

  it('rebuilds drawings a cue had closed, so the next drawing reopens with them', async () => {
    const list: Action[] = [
      verb('o', 'wb_open'),
      draw('d1'),
      speech('s1'),
      spotlight,
      speech('s2'),
      draw('d2'),
      speech('s3'),
    ];
    const { engine, endSpeech } = harness(list);
    engine.start();
    await vi.advanceTimersByTimeAsync(600);
    await endSpeech(); // → spotlight → s2, board closed with d1
    engine.handleUserInterrupt('why?');
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(boardState()).toEqual({ open: false, drawn: ['d1'] });
    await endSpeech(); // → d2 with s3
    expect(boardState()).toEqual({ open: true, drawn: ['d1', 'd2'] });
  });

  it('closes the board at a slide cue the same way in linear play and after a seek', async () => {
    const legacy: Action[] = [
      verb('o', 'wb_open'),
      draw('d1'),
      speech('s1'),
      spotlight,
      speech('s2'),
      draw('d2'),
      speech('s3'),
    ];
    const linear = harness(legacy);
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(600); // open → d1 with s1
    await linear.endSpeech(); // → spotlight → s2
    const atS2 = boardState();
    expect(atS2).toEqual({ open: false, drawn: ['d1'] }); // the slide shows for the cue
    await linear.endSpeech(); // → d2 with s3: the next drawing reopens the board
    const atS3 = boardState();
    expect(atS3).toEqual({ open: true, drawn: ['d1', 'd2'] });
    linear.engine.stop();

    const sought = harness(legacy);
    expect(await sought.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect(boardState()).toEqual(atS2);
    expect(await sought.engine.jumpToAction(6, { autoplay: false })).toBe(true);
    expect(boardState()).toEqual(atS3);
  });

  it('leaves a lesson without a board alone at a cue', async () => {
    const { engine, endSpeech, times } = harness([speech('s1'), spotlight, speech('s2')]);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech();
    expect(times('s2')).toBe(1);
    expect(lectureBoard()).toBeNull();
  });

  it('draws a step’s late drawings when its speech ends, before the clear and close', async () => {
    const list: Action[] = [
      verb('o', 'wb_open'),
      draw('d1'),
      draw('d2'),
      draw('d3'),
      speech('s1'), // shorter than its drawings: d2 and d3 have not landed when it ends
      verb('c', 'wb_clear'),
      verb('x', 'wb_close'),
      speech('s2'),
    ];
    const { engine, endSpeech, times } = harness(list);
    engine.start();
    await vi.advanceTimersByTimeAsync(600); // open → d1 with s1
    expect(drawnIds()).toEqual(['d1']);
    await endSpeech(5000); // s1 ends at once: d2, d3 land, then the clear and the close
    expect(times('s2')).toBe(1);
    expect(boardState()).toEqual({ open: false, drawn: [] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(boardState()).toEqual({ open: false, drawn: [] }); // no drawing reopens it
  });

  it('R-FORM-SEEK (GTP DG4-L5): a jump past a formed formula shows it final, linear play minus formation', async () => {
    const formed = {
      id: 'f1',
      type: 'wb_draw_latex',
      elementId: 'f1',
      latex: 'y = 3(0) + 8 = 8',
      x: 60,
      y: 40,
      formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
    } as Action;
    const list: Action[] = [
      speech('s0'),
      verb('o', 'wb_open'),
      formed,
      speech('s1'),
      speech('s2'),
      verb('c', 'wb_clear'),
      verb('x', 'wb_close'),
    ];
    const linear = harness(list);
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await linear.endSpeech(); // s0 → open → f1 with s1
    const played = lectureBoard()!.whiteboard.elements[0] as unknown as Record<string, unknown>;
    expect(played.formation).toBeDefined();
    linear.engine.stop();

    const sought = harness(list);
    expect(await sought.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    const replayed = lectureBoard()!.whiteboard.elements[0] as unknown as Record<string, unknown>;
    const { formation: _formation, ...final } = played;
    expect(replayed).toEqual(final);
  });

  const formula = (id: string, tex: string): Action =>
    ({ id, type: 'wb_draw_latex', elementId: id, latex: tex, x: 60, y: 40 }) as Action;

  it('F-NAV-01 (GTP DG4-L6 T3): a wb_transform inside a phase is no cue; the board stays open', async () => {
    const transform = {
      id: 't',
      type: 'wb_transform',
      elementId: 'wb_1',
      kind: 'representation',
      latex: '0.75',
    } as Action;
    expect(isLectureBoardCue(transform)).toBe(false);
    const list: Action[] = [
      speech('s0'),
      verb('o', 'wb_open'),
      formula('wb_1', '\\frac{3}{4}'),
      speech('s1'),
      transform,
      speech('s2'),
      verb('c', 'wb_clear'),
      verb('x', 'wb_close'),
    ];
    const { engine, endSpeech, times } = harness(list);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // s0 → open → wb_1 with s1
    await endSpeech(); // s1 → the transform lands with s2
    expect(times('s2')).toBe(1);
    expect(boardState()).toEqual({ open: true, drawn: ['wb_1'] });
    const element = lectureBoard()!.whiteboard.elements[0] as unknown as Record<string, unknown>;
    expect(element.latex).toBe('0.75');
    expect(element.transformFrom).toEqual(expect.any(String)); // animated linear play
    // A seek replays it silently: the final value, no cross-fade source.
    const sought = harness(list);
    expect(await sought.engine.jumpToAction(5, { autoplay: false })).toBe(true);
    const replayed = lectureBoard()!.whiteboard.elements[0] as unknown as Record<string, unknown>;
    expect(replayed.latex).toBe('0.75');
    expect(replayed).not.toHaveProperty('transformFrom');
  });

  it('GT-10: a connector follows a moved target in linear play, after a seek either way and after a resume', async () => {
    const link = {
      id: 'link',
      type: 'wb_draw_line',
      elementId: 'wb_3',
      from: 'wb_1',
      to: 'wb_2',
      startX: 0,
      startY: 0,
      endX: 1,
      endY: 1,
      label: 'r',
    } as Action;
    const shift = {
      id: 'shift',
      type: 'wb_transform',
      elementId: 'wb_2',
      kind: 'geometric',
      dx: 300,
      dy: 150,
    } as Action;
    const list: Action[] = [
      speech('s0'),
      verb('o', 'wb_open'),
      { ...formula('wb_1', 'a'), id: 'wb_1' } as Action,
      { ...formula('wb_2', 'b'), id: 'wb_2', y: 200 } as Action,
      link,
      speech('s1'),
      shift,
      speech('s2'),
      speech('s3'),
      verb('c', 'wb_clear'),
      verb('x', 'wb_close'),
    ];
    const geometry = () =>
      Object.fromEntries(
        (lectureBoard()?.whiteboard.elements ?? []).map((el) => {
          const e = el as unknown as Record<string, unknown>;
          return [el.id, { left: e.left, top: e.top, start: e.start, end: e.end }];
        }),
      );

    // Linear play past the move (drawings land while their speech plays).
    const linear = harness(list);
    linear.engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await linear.endSpeech(); // s0 → open → wb_1, wb_2, link with s1
    await vi.advanceTimersByTimeAsync(2000);
    const beforeMove = geometry();
    await linear.endSpeech(); // s1 → the move lands with s2
    await vi.advanceTimersByTimeAsync(2000);
    const played = geometry();
    expect(played.wb_3).not.toEqual(beforeMove.wb_3);
    linear.engine.stop();

    // A forward seek to s3 rebuilds the same attached geometry silently.
    const sought = harness(list);
    expect(await sought.engine.jumpToAction(8, { autoplay: false })).toBe(true);
    expect(geometry()).toEqual(played);
    // A backward seek to s1 (before the move) restores the original geometry.
    expect(await sought.engine.jumpToAction(5, { autoplay: false })).toBe(true);
    expect(geometry()).toEqual(beforeMove);

    // A question during s2 (after the move landed): continue rebuilds it attached.
    const resumed = harness(list);
    resumed.engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await resumed.endSpeech();
    await vi.advanceTimersByTimeAsync(2000);
    await resumed.endSpeech(); // → s2 with the move
    await vi.advanceTimersByTimeAsync(2000);
    resumed.engine.handleUserInterrupt('why?');
    resumed.engine.handleEndDiscussion();
    resumed.engine.continuePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(geometry()).toEqual(played);
  });

  it('GT-10: a move waiting in its step through a pause/resume lands with the connector attached, as a seek gives', async () => {
    const list: Action[] = [
      speech('s0'),
      verb('o', 'wb_open'),
      formula('wb_1', 'a'),
      { ...formula('wb_2', 'b'), y: 200 } as Action,
      {
        id: 'link',
        type: 'wb_draw_line',
        elementId: 'wb_3',
        from: 'wb_1',
        to: 'wb_2',
        startX: 0,
        startY: 0,
        endX: 1,
        endY: 1,
        label: 'r',
      } as Action,
      {
        id: 'shift',
        type: 'wb_transform',
        elementId: 'wb_2',
        kind: 'geometric',
        dx: 300,
        dy: 150,
      } as Action,
      speech('s1'),
      speech('s2'),
      verb('c', 'wb_clear'),
      verb('x', 'wb_close'),
    ];
    const geometry = () =>
      Object.fromEntries(
        (lectureBoard()?.whiteboard.elements ?? []).map((el) => {
          const e = el as unknown as Record<string, unknown>;
          return [el.id, { left: e.left, top: e.top, start: e.start, end: e.end }];
        }),
      );
    // The same lesson without the move, at s2: the connector as first drawn.
    const still = harness(list.filter((action) => action.id !== 'shift'));
    expect(await still.engine.jumpToAction(6, { autoplay: false })).toBe(true); // s2
    const unmoved = geometry();
    still.engine.stop();
    const sought = harness(list);
    expect(await sought.engine.jumpToAction(7, { autoplay: false })).toBe(true); // s2
    const expected = geometry();
    expect(expected.wb_3).not.toEqual(unmoved.wb_3); // the connector followed the move
    expect(expected.wb_3_label).not.toEqual(unmoved.wb_3_label);
    sought.engine.stop();

    const { engine, endSpeech } = harness(list);
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    await endSpeech(); // s0 → open → wb_1 lands; wb_2, link and the move wait on the stagger
    expect(drawnIds()).toEqual(['wb_1']);
    engine.pause();
    await vi.advanceTimersByTimeAsync(5000); // a paused step lands nothing
    expect(drawnIds()).toEqual(['wb_1']);
    // The harness audio is not active, so resume treats s1 as ended while paused and moves
    // on: the step's rest lands in order before s2 (the flush), the move last.
    engine.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(drawnIds()).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(geometry()).toEqual(expected);
  });

  it('N-DEL-01 (GTP DG4-L6 T5): replay forward ends without the erased arrows; backward shows them', async () => {
    const list: Action[] = [
      speech('s0'),
      verb('o', 'wb_open'),
      formula('wb_1', 'y = 3x + 8'),
      speech('s1'),
      draw('wb_2'),
      draw('wb_3'),
      speech('s2'),
      { id: 'del-run', type: 'wb_delete', elementId: 'wb_2' } as Action,
      { id: 'del-rise', type: 'wb_delete', elementId: 'wb_3' } as Action,
      speech('s3'),
      draw('wb_4'),
      speech('s4'),
      verb('c', 'wb_clear'),
      verb('x', 'wb_close'),
    ];
    const { engine } = harness(list);
    expect(await engine.jumpToAction(11, { autoplay: false })).toBe(true); // s4
    expect(drawnIds()).toEqual(['wb_1', 'wb_4']);
    expect(await engine.jumpToAction(6, { autoplay: false })).toBe(true); // s2, before the deletes
    expect(drawnIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });
});
