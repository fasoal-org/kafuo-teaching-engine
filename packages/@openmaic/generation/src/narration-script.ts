/**
 * The spoken-script policy for Action generation: ONE source (the
 * `snippets/spoken-script*.md` and `snippets/narration-signposting*.md`
 * files) rendered into all four Action prompts (slide, quiz, interactive,
 * PBL), plus the deterministic scene-transition classifier the server-side
 * signposting validator shares, so the prompt and the validator always agree
 * on what a scene must announce.
 *
 * Pure: no model call, no I/O beyond the packaged prompt assets.
 */
import { loadPromptAsset } from './prompts/loader.js';
import type { SceneOutline } from './outline-types.js';
import type { SceneGenerationContext } from './pipeline-types.js';

/** What the server tells the Action generator about the lesson's speech. */
export interface SpokenScriptOptions {
  /** `arabic`: Arabic spoken text; `other`: any other lesson language. */
  language: 'arabic' | 'other';
  /** The server register policy, when there is one (Arabic lessons with a subject). */
  register?: 'saudi-white-spoken' | 'msa' | null;
  /**
   * I4 (g5.v13 only): say chemical substance names in Arabic narration («الأكسجين» for O₂,
   * «الأوزون» for O₃, «ذرة أكسجين» for O) or read formula letters in English («O two»,
   * «O three»); never write «أو» for the letter O. Absent/false → v12 byte-identical.
   */
  chemicalSymbolsByName?: boolean;
  /**
   * C2 (g5.v13 MATH only): one-slide check narration answer boundary — state every item
   * verbatim first, explicitly invite the learner to pause and try it, and only then walk
   * through the step-by-step solution. Absent/false → v12 & non-MATH byte-identical.
   */
  oneSlideCheckPauseRule?: boolean;
  /**
   * C5.6 (g5.v13 MATH package generation, slides only): the opening-variety line suggests
   * one fixed opener, chosen by page number ({@link suggestedPageOpener}), instead of
   * quoting the previous scene's narration — a slide's narration then reads no other
   * narration. Absent/false → byte-identical.
   */
  pageOpeners?: boolean;
}

export type SceneTransitionKind =
  | 'opening'
  | 'new-topic'
  | 'continuation'
  | 'worked-example'
  | 'practice'
  | 'summary';

export interface SceneTransition {
  kind: SceneTransitionKind;
  pageIndex: number;
  totalPages: number;
  title: string;
  previousTitle?: string;
}

type TransitionOutline = Pick<SceneOutline, 'type' | 'title'> &
  Partial<Pick<SceneOutline, 'contentRole' | 'slideType'>>;

// ── Topic tokens ──────────────────────────────────────────────────────────────

const DIACRITICS = /[ً-ْٰـ]/g;
/** Function words and generic lesson words: they never identify a topic. */
const STOPWORDS: ReadonlySet<string> = new Set([
  // Arabic (normalised forms)
  'من',
  'في',
  'علي',
  'الي',
  'عن',
  'مع',
  'ما',
  'ماذا',
  'لماذا',
  'كيف',
  'هل',
  'هو',
  'هي',
  'ذلك',
  'تلك',
  'هذا',
  'هذه',
  'هذي',
  'التي',
  'الذي',
  'او',
  'ثم',
  'بين',
  'كل',
  'بعض',
  'عند',
  'لا',
  'ان',
  'انواع',
  'نوع',
  'مقدمه',
  'تابع',
  'مثال',
  'امثله',
  'تمرين',
  'تمارين',
  'تدريب',
  'تدريبات',
  'ملخص',
  'خلاصه',
  'مراجعه',
  'جزء',
  'اولا',
  'ثانيا',
  'ثالثا',
  'درس',
  'سؤال',
  'اسئله',
  'تطبيق',
  'تطبيقات',
  'حل',
  'نشاط',
  'اختبار',
  'تقويم',
  'محلول',
  'محلوله',
  // English
  'the',
  'a',
  'an',
  'of',
  'to',
  'in',
  'on',
  'and',
  'or',
  'for',
  'with',
  'part',
  'introduction',
  'example',
  'examples',
  'practice',
  'summary',
  'review',
  'quiz',
  'continued',
  'worked',
]);
const ARABIC_CLITICS = ['وال', 'بال', 'فال', 'كال', 'لل', 'ال'];

