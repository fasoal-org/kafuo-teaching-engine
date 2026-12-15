/**
 * GTP fix-plan V1.1 F9 minor (lead, 6 Dec): removing a review copy must not assume the tutor
 * schema. A database without `tutor_help_sessions` (the table is created by the tutor runtime)
 * still removes the copy; with the table, a Help session naming the copy still blocks it.
 *
 * A fake transaction: a query naming a missing table fails like PostgreSQL (at parse time,
 * so a sub-select in the blockers query fails the whole statement).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readVersion: vi.fn(),
  readVersionForUpdate: vi.fn(),
}));

vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readVersion: mocks.readVersion,
  readVersionForUpdate: mocks.readVersionForUpdate,
}));

import { removeReviewCopy } from '@/lib/server/teaching-package/review-copy';

const COPY = {
  id: 'tpv-copy',
  tenantId: 't',
  learningItem: { type: 'lesson', id: 'review-copy:tpv-source:n0nce' },
  status: 'draft',
  currentStageId: 'stage-copy',
};

function fakePool(options: { helpTable: boolean; helpSessions?: number }) {
  const queries: string[] = [];
  const query = vi.fn(async (text: string, params?: unknown[]) => {
    queries.push(text);
    if (text.includes('FROM stage_meta WHERE stage_id = $1 FOR UPDATE')) {
      expect(params).toEqual([COPY.currentStageId]);
      return { rows: [{ deleted_at: null }] };
    }
    if (/to_regclass\('tutor_help_sessions'\)/.test(text)) {
      return { rows: [{ present: options.helpTable }] };
    }
    if (text.includes('tutor_help_sessions') && !options.helpTable) {
      throw Object.assign(new Error('relation "tutor_help_sessions" does not exist'), {
        code: '42P01',
      });
    }
    if (text.includes('AS events')) {
      const help = text.includes('FROM tutor_help_sessions') ? (options.helpSessions ?? 0) : 0;
      return { rows: [{ events: 0, attempts: 0, help }] };
    }
    return { rows: [], rowCount: 0 };
  });
  return {
    queries,
    pool: { query, connect: async () => ({ query, release: () => {} }) },
  };
}

beforeEach(() => {
  mocks.readVersion.mockReset().mockResolvedValue(COPY);
  mocks.readVersionForUpdate.mockReset();
  mocks.readVersionForUpdate.mockResolvedValue(COPY);
});

describe('removeReviewCopy without the tutor schema', () => {
  it('removes the copy when tutor_help_sessions does not exist', async () => {
    const { pool, queries } = fakePool({ helpTable: false });
    await expect(
      removeReviewCopy(pool as never, { versionId: 'tpv-copy', tenantId: 't' }),
    ).resolves.toBeUndefined();
    expect(mocks.readVersion).toHaveBeenCalledBefore(mocks.readVersionForUpdate);
    expect(queries).toContain('SELECT deleted_at FROM stage_meta WHERE stage_id = $1 FOR UPDATE');
    expect(queries.some((text) => text.includes('DELETE FROM teaching_package_versions'))).toBe(
      true,
    );
    expect(queries).toContain('COMMIT');
  });

  it('with the table, a Help session naming the copy still blocks removal', async () => {
    const { pool, queries } = fakePool({ helpTable: true, helpSessions: 1 });
    await expect(
      removeReviewCopy(pool as never, { versionId: 'tpv-copy', tenantId: 't' }),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(queries.some((text) => text.includes('DELETE FROM'))).toBe(false);
    expect(queries).toContain('ROLLBACK');
  });
});
