'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { WhiteboardEpisodeContent, WhiteboardOp, WhiteboardProgramStep } from '@openmaic/dsl';
import { boardReviewDetails } from '@/lib/whiteboard/review-details';
import { WHITEBOARD_UNGRADED_CHECK } from '@/lib/types/stage';
import { useI18n } from '@/lib/hooks/use-i18n';
import {
  isEditableWhiteboardOperation,
  type WhiteboardEditScene,
} from '../whiteboard-edit-properties';
import { useWhiteboardEditSession } from '../whiteboard-edit-session';
import {
  measuredRunIndex,
  readWhiteboardDraftTiming,
  whiteboardDraftWindows,
  type WhiteboardDraftTiming,
} from './draft-timing';
import {
  whiteboardCameraTargets,
  widgetCueRetimeEligible,
  type WhiteboardSequenceChange,
} from './sequence-edits';

const controlClass = 'block w-full rounded-md border border-input bg-background px-2 py-1.5';
const actionClass = 'rounded-md border border-input px-3 py-1.5 disabled:opacity-50';

function useDraftTiming(source: WhiteboardEditScene) {
  const [binding, setBinding] = useState<WhiteboardDraftTiming | null>(null);
  useEffect(() => {
    let active = true;
    void readWhiteboardDraftTiming(source).then(
      (timing) => {
        if (active) setBinding(timing);
      },
      () => {
        if (active) setBinding(null);
      },
    );
    return () => {
      active = false;
    };
  }, [source]);
  return binding?.source === source ? binding : null;
}

function CueForm({
  cue,
  sentences,
  onApply,
  disabled,
  timingOnly = false,
}: {
  readonly cue: NonNullable<WhiteboardOp['cue']>;
  readonly sentences: WhiteboardProgramStep['sentences'];
  readonly onApply: (change: WhiteboardSequenceChange) => void;
  readonly disabled: boolean;
  readonly timingOnly?: boolean;
}) {
  const { t } = useI18n();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) return;
    const form = new FormData(event.currentTarget);
    const occurrence = Number(form.get('occurrence'));
    onApply({
      kind: 'cue',
      cue: {
        ...(timingOnly ? cue : { text: String(form.get('phrase')), occurrence }),
        sentenceId: String(form.get('sentence')),
      },
    });
  };
  return (
    <form onSubmit={submit}>
      <fieldset disabled={disabled} className="space-y-3">
        <legend className="mb-3 text-sm font-medium">{t('edit.whiteboard.timeline.cue')}</legend>
        <label className="block space-y-1 text-sm">
          <span>{t('edit.whiteboard.timeline.sentence')}</span>
          <select name="sentence" defaultValue={cue.sentenceId} className={controlClass}>
            {sentences.map(({ id, text }) => (
              <option key={id} value={id} dir="auto">
                {text}
              </option>
            ))}
          </select>
        </label>
        {!timingOnly && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span>{t('edit.whiteboard.timeline.phrase')}</span>
              <input
                name="phrase"
                className={controlClass}
                dir="auto"
                defaultValue={cue.text}
                required
              />
            </label>
            <label className="space-y-1 text-sm">
              <span>{t('edit.whiteboard.timeline.occurrence')}</span>
              <input
                name="occurrence"
                className={controlClass}
                type="number"
                min={1}
                step={1}
                defaultValue={cue.occurrence ?? 1}
                required
              />
            </label>
          </div>
        )}
        <button type="submit" className={actionClass}>
          {t('edit.whiteboard.timeline.applyCue')}
        </button>
      </fieldset>
    </form>
  );
}

