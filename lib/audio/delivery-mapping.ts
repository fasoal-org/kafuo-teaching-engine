/**
 * GTP DG3-WP4 T1 — delivery-mode → provider request-field mapping, as data.
 *
 * **Nothing here is active.** Every value is a *candidate* to observe in the harness's
 * Phase B (owner batch a-DG3-2); every cell is Not Evaluated. `deliveryRequestFields`
 * returns `null` (plain, today's exact request) for every mode while
 * `QUALIFIED_DELIVERY_ROUTES` is empty, and it is empty until the owner signs the WP2
 * qualification report (b-DG3-4) and DEC-15. Only the listening preview can use candidates before qualification.
 *
 * Constraints (prep §5.3):
 * - a mapping never alters `SpeechAction.text`: no tag (`<break>`, `<emotion>` …) is ever
 *   inserted into the transcript, which is the caption source (FR-E2-02);
 * - on R8 a mode instruction would be appended to the governed Saudi delivery text, which
 *   changes `deliveryDigest`: allowed only for a qualified mode.
 *
 * Source: workspace `docs/frds/kafuo-global-teaching-performance-dg3-preparation-2026-12-04.md` §5.3.
 */

export const DELIVERY_MODES = [
  'curiosity',
  'enthusiasm',
  'focused-explanation',
  'emphasis',
  'calmness',
  'encouragement',
  'discovery',
  'reflection',
  'definition-pace',
] as const;

export type DeliveryMode = (typeof DELIVERY_MODES)[number];

export function isDeliveryMode(value: unknown): value is DeliveryMode {
  return typeof value === 'string' && (DELIVERY_MODES as readonly string[]).includes(value);
}

export type DeliveryMappingFamily =
  | 'cartesia-sonic'
  | 'openai-gpt-4o-mini-tts'
  | 'qwen-audio-synthesizer'
  | 'elevenlabs';

/** Controls a cell needs the adapter to send (names match `expressive-capabilities.ts`). */
export type DeliveryControl = 'speed' | 'volume' | 'emotion-style';

export interface DeliveryMappingCell {
  /** Candidate request fields (nested as the provider body nests them); `null` = plain. */
  fields: Readonly<Record<string, unknown>> | null;
  /** Controls these fields need; checked against the adapter's integrated column. */
  controls: readonly DeliveryControl[];
  observed: 'not-evaluated';
  note?: string;
}

const NE = 'not-evaluated' as const;

const plain = (note: string): DeliveryMappingCell => ({
  fields: null,
  controls: [],
  observed: NE,
  note,
});

const cartesia = (speed: number, volume?: number): DeliveryMappingCell => ({
  fields: { generation_config: volume === undefined ? { speed } : { speed, volume } },
  controls: volume === undefined ? ['speed'] : ['speed', 'volume'],
  observed: NE,
});

const openai = (instructions: string): DeliveryMappingCell => ({
  fields: { instructions },
  controls: ['emotion-style'],
  observed: NE,
  note: 'On R8 this would be appended to the governed Saudi delivery text (deliveryDigest changes).',
});

const qwen = (instruction: string): DeliveryMappingCell => ({
  fields: { input: { instruction } },
  controls: ['emotion-style'],
  observed: NE,
  note: 'Only if the a-DG3-2 probe shows an effect (F-4); verify model and voice support.',
});

const eleven = (settings: Record<string, number>): DeliveryMappingCell => ({
  fields: { voice_settings: settings },
  controls:
    'speed' in settings && Object.keys(settings).length === 1 ? ['speed'] : ['emotion-style'],
  observed: NE,
});

const EMPHASIS_NEEDS_SPAN =
  'Needs a span (which phrase); not representable without a span field → plain.';

/**
 * Candidate table (prep §5.3). Arabic curiosity uses pacing because the vendor
 * documents emotion for English only [V-C3]; `CARTESIA_ENGLISH_ONLY` holds the English cell.
 */
