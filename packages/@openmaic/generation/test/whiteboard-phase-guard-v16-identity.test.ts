/**
 * Vertical expandable whiteboard, P2b (plan v1.4 §4.3, §4.4.1 and guard stage 3 of §4.4.2):
 * names, references and dependencies in the g5.v16 guard.
 *
 * - A `wb_refer` is an operation of its step. It is stored as `elementIds` alone, holding
 *   the minted ids of the drawings it names.
 * - Every name (a reference's, a connector's two ends, the target of a transform or a
 *   delete) is resolved against the board at its own position in stored order, read from
 *   the state fold the player uses, so a delete also takes the connectors bound to what it
 *   erases.
 * - A reference that goes removes no content: it is a `corrected` detail and never a
 *   removal code.
 * - A raw `groupId` is checked and never written to the output.
 *
 * Every expected id, code and rule below is stated by hand from the tables of §4.3 and
 * §4.4.1.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { boardContractIssues, boardStateAt, type Action } from '@openmaic/dsl';
import {
  checkLectureBoardPhase,
  normalizeLectureBoard,
  type LectureBoardGuardDetail,
  type LectureBoardGuardFindings,
} from '@openmaic/generation';

type Fields = Record<string, unknown>;

let n = 0;
const speech = (text: string): Action => ({ id: `s${++n}`, type: 'speech', text });
const op = (type: string, fields: Fields): Action =>
  ({ id: `m${++n}`, type, ...fields }) as unknown as Action;
/** A formula named `name`, 400 × 80 at (60, y). */
const named = (name: string, tex: string, y: number, extra: Fields = {}): Action =>
  op('wb_draw_latex', { elementId: name, latex: tex, x: 60, y, ...extra });
const refer = (fields: Fields): Action => op('wb_refer', fields);
const connector = (from: string, to: string, extra: Fields = {}): Action =>
  op('wb_draw_line', { from, to, ...extra });
const erase = (name: string, extra: Fields = {}): Action =>
  op('wb_delete', { elementId: name, ...extra });

function guard(input: readonly Action[], eligible = true) {
  let findings: LectureBoardGuardFindings = { codes: [] };
  const warnings: string[] = [];
  const info: string[] = [];
  const out = normalizeLectureBoard(input, {
    eligible,
    profile: 'g5.v16',
    logger: {
      debug() {},
      error() {},
      warn: (line) => warnings.push(line),
      info: (line) => info.push(line),
    },
    onBoardFindings: (found) => {
      findings = found;
    },
  });
  const details: LectureBoardGuardDetail[] = findings.details ?? [];
  const board = out.filter((a) => a.type.startsWith('wb_')) as unknown as Fields[];
  return {
    out,
    findings,
    codes: findings.codes,
    details,
    /** `[actionIndex, code, rule, outcome]` of every detail, in order. */
    rows: details.map((d) => [d.actionIndex, d.code, d.rule, d.outcome]),
    warnings,
    info,
    board,
    /** The stored operations without the guard's own open, clear and close. */
    operations: board.filter((a) => !/^wb_(open|clear|close)$/.test(String(a.type))),
    references: board.filter((a) => a.type === 'wb_refer'),
  };
}
const types = (actions: readonly Action[]) => actions.map((a) => a.type);
const speechOf = (actions: readonly Action[]) => actions.filter((a) => a.type === 'speech');
const valid = (out: readonly Action[]) => checkLectureBoardPhase(out, { profile: 'g5.v16' });
/** Minted action ids differ from run to run; nothing else may. */
const withoutIds = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replace(/"id":"[^"]*"/g, '"id":"#"'));
const WINDOW = { height: 562.5 };
/**
 * P2c: the findings carry an evidence summary. A drawing the Writer left without a group
 * name is counted there (`WB_GROUP_FALLBACK`, `group.missing`: routine) and is never a
 * detail, so a board with nothing else to report has this one summary entry and no details.
 */
const nothingButUngrouped = (...ids: string[]) => ({
  codes: [],
  summary: [
    {
      code: 'WB_GROUP_FALLBACK',
      count: ids.length,
      rules: ['group.missing'],
      elementIds: ids,
      outcome: 'corrected',
    },
  ],
});

