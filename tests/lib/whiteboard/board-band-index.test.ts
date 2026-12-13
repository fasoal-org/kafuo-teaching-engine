/**
 * The band index and the bounded projection of the expandable lecture board
 * (`lib/whiteboard/board-band-index.ts`).
 *
 * Every expected number below is stated by hand from the rules: a band is 562.5 units, an
 * element is registered in every band its span touches, a lookup returns what is registered
 * in the asked bands, and a fragment draws the same ink inside the window. The sizes of the
 * stress cases are test inputs, not limits.
 */
import { describe, expect, it } from 'vitest';
import type { PPTElement, PPTLineElement, PPTShapeElement, PPTTableElement } from '@openmaic/dsl';

import {
  BOARD_BAND,
  BOARD_BOUNDED_SIZE,
  BOARD_FRAGMENT_PAD,
  BOARD_TALL_BANDS,
  EMPTY_BOARD_BAND_INDEX,
  addToBoardBandIndex,
  boardBandIndexDump,
  boardBandOf,
  boardElementSpan,
  boardRenderedRange,
  buildBoardBandIndex,
  lookupBoardBands,
  projectBoardElement,
  removeFromBoardBandIndex,
  replaceInBoardBandIndex,
  type BoardBandIndex,
  type BoardProjection,
  type BoardRenderWindow,
} from '@/lib/whiteboard/board-band-index';

const B = 562.5;

const text = (id: string, top: number, height = 60, extra: Record<string, unknown> = {}) =>
  ({
    id,
    type: 'text',
    content: '<p style="font-size: 18px;">x</p>',
    left: 40,
    top,
    width: 400,
    height,
    rotate: 0,
    defaultFontName: 'Microsoft YaHei',
    defaultColor: '#333333',
    ...extra,
  }) as unknown as PPTElement;

const latex = (id: string, top: number, height = 80, extra: Record<string, unknown> = {}) =>
  ({
    id,
    type: 'latex',
    left: 40,
    top,
    width: 400,
    height,
    rotate: 0,
    latex: 'y = x',
    html: '<span class="katex">y = x</span>',
    color: '#000000',
    fixedRatio: true,
    ...extra,
  }) as unknown as PPTElement;

const cell = (id: string, value: string) => ({ id, colspan: 1, rowspan: 1, text: value });

const table = (
  id: string,
  top: number,
  height: number,
  rows: number,
  extra: Record<string, unknown> = {},
) =>
  ({
    id,
    type: 'table',
    left: 40,
    top,
    width: 300,
    height,
    rotate: 0,
    colWidths: [0.5, 0.5],
    cellMinHeight: 36,
    data: Array.from({ length: rows }, (_, row) => [
      cell(`${id}-${row}-0`, `r${row}`),
      cell(`${id}-${row}-1`, `${row}`),
    ]),
    outline: { width: 2, style: 'solid', color: '#eeece1' },
    ...extra,
  }) as unknown as PPTElement;

/** A line whose first end is at `(left, top)` and whose second end is `(dx, dy)` away. */
const line = (
  id: string,
  top: number,
  dy: number,
  extra: Record<string, unknown> = {},
  dx = 0,
  left = 100,
) =>
  ({
    id,
    type: 'line',
    left: Math.min(left, left + dx),
    top: Math.min(top, top + dy),
    width: 2,
    start: [dx < 0 ? -dx : 0, dy < 0 ? -dy : 0],
    end: [dx < 0 ? 0 : dx, dy < 0 ? 0 : dy],
    style: 'solid',
    color: '#333333',
    points: ['', ''],
    ...extra,
  }) as unknown as PPTElement;

const RECTANGLE = 'M 0 0 L 1000 0 L 1000 1000 L 0 1000 Z';
const CIRCLE = 'M 500 0 A 500 500 0 1 1 499 0 Z';
const TRIANGLE = 'M 500 0 L 1000 1000 L 0 1000 Z';

const shape = (id: string, top: number, height: number, path = RECTANGLE, width = 200) =>
  ({
    id,
    type: 'shape',
    viewBox: [1000, 1000],
    path,
    left: 300,
    top,
    width,
    height,
    rotate: 0,
    fill: '#5b9bd5',
    fixedRatio: false,
  }) as unknown as PPTElement;

/** The direct comparison the index is checked against: the span's bands meet the asked ones. */
function direct(elements: readonly PPTElement[], first: number, last: number): string[] {
  const ids = new Set<string>();
  for (const element of elements) {
    const span = boardElementSpan(element);
    if (!span || (boardBandOf(span.top) <= last && boardBandOf(span.bottom) >= first)) {
      ids.add(element.id);
    }
  }
  return [...ids].sort();
}

const found = (index: BoardBandIndex, first: number, last: number): string[] =>
  [...lookupBoardBands(index, first, last)].sort();

/** A repeatable sequence of numbers in 0 … 1. */
function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A dense board about 20,000 units high: every kind, some tall, some with no span. */
function denseBoard(count: number, seed: number): PPTElement[] {
  const next = sequence(seed);
  const elements: PPTElement[] = [];
  for (let k = 0; k < count; k += 1) {
    const top = Math.round(next() * 80000) / 4;
    const kind = k % 7;
    if (kind === 0) elements.push(text(`t${k}`, top, 40 + Math.round(next() * 200)));
    else if (kind === 1) elements.push(latex(`f${k}`, top, 60));
    else if (kind === 2) elements.push(table(`g${k}`, top, 120, 3));
    else if (kind === 3) elements.push(line(`l${k}`, top, Math.round(next() * 600) - 300));
    else if (kind === 4) elements.push(shape(`s${k}`, top, 16, CIRCLE, 16));
    else if (kind === 5) elements.push(text(`h${k}`, top, 562.5 * (1 + Math.round(next() * 6))));
    else elements.push(line(`v${k}`, top, 4000 + Math.round(next() * 12000)));
  }
  elements.push(text('no-top', Number.NaN));
  elements.push(line('no-end', 400, Number.POSITIVE_INFINITY));
  return elements;
}

