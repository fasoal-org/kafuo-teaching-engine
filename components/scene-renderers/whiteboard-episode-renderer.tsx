'use client';

import { BoardHelpOffer, reviewSentence } from './board-help-offer';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Pause, Play, Settings2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { BoardScroll } from '@/components/whiteboard/BoardScroll';
import { boardZoomOffset, lessonTime, type LessonFlow } from '@/components/whiteboard/lesson-flow';
import { useReducedMotion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { isWhiteboardEpisodeContent, WHITEBOARD_EPISODE_FORMAT_VERSION } from '@openmaic/dsl';
import type { Scene, Stage } from '@/lib/types/stage';
import type { TeachingModelLineage } from '@/lib/types/teaching-package';
import {
  createWhiteboardWebPlayer,
  validateWhiteboardWebRun,
  type WhiteboardWebAudio,
  type WhiteboardWebNarrationRun,
  type WhiteboardWebPlaybackMode,
  type WhiteboardWebPlayer,
  type WhiteboardWebPlayerOptions,
  type WhiteboardWebRuntimeArtifact,
} from '@/lib/playback/whiteboard-episode-bridge';
import {
  createWhiteboardAuthorPlayer,
  type WhiteboardAuthorPlayback,
} from '@/lib/playback/whiteboard-author-player';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeRaster,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { useI18n } from '@/lib/hooks/use-i18n';
import {
  whiteboardEpisodePlaybackProfile,
  whiteboardEpisodePlaybackRate,
  type WhiteboardEpisodePlaybackProfile,
  type WhiteboardEpisodePlaybackRate,
} from '@/lib/playback/whiteboard-episode-rates';
import { localeDirection, supportedLocales } from '@/lib/i18n';
import {
  isWhiteboardPlayerLanguage,
  resolveWhiteboardPlayerLanguage,
  WHITEBOARD_PLAYER_LANGUAGE_KEY,
  type WhiteboardPlayerLanguage,
} from '@/packages/@openmaic/whiteboard-runtime/src/ui-language';
import {
  postWhiteboardEvidence,
  type WhiteboardEvidenceScope,
} from '@/lib/whiteboard/post-whiteboard-evidence';
import {
  reportWhiteboardEpisodeFailure,
  type WhiteboardEpisodeFailureScope,
} from '@/lib/whiteboard/whiteboard-episode-failure';
import {
  WhiteboardRuntimeHost,
  type WhiteboardWidgetEvent,
  type WhiteboardWidgetTransport,
} from './WhiteboardRuntimeHost';
import { Button } from '@/components/ui/button';
import {
  fetchWhiteboardFallback,
  type CompletedWhiteboardStep,
} from '@/lib/playback/whiteboard-fallback';
import { captureWhiteboardPdf } from '@/lib/whiteboard/whiteboard-pdf-capture';
import {
  downloadWhiteboardPdf,
  type WhiteboardPdfSession,
} from '@/lib/whiteboard/whiteboard-pdf-download';
import {
  createWhiteboardEpisodeCamera,
  type WhiteboardEpisodeViewState,
} from '@/lib/whiteboard/whiteboard-episode-camera';
import { followWhiteboardHold, type WhiteboardHoldDock } from '@/lib/playback/whiteboard-hold-card';

export type WhiteboardEpisodeScene = Extract<Scene, { type: 'whiteboard-episode' }>;

export interface WhiteboardEpisodePlaybackContextValue {
  readonly lesson?: LessonFlow;
  readonly artifact?: WhiteboardWebRuntimeArtifact;
  readonly run: WhiteboardWebNarrationRun | undefined;
  readonly teachingMode: Stage['teachingMode'];
  readonly teachingModel?: TeachingModelLineage;
  readonly predecessors?: readonly WhiteboardBridgeEpisode[];
  readonly rasters?: readonly WhiteboardBridgeRaster[];
  readonly followCamera?: boolean;
  readonly evidenceScope?: WhiteboardEvidenceScope;
  readonly onRetryEvidence?: () => void;
  readonly authorPlayback?: WhiteboardAuthorPlayback;
  /** Fixed to the visible board, independent of the ink's zoom and the controls below. */
  readonly thinkingOverlay?: ReactNode;
  /**
   * A learner hold is on screen for this step (D14). The camera frames the step's own
   * ink with the objects it pointed at, above the docked card. `overlay` reads the card's
   * rectangle when it is asked for, so the covered band is measured once, for the hold only.
   */
  readonly hold?: {
    readonly key: string;
    readonly stepId: string;
    readonly overlay: () => { top: number; bottom: number } | null;
    /** The card's own element, so its size is watched while the hold is on screen. */
    readonly element?: () => Element | null;
    /**
     * Which side the card must dock on so it does not cover the held ink. Below by
     * default; above when the board cannot scroll far enough to lift that ink over it.
     */
    readonly onDock?: (dock: WhiteboardHoldDock) => void;
  };
  readonly pdfExport?: { readonly learnerKey: string };
  readonly audio: WhiteboardWebAudio;
  readonly rate: number;
  readonly register: (player: WhiteboardWebPlayer | null) => void;
  readonly onPlayback: (mode: WhiteboardWebPlaybackMode) => void;
  readonly onSpeech: (text: string) => void;
  readonly onObservedSentence?: (sentenceId: string | null) => void;
  readonly onWidgetTransport?: (transport: WhiteboardWidgetTransport | null) => void;
  readonly onWidgetPainted?: () => void;
  readonly onAdvanceStep?: () => void;
  readonly onWidgetEvent?: (message: WhiteboardWidgetEvent, deliveryRef: object) => void;
}

export const WhiteboardEpisodePlaybackContext =
  createContext<WhiteboardEpisodePlaybackContextValue | null>(null);

export function whiteboardEpisodeForWeb(
  scene: WhiteboardEpisodeScene,
  run: WhiteboardWebNarrationRun | undefined,
  rasters?: readonly WhiteboardBridgeRaster[],
): WhiteboardBridgeEpisode | null {
  const content = scene.content;
  if (content?.type !== 'whiteboard-episode' || content.formatVersion !== 1 || !content.program) {
    return null;
  }
  const load = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', {
      episodes: [
        {
          episodeId: content.program.episodeId,
          program: content.program,
          timeline: run?.timeline,
          ...(rasters !== undefined ? { rasters: [...rasters] } : {}),
        },
      ],
    }),
  );
  return load?.kind === 'load' ? (load.episodes[0] ?? null) : null;
}

