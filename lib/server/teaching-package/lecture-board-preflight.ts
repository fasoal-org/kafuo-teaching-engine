/**
 * The render pre-flight of a stored lecture board in the expandable format. It runs after
 * the Whiteboard Checker, in the same call of the validation screen, and it has three
 * steps. It is deterministic and local: no model and no network.
 *
 * 1. **A dry replay.** The shared state fold (`@openmaic/dsl`) runs over the whole stored
 *    list. A throw is a finding. A derived value that is not finite (the height, the view,
 *    a moved or routed position) is a finding.
 * 2. **The validity conditions of the play-time executors**, mirrored here as pure
 *    predicates over a small model of the drawn board ({@link boardExecutorReplay}): a
 *    drawing an executor would skip, a transform or a delete whose target is not on the
 *    board, a transform whose result does not fit its target, a reference that names a
 *    drawing that is not on the board. A parity test feeds the same operations to the real
 *    executors and to this model and requires the same answer.
 * 3. **A test render of every formula.** The player renders with `throwOnError: false`, so
 *    a formula KaTeX cannot parse shows error markup on the board instead of throwing. The
 *    formula is rendered with the player's own options and again with `throwOnError: true`;
 *    a finding when the strict render throws or the player's render holds error markup.
 *
 * The findings hold codes and ids only. They are stored on `visualValidation.boardPreflight`
 * and nowhere else: never in the board's codes or evidence, never in the board's outcome.
 * They act only through their own Submit and Approve warning.
 */
import katex from 'katex';

import {
  applyBoardEvent,
  BOARD_BASE,
  BOARD_CONNECTOR_RELATIONS,
  BOARD_ELEMENT_ID,
  boardConnectorEndpoints,
  boardConnectorLabelId,
  boardFormatOf,
  emptyBoardState,
  isLectureStepEntry,
  LATEX_DEFAULT,
  TEXT_DEFAULT,
  type BoardBox,
  type BoardOperation,
  type BoardState,
} from '@openmaic/dsl';

import type { SceneBoardPreflightFinding } from '@/lib/types/stage';

export const WB_PREFLIGHT_REPLAY_FAILED = 'WB_PREFLIGHT_REPLAY_FAILED';
export const WB_PREFLIGHT_NON_FINITE = 'WB_PREFLIGHT_NON_FINITE';
export const WB_PREFLIGHT_DRAWING_INVALID = 'WB_PREFLIGHT_DRAWING_INVALID';
export const WB_PREFLIGHT_TARGET_MISSING = 'WB_PREFLIGHT_TARGET_MISSING';
export const WB_PREFLIGHT_TARGET_KIND = 'WB_PREFLIGHT_TARGET_KIND';
export const WB_PREFLIGHT_REFER_MISSING = 'WB_PREFLIGHT_REFER_MISSING';
export const WB_LATEX_RENDER_FAILED = 'WB_LATEX_RENDER_FAILED';

/** Every pre-flight code, in the order a record lists them. */
export const BOARD_PREFLIGHT_CODES: readonly string[] = [
  WB_PREFLIGHT_REPLAY_FAILED,
  WB_PREFLIGHT_NON_FINITE,
  WB_PREFLIGHT_DRAWING_INVALID,
  WB_PREFLIGHT_TARGET_MISSING,
  WB_PREFLIGHT_TARGET_KIND,
  WB_PREFLIGHT_REFER_MISSING,
  WB_LATEX_RENDER_FAILED,
];

