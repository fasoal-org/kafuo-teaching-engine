'use client';

/**
 * GTP DG5-WP4 T2 (runtime renderer per input type), WP2 (timer, more time, persist and
 * restore), WP5 (help rungs, return with the draft kept, feedback with its evidence
 * class), WP6 (recognition from evidence), WP7-T1 (explicit-event offer).
 *
 * Shown over the slide while the lecture waits on an in-slide `activity`. It owns the
 * activity's runtime state (`lib/interaction/activity-runtime`), persisted per viewer so a
 * reload or a question to the teacher returns to the same draft and the same remaining
 * time. The lecture continues only when the learner presses "continue" after an ended
 * activity (`onDone`).
 *
 * Evaluation in the browser happens only when the delivered action carries its key (an
 * editor or a preview). A learner delivery never carries it: a deterministic activity is
 * then `grading unavailable` here (the Kafuo app grades through the backend; no guess).
 *
 * GTP remediation: GT-04 the persisted state is partitioned by the learner runtime identity
 * (`activity-storage.ts`); GT-06 every outcome has a stable submission key and an unsaved one
 * is retried and shown as "not saved yet"; GT-08 (D5) a learner sees the server's authorized
 * explanation and feedback, routed by status (incorrect → explanation then the help rungs;
 * invalid → asked again; pending review / unavailable → "not graded yet"; acknowledged →
 * acknowledgement only), and recognition gets the replay and help facts.
 */
import { BoardHelpOffer, answerHelpReason } from './board-help-offer';
import { boardTaskDisplay, independentBoardNumber } from '@/lib/interaction/board-task-display';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Clock, HelpCircle, Lightbulb, SkipForward, Timer } from 'lucide-react';

import type { SlideAssistance } from '@openmaic/dsl';

import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/hooks/use-i18n';
import type { ActivityEvent } from '@/lib/playback/types';
import {
  evaluateActivityResponse,
  type ActivityEvaluationResult,
  type ActivityResponseStatus,
} from '@/lib/interaction/activity';
import {
  feedbackStateOf,
  isTerminalLineage,
  lineageStateOf,
  readLearnerSubmission,
  type RemoteActivityGrade,
} from '@/lib/playback/attempt-hold';
import {
  bindLearner,
  isLearnerBindingCurrent,
  type LearnerBinding,
} from '@/lib/classroom/learner-binding';
import {
  availableHelpRungs,
  canExtend,
  isActivityDone,
  openNextHelpRung,
  outcomeClassOf,
  reduceActivity,
  remainingMs,
  startActivity,
  wasAssisted,
  type ActivityRuntimeEvent,
  type ActivityRuntimeState,
} from '@/lib/interaction/activity-runtime';
import {
  activityOutcomeNeedsAnswerAgain,
  clearActivityState,
  getOrCreateLessonSessionId,
  hasMeaningfulObjectiveProgress,
  loadActivityState,
  loadActivityTerminal,
  loadAttemptLedger,
  markFeedbackDisplayed,
  subscribeLearnerStorage,
  newSubmissionKey,
  openActivityPartition,
  pendingActivityOutcomes,
  recordObjectiveProgress,
  removeUncertainActivityOutcomes,
  retirePendingOutcome,
  saveActivityState,
  saveAttemptLedger,
  savePendingOutcome,
  sendActivityOutcome,
  type ActivityAttemptLedger,
  type ActivityLineageConflict,
  type ActivityOutcomeSend,
  type ActivityReentryHint,
  type PendingActivityOutcome,
} from '@/lib/interaction/activity-storage';
import {
  adaptAfterActivity,
  decideAfterActivity,
  parseMisconceptionSignal,
  type MisconceptionSignal,
  type TeachingDecision,
} from '@/lib/interaction/adaptation';
import { feedbackFor, recognitionFor, type RecognitionEvidence } from '@/lib/interaction/feedback';
import { checkTypedInput } from '@/lib/interaction/typed-answers';
import type { WhiteboardWidgetDraftInput } from '@/lib/playback/whiteboard-widget-draft';
import { TypedAnswerField } from './typed-answer-field';

const TICK_MS = 250;

/** The verdicts a backend grade may carry (anything else falls back to the local rule). */
const REMOTE_STATUSES: ReadonlySet<string> = new Set<ActivityResponseStatus>([
  'correct',
  'incorrect',
  'unanswered',
  'invalid',
  'not_gradable',
  'acknowledged',
  'pending_review',
]);

