import type { BoardGroupId } from './action.js';
import type { BoardBox } from './board-connector.js';
import type { TeachingTarget } from './board-state.js';
import type { WhiteboardOp, WhiteboardProgram } from './whiteboard-episode.js';

/** The authored cue's position on one board's ordered, delivered programs. */
export interface WhiteboardEpisodeOpPosition {
  episodeId: string;
  stepId: string;
  opIndex: number;
}

/** One live geometry sample from the renderer, in the renderer's board units. */
export interface WhiteboardEpisodeMeasuredBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface WhiteboardEpisodeGeometryObject {
  groupId?: BoardGroupId;
  box: BoardBox;
}

export interface WhiteboardEpisodeGeometry {
  op: WhiteboardOp;
  objects: ReadonlyMap<string, WhiteboardEpisodeGeometryObject>;
}

type Drawing = Exclude<Extract<WhiteboardOp, { id: string }>, {op:'mark'}>;

function rememberDrawing(drawings: Map<string, Drawing>, op: WhiteboardOp): void {
  if (op.op === 'mark') return;
  if ('id' in op) {
    const previous = drawings.get(op.id);
    // Repeated widget ops update the same widget; an omitted group leaves it unchanged.
    const groupId = op.op === 'widget' && previous?.op === 'widget' ? previous.groupId : undefined;
    drawings.set(op.id, groupId && op.groupId === undefined ? { ...op, groupId } : op);
  } else if (op.op === 'erase') {
    if ('all' in op) drawings.clear();
    if ('ids' in op) for (const id of op.ids) drawings.delete(id);
    // For a region, use the live measurement below. Current geometry cannot reconstruct
    // which objects' centres lay inside the region when an earlier erase ran.
  }
}

function boxOf({ x, y, w, h }: WhiteboardEpisodeMeasuredBox): BoardBox | null {
  if (w < 0 || h < 0 || ![x, y, w, h, x + w, y + h].every(Number.isFinite)) return null;
  return { x, y, width: w, height: h };
}

function unionOf(boxes: readonly BoardBox[]): BoardBox | null {
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const box of boxes) {
    x = Math.min(x, box.x);
    y = Math.min(y, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  const width = right - x;
  const height = bottom - y;
  return [x, y, width, height].every(Number.isFinite) ? { x, y, width, height } : null;
}

function measuredObjects(
  drawings: ReadonlyMap<string, Drawing>,
  measurements: readonly WhiteboardEpisodeMeasuredBox[],
): Map<string, WhiteboardEpisodeGeometryObject> {
  // Upstream expands a widget to measured child objects under <widget id>.<child id>.
  const widgetIds = [...drawings.values()].filter(({ op }) => op === 'widget').map(({ id }) => id);
  const measured = new Map<string, BoardBox[] | null>();
  const seen = new Set<string>();
  for (const measurement of measurements) {
    const widgets = widgetIds.filter((id) => measurement.id.startsWith(`${id}.`));
    const exact = drawings.has(measurement.id);
    if (exact && widgets.length) {
      measured.set(measurement.id, null);
      for (const id of widgets) measured.set(id, null);
      continue;
    }
    if (widgets.length > 1) {
      for (const id of widgets) measured.set(id, null);
      continue;
    }
    const id = exact ? measurement.id : widgets[0];
    if (!id || measured.get(id) === null) continue;
    const box = boxOf(measurement);
    if (!box || seen.has(measurement.id)) {
      measured.set(id, null);
      continue;
    }
    seen.add(measurement.id);
    const boxes = measured.get(id);
    if (boxes) boxes.push(box);
    else measured.set(id, [box]);
  }

  const objects = new Map<string, WhiteboardEpisodeGeometryObject>();
  for (const [id, drawing] of drawings) {
    const boxes = measured.get(id);
    const box = boxes && unionOf(boxes);
    if (box) objects.set(id, { box, ...(drawing.groupId ? { groupId: drawing.groupId } : {}) });
  }
  return objects;
}

/**
 * Bind live renderer boxes to the authored drawings available at the cue. Read the frame
 * before a reference or erase, and after a drawing or transform. A program or step later
 * than the cue never contributes an id, even if it appears in measurements.
 */
export function whiteboardEpisodeGeometryAt(
  programs: readonly WhiteboardProgram[],
  position: WhiteboardEpisodeOpPosition,
  measurements: readonly WhiteboardEpisodeMeasuredBox[],
): WhiteboardEpisodeGeometry | null {
  if (!Number.isSafeInteger(position.opIndex) || position.opIndex < 0) return null;
  const drawings = new Map<string, Drawing>();
  for (const program of programs) {
    for (const step of program.steps) {
      if (program.episodeId === position.episodeId && step.id === position.stepId) {
        const op = step.ops[position.opIndex];
        if (!op) return null;
        const limit = position.opIndex + (op.op === 'refer' || op.op === 'erase' ? 0 : 1);
        for (const entry of step.ops.slice(0, limit)) rememberDrawing(drawings, entry);
        return { op, objects: measuredObjects(drawings, measurements) };
      }
      for (const entry of step.ops) rememberDrawing(drawings, entry);
    }
    if (program.episodeId === position.episodeId) return null;
  }
  return null;
}

/** Preserve the Camera's named order and as-drawn group without partially resolving a cue. */
export function whiteboardEpisodeTeachingTarget(
  geometry: WhiteboardEpisodeGeometry,
): TeachingTarget | null {
  const { op, objects } = geometry;
  const ids =
    'id' in op ? [op.id] : op.op === 'transform' ? [op.target] : 'ids' in op ? op.ids : [];
  const elementIds = [...new Set(ids)];
  const named: WhiteboardEpisodeGeometryObject[] = [];
  for (const id of elementIds) {
    const object = objects.get(id);
    if (!object) return null;
    named.push(object);
  }
  const box = unionOf(named.map((object) => object.box));
  if (!box) return null;

  const groupId = named[0]?.groupId;
  const group =
    op.op === 'refer' && groupId && named.every((object) => object.groupId === groupId)
      ? unionOf(
          [...objects.values()]
            .filter((object) => object.groupId === groupId)
            .map(({ box }) => box),
        )
      : null;
  const first = named.length > 1 ? named[0]?.box : undefined;
  return { elementIds, box, ...(group ? { group } : {}), ...(first ? { first } : {}) };
}
