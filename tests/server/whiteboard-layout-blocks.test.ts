import { describe, expect, it, vi } from 'vitest';
import { parseWhiteboardEpisodeResponse } from '@openmaic/generation';
import { registerBoardMeasurement } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  LAYOUT,
  PLACEMENT_REASONS,
  resolveBoardPlacement,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';

vi.mock(
  '@/lib/server/teaching-package/whiteboard-episode/measured-layout',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
      >();
    return {
      ...actual,
      measureBoardInk: async (entries: Parameters<typeof actual.measureBoardInk>[0]) => {
        for (const { op } of entries) {
          const size = op.size ?? 40;
          if (op.op === 'table') {
            registerBoardMeasurement(op, {
              width: tableWidth(op.rows, size),
              columnWidths: op.rows[0]!.map((_, i) =>
                tableWidth(
                  op.rows.map((row) => [row[i]!]),
                  size,
                ),
              ),
              height: op.rows.length * size * 1.65,
            });
          } else {
            const value = op.op === 'equation' ? op.latex : op.text;
            const width = (value.length * size) / 2;
            registerBoardMeasurement(op, { width, height: size * 1.1 });
          }
        }
      },
    };
  },
);

function tableWidth(rows: string[][], size: number) {
  return rows[0]!.reduce(
    (sum, _, i) =>
      sum + Math.max(size * 2, ...rows.map((row) => (row[i]!.length * size) / 2 + size)),
    0,
  );
}

type Op = Record<string, unknown>;
const place = (relation = 'next', target: string | null = null) => ({ relation, target });
const table = (
  id: string,
  rows: string[][],
  relation = 'next',
  target: string | null = null,
): Op => ({
  op: 'table',
  id,
  rows,
  place: place(relation, target),
});
const image = (id: string, src: string, relation = 'next', target: string | null = null): Op => ({
  op: 'image',
  id,
  src,
  place: place(relation, target),
});
const eq = (id: string, latex: string, relation = 'next', target: string | null = null): Op => ({
  op: 'equation',
  id,
  latex,
  role: 'step',
  place: place(relation, target),
});
function reply(...groups: Op[][]) {
  return JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'phase2',
      title: 'مثال',
      lang: 'ar-SA',
      steps: [
        {
          id: 'step',
          title: 'الحل',
          sentences: groups.map((ops, i) => ({ id: 's' + i, parts: [{ text: 'نكتب هنا', ops }] })),
        },
      ],
    },
  });
}
const assets = [{ ref: 'source-diagram', width: 1000, height: 500 }, { ref: 'source-unknown' }];
const context = { episodeId: 'phase2', blockLayout: true, approvedSourceAssets: assets };
const oldContext = { episodeId: 'phase2' };
function resolvedOps(raw: string): Op[] {
  return JSON.parse(raw).program.steps.flatMap(
    (step: { sentences: { parts: { ops: Op[] }[] }[] }) =>
      step.sentences.flatMap((sentence) => sentence.parts.flatMap((part) => part.ops)),
  );
}
function rect(op: Op) {
  const x = Number(op.x);
  const y = Number(op.y);
  const size = Number(op.size);
  let width: number;
  let height: number;
  if (op.op === 'table') {
    width = tableWidth(op.rows as string[][], size);
    height = (op.rows as string[][]).length * size * 1.65;
  } else if (op.op === 'image') {
    width = Number(op.w);
    height = Number(op.h);
  } else {
    width = (String(op.latex).length * size) / 2;
    height = size * 1.1;
  }
  return { left: x, right: x + width, top: y, bottom: y + height };
}

const noOverlap = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) =>
  a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
const smallTable = [
  ['س', 'ص'],
  ['1', '2'],
];