const playerLanguageOptions = supportedLocales.filter(({ code }) =>
  isWhiteboardPlayerLanguage(code),
);

function useWhiteboardPlayerControls() {
  const { t: appText, locale: appLocale } = useI18n();
  const [preference, setPreference] = useState<WhiteboardPlayerLanguage | null>(null);
  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted) return;
      try {
        const saved = window.localStorage.getItem(WHITEBOARD_PLAYER_LANGUAGE_KEY);
        if (isWhiteboardPlayerLanguage(saved)) setPreference(saved);
      } catch {
        // The selector can still be used for this player when storage is unavailable.
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const language = resolveWhiteboardPlayerLanguage(preference, appLocale);
  const { t, ready } = useTranslation(undefined, { lng: language, useSuspense: false });
  return {
    language,
    displayLocale: ready ? language : appLocale,
    t: ready ? t : appText,
    select(value: string) {
      if (!isWhiteboardPlayerLanguage(value)) return;
      setPreference(value);
      try {
        window.localStorage.setItem(WHITEBOARD_PLAYER_LANGUAGE_KEY, value);
      } catch {
        // Keep the in-memory selection.
      }
    },
  };
}

export function WhiteboardEpisodeRenderer({ scene }: { readonly scene: WhiteboardEpisodeScene }) {
  const controls = useWhiteboardPlayerControls();
  const context = useContext(WhiteboardEpisodePlaybackContext);
  const episode = useMemo(
    () => whiteboardEpisodeForWeb(scene, context?.run, context?.rasters),
    [scene, context?.run, context?.rasters],
  );
  const profile = whiteboardEpisodePlaybackProfile(
    context?.teachingMode,
    scene.content?.formatVersion,
    context?.teachingModel,
  );
  const validRun = context?.run && episode && validateWhiteboardWebRun(episode, context.run);
  const inputFailure = !context
    ? null
    : !episode
      ? 'invalid_episode'
      : context.run && !validRun
        ? 'invalid_run'
        : validRun && !context.artifact
          ? 'artifact_missing'
          : null;
  const episodeId = episode?.episodeId;
  useEffect(() => {
    if (inputFailure) {
      reportWhiteboardEpisodeFailure(inputFailure, {
        stageId: scene.stageId,
        sceneId: scene.id,
        episodeId,
      });
    }
  }, [inputFailure, scene.stageId, scene.id, episodeId]);
  const pdfButton = context?.pdfExport && context.artifact && (
    <WhiteboardPdfButton
      key={JSON.stringify([
        scene.stageId,
        scene.id,
        episodeId ?? null,
        context.run?.stepId ?? null,
        context.artifact.sha256,
        context.pdfExport.learnerKey,
      ])}
      session={{
        stageId: scene.stageId,
        sceneId: scene.id,
        episodeId,
        stepId: context.run?.stepId,
        artifact: context.artifact,
        learnerKey: context.pdfExport.learnerKey,
      }}
      t={controls.t}
    />
  );
  if (!context || !episode || !validRun || !profile) {
    const empty =
      episode &&
      episode.program.steps.every(({ ops, sentences }) => !ops.length && !sentences.length);
    return (
      <div lang={controls.displayLocale} dir={localeDirection(controls.displayLocale)}>
        <div role="status">
          {controls.t(empty ? 'whiteboard.episodeEmpty' : 'whiteboard.episodeUnavailable')}
        </div>
        {pdfButton}
      </div>
    );
  }
  return (
    <EpisodePlayer
      key={scene.stageId}
      episode={episode}
      context={context}
      profile={profile}
      failureScope={{ stageId: scene.stageId, sceneId: scene.id, episodeId: episode.episodeId }}
      evidenceScope={
        context.evidenceScope?.sceneId === scene.id &&
        context.evidenceScope.stageId === scene.stageId
          ? context.evidenceScope
          : undefined
      }
      controls={controls}
      pdfButton={pdfButton}
    />
  );
}

