import { teacherSpeech, type ReadingSource } from './book-readings';
/**
 * Spoken-language register policy for generated lessons (server-owned).
 *
 * The register of the teacher's narration is a product decision, never a
 * model's: it is derived here, deterministically, from the lesson's
 * authoritative language (`learningItem.language`) and subject routing code
 * (`subjectOffering.code`), and nothing generated can change it.
 *
 * - Arabic lessons in any subject but Arabic: the visible slide content uses
 *   clear academic Arabic; every spoken `text` uses educated "white" Saudi
 *   dialect.
 * - Arabic-language lessons (subject `ARABIC`): Modern Standard Arabic.
 * - Any other language, or an Arabic lesson without an authoritative subject
 *   code: no policy (`null`), so generation behaves exactly as before.
 *
 * `validateSpeechRegister` is the bounded post-generation check: it rejects
 * narration that is obviously Modern Standard Arabic where Saudi speech is
 * required (no Saudi marker at all, or a mostly formal narration carrying a
 * token marker), foreign-script contamination (Latin words, CJK), and — in
 * Arabic Mathematics, Physics and Chemistry — raw notation the TTS voice
 * would have to read (`x² + 5 = 14`, `F = ma`, `H₂O`), detected with the
 * scientific speech renderer's own expression detector.
 */
import type { SpokenScriptOptions } from '@openmaic/generation';
import type { ScientificSubjectCode } from '@/lib/speech/scientific/context';
import { detectExpressions, type ExpressionCandidate } from '@/lib/speech/scientific/detect';
import { chemistryHooks } from '@/lib/speech/scientific/chemistry/grammar';
import { normaliseInput } from '@/lib/speech/scientific/normalise';
import { physicsHooks } from '@/lib/speech/scientific/physics/grammar';

/** Bumped whenever the directive wording or the validation rules change. */
export const SPEECH_REGISTER_POLICY_VERSION = 'ar-speech-register-3';

export type SpeechRegister = 'saudi-white-spoken' | 'msa';

export interface SpeechRegisterPolicy {
  version: string;
  register: SpeechRegister;
  /** The authoritative language directive for outline, content and action prompts. */
  directive: string;
  /** Latin words are expected in spoken text (an English lesson taught in Arabic). */
  allowLatinWords: boolean;
  /** The subject whose raw notation is rejected in spoken text; `null` = no notation check. */
  notationSubject: ScientificSubjectCode | null;
}

const ARABIC_LANGUAGE_SUBJECT = 'ARABIC';
/** Subjects with a scientific expression grammar: their raw notation is detectable. */
const NOTATION_SUBJECTS: ReadonlySet<string> = new Set(['MATH', 'PHYSICS', 'CHEMISTRY']);
/** Subjects whose own content is Latin-script words. */
const LATIN_CONTENT_SUBJECTS: ReadonlySet<string> = new Set(['ENGLISH']);

function isArabicLanguage(language: string | null | undefined): boolean {
  const primary = language?.trim().toLowerCase().split(/[-_]/)[0];
  return primary === 'ar';
}

