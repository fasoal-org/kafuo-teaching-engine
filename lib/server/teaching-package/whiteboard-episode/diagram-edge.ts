import type { WhiteboardProgram } from '@openmaic/dsl';

// Inspect only the in-memory, scene-authorized picture. Never fetch a URL or
// enlarge a crop: a neighbouring area may contain a different task or its answer.
export async function diagramTouchesEdge(
  p: WhiteboardProgram,
  evidence: readonly { id: string; src: string }[],
): Promise<boolean> {
  const images = new Set(
    p.steps.flatMap((s) => s.ops.flatMap((o) => (o.op === 'image' ? [o.src] : []))),
  );
  for (const { id, src } of evidence) {
    if (
      !images.has(id) ||
      !/^data:image\/(png|jpeg|webp);base64,/i.test(src) ||
      src.length > 12_000_000
    )
      continue;
    try {
      const { default: sharp } = await import('sharp');
      const {
        data,
        info: { width: w, height: h },
      } = await sharp(Buffer.from(src.slice(src.indexOf(',') + 1), 'base64'), {
        limitInputPixels: 16_000_000,
      })
        .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#fff' })
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true });
      // Short dark strokes crossing the edge on an otherwise light border are
      // evidence for review, never enough evidence to invent the missing label.
      // Exclude frames and the corners of the picture.
      const gray = (i: number) => {
        const r = data[i * 3]!,
          g = data[i * 3 + 1]!,
          b = data[i * 3 + 2]!;
        const high = Math.max(r, g, b);
        return high - Math.min(r, g, b) < 42 ? high : 255;
      };
      const cut = (length: number, pixel: (i: number, inset: number) => number) => {
        let run = 0,
          dark = 0,
          hits = 0;
        for (let i = 3; i < length - 3; i++) {
          if (pixel(i, 0) < 150) {
            dark++;
            if (pixel(i, 1) < 165) run++;
            else run = 0;
          } else {
            if (run >= 2 && run <= Math.max(9, length * 0.04)) hits++;
            run = 0;
          }
        }
        return hits > 0 && dark < length * 0.18;
      };
      // A coloured stroke that keeps its width up to the edge goes on outside the picture. The tip
      // of a whole arrow is at most two pixels there. A photo or a filled panel colours far more
      // of its border than a few strokes do.
      const colour = (i: number) => {
        const [r, g, b] = [data[i * 3]!, data[i * 3 + 1]!, data[i * 3 + 2]!];
        return Math.max(r, g, b) - Math.min(r, g, b) >= 90;
      };
      const cutColour = (length: number, at: (i: number, inset: number) => number) => {
        let run = 0,
          coloured = 0,
          hits = 0;
        for (let i = 3; i < length - 3; i++) {
          if (colour(at(i, 0))) {
            coloured++;
            run++;
          } else {
            if (run >= 3 && run <= Math.max(12, length * 0.12)) {
              const middle = i - 1 - Math.floor(run / 2);
              if (colour(at(middle, 1))) hits++;
            }
            run = 0;
          }
        }
        return hits > 0 && coloured < length * 0.35;
      };
      // One long line along one side is a divider of the page. Lines on several sides are a frame
      // that was drawn around the picture.
      const divider = (length: number, depth: number, at: (i: number, inset: number) => number) => {
        const share = (inset: number) => {
          let dark = 0;
          for (let i = 0; i < length; i++) if (gray(at(i, inset)) < 170) dark++;
          return dark / length;
        };
        const line = [0, 1, 2, 3].some((inset) => share(inset) >= 0.85);
        return line && share(Math.min(8, depth - 1)) < 0.3;
      };
      const sides = [
        { length: w, depth: h, at: (i: number, k: number) => k * w + i },
        { length: w, depth: h, at: (i: number, k: number) => (h - 1 - k) * w + i },
        { length: h, depth: w, at: (i: number, k: number) => i * w + k },
        { length: h, depth: w, at: (i: number, k: number) => (i + 1) * w - 1 - k },
      ];
      if (
        w >= 32 &&
        h >= 32 &&
        (sides.some(({ length, at }) => cut(length, (i, k) => gray(at(i, k)))) ||
          sides.some(({ length, at }) => cutColour(length, at)) ||
          sides.filter(({ length, depth, at }) => divider(length, depth, at)).length === 1)
      )
        return true;
    } catch {
      // Decoding for an optional warning must not affect raster authorization.
      continue;
    }
  }
  return false;
}
