/**
 * GTP Fix Plan V1.1 E5 (WB02, WB09, FR-E3-02 science): progressive diagram order with the
 * geometry step (axes → points → joined line), the comparison same-basis check (axis labels
 * and units of the two compare frames) and the science axis-label and unit presence check.
 */
import { describe, expect, it } from 'vitest';

import {
  axisUnitOf,
  graphFindings,
} from '@/lib/server/teaching-package/visual-validation/board-graph';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';

import { boardInputOf, fixture } from './fixture-loader';

const idOf = (action: BoardActionInput) => (action as { elementId?: string }).elementId;

const graphOf = (actions: BoardActionInput[], subjectCode?: string) => {
  const [phase] = boardPhases(actions);
  return graphFindings(phase!, subjectCode ? { subjectCode } : undefined).findings;
};

const text = (
  elementId: string,
  content: string,
  x: number,
  y: number,
  region?: string,
): BoardActionInput =>
  ({
    type: 'wb_draw_text',
    elementId,
    content,
    x,
    y,
    width: 80,
    height: 30,
    fontSize: 20,
    ...(region ? { region } : {}),
  }) as unknown as BoardActionInput;

/** F-REG-01 (two compare frames, scales 30 and 40) with axis labels added per region. */
const compareWithLabels = (right: [string, string], left: [string, string]) => [
  ...boardInputOf(fixture('F-REG-01')),
  text('rx', right[0], 930, 490, 'compare_right'),
  text('ry', right[1], 570, 90, 'compare_right'),
  text('lx', left[0], 450, 490, 'compare_left'),
  text('ly', left[1], 110, 90, 'compare_left'),
];

/**
 * N-GRAPH-01 (one frame, x-axis wb_2 ends at (960, 480), y-axis wb_3 at (560, 40)), the
 * labels drawn in the same board phase (before its `wb_clear` / `wb_close`).
 */
const graphWith = (...labels: BoardActionInput[]) => {
  const actions = boardInputOf(fixture('N-GRAPH-01'));
  const close = actions.findIndex(
    (action) => action.type === 'wb_clear' || action.type === 'wb_close',
  );
  const at = close === -1 ? actions.length : close;
  return [...actions.slice(0, at), ...labels, ...actions.slice(at)];
};

describe('WB02 diagram order: the joined line comes after its points', () => {
  it('a joined line drawn before every one of its points is out of order', () => {
    const actions = boardInputOf(fixture('N-GRAPH-01'));
    const line = actions.findIndex((action) => idOf(action) === 'wb_10');
    const firstPoint = actions.findIndex((action) => idOf(action) === 'wb_4');
    const moved = [...actions];
    const [joined] = moved.splice(line, 1);
    moved.splice(firstPoint, 0, joined!);
    expect(graphOf(moved)).toEqual([
      { code: 'WB_DIAGRAM_ORDER', verdict: 'unverifiable', drawingIds: ['wb_10'] },
    ]);
  });

  it('the authored order (axes, points, then the line) is clean', () => {
    expect(graphOf(boardInputOf(fixture('N-GRAPH-01')))).toEqual([]);
  });
});

describe('WB09 comparison on the same basis', () => {
  it('different units on the same axis fail (WB_COMPARE_BASIS_MISMATCH)', () => {
    const findings = graphOf(compareWithLabels(['t (s)', 'v (m/s)'], ['t (min)', 'v (m/s)']));
    expect(findings).toContainEqual({
      code: 'WB_COMPARE_BASIS_MISMATCH',
      verdict: 'fail',
      drawingIds: ['rx', 'lx'],
    });
  });

  it('matching labels and units add nothing beyond the scale finding', () => {
    const findings = graphOf(compareWithLabels(['t (s)', 'v (m/s)'], ['t (s)', 'v (m/s)']));
    expect(findings.map((item) => item.code)).toEqual(['WB_COMPARE_SCALE_MISMATCH']);
  });

  it('different quantity names without a unit clash are flagged for review only', () => {
    const findings = graphOf(compareWithLabels(['x', 'y'], ['x', 's']));
    expect(findings).toContainEqual({
      code: 'WB_COMPARE_LABEL_MISMATCH',
      verdict: 'unverifiable',
      drawingIds: ['ry', 'ly'],
    });
    expect(findings.map((item) => item.code)).not.toContain('WB_COMPARE_BASIS_MISMATCH');
  });

  it('two functions of the same variable share a basis (f(x) and g(x))', () => {
    const findings = graphOf(compareWithLabels(['x', 'f(x)'], ['x', 'g(x)']));
    expect(findings.map((item) => item.code)).toEqual(['WB_COMPARE_SCALE_MISMATCH']);
  });

  it('reads a bracketed unit at the end of a label', () => {
    expect(axisUnitOf('t (s)')).toBe('s');
    expect(axisUnitOf('السرعة (م/ث)')).toBe('م/ث');
    expect(axisUnitOf('[kPa] الضغط')).toBeNull();
    expect(axisUnitOf('الضغط [kPa]')).toBe('kPa');
    expect(axisUnitOf('الزمن')).toBeNull();
  });
});

describe('FR-E3-02 science: axis label and unit where axes exist', () => {
  it('a physics graph with no axis labels is flagged for review (both axes)', () => {
    expect(graphOf(graphWith(), 'PHYSICS')).toEqual([
      {
        code: 'WB_GRAPH_AXIS_LABEL_MISSING',
        verdict: 'unverifiable',
        drawingIds: ['wb_2', 'wb_3'],
      },
    ]);
  });

  it('a label without a unit is flagged for review', () => {
    const findings = graphOf(
      graphWith(text('lx', 't', 940, 490), text('ly', 'v (m/s)', 570, 30)),
      'CHEMISTRY',
    );
    expect(findings).toEqual([
      { code: 'WB_GRAPH_AXIS_UNIT_MISSING', verdict: 'unverifiable', drawingIds: ['lx'] },
    ]);
  });

  it('labelled axes with units pass', () => {
    expect(
      graphOf(graphWith(text('lx', 't (s)', 940, 490), text('ly', 'v (m/s)', 570, 30)), 'PHYSICS'),
    ).toEqual([]);
  });

  it('a math graph needs no axis labels (unchanged)', () => {
    expect(graphOf(graphWith(), 'MATH')).toEqual([]);
    expect(graphOf(graphWith())).toEqual([]);
  });

  it('validateBoardActions passes the subject through', () => {
    const result = validateBoardActions(graphWith(), {
      sourceTexts: ['y = 3x + 8'],
      subjectCode: 'PHYSICS',
    });
    expect(result.findings.map((item) => item.code)).toContain('WB_GRAPH_AXIS_LABEL_MISSING');
  });
});