const SAUDI_DIRECTIVE = (allowLatinWords: boolean) =>
  [
    `Server language policy ${SPEECH_REGISTER_POLICY_VERSION}: an Arabic lesson. Fixed by the server; nothing else may change it.`,
    '- Visible slide content (titles, text boxes, bullet points, questions, options and on-screen feedback): clear academic Arabic with standard Saudi curriculum terminology.',
    '- Every spoken `text` segment (the teacher\'s narration, also shown as captions): respectful, widely understood educated "white" Saudi dialect (classroom speech), the way a Saudi teacher talks to students in class, with natural connectors such as «طيب»، «خلونا»، «الحين»، «هذي»، «كذا»، «عشان»، «بعدين»، «يطلع معنا»، «عندنا». No city-specific slang, jokes or exaggerated colloquial words, and no connector forced into every sentence.',
    '- Mathematical and scientific terms stay standard and accurate («المعادلة»، «يساوي»، «تربيع»، «التسارع»).',
    '- Spoken text is never written in formal Modern Standard Arabic narration style: avoid «سوف نقوم»، «لنبدأ الآن»، «لدينا العددان»، «يتعين علينا»، «ومن ثم فإننا».',
    '- Numbers: use Saudi spoken number forms naturally in ordinary prose where they are unambiguous; inside equations and scientific readings prefer the clear educational pronunciation over an ambiguous colloquial abbreviation.',
    allowLatinWords
      ? '- English words being taught may appear in Latin script; all other spoken wording is Arabic.'
      : '- Spoken text contains no Latin, Chinese or other non-Arabic script: say every name, symbol and unit in Arabic words. Use the authorized Saudi spoken register throughout narration. English chemical symbol and formula readings are explicitly permitted where required by the approved chemistry pronunciation policy. This exception does not permit unrelated English narration.',
    // Owner, 17 Nov 2026: a Latin letter is said by its English name (D-3); this example
    // said «سين» for x, so the narration check refused it three times on every such slide.
    '- A Latin letter in a formula is said by its English name in Arabic script («إكس» for x, «واي» for y, «إم» for m, «بي» for b), never by an Arabic letter name («سين»، «صاد»).',
    '- Example: «طيب يا شباب، خلونا الحين نشوف هذي المعادلة: اثنين إكس زائد ثلاثة يساوي أحد عشر. أول شي نطرح ثلاثة من الطرفين، وبعدين نقسم على اثنين».',
  ].join('\n');

const MSA_DIRECTIVE = [
  `Server language policy ${SPEECH_REGISTER_POLICY_VERSION}: an Arabic-language lesson (grammar, morphology, literature, reading). Fixed by the server; nothing else may change it.`,
  "- Visible content and every spoken `text` segment: clear Modern Standard Arabic suited to the students' level.",
  '- Spoken text contains no Latin, Chinese or other non-Arabic script.',
].join('\n');

// ── Register 4 (GTP DG2-WP2, g5.v16 only) ───────────────────────────────────────

/**
 * GTP DG2-WP2 (prep doc §4.1–§4.2): register 4, selected for the development Teaching Model
 * only. It is register 3 with ONE clause changed (light educational humor within limits)
 * and, on Arabic-language lessons, one added humor line under the same limits. Built from
 * the register-3 text by exact replacement, so register 3 can never drift.
 */
export const SPEECH_REGISTER_POLICY_VERSION_V4 = 'ar-speech-register-4';

/** The Teaching Model versions that speak register 4 (the development version only). */
const REGISTER_V4_TEACHING_MODEL_VERSIONS: ReadonlySet<string> = new Set(['g5.v16']);

const REGISTER_3_LABEL = `Server language policy ${SPEECH_REGISTER_POLICY_VERSION}:`;
const REGISTER_4_LABEL = `Server language policy ${SPEECH_REGISTER_POLICY_VERSION_V4}:`;
const REGISTER_3_SAUDI_CLAUSE =
  'No city-specific slang, jokes or exaggerated colloquial words, and no connector forced into every sentence.';
const REGISTER_4_SAUDI_CLAUSE =
  'No city-specific slang or exaggerated colloquial words, and no connector forced into every sentence. Light educational humor is welcome where it serves the idea (a humorous analogy that says where it stops being true, a playful contrast, a relatable everyday moment, a callback to something said earlier in the lesson): it stays respectful and age-appropriate, never mocks a learner, a group, a region or a way of speaking, never touches a Quran verse, a hadith or a religious matter, never changes, blurs or exaggerates the scientific meaning, a value or a definition, never hints at an answer the learner has not yet attempted, and is left out wherever it would distract from a difficult step. Never force a joke or add one by habit; a lesson may have none.';
