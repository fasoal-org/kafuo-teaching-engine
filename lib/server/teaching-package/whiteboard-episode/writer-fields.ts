import { createHash } from 'node:crypto';
import {
  normalizeEpisodePlaceholders,
  operationFields,
  blockOperationFields,
  placedOperationFields,
  type EpisodeRowKind,
} from './writer-output';

// Only the model transport accepts extra metadata. The stored program, grading,
// timing and individual correction contracts still go through strict validation.
const fields: Record<Exclude<EpisodeRowKind, 'op'>, readonly string[]> = {
  envelope: ['type', 'formatVersion', 'program', 'checks', 'scientificIssueReports'],
  program: ['episodeId', 'title', 'lang', 'steps'],
  step: ['id', 'title', 'sentences', 'say', 'ops'],
  sentence: ['id', 'parts', 'text'],
  part: ['text', 'speech', 'ops'],
  cue: ['sentenceId', 'text', 'occurrence'],
  area: ['x', 'y', 'w', 'h'],
  check: [],
  report: [],
};

// Misplaced speech, ink, answers and selectors can change what the learner sees.
// Preserve them for the existing conflict checks, even on the wrong object.
const protectedFields = new Set([
  ...Object.values(fields).flat(),
  ...Array.from(operationFields.values()).flatMap((keys) => Array.from(keys)),
  'cue',
  'delivery',
  'startMs',
  'endMs',
  'region',
  'all',
  'afterStepId',
  'think',
  'seconds',
  'item',
  'prompt',
  'labels',
  'answer',
  'equationId',
  'reviewSection',
  'sourceEvidence',
  'sourceUnitIds',
  'suspectedContent',
  'proposedCorrection',
  'explanation',
  'category',
]);

type IgnoredWriterFields = {
  count: number;
  fields: { path: string; field: string; op?: string }[];
};

export function cleanWriterFields(
  value: unknown,
  reports: boolean,
  report: (summary: IgnoredWriterFields) => void,
  /** A relational (placed) reply: a write or an equation may also carry place and role. */
  placed = false,
  blockLayout = false,
  semanticMarks = false,
  guidedBoard = false,
  boardLinks = false,
) {
  const summary: IgnoredWriterFields = { count: 0, fields: [] };
  const seen = new Set<string>();
  const vocabulary = blockLayout
    ? blockOperationFields
    : placed
      ? placedOperationFields
      : operationFields;
  const cleaned = normalizeEpisodePlaceholders(
    value,
    (row, kind, path) => {
      if (kind === 'check' || kind === 'report') return;
      const op = kind === 'op' && typeof row.op === 'string' ? row.op : undefined;
      if (semanticMarks && (op === 'mark' || op === 'laser')) return; // Preserve invalid fields for semantic validation.
      const allowed = op ? vocabulary.get(op) : undefined;
      if (kind === 'op' && !allowed) return; // Never infer the vocabulary of an unknown operation.
      for (const key of Object.keys(row)) {
        if (kind === 'op' ? allowed?.has(key) : fields[kind].includes(key)) continue;
        const emptyOps =
          kind === 'sentence' && key === 'ops' && Array.isArray(row.ops) && !row.ops.length;
        if (
          (protectedFields.has(key) ||
            (blockLayout && ['place', 'role', 'row', 'column'].includes(key)) ||
            (semanticMarks && key === 'penGestures') ||
            (guidedBoard && (key === 'guidedBoard' || key === 'guidedViewTops')) ||
            (boardLinks &&
              ['boardLinks', 'fromSpan', 'boardView', 'boardLayouts', 'boardRevision'].includes(
                key,
              ))) &&
          !emptyOps
        )
          continue;
        // Unknown containers can hold operations or answers. Do not discard them.
        if (!emptyOps && row[key] !== null && typeof row[key] === 'object') continue;
        delete row[key];
        summary.count++;
        // Keep the first path for each new field. A repeated key on every stroke
        // should not crowd out other diagnostics. Never log values or free-form keys.
        if (summary.fields.length < 16) {
          const field = createHash('sha256').update(key).digest('hex').slice(0, 16);
          const signature = (op ?? kind) + ':' + field;
          if (seen.has(signature)) continue;
          seen.add(signature);
          summary.fields.push({ path: path || '/', field, ...(op && { op }) });
        }
      }
    },
    reports,
    semanticMarks,
    boardLinks,
  );
  if (summary.count) report(summary);
  return cleaned;
}
