/**
 * GTP final review fix 3: the generation package screens a non-development version's parse
 * result (`screenNonDevelopmentActions`, before the empty/fallback decision and every
 * reader); the Teaching Engine's G-9 screen (`screenDevelopmentVisualActions`) runs later at
 * every generation site. The package cannot import the Teaching Engine's lists, so it mirrors
 * them; this test keeps the two equal, list by list and action by action.
 */
import { describe, expect, it } from 'vitest';
import {
  NON_DEVELOPMENT_DROPPED_ACTIONS,
  NON_DEVELOPMENT_STRIPPED_FIELDS,
  NON_DEVELOPMENT_STRIPPED_PROVENANCE_FIELDS,
  screenNonDevelopmentActions,
} from '@openmaic/generation';

import { INTERACTIVE_ACTION_COMPATIBILITY } from '@/lib/delivery/interactive-compatibility';
import { VISUAL_DELIVERY_COMPATIBILITY } from '@/lib/delivery/visual-action-compatibility';
import {
  BOARD_ADDITION_ACTIONS,
  BOARD_ADDITION_FIELDS,
  screenDevelopmentVisualActions,
} from '@/lib/server/teaching-package/development-visual-actions';

/** The Teaching Engine's G-9 lists, read from their sources. */
const TE_DROPPED = new Set<string>([
  ...VISUAL_DELIVERY_COMPATIBILITY.flatMap((entry) =>
    entry.kind === 'action' ? [entry.actionType] : [],
  ),
  ...INTERACTIVE_ACTION_COMPATIBILITY.map((entry) => entry.actionType),
  ...BOARD_ADDITION_ACTIONS,
]);
const TE_FIELDS = new Set<string>([
  ...VISUAL_DELIVERY_COMPATIBILITY.flatMap((entry) =>
    entry.kind === 'field'
      ? entry.actionTypes
          // A field on a dropped action type never survives to be stripped.
          .filter((type) => !TE_DROPPED.has(type))
          .map((type) => `${type}.${entry.field}`)
      : [],
  ),
  ...Object.entries(BOARD_ADDITION_FIELDS).flatMap(([type, fields]) =>
    fields.map((field) => `${type}.${field}`),
  ),
]);
const TE_PROVENANCE = new Set<string>(
  VISUAL_DELIVERY_COMPATIBILITY.flatMap((entry) =>
    entry.kind === 'provenance' ? [entry.field] : [],
  ),
);

const PACKAGE_FIELDS = new Set<string>(
  Object.entries(NON_DEVELOPMENT_STRIPPED_FIELDS).flatMap(([type, fields]) =>
    fields.map((field) => `${type}.${field}`),
  ),
);

const g9 = (actions: unknown[]) => screenDevelopmentVisualActions({ actions }, null).actions;

