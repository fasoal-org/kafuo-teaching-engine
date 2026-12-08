/**
 * GTP DG4-L1 (owner d-14; lead R-310 Q1–Q3): the lecture board validation screen. It runs
 * in the three generation paths (full generation, regenerate, insert) AFTER the sacred
 * screen, over the guarded action list.
 *
 * - `enforce` (the checked board, `isBoardV16Model`). Owner, 8 Dec 2026 (responsibility
 *   separation, after math 214 scene 22: this screen wrote the question's line over a
 *   correct answer). The screen is the Whiteboard Checker only:
 *   1. It runs the rules of how a board is drawn, laid out and rendered and of the geometry
 *      of its graphs and comparisons (`boardCheckerOnly`). What the board TEACHES (a
 *      formula, a calculation, a derivation, a final answer, a unit, a reaction, its match
 *      with the book) is the Academic Checker's: the package review reads the stored board
 *      in its `LECTURE BOARD` section. Those rules do not run here.
 *   2. It removes and changes NOTHING on the board (owner's ruling, 8 Dec 2026): no formula,
 *      number or text is rewritten, no element, no transform and no board is removed, no
 *      `wb_*` Action is added. Every finding — layout, technical or graph geometry — keeps
 *      the board as the writer and the guard left it and flags it for review (`flagged`
 *      for a fault, `unverified` for what could not be checked), so the Academic Checker
 *      reads the whole board. A learner never receives a board (`wb_*` is dropped from
 *      learner reads and the export), so a flagged board is seen only by staff.
 *   3. The g5.v16 guard, before this screen, is what holds back what the player cannot
 *      draw; its corrections, drops and whole-board removals are recorded here with their
 *      evidence, a removed board with its removed Actions.
 *   Every flag is written on `scene.visualValidation.board` with its evidence
 *   (reviewer-facing; learner reads and the export drop it, d-12), every stored value
 *   JSON-safe. Slide LaTeX is flagged, never stripped (Q3). The validators run once and no
 *   model is called.
 * - `warn-only` (any other governed board scene): nothing changes; a would-fail verdict is
 *   logged as a code. It runs only when the scene holds a `wb_*` Action (Q2).
 *
 * Logs carry codes only, never board text (prep §5.11).
 */
import { lectureFormationOf, lectureStepBoardMs } from '@/lib/action/lecture-board-formation';
import { estimateSpeechDurationMs } from '@/lib/choreography/timing';
import { createLogger } from '@/lib/logger';
import { canvasLines } from '@/lib/server/teaching-package/guide-answer-guard';
import {
  jsonSafe,
  jsonSafeRecord,
} from '@/lib/server/teaching-package/visual-validation/json-safe';
import { validateSlideLatex } from '@/lib/server/teaching-package/visual-validation/tex-check';
import {
  validateBoardActions,
  type BoardValidation,
} from '@/lib/server/teaching-package/visual-validation/validate-board';
import {
  boardPhases,
  type BoardActionInput,
  type BoardFinding,
  type BoardItem,
} from '@/lib/server/teaching-package/visual-validation/types';
import type { SceneBoardEvidence, SceneVisualValidation } from '@/lib/types/stage';

const log = createLogger('LectureBoardValidationScreen');

/**
 * GTP Fix Plan V1.1 E5 (WB09): comparison findings the pure validators report as
 * unverifiable that count as a fault on the checked board (g5.v16, enforce only): a
 * comparison drawn on two different scales, or with one side missing. Since 8 Dec 2026
 * (owner: this screen removes nothing) the board is kept and `flagged`, where before it
 * was stripped. Warn-only (every pinned version) is unchanged.
 */
export const V16_BLOCKING_CODES: ReadonlySet<string> = new Set([
  'WB_COMPARE_SCALE_MISMATCH',
  'WB_COMPARE_UNPAIRED',
]);

/** A finding about a graph or a comparison as a whole (frame, scale, points, two sides). */
const isWholeBoardCode = (code: string): boolean =>
  code.startsWith('WB_GRAPH_') || code.startsWith('WB_COMPARE_') || code.startsWith('WB_DIAGRAM_');

/**
 * Guard corrections that are the layout engine and the playback timing doing their job
 * (a line moved to a free place, a formation dropped): kept as evidence wherever a record
 * exists and in the diagnostics store, but never the only reason a slide is flagged.
 */
