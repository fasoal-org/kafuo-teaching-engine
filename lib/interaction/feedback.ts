/**
 * GTP DG5-WP5 (feedback, help, return) and WP6 (recognition): which words a learner sees
 * after an activity, chosen from EVIDENCE FACTS only. Pure; the copy itself lives in
 * `lib/i18n/locales/*` under `activity.*` (Arabic in the Saudi spoken register; the brand
 * is «كفو»). No points, no badges, no new gamification (FR-E10-01).
 *
 * The progress states stay distinct: lesson completion, assisted success, independent
 * success and demonstrated mastery. An activity is FORMATIVE evidence (FR-E8-05): it can
 * reach "assisted" or "independent" success on that activity, never mastery. Mastery is
 * claimed only when the caller passes the backend's authoritative formal result.
 *
 * GTP fix-plan V1.1 D3 (M09, plan §5 D3): recognition reads RECORDED verdicts only (a
 * provisional verdict is shown by its feedback line, with no achievement claim); a
 * demonstrated strategy or connection only from the recorded evidence of a chosen, correct
 * `choice` option tagged with it ({@link recognitionEvidenceOf}); correctness alone, an
 * author's pattern and an open answer (RN-18: no rubric criteria are returned) never imply
 * understanding, a strategy or a connection. Was: `understanding_check` + correct claimed
 * "demonstrated understanding" (an author's declaration plus correctness).
 */
import type { ActivityAction, ActivityOptionTag, ActivityPattern } from '@openmaic/dsl';
import { ACTIVITY_OPTION_TAGS } from '@openmaic/dsl';

import type { ActivityResponseStatus } from '@/lib/interaction/activity';
import type { ActivityOutcomeClass } from '@/lib/interaction/activity-runtime';

// ── WP5-T1: route map ────────────────────────────────────────────────────────────────

/**
 * Where each learner need goes (WP5-T1). Every path already exists; DG5 adds no backend
 * help route. Learner calls go through the signed channel of the client that owns the
 * session (the Kafuo app → backend), never from the TE browser with a key. Live help
 * content stays OFF (`settings.py` live help flag); any AI feedback path is queued (MP §8).
 */
export const DG5_ROUTE_MAP: ReadonlyArray<{
  need: string;
  route: string;
  owner: 'TE' | 'Backend';
  dg5: 'reused' | 'new' | 'queued';
}> = [
  {
    need: 'Grade a typed quiz question (numeric, math expression, true/false)',
    route:
      'Backend POST …/teaching-session/stage-quiz-grades → TE POST /api/teaching-packages/{id}/quiz-grades',
    owner: 'Backend',
    dg5: 'reused',
  },
  {
    need: 'Grade an in-slide activity with an embedded key',
    route: 'TE POST /api/teaching-packages/{id}/activity-grades (service auth)',
    owner: 'TE',
    dg5: 'new',
  },
  {
    need: 'Record an activity outcome (answered / timed out / skipped), formative',
    route: 'Backend stage-quiz attempt record (WP1, table 353) — learner route queued (R-25x)',
    owner: 'Backend',
    dg5: 'queued',
  },
  {
    need: 'Hint / help rungs of an activity',
    route: 'Delivered tiers on the action (hint, help); explanation only after the attempt',
    owner: 'TE',
    dg5: 'new',
  },
  {
    need: 'Lesson help (ladder) during an activity',
    route: 'Backend …/teaching-session/help (+ /help/chat), DG1-WP3 grounding filter applies',
    owner: 'Backend',
    dg5: 'reused',
  },
  {
    need: 'Remediation after an incorrect formal answer',
    route: 'Backend …/teaching-session/remediation',
    owner: 'Backend',
    dg5: 'reused',
  },
  {
    need: 'Ask the teacher mid-explanation or mid-activity, then return',
    route:
      'TE playback interrupt (live) → restore cursor; activity draft kept in the runtime store',
    owner: 'TE',
    dg5: 'reused',
  },
  {
    need: 'Release a held solution',
    route: 'Backend …/teaching-session/stage-activity-releases (DEC-04 a events only)',
    owner: 'Backend',
    dg5: 'reused',
  },
  {
    need: 'AI feedback on a free-text activity',
    route: 'none (no approved grader for the path; counted cost, MP §8)',
    owner: 'Backend',
    dg5: 'queued',
  },
];

// ── WP5-T4: feedback by evaluation, with the evidence class ──────────────────────────

export interface ActivityFeedback {
  /** i18n key of the main line. */
  key: string;
  /** i18n key of the evidence-class note (always shown: formative, no credit). */
  evidenceNoteKey: 'activity.evidence.formative';
  /** Whether the full explanation may be shown now (only after the attempt ended). */
  showExplanation: boolean;
}

