/**
 * GTP DG4-L6 (G-8, W5-3): the g5.v16 board additions are learner-visible text, so the
 * readers that judge what a slide shows read them: a connector's `label` (T1) is a board
 * line for the answer guard and the package reviewer (`lectureBoardLines`) and a shown
 * text for the sacred screen. A board without them reads exactly as before.
 */
import { describe, expect, it } from 'vitest';

import { sceneToReviewSlide } from '@/lib/server/teaching-package/package-review-input';
import { shownSceneTexts } from '@/lib/server/teaching-package/sacred-text';
import type { AppScene } from '@/lib/types/stage';
import { lectureBoardLines } from '@/lib/whiteboard/lecture-board-text';

const LABEL = '«نطرح أربعة»';
const sceneWith = (actions: unknown[]) =>
  ({
    id: 's1',
    order: 1,
    title: 'المعادلة',
    type: 'slide',
    content: { type: 'slide', canvas: { elements: [] } },
    actions,
  }) as unknown as AppScene;

const BOARD = [
  { id: 'a1', type: 'speech', text: 'نحل المعادلة.' },
  { id: 'a2', type: 'wb_draw_latex', elementId: 'wb_1', latex: '2x + 4 = 10', x: 60, y: 40 },
  { id: 'a3', type: 'wb_draw_latex', elementId: 'wb_2', latex: '2x = 6', x: 60, y: 120 },
];
const CONNECTOR = {
  id: 'a4',
  type: 'wb_draw_line',
  elementId: 'wb_3',
  from: 'wb_1',
  to: 'wb_2',
  label: LABEL,
  startX: 472,
  startY: 80,
  endX: 472,
  endY: 160,
};
const PLAIN_LINE = { ...CONNECTOR, label: undefined, from: undefined, to: undefined };

describe('connector labels are read as board text (DG4-L6 T1)', () => {
  it('lectureBoardLines: the label is a text line; a plain line adds nothing', () => {
    expect(lectureBoardLines([...BOARD, CONNECTOR]).at(-1)).toEqual({ kind: 'text', value: LABEL });
    expect(lectureBoardLines([...BOARD, PLAIN_LINE])).toEqual(lectureBoardLines(BOARD));
  });

  it('the sacred-text shown texts and the reviewer board text include the label', () => {
    expect(shownSceneTexts([sceneWith([...BOARD, CONNECTOR]) as never]).join('\n')).toContain(
      LABEL,
    );
    const review = sceneToReviewSlide(sceneWith([...BOARD, CONNECTOR])) as unknown as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(review)).toContain(LABEL);
    const plain = sceneToReviewSlide(sceneWith([...BOARD, PLAIN_LINE]));
    expect(plain).toEqual(sceneToReviewSlide(sceneWith(BOARD)));
  });
});

describe('wb_transform results are read as board text (DG4-L6 T3)', () => {
  const RESULT = 'النتيجة النهائية للتحويل';
  const TRANSFORM = {
    id: 'a5',
    type: 'wb_transform',
    elementId: 'wb_1',
    kind: 'representation',
    content: RESULT,
  };

  it('lectureBoardLines, the sacred-text shown texts and the reviewer read the result', () => {
    expect(lectureBoardLines([TRANSFORM]).at(-1)).toEqual({ kind: 'text', value: RESULT });
    const formula: { type: string; latex: string } = {
      type: 'wb_transform',
      latex: '0.75',
    };
    expect(lectureBoardLines([formula])).toEqual([{ kind: 'latex', value: '0.75' }]);
    expect(shownSceneTexts([sceneWith([...BOARD, TRANSFORM]) as never]).join('\n')).toContain(
      RESULT,
    );
    expect(shownSceneTexts([sceneWith(BOARD) as never]).join('\n')).not.toContain(RESULT);
    expect(JSON.stringify(sceneToReviewSlide(sceneWith([...BOARD, TRANSFORM])))).toContain(RESULT);
  });
});
