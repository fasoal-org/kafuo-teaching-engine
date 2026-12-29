/** The table of a proof exercise whose reasons the learner completes. */
export interface ProofScaffold {
  /** Everything printed before the table. */
  stem: string;
  title: string;
  columns: readonly [statements: string, reasons: string];
  rows: { label: string; statement: string }[];
}

const TITLE = 'البرهان:';
const HEADER = 'العبارات | المبررات';
const ROW = /^\(([a-z])\) (\S.*) \| ؟$/u;

/**
 * Read exactly what `math-proof-scaffold.ts` writes: its header, then lettered rows in order
 * that each end with an empty reason. Any other text is no table. A bar inside a statement
 * (an absolute value) stays in it, because only the row's last bar opens the reason.
 * The Flutter client has the same reading (`quiz_proof_scaffold.dart`).
 */
export function readProofScaffold(text: string): ProofScaffold | null {
  const lines = text.split('\n');
  const at = lines.indexOf(HEADER);
  if (at < 2 || lines[at - 1] !== TITLE || lines.lastIndexOf(HEADER) !== at) return null;
  const stem = lines.slice(0, at - 1).join('\n');
  const rows = lines.slice(at + 1).flatMap((line, i) => {
    const [, label, statement] = ROW.exec(line) ?? [];
    return statement && label === String.fromCharCode(97 + i) ? [{ label, statement }] : [];
  });
  if (!stem.trim() || rows.length < 2 || rows.length !== lines.length - at - 1) return null;
  return { stem, title: TITLE, columns: ['العبارات', 'المبررات'], rows };
}

/** The same text with every printed piece passed through `show`. Null when one piece has none. */
export function mapProofScaffold(
  { stem, rows }: ProofScaffold,
  show: (piece: string) => string | null,
): string | null {
  const shownStem = show(stem);
  if (shownStem === null) return null;
  const lines = [shownStem, TITLE, HEADER];
  for (const { label, statement } of rows) {
    const shown = show(statement);
    if (shown === null) return null;
    lines.push(`(${label}) ${shown} | ؟`);
  }
  return lines.join('\n');
}