/** Light orthographic normalisation shared by every comparison (no stemming). */
export function normalizeSpokenText(text: string): string {
  return text
    .toLowerCase()
    .replace(DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function stripClitic(word: string): string {
  for (const clitic of ARABIC_CLITICS) {
    if (word.startsWith(clitic) && word.length - clitic.length >= 2)
      return word.slice(clitic.length);
  }
  return word;
}

/**
 * The meaningful tokens of a title or key point: normalised, the definite
 * article and attached prepositions removed, function and generic lesson
 * words dropped. `arabicOnly` keeps Arabic-script tokens (an Arabic speech
 * never contains a title's Latin notation).
 */
export function topicTokens(text: string, options: { arabicOnly?: boolean } = {}): string[] {
  const out = new Set<string>();
  for (const raw of normalizeSpokenText(text).split(/[^\p{L}]+/u)) {
    if (!raw) continue;
    if (options.arabicOnly && !/[ء-ي]/.test(raw)) continue;
    const word = stripClitic(raw);
    if (word.length < 2 || STOPWORDS.has(word) || STOPWORDS.has(raw)) continue;
    out.add(word);
  }
  return [...out];
}

/** Two tokens name the same thing: equal, or one extends the other (morphology, clitics). */
export function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 3 && long.includes(short)) return true;
  return short.length >= 4 && long.slice(0, 4) === short.slice(0, 4);
}

function sharesToken(a: readonly string[], b: readonly string[]): boolean {
  return a.some((x) => b.some((y) => tokensMatch(x, y)));
}

const CONTINUATION_TITLE =
  /(تابع|\(\s*\d+\s*\)|الجزء\s+(الثاني|الثالث|الرابع)|continued|part\s*\d+)/i;

// ── Classification ────────────────────────────────────────────────────────────

/**
 * What this scene's opening must do, from the outline and its position only —
 * never from generated text. `null` without a page context (no position is
 * known, so nothing is asked of the narration).
 */
export function classifySceneTransition(
  outline: TransitionOutline,
  ctx: Pick<SceneGenerationContext, 'pageIndex' | 'totalPages' | 'allTitles'> | undefined,
): SceneTransition | null {
  if (!ctx || !Number.isInteger(ctx.pageIndex) || ctx.pageIndex < 1) return null;
  const previousTitle = ctx.pageIndex > 1 ? ctx.allTitles[ctx.pageIndex - 2] : undefined;
  const base = {
    pageIndex: ctx.pageIndex,
    totalPages: ctx.totalPages,
    title: outline.title,
    ...(previousTitle !== undefined ? { previousTitle } : {}),
  };
  const kind = ((): SceneTransitionKind => {
    if (ctx.pageIndex === 1) return 'opening';
    if (outline.type === 'quiz') return 'practice';
    switch (outline.contentRole) {
      case 'summary':
        return 'summary';
      case 'practice':
      case 'check_understanding':
        return 'practice';
      case 'worked_example':
      case 'example':
        return 'worked-example';
    }
    if (outline.slideType === 'end') return 'summary';
    if (outline.slideType === 'contents') return 'continuation';
    if (CONTINUATION_TITLE.test(outline.title)) return 'continuation';
    const current = topicTokens(outline.title);
    // Nothing to judge by: ask for no announcement rather than guess one.
    if (current.length === 0 || previousTitle === undefined) return 'continuation';
    return sharesToken(current, topicTokens(previousTitle)) ? 'continuation' : 'new-topic';
  })();
  return { kind, ...base };
}

// ── Prompt ────────────────────────────────────────────────────────────────────

const TRANSITION_INSTRUCTIONS: Readonly<
  Record<SceneTransitionKind, (t: SceneTransition) => string>
