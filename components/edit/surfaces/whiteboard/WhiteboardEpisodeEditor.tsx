'use client';

import { BoardCanvas } from './BoardCanvas';
import type { FormEvent } from 'react';
import { WHITEBOARD_COLORS, WHITEBOARD_TEXT_ANCHORS } from '@openmaic/dsl';
import { isSameWhiteboardSaveTarget } from '@/lib/edit/whiteboard-visual-save';
import { useI18n } from '@/lib/hooks/use-i18n';
import {
  findWhiteboardEditObject,
  isEditableWhiteboardOperation,
  whiteboardEditObjectId,
  whiteboardObjectProperties,
  whiteboardPropertyKind,
  whiteboardPropertyValue,
  type EditableWhiteboardOperation,
  type WhiteboardEditProperty,
  type WhiteboardPropertiesEdit,
} from './whiteboard-edit-properties';
import { useWhiteboardEditSession } from './whiteboard-edit-session';
import { useWhiteboardDraftLifecycle } from './use-whiteboard-surface';
import { WhiteboardSequencePanel } from './timeline/WhiteboardSequencePanel';
import { WhiteboardDraftRepair } from './WhiteboardDraftRepair';
import { WhiteboardVisualSaveControls } from './WhiteboardVisualSaveControls';

const controlClass = 'block w-full rounded-md border border-input bg-background px-2 py-1.5';
const actionClass = 'rounded-md border border-input px-3 py-1.5 disabled:opacity-50';

const toggleValues = ['true', 'false'] as const;
const arrowValues = [...toggleValues, 'both'] as const;

function propertyInputValue(property: WhiteboardEditProperty, text: string) {
  if (property === 'rows') {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }
  if (property === 'label' && text === '') return undefined;
  if (whiteboardPropertyKind(property) === 'text') return text;
  if (text === '') return undefined;
  switch (whiteboardPropertyKind(property)) {
    case 'number':
      return Number(text);
    case 'toggle':
    case 'arrow':
      return text === 'both' ? text : text === 'true';
    default:
      return text;
  }
}

function PropertyInput({
  operation,
  property,
}: {
  readonly operation: EditableWhiteboardOperation;
  readonly property: WhiteboardEditProperty;
}) {
  const { t } = useI18n();
  const value = whiteboardPropertyValue(operation, property);
  const kind = whiteboardPropertyKind(property);
  const options =
    kind === 'color'
      ? WHITEBOARD_COLORS
      : kind === 'anchor'
        ? WHITEBOARD_TEXT_ANCHORS
        : kind === 'toggle'
          ? toggleValues
          : kind === 'arrow'
            ? arrowValues
            : null;
  const common = {
    name: property,
    defaultValue: Array.isArray(value) ? JSON.stringify(value) : String(value ?? ''),
    className: controlClass,
  };
  return (
    <label className="min-w-0 space-y-1 text-sm">
      <span>{t('edit.whiteboard.property.' + property)}</span>
      {options ? (
        <select {...common}>
          <option value="">{t('edit.whiteboard.value.default')}</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {t('edit.whiteboard.value.' + option)}
            </option>
          ))}
        </select>
      ) : kind === 'text' || kind === 'rows' ? (
        <textarea
          {...common}
          rows={2}
          required={property !== 'label'}
          dir={property === 'latex' || property === 'd' ? 'ltr' : 'auto'}
        />
      ) : (
        <input {...common} type="number" step="any" dir="ltr" />
      )}
    </label>
  );
}

function PropertyPanel({
  operation,
  disabled,
}: {
  readonly operation: EditableWhiteboardOperation;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const apply = useWhiteboardEditSession((state) => state.apply);
  const properties = whiteboardObjectProperties(operation);
  const handleApply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) return;
    const fields = new FormData(event.currentTarget);
    const changes = Object.fromEntries(
      properties.map((property) => [
        property,
        propertyInputValue(property, String(fields.get(property) ?? '')),
      ]),
    ) as WhiteboardPropertiesEdit;
    apply(changes);
  };
  return (
    <form onSubmit={handleApply} className="min-w-0 flex-1">
      <fieldset disabled={disabled} className="space-y-4">
        <legend className="mb-3 text-sm font-medium">{t('edit.whiteboard.properties')}</legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {properties.map((property) => (
            <PropertyInput key={property} operation={operation} property={property} />
          ))}
        </div>
        <button type="submit" className={actionClass}>
          {t('edit.whiteboard.apply')}
        </button>
      </fieldset>
    </form>
  );
}

