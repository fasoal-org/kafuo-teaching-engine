/**
 * Mathematics Planner V3 only: how the engine's own readers are asked about a page that prints
 * values in brackets.
 *
 * The shared line reader takes «(4)» at the end of a line for the label of question 4, whatever
 * it is joined to. A page with «2) f(4)» was counted with questions it does not print, and the
 * learner's attempt asked «f». Every earlier lesson was made with that reader, so it stays as it
 * is: a V3 lesson hands it texts whose values wear private signs (`withValuesGuarded`), and
 * gives the printed ones back to whatever was made of them.
 */
import { pairInstruction } from './math-planner-figures';
import { bookUnitFactsOf } from '@/lib/server/teaching-package/book-coverage';
import {
  guideItemQuestionText,
  type ResolvedGuideItem,
} from '@/lib/server/teaching-package/guide-answers';
import type { GuideWrittenAttempt } from '@/lib/server/teaching-package/guide-written-attempts';
import type { BookUnitFacts } from '@/lib/server/teaching-package/hidden-step-types';
import { isProviderImageDescription } from '@/lib/server/teaching-package/learner-first-source';
import {
  printedNumbersIn,
  restored,
  westernDigits,
  withValuesGuarded,
} from '@/lib/server/teaching-package/math-planner-items';
import type { SceneOutline } from '@/lib/types/generation';

/**
 * A two-column Arabic algebra exercise can print every item number on the right
 * of its expression in the extracted line. Move only explicit, consecutive
 * layout labels. Never interpret f(3), a coefficient or a lone bracket as one.
 * The archive and its block offsets are left intact.
 */
export function exerciseRows(text: string): string {
  if (!text.includes('\\qquad')) return text;
  const seen = new Set<number>();
  const rows = text.split('\n');
  const changes = new Map<number, string>();
  for (const [index, line] of rows.entries()) {
    const opening = /^\s*\(?([\d٠-٩]{1,3})\)\s+/u.exec(line);
    if (opening) {
      const n = Number(westernDigits(opening[1]!));
      if (seen.has(n)) return text;
      seen.add(n);
    }
    if (!line.includes('\\qquad')) continue;
    const parts = line
      .split(/\\qquad\b/u)
      .map((cell) => /^(.+?)\s+\\\s+\(([\d٠-٩]{1,3})\)$/u.exec(cell.trim()));
    if (parts.length < 2 || parts.some((p) => !p)) continue;
    const ordered: string[] = [];
    let last = 0;
    for (const part of parts) {
      const expression = part![1]!.trim();
      const label = part![2]!;
      const n = Number(westernDigits(label));
      if (
        !n ||
        seen.has(n) ||
        (last && n !== last + 1) ||
        /\p{Script=Arabic}/u.test(westernDigits(expression)) ||
        !/[a-zA-Z]/u.test(expression) ||
        !/[+\-^=(){}]/u.test(expression) ||
        /^\(?\d{1,3}\)\s/u.test(expression)
      )
        return text;
      seen.add(n);
      last = n;
      ordered.push(label + ') ' + expression);
    }
    changes.set(index, ordered.join('\n'));
  }
  return changes.size ? rows.map((line, i) => changes.get(i) ?? line).join('\n') : text;
}

/** A closed label between complete angle measurements starts a second exercise.
 * Keep the printed labels and algebra intact. Never split a parenthesized value.
 * Apply the same reading to selection, guide matching and the learner's attempt. */
