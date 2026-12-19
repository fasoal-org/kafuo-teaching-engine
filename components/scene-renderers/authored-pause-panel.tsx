'use client';

/**
 * GTP DG5-WP1 T3: the visible state of an authored `pause` (FR-E4-01/02). The canvas and
 * every alive effect stay on screen behind it; nothing is spoken. An automatic pause shows
 * its purpose and may be ended early; a learner pause waits for "continue".
 *
 * A learner pause of a whiteboard episode is shown as the hold card (D11, D12): a heading,
 * the time spent so far and one button. The card copies no question text: the question is
 * the ink the hold's own step painted, which stays on the board. Its timers only display.
 * They never continue the lesson, submit anything or reach a server.
 */
import { useEffect, useState, type Ref } from 'react';
import { PauseCircle, Timer } from 'lucide-react';

import { useI18n } from '@/lib/hooks/use-i18n';
import type { AuthoredPauseEvent } from '@/lib/playback/types';
import {
  createHoldElapsedClock,
  formatHoldTime,
  holdTimeIsSessionOnly,
  type WhiteboardHoldHeading,
} from '@/lib/playback/whiteboard-hold-card';

export interface HoldCardView {
  heading: WhiteboardHoldHeading;
  /** The hold's step painted no question: show the generic line. */
  generic: boolean;
  /** This presentation's identity. A new one starts the elapsed time again. */
  timerKey: string;
  /** Author preview only: which ungraded thinking pause of the scene this is. */
  staff?: { position: number; total: number };
}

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
function useElapsedSeconds(): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const clock = createHoldElapsedClock(() => Date.now());
    if (document.hidden) clock.pause();
    const read = () => setSeconds(clock.seconds());
    const visibility = () => {
      if (document.hidden) clock.pause();
      else clock.resume();
      read();
    };
    const timer = setInterval(read, 1000);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return seconds;
}

/** Seconds left of a time its owner already started. Reads only; the owner ends it. */
function useRemainingSeconds(remainingMs: number): number {
  const [endsAt] = useState(() => Date.now() + remainingMs);
  const [seconds, setSeconds] = useState(() => Math.ceil(remainingMs / 1000));
  useEffect(() => {
    const read = () => setSeconds(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    const timer = setInterval(read, 500);
    return () => clearInterval(timer);
  }, [endsAt]);
  return seconds;
}

function RemainingTime({ remainingMs }: { remainingMs: number }) {
  const { t } = useI18n();
  const seconds = useRemainingSeconds(remainingMs);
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
  pause,
  card,
  onContinue,
  cardRef,
}: {
  pause: AuthoredPauseEvent;
  card: HoldCardView;
  onContinue?: () => void;
  cardRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useI18n();
  const seconds = useElapsedSeconds();
  const [sessionOnly] = useState(() => {
    const first = !presentedSinceLoad;
    presentedSinceLoad = true;
    return holdTimeIsSessionOnly(navigationType(), first);
  });
  return (
    <div
      ref={cardRef}
      className="absolute inset-x-0 bottom-4 z-30 mx-auto flex w-[min(92%,34rem)] flex-col gap-2 rounded-2xl border border-violet-200 bg-white/95 px-4 py-3 shadow-md backdrop-blur dark:border-violet-800 dark:bg-gray-900/95"
      role="status"
      data-testid="dg5-authored-pause"
      data-hold-card={card.heading}
      data-resume={pause.resume}
    >
      <div className="flex flex-wrap items-center gap-2">
        <PauseCircle className="h-4 w-4 shrink-0 text-violet-500" />
        <strong className="text-sm font-semibold text-gray-900 dark:text-gray-50">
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
      {card.generic && (
        <p className="text-xs text-gray-700 dark:text-gray-200" data-testid="hold-generic-line">
          {t('activity.hold.generic')}
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <span
          className="flex items-center gap-1 text-xs tabular-nums text-gray-600 dark:text-gray-300"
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
          <button
            type="button"
            onClick={onContinue}
            className="rounded-full bg-violet-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-violet-700"
          >
            {t('activity.continue')}
          </button>
        )}
      </div>
    </div>
  );
}

export function AuthoredPausePanel({
  pause,
  onContinue,
  card,
  remainingMs,
  cardRef,
}: {
  pause: AuthoredPauseEvent;
  onContinue?: () => void;
  /** A whiteboard learner pause: show the hold card. Absent → the compact panel. */
  card?: HoldCardView;
  /** An automatic pause: the time its owner has left, for display only. */
  remainingMs?: number | null;
  cardRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useI18n();
  if (card && pause.resume === 'learner') {
    return (
      <HoldCard
        key={card.timerKey}
        pause={pause}
        card={card}
        onContinue={onContinue}
        cardRef={cardRef}
      />
    );
  }
  return (
    <div
      className="absolute inset-x-0 bottom-4 z-30 mx-auto flex w-fit items-center gap-3 rounded-full border border-violet-200 bg-white/95 px-4 py-2 shadow-md backdrop-blur dark:border-violet-800 dark:bg-gray-900/95"
      role="status"
      data-testid="dg5-authored-pause"
      data-resume={pause.resume}
    >
      <PauseCircle className="h-4 w-4 text-violet-500" />
      <span className="text-xs text-gray-700 dark:text-gray-200">
        {t(`activity.pause.${pause.purpose}`)}
      </span>
      {pause.resume === 'auto' && typeof remainingMs === 'number' && remainingMs > 0 && (
        <RemainingTime key={pause.id} remainingMs={remainingMs} />
      )}
      {onContinue && (
        <button
          type="button"
          onClick={onContinue}
          className="rounded-full bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-700"
        >
          {t('activity.continue')}
        </button>
      )}
    </div>
  );
}
