import type { AppScene } from '@/lib/types/stage';

/** Use a single runtime for the ordered programs of a saved Stage. */
export async function whiteboardRuntimeDocumentForScenes(scenes: readonly AppScene[]) {
  const rtlLayout = scenes.some(
    ({ content }) =>
      content?.type === 'whiteboard-episode' && /^ar(?:-|$)/i.test(content.program?.lang ?? ''),
  );
  const ops = scenes.flatMap(({ content }) =>
    content?.type === 'whiteboard-episode'
      ? (content.program?.steps.flatMap((step) => step.ops) ?? [])
      : [],
  );
  const { getRuntimeDocument } =
    await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
  if (
    ops.some((op) =>
      op.op === 'image' ? op.crop : (op.op === 'spotlight' || op.op === 'laser') && op.focus,
    )
  )
    return getRuntimeDocument('native-regions', rtlLayout);
  if (
    scenes.some(({ actions }) =>
      actions?.some(
        (action) => action.type === 'activity' && action.whiteboardWidgetInput !== undefined,
      ),
    )
  )
    return getRuntimeDocument('native-widget-input', rtlLayout);
  if (ops.some(({ op }) => op === 'image')) return getRuntimeDocument('native-rasters', rtlLayout);
  if (ops.some(({ op }) => op === 'spotlight' || op === 'laser'))
    return getRuntimeDocument('native-effects', rtlLayout);
  return getRuntimeDocument('default', rtlLayout);
}
