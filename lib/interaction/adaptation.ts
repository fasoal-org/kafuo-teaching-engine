/**
 * GTP DG5-WP7 T1 (FR-E11-03): explicit-event adaptation. After an activity ends, the next
 * step is chosen ONLY from what the learner explicitly did — a response and its
 * evaluation, a help request, "more time", a skip, a timeout, a question to the teacher.
 * Never from inactivity, speed, mistakes-as-mood or any inferred attention signal (those
 * wait for DEC-07, WP7 T4–T5).
 *
 * Every path returns to the same lesson point: the action after the activity. Adaptation
 * only OFFERS an optional step (a short recap of the slide, the delivered help, the full
 * explanation); it never replays teaching by itself, never skips the lesson's own teaching
 * and never invents participation. With weak, absent or conflicting evidence the result
 * is neutral (`continue`).
 *
 * Pure; no I/O, no timers.
 */
import type { ActivityAction } from '@openmaic/dsl';

import type { ActivityResponseStatus } from '@/lib/interaction/activity';
import type { ActivityOutcomeClass } from '@/lib/interaction/activity-runtime';

/** Approved K8 confidence band: Rule 6 single-selection low band only. */
export type MisconceptionConfidence = 'low';

/**
 * GTP Fix Plan V1.1 K8 (P5): backend-emitted distractor misconception signal.
 * Digest key + low-confidence band only — NEVER reviewer labels or free-text explanations.
 */
export interface MisconceptionSignal {
  hypothesisKey: string;
  confidence: MisconceptionConfidence;
}

const MISCONCEPTION_CONFIDENCES: ReadonlySet<string> = new Set(['low']);
const HYPOTHESIS_KEY_RE = /^[a-zA-Z0-9:._-]{4,128}$/;

/** Parse and sanitize a K8 misconception signal (digest key + low-confidence band only). */
export function parseMisconceptionSignal(raw: unknown): MisconceptionSignal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const key = record.hypothesisKey ?? record.hypothesis_key;
  const confidence = record.confidence;
  if (
    typeof key !== 'string' ||
    !HYPOTHESIS_KEY_RE.test(key) ||
    typeof confidence !== 'string' ||
    !MISCONCEPTION_CONFIDENCES.has(confidence)
  ) {
    return null;
  }
  return { hypothesisKey: key, confidence: 'low' };
}

export interface ExplicitActivityEvents {
  outcome: ActivityOutcomeClass;
  status?: ActivityResponseStatus | null;
  /** Help rungs the learner opened. */
  helpRungsOpened?: number;
  /** "More time" presses. */
  extensionsUsed?: number;
  /** Questions to the teacher while the activity was open. */
  interruptions?: number;
  /** Whether the verdict is durably recorded (provisional verdicts never act on K8). */
  recorded?: boolean;
  /** GTP Fix Plan V1.1 K8 (P5): backend distractor misconception signal (digest key only). */
  misconceptionSignal?: MisconceptionSignal | null;
}

/** What to offer before continuing; the lecture always continues at the next action. */
export type AdaptationOffer =
  /** Nothing: continue. */
  | 'continue'
  /** Offer the full explanation of this activity (shown only after the attempt). */
  | 'offer_explanation'
  /** Offer replaying this slide's teaching from its start (the learner's choice). */
  | 'offer_recap';

export interface AdaptationDecision {
  offer: AdaptationOffer;
  /** Always the action after the activity: every path reaches the same lesson point. */
  continueAt: 'next_action';
  /** Why, as a fact code (for the evidence record and tests; no learner data). */
  reason:
    | 'correct'
    | 'acknowledged'
    | 'incorrect'
    | 'timed_out'
    | 'skipped'
    | 'unavailable'
    | 'conflicting';
}

/**
 * WP7-T1: the decision for one ended activity. Conflicting explicit evidence (for
 * example a correct answer after every help rung and repeated extensions) is NOT read as
 * struggle or boredom: it stays neutral.
 */
export function adaptAfterActivity(events: ExplicitActivityEvents): AdaptationDecision {
  const base = { continueAt: 'next_action' as const };
  if (events.outcome === 'timed_out') {
    // Time ran out with no answer: never treated as wrong; the explanation is offered.
    return { ...base, offer: 'offer_explanation', reason: 'timed_out' };
  }
  if (events.outcome === 'skipped') {
    return { ...base, offer: 'continue', reason: 'skipped' };
  }
  switch (events.status) {
    case 'correct':
      return { ...base, offer: 'continue', reason: 'correct' };
    case 'acknowledged':
      return { ...base, offer: 'continue', reason: 'acknowledged' };
    case 'incorrect': {
      // An explicit wrong answer: offer the explanation; a recap when the learner
      // also asked for help explicitly OR the backend emitted a K8 bank misconception signal.
      // Still strictly optional (the learner chooses recap or continue; never auto-replays).
      const askedForHelp = (events.helpRungsOpened ?? 0) > 0 || (events.interruptions ?? 0) > 0;
      const hasMisconception =
        events.recorded !== false && parseMisconceptionSignal(events.misconceptionSignal) !== null;
      return {
        ...base,
        offer: askedForHelp || hasMisconception ? 'offer_recap' : 'offer_explanation',
        reason: 'incorrect',
      };
    }
    case 'pending_review':
    case 'invalid':
    case 'not_gradable':
    case 'unanswered':
    case null:
    case undefined:
      return { ...base, offer: 'continue', reason: 'unavailable' };
    default:
      return { ...base, offer: 'continue', reason: 'conflicting' };
  }
}

