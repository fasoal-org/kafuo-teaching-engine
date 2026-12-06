/**
 * GTP DG4-L1 (owner d-14; lead R-310 Q1–Q3): the lecture board validation screen. It runs
 * in the three generation paths (full generation, regenerate, insert) AFTER the sacred
 * screen, over the guarded action list.
 *
 * - `enforce` (the checked board, `isBoardV16Model`): a board the validators fail is
 *   stripped (every `wb_*` Action, speech kept: D-5 standalone narration); an
 *   unverifiable board is kept and flagged; a board the g5.v16 guard already stripped is
 *   recorded with its guard codes only (Q1). Slide LaTeX is flagged, never stripped (Q3).
 *   The verdict is written on `scene.visualValidation` (reviewer-facing; learner reads and
 *   the export drop it, d-12).
 * - `warn-only` (any other governed board scene): nothing changes; a would-fail verdict is
 *   logged as a code. It runs only when the scene holds a `wb_*` Action (Q2).
 *
 * Logs carry codes only, never board text (prep §5.11).
 */
import { lectureFormationOf, lectureStepBoardMs } from '@/lib/action/lecture-board-formation';
import { estimateSpeechDurationMs } from '@/lib/choreography/timing';
import { createLogger } from '@/lib/logger';
import { canvasLines } from '@/lib/server/teaching-package/guide-answer-guard';
import { validateSlideLatex } from '@/lib/server/teaching-package/visual-validation/tex-check';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';
import type { SceneVisualValidation } from '@/lib/types/stage';
import { withoutLectureBoard } from '@/lib/whiteboard/lecture-board-delivery';

const log = createLogger('LectureBoardValidationScreen');

/**
 * GTP Fix Plan V1.1 E5 (WB09): comparison findings the pure validators report as
 * unverifiable that block on the checked board (g5.v16, enforce only). A comparison drawn
 * on two different scales, or with one side missing, is a known-incorrect visual there:
 * the board is stripped and the speech kept. Warn-only (every pinned version) is unchanged.
 */
export const V16_BLOCKING_CODES: ReadonlySet<string> = new Set([
  'WB_COMPARE_SCALE_MISMATCH',
  'WB_COMPARE_UNPAIRED',
]);

/** The validator identity recorded on a verdict. */
export const BOARD_VALIDATOR_ID = 'dg4-wp1@1';

export interface LectureBoardValidationContext {
  mode: 'enforce' | 'warn-only';
  /** The source unit texts the generation call saw. */
  sourceTexts: readonly string[];
  subjectCode?: string | null;
  /** The g5.v16 guard's own strip codes for this scene (codes only). */
  guardFindings?: { codes: readonly string[] } | null;
}

export type LectureBoardValidationOutcome =
  | 'pass'
  | 'stripped'
  | 'unverified'
  | 'guard-stripped'
  | 'warned'
  | 'skipped';

const isBoardAction = (action: unknown): boolean =>
  typeof action === 'object' &&
  action !== null &&
  typeof (action as { type?: unknown }).type === 'string' &&
  (action as { type: string }).type.startsWith('wb_');

function elementsOf(content: unknown): { id?: unknown; type?: unknown; latex?: unknown }[] {
  const elements = (content as { elements?: unknown } | null | undefined)?.elements;
  return Array.isArray(elements) ? (elements as { id?: unknown; type?: unknown }[]) : [];
}

/** A step's landing operations, as playback staggers them (`LECTURE_DRAWINGS`). */
const isDrawing = (action: BoardActionInput): boolean =>
  action.type.startsWith('wb_draw_') || action.type === 'wb_transform';

/**
 * GTP DG4-L5 (WP2 §2.2 fit rule): a step's board time `Σ(stagger + formation)` must fit
 * the estimate of the speech its drawings land in (the first speech after the run, which
 * is when playback draws the rest at once). Over it, formation is dropped from the LAST
 * formed drawing first until the step fits or nothing is formed. Formation only: the
 * drawings themselves stay. Returns a new list when anything changed.
 */
export function fitFormationToSpeech(actions: readonly BoardActionInput[]): {
  actions: BoardActionInput[];
  dropped: number;
} {
  const out = [...actions];
  let dropped = 0;
  for (let start = 0; start < out.length; start++) {
    if (!isDrawing(out[start]!)) continue;
    let end = start;
    while (end < out.length && isDrawing(out[end]!)) end++;
    const speech = out[end];
    if (speech?.type === 'speech') {
      const budget = estimateSpeechDurationMs(speech.text ?? '');
      for (let last = end - 1; last >= start; last--) {
        if (lectureStepBoardMs(out.slice(start, end)) <= budget) break;
        if (lectureFormationOf(out[last]) === null) continue;
        const { formation: _formation, ...rest } = out[last] as BoardActionInput & {
          formation?: unknown;
        };
        out[last] = rest as BoardActionInput;
        dropped += 1;
      }
    }
    start = end - 1;
  }
  return { actions: dropped > 0 ? out : [...actions], dropped };
}

