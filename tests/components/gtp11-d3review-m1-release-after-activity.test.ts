// @vitest-environment jsdom
/**
 * GTP fix-plan V1.1 D3-review M1 (6 Dec 2026): a recorded verified attempt in a held scene
 * no longer swaps the released scene in while the activity panel is open (the swap rebuilt
 * the playback engine, whose stop ended the activity: the verdict, feedback and help ladder
 * vanished). The re-read waits until the activity ends (Done), then swaps; the rebuilt
 * engine resumes at the next speech after the proof activity in the released scene, mapped
 * by action id (the held projection keeps every action id). Mounts the real
 * PlaybackChromeRoot and the real useAttemptRelease; the engine is a stub.
 *
 * GTP fix-plan V1.1 D3-review-2 (6 Dec 2026; changed expectation, labelled): the released
 * scene is no longer swapped in by REBUILDING the engine (was: a second engine resuming at
 * `{ index: 2, autoplay: false }`). Done holds the lecture on the activity, the re-read
 * settles, the SAME engine adopts the released scene in place (`adoptScene`), then the
 * activity completes and the lecture plays on into the solution in its own play state; no
 * scene switch ends the live session. The real engine's adoption is covered by
 * `tests/playback/gtp11-d3review2-adopt-scene.test.ts`.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface EngineStub {
  options: Record<string, (...args: unknown[]) => void>;
  activity: string | null;
  jumps: Array<{ index: number; autoplay?: boolean }>;
}

const mocks = vi.hoisted(() => ({
  engines: [] as EngineStub[],
  panelProps: null as Record<string, unknown> | null,
  record: null as unknown as (input: Record<string, unknown>) => Promise<unknown>,
  /** The engine calls, in order (D3-review-2). */
  log: [] as string[],
  mode: 'playing' as 'playing' | 'paused' | 'live' | 'idle',
  adoptRefuses: false,
  /** The stage outbox flush (D3-review-2 item 3). */
  flush: (async () => undefined) as (stageId: string, send: unknown) => Promise<unknown>,
  endActiveSession: null as unknown as import('vitest').Mock<(...args: unknown[]) => unknown>,
}));

const marker = {
  state: 'held',
  activityId: 'independent_attempt:scene-held',
  activityClass: 'independent_attempt',
  itemsCard: null,
  releaseEvents: ['verified_attempt'],
};
const proof = {
  id: 'act-proof',
  type: 'activity',
  title: 'Try',
  pattern: 'open_response',
  prompt: 'Solve',
};
const heldScene = {
  id: 'scene-held',
  stageId: 'stage-1',
  title: 'Held',
  order: 0,
  type: 'slide',
  actions: [{ id: 'sp-1', type: 'speech', text: 'Try this one.' }, proof],
  content: { type: 'slide', canvas: { elements: [] } },
  attemptBoundary: marker,
};
const releasedScene = {
  ...heldScene,
  attemptBoundary: undefined,
  actions: [
    { id: 'sp-1', type: 'speech', text: 'Try this one.' },
    proof,
    { id: 'sp-solution', type: 'speech', text: 'Here is the solution.' },
    { id: 'sp-next', type: 'speech', text: 'Next.' },
  ],
};

