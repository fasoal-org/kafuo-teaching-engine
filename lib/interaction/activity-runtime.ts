/**
 * GTP DG5-WP2 / WP4 / WP5: the runtime state of ONE in-slide activity — a pure reducer
 * (no timers, no I/O; the caller passes `now`). The UI and the store drive it; tests read
 * it directly.
 *
 * Phases: `answering` → `submitting` → `evaluated` | `grading_unavailable`, or
 * `answering` → `timed_out` | `skipped`. Every end phase is distinct (FR-E4-02):
 *
 * | Phase | Answer recorded | Counts as wrong |
 * |---|---|---|
 * | `evaluated` | the submitted response, with its evaluation | only an `incorrect` verdict |
 * | `grading_unavailable` | the response, no verdict | never |
 * | `timed_out` | none (the draft is NOT submitted) | never (FR-E4-03, DEC-04) |
 * | `skipped` | none | never |
 *
 * Timer (WP2-T1/T2): activity-scoped, wall-clock while running. It stops whenever the
 * lecture does (engine pause, a question to the teacher, help opened is NOT a stop) and on
 * reload: the persisted remaining time is FROZEN at the last save and the timer restarts
 * paused (a reload never drains time, and never expires an activity by itself). "More
 * time" extends the same attempt (no new attempt, no reset of the draft). Expiry ends the
 * attempt with no answer and releases nothing ({@link expiryRelease}).
 *
 * Help (WP5-T2): rungs `hint` → `help` (the delivered tiers only); using any rung marks the
 * response `assisted` (FR-E10-02: assisted success is never independent success).
 */
import type { ActivityAction } from '@openmaic/dsl';

import type { ActivityEvaluationResult } from '@/lib/interaction/activity';
import type { WhiteboardWidgetDraftSnapshot } from '@/lib/playback/whiteboard-widget-draft';

export type ActivityPhase =
  | 'answering'
  | 'submitting'
  | 'evaluated'
  | 'grading_unavailable'
  | 'timed_out'
  | 'skipped';

export interface ActivityTimerState {
  durationMs: number;
  /** Remaining time at `since` (or now, when stopped). */
  remainingMs: number;
  /** Wall-clock ms when it last started running; `null` while stopped. */
  since: number | null;
  extensionMs: number;
  maxExtensions: number;
  extensionsUsed: number;
}

export type HelpRung = 'hint' | 'help';

export interface ActivityRuntimeState {
  activityId: string;
  phase: ActivityPhase;
  /** What the learner typed or chose; kept across interruptions and reloads (WP5-T3). */
  draft: string;
  /** Same-attempt widget input scope. The graded response remains `draft`. */
  widgetDraft?: WhiteboardWidgetDraftSnapshot;
  timer: ActivityTimerState | null;
  /** The help rungs opened, in order. */
  helpShown: HelpRung[];
  /** The submitted response (only after a submit). */
  response: string | null;
  evaluation: ActivityEvaluationResult | null;
  /** Times the lecture was interrupted (a question) while this activity was open. */
  interruptions: number;
}

export type ActivityRuntimeEvent =
  | { type: 'edit'; draft: string; widgetDraft?: WhiteboardWidgetDraftSnapshot }
  | { type: 'tick'; now: number }
  | { type: 'stopTimer'; now: number }
  | { type: 'startTimer'; now: number }
  | { type: 'extend'; now: number }
  | { type: 'interrupted'; now: number }
  | { type: 'submit'; now: number }
  | { type: 'evaluated'; result: ActivityEvaluationResult }
  | { type: 'gradingFailed' }
  | { type: 'skip'; now: number };

const DEFAULT_MAX_EXTENSIONS = 1;

/** The rungs a delivered activity offers, in escalation order. */
export function availableHelpRungs(action: Pick<ActivityAction, 'help'>): HelpRung[] {
  const help = action.help;
  if (!help) return [];
  return (['hint', 'help'] as const).filter(
    (tier) => typeof help[tier] === 'string' && help[tier]!.trim() !== '',
  );
}

