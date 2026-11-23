import { describe, expect, it } from 'vitest';

import { validateAction, type Action, type PPTElement } from '@openmaic/dsl';
import type { AICallFn, SceneActionsFallback } from '@openmaic/generation';
import {
  checkLectureBoardPhase,
  generateSceneActions,
  isBoardTex,
  normalizeLectureBoard,
} from '@openmaic/generation';
import { slideOutline } from './scene-fixtures.js';

/** Lecture whiteboard plan rev 4 §5.4–§5.5 (W1): the board guard. */

let n = 0;
const speech = (text: string): Action => ({ id: `s${++n}`, type: 'speech', text });
const text = (content: unknown, extra: Record<string, unknown> = {}): Action =>
  ({ id: `model_${++n}`, type: 'wb_draw_text', content, x: 60, y: 40, ...extra }) as Action;
const latex = (tex: string): Action =>
  ({ id: `model_${++n}`, type: 'wb_draw_latex', latex: tex, x: 60, y: 120 }) as Action;
const control = (type: 'wb_open' | 'wb_clear' | 'wb_close'): Action =>
  ({ id: `model_${++n}`, type }) as Action;
const cue = (type: 'spotlight' | 'laser' | 'play_video', elementId = 'rule'): Action =>
  ({ id: `cue${++n}`, type, elementId }) as Action;
const step = (...drawings: Action[]): Action[] => [...drawings, speech('the step in words')];

const eligible = (actions: Action[]) => normalizeLectureBoard(actions, { eligible: true });
const types = (actions: readonly Action[]) => actions.map((action) => action.type);
const board = (actions: readonly Action[]) => actions.filter((a) => a.type.startsWith('wb_'));

