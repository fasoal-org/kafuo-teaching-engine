import { boardTaskDisplay } from '@/lib/interaction/board-task-display';

/**
 * GTP DG5: the delivery compatibility entries (AD-6) for the interactive teaching additions
 * of `@openmaic/dsl` 0.11.7 (DG5 part): the `pause` and `activity` actions and the typed
 * quiz question types.
 *
 * | Addition | Where | Capability | A client without it gets |
 * |---|---|---|---|
 * | `pause` action | scene actions | `pause_v1` | the action removed (no silence) |
 * | `activity` action | scene actions | `activity_v1` | the action removed |
 * | `numeric` / `math_expression` question | quiz content | `typed_answer_v1` | a `short_answer` question |
 * | `true_false` question | quiz content | `typed_answer_v1` | a `single` question with «صح» / «خطأ» |
 * | `activity` with `conditional` (GTP V1.1 D1) | scene actions | `activity_conditional_v1` | the recheck removed |
 *
 * The question downgrade keeps the question (so a legacy client can still answer it, and
 * the server grader, which reads the STORED type, never meets a question the client did not
 * show: no phantom `unanswered`). The answer value is the same text either way: the
 * downgraded true/false options carry the values `true` / `false`, which the evaluator reads.
 *
 * Separately, and for EVERY learner whatever it declares, an `activity` action is rebuilt
 * through an allowlist ({@link learnerActivityAction}): its `key` and its help
 * `explanation` never leave the server under a learner grant (applied by
 * `sanitizeLearnerDelivery`, like quiz keys).
 *
 * Pure and dependency-free: the persistence route and any browser code can import it.
 */

export const PAUSE_CAPABILITY = 'pause_v1';
export const ACTIVITY_CAPABILITY = 'activity_v1';
export const TYPED_ANSWER_CAPABILITY = 'typed_answer_v1';
/**
 * GTP fix-plan V1.1 D1-delivery: an authored recheck (an `activity` carrying `conditional`,
 * DSL 0.11.8) is delivered only to a client that declares this (it skips the recheck in the
 * normal flow and plays it only after the decision asks). Any other client gets the recheck
 * action REMOVED (today's single-activity behaviour), never an activity it would play for
 * every learner.
 */
export const ACTIVITY_CONDITIONAL_CAPABILITY = 'activity_conditional_v1';

/** D1-delivery: an `activity` action that is an authored recheck (carries `conditional`). */
export function isConditionalActivity(action: unknown): boolean {
  return (
    typeof action === 'object' &&
    action !== null &&
    (action as { type?: unknown }).type === 'activity' &&
    (action as { conditional?: unknown }).conditional !== undefined
  );
}

export type InteractiveDeliveryCapability =
  | typeof PAUSE_CAPABILITY
  | typeof ACTIVITY_CAPABILITY
  | typeof TYPED_ANSWER_CAPABILITY;

/** The action entries; the visual list's projection reads them after its own entries. */
export const INTERACTIVE_ACTION_COMPATIBILITY: readonly {
  kind: 'action';
  actionType: string;
  capability: InteractiveDeliveryCapability;
}[] = [
  { kind: 'action', actionType: 'pause', capability: PAUSE_CAPABILITY },
  { kind: 'action', actionType: 'activity', capability: ACTIVITY_CAPABILITY },
];

/** The question entries: the type and what a client without the capability receives. */
export const INTERACTIVE_QUESTION_COMPATIBILITY: readonly {
  kind: 'question';
  questionType: string;
  capability: InteractiveDeliveryCapability;
  legacyType: 'short_answer' | 'single';
}[] = [
  {
    kind: 'question',
    questionType: 'numeric',
    capability: TYPED_ANSWER_CAPABILITY,
    legacyType: 'short_answer',
  },
  {
    kind: 'question',
    questionType: 'math_expression',
    capability: TYPED_ANSWER_CAPABILITY,
    legacyType: 'short_answer',
  },
  {
    kind: 'question',
    questionType: 'true_false',
    capability: TYPED_ANSWER_CAPABILITY,
    legacyType: 'single',
  },
];

