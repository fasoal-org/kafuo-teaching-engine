import type { QuizQuestion } from '@/lib/types/stage';
import { isTypedQuestionType } from '@/lib/delivery/interactive-compatibility';
import { answerKeysOfQuestion, gradeTypedResponse } from '@/lib/interaction/typed-answers';

export interface QuestionResult {
  questionId: string;
  correct: boolean | null;
  /**
   * `unavailable`: the browser holds no grading material for this question (a
   * learner delivery strips it, or the key is empty) or grading failed. It carries
   * no verdict and no score and leaves the scored total, the same way the secure
   * grader excludes `pending_review` / `not_gradable` (DG1-WP1, FR-DG1-01).
   */
  /**
   * `unanswered`: a gradable question left blank. It counts in the total with 0,
   * as the secure grader's `unanswered` does (DG1-WP1 F09).
   */
  status: 'correct' | 'incorrect' | 'unanswered' | 'unavailable';
  earned: number;
  aiComment?: string;
  /** GTP DG5-WP3: the evaluator's reason on a typed question (feedback only). */
  code?: string;
  /**
   * GTP remediation GT-13 (D4/D5): a TE web learner's backend grade, projected under the
   * current reveal policy: shown in review, never persisted (`learnerResultsForStorage`).
   */
  correctAnswer?: string;
  explanation?: string;
  feedback?: string;
  feedbackShownAtSubmission?: true;
  /**
   * GTP fix-plan V1.1 B5 (K4): no explanation for this bank question (its revision differs
   * from the graded one, or no revision was stored). Display only.
   */
  explanationUnavailable?: true;
}

/** Totals over a set of results; the one scoring rule for review, completion and tutor views. */
export interface QuizScoreSummary {
  earned: number;
  /** Points of every question with a verdict (`unavailable` excluded, `unanswered` included). */
  possible: number;
  correct: number;
  incorrect: number;
  unanswered: number;
  unavailable: number;
}

/**
 * Summarize results against their questions. A question with no result, or an
 * `unavailable` one, adds nothing to `possible`; `unanswered` adds its points with 0.
 */
export function summarizeQuizResults(
  questions: QuizQuestion[],
  results: QuestionResult[],
): QuizScoreSummary {
  const byId = new Map(results.map((r) => [r.questionId, r]));
  const summary: QuizScoreSummary = {
    earned: 0,
    possible: 0,
    correct: 0,
    incorrect: 0,
    unanswered: 0,
    unavailable: 0,
  };
  for (const q of questions) {
    const r = byId.get(q.id);
    if (!r || r.status === 'unavailable') {
      if (r) summary.unavailable += 1;
      continue;
    }
    summary.possible += q.points ?? 1;
    summary.earned += r.earned;
    summary[r.status] += 1;
  }
  return summary;
}

/**
 * Results safe to show under a learner grant: none. A learner's browser holds no
 * keys, so any stored result (an old review, a client-written record) is untrusted
 * and is shown as `unavailable` (DG1-WP1 F08).
 */
export function learnerSafeResults(
  questions: QuizQuestion[],
  results: QuestionResult[],
): QuestionResult[] {
  const ids = new Set(results.map((r) => r.questionId));
  return questions.filter((q) => ids.has(q.id)).map(unavailableResult);
}

/**
 * Whether a question arrived in the learner-delivery shape: `sanitizeLearnerDelivery`
 * withholds `answer`, `analysis`, `commentPrompt` and `hasAnswer`. Generated
 * questions always carry `hasAnswer` (true for choices, false for text), so an
 * editor or preview question never matches.
 */
export function isLearnerDeliveredQuestion(q: QuizQuestion): boolean {
  return (
    q.answer === undefined &&
    q.analysis === undefined &&
    q.commentPrompt === undefined &&
    q.hasAnswer === undefined
  );
}

/** A result with no verdict and no score: the question is not graded in the browser. */
export function unavailableResult(q: QuizQuestion): QuestionResult {
  return { questionId: q.id, correct: null, status: 'unavailable', earned: 0 };
}

/** Points of the questions that received a verdict; `unavailable` questions are excluded. */
export function countedPoints(questions: QuizQuestion[], results: QuestionResult[]): number {
  return summarizeQuizResults(questions, results).possible;
}

export function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

