/**
 * Runtime selection on the client (vertical expandable whiteboard, plan §4.14 and §4.9).
 *
 * The server's stage-meta answer is the only thing that selects the expandable player
 * runtime for an authoring session. This file follows the answer through the client:
 *
 * - the stage-meta view takes the field only as the exact string;
 * - the session signal records it per Stage, and `lectureBoardRuntimeFor` is its one reader;
 * - the engines are given one provider that reads the signal, as the player builds them
 *   (`components/edit/PlaybackChromeRoot.tsx`), and they ask it once when a board lifetime
 *   starts: no answer, or one that could not be fetched, is the legacy runtime; an answer
 *   that arrives later applies from the next lifetime and never inside one;
 * - a stored document that carries a field of that name selects nothing;
 * - an action that is not of the lecture never runs on the expandable runtime.
 *
 * The engines are the real ones, on vitest's fake clock. A record of the legacy runtime
 * carries no `runtime`; a record of the expandable runtime carries `runtime: 'expandable'`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The Stage's own (tutor) board, which a lecture never writes: what was drawn on it. */
const tutorBoard = vi.hoisted(() => ({ drawn: [] as string[] }));

vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: {
      get: () => ({ success: true, data: { id: 'tutor-board', elements: [] } }),
      addElement: (element: { id: string }) => {
        tutorBoard.drawn.push(element.id);
        return { success: true };
      },
    },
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
import { fetchStageMeta } from '@/lib/classroom/stage-meta-client';
import {
  lectureBoardRuntimeFor,
  noteStageOwnership,
  resetStageOwnershipSignals,
  type StageAccessSignal,
} from '@/lib/classroom/stage-ownership-signal';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import { act, ControlledAudio, speech, text } from './expandable-board-harness';

const STAGE = 'stage-1';
const OTHER_STAGE = 'stage-2';

/** What stage-meta answers a viewer who is not an owner, without and with the selection. */
const PLAIN = {
  isOwner: false,
  isPublic: false,
  publishedAt: null,
  generationComplete: true,
  learnerDelivery: false,
};
const SELECTED = { ...PLAIN, lectureBoardRuntime: 'expandable' };

const answering = (body: unknown, status = 200) =>
  (async () => Response.json(body, { status })) as unknown as typeof globalThis.fetch;

/**
 * One stage-meta round trip, recorded as the classroom page records it
 * (`app/classroom/[id]/page.tsx`): a 200 writes what the view holds, a 404 writes "no such
 * course", and anything else writes "no answer".
 */
async function stageMetaAnswers(body: unknown, status = 200, stageId = STAGE): Promise<void> {
  const result = await fetchStageMeta(stageId, answering(body, status));
  if (result.outcome === 'found') {
    noteStageOwnership(stageId, true, {
      isOwner: result.meta.isOwner,
      learnerDelivery: result.meta.learnerDelivery,
      learnerKey: result.meta.learnerKey ?? null,
      ...(result.meta.lectureBoardRuntime
        ? { lectureBoardRuntime: result.meta.lectureBoardRuntime }
        : {}),
    });
  } else if (result.outcome === 'unavailable') {
    noteStageOwnership(stageId, false, null);
  } else {
    noteStageOwnership(stageId, true, null);
  }
}

/** Three steps: a drawing, then its sentence, three times. No clip: the reading timer. */
const lesson = (): Action[] => [
  text(1, 40),
  speech('s0'),
  text(2, 140),
  speech('s1'),
  text(3, 240),
  speech('s2'),
];

interface Player {
  engine: PlaybackEngine;
  actionEngine: ActionEngine;
  /** What the provider answered each time an engine asked, in order. */
  asked: string[];
}
let players: Player[] = [];

/**
 * The two engines as the player builds them: ONE provider, given to both, that reads the
 * session's selection for the Stage at the moment an engine asks. `stored` is spread on
 * the stored stage and on the stored scene.
 */
