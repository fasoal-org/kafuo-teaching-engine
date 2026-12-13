// @vitest-environment jsdom

/**
 * The lecture epoch on every release path (whiteboard plan §4.11 A, "Release and denial";
 * part E, "A release cannot be overtaken by an old timer").
 *
 * The real `useAttemptRelease` hook reads a held scene again over a fake network, and a
 * real `PlaybackEngine` on the expandable runtime is the player it hands the released
 * scene to. For the entry re-read, the show-solution re-read, the deferred re-read, the
 * taken re-read and the late re-read, the test records the epoch at each step and requires
 * that it was raised before the store swap, whether the engine adopts or refuses.
 *
 * A re-read that is refused (401, 403, 404) swaps nothing and raises the epoch at once. A
 * re-read that fails (a server error, the network) and one whose scene is still held
 * change nothing. On the legacy runtime none of this raises anything.
 *
 * The hook is wired as the chrome root wires it (`components/edit/PlaybackChromeRoot.tsx`):
 * `onReleased` hands the scene to `engine.adoptScene` (`:429-442`); a taken re-read is
 * adopted and then committed (`:505-522`). That the chrome root itself calls the engine
 * before every swap is the subject of
 * `tests/components/gtp11-d3review-m1-release-after-activity.test.ts`.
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
import type { RemoteActivityGrade } from '@/lib/playback/attempt-hold';
import {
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

const marker = {
  state: 'held',
  activityId: 'independent_attempt:scene-1',
  activityClass: 'independent_attempt',
  itemsCard: null,
  releaseEvents: ['verified_attempt', 'show_solution'],
};
/** The held list carries no board action; the released one adds the solution's board. */
const heldActions = (): Action[] => [speech('s0'), speech('s1')];
const solution = (): Action[] => [action('open', 'wb_open'), text(5, 40), speech('s2')];

// ==================== The network ====================

type Reply = 'released' | 'held' | 'network' | number | Promise<'released'>;
const net = { replies: [] as Reply[], reads: 0, posts: 0 };
let heldScene: Scene;
let releasedScene: Scene;

const reply = (status: number, body: unknown): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

async function fakeFetch(_url: string, init?: { method?: string }): Promise<Response> {
  if (init?.method === 'POST') {
    net.posts += 1;
    return reply(200, {});
  }
  net.reads += 1;
  let next = net.replies.shift() ?? 'held';
  if (next instanceof Promise) next = await next;
  if (next === 'network') throw new TypeError('the network failed');
  if (typeof next === 'number') return reply(next, { error: { code: 'refused' } });
  return reply(200, next === 'released' ? releasedScene : heldScene);
}

// ==================== The player and the hook ====================

/** What happened, in order, with the lecture epoch at each step. */
let steps: [string, number][] = [];
let state: AttemptReleaseState;
let root: Root | null = null;
let r: Run;
let unsubscribe = () => {};

const keep = (next: AttemptReleaseState): void => {
  state = next;
};

function Probe({
  scene,
  options,
  onState,
}: {
  scene: Scene;
  options: AttemptReleaseOptions;
  onState: (state: AttemptReleaseState) => void;
}) {
  onState(useAttemptRelease('stage-1', scene, true, 'learner-1', options));
  return null;
}

/** As the chrome root's `adoptReleasedScene`: the running engine is handed the scene. */
function adopt(released: Scene): boolean {
  steps.push(['the engine is handed the scene', lectureBoardEpoch()]);
  const adopted = r.engine.adoptScene(released);
  steps.push([adopted ? 'the engine adopted' : 'the engine refused', lectureBoardEpoch()]);
  return adopted;
}

async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** The epoch once the engine plays: before any re-read of the test. */
let epochAtStart = 0;

