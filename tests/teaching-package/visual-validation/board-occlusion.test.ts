/**
 * The Whiteboard Checker's own occlusion detector (`cursorPhaseOcclusions`,
 * `WB_LAYOUT_OCCLUSION`), on stored boards in the expandable format.
 *
 * The detector shares the predicates of `@openmaic/dsl` with the board guard, so a wrong
 * predicate would mislead both. Nothing here rests on their agreement:
 * - every boundary case of the predicates is a stored board whose expected pair is stated
 *   by hand (`tests/fixtures/board-geometry-expectations.json`);
 * - the verdict rows, the group criterion and the timeline are hand-written boards with
 *   hand-stated pairs (`tests/fixtures/whiteboard-expandable/checker-boards.json`);
 * - a test-only reference, written apart from the predicates and built on point sampling
 *   (`packages/@openmaic/dsl/test/board-sampling-reference.ts`), measures the same pairs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  cursorPhaseOcclusions,
  layoutFindings,
} from '@/lib/server/teaching-package/visual-validation/board-layout';
import {
  boardPhases,
  type BoardActionInput,
  type BoardOcclusionPair,
} from '@/lib/server/teaching-package/visual-validation/types';

import {
  SAMPLING_TOLERANCE,
  sampledBoxOverlap,
  sampledDiscInInk,
  sampledStrokeLengthInInk,
  type Box,
} from '../../../packages/@openmaic/dsl/test/board-sampling-reference';

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(join(process.cwd(), path), 'utf8')) as T;

interface Stroke {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  width: number;
}
interface Disc {
  cx: number;
  cy: number;
  r: number;
}

const geometry = readJson<{
  boxes: Record<'T' | 'U', Box>;
  boxBox: { name: string; a: Box; b: Box; material: boolean }[];
  strokeBox: {
    name: string;
    stroke: Stroke;
    box: 'T' | 'U';
    measure: { lengthInside: number };
    material: boolean;
  }[];
  discBox: {
    name: string;
    disc: Disc;
    box: 'T' | 'U';
    measure: { distance: number };
    material: boolean;
  }[];
}>('tests/fixtures/board-geometry-expectations.json');

interface ExpectedPair extends BoardOcclusionPair {
  reference?: { stroke?: Stroke; disc?: Disc; box?: Box; boxA?: Box; boxB?: Box };
}
const boards = readJson<{
  occlusion: { name: string; actions: BoardActionInput[]; occlusions: ExpectedPair[] }[];
}>('tests/fixtures/whiteboard-expandable/checker-boards.json');

/**
 * The two boxes of the predicate fixtures as stored drawings. T is a formula, which keeps
 * its stored box. U is a text 12 high at font 16: one line is 16 x 1.4 + 8 = 30.4, cut to
 * the stored height, 12.
 */
const BOX_DRAWING: Record<'T' | 'U', Record<string, unknown>> = {
  T: { type: 'wb_draw_latex', latex: 'y = 5', x: 100, y: 100, width: 400, height: 100 },
  U: { type: 'wb_draw_text', content: 'س', x: 100, y: 300, width: 200, height: 12, fontSize: 16 },
};

const strokeDrawing = (stroke: Stroke) => ({ type: 'wb_draw_line', ...stroke });
const discDrawing = (disc: Disc) => ({
  type: 'wb_draw_shape',
  shape: 'circle',
  x: disc.cx - disc.r,
  y: disc.cy - disc.r,
  width: 2 * disc.r,
  height: 2 * disc.r,
});

/** A stored board: the box `wb_1`, then the other drawing `wb_2`, in the given groups. */
function boardOf(
  box: Record<string, unknown>,
  other: Record<string, unknown>,
  groups: [string | null, string | null],
): BoardActionInput[] {
  const grouped = (groupId: string | null) => (groupId ? { groupId } : {});
  return [
    { id: 'a0', type: 'wb_open' },
    { id: 'a1', ...box, elementId: 'wb_1', ...grouped(groups[0]) },
    { id: 'a2', ...other, elementId: 'wb_2', ...grouped(groups[1]) },
    { id: 'a3', type: 'speech', text: 'شرح' },
    { id: 'a4', type: 'wb_clear' },
    { id: 'a5', type: 'wb_close' },
  ] as unknown as BoardActionInput[];
}

