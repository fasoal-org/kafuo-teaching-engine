/**
 * GTP DG4-WP1 W1-6: V7 layout geometry on each fixture's recorded `guarded` list (DG4 TE-J
 * prep §1.2.5, G-4, G-5).
 */
import { describe, expect, it } from 'vitest';

import {
  contrastRatio,
  cursorPhaseOverlapPairs,
  effectiveTextHeight,
  layoutFindings,
  MATERIAL_OVERLAP_PX,
  overlapPairs,
} from '@/lib/server/teaching-package/visual-validation/board-layout';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

const phaseOf = (id: string) => boardPhases(boardInputOf(fixture(id)))[0]!;
const codes = (id: string) =>
  layoutFindings(phaseOf(id)).map((item) => [item.code, item.drawingIds]);

describe('V7 layout', () => {
  it('F-LAY-01: the 7th line clamped over the 6th overlaps (pair wb_6, wb_7)', () => {
    expect(overlapPairs(phaseOf('F-LAY-01'))).toEqual([['wb_6', 'wb_7']]);
    expect(codes('F-LAY-01')).toEqual([['WB_LAYOUT_OVERLAP', ['wb_6', 'wb_7']]]);
  });

  it('F-LAY-05: a table and a text line in the same place overlap (pair wb_1, wb_2)', () => {
    expect(overlapPairs(phaseOf('F-LAY-05'))).toEqual([['wb_1', 'wb_2']]);
  });

  it('GTP V1.1 WB10: the per-cursor read (g5.v16 enforce) finds the same seeded overlaps', () => {
    expect(cursorPhaseOverlapPairs(phaseOf('F-LAY-01'))).toEqual([['wb_6', 'wb_7']]);
    expect(cursorPhaseOverlapPairs(phaseOf('F-LAY-05'))).toEqual([['wb_1', 'wb_2']]);
    expect(cursorPhaseOverlapPairs(phaseOf('N-LAY-02'))).toEqual([]);
    expect(
      layoutFindings(phaseOf('F-LAY-01'), { cursor: true }).map((item) => [
        item.code,
        item.drawingIds,
      ]),
    ).toEqual([['WB_LAYOUT_OVERLAP', ['wb_6', 'wb_7']]]);
  });

  it.each([
    ['F-LAY-02', [['WB_LAYOUT_CONTRAST', ['wb_1']]]],
    ['F-LAY-03', [['WB_TEXT_MIXED_DIRECTION', ['wb_1']]]],
    ['F-LAY-04', [['WB_LAYOUT_TOO_SMALL', ['wb_1']]]],
    ['N-LAY-02', []],
    ['N-GRAPH-01', []],
  ])('%s', (id, expected) => {
    expect(codes(id)).toEqual(expected);
  });

  it('G-5: the effective text height keeps a normal 80 px stack apart', () => {
    expect(effectiveTextHeight('نقطة المقطع: (0، 8)', 400, 100, 24)).toBeCloseTo(41.6, 5);
    expect(effectiveTextHeight('x'.repeat(100), 400, 100, 24)).toBe(100);
  });

  it('contrast against the white board', () => {
    expect(contrastRatio('#ffff00')).toBeCloseTo(1.07, 2);
    expect(contrastRatio('#e5484d')).toBeCloseTo(3.91, 2);
    expect(contrastRatio('#333333')!).toBeGreaterThanOrEqual(4.5);
    // The DSL's implicit shape fill fails 3:1, so only explicit colours are checked (R-206).
    expect(contrastRatio('#5b9bd5')!).toBeLessThan(3);
    expect(contrastRatio('not-a-colour')).toBeNull();
  });

  it('an implicit colour is never flagged; an explicit low-contrast line or shape is', () => {
    const actions = [
      {
        type: 'wb_draw_shape',
        shape: 'circle',
        x: 100,
        y: 100,
        width: 10,
        height: 10,
        elementId: 'wb_1',
      },
      {
        type: 'wb_draw_shape',
        shape: 'circle',
        x: 200,
        y: 100,
        width: 10,
        height: 10,
        fillColor: '#5b9bd5',
        elementId: 'wb_2',
      },
      {
        type: 'wb_draw_line',
        startX: 0,
        startY: 0,
        endX: 50,
        endY: 0,
        color: '#eeeeee',
        elementId: 'wb_3',
      },
    ] as unknown as BoardActionInput[];
    expect(layoutFindings(boardPhases(actions)[0]!)).toEqual([
      { code: 'WB_LAYOUT_CONTRAST', verdict: 'fail', drawingIds: ['wb_2', 'wb_3'] },
    ]);
  });
});