export const DELIVERY_MAPPING_CANDIDATES: Readonly<
  Record<DeliveryMappingFamily, Readonly<Record<DeliveryMode, DeliveryMappingCell>>>
> = Object.freeze({
  'cartesia-sonic': {
    curiosity: cartesia(1.03),
    enthusiasm: cartesia(1.08, 1.1),
    'focused-explanation': cartesia(0.9),
    emphasis: cartesia(0.93, 1.08), // Whole sentence only, never a guessed word span.
    calmness: cartesia(0.88, 0.95),
    encouragement: cartesia(1.0, 1.05),
    discovery: {
      ...cartesia(0.95),
      note: '<break> is never inserted (caption-leak rule).',
    },
    reflection: cartesia(0.85),
    'definition-pace': cartesia(0.85),
  },
  'openai-gpt-4o-mini-tts': {
    curiosity: openai('curious, inviting, a light rise on questions'),
    enthusiasm: openai('warm, energetic, upbeat'),
    'focused-explanation': openai('steady, deliberate, clear'),
    emphasis: plain(EMPHASIS_NEEDS_SPAN),
    calmness: openai('calm, unhurried, reassuring'),
    encouragement: openai('warm, encouraging, kind'),
    discovery: openai('intrigued, gently surprised'),
    reflection: openai('thoughtful, slower, with pauses'),
    'definition-pace': openai('slower and precise'),
  },
  'qwen-audio-synthesizer': {
    curiosity: qwen('بنبرة فضول وتساؤل'),
    enthusiasm: qwen('بحماس ودفء'),
    'focused-explanation': qwen('بهدوء ووضوح وببطء'),
    emphasis: qwen('أكّد الفكرة بوضوح دون مبالغة'),
    calmness: qwen('بهدوء وطمأنينة'),
    encouragement: qwen('بتشجيع ولطف'),
    discovery: qwen('بدهشة واكتشاف'),
    reflection: qwen('بتأمل وتمهّل'),
    'definition-pace': qwen('ببطء ووضوح'),
  },
  elevenlabs: {
    curiosity: eleven({ stability: 0.4, style: 0.2 }),
    enthusiasm: eleven({ stability: 0.35, style: 0.3 }),
    'focused-explanation': eleven({ speed: 0.9 }),
    emphasis: plain(EMPHASIS_NEEDS_SPAN),
    calmness: eleven({ stability: 0.6 }),
    encouragement: eleven({ stability: 0.45, style: 0.2 }),
    discovery: eleven({ stability: 0.4 }),
    reflection: eleven({ speed: 0.9 }),
    'definition-pace': eleven({ speed: 0.85 }),
  },
});

/** Cartesia's English-voice curiosity cell (emotion is documented for English only). */
export const CARTESIA_ENGLISH_ONLY: Readonly<Partial<Record<DeliveryMode, DeliveryMappingCell>>> =
  Object.freeze({
    curiosity: {
      fields: { generation_config: { speed: 1.0, emotion: 'curious' } },
      controls: ['speed', 'emotion-style'],
      observed: NE,
    },
  });

/** Text shaping that needs no request change (always available; prep §5.3 last column). */
export const DELIVERY_TEXT_SHAPING: Readonly<Record<DeliveryMode, string | null>> = Object.freeze({
  curiosity: 'Question marks (already authored)',
  enthusiasm: 'Exclamation (authored)',
  'focused-explanation': 'Commas between steps',
  emphasis: 'Authored word order («المهم هنا: …»)',
  calmness: 'Short sentences',
  encouragement: null,
  discovery: 'Pause by punctuation («…:»)',
  reflection: 'Comma before the question',
  'definition-pace': null,
});

export function deliveryMappingFamily(
  providerId: string,
  modelId: string,
): DeliveryMappingFamily | null {
  if (providerId === 'cartesia-tts' && /^sonic-\d/.test(modelId)) return 'cartesia-sonic';
  if (providerId === 'openai-tts' && /^gpt-4o-mini-tts/.test(modelId))
    return 'openai-gpt-4o-mini-tts';
  if (providerId === 'qwen-tts' && /^qwen-audio-3\.0-tts-/.test(modelId))
    return 'qwen-audio-synthesizer';
  if (providerId === 'elevenlabs-tts' && /^eleven_/.test(modelId)) return 'elevenlabs';
  return null;
}

