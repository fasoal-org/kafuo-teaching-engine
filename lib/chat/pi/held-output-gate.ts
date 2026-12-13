/**
 * GTP remediation GT-01: the held-answer guard of a Pi request over every content-bearing
 * output, not only the reply text. Built only when `resolvePiReplyGuard` returned a guard (a
 * verified learner grant on a held scene, or the fail-closed guard of fix 5); every other
 * request has no gate and every tool behaves exactly as before.
 *
 * - Harmless runtime-control actions (spotlight, laser, play_video, wb_open, wb_close,
 *   wb_clear, wb_delete, wb_read, a shape with no text) are never checked.
 * - Every other action (board text, LaTeX, table cells, chart labels and values, code,
 *   connector labels, `wb_transform` results, `annotate` labels) has its written text checked
 *   with the SAME check as the reply, BEFORE it is sent, recorded in the ledger or persisted
 *   (native whiteboard). A refused action is dropped whole: nothing of it is emitted or
 *   stored, and its agent turn's reply becomes the fixed "try first" reply
 *   (`held-answer-buffer.ts`).
 * - Under the fail-closed guard (`() => true`) every content-bearing action with text drops;
 *   harmless actions still pass.
 *
 * Never relies on a prompt instruction. Never logs a payload or an answer.
 */
import { annotationLabels, lectureBoardLines } from '@/lib/whiteboard/lecture-board-text';

export interface HeldOutputGate {
  /**
   * `true` when the action may be dispatched or persisted. `false`: drop it whole; the turn
   * `messageId` is then marked withheld.
   */
  admits(messageId: string, actionName: string, params: unknown): boolean;
  /** The turn had content withheld: its reply is replaced with the fixed reply. */
  withheld(messageId: string | undefined): boolean;
}

/** Runtime-control actions: they carry no learner-visible written content. */
const CONTROL_ACTIONS: ReadonlySet<string> = new Set([
  'spotlight',
  'laser',
  'play_video',
  'wb_open',
  'wb_close',
  'wb_clear',
  'wb_delete',
  'wb_read',
  'wb_draw_shape',
]);

/** Geometry and styling keys never carry an answer (only for an unknown action's fallback). */
const LAYOUT_KEYS: ReadonlySet<string> = new Set([
  'elementId',
  'lineId',
  'lineIds',
  'newLineIds',
  'expectedLastSeq',
  'x',
  'y',
  'width',
  'height',
  'startX',
  'startY',
  'endX',
  'endY',
  'fontSize',
  'color',
  'fillColor',
  'themeColors',
  'outline',
  'theme',
  'style',
  'points',
  'dimOpacity',
]);

export function isContentBearingAction(actionName: string): boolean {
  return !CONTROL_ACTIONS.has(actionName);
}

function leafTexts(value: unknown, key?: string): string[] {
  if (key !== undefined && LAYOUT_KEYS.has(key)) return [];
  if (typeof value === 'string') return [value];
  if (typeof value === 'number' && Number.isFinite(value)) return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => leafTexts(item));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([name, item]) => leafTexts(item, name));
  }
  return [];
}

/** The learner-visible written text of one action, in order (empty for control actions). */
export function contentTextsOfAction(actionName: string, params: unknown): string[] {
  if (!isContentBearingAction(actionName)) return [];
  const fields = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
  const action = { ...fields, type: actionName };
  // The lecture board's own reader (text, LaTeX, table rows, connector labels, transforms)
  // and the annotate labels, as the generation guard and the package reviewer read them.
  const texts = [
    ...lectureBoardLines([action]).map((line) => line.value),
    ...annotationLabels([action]),
  ];
  switch (actionName) {
    case 'wb_draw_text':
    case 'wb_draw_latex':
    case 'wb_draw_table':
    case 'wb_draw_line':
    case 'wb_transform':
    case 'annotate':
      return texts;
    case 'wb_draw_code':
      return [...texts, ...leafTexts(fields.code), ...leafTexts(fields.fileName)];
    case 'wb_edit_code':
      return [...texts, ...leafTexts(fields.content)];
    case 'wb_draw_chart': {
      const data = (fields.data ?? {}) as Record<string, unknown>;
      return [
        ...texts,
        ...leafTexts(data.labels),
        ...leafTexts(data.legends),
        ...leafTexts(data.series),
      ];
    }
    default:
      // An action this list does not know: every non-layout leaf counts (fail closed).
      return [...texts, ...leafTexts(fields)];
  }
}

/** A gate over `check` (the reply guard: `true` = states a held answer). */
export function createHeldOutputGate(check: (text: string) => boolean): HeldOutputGate {
  const withheld = new Set<string>();
  return {
    admits(messageId, actionName, params) {
      let texts: string[];
      try {
        texts = contentTextsOfAction(actionName, params).filter((text) => text.trim() !== '');
      } catch {
        texts = [String(actionName)];
      }
      if (texts.length === 0) return true;
      let violation: boolean;
      try {
        violation = check(texts.join('\n'));
      } catch {
        violation = true;
      }
      if (!violation) return true;
      withheld.add(messageId);
      return false;
    },
    withheld(messageId) {
      return messageId !== undefined && withheld.has(messageId);
    },
  };
}
