/**
 * The lecture board's shared geometry against hand-stated expectations
 * (`tests/fixtures/board-geometry-expectations.json` and
 * `tests/fixtures/whiteboard-expandable/connector-labels.json`, at the repository root so
 * that every reader of the board checks itself against the same numbers) and against a
 * separate point-sampling reference. No expected value here is the code's own output.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BOARD_BASE,
  BOARD_BOTTOM_MARGIN,
  BOARD_CONNECTOR_LABEL_SIZE,
  BOARD_ELEMENT_ID,
  BOARD_GROUP_DRAWING_TYPES,
  BOARD_GROUP_ID,
  BOARD_MIN_OVERLAP_AREA_PX,
  DSL_VERSION,
  boardConnectorLabelBox,
  boardConnectorLabelCandidates,
  boardConnectorLabelId,
  boardFormatOf,
  boardGroupIdOf,
  boardGroupsOf,
  boxBoxMaterial,
  connectorLabelObstruction,
  discBoxMaterial,
  discRegionMaterial,
  geometryOf,
  groupPairVerdict,
  hullsOverlap,
  inkRegionOf,
  isLectureStepEntry,
  lectureStepRun,
  pairVerdict,
  placeBoardConnectorLabel,
  readableConnectorLabelBox,
  rigidHullOf,
  rigidMembersOf,
  strokeBoxMaterial,
  strokeLengthInRegion,
  strokeRegionMaterial,
  type BoardBox,
  type BoardConnectorLabelContext,
  type BoardDisc,
  type BoardFormat,
  type BoardGeometry,
  type BoardGroupVerdict,
  type BoardMember,
  type BoardOperation,
  type BoardPairVerdict,
  type BoardSegment,
  type BoardStroke,
} from '@openmaic/dsl';

import {
  SAMPLING_TOLERANCE,
  sampledBoxOverlap,
  sampledDiscInInk,
  sampledInkRegion,
  sampledStrokeLengthInInk,
} from './board-sampling-reference';

function fixture<T>(path: string): T {
  const url = new URL(`../../../../tests/fixtures/${path}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as T;
}

interface Expectations {
  boxes: Record<string, BoardBox>;
  inkRegion: { name: string; box: BoardBox; ink: BoardBox }[];
  boxBox: {
    name: string;
    a: BoardBox;
    b: BoardBox;
    measure: { sharedWidth: number; sharedHeight: number; area: number };
    material: boolean;
  }[];
  strokeBox: {
    name: string;
    stroke: BoardStroke;
    box: string;
    measure: { lengthInside: number; threshold: number };
    material: boolean;
  }[];
  discBox: {
    name: string;
    disc: BoardDisc;
    box: string;
    measure: { distance: number; spanX: number; spanY: number };
    material: boolean;
  }[];
  shapes: { name: string; operation: BoardOperation; geometry: BoardGeometry | null }[];
  legacyLabel: { name: string; operation: BoardOperation; geometry: BoardGeometry | null }[];
  verdict: {
    name: string;
    a: BoardMember;
    b: BoardMember;
    format?: BoardFormat;
    expect: BoardPairVerdict;
  }[];
  groups: {
    members: Record<string, BoardMember[]>;
    hulls: { group: string; hull: BoardBox | null }[];
    pairs: { name: string; a: string; b: string; expect: BoardGroupVerdict }[];
  };
  stepRuns: {
    actions: BoardOperation[];
    runs: { name: string; speechIndex: number; start: number; end: number }[];
  };
  formats: { name: string; phase: BoardOperation[]; format: BoardFormat }[];
  groupsOf: {
    operations: BoardOperation[];
    cases: {
      name: string;
      uptoIndex?: number;
      groups: { groupId: string | null; members: number[] }[];
    }[];
  };
}

interface LabelExpectations {
  candidates: { name: string; segment: BoardSegment; strokeWidth: number; places: number[][] }[];
  placements: {
    name: string;
    context: BoardConnectorLabelContext;
    covered?: number[];
    expect: { box: BoardBox; candidate: number; clear: boolean };
  }[];
  obstructions: {
    name: string;
    candidate: BoardBox;
    context: BoardConnectorLabelContext;
    expect: { clear: boolean; covered: number };
  }[];
  ranking: {
    name: string;
    context: BoardConnectorLabelContext;
    covered: number[];
    expect: { box: BoardBox; candidate: number; clear: boolean };
  };
}

const expected = fixture<Expectations>('board-geometry-expectations.json');
const labels = fixture<LabelExpectations>('whiteboard-expandable/connector-labels.json');

/** A structure of numbers equal to the hand-stated one, to a millionth. */
function expectClose(actual: unknown, stated: unknown, path = 'value'): void {
  if (typeof stated === 'number') {
    expect(actual, path).toBeTypeOf('number');
    expect(Math.abs((actual as number) - stated), path).toBeLessThan(1e-6);
  } else if (stated !== null && typeof stated === 'object') {
    expect(actual, path).toBeTypeOf('object');
    expect(Object.keys(actual as object).sort(), path).toEqual(Object.keys(stated).sort());
    for (const [key, value] of Object.entries(stated)) {
      expectClose((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
    }
  } else {
    expect(actual, path).toBe(stated);
  }
}

/** Frozen all the way down, so a function that writes to its input throws. */
function frozen<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

describe('the shared board files', () => {
  it('are dependency-free: each imports its sibling contract files only', () => {
    for (const file of ['board-metrics', 'board-connector', 'board-geometry', 'board-state']) {
      const url = new URL(`../src/${file}.ts`, import.meta.url);
      const source = readFileSync(fileURLToPath(url), 'utf8');
      const imported = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]!);
      for (const path of imported) expect(path, `${file}: ${path}`).toMatch(/^\.\/[a-z-]+\.js$/);
      expect(source, file).not.toMatch(/@openmaic\/|\bimport\(/);
    }
  });

  it('the serialized format version does not move for an additive action type', () => {
    expect(DSL_VERSION).toBe('0.3.0');
  });
});

describe('the board constants', () => {
  it('names the base sheet, the bottom margin and the two id patterns once', () => {
    expect(BOARD_BASE).toEqual({ width: 1000, height: 562.5 });
    expect(BOARD_BOTTOM_MARGIN).toBe(20.5);
    expect(BOARD_ELEMENT_ID.source).toBe('^wb_[0-9]+$');
    expect(BOARD_GROUP_ID.source).toBe('^wbg_[0-9]+$');
    expect(BOARD_MIN_OVERLAP_AREA_PX).toBe(100);
    expect(BOARD_CONNECTOR_LABEL_SIZE).toEqual({ width: 160, height: 36 });
    expect([...BOARD_GROUP_DRAWING_TYPES]).toEqual([
      'wb_draw_text',
      'wb_draw_shape',
      'wb_draw_latex',
      'wb_draw_table',
      'wb_draw_line',
    ]);
  });

  it('the two patterns never match each other, and match nothing but a minted id', () => {
    for (const id of ['wb_1', 'wb_0', 'wb_120']) {
      expect(BOARD_ELEMENT_ID.test(id), id).toBe(true);
      expect(BOARD_GROUP_ID.test(id), id).toBe(false);
    }
    for (const id of ['wbg_1', 'wbg_0', 'wbg_120']) {
      expect(BOARD_GROUP_ID.test(id), id).toBe(true);
      expect(BOARD_ELEMENT_ID.test(id), id).toBe(false);
    }
    for (const id of [
      '',
      'wb_',
      'wbg_',
      'wb_1a',
      'wbg_1a',
      ' wb_1',
      'wb_1 ',
      'WB_1',
      'graph',
      'wb_1_label',
      // Only the ASCII digits: Arabic-Indic and full-width digits are not an id.
      'wb_١٢',
      'wbg_١٢',
      'wb_１２',
      'wb_1\n',
    ]) {
      expect(BOARD_ELEMENT_ID.test(id), id).toBe(false);
      expect(BOARD_GROUP_ID.test(id), id).toBe(false);
    }
  });
});

describe('inkRegionOf', () => {
  it.each(expected.inkRegion)('$name', ({ box, ink }) => {
    expect(inkRegionOf(box)).toEqual(ink);
    expect(sampledInkRegion(box)).toEqual(ink);
  });

  it('keeps at least half of each side and is never empty for a box with a size', () => {
    for (const [width, height] of [
      [1, 1],
      [3, 400],
      [400, 3],
      [15.9, 15.9],
      [16, 16],
      [1000, 2000],
    ] as const) {
      const ink = inkRegionOf({ x: 0, y: 0, width, height });
      expect(ink.width).toBeGreaterThanOrEqual(width / 2);
      expect(ink.height).toBeGreaterThanOrEqual(height / 2);
      expect(ink.width).toBeGreaterThan(0);
      expect(ink.height).toBeGreaterThan(0);
    }
  });
});

describe('boxBoxMaterial: shared width ≥ 8 and shared height ≥ 8 and shared area ≥ 100', () => {
  it.each(expected.boxBox)('$name', ({ a, b, measure, material }) => {
    // The stated measure decides by the rule as written, in either order of the pair.
    const byRule = measure.sharedWidth >= 8 && measure.sharedHeight >= 8 && measure.area >= 100;
    expect(byRule).toBe(material);
    expect(boxBoxMaterial(a, b)).toBe(material);
    expect(boxBoxMaterial(b, a)).toBe(material);
    expect(hullsOverlap(a, b)).toBe(material);
    // The sampling reference measures the same shared sides.
    const sampled = sampledBoxOverlap(a, b);
    expect(Math.abs(sampled.sharedWidth - measure.sharedWidth)).toBeLessThan(SAMPLING_TOLERANCE);
    expect(Math.abs(sampled.sharedHeight - measure.sharedHeight)).toBeLessThan(SAMPLING_TOLERANCE);
  });
});

describe('strokeBoxMaterial: the centre line inside the ink region widened by half the stroke', () => {
  it.each(expected.strokeBox)('$name', ({ stroke, box, measure, material }) => {
    const content = expected.boxes[box]!;
    const ink = inkRegionOf(content);
    // The threshold is min(8, shorter side of the widened region).
    expect(Math.min(8, ink.width + stroke.width, ink.height + stroke.width)).toBe(
      measure.threshold,
    );
    expect(measure.lengthInside >= measure.threshold).toBe(material);

    expect(strokeBoxMaterial(stroke, content)).toBe(material);
    expect(strokeRegionMaterial(stroke, ink)).toBe(material);
    expect(Math.abs(strokeLengthInRegion(stroke, ink) - measure.lengthInside)).toBeLessThan(1e-3);
    // The same stroke drawn from its other end.
    const reversed = {
      startX: stroke.endX,
      startY: stroke.endY,
      endX: stroke.startX,
      endY: stroke.startY,
      width: stroke.width,
    };
    expect(strokeBoxMaterial(reversed, content)).toBe(material);
    expect(Math.abs(strokeLengthInRegion(reversed, ink) - measure.lengthInside)).toBeLessThan(1e-3);

    const sampled = sampledStrokeLengthInInk(stroke, content);
    expect(Math.abs(sampled - measure.lengthInside)).toBeLessThan(SAMPLING_TOLERANCE);
  });

  it('a length that equals its threshold is exact along an axis, not rounded into it', () => {
    const ink = inkRegionOf(expected.boxes.T!);
    expect(
      strokeLengthInRegion({ startX: 50, startY: 150, endX: 115, endY: 150, width: 2 }, ink),
    ).toBe(8);
    expect(
      strokeLengthInRegion(
        { startX: 200, startY: 290, endX: 200, endY: 320, width: 1 },
        {
          x: 103,
          y: 303,
          width: 194,
          height: 6,
        },
      ),
    ).toBe(7);
  });

  it('a region with no width or no height holds no ink', () => {
    const stroke = { startX: 0, startY: 50, endX: 100, endY: 50, width: 4 };
    expect(strokeRegionMaterial(stroke, { x: 10, y: 40, width: 80, height: 0 })).toBe(false);
    expect(strokeRegionMaterial(stroke, { x: 10, y: 40, width: 0, height: 20 })).toBe(false);
  });

  it('a stroke with an end that is not finite has no length inside, along an axis or not', () => {
    const ink = inkRegionOf(expected.boxes.T!);
    // Along x through the middle of the ink (y 150), running off to infinity.
    for (const stroke of [
      { startX: 0, startY: 150, endX: Infinity, endY: 150, width: 2 },
      { startX: -Infinity, startY: 150, endX: 600, endY: 150, width: 2 },
      { startX: 300, startY: -Infinity, endX: 300, endY: Infinity, width: 2 },
      { startX: 0, startY: 150, endX: Number.NaN, endY: 150, width: 2 },
      // Not along an axis.
      { startX: 0, startY: 100, endX: Infinity, endY: 200, width: 2 },
    ]) {
      expect(strokeLengthInRegion(stroke, ink), JSON.stringify(stroke)).toBe(0);
      expect(strokeBoxMaterial(stroke, expected.boxes.T!)).toBe(false);
    }
    // A region that is not finite holds no measurable length either.
    const finite = { startX: 0, startY: 150, endX: 600, endY: 150, width: 2 };
    expect(strokeLengthInRegion(finite, { x: 108, y: 108, width: Infinity, height: 84 })).toBe(0);
  });
});

describe('discBoxMaterial: the centre closer than the radius, and the part inside spanning both axes', () => {
  it.each(expected.discBox)('$name', ({ disc, box, measure, material }) => {
    const content = expected.boxes[box]!;
    const ink = inkRegionOf(content);
    const byRule =
      measure.distance < disc.r &&
      measure.spanX >= Math.min(8, ink.width) &&
      measure.spanY >= Math.min(8, ink.height);
    expect(byRule).toBe(material);
    expect(discBoxMaterial(disc, content)).toBe(material);
    expect(discRegionMaterial(disc, ink)).toBe(material);

    const sampled = sampledDiscInInk(disc, content);
    expect(Math.abs(sampled.distance - measure.distance)).toBeLessThan(SAMPLING_TOLERANCE);
    expect(Math.abs(sampled.spanX - measure.spanX)).toBeLessThan(SAMPLING_TOLERANCE);
    expect(Math.abs(sampled.spanY - measure.spanY)).toBeLessThan(SAMPLING_TOLERANCE);
  });

  it('a disc with no radius covers nothing', () => {
    expect(discBoxMaterial({ cx: 300, cy: 150, r: 0 }, expected.boxes.T!)).toBe(false);
  });
});

describe('geometryOf: the shape of one drawing', () => {
  it.each(expected.shapes)('$name', ({ operation, geometry }) => {
    expectClose(geometryOf(operation), geometry);
  });

  it.each(expected.legacyLabel)('the label of a connector, legacy place: $name', (entry) => {
    expectClose(geometryOf(entry.operation, 'label'), entry.geometry);
    if (entry.geometry?.shape === 'box') {
      const segment = entry.operation as unknown as BoardSegment;
      expect(boardConnectorLabelBox(segment)).toEqual(entry.geometry.box);
    }
  });

  it('a connector label is listed under its own id', () => {
    expect(boardConnectorLabelId('wb_7')).toBe('wb_7_label');
  });

  it('a text, a formula or a table whose place is not a finite number has no shape', () => {
    // The size estimate alone would put such a drawing at 0: a box at the origin that the
    // board never shows.
    for (const type of ['wb_draw_text', 'wb_draw_latex', 'wb_draw_table']) {
      const drawing = { type, content: 'x', latex: 'x', width: 300, height: 60, data: [['a']] };
      for (const [x, y] of [
        [Number.NaN, 100],
        [100, Number.NaN],
        [Infinity, 100],
        [100, -Infinity],
        ['60', 100],
        [undefined, 100],
      ]) {
        expect(
          geometryOf({ ...drawing, x, y }),
          `${type} at ${String(x)}, ${String(y)}`,
        ).toBeNull();
      }
      // The same drawing at a finite place has its box there.
      expect(geometryOf({ ...drawing, x: 60, y: 100 })).toMatchObject({
        shape: 'box',
        box: { x: 60, y: 100, width: 300 },
      });
    }
  });
});

describe('pairVerdict: the verdict is pair-specific', () => {
  it.each(expected.verdict)('$name', ({ a, b, format, expect: verdict }) => {
    expect(pairVerdict(a, b, format)).toEqual(verdict);
    expect(pairVerdict(b, a, format)).toEqual(verdict);
  });

  it('never reads groupId: the same pair in one group, in two, and in none', () => {
    const [text, line] = [expected.verdict[3]!.b, expected.verdict[3]!.a];
    for (const [first, second] of [
      ['wbg_1', 'wbg_1'],
      ['wbg_1', 'wbg_2'],
      [null, null],
    ] as const) {
      expect(
        pairVerdict({ ...text, groupId: first }, { ...line, groupId: second }).unintended,
      ).toBe(true);
    }
  });

  it('a mixed-format board is checked under the expandable rules', () => {
    const own = expected.verdict.find((entry) => entry.format === 'legacy')!;
    expect(pairVerdict(own.a, own.b, 'mixed').unintended).toBe(true);
    expect(pairVerdict(own.a, own.b).unintended).toBe(true);
    expect(pairVerdict(own.a, own.b, 'legacy').unintended).toBe(false);
  });
});

describe('rigid hulls and the criterion between two groups', () => {
  const { members, hulls, pairs } = expected.groups;

  it.each(hulls)('the rigid hull of $group', ({ group, hull }) => {
    expect(rigidHullOf(members[group]!)).toEqual(hull);
  });

  it('only free lines and markers are rigid', () => {
    expect(rigidMembersOf(members.graph!).map((member) => member.id)).toEqual([
      'wb_1',
      'wb_2',
      'wb_3',
    ]);
    expect(rigidMembersOf(members.lineAndConnector!).map((member) => member.id)).toEqual(['wb_14']);
    expect(rigidMembersOf(members.textOnly!)).toEqual([]);
  });

  it.each(pairs)('$name', ({ a, b, expect: verdict }) => {
    expect(groupPairVerdict(members[a]!, members[b]!)).toEqual(verdict);
  });

  it('gives the same answer on a second pass', () => {
    for (const { a, b } of pairs) {
      expect(groupPairVerdict(members[a]!, members[b]!)).toEqual(
        groupPairVerdict(members[a]!, members[b]!),
      );
    }
  });

  const line = (id: string, startX: number, endX: number): BoardMember => ({
    id,
    kind: 'line',
    groupId: 'wbg_9',
    geometry: { shape: 'stroke', stroke: { startX, startY: 0, endX, endY: 0, width: 2 } },
  });

  it('a hull whose width is past the largest number cannot be formed: no test applies, nothing throws', () => {
    // Each end is finite; the hull's width, 2e308 and the stroke, is not.
    const endless = [line('h1', -1e308, 1e308), line('h2', -1e308, 1e308)];
    expect(rigidHullOf(endless)).toBeNull();
    const none = { test: 'none', material: false };
    // Against a diagram, in either order.
    expect(groupPairVerdict(endless, members.graphOnTop!)).toEqual(none);
    expect(groupPairVerdict(members.graphOnTop!, endless)).toEqual(none);
    expect(groupPairVerdict(endless, endless)).toEqual(none);
    // One line of another group against it.
    expect(groupPairVerdict(members.loneLine!, endless)).toEqual(none);
    expect(groupPairVerdict(endless, members.lonePoint!)).toEqual(none);
  });

  it('a member with a number that is not a number leaves its group without a hull', () => {
    const broken = [line('n1', Number.NaN, 300), line('n2', 100, 300)];
    expect(rigidHullOf(broken)).toBeNull();
    const none = { test: 'none', material: false };
    expect(groupPairVerdict(broken, members.graph!)).toEqual(none);
    expect(groupPairVerdict(members.graph!, broken)).toEqual(none);
    expect(groupPairVerdict(members.lonePoint!, broken)).toEqual(none);
    // The lone member is the broken one: the test applies, and nothing is material.
    expect(groupPairVerdict([line('n3', Number.NaN, 300)], members.graph!)).toEqual({
      test: 'member-hull',
      material: false,
      member: 'n3',
    });
  });
});

describe('lectureStepRun', () => {
  const { actions, runs } = expected.stepRuns;

  it.each(runs)('$name', ({ speechIndex, start, end }) => {
    expect(lectureStepRun(actions, speechIndex)).toEqual({ start, end });
  });

  it('an entry of a step is a drawing, a transform or a reference', () => {
    const entries = actions.filter(isLectureStepEntry).map((action) => action.type);
    expect(entries).toEqual([
      'wb_draw_text',
      'wb_refer',
      'wb_draw_latex',
      'wb_transform',
      'wb_refer',
      'wb_draw_line',
      'wb_draw_shape',
      'wb_draw_table',
    ]);
    expect(isLectureStepEntry(undefined)).toBe(false);
  });
});

describe('boardFormatOf', () => {
  it.each(expected.formats)('$name', ({ phase, format }) => {
    expect(boardFormatOf(phase)).toBe(format);
  });
});

describe('boardGroupsOf: reads the stored groupId and detects nothing', () => {
  const { operations, cases } = expected.groupsOf;

  it.each(cases)('$name', ({ uptoIndex, groups }) => {
    expect(
      uptoIndex === undefined ? boardGroupsOf(operations) : boardGroupsOf(operations, uptoIndex),
    ).toEqual(groups);
  });

  it('boardGroupIdOf: a valid id on one of the five drawing types, or null', () => {
    expect(boardGroupIdOf({ type: 'wb_draw_line', groupId: 'wbg_4' })).toBe('wbg_4');
    expect(boardGroupIdOf({ type: 'wb_draw_line', groupId: 'graph' })).toBeNull();
    expect(boardGroupIdOf({ type: 'wb_draw_line' })).toBeNull();
    expect(boardGroupIdOf({ type: 'wb_draw_chart', groupId: 'wbg_4' })).toBeNull();
    expect(boardGroupIdOf({ type: 'wb_refer', groupId: 'wbg_4' })).toBeNull();
  });
});

describe('a connector label on an expandable-format board', () => {
  const { width, height } = BOARD_CONNECTOR_LABEL_SIZE;
  const boxAt = ([x, y]: number[]): BoardBox => ({ x: x!, y: y!, width, height });

  it.each(labels.candidates)('candidates: $name', ({ segment, strokeWidth, places }) => {
    expect(boardConnectorLabelCandidates(segment, strokeWidth)).toEqual(places.map(boxAt));
  });

  it('a stroke with a number that is not finite has no candidate and no place', () => {
    const stroke = { startX: 100, startY: Number.NaN, endX: 300, endY: 200, width: 2 };
    expect(boardConnectorLabelCandidates(stroke, 2)).toEqual([]);
    expect(readableConnectorLabelBox({ stroke, live: [] })).toBeNull();
    expect(placeBoardConnectorLabel([], () => ({ clear: true, covered: 0 }))).toBeNull();
  });

  it('a stroke of finite numbers always has a place, also when its two ends add up past the largest number', () => {
    // Both ends at y 1e308: their sum is not finite, their midpoint is 1e308. Every place
    // beside the stroke rounds out of range, so the last candidate is the one left: 8
    // right of the midpoint (508), and 18 above it, which 1e308 cannot tell from itself.
    const point = { startX: 500, startY: 1e308, endX: 500, endY: 1e308, width: 2 };
    const place = { x: 508, y: 1e308, width: 160, height: 36 };
    expect(boardConnectorLabelCandidates(point, 2)).toEqual([place]);
    expect(readableConnectorLabelBox({ stroke: point, live: [] })).toEqual({
      box: place,
      candidate: 0,
      clear: true,
    });
    // The same for a long stroke between two such ends.
    const long = { startX: 500, startY: 1e308, endX: 500, endY: 1.7e308, width: 2 };
    const candidates = boardConnectorLabelCandidates(long, 2);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.x).toBe(508);
    expect(Number.isFinite(candidates[0]!.y)).toBe(true);
    expect(candidates[0]!.y).toBeGreaterThan(1e308);
    // An ordinary stroke keeps its legacy last candidate, to the last digit.
    const ordinary = { startX: 300, startY: 200, endX: 300, endY: 300 };
    expect(boardConnectorLabelCandidates(ordinary, 2).at(-1)).toEqual({
      x: 308,
      y: 232,
      width: 160,
      height: 36,
    });
  });

  it.each(labels.obstructions)('obstruction: $name', ({ candidate, context, expect: stated }) => {
    const obstruction = connectorLabelObstruction(candidate, context);
    expect(obstruction.clear).toBe(stated.clear);
    expect(Math.abs(obstruction.covered - stated.covered)).toBeLessThan(1e-6);
  });

  it.each(labels.placements)('placement: $name', ({ context, covered, expect: stated }) => {
    expect(readableConnectorLabelBox(context)).toEqual(stated);
    if (covered) {
      const places = boardConnectorLabelCandidates(context.stroke, context.stroke.width);
      expect(places.map((place) => connectorLabelObstruction(place, context).covered)).toEqual(
        covered,
      );
    }
  });

  it(labels.ranking.name, () => {
    const { context, covered, expect: stated } = labels.ranking;
    const places = boardConnectorLabelCandidates(context.stroke, context.stroke.width);
    const measured = places.map((place) => connectorLabelObstruction(place, context));
    expect(measured.map((obstruction) => obstruction.clear)).toEqual(covered.map(() => false));
    expect(measured.map((obstruction) => obstruction.covered)).toEqual(covered);
    expect(readableConnectorLabelBox(context)).toEqual(stated);
  });

  it('a covered measure that is not finite ranks last', () => {
    const places = [boxAt([10, 10]), boxAt([200, 10])];
    const placement = placeBoardConnectorLabel(places, (place) => ({
      clear: false,
      covered: place.x === 10 ? Number.NaN : 500,
    }));
    expect(placement).toEqual({ box: places[1], candidate: 1, clear: false });
  });
});

