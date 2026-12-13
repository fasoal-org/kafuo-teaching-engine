/**
 * `actionMediaMs` (`lib/choreography/media-time.ts`) and the board reference.
 *
 * - A reference holds nothing, on both runtimes, in a step or outside one: both engines
 *   pass it at once.
 * - Whether a drawing that stands before a reference lands while its speech plays depends
 *   on the runtime that plays the list. On the expandable runtime a reference is an entry
 *   of its step, so the run goes on over it (`context.references`). On the legacy runtime
 *   a reference ends the run, so that drawing is awaited for its own 800 ms.
 * - With no flag the function answers exactly what it answered before the reference was
 *   known to it (commit `637f962d`), for every list. That is checked mechanically below,
 *   against a copy of that function.
 */
import { describe, expect, it } from 'vitest';
import type { PauseAction, SpeechAction } from '@openmaic/dsl';

import { actionMediaMs } from '@/lib/choreography';
import { authoredPauseMs } from '@/lib/choreography/pause';
import {
  estimateSpeechDurationMs,
  LECTURE_WB_OPEN_MS,
  WB_CLOSE_MS,
  WB_DELETE_MS,
  WB_DRAW_MS,
  WB_EDIT_MS,
  WIDGET_MS,
  wbClearMs,
  wbDrawCodeMs,
} from '@/lib/choreography/timing';
import type { Action } from '@/lib/types/action';

const act = (id: string, type: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type, ...extra }) as unknown as Action;
const draw = (id: string): Action =>
  act(id, 'wb_draw_text', { elementId: id, content: id, x: 60, y: 40 });
const refer = (id: string, ...elementIds: string[]): Action => act(id, 'wb_refer', { elementIds });
const speech = (id: string): Action => act(id, 'speech', { text: 'word word word' });
const laser = (id: string): Action => act(id, 'laser', { elementId: 'e1' });

/** What each action of `actions` holds, as the runtime named by `references` plays it. */
const held = (actions: Action[], references?: boolean, speed = 1): number[] =>
  actions.map((action, index) =>
    actionMediaMs(action, speed, {
      actions,
      index,
      ...(references !== undefined ? { references } : {}),
    }),
  );

describe('a reference in the media time of a list', () => {
  it('the legacy list: a drawing before a reference is awaited, as before; on the expandable runtime it lands with its speech', () => {
    // A laser (its cap is 2,500 ms), a drawing, a reference to it, then the sentence.
    const actions = [laser('l'), draw('a'), refer('r', 'a'), speech('s')];
    // Legacy: the step run is [a] and a reference follows it, not a speech. The drawing
    // is awaited for 800 ms, which a seek to the sentence counts against the laser's cap.
    expect(held(actions)).toEqual([0, 800, 0, 2000]);
    expect(held(actions, false)).toEqual([0, 800, 0, 2000]);
    // Expandable: the step is [a, r] with its sentence; nothing of it holds the cursor.
    expect(held(actions, true)).toEqual([0, 0, 0, 2000]);
    // The wait is wall time: at 2× it is 1,600 ms of media time. A landing entry is none.
    expect(held(actions, false, 2)).toEqual([0, 1600, 0, 2000]);
    expect(held(actions, true, 2)).toEqual([0, 0, 0, 2000]);
  });

  it('a reference no speech follows holds nothing on either runtime', () => {
    const actions = [laser('l'), refer('r', 'a'), act('c', 'wb_close'), speech('s')];
    // The close takes its own 700 ms; the reference none.
    expect(held(actions)).toEqual([0, 0, 700, 2000]);
    expect(held(actions, true)).toEqual([0, 0, 700, 2000]);
    expect(held(actions, undefined, 2)).toEqual([0, 0, 1400, 2000]);
    // With no context too.
    expect(actionMediaMs(actions[1]!)).toBe(0);
  });

  it('a step of two drawings, a reference and a transform', () => {
    const actions = [
      draw('a'),
      draw('b'),
      refer('r', 'a'),
      act('t', 'wb_transform', { elementId: 'b', kind: 'geometric', dx: 0, dy: 10 }),
      speech('s'),
    ];
    // Legacy: the two drawings are a run that a reference ends, so each is awaited; the
    // transform is a run of its own that the sentence follows.
    expect(held(actions)).toEqual([800, 800, 0, 0, 2000]);
    // Expandable: one step of four entries.
    expect(held(actions, true)).toEqual([0, 0, 0, 0, 2000]);
  });

  it('a run that ends with a reference and no sentence: its drawings are awaited on both runtimes', () => {
    const actions = [draw('a'), refer('r', 'a'), act('c', 'wb_close')];
    expect(held(actions)).toEqual([800, 0, 700]);
    expect(held(actions, true)).toEqual([800, 0, 700]);
  });
});

// ==================== With no flag: exactly the function of 637f962d ====================

/**
 * `actionMediaMs` as it stood at commit `637f962d`, copied verbatim with its two helpers
 * (`git show 637f962d:lib/choreography/media-time.ts`). It did not know a reference.
 */