/** One refusal of the replay: the code and the id it names (`null`: it names none). */
export interface BoardPreflightRefusal {
  code: string;
  elementId: string | null;
  /** The position of the stored action that raised it. */
  index: number;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Every required geometry field finite, and every optional one absent or finite. */
function finiteGeometry(
  action: BoardOperation,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  return (
    required.every((key) => isFiniteNumber(action[key])) &&
    optional.every((key) => action[key] === undefined || isFiniteNumber(action[key]))
  );
}

/** A table the player draws: rows of string cells, all of one width. */
function isStringTable(data: unknown): data is string[][] {
  if (!Array.isArray(data) || data.length === 0 || !Array.isArray(data[0])) return false;
  const width = (data[0] as unknown[]).length;
  return data.every(
    (row) =>
      Array.isArray(row) && row.length === width && row.every((cell) => typeof cell === 'string'),
  );
}

/** One element of the drawn board, as far as a later operation's validity reads it. */
interface DrawnElement {
  id: string;
  type: 'text' | 'shape' | 'chart' | 'latex' | 'table' | 'line' | 'code';
  /** The element's box; `null` when a number of it is not finite. */
  box: BoardBox | null;
  /** A connector's two ends. */
  binding?: { from: string; to: string };
}

const boxOf = (x: unknown, y: unknown, width: unknown, height: unknown): BoardBox | null =>
  isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(width) && isFiniteNumber(height)
    ? { x, y, width, height }
    : null;

/** A drawn line's box: at least 1 unit wide and high, as a connector is routed from it. */
function lineBox(action: BoardOperation): BoardBox | null {
  const { startX, startY, endX, endY } = action;
  if (
    !isFiniteNumber(startX) ||
    !isFiniteNumber(startY) ||
    !isFiniteNumber(endX) ||
    !isFiniteNumber(endY)
  ) {
    return null;
  }
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.max(Math.abs(startX - endX), 1),
    height: Math.max(Math.abs(startY - endY), 1),
  };
}

const storedId = (action: BoardOperation): string =>
  typeof action.elementId === 'string' ? action.elementId : '';

/**
 * The stored list replayed against the play-time executors' own validity conditions, with
 * the board they would have drawn. Pure: nothing is rendered and nothing is stored.
 *
 * The model keeps what a later operation's validity reads: which ids are on the board, the
 * kind of each element and its box. An element drawn without an id is on the board and
 * cannot be named. A drawing an executor skips is not on the board, so an operation that
 * names it is refused as well.
 */
