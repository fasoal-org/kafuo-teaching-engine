/**
 * GTP DG3-WP4 T1–T3 (safe part): the delivery mapping table is data that returns plain for
 * every mode while the qualified table is empty; the fallback decision is plain synthesis
 * with `fallback` provenance; and the provenance of today's audio stays byte-identical
 * (fields are added only when non-null; the fingerprint never changes for a fallback).
 *
 * The provenance under test is produced by the real `synthesizeNarration` with the provider
 * mocked, as in `tests/server/narration-synthesis.test.ts` (left unchanged).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generate: vi.fn() }));

vi.mock('@/lib/audio/tts-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audio/tts-providers')>()),
  generateTTS: mocks.generate,
}));
vi.mock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));

import {
  DELIVERY_MAPPING_CANDIDATES,
  DELIVERY_MODES,
  deliveryRequestFields,
  QUALIFIED_DELIVERY_ROUTES,
  type QualifiedDeliveryRoute,
} from '@/lib/audio/delivery-mapping';
import { sanitizeAudioProvenance } from '@/lib/types/action';
import { readSpeechConfig } from '@/lib/server/speech/config';
import {
  decideDelivery,
  deliveryControlsDigestOf,
  deliveryProvenanceFields,
  providerErrorFallback,
  withDeliveryProvenance,
} from '@/lib/server/speech/delivery-provenance';
import { computeFingerprint } from '@/lib/server/speech/fingerprint';
import { synthesizeNarration } from '@/lib/server/speech/narration-synthesis';
import { prepareNarration } from '@/lib/server/speech/prepare';
import type { SpeechAction } from '@/lib/types/action';

const LAYAN = '64a941ac-07ac-462c-a81c-008e353dd83e';
const ROUTES = {
  R1: { providerId: 'openai-tts', modelId: 'gpt-4o-mini-tts', voice: 'alloy', language: 'en' },
  R3: { providerId: 'cartesia-tts', modelId: 'sonic-3.6', voice: LAYAN, language: 'ar' },
  R6: {
    providerId: 'qwen-tts',
    modelId: 'qwen-audio-3.0-tts-plus',
    voice: 'longanlufeng',
    language: 'ar',
  },
  R7: {
    providerId: 'elevenlabs-tts',
    modelId: 'eleven_multilingual_v2',
    voice: 'EXAVITQu4vr4xnSDxMaL',
    language: 'ar',
  },
} as const;

const qualifiedLayan = (mode: QualifiedDeliveryRoute['mode']): QualifiedDeliveryRoute => ({
  providerId: 'cartesia-tts',
  modelId: 'sonic-3.6',
  voice: LAYAN,
  language: 'ar',
  mode,
});

function mp3For(text: string): Uint8Array {
  const letters = [...text].filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
  const frames = Math.ceil(letters / 16 / 0.024) + 2;
  const out = new Uint8Array(frames * 384);
  for (let i = 0; i < frames; i += 1) out.set([0xff, 0xf3, 0xc4, 0xc4], i * 384);
  return out;
}

beforeEach(() => {
  mocks.generate.mockReset().mockImplementation(async (_config: unknown, text: string) => ({
    audio: mp3For(text),
    format: 'mp3',
    completed: true,
  }));
});

/** Today's provenance for a routed Cartesia line (Layan, configured route), mode off. */
async function todaysProvenance() {
  const config = readSpeechConfig({});
  const action: SpeechAction = { id: 'a1', type: 'speech', text: 'نطرح ثلاثة من الطرفين.' };
  const prepared = await prepareNarration({
    text: action.text,
    stage: { language: 'ar', subjectCode: 'MATH' },
    stageId: 'stage-1',
    config,
    fallback: { providerId: 'openai-tts', modelId: 'gpt-4o-mini-tts', voice: 'alloy', speed: 1 },
    governedCredentials: () => ({ available: true, apiKey: 'k' }),
    route: {
      routeId: 'configured',
      providerId: 'cartesia-tts',
      modelId: 'sonic-3.6',
      voiceId: LAYAN,
      language: 'ar',
    },
  });
  const outcome = await synthesizeNarration({
    action,
    stageId: 'stage-1',
    plan: prepared.plan,
    profile: prepared.profile,
    config,
    reason: 'initial',
    entry: 'batch',
    persist: { kind: 'none' },
    recordUsage: false,
  });
  expect(outcome.outcome).toBe('generated');
  return { provenance: outcome.provenance!, prepared };
}

