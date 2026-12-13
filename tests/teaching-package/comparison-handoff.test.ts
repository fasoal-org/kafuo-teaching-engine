import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { getPersistenceRequestHeaders } from '@/lib/persistence/bootstrap';
import { GET as readVersionReviews } from '@/app/api/teaching-packages/[id]/reviews/route';
import { GET as viewComparison } from '@/app/api/teaching-packages/compare/route';
import {
  GET as finishHandoff,
  POST as startHandoff,
} from '@/app/api/teaching-packages/editor-handoff/route';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
  mintEditorHandoffToken,
  readEditorGrants,
} from '@/lib/server/teaching-package/editor-grant';

const fixture = vi.hoisted(() => ({
  candidates: [
    {
      versionId: 'tpv-one',
      versionNumber: 1,
      stageId: 'slide-a',
      revision: 3,
      teachingMode: 'slide',
    },
    {
      versionId: 'tpv-one',
      versionNumber: 1,
      stageId: 'board-b',
      revision: 5,
      teachingMode: 'whiteboard',
    },
  ],
  matches: vi.fn(),
  staleReview: vi.fn(),
  review: vi.fn(),
  query: vi.fn(),
}));

vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: { query: fixture.query } }),
}));
vi.mock('@/lib/persistence/teaching-package', () => ({
  readVersion: async () => ({ tenantId: 'test-tenant', learningItem: { type: 'lesson', id: '1' } }),
  readComparisonCandidates: async () => fixture.candidates,
}));
vi.mock('@/lib/server/teaching-package/comparison-candidate', () => ({
  matchesComparisonPreview: fixture.matches,
}));
vi.mock('@/lib/server/teaching-package/package-review-freshness', () => ({
  isFinishedVerdict: (status: string) => status === 'passed',
  isReviewStaleOn: fixture.staleReview,
}));
vi.mock('@/lib/server/teaching-package/resolve', () => ({
  getTeachingPackageVersion: async (id: string, { tenantId }: { tenantId: string }) => ({
    id,
    tenantId,
    learningItem: { type: 'lesson', id: '1' },
  }),
}));
vi.mock('@/lib/server/teaching-package/package-review-store', () => ({
  readStageReview: fixture.review,
  packageReviewWire: (review: unknown) => review,
}));

const base = 'http://engine.test';
const redeem = '/api/teaching-packages/editor-handoff';
const tenantId = 'test-tenant';

function mint(index: number, changes: Partial<Parameters<typeof mintEditorHandoffToken>[0]> = {}) {
  const { stageId, versionId, revision } = fixture.candidates[index]!;
  return mintEditorHandoffToken({
    tenantId,
    stageId,
    versionId,
    comparisonRevision: revision,
    capability: 'read',
    purpose: 'preview',
    ...changes,
  }).token;
}

function start(tokens: string[]) {
  return startHandoff(
    new NextRequest(base + redeem, {
      method: 'POST',
      body: new URLSearchParams(tokens.map((token) => ['token', token])),
    }),
  );
}

function sentCookie(response: Response, prefix: string) {
  return response.headers
    .getSetCookie()
    .find((value) => value.startsWith(prefix))
    ?.split(';')[0];
}

function finish(response: Response, cookie: string) {
  return finishHandoff(
    new NextRequest(base + response.headers.get('location'), { headers: { cookie } }),
  );
}

beforeEach(() => {
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'fl05-comparison-test-secret');
  vi.stubEnv('DATABASE_URL', 'postgres://comparison-fixture');
  fixture.matches.mockReset().mockResolvedValue(true);
  fixture.staleReview.mockReset().mockResolvedValue(false);
  fixture.review.mockReset().mockResolvedValue(null);
  fixture.query.mockReset().mockResolvedValue({ rows: [] });
});

