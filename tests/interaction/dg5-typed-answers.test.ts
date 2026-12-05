/**
 * GTP DG5-WP3 (T2 DSL types, T4 graders per source, T5 input checks, T6 key
 * verification): numeric, math-expression and true/false questions through the shared
 * evaluator — valid, invalid, blank and near-miss cases, Arabic digits, the secure TE
 * grader's statuses, the browser grader for editors, and the gated typed branch of
 * `verifyCheckQuizKeys`.
 */
import { describe, expect, it } from 'vitest';

import { TYPED_QUIZ_QUESTION_TYPES, validateAction } from '@openmaic/dsl';

import {
  answerKeysOfQuestion,
  checkTypedInput,
  gradeTypedResponse,
  typedKeyProblem,
} from '@/lib/interaction/typed-answers';
import { gradeTypedQuestions, gradeChoiceQuestions } from '@/lib/quiz/grading';
import { gradeQuizQuestions } from '@/lib/server/teaching-package/learner-quiz';
import {
  verifyCheckQuizKeys,
  type CheckQuizReference,
} from '@/lib/server/teaching-package/check-quiz-keys';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type { QuizQuestion } from '@/lib/types/stage';

const numeric = (answer: string, rule: QuizQuestion['numeric'] = {}, id = 'n1'): QuizQuestion => ({
  id,
  type: 'numeric',
  question: 'احسب الناتج',
  answer: [answer],
  numeric: rule,
  points: 2,
});
const expression = (answers: string[], id = 'e1'): QuizQuestion => ({
  id,
  type: 'math_expression',
  question: 'بسّط',
  answer: answers,
  points: 1,
});
const trueFalse = (answer: string, id = 't1'): QuizQuestion => ({
  id,
  type: 'true_false',
  question: 'العدد ٤ زوجي',
  answer: [answer],
  points: 1,
});

describe('T2 — DSL typed question types', () => {
  it('are exactly numeric, math_expression and true_false', () => {
    expect([...TYPED_QUIZ_QUESTION_TYPES]).toEqual(['numeric', 'math_expression', 'true_false']);
  });

  it('the action validator knows pause and activity (required fields)', () => {
    expect(
      validateAction({ id: 'p', type: 'pause', purpose: 'thinking', resume: 'auto' }).valid,
    ).toBe(true);
    expect(validateAction({ id: 'p', type: 'pause', purpose: 'thinking' }).valid).toBe(false);
    expect(
      validateAction({
        id: 'a',
        type: 'activity',
        pattern: 'prediction',
        prompt: 'x',
        inputType: 'choice',
        evaluation: 'ack',
      }).valid,
    ).toBe(true);
  });
});

describe('T4 — graders per source: evaluator keys and verdicts', () => {
  it('numeric: Arabic-Indic digits, ٫ and ، decimals, tolerance, units, precision', () => {
    const key = answerKeysOfQuestion(numeric('3.5'));
    expect(gradeTypedResponse('٣٫٥', key).outcome).toBe('correct');
    expect(gradeTypedResponse('3،5', key).outcome).toBe('correct');
    expect(gradeTypedResponse('۳.۵', key).outcome).toBe('correct');
    expect(gradeTypedResponse('7/2', key).outcome).toBe('correct');
    expect(gradeTypedResponse('3.6', key)).toEqual({ outcome: 'incorrect', code: 'WRONG_VALUE' });
    expect(gradeTypedResponse('3,5', key)).toEqual({
      outcome: 'invalid',
      code: 'AMBIGUOUS_NUMBER',
    });
    expect(gradeTypedResponse('ثلاثة', key).outcome).toBe('invalid');
    expect(gradeTypedResponse('   ', key).outcome).toBe('blank');

    const tolerant = answerKeysOfQuestion(numeric('9.8', { tolerance: { absolute: 0.05 } }));
    expect(gradeTypedResponse('9.84', tolerant)).toEqual({
      outcome: 'correct',
      code: 'WITHIN_TOLERANCE',
    });
    expect(gradeTypedResponse('9.9', tolerant).outcome).toBe('incorrect');

    const withUnit = answerKeysOfQuestion(numeric('300', { unit: 'Pa', unitRequired: true }));
    expect(gradeTypedResponse('300 Pa', withUnit).outcome).toBe('correct');
    expect(gradeTypedResponse('300', withUnit)).toEqual({
      outcome: 'incorrect',
      code: 'MISSING_UNIT',
    });
    expect(gradeTypedResponse('300 m', withUnit).code).toBe('WRONG_UNIT');

    const rounded = answerKeysOfQuestion(numeric('3.14159', { decimals: 2 }));
    expect(gradeTypedResponse('3.14', rounded).outcome).toBe('correct');
    expect(gradeTypedResponse('3.1', rounded)).toEqual({ outcome: 'incorrect', code: 'PRECISION' });
  });

  it('math expression: equivalent forms pass, a superficially similar one does not', () => {
    const key = answerKeysOfQuestion(expression(['2(x+2)']));
    expect(gradeTypedResponse('2x+4', key)).toMatchObject({
      outcome: 'correct',
      code: 'EQUIVALENT',
    });
    expect(gradeTypedResponse('4+2x', key).outcome).toBe('correct');
    expect(gradeTypedResponse('2x+2', key)).toMatchObject({
      outcome: 'incorrect',
      code: 'NOT_EQUIVALENT',
    });
    expect(gradeTypedResponse('2x+', key).outcome).toBe('invalid');
    // Any-of: a second accepted form.
    const anyOf = answerKeysOfQuestion(expression(['x=3', 'x=-3']));
    expect(gradeTypedResponse('x = -3', anyOf).outcome).toBe('correct');
  });

  it('true/false: the stored key and the learner words (Arabic or English)', () => {
    const key = answerKeysOfQuestion(trueFalse('true'));
    expect(gradeTypedResponse('true', key).outcome).toBe('correct');
    expect(gradeTypedResponse('صح', key).outcome).toBe('correct');
    expect(gradeTypedResponse('خطأ', key).outcome).toBe('incorrect');
    expect(gradeTypedResponse('ربما', key)).toEqual({ outcome: 'invalid', code: 'NOT_BOOLEAN' });
    expect(answerKeysOfQuestion(trueFalse('صحيح'))).toEqual([{ type: 'true_false', value: true }]);
  });

  it('a question with no usable key yields no key (never a guessed verdict)', () => {
    expect(answerKeysOfQuestion({ ...numeric('3'), answer: [] })).toEqual([]);
    expect(answerKeysOfQuestion(trueFalse('maybe'))).toEqual([]);
    expect(gradeTypedResponse('3', [])).toEqual({ outcome: 'unverifiable', code: 'KEY_INVALID' });
  });
});