function player(actions: Action[], stored: Record<string, unknown> = {}): Player {
  const audio = new ControlledAudio({});
  const scene = {
    id: 'scene-1',
    stageId: STAGE,
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
    ...stored,
  } as unknown as Scene;
  const stageStore = {
    getState: () => ({
      stage: { id: STAGE, name: 'Lesson', ...stored },
      scenes: [scene],
      currentSceneId: 'scene-1',
    }),
  };
  const asked: string[] = [];
  const lectureBoardRuntime = () => {
    const runtime = lectureBoardRuntimeFor(STAGE);
    asked.push(runtime);
    return runtime;
  };
  const actionEngine = new ActionEngine(
    stageStore as unknown as StageStore,
    audio.asPlayer(),
    null,
    'scene-1',
    lectureBoardRuntime,
  );
  const engine = new PlaybackEngine(
    [scene],
    actionEngine,
    audio.asPlayer(),
    { getPlaybackSpeed: () => 1 },
    lectureBoardRuntime,
  );
  const built = { engine, actionEngine, asked };
  players.push(built);
  return built;
}

const record = () => useCanvasStore.getState().lectureBoard;
const drawn = () => (record()?.whiteboard.elements ?? []).map((element) => element.id);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetStageOwnershipSignals();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  tutorBoard.drawn.length = 0;
});
afterEach(() => {
  for (const built of players) built.engine.stop();
  players = [];
  endLectureBoard();
  resetStageOwnershipSignals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the stage-meta view takes the field only as the exact string', () => {
  it('`expandable` is taken', async () => {
    const result = await fetchStageMeta(STAGE, answering(SELECTED));
    expect(result).toEqual({
      outcome: 'found',
      meta: {
        isOwner: false,
        isPublic: false,
        publishedAt: null,
        generationComplete: true,
        learnerDelivery: false,
        learnerKey: null,
        learnerRef: null,
        lectureBoardRuntime: 'expandable',
      },
    });
  });

  it.each([
    ['no field', undefined],
    ['another case', 'EXPANDABLE'],
    ['a capital', 'Expandable'],
    ['a space after', 'expandable '],
    ['a space before', ' expandable'],
    ['the other runtime', 'legacy'],
    ['an empty string', ''],
    ['true', true],
    ['a number', 1],
    ['null', null],
    ['a list that holds it', ['expandable']],
    ['an object that holds it', { value: 'expandable' }],
  ])('%s is not taken: the view has no such field', async (_name, value) => {
    const body = value === undefined ? PLAIN : { ...PLAIN, lectureBoardRuntime: value };
    const result = await fetchStageMeta(STAGE, answering(body));
    expect(result).toEqual({
      outcome: 'found',
      meta: {
        isOwner: false,
        isPublic: false,
        publishedAt: null,
        generationComplete: true,
        learnerDelivery: false,
        learnerKey: null,
        learnerRef: null,
      },
    });
  });

  it('an answer that could not be fetched, and a 404, hold no view at all', async () => {
    expect(await fetchStageMeta(STAGE, answering(SELECTED, 500))).toEqual({
      outcome: 'unavailable',
    });
    expect(await fetchStageMeta(STAGE, answering(SELECTED, 404))).toEqual({ outcome: 'absent' });
  });
});