function formatClock(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

interface ActivityPanelProps {
  /** Only a trusted native host supplies an input for an authorized visible activity. */
  widgetDraftInput?: WhiteboardWidgetDraftInput;
  /**
   * GTP fix-plan V1.1 B2 (M03): the Stage learner grant's own key (stage-meta), bound at
   * mount: every outcome of this panel carries it (the server refuses another learner's) and
   * a reply whose binding is no longer current is dropped. The parent keys the panel by it.
   */
  learnerKey?: string | null;
  event: ActivityEvent;
  stageId: string;
  /** The lecture is paused (or live): the timer stops with it. */
  lecturePaused: boolean;
  nativeQuestion?: boolean;
  autoContinueReward?: boolean;
  /**
   * GTP fix-plan V1.1 D1: `{ recheck: true }` (only when the decision targets this
   * activity's authored recheck) asks the engine to play it next.
   */
  onDone: (activityId: string, options?: { recheck: true }) => void;
  onRecap?: () => void;
  /**
   * GTP fix-plan V1.1 D1: the id of this activity's authored recheck (the conditional action
   * placed right after it in the scene), or null/absent when none is authored.
   */
  recheckId?: string | null;
  /**
   * GTP fix-plan V1.1 P5 (FR-E10-01 / FR-E10-02): single verified, unambiguous learning
   * objective reference attributable to this activity (`null`/absent when missing or ambiguous,
   * omitting `meaningful_progress`). Never populated from `sourceContentUnitIds`.
   */
  objectiveRef?: string | null;
  /**
   * GTP fix-plan V1.1 P5 (FR-E10-01 / FR-E10-02): explicit lesson-session identity scoping
   * multi-activity objective progress to the current session (survives reload & Help/Pi within
   * the same session; never inherited by a fresh session on the same browser).
   */
  lessonSessionId?: string | null;
  /**
   * WP5-T2: the slide's own `SlideAssistance`, used as the activity's help rungs when the
   * activity carries none (hint → help; the explanation only after the attempt ends).
   */
  slideAssistance?: SlideAssistance;
  /**
   * GTP DG5 T5 (d-6): a TE web learner's outcome goes to the backend (graded through the
   * TE, recorded, formative). An answer is graded there; a time-out and a skip are posted
   * too. `null` (a failure) falls back to today's local rule. Absent: today's panel.
   *
   * GTP remediation GT-06 (D1/D2): every post carries the submission's stable
   * `submissionKey`; an unrecorded or failed post stays pending in the learner's outbox and
   * is retried (same key, same payload) on reload, on reconnect and when the scene is left.
   */
  gradeRemote?: (input: {
    activityId: string;
    outcome: 'answered' | 'timed_out' | 'skipped';
    response?: string;
    submissionKey: string;
    learnerKey?: string;
    /** GTP fix-plan V1.1 B4 (K2): a retake's superseded key ("answer again"). */
    supersedesSubmissionKey?: string;
  }) => Promise<RemoteActivityGrade | null>;
}

/**
 * GTP V1.1 P3 (I-1, GT-06): the panel follows the other tabs of this browser. The attempt
 * lineage is durable (the ledger, the terminal record, the outbox and its sync sidecar), so
 * another tab's change of THIS activity (an "answer again", a settled or retired submission,
 * the replies a pending answer got) re-mounts the panel from it: a replaced attempt's note,
 * its "answer again" and its "not saved yet" never linger here, and an offer that became due
 * there arrives here. A draft typed in another tab is not a lineage change (it stays per
 * panel). Such a re-mount is not the learner leaving: it is never an interruption.
 */
export function ActivityPanel(props: ActivityPanelProps) {
  const { event, stageId } = props;
  const [lineageVersion, setLineageVersion] = useState(0);
  /** True from the notice until the re-mount it causes is committed. */
  const following = useRef(false);
  useEffect(
    () =>
      subscribeLearnerStorage((change) => {
        if (
          change.partition !== openActivityPartition() ||
          change.stageId !== stageId ||
          change.sceneId !== event.sceneId ||
          change.activityId !== event.action.id
        ) {
          return;
        }
        if (
          change.kind === 'ledger' ||
          change.kind === 'terminal' ||
          change.kind === 'syncmeta' ||
          (change.kind === 'outbox' && change.removed)
        ) {
          following.current = true;
          setLineageVersion((version) => version + 1);
        }
      }),
    [event.action.id, event.sceneId, stageId],
  );
  // The re-mount is committed: an unmount after it is the learner's own again.
  useEffect(() => {
    following.current = false;
  }, [lineageVersion]);
  return <ActivityPanelBody key={lineageVersion} {...props} following={following} />;
}

function ActivityPanelBody({
  widgetDraftInput,
  event,
  stageId,
  lecturePaused,
  nativeQuestion = false,
  autoContinueReward = false,
  onDone,
  onRecap,
  recheckId = null,
  objectiveRef = null,
  lessonSessionId = null,
  slideAssistance,
  gradeRemote,
  learnerKey = null,
  following,
}: ActivityPanelProps & {
  /** GTP V1.1 P3 (GT-06): set while the panel is re-mounted because another tab changed it. */
  following: { current: boolean };
}) {
  const { t } = useI18n();
  // GT-08 (D5): the server's authorized, learner-safe text for the current answer. Held in
  // memory only (never stored): after a reload the verdict stays, the text does not.
  const [remoteText, setRemoteText] = useState<{
    explanation: string | null;
    feedback: string | null;
    /** GT-13 (D4), challenge fix 5: a replay whose feedback was shown at submission. */
    feedbackShownAtSubmission?: true;
    /** GTP fix-plan V1.1 D1: the chosen option's authored rationale (the grade reply). */
    rationale?: string | null;
  } | null>(null);
  // GT-08: an unreadable answer was re-asked (never counted wrong). GTP fix-plan V1.1 C3: a
  // required unit left out is re-asked too, with its own copy.
  const [reaskShown, setReasked] = useState<false | 'unreadable' | 'missing_unit'>(false);
  const reaskOf = (code: string | null | undefined) =>
    code === 'MISSING_UNIT' ? ('missing_unit' as const) : ('unreadable' as const);
  // GT-08: help rungs opened AFTER an incorrect answer (an offer; not assistance).
  const [offerClosed, setOfferClosed] = useState(false);
  const [helpAfter, setHelpAfter] = useState(0);
  const action = useMemo(
    () =>
      event.action.help || !slideAssistance
        ? event.action
        : { ...event.action, help: { ...slideAssistance } },
    [event.action, slideAssistance],
  );
  const sceneId = event.sceneId;
  const hasRemote = !!gradeRemote;
  const gradeRemoteRef = useRef(gradeRemote);
  useEffect(() => {
    gradeRemoteRef.current = gradeRemote;
  }, [gradeRemote]);
  // GT-04: the learner runtime partition this panel reads and writes, bound once at mount
  // (opening it clears every other learner's, session's or version's activity entries).
  const [partition] = useState(openActivityPartition);
  // GTP fix-plan V1.1 B2: the learner this panel belongs to (Stage key + partition), at mount.
  // GTP V1.1 P3 (GT-04): bound through `bindLearner`, so it carries the identity epoch of the
  // mount (a reply that lands after a sign-out or another learner's sign-in is dropped).
  const [binding] = useState<LearnerBinding>(() => bindLearner(stageId, learnerKey));
  const [initialLedger] = useState<ActivityAttemptLedger>(() =>
    loadAttemptLedger(partition, stageId, sceneId, event.action.id),
  );
  const ledgerRef = useRef(initialLedger);
  // GTP fix-plan V1.1 D1: the learner re-entered this activity once after a recorded
  // incorrect (never a second time), and the hint it was re-entered with (shown while
  // answering again). D1-review Minor 4: kept in the attempt ledger, so a reload never
  // grants a second re-entry.
  const [reentered, setReentered] = useState<false | ActivityReentryHint>(
    () => initialLedger.reentered ?? false,
  );
  // GT-08: the replay facts of the current attempt for recognition (WP6), from the ledger.
  // GTP fix-plan V1.1 B4: the current submission's lineage refusal (from the ledger, so it
  // survives a reload): its note offers "answer again".
  // GTP fix-plan V1.1 B3 (M05): the sanitized terminal record of the current submission
  // (written by whoever settled it: this panel or the stage-level flush).
  const [initialTerminal] = useState(() => {
    const record = loadActivityTerminal(partition, stageId, sceneId, event.action.id);
    return record && record.submissionKey === initialLedger.currentKey ? record : null;
  });
  // B4: the current submission's lineage refusal (ledger, else the terminal record, so it
  // survives a reload and a refusal settled by the flush): its note offers "answer again".
  const [conflict, setConflict] = useState<ActivityLineageConflict | null>(
    () =>
      initialLedger.conflict ??
      (initialTerminal?.lineage
        ? {
            state: initialTerminal.lineage.state,
            submissionKey: initialTerminal.submissionKey,
            currentSubmissionKey: initialTerminal.lineage.currentSubmissionKey,
          }
        : null),
  );
  // GTP fix-plan V1.1 D1: an authored recheck reads the activity it rechecks (its last
  // RECORDED verdict, from that activity's ledger) for error recovery.
  const recheckAfterIncorrect = useCallback(
    () =>
      !!event.action.conditional &&
      loadAttemptLedger(partition, stageId, sceneId, event.action.conditional.after).lastStatus ===
        'incorrect',
    [event.action.conditional, partition, sceneId, stageId],
  );
  const [attemptFacts, setAttemptFacts] = useState(() => ({
    attemptNumber: Math.max(1, initialLedger.attempts),
    previousIncorrect: initialLedger.priorStatus === 'incorrect',
    recheckAfterIncorrect: recheckAfterIncorrect(),
  }));
  // GTP fix-plan V1.1 D3: whether the verdict on screen is the backend's RECORDED one, and the
  // evidence its reply carried (a restored terminal record keeps no evidence: none claimed).
  // A local evaluation (no backend) is never recorded: it makes no achievement claim.
  const [recordedFacts, setRecordedFacts] = useState<{
    recorded: boolean;
    evidence: RecognitionEvidence | null;
  }>(() => ({ recorded: initialTerminal?.recordState === 'recorded', evidence: null }));
  // GTP V1.1 K8 (P5): backend-emitted misconception signal (digest key + confidence only).
  const [misconceptionSignal, setMisconceptionSignal] = useState<MisconceptionSignal | null>(
    () => initialTerminal?.misconceptionSignal ?? null,
  );
  // GTP V1.1 P5: explicit lesson-session identity (survives reload & Help/Pi within the same
  // session; fresh session on the same browser receives a new session id).
  const [effectiveSessionId] = useState<string>(() => {
    const provided = typeof lessonSessionId === 'string' ? lessonSessionId.trim() : '';
    return provided || getOrCreateLessonSessionId(partition, stageId);
  });
  /**
   * The restored state, and (B3) the key to resolve through the read when nothing local
   * settles it. GT-06: a submission still in the outbox is waited for, not answered again.
   * B3: one settled meanwhile (the flush) restores from its terminal record (a verdict →
   * evaluated; a lineage refusal → its note); one with no entry and no record (the page
   * closed mid-post, and the post was settled elsewhere or never arrived) restores PENDING
   * and is resolved by the read by key, never offered as unanswered.
   */
  const [initial] = useState<{
    state: ActivityRuntimeState;
    readKey: string | null;
    restoredVerdict: boolean;
  }>(() => {
    const restored = loadActivityState(partition, stageId, sceneId, action.id);
    const none = { readKey: null, restoredVerdict: false };
    if (!restored) return { state: startActivity(action, Date.now()), ...none };
    const current = initialLedger;
    const entries = pendingActivityOutcomes(partition, { stageId, sceneId, activityId: action.id });
    const inFlight =
      restored.phase === 'answering' &&
      current.currentOutcome === 'answered' &&
      entries.some(
        (entry) =>
          entry.submissionKey === current.currentKey &&
          entry.sync === 'pending' &&
          entry.response === restored.draft,
      );
    if (inFlight) {
      return { state: reduceActivity(restored, { type: 'submit', now: Date.now() }), ...none };
    }
    const answeredKey = current.currentOutcome === 'answered' ? current.currentKey : null;
    // GTP V1.1 P5 (GT-08 / FR-E8 / FR-E11): when the panel already reached `evaluated` before
    // a reload, Help/Pi interrupt, or slide switch, mark `restoredVerdict: true` so the keyed
    // read restores rationale & recognitionEvidence and "show explanation" stays available.
    if (
      answeredKey &&
      restored.phase === 'evaluated' &&
      initialTerminal?.submissionKey === answeredKey &&
      initialTerminal.status &&
      initialTerminal.status !== 'invalid' &&
      REMOTE_STATUSES.has(initialTerminal.status)
    ) {
      const evaluatedState =
        restored.evaluation && !restored.evaluation.code && initialTerminal.code
          ? {
              ...restored,
              evaluation: {
                ...restored.evaluation,
                code: initialTerminal.code as ActivityEvaluationResult['code'],
              },
            }
          : restored;
      return { state: evaluatedState, readKey: null, restoredVerdict: true };
    }
    if (
      !answeredKey ||
      (restored.phase !== 'answering' && restored.phase !== 'grading_unavailable')
    ) {
      return { state: restored, ...none };
    }
    const submitted =
      restored.phase === 'answering'
        ? reduceActivity(restored, { type: 'submit', now: Date.now() })
        : restored;
    const verdict =
      initialTerminal?.status &&
      initialTerminal.status !== 'invalid' &&
      REMOTE_STATUSES.has(initialTerminal.status)
        ? (initialTerminal.status as ActivityResponseStatus)
        : null;
    if (verdict) {
      // GTP V1.1 P3 (GT-08): the evaluator's own code from the record, so the decision's
      // targeted correction (a missing unit, the form, precision) survives the reload with
      // the verdict. A code, never text (D4).
      const result: ActivityEvaluationResult = {
        status: verdict,
        evidenceClass: 'formative',
        ...(initialTerminal?.code
          ? { code: initialTerminal.code as ActivityEvaluationResult['code'] }
          : {}),
      };
      return {
        state:
          submitted.phase === 'submitting'
            ? reduceActivity(submitted, { type: 'evaluated', result })
            : { ...submitted, phase: 'evaluated', evaluation: result },
        readKey: null,
        restoredVerdict: true,
      };
    }
    if (initialTerminal?.lineage) {
      return {
        state:
          submitted.phase === 'submitting'
            ? reduceActivity(submitted, { type: 'gradingFailed' })
            : submitted,
        ...none,
      };
    }
    const unsettled =
      !initialTerminal &&
      restored.phase === 'answering' &&
      !entries.some((entry) => entry.submissionKey === answeredKey);
    return unsettled
      ? { state: submitted, readKey: answeredKey, restoredVerdict: false }
      : { state: restored, ...none };
  });
  const [state, setState] = useState<ActivityRuntimeState>(initial.state);
  // B3: the verdict on screen came from the record or the read (no live reply this mount):
  // the explanation is read by key only when the learner opens it.
  const [restoredVerdict, setRestoredVerdict] = useState(initial.restoredVerdict);
  // GTP V1.1 P3 (GT-08, GT-13): the authorized diagnostics of a verdict restored from the
  // record (the chosen option's rationale, a recognition tag), read back by key under the
  // CURRENT release rules. Never stored (D4): the record only says they exist.
  const [restoredDiagnostics, setRestoredDiagnostics] = useState<{
    rationale: string | null;
    evidence: RecognitionEvidence | null;
  } | null>(null);
  // GTP V1.1 P3 (GT-13): whether THIS device showed the feedback text of the answer on
  // screen. The backend's `given_not_stored` says feedback was produced and is not kept; it
  // cannot say it was seen. The record keeps the fact (a boolean, never the text).
  const [feedbackDisplayed, setFeedbackDisplayed] = useState(
    initialTerminal?.feedbackDisplayed === true,
  );
  const [explanationRead, setExplanationRead] = useState<'idle' | 'loading' | 'unavailable'>(
    'idle',
  );
  // B3: "see that attempt" (a lineage refusal): the other attempt's verdict and explanation,
  // read by key, shown only (never stored).
  const [thatAttempt, setThatAttempt] = useState<
    { status: string | null; explanation: string | null } | 'loading' | 'unavailable' | null
  >(null);
  const [now, setNow] = useState(() => Date.now());
  const [reward, setReward] = useState<RemoteActivityGrade['reward']>();
  const [showExplanation, setShowExplanation] = useState(false);
  const [syncTick, setSyncTick] = useState(0);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateLedger = useCallback(
    (next: ActivityAttemptLedger) => {
      ledgerRef.current = next;
      saveAttemptLedger(partition, stageId, sceneId, action.id, next);
    },
    [action.id, partition, sceneId, stageId],
  );

  const dispatch = useCallback(
    (next: ActivityRuntimeEvent | ((current: ActivityRuntimeState) => ActivityRuntimeState)) => {
      setState((current) => {
        const updated = typeof next === 'function' ? next(current) : reduceActivity(current, next);
        if (updated !== current) {
          saveActivityState(partition, stageId, event.sceneId, updated, Date.now());
        }
        return updated;
      });
    },
    [event.sceneId, partition, stageId],
  );

  const requiresWidget = action.whiteboardWidgetInput !== undefined;
  const widgetInput =
    action.whiteboardWidgetInput?.widgetId === widgetDraftInput?.scope.widgetId &&
    widgetDraftInput?.scope.stageId === stageId &&
    widgetDraftInput.scope.sceneId === sceneId &&
    widgetDraftInput.scope.activityId === action.id
      ? widgetDraftInput
      : undefined;
  useEffect(() => {
    return widgetInput?.subscribe(({ response, snapshot }) => {
      if (isLearnerBindingCurrent(binding)) {
        dispatch({ type: 'edit', draft: response, widgetDraft: snapshot });
      }
    });
  }, [binding, dispatch, widgetInput]);
  useEffect(() => {
    if (state.phase === 'answering' && isLearnerBindingCurrent(binding)) {
      widgetInput?.restore(state.widgetDraft);
    }
  }, [binding, state.phase, state.widgetDraft, widgetInput]);

  // The timer runs only while the lecture plays (pause, question, reload: stopped).
  useLayoutEffect(() => {
    // Capture the boundary when the cover commits, before a delayed task can count hidden time.
    const now = Date.now();
    const handle = setTimeout(
      () => dispatch({ type: lecturePaused ? 'stopTimer' : 'startTimer', now }),
      0,
    );
    return () => clearTimeout(handle);
  }, [dispatch, lecturePaused]);

  useEffect(() => {
    if (lecturePaused || !state.timer || state.timer.since === null || state.phase !== 'answering')
      return;
    const handle = setInterval(() => {
      const at = Date.now();
      setNow(at);
      dispatch({ type: 'tick', now: at });
    }, TICK_MS);
    return () => clearInterval(handle);
  }, [dispatch, lecturePaused, state.phase, state.timer]);

  // Leaving while open (a question to the teacher, a jump): the draft and the frozen time
  // are kept for the return (WP5-T3).
  // GTP V1.1 P3 (GT-06): a re-mount another tab caused is not the learner leaving — never an
  // interruption (it would make the attempt read as assisted), and never a write over the
  // state that tab just changed.
  useEffect(() => {
    return () => {
      const current = stateRef.current;
      // Read at cleanup time ON PURPOSE: true only when this unmount is the re-mount another
      // tab's change caused (the wrapper resets it once that re-mount is committed).
      // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate ref read in cleanup
      if (current.phase === 'answering' && !following.current) {
        saveActivityState(
          partition,
          stageId,
          event.sceneId,
          reduceActivity(current, { type: 'interrupted', now: Date.now() }),
          Date.now(),
        );
      }
    };
  }, [event.sceneId, following, partition, stageId]);

  const typed =
    action.inputType === 'numeric' ||
    action.inputType === 'math_expression' ||
    action.inputType === 'true_false';
  const submittable =
    state.phase === 'answering' &&
    (requiresWidget ? widgetInput?.matches(state.widgetDraft) === true : !state.widgetDraft) &&
    (action.inputType === 'numeric' || action.inputType === 'math_expression'
      ? // C-review m10: an activity (g5.v16 only) reads as its `gtp11` key does.
        checkTypedInput(action.inputType, state.draft, { gtp11: true }) === 'readable'
      : state.draft.trim() !== '');

  /** Today's local rule on a submitted state (a stripped key: grading unavailable). */
  const evaluatedLocally = useCallback(
    (current: ActivityRuntimeState): ActivityRuntimeState => {
      const result = evaluateActivityResponse(action, current.response ?? current.draft);
      if (action.evaluation === 'deterministic' && result.status === 'not_gradable') {
        return reduceActivity(current, { type: 'gradingFailed' });
      }
      return reduceActivity(current, { type: 'evaluated', result });
    },
    [action],
  );

  /**
   * GT-08 (D5): back to answering after an unreadable answer (`invalid`): the draft stays,
   * nothing is evaluated, and the timer runs again if the lecture does.
   */
  const lecturePausedRef = useRef(lecturePaused);
  useEffect(() => {
    lecturePausedRef.current = lecturePaused;
  }, [lecturePaused]);
  const reasked = useCallback((current: ActivityRuntimeState): ActivityRuntimeState => {
    if (current.phase !== 'submitting') return current;
    const timer =
      current.timer && current.timer.remainingMs > 0 && !lecturePausedRef.current
        ? { ...current.timer, since: Date.now() }
        : current.timer;
    return { ...current, phase: 'answering', response: null, evaluation: null, timer };
  }, []);

  /** GT-06: posts through `gradeRemote` (read from a ref: the caller's closure may change). */
  const send = useCallback<ActivityOutcomeSend<RemoteActivityGrade>>(async (input) => {
    const grade = gradeRemoteRef.current;
    if (!grade) return null;
    return grade({
      activityId: input.activityId,
      outcome: input.outcome,
      ...(input.response !== undefined ? { response: input.response } : {}),
      submissionKey: input.submissionKey,
      ...(input.learnerKey !== undefined ? { learnerKey: input.learnerKey } : {}),
      ...(input.supersedesSubmissionKey !== undefined
        ? { supersedesSubmissionKey: input.supersedesSubmissionKey }
        : {}),
    });
  }, []);

  /**
   * GT-06: a reply to one submission. The outbox entry is already settled by
   * `sendActivityOutcome`; here the panel shows it. A verdict for the CURRENT answer is
   * applied (also late, after a retry: it replaces "grading unavailable"); no verdict falls
   * back to today's local rule. Recording is shown separately ("not saved yet").
   */
  const applyReply = useCallback(
    (entry: PendingActivityOutcome, remote: RemoteActivityGrade | null) => {
      if (!mountedRef.current) {
        // B3 (GT-08 D5): an unreadable answer whose reply arrives after unmount is still a
        // re-ask, never an attempt: the stored ledger (this panel's ref is stale now) rolls the
        // ordinal back once, only while it still names this key.
        if (
          isLearnerBindingCurrent(binding) &&
          entry.outcome === 'answered' &&
          remote?.status === 'invalid'
        ) {
          const stored = loadAttemptLedger(partition, stageId, sceneId, action.id);
          if (stored.currentKey === entry.submissionKey) {
            saveAttemptLedger(partition, stageId, sceneId, action.id, {
              ...stored,
              attempts: Math.max(0, stored.attempts - 1),
              currentKey: null,
              currentOutcome: null,
            });
          }
        }
        return;
      }
      // B2: a reply for a learner who no longer holds this panel is dropped (never shown).
      if (!isLearnerBindingCurrent(binding)) return;
      // GTP V1.1 P3 (GT-06): another tab may have moved this activity on while the reply was
      // in flight (its storage notice re-mounts the panel; a reply can land before it does).
      // The DURABLE ledger decides until then: a verdict is shown, and a ledger written, for
      // the key that is still the current one in the partition. Nothing readable (blocked
      // storage, a partition that changed under the page) leaves the panel's own ledger.
      const durable = loadAttemptLedger(partition, stageId, sceneId, action.id);
      if (durable.currentKey !== ledgerRef.current.currentKey && durable.attempts > 0) {
        ledgerRef.current = durable;
      }
      setSyncTick((tick) => tick + 1);
      // GTP fix-plan V1.1 D1-review Minor 5 (plan row "Blank, timeout: offer the
      // explanation"): a timed-out reply brings only the server's explanation (a non-held
      // scene with reveal), offered behind its button — never shown by itself; the phase and
      // the ledger stay as they were.
      if (
        entry.outcome === 'timed_out' &&
        entry.submissionKey === ledgerRef.current.currentKey &&
        typeof remote?.explanation === 'string' &&
        remote.explanation.trim() !== ''
      ) {
        setRemoteText({ explanation: remote.explanation, feedback: null, rationale: null });
        return;
      }
      if (entry.outcome !== 'answered' || entry.submissionKey !== ledgerRef.current.currentKey) {
        return;
      }
      // GTP fix-plan V1.1 B4 (K2): a lineage refusal (answered elsewhere, superseded, already
      // superseded): nothing graded, never retried (the outbox settled it as failed) and
      // never graded locally. The note offers "answer again" (a retake of this key, or of the
      // lineage's newest key).
      const lineage = remote && !remote.recorded ? lineageStateOf(remote.code) : null;
      if (lineage) {
        const next: ActivityLineageConflict = {
          state: lineage,
          submissionKey: entry.submissionKey,
          currentSubmissionKey: remote!.currentSubmissionKey ?? null,
        };
        updateLedger({ ...ledgerRef.current, conflict: next });
        setConflict(next);
        dispatch((current) =>
          current.phase === 'submitting'
            ? reduceActivity(current, { type: 'gradingFailed' })
            : current,
        );
        return;
      }
      const status = remote?.status;
      const verdict =
        remote && status && REMOTE_STATUSES.has(status) ? (status as ActivityResponseStatus) : null;
      if (verdict) {
        updateLedger(
          verdict === 'invalid'
            ? // GT-08 (D5), challenge 2 item 5 (b): an unreadable answer is a re-ask, never an
              // attempt. The ordinal `postSubmission` advanced is rolled back and no `invalid`
              // verdict is recorded (the real last verdict stays). The ledger lets go of the
              // key, so a repeated reply for it (a retry) is not rolled back twice; the key
              // keeps its random part, so the next submission is a new key all the same.
              {
                ...ledgerRef.current,
                attempts: Math.max(0, ledgerRef.current.attempts - 1),
                currentKey: null,
                currentOutcome: null,
              }
            : // GTP fix-plan V1.1 D3: on the remote path the ledger's verdict is the last
              // RECORDED one (error recovery needs a recorded incorrect before a recorded
              // correct); a provisional verdict leaves it as it was.
              remote!.recorded === true
              ? { ...ledgerRef.current, lastStatus: verdict }
              : ledgerRef.current,
        );
        // D3: recognition reads the recorded verdict and the evidence its reply carries.
        if (verdict !== 'invalid') {
          setReward(remote?.recorded ? remote.reward : undefined);
          setRecordedFacts({
            recorded: remote!.recorded === true,
            evidence: remote!.recognitionEvidence ?? null,
          });
          setMisconceptionSignal(
            remote!.recorded === true && verdict === 'incorrect'
              ? parseMisconceptionSignal(remote!.misconceptionSignal)
              : null,
          );
          // P5 (FR-E10-01 / FR-E10-02): record attributable multi-activity objective progress
          // ONLY for backend-recorded graded outcomes (`correct` | `incorrect`) within this session.
          if (remote!.recorded === true && (verdict === 'correct' || verdict === 'incorrect')) {
            recordObjectiveProgress(
              partition,
              stageId,
              effectiveSessionId,
              objectiveRef,
              action.id,
            );
          }
        }
        // GTP V1.1 P3 (GT-13): feedback text is about to be rendered for this answer: THIS
        // device showed it. A fact the record may keep (never the text).
        if (typeof remote!.feedback === 'string' && remote!.feedback.trim() !== '') {
          setFeedbackDisplayed(true);
          markFeedbackDisplayed(partition, stageId, sceneId, action.id);
        }
        // GT-08 (D5): the server's authorized explanation and feedback, after evaluation.
        setRemoteText({
          explanation: remote!.explanation,
          feedback: remote!.feedback,
          // D1: the chosen option's authored rationale (remediation; recorded only).
          rationale: remote!.rationale ?? null,
          // B5 (K4): only for `given_not_stored` (the state wins; an old backend's boolean
          // is mapped by the one parser).
          ...(remote!.feedback === null &&
          feedbackStateOf(
            {
              feedbackState: remote!.feedbackState,
              feedbackAvailable: remote!.feedbackAvailable,
            },
            remote!.feedback,
          ) === 'given_not_stored'
            ? { feedbackShownAtSubmission: true as const }
            : {}),
        });
      }
      if (verdict === 'invalid') {
        // GT-08 (D5): an unreadable answer is asked again (draft kept), never counted wrong.
        setReasked(reaskOf(remote?.code));
        dispatch((current) => (current.phase === 'submitting' ? reasked(current) : current));
        return;
      }
      const result: ActivityEvaluationResult | null = verdict
        ? {
            status: verdict,
            ...(remote!.code ? { code: remote!.code as ActivityEvaluationResult['code'] } : {}),
            evidenceClass: 'formative',
          }
        : null;
      dispatch((current) => {
        if (current.phase === 'submitting') {
          return result
            ? reduceActivity(current, { type: 'evaluated', result })
            : evaluatedLocally(current);
        }
        if (current.phase === 'grading_unavailable' && result) {
          return { ...current, phase: 'evaluated', evaluation: result };
        }
        return current;
      });
    },
    [
      action.id,
      binding,
      dispatch,
      effectiveSessionId,
      evaluatedLocally,
      objectiveRef,
      partition,
      reasked,
      sceneId,
      stageId,
      updateLedger,
    ],
  );

  // B3 (M05): a submission restored PENDING with nothing local to settle it is resolved by
  // the read by key: a recorded verdict is applied (its explanation is not: it is read only
  // when opened); an unknown key (another session) is answered again; no answer leaves it
  // "not graded yet" (read again on the next mount).
  useEffect(() => {
    const key = initial.readKey;
    if (!key || !hasRemote) return;
    let active = true;
    void readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      activityId: action.id,
      learnerKey: binding.learnerKey,
    }).then((result) => {
      if (!active || !mountedRef.current || !isLearnerBindingCurrent(binding)) return;
      const read = result.kind === 'read' ? result.read : null;
      const outcome = read && !read.superseded ? read.outcome : null;
      if (outcome && outcome.status) {
        setRestoredVerdict(true);
        applyReply(
          {
            submissionKey: key,
            stageId,
            sceneId,
            activityId: action.id,
            outcome: 'answered',
            sync: 'pending',
          },
          {
            ...outcome,
            // D3: a submission read back by key is a stored one.
            recorded: outcome.recorded || read!.recordState === 'recorded',
            explanation: null,
            feedback: null,
          },
        );
        return;
      }
      if (result.kind === 'unknown') {
        updateLedger({ ...ledgerRef.current, currentKey: null, currentOutcome: null });
        dispatch((current) => (current.phase === 'submitting' ? reasked(current) : current));
        return;
      }
      dispatch((current) =>
        current.phase === 'submitting'
          ? reduceActivity(current, { type: 'gradingFailed' })
          : current,
      );
    });
    return () => {
      active = false;
    };
  }, [
    action.id,
    applyReply,
    binding,
    dispatch,
    hasRemote,
    initial.readKey,
    reasked,
    sceneId,
    stageId,
    updateLedger,
  ]);

  // P3 (GT-08): a restored verdict whose record says diagnostics exist reads them by key (the
  // server projects them under the current release rules; none for a superseded attempt).
  useEffect(() => {
    const record = initialTerminal;
    if (!initial.restoredVerdict || !record?.diagnostics || !hasRemote) return;
    let active = true;
    void readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: record.submissionKey,
      activityId: action.id,
      learnerKey: binding.learnerKey,
    }).then((result) => {
      if (!active || !mountedRef.current || !isLearnerBindingCurrent(binding)) return;
      const read = result.kind === 'read' ? result.read : null;
      const outcome = read && !read.superseded ? read.outcome : null;
      if (!outcome) return;
      setRestoredDiagnostics({
        rationale:
          typeof outcome.rationale === 'string' && outcome.rationale.trim() !== ''
            ? outcome.rationale
            : null,
        evidence: outcome.recognitionEvidence ?? null,
      });
    });
    return () => {
      active = false;
    };
  }, [action.id, binding, hasRemote, initial.restoredVerdict, initialTerminal, sceneId, stageId]);

  /**
   * GTP V1.1 P3 (I-1, RN-21 server-enforced): an `attempt_resolved` refusal — the fresh
   * "answer again" named an attempt that is already resolved. That attempt is the lineage's
   * CURRENT one: it is read by key and shown in the retake's place (the learner's "see that
   * attempt"), and nothing is answered again. No answer: the note and its button stay.
   */
  const resolvedReadRef = useRef(false);
  useEffect(() => {
    const key = conflict?.state === 'attempt_resolved' ? conflict.currentSubmissionKey : null;
    if (!key || !hasRemote || resolvedReadRef.current) return;
    let active = true;
    resolvedReadRef.current = true;
    void readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      activityId: action.id,
      learnerKey: binding.learnerKey,
    }).then((result) => {
      if (!active || !mountedRef.current || !isLearnerBindingCurrent(binding)) return;
      const read = result.kind === 'read' ? result.read : null;
      const outcome =
        read && !read.superseded && read.recordState === 'recorded' ? read.outcome : null;
      if (!outcome) return;
      updateLedger({
        ...ledgerRef.current,
        currentKey: key,
        currentOutcome: 'answered',
        conflict: null,
      });
      setConflict(null);
      setThatAttempt(null);
      setRestoredVerdict(true);
      applyReply(
        {
          submissionKey: key,
          stageId,
          sceneId,
          activityId: action.id,
          outcome: 'answered',
          sync: 'pending',
        },
        // The resolved attempt's facts; its explanation stays behind its button (B3).
        { ...outcome, recorded: true, explanation: null, feedback: null },
      );
    });
    return () => {
      active = false;
    };
  }, [action.id, applyReply, binding, conflict, hasRemote, sceneId, stageId, updateLedger]);

  /** B3: the explanation of a restored verdict, read by key only when the learner opens it. */
  const openExplanation = useCallback(async () => {
    const key = ledgerRef.current.currentKey;
    if (!key) return;
    setExplanationRead('loading');
    const result = await readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      activityId: action.id,
      learnerKey: binding.learnerKey,
    });
    if (!mountedRef.current || !isLearnerBindingCurrent(binding)) return;
    // Projected under the CURRENT release rules; none for a superseded attempt. Shown only.
    const text =
      result.kind === 'read' && !result.read.superseded
        ? (result.read.outcome?.explanation ?? null)
        : null;
    if (text) {
      setRemoteText({ explanation: text, feedback: null });
      setShowExplanation(true);
      setExplanationRead('idle');
    } else {
      setExplanationRead('unavailable');
    }
  }, [action.id, binding, sceneId, stageId]);

  /**
   * GTP fix-plan V1.1 F7-followup (D1-review Minor 6 ruling): a finished recheck also offers
   * the ORIGINAL activity's explanation, read by the original's own submission key (its
   * ledger) only when the learner opens it — projected under the current release rules, as
   * the B3 read, never shown by itself.
   */
  const [originalExplanation, setOriginalExplanation] = useState<
    string | 'loading' | 'unavailable' | null
  >(null);
  const openOriginalExplanation = useCallback(async () => {
    const originalId = event.action.conditional?.after;
    const key = originalId
      ? loadAttemptLedger(partition, stageId, sceneId, originalId).currentKey
      : null;
    if (!originalId || !key) {
      setOriginalExplanation('unavailable');
      return;
    }
    setOriginalExplanation('loading');
    const result = await readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      activityId: originalId,
      learnerKey: binding.learnerKey,
    });
    if (!mountedRef.current || !isLearnerBindingCurrent(binding)) return;
    const text =
      result.kind === 'read' && !result.read.superseded
        ? (result.read.outcome?.explanation ?? null)
        : null;
    setOriginalExplanation(text ?? 'unavailable');
  }, [binding, event.action.conditional, partition, sceneId, stageId]);

  /** B3: "see that attempt" after a lineage refusal (read by key, shown only). */
  const seeThatAttempt = useCallback(async () => {
    if (!conflict) return;
    // P3: a resolved refusal, like an already-superseded one, is shown by the lineage's key.
    const key =
      conflict.state === 'already_superseded' || conflict.state === 'attempt_resolved'
        ? (conflict.currentSubmissionKey ?? conflict.submissionKey)
        : conflict.submissionKey;
    setThatAttempt('loading');
    const result = await readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      activityId: action.id,
      learnerKey: binding.learnerKey,
    });
    if (!mountedRef.current || !isLearnerBindingCurrent(binding)) return;
    const outcome = result.kind === 'read' ? result.read.outcome : null;
    setThatAttempt(
      outcome
        ? {
            status: outcome.status,
            explanation:
              result.kind === 'read' && !result.read.superseded ? outcome.explanation : null,
          }
        : 'unavailable',
    );
  }, [action.id, binding, conflict, sceneId, stageId]);

  /** GT-06: record a new submission in the outbox, then post it. */
  const postSubmission = useCallback(
    (outcome: PendingActivityOutcome['outcome'], response?: string) => {
      const current = ledgerRef.current;
      const ordinal = current.attempts + 1;
      const entry: PendingActivityOutcome = {
        submissionKey: newSubmissionKey(action.id, ordinal),
        stageId,
        sceneId,
        activityId: action.id,
        outcome,
        ...(response !== undefined ? { response } : {}),
        sync: 'pending',
        // B2: every post of this entry carries the learner the panel was mounted with.
        ...(binding.learnerKey !== null ? { learnerKey: binding.learnerKey } : {}),
        // B4 (K2): "answer again" names the key this retake supersedes; it moves onto the
        // entry, so every post of it (first, retries, after a reload) carries it.
        ...(typeof current.supersedesKey === 'string'
          ? { supersedesSubmissionKey: current.supersedesKey }
          : {}),
      };
      updateLedger({
        ...current,
        attempts: ordinal,
        currentKey: entry.submissionKey,
        currentOutcome: outcome,
        priorStatus: current.lastStatus,
        supersedesKey: null,
        conflict: null,
      });
      // I-1: answering again (a new key) drops this activity's unconfirmed outcomes.
      removeUncertainActivityOutcomes(partition, { stageId, sceneId, activityId: action.id });
      savePendingOutcome(partition, entry);
      // The reply (or its absence) re-renders the sync state (`applyReply`).
      void sendActivityOutcome(partition, entry, send).then((reply) => applyReply(entry, reply));
    },
    [action.id, applyReply, binding, partition, sceneId, send, stageId, updateLedger],
  );

  const submit = () => {
    if (!submittable || (widgetInput && !widgetInput.matches(state.widgetDraft))) return;
    const submittedAt = Date.now();
    if (state.timer && remainingMs(state.timer, submittedAt) === 0) {
      dispatch({ type: 'tick', now: submittedAt });
      return;
    }
    const draft = state.draft;
    const prior = ledgerRef.current;
    setReasked(false);
    setRemoteText(null);
    // P3: a new answer is a new attempt: no restored diagnostic or displayed-feedback fact of
    // the earlier one survives it.
    setRestoredDiagnostics(null);
    setMisconceptionSignal(null);
    setFeedbackDisplayed(false);
    setHelpAfter(0);
    // B4: a new answer replaces any lineage note (the ledger drops it with the submission).
    setConflict(null);
    // B3: and any restored verdict, explanation read or other attempt on screen.
    setRestoredVerdict(false);
    setExplanationRead('idle');
    setThatAttempt(null);
    // D3: a new answer is provisional until its reply says it is recorded.
    setReward(undefined);
    setRecordedFacts({ recorded: false, evidence: null });
    const local = hasRemote ? null : evaluateActivityResponse(action, draft);
    if (local?.status === 'invalid') {
      // GT-08 (D5), challenge 2 item 5 (b): an unreadable answer is re-asked (draft kept,
      // timer running) BEFORE it counts: no attempt, no replay facts, no `invalid` verdict.
      setReasked(reaskOf(local.code));
      return;
    }
    // GT-08: the replay facts of this attempt (WP6 recognition).
    setAttemptFacts({
      attemptNumber: prior.attempts + 1,
      previousIncorrect: prior.lastStatus === 'incorrect',
      recheckAfterIncorrect: recheckAfterIncorrect(),
    });
    dispatch({ type: 'submit', now: submittedAt });
    if (local) {
      updateLedger({
        attempts: prior.attempts + 1,
        currentKey: null,
        currentOutcome: 'answered',
        priorStatus: prior.lastStatus,
        lastStatus: local.status,
      });
      dispatch(evaluatedLocally);
      return;
    }
    postSubmission('answered', draft);
  };

  // GTP DG5 T5 / GT-06: a time-out or a skip is posted (no answer, never a wrong one) under
  // its own submission key. An ended activity restored from a reload was entered in the
  // outbox when it ended: the ledger says so, and the outbox retries it if it is unsaved.
  useEffect(() => {
    // Signed board holds accept only answers. A timeout carries no release proof.
    if (!hasRemote || nativeQuestion) return;
    if (state.phase !== 'timed_out' && state.phase !== 'skipped') return;
    const outcome = state.phase === 'timed_out' ? 'timed_out' : 'skipped';
    const current = ledgerRef.current;
    if (current.currentKey && current.currentOutcome === outcome) return;
    postSubmission(outcome);
  }, [hasRemote, nativeQuestion, postSubmission, state.phase]);

  // GT-06 (D2): unsaved submissions of this activity are retried with their own key and
  // payload on mount (a reload), on reconnect and when the scene is left.
  useEffect(() => {
    if (!hasRemote) return;
    const retry = () => {
      for (const entry of pendingActivityOutcomes(partition, {
        stageId,
        sceneId,
        activityId: action.id,
      })) {
        if (entry.sync !== 'pending') continue;
        void sendActivityOutcome(partition, entry, send).then((reply) => applyReply(entry, reply));
      }
    };
    retry();
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('online', retry);
      retry();
    };
  }, [action.id, applyReply, hasRemote, partition, sceneId, send, stageId]);

  /**
   * GTP fix-plan V1.1 B4 (K2, K6): "answer again", the learner's explicit retake of an
   * unresolved submission: a lineage refusal (the retake supersedes the lineage's newest key,
   * else the refused key) or an outcome the backend could not confirm (the answer-again note;
   * the retake supersedes the unconfirmed key). The replaced entry is retired (never retried,
   * a late reply for it settles nothing), the activity opens fresh, and the next submission
   * takes a new key carrying `supersedesSubmissionKey`. Nothing is sent until the learner
   * answers.
   */
  const answerAgain = useCallback(async () => {
    // P3 (RN-21): a resolved attempt stands; it is seen (`seeThatAttempt`), never superseded.
    if (conflict && isTerminalLineage(conflict.state)) return;
    const entries = pendingActivityOutcomes(partition, { stageId, sceneId, activityId: action.id });
    const unconfirmed = conflict
      ? undefined
      : entries.find(
          (entry) => entry.sync === 'pending' && activityOutcomeNeedsAnswerAgain(partition, entry),
        );
    const replaced = conflict ? conflict.submissionKey : unconfirmed?.submissionKey;
    if (!replaced) return;
    let current = conflict?.currentSubmissionKey ?? null;
    // GTP fix-plan V1.1 B-review minor 3: a "superseded" refusal names no newer key: the
    // lineage's current key is read by key (K3), so the retake never supersedes the refused
    // key (the backend would refuse it again as already superseded). No answer: as before.
    if (conflict?.state === 'superseded' && !current) {
      const read = await readLearnerSubmission({
        stageId,
        sceneId,
        submissionKey: replaced,
        activityId: action.id,
        learnerKey: binding.learnerKey,
      });
      if (!mountedRef.current || !isLearnerBindingCurrent(binding)) return;
      if (read.kind === 'read') current = read.read.currentSubmissionKey;
    }
    const ledger = ledgerRef.current;
    const supersedes = conflict ? (current ?? replaced) : replaced;
    for (const entry of entries) {
      if (entry.submissionKey === replaced) retirePendingOutcome(partition, entry);
    }
    updateLedger({
      ...ledger,
      currentKey: null,
      currentOutcome: null,
      supersedesKey: supersedes,
      conflict: null,
    });
    setConflict(null);
    setRestoredVerdict(false);
    setExplanationRead('idle');
    setThatAttempt(null);
    setRemoteText(null);
    setRestoredDiagnostics(null);
    setMisconceptionSignal(null);
    setFeedbackDisplayed(false);
    setReasked(false);
    setHelpAfter(0);
    setShowExplanation(false);
    dispatch(() => startActivity(action, Date.now()));
    setSyncTick((tick) => tick + 1);
  }, [action, binding, conflict, dispatch, partition, sceneId, stageId, updateLedger]);

  const unsynced = useMemo(
    () =>
      hasRemote && syncTick >= 0
        ? pendingActivityOutcomes(partition, { stageId, sceneId, activityId: action.id })
        : [],
    [action.id, hasRemote, partition, sceneId, stageId, syncTick],
  );
  // Challenge fix 2: an uncertain outcome is pending (the calm "not saved yet" note), never
  // shown as failed or recorded. Round-3 fix 6: a pending entry with 3 consecutive uncertain
  // replies, or older than 24 h, is kept (still retried under its key) and shows the calm
  // answer-again note; the learner's new answer, never this panel, takes a new key.
  const pendingEntries = unsynced.filter((e) => e.sync === 'pending');
  const syncState: 'pending' | 'uncertain' | 'failed' | null =
    pendingEntries.length > 0
      ? pendingEntries.some((e) => activityOutcomeNeedsAnswerAgain(partition, e))
        ? 'uncertain'
        : 'pending'
      : unsynced.length > 0
        ? 'failed'
        : null;

  const helpRungs = availableHelpRungs(action);
  const done = isActivityDone(state);
  const outcome = outcomeClassOf(state);
  const status = state.evaluation?.status ?? null;
  const feedback = useMemo(
    () => (outcome ? feedbackFor(outcome, status, action.pattern) : null),
    [action.pattern, outcome, status],
  );
  const meaningfulProgress =
    recordedFacts.recorded &&
    status === 'correct' &&
    hasMeaningfulObjectiveProgress(partition, stageId, effectiveSessionId, objectiveRef, action.id);
  const recognition = useMemo(
    () =>
      outcome
        ? recognitionFor({
            outcome,
            status,
            // GT-08: help is any explicit request: a rung opened, or a question to the
            // teacher while the activity was open (assisted success is never independent).
            assisted: wasAssisted(state) || state.interruptions > 0,
            pattern: action.pattern,
            // GT-08: replay facts from the attempt ledger (no formal mastery is passed: an
            // activity is formative and the response carries no mastery result).
            attemptNumber: attemptFacts.attemptNumber,
            previousIncorrect: attemptFacts.previousIncorrect,
            // GTP fix-plan V1.1 D3: recorded verdicts only; evidence only from the reply.
            // P3: a restored verdict's tag is the one read back by key.
            recorded: recordedFacts.recorded,
            evidence: recordedFacts.evidence ?? restoredDiagnostics?.evidence ?? null,
            // D1: a recorded correct on the recheck of a recorded incorrect.
            recheckAfterIncorrect: attemptFacts.recheckAfterIncorrect,
            // P5 (FR-E10-01 / FR-E10-02): attributable multi-activity objective progress.
            meaningfulProgress,
          })
        : null,
    [
      action.pattern,
      attemptFacts,
      meaningfulProgress,
      outcome,
      recordedFacts,
      restoredDiagnostics,
      state,
      status,
    ],
  );
  const offer = outcome
    ? adaptAfterActivity({
        outcome,
        status,
        // Challenge 2 item 5 (a): help opened after a wrong answer is help asked for too.
        helpRungsOpened: state.helpShown.length + helpAfter,
        extensionsUsed: state.timer?.extensionsUsed ?? 0,
        interruptions: state.interruptions,
        recorded: recordedFacts.recorded,
        misconceptionSignal,
      }).offer
    : 'continue';
  // GTP fix-plan V1.1 D1: the teaching decision, from the RECORDED verdict, its evaluator
  // code, the chosen option's authored rationale, and any backend K8 misconception signal.
  // A local or provisional verdict is never recorded: it decides nothing (`continue`).
  const decision: TeachingDecision = outcome
    ? decideAfterActivity({
        outcome,
        status,
        recorded: recordedFacts.recorded,
        inputType: action.inputType,
        code: state.evaluation?.code ?? null,
        // P3 (GT-08): after a reload the rationale is the one read back by key.
        rationale: remoteText?.rationale ?? restoredDiagnostics?.rationale ?? null,
        recheckId,
        isRecheck: !!action.conditional,
        // An explanation already opened ends the re-entry offer (never re-enter with the
        // worked answer on screen): the learner gets help instead.
        reentered: reentered !== false || showExplanation,
        helpAvailable: helpRungs.length > 0,
        misconceptionSignal,
      })
    : { kind: 'continue' as const };
  /**
   * D1 `reenter`: answer this activity again, once, with the hint (the draft stays). A NEW
   * submission: the recorded incorrect stays recorded (never a B4 supersede); the ledger
   * lets go of the key so the next answer takes a new one.
   */
  const guidedRetry =
    reward?.retry === true &&
    status === 'incorrect' &&
    recordedFacts.recorded &&
    !reentered &&
    !showExplanation &&
    !action.conditional;
  const reviewHint =
    action.help?.hint ||
    t(
      action.inputType === 'choice' || action.inputType === 'true_false'
        ? 'activity.choiceHint'
        : action.inputType === 'numeric' || action.inputType === 'math_expression'
          ? 'activity.mathHint'
          : 'activity.textHint',
    );
  const tryAgain = () => {
    if (!guidedRetry && (decision.kind !== 'reenter' || decision.hint === 'clarify')) return;
    const hint =
      decision.kind === 'reenter' && decision.hint && decision.hint !== 'clarify'
        ? decision.hint
        : 'review';
    setReward(undefined);
    setReentered(hint);
    // D1-review Minor 4: the one re-entry is recorded with the ledger (survives a reload).
    updateLedger({
      ...ledgerRef.current,
      currentKey: null,
      currentOutcome: null,
      reentered: hint,
    });
    setRemoteText(null);
    setRestoredDiagnostics(null);
    setMisconceptionSignal(null);
    setFeedbackDisplayed(false);
    setHelpAfter(0);
    setShowExplanation(false);
    dispatch((current) => {
      const timer = startActivity(action, Date.now()).timer;
      return { ...current, phase: 'answering', response: null, evaluation: null, timer };
    });
  };
  // GT-08 (D5): status routing. A learner (remote grading) sees only the server's authorized
  // explanation, never the stripped local one; an editor or preview keeps its own.
  const acknowledged = status === 'acknowledged';
  const notGraded =
    state.phase === 'grading_unavailable' ||
    status === 'pending_review' ||
    status === 'not_gradable';
  const explanation = acknowledged
    ? null
    : hasRemote
      ? (remoteText?.explanation ?? null)
      : (action.help?.explanation ?? null);
  const remoteFeedback = acknowledged ? null : (remoteText?.feedback ?? null);
  // GTP fix-plan V1.1 B-review minor 4: a verdict restored from its terminal record keeps the
  // record's K4 state: `given_not_stored` says the feedback was shown at submission.
  const restoredShownAtSubmission =
    restoredVerdict && remoteText === null && initialTerminal?.feedbackState === 'given_not_stored';
  // The backend's fact: feedback was produced with the answer and is not kept.
  const feedbackShownAtSubmission =
    !acknowledged &&
    !remoteFeedback &&
    (remoteText?.feedbackShownAtSubmission === true || restoredShownAtSubmission);
  // GTP V1.1 P3 (GT-13): what the note may CLAIM. The backend cannot know whether the feedback
  // was seen (the reply that carried it may have been lost), so the copy never says it was;
  // only this device showing the text (above) earns the "shown with your answer" wording.
  const feedbackNoteKey = feedbackDisplayed
    ? 'quiz.feedbackShownWithAnswer'
    : 'quiz.feedbackShownAtSubmission';
  // incorrect → the explanation, then the existing help rungs, one at a time.
  const helpReason =
    nativeQuestion && hasRemote && !restoredVerdict && !offerClosed && !helpAfter
      ? answerHelpReason(
          recordedFacts.recorded,
          status,
          state.timer?.extensionsUsed ?? 0,
          !!reentered,
        )
      : null;
  const [showLocalHint, setShowLocalHint] = useState(false);
  const helpOffer =
    status === 'incorrect'
      ? nativeQuestion
        ? helpRungs.filter((rung) => !state.helpShown.includes(rung))
        : helpRungs
      : [];
  const timeLeft = state.timer ? remainingMs(state.timer, now) : null;

  // Only a fresh, recorded success with no instructional text to read can
  // continue unattended. The parent still verifies the signed release.
  const rewardTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rewardLeft = useRef(3000);
  const canFollowReward =
    autoContinueReward &&
    nativeQuestion &&
    done &&
    !lecturePaused &&
    recordedFacts.recorded &&
    status === 'correct' &&
    !!reward &&
    !restoredVerdict &&
    !remoteFeedback &&
    !explanation &&
    decision.kind === 'continue';
  const doneRef = useRef(onDone);
  useLayoutEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);
  useLayoutEffect(() => {
    if (
      !canFollowReward ||
      document.hidden ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const started = Date.now();
    const cancel = () => clearTimeout(rewardTimer.current);
    rewardTimer.current = setTimeout(() => {
      if (!document.hidden) doneRef.current(action.id);
    }, rewardLeft.current);
    document.addEventListener('visibilitychange', cancel);
    window.addEventListener('blur', cancel);
    return () => {
      cancel();
      rewardLeft.current = Math.max(0, rewardLeft.current - (Date.now() - started));
      document.removeEventListener('visibilitychange', cancel);
      window.removeEventListener('blur', cancel);
    };
  }, [action.id, canFollowReward, partition, sceneId, stageId]);

  return (
    <div
      className="absolute inset-x-4 bottom-4 z-30 mx-auto max-w-xl rounded-2xl border border-violet-200 bg-white/95 p-4 shadow-lg backdrop-blur dark:border-violet-800 dark:bg-gray-900/95"
      role="dialog"
      aria-label={t('activity.label')}
      data-testid="dg5-activity-panel"
      data-phase={state.phase}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-violet-600 dark:text-violet-300">
          {t(`activity.pattern.${action.pattern}`)}
        </span>
        {state.timer && (
          <span
            className={cn(
              'flex items-center gap-1 text-xs tabular-nums',
              state.phase === 'timed_out' ? 'text-amber-600' : 'text-gray-500 dark:text-gray-400',
            )}
            aria-live="polite"
            data-testid="dg5-activity-timer"
          >
            <Timer className="h-3.5 w-3.5" />
            {state.phase === 'timed_out' ? t('activity.timeUp') : formatClock(timeLeft ?? 0)}
          </span>
        )}
      </div>

      {/* GTP fix-plan V1.1 C1-refusal (lead ruling 3): practice kept without a trusted key. */}
      {action.practice === 'ungraded' && (
        <p
          className="mb-2 inline-block rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
          data-testid="activity-ungraded-practice"
        >
          {t('activity.ungradedPractice')}
        </p>
      )}
      <p className="mb-3 text-sm font-medium leading-relaxed text-gray-800 dark:text-gray-100">
        {boardTaskDisplay(action)}
      </p>

      {!done && (
        <div className="space-y-3">
          {independentBoardNumber(action) && (
            <label className="block text-xs">
              {/[ء-ي]/u.test(action.prompt)
                ? 'باقي الحل والتبرير (مسودة اختيارية، لا تُرسل ولا تُحفظ)'
                : 'Working and reasons (optional scratchpad, not sent or saved)'}
              <textarea
                key={action.id}
                dir="auto"
                rows={2}
                disabled={state.phase !== 'answering'}
                className="mt-1 block w-full rounded border bg-transparent p-2 text-sm"
              />
            </label>
          )}
          {action.inputType === 'choice' ? (
            <div className="grid gap-2" role="radiogroup">
              {(action.options ?? []).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={state.draft === option.value}
                  disabled={state.phase !== 'answering'}
                  onClick={() => dispatch({ type: 'edit', draft: option.value })}
                  className={cn(
                    'rounded-xl border px-3 py-2 text-start text-sm transition-all',
                    state.draft === option.value
                      ? 'border-violet-400 bg-violet-50 dark:bg-violet-900/30'
                      : 'border-gray-200 hover:border-violet-200 dark:border-gray-600',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : typed ? (
            <TypedAnswerField
              type={action.inputType as 'numeric' | 'math_expression' | 'true_false'}
              value={
                state.widgetDraft && !widgetInput?.preservesDraft(state.widgetDraft)
                  ? ''
                  : state.draft
              }
              onChange={(draft) => {
                if (requiresWidget && !widgetInput?.isConnected()) return;
                const candidate = widgetInput?.fromNumeric(draft);
                dispatch({ type: 'edit', draft, widgetDraft: candidate?.snapshot });
              }}
              disabled={
                state.phase !== 'answering' || (requiresWidget && !widgetInput?.isConnected())
              }
              unit={
                (action as { expectedUnit?: string }).expectedUnit ??
                (action.key?.kind === 'numeric' ? action.key.unit : undefined)
              }
              gtp11
            />
          ) : (
            <textarea
              value={state.draft}
              onChange={(e) => dispatch({ type: 'edit', draft: e.target.value })}
              disabled={state.phase !== 'answering'}
              placeholder={t('activity.answerPlaceholder')}
              className="min-h-[72px] w-full resize-none rounded-xl border border-gray-200 p-3 text-sm focus:border-violet-300 focus:outline-none dark:border-gray-600 dark:bg-gray-800/50"
            />
          )}

          {/* GTP fix-plan V1.1 D1: answering again after a re-entry keeps its hint. */}
          {reentered && (
            <p
              className="text-xs text-amber-700 dark:text-amber-300"
              data-testid="d1-activity-reentered"
            >
              {reentered === 'review' ? reviewHint : t(`activity.reenter.${reentered}`)}
            </p>
          )}
          {reaskShown && (
            <p
              className="text-xs text-amber-700 dark:text-amber-300"
              data-testid="dg5-activity-reask"
              role="status"
            >
              {t(
                reaskShown === 'missing_unit'
                  ? 'activity.feedback.missingUnit'
                  : 'activity.feedback.invalid',
              )}
            </p>
          )}

          {state.helpShown.length > 0 && (
            <div className="space-y-1.5" data-testid="dg5-activity-help">
              {state.helpShown.map((rung) => (
                <p
                  key={rung}
                  className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                >
                  <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{action.help?.[rung]}</span>
                </p>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={!submittable}
              className={cn(
                'rounded-lg px-4 py-1.5 text-xs font-medium',
                submittable
                  ? 'bg-violet-600 text-white hover:bg-violet-700'
                  : 'cursor-not-allowed bg-gray-100 text-gray-400 dark:bg-gray-700',
              )}
            >
              {t('activity.submit')}
            </button>
            {helpRungs.length > state.helpShown.length && (
              <button
                type="button"
                onClick={() => dispatch((current) => openNextHelpRung(current, action))}
                className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                {state.helpShown.length === 0 ? t('activity.helpHint') : t('activity.helpMore')}
              </button>
            )}
            {canExtend(state) && (
              <button
                type="button"
                onClick={() => dispatch({ type: 'extend', now: Date.now() })}
                className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                <Clock className="h-3.5 w-3.5" />
                {t('activity.moreTime')}
              </button>
            )}
            {!nativeQuestion && (
              <button
                type="button"
                onClick={() => dispatch({ type: 'skip', now: Date.now() })}
                className="ms-auto flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                <SkipForward className="h-3.5 w-3.5" />
                {t('activity.skip')}
              </button>
            )}
          </div>
        </div>
      )}

      {done && feedback && (
        <div className="space-y-2" data-testid="dg5-activity-feedback">
          <p className="text-sm text-gray-800 dark:text-gray-100">{t(feedback.key)}</p>
          {recognition && recognition.claim !== 'none' && (
            <p className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
              {t(recognition.key)}
            </p>
          )}
          {reward && recordedFacts.recorded && status === 'correct' && (
            <p
              role="status"
              className="text-sm font-semibold text-emerald-700 dark:text-emerald-300"
            >
              {reward.earned > 0 && <bdi>+{reward.earned} XP </bdi>}
              {reward.bonus > 0 && (
                <span>
                  {t('activity.combo')} <bdi>+{reward.bonus} XP </bdi>
                </span>
              )}
              {t('activity.totalXP')} <bdi>{reward.total} XP</bdi>
            </p>
          )}
          {remoteFeedback && !guidedRetry && (
            <p
              className="text-sm text-gray-700 dark:text-gray-200"
              data-testid="dg5-activity-remote-feedback"
            >
              {remoteFeedback}
            </p>
          )}
          {feedbackShownAtSubmission && (
            <p
              className="text-xs text-gray-500 dark:text-gray-400"
              data-testid="dg5-activity-feedback-shown-at-submission"
            >
              {t(feedbackNoteKey)}
            </p>
          )}
          <p className="text-[11px] text-gray-400 dark:text-gray-500">
            {t(feedback.evidenceNoteKey)}
          </p>
          {syncState && (
            <p
              className="text-[11px] text-amber-700 dark:text-amber-300"
              data-testid="dg5-activity-sync"
              data-sync={syncState}
            >
              {t(`activity.sync.${syncState}`)}
            </p>
          )}
          {notGraded && (
            <p
              className="text-xs text-amber-700 dark:text-amber-300"
              data-testid="dg5-activity-not-graded"
            >
              {t('activity.notGradedYet')}
            </p>
          )}
          {/* GTP fix-plan V1.1 D1: remediation with the chosen option's authored rationale. */}
          {!guidedRetry && decision.kind === 'remediate' && decision.rationale && (
            <p
              className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:bg-rose-900/30 dark:text-rose-200"
              data-testid="d1-activity-remediation"
            >
              {decision.rationale}
            </p>
          )}
          {/* D1: re-enter once, with a targeted hint from the evaluator's own code. */}
          {(guidedRetry ||
            (!reward &&
              decision.kind === 'reenter' &&
              decision.hint &&
              decision.hint !== 'clarify')) && (
            <div className="space-y-1.5">
              <p
                className="text-xs text-amber-700 dark:text-amber-300"
                data-testid="d1-activity-reenter-hint"
                role="status"
              >
                {decision.kind === 'reenter' && decision.hint && decision.hint !== 'clarify'
                  ? t(`activity.reenter.${decision.hint}`)
                  : reviewHint}
              </p>
              <button
                type="button"
                onClick={tryAgain}
                className="rounded-lg border border-violet-300 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-50 dark:border-violet-700 dark:text-violet-300 dark:hover:bg-violet-900/30"
              >
                {t('activity.tryAgain')}
              </button>
            </div>
          )}
          {!guidedRetry && explanation && feedback.showExplanation && (
            <>
              {/* D1: while a re-entry is offered the explanation waits behind its button.
                  D1-review Minor 6: so it does while a recheck is armed (the recheck plays
                  first; the learner may still ask for it). */}
              {showExplanation ||
              (status === 'incorrect' && decision.kind !== 'reenter' && !decision.target) ? (
                <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:bg-blue-900/30 dark:text-blue-200">
                  {explanation}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowExplanation(true)}
                  className={cn(
                    'text-xs underline',
                    offer === 'offer_explanation' ? 'text-violet-700' : 'text-gray-500',
                  )}
                >
                  {t('activity.showExplanation')}
                </button>
              )}
            </>
          )}
          {helpReason && !helpRungs.length && !guidedRetry && decision.kind !== 'reenter' && (
            <BoardHelpOffer
              reason={helpReason}
              dismiss={() => setOfferClosed(true)}
              accept={() => {
                setOfferClosed(true);
                setShowLocalHint(true);
              }}
            />
          )}
          {showLocalHint && status === 'incorrect' && <p role="status">{reviewHint}</p>}
          {helpOffer.length > 0 && (
            <div className="space-y-1.5" data-testid="dg5-activity-help-offer">
              {helpOffer.slice(0, helpAfter).map((rung) => (
                <p
                  key={rung}
                  className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                >
                  <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{action.help?.[rung]}</span>
                </p>
              ))}
              {helpReason && helpOffer.length > 0 && (
                <BoardHelpOffer
                  reason={helpReason}
                  dismiss={() => setOfferClosed(true)}
                  accept={() => {
                    setOfferClosed(true);
                    setHelpAfter(1);
                  }}
                />
              )}
              {!helpReason && helpAfter < helpOffer.length && (
                <button
                  type="button"
                  onClick={() => setHelpAfter((count) => count + 1)}
                  className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  {helpAfter === 0 ? t('activity.helpHint') : t('activity.helpMore')}
                </button>
              )}
            </div>
          )}
          {hasRemote &&
            restoredVerdict &&
            !explanation &&
            feedback.showExplanation &&
            (status === 'correct' || status === 'incorrect') &&
            (explanationRead === 'unavailable' ? (
              <p
                className="text-xs text-gray-500 dark:text-gray-400"
                data-testid="dg5-activity-explanation-unavailable"
              >
                {t('activity.explanationUnavailable')}
              </p>
            ) : (
              <button
                type="button"
                onClick={() => void openExplanation()}
                disabled={explanationRead === 'loading'}
                className="text-xs text-gray-500 underline disabled:opacity-50"
              >
                {t('activity.showExplanation')}
              </button>
            ))}
          {conflict && (
            <div className="space-y-1.5">
              <p
                className="text-xs text-amber-700 dark:text-amber-300"
                data-testid="dg5-activity-lineage"
                data-lineage={conflict.state}
                role="status"
              >
                {t(`activity.lineage.${conflict.state}`)}
              </p>
              {conflict.state !== 'superseded' && thatAttempt === null && (
                <button
                  type="button"
                  onClick={() => void seeThatAttempt()}
                  className="text-xs text-violet-700 underline dark:text-violet-300"
                >
                  {t('activity.seeThatAttempt')}
                </button>
              )}
              {thatAttempt !== null && thatAttempt !== 'loading' && (
                <div
                  className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-700 dark:bg-gray-800/60 dark:text-gray-200"
                  data-testid="dg5-activity-that-attempt"
                >
                  {thatAttempt === 'unavailable' ? (
                    t('activity.thatAttemptUnavailable')
                  ) : (
                    <>
                      <p>
                        {t(
                          thatAttempt.status === 'correct'
                            ? 'activity.feedback.correct'
                            : thatAttempt.status === 'incorrect'
                              ? 'activity.feedback.incorrect'
                              : 'activity.feedback.unavailable',
                        )}
                      </p>
                      {thatAttempt.explanation && <p className="mt-1">{thatAttempt.explanation}</p>}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {/* F7-followup (Minor 6 ruling): a finished recheck offers the original's
              explanation behind its button (correct or incorrect), never by itself. */}
          {hasRemote &&
            action.conditional &&
            (status === 'correct' || status === 'incorrect') &&
            (typeof originalExplanation === 'string' &&
            originalExplanation !== 'loading' &&
            originalExplanation !== 'unavailable' ? (
              <p
                className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:bg-blue-900/30 dark:text-blue-200"
                data-testid="d1-original-explanation"
              >
                {originalExplanation}
              </p>
            ) : originalExplanation === 'unavailable' ? (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {t('activity.explanationUnavailable')}
              </p>
            ) : (
              <button
                type="button"
                onClick={() => void openOriginalExplanation()}
                disabled={originalExplanation === 'loading'}
                className="text-xs text-violet-700 underline disabled:opacity-50"
              >
                {t('activity.showOriginalExplanation')}
              </button>
            ))}
          <div className="flex items-center gap-2 pt-1">
            {hasRemote &&
              ((conflict && !isTerminalLineage(conflict.state)) || syncState === 'uncertain') && (
                <button
                  type="button"
                  onClick={() => void answerAgain()}
                  className="rounded-lg border border-violet-300 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-50 dark:border-violet-700 dark:text-violet-300 dark:hover:bg-violet-900/30"
                >
                  {t('activity.answerAgain')}
                </button>
              )}
            {nativeQuestion && (state.phase === 'timed_out' || state.phase === 'skipped') ? (
              <button
                type="button"
                className="rounded-lg bg-violet-600 px-4 py-1.5 text-white"
                onClick={() =>
                  dispatch(() => ({ ...startActivity(action, Date.now()), draft: state.draft }))
                }
              >
                {t('activity.tryAgain')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  clearTimeout(rewardTimer.current);
                  // D1: the authored recheck plays next only when the decision targets it.
                  if (decision.target) onDone(action.id, { recheck: true });
                  else onDone(action.id);
                }}
                className="rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-violet-700"
              >
                {t('activity.continue')}
              </button>
            )}
            {offer === 'offer_recap' && onRecap && (
              <button
                type="button"
                onClick={() => {
                  // A replay is a new attempt on this device: the ended state is cleared so
                  // the activity is presented fresh when the slide reaches it again.
                  // GT-06: only the UI state; an unsaved outcome stays in the outbox, and
                  // the next attempt gets a new submission key.
                  clearActivityState(partition, stageId, sceneId, action.id);
                  updateLedger({ ...ledgerRef.current, currentKey: null, currentOutcome: null });
                  onRecap();
                }}
                className="rounded-lg px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                {t('activity.replaySlide')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
