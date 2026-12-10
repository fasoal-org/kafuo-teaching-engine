import { WHITEBOARD_BRIDGE_ID_MAX, type WhiteboardRuntimeMessage } from '../host-protocol';

export interface WidgetActivityScope {
  readonly stageId: string;
  readonly versionId: string;
  readonly sceneId: string;
  readonly episodeId: string;
  readonly activityId: string;
  /** Opaque attempt identity supplied by the authorized activity host. */
  readonly attemptRef: string;
  readonly widgetId: string;
  /** Distinguishes authored instances that reuse an id, including a later question. */
  readonly widgetInstanceRef: string;
}

export interface VisibleWidgetActivity {
  readonly scope: WidgetActivityScope;
  /** The host rotates this reference after leaving the visible activity or replacing its frame. */
  readonly deliveryRef: object;
  readonly visible: boolean;
}

interface WidgetCandidateSnapshot {
  readonly scope: WidgetActivityScope;
  readonly value: number;
}

interface WidgetCandidate {
  readonly snapshot: WidgetCandidateSnapshot;
  /** The ordinary unitless numeric response, ready for explicit activity submission. */
  readonly response: string;
}

const scopeKeys = [
  'stageId',
  'versionId',
  'sceneId',
  'episodeId',
  'activityId',
  'attemptRef',
  'widgetId',
  'widgetInstanceRef',
] as const satisfies readonly (keyof WidgetActivityScope)[];

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sameScope(candidate: unknown, scope: WidgetActivityScope): boolean {
  return isRecord(candidate) && scopeKeys.every((key) => candidate[key] === scope[key]);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= WHITEBOARD_BRIDGE_ID_MAX &&
    value.trim() === value
  );
}

/**
 * Adapt the upstream supply-and-demand demo's demandShift control to the current activity.
 * The host supplies the visible authored binding and exact frame identity. The activity
 * pipeline retains its existing grading and release authority.
 */
export function createWidgetActivityBridge(
  binding: VisibleWidgetActivity,
  currentBinding: () => VisibleWidgetActivity | null,
) {
  if (!scopeKeys.every((key) => validId(binding.scope[key]))) {
    throw new Error('Invalid widget activity scope');
  }
  const {
    stageId,
    versionId,
    sceneId,
    episodeId,
    activityId,
    attemptRef,
    widgetId,
    widgetInstanceRef,
  } = binding.scope;
  const scope: WidgetActivityScope = Object.freeze({
    stageId,
    versionId,
    sceneId,
    episodeId,
    activityId,
    attemptRef,
    widgetId,
    widgetInstanceRef,
  });
  const deliveryRef = binding.deliveryRef;

  function isCurrent(source: object = deliveryRef): boolean {
    const current = currentBinding();
    return (
      current?.visible === true &&
      source === deliveryRef &&
      current.deliveryRef === deliveryRef &&
      sameScope(current.scope, scope)
    );
  }

  // The pinned WG01 demand handle uses this closed, unitless shift range.
  function candidate(value: unknown): WidgetCandidate | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < -3 || value > 3) {
      return null;
    }
    const scalar = value === 0 ? 0 : value;
    return {
      snapshot: Object.freeze({ scope, value: scalar }),
      response: String(scalar),
    };
  }

  function draftForSameAttempt(snapshot: unknown): WidgetCandidate | null {
    const current = currentBinding();
    if (
      !current ||
      !sameScope(current.scope, scope) ||
      !isRecord(snapshot) ||
      !sameScope(snapshot.scope, scope)
    ) {
      return null;
    }
    return candidate(snapshot.value);
  }

  return {
    isConnected: isCurrent,
    draftForSameAttempt,
    /** Call with a parsed message from the host's verified frame. */
    fromWidget(message: WhiteboardRuntimeMessage, source: object): WidgetCandidate | null {
      if (
        !isCurrent(source) ||
        message.kind !== 'widget-event' ||
        message.episodeId !== episodeId
      ) {
        return null;
      }
      const { event } = message;
      if (
        event.widgetId !== widgetId ||
        event.kind !== 'supply-demand' ||
        event.event !== 'drag' ||
        event.param !== 'demandShift'
      ) {
        return null;
      }
      return candidate(event.to);
    },
    /** The accessible numeric control supplies its numeric value through the same bound path. */
    fromNumeric(value: number, source: object): WidgetCandidate | null {
      return isCurrent(source) ? candidate(value) : null;
    },
    /** Rebuild a draft candidate for the exact same attempt and authored widget instance. */
    restore(snapshot: unknown): WidgetCandidate | null {
      return isCurrent() ? draftForSameAttempt(snapshot) : null;
    },
  };
}
