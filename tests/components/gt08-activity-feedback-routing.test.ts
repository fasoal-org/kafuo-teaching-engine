// @vitest-environment jsdom

/**
 * GTP remediation GT-08 (contract delta D5): learner feedback and adaptation after an
 * in-slide activity, for the SAME learner-delivered activity (key and explanation stripped,
 * hint and help rungs delivered). Contrasting responses must produce different, correct UI
 * and next actions:
 * - correct → independent success, no remediation offered;
 * - incorrect → the SERVER's authorized explanation and feedback, then the existing help
 *   rung (audit probe a: the authorized explanation was lost);
 * - assisted (a help rung, or a question to the teacher) → assisted success, never
 *   independent;
 * - invalid (ambiguous) → re-asked with the draft kept, never counted wrong, a new submission;
 * - pending review / grading unavailable → "not graded yet", never wrong;
 * - no response (skip) → encouragement only;
 * - acknowledged → acknowledgement only;
 * - a recovered error on a replay → error recovery (replay facts from the attempt ledger).
 * No paid call: the backend is a stub.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { activityPartition, loadAttemptLedger } from '@/lib/interaction/activity-storage';
import { recordActivityOutcome, type RemoteActivityGrade } from '@/lib/playback/attempt-hold';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const COOKIE = 'teaching_package_learner_key';

beforeEach(() => {
  document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-A')}; path=/`;
});

function unmountAll(): void {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
}

afterEach(() => {
  unmountAll();
  window.localStorage.clear();
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
});

async function render(node: ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return host;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | null {
  return ([...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) ??
    null) as HTMLButtonElement | null;
}

/** The learner delivery of one activity: no key, no explanation; hint and help kept. */
const learnerAction: ActivityAction = {
  id: 'act-1',
  type: 'activity',
  pattern: 'knowledge_recall',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  help: { hint: 'HINT-RUNG', help: 'HELP-RUNG' },
};

const grade = (overrides: Partial<RemoteActivityGrade>): RemoteActivityGrade => ({
  status: 'correct',
  code: null,
  explanation: null,
  feedback: null,
  recorded: true,
  retryable: false,
  recordState: 'recorded',
  provenance: null,
  ...overrides,
});

type GradeRemote = NonNullable<Parameters<typeof ActivityPanel>[0]['gradeRemote']>;

const panel = (gradeRemote: GradeRemote, onRecap?: () => void) =>
  createElement(ActivityPanel, {
    event: { id: learnerAction.id, sceneId: 'scene-1', action: learnerAction },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    gradeRemote,
    ...(onRecap ? { onRecap } : {}),
  });

async function answer(host: HTMLElement, value: string): Promise<void> {
  typeInto(host.querySelector('input')!, value);
  await act(async () => buttonByText(host, 'activity.submit')!.click());
}

const phaseOf = (host: HTMLElement) =>
  host.querySelector('[data-testid="dg5-activity-panel"]')!.getAttribute('data-phase');
const has = (host: HTMLElement, testId: string) =>
  host.querySelector(`[data-testid="${testId}"]`) !== null;