describe('P2b: a reference is a step operation, stored as minted ids only (plan §4.3)', () => {
  it('a step with a reference only: the reference is stored with the minted id, and the board stays open for it', () => {
    const input = [
      speech('S0'),
      named('eq1', '2x + 6 = 20', 40),
      speech('S1'),
      refer({ elementId: 'eq1' }),
      speech('S2'),
    ];
    const { out, findings, references, info } = guard(input);
    // No finding of any kind: not even a `details` key.
    expect(findings).toEqual(nothingButUngrouped('wb_1'));
    expect(types(out)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_refer',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(speechOf(out)).toEqual(speechOf(input));
    // `elementId` is normalised to `elementIds`; the stored action holds nothing else.
    expect(references).toEqual([
      { id: expect.any(String), type: 'wb_refer', elementIds: ['wb_1'] },
    ]);
    expect(valid(out)).toEqual([]);
    // Without the profile a reference is a foreign action, as a delete is.
    expect(checkLectureBoardPhase(out)).toEqual(['WB_PHASE_FOREIGN_ACTION']);
    // Two steps; the reference is not a drawing and is in no drawing count.
    expect(info).toEqual(['[Lecture board] v16 steps=2 drawings=1']);
  });

  it('an anchor on a reference is dropped and the reference stays; every other field is removed', () => {
    const input = [
      speech('S0'),
      named('eq1', '2x + 6 = 20', 40),
      speech('S1'),
      refer({
        elementId: 'eq1',
        anchor: { text: 'نعود' },
        x: 100,
        y: 900,
        zoom: 2,
        duration: 500,
        direction: 'up',
        region: 'work',
        formation: { parts: ['a', 'b'] },
        label: 'انظر',
      }),
      speech('S2'),
    ];
    const { codes, rows, details, warnings, references } = guard(input);
    expect(references).toHaveLength(1);
    expect(Object.keys(references[0]!).sort()).toEqual(['elementIds', 'id', 'type']);
    expect(references[0]!.elementIds).toEqual(['wb_1']);
    // Routine evidence, never a removal code.
    expect(codes).toEqual([]);
    expect(rows).toEqual([[3, 'WB_REFER_ANCHOR_DROPPED', 'refer.anchor', 'corrected']]);
    expect(details[0]!.original).toMatchObject({ elementId: 'eq1', anchor: { text: 'نعود' } });
    expect(warnings).toEqual(['[Lecture board] WB_REFER_ANCHOR_DROPPED']);
  });

  it('a reference standing between two drawings keeps its place, and may name a drawing earlier in its own step', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      named('b', 'x = 2', 140),
      refer({ elementIds: ['a', 'b'] }),
      named('c', 'x = 3', 240),
      speech('S2'),
    ];
    const { findings, operations } = guard(input);
    expect(findings).toEqual(nothingButUngrouped('wb_1', 'wb_2', 'wb_3'));
    expect(operations.map((a) => [a.type, a.elementId ?? a.elementIds])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
      // `a` is of the step before; `b` is stored earlier in this same step.
      ['wb_refer', ['wb_1', 'wb_2']],
      ['wb_draw_latex', 'wb_3'],
    ]);
    // A reference is no signal for a group (§4.3): `b` and `c` are one group because they
    // are drawn in one step and one lane, and `a`, which the reference also names, is not
    // in it. The reference itself stores no group id.
    expect(operations.map((a) => a.groupId)).toEqual(['wbg_1', 'wbg_2', undefined, 'wbg_2']);
  });

  it('the names may come as one name, a list, a list written as one string, or both; each drawing is stored once', () => {
    const base = [speech('S0'), named('a', 'x = 1', 40), named('b', 'x = 2', 140), speech('S1')];
    const stored = (fields: Fields) =>
      guard([...base, refer(fields), speech('S2')]).references[0]?.elementIds;
    expect(stored({ elementId: 'b' })).toEqual(['wb_2']);
    expect(stored({ elementIds: ['b', 'a'] })).toEqual(['wb_2', 'wb_1']);
    expect(stored({ elementIds: 'a' })).toEqual(['wb_1']);
    // The list first, then the single name.
    expect(stored({ elementId: 'a', elementIds: ['b'] })).toEqual(['wb_2', 'wb_1']);
    expect(stored({ elementId: 'a', elementIds: ['a', 'b', 'a', ' b '] })).toEqual([
      'wb_1',
      'wb_2',
    ]);
  });
});

