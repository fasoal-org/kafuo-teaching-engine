import { whiteboardCueSpans, type WhiteboardOp, type WhiteboardProgram } from '@openmaic/dsl';
import { resolveApprovedImageRegion, type MarkApprovalContext } from './mark-approvals';

type Picture = Extract<WhiteboardOp, { op: 'image' }>;
const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632))
    .toLowerCase()
    .trim();
const digits = ['صفر', 'واحد', 'اثنين', 'ثلاثة', 'اربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
function label(text: string) {
  const s = normalize(text);
  const m = /^(?:الزاوية|زاوية|angle|∠)\s*([a-z]{3}|\d+|[\p{Script=Arabic}]+)(?=$|[\s.،,؛؟])/u.exec(
    s,
  );
  if (m) {
    const n = digits.indexOf(m[1]!);
    if (n >= 0) return 'angle-' + n;
    if (/^(?:[a-z]{3}|\d+)$/.test(m[1]!)) return 'angle-' + m[1];
  }
  if (/^(?:الخط|المستقيم|المحور) الافقي|^horizontal (?:line|axis)/u.test(s)) return 'horizontal';
  if (/^(?:الخط|المستقيم|المحور) الراسي|^vertical (?:line|axis)/u.test(s)) return 'vertical';
}

// A cue can name a verified region, never supply geometry. A photo with no
// matching region remains a whole-image reference, not a guess at its centre.
export function focusMathLasers(p: WhiteboardProgram, approvals?: MarkApprovalContext) {
  const images = new Map<string, Picture>();
  for (const step of p.steps) {
    for (const op of step.ops) {
      if (op.op === 'image') images.set(op.id, op);
      if (
        op.op !== 'laser' ||
        op.focus ||
        !op.part ||
        op.part.area ||
        op.part.region ||
        op.part.id !== op.target
      )
        continue;
      const image = images.get(op.target);
      if (!image) continue;
      const sentence = step.sentences.find((s) => s.id === op.cue.sentenceId);
      if (!sentence) continue;
      const span = whiteboardCueSpans(sentence.text, op.cue.text)[(op.cue.occurrence ?? 1) - 1];
      if (!span) continue;
      const key = label(sentence.text.slice(span.start).replace(/^و(?=الزاوية)/u, ''));
      if (!key) continue;
      const matches = approvals?.imageRegions?.filter(
        (a) => a.assetRef === image.src && normalize(a.region) === key,
      );
      if (matches?.length !== 1) continue;
      const region = matches[0]!.region;
      try {
        const { area } = resolveApprovedImageRegion(approvals, image.src, region, image.crop);
        op.part = { ...op.part, region, area };
      } catch {
        // A reviewed region outside this crop must not expand it or expose hidden work.
        continue;
      }
    }
  }
}

export function frameUnlocatedLasers(p: WhiteboardProgram) {
  if (!p.penGestures) return false;
  const images = new Set<string>();
  const used = new Set(p.steps.flatMap((s) => s.ops.flatMap((o) => ('id' in o ? [o.id] : []))));
  let changed = false;
  for (const [i, step] of p.steps.entries()) {
    for (const [j, o] of step.ops.entries()) {
      if (o.op === 'image') images.add(o.id);
      if (o.op !== 'laser' || !images.has(o.target) || o.focus || o.part?.area || o.part?.region)
        continue;
      const id = p.episodeId + '-overview-' + i + '-' + j;
      if (used.has(id)) continue;
      step.ops[j] = {
        op: 'mark',
        style: 'box',
        id,
        cue: o.cue,
        persistence: 'temporary',
        target: { id: o.target },
      };
      changed = true;
    }
  }
  return changed;
}

// Only resolve a split angle when three measured rays really share a vertex.
// The middle direction must be unique, even across the -pi/pi seam.
type Ray = Extract<WhiteboardOp, { op: 'line' }>;
const delta = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const direction = (l: Ray) => Math.atan2(l.y2 - l.y1, l.x2 - l.x1);
function middleRay(rays: Ray[]) {
  const first = rays[0];
  if (!first || rays.length !== 3 || rays.some((r) => r.x1 !== first.x1 || r.y1 !== first.y1))
    return;
  return rays.find((r) => {
    const [a, b] = rays.filter((t) => t !== r).map((t) => delta(direction(t), direction(r)));
    return (
      a! * b! < 0 &&
      Math.abs(a! - b!) < Math.PI - 0.02 &&
      Math.min(Math.abs(a!), Math.abs(b!)) > 0.24
    );
  });
}
function pointName(s: string, available: Set<string>) {
  const names = [
    'ايه',
    'بي',
    'سي',
    'دي',
    'اي',
    'اف',
    'جي',
    'اتش',
    'اي',
    'جيه',
    'كي',
    'ال',
    'ام',
    'ان',
    'او',
    'بي',
    'كيو',
    'ار',
    'اس',
    'تي',
    'يو',
    'في',
    'دبليو',
    'اكس',
    'واي',
    'زد',
  ];
  if (/^[a-z]$/i.test(s)) return s.toUpperCase();
  const matches = names.flatMap((n, i) =>
    n === s && available.has(String.fromCharCode(65 + i)) ? [String.fromCharCode(65 + i)] : [],
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export function focusSplitAngle(p: WhiteboardProgram) {
  const live = new Map<string, WhiteboardOp>();
  let changed = false;
  for (const step of p.steps) {
    for (const [i, o] of step.ops.entries()) {
      if ('id' in o) live.set(o.id, o);
      if (o.op !== 'laser' || !o.part?.members || o.part.area || o.focus) continue;
      const group = o.part.members.map((id) => live.get(id));
      const rays = group.filter((r): r is Ray => r?.op === 'line');
      const middle = middleRay(rays);
      const text = step.sentences.find((s) => s.id === o.cue.sentenceId)?.text;
      if (!middle || !text) continue;
      if (/(?:الجز[آا]ن|الحد المشترك|الضلع المشترك|shared ray|common side)/iu.test(text)) {
        o.target = middle.id;
        o.part = { id: middle.id };
        changed = true;
        continue;
      }
      const match = /الجزء\s+الأول\s+([^،,؛.]+)[،,]\s*(والثاني)\s+([^،,؛.]+)/u.exec(text);
      if (!match || o.cue.text !== 'الجزء') continue;
      const labels = group.filter(
        (w): w is Extract<WhiteboardOp, { op: 'write' }> =>
          w?.op === 'write' && /^[A-Z]$/i.test(w.text),
      );
      const name = (x: number, y: number) => {
        const close = labels.filter((l) => Math.hypot(l.x - x, l.y - y) < 63);
        return close.length === 1 ? close[0]!.text.toUpperCase() : undefined;
      };
      const centre = name(middle.x1, middle.y1);
      if (!centre) continue;
      const parts = [match[1]!, match[3]!].map((t) => {
        const letters = normalize(t)
          .split(/\s+/)
          .map((token) => pointName(token, new Set(labels.map((l) => l.text.toUpperCase()))));
        if (letters.length !== 3 || letters[1] !== centre || letters.some((l) => !l)) return;
        const sides = rays.filter((r) => [letters[0], letters[2]].includes(name(r.x2, r.y2)));
        return sides.length === 2 && sides.includes(middle)
          ? sides.find((r) => r !== middle)
          : undefined;
      });
      if (!parts[0] || !parts[1] || parts[0] === parts[1]) continue;
      const ops: WhiteboardOp[] = [];
      for (const [k, side] of parts.entries()) {
        const cue = k === 0 ? o.cue : { ...o.cue, text: match[2]!, occurrence: 1 };
        const angle = direction(middle) + delta(direction(side!), direction(middle)) / 2;
        const length = Math.min(
          Math.hypot(middle.x2 - middle.x1, middle.y2 - middle.y1),
          Math.hypot(side!.x2 - side!.x1, side!.y2 - side!.y1),
        );
        const spot = [0.85, 0.75, 0.65, 0.55, 0.45, 0.95]
          .map((fraction) => {
            const r = length * fraction;
            const x = middle.x1 + r * Math.cos(angle),
              y = middle.y1 + r * Math.sin(angle);
            return {
              x,
              y,
              space: Math.min(
                r * Math.sin(Math.abs(delta(angle, direction(middle)))),
                ...labels.map((l) => Math.hypot(l.x - x, l.y - y + 14) - 10),
              ),
            };
          })
          .sort((a, b) => b.space - a.space)[0]!;
        if (spot.space < 21) return changed;
        const { x, y } = spot;
        const id = step.id + '-sector-' + (k + 1);
        ops.push(
          {
            op: 'write',
            id,
            x,
            y: y - 14,
            text: k ? '٢' : '١',
            anchor: 'middle',
            color: 'blue',
            size: 28,
            cue,
          },
          { op: 'laser', target: id, part: { id }, cue },
        );
      }
      step.ops.splice(i, 1, ...ops);
      return true;
    }
  }
  return changed;
}
