/**
 * GTP Fix Plan V1.1 E4: `/api/generate/tts` is the server half of the client writers
 * (`generateTTSForScene` and the editor's line regenerate both stamp the provenance it
 * returns). On the current Stage of a g5.v16 package version the returned provenance
 * carries the clip's measured duration; elsewhere it is today's provenance. No TTS call:
 * the synthesis is a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  synthesize: vi.fn(),
  loadStage: vi.fn(),
  isDevelopmentModelStage: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const isYaml = (p: unknown) => typeof p === 'string' && p.endsWith('server-providers.yml');
  return {
    ...actual,
    default: { ...actual, existsSync: (p: string) => (isYaml(p) ? false : actual.existsSync(p)) },
    existsSync: (p: string) => (isYaml(p) ? false : actual.existsSync(p)),
  };
});
vi.mock('@/lib/server/speech/narration-synthesis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/speech/narration-synthesis')>()),
  synthesizeNarration: mocks.synthesize,
}));
vi.mock('@/lib/server/speech/stage-access', () => ({ loadStageForSpeech: mocks.loadStage }));
vi.mock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));
vi.mock('@/lib/server/teaching-package/governed-regeneration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/governed-regeneration')>()),
  isDevelopmentModelStage: mocks.isDevelopmentModelStage,
}));

const provenance = {
  fingerprint: 'fp1:x',
  policyVersion: null,
  originalDigest: 'o',
  responseFormat: 'mp3',
  providerId: 'qwen-tts',
  modelId: 'qwen',
  voice: 'v',
  speed: 1,
  preparedDigest: 'p',
  segments: 1,
  preparedChars: 3,
  originalChars: 3,
  warningCount: 0,
  generatedAt: '2026-12-06T00:00:00.000Z',
  reason: 'initial',
};

async function post(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/generate/tts/route');
  const response = await POST(
    new NextRequest('http://localhost/api/generate/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'نحسب x² + 1',
        audioId: 'audio-1',
        ttsProviderId: 'openai-tts',
        ttsModelId: 'gpt-4o-mini-tts',
        ttsVoice: 'alloy',
        ttsApiKey: 'client-key',
        ...body,
      }),
    }),
  );
  return { status: response.status, json: await response.json() };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('SCIENTIFIC_TTS_MODE', 'on');
  vi.stubEnv('SATTS_ALLOW_EXPERIMENTAL', 'true');
  vi.stubEnv('TTS_QWEN_API_KEY', 'server-qwen-key');
  // The lineage read is a stub; a database URL only lets the route ask it.
  vi.stubEnv('DATABASE_URL', 'postgresql://unused:unused@127.0.0.1:1/unused');
  mocks.synthesize.mockReset().mockResolvedValue({
    outcome: 'generated',
    audio: { bytes: new Uint8Array([1]), format: 'mp3', durationSeconds: 4.2 },
    provenance,
    warnings: [],
  });
  mocks.loadStage.mockReset().mockResolvedValue({
    stage: { subjectCode: 'MATH', language: 'ar-SA' },
    access: 'owner',
    loadDocument: async () => null,
  });
  mocks.isDevelopmentModelStage.mockReset();
});

afterEach(() => vi.unstubAllEnvs());

describe('GTP V1.1 E4: /api/generate/tts measured duration', () => {
  it('a g5.v16 package Stage gets the measured duration in its provenance', async () => {
    mocks.isDevelopmentModelStage.mockResolvedValue(true);
    const { status, json } = await post({ stageId: 'stage-1', actionId: 'a1' });
    expect(status).toBe(200);
    expect(mocks.isDevelopmentModelStage).toHaveBeenCalledWith('stage-1');
    expect(json.provenance).toEqual({ ...provenance, measuredDurationMs: 4200 });
  });

  it('a pinned or unbound Stage keeps today’s provenance', async () => {
    mocks.isDevelopmentModelStage.mockResolvedValue(false);
    const { json } = await post({ stageId: 'stage-1', actionId: 'a1' });
    expect(json.provenance).toEqual(provenance);
  });

  it('a failed lineage read records nothing', async () => {
    mocks.isDevelopmentModelStage.mockRejectedValue(new Error('db down'));
    const { status, json } = await post({ stageId: 'stage-1', actionId: 'a1' });
    expect(status).toBe(200);
    expect(json.provenance).toEqual(provenance);
  });

  it('without a database there is no lineage to read: today’s provenance', async () => {
    vi.stubEnv('DATABASE_URL', '');
    mocks.isDevelopmentModelStage.mockResolvedValue(true);
    const { json } = await post({ stageId: 'stage-1', actionId: 'a1' });
    expect(json.provenance).toEqual(provenance);
    expect(mocks.isDevelopmentModelStage).not.toHaveBeenCalled();
  });

  it('dynamic speech returns no provenance and reads no lineage', async () => {
    const { json } = await post({ stageId: 'stage-1', actionId: 'a1', dynamic: true });
    expect(json).not.toHaveProperty('provenance');
    expect(mocks.isDevelopmentModelStage).not.toHaveBeenCalled();
  });
});
