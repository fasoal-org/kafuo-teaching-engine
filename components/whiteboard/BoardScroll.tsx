'use client';

import { useRef } from 'react';
import {
  WHITEBOARD_EPISODE_VIEW_HEIGHT,
  type WhiteboardEpisodeViewState,
} from '@/lib/whiteboard/whiteboard-episode-camera';

export function BoardScroll({
  view,
  interactive,
  pan,
  label,
  explore,
}: {
  view: WhiteboardEpisodeViewState;
  interactive: boolean;
  pan?: (dx: number) => void;
  label: string;
  explore: (top: number) => void;
}) {
  const drag = useRef<{ x: number; y: number; top: number } | null>(null);
  const wheel = useRef<{ time: number; top: number } | null>(null);
  const clamp = (n: number) => Math.min(view.maxTop, Math.max(0, n));
  return (
    <>
      {!interactive && (
        <div
          aria-hidden="true"
          className={
            pan
              ? 'absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing'
              : 'absolute inset-0 touch-pan-x select-none'
          }
          onWheel={(e) => {
            if (e.ctrlKey) return;
            if (e.deltaX) pan?.(e.deltaX);
            if (!e.deltaY) return;
            const prev = wheel.current;
            const base = prev && e.timeStamp - prev.time < 160 ? prev.top : view.top;
            const delta =
              e.deltaY *
              (e.deltaMode === 1
                ? 32
                : e.deltaMode === 2
                  ? WHITEBOARD_EPISODE_VIEW_HEIGHT
                  : WHITEBOARD_EPISODE_VIEW_HEIGHT / e.currentTarget.clientHeight);
            const top = clamp(base + delta);
            wheel.current = { top, time: e.timeStamp };
            if (top !== base) explore(top);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            drag.current = { top: view.top, y: e.clientY, x: e.clientX };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            pan?.(drag.current.x - e.clientX);
            drag.current.x = e.clientX;
            const distance = drag.current.y - e.clientY;
            if (view.maxTop > 0 && Math.abs(distance) > 3)
              explore(
                clamp(
                  drag.current.top +
                    (distance * WHITEBOARD_EPISODE_VIEW_HEIGHT) / e.currentTarget.clientHeight,
                ),
              );
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        />
      )}
      {view.maxTop > 0 && (
        <input
          type="range"
          dir="ltr"
          aria-label={label}
          min={0}
          max={view.maxTop}
          value={clamp(view.top)}
          step={1}
          onChange={(e) => explore(e.currentTarget.valueAsNumber)}
          className="absolute end-1 top-[6%] h-[88%] w-4 cursor-pointer accent-teal-700 [writing-mode:vertical-lr]"
        />
      )}
    </>
  );
}
