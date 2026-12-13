/**
 * GTP DG3-WP1 T4 — expressive capability inventory (documented / integrated / observed).
 *
 * Data only. It is deliberately **separate** from `provider-capabilities.ts` (run decision
 * R-125, prep F-8): that table decides segmentation and the governed profile, so adding a
 * Qwen-Audio or ElevenLabs row there would change production narration. Nothing on the
 * synthesis path reads this module; the DG3 harness and the delivery mapping do.
 *
 * Columns, per adapter family and control:
 * - `documented`: what the vendor page fetched on 5 Dec 2026 states (prep §8 refs).
 *   "Not documented" means not stated on the fetched page, never "unsupported".
 * - `adapterSends` / `requestField`: what our adapter in `lib/audio/tts-providers.ts`
 *   actually writes. A test (`tests/speech/expressive-capabilities.test.ts`) drives the
 *   real adapters and fails when this column and the request body disagree.
 * - `routeReaches`: whether a Teaching Engine narration route delivers a *varying* value
 *   to that field today (`default-only` = sent, but generated lessons always send the
 *   default, prep F-3).
 * - `observed`: always `not-evaluated` until the harness run (a-DG3-1/2) and the listening
 *   sessions (b-DG3-2/3) score it.
 *
 * Source of every cell: workspace `docs/frds/kafuo-global-teaching-performance-dg3-preparation-2026-12-04.md` §1.2.
 */

export type ExpressiveControl =
  | 'speed'
  | 'pitch'
  | 'volume'
  | 'emotion-style'
  | 'pauses-ssml'
  | 'emphasis'
  | 'timestamps'
  | 'language';

export const EXPRESSIVE_CONTROLS: readonly ExpressiveControl[] = [
  'speed',
  'pitch',
  'volume',
  'emotion-style',
  'pauses-ssml',
  'emphasis',
  'timestamps',
  'language',
];

export type RouteReach = 'no' | 'default-only' | 'yes';

export interface ControlCapability {
  documented: string;
  /** Prep §8 vendor refs, e.g. `V-C1`; empty when the vendor page was not fetched. */
  vendorRefs: readonly string[];
  adapterSends: boolean;
  /**
   * The request-body path (dot-separated) of this control: the field the adapter writes
   * when `adapterSends`, or the vendor field it does NOT write otherwise. `null` when no
   * such field exists or the vendor page names none.
   */
  requestField: string | null;
  routeReaches: RouteReach;
  observed: 'not-evaluated';
  /** Code reference for the integrated column. */
  source: string;
  note?: string;
}

export type ExpressiveFamilyId =
  | 'openai-gpt-4o-mini-tts'
  | 'cartesia-sonic'
  | 'qwen-audio-synthesizer'
  | 'qwen3-tts-flash'
  | 'elevenlabs';

export type HarnessRouteCode = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7' | 'R8';

export interface ExpressiveAdapterFamily {
  id: ExpressiveFamilyId;
  providerId: string;
  model: RegExp;
  endpoint: string;
  /** Prep §1.1 routes that can reach this family (R7/R8 are conditional on EV-01). */
  routes: readonly HarnessRouteCode[];
  lifecycle?: string;
  controls: Readonly<Record<ExpressiveControl, ControlCapability>>;
}

const NE = 'not-evaluated' as const;

const none = (documented: string, vendorRefs: readonly string[], source: string) =>
  ({
    documented,
    vendorRefs,
    adapterSends: false,
    requestField: null,
    routeReaches: 'no',
    observed: NE,
    source,
  }) satisfies ControlCapability;

