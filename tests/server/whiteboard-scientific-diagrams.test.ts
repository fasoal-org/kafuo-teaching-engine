import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  scientificParts,
  scientificSpec,
} from '@/lib/server/teaching-package/whiteboard-episode/scientific-diagrams';

const body = {
  kind: 'free_body_diagram',
  body: 'block',
  surface: 'horizontal',
  forces: [
    { id: 'N', direction: 'up', magnitude: 4 },
    { id: 'W', direction: 'down', magnitude: 4 },
    { id: 'F', direction: 'right', magnitude: 2 },
    { id: 'f', direction: 'left', magnitude: 1 },
  ],
};
const circuit = {
  kind: 'series_circuit',
  components: [
    { id: 'B', type: 'battery', label: 'بطارية' },
    { id: 'R', type: 'resistor', label: 'مقاومة' },
    { id: 'S', type: 'switch_open', label: 'مفتاح' },
  ],
};
const reflection = {
  kind: 'light_rays',
  mode: 'reflection',
  incidentAngle: 30,
  outgoingAngle: 30,
  incidentLabel: 'ساقط',
  outgoingLabel: 'منعكس',
  upperMedium: null,
  lowerMedium: null,
  refractiveIndices: null,
};
const atom = { kind: 'atom_shells', symbol: 'O', atomicNumber: 8, charge: 0, shells: [2, 6] };
const bond = {
  kind: 'covalent_bond',
  atoms: [
    { id: 'O', symbol: 'O', lonePairs: 2 },
    { id: 'H1', symbol: 'H', lonePairs: 0 },
    { id: 'H2', symbol: 'H', lonePairs: 0 },
  ],
  bonds: [
    { from: 'O', to: 'H1', order: 1 },
    { from: 'O', to: 'H2', order: 1 },
  ],
};
const layers = {
  kind: 'earth_layers',
  layers: [
    { id: 'mantle', label: 'وشاح', radius: 100 },
    { id: 'core', label: 'لب', radius: 50 },
  ],
};
const flow = {
  kind: 'process_flow',
  type: 'cycle',
  stages: [
    { id: 'evap', label: 'تبخر' },
    { id: 'cond', label: 'تكاثف' },
    { id: 'rain', label: 'هطول' },
  ],
  links: [
    { from: 'evap', to: 'cond', label: null },
    { from: 'cond', to: 'rain', label: null },
    { from: 'rain', to: 'evap', label: null },
  ],
};

describe('scientific diagrams', () => {
  it('emits native independent force arrows with lengths proportional to supplied magnitudes', () => {
    const parts = scientificParts(body);
    expect(parts.map(({ key }) => key)).toEqual([
      'body',
      'surface',
      'force_N',
      'force_W',
      'force_F',
      'force_f',
    ]);
    const arrows = parts.slice(2).map(({ ink }) => ink[0]);
    expect(
      arrows.map((op) => op?.op === 'line' && Math.hypot(op.x2 - op.x1, op.y2 - op.y1)),
    ).toEqual([125, 125, 62.5, 31.25]);
    expect(arrows.every((op) => op?.op === 'line' && op.arrow === true)).toBe(true);
  });

  it('supports direction-only forces and rejects mixed magnitude completeness', () => {
    const forces = body.forces.map(({ id, direction }) => ({ id, direction }));
    expect(scientificParts({ ...body, forces })).toHaveLength(6);
    expect(() =>
      scientificParts({ ...body, forces: [forces[0], ...body.forces.slice(1)] }),
    ).toThrow();
  });

  it('draws a closed series wiring route and separate component symbols', () => {
    const parts = scientificParts(circuit);
    expect(parts.map(({ key }) => key)).toEqual([
      'wire',
      'component_B',
      'component_R',
      'component_S',
    ]);
    expect(parts[0]!.ink).toHaveLength(5);
    expect(parts[2]!.ink.some((ink) => ink.op === 'rect')).toBe(true);
  });

  it('rejects physically inconsistent light rays', () => {
    expect(scientificParts(reflection).map(({ key }) => key)).toEqual([
      'interface',
      'normal',
      'incident',
      'outgoing',
    ]);
    expect(() => scientificParts({ ...reflection, outgoingAngle: 40 })).toThrow(
      /Reflection angles/,
    );
    const refraction = {
      ...reflection,
      mode: 'refraction',
      outgoingAngle: 19.47,
      refractiveIndices: { incident: 1, outgoing: 1.5 },
    };
    expect(scientificParts(refraction)).toHaveLength(4);
    expect(() => scientificParts({ ...refraction, outgoingAngle: 70 })).toThrow(/Snell/);
  });

  it('validates shell capacity and electron count, and reveals electrons in separate shells', () => {
    const parts = scientificParts(atom);
    expect(parts.map(({ key }) => key)).toEqual([
      'nucleus',
      'shell_1',
      'electrons_1',
      'shell_2',
      'electrons_2',
    ]);
    expect(parts[2]!.ink).toHaveLength(2);
    expect(parts[4]!.ink).toHaveLength(6);
    expect(() => scientificParts({ ...atom, shells: [3, 5] })).toThrow(/capacity/);
    expect(() => scientificParts({ ...atom, charge: 1 })).toThrow(/electron count/);
    expect(() => scientificParts({ ...atom, symbol: 'C' })).toThrow(/symbol/);
  });

  it('reveals only explicitly specified atoms, lone pairs and bonds', () => {
    const parts = scientificParts(bond);
    expect(parts.map(({ key }) => key)).toEqual([
      'atom_O',
      'lone_pairs_O',
      'atom_H1',
      'atom_H2',
      'bond_O_H1',
      'bond_O_H2',
    ]);
    expect(parts[1]!.ink).toHaveLength(4);
    expect(() => scientificParts({ ...bond, bonds: [{ from: 'X', to: 'O', order: 1 }] })).toThrow();
  });

  it('preserves outer-to-inner layer proportions', () => {
    const parts = scientificParts(layers);
    expect(parts[0]!.ink[0]).toMatchObject({ op: 'ellipse', rx: 175 });
    expect(parts[1]!.ink[0]).toMatchObject({ op: 'ellipse', rx: 87.5 });
    expect(() => scientificParts({ ...layers, layers: [...layers.layers].reverse() })).toThrow(
      /decreasing/,
    );
  });

  it('requires explicit cycle links and rejects missing links', () => {
    expect(scientificParts(flow).map(({ key }) => key)).toEqual([
      'stage_evap',
      'stage_cond',
      'stage_rain',
      'link_evap_cond',
      'link_cond_rain',
      'link_rain_evap',
    ]);
    expect(() => scientificParts({ ...flow, links: flow.links.slice(0, 2) })).toThrow();
  });

  it('strictly rejects scientific figures that need a textbook asset', () => {
    expect(() => scientificParts({ kind: 'anatomical_diagram', organ: 'heart' })).toThrow();
    expect(() => scientificParts({ ...atom, inventedLabel: 'electron' })).toThrow();
    expect(JSON.stringify(z.toJSONSchema(scientificSpec))).not.toContain('prefixItems');
  });
});