/** Screens one scene in place; returns what it decided. */
export function screenLectureBoardValidation(
  scene: { actions?: unknown; content?: unknown; visualValidation?: SceneVisualValidation },
  ctx: LectureBoardValidationContext,
): LectureBoardValidationOutcome {
  const actions = Array.isArray(scene.actions) ? (scene.actions as BoardActionInput[]) : [];
  const hasBoard = actions.some(isBoardAction);
  const guardCodes = [...(ctx.guardFindings?.codes ?? [])];

  if (ctx.mode === 'warn-only') {
    if (!hasBoard) return 'skipped';
    const result = validateBoardActions(actions, {
      sourceTexts: ctx.sourceTexts,
      canvasLines: canvasLines(scene.content),
      ...(ctx.subjectCode ? { subjectCode: ctx.subjectCode } : {}),
    });
    if (result.verdict === 'pass') return 'pass';
    log.warn(
      `WB_VALIDATION_WOULD_FAIL codes=${result.findings.map((finding) => finding.code).join(',')}`,
    );
    return 'warned';
  }

  const record: SceneVisualValidation = {};
  const slideLatex = validateSlideLatex(elementsOf(scene.content));
  if (slideLatex.findings.length > 0) {
    record.slideLatex = {
      codes: slideLatex.findings.map((finding) => finding.code),
      elementIds: [...new Set(slideLatex.findings.flatMap((finding) => finding.elementIds))],
    };
    log.warn(`SLIDE_LATEX_INVALID codes=${record.slideLatex.codes.join(',')}`);
  }

  let outcome: LectureBoardValidationOutcome = 'pass';
  if (hasBoard) {
    const result = validateBoardActions(actions, {
      sourceTexts: ctx.sourceTexts,
      canvasLines: canvasLines(scene.content),
      ...(ctx.subjectCode ? { subjectCode: ctx.subjectCode } : {}),
      // GTP V1.1 WB10: overlap on the board as it stands at each cursor (enforce only).
      cursorLayout: true,
      // GTP V1.1 E-review M2: a compare scale difference blocks only on a confirmed basis.
      compareBasis: true,
    });
    const codes = result.findings.map((finding) => finding.code);
    const verdict = codes.some((code) => V16_BLOCKING_CODES.has(code)) ? 'fail' : result.verdict;
    if (verdict === 'fail') {
      const removed = actions.filter(isBoardAction);
      scene.actions = withoutLectureBoard(scene as { actions?: unknown }).actions;
      record.board = {
        outcome: 'stripped',
        codes: [...guardCodes, ...codes],
        removed,
        validator: BOARD_VALIDATOR_ID,
      };
      log.warn(`LECTURE_BOARD_STRIPPED codes=${codes.join(',')}`);
      outcome = 'stripped';
    } else if (verdict === 'unverifiable') {
      record.board = {
        outcome: 'unverified',
        codes: [...guardCodes, ...codes],
        validator: BOARD_VALIDATOR_ID,
      };
      log.warn(`LECTURE_BOARD_UNVERIFIED codes=${codes.join(',')}`);
      outcome = 'unverified';
    }
  }
  if (outcome !== 'stripped' && hasBoard) {
    // GTP DG4-L5 (WP2 fit rule; g5.v16, enforce only): presentational, log only.
    const fitted = fitFormationToSpeech(scene.actions as BoardActionInput[]);
    if (fitted.dropped > 0) {
      scene.actions = fitted.actions;
      log.warn(`WB_FORMATION_TOO_LONG drops=${fitted.dropped}`);
    }
  }
  if (!record.board && guardCodes.length > 0) {
    // The g5.v16 guard removed board drawings before this screen: codes only (Q1).
    record.board = { outcome: 'stripped', codes: guardCodes, validator: BOARD_VALIDATOR_ID };
    log.warn(`LECTURE_BOARD_STRIPPED codes=${guardCodes.join(',')}`);
    outcome = 'guard-stripped';
  }
  if (record.board || record.slideLatex) scene.visualValidation = record;
  return outcome;
}
