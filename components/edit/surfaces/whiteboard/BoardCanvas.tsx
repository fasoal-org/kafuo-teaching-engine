'use client';

import { useRef, useState, useId, type PointerEvent } from 'react';
import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { SVGPathData } from 'svg-pathdata';
import katex from 'katex';
import { useI18n } from '@/lib/hooks/use-i18n';
import { useWhiteboardEditSession } from './whiteboard-edit-session';
import {
  isEditableWhiteboardOperation,
  whiteboardEditObjectId,
  type EditableWhiteboardOperation,
  type WhiteboardPropertiesEdit,
} from './whiteboard-edit-properties';

const palette = {
  ink: '#202124',
  blue: '#204cea',
  red: '#c93936',
  green: '#138742',
  gray: '#69717b',
  sun: '#df9a12',
};
export function moveDrawing(
  op: EditableWhiteboardOperation,
  dx: number,
  dy: number,
): WhiteboardPropertiesEdit | null {
  if ('x' in op) return { x: op.x + dx, y: op.y + dy };
  if (op.op === 'line') return { x1: op.x1 + dx, x2: op.x2 + dx, y1: op.y1 + dy, y2: op.y2 + dy };
  if (op.op === 'ellipse') return { cx: op.cx + dx, cy: op.cy + dy };
  if (op.op === 'path') {
    try {
      return { d: new SVGPathData(op.d).toAbs().translate(dx, dy).encode() };
    } catch {
      return null;
    }
  }
  return null;
}
function centre(op: WhiteboardOp) {
  if ('x' in op)
    return { x: op.x + ('w' in op ? op.w / 2 : 0), y: op.y + ('h' in op ? op.h / 2 : 0) };
  if (op.op === 'ellipse') return { x: op.cx, y: op.cy };
  if (op.op === 'line') return { x: (op.x1 + op.x2) / 2, y: (op.y1 + op.y2) / 2 };
}
function paint(op: WhiteboardOp, ops: WhiteboardOp[], arrow: string) {
  const color = palette[('color' in op && op.color) || 'ink'];
  const stroke = {
    stroke: color,
    strokeWidth: ('width' in op && op.width) || 4,
    fill: ('fill' in op && op.fill && palette[op.fill]) || 'none',
    strokeDasharray: 'dash' in op && op.dash ? '12 9' : undefined,
    markerEnd: 'arrow' in op && op.arrow ? arrow : undefined,
    markerStart: 'arrow' in op && op.arrow === 'both' ? arrow : undefined,
  };
  switch (op.op) {
    case 'write':
      return (
        <text
          fill={color}
          x={op.x}
          y={op.y}
          fontSize={op.size ?? 40}
          textAnchor={op.anchor}
          direction={/[ء-ي]/u.test(op.text) ? 'rtl' : 'ltr'}
          textDecoration={op.underline ? 'underline' : undefined}
        >
          {op.text.split('\n').map((line, i) => (
            <tspan key={i} x={op.x} dy={i ? '1.35em' : 0}>
              {line}
            </tspan>
          ))}
        </text>
      );
    case 'equation': {
      const size = op.size ?? 40;
      const html = katex.renderToString(op.latex, {
        throwOnError: false,
        trust: false,
        maxSize: 12,
        maxExpand: 500,
      });
      return (
        <foreignObject
          x={op.x}
          y={op.y - size}
          width="1"
          height="1"
          style={{ overflow: 'visible' }}
        >
          <div
            dir="ltr"
            className="w-max"
            style={{
              fontSize: size,
              color,
              transform:
                op.anchor === 'middle'
                  ? 'translateX(-50%)'
                  : op.anchor === 'end'
                    ? 'translateX(-100%)'
                    : undefined,
            }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </foreignObject>
      );
    }
    case 'image':
      return (
        <g>
          <rect x={op.x} y={op.y} width={op.w} height={op.h} fill="#eee" />
          {op.src.startsWith('/api/classroom-media/') && (
            <image x={op.x} y={op.y} width={op.w} height={op.h} href={op.src} />
          )}
        </g>
      );
    case 'rect':
      return <rect {...stroke} x={op.x} y={op.y} width={op.w} height={op.h} />;
    case 'ellipse':
      return (
        <ellipse
          {...stroke}
          cx={op.cx}
          cy={op.cy}
          rx={op.rx}
          ry={op.ry}
          transform={`rotate(${op.rotate ?? 0} ${op.cx} ${op.cy})`}
        />
      );
    case 'line':
      return <line {...stroke} x1={op.x1} x2={op.x2} y1={op.y1} y2={op.y2} />;
    case 'path':
      return <path {...stroke} d={op.d} />;
    case 'table':
      return (
        <text x={op.x} y={op.y} fill={color} fontSize={op.size ?? 36}>
          {op.rows.map((row, i) => (
            <tspan key={i} x={op.x} dy={i ? '1.4em' : 0}>
              {row.join('  |  ')}
            </tspan>
          ))}
        </text>
      );
    case 'connector': {
      const a = ops.find((o) => 'id' in o && o.id === op.from),
        b = ops.find((o) => 'id' in o && o.id === op.to);
      const from = a && centre(a),
        to = b && centre(b);
      return from && to ? (
        <g>
          <line {...stroke} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
          <text x={(from.x + to.x) / 2} y={(from.y + to.y) / 2} fontSize={32} fill={color}>
            {op.label}
          </text>
        </g>
      ) : null;
    }
    default:
      return null;
  }
}
export function BoardCanvas({
  content,
  disabled,
}: {
  content: WhiteboardEpisodeContent;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { selection, select, apply } = useWhiteboardEditSession();
  const marker = useId().replace(/:/g, '');
  const drag = useRef<{
    x: number;
    y: number;
    id: number;
    op: EditableWhiteboardOperation;
    node: SVGGElement;
    scale: number;
  } | null>(null);
  const [zoom, setZoom] = useState(false);
  const entries = content.program.steps.flatMap((step) =>
    step.ops.map((op, opIndex) => ({ op, opIndex, stepId: step.id })),
  );
  const ops = entries.map((e) => e.op);
  const ys = ops.flatMap((o) => {
    if (o.op === 'line') return [o.y1, o.y2];
    if (o.op === 'ellipse') return [o.cy - o.ry, o.cy + o.ry];
    if ('y' in o) return [o.y, o.y + ('h' in o ? o.h : 0)];
    if (o.op === 'path') {
      try {
        const b = new SVGPathData(o.d).getBounds();
        return [b.minY, b.maxY].filter(Number.isFinite);
      } catch {
        return [];
      }
    }
    return [];
  });
  const top = Math.max(0, Math.min(...ys, ys.length ? Infinity : 0) - 110);
  const height = Math.max(900, Math.max(...ys, 0) - top + 140);
  function finish(e: PointerEvent<SVGGElement>, commit: boolean) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    d.node.removeAttribute('transform');
    if (!commit || disabled) return;
    const dx = Math.round((e.clientX - d.x) * d.scale),
      dy = Math.round((e.clientY - d.y) * d.scale);
    const changes = moveDrawing(d.op, dx, dy);
    if (changes && (dx || dy)) apply(changes);
  }
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{t('edit.whiteboard.dragHelp')}</span>
        <button
          type="button"
          className="rounded border bg-background px-2 py-1"
          onClick={() => setZoom((v) => !v)}
        >
          {zoom ? '100%' : '150%'}
        </button>
      </div>
      <div
        dir="ltr"
        className="max-h-[65vh] overflow-auto rounded-xl border bg-[#fffefa] shadow-sm"
      >
        <svg
          role="group"
          aria-label={t('whiteboard.episodeTitle')}
          viewBox={`0 ${top} 1600 ${height}`}
          style={{ width: zoom ? '150%' : '100%' }}
          className="block select-none"
        >
          <defs>
            <marker
              id={marker}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M0 0 L10 5 L0 10 Z" fill="context-stroke" />
            </marker>
          </defs>
          {entries.map(({ op, stepId, opIndex }) => {
            const key = stepId + ':' + opIndex;
            const drawing = paint(op, ops, 'url(#' + marker + ')');
            if (!drawing) return null;
            if (!isEditableWhiteboardOperation(op)) return <g key={key}>{drawing}</g>;
            const objectId = whiteboardEditObjectId(op);
            const active = selection?.stepId === stepId && selection.opIndex === opIndex;
            const choose = () => {
              if (!disabled) select({ objectId, stepId, opIndex });
            };
            return (
              <g
                key={key}
                role="button"
                aria-label={'text' in op ? op.text : 'latex' in op ? op.latex : objectId}
                aria-pressed={active}
                aria-disabled={disabled}
                tabIndex={disabled ? -1 : 0}
                className="touch-none cursor-move hover:opacity-80 focus-visible:outline-teal-600"
                style={{ outline: active ? '4px dashed #0d9488' : undefined, outlineOffset: 6 }}
                onClick={choose}
                onKeyDown={(e) => {
                  if (disabled) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    choose();
                    return;
                  }
                  if (
                    !active ||
                    !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)
                  )
                    return;
                  e.preventDefault();
                  e.stopPropagation();
                  const step = e.shiftKey ? 10 : 1;
                  const change = moveDrawing(
                    op,
                    e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
                    e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0,
                  );
                  if (change) apply(change);
                }}
                onPointerDown={(e) => {
                  if (disabled || !e.isPrimary || e.button !== 0) return;
                  choose();
                  const node = e.currentTarget;
                  node.setPointerCapture(e.pointerId);
                  drag.current = {
                    id: e.pointerId,
                    x: e.clientX,
                    y: e.clientY,
                    op,
                    node,
                    scale: 1600 / node.ownerSVGElement!.getBoundingClientRect().width,
                  };
                }}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (d?.id === e.pointerId)
                    d.node.setAttribute(
                      'transform',
                      `translate(${(e.clientX - d.x) * d.scale} ${(e.clientY - d.y) * d.scale})`,
                    );
                }}
                onPointerUp={(e) => finish(e, true)}
                onPointerCancel={(e) => finish(e, false)}
                onLostPointerCapture={(e) => finish(e, false)}
              >
                {drawing}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