describe('bands and the rendered range', () => {
  it('puts a y in the band that covers it, at the top of the board and far down', () => {
    expect(BOARD_BAND).toBe(562.5);
    expect(boardBandOf(0)).toBe(0);
    expect(boardBandOf(562.25)).toBe(0);
    expect(boardBandOf(562.5)).toBe(1);
    expect(boardBandOf(-0.25)).toBe(-1);
    expect(boardBandOf(-562.5)).toBe(-1);
    expect(boardBandOf(-562.75)).toBe(-2);
    expect(boardBandOf(1_000_000 * B)).toBe(1_000_000);
    expect(boardBandOf(1_000_000 * B - 0.25)).toBe(999_999);
  });

  it('covers the visible range and adds one band above and one below', () => {
    // The base sheet seen whole: band 0, so bands -1 … 1.
    expect(boardRenderedRange(0, 562.5)).toEqual({ first: -1, last: 1, top: -562.5, bottom: 1125 });
    // A quarter unit into band 1 reaches it.
    expect(boardRenderedRange(0, 562.75)).toEqual({
      first: -1,
      last: 2,
      top: -562.5,
      bottom: 1687.5,
    });
    expect(boardRenderedRange(100, 400)).toEqual({ first: -1, last: 1, top: -562.5, bottom: 1125 });
    expect(boardRenderedRange(562.5, 1125)).toEqual({ first: 0, last: 2, top: 0, bottom: 1687.5 });
    // A centred board: the range starts above the sheet.
    expect(boardRenderedRange(-100, 662.5)).toEqual({
      first: -2,
      last: 2,
      top: -1125,
      bottom: 1687.5,
    });
    // Nothing visible yet (a container not measured): the band of the top, and its neighbours.
    expect(boardRenderedRange(300, 300)).toEqual({ first: -1, last: 1, top: -562.5, bottom: 1125 });
  });

  it('is five windows high at zoom 0.2 and a fifth of a window at zoom 5', () => {
    // Window 562.5: zoom 0.2 shows 2812.5 units, zoom 5 shows 112.5.
    expect(boardRenderedRange(0, 2812.5)).toEqual({
      first: -1,
      last: 5,
      top: -562.5,
      bottom: 3375,
    });
    expect(boardRenderedRange(1000, 1112.5)).toEqual({ first: 0, last: 2, top: 0, bottom: 1687.5 });
  });

  it('gives the same range, one million bands lower, for the same visible content', () => {
    const near = boardRenderedRange(700, 1262.5);
    const far = boardRenderedRange(700 + 1_000_000 * B, 1262.5 + 1_000_000 * B);
    expect(near).toEqual({ first: 0, last: 3, top: 0, bottom: 2250 });
    expect(far).toEqual({
      first: 1_000_000,
      last: 1_000_003,
      top: 562_500_000,
      bottom: 562_502_250,
    });
  });
});

describe('the span of an element', () => {
  it('is a box from its top to its bottom', () => {
    expect(boardElementSpan(text('a', 100, 60))).toEqual({ top: 100, bottom: 160 });
    expect(boardElementSpan(latex('b', 700))).toEqual({ top: 700, bottom: 780 });
    expect(boardElementSpan(shape('c', 20, 16, CIRCLE, 16))).toEqual({ top: 20, bottom: 36 });
  });

  it('is the two ends of a line, widened by half its stroke and by its end markers', () => {
    // Stroke 2: half is 1.
    expect(boardElementSpan(line('a', 100, 300))).toEqual({ top: 99, bottom: 401 });
    // Drawn upward: the same two ends.
    expect(boardElementSpan(line('b', 400, -300))).toEqual({ top: 99, bottom: 401 });
    // An arrowhead reaches 1.5 × max(2, stroke) = 3 from its end.
    expect(boardElementSpan(line('c', 100, 300, { points: ['', 'arrow'] }))).toEqual({
      top: 97,
      bottom: 403,
    });
    // Stroke 10 with a dot: max(5, 15) = 15.
    expect(boardElementSpan(line('d', 100, 300, { width: 10, points: ['dot', ''] }))).toEqual({
      top: 85,
      bottom: 415,
    });
    // A control point above the two ends is part of the path.
    expect(boardElementSpan(line('e', 100, 300, { curve: [50, -80] }))).toEqual({
      top: 19,
      bottom: 401,
    });
  });

  it('holds a turned box, a text that needs more than its box, and a table of many rows', () => {
    // 200 × 100 turned a quarter: 100 above and below its middle, 150.
    const turned = boardElementSpan(text('a', 100, 100, { width: 200, rotate: 90 }))!;
    expect(turned.top).toBeCloseTo(50, 9);
    expect(turned.bottom).toBeCloseTo(250, 9);
    // 100 characters at 20 px in 200 usable units: ceil(100 × 20 × 0.55 / 200) = 6 lines,
    // 6 × 20 × 1.5 + 5 + 20 = 205.
    const long = text('b', 300, 40, {
      width: 220,
      content: `<p style="font-size: 20px;">${'س'.repeat(100)}</p>`,
    });
    expect(boardElementSpan(long)).toEqual({ top: 300, bottom: 505 });
    // Five rows of at least 36 in a box of 100.
    expect(boardElementSpan(table('c', 1000, 100, 5))).toEqual({ top: 1000, bottom: 1180 });
  });

  it('counts a line for every paragraph, list item, line break and div of a text', () => {
    const spanOf = (content: string) => boardElementSpan(text('a', 0, 100, { content }));
    // Forty paragraphs of two characters at 18 px in a box 100 high: forty lines, not the
    // one line their eighty characters would make. 40 × 18 × 1.5 + 40 × 5 + 20 = 1300.
    const many = '<p style="font-size: 18px;">اب</p>'.repeat(40);
    expect(spanOf(many)).toEqual({ top: 0, bottom: 1300 });
    // Its lines between 1126 and 1300 are on screen at 1126 … 1688.5 (bands 2 … 3,
    // rendered 1 … 4): the text is registered in bands 0 … 2 and is found.
    const range = boardRenderedRange(1126, 1688.5);
    expect(range).toMatchObject({ first: 1, last: 4 });
    const index = buildBoardBandIndex([text('many', 0, 100, { content: many })]);
    expect(boardBandIndexDump(index).bands.map(([band]) => band)).toEqual([0, 1, 2]);
    expect(found(index, range.first, range.last)).toEqual(['many']);
    // Three lines in one paragraph: 3 × 18 × 1.5 + 5 + 20 = 106.
    expect(spanOf('<p style="font-size: 18px;">a<br>b<br/>c</p>')).toEqual({ top: 0, bottom: 106 });
    // Two list items, then two divs, at the 16 px default: 2 × 16 × 1.5 + 5 + 20 = 73.
    expect(
      boardElementSpan(text('b', 0, 10, { content: '<ul><li>x</li><li>y</li></ul>' })),
    ).toEqual({ top: 0, bottom: 73 });
    expect(boardElementSpan(text('c', 0, 10, { content: '<div>one</div><div>two</div>' }))).toEqual(
      {
        top: 0,
        bottom: 73,
      },
    );
    // A tag that only starts with the same letter is not a block: one line, 16 × 1.5 + 5 + 20.
    expect(boardElementSpan(text('d', 0, 10, { content: '<pre>x</pre>' }))).toEqual({
      top: 0,
      bottom: 49,
    });
  });

  it('is null when a number it is formed from is not finite', () => {
    expect(boardElementSpan(text('a', Number.NaN))).toBeNull();
    expect(boardElementSpan(text('b', 10, Number.POSITIVE_INFINITY))).toBeNull();
    expect(boardElementSpan(line('c', 10, Number.NaN))).toBeNull();
    expect(boardElementSpan(line('d', 10, 50, { width: Number.NaN }))).toBeNull();
  });
});