vi.mock('@/lib/store', async () => {
  const { create } = await import('zustand');
  const store = create<Record<string, unknown>>()((set, get) => ({
    mode: 'playback',
    stage: { id: 'stage-1', whiteboard: [] },
    scenes: [],
    currentSceneId: 'scene-held',
    getCurrentScene: () =>
      (get().scenes as Array<{ id: string }>).find((s) => s.id === get().currentSceneId),
    setCurrentSceneId: (id: string) => set({ currentSceneId: id }),
    generatingOutlines: [],
    outlines: [],
  }));
  return {
    useStageStore: Object.assign(store, {
      use: {
        failedOutlines: () => [],
        generationComplete: () => true,
        stage: () => null,
      },
    }),
  };
});
vi.mock('@/lib/store/canvas', () => ({
  useCanvasStore: {
    use: {
      whiteboardOpen: () => false,
      whiteboardClearing: () => false,
      runtimeWhiteboardProjection: () => null,
      lectureBoard: () => null,
    },
    getState: () => ({
      whiteboardOpen: false,
      lectureBoard: null,
      setLectureBoard: vi.fn(),
      setWhiteboardOpen: vi.fn(),
      setWhiteboardClearing: vi.fn(),
    }),
  },
}));
const settingsState = {
  sidebarCollapsed: false,
  setSidebarCollapsed: vi.fn(),
  chatAreaWidth: 320,
  setChatAreaWidth: vi.fn(),
  chatAreaCollapsed: false,
  setChatAreaCollapsed: vi.fn(),
  setTTSMuted: vi.fn(),
  setTTSVolume: vi.fn(),
  selectedAgentIds: [],
  ttsMuted: false,
  ttsEnabled: false,
  ttsVolume: 1,
  playbackSpeed: 1,
  autoPlayLecture: false,
};
vi.mock('@/lib/store/settings', () => ({
  useSettingsStore: Object.assign(
    (selector: (state: typeof settingsState) => unknown) => selector(settingsState),
    { getState: () => settingsState },
  ),
}));
vi.mock('@/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/stage/scene-sidebar', () => ({ SceneSidebar: () => null }));
vi.mock('@/components/header', () => ({ Header: () => null }));
vi.mock('@/components/canvas/canvas-area', () => ({ CanvasArea: () => null }));
vi.mock('@/components/roundtable', () => ({ Roundtable: () => null }));
vi.mock('@/components/chat/chat-area', async () => {
  const React = await import('react');
  return {
    ChatArea: React.forwardRef(function MockChatArea(_props, ref) {
      React.useImperativeHandle(ref, () => ({
        sendMessage: vi.fn(),
        endActiveSession: (...args: unknown[]) => mocks.endActiveSession(...args),
        endSession: vi.fn().mockResolvedValue(undefined),
        startLecture: vi.fn().mockResolvedValue('lecture-1'),
        addLectureMessage: vi.fn(),
        getLectureMessageId: vi.fn(),
        startDiscussion: vi.fn(),
        switchToTab: vi.fn(),
        resumeActiveLiveBuffer: vi.fn(),
        pauseActiveLiveBuffer: vi.fn(),
        stopActiveSession: vi.fn(),
        continueActiveSoftClosingSession: vi.fn(),
        getActiveSessionType: vi.fn(),
        pauseBuffer: vi.fn(),
        resumeBuffer: vi.fn(),
        resumeActiveSession: vi.fn(),
      }));
      return null;
    }),
  };
});
// The activity panel: a stub exposing the props the chrome hands it.
vi.mock('@/components/scene-renderers/activity-panel', async () => {
  const React = await import('react');
  return {
    ActivityPanel: (props: Record<string, unknown>) => {
      mocks.panelProps = props;
      return React.createElement('div', { 'data-testid': 'activity-panel' }, 'verdict');
    },
  };
});
vi.mock('@/components/scene-renderers/held-scene-panel', () => ({ HeldScenePanel: () => null }));
vi.mock('@/lib/playback', () => ({
  // Like the real engine: stop() ends an open activity (clearInteractiveWait), and
  // completeActivity() ends it and goes on.
  PlaybackEngine: class {
    options: Record<string, (...args: unknown[]) => void>;
    activity: string | null = null;
    jumps: Array<{ index: number; autoplay?: boolean }> = [];
    constructor(
      _scenes: unknown,
      _actionEngine: unknown,
      _audioPlayer: unknown,
      options: Record<string, (...args: unknown[]) => void>,
    ) {
      this.options = options;
      mocks.engines.push(this as unknown as EngineStub);
    }
    stop() {
      if (this.activity) {
        const id = this.activity;
        this.activity = null;
        this.options.onActivityEnd?.(id);
      }
    }
    startActivity(event: { id: string; sceneId: string; action: unknown }) {
      this.activity = event.id;
      this.options.onActivityStart?.(event);
    }
    completeActivity(id: string, options?: { recheck?: boolean }) {
      if (this.activity !== id) return false;
      // GTP fix-plan V1.1 D1 (additive): a recheck request is logged with its id.
      mocks.log.push(`complete:${id}${options?.recheck ? ':recheck' : ''}`);
      this.activity = null;
      this.options.onActivityEnd?.(id);
      return true;
    }
    adoptScene(scene: { id: string; actions?: Array<{ id: string }> }) {
      if (mocks.adoptRefuses) return false;
      mocks.log.push(`adopt:${(scene.actions ?? []).map((a) => a.id).join(',')}`);
      return true;
    }
    getMode() {
      return mocks.mode;
    }
    isExhausted() {
      return false;
    }
    canJumpToAction() {
      return true;
    }
    jumpToAction(index: number, options: { autoplay?: boolean } = {}) {
      mocks.log.push(`jump:${index}:${options.autoplay}`);
      if (this.activity) {
        const id = this.activity;
        this.activity = null;
        this.options.onActivityEnd?.(id);
      }
      this.jumps.push({ index, autoplay: options.autoplay });
      return Promise.resolve(true);
    }
    handleUserInterrupt() {}
    start() {}
    continuePlayback() {}
    pause() {}
    confirmDiscussion() {}
    skipDiscussion() {}
  },
  computePlaybackView: () => ({ kind: 'idle', isTopicActive: false }),
  shouldAutoResumeLecture: () => false,
}));
vi.mock('@/lib/playback/cursor', () => ({
  loadCursor: vi.fn().mockResolvedValue(null),
  saveCursor: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/action/engine', () => ({ ActionEngine: class {} }));
vi.mock('@/lib/utils/audio-player', () => ({
  createAudioPlayer: () => ({
    destroy: vi.fn(),
    setMuted: vi.fn(),
    setVolume: vi.fn(),
    setPlaybackRate: vi.fn(),
  }),
}));
vi.mock('@/lib/hooks/use-discussion-tts', () => ({
  useDiscussionTTS: () => ({
    cleanup: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    handleSegmentSealed: vi.fn(),
    shouldHold: vi.fn(() => false),
  }),
}));
vi.mock('@/lib/store/widget-iframe', () => ({
  useWidgetIframeStore: { getState: () => ({ getSendMessage: () => undefined }) },
}));
vi.mock('@/lib/orchestration/registry/store', () => ({
  agentsToParticipants: () => [],
  useAgentRegistry: Object.assign(
    (selector: (state: { agents: Record<string, unknown> }) => unknown) => selector({ agents: {} }),
    { getState: () => ({ getAgent: () => undefined }) },
  ),
}));
vi.mock('@/lib/config/feature-flags', () => ({
  isPiChatEnabled: () => false,
  isCoursewareReferenceEnabled: () => false,
}));
vi.mock('@/lib/classroom/stage-ownership-signal', () => ({ isLearnerDeliveryStage: () => true }));
vi.mock('@/lib/classroom/learner-binding', () => ({
  noteLearnerChanged: vi.fn(),
  stageLearnerKey: () => 'learner-1',
  useStageLearnerKey: () => 'learner-1',
}));
vi.mock('@/lib/interaction/activity-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/interaction/activity-storage')>()),
  flushPendingActivityOutcomes: (stageId: string, send: unknown) => mocks.flush(stageId, send),
}));
vi.mock('@/lib/playback/attempt-hold', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/playback/attempt-hold')>()),
  recordActivityOutcome: (input: Record<string, unknown>) => mocks.record(input),
  loadPauseEndedScenes: () => new Set<string>(),
  rememberPauseEndedScene: vi.fn(),
}));

