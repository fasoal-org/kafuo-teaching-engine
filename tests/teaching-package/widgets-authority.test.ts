import type { ActivityAction } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';
import type { BindableBankQuestion } from '@/lib/server/teaching-package/activity-key-authority';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import {
  parseWhiteboardRuntimeMessage,
  whiteboardRuntimeMessage,
  type WhiteboardJsonValue,
  type WhiteboardWidgetEvent,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  createWidgetActivityBridge,
  type VisibleWidgetActivity,
  type WidgetActivityScope,
} from '@/packages/@openmaic/whiteboard-runtime/src/widgets/authority-bridge';
import {
  persistableActivityState,
  reduceActivity,
  restoreActivityState,
  startActivity,
} from '@/lib/interaction/activity-runtime';
import { createWhiteboardWidgetDraftInput } from '@/lib/playback/whiteboard-widget-draft';

const scope: WidgetActivityScope = {
  stageId: 'stage-preview',
  versionId: 'version-pinned',
  sceneId: 'scene-demo',
  episodeId: 'episode-demo',
  activityId: 'demand-shift',
  attemptRef: 'opaque-fixture-attempt',
  widgetId: 'sd',
  widgetInstanceRef: 'visible-demand-curve',
};
const prompt = 'Drag the demand curve one graph unit to the right and submit the shift value.';
const bankItem: BindableBankQuestion = {
  questionId: 710,
  rowVersion: 2,
  prompt,
  kind: 'numeric',
  answer: { type: 'number', value: 1 },
};
const action: ActivityAction = {
  id: scope.activityId,
  type: 'activity',
  pattern: 'prediction',
  prompt,
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '1' },
  authority: { source: 'bank', questionId: bankItem.questionId, rowVersion: bankItem.rowVersion },
  help: { explanation: 'The approved change is one graph unit.' },
};
const scenes = [{ id: scope.sceneId, type: 'whiteboard-episode', actions: [{ ...action }] }];

function grade(response: string, evidence: BindableBankQuestion[] = [bankItem]) {
  return gradeActivityInScenes(
    scenes,
    scope.sceneId,
    scope.activityId,
    response,
    true,
    {},
    {
      bankItems: evidence,
    },
  );
}

function drag(
  to: WhiteboardJsonValue,
  fields: Partial<WhiteboardWidgetEvent> = {},
  episodeId = scope.episodeId,
) {
  const parsed = parseWhiteboardRuntimeMessage(
    whiteboardRuntimeMessage('widget-event', {
      episodeId,
      event: {
        widgetId: scope.widgetId,
        kind: 'supply-demand',
        event: 'drag',
        param: 'demandShift',
        from: 0,
        to,
        ...fields,
      },
    }),
  );
  if (parsed?.kind !== 'widget-event') throw new Error('Expected a valid fixture widget event');
  return parsed;
}

function fixture() {
  const deliveryRef = {};
  let current: VisibleWidgetActivity = { scope, deliveryRef, visible: true };
  const bridge = createWidgetActivityBridge(current, () => current);
  return {
    bridge,
    deliveryRef,
    change: (patch: Partial<VisibleWidgetActivity>) => {
      current = { ...current, ...patch };
    },
    attach: () => createWidgetActivityBridge(current, () => current),
  };
}

