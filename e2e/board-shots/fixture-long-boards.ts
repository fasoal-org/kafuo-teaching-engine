/**
 * Long lecture boards for the expandable board (`BOARD_FIXTURE=long`): one board of 60
 * operations, about 3,000 units high, and one of 300 operations, about 20,000 units high.
 *
 * Deterministic and never stored, like `fixture-board-stage.ts`: the capture spec answers
 * the document read from memory. No provider is called and nothing here is authored
 * content. The sizes are test inputs, not limits.
 *
 * The boards are in the expandable format: every drawing carries a `groupId`, and some
 * steps hold a `wb_refer`. A player on the legacy runtime skips the references and draws
 * everything below the base sheet off the sheet, which is the reason these captures are
 * taken on the expandable runtime only.
 *
 * The same builder feeds the deterministic stress tests under `tests/`, so a capture and a
 * test look at the same boards. It imports nothing: plain data only.
 */
export const LONG_BOARD_STAGE_ID = 'stage-board-shots-long';

const NOW = 1_796_000_000_000;

export interface LongBoardAction {
  id: string;
  type: string;
  [key: string]: unknown;
}

export interface LongBoardOptions {
  /** Board operations between `wb_open` and `wb_clear`: drawings, references, a transform, a delete. */
  operations: number;
  /** The vertical distance from one operation's row to the next, in logical units. */
  rowHeight: number;
  /** Also draw one line from the top of the board to its bottom (a single very tall element). */
  spine?: boolean;
}

/** The 60-operation board: the ordinary long board. */
export const LONG_BOARD_60: LongBoardOptions = { operations: 60, rowHeight: 50 };
/** The 300-operation board: dense, far beyond one window, with one line down its whole height. */
export const LONG_BOARD_300: LongBoardOptions = { operations: 300, rowHeight: 66, spine: true };

/** The height the board reaches: the last row, its drawing and a margin. */
export function longBoardHeight(options: LongBoardOptions): number {
  return 24 + options.operations * options.rowHeight + 120;
}

const speech = (id: string, text: string): LongBoardAction => ({ id, type: 'speech', text });

/**
 * The stored action list of one long board: an opening line, `wb_open`, steps of three
 * operations each followed by a narration line, then `wb_clear`, `wb_close` and a closing
 * line. Operation `k` sits on row `k`; every tenth operation starts a new group.
 */
