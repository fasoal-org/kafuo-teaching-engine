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
import { normalizeUnit } from '@/lib/server/teaching-package/visual-validation/board-notation';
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

/** GTP V1.1 E-review M2: the g5.v16 screen's reading (`compareBasis`). */
const graphOfScreen = (actions: BoardActionInput[]) => {
  const [phase] = boardPhases(actions);
  return graphFindings(phase!, { compareBasis: true }).findings;
};

const latex = (
  elementId: string,
  tex: string,
  x: number,
  y: number,
  region: string,
): BoardActionInput =>
  ({
    type: 'wb_draw_latex',
    elementId,
    latex: tex,
    x,
    y,
    width: 80,
    height: 30,
    region,
  }) as unknown as BoardActionInput;

/**
 * F-REG-01 with the right point relabelled `(0.75، 8.25)`: both frames at scale 40 (no scale
 * difference), with axis labels added per region (`null`: none on that axis).
 */
const sameScaleWithLabels = (
  right: [string | null, string | null],
  left: [string | null, string | null],
) => [
  ...boardInputOf(fixture('F-REG-01')).map((action) =>
    (action as { content?: unknown }).content === '(1، 11)'
      ? ({ ...action, content: '(0.75، 8.25)' } as BoardActionInput)
      : action,
  ),
  ...(right[0] ? [text('rx', right[0], 930, 490, 'compare_right')] : []),
  ...(right[1] ? [text('ry', right[1], 570, 90, 'compare_right')] : []),
  ...(left[0] ? [text('lx', left[0], 450, 490, 'compare_left')] : []),
  ...(left[1] ? [text('ly', left[1], 110, 90, 'compare_left')] : []),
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

  it('E-review: the curve first, then its intercepts, is a legitimate teaching order', () => {
    // N-GRAPH-01 with (1، 11) replaced by the x-intercept (-2.67، 0): both points are
    // intercepts; the line is extended to pass through it.
    const actions = boardInputOf(fixture('N-GRAPH-01')).map((action) => {
      const id = idOf(action);
      if (id === 'wb_6') return { ...action, x: 475, y: 475 } as BoardActionInput;
      if (id === 'wb_7')
        return { ...action, content: '(-2.67، 0)', x: 455, y: 488 } as BoardActionInput;
      if (id === 'wb_10') return { ...action, startX: 470, startY: 510 } as BoardActionInput;
      return action;
    });
    expect(graphOf(actions)).toEqual([]);
    const line = actions.findIndex((action) => idOf(action) === 'wb_10');
    const firstPoint = actions.findIndex((action) => idOf(action) === 'wb_4');
    const moved = [...actions];
    const [joined] = moved.splice(line, 1);
    moved.splice(firstPoint, 0, joined!);
    expect(graphOf(moved)).toEqual([]);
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

  it('M2: x–t beside v–t is a comparison of different quantities, never a basis failure', () => {
    const labels = compareWithLabels(['t (s)', 'x (m)'], ['t (s)', 'v (m/s)']);
    const findings = graphOf(labels);
    expect(findings.filter((item) => item.verdict === 'fail')).toEqual([]);
    expect(findings).toContainEqual({
      code: 'WB_COMPARE_LABEL_MISMATCH',
      verdict: 'unverifiable',
      drawingIds: ['ry', 'ly'],
    });
    // The g5.v16 screen: the scale difference is not on a confirmed basis → for review only.
    const screened = graphOfScreen(labels).map((item) => item.code);
    expect(screened).toContain('WB_COMPARE_SCALE_UNCONFIRMED');
    expect(screened).not.toContain('WB_COMPARE_SCALE_MISMATCH');
  });

  it('M2: f beside f′ (a function and its derivative) is flagged for review only', () => {
    const labels = compareWithLabels(['x', 'f'], ['x', 'f′']);
    expect(graphOf(labels)).toContainEqual({
      code: 'WB_COMPARE_LABEL_MISMATCH',
      verdict: 'unverifiable',
      drawingIds: ['ry', 'ly'],
    });
    expect(graphOfScreen(labels).map((item) => item.code)).not.toContain(
      'WB_COMPARE_SCALE_MISMATCH',
    );
  });

  it('M2: م beside m and \\frac{m}{s} beside m/s are the same unit (equal scales: clean)', () => {
    expect(graphOfScreen(sameScaleWithLabels(['t (ث)', 'x (م)'], ['t (s)', 'x (m)']))).toEqual([]);
    expect(
      graphOfScreen([
        ...sameScaleWithLabels(['t (s)', null], ['t (s)', 'v (m/s)']),
        latex('ry', 'v\\ (\\frac{m}{s})', 570, 90, 'compare_right'),
      ]),
    ).toEqual([]);
    expect(
      graphOfScreen(sameScaleWithLabels(['t (د)', 'v (م/ث²)'], ['t (min)', 'v (m/s^2)'])),
    ).toEqual([]);
  });

  it('M2: a confirmed same basis with different scales still blocks on the g5.v16 screen', () => {
    const codes = graphOfScreen(compareWithLabels(['t (ث)', 'x (م)'], ['t (s)', 'x (m)'])).map(
      (item) => item.code,
    );
    expect(codes).toEqual(['WB_COMPARE_SCALE_MISMATCH']);
    // Unlabelled frames (F-REG-01 as authored): the basis is not confirmed.
    expect(graphOfScreen(boardInputOf(fixture('F-REG-01'))).map((item) => item.code)).toEqual([
      'WB_COMPARE_SCALE_UNCONFIRMED',
    ]);
    // Pinned (no screen flag): the scale code is unchanged.
    expect(graphOf(boardInputOf(fixture('F-REG-01'))).map((item) => item.code)).toEqual([
      'WB_COMPARE_SCALE_MISMATCH',
    ]);
  });

  it('M2: a unit outside the vocabulary that differs is unverifiable, not a failure', () => {
    const findings = graphOf(compareWithLabels(['t (s)', 'p (foo)'], ['t (s)', 'p (bar)']));
    expect(findings).toContainEqual({
      code: 'WB_COMPARE_BASIS_MISMATCH',
      verdict: 'unverifiable',
      drawingIds: ['ry', 'ly'],
    });
    expect(findings.filter((item) => item.verdict === 'fail')).toEqual([]);
  });

  it('M2: normalizeUnit reads Arabic, Latin, TeX and text forms alike', () => {
    expect(normalizeUnit('\\frac{m}{s}')).toBe('m/s');
    expect(normalizeUnit('m/s')).toBe('m/s');
    expect(normalizeUnit('م/ث')).toBe('m/s');
    expect(normalizeUnit('\\mathrm{m}/\\mathrm{s}^{2}')).toBe('m/s^2');
    expect(normalizeUnit('m/s²')).toBe('m/s^2');
    expect(normalizeUnit('كم/س')).toBe('km/h');
    expect(normalizeUnit('N\\cdot m')).toBe('N·m');
    expect(normalizeUnit('foo')).toBeNull();
    expect(normalizeUnit('m/s/s')).toBeNull();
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

  it('E-review: a tick number or a title near an axis end is not its label', () => {
    const findings = graphOf(
      graphWith(
        text('tick', '٢', 945, 485),
        text('lx', 't (s)', 940, 492),
        text('title', 'التمثيل البياني للسرعة مع الزمن', 540, 20),
        text('ly', 'v (m/s)', 570, 0),
      ),
      'PHYSICS',
    );
    expect(findings).toEqual([]);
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
