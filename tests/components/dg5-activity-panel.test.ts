// @vitest-environment jsdom

/**
 * GTP DG5 UI smoke (WP4-T2, WP2, WP1-T3): the activity panel and the pause panel render.
 * - A numeric activity accepts Arabic-Indic digits, submits and shows its feedback with
 *   the formative note.
 * - A timed activity expires with no answer.
 * - A reload restores the draft.
 * - The pause panel continues.
 * Written with `createElement` because the vitest include covers `*.test.ts` only.
 */
import { act, createElement, useEffect, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { AuthoredPausePanel } from '@/components/scene-renderers/authored-pause-panel';
import { HeldScenePanel } from '@/components/scene-renderers/held-scene-panel';
import { useAttemptRelease } from '@/lib/playback/use-attempt-release';
import { useStageStore } from '@/lib/store';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  window.localStorage.clear();
  vi.useRealTimers();
});

function render(node: ReactElement): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!button) throw new Error(`no button ${text}`);
  return button as HTMLButtonElement;
}

const numeric = (overrides: Partial<ActivityAction> = {}): ActivityAction => ({
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5' },
  ...overrides,
});

const panel = (action: ActivityAction, onDone = vi.fn()) =>
  createElement(ActivityPanel, {
    event: { id: action.id, sceneId: 'scene-1', action },
    stageId: 'stage-1',
    lecturePaused: false,
    onDone,
  });

