/**
 * GTP DG3-WP1 T4: the expressive capability inventory must match what our adapters really
 * send. Each family's adapter (`generateTTS`, unmocked) is driven with a non-default speed,
 * a delivery instruction and a language; the first request is captured and refused. A
 * control marked `adapterSends` must be in the body, one marked not sent must be absent,
 * and the body's full field set is pinned so an unlisted field fails here first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TTS_PROVIDERS } from '@/lib/audio/constants';
import {
  resolveTeachingTtsRoute,
  teachingTtsCatalogVoices,
} from '@/lib/audio/teaching-tts-routing';
import { generateTTS } from '@/lib/audio/tts-providers';
import type { TTSModelConfig } from '@/lib/audio/types';
import {
  EXPRESSIVE_CAPABILITY_INVENTORY,
  EXPRESSIVE_CONTROLS,
  expressiveCapabilityFor,
  type ExpressiveFamilyId,
} from '@/lib/server/speech/expressive-capabilities';
import { providerCapability } from '@/lib/server/speech/provider-capabilities';

class Captured extends Error {}
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => {
    throw new Captured('captured');
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const FAMILY_CONFIG: Record<ExpressiveFamilyId, Omit<TTSModelConfig, 'speed'>> = {
  'openai-gpt-4o-mini-tts': {
    providerId: 'openai-tts',
    modelId: 'gpt-4o-mini-tts',
    apiKey: 'k',
    voice: 'alloy',
  },
  'cartesia-sonic': {
    providerId: 'cartesia-tts',
    modelId: 'sonic-3.6',
    apiKey: 'k',
    voice: '64a941ac-07ac-462c-a81c-008e353dd83e',
  },
  'qwen-audio-synthesizer': {
    providerId: 'qwen-tts',
    modelId: 'qwen-audio-3.0-tts-plus',
    apiKey: 'k',
    voice: 'longanlufeng',
  },
  'qwen3-tts-flash': {
    providerId: 'qwen-tts',
    modelId: 'qwen3-tts-flash',
    apiKey: 'k',
    voice: 'Cherry',
  },
  elevenlabs: {
    providerId: 'elevenlabs-tts',
    modelId: 'eleven_multilingual_v2',
    apiKey: 'k',
    voice: 'EXAVITQu4vr4xnSDxMaL',
  },
};

/** The full field set (dot paths) each adapter sends with speed, instructions and language set. */
const PINNED_FIELDS: Record<ExpressiveFamilyId, string[]> = {
  'openai-gpt-4o-mini-tts': ['input', 'instructions', 'model', 'speed', 'voice'],
  'cartesia-sonic': [
    'generation_config.speed',
    'language',
    'model_id',
    'output_format.bit_rate',
    'output_format.container',
    'output_format.sample_rate',
    'transcript',
    'voice.id',
    'voice.mode',
  ],
  'qwen-audio-synthesizer': ['input.text', 'input.voice', 'model'],
  'qwen3-tts-flash': [
    'input.language_type',
    'input.text',
    'input.voice',
    'model',
    'parameters.rate',
  ],
  elevenlabs: [
    'model_id',
    'text',
    'voice_settings.similarity_boost',
    'voice_settings.speed',
    'voice_settings.stability',
  ],
};

function paths(value: unknown, prefix = ''): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) =>
    paths(entry, prefix ? `${prefix}.${key}` : key),
  );
}

function at(body: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined,
      body,
    );
}

async function sentBody(config: TTSModelConfig): Promise<Record<string, unknown>> {
  fetchMock.mockClear();
  await expect(generateTTS(config, 'نص تجريبي')).rejects.toBeInstanceOf(Captured);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
}

const expressiveInput = { speed: 0.85, instructions: 'Speak warmly.', language: 'ar-SA' };