export function inlineAngleExercises(text: string): string {
  if (!text.includes('الزوايا') || !text.includes('\\angle')) return text;
  const lines = text.split('\n');
  const opening = /^\s*\((\d{1,3})\)\s+m\\angle\s+\d+\s*=/u;
  const boundary = /\^\\circ(\s+)\((\d{1,3})\)\s+m\\angle\s+\d+\s*=/gu;
  for (const [i, raw] of lines.entries()) {
    const line = westernDigits(raw);
    const first = opening.exec(line);
    if (!first || !/\^\\circ\s*$/u.test(line)) continue;
    const marks = [...line.matchAll(boundary)];
    if (marks.length !== 1 || Number(marks[0]![2]) !== Number(first[1]) + 1) continue;
    const mark = marks[0]!;
    const cut = mark.index! + '^\\circ'.length;
    lines[i] = raw.slice(0, cut) + '\n' + raw.slice(cut + mark[1]!.length);
    // A neighbouring illustration's extracted numerals can masquerade as another
    // exercise. Only drop a standalone English visual description with that prefix.
    const adjacent = lines[i + 1]?.trim();
    if (
      adjacent &&
      /^(?:\d{1,3}\s+){3,}(?:A|An|The)\s/u.test(westernDigits(adjacent)) &&
      isProviderImageDescription(adjacent.replaceAll(';', '.'))
    )
      lines[i + 1] = '';
  }
  return lines.join('\n');
}

/** A printed row of two angle equations followed by the next row of
 * givens. Accept only consecutive exercise labels, disjoint vertex numbers
 * and a unique next angle for each column. Keep the original glyphs. */
function angleColumns(text: string) {
  if (!text.includes('\\angle') || !text.includes('الزوايا')) return text;
  const lines = text.split('\n');
  const lead = /^(m\\angle\s+(\d+)\s*=\s*\([^)]+\)\^\\circ)\s+\\quad\s+\((\d+)\)$/u;
  const next = /^m\\angle\s+(\d+)\s*=\s*\([^)]+\)\^\\circ$/u;
  for (let i = 0; i + 3 < lines.length; i++) {
    const a = lead.exec(lines[i]!.trim()),
      b = lead.exec(lines[i + 1]!.trim());
    if (!a || !b || Number(b[3]) !== Number(a[3]) + 1 || Math.abs(Number(a[2]) - Number(b[2])) < 2)
      continue;
    const rest = lines.slice(i + 2, i + 4).map((row) => next.exec(row.trim()));
    if (!rest.every((value, k) => value && Number(value[1]) === Number((k === 0 ? a : b)[2]) + 1))
      continue;
    if (lines[i + 4]?.trim() && !/^(?:برهان|المثال|تدرب)/u.test(lines[i + 4]!.trim())) continue;
    lines.splice(
      i,
      4,
      ...[a, b].map((m, k) => '(' + m[3] + ') ' + m[1] + '، ' + lines[i + 2 + k]!.trim()),
    );
  }
  // Two adjacent columns ending in commas can have their remaining
  // givens below the row, interleaved with a neighbouring algebra item.
  // Use the printed angle labels, never the exercise number, as evidence.
  const compact = lines.map((s, i) => ({ s: s.trim(), i })).filter((x) => x.s);
  const pair = /^\(?(\d+)\)?\s+\\angle (\d+) و \\angle (\d+) (متتامتان|متكاملتان)،$/u;
  for (let i = 0; i + 7 < compact.length; i++) {
    const part = compact.slice(i, i + 8);
    const [a, b, c, d, e, f, g, h] = part.map((x) => x.s);
    const left = pair.exec(a!),
      right = pair.exec(b!);
    const outside = /^\(?(\d+)\)?\s+m\\angle (\d+) = \([^)]+\)\^\\circ$/u.exec(c!);
    const congruent = /^،?\s*\\angle (\d+) \\cong \\angle (\d+)$/u.exec(d!);
    const supplementary = /^\\angle (\d+) و \\angle (\d+) متكاملتان،$/u.exec(e!);
    const algebra = next.exec(f!);
    const measure = /^m\\angle (\d+) = \d+\^\\circ$/u;
    const first = measure.exec(g!),
      second = measure.exec(h!);
    if (
      !left ||
      !right ||
      !outside ||
      !congruent ||
      !supplementary ||
      !algebra ||
      !first ||
      !second ||
      Number(right[1]) !== Number(left[1]) + 1 ||
      Number(outside[1]) !== Number(right[1]) + 1 ||
      left[4] !== 'متتامتان' ||
      right[4] !== 'متكاملتان' ||
      Number(algebra[1]) !== Number(outside[2]) + 1 ||
      first[1] !== right[3] ||
      second[1] !== left[2] ||
      right[2] !== left[2] ||
      right[3] !== supplementary[1] ||
      ![congruent[1], left[2], left[3], congruent[2]].every(
        (v, k) => Number(v) === Number(left[2]) + k - 1,
      ) ||
      Number(supplementary[2]) !== Number(right[3]) + 1
    )
      continue;
    lines[part[0]!.i] = a + ' ' + d!.replace(/^،\s*/u, '') + '، ' + h;
    lines[part[1]!.i] = b + ' ' + e + ' ' + g;
    lines[part[2]!.i] = c + '، ' + f;
    for (const tail of part.slice(3)) lines[tail.i] = '';
  }
  // Parallel proof givens followed by their respective goals. Confirm the
  // alphabetic and numeric angle families before joining either pair.
  for (let i = 0; i + 3 < lines.length; i++) {
    const proof = /^\((\d+)\)\s*المعطيات:\s*\\angle\s+([A-Z]{3}|\d+)\b/u;
    const a = proof.exec(lines[i]!),
      b = proof.exec(lines[i + 1]!);
    if (!a || !b || Number(a[1]) + 1 !== Number(b[1])) continue;
    const families = lines
      .slice(i, i + 4)
      .map((l) =>
        [...l.matchAll(/\\angle\s+([A-Z]{3}|\d+)\b/gu)].map((m) =>
          Number.isNaN(Number(m[1])) ? 'name' : 'number',
        ),
      );
    if (
      !lines.slice(i + 2, i + 4).every((l) => /^المطلوب:/u.test(l)) ||
      families[0]![0] === families[1]![0] ||
      !families.every((f, k) => f.length > 0 && f.every((v) => v === families[k % 2]![0]))
    )
      continue;
    lines.splice(i, 4, lines[i] + ' ' + lines[i + 2], lines[i + 1] + ' ' + lines[i + 3]);
  }
  return lines.join('\n');
}

