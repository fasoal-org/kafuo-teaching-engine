import { whiteboardCueSpans, type WhiteboardOp, type WhiteboardProgram } from '@openmaic/dsl';
import { WHITEBOARD_BRIDGE_ID_MAX } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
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
function namedFeature(text: string) {
  const s = normalize(text)
    .replace(/^(?:شوف(?:وا)?|انظر(?:وا)?(?: الي)?|لاحظ(?:وا)?|look at)\s+/u, '')
    .replace(/^و(?=ال)/u, '');
  const outer =
    /^(?:الضلع(?:ان|ين) (?:غير المشترك(?:ان|ين)|الخارجي(?:ان|ين))|(?:non[- ]shared|outer) (?:sides|rays))(?=$|[\s.،,؛؟])/u;
  if (outer.test(s)) return 'non-shared-sides';
  if (/^(?:الضلع المشترك|(?:shared|common) (?:side|ray))(?=$|[\s.،,؛؟])/u.test(s))
    return 'shared-ray';
  if (
    /^(?:علامة (?:المربع|الزاوية القائمة)|right[- ]angle (?:square|mark))(?=$|[\s.،,؛؟])/u.test(s)
  )
    return 'right-angle-mark';
}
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
  return namedFeature(s);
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
        Object.keys(op.part).some((key) => key !== 'id') ||
        op.part.id !== op.target
      )
        continue;
      const image = images.get(op.target);
      if (!image) continue;
      const sentence = step.sentences.find((s) => s.id === op.cue.sentenceId);
      if (!sentence) continue;
      const spans = whiteboardCueSpans(sentence.text, op.cue.text);
      // The cue contract selects the first occurrence when no index was given.
      const span = spans[(op.cue.occurrence ?? 1) - 1];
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
  if (rays.some((r) => r.x1 === r.x2 && r.y1 === r.y2)) return;
  return rays.find((r) => {
    const [a, b] = rays.filter((t) => t !== r).map((t) => delta(direction(t), direction(r)));
    return (
      a! * b! < 0 &&
      (Math.abs(a! - b!) < Math.PI - 0.02 || Math.abs(Math.abs(a! - b!) - Math.PI) < 1e-8) &&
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
  const used = new Set(p.steps.flatMap((s) => s.ops.flatMap((o) => ('id' in o ? [o.id] : []))));
  let changed = false;
  for (const step of p.steps) {
    for (const [i, o] of step.ops.entries()) {
      if ('id' in o) live.set(o.id, o);
      if (o.op !== 'laser' || !o.part?.members || o.part.area || o.focus) continue;
      if (Object.keys(o.part).some((k) => k !== 'id' && k !== 'members')) continue;
      const group = o.part.members.map((id) => live.get(id));
      if (group.some((m) => !m)) continue;
      const rays = group.filter((r): r is Ray => r?.op === 'line');
      const middle = middleRay(rays);
      const text = step.sentences.find((s) => s.id === o.cue.sentenceId)?.text;
      if (!middle || !text) continue;
      const labels = group.filter(
        (w): w is Extract<WhiteboardOp, { op: 'write' }> =>
          w?.op === 'write' && /^[A-Z]$/i.test(w.text),
      );
      const name = (x: number, y: number) => {
        const close = labels.filter((l) => Math.hypot(l.x - x, l.y - y) < 63);
        return close.length === 1 ? close[0]!.text.toUpperCase() : undefined;
      };
      const centre = name(middle.x1, middle.y1);

      const spans = whiteboardCueSpans(text, o.cue.text);
      const span = spans[(o.cue.occurrence ?? 1) - 1];
      if (!span) continue;
      const phrase = normalize(text.slice(span.start));
      const feature = namedFeature(phrase);
      // Trace the two real strokes. The centre of their combined box is
      // frequently empty and can even lie on the ray they do not share.
      if (feature === 'non-shared-sides') {
        const id = p.episodeId + '-outer-' + p.steps.indexOf(step) + '-' + i;
        // A mark occupies the pen until the next operation. Do not convert
        // an overlapping laser if another operation shares this sentence.
        const next = step.ops[i + 1];
        if (next && (!next.cue || next.cue.sentenceId === o.cue.sentenceId)) continue;
        if (used.has(id) || id.length > WHITEBOARD_BRIDGE_ID_MAX || !p.penGestures) continue;
        used.add(id);
        step.ops[i] = {
          op: 'mark',
          style: 'trace',
          persistence: 'temporary',
          cue: o.cue,
          id,
          target: { id: o.part.id, members: rays.filter((r) => r !== middle).map((r) => r.id) },
        };
        changed = true;
        continue;
      }
      // A label is evidence for the vertex only if a unique point is drawn
      // at the exact common origin and its name is spoken on this cue.
      const vertex =
        /^(?:([a-z]+|[\p{Script=Arabic}]+) راس الزاوية|vertex ([a-z]))(?=$|[\s.،,؛؟])/u.exec(
          phrase,
        );
      if (vertex) {
        const names = new Set(labels.map((l) => l.text.toUpperCase()));
        const points = group.filter(
          (m) =>
            m?.op === 'ellipse' &&
            m.cx === middle.x1 &&
            m.cy === middle.y1 &&
            m.rx <= 10 &&
            m.ry <= 10,
        );
        const point = points[0];
        if (
          !centre ||
          pointName(vertex[1] ?? vertex[2]!, names) !== centre ||
          points.length !== 1 ||
          point?.op !== 'ellipse'
        )
          continue;
        o.target = point.id;
        o.part = { id: point.id };
        changed = true;
        continue;
      }
      if (
        feature === 'shared-ray' ||
        /(?:الجز[آا]ن|الحد المشترك|الضلع المشترك|shared ray|common side)/iu.test(text)
      ) {
        o.target = middle.id;
        o.part = { id: middle.id };
        changed = true;
        continue;
      }
      const match = /الجزء\s+الأول\s+([^،,؛.]+)[،,]\s*(والثاني)\s+([^،,؛.]+)/u.exec(text);
      if (!centre || !match || o.cue.text !== 'الجزء') continue;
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
