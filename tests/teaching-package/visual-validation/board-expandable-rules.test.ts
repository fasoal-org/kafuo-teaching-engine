/**
 * The Whiteboard Checker on a board in the expandable format: the format rule, the group
 * rule, the reference rule and the vertical bound.
 *
 * A phase is read from its stored board actions alone. Every drawing with a valid group id:
 * expandable. No `groupId` and no `wb_refer`: legacy, with today's rules and results.
 * Anything else: an invalid mix, flagged `WB_GROUP_INVALID` and checked under the
 * expandable rules. The boards and what each must give are hand-written
 * (`tests/fixtures/whiteboard-expandable/checker-boards.json`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  boardPhases,
  isExpandablePhase,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';
import {
  BOARD_CHECKER_CODES,
  isBoardCheckerCode,
  validateBoardActions,
} from '@/lib/server/teaching-package/visual-validation/validate-board';

import { boardInputOf, FIXTURES } from './fixture-loader';

interface BoardCase {
  name: string;
  actions: BoardActionInput[];
  formats?: string[];
  codes: Record<string, string[]>;
}

const boards = JSON.parse(
  readFileSync(
    join(process.cwd(), 'tests/fixtures/whiteboard-expandable/checker-boards.json'),
    'utf8',
  ),
) as { format: BoardCase[]; references: BoardCase[] };

/** The checked board's options (the g5.v16 enforce screen). */
const CHECKED = {
  sourceTexts: [],
  cursorLayout: true,
  compareBasis: true,
  materialOverlap: true,
  boardCheckerOnly: true,
} as const;

/** The codes these cases are about; a graph rule's own reading of a lone line is not. */
const WATCHED = [
  'WB_GROUP_INVALID',
  'WB_REFER_TARGET_INVALID',
  'WB_LAYOUT_OCCLUSION',
  'WB_LAYOUT_OVERLAP',
  'WB_TRANSFORM_GEOMETRY',
  'WB_REF_UNKNOWN',
  'WB_TRANSFORM_TARGET_KIND',
];

const watched = (actions: BoardActionInput[]): Record<string, string[]> =>
  Object.fromEntries(
    validateBoardActions(actions, CHECKED)
      .findings.filter((item) => WATCHED.includes(item.code))
      .map((item) => [item.code, item.drawingIds]),
  );

describe('the format rule', () => {
  it.each(boards.format)('$name', (board) => {
    expect(boardPhases(board.actions).map((phase) => phase.format ?? 'legacy')).toEqual(
      board.formats,
    );
    expect(watched(board.actions)).toEqual(board.codes);
  });

  it('a legacy-format phase is read exactly as before: no format, no stored operations', () => {
    const [legacy] = boardPhases(boards.format[1]!.actions);
    expect(Object.keys(legacy!).sort()).toEqual(['items', 'teachingPoints']);
    expect(isExpandablePhase(legacy!)).toBe(false);
    // Every seeded fixture of the repository is in the legacy format.
    for (const entry of FIXTURES.filter((fixture) => fixture.actions || fixture.guarded)) {
      for (const phase of boardPhases(boardInputOf(entry))) {
        expect([entry.id, phase.format, phase.operations]).toEqual([
          entry.id,
          undefined,
          undefined,
        ]);
      }
    }
  });

  it('a phase that is not in the legacy format carries its stored board actions, in order', () => {
    const [phase] = boardPhases(boards.references[0]!.actions);
    expect(phase!.format).toBe('expandable');
    expect(phase!.operations!.map((entry) => [entry.position, entry.action.type])).toEqual([
      [0, 'wb_open'],
      [1, 'wb_draw_latex'],
      [3, 'wb_draw_latex'],
      [4, 'wb_refer'],
      [6, 'wb_clear'],
    ]);
    // A reference is no drawing: the items a rule reads are the two formulas.
    expect(phase!.items.map((item) => item.id)).toEqual(['wb_1', 'wb_2']);
  });

  it('a phase with nothing but a reference is still a phase, so its rules run', () => {
    const phases = boardPhases(boards.format[5]!.actions);
    expect(phases).toHaveLength(1);
    expect(phases[0]!.items).toEqual([]);
    expect(phases[0]!.format).toBe('mixed');
  });
});

describe('references and groups', () => {
  it.each(boards.references)('$name', (board) => {
    expect(boardPhases(board.actions).every(isExpandablePhase)).toBe(true);
    expect(watched(board.actions)).toEqual(board.codes);
  });

  it('a reference flags only: the board, its verdict and its other findings are those of the board without it', () => {
    const board = boards.references[1]!;
    const result = validateBoardActions(board.actions, CHECKED);
    expect(result.verdict).toBe('fail');
    const without = board.actions.filter((action) => (action.type as string) !== 'wb_refer');
    expect(validateBoardActions(without, CHECKED).findings).toEqual(
      result.findings.filter((item) => item.code !== 'WB_REFER_TARGET_INVALID'),
    );
  });

  it('the three codes are the Whiteboard Checker’s, kept by the checker-only screen', () => {
    for (const code of ['WB_LAYOUT_OCCLUSION', 'WB_REFER_TARGET_INVALID', 'WB_GROUP_INVALID']) {
      expect(BOARD_CHECKER_CODES.has(code)).toBe(true);
      expect(isBoardCheckerCode(code)).toBe(true);
    }
  });

  it('no rule of the checker reads the size of a number: a board far below the first sheet gives nothing', () => {
    const far: BoardActionInput[] = [
      { id: 'a0', type: 'wb_open' },
      ...[0, 1, 2].map(
        (row) =>
          ({
            id: `l${row}`,
            type: 'wb_draw_latex',
            elementId: `wb_${row + 1}`,
            groupId: 'wbg_1',
            latex: 'y = 5',
            x: 60,
            y: 90000 + row * 100,
            width: 400,
            height: 80,
          }) as unknown as BoardActionInput,
      ),
      { id: 's', type: 'speech', text: 'شرح' } as BoardActionInput,
      { id: 'c', type: 'wb_clear' },
      { id: 'z', type: 'wb_close' },
    ] as BoardActionInput[];
    expect(validateBoardActions(far, CHECKED).findings).toEqual([]);
  });
});