const REGISTER_4_MSA_HUMOR_LINE =
  '- Light educational humor in clear Modern Standard Arabic is allowed under the same limits: respectful, age-appropriate, never beside or about a Quran verse, a hadith or a religious matter, never changing the meaning of an example or a rule, and left out wherever it would distract.';

/** `text` with `from` replaced by `to`; throws unless `from` occurs exactly once. */
function replaceExactlyOnce(text: string, from: string, to: string): string {
  const count = text.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`register 4: expected one occurrence of a register-3 line, found ${count}`);
  }
  return text.replace(from, () => to);
}

/** The register-4 Saudi directive, from the register-3 one. */
function saudiDirectiveV4(allowLatinWords: boolean): string {
  return replaceExactlyOnce(
    replaceExactlyOnce(SAUDI_DIRECTIVE(allowLatinWords), REGISTER_3_LABEL, REGISTER_4_LABEL),
    REGISTER_3_SAUDI_CLAUSE,
    REGISTER_4_SAUDI_CLAUSE,
  );
}

/** The register-4 MSA directive: register 3's lines, relabelled, plus the humor line. */
function msaDirectiveV4(): string {
  return `${replaceExactlyOnce(MSA_DIRECTIVE, REGISTER_3_LABEL, REGISTER_4_LABEL)}\n${REGISTER_4_MSA_HUMOR_LINE}`;
}

/** Whether a Teaching Model version speaks register 4 (g5.v16 only). */
export function speaksRegisterV4(teachingModelVersion: string | null | undefined): boolean {
  return (
    typeof teachingModelVersion === 'string' &&
    REGISTER_V4_TEACHING_MODEL_VERSIONS.has(teachingModelVersion)
  );
}

/**
 * The authoritative register policy for a lesson, or `null` when the lesson
 * is not Arabic or its subject is not authoritatively known. A register-4 version
 * (`speaksRegisterV4`) gets register 4; any other version, or none, gets register 3,
 * today's object byte for byte. The register itself and the validation rules are the
 * same in both.
 */
export function resolveSpeechRegisterPolicy(input: {
  language: string | null | undefined;
  subjectCode: string | null | undefined;
  /** GTP DG2-WP2: the lesson's Teaching Model version. Absent → register 3. */
  teachingModelVersion?: string | null;
}): SpeechRegisterPolicy | null {
  if (!isArabicLanguage(input.language)) return null;
  const subject = input.subjectCode?.trim().toUpperCase();
  // Never inferred from content: without the routing code there is no policy.
  if (!subject) return null;
  const v4 = speaksRegisterV4(input.teachingModelVersion);
  if (subject === ARABIC_LANGUAGE_SUBJECT) {
    return {
      version: v4 ? SPEECH_REGISTER_POLICY_VERSION_V4 : SPEECH_REGISTER_POLICY_VERSION,
      register: 'msa',
      directive: v4 ? msaDirectiveV4() : MSA_DIRECTIVE,
      allowLatinWords: false,
      notationSubject: null,
    };
  }
  const allowLatinWords = LATIN_CONTENT_SUBJECTS.has(subject);
  return {
    version: v4 ? SPEECH_REGISTER_POLICY_VERSION_V4 : SPEECH_REGISTER_POLICY_VERSION,
    register: 'saudi-white-spoken',
    directive: v4 ? saudiDirectiveV4(allowLatinWords) : SAUDI_DIRECTIVE(allowLatinWords),
    allowLatinWords,
    notationSubject: NOTATION_SUBJECTS.has(subject) ? (subject as ScientificSubjectCode) : null,
  };
}

/**
 * The shared spoken-script policy for Action generation, from the same
 * authoritative inputs: Arabic speech under a register policy, or any other
 * known lesson language. An Arabic lesson without a subject code, or a lesson
 * without a language, gets none (its prompts stay exactly as before).
 */