describe('GT-08 contrasting response paths for the same activity', () => {
  // GTP remediation challenge fix 5 (GT-13, D4): a keyed replay carries no AI feedback
  // (`feedback: null`, `feedbackAvailable: false`); the panel says it was shown at submission.
  it('challenge fix 5: a replay without stored feedback says it was shown at submission', async () => {
    const replay = await render(
      panel(
        vi.fn(async () =>
          grade({
            status: 'incorrect',
            code: 'MISMATCH',
            feedback: null,
            feedbackAvailable: false,
          }),
        ),
      ),
    );
    await answer(replay, '7');
    expect(replay.textContent).toContain('quiz.feedbackShownAtSubmission');
    unmountAll();
    window.localStorage.clear();
    for (const extra of [{ feedbackAvailable: true }, {}]) {
      const live = await render(
        panel(vi.fn(async () => grade({ status: 'incorrect', feedback: null, ...extra }))),
      );
      await answer(live, '7');
      expect(live.textContent).not.toContain('quiz.feedbackShownAtSubmission');
      unmountAll();
      window.localStorage.clear();
    }
  });

  it('challenge fix 5: the activity mapper passes feedbackAvailable through, absent stays absent', async () => {
    const input = {
      stageId: 'stage-1',
      sceneId: 'scene-1',
      activityId: 'act-1',
      outcome: 'answered' as const,
      response: '7',
      submissionKey: 'act:act-1:1:k',
    };
    const reply = (body: Record<string, unknown>) =>
      vi.fn(async () => Response.json(body)) as unknown as typeof fetch;
    const base = { activityId: 'act-1', status: 'incorrect', recorded: true, feedback: null };
    expect(
      await recordActivityOutcome(input, reply({ ...base, feedbackAvailable: false })),
    ).toMatchObject({ feedback: null, feedbackAvailable: false });
    expect(
      await recordActivityOutcome(input, reply({ ...base, feedback_available: false })),
    ).toMatchObject({ feedbackAvailable: false });
    expect('feedbackAvailable' in (await recordActivityOutcome(input, reply(base)))!).toBe(false);
  });

  it('correct: independent success, no remediation offered', async () => {
    const host = await render(panel(vi.fn(async () => grade({ status: 'correct' }))));
    await answer(host, '5');
    expect(host.textContent).toContain('activity.feedback.correct');
    expect(host.textContent).toContain('activity.recognition.independentSuccess');
    expect(has(host, 'dg5-activity-help-offer')).toBe(false);
    expect(has(host, 'dg5-activity-not-graded')).toBe(false);
  });

  it('probe (a) incorrect: the server explanation and feedback are shown, then the help rung is offered', async () => {
    const host = await render(
      panel(
        vi.fn(async () =>
          grade({
            status: 'incorrect',
            code: 'MISMATCH',
            explanation: 'SERVER-EXPLANATION',
            feedback: 'SERVER-FEEDBACK',
          }),
        ),
      ),
    );
    await answer(host, '4');
    expect(host.textContent).toContain('activity.feedback.incorrect');
    expect(host.textContent).toContain('SERVER-EXPLANATION');
    expect(host.textContent).toContain('SERVER-FEEDBACK');
    expect(host.textContent).toContain('activity.recognition.notYet');
    const offer = host.querySelector('[data-testid="dg5-activity-help-offer"]')!;
    expect(offer).not.toBeNull();
    expect(host.textContent).not.toContain('HINT-RUNG');
    await act(async () => buttonByText(host, 'activity.helpHint')!.click());
    expect(host.textContent).toContain('HINT-RUNG');
  });

  it('assisted with a hint: assisted success, never independent', async () => {
    const host = await render(panel(vi.fn(async () => grade({ status: 'correct' }))));
    await act(async () => buttonByText(host, 'activity.helpHint')!.click());
    await answer(host, '5');
    expect(host.textContent).toContain('activity.recognition.assistedSuccess');
    expect(host.textContent).not.toContain('activity.recognition.independentSuccess');
  });

  it('help requested from the teacher (an interruption) then correct: assisted, never independent', async () => {
    const gradeRemote = vi.fn(async () => grade({ status: 'correct' }));
    const first = await render(panel(gradeRemote));
    typeInto(first.querySelector('input')!, '5');
    unmountAll(); // the learner asks the teacher; the panel returns with the draft
    const host = await render(panel(gradeRemote));
    await act(async () => buttonByText(host, 'activity.submit')!.click());
    expect(host.textContent).toContain('activity.recognition.assistedSuccess');
    expect(host.textContent).not.toContain('activity.recognition.independentSuccess');
  });

  it('invalid (ambiguous): re-asked with the draft kept, never counted wrong, then a new submission', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      grade({ status: 'invalid', code: 'UNREADABLE' }),
    );
    const host = await render(panel(gradeRemote));
    await answer(host, '5');
    expect(phaseOf(host)).toBe('answering');
    expect((host.querySelector('input') as HTMLInputElement).value).toBe('5');
    expect(host.textContent).toContain('activity.feedback.invalid');
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
    gradeRemote.mockImplementation(async () => grade({ status: 'correct' }));
    await answer(host, '5');
    expect(phaseOf(host)).toBe('evaluated');
    const [firstCall, secondCall] = gradeRemote.mock.calls.map((call) => call[0]);
    expect(secondCall!.submissionKey).not.toBe(firstCall!.submissionKey);
    // Challenge 2, item 5 (b): the re-ask is not an attempt, so the new submission keeps the
    // attempt ordinal (a new random part: a new key all the same).
    expect(secondCall!.submissionKey).toMatch(/^act:act-1:1:/);
  });

  // GTP fix-plan V1.1 C3: a required unit left out is re-asked with its own copy.
  it('invalid (missing unit): re-asked with the add-the-unit copy, never counted wrong', async () => {
    const host = await render(
      panel(vi.fn<GradeRemote>(async () => grade({ status: 'invalid', code: 'MISSING_UNIT' }))),
    );
    await answer(host, '5');
    expect(phaseOf(host)).toBe('answering');
    expect(host.textContent).toContain('activity.feedback.missingUnit');
    expect(host.textContent).not.toContain('activity.feedback.invalid');
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
  });

  it('pending review: not graded yet, never wrong, no remediation', async () => {
    const host = await render(panel(vi.fn(async () => grade({ status: 'pending_review' }))));
    await answer(host, '5');
    expect(has(host, 'dg5-activity-not-graded')).toBe(true);
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
    expect(has(host, 'dg5-activity-help-offer')).toBe(false);
  });

  it('grading unavailable (no answer from the backend): not graded yet, never wrong', async () => {
    const host = await render(panel(vi.fn(async () => null)));
    await answer(host, '5');
    expect(phaseOf(host)).toBe('grading_unavailable');
    expect(has(host, 'dg5-activity-not-graded')).toBe(true);
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
    expect(has(host, 'dg5-activity-help-offer')).toBe(false);
  });

  it('no response (skip): encouragement only, never wrong', async () => {
    const host = await render(panel(vi.fn(async () => grade({ status: 'unanswered' }))));
    await act(async () => buttonByText(host, 'activity.skip')!.click());
    expect(host.textContent).toContain('activity.feedback.skipped');
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
    expect(has(host, 'dg5-activity-help-offer')).toBe(false);
    expect(has(host, 'dg5-activity-not-graded')).toBe(false);
  });

  it('acknowledged: acknowledgement only (no explanation, feedback or remediation)', async () => {
    const host = await render(
      panel(
        vi.fn(async () =>
          grade({ status: 'acknowledged', explanation: 'SERVER-EXPLANATION', feedback: 'F' }),
        ),
      ),
    );
    await answer(host, '5');
    expect(host.textContent).toContain('activity.feedback.acknowledged');
    expect(host.textContent).not.toContain('SERVER-EXPLANATION');
    expect(buttonByText(host, 'activity.showExplanation')).toBeNull();
    expect(has(host, 'dg5-activity-remote-feedback')).toBe(false);
    expect(has(host, 'dg5-activity-help-offer')).toBe(false);
  });

  it('a replay after an incorrect answer that is now correct: error recovery, not first success', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () => grade({ status: 'incorrect' }));
    const onRecap = vi.fn();
    const first = await render(panel(gradeRemote, onRecap));
    await act(async () => buttonByText(first, 'activity.helpHint')!.click());
    await answer(first, '4');
    // Incorrect after a hint: the recap is offered; the learner replays the slide.
    await act(async () => buttonByText(first, 'activity.replaySlide')!.click());
    expect(onRecap).toHaveBeenCalled();
    unmountAll();
    gradeRemote.mockImplementation(async () => grade({ status: 'correct' }));
    const again = await render(panel(gradeRemote, onRecap));
    expect(phaseOf(again)).toBe('answering');
    await answer(again, '5');
    expect(again.textContent).toContain('activity.recognition.errorRecovered');
    expect(again.textContent).not.toContain('activity.recognition.independentSuccess');
  });
});

