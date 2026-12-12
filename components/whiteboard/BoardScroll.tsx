'use client';

import { useRef } from 'react';
import {
  WHITEBOARD_EPISODE_VIEW_HEIGHT,
  type WhiteboardEpisodeViewState,
} from '@/lib/whiteboard/whiteboard-episode-camera';

export function BoardScroll({
  view,
  interactive,
  label,
  explore,
}: {
  view: WhiteboardEpisodeViewState;
  interactive: boolean;
  label: string;
  explore: (top: number) => void;
}) {
  const drag = useRef<{ y: number; top: number } | null>(null);
  const wheel = useRef<{ time: number; top: number } | null>(null);
  const clamp = (n: number) => Math.min(view.maxTop, Math.max(0, n));
  return (
    <>
      {!interactive && (
        <div
          aria-hidden="true"
          className="absolute inset-0 touch-pan-x select-none"
          onWheel={(e) => {
            if (e.ctrlKey || !e.deltaY) return;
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
            drag.current = { top: view.top, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const distance = drag.current.y - e.clientY;
            if (Math.abs(distance) > 3)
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
    </>
  );
}