describe('phase 2 board layout blocks', () => {
  it('measures a table from its cells, keeps logical RTL order and passes the existing parser', async () => {
    const original = [
      ['السؤال', 'الإجابة'],
      ['1', '2'],
    ];
    const raw = reply([table('t', original)], [eq('e', '1+1=2', 'below', 't')]);
    const resolved = await resolveBoardPlacement(raw, {
      ...context,
      normalizeText: (value) => value.replace('1', '١'),
    });
    const [t, e] = resolvedOps(resolved);
    expect(t).toMatchObject({
      op: 'table',
      rows: [
        ['السؤال', 'الإجابة'],
        ['١', '2'],
      ],
      size: LAYOUT.tableSize,
      groupId: expect.stringMatching(/^wbg_\d+$/),
    });
    expect(t).not.toHaveProperty('anchor');
    expect(t).not.toHaveProperty('place');
    expect(t).not.toHaveProperty('role');
    expect(e!.groupId).toBe(t!.groupId);
    expect(rect(e!).top).toBeGreaterThanOrEqual(rect(t!).bottom + LAYOUT.rowGap - 1);
    expect(
      parseWhiteboardEpisodeResponse(resolved, { episodeId: 'phase2', language: 'ar-SA' }).content
        .program.steps[0]!.ops[0],
    ).toMatchObject({ op: 'table', id: 't' });
  });

  it('preserves an approved image aspect and crop and reserves a contain box for missing dimensions', async () => {
    const crop = { x: 0.1, y: 0.2, w: 0.6, h: 0.5 };
    const raw = reply(
      [{ ...image('i', 'source-diagram'), crop, alt: 'رسم الكتاب' }],
      [image('j', 'source-unknown', 'below', 'i')],
    );
    const resolved = await resolveBoardPlacement(raw, context);
    const [i, j] = resolvedOps(resolved);
    expect(Number(i!.w) / Number(i!.h)).toBeCloseTo(2, 8);
    expect(Number(j!.w) / Number(j!.h)).toBeCloseTo(4 / 3, 8);
    expect(i).toMatchObject({ crop, alt: 'رسم الكتاب', src: 'source-diagram' });
    expect(i).not.toHaveProperty('size');
    expect(j!.groupId).toBe(i!.groupId);
    expect(rect(j!).top).toBeGreaterThanOrEqual(rect(i!).bottom + LAYOUT.rowGap - 1);
    expect(
      parseWhiteboardEpisodeResponse(resolved, {
        episodeId: 'phase2',
        language: 'ar-SA',
        approvedSourceRefs: new Set(assets.map((asset) => asset.ref)),
      }).content.program.steps[0]!.ops.map((op) => op.op),
    ).toEqual(['image', 'image']);
  });

  it('rejects unauthorized images, invalid crops, malformed tables, missing ids and authored block coordinates', async () => {
    for (const [op, message] of [
      [image('unauthorized', 'https://example.invalid/p.png'), PLACEMENT_REASONS.imageSource],
      [
        { ...image('invalid', 'source-diagram'), crop: { x: 0.8, y: 0.2, w: 0.5, h: 0.5 } },
        PLACEMENT_REASONS.imageCrop,
      ],
      [table('ragged', [['1', '2'], ['3']]), PLACEMENT_REASONS.blockTable],
      [{ ...table('manual', smallTable), x: 100 }, PLACEMENT_REASONS.blockOperation],
      [{ ...image('manual', 'source-diagram'), role: 'body' }, PLACEMENT_REASONS.blockOperation],
      [{ ...table('missing', smallTable), id: '' }, PLACEMENT_REASONS.id],
      [{ ...eq('missing', 'x=1'), id: null }, PLACEMENT_REASONS.id],
      [
        { op: 'table', id: 'coord', rows: smallTable, x: 50, y: 50, size: 32 },
        PLACEMENT_REASONS.blockOperation,
      ],
      [eq('forward', 'x', 'column', 'future'), PLACEMENT_REASONS.target],
    ] as const)
      await expect(resolveBoardPlacement(reply([op]), context)).rejects.toMatchObject({ message });
  });

  it('places first comparison on the right, follows each column independently, and puts following work below both', async () => {
    const input = reply(
      [table('t', smallTable)],
      [image('i', 'source-diagram', 'column', 't')],
      [eq('r1', 'f(x)=2', 'below', 't')],
      [eq('l1', 'g(x)=3', 'below', 'i')],
      [eq('r2', '=2', 'below', 'r1')],
      [eq('l2', '=3', 'below', 'l1')],
      [eq('next', '2+3=5')],
    );
    const resolved = await resolveBoardPlacement(input, context);
    const ops = resolvedOps(resolved);
    expect(ops.map((op) => op.id)).toEqual(['t', 'i', 'r1', 'l1', 'r2', 'l2', 'next']);
    const [t, i, r1, l1, r2, l2, next] = ops;
    expect(rect(i!).right).toBeLessThan(rect(t!).left);
    expect(rect(i!).top).toBe(rect(t!).top);
    expect(r1!.groupId).toBe(t!.groupId);
    expect(r2!.groupId).toBe(t!.groupId);
    expect(l1!.groupId).toBe(i!.groupId);
    expect(l2!.groupId).toBe(i!.groupId);
    expect(i!.groupId).not.toBe(t!.groupId);
    expect(Number(r2!.x) - Number(r1!.x)).toBeCloseTo((4 * Number(r1!.size)) / 2, 0);
    expect(Number(l2!.x) - Number(l1!.x)).toBeCloseTo((4 * Number(l1!.size)) / 2, 0);
    expect(rect(next!).top).toBeGreaterThan(Math.max(rect(r2!).bottom, rect(l2!).bottom));
    for (let a = 0; a < ops.length; a++)
      for (let b = a + 1; b < ops.length; b++)
        expect(noOverlap(rect(ops[a]!), rect(ops[b]!))).toBe(true);
    expect(await resolveBoardPlacement(input, context)).toBe(resolved);
  });

  it('stacks tables when the combined minimum readable widths exceed the board', async () => {
    const wide = [
      ['a'.repeat(25), 'b'.repeat(25), 'c'.repeat(25)],
      ['1', '2', '3'],
    ];
    const resolved = resolvedOps(
      await resolveBoardPlacement(
        reply(
          [table('right', wide)],
          [table('left', wide, 'column', 'right')],
          [eq('follow', 'x=2', 'below', 'left')],
        ),
        context,
      ),
    );
    const [right, left, follow] = resolved;
    expect(Number(right!.size)).toBeGreaterThanOrEqual(LAYOUT.minTableSize);
    expect(Number(left!.size)).toBeGreaterThanOrEqual(LAYOUT.minTableSize);
    expect(rect(left!).top).toBeGreaterThan(rect(right!).bottom);
    expect(rect(follow!).top).toBeGreaterThan(rect(left!).bottom);
    expect(rect(right!).right).toBeLessThanOrEqual(LAYOUT.right + 1);
    expect(rect(left!).right).toBeLessThanOrEqual(LAYOUT.right + 1);
  });

  it('starts both columns below occupied predecessor ink without changing it', async () => {
    const prior = { op: 'rect' as const, id: 'old', x: 80, y: 100, w: 1440, h: 300 };
    const [t, i] = resolvedOps(
      await resolveBoardPlacement(
        reply([table('t', smallTable)], [image('i', 'source-diagram', 'column', 't')]),
        { ...context, predecessorBoard: [{ id: 'old', drawing: prior }] },
      ),
    );
    expect(rect(t!).top).toBeGreaterThanOrEqual(prior.y + prior.h + LAYOUT.episodeGap);
    expect(rect(t!).top).toBe(rect(i!).top);
    expect(prior).toEqual({ op: 'rect', id: 'old', x: 80, y: 100, w: 1440, h: 300 });
  });

  it('compiles progressive cells at their own cues before following equations', async () => {
    const cue = { sentenceId: 's1', text: 'نكتب هنا' };
    const cell = { op: 'cell', target: 'table', row: 1, column: 0, text: '1', cue };
    const resolved = resolvedOps(
      await resolveBoardPlacement(
        reply(
          [
            table('table', [
              ['س', 'ص'],
              ['', '2'],
            ]),
          ],
          [cell],
          [eq('result', 'x=1', 'below', 'table')],
        ),
        context,
      ),
    );
    expect(resolved.at(-2)).toMatchObject({ op: 'write', text: '1', cue });
    expect(resolved[0]).toMatchObject({ op: 'rect', groupId: expect.stringMatching(/^wbg_\d+$/) });
    expect(rect(resolved.at(-1)!).top).toBeGreaterThan(
      Number(resolved[0]!.y) + Number(resolved[0]!.h),
    );
  });

  it('fits an image inside a narrower frame and retains a readable table size', async () => {
    const frame = { op: 'rect', id: 'frame', x: 160, y: 100, w: 600, h: 150 };
    const out = resolvedOps(
      await resolveBoardPlacement(
        reply(
          [frame],
          [image('picture', 'source-diagram', 'inside', 'frame')],
          [table('details', smallTable, 'below', 'picture')],
        ),
        context,
      ),
    );
    const [container, picture, details] = out;
    expect(Number(picture!.w) / Number(picture!.h)).toBeCloseTo(2, 8);
    expect(Number(picture!.w)).toBeLessThanOrEqual(frame.w - 2 * LAYOUT.frameX);
    expect(Number(details!.size)).toBeGreaterThanOrEqual(LAYOUT.minTableSize);
    expect(picture!.groupId).toBe(container!.groupId);
    expect(details!.groupId).toBe(container!.groupId);
    expect(rect(details!).bottom).toBeLessThanOrEqual(
      frame.y + Number(container!.h) - LAYOUT.frameY + 1,
    );
    const veryWide = [['x'.repeat(100), 'y'.repeat(100)]];
    await expect(
      resolveBoardPlacement(reply([table('wide', veryWide)]), context),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.blockWidth });
  });

  it('keeps the earlier coordinate table contract and disallows new column and block relations under math-board-8', async () => {
    const coordinate = reply([
      { op: 'table', id: 'old', rows: smallTable, x: 100, y: 100, size: 32 },
    ]);
    expect(await resolveBoardPlacement(coordinate, oldContext)).toBe(coordinate);
    await expect(
      resolveBoardPlacement(reply([table('t', smallTable)]), oldContext),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.operation });
    await expect(
      resolveBoardPlacement(reply([eq('a', 'x=1')], [eq('b', 'y=2', 'column', 'a')]), oldContext),
    ).rejects.toMatchObject({ message: PLACEMENT_REASONS.relation });
  });
});
