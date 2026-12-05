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
