import { describe, it, expect, vi } from 'vitest';
import type { WhiteboardProgram } from '@openmaic/dsl';
import { checkedQuestions } from '@/lib/server/teaching-package/whiteboard-episode/questions';
import {
  normalizedTeachingChecks,
  TeachingTurnReview,
  validateTeachingTurns,
} from '@/lib/server/teaching-package/whiteboard-episode/teaching-turns';
import {
  continueGrid,
  fitProgressiveGrid,
  selfContainedGrid,
} from '@/lib/server/teaching-package/whiteboard-episode/responsive-proof-table';
import type {
  BoardInput,
  ProgressiveTable,
} from '@/lib/server/teaching-package/whiteboard-episode/adaptive-board-layout';
import { sceneRecovery } from '@/lib/server/teaching-package/whiteboard-episode/recovery';
const reply =
  'إذا لاحظت التجاور في المعطى فأنت قريب. طالع علامة القائمة، لأن الزاويتين تكوّنان زاوية قائمة. إذن نستخدم التتام.';
const ask = 'وش العلاقة بين الزاويتين؟ جرّب.';
const scope = { required: false, subject: 'MATH', items: [] };
const make = (...lines: string[][]) =>
  ({
    episodeId: 'proof',
    title: 'برهان',
    lang: 'ar',
    steps: lines.map((group, i) => ({
      id: 's' + i,
      title: '',
      say: group.join(' '),
      sentences: group.map((text, j) => ({ id: 'n' + i + '_' + j, text })),
      ops: [],
    })),
  }) as WhiteboardProgram;
const checks = (...ids: string[]) =>
  ids.map((afterStepId) => ({ afterStepId, think: 'prediction' }));
const run = (p: WhiteboardProgram, data: unknown, profile = 'math-board-36') =>
  checkedQuestions(p, data, scope, false, profile, true);