export function feedbackFor(
  outcome: ActivityOutcomeClass,
  status: ActivityResponseStatus | null,
  pattern: ActivityPattern | string,
): ActivityFeedback {
  const note = 'activity.evidence.formative' as const;
  if (outcome === 'timed_out') {
    return { key: 'activity.feedback.timedOut', evidenceNoteKey: note, showExplanation: true };
  }
  if (outcome === 'skipped') {
    return { key: 'activity.feedback.skipped', evidenceNoteKey: note, showExplanation: true };
  }
  switch (status) {
    case 'correct':
      return { key: 'activity.feedback.correct', evidenceNoteKey: note, showExplanation: true };
    case 'incorrect':
      return { key: 'activity.feedback.incorrect', evidenceNoteKey: note, showExplanation: true };
    case 'acknowledged':
      return {
        key:
          pattern === 'prediction'
            ? 'activity.feedback.predictionNoted'
            : 'activity.feedback.acknowledged',
        evidenceNoteKey: note,
        // A prediction is resolved by the teaching that follows, not by an explanation now.
        showExplanation: pattern !== 'prediction',
      };
    case 'pending_review':
      return { key: 'activity.feedback.received', evidenceNoteKey: note, showExplanation: true };
    case 'invalid':
      return { key: 'activity.feedback.invalid', evidenceNoteKey: note, showExplanation: false };
    case 'unanswered':
      return { key: 'activity.feedback.skipped', evidenceNoteKey: note, showExplanation: true };
    default:
      // not_gradable / grading unavailable: never a guessed verdict.
      return { key: 'activity.feedback.unavailable', evidenceNoteKey: note, showExplanation: true };
  }
}

// ── WP6: recognition from evidence facts ─────────────────────────────────────────────

/** The evidence facts a recognition line may rest on. */
export interface RecognitionFacts {
  outcome: ActivityOutcomeClass | 'lesson_completed';
  status?: ActivityResponseStatus | null;
  /** Any help rung opened before the response. */
  assisted?: boolean;
  /** 1 for the first response to this activity; >1 on a replay or retry. */
  attemptNumber?: number;
  /** The previous attempt on this activity was incorrect (an error recovered). */
  previousIncorrect?: boolean;
  pattern?: ActivityPattern | string;
  /** ONLY the backend's authoritative formal mastery result; never an activity. */
  backendMastery?: boolean;
  /**
   * GTP fix-plan V1.1 D3: the verdict is the backend's RECORDED one. Absent or `false`: a
   * provisional (or local) verdict, which makes no achievement claim.
   */
  recorded?: boolean;
  /** D3: the recorded reply's evidence (the chosen option's tag, from the TE grader). */
  evidence?: RecognitionEvidence | null;
  /**
   * GTP fix-plan V1.1 D1: this activity is the authored recheck (`conditional.after`) of an
   * activity whose last RECORDED verdict was incorrect — a recorded correct here is an error
   * recovered, like a correct retry of the same activity.
   */
  recheckAfterIncorrect?: boolean;
  /**
   * GTP fix-plan V1.1 P5 (FR-E10-01 / FR-E10-02): true ONLY when ordered recorded outcomes
   * across >= 2 distinct activities on the SAME attributable learning objective support
   * meaningful progress (never from a single answer, provisional verdict, or replay;
   * strictly distinct from formal `demonstrated_mastery`).
   */
  meaningfulProgress?: boolean;
}

/** GTP fix-plan V1.1 D3: what the response itself shows (the chosen option's tag). */
export type RecognitionEvidence = ActivityOptionTag;

/** D3: a value read from a reply, kept only when it is a known tag. */
export function recognitionEvidenceValue(value: unknown): RecognitionEvidence | null {
  return typeof value === 'string' && (ACTIVITY_OPTION_TAGS as readonly string[]).includes(value)
    ? (value as RecognitionEvidence)
    : null;
}

/**
 * GTP fix-plan V1.1 D3 (the TE grader, from the STORED action): the evidence a response shows
 * — only a `deterministic` `choice` graded `correct` whose CHOSEN option carries a tag. Any
 * other evaluation, input type or verdict, or an untagged option: `null` (an open answer
 * never yields one: the grader returns no rubric criteria, RN-18).
 */
export function recognitionEvidenceOf(
  activity: Pick<ActivityAction, 'evaluation' | 'inputType' | 'options'>,
  response: string | null | undefined,
  status: ActivityResponseStatus | null | undefined,
): RecognitionEvidence | null {
  if (activity.evaluation !== 'deterministic' || activity.inputType !== 'choice') return null;
  if (status !== 'correct' || typeof response !== 'string') return null;
  const chosen = (activity.options ?? []).find((option) => option.value === response);
  return recognitionEvidenceValue(chosen?.tag);
}

