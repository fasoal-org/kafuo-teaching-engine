/**
 * The standalone state of a lecture board in the expandable format: `complete`,
 * `dependent` or `unknown`, decided by code from the stored actions alone.
 *
 * `complete` needs all of: no phrase that points at the board; text drawings only; every
 * text spoken whole in the narration of its own step; no transform, no delete and no
 * reference. Everything else is `unknown`, which is handled like `dependent`.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  BOARD_POINTING_PHRASES,
  BOARD_STANDALONE_CODES,
  boardStandaloneOf,
} from '@/lib/server/teaching-package/lecture-board-standalone';

type Action = Record<string, unknown>;

const text = (id: string, content: string, y: number): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_text',
  elementId: id,
  groupId: 'wbg_1',
  content,
  x: 60,
  y,
  width: 400,
  height: 100,
  fontSize: 18,
});
const say = (id: string, spoken: string): Action => ({ id, type: 'speech', text: spoken });
const open: Action = { id: 'open', type: 'wb_open' };
const end: Action[] = [
  { id: 'clear', type: 'wb_clear' },
  { id: 'close', type: 'wb_close' },
];

/** A board of two texts, each spoken whole in the sentence of its own step. */
const COMPLETE: Action[] = [
  open,
  text('wb_1', 'الميل يساوي ٢', 40),
  say('s1', 'نبدأ بالقاعدة: الميل يساوي ٢ في هذا المثال.'),
  text('wb_2', 'المقطع يساوي ٣', 140),
  say('s2', 'ثم نقرأ أن المقطع يساوي ٣.'),
  ...end,
];

const before = (actions: Action[], id: string, ...added: Action[]): Action[] =>
  actions.flatMap((action) => (action.id === id ? [...added, action] : [action]));