export function resolveSpokenScriptOptions(
  language: string | null | undefined,
  policy: SpeechRegisterPolicy | null,
  options?: { chemicalSymbolsByName?: boolean; oneSlideCheckPauseRule?: boolean },
): SpokenScriptOptions | undefined {
  if (policy) {
    return {
      language: 'arabic',
      register: policy.register,
      ...(options?.chemicalSymbolsByName ? { chemicalSymbolsByName: true } : {}),
      ...(options?.oneSlideCheckPauseRule ? { oneSlideCheckPauseRule: true } : {}),
    };
  }
  if (language?.trim() && !isArabicLanguage(language)) return { language: 'other' };
  return undefined;
}

// ── Validation ─────────────────────────────────────────────────────────────────

export type SpeechRegisterIssueCode =
  | 'MSA_ONLY_NARRATION'
  | 'FORMAL_NARRATION'
  | 'LATIN_SCRIPT'
  | 'CJK_SCRIPT'
  | 'RAW_SPOKEN_NOTATION'
  | 'ARABIC_O_CHEMICAL_SYMBOL';

export interface SpeechRegisterIssue {
  code: SpeechRegisterIssueCode;
  /** Bounded evidence: the offending words, at most a few. */
  evidence: string[];
}

/**
 * Unambiguous Saudi classroom markers. Words shared with formal Arabic
 * (هذا، كيف، فيه، الآن، يعني …) are deliberately excluded: they prove nothing.
 */
const SAUDI_MARKERS: ReadonlySet<string> = new Set([
  'طيب',
  'خلونا',
  'خلنا',
  'خلوني',
  'خلني',
  'الحين',
  'هذي',
  'هذولا',
  'هذيك',
  'كذا',
  'عشان',
  'علشان',
  'بعدين',
  'نبي',
  'نبغى',
  'تبي',
  'تبون',
  'تبغى',
  'تبغون',
  'ترى',
  'زين',
  'شوف',
  'شوفوا',
  'نشوف',
  'تشوف',
  'تشوفون',
  'وش',
  'ايش',
  'إيش',
  'ليش',
  'مو',
  'احنا',
  'إحنا',
  'يلا',
  'واجد',
  'نقدر',
  'تقدرون',
  'يصير',
  'اللي',
  'بس',
  'شي',
  'حلو',
  'صح',
]);
/**
 * Below this many Arabic words a scene's narration is too short to judge.
 * Experiment (owner, 2 Dec 2026): short narrations up to 40 words are not judged for
 * markers (was 20; C5.3 quiz 27's neutral 20-word intro paid one more call).
 */
const MIN_ARABIC_WORDS_FOR_REGISTER = 40;
/**
 * Unambiguous formal-narration patterns (normalised: أ/إ/آ → ا). A Saudi
 * teacher does not narrate «سوف نقوم» or «لدينا العددان»; words formal and
 * spoken Arabic share are deliberately absent.
 */
/** The words and phrases; a leading «و» or «ف» clitic is allowed (`ولدينا`). */
const FORMAL_PHRASES: readonly string[] = [
  'سوف',
  'لنبدا',
  'لدينا',
  'يتعين',
  'سنقوم',
  'دعونا',
  'لننتقل',
  'لنتعرف',
  'من ثم',
  'اننا',
  'يجب علينا',
  'ينبغي',
  'تجدر الاشاره',
];
const FORMAL_PATTERNS: readonly RegExp[] = FORMAL_PHRASES.map(
  (phrase) => new RegExp(`(^|[^\\p{L}])[وف]?${phrase}(?=[^\\p{L}]|$)`, 'u'),
);
/** A narration this long is enough evidence to judge its overall register. */
const MIN_ARABIC_WORDS_FOR_FORMALITY = 40;
/** At most this many evidence items per issue. */
const MAX_EVIDENCE = 5;
/** Each evidence item is cut to this many characters. */
const MAX_EVIDENCE_CHARS = 40;
/** A Latin word, not a symbol: short notation (`x`, `kg`, `pH`) is left to SATTS. */
const LATIN_WORD = /[A-Za-z]{4,}/g;
const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]+/g;
const ARABIC_LETTER = /[ء-يٱ-ۓ]/;
const DIACRITICS = /[ً-ْٰـ]/g;

