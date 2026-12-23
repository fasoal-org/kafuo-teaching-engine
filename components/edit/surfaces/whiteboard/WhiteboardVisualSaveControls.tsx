'use client';

import { useState, type FormEvent } from 'react';
import {
  measuredBoardChanges,
  whiteboardVisualDelta,
} from '@/lib/edit/whiteboard-episode-properties';
import {
  commitWhiteboardDraft,
  isSameWhiteboardSaveTarget,
  whiteboardSaveIsAvailable,
  type WhiteboardSaveOutcome,
} from '@/lib/edit/whiteboard-visual-save';
import { useI18n } from '@/lib/hooks/use-i18n';
import { whiteboardCameraTargetDelta } from './timeline/durable-camera-target';
import { whiteboardAdjacentOrderDelta } from './timeline/durable-order';
import { whiteboardCueRetimeDelta } from './timeline/durable-cue-retime';
import type { WhiteboardEditScene } from './whiteboard-edit-properties';
import { useWhiteboardEditSession } from './whiteboard-edit-session';

const actionClass = 'rounded-md border border-input px-3 py-1.5 disabled:opacity-50';

type SaveStatus = Exclude<WhiteboardSaveOutcome['kind'], 'inactive'> | 'saving' | 'reloading';

export function WhiteboardVisualSaveControls({
  scene,
  locked,
}: {
  readonly scene: WhiteboardEditScene;
  readonly locked: boolean;
}) {
  const { t } = useI18n();
  const { source, history, saveAnchor } = useWhiteboardEditSession();
  const [result, setResult] = useState<{
    source: WhiteboardEditScene;
    status: SaveStatus;
    /** Where the server found no room, or which reference it would lose. */
    at?: string;
  }>();
  const [sentenceChoice, setSentenceChoice] = useState('');
  if (
    !whiteboardSaveIsAvailable() ||
    !source ||
    !history ||
    !saveAnchor ||
    !isSameWhiteboardSaveTarget(saveAnchor, scene)
  )
    return null;

  const draft = history.present;
  // The server works out what follows from a correction of a measured board.
  const board = measuredBoardChanges(source.content, draft);
  const delta = board
    ? ({ kind: 'visual', changes: board } as const)
    : whiteboardVisualDelta(source.content, draft);
  const retime = delta.kind !== 'visual' && whiteboardCueRetimeDelta(source.content, draft);
  const order =
    delta.kind !== 'visual' && !retime && whiteboardAdjacentOrderDelta(source.content, draft);
  const camera =
    delta.kind !== 'visual' &&
    !retime &&
    !order &&
    whiteboardCameraTargetDelta(source.content, draft);
  const sequenceChanged = Boolean(retime || order || camera);
  const changed = delta.kind === 'visual' ? delta.changes.length > 0 : sequenceChanged;
  const measuredSentences = new Set(
    source.actions?.flatMap((action) =>
      action.type === 'speech' && !action.audioInvalidated
        ? (action.audioProvenance?.episodeSegmentMap?.segments.flatMap(
            ({ sentenceIds }) => sentenceIds,
          ) ?? [])
        : [],
    ),
  );
  const sentences = source.content.program.steps.flatMap((step) =>
    step.sentences
      .filter(({ id }) => measuredSentences.has(id))
      .map(({ id, text }) => ({ stepId: step.id, id, text })),
  );
  const sentence = sentences.find(({ id }) => id === sentenceChoice) ?? sentences[0];

  const status = result?.source === source ? result.status : undefined;
  const busy = status === 'saving' || status === 'reloading';
  const needsReload =
    source !== scene ||
    saveAnchor.revision === undefined ||
    status === 'stale' ||
    status === 'unconfirmed' ||
    status === 'reload-failed';
  const message =
    status === 'reload-failed' || status === 'unconfirmed' || busy
      ? status
      : needsReload
        ? 'stale'
        : delta.kind !== 'visual' && !sequenceChanged
          ? 'unsupported'
          : status === 'saved' && changed
            ? undefined
            : status;

  async function run(mode: Parameters<typeof commitWhiteboardDraft>[2]) {
    const { kind } = mode;
    if (
      busy ||
      locked ||
      (kind !== 'reload' && needsReload) ||
      (kind === 'save-narration'
        ? changed || delta.kind !== 'visual'
        : kind !== 'reload' && !changed)
    )
      return;
    // The handle works only on this draft, and never on a newly mounted or changed draft.
    const active = () => {
      const session = useWhiteboardEditSession.getState();
      return session.saveAnchor === saveAnchor && session.history?.present === draft;
    };
    setResult({ source: source!, status: kind === 'reload' ? 'reloading' : 'saving' });
    const outcome = await commitWhiteboardDraft(source!, saveAnchor!, mode, active);
    if (!active()) {
      if (
        (outcome.kind === 'saved' || outcome.kind === 'reloaded') &&
        isSameWhiteboardSaveTarget(saveAnchor, outcome.scene) &&
        useWhiteboardEditSession.getState().source === outcome.scene
      )
        setResult({ source: outcome.scene, status: outcome.kind });
      return;
    }
    if (outcome.kind === 'inactive') {
      setResult(undefined);
      return;
    }
    if (outcome.kind === 'saved' || outcome.kind === 'reloaded') {
      useWhiteboardEditSession.getState().seed(outcome.scene, true);
      setResult({ source: outcome.scene, status: outcome.kind });
    } else {
      setResult({
        source: source!,
        status: outcome.kind,
        ...(outcome.kind === 'refused' && outcome.at && { at: outcome.at }),
      });
    }
  }

  function saveNarration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sentence) return;
    const text = String(new FormData(event.currentTarget).get('narration') ?? '').trim();
    if (!text || text === sentence.text) return;
    void run({
      kind: 'save-narration',
      stepId: sentence.stepId,
      sentenceId: sentence.id,
      previousText: sentence.text,
      text,
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={actionClass}
          disabled={locked || busy || needsReload || !changed}
          onClick={() => void run({ kind: sequenceChanged ? 'save-sequence' : 'save', draft })}
        >
          {t(
            retime
              ? 'edit.whiteboard.saveVisual.timingAction'
              : order
                ? 'edit.whiteboard.saveVisual.orderAction'
                : 'edit.whiteboard.saveVisual.action',
          )}
        </button>
        {needsReload && (
          <button
            type="button"
            className={actionClass}
            disabled={locked || busy}
            onClick={() => void run({ kind: 'reload' })}
          >
            {t('edit.whiteboard.saveVisual.reload')}
          </button>
        )}
      </div>
      {sentence && (
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {t('edit.whiteboard.saveVisual.narration')}
          </summary>
          <form onSubmit={saveNarration}>
            <fieldset
              className="space-y-2"
              disabled={locked || busy || needsReload || changed || delta.kind !== 'visual'}
            >
              <legend className="sr-only">{t('edit.whiteboard.saveVisual.narration')}</legend>
              <label className="block space-y-1 text-sm">
                <span>{t('edit.whiteboard.timeline.sentence')}</span>
                <select
                  value={sentence.id}
                  onChange={(event) => setSentenceChoice(event.target.value)}
                  className="block w-full rounded-md border border-input bg-background px-2 py-1.5"
                >
                  {sentences.map(({ id, text }) => (
                    <option key={id} value={id} dir="auto">
                      {text}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-sm">
                <span>{t('edit.whiteboard.saveVisual.narrationText')}</span>
                <textarea
                  name="narration"
                  key={`${sentence.id}:${sentence.text}`}
                  defaultValue={sentence.text}
                  dir="auto"
                  required
                  maxLength={6000}
                  className="block w-full rounded-md border border-input bg-background px-2 py-1.5"
                />
              </label>
              <button type="submit" className={actionClass}>
                {t('edit.whiteboard.saveVisual.narrationAction')}
              </button>
            </fieldset>
          </form>
        </details>
      )}
      {message && (
        <p
          className="text-sm"
          role={busy || message === 'saved' || message === 'reloaded' ? 'status' : 'alert'}
        >
          {t('edit.whiteboard.saveVisual.' + message)}
          {message === 'refused' && result?.at && (
            <bdi dir="ltr" className="block font-mono text-xs">
              {result.at}
            </bdi>
          )}
        </p>
      )}
    </div>
  );
}