export function boardExecutorReplay(actions: readonly BoardOperation[]): {
  refusals: BoardPreflightRefusal[];
  /** The ids on the board after the last action, in the order they were drawn. */
  elementIds: string[];
} {
  let board: DrawnElement[] = [];
  const refusals: BoardPreflightRefusal[] = [];
  const find = (id: string): DrawnElement | undefined => board.find((element) => element.id === id);
  const refuse = (index: number, code: string, elementId: string | null): void => {
    refusals.push({ code, elementId: elementId === '' ? null : elementId, index });
  };

  actions.forEach((action, index) => {
    const type = action.type;
    if (typeof type !== 'string' || !type.startsWith('wb_')) return;
    const id = storedId(action);
    const invalid = (): void => refuse(index, WB_PREFLIGHT_DRAWING_INVALID, id);

    switch (type) {
      case 'wb_clear':
        board = [];
        return;
      case 'wb_draw_text': {
        const { content } = action;
        if (
          typeof content !== 'string' ||
          content === '' ||
          !finiteGeometry(action, ['x', 'y'], ['width', 'height'])
        ) {
          return invalid();
        }
        board.push({
          id,
          type: 'text',
          box: boxOf(
            action.x,
            action.y,
            action.width ?? TEXT_DEFAULT.width,
            action.height ?? TEXT_DEFAULT.height,
          ),
        });
        return;
      }
      case 'wb_draw_shape':
        if (!finiteGeometry(action, ['x', 'y', 'width', 'height'])) return invalid();
        board.push({
          id,
          type: 'shape',
          box: boxOf(action.x, action.y, action.width, action.height),
        });
        return;
      case 'wb_draw_latex':
        if (
          typeof action.latex !== 'string' ||
          !finiteGeometry(action, ['x', 'y'], ['width', 'height'])
        ) {
          return invalid();
        }
        board.push({
          id,
          type: 'latex',
          box: boxOf(
            action.x,
            action.y,
            action.width ?? LATEX_DEFAULT.width,
            action.height ?? LATEX_DEFAULT.height,
          ),
        });
        return;
      case 'wb_draw_table': {
        const { data } = action;
        if (
          !isStringTable(data) ||
          data[0]!.length === 0 ||
          !finiteGeometry(action, ['x', 'y', 'width', 'height'])
        ) {
          return invalid();
        }
        board.push({
          id,
          type: 'table',
          box: boxOf(action.x, action.y, action.width, action.height),
        });
        return;
      }
      case 'wb_draw_line': {
        let line = action;
        const connector = action.from !== undefined || action.to !== undefined;
        if (connector) {
          // A connector joins two different drawings that are on the board, with a relation
          // of the board vocabulary or none.
          if (String(action.from) === String(action.to)) return invalid();
          const { relation } = action;
          if (
            relation !== undefined &&
            !(BOARD_CONNECTOR_RELATIONS as readonly unknown[]).includes(relation)
          ) {
            return invalid();
          }
          const from = find(String(action.from))?.box;
          const to = find(String(action.to))?.box;
          if (!from || !to) return invalid();
          line = { ...action, ...boardConnectorEndpoints(from, to) };
        }
        if (!finiteGeometry(line, ['startX', 'startY', 'endX', 'endY'], ['width'])) {
          return invalid();
        }
        board.push({
          id,
          type: 'line',
          box: lineBox(line),
          ...(connector ? { binding: { from: String(action.from), to: String(action.to) } } : {}),
        });
        // A labelled connector with an id owns a text element beside it.
        if (connector && typeof action.label === 'string' && action.label.trim() && id) {
          board.push({ id: boardConnectorLabelId(id), type: 'text', box: lineBox(line) });
        }
        return;
      }
      case 'wb_draw_chart':
        board.push({
          id,
          type: 'chart',
          box: boxOf(action.x, action.y, action.width, action.height),
        });
        return;
      case 'wb_draw_code':
        board.push({
          id,
          type: 'code',
          box: boxOf(action.x, action.y, action.width ?? 500, action.height ?? 300),
        });
        return;
      case 'wb_delete': {
        const target = action.elementId;
        if (typeof target !== 'string' || !find(target)) {
          return refuse(
            index,
            WB_PREFLIGHT_TARGET_MISSING,
            typeof target === 'string' ? target : null,
          );
        }
        // A connector bound to an erased drawing goes with it, and so does a connector
        // bound to that connector; a connector with a minted id takes its label along.
        const erased = [target];
        for (let at = 0; at < erased.length; at += 1) {
          const gone = erased[at]!;
          for (const element of board) {
            if (!element.binding || erased.includes(element.id)) continue;
            if (element.binding.from === gone || element.binding.to === gone) {
              erased.push(element.id);
            }
          }
        }
        for (const gone of erased) {
          board = board.filter((element) => element.id !== gone);
          if (BOARD_ELEMENT_ID.test(gone)) {
            board = board.filter((element) => element.id !== boardConnectorLabelId(gone));
          }
        }
        return;
      }
      case 'wb_transform': {
        const targetId = String(action.elementId);
        const target = find(targetId);
        if (!target) return refuse(index, WB_PREFLIGHT_TARGET_MISSING, targetId);
        if (action.kind === 'geometric') {
          const dx = action.dx ?? 0;
          const dy = action.dy ?? 0;
          if (!isFiniteNumber(dx) || !isFiniteNumber(dy)) {
            return refuse(index, WB_PREFLIGHT_TARGET_KIND, targetId);
          }
          if (target.box)
            target.box = { ...target.box, x: target.box.x + dx, y: target.box.y + dy };
          return;
        }
        const fits =
          (target.type === 'latex' && typeof action.latex === 'string') ||
          (target.type === 'text' && typeof action.content === 'string');
        if (!fits) refuse(index, WB_PREFLIGHT_TARGET_KIND, targetId);
        return;
      }
      case 'wb_refer': {
        const ids = action.elementIds;
        if (!Array.isArray(ids) || ids.length === 0) {
          return refuse(index, WB_PREFLIGHT_REFER_MISSING, null);
        }
        for (const named of ids) {
          if (typeof named === 'string' && BOARD_ELEMENT_ID.test(named) && find(named)) continue;
          refuse(index, WB_PREFLIGHT_REFER_MISSING, typeof named === 'string' ? named : null);
        }
        return;
      }
      default:
        return;
    }
  });
  return { refusals, elementIds: board.map((element) => element.id) };
}

