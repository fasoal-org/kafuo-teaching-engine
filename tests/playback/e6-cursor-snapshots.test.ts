import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GTP Fix Plan V1.1 E6 (L3 snapshots), with E5 WB08 and WB10 at cursors.
 *
 * - WB08 invariant: at every speech cursor, the board a jump rebuilds (silent prefix
 *   replay) deep-equals the board linear play had when that speech's step had landed,
 *   minus formation-only fields; the marks are the same too. The scene covers progressive
 *   construction (a formed formula), a connector, a move (`geometric`) and a representation
 *   transform, selective removal (`wb_delete`, which erases the bound connector, E7), a
 *   reused spot, a clear, a close and slide marks.
 * - WB10: dense-board overlap is checked on the elements ON the board at each cursor.
 * - The snapshot writer (`GTP_E6_SNAPSHOT_DIR=<dir>`) writes one JSON per cursor for the
 *   PNG capture (`eval/lecture-snapshots/capture-cursors.ts`). No AI vision call.
 */
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: { get: () => ({ success: false }) },
  }),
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

import { endLectureBoard } from '@/lib/action/lecture-board';
import {
  cursorOverlapPairs,
  cursorPhaseOverlapPairs,
  layoutFindings,
} from '@/lib/server/teaching-package/visual-validation/board-layout';
import {
  boardPhases,
  type BoardActionInput,
} from '@/lib/server/teaching-package/visual-validation/types';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';

import {
  linearSnapshots,
  seekSnapshots,
  speechCursors,
  type CursorSnapshot,
} from './cursor-snapshots';

const speech = (id: string, words = 6): Action =>
  ({
    id,
    type: 'speech',
    text: `${id} ${Array.from({ length: words }, () => 'word').join(' ')}`,
  }) as Action;
const act = (id: string, type: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type, ...extra }) as unknown as Action;
const text = (id: string, content: string, x: number, y: number): Action =>
  act(id, 'wb_draw_text', {
    elementId: id,
    content,
    x,
    y,
    width: 300,
    height: 60,
    fontSize: 24,
  });

/** Every construction the plan names for L3 snapshots, in one scene. */
const SCENE: Action[] = [
  speech('s0'),
  act('mark', 'annotate', { elementId: 'el-1', mark: 'underline' }),
  act('show', 'reveal', { elementIds: ['el-2'] }),
  speech('s1'),
  act('open', 'wb_open'),
  act('wb_1', 'wb_draw_latex', {
    elementId: 'wb_1',
    latex: 'y = 3(0) + 8 = 8',
    x: 60,
    y: 40,
    formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
  }),
  text('wb_2', 'نقطة البداية', 60, 200),
  speech('s2', 20),
  act('wb_3', 'wb_draw_line', {
    elementId: 'wb_3',
    from: 'wb_1',
    to: 'wb_2',
    relation: 'procedural',
    label: 'نعوض',
    startX: 0,
    startY: 0,
    endX: 10,
    endY: 10,
    points: ['', 'arrow'],
  }),
  speech('s3'),
  act('move', 'wb_transform', { elementId: 'wb_2', kind: 'geometric', dx: 400, dy: 0 }),
  speech('s4'),
  act('rep', 'wb_transform', { elementId: 'wb_1', kind: 'representation', latex: 'y = 8' }),
  speech('s5'),
  act('erase', 'wb_delete', { elementId: 'wb_2' }),
  speech('s6'),
  text('wb_4', 'سطر جديد', 60, 200),
  speech('s7'),
  act('clear', 'wb_clear'),
  speech('s8'),
  act('close', 'wb_close'),
  speech('s9'),
  act('spot', 'spotlight', { elementId: 'el-1' }),
  speech('s10'),
];

/** A seeded dense board: two lines in one place at s1; the first erased before s2. */
const DENSE: Action[] = [
  speech('d0'),
  act('open', 'wb_open'),
  text('wb_1', 'السطر الأول من الحل', 60, 40),
  text('wb_2', 'السطر الثاني من الحل', 60, 60),
  speech('d1', 20),
  act('erase', 'wb_delete', { elementId: 'wb_1' }),
  speech('d2'),
];

const ids = (snapshot: CursorSnapshot) => snapshot.elements.map((element) => element.id);
const byId = (snapshot: CursorSnapshot, id: string) =>
  snapshot.elements.find((element) => element.id === id);
const at = (snapshots: CursorSnapshot[], actionId: string) =>
  snapshots.find((snapshot) => snapshot.actionId === actionId)!;