describe('the index: lookup', () => {
  const board = denseBoard(420, 20261208);
  const index = buildBoardBandIndex(board);

  it('equals a direct comparison of every span, for every range of the board', () => {
    let checked = 0;
    for (let first = -3; first <= 40; first += 1) {
      for (const bands of [1, 2, 3, 5, 9, 14]) {
        const last = first + bands - 1;
        expect(found(index, first, last), `bands ${first} … ${last}`).toEqual(
          direct(board, first, last),
        );
        checked += 1;
      }
    }
    expect(checked).toBe(264);
    // One range over the whole board and far beyond it: every element.
    expect(found(index, -1000, 100000)).toEqual([...new Set(board.map((el) => el.id))].sort());
  });

  it('returns the rendered range of each view of the board: the bands covered, one above, one below', () => {
    for (const [top, height] of [
      [0, 562.5],
      [1234.5, 562.5],
      [7000, 2812.5],
      [9000.25, 112.5],
      [19800, 700],
    ] as const) {
      const range = boardRenderedRange(top, top + height);
      expect(found(index, range.first, range.last)).toEqual(direct(board, range.first, range.last));
      // Whatever is on screen is in the result.
      for (const element of board) {
        const span = boardElementSpan(element);
        if (span && span.bottom >= top && span.top <= top + height) {
          expect(lookupBoardBands(index, range.first, range.last).has(element.id)).toBe(true);
        }
      }
    }
  });

  it('finds a tall element that starts above the range, through any band it passes', () => {
    // 100 … 6100: bands 0 … 10, eleven bands, so it is in the tall list.
    const tall = text('tall', 100, 6000);
    // 0 … 4499: bands 0 … 7, eight bands, so it is in each of them.
    const banded = text('banded', 0, 4499);
    const below = text('below', 6200, 40);
    const only = buildBoardBandIndex([tall, banded, below]);
    const dump = boardBandIndexDump(only);
    expect(dump.tall).toEqual([['tall', 0, 10]]);
    expect(dump.bands.map(([band]) => band)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 11]);
    expect(dump.bands.every(([, ids]) => !ids.includes('tall'))).toBe(true);
    // A lookup through its lower part: an order by top alone would miss both.
    expect(found(only, 8, 9)).toEqual(['tall']);
    expect(found(only, 7, 7)).toEqual(['banded', 'tall']);
    expect(found(only, 10, 11)).toEqual(['below', 'tall']);
    expect(found(only, 12, 13)).toEqual([]);
  });

  it('stores a line from the top of the board to its bottom once, whatever its length', () => {
    // From y 12 down one million bands.
    const spine = line('spine', 12, 1_000_000 * B, { points: ['', 'arrow'] });
    const note = text('note', 999_999 * B + 20);
    const only = buildBoardBandIndex([spine, note]);
    const dump = boardBandIndexDump(only);
    expect(dump.tall).toEqual([['spine', 0, 1_000_000]]);
    expect(dump.bands).toEqual([[999_999, ['note']]]);
    expect(found(only, 499_999, 500_001)).toEqual(['spine']);
    expect(found(only, 999_998, 1_000_000)).toEqual(['note', 'spine']);
    expect(found(only, 1_000_001, 1_000_002)).toEqual([]);
    expect(found(only, -3, -1)).toEqual([]);
  });

  it('keeps a valid element at a very large coordinate, and returns an element with no span every time', () => {
    const far = text('far', 1e300, 50);
    const lost = text('lost', Number.NaN);
    const only = buildBoardBandIndex([far, lost, text('near', 10)]);
    const band = boardBandOf(1e300);
    expect(found(only, band, band)).toEqual(['far', 'lost']);
    expect(found(only, 0, 0)).toEqual(['lost', 'near']);
    expect(found(only, 5, 6)).toEqual(['lost']);
    expect(boardBandIndexDump(only).always).toEqual(['lost']);
  });

  it('returns every box of one crowded band, and none of them for another band', () => {
    const crowd = Array.from({ length: 500 }, (_, k) => text(`c${k}`, 3 * B + (k % 100) * 5, 40));
    const only = buildBoardBandIndex(crowd);
    expect(found(only, 3, 3)).toHaveLength(500);
    expect(found(only, 5, 6)).toEqual([]);
    expect(found(only, 2, 2)).toEqual([]);
  });

  it('answers an empty or inverted range with the elements that have no span only', () => {
    expect(found(index, 5, 4)).toEqual(['no-end', 'no-top']);
    expect(found(EMPTY_BOARD_BAND_INDEX, 0, 10)).toEqual([]);
  });
});

