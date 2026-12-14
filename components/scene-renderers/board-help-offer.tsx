import { useI18n } from '@/lib/hooks/use-i18n';

import type { WhiteboardWebNarrationRun } from '@/lib/playback/whiteboard-episode-bridge';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

// A program can contain several steps. Only use a receipt from this signed clip.
export function reviewSentence(
  count: number,
  id: string | null,
  run: WhiteboardWebNarrationRun | undefined,
  program: WhiteboardBridgeEpisode['program'],
) {
  if (count < 3 || !id || !run?.stepId || !run.windows.some((w) => w.sentenceId === id))
    return null;
  return (
    program.steps.find((step) => step.id === run.stepId)?.sentences.find((s) => s.id === id)
      ?.text ?? null
  );
}

export function answerHelpReason(
  recorded: boolean,
  status: unknown,
  extensions: number,
  retried: boolean,
) {
  if (!recorded || status !== 'incorrect') return null;
  return retried ? 'retry' : extensions > 0 ? 'extraTime' : null;
}

export function BoardHelpOffer({
  reason,
  accept,
  dismiss,
}: {
  reason: 'replay' | 'extraTime' | 'retry';
  accept: () => void;
  dismiss: () => void;
}) {
  const { t } = useI18n();
  return (
    <aside
      aria-live="polite"
      className="flex flex-wrap items-center justify-center gap-2 rounded-xl bg-teal-50 p-2 text-sm text-teal-950 dark:bg-teal-950 dark:text-teal-50"
    >
      <span>{t(`whiteboard.helpOffer.${reason}`)}</span>
      <button
        type="button"
        className="rounded-lg bg-teal-700 px-3 py-2 text-white"
        onClick={accept}
      >
        {t(reason === 'replay' ? 'whiteboard.helpOffer.review' : 'activity.helpHint')}
      </button>
      <button type="button" className="rounded-lg px-3 py-2" onClick={dismiss}>
        {t('whiteboard.helpOffer.dismiss')}
      </button>
    </aside>
  );
}
