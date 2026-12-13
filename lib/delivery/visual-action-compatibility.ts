/**
 * GTP DG4 (WP3-T5, WP4, WP6): the delivery compatibility list (AD-6) for the visual
 * teaching additions of `@openmaic/dsl` 0.11.7.
 *
 * A client receives a new action type or field only when it declares the capability that
 * names it (`x-kafuo-client-capabilities`, comma separated). A declaration establishes
 * compatibility, never authorization: protected content stays behind the DG1-WP3 hold.
 * A client that declares nothing (every mobile build today) gets today's delivery: the new
 * actions removed, the new fields stripped. GTP fix-plan V1.1 F7-followup: the TE web
 * player declares `reveal_v1` and `annotate_v1`; on a learner read the persistence route
 * honours them only under a g5.v16 grant (`learnerDeliveryCapabilities`).
 *
 * | Addition | Where | Capability |
 * |---|---|---|
 * | `annotate` action | scene actions | `annotate_v1` |
 * | `reveal` action | scene actions | `reveal_v1` |
 * | `target` field | spotlight, laser | `action_target_v1` |
 * | `anchor` field | spotlight, laser, annotate, reveal | `speech_timing_v1` |
 * | `audioProvenance.measuredDurationMs` | speech | `speech_timing_v1` |
 * | `until` field (GTP V1.1 E1) | annotate, reveal | `mark_until_v1` |
 *
 * The projection is the identity (the SAME object) for a payload with none of them, so
 * every existing package is delivered byte for byte as before.
 *
 * Pure and dependency-free on purpose: the server persistence route and any browser
 * export can import it.
 *
 * GTP DG5: the projection also applies the interactive entries of
 * `./interactive-compatibility` (`pause` → `pause_v1`, `activity` → `activity_v1`, typed
 * quiz questions → `typed_answer_v1`). This list itself is unchanged; the DG5 entries are
 * read after it, so every function below (delivery, generation screen, held-scene
 * projection, condition 2) covers both.
 */
import {
  ACTIVITY_CONDITIONAL_CAPABILITY,
  INTERACTIVE_ACTION_COMPATIBILITY,
  isConditionalActivity,
  projectQuizContentFor,
} from './interactive-compatibility';

export const ANNOTATE_CAPABILITY = 'annotate_v1';
export const REVEAL_CAPABILITY = 'reveal_v1';
export const ACTION_TARGET_CAPABILITY = 'action_target_v1';
export const SPEECH_TIMING_CAPABILITY = 'speech_timing_v1';
export const MARK_UNTIL_CAPABILITY = 'mark_until_v1';

export type VisualDeliveryCapability =
  | typeof ANNOTATE_CAPABILITY
  | typeof REVEAL_CAPABILITY
  | typeof ACTION_TARGET_CAPABILITY
  | typeof SPEECH_TIMING_CAPABILITY
  | typeof MARK_UNTIL_CAPABILITY;

export type DeliveryCompatibilityEntry =
  | { kind: 'action'; actionType: string; capability: VisualDeliveryCapability }
  | {
      kind: 'field';
      actionTypes: readonly string[];
      field: string;
      capability: VisualDeliveryCapability;
    }
  | { kind: 'provenance'; field: string; capability: VisualDeliveryCapability };

/** The list itself. A new action or field joins it in the same change that adds it. */
export const VISUAL_DELIVERY_COMPATIBILITY: readonly DeliveryCompatibilityEntry[] = [
  { kind: 'action', actionType: 'annotate', capability: ANNOTATE_CAPABILITY },
  { kind: 'action', actionType: 'reveal', capability: REVEAL_CAPABILITY },
  {
    kind: 'field',
    actionTypes: ['spotlight', 'laser'],
    field: 'target',
    capability: ACTION_TARGET_CAPABILITY,
  },
  {
    kind: 'field',
    actionTypes: ['spotlight', 'laser', 'annotate', 'reveal'],
    field: 'anchor',
    capability: SPEECH_TIMING_CAPABILITY,
  },
  { kind: 'provenance', field: 'measuredDurationMs', capability: SPEECH_TIMING_CAPABILITY },
  // GTP fix-plan V1.1 E1 (DSL 0.11.9): a client without it keeps today's marks (to the
  // scene end, never re-hidden).
  {
    kind: 'field',
    actionTypes: ['annotate', 'reveal'],
    field: 'until',
    capability: MARK_UNTIL_CAPABILITY,
  },
];