async function mount(
  options: AttemptReleaseOptions = {},
  runtime: 'expandable' | 'legacy' = 'expandable',
): Promise<void> {
  r = runScene(heldActions(), {}, { runtime });
  heldScene = { ...r.scene, attemptBoundary: marker } as unknown as Scene;
  releasedScene = { ...r.scene, actions: [...r.scene.actions!, ...solution()] } as Scene;
  useStageStore.setState({ scenes: [heldScene] });
  unsubscribe = useStageStore.subscribe((now, before) => {
    if (now.scenes !== before.scenes) steps.push(['the store is swapped', lectureBoardEpoch()]);
  });
  r.engine.start(); // a board lifetime of the runtime is driven from here
  epochAtStart = lectureBoardEpoch();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await enter(options);
}

/** The learner enters the held scene: the hook is mounted, and reads the scene again once. */
async function enter(options: AttemptReleaseOptions, key = 'first'): Promise<void> {
  await act(async () => {
    root!.render(
      createElement(Probe, {
        key,
        scene: heldScene,
        options: { onReleased: adopt, ...options },
        onState: keep,
      }),
    );
  });
  await flush();
}

const verified = { recorded: true, status: 'correct' } as unknown as RemoteActivityGrade;
const swapped = (): boolean => useStageStore.getState().scenes[0] === releasedScene;

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  net.replies = [];
  net.reads = 0;
  net.posts = 0;
  steps = [];
  vi.stubGlobal('fetch', fakeFetch);
});
afterEach(async () => {
  unsubscribe();
  if (root) await act(async () => root!.unmount());
  root = null;
  r.dispose();
  endLectureBoard();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Each release path: what must have been read before it, and how the test takes it. */
const PATHS: [string, Reply[], AttemptReleaseOptions, () => Promise<void>][] = [
  ['the entry re-read', [], {}, async () => {}],
  [
    'the show-solution re-read',
    ['held'],
    {},
    async () => {
      await act(async () => {
        await state.showSolution();
      });
    },
  ],
  [
    'the deferred re-read',
    ['held'],
    {},
    async () => {
      await act(async () => {
        await state.afterOutcome('scene-1', verified, 'act-proof');
      });
      await flush();
    },
  ],
  [
    'the taken re-read',
    ['held'],
    { activityOpen: true },
    async () => {
      await act(async () => {
        await state.afterOutcome('scene-1', verified, 'act-proof');
      });
      // The panel's Done: the pending re-read is taken, adopted, then committed.
      const read = state.takeRelease('scene-1');
      expect(read).not.toBeNull();
      const released = await read!;
      if (released) {
        adopt(released);
        state.commitRelease(released);
      }
    },
  ],
  [
    'the late re-read',
    ['held'],
    { activityOpen: true },
    async () => {
      await act(async () => {
        await state.afterOutcome('scene-1', verified, 'act-proof');
      });
      // The caller stopped waiting: the re-read is released late, by the hook itself.
      const read = state.takeRelease('scene-1')!;
      state.releaseLate(read);
      await flush();
    },
  ],
];

describe.each(PATHS)('%s', (_name, before, options, take) => {
  it('the epoch is raised before the store is swapped, when the engine adopts in place', async () => {
    net.replies = [...before, 'released'];
    await mount(options);
    // A re-read that came back held changed nothing.
    if (before.length > 0) {
      expect(steps).toEqual([]);
      expect(lectureBoardEpoch()).toBe(epochAtStart);
    }
    const base = epochAtStart;
    await take();
    await flush();
    expect(steps).toEqual([
      ['the engine is handed the scene', base],
      ['the engine adopted', base + 1],
      ['the store is swapped', base + 1],
    ]);
    expect(swapped()).toBe(true);
    // The lesson is the engine's own: playing, at its position, and it plays on into the
    // released actions, whose board it owns under the new epoch.
    expect(r.engine.getMode()).toBe('playing');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4600);
    });
    expect(r.record()!.owner).toMatchObject({ epoch: base + 1 });
    expect(r.elementIds()).toEqual(['wb_5']);
  });

  it('the epoch is raised before the store is swapped, when the engine refuses', async () => {
    net.replies = ['held'];
    await mount(options);
    expect(steps).toEqual([]);
    // A live question: the engine adopts nothing in place.
    r.engine.handleUserInterrupt('why?');
    const base = lectureBoardEpoch();
    net.replies = ['released'];
    if (before.length === 0) {
      // The entry re-read: the learner enters the scene anew.
      await enter(options, 'again');
    } else {
      await take();
      await flush();
    }
    expect(steps).toEqual([
      ['the engine is handed the scene', base],
      ['the engine refused', base + 1],
      ['the store is swapped', base + 1],
    ]);
  });
});