> = {
  opening: (t) =>
    `OPENING SCENE (page 1 of ${t.totalPages}). Greet once and introduce the lesson or its first topic («${t.title}») by name, said in spoken form. Then say in plain words what the lesson is about, and say as a plain statement, not only a question, why it is worth learning: what the learner needs it for and what they will be able to do after it, built from the lesson's title, objectives and approved source. Keep it scientifically correct and add no fact, value or story the source does not give.`,
  'new-topic': (t) =>
    `NEW TOPIC (page ${t.pageIndex} of ${t.totalPages}). This is a new topic: «${t.title}». Open from this slide's own content: a question it answers, something visible on it, or the problem it solves. Make the new topic clear in your own words and, in one sentence, why it matters here; link it to earlier content only when this lesson actually taught it, and never invent motivation or repeat the learning objectives. Do not restate or summarise the previous slide; link back in a few words only when this slide cannot be understood without it. Do not greet.`,
  continuation: (t) =>
    `CONTINUATION (page ${t.pageIndex} of ${t.totalPages}) of the same topic. Carry on from the next step, number, case or part of the picture; do not open with a recap or a stock continuation phrase; do not repeat the full title «${t.title}» mechanically and do not call it a new topic. Do not greet.`,
  'worked-example': (t) =>
    `WORKED EXAMPLE (page ${t.pageIndex} of ${t.totalPages}): «${t.title}». Your FIRST spoken \`text\` must introduce it as an example and say what it demonstrates and the skill it builds. Do not restate the previous slide first. Do not greet.`,
  practice: (t) =>
    `PRACTICE (page ${t.pageIndex} of ${t.totalPages}): «${t.title}». Your FIRST spoken \`text\` must clearly announce that it is time to practise. Do not restate the previous slide first. Do not greet.`,
  summary: (t) =>
    `SUMMARY (page ${t.pageIndex} of ${t.totalPages}): «${t.title}». Your FIRST spoken \`text\` must clearly announce the summary before recapping. Do not restate the previous slide first. Do not greet.`,
};

/** The one-line instruction for this scene's opening (also reused by corrective prompts). */
/**
 * GTP DG2 C-DEC05 (owner d-8, DEC-05 rows D-1 and D-3; R-6, R-7), the development Teaching
 * Model only: the opening and new-topic instructions with the approved context allowance.
 * Built from today's text by exact replacement, so the pinned wording cannot drift.
 */
function withOneAllowance(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) {
    throw new Error('narration transition (g5.v16): the replaced clause is no longer present');
  }
  return text.replace(from, () => to);
}

const TRANSITION_INSTRUCTIONS_V16: Readonly<
  Partial<Record<SceneTransitionKind, (t: SceneTransition) => string>>
> = {
  opening: (t) =>
    withOneAllowance(
      TRANSITION_INSTRUCTIONS.opening(t),
      'Keep it scientifically correct and add no fact, value or story the source does not give.',
      'Keep it scientifically correct and add no fact, value or story the source does not give, except the one everyday use the opener rule allows.',
    ),
  'new-topic': (t) =>
    withOneAllowance(
      TRANSITION_INSTRUCTIONS['new-topic'](t),
      'never invent motivation',
      'never invent motivation beyond one qualitative real use the context rules allow',
    ),
};

export function describeSceneTransition(
  transition: SceneTransition,
  /** GTP DG2 (g5.v16 only): the development Teaching Model's wording. Absent → today's. */
  options: { developmentModel?: boolean } = {},
): string {
  const v16 = options.developmentModel ? TRANSITION_INSTRUCTIONS_V16[transition.kind] : undefined;
  if (v16) return v16(transition);
  return TRANSITION_INSTRUCTIONS[transition.kind](transition);
}

/** The packaged files this module resolves in TypeScript (not via `{{snippet:…}}`). */
export const SPOKEN_SCRIPT_ASSETS: readonly string[] = [
  'snippets/spoken-script.md',
  'snippets/spoken-script-arabic.md',
  'snippets/spoken-script-other-language.md',
  'snippets/narration-signposting.md',
  'snippets/narration-signposting-saudi.md',
  'snippets/narration-signposting-msa.md',
];

/**
 * Experiment C5.6 (owner, 1 Dec 2026, N1 narration): the Saudi spoken connectors a page may
 * open with, as the register policy names them. None that the narration style meter counts
 * as a fixed lead-in («طيب،»، «خلونا»، «ننتقل»، «ونكمل الحين»، «للتأكد»), so a suggested
 * opener never raises that count.
 */
export const SUGGESTED_PAGE_OPENERS: readonly string[] = [
  'الحين',
  'هذي',
  'كذا',
  'بعدين',
  'عندنا',
  'عشان',
  'يطلع معنا',
];

