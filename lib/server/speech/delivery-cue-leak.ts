/**
 * GTP DG3-WP3 T3 — caption-leak validator: delivery or style markup must never reach
 * captions, subtitles or any learner-visible text.
 *
 * `SpeechAction.text` is **both** the caption and the TTS transcript, so a delivery cue
 * written into it is shown to the learner and, on Cartesia, interpreted by the provider
 * (`<break>` and friends are transcript tags [V-C4]). This module finds such cues and can
 * strip them while keeping every other character.
 *
 * Pure and **unwired** (prep §5.1): it is wired only into `g5.v16` validation, which is
 * Prep for TE-J (run decision F-01), so pinned versions stay byte-identical. Wiring it
 * log-only on pinned versions is an owner input under DEC-15, not built.
 *
 * Not checked on purpose: English mode words used as ordinary vocabulary ("curiosity" in
 * an English lesson), and «» quotation marks.
 */
import { DELIVERY_INSTRUCTIONS_AR_SA_V1 } from './delivery-instructions';

export type DeliveryCueLeakKind =
  | 'cartesia-tag'
  | 'ssml'
  | 'bracket-audio-tag'
  | 'arabic-stage-direction'
  | 'delivery-field'
  | 'instruction-fragment';

export interface DeliveryCueLeak {
  kind: DeliveryCueLeakKind;
  /** UTF-16 offsets into the checked text, `end` exclusive. */
  start: number;
  end: number;
  match: string;
}

/** Cartesia Sonic-3 transcript tags, case-insensitive, any spacing, open/close/self-closing. */
const CARTESIA_TAG = /<\s*\/?\s*(?:break|speed|volume|emotion|spell)\b[^<>]*>/giu;

/** SSML elements (Azure-style); never valid in narration text. */
const SSML_TAG = /<\s*\/?\s*(?:speak|prosody|emphasis|say-as|phoneme|sub|audio|mark)\b[^<>]*>/giu;

/** An ElevenLabs-style audio tag: one to three Latin words in square brackets. */
const BRACKET_AUDIO_TAG = /\[\s*[A-Za-z]+(?:[\s-]+[A-Za-z]+){0,2}\s*\]/gu;

/** Arabic voice directions an LLM may write: a cue stem inside ( ) or [ ]. */
const ARABIC_CUE_STEMS = [
  'بحماس',
  'بهدوء',
  'بنبرة',
  'بصوت',
  'بتأكيد',
  'بفضول',
  'بتشجيع',
  'بتأمل',
  'يهمس',
  'همسًا',
  'همساً',
  'همسا',
  'بحزم',
];
const ARABIC_STAGE_DIRECTION = new RegExp(
  `[(\\[][^()\\[\\]]{0,60}?(?:${ARABIC_CUE_STEMS.join('|')})[^()\\[\\]]{0,60}?[)\\]]`,
  'gu',
);

/** Mode ids the delivery field could carry (DG3 modes plus common provider emotion words). */
const MODE_WORDS = [
  'curiosity',
  'curious',
  'enthusiasm',
  'excited',
  'focused-explanation',
  'focused',
  'emphasis',
  'calmness',
  'calm',
  'encouragement',
  'discovery',
  'reflection',
  'definition-pace',
];