/** The initial state of an activity presented at `now` (its timer starts running). */
export function startActivity(
  action: Pick<ActivityAction, 'id' | 'timer'>,
  now: number,
): ActivityRuntimeState {
  const timer = action.timer;
  return {
    activityId: action.id,
    phase: 'answering',
    draft: '',
    timer:
      timer && typeof timer.durationMs === 'number' && timer.durationMs > 0
        ? {
            durationMs: timer.durationMs,
            remainingMs: timer.durationMs,
            since: now,
            extensionMs:
              typeof timer.extensionMs === 'number' && timer.extensionMs > 0
                ? timer.extensionMs
                : 0,
            maxExtensions:
              typeof timer.extensionMs === 'number' && timer.extensionMs > 0
                ? (timer.maxExtensions ?? DEFAULT_MAX_EXTENSIONS)
                : 0,
            extensionsUsed: 0,
          }
        : null,
    helpShown: [],
    response: null,
    evaluation: null,
    interruptions: 0,
  };
}

/** Remaining ms at `now` (never below 0). */
export function remainingMs(timer: ActivityTimerState, now: number): number {
  const elapsed = timer.since === null ? 0 : Math.max(0, now - timer.since);
  return Math.max(0, timer.remainingMs - elapsed);
}

/** Whether "more time" is offered now. */
export function canExtend(state: ActivityRuntimeState): boolean {
  return (
    state.phase === 'answering' &&
    !!state.timer &&
    state.timer.extensionMs > 0 &&
    state.timer.extensionsUsed < state.timer.maxExtensions
  );
}

function stopped(timer: ActivityTimerState | null, now: number): ActivityTimerState | null {
  if (!timer || timer.since === null) return timer;
  return { ...timer, remainingMs: remainingMs(timer, now), since: null };
}

/** The reducer. Events that do not apply to the phase return the SAME state. */
export function reduceActivity(
  state: ActivityRuntimeState,
  event: ActivityRuntimeEvent,
): ActivityRuntimeState {
  const answering = state.phase === 'answering';
  // A click or background transition can beat the next display tick.
  if (answering && state.timer && 'now' in event && remainingMs(state.timer, event.now) === 0) {
    return { ...state, phase: 'timed_out', timer: { ...state.timer, remainingMs: 0, since: null } };
  }
  switch (event.type) {
    case 'edit': {
      if (!answering || (event.draft === state.draft && event.widgetDraft === state.widgetDraft)) {
        return state;
      }
      const next = { ...state, draft: event.draft };
      if (event.widgetDraft) next.widgetDraft = event.widgetDraft;
      else delete next.widgetDraft;
      return next;
    }
    case 'tick':
      return state;
    case 'stopTimer':
      return answering && state.timer?.since !== null && state.timer
        ? { ...state, timer: stopped(state.timer, event.now) }
        : state;
    case 'startTimer':
      return answering && state.timer && state.timer.since === null && state.timer.remainingMs > 0
        ? { ...state, timer: { ...state.timer, since: event.now } }
        : state;
    case 'extend': {
      if (!canExtend(state) || !state.timer) return state;
      const running = state.timer.since !== null;
      const base = stopped(state.timer, event.now)!;
      return {
        ...state,
        timer: {
          ...base,
          remainingMs: base.remainingMs + base.extensionMs,
          extensionsUsed: base.extensionsUsed + 1,
          since: running ? event.now : null,
        },
      };
    }
    case 'interrupted':
      return answering
        ? {
            ...state,
            timer: stopped(state.timer, event.now),
            interruptions: state.interruptions + 1,
          }
        : state;
    case 'submit':
      if (!answering || state.draft.normalize('NFKC').trim() === '') return state;
      return {
        ...state,
        phase: 'submitting',
        response: state.draft,
        timer: stopped(state.timer, event.now),
      };
    case 'evaluated':
      return state.phase === 'submitting'
        ? { ...state, phase: 'evaluated', evaluation: event.result }
        : state;
    case 'gradingFailed':
      return state.phase === 'submitting' ? { ...state, phase: 'grading_unavailable' } : state;
    case 'skip':
      return answering
        ? { ...state, phase: 'skipped', timer: stopped(state.timer, event.now) }
        : state;
    default:
      return state;
  }
}

