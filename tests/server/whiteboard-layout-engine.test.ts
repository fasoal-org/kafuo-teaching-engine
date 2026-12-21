// Relational board, Phase 1 (math-board-8): the layout engine that turns a Writer reply
// with `place` and `role` into the coordinate form the existing parser reads.
import { describe, expect, it, vi } from 'vitest';
import { parseWhiteboardEpisodeResponse, WhiteboardWriterError } from '@openmaic/generation';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import {
  LAYOUT,
  PLACEMENT_REASONS,
  resolveBoardPlacement,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import { registerBoardMeasurement } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  boardSchema,
  episodeFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import { cleanWriterFields } from '@/lib/server/teaching-package/whiteboard-episode/writer-fields';
import { describeRejection } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';

// Deterministic metrics for the logic tests: an equation is 0.5 × size per character,
// Arabic text 0.5 × size per character with 1.3 × size per line, wrapped between words.
// The browser test at the end measures with the board font and KaTeX instead.
const browser = process.env.WHITEBOARD_RTL_BROWSER === '1';
const measured = vi.hoisted(() => ({ real: false }));
vi.mock(
  '@/lib/server/teaching-package/whiteboard-episode/measured-layout',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
      >();
    return {
      ...actual,
      measureBoardInk: async (
        entries: Parameters<typeof actual.measureBoardInk>[0],
      ): Promise<void> => (measured.real ? actual.measureBoardInk(entries) : fakeMeasure(entries)),
    };
  },
);

const unit = (size: number) => size * 0.5;
function lineWidth(text: string, size: number) {
  return Math.max(...text.split('\n').map((line) => Array.from(line).length * unit(size)));
}
function fakeMeasure(
  entries: Parameters<
    typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout').measureBoardInk
  >[0],
) {
  for (const { op: ink, maxWidth } of entries) {
    const op = ink as unknown as Record<string, unknown>;
    const size = (op.size as number | undefined) ?? 40;
    if (op.op === 'equation') {
      registerBoardMeasurement(op as never, {
        width: Array.from(op.latex as string).length * unit(size),
        height: size * 1.1,
      });
      continue;
    }
    if (op.op !== 'write') continue;
    let text = op.text as string;
    if (maxWidth !== undefined) {
      const lines: string[] = [];
      for (const paragraph of text.split('\n')) {
        let current = '';
        for (const word of paragraph.split(' ')) {
          const next = current ? current + ' ' + word : word;
          if (current && lineWidth(next, size) > maxWidth) {
            lines.push(current);
            current = word;
          } else current = next;
        }
        lines.push(current);
      }
      text = lines.join('\n');
      op.text = text;
    }
    const width = lineWidth(text, size);
    registerBoardMeasurement(op as never, {
      width,
      height: text.split('\n').length * size * 1.3,
      spans: {
        start: { left: -width, right: 0 },
        middle: { left: -width / 2, right: width / 2 },
        end: { left: 0, right: width },
      },
    });
  }
}

type Op = Record<string, unknown>;
const place = (relation: string, target: string | null = null) => ({ relation, target });
const eq = (id: string, latex: string, relation: string, target: string | null, role = 'step') => ({
  op: 'equation',
  id,
  latex,
  color: null,
  place: place(relation, target),
  role,
});
const say = (id: string, text: string, relation: string, target: string | null, role = 'body') => ({
  op: 'write',
  id,
  text,
  color: null,
  underline: null,
  place: place(relation, target),
  role,
});

/** A reply in the Writer's native form: one sentence per group of operations. */
function reply(...groups: Op[][]) {
  return JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode-1',
      title: 'مثال',
      lang: 'ar-SA',
      steps: [
        {
          id: 'step-1',
          title: 'الحل',
          sentences: groups.map((ops, i) => ({
            id: 'sentence-' + i,
            parts: [
              { text: 'نكتب الحين', ops: [] },
              { text: 'السطر رقم ' + i, ops },
            ],
          })),
        },
      ],
    },
  });
}
const context = { episodeId: 'episode-1' };
function opsOf(raw: string): Op[] {
  const root = JSON.parse(raw);
  return root.program.steps.flatMap((step: Op) => [
    ...((step.sentences as Op[]) ?? []).flatMap((s) =>
      ((s.parts as Op[]) ?? []).flatMap((p) => p.ops as Op[]),
    ),
    ...((step.ops as Op[]) ?? []),
  ]);
}
const byId = (raw: string) => new Map(opsOf(raw).map((op) => [op.id as string, op]));
/** The box of a resolved op under the synthetic metrics. */
function box(op: Op) {
  const size = op.size as number;
  if (op.op === 'equation') {
    const width = Array.from(op.latex as string).length * unit(size);
    return {
      left: op.x as number,
      right: (op.x as number) + width,
      top: op.y as number,
      bottom: (op.y as number) + size * 1.1,
    };
  }
  const text = op.text as string;
  const width = lineWidth(text, size);
  return {
    left: (op.x as number) - width / 2,
    right: (op.x as number) + width / 2,
    top: op.y as number,
    bottom: (op.y as number) + text.split('\n').length * size * 1.3,
  };
}
const overlap = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const solution = () =>
  reply(
    [
      eq('orig', 'f(x)=x^2+8x-24', 'next', null),
      say('orig_l', 'الدالة الأصلية', 'label', 'orig', 'note'),
    ],
    [
      eq('sub', 'f(6)=(6)^2+8(6)-24', 'below', 'orig'),
      say('sub_l', 'عوّض 6 مكان x', 'label', 'sub', 'note'),
    ],
    [eq('s1', '=36+48-24', 'below', 'sub'), say('s1_l', 'بسّط', 'label', 's1', 'note')],
    [eq('res', '=60', 'below', 's1', 'result'), say('res_l', 'بسّط', 'label', 'res', 'note')],
  );