/** The DG4 list followed by the DG5 action entries: what the projection applies. */
const DELIVERY_ENTRIES: readonly (
  | DeliveryCompatibilityEntry
  | (typeof INTERACTIVE_ACTION_COMPATIBILITY)[number]
)[] = [...VISUAL_DELIVERY_COMPATIBILITY, ...INTERACTIVE_ACTION_COMPATIBILITY];

const NEW_ACTION_TYPES = new Set(
  VISUAL_DELIVERY_COMPATIBILITY.flatMap((entry) =>
    entry.kind === 'action' ? [entry.actionType] : [],
  ),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The capabilities a header value declares (trimmed, lower case). Never throws. */
export function parseClientCapabilities(raw: string | null | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** One action as a client with `capabilities` may receive it; `null` = not delivered. */
function projectAction(action: unknown, capabilities: ReadonlySet<string>): unknown {
  if (!isRecord(action) || typeof action.type !== 'string') return action;
  // GTP fix-plan V1.1 D1-delivery: an authored recheck only for a client that skips it.
  if (!capabilities.has(ACTIVITY_CONDITIONAL_CAPABILITY) && isConditionalActivity(action)) {
    return null;
  }
  let next: Record<string, unknown> = action;
  for (const entry of DELIVERY_ENTRIES) {
    if (capabilities.has(entry.capability)) continue;
    if (entry.kind === 'action') {
      if (action.type === entry.actionType) return null;
    } else if (entry.kind === 'field') {
      if (entry.actionTypes.includes(action.type) && entry.field in next) {
        const { [entry.field]: _dropped, ...rest } = next;
        next = rest;
      }
    } else if (action.type === 'speech' && isRecord(next.audioProvenance)) {
      const provenance = next.audioProvenance;
      if (entry.field in provenance) {
        const { [entry.field]: _dropped, ...rest } = provenance;
        next = { ...next, audioProvenance: rest };
      }
    }
  }
  return next;
}

/** An action list for `capabilities`: the SAME array when nothing is removed or stripped. */
export function projectActionsFor<T>(
  actions: readonly T[],
  capabilities: ReadonlySet<string>,
): T[] {
  let changed = false;
  const out: T[] = [];
  for (const action of actions) {
    const projected = projectAction(action, capabilities);
    if (projected !== action) changed = true;
    if (projected !== null) out.push(projected as T);
  }
  return changed ? out : (actions as T[]);
}

/** A scene for `capabilities`: the SAME object when its actions are unchanged. */
export function projectSceneFor<T extends { actions?: unknown }>(
  scene: T,
  capabilities: ReadonlySet<string>,
): T {
  // GTP DG5-WP3: typed quiz questions are downgraded for a client without the capability.
  const content = (scene as { content?: unknown }).content;
  const projectedContent = projectQuizContentFor(content, capabilities);
  const withContent =
    projectedContent === content ? scene : ({ ...scene, content: projectedContent } as T);
  if (!Array.isArray(withContent.actions)) return withContent;
  const actions = projectActionsFor(withContent.actions as unknown[], capabilities);
  return actions === withContent.actions ? withContent : { ...withContent, actions };
}

/**
 * A documents GET body (a whole document with `scenes`, or one scene) for a client
 * declaring `capabilities`. The SAME object when nothing changes.
 */
export function projectDeliveryFor(payload: unknown, capabilities: ReadonlySet<string>): unknown {
  if (!isRecord(payload)) return payload;
  if (!Array.isArray(payload.scenes)) return projectSceneFor(payload, capabilities);
  const scenes = payload.scenes.map((scene) =>
    isRecord(scene) ? projectSceneFor(scene, capabilities) : scene,
  );
  return scenes.every((scene, index) => scene === (payload.scenes as unknown[])[index])
    ? payload
    : { ...payload, scenes };
}

/** True when an action carries any addition of the list (a new type or a new field). */
export function isDevelopmentVisualAction(action: unknown): boolean {
  return projectAction(action, new Set()) !== action;
}

/**
 * True when any scene carries an addition of the list. Only a development Teaching Model
 * version generates them, so such a Stage is new content (DG1-WP3 condition 2).
 */
export function carriesDevelopmentVisualActions(scenes: readonly unknown[]): boolean {
  return scenes.some(
    (scene) =>
      isRecord(scene) &&
      Array.isArray(scene.actions) &&
      scene.actions.some(isDevelopmentVisualAction),
  );
}

/** The action types the list introduces (for engines and validators that switch on type). */
export function isNewVisualActionType(type: unknown): boolean {
  return typeof type === 'string' && NEW_ACTION_TYPES.has(type);
}
