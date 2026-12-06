/**
 * GTP DG5-WP1 / WP4: the pure rules of the two interactive actions of `@openmaic/dsl`
 * 0.11.7 — `pause` and the in-slide `activity`.
 *
 * - {@link pauseStructureProblems} / {@link activityStructureProblems}: structure (the
 *   write and generation validators call them; identity-only messages, never the prompt or
 *   the key).
 * - {@link evaluateActivityResponse}: acknowledgment or deterministic evaluation (T3).
 *   `ack` patterns are never judged; `graded` has no approved grader wired, so it is kept
 *   for review and never scored; a `deterministic` activity needs a usable key.
 * - {@link academicActivityFindings}: academic validation (T6) — the key must be evaluable
 *   AND carry authoritative evidence (GT-05, {@link assessActivityKey}: a key never verifies
 *   itself), the prompt and help must not state the answer, and the MATH limits (X3,
 *   DEC-12) hold.
 *
 * Evidence class: every activity response is FORMATIVE (FR-E8-05). Nothing here can
 * produce mastery or formal credit.
 *
 * Pure and client-safe. Never throws.
 */
import {
  ACTIVITY_CONDITIONAL_WHEN,
  ACTIVITY_EVALUATIONS,
  ACTIVITY_INPUT_TYPES,
  ACTIVITY_PATTERNS,
  PAUSE_PURPOSES,
  PAUSE_RESUME_MODES,
  type ActivityAction,
  type ActivityKey,
} from '@openmaic/dsl';

import { authoredPauseMs, MAX_PAUSE_MS } from '@/lib/choreography/pause';
import { booleanFromWord, normalizeText, type AnswerCode } from '@/lib/math-evaluator';
import { answerKeysOfActivity, gradeTypedResponse } from '@/lib/interaction/typed-answers';

export { MAX_PAUSE_MS };
/** Longest activity timer, and longest single extension (ms). */
export const MAX_ACTIVITY_TIMER_MS = 15 * 60_000;
export const MAX_ACTIVITY_EXTENSIONS = 3;
/** Longest activity prompt / option / help text (characters). */
export const MAX_ACTIVITY_TEXT_CHARS = 1_000;

