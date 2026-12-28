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
      // Exclude coloured arrowheads, frames and the corners of the picture.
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
      if (
        w >= 32 &&
        h >= 32 &&
        (cut(w, (i, k) => gray(k * w + i)) ||
          cut(w, (i, k) => gray((h - 1 - k) * w + i)) ||
          cut(h, (i, k) => gray(i * w + k)) ||
          cut(h, (i, k) => gray((i + 1) * w - 1 - k)))
      )
        return true;
    } catch {
      // Decoding for an optional warning must not affect raster authorization.
      continue;
    }
  }
  return false;
}