describe('P2b: the reference table of §4.3, row by row', () => {
  it.each([
    ['no name', {}],
    ['an empty list', { elementIds: [] }],
    ['a blank name', { elementId: '  ' }],
  ])('%s: the operation is dropped (WB_REF_UNKNOWN, refer.missing)', (_name, fields) => {
    const input = [
      speech('S0'),
      named('eq1', 'x = 1', 40),
      speech('S1'),
      refer(fields),
      speech('S2'),
    ];
    const { out, codes, rows, references } = guard(input);
    expect(references).toEqual([]);
    expect(rows).toEqual([[3, 'WB_REF_UNKNOWN', 'refer.missing', 'corrected']]);
    expect(codes).toEqual([]);
    // Nothing else goes: the drawing and every speech stay. The step with no operation left
    // keeps its speech, after the phase.
    expect(types(out)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
      'speech',
    ]);
    expect(valid(out)).toEqual([]);
  });

  it('a name no drawing on this slide has: that name is dropped (WB_REF_UNKNOWN, ref.unknown)', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      refer({ elementIds: ['a', 'nope', 7, null] }),
      speech('S2'),
    ];
    const { codes, rows, details, references } = guard(input);
    expect(references.map((r) => r.elementIds)).toEqual([['wb_1']]);
    expect(rows).toEqual([
      [3, 'WB_REF_UNKNOWN', 'ref.unknown', 'corrected'],
      [3, 'WB_REF_UNKNOWN', 'ref.unknown', 'corrected'],
      [3, 'WB_REF_UNKNOWN', 'ref.unknown', 'corrected'],
    ]);
    // Each detail shows the reference as it is stored.
    expect(details.map((d) => d.corrected)).toEqual([
      { elementIds: ['wb_1'] },
      { elementIds: ['wb_1'] },
      { elementIds: ['wb_1'] },
    ]);
    expect(details[0]!.reason).toContain('"nope"');
    expect(codes).toEqual([]);
  });

  it('a name whose drawing the guard dropped: that name is dropped (WB_REF_UNKNOWN, ref.dropped-target)', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      named('bad', '\\text{no}', 140),
      speech('S1'),
      refer({ elementIds: ['a', 'bad'] }),
      speech('S2'),
    ];
    const { codes, rows, references } = guard(input);
    expect(references.map((r) => r.elementIds)).toEqual([['wb_1']]);
    expect(rows).toEqual([
      [2, 'WB_GUARD_PROJECTION', 'latex.grammar', 'dropped'],
      [4, 'WB_REF_UNKNOWN', 'ref.dropped-target', 'corrected'],
    ]);
    // The removed code is the dropped formula's; the reference adds none.
    expect(codes).toEqual(['WB_GUARD_PROJECTION']);
  });

  it('a name whose drawing stands later, in the same step or in a later one: that name is dropped (WB_REF_FORWARD)', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      refer({ elementIds: ['a', 'b', 'c'] }),
      named('b', 'x = 2', 140),
      speech('S1'),
      named('c', 'x = 3', 240),
      speech('S2'),
    ];
    const { codes, rows, details, operations } = guard(input);
    expect(operations.map((a) => [a.type, a.elementId ?? a.elementIds])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_refer', ['wb_1']],
      ['wb_draw_latex', 'wb_2'],
      ['wb_draw_latex', 'wb_3'],
    ]);
    expect(rows).toEqual([
      // `b`: later in the same step.
      [2, 'WB_REF_FORWARD', 'ref.forward', 'corrected'],
      // `c`: in a later step.
      [2, 'WB_REF_FORWARD', 'ref.forward', 'corrected'],
    ]);
    expect(details.map((d) => d.reason)).toEqual([
      'The drawing named "b" is drawn later than this action.',
      'The drawing named "c" is drawn later than this action.',
    ]);
    expect(codes).toEqual([]);
  });

  it('a name whose drawing was deleted, or a connector removed with a deleted drawing: that name is dropped (WB_REF_DELETED)', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      named('b', 'x = 2', 200),
      connector('a', 'b', { elementId: 'link', label: 'ثم' }),
      speech('S1'),
      erase('a'),
      speech('S2'),
      named('c', 'x = 3', 360),
      refer({ elementIds: ['a', 'link', 'b', 'c'] }),
      speech('S3'),
    ];
    const { out, codes, rows, details, operations } = guard(input);
    expect(operations.map((a) => [a.type, a.elementId ?? a.elementIds])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
      ['wb_draw_line', 'wb_3'],
      ['wb_delete', 'wb_1'],
      ['wb_draw_latex', 'wb_4'],
      // `a` was erased and `link` went with it; `b` stays and `c` is of this step.
      ['wb_refer', ['wb_2', 'wb_4']],
    ]);
    expect(rows).toEqual([
      [8, 'WB_REF_DELETED', 'ref.deleted', 'corrected'],
      [8, 'WB_REF_DELETED', 'ref.deleted', 'corrected'],
    ]);
    expect(details.map((d) => d.reason)).toEqual([
      'The drawing named "a" was already erased.',
      'The drawing named "link" left the board with a drawing that was erased.',
    ]);
    expect(codes).toEqual([]);
    // The player's own fold has the same board at the reference.
    const at = out.findIndex((a) => a.type === 'wb_refer');
    expect([...boardStateAt(out as unknown as Fields[], at, WINDOW).live.keys()]).toEqual([
      'wb_2',
      'wb_4',
    ]);
  });

  it('a name declared twice resolves to the first declaration; the second drawing is unnamed (WB_REF_DUPLICATE)', () => {
    const input = [
      speech('S0'),
      named('e1', 'x = 1', 40),
      named('e1', 'x = 2', 140),
      speech('S1'),
      refer({ elementId: 'e1' }),
      speech('S2'),
    ];
    const { codes, rows, references } = guard(input);
    expect(references.map((r) => r.elementIds)).toEqual([['wb_1']]);
    expect(rows).toEqual([[2, 'WB_REF_DUPLICATE', 'ref.duplicate-name', 'corrected']]);
    expect(codes).toEqual([]);
  });

  it('no valid name left: the operation is dropped, with the code of the last name, and nothing else goes', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      refer({ elementIds: ['nope', 'z'] }),
      speech('S1'),
      named('z', 'x = 2', 140),
      speech('S2'),
    ];
    const { out, codes, rows, details, references, operations } = guard(input);
    expect(references).toEqual([]);
    expect(rows).toEqual([
      [2, 'WB_REF_UNKNOWN', 'ref.unknown', 'corrected'],
      [2, 'WB_REF_FORWARD', 'ref.forward', 'corrected'],
    ]);
    expect(details.map((d) => d.corrected)).toEqual([{ elementIds: [] }, { elementIds: [] }]);
    expect(details[1]!.reason).toBe(
      'The drawing named "z" is drawn later than this action. No name of this reference is on the board, so the reference was left out.',
    );
    expect(codes).toEqual([]);
    expect(operations.map((a) => [a.type, a.elementId])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
    ]);
    expect(speechOf(out)).toEqual(speechOf(input));
    expect(valid(out)).toEqual([]);
  });
});

