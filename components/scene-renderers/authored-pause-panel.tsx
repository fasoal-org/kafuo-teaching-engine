'use client';

/**
 * GTP DG5-WP1 T3: the visible state of an authored `pause` (FR-E4-01/02). The canvas and
 * every alive effect stay on screen behind it; nothing is spoken. An automatic pause shows
 * its purpose and may be ended early; a learner pause waits for "continue".
 *
 * A learner pause of a whiteboard episode is shown as the hold card (D11, D12): a heading,
 * the time spent so far and one button. Only the reached hold can supply a short question
 * when the board does not already show it. Its timers only display.
 * They never continue the lesson, submit anything or reach a server.
 */
import { useEffect, useState, type Ref } from 'react';
import { PauseCircle, Timer } from 'lucide-react';

import { useI18n } from '@/lib/hooks/use-i18n';
import type { AuthoredPauseEvent } from '@/lib/playback/types';
import {
  createHoldElapsedClock,
  createHoldRemainingClock,
  formatHoldTime,
  holdTimeIsSessionOnly,
  type WhiteboardHoldDock,
  type WhiteboardHoldHeading,
} from '@/lib/playback/whiteboard-hold-card';
import type { WhiteboardThinkingStop } from '@/lib/playback/thinking-stop';

export interface HoldCardView {
  heading: WhiteboardHoldHeading;
  /** The hold's step painted no question: show the generic line. */
  generic: boolean;
  /** This presentation's identity. A new one starts the elapsed time again. */
  timerKey: string;
  /** Author preview only: which ungraded thinking pause of the scene this is. */
  staff?: { position: number; total: number };
  /** The question that was just asked, when the board does not show it. */
  question?: string;
}

/** The two pauses keep their own shape and share one look: a thinking stop and a turn to work. */
const HOLD_CARD =
  'rounded-2xl border border-teal-200 bg-white/95 shadow-md backdrop-blur dark:border-teal-800 dark:bg-gray-900/95';
const HOLD_BUTTON =
  'min-h-11 rounded-full bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700';
const HOLD_QUESTION = 'text-base font-semibold leading-relaxed text-gray-900 dark:text-gray-50';

// One page load presents its first hold once. Not persisted anywhere.
let presentedSinceLoad = false;

function navigationType(): string | undefined {
  if (typeof performance === 'undefined' || !performance.getEntriesByType) return undefined;
  const entry = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  return entry?.type;
}

/** Seconds the card has been on screen while the page was visible. Display only. */
function useElapsedSeconds(suspended: boolean): number {
  const [clock] = useState(() => createHoldElapsedClock(() => Date.now()));
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (document.hidden || suspended) clock.pause();
    else clock.resume();
    const read = () => setSeconds(clock.seconds());
    const visibility = () => {
      if (document.hidden || suspended) clock.pause();
      else clock.resume();
      read();
    };
    const timer = setInterval(read, 1000);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [clock, suspended]);
  return seconds;
}

/**
 * Seconds left of a time its owner already started. Reads only; the owner ends it. The
 * deadline follows what the owner says: a corrected value for the same presentation and a
 * new presentation both move it, and a late tick never does (review fix CR-10).
 */
function useRemainingSeconds(presentation: string, remainingMs: number): number {
  const [clock] = useState(() => createHoldRemainingClock(() => Date.now()));
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.ceil(remainingMs / 1000)));
  useEffect(() => {
    clock.set(presentation, remainingMs);
    const read = () => setSeconds(clock.seconds());
    read();
    const timer = setInterval(read, 500);
    return () => clearInterval(timer);
  }, [clock, presentation, remainingMs]);
  return seconds;
}

/**
 * The time that is really left of an optional thinking stop, a way to keep it open and the
 * way on. It never shows for a required answer, which has no such stop.
 */
export function ThinkingStopControls({
  stop,
  durationMs,
  onContinue,
}: {
  stop: WhiteboardThinkingStop;
  durationMs: number;
  onContinue: () => void;
}) {
  const { t, locale } = useI18n();
  const [, setTick] = useState(0);
  useEffect(() => {
    const update = () => setTick((tick) => tick + 1);
    const timer = setInterval(update, 200);
    const leave = stop.subscribe(update);
    return () => {
      clearInterval(timer);
      leave();
    };
  }, [stop]);
  const { remainingMs, keptOpen } = stop;
  const seconds = Math.ceil(remainingMs / 1000);
  const fraction = Math.min(1, remainingMs / durationMs);
  return (
    <div className="flex min-w-0 items-center justify-center gap-2 whitespace-nowrap">
      {!keptOpen && (
        <>
          <div
            className="grid size-9 shrink-0 place-items-center rounded-full"
            style={{ background: `conic-gradient(#087f71 ${fraction * 100}%, #e6edf0 0)` }}
          >
            <span
              className="grid size-7 place-items-center rounded-full bg-white text-sm font-bold text-teal-900 tabular-nums"
              role="timer"
              aria-live="off"
              aria-label={t('activity.hold.remaining', { seconds })}
              data-testid="dg5-pause-remaining"
            >
              {seconds.toLocaleString(locale)}
            </span>
          </div>
          <span aria-hidden="true" className="hidden text-sm text-slate-600 sm:inline">
            {t('whiteboard.attemptTime')}
          </span>
          <button
            type="button"
            onClick={() => stop.keepOpen()}
            className="min-h-11 rounded-full border border-teal-200 bg-white px-3 text-sm font-semibold text-teal-900 hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            {t('whiteboard.moreTime')}
          </button>
        </>
      )}
      <button type="button" onClick={onContinue} className={HOLD_BUTTON}>
        {t('whiteboard.continueLesson')}
      </button>
    </div>
  );
}

