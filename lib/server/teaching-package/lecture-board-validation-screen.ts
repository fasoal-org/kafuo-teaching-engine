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
 * The format of a board decides which rules it gets. A board with no `groupId` and no
 * `wb_refer` is in the legacy format: it gets the rules, the results and the records above,
 * unchanged. A board in the expandable format also gets the checker's occlusion, reference
 * and group rules (`visual-validation`), and on the checked board two more records: its
 * standalone state (`lecture-board-standalone.ts`) and its render pre-flight
 * (`lecture-board-preflight.ts`), both bound to the digest of the checked input
 * ({@link boardValidationInputDigest}).
 *
 * The same validation serves three callers. Generation, regeneration and insertion screen
 * a scene in place ({@link screenLectureBoardValidation}). An authorized edit and the Submit
 * and Approve gate use it without changing anything ({@link boardDerivedValidation}): no
 * action is rewritten, nothing is logged, and the board guard, the Writer and the Academic
 * Checker are not run again.
 *
 * Logs carry codes only, never board text (prep §5.11).
 */
import { createHash } from 'node:crypto';

import { lectureFormationOf, lectureStepBoardMs } from '@/lib/action/lecture-board-formation';
import { estimateSpeechDurationMs } from '@/lib/choreography/timing';
import { createLogger } from '@/lib/logger';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { canvasLines } from '@/lib/server/teaching-package/guide-answer-guard';
import { boardPreflightOf } from '@/lib/server/teaching-package/lecture-board-preflight';
import {
  BOARD_STANDALONE_CODES,
  boardStandaloneOf,
} from '@/lib/server/teaching-package/lecture-board-standalone';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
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
  isExpandablePhase,
  type BoardActionInput,
  type BoardFinding,
  type BoardItem,
} from '@/lib/server/teaching-package/visual-validation/types';
import type {
  SceneBoardEvidence,
  SceneBoardGuardSummaryEntry,
  SceneVisualValidation,
} from '@/lib/types/stage';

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
 * The routine guard codes of the expandable format, by name: a whole group moved to a free
 * place or into the bounds, a drawing the Writer left without a group, an anchor removed
 * from a reference, and a drawing higher than the window. Every other code is not routine.
 */
const ROUTINE_GUARD_CODES: ReadonlySet<string> = new Set([
  'WB_LAYOUT_GROUP_MOVE',
  'WB_GROUP_FALLBACK',
  'WB_REFER_ANCHOR_DROPPED',
  'WB_CAMERA_TARGET_OVERSIZED',
]);

/**
 * Guard corrections that are the layout engine and the playback timing doing their job
 * (a line moved to a free place, a formation dropped): kept as evidence wherever a record
 * exists and in the diagnostics store, but never the only reason a slide is flagged.
 *
 * This is the list that decides the status. A code that is not on it gives an outcome of
 * at least `corrected`: `WB_LAYOUT_UNRESOLVED`, `WB_REGION_UNKNOWN`, every `WB_REF_*`,
 * `WB_GROUP_ID_INVALID`, `WB_GROUP_AMBIGUOUS` and the checker's own codes among them.
 */
export const isRoutineGuardCode = (code: string): boolean =>
  code === 'WB_LAYOUT_REFLOW' || code.startsWith('WB_FORMATION_') || ROUTINE_GUARD_CODES.has(code);

/** The validator identity recorded on a verdict. */
export const BOARD_VALIDATOR_ID = 'dg4-wp1@3';