describe('P2b: a dropped reference is a correction, never a removal (plan §4.3, FRD §14)', () => {
  it('a board whose only finding is a dropped reference: no removed code and no dropped detail', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      refer({ elementId: 'gone' }),
      speech('S2'),
    ];
    const { findings, board } = guard(input);
    // What the validation screen reads: an empty `codes` and no `dropped` detail give the
    // outcome `corrected`, not `partial`, so no `LECTURE_BOARD_STRIPPED` warning follows.
    expect(findings.codes).toEqual([]);
    expect(findings.details!.map((d) => d.outcome)).toEqual(['corrected']);
    expect(findings.removedBoard).toBeUndefined();
    expect(board.map((a) => a.type)).toEqual(['wb_open', 'wb_draw_latex', 'wb_clear', 'wb_close']);
  });

  it('a reference that a step rule takes goes the same way: no narration after it, or after the cue', () => {
    const trailing = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      refer({ elementId: 'a' }),
    ]);
    expect(trailing.rows).toEqual([[3, 'WB_GUARD_NO_SPEECH', 'step.no-speech', 'corrected']]);
    expect(trailing.codes).toEqual([]);
    expect(trailing.references).toEqual([]);
    expect(trailing.operations).toHaveLength(1);

    const afterCue = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      op('spotlight', { elementId: 'rule' }),
      refer({ elementId: 'a' }),
      speech('S2'),
    ]);
    expect(afterCue.rows).toEqual([[4, 'WB_GUARD_AFTER_CUE', 'step.after-cue', 'corrected']]);
    expect(afterCue.codes).toEqual([]);
    // A drawing in the same places still goes with its code, as before.
    const drawing = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      named('b', 'x = 2', 140),
    ]);
    expect(drawing.rows).toEqual([[3, 'WB_GUARD_NO_SPEECH', 'step.no-speech', 'dropped']]);
    expect(drawing.codes).toEqual(['WB_GUARD_NO_SPEECH']);
  });

  it('a list that holds references and no drawing has no board to remove', () => {
    const input = [speech('S0'), refer({ elementId: 'x' }), speech('S1')];
    const unknown = guard(input);
    expect(unknown.out).toEqual(speechOf(input));
    expect(unknown.codes).toEqual([]);
    expect(unknown.rows).toEqual([[1, 'WB_REF_UNKNOWN', 'ref.unknown', 'corrected']]);
    // No board was there, so none is reported as removed.
    expect(unknown.findings.removedBoard).toBeUndefined();

    // On a slide that is not taught on the board, too: the reference goes, with no code.
    const ineligible = guard(input, false);
    expect(ineligible.out).toEqual(speechOf(input));
    expect(ineligible.codes).toEqual([]);
    expect(ineligible.rows).toEqual([[1, 'WB_GUARD_INELIGIBLE', 'board.ineligible', 'corrected']]);
    expect(ineligible.findings.removedBoard).toBeUndefined();
    // With a drawing there is a board, and it is removed as before: the code, the
    // `board-removed` detail, and every board action as evidence, the reference included.
    const withDrawing = guard([speech('S0'), named('a', 'x = 1', 40), ...input.slice(1)], false);
    expect(withDrawing.codes).toEqual(['WB_GUARD_INELIGIBLE']);
    expect(withDrawing.rows).toEqual([
      [1, 'WB_GUARD_INELIGIBLE', 'board.ineligible', 'board-removed'],
    ]);
    expect(withDrawing.findings.removedBoard?.map((action) => action.type)).toEqual([
      'wb_draw_latex',
      'wb_refer',
    ]);
  });

  // Review of P2b, finding 1: a step of references alone, written before the first drawing,
  // took the start of the phase, and the slide cue after it then removed the real board.
  it('a reference before the first drawing never opens the phase: a slide cue after it removes nothing', () => {
    const before = [speech('S0')];
    const after = [
      speech('S1'),
      op('spotlight', { elementId: 'rule' }),
      speech('S2'),
      named('a', 'x = 1', 40),
      speech('S3'),
    ];
    const withReference = guard([...before, refer({ elementId: 'a' }), ...after]);
    expect(withReference.codes).toEqual([]);
    // One finding: the reference names a drawing that is not on the board yet.
    expect(withReference.rows).toEqual([[1, 'WB_REF_FORWARD', 'ref.forward', 'corrected']]);
    expect(withReference.findings.removedBoard).toBeUndefined();
    // The board opens at the drawing, after the cue, and the drawing is `wb_1`.
    expect(types(withReference.out)).toEqual([
      'speech',
      'speech',
      'spotlight',
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(withReference.operations).toEqual([
      expect.objectContaining({ type: 'wb_draw_latex', elementId: 'wb_1', latex: 'x = 1' }),
    ]);
    expect(valid(withReference.out)).toEqual([]);
    // The same reply without the reference gives the same list and no finding at all.
    const without = guard([...before, ...after]);
    expect(without.findings).toEqual(nothingButUngrouped('wb_1'));
    expect(withoutIds(withReference.out)).toEqual(withoutIds(without.out));

    // Two such steps, each followed by a cue: still nothing but the two references goes.
    const twice = guard([
      speech('S0'),
      refer({ elementId: 'a' }),
      speech('S1'),
      op('spotlight', { elementId: 'rule' }),
      refer({ elementIds: ['a', 'b'] }),
      speech('S2'),
      op('laser', { elementId: 'rule' }),
      named('a', 'x = 1', 40),
      speech('S3'),
    ]);
    expect(twice.codes).toEqual([]);
    expect(twice.details.map((d) => [d.actionIndex, d.outcome])).toEqual([
      [1, 'corrected'],
      [4, 'corrected'],
      [4, 'corrected'],
    ]);
    expect(twice.operations.map((a) => a.elementId)).toEqual(['wb_1']);
  });

  it('a reference before the first drawing changes no step rule: a video before the board, and a step after the cue', () => {
    // A video before the first drawing removes the board, exactly as without the reference:
    // the same code, recorded on the drawing.
    const video = [
      speech('S1'),
      op('play_video', { elementId: 'clip' }),
      speech('S2'),
      named('a', 'x = 1', 40),
      speech('S3'),
    ];
    const withReference = guard([speech('S0'), refer({ elementId: 'a' }), ...video]);
    expect(withReference.codes).toEqual(['WB_GUARD_VIDEO_BEFORE']);
    expect(withReference.rows).toEqual([
      [5, 'WB_GUARD_VIDEO_BEFORE', 'board.video-before', 'board-removed'],
    ]);
    expect(withReference.details[0]!.actionType).toBe('wb_draw_latex');
    const without = guard([speech('S0'), ...video]);
    expect(without.codes).toEqual(['WB_GUARD_VIDEO_BEFORE']);
    expect(without.rows).toEqual([
      [4, 'WB_GUARD_VIDEO_BEFORE', 'board.video-before', 'board-removed'],
    ]);
    expect(withoutIds(withReference.out)).toEqual(withoutIds(without.out));

    // A reference that leads the first drawing's own step: the cue after that step still
    // ends the phase, and the step after it goes as before.
    const cue = [
      named('a', 'x = 1', 40),
      speech('S1'),
      op('spotlight', { elementId: 'rule' }),
      speech('S2'),
      named('b', 'x = 2', 140),
      speech('S3'),
    ];
    const leading = guard([speech('S0'), refer({ elementId: 'a' }), ...cue]);
    expect(leading.codes).toEqual(['WB_GUARD_AFTER_CUE']);
    expect(leading.rows).toEqual([
      [6, 'WB_GUARD_AFTER_CUE', 'step.after-cue', 'dropped'],
      [1, 'WB_REF_FORWARD', 'ref.forward', 'corrected'],
    ]);
    const alone = guard([speech('S0'), ...cue]);
    expect(alone.codes).toEqual(['WB_GUARD_AFTER_CUE']);
    expect(alone.rows).toEqual([[5, 'WB_GUARD_AFTER_CUE', 'step.after-cue', 'dropped']]);
    expect(withoutIds(leading.out)).toEqual(withoutIds(alone.out));

    // Nothing drawable left and a reference first: the removal is recorded on the drawing.
    const empty = guard([
      speech('S0'),
      refer({ elementId: 'a' }),
      speech('S1'),
      named('a', '\\text{no}', 40),
      speech('S2'),
    ]);
    expect(empty.codes).toEqual(['WB_GUARD_PROJECTION', 'WB_GUARD_EMPTY']);
    const removal = empty.details.find((d) => d.code === 'WB_GUARD_EMPTY')!;
    expect([removal.actionIndex, removal.actionType, removal.outcome]).toEqual([
      3,
      'wb_draw_latex',
      'board-removed',
    ]);
  });
});

