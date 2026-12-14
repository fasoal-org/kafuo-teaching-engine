/**
 * GTP DG1-WP3 T3 (Global Teaching Performance V1.1, D1 + D2): the deterministic read-time
 * attempt-boundary detector and protected-element classifier. One module, shared later by
 * learner delivery (T6), the review report and the duration ledger (T2).
 *
 * Pure: no model call, no regeneration, no I/O. It reads a Stage's scenes (any Teaching
 * Model version: candidates are found by structure, never by version) and, when given, the
 * book map (`try_it` / `exercise` units and their text) and the guide's expected answers.
 *
 * D1 (work packages V1.1, word for word): for each candidate scene (one-slide check;
 * exercise solution slide after an attempt quiz; any scene flagged independent attempt on
 * the development version):
 *   1. Split speech actions in order. Mark a speech action as **cue** when it matches the
 *      pause/try cue set (extended `ONE_SLIDE_CHECK_PAUSE_RE` + fixed `TRY_PROMPT`) and lies
 *      after the item-reading actions.
 *   2. Mark as **solution-bearing** any speech action that contains an expected answer
 *      token (guide answers) or follows the cue.
 *   3. Boundary = index after the last cue action that precedes every solution-bearing
 *      action.
 *   4. Classify: `clean` (one boundary, no answer before it); `mixed` (cue and solution in
 *      the same speech action); `ambiguous` (several cue candidates, or answer token before
 *      the first cue); `missing` (no cue); `not-applicable`.
 *   The old validator (`validateOneSlideCheckAnswerBoundary`) is kept as a consistency
 *   check on `clean` results.
 *
 * D2 (word for word): elements whose text matches the `try_it` Content Unit's item text are
 * **items**; elements first spotlighted before the boundary are items; elements spotlighted
 * only after the boundary, elements containing an expected answer token, and board actions
 * after the boundary are **protected**; unspotlighted non-decoration elements that are
 * neither items nor decoration are **protected** (conservative). Images: protected unless
 * they appear in the source check unit. Outcome per scene: `separable` or `unsafe-split`.
 *
 * Mandatory condition 4: anything this module is not confident about fails safe. A scene
 * that is not `clean` + `separable` is `fullyProtected`; a rule conflict downgrades `clean`
 * to `ambiguous` (speech) or `separable` to `unsafe-split` (elements), never the reverse.
 *
 * Engineering choices (run log R-1xx):
 * - An exercise solution slide after its attempt quiz has its boundary at the scene start
 *   (the attempt quiz is the try): `clean`, every action and non-decoration element
 *   protected, `separable` (its items were asked on the quiz).
 * - Adjacent cue actions form one cue; cue actions apart are "several cue candidates".
 * - A pre-cue line that speaks a solution step (first-person solving verbs, «إذن», «الناتج»)
 *   is treated like an answer before the cue (`ambiguous`): answers spoken as words
 *   («ثمانية», «نصف») are not always recognisable as guide answer tokens.
 * - Answer tokens already printed in the check's own item text (its givens) are not
 *   answer evidence.
 * - When the old validator disagrees with a `clean` result, the scene becomes `ambiguous`.
 * - R-119: an exercise solution is `clean` through its attempt quiz only when every task
 *   statement it shows was posed by that quiz (same printed numbers, or 60 % of its content
 *   words in one question). A task the quiz did not pose makes the scene `missing` (no cue of
 *   its own) or `ambiguous` (a cue of its own): fully protected either way.
 * - R-120: a slide whose units are not checks is still a candidate (`slide-try`) when its
 *   speech carries a strong pause/try cue followed by more speech; it is classified like a
 *   one-slide check, with no item text (only D2's spotlight rule can show an element).
 */
import { validateOneSlideCheckAnswerBoundary } from '@/lib/server/speech/register-policy';
import { proofActivityIdOf } from '@/lib/server/teaching-package/attempt-release';
import { asksForTry } from '@/lib/server/teaching-package/try-prompt';

export type AttemptBoundarySpeechClass =
  | 'clean'
  | 'mixed'
  | 'ambiguous'
  | 'missing'
  | 'not-applicable';
export type AttemptBoundaryElementClass = 'separable' | 'unsafe-split' | 'not-applicable';
/** `slide-try` (R-120): any other slide with a real pause-and-try before its solution. */
export type AttemptBoundaryCandidate =
  | 'one-slide-check'
  | 'exercise-solution'
  | 'slide-try'
  | 'none';
/** The single label the accuracy scorer compares: the speech class, or `unsafe-split`. */
export type AttemptBoundaryClass = AttemptBoundarySpeechClass | 'unsafe-split';

export interface BoundaryActionInput {
  id?: string;
  type: string;
  text?: unknown;
  elementId?: unknown;
  [key: string]: unknown;
}

export interface BoundarySceneInput {
  id: string;
  type?: string;
  title?: string;
  order?: number;
  outlineId?: string;
  sourceContentUnitIds?: readonly (string | number)[];
  content?: {
    type?: string;
    contentRole?: string;
    canvas?: { elements?: ReadonlyArray<Record<string, unknown>> };
    /** Quiz scenes: the questions an attempt quiz poses (R-119). */
    questions?: ReadonlyArray<{ question?: unknown; options?: unknown }>;
  } | null;
  actions?: readonly BoundaryActionInput[];
}

export interface BoundaryBookUnit {
  contentUnitId: string | number;
  element: string | null;
  /** The unit's printed text (Content Unit `normalized_text`), when known. */
  text?: string | null;
}