describe('relational board layout engine', () => {
  it('rejects a new coordinate reply and replays an accepted one byte for byte', async () => {
    const historical =
      '{"type":"whiteboard-episode","formatVersion":1,"program":{"episodeId":"e","title":"t","lang":"ar-SA","steps":[{"id":"s","title":"t","sentences":[{"id":"n","parts":[{"text":"نكتب","ops":[{"op":"write","id":"w","text":"مثال","x":800,"y":60,"size":52,"anchor":"middle"}]}]}]}]}}  ';
    // As a NEW reply under this profile, an ordinary coordinate title bypasses nothing.
    await expect(resolveBoardPlacement(historical, context)).rejects.toMatchObject({
      message: PLACEMENT_REASONS.label,
      path: '/program/steps/0/sentences/0/parts/0/ops/0',
    });
    // A replayed checkpoint keeps the form it was accepted in.
    await expect(resolveBoardPlacement(historical, { ...context, replay: true })).resolves.toBe(
      historical,
    );
    await expect(resolveBoardPlacement('not json', context)).resolves.toBe('not json');
    // Drawings alone, and a figure with its label, need nothing from the engine.
    const figure = reply([
      { op: 'rect', id: 'tri', x: 300, y: 200, w: 400, h: 300 },
      { op: 'write', id: 'tri_a', text: 'أ', x: 500, y: 330, size: 30, anchor: 'middle' },
    ]);
    await expect(resolveBoardPlacement(figure, context)).resolves.toBe(figure);
  });

  it('accepts a coordinate write or equation only as the label of a figure drawn before it', async () => {
    const rect = { op: 'rect', id: 'fig', x: 300, y: 200, w: 400, h: 300 };
    const label = (extra: Op) => ({
      op: 'write',
      id: 'lab',
      text: 'أ',
      x: 500,
      y: 330,
      size: 30,
      anchor: 'middle',
      ...extra,
    });
    const run = (...ops: Op[]) =>
      resolveBoardPlacement(reply([eq('e', 'x=1', 'next', null), ...ops]), context);
    // A label inside or at its figure, in the approved label form, keeps its coordinates.
    const ok = byId(await run(rect, label({})));
    expect(ok.get('lab')).toMatchObject({ x: 500, y: 330, size: 30 });
    expect(ok.get('e')).toMatchObject({ groupId: expect.stringMatching(/^wbg_/) });
    await expect(
      run(rect, label({ op: 'equation', text: undefined, latex: 'A', anchor: 'start', size: 28 })),
    ).resolves.toBeTruthy();
    await expect(run(rect, label({ x: 500, y: 200 + 300 + 30 }))).resolves.toBeTruthy();
    // Body or title sizes, no size, no anchor: not a label.
    for (const extra of [
      { size: 40 },
      { size: 56 },
      { size: null },
      { size: 20 },
      { anchor: null },
    ])
      await expect(run(rect, label(extra))).rejects.toMatchObject({
        message: PLACEMENT_REASONS.label,
      });
    // No figure, a figure painted after it, a figure far away, or an erased figure.
    for (const ops of [
      [label({})],
      [label({}), rect],
      [rect, label({ x: 1300, y: 900 })],
      [rect, { op: 'erase', ids: ['fig'] }, label({})],
    ])
      await expect(run(...ops)).rejects.toMatchObject({ message: PLACEMENT_REASONS.figure });
    // A mixed reply: placed work with one ordinary equation still in coordinates.
    await expect(
      resolveBoardPlacement(
        reply(
          [eq('a', 'x=1', 'next', null)],
          [{ op: 'equation', id: 'b', latex: 'x=2', x: 640, y: 400, size: 40, anchor: 'start' }],
        ),
        context,
      ),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.label });
  });

  it('uses actual line and path geometry for coordinate figure labels, including moved figures', async () => {
    const diagonal = { op: 'line', id: 'diagonal', x1: 80, y1: 100, x2: 1500, y2: 800 };
    const label = (x: number, y: number) => ({
      op: 'equation',
      id: 'point',
      latex: 'A',
      x,
      y,
      size: 30,
      anchor: 'start',
    });
    await expect(
      resolveBoardPlacement(
        reply([diagonal], [{ ...label(1100, 120), latex: 'f(6)=36+48-24=60' }]),
        context,
      ),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.figure });
    await expect(
      resolveBoardPlacement(reply([diagonal], [label(700, 405)]), context),
    ).resolves.toBeTruthy();
    const move = { op: 'transform', target: 'diagonal', kind: 'geometric', dx: 0, dy: 250 };
    await expect(
      resolveBoardPlacement(reply([diagonal], [move], [label(700, 655)]), context),
    ).resolves.toBeTruthy();
    await expect(
      resolveBoardPlacement(reply([diagonal], [move], [label(700, 405)]), context),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.figure });
    await expect(
      resolveBoardPlacement(
        reply([{ op: 'path', id: 'open', d: 'M 100 100 L 100 700 L 1100 700' }], [label(700, 300)]),
        context,
      ),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.figure });
    const triangle = { op: 'path', id: 'triangle', d: 'M 100 100 L 900 100 L 100 800 Z' };
    await expect(
      resolveBoardPlacement(reply([triangle], [label(220, 220)]), context),
    ).resolves.toBeTruthy();
    await expect(
      resolveBoardPlacement(reply([triangle], [label(800, 670)]), context),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.figure });
    const ellipse = {
      op: 'ellipse',
      id: 'ellipse',
      cx: 800,
      cy: 600,
      rx: 400,
      ry: 300,
      rotate: 20,
    };
    await expect(
      resolveBoardPlacement(reply([ellipse], [label(800, 600)]), context),
    ).resolves.toBeTruthy();
    await expect(
      resolveBoardPlacement(reply([ellipse], [label(1140, 345)]), context),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.figure });
  });

  it('fits the live geometry after cumulative moves and a wider replacement within board bounds', async () => {
    const move = (dx: number, dy: number) => ({
      op: 'transform',
      target: 'a',
      kind: 'geometric',
      dx,
      dy,
    });
    const replacement = { op: 'transform', target: 'a', kind: 'equivalence', latex: 'x=1+2-2' };
    const out = byId(
      await resolveBoardPlacement(
        reply([eq('a', 'x=1', 'next', null)], [move(60, 0)], [move(50, -80)], [replacement]),
        context,
      ),
    );
    const initial = out.get('a')!;
    const final = box({
      ...initial,
      latex: replacement.latex,
      x: Number(initial.x) + 110,
      y: Number(initial.y) - 80,
    });
    expect(final.right).toBeLessThanOrEqual(LAYOUT.right + 1);
    expect(final.top).toBeGreaterThanOrEqual(0);
    await expect(
      resolveBoardPlacement(reply([eq('a', 'x=1', 'next', null)], [move(-1800, 0)]), context),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.margin });
    await expect(
      resolveBoardPlacement(reply([eq('a', 'x=1', 'next', null)], [move(1800, 0)]), context),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.margin });
  });

  it('moves each live attached member at the parent cue and tracks later children and erasures', async () => {
    const frame = { op: 'rect', id: 'frame', x: 90, y: 100, w: 450, h: 180 };
    const move = (target: string, dx: number, dy: number) => ({
      op: 'transform',
      target,
      kind: 'geometric',
      dx,
      dy,
    });
    const raw = reply(
      [frame],
      [say('title', 'العنوان', 'inside', 'frame', 'title')],
      [move('title', 600, 300), move('frame', 600, 300)],
      [eq('work', 'x=1', 'below', 'title')],
      [move('frame', -200, 100)],
      [{ op: 'erase', ids: ['title'] }],
      [move('frame', 50, 20)],
    );
    const resolved = await resolveBoardPlacement(raw, context);
    const ops = opsOf(resolved);
    const drawings = byId(resolved);
    expect(drawings.get('frame')!.groupId).toBe(drawings.get('title')!.groupId);
    expect(drawings.get('frame')!.groupId).toBe(drawings.get('work')!.groupId);
    expect(ops.filter((op) => op.op === 'transform')).toEqual([
      move('frame', 600, 300),
      move('title', 600, 300),
      move('frame', -200, 100),
      move('title', -200, 100),
      move('work', -200, 100),
      move('frame', 50, 20),
      move('work', 50, 20),
    ]);
    const title = box(drawings.get('title')!);
    const work = box(drawings.get('work')!);
    for (const [child, dx, dy, frameDx, frameDy] of [
      [title, 600, 300, 600, 300],
      [work, 0, 0, 600, 300],
      [work, -150, 120, 450, 420],
    ] as const) {
      expect(child.left + dx).toBeGreaterThanOrEqual(frame.x + frameDx + LAYOUT.frameX - 1);
      expect(child.right + dx).toBeLessThanOrEqual(frame.x + frameDx + frame.w - LAYOUT.frameX + 1);
      expect(child.top + dy).toBeGreaterThanOrEqual(frame.y + frameDy + LAYOUT.frameY - 1);
      expect(child.bottom + dy).toBeLessThanOrEqual(
        frame.y + frameDy + Number(drawings.get('frame')!.h) - LAYOUT.frameY + 1,
      );
    }
    expect(await resolveBoardPlacement(raw, { ...context, replay: true })).toBe(resolved);
    const unsafe = reply(
      [frame],
      [say('title', 'العنوان', 'inside', 'frame', 'title')],
      [move('title', 0, -90)],
    );
    await expect(resolveBoardPlacement(unsafe, context)).rejects.toMatchObject({
      message: PLACEMENT_REASONS.fit,
    });
  });

  it('gives a moving rectangle and coordinate-only label the same group for playback', async () => {
    const frame = { op: 'rect', id: 'frame', x: 90, y: 100, w: 450, h: 180 };
    const label = {
      op: 'write',
      id: 'point',
      text: 'أ',
      x: 210,
      y: 160,
      size: 30,
      anchor: 'middle',
    };
    const move = { op: 'transform', target: 'frame', kind: 'geometric', dx: 600, dy: 300 };
    const resolved = await resolveBoardPlacement(reply([frame, label], [move]), context);
    const items = byId(resolved);
    expect(items.get('frame')!.groupId).toMatch(/^wbg_\d+$/);
    expect(items.get('point')!.groupId).toBe(items.get('frame')!.groupId);
    expect(opsOf(resolved).slice(-2)).toEqual([move, { ...move, target: 'point' }]);
    const raw = reply([frame, label], [move]);
    expect(await resolveBoardPlacement(raw, { ...context, replay: 'current' })).toBe(resolved);
    expect(await resolveBoardPlacement(raw, { ...context, replay: true })).toBe(raw);
    expect(await resolveBoardPlacement(reply([frame, label]), context)).toBe(reply([frame, label]));
  });

  it('places an element below a moved element where that element is now', async () => {
    const moved = byId(
      await resolveBoardPlacement(
        reply(
          [eq('eq1', 'x+1=5', 'next', null)],
          [{ op: 'transform', target: 'eq1', kind: 'geometric', dx: 0, dy: 48 }],
          [eq('eq2', 'x=4', 'below', 'eq1')],
        ),
        context,
      ),
    );
    const eq1 = box(moved.get('eq1')!);
    const eq2 = box(moved.get('eq2')!);
    expect(eq1.top).toBe(LAYOUT.left);
    // eq1 is drawn at its own place and moved 48 down before eq2 appears.
    const live = { ...eq1, top: eq1.top + 48, bottom: eq1.bottom + 48 };
    expect(overlap(live, eq2)).toBe(false);
    expect(eq2.top).toBe(live.bottom + LAYOUT.rowGap);
    expect(moved.get('eq2')!.x).toBe(moved.get('eq1')!.x);

    // Accumulated moves, sideways too: the line follows its target's current place, and the
    // next line follows that one.
    const twice = byId(
      await resolveBoardPlacement(
        reply(
          [eq('a', 'f(x)=x^2', 'next', null)],
          [{ op: 'transform', target: 'a', kind: 'geometric', dx: -300, dy: 30 }],
          [{ op: 'transform', target: 'a', kind: 'geometric', dx: -100, dy: 40 }],
          [eq('b', 'f(2)=4', 'below', 'a')],
          [eq('c', '=4', 'below', 'b')],
        ),
        context,
      ),
    );
    const a = box(twice.get('a')!);
    const aNow = {
      ...a,
      left: a.left - 400,
      right: a.right - 400,
      top: a.top + 70,
      bottom: a.bottom + 70,
    };
    const b = box(twice.get('b')!);
    expect(b.left).toBe(aNow.left);
    expect(b.top).toBe(aNow.bottom + LAYOUT.rowGap);
    expect(overlap(aNow, b)).toBe(false);
    expect(overlap(aNow, box(twice.get('c')!))).toBe(false);
  });

  it('measures replaced content again and never places against an erased element', async () => {
    // A replacement taller and wider than the original: later lines clear its new size.
    const tall = '\\frac{\\frac{1}{2}}{\\frac{3}{4}}+\\frac{5}{6}+\\frac{7}{8}';
    const out = byId(
      await resolveBoardPlacement(
        reply(
          [eq('r1', 'x=1', 'next', null)],
          [{ op: 'transform', target: 'r1', kind: 'equivalence', latex: 'x=' + tall }],
          [eq('r2', 'y=2', 'below', 'r1'), say('r2_l', 'تعويض', 'label', 'r2', 'note')],
          [say('r1_l', 'بعد التبسيط', 'label', 'r1', 'note')],
        ),
        context,
      ),
    );
    const r1 = out.get('r1')!;
    const replaced = box({ ...r1, latex: 'x=' + tall });
    expect(overlap(replaced, box(out.get('r2')!))).toBe(false);
    expect(overlap(replaced, box(out.get('r1_l')!))).toBe(false);
    expect(replaced.right).toBeLessThanOrEqual(LAYOUT.right + 1);
    // An erased element is no target.
    await expect(
      resolveBoardPlacement(
        reply(
          [eq('e1', 'x=1', 'next', null)],
          [{ op: 'erase', ids: ['e1'] }],
          [eq('e2', 'y=2', 'below', 'e1')],
        ),
        context,
      ),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.target });
    // Nor is erased ink an obstacle any more: the space it left can be written in.
    const freed = byId(
      await resolveBoardPlacement(
        reply(
          [{ op: 'rect', id: 'big', x: 56, y: 40, w: 1488, h: 700 }],
          [{ op: 'erase', ids: ['big'] }],
          [eq('after', 'y=2x', 'next', null)],
        ),
        context,
      ),
    );
    expect(freed.get('after')!.y).toBe(LAYOUT.left);
  });

  it('rejects a container that would grow into other ink, and never moves that ink', async () => {
    const twoRects = reply(
      [
        { op: 'rect', id: 'box1', x: 200, y: 100, w: 700, h: 80 },
        { op: 'rect', id: 'box2', x: 200, y: 200, w: 700, h: 150 },
      ],
      [say('t', 'تعريف الدالة', 'inside', 'box1', 'title')],
      [say('d1', 'علاقة تربط كل مدخل بمخرج واحد فقط', 'below', 't')],
    );
    await expect(resolveBoardPlacement(twoRects, context)).rejects.toMatchObject({
      message: PLACEMENT_REASONS.grow,
      // The rect box1: the first operation of the first sentence's spoken part.
      path: '/program/steps/0/sentences/0/parts/1/ops/0',
    });
    // Room below it: the rect grows, every other drawing stays exactly as drawn.
    const roomy = byId(
      await resolveBoardPlacement(
        twoRects.replace('"y":200,"w":700,"h":150', '"y":600,"w":700,"h":150'),
        context,
      ),
    );
    expect(roomy.get('box2')).toMatchObject({ x: 200, y: 600, w: 700, h: 150 });
    const box1 = roomy.get('box1')!;
    expect(box1.h as number).toBeGreaterThan(80);
    expect((box1.y as number) + (box1.h as number)).toBeLessThan(600);
  });

  it('keeps several containers, long Arabic and many children inside, clear of their neighbours', async () => {
    const out = byId(
      await resolveBoardPlacement(
        reply(
          [
            eq('before', 'f(x)=x^2+8x-24', 'next', null),
            say('note', 'الدالة الأصلية', 'label', 'before', 'note'),
          ],
          [
            { op: 'rect', id: 'c1', x: 120, y: 300, w: 640, h: 60 },
            { op: 'rect', id: 'c2', x: 840, y: 300, w: 640, h: 60 },
            { op: 'line', id: 'axis', x1: 100, y1: 1100, x2: 1500, y2: 1100 },
          ],
          [
            say('c1_t', 'التعريف', 'inside', 'c1', 'title'),
            say(
              'c1_b',
              Array.from({ length: 12 }, (_, i) => 'كلمة' + i).join(' '),
              'below',
              'c1_t',
            ),
            eq('c1_e', 'f(a)=b', 'below', 'c1_b'),
          ],
          [
            say('c2_t', 'المثال', 'inside', 'c2', 'title'),
            eq('c2_e', 'f(6)=60', 'below', 'c2_t'),
            say('c2_n', 'بسّط', 'label', 'c2_e', 'note'),
          ],
          [eq('after', 'f(-4x)=16x^2-32x-24', 'next', null)],
        ),
        context,
      ),
    );
    const rectBox = (id: string) => {
      const r = out.get(id)!;
      return {
        left: r.x as number,
        right: (r.x as number) + (r.w as number),
        top: r.y as number,
        bottom: (r.y as number) + (r.h as number),
      };
    };
    const c1 = rectBox('c1');
    const c2 = rectBox('c2');
    expect(out.get('axis')).toMatchObject({ x1: 100, y1: 1100, x2: 1500, y2: 1100 });
    for (const [frame, ids] of [
      [c1, ['c1_t', 'c1_b', 'c1_e']],
      [c2, ['c2_t', 'c2_e', 'c2_n']],
    ] as const)
      for (const id of ids) {
        const inner = box(out.get(id)!);
        expect(inner.left).toBeGreaterThanOrEqual(frame.left + LAYOUT.frameX - 1);
        expect(inner.right).toBeLessThanOrEqual(frame.right - LAYOUT.frameX + 1);
        expect(inner.top).toBeGreaterThanOrEqual(frame.top);
        expect(inner.bottom).toBeLessThanOrEqual(frame.bottom);
      }
    const ids = ['before', 'note', 'after'];
    for (const id of ids) {
      const b = box(out.get(id)!);
      expect(overlap(b, c1)).toBe(false);
      expect(overlap(b, c2)).toBe(false);
    }
    expect(overlap(c1, c2)).toBe(false);
    expect(box(out.get('after')!).top).toBeLessThan(1100 - LAYOUT.clearance);
  });

  it('aligns "=" from the final size of a shrunk line and keeps it while the column fits', async () => {
    const long = 'g(5c+4)=' + Array.from({ length: 4 }, () => '(5c+4)^2+8(5c+4)-24').join('+');
    const out = byId(
      await resolveBoardPlacement(
        reply(
          [eq('b0', long, 'next', null)],
          [eq('b1', '=25c^2+40c+16', 'below', 'b0')],
          [eq('b2', '=50c^2+120c+40', 'below', 'b1', 'result')],
        ),
        context,
      ),
    );
    const b0 = out.get('b0')!;
    const size = b0.size as number;
    expect(size).toBeLessThan(40);
    // Under the synthetic metrics the "=" of b0 sits after 7 characters at b0's size; the
    // centre of each following "=" sits under the centre of that one.
    const centre = (op: Op) =>
      op.id === 'b0'
        ? (op.x as number) + 7 * unit(size) + unit(size) / 2
        : (op.x as number) + unit(op.size as number) / 2;
    for (const id of ['b1', 'b2'])
      expect(Math.abs(centre(out.get(id)!) - centre(b0))).toBeLessThanOrEqual(1);
  });

  it('starts the column again only at a line that would not fit aligned', async () => {
    // 72 characters: it fits the board at its size, but not 80 units in under p1.
    const wide = '=' + 'x+'.repeat(35) + 'x';
    const out = byId(
      await resolveBoardPlacement(
        reply(
          [eq('p0', 'f(x)=' + 'x+'.repeat(10) + 'x', 'next', null)],
          [eq('p1', '=' + 'y+'.repeat(10) + 'y', 'below', 'p0')],
          [eq('p2', wide, 'below', 'p1')],
          [eq('p3', '=1', 'below', 'p2')],
        ),
        context,
      ),
    );
    const [p0, p1, p2, p3] = ['p0', 'p1', 'p2', 'p3'].map((id) => out.get(id)!);
    // p1 keeps its alignment under p0; p2 cannot, starts the column, and p3 aligns under p2.
    expect(p1!.x).toBe((p0!.x as number) + 4 * unit(40));
    expect(p3!.x).toBe(p2!.x);
    for (const op of out.values()) {
      const b = box(op);
      expect(b.left).toBeGreaterThanOrEqual(LAYOUT.left - 1);
      expect(b.right).toBeLessThanOrEqual(LAYOUT.right + 1);
    }
  });

  it('lines a solution up: one column, "=" under "=", captions to the right', async () => {
    const out = byId(await resolveBoardPlacement(solution(), context));
    const [orig, sub, s1, res] = ['orig', 'sub', 's1', 'res'].map((id) => out.get(id)!);
    // The engine owns geometry: no place or role survives, coordinates and sizes appear.
    for (const op of out.values()) {
      expect(op).not.toHaveProperty('place');
      expect(op).not.toHaveProperty('role');
      expect(op.groupId).toMatch(/^wbg_\d+$/);
    }
    expect(new Set([...out.values()].map((op) => op.groupId)).size).toBe(1);
    expect(sub!.x).toBe(orig!.x);
    // "f(6)=" minus "=" at size 40 is four characters of 20 units.
    expect(s1!.x).toBe((sub!.x as number) + 80);
    // The result is set larger: the centre of its "=" (22 units wide at 44) sits under the
    // centre of the "=" above it (20 units wide at 40), one unit further left.
    expect(res!.x).toBe((s1!.x as number) - 1);
    expect([orig, sub, s1].map((op) => op!.size)).toEqual([40, 40, 40]);
    expect(res!.size).toBe(LAYOUT.size.result);
    for (const id of ['orig', 'sub', 's1', 'res']) {
      const line = box(out.get(id)!);
      const caption = box(out.get(id + '_l')!);
      expect(caption.left).toBeGreaterThanOrEqual(line.right + LAYOUT.sideGap);
      expect(caption.right).toBeLessThanOrEqual(LAYOUT.right);
      expect(caption.right).toBeGreaterThan(LAYOUT.right - 1);
    }
    const tops = [orig, sub, s1, res].map((op) => op!.y as number);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    const boxes = [...out.values()].map(box);
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1)) expect(overlap(a, b)).toBe(false);
  });

  it('organizes complete worked branches on measured pages without changing their paint order', async () => {
    const raw = reply(
      [
        say('intro', 'التدريب', 'next', null, 'title'),
        eq('rule', 'g(t)=t+1', 'below', 'intro', 'body'),
      ],
      [say('one', 'القيمة الأولى', 'next', null, 'title'), eq('one_input', 'g(2)', 'below', 'one')],
      [{ op: 'transform', target: 'one_input', kind: 'representation', latex: 'g(2)=2+1' }],
      [
        eq('one_calc', '=2+1', 'below', 'one_input'),
        eq('one_answer', 'g(2)=3', 'below', 'one_calc', 'result'),
      ],
      [
        say('two', 'القيمة الثانية', 'next', null, 'title'),
        eq('two_input', 'g(3)', 'below', 'two'),
      ],
      [
        eq('two_calc', '=3+1', 'below', 'two_input'),
        eq('two_answer', 'g(3)=4', 'below', 'two_calc', 'result'),
      ],
      [
        say('three', 'التدريب الأخير', 'next', null, 'title'),
        eq('three_input', 'g(t+1)', 'below', 'three'),
      ],
      [
        eq('three_first', 't+1', 'below', 'three_input'),
        { op: 'transform', target: 'three_first', kind: 'representation', latex: 't+1=3' },
        eq('three_peer', 't+2', 'beside', 'three_first'),
      ],
      [eq('three_second', 't+1+1', 'below', 'three_first')],
      [eq('three_third', 't+2', 'below', 'three_second')],
      [eq('three_fourth', 't+2', 'below', 'three_third')],
      [
        say('simplify', 'نبسط', 'below', 'three_fourth', 'step'),
        eq('combined', 't+2', 'below', 'simplify'),
      ],
      [
        say('collect', 'نجمع', 'below', 'combined', 'step'),
        eq('collected', 't+2', 'below', 'collect'),
      ],
      [eq('three_answer', 'g(t+1)=t+2', 'below', 'collected', 'result')],
    );
    const guided = { ...context, guidedBoard: true };
    const resolved = await resolveBoardPlacement(raw, guided);
    const out = byId(resolved);
    const boxes = [...out.values()]
      .filter((op) => op.op === 'write' || op.op === 'equation')
      .map(box);
    expect(JSON.parse(resolved).program.guidedViewTops).toEqual([0, 900]);
    expect(await resolveBoardPlacement(raw, guided)).toBe(resolved);
    expect(await resolveBoardPlacement(resolved, { ...guided, replay: true })).toBe(resolved);
    expect(opsOf(resolved).map((op) => op.id)).toEqual(opsOf(raw).map((op) => op.id));
    expect(out.get('one_input')!.latex).toBe('g(2)');
    expect(opsOf(resolved).find((op) => op.op === 'transform')!.latex).toBe('g(2)=2+1');
    expect(box(out.get('intro')!).left).toBeGreaterThan(800);
    expect(box(out.get('rule')!).right).toBeLessThan(800);
    expect(box(out.get('one')!).left).toBeGreaterThan(800);
    expect(box(out.get('two')!).right).toBeLessThan(800);
    expect(box(out.get('one_answer')!).bottom).toBeCloseTo(box(out.get('two_answer')!).bottom, 0);
    expect(box(out.get('three_first')!).left).toBeGreaterThan(800);
    const extended = box({ ...out.get('three_first')!, latex: 't+1=3' });
    expect(box(out.get('three_peer')!).left).toBeGreaterThan(extended.right);
    expect(box(out.get('one_calc')!).left - box(out.get('one_input')!).left).toBeCloseTo(
      'g(2)'.length * unit(out.get('one_input')!.size as number),
      0,
    );
    expect(
      JSON.parse(await resolveBoardPlacement(raw, context)).program.guidedViewTops,
    ).toBeUndefined();
    expect(box(out.get('simplify')!).right).toBeLessThan(800);
    expect(box(out.get('three_answer')!).left + box(out.get('three_answer')!).right).toBeCloseTo(
      1600,
      -1,
    );
    for (const [i, a] of boxes.entries()) {
      expect(a.left).toBeGreaterThanOrEqual(LAYOUT.left - 1);
      expect(a.right).toBeLessThanOrEqual(LAYOUT.right + 1);
      expect(a.bottom).toBeLessThan(900 * (Math.floor(a.top / 900) + 1));
      for (const b of boxes.slice(i + 1)) expect(overlap(a, b)).toBe(false);
    }
  });

  it('falls back to the existing stacked layout for worked branches too wide to share columns', async () => {
    const raw = reply(
      [
        say('one', 'القيمة الأولى', 'next', null, 'title'),
        eq('long', '1'.repeat(54), 'below', 'one'),
      ],
      [eq('one_answer', 'g(2)=3', 'below', 'long', 'result')],
      [
        say('two', 'القيمة الثانية', 'next', null, 'title'),
        eq('two_input', 'g(3)', 'below', 'two'),
      ],
      [eq('two_answer', 'g(3)=4', 'below', 'two_input', 'result')],
    );
    const guided = JSON.parse(await resolveBoardPlacement(raw, { ...context, guidedBoard: true }));
    const out = byId(JSON.stringify(guided));
    expect(guided.program.guidedViewTops).toBeUndefined();
    expect(box(out.get('two')!).top).toBeGreaterThan(box(out.get('one_answer')!).bottom);
  });

  it('centers a guided heading above its equations without moving legacy headings', async () => {
    const raw = reply([
      say('heading', 'التعويض', 'next', null, 'title'),
      eq('row', 'x=1', 'below', 'heading'),
    ]);
    const guided = byId(
      await resolveBoardPlacement(raw, { ...context, semanticMarks: true, guidedBoard: true }),
    );
    const legacy = byId(await resolveBoardPlacement(raw, context));
    const heading = box(guided.get('heading')!);
    const row = box(guided.get('row')!);
    expect(heading.left + heading.right).toBeCloseTo(row.left + row.right, 0);
    expect(heading.bottom).toBeLessThan(row.top);
    expect(box(legacy.get('heading')!).right).toBe(LAYOUT.right);
  });

  it('leaves clear space above a guided result frame and the following explanation', async () => {
    const raw = reply([
      eq('work', '2+2', 'next', null),
      eq('answer', '=4', 'below', 'work', 'result'),
      say('note', 'التحقق', 'below', 'answer', 'step'),
    ]);
    const guided = byId(
      await resolveBoardPlacement(raw, { ...context, semanticMarks: true, guidedBoard: true }),
    );
    const [work, answer, note] = ['work', 'answer', 'note'].map((id) => box(guided.get(id)!));
    expect(answer!.top - work!.bottom).toBeGreaterThanOrEqual(LAYOUT.rowGap + LAYOUT.clearance - 1);
    expect(note!.top - answer!.bottom).toBeGreaterThanOrEqual(LAYOUT.rowGap + LAYOUT.clearance - 1);
  });

  it('keeps the square before the product across a guided row, independent of Arabic captions', async () => {
    const raw = reply(
      [eq('source', 'f(6)=(6)^2+8(6)-24', 'next', null)],
      [eq('square', '6^2', 'below', 'source')],
      [{ op: 'transform', target: 'square', kind: 'representation', latex: '6^2=36' }],
      [eq('product', '8(6)=48', 'beside', 'square')],
      [eq('constant', '-24', 'beside', 'product')],
      [say('caption', 'الحساب', 'label', 'square', 'note')],
    );
    const out = byId(
      await resolveBoardPlacement(raw, { ...context, semanticMarks: true, guidedBoard: true }),
    );
    const square = box({ ...out.get('square')!, latex: '6^2=36' });
    const product = box(out.get('product')!);
    const constant = box(out.get('constant')!);
    expect(square.top).toBe(product.top);
    expect(square.right).toBeLessThan(product.left);
    expect(product.right).toBeLessThan(constant.left);
    expect(constant.right).toBeLessThan(box(out.get('caption')!).left);
    const legacy = byId(await resolveBoardPlacement(raw, context));
    expect(box(legacy.get('product')!).right).toBeLessThan(box(legacy.get('square')!).left);
  });

  it('wraps the rest of a guided math row in order after the first term that cannot fit', async () => {
    const raw = reply([
      eq('first', '1'.repeat(41), 'next', null),
      eq('second', '2'.repeat(39), 'beside', 'first'),
      eq('third', '3', 'beside', 'second'),
    ]);
    const out = byId(
      await resolveBoardPlacement(raw, { ...context, semanticMarks: true, guidedBoard: true }),
    );
    expect(box(out.get('second')!).top).toBeGreaterThan(box(out.get('first')!).bottom);
    expect(box(out.get('third')!).top).toBeGreaterThan(box(out.get('second')!).bottom);
  });

  it('keeps guided captions attached to a growing equation and preserves the authored prefix', async () => {
    const raw = reply(
      [eq('base', 'x=1', 'next', null), say('caption', 'التعويض', 'label', 'base', 'note')],
      [{ op: 'transform', target: 'base', kind: 'representation', latex: 'x=1+2+3+4+5' }],
      [eq('long', 'x=' + '123456789'.repeat(3), 'below', 'base')],
      [say('below', 'نتيجة التعويض', 'below', 'long', 'note')],
    );
    const guided = await resolveBoardPlacement(raw, {
      ...context,
      semanticMarks: true,
      guidedBoard: true,
    });
    expect(JSON.parse(guided).program).toMatchObject({ penGestures: true, guidedBoard: true });
    const out = byId(guided);
    expect(out.get('base')!.latex).toBe('x=1');
    expect(opsOf(guided).find((op) => op.op === 'transform')!.latex).toBe('x=1+2+3+4+5');
    const base = out.get('base')!;
    const caption = box(out.get('caption')!);
    const fullRight = (base.x as number) + 'x=1+2+3+4+5'.length * unit(base.size as number);
    expect(caption.left - fullRight).toBeCloseTo(LAYOUT.sideGap, 0);
    const following = box(out.get('long')!);
    const note = box(out.get('below')!);
    expect(note.top).toBeGreaterThanOrEqual(following.bottom);
    expect(Math.abs(note.right - following.right)).toBeLessThan(2);
  });

  it('stamps guided Board metadata only in the trusted compiler and normalizes math separately', async () => {
    const input = reply([say('mixed', String.raw`قيمة 2 هي \(x^2\)`, 'next', null)]);
    const resolved = await resolveBoardPlacement(input, {
      ...context,
      semanticMarks: true,
      guidedBoard: true,
      normalizeText: (text) => text.replaceAll('2', '٢'),
      normalizeLatex: (latex) => latex,
    });
    expect(byId(resolved).get('mixed')!.text).toBe(String.raw`قيمة ٢ هي \(x^2\)`);
    const spoof = JSON.parse(input);
    spoof.program.guidedViewTops = [0];
    await expect(
      resolveBoardPlacement(JSON.stringify(spoof), { ...context, guidedBoard: true }),
    ).rejects.toMatchObject({ path: '/program/guidedViewTops' });
    delete spoof.program.guidedViewTops;
    spoof.program.guidedBoard = true;
    await expect(
      resolveBoardPlacement(JSON.stringify(spoof), {
        ...context,
        semanticMarks: true,
        guidedBoard: true,
      }),
    ).rejects.toMatchObject({ path: '/program/guidedBoard' });
  });

  it('preserves the order of an equation pair inside a right-to-left guided row', async () => {
    const raw = reply([
      say('lead', 'نحسب', 'next', null),
      eq('square', '6^2=36', 'beside', 'lead'),
      eq('product', '8(6)=48', 'beside', 'square'),
      say('tail', 'ثم نجمع', 'beside', 'product'),
    ]);
    const out = byId(
      await resolveBoardPlacement(raw, { ...context, semanticMarks: true, guidedBoard: true }),
    );
    const row = ['tail', 'square', 'product', 'lead'].map((id) => box(out.get(id)!));
    for (let i = 1; i < row.length; i++) expect(row[i - 1]!.right).toBeLessThan(row[i]!.left);
    expect(row[1]!.top).toEqual(row[2]!.top);
  });

  it('puts Arabic text beside mathematics on its right and continues other content to the left', async () => {
    const out = byId(
      await resolveBoardPlacement(
        reply([
          say('if', 'إذا كان', 'next', null),
          eq('f', 'f(x)=x^2', 'beside', 'if'),
          say('find', 'فأوجد قيمة الدالة', 'beside', 'f'),
          eq('g', 'g(x)=2x', 'next', null),
          say('why', 'لأن المدخل عدد', 'beside', 'g', 'note'),
        ]),
        context,
      ),
    );
    const [ifBox, fBox, findBox, gBox, whyBox] = ['if', 'f', 'find', 'g', 'why'].map((id) =>
      box(out.get(id)!),
    );
    // An Arabic row reads from the right margin leftward.
    expect(ifBox!.right).toBeCloseTo(LAYOUT.right, 0);
    expect(fBox!.right).toBeLessThanOrEqual(ifBox!.left - LAYOUT.sideGap + 1);
    expect(findBox!.right).toBeLessThanOrEqual(fBox!.left - LAYOUT.sideGap + 1);
    // Arabic text beside an equation goes to its right.
    expect(whyBox!.left).toBeGreaterThanOrEqual(gBox!.right + LAYOUT.sideGap - 1);
    expect(out.get('if')!.y).toBe(out.get('find')!.y);
  });

  it('moves a caption that does not fit beside its line to its own line under it', async () => {
    const long = 'x+'.repeat(30) + 'x'; // 61 characters: 1220 units, fits alone
    const out = byId(
      await resolveBoardPlacement(
        reply([
          eq('wide', long, 'next', null),
          say('note', 'هذا تعليق طويل على الخطوة كلها', 'label', 'wide', 'note'),
        ]),
        context,
      ),
    );
    const line = box(out.get('wide')!);
    const caption = box(out.get('note')!);
    expect(caption.top).toBeGreaterThanOrEqual(line.bottom);
    expect(caption.right).toBeLessThanOrEqual(LAYOUT.right);
    expect(caption.left).toBeGreaterThanOrEqual(LAYOUT.left);
  });

  it('sets a long equation smaller without editing it, and rejects one that cannot fit', async () => {
    const long = 'a+'.repeat(45); // 90 characters: 1800 units at size 40
    const out = byId(await resolveBoardPlacement(reply([eq('long', long, 'next', null)]), context));
    expect(out.get('long')!.latex).toBe(long);
    expect(out.get('long')!.size).toBeLessThan(40);
    expect(out.get('long')!.size).toBeGreaterThanOrEqual(LAYOUT.minEquationSize);
    const fitted = box(out.get('long')!);
    expect(fitted.left).toBeGreaterThanOrEqual(LAYOUT.left);
    expect(fitted.right).toBeLessThanOrEqual(LAYOUT.right);

    const tooLong = 'a+'.repeat(60); // 120 characters: wider than the board at the floor
    const error = await resolveBoardPlacement(
      reply([eq('long', tooLong, 'next', null)]),
      context,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WhiteboardWriterError);
    expect((error as Error).message).toBe(PLACEMENT_REASONS.width);
  });

  it('wraps long Arabic text inside the margins and leaves short text on one line', async () => {
    const long = Array.from({ length: 40 }, (_, i) => 'كلمة' + (i % 7)).join(' ');
    const out = byId(
      await resolveBoardPlacement(
        reply([say('short', 'نص قصير', 'next', null), say('long', long, 'below', 'short')]),
        context,
      ),
    );
    expect(out.get('short')!.text).toBe('نص قصير');
    const wrapped = out.get('long')!;
    expect(wrapped.text).toContain('\n');
    expect((wrapped.text as string).replaceAll('\n', ' ')).toBe(long);
    const lines = box(wrapped);
    expect(lines.left).toBeGreaterThanOrEqual(LAYOUT.left);
    expect(lines.right).toBeLessThanOrEqual(LAYOUT.right);
    expect(lines.top).toBeGreaterThanOrEqual(box(out.get('short')!).bottom);
  });

  it('starts below an occupied board and aligns with an earlier object it follows', async () => {
    const predecessorBoard = [
      {
        id: 'old_title',
        episodeId: 'episode-0',
        drawing: {
          op: 'write' as const,
          id: 'old_title',
          text: 'عنوان قديم',
          x: 800,
          y: 60,
          size: 52,
          anchor: 'middle' as const,
        },
      },
      {
        id: 'old_eq',
        episodeId: 'episode-0',
        drawing: {
          op: 'equation' as const,
          id: 'old_eq',
          latex: 'y=3x+8',
          x: 300,
          y: 500,
          size: 40,
        },
      },
    ];
    const out = byId(
      await resolveBoardPlacement(
        reply(
          [eq('next_line', 'y=11', 'below', 'old_eq')],
          [say('fresh', 'خطوة جديدة', 'next', null)],
        ),
        { ...context, predecessorBoard },
      ),
    );
    const priorBottom = 500 + 40 * 1.1;
    expect(out.get('next_line')!.x).toBe(300);
    expect(out.get('next_line')!.y as number).toBeGreaterThanOrEqual(
      priorBottom + LAYOUT.episodeGap,
    );
    expect(box(out.get('fresh')!).top).toBeGreaterThan(box(out.get('next_line')!).bottom);
    // Groups never reuse a number from the board.
    expect(out.get('next_line')!.groupId).not.toBe(out.get('fresh')!.groupId);
  });

  it('rejects invalid references and malformed placements with a fixed reason', async () => {
    const prior = [
      {
        id: 'old',
        episodeId: 'episode-0',
        drawing: { op: 'equation' as const, id: 'old', latex: 'x', x: 300, y: 100, size: 40 },
      },
    ];
    const cases: [string, Op[][], keyof typeof PLACEMENT_REASONS][] = [
      ['unknown target', [[eq('a', 'x', 'below', 'missing')]], 'target'],
      [
        'a target painted later',
        [[eq('a', 'x', 'below', 'b')], [eq('b', 'y', 'next', null)]],
        'target',
      ],
      ['itself', [[eq('a', 'x', 'below', 'a')]], 'target'],
      ['no target', [[eq('a', 'x', 'next', null), eq('b', 'y', 'below', null)]], 'target'],
      [
        'an erased target',
        [[eq('a', 'x', 'next', null)], [{ op: 'erase', ids: ['a'] }], [eq('b', 'y', 'below', 'a')]],
        'target',
      ],
      ['beside an earlier episode', [[say('a', 'نص', 'beside', 'old')]], 'episode'],
      [
        'inside a write',
        [[say('a', 'نص', 'next', null), say('b', 'نص', 'inside', 'a')]],
        'container',
      ],
      [
        'place on a rect',
        [[{ op: 'rect', id: 'r', x: 100, y: 100, w: 300, h: 100, place: place('next') }]],
        'operation',
      ],
      [
        'coordinates with place',
        [[{ ...eq('a', 'x', 'next', null), x: 100, y: 100 }]],
        'coordinates',
      ],
      ['an unknown role', [[eq('a', 'x', 'next', null, 'heading')]], 'role'],
      ['an unknown relation', [[eq('a', 'x', 'under', 'old')]], 'relation'],
    ];
    for (const [name, groups, reason] of cases) {
      const error = await resolveBoardPlacement(reply(...groups), {
        ...context,
        predecessorBoard: prior,
      }).catch((e: unknown) => e);
      expect(error, name).toBeInstanceOf(WhiteboardWriterError);
      const writerError = error as WhiteboardWriterError;
      expect(writerError.code, name).toBe('WHITEBOARD_WRITER_INVALID_PROGRAM');
      expect(writerError.message, name).toBe(PLACEMENT_REASONS[reason]);
      expect(writerError.path, name).toMatch(
        /^\/program\/steps\/\d+\/sentences\/\d+\/parts\/\d+\/ops\/\d+/,
      );
      // The fixed reason reaches the corrective prompt; model text never does.
      expect(describeRejection(writerError).reason, name).toBe(PLACEMENT_REASONS[reason]);
    }
  });

  it('places content inside a container and grows the frame to hold it', async () => {
    const out = byId(
      await resolveBoardPlacement(
        reply([
          { op: 'rect', id: 'frame', x: 300, y: 120, w: 900, h: 60 },
          say('term', 'الدالة', 'inside', 'frame', 'title'),
          say('meaning', 'علاقة تربط كل مدخل بمخرج واحد فقط', 'below', 'term'),
        ]),
        context,
      ),
    );
    const frame = out.get('frame')!;
    expect(frame.x).toBe(300);
    expect(frame.y).toBe(120);
    expect(frame.h as number).toBeGreaterThan(60);
    for (const id of ['term', 'meaning']) {
      const inner = box(out.get(id)!);
      expect(inner.left).toBeGreaterThanOrEqual(300 + LAYOUT.frameX - 1);
      expect(inner.right).toBeLessThanOrEqual(1200 - LAYOUT.frameX + 1);
      expect(inner.top).toBeGreaterThanOrEqual(120);
      expect(inner.bottom).toBeLessThanOrEqual(120 + (frame.h as number));
    }
  });

  it('keeps placed lines clear of coordinate drawings in the same episode', async () => {
    const out = byId(
      await resolveBoardPlacement(
        reply([
          { op: 'rect', id: 'figure', x: 56, y: 40, w: 1488, h: 420 },
          eq('after', 'y=2x', 'next', null),
        ]),
        context,
      ),
    );
    expect(out.get('figure')).toMatchObject({ x: 56, y: 40, w: 1488, h: 420 });
    expect(out.get('after')!.y as number).toBeGreaterThanOrEqual(460 + LAYOUT.clearance);
  });

  it('is deterministic and keeps group ids stable per episode and apart across episodes', async () => {
    const first = await resolveBoardPlacement(solution(), context);
    expect(await resolveBoardPlacement(solution(), context)).toBe(first);
    const other = byId(await resolveBoardPlacement(solution(), { episodeId: 'episode-2' }));
    const section = byId(await resolveBoardPlacement(solution(), { ...context, sectionIndex: 1 }));
    const group = byId(first).get('orig')!.groupId;
    expect(other.get('orig')!.groupId).not.toBe(group);
    expect(section.get('orig')!.groupId).not.toBe(group);
    const taken = [
      {
        id: 'x',
        episodeId: 'e0',
        drawing: {
          op: 'line' as const,
          id: 'x',
          groupId: group as `wbg_${number}`,
          x1: 60,
          y1: 60,
          x2: 90,
          y2: 60,
        },
      },
    ];
    const shifted = byId(
      await resolveBoardPlacement(solution(), { ...context, predecessorBoard: taken }),
    );
    expect(shifted.get('orig')!.groupId).not.toBe(group);
  });

  it('changes layout fields only: ids, text, colour, cues and order stay as written', async () => {
    const input = solution();
    const out = await resolveBoardPlacement(input, context);
    const strip = (raw: string) =>
      JSON.stringify(JSON.parse(raw), (key, value) =>
        ['x', 'y', 'size', 'anchor', 'groupId', 'place', 'role', 'color', 'underline'].includes(key)
          ? undefined
          : value,
      );
    expect(strip(out)).toBe(strip(input));
    // Normalisation, when the Writer path supplies it, is applied once and kept.
    const normal = byId(
      await resolveBoardPlacement(input, { ...context, normalizeText: (t) => t.replace('6', '٦') }),
    );
    expect(normal.get('sub_l')!.text).toBe('عوّض ٦ مكان x');
  });
});

