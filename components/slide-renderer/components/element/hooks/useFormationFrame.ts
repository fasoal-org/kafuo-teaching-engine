'use client';

import { useEffect, useRef, useState } from 'react';
import type { PPTElementFormation } from '@openmaic/dsl';
import { formationScheduleFrom, type FormationClock } from '@/lib/action/lecture-board-formation';
import { useCanvasStore } from '@/lib/store/canvas';

/**
 * GTP DG4-L5 (WP2, lecture board): the frame a formed element shows now, or `null` for its
 * final value. Only with `animate` (the whiteboard's screen elements) and a `formation`
 * (written by the action engine in linear play only): `frames[k]` shows at `k · partMs`,
 * then the final value. A `settle` bump (a pause, a fence, the board's end) shows the final
 * value at once, as the line-stroke animation completes on unmount (`BaseLineElement`).
 *
 * GTP V1.1 E2: a speed change rescales `partMs` while the element forms; the frames still
 * to come are then scheduled from the progress it had (`formationScheduleFrom`), so it
 * neither restarts nor jumps.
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
  // The formation's identity is its frames' content (a copied element keeps its progress).
  const key = active ? frames.join('\u0000') : '';
  const clock = useRef<{ key: string; clock: FormationClock | null }>({ key: '', clock: null });

  useEffect(() => {
    if (!active) return;
    // A new formation (other frames) starts from its first part.
    const previous = clock.current.key === key ? clock.current.clock : null;
    const next = formationScheduleFrom(previous, Date.now(), partMs as number, last);
    clock.current = { key, clock: next.clock };
    const timers = next.timers.map(([k, delayMs]) => setTimeout(() => setFrame(k), delayMs));
    return () => timers.forEach(clearTimeout);
  }, [active, key, last, partMs]);

  if (!active || settle !== settleAtMount || frame >= last) return null;
  return frames[frame] ?? null;
}
