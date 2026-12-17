import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Queryable } from '@openmaic/storage/document/pg';
import {
  ensureTeachingModelAttemptsSchema,
  insertStartedAttempt,
  recordNarrationRejectionCodes,
  type StartedAttemptInput,
} from '@/lib/persistence/teaching-model-attempts';
import { generateRegisterCompliantActions } from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';

function makeStartedAttempt(id: string): StartedAttemptInput {
  return {
    id,
    tenantId: '1',
    capability: 'package_generation',
    subjectCode: 'CHEMISTRY',
    policyVersion: 'r1-2026-11',
    stage: 'scene-actions',
    providerId: 'google',
    modelId: 'gemini-3-flash',
    modelString: 'google:gemini-3-flash',
    thinkingLabel: 'medium',
    role: 'primary',
    attemptIndex: 1,
    origin: 'openmaic_runtime',
    association: {
      kind: 'generation',
      generationAttemptId: 'tpa-test-w1',
      sceneId: 'scene-1',
    },
    budget: {
      contextWindow: 128_000,
      inputCap: 64_000,
      measuredInputTokens: 1000,
      inputCountSource: 'exact',
      maxOutputTokens: 4000,
    } as never,
    workerId: 'worker-test',
    startedAt: 1_800_000_000,
  };
}

describe('W1 narration rejection codes persistence', () => {
  let db: PGlite;
  let queryable: Queryable;

  beforeEach(async () => {
    db = new PGlite();
    queryable = {
      query: <Row extends Record<string, unknown>>(text: string, params?: unknown[]) =>
        db.query<Row>(text, params),
    };
    await ensureTeachingModelAttemptsSchema(queryable);
  });

  afterEach(async () => {
    await db.close();
  });

  it('writes issue codes on a mocked re-roll and leaves null on a first-try success', async () => {
    const policy = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'CHEMISTRY' });
    expect(policy).not.toBeNull();

    // Case 1: mocked re-roll (first attempt has empty narration -> NARRATION_MISSING, second succeeds)
    const rejectedAttemptId = 'tma-reroll-1';
    const cleanAttemptId = 'tma-reroll-2';
    await insertStartedAttempt(queryable, makeStartedAttempt(rejectedAttemptId));
    await insertStartedAttempt(queryable, makeStartedAttempt(cleanAttemptId));

    let callCount = 0;
    let currentAttemptId = rejectedAttemptId;
    const actions = await generateRegisterCompliantActions(
      async () => {
        callCount += 1;
        if (callCount === 1) {
          currentAttemptId = rejectedAttemptId;
          return [];
        }
        currentAttemptId = cleanAttemptId;
        return [
          {
            type: 'speech',
            text: 'السلام عليكم، درسنا اليوم قصة مادتين ونتعرف فيه على غاز الأوزون.',
          },
        ];
      },
      policy,
      { title: 'قصة مادتين', outlineId: 'o1' },
      {
        outline: { id: 'o1', type: 'slide', title: 'قصة مادتين', order: 1 } as never,
        ctx: { pageIndex: 1, totalPages: 5, allTitles: ['قصة مادتين'] },
      },
      undefined,
      undefined,
      async (codes) => {
        await recordNarrationRejectionCodes(queryable, currentAttemptId, codes);
      },
    );

    expect(callCount).toBe(2);
    expect(actions).toHaveLength(1);

    const rejectedRow = await queryable.query<{ narration_rejection_codes: string[] | null }>(
      `SELECT narration_rejection_codes FROM teaching_model_attempts WHERE id = $1`,
      [rejectedAttemptId],
    );
    expect(rejectedRow.rows[0]?.narration_rejection_codes).toEqual(['NARRATION_MISSING']);

    const cleanRow = await queryable.query<{ narration_rejection_codes: string[] | null }>(
      `SELECT narration_rejection_codes FROM teaching_model_attempts WHERE id = $1`,
      [cleanAttemptId],
    );
    expect(cleanRow.rows[0]?.narration_rejection_codes).toBeNull();
  });

  it('retains the writer diagnosis on its own attempt across subsequent code updates', async () => {
    const id = 'tma-board-1';
    await insertStartedAttempt(queryable, makeStartedAttempt(id));
    const diagnostic = {
      code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
      path: '/program/steps/2/ops/1',
      field: 'x',
      reason: 'Use a finite number',
      subReason: 'NUMBER_NOT_FINITE',
      operation: 'write',
      stage: 'parser',
      attempt: 1,
      mode: 'episode',
      next: 'patch',
    } as const;
    await recordNarrationRejectionCodes(queryable, id, [diagnostic.code], diagnostic);
    await recordNarrationRejectionCodes(queryable, id, ['OTHER_CODE']);
    const result = await queryable.query<{ whiteboard_writer_diagnostic: unknown }>(
      'SELECT whiteboard_writer_diagnostic FROM teaching_model_attempts WHERE id = $1',
      [id],
    );
    expect(result.rows[0]?.whiteboard_writer_diagnostic).toEqual(diagnostic);
  });
  it('persists only sanitized uppercase codes and merges leak-guard codes without storing text', async () => {
    const attemptId = 'tma-leak-1';
    await insertStartedAttempt(queryable, makeStartedAttempt(attemptId));

    await recordNarrationRejectionCodes(queryable, attemptId, [
      'TOPIC_NOT_SIGNALED',
      'raw student text should be ignored',
    ]);
    await recordNarrationRejectionCodes(queryable, attemptId, [
      'GUIDE_ANSWER_LEAK',
      'TOPIC_NOT_SIGNALED',
    ]);

    const row = await queryable.query<{ narration_rejection_codes: string[] | null }>(
      `SELECT narration_rejection_codes FROM teaching_model_attempts WHERE id = $1`,
      [attemptId],
    );
    expect(row.rows[0]?.narration_rejection_codes).toEqual([
      'GUIDE_ANSWER_LEAK',
      'TOPIC_NOT_SIGNALED',
    ]);
  });
});
