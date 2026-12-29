import { describe, expect, it } from 'vitest';
import {
  matchesBookQuestion,
  bookAttemptQuestions,
  printedAttempt,
} from '@/lib/server/teaching-package/math-attempt-questions';
import { expandExerciseBlock } from '@/lib/server/teaching-package/math-attempt-groups';
import { attemptMediaFor } from '@/lib/server/teaching-package/math-attempt-figures';
import { readAttempt } from '@/lib/server/teaching-package/math-planner-exercises';
import { bookLinesByUnit } from '@/lib/server/teaching-package/attempt-quizzes';

const formulas = [
  String.raw`(2a^3b^{-2})(-4a^2b^4)`,
  String.raw`\frac{12x^4y^2}{2xy^5}`,
  String.raw`\left(\frac{2a^2}{3b}\right)^3`,
  String.raw`(6g^5h^{-4})^3`,
];
const row = (items: string[], first: number) =>
  items.map((item, i) => item + ' \\ (' + (first + i) + ')').join(' \\qquad ');
const direction = 'مثال 1 بسّط كلًّا مما يأتي مفترضًا أن أيًّا من المتغيرات لا يساوي صفرًا:';
const second =
  'مثال 2 حدد ما إذا كانت كل عبارة فيما يأتي كثيرة حدود أم لا، وإن كانت كذلك فاذكر درجتها:';
const sport =
  'مثال 6 رياضة: يرفع اللاعب الأثقال مدة x دقيقة، فاكتب كثيرة حدود تمثل عدد السعرات الحرارية.';