describe('widget activity candidate through the existing grader', () => {
  it('restores the journal draft only for the same attempt in a fresh verified frame', () => {
    let current: VisibleWidgetActivity = { scope, deliveryRef: {}, visible: true };
    let rendered: number | null = null;
    const bind = () =>
      createWhiteboardWidgetDraftInput(
        current,
        () => current,
        (value) => {
          rendered = value;
        },
      );
    let draft = startActivity(action, 0);
    const input = bind();
    const unsubscribe = input.subscribe(({ response, snapshot }) => {
      draft = reduceActivity(draft, { type: 'edit', draft: response, widgetDraft: snapshot });
    });
    input.receive(drag(2), {});
    expect(draft.draft).toBe('');
    input.receive(drag(2), current.deliveryRef);
    expect(draft).toMatchObject({ draft: '2', response: null, phase: 'answering' });
    expect(input.fromNumeric('٢')).toEqual({ response: '2', snapshot: draft.widgetDraft });
    expect(input.fromNumeric('٢ متر')).toBeNull();
    expect(input.fromNumeric('4')).toBeNull();
    expect(input.fromNumeric('1,2')).toBeNull();
    const saved = JSON.parse(JSON.stringify(persistableActivityState(draft, 120)));
    const restored = restoreActivityState(saved, action.id)!;
    unsubscribe();

    current = { ...current, visible: false };
    expect(input.preservesDraft(restored.widgetDraft)).toBe(true);
    expect(input.matches(restored.widgetDraft)).toBe(false);
    expect(input.fromNumeric('1')).toBeNull();
    input.restore(restored.widgetDraft);
    expect(rendered).toBeNull();

    current = { ...current, deliveryRef: {}, visible: true };
    const reloaded = bind();
    input.restore(restored.widgetDraft);
    expect(rendered).toBeNull();
    reloaded.restore(restored.widgetDraft);
    expect(rendered).toBe(2);
    rendered = null;
    reloaded.onPainted();
    expect(rendered).toBe(2);
    expect(grade(restored.draft).result.status).toBe('incorrect');

    for (const changed of [
      { attemptRef: 'another-attempt' },
      { widgetInstanceRef: 'new-revision' },
    ]) {
      rendered = null;
      current = { ...current, scope: { ...scope, ...changed }, deliveryRef: {} };
      const replacement = bind();
      replacement.restore(restored.widgetDraft);
      expect(replacement.matches(restored.widgetDraft)).toBe(false);
      expect(replacement.preservesDraft(restored.widgetDraft)).toBe(false);
      expect(rendered).toBeNull();
    }
  });

  it.each([
    [1, false, 'correct'],
    [0, true, 'incorrect'],
  ] as const)(
    'grades value %s independently of widget feedback correct=%s',
    (value, correct, status) => {
      const { bridge, deliveryRef } = fixture();
      const pointer = bridge.fromWidget(
        drag(value, {
          from: 2,
          result: { correct, matched: 'widget-only' },
          state: { answered: correct, answerKey: 'widget-only' },
        }),
        deliveryRef,
      )!;
      // This is the value a keyboard-operable numeric control supplies via valueAsNumber.
      const accessible = bridge.fromNumeric(value, deliveryRef)!;
      expect(pointer).toEqual({ response: String(value), snapshot: { scope, value } });
      expect(accessible).toEqual(pointer);
      const verdict = grade(pointer.response);
      expect(verdict.result).toMatchObject({ status, evidenceClass: 'formative' });
      expect(verdict.authority).toEqual(action.authority);
      expect(grade(accessible.response)).toEqual(verdict);
      expect(JSON.stringify(pointer)).not.toContain('widget-only');
    },
  );

  it('keeps the response ungraded when the pinned authority is missing or stale', () => {
    const { bridge, deliveryRef } = fixture();
    const candidate = bridge.fromWidget(drag(1, { result: { correct: true } }), deliveryRef)!;
    for (const evidence of [[], [{ ...bankItem, rowVersion: bankItem.rowVersion - 1 }]]) {
      const verdict = grade(candidate.response, evidence);
      expect(verdict.result).toMatchObject({ status: 'not_gradable', evidenceClass: 'formative' });
      expect(verdict).not.toHaveProperty('explanation');
    }
  });

  it('uses the same bounded numeric normalization for pointer and accessible input', () => {
    const { bridge, deliveryRef } = fixture();
    for (const value of [-3, -0, 0.5, 3]) {
      const pointer = bridge.fromWidget(drag(value), deliveryRef);
      expect(pointer).toEqual(bridge.fromNumeric(value, deliveryRef));
      expect(pointer?.response).toBe(String(value));
    }
    for (const value of [NaN, Infinity, -3.01, 3.01]) {
      expect(bridge.fromNumeric(value, deliveryRef)).toBeNull();
    }
  });

  it.each([
    drag(1, {}, 'other-episode'),
    drag(1, { widgetId: 'another-widget' }),
    drag(1, { kind: 'seasons' }),
    drag(1, { param: 'supplyShift' }),
    drag(1, { event: 'morph' }),
    drag('1'),
    drag({ value: 1 }),
    drag(3.01),
  ])('refuses a widget event outside the active instance or scalar domain %#', (message) => {
    const { bridge, deliveryRef } = fixture();
    expect(bridge.fromWidget(message, deliveryRef)).toBeNull();
  });

  it('restores just the candidate for the same authorized attempt in a reattached delivery', () => {
    const current = fixture();
    const saved = current.bridge.fromWidget(drag(1), current.deliveryRef)!.snapshot;
    const serialized: unknown = JSON.parse(JSON.stringify(saved));
    const newDelivery = {};
    current.change({ deliveryRef: newDelivery });
    expect(current.bridge.restore(serialized)).toBeNull();
    const reattached = current.attach();
    expect(reattached.fromWidget(drag(1), current.deliveryRef)).toBeNull();
    expect(reattached.fromNumeric(1, current.deliveryRef)).toBeNull();
    expect(reattached.restore(serialized)).toEqual({ response: '1', snapshot: saved });
    expect(reattached.fromWidget(drag(1), newDelivery)?.response).toBe('1');
  });

  it.each([
    'attemptRef',
    'widgetInstanceRef',
    'stageId',
    'versionId',
    'sceneId',
    'episodeId',
    'activityId',
    'widgetId',
  ] as const)('rejects stale candidate input and restore when %s changes', (field) => {
    const current = fixture();
    const original = current.bridge.fromWidget(drag(1), current.deliveryRef)!;
    current.change({ scope: { ...scope, [field]: 'different' } });
    expect(current.bridge.fromWidget(drag(1), current.deliveryRef)).toBeNull();
    expect(current.bridge.fromNumeric(1, current.deliveryRef)).toBeNull();
    expect(current.attach().restore(original.snapshot)).toBeNull();
  });

  it('blocks both inputs and restoration while the widget is out of the authorized view', () => {
    const current = fixture();
    const saved = current.bridge.fromWidget(drag(1), current.deliveryRef)!.snapshot;
    current.change({ visible: false });
    expect(current.bridge.fromWidget(drag(1), current.deliveryRef)).toBeNull();
    expect(current.bridge.fromNumeric(1, current.deliveryRef)).toBeNull();
    expect(current.bridge.restore(saved)).toBeNull();
  });

  it('validates draft snapshots and copies only the expected scope and scalar', () => {
    const { bridge } = fixture();
    const saved = { scope, value: 1 };
    expect(bridge.restore(Object.create(saved))).toBeNull();
    expect(bridge.restore({ ...saved, value: '1' })).toBeNull();
    expect(bridge.restore({ ...saved, value: 4 })).toBeNull();
    expect(
      bridge.restore({ scope: { ...scope, foreign: 'ignore' }, value: 1, grade: 'correct' }),
    ).toEqual({
      snapshot: saved,
      response: '1',
    });
  });
});
