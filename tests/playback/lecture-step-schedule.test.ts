/**
 * The schedule of a step on the expandable runtime (`lectureStepSchedule`,
 * `lib/action/lecture-board-formation.ts`): every row of the plan's example table, the
 * factor rule, and what always holds of the offsets. Every expected number is stated by
 * hand from the rule: base offsets 900 ms apart (plus the formation time of the entry
 * before), times the factor.
 */
import { describe, expect, it } from 'vitest';

import {
  LECTURE_STEP_TAIL_MS,
  lectureDrawOffsets,
  lectureStepFitFactor,
  lectureStepSchedule,
} from '@/lib/action/lecture-board-formation';

const text = (id: string) => ({ id, type: 'wb_draw_text', elementId: id, content: id, x: 0, y: 0 });
const refer = (id: string) => ({ id, type: 'wb_refer', elementIds: ['wb_1'] });
const transform = (id: string) => ({
  id,
  type: 'wb_transform',
  elementId: 'wb_1',
  kind: 'geometric',
  dx: 0,
  dy: 10,
});
/** A formula that forms in `parts` parts of 700 ms: it forms for `(parts − 1) × 700` ms. */
const formed = (id: string, parts: number) => ({
  id,
  type: 'wb_draw_latex',
  elementId: id,
  latex: 'x = 1',
  x: 0,
  y: 0,
  formation: { parts: Array.from({ length: parts }, (_, k) => `p${k}`), partMs: 700 },
});
const texts = (n: number) => Array.from({ length: n }, (_, k) => text(`d${k}`));

