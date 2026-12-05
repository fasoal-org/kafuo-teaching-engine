// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 B3 (M05, K3): result recovery on the TE web learner.
 * - The browser reads one of its own submissions back by key through the TE route
 *   (`learner-submission-reads`, the cookie grant's scope); 404
 *   `teaching_stage_submission_unknown` is "unknown", anything else "unavailable".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readLearnerSubmission } from '@/lib/playback/attempt-hold';

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('B3 readLearnerSubmission (browser → TE route)', () => {
  it('posts the key, the activity and the bound learner key; reads grade and outcome', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        recordState: 'recorded',
        superseded: false,
        currentSubmissionKey: null,
        grade: null,
        outcome: {
          activityId: 'act-1',
          status: 'correct',
          explanation: 'لأن ٢ + ٣ = ٥',
          recorded: true,
          recordState: 'recorded',
        },
      }),
    ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const result = await readLearnerSubmission(
      {
        stageId: 'stage-1',
        sceneId: 'scene-1',
        submissionKey: 'act:act-1:1:a',
        activityId: 'act-1',
        learnerKey: 'tp:learner-A',
      },
      fetchImpl,
    );
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/teaching-packages/learner-submission-reads');
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toEqual({
      stageId: 'stage-1',
      sceneId: 'scene-1',
      submissionKey: 'act:act-1:1:a',
      activityId: 'act-1',
      learnerKey: 'tp:learner-A',
    });
    expect(result).toEqual({
      kind: 'read',
      read: {
        recordState: 'recorded',
        superseded: false,
        currentSubmissionKey: null,
        grade: null,
        outcome: expect.objectContaining({
          status: 'correct',
          explanation: 'لأن ٢ + ٣ = ٥',
          recorded: true,
        }),
      },
    });
  });

  it('404 submission_unknown is unknown; a fault or another refusal is unavailable', async () => {
    const input = { stageId: 'stage-1', sceneId: 'scene-q', submissionKey: 'sub-q' };
    expect(
      await readLearnerSubmission(
        input,
        vi.fn(async () =>
          Response.json({ error: { code: 'teaching_stage_submission_unknown' } }, { status: 404 }),
        ) as unknown as typeof fetch,
      ),
    ).toEqual({ kind: 'unknown' });
    expect(
      await readLearnerSubmission(
        input,
        vi.fn(async () => Response.json({}, { status: 503 })) as unknown as typeof fetch,
      ),
    ).toEqual({ kind: 'unavailable' });
    expect(
      await readLearnerSubmission(
        input,
        vi.fn(async () =>
          Response.json({ error: { code: 'teaching_session_not_found' } }, { status: 404 }),
        ) as unknown as typeof fetch,
      ),
    ).toEqual({ kind: 'unavailable' });
  });
});
