'use client';

import { useState } from 'react';
import { whiteboardVisualDelta } from '@/lib/edit/whiteboard-episode-properties';
import {
  commitWhiteboardDraft,
  isSameWhiteboardSaveTarget,
  whiteboardSaveIsAvailable,
  type WhiteboardSaveOutcome,
} from '@/lib/edit/whiteboard-visual-save';
import { useI18n } from '@/lib/hooks/use-i18n';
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
  const [result, setResult] = useState<{ source: WhiteboardEditScene; status: SaveStatus }>();
  if (
    !whiteboardSaveIsAvailable() ||
    !source ||
    !history ||
    !saveAnchor ||
    !isSameWhiteboardSaveTarget(saveAnchor, scene)
  )
    return null;

  const delta = whiteboardVisualDelta(source.content, history.present);
  const draft = history.present;
  const retime = delta.kind !== 'visual' && whiteboardCueRetimeDelta(source.content, draft);
  const order =
    delta.kind !== 'visual' && !retime && whiteboardAdjacentOrderDelta(source.content, draft);
  const changed = delta.kind === 'visual' ? delta.changes.length > 0 : Boolean(retime || order);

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
        : delta.kind !== 'visual' && !retime && !order
          ? 'unsupported'
          : status === 'saved' && changed
            ? undefined
            : status;

  async function run(kind: 'save' | 'save-sequence' | 'reload') {
    if (busy || locked || (kind !== 'reload' && (needsReload || !changed))) return;
    // The handle works only on this draft, and never on a newly mounted or changed draft.
    const active = () => {
      const session = useWhiteboardEditSession.getState();
      return session.saveAnchor === saveAnchor && session.history?.present === draft;
    };
    setResult({ source: source!, status: kind === 'reload' ? 'reloading' : 'saving' });
    const outcome = await commitWhiteboardDraft(
      source!,
      saveAnchor!,
      kind === 'reload' ? { kind } : { kind, draft },
      active,
    );
    if (!active()) return;
    if (outcome.kind === 'inactive') {
      setResult(undefined);
      return;
    }
    if (outcome.kind === 'saved' || outcome.kind === 'reloaded') {
      useWhiteboardEditSession.getState().seed(outcome.scene, true);
      setResult({ source: outcome.scene, status: outcome.kind });
    } else {
      setResult({ source: source!, status: outcome.kind });
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={actionClass}
          disabled={locked || busy || needsReload || !changed}
          onClick={() => void run(retime || order ? 'save-sequence' : 'save')}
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
            onClick={() => void run('reload')}
          >
            {t('edit.whiteboard.saveVisual.reload')}
          </button>
        )}
      </div>
      {message && (
        <p
          className="text-sm"
          role={busy || message === 'saved' || message === 'reloaded' ? 'status' : 'alert'}
        >
          {t('edit.whiteboard.saveVisual.' + message)}
        </p>
      )}
    </div>
  );
}