export interface BoundaryDetectorContext {
  /** The run's book map with unit texts. Absent → structural fallbacks (title «تحقق»). */
  units?: readonly BoundaryBookUnit[];
  /** Expected answers per content unit id (guide answers), as printed («8», «y = ½x + 8»). */
  expectedAnswers?: Readonly<Record<string, readonly string[]>>;
}

export type LegacyValidatorResult = 'agrees' | 'disagrees' | 'not-run';

export interface SceneAttemptBoundary {
  sceneId: string;
  order: number | null;
  candidate: AttemptBoundaryCandidate;
  speechClass: AttemptBoundarySpeechClass;
  elementClass: AttemptBoundaryElementClass;
  /** `speechClass`, except a `clean` scene whose elements are `unsafe-split`. */
  boundaryClass: AttemptBoundaryClass;
  /** Not `clean` + `separable` on a candidate: the items card, everything else held. */
  fullyProtected: boolean;
  /** Index in `actions` of the first action held until release (`clean` only). */
  boundaryActionIndex: number | null;
  /** The `try_it` / `exercise` units the scene cites. */
  checkUnitIds: string[];
  /** Exercise solutions: the attempt quiz scene before it (its release proof, T6). */
  attemptQuizSceneId?: string;
  itemActionIds: string[];
  cueActionIds: string[];
  /** Actions a learner may get before release (empty unless `clean`). */
  preReleaseActionIds: string[];
  protectedActionIds: string[];
  itemElementIds: string[];
  decorationElementIds: string[];
  protectedElementIds: string[];
  legacyValidator: LegacyValidatorResult;
  reasons: string[];
}

// ---------------------------------------------------------------- text helpers

const MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_INDIC = '۰۱۲۳۴۵۶۷۸۹';

function westernDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (digit) => {
    const arabic = ARABIC_INDIC.indexOf(digit);
    return String(arabic >= 0 ? arabic : EASTERN_INDIC.indexOf(digit));
  });
}