const isRoutineGuardCode = (code: string): boolean =>
  code === 'WB_LAYOUT_REFLOW' || code.startsWith('WB_FORMATION_');

/** The validator identity recorded on a verdict. */
export const BOARD_VALIDATOR_ID = 'dg4-wp1@3';

/** One short English sentence per code: what was wrong. Never board text. */
const REASONS: Readonly<Record<string, string>> = {
  WB_TEX_INCOMPLETE: 'The formula is incomplete (an empty argument or a trailing operator).',
  WB_REF_UNKNOWN: 'The transform names a drawing that is not on the board.',
  WB_TRANSFORM_TARGET_KIND: 'This kind of transform cannot be applied to its target.',
  WB_TRANSFORM_GEOMETRY: 'The transform moves its target out of the board.',
  WB_LAYOUT_OVERLAP: 'Two content boxes visibly overlap.',
  WB_LAYOUT_TOO_SMALL: 'The drawing is too small to read.',
  WB_LAYOUT_CONTRAST: 'The colour does not contrast enough with the board.',
  WB_TEXT_MIXED_DIRECTION: 'A text line mixes Arabic words with a Latin equation.',
};
const reasonOf = (code: string): string =>
  REASONS[code] ??
  (isWholeBoardCode(code)
    ? 'The graph or comparison as a whole does not pass this rule.'
    : 'The board validators reported this code.');

/** The g5.v16 guard's findings as they reach the screen (structural; see `@openmaic/generation`). */
export interface BoardGuardDetailInput {
  code: string;
  rule: string;
  reason: string;
  actionIndex: number;
  actionType: string;
  elementId?: string;
  outcome: 'corrected' | 'dropped' | 'board-removed';
  original: Record<string, unknown>;
  corrected?: Record<string, unknown>;
}
export interface BoardGuardFindingsInput {
  /** What the guard REMOVED (one element or the whole board); `[]` when nothing. */
  codes: readonly string[];
  /** The evidence of every correction and removal. */
  details?: readonly BoardGuardDetailInput[];
  /** The `wb_*` Actions the guard removed when it removed the whole board. */
  removedBoard?: readonly Record<string, unknown>[];
}

/** What the screen decided for one scene, for the diagnostics store. */
export interface LectureBoardScreenReport {
  outcome: LectureBoardValidationOutcome;
  codes: string[];
  /** Every evidence entry, the routine guard corrections included. JSON-safe. */
  evidence: SceneBoardEvidence[];
}

export interface LectureBoardValidationContext {
  mode: 'enforce' | 'warn-only';
  /** The source unit texts the generation call saw (the whole lesson's). */
  sourceTexts: readonly string[];
  /**
   * The texts of the slide's OWN source units. No longer read (owner, 8 Dec 2026): it fed
   * the board-formula rule, which is the Academic Checker's now. Callers still pass it.
   */
  trustedSourceTexts?: readonly string[] | null;
  subjectCode?: string | null;
  /** The g5.v16 guard's findings for this scene. */
  guardFindings?: BoardGuardFindingsInput | null;
  /** Enforce only: called once when the screen has evidence (never throws into the screen). */
  onReport?: (report: LectureBoardScreenReport) => void;
}

/**
 * The texts of the source units ONE slide cites (`outline.sourceContentUnitIds`), the
 * trusted evidence of the formula rule. `null` when the slide names no unit or none of
 * its units is known: the caller then falls back to every unit of the lesson.
 */
export function ownSourceUnitTexts(
  unitIds: readonly unknown[] | null | undefined,
  units: readonly { id: unknown; text: string }[] | null | undefined,
): string[] | null {
  if (!unitIds?.length || !units?.length) return null;
  const wanted = new Set(unitIds.map(String));
  const texts = units.filter((unit) => wanted.has(String(unit.id))).map((unit) => unit.text);
  return texts.length > 0 ? texts : null;
}

export type LectureBoardValidationOutcome =
  | 'pass'
  | 'stripped'
  | 'partial'
  | 'corrected'
  | 'flagged'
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

/** A finding that is a fault (`flagged`), not only something that could not be checked. */
const isFault = (item: BoardFinding): boolean =>
  item.verdict === 'fail' || V16_BLOCKING_CODES.has(item.code);

