import type { AppScene } from '@/lib/types/stage';

/** Use a single runtime for the ordered programs of a saved Stage. */
export async function whiteboardRuntimeDocumentForScenes(scenes: readonly AppScene[]) {
  const ops = scenes.flatMap(({ content }) =>
    content?.type === 'whiteboard-episode'
      ? (content.program?.steps.flatMap((step) => step.ops) ?? [])
      : [],
  );
  const { getRuntimeDocument } =
    await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
  if (scenes.some(({ actions }) => actions?.some((action) =>
    action.type === 'activity' && action.whiteboardWidgetInput !== undefined)))
    return getRuntimeDocument('native-widget-input');
  if (ops.some(({ op }) => op === 'image')) return getRuntimeDocument('native-rasters');
  if (ops.some(({ op }) => op === 'spotlight' || op === 'laser'))
    return getRuntimeDocument('native-effects');
  return getRuntimeDocument();
}