/** The question of a thinking stop, beside its controls. It takes no taps from the board. */
export function BoardHeldQuestion({
  question,
  cardRef,
  dock,
}: {
  question: string;
  cardRef?: Ref<HTMLDivElement>;
  dock: WhiteboardHoldDock;
}) {
  return (
    <div
      ref={cardRef}
      dir="auto"
      role="status"
      className={
        (dock === 'top' ? 'top-3' : 'bottom-3') +
        ' pointer-events-none absolute inset-x-0 z-30 mx-auto w-fit max-w-[min(92%,40rem)] px-4 py-2 text-center ' +
        HOLD_CARD +
        ' ' +
        HOLD_QUESTION
      }
      data-testid="hold-question"
    >
      {question}
    </div>
  );
}

/** The board viewport owns placement. Its playback controller owns the deadline. */
export function BoardThinkingCountdown({
  presentation,
  durationMs,
  onContinue,
  stop,
}: {
  presentation: string;
  durationMs: number;
  onContinue: () => void;
  /** The time the playback controller really counts. With it a learner can keep the stop open. */
  stop?: WhiteboardThinkingStop | null;
}) {
  const { t, locale } = useI18n();
  const seconds = useRemainingSeconds(presentation, durationMs);
  const fraction = Math.min(1, (seconds * 1000) / durationMs);
  if (stop)
    return (
      <div
        className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3"
        data-testid="board-thinking-countdown"
      >
        <div className="pointer-events-auto max-w-full rounded-full bg-white/95 px-3 py-1 shadow-lg ring-1 ring-slate-200">
          <ThinkingStopControls stop={stop} durationMs={durationMs} onContinue={onContinue} />
        </div>
      </div>
    );
  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 grid place-items-center [container-type:size]"
      data-testid="board-thinking-countdown"
    >
      <div
        className="relative grid size-[clamp(44px,min(10cqw,24cqh),80px)] place-items-center rounded-full shadow-lg ring-2 ring-white"
        style={{ background: `conic-gradient(#087f71 ${fraction * 100}%, #e6edf0 0)` }}
      >
        <span
          className="grid size-[84%] place-items-center rounded-full bg-white text-[clamp(22px,min(5cqw,12cqh),40px)] font-bold text-teal-900 tabular-nums"
          role="timer"
          aria-live="off"
          aria-label={t('activity.hold.remaining', { seconds })}
          data-testid="dg5-pause-remaining"
        >
          {seconds.toLocaleString(locale)}
        </span>
      </div>
      <button
        type="button"
        onClick={onContinue}
        className="pointer-events-auto absolute top-[calc(50%+clamp(22px,min(5cqw,12cqh),40px)+10px)] @max-[460px]:top-auto @max-[460px]:bottom-2 w-max rounded-full border-2 border-white bg-teal-700 px-4 py-2 text-sm font-semibold text-white shadow-md hover:bg-teal-800 focus-visible:ring-2 focus-visible:ring-teal-950"
      >
        {t('generation.continue')}
      </button>
    </div>
  );
}

function RemainingTime({
  presentation,
  remainingMs,
}: {
  presentation: string;
  remainingMs: number;
}) {
  const { t } = useI18n();
  const seconds = useRemainingSeconds(presentation, remainingMs);
  return (
    <span
      className="text-xs tabular-nums text-gray-500 dark:text-gray-400"
      role="timer"
      aria-live="off"
      data-testid="dg5-pause-remaining"
    >
      {t('activity.hold.remaining', { seconds })}
    </span>
  );
}