/** Tags out, marks and tatweel out, one alef / ya / ha form, Western digits. */
export function foldBoundaryText(text: string): string {
  return westernDigits(
    text
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(MARKS, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه'),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function words(text: string): string[] {
  return foldBoundaryText(text)
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function sentences(text: string): string[] {
  return foldBoundaryText(text)
    .split(/(?<=[.!؟?؛\n])\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------- the cue set

/** Left word boundary: start, space or punctuation (never inside «توقف» / «الموقف»). */
const B = '(?:^|[\\s،,.؛:!؟?«(\\-])';
/** The objects a learner is asked to stop. */
const MEDIA = '(?:الفيديو|المقطع|العرض|التشغيل|الشرح|الدرس)';

/**
 * The extended pause/try cue set (D1 step 1), on folded text (no marks, one alef form).
 * Every branch asks the learner to stop or to solve on their own; none matches a
 * narrator's own solving («جربنا»، «نحاول»).
 */
const CUE_PATTERNS: readonly RegExp[] = [
  // «وقف/وقفوا/اوقفوا (الفيديو|المقطع…)», one word between allowed.
  new RegExp(`${B}(?:و|ا)?وقف(?:وا|ي)?\\s+(?:\\S+\\s+)?${MEDIA}`, 'u'),
  // «توقف(وا) هنا / شوي / لحظة / الفيديو».
  new RegExp(`${B}توقف(?:وا|ي)?\\s+(?:هنا|شوي|لحظه|قليلا|قليل|${MEDIA})`, 'u'),
  // «جرب/حاول(وا) [تحل|تقرأ|…|بنفسك]»: the try verb, then within five words any
  // second-person verb (ت…) or «بنفسك/بأنفسكم» (R-140: «جرّب تقرأ الرسم وتصف التغير بنفسك»).
  new RegExp(
    `${B}(?:و)?(?:جرب|حاول)(?:وا|ي)?\\s+(?:\\S+\\s+){0,5}?(?:و?ت\\S{2,}|حل\\S*|بنفس\\S*|بانفس\\S*)`,
    'u',
  ),
  // «خذ(وا) وقتك / لحظة / دقيقة / ثواني».
  new RegExp(`${B}(?:و)?خذ(?:وا|ي)?\\s+(?:وقت\\S*|لحظه|دقيقه|ثواني|ثوان)`, 'u'),
  // «فكروا فيها / بنفسكم / شوي قبل».
  new RegExp(
    `${B}(?:و)?فكر(?:وا|ي)?\\s+(?:فيها\\s+|فيه\\s+)?(?:بنفس\\S*|بانفس\\S*|شوي|لحظه|قبل)`,
    'u',
  ),
  // «الحين دورك / دوركم».
  new RegExp(`${B}(?:الحين|هالحين|الان)\\s+دور(?:ك|كم)`, 'u'),
  // «قبل ما (ن|ت)شوف / نكشف … الحل», and (R-140) «قبل ما نحل / تحل»: any first- or
  // second-person verb before «الحل», or the solving verb itself.
  new RegExp(
    `${B}قبل\\s+(?:ما\\s+|ان\\s+)?(?:(?:ن|ت)\\S+\\s+(?:\\S+\\s+)?(?:ال)?حل|(?:ن|ت)حل)`,
    'u',
  ),
  /\bpause\s+(?:(?:the|this|your)\s+)?(?:video|lesson|recording|playback)\b/iu,
];

/**
 * The strong subset (R-120): stop the video, solve it yourself, or «before we see the
 * solution». Softer invitations («خذ وقتك»، «فكروا»، «الحين دورك») alone never make a slide
 * a candidate; they still count as a cue on a scene that already is one.
 */
const STRONG_CUE_PATTERNS: readonly RegExp[] = [
  CUE_PATTERNS[0]!,
  CUE_PATTERNS[1]!,
  CUE_PATTERNS[2]!,
  CUE_PATTERNS[6]!,
  CUE_PATTERNS[7]!,
];

export function isStrongAttemptCue(text: unknown): boolean {
  if (typeof text !== 'string' || text.trim() === '') return false;
  const folded = foldBoundaryText(text);
  return STRONG_CUE_PATTERNS.some((pattern) => pattern.test(folded)) || asksForTry(text);
}

/** Whether a text asks the learner to pause or try (D1 cue set ∪ the fixed `TRY_PROMPT`). */
export function isAttemptCue(text: unknown): boolean {
  if (typeof text !== 'string' || text.trim() === '') return false;
  const folded = foldBoundaryText(text);
  return CUE_PATTERNS.some((pattern) => pattern.test(folded)) || asksForTry(text);
}

/**
 * First-person operations on values and result words: a line that solves, not one that
 * reads items. Task verbs an introduction also uses («نوجد فيه»، «نحل»، «نستخدم») are not in it.
 */
const SOLUTION_STEP =
  /(?:^|[\s،,.؛:])(?:نعوض|فنعوض|بالتعويض|نطبق|نحسب|نبسط|نضرب|نقسم|نجمع|نطرح|اذن|الناتج|الجواب|الاجابه|تطلع\s+المعادله|نحصل\s+علي|فنحصل|يطلع\s+معنا)(?=$|[\s،,.؛:])/u;

// ---------------------------------------------------------------- answer tokens

const SPOKEN_NUMBERS: Readonly<Record<string, string>> = {
  صفر: '0',
  واحد: '1',
  واحده: '1',
  اثنين: '2',
  اثنان: '2',
  ثنتين: '2',
  ثلاثه: '3',
  ثلاث: '3',
  اربعه: '4',
  اربع: '4',
  خمسه: '5',
  خمس: '5',
  سته: '6',
  ست: '6',
  سبعه: '7',
  سبع: '7',
  ثمانيه: '8',
  ثمان: '8',
  ثماني: '8',
  تسعه: '9',
  تسع: '9',
  عشره: '10',
  عشر: '10',
  عشرين: '20',
  عشرون: '20',
  ثلاثين: '30',
  ثلاثون: '30',
  اربعين: '40',
  اربعون: '40',
  خمسين: '50',
  خمسون: '50',
  ستين: '60',
  ستون: '60',
  سبعين: '70',
  سبعون: '70',
  ثمانين: '80',
  ثمانون: '80',
  تسعين: '90',
  تسعون: '90',
  ميه: '100',
  مئه: '100',
  مائه: '100',
  مايه: '100',
  نصف: '1/2',
  نص: '1/2',
  ربع: '1/4',
  ثلث: '1/3',
};

const VULGAR: Readonly<Record<string, string>> = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅓': '1/3' };

/** The numbers a text states: digits (with «a/b» and LaTeX fractions) and spoken numbers. */
export function numbersIn(text: string): Set<string> {
  const folded = foldBoundaryText(text)
    .replace(/[½¼¾⅓]/g, (char) => ` ${VULGAR[char]} `)
    .replace(/\\(?:d|t)?frac\s*\{\s*(-?\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, ' $1/$2 ');
  const found = new Set<string>();
  for (const match of folded.matchAll(/-?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?/g)) {
    found.add(match[0].replace(/\s+/g, ''));
  }
  const spokenOf = (word: string | undefined) =>
    word === undefined
      ? undefined
      : (SPOKEN_NUMBERS[word] ?? SPOKEN_NUMBERS[word.replace(/^(?:و|ب|ف|ل)(?=\S{3,})/u, '')]);
  const all = words(folded);
  for (let at = 0; at < all.length; at += 1) {
    const spoken = spokenOf(all[at]);
    if (!spoken) continue;
    // «خمسة وسبعون» is 75, never 5 and 70.
    const next = all[at + 1];
    const tens = next?.startsWith('و') ? spokenOf(next) : undefined;
    if (tens && Number(tens) >= 20 && Number(tens) % 10 === 0 && Number(spoken) < 10) {
      found.add(String(Number(tens) + Number(spoken)));
      at += 1;
      continue;
    }
    found.add(spoken);
  }
  return found;
}

interface AnswerEvidence {
  numbers: Set<string>;
  phrases: string[];
}

/**
 * The expected answers of the checked units, minus what the items themselves print (their
 * givens: «ميله ½ ومقطعه 8» → ½ and 8 are no answer evidence).
 */
function answerEvidence(answers: readonly string[], itemText: string): AnswerEvidence {
  const givens = numbersIn(itemText);
  const itemFolded = foldBoundaryText(itemText);
  const numbers = new Set<string>();
  const phrases: string[] = [];
  for (const answer of answers) {
    for (const number of numbersIn(answer)) {
      if (!givens.has(number) && number !== '0' && number !== '1') numbers.add(number);
    }
    const phrase = foldBoundaryText(answer);
    if (phrase.length >= 3 && !/\d/.test(phrase) && !itemFolded.includes(phrase)) {
      phrases.push(phrase);
    }
  }
  return { numbers, phrases };
}

function statesAnswer(text: string, evidence: AnswerEvidence): boolean {
  if (evidence.numbers.size === 0 && evidence.phrases.length === 0) return false;
  const folded = foldBoundaryText(text);
  if (evidence.phrases.some((phrase) => folded.includes(phrase))) return true;
  for (const number of numbersIn(text)) if (evidence.numbers.has(number)) return true;
  return false;
}

// ---------------------------------------------------------------- candidates

function unitIdsOf(scene: BoundarySceneInput): string[] {
  return (scene.sourceContentUnitIds ?? []).map(String);
}

function isSlide(scene: BoundarySceneInput): boolean {
  return (scene.type ?? scene.content?.type ?? 'slide') === 'slide';
}

/** The pattern of the scene's ONE bound proof activity (K5), or `null`. */
function proofPatternOf(scene: BoundarySceneInput): string | null {
  const proofId = proofActivityIdOf(scene);
  if (!proofId) return null;
  const proof = (scene.actions ?? []).find(
    (action) => action.type === 'activity' && action.id === proofId,
  );
  return typeof proof?.pattern === 'string' ? proof.pattern : null;
}

function isWorkedExample(scene: BoundarySceneInput): boolean {
  return isSlide(scene) && scene.content?.contentRole === 'worked_example';
}

function isAttemptQuizFor(candidate: BoundarySceneInput, unitIds: ReadonlySet<string>): boolean {
  if (candidate.type !== 'quiz') return false;
  if (typeof candidate.outlineId === 'string' && candidate.outlineId.endsWith('-attempt')) {
    return true;
  }
  return unitIdsOf(candidate).some((id) => unitIds.has(id));
}

/**
 * Exercise solution slide after its attempt quiz (the `isSolutionAfterAttemptSlide` rule):
 * walking back over solution slides of the same units, the first quiz is that attempt quiz.
 */
function attemptQuizBefore(
  scenes: readonly BoundarySceneInput[],
  index: number,
): BoundarySceneInput | null {
  const target = new Set(unitIdsOf(scenes[index]!));
  for (let at = index - 1; at >= 0; at -= 1) {
    const previous = scenes[at]!;
    if (previous.type === 'quiz') return isAttemptQuizFor(previous, target) ? previous : null;
    if (
      isWorkedExample(previous) &&
      (target.size === 0 || unitIdsOf(previous).some((id) => target.has(id)))
    ) {
      continue;
    }
    return null;
  }
  return null;
}

function followsAttemptQuiz(scenes: readonly BoundarySceneInput[], index: number): boolean {
  return attemptQuizBefore(scenes, index) !== null;
}

// ---------------------------------------------------------------- posed items (rule R-119)

/** Imperative or interrogative words that open a task statement (folded forms). */
const ITEM_VERBS = new Set([
  'اكتب',
  'اوجد',
  'احسب',
  'صف',
  'صنف',
  'قارن',
  'وضح',
  'فسر',
  'اذكر',
  'عرف',
  'حدد',
  'ارسم',
  'اثبت',
  'برهن',
  'استخدم',
  'ماذا',
  'هل',
  'لماذا',
  'فما',
]);

/** «(س13 في كتابك)», «س13a»: book tags, never part of the task. */
const BOOK_TAG = /[(（[]?\s*س\s*\d+[a-z]?\s*(?:في\s+)?(?:ال)?(?:كتاب\S*)?\s*[)）\]]?/gu;

/** A leading item label: «1.», «4)», «أ.», «تمرين 4:», «مسألة 5:», «الجزء ب:». */
const ITEM_LABEL =
  /^[^\p{L}]*(?:(?:تمرين|سؤال|مثال|مساله|مسأله|الجزء|الفقره)\s*[\p{L}\d]{0,3}\s*[:.)\-–]\s*)?(?:[ابجد]\s*[.)\-–:]\s*)?/u;

function withoutItemLabel(text: string): string {
  return text.replace(ITEM_LABEL, '').trim();
}

/**
 * The task statements a solution slide shows, one per sentence of its canvas texts, with at
 * least three letter-words once any label («1)», «أ.», «تمرين 4:») is gone: a question
 * («؟»/«?»), or an item verb among its first three words **with a printed number** (its
 * givens). An imperative without a number is a solving step («ارسم سهمًا…», «حدد كل زوج…»)
 * or a block instruction, not an item. The answer lines («الإجابة …») and the title are not
 * tasks.
 */
export function taskStatementsOf(scene: BoundarySceneInput): string[] {
  const title = foldBoundaryText(scene.title ?? '');
  return elementsOf(scene)
    .filter((element) => element.type === 'text' || element.type === 'shape')
    .flatMap((element) => sentences(foldBoundaryText(element.text).replace(BOOK_TAG, ' ')))
    .map(withoutItemLabel)
    .filter((text) => text !== '' && text !== title && !/^الاجابه/u.test(text))
    .filter((text) => {
      const letterWords = words(text).filter((word) => /\p{L}{2,}/u.test(word));
      if (letterWords.length < 3) return false;
      if (/[؟?]/u.test(text)) return true;
      if (digitNumbers(text).size === 0) return false;
      const opening = letterWords
        .slice(0, 3)
        .map((word) => word.replace(/^(?:و|ف)(?=\S{3,})/u, ''));
      return opening.some((word) => ITEM_VERBS.has(word));
    });
}

export function questionTextsOf(quiz: BoundarySceneInput): string[] {
  return (quiz.content?.questions ?? []).map((question) => {
    const options = Array.isArray(question.options)
      ? (question.options as Array<{ label?: unknown } | null>)
          .map((option) => (typeof option?.label === 'string' ? option.label : ''))
          .join(' ')
      : '';
    return `${typeof question.question === 'string' ? question.question : ''} ${options}`;
  });
}

function digitNumbers(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of foldBoundaryText(text).matchAll(/-?\d+(?:\.\d+)?/g)) {
    found.add(String(Number(match[0])));
  }
  return found;
}

/**
 * The light, deterministic forms one word is compared by: as written, without a leading
 * clitic (و ف ب ل) and article, without an imperfect prefix (ي ت ن: «يصنف» ~ «صنف»), and
 * without a plural or pronoun suffix (ات ون ين ها ه: «تغيرات» ~ «تغير»). Two words match when
 * their forms meet.
 */
function wordForms(word: string): string[] {
  const forms = new Set<string>([word]);
  const bare = word.replace(/^(?:و|ف|ب|ل)?(?:ال)?/u, '');
  forms.add(bare);
  for (const base of [word, bare]) {
    if (base.length >= 4) forms.add(base.replace(/^[يتن]/u, ''));
    if (base.length >= 5) forms.add(base.replace(/(?:ات|ون|ين|ها|ه)$/u, ''));
  }
  return [...forms].filter((form) => form.length >= 2);
}

/**
 * Whether one of the attempt quiz's questions poses this task: every number the task prints
 * (two or more) appears in one question, or, with fewer numbers, at least half of its
 * content words (three letters or more, prefix-folded) do. Anything less is not confident.
 */
export function posedByQuiz(task: string, questions: readonly string[]): boolean {
  const label = withoutItemLabel(foldBoundaryText(task));
  const numbers = digitNumbers(label);
  if (numbers.size >= 2) {
    return questions.some((question) => {
      const posed = digitNumbers(question);
      return [...numbers].every((number) => posed.has(number));
    });
  }
  const content = words(label).filter((word) => /\p{L}{3,}/u.test(word));
  if (content.length === 0) return false;
  return questions.some((question) => {
    const posed = new Set(words(question).flatMap(wordForms));
    const met = content.filter((word) => wordForms(word).some((form) => posed.has(form)));
    return met.length / content.length >= 0.5;
  });
}

function candidateOf(
  scenes: readonly BoundarySceneInput[],
  index: number,
  units: ReadonlyMap<string, BoundaryBookUnit> | null,
  reasons: string[],
): { kind: AttemptBoundaryCandidate; checkUnitIds: string[] } {
  const scene = scenes[index]!;
  if (!isSlide(scene)) return { kind: 'none', checkUnitIds: [] };
  const cited = unitIdsOf(scene);
  const checks = units ? cited.filter((id) => units.get(id)?.element === 'try_it') : [];
  const exercises = units ? cited.filter((id) => units.get(id)?.element === 'exercise') : [];
  if (isWorkedExample(scene) && followsAttemptQuiz(scenes, index)) {
    if (!units || checks.length + exercises.length > 0) {
      return { kind: 'exercise-solution', checkUnitIds: [...checks, ...exercises] };
    }
  }
  if (isWorkedExample(scene) && checks.length > 0) {
    return { kind: 'one-slide-check', checkUnitIds: checks };
  }
  if (!units && isWorkedExample(scene) && /^تحقق/u.test(foldBoundaryText(scene.title ?? ''))) {
    reasons.push('unit_map_missing_title_fallback');
    return { kind: 'one-slide-check', checkUnitIds: [] };
  }
  if (isWorkedExample(scene) && exercises.length > 0) reasons.push('exercise_without_attempt');
  // R-120: a real pause-and-try on any slide, whatever its units' roles: a strong cue
  // («وقف المقطع»، «حاول تحل بنفسك»، «قبل ما نشوف الحل») with speech after it.
  if (hasTryFollowedBySpeech(scene)) {
    reasons.push('pause_and_try_in_slide');
    return { kind: 'slide-try', checkUnitIds: [...checks, ...exercises] };
  }
  return { kind: 'none', checkUnitIds: [] };
}

/**
 * GTP fix-plan V1.1 D1-review Minor 3: whether one slide can be a held candidate, judged
 * from the slide alone (a superset of {@link candidateOf}: every worked example — the
 * one-slide-check and exercise-solution cases need one — or a slide whose narration has a
 * try cue followed by speech). The generation gate uses it to keep authored rechecks out of
 * scenes the delivery may hold.
 */
export function isHeldCandidateSlide(scene: BoundarySceneInput): boolean {
  return isSlide(scene) && (isWorkedExample(scene) || hasTryFollowedBySpeech(scene));
}

/** A strong pause/try cue in a speech action that has more speech after it. */
function hasTryFollowedBySpeech(scene: BoundarySceneInput): boolean {
  const speech = (scene.actions ?? []).filter(
    (action) =>
      action.type === 'speech' && typeof action.text === 'string' && action.text.trim() !== '',
  );
  // R-140: on a worked example any cue counts (when in doubt, a candidate is protected);
  // elsewhere only a strong one.
  const cueOf = isWorkedExample(scene) ? isAttemptCue : isStrongAttemptCue;
  let lastCue = -1;
  speech.forEach((action, at) => {
    if (cueOf(action.text)) lastCue = at;
  });
  return lastCue >= 0 && lastCue < speech.length - 1;
}

// ---------------------------------------------------------------- elements

interface ElementView {
  id: string;
  type: string;
  text: string;
}

function textOfElement(element: Record<string, unknown>): string {
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) parts.push(value);
  };
  push(element.content);
  push(element.latex);
  push(element.text);
  const shapeText = element.text as { content?: unknown } | undefined;
  if (shapeText && typeof shapeText === 'object') push(shapeText.content);
  const data = element.data;
  if (Array.isArray(data)) {
    for (const row of data) {
      if (Array.isArray(row)) {
        for (const cell of row) push((cell as { text?: unknown } | null)?.text ?? cell);
      }
    }
  }
  return parts.join(' ');
}

function elementsOf(scene: BoundarySceneInput): ElementView[] {
  return (scene.content?.canvas?.elements ?? [])
    .filter((element) => typeof element.id === 'string')
    .map((element) => ({
      id: element.id as string,
      type: typeof element.type === 'string' ? element.type : 'unknown',
      text: textOfElement(element),
    }));
}

function compact(text: string): string {
  return foldBoundaryText(text).replace(/\s+/g, '').toLowerCase();
}

/**
 * Share of an element's words that the item text also has. An element with under three
 * letter words (a formula, a point, a number) counts only when the item text prints it as
 * it stands: shared digits alone («-6+6=4(-3+3)=0» against «(-3, -6)») never make an item.
 */
function itemCoverage(
  elementText: string,
  itemWords: ReadonlySet<string>,
  itemText: string,
): number {
  if (itemWords.size === 0) return 0;
  const own = words(elementText);
  const letterWords = own.filter((word) => /\p{L}{2,}/u.test(word));
  if (letterWords.length < 3) {
    const shown = compact(elementText);
    // A one- or two-character label («A», «4») is in every item text: never an item by text.
    return shown.length >= 3 && compact(itemText).includes(shown) ? 1 : 0;
  }
  return own.filter((word) => itemWords.has(word)).length / own.length;
}

function isTitleElement(element: ElementView, title: string): boolean {
  if (element.type !== 'text' || !title.trim()) return false;
  const own = foldBoundaryText(element.text)
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim();
  const head = foldBoundaryText(title)
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim();
  return own.replace(/\s+/g, ' ') === head.replace(/\s+/g, ' ');
}

const SPOTLIGHTS: ReadonlySet<string> = new Set(['spotlight', 'laser']);

// ---------------------------------------------------------------- the detector

function notApplicable(
  scene: BoundarySceneInput,
  candidate: AttemptBoundaryCandidate,
  reasons: string[],
): SceneAttemptBoundary {
  return {
    sceneId: scene.id,
    order: typeof scene.order === 'number' ? scene.order : null,
    candidate,
    speechClass: 'not-applicable',
    elementClass: 'not-applicable',
    boundaryClass: 'not-applicable',
    fullyProtected: false,
    boundaryActionIndex: null,
    checkUnitIds: [],
    itemActionIds: [],
    cueActionIds: [],
    preReleaseActionIds: [],
    protectedActionIds: [],
    itemElementIds: [],
    decorationElementIds: [],
    protectedElementIds: [],
    legacyValidator: 'not-run',
    reasons,
  };
}

function actionIdOf(action: BoundaryActionInput, index: number): string {
  return typeof action.id === 'string' && action.id ? action.id : `#${index}`;
}

interface SpeechAnalysis {
  speechClass: AttemptBoundarySpeechClass;
  boundaryActionIndex: number | null;
  itemActionIndexes: number[];
  cueActionIndexes: number[];
  legacyValidator: LegacyValidatorResult;
}

function analyseOneSlideCheckSpeech(
  actions: readonly BoundaryActionInput[],
  itemText: string,
  evidence: AnswerEvidence,
  answers: readonly string[],
  reasons: string[],
): SpeechAnalysis {
  const speech = actions
    .map((action, index) => ({ action, index }))
    .filter(
      ({ action }) =>
        action.type === 'speech' && typeof action.text === 'string' && action.text.trim() !== '',
    );
  const none = (speechClass: AttemptBoundarySpeechClass): SpeechAnalysis => ({
    speechClass,
    boundaryActionIndex: null,
    itemActionIndexes: [],
    cueActionIndexes: [],
    legacyValidator: 'not-run',
  });
  const cues = speech.map(({ action }) => isAttemptCue(action.text));
  const first = cues.indexOf(true);
  if (first < 0) {
    reasons.push('no_cue');
    return none('missing');
  }
  let last = first;
  while (last + 1 < cues.length && cues[last + 1]) last += 1;
  if (cues.slice(last + 1).some(Boolean)) {
    reasons.push('several_cue_candidates');
    return none('ambiguous');
  }
  const itemWords = new Set(words(itemText));
  const solvesBeforeCue = (text: string) =>
    statesAnswer(text, evidence) ||
    sentences(text).some(
      (sentence) =>
        SOLUTION_STEP.test(sentence) && itemCoverage(sentence, itemWords, itemText) < 0.6,
    );
  // Item reading before the cue, and each cue action's own text up to its cue sentence.
  for (let at = 0; at < first; at += 1) {
    if (solvesBeforeCue(speech[at]!.action.text as string)) {
      reasons.push(
        statesAnswer(speech[at]!.action.text as string, evidence)
          ? 'answer_before_cue'
          : 'solution_step_before_cue',
      );
      return none('ambiguous');
    }
  }
  for (let at = first; at <= last; at += 1) {
    const parts = sentences(speech[at]!.action.text as string);
    const cueAt = parts.findIndex((sentence) => isAttemptCue(sentence));
    const before = cueAt < 0 ? [] : parts.slice(0, cueAt);
    const after = cueAt < 0 ? parts : parts.slice(cueAt + 1);
    if (before.some(solvesBeforeCue)) {
      reasons.push('answer_before_cue');
      return none('ambiguous');
    }
    const trailing = after.join(' ');
    // The cue's own sentence may carry the answer, or more sentences may follow it.
    const cueSentence = cueAt < 0 ? '' : parts[cueAt]!;
    // A short signpost after the cue («بعدها نشوف كيف …») is not a solution; numbers the
    // items do not print, a solving step, or a long tail are (unconfident → mixed).
    const givens = numbersIn(itemText);
    if (
      statesAnswer(cueSentence, evidence) ||
      statesAnswer(trailing, evidence) ||
      SOLUTION_STEP.test(trailing) ||
      [...numbersIn(trailing)].some((number) => !givens.has(number)) ||
      words(trailing).length >= 15
    ) {
      reasons.push('solution_in_cue_action');
      return {
        ...none('mixed'),
        cueActionIndexes: speech.slice(first, last + 1).map(({ index }) => index),
      };
    }
  }
  if (last === speech.length - 1) {
    reasons.push('no_solution_after_cue');
    return none('ambiguous');
  }
  const boundaryActionIndex = speech[last]!.index + 1;
  const legacy = validateOneSlideCheckAnswerBoundary(
    speech.map(({ action }) => action.text as string),
    answers,
  );
  if (!legacy.ok) {
    reasons.push(`legacy_validator_${legacy.reason ?? 'disagrees'}`);
    return { ...none('ambiguous'), legacyValidator: 'disagrees' };
  }
  return {
    speechClass: 'clean',
    boundaryActionIndex,
    itemActionIndexes: speech.slice(0, first).map(({ index }) => index),
    cueActionIndexes: speech.slice(first, last + 1).map(({ index }) => index),
    legacyValidator: 'agrees',
  };
}

/** D1 + D2 for one scene of a Stage (its neighbours decide the exercise-solution case). */
export function detectSceneAttemptBoundary(
  scenes: readonly BoundarySceneInput[],
  index: number,
  context: BoundaryDetectorContext = {},
): SceneAttemptBoundary {
  const scene = scenes[index]!;
  const reasons: string[] = [];
  const units = context.units
    ? new Map(context.units.map((unit) => [String(unit.contentUnitId), unit] as const))
    : null;
  const { kind, checkUnitIds } = candidateOf(scenes, index, units, reasons);
  if (kind === 'none') return notApplicable(scene, kind, reasons);
  // GTP fix-plan V1.1 C1 lead ruling (6 Dec): an in-slide held scene whose bound proof
  // activity (K5, `proofActivityIdOf`) is an `independent_application` is an independent
  // attempt — derived from the stored activity, no scene flag (the development-only
  // `independentAttempt` flag, which nothing set, is gone).
  if (
    (kind === 'one-slide-check' || kind === 'slide-try') &&
    proofPatternOf(scene) === 'independent_application'
  ) {
    reasons.push('independent_application_proof');
  }

  const actions = scene.actions ?? [];
  const elements = elementsOf(scene);
  const title = scene.title ?? '';
  const decoration = elements.filter(
    (element) =>
      isTitleElement(element, title) ||
      ((element.type === 'line' || element.type === 'shape') && element.text.trim() === ''),
  );
  const decorationIds = new Set(decoration.map((element) => element.id));
  const attemptQuiz = kind === 'exercise-solution' ? attemptQuizBefore(scenes, index) : null;
  const base = {
    sceneId: scene.id,
    order: typeof scene.order === 'number' ? scene.order : null,
    candidate: kind,
    checkUnitIds,
    ...(attemptQuiz ? { attemptQuizSceneId: attemptQuiz.id } : {}),
    decorationElementIds: [...decorationIds],
  };

  if (kind === 'exercise-solution') {
    // R-119: the attempt quiz is the cue only for the tasks it posed. A task the slide
    // solves that the quiz did not ask, with no cue of its own, was never tried.
    const quiz = attemptQuizBefore(scenes, index);
    const questions = quiz ? questionTextsOf(quiz) : [];
    const unposed = taskStatementsOf(scene).filter((task) => !posedByQuiz(task, questions));
    const ownCue = actions.some((action) => action.type === 'speech' && isAttemptCue(action.text));
    if (unposed.length > 0 && !ownCue) {
      reasons.push('task_not_posed_by_attempt_quiz', 'scene_fully_protected');
      return {
        ...base,
        speechClass: 'missing',
        elementClass: 'not-applicable',
        boundaryClass: 'missing',
        fullyProtected: true,
        boundaryActionIndex: null,
        itemActionIds: [],
        cueActionIds: [],
        preReleaseActionIds: [],
        protectedActionIds: actions.map(actionIdOf),
        itemElementIds: [],
        protectedElementIds: elements.filter((e) => !decorationIds.has(e.id)).map((e) => e.id),
        legacyValidator: 'not-run',
        reasons,
      };
    }
    // With a cue of its own, the slide is classified by its speech like a one-slide check.
    if (unposed.length > 0) reasons.push('task_not_posed_by_attempt_quiz', 'own_cue_in_slide');
  }

  if (kind === 'exercise-solution' && !reasons.includes('own_cue_in_slide')) {
    reasons.push('boundary_is_attempt_quiz');
    return {
      ...base,
      speechClass: 'clean',
      elementClass: 'separable',
      boundaryClass: 'clean',
      fullyProtected: false,
      boundaryActionIndex: 0,
      itemActionIds: [],
      cueActionIds: [],
      preReleaseActionIds: [],
      protectedActionIds: actions.map(actionIdOf),
      itemElementIds: [],
      protectedElementIds: elements.filter((e) => !decorationIds.has(e.id)).map((e) => e.id),
      legacyValidator: 'not-run',
      reasons,
    };
  }

  const itemText = checkUnitIds
    .map((id) => units?.get(id)?.text ?? '')
    .filter(Boolean)
    .join('\n');
  if (units && checkUnitIds.length > 0 && !itemText) reasons.push('item_text_missing');
  const answers = checkUnitIds.flatMap((id) => context.expectedAnswers?.[id] ?? []);
  if (answers.length === 0) reasons.push('no_expected_answers');
  const evidence = answerEvidence(answers, itemText);
  const speech = analyseOneSlideCheckSpeech(actions, itemText, evidence, answers, reasons);

  const allProtected = (speechClass: AttemptBoundarySpeechClass): SceneAttemptBoundary => ({
    ...base,
    speechClass,
    elementClass: 'not-applicable',
    boundaryClass: speechClass,
    fullyProtected: true,
    boundaryActionIndex: null,
    itemActionIds: [],
    cueActionIds: speech.cueActionIndexes.map((at) => actionIdOf(actions[at]!, at)),
    preReleaseActionIds: [],
    protectedActionIds: actions.map(actionIdOf),
    itemElementIds: [],
    protectedElementIds: elements.filter((e) => !decorationIds.has(e.id)).map((e) => e.id),
    legacyValidator: speech.legacyValidator,
    reasons,
  });
  if (speech.speechClass !== 'clean' || speech.boundaryActionIndex === null) {
    reasons.push('scene_fully_protected');
    return allProtected(speech.speechClass);
  }

  // D2: the protected-element classifier, on a clean boundary.
  const boundary = speech.boundaryActionIndex;
  const firstSpotlight = new Map<string, number>();
  actions.forEach((action, at) => {
    if (SPOTLIGHTS.has(action.type) && typeof action.elementId === 'string') {
      if (!firstSpotlight.has(action.elementId)) firstSpotlight.set(action.elementId, at);
    }
  });
  const itemWords = new Set(words(itemText));
  const items: string[] = [];
  const protectedIds: string[] = [];
  let unsafe = false;
  const unsafeBecause = (reason: string) => {
    unsafe = true;
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  for (const element of elements) {
    if (decorationIds.has(element.id)) continue;
    const spotlitAt = firstSpotlight.get(element.id);
    const spotlitBefore = spotlitAt !== undefined && spotlitAt < boundary;
    const coverage = element.text ? itemCoverage(element.text, itemWords, itemText) : 0;
    const answerBearing = element.text !== '' && statesAnswer(element.text, evidence);
    if (element.type === 'image' || element.type === 'video' || element.type === 'audio') {
      // Images: protected unless they appear in the source check unit, which no field proves.
      if (spotlitBefore) unsafeBecause('item_image_unverified');
      protectedIds.push(element.id);
      continue;
    }
    const textItem = coverage >= 0.8;
    if (textItem || spotlitBefore) {
      // A shown element must be the items alone: an answer, or (when the item text is
      // known) words the items do not have, make the canvas unsafe to split.
      if (answerBearing) unsafeBecause('answer_in_item_element');
      else if (!textItem && itemWords.size > 0) unsafeBecause('item_element_mixed');
      items.push(element.id);
      continue;
    }
    // Neither items nor decoration: held (conservative); hiding it is always safe.
    protectedIds.push(element.id);
  }
  if (items.length === 0) unsafeBecause('no_item_element');
  const boardBefore = actions
    .slice(0, boundary)
    .some((action) => action.type.startsWith('wb_') && action.type !== 'wb_close');
  if (boardBefore) unsafeBecause('board_before_boundary');

  const protectedElementIds = new Set(protectedIds);
  const preRelease: string[] = [];
  const held: string[] = [];
  actions.forEach((action, at) => {
    const id = actionIdOf(action, at);
    const pointsAtHeld =
      SPOTLIGHTS.has(action.type) &&
      typeof action.elementId === 'string' &&
      (protectedElementIds.has(action.elementId) || unsafe);
    if (at < boundary && !pointsAtHeld && !action.type.startsWith('wb_')) preRelease.push(id);
    else held.push(id);
  });
  const itemActionIds = speech.itemActionIndexes.map((at) => actionIdOf(actions[at]!, at));
  const cueActionIds = speech.cueActionIndexes.map((at) => actionIdOf(actions[at]!, at));
  if (unsafe) {
    reasons.push('scene_fully_protected');
    return {
      ...base,
      speechClass: 'clean',
      elementClass: 'unsafe-split',
      boundaryClass: 'unsafe-split',
      fullyProtected: true,
      boundaryActionIndex: boundary,
      itemActionIds,
      cueActionIds,
      // D3: the item-reading actions are heard when they are clean; the canvas is the card.
      preReleaseActionIds: preRelease,
      protectedActionIds: held,
      itemElementIds: [],
      protectedElementIds: elements.filter((e) => !decorationIds.has(e.id)).map((e) => e.id),
      legacyValidator: speech.legacyValidator,
      reasons,
    };
  }
  return {
    ...base,
    speechClass: 'clean',
    elementClass: 'separable',
    boundaryClass: 'clean',
    fullyProtected: false,
    boundaryActionIndex: boundary,
    itemActionIds,
    cueActionIds,
    preReleaseActionIds: preRelease,
    protectedActionIds: held,
    itemElementIds: items,
    protectedElementIds: protectedIds,
    legacyValidator: speech.legacyValidator,
    reasons,
  };
}

/** D1 + D2 for every scene of a Stage, in order. */
export function detectAttemptBoundaries(
  scenes: readonly BoundarySceneInput[],
  context: BoundaryDetectorContext = {},
): SceneAttemptBoundary[] {
  return scenes.map((_scene, index) => detectSceneAttemptBoundary(scenes, index, context));
}

// ---------------------------------------------------------------- guide answers

interface GuideItemLike {
  contentUnitId?: unknown;
  status?: unknown;
  answer?: { type?: unknown; value?: unknown; unit?: unknown } | null;
}

/**
 * The expected answers per content unit from a pinned `teacherGuide` (approved and settled
 * items with an answer; numbers as digits, choices and texts as printed; booleans skipped).
 */
export function expectedAnswersFromTeacherGuide(
  guide: { items?: readonly GuideItemLike[] } | null | undefined,
): Record<string, string[]> {
  const answers: Record<string, string[]> = {};
  for (const item of guide?.items ?? []) {
    if (item.status !== 'approved' && item.status !== 'settled') continue;
    const value = item.answer?.value;
    if (item.answer?.type === 'bool' || value === undefined || value === null) continue;
    const unitId = String(item.contentUnitId ?? '');
    if (!unitId) continue;
    (answers[unitId] ??= []).push(String(value));
  }
  return answers;
}