/** The two options a legacy client shows for a `true_false` question. */
export const LEGACY_TRUE_FALSE_OPTIONS: readonly { label: string; value: string }[] = [
  { label: 'صح', value: 'true' },
  { label: 'خطأ', value: 'false' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const QUESTION_ENTRY = new Map(
  INTERACTIVE_QUESTION_COMPATIBILITY.map((entry) => [entry.questionType, entry]),
);

/** True for a typed answer question type (numeric, math expression, true/false). */
export function isTypedQuestionType(type: unknown): boolean {
  return typeof type === 'string' && QUESTION_ENTRY.has(type);
}

/** One question as a client with `capabilities` may receive it. The SAME object when kept. */
function projectQuestion(question: unknown, capabilities: ReadonlySet<string>): unknown {
  if (!isRecord(question)) return question;
  const entry = typeof question.type === 'string' ? QUESTION_ENTRY.get(question.type) : undefined;
  if (!entry || capabilities.has(entry.capability)) return question;
  if (entry.legacyType === 'single') {
    return {
      ...question,
      type: 'single',
      options: LEGACY_TRUE_FALSE_OPTIONS.map((option) => ({ ...option })),
    };
  }
  return { ...question, type: 'short_answer' };
}

/**
 * Quiz content for `capabilities`: typed questions downgraded for a client that does not
 * declare `typed_answer_v1`. The SAME object when nothing changes (every existing quiz).
 */
export function projectQuizContentFor<T>(content: T, capabilities: ReadonlySet<string>): T {
  if (!isRecord(content) || content.type !== 'quiz' || !Array.isArray(content.questions)) {
    return content;
  }
  const questions = content.questions as unknown[];
  const projected = questions.map((question) => projectQuestion(question, capabilities));
  return projected.every((question, index) => question === questions[index])
    ? content
    : ({ ...content, questions: projected } as T);
}

/** True when an object has the shape of an `activity` action. */
export function isActivityAction(
  value: unknown,
): value is Record<string, unknown> & { type: 'activity'; prompt: string; inputType: string } {
  return (
    isRecord(value) &&
    value.type === 'activity' &&
    typeof value.prompt === 'string' &&
    typeof value.inputType === 'string'
  );
}

/**
 * The learner projection of an `activity` action: an ALLOWLIST, so a grading field added
 * later is withheld by default. Never carries `key` or `help.explanation`.
 */
export function learnerActivityAction(action: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { type: 'activity' };
  for (const field of ['id', 'title', 'pattern', 'prompt', 'inputType', 'evaluation'] as const) {
    if (typeof action[field] === 'string') out[field] = action[field];
  }
  if (typeof out.prompt === 'string') out.prompt = boardTaskDisplay(action);
  // GTP fix-plan V1.1 C1-refusal: the ungraded-practice label (no answer content).
  if (action.practice === 'ungraded') out.practice = 'ungraded';
  // GTP fix-plan V1.1 D1: an authored recheck is delivered marked (the learner engine skips
  // it in the normal flow); only its trigger and the activity it names, no answer content.
  // An option's `rationale` is never delivered (the grade reply carries the chosen one).
  if (
    isRecord(action.conditional) &&
    typeof action.conditional.after === 'string' &&
    action.conditional.when === 'incorrect'
  ) {
    out.conditional = { after: action.conditional.after, when: 'incorrect' };
  }
  if (Array.isArray(action.options)) {
    out.options = action.options.filter(isRecord).map((option) => ({
      ...(typeof option.label === 'string' ? { label: option.label } : {}),
      ...(typeof option.value === 'string' ? { value: option.value } : {}),
    }));
  }
  if (isRecord(action.timer) && typeof action.timer.durationMs === 'number') {
    const timer = action.timer;
    out.timer = {
      durationMs: timer.durationMs,
      ...(typeof timer.extensionMs === 'number' ? { extensionMs: timer.extensionMs } : {}),
      ...(typeof timer.maxExtensions === 'number' ? { maxExtensions: timer.maxExtensions } : {}),
    };
  }
  if (isRecord(action.help)) {
    const help: Record<string, string> = {};
    if (typeof action.help.hint === 'string') help.hint = action.help.hint;
    if (typeof action.help.help === 'string') help.help = action.help.help;
    if (Object.keys(help).length > 0) out.help = help;
  }
  // The expected unit is part of the task, not of the key.
  if (
    isRecord(action.key) &&
    action.key.kind === 'numeric' &&
    typeof action.key.unit === 'string'
  ) {
    out.expectedUnit = action.key.unit;
  } else if (typeof action.expectedUnit === 'string') {
    // GTP fix-plan V1.1 C1 ruling 1 (a): a held scene's delivered activity is already in this
    // learner form (no key); a second pass keeps its expected unit.
    out.expectedUnit = action.expectedUnit;
  }
  return out;
}
