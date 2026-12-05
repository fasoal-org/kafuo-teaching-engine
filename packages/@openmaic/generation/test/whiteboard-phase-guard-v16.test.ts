/**
 * GTP DG4-L2 (owner d-14; lead R-310 Q1, Q4): the g5.v16 board guard profile never deletes
 * speech. Every failure removes `wb_*` Actions only, and the guard reports its codes. The
 * default profile is untouched (`whiteboard-phase-guard.test.ts` stays green unchanged).
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import { checkLectureBoardPhase, normalizeLectureBoard } from '@openmaic/generation';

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

  it('one drawing that does not project strips the whole board, speech kept (F-STRIP-01 rule)', () => {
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
    expect(out).toEqual(speechOf(input));
  });

  it('a step with more than 4 drawings strips the whole board (Q4)', () => {
    const input = [speech('a'), ...['1', '2', '3', '4', '5'].map((d) => text(d)), speech('b')];
    const { out, codes } = v16(input);
    expect(codes).toEqual(['WB_GUARD_STEP_TOO_LONG']);
    expect(out).toEqual(speechOf(input));
  });

  it('a video before the phase strips the board, speech kept', () => {
    const input = [cue('play_video'), speech('a'), latex('y = 3x'), speech('b')];
    const { out, codes } = v16(input);
    expect(codes).toEqual(['WB_GUARD_VIDEO_BEFORE']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(boardOf(out)).toEqual([]);
  });

  it('steps past the cap lose their drawings only; their speech stays', () => {
    const input: Action[] = [speech('intro')];
    for (let i = 0; i < 8; i += 1) input.push(latex(`y = ${i}`), speech(`step ${i}`));
    const { out, codes } = v16(input);
    expect(codes).toEqual(['WB_GUARD_CAP']);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(boardOf(out).filter((a) => a.type === 'wb_draw_latex')).toHaveLength(6);
    expect(checkLectureBoardPhase(out)).toEqual([]);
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
    expect(findings).toEqual([['WB_GUARD_PROJECTION'], []]);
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

  it('N-CONN-01: the connector joins the MOVED targets by a side route, ids minted', () => {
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
    expect([e1!.elementId, e2!.elementId, e2!.y]).toEqual(['wb_1', 'wb_2', 120]);
    expect(fieldsOf(out, 'wb_draw_line')[0]).toMatchObject({
      elementId: 'wb_3',
      from: 'wb_1',
      to: 'wb_2',
      relation: 'procedural',
      label: '− 4',
      startX: 472,
      startY: 80,
      endX: 472,
      endY: 160,
      points: ['', 'arrow'],
    });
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

  it.each([
    ['F-REF-01', [named('e1', 'x = 1', 40), connector('e1', 'e9'), speech('T')], 'WB_REF_UNKNOWN'],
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
    ],
    [
      'F-REF-04',
      [named('e1', 'x = 1', 40), named('e1', 'x = 2', 120), speech('T')],
      'WB_REF_DUPLICATE',
    ],
    [
      'F-CONN-01',
      [named('e1', 'x = 1', 40), connector('e1', 'e1'), speech('T')],
      'WB_CONNECTOR_SELF',
    ],
    [
      'F-DEL-01',
      [named('e1', 'x = 1', 40), speech('S1'), erase('text_rule'), speech('T')],
      'WB_REF_UNKNOWN',
    ],
    [
      'F-DEL-02',
      [named('e1', 'x = 1', 40), speech('S1'), named('r', 'x = 2', 120), erase('r'), speech('S2')],
      'WB_DELETE_FINAL',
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
    ],
  ])('%s: the board goes, every speech stays (%s)', (_id, steps, code) => {
    const input = [speech('S0'), ...steps];
    const { out, codes } = v16(input);
    expect(codes).toEqual([code]);
    expect(out).toEqual(speechOf(input));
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
    for (const bad of [
      { elementId: 'f1', kind: 'rotate', latex: '0.75' },
      { elementId: 'f1', kind: 'equivalence', latex: '\\text{x}' },
      { elementId: 'f1', kind: 'equivalence' },
      { elementId: 'f1', kind: 'geometric', dx: Number.NaN },
    ]) {
      const input = [...base, transform(bad), speech('T2')];
      const result = v16(input);
      expect(result.codes).toEqual(['WB_GUARD_PROJECTION']);
      expect(result.out).toEqual(speechOf(input));
    }
    expect(
      v16([
        ...base,
        transform({ elementId: 'f9', kind: 'representation', latex: '1' }),
        speech('T2'),
      ]).codes,
    ).toEqual(['WB_REF_UNKNOWN']);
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
    const out = normalizeLectureBoard(input, {
      eligible: true,
      profile: 'g5.v16',
      logger: { debug() {}, info() {}, error() {}, warn: (message) => logs.push(message) },
    });
    return {
      out,
      logs,
      board: out.filter((a) => a.type.startsWith('wb_draw_')) as unknown as Record<
        string,
        unknown
      >[],
    };
  }

  it('N-REG-01: the k-th compare rows share the lower y; the regions are kept', () => {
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
    expect(board.map((f) => [f.region, f.y])).toEqual([
      ['compare_right', 120],
      ['compare_left', 120],
      ['compare_right', 210],
      ['compare_left', 210],
    ]);
  });

  it('a coordinate label is never moved by the comparison rows', () => {
    const { board } = run([
      speech('S0'),
      placed('wb_draw_text', 'compare_right', {
        content: '(1، 11)',
        x: 605,
        y: 135,
        width: 120,
        height: 40,
      }),
      placed('wb_draw_text', 'compare_left', {
        content: '(1، 6)',
        x: 155,
        y: 225,
        width: 120,
        height: 40,
      }),
      speech('S1'),
    ]);
    expect(board.map((f) => f.y)).toEqual([135, 225]);
  });

  it('a drawing is kept inside its region box; lines are spaced per region', () => {
    const { board } = run([
      speech('S0'),
      placed('wb_draw_latex', 'reference', { latex: 'y = mx + b', x: 60, y: 300 }),
      placed('wb_draw_latex', 'work', { latex: 'y = 3x + 8', x: 700, y: 40 }),
      placed('wb_draw_line', 'graph', { startX: 100, startY: 480, endX: 990, endY: 480 }),
      speech('S1'),
    ]);
    expect(board[0]).toMatchObject({ region: 'reference', y: 20, height: 80 });
    expect(board[1]).toMatchObject({ region: 'work', x: 80, y: 110 });
    expect(board[2]).toMatchObject({ region: 'graph', startX: 520, endX: 960 });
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

  it('without regions the spacing is exactly the default profile’s', () => {
    const input = [speech('S0'), latex('y = 1'), latex('y = 2'), speech('S1')];
    const strip = (actions: readonly Action[]) =>
      actions.map(({ id: _id, ...rest }) => rest as Record<string, unknown>);
    expect(strip(run(input).out)).toEqual(strip(normalizeLectureBoard(input, { eligible: true })));
  });
});