// Only a numbered selection needs splitting. A whole-unit assignment retains
// its own book lines. Never renumber the selection or change source passages.
export const attemptText = (text: string) =>
  text.includes('\\qquad') && printedNumbersIn(text).length >= 2
    ? exerciseRows(text)
    : angleColumns(text);

/**
 * A whole-unit attempt has one slot. If a long exercise block would be cut
 * mid-formula, take the first complete determinant by printed number. Only
 * accept the opening run under an explicit direction, with unique, contiguous
 * labels and complete numeric squares. No change to the solution's sources.
 */
export function determinantAttempt(guarded: string): string | undefined {
  const lines = restored(guarded)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const task = lines.shift();
  if (
    !task ||
    !/^(?:(?:المثالان|الأمثلة|المثال)\s*[\d٠-٩]+(?:\s*[,،]\s*[\d٠-٩]+)*\s+)?أوجد قيمة كل محدّ?دة مما يأتي[:：]$/u.test(
      task,
    )
  )
    return;
  const examples = new Map<number, string>();
  for (const line of lines) {
    if (!line.startsWith('\\begin{vmatrix}')) break;
    const match =
      /^(\\begin\{vmatrix\}(.+)\\end\{vmatrix\})\s+\\quad\s+\\textbf\{\(([\d٠-٩]{1,3})\)\}$/u.exec(
        line,
      );
    if (!match) return;
    const n = Number(westernDigits(match[3]!));
    const rows = match[2]!.split('\\\\').map((row) => row.split('&').map((cell) => cell.trim()));
    if (
      !n ||
      examples.has(n) ||
      ![2, 3].includes(rows.length) ||
      rows.some(
        (row) => row.length !== rows.length || row.some((cell) => !/^[-+−]?[\d٠-٩]+$/u.test(cell)),
      )
    )
      return;
    examples.set(n, match[3] + ') ' + match[1]);
  }
  const numbers = [...examples.keys()].sort((a, b) => a - b);
  if (numbers.length < 2 || numbers.some((n, i) => n !== numbers[0]! + i)) return;
  return task + ' — ' + examples.get(numbers[0]!);
}