describe('fix 3: the package parse screen equals G-9', () => {
  it('the same lists (dropped verbs, stripped fields, stripped provenance)', () => {
    expect(new Set(NON_DEVELOPMENT_DROPPED_ACTIONS)).toEqual(TE_DROPPED);
    expect(PACKAGE_FIELDS).toEqual(TE_FIELDS);
    expect(new Set(NON_DEVELOPMENT_STRIPPED_PROVENANCE_FIELDS)).toEqual(TE_PROVENANCE);
  });

  it('every listed verb and field: the same output action by action', () => {
    const cases: unknown[][] = [
      ...[...TE_DROPPED].map((type) => [
        { id: 's1', type: 'speech', text: 'قبل' },
        { id: 'x', type, elementId: 'el', label: 'الجواب 12' },
        { id: 's2', type: 'speech', text: 'بعد' },
      ]),
      ...[...TE_FIELDS].map((key) => {
        const [type, field] = key.split('.') as [string, string];
        return [{ id: 'a', type, elementId: 'el', [field]: 'stray', keep: 1 }];
      }),
      [
        {
          id: 'sp',
          type: 'speech',
          text: 'x',
          audioProvenance: { provider: 'p', measuredDurationMs: 1200 },
        },
      ],
    ];
    for (const actions of cases) {
      expect(screenNonDevelopmentActions(actions)).toEqual(g9(actions));
    }
  });

  it('the expandable board additions are in both copies of the lists', () => {
    expect(NON_DEVELOPMENT_DROPPED_ACTIONS).toContain('wb_refer');
    expect(BOARD_ADDITION_ACTIONS.has('wb_refer')).toBe(true);
    for (const type of [
      'wb_draw_text',
      'wb_draw_shape',
      'wb_draw_latex',
      'wb_draw_table',
      'wb_draw_line',
    ]) {
      expect(NON_DEVELOPMENT_STRIPPED_FIELDS[type], type).toContain('groupId');
      expect(BOARD_ADDITION_FIELDS[type], type).toContain('groupId');
    }
  });

  it('a pinned-version scene loses wb_refer and groupId in both copies', () => {
    const actions = [
      { id: 's1', type: 'speech', text: 'قبل' },
      { id: 'o', type: 'wb_open' },
      {
        id: 't',
        type: 'wb_draw_text',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        content: 'x',
        x: 1,
        y: 1,
      },
      {
        id: 'c',
        type: 'wb_draw_shape',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        shape: 'circle',
        x: 1,
        y: 1,
        width: 12,
        height: 12,
      },
      {
        id: 'f',
        type: 'wb_draw_latex',
        elementId: 'wb_3',
        groupId: 'wbg_2',
        latex: 'x',
        x: 1,
        y: 1,
      },
      {
        id: 'b',
        type: 'wb_draw_table',
        elementId: 'wb_4',
        groupId: 'wbg_3',
        x: 1,
        y: 1,
        width: 9,
        height: 9,
        data: [['a']],
      },
      {
        id: 'l',
        type: 'wb_draw_line',
        elementId: 'wb_5',
        groupId: 'wbg_1',
        startX: 0,
        startY: 0,
        endX: 1,
        endY: 1,
      },
      { id: 'r', type: 'wb_refer', elementIds: ['wb_1'] },
      { id: 's2', type: 'speech', text: 'بعد' },
      { id: 'x', type: 'wb_close' },
    ];
    const kept = [
      { id: 's1', type: 'speech', text: 'قبل' },
      { id: 'o', type: 'wb_open' },
      { id: 't', type: 'wb_draw_text', elementId: 'wb_1', content: 'x', x: 1, y: 1 },
      {
        id: 'c',
        type: 'wb_draw_shape',
        elementId: 'wb_2',
        shape: 'circle',
        x: 1,
        y: 1,
        width: 12,
        height: 12,
      },
      { id: 'f', type: 'wb_draw_latex', elementId: 'wb_3', latex: 'x', x: 1, y: 1 },
      {
        id: 'b',
        type: 'wb_draw_table',
        elementId: 'wb_4',
        x: 1,
        y: 1,
        width: 9,
        height: 9,
        data: [['a']],
      },
      { id: 'l', type: 'wb_draw_line', elementId: 'wb_5', startX: 0, startY: 0, endX: 1, endY: 1 },
      { id: 's2', type: 'speech', text: 'بعد' },
      { id: 'x', type: 'wb_close' },
    ];
    expect(screenNonDevelopmentActions(actions)).toEqual(kept);
    expect(g9(actions)).toEqual(kept);
    for (const version of ['g5.v1', 'g5.v11', 'g5.v15']) {
      expect(
        screenDevelopmentVisualActions({ actions }, { key: 'g5', version }).actions,
        version,
      ).toEqual(kept);
    }
  });

  it('a groupId on any other action is removed by both (G-9: its contract screen)', () => {
    const cases: unknown[][] = [
      [{ id: 's', type: 'speech', text: 'x', groupId: 'graph1' }],
      [{ id: 'p', type: 'spotlight', elementId: 'el', groupId: 7 }],
      [{ id: 'd', type: 'wb_delete', elementId: 'wb_1', groupId: null }],
      [{ id: 'o', type: 'wb_open', groupId: 'wbg_1' }],
      [
        {
          id: 'c',
          type: 'wb_draw_chart',
          chartType: 'bar',
          x: 1,
          y: 1,
          width: 9,
          height: 9,
          data: {},
          groupId: 'wbg_1',
        },
      ],
    ];
    for (const actions of cases) {
      const [action] = actions as Record<string, unknown>[];
      const { groupId: _groupId, ...kept } = action!;
      expect(screenNonDevelopmentActions(actions)).toEqual([kept]);
      expect(g9(actions)).toEqual([kept]);
    }
  });

  it('a list with none of them: the SAME array from both', () => {
    const actions = [
      { id: 's1', type: 'speech', text: 'نص', audioProvenance: { provider: 'p' } },
      { id: 'sp', type: 'spotlight', elementId: 'el' },
      { id: 'w', type: 'wb_draw_text', content: 'x', x: 1, y: 1 },
      { id: 'l', type: 'wb_draw_line', startX: 0, startY: 0, endX: 1, endY: 1 },
    ];
    expect(screenNonDevelopmentActions(actions)).toBe(actions);
    expect(g9(actions)).toBe(actions);
  });
});