describe('T4 — the secure TE grader (learner-quiz) on typed questions', () => {
  const questions = [numeric('3.5'), expression(['2(x+2)']), trueFalse('false')];

  it('correct / incorrect / unanswered are counted; the code is reported', () => {
    const graded = gradeQuizQuestions(questions, { n1: ['٣٫٥'], e1: ['2x+2'], t1: [''] }, false);
    expect(graded.results.map((r) => [r.questionId, r.status, r.earned])).toEqual([
      ['n1', 'correct', 2],
      ['e1', 'incorrect', 0],
      ['t1', 'unanswered', 0],
    ]);
    expect(graded.results[0]).toMatchObject({ code: 'MATCH' });
    expect(graded).toMatchObject({ earned: 2, possible: 4, pendingPossible: 0 });
    expect(graded.results[0]).not.toHaveProperty('correctAnswer');
  });

  it('an unreadable answer is `invalid`: not wrong and not counted', () => {
    const graded = gradeQuizQuestions([numeric('3.5')], { n1: ['3,5'] }, false);
    expect(graded.results[0]).toMatchObject({
      status: 'invalid',
      earned: 0,
      code: 'AMBIGUOUS_NUMBER',
    });
    expect(graded).toMatchObject({ earned: 0, possible: 0, pendingPossible: 2 });
  });

  it('a typed question with no usable key is `not_gradable` (not counted)', () => {
    const graded = gradeQuizQuestions([{ ...numeric('x'), answer: [] }], { n1: ['3'] }, false);
    expect(graded.results[0]!.status).toBe('not_gradable');
    expect(graded.pendingPossible).toBe(2);
  });

  it('reveal returns the stored key text, never a resolved option', () => {
    const graded = gradeQuizQuestions([numeric('3.5')], { n1: ['3'] }, true);
    expect(graded.results[0]!.correctAnswer).toEqual(['3.5']);
  });

  it('existing types grade exactly as before (choice and short answer untouched)', () => {
    const legacy: QuizQuestion[] = [
      {
        id: 'c',
        type: 'single',
        question: 'q',
        options: [
          { label: 'a', value: 'A' },
          { label: 'b', value: 'B' },
        ],
        answer: ['A'],
      },
      { id: 's', type: 'short_answer', question: 'q', answer: ['الكتلة'] },
    ];
    const graded = gradeQuizQuestions(legacy, { c: ['A'], s: ['الكتله'] }, false);
    expect(graded.results.map((r) => r.status)).toEqual(['correct', 'correct']);
    expect(graded.results.every((r) => !('code' in r))).toBe(true);
  });
});

