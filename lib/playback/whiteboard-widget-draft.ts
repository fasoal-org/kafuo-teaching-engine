import { checkTypedInput } from '@/lib/interaction/typed-answers';
import { normalizeDigits } from '@/lib/math-evaluator/answer';
import type { WhiteboardRuntimeMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  createWidgetActivityBridge,
  type VisibleWidgetActivity,
} from '@/packages/@openmaic/whiteboard-runtime/src/widgets/authority-bridge';

type Candidate = NonNullable<ReturnType<ReturnType<typeof createWidgetActivityBridge>['restore']>>;
export type WhiteboardWidgetDraftSnapshot = Candidate['snapshot'];

/** Connect a verified frame to the active attempt's ordinary activity draft. */
export function createWhiteboardWidgetDraftInput(
  binding: VisibleWidgetActivity,
  currentBinding: () => VisibleWidgetActivity | null,
  renderValue: (value: number) => void,
) {
  const bridge = createWidgetActivityBridge(binding, currentBinding);
  const listeners = new Set<(candidate: Candidate) => void>();
  let draftToRestore: number | undefined;

  return {
    scope: binding.scope,
    isConnected: () => bridge.isConnected(),
    preservesDraft: (snapshot: unknown) => bridge.draftForSameAttempt(snapshot) !== null,
    receive(message: WhiteboardRuntimeMessage, source: object) {
      const candidate = bridge.fromWidget(message, source);
      if (candidate) for (const listener of listeners) listener(candidate);
    },
    subscribe(listener: (candidate: Candidate) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    fromNumeric(draft: string): Candidate | null {
      const normalized = normalizeDigits(draft.trim());
      if (
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) ||
        checkTypedInput('numeric', draft, { gtp11: true }) !== 'readable'
      ) {
        return null;
      }
      return bridge.fromNumeric(Number(normalized), binding.deliveryRef);
    },
    matches(snapshot: unknown) {
      return bridge.restore(snapshot) !== null;
    },
    restore(snapshot: unknown) {
      const candidate = bridge.restore(snapshot);
      draftToRestore = candidate?.snapshot.value;
      if (draftToRestore !== undefined) renderValue(draftToRestore);
    },
    onPainted() {
      if (draftToRestore === undefined || !bridge.isConnected()) return;
      const value = draftToRestore;
      draftToRestore = undefined;
      renderValue(value);
    },
  };
}

export type WhiteboardWidgetDraftInput = ReturnType<typeof createWhiteboardWidgetDraftInput>;