export function WhiteboardSequencePanel({
  source,
  content,
  disabled,
}: {
  readonly source: WhiteboardEditScene;
  readonly content: WhiteboardEpisodeContent;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const apply = useWhiteboardEditSession((state) => state.applySequence);
  const timing = useDraftTiming(source);
  const windows = useMemo(
    () => (timing ? whiteboardDraftWindows(content, timing) : null),
    [content, timing],
  );
  const [selectedStep, setSelectedStep] = useState('');
  const [opIndex, setOpIndex] = useState(0);
  const stepControl = useRef<HTMLSelectElement>(null);
  const groups = useMemo(() => {
    const result = new Map<number, ReturnType<typeof boardReviewDetails>>();
    for (const detail of boardReviewDetails(source)) {
      const key = detail.step ?? 0;
      if (!result.has(key)) result.set(key, []);
      result.get(key)!.push(detail);
    }
    return [...result].sort(([a], [b]) => a - b);
  }, [source]);
  const steps = content.program.steps;
  const step = steps.find(({ id }) => id === selectedStep) ?? steps[0];
  const op = step?.ops[opIndex];
  if (!step) return null;

  const change = (edit: WhiteboardSequenceChange) => {
    if (!op || disabled) return;
    if (apply({ stepId: step.id, opIndex, operation: op }, edit, timing) && edit.kind === 'move')
      setOpIndex(opIndex + edit.direction);
  };
  const window = windows?.timeline.entries.find(
    (entry) => entry.stepId === step.id && entry.opIndex === opIndex,
  );
  const run = op?.cue && timing ? measuredRunIndex(timing, op.cue.sentenceId) : -1;
  const sentences =
    timing && run >= 0
      ? step.sentences.filter(({ id }) => measuredRunIndex(timing, id) === run)
      : [];
  const cameraTargets =
    op?.op === 'refer' && timing
      ? whiteboardCameraTargets(content, { stepId: step.id, opIndex, operation: op }, timing)
      : [];
  const showCue =
    op?.op !== 'widget' ||
    widgetCueRetimeEligible(source, content, { stepId: step.id, opIndex, operation: op });

  return (
    <section
      className="space-y-4 rounded-md border border-input p-4"
      aria-label={t('edit.whiteboard.timeline.title')}
    >
      <h2 className="text-sm font-medium">{t('edit.whiteboard.timeline.title')}</h2>
      {groups.length > 0 && (
        <aside
          className="rounded-lg border border-amber-300 p-3 text-sm"
          aria-label={t('edit.pronunciation.warnings')}
        >
          <h3 className="font-medium">{t('edit.pronunciation.warnings')}</h3>
          {source.content !== content ? (
            <p>{t('edit.whiteboard.saveFirst')}</p>
          ) : (
            groups.map(([number, rows]) => {
              const target = steps[number - 1];
              return (
                <details key={number} className="mt-2">
                  <summary className="cursor-pointer">
                    {target ? (
                      <>
                        {t('edit.whiteboard.timeline.step')} {number} · {target.title}
                      </>
                    ) : (
                      source.title
                    )}{' '}
                    ({rows.length})
                  </summary>
                  <ul className="space-y-2 py-2">
                    {rows.map(({ code, message, opIndex }, index) => {
                      const entry =
                        opIndex === undefined
                          ? timing?.timeMap.runs
                              .flatMap((r) => r.sentences)
                              .find((sentence) => sentence.sentenceId === target?.sentences[0]?.id)
                          : windows?.timeline.entries.find(
                              (e) => e.stepId === target?.id && e.opIndex === opIndex,
                            );
                      const run = entry && timing ? measuredRunIndex(timing, entry.sentenceId) : -1;
                      const time =
                        entry && run >= 0 && timing
                          ? Math.floor(
                              (timing.timeMap.runs
                                .slice(0, run)
                                .reduce((total, r) => total + r.durationMs, 0) +
                                entry.startMs) /
                                1000,
                            )
                          : null;
                      const cue =
                        target && opIndex !== undefined ? target.ops[opIndex]?.cue : undefined;
                      return (
                        <li key={index} className="border-s-2 border-amber-400 ps-3">
                          <p dir="auto">{message}</p>
                          {code === WHITEBOARD_UNGRADED_CHECK && (
                            <p
                              className="mt-1 text-muted-foreground"
                              data-testid="ungraded-check-help"
                            >
                              {t('edit.whiteboard.ungradedCheckHelp')}
                            </p>
                          )}
                          {target && (
                            <button
                              className="mt-1 underline disabled:opacity-50"
                              type="button"
                              disabled={disabled}
                              onClick={() => {
                                setSelectedStep(target.id);
                                setOpIndex(opIndex ?? 0);
                                stepControl.current?.focus();
                              }}
                            >
                              {t('edit.whiteboard.timeline.step')} {number}
                              {opIndex !== undefined && (
                                <>
                                  {' '}
                                  · {t('edit.whiteboard.timeline.operation')} {opIndex + 1}
                                </>
                              )}
                              {cue && (
                                <>
                                  {' '}
                                  · <bdi>{cue.text}</bdi>
                                </>
                              )}
                              {time !== null ? (
                                <bdi>
                                  {' '}
                                  · ≈ {Math.floor(time / 60)}:{String(time % 60).padStart(2, '0')}
                                </bdi>
                              ) : (
                                <> · {t('edit.whiteboard.timeline.measurementPending')}</>
                              )}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              );
            })
          )}
        </aside>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>{t('edit.whiteboard.timeline.step')}</span>
          <select
            ref={stepControl}
            className={controlClass}
            value={step.id}
            disabled={disabled}
            onChange={(event) => {
              setSelectedStep(event.currentTarget.value);
              setOpIndex(0);
            }}
          >
            {steps.map(({ id, title }) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        </label>
        {op && (
          <label className="space-y-1 text-sm">
            <span>{t('edit.whiteboard.timeline.operation')}</span>
            <select
              className={controlClass}
              value={opIndex}
              disabled={disabled}
              onChange={(event) => setOpIndex(Number(event.currentTarget.value))}
            >
              {step.ops.map((item, index) => (
                <option key={index} value={index}>
                  {index + 1}.{' '}
                  {t(
                    isEditableWhiteboardOperation(item)
                      ? 'edit.whiteboard.operation.' + item.op
                      : 'edit.whiteboard.timeline.operationKind.' + item.op,
                  )}
                  {'id' in item ? ' · ' + item.id : ''}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {op && (
        <div className="flex gap-2">
          <button
            type="button"
            className={actionClass}
            disabled={disabled || opIndex === 0}
            onClick={() => change({ kind: 'move', direction: -1 })}
          >
            {t('edit.whiteboard.timeline.earlier')}
          </button>
          <button
            type="button"
            className={actionClass}
            disabled={disabled || opIndex === step.ops.length - 1}
            onClick={() => change({ kind: 'move', direction: 1 })}
          >
            {t('edit.whiteboard.timeline.later')}
          </button>
        </div>
      )}
      {window && (
        <p role="status" className="text-sm">
          {t('edit.whiteboard.timeline.mediaWindow', {
            start: Math.round(window.startMs),
            end: Math.round(window.endMs),
          })}
        </p>
      )}
      {op?.op === 'refer' && cameraTargets.length > 1 && (
        <form
          key={JSON.stringify([step.id, opIndex, op.ids])}
          onSubmit={(event) => {
            event.preventDefault();
            const targetId = new FormData(event.currentTarget).get('target');
            if (typeof targetId === 'string') change({ kind: 'camera-target', targetId });
          }}
          className="space-y-2"
        >
          <label className="block space-y-1 text-sm">
            <span>{t('edit.whiteboard.timeline.cameraTarget')}</span>
            <select
              name="target"
              defaultValue={op.ids[0]}
              disabled={disabled}
              className={controlClass}
            >
              {cameraTargets.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className={actionClass} disabled={disabled}>
            {t('edit.whiteboard.timeline.applyCameraTarget')}
          </button>
        </form>
      )}
      {showCue && op?.cue && sentences.length > 0 && (
        <CueForm
          key={JSON.stringify([step.id, opIndex, op.cue])}
          cue={op.cue}
          sentences={sentences}
          onApply={change}
          disabled={disabled}
          timingOnly={op.op === 'widget'}
        />
      )}
      {showCue && op?.cue && sentences.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('edit.whiteboard.timeline.measurementPending')}
        </p>
      )}
    </section>
  );
}
