'use client';

/**
 * GTP DG4-WP3 T2/T3 (FR-WB03/04/05): the lecture-owned overlay. It draws, on top of the
 * playback canvas and never inside the slide:
 * - the subpart `target` of a live spotlight (a highlight ring, in the style of the
 *   existing `HighlightOverlay`) or laser (the pointer dot, at the subpart's centre);
 * - the scene's `annotate` marks (underline, circle, box, label).
 *
 * Positions come from DOM measurement of the rendered element (`screen-element-<id>`), as
 * `SpotlightOverlay` does, so it works on both playback canvases without knowing their
 * scale. A text target is located with a DOM Range over the element's text nodes using the
 * same normalization as the server validator (`lib/choreography/visual-targets.ts`); a
 * target that does not resolve marks the whole element (never another element).
 *
 * Mounted only while there is something to draw, so a scene without targets or marks
 * renders exactly as before.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActionTarget, AnnotateAction } from '@openmaic/dsl';
import {
  findTextTarget,
  isWellFormedTarget,
  mapNormalizedText,
  regionBox,
  type Box,
} from '@/lib/choreography/visual-targets';
import { screenElementDomId } from '../element-dom';

export interface LectureTargetMark {
  elementId: string;
  target: ActionTarget;
}

export interface LectureMarksOverlayProps {
  spotlight?: LectureTargetMark | null;
  laser?: (LectureTargetMark & { color?: string }) | null;
  annotations?: readonly AnnotateAction[];
}

const HIGHLIGHT_COLOR = '#ff6b6b';
const ANNOTATE_COLOR = '#e8590c';

function relativeBox(rect: DOMRect | DOMRectReadOnly, container: DOMRect): Box {
  return {
    left: rect.left - container.left,
    top: rect.top - container.top,
    width: rect.width,
    height: rect.height,
  };
}

function unionBox(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.left + box.width));
  const bottom = Math.max(...boxes.map((box) => box.top + box.height));
  return { left, top, width: right - left, height: bottom - top };
}

/** The boxes (container-relative px) a target covers; the whole element when unresolved. */
function measureTarget(
  elementId: string,
  target: ActionTarget | undefined,
  container: DOMRect,
): Box[] {
  const node = document.getElementById(screenElementDomId(elementId));
  if (!node) return [];
  const host = (node.querySelector('.element-content') as HTMLElement | null) ?? node;
  const whole = relativeBox(host.getBoundingClientRect(), container);
  if (!target || !isWellFormedTarget(target)) return [whole];
  if (target.kind === 'region') return [regionBox(whole, target)];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    nodes.push(current as Text);
  }
  const mapped = mapNormalizedText(nodes.map((text) => text.data));
  const found = findTextTarget(mapped.text, target);
  if (!found) return [whole];
  const first = mapped.positions[found.start];
  const last = mapped.positions[found.end - 1];
  if (!first || !last) return [whole];
  try {
    const range = document.createRange();
    range.setStart(nodes[first.segment]!, first.offset);
    range.setEnd(nodes[last.segment]!, last.offset + 1);
    const boxes = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => relativeBox(rect, container));
    return boxes.length > 0 ? boxes : [whole];
  } catch {
    return [whole];
  }
}

interface Measured {
  spotlight: Box[];
  laser: Box | null;
  annotations: Array<{ action: AnnotateAction; boxes: Box[] }>;
}

export function LectureMarksOverlay({ spotlight, laser, annotations }: LectureMarksOverlayProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<Measured | null>(null);

  const measure = useCallback(() => {
    const container = containerRef.current?.getBoundingClientRect();
    if (!container || container.width === 0 || container.height === 0) {
      setMeasured(null);
      return;
    }
    setMeasured({
      spotlight: spotlight ? measureTarget(spotlight.elementId, spotlight.target, container) : [],
      laser: laser ? unionBox(measureTarget(laser.elementId, laser.target, container)) : null,
      annotations: (annotations ?? []).map((action) => ({
        action,
        boxes: measureTarget(action.elementId, action.target, container),
      })),
    });
  }, [spotlight, laser, annotations]);

  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- DOM measurement requires effect (as SpotlightOverlay)
    measure();
    // The canvas scales with a 700 ms transition; measure again once it has settled.
    const settle = window.setTimeout(measure, 750);
    return () => window.clearTimeout(settle);
  }, [measure]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(container);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      ref={containerRef}
      data-lecture-marks-overlay=""
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 1000 }}
    >
      {measured?.spotlight.map((box, index) => (
        <div
          key={`spotlight-${index}`}
          data-lecture-mark="spotlight-target"
          className="animate-pulse"
          style={{
            position: 'absolute',
            left: box.left - 3,
            top: box.top - 3,
            width: box.width + 6,
            height: box.height + 6,
            borderRadius: 4,
            border: `3px solid ${HIGHLIGHT_COLOR}`,
            boxShadow: `0 0 9px ${HIGHLIGHT_COLOR}`,
            backgroundColor: `${HIGHLIGHT_COLOR}26`,
          }}
        />
      ))}
      {measured?.laser ? (
        <div
          data-lecture-mark="laser-target"
          style={{
            position: 'absolute',
            left: measured.laser.left + measured.laser.width / 2 - 8,
            top: measured.laser.top + measured.laser.height / 2 - 8,
            width: 16,
            height: 16,
            borderRadius: '50%',
            backgroundColor: laser?.color ?? '#ff0000',
            boxShadow: `0 0 12px 4px ${laser?.color ?? '#ff0000'}`,
          }}
        />
      ) : null}
      {measured?.annotations.map(({ action, boxes }) => (
        <AnnotationMark key={action.id} action={action} boxes={boxes} />
      ))}
    </div>
  );
}

function AnnotationMark({ action, boxes }: { action: AnnotateAction; boxes: Box[] }) {
  const color = action.color ?? ANNOTATE_COLOR;
  const union = unionBox(boxes);
  if (!union) return null;
  if (action.mark === 'underline') {
    return (
      <>
        {boxes.map((box, index) => (
          <div
            key={index}
            data-lecture-mark="annotate-underline"
            style={{
              position: 'absolute',
              left: box.left,
              top: box.top + box.height,
              width: box.width,
              height: 3,
              borderRadius: 2,
              backgroundColor: color,
            }}
          />
        ))}
      </>
    );
  }
  const pad = action.mark === 'circle' ? 8 : 4;
  return (
    <>
      <div
        data-lecture-mark={`annotate-${action.mark}`}
        style={{
          position: 'absolute',
          left: union.left - pad,
          top: union.top - pad,
          width: union.width + pad * 2,
          height: union.height + pad * 2,
          border: `3px solid ${color}`,
          borderRadius: action.mark === 'circle' ? '50%' : 6,
        }}
      />
      {action.mark === 'label' && action.label ? (
        <div
          dir="auto"
          style={{
            position: 'absolute',
            left: union.left - pad,
            top: Math.max(0, union.top - pad - 28),
            maxWidth: 320,
            padding: '2px 8px',
            borderRadius: 6,
            backgroundColor: color,
            color: '#ffffff',
            fontSize: 14,
            lineHeight: '22px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {action.label}
        </div>
      ) : null}
    </>
  );
}