describe('WP4-T1 mapping table: data only, plain while nothing is qualified', () => {
  it('the qualified-modes table is empty (WP3-T1: every mode Not Evaluated)', () => {
    expect(QUALIFIED_DELIVERY_ROUTES).toEqual([]);
    expect(Object.isFrozen(QUALIFIED_DELIVERY_ROUTES)).toBe(true);
  });

  it('every mode on every route family returns null (plain)', () => {
    for (const route of Object.values(ROUTES)) {
      for (const mode of DELIVERY_MODES) {
        expect(deliveryRequestFields({ ...route, mode }), `${route.providerId}/${mode}`).toBeNull();
      }
    }
  });

  it('every candidate cell is Not Evaluated and never touches the transcript', () => {
    for (const [family, cells] of Object.entries(DELIVERY_MAPPING_CANDIDATES)) {
      for (const mode of DELIVERY_MODES) {
        const cell = cells[mode];
        expect(cell.observed, `${family}/${mode}`).toBe('not-evaluated');
        const keys = JSON.stringify(cell.fields ?? {});
        expect(keys).not.toMatch(/transcript|"text"|"input"|<break/);
      }
    }
  });

  it('with a test-only qualified set, the candidate fields appear for that exact route only', () => {
    const qualified = [qualifiedLayan('enthusiasm')];
    expect(deliveryRequestFields({ ...ROUTES.R3, mode: 'enthusiasm' }, qualified)).toEqual({
      generation_config: { speed: 1.08, volume: 1.1 },
    });
    // Another voice on the same model, or another mode, stays plain.
    expect(
      deliveryRequestFields({ ...ROUTES.R3, voice: 'other', mode: 'enthusiasm' }, qualified),
    ).toBeNull();
    expect(deliveryRequestFields({ ...ROUTES.R3, mode: 'calmness' }, qualified)).toBeNull();
  });

  it('Arabic Cartesia curiosity and every emphasis cell stay plain even when qualified', () => {
    expect(
      deliveryRequestFields({ ...ROUTES.R3, mode: 'curiosity' }, [qualifiedLayan('curiosity')]),
    ).toBeNull();
    expect(
      deliveryRequestFields({ ...ROUTES.R3, mode: 'emphasis' }, [qualifiedLayan('emphasis')]),
    ).toBeNull();
    expect(
      deliveryRequestFields({ ...ROUTES.R3, language: 'en', mode: 'curiosity' }, [
        { ...qualifiedLayan('curiosity'), language: 'en' },
      ]),
    ).toEqual({ generation_config: { speed: 1.0, emotion: 'curious' } });
  });

  it('the real Cartesia adapter body is unchanged by the mapping (no adapter reads it)', async () => {
    const { generateTTS } = await vi.importActual<typeof import('@/lib/audio/tts-providers')>(
      '@/lib/audio/tts-providers',
    );
    const fetchMock = vi.fn(async () => {
      throw new Error('captured');
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        generateTTS(
          {
            providerId: 'cartesia-tts',
            modelId: 'sonic-3.6',
            apiKey: 'k',
            voice: LAYAN,
            language: 'ar',
          },
          'نص',
        ),
      ).rejects.toThrow('captured');
    } finally {
      vi.unstubAllGlobals();
    }
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({
      body: `{"model_id":"sonic-3.6","transcript":"نص","voice":{"mode":"id","id":"${LAYAN}"},"language":"ar","output_format":{"container":"mp3","sample_rate":24000,"bit_rate":128000},"generation_config":{"speed":1}}`,
    });
  });
});

