/**
 * The two runtimes side by side (`lib/playback/engine.ts`, `lib/action/engine.ts`).
 *
 * - The legacy runtime is not touched: it calls none of the schedule, the state fold, the
 *   draft, the publication or the record's new writes, whatever is played.
 * - Its one new rule: a `wb_refer` is skipped without opening or closing the board.
 * - The stored boards of lesson 336 (learning item 214), which are in the legacy format,
 *   play on the expandable runtime with the same drawings at the same media times. They are
 *   read from the frozen
 *   `tests/fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards.json` (the lists
 *   the trunk g5.v16 guard gave at commit a4c139d3, captured once); this file never runs
 *   the guard.
 * - Every other difference between the runtimes on a legacy-format board is a row of the
 *   plan's table (§4.12), and each row the engines own is asserted here on both runtimes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('@openmaic/dsl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@openmaic/dsl')>();
  const spied =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      spies.calls.push(name);
      return fn(...args);
    };
  return {
    ...actual,
    applyBoardEvent: spied('applyBoardEvent', actual.applyBoardEvent),
    boardStateAt: spied('boardStateAt', actual.boardStateAt),
    emptyBoardState: spied('emptyBoardState', actual.emptyBoardState),
    advanceTeachingView: spied('advanceTeachingView', actual.advanceTeachingView),
    lectureStepRun: spied('lectureStepRun', actual.lectureStepRun),
  };
});
vi.mock('@/lib/action/lecture-board-formation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/action/lecture-board-formation')>();
  return {
    ...actual,
    lectureStepSchedule: (...args: Parameters<typeof actual.lectureStepSchedule>) => {
      spies.calls.push('lectureStepSchedule');
      return actual.lectureStepSchedule(...args);
    },
  };
});
vi.mock('@/lib/action/lecture-board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/action/lecture-board')>();
  const spied =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      spies.calls.push(name);
      return fn(...args);
    };
  return {
    ...actual,
    createLectureBoardDraft: spied('createLectureBoardDraft', actual.createLectureBoardDraft),
    publishLectureBoard: spied('publishLectureBoard', actual.publishLectureBoard),
    setLectureBoardExtent: spied('setLectureBoardExtent', actual.setLectureBoardExtent),
    setLectureBoardView: spied('setLectureBoardView', actual.setLectureBoardView),
    setLectureBoardNavigable: spied('setLectureBoardNavigable', actual.setLectureBoardNavigable),
    watchLectureBoardPresentation: spied(
      'watchLectureBoardPresentation',
      actual.watchLectureBoardPresentation,
    ),
  };
});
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

import { boardFormatOf, type BoardOperation, type PPTElement } from '@openmaic/dsl';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import { useSettingsStore } from '@/lib/store/settings';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  lesson336StoredLegacyBoards,
  type StoredLegacyBoard,
} from '../fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards';
import {
  act,
  ControlledAudio,
  installBrowserSpeech,
  legacyText,
  refer,
  runScene,
  settle,
  speech,
  type FakeClip,
  type Run,
} from './expandable-board-harness';

let runs: Run[] = [];
function run(actions: Action[], clips: Record<string, FakeClip> = {}, options = {}): Run {
  const r = runScene(actions, clips, options);
  runs.push(r);
  return r;
}
function close(r: Run): void {
  r.dispose();
  runs.splice(runs.indexOf(r), 1);
  endLectureBoard();
}
const both = ['legacy', 'expandable'] as const;

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  spies.calls.length = 0;
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A legacy-format scene: three steps, the last with three drawings and a transform. */
const legacyScene = (): Action[] => [
  speech('s0', 'c0'),
  act('open', 'wb_open'),
  legacyText('d1', 40),
  legacyText('d2', 140),
  speech('s1', 'c1'),
  act('erase', 'wb_delete', { elementId: 'd1' }),
  legacyText('d3', 240),
  legacyText('d4', 340),
  legacyText('d5', 440),
  act('move', 'wb_transform', { elementId: 'd3', kind: 'geometric', dx: 10, dy: 0 }),
  speech('s2', 'c2'),
  act('clear', 'wb_clear'),
  act('close', 'wb_close'),
  speech('s3', 'c3'),
];
const legacyClips = (): Record<string, FakeClip> => ({
  c0: { mediaMs: 1000 },
  c1: { mediaMs: 2500 },
  c2: { mediaMs: 3000 },
  c3: { mediaMs: 1000 },
});