describe('the session signal and its one reader', () => {
  it('no answer yet: legacy', () => {
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor('')).toBe('legacy');
  });

  it('an answer with the selection: expandable, for that Stage only', async () => {
    await stageMetaAnswers(SELECTED);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER_STAGE)).toBe('legacy');
  });

  it('an answer without the selection: legacy', async () => {
    await stageMetaAnswers(PLAIN);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('an answer that could not be fetched: legacy, also after an answer that selected', async () => {
    await stageMetaAnswers(SELECTED);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await stageMetaAnswers(SELECTED, 503);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a 404 for the Stage: legacy, also after an answer that selected', async () => {
    await stageMetaAnswers(SELECTED);
    await stageMetaAnswers(SELECTED, 404);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a later answer without the selection clears it', async () => {
    await stageMetaAnswers(SELECTED);
    await stageMetaAnswers(PLAIN);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a record that is not a resolved answer selects nothing, whatever it carries', () => {
    noteStageOwnership(STAGE, false, { isOwner: false, lectureBoardRuntime: 'expandable' });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('only the exact string in the record selects', () => {
    for (const value of ['EXPANDABLE', 'expandable ', true, 1, ['expandable']]) {
      noteStageOwnership(STAGE, true, {
        isOwner: false,
        lectureBoardRuntime: value,
      } as unknown as StageAccessSignal);
      expect(lectureBoardRuntimeFor(STAGE), String(value)).toBe('legacy');
    }
  });
});

describe('one runtime per board lifetime', () => {
  it('no stage-meta answer: every lifetime is on the legacy runtime', async () => {
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.engine.getLectureBoardState()).toBeNull();
    p.engine.stop();
    p.engine.start(); // a replay: the next lifetime
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    // Asked once for each lifetime; the action engine is asked only after an `expandable`.
    expect(p.asked).toEqual(['legacy', 'legacy']);
  });

  it('an answer that could not be fetched: the legacy runtime', async () => {
    await stageMetaAnswers(SELECTED, 503);
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy']);
  });

  it('the answer is there before the first lifetime: the board is on the expandable runtime', async () => {
    await stageMetaAnswers(SELECTED);
    const p = player(lesson());
    // Nothing is read when the engines are built.
    expect(p.asked).toEqual([]);
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()!.runtime).toBe('expandable');
    expect(p.engine.getLectureBoardState()).not.toBeNull();
    // Both engines asked, once each, and got the same answer.
    expect(p.asked).toEqual(['expandable', 'expandable']);
  });

  it('a late answer applies from the next lifetime and never inside one: a seek', async () => {
    const p = player(lesson());
    p.engine.start(); // the document was ready before the sidecar answered
    await vi.advanceTimersByTimeAsync(100);
    expect(record()).not.toHaveProperty('runtime');
    const shown = record()!.whiteboard.id;

    await stageMetaAnswers(SELECTED); // the answer arrives while the board is shown
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await vi.advanceTimersByTimeAsync(2500); // the second step lands on the same board
    expect(drawn()).toEqual(['wb_1', 'wb_2']);
    expect(record()!.whiteboard.id).toBe(shown);
    expect(record()).not.toHaveProperty('runtime');
    p.engine.pause();
    p.engine.resume(); // a pause is not the end of a lifetime
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy']);

    expect(await p.engine.jumpToAction(3, { autoplay: false })).toBe(true); // the next lifetime
    expect(record()!.runtime).toBe('expandable');
    expect(record()!.whiteboard.id).not.toBe(shown);
    // The expandable runtime rebuilds the board of the sentence's step START (plan §4.7):
    // the second drawing lands when its step plays.
    expect(drawn()).toEqual(['wb_1']);
    expect(p.asked).toEqual(['legacy', 'expandable', 'expandable']);
  });

  it('a late answer applies from the next lifetime: a replay from the start', async () => {
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    await stageMetaAnswers(SELECTED);
    await vi.advanceTimersByTimeAsync(7000); // to the end of the slide, on the legacy runtime
    expect(p.engine.getMode()).toBe('idle');
    expect(drawn()).toEqual(['wb_1', 'wb_2', 'wb_3']);
    expect(record()).not.toHaveProperty('runtime');

    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(record()!.runtime).toBe('expandable');
    expect(drawn()).toEqual(['wb_1']);
  });

  it('a selection that is lost while its board is shown: the board keeps its runtime, the next lifetime is legacy', async () => {
    await stageMetaAnswers(SELECTED);
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(record()!.runtime).toBe('expandable');
    const shown = record()!.whiteboard.id;

    await stageMetaAnswers(PLAIN); // a later answer no longer selects
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    await vi.advanceTimersByTimeAsync(2500);
    expect(drawn()).toEqual(['wb_1', 'wb_2']);
    expect(record()!.whiteboard.id).toBe(shown);
    expect(record()!.runtime).toBe('expandable');

    expect(await p.engine.jumpToAction(3, { autoplay: false })).toBe(true);
    // The legacy runtime replays every drawing before the sentence, its own step included.
    expect(drawn()).toEqual(['wb_1', 'wb_2']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['expandable', 'expandable', 'legacy']);
  });

  it('a selection recorded for another Stage does not select this one', async () => {
    await stageMetaAnswers(SELECTED, 200, OTHER_STAGE);
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy']);
  });
});

