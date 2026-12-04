/**
 * GTP DG3-WP3 T3: delivery/style markup must never reach captions, subtitles or learner
 * text. Probes L1–L6 (prep §2.5) are each embedded in a copy of M2a and must be caught;
 * every script-set line is a clean control and must not be flagged.
 */
import { describe, expect, it } from 'vitest';

import {
  findDeliveryCueLeaks,
  findSpeechActionCueLeaks,
  stripDeliveryCueLeaks,
} from '@/lib/server/speech/delivery-cue-leak';
import { DELIVERY_INSTRUCTIONS_AR_SA_V1 } from '@/lib/server/speech/delivery-instructions';
import { DG3_LEAK_PROBES, DG3_SCRIPT_SET, leakProbeLine } from '@/scripts/gtp/dg3-script-set';

const M2A = DG3_SCRIPT_SET.find((line) => line.id === 'M2a')!.text;

describe('leak probes L1–L6 are caught and stripped', () => {
  it.each(DG3_LEAK_PROBES.map((probe) => [probe.id, probe] as const))('%s', (_id, probe) => {
    const line = leakProbeLine(probe);
    expect(line).toContain(probe.probe);
    const leaks = findDeliveryCueLeaks(line);
    expect(leaks.map((leak) => leak.kind)).toContain(probe.expectedKind);
    // Stripping the cue gives back M2a exactly: every other character is kept.
    const stripped = stripDeliveryCueLeaks(line);
    expect(stripped.text).toBe(M2A);
    expect(stripped.leaks.length).toBeGreaterThan(0);
  });

  it.each([
    ['ssml prosody', '<prosody rate="slow">نقرأ</prosody>', 'ssml'],
    ['ssml say-as', 'العدد <say-as interpret-as="cardinal">5</say-as>', 'ssml'],
    ['cartesia spaced and upper-case', 'ممتاز < BREAK time = "500ms" / > نكمل', 'cartesia-tag'],
    ['cartesia spell pair', '<spell>H2O</spell>', 'cartesia-tag'],
    ['bracket tag of two words', '[soft laugh] تمام', 'bracket-audio-tag'],
    ['arabic direction in brackets', '[يهمس] انتبهوا', 'arabic-stage-direction'],
    ['arabic direction with words', '(بنبرة هادئة وواضحة) نبدأ', 'arabic-stage-direction'],
    ['deliveryMode field', 'deliveryMode: "calmness"', 'delivery-field'],
    ['JSON mode fragment', 'نبدأ {"mode": "enthusiasm"}', 'delivery-field'],
  ] as const)('%s', (_name, text, kind) => {
    expect(findDeliveryCueLeaks(text).map((leak) => leak.kind)).toContain(kind);
  });

  it('a 6-word window of the governed instruction text anywhere in narration is caught', () => {
    const fragment = DELIVERY_INSTRUCTIONS_AR_SA_V1.split(' ').slice(20, 26).join(' ');
    const leaks = findDeliveryCueLeaks(`نكمل الدرس. ${fragment} ثم نحل`);
    expect(leaks).toHaveLength(1);
    expect(leaks[0]!.kind).toBe('instruction-fragment');
  });

  it('later qualified-mode instruction texts are checked when passed', () => {
    const text = 'بنبرة فضول وتساؤل خفيفة جدا في آخر السؤال';
    expect(findDeliveryCueLeaks(text)).toEqual([]);
    expect(
      findDeliveryCueLeaks(text, {
        instructionTexts: ['بنبرة فضول وتساؤل خفيفة جدا في آخر كل سؤال'],
      }),
    ).toHaveLength(1);
  });
});

describe('clean controls are never flagged', () => {
  it.each(DG3_SCRIPT_SET.map((line) => [line.id, line.text] as const))('%s', (_id, text) => {
    expect(findDeliveryCueLeaks(text)).toEqual([]);
    expect(stripDeliveryCueLeaks(text).text).toBe(text);
  });

  it.each([
    ['guillemet quotation', 'يقول الكتاب: «المادة هي كل ما له كتلة»'],
    ['parenthesised maths', 'نحسب (س + ٢) × ٣ ثم نقسم على (٤)'],
    ['an English term inside Arabic', 'بالإنجليزي photosynthesis'],
    ['English mode words as vocabulary', 'Curiosity and calm reflection help us learn.'],
    ['a less-than relation', 'إذا كان س < ٥ فإن ص > ٢'],
    ['a citation in brackets with digits', 'انظر الشكل [3-2] في الكتاب'],
  ] as const)('%s', (_name, text) => {
    expect(findDeliveryCueLeaks(text)).toEqual([]);
  });
});

describe('scene speech actions (the caption source)', () => {
  it('reports only the speech actions that leak', () => {
    const report = findSpeechActionCueLeaks([
      { id: 's1', type: 'speech', text: M2A },
      { id: 's2', type: 'speech', text: leakProbeLine(DG3_LEAK_PROBES[0]!) },
      { id: 'w1', type: 'wb_draw_text', text: '<break time="1s"/>' },
    ]);
    expect(report.map((entry) => entry.actionId)).toEqual(['s2']);
  });
});