/** Opens the next help rung the activity offers (none left: the SAME state). */
export function openNextHelpRung(
  state: ActivityRuntimeState,
  action: Pick<ActivityAction, 'help'>,
): ActivityRuntimeState {
  if (state.phase !== 'answering') return state;
  const next = availableHelpRungs(action).find((rung) => !state.helpShown.includes(rung));
  return next ? { ...state, helpShown: [...state.helpShown, next] } : state;
}

/** True once the activity has ended (any end phase). */
export function isActivityDone(state: ActivityRuntimeState): boolean {
  return state.phase !== 'answering' && state.phase !== 'submitting';
}

// ── outcome class (WP2-T3) ───────────────────────────────────────────────────────────

/**
 * The durable outcome class of an ended activity, as the backend records it (formative):
 * `answered` carries a response; `timed_out` / `skipped` carry none and are never scored.
 */
export type ActivityOutcomeClass = 'answered' | 'timed_out' | 'skipped';

export function outcomeClassOf(state: ActivityRuntimeState): ActivityOutcomeClass | null {
  switch (state.phase) {
    case 'evaluated':
    case 'grading_unavailable':
      return 'answered';
    case 'timed_out':
      return 'timed_out';
    case 'skipped':
      return 'skipped';
    default:
      return null;
  }
}

/** Assisted when any help rung was opened before the response (FR-E10-02). */
export function wasAssisted(state: ActivityRuntimeState): boolean {
  return state.helpShown.length > 0;
}

// ── expiry release (WP2-T4, DEC-04) ──────────────────────────────────────────────────

/**
 * What a timer expiry may do to a held solution: NEVER release it by itself. DEC-04 (a)
 * approves only an explicit "show solution" (MATH one-slide checks) and a verified attempt
 * (exercises); option (c) "timer then continue" was not chosen. So an expiry only OFFERS
 * the explicit `show_solution` event when the held activity lists it; a verified attempt
 * cannot come from an expiry (there is no answer). Anything else is queued for the owner.
 */
export function expiryRelease(releaseEvents: readonly string[] | null | undefined): {
  autoRelease: false;
  offer: 'show_solution' | null;
} {
  return {
    autoRelease: false,
    offer: (releaseEvents ?? []).includes('show_solution') ? 'show_solution' : null,
  };
}

// ── persistence (WP2-T2) ─────────────────────────────────────────────────────────────

export interface PersistedActivityState {
  v: 1;
  state: ActivityRuntimeState;
}

/** The state to persist at `now`: the timer frozen (remaining at `now`, stopped). */
export function persistableActivityState(
  state: ActivityRuntimeState,
  now: number,
): PersistedActivityState {
  return { v: 1, state: { ...state, timer: stopped(state.timer, now) } };
}

/**
 * A persisted state read back (reload). Malformed input or another activity → `null`.
 * The timer comes back STOPPED at its frozen remaining time; a `submitting` state (the
 * page closed mid-request) comes back as `answering` with its draft, so it is never
 * counted as an answer that was not confirmed.
 */
export function restoreActivityState(
  raw: unknown,
  activityId: string,
): ActivityRuntimeState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const persisted = raw as Partial<PersistedActivityState>;
  const state = persisted.state;
  if (persisted.v !== 1 || !state || state.activityId !== activityId) return null;
  const phases: ActivityPhase[] = [
    'answering',
    'submitting',
    'evaluated',
    'grading_unavailable',
    'timed_out',
    'skipped',
  ];
  if (!phases.includes(state.phase) || typeof state.draft !== 'string') return null;
  const timer =
    state.timer &&
    typeof state.timer.remainingMs === 'number' &&
    typeof state.timer.durationMs === 'number'
      ? { ...state.timer, remainingMs: Math.max(0, state.timer.remainingMs), since: null }
      : null;
  return {
    ...state,
    phase:
      state.phase === 'answering' && timer?.remainingMs === 0
        ? 'timed_out'
        : state.phase === 'submitting'
          ? 'answering'
          : state.phase,
    response: state.phase === 'submitting' ? null : (state.response ?? null),
    helpShown: Array.isArray(state.helpShown) ? state.helpShown : [],
    interruptions: typeof state.interruptions === 'number' ? state.interruptions : 0,
    evaluation: state.evaluation ?? null,
    timer,
  };
}