describe('the Writer path of a math-board-8 lesson', () => {
  const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
  const options = async (overrides: Record<string, unknown> = {}) => {
    const { readFileSync } = await import('node:fs');
    return {
      episodeId: 'episode-1',
      language: 'ar-SA',
      digitStyle: 'arabic-indic',
      subjectCode: 'MATH',
      resolvedSkills: [
        {
          ...primary,
          definition: readFileSync(
            'skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
            'utf8',
          ),
        },
      ],
      flowContext: {
        teachingModelKey: 'g5',
        teachingModelVersion: 'g5.v16',
        stageKey: 'outcome_visual_explanations',
        flowIndex: 1,
        instructions: readFileSync('tests/fixtures/whiteboard-writer/g5-v16-math.txt', 'utf8'),
      },
      whiteboardInstructionProfile: 'math-board-8',
      ...overrides,
    } as never;
  };
  const outline = {
    id: 'outline',
    type: 'whiteboard-episode',
    order: 3,
    title: 'مثال',
    teachingRole: 'worked_example',
    description: 'مثال',
    keyPoints: [],
    sourceContentUnitIds: ['line'],
    teachingSkills: { classification: 'instructional', primary },
  } as never;

  it('asks for the placed form and hands the parser coordinates, on a first write and a replay', async () => {
    const { generateClassroomWhiteboardEpisode } =
      await import('@/lib/server/classroom-generation');
    const call = vi.fn(async () => solution());
    const first = await generateClassroomWhiteboardEpisode(outline, call as never, await options());
    expect(call).toHaveBeenCalledTimes(1);
    expect((call.mock.calls[0] as unknown[])[3]).toBe('episode_placed');
    const ink = first.content.program.steps.flatMap((step) => step.ops);
    expect(ink.every((op) => !('place' in op) && !('role' in op))).toBe(true);
    const orig = ink.find((op) => 'id' in op && op.id === 'orig');
    expect(orig).toMatchObject({ op: 'equation', anchor: 'start', size: 40 });
    expect(orig && 'groupId' in orig && orig.groupId).toMatch(/^wbg_\d+$/);
    // The same reply saved on a checkpoint replays to the very same board, with no call.
    const silent = vi.fn();
    const replayed = await generateClassroomWhiteboardEpisode(
      outline,
      silent as never,
      await options({
        recoveryScene: {
          reuse: vi.fn().mockResolvedValue(solution()),
          record: vi.fn(),
          commit: vi.fn(),
          replayQuizCall: vi.fn(),
        },
      }),
    );
    expect(silent).not.toHaveBeenCalled();
    expect(replayed.content).toEqual(first.content);
  });

  it('rejects a new coordinate reply under math-board-8 and says why, but replays a saved one', async () => {
    const { generateClassroomWhiteboardEpisode } =
      await import('@/lib/server/classroom-generation');
    const coordinate = reply([
      { op: 'write', id: 't', text: 'مثال 4', x: 1300, y: 80, size: 56, anchor: 'middle' },
      { op: 'equation', id: 'a', latex: 'x=1', x: 640, y: 200, size: 40, anchor: 'start' },
    ]);
    // A model that keeps answering in coordinates never gets a board.
    const call = vi.fn(async () => coordinate);
    await expect(
      generateClassroomWhiteboardEpisode(outline, call as never, await options()),
    ).rejects.toThrow();
    expect(call.mock.calls.length).toBeGreaterThan(1);
    const second = call.mock.calls[1] as unknown as string[];
    expect(second[1] + second[2]).toContain(PLACEMENT_REASONS.label);
    // A checkpoint accepted before is reused as it was: recovery stays compatible.
    const silent = vi.fn();
    const replayed = await generateClassroomWhiteboardEpisode(
      outline,
      silent as never,
      await options({
        recoveryScene: {
          reuse: vi.fn().mockResolvedValue(coordinate),
          record: vi.fn(),
          commit: vi.fn(),
          replayQuizCall: vi.fn(),
        },
      }),
    );
    expect(silent).not.toHaveBeenCalled();
    expect(replayed.content.program.steps[0]!.ops[1]).toMatchObject({ x: 640, y: 200 });
  });

  it('keeps the coordinate contract for every other profile', async () => {
    const { generateClassroomWhiteboardEpisode } =
      await import('@/lib/server/classroom-generation');
    const coordinate = reply([
      { op: 'equation', id: 'a', latex: 'x=1', x: 200, y: 100, size: 40, anchor: 'start' },
    ]);
    const call = vi.fn(async () => coordinate);
    const result = await generateClassroomWhiteboardEpisode(
      outline,
      call as never,
      await options({ whiteboardInstructionProfile: 'math-board-7-persona' }),
    );
    expect((call.mock.calls[0] as unknown[])[3]).toBe('episode');
    expect(result.content.program.steps[0]!.ops[0]).toMatchObject({ x: 200, y: 100 });
    // A placed reply under a coordinate profile is not resolved: the parser rejects it.
    const placed = vi.fn(async () => solution());
    await expect(
      generateClassroomWhiteboardEpisode(
        outline,
        placed as never,
        await options({ whiteboardInstructionProfile: 'math-board-7-persona' }),
      ),
    ).rejects.toThrow();
  });
});

