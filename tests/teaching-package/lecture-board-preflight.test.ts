/**
 * The render pre-flight of a stored lecture board: the dry replay, the validity conditions
 * of the play-time executors, and the test render of every formula. Each code of the table
 * has a board that raises it and a board that does not. The parity of the executor
 * conditions with the real executors is `tests/action/lecture-board-preflight-parity.test.ts`.
 */
import katex from 'katex';
import { describe, expect, it, vi } from 'vitest';

import { boardStateAt, BOARD_BASE } from '@openmaic/dsl';

import {
  BOARD_PREFLIGHT_CODES,
  boardFormulaRenderFails,
  boardPreflightOf,
  boardPreflightRefusals,
  WB_LATEX_RENDER_FAILED,
  WB_PREFLIGHT_DRAWING_INVALID,
  WB_PREFLIGHT_NON_FINITE,
  WB_PREFLIGHT_REFER_MISSING,
  WB_PREFLIGHT_REPLAY_FAILED,
  WB_PREFLIGHT_TARGET_KIND,
  WB_PREFLIGHT_TARGET_MISSING,
} from '@/lib/server/teaching-package/lecture-board-preflight';

type Action = Record<string, unknown>;

const formula = (id: string, latex: unknown, y = 40, extra: Action = {}): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_latex',
  elementId: id,
  groupId: 'wbg_1',
  latex,
  x: 60,
  y,
  width: 400,
  height: 80,
  ...extra,
});
const text = (id: string, content: unknown, y = 40, extra: Action = {}): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_text',
  elementId: id,
  groupId: 'wbg_1',
  content,
  x: 60,
  y,
  ...extra,
});
const line = (id: string, extra: Action = {}): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_line',
  elementId: id,
  groupId: 'wbg_1',
  startX: 100,
  startY: 300,
  endX: 300,
  endY: 300,
  ...extra,
});
const say = (id: string): Action => ({ id, type: 'speech', text: 'شرح' });
const board = (...actions: Action[]): Action[] => [
  { id: 'open', type: 'wb_open' },
  ...actions,
  { id: 'clear', type: 'wb_clear' },
  { id: 'close', type: 'wb_close' },
];

