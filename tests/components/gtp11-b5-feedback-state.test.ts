// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 B5 (GT-13, K4): truthful feedback states on the TE web learner.
 * - `feedback_state` (quiz `results[].feedback_state`, activity `feedbackState`) wins over the
 *   old `feedback_available` boolean; an unknown state is `none`, never the boolean.
 * - An old backend (no state) maps the boolean as before: `false` with no feedback text is
 *   `given_not_stored`; feedback text is `shown`; otherwise `none`.
 * - "The feedback was shown when you submitted" appears only for `given_not_stored` (the
 *   feedback was given at the time); `none`, `withheld` and `pending` never claim it, and
 *   `shown` carries the feedback itself.
 * - `explanation_unavailable: true` (a bank question's revision mismatch, or no stored
 *   revision) says the explanation is unavailable, without claiming why; it is
 *   display-only, never persisted.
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
import {
  feedbackStateOf,
  learnerResultsForStorage,
  quizResultsFromLearnerGrade,
  recordActivityOutcome,
  type RemoteActivityGrade,
} from '@/lib/playback/attempt-hold';
import arSA from '@/lib/i18n/locales/ar-SA.json';
import enUS from '@/lib/i18n/locales/en-US.json';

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

describe('B5 feedbackStateOf: the one parser (state wins, old boolean mapped)', () => {
  it('a sent state wins over feedback_available, camelCase and snake_case', () => {
    expect(feedbackStateOf({ feedbackAvailable: false, feedbackState: 'none' }, null)).toBe('none');
    expect(feedbackStateOf({ feedback_available: false, feedback_state: 'withheld' }, null)).toBe(
      'withheld',
    );
    expect(feedbackStateOf({ feedbackState: 'given_not_stored' }, null)).toBe('given_not_stored');
    expect(feedbackStateOf({ feedbackState: 'pending' }, null)).toBe('pending');
    expect(feedbackStateOf({ feedbackState: 'shown' }, 'FEEDBACK')).toBe('shown');
  });

  it('an unknown state is none, never the old boolean', () => {
    expect(feedbackStateOf({ feedbackAvailable: false, feedbackState: 'later_state' }, null)).toBe(
      'none',
    );
  });

  it('an old backend: false without text → given_not_stored; text → shown; else none', () => {
    expect(feedbackStateOf({ feedbackAvailable: false }, null)).toBe('given_not_stored');
    expect(feedbackStateOf({ feedback_available: false }, null)).toBe('given_not_stored');
    expect(feedbackStateOf({ feedbackAvailable: true }, 'FEEDBACK')).toBe('shown');
    expect(feedbackStateOf({}, 'FEEDBACK')).toBe('shown');
    expect(feedbackStateOf({ feedbackAvailable: true }, null)).toBe('none');
    expect(feedbackStateOf({}, null)).toBe('none');
  });
});

describe('B5 quiz mapper: the "shown at submission" copy only for given_not_stored', () => {
  const QUESTIONS = [{ id: 'q1' }];
  const one = (raw: Record<string, unknown>) =>
    quizResultsFromLearnerGrade(QUESTIONS, {
      results: [{ questionId: 'q1', status: 'correct', earned: 1, feedback: null, ...raw }],
    })![0]!;

  it('GT-13: a state of none, withheld or pending never claims the feedback was shown', () => {
    for (const state of ['none', 'withheld', 'pending']) {
      expect(
        one({ feedbackAvailable: false, feedbackState: state }).feedbackShownAtSubmission,
        state,
      ).toBeUndefined();
    }
  });

  it('given_not_stored says it, with or without the old boolean', () => {
    expect(one({ feedbackState: 'given_not_stored' }).feedbackShownAtSubmission).toBe(true);
    expect(one({ feedback_state: 'given_not_stored', feedback_available: false })).toMatchObject({
      feedbackShownAtSubmission: true,
    });
    // An old backend keeps today's mapping.
    expect(one({ feedbackAvailable: false }).feedbackShownAtSubmission).toBe(true);
  });

  it('explanation_unavailable: true is carried for display and never persisted', () => {
    const result = one({ explanation_unavailable: true });
    expect(result.explanationUnavailable).toBe(true);
    expect(one({ explanationUnavailable: true }).explanationUnavailable).toBe(true);
    expect(one({}).explanationUnavailable).toBeUndefined();
    expect(one({ explanation_unavailable: false }).explanationUnavailable).toBeUndefined();
    expect('explanationUnavailable' in learnerResultsForStorage([result])[0]!).toBe(false);
  });
});

describe('B5 activity: the outcome reader and the panel copy', () => {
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

  it('recordActivityOutcome carries feedbackState (camelCase and snake_case); absent stays absent', async () => {
    expect(
      await recordActivityOutcome(input, reply({ ...base, feedbackState: 'none' })),
    ).toMatchObject({ feedbackState: 'none' });
    expect(
      await recordActivityOutcome(input, reply({ ...base, feedback_state: 'withheld' })),
    ).toMatchObject({ feedbackState: 'withheld' });
    expect('feedbackState' in (await recordActivityOutcome(input, reply(base)))!).toBe(false);
  });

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
    status: 'incorrect',
    code: 'MISMATCH',
    explanation: null,
    feedback: null,
    recorded: true,
    retryable: false,
    recordState: 'recorded',
    provenance: null,
    ...overrides,
  });
  async function render(node: ReactElement): Promise<HTMLElement> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(node));
    return host;
  }
  async function answered(remote: RemoteActivityGrade): Promise<HTMLElement> {
    const host = await render(
      createElement(ActivityPanel, {
        event: { id: learnerAction.id, sceneId: 'scene-1', action: learnerAction },
        stageId: 'stage-1',
        lecturePaused: true,
        onDone: vi.fn(),
        gradeRemote: vi.fn(async () => remote),
      }),
    );
    const field = host.querySelector('input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(field, '7');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('activity.submit'),
    )!;
    await act(async () => submit.click());
    return host;
  }

  it('GT-13: feedbackState none / withheld / pending never says the feedback was shown', async () => {
    for (const feedbackState of ['none', 'withheld', 'pending'] as const) {
      const host = await answered(grade({ feedbackAvailable: false, feedbackState }));
      expect(host.textContent, feedbackState).not.toContain('quiz.feedbackShownAtSubmission');
      unmountAll();
      window.localStorage.clear();
    }
  });

  it('given_not_stored says it (with no old boolean)', async () => {
    const host = await answered(grade({ feedbackState: 'given_not_stored' }));
    expect(host.textContent).toContain('quiz.feedbackShownAtSubmission');
  });
});

describe('B5 copy: ar-SA and en-US carry every key the B5 UI reads', () => {
  const KEYS = ['quiz.explanationUnavailable', 'quiz.feedbackShownAtSubmission'];
  const get = (tree: unknown, key: string): unknown =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);
  it.each([
    ['en-US', enUS],
    ['ar-SA', arSA],
  ])('%s', (_locale, tree) => {
    for (const key of KEYS) {
      expect(typeof get(tree, key), key).toBe('string');
      expect((get(tree, key) as string).trim(), key).not.toBe('');
    }
  });
});
