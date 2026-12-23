import type { Scene } from '@/lib/types/stage';

// The scroll container is always LTR. For Arabic teaching start at the
// physical right edge, regardless of the surrounding controls' locale.
export function boardZoomOffset(language: string, scrollWidth: number, clientWidth: number) {
  const overflow = Math.max(0, scrollWidth - clientWidth);
  return /^ar(?:-|$)/i.test(language) ? overflow : overflow / 2;
}

export function lessonTiming(scenes: readonly Scene[], index: number) {
  let before = 0,
    total = 0;
  for (const [i, scene] of scenes.entries()) {
    if (scene.type !== 'whiteboard-episode') continue;
    const clips = (scene.actions ?? []).filter((action) => action.type === 'speech');
    if (!clips.length) return;
    for (const clip of clips) {
      const ms = clip.audioProvenance?.measuredDurationMs;
      if (!ms || !Number.isFinite(ms) || ms < 0) return;
      total += ms;
      if (i < index) before += ms;
    }
  }
  return total > 0 ? { before, total } : undefined;
}
export function lessonTime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
export interface LessonFlow {
  timing?: ReturnType<typeof lessonTiming>;
  reviewing: boolean;
  auto: boolean;
  setAuto: (value: boolean) => void;
  setRate: (value: number) => void;
  consumeStart: () => boolean;
  onEnded: () => void;
  /** Controls the lesson page owns and a measured board shows in its own bar. */
  chrome?: {
    readonly captions: boolean;
    readonly toggleCaptions: () => void;
    readonly muted: boolean;
    readonly toggleMuted: () => void;
    /** Where the header leaves room for the parts of the lesson. */
    readonly partsSlot: HTMLElement | null;
    /** Where the header leaves room for starting the lesson again. */
    readonly restartSlot: HTMLElement | null;
  };
}
