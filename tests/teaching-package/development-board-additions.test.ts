/**
 * GTP DG4-L5/L6 (G-9): once the DSL lists the lecture board additions, a pinned version's
 * generated output never keeps them. `screenDevelopmentVisualActions` strips `formation`
 * on every version but the development one (g5.v16), and keeps the SAME object when a
 * scene carries none of them.
 */
import { describe, expect, it } from 'vitest';

import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';

const formed = {
  id: 'a1',
  type: 'wb_draw_latex',
  latex: 'y = 3(0) + 8 = 8',
  x: 60,
  y: 40,
  formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
};
const formedText = {
  id: 'a2',
  type: 'wb_draw_text',
  content: 'نقطة المقطع: (0، 8)',
  x: 60,
  y: 120,
  formation: { parts: ['نقطة المقطع:', '(0، 8)'], partMs: 700 },
};
const speech = { id: 's1', type: 'speech', text: 'A line.' };
const withoutField = <T extends Record<string, unknown>>(action: T, field: string) => {
  const copy: Record<string, unknown> = { ...action };
  delete copy[field];
  return copy;
};

describe('G-9: the board additions on pinned versions', () => {
  it('g5.v16 keeps formation (the same scene)', () => {
    const scene = { actions: [speech, formed, formedText] };
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v16' })).toBe(scene);
  });

  it('every pinned version and an ungoverned run lose formation, nothing else', () => {
    for (const model of [{ key: 'g5', version: 'g5.v1' }, { key: 'g5', version: 'g5.v15' }, null]) {
      const scene = { id: 'x', actions: [speech, formed, formedText] };
      const out = screenDevelopmentVisualActions(scene, model);
      expect(out).not.toBe(scene);
      expect(out).toEqual({
        id: 'x',
        actions: [speech, withoutField(formed, 'formation'), withoutField(formedText, 'formation')],
      });
      expect(scene.actions[1]).toHaveProperty('formation'); // the input is not mutated
    }
  });

  it('a pinned scene without any addition is the same object', () => {
    const scene = { actions: [speech, withoutField(formed, 'formation')] };
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v15' })).toBe(scene);
  });

  it('DG4-L6 T1: a pinned version loses the connector fields; g5.v16 keeps them', () => {
    const line = { id: 'l1', type: 'wb_draw_line', startX: 1, startY: 2, endX: 3, endY: 4 };
    const connector = { ...line, from: 'wb_1', to: 'wb_2', relation: 'causal', label: 'x' };
    const scene = { actions: [speech, connector] };
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v16' })).toBe(scene);
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v15' })).toEqual({
      actions: [speech, line],
    });
    const plain = { actions: [speech, line] };
    expect(screenDevelopmentVisualActions(plain, { key: 'g5', version: 'g5.v15' })).toBe(plain);
  });

  it('DG4-L6 T4: a pinned version loses region on every drawing; g5.v16 keeps it', () => {
    const shape = { id: 'p1', type: 'wb_draw_shape', shape: 'circle', x: 1, y: 2, width: 9 };
    const table = { id: 'b1', type: 'wb_draw_table', x: 1, y: 2, width: 9, height: 9, data: [] };
    const plainText = withoutField(formedText, 'formation');
    const actions = [shape, table, plainText].map((action) => ({ ...action, region: 'work' }));
    const scene = { actions };
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v16' })).toBe(scene);
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v15' })).toEqual({
      actions: [shape, table, plainText],
    });
  });

  it('DG4-L6 T3: a pinned version never keeps a wb_transform; g5.v16 does', () => {
    const transform = { id: 't1', type: 'wb_transform', elementId: 'wb_1', kind: 'equivalence' };
    const scene = { actions: [speech, formed, transform] };
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v16' })).toBe(scene);
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v14' })).toEqual({
      actions: [speech, withoutField(formed, 'formation')],
    });
  });
});