/**
 * Experiment C5.6: the opener of one page, by its page number: two neighbouring pages never
 * share one, and the same lesson always gets the same openers.
 */
export function suggestedPageOpener(pageIndex: number): string {
  const size = SUGGESTED_PAGE_OPENERS.length;
  const position = (((Math.max(1, Math.floor(pageIndex)) - 1) % size) + size) % size;
  return SUGGESTED_PAGE_OPENERS[position]!;
}

export interface SpokenScriptContext {
  hasSpokenScriptPolicy: boolean;
  spokenScriptPolicy: string;
  hasSceneTransition: boolean;
  sceneTransitionText: string;
}

const NO_SPOKEN_SCRIPT: SpokenScriptContext = {
  hasSpokenScriptPolicy: false,
  spokenScriptPolicy: '',
  hasSceneTransition: false,
  sceneTransitionText: '',
};

/**
 * The spoken-script + signposting block for an Action prompt. Absent options
 * → no block (every legacy caller renders byte-identically).
 */
export function buildSpokenScriptContext(
  options: SpokenScriptOptions | undefined,
  transition: SceneTransition | null,
  previousOpening?: string,
  /** GTP DG2 C-DEC05 (g5.v16 only): the transition wording with the approved allowance. */
  developmentModel?: boolean,
): SpokenScriptContext {
  if (!options) return NO_SPOKEN_SCRIPT;
  const parts = [
    loadPromptAsset('snippets/spoken-script.md'),
    loadPromptAsset(
      options.language === 'arabic'
        ? 'snippets/spoken-script-arabic.md'
        : 'snippets/spoken-script-other-language.md',
    ),
    loadPromptAsset('snippets/narration-signposting.md'),
  ];
  if (options.language === 'arabic' && options.register === 'saudi-white-spoken') {
    parts.push(loadPromptAsset('snippets/narration-signposting-saudi.md'));
  } else if (options.language === 'arabic' && options.register === 'msa') {
    parts.push(loadPromptAsset('snippets/narration-signposting-msa.md'));
  }
  if (options.language === 'arabic' && options.chemicalSymbolsByName === true) {
    parts.push(CHEMICAL_READINGS);
  }
  if (options.language === 'arabic' && options.oneSlideCheckPauseRule === true) {
    parts.push(
      '**One-slide check narration (g5.v13 MATH):** On a «تحقق من فهمك» slide, follow this strict order: (1) read every check item verbatim from the slide without hinting or revealing any answer; (2) explicitly invite the learner to pause and try solving it first (e.g. «وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل»); (3) only AFTER that pause invitation, walk through each item step by step to the final answer.',
    );
  }
  const scene = transition
    ? [
        `**This Scene:** ${describeSceneTransition(transition, developmentModel ? { developmentModel } : {})}`,
        // Experiment C5.6: with fixed openers the line suggests this page's own opener
        // (never on page 1, which has no previous scene) and quotes no narration.
        ...(options.pageOpeners === true
          ? options.language === 'arabic' && transition.pageIndex > 1
            ? [
                `For variety, open this scene with «${suggestedPageOpener(transition.pageIndex)}»; the pages before and after it open with other words.`,
              ]
            : []
          : previousOpening?.trim()
            ? [
                `For variety, the previous scene's narration included «${previousOpening.trim().slice(0, 120)}»; open this scene with different wording.`,
              ]
            : []),
      ].join('\n')
    : '**This Scene:** no page position is known; open naturally without greeting unless this is clearly the lesson opening.';
  return {
    hasSpokenScriptPolicy: true,
    spokenScriptPolicy: parts.join('\n\n'),
    hasSceneTransition: true,
    sceneTransitionText: scene,
  };
}

export const CHEMICAL_READINGS =
  '**Chemical formulas and symbols (g5.v13):** When speaking a chemical formula or symbol in Arabic narration, say the substance name — «الأكسجين» for O₂, «الأوزون» for O₃, «ذرة أكسجين» for O. When the formula itself must be read aloud, read its letters in English («O two», «O three»). Never write «أو» in Arabic for the letter O (never «أو اثنين»، «أو ثلاثة»، or «، أو.»).';
