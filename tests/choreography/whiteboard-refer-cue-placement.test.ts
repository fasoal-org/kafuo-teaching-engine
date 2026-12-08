/**
 * A teaching-target reference (`wb_refer`) is transparent to cue placement: it never takes
 * an anchor away from another board operation, it is never left behind by one, it never
 * carries an anchor of its own, and it adds no cut, no speech part and no clip. The rows are
 * those of the implementation plan (§4.3, "A reference is transparent to cue placement").
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  BOARD_ANCHORABLE_TYPES,
  MAX_CUE_SPLITS_PER_SCENE,
  placeAuthoredCues,
} from '@/lib/choreography/authored-cues';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';

const V16 = { key: 'g5', version: 'g5.v16' };

const TEXT = 'First we read the graph, then the second step gives the slope.';
/** The two cuts the anchors below resolve to, and the three parts they leave. */
const EARLY = 'we read';
const LATE = 'the second step';
const PARTS = {
  whole: [TEXT],
  late: ['First we read the graph, then ', 'the second step gives the slope.'],
  both: ['First ', 'we read the graph, then ', 'the second step gives the slope.'],
};

const speech = (id: string, text = TEXT): Action => ({ id, type: 'speech', text }) as Action;
const anchored = (anchorText?: string) =>
  anchorText === undefined ? {} : { anchor: { text: anchorText } };
const drawText = (id: string, anchorText?: string): Action =>
  ({
    id,
    type: 'wb_draw_text',
    elementId: `wb_${id}`,
    content: id,
    x: 60,
    y: 40,
    ...anchored(anchorText),
  }) as unknown as Action;
const drawLatex = (id: string, anchorText?: string): Action =>
  ({
    id,
    type: 'wb_draw_latex',
    elementId: `wb_${id}`,
    latex: 'x = 2',
    x: 60,
    y: 140,
    ...anchored(anchorText),
  }) as unknown as Action;
const refer = (id: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type: 'wb_refer', elementIds: ['wb_1'], ...extra }) as unknown as Action;
/** A slide cue: an underline on a canvas element, with an anchor of its own or none. */
const mark = (id: string, anchorText?: string): Action =>
  ({
    id,
    type: 'annotate',
    elementId: 'text_1',
    mark: 'underline',
    ...anchored(anchorText),
  }) as unknown as Action;

const ids = (actions: readonly Action[]) => actions.map((action) => action.id);
const speechTexts = (actions: readonly Action[]) =>
  actions
    .filter((action) => action.type === 'speech')
    .map((action) => (action as { text: string }).text);
const withoutReferences = (actions: readonly Action[]) =>
  actions.filter((action) => action.type !== 'wb_refer');

interface Row {
  name: string;
  stored: Action[];
  placed: string[];
  parts: string[];
  split: number;
  dropped: { actionId: string; reason: string }[];
}

const ROWS: Row[] = [
  {
    name: 'reference, drawing A anchored at cut c, text',
    stored: [refer('R'), drawText('A', LATE), speech('s1')],
    placed: ['R', 's1', 'A', 's1__cue1'],
    parts: PARTS.late,
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c, reference, text',
    stored: [drawText('A', LATE), refer('R'), speech('s1')],
    placed: ['s1', 'A', 'R', 's1__cue1'],
    parts: PARTS.late,
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c1, reference, B anchored at a later cut c2, text',
    stored: [drawText('A', EARLY), refer('R'), drawLatex('B', LATE), speech('s1')],
    placed: ['s1', 'A', 'R', 's1__cue1', 'B', 's1__cue2'],
    parts: PARTS.both,
    split: 2,
    dropped: [],
  },
  {
    name: 'A with no placed anchor, reference, B anchored at c, text',
    stored: [drawText('A'), refer('R'), drawLatex('B', LATE), speech('s1')],
    placed: ['A', 'R', 's1', 'B', 's1__cue1'],
    parts: PARTS.late,
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c, reference 1, reference 2, text',
    stored: [drawText('A', LATE), refer('R1'), refer('R2'), speech('s1')],
    placed: ['s1', 'A', 'R1', 'R2', 's1__cue1'],
    parts: PARTS.late,
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c, B with no anchor, reference, text: the order rule drops A’s anchor',
    stored: [drawText('A', LATE), drawLatex('B'), refer('R'), speech('s1')],
    placed: ['A', 'B', 'R', 's1'],
    parts: PARTS.whole,
    split: 0,
    dropped: [{ actionId: 'A', reason: 'not_next_to_speech' }],
  },
  {
    name: 'two anchored drawings, each followed by a reference: the references take none of the two cuts',
    stored: [drawText('A', EARLY), refer('R1'), drawLatex('B', LATE), refer('R2'), speech('s1')],
    placed: ['s1', 'A', 'R1', 's1__cue1', 'B', 'R2', 's1__cue2'],
    parts: PARTS.both,
    split: 2,
    dropped: [],
  },
  {
    name: 'a reference before an earlier sentence’s step is not carried into the next one',
    stored: [refer('R0'), speech('s0', 'Look.'), drawText('A', LATE), refer('R'), speech('s1')],
    placed: ['R0', 's0', 's1', 'A', 'R', 's1__cue1'],
    parts: ['Look.', ...PARTS.late],
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c, a slide cue with no anchor, reference, text: the reference follows A past the cue',
    stored: [drawText('A', LATE), mark('M'), refer('R'), speech('s1')],
    placed: ['M', 's1', 'A', 'R', 's1__cue1'],
    parts: PARTS.late,
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c, reference 1, a slide cue, reference 2, text: both references follow A',
    stored: [drawText('A', LATE), refer('R1'), mark('M'), refer('R2'), speech('s1')],
    placed: ['M', 's1', 'A', 'R1', 'R2', 's1__cue1'],
    parts: PARTS.late,
    split: 1,
    dropped: [],
  },
  {
    name: 'A anchored at c2, a slide cue anchored at the earlier cut c1, reference, text: the reference takes A’s cut, not the cue’s',
    stored: [drawText('A', LATE), mark('M', EARLY), refer('R'), speech('s1')],
    placed: ['s1', 'M', 's1__cue1', 'A', 'R', 's1__cue2'],
    parts: PARTS.both,
    split: 2,
    dropped: [],
  },
  {
    name: 'A anchored in its own sentence, then a reference before the next one: the search never passes a speech',
    stored: [drawText('A', LATE), speech('s0'), refer('R'), speech('s1', 'Next.')],
    placed: ['s0', 'A', 's0__cue1', 'R', 's1'],
    parts: [...PARTS.late, 'Next.'],
    split: 1,
    dropped: [],
  },
];