/** Carry the book's explicit congruence condition across a unit break.
 * Only a bare pair of value questions can inherit this instruction.
 * Keep the archive, lesson plan, and solution's wording unchanged. */
export function attemptBookTexts(source: ReadonlyMap<string, string>) {
  const out = new Map<string, string>();
  let previous = '';
  for (const [id, raw] of source) {
    let text = raw;
    const direction = pairInstruction(previous, raw);
    if (
      direction &&
      /^في الشكلين المجاورين[،,]?\s+إذا كان\s+\\triangle\s+[A-Z]{3}\s*\\cong\s*\\triangle\s+[A-Z]{3}\s+فأوجد[:：]$/u.test(
        direction,
      ) &&
      /^(?:المثال\s+\d+\s+)?(?:\(?\d+\)\s+قيمة\s+[A-Za-z]\.?\s*){2}$/u.test(raw.trim())
    ) {
      text = raw.replace(/^(المثال\s+\d+\s+)?/u, (_, header) => (header ?? '') + direction + '\n');
    }
    // A provider's English image description between complete Arabic
    // exercises must not be read as the student's task or supply an answer.
    if (text.includes('\nA diagram of ')) {
      const lines = text.split('\n');
      text = lines
        .filter(
          (line, i) =>
            !(
              /^A diagram of [A-Za-z ,.;:'()\-]{40,}\.$/u.test(line) &&
              /^\(?\d+\)\s+.*[\u0600-\u06ff].*[.؟]$/u.test(lines[i - 1] ?? '') &&
              /^\(?\d+\)\s+[\u0600-\u06ff]/u.test(lines[i + 1] ?? '')
            ),
        )
        .join('\n');
    }
    out.set(id, text);
    previous = raw;
  }
  return out;
}

/** The texts of a lesson's units, ready for a reader of labels. */
export const textsWithValuesGuarded = (texts: ReadonlyMap<string, string>): Map<string, string> =>
  new Map([...texts].map(([id, text]) => [id, withValuesGuarded(attemptText(text))] as const));

/** What was made from such texts, with every string as the book prints it. */
export function restoredIn<T>(made: T): T {
  if (typeof made === 'string') return restored(made) as T;
  if (Array.isArray(made)) return made.map((entry) => restoredIn(entry)) as T;
  if (made === null || typeof made !== 'object') return made;
  return Object.fromEntries(
    Object.entries(made).map(([key, value]) => [key, restoredIn(value)]),
  ) as T;
}

/** The plan with the attempts the engine put into it. Every other outline stays the same object. */
export const withAttemptsRestored = (
  planned: readonly SceneOutline[],
  withAttempts: SceneOutline[],
): SceneOutline[] =>
  withAttempts === planned
    ? withAttempts
    : withAttempts.map((outline) => (planned.includes(outline) ? outline : restoredIn(outline)));

export const withWrittenRestored = (
  written: ReadonlyMap<string, GuideWrittenAttempt>,
): Map<string, GuideWrittenAttempt> =>
  new Map([...written].map(([id, attempt]) => [id, restoredIn(attempt)] as const));

/**
 * `bookUnitFactsOf` for a V3 lesson: the questions a page prints, and no value among them. The
 * steps hidden in an item («شوال (10)») are read from the printed text.
 */
export function plannerUnitFactsOf(
  ...[book, units, options]: Parameters<typeof bookUnitFactsOf>
): Record<string, BookUnitFacts> {
  const printed = bookUnitFactsOf(book, units, options);
  const read = bookUnitFactsOf(
    book,
    units.map(({ id, text }) => ({ id, text: withValuesGuarded(text) })),
    options,
  );
  return Object.fromEntries(
    Object.entries(read).map(([id, facts]) => [
      id,
      { ...facts, hiddenSteps: printed[id]!.hiddenSteps },
    ]),
  );
}

/** `guideItemQuestionText` for a V3 lesson: the item's own question, whole. */
export const plannerQuestionText = (
  text: string,
  item: Pick<ResolvedGuideItem, 'element' | 'number' | 'letter'>,
): string => restored(guideItemQuestionText(withValuesGuarded(text), item));