/** Every board operation of the list by its finding id (`BoardItem.id`). */
function itemsById(actions: readonly BoardActionInput[]): Map<string, BoardItem> {
  const byId = new Map<string, BoardItem>();
  for (const phase of boardPhases(actions)) {
    for (const item of phase.items) if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return byId;
}

const evidenceOf = (entry: SceneBoardEvidence): SceneBoardEvidence =>
  jsonSafeRecord(entry) as unknown as SceneBoardEvidence;

/** At most this many evidence entries on one scene (a board holds 12 drawings). */
const MAX_EVIDENCE = 96;

/** Screens one scene in place; returns what it decided. */
export function screenLectureBoardValidation(
  scene: { actions?: unknown; content?: unknown; visualValidation?: SceneVisualValidation },
  ctx: LectureBoardValidationContext,
): LectureBoardValidationOutcome {
  if (ctx.mode !== 'enforce') return screenLectureBoard(scene, ctx);
  const before = scene.actions;
  try {
    return screenLectureBoard(scene, ctx);
  } catch {
    // An unexpected screen error never fails the lesson and never costs a board: the
    // screen removes nothing, so the board stays as the writer and the guard left it,
    // recorded as not checked.
    scene.actions = before;
    const hadBoard = Array.isArray(before) && before.some(isBoardAction);
    if (!hadBoard) return 'pass';
    scene.visualValidation = {
      board: {
        outcome: 'unverified',
        codes: ['WB_SCREEN_INTERNAL'],
        validator: BOARD_VALIDATOR_ID,
      },
    };
    log.warn('LECTURE_BOARD_UNVERIFIED codes=WB_SCREEN_INTERNAL');
    return 'unverified';
  }
}

function screenLectureBoard(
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

  const guardDetails = [...(ctx.guardFindings?.details ?? [])];
  const validatorEvidence: SceneBoardEvidence[] = [];
  const codes = new Set<string>();
  let outcome: LectureBoardValidationOutcome = 'pass';
  /** The validators' last word on the board that is left (`null`: they did not run). */
  let final: BoardValidation | null = null;

  if (hasBoard) {
    // The Whiteboard Checker's own rules. Nothing on the board is changed or removed here
    // (owner's ruling, 8 Dec 2026): a finding keeps the board as the writer and the guard
    // left it, and flags it for review.
    const result = validateBoardActions(actions, {
      sourceTexts: ctx.sourceTexts,
      canvasLines: canvasLines(scene.content),
      ...(ctx.subjectCode ? { subjectCode: ctx.subjectCode } : {}),
      // GTP V1.1 WB10: overlap on the board as it stands at each cursor (enforce only).
      cursorLayout: true,
      // GTP V1.1 E-review M2: a compare scale difference counts only on a confirmed basis.
      compareBasis: true,
      // Owner, 7 Dec 2026 (math 214): an overlap only when it is visible.
      materialOverlap: true,
      // Owner, 8 Dec 2026: what the board teaches is the Academic Checker's.
      boardCheckerOnly: true,
    });
    final = result;
    const byId = itemsById(actions);
    for (const item of result.findings) {
      codes.add(item.code);
      for (const id of item.drawingIds.length > 0 ? item.drawingIds : ['']) {
        const named = byId.get(id);
        validatorEvidence.push(
          evidenceOf({
            source: 'validator',
            code: item.code,
            ...(isWholeBoardCode(item.code) ? { rule: 'whole-board.graph' } : {}),
            reason: reasonOf(item.code),
            actionType: named?.action.type ?? 'wb_open',
            ...(id ? { elementId: id } : {}),
            original: jsonSafeRecord(named?.action ?? {}),
            outcome: 'kept-flagged',
            revalidation: isFault(item) ? 'fail' : 'unverifiable',
          }),
        );
      }
    }
    if (result.findings.some(isFault)) outcome = 'flagged';
    else if (result.findings.length > 0) outcome = 'unverified';
    if (outcome !== 'pass') {
      record.board = {
        outcome,
        codes: [...new Set([...guardCodes, ...codes])],
        validator: BOARD_VALIDATOR_ID,
      };
      log.warn(`LECTURE_BOARD_${outcome.toUpperCase()} codes=${[...codes].join(',')}`);
    }
  }
  if (hasBoard) {
    // GTP DG4-L5 (WP2 fit rule; g5.v16, enforce only): presentational, log only.
    const fitted = fitFormationToSpeech(scene.actions as BoardActionInput[]);
    if (fitted.dropped > 0) {
      scene.actions = fitted.actions;
      log.warn(`WB_FORMATION_TOO_LONG drops=${fitted.dropped}`);
    }
  }

  // The g5.v16 guard's own evidence (owner, 7 Dec 2026). Its codes no longer mean "the
  // whole board went": one element may have been dropped with the board still there.
  const guardEvidence: SceneBoardEvidence[] = guardDetails.slice(0, MAX_EVIDENCE).map((detail) => {
    const elementId = typeof detail.elementId === 'string' ? detail.elementId : undefined;
    const revalidation: SceneBoardEvidence['revalidation'] =
      final === null
        ? 'not-run'
        : detail.outcome === 'corrected' && elementId
          ? final.findings.some(
              (item) => item.drawingIds.includes(elementId) && item.verdict === 'fail',
            )
            ? 'fail'
            : final.findings.some((item) => item.drawingIds.includes(elementId))
              ? 'unverifiable'
              : 'pass'
          : final.verdict;
    return evidenceOf({
      source: 'guard',
      code: String(detail.code),
      rule: String(detail.rule),
      reason: String(detail.reason),
      actionType: String(detail.actionType),
      ...(elementId ? { elementId } : {}),
      original: jsonSafeRecord(detail.original),
      ...(detail.corrected ? { corrected: jsonSafeRecord(detail.corrected) } : {}),
      outcome: detail.outcome === 'dropped' ? 'removed' : detail.outcome,
      revalidation,
    });
  });
  const guardRemovedBoard =
    !hasBoard &&
    (guardCodes.length > 0 || guardDetails.some((detail) => detail.outcome === 'board-removed'));
  const guardFlags =
    guardCodes.length > 0 || guardDetails.some((detail) => !isRoutineGuardCode(detail.code));
  if (!record.board && guardRemovedBoard) {
    // The g5.v16 guard removed the whole board before this screen (Q1). The board it
    // removed is kept as evidence (owner, 8 Dec 2026: never silently).
    const removedBoard = ctx.guardFindings?.removedBoard;
    record.board = {
      outcome: 'stripped',
      codes: guardCodes,
      ...(removedBoard?.length ? { removed: jsonSafe(removedBoard) as unknown[] } : {}),
      validator: BOARD_VALIDATOR_ID,
    };
    log.warn(`LECTURE_BOARD_STRIPPED codes=${guardCodes.join(',')}`);
    outcome = 'guard-stripped';
  } else if (!record.board && hasBoard && guardFlags) {
    // The board is still there and the validators pass it, but the guard dropped or
    // corrected an element: recorded, so a person looks at it.
    const dropped =
      guardCodes.length > 0 || guardDetails.some((detail) => detail.outcome === 'dropped');
    outcome = dropped ? 'partial' : 'corrected';
    record.board = { outcome, codes: guardCodes, validator: BOARD_VALIDATOR_ID };
    log.warn(`LECTURE_BOARD_${outcome.toUpperCase()} codes=${guardCodes.join(',')} source=guard`);
  } else if (
    record.board &&
    hasBoard &&
    record.board.outcome !== 'partial' &&
    (guardCodes.length > 0 || guardDetails.some((detail) => detail.outcome === 'dropped'))
  ) {
    // The validators only flagged the board that is left, but the guard had already dropped
    // an element of it: something WAS removed, and the record says so (never the weaker
    // "unverified").
    outcome = 'partial';
    record.board.outcome = 'partial';
    log.warn(`LECTURE_BOARD_PARTIAL codes=${guardCodes.join(',')} source=guard`);
  }

  const evidence = [...guardEvidence, ...validatorEvidence].slice(0, MAX_EVIDENCE);
  if (record.board && evidence.length > 0) record.board.evidence = evidence;
  if (record.board || record.slideLatex) scene.visualValidation = record;
  if (ctx.onReport && (record.board || evidence.length > 0)) {
    try {
      ctx.onReport({
        outcome,
        codes: record.board?.codes ?? [...new Set([...guardCodes, ...codes])],
        evidence,
      });
    } catch {
      // A reporting failure never changes what the screen decided.
    }
  }
  return outcome;
}