describe('inventory ↔ adapters (lib/audio/tts-providers.ts)', () => {
  it.each(EXPRESSIVE_CAPABILITY_INVENTORY.map((family) => [family.id, family] as const))(
    '%s: each control is in the body exactly when the inventory says the adapter sends it',
    async (id, family) => {
      const body = await sentBody({ ...FAMILY_CONFIG[id], ...expressiveInput });
      expect(paths(body).sort()).toEqual([...PINNED_FIELDS[id]].sort());
      for (const control of EXPRESSIVE_CONTROLS) {
        const cell = family.controls[control];
        if (cell.requestField === null) continue;
        expect(at(body, cell.requestField) !== undefined, `${id}.${control}`).toBe(
          cell.adapterSends && !cell.teachingOnly,
        );
      }
      expect(family.model.test(FAMILY_CONFIG[id].modelId!)).toBe(true);
      expect(family.providerId).toBe(FAMILY_CONFIG[id].providerId);
    },
  );

  it.each(EXPRESSIVE_CAPABILITY_INVENTORY.map((family) => [family.id, family] as const))(
    '%s: the speed column matches whether a different speed changes the body',
    async (id, family) => {
      const slow = await sentBody({ ...FAMILY_CONFIG[id], speed: 0.85 });
      const plain = await sentBody({ ...FAMILY_CONFIG[id], speed: 1 });
      expect(JSON.stringify(slow) !== JSON.stringify(plain)).toBe(
        family.controls.speed.adapterSends,
      );
    },
  );

  it('every cell is Not Evaluated, and every family covers every control', () => {
    for (const family of EXPRESSIVE_CAPABILITY_INVENTORY) {
      expect(Object.keys(family.controls).sort()).toEqual([...EXPRESSIVE_CONTROLS].sort());
      for (const control of EXPRESSIVE_CONTROLS) {
        expect(family.controls[control].observed).toBe('not-evaluated');
      }
    }
  });

  it('no integrated varying expressive control today: no route reaches one with a varying value', () => {
    const varying = EXPRESSIVE_CAPABILITY_INVENTORY.flatMap((family) =>
      EXPRESSIVE_CONTROLS.filter(
        (control) => control !== 'language' && family.controls[control].routeReaches === 'yes',
      ).map((control) => `${family.id}.${control}`),
    );
    expect(varying).toEqual([]);
  });
});

describe('every Teaching Engine route has an inventory family', () => {
  it('the routing table (en, CHEMISTRY, MATH/PHYSICS/ARABIC/BIOLOGY)', () => {
    for (const input of [
      { language: 'en' },
      { language: 'ar', subjectCode: 'CHEMISTRY' },
      { language: 'ar', subjectCode: 'MATH' },
    ]) {
      const route = resolveTeachingTtsRoute(input)!;
      expect(
        expressiveCapabilityFor(route.providerId, route.modelId),
        JSON.stringify(input),
      ).not.toBeNull();
    }
  });

  it('every catalogue voice a superadmin may configure', () => {
    for (const providerId of ['openai-tts', 'cartesia-tts', 'qwen-tts'] as const) {
      for (const voice of teachingTtsCatalogVoices(providerId)) {
        expect(
          expressiveCapabilityFor(providerId, voice.modelId),
          `${providerId}/${voice.id}/${voice.modelId}`,
        ).not.toBeNull();
      }
    }
    expect(TTS_PROVIDERS['cartesia-tts'].defaultModelId).toBe('sonic-3.6');
  });
});

describe('R-125: the inventory is not the runtime capability table', () => {
  it('Qwen-Audio and ElevenLabs still have no provider-capabilities row (segmentation and governance unchanged)', () => {
    expect(providerCapability('qwen-tts', 'qwen-audio-3.0-tts-plus')).toBeNull();
    expect(providerCapability('qwen-tts', 'qwen3-tts-flash')).toBeNull();
    expect(providerCapability('elevenlabs-tts', 'eleven_multilingual_v2')).toBeNull();
    expect(providerCapability('cartesia-tts', 'sonic-3.6')).not.toBeNull();
    expect(providerCapability('openai-tts', 'gpt-4o-mini-tts')).not.toBeNull();
  });
});

it('uses only named teaching controls, preserving the Arabic transcript and SSE timing', async () => {
  const { teachingVoiceMode } = await import('@/lib/audio/delivery-mapping');
  const extra = {
    language: 'ar',
    providerOptions: { episodeWordTimestamps: true, instruction: 'ignore', volume: 2 },
    [teachingVoiceMode]: 'enthusiasm' as const,
  };
  const cartesia = await sentBody({ ...FAMILY_CONFIG['cartesia-sonic'], ...extra });
  expect(cartesia).toMatchObject({
    generation_config: { speed: 1.08, volume: 1.1 },
    add_timestamps: true,
  });
  const qwen = await sentBody({ ...FAMILY_CONFIG['qwen-audio-synthesizer'], ...extra });
  expect(qwen).toMatchObject({
    input: { instruction: 'بحماس ودفء', word_timestamp_enabled: true },
  });
  expect(
    await sentBody({ ...FAMILY_CONFIG['cartesia-sonic'], ...extra, language: 'en' }),
  ).not.toHaveProperty('generation_config.volume');
});