const occlusionsOf = (actions: BoardActionInput[]): BoardOcclusionPair[] =>
  boardPhases(actions).flatMap((phase) => cursorPhaseOcclusions(phase));

const SAME_GROUP: [string, string] = ['wbg_1', 'wbg_1'];
const TWO_GROUPS: [string, string] = ['wbg_1', 'wbg_2'];

describe('the predicates on a stored board: every boundary case', () => {
  it.each(geometry.strokeBox)('a line and a box: $name', (entry) => {
    for (const groups of [SAME_GROUP, TWO_GROUPS]) {
      const pairs = occlusionsOf(
        boardOf(BOX_DRAWING[entry.box], strokeDrawing(entry.stroke), groups),
      );
      expect(pairs.map((pair) => [pair.a, pair.b, pair.predicate])).toEqual(
        entry.material ? [['wb_2', 'wb_1', 'stroke-box']] : [],
      );
      if (entry.material) expect(pairs[0]!.measure).toBeCloseTo(entry.measure.lengthInside, 3);
    }
    // The point-sampling reference measures the same length inside.
    expect(
      Math.abs(
        sampledStrokeLengthInInk(entry.stroke, geometry.boxes[entry.box]) -
          entry.measure.lengthInside,
      ),
    ).toBeLessThanOrEqual(SAMPLING_TOLERANCE);
  });

  it.each(geometry.discBox)('a marker and a box: $name', (entry) => {
    for (const groups of [SAME_GROUP, TWO_GROUPS]) {
      const pairs = occlusionsOf(boardOf(BOX_DRAWING[entry.box], discDrawing(entry.disc), groups));
      expect(pairs.map((pair) => [pair.a, pair.b, pair.predicate])).toEqual(
        entry.material ? [['wb_2', 'wb_1', 'disc-box']] : [],
      );
      if (entry.material) expect(pairs[0]!.measure).toBeCloseTo(entry.measure.distance, 3);
    }
    expect(
      Math.abs(
        sampledDiscInInk(entry.disc, geometry.boxes[entry.box]).distance - entry.measure.distance,
      ),
    ).toBeLessThanOrEqual(SAMPLING_TOLERANCE);
  });

  it.each(geometry.boxBox)(
    'two stored boxes are WB_LAYOUT_OVERLAP’s, never an occlusion: $name',
    (entry) => {
      const formula = (box: Box) => ({ type: 'wb_draw_latex', latex: 'y = 5', ...box });
      for (const groups of [SAME_GROUP, TWO_GROUPS]) {
        const actions = boardOf(formula(entry.a), formula(entry.b), groups);
        const findings = boardPhases(actions).flatMap((phase) =>
          layoutFindings(phase, { cursor: true, material: true }),
        );
        expect(
          findings
            .filter((item) => item.code.startsWith('WB_LAYOUT_O'))
            .map((item) => [item.code, item.drawingIds]),
        ).toEqual(entry.material ? [['WB_LAYOUT_OVERLAP', ['wb_1', 'wb_2']]] : []);
        expect(occlusionsOf(actions)).toEqual([]);
      }
    },
  );
});