describe('owner, 7 Dec 2026 (math 214, issue 3): a visible overlap, not box contact', () => {
  const latex = (elementId: string, y: number, height = 80, x = 60) => ({
    type: 'wb_draw_latex',
    latex: 'y = 2x + 3',
    x,
    y,
    width: 400,
    height,
    elementId,
  });
  const text = (elementId: string, content: string, y: number, x = 60) => ({
    type: 'wb_draw_text',
    content,
    x,
    y,
    width: 400,
    height: 100,
    fontSize: 18,
    elementId,
  });
  const overlaps = (actions: unknown[], options: { cursor?: boolean; material?: boolean }) =>
    layoutFindings(boardPhases(actions as BoardActionInput[])[0]!, options)
      .filter((item) => item.code === 'WB_LAYOUT_OVERLAP')
      .flatMap((item) => item.drawingIds);

  it('the numbers: 8 px in both axes, on top of the 100 px² area', () => {
    expect(MATERIAL_OVERLAP_PX).toEqual({ x: 8, y: 8 });
  });

  it('edge contact of two 400-wide lines (a quarter pixel) is not reported; the area rule reported it', () => {
    const board = [latex('wb_1', 40), latex('wb_2', 119.7)];
    expect(overlaps(board, {})).toEqual(['wb_1', 'wb_2']);
    expect(overlaps(board, { material: true })).toEqual([]);
    expect(overlaps(board, { cursor: true, material: true })).toEqual([]);
    // 7.9 px of shared height is still inside the margins; 8 px is reported.
    expect(overlaps([latex('wb_1', 40), latex('wb_2', 112.1)], { material: true })).toEqual([]);
    expect(overlaps([latex('wb_1', 40), latex('wb_2', 112)], { material: true })).toEqual([
      'wb_1',
      'wb_2',
    ]);
  });

  it('a narrow side contact is not reported; a real side overlap is', () => {
    expect(overlaps([latex('wb_1', 40), latex('wb_2', 40, 80, 455)], { material: true })).toEqual(
      [],
    );
    expect(overlaps([latex('wb_1', 40), latex('wb_2', 40, 80, 440)], { material: true })).toEqual([
      'wb_1',
      'wb_2',
    ]);
  });

  it('a long text over a formula 80 px below it: measured by its rendered height', () => {
    const short = 'نعوض في الصيغة';
    const long = 'نعوض قيمة الميل وإحداثيات النقطة في الصيغة ثم نحل المعادلة الناتجة '.repeat(4);
    // One rendered line (33.2 px): 80 px of spacing is free.
    expect(overlaps([text('wb_1', short, 40), latex('wb_2', 120)], { material: true })).toEqual([]);
    // Four lines and more fill the 100 px box: 20 px lie on the formula.
    expect(overlaps([text('wb_1', long, 40), latex('wb_2', 120)], { material: true })).toEqual([
      'wb_1',
      'wb_2',
    ]);
  });

  it('a real pile-up is still reported, at every cursor too', () => {
    const pile = [latex('wb_6', 440), latex('wb_7', 440)];
    expect(overlaps(pile, { material: true })).toEqual(['wb_6', 'wb_7']);
    expect(overlaps(pile, { cursor: true, material: true })).toEqual(['wb_6', 'wb_7']);
    expect(
      layoutFindings(phaseOf('F-LAY-01'), { cursor: true, material: true }).map((item) => [
        item.code,
        item.drawingIds,
      ]),
    ).toEqual([['WB_LAYOUT_OVERLAP', ['wb_6', 'wb_7']]]);
    expect(cursorPhaseOverlapPairs(phaseOf('F-LAY-05'), { material: true })).toEqual([
      ['wb_1', 'wb_2'],
    ]);
  });

  it('a material pair is always a pair of the area rule (never looser than the guard)', () => {
    const boards = [
      [latex('a', 40), latex('b', 110)],
      [latex('a', 40), latex('b', 119.7)],
      [text('a', 'نص', 40), latex('b', 60)],
      [latex('a', 40), latex('b', 40, 80, 452)],
    ];
    for (const board of boards) {
      const area = overlaps(board, {});
      for (const id of overlaps(board, { material: true })) expect(area).toContain(id);
    }
  });

  it('warn-only keeps the whole-phase area rule: without the option nothing changed', () => {
    const board = [latex('wb_1', 40), latex('wb_2', 119.7)];
    expect(overlaps(board, {})).toEqual(['wb_1', 'wb_2']);
    expect(overlaps(board, { cursor: true })).toEqual(['wb_1', 'wb_2']);
    expect(overlapPairs(boardPhases(board as unknown as BoardActionInput[])[0]!)).toEqual([
      ['wb_1', 'wb_2'],
    ]);
  });
});

