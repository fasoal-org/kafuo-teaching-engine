import { describe, expect, it } from 'vitest';
import {
  formatNarrationStyleTable,
  measureNarrationStyle,
  type MeterSceneInput,
} from '@/lib/server/speech/narration-style-meter';

describe('measureNarrationStyle', () => {
  it('computes end-questions, questions/slide, repeated 3-word openings, recaps, lead-ins, hal-no pairs, words, and 6-gram repeats', () => {
    const scenes: MeterSceneInput[] = [
      {
        id: 's1',
        order: 1,
        type: 'slide',
        actions: [
          {
            type: 'speech',
            text: 'بعد ما عرفنا إن الأوزون يحمينا، خلونا نشوف كيف يتكوّن الأوزون في طبقات الجو العليا.',
          },
          {
            type: 'speech',
            text: 'طيب، هل الأوزون يعطي حماية كاملة؟ لا، هو يعطي بعض الحماية فقط.',
          },
          {
            type: 'speech',
            text: 'للتأكد: وش يقيس مطياف بريور؟ يقيس كمية الأوزون.',
          },
        ],
      },
      {
        id: 's2',
        order: 2,
        type: 'slide',
        actions: [
          {
            type: 'speech',
            text: 'بعد ما عرفنا إن الطبقة مهمة، ننتقل الآن إلى شرح مركبات الكلوروفلوروكربون.',
          },
          {
            type: 'speech',
            text: 'كما ذكرنا كيف يتكوّن الأوزون في طبقات الجو العليا بوضوح.',
          },
        ],
      },
      {
        id: 's3',
        order: 3,
        type: 'quiz',
        actions: [{ type: 'speech', text: 'هل هذا سؤال اختبار؟' }],
      },
    ];

    const report = measureNarrationStyle(scenes);

    expect(report.slideCount).toBe(2);
    expect(report.endQuestions.count).toBe(1);
    expect(report.endQuestions.share).toBe(0.5);
    expect(report.questionsPerSlide.total).toBe(2);
    expect(report.questionsPerSlide.avg).toBe(1);
    expect(report.questionsPerSlide.max).toBe(2);

    expect(report.repeatedFirst3WordOpenings.distinctPrefixes).toBe(1);
    expect(report.repeatedFirst3WordOpenings.entries[0]?.prefix).toBe('بعد ما عرفنا');
    expect(report.repeatedFirst3WordOpenings.entries[0]?.count).toBe(2);

    expect(report.recapOpenings.slideCount).toBe(2);
    expect(report.fixedLeadIns.slideCount).toBe(2);
    expect(report.halNoPairs.occurrences).toBe(1);
    expect(report.halNoPairs.slideCount).toBe(1);

    expect(report.wordsPerSlide.total).toBeGreaterThan(20);
    expect(report.wordsPerSlide.min).toBeGreaterThan(0);
    expect(report.wordsPerSlide.max).toBeGreaterThanOrEqual(report.wordsPerSlide.min);

    expect(report.crossSlideRepeats.pairCount).toBe(1);
    expect(report.crossSlideRepeats.uniqueShared6Grams).toBeGreaterThanOrEqual(1);

    const table = formatNarrationStyleTable(report);
    expect(table).toContain('Slides measured');
    expect(table).toContain('Last-segment question');
    expect(table).toContain('Cross-slide 6-gram repeats');
  });

  it('handles empty or non-speech scenes cleanly', () => {
    const report = measureNarrationStyle([{ id: 'q1', type: 'quiz', actions: [] }]);
    expect(report.slideCount).toBe(0);
    expect(report.endQuestions.share).toBe(0);
    expect(report.wordsPerSlide.avg).toBe(0);
    expect(report.crossSlideRepeats.pairCount).toBe(0);
    expect(report.openingMentionsPrevTitle.slideCount).toBe(0);
  });

  it('counts F4 widened recap openings (slides 13, 14, 16) and prev-title mentions, and excludes content questions', () => {
    const scenes: MeterSceneInput[] = [
      {
        id: 's12',
        order: 12,
        type: 'slide',
        title: 'الخلايا ومستويات التعرض',
        actions: [{ type: 'speech', text: 'كيف تتأثر الخلايا بالتعرض للأشعة فوق البنفسجية؟' }],
      },
      {
        id: 's13',
        order: 13,
        type: 'slide',
        title: 'الأوزون مادة كيميائية',
        actions: [
          {
            type: 'speech',
            text: 'بعد ما تكلمنا عن التعرض للأشعة فوق البنفسجية، نبي نفهم ممّ يتكوّن الأوزون.',
          },
        ],
      },
      {
        id: 's14',
        order: 14,
        type: 'slide',
        title: 'طبقات الغلاف الجوي',
        actions: [
          {
            type: 'speech',
            text: 'بعد ما عرفنا تركيب الأوزون، ننتقل إلى طبقات الغلاف الجوي ونشوف ترتيبها.',
          },
        ],
      },
      {
        id: 's15',
        order: 15,
        type: 'slide',
        title: 'كيف تحمي طبقة الأوزون الأرض؟',
        actions: [
          {
            type: 'speech',
            text: 'شوفوا معاي الرسمة: طبقة الأوزون تمتص معظم الأشعة الضارة قبل ما توصل للأرض.',
          },
        ],
      },
      {
        id: 's16',
        order: 16,
        type: 'slide',
        title: 'كيف يتكوّن غاز الأوزون؟',
        actions: [
          {
            type: 'speech',
            text: 'بعد ما عرفنا دور طبقة الأوزون في حماية الأرض، نتتبع الحين خطوات تكوّنه.',
          },
        ],
      },
      {
        id: 's17',
        order: 17,
        type: 'slide',
        title: 'قياس كمية الأوزون',
        actions: [
          {
            type: 'speech',
            text: 'كيف يقيس العلماء كمية الأوزون في الغلاف الجوي؟ يستخدمون أجهزة دقيقة مثل مطياف بريور.',
          },
        ],
      },
    ];

    const report = measureNarrationStyle(scenes);
    expect(report.recapOpenings.slideOrders).toEqual([13, 14, 16]);
    expect(report.recapOpenings.slideCount).toBe(3);
    // s13 mentions التعرض (from s12), s14 mentions الأوزون (from s13), s16 mentions طبقة/الأرض (from s15); s17 does not mention يتكوّن/غاز
    expect(report.openingMentionsPrevTitle.slideOrders).toEqual([13, 14, 16]);
    expect(report.openingMentionsPrevTitle.slideCount).toBe(3);

    const table = formatNarrationStyleTable(report);
    expect(table).toContain('Opening mentions prev title');
  });
});
