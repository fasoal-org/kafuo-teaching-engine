import type { AppScene } from '@/lib/types/stage';

/** Use a single runtime for the ordered programs of a saved Stage. */
export async function whiteboardRuntimeDocumentForScenes(scenes: readonly AppScene[]) {
  const usesEffects = scenes.some(
    (scene) =>
      scene.content?.type === 'whiteboard-episode' &&
      scene.content.program?.steps.some((step) =>
        step.ops.some(({ op }) => op === 'spotlight' || op === 'laser'),
      ),
  );
  const { getRuntimeDocument } =
    await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
  return usesEffects ? getRuntimeDocument('native-effects') : getRuntimeDocument();
}