/** The claims recognition can make (FR-E10-02), strongest last. */
export type RecognitionClaim =
  | 'none'
  | 'encouragement'
  | 'lesson_completion'
  | 'demonstrated_understanding'
  | 'assisted_success'
  | 'independent_success'
  | 'meaningful_progress'
  | 'demonstrated_strategy'
  | 'demonstrated_connection'
  | 'error_recovery'
  | 'demonstrated_mastery';

export interface Recognition {
  claim: RecognitionClaim;
  /** i18n key of the line (`activity.recognition.*`). */
  key: string;
  /** Whether this response adds qualifying evidence (a replay never multiplies it). */
  qualifying: boolean;
}

/**
 * WP6-T1: the recognition for one fact set. Rules:
 * - no answer (timed out, skipped, unanswered) → encouragement, never praise for a response;
 * - a prediction or any acknowledged response → no achievement claim (planned discovery);
 * - GTP fix-plan V1.1 D3: a verdict claims something only when RECORDED (`recorded`); a
 *   provisional correct or incorrect verdict claims nothing (its feedback line shows it);
 * - a recorded correct, by precedence: after an earlier recorded incorrect attempt → error
 *   recovery; with help → assisted success; with the evidence of a tagged chosen option →
 *   demonstrated strategy / connection; else → independent success (never "understood" from
 *   the pattern: an author's declaration plus correctness is not evidence);
 * - a replay or retry never adds qualifying evidence (`qualifying: false`);
 * - mastery only from `backendMastery` (the formal result), never from an activity;
 * - "meaningful progress" (recorded outcomes on one objective) is never claimed: an activity
 *   carries no objective. GTP fix-plan V1.1 D3-review m3 (lead ruling): it is not built and
 *   claims nothing.
 * - D3-review m3 (lead ruling): error recovery is claimed from a recorded correct retry of
 *   the SAME activity after its previous incorrect attempt (`previousIncorrect`), and — GTP
 *   fix-plan V1.1 D1, which creates the recheck — from a recorded correct on the authored
 *   recheck of an activity whose last recorded verdict was incorrect
 *   (`recheckAfterIncorrect`). Nothing else claims it.
 */
export function recognitionFor(facts: RecognitionFacts): Recognition {
  if (facts.backendMastery === true) {
    return { claim: 'demonstrated_mastery', key: 'activity.recognition.mastery', qualifying: true };
  }
  if (facts.outcome === 'lesson_completed') {
    return {
      claim: 'lesson_completion',
      key: 'activity.recognition.lessonCompleted',
      qualifying: false,
    };
  }
  const replay = (facts.attemptNumber ?? 1) > 1;
  if (facts.outcome === 'timed_out') {
    return { claim: 'encouragement', key: 'activity.recognition.timedOut', qualifying: false };
  }
  if (facts.outcome === 'skipped' || facts.status === 'unanswered') {
    return { claim: 'encouragement', key: 'activity.recognition.noAnswer', qualifying: false };
  }
  switch (facts.status) {
    case 'acknowledged':
      return {
        claim: 'none',
        key:
          facts.pattern === 'prediction'
            ? 'activity.recognition.predictionNoted'
            : 'activity.recognition.thinkingNoted',
        qualifying: false,
      };
    case 'correct':
      // D3: a provisional verdict makes no achievement claim.
      if (facts.recorded !== true) {
        return { claim: 'none', key: 'activity.recognition.received', qualifying: false };
      }
      if ((replay && facts.previousIncorrect) || facts.recheckAfterIncorrect === true) {
        return {
          claim: 'error_recovery',
          key: 'activity.recognition.errorRecovered',
          qualifying: false,
        };
      }
      if (facts.assisted) {
        return {
          claim: 'assisted_success',
          key: 'activity.recognition.assistedSuccess',
          qualifying: !replay,
        };
      }
      if (facts.evidence === 'strategy') {
        return {
          claim: 'demonstrated_strategy',
          key: 'activity.recognition.demonstratedStrategy',
          qualifying: !replay,
        };
      }
      if (facts.evidence === 'connection') {
        return {
          claim: 'demonstrated_connection',
          key: 'activity.recognition.demonstratedConnection',
          qualifying: !replay,
        };
      }
      if (facts.meaningfulProgress === true && !replay) {
        return {
          claim: 'meaningful_progress',
          key: 'activity.recognition.meaningfulProgress',
          qualifying: true,
        };
      }
      return {
        claim: 'independent_success',
        key: 'activity.recognition.independentSuccess',
        qualifying: !replay,
      };
    case 'incorrect':
      if (facts.recorded !== true) {
        return { claim: 'none', key: 'activity.recognition.received', qualifying: false };
      }
      return { claim: 'encouragement', key: 'activity.recognition.notYet', qualifying: false };
    default:
      // pending review, invalid, not gradable: nothing is claimed about the response.
      return { claim: 'none', key: 'activity.recognition.received', qualifying: false };
  }
}