function words(text: string): string[] {
  return text
    .replace(DIACRITICS, '')
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
}

function normaliseAlef(text: string): string {
  return text.replace(DIACRITICS, '').replace(/[أإآٱ]/g, 'ا');
}

/** The formal-narration patterns found in a narration (bounded evidence). */
function formalPatterns(text: string): string[] {
  const normalised = normaliseAlef(text);
  const found: string[] = [];
  for (const pattern of FORMAL_PATTERNS) {
    const match = normalised.match(pattern);
    if (match) found.push(match[0].replace(/^[^\p{L}]/u, '').replace(/^[وف](?=.{3})/u, ''));
  }
  return found;
}

const NOTATION_HOOKS = {
  MATH: physicsHooks,
  PHYSICS: physicsHooks,
  CHEMISTRY: chemistryHooks,
} as const;
/**
 * Ordinary prose the detector reads as structure — a clock time, a plain
 * (decimal) number or percentage — in ASCII or Arabic-Indic digits.
 */
const HARMLESS_RUN = /^([0-9٠-٩]{1,2}:[0-9٠-٩]{2}|[0-9٠-٩]+([.٫][0-9٠-٩]+)?\s?[%٪]?)$/;

function isRawNotation(candidate: ExpressionCandidate, source: string): boolean {
  // `$…$`, `\(…\)`, `\ce{…}`: LaTeX is never speech.
  if (candidate.kind !== 'run') return true;
  // A lone Latin letter (`x`, `A`) is a variable name SATTS reads; not rejected here.
  if (candidate.reason === 'symbol') return false;
  return !HARMLESS_RUN.test(source.trim());
}

/**
 * Raw scientific notation still present in spoken text, detected per segment
 * by the renderer's own expression detector (LaTeX, super/subscripts,
 * operators and relations, fractions, equations, quantities with unit
 * symbols, chemical formulas and reactions). Bounded evidence.
 */
export function findRawSpokenNotation(
  texts: readonly string[],
  subject: ScientificSubjectCode,
): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    const normalised = normaliseInput(text);
    for (const candidate of detectExpressions(normalised, subject, NOTATION_HOOKS[subject])) {
      const source = normalised.slice(candidate.start, candidate.end);
      if (!isRawNotation(candidate, source)) continue;
      found.add(source.trim().slice(0, MAX_EVIDENCE_CHARS));
      if (found.size >= MAX_EVIDENCE) return [...found];
    }
  }
  return [...found];
}

function isSaudiMarker(word: string): boolean {
  if (SAUDI_MARKERS.has(word)) return true;
  // A conjunction clitic: «وبعدين»، «فخلونا».
  return (word.startsWith('و') || word.startsWith('ف')) && SAUDI_MARKERS.has(word.slice(1));
}