export function toArray(v: string | string[] | undefined): string[] {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * Whether a question is graded as open text (AI) rather than by exact
 * answer-key match. Classification is by the explicit `type` only: an
 * unanswered choice question (empty `answer`) is still a choice question and
 * must not be re-routed to AI grading. `hasAnswer` does not override the type.
 */
export function isShortAnswer(q: QuizQuestion): boolean {
  return q.type === 'short_answer';
}

/**
 * Resolve a PERSISTED answer-key entry to an option value. Exact, unique
 * alignment only (per review): an entry that exactly equals one option VALUE
 * resolves to it; one that exactly equals exactly one option LABEL resolves
 * to that option's value. Unknown or ambiguous entries stay unresolved —
 * no case folding, whitespace/Unicode normalization, or wrapper/prefix
 * interpretation is applied.
 *
 * This compatibility resolution exists for the stored key, whose form is
 * whatever the generator wrote. A learner submission is produced by the UI
 * from the option values themselves, so it is compared as-is — see
 * `gradeChoiceQuestions`.
 */
export function resolveAnswerKeyToValue(q: QuizQuestion, answer: string): string {
  const opts = q.options ?? [];
  if (opts.length === 0) return answer;
  const valueMatches = opts.filter((o) => o.value === answer);
  if (valueMatches.length === 1) return valueMatches[0].value;
  const labelMatches = opts.filter((o) => o.label === answer);
  if (labelMatches.length === 1) return labelMatches[0].value;
  return answer;
}

/**
 * Review-UI projection of the same exact resolver used for grading: whether
 * an option's value is among the question's resolved correct-answer values.
 * Receives the question so label-stored keys resolve through the identical
 * exact/unique alignment instead of a separate fuzzy matcher.
 */
export function answerIncludesOption(q: QuizQuestion, optionValue: string): boolean {
  return toArray(q.answer).some((a) => resolveAnswerKeyToValue(q, a) === optionValue);
}

/**
 * The question's key as option values, or `null` when it cannot be graded here:
 * no key (a learner delivery strips it), an empty key, or a key entry that matches
 * no option (an obsolete key). Mirrors the secure grader's `not_gradable`.
 */
function usableChoiceKey(q: QuizQuestion): string[] | null {
  const resolved = toArray(q.answer).map((a) => resolveAnswerKeyToValue(q, a));
  if (resolved.length === 0) return null;
  const options = q.options ?? [];
  if (options.length > 0) {
    const values = new Set(options.map((o) => o.value));
    if (!resolved.every((v) => values.has(v))) return null;
  }
  return resolved;
}

/**
 * Grade choice questions locally. Returns results only for non-short-answer questions.
 * Under a learner grant (`learner: true`) nothing is graded in the browser: every
 * choice is `unavailable` (DG1-WP1 F08).
 */
export function gradeChoiceQuestions(
  questions: QuizQuestion[],
  answers: Record<string, string | string[]>,
  options: { learner?: boolean } = {},
): QuestionResult[] {
  return questions
    .filter((q) => !isShortAnswer(q) && !isTypedQuestionType(q.type))
    .map((q) => {
      const pts = q.points ?? 1;
      // Compatibility resolution applies to the persisted key only. The
      // submission is a value the UI produced from the options, so resolving
      // it too would let a label (or any alias the key accepts) be submitted
      // and accepted as a different option.
      const correctAnswer = options.learner ? null : usableChoiceKey(q);
      // Nothing trustworthy to compare against: no verdict, never a guessed one.
      if (!correctAnswer) return unavailableResult(q);
      const userAnswer = toArray(answers[q.id]);
      if (userAnswer.length === 0) {
        // A blank answer is its own outcome: counted with 0, never "wrong" (F09).
        return { questionId: q.id, correct: false, status: 'unanswered' as const, earned: 0 };
      }
      const correct = arraysEqual(userAnswer, correctAnswer);
      return {
        questionId: q.id,
        correct,
        status: correct ? ('correct' as const) : ('incorrect' as const),
        earned: correct ? pts : 0,
      };
    });
}

/**
 * GTP DG5-WP3: grade the typed questions (numeric, math expression, true/false) locally
 * with the shared evaluator, for an editor or preview (the key is present). Under a
 * learner grant nothing is graded in the browser (`unavailable`), exactly like choices.
 * An unreadable or undecidable response is `unavailable` (never a guessed verdict).
 */
export function gradeTypedQuestions(
  questions: QuizQuestion[],
  answers: Record<string, string | string[]>,
  options: { learner?: boolean } = {},
): QuestionResult[] {
  return questions
    .filter((q) => isTypedQuestionType(q.type))
    .map((q) => {
      const pts = q.points ?? 1;
      // GTP fix-plan V1.1 D3-review-2 (m10 browser): a typed question exists only in a g5.v16
      // package (the check-quiz keeps one only with `typedAnswers`), so its key reads as the
      // server grades a g5.v16 typed key (`rules: 'gtp11'`); pinned versions carry none.
      const keys = options.learner ? [] : answerKeysOfQuestion(q, { gtp11: true });
      if (keys.length === 0) return unavailableResult(q);
      const raw = toArray(answers[q.id])[0] ?? '';
      const verdict = gradeTypedResponse(raw, keys);
      if (verdict.outcome === 'blank') {
        return { questionId: q.id, correct: false, status: 'unanswered' as const, earned: 0 };
      }
      if (verdict.outcome !== 'correct' && verdict.outcome !== 'incorrect') {
        return { ...unavailableResult(q), code: verdict.code };
      }
      const correct = verdict.outcome === 'correct';
      return {
        questionId: q.id,
        correct,
        status: correct ? ('correct' as const) : ('incorrect' as const),
        earned: correct ? pts : 0,
        code: verdict.code,
      };
    });
}