describe('placed Writer contract', () => {
  it('names placed formats so dispatch, normalisation and instructions still recognise them', () => {
    expect(episodeFormat(true, true, true)).toBe('episode_placed_checks_reports');
    expect(episodeFormat(false, false, true)).toBe('episode_placed');
    expect(episodeFormat(true, false)).toBe('episode_checks');
  });

  it('accepts the placed example and rejects coordinates on a placed element', () => {
    const schema = boardSchema('episode_placed_checks');
    const ok = {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        episodeId: 'e',
        title: 't',
        lang: 'ar-SA',
        steps: [
          {
            id: 's',
            title: 't',
            sentences: [
              {
                id: 'n',
                parts: [
                  {
                    text: 'نعوّض',
                    ops: [
                      {
                        op: 'equation',
                        id: 'eq2',
                        latex: 'f(6)=(6)^2+8(6)-24',
                        color: null,
                        place: { relation: 'below', target: 'eq1' },
                        role: 'step',
                      },
                      {
                        op: 'write',
                        id: 'w',
                        text: 'أ',
                        x: 800,
                        y: 60,
                        size: 30,
                        anchor: 'middle',
                        color: null,
                        groupId: null,
                        underline: null,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      checks: [],
    };
    expect(schema.safeParse(ok).success).toBe(true);
    const mixed = structuredClone(ok);
    (mixed.program.steps[0]!.sentences[0]!.parts[0]!.ops[0] as Op).x = 100;
    expect(schema.safeParse(mixed).success).toBe(false);
    // Only a figure label keeps the coordinate form: an ordinary title at body size does not.
    for (const size of [null, 40, 56]) {
      const title = structuredClone(ok);
      (title.program.steps[0]!.sentences[0]!.parts[0]!.ops[1] as Op).size = size;
      expect(schema.safeParse(title).success).toBe(false);
    }
    // The coordinate formats never accept place or role.
    expect(boardSchema('episode_checks').safeParse(ok).success).toBe(false);
  });

  it('keeps place and role through transport cleaning only for a placed reply', () => {
    const row = () => ({
      program: {
        steps: [
          {
            sentences: [
              {
                parts: [
                  {
                    text: 'a',
                    ops: [
                      {
                        op: 'write',
                        id: 'w',
                        text: 'نص',
                        role: 'body',
                        place: { relation: 'next', target: null },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    const cleaned = (placed: boolean) =>
      JSON.stringify(cleanWriterFields(row(), false, () => {}, placed));
    expect(cleaned(true)).toContain('"role":"body"');
    expect(cleaned(false)).not.toContain('"role"');
  });
});

// End to end with the board font and KaTeX in Chromium, through the parser and the same
// later passes a generation and a resumed run apply. Run with WHITEBOARD_RTL_BROWSER=1.
/** The rendered "=" of each equation as the player draws it: KaTeX MathML at its size. */
async function renderedEquals(ops: Op[]) {
  const { readFileSync } = await import('node:fs');
  const katex = (await import('katex')).default;
  const { chromium } = await import('playwright-core');
  const font = readFileSync(
    'packages/@openmaic/whiteboard-runtime/assets/fonts/PlaypenSansArabic[wght].ttf',
  );
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1600 } });
    await page.setContent(
      '<style>@font-face{font-family:Board;src:url(data:font/ttf;base64,' +
        font.toString('base64') +
        ')}body{margin:0}</style>',
    );
    const rows = ops.map((op) => ({
      x: op.x as number,
      y: op.y as number,
      size: op.size as number,
      html: katex.renderToString(op.latex as string, {
        output: 'mathml',
        throwOnError: true,
        trust: false,
        maxExpand: 1000,
        maxSize: 50,
      }),
    }));
    return await page.evaluate((rows) => {
      return rows.map((row) => {
        const div = document.createElement('div');
        div.setAttribute('dir', 'ltr');
        div.style.cssText = `position:absolute;left:${row.x}px;top:${row.y}px;display:inline-block;width:max-content;font-size:${row.size}px`;
        div.innerHTML = row.html;
        document.body.append(div);
        const sign = [...div.querySelectorAll('mo')].find((mo) => mo.textContent?.trim() === '=');
        const r = sign!.getBoundingClientRect();
        return r.left + r.width / 2;
      });
    }, rows);
  } finally {
    await browser.close();
  }
}

describe.runIf(browser)('relational layout with real measurement', () => {
  it('keeps real Arabic headings clear of short MathML rows and the answer frame in the guided player', async () => {
    const { chromium } = await import('playwright-core');
    const { getRuntimeDocument } =
      await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
    const engine = await chromium.launch({
      headless: true,
      executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
    });
    measured.real = true;
    try {
      const raw = reply(
        [eq('middle', '20c+20c=40c', 'next', null)],
        [say('expand', 'فك الأقواس', 'below', 'middle', 'step')],
        [eq('expanded', '=25c^2+40c+16+40c+32-24', 'below', 'expand')],
        [say('collect', 'جمع الحدود المتشابهة', 'below', 'expanded', 'step')],
        [
          eq('terms', '40c+40c=80c', 'below', 'collect'),
          eq('constants', '16+32-24=24', 'beside', 'terms'),
        ],
        [eq('answer', 'f(5c+4)=25c^2+80c+24', 'below', 'terms', 'result')],
      );
      const resolved = await resolveBoardPlacement(raw, {
        ...context,
        semanticMarks: true,
        guidedBoard: true,
      });
      const episodeId = context.episodeId;
      const cue = { sentenceId: 'spoken', text: 'هنا' };
      const ops = [
        ...opsOf(resolved),
        {
          op: 'mark',
          id: 'frame',
          style: 'box',
          target: { id: 'answer' },
          persistence: 'persistent',
        },
      ].map((op) => ({ ...op, cue }));
      const program = {
        episodeId,
        title: 'مثال',
        lang: 'ar-SA',
        penGestures: true,
        guidedBoard: true,
        steps: [
          {
            id: 'step',
            title: 'الحل',
            say: 'هنا',
            sentences: [{ id: 'spoken', text: 'هنا' }],
            ops,
          },
        ],
      };
      const timeline = {
        entries: ops.map((_, opIndex) => ({
          kind: 'op',
          stepId: 'step',
          opIndex,
          sentenceId: 'spoken',
          startMs: opIndex * 2000,
          endMs: opIndex * 2000 + 1400,
        })),
      };
      const page = await engine.newPage({ viewport: { width: 1600, height: 900 } });
      await page.setContent(getRuntimeDocument('guided-board', true, false, true).html);
      const gaps = await page.evaluate(
        async (episode) => {
          const runtime = (
            window as unknown as {
              __wb: {
                loadEpisodes(episodes: unknown[]): Promise<void>;
                setPaused(value: boolean): void;
                seekTo(id: string, sentence: string, time: number): Promise<void>;
              };
            }
          ).__wb;
          await runtime.loadEpisodes([episode]);
          runtime.setPaused(true);
          await runtime.seekTo(
            episode.episodeId,
            'spoken',
            episode.timeline.entries.length * 2000 - 500,
          );
          await document.fonts.ready;
          const box = (id: string) => {
            const group = document.querySelector(
              '[data-id="' + id + '"], [data-semantic-mark="' + id + '"]',
            )!;
            return (group.querySelector('math, text') ?? group).getBoundingClientRect();
          };
          const rows = ['middle', 'expand', 'expanded', 'collect', 'terms', 'frame'].map(box);
          return [
            ...rows.slice(1).map((row, i) => row.top - rows[i]!.bottom),
            // This is also a direction check. Algebraic terms precede constants.
            box('constants').left - box('terms').right,
          ];
        },
        { episodeId, program, timeline },
      );
      for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(LAYOUT.clearance);
    } finally {
      measured.real = false;
      await engine.close();
    }
  }, 60000);

  it('measures and wraps actual guided HTML MathML without splitting a TeX run', async () => {
    const { measureBoardInk } = await vi.importActual<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    const { boardMeasurement } =
      await import('@/lib/server/teaching-package/whiteboard-episode/checker');
    const formula = String.raw`\(\frac{123456789}{123456789}\)`;
    const text = `نكتب ${formula} ثم نوضح النتيجة`;
    const op = {
      op: 'write' as const,
      id: 'inline',
      x: 0,
      y: 0,
      size: 40,
      text,
      anchor: 'middle' as const,
    };
    const natural = { ...op };
    await measureBoardInk([
      { op: natural, guidedBoard: true },
      { op, guidedBoard: true, maxWidth: 300 },
    ]);
    expect(boardMeasurement(natural)!.height).toBeGreaterThan(52);
    expect(op.text).toContain(formula);
    expect(op.text).toContain('\n');
    expect(boardMeasurement(op)!.width).toBeLessThanOrEqual(301);
    expect(boardMeasurement(op)!.height).toBeGreaterThan(boardMeasurement(natural)!.height);
  });

  /** Engine, parser, later layout passes and the technical check, as generation runs. */
  async function boardOf(raw: string) {
    const { layoutEpisode, checkMeasuredEpisode } =
      await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    const resolved = await resolveBoardPlacement(raw, context);
    const parsed = parseWhiteboardEpisodeResponse(resolved, {
      episodeId: 'episode-1',
      language: 'ar-SA',
    });
    const placed = await layoutEpisode(parsed.content, [], false, 'initial');
    expect(placed).toEqual(parsed.content);
    const checked = await checkMeasuredEpisode(structuredClone(placed), []);
    return {
      ops: byId(resolved),
      findings: checked.findings.map((f) => f.code),
      severities: checked.findings.map((f) => [f.code, f.severity, f.objectIds]),
    };
  }

  it('places below moved and replaced elements and rejects a container grown into a rect', async () => {
    measured.real = true;
    try {
      const moved = await boardOf(
        reply(
          [eq('eq1', 'x+1=5', 'next', null)],
          [{ op: 'transform', target: 'eq1', kind: 'geometric', dx: 0, dy: 48 }],
          [eq('eq2', 'x=4', 'below', 'eq1')],
        ),
      );
      expect(moved.findings).toEqual([]);
      const tall = 'x=\\frac{\\frac{1}{2}}{\\frac{3}{4}}+\\frac{5}{6}+\\frac{7}{8}+\\frac{9}{10}';
      const replaced = await boardOf(
        reply(
          [eq('r1', 'x=1', 'next', null)],
          [{ op: 'transform', target: 'r1', kind: 'equivalence', latex: tall }],
          [eq('r2', 'y=2', 'below', 'r1'), say('r2_l', 'تعويض', 'label', 'r2', 'note')],
        ),
      );
      expect(replaced.findings).not.toContain('WHITEBOARD_LAYOUT_OVERLAP');
      // The checker estimates a replacement by its characters (it never measures one) and
      // only warns. Measured, the replacement stays inside the margins and clear of r2.
      expect(replaced.severities.filter(([code]) => code !== 'WHITEBOARD_OUT_OF_BOUNDS')).toEqual(
        [],
      );
      for (const [, severity, ids] of replaced.severities) {
        expect(severity).toBe('warning');
        expect(ids).toEqual(['r1']);
      }
      const { measureBoardInk } = await vi.importActual<
        typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
      >('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
      const r1 = replaced.ops.get('r1')!;
      const now = { op: 'equation', id: 'r1#now', x: 0, y: 0, size: r1.size, latex: tall };
      await measureBoardInk([{ op: now as never }]);
      const { boardMeasurement } =
        await import('@/lib/server/teaching-package/whiteboard-episode/checker');
      const real = boardMeasurement(now as never)!;
      expect((r1.x as number) + real.width).toBeLessThanOrEqual(LAYOUT.right + 1);
      expect((r1.y as number) + real.height).toBeLessThan(replaced.ops.get('r2')!.y as number);
      await expect(
        resolveBoardPlacement(
          reply(
            [
              { op: 'rect', id: 'box1', x: 200, y: 100, w: 700, h: 80 },
              { op: 'rect', id: 'box2', x: 200, y: 200, w: 700, h: 150 },
            ],
            [say('t', 'تعريف الدالة', 'inside', 'box1', 'title')],
            [say('d1', 'علاقة تربط كل مدخل بمخرج واحد فقط', 'below', 't')],
          ),
          context,
        ),
      ).rejects.toMatchObject({ message: PLACEMENT_REASONS.grow });
      const contained = await boardOf(
        reply(
          [
            { op: 'rect', id: 'box1', x: 200, y: 100, w: 700, h: 80 },
            { op: 'rect', id: 'box2', x: 200, y: 700, w: 700, h: 150 },
          ],
          [say('t', 'تعريف الدالة', 'inside', 'box1', 'title')],
          [say('d1', 'علاقة تربط كل مدخل بمخرج واحد فقط', 'below', 't')],
          [eq('after', 'f(x)=x^2+8x-24', 'next', null)],
        ),
      );
      expect(contained.findings).toEqual([]);
    } finally {
      measured.real = false;
    }
  }, 60000);

  it('lines up the rendered "=" of every step, with and without a shrunk line', async () => {
    measured.real = true;
    try {
      const long = 'g(5c+4)=(5c+4)^2+8(5c+4)-24+(5c+4)^2+8(5c+4)-24+(5c+4)^2+8(5c+4)-24';
      const cases = [
        [
          eq('a0', 'f(6)=(6)^2+8(6)-24', 'next', null),
          eq('a1', '=36+48-24', 'below', 'a0'),
          eq('a2', '=60', 'below', 'a1', 'result'),
        ],
        [
          eq('b0', long, 'next', null),
          eq('b1', '=25c^2+40c+16+40c+32-24+25c^2+40c+16', 'below', 'b0'),
          eq('b2', '=50c^2+120c+40', 'below', 'b1', 'result'),
        ],
        [
          eq('c0', 'h(x)=\\frac{x^2+1}{x-1}', 'next', null, 'body'),
          eq('c1', '=\\frac{(x+1)^2-2x}{x-1}', 'below', 'c0'),
          eq('c2', '=x+1+\\frac{2}{x-1}', 'below', 'c1', 'result'),
        ],
      ];
      for (const lines of cases) {
        const { ops, findings } = await boardOf(reply(...lines.map((line) => [line])));
        expect(findings).toEqual([]);
        const placed = lines.map((line) => ops.get(line.id)!);
        const centres = await renderedEquals(placed);
        // Whole-unit positions: within one unit of the first line's "=".
        for (const centre of centres.slice(1))
          expect(Math.abs(centre - centres[0]!)).toBeLessThanOrEqual(1);
      }
    } finally {
      measured.real = false;
    }
  }, 120000);

  it('passes the technical check and survives every later layout pass unchanged', async () => {
    measured.real = true;
    try {
      const { layoutEpisode, checkMeasuredEpisode, settleSavedEpisode } =
        await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
      const raw = reply(
        [say('title', 'مثال 4', 'next', null, 'title')],
        [
          say('if', 'إذا كان', 'below', 'title'),
          eq('f', 'f(x)=x^2+8x-24', 'beside', 'if'),
          say('find', '، فأوجد قيمة الدالة في كلّ مما يأتي:', 'beside', 'f'),
        ],
        [
          eq('orig', 'f(x)=x^2+8x-24', 'next', null),
          say('orig_l', 'الدالة الأصلية', 'label', 'orig', 'note'),
        ],
        [
          eq('sub', 'f(5c+4)=(5c+4)^2+8(5c+4)-24', 'below', 'orig'),
          say('sub_l', 'عوّض (5c + 4) مكان x', 'label', 'sub', 'note'),
        ],
        [
          eq('s1', '=25c^2+40c+16+40c+32-24', 'below', 'sub'),
          say(
            's1_l',
            'فك الأقواس (5c + 4)² و 8(5c + 4) ثم اجمع الحدود المتشابهة',
            'label',
            's1',
            'note',
          ),
        ],
        [
          eq('res', '=25c^2+80c+24', 'below', 's1', 'result'),
          say('res_l', 'بسّط', 'label', 'res', 'note'),
        ],
        [
          say(
            'long',
            Array.from({ length: 30 }, (_, i) => 'نكمل الشرح خطوة ' + i).join(' '),
            'next',
            null,
          ),
        ],
      );
      const resolved = await resolveBoardPlacement(raw, context);
      expect(await resolveBoardPlacement(raw, context)).toBe(resolved);
      const parsed = parseWhiteboardEpisodeResponse(resolved, {
        episodeId: 'episode-1',
        language: 'ar-SA',
      });
      const placed = await layoutEpisode(parsed.content, [], false, 'initial');
      // The later passes leave grouped, engine-placed ink exactly where the engine put it.
      expect(placed).toEqual(parsed.content);
      const checked = await checkMeasuredEpisode(structuredClone(placed), []);
      expect(checked.verdict).toBe('pass');
      expect(checked.findings).toEqual([]);
      expect(settleSavedEpisode(structuredClone(placed), [])).toEqual(placed);
      expect(await layoutEpisode(structuredClone(placed), [], false, 'saved')).toEqual(placed);
      // On an occupied board: the next episode starts below it, and the flow moves nothing.
      const prior: WhiteboardEpisodeContent[] = [placed];
      const board = placed.program.steps
        .flatMap((step) => step.ops)
        .flatMap((op) => ('id' in op ? [{ id: op.id, episodeId: 'episode-1', drawing: op }] : []));
      const nextRaw = reply([
        eq('again', 'f(1)=1+8-24', 'below', 'orig'),
        say('again_l', 'عوّض 1 مكان x', 'label', 'again', 'note'),
      ]).replaceAll('episode-1', 'episode-2');
      const nextResolved = await resolveBoardPlacement(nextRaw, {
        episodeId: 'episode-2',
        predecessorBoard: board as never,
      });
      const next = parseWhiteboardEpisodeResponse(nextResolved, {
        episodeId: 'episode-2',
        language: 'ar-SA',
        predecessorObjectIds: board.map(({ id }) => id),
      });
      const nextPlaced = await layoutEpisode(next.content, prior, false, 'initial');
      expect(nextPlaced).toEqual(next.content);
      const nextChecked = await checkMeasuredEpisode(structuredClone(nextPlaced), prior);
      expect(nextChecked.findings).toEqual([]);
      const again = nextPlaced.program.steps[0]!.ops.find((op) => 'id' in op && op.id === 'again');
      const orig = placed.program.steps[0]!.ops.find((op) => 'id' in op && op.id === 'orig');
      expect(again && 'x' in again && again.x).toBe(orig && 'x' in orig && orig.x);
    } finally {
      measured.real = false;
    }
  }, 60000);
});
