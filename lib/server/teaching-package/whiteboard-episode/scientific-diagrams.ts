import { z } from 'zod';
import type { FigurePart } from './figure-types';

const name = z.string().min(1).max(80).regex(/\S/u);
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const positive = z.number().positive().finite();
const direction = z.enum(['up', 'down', 'left', 'right']);
const force = z.union([
  z.strictObject({ id, direction }),
  z.strictObject({ id, direction, magnitude: positive }),
]);

export const scientificSpec = z.union([
  z.strictObject({
    kind: z.literal('free_body_diagram'),
    body: z.literal('block'),
    surface: z.enum(['horizontal', 'none']),
    forces: z.array(force).min(1).max(8),
  }),
  z.strictObject({
    kind: z.literal('series_circuit'),
    components: z
      .array(
        z.strictObject({
          id,
          label: name,
          type: z.enum(['battery', 'resistor', 'lamp', 'switch_open', 'switch_closed']),
        }),
      )
      .min(2)
      .max(4),
  }),
  z.strictObject({
    kind: z.literal('light_rays'),
    mode: z.enum(['reflection', 'refraction']),
    incidentAngle: z.number().min(0).lt(90),
    outgoingAngle: z.number().min(0).lt(90),
    incidentLabel: name,
    outgoingLabel: name,
    upperMedium: name.nullable(),
    lowerMedium: name.nullable(),
    refractiveIndices: z.strictObject({ incident: positive, outgoing: positive }).nullable(),
  }),
  z.strictObject({
    kind: z.literal('atom_shells'),
    symbol: z.string().regex(/^[A-Z][a-z]?$/),
    atomicNumber: z.number().int().min(1).max(54),
    charge: z.number().int().min(-8).max(8),
    shells: z.array(z.number().int().min(1)).max(5),
  }),
  z.strictObject({
    kind: z.literal('covalent_bond'),
    atoms: z
      .array(
        z.strictObject({
          id,
          symbol: z.string().regex(/^[A-Z][a-z]?$/),
          lonePairs: z.number().int().min(0).max(4),
        }),
      )
      .min(2)
      .max(5),
    bonds: z
      .array(
        z.strictObject({
          from: id,
          to: id,
          order: z.number().int().min(1).max(3),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.strictObject({
    kind: z.literal('earth_layers'),
    layers: z
      .array(z.strictObject({ id, label: name, radius: positive.nullable() }))
      .min(2)
      .max(5),
  }),
  z.strictObject({
    kind: z.literal('process_flow'),
    type: z.enum(['sequence', 'cycle', 'causal']),
    stages: z
      .array(z.strictObject({ id, label: name }))
      .min(2)
      .max(5),
    links: z
      .array(z.strictObject({ from: id, to: id, label: name.nullable() }))
      .min(1)
      .max(6),
  }),
]);

type Spec = z.infer<typeof scientificSpec>;
type Ink = FigurePart['ink'][number];
const line = (x1: number, y1: number, x2: number, y2: number, arrow = false): Ink => ({
  op: 'line',
  x1,
  y1,
  x2,
  y2,
  ...(arrow ? { arrow: true } : {}),
});
const rect = (x: number, y: number, w: number, h: number): Ink => ({ op: 'rect', x, y, w, h });
const circle = (cx: number, cy: number, r: number): Ink => ({
  op: 'ellipse',
  cx,
  cy,
  rx: r,
  ry: r,
});
const write = (text: string, x: number, y: number, size = 24): Ink => ({
  op: 'write',
  text,
  x,
  y,
  size,
  anchor: 'middle',
});
const part = (key: string, ...ink: Ink[]): FigurePart => ({ key, ink });
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function distinct(ids: string[]) {
  assert(new Set(ids).size === ids.length, 'Scientific diagram identifiers must be distinct');
}

function freeBody(spec: Extract<Spec, { kind: 'free_body_diagram' }>): FigurePart[] {
  distinct(spec.forces.map((force) => force.id));
  const magnitudes = spec.forces.map((force) => ('magnitude' in force ? force.magnitude : null));
  assert(
    magnitudes.every((value) => value === null) || magnitudes.every((value) => value !== null),
    'Supply every force magnitude or omit every force magnitude',
  );
  assert(
    new Set(spec.forces.map((force) => force.direction)).size === spec.forces.length,
    'Parallel forces need a more detailed free-body diagram',
  );
  const result = [part('body', rect(250, 175, 100, 70))];
  if (spec.surface === 'horizontal') result.push(part('surface', line(195, 245, 405, 245)));
  const max = Math.max(...magnitudes.map((value) => value ?? 1));
  for (const [index, force] of spec.forces.entries()) {
    const [dx, dy] = {
      up: [0, -1],
      down: [0, 1],
      left: [-1, 0],
      right: [1, 0],
    }[force.direction]!;
    const length = (125 * (magnitudes[index] ?? 1)) / max;
    assert(length >= 20, 'Force magnitudes differ too much to draw recognizable vectors');
    const x = 300 + dx! * 50;
    const y = 210 + dy! * 35;
    const endX = x + dx! * length;
    const endY = y + dy! * length;
    result.push(
      part(
        'force_' + force.id,
        line(x, y, endX, endY, true),
        write(force.id, endX + dx! * 24, endY + dy! * 25 - 13),
      ),
    );
  }
  return result;
}

function circuit(spec: Extract<Spec, { kind: 'series_circuit' }>): FigurePart[] {
  distinct(spec.components.map((node) => node.id));
  assert(
    spec.components.filter((node) => node.type === 'battery').length === 1,
    'A supported series circuit requires exactly one battery',
  );
  const result: FigurePart[] = [];
  const centers = spec.components.map((_, i) => 70 + i * (460 / (spec.components.length - 1)));
  const start = centers[0]! - 36;
  const end = centers.at(-1)! + 36;
  result.push(
    part(
      'wire',
      line(start, 160, start, 270),
      line(start, 270, end, 270),
      line(end, 270, end, 160),
      ...centers.slice(1).map((center, i) => line(centers[i]! + 36, 160, center - 36, 160)),
    ),
  );
  for (const [index, node] of spec.components.entries()) {
    const x = centers[index]!;
    const ink: Ink[] = [];
    if (node.type === 'battery') {
      ink.push(
        line(x - 36, 160, x - 9, 160),
        line(x - 9, 133, x - 9, 187),
        line(x + 9, 145, x + 9, 175),
        line(x + 9, 160, x + 36, 160),
      );
    } else if (node.type === 'resistor') {
      ink.push(rect(x - 36, 148, 72, 24));
    } else if (node.type === 'lamp') {
      ink.push(
        line(x - 36, 160, x - 25, 160),
        circle(x, 160, 25),
        line(x + 25, 160, x + 36, 160),
        line(x - 17, 143, x + 17, 177),
        line(x + 17, 143, x - 17, 177),
      );
    } else {
      ink.push(
        line(x - 36, 160, x - 24, 160),
        circle(x - 20, 160, 4),
        circle(x + 20, 160, 4),
        line(x + 24, 160, x + 36, 160),
        line(x - 16, 160, x + 16, node.type === 'switch_open' ? 136 : 160),
      );
    }
    result.push(part('component_' + node.id, ...ink, write(node.label, x, 100)));
  }
  return result;
}

function lightRays(spec: Extract<Spec, { kind: 'light_rays' }>): FigurePart[] {
  if (spec.mode === 'reflection') {
    assert(
      Math.abs(spec.incidentAngle - spec.outgoingAngle) < 0.001,
      'Reflection angles must match',
    );
    assert(spec.refractiveIndices === null, 'Refractive indices apply only to refraction');
  } else {
    assert(
      (spec.incidentAngle === 0) === (spec.outgoingAngle === 0),
      'Normal incidence refracts along the normal',
    );
  }
  if (spec.mode === 'refraction' && spec.refractiveIndices) {
    const { incident: n1, outgoing: n2 } = spec.refractiveIndices;
    const sine = (angle: number) => Math.sin((angle * Math.PI) / 180);
    assert(
      Math.abs(n1 * sine(spec.incidentAngle) - n2 * sine(spec.outgoingAngle)) < 0.015,
      'Refraction angles and refractive indices violate Snell’s law',
    );
  }
  const x = 300;
  const y = 200;
  const incident = (spec.incidentAngle * Math.PI) / 180;
  const outgoing = (spec.outgoingAngle * Math.PI) / 180;
  const ix = x - 145 * Math.sin(incident);
  const iy = y - 145 * Math.cos(incident);
  const ox = x + 145 * Math.sin(outgoing);
  const oy = y + (spec.mode === 'reflection' ? -1 : 1) * 145 * Math.cos(outgoing);
  const result = [
    part('interface', line(60, y, 540, y)),
    part('normal', ...Array.from({ length: 10 }, (_, i) => line(x, 52 + 30 * i, x, 67 + 30 * i))),
    part('incident', line(ix, iy, x, y, true), write(spec.incidentLabel, ix - 35, iy - 26)),
    part('outgoing', line(x, y, ox, oy, true), write(spec.outgoingLabel, ox + 35, oy - 26)),
  ];
  if (spec.upperMedium) result.push(part('upper_medium', write(spec.upperMedium, 490, 120)));
  if (spec.lowerMedium) result.push(part('lower_medium', write(spec.lowerMedium, 490, 235)));
  return result;
}

const ELEMENTS =
  'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe'.split(
    ' ',
  );
function atomShells(spec: Extract<Spec, { kind: 'atom_shells' }>): FigurePart[] {
  assert(
    ELEMENTS[spec.atomicNumber - 1] === spec.symbol,
    'Atomic number and element symbol disagree',
  );
  assert(
    spec.shells.reduce((a, b) => a + b, 0) === spec.atomicNumber - spec.charge,
    'The electron count must match the atomic number and charge',
  );
  assert(
    spec.shells.every((electrons, index) => electrons <= 2 * (index + 1) ** 2),
    'Electron shell capacity exceeded',
  );
  const result = [part('nucleus', circle(300, 200, 26), write(spec.symbol, 300, 186))];
  spec.shells.forEach((count, index) => {
    const radius = 52 + index * 32;
    result.push(part('shell_' + (index + 1), circle(300, 200, radius)));
    const dots = Array.from({ length: count }, (_, i) => {
      const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
      return circle(300 + radius * Math.cos(angle), 200 + radius * Math.sin(angle), 4);
    });
    result.push(part('electrons_' + (index + 1), ...dots));
  });
  return result;
}

function covalentBond(spec: Extract<Spec, { kind: 'covalent_bond' }>): FigurePart[] {
  distinct(spec.atoms.map((atom) => atom.id));
  const names = new Set(spec.atoms.map((atom) => atom.id));
  assert(
    spec.bonds.every(({ from, to }) => names.has(from) && names.has(to) && from !== to),
    'Every bond must connect two distinct declared atoms',
  );
  distinct(spec.bonds.map(({ from, to }) => [from, to].sort().join(':')));
  distinct(spec.bonds.map(({ from, to }) => from + '_' + to));
  assert(
    spec.bonds.length === spec.atoms.length - 1,
    'Only acyclic central-atom bond diagrams are supported',
  );
  const hub = spec.atoms.find(({ id }) =>
    spec.bonds.every(({ from, to }) => from === id || to === id),
  );
  assert(hub, 'A supported bond diagram needs one central atom');
  const others = spec.atoms.filter((atom) => atom !== hub);
  const points = new Map([[hub.id, { x: 300, y: 200 }]]);
  others.forEach((atom, index) => {
    const a = -((2 * Math.PI) / others.length) * index;
    points.set(atom.id, { x: 300 + 135 * Math.cos(a), y: 200 + 135 * Math.sin(a) });
  });
  const result: FigurePart[] = [];
  for (const atom of spec.atoms) {
    const { x, y } = points.get(atom.id)!;
    assert(ELEMENTS.includes(atom.symbol), 'Unsupported elemental symbol in covalent diagram');
    const valence = spec.bonds.reduce(
      (sum, bond) => sum + (bond.from === atom.id || bond.to === atom.id ? bond.order : 0),
      0,
    );
    assert(
      atom.symbol !== 'H' || (valence === 1 && atom.lonePairs === 0),
      'Hydrogen has one covalent bond and no lone pairs',
    );
    if (['C', 'N', 'O', 'F'].includes(atom.symbol)) {
      assert(valence + atom.lonePairs === 4, 'Second-row atom requires an explicit complete octet');
    }
    result.push(part('atom_' + atom.id, write(atom.symbol, x, y - 16, 32)));
    const bondAngles = spec.bonds
      .filter((bond) => bond.from === atom.id || bond.to === atom.id)
      .map((bond) => {
        const other = points.get(bond.from === atom.id ? bond.to : bond.from)!;
        return Math.atan2(other.y - y, other.x - x);
      });
    const candidateAngles = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4).filter((angle) =>
      bondAngles.every((bond) => Math.cos(angle - bond) < 0.8),
    );
    assert(
      candidateAngles.length >= atom.lonePairs,
      'Lone electron pairs cannot be placed around this atom',
    );
    if (atom.lonePairs) {
      const pairs = candidateAngles
        .slice(0, atom.lonePairs)
        .flatMap((a) =>
          [-1, 1].map((offset) =>
            circle(
              x + 27 * Math.cos(a) + offset * 5 * Math.sin(a),
              y + 27 * Math.sin(a) - offset * 5 * Math.cos(a),
              2.4,
            ),
          ),
        );
      result.push(part('lone_pairs_' + atom.id, ...pairs));
    }
  }
  for (const bond of spec.bonds) {
    const from = points.get(bond.from)!;
    const to = points.get(bond.to)!;
    const dx = (to.x - from.x) / 135;
    const dy = (to.y - from.y) / 135;
    const strokes = Array.from({ length: bond.order }, (_, i) => {
      const offset = (i - (bond.order - 1) / 2) * 8;
      return line(
        from.x + 24 * dx - offset * dy,
        from.y + 24 * dy + offset * dx,
        to.x - 24 * dx - offset * dy,
        to.y - 24 * dy + offset * dx,
      );
    });
    result.push(part('bond_' + bond.from + '_' + bond.to, ...strokes));
  }
  return result;
}

function earthLayers(spec: Extract<Spec, { kind: 'earth_layers' }>): FigurePart[] {
  distinct(spec.layers.map((layer) => layer.id));
  const radii = spec.layers.map((layer) => layer.radius);
  assert(
    radii.every((radius) => radius === null) || radii.every((radius) => radius !== null),
    'Supply all layer radii or omit all layer radii',
  );
  const outer = radii[0] ?? spec.layers.length;
  return spec.layers.map((layer, i) => {
    const radius = (175 * (radii[i] ?? spec.layers.length - i)) / outer;
    assert(
      i === 0 || radii[i] === null || radii[i]! < radii[i - 1]!,
      'Earth layers must have strictly decreasing outer radii, surface to centre',
    );
    assert(radius >= 8, 'Layer is too small to draw recognizably');
    const angle = -0.7 + i * 0.35;
    const x = 220 + radius * Math.cos(angle);
    const y = 200 + radius * Math.sin(angle);
    return part(
      'layer_' + layer.id,
      circle(220, 200, radius),
      line(x, y, 420, 80 + 65 * i),
      write(layer.label, 490, 67 + 65 * i),
    );
  });
}

function processFlow(spec: Extract<Spec, { kind: 'process_flow' }>): FigurePart[] {
  distinct(spec.stages.map((stage) => stage.id));
  const stages = spec.stages.map((stage) => stage.id);
  assert(
    spec.links.every(({ from, to }) => stages.includes(from) && stages.includes(to) && from !== to),
    'Process links must connect declared distinct stages',
  );
  distinct(spec.links.map(({ from, to }) => from + ':' + to));
  distinct(spec.links.map(({ from, to }) => from + '_' + to));
  if (spec.type === 'sequence' || spec.type === 'cycle') {
    assert(
      spec.links.length === (spec.type === 'sequence' ? stages.length - 1 : stages.length),
      'Sequence or cycle links must connect consecutive stages',
    );
    assert(
      spec.links.every(({ from, to }) => {
        const next = stages.indexOf(from) + 1;
        return (
          to === stages[next % stages.length] && (next < stages.length || spec.type === 'cycle')
        );
      }),
      'Sequence or cycle links must follow the supplied stage order',
    );
  } else {
    assert(
      spec.links.every(({ from, to }) => stages.indexOf(from) < stages.indexOf(to)),
      'Causal links need an explicit forward topological order',
    );
  }
  const positions = spec.stages.map((_, i) => {
    if (spec.type === 'cycle') {
      const angle = -Math.PI / 2 + (i * Math.PI * 2) / stages.length;
      return { x: 300 + 205 * Math.cos(angle), y: 200 + 145 * Math.sin(angle) };
    }
    return { x: 300, y: 45 + 95 * i };
  });
  const result = spec.stages.map((stage, index) => {
    const { x, y } = positions[index]!;
    return part('stage_' + stage.id, rect(x - 85, y - 25, 170, 50), write(stage.label, x, y - 13));
  });
  const seen = new Set<number>();
  for (const link of spec.links) {
    const fi = stages.indexOf(link.from);
    const ti = stages.indexOf(link.to);
    const from = positions[fi]!;
    const to = positions[ti]!;
    const key = 'link_' + link.from + '_' + link.to;
    const edges: Ink[] = [];
    if (spec.type === 'cycle' && stages.length === 2) {
      const offset = fi === 0 ? 48 : -48;
      const side = to.y > from.y ? 25 : -25;
      edges.push(line(from.x + offset, from.y + side, to.x + offset, to.y - side, true));
      if (link.label) edges.push(write(link.label, from.x + 2 * offset, (from.y + to.y) / 2 - 12));
    } else if (spec.type === 'causal' && ti > fi + 1) {
      const lane = 420 + seen.size * 35;
      seen.add(fi * stages.length + ti);
      edges.push(
        line(from.x + 85, from.y, lane, from.y),
        line(lane, from.y, lane, to.y),
        line(lane, to.y, to.x + 85, to.y, true),
      );
      if (link.label) edges.push(write(link.label, lane + 35, (from.y + to.y) / 2 - 12));
    } else {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const edge = 1 / Math.max(Math.abs(dx) / 85, Math.abs(dy) / 25);
      edges.push(
        line(from.x + dx * edge, from.y + dy * edge, to.x - dx * edge, to.y - dy * edge, true),
      );
      if (link.label)
        edges.push(write(link.label, (from.x + to.x) / 2 + 30, (from.y + to.y) / 2 - 15));
    }
    result.push(part(key, ...edges));
  }
  return result;
}

export function scientificParts(input: unknown): FigurePart[] {
  const spec = scientificSpec.parse(input);
  switch (spec.kind) {
    case 'free_body_diagram':
      return freeBody(spec);
    case 'series_circuit':
      return circuit(spec);
    case 'light_rays':
      return lightRays(spec);
    case 'atom_shells':
      return atomShells(spec);
    case 'covalent_bond':
      return covalentBond(spec);
    case 'earth_layers':
      return earthLayers(spec);
    case 'process_flow':
      return processFlow(spec);
  }
}
