import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QuizQuestionText } from '@/components/scene-renderers/quiz-view';
import { readProofScaffold } from '@/lib/quiz/proof-scaffold';
import { asShown, matchesBookQuestion } from '@/lib/server/teaching-package/math-attempt-questions';
import type { QuizQuestion } from '@/lib/types/stage';

const ask = (question: string): QuizQuestion => ({
  id: 'q',
  type: 'short_answer',
  question,
  points: 2,
  hasAnswer: false,
});
const proof = String.raw`المثال 3 (4) برهان: أكمل البرهان. المعطيات: \angle 1 و \angle 3 متتامتان. المطلوب: \angle 1 \cong \angle 2
البرهان:
العبارات | المبررات
(a) \angle 1 و \angle 3 متتامتان. | ؟
(b) m\angle 1 + m\angle 3 = 90^\circ ، m\angle 2 + m\angle 3 = 90^\circ | ؟
(c) m\angle 1 = m\angle 2 | ؟`;
const count = (text: string) => text.match(/\\\(/gu)?.length ?? 0;

describe('book practice formulas and proof tables', () => {
  it('sets every printed formula apart and still recognises only the same question', () => {
    const cases: [string, number][] = [
      [String.raw`إذا علمت أن \angle 2 \cong \angle 6، فأثبت أن \angle 4 \cong \angle 8`, 2],
      [String.raw`أوجد قياس الزوايا. — (6 m\angle 5 = m\angle 6`, 1],
      [
        String.raw`أوجد القياس. — (7 \angle 2 و \angle 3 متتامتان، \angle 1 \cong \angle 4، m\angle 2 = 28^\circ`,
        4,
      ],
      [String.raw`أوجد القياس. — (10) m\angle 3 = (2x + 23)^\circ، m\angle 4 = (5x - 112)^\circ`, 2],
    ];
    for (const [text, formulas] of cases) {
      const printed = ask(text);
      const shown = asShown(printed);
      expect(count(shown.question), text).toBe(formulas);
      expect(shown.question.replace(/\\[()]/gu, '')).toBe(text);
      // A saved lesson holds the printed form; a new one holds the display form.
      for (const stored of [printed, shown])
        expect(matchesBookQuestion(stored, [shown, printed]), text).toBe(true);
    }
    const printed = ask(cases[3]![0]);
    const shown = asShown(printed);
    for (const changed of [
      shown.question.replace('5x - 112', '5x + 112'),
      shown.question.replace('\\(', ''),
      shown.question.replace('\\(', '\\(\\('),
      shown.question.replace('القياس', '\\(القياس\\)'),
    ]) {
      expect(changed).not.toBe(shown.question);
      expect(matchesBookQuestion(ask(changed), [shown, printed]), changed).toBe(false);
    }
  });

  it('draws a proof exercise as a two-column table and leaves other text alone', () => {
    const shown = asShown(ask(proof)).question;
    expect(readProofScaffold(shown)?.rows.map((r) => r.label)).toEqual(['a', 'b', 'c']);
    const html = renderToStaticMarkup(createElement(QuizQuestionText, { text: shown }));
    expect(html.match(/<tr/gu)).toHaveLength(4);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('katex');
    expect(html).not.toContain('العبارات | المبررات');
    for (const text of ['سؤال | ؟', proof.replace('(b)', '(c)'), proof.replace('| ؟', '| سبب')]) {
      expect(readProofScaffold(text)).toBeNull();
      expect(renderToStaticMarkup(createElement(QuizQuestionText, { text }))).not.toContain(
        '<table',
      );
    }
  });
});