describe('boardStandaloneOf', () => {
  it('a text-only board spoken whole in its own steps, with nothing that changes it, is complete', () => {
    expect(boardStandaloneOf(COMPLETE)).toEqual({ state: 'complete', codes: [] });
  });

  it.each([
    [
      'a transform',
      's2',
      { id: 't', type: 'wb_transform', elementId: 'wb_1', kind: 'representation', content: 'س' },
    ],
    // A delete is dispatched on its own, after the last sentence here.
    ['a delete', 'clear', { id: 'd', type: 'wb_delete', elementId: 'wb_1' }],
    ['a reference', 's2', { id: 'r', type: 'wb_refer', elementIds: ['wb_1'] }],
  ])('the same board with %s is unknown', (_name, where, added) => {
    expect(boardStandaloneOf(before(COMPLETE, where, added as Action))).toEqual({
      state: 'unknown',
      codes: [BOARD_STANDALONE_CODES.boardChanges],
    });
  });

  it('a delete between a text and its sentence also leaves that text without a step of its own', () => {
    const cut = before(COMPLETE, 's2', { id: 'd', type: 'wb_delete', elementId: 'wb_1' });
    expect(boardStandaloneOf(cut)).toEqual({
      state: 'unknown',
      codes: [BOARD_STANDALONE_CODES.boardChanges, BOARD_STANDALONE_CODES.textNotSpoken],
    });
  });

  it('the same text spoken in another step is unknown: a match counts in its own step only', () => {
    const swapped = COMPLETE.map((action) =>
      action.id === 's1'
        ? say('s1', 'ثم نقرأ أن المقطع يساوي ٣.')
        : action.id === 's2'
          ? say('s2', 'نبدأ بالقاعدة: الميل يساوي ٢ في هذا المثال.')
          : action,
    );
    expect(boardStandaloneOf(swapped)).toEqual({
      state: 'unknown',
      codes: [BOARD_STANDALONE_CODES.textNotSpoken],
    });
  });

  it('a formula is unknown, and so is a table, a line, a marker and a connector', () => {
    const drawings: Action[] = [
      {
        id: 'f',
        type: 'wb_draw_latex',
        elementId: 'wb_9',
        groupId: 'wbg_1',
        latex: 'm = 2',
        x: 60,
        y: 300,
      },
      {
        id: 'g',
        type: 'wb_draw_table',
        elementId: 'wb_9',
        groupId: 'wbg_1',
        data: [['س', 'ص']],
        x: 60,
        y: 300,
        width: 200,
        height: 40,
      },
      {
        id: 'l',
        type: 'wb_draw_line',
        elementId: 'wb_9',
        groupId: 'wbg_1',
        startX: 60,
        startY: 300,
        endX: 200,
        endY: 300,
      },
      {
        id: 'm',
        type: 'wb_draw_shape',
        elementId: 'wb_9',
        groupId: 'wbg_1',
        shape: 'circle',
        x: 60,
        y: 300,
        width: 10,
        height: 10,
      },
      {
        id: 'c',
        type: 'wb_draw_line',
        elementId: 'wb_9',
        groupId: 'wbg_1',
        from: 'wb_1',
        to: 'wb_2',
        startX: 60,
        startY: 300,
        endX: 200,
        endY: 300,
      },
    ];
    for (const drawing of drawings) {
      expect([drawing.id, boardStandaloneOf(before(COMPLETE, 'clear', drawing))]).toEqual([
        drawing.id,
        { state: 'unknown', codes: [BOARD_STANDALONE_CODES.notTextOnly] },
      ]);
    }
  });

  it('a pointing phrase is dependent, whatever else the board holds', () => {
    const pointing = COMPLETE.map((action) =>
      action.id === 's2' ? say('s2', 'انظر هنا: المقطع يساوي ٣.') : action,
    );
    expect(boardStandaloneOf(pointing)).toEqual({
      state: 'dependent',
      codes: [BOARD_STANDALONE_CODES.pointingPhrase],
    });
    // Also with a formula on the board: `dependent` is decided first.
    const formula = {
      id: 'f',
      type: 'wb_draw_latex',
      elementId: 'wb_9',
      latex: 'm = 2',
      x: 60,
      y: 300,
    };
    expect(boardStandaloneOf(before(pointing, 'clear', formula)).state).toBe('dependent');
  });

  it.each(BOARD_POINTING_PHRASES)(
    'the phrase «%s» in the narration of the board is dependent',
    (phrase) => {
      const spoken = COMPLETE.map((action) =>
        action.id === 's1' ? say('s1', `الميل يساوي ٢ ${phrase} الآن`) : action,
      );
      expect(boardStandaloneOf(spoken).state).toBe('dependent');
    },
  );

  it('the list is the phrases the Writer instruction forbids, with their Arabic forms', () => {
    expect(BOARD_POINTING_PHRASES.slice(0, 3)).toEqual(['the board', 'look here', 'as I write']);
    expect(BOARD_POINTING_PHRASES).toEqual(
      expect.arrayContaining(['السبورة', 'اللوح', 'انظر هنا', 'كما أكتب']),
    );
    // A phrase is matched after the same normalisation as the narration: marks and the
    // alef and ta forms do not hide it.
    const marked = COMPLETE.map((action) =>
      action.id === 's1' ? say('s1', 'الميل يساوي ٢ كما ترون على السَّبُّورَةِ') : action,
    );
    expect(boardStandaloneOf(marked).state).toBe('dependent');
  });

  it('a phrase spoken before the board is opened or after it is closed does not count', () => {
    const outside = [say('intro', 'انظر هنا إلى الشريحة'), ...COMPLETE, say('outro', 'look here')];
    expect(boardStandaloneOf(outside)).toEqual({ state: 'complete', codes: [] });
  });

  it('a text is found whole or not at all: after the comparison normalisation, between word boundaries', () => {
    const spokenAs = (spoken: string) =>
      boardStandaloneOf(COMPLETE.map((action) => (action.id === 's1' ? say('s1', spoken) : action)))
        .state;
    // Marks and punctuation do not matter; the words do.
    expect(spokenAs('نقول: «المَيْلُ يساوي 2».')).toBe('complete');
    expect(spokenAs('الميل يساوي')).toBe('unknown');
    expect(spokenAs('الميل لا يساوي ٢')).toBe('unknown');
    // «ميل» inside «الميل» is not the word.
    const partial = COMPLETE.map((action) =>
      action.id === 'a-wb_1' ? text('wb_1', 'ميل', 40) : action,
    );
    expect(boardStandaloneOf(partial).state).toBe('unknown');
  });

  it('a text with no sentence of its own is unknown', () => {
    const cue = COMPLETE.map((action) =>
      action.id === 's2' ? { id: 'cue', type: 'spotlight', elementId: 'el-1' } : action,
    );
    expect(boardStandaloneOf(cue)).toEqual({
      state: 'unknown',
      codes: [BOARD_STANDALONE_CODES.textNotSpoken],
    });
  });

  it('several reasons are all named', () => {
    const board = before(
      COMPLETE,
      'clear',
      { id: 'f', type: 'wb_draw_latex', elementId: 'wb_9', latex: 'm = 2', x: 60, y: 300 },
      { id: 'd', type: 'wb_delete', elementId: 'wb_9' },
      text('wb_3', 'نص لا يقال', 400),
    );
    expect(boardStandaloneOf(board)).toEqual({
      state: 'unknown',
      codes: [
        BOARD_STANDALONE_CODES.notTextOnly,
        BOARD_STANDALONE_CODES.boardChanges,
        BOARD_STANDALONE_CODES.textNotSpoken,
      ],
    });
  });

  it('is decided by code: no network call and no model', () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('no network call is allowed here'));
    try {
      expect(boardStandaloneOf(COMPLETE).state).toBe('complete');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
