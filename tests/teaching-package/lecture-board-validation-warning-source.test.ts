/**
 * GTP DG4-L1: the checked board's gate warning source. On g5.v16 a recorded strip,
 * unverified board or flagged slide LaTeX raises a warning on Submit and Approve (codes
 * and the slide only, never board text). Every pinned version raises none.
 */
import { describe, expect, it } from 'vitest';

import {
  LECTURE_BOARD_STRIPPED,
  LECTURE_BOARD_UNVERIFIED,
  lectureBoardValidationSource,
  SLIDE_LATEX_INVALID,
  WARNING_SOURCES,
} from '@/lib/server/teaching-package/gate-warning-sources';
import type { AppScene } from '@/lib/types/stage';

const scenes = [
  {
    id: 's1',
    order: 1,
    title: 'الميل',
    type: 'slide',
    visualValidation: {
      board: {
        outcome: 'stripped',
        codes: ['WB_STEP_NOT_EQUIVALENT'],
        removed: [{ type: 'wb_draw_latex', latex: 'y=3x' }],
        validator: 'dg4-wp1@1',
      },
      slideLatex: { codes: ['TEX_UNBALANCED'], elementIds: ['e1'] },
    },
  },
  {
    id: 's2',
    order: 2,
    title: 'مثال',
    type: 'slide',
    visualValidation: { board: { outcome: 'unverified', codes: ['X'], validator: 'v' } },
  },
  { id: 's3', order: 3, title: 'بلا لوح', type: 'slide' },
] as unknown as AppScene[];

const contextFor = (version: string, gate: 'submit' | 'approve' = 'submit') =>
  ({
    gate,
    version: { id: 'v1', tenantId: 't1', teachingModel: { key: 'g5', version } },
    queryable: {},
    scenes: async () => scenes,
  }) as never;

describe('lectureBoardValidationSource (DG4-L1)', () => {
  it('g5.v16: one warning per recorded verdict, codes and slide only', async () => {
    const warnings = await lectureBoardValidationSource(contextFor('g5.v16'));
    expect(warnings.map((warning) => [warning.code, warning.scope.sceneIds])).toEqual([
      [LECTURE_BOARD_STRIPPED, ['s1']],
      [SLIDE_LATEX_INVALID, ['s1']],
      [LECTURE_BOARD_UNVERIFIED, ['s2']],
    ]);
    expect(JSON.stringify(warnings)).not.toContain('y=3x');
    expect(warnings[0]).toMatchObject({
      messageKey: 'teachingPackage.warnings.lectureBoardStripped',
      accepterRole: 'teacher',
      reasonRequired: true,
    });
    const approve = await lectureBoardValidationSource(contextFor('g5.v16', 'approve'));
    expect(approve[0]?.accepterRole).toBe('reviewer');
  });

  it('7 Dec 2026 outcomes: `partial` warns like a strip, `corrected` / `flagged` ask for a look; evidence text never leaves', async () => {
    const evidence = [
      {
        source: 'validator',
        code: 'WB_STEP_NOT_EQUIVALENT',
        reason: 'r',
        actionType: 'wb_draw_latex',
        elementId: 'wb_2',
        original: { latex: 'SECRET-BOARD-TEXT' },
        outcome: 'removed',
        revalidation: 'pass',
      },
    ];
    const board = (outcome: string) => ({
      board: { outcome, codes: ['WB_X'], validator: 'dg4-wp1@2', evidence },
    });
    const context = {
      gate: 'submit',
      version: { id: 'v1', tenantId: 't1', teachingModel: { key: 'g5', version: 'g5.v16' } },
      queryable: {},
      scenes: async () =>
        ['partial', 'corrected', 'flagged', 'stripped', 'unverified'].map((outcome, index) => ({
          id: `n${index}`,
          order: index + 1,
          title: outcome,
          type: 'slide',
          visualValidation: board(outcome),
        })),
    } as never;
    const warnings = await lectureBoardValidationSource(context);
    expect(warnings.map((warning) => warning.code)).toEqual([
      LECTURE_BOARD_STRIPPED,
      LECTURE_BOARD_UNVERIFIED,
      LECTURE_BOARD_UNVERIFIED,
      LECTURE_BOARD_STRIPPED,
      LECTURE_BOARD_UNVERIFIED,
    ]);
    expect(JSON.stringify(warnings)).not.toContain('SECRET-BOARD-TEXT');
  });

  it('every pinned version raises none', async () => {
    for (const version of ['g5.v15', 'g5.v14', 'g5.v12']) {
      expect(await lectureBoardValidationSource(contextFor(version))).toEqual([]);
    }
  });

  it('is registered on both gates', () => {
    expect(WARNING_SOURCES.submit).toContain(lectureBoardValidationSource);
    expect(WARNING_SOURCES.approve).toContain(lectureBoardValidationSource);
  });
});
