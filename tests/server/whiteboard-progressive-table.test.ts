import { describe, expect, it, vi } from 'vitest';
import { registerBoardMeasurement } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { resolveBoardPlacement } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
const calls = vi.hoisted(() => vi.fn());

vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', () => ({
  measureBoardInk: async (entries: { op: Parameters<typeof registerBoardMeasurement>[0] }[]) => {
    for (const { op } of entries) {
      calls(op);
      if (op.op === 'write') {
        registerBoardMeasurement(op, { width: op.text.length * 16, height: 45 });
        continue;
      }
      if (op.op !== 'table') throw new Error('Expected column probe');
      const size = op.size ?? 32;
      const columnWidths = op.rows[0]!.map((_, c) =>
        Math.max(size * 2, ...op.rows.map((row) => row[c]!.length * 16 + size)),
      );
      registerBoardMeasurement(op, {
        columnWidths,
        width: columnWidths.reduce((a, b) => a + b, 0),
        height: op.rows.length * size * 1.65,
      });
    }
  },
}));

const context = { episodeId: 'progressive-test', blockLayout: true };
const table = {
  op: 'table',
  id: 'table',
  rows: [
    ['السؤال', 'الجواب'],
    ['1', ''],
  ],
  place: { relation: 'next' },
};
const cell = { op: 'cell', target: 'table', row: 1, column: 1, text: 'long answer' };
const raw = (...steps: unknown[][]) =>
  JSON.stringify({
    program: { lang: 'ar', steps: steps.map((ops) => ({ ops })) },
  });
describe('progressive table placement', () => {
  it('measures the full rows while emitting the answer only at its later cue and keeping RTL coordinates', async () => {
    const move = { op: 'transform', target: 'table', kind: 'geometric', dx: 50, dy: 20 };
    const input = raw([table], [move], [cell], [{ op: 'erase', ids: ['table'] }]);
    calls.mockClear();
    const result = JSON.parse(await resolveBoardPlacement(input, context));
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls.mock.calls[0]![0].rows[1][1]).toBe('long answer');
    const [first, moved, reveal, erase] = result.program.steps.map(
      (step: { ops: unknown[] }) => step.ops,
    );
    expect(JSON.stringify(first)).not.toContain('long answer');
    expect(first[0]).toMatchObject({
      op: 'rect',
      id: 'table',
      w: 336,
      groupId: expect.stringMatching(/^wbg_\d+$/),
    });
    expect(reveal).toEqual([
      expect.objectContaining({
        op: 'write',
        text: 'long answer',
        x: first[0].x + 154,
        y: first[0].y + 77.6,
        groupId: first[0].groupId,
        anchor: 'middle',
      }),
    ]);
    expect(moved.map((op: { target: string }) => op.target)).toEqual(
      first.map((op: { id: string }) => op.id),
    );
    expect(erase[0].ids).toEqual([...first, ...reveal].map((op: { id: string }) => op.id));
  });

  it('names a source in a growing table by the writing in that cell', async () => {
    const line = (from: unknown) => ({
      op: 'write',
      id: 'line',
      text: 'so',
      role: 'body',
      place: { relation: 'next' },
      from,
    });
    const sources = async (from: unknown) => {
      const input = raw([{ ...table, from: null }], [{ ...cell, from: null }], [line([from])]);
      const result = JSON.parse(
        await resolveBoardPlacement(input, { ...context, boardLinks: true, semanticMarks: true }),
      );
      const ink = result.program.steps[0].ops.concat(result.program.steps[1].ops);
      const text = (id: string) => ink.find((op: { id: string }) => op.id === id)?.text;
      const [{ target }] = result.program.boardLinks.links.at(-1).sources;
      return { ...target, members: target.members.map(text) };
    };
    expect(await sources({ id: 'table', row: 1, column: 1 })).toEqual({
      id: 'table',
      members: ['long answer'],
    });
    expect(await sources({ id: 'table', row: 1 })).toEqual({
      id: 'table',
      members: ['1', 'long answer'],
    });
  });

  it('resolves a math gesture to the revealed statement, never another cell or the grid', async () => {
    const formula = String.raw`\(\angle 3\cong\angle 1\)`;
    const grid = { ...table, rows: [['العبارة', 'المبرر'], ['', formula]], from: null };
    const reveal = { ...cell, column: 0, text: formula, from: null };
    const mark = {
      op: 'mark',
      id: 'point',
      style: 'circle',
      persistence: 'temporary',
      target: { id: table.id, row: 1, column: 0, math: String.raw`\angle 1` },
    };
    const place = (input: string) =>
      resolveBoardPlacement(input, {
        ...context,
        boardLinks: true,
        guidedBoard: true,
        semanticMarks: true,
      });
    const input = raw([grid], [reveal], [mark]);
    const placed = await place(input);
    const steps = JSON.parse(placed).program.steps;
    const ink = steps[1].ops[0];
    expect(ink).toMatchObject({ op: 'write', text: formula });
    expect(steps[2].ops[0].target).toEqual({ ...mark.target, members: [ink.id] });
    expect(await place(input)).toEqual(placed);
    await expect(place(raw([grid], [mark], [reveal]))).rejects.toThrow();
    const ambiguous = { ...reveal, text: formula + ' ' + formula };
    await expect(place(raw([grid], [ambiguous], [mark]))).rejects.toThrow(/pen target/);
    const missing = { ...reveal, text: String.raw`\(\angle 10\)` };
    await expect(place(raw([grid], [missing], [mark]))).rejects.toThrow(/pen target/);
  });

  it('keeps an ordinary table native', async () => {
    const result = JSON.parse(await resolveBoardPlacement(raw([table]), context));
    expect(result.program.steps[0].ops).toMatchObject([{ op: 'table', rows: table.rows }]);
  });

  it.each([
    [[cell], [table]],
    [[table, cell]],
    [[table], [{ ...cell, column: 0 }]],
    [[table], [cell], [cell]],
    [[table], [{ op: 'erase', ids: ['table'] }], [cell]],
    [[table], [{ ...cell, row: 3 }]],
    [[table], [{ ...cell, text: '' }]],
    [[table], [{ ...cell, latex: 'invalid' }]],
  ])('rejects invalid reveals before placement %#', async (...steps) => {
    calls.mockClear();
    await expect(resolveBoardPlacement(raw(...steps), context)).rejects.toThrow();
    expect(calls).not.toHaveBeenCalled();
  });
});
