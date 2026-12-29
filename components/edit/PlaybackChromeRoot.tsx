'use client';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useStageStore } from '@/lib/store';
import { PENDING_SCENE_ID } from '@/lib/store/stage';
import { useSettingsStore } from '@/lib/store/settings';
import { useI18n } from '@/lib/hooks/use-i18n';
import { SceneSidebar } from '@/components/stage/scene-sidebar';
import { Header } from '@/components/header';
import { lessonTiming } from '@/components/whiteboard/lesson-flow';
import { WhiteboardLessonHeader } from '@/components/whiteboard/WhiteboardLessonHeader';
import { SceneProvider } from '@/lib/contexts/scene-context';
import { SceneRenderer } from '@/components/stage/scene-renderer';
import { CanvasArea } from '@/components/canvas/canvas-area';
import { Roundtable } from '@/components/roundtable';
import { PlaybackEngine, computePlaybackView, shouldAutoResumeLecture } from '@/lib/playback';
import type { EngineMode, PlaybackEngineCallbacks, TriggerEvent, Effect } from '@/lib/playback';
import type { ActivityEvent, AuthoredPauseEvent } from '@/lib/playback/types';
import type {
  WhiteboardAuthorPlayback,
  WhiteboardAuthorPlayer,
} from '@/lib/playback/whiteboard-author-player';
import type { ThinkingHoldReason, WhiteboardThinkingStop } from '@/lib/playback/thinking-stop';
import {
  createWhiteboardWidgetDraftInput,
  type WhiteboardWidgetDraftInput,
} from '@/lib/playback/whiteboard-widget-draft';
import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import type { WhiteboardWidgetTransport } from '@/components/scene-renderers/WhiteboardRuntimeHost';
import { authoredRecheckIdOf } from '@/lib/interaction/activity';
import {
  AuthoredPausePanel,
  BoardHeldQuestion,
  BoardThinkingCountdown,
  type HoldCardView,
} from '@/components/scene-renderers/authored-pause-panel';
import { authoredPauseMs, optionalThinkingMs } from '@/lib/choreography/pause';
import {
  authorPreviewHold,
  signedWhiteboardHoldCard,
  type WhiteboardHoldDock,
} from '@/lib/playback/whiteboard-hold-card';
import { WHITEBOARD_UNGRADED_CHECK } from '@/lib/types/stage';
import { HeldScenePanel } from '@/components/scene-renderers/held-scene-panel';
import { WhiteboardEpisodePlaybackContext } from '@/components/scene-renderers/whiteboard-episode-renderer';
import {
  comparisonWhiteboardPlayback,
  openAuthorWhiteboardRun,
  useAuthorPreviewState,
  useComparisonWhiteboardPreview,
  type WhiteboardComparisonSelection,
} from '@/lib/playback/comparison-whiteboard-preview';
import {
  createComparisonWhiteboardAudio,
  createReplayWhiteboardAudio,
  createSignedStepAudio,
  requestSignedWhiteboardAdvance,
  signedContinuationCursor,
  signedWhiteboardPauseReached,
  startSignedWhiteboardAutoPause,
  useSignedWhiteboardRuntime,
  useSignedWhiteboardStep,
} from '@/lib/playback/signed-whiteboard-step';
import type {
  WhiteboardWebNarrationRun,
  WhiteboardWebPlayer,
  WhiteboardWebRuntimeArtifact,
} from '@/lib/playback/whiteboard-episode-bridge';
import {
  playbackEvidenceScope,
  type WhiteboardEvidenceScope,
} from '@/lib/whiteboard/post-whiteboard-evidence';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { VisibleWidgetActivity } from '@/packages/@openmaic/whiteboard-runtime/src/widgets/authority-bridge';
import {
  isLearnerDeliveryStage,
  lectureBoardRuntimeFor,
} from '@/lib/classroom/stage-ownership-signal';
import {
  LEARNER_CHANGED_EVENT,
  loadPauseEndedScenes,
  recordActivityOutcome,
  readLessonReward,
  rememberPauseEndedScene,
} from '@/lib/playback/attempt-hold';
import {
  noteLearnerChanged,
  stageLearnerKey,
  useStageLearnerKey,
} from '@/lib/classroom/learner-binding';
import {
  attributableObjectiveRefOf,
  clearArmedRecheck,
  flushPendingActivityOutcomes,
  getOrCreateLessonSessionId,
  loadArmedRecheck,
  openActivityPartition,
  saveArmedRecheck,
} from '@/lib/interaction/activity-storage';
import { useAttemptRelease } from '@/lib/playback/use-attempt-release';
import {
  canJumpWithinReconstructablePrefix,
  getNextSafeSpeechActionIndex,
  isUnsafePlaybackNavigationAction,
} from '@/lib/playback/action-navigation';
import {
  getActionResumeRestoreCursor,
  clearActionResumePosition,
  createActionResumePosition,
  getActionResumeStorageKey,
  readActionResumeState,
  saveActionResumePosition,
} from '@/lib/playback/action-resume';
import { loadCursor, saveCursor, type PlaybackCursor } from '@/lib/playback/cursor';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { toggleShownBoard, useShownBoard } from '@/lib/whiteboard/shown-board';
import { createAudioPlayer } from '@/lib/utils/audio-player';
import { createWhiteboardReplayAudio } from '@/lib/playback/whiteboard-replay-audio';
import { narrationAddress } from '@/lib/playback/narration-address';
import { useDiscussionTTS } from '@/lib/hooks/use-discussion-tts';
import { useWidgetIframeStore } from '@/lib/store/widget-iframe';
import type { AudioIndicatorState } from '@/components/roundtable/audio-indicator';
import type { Action, DiscussionAction, SpeechAction } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import { cn } from '@/lib/utils';
import { ChatArea, type ChatAreaRef } from '@/components/chat/chat-area';
import type { SessionCleanupPayload } from '@/components/chat/use-chat-sessions';
import { agentsToParticipants, useAgentRegistry } from '@/lib/orchestration/registry/store';
import type { AgentConfig } from '@/lib/orchestration/registry/types';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { AlertTriangle } from 'lucide-react';
import { VisuallyHidden } from 'radix-ui';
import type { PPTElement } from '@openmaic/dsl';
import type { ElementReference } from '@/lib/types/chat';
import type {
  PlaybackInteractiveComponentPick,
  PlaybackInteractivePickerState,
} from '@/components/scene-renderers/InteractiveIframeHost';
import { isCoursewareReferenceEnabled, isPiChatEnabled } from '@/lib/config/feature-flags';
import {
  getSlideElementPresentation,
  getSlideElementTypeLabel,
} from '@/components/canvas/slide-element-pick-overlay';
import { shouldClearDraftElementReference } from '@/components/chat/element-reference-receipt';

type DraftElementReference = {
  reference: ElementReference;
  selectionVersion: number;
  sceneOrder?: number;
  elementType: PPTElement['type'] | 'interactive';
  displaySummary: string;
};

type ElementReferenceSendSnapshot = Pick<DraftElementReference, 'reference' | 'selectionVersion'>;

/**
 * GTP fix-plan V1.1 D3-review-2: how long Done (or a recap) holds the lecture on a held
 * scene's activity for its grade, then for the released re-read; past it the lecture goes on
 * as today (a grade that arrives later still re-reads; a re-read that arrives later is
 * dropped, and the next entry into the scene re-reads it).
 */
const RELEASE_WAIT_MS = 5000;

/** `promise`, or null once `ms` passed first. */
function withinLimit<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * Imperative handle exposed via `ref` so the parent (`Stage`) can tear
 * down playback state synchronously before flipping mode to `'edit'`.
 * Unmount cleanup would run anyway, but the toggle needs to `await`
 * `endActiveSession()` (which aborts SSE) before we trust the engine /
 * chat to be quiescent — fire-and-forget on unmount loses that guarantee.
 */
export interface PlaybackChromeRootHandle {
  /** Ends any active SSE session, stops the engine, cleans up TTS audio. */
  teardown: () => Promise<void>;
  /** Receives one identity-only pick from the sibling Interactive iframe host. */
  acceptInteractivePick: (pick: PlaybackInteractiveComponentPick) => boolean;
  /** Mirrors iframe Escape into the playback-owned picker state. */
  cancelElementPick: () => void;
}

interface PlaybackChromeRootProps {
  readonly onRetryOutline?: (outlineId: string) => Promise<void>;
  /** Whether the Pro Switch in Header should be enabled. */
  readonly canEnterProMode?: boolean;
  /** Pro Switch click handler — parent coordinates teardown + mode flip. */
  readonly onEnterProMode?: () => void;
  readonly proModeActive?: boolean;
  readonly headerBackControl?: ReactNode;
  readonly hideHeaderBackControl?: boolean;
  readonly hideHeader?: boolean;
  readonly hideHeaderGlobalControls?: boolean;
  readonly hideHeaderCourseActions?: boolean;
  readonly onInteractivePickerChange?: (state: PlaybackInteractivePickerState | null) => void;
  readonly comparisonWhiteboard?: WhiteboardComparisonSelection;
  /** Supplied only by the trusted preview/bootstrap owner, outside the stored Scene. */
  readonly whiteboardPreview?: {
    readonly artifact?: WhiteboardWebRuntimeArtifact;
    readonly teachingModel?: import('@/lib/types/teaching-package').TeachingModelLineage;
    readonly followCamera?: boolean;
    /** Present only for an authorized saved preview with a matching manifest. */
    readonly evidenceScopeForScene?: (sceneId: string) => WhiteboardEvidenceScope | undefined;
    readonly runForScene: (sceneId: string) => WhiteboardWebNarrationRun | undefined;
    readonly predecessorsForScene?: (
      sceneId: string,
    ) => readonly WhiteboardBridgeEpisode[] | undefined;
  };
}

/**
 * PlaybackChromeRoot — owns the entire playback/autonomous chrome and
 * its state. Mounted whenever `mode !== 'edit'`. The Pro Switch in
 * `Header` calls `onEnterProMode`; the parent `Stage` is responsible
 * for calling `ref.teardown()` before unmounting this root so SSE and
 * the engine wind down cleanly.
 */