function HoldCard({
  suspended,
  pause,
  card,
  onContinue,
  cardRef,
  dock,
}: {
  pause: AuthoredPauseEvent;
  card: HoldCardView;
  onContinue?: () => void;
  cardRef?: Ref<HTMLDivElement>;
  dock: WhiteboardHoldDock;
  suspended: boolean;
}) {
  const { t } = useI18n();
  const seconds = useElapsedSeconds(suspended);
  const [sessionOnly] = useState(() => {
    const first = !presentedSinceLoad;
    presentedSinceLoad = true;
    return holdTimeIsSessionOnly(navigationType(), first);
  });
  return (
    <div
      ref={cardRef}
      // Docked below by default. Above only when the board cannot scroll far enough to
      // lift the question's ink over a card docked below: the same inset on either side.
      className={
        (dock === 'top' ? 'top-4' : 'bottom-4') +
        ' absolute inset-x-0 z-30 mx-auto flex max-h-[70%] w-[min(92%,34rem)] flex-col gap-2 overflow-y-auto px-4 py-3 ' +
        HOLD_CARD
      }
      role="status"
      data-testid="dg5-authored-pause"
      data-hold-card={card.heading}
      data-hold-dock={dock}
      data-resume={pause.resume}
    >
      <div className="flex flex-wrap items-center gap-2">
        <PauseCircle className="h-4 w-4 shrink-0 text-teal-700" />
        <strong className="text-base font-semibold text-gray-900 dark:text-gray-50">
          {t(card.heading === 'check' ? 'activity.hold.headingCheck' : 'activity.hold.headingTurn')}
        </strong>
        {card.staff && (
          <span
            className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
            data-testid="hold-staff-badge"
          >
            {t('activity.hold.staffUngraded', card.staff)}
          </span>
        )}
      </div>
      {card.question && (
        <p dir="auto" className={HOLD_QUESTION} data-testid="hold-question">
          {card.question}
        </p>
      )}
      {card.generic && !card.question && (
        <p className="text-sm text-gray-700 dark:text-gray-200" data-testid="hold-generic-line">
          {t('activity.hold.generic')}
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <span
          className="flex items-center gap-1 text-sm tabular-nums text-gray-600 dark:text-gray-300"
          role="timer"
          aria-live="off"
          data-testid="hold-elapsed"
        >
          <Timer className="h-3.5 w-3.5" />
          {t(sessionOnly ? 'activity.hold.sessionTime' : 'activity.hold.elapsed', {
            time: formatHoldTime(seconds),
          })}
          <span aria-hidden="true">·</span>
          {t('activity.hold.takeYourTime')}
        </span>
        {onContinue && (
          <button type="button" onClick={onContinue} className={HOLD_BUTTON}>
            {t('whiteboard.continueLesson')}
          </button>
        )}
      </div>
    </div>
  );
}

export function AuthoredPausePanel({
  suspended = false,
  pause,
  onContinue,
  card,
  remainingMs,
  presentationKey,
  cardRef,
  dock = 'bottom',
}: {
  pause: AuthoredPauseEvent;
  onContinue?: () => void;
  suspended?: boolean;
  /** A whiteboard learner pause: show the hold card. Absent → the compact panel. */
  card?: HoldCardView;
  /** An automatic pause: the time its owner has left, for display only. */
  remainingMs?: number | null;
  /**
   * This presentation's whole identity (learner, stage, scene, version, cursor, action).
   * A new one starts the displayed time again even when the pause id is the same.
   */
  presentationKey?: string;
  cardRef?: Ref<HTMLDivElement>;
  /** The side the hold card docks on. */
  dock?: WhiteboardHoldDock;
}) {
  const { t } = useI18n();
  if (card && pause.resume === 'learner') {
    return (
      <HoldCard
        key={card.timerKey}
        suspended={suspended}
        pause={pause}
        card={card}
        onContinue={onContinue}
        cardRef={cardRef}
        dock={dock}
      />
    );
  }
  const presentation = presentationKey ?? pause.id;
  return (
    <div
      className="absolute inset-x-0 bottom-4 z-30 mx-auto flex w-fit items-center gap-3 rounded-full border border-teal-200 bg-white/95 px-4 py-2 shadow-md backdrop-blur dark:border-teal-800 dark:bg-gray-900/95"
      role="status"
      data-testid="dg5-authored-pause"
      data-resume={pause.resume}
    >
      <PauseCircle className="h-4 w-4 text-teal-700" />
      <span className="text-xs text-gray-700 dark:text-gray-200">
        {t(`activity.pause.${pause.purpose}`)}
      </span>
      {pause.resume === 'auto' && typeof remainingMs === 'number' && remainingMs > 0 && (
        <RemainingTime key={presentation} presentation={presentation} remainingMs={remainingMs} />
      )}
      {onContinue && (
        <button
          type="button"
          onClick={onContinue}
          className="rounded-full bg-teal-700 px-3 py-1 text-xs font-medium text-white hover:bg-teal-800"
        >
          {t(
            pause.resume === 'auto' && pause.purpose === 'thinking'
              ? 'generation.continue'
              : 'activity.continue',
          )}
        </button>
      )}
    </div>
  );
}
