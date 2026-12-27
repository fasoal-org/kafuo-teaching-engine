import { proofScaffold } from './math-proof-scaffold';
import { westernDigits } from './math-planner-items';
import { isChoiceInstruction } from './attempt-quizzes';

export type PrintedExercise = {
  unitId: string;
  number: number | null;
  statement: string;
  letter?: string;
  inferredNumber?: true;
};

const rowBreak = /\\qquad\b|\t+/gu;
const rowLabel = /(?:^|\s)\\\s*\([0-9٠-٩۰-۹]{1,3}\)/gu;
const plainBefore = /(?:^|\s+)[0-9٠-٩۰-۹]{1,3}\)\s+(?=\S)/gu;
const plainAfter = /\s+\([0-9٠-٩۰-۹]{1,3}\)(?=\s{2,}|$)/gu;
const before = /^\(?([0-9٠-٩۰-۹]{1,3})[).]\s+(.+)$/u;
const after = /^(.+?)\s+(?:\\\s*)?\(([0-9٠-٩۰-۹]{1,3})\)$/u;
const title = /^(?:تأكّ?د|تدرب|تمارين(?: ومسائل)?)$/u;
const application = /^(?:ال)?مثال\s+[0-9٠-٩۰-۹]+\s+[\p{Script=Arabic} ]{2,40}[:：]\s+.+/u;
const direction = /[:：]$|مما يأتي|فيما يأتي|each of the following/iu;
const withoutControls = (text: string) =>
  text.replace(/[\u061c\u200e\u200f\u2066-\u2069]/gu, '').trim();

function cellsOf(line: string) {
  const cells = line.split(rowBreak).map(withoutControls);
  if (cells.length > 1) return cells;
  // Some text layers omit column spacing, retaining explicit escaped separators.
  const starts = [...line.matchAll(plainBefore)];
  if (starts.length > 1 && starts[0]!.index === 0)
    return starts.map((start, index) => line.slice(start.index, starts[index + 1]?.index).trim());
  // Plain suffixes need column separation to distinguish references
  // or a factor in a mathematical expression.
  const explicit = [...line.matchAll(rowLabel)];
  const ends = explicit.length ? explicit : [...line.matchAll(plainAfter)];
  if (ends.length > 1 && line.endsWith(ends.at(-1)![0])) {
    let start = 0;
    return ends.map((match) => {
      const end = match.index! + match[0].length;
      const item = line.slice(start, end).trim();
      start = end;
      return item;
    });
  }
  return cells;
}

function readCell(cell: string) {
  const front = before.exec(cell);
  const rear = after.exec(cell);
  if (!front && !rear) return;
  if (front && rear && !/[=+\-×÷^]$/u.test(rear[1]!)) return;
  const expression = front?.[2] ?? rear![1]!;
  const label = front?.[1] ?? rear![2]!;
  if (!expression || /[=+\-×÷^]$/u.test(expression) || !/[a-zA-Z0-9٠-٩۰-۹]/u.test(expression))
    return;
  if (!front && expression.includes('=') && !/\\\s*\([0-9٠-٩۰-۹]+\)$/u.test(cell)) return;
  return {
    number: Number(westernDigits(label)),
    statement: front ? cell : label + ') ' + expression,
    front: !!front,
  };
}

function firstNumber(text: string) {
  for (const raw of text.split('\n')) {
    const first = readCell(cellsOf(withoutControls(raw))[0]!);
    if (first) return first.number;
  }
}

/** Only expand an already selected whole assignment. The test for a regular
 * row and a consecutive sequence keeps f(3), exponents and equation citations
 * out of the numbering. Null means a visible compound block is not proved. */
export function expandExerciseBlock(
  entry: PrintedExercise,
  source: ReadonlyMap<string, string>,
): PrintedExercise[] | null {
  if (entry.letter || isChoiceInstruction(entry.statement)) return [entry];
  const proof = proofScaffold(entry.statement, source.get(entry.unitId) ?? '');
  if (proof === null) return null;
  if (proof) return [{ ...entry, statement: proof }];
  // Inline subparts in one printed question, including a margin example.
  // Require a full consecutive run, not a parenthesized algebraic factor.
  const labels = [...entry.statement.matchAll(/\s+([a-h])[.)]\s+(?=\S)/gu)];
  if (labels.length > 1 && labels[0]![1] === 'a') {
    const shared = entry.statement.slice(0, labels[0]!.index).trim();
    const tag = /^(?:(?:ال)?مثال\s+\d+\s+)?(\d{1,3})[.)]\s/u.exec(westernDigits(shared));
    const number = entry.number ?? (tag ? Number(tag[1]) : null);
    if (!number || labels.some((m, i) => m[1] !== 'abcdefgh'[i])) return null;
    return labels.map((label, i) => ({
      unitId: entry.unitId,
      number,
      letter: label[1]!,
      statement: shared + ' ' + entry.statement.slice(label.index, labels[i + 1]?.index).trim(),
    }));
  }
  const text = entry.number === null ? (source.get(entry.unitId) ?? '') : entry.statement;
  if (
    !text.includes('\\qquad') &&
    !text.includes('\t') &&
    [...text.matchAll(rowLabel)].length < 2 &&
    [...text.matchAll(plainBefore)].length < 2 &&
    [...text.matchAll(plainAfter)].length < 2
  )
    return [entry];
  const lines = text
    .replace(/^(.+[:：]) — (?=[0-9٠-٩۰-۹]{1,3}\))/u, '$1\n')
    .split('\n')
    .map(withoutControls)
    .filter(Boolean);
  const found: PrintedExercise[] = [];
  let task: string[] = [];
  let reading = false;
  for (const [index, line] of lines.entries()) {
    if (title.test(line)) continue;
    if (direction.test(line) && !line.includes('\\qquad') && !before.test(line)) {
      if (!reading) task = [];
      reading = true;
      task.push(line);
      continue;
    }
    // A separate, self-contained application can lose its margin number.
    // Keep its exact wording. Only a single bounded gap can suggest the
    // private review label. Never source a figure or answer by that label.
    if (
      application.test(line) &&
      found.length &&
      index === lines.length - 1 &&
      /اكتب|احسب|أوجد|؟/u.test(line)
    ) {
      const ids = [...source.keys()];
      const next = ids[ids.indexOf(entry.unitId) + 1];
      const last = found.at(-1)!.number!;
      if (!next || firstNumber(source.get(next)!) !== last + 2) return null;
      found.push({ unitId: entry.unitId, number: last + 1, statement: line, inferredNumber: true });
      continue;
    }
    const cells = cellsOf(line);
    const parts = cells.map(readCell);
    if (parts.some((part) => !part) || new Set(parts.map((part) => part?.front)).size > 1)
      return null;
    // A complete descending row with one direction is the RTL text layer.
    if (parts.length > 1 && parts.every((p, i) => p!.number === parts[0]!.number - i))
      parts.reverse();
    reading = false;
    for (const part of parts) {
      const previous = found.at(-1)?.number;
      if (!part || !part.number || (previous && part.number !== previous + 1)) return null;
      found.push({
        unitId: entry.unitId,
        number: part.number,
        statement: [...task, part.statement].join(task.length ? ' — ' : ''),
      });
    }
  }
  if (found.length < 2) return null;
  return found;
}
