/**
 * Three slides of one shape for the continuity tests of the expandable runtime, one for
 * each standalone state generation can record (whiteboard plan §4.11 C). Not a test file.
 *
 *   0 open · 1 D1 · 2 s0 · 3 D2 · 4 s1 · 5 A · 6 D3 · 7 s2 · 8 close · 9 s3
 *
 * The player cannot read a slide's standalone state. What differs between the three is the
 * content that makes generation record it:
 *
 * - `complete`: texts only, each said whole in the narration of its own step, with no
 *   transform, delete or reference;
 * - `dependent`: the narration points at the board;
 * - `unknown`: a formula, a transform and a line.
 *
 * One timeline holds for all three. The board opens 0 … 500; D1 lands with s0 at 500; D2
 * with s1 at 2,500; A is awaited from 4,500 for `awaitedMs`; D3 lands with s2 after it; the
 * close takes 700 ms after s2; then s3. Each sentence is read for 2,000 ms.
 */
import type { Action } from '@/lib/types/action';

import { act, text, type BoardExecutorType } from './expandable-board-harness';

export interface ContinuitySlide {
  state: 'complete' | 'dependent' | 'unknown';
  actions: Action[];
  /** The executor of D2, the second drawing, an entry of a step. */
  second: BoardExecutorType;
  /** The element D2 writes: the one that is rendered when D2 lands. */
  secondElement: string;
  /** The executor of A, the awaited operation, and the wall time it takes. */
  awaited: BoardExecutorType;
  awaitedMs: number;
}

const say = (id: string, words: string): Action => act(id, 'speech', { text: `${id} ${words}` });

export const CONTINUITY_SLIDES: ContinuitySlide[] = [
  {
    state: 'complete',
    actions: [
      act('open', 'wb_open'),
      text(1, 40, { content: 'الطاقة لا تفنى' }),
      say('s0', 'الطاقة لا تفنى word word'),
      text(2, 140, { content: 'ولا تستحدث' }),
      say('s1', 'ولا تستحدث word word'),
      act('a', 'wb_clear'),
      text(3, 240, { content: 'تتحول فقط' }),
      say('s2', 'تتحول فقط word word'),
      act('close', 'wb_close'),
      say('s3', 'word word word'),
    ],
    second: 'wb_draw_text',
    secondElement: 'wb_2',
    awaited: 'wb_clear',
    awaitedMs: 490, // two drawings: 380 + 2 × 55
  },
  {
    state: 'dependent',
    actions: [
      act('open', 'wb_open'),
      text(1, 40),
      say('s0', 'as you can see on the board'),
      act('a-wb_2', 'wb_draw_shape', {
        elementId: 'wb_2',
        groupId: 'wbg_1',
        shape: 'circle',
        x: 800,
        y: 100,
        width: 10,
        height: 10,
      }),
      say('s1', 'look at the circle here'),
      act('a', 'wb_delete', { elementId: 'wb_1' }),
      act('a-wb_3', 'wb_draw_table', {
        elementId: 'wb_3',
        groupId: 'wbg_1',
        data: [
          ['a', 'b'],
          ['c', 'd'],
        ],
        x: 500,
        y: 400,
        width: 200,
        height: 80,
      }),
      say('s2', 'the table above shows it'),
      act('close', 'wb_close'),
      say('s3', 'word word word'),
    ],
    second: 'wb_draw_shape',
    secondElement: 'wb_2',
    awaited: 'wb_delete',
    awaitedMs: 300,
  },
  {
    state: 'unknown',
    actions: [
      act('open', 'wb_open'),
      act('a-wb_1', 'wb_draw_latex', {
        elementId: 'wb_1',
        groupId: 'wbg_1',
        latex: 'x + 3 = 7',
        x: 60,
        y: 40,
      }),
      say('s0', 'word word word'),
      act('a-wb_2', 'wb_transform', { elementId: 'wb_1', kind: 'latex', latex: 'x = 4' }),
      say('s1', 'word word word'),
      act('a', 'wb_clear'),
      act('a-wb_3', 'wb_draw_line', {
        elementId: 'wb_3',
        groupId: 'wbg_1',
        startX: 500,
        startY: 300,
        endX: 700,
        endY: 300,
      }),
      say('s2', 'word word word'),
      act('close', 'wb_close'),
      say('s3', 'word word word'),
    ],
    second: 'wb_transform',
    secondElement: 'wb_1', // the transform writes the formula again
    awaited: 'wb_clear',
    awaitedMs: 435, // one drawing: 380 + 55
  },
];
