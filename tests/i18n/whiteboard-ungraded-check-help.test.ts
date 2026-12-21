// Code review fix CR-08 (20 Dec 2026): the staff help beside an ungraded thinking pause
// says only what the editor can really do. It no longer offers «regenerate the episode»:
// a rewrite of an episode that holds a saved pause is refused unless it is a line-colour
// repair (`whiteboard-episode/edit.ts`), so the offer could cost a paid call and leave the
// same problem. The protections themselves are unchanged.
import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isBoardReviewIssue } from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import { WHITEBOARD_UNGRADED_CHECK } from '@/lib/types/stage';

const dir = 'lib/i18n/locales/';
const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
const locale = (name: string) =>
  JSON.parse(readFileSync(dir + name, 'utf8')) as {
    edit: { whiteboard: Record<string, string> };
    activity: { hold: Record<string, string> };
  };
const help = (name: string) => locale(name).edit.whiteboard.ungradedCheckHelp!;

describe('the staff help of an ungraded thinking pause', () => {
  it('is present in all twelve locales', () => {
    expect(files).toHaveLength(12);
    for (const name of files) expect(help(name).trim().length, name).toBeGreaterThan(80);
  });

  it.each(files.filter((name) => name !== 'ar-SA.json'))(
    'says what is supported and promises no regeneration: %s',
    (name) => {
      const text = help(name);
      // Review, the sequence edits the guards allow, and acceptance with a reason.
      expect(text).toContain('Review the question and the full solution');
      expect(text).toContain(
        'retime a cue, reorder adjacent drawings and change the camera target',
      );
      expect(text).toContain('accept this note with a written reason at Submit and Approve');
      // What is not possible is said as a limit, never offered as a way out.
      expect(text).toContain('the narration, the question and the pause itself cannot be edited');
      expect(text).toContain('Accepting does not correct the content');
      expect(text).toContain(
        'Regenerate cannot rewrite the question or the solution of an episode that holds a saved pause',
      );
      expect(text).toContain('cannot be turned into a graded check');
      expect(text).not.toMatch(/or regenerate the episode/i);
      expect(text).not.toMatch(/edit the narration/i);
      // Every locale that is not Arabic carries the same staff text, as before.
      expect(text).toBe(help('en-US.json'));
    },
  );

  it('says the same in Arabic, in right-to-left text with no stray Latin', () => {
    const text = help('ar-SA.json');
    for (const phrase of [
      'وقفة تفكير بدون تصحيح',
      'راجع السؤال والحل كامل في المعاينة',
      'توقيت الإشارة وترتيب الرسومات المتجاورة وهدف الكاميرا',
      'الشرح والسؤال والوقفة نفسها ما تتعدّل',
      'اقبل الملاحظة بسبب مكتوب عند التسليم والاعتماد',
      'القبول ما يصحّح المحتوى',
      'إعادة التوليد ما تقدر تعيد كتابة سؤال أو حل مشهد فيه وقفة محفوظة',
      'ما يمكن تحويل وقفة التفكير إلى سؤال مصحَّح',
    ])
      expect(text, phrase).toContain(phrase);
    expect(text).not.toContain('أو تعيد توليد المشهد');
    expect(text).not.toContain('وتعدّل الشرح');
    expect(text).not.toMatch(/[A-Za-z]/);
    // Arabic letters open the string, so `dir="auto"` lays it out right to left.
    expect(text).toMatch(/^[\u0621-\u064A]/u);
  });

  it('is shown beside the ungraded check only, in the staff editor only', () => {
    const panel = readFileSync(
      'components/edit/surfaces/whiteboard/timeline/WhiteboardSequencePanel.tsx',
      'utf8',
    );
    expect(panel.split("t('edit.whiteboard.ungradedCheckHelp')")).toHaveLength(2);
    expect(panel).toContain('code === WHITEBOARD_UNGRADED_CHECK && (');
    // No learner surface names the staff key.
    for (const learnerSurface of [
      'components/scene-renderers/authored-pause-panel.tsx',
      'components/scene-renderers/whiteboard-episode-renderer.tsx',
      'components/scene-renderers/held-scene-panel.tsx',
    ])
      expect(readFileSync(learnerSurface, 'utf8')).not.toContain('ungradedCheckHelp');
    // The learner's own strings carry nothing of the staff help.
    for (const name of files)
      for (const value of Object.values(locale(name).activity.hold))
        expect(value).not.toMatch(/Regenerate|Submit and Approve|إعادة التوليد|التسليم والاعتماد/);
  });

  it('leaves the review mark itself as it was: held or not, the same decision is needed', () => {
    const scene = (actions: unknown[]) =>
      ({
        id: 'scene',
        type: 'whiteboard-episode',
        content: { type: 'whiteboard-episode' },
        actions,
        generationIssues: [{ code: WHITEBOARD_UNGRADED_CHECK, message: 'راجع قبل الإرسال.' }],
      }) as never;
    const pause = { type: 'pause', id: 'p', purpose: 'thinking', resume: 'learner' };
    const speech = { type: 'speech', id: 's', text: 'نص' };
    // An episode that holds the learner pause: the mark still needs a person's decision.
    const held = scene([speech, pause, speech]);
    const before = JSON.stringify(held);
    expect(isBoardReviewIssue(held, WHITEBOARD_UNGRADED_CHECK)).toBe(true);
    expect(JSON.stringify(held)).toBe(before);
    // An episode with no hold has no such mark to decide.
    expect(isBoardReviewIssue(scene([speech]), WHITEBOARD_UNGRADED_CHECK)).toBe(false);
    expect(
      isBoardReviewIssue(scene([speech, { ...pause, resume: 'auto' }]), WHITEBOARD_UNGRADED_CHECK),
    ).toBe(false);
  });
});