/** One journey through everything the engine does with a board. */
async function journey(engine: PlaybackEngine, audio: ControlledAudio): Promise<void> {
  engine.start();
  await vi.advanceTimersByTimeAsync(2000); // the first step is landing
  engine.pause();
  await vi.advanceTimersByTimeAsync(500);
  engine.resume();
  await vi.advanceTimersByTimeAsync(1000);
  audio.setPlaybackRate(1.5);
  engine.setPlaybackSpeed(1.5);
  await vi.advanceTimersByTimeAsync(3000);
  await engine.jumpToAction(10, { autoplay: true }); // a seek into the second step
  await vi.advanceTimersByTimeAsync(1000);
  await engine.jumpToAction(4, { autoplay: false }); // a replay, paused
  engine.resume();
  await vi.advanceTimersByTimeAsync(1000);
  engine.handleUserInterrupt('a question');
  engine.handleEndDiscussion();
  engine.continuePlayback();
  await vi.advanceTimersByTimeAsync(8000);
  engine.stop();
}

describe('the legacy runtime', () => {
  it('calls none of the schedule, the fold, the draft, the publication or the record’s new writes', async () => {
    // The engines as every caller builds them today: no runtime provider is given.
    const audio = new ControlledAudio(legacyClips());
    const scene = { id: 'scene-1', actions: legacyScene() } as unknown as Scene;
    const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: 'scene-1' }) };
    const actionEngine = new ActionEngine(
      stage as unknown as StageStore,
      audio.asPlayer(),
      null,
      'scene-1',
    );
    const engine = new PlaybackEngine([scene], actionEngine, audio.asPlayer(), {
      getPlaybackSpeed: () => 1,
    });
    const records: unknown[] = [];
    const unsubscribe = useCanvasStore.subscribe((state) => records.push(state.lectureBoard));
    spies.calls.length = 0;
    await journey(engine, audio);
    unsubscribe();
    expect(spies.calls).toEqual([]);
    expect(engine.getLectureBoardState()).toBeNull();
    // No record ever held a field of the expandable runtime.
    const keys = new Set(records.flatMap((record) => (record ? Object.keys(record) : [])));
    expect([...keys].sort()).toEqual([
      'clearing',
      'minimized',
      'open',
      'sceneId',
      'settle',
      'whiteboard',
    ]);
  });

  it('the same journey on the expandable runtime goes through every one of them', async () => {
    const r = run(legacyScene(), legacyClips());
    spies.calls.length = 0;
    await journey(r.engine, r.audio);
    // (`advanceTeachingView` is called by the engine itself only when the window changes.)
    expect([...new Set(spies.calls)].sort()).toEqual([
      'applyBoardEvent',
      'boardStateAt',
      'createLectureBoardDraft',
      'emptyBoardState',
      'lectureStepRun',
      'lectureStepSchedule',
      'publishLectureBoard',
      'setLectureBoardExtent',
      'setLectureBoardNavigable',
      'setLectureBoardView',
      'watchLectureBoardPresentation',
    ]);
  });

  it('a provider that answers `legacy` is the legacy runtime: asked once for each lifetime', async () => {
    const r = run(legacyScene(), legacyClips(), { runtime: 'legacy' });
    spies.calls.length = 0;
    await journey(r.engine, r.audio);
    expect(spies.calls).toEqual([]);
    // start, two seeks, and the play after the question dropped the board (a rebuild seek).
    expect(r.provider).toHaveBeenCalledTimes(4);
    // The action engine's own provider is asked only when the playback engine's says expandable.
    expect(r.actionProvider).toHaveBeenCalledTimes(0);
  });

  describe('a stored reference', () => {
    it('is skipped without closing the board: it is a board operation, not a slide cue', async () => {
      const r = run(
        [legacyText('d1', 40), speech('s0'), refer('r', 'd1'), speech('s1')],
        {},
        { runtime: 'legacy' },
      );
      r.engine.start();
      await vi.advanceTimersByTimeAsync(2100);
      expect(r.spoken).toHaveLength(2);
      expect(r.record()!.open).toBe(true);
      expect(r.elementIds()).toEqual(['d1']);
      // The engine skipped it like a type it does not know: its executor was not called.
      expect(r.executed.map((entry) => entry.id)).toEqual(['d1']);
    });

    it('never opens a board, in linear play or in the replay of a seek', async () => {
      const scene = [speech('s0'), refer('r', 'wb_1'), speech('s1'), speech('s2')];
      const r = run(scene, {}, { runtime: 'legacy' });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(4100);
      expect(r.record()).toBeNull();
      // The seek's replay hands it to its executor, which does nothing on this runtime.
      expect(await r.engine.jumpToAction(3, { autoplay: false })).toBe(true);
      expect(r.executed.map((entry) => entry.id)).toEqual(['r']);
      expect(r.record()).toBeNull();
    });

    it('does not join a step: the drawings around it are dispatched as today', async () => {
      const r = run(
        [legacyText('d1', 40), refer('r', 'd1'), legacyText('d2', 140), speech('s0'), speech('s1')],
        {},
        { runtime: 'legacy' },
      );
      r.engine.start();
      await vi.advanceTimersByTimeAsync(3000);
      // The first drawing has no speech right after its run, so it waits its 800 ms; the
      // second starts the step of the speech.
      expect([r.at('d1'), r.at('d2')]).toEqual([0, 800]);
      expect(r.elementIds()).toEqual(['d1', 'd2']);
    });
  });

  it('a drawing with a `groupId` is drawn like the same drawing without it, on both runtimes', async () => {
    const drawn: PPTElement[][] = [];
    for (const groupId of [undefined, 'wbg_3']) {
      for (const runtime of both) {
        const r = run(
          [
            act('a', 'wb_draw_text', {
              elementId: 'wb_1',
              content: 'نص',
              x: 60,
              y: 40,
              width: 300,
              height: 60,
              ...(groupId ? { groupId } : {}),
            }),
            act('b', 'wb_draw_latex', {
              elementId: 'wb_2',
              latex: 'x = 1',
              x: 60,
              y: 140,
              ...(groupId ? { groupId } : {}),
            }),
            speech('s0'),
          ],
          {},
          { runtime },
        );
        r.engine.start();
        await vi.advanceTimersByTimeAsync(1000);
        drawn.push([...r.record()!.whiteboard.elements]);
        close(r);
      }
    }
    expect(drawn[0]).toHaveLength(2);
    for (const elements of drawn.slice(1)) expect(elements).toEqual(drawn[0]);
    expect(JSON.stringify(drawn)).not.toContain('wbg_3');
  });
});

