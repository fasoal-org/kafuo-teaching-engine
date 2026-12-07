// @vitest-environment jsdom
/**
 * GTP V1.1 P3: the TE client consumes the P1 backend contract (`175ac244`).
 *
 * - `409 teaching_stage_attempt_resolved` (RN-21, server-enforced): a fresh "answer again"
 *   named an attempt that was already resolved. Nothing was graded and nothing is retried; the
 *   current attempt is the retake's OWN predecessor, which the client names (the backend sends
 *   no key for this code). It is a terminal lineage state: a recorded attempt is never
 *   superseded, so it offers no "answer again".
 * - `409 teaching_stage_attempt_superseded` + `currentSubmissionKey` for any superseded key.
 * - the sanitized terminal record keeps the evaluation CODE and whether authorized diagnostics
 *   exist for the key (to be read back by key), and never a response, explanation or feedback
 *   (D4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  loadActivityTerminal,
  loadQuizTerminal,
  saveActivityTerminal,
  saveQuizTerminal,
  sendActivityOutcome,
  type ActivityOutcomeReply,
  type PendingActivityOutcome,
} from '@/lib/interaction/activity-storage';
import {
  gradeLearnerQuizResponse,
  lineageStateOf,
  recordActivityOutcome,
} from '@/lib/playback/attempt-hold';

const KEY = 'tp:learner-p3';
const STAGE = 'stage-p3';
const SCENE = 'scene-p3';
const ACTIVITY = 'act-p3';

function signIn(key: string | null) {
  document.cookie = key
    ? `teaching_package_learner_key=${encodeURIComponent(key)}; path=/`
    : 'teaching_package_learner_key=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

const json = (status: number, body: unknown) =>
  vi.fn(async () => Response.json(body, { status })) as never;

const ENTRY: PendingActivityOutcome = {
  submissionKey: 'act:act-p3:2:retake',
  stageId: STAGE,
  sceneId: SCENE,
  activityId: ACTIVITY,
  outcome: 'answered',
  response: '12',
  sync: 'pending',
  learnerKey: KEY,
  supersedesSubmissionKey: 'act:act-p3:1:first',
};

const TERMINAL_FILTER = { stageId: STAGE, sceneId: SCENE };

beforeEach(() => {
  localStorage.clear();
  signIn(KEY);
});
afterEach(() => {
  signIn(null);
});

describe('P1 contract: teaching_stage_attempt_resolved is a terminal lineage refusal', () => {
  it('is a lineage state', () => {
    expect(lineageStateOf('teaching_stage_attempt_resolved')).toBe('attempt_resolved');
    expect(lineageStateOf('teaching_stage_attempt_superseded')).toBe('superseded');
  });

  it('an activity retake refused as resolved is unrecorded, never retried, and names its predecessor', async () => {
    const grade = await recordActivityOutcome(
      {
        stageId: STAGE,
        sceneId: SCENE,
        activityId: ACTIVITY,
        outcome: 'answered',
        response: '12',
        submissionKey: ENTRY.submissionKey,
        supersedesSubmissionKey: ENTRY.supersedesSubmissionKey,
        learnerKey: KEY,
      },
      json(409, { error: { code: 'teaching_stage_attempt_resolved', retryable: false } }),
    );
    // As every lineage refusal on the activity path: unrecorded, `failed` (the outbox settles
    // it as failed), the state by its code, the current attempt by its key.
    expect(grade).toMatchObject({
      recorded: false,
      retryable: false,
      recordState: 'failed',
      code: 'teaching_stage_attempt_resolved',
      currentSubmissionKey: 'act:act-p3:1:first',
    });
  });

  it('a quiz retake refused as resolved is a lineage refusal naming its predecessor', async () => {
    const grade = await gradeLearnerQuizResponse(
      {
        stageId: STAGE,
        sceneId: 'scene-quiz',
        answers: { q1: ['A'] },
        submissionKey: 'root:retry:1',
        supersedesSubmissionKey: 'root',
        learnerKey: KEY,
      },
      json(409, { error: { code: 'teaching_stage_attempt_resolved', retryable: false } }),
    );
    expect(grade.ok).toBe(false);
    expect(grade.lineage).toEqual({ state: 'attempt_resolved', currentSubmissionKey: 'root' });
  });

  it('a superseded key is refused with the lineage’s current key', async () => {
    const grade = await gradeLearnerQuizResponse(
      {
        stageId: STAGE,
        sceneId: 'scene-quiz',
        answers: { q1: ['A'] },
        submissionKey: 'root',
        learnerKey: KEY,
      },
      json(409, {
        error: {
          code: 'teaching_stage_attempt_superseded',
          currentSubmissionKey: 'root:retry:1',
          retryable: false,
        },
      }),
    );
    expect(grade.lineage).toEqual({ state: 'superseded', currentSubmissionKey: 'root:retry:1' });
  });

  it('the settled outbox entry of a resolved retake is failed (never posted again) and leaves its record', async () => {
    const reply: ActivityOutcomeReply = {
      recorded: false,
      retryable: false,
      code: 'teaching_stage_attempt_resolved',
      currentSubmissionKey: ENTRY.supersedesSubmissionKey,
    };
    const send = vi.fn(async () => reply);
    await sendActivityOutcome(KEY, ENTRY, send);
    const stored = localStorage.getItem(
      `kafuo.activity.v2:${encodeURIComponent(KEY)}:outbox:${STAGE}:${SCENE}:${ACTIVITY}:${encodeURIComponent(ENTRY.submissionKey)}`,
    );
    expect(stored).toContain('"sync":"failed"');
    const terminal = loadActivityTerminal(KEY, STAGE, SCENE, ACTIVITY);
    expect(terminal).toMatchObject({
      submissionKey: ENTRY.submissionKey,
      lineage: { state: 'attempt_resolved', currentSubmissionKey: ENTRY.supersedesSubmissionKey },
    });
  });

  it('the terminal records of both views round-trip the resolved state', () => {
    saveActivityTerminal(KEY, ENTRY, {
      recorded: false,
      retryable: false,
      code: 'teaching_stage_attempt_resolved',
      currentSubmissionKey: 'act:act-p3:1:first',
    });
    expect(loadActivityTerminal(KEY, STAGE, SCENE, ACTIVITY)?.lineage).toEqual({
      state: 'attempt_resolved',
      currentSubmissionKey: 'act:act-p3:1:first',
    });
    saveQuizTerminal(KEY, TERMINAL_FILTER, {
      submissionKey: 'root:retry:1',
      recordState: 'attempt_resolved',
      lineage: { state: 'attempt_resolved', currentSubmissionKey: 'root' },
    });
    expect(loadQuizTerminal(KEY, TERMINAL_FILTER)).toEqual({
      submissionKey: 'root:retry:1',
      recordState: 'attempt_resolved',
      lineage: { state: 'attempt_resolved', currentSubmissionKey: 'root' },
    });
  });
});

describe('the sanitized terminal record keeps codes and references, never text (D4)', () => {
  const recorded = (extra: Partial<ActivityOutcomeReply>): ActivityOutcomeReply => ({
    recorded: true,
    retryable: false,
    status: 'incorrect',
    code: 'WRONG_VALUE',
    feedbackState: 'given_not_stored',
    ...extra,
  });

  it('keeps the evaluation code the decision needs after a reload', () => {
    saveActivityTerminal(KEY, ENTRY, recorded({}));
    expect(loadActivityTerminal(KEY, STAGE, SCENE, ACTIVITY)).toMatchObject({
      status: 'incorrect',
      code: 'WRONG_VALUE',
      recordState: 'recorded',
    });
  });

  it('notes that authorized diagnostics exist for the key (read back by key), without their text', () => {
    // The reply as a client may receive it: the texts travel beside the sanitized facts.
    const withText = {
      rationale: 'AUTHORED RATIONALE TEXT',
      recognitionEvidence: 'strategy' as const,
      explanation: 'EXPLANATION TEXT',
      feedback: 'FEEDBACK TEXT',
    };
    saveActivityTerminal(KEY, ENTRY, recorded(withText));
    const raw = Object.values(localStorage).join('\n');
    const terminal = loadActivityTerminal(KEY, STAGE, SCENE, ACTIVITY);
    expect(terminal?.diagnostics).toBe(true);
    expect(terminal).not.toHaveProperty('rationale');
    expect(raw).not.toContain('AUTHORED RATIONALE TEXT');
    expect(raw).not.toContain('EXPLANATION TEXT');
    expect(raw).not.toContain('FEEDBACK TEXT');
    expect(raw).not.toContain('"response"');
  });

  it('no diagnostics flag without a rationale or recognition evidence', () => {
    saveActivityTerminal(KEY, ENTRY, recorded({}));
    expect(loadActivityTerminal(KEY, STAGE, SCENE, ACTIVITY)).not.toHaveProperty('diagnostics');
  });
});
