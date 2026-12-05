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
import { createLogger } from '@/lib/logger';
import { canvasLines } from '@/lib/server/teaching-package/guide-answer-guard';
import { validateSlideLatex } from '@/lib/server/teaching-package/visual-validation/tex-check';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';
import type { SceneVisualValidation } from '@/lib/types/stage';
import { withoutLectureBoard } from '@/lib/whiteboard/lecture-board-delivery';

const log = createLogger('LectureBoardValidationScreen');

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
    });
    const codes = result.findings.map((finding) => finding.code);
    if (result.verdict === 'fail') {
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
    } else if (result.verdict === 'unverifiable') {
      record.board = {
        outcome: 'unverified',
        codes: [...guardCodes, ...codes],
        validator: BOARD_VALIDATOR_ID,
      };
      log.warn(`LECTURE_BOARD_UNVERIFIED codes=${codes.join(',')}`);
      outcome = 'unverified';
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