const BASE_LANDING = new Set([
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_transform',
]);
function baseLandsWithSpeech(actions: readonly Action[], index: number): boolean {
  let end = index;
  while (end < actions.length && BASE_LANDING.has(actions[end]!.type)) end++;
  return actions[end]?.type === 'speech';
}
function baseBoardCountBefore(actions: readonly Action[], index: number): number {
  let count = 0;
  for (let i = 0; i < index && i < actions.length; i++) {
    const action = actions[i]!;
    if (action.type === 'wb_clear') count = 0;
    else if (action.type === 'wb_delete') count = Math.max(0, count - 1);
    else if (action.type.startsWith('wb_draw_')) {
      count += 1;
      const line = action as { from?: unknown; label?: unknown };
      if (action.type === 'wb_draw_line' && line.from !== undefined && line.label) count += 1;
    }
  }
  return count;
}
function baseActionMediaMs(
  action: Action,
  speed = 1,
  context?: { actions: readonly Action[]; index: number },
): number {
  const s = speed > 0 && Number.isFinite(speed) ? speed : 1;
  switch (action.type) {
    case 'speech': {
      const spoken = action as SpeechAction;
      const measured = spoken.audioProvenance?.measuredDurationMs;
      if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
        return measured;
      }
      return estimateSpeechDurationMs(spoken.text ?? '');
    }
    case 'pause':
      return authoredPauseMs(action as PauseAction) * s;
    case 'wb_open':
      return LECTURE_WB_OPEN_MS;
    case 'wb_delete':
      return WB_DELETE_MS * s;
    case 'wb_close':
      return WB_CLOSE_MS * s;
    case 'wb_clear': {
      if (!context) return 0;
      const count = baseBoardCountBefore(context.actions, context.index);
      return count > 0 ? wbClearMs(count) * s : 0;
    }
    case 'wb_draw_chart':
      return WB_DRAW_MS * s;
    case 'wb_draw_code': {
      const code = (action as { code?: unknown }).code;
      return wbDrawCodeMs(typeof code === 'string' ? code.split('\n').length : 0) * s;
    }
    case 'wb_edit_code':
      return WB_EDIT_MS * s;
    case 'widget_highlight':
    case 'widget_setState':
    case 'widget_annotation':
    case 'widget_reveal':
      return WIDGET_MS * s;
    default:
      if (
        BASE_LANDING.has(action.type) &&
        context &&
        !baseLandsWithSpeech(context.actions, context.index)
      )
        return WB_DRAW_MS * s;
      return 0;
  }
}

describe('with no flag the function is the one of 637f962d', () => {
  /** One action of each kind the run rule, the count rule and the waits tell apart. */
  const kinds: (() => Action)[] = [
    () => draw('d'),
    () => act('t', 'wb_transform', { elementId: 'd', kind: 'geometric', dx: 0, dy: 10 }),
    () => refer('r', 'd'),
    () => speech('s'),
    () => act('c', 'wb_close'),
    () => act('x', 'wb_clear'),
    () => act('o', 'wb_open'),
    () => act('e', 'wb_delete', { elementId: 'd' }),
  ];

  /** Every list of `length` actions over `kinds`. */
  function* lists(length: number): Generator<Action[]> {
    const total = kinds.length ** length;
    for (let n = 0; n < total; n += 1) {
      const list: Action[] = [];
      let rest = n;
      for (let k = 0; k < length; k += 1) {
        list.push(kinds[rest % kinds.length]!());
        rest = Math.floor(rest / kinds.length);
      }
      yield list;
    }
  }

  it.each([1, 2, 3, 4, 5])(
    'every list of %s actions: the same media time for every action, at 1× and at 1.5×',
    (length) => {
      let compared = 0;
      const differing: string[] = [];
      for (const actions of lists(length)) {
        for (const speed of [1, 1.5]) {
          for (let index = 0; index < actions.length; index += 1) {
            const now = actionMediaMs(actions[index]!, speed, { actions, index });
            const base = baseActionMediaMs(actions[index]!, speed, { actions, index });
            compared += 1;
            if (now !== base && differing.length < 5) {
              differing.push(`${actions.map((a) => a.type).join(' ')} @${index} ×${speed}`);
            }
          }
        }
      }
      expect(differing).toEqual([]);
      // 8 kinds, two speeds, every position: none was skipped.
      expect(compared).toBe(8 ** length * length * 2);
    },
  );

  it('and with no context at all, for every kind', () => {
    for (const kind of kinds) {
      expect(actionMediaMs(kind(), 1)).toBe(baseActionMediaMs(kind(), 1));
      expect(actionMediaMs(kind(), 2)).toBe(baseActionMediaMs(kind(), 2));
    }
  });

  it('the copy is the old rule: it counts a drawing before a reference, and a lone reference as nothing', () => {
    const actions = [draw('a'), refer('r', 'a'), speech('s')];
    expect(
      actions.map((action, index) => baseActionMediaMs(action, 1, { actions, index })),
    ).toEqual([800, 0, 2000]);
  });
});
