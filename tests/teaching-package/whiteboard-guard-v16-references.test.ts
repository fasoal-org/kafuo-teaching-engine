/**
 * The g5.v16 board guard and the lecture board validation screen together, for the
 * teaching-target reference `wb_refer` (vertical expandable whiteboard plan v1.4 §4.3;
 * review of P2b, findings 1 and 2).
 *
 * A reference the guard leaves out draws nothing and removes nothing: the board is kept,
 * the slide is recorded as `corrected`, never `partial` or `stripped`, and no strip is
 * logged. The real guard runs first and the real screen reads its findings.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logs = vi.hoisted(() => ({ warn: [] as string[] }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: (message: string) => logs.warn.push(message),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { boardFormatOf, type Action } from '@openmaic/dsl';
import { normalizeLectureBoard, type LectureBoardGuardFindings } from '@openmaic/generation';

import { screenLectureBoardValidation } from '@/lib/server/teaching-package/lecture-board-validation-screen';
import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import type { SceneVisualValidation } from '@/lib/types/stage';

type TestScene = {
  id: string;
  content: unknown;
  actions: unknown[];
  visualValidation?: SceneVisualValidation;
};

const BOOK = ['مثال: y = 2x + 3 معادلة مستقيم ميله 2'];
const say = (id: string) => ({ id, type: 'speech', text: 'نشرح هذه الخطوة على السبورة.' });
const formula = (name: string) => ({
  id: `id_${name}`,
  type: 'wb_draw_latex',
  elementId: name,
  latex: 'y = 2x + 3',
  x: 60,
  y: 40,
  width: 400,
  height: 80,
});
const refer = (name: string) => ({ id: `ref_${name}`, type: 'wb_refer', elementId: name });
const typesOf = (actions: unknown[]) => actions.map((action) => (action as { type: string }).type);

/** The model's reply through the real guard, then the real screen in `enforce` mode. */
function guardThenScreen(reply: unknown[]) {
  let findings: LectureBoardGuardFindings = { codes: [] };
  const actions = normalizeLectureBoard(reply as Action[], {
    eligible: true,
    profile: 'g5.v16',
    onBoardFindings: (found) => {
      findings = found;
    },
  }) as unknown[];
  const scene: TestScene = { id: 'scene-1', content: { type: 'slide', elements: [] }, actions };
  const guarded = [...actions];
  const outcome = screenLectureBoardValidation(scene, {
    mode: 'enforce',
    sourceTexts: BOOK,
    subjectCode: 'MATH',
    guardFindings: findings,
  });
  return { findings, scene, guarded, outcome };
}

beforeEach(() => {
  logs.warn = [];
});