describe('P2b: every dependency is resolved against the shared fold, with deletes that cascade (plan §4.3, §4.7)', () => {
  it('a transform, a delete and a connector that name a connector removed by a cascade are refused', () => {
    const input = [
      speech('S0'),
      named('a', 'x = 1', 40),
      named('b', 'x = 2', 200),
      connector('a', 'b', { elementId: 'link' }),
      named('c', 'x = 3', 360),
      // A connector bound to a connector: it goes when `link` goes.
      connector('link', 'c', { elementId: 'link2' }),
      speech('S1'),
      erase('a'),
      speech('S2'),
      op('wb_transform', { elementId: 'link', kind: 'geometric', dx: 10 }),
      erase('link2'),
      connector('link', 'b'),
      named('d', 'x = 4', 520),
      speech('S3'),
    ];
    const { out, codes, rows, operations } = guard(input);
    // Before P2b the guard knew only that `a` was erased and kept all three, although the
    // player had already removed `link` and `link2` with it.
    expect(rows).toEqual([
      [9, 'WB_REF_DELETED', 'ref.deleted', 'dropped'],
      [10, 'WB_REF_DELETED', 'ref.deleted', 'dropped'],
      [11, 'WB_REF_DELETED', 'ref.deleted', 'dropped'],
      // P2c, guard stage 7. `link2` runs from the middle of `link` (x 260, between `a` and
      // `b`) straight down to `c`, through the whole of `b` (y 200–280). A connector follows
      // its two ends and is never moved, so the crossing is reported.
      [5, 'WB_LAYOUT_UNRESOLVED', 'layout.connector-crossing', 'corrected'],
    ]);
    expect(codes).toEqual(['WB_REF_DELETED']);
    expect(operations.map((a) => [a.type, a.elementId])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
      ['wb_draw_line', 'wb_3'],
      ['wb_draw_latex', 'wb_4'],
      ['wb_draw_line', 'wb_5'],
      ['wb_delete', 'wb_1'],
      ['wb_draw_latex', 'wb_6'],
    ]);
    expect(operations[4]).toMatchObject({ from: 'wb_3', to: 'wb_4' });
    // The fold of the stored list, just before the board is cleared: after the delete, `b`,
    // `c` and then `d` are left.
    const beforeClear = out.findIndex((a) => a.type === 'wb_clear');
    expect([...boardStateAt(out as unknown as Fields[], beforeClear, WINDOW).live.keys()]).toEqual([
      'wb_2',
      'wb_4',
      'wb_6',
    ]);
    expect(valid(out)).toEqual([]);
  });

  it('a connector may join a drawing earlier in its own step; an end drawn later is refused as before', () => {
    const { codes, rows, operations } = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      named('b', 'x = 2', 200),
      connector('a', 'b'),
      connector('a', 'c'),
      named('c', 'x = 3', 360),
      speech('S1'),
    ]);
    expect(operations.map((a) => a.type)).toEqual([
      'wb_draw_latex',
      'wb_draw_latex',
      'wb_draw_line',
      'wb_draw_latex',
    ]);
    expect(rows).toEqual([[4, 'WB_REF_FORWARD', 'ref.forward', 'dropped']]);
    expect(codes).toEqual(['WB_REF_FORWARD']);
  });

  it('the last-step rule of a delete reads the last step that holds more than a reference', () => {
    // The result `r` is drawn and erased in the last step that draws; the closing step
    // holds a reference only and does not make `r` erasable.
    const closing = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      named('r', 'x = 2', 140),
      erase('r'),
      speech('S2'),
      refer({ elementId: 'a' }),
      speech('S3'),
    ]);
    expect(closing.rows).toEqual([[4, 'WB_DELETE_FINAL', 'delete.final-step', 'dropped']]);
    expect(closing.codes).toEqual(['WB_DELETE_FINAL']);
    expect(closing.operations.map((a) => [a.type, a.elementId ?? a.elementIds])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
      ['wb_refer', ['wb_1']],
    ]);
    // Unchanged: a last step that only erases may erase a drawing of an earlier step.
    const erasing = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      named('b', 'x = 2', 140),
      speech('S1'),
      erase('a'),
      speech('S2'),
    ]);
    expect(erasing.findings).toEqual(nothingButUngrouped('wb_1', 'wb_2'));
    expect(erasing.operations.map((a) => a.type)).toEqual([
      'wb_draw_latex',
      'wb_draw_latex',
      'wb_delete',
    ]);
  });

  // Review of P2b, finding 6 (decided in P2c): no re-admission. `x` is drawn and erased in
  // the second step, and the third step joins `x` to `a`.
  // - Pass 1: at the connector `x` is erased, so the connector is refused (`WB_REF_DELETED`).
  // - Pass 2: the third step is empty now, the second is the last one, and a delete of a
  //   drawing of the last step is refused (`WB_DELETE_FINAL`). `x` stays on the board.
  // A refused operation never comes back. That is what ends the loop, and here it is also
  // the only stable result: with the connector back the second step would no longer be the
  // last, the delete would be valid again, and it would refuse the connector again. The
  // stored board is valid: no name points at a drawing that is not there.
  it('a connector refused for a delete that is then refused itself stays refused: drops are final', () => {
    const { out, codes, rows, operations } = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      speech('S1'),
      named('x', 'x = 2', 200),
      erase('x'),
      speech('S2'),
      connector('x', 'a'),
      speech('S3'),
    ]);
    expect(rows).toEqual([
      [6, 'WB_REF_DELETED', 'ref.deleted', 'dropped'],
      [4, 'WB_DELETE_FINAL', 'delete.final-step', 'dropped'],
    ]);
    expect(codes).toEqual(['WB_REF_DELETED', 'WB_DELETE_FINAL']);
    expect(operations.map((a) => [a.type, a.elementId, a.groupId])).toEqual([
      ['wb_draw_latex', 'wb_1', 'wbg_1'],
      ['wb_draw_latex', 'wb_2', 'wbg_2'],
    ]);
    expect(valid(out)).toEqual([]);
    // The same list again is a fixed point: nothing is refused and nothing changes.
    const second = guard(out);
    expect(second.findings).toEqual({ codes: [] });
    expect(withoutIds(second.out)).toEqual(withoutIds(out));
  });

  it('minted ids resolve to themselves when the output is read again as names', () => {
    const first = guard([
      speech('S0'),
      named('a', 'x = 1', 40),
      named('b', 'x = 2', 200),
      connector('a', 'b', { elementId: 'link', label: 'ثم' }),
      speech('S1'),
      refer({ elementIds: ['a', 'link'] }),
      op('wb_transform', { elementId: 'a', kind: 'geometric', dx: 20 }),
      speech('S2'),
      named('c', 'x = 3', 360),
      erase('b'),
      refer({ elementIds: ['a', 'c'] }),
      speech('S3'),
    ]);
    expect(first.findings).toEqual(nothingButUngrouped('wb_1', 'wb_2', 'wb_3', 'wb_4'));
    expect(first.operations.map((a) => [a.type, a.elementId ?? a.elementIds])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
      ['wb_draw_line', 'wb_3'],
      ['wb_refer', ['wb_1', 'wb_3']],
      ['wb_transform', 'wb_1'],
      ['wb_draw_latex', 'wb_4'],
      ['wb_delete', 'wb_2'],
      ['wb_refer', ['wb_1', 'wb_4']],
    ]);
    // `a`, `b` and the connector that joins them are one group; `c` is the next step's.
    expect(
      first.operations.filter((a) => String(a.type).startsWith('wb_draw_')).map((a) => a.groupId),
    ).toEqual(['wbg_1', 'wbg_1', 'wbg_1', 'wbg_2']);
    // The stored list, given to the guard again: its ids are its names now, drawing ids and
    // group ids alike (invariant I5). Every drawing carries a group id on this pass, so not
    // even the count of ungrouped drawings is reported.
    const second = guard(first.out);
    expect(second.findings).toEqual({ codes: [] });
    expect(withoutIds(second.out)).toEqual(withoutIds(first.out));
  });
});

