import katex from 'katex';
import { whiteboardInlineMathRuns } from '@openmaic/dsl';
import { WhiteboardWriterError, type WhiteboardWriterOptions } from '@openmaic/generation';
import { checkAuthoredSources, LINK_SPAN, rejectLink } from './board-links';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

export const GUIDED_REASONS = {
  marker: 'Only the trusted placement step may enable guided board',
  extend: 'Extend needs an exact nonempty TeX suffix and a previously visible equation',
  inline: 'Inline math needs balanced delimiters and valid KaTeX content',
} as const;

export function isGuidedAuthoringRejection(error: unknown): boolean {
  return (
    error instanceof WhiteboardWriterError &&
    ((Object.values(GUIDED_REASONS) as string[]).includes(error.message) ||
      error.path === '/program/guidedBoard' ||
      error.message === 'inline math delimiters must be balanced and nonempty')
  );
}

function reject(path: string, reason: keyof typeof GUIDED_REASONS): never {
  throw new WhiteboardWriterError(
    'WHITEBOARD_WRITER_INVALID_PROGRAM',
    path,
    GUIDED_REASONS[reason],
  );
}

function validLatex(latex: string) {
  try {
    katex.renderToString(latex, {
      output: 'mathml',
      strict: (code) => (code === 'unicodeTextInMathMode' ? 'ignore' : 'warn'),
      trust: false,
      throwOnError: true,
      maxExpand: 1000,
      maxSize: 50,
    });
    return true;
  } catch {
    return false;
  }
}

/** Preserve the existing numeral/notation normalization separately for prose and inline math. */
export function normalizeGuidedWriteText(
  value: string,
  prose: (text: string) => string,
  math: (latex: string) => string,
): string {
  const runs = whiteboardInlineMathRuns(value);
  if (!runs) return value; // The author contract rejects malformed delimiters before placement.
  return runs
    .map((run) => (run.kind === 'text' ? prose(run.value) : '\\(' + math(run.value) + '\\)'))
    .join('');
}

/** Compile model-only extensions in authored operation order. Preserve each existing cue. */
export function compileGuidedBoardAuthoring(
  raw: string,
  predecessorBoard: WhiteboardWriterOptions['predecessorBoard'] = [],
  normalizeLatex: (latex: string) => string = (latex) => latex,
  linked = false,
): string {
  let root: unknown;
  try {
    const fenced = /^```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n```$/.exec(raw.trim());
    root = JSON.parse(fenced?.[1] ?? raw);
  } catch {
    return raw; // Existing strict parser owns malformed JSON.
  }
  if (!record(root) || !record(root.program) || !Array.isArray(root.program.steps)) return raw;
  if ('guidedBoard' in root.program) reject('/program/guidedBoard', 'marker');
  if ('guidedViewTops' in root.program) reject('/program/guidedViewTops', 'marker');
  if ('boardLinks' in root.program) rejectLink('/program/boardLinks', 'trusted');
  for (const key of ['boardView', 'boardLayouts', 'boardRevision'])
    if (key in root.program) rejectLink('/program/' + key, 'trusted');
  const live = new Map<string, string>();
  const visible = new Set<string>();
  for (const prior of predecessorBoard) {
    if (prior.needsMeasurement || !prior.drawing) continue;
    visible.add(prior.id);
    const drawing = prior.drawing;
    if (prior.replacement && 'latex' in prior.replacement)
      live.set(prior.id, prior.replacement.latex);
    else if (!prior.replacement && drawing?.op === 'equation') live.set(prior.id, drawing.latex);
  }
  const validateInline = (row: Row, path: string) => {
    if (typeof row.text !== 'string') return;
    const runs = whiteboardInlineMathRuns(row.text);
    if (!runs || runs.some((run) => run.kind === 'math' && !validLatex(normalizeLatex(run.value))))
      reject(path + '/text', 'inline');
  };
  for (const [si, step] of root.program.steps.entries()) {
    if (!record(step) || !Array.isArray(step.ops)) continue;
    for (const [oi, row] of step.ops.entries()) {
      if (!record(row)) continue;
      const path = '/program/steps/' + si + '/ops/' + oi;
      if (linked) {
        checkAuthoredSources(row, path);
        // A stored range counts characters of the displayed equation, so every version of
        // it is in that form before the next part is appended.
        if (['equation', 'transform'].includes(String(row.op)) && nonempty(row.latex))
          row.latex = normalizeLatex(row.latex);
      }
      if (row.op === 'extend') {
        const keys = ['op', 'target', 'latex', 'cue', ...(linked ? ['from'] : [])];
        if (
          Object.keys(row).some((key) => !keys.includes(key)) ||
          !nonempty(row.target) ||
          !nonempty(row.latex) ||
          !record(row.cue)
        )
          reject(path, 'extend');
        const prefix = live.get(row.target);
        if (prefix === undefined || !validLatex(normalizeLatex(prefix))) reject(path, 'extend');
        const accumulated = prefix + row.latex;
        // The normalized displayed equation must still be a genuine extension.
        const old = normalizeLatex(prefix);
        const next = normalizeLatex(accumulated);
        if (!next.startsWith(old) || next.length <= old.length || !validLatex(next))
          reject(path, 'extend');
        step.ops[oi] = {
          op: 'transform',
          kind: 'representation',
          target: row.target,
          latex: linked ? next : accumulated,
          cue: row.cue,
          // Only the appended part is new: keep its own range with its sources. The range
          // is read on the displayed equation, the form every later reader sees.
          ...(linked && {
            from: row.from,
            ...(row.from !== null && { [LINK_SPAN]: { start: old.length, end: next.length } }),
          }),
        };
        live.set(row.target, accumulated);
      } else if (row.op === 'erase') {
        if (Array.isArray(row.ids))
          row.ids.forEach((id) => {
            if (typeof id === 'string') {
              live.delete(id);
              visible.delete(id);
            }
          });
        else {
          live.clear();
          visible.clear();
        } // A region erasure cannot establish a uniquely visible target.
      } else if (row.op === 'transform' && nonempty(row.target) && row.kind !== 'geometric') {
        if (visible.has(row.target) && nonempty(row.latex)) live.set(row.target, row.latex);
        else live.delete(row.target);
        validateInline(row, path);
      } else if (nonempty(row.id)) {
        if (row.op === 'write') validateInline(row, path);
        if (row.op === 'equation' && nonempty(row.latex) && !visible.has(row.id))
          live.set(row.id, row.latex);
        else live.delete(row.id);
        visible.add(row.id);
      }
    }
  }
  return JSON.stringify(root);
}
