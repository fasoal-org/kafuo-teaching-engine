import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  providers: vi.fn(),
  generate: vi.fn(),
  persist: vi.fn(),
}));

vi.mock('@/lib/server/provider-config', () => ({
  getServerTTSProviders: mocks.providers,
  resolveTTSApiKey: vi.fn(() => ''),
  resolveTTSBaseUrl: vi.fn(() => undefined),
  resolveTTSModel: vi.fn(() => ''),
}));

vi.mock('@/lib/audio/tts-providers', () => ({ generateTTS: mocks.generate }));

vi.mock('@/lib/server/classroom-media-bytes', () => ({
  persistClassroomMediaBytes: mocks.persist,
}));

import { synthesizeSceneNarration } from '@/lib/server/agent-runtime/scene-tts';
import type { Scene } from '@/lib/types/stage';

const scene = {
  id: 'scene-a',
  stageId: 'stage-a',
  order: 1,
  title: 'A',
  type: 'slide',
  content: { type: 'slide' },
  actions: [{ id: 'speech-a', type: 'speech', text: 'Hello' }],
} as Scene;

describe('scene TTS capability routing', () => {
  beforeEach(() => vi.clearAllMocks());

  it('honors the server capability force-off before synthesis', async () => {
    mocks.providers.mockReturnValue({ 'configured-tts': { disabled: true } });
    const summary = await synthesizeSceneNarration({
      scene: structuredClone(scene),
      force: false,
    });
    expect(summary).toMatchObject({ available: false, changed: false });
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('stores generated narration bytes in classroom media', async () => {
    mocks.providers.mockReturnValue({ 'configured-tts': {} });
    mocks.generate.mockResolvedValue({ audio: new Uint8Array([1, 2]), format: 'mp3' });
    mocks.persist.mockResolvedValue('/api/classroom-media/stage-a/media/tts-speech-a-abc123.mp3');
    const target = structuredClone(scene);
    const summary = await synthesizeSceneNarration({ scene: target, force: false });
    expect(summary).toMatchObject({ available: true, changed: true, generated: 1 });
    // The durable reference is the RELATIVE classroom-media path (origin-
    // independent), stamped on both `audioId` and the legacy `audioUrl` pair
    // the browser's narration consumers resolve (timeline status/preview,
    // playback fetch, exports) — so agent-generated narration is voiced and
    // playable on any deployment origin.
    expect(target.actions?.[0]).toMatchObject({
      audioId: '/api/classroom-media/stage-a/media/tts-speech-a-abc123.mp3',
      audioUrl: '/api/classroom-media/stage-a/media/tts-speech-a-abc123.mp3',
    });
    expect(mocks.persist).toHaveBeenCalledWith(
      expect.objectContaining({ stageId: 'stage-a', mime: 'audio/mpeg' }),
    );
  });
});

describe('scene TTS skip rule and provenance (SATTS §7.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.providers.mockReturnValue({ 'configured-tts': {} });
    mocks.generate.mockResolvedValue({ audio: new Uint8Array([1, 2]), format: 'mp3' });
    mocks.persist.mockImplementation(
      async ({ prefix }: { prefix: string }) =>
        `/api/classroom-media/stage-a/media/${prefix}-h.mp3`,
    );
  });
  afterEach(() => vi.unstubAllEnvs());

  it('flag off: the provider receives exactly the pre-SATTS config (non-OpenAI provider, speed undefined)', async () => {
    await synthesizeSceneNarration({ scene: structuredClone(scene), force: false });
    expect(mocks.generate.mock.calls[0]![0]).toEqual({
      providerId: 'configured-tts',
      modelId: '',
      apiKey: '',
      baseUrl: undefined,
      voice: '',
      speed: undefined,
    });
    expect(mocks.generate.mock.calls[0]![1]).toBe('Hello');
  });

  it('flag off: an Action with audio is skipped exactly as before; new audio gets provenance; prefix unchanged', async () => {
    const withAudio = structuredClone(scene);
    (withAudio.actions![0] as { audioId?: string }).audioId = 'old';
    expect(await synthesizeSceneNarration({ scene: withAudio, force: false })).toMatchObject({
      skipped: 1,
      generated: 0,
    });
    const fresh = structuredClone(scene);
    await synthesizeSceneNarration({ scene: fresh, force: false });
    expect(mocks.persist).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'tts-speech-a' }));
    expect(fresh.actions![0]).toHaveProperty('audioProvenance.fingerprint');
  });

  it('flag on: legacy audio is kept, stale audio is regenerated, current audio is reused', async () => {
    vi.stubEnv('SCIENTIFIC_TTS_MODE', 'on');
    const legacy = structuredClone(scene);
    (legacy.actions![0] as { audioId?: string }).audioId = 'old';
    expect(await synthesizeSceneNarration({ scene: legacy, force: false })).toMatchObject({
      skipped: 1,
      generated: 0,
    });

    const target = structuredClone(scene);
    await synthesizeSceneNarration({ scene: target, force: false, stage: { language: 'ar' } });
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(
      await synthesizeSceneNarration({ scene: target, force: false, stage: { language: 'ar' } }),
    ).toMatchObject({ skipped: 1, generated: 0 });
    // A text change makes it stale → regenerated.
    (target.actions![0] as { text: string }).text = 'Hello again';
    expect(
      await synthesizeSceneNarration({ scene: target, force: false, stage: { language: 'ar' } }),
    ).toMatchObject({ generated: 1 });
  });
});