/** A structured delivery field that leaked into text. */
const DELIVERY_FIELD_PATTERNS: readonly RegExp[] = [
  /\bdelivery(?:Mode)?\s*["']?\s*[:=]/giu,
  /["']mode["']\s*:/giu,
  new RegExp(`\\{[^{}]*\\b(?:${MODE_WORDS.join('|')})\\b[^{}]*\\}`, 'giu'),
];

const WINDOW = 6;

interface WordToken {
  word: string;
  start: number;
  end: number;
}

function wordsOf(text: string): WordToken[] {
  const out: WordToken[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    out.push({
      word: match[0].toLowerCase().replace(/’/g, "'"),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return out;
}

function windowsOf(text: string): Set<string> {
  const words = wordsOf(text).map((token) => token.word);
  const windows = new Set<string>();
  for (let i = 0; i + WINDOW <= words.length; i += 1) {
    windows.add(words.slice(i, i + WINDOW).join(' '));
  }
  return windows;
}

/** Today's governed instruction text; qualified modes' instruction texts join it later. */
const DEFAULT_INSTRUCTION_TEXTS: readonly string[] = [DELIVERY_INSTRUCTIONS_AR_SA_V1];

function instructionFragments(text: string, instructionTexts: readonly string[]) {
  const windows = new Set<string>();
  for (const instruction of instructionTexts) {
    for (const window of windowsOf(instruction)) windows.add(window);
  }
  const tokens = wordsOf(text);
  const leaks: DeliveryCueLeak[] = [];
  for (let i = 0; i + WINDOW <= tokens.length; i += 1) {
    const slice = tokens.slice(i, i + WINDOW);
    if (!windows.has(slice.map((token) => token.word).join(' '))) continue;
    const start = slice[0]!.start;
    let end = slice[WINDOW - 1]!.end;
    // The leaked sentence's own closing punctuation goes with it.
    while (end < text.length && /[.,;:!?]/u.test(text[end]!)) end += 1;
    const previous = leaks[leaks.length - 1];
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end);
      previous.match = text.slice(previous.start, previous.end);
    } else {
      leaks.push({ kind: 'instruction-fragment', start, end, match: text.slice(start, end) });
    }
  }
  return leaks;
}

function regexLeaks(text: string, kind: DeliveryCueLeakKind, pattern: RegExp): DeliveryCueLeak[] {
  const leaks: DeliveryCueLeak[] = [];
  for (const match of text.matchAll(pattern)) {
    leaks.push({ kind, start: match.index, end: match.index + match[0].length, match: match[0] });
  }
  return leaks;
}

export interface DeliveryCueLeakOptions {
  /** Instruction texts whose 6-word windows must never appear (default: today's governed text). */
  instructionTexts?: readonly string[];
}

/** Every delivery-cue leak in `text`, ordered by position (spans may overlap across kinds). */
export function findDeliveryCueLeaks(
  text: string,
  options: DeliveryCueLeakOptions = {},
): DeliveryCueLeak[] {
  if (!text) return [];
  const leaks = [
    ...regexLeaks(text, 'cartesia-tag', CARTESIA_TAG),
    ...regexLeaks(text, 'ssml', SSML_TAG),
    ...regexLeaks(text, 'bracket-audio-tag', BRACKET_AUDIO_TAG),
    ...regexLeaks(text, 'arabic-stage-direction', ARABIC_STAGE_DIRECTION),
    ...DELIVERY_FIELD_PATTERNS.flatMap((pattern) => regexLeaks(text, 'delivery-field', pattern)),
    ...instructionFragments(text, options.instructionTexts ?? DEFAULT_INSTRUCTION_TEXTS),
  ];
  return leaks.sort((a, b) => a.start - b.start || b.end - a.end);
}

export interface StrippedDeliveryCues {
  text: string;
  leaks: DeliveryCueLeak[];
}

/**
 * Remove every leaked cue span and keep every other character; the single space left
 * where a cue sat between two spaces is collapsed so no double space is introduced.
 * `leaks.length > 0` is the "flag the scene for review" signal.
 */
export function stripDeliveryCueLeaks(
  text: string,
  options: DeliveryCueLeakOptions = {},
): StrippedDeliveryCues {
  const leaks = findDeliveryCueLeaks(text, options);
  if (leaks.length === 0) return { text, leaks };
  const ranges: Array<{ start: number; end: number }> = [];
  for (const leak of leaks) {
    const last = ranges[ranges.length - 1];
    if (last && leak.start <= last.end) last.end = Math.max(last.end, leak.end);
    else ranges.push({ start: leak.start, end: leak.end });
  }
  let out = '';
  let cursor = 0;
  for (const range of ranges) {
    let start = range.start;
    const end = range.end;
    // A cue between two spaces leaves one space, not two.
    if (start > 0 && text[start - 1] === ' ' && text[end] === ' ') start -= 1;
    out += text.slice(cursor, start);
    cursor = end;
  }
  out += text.slice(cursor);
  return { text: out, leaks };
}

/** Leaks across a scene's speech actions (the captions/subtitles source). */
export function findSpeechActionCueLeaks(
  actions: ReadonlyArray<{ id?: string; type?: string; text?: unknown }>,
  options: DeliveryCueLeakOptions = {},
): Array<{ actionId: string | null; leaks: DeliveryCueLeak[] }> {
  const out: Array<{ actionId: string | null; leaks: DeliveryCueLeak[] }> = [];
  for (const action of actions) {
    if (action.type !== 'speech' || typeof action.text !== 'string') continue;
    const leaks = findDeliveryCueLeaks(action.text, options);
    if (leaks.length > 0) out.push({ actionId: action.id ?? null, leaks });
  }
  return out;
}
