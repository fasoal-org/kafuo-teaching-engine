'use client';
import { useState } from 'react';
import { getPersistenceRequestHeaders } from '@/lib/persistence/bootstrap';
import { fetchSceneRevisions, sceneRev } from '@/lib/persistence/scene-revision-registry';
import {
  useStageStore,
  stageDocumentWriteAccess,
  isStageDocumentDurable,
  isStageEditingLocked,
  beginStageInsertion,
  drainStageDocumentWrites,
} from '@/lib/store/stage';
import { useWhiteboardEditSession } from './whiteboard-edit-session';
import { whiteboardSaveIsAvailable } from '@/lib/edit/whiteboard-visual-save';
import { useI18n } from '@/lib/hooks/use-i18n';

type Field = {
  sceneId: string;
  order: number;
  id: string;
  kind: string;
  previousText: string;
  cues: string[];
};

export function WhiteboardDraftRepair({ order }: { order?: string[] } = {}) {
  const dirty = useWhiteboardEditSession(
    (s) => !!s.history && s.history.present !== s.source?.content,
  );
  const { t } = useI18n();
  const stage = useStageStore((s) => s.stage);
  const scenes = useStageStore((s) => s.scenes);
  const owned = useStageStore((s) => s.isOwner && !s.readOnly);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  if (
    !owned ||
    stage?.teachingMode !== 'whiteboard' ||
    stageDocumentWriteAccess(stage.id) !== 'writable' ||
    !whiteboardSaveIsAvailable()
  )
    return <p className="m-6">{t('edit.whiteboard.unavailable')}</p>;
  const fields: Field[] = [];
  for (const scene of order ? [] : scenes) {
    if (scene.type !== 'whiteboard-episode') continue;
    const base = { sceneId: scene.id, order: scene.order };
    for (const step of scene.content.program.steps) {
      for (const op of step.ops) {
        if (op.op === 'write' || (op.op === 'image' && op.alt))
          fields.push({
            ...base,
            kind: op.op,
            id: op.id,
            previousText: op.op === 'write' ? op.text : op.alt!,
            cues: [],
          });
      }
      for (const sentence of step.sentences) {
        fields.push({
          ...base,
          kind: 'sentence',
          id: sentence.id,
          previousText: sentence.text,
          cues: [
            ...new Set(
              step.ops.flatMap((o) => (o.cue?.sentenceId === sentence.id ? [o.cue.text] : [])),
            ),
          ],
        });
      }
    }
  }
  const matches = fields.filter((f) => search.trim() && f.previousText.includes(search.trim()));
  async function save(form: HTMLFormElement, stageId: string) {
    if (dirty) {
      setStatus(t('edit.whiteboard.saveFirst'));
      return;
    }
    if (busy || isStageEditingLocked(stageId)) return;
    const values = new FormData(form);
    const edits = matches.flatMap(({ order: _order, cues, ...f }, i) => {
      const text = String(values.get('v' + i) ?? '').trim();
      if (!text || text === f.previousText) return [];
      const from = cues.find((c) => !text.includes(c));
      return [
        {
          ...f,
          text,
          ...(from
            ? { cueReplacement: { from, to: String(values.get('c' + i) ?? '').trim() } }
            : {}),
        },
      ];
    });
    const handle = beginStageInsertion(stageId);
    handle.lock();
    setBusy(true);
    setStatus('');
    try {
      await drainStageDocumentWrites(stageId);
      handle.holdWrites();
      const manifest = await fetchSceneRevisions(stageId);
      const headers = await getPersistenceRequestHeaders();
      if (
        !manifest ||
        !handle.isCurrent() ||
        !isStageDocumentDurable(stageId) ||
        scenes !== useStageStore.getState().scenes ||
        scenes.some(
          (s) => sceneRev(stageId, s.id) !== manifest.scenes.find((row) => row.id === s.id)?.rev,
        )
      )
        throw new Error('STALE_DRAFT');
      const response = await fetch(
        '/api/stages/' + encodeURIComponent(stageId) + '/whiteboard-repair',
        {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          credentials: 'same-origin',
          redirect: 'error',
          body: JSON.stringify({ revision: manifest.rev, edits, order }),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.code ?? 'SAVE_FAILED');
      if (handle.isCurrent()) {
        handle.release();
        window.location.reload();
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'SAVE_FAILED');
    } finally {
      handle.release();
      setBusy(false);
    }
  }
  if (order)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(e.currentTarget, stage.id);
        }}
      >
        <button
          disabled={busy || dirty}
          className="w-full rounded-md bg-primary px-2 py-2 text-primary-foreground disabled:opacity-50"
        >
          {t('edit.whiteboard.saveOrder')}
        </button>
        <p role="status">{dirty ? t('edit.whiteboard.saveFirst') : status}</p>
      </form>
    );
  return (
    <form
      className="mx-auto h-full max-w-2xl space-y-4 overflow-auto p-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget, stage.id);
      }}
    >
      <h2 className="text-lg font-semibold">{t('edit.whiteboard.reflow')}</h2>
      <p>{t('edit.whiteboard.reflowHelp')}</p>
      <fieldset disabled={busy} className="space-y-4">
        <input
          type="search"
          className="w-full rounded border p-2"
          aria-label={t('edit.whiteboard.find')}
          placeholder={t('edit.whiteboard.find')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {matches.map((f, i) => (
          <div key={JSON.stringify([f.sceneId, f.id, f.kind])} className="space-y-1">
            <label>
              {f.order} · {t('edit.whiteboard.field.' + f.kind)}
              <textarea
                className="w-full rounded border p-2"
                rows={3}
                required
                dir="auto"
                name={'v' + i}
                defaultValue={f.previousText}
              />
            </label>
            {f.cues.length > 0 && (
              <label>
                {t('edit.whiteboard.cueChange')} ({f.cues.join(' · ')})
                <input className="w-full rounded border p-2" name={'c' + i} />
              </label>
            )}
          </div>
        ))}
        <button type="submit" className="rounded bg-primary px-4 py-2 text-primary-foreground">
          {t('edit.whiteboard.applyFlow')}
        </button>
      </fieldset>
      <p role="status">{busy ? t('edit.whiteboard.savingFlow') : status}</p>
    </form>
  );
}
