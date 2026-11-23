import { describe, expect, it } from 'vitest';

import { screenLectureBoardSacredText } from '@/lib/server/teaching-package/lecture-board-sacred-screen';
import { shownQuotesIn } from '@/lib/server/teaching-package/sacred-text';

/**
 * Lecture whiteboard plan rev 4 W4 (§5.9, R3-10): a board that shows a verse or hadith
 * is removed before audio, with the slide's speech kept (D-5).
 */
const speech = (text: string) => ({ id: `s-${text.length}`, type: 'speech', text });
const text = (content: string) => ({ id: content, type: 'wb_draw_text', content, x: 60, y: 40 });
const latex = (value: string) => ({
  id: value,
  type: 'wb_draw_latex',
  latex: value,
  x: 60,
  y: 120,
});
const phase = (...drawings: Array<Record<string, unknown>>) => [
  speech('مقدمة الدرس'),
  { id: 'o', type: 'wb_open' },
  ...drawings,
  speech('نشرح الخطوة'),
  { id: 'c', type: 'wb_clear' },
  { id: 'x', type: 'wb_close' },
  { id: 'sp', type: 'spotlight', elementId: 'el-1' },
];
const kept = (scene: { actions?: unknown }) =>
  (scene.actions as Array<{ type: string }>).map((action) => action.type);

describe('screenLectureBoardSacredText', () => {
  it('keeps a physics or chemistry board with no quote unchanged', () => {
    const actions = phase(latex('F = ma'), text('القوة = الكتلة × التسارع'));
    const scene = { actions };
    expect(screenLectureBoardSacredText(scene, [])).toBe(false);
    expect(scene.actions).toBe(actions);
  });

  it('removes the whole board, keeping speech and cues, when a drawing shows a verse', () => {
    const scene = { actions: phase(text('﴿ وَجَعَلْنَا مِنَ الْمَاءِ كُلَّ شَيْءٍ حَيٍّ ﴾')) };
    expect(screenLectureBoardSacredText(scene, [])).toBe(true);
    expect(kept(scene)).toEqual(['speech', 'speech', 'spotlight']);
  });

  it('catches a hadith split across two drawings, and a verse introduction', () => {
    const split = {
      actions: phase(text('قال رسول الله ﷺ:'), text('«الطهور شطر الإيمان»')),
    };
    expect(screenLectureBoardSacredText(split, [])).toBe(true);
    expect(kept(split)).not.toContain('wb_draw_text');

    const intro = { actions: phase(text('قال تعالى: وأنزلنا الحديد فيه بأس شديد')) };
    expect(screenLectureBoardSacredText(intro, [])).toBe(true);
  });

  it('catches a source quote copied without its brackets', () => {
    const quotes = shownQuotesIn([
      '﴿ وَأَنزَلْنَا الْحَدِيدَ فِيهِ بَأْسٌ شَدِيدٌ وَمَنَافِعُ لِلنَّاسِ ﴾',
    ]);
    const scene = { actions: phase(text('وأنزلنا الحديد فيه بأس شديد ومنافع للناس')) };
    expect(screenLectureBoardSacredText({ actions: scene.actions }, [])).toBe(false);
    expect(screenLectureBoardSacredText(scene, quotes)).toBe(true);
  });

  it('leaves a Scene without a board, or without actions, alone', () => {
    expect(screenLectureBoardSacredText({ actions: [speech('﴿ آية ﴾')] }, [])).toBe(false);
    expect(screenLectureBoardSacredText({}, [])).toBe(false);
  });
});
