/**
 * GTP DG1-WP4 T5 (closes D-12 for FR-DG1-07; owner, 5 Dec 2026, d-2 (b): built at the
 * landing): the package reviewer reads what the lecture board writes. Spec: workspace
 * `docs/frds/kafuo-global-teaching-performance-dg1-wp4-evidence-2026-12-04.md` §5.3
 * (rows R1–R4; R7 is the paid live review, merged into the run-2 reviewer check P-2).
 */
import { describe, expect, it } from 'vitest';

import {
  sceneToReviewSlide,
  slideInputDigest,
} from '@/lib/server/teaching-package/package-review-input';
import { renderSlidesBlock } from '@/lib/server/teaching-package/package-review-prompt';
import { lectureBoardLines } from '@/lib/whiteboard/lecture-board-text';
import type { AppScene } from '@/lib/types/stage';

const RIGHT_SLOPE = 'm = \\frac{y_2 - y_1}{x_2 - x_1}';
const WRONG_SLOPE = 'm = \\frac{x_2 - x_1}{y_2 - y_1}';

function slide(actions: unknown[], id = 'scene-slope'): AppScene {
  return {
    id,
    order: 3,
    title: 'ميل المستقيم',
    type: 'slide',
    content: {
      type: 'slide',
      contentRole: 'explanation',
      canvas: {
        elements: [
          {
            id: 'e1',
            type: 'text',
            content: '<p>الميل يساوي فرق الصادات على فرق السينات</p>',
          },
        ],
      },
    },
    sourceContentUnitIds: ['unit-slope'],
    actions,
  } as unknown as AppScene;
}

const speech = (id: string, text: string) => ({ id, type: 'speech', text });

const boardScene = (latex: string) =>
  slide([
    speech('s1', 'نكتب قانون الميل على السبورة.'),
    { id: 'o', type: 'wb_open' },
    { id: 't', type: 'wb_draw_text', content: '<p>قانون <b>الميل</b></p>', x: 10, y: 10 },
    { id: 'l', type: 'wb_draw_latex', latex, x: 10, y: 60 },
    {
      id: 'tb',
      type: 'wb_draw_table',
      data: [
        ['x', 'y'],
        ['1', '3'],
      ],
      x: 10,
      y: 120,
    },
    speech('s2', 'هذا هو القانون.'),
    { id: 'c', type: 'wb_close' },
  ]);

describe('GTP DG1-WP4 T5: board text in the package reviewer input', () => {
  it('R1: the review slide carries the board lines in action order, tags stripped', () => {
    const reviewed = sceneToReviewSlide(boardScene(RIGHT_SLOPE));
    expect(reviewed.board).toEqual(['قانون الميل', `LaTeX: ${RIGHT_SLOPE}`, 'x | y', '1 | 3']);
    // The narration is unchanged: speech only, never the board.
    expect(reviewed.narration).toBe('نكتب قانون الميل على السبورة.\nهذا هو القانون.');
  });

  it('R2: a board-free slide has no board field, so its review input and digest stay as before', () => {
    const plain = slide([speech('s1', 'الميل يساوي فرق الصادات على فرق السينات.')]);
    const reviewed = sceneToReviewSlide(plain);
    expect('board' in reviewed).toBe(false);
    // Adding a non-drawing board action (open/close only) writes nothing, so nothing changes.
    const openClose = slide([
      speech('s1', 'الميل يساوي فرق الصادات على فرق السينات.'),
      { id: 'o', type: 'wb_open' },
      { id: 'c', type: 'wb_close' },
    ]);
    expect(slideInputDigest(openClose)).toBe(slideInputDigest(plain));
    // A board slide's digest differs (one extra review, failing safe).
    expect(slideInputDigest(boardScene(RIGHT_SLOPE))).not.toBe(slideInputDigest(plain));
  });

  it('R3: the LECTURE BOARD section is printed only for a board slide, after the visible text', () => {
    const plain = sceneToReviewSlide(slide([speech('s1', 'نص')], 'scene-plain'));
    const board = sceneToReviewSlide(boardScene(RIGHT_SLOPE));
    const block = renderSlidesBlock([plain, board]);
    const [plainPart, boardPart] = block.split('<<SLIDE id=').slice(1);
    expect(plainPart).not.toContain('LECTURE BOARD');
    expect(boardPart).toContain('LECTURE BOARD (written while the teacher speaks;');
    expect(boardPart.indexOf('VISIBLE TEXT:')).toBeLessThan(boardPart.indexOf('LECTURE BOARD'));
    expect(boardPart.indexOf('LECTURE BOARD')).toBeLessThan(boardPart.indexOf('NARRATION:'));
  });

  it('R4: a seeded wrong board formula reaches the reviewer verbatim under its slide id', () => {
    const block = renderSlidesBlock([sceneToReviewSlide(boardScene(WRONG_SLOPE))]);
    const part = block.slice(block.indexOf('<<SLIDE id=scene-slope'));
    expect(part).toContain(`LaTeX: ${WRONG_SLOPE}`);
    expect(part).not.toContain(RIGHT_SLOPE);
  });

  it('the shared helper reads the same lines the answer guard reads (raw values)', () => {
    expect(lectureBoardLines(boardScene(RIGHT_SLOPE).actions)).toEqual([
      { kind: 'text', value: '<p>قانون <b>الميل</b></p>' },
      { kind: 'latex', value: RIGHT_SLOPE },
      { kind: 'row', value: 'x | y' },
      { kind: 'row', value: '1 | 3' },
    ]);
    expect(lectureBoardLines(undefined)).toEqual([]);
  });
});