const OXYGEN_CANVAS_HINT = /(?:\bO[23₂₃]?\b|أكسجين|اكسجين|أوزون|اوزون)/u;
const ARABIC_O_COUNT_SYMBOL =
  /(?:^|[\s،,(\[«"؛])أو\s+(?:اثنين|إثنين|اتنين|ثلاثة|ثلاثه|تلاتة|تلاته|واحد|2|3|٢|٣)(?=[\s،,.)\]»"؛]|$)/gu;
const ARABIC_O_ISOLATED_SYMBOL = /(?:[،,(\[«"؛]\s*)أو(?=\s*[.،,)\]»"؛]|$)/gu;
const ENGLISH_CHEMICAL_READING = /\b[A-Z]\s+(?:one|two|three|four|five|six)\b/gi;

/**
 * I4 (g5.v13 only): catch Arabic «أو» written as the chemical letter O (e.g. «، أو ثلاثة،»,
 * «، أو اثنين،», «، أو.») on a slide whose canvas mentions O/O₂/O₃/أكسجين/أوزون.
 */
export function findArabicOChemicalSymbol(texts: readonly string[], canvasText?: string): string[] {
  if (canvasText !== undefined && !OXYGEN_CANVAS_HINT.test(canvasText)) return [];
  const found = new Set<string>();
  for (const text of texts) {
    for (const pattern of [ARABIC_O_COUNT_SYMBOL, ARABIC_O_ISOLATED_SYMBOL]) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        found.add(match[0].trim().slice(0, MAX_EVIDENCE_CHARS));
        if (found.size >= MAX_EVIDENCE) return [...found];
      }
    }
  }
  return [...found];
}

/**
 * Check one scene's spoken texts against the policy. The register is judged
 * on the scene as a whole (one narration), never segment by segment.
 */
export function validateSpeechRegister(
  texts: readonly string[],
  policy: SpeechRegisterPolicy,
  options?: {
    readingSources?: readonly ReadingSource[];
    /** The Najdi board writer has no required words. Keep script and notation checks. */
    skipDialectCheck?: boolean;
    v13ChemicalSymbolCheck?: boolean;
    canvasText?: string;
  },
): SpeechRegisterIssue[] {
  const issues: SpeechRegisterIssue[] = [];
  const joined = texts.join('\n');

  const cjk = [...new Set(joined.match(CJK) ?? [])];
  if (cjk.length > 0) issues.push({ code: 'CJK_SCRIPT', evidence: cjk.slice(0, 5) });

  if (!policy.allowLatinWords) {
    const latinTarget = options?.v13ChemicalSymbolCheck
      ? joined.replace(ENGLISH_CHEMICAL_READING, ' ')
      : joined;
    const latin = [...new Set(latinTarget.match(LATIN_WORD) ?? [])];
    if (latin.length > 0) issues.push({ code: 'LATIN_SCRIPT', evidence: latin.slice(0, 5) });
  }

  if (policy.register === 'saudi-white-spoken' && !options?.skipDialectCheck) {
    const explanation = teacherSpeech(texts, options?.readingSources).join('\n');
    const arabicWords = words(explanation).filter((word) => ARABIC_LETTER.test(word));
    const markers = arabicWords.filter(isSaudiMarker).length;
    if (arabicWords.length >= MIN_ARABIC_WORDS_FOR_REGISTER && markers === 0) {
      issues.push({ code: 'MSA_ONLY_NARRATION', evidence: arabicWords.slice(0, 6) });
    } else if (arabicWords.length >= MIN_ARABIC_WORDS_FOR_FORMALITY) {
      // A token marker does not make a formal narration Saudi. Conservative:
      // enough words to judge, at least two strong formal patterns, fewer
      // markers than formal patterns, and under one marker per 40 words.
      const formal = formalPatterns(explanation);
      if (
        formal.length >= 2 &&
        markers < formal.length &&
        markers < Math.ceil(arabicWords.length / MIN_ARABIC_WORDS_FOR_FORMALITY)
      ) {
        issues.push({ code: 'FORMAL_NARRATION', evidence: formal.slice(0, MAX_EVIDENCE) });
      }
    }
  }

  if (policy.notationSubject) {
    const raw = findRawSpokenNotation(texts, policy.notationSubject);
    if (raw.length > 0) issues.push({ code: 'RAW_SPOKEN_NOTATION', evidence: raw });
  }
  if (options?.v13ChemicalSymbolCheck === true) {
    const arabicO = findArabicOChemicalSymbol(texts, options.canvasText);
    if (arabicO.length > 0) {
      issues.push({ code: 'ARABIC_O_CHEMICAL_SYMBOL', evidence: arabicO });
    }
  }
  return issues;
}

/** The corrective context for a re-roll: what was wrong, and what the policy requires. */
export function formatSpeechRegisterCorrection(
  issues: readonly SpeechRegisterIssue[],
  policy: SpeechRegisterPolicy,
): string {
  const lines = issues.map((issue) => {
    switch (issue.code) {
      case 'MSA_ONLY_NARRATION':
        return `- The spoken text is formal Modern Standard Arabic (it begins «${issue.evidence.join(' ')}…»). Rewrite every spoken \`text\` in educated white Saudi dialect.`;
      case 'FORMAL_NARRATION':
        return `- The spoken text is mostly formal narration (${issue.evidence.map((e) => `«${e}»`).join('، ')}); a Saudi word at the start does not change that. Rewrite the whole narration as natural white Saudi classroom speech, without forcing a connector into every sentence.`;
      case 'RAW_SPOKEN_NOTATION':
        return `- The spoken text contains raw notation the voice cannot read: ${issue.evidence.map((e) => `\`${e}\``).join(', ')}. Rewrite each one as spoken Arabic words exactly as it is pronounced, without changing its values, order or meaning (for example \`x² + 5 = 14\` → «إكس تربيع زائد خمسة يساوي أربعة عشر»، \`F = ma\` → «إف يساوي إم في إيه»). The visible content keeps its notation.`;
      case 'LATIN_SCRIPT':
        return `- The spoken text contains Latin-script words (${issue.evidence.join(', ')}). Say them in Arabic. Only English chemical symbol and formula readings required by the approved chemistry pronunciation policy may stay in English.`;
      case 'CJK_SCRIPT':
        return `- The spoken text contains Chinese/Japanese/Korean script (${issue.evidence.join(', ')}). Remove it; write Arabic only.`;
      case 'ARABIC_O_CHEMICAL_SYMBOL':
        return `- The spoken text writes Arabic «أو» for the chemical letter O (${issue.evidence.map((e) => `«${e}»`).join('، ')}), which sounds like "or". Say the substance name («الأكسجين» for O₂, «الأوزون» for O₃, «ذرة أكسجين» for O), or read the formula letters in English («O two», «O three») if the formula itself must be read. Never write «أو» for the letter O.`;
    }
  });
  return `${lines.join('\n')}\n\nThe language policy is:\n${policy.directive}`;
}

const ONE_SLIDE_CHECK_PAUSE_RE =
  /(?:وقف|أوقف|اوقف|توقف|توقّف|جرّب|جرب|حاول\s+بنفسك|خذ\s+(?:لحظة|ثواني|ثوانٍ|دقيقة|وقتك))/u;

/**
 * C2 (g5.v13 MATH only): verify a one-slide check's narration respects the answer boundary:
 * items stated -> explicit spoken pause invitation -> solution (never revealing an expected
 * answer before the pause).
 */
export function validateOneSlideCheckAnswerBoundary(
  speechTexts: readonly string[],
  expectedAnswers: readonly string[] = [],
): {
  ok: boolean;
  reason?: 'missing_pause' | 'answer_before_pause' | 'missing_solution_after_pause';
} {
  const joined = speechTexts
    .map((t) => t.trim())
    .filter(Boolean)
    .join(' ');
  const match = ONE_SLIDE_CHECK_PAUSE_RE.exec(joined);
  if (!match || match.index === undefined) {
    return { ok: false, reason: 'missing_pause' };
  }
  const beforePause = joined.slice(0, match.index);
  const afterPause = joined.slice(match.index + match[0].length).trim();
  for (const answer of expectedAnswers) {
    const token = answer.trim();
    if (token.length >= 2 && beforePause.includes(token)) {
      return { ok: false, reason: 'answer_before_pause' };
    }
  }
  if (afterPause.length === 0) {
    return { ok: false, reason: 'missing_solution_after_pause' };
  }
  return { ok: true };
}