export interface InteractiveProblem {
  path: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isIn = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

const positiveMs = (value: unknown, max: number): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max;

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ACTIVITY_TEXT_CHARS;

// ── pause ────────────────────────────────────────────────────────────────────────────

/** WP1-T1: structure of a `pause`. */
export function pauseStructureProblems(action: Record<string, unknown>): InteractiveProblem[] {
  const out: InteractiveProblem[] = [];
  if (!isIn(PAUSE_PURPOSES, action.purpose)) {
    out.push({ path: '/purpose', message: 'pause has an unknown purpose' });
  }
  if (!isIn(PAUSE_RESUME_MODES, action.resume)) {
    out.push({ path: '/resume', message: 'pause has an unknown resume mode' });
  }
  if (action.resume === 'auto' && !positiveMs(action.durationMs, MAX_PAUSE_MS)) {
    out.push({
      path: '/durationMs',
      message: `an automatic pause needs a duration between 1 and ${MAX_PAUSE_MS} ms`,
    });
  }
  if (
    action.resume === 'learner' &&
    action.durationMs !== undefined &&
    !positiveMs(action.durationMs, MAX_PAUSE_MS)
  ) {
    out.push({ path: '/durationMs', message: 'a suggested pause length is out of range' });
  }
  return out;
}

/** The authored teaching time of a pause (DEC-02 a): one rule, `lib/choreography/pause`. */
export { authoredPauseMs };

// ── activity structure ───────────────────────────────────────────────────────────────

/** The key kind each input type needs (a `deterministic` activity). */
const KEY_KIND_OF_INPUT: Record<(typeof ACTIVITY_INPUT_TYPES)[number], ActivityKey['kind']> = {
  choice: 'choice',
  true_false: 'true_false',
  numeric: 'numeric',
  math_expression: 'math_expression',
  free_text: 'text',
};

/**
 * Patterns that are acknowledged, never judged (WP4 table): a prediction is never praised
 * as correct before the teaching resolves it; a self-explanation and a reflection are
 * never graded.
 */
export const ACK_ONLY_PATTERNS: ReadonlySet<string> = new Set([
  'prediction',
  'self_explanation',
  'reflection',
]);

/** WP4-T1: structure of an `activity`. */
export function activityStructureProblems(action: Record<string, unknown>): InteractiveProblem[] {
  const out: InteractiveProblem[] = [];
  if (!isIn(ACTIVITY_PATTERNS, action.pattern)) {
    out.push({ path: '/pattern', message: 'activity has an unknown pattern' });
  }
  if (!isIn(ACTIVITY_INPUT_TYPES, action.inputType)) {
    out.push({ path: '/inputType', message: 'activity has an unknown input type' });
  }
  if (!isIn(ACTIVITY_EVALUATIONS, action.evaluation)) {
    out.push({ path: '/evaluation', message: 'activity has an unknown evaluation' });
  }
  if (!text(action.prompt)) {
    out.push({ path: '/prompt', message: 'activity needs a prompt (at most 1000 characters)' });
  }
  if (typeof action.pattern === 'string' && ACK_ONLY_PATTERNS.has(action.pattern)) {
    if (action.evaluation !== 'ack') {
      out.push({
        path: '/evaluation',
        message: `a ${action.pattern} is acknowledged, never judged`,
      });
    }
  }
  if (action.inputType === 'choice') {
    const options = action.options;
    const values = Array.isArray(options)
      ? options.filter(isRecord).map((option) => option.value)
      : [];
    if (
      !Array.isArray(options) ||
      options.length < 2 ||
      values.length !== options.length ||
      !options.every((option) => isRecord(option) && text(option.label) && text(option.value)) ||
      new Set(values).size !== values.length
    ) {
      out.push({
        path: '/options',
        message: 'a choice activity needs two or more distinct options',
      });
    }
  }
  if (action.evaluation === 'deterministic') {
    const key = action.key;
    const wanted = isIn(ACTIVITY_INPUT_TYPES, action.inputType)
      ? KEY_KIND_OF_INPUT[action.inputType]
      : null;
    if (!isRecord(key) || key.kind !== wanted) {
      out.push({ path: '/key', message: 'a deterministic activity needs a key of its input type' });
    }
  } else if (action.key !== undefined) {
    out.push({ path: '/key', message: 'only a deterministic activity carries a key' });
  }
  if (action.timer !== undefined) {
    const timer = action.timer;
    if (!isRecord(timer) || !positiveMs(timer.durationMs, MAX_ACTIVITY_TIMER_MS)) {
      out.push({ path: '/timer/durationMs', message: 'activity timer duration is out of range' });
    } else {
      if (
        timer.extensionMs !== undefined &&
        !positiveMs(timer.extensionMs, MAX_ACTIVITY_TIMER_MS)
      ) {
        out.push({ path: '/timer/extensionMs', message: 'timer extension is out of range' });
      }
      if (
        timer.maxExtensions !== undefined &&
        (!Number.isInteger(timer.maxExtensions) ||
          (timer.maxExtensions as number) < 0 ||
          (timer.maxExtensions as number) > MAX_ACTIVITY_EXTENSIONS)
      ) {
        out.push({ path: '/timer/maxExtensions', message: 'timer extensions are out of range' });
      }
    }
  }
  if (action.help !== undefined) {
    const help = action.help;
    if (
      !isRecord(help) ||
      (['hint', 'help', 'explanation'] as const).some(
        (tier) => help[tier] !== undefined && !text(help[tier]),
      )
    ) {
      out.push({ path: '/help', message: 'activity help tiers must be short texts' });
    }
  }
  // GTP fix-plan V1.1 D1: an option rationale is a short text (checked only when present).
  if (
    Array.isArray(action.options) &&
    action.options.some(
      (option) => isRecord(option) && option.rationale !== undefined && !text(option.rationale),
    )
  ) {
    out.push({ path: '/options', message: 'an option rationale must be a short text' });
  }
  // D1: an authored recheck names another activity, triggers on `incorrect` only, needs a
  // verdict of its own (never `ack`) and is never the required independent application
  // (a recheck may not play, so completion never depends on it).
  if (action.conditional !== undefined) {
    const conditional = action.conditional;
    if (
      !isRecord(conditional) ||
      !isIn(ACTIVITY_CONDITIONAL_WHEN, conditional.when) ||
      typeof conditional.after !== 'string' ||
      conditional.after.trim() === '' ||
      conditional.after === action.id
    ) {
      out.push({
        path: '/conditional',
        message: 'a recheck names another activity and triggers on incorrect only',
      });
    }
    if (action.evaluation === 'ack' || action.pattern === 'independent_application') {
      out.push({
        path: '/conditional',
        message: 'a recheck is checked (never ack) and never the required application',
      });
    }
  }
  return out;
}

/**
 * GTP fix-plan V1.1 D1: the id of `activityId`'s authored recheck — the action right after
 * it, when that is a conditional activity naming it — or null.
 */
export function authoredRecheckIdOf(
  actions: readonly unknown[] | null | undefined,
  activityId: string,
): string | null {
  const list = actions ?? [];
  const index = list.findIndex((action) => isRecord(action) && action.id === activityId);
  const next = index >= 0 ? list[index + 1] : undefined;
  return isRecord(next) &&
    next.type === 'activity' &&
    typeof next.id === 'string' &&
    isRecord(next.conditional) &&
    next.conditional.after === activityId
    ? next.id
    : null;
}

/**
 * GTP fix-plan V1.1 D1: where an authored recheck may sit. A `conditional` activity comes
 * DIRECTLY after the non-conditional activity it names (so it never chains, never loops,
 * and the lecture's authored next point is simply the action after it). Any other action:
 * no rule (empty).
 */
export function conditionalPlacementProblems(
  actions: readonly unknown[],
  index: number,
): InteractiveProblem[] {
  const action = actions[index];
  if (!isRecord(action) || action.type !== 'activity' || action.conditional === undefined) {
    return [];
  }
  const after = isRecord(action.conditional) ? action.conditional.after : undefined;
  const before = index > 0 ? actions[index - 1] : undefined;
  if (
    !isRecord(before) ||
    before.type !== 'activity' ||
    before.conditional !== undefined ||
    typeof after !== 'string' ||
    before.id !== after
  ) {
    return [
      {
        path: '/conditional/after',
        message: 'a recheck comes directly after the (non-recheck) activity it names',
      },
    ];
  }
  return [];
}

// ── evaluation (WP4-T3) ──────────────────────────────────────────────────────────────

/**
 * What a response became. `acknowledged` (an `ack` activity) and `pending_review` (no
 * approved grader) carry no verdict; `invalid` and `not_gradable` are never wrong.
 */
export type ActivityResponseStatus =
  | 'correct'
  | 'incorrect'
  | 'unanswered'
  | 'invalid'
  | 'not_gradable'
  | 'acknowledged'
  | 'pending_review';

export interface ActivityEvaluationResult {
  status: ActivityResponseStatus;
  code?:
    | AnswerCode
    | 'CHOICE_MATCH'
    | 'CHOICE_MISMATCH'
    | 'CHOICE_UNKNOWN'
    | 'TEXT_MATCH'
    | 'TEXT_MISMATCH';
  /** Always formative (FR-E8-05): an activity never counts toward mastery. */
  evidenceClass: 'formative';
}

const formative = (
  status: ActivityResponseStatus,
  code?: ActivityEvaluationResult['code'],
): ActivityEvaluationResult => ({ status, ...(code ? { code } : {}), evidenceClass: 'formative' });

/**
 * WP4-T3: one response to one activity. The activity must carry its key (an editor, a
 * preview, or the server grader reading the stored scene): under a learner delivery the
 * key is stripped, so a deterministic activity is `not_gradable` here — the client then
 * asks the server, never guesses.
 */
export function evaluateActivityResponse(
  activity: Pick<ActivityAction, 'evaluation' | 'inputType' | 'key' | 'options'>,
  response: string | null | undefined,
): ActivityEvaluationResult {
  const answered = typeof response === 'string' && response.normalize('NFKC').trim() !== '';
  if (activity.evaluation === 'ack') {
    return formative(answered ? 'acknowledged' : 'unanswered');
  }
  if (activity.evaluation === 'graded') {
    // No grader is approved for an activity path (MP §8): kept, never scored.
    return formative(answered ? 'pending_review' : 'unanswered');
  }
  const key = activity.key;
  if (!key) return formative('not_gradable', 'KEY_INVALID');
  if (!answered) return formative('unanswered', 'BLANK');
  const value = response as string;
  switch (key.kind) {
    case 'choice': {
      const values = new Set((activity.options ?? []).map((option) => option.value));
      const keyed = Array.isArray(key.values) ? key.values : [];
      if (keyed.length !== 1 || !values.has(keyed[0]!))
        return formative('not_gradable', 'KEY_INVALID');
      if (!values.has(value)) return formative('invalid', 'CHOICE_UNKNOWN');
      return value === keyed[0]
        ? formative('correct', 'CHOICE_MATCH')
        : formative('incorrect', 'CHOICE_MISMATCH');
    }
    case 'text': {
      const accepted = (Array.isArray(key.accepted) ? key.accepted : [])
        .map((entry) => normalizeText(String(entry)))
        .filter((entry) => entry !== '');
      if (accepted.length === 0) return formative('not_gradable', 'KEY_INVALID');
      return accepted.includes(normalizeText(value))
        ? formative('correct', 'TEXT_MATCH')
        : formative('incorrect', 'TEXT_MISMATCH');
    }
    default: {
      const verdict = gradeTypedResponse(value, answerKeysOfActivity(key));
      switch (verdict.outcome) {
        case 'correct':
          return formative('correct', verdict.code);
        case 'incorrect':
          // GTP fix-plan V1.1 C3: a required unit left out is asked again, never wrong.
          return verdict.code === 'MISSING_UNIT'
            ? formative('invalid', verdict.code)
            : formative('incorrect', verdict.code);
        case 'blank':
          return formative('unanswered', verdict.code);
        case 'invalid':
          return formative('invalid', verdict.code);
        default:
          return formative('not_gradable', verdict.code);
      }
    }
  }
}

// ── academic validation (WP4-T6) ─────────────────────────────────────────────────────

export type AcademicActivityCode =
  /** The key cannot be read by the evaluator or does not accept its own answer. */
  | 'ACTIVITY_KEY_UNVERIFIED'
  /**
   * GT-05: an evaluable key with no authoritative evidence (no approved guide answer, no
   * supported calculation): the activity is not scored (acknowledged, or it leaves).
   */
  | 'ACTIVITY_KEY_UNAUTHORITATIVE'
  /**
   * GT-05: a `graded` activity: its only reference is the generated explanation, so it is
   * not scored (acknowledged, or it leaves).
   */
  | 'ACTIVITY_GRADED_UNAUTHORITATIVE'
  /** The prompt, an option text other than the answer, or the hint/help states the answer. */
  | 'ACTIVITY_ANSWER_LEAK'
  /** MATH step completion without a verified key (X3 limitation). */
  | 'ACTIVITY_MATH_STEP_KEY_UNVERIFIED'
  /** A MATH activity or authored pause that needs DEC-12 (b)/(c), still deferred: queued. */
  | 'ACTIVITY_MATH_DEC12_PENDING'
  /**
   * GTP DG5 T1 (Mathematics Skill v6, D-1): a MATH `guided_discovery` without a verified
   * key is guided practice, which stays deferred (X3).
   */
  | 'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED'
  /** GTP DG5 T1 (Mathematics Skill v6): a second authored pause on one MATH scene. */
  | 'ACTIVITY_MATH_PAUSE_LIMIT'
  /** GTP DG5 T1: a text the learner sees before the attempt states a guide's approved answer. */
  | 'ACTIVITY_GUIDE_ANSWER_LEAK';

export interface AcademicActivityFinding {
  code: AcademicActivityCode;
  /** Identity only: which part, never the text or the key. */
  where: 'key' | 'prompt' | 'help' | 'options' | 'pattern';
}

/** The canonical answer text of a key (what must not appear before the attempt). */
function answerTextsOf(activity: Pick<ActivityAction, 'key' | 'options'>): string[] {
  const key = activity.key;
  if (!key) return [];
  switch (key.kind) {
    case 'numeric':
      return [key.value];
    case 'math_expression':
      return [key.expression];
    case 'text':
      return key.accepted ?? [];
    case 'choice':
      return (activity.options ?? [])
        .filter((option) => key.values?.includes(option.value))
        .map((option) => option.label);
    default:
      return [];
  }
}

/** A stated answer: a normalized text contains the normalized answer as a whole token run. */
function states(haystack: string, answer: string): boolean {
  const a = normalizeText(answer).replace(/\s+/g, '');
  if (a.length < 1) return false;
  const h = normalizeText(haystack).replace(/\s+/g, '');
  if (!h.includes(a)) return false;
  // A one- or two-character answer («5», «x») would match everywhere: only an exact
  // standalone statement («= 5», «الجواب 5») counts, read on the spaced text.
  if (a.length <= 2) {
    const spaced = ` ${normalizeText(haystack)} `;
    const escaped = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // «= 5», «الجواب 5»: the answer right after a statement word, not inside a number.
    return new RegExp(`(?:=|الجواب|الاجابه|الاجابة|answer)\\s*${escaped}(?![\\p{N}.,٫])`, 'u').test(
      spaced,
    );
  }
  return true;
}

/**
 * GTP fix-plan V1.1 D1-review Minor 6: whether an authored recheck gives its original's
 * answer away — its key is the original's answer, or its prompt or an option label states
 * it (the same {@link states} matcher as the leak rule). Such a recheck checks nothing.
 */
export function recheckRestatesOriginal(
  recheck: Pick<ActivityAction, 'key' | 'options' | 'prompt'>,
  original: Pick<ActivityAction, 'key' | 'options'>,
): boolean {
  const compact = (text: string) => normalizeText(text).replace(/\s+/g, '');
  const answers = answerTextsOf(original).filter((answer) => compact(answer) !== '');
  if (answers.length === 0) return false;
  const own = new Set(answerTextsOf(recheck).map(compact));
  if (answers.some((answer) => own.has(compact(answer)))) return true;
  // An option that IS the original's answer («42»): a short answer needs no statement word.
  const labels = new Set((recheck.options ?? []).map((option) => compact(option?.label ?? '')));
  if (answers.some((answer) => labels.has(compact(answer)))) return true;
  const texts = [
    recheck.prompt ?? '',
    ...(recheck.options ?? []).map((option) => option?.label ?? ''),
  ];
  return answers.some((answer) => texts.some((text) => states(text, answer)));
}

/**
 * GT-05: where a key's academic truth comes from. Never the key itself: a generated
 * answer that accepts its own form proves only that the evaluator can read it.
 * - `teacher_guide`: the key states the approved answer of the one keyed book item of the
 *   scene's guide plan it matches (`activity-key-authority.ts`, the `check-quiz-keys`
 *   comparators);
 * - `deterministic_calculation`: the prompt is one closed calculation the shared evaluator
 *   computes, and the key is its value.
 */
export type ActivityKeyAuthority = 'teacher_guide' | 'deterministic_calculation';

/**
 * GT-05: the separate facts about one activity key, each answered on its own:
 * - `structural`: a key of the input type's kind (a choice key names exactly one option);
 * - `expressionValid`: the evaluator reads the key (numeric and math expression);
 * - `evaluable`: the evaluator accepts the key's own form, so a response can be judged
 *   deterministically — NOT that the key is right;
 * - `authority`: the evidence the key is right, supplied by the server from trusted
 *   material (`null`: none);
 * - `gradable`: a deterministic, evaluable key with authority — the only key that scores;
 * - `masteryEligible`: always false (FR-E8-05: an activity is formative evidence).
 */
export interface ActivityKeyAssessment {
  structural: boolean;
  expressionValid: boolean;
  evaluable: boolean;
  authority: ActivityKeyAuthority | null;
  gradable: boolean;
  masteryEligible: false;
}

function keyStructural(activity: Pick<ActivityAction, 'key' | 'options' | 'inputType'>): boolean {
  const key = activity.key;
  if (!key || typeof key !== 'object') return false;
  const wanted = isIn(ACTIVITY_INPUT_TYPES, activity.inputType)
    ? KEY_KIND_OF_INPUT[activity.inputType]
    : null;
  if (key.kind !== wanted) return false;
  switch (key.kind) {
    case 'choice': {
      const values = new Set((activity.options ?? []).map((option) => option.value));
      return Array.isArray(key.values) && key.values.length === 1 && values.has(key.values[0]!);
    }
    case 'true_false':
      return typeof key.value === 'boolean';
    case 'text':
      return (key.accepted ?? []).some((entry) => normalizeText(String(entry)) !== '');
    case 'numeric':
      // GT-05 challenge 2 (P5): `decimals` is a whole number of 0 or more, or absent; a
      // negative or fractional one is ignored by the evaluator and would widen authority.
      return (
        typeof key.value === 'string' &&
        key.value.trim() !== '' &&
        (key.decimals === undefined || (Number.isInteger(key.decimals) && key.decimals >= 0))
      );
    case 'math_expression':
      return typeof key.expression === 'string' && key.expression.trim() !== '';
    default:
      return false;
  }
}

/**
 * Deterministic evaluability (WP4-T6, formerly `activityKeyVerified`): the key is
 * structural and the evaluator accepts its own form. This is a property of the key's
 * SHAPE; it never says the key is the right answer (GT-05).
 */
export function activityKeyEvaluable(
  activity: Pick<ActivityAction, 'key' | 'options' | 'inputType'>,
): boolean {
  const key = activity.key;
  if (!key) return false;
  switch (key.kind) {
    case 'choice': {
      const values = new Set((activity.options ?? []).map((option) => option.value));
      return Array.isArray(key.values) && key.values.length === 1 && values.has(key.values[0]!);
    }
    case 'true_false':
      return typeof key.value === 'boolean';
    case 'text':
      return (key.accepted ?? []).some((entry) => normalizeText(String(entry)) !== '');
    case 'numeric': {
      const self = `${key.value}${key.unit ? ` ${key.unit}` : ''}`;
      return gradeTypedResponse(self, answerKeysOfActivity(key)).outcome === 'correct';
    }
    case 'math_expression':
      if (key.syntax === 'board_tex') {
        // A TeX key is read by the evaluator; it must at least parse.
        return gradeTypedResponse('0', answerKeysOfActivity(key)).code !== 'KEY_INVALID';
      }
      return gradeTypedResponse(key.expression, answerKeysOfActivity(key)).outcome === 'correct';
    default:
      return false;
  }
}

/** GT-05: every fact about one key; `authority` is passed in, never derived from the key. */
export function assessActivityKey(
  activity: Pick<ActivityAction, 'key' | 'options' | 'inputType' | 'evaluation'>,
  authority: ActivityKeyAuthority | null = null,
): ActivityKeyAssessment {
  const structural = keyStructural(activity);
  const key = activity.key;
  const expressionValid =
    structural &&
    (key?.kind === 'numeric' || key?.kind === 'math_expression'
      ? gradeTypedResponse('0', answerKeysOfActivity(key)).code !== 'KEY_INVALID'
      : true);
  const evaluable = expressionValid && activityKeyEvaluable(activity);
  const grantedAuthority = evaluable ? authority : null;
  return {
    structural,
    expressionValid,
    evaluable,
    authority: grantedAuthority,
    gradable: activity.evaluation === 'deterministic' && evaluable && grantedAuthority !== null,
    masteryEligible: false,
  };
}

/**
 * GT-05: the ungraded form of an activity whose key has no authority (or a `graded`
 * activity, whose only reference is the generated explanation): acknowledged, its key and
 * its generated explanation out (an unverified worked answer is never shown as the
 * answer); prompt, options, timer, hint and help kept. The SAME activity when it is `ack`.
 */
export function ungradedActivity<T extends ActivityAction>(activity: T): T {
  if (activity.evaluation === 'ack') return activity;
  // GTP fix-plan V1.1 C2: the authority binding leaves with the key.
  const { key: _key, authority: _authority, ...rest } = activity;
  const out = { ...rest, evaluation: 'ack' } as T;
  if (activity.help) {
    const { explanation: _explanation, ...help } = activity.help;
    if (Object.keys(help).length > 0) out.help = help;
    else delete out.help;
  }
  return out;
}

/**
 * WP4-T6 academic validation of one activity. `subject` is the Stage subject code
 * (`MATH`, `PHYSICS`, …). Callers with a guide-answer guard also run its narration check
 * over {@link activityGuardTexts} (the guide's approved answers, before the attempt).
 */
export function academicActivityFindings(
  activity: Pick<
    ActivityAction,
    'pattern' | 'evaluation' | 'inputType' | 'key' | 'options' | 'prompt' | 'help'
  >,
  context: {
    subject?: string | null;
    /**
     * GTP DG5 T1: the Mathematics Skill the scene's Teaching Model pins (`v6` on g5.v16,
     * d-9 b). Absent: every other version, judged exactly as before.
     */
    mathSkill?: 'v6';
    /**
     * GT-05: the authoritative evidence for the key, found by the server from trusted
     * material (`activity-key-authority.ts`). Absent or `null`: none — a deterministic key
     * is then never verified, however well it accepts itself.
     */
    keyAuthority?: ActivityKeyAuthority | null;
  } = {},
): AcademicActivityFinding[] {
  const out: AcademicActivityFinding[] = [];
  const assessment = assessActivityKey(activity, context.keyAuthority ?? null);
  // GT-05: verified = gradable (evaluable AND authoritative); self-agreement is not enough.
  const verified = assessment.gradable;
  if (activity.evaluation === 'deterministic' && !assessment.evaluable) {
    out.push({ code: 'ACTIVITY_KEY_UNVERIFIED', where: 'key' });
  } else if (activity.evaluation === 'deterministic' && !verified) {
    out.push({ code: 'ACTIVITY_KEY_UNAUTHORITATIVE', where: 'key' });
  } else if (activity.evaluation === 'graded' && !context.keyAuthority) {
    // GTP fix-plan V1.1 C1 (K7): an open written answer bound to a teacher-guide model answer
    // (the server's verified binding) is graded against it; unbound, it has no authority.
    out.push({ code: 'ACTIVITY_GRADED_UNAUTHORITATIVE', where: 'key' });
  }
  const answers = answerTextsOf(activity);
  if (answers.some((answer) => states(activity.prompt ?? '', answer))) {
    out.push({ code: 'ACTIVITY_ANSWER_LEAK', where: 'prompt' });
  }
  const helpTexts = [activity.help?.hint ?? '', activity.help?.help ?? ''];
  if (answers.some((answer) => helpTexts.some((tier) => states(tier, answer)))) {
    out.push({ code: 'ACTIVITY_ANSWER_LEAK', where: 'help' });
  }
  if ((context.subject ?? '').toUpperCase() === 'MATH' && context.mathSkill === 'v6') {
    // Mathematics Skill v6 (DG5 T1): step completion keeps its verified-key rule; a guided
    // discovery needs a verified key too, or it is guided practice, still deferred (D-1);
    // every other pattern is allowed.
    if (activity.pattern === 'step_completion') {
      if (!verified) out.push({ code: 'ACTIVITY_MATH_STEP_KEY_UNVERIFIED', where: 'key' });
    } else if (activity.pattern === 'guided_discovery' && !verified) {
      out.push({ code: 'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED', where: 'pattern' });
    }
  } else if ((context.subject ?? '').toUpperCase() === 'MATH') {
    if (activity.pattern === 'step_completion') {
      if (!verified) out.push({ code: 'ACTIVITY_MATH_STEP_KEY_UNVERIFIED', where: 'key' });
    } else {
      // DEC-12 (b)/(c) are deferred: any other MATH activity waits (queued, never guessed).
      out.push({ code: 'ACTIVITY_MATH_DEC12_PENDING', where: 'pattern' });
    }
  }
  return out;
}

/**
 * DEC-12 (b): an authored pause on MATH waits for the owner's decision (queued). With
 * Mathematics Skill v6 (GTP DG5 T1, d-9 b) one pause per scene is allowed: `pausesBefore`
 * counts the pauses earlier in the same scene, and a second one is
 * `ACTIVITY_MATH_PAUSE_LIMIT`.
 */
export function mathPauseFinding(
  subject: string | null | undefined,
  context: { mathSkill?: 'v6'; pausesBefore?: number } = {},
): AcademicActivityFinding | null {
  if ((subject ?? '').toUpperCase() !== 'MATH') return null;
  if (context.mathSkill === 'v6') {
    return (context.pausesBefore ?? 0) > 0
      ? { code: 'ACTIVITY_MATH_PAUSE_LIMIT', where: 'pattern' }
      : null;
  }
  return { code: 'ACTIVITY_MATH_DEC12_PENDING', where: 'pattern' };
}

/**
 * The texts of an activity a learner sees before the attempt, as speech-shaped entries
 * for the guide-answer guard's narration check (`checkNarration`): the prompt, the option
 * labels and the hint/help tiers — never the key or the explanation (shown after).
 */
export function activityGuardTexts(
  activity: Pick<ActivityAction, 'prompt' | 'options' | 'help'>,
): Array<{ type: 'speech'; text: string }> {
  return [
    activity.prompt ?? '',
    ...(activity.options ?? []).map((option) => option.label),
    activity.help?.hint ?? '',
    activity.help?.help ?? '',
  ]
    .filter((entry) => entry.trim() !== '')
    .map((entry) => ({ type: 'speech' as const, text: entry }));
}

/** True for a response the true/false input accepts (`true` / `false` or a word). */
export function readsAsBoolean(value: string): boolean {
  return booleanFromWord(value) !== null;
}