describe('P2b: the raw groupId (plan §4.4.1, guard stage 3)', () => {
  const board = (drawing: Action, after: Action[] = []) => [
    speech('S0'),
    named('a', 'x = 1', 40),
    named('b', 'x = 2', 200),
    drawing,
    speech('S1'),
    ...after,
  ];

  // P2c: the authored name is the input of the group resolution and is never stored. What
  // is stored is the minted id of the group. `a` and `b` have no name and are drawn in the
  // left half in the same step: they are one group. The named drawing is a group that
  // exists from the start, so when it stands in the left half of that step too, `a` and `b`
  // join it (signal 6); in the right half it stays alone and is numbered second.
  const ALONE = ['wbg_1', 'wbg_1', 'wbg_2'];
  it('a group name in the board name grammar is accepted on each drawing type, with no finding; the name itself is never stored', () => {
    for (const [name, drawing, groups] of [
      // A formula at x 60: the left half. `a` and `b` join its group.
      ['graph1', named('g', 'y = 2x', 360, { groupId: 'graph1' }), ['wbg_1', 'wbg_1', 'wbg_1']],
      ['notes', op('wb_draw_text', { content: 'ملاحظة', x: 540, y: 40, groupId: 'notes' }), ALONE],
      [
        'graph1',
        op('wb_draw_line', { startX: 560, startY: 300, endX: 940, endY: 300, groupId: 'graph1' }),
        ALONE,
      ],
      [
        'g',
        op('wb_draw_shape', {
          shape: 'circle',
          x: 600,
          y: 200,
          width: 10,
          height: 10,
          groupId: 'g',
        }),
        ALONE,
      ],
      [
        // A name that looks like a minted id is a name like any other: it is not kept. The
        // table's group is the second one, so the table stores `wbg_2`.
        'wbg_1',
        op('wb_draw_table', {
          data: [
            ['x', 'y'],
            ['0', '8'],
          ],
          x: 540,
          y: 360,
          groupId: 'wbg_1',
        }),
        ALONE,
      ],
      // A connector alone under its name: no finding, though both its ends are outside it.
      ['a_b', connector('a', 'b', { groupId: 'a_b' }), ALONE],
    ] as const) {
      const { out, findings, operations } = guard(board(drawing));
      // The two drawings with no name are counted; the named one is not.
      expect(findings, name).toEqual(nothingButUngrouped('wb_1', 'wb_2'));
      expect(operations).toHaveLength(3);
      expect(operations.map((a) => a.groupId)).toEqual(groups);
      if (name !== 'wbg_1') expect(JSON.stringify(out)).not.toContain(`"groupId":"${name}"`);
    }
  });

  it.each([
    ['an empty string', ''],
    ['a capital letter', 'Graph1'],
    ['a leading digit', '1graph'],
    ['17 characters', 'abcdefghijklmnopq'],
    ['a space', 'graph 1'],
    ['a number', 7],
    ['null', null],
    ['a list', ['graph1']],
    ['an object', { name: 'graph1' }],
  ])('%s gives WB_GROUP_ID_INVALID and the drawing is kept unchanged', (_name, groupId) => {
    const drawing = (extra: Fields) =>
      op('wb_draw_line', { startX: 560, startY: 300, endX: 940, endY: 300, ...extra });
    const withGroup = guard(board(drawing({ groupId })));
    const without = guard(board(drawing({})));
    expect(withGroup.rows).toEqual([[3, 'WB_GROUP_ID_INVALID', 'group.invalid', 'corrected']]);
    expect(withGroup.codes).toEqual([]);
    expect(withGroup.warnings).toEqual(['[Lecture board] WB_GROUP_ID_INVALID']);
    // The drawing is stored exactly as the same drawing with no `groupId`: detection decides
    // its group (the line, alone in the right half, is `wbg_2`), and the value is not kept.
    expect(withoutIds(withGroup.out)).toEqual(withoutIds(without.out));
    expect(withGroup.operations.map((a) => a.groupId)).toEqual(['wbg_1', 'wbg_1', 'wbg_2']);
    // The summary: the invalid name under its own code (not routine), and the two drawings
    // that had no name at all under the routine one.
    expect(withGroup.findings.summary).toEqual([
      {
        code: 'WB_GROUP_ID_INVALID',
        count: 1,
        rules: ['group.invalid'],
        elementIds: ['wb_3'],
        outcome: 'corrected',
      },
      {
        code: 'WB_GROUP_FALLBACK',
        count: 2,
        rules: ['group.missing'],
        elementIds: ['wb_1', 'wb_2'],
        outcome: 'corrected',
      },
    ]);
  });

  it('an invalid group name on a connector: the connector is kept too', () => {
    const { rows, operations } = guard(board(connector('a', 'b', { groupId: 'Not A Name' })));
    expect(rows).toEqual([[3, 'WB_GROUP_ID_INVALID', 'group.invalid', 'corrected']]);
    expect(operations[2]).toMatchObject({ type: 'wb_draw_line', from: 'wb_1', to: 'wb_2' });
  });

  it('a groupId on a transform, a delete and a reference is not kept; the operation is otherwise unchanged', () => {
    const after = (groupId?: string) => {
      const extra = groupId === undefined ? {} : { groupId };
      return [
        op('wb_transform', { elementId: 'a', kind: 'equivalence', latex: 'x = 1.0', ...extra }),
        erase('b', extra),
        refer({ elementId: 'a', ...extra }),
        named('z', 'x = 9', 520),
        speech('S2'),
      ];
    };
    const drawing = () => named('c', 'x = 3', 360);
    const withGroup = guard(board(drawing(), after('graph1')));
    const without = guard(board(drawing(), after()));
    expect(withGroup.rows).toEqual([
      [5, 'WB_GROUP_ID_INVALID', 'group.misplaced', 'corrected'],
      [6, 'WB_GROUP_ID_INVALID', 'group.misplaced', 'corrected'],
      [7, 'WB_GROUP_ID_INVALID', 'group.misplaced', 'corrected'],
    ]);
    expect(withGroup.codes).toEqual([]);
    expect(without.findings).toEqual(nothingButUngrouped('wb_1', 'wb_2', 'wb_3', 'wb_4'));
    expect(withGroup.operations.map((a) => [a.type, a.elementId ?? a.elementIds])).toEqual([
      ['wb_draw_latex', 'wb_1'],
      ['wb_draw_latex', 'wb_2'],
      ['wb_draw_latex', 'wb_3'],
      ['wb_transform', 'wb_1'],
      ['wb_delete', 'wb_2'],
      ['wb_refer', ['wb_1']],
      ['wb_draw_latex', 'wb_4'],
    ]);
    expect(withoutIds(withGroup.out)).toEqual(withoutIds(without.out));
    // Only a drawing stores a group id (the minted one); the name `graph1` is nowhere.
    expect(withGroup.operations.map((a) => a.groupId)).toEqual([
      'wbg_1',
      'wbg_1',
      'wbg_1',
      undefined,
      undefined,
      undefined,
      'wbg_2',
    ]);
    expect(JSON.stringify(withGroup.out)).not.toContain('graph1');
  });
});

