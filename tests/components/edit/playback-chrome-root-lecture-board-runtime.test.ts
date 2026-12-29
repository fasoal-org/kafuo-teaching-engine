// @vitest-environment jsdom
/**
 * Vertical expandable whiteboard, plan §4.14 and §4.9: the player hands the session's
 * runtime selection to its engines.
 *
 * `PlaybackChromeRoot` builds an `ActionEngine` and a `PlaybackEngine` for the current
 * scene. Both must be given the SAME runtime provider, and the provider must read the
 * session signal when an engine asks (at the start of a board lifetime), never when the
 * engines are built: the stage-meta answer can arrive after they exist. The canvas is
 * given nothing; it reads the runtime from the board record the engines open.
 *
 * Mounts the real `PlaybackChromeRoot` over the real session signal. The engines are stubs
 * that keep their constructor arguments; what a real engine does with the provider is
 * covered by `tests/playback/expandable-board-runtime-selection.test.ts`.
 */
import * as signedModule from '@/lib/playback/signed-whiteboard-step';
import type { WhiteboardEpisodePlaybackContextValue } from '@/components/scene-renderers/whiteboard-episode-renderer';
import * as previewModule from '@/lib/playback/comparison-whiteboard-preview';
import { WhiteboardEpisodePlaybackContext } from '@/components/scene-renderers/whiteboard-episode-renderer';
import type { LessonFlow } from '@/components/whiteboard/lesson-flow';
import { act, createElement, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  /** The constructor arguments of every engine the chrome built, in order. */
  actionEngines: [] as unknown[][],
  playbackEngines: [] as unknown[][],
  /** The props the chrome gave the canvas area at its last render. */
  canvasProps: null as Record<string, unknown> | null,
  hidePlaybackSpeed: undefined as boolean | undefined,
}));

const scene = {
  id: 'scene-1',
  stageId: 'stage-1',
  title: 'Slide',
  order: 0,
  type: 'slide',
  actions: [{ id: 'sp-1', type: 'speech', text: 'A sentence.' }],
  content: { type: 'slide', canvas: { elements: [] } },
};