/** The ledger of the test activity, in the current learner's partition. */
const ledgerNow = () => loadAttemptLedger(activityPartition(), 'stage-1', 'scene-1', 'act-1');

/** An editor/preview delivery (no `gradeRemote`): keyed, graded by today's local rule. */
const localAction: ActivityAction = {
  ...learnerAction,
  inputType: 'free_text',
  key: { kind: 'numeric', value: '5' },
};

const localPanel = (onRecap: () => void) =>
  createElement(ActivityPanel, {
    event: { id: localAction.id, sceneId: 'scene-1', action: localAction },
    stageId: 'stage-1',
    lecturePaused: true,
    onDone: vi.fn(),
    onRecap,
  });

function typeIntoTextarea(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function answerText(host: HTMLElement, value: string): Promise<void> {
  typeIntoTextarea(host.querySelector('textarea')!, value);
  await act(async () => buttonByText(host, 'activity.submit')!.click());
}

describe('GT-08 challenge 2, items 5 (a) and 5 (b)', () => {
  it('5 (a): help opened after a wrong answer counts toward the recap offer', async () => {
    const host = await render(
      panel(
        vi.fn(async () => grade({ status: 'incorrect' })),
        vi.fn(),
      ),
    );
    await answer(host, '4');
    // Incorrect with no help asked: the explanation is offered, not a recap.
    expect(buttonByText(host, 'activity.replaySlide')).toBeNull();
    await act(async () => buttonByText(host, 'activity.helpHint')!.click());
    expect(host.textContent).toContain('HINT-RUNG');
    // The learner asked for help after the wrong answer: two explicit events agree.
    expect(buttonByText(host, 'activity.replaySlide')).not.toBeNull();
  });

  it('5 (b) remote: an invalid reply rolls the attempt back (never wrong, never an attempt)', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () => grade({ status: 'incorrect' }));
    const onRecap = vi.fn();
    const first = await render(panel(gradeRemote, onRecap));
    await act(async () => buttonByText(first, 'activity.helpHint')!.click());
    await answer(first, '4');
    await act(async () => buttonByText(first, 'activity.replaySlide')!.click());
    unmountAll();
    expect(ledgerNow()).toMatchObject({ attempts: 1, lastStatus: 'incorrect' });

    gradeRemote.mockImplementation(async () => grade({ status: 'invalid', code: 'UNREADABLE' }));
    const again = await render(panel(gradeRemote, onRecap));
    await answer(again, '5');
    expect(phaseOf(again)).toBe('answering');
    // The unreadable answer is not an attempt and never overwrites the real last verdict.
    expect(ledgerNow()).toMatchObject({ attempts: 1, lastStatus: 'incorrect' });

    gradeRemote.mockImplementation(async () => grade({ status: 'correct' }));
    await answer(again, '5');
    const keys = gradeRemote.mock.calls.map((call) => call[0].submissionKey);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^act:act-1:1:/);
    expect(keys[1]).toMatch(/^act:act-1:2:/);
    expect(keys[2]).toMatch(/^act:act-1:2:/);
    expect(new Set(keys).size).toBe(3);
    expect(ledgerNow()).toMatchObject({ attempts: 2, lastStatus: 'correct' });
    // The replay recovers the earlier error (the invalid re-ask did not hide it).
    expect(again.textContent).toContain('activity.recognition.errorRecovered');
    expect(again.textContent).not.toContain('activity.recognition.independentSuccess');
  });

  it('5 (b) remote: a second invalid reply for the same key does not roll back twice', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      grade({ status: 'invalid', code: 'UNREADABLE', recorded: false, retryable: true }),
    );
    const host = await render(panel(gradeRemote));
    await answer(host, '5');
    expect(phaseOf(host)).toBe('answering');
    expect(ledgerNow()).toMatchObject({ attempts: 0 });
    // The entry is still pending (unrecorded, retryable): a reconnect retries the same key.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(gradeRemote.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(new Set(gradeRemote.mock.calls.map((call) => call[0].submissionKey)).size).toBe(1);
    expect(ledgerNow()).toMatchObject({ attempts: 0 });
    expect(phaseOf(host)).toBe('answering');
  });

  // GTP fix-plan V1.1 D3: recognition reads RECORDED verdicts only; strategy / connection only
  // from the evidence the recorded reply carries.
  it('D3: a provisional verdict is shown, with no achievement claim', async () => {
    const host = await render(
      panel(
        vi.fn(async () =>
          grade({ status: 'correct', recorded: false, retryable: true, recordState: 'pending' }),
        ),
      ),
    );
    await answer(host, '5');
    expect(host.textContent).toContain('activity.feedback.correct');
    expect(host.textContent).not.toContain('activity.recognition.independentSuccess');
    expect(host.textContent).not.toContain('activity.recognition.');
  });

  it('D3: a recorded reply with strategy evidence is a demonstrated strategy; help still wins', async () => {
    const strategy = vi.fn(async () =>
      grade({ status: 'correct', recognitionEvidence: 'strategy' }),
    );
    const host = await render(panel(strategy));
    await answer(host, '5');
    expect(host.textContent).toContain('activity.recognition.demonstratedStrategy');
    expect(host.textContent).not.toContain('activity.recognition.independentSuccess');
    unmountAll();
    window.localStorage.clear();
    const assisted = await render(panel(strategy));
    await act(async () => buttonByText(assisted, 'activity.helpHint')!.click());
    await answer(assisted, '5');
    expect(assisted.textContent).toContain('activity.recognition.assistedSuccess');
    expect(assisted.textContent).not.toContain('activity.recognition.demonstratedStrategy');
  });

  it('D3: an unrecorded incorrect never makes a later recorded correct an error recovery', async () => {
    const gradeRemote = vi.fn<GradeRemote>(async () =>
      grade({ status: 'incorrect', recorded: false, retryable: false, recordState: 'failed' }),
    );
    const onRecap = vi.fn();
    const first = await render(panel(gradeRemote, onRecap));
    await act(async () => buttonByText(first, 'activity.helpHint')!.click());
    await answer(first, '4');
    await act(async () => buttonByText(first, 'activity.replaySlide')!.click());
    unmountAll();
    gradeRemote.mockImplementation(async () => grade({ status: 'correct' }));
    const again = await render(panel(gradeRemote, onRecap));
    await answer(again, '5');
    expect(again.textContent).not.toContain('activity.recognition.errorRecovered');
    expect(again.textContent).toContain('activity.recognition.independentSuccess');
  });

  it('5 (b) local: an invalid answer is re-asked before it counts as an attempt', async () => {
    const onRecap = vi.fn();
    const first = await render(localPanel(onRecap));
    await act(async () => buttonByText(first, 'activity.helpHint')!.click());
    await answerText(first, '4');
    expect(first.textContent).toContain('activity.feedback.incorrect');
    await act(async () => buttonByText(first, 'activity.replaySlide')!.click());
    unmountAll();
    expect(ledgerNow()).toMatchObject({ attempts: 1, lastStatus: 'incorrect' });

    const again = await render(localPanel(onRecap));
    await answerText(again, 'abc');
    expect(phaseOf(again)).toBe('answering');
    expect((again.querySelector('textarea') as HTMLTextAreaElement).value).toBe('abc');
    expect(again.textContent).toContain('activity.feedback.invalid');
    expect(again.textContent).not.toContain('activity.feedback.incorrect');
    expect(ledgerNow()).toMatchObject({ attempts: 1, lastStatus: 'incorrect' });

    await answerText(again, '5');
    expect(phaseOf(again)).toBe('evaluated');
    expect(ledgerNow()).toMatchObject({
      attempts: 2,
      lastStatus: 'correct',
      priorStatus: 'incorrect',
    });
    // GTP fix-plan V1.1 D3 (changed expectation, labelled): a LOCAL verdict is never recorded,
    // so it makes no achievement claim (was: errorRecovered). The replay facts above still
    // show the invalid answer never counted as an attempt.
    expect(again.textContent).not.toContain('activity.recognition.errorRecovered');
    expect(again.textContent).not.toContain('activity.recognition.independentSuccess');
  });
});