describe('normalizeLectureBoard', () => {
  it('builds one valid phase with fresh ids and wb_<n> element ids', () => {
    const intro = speech('intro');
    const input = [cue('spotlight'), intro, ...step(text('ص = 3س + 8'), latex('y = 3x + 8'))];
    const out = eligible(input);
    expect(types(out)).toEqual([
      'spotlight',
      'speech',
      'wb_open',
      'wb_draw_text',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(checkLectureBoardPhase(out)).toEqual([]);
    for (const action of out) expect(validateAction(action as never).valid).toBe(true);
    for (const action of board(out)) expect(action.id).toMatch(/^action_[\w-]{8}$/);
    expect(board(out).map((a) => (a as { elementId?: string }).elementId)).toEqual([
      undefined,
      'wb_1',
      'wb_2',
      undefined,
      undefined,
    ]);
    expect(out[3]).toMatchObject({ content: 'ص = 3س + 8', width: 400, height: 100, fontSize: 24 });
  });

  it('moves a line written under another one at least 80 lower, never a line beside it', () => {
    const at = (y: number, x = 60): Action =>
      ({ id: `model_${++n}`, type: 'wb_draw_latex', latex: 'y = mx + b', x, y }) as Action;
    const out = eligible([
      speech('intro'),
      ...step(at(110), at(170), at(230)),
      ...step(at(170, 600)),
    ]);
    const ys = board(out)
      .filter((action) => action.type === 'wb_draw_latex')
      .map((action) => (action as unknown as { y: number }).y);
    expect(ys).toEqual([110, 190, 270, 170]);
    expect(checkLectureBoardPhase(out)).toEqual([]);
  });

  it('moves an arrow drawn on top of an axis just beside it, and leaves other lines alone', () => {
    const line = (startX: number, startY: number, endX: number, endY: number): Action =>
      ({ id: `model_${++n}`, type: 'wb_draw_line', startX, startY, endX, endY }) as Action;
    const out = eligible([
      speech('intro'),
      ...step(line(680, 100, 680, 520), line(540, 330, 900, 330)), // the two axes
      ...step(line(680, 430, 680, 290), line(680, 290, 727, 290)), // rise on the y-axis, run
      ...step(line(600, 330, 640, 330), line(655, 505, 760, 190)), // run on the x-axis, slanted
    ]);
    const ends = board(out)
      .filter((action) => action.type === 'wb_draw_line')
      .map((a) => {
        const l = a as unknown as { startX: number; startY: number; endX: number; endY: number };
        return [l.startX, l.startY, l.endX, l.endY];
      });
    expect(ends).toEqual([
      [680, 100, 680, 520],
      [540, 330, 900, 330],
      [690, 430, 690, 290],
      [680, 290, 727, 290],
      [600, 320, 640, 320],
      [655, 505, 760, 190],
    ]);
  });

  it('replaces model controls, keeps speech after a mid-list wb_close and closes after the last step', () => {
    const unowned = speech('after a model close');
    const input = [
      control('wb_open'),
      ...step(text('one')),
      control('wb_close'),
      unowned,
      ...step(text('two')),
    ];
    const out = eligible(input);
    expect(types(out)).toEqual([
      'wb_open',
      'wb_draw_text',
      'speech',
      'speech',
      'wb_draw_text',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(out[3]).toBe(unowned);
    expect(out.some((action) => action.id.startsWith('model_'))).toBe(false);
  });

  it('removes a step without speech and a step of five drawings', () => {
    const silent = eligible([speech('intro'), text('a'), cue('spotlight'), speech('cue line')]);
    expect(types(silent)).toEqual(['speech', 'spotlight', 'speech']);
    const five = eligible([...step(...Array.from({ length: 5 }, () => text('x')))]);
    expect(five).toEqual([]);
  });

  it('removes the whole step of a rejected drawing, with its speech', () => {
    const cases: unknown[] = [
      'a &amp; b',
      '<b>bold</b>',
      'see https://x.test',
      'x^{2}',
      '\\frac',
      '$5$',
      'tab\there',
      '﴿ ﴾',
      'the worked_example step',
      '',
      'x'.repeat(121),
      42,
    ];
    for (const content of cases) {
      const out = eligible([speech('intro'), ...step(text(content))]);
      expect(types(out), String(content)).toEqual(['speech']);
    }
    expect(types(eligible(step(text('a < b'))))).toContain('wb_draw_text');
  });

  it('normalizes optional fields: a string fontSize, a bad colour, a box outside the zone', () => {
    const out = eligible(
      step(text('x', { fontSize: '28', color: 'red', x: 990, y: -5, width: 2000, height: 50 })),
    );
    expect(out[1]).toMatchObject({ fontSize: 24, x: 20, y: 20, width: 960, height: 50 });
    expect(out[1]).not.toHaveProperty('color');
    expect(eligible(step(text('x', { x: Number.NaN })))).toEqual([]);
    expect(eligible(step(text('x', { fontSize: 30, color: '#112233' })))[1]).toMatchObject({
      fontSize: 30,
      color: '#112233',
    });
  });

  it('checks tables: a null row, unequal rows, too many rows; outline and theme dropped', () => {
    const table = (data: unknown, extra: Record<string, unknown> = {}) =>
      ({
        id: `t${++n}`,
        type: 'wb_draw_table',
        x: 60,
        y: 200,
        width: 300,
        data,
        ...extra,
      }) as Action;
    expect(eligible(step(table([['س', 'ص'], null])))).toEqual([]);
    expect(eligible(step(table([['a', 'b'], ['c']])))).toEqual([]);
    expect(eligible(step(table(Array.from({ length: 7 }, () => ['1']))))).toEqual([]);
    expect(eligible(step(table([['a&b'], ['1']])))).toEqual([]);
    const out = eligible(
      step(
        table(
          [
            ['س', 'ص'],
            ['0', '8'],
            ['1', ''],
          ],
          { outline: { width: 9 }, theme: {} },
        ),
      ),
    );
    expect(out[1]).toMatchObject({
      height: 108,
      data: [
        ['س', 'ص'],
        ['0', '8'],
        ['1', ''],
      ],
    });
    expect(out[1]).not.toHaveProperty('outline');
    expect(out[1]).not.toHaveProperty('theme');
    expect(validateAction(out[1] as never).valid).toBe(true);
  });

  it('keeps a line and a point marker, defaulting bad line fields; other shapes go', () => {
    const line = {
      id: 'l',
      type: 'wb_draw_line',
      startX: -10,
      startY: 480,
      endX: 1200,
      endY: 480,
      width: 9,
      style: 'dotted',
      points: ['arrow', 'circle'],
      color: '#ABCDEF',
    } as unknown as Action;
    const point = (shape: string, size: number, height = size) =>
      ({ id: 'p', type: 'wb_draw_shape', shape, x: 196, y: 396, width: size, height }) as Action;
    const out = eligible(step(line, point('circle', 10)));
    expect(out[1]).toMatchObject({ startX: 20, endX: 980, width: 4, style: 'solid' });
    expect(out[1]).toMatchObject({ points: ['', ''], color: '#ABCDEF' });
    expect(out[2]).toMatchObject({ shape: 'circle', width: 10, height: 10 });
    for (const bad of [point('rectangle', 10), point('circle', 30), point('circle', 10, 12)]) {
      expect(eligible(step(bad))).toEqual([]);
    }
  });

  it('removes chart, code, edit-code and delete verbs with their step', () => {
    for (const type of ['wb_draw_chart', 'wb_draw_code', 'wb_edit_code', 'wb_delete']) {
      const out = eligible([
        ...step({ id: 'v', type, elementId: 'e' } as Action),
        ...step(text('ok')),
      ]);
      expect(types(out)).toEqual(['wb_open', 'wb_draw_text', 'speech', 'wb_clear', 'wb_close']);
    }
  });

  it('rejects Arabic-letter TeX and double scripts', () => {
    for (const tex of ['ص = 3س + 8', 'x_2_3', 'x^2^3']) {
      expect(eligible(step(latex(tex))), tex).toEqual([]);
    }
  });

  it('ends the phase at the first cue: later steps go, the close precedes the cue and the discussion stays last', () => {
    const discussion = { id: 'd', type: 'discussion', topic: 't' } as Action;
    const input = [...step(text('one')), cue('laser'), ...step(text('two')), discussion];
    const out = eligible(input);
    expect(types(out)).toEqual([
      'wb_open',
      'wb_draw_text',
      'speech',
      'wb_clear',
      'wb_close',
      'laser',
      'discussion',
    ]);
  });

  it('removes a phase after a play_video', () => {
    const out = eligible([cue('play_video', 'video_1'), speech('after'), ...step(text('a'))]);
    expect(types(out)).toEqual(['play_video', 'speech']);
  });

  it('caps a phase at 6 steps and 12 drawings', () => {
    const seven = eligible(Array.from({ length: 7 }, () => step(text('x'))).flat());
    expect(board(seven).filter((a) => a.type === 'wb_draw_text')).toHaveLength(6);
    const drawings = (count: number) => Array.from({ length: count }, () => text('x'));
    const out = eligible([
      ...step(...drawings(4)),
      ...step(...drawings(4)),
      ...step(...drawings(4)),
      ...step(text('x')),
    ]);
    expect(board(out).filter((a) => a.type === 'wb_draw_text')).toHaveLength(12);
    const over = eligible([
      ...step(...drawings(4)),
      ...step(...drawings(4)),
      ...step(...drawings(3)),
      ...step(...drawings(2)),
      ...step(text('x')),
    ]);
    expect(board(over).filter((a) => a.type === 'wb_draw_text')).toHaveLength(11);
    expect(checkLectureBoardPhase(over)).toEqual([]);
  });

  it('removes every board Action and step speech on an ineligible slide; the intro stays', () => {
    const intro = speech('intro');
    const kept = speech('after a model open');
    const out = normalizeLectureBoard([intro, control('wb_open'), kept, ...step(text('a'))], {
      eligible: false,
    });
    expect(out).toEqual([intro, kept]);
  });
});

describe('checkLectureBoardPhase', () => {
  const phase = () => eligible([speech('intro'), ...step(text('a'))]);

  it('accepts no board and a guarded phase', () => {
    expect(checkLectureBoardPhase([speech('only')])).toEqual([]);
    expect(checkLectureBoardPhase(phase())).toEqual([]);
  });

  it('flags a cue inside, a missing clear, a second open, a stray verb and a shared id', () => {
    const inside = phase();
    inside.splice(3, 0, cue('spotlight'));
    expect(checkLectureBoardPhase(inside)).toContain('WB_PHASE_FOREIGN_ACTION');
    const noClear = phase().filter((action) => action.type !== 'wb_clear');
    expect(checkLectureBoardPhase(noClear)).toContain('WB_PHASE_CLEAR');
    const stray = [...phase(), text('late')];
    expect(checkLectureBoardPhase(stray)).toContain('WB_PHASE_BOUNDS');
    const shared = phase();
    shared[0] = { ...shared[0]!, id: shared[1]!.id };
    expect(checkLectureBoardPhase(shared)).toContain('WB_PHASE_ID');
    const afterVideo = [cue('play_video'), ...phase()];
    expect(checkLectureBoardPhase(afterVideo)).toContain('WB_PHASE_AFTER_VIDEO');
  });
});

describe('isBoardTex (§5.5 grammar)', () => {
  // Every grammar sample is also rendered through KaTeX in
  // tests/action/lecture-board-render.test.ts (package tests may not import katex).
  it('accepts the grammar', () => {
    for (const tex of ['y = \\frac{3}{4}x + 2', 'x^{10} + 90^\\circ', '\\sqrt{16} = 4']) {
      expect(isBoardTex(tex), tex).toBe(true);
    }
  });

  it('accepts the physics and chemistry formulas of W4', () => {
    for (const tex of [
      '2\\mathrm{H}_2 + \\mathrm{O}_2 \\rightarrow 2\\mathrm{H}_2\\mathrm{O}',
      'N_2 + 3H_2 \\rightleftharpoons 2NH_3',
      '\\mathrm{SO}_4^{2-}',
      '\\Delta v = a \\Delta t',
      'g = 9.8 \\mathrm{m}/\\mathrm{s}^{2}',
      'v = f\\lambda',
      'R = 5 \\Omega',
    ]) {
      expect(isBoardTex(tex), tex).toBe(true);
    }
    // A charge needs braces; a unit is never one \mathrm with a slash.
    for (const tex of ['\\mathrm{Na}^+', '\\mathrm{m/s}', '\\gamma']) {
      expect(isBoardTex(tex), tex).toBe(false);
    }
  });

  it('rejects everything outside the grammar', () => {
    for (const tex of [
      '',
      'x'.repeat(161),
      '\\text{a}',
      '\\left( x \\right)',
      'a \\\\ b',
      'a & b',
      '$x$',
      '#1',
      'a~b',
      '50%',
      '\\sqrt[3]{8}',
      '\\frac{1}',
      'x^10',
      'a < b > c',
      'a \\over b',
      '\\href{x}{y}',
      '\\mathrm{c m}',
      'س + 1',
      '(a',
      'a)',
    ]) {
      expect(isBoardTex(tex), tex).toBe(false);
    }
  });
});

describe('generateSceneActions with boardTeaching', () => {
  const CONTENT = {
    elements: [
      { id: 'rule', type: 'text', content: '<p>ص = 3س + 8</p>' },
    ] as unknown as PPTElement[],
    background: { type: 'solid' as const, color: '#fff' },
  };
  const reply =
    (items: unknown[]): AICallFn =>
    async () =>
      JSON.stringify(items);
  const draw = {
    type: 'action',
    name: 'wb_draw_text',
    params: { content: 'x = 0', x: 60, y: 40 },
    action_id: 'model_id',
  };

  it('guards an eligible slide and never keeps the model id of a board Action', async () => {
    const out = await generateSceneActions(
      { ...slideOutline(), contentRole: 'worked_example' },
      CONTENT,
      reply([{ type: 'text', content: 'intro' }, draw, { type: 'text', content: 'the step' }]),
      { boardTeaching: true },
    );
    expect(types(out)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_text',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(out.map((action) => action.id)).not.toContain('model_id');
  });

  it('falls back to the defaults when no speech is left', async () => {
    const fallbacks: SceneActionsFallback[] = [];
    const out = await generateSceneActions(
      { ...slideOutline(), contentRole: 'explanation' },
      CONTENT,
      reply([draw, { type: 'action', name: 'spotlight', params: { elementId: 'rule' } }]),
      { boardTeaching: true, onFallback: (info) => fallbacks.push(info) },
    );
    expect(fallbacks).toEqual([{ code: 'invalid-model-output' }]);
    expect(board(out)).toEqual([]);
    expect(out.some((action) => action.type === 'speech')).toBe(true);
  });

  it('leaves the output untouched without the option', async () => {
    const out = await generateSceneActions(
      { ...slideOutline(), contentRole: 'explanation' },
      CONTENT,
      reply([draw, { type: 'text', content: 'the step' }]),
      {},
    );
    expect(types(out)).toEqual(['wb_draw_text', 'speech']);
    expect(out[0]!.id).toBe('model_id');
  });
});
