/**
 * GTP DG3-WP1 T2/T3: the voice route harness in dry-run mode. No network and no key: the
 * production path (prepareNarration → synthesizeNarration → our adapter) runs until the
 * adapter's first request, which the capture stub records and refuses.
 *
 * The expected request bodies are pinned literals read off the adapters in
 * `lib/audio/tts-providers.ts` (OpenAI, Cartesia, Qwen-Audio, Qwen3 flash, ElevenLabs);
 * only the script line is interpolated.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DELIVERY_INSTRUCTIONS_AR_SA_V1 } from '@/lib/server/speech/delivery-instructions';
import {
  buildBlindKit,
  dryRunCell,
  DRY_RUN_KEY,
  harnessSpeechConfig,
  HarnessRefusal,
  parseHarnessEvidence,
  planHarnessCells,
  resolveHarnessRoutes,
  runHarnessCli,
  withDryRunFetch,
  type HarnessCell,
  type HarnessEvidence,
  type HarnessRoute,
} from '@/scripts/gtp/dg3-voice-harness-core';
import { charCount, DG3_SCRIPT_SET, DG3_LEAK_PROBES } from '@/scripts/gtp/dg3-script-set';

const text = (id: string) => DG3_SCRIPT_SET.find((line) => line.id === id)!.text;
const REEM = '92f27ee5-d8b9-4c0a-a0c2-f401f6ab0a72';
const LAYAN = '64a941ac-07ac-462c-a81c-008e353dd83e';
const MAHMOUD = 'dabfb4a8-2b51-49de-a481-4a41dd206018';
const RASHID = '210a5bea-42fb-4542-858f-e451fd5e8957';

const cartesiaBody = (voice: string, line: string, speed = 1) =>
  `{"model_id":"sonic-3.6","transcript":"${line}","voice":{"mode":"id","id":"${voice}"},"language":"ar","output_format":{"container":"mp3","sample_rate":24000,"bit_rate":128000},"generation_config":{"speed":${speed}}}`;

function cellFor(route: HarnessRoute, lineId: string, value = 1): HarnessCell {
  const line = DG3_SCRIPT_SET.find((entry) => entry.id === lineId)!;
  return {
    cellId: `${route.code}-${lineId}-t1`,
    route: route.code,
    lineId,
    mode: line.mode,
    control: value === 1 ? 'plain' : 'speed',
    value,
    take: 1,
    chars: charCount(line.text),
    language: line.language,
  };
}

async function capture(
  code: HarnessRoute['code'],
  lineId: string,
  evidence: HarnessEvidence | null = null,
  value = 1,
) {
  const [route] = resolveHarnessRoutes([code], evidence);
  return dryRunCell(cellFor(route!, lineId, value), route!, harnessSpeechConfig(evidence));
}

/** Any network attempt outside the dry-run stub fails the test. */
const networkGuard = vi.fn(async () => {
  throw new Error('network call attempted');
});