vi.mock('@/lib/store', async () => {
  const { create } = await import('zustand');
  const store = create<Record<string, unknown>>()((set, get) => ({
    mode: 'playback',
    stage: { id: 'stage-1', whiteboard: [] },
    scenes: [],
    currentSceneId: 'scene-1',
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
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/contexts/scene-context', () => ({
  SceneProvider: ({ children }: { children: React.ReactNode }) => children,
}));
let lesson: LessonFlow | undefined;
let playback: WhiteboardEpisodePlaybackContextValue | null;
let finishActivity: ((id: string) => void) | undefined;
let learner: string | null = null;
vi.mock('@/components/stage/scene-renderer', () => ({
  SceneRenderer: ({ scene }: { scene: { id: string } }) => {
    playback = useContext(WhiteboardEpisodePlaybackContext);
    lesson = playback?.lesson;
    return createElement('span', { 'data-scene': scene.id }, scene.id);
  },
}));
vi.mock('@/components/header', () => ({ Header: () => null }));
vi.mock('@/components/canvas/canvas-area', () => ({
  CanvasArea: (props: Record<string, unknown>) => {
    playback = useContext(WhiteboardEpisodePlaybackContext);
    mocks.canvasProps = props;
    return null;
  },
}));
vi.mock('@/components/roundtable', () => ({
  Roundtable: ({ hidePlaybackSpeed }: { hidePlaybackSpeed?: boolean }) => {
    mocks.hidePlaybackSpeed = hidePlaybackSpeed;
    return null;
  },
}));
vi.mock('@/components/chat/chat-area', async () => {
  const React = await import('react');
  return {
    ChatArea: React.forwardRef(function MockChatArea(_props, ref) {
      React.useImperativeHandle(ref, () => ({
        sendMessage: vi.fn(),
        endActiveSession: vi.fn().mockResolvedValue(undefined),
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
vi.mock('@/components/scene-renderers/activity-panel', () => ({
  ActivityPanel: ({ onDone }: { onDone: (id: string) => void }) => {
    finishActivity = onDone;
    return null;
  },
}));
vi.mock('@/components/scene-renderers/held-scene-panel', () => ({ HeldScenePanel: () => null }));
vi.mock('@/lib/playback', () => ({
  PlaybackEngine: class {
    constructor(...args: unknown[]) {
      mocks.playbackEngines.push(args);
    }
    stop() {}
    getMode() {
      return 'idle';
    }
    isExhausted() {
      return false;
    }
    canJumpToAction() {
      return false;
    }
    jumpToAction() {
      return Promise.resolve(false);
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
vi.mock('@/lib/action/engine', () => ({
  ActionEngine: class {
    constructor(...args: unknown[]) {
      mocks.actionEngines.push(args);
    }
  },
}));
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
// The session signal is the REAL one: it is what this file is about.
vi.mock('@/lib/classroom/learner-binding', () => ({
  noteLearnerChanged: vi.fn(),
  stageLearnerKey: () => null,
  useStageLearnerKey: () => learner,
}));

import { PlaybackChromeRoot } from '@/components/edit/PlaybackChromeRoot';
import {
  noteStageOwnership,
  resetStageOwnershipSignals,
} from '@/lib/classroom/stage-ownership-signal';
import { useStageStore } from '@/lib/store';

const store = useStageStore as unknown as { setState: (state: Record<string, unknown>) => void };

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('PlaybackChromeRoot hands the session’s runtime selection to its engines', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({})),
    );
    window.sessionStorage.clear();
    resetStageOwnershipSignals();
    mocks.actionEngines = [];
    mocks.playbackEngines = [];
    mocks.canvasProps = null;
    mocks.hidePlaybackSpeed = undefined;
    store.setState({
      stage: { id: 'stage-1', whiteboard: [] },
      scenes: [scene],
      currentSceneId: 'scene-1',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetStageOwnershipSignals();
    vi.unstubAllGlobals();
  });

  /** Mount the chrome and return the provider its engines were built with. */
  async function mountedProvider(): Promise<() => string> {
    await act(async () => {
      root.render(createElement(PlaybackChromeRoot, {}));
      await settle();
    });
    expect(mocks.actionEngines).toHaveLength(1);
    expect(mocks.playbackEngines).toHaveLength(1);
    // The fifth constructor argument of each engine is its runtime provider.
    const ofActionEngine = mocks.actionEngines[0]![4];
    const ofPlaybackEngine = mocks.playbackEngines[0]![4];
    expect(typeof ofPlaybackEngine).toBe('function');
    // ONE provider for both: a lifetime is expandable only when both engines agree.
    expect(ofActionEngine).toBe(ofPlaybackEngine);
    return ofPlaybackEngine as () => string;
  }

  it('one provider for both engines; it reads the signal when asked, not when the engines are built', async () => {
    // The engines are built before stage-meta has answered.
    const provider = await mountedProvider();
    expect(provider()).toBe('legacy');

    // The answer arrives: the same engines and the same provider, asked again.
    noteStageOwnership('stage-1', true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    await act(async () => {
      await settle();
    });
    expect(mocks.playbackEngines).toHaveLength(1);
    expect(mocks.actionEngines).toHaveLength(1);
    expect(provider()).toBe('expandable');

    // A later answer that could not be fetched: legacy again.
    noteStageOwnership('stage-1', false, null);
    expect(provider()).toBe('legacy');
  });

  it('the answer was there before the engines were built: expandable', async () => {
    noteStageOwnership('stage-1', true, { isOwner: true, lectureBoardRuntime: 'expandable' });
    const provider = await mountedProvider();
    expect(provider()).toBe('expandable');
  });

  it('reads the selection of the Stage it plays, not another Stage’s', async () => {
    noteStageOwnership('stage-2', true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    const provider = await mountedProvider();
    expect(provider()).toBe('legacy');
  });

  it('an answer without the selection: legacy', async () => {
    noteStageOwnership('stage-1', true, { isOwner: true, learnerDelivery: false });
    const provider = await mountedProvider();
    expect(provider()).toBe('legacy');
  });

  it('a stored stage and a stored scene that carry a field of that name select nothing', async () => {
    store.setState({
      stage: { id: 'stage-1', whiteboard: [], lectureBoardRuntime: 'expandable' },
      scenes: [{ ...scene, lectureBoardRuntime: 'expandable' }],
    });
    const provider = await mountedProvider();
    expect(provider()).toBe('legacy');
  });

  it('without a stage in the store, the scene’s own Stage id names the session', async () => {
    store.setState({ stage: null, scenes: [{ ...scene, stageId: 'stage-9' }] });
    noteStageOwnership('stage-9', true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    const provider = await mountedProvider();
    expect(provider()).toBe('expandable');
  });

  it.each(['approved', 'held', 'stale', 'disabled'])(
    'signed activity follows exactly one authorized clip: %s',
    async (mode) => {
      learner = 'tp:learner';
      finishActivity = undefined;
      const board = {
        ...scene,
        type: 'whiteboard-episode',
        content: { type: 'whiteboard-episode', program: { steps: [] } },
      };
      const position = { cursorVersion: 3, versionId: 'v16', lastVisibleSentenceId: 's' };
      const step = {
        scene: board,
        position,
        run: { audioId: 'clip', windows: [], timeline: { entries: [] } },
        predecessors: [],
      };
      const held = {
        ...step,
        activeHold: {
          kind: 'activity',
          action: { id: 'a', type: 'activity', inputType: 'numeric' },
        },
      };
      let delivery: unknown = held;
      const recheck = vi.fn(async () => (mode === 'held' ? held : step));
      const read = vi
        .spyOn(signedModule, 'useSignedWhiteboardStep')
        .mockImplementation(
          () =>
            ({ delivery, leadingPause: null, recheck }) as unknown as ReturnType<
              typeof signedModule.useSignedWhiteboardStep
            >,
        );
      const advance = vi
        .spyOn(signedModule, 'requestSignedWhiteboardAdvance')
        .mockImplementation(async () =>
          Response.json({
            checkpoint: {
              kind: 'native-step-v2',
              stageId: scene.stageId,
              currentSceneId: scene.id,
              versionId: 'v16',
              nativeEpisode: { cursorVersion: 4 },
            },
          }),
        );
      try {
        noteStageOwnership(scene.stageId, true, {
          isOwner: false,
          learnerDelivery: true,
          learnerKey: learner,
        });
        store.setState({
          stage: { id: scene.stageId, teachingMode: 'whiteboard' },
          scenes: [board],
        });
        await act(async () => {
          root.render(createElement(PlaybackChromeRoot));
          await settle();
        });
        if (mode === 'disabled') act(() => lesson?.setAuto(false));
        act(() => playback?.onPlayback('finished'));
        expect(finishActivity).toBeDefined();
        expect(advance).not.toHaveBeenCalled();
        await act(async () => {
          finishActivity?.('a');
          await settle();
        });
        expect(advance).toHaveBeenCalledTimes(mode === 'held' ? 0 : 1);
        delivery = { ...step, position: { ...position, cursorVersion: mode === 'stale' ? 5 : 4 } };
        await act(async () => {
          root.render(createElement(PlaybackChromeRoot));
          await settle();
        });
        expect(lesson?.consumeStart()).toBe(mode === 'approved');
        expect(lesson?.consumeStart()).toBe(false);
      } finally {
        read.mockRestore();
        advance.mockRestore();
        learner = null;
      }
    },
  );

  it('routes Space to the foreground replay and identifies only the first part', async () => {
    const board = { ...scene, type: 'whiteboard-episode', content: { type: 'whiteboard-episode' } };
    const scenes = [board, { ...board, id: 'b' }];
    const run = { audioId: 'clip', windows: [], timeline: { entries: [] } };
    const mock = vi.spyOn(previewModule, 'useAuthorPreviewState').mockImplementation(
      (source) =>
        ({
          preview: { scene: source, run },
          failed: false,
          loading: false,
          retry: vi.fn(),
        }) as unknown as ReturnType<typeof previewModule.useAuthorPreviewState>,
    );
    try {
      store.setState({ stage: { id: 'stage-1', teachingMode: 'whiteboard' }, scenes });
      await act(async () => {
        root.render(createElement(PlaybackChromeRoot));
        await settle();
      });
      const toggleReplay = vi.fn();
      const live = vi.fn();
      expect(lesson?.firstPart).toBe(true);
      act(() => {
        playback?.register({ playPause: live } as never);
        lesson?.onReplay?.(toggleReplay);
      });
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        await settle();
      });
      expect(toggleReplay).toHaveBeenCalledTimes(1);
      expect(live).not.toHaveBeenCalled();
      await act(async () => {
        lesson?.onReplay?.(null);
        playback?.register(null);
        store.setState({ currentSceneId: 'b' });
        await settle();
      });
      expect(lesson?.firstPart).toBe(false);
    } finally {
      mock.mockRestore();
    }
  });

  it('starts each next board once, holds at a quiz with the board still mounted, then resumes', async () => {
    const board = { ...scene, type: 'whiteboard-episode', content: { type: 'whiteboard-episode' } };
    const scenes = [
      board,
      { ...board, id: 'b' },
      { ...scene, id: 'q', type: 'quiz' },
      { ...board, id: 'c' },
    ];
    const run = { audioId: 'clip', windows: [], timeline: { entries: [] } };
    const mock = vi.spyOn(previewModule, 'useAuthorPreviewState').mockImplementation(
      (source) =>
        ({
          preview: { scene: source, run },
          failed: false,
          loading: false,
          retry: vi.fn(),
        }) as unknown as ReturnType<typeof previewModule.useAuthorPreviewState>,
    );
    try {
      store.setState({ stage: { id: 'stage-1', teachingMode: 'whiteboard' }, scenes });
      await act(async () => {
        root.render(createElement(PlaybackChromeRoot));
        await settle();
      });
      expect(lesson?.consumeStart()).toBe(false);
      await act(async () => {
        lesson?.onEnded();
        await settle();
      });
      const previous = container.querySelector('[data-scene="b"]');
      expect(previous).not.toBeNull();
      expect(lesson?.consumeStart()).toBe(true);
      expect(lesson?.consumeStart()).toBe(false);
      await act(async () => {
        lesson?.onEnded();
        await settle();
      });
      expect(container.querySelector('[data-scene="b"]')).toBe(previous);
      expect(container.querySelector('[data-scene="q"]')).not.toBeNull();
      expect(lesson?.reviewing).toBe(true);
      expect(lesson?.consumeStart()).toBe(false);
      await act(async () => {
        container.querySelector<HTMLButtonElement>('section > button')!.click();
        await settle();
      });
      expect(container.querySelector('[data-scene="c"]')).not.toBeNull();
      expect(lesson?.consumeStart()).toBe(true);
    } finally {
      mock.mockRestore();
    }
  });

  it.each([true, false])(
    'binds comparison images only with authorized rasters (%s)',
    async (bound) => {
      const rasters = [
        { ref: 'src-1', sha256: 'b'.repeat(64), mime: 'image/png', base64: 'iVBORw0KGgo=' },
      ];
      const board = {
        ...scene,
        type: 'whiteboard-episode',
        content: {
          type: 'whiteboard-episode',
          formatVersion: 1,
          program: {
            episodeId: 'ep',
            lang: 'ar',
            title: 'Board',
            steps: [
              {
                id: 'step',
                title: 'Step',
                say: 'hello',
                sentences: [{ id: 's', text: 'hello' }],
                ops: [{ op: 'image', id: 'img', x: 10, y: 20, w: 50, h: 50, src: 'src-1' }],
              },
            ],
          },
        },
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            scene: board,
            artifact: { html: '<html/>', sha256: 'a'.repeat(64) },
            teachingModel: { key: 'g5', version: 'g5.v16' },
            predecessors: [],
            ...(bound && { rasters }),
            run: {
              audioId: '/api/classroom-media/stage-1/audio/tts-recorded.mp3',
              canFinish: true,
              timeline: { episodeId: 'ep', entries: [] },
              windows: [{ sentenceId: 's', startMs: 0, endMs: 100 }],
            },
          }),
        ),
      );
      store.setState({ stage: { id: scene.stageId, teachingMode: 'whiteboard' }, scenes: [board] });
      await act(async () => {
        root.render(
          createElement(PlaybackChromeRoot, {
            comparisonWhiteboard: { version: 'version', revision: '7' },
          }),
        );
        await settle();
      });
      expect(playback?.rasters).toEqual(bound ? rasters : undefined);
      expect(!!playback?.run).toBe(bound);
    },
  );

  it('hides the shared playback speed only for a trusted native whiteboard run', async () => {
    await mountedProvider();
    expect(mocks.hidePlaybackSpeed).toBe(false);

    await act(async () => {
      store.setState({
        stage: { id: 'stage-1', whiteboard: [], teachingMode: 'whiteboard' },
        scenes: [{ ...scene, type: 'whiteboard-episode', content: { type: 'whiteboard-episode' } }],
      });
      await settle();
    });
    expect(container.querySelector('[aria-label="whiteboard.contents"]')).not.toBeNull();
    expect(
      container.querySelector('[aria-label="whiteboard.prevPart"]')?.hasAttribute('disabled'),
    ).toBe(true);
    expect(container.textContent).toContain('whiteboard.previewError');

    await act(async () => {
      root.render(
        createElement(PlaybackChromeRoot, {
          whiteboardPreview: {
            runForScene: () => ({
              audioId: 'native-audio',
              timeline: { entries: [] },
              windows: [{ sentenceId: 'sentence', startMs: 0, endMs: 1000 }],
              canFinish: true,
            }),
          },
        }),
      );
      await settle();
    });
    expect(mocks.hidePlaybackSpeed).toBe(true);
  });

  it('gives the canvas no runtime: the canvas reads it from the board record', async () => {
    noteStageOwnership('stage-1', true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    await mountedProvider();
    expect(mocks.canvasProps).not.toBeNull();
    const names = Object.keys(mocks.canvasProps!).filter((name) => /runtime/i.test(name));
    expect(names).toEqual([]);
  });
});