describe('determinism and purity', () => {
  it('the same input gives the same output twice, and no input is written to', () => {
    const data = frozen(structuredClone(expected));
    const labelData = frozen(structuredClone(labels));
    const run = () => ({
      ink: data.inkRegion.map((entry) => inkRegionOf(entry.box)),
      boxes: data.boxBox.map((entry) => boxBoxMaterial(entry.a, entry.b)),
      strokes: data.strokeBox.map((entry) => [
        strokeBoxMaterial(entry.stroke, data.boxes[entry.box]!),
        strokeLengthInRegion(entry.stroke, inkRegionOf(data.boxes[entry.box]!)),
      ]),
      discs: data.discBox.map((entry) => discBoxMaterial(entry.disc, data.boxes[entry.box]!)),
      shapes: data.shapes.map((entry) => geometryOf(entry.operation)),
      verdicts: data.verdict.map((entry) => pairVerdict(entry.a, entry.b, entry.format)),
      groups: data.groups.pairs.map((entry) =>
        groupPairVerdict(data.groups.members[entry.a]!, data.groups.members[entry.b]!),
      ),
      hulls: data.groups.hulls.map((entry) => rigidHullOf(data.groups.members[entry.group]!)),
      runs: data.stepRuns.runs.map((entry) =>
        lectureStepRun(data.stepRuns.actions, entry.speechIndex),
      ),
      formats: data.formats.map((entry) => boardFormatOf(entry.phase)),
      groupsOf: boardGroupsOf(data.groupsOf.operations),
      labels: labelData.placements.map((entry) => readableConnectorLabelBox(entry.context)),
    });
    expect(run()).toEqual(run());
  });

  it('a place that is not a number makes no pair material', () => {
    const box = { x: 100, y: 100, width: 400, height: 100 };
    expect(boxBoxMaterial(box, { x: Number.NaN, y: 100, width: 400, height: 100 })).toBe(false);
    expect(boxBoxMaterial({ x: 100, y: 100, width: Number.NaN, height: 100 }, box)).toBe(false);
    expect(
      strokeBoxMaterial({ startX: Number.NaN, startY: 150, endX: 600, endY: 150, width: 2 }, box),
    ).toBe(false);
    expect(discBoxMaterial({ cx: Number.NaN, cy: 150, r: 12 }, box)).toBe(false);
    expect(discBoxMaterial({ cx: 300, cy: 150, r: Number.NaN }, box)).toBe(false);
    expect(rigidHullOf([])).toBeNull();
    // A stroke whose width is not a number is read by its centre line alone.
    const unsized = { startX: 0, startY: 150, endX: 600, endY: 150, width: Number.NaN };
    expect(strokeLengthInRegion(unsized, inkRegionOf(box))).toBe(384);
  });

  it('a very large finite coordinate is valid: there is no number bound', () => {
    const far = 4e9;
    const a = { x: 100, y: far, width: 400, height: 100 };
    const b = { x: 292, y: far + 87.5, width: 100, height: 50 };
    expect(boxBoxMaterial(a, b)).toBe(true);
    expect(
      strokeBoxMaterial({ startX: 0, startY: far + 50, endX: 600, endY: far + 50, width: 2 }, a),
    ).toBe(true);
    expect(discBoxMaterial({ cx: 300, cy: far + 50, r: 12 }, a)).toBe(true);
    expect(geometryOf({ type: 'wb_draw_latex', latex: 'x', x: 60, y: far })).toEqual({
      shape: 'box',
      box: { x: 60, y: far, width: 400, height: 80 },
    });
  });
});