/** A synthetic mono 8-bit 8 kHz WAV of `seconds` (byte rate 8000): a known duration. */
function wavOf(seconds: number): Uint8Array {
  const dataSize = Math.round(seconds * 8000);
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const tag = (at: number, text: string) =>
    [...text].forEach((ch, i) => (out[at + i] = ch.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, out.length - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true); // sample rate
  view.setUint32(28, 8000, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits
  tag(36, 'data');
  view.setUint32(40, dataSize, true);
  return out;
}

describe('GT-10: the scene path records the measured duration as the batch does', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.providers.mockReturnValue({ 'configured-tts': {} });
    mocks.persist.mockImplementation(
      async ({ prefix }: { prefix: string }) =>
        `/api/classroom-media/stage-a/media/${prefix}-h.wav`,
    );
  });

  it('records audioProvenance.measuredDurationMs from the new clip when asked (g5.v16 callers)', async () => {
    mocks.generate.mockResolvedValue({ audio: wavOf(1.25), format: 'wav' });
    const target = structuredClone(scene);
    const summary = await synthesizeSceneNarration({
      scene: target,
      force: false,
      recordMeasuredDuration: true,
    });
    expect(summary).toMatchObject({ generated: 1 });
    expect(target.actions![0]).toHaveProperty('audioProvenance.measuredDurationMs', 1250);
  });

  it('a re-voice replaces an older measured duration with the new clip’s', async () => {
    mocks.generate.mockResolvedValue({ audio: wavOf(2), format: 'wav' });
    const target = structuredClone(scene);
    Object.assign(target.actions![0]!, {
      audioId: 'old',
      audioProvenance: { fingerprint: 'old', measuredDurationMs: 9999 },
    });
    await synthesizeSceneNarration({ scene: target, force: true, recordMeasuredDuration: true });
    expect(target.actions![0]).toHaveProperty('audioProvenance.measuredDurationMs', 2000);
  });

  it('pinned callers (no flag): today’s provenance, no measured duration, and no stale one kept', async () => {
    mocks.generate.mockResolvedValue({ audio: wavOf(1.25), format: 'wav' });
    const target = structuredClone(scene);
    Object.assign(target.actions![0]!, {
      audioId: 'old',
      audioProvenance: { fingerprint: 'old', measuredDurationMs: 9999 },
    });
    await synthesizeSceneNarration({ scene: target, force: true });
    expect(target.actions![0]).toHaveProperty('audioProvenance.fingerprint');
    expect(target.actions![0]).not.toHaveProperty('audioProvenance.measuredDurationMs');
  });

  it('missing audio duration (an unparseable clip) records nothing rather than a guess', async () => {
    mocks.generate.mockResolvedValue({ audio: new Uint8Array([1, 2]), format: 'mp3' });
    const target = structuredClone(scene);
    await synthesizeSceneNarration({ scene: target, force: false, recordMeasuredDuration: true });
    expect(target.actions![0]).toHaveProperty('audioProvenance.fingerprint');
    expect(target.actions![0]).not.toHaveProperty('audioProvenance.measuredDurationMs');
  });
});