describe('a re-read that delivers nothing', () => {
  it.each([401, 403, 404])(
    'refused with %s: nothing is swapped, and the epoch is raised at once',
    async (status) => {
      net.replies = ['held'];
      await mount();
      const epoch = lectureBoardEpoch();
      net.replies = [status];
      await act(async () => {
        await state.showSolution();
      });
      expect(net.reads).toBe(2);
      expect(steps).toEqual([]);
      expect(swapped()).toBe(false);
      expect(lectureBoardEpoch()).toBe(epoch + 1);
      // The lesson goes on with the held list.
      expect(r.engine.getMode()).toBe('playing');
    },
  );

  it.each([401, 403, 404])(
    'a re-read of another scene refused with %s changes nothing for the scene that plays',
    async (status) => {
      // The entry re-read of a held scene X is not awaited. Its answer arrives after the
      // learner has moved on: the engine that plays is another scene's.
      net.replies = ['held'];
      await mount();
      const epoch = lectureBoardEpoch();
      heldScene = { ...heldScene, id: 'scene-x' } as Scene;
      net.replies = [status];
      await enter({}, 'scene-x');
      expect(net.reads).toBe(2);
      expect(lectureBoardEpoch()).toBe(epoch);
      expect(steps).toEqual([]);
      // The scene that plays is not touched: its lecture goes on.
      expect(r.engine.getMode()).toBe('playing');
    },
  );

  it.each([
    ['a server error', 500 as Reply],
    ['a gateway error', 503 as Reply],
    ['a conflict', 409 as Reply],
    ['a network failure', 'network' as Reply],
    ['a scene that is still held', 'held' as Reply],
  ])('%s: nothing is swapped and the epoch is as it was', async (_name, answer) => {
    net.replies = ['held'];
    await mount();
    const epoch = lectureBoardEpoch();
    net.replies = [answer];
    await act(async () => {
      await state.showSolution();
    });
    expect(net.reads).toBe(2);
    expect(steps).toEqual([]);
    expect(swapped()).toBe(false);
    expect(lectureBoardEpoch()).toBe(epoch);
  });

  it('every path reads through the same function: the entry, the deferred and the taken re-read refused', async () => {
    // The entry re-read is refused at the mount.
    net.replies = [403];
    await mount({ activityOpen: true });
    const afterEntry = lectureBoardEpoch();
    expect(net.reads).toBe(1);
    expect(afterEntry).toBe(epochAtStart + 1);
    // A taken re-read is refused.
    net.replies = [404];
    await act(async () => {
      await state.afterOutcome('scene-1', verified, 'act-proof');
    });
    expect(await state.takeRelease('scene-1')).toBeNull();
    expect(lectureBoardEpoch()).toBe(afterEntry + 1);
    expect(steps).toEqual([]);
    expect(swapped()).toBe(false);
  });
});

describe('on the legacy runtime', () => {
  it('a release leaves the epoch as it is, adopted in place as today', async () => {
    net.replies = ['held', 'released'];
    await mount({}, 'legacy');
    const epoch = lectureBoardEpoch();
    await act(async () => {
      await state.showSolution();
    });
    expect(steps).toEqual([
      ['the engine is handed the scene', epoch],
      ['the engine adopted', epoch],
      ['the store is swapped', epoch],
    ]);
  });

  it.each([401, 403, 404])(
    'a re-read refused with %s leaves the epoch as it is',
    async (status) => {
      net.replies = ['held'];
      await mount({}, 'legacy');
      const epoch = lectureBoardEpoch();
      net.replies = [status];
      await act(async () => {
        await state.showSolution();
      });
      expect(net.reads).toBe(2);
      expect(lectureBoardEpoch()).toBe(epoch);
      expect(swapped()).toBe(false);
    },
  );
});
