import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { isBoardTex } from '@openmaic/generation';
import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine, type ActionExecutionOptions } from '@/lib/action/engine';
import type { Action } from '@/lib/types/action';

/**
 * Lecture whiteboard plan rev 4 §5.6 (W1): lecture-origin board Actions render only
 * from checked values and escaped text; the chat engine (no origin) renders as before.
 */
const mocks = vi.hoisted(() => ({
  addElement: vi.fn(),
  lectureAdd: vi.fn(),
  stageGet: vi.fn(() => ({ success: true, data: { id: 'wb-1', elements: [] } })),
  warn: vi.fn(),
  renderToString: vi.fn((latex: string) => {
    if (latex === 'THROW') throw new Error('katex failed on THROW');
    return '<span class="katex-display">rendered</span>';
  }),
}));

vi.mock('katex', () => ({ default: { renderToString: mocks.renderToString } }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: {
      get: mocks.stageGet,
      addElement: mocks.addElement,
    },
  }),
}));
vi.mock('@/lib/store/canvas', () => ({
  useCanvasStore: { getState: () => ({ whiteboardOpen: true }) },
}));
// W2 (§5.7): a lecture drawing lands on the lecture's own board, never on the Stage's.
vi.mock('@/lib/action/lecture-board', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/action/lecture-board')>()),
  isLectureBoardOpen: () => true,
  lectureBoardElements: () => [],
  addLectureBoardElement: mocks.lectureAdd,
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ pushSnapshot: vi.fn() }) },
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

const LECTURE: ActionExecutionOptions = { origin: 'lecture' };
const engine = () => new ActionEngine({ getState: vi.fn() } as unknown as StageStore);

/** The element this one Action added, or undefined when it was skipped. */
async function draw(action: Record<string, unknown>, options: ActionExecutionOptions = {}) {
  const sink = options.origin === 'lecture' ? mocks.lectureAdd : mocks.addElement;
  const before = sink.mock.calls.length;
  const execution = engine().execute({ id: 'a-1', ...action } as unknown as Action, options);
  await vi.advanceTimersByTimeAsync(1000);
  await execution;
  const calls = sink.mock.calls;
  return calls.length > before ? (calls.at(-1)![0] as Record<string, unknown>) : undefined;
}

const text = (content: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'wb_draw_text',
  content,
  x: 60,
  y: 40,
  ...extra,
});
const table = (data: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'wb_draw_table',
  x: 60,
  y: 200,
  width: 300,
  height: 120,
  data,
  ...extra,
});