describe('the boards of lesson 336 (learning item 214) on both runtimes', () => {
  const lesson = { boards: lesson336StoredLegacyBoards() };

  /** The stored list of one scene, each speech with a clip of 3,000 ms that starts at once. */
  function storedScene(board: StoredLegacyBoard) {
    // Every call gives a copy of its own, as a stored scene is read anew each time.
    const actions = JSON.parse(JSON.stringify(board.actions)) as Action[];
    const clips: Record<string, FakeClip> = {};
    const withClips = actions.map((action) => {
      if (action.type !== 'speech') return action;
      clips[action.id] = { mediaMs: 3000 };
      return { ...action, audioId: action.id } as Action;
    });
    return { actions: withClips, clips };
  }

  /** Plays the whole scene; what is on the board, and where, after every 50 ms. */
  async function played(
    actions: Action[],
    clips: Record<string, FakeClip>,
    runtime: 'legacy' | 'expandable',
  ) {
    const r = run(actions, clips, { runtime });
    const frames: string[] = [];
    const extents = new Set<number | undefined>();
    const views = new Set<number | undefined>();
    r.engine.start();
    for (let step = 0; step < 6000 && r.engine.getMode() !== 'idle'; step += 1) {
      await vi.advanceTimersByTimeAsync(50);
      const record = r.record();
      frames.push(
        JSON.stringify(
          (record?.whiteboard.elements ?? []).map((element) => {
            const { left, top, width, height } = element as PPTElement & { height?: number };
            return [element.id, element.type, left, top, width, height, record!.open];
          }),
        ),
      );
      if (record) {
        extents.add(record.extent);
        views.add(record.view);
      }
    }
    expect(r.engine.getMode()).toBe('idle');
    const result = {
      frames,
      landed: [...r.landed.entries()],
      spoken: r.spoken.map((entry) => entry.at),
      executed: r.executed.map(({ id, at }) => [id, at]),
      extents: [...extents],
      views: [...views],
      events: r.state()?.events.map((event) => event.view) ?? [],
    };
    close(r);
    return result;
  }

  it('holds six boards in the legacy format', () => {
    expect(lesson.boards.map((board) => board.scene)).toEqual([8, 12, 21, 22, 24, 25]);
    for (const board of lesson.boards) {
      expect(boardFormatOf(storedScene(board).actions as unknown as BoardOperation[])).toBe(
        'legacy',
      );
    }
  });

  it.each(lesson.boards.map((board) => [board.scene, board] as const))(
    'scene %i: the same elements at the same places, landed at the same media times',
    async (_scene, board) => {
      const { actions, clips } = storedScene(board);
      const legacy = await played(actions, clips, 'legacy');
      const expandable = await played(actions, clips, 'expandable');
      expect(legacy.landed.length).toBeGreaterThan(0);
      // Element positions: the board in the store is the same after every 50 ms.
      expect(expandable.frames).toEqual(legacy.frames);
      // Landing times: every clip starts at once, so it has started before each entry's
      // time, and each element lands at the same moment of the same clip.
      expect(expandable.landed).toEqual(legacy.landed);
      expect(expandable.spoken).toEqual(legacy.spoken);
      expect(expandable.executed).toEqual(legacy.executed);
      // Static geometry on the expandable runtime: the base sheet, seen from its top.
      expect(expandable.extents).toEqual([562.5]);
      expect(expandable.views).toEqual([0]);
      expect(new Set(expandable.events)).toEqual(new Set([0]));
      expect(legacy.extents).toEqual([undefined]);
    },
  );
});

