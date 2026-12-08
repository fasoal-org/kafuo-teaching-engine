import type { Action } from '@/lib/types/action';

export interface ActionNavigationTarget {
  actionIndex: number;
  actionId: string;
  actionType: Action['type'];
  lineNumber: number;
  canJump: boolean;
}

export interface ActionLineProgress {
  currentLine: number;
  totalLines: number;
}

const UNSAFE_ACTION_TYPES = new Set<Action['type']>([
  'play_video',
  'discussion',
  'widget_highlight',
  'widget_setState',
  'widget_annotation',
  'widget_reveal',
]);

const WHITEBOARD_ACTION_TYPES = new Set<Action['type']>([
  'wb_open',
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_chart',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_draw_code',
  'wb_edit_code',
  'wb_clear',
  'wb_delete',
  'wb_close',
  // GTP DG4-L6 T3 (G-7): a board operation, never a slide cue; a seek replays it silently.
  'wb_transform',
  // A reference is a board operation too: it never closes the board as a slide cue would.
  // It draws nothing, so a seek's silent replay of it changes no element.
  'wb_refer',
]);

export function isUnsafePlaybackNavigationAction(action: Action): boolean {
  return UNSAFE_ACTION_TYPES.has(action.type);
}

export function isWhiteboardPlaybackAction(action: Action): boolean {
  return WHITEBOARD_ACTION_TYPES.has(action.type);
}

export function canReconstructPrefixForAction(
  actions: readonly Action[],
  actionIndex: number,
): boolean {
  if (!Number.isInteger(actionIndex) || actionIndex < 0 || actionIndex >= actions.length) {
    return false;
  }
  if (actions[actionIndex]?.type !== 'speech') return false;

  for (let i = 0; i < actionIndex; i++) {
    if (isUnsafePlaybackNavigationAction(actions[i])) {
      return false;
    }
  }
  return true;
}

export function canJumpWithinReconstructablePrefix(
  actions: readonly Action[],
  currentActionIndex: number | null | undefined,
  targetActionIndex: number,
): boolean {
  if (!canReconstructPrefixForAction(actions, targetActionIndex)) return false;
  const currentLimit = Math.min(actions.length, Math.max(0, currentActionIndex ?? 0));
  for (let i = 0; i < currentLimit; i++) {
    if (isUnsafePlaybackNavigationAction(actions[i])) {
      return false;
    }
  }
  return true;
}

export function buildActionNavigationTargets(actions: readonly Action[]): ActionNavigationTarget[] {
  let lineNumber = 0;
  return actions.flatMap((action, actionIndex) => {
    if (action.type !== 'speech') return [];
    lineNumber += 1;
    return [
      {
        actionIndex,
        actionId: action.id,
        actionType: action.type,
        lineNumber,
        canJump: canReconstructPrefixForAction(actions, actionIndex),
      },
    ];
  });
}

export function getActionLineProgress(
  actions: readonly Action[],
  currentActionIndex: number | null | undefined,
): ActionLineProgress {
  const targets = buildActionNavigationTargets(actions);
  if (targets.length === 0) {
    return { currentLine: 0, totalLines: 0 };
  }

  const cursor = Math.max(0, currentActionIndex ?? 0);
  const exactOrPrevious = [...targets].reverse().find((target) => target.actionIndex <= cursor);
  const currentLine = exactOrPrevious?.lineNumber ?? targets[0].lineNumber;
  return { currentLine, totalLines: targets.length };
}

export function getPreviousSafeSpeechActionIndex(
  actions: readonly Action[],
  currentActionIndex: number | null | undefined,
): number | null {
  const cursor = Math.max(0, currentActionIndex ?? 0);
  const target = [...buildActionNavigationTargets(actions)]
    .reverse()
    .find((candidate) => candidate.canJump && candidate.actionIndex < cursor);
  return target?.actionIndex ?? null;
}

/**
 * A slide cue (spotlight, laser, video, discussion, widget) that ends a lecture board
 * phase: the board closes so the slide it points at shows (whiteboard plan §5.4 step 4,
 * R3-08). Generated lists close the phase before any cue; edited or legacy lists may not.
 */
export function isLectureBoardCue(action: Action): boolean {
  return action.type !== 'speech' && !isWhiteboardPlaybackAction(action);
}

/**
 * Whether the lecture board holds drawings just before `actionIndex` (drawn since the
 * last `wb_clear`), open or closed by a `wb_close` or a slide cue: a resume there must
 * rebuild them, since a later drawing reopens the board with them on it.
 */
export function hasLectureBoardDrawingsBefore(
  actions: readonly Action[],
  actionIndex: number,
): boolean {
  let drawn = false;
  for (let i = 0; i < Math.min(actionIndex, actions.length); i++) {
    const type = actions[i].type;
    if (type === 'wb_clear') drawn = false;
    else if (type.startsWith('wb_draw_')) drawn = true;
  }
  return drawn;
}

/**
 * The jumpable speech at or before `actionIndex` (§5.10, R3-09): a question asked inside
 * a phase resumes there, so its prefix rebuilds the board as it was.
 */
export function getSafeSpeechAtOrBeforeActionIndex(
  actions: readonly Action[],
  actionIndex: number,
): number | null {
  const target = [...buildActionNavigationTargets(actions)]
    .reverse()
    .find((candidate) => candidate.canJump && candidate.actionIndex <= actionIndex);
  return target?.actionIndex ?? null;
}

export function getNextSafeSpeechActionIndex(
  actions: readonly Action[],
  currentActionIndex: number | null | undefined,
): number | null {
  const cursor = Math.max(0, currentActionIndex ?? 0);
  const target = buildActionNavigationTargets(actions).find(
    (candidate) => candidate.canJump && candidate.actionIndex > cursor,
  );
  return target?.actionIndex ?? null;
}