it('combines only the exact signed pair and preserves unrelated browser grants', async () => {
  const tokens = [mint(0), mint(1)];
  const started = await start(tokens);
  expect(started.status).toBe(303);
  const initialLocation = started.headers.get('location')!;
  for (const token of tokens) expect(initialLocation).not.toContain(token);
  expect(started.headers.getSetCookie()[0]).toContain('HttpOnly; SameSite=Lax; Max-Age=30');
  const bootstrap = sentCookie(started, 'teaching_package_comparison_bootstrap=');
  const other = buildEditorGrantPayload({
    tenantId,
    versionId: 'tpv-other',
    stageId: 'unrelated',
    purpose: 'edit',
    capability: 'write',
  });
  const prior = grantCookieValueForRedeem(new Headers(), other.token, other.payload.stageId);
  const opened = await finish(
    started,
    `${bootstrap}; teaching_package_grant=${encodeURIComponent(prior)}`,
  );
  expect(opened.status).toBe(303);
  expect(opened.headers.getSetCookie().at(-1)).toContain('Max-Age=0');
  const viewer = opened.headers.get('location')!;
  expect(viewer).toMatch(/^\/api\/teaching-packages\/compare\?candidate=/);
  for (const token of tokens) expect(viewer).not.toContain(token);

  const cookie = sentCookie(opened, 'teaching_package_grant=')!;
  const headers = new Headers({ cookie });
  expect(readEditorGrants(headers)).toMatchObject([
    { stageId: 'unrelated', capability: 'write' },
    { stageId: 'slide-a', capability: 'read', comparisonRevision: 3 },
    { stageId: 'board-b', capability: 'read', comparisonRevision: 5 },
  ]);

  fixture.review
    .mockResolvedValueOnce({
      status: 'passed',
      reviewedStageRev: 3,
      summary: 'Exact review <source>',
      counts: { findings: 1, open: 0, fixed: 1 },
      costUsd: 123,
    })
    .mockResolvedValueOnce({ status: 'passed', reviewedStageRev: 4, summary: 'old summary' });
  let voiceUnavailable = false;
  fixture.query.mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('teaching_package_review_events') && params[1] === 'slide-a') {
      expect(params).toEqual(['tpv-one', 'slide-a', '3']);
      return { rows: [{ reason: null, comment: 'Checked <source>' }] };
    }
    if (sql.includes('teaching_package_generation_attempts') && params[2] === 'slide-a') {
      expect(params).toEqual([tenantId, 'tpv-one', 'slide-a']);
      return { rows: [{ id: 'slide-producing-attempt', duration_ms: 3400 }] };
    }
    if (sql.includes('FROM work')) {
      expect(params).toEqual([tenantId, 0, Number.MAX_SAFE_INTEGER, ['slide-producing-attempt']]);
      return {
        rows: [
          { phase: null, stage: null, recordedModelUsd: '0.42' },
          { phase: 'generation', stage: null, recordedModelUsd: '0.24' },
          { phase: 'review', stage: null, recordedModelUsd: '0.11' },
          { phase: 'corrections', stage: null, recordedModelUsd: '0.07' },
        ],
      };
    }
    if (sql.includes('LEFT JOIN generation_usage_events')) {
      if (voiceUnavailable) throw new Error('voice data unavailable');
      expect(params).toEqual([tenantId, 0, Number.MAX_SAFE_INTEGER, ['slide-producing-attempt']]);
      return {
        rows: [
          {
            generation_attempt_id: 'slide-producing-attempt',
            teaching_mode: 'slide',
            provider_calls: 3,
            seconds: '10.5',
            recorded_cost_usd: null,
          },
        ],
      };
    }
    return { rows: [] };
  });
  const page = await viewComparison(new NextRequest(base + viewer, { headers }));
  expect(page.status).toBe(200);
  expect(page.headers.get('cache-control')).toBe('private, no-store');
  const html = await page.text();
  expect(html).toContain(
    '<iframe title="Slides" src="/classroom/slide-a?comparisonPreview=1&amp;comparisonVersion=tpv-one&amp;comparisonRevision=3"',
  );
  expect(html).toContain(
    '<iframe title="Whiteboard" src="/classroom/board-b?comparisonPreview=1&amp;comparisonVersion=tpv-one&amp;comparisonRevision=5"',
  );
  expect(html).toContain('Exact review &lt;source&gt;');
  expect(html).toContain('Review unavailable for this revision');
  expect(html).not.toContain('old summary');
  expect(html).not.toContain('123');
  expect(html).toContain('Checked &lt;source&gt;');
  expect(html).toContain('<dd>3.4</dd>');
  expect(html).toContain('Recorded model cost (USD)</dt><dd>0.42</dd>');
  expect(html).toContain('Generation model cost (USD)</dt><dd>0.24</dd>');
  expect(html).toContain('Review model cost (USD)</dt><dd>0.11</dd>');
  expect(html).toContain('Correction model cost (USD)</dt><dd>0.07</dd>');
  expect(html).toContain('Recorded voice cost (USD)</dt><dd>Unavailable</dd>');
  expect(html).toContain('Recorded voice calls</dt><dd>3</dd>');
  expect(html).toContain('Measured voice output (seconds)</dt><dd>10.5</dd>');
  expect(html).toContain('Total billed cost</dt><dd>Unavailable</dd>');
  voiceUnavailable = true;
  const degraded = await viewComparison(new NextRequest(base + viewer, { headers }));
  expect(degraded.status).toBe(200);
  const withoutVoice = await degraded.text();
  expect(withoutVoice).toContain('Checked &lt;source&gt;');
  expect(withoutVoice).toContain('<dd>3.4</dd>');
  expect(withoutVoice).toContain('Recorded model cost (USD)</dt><dd>0.42</dd>');
  expect(withoutVoice).toContain('Recorded voice calls</dt><dd>Unavailable</dd>');

  expect((await viewComparison(new NextRequest(base + viewer))).status).toBe(404);
  fixture.matches.mockResolvedValue(false);
  expect((await viewComparison(new NextRequest(base + viewer, { headers }))).status).toBe(404);
});

