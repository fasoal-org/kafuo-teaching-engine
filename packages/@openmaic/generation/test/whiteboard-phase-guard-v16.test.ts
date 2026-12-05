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