describe('the example table of the timing contract', () => {
  it('450 ms, six entries, no formation: tail 225, factor 0.05', () => {
    const schedule = lectureStepSchedule(texts(6), 450, 'expandable');
    expect(schedule.factor).toBeCloseTo(0.05, 12);
    expect(schedule.offsets).toHaveLength(6);
    [0, 45, 90, 135, 180, 225].forEach((expected, i) =>
      expect(schedule.offsets[i]).toBeCloseTo(expected, 9),
    );
    expect(schedule.fitted).toBe(true);
  });

  it('3000 ms, six entries: tail 900, factor 2100 ÷ 4500', () => {
    const schedule = lectureStepSchedule(texts(6), 3000, 'expandable');
    expect(schedule.factor).toBeCloseTo(2100 / 4500, 12);
    [0, 420, 840, 1260, 1680, 2100].forEach((expected, i) =>
      expect(schedule.offsets[i]).toBeCloseTo(expected, 9),
    );
  });

  it('6000 ms, six entries: min(1, 5100 ÷ 4500) = 1, the authored offsets', () => {
    const schedule = lectureStepSchedule(texts(6), 6000, 'expandable');
    expect(schedule.factor).toBe(1);
    expect(schedule.offsets).toEqual([0, 900, 1800, 2700, 3600, 4500]);
    // Still the fitted row: its clip length may be replaced once at clock start.
    expect(schedule.fitted).toBe(true);
  });

  it.each([
    ['0', 0],
    ['negative', -450],
    ['not a number', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['negative infinity', Number.NEGATIVE_INFINITY],
  ])('a clip length that is %s leaves six entries unfitted: 0, 900, …, 4500', (_name, clipMs) => {
    const schedule = lectureStepSchedule(texts(6), clipMs, 'expandable');
    expect(schedule.factor).toBe(1);
    expect(schedule.offsets).toEqual([0, 900, 1800, 2700, 3600, 4500]);
  });

  it('450 ms, three entries of an expandable-format step: tail 225, factor 0.125', () => {
    const schedule = lectureStepSchedule(texts(3), 450, 'expandable');
    expect(schedule.factor).toBe(0.125);
    expect(schedule.offsets).toEqual([0, 112.5, 225]);
    expect(schedule.fitted).toBe(true);
  });

  it('450 ms, three entries of a legacy-format step: factor 1, the sentence-end flush remains', () => {
    const schedule = lectureStepSchedule(texts(3), 450, 'legacy');
    expect(schedule.factor).toBe(1);
    expect(schedule.offsets).toEqual([0, 900, 1800]);
    expect(schedule.fitted).toBe(false);
  });

  it('a step with a formation keeps today’s factor and today’s values, at any length', () => {
    // A formula of three parts forms for 1,400 ms: the next entry is 900 + 1,400 later.
    const step = [formed('f', 3), text('d')];
    // Board time 2,300 ms in a 1,000 ms clip: factor 1,000 ÷ 2,300.
    const short = lectureStepSchedule(step, 1000, 'expandable');
    expect(short.factor).toBeCloseTo(1000 / 2300, 12);
    expect(short.offsets[0]).toBe(0);
    expect(short.offsets[1]).toBeCloseTo(1000, 9);
    expect(short.fitted).toBe(false);
    // A clip the step fits in: as authored.
    expect(lectureStepSchedule(step, 5000, 'expandable').offsets).toEqual([0, 2300]);
    // The same answers on a legacy-format board, and a factor of 1 for a length that is not usable.
    expect(lectureStepSchedule(step, 1000, 'legacy')).toEqual(short);
    for (const clipMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(lectureStepSchedule(step, clipMs, 'expandable')).toEqual({
        offsets: [0, 2300],
        factor: 1,
        fitted: false,
      });
    }
  });
});

describe('the factor rule', () => {
  it('a long step with a formation takes the formation rule, never the long-step rule', () => {
    // Six entries, the second forming for 2,100 ms: base 0, 900, 3900, 4800, 5700, 6600;
    // board time 6,600. In a 3,300 ms clip the factor is 0.5 for every entry.
    const step = [text('a'), formed('f', 4), text('b'), text('c'), text('d'), text('e')];
    const schedule = lectureStepSchedule(step, 3300, 'expandable');
    expect(schedule.factor).toBe(0.5);
    expect(schedule.offsets).toEqual([0, 450, 1950, 2400, 2850, 3300]);
    expect(schedule.fitted).toBe(false);
    expect(schedule.factor).toBe(lectureStepFitFactor(step, 3300));
    // With room the authored offsets stand: no reserved tail is taken from a formed step.
    expect(lectureStepSchedule(step, 7000, 'expandable').offsets).toEqual(lectureDrawOffsets(step));
  });

  it('one entry is never fitted', () => {
    for (const format of ['expandable', 'legacy', 'mixed'] as const) {
      expect(lectureStepSchedule(texts(1), 450, format)).toEqual({
        offsets: [0],
        factor: 1,
        fitted: false,
      });
    }
    expect(lectureStepSchedule([], 450, 'expandable')).toEqual({
      offsets: [],
      factor: 1,
      fitted: false,
    });
  });

  it('a legacy-format step of four keeps its offsets; one of five follows the long-step rule', () => {
    expect(lectureStepSchedule(texts(4), 450, 'legacy')).toEqual({
      offsets: [0, 900, 1800, 2700],
      factor: 1,
      fitted: false,
    });
    // Five entries, 3,000 ms: tail 900, last base 3,600, factor 2,100 ÷ 3,600; 525 ms apart.
    const five = lectureStepSchedule(texts(5), 3000, 'legacy');
    expect(five.fitted).toBe(true);
    [0, 525, 1050, 1575, 2100].forEach((expected, i) =>
      expect(five.offsets[i]).toBeCloseTo(expected, 9),
    );
  });

  it('a board that is neither legacy nor expandable is fitted like an expandable one', () => {
    expect(lectureStepSchedule(texts(3), 450, 'mixed')).toEqual(
      lectureStepSchedule(texts(3), 450, 'expandable'),
    );
  });

  it('a reference and a transform each take a slot, like a drawing', () => {
    const step = [text('a'), refer('r'), transform('t')];
    expect(lectureStepSchedule(step, 450, 'expandable').offsets).toEqual([0, 112.5, 225]);
    // A step of references only.
    expect(lectureStepSchedule([refer('r1'), refer('r2')], 4000, 'expandable').offsets).toEqual([
      0, 900,
    ]);
  });

  it('the reserved tail is never more than half the clip and never more than 900 ms', () => {
    expect(LECTURE_STEP_TAIL_MS).toBe(900);
    // 1,000 ms: tail 500, the last of two lands at min(900, 500) = 500.
    expect(lectureStepSchedule(texts(2), 1000, 'expandable').offsets).toEqual([0, 500]);
    // 1,800 ms: tail 900, the last lands at min(900, 900) = 900.
    expect(lectureStepSchedule(texts(2), 1800, 'expandable').offsets).toEqual([0, 900]);
    // 10 ms: tail 5, the last lands at 5.
    expect(lectureStepSchedule(texts(2), 10, 'expandable').offsets[1]).toBeCloseTo(5, 12);
  });

  it('a factor that underflows is 0: every entry is due at once, in stored order', () => {
    const schedule = lectureStepSchedule(texts(4), Number.MIN_VALUE, 'expandable');
    expect(schedule.factor).toBe(0);
    expect(schedule.offsets).toEqual([0, 0, 0, 0]);
  });
});

describe('what always holds', () => {
  /** A small deterministic generator, so the inputs are the same on every run. */
  function generator(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  const LENGTHS = [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MIN_VALUE,
    1e-300,
    0.5,
    1,
    17,
    450,
    899,
    900,
    901,
    1799.5,
    1800,
    3000,
    6000,
    123456.789,
    1e15,
    1e308,
    Number.MAX_VALUE,
  ];

  it('offsets are finite, not negative, not decreasing, the first 0; the factor is in 0 … 1', () => {
    const random = generator(20261208);
    let checked = 0;
    for (let round = 0; round < 150; round += 1) {
      const count = 1 + Math.floor(random() * 12);
      const entries = Array.from({ length: count }, (_, k) => {
        const pick = random();
        if (pick < 0.2) return formed(`f${k}`, 2 + Math.floor(random() * 5));
        if (pick < 0.35) return refer(`r${k}`);
        if (pick < 0.5) return transform(`t${k}`);
        return text(`d${k}`);
      });
      for (const clipMs of [...LENGTHS, random() * 20000, random() * 600]) {
        for (const format of ['expandable', 'legacy', 'mixed'] as const) {
          const { offsets, factor } = lectureStepSchedule(entries, clipMs, format);
          expect(offsets).toHaveLength(count);
          expect(offsets[0]).toBe(0);
          expect(factor).toBeGreaterThanOrEqual(0);
          expect(factor).toBeLessThanOrEqual(1);
          offsets.forEach((offset, i) => {
            expect(Number.isFinite(offset)).toBe(true);
            expect(offset).toBeGreaterThanOrEqual(0);
            if (i > 0) expect(offset).toBeGreaterThanOrEqual(offsets[i - 1]!);
          });
          // Never stretched: no entry is later than its authored offset.
          const base = lectureDrawOffsets(entries);
          offsets.forEach((offset, i) => expect(offset).toBeLessThanOrEqual(base[i]!));
          checked += 1;
        }
      }
    }
    expect(checked).toBe(150 * (LENGTHS.length + 2) * 3);
  });

  it('a fitted step without formation ends no later than the clip less its tail', () => {
    const random = generator(7);
    for (let round = 0; round < 300; round += 1) {
      const count = 2 + Math.floor(random() * 10);
      const clipMs = 1 + random() * 9000;
      const { offsets, fitted } = lectureStepSchedule(texts(count), clipMs, 'expandable');
      expect(fitted).toBe(true);
      const tail = Math.min(900, clipMs / 2);
      expect(offsets[count - 1]!).toBeLessThanOrEqual(clipMs - tail + 1e-9);
    }
  });

  it('is pure: the same inputs give the same schedule and the entries are not changed', () => {
    const entries = [text('a'), formed('f', 3), refer('r')];
    const before = JSON.stringify(entries);
    const first = lectureStepSchedule(entries, 2000, 'expandable');
    expect(lectureStepSchedule(entries, 2000, 'expandable')).toEqual(first);
    expect(JSON.stringify(entries)).toBe(before);
  });
});
