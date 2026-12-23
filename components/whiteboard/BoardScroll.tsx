'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import {
  WHITEBOARD_EPISODE_VIEW_HEIGHT,
  type WhiteboardEpisodeViewState,
} from '@/lib/whiteboard/whiteboard-episode-camera';

/** Where a sideways movement began: from the corner of the window, and the board shown there. */
export interface BoardSlideStart {
  readonly x: number;
  readonly y: number;
  readonly top: number;
}
type BoardSlide = (from: BoardSlideStart, dx: number) => void;

/** Adds sideways movement up and reports it once a frame. */
function useBoardSlide(onSlide: BoardSlide | undefined): BoardSlide {
  const latest = useRef(onSlide);
  const moved = useRef<{ from: BoardSlideStart; dx: number } | null>(null);
  const frame = useRef<number | null>(null);
  useEffect(() => {
    latest.current = onSlide;
  });
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );
  return (from, dx) => {
    if (!dx) return;
    const before = moved.current?.from === from ? moved.current.dx : 0;
    moved.current = { from, dx: before + dx };
    frame.current ??= requestAnimationFrame(() => {
      const now = moved.current;
      frame.current = moved.current = null;
      if (now?.dx) latest.current?.(now.from, now.dx);
    });
  };
}

export function BoardScroll({
  view,
  interactive,
  pan,
  label,
  explore,
  viewHeight = WHITEBOARD_EPISODE_VIEW_HEIGHT,
  onTap,
  onSlide,
}: {
  view: WhiteboardEpisodeViewState;
  interactive: boolean;
  pan?: (dx: number) => void;
  label: string;
  explore: (top: number) => void;
  /** The board units one window shows. */
  viewHeight?: number;
  /** A press that did not drag, from the corner of the window. */
  onTap?: (point: { x: number; y: number }) => void;
  /**
   * Sideways movement in screen pixels, at most once a frame. More than 0 shows what is
   * further right. With it a drag goes one way only: sideways, or along the board.
   */
  onSlide?: BoardSlide;
}): ReactNode {
  const drag = useRef<{
    x: number;
    y: number;
    top: number;
    /** Undefined until the way is chosen, null along the board. */
    slide?: BoardSlideStart | null;
  } | null>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const wheel = useRef<{ time: number; top: number } | null>(null);
  const swipe = useRef<{ time: number; x: number; y: number; from?: BoardSlideStart } | null>(null);
  const clamp = (n: number) => Math.min(view.maxTop, Math.max(0, n));
  const slide = useBoardSlide(onSlide);
  const startAt = (element: Element, x: number, y: number, boardTop: number): BoardSlideStart => {
    const { left, top } = element.getBoundingClientRect();
    return { x: x - left, y: y - top, top: boardTop };
  };
  const surface = useRef<HTMLDivElement>(null);
  const slides = onSlide !== undefined;
  // A sideways swipe must not also take the browser back a page. React cannot prevent that.
  useEffect(() => {
    const element = surface.current;
    if (!slides || !element) return;
    const stay = (e: WheelEvent) => {
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) e.preventDefault();
    };
    element.addEventListener('wheel', stay, { passive: false });
    return () => element.removeEventListener('wheel', stay);
  }, [slides, interactive]);
  return (
    <>
      {!interactive && (
        <div
          ref={surface}
          aria-hidden="true"
          className={
            pan
              ? 'absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing'
              : onSlide
                ? 'absolute inset-0 touch-none select-none'
                : 'absolute inset-0 touch-pan-x select-none'
          }
          onWheel={(e) => {
            if (e.ctrlKey) return;
            if (onSlide) {
              // One swipe is many events, so they decide its way together.
              const last = swipe.current;
              const turn = last && e.timeStamp - last.time < 160 ? last : { time: 0, x: 0, y: 0 };
              turn.time = e.timeStamp;
              turn.x += Math.abs(e.deltaX);
              turn.y += Math.abs(e.deltaY);
              swipe.current = turn;
              if (turn.x > turn.y) {
                turn.from ??= startAt(e.currentTarget, e.clientX, e.clientY, view.top);
                const { clientWidth } = e.currentTarget;
                slide(
                  turn.from,
                  e.deltaX * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? clientWidth : 1),
                );
                return;
              }
              turn.from = undefined;
            }
            if (e.deltaX) pan?.(e.deltaX);
            if (!e.deltaY) return;
            const prev = wheel.current;
            const base = prev && e.timeStamp - prev.time < 160 ? prev.top : view.top;
            const delta =
              e.deltaY *
              (e.deltaMode === 1
                ? 32
                : e.deltaMode === 2
                  ? viewHeight
                  : viewHeight / e.currentTarget.clientHeight);
            const top = clamp(base + delta);
            wheel.current = { top, time: e.timeStamp };
            if (top !== base) explore(top);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            drag.current = { top: view.top, y: e.clientY, x: e.clientX };
            press.current = { x: e.clientX, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const start = press.current;
            if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6)
              press.current = null;
            if (onSlide) {
              // Chosen once, by the same distance that makes it no tap any more.
              if (press.current) return;
              const { x, y, top } = drag.current;
              if (drag.current.slide === undefined)
                drag.current.slide =
                  Math.abs(e.clientX - x) > Math.abs(e.clientY - y)
                    ? startAt(e.currentTarget, x, y, top)
                    : null;
              if (drag.current.slide) {
                slide(drag.current.slide, x - e.clientX);
                drag.current.x = e.clientX;
                return;
              }
            }
            pan?.(drag.current.x - e.clientX);
            drag.current.x = e.clientX;
            const distance = drag.current.y - e.clientY;
            if (view.maxTop > 0 && Math.abs(distance) > 3)
              explore(
                clamp(drag.current.top + (distance * viewHeight) / e.currentTarget.clientHeight),
              );
          }}
          onPointerUp={(e) => {
            const start = press.current;
            press.current = null;
            if (!start || !onTap) return;
            const { left, top } = e.currentTarget.getBoundingClientRect();
            onTap({ x: start.x - left, y: start.y - top });
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            press.current = null;
          }}
        />
      )}
      {/* A measured board starts a little below zero. That is no page to scroll to. */}
      {view.maxTop > (onTap ? 24 : 0) && (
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
