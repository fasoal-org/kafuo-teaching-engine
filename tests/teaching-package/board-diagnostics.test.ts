/**
 * Owner, 7 Dec 2026 (math 214): the lecture board diagnostics store. One row per screened
 * scene, written on its own statement outside the package save, tenant-scoped, every stored
 * value a plain JSON value; the safe writer never throws.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Queryable } from '@openmaic/storage/document/pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ensureBoardDiagnosticsSchema,
  listBoardDiagnostics,
  recordBoardDiagnostics,
  recordBoardDiagnosticsSafely,
  type BoardDiagnosticInput,
} from '@/lib/persistence/board-diagnostics';

import { assertJsonValue } from '../../packages/@openmaic/storage/src/runtime/json-value';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const input = (patch: Partial<BoardDiagnosticInput> = {}): BoardDiagnosticInput => ({
  tenantId: 'tenant-a',
  operation: 'generation',
  attemptId: 'attempt-1',
  learningItemType: 'lesson',
  learningItemId: '214',
  stageId: 'stage-1',
  outlineId: 'o-3',
  sceneId: 'scene-3',
  sceneOrder: 3,
  sceneTitle: 'معادلة المستقيم',
  outcome: 'partial',
  codes: ['WB_GUARD_PROJECTION'],
  evidence: [
    {
      source: 'guard',
      code: 'WB_GUARD_PROJECTION',
      rule: 'latex.grammar',
      reason: 'The command \\text is not in the board formula grammar.',
      actionType: 'wb_draw_latex',
      original: { latex: '\\text{slope} = 3', x: 60, y: 240 },
      outcome: 'removed',
      revalidation: 'pass',
    },
  ],
  ...patch,
});

describe('teaching_package_board_diagnostics', () => {
  let db: PGlite;
  let pool: Queryable;

  beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    pool = db as unknown as Queryable;
    await ensureBoardDiagnosticsSchema(pool);
  });
  afterEach(async () => {
    await db.close();
  });

  it('the schema is idempotent and stands alone (no other table needed)', async () => {
    await ensureBoardDiagnosticsSchema(pool);
    await ensureBoardDiagnosticsSchema(pool);
    const tables = await db.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(tables.rows.map((row) => row.tablename)).toEqual(['teaching_package_board_diagnostics']);
  });

  it('records one row per scene and reads an attempt back, oldest first', async () => {
    let clock = 100;
    const now = () => (clock += 1);
    await recordBoardDiagnostics(pool, input(), now);
    await recordBoardDiagnostics(
      pool,
      input({ sceneId: 'scene-4', sceneOrder: 4, outcome: 'stripped', codes: ['WB_GRAPH_SCALE'] }),
      now,
    );
    const rows = await listBoardDiagnostics(pool, { tenantId: 'tenant-a', attemptId: 'attempt-1' });
    expect(rows.map((row) => [row.sceneId, row.sceneOrder, row.outcome, row.codes])).toEqual([
      ['scene-3', 3, 'partial', ['WB_GUARD_PROJECTION']],
      ['scene-4', 4, 'stripped', ['WB_GRAPH_SCALE']],
    ]);
    expect(rows[0]).toMatchObject({
      tenantId: 'tenant-a',
      operation: 'generation',
      attemptId: 'attempt-1',
      operationId: null,
      learningItemType: 'lesson',
      learningItemId: '214',
      stageId: 'stage-1',
      outlineId: 'o-3',
      sceneTitle: 'معادلة المستقيم',
      createdAt: 101,
    });
    expect(rows[0]!.record.evidence).toEqual(input().evidence);
  });

  it('is tenant-scoped: another tenant never reads the rows, and a row needs a tenant', async () => {
    await recordBoardDiagnostics(pool, input());
    expect(
      await listBoardDiagnostics(pool, { tenantId: 'tenant-b', attemptId: 'attempt-1' }),
    ).toEqual([]);
    await expect(recordBoardDiagnostics(pool, input({ tenantId: '' }))).rejects.toThrow(/tenant/);
  });

  it('every stored value is a plain JSON value, whatever the evidence held', async () => {
    const dirty = {
      source: 'validator',
      code: 'WB_STEP_NOT_EQUIVALENT',
      reason: 'r',
      actionType: 'wb_draw_latex',
      elementId: 'wb_2',
      original: {
        latex: 'x = 8',
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
        dx: -0,
        missing: undefined,
        nul: 'a\u0000b',
        lone: 'a\ud800b',
        draw: () => 1,
      },
      outcome: 'removed',
      revalidation: 'pass',
    };
    await recordBoardDiagnostics(
      pool,
      input({ evidence: [dirty], codes: ['WB_STEP_NOT_EQUIVALENT'], sceneOrder: Number.NaN }),
    );
    const [row] = await listBoardDiagnostics(pool, {
      tenantId: 'tenant-a',
      attemptId: 'attempt-1',
    });
    expect(() => assertJsonValue(row, 'row')).not.toThrow();
    expect(row!.sceneOrder).toBeNull();
    expect(row!.record.evidence).toEqual([
      {
        source: 'validator',
        code: 'WB_STEP_NOT_EQUIVALENT',
        reason: 'r',
        actionType: 'wb_draw_latex',
        elementId: 'wb_2',
        original: { latex: 'x = 8', x: 'NaN', y: 'Infinity', dx: 0, nul: 'ab', lone: 'ab' },
        outcome: 'removed',
        revalidation: 'pass',
      },
    ]);
  });

  it('the regeneration and insertion operations carry their own id', async () => {
    await recordBoardDiagnostics(
      pool,
      input({ operation: 'scene_regeneration', operationId: 'regen-7' }),
    );
    await recordBoardDiagnostics(
      pool,
      input({ operation: 'scene_insertion', operationId: 'ins-2' }),
    );
    const rows = await listBoardDiagnostics(pool, { tenantId: 'tenant-a', attemptId: 'attempt-1' });
    expect(rows.map((row) => [row.operation, row.operationId]).sort()).toEqual([
      ['scene_insertion', 'ins-2'],
      ['scene_regeneration', 'regen-7'],
    ]);
    await expect(
      recordBoardDiagnostics(pool, input({ operation: 'other' as never })),
    ).rejects.toThrow();
  });

  it('the safe writer never throws: a bad row or a dead database is skipped, the rest is kept', async () => {
    const written = await recordBoardDiagnosticsSafely(
      () => pool,
      [input(), input({ tenantId: '' }), input({ sceneId: 'scene-5' })],
    );
    expect(written).toBe(2);
    await expect(
      recordBoardDiagnosticsSafely(() => {
        throw new Error('no database');
      }, [input()]),
    ).resolves.toBe(0);
    await expect(
      recordBoardDiagnosticsSafely(
        () => ({ query: async () => Promise.reject(new Error('down')) }) as unknown as Queryable,
        [input()],
      ),
    ).resolves.toBe(0);
    const rows = await listBoardDiagnostics(pool, { tenantId: 'tenant-a', attemptId: 'attempt-1' });
    expect(rows.map((row) => row.sceneId).sort()).toEqual(['scene-3', 'scene-5']);
  });
});
