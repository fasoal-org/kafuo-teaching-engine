import {
  liveWhiteboardVersion,
  walkWhiteboardContent,
  whiteboardTargetIds,
  type WhiteboardBoardLink,
  type WhiteboardMarkTarget,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import { WhiteboardWriterError } from '@openmaic/generation';

/** The operations that write new content, by name. `connector.from` is another field. */
export const BOARD_SOURCE_OPERATIONS: ReadonlySet<string> = new Set([
  'write',
  'equation',
  'cell',
  'extend',
  'transform',
]);

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The writer's `from` on its way to the stored links.
 *
 * On the wire, every operation that writes new content names its exact earlier sources or
 * null. This module checks that field on the reply as written, before anything is repaired
 * or lowered, and stores the resolved result beside the steps. A stored operation never
 * carries `from`.
 */
export const LINK_REASONS = {
  missing: 'New written content needs the key from, with null when it has no earlier source',
  shape: 'from must be null or a nonempty list of exact earlier selectors',
  field: 'Only new written content can name its earlier sources',
  source: 'A source must identify one visible earlier object or one exact occurrence in it',
  trusted: 'Only the trusted placement step may store board links',
} as const;

export function rejectLink(path: string, reason: keyof typeof LINK_REASONS): never {
  throw new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', path, LINK_REASONS[reason]);
}

export function isLinkRejection(error: unknown): boolean {
  return (
    error instanceof WhiteboardWriterError &&
    ((Object.values(LINK_REASONS) as string[]).includes(error.message) ||
      error.path === '/program/boardLinks')
  );
}

/** The appended range of a lowered `extend`. Written by the server only. */
export const LINK_SPAN = 'fromSpan';

const writesContent = (row: Row) =>
  typeof row.op === 'string' &&
  BOARD_SOURCE_OPERATIONS.has(row.op) &&
  !(row.op === 'transform' && row.kind === 'geometric');

/** The earlier work one row names. A connector end is a different field with the same name. */
export function rowSources(row: Row): WhiteboardMarkTarget[] {
  return writesContent(row) && Array.isArray(row.from) ? (row.from as WhiteboardMarkTarget[]) : [];
}

/** Check one authored row of a linked reply. Presence is read before any default exists. */
export function checkAuthoredSources(row: Row, path: string): void {
  if (LINK_SPAN in row) rejectLink(path, 'trusted');
  if (!writesContent(row)) {
    if ('from' in row && row.op !== 'connector') rejectLink(path + '/from', 'field');
    return;
  }
  if (!Object.hasOwn(row, 'from')) rejectLink(path + '/from', 'missing');
  if (row.from === null) return;
  if (!Array.isArray(row.from) || !row.from.length) rejectLink(path + '/from', 'shape');
  (row.from as unknown[]).forEach((source, i) => {
    const at = path + '/from/' + i;
    if (!record(source) || typeof source.id !== 'string' || !source.id.trim())
      rejectLink(at, 'shape');
    const keys = ['id', 'text', 'math', 'occurrence', 'row', 'column', 'region'];
    if (Object.keys(source as Row).some((key) => !keys.includes(key))) rejectLink(at, 'trusted');
  });
}

/**
 * Move every resolved `from` of a compiled program into its stored links. Call it once, in
 * the final paint order, after the pen compiler has resolved and checked the selectors.
 */
export function storeBoardLinks(program: Row): void {
  const steps = program.steps as { ops: (WhiteboardOp & Row)[] }[];
  const links: WhiteboardBoardLink[] = [];
  walkWhiteboardContent(steps, ({ id, version, op }, live) => {
    const row = op as unknown as Row;
    const sources = rowSources(row);
    if (!sources.length) return;
    const span = row[LINK_SPAN] as WhiteboardBoardLink['span'] | undefined;
    links.push({
      id,
      version,
      ...(span && { span }),
      sources: sources.map((target) => ({
        // A part that was unique here can repeat after a later addition. Its place from the
        // start of the text stays the same, so the stored reference always names it.
        target:
          target.occurrence === undefined && (target.text ?? target.math) !== undefined
            ? { ...target, occurrence: 1 }
            : target,
        versions: whiteboardTargetIds(target).map(
          // The pen compiler accepted only live objects, so a version is always known.
          (member) => liveWhiteboardVersion(live, member)!,
        ),
      })),
    });
  });
  for (const { ops } of steps)
    for (const row of ops) {
      if (writesContent(row)) delete row.from;
      delete row[LINK_SPAN];
    }
  program.boardLinks = { v: 1, links } satisfies WhiteboardProgram['boardLinks'];
}
