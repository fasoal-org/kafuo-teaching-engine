'use client';
import { useState } from 'react';
import { ChevronUp, ChevronDown } from 'lucide-react';
import { useI18n } from '@/lib/hooks/use-i18n';
import type { Scene } from '@/lib/types/stage';
import { boardReviewDetails } from '@/lib/whiteboard/review-details';
import { keepsTeachingOrder } from '@/lib/edit/scene-defaults';
import { WhiteboardDraftRepair } from './WhiteboardDraftRepair';
import { useWhiteboardEditSession } from './whiteboard-edit-session';

export function BoardRail({
  scenes,
  active,
  open,
  locked,
}: {
  scenes: readonly Scene[];
  active: string | null;
  open: (id: string) => void;
  locked: boolean;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<{ base: string; ids: string[] }>();
  const [error, setError] = useState(false);
  const ids = scenes.map((s) => s.id);
  const base = JSON.stringify(ids);
  const order = draft?.base === base ? draft.ids : ids;
  const byId = new Map(scenes.map((s) => [s.id, s]));
  function move(from: number, to: number) {
    if (locked || from < 0 || to < 0 || to >= order.length || from === to) return;
    const next = order.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    if (!keepsTeachingOrder(next.map((id) => byId.get(id)!))) {
      setError(true);
      return;
    }
    setError(false);
    setDraft(JSON.stringify(next) === base ? undefined : { base, ids: next });
  }
  return (
    <>
      {(error || order !== ids) && (
        <div className="sticky top-0 z-10 space-y-1 bg-background py-2 text-xs">
          {error && <p role="alert">{t('edit.whiteboard.orderError')}</p>}
          {order !== ids && <WhiteboardDraftRepair order={order} />}
          <button
            className="w-full py-1"
            disabled={locked}
            onClick={() => {
              setDraft(undefined);
              setError(false);
            }}
          >
            {t('edit.whiteboard.resetOrder')}
          </button>
        </div>
      )}
      <ol className="space-y-2">
        {order.map((id, i) => {
          const scene = byId.get(id)!;
          const warnings = boardReviewDetails(scene);
          return (
            <li
              key={id}
              draggable={!locked}
              onDragStart={(e) => e.dataTransfer.setData('application/x-board-scene', id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                move(order.indexOf(e.dataTransfer.getData('application/x-board-scene')), i);
              }}
              className="flex items-center gap-1 rounded-lg border p-1 text-xs aria-current:border-primary aria-current:bg-accent"
              aria-current={active === id ? 'step' : undefined}
            >
              <button
                className="min-w-0 flex-1 p-1 text-start"
                disabled={locked}
                onClick={() => {
                  const { history, source } = useWhiteboardEditSession.getState();
                  if (
                    active !== id &&
                    history &&
                    history.present !== source?.content &&
                    !window.confirm(t('edit.whiteboard.discard'))
                  )
                    return;
                  open(id);
                }}
              >
                <span className="block text-muted-foreground">
                  {i + 1} {scene.type === 'quiz' && t('edit.whiteboard.quizLabel')}
                </span>
                <span className="line-clamp-3">{scene.title}</span>
                {warnings.length > 0 && (
                  <span
                    role="status"
                    className="mt-1 block rounded bg-amber-50 p-1 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                  >
                    {t('edit.pronunciation.warnings')} · {warnings.length}
                    <span className="line-clamp-2" dir="auto">
                      {warnings[0]!.message}
                    </span>
                  </span>
                )}
              </button>
              <div className="flex flex-col">
                {([-1, 1] as const).map((delta) => (
                  <button
                    key={delta}
                    className="rounded p-1 hover:bg-muted disabled:opacity-25"
                    aria-label={
                      t(delta === 1 ? 'edit.whiteboard.moveDown' : 'edit.whiteboard.moveUp') +
                      ' ' +
                      scene.title
                    }
                    disabled={locked || !order[i + delta]}
                    onClick={() => move(i, i + delta)}
                  >
                    {delta === 1 ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