export const PlaybackChromeRoot = forwardRef<PlaybackChromeRootHandle, PlaybackChromeRootProps>(
  function PlaybackChromeRoot(
    {
      onRetryOutline,
      canEnterProMode,
      onEnterProMode,
      proModeActive,
      headerBackControl,
      hideHeaderBackControl,
      hideHeader,
      hideHeaderGlobalControls,
      hideHeaderCourseActions,
      onInteractivePickerChange,
      whiteboardPreview,
      comparisonWhiteboard,
    },
    ref,
  ) {
    const { t } = useI18n();
    const {
      mode,
      stage,
      getCurrentScene,
      isOwner,
      scenes,
      currentSceneId,
      setCurrentSceneId,
      generatingOutlines,
      outlines,
    } = useStageStore();
    const failedOutlines = useStageStore.use.failedOutlines();
    const generationComplete = useStageStore.use.generationComplete();

    const currentScene = getCurrentScene();
    const [captions, setCaptions] = useState(false);
    const boardLesson =
      mode === 'playback' &&
      !comparisonWhiteboard &&
      !whiteboardPreview &&
      stage?.teachingMode !== 'slide' &&
      scenes.some((s) => s.type === 'whiteboard-episode') &&
      scenes.every((s) => s.type === 'whiteboard-episode' || s.type === 'quiz');
    const [lessonAuto, setLessonAuto] = useState(true);
    const [lessonRate, setLessonRate] = useState<number>();
    const nextBoard = useRef<string | null>(null);
    const reviewing = boardLesson && currentScene?.type === 'quiz';
    const boardSource = reviewing
      ? scenes
          .slice(
            0,
            scenes.findIndex((s) => s.id === currentScene.id),
          )
          .reverse()
          .find((s) => s.type === 'whiteboard-episode')
      : currentScene;
    const piChatEnabled = isPiChatEnabled();
    const coursewareReferenceEnabled = isCoursewareReferenceEnabled();
    const [elementPickActive, setElementPickActiveState] = useState(false);
    const elementPickActiveRef = useRef(false);
    const setElementPickActive = useCallback((next: boolean | ((active: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(elementPickActiveRef.current) : next;
      elementPickActiveRef.current = resolved;
      setElementPickActiveState(resolved);
    }, []);
    const [draftElementReference, setDraftElementReferenceState] =
      useState<DraftElementReference | null>(null);
    const draftElementReferenceRef = useRef<DraftElementReference | null>(null);
    const elementReferenceSceneIdRef = useRef(currentSceneId);
    const selectionVersionRef = useRef(0);
    const pendingInterruptElementReferenceRef = useRef<ElementReferenceSendSnapshot | undefined>(
      undefined,
    );
    const interactivePickHandlerRef = useRef<(pick: PlaybackInteractiveComponentPick) => boolean>(
      () => false,
    );

    const setDraftElementReference = useCallback((next: DraftElementReference | null) => {
      draftElementReferenceRef.current = next;
      setDraftElementReferenceState(next);
    }, []);

    // Layout state from settings store (persisted via localStorage)
    const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
    const setSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed);
    const chatAreaWidth = useSettingsStore((s) => s.chatAreaWidth);
    const setChatAreaWidth = useSettingsStore((s) => s.setChatAreaWidth);
    const chatAreaCollapsed = useSettingsStore((s) => s.chatAreaCollapsed);
    const setChatAreaCollapsed = useSettingsStore((s) => s.setChatAreaCollapsed);
    const setTTSMuted = useSettingsStore((s) => s.setTTSMuted);
    const setTTSVolume = useSettingsStore((s) => s.setTTSVolume);

    // PlaybackEngine state
    const [engineMode, setEngineMode] = useState<EngineMode>('idle');
    const [playbackCompleted, setPlaybackCompleted] = useState(false); // Distinguishes "never played" idle from "finished" idle
    const [lectureSpeech, setLectureSpeech] = useState<string | null>(null); // From PlaybackEngine (lecture)
    const [currentPlaybackActionIndex, setCurrentPlaybackActionIndex] = useState<number | null>(0);
    const [liveSpeech, setLiveSpeech] = useState<string | null>(null); // From buffer (discussion/QA)
    const [speechProgress, setSpeechProgress] = useState<number | null>(null); // StreamBuffer reveal progress (0–1)
    const [discussionTrigger, setDiscussionTrigger] = useState<TriggerEvent | null>(null);
    // GTP DG5-WP1/WP4: the authored pause / in-slide activity the lecture waits on.
    const [authoredPause, setAuthoredPause] = useState<AuthoredPauseEvent | null>(null);
    // The staff preview's hold card for the pause above (whiteboard episodes only).
    const [previewHold, setPreviewHold] = useState<{
      id: string;
      card: HoldCardView;
      thinkingMs: number;
      stepId?: string;
      thinking?: WhiteboardThinkingStop;
    } | null>(null);
    const [signedThinking, setSignedThinking] = useState<WhiteboardThinkingStop | null>(null);
    const leftThinking = useRef<{ key: string; remainingMs: number; keptOpen: boolean } | null>(
      null,
    );
    // Where the card of a pause stands: inside the board, or over the whole part without one.
    const [holdSlot, setHoldSlot] = useState<HTMLElement | null>(null);
    const [outlineOpen, setOutlineOpen] = useState(false);
    const beforeOutline = useRef<{
      player: WhiteboardWebPlayer | null;
      playing: boolean;
      sceneId: string | null;
      learner: string | null;
      stageId: string;
      interrupted: boolean;
      lateRun?: object;
    } | null>(null);
    const continueHold = useRef<(() => void) | undefined>(undefined);
    /** An earlier part is played on the board. Play then belongs to it. */
    const replayToggle = useRef<(() => void) | null>(null);
    const [replaying, setReplaying] = useState(false);
    const onReplay = useCallback((toggle: (() => void) | null) => {
      replayToggle.current = toggle;
      setReplaying(toggle !== null);
    }, []);
    const [partsSlot, setPartsSlot] = useState<HTMLElement | null>(null);
    const [restartSlot, setRestartSlot] = useState<HTMLElement | null>(null);
    const holdPresentations = useRef(0);
    // GTP fix-plan V1.1 A4: the scenes whose authored pause has ended (a non-Math
    // pause-and-try offers "show solution" only after it).
    const authoredPauseRef = useRef<AuthoredPauseEvent | null>(null);
    const [pauseEndedScenes, setPauseEndedScenes] = useState<ReadonlySet<string>>(() => new Set());
    const [activeActivity, setActiveActivity] = useState<ActivityEvent | null>(null);
    // GTP DG5 T5 (d-6): a TE web learner delivery (the stage-meta sidecar's answer) is a
    // capable client: its held scene shows the items card and, where allowed, "show
    // solution"; its activity outcomes go to the backend. Every other viewer: unchanged.
    const learnerStageId = stage?.id ?? currentScene?.stageId ?? '';
    const learnerDelivery = learnerStageId !== '' && isLearnerDeliveryStage(learnerStageId);
    const stageLearnerKeyNow = useStageLearnerKey(learnerStageId);
    const signedSceneId =
      learnerDelivery && currentScene?.type === 'whiteboard-episode' ? currentScene.id : '';
    const boardReadId = learnerDelivery && reviewing ? (boardSource?.id ?? '') : signedSceneId;
    const signedArtifact = useSignedWhiteboardRuntime(
      learnerStageId,
      boardReadId ? stageLearnerKeyNow : null,
    );
    const {
      delivery: signedBoard,
      leadingPause: boardPause,
      recheck: recheckSignedStep,
    } = useSignedWhiteboardStep(signedArtifact, learnerStageId, boardReadId, stageLearnerKeyNow);
    const signedStep = reviewing ? null : signedBoard;
    const leadingPause = reviewing ? null : boardPause;
    const comparingEpisode = Boolean(
      comparisonWhiteboard && !learnerDelivery && currentScene?.type === 'whiteboard-episode',
    );
    const comparison = useComparisonWhiteboardPreview(
      comparingEpisode ? comparisonWhiteboard : undefined,
      learnerStageId,
      comparingEpisode ? (currentScene?.id ?? '') : '',
    );
    const {
      preview: authorPreview,
      loading: previewLoading,
      failed: previewFailed,
      retry: retryPreview,
    } = useAuthorPreviewState(
      !learnerDelivery &&
        !comparingEpisode &&
        !whiteboardPreview &&
        boardSource?.type === 'whiteboard-episode'
        ? boardSource
        : null,
      !isOwner,
    );
    const staffPreview = comparison ?? authorPreview;
    const nativeRun =
      signedBoard?.run ??
      staffPreview?.run ??
      (currentScene?.type === 'whiteboard-episode' && !learnerDelivery && !comparingEpisode
        ? whiteboardPreview?.runForScene(currentScene.id)
        : undefined);
    const nativePlayerRef = useRef<WhiteboardWebPlayer | null>(null);
    const covered = outlineOpen || reviewing || replaying;
    const signedQuestionIdentity =
      signedStep?.activeHold?.kind === 'activity'
        ? JSON.stringify([
            stageLearnerKeyNow,
            signedStep.scene.stageId,
            signedStep.scene.id,
            signedStep.position?.versionId,
            signedStep.position?.cursorVersion,
            signedStep.activeHold.action.id,
          ])
        : null;
    const [questionDelivery, setQuestionDelivery] = useState<string | null>(null);
    const visibleDelivery = useRef({
      sceneId: currentSceneId,
      reviewing,
      covered,
      stageLearnerKeyNow,
    });
    useLayoutEffect(() => {
      visibleDelivery.current = { sceneId: currentSceneId, reviewing, covered, stageLearnerKeyNow };
    });
    useEffect(() => {
      const interrupt = () => {
        if (beforeOutline.current) beforeOutline.current.interrupted = true;
      };
      const hidden = () => {
        if (document.hidden) interrupt();
      };
      document.addEventListener('visibilitychange', hidden);
      window.addEventListener('blur', interrupt);
      return () => {
        document.removeEventListener('visibilitychange', hidden);
        window.removeEventListener('blur', interrupt);
      };
    }, []);
    // A question part covers the board: the time of a pause under it waits until the board is back.
    useLayoutEffect(() => {
      const player = nativePlayerRef.current;
      if (!player || !('suspendHold' in player)) return;
      const held = player as WhiteboardAuthorPlayer;
      held.suspendHold('quiz', reviewing);
      held.suspendHold('review', replaying);
      held.suspendHold('outline', outlineOpen);
    }, [reviewing, replaying, outlineOpen, nativeRun]);
    const visibleWhiteboardSentence = useRef<{
      stageId: string;
      sceneId: string;
      audioUrl: string;
      sentenceId: string;
    } | null>(null);
    const [finishedSignedAudio, setFinishedSignedAudio] = useState<string | null>(null);
    const [paintedSignedSentence, setPaintedSignedSentence] = useState<string | null>(null);
    const pauseStep =
      signedStep?.position && signedStep.activeHold?.kind === 'pause'
        ? signedStep.activeHold
        : null;
    const signedPause =
      leadingPause ??
      (signedStep?.position && pauseStep
        ? {
            stageId: signedStep.scene.stageId,
            sceneId: signedStep.scene.id,
            position: signedStep.position,
            action: pauseStep.action,
            autoPauseRemainingMs: pauseStep.autoPauseRemainingMs,
          }
        : null);
    const pauseReceipt =
      pauseStep && signedStep?.position
        ? JSON.stringify([
            stageLearnerKeyNow,
            signedStep.run.audioId,
            signedStep.position.lastVisibleSentenceId,
          ])
        : null;
    const reachedPause = signedWhiteboardPauseReached(
      Boolean(leadingPause),
      pauseReceipt,
      finishedSignedAudio,
      paintedSignedSentence,
    );
    const visibleSignedPause =
      signedPause && (reachedPause || signedPause.autoPauseRemainingMs !== null)
        ? signedPause
        : null;
    // A quiz keeps the board of the part before it on the screen. What waits on that board stays
    // held under the quiz: it is shown again, and answered, only on its own part.
    const ofThisPart = (sceneId: string | undefined) =>
      !boardLesson || sceneId === currentScene?.id;
    const shownPause = visibleSignedPause
      ? { ...visibleSignedPause.action, sceneId: visibleSignedPause.sceneId }
      : ofThisPart(authoredPause?.sceneId)
        ? authoredPause
        : null;
    // A retained graded attempt comes back only with the same signed hold. A quiz or
    // replacement delivery can keep the draft mounted without reusing its callbacks.
    const activityCovered =
      activeActivity !== null &&
      (!ofThisPart(activeActivity.sceneId) ||
        (learnerDelivery && boardLesson && questionDelivery !== signedQuestionIdentity));
    const foregroundActivity = activityCovered ? null : activeActivity;
    // D11: the hold card of a whiteboard learner pause, from released material only. A
    // signed hold reads its own verified cursor: the delivered program ends at the hold's
    // step. A leading pause or a cursor that no longer matches gets the generic card.
    const signedHold = visibleSignedPause
      ? signedWhiteboardHoldCard({
          sceneTitle: signedStep?.scene.title ?? currentScene?.title,
          leading: Boolean(leadingPause),
          pause: visibleSignedPause.position,
          delivered: signedStep?.position
            ? { ...signedStep.position, program: signedStep.scene.content.program }
            : null,
        })
      : null;
    const signedHoldKey = visibleSignedPause
      ? JSON.stringify([
          visibleSignedPause.stageId,
          visibleSignedPause.sceneId,
          visibleSignedPause.action.id,
          visibleSignedPause.position.versionId,
          visibleSignedPause.position.cursorVersion,
        ])
      : null;
    const shownHold: { card: HoldCardView; stepId?: string } | null =
      signedHold && signedHoldKey
        ? {
            stepId: signedHold.stepId,
            card: {
              heading: signedHold.heading,
              generic: signedHold.generic,
              question: signedHold.question,
              timerKey: signedHoldKey,
            },
          }
        : shownPause && previewHold?.id === shownPause.id
          ? previewHold
          : null;
    // A measured board shows the captions, the sound and the parts of the lesson itself.
    const measuredBoard =
      boardLesson &&
      Boolean(
        (signedBoard ?? staffPreview)?.scene.content.program?.boardView ||
        (nativeRun &&
          currentScene?.type === 'whiteboard-episode' &&
          currentScene.content.program?.boardView),
      );
    const holdCardElement = useRef<HTMLDivElement | null>(null);
    // Which side the card sits on. The board asks for the top only when it cannot scroll
    // far enough to lift the hold's ink above a card docked below (review fix CR-06).
    const [holdDock, setHoldDock] = useState<WhiteboardHoldDock>('bottom');
    // A thinking stop has a card only for a question that the board does not show.
    const framed = shownPause?.resume === 'learner' || Boolean(shownHold?.card.question);
    const shownHoldStep = shownPause && framed ? shownHold?.stepId : undefined;
    const shownHoldKey = shownPause && framed ? shownHold?.card.timerKey : undefined;
    // D14: the board camera frames the hold's own step in the band the card leaves free.
    // A hold whose step is unknown leaves the camera as it is.
    const boardHold = useMemo(
      () =>
        shownHoldKey && shownHoldStep
          ? {
              key: shownHoldKey,
              stepId: shownHoldStep,
              overlay: () => holdCardElement.current?.getBoundingClientRect() ?? null,
              element: () => holdCardElement.current,
              onDock: setHoldDock,
            }
          : undefined,
      [shownHoldKey, shownHoldStep],
    );
    const automaticPause = visibleSignedPause?.action.resume === 'auto' ? visibleSignedPause : null;
    const optionalMs = automaticPause ? optionalThinkingMs(automaticPause.action) : 0;
    // The signed server owns mandatory deadlines. Stop local requests under a cover
    // and ask for the remaining time again when the same cursor returns.
    const automaticPauseKey =
      !(covered && !optionalMs) &&
      automaticPause &&
      stageLearnerKeyNow &&
      JSON.stringify([
        stageLearnerKeyNow,
        automaticPause.stageId,
        automaticPause.sceneId,
        automaticPause.position.versionId,
        automaticPause.position.cursorVersion,
        automaticPause.action.id,
        // A corrected mandatory deadline from a signed read replaces the local display.
        optionalMs ? null : automaticPause.autoPauseRemainingMs,
      ]);
    const mandatoryWasCovered = useRef(false);
    useEffect(() => {
      if (covered && automaticPause && !optionalMs) {
        mandatoryWasCovered.current = true;
      } else if (!covered && mandatoryWasCovered.current) {
        mandatoryWasCovered.current = false;
        if (automaticPauseKey && !optionalMs) void recheckSignedStep();
      }
    }, [automaticPause, automaticPauseKey, optionalMs, recheckSignedStep, covered]);
    const signedContinuation = useRef<{
      stageId: string;
      sceneId: string;
      versionId: string;
      cursor: number;
      learner: string;
    } | null>(null);
    useEffect(() => {
      signedContinuation.current = null;
    }, [learnerStageId, boardReadId, stageLearnerKeyNow, reviewing, lessonAuto]);
    const advanceThinking = useRef<(presentation: string) => void>(() => {});
    const latestAutomaticPause = useRef({
      automaticPause,
      reachedPause,
      stageLearnerKeyNow,
      recheckSignedStep,
    });
    latestAutomaticPause.current = {
      automaticPause,
      reachedPause,
      stageLearnerKeyNow,
      recheckSignedStep,
    };
    useLayoutEffect(() => {
      const { automaticPause, reachedPause, stageLearnerKeyNow, recheckSignedStep } =
        latestAutomaticPause.current;
      if (automaticPauseKey && automaticPause && stageLearnerKeyNow) {
        let shown: WhiteboardThinkingStop | null = null;
        const end = startSignedWhiteboardAutoPause(
          automaticPause,
          stageLearnerKeyNow,
          reachedPause,
          (cursor) => {
            if (cursor !== undefined && !beforeOutline.current && !replayToggle.current)
              signedContinuation.current = {
                stageId: automaticPause.stageId,
                sceneId: automaticPause.sceneId,
                versionId: automaticPause.position.versionId,
                cursor,
                learner: stageLearnerKeyNow,
              };
            void recheckSignedStep();
          },
          () => advanceThinking.current(automaticPauseKey),
          (stop) => {
            shown = stop ?? shown;
            setSignedThinking(stop);
          },
          leftThinking.current?.key === automaticPauseKey ? leftThinking.current : undefined,
        );
        return () => {
          // A quiz over the board ends this presentation, not the learner's own time.
          if (shown)
            leftThinking.current = {
              key: automaticPauseKey,
              remainingMs: shown.remainingMs,
              keptOpen: shown.keptOpen,
            };
          end();
        };
      }
    }, [automaticPauseKey]);
    useLayoutEffect(() => {
      if (!signedThinking) return;
      if (outlineOpen) signedThinking.pause('outline');
      else signedThinking.resume('outline');
      if (replaying) signedThinking.pause('review');
      else signedThinking.resume('review');
    }, [signedThinking, outlineOpen, replaying]);
    const nativeHold = useRef<{
      actionId: string;
      resume: (options?: { recheck?: boolean }) => void;
      signedAudioUrl?: string;
    } | null>(null);
    const signedAdvance = useRef<{
      partition: string;
      idempotencyKey: string;
      pending: boolean;
    } | null>(null);
    const advanceSignedBoard = async (afterActivity = false, follow = false) => {
      const presented = signedStep?.position
        ? {
            stageId: signedStep.scene.stageId,
            sceneId: signedStep.scene.id,
            position: signedStep.position,
            actionId: signedStep.activeHold?.action.id ?? null,
          }
        : leadingPause
          ? { ...leadingPause, actionId: leadingPause.action.id }
          : null;
      if (!presented || !stageLearnerKeyNow || signedAdvance.current?.pending) return;
      const { stageId, sceneId } = presented;
      const sameScene = () => {
        const state = useStageStore.getState();
        return (
          state.stage?.id === stageId &&
          state.currentSceneId === sceneId &&
          visibleDelivery.current.stageLearnerKeyNow === stageLearnerKeyNow &&
          !visibleDelivery.current.reviewing
        );
      };
      const rechecked = afterActivity ? await recheckSignedStep() : null;
      if (
        !sameScene() ||
        (afterActivity &&
          (!signedStep?.position ||
            !rechecked?.position ||
            rechecked.scene.stageId !== stageId ||
            rechecked.scene.id !== sceneId ||
            rechecked.position.versionId !== presented.position.versionId ||
            rechecked.position.lastVisibleSentenceId !==
              signedStep.position.lastVisibleSentenceId ||
            rechecked.activeHold))
      )
        return;
      const position = afterActivity ? rechecked!.position! : presented.position;
      const actionId = afterActivity ? null : presented.actionId;
      const partition = JSON.stringify([
        stageLearnerKeyNow,
        stageId,
        sceneId,
        position.versionId,
        position.cursorVersion,
        actionId,
      ]);
      if (signedAdvance.current?.pending) return;
      const command =
        signedAdvance.current?.partition === partition
          ? signedAdvance.current
          : { partition, idempotencyKey: crypto.randomUUID(), pending: false };
      signedAdvance.current = command;
      command.pending = true;
      try {
        const response = await requestSignedWhiteboardAdvance({
          stageId,
          sceneId,
          learnerKey: stageLearnerKeyNow,
          versionId: position.versionId,
          expectedVersion: position.cursorVersion,
          idempotencyKey: command.idempotencyKey,
          activeHoldActionId: actionId,
        });
        if (!sameScene()) return;
        if (!response.ok) {
          if (response.status === 409) void recheckSignedStep();
          return;
        }
        if (signedStep && nativeHold.current?.signedAudioUrl === signedStep.run.audioId) {
          const { actionId } = nativeHold.current;
          nativeHold.current = null;
          setActiveActivity((event) => (event?.id === actionId ? null : event));
          setAuthoredPause((event) => (event?.id === actionId ? null : event));
          activeWidget.current = null;
          setWidgetDraftInput(undefined);
        }
        if (follow || afterActivity || actionId) {
          const cursor = signedContinuationCursor(await response.json().catch(() => null), {
            stageId,
            sceneId,
            position,
          });
          if (!sameScene()) return;
          if (
            cursor !== undefined &&
            !visibleDelivery.current.covered &&
            !beforeOutline.current &&
            !replayToggle.current
          )
            signedContinuation.current = {
              stageId,
              sceneId,
              versionId: position.versionId,
              cursor,
              learner: stageLearnerKeyNow,
            };
        }
        void recheckSignedStep();
      } catch {
        // The same cursor can retry this command with its original idempotency key.
      } finally {
        command.pending = false;
      }
    };
    useLayoutEffect(() => {
      advanceThinking.current = (presentation) => {
        if (
          presentation !== automaticPauseKey ||
          covered ||
          beforeOutline.current ||
          replayToggle.current ||
          useStageStore.getState().currentSceneId !== automaticPause?.sceneId
        )
          return;
        void advanceSignedBoard();
      };
    });
    const widgetTransport = useRef<WhiteboardWidgetTransport | null>(null);
    const activeWidget = useRef<{
      binding: VisibleWidgetActivity;
      input: WhiteboardWidgetDraftInput;
    } | null>(null);
    const [widgetDraftInput, setWidgetDraftInput] = useState<WhiteboardWidgetDraftInput>();
    // A late paint or message is valid only for the foreground binding that installed it.
    const foregroundWidget = () => {
      const current = activeWidget.current;
      if (
        !current ||
        visibleDelivery.current.covered ||
        beforeOutline.current ||
        replayToggle.current ||
        widgetTransport.current?.deliveryRef !== current.binding.deliveryRef
      )
        return;
      const { scope } = current.binding;
      if (
        !scope ||
        scope.stageId !== learnerStageId ||
        scope.sceneId !== currentSceneId ||
        scope.sceneId !== useStageStore.getState().currentSceneId ||
        visibleDelivery.current.stageLearnerKeyNow !== stageLearnerKeyNow ||
        (signedStep &&
          (scope.versionId !== signedStep.position?.versionId ||
            nativeHold.current?.signedAudioUrl !== signedStep.run.audioId ||
            signedStep.activeHold?.kind !== 'activity' ||
            signedStep.activeHold.action.id !== scope.activityId))
      )
        return;
      return current.input;
    };
    const bindWidgetInput = useCallback(
      (
        scope: Omit<VisibleWidgetActivity['scope'], 'attemptRef' | 'widgetId'>,
        widget: { stepId: string; widgetId: string; opIndex: number },
      ) => {
        const transport = widgetTransport.current;
        const attemptRef = getOrCreateLessonSessionId(openActivityPartition(), scope.stageId);
        if (!transport || !attemptRef) return undefined;
        const binding: VisibleWidgetActivity = {
          scope: { ...scope, attemptRef, widgetId: widget.widgetId },
          visible: true,
          deliveryRef: transport.deliveryRef,
        };
        transport.send(whiteboardHostMessage('pause', {}));
        const input = createWhiteboardWidgetDraftInput(
          binding,
          () => {
            const current = activeWidget.current?.binding;
            if (!current || current !== binding) return null;
            const delivery = visibleDelivery.current;
            return widgetTransport.current === transport &&
              !delivery.covered &&
              !beforeOutline.current &&
              !replayToggle.current &&
              delivery.sceneId === current.scope.sceneId &&
              current.scope.stageId === useStageStore.getState().stage?.id &&
              current.scope.sceneId === useStageStore.getState().currentSceneId
              ? current
              : { ...current, visible: false };
          },
          (value) =>
            transport.send(
              whiteboardHostMessage('restore-widget-input', {
                episodeId: scope.episodeId,
                ...widget,
                value,
              }),
            ),
        );
        activeWidget.current = { binding, input };
        return input;
      },
      [],
    );
    const authorPlayback = useMemo<WhiteboardAuthorPlayback | undefined>(() => {
      if (comparison && comparisonWhiteboard)
        return comparisonWhiteboardPlayback(comparison, comparisonWhiteboard);
      if (!authorPreview?.participation) return undefined;
      const { scene, versionId, participation, evidenceScope } = authorPreview;
      const { stageId, id: sceneId } = scene;
      const { program } = scene.content;
      return {
        content: scene.content,
        scope: evidenceScope,
        plan: participation,
        openRun: (request, signal) =>
          openAuthorWhiteboardRun(evidenceScope, request, signal, !isOwner),
        presentHold(action, resume, at, thinking) {
          const hold = { actionId: action.id, resume };
          nativeHold.current = hold;
          const dismiss = () => {
            if (nativeHold.current === hold) nativeHold.current = null;
          };
          if (action.type === 'pause') {
            const event = { ...action, sceneId };
            // Only what was heard before the hold is read: the hold's own step when the
            // boundary is a verified end of step, else the generic card with no target
            // and no reviewer mark. A new presentation restarts the time.
            const { card: described, staff } = authorPreviewHold({
              program,
              sceneTitle: scene.title,
              released: at,
              marks: scene.generationIssues?.find(({ code }) => code === WHITEBOARD_UNGRADED_CHECK)
                ?.boardTargets,
            });
            const view = {
              id: action.id,
              stepId: described.stepId,
              thinkingMs: optionalThinkingMs(action),
              ...(thinking ? { thinking } : {}),
              card: {
                heading: described.heading,
                generic: described.generic,
                question: described.question,
                timerKey: JSON.stringify([
                  stageId,
                  sceneId,
                  action.id,
                  versionId ?? null,
                  (holdPresentations.current += 1),
                ]),
                ...(staff ? { staff } : {}),
              },
            };
            setAuthoredPause(event);
            setPreviewHold(view);
            return () => {
              dismiss();
              setAuthoredPause((current) => (current === event ? null : current));
              setPreviewHold((current) => (current === view ? null : current));
            };
          }
          const event = { sceneId, id: action.id, action };
          const widget = participation.timeline.participation?.find(
            ({ actionId }) => actionId === action.id,
          )?.widgetInput;
          const { stageRev, sceneRev } = playbackEvidenceScope(evidenceScope);
          const input =
            widget && versionId
              ? bindWidgetInput(
                  {
                    stageId,
                    versionId,
                    sceneId,
                    episodeId: program.episodeId,
                    activityId: action.id,
                    widgetInstanceRef: JSON.stringify([
                      stageRev,
                      sceneRev,
                      program.steps.findIndex(({ id }) => id === widget.stepId),
                      widget.opIndex,
                    ]),
                  },
                  widget,
                )
              : undefined;
          setWidgetDraftInput(input);
          setActiveActivity(event);
          return () => {
            dismiss();
            if (activeWidget.current?.input === input) activeWidget.current = null;
            setWidgetDraftInput((current) => (current === input ? undefined : current));
            setActiveActivity((current) => (current === event ? null : current));
          };
        },
      };
    }, [authorPreview, bindWidgetInput, comparison, comparisonWhiteboard, isOwner]);
    const [nativeAudio] = useState(createAudioPlayer);
    const [signedAudio] = useState(createSignedStepAudio);
    const [comparisonAudio] = useState(createComparisonWhiteboardAudio);
    // Hearing an earlier part again has its own players. The lesson's recording keeps its place.
    const [replayAudio] = useState(createReplayWhiteboardAudio);
    const [nativeReplayAudio] = useState(() => createWhiteboardReplayAudio(narrationAddress));
    // GTP fix-plan V1.1 B-review minor 5: the ended pauses survive a reload resume (the tab's
    // session storage, per Stage); a scene whose kept narration ended counts as ended too.
    const pauseStageIdRef = useRef(learnerStageId);
    pauseStageIdRef.current = learnerStageId;
    useEffect(() => {
      setPauseEndedScenes(loadPauseEndedScenes(learnerStageId));
    }, [learnerStageId]);
    const markPauseEnded = useCallback((sceneId: string) => {
      rememberPauseEndedScene(pauseStageIdRef.current, sceneId);
      setPauseEndedScenes((previous) =>
        previous.has(sceneId) ? previous : new Set(previous).add(sceneId),
      );
    }, []);
    // GTP fix-plan V1.1 B2 (M03): the Stage learner grant's own key (stage-meta). The learner
    // panels are keyed by it (a new learner re-mounts them) and bind it at mount.
    // GTP remediation GT-06 (D2): a learner delivery retries the Stage's unsaved activity
    // outcomes (same submission key, same payload) on load and on reconnect, also when the
    // activity's panel is no longer on screen. No timer, no loop.
    const flushLearnerOutcomes = mode === 'playback' && learnerDelivery ? learnerStageId : null;
    useEffect(() => {
      if (!flushLearnerOutcomes) return;
      const flush = () => {
        void flushPendingActivityOutcomes(flushLearnerOutcomes, (input) =>
          // B2: an entry posts its own bound key; one written before B2 (no key) the Stage's
          // current key, whose partition holds it.
          recordActivityOutcome({
            stageId: flushLearnerOutcomes,
            learnerKey: stageLearnerKey(flushLearnerOutcomes),
            ...input,
          }).then((grade) => {
            // GTP fix-plan V1.1 D3-review-2: a flushed verified attempt on the held scene
            // re-reads it exactly like one posted from its panel (deferred while an activity
            // or a live session is open).
            void attemptReleaseRef.current.afterOutcome(input.sceneId, grade, input.activityId);
            return grade;
          }),
        );
      };
      flush();
      window.addEventListener('online', flush);
      return () => window.removeEventListener('online', flush);
    }, [flushLearnerOutcomes]);
    // B2: a `learner_changed` refusal asks stage-meta again (re-keys the panels, purges the
    // other learners' partitions).
    useEffect(() => {
      const changed = (event: Event) => {
        const stageId = (event as CustomEvent<{ stageId?: unknown }>).detail?.stageId;
        if (typeof stageId === 'string') void noteLearnerChanged(stageId);
      };
      window.addEventListener(LEARNER_CHANGED_EVENT, changed);
      return () => window.removeEventListener(LEARNER_CHANGED_EVENT, changed);
    }, []);

    // Speaking agent tracking (Issue 2)
    const [speakingAgentId, setSpeakingAgentId] = useState<string | null>(null);

    // Thinking state (Issue 5)
    const [thinkingState, setThinkingState] = useState<{
      stage: string;
      agentId?: string;
    } | null>(null);

    // Cue user state (Issue 7)
    const [isCueUser, setIsCueUser] = useState(false);

    // End flash state (Issue 3)
    const [showEndFlash, setShowEndFlash] = useState(false);
    const [endFlashSessionType, setEndFlashSessionType] = useState<'qa' | 'discussion'>(
      'discussion',
    );

    // Streaming state for stop button (Issue 1)
    const [chatIsStreaming, setChatIsStreaming] = useState(false);
    const [chatIsSoftClosing, setChatIsSoftClosing] = useState(false);
    const [softCloseDeadline, setSoftCloseDeadline] = useState<number | undefined>();
    const [chatSessionType, setChatSessionType] = useState<string | null>(null);

    // Topic pending state: session is soft-paused, bubble stays visible, waiting for user input
    const [isTopicPending, setIsTopicPending] = useState(false);

    // Active bubble ID for playback highlight in chat area (Issue 8)
    const [activeBubbleId, setActiveBubbleId] = useState<string | null>(null);

    // Scene switch confirmation dialog state
    const [pendingSceneId, setPendingSceneId] = useState<string | null>(null);
    const sceneSwitchRequestRef = useRef(0);
    const sceneSwitchConfirmingRef = useRef(false);
    const [isPresenting, setIsPresenting] = useState(false);
    const [controlsVisible, setControlsVisible] = useState(true);
    const [isPresentationInteractionActive, setIsPresentationInteractionActive] = useState(false);

    // Whiteboard state (from canvas store so AI tools can open it). W2: the shown board is
    // the lecture's own board during a lecture phase, the tutor's otherwise.
    const shownBoard = useShownBoard();
    const whiteboardOpen = shownBoard.visible;

    // Selected agents from settings store (Zustand)
    const selectedAgentIds = useSettingsStore((s) => s.selectedAgentIds);
    const ttsMuted = useSettingsStore((s) => s.ttsMuted);
    const ttsEnabled = useSettingsStore((s) => s.ttsEnabled);

    // Generate participants from selected agents
    const participants = useMemo(
      () => agentsToParticipants(selectedAgentIds, t),
      [selectedAgentIds, t],
    );

    // Resolved AgentConfig array for hooks that need full agent objects
    // Subscribe to the agents record so voiceConfig changes trigger re-resolution
    const agentsRecord = useAgentRegistry((s) => s.agents);
    const selectedAgents = useMemo(
      () =>
        selectedAgentIds.map((id) => agentsRecord[id]).filter((a): a is AgentConfig => a != null),
      [agentsRecord, selectedAgentIds],
    );

    // Discussion TTS: audio indicator state
    const [audioIndicatorState, setAudioIndicatorState] = useState<AudioIndicatorState>('idle');
    const [audioAgentId, setAudioAgentId] = useState<string | null>(null);

    const discussionTTS = useDiscussionTTS({
      enabled: ttsEnabled && !ttsMuted,
      agents: selectedAgents,
      onAudioStateChange: (agentId, state) => {
        setAudioAgentId(agentId);
        setAudioIndicatorState(state);
      },
    });

    // Pick a student agent for discussion trigger (prioritize student > non-teacher > fallback)
    const pickStudentAgent = useCallback((): string => {
      const registry = useAgentRegistry.getState();
      const agents = selectedAgentIds
        .map((id) => registry.getAgent(id))
        .filter((a): a is AgentConfig => a != null);
      const students = agents.filter((a) => a.role === 'student');
      if (students.length > 0) {
        return students[Math.floor(Math.random() * students.length)].id;
      }
      const nonTeachers = agents.filter((a) => a.role !== 'teacher');
      if (nonTeachers.length > 0) {
        return nonTeachers[Math.floor(Math.random() * nonTeachers.length)].id;
      }
      return agents[0]?.id || 'default-1';
    }, [selectedAgentIds]);

    const engineRef = useRef<PlaybackEngine | null>(null);
    const audioPlayerRef = useRef(createAudioPlayer());
    const chatAreaRef = useRef<ChatAreaRef>(null);
    const lectureSessionIdRef = useRef<string | null>(null);
    const lectureActionCounterRef = useRef(0);
    const currentPlaybackActionIndexRef = useRef<number | null>(currentPlaybackActionIndex);
    const activeSceneIdRef = useRef<string | null>(currentSceneId);
    // GTP fix-plan V1.1 D3-review-2: the latest scenes, for engine callbacks that outlive a
    // render (a released scene adopted in place keeps the engine and its callbacks).
    const scenesRef = useRef(scenes);
    scenesRef.current = scenes;

    // GTP fix-plan V1.1 D3-review M1 / D3-review-2: a released scene of the CURRENT scene is
    // adopted by the running engine in place (`adoptScene`): no rebuild, no scene switch, the
    // live lecture / Q&A session kept, play state kept. `inPlaceSceneRef` tells the engine
    // effect the store swap is already in the engine. Only when the engine refuses is it
    // rebuilt, still never as a scene switch (`sameSceneReleaseRef`), resuming at the next
    // speech after the proof activity by action id (`releaseResumeRef`).
    const inPlaceSceneRef = useRef<Scene | null>(null);
    const sameSceneReleaseRef = useRef<{ sceneId: string; autoplay: boolean } | null>(null);
    const releaseResumeRef = useRef<{ sceneId: string; actionId: string } | null>(null);
    const adoptReleasedScene = useCallback((released: Scene): boolean => {
      const engine = engineRef.current;
      if (!engine || activeSceneIdRef.current !== released.id) return false;
      if (!engine.adoptScene(released)) return false;
      inPlaceSceneRef.current = released;
      return true;
    }, []);
    const handleReleasedScene = useCallback(
      (released: Scene, anchorActionId: string | null) => {
        releaseResumeRef.current = null;
        const actions = released.actions ?? [];
        const anchor = anchorActionId ? actions.findIndex((a) => a.id === anchorActionId) : -1;
        const target = anchor >= 0 ? getNextSafeSpeechActionIndex(actions, anchor) : null;
        if (adoptReleasedScene(released)) {
          // A verified attempt's re-read that ran after its activity had already ended (a
          // late grade): the lecture goes back to the solution, in the same play state.
          const engine = engineRef.current!;
          if (target !== null && engine.canJumpToAction(target)) {
            void engine.jumpToAction(target, { autoplay: engine.getMode() === 'playing' });
          }
          return;
        }
        if (activeSceneIdRef.current === released.id) {
          sameSceneReleaseRef.current = {
            sceneId: released.id,
            autoplay: engineRef.current?.getMode() === 'playing',
          };
        }
        if (target !== null) {
          releaseResumeRef.current = { sceneId: released.id, actionId: actions[target]!.id };
        }
      },
      [adoptReleasedScene],
    );
    const attemptRelease = useAttemptRelease(
      learnerStageId,
      currentScene,
      mode === 'playback' && learnerDelivery,
      learnerDelivery ? stageLearnerKeyNow : null,
      {
        activityOpen: !!activeActivity && activeActivity.sceneId === currentScene?.id,
        live: engineMode === 'live',
        onReleased: handleReleasedScene,
      },
    );
    // D3-review-2: the in-flight grade of each open activity (Done waits for it), and the
    // activity whose Done is being settled (a second Done is ignored).
    const gradesInFlightRef = useRef(new Map<string, Promise<unknown>>());
    const settlingDoneRef = useRef<string | null>(null);
    /**
     * D3-review-2: the panel's Done (or a recap) while a verified attempt's re-read may be
     * pending: the engine stays on the activity (it never starts the held scene's next
     * action) until the re-read settles, within {@link RELEASE_WAIT_MS}. Released: the
     * engine adopts the scene in place, the store swaps, then `then` runs on the released
     * scene. Not released, timed out or nothing pending: `then` runs as today.
     */
    const attemptReleaseRef = useRef(attemptRelease);
    attemptReleaseRef.current = attemptRelease;
    const settleActivityEnd = useCallback(
      async (activityId: string, sceneId: string, then: () => void): Promise<void> => {
        // Only a held scene can be released: everywhere else the activity ends at once.
        if (!attemptReleaseRef.current.held || activeSceneIdRef.current !== sceneId) {
          then();
          return;
        }
        if (settlingDoneRef.current === activityId) return;
        settlingDoneRef.current = activityId;
        const engine = engineRef.current;
        let rebuilt = false;
        try {
          const grading = gradesInFlightRef.current.get(activityId);
          if (grading)
            await withinLimit(
              grading.catch(() => null),
              RELEASE_WAIT_MS,
            );
          // A live session holds the release (it runs when the session ends).
          const reread =
            engine && engine.getMode() !== 'live'
              ? attemptReleaseRef.current.takeRelease(sceneId)
              : null;
          const released = reread ? await withinLimit(reread, RELEASE_WAIT_MS) : null;
          // GTP fix-plan V1.1 F4-review: past the limit the lecture goes on, but the re-read is
          // kept: a late release is still adopted in place (`handleReleasedScene`, the same
          // refusal rules), unless the scene was left meanwhile.
          if (reread && !released) attemptReleaseRef.current.releaseLate(reread);
          if (released && engineRef.current === engine) {
            if (!adoptReleasedScene(released)) {
              // The engine refused: rebuilt on the released scene (never a scene switch),
              // resuming at the next speech after this activity.
              handleReleasedScene(released, activityId);
              rebuilt = true;
            }
            attemptReleaseRef.current.commitRelease(released);
          }
        } finally {
          settlingDoneRef.current = null;
        }
        if (!rebuilt && engineRef.current === engine) then();
      },
      [adoptReleasedScene, handleReleasedScene],
    );
    const discussionAbortRef = useRef<AbortController | null>(null);
    const presentationIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cursorSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingCursorRef = useRef<{ stageId: string; cursor: PlaybackCursor } | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    // Guard to prevent double flash when manual stop triggers onDiscussionEnd
    const manualStopRef = useRef(false);

    const sendMessageWithElementReference = useCallback(
      (text: string, snapshot?: ElementReferenceSendSnapshot) => {
        const observed = visibleWhiteboardSentence.current;
        const state = useStageStore.getState();
        const whiteboardObservation =
          observed &&
          observed.stageId === state.stage?.id &&
          observed.sceneId === state.currentSceneId
            ? { audioUrl: observed.audioUrl, sentenceId: observed.sentenceId }
            : undefined;
        return chatAreaRef.current?.sendMessage(
          text,
          snapshot
            ? {
                elementReference: snapshot.reference,
                whiteboardObservation,
                onResponseAccepted: (response) => {
                  const current = draftElementReferenceRef.current;
                  if (
                    !shouldClearDraftElementReference(
                      response,
                      snapshot.selectionVersion,
                      current?.selectionVersion,
                    )
                  ) {
                    return;
                  }
                  setDraftElementReference(null);
                },
              }
            : whiteboardObservation
              ? { whiteboardObservation }
              : undefined,
        );
      },
      [setDraftElementReference],
    );

    const updateCurrentPlaybackActionIndex = useCallback((actionIndex: number | null) => {
      currentPlaybackActionIndexRef.current = actionIndex;
      setCurrentPlaybackActionIndex(actionIndex);
    }, []);

    const persistCursorSafely = useCallback(
      ({ stageId, cursor }: { stageId: string; cursor: PlaybackCursor }) => {
        void saveCursor(stageId, cursor).catch((error) => {
          console.warn(`Failed to save playback cursor for stage ${stageId}:`, error);
        });
      },
      [],
    );

    const scheduleCursorSave = useCallback(
      (stageId: string, cursor: PlaybackCursor) => {
        pendingCursorRef.current = { stageId, cursor };
        if (cursorSaveTimerRef.current) clearTimeout(cursorSaveTimerRef.current);
        cursorSaveTimerRef.current = setTimeout(() => {
          cursorSaveTimerRef.current = null;
          const pending = pendingCursorRef.current;
          pendingCursorRef.current = null;
          if (pending) persistCursorSafely(pending);
        }, 1000);
      },
      [persistCursorSafely],
    );

    const actionResumeStorageKey = useMemo(
      () => getActionResumeStorageKey(stage?.id ?? currentScene?.stageId),
      [currentScene?.stageId, stage?.id],
    );

    const saveSceneResumePosition = useCallback(
      (sceneId: string | null | undefined, actionIndex: number | null | undefined) => {
        if (!sceneId || typeof window === 'undefined') return;
        // D3-review-2: the latest scenes (an engine that adopted a released scene in place
        // keeps this callback from an earlier render).
        const scene = scenesRef.current.find((s) => s.id === sceneId);
        const actions = scene?.actions ?? [];
        if (!scene || actions.length === 0) return;

        if (Number.isInteger(actionIndex) && actionIndex! >= actions.length) {
          clearActionResumePosition(window.sessionStorage, actionResumeStorageKey, sceneId);
          return;
        }

        const action = Number.isInteger(actionIndex) ? actions[actionIndex!] : null;
        if (action && action.type !== 'speech') {
          const crossedUnsafe = actions
            .slice(0, actionIndex! + 1)
            .some(isUnsafePlaybackNavigationAction);
          if (crossedUnsafe) {
            clearActionResumePosition(window.sessionStorage, actionResumeStorageKey, sceneId);
          }
          return;
        }

        const position = createActionResumePosition(actions, actionIndex);
        if (!position) return;
        if (!canJumpWithinReconstructablePrefix(actions, 0, position.actionIndex)) {
          clearActionResumePosition(window.sessionStorage, actionResumeStorageKey, sceneId);
          return;
        }
        saveActionResumePosition(window.sessionStorage, actionResumeStorageKey, sceneId, position);
      },
      [actionResumeStorageKey],
    );

    const clearSceneResumePosition = useCallback(
      (sceneId: string | null | undefined) => {
        if (!sceneId || typeof window === 'undefined') return;
        clearActionResumePosition(window.sessionStorage, actionResumeStorageKey, sceneId);
      },
      [actionResumeStorageKey],
    );
    // Monotonic counter incremented on each scene switch — used to discard stale SSE callbacks
    const sceneEpochRef = useRef(0);
    // When true, the next engine init will auto-start playback (for auto-play scene advance)
    const autoStartRef = useRef(false);
    // Discussion buffer-level pause state (distinct from soft-pause which aborts SSE)
    const [isDiscussionPaused, setIsDiscussionPaused] = useState(false);

    /**
     * Resume a soft-paused topic: re-call /chat with existing session messages.
     * The director picks the next agent to continue.
     */
    const doResumeTopic = useCallback(async () => {
      // Clear old bubble immediately — no lingering on interrupted text
      setIsTopicPending(false);
      setLiveSpeech(null);
      setSpeakingAgentId(null);
      setThinkingState({ stage: 'director' });
      setChatIsStreaming(true);
      // Transition engine back to live — onInputActivate paused it when soft-pausing,
      // so we must explicitly resume to keep engine mode in sync with the chat loop.
      engineRef.current?.resume();
      // Fire new chat round — SSE events will drive thinking → agent_start → speech
      await chatAreaRef.current?.resumeActiveSession();
    }, []);

    /** Reset all live/discussion state (shared by doSessionCleanup & onDiscussionEnd) */
    const resetLiveState = useCallback(() => {
      setLiveSpeech(null);
      setSpeakingAgentId(null);
      setSpeechProgress(null);
      setThinkingState(null);
      setIsCueUser(false);
      setIsTopicPending(false);
      setChatIsStreaming(false);
      setChatIsSoftClosing(false);
      setChatSessionType(null);
      setIsDiscussionPaused(false);
    }, []);

    /** Full scene reset (scene switch) — resetLiveState + lecture/visual state */
    const resetSceneState = useCallback(
      (initial?: { actionIndex?: number | null; lectureSpeech?: string | null }) => {
        resetLiveState();
        setPlaybackCompleted(false);
        setLectureSpeech(initial?.lectureSpeech ?? null);
        updateCurrentPlaybackActionIndex(initial?.actionIndex ?? 0);
        setSpeechProgress(null);
        setShowEndFlash(false);
        setActiveBubbleId(null);
        setDiscussionTrigger(null);
      },
      [resetLiveState, updateCurrentPlaybackActionIndex],
    );

    /** Request failure should exit live discussion UI without hard-closing the session. */
    const handleLiveSessionError = useCallback(() => {
      engineRef.current?.handleDiscussionError();
      resetLiveState();
      setActiveBubbleId(null);
    }, [resetLiveState]);

    /**
     * Unified session cleanup — called by both roundtable stop button and chat area end button.
     * Handles: engine transition, flash, roundtable state clearing.
     */
    const doSessionCleanup = useCallback(() => {
      const activeType = chatSessionType;

      // Engine cleanup — guard to avoid double flash from onDiscussionEnd
      manualStopRef.current = true;
      engineRef.current?.handleEndDiscussion();
      manualStopRef.current = false;

      // Show end flash with correct session type
      if (activeType === 'qa' || activeType === 'discussion') {
        setEndFlashSessionType(activeType);
        setShowEndFlash(true);
        setTimeout(() => setShowEndFlash(false), 1800);
      }

      // Stop any in-flight discussion TTS audio
      discussionTTS.cleanup();

      resetLiveState();
    }, [chatSessionType, resetLiveState, discussionTTS]);

    // Shared stop-discussion handler (used by both Roundtable and Canvas toolbar)
    const handleStopDiscussion = useCallback(async () => {
      await chatAreaRef.current?.stopActiveSession();
    }, []);

    const handleContinueDiscussion = useCallback(() => {
      if (chatAreaRef.current?.continueActiveSoftClosingSession()) {
        setChatIsSoftClosing(false);
        setSoftCloseDeadline(undefined);
      }
    }, []);

    /**
     * Session-stop callback from the chat layer. Runs the normal cleanup, then —
     * only when a confirmed or timed-out soft close ended a Q&A that had
     * interrupted an active lecture — auto-resumes from the saved position.
     *
     * hadLectureInterruption MUST be read before doSessionCleanup(), because
     * handleEndDiscussion() restores and clears the saved lecture position.
     */
    const handleSessionStop = useCallback(
      async (payload: SessionCleanupPayload) => {
        const engine = engineRef.current;
        const hadLectureInterruption = engine?.hasLectureInterruption() ?? false;

        doSessionCleanup();

        if (!engine) return;
        const eligible = shouldAutoResumeLecture({
          source: payload.source,
          endReason: payload.endReason,
          hadLectureInterruption,
          engineMode: engine.getMode(),
          isExhausted: engine.isExhausted(),
          playbackCompleted,
        });
        if (!eligible) return;

        // Use the restored engine position, not the stale React currentScene.
        const sceneId = engine.getCurrentSceneId();
        if (!sceneId || !chatAreaRef.current) return;

        // startLecture is async — re-check the engine is still idle AND still
        // the installed engine afterwards. A scene switch during the await
        // stops the captured engine (leaving it idle, so the mode check alone
        // passes) and installs a new one; resuming the orphan would emit
        // progress snapshots for the old scene over the new scene's cursor.
        const sessionId = await chatAreaRef.current.startLecture(sceneId);
        if (engineRef.current !== engine) {
          await chatAreaRef.current.endSession(sessionId);
          return;
        }
        if (engine.getMode() !== 'idle') {
          // The engine left idle during the async startLecture (e.g. a new live
          // session began) — tear down the lecture session we just
          // created/reactivated so it doesn't linger without playing.
          await chatAreaRef.current.endSession(sessionId);
          return;
        }
        lectureSessionIdRef.current = sessionId;
        engine.continuePlayback();
      },
      [doSessionCleanup, playbackCompleted],
    );

    // Imperative teardown so the parent can `await` SSE / engine / TTS
    // shutdown before flipping mode to 'edit'. Mirrors what the old in-
    // component `handleToggleEditMode` did, but exposed through ref so
    // the toggle lives one layer up.
    useImperativeHandle(
      ref,
      () => ({
        teardown: async () => {
          nativePlayerRef.current?.destroy();
          await chatAreaRef.current?.endActiveSession();
          if (discussionAbortRef.current) {
            discussionAbortRef.current.abort();
            discussionAbortRef.current = null;
          }
          engineRef.current?.stop();
          discussionTTS.cleanup();
          resetSceneState();
        },
        acceptInteractivePick: (pick) => interactivePickHandlerRef.current(pick),
        cancelElementPick: () => setElementPickActive(false),
      }),
      [discussionTTS, resetSceneState, setElementPickActive],
    );

    const clearPresentationIdleTimer = useCallback(() => {
      if (presentationIdleTimerRef.current) {
        clearTimeout(presentationIdleTimerRef.current);
        presentationIdleTimerRef.current = null;
      }
    }, []);

    const resetPresentationIdleTimer = useCallback(() => {
      setControlsVisible(true);
      clearPresentationIdleTimer();
      if (isPresenting && !isPresentationInteractionActive) {
        presentationIdleTimerRef.current = setTimeout(() => {
          setControlsVisible(false);
        }, 3000);
      }
    }, [clearPresentationIdleTimer, isPresenting, isPresentationInteractionActive]);

    const togglePresentation = useCallback(async () => {
      const stageElement = stageRef.current;
      if (!stageElement) return;

      try {
        if (document.fullscreenElement === stageElement) {
          // Unlock Escape key before exiting fullscreen
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (navigator as any).keyboard?.unlock?.();
          await document.exitFullscreen();
          return;
        }

        setControlsVisible(true);
        await stageElement.requestFullscreen();
        // Lock Escape key so it doesn't auto-exit fullscreen (#255)
        // Escape is handled manually in our keydown handler instead
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (navigator as any).keyboard?.lock?.(['Escape']).catch(() => {});
        setSidebarCollapsed(true);
        setChatAreaCollapsed(true);
      } catch {
        // Firefox may deny fullscreen from certain keyboard events (e.g. F11)
        console.warn('[Presentation] Fullscreen request denied — browser policy');
      }
    }, [setChatAreaCollapsed, setSidebarCollapsed]);

    useEffect(() => {
      const onFullscreenChange = () => {
        const active = document.fullscreenElement === stageRef.current;
        setIsPresenting(active);

        if (!active) {
          // Ensure keyboard unlock on any fullscreen exit
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (navigator as any).keyboard?.unlock?.();
          setControlsVisible(true);
          clearPresentationIdleTimer();
        }
      };

      document.addEventListener('fullscreenchange', onFullscreenChange);
      return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
    }, [clearPresentationIdleTimer]);

    useEffect(() => {
      if (!isPresenting) {
        setControlsVisible(true);
        clearPresentationIdleTimer();
        return;
      }

      const handleActivity = () => {
        resetPresentationIdleTimer();
      };

      window.addEventListener('mousemove', handleActivity);
      window.addEventListener('mousedown', handleActivity);
      window.addEventListener('touchstart', handleActivity);
      if (isPresentationInteractionActive) {
        setControlsVisible(true);
        clearPresentationIdleTimer();
      } else {
        resetPresentationIdleTimer();
      }

      return () => {
        window.removeEventListener('mousemove', handleActivity);
        window.removeEventListener('mousedown', handleActivity);
        window.removeEventListener('touchstart', handleActivity);
        clearPresentationIdleTimer();
      };
    }, [
      clearPresentationIdleTimer,
      isPresenting,
      isPresentationInteractionActive,
      resetPresentationIdleTimer,
    ]);

    // Initialize playback engine when scene changes
    useEffect(() => {
      // GTP fix-plan V1.1 D3-review-2: a released scene the running engine already adopted
      // in place: nothing to rebuild, no scene switch, the session and play state kept.
      if (currentScene && inPlaceSceneRef.current === currentScene) {
        inPlaceSceneRef.current = null;
        return;
      }
      inPlaceSceneRef.current = null;
      // D3-review-2: a released scene the engine refused is rebuilt, but it is the same
      // scene: never a scene switch (the live lecture / Q&A session and its state stay).
      const sameSceneRelease =
        !!currentScene &&
        sameSceneReleaseRef.current?.sceneId === currentScene.id &&
        activeSceneIdRef.current === currentScene.id
          ? sameSceneReleaseRef.current
          : null;
      sameSceneReleaseRef.current = null;
      let cancelled = false;
      const initializeScene = async () => {
        endLectureBoard(); // whiteboard plan §5.7: no lecture board rides into the next scene
        const previousSceneId = activeSceneIdRef.current;
        if (previousSceneId && previousSceneId !== currentScene?.id) {
          saveSceneResumePosition(previousSceneId, currentPlaybackActionIndexRef.current);
        }

        // Bump epoch so any stale SSE callbacks from the previous scene are discarded
        sceneEpochRef.current++;

        // Wait for an in-flight presentation action before initializing the next
        // scene against shared whiteboard state.
        if (!sameSceneRelease) {
          await chatAreaRef.current?.endActiveSession({ source: 'scene_switch' });
        }
        if (cancelled) return;

        // Also abort the engine-level discussion controller
        if (discussionAbortRef.current) {
          discussionAbortRef.current.abort();
          discussionAbortRef.current = null;
        }

        // Stop any in-flight discussion TTS audio on scene switch
        discussionTTS.cleanup();

        // D3-review M1: a scene just released after a verified attempt resumes at its mapped
        // point (by action id), before the session or stored cursor.
        const releaseResume = releaseResumeRef.current;
        releaseResumeRef.current = null;
        const releaseResumeIndex =
          currentScene && releaseResume?.sceneId === currentScene.id
            ? (currentScene.actions ?? []).findIndex((a) => a.id === releaseResume.actionId)
            : -1;
        const releasePosition =
          currentScene && releaseResumeIndex > 0
            ? createActionResumePosition(currentScene.actions ?? [], releaseResumeIndex)
            : null;
        const sessionResumeCursor = releasePosition
          ? { actionIndex: releasePosition.actionIndex, position: releasePosition }
          : currentScene && typeof window !== 'undefined'
            ? getActionResumeRestoreCursor(
                readActionResumeState(window.sessionStorage, actionResumeStorageKey),
                currentScene.id,
                currentScene.actions ?? [],
              )
            : { actionIndex: 0, position: null };
        let savedResumeActionIndex = sessionResumeCursor.actionIndex;
        const playbackStageId = stage?.id ?? currentScene?.stageId;
        if (!boardLesson && currentScene && playbackStageId && !sessionResumeCursor.position) {
          try {
            const cursor = await loadCursor(playbackStageId);
            if (
              cursor?.sceneId === currentScene.id &&
              currentScene.actions?.[cursor.actionIndex] &&
              canJumpWithinReconstructablePrefix(currentScene.actions, 0, cursor.actionIndex)
            ) {
              savedResumeActionIndex = cursor.actionIndex;
            }
          } catch (error) {
            console.warn(`Failed to load playback cursor for stage ${playbackStageId}:`, error);
          }
        }

        if (cancelled) return;

        const savedResumeAction = currentScene?.actions?.[savedResumeActionIndex];

        // Reset all roundtable/live state so scenes are fully isolated. Use the
        // saved action cursor immediately so mount/refresh cannot persist the
        // default first-speech cursor before the async engine jump finishes.
        if (!sameSceneRelease) {
          resetSceneState({
            actionIndex: savedResumeActionIndex,
            lectureSpeech:
              !boardLesson && savedResumeAction?.type === 'speech'
                ? (savedResumeAction as SpeechAction).text
                : null,
          });
        }

        // A slide scene with no actions is still playable: the engine dwells on it
        // (see resolvePlaybackCursor) so a freshly inserted / emptied blank slide
        // shows for a beat and auto-play advances past it. Non-slide scenes
        // (quiz / interactive / pbl) without timeline actions get no lecture engine
        // as before. Don't touch `autoStartRef` here: in the PENDING_SCENE_ID
        // handoff `currentScene` is null while a pending auto-start legitimately
        // waits for the next generated scene to materialize.
        const hasPlayableActions =
          !boardLesson &&
          !nativeRun &&
          !signedSceneId &&
          !comparingEpisode &&
          !!currentScene?.actions &&
          (currentScene.actions.length > 0 || currentScene.type === 'slide');
        if (!currentScene || !hasPlayableActions) {
          // Whiteboard plan §5.7 (W2, F-12): the dropped engine is stopped, so none of its
          // timers or callbacks play on after the switch.
          engineRef.current?.stop();
          engineRef.current = null;
          setEngineMode('idle');
          activeSceneIdRef.current = currentSceneId;
          if (nativeRun && autoStartRef.current) {
            autoStartRef.current = false;
            nativePlayerRef.current?.restart();
          }

          return;
        }

        // Stop previous engine
        if (engineRef.current) {
          engineRef.current.stop();
        }

        // Widget iframe messaging callback for interactive scenes, resolved lazily
        // at send time (keyed by sceneId). The interactive iframe now lives in the
        // keep-alive host (#619), which registers its postMessage callback a commit
        // after this engine is built — so resolving eagerly here would capture null
        // on a scene's first visit and silently drop every widget action. Looking it
        // up per-send always sees the live registration.
        const sceneIdForWidget = currentScene.id;
        const widgetSendMessage = (type: string, payload: Record<string, unknown>) =>
          useWidgetIframeStore.getState().getSendMessage(sceneIdForWidget)?.(type, payload);

        // Expandable whiteboard (plan §4.14, §4.9): the runtime provider of BOTH engines. It
        // reads the session's selection for this Stage when an engine asks, which is once at
        // the start of each board lifetime, so a stage-meta answer that arrives after the
        // engines exist applies from the next lifetime and never inside one. No answer, or one
        // that could not be fetched, is the legacy runtime. The canvas is given nothing: it
        // reads the runtime from the board record the engines open.
        const lectureBoardRuntime = () => lectureBoardRuntimeFor(playbackStageId ?? '');

        // Create ActionEngine for playback (with audioPlayer for TTS and widget messaging)
        const actionEngine = new ActionEngine(
          useStageStore,
          audioPlayerRef.current,
          widgetSendMessage,
          currentScene.id, // W2: its lecture board writes stop when another scene is current
          lectureBoardRuntime,
        );

        // Create new PlaybackEngine. Its callbacks are named first so that the runtime
        // provider can follow them without moving a line of them.
        const playbackCallbacks: PlaybackEngineCallbacks = {
          onModeChange: (mode) => {
            setEngineMode(mode);
          },
          onProgress: (snapshot) => {
            // Identity guard: a superseded engine (scene switch during an
            // async resume) must not publish its old scene's position over
            // the installed engine's cursor.
            if (engineRef.current !== null && engineRef.current !== engine) return;
            updateCurrentPlaybackActionIndex(snapshot.actionIndex);
            saveSceneResumePosition(snapshot.sceneId, snapshot.actionIndex);
            // GTP V1.1 P5 (D1 / FR-E11): persist armed recheck per learner partition so it
            // survives Help/Pi interrupts, slide navigation, and full page reload; clear once
            // playback advances past the recheck action.
            if (playbackStageId && snapshot.sceneId) {
              const partition = openActivityPartition();
              if (snapshot.armedRecheck) {
                saveArmedRecheck(
                  partition,
                  playbackStageId,
                  snapshot.sceneId,
                  snapshot.armedRecheck,
                );
              } else {
                const storedArmed = loadArmedRecheck(partition, playbackStageId, snapshot.sceneId);
                if (storedArmed) {
                  const latestScene =
                    scenesRef.current.find((s) => s.id === snapshot.sceneId) ?? currentScene;
                  const recheckIndex = (latestScene?.actions ?? []).findIndex(
                    (a) =>
                      a.type === 'activity' &&
                      (a as { conditional?: { after?: string } }).conditional?.after ===
                        storedArmed,
                  );
                  if (recheckIndex < 0 || snapshot.actionIndex > recheckIndex) {
                    clearArmedRecheck(partition, playbackStageId, snapshot.sceneId);
                  }
                }
              }
              scheduleCursorSave(playbackStageId, {
                sceneId: snapshot.sceneId,
                actionIndex: snapshot.actionIndex,
                updatedAt: new Date().toISOString(),
              });
            }
          },
          onSceneChange: (_sceneId) => {
            // Scene change handled by engine
          },
          onSpeechStart: (text) => {
            setLectureSpeech(text);
            // Add to lecture session with incrementing index for dedup
            // Chat area pacing is handled by the StreamBuffer (onTextReveal)
            if (lectureSessionIdRef.current) {
              const idx = lectureActionCounterRef.current++;
              const speechId = `speech-${Date.now()}`;
              chatAreaRef.current?.addLectureMessage(
                lectureSessionIdRef.current,
                { id: speechId, type: 'speech', text } as Action,
                idx,
              );
              // Track active bubble for highlight (Issue 8)
              const msgId = chatAreaRef.current?.getLectureMessageId(lectureSessionIdRef.current!);
              if (msgId) setActiveBubbleId(msgId);
            }
          },
          onSpeechEnd: () => {
            // Don't clear lectureSpeech — let it persist until the next
            // onSpeechStart replaces it or the scene transitions.
            // Clearing here causes fallback to idleText (first sentence).
            setActiveBubbleId(null);
          },
          onEffectFire: (effect: Effect) => {
            // Add to lecture session with incrementing index
            if (
              lectureSessionIdRef.current &&
              (effect.kind === 'spotlight' || effect.kind === 'laser')
            ) {
              const idx = lectureActionCounterRef.current++;
              chatAreaRef.current?.addLectureMessage(
                lectureSessionIdRef.current,
                {
                  id: `${effect.kind}-${Date.now()}`,
                  type: effect.kind,
                  elementId: effect.targetId,
                } as Action,
                idx,
              );
            }
          },
          onProactiveShow: (trigger) => {
            if (!trigger.agentId) {
              // Mutate in-place so engine.currentTrigger also gets the agentId
              // (confirmDiscussion reads agentId from the same object reference)
              trigger.agentId = pickStudentAgent();
            }
            setDiscussionTrigger(trigger);
          },
          onProactiveHide: () => {
            setDiscussionTrigger(null);
          },
          // GTP DG5-WP1/WP4: authored pauses and in-slide activities (only a development
          // Teaching Model version generates them; absent from every existing package).
          onAuthoredPauseStart: (pause) => {
            if (engineRef.current !== null && engineRef.current !== engine) return;
            authoredPauseRef.current = pause;
            setAuthoredPause(pause);
          },
          onAuthoredPauseEnd: () => {
            // GTP fix-plan V1.1 B-review minor 5: a stale engine's pause end changes nothing.
            if (engineRef.current !== null && engineRef.current !== engine) return;
            const ended = authoredPauseRef.current;
            authoredPauseRef.current = null;
            setAuthoredPause(null);
            if (ended) markPauseEnded(ended.sceneId);
          },
          onActivityStart: (activity) => {
            if (engineRef.current !== null && engineRef.current !== engine) return;
            setActiveActivity(activity);
          },
          onActivityEnd: () => setActiveActivity(null),
          onDiscussionConfirmed: (topic, prompt, agentId) => {
            // Start SSE discussion via ChatArea
            handleDiscussionSSE(topic, prompt, agentId);
          },
          onDiscussionEnd: () => {
            // Abort any active SSE
            if (discussionAbortRef.current) {
              discussionAbortRef.current.abort();
              discussionAbortRef.current = null;
            }
            setDiscussionTrigger(null);
            // Stop any in-flight discussion TTS audio
            discussionTTS.cleanup();
            // Clear roundtable state (idempotent — may already be cleared by doSessionCleanup)
            resetLiveState();
            // Only show flash for engine-initiated ends (not manual stop — that's handled by doSessionCleanup)
            if (!manualStopRef.current) {
              setEndFlashSessionType('discussion');
              setShowEndFlash(true);
              setTimeout(() => setShowEndFlash(false), 1800);
            }
            // If all actions are exhausted (discussion was the last action), mark
            // playback as completed so the bubble shows reset instead of play.
            if (engineRef.current?.isExhausted()) {
              setPlaybackCompleted(true);
            }
          },
          onUserInterrupt: (text) => {
            // User interrupted → start a discussion via chat
            const snapshot = pendingInterruptElementReferenceRef.current;
            pendingInterruptElementReferenceRef.current = undefined;
            void sendMessageWithElementReference(text, snapshot);
          },
          isAgentSelected: (agentId) => {
            const ids = useSettingsStore.getState().selectedAgentIds;
            return ids.includes(agentId);
          },
          getPlaybackSpeed: () => useSettingsStore.getState().playbackSpeed || 1,
          onComplete: () => {
            // lectureSpeech intentionally NOT cleared — last sentence stays visible
            // until scene transition (auto-play) or user restarts. Scene change
            // effect handles the reset.
            // D3-review-2: the scene's latest actions (a release may have been adopted).
            const latest = scenesRef.current.find((s) => s.id === currentScene.id) ?? currentScene;
            updateCurrentPlaybackActionIndex(latest.actions?.length ?? 0);
            clearSceneResumePosition(currentScene.id);
            if (playbackStageId) {
              clearArmedRecheck(openActivityPartition(), playbackStageId, currentScene.id);
            }
            setPlaybackCompleted(true);
            // GTP fix-plan V1.1 B-review minor 5: the scene's kept narration (a try's speech
            // cue) has ended: its "show solution" may be offered now.
            if (engineRef.current === null || engineRef.current === engine) {
              markPauseEnded(currentScene.id);
            }

            // End lecture session on playback complete
            if (lectureSessionIdRef.current) {
              chatAreaRef.current?.endSession(lectureSessionIdRef.current);
              lectureSessionIdRef.current = null;
            }
            // Auto-play: advance to next scene after a short pause
            const { autoPlayLecture } = useSettingsStore.getState();
            if (autoPlayLecture) {
              setTimeout(() => {
                // W2: a switch during the pause owns the next move (an edit of the same slide
                // rebuilds the engine and still advances).
                if (useStageStore.getState().currentSceneId !== currentScene.id) return;
                const stageState = useStageStore.getState();
                if (!useSettingsStore.getState().autoPlayLecture) return;
                const allScenes = stageState.scenes;
                const curId = stageState.currentSceneId;
                const idx = allScenes.findIndex((s) => s.id === curId);
                if (idx >= 0 && idx < allScenes.length - 1) {
                  const currentScene = allScenes[idx];
                  if (
                    currentScene.type === 'quiz' ||
                    currentScene.type === 'interactive' ||
                    currentScene.type === 'pbl'
                  ) {
                    return;
                  }
                  autoStartRef.current = true;
                  stageState.setCurrentSceneId(allScenes[idx + 1].id);
                } else if (
                  idx === allScenes.length - 1 &&
                  stageState.generatingOutlines.length > 0
                ) {
                  // Last scene exhausted but next is still generating — go to pending page
                  const currentScene = allScenes[idx];
                  if (
                    currentScene.type === 'quiz' ||
                    currentScene.type === 'interactive' ||
                    currentScene.type === 'pbl'
                  ) {
                    return;
                  }
                  autoStartRef.current = true;
                  stageState.setCurrentSceneId(PENDING_SCENE_ID);
                }
              }, 1500);
            }
          },
        };
        const engine = new PlaybackEngine(
          [currentScene],
          actionEngine,
          audioPlayerRef.current,
          playbackCallbacks,
          lectureBoardRuntime,
        );

        engineRef.current = engine;
        activeSceneIdRef.current = currentScene.id;

        // Auto-start if triggered by auto-play scene advance
        if (autoStartRef.current) {
          autoStartRef.current = false;
          (async () => {
            if (currentScene && chatAreaRef.current) {
              const sessionId = await chatAreaRef.current.startLecture(currentScene.id);
              // W2 (F-12): a switch during the await replaced this engine; it never starts.
              if (cancelled || engineRef.current !== engine) {
                await chatAreaRef.current?.endSession(sessionId);
                return;
              }
              lectureSessionIdRef.current = sessionId;
              lectureActionCounterRef.current = 0;
            }
            if (cancelled || engineRef.current !== engine) return;
            engine.start();
          })();
        } else {
          // Load saved playback state and restore position (but never auto-play; D3-review-2:
          // a same-scene release goes on playing when it was playing).
          // GTP V1.1 P5 (D1 / FR-E11): restore any durably armed recheck for this scene/learner
          // so reload, Help/Pi return, and slide navigation never skip a pending recheck.
          const rawArmed =
            playbackStageId && currentScene
              ? loadArmedRecheck(openActivityPartition(), playbackStageId, currentScene.id)
              : null;
          const savedArmedRecheck =
            rawArmed &&
            (currentScene.actions ?? []).some(
              (a) =>
                a.type === 'activity' &&
                (a as { conditional?: { after?: string } }).conditional?.after === rawArmed,
            )
              ? rawArmed
              : null;
          if (savedResumeActionIndex > 0 && engine.canJumpToAction(savedResumeActionIndex)) {
            void engine
              .jumpToAction(savedResumeActionIndex, {
                autoplay: sameSceneRelease?.autoplay === true,
                ...(savedArmedRecheck ? { armedRecheck: savedArmedRecheck } : {}),
              })
              .then((restored) => {
                if (!restored || engineRef.current !== engine) return;
                updateCurrentPlaybackActionIndex(savedResumeActionIndex);
                const action = currentScene.actions?.[savedResumeActionIndex];
                if (action?.type === 'speech') {
                  setLectureSpeech(action.text);
                }
              });
          } else if (savedArmedRecheck) {
            engine.restoreFromSnapshot({
              sceneIndex: 0,
              actionIndex: savedResumeActionIndex,
              consumedDiscussions: [],
              sceneId: currentScene.id,
              armedRecheck: savedArmedRecheck,
            });
          }
        }
      };

      void initializeScene();
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- Only re-run when scene changes, functions are stable refs
    }, [currentScene, nativeRun, signedSceneId, comparingEpisode, boardLesson]);

    // Cleanup on unmount
    useEffect(() => {
      const audioPlayer = audioPlayerRef.current;
      const chatArea = chatAreaRef.current;
      return () => {
        if (cursorSaveTimerRef.current) clearTimeout(cursorSaveTimerRef.current);
        cursorSaveTimerRef.current = null;
        const pendingCursor = pendingCursorRef.current;
        pendingCursorRef.current = null;
        if (pendingCursor) persistCursorSafely(pendingCursor);
        saveSceneResumePosition(activeSceneIdRef.current, currentPlaybackActionIndexRef.current);
        if (engineRef.current) {
          engineRef.current.stop();
        }
        audioPlayer.destroy();
        nativeAudio.destroy();
        signedAudio.stop();
        comparisonAudio.stop();
        replayAudio.stop();
        nativeReplayAudio.stop();
        if (discussionAbortRef.current) {
          discussionAbortRef.current.abort();
        }
        discussionTTS.cleanup();
        chatArea?.endActiveSession();
        clearPresentationIdleTimer();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount-only cleanup, clearPresentationIdleTimer is stable
    }, []);

    // Sync mute state from settings store to audioPlayer
    useEffect(() => {
      audioPlayerRef.current.setMuted(ttsMuted);
      nativeAudio.setMuted(ttsMuted);
      signedAudio.setMuted(ttsMuted);
      comparisonAudio.setMuted(ttsMuted);
      replayAudio.setMuted(ttsMuted);
      nativeReplayAudio.setMuted(ttsMuted);
    }, [nativeAudio, signedAudio, comparisonAudio, replayAudio, nativeReplayAudio, ttsMuted]);

    // Sync volume from settings store to audioPlayer
    const ttsVolume = useSettingsStore((s) => s.ttsVolume);
    useEffect(() => {
      if (!ttsMuted) {
        audioPlayerRef.current.setVolume(ttsVolume);
        nativeAudio.setVolume(ttsVolume);
        signedAudio.setVolume(ttsVolume);
        comparisonAudio.setVolume(ttsVolume);
        replayAudio.setVolume(ttsVolume);
        nativeReplayAudio.setVolume(ttsVolume);
      }
    }, [
      nativeAudio,
      signedAudio,
      comparisonAudio,
      replayAudio,
      nativeReplayAudio,
      ttsVolume,
      ttsMuted,
    ]);

    // Sync playback speed to audio player (for live-updating current audio)
    const playbackSpeed = useSettingsStore((s) => s.playbackSpeed);
    useEffect(() => {
      audioPlayerRef.current.setPlaybackRate(playbackSpeed);
      // GTP V1.1 E2: running effect caps, reading timers and landing drawings follow the
      // new speed in media time (also while paused).
      engineRef.current?.setPlaybackSpeed(playbackSpeed || 1);
    }, [playbackSpeed]);

    /**
     * Handle discussion SSE — POST /api/chat and push events to engine
     */
    const handleDiscussionSSE = useCallback(
      async (topic: string, prompt?: string, agentId?: string) => {
        // Start discussion display in ChatArea (lecture speech is preserved independently)
        chatAreaRef.current?.startDiscussion({
          topic,
          prompt,
          agentId: agentId || 'default-1',
        });
        // Auto-switch to chat tab when discussion starts
        chatAreaRef.current?.switchToTab('chat');
        // Immediately mark streaming for synchronized stop button
        setChatIsStreaming(true);
        setChatSessionType('discussion');
        // Optimistic thinking: show thinking dots immediately (same as onMessageSend)
        setThinkingState({ stage: 'director' });
      },
      [],
    );

    // First speech text for idle display (extracted here for playbackView)
    const firstSpeechText = useMemo(
      () =>
        currentScene?.actions?.find((a): a is SpeechAction => a.type === 'speech')?.text ?? null,
      [currentScene],
    );

    // Whether the speaking agent is a student (for bubble role derivation)
    const speakingStudentFlag = useMemo(() => {
      if (!speakingAgentId) return false;
      const agent = useAgentRegistry.getState().getAgent(speakingAgentId);
      return agent?.role !== 'teacher';
    }, [speakingAgentId]);

    // Centralised derived playback view
    const playbackView = useMemo(
      () =>
        computePlaybackView({
          engineMode,
          lectureSpeech,
          liveSpeech,
          speakingAgentId,
          thinkingState,
          isCueUser,
          isTopicPending,
          chatIsStreaming,
          discussionTrigger,
          playbackCompleted,
          idleText: firstSpeechText,
          speakingStudent: speakingStudentFlag,
          sessionType: chatSessionType,
        }),
      [
        engineMode,
        lectureSpeech,
        liveSpeech,
        speakingAgentId,
        thinkingState,
        isCueUser,
        isTopicPending,
        chatIsStreaming,
        discussionTrigger,
        playbackCompleted,
        firstSpeechText,
        speakingStudentFlag,
        chatSessionType,
      ],
    );

    const isTopicActive = playbackView.isTopicActive;

    /**
     * Gated scene switch — if a topic is active, show AlertDialog before switching.
     * Returns true if the switch was immediate, false if gated (dialog shown).
     */
    const gatedSceneSwitch = useCallback(
      async (targetSceneId: string): Promise<boolean> => {
        const requestId = ++sceneSwitchRequestRef.current;
        if (targetSceneId === currentSceneId) {
          setPendingSceneId(null);
          return false;
        }
        if (isTopicActive) {
          setPendingSceneId(targetSceneId);
          return false;
        }
        await chatAreaRef.current?.endActiveSession({ source: 'scene_switch' });
        if (requestId !== sceneSwitchRequestRef.current) return false;
        setCurrentSceneId(targetSceneId);
        return true;
      },
      [currentSceneId, isTopicActive, setCurrentSceneId],
    );

    /** User confirmed scene switch via AlertDialog */
    const confirmSceneSwitch = useCallback(async () => {
      if (!pendingSceneId) return;
      const targetSceneId = pendingSceneId;
      const requestId = ++sceneSwitchRequestRef.current;
      sceneSwitchConfirmingRef.current = true;
      setPendingSceneId(null);
      try {
        await chatAreaRef.current?.endActiveSession({ source: 'scene_switch' });
        if (requestId !== sceneSwitchRequestRef.current) return;
        doSessionCleanup();
        setCurrentSceneId(targetSceneId);
      } finally {
        sceneSwitchConfirmingRef.current = false;
      }
    }, [pendingSceneId, setCurrentSceneId, doSessionCleanup]);

    /** User cancelled scene switch via AlertDialog */
    const cancelSceneSwitch = useCallback(() => {
      sceneSwitchRequestRef.current += 1;
      setPendingSceneId(null);
    }, []);

    // play/pause toggle
    const handlePlayPause = useCallback(async () => {
      if (beforeOutline.current || visibleDelivery.current.reviewing) return;
      if (replayToggle.current) {
        replayToggle.current();
        return;
      }
      if (continueHold.current) {
        continueHold.current();
        return;
      }
      if (nativePlayerRef.current) {
        nativePlayerRef.current.playPause();
        return;
      }
      const engine = engineRef.current;
      if (!engine) return;

      const mode = engine.getMode();
      if (mode === 'playing' || mode === 'live') {
        saveSceneResumePosition(currentScene?.id, currentPlaybackActionIndexRef.current);
        engine.pause();
        // Pause lecture buffer so text stops immediately
        if (lectureSessionIdRef.current) {
          chatAreaRef.current?.pauseBuffer(lectureSessionIdRef.current);
        }
      } else if (mode === 'paused') {
        engine.resume();
        // Resume lecture buffer
        if (lectureSessionIdRef.current) {
          chatAreaRef.current?.resumeBuffer(lectureSessionIdRef.current);
        }
      } else {
        const wasCompleted = playbackCompleted;
        setPlaybackCompleted(false);
        // Starting playback - create/reuse lecture session
        if (currentScene && chatAreaRef.current) {
          const sessionId = await chatAreaRef.current.startLecture(currentScene.id);
          // W2 (F-12): a switch during the await replaced this engine; it never starts.
          if (engineRef.current !== engine) {
            await chatAreaRef.current?.endSession(sessionId);
            return;
          }
          lectureSessionIdRef.current = sessionId;
        }
        if (wasCompleted) {
          // Restart from beginning (user clicked restart after completion)
          lectureActionCounterRef.current = 0;
          engine.start();
        } else {
          // Continue from current position (e.g. after discussion end)
          engine.continuePlayback();
        }
      }
    }, [playbackCompleted, currentScene, saveSceneResumePosition]);

    // get scene information
    const isPendingScene = currentSceneId === PENDING_SCENE_ID;
    const hasNextPending = generatingOutlines.length > 0;
    // True when every outline has materialized into a scene and nothing is
    // currently generating — signals the classroom has finished and the user
    // can see a completion page. Comparing scenes.length === outlines.length
    // (rather than just `scenes.length > 0`) means a partial generation with
    // some failed outlines does not falsely trigger completion. The persisted
    // generationComplete flag also marks completion directly, so an edited
    // finished deck (e.g. a deleted slide, leaving outlines.length > scenes)
    // still reads as complete.
    const isCourseComplete =
      generationComplete ||
      (outlines.length > 0 && scenes.length === outlines.length && generatingOutlines.length === 0);
    const canAdvanceToPendingSlot = hasNextPending || isCourseComplete;

    // previous scene (gated)
    const handlePreviousScene = useCallback(() => {
      if (isPendingScene) {
        // From pending page → go to last real scene
        if (scenes.length > 0) {
          void gatedSceneSwitch(scenes[scenes.length - 1].id);
        }
        return;
      }
      const currentIndex = scenes.findIndex((s) => s.id === currentSceneId);
      if (currentIndex > 0) {
        void gatedSceneSwitch(scenes[currentIndex - 1].id);
      }
    }, [currentSceneId, gatedSceneSwitch, isPendingScene, scenes]);

    // next scene (gated)
    const handleNextScene = useCallback(() => {
      if (isPendingScene) return; // Already on pending, nowhere to go
      const currentIndex = scenes.findIndex((s) => s.id === currentSceneId);
      if (currentIndex < scenes.length - 1) {
        void gatedSceneSwitch(scenes[currentIndex + 1].id);
      } else if (canAdvanceToPendingSlot) {
        // On last real scene → advance to pending slot (generating or completion page)
        void gatedSceneSwitch(PENDING_SCENE_ID);
      }
    }, [currentSceneId, gatedSceneSwitch, canAdvanceToPendingSlot, isPendingScene, scenes]);

    const currentSceneIndex = isPendingScene
      ? scenes.length
      : scenes.findIndex((s) => s.id === currentSceneId);
    const summaryScene =
      (isPendingScene || currentSceneIndex === scenes.length - 1) && isCourseComplete
        ? scenes.at(-1)?.id
        : undefined;
    const [summary, setSummary] = useState<{
      owner: string;
      total: number;
      completion: number;
    } | null>(null);
    const rewardOwner = JSON.stringify([learnerStageId, stageLearnerKeyNow, summaryScene]);
    useEffect(() => {
      if (!learnerDelivery || !summaryScene || !stageLearnerKeyNow || activeActivity) return;
      let live = true;
      const update = () =>
        void readLessonReward({
          stageId: learnerStageId,
          sceneId: summaryScene,
          learnerKey: stageLearnerKeyNow,
        }).then((value) => {
          if (live) setSummary(value ? { ...value, owner: rewardOwner } : null);
        });
      update();
      window.addEventListener('focus', update);
      return () => {
        live = false;
        window.removeEventListener('focus', update);
      };
    }, [
      learnerStageId,
      stageLearnerKeyNow,
      summaryScene,
      learnerDelivery,
      rewardOwner,
      isPendingScene,
      activeActivity,
      playbackCompleted,
    ]);
    const totalScenesCount = scenes.length + (canAdvanceToPendingSlot ? 1 : 0);
    const showElementReference = piChatEnabled && coursewareReferenceEnabled && mode === 'playback';
    const canPickSlideElement = Boolean(
      showElementReference &&
      !whiteboardOpen &&
      currentScene?.type === 'slide' &&
      currentScene.content.type === 'slide',
    );
    const isHtmlBackedInteractiveScene = Boolean(
      currentScene?.type === 'interactive' &&
      currentScene.content.type === 'interactive' &&
      typeof currentScene.content.html === 'string' &&
      currentScene.content.html.trim().length > 0,
    );
    const canPickInteractiveComponent = Boolean(
      showElementReference && !whiteboardOpen && isHtmlBackedInteractiveScene,
    );
    const canPickElement = canPickSlideElement || canPickInteractiveComponent;

    useEffect(() => {
      if (!elementPickActive || !canPickInteractiveComponent) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setElementPickActive(false);
      };
      // An event focused inside the sandboxed iframe is handled by its picker
      // shim. This listener covers the same Escape affordance while focus is
      // still in playback chrome after the reference button arms the iframe.
      window.addEventListener('keydown', onKeyDown, true);
      return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [canPickInteractiveComponent, elementPickActive, setElementPickActive]);

    const handlePickElement = useCallback(
      (element: PPTElement) => {
        if (
          !elementPickActiveRef.current ||
          !showElementReference ||
          currentScene?.type !== 'slide' ||
          currentScene.content.type !== 'slide'
        ) {
          return;
        }
        setElementPickActive(false);
        const selectionVersion = selectionVersionRef.current + 1;
        selectionVersionRef.current = selectionVersion;
        const { displaySummary } = getSlideElementPresentation(element, t);
        setDraftElementReference({
          reference: {
            kind: 'slide_element',
            sceneId: currentScene.id,
            elementId: element.id,
          },
          selectionVersion,
          sceneOrder: currentSceneIndex >= 0 ? currentSceneIndex : currentScene.order,
          elementType: element.type,
          displaySummary,
        });
      },
      [
        currentScene,
        currentSceneIndex,
        setDraftElementReference,
        setElementPickActive,
        showElementReference,
        t,
      ],
    );

    const handlePickInteractiveComponent = useCallback(
      (pick: PlaybackInteractiveComponentPick): boolean => {
        if (
          !elementPickActiveRef.current ||
          !canPickInteractiveComponent ||
          currentScene?.type !== 'interactive' ||
          currentScene.content.type !== 'interactive' ||
          pick.sceneId !== currentScene.id
        ) {
          return false;
        }
        // Consume the owner-owned arm synchronously. The iframe host is a sibling
        // projection and may still deliver a message from its previous render
        // before React publishes the inactive state back to it.
        setElementPickActive(false);
        const selectionVersion = selectionVersionRef.current + 1;
        selectionVersionRef.current = selectionVersion;
        setDraftElementReference({
          reference: {
            kind: 'interactive_component',
            sceneId: currentScene.id,
            selector: pick.selector,
          },
          selectionVersion,
          sceneOrder: currentSceneIndex >= 0 ? currentSceneIndex : currentScene.order,
          elementType: 'interactive',
          displaySummary: pick.selector,
        });
        return true;
      },
      [
        canPickInteractiveComponent,
        currentScene,
        currentSceneIndex,
        setDraftElementReference,
        setElementPickActive,
      ],
    );
    interactivePickHandlerRef.current = handlePickInteractiveComponent;

    const handleToggleElementPick = useCallback(() => {
      if (!canPickElement) return;
      setElementPickActive((active) => !active);
    }, [canPickElement, setElementPickActive]);

    useEffect(() => {
      if (whiteboardOpen || !canPickElement) setElementPickActive(false);
    }, [canPickElement, setElementPickActive, whiteboardOpen]);

    useEffect(() => {
      if (showElementReference) return;
      setElementPickActive(false);
      setDraftElementReference(null);
    }, [setDraftElementReference, setElementPickActive, showElementReference]);

    useEffect(() => {
      if (!onInteractivePickerChange) return;
      if (
        showElementReference &&
        isHtmlBackedInteractiveScene &&
        currentScene?.type === 'interactive'
      ) {
        const selectedSelector =
          draftElementReference?.reference.kind === 'interactive_component' &&
          draftElementReference.reference.sceneId === currentScene.id
            ? draftElementReference.reference.selector
            : undefined;
        onInteractivePickerChange({
          sceneId: currentScene.id,
          active: canPickInteractiveComponent && elementPickActive,
          selectedSelector,
        });
      } else {
        onInteractivePickerChange(null);
      }
    }, [
      canPickInteractiveComponent,
      currentScene,
      draftElementReference,
      elementPickActive,
      isHtmlBackedInteractiveScene,
      onInteractivePickerChange,
      showElementReference,
    ]);

    useEffect(
      () => () => {
        onInteractivePickerChange?.(null);
      },
      [onInteractivePickerChange],
    );

    useEffect(() => {
      const previousSceneId = elementReferenceSceneIdRef.current;
      elementReferenceSceneIdRef.current = currentSceneId;
      if (previousSceneId === currentSceneId) return;
      setDraftElementReference(null);
    }, [currentSceneId, setDraftElementReference]);

    // get action information
    const totalActions = currentScene?.actions?.length || 0;
    const canJumpToAction = useCallback(
      (sceneId: string, actionIndex: number): boolean => {
        if (sceneId !== currentSceneId) return false;
        return canJumpWithinReconstructablePrefix(
          currentScene?.actions ?? [],
          currentPlaybackActionIndex,
          actionIndex,
        );
      },
      [currentPlaybackActionIndex, currentScene?.actions, currentSceneId],
    );

    const handleJumpToAction = useCallback(
      async (sceneId: string, actionIndex: number) => {
        const engine = engineRef.current;
        if (!engine || sceneId !== currentSceneId || !currentScene) return;
        const autoplay = engine.getMode() === 'playing';
        const jumped = await engine.jumpToAction(actionIndex, { autoplay });
        if (!jumped) return;
        setPlaybackCompleted(false);
        updateCurrentPlaybackActionIndex(actionIndex);
        const action = currentScene.actions?.[actionIndex];
        if (action?.type === 'speech') {
          setLectureSpeech(action.text);
        }
      },
      [currentScene, currentSceneId, updateCurrentPlaybackActionIndex],
    );

    // whiteboard toggle
    const handleWhiteboardToggle = () => {
      if (!whiteboardOpen) setElementPickActive(false);
      toggleShownBoard(shownBoard);
    };

    const isPresentationShortcutTarget = useCallback((target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;

      if (target.isContentEditable || target.closest('[contenteditable="true"]')) {
        return true;
      }

      return (
        target.closest(
          ['input', 'textarea', 'select', '[role="slider"]', 'input[type="range"]'].join(', '),
        ) !== null
      );
    }, []);

    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented) return;
        if (
          boardLesson &&
          ['s', 'c', 'm', 'arrowup', 'arrowdown'].includes(event.key.toLowerCase())
        )
          return;
        if (boardLesson && event.target instanceof Element && event.target.closest('dialog'))
          return;
        if (
          boardLesson &&
          ((event.target instanceof Element && event.target.closest('button')) ||
            currentScene?.type === 'quiz') &&
          event.key !== 'Escape'
        )
          return;
        // Let modifier-key combos (Ctrl+C, Ctrl+S, etc.) pass through to the browser
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (
          isPresentationShortcutTarget(event.target) ||
          isPresentationShortcutTarget(document.activeElement)
        ) {
          return;
        }

        switch (event.key) {
          case 'ArrowLeft':
            if (!isPresenting) return;
            event.preventDefault();
            handlePreviousScene();
            resetPresentationIdleTimer();
            break;
          case 'ArrowRight':
            if (!isPresenting) return;
            event.preventDefault();
            handleNextScene();
            resetPresentationIdleTimer();
            break;
          case ' ':
          case 'Spacebar':
            // During active QA/discussion, Roundtable owns Space for
            // buffer-level pause/resume — don't also fire engine play/pause.
            if (chatSessionType === 'qa' || chatSessionType === 'discussion') break;
            event.preventDefault();
            handlePlayPause();
            break;
          case 'Escape':
            // With keyboard.lock(), Escape no longer auto-exits fullscreen.
            // If panels are open, roundtable handles Escape (close panels).
            // If no panels are open, manually exit fullscreen.
            if (isPresenting && !isPresentationInteractionActive) {
              event.preventDefault();
              togglePresentation();
            }
            break;
          case 'ArrowUp':
            event.preventDefault();
            setTTSVolume(ttsVolume + 0.1);
            break;
          case 'ArrowDown':
            event.preventDefault();
            setTTSVolume(ttsVolume - 0.1);
            break;
          case 'm':
          case 'M':
            event.preventDefault();
            setTTSMuted(!ttsMuted);
            break;
          case 's':
          case 'S':
            event.preventDefault();
            setSidebarCollapsed(!sidebarCollapsed);
            break;
          case 'c':
          case 'C':
            event.preventDefault();
            setChatAreaCollapsed(!chatAreaCollapsed);
            break;
          default:
            break;
        }
      };

      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [
      chatSessionType,
      chatAreaCollapsed,
      boardLesson,
      currentScene?.type,
      handleNextScene,
      handlePlayPause,
      handlePreviousScene,
      isPresenting,
      isPresentationInteractionActive,
      isPresentationShortcutTarget,
      resetPresentationIdleTimer,
      setChatAreaCollapsed,
      setSidebarCollapsed,
      setTTSMuted,
      setTTSVolume,
      sidebarCollapsed,
      togglePresentation,
      ttsMuted,
      ttsVolume,
    ]);

    // Intercept F11 to use our presentation fullscreen instead of browser fullscreen
    // This way ESC can exit fullscreen (browser F11 fullscreen requires F11 to exit)
    useEffect(() => {
      const onF11 = (event: KeyboardEvent) => {
        if (event.key === 'F11') {
          event.preventDefault();
          togglePresentation();
        }
      };

      window.addEventListener('keydown', onF11);
      return () => window.removeEventListener('keydown', onF11);
    }, [togglePresentation]);

    // Map engine mode to the CanvasArea's expected engine state
    const canvasEngineState = (() => {
      switch (engineMode) {
        case 'playing':
        case 'live':
          return 'playing';
        case 'paused':
          return 'paused';
        default:
          return 'idle';
      }
    })();

    // Build discussion request for Roundtable ProactiveCard from trigger
    const discussionRequest: DiscussionAction | null = discussionTrigger
      ? {
          type: 'discussion',
          id: discussionTrigger.id,
          topic: discussionTrigger.question,
          prompt: discussionTrigger.prompt,
          agentId: discussionTrigger.agentId || 'default-1',
        }
      : null;

    // Scene viewer height — header is 80px when visible, roundtable is
    // 192px in playback mode (autonomous hides it). Mode is guaranteed
    // non-'edit' here since the parent Stage unmounts this component
    // when entering Pro mode.
    const sceneViewerHeight = (() => {
      const headerHeight = isPresenting || hideHeader ? 0 : 80;
      const roundtableHeight = mode === 'playback' && !isPresenting ? 192 : 0;
      return `calc(100% - ${headerHeight + roundtableHeight}px)`;
    })();

    const timing = useMemo(
      () => (boardLesson ? lessonTiming(scenes, currentSceneIndex) : undefined),
      [boardLesson, scenes, currentSceneIndex],
    );
    const moveLesson = (id: string, play: boolean) => {
      signedContinuation.current = null;
      const target = scenes.find((s) => s.id === id);
      nextBoard.current = play && target?.type === 'whiteboard-episode' ? id : null;
      return gatedSceneSwitch(id).then((changed) => {
        if (!changed && nextBoard.current === id) nextBoard.current = null;
        return changed;
      });
    };
    const continueLesson = () => {
      const next = scenes[currentSceneIndex + 1];
      if (next) void moveLesson(next.id, true);
      else handleNextScene();
    };
    const previewPause = previewHold && previewHold.id === shownPause?.id ? previewHold : null;
    const thinkingMs = visibleSignedPause ? optionalMs : previewPause?.thinkingMs;
    const pausePresentation = automaticPauseKey || previewPause?.card.timerKey;
    const releasable = shownPause?.resume === 'learner' || Boolean(thinkingMs);
    const continuePause = () => {
      if (!shownPause || covered || foregroundActivity || !releasable) return;
      if (visibleSignedPause) {
        void advanceSignedBoard();
        return;
      }
      const hold = nativeHold.current;
      if (hold?.actionId === shownPause.id) hold.resume();
      else engineRef.current?.continueAfterPause();
    };
    // A pause that asks for nothing graded is over when the learner presses Play, exactly as with
    // its own button. An activity, or a pause that only its owner ends, never goes on this way.
    const releasePause =
      mode === 'playback' && shownPause && !foregroundActivity && releasable
        ? continuePause
        : undefined;
    const playReleases =
      currentScene?.type === 'whiteboard-episode' && engineMode !== 'playing'
        ? releasePause
        : undefined;
    const blockedBoard =
      currentScene?.type === 'whiteboard-episode' &&
      (outlineOpen ||
        reviewing ||
        foregroundActivity ||
        shownPause ||
        (signedStep?.activeHold && engineMode === 'idle' && playbackCompleted));
    const playCommand = playReleases ?? (blockedBoard ? () => {} : undefined);
    useLayoutEffect(() => {
      continueHold.current = playCommand;
    });

    /** The time of a pause waits while something else covers its board. */
    const holdPauseTime = (reason: ThinkingHoldReason, held: boolean) => {
      const player = nativePlayerRef.current;
      if (player && 'suspendHold' in player)
        (player as WhiteboardAuthorPlayer).suspendHold(reason, held);
      if (held) signedThinking?.pause(reason);
      else signedThinking?.resume(reason);
    };
    // A deferred start must pass the same delivery checks as an immediate start.
    const consumeStart = () => {
      if (
        reviewing ||
        replayToggle.current ||
        document.hidden ||
        !currentSceneId ||
        useStageStore.getState().currentSceneId !== currentSceneId
      )
        return false;
      const follow = signedContinuation.current;
      if (
        follow &&
        signedBoard?.position &&
        currentSceneId === follow.sceneId &&
        follow.stageId === learnerStageId &&
        follow.learner === stageLearnerKeyNow &&
        follow.versionId === signedBoard.position.versionId &&
        signedBoard.position.cursorVersion === follow.cursor
      ) {
        signedContinuation.current = null;
        return lessonAuto;
      }
      if (nextBoard.current !== currentSceneId) return false;
      nextBoard.current = null;
      return true;
    };
    const openOutline = () => {
      if (beforeOutline.current) return;
      const player = nativePlayerRef.current;
      beforeOutline.current = {
        player,
        playing: player?.mode === 'playing' && !replayToggle.current,
        stageId: learnerStageId,
        learner: stageLearnerKeyNow,
        sceneId: currentSceneId,
        interrupted: document.hidden,
      };
      setOutlineOpen(true);
      player?.pause();
      holdPauseTime('outline', true);
    };
    const closeOutline = (restore = true) => {
      const before = beforeOutline.current;
      beforeOutline.current = null;
      setOutlineOpen(false);
      holdPauseTime('outline', false);
      const player = nativePlayerRef.current;
      if (
        !restore ||
        !before ||
        before.interrupted ||
        document.hidden ||
        before.sceneId !== currentSceneId ||
        before.stageId !== learnerStageId ||
        before.stageId !== useStageStore.getState().stage?.id ||
        before.learner !== stageLearnerKeyNow ||
        reviewing ||
        replayToggle.current ||
        useStageStore.getState().currentSceneId !== currentSceneId
      )
        return;
      if (before.lateRun) {
        if (player?.mode === 'idle' && before.lateRun === nativeRun && consumeStart())
          player.playPause();
        return;
      }
      if (
        before.playing &&
        before.player === player &&
        player?.mode === 'paused' &&
        !shownPause &&
        !foregroundActivity
      )
        player.playPause();
    };
    const pickPart = (id: string) => {
      const before = beforeOutline.current;
      void moveLesson(id, before?.playing ?? engineMode === 'playing').then((changed) => {
        if (beforeOutline.current === before) closeOutline(!changed);
      });
    };
    const thinkingStop = visibleSignedPause ? signedThinking : previewPause?.thinking;
    const thinkingShown =
      mode === 'playback' && !foregroundActivity && nativeRun && thinkingMs && pausePresentation;
    const thinking =
      thinkingShown && thinkingStop
        ? { stop: thinkingStop, durationMs: thinkingMs, onContinue: continuePause }
        : undefined;
    const thinkingOverlay = thinkingShown ? (
      <BoardThinkingCountdown
        key={pausePresentation}
        presentation={pausePresentation}
        durationMs={thinkingMs}
        onContinue={continuePause}
        stop={thinkingStop}
      />
    ) : null;
    const activityScene =
      scenes.find((scene) => scene.id === activeActivity?.sceneId) ?? currentScene;
    // One card at a time. It stands inside the board, so it never covers the controls below, and
    // over the whole part when there is no board: a leading pause, loading, or a failed board.
    const holdLayer =
      mode !== 'playback' || foregroundActivity || !shownPause ? null : !thinkingOverlay ? (
        <AuthoredPausePanel
          pause={shownPause}
          suspended={covered}
          card={shownHold?.card}
          cardRef={holdCardElement}
          dock={boardHold ? holdDock : 'bottom'}
          // The displayed time belongs to this presentation, not to the pause id.
          presentationKey={pausePresentation}
          remainingMs={
            automaticPause
              ? optionalMs || automaticPause.autoPauseRemainingMs
              : previewPause
                ? authoredPauseMs(shownPause)
                : undefined
          }
          onContinue={releasePause}
        />
      ) : shownHold?.card.question ? (
        <BoardHeldQuestion
          key={shownHold.card.timerKey}
          question={shownHold.card.question}
          cardRef={holdCardElement}
          dock={boardHold ? holdDock : 'top'}
        />
      ) : null;
    const playbackChrome = (
      <div
        ref={stageRef}
        className={cn(
          'flex-1 flex overflow-hidden bg-gray-50 dark:bg-gray-900',
          isPresenting && !boardLesson && !controlsVisible && 'cursor-none',
        )}
      >
        {!boardLesson && (
          <SceneSidebar
            collapsed={sidebarCollapsed}
            onCollapseChange={setSidebarCollapsed}
            onSceneSelect={gatedSceneSwitch}
            onRetryOutline={onRetryOutline}
            isCourseComplete={isCourseComplete}
          />
        )}

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0 relative">
          {/* Header — playback only. The Pro Switch fires `onEnterProMode`
            (passed by the parent Stage) which awaits our `teardown()`
            before the parent flips mode to 'edit'. */}
          {boardLesson && (
            <WhiteboardLessonHeader
              emptyTitle={t(isCourseComplete ? 'stage.courseComplete' : 'common.loading')}
              scenes={scenes}
              index={currentSceneIndex}
              back={headerBackControl}
              hideBack={hideHeader || hideHeaderBackControl || isPresenting}
              edit={!hideHeader && canEnterProMode && !isPresenting ? onEnterProMode : undefined}
              fullscreen={isPresenting}
              toggleFullscreen={togglePresentation}
              captions={captions}
              toggleCaptions={measuredBoard ? undefined : () => setCaptions((v) => !v)}
              partsSlot={measuredBoard ? setPartsSlot : undefined}
              restartSlot={measuredBoard ? setRestartSlot : undefined}
              select={pickPart}
              onOutline={(open) => (open ? openOutline() : closeOutline())}
              prev={
                currentSceneIndex > 0
                  ? () =>
                      void moveLesson(scenes[currentSceneIndex - 1]!.id, engineMode === 'playing')
                  : undefined
              }
              next={
                !isPendingScene &&
                (currentSceneIndex + 1 < scenes.length || canAdvanceToPendingSlot)
                  ? continueLesson
                  : undefined
              }
            />
          )}
          {!boardLesson && !isPresenting && !hideHeader && (
            <Header
              currentSceneTitle={
                currentScene?.title ||
                (isCourseComplete && isPendingScene
                  ? t('stage.courseComplete')
                  : currentScene
                    ? t('edit.slideInsertion.untitledPart', { order: currentSceneIndex + 1 })
                    : '')
              }
              mode={mode}
              proModeActive={proModeActive}
              canEdit={!!canEnterProMode}
              onToggleEditMode={onEnterProMode}
              backControl={headerBackControl}
              hideBackControl={hideHeaderBackControl}
              hideGlobalControls={hideHeaderGlobalControls}
              hideCourseActions={hideHeaderCourseActions}
            />
          )}

          {/* Canvas Area — playback-only renderer. The parent Stage swaps
            this whole PlaybackChromeRoot out when entering edit mode, so
            no inline branching is needed here. */}
          <div
            className="overflow-hidden relative flex-1 min-h-0 isolate"
            style={{
              height: boardLesson ? undefined : sceneViewerHeight,
            }}
            suppressHydrationWarning
          >
            {boardLesson && currentScene ? (
              <div
                className={cn('flex h-full min-h-0 flex-col lg:flex-row', reviewing && 'bg-muted')}
              >
                <div
                  className={cn(
                    'min-h-0 min-w-0 flex-1',
                    reviewing && (!nativeRun || !boardSource) && 'hidden',
                  )}
                >
                  {previewLoading || previewFailed ? (
                    <div
                      role="status"
                      className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center"
                    >
                      {t(previewLoading ? 'whiteboard.episodeLoading' : 'whiteboard.previewError')}
                      {previewFailed && (
                        <button
                          type="button"
                          className="rounded-lg bg-teal-700 px-4 py-2 text-white"
                          onClick={retryPreview}
                        >
                          {t('common.retry')}
                        </button>
                      )}
                    </div>
                  ) : boardSource && (!reviewing || nativeRun) ? (
                    <SceneProvider>
                      <SceneRenderer
                        scene={signedBoard?.scene ?? staffPreview?.scene ?? boardSource}
                        mode={mode}
                      />
                    </SceneProvider>
                  ) : null}
                </div>
                {reviewing && (
                  <section
                    className={cn(
                      'flex min-h-0 flex-col overflow-hidden border-s bg-background',
                      nativeRun && boardSource ? 'h-[56%] lg:h-full lg:w-[42%]' : 'flex-1',
                    )}
                  >
                    <div className="min-h-0 flex-1">
                      <SceneProvider>
                        <SceneRenderer scene={currentScene} mode={mode} inlinePractice />
                      </SceneProvider>
                    </div>
                    <button
                      type="button"
                      className="mx-4 my-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                      onClick={continueLesson}
                    >
                      {t(
                        currentSceneIndex + 1 < scenes.length
                          ? 'whiteboard.resumeLesson'
                          : 'stage.courseComplete',
                      )}
                    </button>
                  </section>
                )}
              </div>
            ) : (
              <CanvasArea
                currentScene={signedStep?.scene ?? staffPreview?.scene ?? currentScene}
                currentSceneIndex={currentSceneIndex}
                scenesCount={totalScenesCount}
                mode={mode}
                engineState={canvasEngineState}
                isLiveSession={
                  chatIsStreaming ||
                  chatIsSoftClosing ||
                  isTopicPending ||
                  engineMode === 'live' ||
                  !!chatSessionType
                }
                isSoftClosing={chatIsSoftClosing}
                softCloseDeadline={softCloseDeadline}
                whiteboardOpen={whiteboardOpen}
                sidebarCollapsed={sidebarCollapsed}
                chatCollapsed={chatAreaCollapsed}
                onToggleSidebar={() => setSidebarCollapsed(!sidebarCollapsed)}
                onToggleChat={() => setChatAreaCollapsed(!chatAreaCollapsed)}
                onPrevSlide={handlePreviousScene}
                onNextSlide={handleNextScene}
                onPlayPause={handlePlayPause}
                onWhiteboardClose={handleWhiteboardToggle}
                isPresenting={isPresenting}
                onTogglePresentation={togglePresentation}
                showStopDiscussion={
                  engineMode === 'live' ||
                  ((chatIsStreaming || chatIsSoftClosing) &&
                    (chatSessionType === 'qa' || chatSessionType === 'discussion'))
                }
                onStopDiscussion={handleStopDiscussion}
                onContinueDiscussion={handleContinueDiscussion}
                showElementReference={showElementReference}
                canPickSlideElement={canPickElement}
                elementPickActive={elementPickActive}
                onToggleElementPick={handleToggleElementPick}
                onPickElement={handlePickElement}
                onCancelElementPick={() => setElementPickActive(false)}
                hideToolbar={mode === 'playback' || (isPresenting && !controlsVisible)}
                isPendingScene={isPendingScene}
                isCourseComplete={isCourseComplete}
                isGenerationFailed={
                  isPendingScene && failedOutlines.some((f) => f.id === generatingOutlines[0]?.id)
                }
                onRetryGeneration={
                  onRetryOutline && generatingOutlines[0]
                    ? () => onRetryOutline(generatingOutlines[0].id)
                    : undefined
                }
              />
            )}
            {learnerDelivery &&
              !activeActivity &&
              summary?.owner === rewardOwner &&
              summary.total > 0 &&
              (isPendingScene || playbackCompleted) && (
                <div
                  role="status"
                  className="pointer-events-none absolute inset-x-0 bottom-16 z-20 mx-auto w-fit rounded-full bg-emerald-800 px-4 py-2 text-sm text-white"
                >
                  {t('activity.totalXP')} <bdi>{summary.total} XP</bdi>
                  {summary.completion > 0 && (
                    <span>
                      {' '}
                      · {t('activity.completedXP')} <bdi>{summary.completion} XP</bdi>
                    </span>
                  )}
                </div>
              )}
            {/* GTP DG5-WP1/WP4: an authored pause or an in-slide activity, over the slide. */}
            {mode === 'playback' && activeActivity && (
              <div
                className={activityCovered || replaying ? 'hidden' : 'contents'}
                inert={activityCovered || covered}
              >
                <ActivityPanel
                  key={JSON.stringify([
                    stageLearnerKeyNow,
                    activeActivity.sceneId,
                    activeActivity.id,
                    questionDelivery,
                  ])}
                  learnerKey={learnerDelivery ? stageLearnerKeyNow : null}
                  event={activeActivity}
                  widgetDraftInput={activityCovered ? undefined : widgetDraftInput}
                  stageId={stage?.id ?? currentScene?.stageId ?? ''}
                  // A native hold pauses narration while the question clock runs.
                  nativeQuestion={activityScene?.content.type === 'whiteboard-episode'}
                  autoContinueReward={Boolean(
                    boardLesson && lessonAuto && signedStep && !reviewing,
                  )}
                  lecturePaused={
                    covered ||
                    activityCovered ||
                    (currentScene?.content.type !== 'whiteboard-episode' &&
                      engineMode !== 'playing')
                  }
                  // GTP fix-plan V1.1 D1: the authored recheck placed right after this activity.
                  recheckId={authoredRecheckIdOf(
                    scenes.find((scene) => scene.id === activeActivity.sceneId)?.actions,
                    activeActivity.id,
                  )}
                  // GTP V1.1 P5 (FR-E10-01 / FR-E10-02): single verified, unambiguous learning
                  // objective ref (never falls back to sourceContentUnitIds) + explicit session id.
                  objectiveRef={attributableObjectiveRefOf(
                    scenes.find((s) => s.id === activeActivity.sceneId),
                    activeActivity.action as { objectiveRef?: unknown },
                  )}
                  lessonSessionId={getOrCreateLessonSessionId(
                    openActivityPartition(),
                    stage?.id ?? currentScene?.stageId ?? '',
                  )}
                  onDone={(activityId, options) => {
                    if (
                      activityCovered ||
                      covered ||
                      activeActivity.sceneId !== useStageStore.getState().currentSceneId
                    )
                      return;
                    const hold = nativeHold.current;
                    if (hold?.actionId === activityId) {
                      hold.resume(options);
                      return;
                    }
                    // D3-review-2: a pending verified re-read settles first (the lecture
                    // never plays the held scene's next action), then the activity ends.
                    // D1: `{ recheck: true }` (the panel's decision) plays the recheck next.
                    const sceneId = activeActivity.sceneId;
                    const activeStageId = stage?.id ?? currentScene?.stageId ?? '';
                    if (activeStageId) {
                      const partition = openActivityPartition();
                      if (options?.recheck && !activeActivity.action.conditional) {
                        saveArmedRecheck(partition, activeStageId, sceneId, activityId);
                      } else if (activeActivity.action.conditional) {
                        clearArmedRecheck(partition, activeStageId, sceneId);
                      }
                    }
                    void settleActivityEnd(activityId, sceneId, () => {
                      engineRef.current?.completeActivity(activityId, options);
                    });
                  }}
                  onRecap={() => {
                    if (
                      covered ||
                      activityCovered ||
                      activeActivity.sceneId !== useStageStore.getState().currentSceneId
                    )
                      return;
                    if (nativeHold.current?.actionId === activeActivity.id) {
                      nativePlayerRef.current?.restart();
                      return;
                    }
                    // WP7-T1: the learner's explicit choice; the slide replays from its start.
                    // D3-review-2: from the start of the released scene when one is pending.
                    const activeStageId = stage?.id ?? currentScene?.stageId ?? '';
                    if (activeStageId) {
                      clearArmedRecheck(
                        openActivityPartition(),
                        activeStageId,
                        activeActivity.sceneId,
                      );
                    }
                    void settleActivityEnd(activeActivity.id, activeActivity.sceneId, () => {
                      void engineRef.current?.jumpToAction(0, { autoplay: true });
                    });
                  }}
                  slideAssistance={
                    currentScene?.content.type === 'slide'
                      ? currentScene.content.assistance
                      : undefined
                  }
                  {...(learnerDelivery
                    ? {
                        // GT-06 (D1): the panel's stable submission key travels with the post.
                        // B4: a retake's `supersedesSubmissionKey` travels with it too.
                        gradeRemote: (input: {
                          activityId: string;
                          outcome: 'answered' | 'timed_out' | 'skipped';
                          response?: string;
                          submissionKey: string;
                          learnerKey?: string;
                          supersedesSubmissionKey?: string;
                        }) => {
                          const grading = recordActivityOutcome({
                            stageId: learnerStageId,
                            sceneId: activeActivity.sceneId,
                            ...input,
                          }).then((grade) => {
                            // C1 lead ruling (6 Dec): a recorded verified attempt in a held
                            // scene re-reads it, so its released solution appears. D3-review
                            // M1: once this activity ends, resuming after it (its action id).
                            void attemptRelease.afterOutcome(
                              activeActivity.sceneId,
                              grade,
                              activeActivity.id,
                            );
                            return grade;
                          });
                          // D3-review-2: Done waits for this grade before the lecture goes on.
                          const inFlight = gradesInFlightRef.current;
                          inFlight.set(activeActivity.id, grading);
                          void grading
                            .catch(() => null)
                            .then(() => {
                              if (inFlight.get(activeActivity.id) === grading) {
                                inFlight.delete(activeActivity.id);
                              }
                            });
                          return grading;
                        },
                      }
                    : {})}
                />
              </div>
            )}
            {holdLayer &&
              (holdSlot
                ? createPortal(
                    <div
                      hidden={replaying}
                      inert={covered}
                      className={replaying ? 'hidden' : 'contents'}
                    >
                      {holdLayer}
                    </div>,
                    holdSlot,
                  )
                : !replaying && holdLayer)}
            {mode === 'playback' && !foregroundActivity && !shownPause && attemptRelease.held && (
              <HeldScenePanel
                key={`${stageLearnerKeyNow ?? ''}:${attemptRelease.held.activityId}`}
                held={attemptRelease.held}
                pending={attemptRelease.pending}
                pauseEnded={currentScene ? pauseEndedScenes.has(currentScene.id) : false}
                proofUngradable={attemptRelease.proofUngradable}
                onShowSolution={attemptRelease.showSolution}
              />
            )}
          </div>

          {boardLesson &&
            captions &&
            !measuredBoard &&
            currentScene?.type === 'whiteboard-episode' &&
            (engineMode === 'playing' || engineMode === 'paused') &&
            lectureSpeech && (
              <div className="max-h-24 shrink-0 overflow-auto bg-background px-5 pb-3 text-center text-sm leading-relaxed">
                {lectureSpeech}
              </div>
            )}
          {/* Roundtable Area */}
          {!boardLesson && mode === 'playback' && (
            <div
              className={cn(
                'transition-opacity duration-300',
                !isPresenting && 'shrink-0',
                isPresenting && 'absolute inset-x-0 bottom-0 z-20',
              )}
            >
              <Roundtable
                mode={mode}
                hidePlaybackSpeed={Boolean(nativeRun)}
                initialParticipants={participants}
                playbackView={playbackView}
                currentSpeech={liveSpeech}
                lectureSpeech={lectureSpeech}
                idleText={firstSpeechText}
                playbackCompleted={playbackCompleted}
                discussionRequest={discussionRequest}
                engineMode={engineMode}
                isStreaming={chatIsStreaming}
                audioIndicatorState={audioIndicatorState}
                audioAgentId={audioAgentId}
                sessionType={
                  chatSessionType === 'qa'
                    ? 'qa'
                    : chatSessionType === 'discussion'
                      ? 'discussion'
                      : undefined
                }
                speakingAgentId={speakingAgentId}
                speechProgress={speechProgress}
                showEndFlash={showEndFlash}
                endFlashSessionType={endFlashSessionType}
                thinkingState={thinkingState}
                isCueUser={isCueUser}
                isSoftClosing={chatIsSoftClosing}
                softCloseDeadline={softCloseDeadline}
                isTopicPending={isTopicPending}
                onMessageSend={async (msg) => {
                  const draft = showElementReference ? draftElementReferenceRef.current : null;
                  const elementReferenceSnapshot: ElementReferenceSendSnapshot | undefined = draft
                    ? {
                        reference: draft.reference,
                        selectionVersion: draft.selectionVersion,
                      }
                    : undefined;
                  // Always clear Level-1 pause state — the closure may hold a stale
                  // isDiscussionPaused value (e.g. voice input's onTranscription callback
                  // captures onMessageSend before React re-renders with the updated state).
                  setIsDiscussionPaused(false);
                  // Clear the sticky livePausedRef so the next agent-loop buffer
                  // starts unpaused. (pauseActiveLiveBuffer sets a ref that new
                  // buffers inherit — must be cleared before sendMessage creates one.)
                  chatAreaRef.current?.resumeActiveLiveBuffer();
                  // Flush any buffered / in-flight TTS audio from the previous
                  // agent turn so it doesn't leak into the next round.
                  discussionTTS.cleanup();
                  // Clear soft-paused state — user is continuing the topic
                  if (isTopicPending) {
                    setIsTopicPending(false);
                    setLiveSpeech(null);
                    setSpeakingAgentId(null);
                  }
                  setChatIsSoftClosing(false);
                  // User interrupts during playback — handleUserInterrupt triggers
                  // onUserInterrupt callback which already calls sendMessage, so skip
                  // the direct sendMessage below to avoid sending twice.
                  // Include 'paused' because onInputActivate pauses the engine before
                  // the user finishes typing — without this the interrupt position
                  // would never be saved and resuming after QA skips to the next sentence.
                  if (
                    engineRef.current &&
                    (engineMode === 'playing' || engineMode === 'live' || engineMode === 'paused')
                  ) {
                    pendingInterruptElementReferenceRef.current = elementReferenceSnapshot;
                    try {
                      engineRef.current.handleUserInterrupt(msg);
                    } finally {
                      pendingInterruptElementReferenceRef.current = undefined;
                    }
                  } else {
                    void sendMessageWithElementReference(msg, elementReferenceSnapshot);
                  }
                  // Auto-switch to chat tab when user sends a message
                  chatAreaRef.current?.switchToTab('chat');
                  setIsCueUser(false);
                  // Immediately mark streaming for synchronized stop button
                  setChatIsStreaming(true);
                  setChatSessionType(chatSessionType || 'qa');
                  // Optimistic thinking: show thinking dots immediately so there's
                  // no blank gap between userMessage expiry and the SSE thinking event.
                  // The real SSE event will overwrite this with the same or updated value.
                  setThinkingState({ stage: 'director' });
                }}
                onDiscussionStart={() => {
                  // User clicks "Join" on ProactiveCard
                  engineRef.current?.confirmDiscussion();
                }}
                onDiscussionSkip={() => {
                  // User clicks "Skip" on ProactiveCard
                  engineRef.current?.skipDiscussion();
                }}
                onStopDiscussion={handleStopDiscussion}
                onContinueDiscussion={handleContinueDiscussion}
                onUserInputActivity={() => {
                  handleContinueDiscussion();
                }}
                onInputActivate={() => {
                  // Level-1 pause: freeze buffer tick + TTS audio while SSE keeps buffering.
                  // User resumes manually via Space / pause button after closing the input.
                  // No isDiscussionPaused guard — always attempt to pause the buffer.
                  // The return value ensures UI state stays in sync with buffer state.
                  if (chatSessionType === 'qa' || chatSessionType === 'discussion') {
                    const paused = chatAreaRef.current?.pauseActiveLiveBuffer();
                    if (paused) {
                      discussionTTS.pause();
                      setIsDiscussionPaused(true);
                    }
                  }
                  // Also pause playback engine
                  nativePlayerRef.current?.pause();
                  if (engineRef.current && (engineMode === 'playing' || engineMode === 'live')) {
                    engineRef.current.pause();
                  }
                }}
                onResumeTopic={doResumeTopic}
                onPlayPause={handlePlayPause}
                isDiscussionPaused={isDiscussionPaused}
                onDiscussionPause={() => {
                  const paused = chatAreaRef.current?.pauseActiveLiveBuffer();
                  if (paused) {
                    discussionTTS.pause();
                    setIsDiscussionPaused(true);
                  }
                }}
                onDiscussionResume={() => {
                  chatAreaRef.current?.resumeActiveLiveBuffer();
                  discussionTTS.resume();
                  setIsDiscussionPaused(false);
                }}
                totalActions={totalActions}
                currentActionIndex={currentPlaybackActionIndex ?? 0}
                currentSceneIndex={currentSceneIndex}
                scenesCount={totalScenesCount}
                whiteboardOpen={whiteboardOpen}
                sidebarCollapsed={sidebarCollapsed}
                chatCollapsed={chatAreaCollapsed}
                onToggleSidebar={() => setSidebarCollapsed(!sidebarCollapsed)}
                onToggleChat={() => setChatAreaCollapsed(!chatAreaCollapsed)}
                onPrevSlide={handlePreviousScene}
                onNextSlide={handleNextScene}
                onWhiteboardClose={handleWhiteboardToggle}
                isPresenting={isPresenting}
                controlsVisible={controlsVisible}
                onTogglePresentation={togglePresentation}
                onPresentationInteractionChange={setIsPresentationInteractionActive}
                fullscreenContainerRef={stageRef}
                showElementReference={showElementReference}
                canPickSlideElement={canPickElement}
                elementPickActive={elementPickActive}
                onToggleElementPick={handleToggleElementPick}
                elementReferencePill={
                  draftElementReference
                    ? {
                        sceneLabel: t('chat.lectureNotes.pageLabel', {
                          n: (draftElementReference.sceneOrder ?? 0) + 1,
                        }),
                        elementType:
                          draftElementReference.elementType === 'interactive'
                            ? t('edit.sceneType.interactive')
                            : getSlideElementTypeLabel(draftElementReference.elementType, t),
                        displaySummary: draftElementReference.displaySummary,
                      }
                    : undefined
                }
                onClearElementReference={() => setDraftElementReference(null)}
              />
            </div>
          )}
        </div>

        {/* Chat Area — playback / autonomous always renders it here; Pro
          (edit) mode unmounts this whole PlaybackChromeRoot, so the
          edit branch has no chat. */}
        {!boardLesson && (
          <div className="flex shrink-0">
            <ChatArea
              ref={chatAreaRef}
              width={chatAreaWidth}
              onWidthChange={setChatAreaWidth}
              collapsed={chatAreaCollapsed}
              onCollapseChange={setChatAreaCollapsed}
              activeBubbleId={activeBubbleId}
              onActiveBubble={(id) => setActiveBubbleId(id)}
              currentSceneId={currentSceneId}
              currentActionIndex={currentPlaybackActionIndex}
              canJumpToAction={canJumpToAction}
              onJumpToAction={(sceneId, actionIndex) => {
                void handleJumpToAction(sceneId, actionIndex);
              }}
              onLiveSpeech={(text, agentId) => {
                // Capture epoch at call time — discard if scene has changed since
                const epoch = sceneEpochRef.current;
                // Use queueMicrotask to let any pending scene-switch reset settle first
                queueMicrotask(() => {
                  if (sceneEpochRef.current !== epoch) return; // stale — scene changed
                  setLiveSpeech(text);
                  if (agentId !== undefined) {
                    setSpeakingAgentId(agentId);
                  }
                  if (text !== null || agentId) {
                    setChatIsStreaming(true);
                    setChatSessionType(chatAreaRef.current?.getActiveSessionType?.() ?? null);
                    setIsTopicPending(false);
                  } else if (text === null && agentId === null) {
                    setChatIsStreaming(false);
                    // Don't clear chatSessionType here — it's needed by the stop
                    // button when director cues user (cue_user → done → liveSpeech null).
                    // It gets properly cleared in doSessionCleanup and scene change.
                  }
                });
              }}
              onSpeechProgress={(ratio) => {
                const epoch = sceneEpochRef.current;
                queueMicrotask(() => {
                  if (sceneEpochRef.current !== epoch) return;
                  setSpeechProgress(ratio);
                });
              }}
              onThinking={(state) => {
                const epoch = sceneEpochRef.current;
                queueMicrotask(() => {
                  if (sceneEpochRef.current !== epoch) return;
                  setThinkingState(state);
                });
              }}
              onCueUser={(_fromAgentId, _prompt) => {
                setIsCueUser(true);
              }}
              onLiveSessionError={handleLiveSessionError}
              onSoftCloseSession={() => {
                setThinkingState(null);
                setSpeechProgress(null);
                setIsCueUser(false);
                setActiveBubbleId(null);
              }}
              onSoftClosingChange={(softClosing, deadline) => {
                setChatIsSoftClosing(softClosing);
                setSoftCloseDeadline(deadline);
              }}
              onStopSession={handleSessionStop}
              onSegmentSealed={discussionTTS.handleSegmentSealed}
              shouldHoldAfterReveal={discussionTTS.shouldHold}
            />
          </div>
        )}

        {/* Scene switch confirmation dialog */}
        <AlertDialog
          open={!!pendingSceneId}
          onOpenChange={(open) => {
            if (!open && !sceneSwitchConfirmingRef.current) cancelSceneSwitch();
          }}
        >
          <AlertDialogContent
            container={isPresenting ? stageRef.current : undefined}
            className="max-w-sm rounded-2xl p-0 overflow-hidden border-0 shadow-[0_25px_60px_-12px_rgba(0,0,0,0.15)] dark:shadow-[0_25px_60px_-12px_rgba(0,0,0,0.5)]"
          >
            <VisuallyHidden.Root>
              <AlertDialogTitle>{t('stage.confirmSwitchTitle')}</AlertDialogTitle>
            </VisuallyHidden.Root>
            {/* Top accent bar */}
            <div className="h-1 bg-gradient-to-r from-amber-400 via-orange-400 to-red-400" />

            <div className="px-6 pt-5 pb-2 flex flex-col items-center text-center">
              {/* Icon */}
              <div className="w-12 h-12 rounded-full bg-amber-50 dark:bg-amber-900/20 flex items-center justify-center mb-4 ring-1 ring-amber-200/50 dark:ring-amber-700/30">
                <AlertTriangle className="w-6 h-6 text-amber-500 dark:text-amber-400" />
              </div>
              {/* Title */}
              <h3 className="text-base font-bold text-gray-900 dark:text-gray-100 mb-1.5">
                {t('stage.confirmSwitchTitle')}
              </h3>
              {/* Description */}
              <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                {t('stage.confirmSwitchMessage')}
              </p>
            </div>

            <AlertDialogFooter className="px-6 pb-5 pt-3 flex-row gap-3">
              <AlertDialogCancel onClick={cancelSceneSwitch} className="flex-1 rounded-xl">
                {t('common.cancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={confirmSceneSwitch}
                className="flex-1 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white border-0 shadow-md shadow-amber-200/50 dark:shadow-amber-900/30"
              >
                {t('common.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
    const pdfExport =
      signedSceneId && signedArtifact && stageLearnerKeyNow
        ? { learnerKey: stageLearnerKeyNow }
        : undefined;
    if (!boardLesson && !nativeRun && !pdfExport) return playbackChrome;
    return (
      <WhiteboardEpisodePlaybackContext.Provider
        value={{
          artifact:
            signedBoard || pdfExport
              ? signedArtifact
              : (staffPreview?.artifact ?? whiteboardPreview?.artifact),
          teachingMode: stage?.teachingMode ?? 'whiteboard',
          teachingModel: staffPreview?.teachingModel ?? whiteboardPreview?.teachingModel,
          followCamera: signedBoard || staffPreview ? true : whiteboardPreview?.followCamera,
          evidenceScope:
            (isOwner ? authorPreview?.evidenceScope : undefined) ??
            (!signedStep && !staffPreview && currentScene
              ? whiteboardPreview?.evidenceScopeForScene?.(currentScene.id)
              : undefined),
          onRetryEvidence: isOwner && authorPreview ? retryPreview : undefined,
          authorPlayback,
          hold: boardHold,
          thinkingOverlay,
          thinking,
          releasePause: playCommand,
          holdSlot: boardLesson ? setHoldSlot : undefined,
          replay: signedBoard?.replay,
          replayAudio: signedBoard || staffPreview ? replayAudio : nativeReplayAudio,
          run: nativeRun,
          rasters: signedBoard ? signedBoard.rasters : staffPreview?.rasters,
          predecessors:
            signedBoard?.predecessors ??
            staffPreview?.predecessors ??
            (currentScene ? whiteboardPreview?.predecessorsForScene?.(currentScene.id) : undefined),
          audio: signedBoard ? signedAudio : staffPreview ? comparisonAudio : nativeAudio,
          pdfExport,
          rate: (boardLesson && lessonRate) || playbackSpeed || 1,
          lesson: boardLesson
            ? {
                timing,
                ...(measuredBoard && {
                  chrome: {
                    captions,
                    toggleCaptions: () => setCaptions((v) => !v),
                    muted: ttsMuted,
                    toggleMuted: () => setTTSMuted(!ttsMuted),
                    // Over a quiz the header has nothing of the board below it.
                    partsSlot: reviewing ? null : partsSlot,
                    restartSlot: reviewing ? null : restartSlot,
                  },
                }),
                reviewing,
                outlineOpen,
                firstPart: currentSceneIndex === 0,
                onReplay,
                auto: lessonAuto,
                setAuto: setLessonAuto,
                setRate: setLessonRate,
                consumeStart: () => {
                  const before = beforeOutline.current;
                  if (before && before.sceneId === currentSceneId) {
                    if (
                      nativeRun &&
                      (signedContinuation.current || nextBoard.current === currentSceneId)
                    )
                      before.lateRun = nativeRun;
                    return false;
                  }
                  return consumeStart();
                },
                onEnded: () => {
                  if (
                    !lessonAuto ||
                    reviewing ||
                    covered ||
                    foregroundActivity ||
                    shownPause ||
                    signedBoard?.activeHold ||
                    useStageStore.getState().currentSceneId !== currentSceneId
                  )
                    return;
                  if (signedBoard) {
                    if (signedBoard.position) void advanceSignedBoard(false, true);
                    return;
                  }
                  continueLesson();
                },
              }
            : undefined,
          register: (player) => {
            nativePlayerRef.current = player;
            if (player && 'suspendHold' in player) {
              const held = player as WhiteboardAuthorPlayer;
              held.suspendHold('outline', beforeOutline.current !== null);
              held.suspendHold('quiz', reviewing);
              held.suspendHold('review', replayToggle.current !== null);
            }
          },
          onPlayback: (nativeMode) => {
            if (
              boardLesson &&
              (reviewing || useStageStore.getState().currentSceneId !== currentSceneId)
            )
              return;
            if (
              nativeMode === 'playing' &&
              (beforeOutline.current?.sceneId === currentSceneId || replayToggle.current)
            ) {
              nativePlayerRef.current?.pause();
              return;
            }
            setEngineMode(nativeMode === 'finished' ? 'idle' : nativeMode);
            setPlaybackCompleted(nativeMode === 'finished');
            if (pauseReceipt)
              setFinishedSignedAudio(nativeMode === 'finished' ? pauseReceipt : null);
            if (
              signedStep &&
              nativeMode === 'finished' &&
              signedStep.activeHold?.kind === 'activity'
            ) {
              const { action, widgetInput } = signedStep.activeHold;
              nativeHold.current = {
                actionId: action.id,
                signedAudioUrl: signedStep.run.audioId,
                resume: () => void advanceSignedBoard(true),
              };
              const {
                stageId,
                id: sceneId,
                content: { program },
              } = signedStep.scene;
              const input =
                widgetInput && signedStep.position
                  ? bindWidgetInput(
                      {
                        stageId,
                        versionId: signedStep.position.versionId,
                        sceneId,
                        episodeId: program.episodeId,
                        activityId: action.id,
                        widgetInstanceRef: JSON.stringify([
                          program.steps.findIndex(({ id }) => id === widgetInput.stepId),
                          widgetInput.opIndex,
                        ]),
                      },
                      widgetInput,
                    )
                  : undefined;
              setWidgetDraftInput(input);
              setQuestionDelivery(signedQuestionIdentity);
              setActiveActivity({
                sceneId,
                id: action.id,
                action: {
                  ...signedStep.activeHold.action,
                  ...(widgetInput && {
                    whiteboardWidgetInput: {
                      stepId: widgetInput.stepId,
                      widgetId: widgetInput.widgetId,
                    },
                  }),
                },
              });
            } else if (signedStep && nativeMode === 'finished' && !signedStep.position) {
              void recheckSignedStep();
            }
          },
          onAdvanceStep:
            signedStep?.position && !signedStep.activeHold
              ? () => void advanceSignedBoard()
              : undefined,
          onSpeech: setLectureSpeech,
          onWidgetTransport:
            authorPlayback || signedStep?.activeHold?.kind === 'activity'
              ? (transport) => {
                  widgetTransport.current = transport;
                  const active = activeWidget.current;
                  if (
                    !active ||
                    !signedStep ||
                    nativeHold.current?.signedAudioUrl !== signedStep.run.audioId ||
                    signedStep.activeHold?.kind !== 'activity' ||
                    signedStep.activeHold.action.id !== active.binding.scope.activityId
                  )
                    return;
                  const widget = signedStep.activeHold.widgetInput;
                  if (!widget || widget.widgetId !== active.binding.scope.widgetId) return;
                  if (!transport) {
                    // Re-render the activity with the same stored value and an inactive frame.
                    setWidgetDraftInput({ ...active.input });
                    return;
                  }
                  const {
                    widgetId: _widget,
                    attemptRef: _attempt,
                    ...scope
                  } = active.binding.scope;
                  setWidgetDraftInput(bindWidgetInput(scope, widget));
                }
              : undefined,
          onWidgetPainted: () => foregroundWidget()?.onPainted(),
          onWidgetEvent:
            authorPlayback || signedStep?.activeHold?.kind === 'activity'
              ? (message, source) => foregroundWidget()?.receive(message, source)
              : undefined,
          onObservedSentence: signedStep
            ? (sentenceId) => {
                if (pauseReceipt)
                  setPaintedSignedSentence(
                    sentenceId === signedStep.position?.lastVisibleSentenceId ? pauseReceipt : null,
                  );
                visibleWhiteboardSentence.current = sentenceId
                  ? {
                      stageId: signedStep.scene.stageId,
                      sceneId: signedStep.scene.id,
                      audioUrl: signedStep.run.audioId,
                      sentenceId,
                    }
                  : null;
              }
            : undefined,
        }}
      >
        {playbackChrome}
      </WhiteboardEpisodePlaybackContext.Provider>
    );
  },
);