describe('a stored document that carries a field of that name selects nothing', () => {
  const STORED = { lectureBoardRuntime: 'expandable' };
  /** The field on a board action and on a sentence too. */
  const storedLesson = (): Action[] => [
    act('open', 'wb_open', STORED),
    text(1, 40, STORED),
    { ...speech('s0'), ...STORED } as Action,
    text(2, 140, STORED),
    speech('s1'),
  ];

  it('on its stage, on its scene and on its actions, with no stage-meta answer: legacy', async () => {
    const p = player(storedLesson(), STORED);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    p.engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
    expect(await p.engine.jumpToAction(4, { autoplay: false })).toBe(true);
    expect(drawn()).toEqual(['wb_1', 'wb_2']);
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual(['legacy', 'legacy']);
  });

  it('with a stage-meta answer that does not select: still legacy', async () => {
    await stageMetaAnswers(PLAIN);
    const p = player(storedLesson(), STORED);
    p.engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(drawn()).toEqual(['wb_1']);
    expect(record()).not.toHaveProperty('runtime');
  });
});

describe('an action that is not of the lecture never gets the expandable runtime', () => {
  const tutorText = (id: string): Action =>
    act(`a-${id}`, 'wb_draw_text', {
      elementId: id,
      content: 'tutor',
      x: 60,
      y: 700, // below the base sheet: on an expandable board this would extend it
      width: 400,
      height: 60,
    });

  it('the tutor’s drawing goes to the Stage’s own board while an expandable lecture board is shown', async () => {
    await stageMetaAnswers(SELECTED);
    const p = player(lesson());
    p.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    p.engine.pause();
    const lecture = record()!;
    expect(lecture.runtime).toBe('expandable');
    expect(lecture.extent).toBe(562.5);

    // The same action engine, in the lifetime that answered `expandable`, with no origin.
    await p.actionEngine.execute(act('tutor-open', 'wb_open'), { silent: true });
    await p.actionEngine.execute(tutorText('tutor_1'), { silent: true });
    // An operation of the expandable runtime handed over without the lecture origin.
    await p.actionEngine.execute(tutorText('tutor_2'), {
      silent: true,
      expandable: { format: 'expandable' },
    });

    expect(tutorBoard.drawn).toEqual(['tutor_1', 'tutor_2']);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    // The lecture board was not written: the same record, with the same drawing and height.
    expect(record()).toBe(lecture);
    expect(drawn()).toEqual(['wb_1']);
  });

  it('the lecture origin without a lifetime on the expandable runtime is the legacy runtime', async () => {
    // The selection is there, but this action engine was never asked by a playback engine.
    await stageMetaAnswers(SELECTED);
    const p = player(lesson());
    await p.actionEngine.execute(act('open', 'wb_open'), {
      origin: 'lecture',
      silent: true,
      expandable: { format: 'expandable' },
    });
    expect(record()).not.toBeNull();
    expect(record()).not.toHaveProperty('runtime');
    expect(p.asked).toEqual([]);
  });

  it('an engine that is given no provider, as the tutor’s is, stays on the legacy runtime', async () => {
    await stageMetaAnswers(SELECTED);
    const stageStore = { getState: () => ({ stage: null, scenes: [], currentSceneId: 'scene-1' }) };
    const tutor = new ActionEngine(stageStore as unknown as StageStore);
    expect(tutor.beginLectureBoardLifetime()).toBe('legacy');
    await tutor.execute(tutorText('tutor_3'), { silent: true });
    expect(tutorBoard.drawn).toEqual(['tutor_3']);
    expect(record()).toBeNull();
  });
});