it('binds each comparison chat and runtime header to its own Stage key', async () => {
  const response = vi.fn(async (path: string) => {
    if (path === '/api/stage-meta/slide-a') {
      return Response.json({ comparisonLearnerKey: 'tp:slide-preview' });
    }
    if (path === '/api/stage-meta/board-b') {
      return Response.json({ comparisonLearnerKey: 'tp:board-preview' });
    }
    return new Response(null, { status: 404 });
  });
  const page = (id: string, search = '?comparisonPreview=1') => ({
    location: { pathname: '/classroom/' + id, search },
    parent: {} as object,
  });
  vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
  vi.stubGlobal('document', { cookie: 'teaching_package_learner_key=tp%3Abrowser-hint' });
  vi.stubGlobal('fetch', response);
  try {
    vi.stubGlobal('window', page('slide-a'));
    await expect(getPersistenceRequestHeaders()).resolves.toMatchObject({
      'x-learner-key': 'tp:slide-preview',
    });
    await expect(getPersistenceRequestHeaders()).resolves.toMatchObject({
      'x-learner-key': 'tp:slide-preview',
    });
    expect(response).toHaveBeenCalledTimes(1);

    vi.stubGlobal('window', page('board-b'));
    await expect(getPersistenceRequestHeaders()).resolves.toMatchObject({
      'x-learner-key': 'tp:board-preview',
    });

    vi.stubGlobal('window', page('wrong-stage'));
    await expect(getPersistenceRequestHeaders()).rejects.toThrow('Stage access');

    const ordinary = page('slide-a');
    ordinary.parent = ordinary;
    vi.stubGlobal('window', ordinary);
    await expect(getPersistenceRequestHeaders()).resolves.toMatchObject({
      'x-learner-key': 'tp:browser-hint',
    });
    expect(response).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it('refuses wrong, stale, mixed-scope and same-Stage handoffs before issuing grants', async () => {
  const valid = mint(0);
  for (const other of [
    valid,
    'tampered.token',
    mint(1, { tenantId: 'different-tenant' }),
    mint(1, { versionId: 'tpv-other-item' }),
    mint(1, { now: Date.now() - 600_000 }),
    mint(1, { comparisonRevision: 2 }),
    mint(1, { comparisonRevision: undefined, purpose: 'learner' }),
  ]) {
    const response = await start([valid, other]);
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
  }
  const submitted = await start([valid, mint(1)]);
  const bootstrap = sentCookie(submitted, 'teaching_package_comparison_bootstrap=')!;
  fixture.matches.mockResolvedValue(false);
  const refused = await finish(submitted, bootstrap);
  expect(refused.status).toBe(404);
  expect(sentCookie(refused, 'teaching_package_grant=')).toBeUndefined();
});

it('returns only the exact review verdict to the configured internal service', async () => {
  const path =
    '/api/teaching-packages/tpv-one/reviews?tenantId=test-tenant&comparisonStageId=slide-a&comparisonRevision=3';
  const params = { params: Promise.resolve({ id: 'tpv-one' }) };
  const get = (url: string, authorization?: string) =>
    readVersionReviews(
      new NextRequest(base + url, { headers: authorization ? { authorization } : undefined }),
      params,
    );
  const auth = 'Bearer fl05-comparison-test-secret';
  expect((await get(path)).status).toBe(401);
  expect((await get(path.replace('Revision=3', 'Revision=4'), auth)).status).toBe(404);
  fixture.review.mockResolvedValue({ status: 'passed', reviewedStageRev: 3, summary: 'private' });
  const exact = await get(path, auth);
  expect(exact.headers.get('cache-control')).toBe('no-store');
  expect(await exact.json()).toEqual({ reviewVerdict: 'passed' });
  fixture.staleReview.mockResolvedValue(true);
  expect(await (await get(path, auth)).json()).toEqual({ reviewVerdict: null });
});