function practice(unitTexts: Map<string, string>, keyPoints?: string[]) {
  const evidence = { unitTexts, guide: null, guideItems: [], factUnits: [] };
  const ids = [...unitTexts.keys()];
  const outline = {
    id: 'a-attempt',
    type: 'quiz' as const,
    sourceContentUnitIds: ids,
    keyPoints: keyPoints ?? bookLinesByUnit(ids, { unitTexts }).map((u) => u.lines.join(' ')),
  };
  const result = bookAttemptQuestions(outline, evidence)!;
  return { outline, evidence, result };
}
describe('compound exercise fields', () => {
  it('expands a selected whole assignment with several distinct directions, consecutive labels and one bounded application', () => {
    const unitTexts = new Map([
      [
        'p',
        [direction, row(formulas, 1), second, row(['3x + 4y', 'y^2 - 1', 'a+b', 'n^3'], 5)].join(
          '\n',
        ),
      ],
      [
        'q',
        [
          'أوجد ناتج كلّ مما يأتي واكتبه في أبسط صورة:',
          row(['x+1', '(x+2)^2'], 9),
          row(['x-4', 'n+1'], 11),
          sport,
        ].join('\n'),
      ],
      [
        'r',
        [
          'تمارين ومسائل',
          direction,
          row(['x^3', 'y^4', 'x+y', 'n^7'], 14),
          second,
          row(['2x^2-1', 'a^3-11', 'x+3', 'm^7'], 18),
        ].join('\n'),
      ],
    ]);
    const { outline, result, evidence } = practice(unitTexts);
    expect(result.unresolved).toEqual([]);
    expect(result.items.map((i) => i.number)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    expect(result.questions).toHaveLength(21);
    expect(new Set(result.questions.map((q) => q.id)).size).toBe(21);
    expect(result.questions.slice(0, 4).map((q) => q.question)).toEqual(
      formulas.map((f, i) => direction + ' — ' + (i + 1) + ') \\(' + f + '\\)'),
    );
    expect(result.printed.slice(0, 4).map((q) => q.question)).toEqual(
      formulas.map((f, i) => direction + ' — ' + (i + 1) + ') ' + f),
    );
    expect(result.undrawn).toEqual([]);
    expect(result.items[12]).toMatchObject({
      statement: sport,
      inferredNumber: true,
      status: 'missing',
    });
    expect(result.questions[13]?.question).toContain(direction);
    expect(result.questions[17]?.question).toContain(second);
    expect(
      result.questions.every((q) => q.type === 'short_answer' && !q.hasAnswer && !q.answer),
    ).toBe(true);
    expect(readAttempt(outline, result.questions, evidence)).toMatchObject({
      lost: 0,
      forReview: 21,
    });
    expect(
      attemptMediaFor(
        outline,
        result.questions,
        { evidence, isEngineAttempt: () => true, tasks: [] },
        [],
        'stage',
        result.items,
      ),
    ).toEqual(result.questions.map(() => []));
  });
  it('accepts both label directions, Arabic digits and mixed LaTeX without splitting mathematical values', () => {
    for (const line of [
      String.raw`١) f(4) \qquad ٢) x^{2} - (3)`,
      String.raw`f(4) \ (١) \qquad x^{2} - (3) \ (٢)`,
      String.raw`f(4) \ (١) x^{2} - (3) \ (٢)`,
    ]) {
      const parts = expandExerciseBlock(
        { unitId: 'u', number: null, statement: line },
        new Map([['u', line]]),
      );
      expect(
        parts?.map((p) => p.number),
        line,
      ).toEqual([1, 2]);
      expect(parts?.map((p) => p.statement)).toEqual(['١) f(4)', '٢) x^{2} - (3)']);
    }
  });
  it('handles plain and reversed RTL rows and refuses an uncertain compound', () => {
    for (const line of [
      '1) a+b   2) c+d',
      '2) c+d   1) a+b',
      'c+d (2)   a+b (1)',
      '\u200f2) c+d\t1) a+b',
    ]) {
      const parts = expandExerciseBlock(
        { unitId: 'u', number: null, statement: line },
        new Map([['u', line]]),
      );
      expect(
        parts?.map((p) => p.statement),
        line,
      ).toEqual(['1) a+b', '2) c+d']);
    }
    const line = '1) a+b   4) c+d';
    expect(
      expandExerciseBlock({ unitId: 'u', number: null, statement: line }, new Map([['u', line]])),
    ).toBeNull();
  });
  it('isolates an inferred application from guide and figure identity', () => {
    const unitTexts = new Map([
      ['p', [direction, row(['x^2', 'x^4'], 1), sport].join('\n')],
      ['q', row(['x^4', 'x^5'], 4)],
    ]);
    const { outline, result, evidence } = practice(unitTexts);
    expect(result.items[2]).toMatchObject({
      inferredNumber: true,
      provenance: 'none',
      status: 'missing',
    });
    const tasks = [{ unitId: 'p', taskId: 'p/3', attempt: false, groupTitles: ['a'], figures: [] }];
    expect(
      attemptMediaFor(
        outline,
        result.questions,
        { evidence, isEngineAttempt: () => true, tasks },
        [],
        'stage',
        result.items,
      ),
    ).toBeNull();
  });
  it('holds a compound block with conflicting labels, no guessed answers or replacements', () => {
    const text = [direction, row(formulas, 1).replace('(2) \\qquad', '(7) \\qquad')].join('\n');
    const { result } = practice(new Map([['u', text]]));
    expect(result.unresolved).toEqual([0]);
    expect(result.questions).toEqual([]);
  });
  it('does not manufacture labels from equation references or coefficients', () => {
    const line = String.raw`x= (1) \qquad y= (2)`;
    expect(
      expandExerciseBlock({ unitId: 'u', number: null, statement: line }, new Map([['u', line]])),
    ).toBeNull();
  });
  it('retains one response per part and never pulls an unassigned neighboring item into the attempt', () => {
    const text =
      '20) أوجد قيمة x.\n21) حواسيب: ثمن الجهاز ٣٠٠٠ ريال.\na) ارسم العلاقة.\nb) كم ينخفض الثمن؟\nc) متى يصل إلى الصفر؟\n22) اختر الإجابة.';
    const unitTexts = new Map([['u', text]]);
    const selected = printedAttempt(['u'], { unitTexts, guide: null }).printed.find(
      (p) => p.number === 21,
    )!;
    const { result } = practice(unitTexts, [selected.statement]);
    expect(result.items.map((i) => [i.number, i.letter])).toEqual([
      [21, 'a'],
      [21, 'b'],
      [21, 'c'],
    ]);
    expect(result.questions.every((q) => q.question.includes('٣٠٠٠ ريال'))).toBe(true);
  });
  it('expands inline parts while preserving a margin label and never reinterprets printed choices', () => {
    const shared = 'المثال 2 4) علم النبات: قيس ارتفاع نبتة فكان 0.5 متر.';
    const text = shared + ' a) مثّل العلاقة. b) ما الميل؟ c) احسب الارتفاع.';
    const map = new Map([['u', text]]);
    const { result } = practice(map, [text]);
    expect(result.items.map((i) => [i.number, i.letter])).toEqual([
      [4, 'a'],
      [4, 'b'],
      [4, 'c'],
    ]);
    expect(result.questions.map((q) => q.question)).toEqual(
      ['a) مثّل العلاقة.', 'b) ما الميل؟', 'c) احسب الارتفاع.'].map((line) => shared + ' ' + line),
    );
    const choice = '4) اختر الإجابة الصحيحة: a) A b) B';
    expect(expandExerciseBlock({ unitId: 'u', number: 4, statement: choice }, map)).toHaveLength(1);
  });
  it('compares supported presentation differences and refuses a changed expression or leaked answer', () => {
    const expected = {
      id: 'p',
      type: 'short_answer' as const,
      question: '3) أوجد ١٢٫٥ + x',
      hasAnswer: false,
      points: 2,
    };
    const stored = { ...expected, question: '٣)  أوجد 12.5 + x', options: undefined };
    expect(matchesBookQuestion(stored, expected, [])).toBe(true);
    expect(
      matchesBookQuestion({ ...stored, question: stored.question.replace('+', '-') }, expected),
    ).toBe(false);
    expect(matchesBookQuestion({ ...stored, answer: ['12.5'] }, expected)).toBe(false);
  });
});

it('reviews collapsed visible choices and preserves subscript choices and blanks', () => {
  const group = (options: string) =>
    practice(new Map([['u', '4) اختر الإجابة الصحيحة: ' + options]])).result;
  const collapsed = group(String.raw`a) x^2 b) \(x^2\)`);
  expect(collapsed.unresolved).toEqual([0]);
  expect(collapsed.questions).toHaveLength(0);
  const valid = group('a) x_1 b) x_2');
  expect(valid.unresolved).toEqual([]);
  expect(valid.questions[0]?.options).toEqual([
    { value: 'A', label: '\\(x_1\\)' },
    { value: 'B', label: '\\(x_2\\)' },
  ]);
  expect(valid.printed[0]?.options?.[0]?.label).toBe('x_1');
  expect(valid.undrawn).toEqual([]);
  expect(group('a) ____ b) 2').undrawn).toEqual([]);
  expect(group('a) x_1 c) x_2').unresolved).toEqual([0]);
});
