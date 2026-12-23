import type { WhiteboardProgram } from '@openmaic/dsl';
import { registerBoardMeasurement } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { compileGuidedBoardAuthoring } from '@/lib/server/teaching-package/whiteboard-episode/guided-board-authoring';
import {
  resolveBoardPlacement,
  type BoardPlacementContext,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import { bindEpisodeAnchors } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';

/** Hand-authored replies of the linked board, compiled by the server's own steps. */
type Row = Record<string, unknown>;

/** Half the size for each character, prose broken between words. No browser is needed. */
export async function plainMetrics(entries: { op: unknown; maxWidth?: number }[]): Promise<void> {
  for (const { op, maxWidth = Infinity } of entries) {
    const ink = op as Row & { size?: number };
    const { op: kind, size = 40 } = ink;
    if (kind === 'table') {
      const rows = ink.rows as string[][];
      const columnWidths = rows[0]!.map((_, c) =>
        Math.max(...rows.map((row) => Array.from(row[c]!).length * size * 0.5 + size), size * 2),
      );
      registerBoardMeasurement(op as never, {
        width: columnWidths.reduce((sum, width) => sum + width, 0),
        height: rows.length * size * 1.65,
        columnWidths,
      });
      continue;
    }
    if (kind !== 'equation' && kind !== 'write') continue;
    const wide = (line: string) => Array.from(line).length * size * 0.5;
    let lines = [String(ink.latex ?? '')];
    if (kind === 'write') {
      lines = String(ink.text)
        .split('\n')
        .flatMap((paragraph) =>
          paragraph.split(' ').reduce<string[]>((all, word) => {
            const joined = all.length ? all.at(-1) + ' ' + word : word;
            if (all.length && wide(joined) <= maxWidth) all[all.length - 1] = joined;
            else all.push(word);
            return all;
          }, []),
        );
      if (maxWidth < Infinity) ink.text = lines.join('\n');
    }
    const width = Math.max(...lines.map(wide));
    registerBoardMeasurement(op as never, {
      width,
      height: lines.length * size * 1.3,
      ...(kind === 'write' && {
        spans: {
          start: { left: -width, right: 0 },
          middle: { left: -width / 2, right: width / 2 },
          end: { left: 0, right: width },
        },
      }),
    });
  }
}

export const spot = (relation = 'next', target: string | null = null) => ({ relation, target });

/** One exact earlier part, in the wire form where every key is present. */
export const part = (id: string, rest: Row = {}) => ({
  id,
  text: null,
  math: null,
  occurrence: null,
  row: null,
  column: null,
  region: null,
  ...rest,
});

export const math = (id: string, latex: string, from: unknown = null, rest: Row = {}) => ({
  op: 'equation',
  id,
  latex,
  color: null,
  place: spot(),
  role: 'step',
  from,
  ...rest,
});

export const line = (id: string, text: string, from: unknown = null, rest: Row = {}) => ({
  op: 'write',
  id,
  text,
  color: null,
  underline: null,
  place: spot(),
  role: 'body',
  from,
  ...rest,
});

export const more = (target: string, latex: string, from: unknown) => ({
  op: 'extend',
  target,
  latex,
  from,
});

export const underline = (id: string, target: Row) => ({
  op: 'mark',
  id,
  style: 'underline',
  target,
  persistence: 'temporary',
});

/** One spoken sentence for each operation, each group in its own step. */
export const reply = (...steps: unknown[][]) => {
  let n = 0;
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'e',
      title: 'عنوان',
      lang: 'ar-SA',
      steps: steps.map((ops, i) => ({
        id: i ? 'step-' + i : 'step',
        title: 'خطوة',
        sentences: ops.map((op) => ({
          id: 's' + n,
          parts: [{ text: `الجملة رقم ${n++} هنا.`, ops: [op] }],
        })),
      })),
    },
  };
};

/** The reply through the same steps as a Writer answer, after its wire check. */
export async function compileReply(
  value: ReturnType<typeof reply>,
  context: Partial<BoardPlacementContext> = {},
): Promise<WhiteboardProgram> {
  const bound = bindEpisodeAnchors(JSON.stringify(value), {
    scene: 1,
    attempt: 1,
    reports: false,
    placed: true,
    blockLayout: true,
    semanticMarks: true,
    guidedBoard: true,
    boardLinks: true,
  });
  const authored = compileGuidedBoardAuthoring(bound, context.predecessorBoard, undefined, true);
  const placed = await resolveBoardPlacement(authored, {
    episodeId: 'e',
    blockLayout: true,
    semanticFigures: true,
    semanticMarks: true,
    guidedBoard: true,
    boardLinks: true,
    adaptive: true,
    ...context,
  });
  return JSON.parse(placed).program;
}