/** The player's own render options for a board formula. */
const PLAYER_RENDER = { displayMode: true, output: 'html' } as const;

/**
 * The test renders are silent: a server log carries codes only, never a character of the
 * board. KaTeX writes to the console in two places for a character it does not know, and
 * an Arabic letter is one.
 *
 * - Its default `strict: 'warn'` reports the character. `'ignore'` renders the same markup
 *   and throws on the same input; only those console lines are gone.
 * - Its HTML builder reports a character it has no metrics for, whatever the options say
 *   ({@link withoutConsoleWarnings}).
 */
const SILENT = { strict: 'ignore' } as const;

/**
 * Runs one test render with the console's warning channel closed. The render is
 * synchronous, so nothing else can write while the channel is closed, and it is opened
 * again whatever the render does.
 */
function withoutConsoleWarnings<T>(render: () => T): T {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    return render();
  } finally {
    console.warn = warn;
  }
}

/**
 * Whether a board formula fails to render: the strict render throws, or the render with
 * the player's own options holds KaTeX's error markup.
 */
export function boardFormulaRenderFails(latex: string): boolean {
  return withoutConsoleWarnings(() => {
    try {
      katex.renderToString(latex, { ...PLAYER_RENDER, ...SILENT, throwOnError: true });
    } catch {
      return true;
    }
    try {
      return katex
        .renderToString(latex, { ...PLAYER_RENDER, ...SILENT, throwOnError: false })
        .includes('katex-error');
    } catch {
      return true;
    }
  });
}

const GEOMETRY_FIELDS = ['x', 'y', 'width', 'height', 'startX', 'startY', 'endX', 'endY'] as const;

/** A geometry field that holds a number which is not finite. */
const holdsNonFinite = (operation: BoardOperation): boolean =>
  GEOMETRY_FIELDS.some(
    (key) => typeof operation[key] === 'number' && !Number.isFinite(operation[key]),
  );

/** The id the stored action concerns: its own drawing, or the drawing it names. */
const concernedId = (action: BoardOperation): string | null =>
  typeof action.elementId === 'string' && action.elementId !== '' ? action.elementId : null;

/** The step whose first entry is `actions[index]`: a run that a speech follows. */
function stepStartingAt(
  actions: readonly BoardOperation[],
  index: number,
): readonly BoardOperation[] | null {
  if (!isLectureStepEntry(actions[index]) || isLectureStepEntry(actions[index - 1])) return null;
  let speech = index;
  while (isLectureStepEntry(actions[speech])) speech += 1;
  return actions[speech]?.type === 'speech' ? actions.slice(index, speech) : null;
}

/**
 * Step 1: the state fold over the whole list, one event at a time, so a throw and a value
 * that is not finite are named by the operation that produced them. The base window is
 * the one generation evidence is computed for. After a throw the replay stops: the state
 * is no longer known.
 */