describe('the index: upkeep', () => {
  it('kept up to date equals one built from the elements, after adds, transforms, deletes and a clear', () => {
    const next = sequence(7);
    let elements: PPTElement[] = [];
    let index = EMPTY_BOARD_BAND_INDEX;
    let minted = 0;
    const make = (id: string): PPTElement => {
      const top = Math.round(next() * 60000) / 4;
      const kind = Math.floor(next() * 5);
      if (kind === 0) return text(id, top, 40 + Math.round(next() * 300));
      if (kind === 1) return latex(id, top);
      if (kind === 2) return line(id, top, Math.round(next() * 9000) - 2000);
      if (kind === 3) return text(id, top, 5000 + Math.round(next() * 9000));
      return text(id, next() < 0.5 ? Number.NaN : top);
    };
    const counts = { add: 0, transform: 0, delete: 0, clear: 0 };
    for (let step = 0; step < 900; step += 1) {
      const roll = next();
      if (elements.length === 0 || roll < 0.5) {
        const added = make(`e${(minted += 1)}`);
        elements = [...elements, added];
        index = addToBoardBandIndex(index, added);
        counts.add += 1;
      } else if (roll < 0.8) {
        // A transform: the same id with another place or another size.
        const target = elements[Math.floor(next() * elements.length)]!;
        const changed = make(target.id);
        elements = elements.map((element) => (element.id === target.id ? changed : element));
        index = replaceInBoardBandIndex(index, changed);
        counts.transform += 1;
      } else if (roll < 0.99) {
        const target = elements[Math.floor(next() * elements.length)]!;
        elements = elements.filter((element) => element.id !== target.id);
        index = removeFromBoardBandIndex(index, target.id);
        counts.delete += 1;
      } else {
        elements = [];
        index = EMPTY_BOARD_BAND_INDEX;
        counts.clear += 1;
      }
      expect(boardBandIndexDump(index), `step ${step}`).toEqual(
        boardBandIndexDump(buildBoardBandIndex(elements)),
      );
      if (step % 25 === 0) {
        for (const first of [-1, 0, 7, 13, 26]) {
          expect(found(index, first, first + 3)).toEqual(direct(elements, first, first + 3));
        }
      }
    }
    expect(counts.add).toBeGreaterThan(300);
    expect(counts.transform).toBeGreaterThan(150);
    expect(counts.delete).toBeGreaterThan(100);
    expect(counts.clear).toBeGreaterThan(2);
  });

  it('moves an element between the bands and the tall list as its span changes', () => {
    const short = text('a', 100, 60);
    let index = addToBoardBandIndex(EMPTY_BOARD_BAND_INDEX, short);
    expect(boardBandIndexDump(index)).toMatchObject({ bands: [[0, ['a']]], tall: [] });
    // It grows to ten bands, then moves down, then shrinks again.
    index = replaceInBoardBandIndex(index, text('a', 100, 5600));
    expect(boardBandIndexDump(index)).toMatchObject({ bands: [], tall: [['a', 0, 10]] });
    index = replaceInBoardBandIndex(index, text('a', 100 + 20 * B, 5600));
    expect(boardBandIndexDump(index)).toMatchObject({ bands: [], tall: [['a', 20, 30]] });
    expect(found(index, 0, 10)).toEqual([]);
    index = replaceInBoardBandIndex(index, text('a', 100 + 20 * B, 60));
    expect(boardBandIndexDump(index)).toMatchObject({ bands: [[20, ['a']]], tall: [] });
    index = removeFromBoardBandIndex(index, 'a');
    expect(boardBandIndexDump(index)).toEqual({ bands: [], tall: [], always: [], spans: [] });
  });

  it('never changes the index it is given', () => {
    const before = buildBoardBandIndex([text('a', 100), text('b', 700)]);
    const dump = boardBandIndexDump(before);
    const after = replaceInBoardBandIndex(
      addToBoardBandIndex(before, text('c', 100)),
      text('b', 5),
    );
    expect(boardBandIndexDump(before)).toEqual(dump);
    expect(found(before, 0, 0)).toEqual(['a']);
    expect(found(after, 0, 0)).toEqual(['a', 'b', 'c']);
    // Removing an id the board does not hold is the same index.
    expect(removeFromBoardBandIndex(before, 'missing')).toBe(before);
  });

  it('registers two drawings under one id as one span that holds both', () => {
    const first = text('same', 100, 60);
    const second = text('same', 4 * B + 10, 60);
    const index = addToBoardBandIndex(addToBoardBandIndex(EMPTY_BOARD_BAND_INDEX, first), second);
    expect(boardBandIndexDump(index)).toEqual(
      boardBandIndexDump(buildBoardBandIndex([first, second])),
    );
    expect(found(index, 0, 0)).toEqual(['same']);
    expect(found(index, 4, 4)).toEqual(['same']);
    // An update writes one element over every drawing of the id.
    expect(boardBandIndexDump(replaceInBoardBandIndex(index, second))).toEqual(
      boardBandIndexDump(buildBoardBandIndex([second, second])),
    );
  });
});