describe('the verdict, the groups and the timeline: hand-written boards', () => {
  it.each(boards.occlusion)('$name', (board) => {
    const pairs = occlusionsOf(board.actions);
    expect(pairs.map((pair) => [pair.a, pair.b, pair.predicate])).toEqual(
      board.occlusions.map((pair) => [pair.a, pair.b, pair.predicate]),
    );
    for (const [at, expected] of board.occlusions.entries()) {
      expect(pairs[at]!.measure).toBeCloseTo(expected.measure, 3);
      // The point-sampling reference, on the two shapes the fixture restates.
      const reference = expected.reference;
      if (reference?.stroke && reference.box) {
        expect(
          Math.abs(sampledStrokeLengthInInk(reference.stroke, reference.box) - expected.measure),
        ).toBeLessThanOrEqual(SAMPLING_TOLERANCE);
      }
      if (reference?.disc && reference.box) {
        expect(
          Math.abs(sampledDiscInInk(reference.disc, reference.box).distance - expected.measure),
        ).toBeLessThanOrEqual(SAMPLING_TOLERANCE);
      }
      if (reference?.boxA && reference.boxB) {
        const sampled = sampledBoxOverlap(reference.boxA, reference.boxB);
        expect(Math.abs(sampled.area - expected.measure)).toBeLessThanOrEqual(
          SAMPLING_TOLERANCE * (sampled.sharedWidth + sampled.sharedHeight),
        );
      }
    }
  });

  it('the fixture of a rewritten text holds exactly the 60 characters its expectation is stated for', () => {
    const board = boards.occlusion.find((entry) => entry.name.includes('each content'))!;
    const rewrite = board.actions.find((action) => (action.type as string) === 'wb_transform') as {
      content?: string;
    };
    expect([...rewrite.content!]).toHaveLength(60);
  });

  it('the finding names both drawings of every pair and keeps the predicate and the measure', () => {
    const board = boards.occlusion[2]!;
    const [phase] = boardPhases(board.actions);
    const finding = layoutFindings(phase!, { cursor: true, material: true }).find(
      (item) => item.code === 'WB_LAYOUT_OCCLUSION',
    )!;
    expect(finding.verdict).toBe('fail');
    expect(finding.drawingIds).toEqual(['wb_5', 'wb_5_label', 'wb_2', 'wb_3', 'wb_4']);
    expect(finding.pairs).toEqual(board.occlusions);
  });
});

describe('the detector and the legacy format', () => {
  it.each(boards.occlusion)(
    'the same board with no group id is in the legacy format and is never read for occlusion: $name',
    (board) => {
      const legacy = board.actions.map((action) => {
        const { groupId: _groupId, ...rest } = action as BoardActionInput & { groupId?: string };
        return rest as BoardActionInput;
      });
      const findings = boardPhases(legacy).flatMap((phase) =>
        layoutFindings(phase, { cursor: true, material: true }),
      );
      expect(findings.map((item) => item.code)).not.toContain('WB_LAYOUT_OCCLUSION');
      expect(findings.every((item) => item.pairs === undefined)).toBe(true);
    },
  );
});

describe('numbers that are not finite', () => {
  const line = (id: string, groupId: string, y: number) => ({
    id: `a-${id}`,
    type: 'wb_draw_line',
    elementId: id,
    groupId,
    startX: 100,
    startY: y,
    endX: 300,
    endY: y,
  });

  it('a diagram whose hull cannot be formed is not compared, and nothing throws', () => {
    // The marker's centre is not finite (1e308 + 1e308 / 2 overflows), so the hull of its
    // group is not finite either.
    const actions = [
      { id: 'a0', type: 'wb_open' },
      line('wb_1', 'wbg_1', 300),
      line('wb_2', 'wbg_1', 340),
      {
        id: 'a3',
        type: 'wb_draw_shape',
        elementId: 'wb_3',
        groupId: 'wbg_2',
        shape: 'circle',
        x: 1e308,
        y: 300,
        width: 1e308,
        height: 1e308,
      },
      line('wb_4', 'wbg_2', 320),
      { id: 'a5', type: 'speech', text: 'شرح' },
      { id: 'a6', type: 'wb_clear' },
      { id: 'a7', type: 'wb_close' },
    ] as unknown as BoardActionInput[];
    expect(occlusionsOf(actions)).toEqual([]);
  });

  it('a formula with a coordinate that is not a number has no place, so it covers nothing at x 0', () => {
    const actions = [
      { id: 'a0', type: 'wb_open' },
      {
        id: 'a1',
        type: 'wb_draw_latex',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        latex: 'y = 5',
        x: Number.NaN,
        y: 100,
        width: 400,
        height: 100,
      },
      {
        id: 'a2',
        type: 'wb_draw_line',
        elementId: 'wb_2',
        groupId: 'wbg_2',
        startX: 0,
        startY: 150,
        endX: 300,
        endY: 150,
      },
      { id: 'a3', type: 'speech', text: 'شرح' },
      { id: 'a4', type: 'wb_clear' },
      { id: 'a5', type: 'wb_close' },
    ] as unknown as BoardActionInput[];
    expect(occlusionsOf(actions)).toEqual([]);
  });
});