function languageFamily(language: string | null | undefined): string | null {
  const value = language?.trim().toLowerCase();
  return value ? (value.split(/[-_]/)[0] ?? null) : null;
}

/**
 * The candidate cell for a route and mode, ignoring qualification (Phase B planning and
 * the fallback decision). `null` when the route has no mapping family.
 */
export function deliveryCandidate(input: {
  providerId: string;
  modelId: string;
  language: string | null | undefined;
  mode: DeliveryMode;
}): DeliveryMappingCell | null {
  const family = deliveryMappingFamily(input.providerId, input.modelId);
  if (!family) return null;
  if (family === 'cartesia-sonic' && languageFamily(input.language) === 'en') {
    const english = CARTESIA_ENGLISH_ONLY[input.mode];
    if (english) return english;
  }
  return DELIVERY_MAPPING_CANDIDATES[family][input.mode];
}

/**
 * One qualified exact route × mode (prep §4.5: qualification is per
 * provider, model, voice, endpoint and language; the endpoint follows the model here).
 */
export interface QualifiedDeliveryRoute {
  providerId: string;
  modelId: string;
  voice: string;
  language: 'ar' | 'en';
  mode: DeliveryMode;
}

/**
 * The qualified-modes table (DG3-WP3 T1). **Empty**: no listening evidence exists, so every
 * mode is Not Evaluated. Filled only from the owner-signed WP2 report (b-DG3-4) and DEC-15.
 */
export const QUALIFIED_DELIVERY_ROUTES: readonly QualifiedDeliveryRoute[] = Object.freeze([]);

export interface DeliveryRouteInput {
  providerId: string;
  modelId: string;
  voice: string;
  language: string | null | undefined;
  mode: DeliveryMode;
}

export function isQualifiedDelivery(
  input: DeliveryRouteInput,
  qualified: readonly QualifiedDeliveryRoute[] = QUALIFIED_DELIVERY_ROUTES,
): boolean {
  const language = languageFamily(input.language);
  return qualified.some(
    (row) =>
      row.providerId === input.providerId &&
      row.modelId === input.modelId &&
      row.voice === input.voice &&
      row.language === language &&
      row.mode === input.mode,
  );
}

/**
 * The request fields for a delivery mode on one exact route, or `null` = plain (today's
 * exact request). Non-null only for a qualified route × mode whose candidate has fields.
 * `qualified` exists for tests; production callers never pass it.
 */
export function deliveryRequestFields(
  input: DeliveryRouteInput,
  qualified: readonly QualifiedDeliveryRoute[] = QUALIFIED_DELIVERY_ROUTES,
): Readonly<Record<string, unknown>> | null {
  if (!isQualifiedDelivery(input, qualified)) return null;
  return deliveryCandidate(input)?.fields ?? null;
}

// Symbol keys cannot be supplied via JSON providerOptions. The adapter resolves
// only reviewed constants, never strings taken from a lesson as instructions.
export const teachingVoiceMode = Symbol('teachingVoiceMode');

export function teachingVoiceControls(config: {
  providerId: string;
  modelId?: string;
  language?: string;
  [teachingVoiceMode]?: DeliveryMode;
}) {
  const mode = config[teachingVoiceMode];
  if (!isDeliveryMode(mode) || languageFamily(config.language) !== 'ar') return {};
  const fields = deliveryCandidate({
    ...config,
    modelId: config.modelId ?? '',
    language: config.language,
    mode,
  })?.fields;
  const cartesia = fields?.generation_config as { speed: number; volume?: number } | undefined;
  const instruction = (fields?.input as { instruction?: string } | undefined)?.instruction;
  return { cartesia, instruction };
}
