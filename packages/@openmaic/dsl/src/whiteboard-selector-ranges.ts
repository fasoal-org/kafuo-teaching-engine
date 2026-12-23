import {
  whiteboardInlineMathRuns,
  type WhiteboardMarkTarget,
  type WhiteboardOp,
} from './whiteboard-episode.js';

export interface WhiteboardTextRange {
  start: number;
  end: number;
}

const TASHKIL = /[\u064B-\u065F\u0670]/u;
/**
 * Every place where the exact part of a selector stands in one text or LaTeX, in authored
 * order. This is the one rule for counting occurrences: a number or a single letter is a
 * whole token, so the 6 of 36 is no 6, and unmarked Arabic also finds its vocalized form.
 *
 * `whole` applies the same to a longer expression: 40c is no part of 140c, and an expression
 * never ends inside a power. The linked page counts by this rule too (`linkedMathStarts` in the
 * runtime's `marks.ts`). Older boards keep the looser count they were accepted with.
 */
export function whiteboardSelectorRanges(
  value: string,
  { text, math }: Pick<WhiteboardMarkTarget, 'text' | 'math'>,
  whole = true,
): WhiteboardTextRange[] {
  const ignored =
    math !== undefined
      ? /^(?:\s+|\\(?:left|right)(?![a-zA-Z]))/u
      : TASHKIL.test(text ?? '')
        ? undefined
        : /^[\u064B-\u065F\u0670]+/u;
  /** The compared characters, each with its place in the original. */
  const fold = (source: string) => {
    const at: number[] = [];
    let kept = '';
    for (let i = 0; i < source.length; ) {
      const rest = source.slice(i, i + 64);
      const skipped = ignored?.exec(rest)?.[0].length;
      if (skipped) {
        i += skipped;
        continue;
      }
      const space = /^\s+/u.exec(rest)?.[0].length;
      kept += space ? ' ' : source[i]!;
      at.push(i);
      i += space ?? 1;
    }
    return { kept, at };
  };
  const wanted = fold((math ?? text ?? '').normalize('NFC')).kept;
  if (!wanted.trim()) return [];
  const source = value.normalize('NFC');
  if (math !== undefined && /^(?:\p{L}|\p{N}+(?:\.\p{N}+)?)$/u.test(wanted))
    return [...source.matchAll(/\\[a-zA-Z]+|\p{N}+(?:\.\p{N}+)?|\p{L}/gu)]
      .filter(([token]) => token === wanted)
      .map(({ index }) => ({ start: index, end: index + wanted.length }));
  const { kept, at } = fold(source);
  const tokens =
    math !== undefined && whole
      ? [...source.matchAll(/\\(?:[a-zA-Z]+|.)|\p{N}+(?:\.\p{N}+)?|\S/gu)]
      : undefined;
  const opens = new Set(tokens?.map(({ index }) => index));
  const closes = new Set(tokens?.map(({ index, 0: token }) => index + token.length));
  const stands = ({ start, end }: WhiteboardTextRange) =>
    !tokens ||
    (opens.has(start) &&
      closes.has(end) &&
      (Array.from(wanted).length < 2 ||
        (!/[\^_]\s*$/u.test(source.slice(0, start)) && !/^\s*[\^_']/u.test(source.slice(end)))));
  const found: WhiteboardTextRange[] = [];
  for (let i = kept.indexOf(wanted); i >= 0; ) {
    const range = { start: at[i]!, end: at[i + wanted.length - 1]! + 1 };
    const stood = stands(range);
    if (stood) found.push(range);
    i = kept.indexOf(wanted, i + (stood ? wanted.length : 1));
  }
  return found;
}

const CELL_END = '\u0000';

/** What one operation writes, as one text. The cells of a table stand in reading order. */
export function whiteboardWrittenText(op: WhiteboardOp): string | undefined {
  if (op.op === 'table') return op.rows.map((row) => row.join(CELL_END)).join(CELL_END);
  if ('latex' in op && typeof op.latex === 'string') return op.latex.normalize('NFC');
  return 'text' in op && typeof op.text === 'string' ? op.text.normalize('NFC') : undefined;
}

/**
 * The places of an exact part in {@link whiteboardWrittenText}, in the order its occurrences
 * are counted. Undefined when the selector names no words or symbols.
 */
export function whiteboardSelectorPlaces(
  op: WhiteboardOp,
  target: WhiteboardMarkTarget,
): WhiteboardTextRange[] | undefined {
  if (target.text === undefined && target.math === undefined) return undefined;
  const pieces: { at: number; value: string }[] = [];
  if (op.op === 'table') {
    if (target.text === undefined) return [];
    let at = 0;
    op.rows.forEach((row, r) =>
      row.forEach((cell, c) => {
        if ((target.row ?? r) === r && (target.column ?? c) === c) pieces.push({ at, value: cell });
        at += cell.length + CELL_END.length;
      }),
    );
  } else if ('latex' in op && typeof op.latex === 'string') {
    if (target.math !== undefined) pieces.push({ at: 0, value: op.latex });
  } else {
    const kind = target.math !== undefined ? 'math' : 'text';
    let at = 0;
    for (const run of whiteboardInlineMathRuns(whiteboardWrittenText(op) ?? '') ?? []) {
      const edge = run.kind === 'math' ? 2 : 0;
      if (run.kind === kind) pieces.push({ at: at + edge, value: run.value });
      at += run.value.length + 2 * edge;
    }
  }
  return pieces.flatMap(({ at, value }) =>
    whiteboardSelectorRanges(value, target).map(({ start, end }) => ({
      start: at + start,
      end: at + end,
    })),
  );
}
