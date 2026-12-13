/**
 * GTP DG4-L2 (owner d-14; lead R-310 Q1, Q4): the g5.v16 board guard profile never deletes
 * speech. Every failure removes `wb_*` Actions only, and the guard reports its codes. The
 * default profile is untouched (`whiteboard-phase-guard.test.ts` stays green unchanged).
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  checkLectureBoardPhase,
  normalizeLectureBoard,
  type LectureBoardGuardFindings,
} from '@openmaic/generation';

let n = 0;
const speech = (text: string): Action => ({ id: `s${++n}`, type: 'speech', text });
const text = (content: unknown): Action =>
  ({ id: `m${++n}`, type: 'wb_draw_text', content, x: 60, y: 40 }) as Action;
const latex = (tex: string): Action =>
  ({ id: `m${++n}`, type: 'wb_draw_latex', latex: tex, x: 60, y: 120 }) as Action;
const cue = (type: 'spotlight' | 'play_video'): Action =>
  ({ id: `c${++n}`, type, elementId: 'rule' }) as Action;

function v16(actions: Action[], eligible = true) {
  const findings: string[][] = [];
  const out = normalizeLectureBoard(actions, {
    eligible,
    profile: 'g5.v16',
    onBoardFindings: (f) => findings.push(f.codes),
  });
  return { out, codes: findings.at(-1) ?? [] };
}
const speechOf = (actions: readonly Action[]) => actions.filter((a) => a.type === 'speech');
const boardOf = (actions: readonly Action[]) => actions.filter((a) => a.type.startsWith('wb_'));

describe('g5.v16 guard profile: speech always stands', () => {
  it('a clean board builds the same valid phase as the default profile, with no findings', () => {
    const input = [speech('intro'), latex('y = 3x + 8'), speech('step one')];
    const { out, codes } = v16(input);
    expect(codes).toEqual([]);
    expect(out.map((a) => a.type)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(checkLectureBoardPhase(out)).toEqual([]);
  });

  it('an ineligible slide loses every wb_* and keeps all its speech', () => {
    const input = [speech('a'), latex('y = 3x'), speech('b')];
    const { out, codes } = v16(input, false);
    expect(codes).toEqual(['WB_GUARD_INELIGIBLE']);
    expect(out).toEqual(speechOf(input));
  });

  // Owner, 7 Dec 2026 (math 214): correction before removal. Was: the whole board stripped.
  it('one drawing that does not project goes alone; the board and all speech stay (F-STRIP-01 input)', () => {
    const input = [
      speech('S0'),
      latex('y = 3x + 8'),
      speech('S1'),
      latex('\\text{slope} = 3'),
      speech('S4'),
      latex('y = 3(0) + 8 = 8'),
      speech('S2'),
    ];
    const { out, codes } = v16(input);
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(
      boardOf(out)
        .filter((a) => a.type === 'wb_draw_latex')
        .map((a) => (a as unknown as { latex: string }).latex),
    ).toEqual(['y = 3x + 8', 'y = 3(0) + 8 = 8']);
    // The step that lost its only drawing keeps its speech inside the phase.
    expect(out.map((a) => a.type)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
  });

  // Expandable whiteboard P2a (plan v1.4 §4.2): a step has no drawing cap. Was: the step
  // kept its first 4 and the fifth went with `WB_GUARD_STEP_TOO_LONG`.
  it('a step with more than 4 drawings keeps every one (no step cap)', () => {
    const input = [speech('a'), ...['1', '2', '3', '4', '5'].map((d) => text(d)), speech('b')];
    const { out, codes } = v16(input);
    expect(codes).toEqual([]);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(
      boardOf(out)
        .filter((a) => a.type === 'wb_draw_text')
        .map((a) => (a as unknown as { content: string }).content),
    ).toEqual(['1', '2', '3', '4', '5']);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
  });

  it('a video before the phase strips the board, speech kept', () => {
    const input = [cue('play_video'), speech('a'), latex('y = 3x'), speech('b')];
    const { out, codes } = v16(input);
    expect(codes).toEqual(['WB_GUARD_VIDEO_BEFORE']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(boardOf(out)).toEqual([]);
  });

  // Expandable whiteboard P2a (plan v1.4 §4.2): the board has no step cap and no drawing
  // cap, in the guard and in the phase check of this profile. Was: the steps after the
  // sixth lost their drawings with `WB_GUARD_CAP`.
  it('a board of 8 steps keeps every step (no phase cap); the check without the profile still caps', () => {
    const input: Action[] = [speech('intro')];
    for (let i = 0; i < 8; i += 1) input.push(latex(`y = ${i}`), speech(`step ${i}`));
    const { out, codes } = v16(input);
    expect(codes).toEqual([]);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(boardOf(out).filter((a) => a.type === 'wb_draw_latex')).toHaveLength(8);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    // The caps are the default profile's, and the check without a profile keeps them.
    expect(checkLectureBoardPhase(out)).toEqual(['WB_PHASE_CAP']);
  });

  it('a drawing run with no speech after it loses its drawings only', () => {
    const input = [speech('a'), latex('y = 1'), speech('b'), latex('y = 2')];
    const { out, codes } = v16(input);
    expect(codes).toEqual(['WB_GUARD_NO_SPEECH']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(boardOf(out).filter((a) => a.type === 'wb_draw_latex')).toHaveLength(1);
  });

  it('reports on every call, so a clean retry replaces an earlier strip (empty codes)', () => {
    const findings: string[][] = [];
    const onBoardFindings = (f: { codes: string[] }) => findings.push(f.codes);
    normalizeLectureBoard([speech('a'), latex('\\text{x} = 1'), speech('b')], {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings,
    });
    normalizeLectureBoard([speech('a'), latex('y = 1'), speech('b')], {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings,
    });
    // The only drawing was refused, so nothing drawable was left: the board went.
    expect(findings).toEqual([['WB_GUARD_PROJECTION', 'WB_GUARD_EMPTY'], []]);
  });

  it('the default profile is unchanged: no profile, no callback', () => {
    const input = [speech('S0'), latex('\\text{slope} = 3'), speech('S1')];
    const findings: unknown[] = [];
    const out = normalizeLectureBoard(input, {
      eligible: true,
      onBoardFindings: (f) => findings.push(f),
    });
    expect(findings).toEqual([]);
    // The default profile drops a failing step WITH its speech, as before.
    expect(speechOf(out)).toEqual([input[0]]);
  });
});

describe('g5.v16 guard: formation (DG4-L5, prep §2.2; presentational, never a strip)', () => {
  const formed = (type: 'wb_draw_latex' | 'wb_draw_text', value: string, parts: unknown) =>
    ({
      id: `m${++n}`,
      type,
      ...(type === 'wb_draw_latex' ? { latex: value } : { content: value }),
      x: 60,
      y: 40,
      formation: { parts, partMs: 99 },
    }) as unknown as Action;

  function guard(drawing: Action, profile: 'g5.v16' | null = 'g5.v16') {
    const warnings: string[] = [];
    const findings: string[][] = [];
    const logger = {
      debug: () => {},
      info: () => {},
      warn: (message: string) => warnings.push(message),
      error: () => {},
    };
    const out = normalizeLectureBoard([speech('a'), drawing, speech('b')], {
      eligible: true,
      logger,
      ...(profile ? { profile, onBoardFindings: (f) => findings.push(f.codes) } : {}),
    });
    const kept = out.find((action) => action.type === drawing.type) as unknown as
      | Record<string, unknown>
      | undefined;
    return { kept, warnings, findings };
  }

  it('N-FORM-01: a latex formation is kept, its prefixes checked by the grammar only', () => {
    const { kept, warnings, findings } = guard(
      formed('wb_draw_latex', 'y = 3(0) + 8 = 8', ['y =', '3(0) + 8', '= 8']),
    );
    expect(kept?.formation).toEqual({ parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 });
    expect(warnings).toEqual([]);
    expect(findings).toEqual([[]]);
  });

  it('N-FORM-02: a text formation is kept (the model partMs is ignored)', () => {
    const { kept } = guard(
      formed('wb_draw_text', 'نقطة المقطع: (0، 8)', ['نقطة المقطع:', '(0، 8)']),
    );
    expect(kept?.formation).toEqual({ parts: ['نقطة المقطع:', '(0، 8)'], partMs: 700 });
  });

  it.each([
    ['F-FORM-01', formed('wb_draw_latex', 'y = 3x + 8', ['y =', '3x']), 'WB_FORMATION_MISMATCH'],
    [
      'F-FORM-02',
      formed('wb_draw_latex', 'y = \\frac{3}{4}x', ['y = \\frac{3}', '{4}x']),
      'WB_FORMATION_PREFIX',
    ],
    [
      'F-FORM-03',
      formed('wb_draw_latex', 'y = 3(1) + 8 = 3 + 8 = 11', [
        'y =',
        '3(1)',
        '+ 8',
        '=',
        '3 + 8',
        '=',
        '11',
      ]),
      'WB_FORMATION_CAP',
    ],
    ['one part', formed('wb_draw_latex', 'y = 8', ['y = 8']), 'WB_FORMATION_CAP'],
    ['an empty part', formed('wb_draw_latex', 'y = 8', ['y =', ' ', '8']), 'WB_FORMATION_CAP'],
    [
      'F-FORM-04',
      {
        id: 'table-1',
        type: 'wb_draw_table',
        data: [
          ['x', 'y'],
          ['0', '8'],
        ],
        x: 60,
        y: 40,
        width: 300,
        height: 80,
        formation: { parts: ['x', 'y'] },
      } as unknown as Action,
      'WB_FORMATION_TYPE',
    ],
  ])('%s: the field is dropped, the drawing kept, the code logged only', (_id, drawing, code) => {
    const { kept, warnings, findings } = guard(drawing);
    expect(kept).toBeDefined();
    expect(kept).not.toHaveProperty('formation');
    expect(warnings).toEqual([`[Lecture board] ${code}`]);
    // Never a strip finding: the L1 screen would read it as a stripped board.
    expect(findings).toEqual([[]]);
  });

  it('R-FORM-PIN: the default profile never keeps a formation field', () => {
    const { kept, warnings } = guard(
      formed('wb_draw_latex', 'y = 3(0) + 8 = 8', ['y =', '3(0) + 8', '= 8']),
      null,
    );
    expect(kept).toBeDefined();
    expect(kept).not.toHaveProperty('formation');
    expect(warnings).toEqual([]);
  });
});

describe('g5.v16 guard: references, connectors and owned erase (DG4-L6 T1/T5, prep §3.1-§3.2, §3.6)', () => {
  const named = (name: string, tex: string, y: number): Action =>
    ({ id: `m${++n}`, type: 'wb_draw_latex', elementId: name, latex: tex, x: 60, y }) as Action;
  const connector = (from: string, to: string, extra: Record<string, unknown> = {}): Action =>
    ({ id: `m${++n}`, type: 'wb_draw_line', from, to, points: ['', 'arrow'], ...extra }) as Action;
  const erase = (name: string): Action =>
    ({ id: `m${++n}`, type: 'wb_delete', elementId: name }) as Action;
  const fieldsOf = (actions: readonly Action[], type: string) =>
    actions.filter((a) => a.type === type) as unknown as Record<string, unknown>[];

  // Expandable whiteboard P2c (plan v1.4 §4.4.2, step 3): `e1` ends at y 120 and `e2` was
  // written at y 100, so the two share a place. They are one group (same step, same lane)
  // and `e2` is the next row: 8 under `e1`, y 128 (P2a: kept at 100; before P2a: 120). The
  // connector's end follows it to the box's centre, 128 + 80 / 2.
  it('N-CONN-01: the connector joins its two targets by a side route, after the second row is spaced; ids minted', () => {
    const input = [
      speech('S0'),
      named('e1', '2x + 4 = 10', 40),
      named('e2', '2x = 6', 100),
      connector('e1', 'e2', { relation: 'procedural', label: '− 4' }),
      speech('step'),
    ];
    const { out, codes } = v16(input);
    expect(codes).toEqual([]);
    const [e1, e2] = fieldsOf(out, 'wb_draw_latex');
    expect([e1!.elementId, e2!.elementId, e1!.y, e2!.y]).toEqual(['wb_1', 'wb_2', 40, 128]);
    expect(fieldsOf(out, 'wb_draw_line')[0]).toMatchObject({
      elementId: 'wb_3',
      from: 'wb_1',
      to: 'wb_2',
      relation: 'procedural',
      label: '− 4',
      startX: 472,
      startY: 80,
      endX: 472,
      endY: 168,
      points: ['', 'arrow'],
    });
    // The two formulas and the connector that joins them are one group.
    expect(
      [...fieldsOf(out, 'wb_draw_latex'), ...fieldsOf(out, 'wb_draw_line')].map((f) => f.groupId),
    ).toEqual(['wbg_1', 'wbg_1', 'wbg_1']);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
  });

  it('boxes side by side: the segment joins the centres, clipped 6 px outside each box', () => {
    const input = [
      speech('S0'),
      { ...named('a', 'x = 1', 40), width: 200 } as Action,
      { ...named('b', 'y = 2', 40), x: 500, width: 200 } as Action,
      connector('a', 'b'),
      speech('step'),
    ];
    const { out, codes } = v16(input);
    expect(codes).toEqual([]);
    expect(fieldsOf(out, 'wb_draw_line')[0]).toMatchObject({
      startX: 266,
      startY: 80,
      endX: 494,
      endY: 80,
    });
  });

  // Owner, 7 Dec 2026 (math 214): a reference that does not resolve drops only the
  // operation that made it. Was: the whole board stripped. `kept` = the surviving wb types.
  it.each([
    [
      'F-REF-01',
      [named('e1', 'x = 1', 40), connector('e1', 'e9'), speech('T')],
      'WB_REF_UNKNOWN',
      'ref.unknown',
      ['wb_draw_latex'],
    ],
    [
      'F-REF-02',
      [
        named('e1', 'x = 1', 40),
        connector('e1', 'e2'),
        speech('T'),
        named('e2', 'x = 2', 120),
        speech('T2'),
      ],
      'WB_REF_FORWARD',
      'ref.forward',
      ['wb_draw_latex', 'wb_draw_latex'],
    ],
    [
      'F-REF-03',
      [
        named('e1', 'x = 1', 40),
        named('e2', 'x = 2', 120),
        speech('T'),
        erase('e1'),
        speech('T2'),
        connector('e1', 'e2'),
        speech('T3'),
      ],
      'WB_REF_DELETED',
      'ref.deleted',
      ['wb_draw_latex', 'wb_draw_latex', 'wb_delete'],
    ],
    [
      'F-CONN-01',
      [named('e1', 'x = 1', 40), connector('e1', 'e1'), speech('T')],
      'WB_CONNECTOR_SELF',
      'connector.self',
      ['wb_draw_latex'],
    ],
    [
      'F-DEL-01',
      [named('e1', 'x = 1', 40), speech('S1'), erase('text_rule'), speech('T')],
      'WB_REF_UNKNOWN',
      'ref.unknown',
      ['wb_draw_latex'],
    ],
    [
      'F-DEL-02',
      [named('e1', 'x = 1', 40), speech('S1'), named('r', 'x = 2', 120), erase('r'), speech('S2')],
      'WB_DELETE_FINAL',
      'delete.final-step',
      ['wb_draw_latex', 'wb_draw_latex'],
    ],
    [
      'a connector label that breaks the board text rules',
      [
        named('e1', 'x = 1', 40),
        named('e2', 'x = 2', 120),
        connector('e1', 'e2', { label: 'a$b' }),
        speech('T'),
      ],
      'WB_GUARD_PROJECTION',
      'connector.label',
      ['wb_draw_latex', 'wb_draw_latex'],
    ],
  ])(
    '%s: only the offending operation goes, the rest and every speech stay',
    (_id, steps, code, rule, kept) => {
      const input = [speech('S0'), ...steps];
      const details: { code: string; rule: string; outcome: string; actionIndex: number }[] = [];
      const out = normalizeLectureBoard(input, {
        eligible: true,
        profile: 'g5.v16',
        onBoardFindings: (f) => details.push(...(f.details ?? [])),
      });
      expect(v16(input).codes).toEqual([code]);
      expect(speechOf(out)).toEqual(speechOf(input));
      expect(
        boardOf(out)
          .map((a) => a.type)
          .filter((type) => !['wb_open', 'wb_clear', 'wb_close'].includes(type)),
      ).toEqual(kept);
      expect(details).toHaveLength(1);
      expect(details[0]).toMatchObject({ code, rule, outcome: 'dropped' });
      expect(input[details[0]!.actionIndex]!.type).toMatch(/wb_draw_line|wb_delete/);
      expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    },
  );

  it('F-REF-04: a name used twice keeps its first declaration; both drawings stay (was: board stripped)', () => {
    const input = [
      speech('S0'),
      named('e1', 'x = 1', 40),
      named('e1', 'x = 2', 120),
      speech('T'),
      connector('e1', 'e1x'),
      { id: 'tr', type: 'wb_transform', elementId: 'e1', kind: 'equivalence', latex: 'x = 1' },
      speech('T2'),
    ] as Action[];
    const details: { code: string; rule: string; outcome: string; actionIndex: number }[] = [];
    const out = normalizeLectureBoard(input, {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (f) => details.push(...(f.details ?? [])),
    });
    expect(fieldsOf(out, 'wb_draw_latex').map((f) => [f.latex, f.elementId])).toEqual([
      ['x = 1', 'wb_1'],
      ['x = 2', 'wb_2'],
    ]);
    // The later reference goes to the FIRST declaration.
    expect(fieldsOf(out, 'wb_transform')[0]).toMatchObject({ elementId: 'wb_1' });
    expect(details.find((d) => d.code === 'WB_REF_DUPLICATE')).toMatchObject({
      rule: 'ref.duplicate-name',
      outcome: 'corrected',
      actionIndex: 2,
    });
    // A pure correction is not a code; the connector to an unknown name is.
    expect(v16(input).codes).toEqual(['WB_REF_UNKNOWN']);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
  });

  it('N-DEL-01 shape: a named drawing deleted in a later step is the minted id; the phase is valid', () => {
    const input = [
      speech('S0'),
      named('run', 'x = 1', 40),
      speech('S1'),
      erase('run'),
      speech('S2'),
      named('e3', 'x = 3', 200),
      speech('S3'),
    ];
    const { out, codes } = v16(input);
    expect(codes).toEqual([]);
    expect(fieldsOf(out, 'wb_delete')[0]).toMatchObject({ elementId: 'wb_1' });
    expect(fieldsOf(out, 'wb_draw_latex').map((f) => f.elementId)).toEqual(['wb_1', 'wb_2']);
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    // Without the profile a delete is a foreign action, as before.
    expect(checkLectureBoardPhase(out)).toContain('WB_PHASE_FOREIGN_ACTION');
  });

  it('T3: a transform names its target by the minted id; a bad kind or result fails the projection', () => {
    const transform = (params: Record<string, unknown>): Action =>
      ({ id: `m${++n}`, type: 'wb_transform', ...params }) as unknown as Action;
    const base = [speech('S0'), named('f1', '\\frac{3}{4}', 40), speech('T')];
    const { out, codes } = v16([
      ...base,
      transform({ elementId: 'f1', kind: 'representation', latex: '0.75', x: 9 }),
      speech('T2'),
    ]);
    expect(codes).toEqual([]);
    expect(fieldsOf(out, 'wb_transform')[0]).toMatchObject({
      elementId: 'wb_1',
      kind: 'representation',
      latex: '0.75',
    });
    expect(fieldsOf(out, 'wb_transform')[0]).not.toHaveProperty('x');
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
    const geometric = v16([
      ...base,
      transform({ elementId: 'f1', kind: 'geometric', dx: 10 }),
      speech('T2'),
    ]);
    expect(fieldsOf(geometric.out, 'wb_transform')[0]).toMatchObject({ dx: 10, dy: 0 });
    // Owner, 7 Dec 2026: a refused transform goes alone; its target and every speech stay.
    for (const bad of [
      { elementId: 'f1', kind: 'rotate', latex: '0.75' },
      { elementId: 'f1', kind: 'equivalence', latex: '\\text{x}' },
      { elementId: 'f1', kind: 'equivalence' },
      { elementId: 'f1', kind: 'geometric', dx: Number.NaN },
    ]) {
      const input = [...base, transform(bad), speech('T2')];
      const result = v16(input);
      expect(result.codes).toEqual(['WB_GUARD_PROJECTION']);
      expect(speechOf(result.out)).toEqual(speechOf(input));
      expect(fieldsOf(result.out, 'wb_transform')).toEqual([]);
      expect(fieldsOf(result.out, 'wb_draw_latex')).toHaveLength(1);
      expect(JSON.parse(JSON.stringify(result.out))).toEqual(result.out);
      expect(checkLectureBoardPhase(result.out, { profile: 'g5.v16' })).toEqual([]);
    }
    const unknown = v16([
      ...base,
      transform({ elementId: 'f9', kind: 'representation', latex: '1' }),
      speech('T2'),
    ]);
    expect(unknown.codes).toEqual(['WB_REF_UNKNOWN']);
    expect(fieldsOf(unknown.out, 'wb_draw_latex')).toHaveLength(1);
  });

  // Math 214, 7 Dec 2026: the line spacing gave a transform `y: NaN` (it has a result text
  // but no box), and storage refused the whole lesson.
  it('a transform with a result text gets no position, and the lines around it keep theirs', () => {
    const transform = (params: Record<string, unknown>): Action =>
      ({ id: `m${++n}`, type: 'wb_transform', ...params }) as unknown as Action;
    const lines = [speech('S0'), named('f1', '\\frac{3}{4}', 40), speech('T')];
    const after = [speech('T2'), named('f2', 'x = 2', 60), speech('T3')];
    const plain = v16([...lines, ...after]);
    for (const result of [{ latex: '0.75' }, { content: 'ثلاثة أرباع' }]) {
      const { out, codes } = v16([
        ...lines,
        transform({ elementId: 'f1', kind: 'representation', ...result }),
        ...after,
      ]);
      expect(codes).toEqual([]);
      const moved = fieldsOf(out, 'wb_transform')[0]!;
      expect(moved).not.toHaveProperty('y');
      expect(moved).not.toHaveProperty('height');
      expect(JSON.parse(JSON.stringify(out))).toEqual(out);
      expect(fieldsOf(out, 'wb_draw_latex').map((line) => [line.x, line.y])).toEqual(
        fieldsOf(plain.out, 'wb_draw_latex').map((line) => [line.x, line.y]),
      );
    }
  });

  it('the default profile still drops a delete step with its speech (unchanged)', () => {
    const input = [speech('S0'), named('e1', 'x = 1', 40), speech('S1'), erase('e1'), speech('S2')];
    const out = normalizeLectureBoard(input, { eligible: true });
    expect(speechOf(out)).toEqual([input[0], input[2]]);
  });
});

describe('g5.v16 guard: regions (DG4-L6 T4, prep §3.5)', () => {
  const placed = (type: string, region: unknown, extra: Record<string, unknown>): Action =>
    ({ id: `m${++n}`, type, region, ...extra }) as unknown as Action;
  function run(input: Action[]) {
    const logs: string[] = [];
    let findings: LectureBoardGuardFindings = { codes: [] };
    const out = normalizeLectureBoard(input, {
      eligible: true,
      profile: 'g5.v16',
      logger: { debug() {}, info() {}, error() {}, warn: (message) => logs.push(message) },
      onBoardFindings: (found) => {
        findings = found;
      },
    });
    return {
      out,
      logs,
      findings,
      board: out.filter((a) => a.type.startsWith('wb_draw_')) as unknown as Record<
        string,
        unknown
      >[],
    };
  }

  // Expandable whiteboard P2c (plan v1.4 §4.4.2, step 3, Comparison). The four drawings are
  // one group (signal 1: both comparison regions) with two rows on each side. The second
  // row pair was written at y 200 (right) and y 210 (left): the pair stands level at the
  // lower of the two, 210 (P2a: the right formula kept 200; before P2a: 210).
  it('N-REG-01: the regions are kept; the two sides of a comparison row stand level at the lower one', () => {
    const { board, logs } = run([
      speech('S0'),
      placed('wb_draw_text', 'compare_right', {
        content: 'كلوريد الصوديوم',
        x: 520,
        y: 120,
        fontSize: 24,
      }),
      placed('wb_draw_text', 'compare_left', { content: 'الماء', x: 60, y: 120, fontSize: 24 }),
      speech('S1'),
      placed('wb_draw_latex', 'compare_right', { latex: '\\mathrm{NaCl}', x: 520, y: 200 }),
      placed('wb_draw_latex', 'compare_left', { latex: '\\mathrm{H}_2\\mathrm{O}', x: 60, y: 210 }),
      speech('S2'),
    ]);
    expect(logs.filter((line) => line.includes('WB_'))).toEqual([]);
    expect(board.map((f) => [f.region, f.y, f.groupId])).toEqual([
      ['compare_right', 120, 'wbg_1'],
      ['compare_left', 120, 'wbg_1'],
      ['compare_right', 210, 'wbg_1'],
      ['compare_left', 210, 'wbg_1'],
    ]);
  });

  // P2c gives this test its meaning again (review of P2a, finding 7): between P2a and P2c
  // nothing was levelled at all, so it passed for another reason. The point labels of two
  // graphs stand at different heights because their points do. With a graph on each side
  // (here: one axis each) the group is a Coordinate group, where lines and markers never
  // move and a label is only fitted or nudged, so the comparison rows never level the two.
  const pointLabel = (region: string, content: string, x: number, y: number): Action =>
    placed('wb_draw_text', region, { content, x, y, width: 120, height: 40 });
  it('a coordinate label of a graph is never moved by the comparison rows', () => {
    const { board, findings } = run([
      speech('S0'),
      placed('wb_draw_line', 'compare_right', { startX: 560, startY: 480, endX: 940, endY: 480 }),
      placed('wb_draw_line', 'compare_left', { startX: 60, startY: 480, endX: 440, endY: 480 }),
      pointLabel('compare_right', '(1، 11)', 605, 135),
      pointLabel('compare_left', '(1، 6)', 155, 225),
      speech('S1'),
    ]);
    expect(board.map((f) => [f.type, f.y ?? f.startY, f.groupId])).toEqual([
      ['wb_draw_line', 480, 'wbg_1'],
      ['wb_draw_line', 480, 'wbg_1'],
      ['wb_draw_text', 135, 'wbg_1'],
      ['wb_draw_text', 225, 'wbg_1'],
    ]);
    expect(findings.details).toBeUndefined();
  });

  // The same two labels with no line and no marker anywhere are not labels of anything:
  // the group is a Comparison group (plan §4.4.2, group kinds), its two members are the
  // first row of each side, and the pair stands level at the lower one.
  it('the same two texts with no graph are one comparison row, and stand level', () => {
    const { board, findings } = run([
      speech('S0'),
      pointLabel('compare_right', '(1، 11)', 605, 135),
      pointLabel('compare_left', '(1، 6)', 155, 225),
      speech('S1'),
    ]);
    expect(board.map((f) => f.y)).toEqual([225, 225]);
    expect(findings.details!.map((d) => [d.mintedId, d.code, d.rule, d.outcome])).toEqual([
      ['wb_1', 'WB_LAYOUT_REFLOW', 'layout.compare-row', 'corrected'],
    ]);
    expect(findings.details![0]).toMatchObject({
      original: { x: 605, y: 135, width: 120, height: 40 },
      corrected: { x: 605, y: 225, width: 120, height: 40, groupId: 'wbg_1' },
    });
  });

  // Expandable whiteboard P2a (plan v1.4 §4.2, §4.4.2): a region is recorded and places
  // nothing, and no position or line end is clamped. Was: the formula in `reference` was
  // clamped to y 20, the one in `work` to (80, 110), and the line's ends to x 520 and 960.
  it('a region is recorded and places nothing: every drawing keeps its written position', () => {
    const { board, findings } = run([
      speech('S0'),
      placed('wb_draw_latex', 'reference', { latex: 'y = mx + b', x: 60, y: 300 }),
      placed('wb_draw_latex', 'work', { latex: 'y = 3x + 8', x: 700, y: 40 }),
      placed('wb_draw_line', 'graph', { startX: 100, startY: 480, endX: 990, endY: 480 }),
      speech('S1'),
    ]);
    expect(board[0]).toMatchObject({ region: 'reference', x: 60, y: 300, width: 400, height: 80 });
    expect(board[1]).toMatchObject({ region: 'work', x: 700, y: 40, width: 400, height: 80 });
    expect(board[2]).toMatchObject({
      region: 'graph',
      startX: 100,
      startY: 480,
      endX: 990,
      endY: 480,
    });
    // P2c. The second formula and the line stand in the right half of one step: one group,
    // from x 100 (the line) to x 1100 (the formula's 400-wide box). It reaches past x 980 and
    // is 1000 wide, more than 960, so no translation brings it inside: it is kept as written
    // and reported, and no member of it is clamped (limitation L-3).
    expect(board.map((f) => f.groupId)).toEqual(['wbg_1', 'wbg_2', 'wbg_2']);
    expect(findings.details!.map((d) => [d.mintedId, d.code, d.rule, d.outcome])).toEqual([
      ['wb_2', 'WB_LAYOUT_UNRESOLVED', 'layout.group-too-wide', 'corrected'],
    ]);
  });

  it('F-REG-03: an unknown region is dropped and logged only; the drawing stays', () => {
    const { board, logs, out } = run([
      speech('S0'),
      placed('wb_draw_latex', 'sidebar', { latex: 'y = 3x + 8', x: 60, y: 40 }),
      speech('S1'),
    ]);
    expect(board).toHaveLength(1);
    expect(board[0]).not.toHaveProperty('region');
    expect(board[0]).toMatchObject({ x: 60, y: 40 });
    expect(logs).toContain('[Lecture board] WB_REGION_UNKNOWN');
    expect(checkLectureBoardPhase(out, { profile: 'g5.v16' })).toEqual([]);
  });

  // Expandable whiteboard P2c (plan v1.4 §4.4.2, step 3, Stacked): two formulas written at
  // the same y 120 are two rows of one group, and the second stands 8 under the first:
  // 120 + 80 + 8 = 208 (P2a: both stayed at 120). The default profile is unchanged and puts
  // it at 200, touching the first.
  it('without regions the second row is spaced 8 under the first; the default profile keeps its own spacing', () => {
    const input = [speech('S0'), latex('y = 1'), latex('y = 2'), speech('S1')];
    const strip = (actions: readonly Action[]) =>
      actions.map(({ id: _id, ...rest }) => rest as Record<string, unknown>);
    const byDefault = strip(normalizeLectureBoard(input, { eligible: true }));
    expect(byDefault.find((a) => a.latex === 'y = 2')).toMatchObject({ y: 200 });
    // Apart from that one y and the group id of each drawing the two profiles build the
    // same Actions.
    expect(strip(run(input).out)).toEqual(
      byDefault.map((a) =>
        a.latex === 'y = 2'
          ? { ...a, y: 208, groupId: 'wbg_1' }
          : a.latex === 'y = 1'
            ? { ...a, groupId: 'wbg_1' }
            : a,
      ),
    );
  });
});
