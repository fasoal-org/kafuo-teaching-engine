// Runs inside collectEvidence, on the same SVG objects as the step snapshot.
// getBBox and sampled stroke points are local to the translated group.
interface Drawing {
  id: string;
  dx?: number;
  dy?: number;
  texts: { _bb: { x: number; y: number; width: number; height: number } }[];
  strokes: { pts: { x: number; y: number }[] }[];
}

export function createStepInkCheck(
  hard: { code: string; step: number; ids: string[]; msg: string }[],
) {
  const reported = new Set<string>();
  return (present: Map<string, Drawing>, step: number) => {
    const report = (code: string, a: string, b: string) => {
      const key = JSON.stringify([code, a, b]);
      if (reported.has(key)) return;
      reported.add(key);
      hard.push({
        code,
        step,
        ids: [a, b],
        msg:
          code === 'TEXT_OVERLAP'
            ? `text ${a} overlaps text ${b}`
            : `text ${a} is crossed by stroke ${b}`,
      });
    };
    // Keep the player's ink insets and overlap threshold. A table, equation
    // or multi-line heading is not a solid rectangle.
    const texts = [];
    for (const { id, dx = 0, dy = 0, texts: runs } of present.values()) {
      for (const { _bb: b } of runs) {
        const left = b.x + dx + 3,
          top = b.y + dy + b.height * 0.2;
        const w = b.width - 6,
          h = b.height * 0.62;
        if (w > 0 && h > 0)
          texts.push({ id, left, top, right: left + w, bottom: top + h, area: w * h });
      }
    }
    texts.sort((a, b) => a.top - b.top);
    for (const [i, a] of texts.entries()) {
      for (let j = i + 1; j < texts.length; j++) {
        const b = texts[j]!;
        if (b.top >= a.bottom) break;
        if (a.id === b.id) continue;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - b.top;
        if (w * h > 0.1 * Math.min(a.area, b.area)) {
          report('TEXT_OVERLAP', ...([a.id, b.id].sort() as [string, string]));
        }
      }
    }
    // Two samples inside the ink match the player's text/stroke rule.
    // Strokes may cross one another freely.
    for (const { id, dx = 0, dy = 0, strokes } of present.values()) {
      for (const { pts } of strokes) {
        const hits = new Set<number>();
        for (const point of pts) {
          const x = point.x + dx,
            y = point.y + dy;
          for (const [i, t] of texts.entries()) {
            if (t.top > y) break;
            if (t.id === id || y > t.bottom || x < t.left || x > t.right) continue;
            if (hits.has(i)) report('TEXT_CROSSES_STROKE', t.id, id);
            else hits.add(i);
          }
        }
      }
    }
  };
}
