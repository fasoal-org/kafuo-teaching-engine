/**
 * GTP fix-plan V1.1 Phase 0 (F1): the reusable signed test harness works through the REAL
 * verifiers. Grants minted by `e2e/fixtures/signed-grants.ts` under a disposable secret are
 * read back by `readEditorGrants` (and refused under any other secret); the provider stubs
 * count calls and honour their fault switches through the real Kafuo client.
 */
import { generateText } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  grantHeaders,
  mintAuthoringGrant,
  mintLearnerGrant,
  mintLearnerHandoff,
  useDisposableGrantSecret,
} from '../../e2e/fixtures/signed-grants';
import {
  createGraderFetchStub,
  createLlmStub,
  createTtsStub,
} from '../../e2e/fixtures/provider-stubs';
import {
  readEditorGrants,
  verifyEditorHandoffToken,
} from '@/lib/server/teaching-package/editor-grant';
import { isVerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import {
  KafuoIntegrationClient,
  KafuoIntegrationError,
  KafuoUnreachableError,
} from '@/lib/server/tutor/kafuo-integration-client';

const TARGET = { tenantId: 'tenant-gtp11', versionId: 'tpv-gtp11', stageId: 'stage-gtp11' };

let restore: () => void;
beforeEach(() => {
  restore = useDisposableGrantSecret().restore;
});
afterEach(() => restore());

describe('Phase 0 signed grants (disposable secret, real signer)', () => {
  it('a synthetic learner grant verifies as a learner grant with the student block', () => {
    const grant = mintLearnerGrant(TARGET);
    const [read] = readEditorGrants(grantHeaders([grant]));
    expect(read).toMatchObject({ ...TARGET, purpose: 'learner', capability: 'read' });
    expect(isVerifiedLearnerGrant(read!)).toBe(true);
  });

  it('an authoring preview grant verifies as authoring (never a learner grant)', () => {
    const grant = mintAuthoringGrant(TARGET);
    const [read] = readEditorGrants(grantHeaders([grant]));
    expect(read).toMatchObject({ purpose: 'preview', capability: 'read' });
    expect(isVerifiedLearnerGrant(read!)).toBe(false);
    const [edit] = readEditorGrants(
      grantHeaders([mintAuthoringGrant(TARGET, { purpose: 'edit' })]),
    );
    expect(edit).toMatchObject({ purpose: 'edit', capability: 'write' });
  });

  it('a learner handoff verifies through the real handoff verifier', () => {
    expect(verifyEditorHandoffToken(mintLearnerHandoff(TARGET))).toMatchObject({
      purpose: 'learner',
      ...TARGET,
    });
  });

  it('grants minted under one disposable secret are refused under another', () => {
    const grant = mintLearnerGrant(TARGET);
    const other = useDisposableGrantSecret();
    try {
      expect(readEditorGrants(grantHeaders([grant]))).toEqual([]);
    } finally {
      other.restore();
    }
    expect(readEditorGrants(grantHeaders([grant]))).toHaveLength(1);
  });

  it('accepts an explicit secret (the one a separate TE server was started with)', () => {
    const fixed = useDisposableGrantSecret('gtp11-fixed-secret-for-a-server');
    try {
      expect(process.env.TEACHING_PACKAGE_GRANT_SECRET).toBe('gtp11-fixed-secret-for-a-server');
    } finally {
      fixed.restore();
    }
  });
});

describe('Phase 0 provider stubs (call counters, fault switches)', () => {
  it('LLM stub: scripted replies, counted; faults throw', async () => {
    const llm = createLlmStub('first', 'second');
    expect((await generateText({ model: llm.model, prompt: 'x' })).text).toBe('first');
    expect((await generateText({ model: llm.model, prompt: 'x' })).text).toBe('second');
    expect(llm.calls).toBe(2);
    llm.setFault('5xx');
    await expect(generateText({ model: llm.model, prompt: 'x', maxRetries: 0 })).rejects.toThrow();
    llm.setFault('timeout');
    await expect(
      generateText({
        model: llm.model,
        prompt: 'x',
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20),
      }),
    ).rejects.toThrow();
    expect(llm.calls).toBe(4);
  });

  it('grader stub through the real Kafuo client: 200, unknown outcome, 5xx, timeout, slow', async () => {
    const grader = createGraderFetchStub();
    const client = new KafuoIntegrationClient({
      baseUrl: grader.baseUrl,
      secret: 'gtp11-integration-secret',
      fetchImpl: grader.fetchImpl,
      timeoutMs: 30,
    });
    const request = {
      tenantId: 't',
      learningItemId: 'li',
      versionId: 'v',
      studentRef: 's'.repeat(16),
      activities: [{ sceneId: 'sc', activityId: 'a1', activityClass: 'scored_exercise' }],
    };
    grader.on('/activity-releases', () => ({
      status: 200,
      body: { released: [{ sceneId: 'sc', activityId: 'a1', reason: 'verified_attempt' }] },
    }));
    expect(await client.activityReleases(request as never)).toEqual([
      { sceneId: 'sc', activityId: 'a1', reason: 'verified_attempt' },
    ]);
    grader.setFault('unknown_outcome');
    await expect(client.activityReleases(request as never)).rejects.toBeInstanceOf(
      KafuoIntegrationError,
    );
    grader.setFault('5xx');
    await expect(client.activityReleases(request as never)).rejects.toBeInstanceOf(
      KafuoUnreachableError,
    );
    grader.setFault('timeout');
    await expect(client.activityReleases(request as never)).rejects.toBeInstanceOf(
      KafuoUnreachableError,
    );
    grader.setFault('slow', { slowMs: 5 });
    await expect(client.activityReleases(request as never)).resolves.toHaveLength(1);
    expect(grader.callsTo('/activity-releases')).toBe(5);
  });

  it('TTS stub: deterministic bytes, counted; faults throw', async () => {
    const tts = createTtsStub();
    const first = await tts.generateTTS({}, 'hello');
    expect(new TextDecoder().decode(first.audio)).toBe('stub-audio:hello');
    tts.setFault('unknown_outcome');
    await expect(tts.generateTTS({}, 'again')).rejects.toThrow();
    expect(tts.calls).toBe(2);
    expect(tts.texts).toEqual(['hello', 'again']);
  });
});
