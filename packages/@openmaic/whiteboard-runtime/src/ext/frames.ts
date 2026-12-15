type FrameOp = {
  op: string;
  groupId?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  fill?: unknown;
  anchor?: string;
  text?: string;
  size?: number;
};
type FrameBounds = { x: number; y: number; width: number; height: number };

// Only expand an ungrouped callout around its centered prose. Never scale
// figures, move their labels or clip text to the authored rectangle.
export function fitWhiteboardFrames<T extends FrameOp>(
  ops: readonly T[],
  measure: (op: T) => FrameBounds | null,
) {
  return ops.map((frame, index) => {
    if (
      frame.op !== 'rect' ||
      frame.groupId ||
      frame.fill ||
      !frame.w ||
      frame.w < 480 ||
      !frame.h ||
      frame.x === undefined ||
      frame.y === undefined
    )
      return frame;
    const x = frame.x,
      y = frame.y,
      right = x + frame.w,
      bottom = y + frame.h;
    let left = x,
      top = y,
      r = right,
      b = bottom;
    for (const label of ops.slice(index + 1)) {
      if (
        label.op !== 'write' ||
        label.groupId ||
        label.anchor !== 'middle' ||
        !label.text ||
        !/[ء-ي].*\s.*[ء-ي]/u.test(label.text) ||
        label.x === undefined ||
        Math.abs(label.x - (x + right) / 2) > 2 ||
        label.y === undefined ||
        label.y < y ||
        label.y >= bottom
      )
        continue;
      const box = measure(label);
      if (!box || box.y + box.height / 2 > bottom) continue;
      left = Math.min(left, box.x - 16);
      r = Math.max(r, box.x + box.width + 16);
      top = Math.min(top, box.y - 10);
      b = Math.max(b, box.y + box.height + 10);
    }
    if (left === x && r === right && top === y && b === bottom) return frame;
    if (left < 4 || r > 1596 || top < 4) return frame;
    return { ...frame, x: left, y: top, w: r - left, h: b - top };
  });
}

type FrameEpisode = { program: { steps: { ops: FrameOp[] }[] } };
export function fitWhiteboardEpisodes(
  episodes: FrameEpisode[],
  board: SVGSVGElement,
  append: (
    target: { g: SVGGElement; texts: SVGTextElement[] },
    line: string,
    x: number,
    y: number,
    size: number,
    anchor: string,
    color: string,
  ) => void,
) {
  const measure = (op: FrameOp) => {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'),
      size = op.size || 40;
    g.setAttribute('visibility', 'hidden');
    board.append(g);
    try {
      op.text!.split('\n').forEach((line, i) =>
        append(
          { g, texts: [] },
          line,
          op.x!,
          op.y! + size * 0.82 + i * size * 1.3,
          size,
          op.anchor!,
          'black',
        ),
      );
      return g.getBBox();
    } finally {
      g.remove();
    }
  };
  return episodes.map((ep) => {
    if (
      ep.program.steps.some((s) =>
        s.ops.some((o) => ['transform', 'erase', 'connector'].includes(o.op)),
      )
    )
      return ep;
    const steps = ep.program.steps.map((s) => ({ ...s, ops: fitWhiteboardFrames(s.ops, measure) }));
    return { ...ep, program: { ...ep.program, steps } };
  });
}
