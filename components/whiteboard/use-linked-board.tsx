'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { WhiteboardProgram } from '@openmaic/dsl';
import type { WhiteboardEpisodePlaybackContextValue } from '@/components/scene-renderers/whiteboard-episode-renderer';
import { ThinkingStopControls } from '@/components/scene-renderers/authored-pause-panel';
import type { WhiteboardRuntimeTraced } from '@/components/scene-renderers/WhiteboardRuntimeHost';
import type { WhiteboardAuthorPlayer } from '@/lib/playback/whiteboard-author-player';
import type {
  WhiteboardWebPlaybackMode,
  WhiteboardWebPlayer,
} from '@/lib/playback/whiteboard-episode-bridge';
import {
  authorReplayMaterial,
  createLessonReturn,
  replaySegments,
  reviewSegments,
  runReplayMaterial,
  sourceParts,
  storedSource,
  writtenAt,
  type WhiteboardReplayEnd,
} from '@/lib/playback/whiteboard-step-replay';
import { boardPointAt } from '@/lib/whiteboard/whiteboard-board-size';
import type { WhiteboardEpisodeFailureScope } from '@/lib/whiteboard/whiteboard-episode-failure';
import type {
  createWhiteboardEpisodeCamera,
  WhiteboardOwnView,
} from '@/lib/whiteboard/whiteboard-episode-camera';
import type {
  WhiteboardBridgeEpisode,
  WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { BoardReview, type BoardReviewControls, type BoardReviewRequest } from './BoardReview';
import { releasedParts, reviewerParts, stepTitleAt } from './board-parts';
import type { BoardSlideStart } from './BoardScroll';
import { BoardPartTabs, BoardPill, MeasuredBoardBar } from './MeasuredBoardBar';
import { boardPan, movesSideways, useBoardTrace } from './use-board-trace';
import type { MeasuredBoard } from './use-measured-board';

/** How far from a part a fingertip may land, in screen pixels. */
const TOUCH_REACH_PX = 14;
/** The clock is shown four times a second. The board itself follows the media clock. */
const SHOWN_CLOCK_MS = 250;

type Translate = (key: string, values?: Record<string, unknown>) => string;

interface LinkedBoardOptions {
  readonly enabled: boolean;
  readonly context: WhiteboardEpisodePlaybackContextValue;
  readonly episode: WhiteboardBridgeEpisode;
  readonly board: MeasuredBoard | null | undefined;
  readonly mode: WhiteboardWebPlaybackMode;
  readonly rate: number;
  readonly reduced: boolean;
  readonly t: Translate;
  readonly failureScope: WhiteboardEpisodeFailureScope;
  readonly playerRef: RefObject<WhiteboardWebPlayer | WhiteboardAuthorPlayer | null>;
  readonly cameraRef: RefObject<ReturnType<typeof createWhiteboardEpisodeCamera> | null>;
  readonly transportRef: RefObject<((message: WhiteboardHostMessage) => void) | null>;
}

interface BarOptions {
  readonly disabled: boolean;
  readonly playPause: () => void;
  readonly restart: () => void;
  readonly rate: number;
  readonly rates: readonly number[];
  readonly setRate: (rate: number) => void;
  readonly settings: { readonly open: boolean; readonly toggle: () => void };
  readonly next?: ReactNode;
}

type Review = {
  readonly key: number;
  readonly request: BoardReviewRequest;
  /** Hearing one step, going through earlier parts, or a still look at an old source. */
  readonly kind: 'step' | 'earlier' | 'still';
  readonly startMs: number;
  /** The lesson was starting a recording when this opened, so it goes on after it. */
  readonly opening?: boolean;
};

/**
 * A learner's own way around a measured board: where a part came from, hearing its step
 * again, and moving inside what was released. The lesson keeps its place under all of it.
 */
export function useLinkedBoard({
  enabled,
  context,
  episode,
  board,
  mode,
  rate,
  reduced,
  t,
  failureScope,
  playerRef,
  cameraRef,
  transportRef,
}: LinkedBoardOptions) {
  const { run, authorPlayback, replay, replayAudio, thinking, hold, lesson } = context;
  const program = episode.program as unknown as WhiteboardProgram;
  const { episodeId } = episode;

  const [liveMs, setLiveMs] = useState(0);
  const [heardMs, setHeardMs] = useState(0);
  const [runs, setRuns] = useState({ current: 0, reached: 0 });
  const [caption, setCaption] = useState('');
  const [sentences, setSentences] = useState(0);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewMs, setReviewMs] = useState(0);
  const [reviewCaption, setReviewCaption] = useState('');
  const [reviewPlaying, setReviewPlaying] = useState(false);
  const [silent, setSilent] = useState(false);
  const reviewControls = useRef<BoardReviewControls>(null);
  const reviews = useRef(0);
  /** The moment that was chosen while the lesson's own recording was still opening. */
  const waiting = useRef<number | null>(null);
  const [lessonReturn] = useState(createLessonReturn);
  /** Where the learner had scrolled before the first of these parts was picked. */
  const before = useRef<{ readonly view: WhiteboardOwnView | null } | null>(null);

  const send = useCallback(
    (message: WhiteboardHostMessage) => transportRef.current?.(message),
    [transportRef],
  );
  const trace = useBoardTrace(send, episodeId);
  const { pick } = trace;

  // A new delivery is another place in the lesson: nothing of the old one goes on.
  const [previous, setPrevious] = useState({ run, authorPlayback, episode });
  if (
    previous.run !== run ||
    previous.authorPlayback !== authorPlayback ||
    previous.episode !== episode
  ) {
    setPrevious({ run, authorPlayback, episode });
    setLiveMs(0);
    setHeardMs(0);
    setRuns({ current: 0, reached: 0 });
    setCaption('');
    setReview(null);
    setReviewPlaying(false);
    setSilent(false);
  }

  const openReached = useCallback(
    (index: number, signal: AbortSignal) => {
      const current = playerRef.current;
      return current && 'openReached' in current
        ? current.openReached(index, signal)
        : Promise.resolve(null);
    },
    [playerRef],
  );
  const material = useMemo(() => {
    if (!enabled || !run) return null;
    if (run.stepId !== undefined) return replay ?? null;
    if (!authorPlayback) return runReplayMaterial(episodeId, run);
    const { timeMap, timeline } = authorPlayback.plan;
    // The player is read when a recording is opened, never while rendering.
    return authorReplayMaterial(episodeId, timeMap, timeline, runs.reached, openReached);
  }, [enabled, run, replay, authorPlayback, episodeId, runs.reached, openReached]);

  /** Where the lesson's own recording starts on the clock of everything released. */
  const liveStart = useMemo(() => {
    if (!material || !run) return null;
    if (run.stepId === undefined)
      return authorPlayback ? (material.clips[runs.current]?.startMs ?? 0) : 0;
    const last = material.clips.at(-1)!;
    return last.windows.length === run.windows.length &&
      last.windows.at(-1)!.sentenceId === run.windows.at(-1)!.sentenceId
      ? last.startMs
      : null;
  }, [material, run, authorPlayback, runs]);

  const outline = useMemo(() => {
    if (authorPlayback) {
      const { timeMap, timeline } = authorPlayback.plan;
      return reviewerParts(program, timeMap, timeline.participation ?? [], runs.reached);
    }
    const totalMs = material?.clips.at(-1)?.endMs ?? run?.windows.at(-1)?.endMs ?? 0;
    return { parts: material ? releasedParts(program, material) : [], totalMs };
  }, [authorPlayback, program, material, run, runs.reached]);

  const lessonMs = (liveStart ?? 0) + liveMs;
  const positionMs = review ? reviewMs : lessonMs;
  const liveEnd =
    material && liveStart !== null
      ? (material.clips.find(({ startMs }) => startMs === liveStart)?.endMs ?? lessonMs)
      : lessonMs;
  // A learner moves inside what they already heard. A reviewer may skip to the next hold.
  const limitMs =
    run?.stepId === undefined ? liveEnd : (liveStart ?? 0) + Math.max(heardMs, liveMs);

  /** The exact lesson position a return is allowed to. */
  const place = JSON.stringify([
    failureScope.sceneId,
    run?.audioId ?? null,
    runs.current,
    hold?.key ?? null,
    Boolean(thinking),
  ]);
  const latest = useRef({ mode, place, thinking });
  useLayoutEffect(() => {
    latest.current = { mode, place, thinking };
  });

  /** Nothing is picked any more, and the board is at the learner's own place or the lesson's. */
  const clearTrace = useCallback(
    (own: WhiteboardOwnView | null = null) => {
      before.current = null;
      trace.clear();
      if (own) cameraRef.current?.showOwnView(own);
      else cameraRef.current?.returnToTeacher();
    },
    [cameraRef, trace],
  );
  /** Put the lesson back exactly as it was, once. */
  const restore = () => {
    latest.current.thinking?.stop.resume();
    if (
      !lesson?.outlineOpen &&
      !lesson?.reviewing &&
      lessonReturn.take(latest.current.place) &&
      playerRef.current?.mode === 'paused'
    )
      playerRef.current.playPause();
  };
  const closeReview = () => {
    setReview(null);
    setReviewPlaying(false);
  };
  const interrupt = () => {
    playerRef.current?.pause();
    latest.current.thinking?.stop.pause();
  };

  // The hold, the recording or the learner's access changed: an old return no longer fits.
  const [reviewPlace, setReviewPlace] = useState(place);
  if (reviewPlace !== place) {
    setReviewPlace(place);
    setReview(null);
    setReviewPlaying(false);
  }
  const lastPlace = useRef(place);
  useEffect(() => {
    if (lastPlace.current === place) return;
    lastPlace.current = place;
    lessonReturn.drop();
    waiting.current = null;
    before.current = null;
    trace.reset();
  }, [lessonReturn, place, trace]);
  // An interruption cancels the exact replay the outline was holding.
  const heldReview = useRef<BoardReviewControls | null>(null);
  const onInterrupted = useCallback(() => {
    heldReview.current = null;
    lessonReturn.drop();
  }, [lessonReturn]);
  useEffect(() => {
    if (!enabled) return;
    const left = () => {
      if (!document.hidden) return;
      onInterrupted();
      reviewControls.current?.pause();
    };
    document.addEventListener('visibilitychange', left);
    window.addEventListener('blur', onInterrupted);
    return () => {
      document.removeEventListener('visibilitychange', left);
      window.removeEventListener('blur', onInterrupted);
    };
  }, [enabled, onInterrupted]);

  const outlineOpen = lesson?.outlineOpen === true;
  const covered = lesson?.reviewing === true;
  const wasPlaying = useRef(false);
  useLayoutEffect(() => {
    if (!outlineOpen && !covered) wasPlaying.current = reviewPlaying;
  }, [outlineOpen, covered, reviewPlaying]);
  useLayoutEffect(() => {
    if (covered) {
      onInterrupted();
      reviewControls.current?.pause();
    } else if (outlineOpen) {
      heldReview.current = wasPlaying.current ? reviewControls.current : null;
      reviewControls.current?.pause();
    } else {
      const prior = heldReview.current;
      heldReview.current = null;
      if (prior && prior === reviewControls.current && !document.hidden) prior.playPause();
    }
  }, [outlineOpen, covered, onInterrupted, review?.key]);
  const onReplay = lesson?.onReplay;
  const toggleReview = useCallback(() => {
    if (!outlineOpen && !covered && review?.kind !== 'still') reviewControls.current?.playPause();
  }, [outlineOpen, covered, review?.kind]);
  useLayoutEffect(() => {
    if (!review || !onReplay) return;
    onReplay(toggleReview);
    return () => onReplay(null);
  }, [onReplay, review, toggleReview]);

  /* ───────── what the lesson player reports ───────── */
  const redraw = useRef(false);
  const onBoard = () => {
    // The trace is drawn again when the rebuilt board shows its moment.
    redraw.current = enabled;
  };
  const onPainted = () => {
    if (!redraw.current) return;
    redraw.current = false;
    trace.again();
  };
  const onMode = (next: WhiteboardWebPlaybackMode) => {
    if (!enabled) return;
    if (next === 'playing') {
      lessonReturn.drop();
      before.current = null;
      trace.clear();
    }
    if (next === 'finished') {
      const end = run?.windows.at(-1)?.endMs ?? 0;
      if (!authorPlayback) setLiveMs(end);
      setHeardMs(end);
    }
    if (next === 'idle') waiting.current = null;
  };
  const onClock = (ms: number) => {
    if (!enabled) return;
    // The recording is open, at the moment that was chosen for it.
    waiting.current = null;
    const shown = Math.floor(ms / SHOWN_CLOCK_MS) * SHOWN_CLOCK_MS;
    setLiveMs(shown);
    setHeardMs((heard) => Math.max(heard, shown));
  };
  const onRun = (index: number) => {
    setRuns(({ reached }) => ({ current: index, reached: Math.max(reached, index + 1) }));
    setLiveMs(waiting.current ?? 0);
  };
  const onSentence = (text: string) => {
    if (!enabled) return;
    setCaption(text);
    setSentences((count) => count + 1);
  };

  // Name the parts for the keyboard once the board is still for a moment.
  const listParts = trace.list;
  const scheduleList = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshParts = useCallback(() => {
    clearTimeout(scheduleList.current);
    scheduleList.current = setTimeout(listParts, 250);
  }, [listParts]);
  useEffect(() => {
    if (!enabled) return;
    refreshParts();
    return () => clearTimeout(scheduleList.current);
  }, [enabled, mode, sentences, board, refreshParts]);

  /* ───────── the trace ───────── */
  const tap = (point: { x: number; y: number }, top: number) => {
    if (!board || review || outlineOpen || covered) return;
    const at = boardPointAt(board.size, board.window, point, top);
    if (at) trace.at(at.x, at.y, Math.min(200, TOUCH_REACH_PX / board.size.scale));
  };
  /** Moves one equation or table in its own room, while the lesson is still. The trace stays open. */
  const wide = board && movesSideways(board);
  const slide = wide
    ? (from: BoardSlideStart, dx: number) => {
        if (review || mode === 'playing') return;
        const request = boardPan(board, from, dx);
        if (request) trace.pan(request);
      }
    : undefined;
  const onTraced = (message: WhiteboardRuntimeTraced) => {
    if (outlineOpen || covered) return;
    const picked = pick;
    const result = trace.reply(message);
    if (result === 'missed') {
      if (picked) dismiss();
      return;
    }
    if (result !== 'picked') return;
    // Saved before anything is paused or moved, and only for the first of several choices.
    lessonReturn.save(latest.current.place, latest.current.mode === 'playing');
    before.current ??= { view: cameraRef.current?.ownView ?? null };
    interrupt();
    setSilent(false);
    const { selection } = message;
    if (!selection || !board) return;
    // Show the part with its sources when one window can hold them all.
    const boxes = [
      selection,
      ...selection.sources.filter((source) => source.live && source.y !== undefined),
    ] as { y: number; h: number }[];
    const from = Math.min(...boxes.map(({ y }) => y)) - 24;
    const to = Math.max(...boxes.map(({ y, h }) => y + h)) + 24;
    const { viewHeight } = board.size;
    const top = lastTop.current;
    if ((from < top || to > top + viewHeight) && to - from <= viewHeight)
      cameraRef.current?.explore(from < top ? from : to - viewHeight);
  };
  const lastTop = useRef(0);
  const dismiss = () => {
    clearTrace(before.current?.view);
    restore();
  };

  /* ───────── hearing and seeing earlier parts ───────── */
  const openReview = (next: Omit<Review, 'key'>) => {
    interrupt();
    setSilent(false);
    setReviewMs(next.startMs);
    setReviewCaption('');
    setReview({ ...next, key: ++reviews.current });
  };
  const selected = pick && 'selection' in pick ? pick.selection : null;
  const segments = useMemo(
    () =>
      selected && material && selected.episodeId === episodeId
        ? replaySegments(program, material, selected)
        : [],
    [selected, material, episodeId, program],
  );
  const hear = () => {
    if (!segments.length || !replayAudio) return;
    openReview({
      kind: 'step',
      startMs: segments[0]!.startMs,
      request: { kind: 'replay', segments },
    });
  };
  /** When an old source had just been written, or null when no released recording shows it. */
  const shownAt = (index: number) => {
    // Only this lesson part's own links are here. An earlier one may use the same ids.
    if (!material || !selected || selected.episodeId !== episodeId) return null;
    const source = storedSource(program, selected, index);
    const times = sourceParts(program, selected, index)
      .filter(({ version }) => version > 0)
      .flatMap((part) => writtenAt(program, material, part) ?? []);
    return source && times.length ? { atMs: Math.max(...times), source } : null;
  };
  const canLookAt = (index: number): boolean => {
    const { live, y, h } = selected!.sources[index]!;
    return live ? y !== undefined && h !== undefined : shownAt(index) !== null;
  };
  const lookAt = (index: number) => {
    const source = selected!.sources[index]!;
    if (source.live) {
      if (source.y === undefined || source.h === undefined || !board) return;
      const middle = source.y + source.h / 2;
      cameraRef.current?.explore(Math.max(0, middle - board.size.viewHeight / 2));
      if (wide) trace.look(index);
      return;
    }
    const shown = shownAt(index);
    if (!shown) return;
    openReview({
      kind: 'still',
      startMs: shown.atMs,
      request: { kind: 'still', ...shown },
    });
  };

  /** The learner chose a moment. Any return that was still waiting is over. */
  const goTo = (requested: number) => {
    if (outlineOpen || covered) return;
    if (!material || liveStart === null) return;
    const target = Math.max(0, Math.min(limitMs, requested));
    const moving = review ? reviewPlaying : latest.current.mode === 'playing';
    const live = playerRef.current?.seekable === true;
    const opening = !live && playerRef.current?.opening === true;
    // Nothing of this recording was heard yet: it opens at the chosen moment instead.
    const unheard = opening && (liveMs === 0 || waiting.current !== null);
    lessonReturn.drop();
    clearTrace();
    if (unheard && target >= liveStart && playerRef.current!.choose(target - liveStart)) {
      closeReview();
      waiting.current = target - liveStart;
      setLiveMs(waiting.current);
      return;
    }
    waiting.current = null;
    if (live && target >= liveStart) {
      closeReview();
      latest.current.thinking?.stop.resume();
      playerRef.current!.seek(target - liveStart);
      if (moving && playerRef.current!.mode === 'paused') playerRef.current!.playPause();
      return;
    }
    // Up to where the lesson is now. At a hold that is the hold, never what follows it.
    const parts = reviewSegments(material, target, live || opening ? lessonMs : liveEnd);
    if (!parts.length || !replayAudio) return;
    if (review?.kind === 'earlier' && reviewControls.current) {
      reviewControls.current.seek(parts);
      setReviewMs(target);
      return;
    }
    openReview({
      kind: 'earlier',
      startMs: target,
      opening,
      request: { kind: 'replay', segments: parts, paused: live && !moving },
    });
  };

  const endReview = (end: WhiteboardReplayEnd) => {
    if (!review || outlineOpen || covered) return;
    if (end === 'failed') {
      setSilent(true);
      lessonReturn.drop();
    }
    const { kind, opening } = review;
    closeReview();
    if (kind === 'still') return;
    if (end === 'failed' && kind === 'step') return;
    if (kind === 'step') {
      dismiss();
      return;
    }
    latest.current.thinking?.stop.resume();
    // The learner listened up to the lesson's own place, so it simply goes on.
    const player = playerRef.current;
    if (
      end === 'done' &&
      !document.hidden &&
      player?.mode === 'paused' &&
      (player.seekable || opening)
    )
      player.playPause();
  };
  const leaveReview = () => {
    if (!review) return;
    const { kind } = review;
    closeReview();
    if (kind === 'step') dismiss();
    else if (kind === 'earlier') latest.current.thinking?.stop.resume();
  };

  /* ───────── what is shown ───────── */
  const chrome = enabled ? lesson?.chrome : undefined;
  const words = (text: string) => <bdi className="font-semibold text-slate-900">{text}</bdi>;
  const chip =
    'min-h-9 shrink-0 rounded-full border border-slate-200 bg-white px-2.5 text-slate-700 sm:px-3';
  // What was picked can scroll sideways. What can be done about it always stays in reach.
  const picked = (about: ReactNode, actions: ReactNode) => (
    <>
      <div className="flex h-full min-w-0 items-center gap-1.5 overflow-x-auto sm:gap-2">
        {about}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">{actions}</div>
    </>
  );
  let row: ReactNode = null;
  if (enabled && review) {
    row = picked(
      <span role="status">
        {t(
          review.kind === 'step'
            ? 'whiteboard.trace.hearing'
            : review.kind === 'still'
              ? 'whiteboard.trace.asItWas'
              : 'whiteboard.trace.earlier',
        )}
      </span>,
      <BoardPill onClick={leaveReview}>
        {t(review.kind === 'still' ? 'whiteboard.trace.back' : 'whiteboard.trace.toLesson')}
      </BoardPill>,
    );
  } else if (enabled && pick && 'choices' in pick) {
    row = picked(
      <>
        <span role="status">{t('whiteboard.trace.choose')}</span>
        {pick.choices.map((item, index) => (
          <button
            key={`${item.id}:${item.version}`}
            type="button"
            className={chip}
            onClick={() => trace.select(item)}
          >
            {(index + 1).toLocaleString()}. <bdi>{item.label}</bdi>
          </button>
        ))}
      </>,
      <BackPill label={t('whiteboard.trace.back')} onClick={dismiss} />,
    );
  } else if (enabled && selected) {
    row = picked(
      <>
        <span role="status" className="flex shrink-0 items-center gap-1.5">
          {words(selected.label)} {t('whiteboard.trace.from')}
        </span>
        {selected.sources.map((source, index) => {
          const label =
            source.label ||
            t(source.live ? 'whiteboard.trace.drawing' : 'whiteboard.trace.earlierWork');
          return canLookAt(index) ? (
            <button
              key={index}
              type="button"
              className={`${chip} ${source.live ? '' : 'border-dashed'}`}
              title={source.live ? undefined : t('whiteboard.trace.asItWas')}
              onClick={() => lookAt(index)}
            >
              <bdi>{label}</bdi>
            </button>
          ) : (
            <span key={index} className={`${chip} inline-flex items-center`}>
              <bdi>{label}</bdi>
            </span>
          );
        })}
        {silent && <span role="status">{t('whiteboard.episodeAudioUnavailable')}</span>}
      </>,
      <>
        {segments.length > 0 && replayAudio && (
          <BoardPill onClick={hear}>{t('whiteboard.trace.hear')}</BoardPill>
        )}
        <BackPill label={t('whiteboard.trace.back')} onClick={dismiss} />
      </>,
    );
  } else if (chrome && thinking) {
    row = <ThinkingStopControls {...thinking} />;
  } else if (chrome) {
    const topic =
      (material && stepTitleAt(program, material, positionMs)) ?? episode.program.steps[0]?.title;
    row = (
      <>
        <span
          aria-hidden="true"
          className="size-2.5 shrink-0 rounded-full bg-teal-600 ring-4 ring-teal-50"
        />
        <strong className="min-w-0 truncate text-slate-900" dir="auto">
          {topic}
        </strong>
        {trace.items.length > 0 && (
          <span className="hidden text-slate-500 md:inline short:hidden">
            {t('whiteboard.trace.hint')}
          </span>
        )}
      </>
    );
  }

  const shownCaption = review ? reviewCaption : caption;
  const tabs = chrome && (
    <BoardPartTabs
      parts={outline.parts}
      activeMs={positionMs}
      label={t('whiteboard.lessonParts')}
      onSelect={(part) => goTo(part.startMs)}
    />
  );

  return {
    chrome: Boolean(chrome),
    row,
    reviewing: review !== null,
    onBoard,
    onPainted,
    onMode,
    onClock,
    onRun,
    onSentence,
    onTraced,
    tap,
    /** Undefined on a board where every equation fits its room. */
    slide,
    captions: chrome?.captions ? (
      // A fixed height: a longer sentence never moves or rescales the board.
      <div
        dir="auto"
        className="h-14 shrink-0 overflow-auto bg-background px-5 py-1 text-center text-sm leading-relaxed"
        data-testid="board-captions"
      >
        {shownCaption}
      </div>
    ) : null,
    /** Each traceable part as a real control. A pointer still reaches the board through it. */
    layer(top: number, interactive: boolean): ReactNode {
      lastTop.current = top;
      if (!enabled || !board || review) return tabsPortal(tabs, chrome?.partsSlot);
      const { scale, width, viewHeight } = board.size;
      const left = (board.window.width - width * scale) / 2;
      const visible = trace.items.filter(({ y, h }) => y + h > top && y < top + viewHeight);
      return (
        <>
          {tabsPortal(tabs, chrome?.partsSlot)}
          <div
            className="pointer-events-none absolute inset-0 overflow-hidden"
            dir="ltr"
            role="group"
            aria-label={t('whiteboard.trace.parts')}
          >
            {visible.map((item) => (
              <button
                key={`${item.episodeId}:${item.id}:${item.version}`}
                type="button"
                aria-label={t('whiteboard.trace.open', { part: item.label })}
                aria-pressed={selected?.id === item.id && selected.version === item.version}
                className={`absolute rounded-lg outline-offset-4 focus-visible:outline-3 focus-visible:outline-teal-700 ${interactive ? 'pointer-events-auto' : ''}`}
                style={{
                  left: left + item.x * scale,
                  top: (item.y - top) * scale,
                  width: item.w * scale,
                  height: item.h * scale,
                }}
                onClick={() => trace.select(item)}
              />
            ))}
          </div>
        </>
      );
    },
    reviewBoard:
      review && board && material && context.artifact && replayAudio ? (
        <BoardReview
          key={review.key}
          ref={reviewControls}
          request={review.request}
          artifact={context.artifact}
          board={board}
          material={material}
          audio={replayAudio}
          rate={rate}
          reduced={reduced}
          label={t('whiteboard.trace.earlier')}
          t={t}
          failureScope={failureScope}
          onTime={(ms) => setReviewMs(Math.floor(ms / SHOWN_CLOCK_MS) * SHOWN_CLOCK_MS)}
          onSentence={(id) =>
            setReviewCaption(
              episode.program.steps
                .flatMap((step) => step.sentences)
                .find((sentence) => sentence.id === id)?.text ?? '',
            )
          }
          onPlaying={(playing) => {
            if (playing && (outlineOpen || covered || document.hidden)) {
              reviewControls.current?.pause();
              return;
            }
            setReviewPlaying(playing);
          }}
          onInterrupted={onInterrupted}
          onEnd={endReview}
        />
      ) : null,
    bar({ disabled, playPause, restart, rate: speed, rates, setRate, settings, next }: BarOptions) {
      if (!chrome) return null;
      return (
        <MeasuredBoardBar
          t={t}
          parts={outline.parts}
          positionMs={positionMs}
          totalMs={outline.totalMs}
          limitMs={limitMs}
          playing={review ? reviewPlaying : mode === 'playing'}
          disabled={disabled || review?.kind === 'still'}
          onPlayPause={() => {
            if (review) {
              toggleReview();
              return;
            }
            // The learner starts the lesson themself, so nothing is given back later.
            lessonReturn.drop();
            clearTrace();
            playPause();
          }}
          restartSlot={chrome.restartSlot}
          onRestart={() => {
            lessonReturn.drop();
            clearTrace();
            closeReview();
            waiting.current = null;
            if (run?.stepId === undefined || !liveStart || !material || !replayAudio) {
              restart();
              return;
            }
            const live = playerRef.current?.seekable === true;
            openReview({
              kind: 'earlier',
              startMs: 0,
              request: {
                kind: 'replay',
                segments: reviewSegments(material, 0, live ? lessonMs : liveEnd),
              },
            });
          }}
          onSeek={goTo}
          rate={speed}
          rates={rates}
          onRate={setRate}
          captions={{ on: chrome.captions, toggle: chrome.toggleCaptions }}
          sound={{ muted: chrome.muted, toggle: chrome.toggleMuted }}
          settings={settings}
          next={next}
        >
          {row}
        </MeasuredBoardBar>
      );
    },
  };
}

/** Its words where there is room, its sign on a phone. */
function BackPill({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <BoardPill onClick={onClick} label={label}>
      <X aria-hidden="true" className="size-4 sm:hidden short:block" />
      <span className="hidden sm:inline short:hidden">{label}</span>
    </BoardPill>
  );
}

function tabsPortal(tabs: ReactNode, slot: HTMLElement | null | undefined): ReactNode {
  return tabs && slot ? createPortal(tabs, slot) : null;
}
