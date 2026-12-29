import { expect, it } from 'vitest';
import type { WhiteboardOp } from '@openmaic/dsl';
import { heardQuestion } from '@/lib/playback/heard-question';

// The same cases as `runner_whiteboard_hold_card_test.dart` on the phone.
it('reads the question from the heard step only, and never shows it twice', () => {
  const asked = (said: string[], ink?: string) =>
    heardQuestion({
      sentences: said.map((text, index) => ({ id: String(index), text })),
      ops: (ink ? [{ op: 'write', id: 'ink', x: 0, y: 0, text: ink }] : []) as WhiteboardOp[],
    });
  const choose = 'في كل شكل، افحص الضلعين: وش النظرية المناسبة لكل شكل؟';
  expect(asked(['عندنا زاويتان متجاورتان.', choose])).toBe('وش النظرية المناسبة لكل شكل؟');
  expect(asked([`${choose} فكّروا فيها.`])).toBe('وش النظرية المناسبة لكل شكل؟');
  const match = 'طابِقوا كل زاوية مع الزاوية المقابلة لها';
  expect(asked([match])).toBe(match);
  // It explains after it names the task, asks nothing, or is on the board.
  expect(asked([`${match}: الأولى تقابل الثالثة.`])).toBeUndefined();
  expect(asked(['الزاويتان متطابقتان.'])).toBeUndefined();
  expect(asked([choose], 'وش النظرية المناسبة لكل شكل؟ افحص الضلعين')).toBeUndefined();

  expect(asked(['الناتج ١٨، هل عرفت قياس الزاوية؟'])).toBeUndefined();
  expect(asked(['اطرح العدد الأصغر من الأكبر، فما قياس الزاوية؟'])).toBeUndefined();
  expect(asked(['أي علاقة نستخدم؟ فكّروا.'])).toBe('أي علاقة نستخدم؟');
  expect(asked(['أي علاقة نستخدم؟ كم قياس الزاوية؟'])).toBeUndefined();
  expect(asked(['أي علاقة نستخدم؟', 'استعمل نظرية الجمع.'])).toBeUndefined();
  expect(asked(['أي علاقة نستخدم؟ اختر نظرية أخرى.'])).toBeUndefined();
  expect(asked(['كم قياس الزاوية باستخدام الطرح؟'])).toBeUndefined();
  expect(
    asked([
      'لو عندنا زاويتان متطابقتان، وش علاقة إضافية بينهما تكفي عشان نثبت إنهما قائمتان؟ فكّروا شوي.',
    ]),
  ).toBe('لو عندنا زاويتان متطابقتان، وش علاقة إضافية بينهما تكفي عشان نثبت إنهما قائمتان؟');
  expect(asked(['كم قياس الزاوية بعد جمع القياسين؟'])).toBeUndefined();
  expect(asked(['ما قيمة الزاوية وهي ثمانون درجة؟'])).toBeUndefined();
  expect(asked(['What is the angle after doubling the given measure?'])).toBeUndefined();
  expect(asked(['ما ما؟'])).toBeUndefined();
});