describe('deterministic timing before native validation', () => {
  it.each([
    ['كيف تبرهن المطلوب من المعطى؟ جرّب.', 15000],
    ['برر العلاقة بين الزاويتين.', 15000],
    ['احسب مجموع الزاويتين.', 10000],
    [ask, 5000],
  ] as const)('preserves speech and produces one approved timer for %s', (question, ms) => {
    const p = make([question], [reply]),
      rows = checks('s0'),
      original = JSON.stringify({ p, rows }),
      audit = vi.fn();
    const corrected = normalizedTeachingChecks(p, rows, audit);
    expect(normalizedTeachingChecks(p, corrected, audit)).toEqual(corrected);
    expect(audit).toHaveBeenCalledTimes(ms === 5000 ? 0 : 1);
    expect(run(p, corrected).checks.get('s0')).toMatchObject({
      type: 'pause',
      durationMs: ms,
      resume: 'auto',
    });
    expect(JSON.stringify({ p, rows })).toBe(original);
  });
  it('leaves ambiguous or graded checks intact and rejects a malformed scoped sidecar for review', () => {
    const p = make([ask], [reply]);
    for (const notes of [
      [],
      checks('unknown'),
      checks('s0', 's0'),
      [{ afterStepId: 's0', think: 'unsupported' }],
      [{ afterStepId: 's0', think: 'relationship', answer: 'a' }],
    ]) {
      expect(normalizedTeachingChecks(p, notes)).toEqual(notes);
      expect(() => run(p, notes)).toThrow(TeachingTurnReview);
    }
    expect(() => run(p, [], 'math-board-35')).not.toThrow(TeachingTurnReview);
  });
  it('keeps both holds and all ink when real coaching precedes a second invitation', () => {
    const p = make([ask], [reply, 'وش مجموع الزاويتين؟ جرّب.'], [reply]);
    const rows = checks('s0', 's1');
    const snap = structuredClone(p);
    expect([...run(p, rows).checks.keys()]).toEqual(['s0', 's1']);
    expect(p).toEqual(snap);
    p.steps[1]!.ops = [{ op: 'write', text: 'جواب', cue: { sentenceId: 'unbound' } } as never];
    expect(() => run(p, rows)).toThrow(TeachingTurnReview);
  });
  it.each([[ask], ['ممتاز.', ask], [reply + ' ' + ask], [reply + ' الجواب سبعة.', ask]])(
    'never fabricates a missing boundary or hides an answer %#',
    (...middle) => {
      expect(() => run(make([ask], middle, [reply]), checks('s0', 's1'))).toThrow(
        TeachingTurnReview,
      );
    },
  );
  it('does not confuse a labelled answer, different theorem or equality with a stated general rule', () => {
    const test = (result: string, antecedent = true) => {
      const p = make(
        ['في الحالتين النتيجة ' + result + '.'],
        ['وش نستنتج عن الزاويتين؟ جرّب.'],
        [reply + ' الزاوية أربعة تطابق الزاوية ستة.'],
      );
      p.steps[0]!.ops = [
        'نظرية تطابق المتممات',
        antecedent ? 'الزاويتان المتممتان للزاوية نفسها تكونان متطابقتين.' : 'معلومة أخرى',
      ].map((text) => ({ op: 'write', text }) as never);
      p.steps[1]!.ops = ['m\\angle 4+m\\angle 5=90^\\circ', 'm\\angle 5+m\\angle 6=90^\\circ'].map(
        (latex) => ({ op: 'equation', latex }) as never,
      );
      p.steps[2]!.ops = [{ op: 'equation', latex: '\\angle 4\\cong\\angle 6' } as never];
      validateTeachingTurns(p, checks('s1'));
    };
    expect(() => test('تطابق المتممتين')).not.toThrow();
    expect(() => test('تطابق المتممتين', false)).toThrow(/relevant answer/);
    for (const text of [
      'ألف تطابق باء',
      'تطابق ٤ و٦',
      'تطابق س = ص',
      'تطابق x و y',
      'تطابق المكملتين',
    ])
      expect(() => test(text)).toThrow(/relevant answer/);
  });
});
describe('measured table fallback', () => {
  const grid: ProgressiveTable = {
    initial: [
      ['العبارة', 'المبرر'],
      ['', ''],
    ],
    cells: [
      { t: 0, row: 1, column: 0, text: 'eq' },
      { t: 1, row: 1, column: 1, text: 'reason' },
    ],
  };
  function board(length: number) {
    return {
      width: 760,
      height: 920,
      measure: vi.fn(),
      extentOf: ({ text }: { text: string }) => ({ l: 0, r: text === 'eq' ? length : 160, h: 42 }),
    } as unknown as BoardInput;
  }
  it('prefers intact side-by-side geometry, stacks only safe pairs, and refuses an unsplittable term', async () => {
    const fit = (size: number, stack = true) =>
      fitProgressiveGrid(board(size), grid, 704, 32, 31, stack);
    expect(await fit(380)).toMatchObject({ stacked: false, columns: [422, 281] });
    expect(await fit(626)).toMatchObject({ stacked: true, columns: [704, 704] });
    expect(await fit(626, false)).toBeUndefined();
    expect(await fit(720)).toBeUndefined();
    expect(selfContainedGrid([{ row: { op: 'mark', target: { id: 'a', column: 0 } } }], 'a')).toBe(
      false,
    );
  });
  it('repeats only the actual header at the original row boundary and refuses dependencies', () => {
    const rows = [['العبارات', 'المبررات'], ...Array.from({ length: 5 }, () => ['', ''])];
    const ops: Record<string, unknown>[] = [
      { op: 'table', id: 'grid', rows, place: { relation: 'next' } },
    ];
    for (let r = 1; r <= 5; r++)
      for (let c = 0; c < 2; c++)
        ops.push({
          op: 'cell',
          target: 'grid',
          row: r,
          column: c,
          text: r + '-' + c,
          cue: { sentenceId: 's' + r },
        });
    const entries = ops.map((row, i) => ({ row, ops, path: String(i) }));
    expect(
      continueGrid([...entries, { row: { op: 'erase', ids: ['grid'] }, ops, path: 'x' }], '0', 3),
    ).toBe(false);
    expect(continueGrid(entries, '0', 3)).toBe(true);
    expect(ops[0]!.rows).toHaveLength(4);
    expect(ops[7]).toMatchObject({
      op: 'table',
      rows: [rows[0], ['4-0', '4-1'], ['', '']],
      cue: { sentenceId: 's4' },
    });
    expect(ops[8]).toMatchObject({
      op: 'cell',
      target: 'grid_page_2',
      row: 2,
      column: 0,
      text: '5-0',
    });
  });
  it('keeps distinct rejected responses private, scrubbed, idempotent, and separate from accepted replay', async () => {
    const records = new Map<string, string>();
    const r = sceneRecovery(
      {
        read: async (k) => records.get(k) ?? null,
        save: async (k, v) => {
          records.set(k, v);
        },
        discard: async () => {},
      },
      1,
      'demo',
    );
    for (const s of ['first', 'second', 'first'])
      await r.captureRejected(
        {
          attempt: 1,
          mode: 'episode',
          code: 'WHITEBOARD_MEASUREMENT_UNAVAILABLE',
          reason: 'WB_BROWSER_CLOSED',
          path: '/program',
          field: undefined,
          next: 'review',
        },
        s + ' https://private.test',
      );
    expect(records.size).toBe(2);
    expect([...records.values()].map((r) => JSON.parse(r).response)).toEqual([
      'first [redacted]',
      'second [redacted]',
    ]);
    expect(await r.reuse({})).toBeNull();
  });
});
