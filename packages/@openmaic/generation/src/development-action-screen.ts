/**
 * GTP final review fix 3: the development-visual screen at the parse, for every Teaching
 * Model version that is NOT a development version (g5.v1–g5.v15 and every ungoverned call).
 *
 * `@openmaic/dsl` 0.11.7 made the action parser accept `annotate`, `reveal`, `pause`,
 * `activity` and `wb_transform` for every version. On 0.11.6 they were unknown and dropped
 * at the parse, so a reply made only of them fell back to the default actions, and no reader
 * before the Teaching Engine's G-9 screen (`screenDevelopmentVisualActions`) ever saw their
 * content. Screening right after the parse restores that for pinned versions; a development
 * version (g5.v16) is never screened here.
 *
 * It drops exactly what G-9 drops. The lists mirror the Teaching Engine's
 * `VISUAL_DELIVERY_COMPATIBILITY` + `INTERACTIVE_ACTION_COMPATIBILITY`
 * (`lib/delivery/*-compatibility.ts`) and `BOARD_ADDITION_ACTIONS` / `BOARD_ADDITION_FIELDS`
 * (`lib/server/teaching-package/development-visual-actions.ts`); the package cannot import
 * them, so `tests/teaching-package/development-action-screen-parity.test.ts` keeps them equal.
 *
 * Pure. The SAME array (and the same action objects) when nothing is screened, so every
 * reply without them is unchanged.
 */

/** The action types only a development version generates (dropped elsewhere). */
export const NON_DEVELOPMENT_DROPPED_ACTIONS: readonly string[] = [
  'annotate',
  'reveal',
  'pause',
  'activity',
  'wb_transform',
  // The expandable board: a teaching-target reference.
  'wb_refer',
];

/** The fields only a development version generates, per action type (stripped elsewhere). */
export const NON_DEVELOPMENT_STRIPPED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  spotlight: ['target', 'anchor'],
  laser: ['target', 'anchor'],
  // The expandable board: `groupId` on the five drawing types that may carry it.
  wb_draw_text: ['formation', 'region', 'anchor', 'groupId'],
  wb_draw_latex: ['formation', 'region', 'anchor', 'groupId'],
  wb_draw_line: ['from', 'to', 'relation', 'label', 'region', 'anchor', 'groupId'],
  wb_draw_shape: ['region', 'anchor', 'groupId'],
  wb_draw_table: ['region', 'anchor', 'groupId'],
  wb_delete: ['anchor'],
};

/** The speech provenance field only a development version records (stripped elsewhere). */
export const NON_DEVELOPMENT_STRIPPED_PROVENANCE_FIELDS: readonly string[] = ['measuredDurationMs'];

const DROPPED = new Set(NON_DEVELOPMENT_DROPPED_ACTIONS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One action as a non-development version keeps it (`null`: dropped). */
function screenAction(action: unknown): unknown {
  if (!isRecord(action) || typeof action.type !== 'string') return action;
  if (DROPPED.has(action.type)) return null;
  let next: Record<string, unknown> = action;
  const fields = NON_DEVELOPMENT_STRIPPED_FIELDS[action.type];
  if (fields && fields.some((field) => field in next)) {
    next = { ...next };
    for (const field of fields) delete next[field];
  }
  // G-9's last step removes a `groupId` the document write boundary refuses. The five
  // drawing types lose the field above, so that is any `groupId` still on an action.
  if (next.groupId !== undefined) {
    next = { ...next };
    delete next.groupId;
  }
  if (action.type === 'speech' && isRecord(next.audioProvenance)) {
    const provenance = next.audioProvenance;
    if (NON_DEVELOPMENT_STRIPPED_PROVENANCE_FIELDS.some((field) => field in provenance)) {
      const kept = { ...provenance };
      for (const field of NON_DEVELOPMENT_STRIPPED_PROVENANCE_FIELDS) delete kept[field];
      next = { ...next, audioProvenance: kept };
    }
  }
  return next;
}

/**
 * A parsed action list as a non-development version keeps it: the development verbs
 * dropped and the development fields stripped. The SAME array when nothing changes.
 */
export function screenNonDevelopmentActions<T>(actions: readonly T[]): T[] {
  let changed = false;
  const out: T[] = [];
  for (const action of actions) {
    const screened = screenAction(action);
    if (screened !== action) changed = true;
    if (screened !== null) out.push(screened as T);
  }
  return changed ? out : (actions as T[]);
}