describe('the format of a phase decides whether occlusion is read at all', () => {
  // A line straight through a formula: 386 units of it lie inside the formula's ink region.
  const board = (groups: [string, string] | null) =>
    [
      {
        type: 'wb_draw_latex',
        latex: 'y = 2x + 3',
        x: 100,
        y: 100,
        width: 400,
        height: 100,
        elementId: 'wb_1',
        ...(groups ? { groupId: groups[0] } : {}),
      },
      {
        type: 'wb_draw_line',
        startX: 50,
        startY: 150,
        endX: 600,
        endY: 150,
        elementId: 'wb_2',
        ...(groups ? { groupId: groups[1] } : {}),
      },
    ] as unknown as BoardActionInput[];
  const found = (actions: BoardActionInput[], options: { cursor?: boolean; material?: boolean }) =>
    layoutFindings(boardPhases(actions)[0]!, options);

  it('a legacy-format phase gives today’s findings: a line over a formula is not a layout finding', () => {
    for (const options of [{}, { cursor: true }, { cursor: true, material: true }]) {
      expect(found(board(null), options)).toEqual([]);
    }
  });

  it('an expandable-format phase reports the pair, with both ids, the predicate and the measure', () => {
    expect(found(board(['wbg_1', 'wbg_2']), { cursor: true, material: true })).toEqual([
      {
        code: 'WB_LAYOUT_OCCLUSION',
        verdict: 'fail',
        drawingIds: ['wb_2', 'wb_1'],
        pairs: [{ a: 'wb_2', b: 'wb_1', predicate: 'stroke-box', measure: 386 }],
      },
    ]);
  });

  it('WB_LAYOUT_OVERLAP is the same rule in both formats: two stored boxes', () => {
    const pile = (groupId?: string) =>
      ['wb_6', 'wb_7'].map((elementId) => ({
        type: 'wb_draw_latex',
        latex: 'y = 2x + 3',
        x: 60,
        y: 440,
        width: 400,
        height: 80,
        elementId,
        ...(groupId ? { groupId } : {}),
      })) as unknown as BoardActionInput[];
    const options = { cursor: true, material: true };
    expect(found(pile(), options)).toEqual([
      { code: 'WB_LAYOUT_OVERLAP', verdict: 'fail', drawingIds: ['wb_6', 'wb_7'] },
    ]);
    expect(found(pile('wbg_1'), options)).toEqual(found(pile(), options));
  });
});
