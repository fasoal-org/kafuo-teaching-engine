import { it, expect, vi } from 'vitest';
import type { WhiteboardEpisodeContent, WhiteboardMarkOp } from '@openmaic/dsl';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { resolveBoardPlacement } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import {
  checkWhiteboardEpisode,
  registerBoardMeasurement,
} from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { foldWhiteboardWriterBoard } from '@/lib/server/teaching-package/whiteboard-episode/board-replay';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import { PEN_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/pen-targets';

vi.mock('@/lib/server/teaching-package/whiteboard-episode/measured-layout', async (original) => {
  const real =
    await original<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >();
  return {
    ...real,
    measureBoardInk: async (entries: Parameters<typeof real.measureBoardInk>[0]) => {
      for (const { op } of entries) {
        const size = op.size ?? 40;
        if (op.op === 'table')
          registerBoardMeasurement(op, {
            width: 300,
            columnWidths: [200, 100],
            height: size * 1.65 * op.rows.length,
          });
        else
          registerBoardMeasurement(op, {
            width: ((op.op === 'equation' ? op.latex : op.text).length * size) / 2,
            height: size * 1.1,
          });
      }
    },
  };
});
type Row = Record<string, unknown>;
const cue = { sentenceId: 'b', text: 'هنا' };
const eq = {
  op: 'equation',
  id: 'e',
  latex: 'f(6)=(6)^2+8(6)-24',
  role: 'body',
  place: { relation: 'next', target: null },
  cue: { sentenceId: 'a', text: 'نكتب' },
};
const mark = {
  op: 'mark',
  id: 'm',
  style: 'circle',
  target: { id: 'e', math: '6', occurrence: 2 },
  persistence: 'persistent',
  cue,
};
const config = {
  episodeId: 'board',
  blockLayout: true,
  semanticFigures: true,
  semanticMarks: true,
};
const raw = (ops: Row[]) =>
  JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'board',
      title: 'مثال',
      lang: 'ar-SA',
      steps: [
        {
          id: 's',
          title: 'درس',
          say: 'نكتب هنا',
          sentences: [
            { id: 'a', text: 'نكتب' },
            { id: 'b', text: 'هنا' },
          ],
          ops,
        },
      ],
    },
  });
async function compile(...ops: Row[]): Promise<WhiteboardEpisodeContent> {
  return JSON.parse(await resolveBoardPlacement(raw(ops), config));
}
const last = (episode: WhiteboardEpisodeContent) =>
  episode.program.steps[0]!.ops.at(-1) as WhiteboardMarkOp;