beforeEach(() => {
  networkGuard.mockClear();
  vi.stubGlobal('fetch', networkGuard);
  // A key in the environment must never be read or emitted by a dry run.
  vi.stubEnv('TTS_CARTESIA_API_KEY', 'env-secret-cartesia');
  vi.stubEnv('TTS_OPENAI_API_KEY', 'env-secret-openai');
  vi.stubEnv('TTS_QWEN_API_KEY', 'env-secret-qwen');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('dry run: one captured request per route, byte-identical to the adapter body', () => {
  it('R1 OpenAI gpt-4o-mini-tts alloy (English)', async () => {
    const result = await capture('R1', 'E1');
    expect(result.request.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(result.request.method).toBe('POST');
    expect(result.request.bodyText).toBe(
      `{"model":"gpt-4o-mini-tts","input":"${text('E1')}","voice":"alloy","speed":1}`,
    );
    expect(result.requestCount).toBe(1);
  });

  it.each([
    ['R2', REEM],
    ['R3', LAYAN],
    ['R4', MAHMOUD],
    ['R5', RASHID],
  ] as const)('%s Cartesia sonic-3.6 /tts/bytes', async (code, voice) => {
    const result = await capture(code, 'M1a');
    expect(result.request.url).toBe('https://api.cartesia.ai/tts/bytes');
    expect(result.request.bodyText).toBe(cartesiaBody(voice, text('M1a')));
    expect(result.request.headers['Cartesia-Version']).toBe('2026-08-14');
    expect(result.requestCount).toBe(1);
  });

  it('R2 speed 0.85 reaches generation_config.speed', async () => {
    const result = await capture('R2', 'F1', null, 0.85);
    expect(result.request.bodyText).toBe(cartesiaBody(REEM, text('F1'), 0.85));
  });

  it('R6 Qwen-Audio 3.0 TTS Plus: {model, input:{text, voice}} only, international endpoint', async () => {
    const result = await capture('R6', 'M2a');
    expect(result.request.url).toBe(
      'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
    );
    expect(result.request.bodyText).toBe(
      `{"model":"qwen-audio-3.0-tts-plus","input":{"text":"${text('M2a')}","voice":"longanlufeng"}}`,
    );
    expect(result.requestCount).toBe(1);
  });

  it('R7 = ElevenLabs (EV-01 evidence): fixed voice settings, speed clamped', async () => {
    const result = await capture('R7', 'M3b', {
      environment: 'fixture',
      r7ProviderId: 'elevenlabs-tts',
    });
    expect(result.request.url).toBe(
      'https://api.elevenlabs.io/v1/text-to-speech/EXAVITQu4vr4xnSDxMaL?output_format=mp3_44100_128',
    );
    expect(result.request.bodyText).toBe(
      `{"text":"${text('M3b')}","model_id":"eleven_multilingual_v2","voice_settings":{"stability":0.5,"similarity_boost":0.75,"speed":1}}`,
    );
  });

  it('R7 = Qwen3 TTS Flash (EV-01 evidence): language_type is hard-coded Chinese', async () => {
    const result = await capture('R7', 'M3b', { environment: 'fixture', r7ProviderId: 'qwen-tts' });
    expect(result.request.url).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
    expect(result.request.bodyText).toBe(
      `{"model":"qwen3-tts-flash","input":{"text":"${text('M3b')}","voice":"Cherry","language_type":"Chinese"},"parameters":{"rate":0}}`,
    );
  });

  it('R8 governed default (Cartesia Reem id) under all-arabic scope', async () => {
    const evidence: HarnessEvidence = {
      environment: 'fixture',
      r8Live: true,
      speechEnv: { SCIENTIFIC_TTS_MODE: 'on', TTS_AR_PROFILE_SCOPE: 'all-arabic' },
    };
    const result = await capture('R8', 'M5a', evidence);
    expect(result.request.bodyText).toBe(cartesiaBody(REEM, text('M5a')));
    expect(result.plannedProvenance.governed).toBe(true);
    expect(result.plannedProvenance.planPath).toBe('general');
  });

  it('R8 governed OpenAI dated snapshot: the Saudi delivery instructions over SSE', async () => {
    const evidence: HarnessEvidence = {
      environment: 'fixture',
      r8Live: true,
      speechEnv: {
        SCIENTIFIC_TTS_MODE: 'on',
        TTS_AR_PROFILE_SCOPE: 'all-arabic',
        TTS_AR_PROVIDER: 'openai-tts',
        TTS_AR_MODEL: 'gpt-4o-mini-tts-2025-12-15',
        TTS_AR_VOICE: 'marin',
      },
    };
    const result = await capture('R8', 'M5a', evidence);
    expect(result.request.bodyText).toBe(
      JSON.stringify({
        model: 'gpt-4o-mini-tts-2025-12-15',
        input: text('M5a'),
        voice: 'marin',
        speed: 1,
        instructions: DELIVERY_INSTRUCTIONS_AR_SA_V1,
        response_format: 'mp3',
        stream_format: 'sse',
      }),
    );
    expect(result.plannedProvenance.deliveryProfile).toBe('ar-SA-saudi-edu-v1');
  });

  it('R8 is refused when the governed profile does not apply (scientific-subjects scope)', async () => {
    const evidence: HarnessEvidence = {
      environment: 'fixture',
      r8Live: true,
      speechEnv: { SCIENTIFIC_TTS_MODE: 'on' },
    };
    await expect(capture('R8', 'M5a', evidence)).rejects.toMatchObject({ code: 'r8-not-governed' });
  });

  it('planned provenance comes from the pure plan (fingerprint, digests, plan path)', async () => {
    const result = await capture('R6', 'F1');
    expect(result.plannedProvenance).toMatchObject({
      providerId: 'qwen-tts',
      modelId: 'qwen-audio-3.0-tts-plus',
      voice: 'longanlufeng',
      speed: 1,
      planPath: 'general',
      segments: 1,
      preparedChars: text('F1').length,
    });
    expect(String(result.plannedProvenance.fingerprint)).toMatch(/^fp1:/);
  });
});

describe('dry-run safety', () => {
  it('never carries a credential header, a key value or an env value', async () => {
    const results = [
      await capture('R1', 'E2'),
      await capture('R2', 'M2a'),
      await capture('R6', 'M2a'),
      await capture('R7', 'M2a', { environment: 'fixture', r7ProviderId: 'elevenlabs-tts' }),
    ];
    const serialized = JSON.stringify(results);
    for (const result of results) {
      const names = Object.keys(result.request.headers).map((name) => name.toLowerCase());
      expect(names).not.toContain('authorization');
      expect(names).not.toContain('xi-api-key');
    }
    expect(serialized).not.toContain(DRY_RUN_KEY);
    expect(serialized).not.toContain('env-secret');
    expect(networkGuard).not.toHaveBeenCalled();
  });

  it('restores globalThis.fetch after the run, also when the body throws', async () => {
    const before = globalThis.fetch;
    await expect(
      withDryRunFetch(async () => {
        expect(globalThis.fetch).not.toBe(before);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(globalThis.fetch).toBe(before);
  });
});

describe('cell plan and estimates (prep §2.5, §2.6)', () => {
  it('the script set totals: 27 Arabic lines = 1,973 characters, 8 English = 612', () => {
    const arabic = DG3_SCRIPT_SET.filter((line) => line.language === 'ar');
    const english = DG3_SCRIPT_SET.filter((line) => line.language === 'en');
    expect(arabic).toHaveLength(27);
    expect(english).toHaveLength(8);
    expect(arabic.reduce((sum, line) => sum + charCount(line.text), 0)).toBe(1973);
    expect(english.reduce((sum, line) => sum + charCount(line.text), 0)).toBe(612);
    expect(new Set(DG3_SCRIPT_SET.map((line) => line.status))).toEqual(
      new Set(['draft-pending-native-review']),
    );
  });

  it('Phase A on R1–R6, 2 takes, speeds 1/0.85/1.15: 26,562 Arabic + 2,448 English characters', () => {
    const routes = resolveHarnessRoutes(['R1', 'R2', 'R3', 'R4', 'R5', 'R6'], null);
    const plan = planHarnessCells({
      phase: 'A',
      routes,
      set: 'all',
      takes: 2,
      speeds: [1, 0.85, 1.15],
    });
    expect(plan.chars).toEqual({ ar: 26562, en: 2448 });
    // R6 sends no rate: its 11 F/Q/R lines × 2 speeds are skipped, never captured.
    expect(plan.skipped).toHaveLength(22);
    expect(new Set(plan.skipped.map((cell) => `${cell.route}:${cell.reason}`))).toEqual(
      new Set(['R6:adapter-sends-no-rate']),
    );
    expect(plan.cells.some((cell) => cell.route === 'R6' && cell.control === 'speed')).toBe(false);
  });

  it('R6 with --speeds 0.85 makes a skipped cell and no capture', () => {
    const routes = resolveHarnessRoutes(['R6'], null);
    const plan = planHarnessCells({ phase: 'A', routes, set: 'formula', takes: 1, speeds: [0.85] });
    expect(plan.cells.every((cell) => cell.control === 'plain')).toBe(true);
    expect(plan.skipped.map((cell) => cell.lineId)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
  });

  it('Phase B is refused: no adapter sends the mapped fields', () => {
    const routes = resolveHarnessRoutes(['R2'], null);
    expect(() =>
      planHarnessCells({ phase: 'B', routes, set: 'modes', takes: 2, speeds: [1] }),
    ).toThrow(/Phase B refused: mapping not built into any adapter/);
  });

  it('R7 and R8 are refused without --evidence', () => {
    expect(() => resolveHarnessRoutes(['R7'], null)).toThrow(HarnessRefusal);
    expect(() => resolveHarnessRoutes(['R8'], null)).toThrow(HarnessRefusal);
    expect(() =>
      resolveHarnessRoutes(['R8'], { environment: 'x', r8Live: true, speechEnv: {} }),
    ).toThrow(/SCIENTIFIC_TTS_MODE=on/);
  });

  it('evidence carrying a secret-named key is refused', () => {
    expect(() =>
      parseHarnessEvidence(
        JSON.stringify({ environment: 'x', speechEnv: { TTS_QWEN_API_KEY: 'v' } }),
      ),
    ).toThrow(/must not carry secrets/);
  });
});

describe('CLI', () => {
  let out: string;
  beforeEach(() => {
    out = mkdtempSync(join(tmpdir(), 'gtp-dg3-'));
  });
  afterEach(() => rmSync(out, { recursive: true, force: true }));

  const quiet = () => ({ log: vi.fn(), error: vi.fn() });

  it('dry run writes plan.json and one payload per cell, then exits 0', async () => {
    const io = quiet();
    const code = await runHarnessCli(
      ['--routes', 'R2', '--set', 'formula', '--takes', '1', '--run-id', 't1', '--out-root', out],
      io,
    );
    expect(code).toBe(0);
    const payloads = readFileSync(join(out, 't1', 'payloads.jsonl'), 'utf8')
      .trim()
      .split('\n');
    expect(payloads).toHaveLength(5);
    expect(payloads.every((row) => JSON.parse(row).requestCount === 1)).toBe(true);
    expect(payloads.join('\n')).not.toContain(DRY_RUN_KEY);
    const plan = JSON.parse(readFileSync(join(out, 't1', 'plan.json'), 'utf8'));
    expect(plan.mode).toBe('dry-run');
    expect(plan.scriptSetStatus).toBe('draft-pending-native-review');
    expect(networkGuard).not.toHaveBeenCalled();
  });

  it.each([
    [['--run']],
    [['--run', '--cap-usd', '2']],
    [['--run', '--cap-usd', '2', '--owner-yes', 'yes']],
    [['--run', '--cap-usd', '2', '--owner-yes', '2026-12-05 a-DG3-2']],
    [['--run', '--cap-usd', '0.0001', '--owner-yes', '2026-12-05 a-DG3-1']],
  ])('--run refuses before any request: %j', async (flags) => {
    const io = quiet();
    const code = await runHarnessCli(
      [
        '--routes',
        'R2',
        '--set',
        'formula',
        '--takes',
        '1',
        '--run-id',
        'live',
        '--out-root',
        out,
        ...flags,
      ],
      io,
    );
    expect(code).toBe(1);
    expect(networkGuard).not.toHaveBeenCalled();
    expect(existsSync(join(out, 'live', 'ledger.jsonl'))).toBe(false);
  });

  it('a route with no cost basis (R7 ElevenLabs) is refused for a live run', async () => {
    const evidence = join(out, 'ev01.json');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      evidence,
      JSON.stringify({ environment: 'fixture', r7ProviderId: 'elevenlabs-tts' }),
    );
    const io = quiet();
    const code = await runHarnessCli(
      [
        '--routes',
        'R7',
        '--set',
        'formula',
        '--takes',
        '1',
        '--evidence',
        evidence,
        '--out-root',
        out,
        '--run',
        '--cap-usd',
        '2',
        '--owner-yes',
        '2026-12-05 a-DG3-1',
      ],
      io,
    );
    expect(code).toBe(1);
    expect(String(io.error.mock.calls[0]?.[0])).toContain('no-cost-basis');
    expect(networkGuard).not.toHaveBeenCalled();
  });
});

describe('blind kit (Phase B sessions)', () => {
  const pairs = ['R2-M1a-t1', 'R2-M2a-t1', 'R3-M1a-t1', 'R3-M2a-t1'].map((key) => ({
    key,
    plainClip: `clips/${key}-plain.mp3`,
    mappedClip: `clips/${key}-mapped.mp3`,
    answer: { key },
  }));

  it('is deterministic for a seed and different for another seed', () => {
    expect(buildBlindKit(pairs, 7)).toEqual(buildBlindKit(pairs, 7));
    expect(buildBlindKit(pairs, 7).answerKey).not.toEqual(buildBlindKit(pairs, 8).answerKey);
  });

  it('index.html references only blind names, never the answer key or the clip sources', () => {
    const kit = buildBlindKit(pairs, 7);
    expect(kit.indexHtml).not.toContain('answer');
    expect(kit.indexHtml).not.toMatch(/plain|mapped|R2-|R3-/);
    expect(kit.indexHtml).toContain('P01-A.mp3');
    expect(kit.answerKey.map((entry) => entry.pair)).toEqual(['P01', 'P02', 'P03', 'P04']);
  });
});

describe('script set transcription (prep §2.5)', () => {
  const prep = resolve(
    process.cwd(),
    '..',
    'docs/frds/kafuo-global-teaching-performance-dg3-preparation-2026-12-04.md',
  );
  it.skipIf(!existsSync(prep))(
    'every line and leak probe is verbatim from the prep document',
    () => {
      const doc = readFileSync(prep, 'utf8');
      for (const line of DG3_SCRIPT_SET) expect(doc, line.id).toContain(`| ${line.text} |`);
      for (const probe of DG3_LEAK_PROBES.filter((entry) => entry.id !== 'L5')) {
        expect(doc, probe.id).toContain(probe.probe);
      }
    },
  );
});