interface FixtureBoard {
  id: string;
  input: Action[];
}
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`./fixtures/whiteboard-guard-v16/${name}`, import.meta.url)),
      'utf8',
    ),
  );
const FIXTURE_BOARDS: FixtureBoard[] = [
  ...(fixture('baseline.json') as FixtureBoard[]),
  ...(
    fixture('lesson-336-boards.json') as { boards: { scene: number; input: Action[] }[] }
  ).boards.map((board) => ({ id: `lesson-336 scene ${board.scene}`, input: board.input })),
];
const NAME = /^[a-z][a-z0-9_]{0,15}$/;
const DEPENDENT = /^wb_(draw_\w+|transform|delete)$/;

/**
 * A fixture board made to ask the guard for its whole live board at every position.
 *
 * - Every drawing gets a name of its own. A written name that is the first of its kind is
 *   kept, so the fixture's own connectors, transforms and deletes resolve as before.
 * - Right after the second drawing a connector, `zzlink`, joins the first two, so a delete
 *   of either of them in the fixture also takes a connector (the cascade).
 * - After every board operation a reference names every drawing of the list. It keeps
 *   exactly the names that are on the board at its position.
 * - Every drawing carries a group name, which must never reach the output.
 */
function askingEverywhere(input: readonly Action[]): Action[] {
  const seen = new Set<string>();
  const list: Fields[] = [];
  (input as unknown as Fields[]).forEach((action, index) => {
    if (!String(action.type).startsWith('wb_draw_')) {
      list.push(action);
      return;
    }
    const written = action.elementId;
    const keep = typeof written === 'string' && NAME.test(written) && !seen.has(written);
    const name = keep ? (written as string) : `zz${index}`;
    seen.add(name);
    list.push({ ...action, elementId: name, groupId: `g${index % 3}` });
    if (seen.size === 2) {
      const [first, second] = [...seen];
      seen.add('zzlink');
      list.push({
        id: 'asked-link',
        type: 'wb_draw_line',
        elementId: 'zzlink',
        from: first,
        to: second,
        groupId: 'links',
      });
    }
  });
  const names = [...seen];
  const out: Fields[] = [];
  list.forEach((action, index) => {
    out.push(action);
    if (DEPENDENT.test(String(action.type))) {
      out.push({ id: `asked-${index}`, type: 'wb_refer', elementIds: names });
    }
  });
  return out as unknown as Action[];
}