describe('lecture-origin board rendering', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.addElement.mockClear();
    mocks.lectureAdd.mockClear();
    mocks.stageGet.mockClear();
    mocks.warn.mockClear();
    mocks.renderToString.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  test('escapes text, never reads it as TeX and wraps it with a checked size and colour', async () => {
    const element = await draw(
      text('<b>x</b> & "q" \'r\'', { fontSize: '28', color: 'red' }),
      LECTURE,
    );
    expect(element).toMatchObject({
      type: 'text',
      content:
        '<p style="font-size: 18px;">&#60;b&#62;x&#60;/b&#62; &#38; &#34;q&#34; &#39;r&#39;</p>',
      defaultColor: '#333333',
    });
    const tex = await draw(text('\\frac{1}{2}', { fontSize: 24, color: '#112233' }), LECTURE);
    expect(tex).toMatchObject({ type: 'text', defaultColor: '#112233' });
    expect(tex?.content).toBe('<p style="font-size: 24px;">\\frac{1}{2}</p>');
    expect(mocks.renderToString).not.toHaveBeenCalled();
    expect((await draw(text('x', { fontSize: 40 }), LECTURE))?.content).toContain('18px');
    expect(mocks.stageGet).not.toHaveBeenCalled(); // F-20: no Stage whiteboard is touched
    expect(mocks.addElement).not.toHaveBeenCalled();
  });

  test('skips text with a non-string content or a non-finite number, logging the code only', async () => {
    expect(await draw(text(42), LECTURE)).toBeUndefined();
    expect(await draw(text('x', { x: Number.NaN }), LECTURE)).toBeUndefined();
    expect(await draw(text('x', { width: Infinity }), LECTURE)).toBeUndefined();
    expect(mocks.warn.mock.calls).toEqual([
      ['WB_DRAW_INVALID'],
      ['WB_DRAW_INVALID'],
      ['WB_DRAW_INVALID'],
    ]);
  });

  test('pre-checks tables, escapes every cell and drops outline and theme', async () => {
    for (const bad of [[['a'], null], [['a', 'b'], ['c']], [['a'], [1]], 'rows', []]) {
      expect(await draw(table(bad), LECTURE)).toBeUndefined();
    }
    expect(await draw(table([['a']], { width: Number.NaN }), LECTURE)).toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledTimes(6);
    expect(mocks.warn.mock.calls.every(([code]) => code === 'WB_TABLE_INVALID')).toBe(true);
    const element = await draw(
      table(
        [
          ['س', '<i>'],
          ['1', 'a&b'],
        ],
        { outline: { width: 9 }, theme: { color: '#f00' } },
      ),
      LECTURE,
    );
    expect(element?.data).toMatchObject([
      [{ text: 'س' }, { text: '&#60;i&#62;' }],
      [{ text: '1' }, { text: 'a&#38;b' }],
    ]);
    expect(element).toMatchObject({ outline: { width: 2, style: 'solid', color: '#eeece1' } });
    expect(element?.theme).toBeUndefined();
  });

  test('falls back to defaults for latex, line and point values; non-finite numbers skip', async () => {
    expect(
      await draw({ type: 'wb_draw_latex', latex: 'x', x: 1, y: 2, color: 'blue' }, LECTURE),
    ).toMatchObject({
      color: '#000000',
    });
    expect(
      await draw({ type: 'wb_draw_latex', latex: 'x', x: Number.NaN, y: 2 }, LECTURE),
    ).toBeUndefined();
    const line = { type: 'wb_draw_line', startX: 10, startY: 10, endX: 90, endY: 10 };
    expect(
      await draw({ ...line, style: 'dotted', points: ['x', 'y'], color: '#12' }, LECTURE),
    ).toMatchObject({ style: 'solid', points: ['', ''], color: '#333333' });
    expect(await draw({ ...line, style: 'dashed', points: ['', 'arrow'] }, LECTURE)).toMatchObject({
      style: 'dashed',
      points: ['', 'arrow'],
    });
    expect(await draw({ ...line, endY: Number.NaN }, LECTURE)).toBeUndefined();
    const point = { type: 'wb_draw_shape', shape: 'circle', x: 5, y: 5, width: 10, height: 10 };
    expect(await draw({ ...point, fillColor: 'javascript:x' }, LECTURE)).toMatchObject({
      fill: '#5b9bd5',
    });
    expect(await draw({ ...point, height: Number.NaN }, LECTURE)).toBeUndefined();
  });

  test('logs a failed lecture formula by its code, never its TeX', async () => {
    await draw({ type: 'wb_draw_latex', latex: 'THROW', x: 1, y: 2 }, LECTURE);
    expect(mocks.warn.mock.calls).toEqual([['WB_LATEX_RENDER_FAILED']]);
  });

  test('GTP DG4-L5 (W2-3): animated lecture play writes the formation frames, the last one final', async () => {
    mocks.renderToString.mockImplementation((latex: string) => `<k>${latex}</k>`);
    const formula = {
      type: 'wb_draw_latex',
      latex: 'y = 3(0) + 8 = 8',
      x: 60,
      y: 40,
      formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
    };
    const animated = await draw(formula, { origin: 'lecture', formation: 'animate' });
    expect(animated?.html).toBe('<k>y = 3(0) + 8 = 8</k>');
    expect(animated?.formation).toEqual({
      frames: ['<k>y =</k>', '<k>y = 3(0) + 8</k>', '<k>y = 3(0) + 8 = 8</k>'],
      partMs: 700,
    });
    // A silent replay, a flush (lecture without `animate`) and the chat engine: final at once.
    const silent = await draw(formula, { origin: 'lecture', silent: true });
    expect(silent).not.toHaveProperty('formation');
    expect(silent).toEqual({ ...animated, formation: undefined, id: silent?.id });
    expect(await draw(formula, { formation: 'animate' })).not.toHaveProperty('formation');
    // A formation that is not checked (one part) is never animated.
    const single = { ...formula, formation: { parts: ['y = 3(0) + 8 = 8'] } };
    expect(await draw(single, { origin: 'lecture', formation: 'animate' })).not.toHaveProperty(
      'formation',
    );
    mocks.renderToString.mockImplementation((latex: string) => {
      if (latex === 'THROW') throw new Error('katex failed on THROW');
      return '<span class="katex-display">rendered</span>';
    });
  });

  test('GTP DG4-L5 (W2-3): text frames are escaped like the final line', async () => {
    const line = text('a<b: (0، 8)', {
      fontSize: 24,
      formation: { parts: ['a<b:', '(0، 8)'], partMs: 700 },
    });
    const element = await draw(line, { origin: 'lecture', formation: 'animate' });
    expect(element?.content).toBe('<p style="font-size: 24px;">a&#60;b: (0، 8)</p>');
    expect(element?.formation).toEqual({
      frames: [
        '<p style="font-size: 24px;">a&#60;b:</p>',
        '<p style="font-size: 24px;">a&#60;b: (0، 8)</p>',
      ],
      partMs: 700,
    });
    expect(await draw(line, LECTURE)).not.toHaveProperty('formation');
  });

  test('keeps the chat renderer unchanged when no origin is set', async () => {
    expect((await draw(text('<b>x</b>')))?.content).toBe('<b>x</b>');
    expect((await draw(text('plain', { color: 'red' })))?.defaultColor).toBe('red');
    expect(await draw(text('\\frac{1}{2}'))).toMatchObject({
      type: 'latex',
      latex: '\\frac{1}{2}',
    });
    const element = await draw(table([['<i>']], { theme: { color: '#f00' } }));
    expect(element?.data).toMatchObject([[{ text: '<i>' }]]);
    expect(element?.theme).toMatchObject({ color: '#f00' });
    await draw({ type: 'wb_draw_latex', latex: 'THROW', x: 1, y: 2 });
    expect(mocks.warn.mock.calls[0]?.[0]).toBe('Failed to render latex "THROW":');
  });
});