describe('DG5 activity panel', () => {
  it('a numeric answer in Arabic digits is evaluated and feedback names its evidence class', () => {
    const onDone = vi.fn();
    const host = render(panel(numeric(), onDone));
    typeInto(host.querySelector('input')!, '٥');
    act(() => buttonByText(host, 'activity.submit').click());
    const feedback = host.querySelector('[data-testid="dg5-activity-feedback"]')!;
    expect(feedback.textContent).toContain('activity.feedback.correct');
    // GTP fix-plan V1.1 D3 (changed expectation, labelled): a local verdict is not recorded,
    // and an understanding check's pattern is no evidence: no recognition line (was:
    // `activity.recognition.understood`).
    expect(feedback.textContent).not.toContain('activity.recognition.');
    expect(feedback.textContent).toContain('activity.evidence.formative');
    act(() => buttonByText(host, 'activity.continue').click());
    expect(onDone).toHaveBeenCalledWith('act-1');
  });

  it('an unreadable number cannot be submitted', () => {
    const host = render(panel(numeric()));
    typeInto(host.querySelector('input')!, '3,5');
    expect(buttonByText(host, 'activity.submit').disabled).toBe(true);
    expect(host.textContent).toContain('quiz.ambiguousNumber');
  });

  it('freezes the native draft and its remaining deadline across a long cover', () => {
    vi.useFakeTimers();
    const action = numeric({ timer: { durationMs: 45000 } });
    const onDone = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const view = createRoot(host);
    roots.push(view);
    const present = (lecturePaused: boolean) => {
      act(() =>
        view.render(
          createElement(ActivityPanel, {
            event: { id: action.id, sceneId: 'board', action },
            stageId: 's',
            nativeQuestion: true,
            lecturePaused,
            onDone,
          }),
        ),
      );
      act(() => vi.advanceTimersByTime(0));
    };
    present(false);
    typeInto(host.querySelector('input')!, '4');
    act(() => vi.advanceTimersByTime(42000));
    present(true);
    act(() => vi.advanceTimersByTime(60000));
    expect(host.querySelector('input')?.value).toBe('4');
    present(false);
    act(() => vi.advanceTimersByTime(2000));
    expect(host.querySelector('input')?.value).toBe('4');
    act(() => vi.advanceTimersByTime(2000));
    expect(host.textContent).toContain('activity.feedback.timedOut');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('a timed activity expires with no answer (never wrong)', () => {
    vi.useFakeTimers();
    const host = render(panel(numeric({ timer: { durationMs: 1000 } })));
    typeInto(host.querySelector('input')!, '4');
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const root = host.querySelector('[data-testid="dg5-activity-panel"]')!;
    expect(root.getAttribute('data-phase')).toBe('timed_out');
    expect(host.textContent).toContain('activity.feedback.timedOut');
    expect(host.textContent).not.toContain('activity.feedback.incorrect');
  });

  it('keeps the native solution locked on expiry and lets the learner retry', () => {
    vi.useFakeTimers();
    const action = numeric({ timer: { durationMs: 1000, extensionMs: 1000, maxExtensions: 1 } });
    const onDone = vi.fn();
    const host = render(
      createElement(ActivityPanel, {
        event: { id: action.id, sceneId: 'board', action },
        stageId: 's',
        nativeQuestion: true,
        lecturePaused: false,
        onDone,
      }),
    );
    expect(host.textContent).not.toContain('activity.skip');
    act(() => buttonByText(host, 'activity.moreTime').click());
    act(() => vi.advanceTimersByTime(1500));
    expect(host.textContent).toContain('activity.submit');
    act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).not.toContain('activity.continue');
    act(() => buttonByText(host, 'activity.tryAgain').click());
    expect(host.textContent).toContain('activity.submit');
    expect(onDone).not.toHaveBeenCalled();
  });

  it.each(['dismiss', 'accept'])(
    'offers help only after extra time and recorded error (%s)',
    async (choice) => {
      const action = numeric({
        key: undefined,
        timer: { durationMs: 60000, extensionMs: 20000, maxExtensions: 1 },
        help: { hint: 'FIRST-HINT', help: 'SECOND-HINT' },
      });
      const gradeRemote = vi.fn().mockResolvedValue({
        recorded: true,
        status: 'incorrect',
        recordState: 'recorded',
        feedback: null,
      });
      const onDone = vi.fn();
      const host = render(
        createElement(ActivityPanel, {
          event: { id: action.id, sceneId: 'board', action },
          stageId: 's',
          nativeQuestion: true,
          lecturePaused: false,
          onDone,
          gradeRemote,
        }),
      );
      act(() => buttonByText(host, 'activity.moreTime').click());
      expect(host.textContent).not.toContain('whiteboard.helpOffer.extraTime');
      typeInto(host.querySelector('input')!, '4');
      await act(async () => buttonByText(host, 'activity.submit').click());
      expect(host.textContent).toContain('whiteboard.helpOffer.extraTime');
      expect(host.textContent).not.toContain('FIRST-HINT');
      act(() =>
        buttonByText(
          host,
          choice === 'dismiss' ? 'whiteboard.helpOffer.dismiss' : 'activity.helpHint',
        ).click(),
      );
      expect(host.textContent).not.toContain('whiteboard.helpOffer.extraTime');
      expect(host.textContent?.includes('FIRST-HINT')).toBe(choice === 'accept');
      expect(host.textContent).not.toContain('SECOND-HINT');
      expect(onDone).not.toHaveBeenCalled();
      expect(gradeRemote).toHaveBeenCalledTimes(1);
    },
  );

  it('a reload restores the draft', () => {
    const first = render(panel(numeric()));
    typeInto(first.querySelector('input')!, '٧');
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    const again = render(panel(numeric()));
    expect((again.querySelector('input') as HTMLInputElement).value).toBe('٧');
  });

  // GTP DG5 T5 (d-6): a TE web learner's outcome is graded and recorded by the backend.
  it('gradeRemote: an answer goes to the backend; its verdict and feedback are shown', async () => {
    const gradeRemote = vi.fn(async () => ({
      status: 'incorrect',
      code: 'MISMATCH',
      explanation: null,
      feedback: 'REMOTE-FEEDBACK',
      recorded: true,
      retryable: false,
      recordState: 'recorded',
      provenance: null,
    }));
    const learnerAction = numeric({ key: undefined });
    const host = render(
      createElement(ActivityPanel, {
        event: { id: learnerAction.id, sceneId: 'scene-1', action: learnerAction },
        stageId: 'stage-1',
        lecturePaused: false,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    typeInto(host.querySelector('input')!, '4');
    await act(async () => {
      buttonByText(host, 'activity.submit').click();
    });
    // GT-06 (D1): the post also carries its stable submission key.
    expect(gradeRemote).toHaveBeenCalledWith({
      activityId: 'act-1',
      outcome: 'answered',
      response: '4',
      submissionKey: expect.stringMatching(/^act:act-1:1:/),
    });
    const feedback = host.querySelector('[data-testid="dg5-activity-feedback"]')!;
    expect(feedback.textContent).toContain('activity.feedback.incorrect');
    expect(feedback.textContent).toContain('REMOTE-FEEDBACK');
  });

  it('offers a hint and a new submission key, then shows the verified second award', async () => {
    const gradeRemote = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'incorrect',
        recorded: true,
        recordState: 'recorded',
        feedback: 'SOLUTION',
        reward: { total: 0, earned: 0, bonus: 0, retry: true },
      })
      .mockResolvedValueOnce({
        status: 'correct',
        recorded: true,
        recordState: 'recorded',
        reward: { total: 5, earned: 5, bonus: 0, retry: false },
      });
    const action = numeric({ key: undefined });
    const host = render(
      createElement(ActivityPanel, {
        event: { id: action.id, sceneId: 'scene-1', action },
        stageId: 'stage-1',
        lecturePaused: false,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    typeInto(host.querySelector('input')!, '4');
    await act(async () => buttonByText(host, 'activity.submit').click());
    expect(host.textContent).not.toContain('SOLUTION');
    expect(host.querySelector('[data-testid="d1-activity-reenter-hint"]')).toBeTruthy();
    await act(async () => buttonByText(host, 'activity.tryAgain').click());
    typeInto(host.querySelector('input')!, '5');
    await act(async () => buttonByText(host, 'activity.submit').click());
    expect(gradeRemote.mock.calls[0][0].submissionKey).not.toBe(
      gradeRemote.mock.calls[1][0].submissionKey,
    );
    expect(host.textContent).toContain('+5 XP');
  });

  it.each(['follow', 'manual', 'hidden', 'feedback', 'disabled'])(
    'native reward continuation %s',
    async (mode) => {
      vi.useFakeTimers();
      const action = numeric({ key: undefined });
      const onDone = vi.fn();
      const host = render(
        createElement(ActivityPanel, {
          event: { id: action.id, sceneId: 'scene-1', action },
          stageId: 'stage-1',
          lecturePaused: false,
          nativeQuestion: true,
          autoContinueReward: mode !== 'disabled',
          onDone,
          gradeRemote: vi.fn().mockResolvedValue({
            recorded: true,
            recordState: 'recorded',
            status: 'correct',
            reward: { total: 5, earned: 5, bonus: 0, retry: false },
            feedback: mode === 'feedback' ? 'Read this' : null,
          }),
        }),
      );
      typeInto(host.querySelector('input')!, '5');
      await act(async () => buttonByText(host, 'activity.submit').click());
      act(() => vi.advanceTimersByTime(2999));
      expect(onDone).not.toHaveBeenCalled();
      if (mode === 'hidden') document.dispatchEvent(new Event('visibilitychange'));
      if (mode === 'manual') act(() => buttonByText(host, 'activity.continue').click());
      act(() => vi.advanceTimersByTime(3001));
      expect(onDone).toHaveBeenCalledTimes(mode === 'manual' || mode === 'follow' ? 1 : 0);
    },
  );

  it('gradeRemote: a failure falls back to today’s rule (no key: grading unavailable, never a guess)', async () => {
    const gradeRemote = vi.fn(async () => null);
    const learnerAction = numeric({ key: undefined });
    const host = render(
      createElement(ActivityPanel, {
        event: { id: learnerAction.id, sceneId: 'scene-1', action: learnerAction },
        stageId: 'stage-1',
        lecturePaused: false,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    typeInto(host.querySelector('input')!, '5');
    await act(async () => {
      buttonByText(host, 'activity.submit').click();
    });
    const root = host.querySelector('[data-testid="dg5-activity-panel"]')!;
    expect(root.getAttribute('data-phase')).toBe('grading_unavailable');
  });

  it('gradeRemote: a skip is posted once, with no response', async () => {
    const gradeRemote = vi.fn(async () => null);
    const host = render(
      createElement(ActivityPanel, {
        event: { id: 'act-1', sceneId: 'scene-1', action: numeric() },
        stageId: 'stage-1',
        lecturePaused: false,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    await act(async () => {
      buttonByText(host, 'activity.skip').click();
    });
    expect(gradeRemote).toHaveBeenCalledTimes(1);
    expect(gradeRemote).toHaveBeenCalledWith({
      activityId: 'act-1',
      outcome: 'skipped',
      submissionKey: expect.stringMatching(/^act:act-1:1:/),
    });
  });

  it('the held-scene panel: "show solution" only where allowed; an exercise asks for the quiz', async () => {
    const onShowSolution = vi.fn(async () => ({
      ok: false as const,
      reason: 'requires_attempt' as const,
    }));
    const check = render(
      createElement(HeldScenePanel, {
        held: {
          state: 'held',
          activityId: 'one_slide_check:scene-1',
          activityClass: 'one_slide_check',
          itemsCard: 'ITEMS-CARD',
          releaseEvents: ['show_solution'],
        },
        pending: false,
        onShowSolution,
      }),
    );
    expect(check.textContent).toContain('ITEMS-CARD');
    await act(async () => {
      buttonByText(check, 'activity.held.showSolution').click();
    });
    expect(onShowSolution).toHaveBeenCalledTimes(1);
    expect(check.textContent).toContain('activity.held.requiresAttempt');
    const exercise = render(
      createElement(HeldScenePanel, {
        held: {
          state: 'held',
          activityId: 'exercise_solution:scene-2',
          activityClass: 'exercise_solution',
          itemsCard: null,
          releaseEvents: ['verified_attempt'],
        },
        pending: false,
        onShowSolution,
      }),
    );
    expect(exercise.textContent).toContain('activity.held.answerQuizFirst');
    expect(exercise.textContent).not.toContain('activity.held.showSolution');
  });

  it('GTP fix-plan V1.1 B-review Major 1: an in-slide class never says "answer the quiz first"', () => {
    const onShowSolution = vi.fn();
    const independent = render(
      createElement(HeldScenePanel, {
        held: {
          state: 'held',
          activityId: 'independent_attempt:scene-3',
          activityClass: 'independent_attempt',
          itemsCard: 'ITEMS-CARD',
          releaseEvents: ['verified_attempt'],
        },
        pending: false,
        onShowSolution,
      }),
    );
    expect(independent.textContent).not.toContain('activity.held.answerQuizFirst');
    expect(independent.textContent).not.toContain('activity.held.showSolution');
    // No promise of an attempt path: the solution is simply not open yet.
    expect(independent.textContent).toContain('activity.held.solutionLocked');
  });

  it('use-attempt-release: every entry into a held scene re-reads it; a released one is swapped in', async () => {
    const marker = {
      state: 'held',
      activityId: 'exercise_solution:scene-held',
      activityClass: 'exercise_solution',
      itemsCard: null,
      releaseEvents: ['verified_attempt'],
    };
    const heldScene = {
      id: 'scene-held',
      stageId: 'stage-1',
      type: 'slide',
      title: 'Held',
      order: 1,
      content: { type: 'slide', canvas: { elements: [] } },
      actions: [],
      attemptBoundary: marker,
    };
    const otherScene = { ...heldScene, id: 'scene-other', attemptBoundary: undefined };
    const fetchMock = vi.fn(async () => Response.json(heldScene));
    vi.stubGlobal('fetch', fetchMock);
    const Probe = ({ scene }: { scene: unknown }) => {
      useAttemptRelease('stage-1', scene as never, true);
      return null;
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(createElement(Probe, { scene: heldScene })));
    await act(async () => root.render(createElement(Probe, { scene: heldScene })));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => root.render(createElement(Probe, { scene: otherScene })));
    await act(async () => root.render(createElement(Probe, { scene: heldScene })));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Released: the scene is swapped into the store, normalized, without a held marker.
    useStageStore.setState({ scenes: [heldScene as never] });
    const released = { ...heldScene, attemptBoundary: undefined, actions: [{ id: 'sol' }] };
    fetchMock.mockImplementation(async () => Response.json(released));
    await act(async () => root.render(createElement(Probe, { scene: otherScene })));
    await act(async () => root.render(createElement(Probe, { scene: heldScene })));
    const swapped = useStageStore.getState().scenes[0] as unknown as Record<string, unknown>;
    expect(swapped.attemptBoundary).toBeUndefined();
    expect(swapped.actions).toEqual([{ id: 'sol' }]);
    // A viewer that is not a learner delivery never asks.
    fetchMock.mockClear();
    const Off = () => {
      useAttemptRelease('stage-1', heldScene as never, false);
      return null;
    };
    await act(async () => root.render(createElement(Off)));
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  // GTP fix-plan V1.1 C1 lead ruling (6 Dec): after a RECORDED verified attempt (an answered
  // outcome graded correct / incorrect / partial, the backend's K5 proof) in the held scene,
  // the player re-reads it at once, so the released solution appears without leaving it.
  it('use-attempt-release: a recorded verified attempt in the held scene re-reads it at once', async () => {
    const marker = {
      state: 'held',
      activityId: 'independent_attempt:scene-held',
      activityClass: 'independent_attempt',
      itemsCard: null,
      releaseEvents: ['verified_attempt'],
    };
    const heldScene = {
      id: 'scene-held',
      stageId: 'stage-1',
      type: 'slide',
      title: 'Held',
      order: 1,
      content: { type: 'slide', canvas: { elements: [] } },
      actions: [],
      attemptBoundary: marker,
    };
    const released = { ...heldScene, attemptBoundary: undefined, actions: [{ id: 'sol' }] };
    const fetchMock = vi.fn(async () => Response.json(heldScene));
    vi.stubGlobal('fetch', fetchMock);
    const captured: { current: ReturnType<typeof useAttemptRelease> | null } = { current: null };
    const Probe = () => {
      const release = useAttemptRelease('stage-1', heldScene as never, true);
      useEffect(() => {
        captured.current = release;
      });
      return null;
    };
    const state = () => captured.current!;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(createElement(Probe)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const grade = (status: string | null, recorded: boolean) => ({
      status,
      code: null,
      explanation: null,
      feedback: null,
      recorded,
      retryable: false,
      recordState: recorded ? 'recorded' : 'pending',
      provenance: null,
    });
    // Not a verified attempt: unrecorded, invalid, acknowledged, another scene → no re-read.
    await act(async () => state().afterOutcome('scene-held', grade('correct', false)));
    await act(async () => state().afterOutcome('scene-held', grade('invalid', true)));
    await act(async () => state().afterOutcome('scene-held', grade('acknowledged', true)));
    await act(async () => state().afterOutcome('scene-held', null));
    await act(async () => state().afterOutcome('scene-other', grade('correct', true)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A recorded wrong answer is a verified attempt too (attempt before reveal).
    useStageStore.setState({ scenes: [heldScene as never] });
    fetchMock.mockImplementation(async () => Response.json(released));
    await act(async () => state().afterOutcome('scene-held', grade('incorrect', true)));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const swapped = useStageStore.getState().scenes[0] as unknown as Record<string, unknown>;
    expect(swapped.attemptBoundary).toBeUndefined();
    expect(swapped.actions).toEqual([{ id: 'sol' }]);
    vi.unstubAllGlobals();
  });

  it('the pause panel shows its purpose and continues', () => {
    const onContinue = vi.fn();
    const host = render(
      createElement(AuthoredPausePanel, {
        pause: { id: 'p1', sceneId: 'scene-1', purpose: 'thinking', resume: 'learner' },
        onContinue,
      }),
    );
    expect(host.textContent).toContain('activity.pause.thinking');
    act(() => buttonByText(host, 'activity.continue').click());
    expect(onContinue).toHaveBeenCalled();
  });
});

// GTP fix-plan V1.1 C1-refusal (lead ruling 3): an optional activity the gate kept as ungraded
// practice is labelled for the learner; every other activity shows no label.
describe('C1-refusal: the ungraded-practice label', () => {
  it('shows «practice, not counted» only on a practice-marked activity', () => {
    const marked = render(
      panel(
        numeric({
          evaluation: 'ack',
          key: undefined,
          practice: 'ungraded',
        } as Partial<ActivityAction>),
      ),
    );
    expect(marked.querySelector('[data-testid="activity-ungraded-practice"]')).not.toBeNull();
    const plain = render(panel(numeric()));
    expect(plain.querySelector('[data-testid="activity-ungraded-practice"]')).toBeNull();
  });
});
