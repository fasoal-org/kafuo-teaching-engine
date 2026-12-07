// @vitest-environment jsdom
/**
 * GTP V1.1 P5: Adaptive teaching (K8 misconception integration through `gradeLearnerActivity`,
 * durable armed recheck) and evidence-backed recognition (meaningful progress scoped to the
 * same verified learning objective and explicit lesson session).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActivityAction } from '@openmaic/dsl';

import {
  adaptAfterActivity,
  decideAfterActivity,
  parseMisconceptionSignal,
} from '@/lib/interaction/adaptation';
import {
  attributableObjectiveRefOf,
  clearArmedRecheck,
  getOrCreateLessonSessionId,
  hasMeaningfulObjectiveProgress,
  loadActivityTerminal,
  loadArmedRecheck,
  openActivityPartition,
  recordObjectiveProgress,
  saveActivityTerminal,
  saveArmedRecheck,
  startNewLessonSession,
  type PendingActivityOutcome,
} from '@/lib/interaction/activity-storage';
import { recognitionFor } from '@/lib/interaction/feedback';
import {
  recordActivityOutcome,
  resetLearnerStageGradingForTests,
} from '@/lib/playback/attempt-hold';
import type { BindableBankQuestion } from '@/lib/server/teaching-package/activity-key-authority';
import * as ownerDocs from '@/lib/server/agent-runtime/owner-scoped-documents';
import * as tpPersist from '@/lib/persistence/teaching-package';
import * as releaseHold from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  gradeActivityInScenes,
  gradeLearnerActivity,
} from '@/lib/server/teaching-package/learner-activity';
import { KafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';

const COOKIE = 'teaching_package_learner_key';

beforeEach(() => {
  document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-P5-A')}; path=/`;
});

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetLearnerStageGradingForTests();
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
});

describe('P5 K8 misconception signal end-to-end TE pipeline', () => {
  const bankItem: BindableBankQuestion = {
    questionId: 404,
    rowVersion: 3,
    prompt: 'ما ناتج 6 × 7؟',
    kind: 'choice',
    answer: { type: 'choice', value: 'B' },
    options: [
      { letter: 'A', label: '36', isCorrect: false },
      { letter: 'B', label: '42', isCorrect: true },
    ],
  };

  const bankChoice: ActivityAction = {
    id: 'act-bank-1',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'ما ناتج 6 × 7؟',
    inputType: 'choice',
    evaluation: 'deterministic',
    options: [
      { label: '36', value: 'A', rationale: '36 هو ناتج 6 × 6.' },
      { label: '42', value: 'B' },
    ],
    key: { kind: 'choice', values: ['B'] },
    authority: { source: 'bank', questionId: 404, rowVersion: 3 },
  } as ActivityAction;

  it('gradeActivityInScenes returns verified bank authority and omits it when unverified (verifier control)', () => {
    const scenes = [{ id: 'scene-1', type: 'slide', actions: [bankChoice] }];
    const verified = gradeActivityInScenes(
      scenes as never,
      'scene-1',
      'act-bank-1',
      'A',
      true,
      {},
      { bankItems: [bankItem] },
    );
    expect(verified.result.status).toBe('incorrect');
    expect(verified.authority).toEqual({ source: 'bank', questionId: 404, rowVersion: 3 });

    const unverified = gradeActivityInScenes(
      scenes as never,
      'scene-1',
      'act-bank-1',
      'A',
      true,
      {},
      {},
    );
    expect(unverified.result.status).toBe('not_gradable');
    expect(unverified).not.toHaveProperty('authority');
  });

  it('gradeLearnerActivity loads trusted pinned bank evidence, returns verified bank authority, and fails closed on stale/missing evidence', async () => {
    vi.spyOn(tpPersist, 'readVersion').mockResolvedValue({
      id: 'tpv-bank-1',
      tenantId: '7',
      status: 'approved',
      currentStageId: 'stage-bank-1',
      teachingModel: { key: 'g5', version: 'v16' },
    } as never);
    vi.spyOn(ownerDocs, 'getOwnerScopedDocumentStore').mockResolvedValue({
      loadDocument: vi.fn().mockResolvedValue({
        stage: { id: 'stage-bank-1', language: 'ar', subjectCode: 'MATH' },
        scenes: [{ id: 'scene-bank-1', type: 'slide', actions: [bankChoice] }],
        outline: { outlines: [] },
      }),
    } as never);
    vi.spyOn(releaseHold, 'readStageReleaseContext').mockResolvedValue({
      detector: {},
      subjectCode: 'MATH',
      unitTexts: new Map(),
      guideAnswers: {},
      guideSource: null,
    } as never);

    // 1. Exact trusted evidence -> grades wrong choice and returns verified bank authority for K8.
    const bankEvidence = vi.fn().mockResolvedValue(bankItem);
    const graded = await gradeLearnerActivity(
      {} as never,
      {
        versionId: 'tpv-bank-1',
        tenantId: '7',
        sceneId: 'scene-bank-1',
        activityId: 'act-bank-1',
        response: 'A',
        reveal: true,
      },
      { releases: null, bankEvidence },
    );
    expect(bankEvidence).toHaveBeenCalledWith({
      tenantId: '7',
      questionId: 404,
      rowVersion: 3,
    });
    expect(graded.status).toBe('incorrect');
    expect(graded.authority).toEqual({ source: 'bank', questionId: 404, rowVersion: 3 });
    expect(graded.rationale).toBe('36 هو ناتج 6 × 6.');

    // 2. Stale rowVersion returned by evidence loader -> fails closed (`not_gradable`, no authority).
    const stale = await gradeLearnerActivity(
      {} as never,
      {
        versionId: 'tpv-bank-1',
        tenantId: '7',
        sceneId: 'scene-bank-1',
        activityId: 'act-bank-1',
        response: 'A',
        reveal: true,
      },
      { releases: null, bankEvidence: vi.fn().mockResolvedValue({ ...bankItem, rowVersion: 2 }) },
    );
    expect(stale.status).toBe('not_gradable');
    expect(stale.code).toBe('KEY_INVALID');
    expect(stale).not.toHaveProperty('authority');
    expect(stale).not.toHaveProperty('rationale');

    // 3. Missing evidence (`null`) -> fails closed (`not_gradable`, no authority).
    const missing = await gradeLearnerActivity(
      {} as never,
      {
        versionId: 'tpv-bank-1',
        tenantId: '7',
        sceneId: 'scene-bank-1',
        activityId: 'act-bank-1',
        response: 'A',
        reveal: true,
      },
      { releases: null, bankEvidence: vi.fn().mockResolvedValue(null) },
    );
    expect(missing.status).toBe('not_gradable');
    expect(missing).not.toHaveProperty('authority');
  });

  it('KafuoIntegrationClient.bankActivityEvidence signs POST /bank-activity-evidence and fails closed on mismatch', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ item: bankItem }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ item: { ...bankItem, rowVersion: 99 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new KafuoIntegrationClient({
      baseUrl: 'https://backend.invalid',
      keyId: 'k1',
      secret: 's1',
      timeoutMs: 2_000,
    });
    const exact = await client.bankActivityEvidence({
      tenantId: '7',
      questionId: 404,
      rowVersion: 3,
    });
    expect(exact).toEqual(bankItem);

    const mismatched = await client.bankActivityEvidence({
      tenantId: '7',
      questionId: 404,
      rowVersion: 3,
    });
    expect(mismatched).toBeNull();
  });

  it('KafuoIntegrationClient and attempt-hold preserve approved K8 payload only (digest key + low confidence)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          sceneId: 'scene-1',
          activityId: 'act-bank-1',
          outcome: 'answered',
          status: 'incorrect',
          code: 'CHOICE_MISMATCH',
          evidenceClass: 'formative',
          explanation: null,
          feedback: null,
          recorded: true,
          attemptId: 'att-1',
          retryable: false,
          recordState: 'recorded',
          misconceptionSignal: {
            hypothesisKey: 'hyp:abc12345',
            confidence: 'low',
            label: 'SHOULD_BE_STRIPPED',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new KafuoIntegrationClient({
      baseUrl: 'https://backend.invalid',
      keyId: 'k1',
      secret: 's1',
      timeoutMs: 2_000,
    });
    const serverReply = await client.recordActivityOutcome({
      tenantId: '7',
      learningItemId: 'item-1',
      studentRef: 'stu-1',
      teachingPackageVersionId: 'tpv-1',
      sceneId: 'scene-1',
      activityId: 'act-bank-1',
      outcome: 'answered',
      response: 'A',
      submissionKey: 'sub-k8-1',
    });
    expect(serverReply.misconceptionSignal).toEqual({
      hypothesisKey: 'hyp:abc12345',
      confidence: 'low',
    });
    expect(serverReply.misconceptionSignal).not.toHaveProperty('label');

    // Non-low confidence bands are rejected (approved K8 contract is low-confidence band only).
    expect(
      parseMisconceptionSignal({ hypothesisKey: 'hyp:abc12345', confidence: 'medium' }),
    ).toBeNull();
    expect(
      parseMisconceptionSignal({ hypothesisKey: 'hyp:abc12345', confidence: 'high' }),
    ).toBeNull();

    // Browser client (`recordActivityOutcome`) preserves snake_case low-confidence signal.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'incorrect',
          code: 'CHOICE_MISMATCH',
          explanation: null,
          feedback: null,
          recorded: true,
          retryable: false,
          recordState: 'recorded',
          provenance: null,
          misconception_signal: {
            hypothesis_key: 'hyp:snake9999',
            confidence: 'low',
            explanation: 'NEVER_KEEP',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const browserReply = await recordActivityOutcome({
      stageId: 'stage-1',
      sceneId: 'scene-1',
      activityId: 'act-bank-1',
      outcome: 'answered',
      response: 'A',
      submissionKey: 'sub-k8-2',
      learnerKey: 'tp:learner-P5-A',
    });
    expect(browserReply?.misconceptionSignal).toEqual({
      hypothesisKey: 'hyp:snake9999',
      confidence: 'low',
    });
  });

  it('decideAfterActivity and adaptAfterActivity act on misconceptionSignal without looping or misreading neutral states', () => {
    const signal = { hypothesisKey: 'hyp:dist-7x6', confidence: 'low' as const };

    expect(
      decideAfterActivity({
        outcome: 'answered',
        status: 'incorrect',
        recorded: true,
        inputType: 'choice',
        code: 'CHOICE_MISMATCH',
        rationale: '36 هو ناتج 6 × 6.',
        recheckId: 'act-recheck',
        misconceptionSignal: signal,
      }),
    ).toEqual({
      kind: 'remediate',
      rationale: '36 هو ناتج 6 × 6.',
      target: 'act-recheck',
      misconceptionDetected: true,
    });

    expect(
      decideAfterActivity({
        outcome: 'answered',
        status: 'incorrect',
        recorded: true,
        inputType: 'choice',
        helpAvailable: false,
        recheckId: 'act-recheck',
        misconceptionSignal: signal,
      }),
    ).toEqual({
      kind: 'recheck',
      target: 'act-recheck',
      misconceptionDetected: true,
    });

    expect(
      decideAfterActivity({
        outcome: 'answered',
        status: 'incorrect',
        recorded: true,
        inputType: 'choice',
        helpAvailable: false,
        recheckId: null,
        misconceptionSignal: signal,
      }),
    ).toEqual({
      kind: 'explain',
      misconceptionDetected: true,
    });

    expect(
      adaptAfterActivity({
        outcome: 'answered',
        status: 'incorrect',
        misconceptionSignal: signal,
      }),
    ).toEqual({
      offer: 'offer_recap',
      continueAt: 'next_action',
      reason: 'incorrect',
    });

    // Recheck failure NEVER loops and NEVER triggers misconceptionDetected
    expect(
      decideAfterActivity({
        outcome: 'answered',
        status: 'incorrect',
        recorded: true,
        inputType: 'choice',
        isRecheck: true,
        recheckId: 'act-recheck',
        misconceptionSignal: signal,
      }),
    ).toEqual({ kind: 'explain' });

    // Non-misconception paths
    expect(
      decideAfterActivity({
        outcome: 'answered',
        status: 'incorrect',
        recorded: true,
        inputType: 'numeric',
        code: 'WRONG_UNIT',
        misconceptionSignal: signal,
      }),
    ).toEqual({ kind: 'reenter', hint: 'unit' });

    for (const neutral of [
      { outcome: 'answered' as const, status: 'invalid' as const, recorded: false },
      { outcome: 'answered' as const, status: 'pending_review' as const, recorded: true },
      { outcome: 'answered' as const, status: 'not_gradable' as const, recorded: true },
      { outcome: 'answered' as const, status: 'incorrect' as const, recorded: false },
      { outcome: 'skipped' as const, status: null, recorded: true },
      { outcome: 'timed_out' as const, status: null, recorded: true },
    ]) {
      const dec = decideAfterActivity({ ...neutral, misconceptionSignal: signal });
      expect(dec.misconceptionDetected).toBeUndefined();
      expect(adaptAfterActivity({ ...neutral, misconceptionSignal: signal }).offer).not.toBe(
        'offer_recap',
      );
    }
  });

  it('terminal record persists sanitized misconceptionSignal only for recorded incorrect outcomes', () => {
    const partition = openActivityPartition();
    const entry: PendingActivityOutcome = {
      submissionKey: 'act:act-1:1:k8',
      stageId: 'stage-1',
      sceneId: 'scene-1',
      activityId: 'act-1',
      outcome: 'answered',
      response: 'A',
      createdAt: Date.now(),
      sync: 'pending',
    };
    saveActivityTerminal(partition, entry, {
      recorded: true,
      status: 'incorrect',
      code: 'CHOICE_MISMATCH',
      misconceptionSignal: { hypothesisKey: 'hyp:abc987', confidence: 'low' },
    });
    expect(
      loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1')?.misconceptionSignal,
    ).toEqual({ hypothesisKey: 'hyp:abc987', confidence: 'low' });

    saveActivityTerminal(partition, entry, {
      recorded: true,
      status: 'correct',
      code: null,
      misconceptionSignal: { hypothesisKey: 'hyp:abc987', confidence: 'low' },
    });
    expect(
      loadActivityTerminal(partition, 'stage-1', 'scene-1', 'act-1')?.misconceptionSignal,
    ).toBeUndefined();
  });
});

describe('P5 Meaningful progress recognition (verified objective + explicit lesson session)', () => {
  it('claims meaningful_progress only on recorded independent multi-activity evidence on the same objective', () => {
    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        meaningfulProgress: false,
      }),
    ).toMatchObject({ claim: 'independent_success' });

    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        meaningfulProgress: true,
      }),
    ).toEqual({
      claim: 'meaningful_progress',
      key: 'activity.recognition.meaningfulProgress',
      qualifying: true,
    });

    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: false,
        meaningfulProgress: true,
      }).claim,
    ).toBe('none');
    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        attemptNumber: 2,
        meaningfulProgress: true,
      }).claim,
    ).toBe('independent_success');
    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        assisted: true,
        meaningfulProgress: true,
      }).claim,
    ).toBe('assisted_success');
    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        evidence: 'strategy',
        meaningfulProgress: true,
      }).claim,
    ).toBe('demonstrated_strategy');
    expect(
      recognitionFor({
        outcome: 'answered',
        status: 'correct',
        recorded: true,
        backendMastery: true,
        meaningfulProgress: true,
      }).claim,
    ).toBe('demonstrated_mastery');
  });

  it('attributableObjectiveRefOf requires a single verified objective and NEVER falls back to sourceContentUnitIds', () => {
    // Missing learningObjectives even with sourceContentUnitIds -> null (omit progress claim)
    expect(
      attributableObjectiveRefOf({
        sourceContentUnitIds: ['u-1'],
      } as never),
    ).toBeNull();

    // Ambiguous: two different learning objectives on one scene without activity-level ref -> null
    expect(
      attributableObjectiveRefOf({
        learningObjectives: [{ objectiveRef: 'obj:area' }, { objectiveRef: 'obj:perimeter' }],
      }),
    ).toBeNull();

    // Explicit activity objectiveRef matching one of the scene's verified objectives -> accepted
    expect(
      attributableObjectiveRefOf(
        { learningObjectives: [{ objectiveRef: 'obj:area' }, { objectiveRef: 'obj:perimeter' }] },
        { objectiveRef: 'obj:area' },
      ),
    ).toBe('obj:area');

    // Explicit activity objectiveRef NOT in scene's verified objectives -> fail closed (null)
    expect(
      attributableObjectiveRefOf(
        { learningObjectives: [{ objectiveRef: 'obj:area' }] },
        { objectiveRef: 'obj:unverified' },
      ),
    ).toBeNull();

    // Different scenes sharing the SAME sourceContentUnitIds but different verified objectives never join
    const sceneArea = {
      sourceContentUnitIds: ['u-shared'],
      learningObjectives: [{ objectiveRef: 'obj:area' }],
    };
    const scenePerimeter = {
      sourceContentUnitIds: ['u-shared'],
      learningObjectives: [{ objectiveRef: 'obj:perimeter' }],
    };
    expect(attributableObjectiveRefOf(sceneArea)).toBe('obj:area');
    expect(attributableObjectiveRefOf(scenePerimeter)).toBe('obj:perimeter');
  });

  it('scopes objective progress to explicit lesson session (survives same-session reload, resets on fresh session)', () => {
    const partitionA = openActivityPartition();
    const session1 = getOrCreateLessonSessionId(partitionA, 'stage-1');
    expect(session1).toMatch(/^ls:/);

    // Same-session reload returns the exact same lessonSessionId
    expect(getOrCreateLessonSessionId(partitionA, 'stage-1')).toBe(session1);

    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-1'),
    ).toBe(false);

    recordObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-1');
    // Replay of same activity never qualifies
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-1'),
    ).toBe(false);
    // Distinct activity on SAME objective in SAME session qualifies
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-2'),
    ).toBe(true);
    recordObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-2');
    // Ordered: act-2 stays true, act-1 NEVER retroactively upgrades
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-2'),
    ).toBe(true);
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-1', 'act-1'),
    ).toBe(false);

    // Different objective (even if scenes shared a source unit) never qualifies
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, 'obj:math-2', 'act-2'),
    ).toBe(false);
    // Missing objectiveRef never qualifies
    expect(hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session1, null, 'act-2')).toBe(
      false,
    );

    // Fresh session on the SAME browser (sessionStorage cleared / new session started while localStorage persists)
    const session2 = startNewLessonSession(partitionA, 'stage-1');
    expect(session2).not.toBe(session1);
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session2, 'obj:math-1', 'act-3'),
    ).toBe(false);

    // Simulated new browser tab (sessionStorage cleared, localStorage kept)
    window.sessionStorage.clear();
    const session3 = getOrCreateLessonSessionId(partitionA, 'stage-1');
    expect(session3).not.toBe(session1);
    expect(
      hasMeaningfulObjectiveProgress(partitionA, 'stage-1', session3, 'obj:math-1', 'act-3'),
    ).toBe(false);

    // Different learner partition is completely isolated
    document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-P5-B')}; path=/`;
    const partitionB = openActivityPartition();
    expect(
      hasMeaningfulObjectiveProgress(partitionB, 'stage-1', session1, 'obj:math-1', 'act-2'),
    ).toBe(false);
  });
});

describe('P5 Durable armed recheck storage (partition-isolated, survives reload)', () => {
  it('saves, restores, clears, and isolates armed recheck per learner partition and scene', () => {
    const partitionA = openActivityPartition();
    expect(loadArmedRecheck(partitionA, 'stage-1', 'scene-1')).toBeNull();

    saveArmedRecheck(partitionA, 'stage-1', 'scene-1', 'act-1');
    expect(loadArmedRecheck(partitionA, 'stage-1', 'scene-1')).toBe('act-1');
    expect(loadArmedRecheck(partitionA, 'stage-1', 'scene-2')).toBeNull();

    document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-P5-B')}; path=/`;
    const partitionB = openActivityPartition();
    expect(loadArmedRecheck(partitionB, 'stage-1', 'scene-1')).toBeNull();

    document.cookie = `${COOKIE}=${encodeURIComponent('tp:learner-P5-A')}; path=/`;
    const partitionA2 = openActivityPartition();
    saveArmedRecheck(partitionA2, 'stage-1', 'scene-1', 'act-1');
    clearArmedRecheck(partitionA2, 'stage-1', 'scene-1');
    expect(loadArmedRecheck(partitionA2, 'stage-1', 'scene-1')).toBeNull();
  });
});