export function longBoardActions(options: LongBoardOptions): LongBoardAction[] {
  const { operations, rowHeight } = options;
  const actions: LongBoardAction[] = [speech('lb-s-open', 'نبدأ الحل على السبورة.')];
  actions.push({ id: 'lb-open', type: 'wb_open' });
  let minted = 0;
  const mint = () => `wb_${(minted += 1)}`;
  if (options.spine) {
    actions.push({
      id: 'lb-spine',
      type: 'wb_draw_line',
      elementId: mint(),
      groupId: 'wbg_1',
      startX: 16,
      startY: 12,
      endX: 16,
      endY: longBoardHeight(options) - 12,
      color: '#9ca3af',
      width: 2,
      style: 'dashed',
      points: ['', 'arrow'],
    });
    actions.push(speech('lb-s-spine', 'هذا الخط يمتد على طول السبورة.'));
  }
  /** The first drawing of each group, which a later reference of the group names. */
  const heads: string[] = [];
  let lastFormula = '';
  let lastLabel = '';
  for (let k = 0; k < operations; k += 1) {
    const y = 24 + k * rowHeight;
    const group = Math.floor(k / 10);
    const groupId = `wbg_${group + 1}`;
    const id = `lb-op-${k}`;
    const kind = k % 10;
    if (kind === 0) {
      const elementId = mint();
      heads[group] = elementId;
      actions.push({
        id,
        type: 'wb_draw_text',
        elementId,
        groupId,
        content: `الخطوة ${group + 1}: نبسّط الطرفين`,
        x: 520,
        y,
        width: 440,
        height: 44,
        fontSize: 22,
        color: '#1f2937',
      });
    } else if (kind === 1 || kind === 2 || kind === 5) {
      lastFormula = mint();
      actions.push({
        id,
        type: 'wb_draw_latex',
        elementId: lastFormula,
        groupId,
        latex: `${k + 2}x + ${group + 1} = ${3 * k + 5}`,
        x: 40,
        y,
        width: 360,
        height: 44,
      });
    } else if (kind === 3 || kind === 7) {
      lastLabel = mint();
      actions.push({
        id,
        type: 'wb_draw_text',
        elementId: lastLabel,
        groupId,
        content: `ملاحظة ${k}`,
        x: 620,
        y,
        width: 300,
        height: 40,
        fontSize: 18,
        color: '#2563eb',
      });
    } else if (kind === 4) {
      actions.push({
        id,
        type: 'wb_draw_line',
        elementId: mint(),
        groupId,
        startX: 440,
        startY: y + 8,
        endX: 600,
        endY: y + 8,
        color: '#333333',
        width: 2,
        style: 'solid',
        points: ['', 'arrow'],
      });
    } else if (kind === 6) {
      actions.push({
        id,
        type: 'wb_draw_shape',
        elementId: mint(),
        groupId,
        shape: 'circle',
        x: 470,
        y: y + 6,
        width: 16,
        height: 16,
        fillColor: '#dc2626',
      });
    } else if (kind === 8) {
      actions.push({
        id,
        type: 'wb_draw_table',
        elementId: mint(),
        groupId,
        x: 40,
        y,
        width: 360,
        height: Math.min(rowHeight - 4, 80),
        data: [
          ['x', `${k}`, `${k + 1}`],
          ['y', `${2 * k}`, `${2 * k + 2}`],
        ],
      });
    } else if (group === 1 && lastFormula) {
      // One transform and one delete on the whole board, both in its second group.
      actions.push({
        id,
        type: 'wb_transform',
        elementId: lastFormula,
        kind: 'equivalence',
        latex: `x = ${k}`,
      });
    } else if (group === 2 && lastLabel) {
      actions.push({ id, type: 'wb_delete', elementId: lastLabel });
    } else {
      // The explanation turns back to the heading of this group, or of the one before it.
      actions.push({ id, type: 'wb_refer', elementIds: [heads[group % 2 ? group - 1 : group]!] });
    }
    if (k % 3 === 2 || k === operations - 1) {
      actions.push(speech(`lb-s-${k}`, `نشرح السطر رقم ${k + 1}.`));
    }
  }
  actions.push({ id: 'lb-clear', type: 'wb_clear' });
  actions.push({ id: 'lb-close', type: 'wb_close' });
  actions.push(speech('lb-s-close', 'نرجع الآن للشريحة.'));
  return actions;
}

const theme = {
  backgroundColor: '#ffffff',
  themeColors: ['#5b9bd5', '#ed7d31', '#a5a5a5', '#ffc000', '#4472c4'],
  fontColor: '#333333',
  fontName: 'Microsoft Yahei',
};

function scene(sceneId: string, order: number, title: string, options: LongBoardOptions) {
  return {
    id: sceneId,
    stageId: LONG_BOARD_STAGE_ID,
    type: 'slide',
    title,
    order,
    createdAt: NOW,
    updatedAt: NOW,
    content: {
      type: 'slide',
      contentRole: 'explanation',
      canvas: {
        id: `canvas-${sceneId}`,
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme,
        elements: [
          {
            type: 'text',
            id: `${sceneId}-title`,
            content: `<p><strong>${title}</strong></p>`,
            left: 50,
            top: 40,
            width: 900,
            height: 80,
            rotate: 0,
            defaultFontName: 'Microsoft Yahei',
            defaultColor: '#333333',
          },
        ],
      },
    },
    actions: longBoardActions(options),
  };
}

/** The document read's body for the long-board Stage (the stored envelope). */
export function fixtureLongBoardsDocument() {
  return {
    dslVersion: '0.3.0',
    stage: {
      id: LONG_BOARD_STAGE_ID,
      name: 'Board shots: long boards',
      style: 'interactive',
      language: 'ar',
      textDirection: 'rtl',
      createdAt: NOW,
      updatedAt: NOW,
      generatedAgentConfigs: [{ id: 'agent-1', name: 'Agent 1', priority: 1 }],
    },
    outline: {
      createdAt: NOW,
      updatedAt: NOW,
      generationComplete: true,
      outlines: [],
    },
    scenes: [
      scene('lb-scene-60', 1, 'سبورة طويلة: ٦٠ عملية', LONG_BOARD_60),
      scene('lb-scene-300', 2, 'سبورة طويلة: ٣٠٠ عملية', LONG_BOARD_300),
    ],
  };
}
