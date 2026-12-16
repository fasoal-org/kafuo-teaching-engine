import type { SceneOutline } from '@/lib/types/generation';

/** Keep the teaching request when a figure is removed. Never substitute a
 * different image. At dispatch only the episode's approved serving refs work. */
export function resolveBoardFigureReferences(
  outline: SceneOutline,
  assets?: ReadonlyMap<string, string>,
): SceneOutline {
  if (outline.type !== 'whiteboard-episode') return outline;
  const selected = new Set(outline.sourceFigureIds ?? []);
  const resolve = (text: string) =>
    text.replace(/(?<![\w/-])src-\d+(?![\w-])/g, (id) => {
      const ref = selected.has(id) ? (assets ? assets.get(id) : id) : undefined;
      if (ref) return ref;
      return /[\u0600-\u06ff]/.test(text)
        ? 'معطيات النص فقط (ارسم ما يدعمه النص دون استخدام صورة أو تخمين تفاصيل)'
        : 'the supplied text only (draw only supported details without using an image)';
    });
  return {
    ...outline,
    description: resolve(outline.description),
    keyPoints: outline.keyPoints.map(resolve),
    ...(outline.teachingObjective && { teachingObjective: resolve(outline.teachingObjective) }),
    ...(outline.boardNeeds && { boardNeeds: outline.boardNeeds.map(resolve) }),
    ...(outline.cameraNeeds && { cameraNeeds: outline.cameraNeeds.map(resolve) }),
    ...(outline.narrationBeats && { narrationBeats: outline.narrationBeats.map(resolve) }),
    ...(outline.narrationPoints && { narrationPoints: outline.narrationPoints.map(resolve) }),
    ...(outline.transition && { transition: resolve(outline.transition) }),
  };
}
