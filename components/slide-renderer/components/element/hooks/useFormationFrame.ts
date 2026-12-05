'use client';

import { useEffect, useState } from 'react';
import type { PPTElementFormation } from '@openmaic/dsl';
import { useCanvasStore } from '@/lib/store/canvas';

/**
 * GTP DG4-L5 (WP2, lecture board): the frame a formed element shows now, or `null` for its
 * final value. Only with `animate` (the whiteboard's screen elements) and a `formation`
 * (written by the action engine in linear play only): `frames[k]` shows at `k · partMs`,
 * then the final value. A `settle` bump (a pause, a fence, the board's end) shows the final
 * value at once, as the line-stroke animation completes on unmount (`BaseLineElement`).
 */
export function useFormationFrame(
  formation: PPTElementFormation | undefined,
  animate: boolean | undefined,
): string | null {
  const frames = animate === true && Array.isArray(formation?.frames) ? formation.frames : null;
  const partMs = formation?.partMs;
  const active =
    frames !== null &&
    frames.length > 1 &&
    typeof partMs === 'number' &&
    Number.isFinite(partMs) &&
    partMs > 0;
  const last = active ? frames.length - 1 : 0;
  const settle = useCanvasStore((state) => (active ? (state.lectureBoard?.settle ?? 0) : 0));
  const [settleAtMount] = useState(settle);
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (!active) return;
    const timers = Array.from({ length: last }, (_, k) =>
      setTimeout(() => setFrame(k + 1), (k + 1) * (partMs as number)),
    );
    return () => timers.forEach(clearTimeout);
  }, [active, last, partMs]);

  if (!active || settle !== settleAtMount || frame >= last) return null;
  return frames[frame] ?? null;
}
