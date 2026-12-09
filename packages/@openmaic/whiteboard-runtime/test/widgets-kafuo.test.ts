import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import {
  defineScientificWidget,
  type ScientificWidgetDefinition,
} from '../src/widgets/kafuo/framework';

type FixtureParams = { offset: number; shift: number };
type FixtureValues = { position: number };

const definition: ScientificWidgetDefinition<FixtureParams, FixtureValues> = {
  defaults: { offset: 2, shift: 0 },
  normalize({ offset, shift }) {
    if (
      typeof offset !== 'number' ||
      !Number.isFinite(offset) ||
      typeof shift !== 'number' ||
      !Number.isFinite(shift)
    ) {
      throw new TypeError('Invalid fixture parameters');
    }
    return { offset, shift };
  },
  calculate: ({ offset, shift }) => ({ position: offset + shift }),
  draw: (_params, { position }) => [
    { op: 'line', id: 'mark', x1: position, y1: 0, x2: position, y2: 10 },
  ],
  handles: (_params, { position }) => [
    {
      param: 'shift',
      hit: { type: 'circle', cx: position, cy: 5, r: 10 },
      value: ({ x }, { offset }) => x - offset,
      onDrop: ({ shift }) => ({ say: 'Moved', result: { shift } }),
    },
  ],
  animate: ['shift'],
  publicParams: ({ shift }) => ({ shift }),
};

describe('scientific widget framework', () => {
  it('derives matching drawing, handles and summary from the same normalized values', () => {
    const widget = defineScientificWidget(definition);
    const raw = { shift: 3.5 };
    const first = widget.expand(raw);
    expect(widget.expand({ ...raw }).ops).toEqual(first.ops);
    expect(widget.summary(raw)).toEqual({ position: 5.5 });
    expect(first.ops).toEqual([{ op: 'line', id: 'mark', x1: 5.5, y1: 0, x2: 5.5, y2: 10 }]);
    expect(first.handles?.[0]?.hit).toEqual({ type: 'circle', cx: 5.5, cy: 5, r: 10 });
    expect(first.handles?.[0]?.value({ x: 8, y: 5 }, widget.normalize(raw))).toBe(6);
    expect(widget.publicParams(raw)).toEqual({ shift: 3.5 });
    expect(raw).toEqual({ shift: 3.5 });
    expect(widget.defaults).toEqual({ offset: 2, shift: 0 });
  });

  it('refuses invalid parameters through the same normalizer before drawing or computing', () => {
    const calculate = vi.fn(definition.calculate);
    const widget = defineScientificWidget({ ...definition, calculate });
    expect(() => widget.expand({ shift: Infinity })).toThrow('Invalid fixture parameters');
    expect(() => widget.summary({ offset: 'wrong' })).toThrow('Invalid fixture parameters');
    expect(calculate).not.toHaveBeenCalled();
  });

  it('fits the pinned registry and its existing numeric morph and state snapshot contracts', () => {
    const fixture = defineScientificWidget(definition);
    const runtime = readFileSync(
      new URL('../vendor/upstream/player/widgets/runtime.js', import.meta.url),
      'utf8',
    );
    const result = runInNewContext(
      runtime +
        `
registerWidget('framework-test', fixture);
const descriptor = WIDGETS['framework-test'];
const params = descriptor.normalize({...descriptor.defaults, shift: 4}, {shift: 4});
const halfway = lerpParam(descriptor, descriptor.animate[0], 0, params.shift, 0.5);
widgets.set('example', {id: 'example', kind: 'framework-test', params});
({
  checked: widgetCheck({id: 'example', kind: 'framework-test', params}),
  halfway: descriptor.expand({...params, shift: halfway}).ops,
  snapshot: widgetState(),
});`,
      {
        fixture,
        document: { getElementById: () => ({ addEventListener() {} }) },
        setInterval: () => 0,
      },
    );
    expect(result).toEqual({
      checked: null,
      halfway: [{ op: 'line', id: 'mark', x1: 4, y1: 0, x2: 4, y2: 10 }],
      snapshot: {
        widgets: [
          { id: 'example', kind: 'framework-test', params: { shift: 4 }, state: { position: 6 } },
        ],
        student_events: [],
      },
    });
  });
});
