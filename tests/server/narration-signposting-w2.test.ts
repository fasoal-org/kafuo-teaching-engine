import { describe, expect, it } from 'vitest';

import { generateRegisterCompliantActions } from '@/lib/server/classroom-generation';
import {
  isSignpostingRerollIssue,
  missingBoardTopic,
  validateNarrationSignposting,
  type NarrationSceneContext,
} from '@/lib/server/speech/narration-signposting';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';

const policy = resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode: 'CHEMISTRY' })!;

const newTopicScene: NarrationSceneContext = {
  outline: { type: 'slide', title: 'تكوين غاز الأوزون', keyPoints: [] },
  ctx: {
    pageIndex: 2,
    totalPages: 5,
    allTitles: ['قصة مادتين', 'تكوين غاز الأوزون', 'قياس الأوزون'],
  },
};

describe('W2 signposting checker (D-4 a)', () => {
  it('reviews missing topics without forcing a formulaic transition or flagging the lesson opening', () => {
    expect(missingBoardTopic(['كيف يتكوّن الأوزون في طبقات الجو العليا؟'], newTopicScene)).toBe(
      false,
    );
    expect(missingBoardTopic(['شوفوا الشكل اللي قدامكم.'], newTopicScene)).toBe(true);
    expect(
      missingBoardTopic(['شوفوا الشكل اللي قدامكم.'], {
        ...newTopicScene,
        ctx: { ...newTopicScene.ctx, pageIndex: 1 },
      }),
    ).toBe(false);
  });
  it('detector still flags TOPIC_NOT_SIGNALED, while isSignpostingRerollIssue excludes it', () => {
    const naturalOpening = [
      'كيف يتكوّن الأوزون في طبقات الجو العليا؟ الأشعة فوق البنفسجية تفكك جزيء الأكسجين إلى ذرتين.',
    ];
    const detected = validateNarrationSignposting(naturalOpening, newTopicScene);
    expect(detected.map((i) => i.code)).toContain('TOPIC_NOT_SIGNALED');
    expect(detected.filter(isSignpostingRerollIssue)).toEqual([]);
  });

  it('a natural opening with no cue word passes without a re-roll and records TOPIC_NOT_SIGNALED via W1', async () => {
    const recorded: string[][] = [];
    let calls = 0;
    const actions = await generateRegisterCompliantActions(
      async () => {
        calls += 1;
        return [
          {
            type: 'speech',
            text: 'كيف يتكوّن الأوزون في طبقات الجو العليا؟ شوفوا الرسمة: الأشعة فوق البنفسجية تفكك جزيء الأكسجين عشان تتحد ذرة مع جزيء ثاني.',
          },
        ];
      },
      policy,
      { title: 'تكوين غاز الأوزون', outlineId: 'o2' },
      newTopicScene,
      undefined,
      undefined,
      (codes) => {
        recorded.push(codes);
      },
    );

    expect(calls).toBe(1);
    expect(actions).toHaveLength(1);
    expect(recorded).toEqual([['TOPIC_NOT_SIGNALED']]);
  });

  it('a repeated greeting is still re-rolled', async () => {
    const recorded: string[][] = [];
    let calls = 0;
    await generateRegisterCompliantActions(
      async () => {
        calls += 1;
        if (calls === 1) {
          return [
            {
              type: 'speech',
              text: 'السلام عليكم، اليوم بنشرح كيف يتكوّن غاز الأوزون في الجو بشكل مبسط.',
            },
          ];
        }
        return [
          {
            type: 'speech',
            text: 'كيف يتكوّن غاز الأوزون؟ الأشعة فوق البنفسجية تفكك الأكسجين عشان يتحد من جديد.',
          },
        ];
      },
      policy,
      { title: 'تكوين غاز الأوزون', outlineId: 'o2' },
      newTopicScene,
      undefined,
      undefined,
      (codes) => {
        recorded.push(codes);
      },
    );

    expect(calls).toBe(2);
    expect(recorded[0]).toContain('REPEATED_GREETING');
  });

  it('an empty narration is still re-rolled', async () => {
    const recorded: string[][] = [];
    let calls = 0;
    await generateRegisterCompliantActions(
      async () => {
        calls += 1;
        if (calls === 1) return [];
        return [
          {
            type: 'speech',
            text: 'كيف يتكوّن غاز الأوزون؟ الأشعة فوق البنفسجية تفكك الأكسجين عشان يتحد من جديد.',
          },
        ];
      },
      policy,
      { title: 'تكوين غاز الأوزون', outlineId: 'o2' },
      newTopicScene,
      undefined,
      undefined,
      (codes) => {
        recorded.push(codes);
      },
    );

    expect(calls).toBe(2);
    expect(recorded[0]).toEqual(['NARRATION_MISSING']);
  });
});