export const EXPRESSIVE_CAPABILITY_INVENTORY: readonly ExpressiveAdapterFamily[] = Object.freeze([
  {
    id: 'openai-gpt-4o-mini-tts',
    providerId: 'openai-tts',
    model: /^gpt-4o-mini-tts/,
    endpoint: 'POST {base}/audio/speech',
    routes: ['R1', 'R7', 'R8'],
    lifecycle: 'Deprecated; the vendor shuts it down on 6 Jan 2027 [V-O1] (prep F-5).',
    controls: {
      speed: {
        documented: '`speed` 0.25–4.0, default 1.0',
        vendorRefs: ['V-O2'],
        adapterSends: true,
        requestField: 'speed',
        routeReaches: 'default-only',
        observed: NE,
        source: 'tts-providers.ts generateOpenAITTS: speed: config.speed || 1.0',
        note: 'Generated lessons always send 1.0 (F-3); the live /api/generate/tts uses the client speed.',
      },
      pitch: none(
        'No parameter; intonation can be prompted through `instructions`',
        ['V-O1'],
        'not sent',
      ),
      volume: none('No parameter', ['V-O2'], 'not sent'),
      'emotion-style': {
        documented:
          '`instructions` controls accent, emotional range, intonation, impressions, speed, tone and whispering; not on tts-1 / tts-1-hd',
        vendorRefs: ['V-O1', 'V-O2'],
        adapterSends: true,
        requestField: 'instructions',
        routeReaches: 'no',
        observed: NE,
        source:
          'tts-providers.ts generateOpenAITTS: only when providerId is openai-tts and the model matches ^gpt-4o-mini-tts',
        note: 'Reached only by the governed Arabic profile (R8, dated snapshot, SCIENTIFIC_TTS_MODE=on) with the fixed Saudi delivery text; R1 English sends none (F-2).',
      },
      'pauses-ssml': none(
        'SSML not documented; punctuation only',
        ['V-O1'],
        'not sent; text punctuation only',
      ),
      emphasis: none('Only through `instructions`', ['V-O1'], 'not sent'),
      timestamps: none(
        'Not documented for /audio/speech; SSE carries audio deltas and usage',
        ['V-O2'],
        'readOpenAISpeechStream reads usage only',
      ),
      language: none(
        'No language parameter documented',
        ['V-O2'],
        'not sent; the voice and text carry the language',
      ),
    },
  },
  {
    id: 'cartesia-sonic',
    providerId: 'cartesia-tts',
    model: /^sonic-\d/,
    endpoint: 'POST {base}/tts/bytes',
    routes: ['R2', 'R3', 'R4', 'R5', 'R7', 'R8'],
    controls: {
      speed: {
        documented:
          '`generation_config.speed` 0.6–1.5 on sonic-3+; inline `<speed ratio>` tag described as guidance',
        vendorRefs: ['V-C1', 'V-C4'],
        adapterSends: true,
        requestField: 'generation_config.speed',
        routeReaches: 'default-only',
        observed: NE,
        source: 'tts-providers.ts generateCartesiaTTS: clamped 0.6–1.5, generation_config:{speed}',
        note: 'Generated lessons always send 1.0 (F-3); the governed profile uses actionSpeed ?? 1.0.',
      },
      pitch: none('No pitch parameter', ['V-C1'], 'not sent'),
      volume: {
        documented: '`generation_config.volume` 0.5–2.0 and a `<volume ratio>` tag',
        vendorRefs: ['V-C1', 'V-C4'],
        adapterSends: false,
        requestField: 'generation_config.volume',
        routeReaches: 'no',
        observed: NE,
        source: 'tts-providers.ts generateCartesiaTTS: not sent',
      },
      'emotion-style': {
        documented:
          '`generation_config.emotion` (58 values); "Emotion tags are supported only for English"; beta; best on Emotive voices',
        vendorRefs: ['V-C3'],
        adapterSends: false,
        requestField: 'generation_config.emotion',
        routeReaches: 'no',
        observed: NE,
        source:
          'tts-providers.ts generateCartesiaTTS: not sent (no free-text delivery instructions)',
        note: 'The vendor excludes Arabic (F-1); every routed Cartesia voice is Arabic.',
      },
      'pauses-ssml': {
        documented:
          'Transcript tags <break>, <speed>, <volume>, <emotion>, <spell> (Sonic-3); punctuation advised first',
        vendorRefs: ['V-C4'],
        adapterSends: false,
        requestField: null,
        routeReaches: 'no',
        observed: NE,
        source: 'tts-providers.ts generateCartesiaTTS: transcript is SpeechAction text verbatim',
        note: 'Not used deliberately, but any tag inside the text is interpreted today: a caption-leak risk (delivery-cue-leak.ts).',
      },
      emphasis: none(
        'No direct emphasis control; only <spell> and the volume/speed tags',
        ['V-C4'],
        'not sent',
      ),
      timestamps: {
        documented:
          '/tts/bytes returns audio only; word/phoneme timestamps are on /tts/sse (add_timestamps)',
        vendorRefs: ['V-C1', 'V-C2'],
        adapterSends: false,
        requestField: 'add_timestamps',
        routeReaches: 'no',
        observed: NE,
        source: 'tts-providers.ts generateCartesiaTTS: endpoint /tts/bytes',
      },
      language: {
        documented: '`language` or `locale` (not both)',
        vendorRefs: ['V-C1'],
        adapterSends: true,
        requestField: 'language',
        routeReaches: 'yes',
        observed: NE,
        source:
          'tts-providers.ts generateCartesiaTTS: primary subtag of config.language; a routed profile carries the Stage language',
      },
    },
  },
  {
    id: 'qwen-audio-synthesizer',
    providerId: 'qwen-tts',
    model: /^qwen-audio-3\.0-tts-/,
    endpoint: 'POST {intl}/services/audio/tts/SpeechSynthesizer',
    routes: ['R6'],
    controls: {
      speed: {
        documented:
          'Model page: "tag control" for speaking rate and volume, no parameter named; the CosyVoice `rate` does not cover this model',
        vendorRefs: ['V-Q1', 'V-Q2'],
        adapterSends: false,
        requestField: null,
        routeReaches: 'no',
        observed: NE,
        source:
          'tts-providers.ts generateQwenAudioSynthesizerTTS: body {model, input:{text, voice}}; config.speed unused',
      },
      pitch: none(
        'Not on the model page; CosyVoice `pitch` does not cover this model',
        ['V-Q1', 'V-Q2'],
        'not sent',
      ),
      volume: none(
        'Model page: "tag control" for volume, no parameter named',
        ['V-Q1'],
        'not sent',
      ),
      'emotion-style': {
        documented:
          '"Voice Instructions: Supported"; "Emotion and Paralinguistic Tags: Supported"; the SDK passes `instruction`',
        vendorRefs: ['V-Q1'],
        adapterSends: false,
        requestField: 'instruction',
        routeReaches: 'no',
        observed: NE,
        source:
          'tts-providers.ts generateQwenAudioSynthesizerTTS: not sent; its comment says the model ignores instructions',
        note: 'Vendor page and code comment disagree (F-4); the a-DG3-2 probe decides. Body placement of `instruction` is not documented on the fetched page.',
      },
      'pauses-ssml': none(
        'Not documented for this model; CosyVoice enable_ssml does not cover it',
        ['V-Q2'],
        'not sent',
      ),
      emphasis: none('Not documented', ['V-Q1'], 'not sent'),
      timestamps: none(
        '`word_timestamp_enabled` documented for CosyVoice streaming only',
        ['V-Q2'],
        'non-streaming; audio URL download',
      ),
      language: none(
        'The voice carries the language',
        ['V-Q1'],
        'not sent (no language_type on this endpoint)',
      ),
    },
  },
  {
    id: 'qwen3-tts-flash',
    providerId: 'qwen-tts',
    model: /^qwen3-tts/,
    endpoint: 'POST {base}/services/aigc/multimodal-generation/generation',
    routes: ['R7'],
    controls: {
      speed: {
        documented: 'Not fetched',
        vendorRefs: [],
        adapterSends: true,
        requestField: 'parameters.rate',
        routeReaches: 'default-only',
        observed: NE,
        source: 'tts-providers.ts generateQwenTTS: rate = round((speed − 1) × 500)',
      },
      pitch: none('Not fetched', [], 'not sent'),
      volume: none('Not fetched', [], 'not sent'),
      'emotion-style': none('Not fetched', [], 'not sent'),
      'pauses-ssml': none('Not fetched', [], 'not sent'),
      emphasis: none('Not fetched', [], 'not sent'),
      timestamps: none('Not fetched', [], 'not sent'),
      language: {
        documented: 'Not fetched',
        vendorRefs: [],
        adapterSends: true,
        requestField: 'input.language_type',
        routeReaches: 'no',
        observed: NE,
        source: "tts-providers.ts generateQwenTTS: language_type: 'Chinese' hard-coded",
        note: 'Unsuitable for Arabic narration by construction; listed only so EV-01 can rule R7 = Qwen3 flash out.',
      },
    },
  },
  {
    id: 'elevenlabs',
    providerId: 'elevenlabs-tts',
    model: /^eleven_/,
    endpoint: 'POST {base}/text-to-speech/{voice}?output_format=…',
    routes: ['R7'],
    controls: {
      speed: {
        documented: '`voice_settings.speed`, default 1; no range stated',
        vendorRefs: ['V-E1'],
        adapterSends: true,
        requestField: 'voice_settings.speed',
        routeReaches: 'default-only',
        observed: NE,
        source: 'tts-providers.ts generateElevenLabsTTS: clamped 0.7–1.2',
      },
      pitch: none('Not documented', ['V-E1'], 'not sent'),
      volume: none('Not documented', ['V-E1'], 'not sent'),
      'emotion-style': {
        documented:
          '`stability` (lower = broader emotional range), `style` (exaggeration, default 0), `use_speaker_boost`',
        vendorRefs: ['V-E1'],
        adapterSends: false,
        requestField: 'voice_settings.style',
        routeReaches: 'no',
        observed: NE,
        source:
          'tts-providers.ts generateElevenLabsTTS: stability 0.5 and similarity_boost 0.75 fixed; style not sent',
      },
      'pauses-ssml': none('Not documented on the convert page', ['V-E1'], 'not sent'),
      emphasis: none('Not documented', ['V-E1'], 'not sent'),
      timestamps: {
        documented:
          '`POST …/with-timestamps` returns alignment and normalized_alignment (per-character times)',
        vendorRefs: ['V-E2'],
        adapterSends: false,
        requestField: null,
        routeReaches: 'no',
        observed: NE,
        source: 'tts-providers.ts generateElevenLabsTTS: endpoint /text-to-speech/{voice}',
      },
      language: none('Not documented on the convert page', ['V-E1'], 'not sent'),
    },
  },
]);

/** The inventory family for a provider and model, or `null` when the inventory has none. */
export function expressiveCapabilityFor(
  providerId: string,
  modelId: string,
): ExpressiveAdapterFamily | null {
  return (
    EXPRESSIVE_CAPABILITY_INVENTORY.find(
      (family) => family.providerId === providerId && family.model.test(modelId),
    ) ?? null
  );
}

/** True when our adapter for this provider and model writes the control into the request. */
export function adapterSendsControl(
  providerId: string,
  modelId: string,
  control: ExpressiveControl,
): boolean {
  return expressiveCapabilityFor(providerId, modelId)?.controls[control].adapterSends ?? false;
}
