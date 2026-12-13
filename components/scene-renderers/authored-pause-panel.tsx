'use client';

/**
 * GTP DG5-WP1 T3: the visible state of an authored `pause` (FR-E4-01/02). The canvas and
 * every alive effect stay on screen behind it; nothing is spoken. An automatic pause shows
 * its purpose and may be ended early; a learner pause waits for "continue".
 */
import { PauseCircle } from 'lucide-react';

import { useI18n } from '@/lib/hooks/use-i18n';
import type { AuthoredPauseEvent } from '@/lib/playback/types';

export function AuthoredPausePanel({
  pause,
  onContinue,
}: {
  pause: AuthoredPauseEvent;
  onContinue?: () => void;
}) {
  const { t } = useI18n();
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