describe('a reference the guard leaves out, through the real screen', () => {
  it('a board whose only finding is a dropped reference is `corrected`: the board stays and no strip is logged', () => {
    const { findings, scene, guarded, outcome } = guardThenScreen([
      say('s0'),
      formula('a'),
      say('s1'),
      refer('gone'),
      say('s2'),
    ]);
    // The guard: nothing removed, one correction, the board as written.
    expect(findings.codes).toEqual([]);
    expect(findings.details!.map((d) => [d.code, d.rule, d.outcome])).toEqual([
      ['WB_REF_UNKNOWN', 'ref.unknown', 'corrected'],
    ]);
    // The board closes after the speech of its drawing: the reference that went does not
    // keep it open for its own speech.
    expect(typesOf(guarded)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
      'speech',
    ]);
    // The screen: `corrected`, not `partial`, and the board is not touched.
    expect(outcome).toBe('corrected');
    expect(scene.actions).toEqual(guarded);
    expect(scene.visualValidation!.board).toMatchObject({
      outcome: 'corrected',
      codes: [],
      evidence: [{ source: 'guard', code: 'WB_REF_UNKNOWN', outcome: 'corrected' }],
    });
    expect(scene.visualValidation!.board).not.toHaveProperty('removed');
    expect(logs.warn.filter((line) => line.startsWith('LECTURE_BOARD_'))).toEqual([
      'LECTURE_BOARD_CORRECTED codes= source=guard',
    ]);
  });

  it('a reference before the first drawing, then a slide cue: the board after the cue is kept, `corrected`', () => {
    const { findings, scene, guarded, outcome } = guardThenScreen([
      say('s0'),
      refer('a'),
      say('s1'),
      { id: 'cue', type: 'spotlight', elementId: 'el_1' },
      say('s2'),
      formula('a'),
      say('s3'),
    ]);
    expect(findings.codes).toEqual([]);
    expect(findings.details!.map((d) => [d.actionIndex, d.code, d.rule, d.outcome])).toEqual([
      [1, 'WB_REF_FORWARD', 'ref.forward', 'corrected'],
    ]);
    expect(findings.removedBoard).toBeUndefined();
    expect(typesOf(guarded)).toEqual([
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
    expect(outcome).toBe('corrected');
    expect(scene.actions).toEqual(guarded);
    expect(scene.visualValidation!.board).toMatchObject({ outcome: 'corrected', codes: [] });
    expect(logs.warn.join('\n')).not.toContain('LECTURE_BOARD_STRIPPED');
    expect(logs.warn.join('\n')).not.toContain('LECTURE_BOARD_PARTIAL');
  });

  it('a reply whose only board actions are references has no board: nothing is recorded as stripped', () => {
    const { findings, scene, outcome } = guardThenScreen([say('s0'), refer('x'), say('s1')]);
    expect(findings.codes).toEqual([]);
    expect(findings.removedBoard).toBeUndefined();
    expect(typesOf(scene.actions)).toEqual(['speech', 'speech']);
    expect(outcome).toBe('pass');
    expect(scene.visualValidation?.board).toBeUndefined();
    expect(logs.warn.filter((line) => line.startsWith('LECTURE_BOARD_'))).toEqual([]);
  });
});

// P2c (plan v1.4 §4.4.1). Between P2b and P2c a stored reference stood on a board whose
// drawings had no group id, which the checker reads as a mixed format (`WB_GROUP_INVALID`).
// The guard now writes the minted group id on every drawing, so that state ends.
describe('a reference the guard keeps, through the real screen', () => {
  it('the board is in the expandable format, and the checker has no format or group finding', () => {
    const { findings, scene, guarded, outcome } = guardThenScreen([
      say('s0'),
      formula('a'),
      say('s1'),
      refer('a'),
      say('s2'),
    ]);
    // The guard: nothing removed and nothing listed. The one drawing had no group name,
    // which is counted (routine) and is no detail.
    expect(findings).toEqual({
      codes: [],
      summary: [
        {
          code: 'WB_GROUP_FALLBACK',
          count: 1,
          rules: ['group.missing'],
          elementIds: ['wb_1'],
          outcome: 'corrected',
        },
      ],
    });
    // The stored board: the drawing with its two minted ids, and the reference by that id.
    const board = (guarded as Record<string, unknown>[]).filter((action) =>
      String(action.type).startsWith('wb_'),
    );
    expect(board.map((action) => action.type)).toEqual([
      'wb_open',
      'wb_draw_latex',
      'wb_refer',
      'wb_clear',
      'wb_close',
    ]);
    expect(board[1]).toMatchObject({ elementId: 'wb_1', groupId: 'wbg_1' });
    expect(board[2]).toMatchObject({ elementIds: ['wb_1'] });
    expect(board[2]).not.toHaveProperty('groupId');
    expect(boardFormatOf(guarded as never)).toBe('expandable');
    // The screen: a routine count alone flags nothing, and the checker passes the board. No
    // board record, no warning, and `WB_GROUP_INVALID` nowhere in what the screen stored.
    expect(outcome).toBe('pass');
    expect(scene.actions).toEqual(guarded);
    expect(scene.visualValidation?.board).toBeUndefined();
    expect(JSON.stringify(scene.visualValidation ?? {})).not.toContain('WB_GROUP_INVALID');
    expect(logs.warn.join('\n')).not.toMatch(/WB_GROUP_INVALID|LECTURE_BOARD_/);
  });
});

// Review of P2c, finding 4. The diagrams of two groups are compared where a line appears or
// moves, and also where one leaves the board: the Whiteboard Checker reads the board after
// every delete, so the guard must read that moment too, or it stores a pair it never names.
describe('the guard and the Whiteboard Checker read the diagrams of two groups at the same moments', () => {
  const lineOf = (name: string, group: string, startX: number, y: number, endX: number) => ({
    id: `id_${name}`,
    type: 'wb_draw_line',
    elementId: name,
    groupId: group,
    startX,
    startY: y,
    endX,
    endY: y,
  });

  it('a delete leaves one line of a diagram alone on another diagram: the guard reports the pair the checker flags', () => {
    let findings: LectureBoardGuardFindings = { codes: [] };
    const guarded = normalizeLectureBoard(
      [
        say('s0'),
        // The diagram `one`: its hull is x 99–201, y 299–501.
        lineOf('a1', 'one', 100, 300, 200),
        lineOf('a2', 'one', 100, 500, 200),
        say('s1'),
        lineOf('b1', 'two', 420, 305, 600),
        say('s2'),
        // With `b1` the hull of `two` shares 52 × 2 with the first hull: not material.
        lineOf('b2', 'two', 150, 305, 400),
        say('s3'),
        // Without `b1` the group is the one line `b2`, and 52 units of it lie on the hull.
        { id: 'id_del', type: 'wb_delete', elementId: 'b1' },
        say('s4'),
        {
          id: 'id_f',
          type: 'wb_draw_latex',
          elementId: 'f',
          latex: 'y = 2x + 3',
          x: 60,
          y: 700,
          width: 400,
          height: 80,
        },
        say('s5'),
      ] as unknown as Action[],
      {
        eligible: true,
        profile: 'g5.v16',
        onBoardFindings: (found) => {
          findings = found;
        },
      },
    ) as unknown[];
    // The guard: nothing removed, nothing moved, and the one line named with the diagram.
    expect(findings.codes).toEqual([]);
    const named = (findings.details ?? []).map((detail) => [
      detail.code,
      detail.rule,
      detail.corrected?.elementIds,
    ]);
    expect(named).toEqual([['WB_LAYOUT_UNRESOLVED', 'layout.diagram-overlap', ['wb_4', 'wb_1']]]);
    const stored = (guarded as Record<string, unknown>[]).filter(
      (action) => action.type === 'wb_draw_line',
    );
    expect(stored.map((action) => [action.elementId, action.startX, action.endX])).toEqual([
      ['wb_1', 100, 200],
      ['wb_2', 100, 200],
      ['wb_3', 420, 600],
      ['wb_4', 150, 400],
    ]);
    // The checker, on what the guard stored: the same line, by the line-on-a-diagram test.
    const occlusion = validateBoardActions(guarded as BoardActionInput[], {
      sourceTexts: [],
      cursorLayout: true,
      compareBasis: true,
      materialOverlap: true,
      boardCheckerOnly: true,
    }).findings.filter((finding) => finding.code === 'WB_LAYOUT_OCCLUSION');
    expect(occlusion).toHaveLength(1);
    expect(occlusion[0]!.pairs?.map((pair) => [pair.a, pair.b, pair.predicate])).toEqual([
      ['wb_4', 'wb_1', 'stroke-hull'],
    ]);
  });
});
