import { describe, expect, it } from 'vitest';

import { buildSpokenScriptContext } from '@openmaic/generation';

import { asksForTry } from '@/lib/server/teaching-package/try-prompt';

describe('asksForTry (lesson 2-5, item 214 scene 33)', () => {
  it('finds the try lines that sat beside the answer on the solution slide', () => {
    expect(
      asksForTry('<p>تمرين 2 (س14 في كتابك) : اكتب المعادلة ومثّلها بيانيًا قبل قراءة الحل.</p>'),
    ).toBe(true);
    expect(asksForTry('خذوا وقتكم في كتابة المعادلة وتمثيلها بيانيًا قبل ما تتابعون الحل.')).toBe(
      true,
    );
    expect(asksForTry('قبل ما نكشف الحلول، انتبهوا لمعطيات التمرين الثاني.')).toBe(true);
    expect(asksForTry('جرّبوا بأنفسكم قبل المتابعة.')).toBe(true);
  });

  // GTP DG1-WP3 T4 (D-09): the g5.v13 MATH one-slide check prompt's own example cue
  // (`narration-script.ts`, read from the rendered prompt, never copied) is a try line.
  it('matches the canonical one-slide check cue the narration prompt asks for (D-09)', () => {
    const policy = buildSpokenScriptContext(
      { language: 'arabic', oneSlideCheckPauseRule: true },
      null,
    ).spokenScriptPolicy;
    const canonical = /One-slide check narration[^\n]*?e\.g\. «([^»]+)»/u.exec(policy)?.[1];
    expect(canonical).toContain('قبل ما نشوف الحل');
    expect(asksForTry(canonical)).toBe(true);
    // Its two parts on their own, each one a miss before the fix.
    expect(asksForTry('خلونا نتأكد من الخطوات قبل ما نشوف الحل.')).toBe(true);
    expect(asksForTry('وقف الفيديو وجرّب تحل بنفسك.')).toBe(true);
    expect(asksForTry('حاولوا تحلونها بأنفسكم.')).toBe(true);
  });

  it('leaves ordinary solution lines alone', () => {
    expect(asksForTry('بالتعويض، المعادلة هي: صاد يساوي سالب سبعة سين ناقص أربعة.')).toBe(false);
    expect(asksForTry('نعوّض بإحداثيي النقطة والميل، فنحصل على المعادلة.')).toBe(false);
    expect(asksForTry('نشوف الحل خطوة خطوة: نعوّض الميل في الصيغة.')).toBe(false);
    expect(asksForTry('جرّبنا التعويض فطلع الناتج صحيح.')).toBe(false);
    expect(asksForTry(undefined)).toBe(false);
  });
});
