/**
 * GTP DG4-WP1 W1-3: V3 graph consistency (DG4 TE-J prep §1.2.2), with V10 diagram order
 * (WP2, §2.2) and V11 comparison (WP5, §3.5).
 */
import { describe, expect, it } from 'vitest';

import {
  coordinateLabel,
  graphFindings,
} from '@/lib/server/teaching-package/visual-validation/board-graph';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

const graphOf = (actions: BoardActionInput[]) => {
  const [phase] = boardPhases(actions);
  const result = graphFindings(phase!);
  return {
    codes: result.findings.map((item) => item.code).sort(),
    frames: result.frames,
    findings: result.findings,
  };
};
const graph = (id: string) => graphOf(boardInputOf(fixture(id)));

describe('V3 graph consistency', () => {
  it('N-GRAPH-01: frame origin (560, 480), sx = sy = 30, nothing found', () => {
    expect(graph('N-GRAPH-01')).toMatchObject({
      codes: [],
      frames: [{ region: null, origin: [560, 480], sx: 30, sy: 30 }],
    });
  });

  it('N-GRAPH-02: Arabic-Indic labels read the same frame', () => {
    expect(graph('N-GRAPH-02')).toMatchObject({
      codes: [],
      frames: [{ region: null, origin: [560, 480], sx: 30, sy: 30 }],
    });
    expect(coordinateLabel('(١، ١١)')).toEqual({ a: 1, b: 11, bText: '11' });
    expect(coordinateLabel('نقطة المقطع: (0، 8)')).toBeNull();
  });

  it.each([
    ['F-GRAPH-01', ['WB_GRAPH_LINE_MISSES_POINT', 'WB_GRAPH_SCALE_INCONSISTENT']],
    ['F-GRAPH-02', ['WB_GRAPH_POINT_OFF_EQUATION', 'WB_GRAPH_SLOPE_ARROWS']],
    ['F-GRAPH-03', ['WB_GRAPH_SLOPE_ARROWS']],
    ['F-GRAPH-04', ['WB_GRAPH_LINE_MISSES_POINT']],
    ['U-GRAPH-01', ['WB_GRAPH_FRAME_UNKNOWN']],
  ])('%s → %j', (id, codes) => {
    expect(graph(id).codes).toEqual(codes);
  });

  it('U-GRAPH-01 is unverifiable, and the slope arrows are never read as a frame', () => {
    const result = graph('U-GRAPH-01');
    expect(result.findings).toEqual([
      { code: 'WB_GRAPH_FRAME_UNKNOWN', verdict: 'unverifiable', drawingIds: ['wb_2', 'wb_4'] },
    ]);
    expect(result.frames).toEqual([]);
  });

  it('uses arrow lengths only: arrows shifted 10 px off the axis still pass', () => {
    const actions = boardInputOf(fixture('N-GRAPH-01')).map((action) => {
      const id = (action as { elementId?: string }).elementId;
      if (id === 'wb_8') return { ...action, startX: 570, endX: 600 } as BoardActionInput;
      if (id === 'wb_9') return { ...action, startX: 600, endX: 600 } as BoardActionInput;
      return action;
    });
    expect(graphOf(actions).codes).toEqual([]);
  });

  it('a phase with no point markers is not a graph (nothing to verify)', () => {
    expect(graph('F-LAY-05').codes).toEqual([]);
    expect(graph('N-LAY-02').codes).toEqual([]);
  });
});

describe('V10 diagram order', () => {
  it('F-ORDER-01: a point drawn before both axes is unverifiable', () => {
    expect(graph('F-ORDER-01').findings).toEqual([
      { code: 'WB_DIAGRAM_ORDER', verdict: 'unverifiable', drawingIds: ['a1'] },
    ]);
  });

  it('a label drawn before its point is out of order', () => {
    const actions = boardInputOf(fixture('N-GRAPH-01'));
    const label = actions.findIndex(
      (action) => (action as { elementId?: string }).elementId === 'wb_5',
    );
    const point = actions.findIndex(
      (action) => (action as { elementId?: string }).elementId === 'wb_4',
    );
    const swapped = [...actions];
    [swapped[label], swapped[point]] = [actions[point]!, actions[label]!];
    expect(graphOf(swapped).codes).toEqual(['WB_DIAGRAM_ORDER']);
  });
});

describe('V11 comparison regions', () => {
  it('F-REG-01: scales 30 and 40 px per unit → unverifiable mismatch, frames per region', () => {
    const result = graph('F-REG-01');
    expect(result.codes).toEqual(['WB_COMPARE_SCALE_MISMATCH']);
    expect(result.frames).toEqual([
      { region: 'compare_right', origin: [560, 480], sx: 30, sy: 30 },
      { region: 'compare_left', origin: [100, 480], sx: 40, sy: 40 },
    ]);
  });

  it('F-REG-02: one compare region alone is unpaired', () => {
    expect(graph('F-REG-02').codes).toEqual(['WB_COMPARE_UNPAIRED']);
  });

  it('N-REG-01 and F-REG-03 (unknown region ignored) pass', () => {
    expect(graph('N-REG-01').codes).toEqual([]);
    expect(graph('F-REG-03').codes).toEqual([]);
  });
});
