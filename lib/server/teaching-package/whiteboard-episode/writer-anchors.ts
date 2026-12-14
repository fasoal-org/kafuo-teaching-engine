import { whiteboardCueSpans } from '@openmaic/dsl';

type Row = Record<string, unknown>;
function row(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

type Span = { start: number; end: number; occurrence: number };
type Anchor = { cue: Row; choices: Span[] };
const before = (a: Span, b: Span) => a.start <= b.start && a.end <= b.end;

// The leftmost and rightmost feasible paths bound every ordered solution.
// Spans of the same phrase are ordered on BOTH ends, so no backtracking.
// Never move an action, invent a word, or guess between repeated mentions.
function resolve(anchors: Anchor[]) {
  const earliest: Span[] = [];
  for (const { choices } of anchors) {
    const prev = earliest.at(-1);
    const first = choices.find((s) => !prev || before(prev, s));
    if (!first) return;
    earliest.push(first);
  }
  let next: Span | undefined;
  for (let i = anchors.length - 1; i >= 0; i--) {
    const { choices } = anchors[i]!;
    const bound: Span | undefined = next;
    next = choices
      .slice()
      .reverse()
      .find((s) => !bound || before(s, bound));
    if (!next || next !== earliest[i]) return;
  }
  anchors.forEach(({ cue }, i) => {
    const n = earliest[i]!.occurrence;
    if (cue.occurrence !== undefined || n > 1) cue.occurrence = n;
  });
}

export function bindWriterAnchors(step: Row) {
  if (!Array.isArray(step.sentences) || !Array.isArray(step.ops)) return;
  const sentences = step.sentences;
  const groups = new Map<number, Anchor[]>();
  let prior = -1;
  let repair = false;
  for (const op of step.ops) {
    if (!row(op)) return;
    // The parser expands 'same' after binding, including chained followers.
    if (op.cue === undefined || op.cue === 'same') continue;
    const cue = op.cue;
    if (!row(cue) || typeof cue.text !== 'string') return;
    const i =
      cue.sentenceId === undefined && sentences.length === 1
        ? 0
        : sentences.findIndex((s) => row(s) && typeof s.id === 'string' && s.id === cue.sentenceId);
    const sentence: unknown = sentences[i];
    if (i < prior || !row(sentence) || typeof sentence.text !== 'string') return;
    prior = i;
    const n = cue.occurrence === undefined ? 1 : cue.occurrence;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) return;
    const choices = whiteboardCueSpans(sentence.text, cue.text).map((span, k) => ({
      ...span,
      occurrence: k + 1,
    }));
    if (!choices.length) return;
    const selected = choices[n - 1];
    const group = groups.get(i) ?? [];
    const previous = group.at(-1)?.choices[0];
    if (!selected || (previous && !before(previous, selected))) repair = true;
    group.push({ cue, choices: cue.occurrence !== undefined && selected ? [selected] : choices });
    groups.set(i, group);
  }
  if (repair) for (const group of groups.values()) resolve(group);
}

// Offer the model real positions instead of asking it to count occurrences.
export function spokenWords(sentences: unknown[]) {
  return sentences.flatMap((s, index) => {
    if (
      !row(s) ||
      typeof s.text !== 'string' ||
      (typeof s.id !== 'string' && sentences.length !== 1)
    )
      return [];
    const sentence = s.text;
    return Array.from(sentence.matchAll(/[\p{L}\p{M}\p{N}_]+/gu), (m) => ({
      index,
      sentenceId: s.id,
      sentence,
      word: m[0],
      start: m.index,
      end: m.index + m[0].length,
    }));
  });
}
export function selectedCue(words: ReturnType<typeof spokenWords>, range: unknown) {
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)) return;
  const first = words[range[0] - 1],
    last = words[range[1] - 1];
  if (!first || !last || first.index !== last.index || first.start > last.start) return;
  const text = first.sentence.slice(first.start, last.end);
  const occurrence =
    whiteboardCueSpans(first.sentence, text).findIndex(
      (s) => s.start === first.start && s.end === last.end,
    ) + 1;
  if (occurrence) return { sentenceId: first.sentenceId, text, occurrence };
}

// A run of transient pointers reads already visible ink, never creates it.
// Only permute pointers within one sentence, at unambiguous spoken positions.
// Draws, reveals, shared anchors, checks and camera callbacks are barriers.
export function schedulePointers(step: Row) {
  if (!Array.isArray(step.sentences) || !Array.isArray(step.ops)) return;
  const { sentences, ops } = step;
  const pointer = (op: unknown) => {
    if (!row(op) || (op.op !== 'laser' && op.op !== 'spotlight') || !row(op.cue)) return;
    const cue = op.cue;
    if (typeof cue.text !== 'string') return;
    const owner: unknown =
      sentences.length === 1 && cue.sentenceId === undefined
        ? sentences[0]
        : sentences.find((s) => row(s) && typeof s.id === 'string' && s.id === cue.sentenceId);
    if (!row(owner) || typeof owner.text !== 'string') return;
    const spans = whiteboardCueSpans(owner.text, cue.text);
    const n = cue.occurrence ?? (spans.length === 1 ? 1 : 0);
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) return;
    const span = spans[n - 1];
    if (span) return { op, owner, ...span };
  };
  for (let i = 0; i < ops.length; ) {
    const first = pointer(ops[i]);
    if (!first) {
      i++;
      continue;
    }
    const run = [first];
    let end = i + 1;
    for (; end < ops.length; end++) {
      const item = pointer(ops[end]);
      if (!item || item.owner !== first.owner) break;
      run.push(item);
    }
    if (run.length > 1 && ops[end]?.cue !== 'same') {
      run.sort((a, b) => a.start - b.start);
      if (run.every((item, j) => !j || run[j - 1]!.end <= item.start)) {
        run.forEach((item, j) => {
          ops[i + j] = item.op;
        });
      }
    }
    i = end;
  }
}
