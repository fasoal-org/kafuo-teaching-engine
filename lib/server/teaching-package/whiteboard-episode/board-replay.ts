import {
  walkWhiteboardContent,
  whiteboardBoardWidths,
  whiteboardProgramAt,
  type WhiteboardBoardTable,
  type WhiteboardBoardWindow,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import { markIds } from './pen-members';
import type { WhiteboardWriterBoardObject } from '@openmaic/generation';

/** The Writer sees authored ink. Exact measured geometry remains the runtime's authority. */
export function foldWhiteboardWriterBoard(
  board: Map<string, WhiteboardWriterBoardObject>,
  program: WhiteboardProgram,
): void {
  const center = (object: WhiteboardWriterBoardObject): [number, number] | undefined => {
    if (object.replacement || object.needsMeasurement) return undefined;
    const { drawing } = object;
    let position: [number, number] | undefined;
    if (drawing.op === 'rect' || drawing.op === 'image') {
      position = [drawing.x + drawing.w / 2, drawing.y + drawing.h / 2];
    } else if (drawing.op === 'ellipse') {
      position = [drawing.cx, drawing.cy];
    } else if (drawing.op === 'line') {
      position = [(drawing.x1 + drawing.x2) / 2, (drawing.y1 + drawing.y2) / 2];
    }
    return (
      position && [position[0] + (object.offset?.x ?? 0), position[1] + (object.offset?.y ?? 0)]
    );
  };

  const remove = (ids: Set<string>) => {
    // Connectors can depend on other earlier connectors, so this pass is ordered.
    for (const [id, object] of board) {
      const { drawing } = object;
      if (drawing.op === 'connector' && (ids.has(drawing.from) || ids.has(drawing.to))) ids.add(id);
      if (ids.has(id)) board.delete(id);
      else if (object.marks?.some((mark) => ids.has(mark.id))) {
        const { marks, ...rest } = object;
        const retained = marks.filter((mark) => !ids.has(mark.id));
        board.set(id, retained.length ? { ...rest, marks: retained } : rest);
      }
    }
  };

  for (const step of program.steps) {
    for (const op of step.ops) {
      if (op.op === 'erase') {
        if ('all' in op) board.clear();
        else if ('ids' in op) remove(new Set(op.ids));
        else {
          const { x, y, w, h } = op.region;
          const removed = new Set<string>();
          for (const [id, object] of board) {
            const at = center(object);
            if (!at) board.set(id, { ...object, needsMeasurement: true });
            else if (at[0] >= x && at[0] <= x + w && at[1] >= y && at[1] <= y + h) removed.add(id);
          }
          remove(removed);
        }
      } else if (op.op === 'transform') {
        const object = board.get(op.target);
        if (!object) continue;
        if (op.kind === 'geometric') {
          const offset = {
            x: (object.offset?.x ?? 0) + (op.dx ?? 0),
            y: (object.offset?.y ?? 0) + (op.dy ?? 0),
          };
          board.set(op.target, { ...object, offset });
        } else {
          const replacement = op.text === undefined ? { latex: op.latex! } : { text: op.text };
          const { guidedBoard: _previousProfile, ...prior } = object;
          board.set(op.target, {
            ...prior,
            replacement,
            ...(program.guidedBoard && { guidedBoard: true as const }),
          });
        }
      } else if (op.op === 'mark') {
        if (op.persistence === 'persistent')
          for (const id of new Set(markIds(op))) {
            const object = board.get(id);
            if (object) board.set(id, { ...object, marks: [...(object.marks ?? []), op] });
          }
      } else if ('id' in op) {
        const { cue: _cue, ...drawing } = op;
        const prior = board.get(op.id);
        if (!prior)
          board.set(op.id, {
            id: op.id,
            episodeId: program.episodeId,
            drawing,
            ...(program.guidedBoard && { guidedBoard: true as const }),
          });
        else if (
          drawing.op === 'widget' &&
          prior.drawing.op === 'widget' &&
          drawing.kind === prior.drawing.kind
        ) {
          board.set(op.id, {
            ...prior,
            drawing: {
              ...prior.drawing,
              ...drawing,
              params: { ...prior.drawing.params, ...drawing.params },
            },
          });
        }
      }
    }
  }
}

/** The same earlier ink on another board width, or nothing when part of it has no place there. */
export function writerBoardAt(
  programs: readonly WhiteboardProgram[],
  keep: (id: string) => boolean = () => true,
) {
  const at = (width: number): WhiteboardWriterBoardObject[] | undefined => {
    if (programs.some((program) => !whiteboardBoardWidths(program).includes(width)))
      return undefined;
    const board = new Map<string, WhiteboardWriterBoardObject>();
    for (const program of programs)
      foldWhiteboardWriterBoard(board, whiteboardProgramAt(program, width));
    return [...board.values()].filter(({ id }) => keep(id));
  };
  // The Writer is told nothing of these: they are only where wide work moves on that board.
  return Object.assign(at, { rooms: (width: number) => boardRooms(programs, width) });
}

export interface BoardRooms {
  readonly windows: readonly WhiteboardBoardWindow[];
  readonly tables: readonly WhiteboardBoardTable[];
}

/** The rooms of the earlier ink on one width, for the content that each object has now. */
function boardRooms(programs: readonly WhiteboardProgram[], width: number): BoardRooms {
  const windows = new Map<string, WhiteboardBoardWindow>();
  const tables = new Map<string, WhiteboardBoardTable>();
  for (const program of programs) {
    const { steps, boardView } = whiteboardProgramAt(program, width);
    walkWhiteboardContent(steps, ({ id, version }) => {
      const own = boardView?.windows?.find((item) => item.id === id && item.version === version);
      if (own) windows.set(id, own);
      else windows.delete(id);
    });
    for (const table of boardView?.tables ?? []) tables.set(table.id, table);
  }
  return { windows: [...windows.values()], tables: [...tables.values()] };
}