describe('placeAuthoredCues with a wb_refer in the step', () => {
  it('a reference is not anchorable, and the cap of two cuts is unchanged', () => {
    expect(BOARD_ANCHORABLE_TYPES.has('wb_refer')).toBe(false);
    expect([...BOARD_ANCHORABLE_TYPES].sort()).toEqual([
      'wb_delete',
      'wb_draw_latex',
      'wb_draw_line',
      'wb_draw_shape',
      'wb_draw_table',
      'wb_draw_text',
      'wb_transform',
    ]);
    expect(MAX_CUE_SPLITS_PER_SCENE).toBe(2);
  });

  it.each(ROWS)('$name', ({ stored, placed, parts, split, dropped }) => {
    const out = placeAuthoredCues(stored);
    expect(ids(out.actions)).toEqual(placed);
    expect(speechTexts(out.actions)).toEqual(parts);
    expect(out.split).toBe(split);
    expect(out.dropped).toEqual(dropped);
    // No action keeps an anchor, and stored order is kept among the board operations.
    expect(out.actions.some((action) => 'anchor' in action)).toBe(false);
    const board = (actions: readonly Action[]) =>
      ids(actions.filter((action) => action.type.startsWith('wb_')));
    expect(board(out.actions)).toEqual(board(stored));
    // A reference is stored as it was written.
    for (const action of out.actions.filter((entry) => entry.type === 'wb_refer')) {
      expect(action).toEqual(stored.find((entry) => entry.id === action.id));
    }
  });

  it.each(ROWS)('the same anchors give the same result without the reference: $name', (row) => {
    const withReference = placeAuthoredCues(row.stored);
    const without = placeAuthoredCues(withoutReferences(row.stored));
    // The same cuts, the same speech parts under the same ids, the same count, the same drops.
    expect(withoutReferences(withReference.actions)).toEqual(without.actions);
    expect(withReference.split).toBe(without.split);
    expect(withReference.dropped).toEqual(without.dropped);
  });

  it.each(ROWS)('the generation screen writes the same note with and without it: $name', (row) => {
    const screen = (actions: Action[]) =>
      screenDevelopmentVisualActions({ actions, generationIssues: [] }, V16, { sacredQuotes: [] });
    const withReference = screen(row.stored);
    const without = screen(withoutReferences(row.stored));
    expect(withReference.generationIssues).toEqual(without.generationIssues);
    expect(ids(withReference.actions)).toEqual(row.placed);
  });

  it('a reference never carries an anchor of its own: it is dropped, and no cut is made', () => {
    const stored = [refer('R', { anchor: { text: LATE } }), speech('s1')];
    const out = placeAuthoredCues(stored);
    expect(ids(out.actions)).toEqual(['R', 's1']);
    expect(speechTexts(out.actions)).toEqual(PARTS.whole);
    expect(out.split).toBe(0);
    expect(out.dropped).toEqual([{ actionId: 'R', reason: 'malformed' }]);
    expect('anchor' in out.actions[0]!).toBe(false);
  });

  it('a reference between a slide cue and its sentence does not drop the cue’s anchor', () => {
    const annotate = {
      id: 'M',
      type: 'annotate',
      elementId: 'text_1',
      mark: 'underline',
      anchor: { text: LATE },
    } as unknown as Action;
    const out = placeAuthoredCues([annotate, refer('R'), speech('s1')]);
    // The reference follows no anchored board operation, so it stays at the sentence start.
    expect(ids(out.actions)).toEqual(['R', 's1', 'M', 's1__cue1']);
    expect(out.split).toBe(1);
    expect(out.dropped).toEqual([]);
  });

  it('a list with a reference and no anchor is the same list', () => {
    const stored = [drawText('A'), refer('R'), speech('s1')];
    expect(placeAuthoredCues(stored).actions).toBe(stored);
  });

  it('a speech that already has audio is never split, with or without a reference', () => {
    const voiced = { ...speech('s1'), audioId: 'clip-1' } as Action;
    const out = placeAuthoredCues([drawText('A', LATE), refer('R'), voiced]);
    expect(ids(out.actions)).toEqual(['A', 'R', 's1']);
    expect(out.split).toBe(0);
    expect(out.dropped).toEqual([{ actionId: 'A', reason: 'speech_has_audio' }]);
  });
});