describe('a legacy-format board on the two runtimes: the rows of the difference table', () => {
  const three = (measuredMs?: number): Action[] => [
    legacyText('d1', 40),
    legacyText('d2', 140),
    legacyText('d3', 240),
    speech('s1', 'c1', measuredMs),
    speech('s2', 'c2'),
  ];
  const at = (r: Run): (number | undefined)[] => ['d1', 'd2', 'd3'].map((id) => r.at(id));

  it.each(both)('entry 0 lands at the cue (%s)', async (runtime) => {
    const r = run(three(), { c1: { mediaMs: 3000, start: 500 } }, { runtime });
    r.engine.start();
    await settle();
    expect(r.at('d1')).toBe(0);
    expect(r.elementIds()).toEqual(['d1']);
  });

  it.each(both)(
    'offsets of later entries: i × 900 ms for a step of four or fewer (%s)',
    async (runtime) => {
      // A 450 ms estimate does not shorten a legacy-format step of three.
      const r = run(three(450), { c1: { mediaMs: 3000 } }, { runtime });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(2000);
      expect(at(r)).toEqual([0, 900, 1800]);
    },
  );

  it('a step of five, which only a manual edit can store, follows the long-step rule on the expandable runtime', async () => {
    const five = (): Action[] => [
      ...[1, 2, 3, 4, 5].map((n) => legacyText(`d${n}`, 40 + n * 60)),
      speech('s1', 'c1', 3000),
    ];
    const clips = { c1: { mediaMs: 6000, reportedMs: 0 } };
    const times = (r: Run) => [1, 2, 3, 4, 5].map((n) => r.at(`d${n}`));
    const legacy = run(five(), clips, { runtime: 'legacy' });
    legacy.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(times(legacy)).toEqual([0, 900, 1800, 2700, 3600]);
    close(legacy);
    // 3,000 ms: tail 900, factor 2,100 ÷ 3,600, the entries 525 ms apart.
    const expandable = run(five(), clips, { runtime: 'expandable' });
    expandable.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(times(expandable)).toEqual([0, 525, 1050, 1575, 2100]);
  });

  it('when later entries are armed, and a clip that has not started when an entry’s wall time comes', async () => {
    // The clip takes 1,200 ms to start.
    const clips = { c1: { mediaMs: 3000, start: 1200 } };
    const legacy = run(three(), clips, { runtime: 'legacy' });
    legacy.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    // Armed at the cue on the wall clock: the second drawing lands before the narration.
    expect(at(legacy)).toEqual([0, 900, 3000]);
    close(legacy);
    const expandable = run(three(), clips, { runtime: 'expandable' });
    expandable.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    // Armed at clock start: each entry waits for the clip.
    expect(at(expandable)).toEqual([0, 2100, 3000]);
  });

  it.each(both)(
    'the clip stalls: the drawing is held until the clip reaches it (%s)',
    async (runtime) => {
      const r = run(three(), { c1: { mediaMs: 3000 } }, { runtime });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(300);
      r.audio.stall(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect(at(r)).toEqual([0, undefined, undefined]);
      r.audio.stall(false);
      await vi.advanceTimersByTimeAsync(3000);
      // The clip stood at 300 from wall 300 to 3,300: 880 (the 20 ms tolerance of a
      // legacy-format step) is reached 580 ms later, 1,780 after 1,480.
      expect(at(r)[1]).toBeGreaterThanOrEqual(3880);
      expect(at(r)[1]).toBeLessThanOrEqual(3900);
      expect(at(r)[2]).toBeGreaterThanOrEqual(4780);
      expect(at(r)[2]).toBeLessThanOrEqual(4800);
    },
  );

  it('browser speech: counted from the cue on the legacy runtime, from the speech’s own start on the expandable', async () => {
    const settings = useSettingsStore.getState();
    useSettingsStore.setState({
      ttsEnabled: true,
      ttsProviderId: 'browser-native-tts',
      ttsProvidersConfig: {
        ...settings.ttsProvidersConfig,
        'browser-native-tts': { enabled: true },
      },
    } as never);
    const scene = (): Action[] => [
      legacyText('d1', 40),
      legacyText('d2', 140),
      act('s1', 'speech', { text: 'One sentence only.' }),
      speech('s2'),
    ];
    const times: Record<string, (number | undefined)[]> = {};
    for (const runtime of both) {
      const browser = installBrowserSpeech();
      const r = run(scene(), {}, { runtime });
      r.engine.start();
      await settle();
      await vi.advanceTimersByTimeAsync(2000); // the browser has not spoken yet
      browser.current().onstart?.(); // it speaks at 2,000
      await vi.advanceTimersByTimeAsync(2000);
      times[runtime] = [r.at('d1'), r.at('d2')];
      close(r);
      browser.uninstall();
    }
    expect(times.legacy).toEqual([0, 900]);
    expect(times.expandable).toEqual([0, 2900]);
  });

  it('the reading timer is stopped while paused on both; the expandable runtime counts it from its own start', async () => {
    for (const runtime of both) {
      const r = run(three(), { c1: { mediaMs: 3000, start: 'refused' } }, { runtime });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(500);
      r.engine.pause();
      await vi.advanceTimersByTimeAsync(2000);
      r.engine.resume();
      await vi.advanceTimersByTimeAsync(2000);
      expect(at(r), runtime).toEqual([0, 2900, 3800]);
      close(r);
    }
  });

  it('a timer that fires out of turn: the head of the queue on the legacy runtime, earlier entries first on the expandable', async () => {
    // The clip stalls at 50 ms, so both waiting drawings are armed again and again. At
    // 3,500 it jumps to 2,000: the next timer to fire is the third drawing's, at 3,550.
    const clips = { c1: { mediaMs: 6000 } };
    const stall = async (r: Run) => {
      r.engine.start();
      await vi.advanceTimersByTimeAsync(50);
      r.audio.stall(true);
      await vi.advanceTimersByTimeAsync(3450);
      r.audio.seek(2000);
      r.audio.stall(false);
      await vi.advanceTimersByTimeAsync(2000);
    };
    const legacy = run(three(), clips, { runtime: 'legacy' });
    await stall(legacy);
    // That timer lands the head of the queue only; the third drawing waits for the
    // second drawing's own timer.
    expect(at(legacy)).toEqual([0, 3550, 4300]);
    close(legacy);
    const expandable = run(three(), clips, { runtime: 'expandable' });
    await stall(expandable);
    expect(at(expandable)).toEqual([0, 3550, 3550]);
    expect(expandable.order()).toEqual(['d1', 'd2', 'd3']);
  });

  it('the sentence end: the rest lands at once on both; only the expandable runtime settles a forming element', async () => {
    const formed = (): Action[] => [
      act('f', 'wb_draw_latex', {
        elementId: 'f',
        latex: 'y = 3(0) + 8 = 8',
        x: 60,
        y: 40,
        formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 5000 },
      }),
      legacyText('d2', 200),
      speech('s1', 'c1', 20000),
      speech('s2', 'c2'),
    ];
    const settles: Record<string, number> = {};
    for (const runtime of both) {
      // The clip is far shorter than the step: the second drawing is flushed at its end.
      const r = run(formed(), { c1: { mediaMs: 1000 }, c2: { mediaMs: 1000 } }, { runtime });
      r.engine.start();
      await vi.advanceTimersByTimeAsync(900);
      const before = r.record()!.settle;
      await vi.advanceTimersByTimeAsync(200);
      expect(r.at('d2'), runtime).toBe(1000);
      settles[runtime] = r.record()!.settle - before;
      close(r);
    }
    expect(settles).toEqual({ legacy: 0, expandable: 1 });
  });

  it('a pause during the load of a clip: by the wall clock after resume on the legacy runtime; the expandable runtime waits for the clip', async () => {
    const clips = { c1: { mediaMs: 6000, start: 600 } };
    const paused = async (r: Run) => {
      r.engine.start();
      await vi.advanceTimersByTimeAsync(200);
      r.engine.pause();
      await vi.advanceTimersByTimeAsync(500);
      r.audio.stall(true); // the clip started at 600 and stands at 100
      await vi.advanceTimersByTimeAsync(300);
      r.engine.resume(); // wall 1,000
      await vi.advanceTimersByTimeAsync(3000);
    };
    const legacy = run(three(), clips, { runtime: 'legacy' });
    await paused(legacy);
    // 700 and 1,600 ms of wall time were left when it paused.
    expect(at(legacy)).toEqual([0, 1700, 2600]);
    close(legacy);
    const expandable = run(three(), clips, { runtime: 'expandable' });
    await paused(expandable);
    expect(at(expandable)).toEqual([0, undefined, undefined]);
    expandable.audio.stall(false); // wall 4,000, the clip at 100
    await vi.advanceTimersByTimeAsync(3000);
    // The clip reaches 900 at wall 4,800 and 1,800 at wall 5,700.
    expect(at(expandable)).toEqual([0, 4800, 5700]);
  });

  it('a seek to a sentence: its step already drawn on the legacy runtime; the board of the step’s start on the expandable', async () => {
    const boards: Record<string, string[]> = {};
    const positions: Record<string, number> = {};
    for (const runtime of both) {
      const r = run([legacyText('d0', 40), speech('s0'), ...three()], {}, { runtime });
      expect(await r.engine.jumpToAction(5, { autoplay: false })).toBe(true);
      boards[runtime] = r.elementIds();
      positions[runtime] = r.engine.getSnapshot().actionIndex;
      close(r);
    }
    expect(boards).toEqual({ legacy: ['d0', 'd1', 'd2', 'd3'], expandable: ['d0'] });
    // The reported position is the sentence on both.
    expect(positions).toEqual({ legacy: 5, expandable: 5 });
  });

  it('while a seek rebuilds the board: written action by action on the legacy runtime; one publication on the expandable', async () => {
    const writes: Record<string, number> = {};
    for (const runtime of both) {
      const r = run(
        [
          legacyText('d0', 40),
          legacyText('d1', 140),
          speech('s0'),
          legacyText('d2', 240),
          speech('s1'),
          speech('s2'),
        ],
        {},
        { runtime },
      );
      expect(await r.engine.jumpToAction(5, { autoplay: false })).toBe(true);
      writes[runtime] = r.writes.filter((write) => write !== null).length;
      expect(r.elementIds()).toEqual(['d0', 'd1', 'd2']);
      close(r);
    }
    // The open and each of the three drawings on the legacy runtime.
    expect(writes).toEqual({ legacy: 4, expandable: 1 });
  });

  it('manual pan and zoom: always available on the legacy runtime; while not playing on the expandable', async () => {
    const legacy = run(three(), { c1: { mediaMs: 3000 } }, { runtime: 'legacy' });
    legacy.engine.start();
    await settle();
    // The legacy record has no flag: its canvas never gates the viewer.
    expect(legacy.record()).not.toHaveProperty('navigable');
    close(legacy);
    const expandable = run(three(), { c1: { mediaMs: 3000 } }, { runtime: 'expandable' });
    expandable.engine.start();
    await settle();
    expect(expandable.record()!.navigable).toBe(false);
    expandable.engine.pause();
    expect(expandable.record()!.navigable).toBe(true);
  });
});