describe('GTP V1.1 E6: per-cursor lecture snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  });
  afterEach(() => {
    endLectureBoard();
    vi.useRealTimers();
  });

  it('reads the board, marks and live effects at every speech cursor', async () => {
    const seek = await seekSnapshots(SCENE);
    expect(seek.map((snapshot) => snapshot.actionId)).toEqual(
      speechCursors(SCENE).map((index) => SCENE[index]!.id),
    );
    // Progressive construction, then the connector with its owned label.
    expect(ids(at(seek, 's2'))).toEqual(['wb_1', 'wb_2']);
    expect(ids(at(seek, 's3'))).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    // The move: wb_2 stands 400 px right and the bound connector follows it.
    expect(byId(at(seek, 's4'), 'wb_2')).toMatchObject({ left: 460, top: 200 });
    expect(byId(at(seek, 's4'), 'wb_3')).not.toEqual(byId(at(seek, 's3'), 'wb_3'));
    // The representation transform replaces the formula in place.
    expect(byId(at(seek, 's5'), 'wb_1')).toMatchObject({ latex: 'y = 8' });
    // Selective removal erases the bound connector and its label (E7).
    expect(ids(at(seek, 's6'))).toEqual(['wb_1']);
    expect(ids(at(seek, 's7'))).toEqual(['wb_1', 'wb_4']);
    expect(at(seek, 's8')).toMatchObject({ open: true, elements: [] });
    expect(at(seek, 's9').open).toBe(false);
    // Slide marks before the board, an effect alive at the last cursor.
    expect(at(seek, 's1').marks.revealedElementIds).toEqual(['el-2']);
    expect(at(seek, 's1').marks.annotations.map((mark) => mark.elementId)).toEqual(['el-1']);
    expect(at(seek, 's10').effects).toEqual([
      { index: 22, id: 'spot', type: 'spotlight', elementId: 'el-1' },
    ]);
  });

  it('WB08: a jump to every speech rebuilds the board linear play had (minus formation)', async () => {
    const linear = await linearSnapshots(SCENE);
    const seek = await seekSnapshots(SCENE);
    expect(seek.length).toBe(linear.length);
    // Not vacuous: linear play really built (and changed) the board.
    expect(ids(at(linear, 's3'))).toEqual(['wb_1', 'wb_2', 'wb_3', 'wb_3_label']);
    expect(byId(at(linear, 's4'), 'wb_2')).toMatchObject({ left: 460 });
    expect(ids(at(linear, 's7'))).toEqual(['wb_1', 'wb_4']);
    for (const [k, snapshot] of seek.entries()) {
      const played = linear[k]!;
      expect({ cursor: snapshot.actionId, open: snapshot.open }).toEqual({
        cursor: played.actionId,
        open: played.open,
      });
      expect({ cursor: snapshot.actionId, elements: snapshot.elements }).toEqual({
        cursor: played.actionId,
        elements: played.elements,
      });
      expect({ cursor: snapshot.actionId, marks: snapshot.marks }).toEqual({
        cursor: played.actionId,
        marks: played.marks,
      });
    }
  });

  it('WB10: dense-board overlap at the cursor where both lines are on the board only', async () => {
    const seek = await seekSnapshots(DENSE);
    expect(seek.map((snapshot) => cursorOverlapPairs(snapshot.elements))).toEqual([
      [],
      [['wb_1', 'wb_2']],
      [],
    ]);
    // The server's per-cursor read finds the same pair from the actions alone.
    const [phase] = boardPhases(DENSE as unknown as BoardActionInput[]);
    expect(cursorPhaseOverlapPairs(phase!)).toEqual([['wb_1', 'wb_2']]);
  });

  it('WB10: a spot freed by wb_delete is not dense at any cursor, nor for the g5.v16 screen', async () => {
    const seek = await seekSnapshots(SCENE);
    for (const snapshot of seek) {
      expect({ cursor: snapshot.actionId, pairs: cursorOverlapPairs(snapshot.elements) }).toEqual({
        cursor: snapshot.actionId,
        pairs: [],
      });
    }
    // The enforce screen's V7 reads the board per cursor too (lead ruling, 6 Dec): the
    // erased wb_2 and its replacement wb_4 are never on the board together.
    const [phase] = boardPhases(SCENE as unknown as BoardActionInput[]);
    expect(cursorPhaseOverlapPairs(phase!)).toEqual([]);
    expect(layoutFindings(phase!, { cursor: true }).map((item) => item.code)).not.toContain(
      'WB_LAYOUT_OVERLAP',
    );
  });

  it.runIf(Boolean(process.env.GTP_E6_SNAPSHOT_DIR))(
    'writes one JSON snapshot per cursor for the PNG capture',
    async () => {
      const dir = String(process.env.GTP_E6_SNAPSHOT_DIR);
      for (const [name, actions] of [
        ['scene', SCENE],
        ['dense', DENSE],
      ] as const) {
        const out = join(dir, name);
        mkdirSync(out, { recursive: true });
        for (const snapshot of await seekSnapshots(actions)) {
          const file = `cursor-${String(snapshot.cursor).padStart(2, '0')}-${snapshot.actionId}.json`;
          writeFileSync(
            join(out, file),
            JSON.stringify(
              { ...snapshot, actions, overlaps: cursorOverlapPairs(snapshot.elements) },
              null,
              2,
            ),
          );
        }
      }
    },
  );
});