describe('WP4-T3 fallback decision', () => {
  it('no request → plain', () => {
    expect(decideDelivery({ ...ROUTES.R3, requestedMode: undefined })).toEqual({ kind: 'plain' });
    expect(decideDelivery({ ...ROUTES.R3, requestedMode: null })).toEqual({ kind: 'plain' });
  });

  it.each([
    ['R3 enthusiasm (volume is not sent by the Cartesia adapter)', ROUTES.R3, 'enthusiasm'],
    ['R3 curiosity (emotion English-only → no candidate)', ROUTES.R3, 'curiosity'],
    ['R3 emphasis (needs a span)', ROUTES.R3, 'emphasis'],
    ['R6 any mode (Qwen-Audio sends no instruction)', ROUTES.R6, 'calmness'],
    ['R7 ElevenLabs style/stability (fixed by the adapter)', ROUTES.R7, 'encouragement'],
    ['unknown mode id', ROUTES.R3, 'whisper'],
  ] as const)('unsupported-control: %s', (_name, route, mode) => {
    expect(decideDelivery({ ...route, requestedMode: mode })).toEqual({
      kind: 'fallback',
      requested: mode,
      reason: 'unsupported-control',
    });
  });

  it.each([
    ['R3 focused explanation (speed only)', ROUTES.R3, 'focused-explanation'],
    ['R3 definition pace (speed only)', ROUTES.R3, 'definition-pace'],
    ['R1 curiosity (OpenAI instructions are sent)', ROUTES.R1, 'curiosity'],
    ['R7 definition pace (ElevenLabs speed is sent)', ROUTES.R7, 'definition-pace'],
  ] as const)('unqualified: %s', (_name, route, mode) => {
    expect(decideDelivery({ ...route, requestedMode: mode })).toEqual({
      kind: 'fallback',
      requested: mode,
      reason: 'unqualified',
    });
  });

  it('mapped only with a (test-only) qualification, with a controls digest', () => {
    const decision = decideDelivery({ ...ROUTES.R3, requestedMode: 'reflection' }, [
      qualifiedLayan('reflection'),
    ]);
    expect(decision).toEqual({
      kind: 'mapped',
      mode: 'reflection',
      fields: { generation_config: { speed: 0.85 } },
      controlsDigest: deliveryControlsDigestOf({ generation_config: { speed: 0.85 } }),
    });
    expect(decision.kind === 'mapped' && providerErrorFallback(decision)).toEqual({
      kind: 'fallback',
      requested: 'reflection',
      reason: 'provider-error',
    });
  });
});

describe('WP4-T2 provenance: absent stays absent, today byte-identical', () => {
  it('no decision or a plain one returns the same object: serialization and keys unchanged', async () => {
    const { provenance } = await todaysProvenance();
    const before = JSON.stringify(provenance);
    const keys = Object.keys(provenance);
    for (const decision of [null, undefined, { kind: 'plain' } as const]) {
      const after = withDeliveryProvenance(provenance, decision);
      expect(after).toBe(provenance);
      expect(JSON.stringify(after)).toBe(before);
      expect(Object.keys(after)).toEqual(keys);
    }
    expect(
      Object.keys(provenance).some(
        (key) =>
          key.startsWith('delivery') && key !== 'deliveryDigest' && key !== 'deliveryProfile',
      ),
    ).toBe(false);
  });

  it('a fallback adds exactly three fields and keeps the plain fingerprint and digests', async () => {
    const { provenance, prepared } = await todaysProvenance();
    const decision = decideDelivery({ ...ROUTES.R3, requestedMode: 'calmness' });
    const stamped = withDeliveryProvenance(provenance, decision);
    expect(stamped).not.toBe(provenance);
    expect(stamped).toEqual({
      ...provenance,
      deliveryMode: 'fallback',
      deliveryRequested: 'calmness',
      deliveryFallbackReason: 'unsupported-control',
    });
    expect(stamped.fingerprint).toBe(prepared.plan.fingerprint);
    // The material inputs did not change, so recomputing gives the same hash.
    expect(
      computeFingerprint({
        originalText: 'نطرح ثلاثة من الطرفين.',
        preparedDigest: prepared.plan.preparedDigest,
        subjectCode: prepared.plan.subjectCode,
        language: prepared.plan.language,
        readingMode: prepared.plan.readingMode,
        providerId: prepared.profile.providerId,
        modelId: prepared.profile.modelId,
        voice: prepared.profile.voice,
        speed: prepared.profile.speed,
        responseFormat: prepared.plan.responseFormat,
        deliveryDigest: prepared.plan.deliveryDigest,
        ...deliveryProvenanceFields(decision),
      } as Parameters<typeof computeFingerprint>[0]),
    ).toBe(stamped.fingerprint);
  });

  it('old readers keep the fields (sanitizeAudioProvenance passes them through)', async () => {
    const { provenance } = await todaysProvenance();
    const stamped = withDeliveryProvenance(provenance, {
      kind: 'fallback',
      requested: 'calmness',
      reason: 'unqualified',
    });
    expect(sanitizeAudioProvenance(stamped)).toEqual(stamped);
    expect(sanitizeAudioProvenance(provenance)).toEqual(provenance);
  });

  it('a mapped mode carries its mode and controls digest (no fallback fields)', () => {
    expect(
      deliveryProvenanceFields({
        kind: 'mapped',
        mode: 'reflection',
        fields: { generation_config: { speed: 0.85 } },
        controlsDigest: 'abc',
      }),
    ).toEqual({ deliveryMode: 'reflection', deliveryControlsDigest: 'abc' });
  });
});

afterEach(() => vi.unstubAllGlobals());