describe('T5 — input checks and the browser grader (editor / preview only)', () => {
  it('checkTypedInput reads Arabic digits and flags the Latin comma', () => {
    expect(checkTypedInput('numeric', '١٢٫٥')).toBe('readable');
    expect(checkTypedInput('numeric', '12 m/s')).toBe('readable');
    expect(checkTypedInput('numeric', '1,5')).toBe('ambiguous');
    expect(checkTypedInput('numeric', 'abc')).toBe('unreadable');
    expect(checkTypedInput('numeric', '')).toBe('blank');
    expect(checkTypedInput('math_expression', '(x-1)/2')).toBe('readable');
    expect(checkTypedInput('math_expression', '2x+')).toBe('unreadable');
  });

  it('gradeTypedQuestions grades locally for an editor and never for a learner', () => {
    const questions = [numeric('3.5'), trueFalse('true')];
    const editor = gradeTypedQuestions(questions, { n1: '3.5', t1: 'false' });
    expect(editor.map((r) => [r.questionId, r.status])).toEqual([
      ['n1', 'correct'],
      ['t1', 'incorrect'],
    ]);
    const learner = gradeTypedQuestions(questions, { n1: '3.5', t1: 'true' }, { learner: true });
    expect(learner.every((r) => r.status === 'unavailable')).toBe(true);
  });

  it('typed questions leave the choice grader (no double grading)', () => {
    expect(gradeChoiceQuestions([numeric('3'), trueFalse('true')], {})).toEqual([]);
  });
});

describe('T6 — key verification extending check-quiz-keys (gated)', () => {
  const keyed = (answer: KeyedGuideItem['answer']): KeyedGuideItem => ({
    contentUnitId: 'u1',
    label: '1',
    element: 'try_it',
    number: 1,
    letter: null,
    display: '1',
    answer,
  });
  const STATEMENT = 'كتلة الجسم ثابتة عند نقله من مكان إلى آخر';
  const reference = (answer: KeyedGuideItem['answer'], question: string | null = null) =>
    [{ tag: 'ITEM_1', item: keyed(answer), question }] as CheckQuizReference[];
  const tagged = (question: QuizQuestion) =>
    ({ ...question, reference: 'ITEM_1' }) as unknown as QuizQuestion;

  it('without the development option a typed question is dropped exactly as today', () => {
    const result = verifyCheckQuizKeys(
      [tagged(numeric('300', { unit: 'Pa' }))],
      reference({ type: 'number', value: 300, unit: 'Pa' }),
    );
    expect(result.verified).toEqual([]);
    expect(result.failed[0]!.reason).toBe('a numeric question cannot be checked');
  });

  it('with it: a numeric key equal to the book answer is verified, tag stripped', () => {
    const result = verifyCheckQuizKeys(
      [tagged(numeric('300', { unit: 'Pa' }))],
      reference({ type: 'number', value: 300, unit: 'Pa' }),
      { typedAnswers: true },
    );
    expect(result.failed).toEqual([]);
    expect(result.verified[0]).not.toHaveProperty('reference');
  });

  it('with it: a wrong numeric key, a wrong truth value and a changed statement fail', () => {
    expect(
      verifyCheckQuizKeys(
        [tagged(numeric('150', { unit: 'Pa' }))],
        reference({ type: 'number', value: 300, unit: 'Pa' }),
        { typedAnswers: true },
      ).failed[0]!.reason,
    ).toBe('its key is not the approved answer');
    const tf = { ...trueFalse('true'), question: `صح أم خطأ: ${STATEMENT}` };
    expect(
      verifyCheckQuizKeys([tagged(tf)], reference({ type: 'bool', value: true }, STATEMENT), {
        typedAnswers: true,
      }).failed,
    ).toEqual([]);
    expect(
      verifyCheckQuizKeys(
        [tagged({ ...tf, answer: ['false'] })],
        reference({ type: 'bool', value: true }, STATEMENT),
        { typedAnswers: true },
      ).failed[0]!.reason,
    ).toBe('its key is not the approved answer');
    expect(
      verifyCheckQuizKeys(
        [tagged({ ...tf, question: `صح أم خطأ: ليس ${STATEMENT}` })],
        reference({ type: 'bool', value: true }, STATEMENT),
        { typedAnswers: true },
      ).failed[0]!.reason,
    ).toBe('its statement is not the book’s own');
  });

  it('typedKeyProblem: a key the evaluator cannot read is reported', () => {
    expect(typedKeyProblem(numeric('3.5'))).toBeNull();
    expect(typedKeyProblem(numeric('3,5'))).toMatch(/no usable|not readable|does not accept/);
    expect(typedKeyProblem(expression(['2x+']))).toMatch(/not readable/);
    expect(typedKeyProblem(trueFalse('maybe'))).toMatch(/no usable/);
  });
});
