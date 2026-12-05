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
