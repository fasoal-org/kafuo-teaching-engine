'use client';

/**
 * GTP DG5 T5 (d-6): a held scene for the TE web learner. Shows the items card (the
 * question, deterministic text of the book unit) and, only where the scene's release events
 * allow it (`show_solution`: a MATH one-slide check, DEC-04 a), a "show solution" button.
 * An exercise solution (`verified_attempt`) says "answer the quiz first" instead: its
 * release is the recorded quiz attempt, never a button. An in-slide class with no button
 * says only that the solution is not open yet (GTP fix-plan V1.1 B-review Major 1).
 */
import { useState } from 'react';
import { Lightbulb } from 'lucide-react';

import { useI18n } from '@/lib/hooks/use-i18n';
import {
  canOfferShowSolution,
  type HeldMarker,
  type ShowSolutionOutcome,
} from '@/lib/playback/attempt-hold';

export function HeldScenePanel({
  held,
  pending,
  pauseEnded = false,
  proofUngradable = false,
  onShowSolution,
}: {
  held: HeldMarker;
  pending: boolean;
  /** GTP fix-plan V1.1 A4: this scene's authored pause has ended (pause-and-try gate). */
  pauseEnded?: boolean;
  /**
   * GTP fix-plan V1.1 C-review m8: the in-slide attempt came back `not_gradable`, so no
   * verified attempt can open the solution now: said plainly, never a silent wait.
   */
  proofUngradable?: boolean;
  onShowSolution: () => Promise<ShowSolutionOutcome>;
}) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<string | null>(null);
  // A4 (owner ruling d-22/d-27): offered only where the matrix lists "show solution", and
  // for a non-Math pause-and-try only after its pause ends.
  const canShow = canOfferShowSolution(held, pauseEnded);
  const waitsForPause =
    !canShow &&
    held.releaseEvents.includes('show_solution') &&
    held.showSolutionAfterPause === true;
  // GTP fix-plan V1.1 B-review Major 1: only an exercise solution opens through a quiz. An
  // in-slide class (check, try, independent application) never says "answer the quiz
  // first"; with no "show solution" to offer it says plainly that the solution is not open
  // yet, and promises no attempt path.
  const isExercise = held.activityClass === 'exercise_solution';
  const blocked = !canShow && !waitsForPause && held.releaseEvents.includes('verified_attempt');
  const needsQuiz = blocked && isExercise;
  const locked = blocked && !isExercise;

  const show = async () => {
    setNotice(null);
    const outcome = await onShowSolution();
    if (outcome.ok) return;
    setNotice(
      outcome.reason === 'requires_attempt'
        ? t('activity.held.requiresAttempt')
        : outcome.reason === 'pause_not_ended'
          ? t('activity.held.afterThinkingTime')
          : t('activity.held.unavailable'),
    );
  };

  return (
    <div
      role="region"
      aria-label={t('activity.held.title')}
      className="absolute inset-x-4 bottom-4 z-30 rounded-xl border border-amber-200 bg-white/95 p-4 shadow-lg dark:border-amber-800 dark:bg-gray-900/95"
    >
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-700 dark:text-amber-300">
        <Lightbulb className="h-4 w-4" aria-hidden />
        {t('activity.held.title')}
      </div>
      {held.itemsCard ? (
        <p className="mb-2 whitespace-pre-line text-sm text-gray-800 dark:text-gray-100">
          {held.itemsCard}
        </p>
      ) : null}
      <p className="text-xs text-gray-600 dark:text-gray-300">{t('activity.held.body')}</p>
      {needsQuiz ? (
        <p className="mt-2 text-xs text-gray-600 dark:text-gray-300">
          {t('activity.held.answerQuizFirst')}
        </p>
      ) : null}
      {locked ? (
        <p
          className="mt-2 text-xs text-gray-600 dark:text-gray-300"
          {...(proofUngradable ? { role: 'status' } : {})}
        >
          {proofUngradable
            ? t('activity.held.attemptUngradable')
            : t('activity.held.solutionLocked')}
        </p>
      ) : null}
      {waitsForPause ? (
        <p className="mt-2 text-xs text-gray-600 dark:text-gray-300">
          {t('activity.held.afterThinkingTime')}
        </p>
      ) : null}
      {canShow ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => void show()}
          className="mt-3 rounded-lg bg-amber-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {t('activity.held.showSolution')}
        </button>
      ) : null}
      {notice ? (
        <p role="status" className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
