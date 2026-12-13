// @vitest-environment jsdom

/**
 * Vertical expandable whiteboard, plan §4.10 and §4.14: the release re-read and the player
 * runtime selection of a Staff Preview session.
 *
 * 1. The PAIR. The server answers the re-read of a released scene with the runtime header
 *    exactly when that read may carry the lecture board. What the response selected travels
 *    with the scene it delivered and is recorded only when that scene is swapped into the
 *    store: for the Stage on screen, the scene on screen, and a read no newer read of the
 *    Stage has overtaken. A header records the selection; no header clears it. A scene that
 *    is still held, and a re-read that failed, change nothing.
 * 2. AT ONCE. A refused re-read, a refused document read of the Stage on screen and a scope
 *    change raise the lecture epoch immediately, so the expandable board that is shown takes
 *    no more writes, and the selection is cleared, so the next board lifetime is legacy. On
 *    the legacy runtime none of it raises anything.
 *
 * The real `useAttemptRelease` hook over a fake network, the real session signal, and a
 * real `PlaybackEngine` and `ActionEngine` whose runtime provider reads that signal, as the
 * player builds them (`components/edit/PlaybackChromeRoot.tsx`).
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/store', async () => {
  const { create } = await import('zustand');
  const store = create<Record<string, unknown>>()(() => ({
    stage: { id: 'stage-1' },
    scenes: [],
    currentSceneId: 'scene-1',
  }));
  return { useStageStore: Object.assign(store, { use: { stage: () => null } }) };
});
vi.mock('@/lib/edit/slide-schema', () => ({ migrateScene: (scene: unknown) => scene }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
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

import { endLectureBoard, lectureBoardEpoch } from '@/lib/action/lecture-board';
import {
  noteLearnerChanged,
  refreshRuntimeSelection,
  retireLearnerIdentity,
  watchLearnerIdentity,
} from '@/lib/classroom/learner-binding';
import {
  clearDocumentRuntimeRead,
  lectureBoardRuntimeFor,
  noteStageOwnership,
  resetStageOwnershipSignals,
} from '@/lib/classroom/stage-ownership-signal';
import { lectureBoardRuntimeAwareFetch } from '@/lib/persistence/lecture-board-runtime-fetch';
import type { RemoteActivityGrade } from '@/lib/playback/attempt-hold';
import {
  readReleasedScene,
  useAttemptRelease,
  type AttemptReleaseOptions,
  type AttemptReleaseState,
} from '@/lib/playback/use-attempt-release';
import { useStageStore } from '@/lib/store';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';

import {
  act as action,
  runScene,
  speech,
  text,
  type Run,
} from '../playback/expandable-board-harness';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const HEADER = 'x-kafuo-lecture-board-runtime';
const STAGE = 'stage-1';
const OTHER_STAGE = 'stage-2';

/** The readable companion cookie of a handoff: all a page can see of its grant session. */
function session(key: string | null): void {
  document.cookie = key
    ? `teaching_package_learner_key=${encodeURIComponent(key)}; path=/`
    : 'teaching_package_learner_key=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

const store = useStageStore as unknown as {
  getState: () => { scenes: Scene[] };
  setState: (state: Record<string, unknown>) => void;
};

// ==================== The network ====================

/** How the re-read of the scene is answered. */
type Reply =
  | { scene: 'released' | 'held'; header: boolean; bare?: boolean }
  | number
  | 'network'
  | Promise<{ scene: 'released' | 'held'; header: boolean }>;
const RELEASED_WITH_BOARD = { scene: 'released', header: true } as const;
const RELEASED_NO_HEADER = { scene: 'released', header: false } as const;
const HELD = { scene: 'held', header: true } as const;

const net = {
  replies: [] as Reply[],
  reads: 0,
  /** How stage-meta answers, when a test expects it to be asked. */
  meta: null as Promise<Response> | null,
  metaAsked: 0,
};
let heldScene: Scene;
let releasedScene: Scene;

async function fakeFetch(url: string, init?: { method?: string }): Promise<Response> {
  if (init?.method === 'POST') return Response.json({});
  if (url.startsWith('/api/stage-meta/')) {
    net.metaAsked += 1;
    if (!net.meta) throw new TypeError('stage-meta was not expected to be asked');
    return net.meta;
  }
  net.reads += 1;
  let next = net.replies.shift() ?? HELD;
  if (next instanceof Promise) next = await next;
  if (next === 'network') throw new TypeError('the network failed');
  if (typeof next === 'number') {
    // A refusal never selects, even if a header were on it.
    return Response.json(
      { error: { code: 'refused' } },
      { status: next, headers: { [HEADER]: 'expandable' } },
    );
  }
  const body = next.scene === 'released' ? releasedScene : heldScene;
  if ('bare' in next && next.bare) {
    // A response whose headers cannot be read (a test double of an older shape).
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }
  return Response.json(body, { headers: next.header ? { [HEADER]: 'expandable' } : {} });
}

/** A document read of `stageId` through the store's `fetch`, as the server answered it. */
async function documentRead(
  runtime: 'expandable' | null,
  status = 200,
  stageId = STAGE,
): Promise<void> {
  const response = Response.json(
    {},
    { status, headers: runtime === null ? {} : { [HEADER]: runtime } },
  );
  await lectureBoardRuntimeAwareFetch((async () => response) as typeof fetch)(
    `/api/persistence/documents/${stageId}`,
  );
}

// ==================== The player and the hook ====================

const marker = {
  state: 'held',
  activityId: 'independent_attempt:scene-1',
  activityClass: 'independent_attempt',
  itemsCard: null,
  releaseEvents: ['verified_attempt', 'show_solution'],
};
const heldActions = (): Action[] => [speech('s0'), speech('s1')];
const solution = (): Action[] => [action('open', 'wb_open'), text(5, 40), speech('s2')];
/** A slide that is not held: three steps, each a drawing and its sentence. */
const lesson = (): Action[] => [
  text(1, 40),
  speech('s0'),
  text(2, 140),
  speech('s1'),
  text(3, 240),
  speech('s2'),
];

let state: AttemptReleaseState;
let root: Root | null = null;
let r: Run;

function Probe({
  scene,
  options,
  onState,
}: {
  scene: Scene;
  options: AttemptReleaseOptions;
  onState: (state: AttemptReleaseState) => void;
}) {
  onState(useAttemptRelease(STAGE, scene, true, 'learner-1', options));
  return null;
}

async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** The two engines of the player: their one provider reads the session's selection. */
function play(actions: Action[]): Run {
  const run = runScene(actions);
  const provider = () => lectureBoardRuntimeFor(STAGE);
  run.provider.mockImplementation(provider);
  run.actionProvider.mockImplementation(provider);
  return run;
}

/**
 * The learner enters `scene` (the held scene unless said): the one hook of the player sees
 * it, and reads a held scene again once.
 */
async function enter(options: AttemptReleaseOptions = {}, scene: Scene = heldScene): Promise<void> {
  await act(async () => {
    root!.render(
      createElement(Probe, {
        scene,
        options: {
          onReleased: (released: Scene) => void r.engine.adoptScene(released),
          ...options,
        },
        onState: (next: AttemptReleaseState) => {
          state = next;
        },
      }),
    );
  });
  await flush();
}

/**
 * A Staff Preview session on a held scene. `selected`: what the session's document read
 * selected. The entry re-read answers "still held".
 */
async function mount(
  selected: 'expandable' | null,
  options: AttemptReleaseOptions = {},
): Promise<void> {
  await documentRead(selected);
  r = play(heldActions());
  heldScene = { ...r.scene, attemptBoundary: marker } as unknown as Scene;
  releasedScene = { ...r.scene, actions: [...r.scene.actions!, ...solution()] } as Scene;
  store.setState({ stage: { id: STAGE }, scenes: [heldScene], currentSceneId: 'scene-1' });
  r.engine.start();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await enter(options);
}

const showSolution = () =>
  act(async () => {
    await state.showSolution();
  });
/**
 * The released scene is in the store. By content: the network delivers a copy, and the
 * released scene is the one with no hold marker and with the solution's actions.
 */
const swapped = (): boolean => {
  const [scene] = store.getState().scenes;
  return !('attemptBoundary' in scene) && scene.actions?.length === releasedScene.actions?.length;
};
const verified = { recorded: true, status: 'correct' } as unknown as RemoteActivityGrade;

beforeEach(() => {
  vi.useFakeTimers();
  resetStageOwnershipSignals();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  net.replies = [];
  net.reads = 0;
  net.meta = null;
  net.metaAsked = 0;
  localStorage.clear();
  session('tp:session-a');
  vi.stubGlobal('fetch', fakeFetch);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  r?.dispose();
  endLectureBoard();
  resetStageOwnershipSignals();
  session(null);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the pair: a released scene and what its own read selected', () => {
  it('a released scene with the header records the selection, with the swap', async () => {
    await mount(null);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    net.replies = [RELEASED_WITH_BOARD];
    await showSolution();
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a Staff Preview session (its document read selected): the released board is drawn on the expandable runtime, in the lifetime of the adoption itself', async () => {
    await mount('expandable');
    net.replies = [RELEASED_WITH_BOARD];
    await showSolution();
    expect(swapped()).toBe(true);
    // The player adopted the scene in place and plays on, into the released actions.
    expect(r.engine.getMode()).toBe('playing');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4600);
    });
    expect(r.elementIds()).toEqual(['wb_5']);
    expect(r.record()!.runtime).toBe('expandable');
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('the pair’s selection applies from the NEXT lifetime: the adoption’s own lifetime keeps the runtime the session had', async () => {
    await mount(null);
    net.replies = [RELEASED_WITH_BOARD];
    await showSolution();
    expect(swapped()).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4600);
    });
    // The player adopts the scene before the store swap, so this lifetime began on legacy.
    expect(r.elementIds()).toEqual(['wb_5']);
    expect(r.record()).not.toHaveProperty('runtime');
    // What the released scene's own read selected is recorded for the lifetimes after it.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a released scene without the header clears it: the next lifetime is legacy', async () => {
    await mount('expandable');
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    net.replies = [RELEASED_NO_HEADER];
    await showSolution();
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The next board lifetime of the player is on the legacy runtime.
    r.engine.stop();
    r.engine.start();
    await flush();
    expect(r.provider.mock.results.at(-1)!.value).toBe('legacy');
  });

  it.each([
    ['with the header', { scene: 'held', header: true } as const],
    ['without the header', { scene: 'held', header: false } as const],
  ])('a scene that is still held (%s) changes nothing', async (_name, reply) => {
    for (const selected of ['expandable', null] as const) {
      resetStageOwnershipSignals();
      await mount(selected);
      const before = lectureBoardRuntimeFor(STAGE);
      const epoch = lectureBoardEpoch();
      net.replies = [reply];
      await showSolution();
      expect(swapped()).toBe(false);
      expect(lectureBoardRuntimeFor(STAGE)).toBe(before);
      expect(lectureBoardEpoch()).toBe(epoch);
      await act(async () => root!.unmount());
      root = null;
      r.dispose();
    }
  });

  it.each([
    ['a server error', 500 as Reply],
    ['a gateway error', 503 as Reply],
    ['a network failure', 'network' as Reply],
  ])('a re-read that fails (%s) changes nothing', async (_name, reply) => {
    await mount('expandable');
    const epoch = lectureBoardEpoch();
    net.replies = [reply];
    await showSolution();
    expect(swapped()).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardEpoch()).toBe(epoch);
  });

  it('a response whose headers cannot be read still releases its scene, and selects nothing', async () => {
    await mount('expandable');
    net.replies = [{ scene: 'released', header: true, bare: true }];
    await showSolution();
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('the re-read returns the scene exactly as before: the selection is beside it, not in it', async () => {
    await mount(null);
    net.replies = [RELEASED_WITH_BOARD];
    const read = await readReleasedScene(STAGE, 'scene-1');
    expect(read).toEqual(releasedScene);
    expect(JSON.stringify(read)).not.toContain('expandable');
    // Read, and not swapped: nothing is recorded.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });
});

describe('the pair is adopted only with its scene, for what is on screen, and not overtaken', () => {
  it('a newer document read of the Stage, started meanwhile, decides instead', async () => {
    await mount('expandable');
    let answer!: (reply: { scene: 'released'; header: boolean }) => void;
    net.replies = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    // The re-read starts, and is still in flight ...
    let done!: Promise<unknown>;
    await act(async () => {
      done = state.showSolution();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(net.reads).toBe(2); // the entry's re-read, and this one
    // ... when the session reads its document again, with no header.
    await documentRead(null);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The older re-read ends with the header: its scene is swapped, its selection is not taken.
    await act(async () => {
      answer({ scene: 'released', header: true });
      await done;
    });
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('another handoff was redeemed while the re-read was in flight: its selection is not taken', async () => {
    await mount(null);
    let answer!: (reply: { scene: 'released'; header: boolean }) => void;
    net.replies = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    let done!: Promise<unknown>;
    await act(async () => {
      done = state.showSolution();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(net.reads).toBe(2);
    // The browser's grant session is another one now; the answer is the earlier session's.
    session('tp:session-b');
    await act(async () => {
      answer({ scene: 'released', header: true });
      await done;
    });
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a scope change while the re-read was in flight: its selection is not taken', async () => {
    await mount('expandable');
    let answer!: (reply: { scene: 'released'; header: boolean }) => void;
    net.replies = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    let done!: Promise<unknown>;
    await act(async () => {
      done = state.showSolution();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(net.reads).toBe(2);
    // The learner of the page changed: every Stage's selection is cleared.
    clearDocumentRuntimeRead();
    await act(async () => {
      answer({ scene: 'released', header: true });
      await done;
    });
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('another Stage is on screen when the scene arrives: nothing is recorded for the Stage it was read for', async () => {
    await mount(null);
    let answer!: (reply: { scene: 'released'; header: boolean }) => void;
    net.replies = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    let done!: Promise<unknown>;
    await act(async () => {
      done = state.showSolution();
      await vi.advanceTimersByTimeAsync(0);
    });
    store.setState({ stage: { id: OTHER_STAGE } });
    await act(async () => {
      answer({ scene: 'released', header: true });
      await done;
    });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor(OTHER_STAGE)).toBe('legacy');
  });

  it('another scene is on screen when the scene arrives: nothing is recorded', async () => {
    await mount(null);
    let answer!: (reply: { scene: 'released'; header: boolean }) => void;
    net.replies = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    let done!: Promise<unknown>;
    await act(async () => {
      done = state.showSolution();
      await vi.advanceTimersByTimeAsync(0);
    });
    store.setState({ currentSceneId: 'scene-2' });
    await act(async () => {
      answer({ scene: 'released', header: true });
      await done;
    });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a taken re-read: recorded at the commit, not at the read; never committed, never recorded', async () => {
    await mount(null, { activityOpen: true });
    net.replies = [RELEASED_WITH_BOARD, RELEASED_WITH_BOARD];
    await act(async () => {
      await state.afterOutcome('scene-1', verified, 'act-proof');
    });
    const released = await state.takeRelease('scene-1')!;
    expect(released).toEqual(releasedScene);
    // The player has the scene and has not committed it: nothing is swapped or recorded yet.
    expect(swapped()).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    act(() => state.commitRelease(released!));
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a late re-read that was superseded (the scene was entered again) records nothing', async () => {
    await mount(null, { activityOpen: true });
    let answer!: (reply: { scene: 'released'; header: boolean }) => void;
    net.replies = [
      new Promise((resolve) => {
        answer = resolve;
      }),
    ];
    await act(async () => {
      await state.afterOutcome('scene-1', verified, 'act-proof');
    });
    const read = state.takeRelease('scene-1')!;
    state.releaseLate(read);
    // The scene is left and entered again before the re-read ends (the same player: the
    // hook's own entry count moves on, and the store still shows this scene).
    const elsewhere = { ...r.scene, id: 'scene-2' } as Scene;
    await enter({ activityOpen: true }, elsewhere);
    await enter({ activityOpen: true });
    await act(async () => {
      answer({ scene: 'released', header: true });
      await read;
    });
    await flush();
    expect(swapped()).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a late re-read that is still current is adopted with its selection', async () => {
    await mount(null, { activityOpen: true });
    net.replies = [RELEASED_WITH_BOARD];
    await act(async () => {
      await state.afterOutcome('scene-1', verified, 'act-proof');
    });
    const read = state.takeRelease('scene-1')!;
    state.releaseLate(read);
    await flush();
    expect(swapped()).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });
});

describe('a refusal or a scope change invalidates the expandable board that is shown, at once', () => {
  /** A Staff Preview session on a slide with a board; the first drawing has landed. */
  async function playing(selected: 'expandable' | null = 'expandable'): Promise<number> {
    await documentRead(selected);
    r = play(lesson());
    store.setState({ stage: { id: STAGE }, scenes: [r.scene], currentSceneId: 'scene-1' });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(r.record()?.runtime).toBe(selected === 'expandable' ? 'expandable' : undefined);
    return lectureBoardEpoch();
  }

  /** The lifetime in progress writes no more; the next one is on the legacy runtime. */
  async function expectInvalidated(epoch: number): Promise<void> {
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The lesson goes on; the board of this lifetime takes no more drawings.
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.engine.getMode()).toBe('playing');
    expect(r.elementIds()).toEqual(['wb_1']);
    // The next lifetime is on the legacy runtime, and draws as the legacy runtime does.
    r.engine.stop();
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(r.record()).not.toHaveProperty('runtime');
  }

  it('nothing happens: the same lifetime draws on (the control)', async () => {
    const epoch = await playing();
    await vi.advanceTimersByTimeAsync(2500);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.record()!.runtime).toBe('expandable');
  });

  it.each([401, 403, 404])('a re-read refused with %s', async (status) => {
    const epoch = await playing();
    net.replies = [status];
    expect(await readReleasedScene(STAGE, 'scene-1')).toBeNull();
    await expectInvalidated(epoch);
  });

  it.each([401, 403, 404])('a document read of this Stage refused with %s', async (status) => {
    const epoch = await playing();
    await documentRead(null, status);
    await expectInvalidated(epoch);
  });

  it('a refused re-read of ANOTHER scene does not invalidate the playing scene’s board: it only clears the Stage’s selection for the next lifetime', async () => {
    const epoch = await playing();
    net.replies = [403];
    expect(await readReleasedScene(STAGE, 'scene-9')).toBeNull();
    // The scene on screen is not the one that was refused: its board draws on.
    expect(lectureBoardEpoch()).toBe(epoch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.engine.getMode()).toBe('playing');
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.record()!.runtime).toBe('expandable');
    // The Stage keeps no selection: its next board lifetime is on the legacy runtime.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    r.engine.stop();
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.record()).not.toHaveProperty('runtime');
  });

  it('no scene is on screen: there is no board to stop, and the selection is cleared all the same', async () => {
    const epoch = await playing();
    store.setState({ currentSceneId: null });
    await documentRead(null, 403);
    retireLearnerIdentity();
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('another scene is on screen than the one the engine plays: the scene on screen is the one that is named', async () => {
    const epoch = await playing();
    store.setState({ currentSceneId: 'scene-2' });
    await documentRead(null, 403);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a scope change: the learner of the page changed (every Stage is cleared)', async () => {
    const epoch = await playing();
    retireLearnerIdentity();
    await expectInvalidated(epoch);
  });

  it('a scope change: stage-meta says the viewer holds this Stage no more', async () => {
    const epoch = await playing();
    await noteLearnerChanged(STAGE, (async () =>
      Response.json({ error: 'not_found' }, { status: 404 })) as typeof fetch);
    await expectInvalidated(epoch);
  });

  it('a scope change the page notices by itself: another handoff was redeemed in this browser', async () => {
    const epoch = await playing();
    const stop = watchLearnerIdentity();
    session('tp:session-b');
    window.dispatchEvent(new Event('focus'));
    stop();
    expect(net.metaAsked).toBe(0); // a Staff Preview Stage has no stage-meta selection to ask for
    await expectInvalidated(epoch);
  });

  // ---- An AUTHORING session: its selection is stage-meta's answer, its reads carry no header.

  const AUTHORING = { isOwner: true, learnerDelivery: false, learnerKey: null };

  /** An authoring session on a slide with a board; the first drawing has landed. */
  async function authoringPlaying(): Promise<number> {
    noteStageOwnership(STAGE, true, { ...AUTHORING, lectureBoardRuntime: 'expandable' });
    await documentRead(null);
    r = play(lesson());
    store.setState({ stage: { id: STAGE }, scenes: [r.scene], currentSceneId: 'scene-1' });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(r.record()?.runtime).toBe('expandable');
    return lectureBoardEpoch();
  }

  /**
   * Another tab redeems a handoff; this tab notices, and asks stage-meta again for the
   * Stage. Returns the call that hands over stage-meta's answer.
   */
  function redeemedElsewhere(): (response: Response) => void {
    let answer!: (response: Response) => void;
    net.meta = new Promise((resolve) => {
      answer = resolve;
    });
    const stop = watchLearnerIdentity();
    session('tp:session-b');
    window.dispatchEvent(new Event('focus'));
    stop();
    expect(net.metaAsked).toBe(1);
    return answer;
  }

  // Changed with the review of P7b (finding F1, ruled NARROW), labelled: this case said the
  // shown board was "invalidated at once". A redeem elsewhere in the browser is not a change
  // of an authoring Stage's scope; whether it changed is what stage-meta is asked.
  it('an authoring session, when another handoff is redeemed: the board on screen is not stopped; with no answer (pending, then a 503) the next lifetime is legacy', async () => {
    const epoch = await authoringPlaying();
    const answer = redeemedElsewhere(); // stage-meta has not answered
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The board that is shown goes on taking its drawings.
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.engine.getMode()).toBe('playing');
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.record()!.runtime).toBe('expandable');
    expect(lectureBoardEpoch()).toBe(epoch);

    // stage-meta fails to answer: nothing is stopped, and nobody knows how the Stage is held
    // now, so a lifetime that starts now is on the legacy runtime.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer(Response.json({ error: 'unavailable' }, { status: 503 }));
    await refreshRuntimeSelection(STAGE);
    warn.mockRestore();
    expect(net.metaAsked).toBe(1);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    r.engine.stop();
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.record()).not.toHaveProperty('runtime');
  });

  it.each([
    ['stage-meta then refuses (401)', () => Response.json({ error: 'no' }, { status: 401 })],
    ['stage-meta then answers 404', () => Response.json({ error: 'no' }, { status: 404 })],
    [
      'stage-meta would still select',
      () => Response.json({ ...AUTHORING, lectureBoardRuntime: 'expandable' }),
    ],
  ])(
    'a sign-out is certain: the shown board of an authoring Stage is stopped at once (%s)',
    async (_name, reply) => {
      const epoch = await authoringPlaying();
      let answer!: (response: Response) => void;
      net.meta = new Promise((resolve) => {
        answer = resolve;
      });
      const stop = watchLearnerIdentity();
      session(null); // the readable cookie is gone
      window.dispatchEvent(new Event('focus'));
      stop();
      // At once: stage-meta has been asked and has not answered.
      expect(net.metaAsked).toBe(1);
      expect(lectureBoardEpoch()).toBe(epoch + 1);
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
      await vi.advanceTimersByTimeAsync(2500);
      expect(r.engine.getMode()).toBe('playing');
      expect(r.elementIds()).toEqual(['wb_1']);

      // Whatever stage-meta says afterwards, the board that was stopped stays stopped.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      answer(reply());
      await refreshRuntimeSelection(STAGE);
      warn.mockRestore();
      expect(net.metaAsked).toBe(1);
      await vi.advanceTimersByTimeAsync(2500);
      expect(r.elementIds()).toEqual(['wb_1']);
    },
  );

  it('a sign-out: the next lifetime of an authoring Stage is legacy', async () => {
    await authoringPlaying();
    net.meta = Promise.resolve(Response.json({ error: 'no' }, { status: 401 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = watchLearnerIdentity();
    session(null);
    window.dispatchEvent(new Event('focus'));
    stop();
    await refreshRuntimeSelection(STAGE);
    warn.mockRestore();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    r.engine.stop();
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.elementIds()).toEqual(['wb_1']);
    expect(r.record()).not.toHaveProperty('runtime');
  });

  it('the answer keeps the selection: the board on screen is never stopped, and the next lifetime is expandable again', async () => {
    const epoch = await authoringPlaying();
    const answer = redeemedElsewhere();
    answer(Response.json({ ...AUTHORING, lectureBoardRuntime: 'expandable' }));
    await refreshRuntimeSelection(STAGE); // the watcher's own question, joined
    expect(net.metaAsked).toBe(1);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.engine.getMode()).toBe('playing');
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.record()!.runtime).toBe('expandable');
    expect(lectureBoardEpoch()).toBe(epoch);
    r.engine.stop();
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.record()?.runtime).toBe('expandable');
  });

  it.each([
    [
      'the Stage became a learner session',
      () => Response.json({ isOwner: false, learnerDelivery: true, learnerKey: 'tp:session-b' }),
    ],
    ['the answer no longer selects', () => Response.json(AUTHORING)],
    ['stage-meta answers 404', () => Response.json({ error: 'not_found' }, { status: 404 })],
  ])(
    'the answer drops the selection (%s): the board on screen is stopped at that moment',
    async (_name, reply) => {
      const epoch = await authoringPlaying();
      const answer = redeemedElsewhere();
      // The redeem alone stopped nothing.
      expect(lectureBoardEpoch()).toBe(epoch);
      answer(reply());
      await refreshRuntimeSelection(STAGE);
      expect(net.metaAsked).toBe(1);
      // The answer did: the change of this Stage's scope is known now.
      expect(lectureBoardEpoch()).toBe(epoch + 1);
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
      await vi.advanceTimersByTimeAsync(2500);
      expect(r.engine.getMode()).toBe('playing');
      expect(r.elementIds()).toEqual(['wb_1']);
      r.engine.stop();
      r.engine.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(r.record()).not.toHaveProperty('runtime');
    },
  );

  it('a refused document read of an authoring Stage still stops its board at once', async () => {
    const epoch = await authoringPlaying();
    await documentRead(null, 403);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.elementIds()).toEqual(['wb_1']);
  });

  it('a document read without the header is not a refusal: this lifetime draws on, the next is legacy', async () => {
    const epoch = await playing();
    await documentRead(null);
    expect(lectureBoardEpoch()).toBe(epoch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.record()!.runtime).toBe('expandable');
    r.engine.stop();
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(r.record()).not.toHaveProperty('runtime');
  });

  it.each([500, 503])('a document read that fails with %s raises nothing', async (status) => {
    const epoch = await playing();
    await documentRead(null, status);
    expect(lectureBoardEpoch()).toBe(epoch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
  });

  it('what happens to another Stage raises nothing here', async () => {
    const epoch = await playing();
    await documentRead('expandable', 200, OTHER_STAGE);
    await documentRead(null, 403, OTHER_STAGE);
    clearDocumentRuntimeRead(OTHER_STAGE);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
  });

  it('on the legacy runtime none of it raises anything, and the board draws on', async () => {
    const epoch = await playing(null);
    net.replies = [403];
    expect(await readReleasedScene(STAGE, 'scene-1')).toBeNull();
    await documentRead(null, 404);
    clearDocumentRuntimeRead();
    clearDocumentRuntimeRead(STAGE);
    expect(lectureBoardEpoch()).toBe(epoch);
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2']);
    expect(r.record()).not.toHaveProperty('runtime');
  });
});