describe('the projection of one element', () => {
  const window = (first: number, last: number, left = -B, right = 3 * B): BoardRenderWindow => ({
    top: first * B,
    bottom: (last + 1) * B,
    left,
    right,
  });
  const element = (projection: BoardProjection): PPTElement => {
    expect(projection.kind).toBe('element');
    return (projection as { element: PPTElement }).element;
  };

  it('hands an ordinary element to the renderer as stored, with a local top', () => {
    const stored = [
      text('t', 1200),
      latex('f', 1300),
      table('g', 1400, 120, 3),
      line('l', 1500, 200, { points: ['', 'arrow'], style: 'dashed' }, 300),
      shape('s', 1600, 16, CIRCLE, 16),
      { id: 'c', type: 'code', left: 10, top: 1650, width: 500, height: 300, rotate: 0, lines: [] },
    ] as PPTElement[];
    for (const original of stored) {
      Object.freeze(original);
      const local = element(projectBoardElement(original, window(1, 4), B));
      expect(local).toEqual({ ...original, top: original.top - B });
      expect(local.id).toBe(original.id);
      expect(local).not.toBe(original);
    }
  });

  it('gives the same fragment for the same content ten, a thousand and a million bands lower', () => {
    const content = (shift: number): PPTElement[] => [
      text('t', 700 + shift),
      latex('f', 1300.25 + shift, 4000),
      line('v', -3000 + shift, 30000, { style: 'dashed', points: ['', 'arrow'] }),
      text('box', -9000 + shift, 40000, { fill: '#fef3c7' }),
      latex('tallf', 562.5 - 6000 + shift, 14000),
      table('rows', -20000 + shift, 60000, 6),
      shape('band', -8000 + shift, 30000),
      shape('disc', -8000 + shift, 30000, CIRCLE),
      shape('tri', -8000 + shift, 30000, TRIANGLE),
    ];
    const reference = content(0).map((original) => projectBoardElement(original, window(0, 3), 0));
    expect(reference.map((projection) => projection.kind)).toEqual(Array(9).fill('element'));
    for (const bands of [10, 1000, 1_000_000]) {
      const shift = bands * B;
      const shifted = content(shift).map((original) =>
        projectBoardElement(original, window(bands, bands + 3), shift),
      );
      expect(shifted, `${bands} bands lower`).toEqual(reference);
    }
  });

  describe('a line longer than the bounded size', () => {
    // A dashed line with an arrow at its lower end, from y 12 down twenty thousand units.
    const spine = line('spine', 12, 20000, { style: 'dashed', points: ['', 'arrow'] }, 0, 16);
    // Stroke 2 with an arrow reaches 3: a cut lies 64 + 3 units outside the window.
    const pad = BOARD_FRAGMENT_PAD + 3;

    it('is cut to the window in the middle of the board, with no arrowhead at a cut', () => {
      // Bands 10 … 13: 5625 … 7875. Local window 0 … 2250.
      const cut = element(projectBoardElement(spine, window(10, 13), 10 * B)) as PPTLineElement;
      // The cut above is moved up to a whole number of 15-unit dash periods from y 12:
      // 5625 − 67 − 12 = 5546 along the line, 369 periods = 5535, so y 5547, local −78.
      expect(cut.left).toBe(16);
      expect(cut.top).toBeCloseTo(-78, 6);
      expect(cut.start[0]).toBe(0);
      expect(cut.start[1]).toBeCloseTo(0, 6);
      expect(cut.end[0]).toBe(0);
      expect(cut.end[1]).toBeCloseTo(2250 + pad + 78, 6);
      expect(cut.points).toEqual(['', '']);
      expect(cut.id).toBe('spine');
      expect(cut.style).toBe('dashed');
      // The dashes fall where they fall on the whole line.
      expect(((cut.top + 10 * B - 12) / 15) % 1).toBeCloseTo(0, 6);
      // What the renderer sizes its SVG by is bounded by the window, not by the line.
      expect(Math.abs(cut.end[1] - cut.start[1])).toBeLessThanOrEqual(2250 + 2 * pad + 15);
    });

    it('keeps the stored end, and its arrowhead, where that end is in the window', () => {
      // The line ends at y 20012: band 35.
      const tail = element(projectBoardElement(spine, window(34, 36), 34 * B)) as PPTLineElement;
      expect(tail.points).toEqual(['', 'arrow']);
      expect(tail.top + tail.end[1]).toBeCloseTo(20012 - 34 * B, 6);
      const head = element(projectBoardElement(spine, window(-1, 1), -B)) as PPTLineElement;
      // The stored start is in the window: nothing is cut there.
      expect(head.top).toBe(12 + B);
      expect(head.start).toEqual([0, 0]);
      expect(head.end[1]).toBeCloseTo(1125 + pad - 12, 6);
      expect(head.points).toEqual(['', '']);
    });

    it('cuts a solid line at the window, and a line drawn upward the same way', () => {
      const solid = line('solid', 12, 20000, {}, 0, 16);
      const cut = element(projectBoardElement(solid, window(10, 13), 10 * B)) as PPTLineElement;
      // Stroke 2 and no marker reach 1: the cuts are 65 units outside the window.
      expect(cut.top).toBeCloseTo(-65, 6);
      expect(cut.end[1] - cut.start[1]).toBeCloseTo(2250 + 130, 6);
      const upward = line('up', 20012, -20000, { points: ['arrow', ''] }, 0, 16);
      const up = element(projectBoardElement(upward, window(10, 13), 10 * B)) as PPTLineElement;
      // Its first end is the lower one: the fragment still runs from below to above.
      expect(up.start[1]).toBeGreaterThan(up.end[1]);
      expect(up.points).toEqual(['', '']);
      expect(Math.abs(up.start[1] - up.end[1])).toBeCloseTo(2250 + 2 * pad, 6);
    });

    it('cuts a line wider than the bounded size on both axes and keeps it on its own path', () => {
      // From (−5000, 100) to (6000, 400): a slope of 3 in 110.
      const wide = line('wide', 100, 300, { points: ['arrow', 'arrow'] }, 11000, -5000);
      const cut = element(projectBoardElement(wide, window(-1, 1), -B)) as PPTLineElement;
      const from = [cut.left + cut.start[0], cut.top + cut.start[1] - B];
      const to = [cut.left + cut.end[0], cut.top + cut.end[1] - B];
      // Cut 67 units left of −562.5 and right of 1687.5.
      expect(from[0]).toBeCloseTo(-562.5 - pad, 6);
      expect(to[0]).toBeCloseTo(1687.5 + pad, 6);
      for (const [x, y] of [from, to]) {
        expect(y).toBeCloseTo(100 + ((x! + 5000) * 300) / 11000, 6);
      }
      expect(cut.points).toEqual(['', '']);
      expect(Math.abs(cut.end[0] - cut.start[0])).toBeLessThanOrEqual(2250 + 2 * pad);
    });

    it('draws nothing for a line that passes beside the window, and has no fragment for a curve', () => {
      const beside = line('beside', 12, 20000, {}, 0, 5000);
      expect(projectBoardElement(beside, window(10, 13), 10 * B)).toEqual({ kind: 'outside' });
      const curved = line('curved', 12, 20000, { curve: [300, 9000] }, 0, 16);
      expect(projectBoardElement(curved, window(10, 13), 10 * B)).toEqual({
        kind: 'unrepresentable',
      });
      // A curve of an ordinary size is drawn as stored.
      const small = line('small', 6000, 300, { curve: [80, 100] }, 200, 16);
      expect(element(projectBoardElement(small, window(10, 13), 10 * B))).toEqual({
        ...small,
        top: 6000 - 10 * B,
      });
    });
  });

  describe('a box higher than the bounded size', () => {
    it('keeps a text at its top and cuts the box below the window', () => {
      const tall = text('tall', 1000, 20000);
      // Bands 1 … 4: 562.5 … 2812.5. The text starts at 1000, local 437.5.
      const local = element(projectBoardElement(tall, window(1, 4), B));
      expect(local).toEqual({ ...tall, top: 437.5, height: 2250 + BOARD_FRAGMENT_PAD - 437.5 });
      // Further down the box has no content, and no fill or outline to show.
      expect(projectBoardElement(tall, window(20, 23), 20 * B)).toEqual({ kind: 'outside' });
    });

    it('draws only the fill of a text box where its content does not reach', () => {
      const filled = text('filled', 1000, 20000, {
        fill: '#fef3c7',
        formation: { frames: ['a', 'b'], partMs: 700 },
      });
      const shell = element(projectBoardElement(filled, window(20, 23), 20 * B));
      expect(shell).toMatchObject({
        id: 'filled',
        content: '',
        top: -BOARD_FRAGMENT_PAD,
        height: 2250 + 2 * BOARD_FRAGMENT_PAD,
        width: 400,
        fill: '#fef3c7',
      });
      expect(shell).not.toHaveProperty('formation');
      // Its last part: the box ends at 21000, local 21000 − 20812.5 = 187.5.
      const end = element(projectBoardElement(filled, window(37, 38), 37 * B));
      expect(end.top).toBe(-BOARD_FRAGMENT_PAD);
      expect(end.top + (end as { height: number }).height).toBe(187.5);
    });

    it('keeps a formula on the middle line of its box, in a box of the bounded size', () => {
      // 1000 … 21000: the middle line is 11000.
      const tall = latex('tall', 1000, 20000);
      const local = element(projectBoardElement(tall, window(17, 20), 17 * B));
      expect(BOARD_BOUNDED_SIZE).toBe(4500);
      expect(local).toEqual({ ...tall, top: 11000 - 2250 - 17 * B, height: 4500 });
      // The middle of the fragment is the middle of the stored box.
      expect(local.top + 2250 + 17 * B).toBe(11000);
      expect(projectBoardElement(tall, window(2, 5), 2 * B)).toEqual({ kind: 'outside' });
      expect(projectBoardElement(tall, window(30, 33), 30 * B)).toEqual({ kind: 'outside' });
    });

    it('keeps a formula’s scale while the formula as drawn is no higher than the bounded size', () => {
      // The renderer's fit (`BaseLatexElement`): the smaller of width ÷ natural width and
      // height ÷ natural height. The stored box is 400 × 20000, the fragment's 400 × 4500.
      const stored = latex('tall', 1000, 20000);
      const local = element(projectBoardElement(stored, window(17, 20), 17 * B)) as {
        width: number;
        height: number;
      };
      const fit = (box: { width: number; height: number }, natural: [number, number]) =>
        Math.min(box.width / natural[0], box.height / natural[1]);
      const whole = stored as unknown as { width: number; height: number };
      // A wide formula, 800 × 120: fitted by its width, 0.5, in both boxes.
      expect([fit(whole, [800, 120]), fit(local, [800, 120])]).toEqual([0.5, 0.5]);
      // A narrow one, 100 × 1000: fitted by its width, 4, drawn 4000 high. The same.
      expect([fit(whole, [100, 1000]), fit(local, [100, 1000])]).toEqual([4, 4]);
      // The recorded limitation: a formula drawn higher than 4500 is fitted to the bounded
      // box and drawn smaller. 100 × 1500 at 4 is 6000 high: the fragment gives 3.
      expect([fit(whole, [100, 1500]), fit(local, [100, 1500])]).toEqual([4, 3]);
      // 40 × 4000, fitted by the stored height at 5 (20000 high): the fragment gives 1.125.
      expect([fit(whole, [40, 4000]), fit(local, [40, 4000])]).toEqual([5, 1.125]);
    });

    it('draws the rows of a table that meet the window, at their computed boundaries', () => {
      // Four rows share 40000 units: 10000 each, boundaries at 10000, 20000, 30000.
      const tall = table('tall', 0, 40000, 4) as PPTTableElement;
      // Bands 17 … 20: 9562.5 … 11812.5, cut 64 units outside: 9498.5 … 11876.5.
      const local = element(projectBoardElement(tall, window(17, 20), 17 * B)) as PPTTableElement;
      expect(local.top).toBe(-BOARD_FRAGMENT_PAD);
      expect(local.rowHeights).toEqual([501.5, 1876.5]);
      expect(local.height).toBe(2378);
      // The boundary between the two rows is where it is on the whole table.
      expect(local.top + local.rowHeights![0]! + 17 * B).toBe(10000);
      // Both rows are cut away from their middle, where their text is: no text is drawn.
      expect(local.data.map((row) => row.map((entry) => entry.id))).toEqual([
        ['tall-0-0', 'tall-0-1'],
        ['tall-1-0', 'tall-1-1'],
      ]);
      expect(local.data.flat().map((entry) => entry.text)).toEqual(['', '', '', '']);
      expect(local.colWidths).toEqual([0.5, 0.5]);
      expect(tall.data[0]![0]!.text).toBe('r0');
    });

    it('keeps the text of a cut row where the row’s middle is in the window, and does not move it', () => {
      const tall = table('tall', 0, 40000, 4) as PPTTableElement;
      // Bands 25 … 28: 14062.5 … 16312.5, cut 13998.5 … 16376.5. Row 1 is 10000 … 20000,
      // its middle 15000: the fragment row is 1376.5 above and below it.
      const local = element(projectBoardElement(tall, window(25, 28), 25 * B)) as PPTTableElement;
      expect(local.rowHeights).toEqual([2753]);
      expect(local.top).toBe(15000 - 1376.5 - 25 * B);
      expect(local.top + local.height / 2 + 25 * B).toBe(15000);
      expect(local.data).toEqual([tall.data[1]]);
    });

    it('draws a long table of ordinary rows as the rows in the window, each whole', () => {
      // 200 rows of 40 units: 8000 high.
      const long = table('long', 1000, 8000, 200) as PPTTableElement;
      const local = element(projectBoardElement(long, window(5, 8), 5 * B)) as PPTTableElement;
      // Cut 2748.5 … 5126.5: rows 44 (2760 … 2800) to 102 (5080 … 5120) are whole. The cut
      // leaves 11.5 units of row 43 and 6.5 of row 103, less than the row minimum of 36:
      // both are left out, and the fragment starts at the boundary under row 43, 2760.
      expect(local.data).toHaveLength(59);
      expect(local.data[0]![0]).toMatchObject({ id: 'long-44-0', text: 'r44' });
      expect(local.data[58]![0]).toMatchObject({ id: 'long-102-0', text: 'r102' });
      expect(local.rowHeights!.every((height) => Math.abs(height - 40) < 1e-9)).toBe(true);
      expect(local.top + 5 * B).toBeCloseTo(2760, 9);
      expect(local.height).toBeCloseTo(2360, 9);
      // The fragment still covers the window, 2812.5 … 5062.5.
      expect(local.top + 5 * B).toBeLessThanOrEqual(2812.5);
      expect(local.top + local.height + 5 * B).toBeGreaterThanOrEqual(5062.5);
    });

    it('leaves out a cut row thinner than the row minimum, and keeps one that is not', () => {
      // Rows of 1000 units from y 0. Bands 2 … 5: 1125 … 3375, cut 1061 … 3439.
      const rows = table('rows', 0, 8000, 8) as PPTTableElement;
      const kept = element(projectBoardElement(rows, window(2, 5), 2 * B)) as PPTTableElement;
      // Row 1 (1000 … 2000) has its middle, 1500, in the window: it is whole, with its
      // text. The cut leaves 439 units of row 3 (3000 … 4000), more than the row minimum of
      // 36: it is drawn, without its text, which is at 3500.
      expect(kept.data.map((row) => [row[0]!.id, row[0]!.text])).toEqual([
        ['rows-1-0', 'r1'],
        ['rows-2-0', 'r2'],
        ['rows-3-0', ''],
      ]);
      expect(kept.rowHeights).toEqual([1000, 1000, 439]);
      expect(kept.top + 2 * B).toBe(1000);
      // The same table from y 430 (boundaries at 430, 1430, 2430, 3430): the cut leaves 369
      // units of its first row, drawn empty, and 9 units of the row that starts at 3430,
      // which is left out. The fragment ends at that boundary, below the window's 3375.
      const lower = { ...rows, top: 430, height: 8000 } as PPTTableElement;
      const thin = element(projectBoardElement(lower, window(2, 5), 2 * B)) as PPTTableElement;
      expect(thin.data.map((row) => row[0]!.id)).toEqual(['rows-0-0', 'rows-1-0', 'rows-2-0']);
      expect(thin.rowHeights).toEqual([369, 1000, 1000]);
      expect(thin.top + thin.height + 2 * B).toBe(3430);
      // And from y 80 (boundaries at 80, 1080, 2080, 3080): the cut leaves 19 units of the
      // row that ends at 1080, which is left out. The fragment starts at that boundary,
      // above the window's 1125, so no visible row is pushed down by a sliver.
      const higher = { ...rows, top: 80, height: 8000 } as PPTTableElement;
      const start = element(projectBoardElement(higher, window(2, 5), 2 * B)) as PPTTableElement;
      expect(start.data.map((row) => row[0]!.id)).toEqual(['rows-1-0', 'rows-2-0', 'rows-3-0']);
      expect(start.top + 2 * B).toBe(1080);
      expect(start.rowHeights).toEqual([1000, 1000, 359]);
    });

    it('has no fragment for a table whose rows cannot be left out', () => {
      const merged = table('merged', 0, 40000, 4) as PPTTableElement;
      const data = merged.data.map((row) => row.map((entry) => ({ ...entry })));
      data[1]![0]!.rowspan = 2;
      const unrepresentable = { kind: 'unrepresentable' };
      expect(projectBoardElement({ ...merged, data }, window(17, 20), 17 * B)).toEqual(
        unrepresentable,
      );
      const themed = { ...merged, theme: { color: '#5b9bd5', rowHeader: true } } as PPTElement;
      expect(projectBoardElement(themed, window(17, 20), 17 * B)).toEqual(unrepresentable);
      // A themed table whose rows are all in the window keeps its colours: it is drawn.
      const short = { ...themed, height: 4600 } as PPTElement;
      expect(projectBoardElement(short, window(-1, 8), -B).kind).toBe('element');
    });

    it('draws the rows of a truth table that have left their header row behind', () => {
      // Its header row makes a truth table read left to right. The board is laid out left
      // to right in any case, so the rows below keep their columns in order without it.
      const truth = table('truth', 0, 40000, 4) as PPTTableElement;
      const logic = truth.data.map((row) => row.map((entry) => ({ ...entry })));
      logic[0]![0]!.text = 'p';
      logic[0]![1]!.text = 'p ∧ q';
      const lower = projectBoardElement({ ...truth, data: logic }, window(25, 28), 25 * B);
      expect(element(lower)).toMatchObject({ rowHeights: [2753], data: [logic[1]] });
      const upper = projectBoardElement({ ...truth, data: logic }, window(-1, 2), -B);
      expect((element(upper) as PPTTableElement).data[0]![1]!.id).toBe('truth-0-1');
    });

    it('cuts a filled rectangle to the window', () => {
      const band = shape('band', 1000, 20000);
      const local = element(projectBoardElement(band, window(10, 13), 10 * B));
      expect(local).toEqual({
        ...band,
        top: -BOARD_FRAGMENT_PAD,
        height: 2250 + 2 * BOARD_FRAGMENT_PAD,
      });
      const start = element(projectBoardElement(band, window(1, 4), B));
      expect(start).toEqual({ ...band, top: 437.5, height: 2250 + BOARD_FRAGMENT_PAD - 437.5 });
    });

    /** Every number of a path, in order. */
    const numbers = (path: string): number[] => (path.match(/-?[0-9.]+/g) ?? []).map(Number);
    /** A path with its numbers taken out: the commands alone. */
    const commands = (path: string): string => path.replace(/-?[0-9.]+/g, '#');
    const close = (actual: number[], expected: number[]): void => {
      expect(actual).toHaveLength(expected.length);
      actual.forEach((value, at) => expect(value, `number ${at}`).toBeCloseTo(expected[at]!, 5));
    };

    it('draws a triangle as the polygon between the two cuts', () => {
      // 200 wide and 20000 high from y 1000: the apex at (100, 0), the base from (0, 20000)
      // to (200, 20000). At a height y below the apex its sides are at 100 ∓ y ÷ 200.
      const tri = shape('tri', 1000, 20000, TRIANGLE) as PPTShapeElement;
      Object.freeze(tri);
      // Bands 10 … 13, cut at 5561 and 7939: 4561 and 6939 below the apex. The sides are
      // at 100 ∓ 22.805 there, and at 100 ∓ 34.695.
      const middle = element(projectBoardElement(tri, window(10, 13), 10 * B)) as PPTShapeElement;
      expect(middle).toEqual({
        ...tri,
        top: -64,
        height: 2378,
        viewBox: [200, 2378],
        path: middle.path,
      });
      expect(commands(middle.path)).toBe('M # # L # # L # # L # # Z');
      close(numbers(middle.path), [122.805, 0, 134.695, 2378, 65.305, 2378, 77.195, 0]);

      // The apex is in bands 1 … 4: the box starts at local 437.5 and is cut 1876.5 below
      // it, where the sides are at 100 ∓ 9.3825. A smaller triangle with the same apex.
      const apex = element(projectBoardElement(tri, window(1, 4), B)) as PPTShapeElement;
      expect([apex.top, apex.height, apex.viewBox]).toEqual([437.5, 1876.5, [200, 1876.5]]);
      expect(commands(apex.path)).toBe('M # # L # # L # # Z');
      close(numbers(apex.path), [100, 0, 109.3825, 1876.5, 90.6175, 1876.5]);

      // The base is in bands 35 … 38 (from 19687.5): the cut is 18623.5 below the apex,
      // where the sides are at 100 ∓ 93.1175, and the base, at 20000, is the shape's own.
      const base = element(projectBoardElement(tri, window(35, 38), 35 * B)) as PPTShapeElement;
      expect([base.top, base.height, base.viewBox]).toEqual([-64, 1376.5, [200, 1376.5]]);
      close(numbers(base.path), [193.1175, 0, 200, 1376.5, 0, 1376.5, 6.8825, 0]);

      expect(projectBoardElement(tri, window(40, 43), 40 * B)).toEqual({ kind: 'outside' });
    });

    it('draws a flipped triangle from its own geometry, not by turning the fragment', () => {
      // Turned upside down: the base from (0, 0) to (200, 0), the apex at (100, 20000). At
      // the first cut, 1876.5 down, the sides are at 9.3825 and 190.6175.
      const tri = { ...shape('tri', 1000, 20000, TRIANGLE), flipV: true } as PPTShapeElement;
      const top = element(projectBoardElement(tri, window(1, 4), B)) as PPTShapeElement;
      close(numbers(top.path), [190.6175, 1876.5, 200, 0, 0, 0, 9.3825, 1876.5]);
      expect(top).not.toHaveProperty('flipV');
      expect(top.fill).toBe(tri.fill);
    });

    /**
     * The centre of an SVG arc `A rx ry 0 large sweep` from one point to another, and the
     * angles it starts at and sweeps (SVG 1.1 implementation notes, F.6.5, no rotation).
     */
    function arcOf(x1: number, y1: number, arc: number[]) {
      const [rx, ry, , large, sweep, x2, y2] = arc as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      const dx = (x1 - x2) / 2;
      const dy = (y1 - y2) / 2;
      const ratio =
        (rx * rx * ry * ry - rx * rx * dy * dy - ry * ry * dx * dx) /
        (rx * rx * dy * dy + ry * ry * dx * dx);
      const k = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, ratio));
      const cx = k * ((rx * dy) / ry) + (x1 + x2) / 2;
      const cy = k * -((ry * dx) / rx) + (y1 + y2) / 2;
      const angle = (x: number, y: number) => Math.atan2((y - cy) / ry, (x - cx) / rx);
      let swept = angle(x2, y2) - angle(x1, y1);
      if (sweep === 1 && swept < 0) swept += 2 * Math.PI;
      if (sweep === 0 && swept > 0) swept -= 2 * Math.PI;
      return { cx, cy, start: angle(x1, y1), swept };
    }

    it('draws a circle as the part of its ellipse between the two cuts: two arcs and two chords', () => {
      // The stored path is an arc of radius 500 from (500, 0) round to (499, 0) in a
      // 1000 × 1000 box: a circle about (499.5, 499.99975). Over a box 200 wide and 20000
      // high it is an ellipse about (99.9, 9999.995) with the radii 100 and 10000.
      const disc = shape('disc', 1000, 20000, CIRCLE) as PPTShapeElement;
      Object.freeze(disc);
      // Bands 10 … 13: the cuts are 4561 and 6939 below the top of the box.
      //   (4561 − 9999.995) ÷ 10000 = −0.5438995, and 100 × √(1 − 0.5438995²) = 83.915036
      //   (6939 − 9999.995) ÷ 10000 = −0.3060995, and 100 × √(1 − 0.3060995²) = 95.199953
      // so the chords run 99.9 ∓ 83.915036 and 99.9 ∓ 95.199953.
      const middle = element(projectBoardElement(disc, window(10, 13), 10 * B)) as PPTShapeElement;
      expect(middle).toEqual({
        ...disc,
        top: -64,
        height: 2378,
        viewBox: [200, 2378],
        path: middle.path,
      });
      expect(commands(middle.path)).toBe('M # # L # # A # # # # # # # L # # A # # # # # # # Z');
      const drawn = numbers(middle.path);
      close(
        drawn,
        [
          15.984964, 0, 183.815036, 0, 100, 10000, 0, 0, 1, 195.099953, 2378, 4.700047, 2378, 100,
          10000, 0, 0, 1, 15.984964, 0,
        ],
      );
      // Each arc is an arc of the stored ellipse (its centre is 5438.995 below the first
      // cut), the short way round and clockwise: down the right side, then up the left.
      const right = arcOf(drawn[2]!, drawn[3]!, drawn.slice(4, 11));
      const left = arcOf(drawn[11]!, drawn[12]!, drawn.slice(13, 20));
      for (const arc of [right, left]) {
        expect(arc.cx).toBeCloseTo(99.9, 5);
        expect(arc.cy).toBeCloseTo(9999.995 - 4561, 5);
        expect(arc.swept).toBeGreaterThan(0);
        expect(arc.swept).toBeLessThan(Math.PI);
      }
      // Right of the centre the angle is within a quarter turn of 0; left of it, beyond.
      expect(Math.abs(right.start)).toBeLessThan(Math.PI / 2);
      expect(Math.abs(right.start + right.swept)).toBeLessThan(Math.PI / 2);
      expect(Math.abs(left.start)).toBeGreaterThan(Math.PI / 2);
      expect(Math.abs(left.start + left.swept)).toBeGreaterThan(Math.PI / 2);
    });

    it('starts a circle’s fragment at the two top points of the stored path', () => {
      const disc = shape('disc', 1000, 20000, CIRCLE) as PPTShapeElement;
      // Bands 1 … 4: the box starts at local 437.5, in the window, and is cut 1876.5 below.
      // The stored path starts at (500, 0) and ends at (499, 0): 100 and 99.8 in this box.
      //   (1876.5 − 9999.995) ÷ 10000 = −0.8123495, and 100 × √(1 − 0.8123495²) = 58.317089
      const top = element(projectBoardElement(disc, window(1, 4), B)) as PPTShapeElement;
      expect([top.top, top.height, top.viewBox]).toEqual([437.5, 1876.5, [200, 1876.5]]);
      close(
        numbers(top.path),
        [
          99.8, 0, 100, 0, 100, 10000, 0, 0, 1, 158.217089, 1876.5, 41.582911, 1876.5, 100, 10000,
          0, 0, 1, 99.8, 0,
        ],
      );
      expect(projectBoardElement(disc, window(40, 43), 40 * B)).toEqual({ kind: 'outside' });
    });

    it('has no fragment for a shape whose ink cannot be cut to a box', () => {
      const unrepresentable = { kind: 'unrepresentable' };
      const star = shape(
        'star',
        1000,
        20000,
        'M 500 0 L 650 350 L 1000 400 L 750 650 L 800 1000 L 500 800 L 200 1000 L 250 650 L 0 400 L 350 350 Z',
      );
      expect(projectBoardElement(star, window(10, 13), 10 * B)).toEqual(unrepresentable);
      const disc = shape('disc', 1000, 20000, CIRCLE);
      const written = { ...disc, text: { content: '<p>x</p>', align: 'middle' } } as PPTElement;
      expect(projectBoardElement(written, window(10, 13), 10 * B)).toEqual(unrepresentable);
      const shaded = { ...disc, gradient: { type: 'linear', colors: [], rotate: 0 } } as PPTElement;
      expect(projectBoardElement(shaded, window(10, 13), 10 * B)).toEqual(unrepresentable);
      const turned = { ...disc, rotate: 30 } as PPTElement;
      expect(projectBoardElement(turned, window(10, 13), 10 * B)).toEqual(unrepresentable);
      // The same shape at an ordinary size is drawn as stored.
      const small = { ...star, height: 300 } as PPTElement;
      expect(element(projectBoardElement(small, window(1, 4), B))).toEqual({
        ...small,
        top: 437.5,
      });
    });

    it('never gives the renderer a height or an offset beyond the window and the bounded size', () => {
      const rows = window(1000, 1003);
      const origin = 1000 * B;
      const giants = [
        text('a', 0, 1e9, { fill: '#fff' }),
        latex('b', 0, 2_000_000 * B),
        table('c', 0, 1e9, 3),
        shape('d', 0, 1e9),
        line('e', 0, 1e9, { style: 'dashed' }),
      ];
      for (const giant of giants) {
        const projection = projectBoardElement(giant, rows, origin);
        if (projection.kind !== 'element') continue;
        const local = projection.element as PPTElement & { height?: number };
        expect(Math.abs(local.top), giant.id).toBeLessThanOrEqual(BOARD_BOUNDED_SIZE);
        if (local.type === 'line') {
          expect(Math.abs(local.end[1] - local.start[1])).toBeLessThanOrEqual(2250 + 200);
        } else {
          expect(local.height!).toBeLessThanOrEqual(BOARD_BOUNDED_SIZE);
        }
      }
      // The latex box's middle is at one million bands, in band 1000000: outside this window.
      expect(projectBoardElement(giants[1]!, rows, origin)).toEqual({ kind: 'outside' });
    });
  });

  it('draws an element with no finite top as stored, and has no fragment where a local place is not finite', () => {
    const lost = text('lost', Number.NaN);
    expect(projectBoardElement(lost, window(0, 3), 0)).toEqual({ kind: 'element', element: lost });
    const edge = text('edge', 1.7e308);
    Object.freeze(edge);
    expect(
      projectBoardElement(edge, { top: -1.7e308, bottom: 0, left: 0, right: 1000 }, -1.7e308),
    ).toEqual({ kind: 'unrepresentable' });
    expect(edge.top).toBe(1.7e308);
  });

  it('draws nothing for an element that lies outside the window', () => {
    expect(projectBoardElement(text('a', 100), window(10, 13), 10 * B)).toEqual({
      kind: 'outside',
    });
    expect(BOARD_TALL_BANDS).toBe(8);
  });
});