/** The code of a board the screen could not check. */
const SCREEN_INTERNAL_CODE = 'WB_SCREEN_INTERNAL';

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
  WB_LAYOUT_OCCLUSION: 'A drawing visibly covers another drawing.',
  WB_REFER_TARGET_INVALID: 'The reference names a drawing that is not on the board.',
  WB_GROUP_INVALID: 'The group identifiers of the board are missing, misplaced or malformed.',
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
  /**
   * The minted id (`wb_N`) of the drawing, beside the authored name in `elementId`. With
   * it the detail joins the validators' findings, which name drawings by their minted ids.
   */
  mintedId?: string;
}
/** One code of the guard's evidence summary, counted before any cap. */
export interface BoardGuardSummaryEntryInput {
  code: string;
  /** How many findings of this code the guard recorded, listed as a detail or not. */
  count: number;
  /** The rules seen under this code. */
  rules?: readonly string[];
  /** The first minted ids concerned. */
  elementIds?: readonly string[];
  /** The strongest outcome among them. */
  outcome: 'corrected' | 'dropped' | 'board-removed';
}
export interface BoardGuardFindingsInput {
  /** What the guard REMOVED (one element or the whole board); `[]` when nothing. */
  codes: readonly string[];
  /** The evidence of every correction and removal. */
  details?: readonly BoardGuardDetailInput[];
  /** The `wb_*` Actions the guard removed when it removed the whole board. */
  removedBoard?: readonly Record<string, unknown>[];
  /**
   * The guard's evidence summary: one entry for each code, built before the detail list is
   * capped. When it is present the status is computed from it, so a finding the cap left
   * out of `details` still counts. Absent: the status is computed from `details`.
   */
  summary?: readonly BoardGuardSummaryEntryInput[];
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
  subjectCode?: string | null;
  /** The g5.v16 guard's findings for this scene. */
  guardFindings?: BoardGuardFindingsInput | null;
  /** Enforce only: called once when the screen has evidence (never throws into the screen). */
  onReport?: (report: LectureBoardScreenReport) => void;
  /**
   * The Teaching Model the input digest of an expandable-format board is scoped to. Absent:
   * the development model, the only one the checked board (`enforce`) exists on.
   */
  teachingModel?: { key?: string | null; version?: string | null } | null;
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
 * Whether a scene's board is in the expandable format: one of its board phases holds a
 * `groupId` or a `wb_refer` (a whole one or an invalid mix). `false` for a legacy-format
 * board and for a scene with no board, which keep today's rules and records.
 */
export function holdsExpandableBoard(actions: unknown): boolean {
  if (!Array.isArray(actions)) return false;
  return boardPhases(
    actions.filter(
      (action): action is BoardActionInput =>
        typeof action === 'object' &&
        action !== null &&
        typeof (action as { type?: unknown }).type === 'string',
    ),
  ).some(isExpandablePhase);
}

/**
 * A stored reference. A phase that holds one is never in the legacy format (the format
 * rule), so a legacy-format board has none and its steps are read exactly as before.
 */
const isReference = (action: BoardActionInput): boolean => (action.type as string) === 'wb_refer';

/**
 * The digest of what the board validation of one scene reads: the validation rule version,
 * the scene, its Teaching Model, and the stored actions in order. A board action counts
 * whole. A spoken line counts by its text (the narration the standalone state and the
 * formation fit read). Any other action counts by its type at its place (a teaching beat,
 * or a slide cue that closes the board). Narration audio, derived validation fields, media
 * and slide content are not read by the checked board's rules and are not part of it.
 *
 * The digest is exact: a board action is hashed as it is stored, every character of every
 * string and every entry of every list, never through the shortened copy that evidence
 * keeps (`jsonSafe`). Two boards that differ anywhere have different digests, so an edit
 * can never leave a record, a `complete` state or an accepted warning standing for a board
 * it was not made for. A number that is not finite is read as the stored scene reads it.
 *
 * A standalone state counts only for the input with this digest, and the pre-flight warning
 * is bound to it. The same form as every scope digest: SHA-256, base64url, 22 characters.
 */
export function boardValidationInputDigest(input: {
  sceneId: string;
  teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  actions: readonly unknown[];
}): string {
  const actions = input.actions.map((action) => {
    const record =
      typeof action === 'object' && action !== null ? (action as Record<string, unknown>) : {};
    const type = typeof record.type === 'string' ? record.type : '';
    if (type.startsWith('wb_')) return record;
    if (type === 'speech')
      return { type, text: typeof record.text === 'string' ? record.text : '' };
    return { type };
  });
  return createHash('sha256')
    .update(
      canonicalJson({
        rules: BOARD_VALIDATOR_ID,
        scene: input.sceneId,
        model: [input.teachingModel?.key ?? null, input.teachingModel?.version ?? null],
        actions,
      }),
    )
    .digest('base64url')
    .slice(0, 22);
}

/**
 * GTP DG4-L5 (WP2 §2.2 fit rule): a step's board time `Σ(stagger + formation)` must fit
 * the estimate of the speech its drawings land in (the first speech after the run, which
 * is when playback draws the rest at once). Over it, formation is dropped from the LAST
 * formed drawing first until the step fits or nothing is formed. Formation only: the
 * drawings themselves stay. Returns a new list when anything changed.
 *
 * On a board that is not in the legacy format a step's entries are read as its schedule
 * reads them: references and drawings in stored order, where a reference takes one slot
 * and has no formation. On a legacy-format board a step is its drawings, as before.
 */
export function fitFormationToSpeech(actions: readonly BoardActionInput[]): {
  actions: BoardActionInput[];
  dropped: number;
} {
  const out = [...actions];
  let dropped = 0;
  const isEntry = (at: number): boolean => isDrawing(out[at]!) || isReference(out[at]!);
  for (let start = 0; start < out.length; start++) {
    if (!isEntry(start)) continue;
    let end = start;
    while (end < out.length && isEntry(end)) end++;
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

/**
 * Every board operation of the list by its finding id (`BoardItem.id`). On a phase that is
 * not in the legacy format, a stored board action that is no drawing, transform or delete
 * (a reference) is listed too, under the id its findings name it by.
 */
function itemsById(actions: readonly BoardActionInput[]): Map<string, BoardItem> {
  const byId = new Map<string, BoardItem>();
  for (const phase of boardPhases(actions)) {
    for (const item of phase.items) if (!byId.has(item.id)) byId.set(item.id, item);
    if (!isExpandablePhase(phase)) continue;
    for (const { position, action } of phase.operations) {
      const id = typeof action.id === 'string' && action.id ? action.id : `#${position}`;
      if (!byId.has(id)) byId.set(id, { id, index: -1, position, action, region: null });
    }
  }
  return byId;
}

const evidenceOf = (entry: SceneBoardEvidence): SceneBoardEvidence =>
  jsonSafeRecord(entry) as unknown as SceneBoardEvidence;

/**
 * At most this many evidence entries on one scene. The limit applies to the listed entries
 * only: the guard's evidence summary counts every finding, listed or not.
 */
const MAX_EVIDENCE = 96;

type ScreenedScene = {
  actions?: unknown;
  content?: unknown;
  visualValidation?: SceneVisualValidation;
};

/**
 * How the screen runs. `inPlace`: generation, regeneration and insertion, which fit the
 * formation to the speech, log and report. Otherwise the same validation on a scene that is
 * already stored (an authorized edit, the Submit and Approve gate): no action is changed
 * and nothing is logged or reported.
 */
interface ScreenRun {
  inPlace: boolean;
}

const sceneIdOf = (scene: ScreenedScene): string => {
  const id = (scene as { id?: unknown }).id;
  return typeof id === 'string' ? id : '';
};

/** The record of a board the screen could not check: kept, and recorded as not checked. */
function uncheckedRecord(scene: ScreenedScene, ctx: LectureBoardValidationContext) {
  const record: SceneVisualValidation = {
    board: {
      outcome: 'unverified',
      codes: [SCREEN_INTERNAL_CODE],
      validator: BOARD_VALIDATOR_ID,
    },
  };
  try {
    // A board in the expandable format: a failed check supports no claim about it, and
    // the pre-flight, which does not depend on the checker, still says what it finds.
    if (holdsExpandableBoard(scene.actions)) {
      const actions = scene.actions as unknown[];
      record.boardStandalone = {
        state: 'unknown',
        codes: [BOARD_STANDALONE_CODES.unchecked],
        inputDigest: boardValidationInputDigest({
          sceneId: sceneIdOf(scene),
          teachingModel: ctx.teachingModel ?? LESSON_BUDGET_V16_TEACHING_MODEL,
          actions,
        }),
      };
      const findings = boardPreflightOf(actions);
      if (findings.length > 0) record.boardPreflight = { findings };
    }
  } catch {
    // No state at all is read as "not complete" wherever the state is used.
  }
  return record;
}

/** Screens one scene in place; returns what it decided. */
export function screenLectureBoardValidation(
  scene: ScreenedScene,
  ctx: LectureBoardValidationContext,
): LectureBoardValidationOutcome {
  if (ctx.mode !== 'enforce') return screenLectureBoard(scene, ctx, { inPlace: true });
  const before = scene.actions;
  try {
    return screenLectureBoard(scene, ctx, { inPlace: true });
  } catch {
    // An unexpected screen error never fails the lesson and never costs a board: the
    // screen removes nothing, so the board stays as the writer and the guard left it,
    // recorded as not checked.
    scene.actions = before;
    const hadBoard = Array.isArray(before) && before.some(isBoardAction);
    if (!hadBoard) return 'pass';
    scene.visualValidation = uncheckedRecord(scene, ctx);
    log.warn('LECTURE_BOARD_UNVERIFIED codes=WB_SCREEN_INTERNAL');
    return 'unverified';
  }
}

/**
 * The guard's part of a stored record, read back as guard findings, so that a board is
 * validated again without the guard: the guard's evidence entries, its summary, and the
 * codes of what it removed.
 *
 * A stored code is the guard's unless the validators alone explain it: it is one of the
 * validators' own codes and neither a guard entry nor a summary entry says the guard
 * removed something under it. The validators' codes are those the record lists as theirs
 * (`validatorCodes`, on a board in the expandable format) and those of its validator
 * entries. The stored list matters when the evidence limit left a code without any entry:
 * such a code is still the validators', so it is validated again with the board and goes
 * when its cause goes, and it is never read as something the guard removed. A code that
 * neither names is kept as the guard's, so a guard flag is never lost when a board is
 * validated again. The code of a board that could not be checked is the screen's own and
 * is never carried.
 */
export function boardGuardFindingsOfRecord(
  record: SceneVisualValidation | null | undefined,
): BoardGuardFindingsInput | null {
  const board = record?.board;
  if (!board) return null;
  const evidence = Array.isArray(board.evidence) ? board.evidence : [];
  const guard = evidence.filter((entry) => entry.source === 'guard');
  const summary = Array.isArray(board.guardSummary) ? board.guardSummary : [];
  const validatorCodes = new Set([
    ...(Array.isArray(board.validatorCodes) ? board.validatorCodes : []),
    ...evidence.filter((entry) => entry.source === 'validator').map((entry) => entry.code),
  ]);
  const removedByGuard = new Set([
    ...guard
      .filter((entry) => entry.outcome === 'removed' || entry.outcome === 'board-removed')
      .map((entry) => entry.code),
    ...summary.filter((entry) => entry.outcome !== 'corrected').map((entry) => entry.code),
  ]);
  const codes = (Array.isArray(board.codes) ? board.codes : []).filter(
    (code) =>
      code !== SCREEN_INTERNAL_CODE && (removedByGuard.has(code) || !validatorCodes.has(code)),
  );
  if (codes.length === 0 && guard.length === 0 && summary.length === 0) return null;
  return {
    codes,
    details: guard.map((entry) => ({
      code: entry.code,
      rule: entry.rule ?? '',
      reason: entry.reason,
      actionIndex: -1,
      actionType: entry.actionType,
      ...(entry.elementId ? { elementId: entry.elementId } : {}),
      ...(entry.mintedId ? { mintedId: entry.mintedId } : {}),
      outcome:
        entry.outcome === 'removed'
          ? 'dropped'
          : entry.outcome === 'board-removed'
            ? 'board-removed'
            : 'corrected',
      original: entry.original,
      ...(entry.corrected ? { corrected: entry.corrected } : {}),
    })),
    ...(summary.length > 0 ? { summary } : {}),
    ...(Array.isArray(board.removed) && board.removed.length > 0
      ? { removedBoard: board.removed as Record<string, unknown>[] }
      : {}),
  };
}

/**
 * The board-derived part of `visualValidation` for a scene as it is stored: the board
 * record, and for a board in the expandable format its standalone state and its
 * pre-flight. The validation of the checked board, run without changing anything.
 *
 * `previous` is the server's own record of the scene (never a client's copy): the guard's
 * part of it is carried ({@link boardGuardFindingsOfRecord}), and the checker's results, the
 * standalone state and the pre-flight are computed again on the stored actions. A failed
 * check gives a board recorded as not checked and never a `complete` state.
 *
 * A previous record that cannot be read (nothing checks the shape of a stored record) is a
 * failed check like any other, so it does not fail the write that asked for the validation.
 */
export function boardDerivedValidation(input: {
  scene: { id?: unknown; actions?: unknown; content?: unknown };
  previous?: SceneVisualValidation | null;
  teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  subjectCode?: string | null;
}): Pick<SceneVisualValidation, 'board' | 'boardStandalone' | 'boardPreflight'> {
  const working: ScreenedScene & { id?: unknown } = {
    id: input.scene.id,
    actions: input.scene.actions,
    content: input.scene.content,
  };
  const ctx: LectureBoardValidationContext = {
    mode: 'enforce',
    sourceTexts: [],
    subjectCode: input.subjectCode ?? null,
    teachingModel: input.teachingModel ?? null,
  };
  let record: SceneVisualValidation;
  try {
    // The guard's part is read back here, inside the guarded run: every entry of the
    // previous record is read, and a record with an entry that is no entry would throw.
    const guardFindings = boardGuardFindingsOfRecord(input.previous);
    screenLectureBoard(working, { ...ctx, guardFindings }, { inPlace: false });
    record = working.visualValidation ?? {};
  } catch {
    const hadBoard = Array.isArray(input.scene.actions) && input.scene.actions.some(isBoardAction);
    record = hadBoard ? uncheckedRecord(working, ctx) : {};
  }
  return {
    ...(record.board ? { board: record.board } : {}),
    ...(record.boardStandalone ? { boardStandalone: record.boardStandalone } : {}),
    ...(record.boardPreflight ? { boardPreflight: record.boardPreflight } : {}),
  };
}

function screenLectureBoard(
  scene: ScreenedScene,
  ctx: LectureBoardValidationContext,
  run: ScreenRun,
): LectureBoardValidationOutcome {
  const actions = Array.isArray(scene.actions) ? (scene.actions as BoardActionInput[]) : [];
  const hasBoard = actions.some(isBoardAction);
  const guardCodes = [...(ctx.guardFindings?.codes ?? [])];
  const warn = (message: string): void => {
    if (run.inPlace) log.warn(message);
  };

  if (ctx.mode === 'warn-only') {
    if (!hasBoard) return 'skipped';
    const result = validateBoardActions(actions, {
      sourceTexts: ctx.sourceTexts,
      canvasLines: canvasLines(scene.content),
      ...(ctx.subjectCode ? { subjectCode: ctx.subjectCode } : {}),
    });
    if (result.verdict === 'pass') return 'pass';
    warn(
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
    warn(`SLIDE_LATEX_INVALID codes=${record.slideLatex.codes.join(',')}`);
  }

  const guardDetails = [...(ctx.guardFindings?.details ?? [])];
  // The guard's evidence summary, when it gives one: the status is then read from the
  // summary, which counts every finding, and not from the details that the guard's own
  // limit let through. Without one the status is read from the details, as before.
  const guardSummary = ctx.guardFindings?.summary
    ? ctx.guardFindings.summary.filter((entry) => entry.count > 0)
    : null;
  const guardRecorded = guardSummary
    ? {
        boardRemoved: guardSummary.some((entry) => entry.outcome === 'board-removed'),
        dropped: guardSummary.some((entry) => entry.outcome === 'dropped'),
        notRoutine: guardSummary.some((entry) => !isRoutineGuardCode(entry.code)),
      }
    : {
        boardRemoved: guardDetails.some((detail) => detail.outcome === 'board-removed'),
        dropped: guardDetails.some((detail) => detail.outcome === 'dropped'),
        notRoutine: guardDetails.some((detail) => !isRoutineGuardCode(detail.code)),
      };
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
      if (item.pairs) {
        // An occlusion: one entry for each pair, with the other drawing, the predicate and
        // its measure. A connector's label is named by its connector's stored action.
        for (const pair of item.pairs) {
          const named = byId.get(pair.a) ?? byId.get(pair.a.replace(/_label$/, ''));
          validatorEvidence.push(
            evidenceOf({
              source: 'validator',
              code: item.code,
              rule: `occlusion.${pair.predicate}`,
              reason: reasonOf(item.code),
              actionType: named?.action.type ?? 'wb_open',
              elementId: pair.a,
              original: jsonSafeRecord(named?.action ?? {}),
              outcome: 'kept-flagged',
              revalidation: 'fail',
              pair: { with: pair.b, predicate: pair.predicate, measure: pair.measure },
            }),
          );
        }
        continue;
      }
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
      warn(`LECTURE_BOARD_${outcome.toUpperCase()} codes=${[...codes].join(',')}`);
    }
  }
  if (hasBoard && run.inPlace) {
    // GTP DG4-L5 (WP2 fit rule; g5.v16, enforce only): presentational, log only.
    const fitted = fitFormationToSpeech(scene.actions as BoardActionInput[]);
    if (fitted.dropped > 0) {
      scene.actions = fitted.actions;
      warn(`WB_FORMATION_TOO_LONG drops=${fitted.dropped}`);
    }
  }

  // The g5.v16 guard's own evidence (owner, 7 Dec 2026). Its codes no longer mean "the
  // whole board went": one element may have been dropped with the board still there.
  // With a summary the details that are not routine are listed first, so the limit never
  // leaves one of them out for a routine correction.
  const listedDetails = guardSummary
    ? [
        ...guardDetails.filter((detail) => !isRoutineGuardCode(detail.code)),
        ...guardDetails.filter((detail) => isRoutineGuardCode(detail.code)),
      ]
    : guardDetails;
  const guardEvidence: SceneBoardEvidence[] = listedDetails.slice(0, MAX_EVIDENCE).map((detail) => {
    const elementId = typeof detail.elementId === 'string' ? detail.elementId : undefined;
    const mintedId =
      typeof detail.mintedId === 'string' && detail.mintedId ? detail.mintedId : undefined;
    // The validators name a drawing by its minted id: a detail that carries one joins them
    // by it, and one that carries only the authored name joins by that, as before.
    const joinId = mintedId ?? elementId;
    const revalidation: SceneBoardEvidence['revalidation'] =
      final === null
        ? 'not-run'
        : detail.outcome === 'corrected' && joinId
          ? final.findings.some(
              (item) => item.drawingIds.includes(joinId) && item.verdict === 'fail',
            )
            ? 'fail'
            : final.findings.some((item) => item.drawingIds.includes(joinId))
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
      ...(mintedId ? { mintedId } : {}),
    });
  });
  const guardRemovedBoard = !hasBoard && (guardCodes.length > 0 || guardRecorded.boardRemoved);
  const guardFlags = guardCodes.length > 0 || guardRecorded.notRoutine;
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
    warn(`LECTURE_BOARD_STRIPPED codes=${guardCodes.join(',')}`);
    outcome = 'guard-stripped';
  } else if (!record.board && hasBoard && guardFlags) {
    // The board is still there and the validators pass it, but the guard dropped or
    // corrected an element: recorded, so a person looks at it.
    const dropped = guardCodes.length > 0 || guardRecorded.dropped;
    outcome = dropped ? 'partial' : 'corrected';
    record.board = { outcome, codes: guardCodes, validator: BOARD_VALIDATOR_ID };
    warn(`LECTURE_BOARD_${outcome.toUpperCase()} codes=${guardCodes.join(',')} source=guard`);
  } else if (
    record.board &&
    hasBoard &&
    record.board.outcome !== 'partial' &&
    (guardCodes.length > 0 || guardRecorded.dropped)
  ) {
    // The validators only flagged the board that is left, but the guard had already dropped
    // an element of it: something WAS removed, and the record says so (never the weaker
    // "unverified").
    outcome = 'partial';
    record.board.outcome = 'partial';
    warn(`LECTURE_BOARD_PARTIAL codes=${guardCodes.join(',')} source=guard`);
  }

  // With a summary: what is not routine first (the guard's, then the validators'), so the
  // limit keeps it; the routine corrections last. Without one: the order it always had.
  const evidence = (
    guardSummary
      ? [
          ...guardEvidence.filter((entry) => !isRoutineGuardCode(entry.code)),
          ...validatorEvidence,
          ...guardEvidence.filter((entry) => isRoutineGuardCode(entry.code)),
        ]
      : [...guardEvidence, ...validatorEvidence]
  ).slice(0, MAX_EVIDENCE);
  if (record.board && evidence.length > 0) record.board.evidence = evidence;
  if (record.board && guardSummary && guardSummary.length > 0) {
    record.board.guardSummary = guardSummary.map(
      (entry): SceneBoardGuardSummaryEntry => ({
        code: String(entry.code),
        count: entry.count,
        rules: [...(entry.rules ?? [])].map(String),
        elementIds: [...(entry.elementIds ?? [])].map(String),
        outcome: entry.outcome,
      }),
    );
  }

  // A board in the expandable format (never a legacy-format one): its standalone state and
  // its render pre-flight, on the actions as this screen leaves them, bound to the digest
  // of that input. Neither changes the board's outcome, its codes or its evidence.
  const screened = Array.isArray(scene.actions) ? (scene.actions as unknown[]) : [];
  if (hasBoard && holdsExpandableBoard(screened)) {
    record.boardStandalone = {
      ...boardStandaloneOf(screened),
      inputDigest: boardValidationInputDigest({
        sceneId: sceneIdOf(scene),
        teachingModel: ctx.teachingModel ?? LESSON_BUDGET_V16_TEACHING_MODEL,
        actions: screened,
      }),
    };
    const findings = boardPreflightOf(screened);
    if (findings.length > 0) record.boardPreflight = { findings };
    // The validators' own codes, beside the record's merged ones. The evidence list is
    // limited, so a code can lose every entry; this list still says it is the validators',
    // and the next validation of the board does not take it for something the guard removed.
    if (record.board) record.board.validatorCodes = [...codes];
  }

  if (record.board || record.slideLatex || record.boardStandalone || record.boardPreflight) {
    scene.visualValidation = record;
  }
  if (!run.inPlace) return outcome;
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
