// @vitest-environment jsdom
/**
 * GTP V1.1 P5: ActivityPanel recovery after reload / Help / Pi / slide switch when the panel
 * restores directly into `phase: 'evaluated'`, plus K8 misconception handling, bounded
 * WRONG_UNIT / PRECISION / FORM re-entry, open-text strategy recognition, and multi-activity
 * meaningful progress on an attributable objective.
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'ar-SA', setLocale: () => {} }),
}));

import type { ActivityAction } from '@openmaic/dsl';

import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
import { resetStageOwnershipSignals } from '@/lib/classroom/stage-ownership-signal';
import {
  getOrCreateLessonSessionId,
  openActivityPartition,
  recordObjectiveProgress,
} from '@/lib/interaction/activity-storage';
import {
  resetLearnerStageGradingForTests,
  type RemoteActivityGrade,
} from '@/lib/playback/attempt-hold';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const COOKIE = 'teaching_package_learner_key';

beforeEach(() => {
  document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-p5-panel')}; path=/`;
  openActivityPartition();
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetLearnerStageGradingForTests();
  resetStageOwnershipSignals();
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
});

async function render(node: ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  await act(async () => {});
  return host;
}

function unmountAll(): void {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement | null {
  return (
    ([...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as
      | HTMLButtonElement
      | undefined) ?? null
  );
}

const grade = (overrides: Partial<RemoteActivityGrade> = {}): RemoteActivityGrade => ({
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

const choiceAction: ActivityAction = {
  id: 'act-choice-p5',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'أي اختيار يمثل ناتج 6 × 7؟',
  inputType: 'choice',
  options: [
    { label: '36', value: 'A' },
    { label: '42', value: 'B' },
  ],
  evaluation: 'deterministic',
};

const numericAction: ActivityAction = {
  id: 'act-num-p5',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'احسب المسافة بوحدة المتر.',
  inputType: 'numeric',
  evaluation: 'deterministic',
};

const openAction: ActivityAction = {
  id: 'act-open-p5',
  type: 'activity',
  pattern: 'reasoning_challenge',
  prompt: 'اشرح طريقتك لحساب 12 × 15.',
  inputType: 'free_text',
  evaluation: 'graded',
};

describe('P5 ActivityPanel recovery from phase=evaluated (reload / Help / Pi return)', () => {
  it('recovers authored distractor rationale, K8 misconception offer, showExplanation, and recheck target after remount', async () => {
    const readFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          recordState: 'recorded',
          superseded: false,
          currentSubmissionKey: null,
          grade: null,
          outcome: {
            sceneId: 'scene-1',
            activityId: 'act-choice-p5',
            outcome: 'answered',
            status: 'incorrect',
            code: 'CHOICE_MISMATCH',
            evidenceClass: 'formative',
            explanation: '6 × 7 يساوي 42.',
            feedback: null,
            recorded: true,
            attemptId: 'att-1',
            retryable: false,
            rationale: '36 هو ناتج 6 × 6 وليس 6 × 7.',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', readFetch);

    const onDone = vi.fn();
    const onRecap = vi.fn();
    const gradeRemote = vi.fn().mockResolvedValue(
      grade({
        status: 'incorrect',
        code: 'CHOICE_MISMATCH',
        rationale: '36 هو ناتج 6 × 6 وليس 6 × 7.',
        misconceptionSignal: { hypothesisKey: 'hyp:6x6', confidence: 'low' },
      }),
    );

    // 1. Live submission reaches phase='evaluated' (saved to sessionStorage + terminal record).
    const first = await render(
      createElement(ActivityPanel, {
        event: { id: 'act-choice-p5', sceneId: 'scene-1', action: choiceAction },
        stageId: 'stage-1',
        lecturePaused: true,
        recheckId: 'act-choice-p5-recheck',
        onDone,
        onRecap,
        gradeRemote,
      }),
    );
    act(() => buttonByText(first, '36')!.click());
    await act(async () => {
      buttonByText(first, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(first.querySelector('[data-testid="d1-activity-remediation"]')?.textContent).toContain(
      '36 هو ناتج 6 × 6',
    );
    expect(buttonByText(first, 'activity.replaySlide')).not.toBeNull();

    // 2. Unmount (simulating page reload / Help / Pi interrupt / slide switch) while sessionStorage keeps phase='evaluated'.
    unmountAll();

    // 3. Remount: must recover rationale by key, preserve K8 recap offer, showExplanation button, and recheck target!
    const remounted = await render(
      createElement(ActivityPanel, {
        event: { id: 'act-choice-p5', sceneId: 'scene-1', action: choiceAction },
        stageId: 'stage-1',
        lecturePaused: true,
        recheckId: 'act-choice-p5-recheck',
        onDone,
        onRecap,
        gradeRemote,
      }),
    );
    await act(async () => {});
    await act(async () => {});

    expect(readFetch).toHaveBeenCalledTimes(1);
    expect(
      remounted.querySelector('[data-testid="d1-activity-remediation"]')?.textContent,
    ).toContain('36 هو ناتج 6 × 6');
    expect(buttonByText(remounted, 'activity.showExplanation')).not.toBeNull();
    expect(buttonByText(remounted, 'activity.replaySlide')).not.toBeNull();

    act(() => buttonByText(remounted, 'activity.continue')!.click());
    expect(onDone).toHaveBeenCalledWith('act-choice-p5', { recheck: true });
  });

  it('recovers open-text recognitionEvidence (strategy) after remount from phase=evaluated', async () => {
    const readFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          recordState: 'recorded',
          superseded: false,
          currentSubmissionKey: null,
          grade: null,
          outcome: {
            sceneId: 'scene-1',
            activityId: 'act-open-p5',
            outcome: 'answered',
            status: 'correct',
            code: null,
            evidenceClass: 'formative',
            explanation: null,
            feedback: null,
            recorded: true,
            attemptId: 'att-open-1',
            retryable: false,
            recognitionEvidence: 'strategy',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', readFetch);

    const gradeRemote = vi.fn().mockResolvedValue(
      grade({
        status: 'correct',
        feedback: 'أحسنت في استخدام خاصية التوزيع.',
        recognitionEvidence: 'strategy',
      }),
    );

    const first = await render(
      createElement(ActivityPanel, {
        event: { id: 'act-open-p5', sceneId: 'scene-1', action: openAction },
        stageId: 'stage-1',
        lecturePaused: true,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    const input = first.querySelector('textarea, input') as HTMLInputElement | HTMLTextAreaElement;
    typeInto(input, 'جزأت 15 إلى 10 + 5 ثم ضربت 12 في كل منهما وجمعت.');
    await act(async () => {
      buttonByText(first, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(first.textContent).toContain('activity.recognition.demonstratedStrategy');

    // Remount with phase='evaluated' in sessionStorage -> must recover demonstratedStrategy via key read!
    unmountAll();
    const remounted = await render(
      createElement(ActivityPanel, {
        event: { id: 'act-open-p5', sceneId: 'scene-1', action: openAction },
        stageId: 'stage-1',
        lecturePaused: true,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    await act(async () => {});
    await act(async () => {});
    expect(readFetch).toHaveBeenCalledTimes(1);
    expect(remounted.textContent).toContain('activity.recognition.demonstratedStrategy');
  });

  it('bounds WRONG_UNIT re-entry to once and preserves the reenter hint across reload from phase=evaluated', async () => {
    const gradeRemote = vi
      .fn()
      .mockResolvedValueOnce(grade({ status: 'incorrect', code: 'WRONG_UNIT' }))
      .mockResolvedValueOnce(grade({ status: 'incorrect', code: 'WRONG_UNIT' }));

    const first = await render(
      createElement(ActivityPanel, {
        event: { id: 'act-num-p5', sceneId: 'scene-1', action: numericAction },
        stageId: 'stage-1',
        lecturePaused: true,
        recheckId: 'act-num-recheck',
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    typeInto(first.querySelector('input') as HTMLInputElement, '50 cm');
    await act(async () => {
      buttonByText(first, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(first.querySelector('[data-testid="d1-activity-reenter-hint"]')?.textContent).toContain(
      'activity.reenter.unit',
    );

    // Reload from phase='evaluated' -> still offers unit re-entry before the one re-entry is spent.
    unmountAll();
    const reloaded = await render(
      createElement(ActivityPanel, {
        event: { id: 'act-num-p5', sceneId: 'scene-1', action: numericAction },
        stageId: 'stage-1',
        lecturePaused: true,
        recheckId: 'act-num-recheck',
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    expect(
      reloaded.querySelector('[data-testid="d1-activity-reenter-hint"]')?.textContent,
    ).toContain('activity.reenter.unit');

    // Use the single re-entry and submit wrong unit again -> must NOT offer re-entry a second time!
    act(() => buttonByText(reloaded, 'activity.tryAgain')!.click());
    typeInto(reloaded.querySelector('input') as HTMLInputElement, '50 km');
    await act(async () => {
      buttonByText(reloaded, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(reloaded.querySelector('[data-testid="d1-activity-reenter-hint"]')).toBeNull();
  });

  it('recognizes meaningful_progress only within the same session & verified objective (survives reload, resets on fresh session, omits when unattributed)', async () => {
    const gradeRemote = vi.fn().mockResolvedValue(grade({ status: 'correct' }));
    const partition = openActivityPartition();
    const sessionId = getOrCreateLessonSessionId(partition, 'stage-1');

    // Activity 1 on verified objective obj-fractions -> independentSuccess (single activity never meaningful_progress)
    const first = await render(
      createElement(ActivityPanel, {
        event: {
          id: 'act-obj-1',
          sceneId: 'scene-1',
          action: { ...choiceAction, id: 'act-obj-1' },
        },
        stageId: 'stage-1',
        lecturePaused: true,
        objectiveRef: 'obj-fractions',
        lessonSessionId: sessionId,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    act(() => buttonByText(first, '42')!.click());
    await act(async () => {
      buttonByText(first, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(first.textContent).toContain('activity.recognition.independentSuccess');
    expect(first.textContent).not.toContain('activity.recognition.meaningfulProgress');
    unmountAll();

    // Activity 2 (distinct id) on SAME verified objective in SAME session -> meaningfulProgress!
    const second = await render(
      createElement(ActivityPanel, {
        event: {
          id: 'act-obj-2',
          sceneId: 'scene-2',
          action: { ...choiceAction, id: 'act-obj-2' },
        },
        stageId: 'stage-1',
        lecturePaused: true,
        objectiveRef: 'obj-fractions',
        lessonSessionId: sessionId,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    act(() => buttonByText(second, '42')!.click());
    await act(async () => {
      buttonByText(second, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(second.textContent).toContain('activity.recognition.meaningfulProgress');
    unmountAll();

    // Same-session reload of Activity 2 preserves meaningfulProgress!
    const secondReloaded = await render(
      createElement(ActivityPanel, {
        event: {
          id: 'act-obj-2',
          sceneId: 'scene-2',
          action: { ...choiceAction, id: 'act-obj-2' },
        },
        stageId: 'stage-1',
        lecturePaused: true,
        objectiveRef: 'obj-fractions',
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    expect(secondReloaded.textContent).toContain('activity.recognition.meaningfulProgress');
    unmountAll();

    // Fresh session on the SAME browser (sessionStorage cleared while localStorage keeps prior session):
    // first correct answer on obj-fractions MUST get independentSuccess, NEVER meaningfulProgress!
    window.sessionStorage.clear();
    const freshSessionFirst = await render(
      createElement(ActivityPanel, {
        event: {
          id: 'act-obj-fresh',
          sceneId: 'scene-4',
          action: { ...choiceAction, id: 'act-obj-fresh' },
        },
        stageId: 'stage-1',
        lecturePaused: true,
        objectiveRef: 'obj-fractions',
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    act(() => buttonByText(freshSessionFirst, '42')!.click());
    await act(async () => {
      buttonByText(freshSessionFirst, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(freshSessionFirst.textContent).toContain('activity.recognition.independentSuccess');
    expect(freshSessionFirst.textContent).not.toContain('activity.recognition.meaningfulProgress');
    unmountAll();

    // Activity on DIFFERENT verified objective (even if scenes shared a source unit) -> independentSuccess
    recordObjectiveProgress(partition, 'stage-1', sessionId, 'obj-other', 'act-other-only');
    const differentObj = await render(
      createElement(ActivityPanel, {
        event: {
          id: 'act-obj-3',
          sceneId: 'scene-3',
          action: { ...choiceAction, id: 'act-obj-3' },
        },
        stageId: 'stage-1',
        lecturePaused: true,
        objectiveRef: 'obj-geometry',
        lessonSessionId: sessionId,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    act(() => buttonByText(differentObj, '42')!.click());
    await act(async () => {
      buttonByText(differentObj, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(differentObj.textContent).toContain('activity.recognition.independentSuccess');
    expect(differentObj.textContent).not.toContain('activity.recognition.meaningfulProgress');
    unmountAll();

    // Missing / ambiguous objectiveRef (`null`) -> omits meaningfulProgress, keeps ordinary verdict
    const unattributed = await render(
      createElement(ActivityPanel, {
        event: {
          id: 'act-obj-unattr',
          sceneId: 'scene-5',
          action: { ...choiceAction, id: 'act-obj-unattr' },
        },
        stageId: 'stage-1',
        lecturePaused: true,
        objectiveRef: null,
        lessonSessionId: sessionId,
        onDone: vi.fn(),
        gradeRemote,
      }),
    );
    act(() => buttonByText(unattributed, '42')!.click());
    await act(async () => {
      buttonByText(unattributed, 'activity.submit')!.click();
    });
    await act(async () => {});
    expect(unattributed.textContent).toContain('activity.recognition.independentSuccess');
    expect(unattributed.textContent).not.toContain('activity.recognition.meaningfulProgress');
  });
});