function dryReplay(actions: readonly BoardOperation[]): BoardPreflightRefusal[] {
  const refusals: BoardPreflightRefusal[] = [];
  const window = { height: BOARD_BASE.height };
  let state: BoardState;
  try {
    state = emptyBoardState(boardFormatOf(actions));
  } catch {
    return [{ code: WB_PREFLIGHT_REPLAY_FAILED, elementId: null, index: 0 }];
  }
  const failedAt = (index: number): BoardPreflightRefusal[] => {
    refusals.push({
      code: WB_PREFLIGHT_REPLAY_FAILED,
      elementId: concernedId(actions[index]!),
      index,
    });
    return refusals;
  };
  for (const [index, action] of actions.entries()) {
    let next = state;
    const entries = stepStartingAt(actions, index);
    if (entries) {
      try {
        next = applyBoardEvent(state, { type: 'reserve', entries });
      } catch {
        // The reservation reads every entry of the step ahead: the one it stopped at.
        let scratch = state;
        for (const [offset, entry] of entries.entries()) {
          try {
            scratch = applyBoardEvent(scratch, {
              type: 'land',
              index: index + offset,
              action: entry,
              window,
            });
          } catch {
            return failedAt(index + offset);
          }
        }
        return failedAt(index);
      }
    }
    try {
      next = applyBoardEvent(next, { type: 'land', index, action, window });
    } catch {
      return failedAt(index);
    }
    // A derived value: the height, the view, and every drawing this landing moved or
    // routed (a stored drawing that only landed holds authored values, read in step 2).
    const moved = [...next.live.values()].filter(
      (drawing) =>
        state.live.get(drawing.id) !== drawing &&
        drawing.operation !== action &&
        holdsNonFinite(drawing.operation),
    );
    if (!Number.isFinite(next.extent) || !Number.isFinite(next.view)) {
      refusals.push({ code: WB_PREFLIGHT_NON_FINITE, elementId: concernedId(action), index });
    }
    for (const drawing of moved) {
      refusals.push({ code: WB_PREFLIGHT_NON_FINITE, elementId: drawing.id || null, index });
    }
    state = next;
  }
  return refusals;
}

/** Step 3: every formula the board shows, a transform's result included. */
function formulaRefusals(
  actions: readonly BoardOperation[],
  skipped: ReadonlySet<number>,
): BoardPreflightRefusal[] {
  const refusals: BoardPreflightRefusal[] = [];
  actions.forEach((action, index) => {
    if (skipped.has(index) || typeof action.latex !== 'string') return;
    if (action.type !== 'wb_draw_latex' && action.type !== 'wb_transform') return;
    if (action.type === 'wb_transform' && action.kind === 'geometric') return;
    if (!boardFormulaRenderFails(action.latex)) return;
    refusals.push({ code: WB_LATEX_RENDER_FAILED, elementId: concernedId(action), index });
  });
  return refusals;
}

/**
 * The refusals of the three steps over one stored action list, in step order. A formula
 * the replay already refused (a drawing an executor skips, a transform with no target or
 * of the wrong kind) is not rendered: the player never shows it.
 */
export function boardPreflightRefusals(actions: readonly unknown[]): BoardPreflightRefusal[] {
  const operations = actions.filter(
    (action): action is BoardOperation => typeof action === 'object' && action !== null,
  );
  const replay = dryReplay(operations);
  let executors: BoardPreflightRefusal[];
  try {
    executors = boardExecutorReplay(operations).refusals;
  } catch {
    executors = [{ code: WB_PREFLIGHT_REPLAY_FAILED, elementId: null, index: 0 }];
  }
  let formulas: BoardPreflightRefusal[];
  try {
    formulas = formulaRefusals(operations, new Set(executors.map((refusal) => refusal.index)));
  } catch {
    formulas = [{ code: WB_PREFLIGHT_REPLAY_FAILED, elementId: null, index: 0 }];
  }
  return [...replay, ...executors, ...formulas];
}

/**
 * The pre-flight findings as they are stored: one finding for each code with the sorted
 * ids it names, and one more with no id when a refusal of that code names none. Codes in
 * the order of {@link BOARD_PREFLIGHT_CODES}. Empty when the board replays cleanly.
 */
export function boardPreflightOf(actions: readonly unknown[]): SceneBoardPreflightFinding[] {
  const refusals = boardPreflightRefusals(actions);
  const findings: SceneBoardPreflightFinding[] = [];
  for (const code of BOARD_PREFLIGHT_CODES) {
    const ofCode = refusals.filter((refusal) => refusal.code === code);
    if (ofCode.some((refusal) => refusal.elementId === null)) {
      findings.push({ code, elementIds: [] });
    }
    const ids = [
      ...new Set(
        ofCode.flatMap((refusal) => (refusal.elementId === null ? [] : [refusal.elementId])),
      ),
    ].sort();
    if (ids.length > 0) findings.push({ code, elementIds: ids });
  }
  return findings;
}