describe('the §5.5 TeX grammar on the real KaTeX', () => {
  const SAMPLES = [
    'y = 3x + 8',
    'y = \\frac{3}{4}x + 2',
    'm = \\frac{y_2 - y_1}{x_2 - x_1}',
    'x^{2} + 2x + 1 = 0',
    '10^2 = 100',
    '\\sqrt{16} = 4',
    '5 \\times 3 = 15',
    '12 \\div 4 = 3',
    '2 \\cdot 3 \\pm 1',
    'a \\le b, c \\ge d, x \\ne 0',
    '\\pi \\approx 3.14',
    'A \\rightarrow B',
    '90^\\circ',
    '50\\%',
    '5 \\mathrm{cm}',
    '(2, 5) [0, 1] {a}',
    'a < b',
    'H_2O',
    // W4: physics and chemistry.
    '2\\mathrm{H}_2 + \\mathrm{O}_2 \\rightarrow 2\\mathrm{H}_2\\mathrm{O}',
    'N_2 + 3H_2 \\rightleftharpoons 2NH_3',
    '\\mathrm{Na}^{+} + \\mathrm{Cl}^{-}',
    '\\mathrm{SO}_4^{2-}',
    '\\Delta v = a \\Delta t',
    'g = 9.8 \\mathrm{m}/\\mathrm{s}^{2}',
    'v = f\\lambda, \\rho = \\frac{m}{V}',
    'R = 5 \\Omega, \\theta = 30^\\circ',
  ];

  test('every grammar sample passes the guard and renders with the board options, no error node', async () => {
    const katex = (await vi.importActual<typeof import('katex')>('katex')).default;
    for (const sample of SAMPLES) {
      expect(isBoardTex(sample), sample).toBe(true);
      const html = katex.renderToString(sample, {
        throwOnError: false,
        displayMode: true,
        output: 'html',
      });
      expect(html, sample).not.toContain('katex-error');
    }
  });
});
