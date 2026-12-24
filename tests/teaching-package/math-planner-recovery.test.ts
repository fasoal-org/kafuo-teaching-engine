import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
import {
  exerciseStatementEntries,
  insertAttemptQuizzes,
} from '@/lib/server/teaching-package/attempt-quizzes';
import { withMathWorking } from '@/lib/server/teaching-package/math-planner-working';
import { embeddedCheckUnitsOf } from '@/lib/server/teaching-package/math-planner-holds';
import { figurePassages, taskFigures } from '@/lib/server/teaching-package/math-planner-figures';
import {
  determinantAttempt,
  exerciseRows,
  textsWithValuesGuarded,
} from '@/lib/server/teaching-package/math-planner-values';

const board = (id: string, role: string) =>
  ({
    id,
    type: 'whiteboard-episode',
    teachingRole: role,
    sourceContentUnitIds: ['u'],
    title: 'درس',
    keyPoints: ['خطوة'],
  }) as SceneOutline;
const ask = board('ask', 'check_understanding');
const solve = board('solve', 'worked_example');

describe('working on the solution side only', () => {
  function fill(source: string, step: string, plan = [ask, solve], selected: number | null = null) {
    const unit = { contentUnitId: 'u', element: step === 'clock_time' ? 'exercise' : 'try_it' };
    const book = {
      units: [unit],
      unitFacts: { u: { hiddenSteps: [step] } },
    } as unknown as CoverageBookStructure;
    return withMathWorking(plan, book, new Map([['u', source]]), [
      { items: [{ unitId: 'u', question: selected }] },
    ]);
  }
  const timetable =
    'أوجد الموعد التالي في النمط:\n(2) الحافلات: 10:15 صباحًا، 11:00 صباحًا، 11:45 صباحًا، . . . . .';
  it('uses only the assigned sequence and shows the minutes on either side of noon', () => {
    const done = fill(timetable, 'clock_time', undefined, 2);
    expect(done[0]).toBe(ask);
    expect(done[1]!.keyPoints.at(-1)).toMatch(
      /45 دقيقة.*15 دقيقة.*12:00 ظهرًا.*30 دقيقة.*12:30 مساءً/u,
    );
    expect(fill(timetable, 'clock_time', done, 2)).toEqual(done);
    expect(fill(timetable, 'clock_time', undefined, 1)).toEqual([ask, solve]);
  });
  it('numbers a printed calendar cycle, keeping the question intact', () => {
    const out = fill(
      'اكتب تخمينًا للحد التالي في المتتابعة:\nمتتابعة أشهر: صفر، رجب، ذو الحجة، جمادى الأولى، ...',
      'ordered_named_set',
    );
    expect(out[0]).toBe(ask);
    expect(out[1]!.keyPoints.at(-1)).toMatch(/محرم = 1.*رجب = 7.*ذو الحجة = 12/u);
  });
  it.each([
    timetable.replace('التالي', 'السابق'),
    timetable.replace('11:00', '11:01'),
    timetable.replaceAll('صباحًا', ''),
    timetable.replace('11:45', '14:45'),
    timetable.replace('. . . . .', '؟'),
  ])('never extrapolates %s', (text) => {
    expect(fill(text, 'clock_time')).toEqual([ask, solve]);
  });
  it('does not choose between competing solution hosts', () => {
    const plan = [solve, board('second', 'worked_example')];
    expect(fill(timetable, 'clock_time', plan)).toEqual(plan);
  });
});
it('scopes the learner turn to the verified prefix and retains the original teaching text', () => {
  const question = 'تحقق من فهمك\n(1A) احسب الميل. (1B) قارن بينهما.';
  const hold = { unitId: 'u', taskId: 'task', own: true as const, text: question };
  const source = new Map([['u', question + '\nيوضح المثال التالي حالات الميل.']]);
  expect(embeddedCheckUnitsOf(ask, [ask, solve], [hold], source)).toEqual([
    { id: 'u', text: question, subtype: 'CHECK_UNDERSTANDING' },
  ]);
  expect(embeddedCheckUnitsOf(solve, [ask, solve], [hold], source)).toEqual([]);
  expect(embeddedCheckUnitsOf(solve, [solve], [hold], source)[0]?.text).toBe(question);
  expect(embeddedCheckUnitsOf(solve, [solve], [hold], new Map([['u', 'سؤال آخر']]))).toEqual([]);
  expect(source.get('u')).toContain('يوضح المثال');
});
describe('numbered map between matrix rows and another example', () => {
  const page =
    'تأكد\nالمثالان 1، 2 أوجد المحددات:\n' +
    String.raw`\begin{vmatrix}2 & 3 \\ 6 & 8\end{vmatrix} \quad \textbf{(2)}` +
    '\nمثال 3 (11) جغرافيا: استعمل الخريطة الإحداثية المجاورة لإيجاد المساحة.\na) احسب المساحة.\nb) اشرح طريقتك.\nمثال 4 حل المعادلة.';
  function read(label?: string, text = page) {
    const p = figurePassages(text, 'exercise');
    return taskFigures(
      p,
      p,
      {
        id: 'u',
        text,
        figures: label ? [{ id: 'map', figureLabel: label, sourceContentUnitIds: ['u'] }] : [],
      },
      true,
    );
  }
  it('associates the exact label and refuses a foreign or absent map', () => {
    expect(read('تمرين 11').figureIds).toEqual(['map']);
    expect(read('تمرين 12').reason).toBe('figure_unverified');
    expect(read().reason).toBe('figure_missing');
    expect(read('تمرين 11', page + '\nمثال 5 (11) استعمل الشكل المجاور.').figureIds).toEqual([]);
  });
});
describe('oversized whole-unit determinant exercises', () => {
  const line = (n: number) =>
    String.raw`\begin{vmatrix} -6 & -6 \\ 8 & ${n} \end{vmatrix} \quad \textbf{(${n})}`;
  const text = [
    'المثالان 1, 2 أوجد قيمة كل محدّدة مما يأتي:',
    ...[2, 4, 6, 8, 10, 1, 3, 5, 7, 9].map(line),
    'مثال 3 (11) جغرافيا: استعمل الخريطة المجاورة.',
  ].join('\n');
  const unitTexts = textsWithValuesGuarded(new Map([['u', text]]));
  const book = { units: [{ element: 'exercise', contentUnitId: 'u' }] } as CoverageBookStructure;
  it('keeps the learner attempt ahead of the full solution without truncating a matrix', () => {
    const context = { unitTexts, bookTextOnly: true, inlineQuestions: true };
    const [attempt, solution] = insertAttemptQuizzes([solve], book, {
      ...context,
      wholeUnitAttempt: determinantAttempt,
    });
    expect(solution?.id).toBe(solve.id);
    expect(attempt?.keyPoints).toEqual([
      text.split('\n')[0] + ' — 1) ' + line(1).split(' \\quad')[0],
    ]);
    expect(insertAttemptQuizzes([solve], book, context)[0]!.keyPoints[0]).toMatch(/…$/u);
    expect(
      insertAttemptQuizzes([solve], book, {
        ...context,
        wholeUnitAttempt: determinantAttempt,
        exerciseSlideQuestions: [{ u: [11] }],
      }),
    ).toEqual([solve]);
  });
  it.each([
    text.replace(line(1), line(3)),
    text.replace('8 & 1 ', '8 '),
    text.replace('محدّدة', 'مصفوفة'),
    text.replace(line(4), line(20)),
  ])('rejects an ambiguous or damaged run %#', (source) =>
    expect(determinantAttempt(source)).toBeUndefined(),
  );
});
describe('numbered right-to-left practice rows', () => {
  const source = [
    'بسّط كلًّا مما يأتي:',
    String.raw`(a + 5)^2 \ (35) \qquad (b - 1)^3 \ (36)`,
    '37) فلك: أجب عن الآتي.',
    'a) احسب الزمن.',
    'b) اكتب السبب.',
    '38) إذا كان x = 3، فما قيمة x + 1؟',
  ].join('\n');
  it('keeps distinct expressions, both subparts and no old instruction on the next topic', () => {
    const entries = exerciseStatementEntries(
      ['u'],
      {
        inlineQuestions: true,
        separateAppliedProblems: true,
        unitTexts: textsWithValuesGuarded(new Map([['u', source]])),
      },
      { u: [36, 37, 38] },
    );
    expect(entries.map((q) => q.number)).toEqual([36, 37, 38]);
    expect(entries[0]?.statement).toContain('36) (b - 1)^3');
    expect(entries[1]?.statement).toContain('a) احسب الزمن. b) اكتب السبب.');
    expect(entries[2]?.statement).not.toContain('بسّط');
    expect(new Set(entries.map((q) => q.statement)).size).toBe(3);
    expect(entries.every((q) => !q.statement.endsWith('…'))).toBe(true);
  });
  it.each([
    source.replace('(36)', '(35)'),
    source.replace('(36)', '(39)'),
    '1) f(3) + g(5) \\\\qquad h(6)',
    'x+2 \\ (3)',
  ])('does not relabel ambiguous data', (text) => expect(exerciseRows(text)).toBe(text));
});
