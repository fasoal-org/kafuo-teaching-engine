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
import type { ActivityResponseStatus } from '@/lib/interaction/activity';
import type { ActivityOutcomeClass } from '@/lib/interaction/activity-runtime';

export interface ExplicitActivityEvents {
  outcome: ActivityOutcomeClass;
  status?: ActivityResponseStatus | null;
  /** Help rungs the learner opened. */
  helpRungsOpened?: number;
  /** "More time" presses. */
  extensionsUsed?: number;
  /** Questions to the teacher while the activity was open. */
  interruptions?: number;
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
      // An explicit wrong answer: offer the explanation; a recap only when the learner
      // also asked for help explicitly (two explicit events agreeing).
      const askedForHelp = (events.helpRungsOpened ?? 0) > 0 || (events.interruptions ?? 0) > 0;
      return {
        ...base,
        offer: askedForHelp ? 'offer_recap' : 'offer_explanation',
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