// ── GTP fix-plan V1.1 D1: the teaching decision ──────────────────────────────────────

/**
 * D1: what the lesson does after an activity, beside the WP7-T1 offer (which is unchanged).
 * - `continue`: on to the authored next point.
 * - `reenter`: answer the same activity again, once, with a targeted hint.
 * - `explain`: the explanation (shown after the attempt), then continue.
 * - `remediate`: the chosen option's AUTHORED rationale, then the recheck when authored.
 * - `help`: the authored help ladder (and the explanation), then the recheck when authored.
 * - `recheck`: straight to the authored recheck (nothing authored to show first).
 * `target`: the authored recheck that plays next when the learner continues.
 */
export type TeachingDecisionKind =
  | 'continue'
  | 'reenter'
  | 'explain'
  | 'remediate'
  | 'recheck'
  | 'help';

export interface TeachingDecision {
  kind: TeachingDecisionKind;
  /** The id of the authored recheck (placed right after this activity) that plays next. */
  target?: string;
  /** `remediate`: the chosen option's authored rationale (from the grade reply). */
  rationale?: string;
  /** `reenter`: what to fix (copy key), from the evaluator's own code. */
  hint?: 'unit' | 'precision' | 'form' | 'clarify';
  /** GTP Fix Plan V1.1 K8 (P5): true when a recorded wrong answer carried a K8 signal. */
  misconceptionDetected?: true;
}

export interface TeachingDecisionFacts extends ExplicitActivityEvents {
  /** The verdict is the RECORDED one (D1 decides from recorded verdicts only). */
  recorded: boolean;
  inputType?: 'choice' | 'true_false' | 'numeric' | 'math_expression' | 'free_text';
  /** The evaluator's `AnswerCode` (or choice/text code) of the recorded verdict. */
  code?: string | null;
  /** The chosen option's authored rationale, as the grade reply returned it. */
  rationale?: string | null;
  /** The id of this activity's authored recheck, when one is placed right after it. */
  recheckId?: string | null;
  /** This activity IS an authored recheck (its failure never triggers another step). */
  isRecheck?: boolean;
  /** The learner already re-entered this activity once (never a second re-entry). */
  reentered?: boolean;
  /** The activity has authored help rungs to offer. */
  helpAvailable?: boolean;
}

/**
 * D1 (the TE grader, from the STORED action): the authored rationale of the CHOSEN option of
 * a `deterministic` `choice` graded `incorrect`; `null` for anything else (another verdict,
 * evaluation or input type, an option without one). The grader adds its own release rules.
 */
export function optionRationaleOf(
  activity: Pick<ActivityAction, 'evaluation' | 'inputType' | 'options'>,
  response: string | null | undefined,
  status: ActivityResponseStatus | null | undefined,
): string | null {
  if (activity.evaluation !== 'deterministic' || activity.inputType !== 'choice') return null;
  if (status !== 'incorrect' || typeof response !== 'string') return null;
  const chosen = (activity.options ?? []).find((option) => option.value === response);
  const rationale = chosen?.rationale;
  return typeof rationale === 'string' && rationale.trim() !== '' ? rationale.trim() : null;
}

const REENTER_HINT: Record<string, TeachingDecision['hint']> = {
  WRONG_UNIT: 'unit',
  PRECISION: 'precision',
  FORM: 'form',
};

/**
 * D1: the decision for one ended activity. Pure. Reads only explicit events, the RECORDED
 * verdict and its evaluator code, and the authored rationale (no misconception is inferred
 * from anything else: the K8 signal is inert, RN-35b). Bounded: one re-entry, one recheck
 * (an authored recheck's own failure explains and continues). Grading unavailable, an
 * uncertain or provisional verdict, a blank, a skip: never read as misunderstanding.
 */
export function decideAfterActivity(facts: TeachingDecisionFacts): TeachingDecision {
  if (facts.outcome === 'timed_out') return { kind: 'explain' };
  if (facts.outcome === 'skipped') return { kind: 'continue' };
  // An unreadable answer is asked again (never an attempt; the existing re-ask path).
  if (facts.status === 'invalid') return { kind: 'reenter', hint: 'clarify' };
  if (facts.status !== 'incorrect' || !facts.recorded) return { kind: 'continue' };
  // A failed recheck: the explanation, then on (never a loop).
  if (facts.isRecheck) return { kind: 'explain' };
  const target = facts.recheckId ? { target: facts.recheckId } : {};
  const typed = facts.inputType === 'numeric' || facts.inputType === 'math_expression';
  const hint = typed && facts.code ? REENTER_HINT[facts.code] : undefined;
  if (hint && !facts.reentered) return { kind: 'reenter', hint, ...target };
  const misconception =
    parseMisconceptionSignal(facts.misconceptionSignal) !== null
      ? { misconceptionDetected: true as const }
      : {};
  const choice = facts.inputType === 'choice' || facts.inputType === 'true_false';
  if (choice && typeof facts.rationale === 'string' && facts.rationale.trim() !== '') {
    return { kind: 'remediate', rationale: facts.rationale, ...target, ...misconception };
  }
  // Open answers (expression, free text) always get help and the explanation.
  if (facts.helpAvailable || !choice) return { kind: 'help', ...target, ...misconception };
  return facts.recheckId
    ? { kind: 'recheck', target: facts.recheckId, ...misconception }
    : { kind: 'explain', ...misconception };
}
