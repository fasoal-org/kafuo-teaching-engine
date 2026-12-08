/**
 * GTP Fix Plan V1.1 E2 (FR-DG1-03, WB01/WB03/WB04): the media time an action holds the
 * playback cursor, for the rules that need it without playing (a seek restoring a capped
 * effect, a formed board step fitted to its clip).
 *
 * - A speech holds its clip: the measured clip duration it carries
 *   (`audioProvenance.measuredDurationMs`, GT-10 / E4 writers) where present, else the
 *   deterministic text estimate at 1× (`estimateSpeechDurationMs`), exactly what the
 *   reading timer dwells.
 * - An automatic authored pause holds its interval, which is wall clock (DG5-WP1); at
 *   playback speed `s` that wall interval spans `interval · s` of media time.
 * - GTP V1.1 E-review M1: the lecture board's blocking waits between clips. A lecture
 *   `wb_open` waits {@link LECTURE_WB_OPEN_MS} of media time; a delete, a close, a widget
 *   step, a chart or code drawing, a code edit, a clear (its cascade, by the drawings on the board — counted from the prefix when
 *   `context` is given) and a drawing that lands with no speech after it wait wall time,
 *   so `wall · s` of media time. A drawing or transform landing while its speech plays
 *   holds nothing.
 * - Everything else is treated as instant here (effects, marks). The unbounded waits (a
 *   discussion, a video, an activity, a learner pause) are the caller's rule
 *   (`effectsAliveAt`).
 *
 * Pure (imports only `@openmaic/dsl` types and sibling modules).
 */
import type { Action, PauseAction, SpeechAction } from '@openmaic/dsl';
import {
  estimateSpeechDurationMs,
  LECTURE_WB_OPEN_MS,
  WB_CLOSE_MS,
  WB_DELETE_MS,
  WB_DRAW_MS,
  WB_EDIT_MS,
  WIDGET_MS,
  wbClearMs,
  wbDrawCodeMs,
} from './timing';
import { authoredPauseMs } from './pause';

/** The media ms of one speech's clip: measured where known, else the text estimate. */
export function speechClipMediaMs(speech: Pick<SpeechAction, 'text' | 'audioProvenance'>): number {
  const measured = speech.audioProvenance?.measuredDurationMs;
  if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) return measured;
  return estimateSpeechDurationMs(speech.text ?? '');
}

/** The lecture operations that land with the speech after them (the playback engine's set). */
const LANDING = new Set([
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_transform',
]);

/**
 * Whether the run of landing operations at `index` lands while a speech plays.
 *
 * `references`: the run passes over a `wb_refer`. That is the step of the expandable
 * runtime, where a reference is an entry of its step. On the legacy runtime a reference
 * ends the run, so a drawing that stands before one is awaited.
 */
function landsWithSpeech(actions: readonly Action[], index: number, references: boolean): boolean {
  let end = index;
  while (
    end < actions.length &&
    (LANDING.has(actions[end]!.type) || (references && actions[end]!.type === 'wb_refer'))
  ) {
    end++;
  }
  return actions[end]?.type === 'speech';
}

/** The drawings on the lecture board just before `index` (since the last clear). */
function boardCountBefore(actions: readonly Action[], index: number): number {
  let count = 0;
  for (let i = 0; i < index && i < actions.length; i++) {
    const action = actions[i]!;
    if (action.type === 'wb_clear') count = 0;
    else if (action.type === 'wb_delete') count = Math.max(0, count - 1);
    else if (action.type.startsWith('wb_draw_')) {
      count += 1;
      // A connector's label is its own element.
      const line = action as { from?: unknown; label?: unknown };
      if (action.type === 'wb_draw_line' && line.from !== undefined && line.label) count += 1;
    }
  }
  return count;
}

/**
 * The media ms `action` holds the cursor (see the module comment).
 *
 * `context.references` is true only for a list the expandable lecture board runtime plays:
 * its step holds references, so a drawing that stands before one still lands while the
 * step's speech plays. Absent, a reference ends the run, as on the legacy runtime.
 */
export function actionMediaMs(
  action: Action,
  speed = 1,
  context?: { actions: readonly Action[]; index: number; references?: boolean },
): number {
  const s = speed > 0 && Number.isFinite(speed) ? speed : 1;
  switch (action.type) {
    case 'speech':
      return speechClipMediaMs(action as SpeechAction);
    case 'pause':
      return authoredPauseMs(action as PauseAction) * s;
    case 'wb_open':
      return LECTURE_WB_OPEN_MS;
    case 'wb_delete':
      return WB_DELETE_MS * s;
    case 'wb_close':
      return WB_CLOSE_MS * s;
    case 'wb_clear': {
      if (!context) return 0;
      const count = boardCountBefore(context.actions, context.index);
      return count > 0 ? wbClearMs(count) * s : 0;
    }
    case 'wb_draw_chart':
      return WB_DRAW_MS * s;
    case 'wb_draw_code': {
      const code = (action as { code?: unknown }).code;
      return wbDrawCodeMs(typeof code === 'string' ? code.split('\n').length : 0) * s;
    }
    case 'wb_edit_code':
      return WB_EDIT_MS * s;
    // A reference draws nothing: on both runtimes, in a step or outside one, the cursor
    // passes it at once.
    case 'wb_refer':
      return 0;
    case 'widget_highlight':
    case 'widget_setState':
    case 'widget_annotation':
    case 'widget_reveal':
      return WIDGET_MS * s;
    default:
      if (
        LANDING.has(action.type) &&
        context &&
        !landsWithSpeech(context.actions, context.index, context.references === true)
      )
        return WB_DRAW_MS * s;
      return 0;
  }
}