it('preserves the precise second 6 through placement, checking and writer history', async () => {
  const content = await compile(eq, mark);
  expect(last(content)).toEqual(mark);
  expect(content.program.penGestures).toBe(true);
  expect(checkWhiteboardEpisode(content).findings).toEqual([]);
  const prior = new Map();
  foldWhiteboardWriterBoard(prior, content.program);
  expect(prior.size).toBe(1);
  expect(prior.get('e').marks).toEqual([mark]);
  expect(prior.get('e')).not.toHaveProperty('guidedBoard');
  const guided = new Map();
  foldWhiteboardWriterBoard(guided, { ...content.program, guidedBoard: true });
  expect(guided.get('e')).toMatchObject({ guidedBoard: true, marks: [mark] });
  const erase = { op: 'erase', ids: ['m'] };
  const cleared = await compile(eq, mark, erase);
  expect(checkWhiteboardEpisode(cleared).findings).toEqual([]);
  const end = new Map();
  foldWhiteboardWriterBoard(end, cleared.program);
  expect(end.get('e').marks).toBeUndefined();
});
it('does not enable injected fields, spotlight or semantic input on an old profile', async () => {
  await expect(
    resolveBoardPlacement(raw([eq, mark]), { ...config, semanticMarks: false }),
  ).rejects.toThrow(PEN_REASONS.trusted);
  await expect(compile(eq, { ...mark, target: { id: 'e', members: ['another'] } })).rejects.toThrow(
    PEN_REASONS.trusted,
  );
  await expect(compile(eq, { op: 'spotlight', target: 'e' })).rejects.toThrow(PEN_REASONS.obsolete);
});
it('does not extrapolate repeated, ambiguous or hidden targets', async () => {
  await expect(compile(eq, { ...mark, target: { id: 'e', math: '6' } })).rejects.toThrow(
    PEN_REASONS.target,
  );
  await expect(
    compile(eq, { ...mark, target: { id: 'e', math: '6', occurrence: 4 } }),
  ).rejects.toThrow(PEN_REASONS.target);
  await expect(compile(mark, eq)).rejects.toThrow(PEN_REASONS.target);
});
it('names one cell of a linked table, and one whole expression, or refuses', async () => {
  const table = {
    op: 'table',
    id: 't',
    rows: [
      ['نوع', 'عدد'],
      ['قلم', '6'],
      ['دفتر', '6'],
    ],
    place: { relation: 'next', target: null },
    from: null,
    cue: { sentenceId: 'a', text: 'نكتب' },
  };
  const linked = (target: Row, ink: Row = table) =>
    resolveBoardPlacement(raw([ink, { ...mark, target }]), {
      ...config,
      guidedBoard: true,
      boardLinks: true,
    } as never);
  await expect(linked({ id: 't', text: '6' })).rejects.toThrow(PEN_REASONS.target);
  await expect(linked({ id: 't', text: '6', occurrence: 3 })).rejects.toThrow(PEN_REASONS.target);
  await linked({ id: 't', text: '6', occurrence: 2 });
  await linked({ id: 't', row: 2, column: 1, text: '6' });
  // An older board keeps the rule it was accepted with.
  const { from: _from, ...older } = table;
  await compile(older, { ...mark, target: { id: 't', text: '6' } });

  const sum = (latex: string) => ({ ...eq, latex, from: null });
  await expect(linked({ id: 'e', math: '40c' }, sum('140c'))).rejects.toThrow(PEN_REASONS.target);
  await linked({ id: 'e', math: '40c' }, sum('140c+40c'));
  await compile({ ...eq, latex: '140c' }, { ...mark, target: { id: 'e', math: '40c' } });
});
it('distinguishes repeated Arabic words despite partial harakat', async () => {
  const text = { op: 'write', id: 'w', place: eq.place, role: 'body', text: 'سِتّة زائد ستّة' };
  const selected = { id: 'w', text: 'ستة' };
  await expect(compile(text, { ...mark, target: selected })).rejects.toThrow(PEN_REASONS.target);
  expect(
    last(await compile(text, { ...mark, target: { ...selected, occurrence: 2 } })).target
      .occurrence,
  ).toBe(2);
});
it('requires explicit erase before a persistent target disappears', async () => {
  const replace = { op: 'transform', target: 'e', kind: 'equivalence', latex: '60' };
  await expect(compile(eq, mark, replace)).rejects.toThrow(PEN_REASONS.conflict);
  await expect(compile(eq, mark, { op: 'erase', ids: ['e'] })).rejects.toThrow(
    PEN_REASONS.conflict,
  );
  await expect(compile(eq, mark, { op: 'erase', ids: ['m'] }, replace)).resolves.toBeDefined();
});
it('allows exact approved textbook cancellation only on the same equation', async () => {
  const latex = '\\frac{3x}{3}';
  const cancel = {
    ...mark,
    style: 'cancel',
    sourceStep: 't',
    target: { id: 'e', math: '3', occurrence: 1 },
  };
  const approved = {
    ...config,
    markApprovals: {
      solutionSteps: [
        {
          id: 't',
          sourceUnitId: 'u',
          equationLatex: latex,
          terms: [
            { math: '3', occurrence: 1 },
            { math: '3', occurrence: 2 },
          ],
        },
      ],
    },
  };
  await expect(compile({ ...eq, latex }, cancel)).rejects.toThrow(PEN_REASONS.approval);
  expect(
    last(JSON.parse(await resolveBoardPlacement(raw([{ ...eq, latex }, cancel]), approved))),
  ).toMatchObject(cancel);
  await expect(
    resolveBoardPlacement(raw([{ ...eq, latex: latex + '+1' }, cancel]), approved),
  ).rejects.toThrow(PEN_REASONS.approval);
});
it('validates source image bounds and trace, rejecting unverified or cropped regions', async () => {
  const source = { op: 'image', id: 'im', place: eq.place, src: 'source' };
  const op = { ...mark, style: 'trace', target: { id: 'im', region: 'side' } };
  const area = { x: 0.25, y: 0.25, w: 0.25, h: 0.25 };
  const path = [
    { x: 0.25, y: 0.25 },
    { x: 0.5, y: 0.5 },
  ];
  const options = {
    ...config,
    approvedSourceAssets: [{ ref: 'source', width: 600, height: 400 }],
    markApprovals: { imageRegions: [{ assetRef: 'source', region: 'side', area, path }] },
  };
  expect(
    last(JSON.parse(await resolveBoardPlacement(raw([source, op]), options))).target,
  ).toMatchObject({ area, path });
  await expect(
    resolveBoardPlacement(raw([{ ...source, crop: { x: 0, y: 0, w: 0.3, h: 0.3 } }, op]), options),
  ).rejects.toThrow(PEN_REASONS.approval);
  await expect(
    resolveBoardPlacement(raw([source, op]), { ...options, markApprovals: {} }),
  ).rejects.toThrow(PEN_REASONS.approval);
});
it('maps a progressive RTL cell to the actual width, and its word only after reveal', async () => {
  const table = {
    op: 'table',
    id: 't',
    place: eq.place,
    rows: [
      ['الاسم', 'العدد'],
      ['أ', ''],
    ],
    cue: eq.cue,
  };
  const cell = { op: 'cell', target: 't', row: 1, column: 1, text: '١٢', cue };
  const target = { id: 't', row: 1, column: 1 };
  const one = await compile(table, cell, { ...mark, target });
  expect(last(one).target.area).toEqual({ x: 0, y: 0.5, w: 1 / 3, h: 0.5 });
  const word = { ...mark, target: { ...target, text: '١٢' } };
  expect(last(await compile(table, cell, word)).target.members).toEqual(['t_cell_1_1']);
  await expect(compile(table, word, cell)).rejects.toThrow();
});
it('keeps all physical parts of a geometry target, and rejects unrevealed sides', async () => {
  const tri = {
    op: 'figure',
    id: 'tri',
    place: eq.place,
    spec: {
      kind: 'right_triangle',
      vertices: ['A', 'B', 'C'],
      rightAngle: 'A',
      lengths: { AB: 4, AC: 3 },
    },
  };
  const side = { op: 'reveal', target: 'tri.AB' };
  const trace = { ...mark, style: 'trace', target: { id: 'tri.AB' } };
  expect(last(await compile(tri, side, trace)).target.members).toEqual(['wbfig_tri.AB']);
  await expect(compile(tri, side, { ...mark, target: { id: 'tri.AB', row: 0 } })).rejects.toThrow();
  await expect(compile(tri, side, { ...trace, target: { id: 'tri.BC' } })).rejects.toThrow();
  const arrow = { ...mark, style: 'arrow', target: { id: 'tri.AB' }, to: { id: 'tri.AC' } };
  expect(last(await compile(tri, { op: 'reveal', target: 'tri' }, arrow)).to).toMatchObject({
    members: ['wbfig_tri.AC'],
  });
});
it('leaves time for camera preflight without moving the cue, and refuses impossible timing', async () => {
  const content = await compile(eq, mark);
  function build(a: number, b: number) {
    const map = episodeSentenceTimeMap(content, [
      {
        durationMs: b,
        segments: [
          { startMs: 0, endMs: a, sentenceIds: ['a'] },
          { startMs: a, endMs: b, sentenceIds: ['b'] },
        ],
      },
    ])!;
    return buildWhiteboardEpisodeTimeline(content, map).timeline.entries;
  }
  expect(build(1200, 2300)).toMatchObject([{ endMs: 850 }, { startMs: 1200, endMs: 2300 }]);
  expect(build(1200, 8200)).toMatchObject([{ endMs: 850 }, { startMs: 1200, endMs: 2350 }]);
  expect(() => build(400, 1400)).toThrow(/target is not visible/);
  expect(() => build(1500, 1540)).toThrow(/enough time/);
});