import { PlaybackChromeRoot } from '@/components/edit/PlaybackChromeRoot';
import { useStageStore } from '@/lib/store';

const verified = {
  status: 'correct',
  code: null,
  explanation: null,
  feedback: null,
  recorded: true,
  retryable: false,
  recordState: 'recorded',
  provenance: null,
};

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('D3-review M1: the released scene waits until the activity ends', () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn<() => Promise<Response>>>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    window.sessionStorage.clear();
    mocks.engines = [];
    mocks.panelProps = null;
    mocks.record = async () => verified;
    mocks.log = [];
    mocks.mode = 'playing';
    mocks.adoptRefuses = false;
    mocks.endActiveSession = vi.fn().mockResolvedValue(undefined);
    mocks.flush = async () => undefined;
    fetchMock = vi.fn(async () => Response.json(heldScene));
    vi.stubGlobal('fetch', (url: string) =>
      url === '/api/teaching-packages/learner-lesson-rewards'
        ? Promise.resolve(Response.json({}))
        : fetchMock(),
    );
    (useStageStore as unknown as { setState: (s: unknown) => void }).setState({
      scenes: [heldScene],
      currentSceneId: 'scene-held',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const panel = () => container.querySelector('[data-testid="activity-panel"]');
  const storedScene = () =>
    (
      useStageStore as unknown as { getState: () => { scenes: Array<Record<string, unknown>> } }
    ).getState().scenes[0]!;

  it('a verified grade keeps the panel and the engine; Done swaps and resumes after the proof', async () => {
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    expect(mocks.engines).toHaveLength(1);
    // The entry re-read came back held (no swap).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const engine = mocks.engines[0] as unknown as {
      startActivity: (event: unknown) => void;
    };
    await act(async () => {
      engine.startActivity({ id: proof.id, sceneId: heldScene.id, action: proof });
      await settle();
    });
    expect(panel()).not.toBeNull();

    // The learner answers; the backend records a verified attempt and releases the scene.
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    const gradeRemote = mocks.panelProps!.gradeRemote as (input: unknown) => Promise<unknown>;
    await act(async () => {
      await gradeRemote({
        activityId: proof.id,
        outcome: 'answered',
        response: '42',
        submissionKey: 'k-1',
      });
      await settle();
    });
    // The verdict stays on screen: no swap, no rebuilt engine while the panel is open.
    expect(panel()).not.toBeNull();
    expect(mocks.engines).toHaveLength(1);
    expect(storedScene().attemptBoundary).toBeDefined();

    // Done: the activity ends, the released scene is read and swapped in.
    const onDone = mocks.panelProps!.onDone as (id: string) => void;
    await act(async () => {
      onDone(proof.id);
      await settle();
    });
    await act(async () => {
      await settle();
    });
    expect(panel()).toBeNull();
    expect(storedScene().attemptBoundary).toBeUndefined();
    expect((storedScene().actions as Array<{ id: string }>).map((a) => a.id)).toContain(
      'sp-solution',
    );
    // D3-review-2 (changed expectation, labelled; was: a second engine, jumps
    // [{ index: 2, autoplay: false }]): the same engine adopts the released scene, then the
    // activity completes (the lecture plays on into the solution in its play state).
    expect(mocks.engines).toHaveLength(1);
    expect(mocks.log).toEqual(['adopt:sp-1,act-proof,sp-solution,sp-next', 'complete:act-proof']);
  });

  it('an unverified grade never swaps, even after Done', async () => {
    mocks.record = async () => ({ ...verified, status: 'pending_review' });
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    const engine = mocks.engines[0] as unknown as { startActivity: (event: unknown) => void };
    await act(async () => {
      engine.startActivity({ id: proof.id, sceneId: heldScene.id, action: proof });
      await settle();
    });
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    const gradeRemote = mocks.panelProps!.gradeRemote as (input: unknown) => Promise<unknown>;
    await act(async () => {
      await gradeRemote({ activityId: proof.id, outcome: 'answered', submissionKey: 'k-1' });
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
      await settle();
    });
    expect(panel()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storedScene().attemptBoundary).toBeDefined();
    expect(mocks.engines).toHaveLength(1);
  });

  // ── GTP fix-plan V1.1 D3-review-2 ───────────────────────────────────────────────────

  async function mountAtProof() {
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    const engine = mocks.engines[0] as unknown as {
      startActivity: (event: unknown) => void;
      options: Record<string, (...args: unknown[]) => void>;
    };
    await act(async () => {
      engine.startActivity({ id: proof.id, sceneId: heldScene.id, action: proof });
      await settle();
    });
    return engine;
  }
  const gradeRemote = () =>
    mocks.panelProps!.gradeRemote as (input: Record<string, unknown>) => Promise<unknown>;
  const answer = { activityId: proof.id, outcome: 'answered', response: '42', submissionKey: 'k' };

  it('Done holds the lecture until the re-read settles, and never ends the session', async () => {
    await mountAtProof();
    const sessionsEnded = mocks.endActiveSession.mock.calls.length;
    let release!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
    await act(async () => {
      await gradeRemote()(answer);
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
      await settle();
    });
    // The engine neither completed the activity nor started the held next action.
    expect(mocks.log).toEqual([]);
    expect(panel()).not.toBeNull();
    await act(async () => {
      release(Response.json(releasedScene));
      await settle();
    });
    expect(mocks.log).toEqual(['adopt:sp-1,act-proof,sp-solution,sp-next', 'complete:act-proof']);
    expect(storedScene().attemptBoundary).toBeUndefined();
    expect(mocks.engines).toHaveLength(1);
    expect(mocks.endActiveSession.mock.calls.length).toBe(sessionsEnded);
  });

  it('Done before the grade reply waits for it, then releases', async () => {
    await mountAtProof();
    let reply!: (grade: unknown) => void;
    mocks.record = () => new Promise((resolve) => (reply = resolve));
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    let posted!: Promise<unknown>;
    await act(async () => {
      posted = gradeRemote()(answer);
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
      await settle();
    });
    expect(mocks.log).toEqual([]);
    await act(async () => {
      reply(verified);
      await posted;
      await settle();
    });
    expect(mocks.log).toEqual(['adopt:sp-1,act-proof,sp-solution,sp-next', 'complete:act-proof']);
  });

  it('a recap with a pending re-read replays the RELEASED scene from its start', async () => {
    await mountAtProof();
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    await act(async () => {
      await gradeRemote()(answer);
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onRecap as () => void)();
      await settle();
    });
    expect(mocks.log).toEqual(['adopt:sp-1,act-proof,sp-solution,sp-next', 'jump:0:true']);
    expect(mocks.engines).toHaveLength(1);
  });

  it('a live session holds the re-read: Done completes at once, the release follows the session', async () => {
    const engine = await mountAtProof();
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    await act(async () => {
      await gradeRemote()(answer);
      mocks.mode = 'live';
      engine.options.onModeChange?.('live');
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
      await settle();
    });
    expect(mocks.log).toEqual(['complete:act-proof']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      mocks.mode = 'playing';
      engine.options.onModeChange?.('playing');
      await settle();
    });
    // The late release: adopted, and the lecture goes back to the solution, still playing.
    expect(mocks.log).toEqual([
      'complete:act-proof',
      'adopt:sp-1,act-proof,sp-solution,sp-next',
      'jump:2:true',
    ]);
    expect(mocks.engines).toHaveLength(1);
  });

  it('an engine that refuses is rebuilt without a scene switch, playing on after the proof', async () => {
    await mountAtProof();
    mocks.adoptRefuses = true;
    const sessionsEnded = mocks.endActiveSession.mock.calls.length;
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    await act(async () => {
      await gradeRemote()(answer);
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
      await settle();
    });
    await act(async () => {
      await settle();
    });
    expect(mocks.engines).toHaveLength(2);
    expect(mocks.endActiveSession.mock.calls.length).toBe(sessionsEnded);
    expect(mocks.engines[1]!.jumps).toEqual([{ index: 2, autoplay: true }]);
  });

  it('after adopting, the kept callbacks save the resume point against the released scene', async () => {
    const engine = await mountAtProof();
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    await act(async () => {
      await gradeRemote()(answer);
      await settle();
    });
    await act(async () => {
      (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
      await settle();
    });
    await act(async () => {
      engine.options.onProgress?.({
        sceneIndex: 0,
        actionIndex: 2,
        consumedDiscussions: [],
        sceneId: heldScene.id,
      });
      await settle();
    });
    const stored = JSON.parse(
      window.sessionStorage.getItem('openmaic:playback-action-resume:stage-1') ?? '{}',
    ) as { scenes?: Record<string, { actionId: string }> };
    expect(stored.scenes?.[heldScene.id]?.actionId).toBe('sp-solution');
  });

  // D3-review-2 item 3: a stage-outbox flush that records a verified attempt re-reads too.
  it('a successful outbox flush of a verified attempt triggers the same deferred re-read', async () => {
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // the entry re-read
    fetchMock.mockImplementation(async () => Response.json(releasedScene));
    mocks.flush = async (_stageId, send) =>
      (send as (input: Record<string, unknown>) => Promise<unknown>)({
        sceneId: heldScene.id,
        activityId: proof.id,
        outcome: 'answered',
        response: '42',
        submissionKey: 'k-offline',
      });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await settle();
    });
    await act(async () => {
      await settle();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(storedScene().attemptBoundary).toBeUndefined();
    expect(mocks.engines).toHaveLength(1);
    expect(mocks.log).toEqual(['adopt:sp-1,act-proof,sp-solution,sp-next', 'jump:2:true']);
  });

  it('an outbox flush of an unverified attempt re-reads nothing', async () => {
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    mocks.record = async () => ({ ...verified, status: 'pending_review' });
    mocks.flush = async (_stageId, send) =>
      (send as (input: Record<string, unknown>) => Promise<unknown>)({
        sceneId: heldScene.id,
        activityId: proof.id,
        outcome: 'answered',
        submissionKey: 'k-offline',
      });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await settle();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.log).toEqual([]);
  });

  // ── GTP fix-plan V1.1 F4-review: a re-read slower than RELEASE_WAIT_MS (5 s) ─────────────

  /** Grade a verified attempt, then Done with a re-read that outlasts the 5 s limit. */
  async function doneWithSlowReread() {
    await mountAtProof();
    await act(async () => {
      await gradeRemote()(answer);
      await settle();
    });
    let release!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => {
        (mocks.panelProps!.onDone as (id: string) => void)(proof.id);
        await vi.advanceTimersByTimeAsync(5001);
      });
    } finally {
      vi.useRealTimers();
    }
    // Past the limit the lecture went on (the activity completed), nothing released yet.
    expect(mocks.log).toEqual(['complete:act-proof']);
    expect(storedScene().attemptBoundary).toBeDefined();
    return (response: Response) => release(response);
  }

  it('a late re-read past the limit is still adopted in place, back to the solution', async () => {
    const release = await doneWithSlowReread();
    await act(async () => {
      release(Response.json(releasedScene));
      await settle();
    });
    expect(storedScene().attemptBoundary).toBeUndefined();
    expect(mocks.engines).toHaveLength(1);
    expect(mocks.log).toEqual([
      'complete:act-proof',
      'adopt:sp-1,act-proof,sp-solution,sp-next',
      'jump:2:true',
    ]);
  });

  it('a late re-read that comes back held releases nothing', async () => {
    const release = await doneWithSlowReread();
    await act(async () => {
      release(Response.json(heldScene));
      await settle();
    });
    expect(storedScene().attemptBoundary).toBeDefined();
    expect(mocks.log).toEqual(['complete:act-proof']);
  });

  it('a late re-read after the learner left the scene is superseded: never written', async () => {
    const release = await doneWithSlowReread();
    const other = { ...heldScene, id: 'scene-other', attemptBoundary: undefined, order: 1 };
    await act(async () => {
      (useStageStore as unknown as { setState: (s: unknown) => void }).setState({
        scenes: [heldScene, other],
        currentSceneId: 'scene-other',
      });
      await settle();
    });
    await act(async () => {
      release(Response.json(releasedScene));
      await settle();
    });
    expect(storedScene().attemptBoundary).toBeDefined();
    expect(mocks.log.filter((entry) => entry.startsWith('adopt:'))).toEqual([]);
  });
});