function WhiteboardPdfButton({
  session,
  t,
}: {
  readonly session: WhiteboardPdfSession;
  readonly t: ReturnType<typeof useWhiteboardPlayerControls>['t'];
}) {
  const active = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'idle' | 'working' | 'failed'>('idle');
  useLayoutEffect(() => () => active.current?.abort(), []);

  const download = async () => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setStatus('working');
    const saved = await downloadWhiteboardPdf(session, captureWhiteboardPdf, request.signal);
    if (request.signal.aborted) return;
    active.current = null;
    setStatus(saved ? 'idle' : 'failed');
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={download}
        disabled={status === 'working'}
        aria-busy={status === 'working'}
      >
        {t(
          status === 'working' ? 'whiteboard.episodePdfPreparing' : 'whiteboard.episodePdfDownload',
        )}
      </Button>
      {status === 'failed' && <span role="status">{t('whiteboard.episodePdfUnavailable')}</span>}
    </>
  );
}

function EpisodePlayer({
  context,
  episode,
  profile,
  failureScope,
  evidenceScope,
  controls,
  pdfButton,
}: {
  readonly context: WhiteboardEpisodePlaybackContextValue;
  readonly episode: WhiteboardBridgeEpisode;
  readonly profile: WhiteboardEpisodePlaybackProfile;
  readonly failureScope: WhiteboardEpisodeFailureScope;
  readonly evidenceScope?: WhiteboardEvidenceScope;
  readonly controls: ReturnType<typeof useWhiteboardPlayerControls>;
  readonly pdfButton?: ReactNode;
}) {
  const { t, displayLocale } = controls;
  const transport = useRef<((message: WhiteboardHostMessage) => void) | null>(null);
  const latest = useRef(context);
  useLayoutEffect(() => {
    latest.current = context;
  }, [context]);
  const player = useRef<WhiteboardWebPlayer | null>(null);
  const camera = useRef<ReturnType<typeof createWhiteboardEpisodeCamera> | null>(null);
  // Counts camera creations, so a hold shown before the board was ready is framed once it is.
  const [cameraEpoch, setCameraEpoch] = useState(0);
  const [view, setView] = useState<WhiteboardEpisodeViewState>({ top: 0, maxTop: 0 });
  const [mode, setMode] = useState<WhiteboardWebPlaybackMode>('idle');
  const [audioFailed, setAudioFailed] = useState(false);
  const [attached, setAttached] = useState(false);
  const [still, setStill] = useState<{
    run: WhiteboardWebNarrationRun | undefined;
    bands: NonNullable<Awaited<ReturnType<typeof fetchWhiteboardFallback>>>;
  } | null>(null);
  const fallbackRequest = useRef<AbortController | null>(null);
  const replayCount = useRef(0);
  const observed = useRef<string | null>(null);
  const [reviewText, setReviewText] = useState<string | null>(null);
  const [review, setReview] = useState<'idle' | 'offer' | 'guide' | 'closed'>('idle');
  const completedStep = useRef<CompletedWhiteboardStep | null>(null);
  const lesson = context.lesson;
  const [seconds, setSeconds] = useState(0);
  const [exploring, setExploring] = useState(false);
  const [settings, setSettings] = useState(false);
  const [zoom, setZoom] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el)
      el.scrollLeft = zoom
        ? boardZoomOffset(episode.program.lang, el.scrollWidth, el.clientWidth)
        : 0;
  }, [zoom, episode.episodeId, episode.program.lang]);
  const [auto, setAuto] = useState(true);
  const [selectedRate, setSelectedRate] = useState<WhiteboardEpisodePlaybackRate>();
  const rate = whiteboardEpisodePlaybackRate(profile, selectedRate ?? context.rate);
  const latestRate = useRef(rate);
  useLayoutEffect(() => {
    latestRate.current = rate;
    player.current?.setRate(rate);
  }, [rate]);
  const reduced = useReducedMotion() === true;
  const { run, audio, authorPlayback, artifact, predecessors } = context;
  const delivery = useMemo(
    () => ({ artifact, episode, predecessors }),
    [artifact, episode, predecessors],
  );
  const [failedDelivery, setFailedDelivery] = useState<typeof delivery | null>(null);
  const fallback = still && still.run === run ? still.bands : null;
  const restrictedControls = run?.stepId !== undefined || authorPlayback !== undefined;
  const waitingForBoard =
    restrictedControls &&
    !attached &&
    !fallback &&
    artifact !== undefined &&
    failedDelivery !== delivery;
  const learnerKey = context.pdfExport?.learnerKey;
  useLayoutEffect(() => {
    replayCount.current = 0;
    observed.current = null;
  }, [failureScope.sceneId, failureScope.stageId, learnerKey, run]);
  useLayoutEffect(() => {
    completedStep.current = null;
    return () => fallbackRequest.current?.abort();
  }, [failureScope.sceneId, failureScope.stageId, learnerKey]);
  useLayoutEffect(() => () => fallbackRequest.current?.abort(), [run]);

  const recover = () => {
    const evidence = completedStep.current;
    if (!evidence || !learnerKey || !context.artifact) return;
    fallbackRequest.current?.abort();
    const request = new AbortController();
    fallbackRequest.current = request;
    void fetchWhiteboardFallback(
      failureScope.stageId,
      failureScope.sceneId,
      learnerKey,
      context.artifact.sha256,
      evidence,
      request.signal,
    ).then(
      (bands) => {
        if (!request.signal.aborted && bands) setStill({ run, bands });
      },
      () => {},
    );
  };

  // Reset playback controls before rendering a replacement player. Keep the
  // board, rate selection and transport mounted across narration runs.
  const [previous, setPrevious] = useState({ run, audio, authorPlayback, episode, profile });
  if (
    previous.run !== run ||
    previous.audio !== audio ||
    previous.authorPlayback !== authorPlayback ||
    previous.episode !== episode ||
    previous.profile !== profile
  ) {
    setReviewText(null);
    setReview('idle');
    setPrevious({ run, audio, authorPlayback, episode, profile });
    setSeconds(0);
    setExploring(false);
    setSettings(false);
    if (run) {
      setAudioFailed(false);
      setAuto(true);
      setMode('idle');
    }
  }

  useLayoutEffect(() => {
    if (!run) return;
    const options: WhiteboardWebPlayerOptions = {
      episode,
      run,
      audio,
      profile,
      initialRate: latestRate.current,
      send: (message) => {
        transport.current?.(message);
        if (message.kind === 'seek') camera.current?.start('episodeTimeMs' in message ? message.episodeTimeMs : 0);
      },
      onPlayback: (next) => {
        camera.current?.setPaused(next === 'paused' || next === 'finished');
        if (next === 'playing') {
          setReview((old) => (old === 'idle' ? old : 'closed'));
          setExploring(false);
          setSettings(false);
        }
        if (next === 'finished') setSeconds(Math.floor((run.windows.at(-1)?.endMs ?? 0) / 1000));
        setMode(next);
        latest.current.onPlayback(next);
      },
      onSentence: (_id, text) => latest.current.onSpeech(text),
      onNarrationEnd: () => latest.current.lesson?.onEnded(),
      onClockReading: ({ episodeTimeMs }) => {
        camera.current?.tick(episodeTimeMs);
        if (latest.current.lesson) setSeconds(Math.floor(episodeTimeMs / 1000));
      },
      onAudioFailure: () => setAudioFailed(true),
    };
    const controller = authorPlayback
      ? createWhiteboardAuthorPlayer(options, authorPlayback)
      : createWhiteboardWebPlayer(options);
    player.current = controller;
    if (restrictedControls && transport.current && latest.current.lesson?.consumeStart())
      controller.playPause();
    if (!restrictedControls) latest.current.register(controller);
    else if (transport.current) latest.current.register(controller);
    return () => {
      controller.destroy();
      latest.current.register(null);
      player.current = null;
    };
  }, [audio, authorPlayback, episode, profile, restrictedControls, run]);

  useEffect(() => player.current?.setReducedMotion(reduced), [reduced, episode]);

  const reviewing = lesson?.reviewing;
  useLayoutEffect(() => {
    if (reviewing) {
      player.current?.pause();
      camera.current?.frameReview();
    }
  }, [reviewing]);
  const hold = context.hold;
  useLayoutEffect(() => {
    const followed = camera.current;
    // `cameraEpoch` brings this effect back when the camera is created after the hold.
    if (!hold || !followed) return;
    const board = viewport.current;
    // The card is already laid out: this effect runs after the commit that showed it. The
    // band is measured for the side the card is on, counted once. A step measured after
    // the hold opened is framed by the camera itself, which then tells this host, so the
    // card moves with no resize (second review R2-08).
    const following = followWhiteboardHold({
      camera: followed,
      stepId: hold.stepId,
      board: () => board?.getBoundingClientRect(),
      card: hold.overlay,
      container: () => {
        const card = hold.element?.();
        return card instanceof HTMLElement ? card.offsetParent?.getBoundingClientRect() : undefined;
      },
      onDock: hold.onDock,
      afterPaint: (run) => {
        const id = requestAnimationFrame(run);
        return () => cancelAnimationFrame(id);
      },
    });
    const frame = () => following.frame();
    frame();
    // Measured again when the board or the card changes size, and on rotation.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(frame);
    if (board) observer?.observe(board);
    const card = hold.element?.();
    if (card) observer?.observe(card);
    window.addEventListener('resize', frame);
    window.addEventListener('orientationchange', frame);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', frame);
      window.removeEventListener('orientationchange', frame);
      // Released, skipped, a new scene or an unmount: nothing of this hold stays queued.
      following.dispose();
    };
  }, [hold, cameraEpoch]);
  const total = lesson?.timing?.total ?? run?.windows.at(-1)?.endMs ?? 0;
  const elapsed = Math.min(total, (lesson?.timing?.before ?? 0) + seconds * 1000);
  const interactive = episode.program.steps.some((step) =>
    step.ops.some((op) => op.op === 'widget'),
  );
  const restart = () => {
    if (player.current && mode !== 'idle') replayCount.current++;
    player.current?.restart();
  };
  const playPause = () => {
    if (mode === 'finished') replayCount.current++;
    if (mode === 'playing' && review === 'idle' && lesson && !reviewing && !authorPlayback) {
      const text = reviewSentence(replayCount.current, observed.current, run, episode.program);
      if (text) {
        setReviewText(text);
        setReview('offer');
      }
    }
    setAudioFailed(false);
    player.current?.playPause();
  };
  return (
    <div className="flex h-full flex-col" lang={displayLocale} dir={localeDirection(displayLocale)}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={viewport}
          dir="ltr"
          className="min-h-0 flex-1 overflow-hidden [container-type:size]"
        >
          <div
            dir={localeDirection(displayLocale)}
            className="relative flex h-full flex-col"
            style={
              zoom && !fallback
                ? { width: 'max(100%,min(200%,1200px,calc(177cqh + 40px)))' }
                : undefined
            }
          >
            {fallback ? (
              <div className="min-h-0 flex-1 overflow-auto">
                <div className="sticky top-0 z-10 flex justify-start p-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setFailedDelivery(null);
                      setStill(null);
                    }}
                  >
                    {t('common.retry')}
                  </Button>
                </div>
                {fallback.map((band, index) => (
                  <img
                    key={band.top}
                    alt={index === 0 ? t('whiteboard.episodeTitle') : ''}
                    width={band.width}
                    height={band.height}
                    className="block h-auto w-full"
                    src={`data:image/png;base64,${band.pngBase64}`}
                  />
                ))}
              </div>
            ) : context.artifact ? (
              <WhiteboardRuntimeHost
                key={context.artifact.sha256}
                artifact={context.artifact}
                t={t}
                episode={episode}
                predecessors={context.predecessors}
                failureScope={failureScope}
                evidenceCapture={
                  evidenceScope
                    ? {
                        key: JSON.stringify(evidenceScope),
                        retry: context.onRetryEvidence,
                        post: (episodes, evidence) =>
                          postWhiteboardEvidence(
                            evidenceScope,
                            context.artifact!,
                            episodes,
                            evidence,
                          ),
                      }
                    : undefined
                }
                onTransport={(send) => {
                  transport.current = send;
                  if (!send && restrictedControls) {
                    setAttached(false);
                    latest.current.register(null);
                  }
                  if (!send && camera.current) {
                    camera.current.dispose();
                    camera.current = null;
                    setView({ top: 0, maxTop: 0 });
                  }
                }}
                onLoaded={() => {
                  setFailedDelivery(null);
                  const send = transport.current;
                  if (send && context.followCamera) {
                    // Replay boards carry no authored cues. Their transient effects do not change
                    // Camera geometry and need no place in the authored-program validation.
                    const previous = (context.predecessors ?? []).map(({ program }) => ({
                      ...program,
                      steps: program.steps.map((step) => ({
                        ...step,
                        ops: step.ops.filter(
                          ({ op }) => op !== 'spotlight' && op !== 'laser' && op !== 'mark',
                        ),
                      })),
                    }));
                    const cameraProgram = {
                      ...episode.program,
                      steps: episode.program.steps.map((step, index) =>
                        index === episode.program.steps.length - 1
                          ? step
                          : {
                              ...step,
                              ops: step.ops.filter((op) => op.op !== 'mark' || op.cue),
                            },
                      ),
                    };
                    const contents = [...previous, cameraProgram].map((program) => ({
                      type: 'whiteboard-episode',
                      formatVersion: WHITEBOARD_EPISODE_FORMAT_VERSION,
                      program,
                    }));
                    if (contents.every(isWhiteboardEpisodeContent)) {
                      camera.current = createWhiteboardEpisodeCamera({
                        episode,
                        programs: contents.map(({ program }) => program),
                        send,
                        onView: setView,
                      });
                      camera.current.start();
                      setCameraEpoch((epoch) => epoch + 1);
                    }
                  }
                  player.current?.reattachBoard();
                  if (
                    latest.current.lesson?.reviewing &&
                    !restrictedControls &&
                    run?.canFinish &&
                    player.current?.mode === 'idle'
                  ) {
                    player.current.finish();
                    camera.current?.frameReview();
                  } else if (latest.current.lesson?.consumeStart()) player.current?.playPause();
                  if (restrictedControls) {
                    setAttached(true);
                    latest.current.register(player.current);
                  }
                }}
                onCameraMessage={(message) => {
                  if (message.kind === 'size') camera.current?.size(message.height);
                  else if (message.kind === 'view-painted') camera.current?.painted(message);
                  else camera.current?.cue(message);
                }}
                onPainted={(sentenceId) => {
                  player.current?.painted(sentenceId);
                  context.onWidgetPainted?.();
                }}
                onFailure={
                  restrictedControls
                    ? () => {
                        // The media controller still has only its authorized run. Keep local
                        // audio controls available without registering an unavailable board.
                        setFailedDelivery(delivery);
                        if (run?.stepId) recover();
                      }
                    : undefined
                }
                onWidgetTransport={context.onWidgetTransport}
                onWidgetEvent={context.onWidgetEvent}
                onObservedSentence={
                  context.onObservedSentence
                    ? (sentenceId) => {
                        if (
                          run?.stepId &&
                          sentenceId &&
                          run.windows.at(-1)?.sentenceId === sentenceId
                        )
                          completedStep.current = {
                            stepId: run.stepId,
                            audioUrl: run.audioId,
                            sentenceId,
                          };
                        if (!sentenceId) setReviewText(null);
                        observed.current = sentenceId;
                        context.onObservedSentence?.(sentenceId);
                      }
                    : undefined
                }
              />
            ) : (
              <div role="status" className="flex-1">
                {t('whiteboard.episodeUnavailable')}
              </div>
            )}
          </div>
        </div>
        {context.thinkingOverlay}
        {lesson &&
          mode === 'idle' &&
          !reviewing &&
          !exploring &&
          !fallback &&
          !audioFailed &&
          !interactive && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-5 px-6 text-center">
              <strong className="text-2xl font-bold text-slate-800 sm:text-4xl">
                {episode.program.title}
              </strong>
              <Button
                aria-label={t('whiteboard.resumeLesson')}
                className="pointer-events-auto relative z-10 size-14 rounded-full bg-teal-700 text-white shadow-md hover:bg-teal-800"
                disabled={waitingForBoard}
                onClick={playPause}
              >
                <Play className="size-6" />
              </Button>
            </div>
          )}
        {lesson && !fallback && (view.maxTop > 0 || zoom) && (
          <BoardScroll
            view={view}
            interactive={interactive}
            pan={
              zoom
                ? (dx) => {
                    if (viewport.current) viewport.current.scrollLeft += dx;
                  }
                : undefined
            }
            label={t('whiteboard.episodeExplore')}
            explore={(top) => {
              player.current?.pause();
              camera.current?.setPaused(true);
              camera.current?.explore(top);
              setExploring(true);
            }}
          />
        )}
        {lesson && !fallback && !interactive && (
          <Button
            size="icon"
            variant="secondary"
            className="absolute bottom-3 start-3 rounded-full shadow-sm sm:aria-[pressed=false]:hidden"
            aria-pressed={zoom}
            aria-label={t(zoom ? 'whiteboard.fitBoard' : 'whiteboard.zoomBoard')}
            onClick={() => setZoom((v) => !v)}
          >
            {zoom ? <ZoomOut /> : <ZoomIn />}
          </Button>
        )}
        {lesson && exploring && (
          <Button
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-teal-700 text-white"
            onClick={() => {
              setZoom(false);
              camera.current?.returnToTeacher();
              setExploring(false);
            }}
          >
            {t('whiteboard.returnToTeacher')}
          </Button>
        )}
      </div>
      {!reviewing &&
        lesson &&
        mode === 'paused' &&
        !!reviewText &&
        (review === 'offer' ? (
          <BoardHelpOffer
            reason="replay"
            accept={() => setReview('guide')}
            dismiss={() => setReview('closed')}
          />
        ) : review === 'guide' ? (
          <aside
            className="max-h-32 overflow-y-auto rounded-xl bg-muted px-3 py-2 text-sm"
            aria-live="polite"
          >
            <p dir="auto">{reviewText}</p>
            <p>{t('whiteboard.helpOffer.guide')}</p>
            <button type="button" className="p-2 underline" onClick={() => setReview('closed')}>
              {t('whiteboard.helpOffer.close')}
            </button>
          </aside>
        ) : null)}
      {audioFailed && <div role="status">{t('whiteboard.episodeAudioUnavailable')}</div>}
      {!reviewing && (
        <div className="relative flex shrink-0 flex-wrap items-center justify-center gap-2 border-t bg-background px-3 py-2 sm:gap-4 sm:px-6">
          {lesson && (
            <>
              <Button
                className="rounded-full bg-teal-700 text-white hover:bg-teal-800"
                size="icon"
                aria-label={t(
                  mode === 'playing' ? 'whiteboard.episodePause' : 'whiteboard.episodePlay',
                )}
                onClick={playPause}
                disabled={waitingForBoard}
              >
                {mode === 'playing' ? <Pause /> : <Play />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                title={t('whiteboard.episodeRestart')}
                aria-label={t('whiteboard.episodeRestart')}
                disabled={waitingForBoard}
                onClick={restart}
              >
                <RotateCcw />
              </Button>
              <div className="flex min-w-16 flex-1 items-center gap-3" dir="ltr">
                <span
                  className="whitespace-nowrap text-xs tabular-nums"
                  aria-label={t('whiteboard.lessonTime')}
                >
                  {lessonTime(elapsed)} / {lessonTime(total)}
                </span>
                <progress
                  aria-label={t('whiteboard.lessonTime')}
                  max={total || 1}
                  value={elapsed}
                  className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full accent-teal-700"
                />
              </div>
              {mode === 'finished' && context.onAdvanceStep && (
                <Button size="sm" onClick={context.onAdvanceStep}>
                  {t('whiteboard.episodeNext')}
                </Button>
              )}
              <select
                aria-label={t('whiteboard.episodePlaybackSpeed')}
                dir="ltr"
                className="rounded-lg bg-muted px-1 py-2 text-sm"
                value={rate}
                onChange={(e) => {
                  const n = whiteboardEpisodePlaybackRate(profile, Number(e.target.value));
                  lesson.setRate(n);
                  setSelectedRate(n);
                }}
              >
                {profile.rates.map((n) => (
                  <option key={n} value={n}>
                    {n}×
                  </option>
                ))}
              </select>
              <Button
                size="icon"
                variant="ghost"
                aria-expanded={settings}
                aria-label={t('whiteboard.playerSettings')}
                onClick={() => setSettings((v) => !v)}
              >
                <Settings2 />
              </Button>
            </>
          )}
          {(!lesson || settings) && (
            <div
              className={
                lesson
                  ? 'absolute bottom-full end-2 z-20 mb-1 flex max-h-[60vh] max-w-[95%] flex-col gap-3 overflow-auto rounded-xl border bg-background p-4 shadow-lg'
                  : 'contents'
              }
            >
              {!lesson && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="rounded-full bg-teal-700 px-5 text-white hover:bg-teal-800"
                    onClick={playPause}
                    disabled={waitingForBoard}
                  >
                    {t(mode === 'playing' ? 'whiteboard.episodePause' : 'whiteboard.episodePlay')}
                  </Button>
                </>
              )}
              {!restrictedControls && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => player.current?.next()}
                  disabled={mode === 'finished'}
                >
                  {t('whiteboard.episodeNext')}
                </Button>
              )}
              {!lesson && (
                <>
                  {' '}
                  {mode === 'finished' && context.onAdvanceStep && (
                    <Button type="button" variant="ghost" size="sm" onClick={context.onAdvanceStep}>
                      {t('whiteboard.episodeNext')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={restart}
                    disabled={waitingForBoard}
                  >
                    {t('whiteboard.episodeRestart')}
                  </Button>
                </>
              )}
              {run?.canFinish && !restrictedControls && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => player.current?.finish()}
                >
                  {t('whiteboard.episodeFinish')}
                </Button>
              )}
              {pdfButton}
              {!restrictedControls && (
                <label className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={lesson?.auto ?? auto}
                    onChange={(event) => {
                      if (lesson) {
                        lesson.setAuto(event.target.checked);
                        return;
                      }
                      setAuto(event.target.checked);
                      player.current?.setAuto(event.target.checked);
                    }}
                  />
                  {t('whiteboard.episodeAuto')}
                </label>
              )}
              <label className="flex items-center gap-1 text-sm">
                <span className="sr-only lg:not-sr-only">
                  {t('whiteboard.episodeControlLanguage')}
                </span>
                <select
                  className="rounded border bg-background px-2 py-1"
                  value={controls.language}
                  onChange={(event) => controls.select(event.currentTarget.value)}
                >
                  {playerLanguageOptions.map(({ code, label }) => (
                    <option key={code} value={code} lang={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {!lesson && (
                <>
                  <label className="flex items-center gap-1 text-sm">
                    <span className="sr-only lg:not-sr-only">
                      {t('whiteboard.episodePlaybackSpeed')}
                    </span>
                    <select
                      className="rounded border bg-background px-2 py-1"
                      value={rate}
                      onChange={(event) =>
                        setSelectedRate(
                          whiteboardEpisodePlaybackRate(profile, Number(event.currentTarget.value)),
                        )
                      }
                    >
                      {profile.rates.map((option) => (
                        <option key={option} value={option}>
                          {option}×
                        </option>
                      ))}
                    </select>
                  </label>
                  {profile.pausedExploration === 'return-to-taught-view' &&
                    context.followCamera &&
                    (mode === 'paused' || mode === 'finished') &&
                    view.maxTop > 0 && (
                      <label className="flex items-center gap-2 text-sm">
                        {t('whiteboard.episodeExplore')}
                        <input
                          type="range"
                          min={0}
                          max={view.maxTop}
                          step={1}
                          value={Math.min(view.maxTop, view.top)}
                          onInput={(event) =>
                            camera.current?.explore(event.currentTarget.valueAsNumber)
                          }
                        />
                      </label>
                    )}
                </>
              )}{' '}
            </div>
          )}{' '}
        </div>
      )}
    </div>
  );
}
