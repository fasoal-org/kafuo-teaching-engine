import type { AppScene } from '@/lib/types/stage';

import { WHITEBOARD_RASTER_LIMITS } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

/** Use a single runtime for the ordered programs of a saved Stage. */
export async function whiteboardRuntimeDocumentForScenes(scenes: readonly AppScene[]) {
  const rtlLayout = scenes.some(
    ({ content }) =>
      content?.type === 'whiteboard-episode' && /^ar(?:-|$)/i.test(content.program?.lang ?? ''),
  );
  const ops = scenes.flatMap(({ content }) =>
    content?.type === 'whiteboard-episode'
      ? (content.program?.steps?.flatMap((step) => step.ops) ?? [])
      : [],
  );
  const stepInk = ops.some(({ op }) => op === 'transform' || op === 'widget');
  const ordered = scenes
    .filter((s) => s.content?.type === 'whiteboard-episode')
    .sort((a, b) => a.order - b.order);
  const longHistory =
    ordered
      .slice(0, -1)
      .reduce(
        (count, { content }) =>
          count +
          (content.type === 'whiteboard-episode'
            ? new Set(
                (content.program?.steps ?? []).flatMap((step) =>
                  step.ops.flatMap((op) => (op.op === 'image' ? [op.src] : [])),
                ),
              ).size
            : 0),
        0,
      ) > WHITEBOARD_RASTER_LIMITS.predecessors.count;
  const { getRuntimeDocument } =
    await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
  const linked = ordered.flatMap(({ content }) =>
    content.type === 'whiteboard-episode' &&
    (content.program.boardLinks || content.program.boardView)
      ? [content.program]
      : [],
  );
  if (linked.length)
    return getRuntimeDocument(
      linked.some((program) => program.boardRevision === 2) ? 'linked-board-2' : 'linked-board',
      rtlLayout,
      longHistory,
      stepInk,
    );
  if (ordered.some((s) => s.content.type === 'whiteboard-episode' && s.content.program.guidedBoard))
    return getRuntimeDocument('guided-board', rtlLayout, longHistory, stepInk);
  if (
    ordered.some((s) => s.content.type === 'whiteboard-episode' && s.content.program.penGestures) ||
    ops.some((op) => op.op === 'mark' || (op.op === 'laser' && op.part))
  )
    return getRuntimeDocument('semantic-marks', rtlLayout, longHistory, stepInk);
  if (
    ops.some((op) =>
      op.op === 'image' ? op.crop : (op.op === 'spotlight' || op.op === 'laser') && op.focus,
    )
  )
    return getRuntimeDocument('native-regions', rtlLayout, longHistory, stepInk);
  if (
    scenes.some(({ actions }) =>
      actions?.some(
        (action) => action.type === 'activity' && action.whiteboardWidgetInput !== undefined,
      ),
    )
  )
    return getRuntimeDocument('native-widget-input', rtlLayout, longHistory, stepInk);
  if (ops.some(({ op }) => op === 'image'))
    return getRuntimeDocument('native-rasters', rtlLayout, longHistory, stepInk);
  if (ops.some(({ op }) => op === 'spotlight' || op === 'laser'))
    return getRuntimeDocument('native-effects', rtlLayout, false, stepInk);
  return getRuntimeDocument('default', rtlLayout, false, stepInk);
}