/**
 * GTP fix-plan V1.1 D1 (additive): the container hands the panel the authored recheck placed
 * right after the activity (`recheckId`), and passes the panel's `{ recheck: true }` on to
 * `completeActivity` (the engine plays the recheck next). A scene with no recheck: null.
 */
describe('D1: the container wires the authored recheck', () => {
  const check = { ...proof, id: 'act-check' };
  const recheck = {
    ...proof,
    id: 'act-check-recheck',
    conditional: { after: 'act-check', when: 'incorrect' },
  };
  const plainScene = {
    id: 'scene-plain',
    stageId: 'stage-1',
    title: 'Plain',
    order: 0,
    type: 'slide',
    actions: [
      { id: 'sp-1', type: 'speech', text: 'Check.' },
      check,
      recheck,
      { id: 'sp-next', type: 'speech', text: 'Next.' },
      { ...proof, id: 'act-other' },
    ],
    content: { type: 'slide', canvas: { elements: [] } },
  };
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    window.sessionStorage.clear();
    mocks.engines = [];
    mocks.panelProps = null;
    mocks.record = async () => verified;
    mocks.log = [];
    mocks.mode = 'playing';
    mocks.adoptRefuses = false;
    mocks.endActiveSession = vi.fn().mockResolvedValue(undefined);
    mocks.flush = async () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(plainScene)),
    );
    (useStageStore as unknown as { setState: (s: unknown) => void }).setState({
      scenes: [plainScene],
      currentSceneId: 'scene-plain',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('recheckId to the panel; { recheck: true } on to completeActivity', async () => {
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    const engine = mocks.engines[0] as unknown as { startActivity: (event: unknown) => void };
    await act(async () => {
      engine.startActivity({ id: check.id, sceneId: plainScene.id, action: check });
      await settle();
    });
    expect(mocks.panelProps!.recheckId).toBe('act-check-recheck');
    const onDone = mocks.panelProps!.onDone as (id: string, options?: unknown) => void;
    await act(async () => {
      onDone(check.id, { recheck: true });
      await settle();
    });
    expect(mocks.log).toEqual(['complete:act-check:recheck']);

    await act(async () => {
      engine.startActivity({ id: 'act-other', sceneId: plainScene.id, action: check });
      await settle();
    });
    expect(mocks.panelProps!.recheckId).toBeNull();
  });
});