export function WhiteboardEpisodeEditor() {
  const { t } = useI18n();
  const { scene, locked } = useWhiteboardDraftLifecycle();
  const { source, history, selection, failure, saveAnchor, select, undo, redo } =
    useWhiteboardEditSession();
  if (!scene) {
    return <WhiteboardDraftRepair />;
  }
  const currentTarget = isSameWhiteboardSaveTarget(saveAnchor, scene);
  const content = currentTarget ? (history?.present ?? scene.content) : scene.content;
  const operation =
    selection && currentTarget ? findWhiteboardEditObject(content, selection) : undefined;
  const items = content.program.steps.flatMap((step) =>
    step.ops.flatMap((op, opIndex) =>
      isEditableWhiteboardOperation(op) ? [{ step, op, opIndex }] : [],
    ),
  );
  const disabled = locked || source !== scene;

  return (
    <section aria-label={t('edit.whiteboard.objects')} className="h-full w-full overflow-auto p-5">
      <div className="mx-auto max-w-screen-2xl space-y-4">
        <p className="text-sm text-muted-foreground" role="status">
          {t('edit.whiteboard.localDraft')}
        </p>
        <div className="flex gap-2">
          <button
            className={actionClass}
            type="button"
            onClick={undo}
            disabled={disabled || !history?.past.length}
          >
            {t('edit.undo')}
          </button>
          <button
            className={actionClass}
            type="button"
            onClick={redo}
            disabled={disabled || !history?.future.length}
          >
            {t('edit.redo')}
          </button>
        </div>
        <WhiteboardVisualSaveControls scene={scene} locked={locked} />
        {locked && (
          <p role="status" className="text-sm">
            {t('edit.whiteboard.locked')}
          </p>
        )}
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_19rem]">
          <BoardCanvas key={scene.id} content={content} disabled={disabled} />
          <aside className="min-w-0 space-y-3 rounded-xl border p-3">
            {items.length === 0 ? (
              <p className="text-sm">{t('edit.whiteboard.empty')}</p>
            ) : (
              <div className="flex flex-col-reverse gap-4">
                <details>
                  <summary className="cursor-pointer text-sm font-medium">
                    {t('edit.whiteboard.objects')} · {items.length}
                  </summary>
                  <div className="mt-2 flex max-h-72 flex-col gap-2 overflow-auto">
                    {items.map(({ step, op, opIndex }) => {
                      const selected =
                        selection?.stepId === step.id &&
                        selection.objectId === whiteboardEditObjectId(op) &&
                        selection.opIndex === opIndex;
                      return (
                        <button
                          key={step.id + ':' + opIndex}
                          className="rounded-md border border-input px-2 py-1.5 text-start text-sm aria-pressed:bg-accent disabled:opacity-50"
                          type="button"
                          aria-pressed={selected}
                          disabled={disabled}
                          onClick={() =>
                            select({
                              stepId: step.id,
                              objectId: whiteboardEditObjectId(op),
                              opIndex,
                            })
                          }
                        >
                          <span className="block truncate">{step.title}</span>
                          <span className="block truncate text-muted-foreground">
                            {t('edit.whiteboard.operation.' + op.op)} · {whiteboardEditObjectId(op)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </details>
                {operation ? (
                  <PropertyPanel
                    key={JSON.stringify([selection, operation])}
                    operation={operation}
                    disabled={disabled}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t('edit.whiteboard.selectObject')}
                  </p>
                )}
              </div>
            )}
          </aside>
        </div>
        <WhiteboardSequencePanel
          key={scene.stageId + ':' + scene.id}
          source={scene}
          content={content}
          disabled={disabled}
        />
        <details>
          <summary className="cursor-pointer">{t('edit.whiteboard.reflow')}</summary>
          <WhiteboardDraftRepair />
        </details>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {t(
              failure === 'sequence' || failure === 'timing'
                ? 'edit.whiteboard.timeline.' + failure
                : 'edit.whiteboard.invalid',
            )}
          </p>
        )}
      </div>
    </section>
  );
}