/**
 * One fixture board, asked everywhere, through the guard and then through the fold of the
 * stored list. It makes the comparisons and returns how many it made.
 */
function compareWithFold(board: FixtureBoard) {
  const { out } = guard(askingEverywhere(board.input));
  const stored = out as unknown as Fields[];
  // What the write boundary reads: canonical references and canonical group ids. P2c: every
  // drawing stores the minted id of its group, no other action stores one, and the authored
  // names (`g0`, `g1`, `g2`, `links`) are nowhere.
  expect(stored.flatMap((action) => boardContractIssues(action))).toEqual([]);
  for (const action of stored) {
    if (String(action.type).startsWith('wb_draw_'))
      expect(action.groupId).toMatch(/^wbg_[1-9]\d*$/);
    else expect(action).not.toHaveProperty('groupId');
  }
  const counted = { references: 0, dependencies: 0, addedConnector: false };
  stored.forEach((action, position) => {
    const live = boardStateAt(stored, position, WINDOW).live;
    if (action.type === 'wb_refer') {
      // The reference asked for every drawing of the list. What it keeps is the fold's
      // board at its position: every drawing on it (a connector's label is no drawing).
      const onBoard = [...live.values()]
        .filter((drawing) => drawing.kind !== 'label')
        .map((drawing) => drawing.id);
      expect([...(action.elementIds as string[])].sort()).toEqual([...onBoard].sort());
      expect(onBoard.length).toBeGreaterThan(0);
      counted.references += 1;
    } else if (action.type === 'wb_transform' || action.type === 'wb_delete') {
      expect(live.has(String(action.elementId))).toBe(true);
      counted.dependencies += 1;
    } else if (action.type === 'wb_draw_line' && action.from !== undefined) {
      expect([live.has(String(action.from)), live.has(String(action.to))]).toEqual([true, true]);
      counted.dependencies += 1;
      // The added connector joins the first two drawings of the board, `wb_1` and `wb_2`.
      if (action.from === 'wb_1' && action.to === 'wb_2' && action.elementId === 'wb_3') {
        counted.addedConnector = true;
      }
    }
  });
  return counted;
}

describe('P2b: the guard’s live board at each reference equals the fold’s, on every fixture', () => {
  it.each(FIXTURE_BOARDS.map((board) => [board.id, board] as const))('%s', (_id, board) => {
    expect(compareWithFold(board).references).toBeGreaterThan(0);
  });

  it('the corpus is a meaningful one (counted here, whatever ran before)', () => {
    expect(FIXTURE_BOARDS).toHaveLength(78);
    const total = { references: 0, dependencies: 0 };
    const withoutAddedConnector: string[] = [];
    let twoDrawings = 0;
    for (const board of FIXTURE_BOARDS) {
      const counted = compareWithFold(board);
      total.references += counted.references;
      total.dependencies += counted.dependencies;
      const drawings = board.input.filter((action) => action.type.startsWith('wb_draw_')).length;
      if (drawings >= 2) {
        twoDrawings += 1;
        if (!counted.addedConnector) withoutAddedConnector.push(board.id);
      }
    }
    // 43 boards hold two drawings or more and got the added connector. In four of them the
    // second drawing is refused, so the connector to it is refused too: a formula outside
    // the grammar (F-STRIP-01), and a connector to an unknown name (F-REF-01), to a later
    // drawing (F-REF-02) and to itself (F-CONN-01).
    expect(twoDrawings).toBe(43);
    expect(withoutAddedConnector).toEqual(['F-STRIP-01', 'F-REF-01', 'F-REF-02', 'F-CONN-01']);
    // The two fixtures write 284 board operations; with the 43 added connectors that is 327,
    // and a reference was asked after each one. Every reference is stored, because a drawing
    // is on the board before it. The stored dependencies are the 9 transforms, 4 deletes and
    // 1 connector of the fixtures that the guard keeps, and 39 added connectors.
    expect(total).toEqual({ references: 327, dependencies: 53 });
  });
});
