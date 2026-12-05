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
    expect(secondCall!.submissionKey).toMatch(/^act:act-1:2:/);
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