describe('boardPreflightOf', () => {
  it('a board that replays cleanly gives no finding', () => {
    expect(
      boardPreflightOf(
        board(
          formula('wb_1', 'y = 2x + 1'),
          text('wb_2', 'نعوض', 140),
          say('s1'),
          { id: 't', type: 'wb_transform', elementId: 'wb_1', kind: 'equivalence', latex: 'y = 5' },
          { id: 'r', type: 'wb_refer', elementIds: ['wb_1', 'wb_2'] },
          say('s2'),
          { id: 'd', type: 'wb_delete', elementId: 'wb_2' },
          say('s3'),
        ),
      ),
    ).toEqual([]);
  });

  it('the stored shape is a code and ids, and nothing else', () => {
    const findings = boardPreflightOf(
      board(formula('wb_1', 'y = 5'), { id: 'd', type: 'wb_delete', elementId: 'wb_9' }, say('s1')),
    );
    expect(findings).toEqual([{ code: WB_PREFLIGHT_TARGET_MISSING, elementIds: ['wb_9'] }]);
    expect(Object.keys(findings[0]!).sort()).toEqual(['code', 'elementIds']);
  });

  describe('step 2: the validity conditions of the executors', () => {
    it.each([
      ['a text with no content', text('wb_2', '')],
      ['a text whose content is no string', text('wb_2', 7)],
      ['a text with a place that is not a number', text('wb_2', 'نص', 40, { x: 'left' })],
      ['a text with a width that is not finite', text('wb_2', 'نص', 40, { width: Number.NaN })],
      ['a formula that is no string', formula('wb_2', null)],
      [
        'a marker with no size',
        { id: 'm', type: 'wb_draw_shape', elementId: 'wb_2', shape: 'circle', x: 10, y: 10 },
      ],
      [
        'a table whose rows differ in width',
        {
          id: 'g',
          type: 'wb_draw_table',
          elementId: 'wb_2',
          data: [['a', 'b'], ['c']],
          x: 60,
          y: 300,
          width: 200,
          height: 80,
        },
      ],
      [
        'a table with a cell that is no string',
        {
          id: 'g',
          type: 'wb_draw_table',
          elementId: 'wb_2',
          data: [['a', 2]],
          x: 60,
          y: 300,
          width: 200,
          height: 80,
        },
      ],
      [
        'a table with no column',
        {
          id: 'g',
          type: 'wb_draw_table',
          elementId: 'wb_2',
          data: [[]],
          x: 60,
          y: 300,
          width: 200,
          height: 80,
        },
      ],
      ['a line with an end that is not finite', line('wb_2', { endX: Number.POSITIVE_INFINITY })],
      ['a connector from a drawing to itself', line('wb_2', { from: 'wb_1', to: 'wb_1' })],
      [
        'a connector with a relation outside the vocabulary',
        line('wb_2', { from: 'wb_1', to: 'wb_3', relation: 'magic' }),
      ],
      [
        'a connector to a drawing that is not on the board',
        line('wb_2', { from: 'wb_1', to: 'wb_8' }),
      ],
    ])('%s is a drawing an executor would skip', (_name, drawing) => {
      expect(
        boardPreflightOf(
          board(formula('wb_1', 'a'), formula('wb_3', 'b', 140), drawing as Action, say('s1')),
        ),
      ).toEqual([{ code: WB_PREFLIGHT_DRAWING_INVALID, elementIds: ['wb_2'] }]);
    });

    it('a valid connector, a valid table and a valid marker are drawn', () => {
      expect(
        boardPreflightOf(
          board(
            formula('wb_1', 'a'),
            formula('wb_2', 'b', 140),
            line('wb_3', { from: 'wb_1', to: 'wb_2', relation: 'causal', label: 'ينتج' }),
            {
              id: 'g',
              type: 'wb_draw_table',
              elementId: 'wb_4',
              data: [['س', 'ص']],
              x: 500,
              y: 300,
              width: 200,
              height: 40,
            },
            {
              id: 'm',
              type: 'wb_draw_shape',
              elementId: 'wb_5',
              shape: 'circle',
              x: 600,
              y: 100,
              width: 10,
              height: 10,
            },
            say('s1'),
            // The label a connector owns is an element of the board too.
            { id: 'd', type: 'wb_delete', elementId: 'wb_3_label' },
            say('s2'),
          ),
        ),
      ).toEqual([]);
    });

    it('a transform or a delete whose target is not on the board at that position', () => {
      const findings = boardPreflightOf(
        board(
          formula('wb_1', 'y = 5'),
          say('s1'),
          // Never drawn.
          { id: 't1', type: 'wb_transform', elementId: 'wb_7', kind: 'geometric', dx: 5 },
          // Erased, then named again.
          { id: 'd1', type: 'wb_delete', elementId: 'wb_1' },
          { id: 'd2', type: 'wb_delete', elementId: 'wb_1' },
          // Drawn later.
          {
            id: 't2',
            type: 'wb_transform',
            elementId: 'wb_2',
            kind: 'equivalence',
            latex: 'y = 6',
          },
          formula('wb_2', 'y = 6', 140),
          say('s2'),
        ),
      );
      expect(findings).toEqual([
        { code: WB_PREFLIGHT_TARGET_MISSING, elementIds: ['wb_1', 'wb_2', 'wb_7'] },
      ]);
    });

    it('a drawing an executor skips is not on the board for what names it later', () => {
      expect(
        boardPreflightOf(
          board(
            text('wb_1', ''),
            say('s1'),
            {
              id: 't',
              type: 'wb_transform',
              elementId: 'wb_1',
              kind: 'representation',
              content: 'نص',
            },
            say('s2'),
          ),
        ),
      ).toEqual([
        { code: WB_PREFLIGHT_DRAWING_INVALID, elementIds: ['wb_1'] },
        { code: WB_PREFLIGHT_TARGET_MISSING, elementIds: ['wb_1'] },
      ]);
    });

    it('a connector goes with the drawing it is bound to, and its label with it', () => {
      expect(
        boardPreflightOf(
          board(
            formula('wb_1', 'a'),
            formula('wb_2', 'b', 140),
            line('wb_3', { from: 'wb_1', to: 'wb_2', label: 'ينتج' }),
            say('s1'),
            { id: 'd', type: 'wb_delete', elementId: 'wb_1' },
            { id: 'r', type: 'wb_refer', elementIds: ['wb_2', 'wb_3'] },
            { id: 'd2', type: 'wb_delete', elementId: 'wb_3_label' },
            say('s2'),
          ),
        ),
      ).toEqual([
        { code: WB_PREFLIGHT_TARGET_MISSING, elementIds: ['wb_3_label'] },
        { code: WB_PREFLIGHT_REFER_MISSING, elementIds: ['wb_3'] },
      ]);
    });

    it('a transform whose result does not fit its target', () => {
      const findings = boardPreflightOf(
        board(
          formula('wb_1', 'y = 5'),
          text('wb_2', 'نص', 140),
          line('wb_3'),
          say('s1'),
          // A text result on a formula, a formula result on a text, a move that is no number.
          {
            id: 't1',
            type: 'wb_transform',
            elementId: 'wb_1',
            kind: 'representation',
            content: 'نص',
          },
          {
            id: 't2',
            type: 'wb_transform',
            elementId: 'wb_2',
            kind: 'equivalence',
            latex: 'y = 6',
          },
          { id: 't3', type: 'wb_transform', elementId: 'wb_3', kind: 'geometric', dx: Number.NaN },
          say('s2'),
        ),
      );
      expect(findings).toEqual([
        { code: WB_PREFLIGHT_TARGET_KIND, elementIds: ['wb_1', 'wb_2', 'wb_3'] },
      ]);
    });

    it('a reference that names a drawing that is not on the board at that position', () => {
      const findings = boardPreflightOf(
        board(
          formula('wb_1', 'y = 5'),
          { id: 'r1', type: 'wb_refer', elementIds: ['wb_1', 'wb_2', 'wb_9', 'graph'] },
          say('s1'),
          formula('wb_2', 'y = 6', 140),
          { id: 'r2', type: 'wb_refer', elementIds: ['wb_2'] },
          say('s2'),
        ),
      );
      expect(findings).toEqual([
        { code: WB_PREFLIGHT_REFER_MISSING, elementIds: ['graph', 'wb_2', 'wb_9'] },
      ]);
    });

    it('a reference with no usable list is a finding with no id', () => {
      expect(
        boardPreflightOf(
          board(formula('wb_1', 'y = 5'), { id: 'r', type: 'wb_refer', elementIds: [] }, say('s1')),
        ),
      ).toEqual([{ code: WB_PREFLIGHT_REFER_MISSING, elementIds: [] }]);
    });
  });

  describe('step 3: the test render of every formula', () => {
    it('a formula KaTeX cannot parse shows error markup under the player’s options: found', () => {
      expect(boardFormulaRenderFails('\\frac{1}{')).toBe(true);
      expect(
        boardPreflightOf(
          board(formula('wb_1', 'y = 5'), formula('wb_2', '\\frac{1}{', 140), say('s1')),
        ),
      ).toEqual([{ code: WB_LATEX_RENDER_FAILED, elementIds: ['wb_2'] }]);
    });

    it('a command the player would only colour, where the strict render throws: found', () => {
      expect(boardFormulaRenderFails('x = \\notacommand{2}')).toBe(true);
    });

    it('a formula that is incomplete but renders is not a render failure', () => {
      // A trailing operator is the checker's WB_TEX_INCOMPLETE, a different defect.
      expect(boardFormulaRenderFails('y = 2x +')).toBe(false);
      expect(boardPreflightOf(board(formula('wb_1', 'y = 2x +'), say('s1')))).toEqual([]);
    });

    it('Arabic in a formula renders for the player, so it is no finding', () => {
      expect(boardFormulaRenderFails('\\text{الميل} = 2')).toBe(false);
    });

    it('the test render writes nothing to the console: logs carry codes only, never board characters', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        // Arabic in text mode and in math mode, a formula that does not parse, and a
        // command the player only colours: the same answers as before, in silence.
        expect(boardFormulaRenderFails('\\text{الميل} = 2 \\text{سم}')).toBe(false);
        expect(boardFormulaRenderFails('س = 2')).toBe(false);
        expect(boardFormulaRenderFails('\\frac{1}{')).toBe(true);
        expect(boardFormulaRenderFails('x = \\notacommand{2}')).toBe(true);
        expect(
          boardPreflightOf(
            board(
              formula('wb_1', '\\text{الميل} = 2'),
              formula('wb_2', 'م = \\frac{ص}{س}', 140),
              say('s1'),
              {
                id: 't',
                type: 'wb_transform',
                elementId: 'wb_1',
                kind: 'equivalence',
                latex: '\\text{الميل} = \\text{اثنان}',
              },
              say('s2'),
            ),
          ),
        ).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
        error.mockRestore();
      }
    });

    it('the console is open again after a test render, also after one that throws', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        boardFormulaRenderFails('\\text{سم}');
        boardFormulaRenderFails('\\frac{1}{');
        console.warn('after');
        expect(warn.mock.calls).toEqual([['after']]);
      } finally {
        warn.mockRestore();
      }
    });

    it('the silent render gives the player’s own markup, and throws where the player’s options throw', () => {
      // The player's options (`lib/action/engine.ts`), and the same with nothing reported.
      const player = { displayMode: true, output: 'html' } as const;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        for (const latex of [
          'y = 2x + 1',
          '\\text{الميل} = 2 \\text{سم}',
          'س = 2',
          'x = \\notacommand{2}',
          '\\frac{1}{',
        ]) {
          expect(
            katex.renderToString(latex, { ...player, strict: 'ignore', throwOnError: false }),
          ).toBe(katex.renderToString(latex, { ...player, throwOnError: false }));
          const throws = (options: object): boolean => {
            try {
              katex.renderToString(latex, { ...player, ...options, throwOnError: true });
              return false;
            } catch {
              return true;
            }
          };
          expect([latex, throws({ strict: 'ignore' })]).toEqual([latex, throws({})]);
        }
      } finally {
        warn.mockRestore();
      }
    });

    it('the result of a transform is rendered too, and named by its target', () => {
      expect(
        boardPreflightOf(
          board(
            formula('wb_1', 'y = 5'),
            say('s1'),
            {
              id: 't',
              type: 'wb_transform',
              elementId: 'wb_1',
              kind: 'equivalence',
              latex: 'y = \\sqrt{',
            },
            say('s2'),
          ),
        ),
      ).toEqual([{ code: WB_LATEX_RENDER_FAILED, elementIds: ['wb_1'] }]);
    });

    it('a formula the player never shows is not rendered', () => {
      // The transform has no target: one finding, for the target, and none for its formula.
      expect(
        boardPreflightOf(
          board(
            formula('wb_1', 'y = 5'),
            say('s1'),
            {
              id: 't',
              type: 'wb_transform',
              elementId: 'wb_9',
              kind: 'equivalence',
              latex: '\\frac{1}{',
            },
            say('s2'),
          ),
        ),
      ).toEqual([{ code: WB_PREFLIGHT_TARGET_MISSING, elementIds: ['wb_9'] }]);
    });
  });

  describe('step 1: the dry replay', () => {
    it('a derived position that is not finite is named by the drawing that was moved', () => {
      const findings = boardPreflightOf(
        board(
          line('wb_1'),
          say('s1'),
          {
            id: 't1',
            type: 'wb_transform',
            elementId: 'wb_1',
            kind: 'geometric',
            dx: 0,
            dy: 1e308,
          },
          {
            id: 't2',
            type: 'wb_transform',
            elementId: 'wb_1',
            kind: 'geometric',
            dx: 0,
            dy: 1e308,
          },
          say('s2'),
        ),
      );
      expect(findings).toEqual([{ code: WB_PREFLIGHT_NON_FINITE, elementIds: ['wb_1'] }]);
    });

    it('a large finite coordinate is valid: no number is too large', () => {
      expect(
        boardPreflightOf(
          board(
            formula('wb_1', 'y = 5', 9e15),
            line('wb_2', { startY: 4e12, endY: 4e12 }),
            say('s1'),
            {
              id: 't',
              type: 'wb_transform',
              elementId: 'wb_2',
              kind: 'geometric',
              dx: 0,
              dy: 1e200,
            },
            say('s2'),
          ),
        ),
      ).toEqual([]);
    });

    it('a throw is a finding, named by the operation the replay was at', () => {
      const broken = formula('wb_2', 'y = 6', 140);
      Object.defineProperty(broken, 'y', {
        enumerable: true,
        get() {
          throw new Error('unexpected');
        },
      });
      const refusals = boardPreflightRefusals(board(formula('wb_1', 'y = 5'), broken, say('s1')));
      expect(refusals.map((refusal) => [refusal.code, refusal.elementId])).toEqual([
        [WB_PREFLIGHT_REPLAY_FAILED, 'wb_2'],
        [WB_PREFLIGHT_REPLAY_FAILED, null],
      ]);
    });

    it('the replay is the shared fold: it reaches the state the fold gives', () => {
      // The pre-flight walks the list one event at a time. A board it calls clean is one
      // the fold replays to a board with every drawing on it.
      const actions = board(
        formula('wb_1', 'y = 5'),
        text('wb_2', 'نص', 140),
        line('wb_3'),
        say('s1'),
      );
      expect(boardPreflightOf(actions)).toEqual([]);
      const state = boardStateAt(actions as never, 5, { height: BOARD_BASE.height });
      expect([...state.live.keys()]).toEqual(['wb_1', 'wb_2', 'wb_3']);
    });
  });

  it('the findings are listed code by code in the table’s order, ids sorted, a finding with no id first', () => {
    const findings = boardPreflightOf(
      board(
        formula('wb_3', '\\frac{1}{'),
        text('wb_2', ''),
        { id: 'r0', type: 'wb_refer', elementIds: [] },
        { id: 'r1', type: 'wb_refer', elementIds: ['wb_8', 'wb_7'] },
        say('s1'),
        { id: 'd', type: 'wb_delete', elementId: 'wb_5' },
        say('s2'),
      ),
    );
    expect(findings).toEqual([
      { code: WB_PREFLIGHT_DRAWING_INVALID, elementIds: ['wb_2'] },
      { code: WB_PREFLIGHT_TARGET_MISSING, elementIds: ['wb_5'] },
      { code: WB_PREFLIGHT_REFER_MISSING, elementIds: [] },
      { code: WB_PREFLIGHT_REFER_MISSING, elementIds: ['wb_7', 'wb_8'] },
      { code: WB_LATEX_RENDER_FAILED, elementIds: ['wb_3'] },
    ]);
    expect(BOARD_PREFLIGHT_CODES).toEqual([
      'WB_PREFLIGHT_REPLAY_FAILED',
      'WB_PREFLIGHT_NON_FINITE',
      'WB_PREFLIGHT_DRAWING_INVALID',
      'WB_PREFLIGHT_TARGET_MISSING',
      'WB_PREFLIGHT_TARGET_KIND',
      'WB_PREFLIGHT_REFER_MISSING',
      'WB_LATEX_RENDER_FAILED',
    ]);
  });

  it('is deterministic and local: no network call, and the same findings twice', () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network call is allowed here'));
    try {
      const actions = board(
        formula('wb_1', '\\frac{1}{'),
        line('wb_2', { from: 'wb_1', to: 'wb_1' }),
        say('s1'),
      );
      expect(boardPreflightOf(actions)).toEqual(boardPreflightOf(actions));
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
