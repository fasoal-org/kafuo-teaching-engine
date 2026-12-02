/**
 * g5.v12 fact coverage (fact-coverage plan, 28 Nov 2026): the facts a book unit prints, and
 * whether a teaching slide carries each of them.
 *
 * Why. Until g5.v12 a unit counted as taught as soon as one teaching slide cited it
 * (`book-coverage.ts` `cites`), so a slide on how ozone forms passed for a unit that also
 * prints how ozone is measured, the scientist Dobson and the unit DU (lesson 309, unit
 * 5693). Here a unit's approved text is read for the facts it prints, and each one is
 * taught only when a teaching slide prints it too.
 *
 * What a fact is (the owner's list), and how each is read:
 * - a number with its unit or a per cent («300 دوبسون (DU)», «90%», «125-200 DU»): with
 *   the unit's other printed name, so «300 DU» and «300 وحدة دوبسون» are one fact;
 * - a year («1928م», «1417هـ», «1976-1889م») and a date in words («عشرينيات القرن
 *   الماضي», «أواخر القرن التاسع عشر»);
 * - a Latin acronym or formula («UVB», «CFCs», «O₃»), alone: an English phrase is none;
 * - a scientist's name after a title («العالم البريطاني دوبسون», «ابن سينا»), with the
 *   Latin name printed beside it («Thomas Midgley»);
 * - an instrument («مطياف بريور», «جهاز الحاسوب») and a named place («مدينة القصب»);
 * - a member of a printed list: after a way («عن طريق بالونات أو أقمار اصطناعية»), an
 *   example («مثل الشواطئ»), a part of a whole («ومنها الكثافة», «الكثير من الراحة
 *   والرفاهية»), what a thing is made of («مكونة من الكلور والفلور والكربون»), an
 *   enumeration («تعد الكثافة واللون …»), what is made («بصناعة الكريمات») or a list a
 *   colon opens («إلى نوعين: …»);
 * - a definition: the term and the words that define it («المادة: كل شيء له كتلة ويشغل
 *   حيزًا») — the book's «تسمى / يسمى / هو / هي», an apposition («المادة الصلبة حالة من
 *   حالات المادة») or what a word refers to («كلمة غاز تشير إلى …»);
 * - a key statement: one of the book's bullets («• يكوّن مركب كربونات النحاس …»).
 *
 * Rules, all pure and deterministic on the approved book text (F-4): a fact is never
 * invented, and nothing the book does not print is ever asked for.
 * - Scope (F-5): a required CONCEPT unit of a lesson part — a key concept, or the kind-less
 *   text that continues a part — at least {@link FACT_UNIT_MIN_CHARS} long. Worked examples,
 *   checks, exercises and side notes print no facts here, so a mathematics lesson's
 *   examples cannot flood the check (lesson 329: one fact; lesson 334: five).
 * - Text (F-6): a unit's paragraph groups as `book-paragraphs.ts` reads them, its own
 *   figure captions included. A picture's machine-written description (a long English line)
 *   is not the book's text and prints no fact.
 * - Taught: the fact appears in the title or key points of a teaching slide — never an
 *   orientation, a summary or a check — that cites the unit, or any teaching slide of the
 *   unit's lesson part. After the Scenes are written the same read is made on what the
 *   slides show.
 * - Normalisation, on both sides: the guide comparator's digit and letter reading (Western
 *   digits, no diacritics or tatweel, one alef and ta-marbuta form) and the agent reader's
 *   LaTeX linearization. A list member or a term is matched with a light morphology: the
 *   article, the feminine and the plural. A definition or a statement is taught when the
 *   term and {@link DEFINITION_TAUGHT_SHARE} of its words are printed.
 *
 * Hand check on the five test lessons (`tests/fixtures/fact-coverage/hand-check.json`):
 * every printed fact was read against the book. Precision 98% on chemistry 309 (one list
 * member of no value) and 100% on 349, 310, 329 and 334; recall 77%, 75%, 58%, 33% and
 * 56%: the facts it does not read are lists and statements no cue introduces, places
 * without a place word, and numbers printed only in a table.
 *
 * The check is a RECORD for the repair and the AI package reviewer, never a gate: a
 * lexical miss alone never blocks Submit. What a repair cannot put right is kept on the
 * attempt and given to the reviewer as hints.
 */
import { htmlToPlainText, latexToPlainText } from '@/lib/server/teaching-package/agent-read/text';
import {
  normalizeGuideDigits,
  normalizeGuideText,
  normalizeGuideUnit,
} from '@/lib/server/teaching-package/guide-answer-compare';
import { canvasLines } from '@/lib/server/teaching-package/guide-answer-guard';
import { isAltTextLine, paragraphGroupsOf } from '@/lib/server/teaching-package/book-paragraphs';
import type { SceneOutline } from '@/lib/types/generation';
import type { KafuoBookStructure, KafuoBookStructureUnit } from '@/lib/types/teaching-package';

/** g5.v12: a fact a book unit prints that no teaching slide of its part carries. */
export const FACT_NOT_TAUGHT = 'FACT_NOT_TAUGHT';

/**
 * A concept unit shorter than this is a title and a line or two. 200 keeps a short concept
 * box that prints a definition (maths lesson 329: the counterexample, 224 characters) and
 * leaves out the name-only units (lesson 310: «Introduction to Biology», 23 characters;
 * lesson 334: a postulate number, 140 characters). Worked examples, checks and side notes
 * are out of scope whatever their length, so a mathematics lesson's examples cannot flood
 * the check.
 */
export const FACT_UNIT_MIN_CHARS = 200;

export type BookFactKind =
  | 'number'
  | 'percent'
  | 'year'
  | 'acronym'
  | 'name'
  | 'instrument'
  | 'list'
  | 'term'
  | 'definition'
  | 'statement';

/** How a fact is recognised in a slide (every form folded, see {@link fold}). */
export type FactMatch =
  | { type: 'number'; value: string; to?: string; unit?: string; unitArabic?: string[] }
  | { type: 'percent'; value: string; to?: string }
  | { type: 'year'; value: string; to?: string }
  | { type: 'acronym'; token: string }
  /** A name or an instrument: any one of its distinctive tokens teaches it. */
  | { type: 'token'; anyOf: string[] }
  /** A list member or a term: every token, in order. */
  | { type: 'phrase'; tokens: string[] }
  /** A term with the words of its definition: the term, and most of those words. */
  | { type: 'definition'; tokens: string[]; words: string[] }
  /** A key statement: most of its words. */
  | { type: 'statement'; words: string[] };

export interface BookFact {
  kind: BookFactKind;
  /** As the book prints it («300 دوبسون (DU)»). */
  text: string;
  /** The same fact in another of its printed forms (a Latin name, an Arabic unit word). */
  aliases: string[];
  /** Stable for one fact of one unit: two printings of it share their key. */
  key: string;
  /** The paragraph group of the unit the fact lies in (0-based). */
  groupIndex: number;
  /** The book's sentence the fact is printed in, verbatim: what a repair hands on. */
  sentence: string;
  /** A quiz should prefer it: a number, a name, an instrument, a list, a term, a definition. */
  examinable: boolean;
  match: FactMatch;
}

/** One paragraph group of a unit's text. */
export interface FactGroup {
  index: number;
  text: string;
}

export interface FactGap {
  code: typeof FACT_NOT_TAUGHT;
  unitId: string;
  groupIndex: number;
  fact: BookFact;
  message: string;
}

/** A slide as the check reads it: what it cites and the text it prints. */
export interface FactSlide {
  unitIds: readonly string[];
  /** A teaching slide: not a cover, a transition, an orientation, a summary or a check. */
  teaches: boolean;
  text: string;
}

// ── Text as the check reads it ──────────────────────────────────────────────────────────

/** Tashkeel, the Quranic marks, the dagger alef and tatweel (the class the comparator folds). */
const ARABIC_MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
/** Direction marks and zero-width characters a PDF text carries. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u206A-\u206F\uFEFF]/g;
const ARABIC_WORD = '[\\u0600-\\u06FF]+';

/** A degree written in LaTeX («25^\circ\text{C}», «{\degree}F»): the linearizer keeps
 *  `\circ` as a word when a letter follows it at once. */
const DEGREE = /\^\{?\\(?:circ|degree)\}?|\\(?:circ|degree)(?![A-Za-z])/gu;

/** Tags and LaTeX linearized, the invisible marks a PDF leaves out. */
function plainText(text: string): string {
  return latexToPlainText(htmlToPlainText(text.replace(DEGREE, '°'))).replace(INVISIBLE, '');
}

/** Digits and letters folded, punctuation kept (a list's commas, a colon). */
function soft(text: string): string {
  return normalizeGuideDigits(text)
    .normalize('NFKC')
    .replace(ARABIC_MARKS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Text for matching: {@link soft} with the punctuation `normalizeGuideText` drops. */
function fold(text: string): string {
  return normalizeGuideText(soft(plainText(text)));
}

/** A token without the brackets and the stops around it; «90%» and «25°c» keep their sign. */
function core(token: string): string {
  return token.replace(/^[^\p{L}\p{N}%°]+/u, '').replace(/[^\p{L}\p{N}%°]+$/u, '');
}

// ── Paragraph groups and sentences ───────────────────────────────────────────────────────

export function factGroupsOf(unitText: string): FactGroup[] {
  return paragraphGroupsOf(plainText(unitText)).map((text, index) => ({ index, text }));
}

/** A credit under a figure or a table («* المصدر: …»): where a fact is taken from, not one. */
const SOURCE_LINE = /^\*?\s*المصدر/u;

/** A structured content block from the normalized manifest (W1: block-type filtering). */
export interface FactTextBlock {
  blockType?: string | null;
  role?: string | null;
  text?: string | null;
  disposition?: 'included' | 'excluded';
}

const IMAGE_DESCRIPTION_BLOCK_TYPES = new Set([
  'figure',
  'image',
  'picture',
  'photo',
  'image_description',
  'figure_description',
  'visual_description',
  'picture_description',
  'alt_text',
]);

const IMAGE_DESCRIPTION_BLOCK_ROLES = new Set([
  'image_description',
  'figure_description',
  'visual_description',
  'picture_description',
  'alt_text',
  'generated_description',
]);

/**
 * W1 (all flow versions, D-1): exclude generated image-description text from fact evidence
 * by block type, not by text pattern. Printed captions (`caption`, `figure_caption`) and
 * printed data (`table`, `text`, `paragraph`, `heading`, etc.) stay.
 */
export function isGeneratedImageDescriptionBlock(block: FactTextBlock): boolean {
  if (block.disposition === 'excluded') return true;
  const blockType = (block.blockType ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (IMAGE_DESCRIPTION_BLOCK_TYPES.has(blockType)) return true;
  const role = (block.role ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return IMAGE_DESCRIPTION_BLOCK_ROLES.has(role);
}

/** Join non-image-description blocks into fact-extractor prose text. */
export function factTextFromBlocks(blocks: readonly FactTextBlock[]): string {
  return blocks
    .filter((block) => !isGeneratedImageDescriptionBlock(block))
    .map((block) => (block.text ?? '').trim())
    .filter((text) => text.length > 0)
    .join('\n');
}

/** The sentences of a text, verbatim, in order. */
function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (!'.؟!…؛;?'.includes(text[at]!)) continue;
    // A point between two digits is a decimal («0.0014»), never the end of a sentence.
    // A full stop after a number followed by a space/letter («30. A street lamp») DOES end the sentence.
    if (text[at] === '.' && /\d/u.test(text[at - 1] ?? '') && /\d/u.test(text[at + 1] ?? '')) {
      continue;
    }
    const rest = text.slice(at + 1);
    if (rest.trim() !== '' && !/^\s/u.test(rest)) continue;
    const sentence = text.slice(start, at + 1).trim();
    if (sentence !== '') sentences.push(sentence);
    start = at + 1;
  }
  const last = text.slice(start).trim();
  if (last !== '') sentences.push(last);
  return sentences;
}

// ── Words ────────────────────────────────────────────────────────────────────────────────

/** The article and the conjunctions a token may carry («والرفاهية», «بالمحافظة», «الخواص»). */
const ARTICLE = /^(?:وال|بال|كال|فال|لل|ال)/u;

/** A token's forms: itself, without its article, and without a hamzat wasl the article
 *  hides («اصطناعية» is printed «الصناعية» with the article). */
function formsOf(word: string): string[] {
  const forms = [word];
  const bare = word.replace(ARTICLE, '');
  if (bare === word || bare.length < 2) return forms;
  forms.push(bare);
  if (bare.startsWith('ا') && bare.length >= 4) forms.push(bare.slice(1));
  return forms;
}

/** The weak radicals (ا و ي) out, the first letter kept: what is left of a root pattern. */
function skeleton(word: string): string {
  return word.replace(/[اوي]/gu, (letter, at: number) => (at === 0 ? letter : ''));
}

/** The strong radicals in the order they are printed. */
function radicals(word: string): string {
  return word.replace(/[اوي]/gu, '');
}

/**
 * A word's forms, tried one against the other word's. A word that starts with a glued
 * article has two readings, the word as printed and the article taken off, since no rule
 * tells «بالونات» (balloons) from «بالمحافظة»; each reading is then taken as it is,
 * without a feminine or broken-plural «ات», without a sound-plural «ون / ين», and without
 * an accusative «ا».
 */
function uninflected(word: string): string[] {
  const readings = [word, word.replace(ARTICLE, '')];
  const forms = readings.flatMap((reading) => [
    reading,
    reading.replace(/ات$/u, 'ه'),
    reading.replace(/(?:ون|ين)$/u, ''),
    reading.replace(/(?<=\S{3,})ا$/u, ''),
  ]);
  const kept = [...new Set(forms.filter((form) => form.length >= 2))];
  return kept.length > 0 ? kept : [word];
}

/** A word's identity for two printings of one fact: its article and accusative off. */
function reduced(word: string): string {
  return word.replace(ARTICLE, '').replace(/(?<=\S{3,})ا$/u, '');
}

/** The same word: equal, or one with its article where the other has none. */
function sameWord(fact: string, slide: string): boolean {
  const slideForms = formsOf(slide);
  return formsOf(fact).some((form) => slideForms.includes(form));
}

function tokenMatches(fact: string, slide: string): boolean {
  if (sameWord(fact, slide)) return true;
  // Each word as printed and without its article: «البالون» is «بالونات» in the singular.
  const left = uninflected(fact);
  const right = uninflected(slide);
  for (const a of left) {
    for (const b of right) {
      if (sameWord(a, b)) return true;
      if (a.length < 4 || b.length < 4) continue;
      const l = skeleton(a);
      const r = skeleton(b);
      if (l === r) return true;
      if (
        Math.abs(l.length - r.length) <= 2 &&
        l.length >= 3 &&
        r.length >= 3 &&
        (l.startsWith(r) || r.startsWith(l))
      ) {
        return true;
      }
      // A broken plural: the same radicals, the same first and last one, the feminine
      // ending off («أقمار» / «قمر», «صواريخ» / «صاروخ»).
      const ra = radicals(a.replace(/ه$/u, ''));
      const rb = radicals(b.replace(/ه$/u, ''));
      if (
        ra.length >= 3 &&
        [...ra].sort().join('') === [...rb].sort().join('') &&
        ra[0] === rb[0] &&
        ra.at(-1) === rb.at(-1)
      ) {
        return true;
      }
    }
  }
  // A synonym is not the book's word («اصطناعية» for «الصناعية»): it does not teach the
  // fact. The AI package reviewer reads those (F-W3); a letter run shared by two long
  // words says nothing («الكريمات» and «الكيمياء» share three quarters of one).
  return false;
}

/** The words a name, a list member or a term never is made of. */
const GENERIC = new Set([
  'ابن',
  'ابو',
  'عبد',
  'بن',
  'بنت',
  'الذي',
  'التي',
  'هذا',
  'هذه',
  'ذلك',
  'تلك',
  'غير',
  'سوا',
  'غيرها',
  'غيرهم',
  'غيرهن',
  'بعض',
  'بعضها',
  'بعضهم',
  'فيه',
  'فيها',
  'عليه',
  'عليها',
  'كل',
  'جميع',
  'كافة',
  'مثل',
  'مثلا',
  'ومن',
  'هو',
  'هي',
  'هم',
  'هما',
]);

/** The words after which a list member, a name or a term ends. */
const BOUNDARY = new Set([
  'في',
  'من',
  'عن',
  'الي',
  'الى',
  'علي',
  'مع',
  'حتي',
  'حتى',
  'ثم',
  'او',
  'ام',
  'ان',
  'بان',
  'بانها',
  'بانه',
  'الذي',
  'التي',
  'الذين',
  'اللواتي',
  'اللذان',
  'هو',
  'هي',
  'هم',
  'هما',
  'كن',
  'كان',
  'كانت',
  'يكون',
  'تكون',
  'لم',
  'لن',
  'لا',
  'ما',
  'قد',
  'سوف',
  'اذا',
  'اذ',
  'لان',
  'حيث',
  'بحيث',
  'بينما',
  'بعد',
  'قبل',
  'اثناء',
  'عند',
  'عندما',
  'مثلما',
  'كما',
  'سواء',
  'اي',
  'ايا',
  'احد',
  'احدي',
  'غير',
  'سوا',
  'دون',
  'خلال',
  'منذ',
  'نحو',
  'عبر',
  'وسط',
  'بين',
  'لدى',
  'لدي',
  'امام',
  'خلف',
  'فوق',
  'تحت',
]);

/** The «و» a list is joined by is a conjunction, never the first letter of the next word. */
const NOT_A_CONJUNCTION = new Set([
  'وفي',
  'ومن',
  'وعن',
  'وعلي',
  'والى',
  'والي',
  'والذي',
  'والتي',
  'ولكن',
  'وقد',
  'وكان',
  'وهو',
  'وهي',
  'ولم',
  'ولن',
  'وله',
  'ولها',
  'وما',
  'ولا',
  'وغير',
  'ودون',
  'وبعد',
  'وقبل',
  'ومع',
  'وبين',
  'وعند',
  'وحتي',
  'وحتى',
  'وثم',
  'وان',
  'واذا',
  'وهذا',
  'وهذه',
  'وذلك',
  'وتلك',
  'وكذلك',
]);

/** A list's separators. */
const SEPARATOR = /^[،,;؛]$/u;

/** A word after a name's title («العالم») that says where he is from, not who he is. */
const NAME_QUALIFIER = new Set([
  'المسلم',
  'المسلمه',
  'البريطاني',
  'السعودي',
  'الامريكي',
  'المصري',
  'الفرنسي',
  'الانجليزي',
  'الالماني',
  'الياباني',
  'الايطالي',
  'الهندي',
  'الصيني',
  'النمساوي',
  'السويسري',
  'الروسي',
  'اليوناني',
  'الاسلامي',
  'العربي',
  'التركي',
  'الفارسي',
  'العراقي',
  'المغربي',
  'الاندلسي',
  'الكبير',
  'المشهور',
  'الشهير',
  'المعروف',
  'البارز',
  'الرائد',
  'الشاب',
  'القديم',
  'الحديث',
  'البروفيسور',
  'الدكتور',
  'الاستاذ',
  'المهندس',
  'الكيميائي',
  'الفيزيائي',
  'المخترع',
  'الرياضي',
]);

/** A scientist's title («العالم دوبسون»), with the conjunctions it may carry. */
const NAME_TITLE =
  /^(?:و|ف|ب|ل|ك)?(?:ال)?(?:عالم|عالمه|باحث|باحثه|بروفيسور|دكتور|طبيب|استاذ|مهندس|كيميائي|فيزيائي|مخترع|رياضي)$/u;

/** «العالم» as the whole world: never a title before a name. */
const NOT_A_TITLE = new Set([
  'حول',
  'في',
  'كل',
  'جميع',
  'انحاء',
  'ارجاء',
  'مختلف',
  'دول',
  'بلدان',
  'هذا',
  'هذه',
  'ذلك',
  'عالم',
  'عبر',
  'وسط',
  'بين',
  'بلد',
  'مدينه',
  'الي',
  'الى',
  'من',
  'عن',
  'علي',
]);

/** «ابن سينا»: a name's first word where no title is printed. */
const IBN = /^(?:و|ف|ب|ل)?ابن$/u;

/** A name's first words that are completed by a third («أبو بكر الرازي»). */
const THREE_WORD_NAME = new Set(['ابن', 'ابو', 'عبد']);

/** Who gives a thing its name («يسمّيها العلماء "مادة"»): not part of the term. */
const NAMER = new Set(['العلماء', 'العلم', 'الناس', 'الباحثون', 'الباحثين', 'الكيميائيون']);

/** An instrument's head («مطياف بريور»); «جهاز» names one only with the article. */
const INSTRUMENT = /^(?:مطياف|مقياس|تلسكوب|مجهر|بارومتر|ترمومتر|ميزان|مسطره)$/u;

// ── Numbers ──────────────────────────────────────────────────────────────────────────────

/** Unit words the comparator's alias table does not name («م» alone is a metre). */
const EXTRA_UNITS = new Set([
  'م',
  'يوم',
  'ايام',
  'اسبوع',
  'اسابيع',
  'شهر',
  'شهور',
  'اشهر',
  'سنه',
  'سنوات',
  'قرن',
  'قرون',
  'كلفن',
  'نيوتن',
  'جول',
  'كيلوجول',
  'واط',
  'كيلوواط',
  'طن',
  'اوقيه',
  'جالون',
  'رطل',
  'ميكرومتر',
  'مايكرومتر',
  'نانومتر',
  'ميل',
  'يارد',
  'قدم',
  'بوصه',
  'دوبسون',
]);

function isUnitWord(word: string): boolean {
  if (EXTRA_UNITS.has(word)) return true;
  // A plural or an accusative is a unit only when its stem is one («درجات» → «درجة»,
  // «مترًا» → «متر»): «جسيمات» and «عددًا» are plain words.
  const stem = word.replace(/ات$/u, '').replace(/ا$/u, '');
  return stem !== word ? normalizeGuideUnit(stem) !== stem : normalizeGuideUnit(word) !== word;
}

/** A Latin unit as the book prints it («km», «atm», «DU», «°c»). */
const LATIN_UNIT_WORD: ReadonlySet<string> = new Set([
  'm',
  'km',
  'cm',
  'mm',
  'nm',
  'um',
  'µm',
  'g',
  'kg',
  'mg',
  'ug',
  'µg',
  'ng',
  'l',
  'ml',
  'ul',
  'µl',
  'dl',
  's',
  'ms',
  'h',
  'hr',
  'min',
  'n',
  'j',
  'kj',
  'cal',
  'kcal',
  'w',
  'kw',
  'v',
  'mv',
  'kv',
  'a',
  'ma',
  'ohm',
  'pa',
  'kpa',
  'mpa',
  'gpa',
  'atm',
  'bar',
  'mmhg',
  'hz',
  'khz',
  'mhz',
  'ghz',
  'mol',
  'ppm',
  'ppb',
  'ppt',
  'du',
  'k',
  '°c',
  '°f',
  '°',
  'cd',
  'lm',
  'lux',
  't',
  'f',
  'c',
  'sv',
  'gy',
  'bq',
  'wb',
  'mi',
  'ft',
  'lb',
  'oz',
  'gal',
]);

/** A compound of units («g/cm3», «km/h», «m2»), or a bare degree («25°»). Any other short
 *  Latin word after a number is never a unit: the maths book's `\cong` reads «cong». */
const LATIN_COMPOUND_UNIT =
  /^(?:[a-zµ°]{1,4}(?:\/[a-z0-9^]{1,6})+[0-9^]{0,3}|[a-z]{1,3}\d{1,2}|°\s*[a-z]?)$/u;

function isLatinUnit(word: string): boolean {
  return LATIN_UNIT_WORD.has(word) || LATIN_COMPOUND_UNIT.test(word);
}

/** A number, a range, an attached year marker («1928م», «1417ه»), a per cent and a
 *  glued degree («25°C», «1085°»). */
const NUMBER = /^(-?\d+(?:\.\d+)?)(?:-(-?\d+(?:\.\d+)?))?([مه])?(%)?(°[a-z]?)?$/u;

/** A bare number. */
const BARE_NUMBER = /^-?\d+(?:\.\d+)?$/u;

/** «وحدة دوبسون», «وحدات» before a unit word. */
const UNIT_WORD = /^(?:وحد[هة]|وحدات)$/u;

const YEAR_BEFORE = new Set(['عام', 'عامي', 'عامه', 'سنه', 'سنتي']);

/** A date the book prints in words: a decade («عشرينيات القرن الماضي»), a century
 *  («القرن التاسع عشر»), with «أوائل / أواخر / منتصف». */
const WORD_DATE =
  /(?:(?:اوائل|اواخر|منتصف|نهايه|بدايه)\s+)?(?:(?:عشرينيات|ثلاثينيات|اربعينيات|خمسينيات|ستينيات|سبعينيات|ثمانينيات|تسعينيات)(?:\s+القرن\s+(?:الماضي|العشرين|الحادي والعشرين|التاسع عشر)?)?|القرن\s+(?:التاسع عشر|العشرين|الحادي والعشرين|السابع عشر|الثامن عشر|الخامس عشر|السادس عشر|الرابع عشر|الثالث عشر|الثاني عشر|الحادي عشر))/gu;

/** «50 م» is a metre: «م» marks a year only on four digits. */
const HIJRI = 'ه';

// ── Acronyms ──────────────────────────────────────────────────────────────────────────────

/** A word of the book's Latin alphabet, a subscript counted in (O₃), as a whole token. */
const LATIN_WORD = /^[A-Za-z][A-Za-z0-9₀-₉]*(?:-[A-Za-z0-9₀-₉]+)*$/u;

/** A chemical formula (O₃, CO₂): an element symbol with a subscript. */
const FORMULA = /^[A-Z][a-z]?(?:[₀-₉]+|\d+)$/u;

/** An acronym: two capital letters at least («DU», «UVB», «CFCs», «NaCl»), or a formula. */
function isAcronym(word: string): boolean {
  return FORMULA.test(word) || word.replace(/[^A-Z]/g, '').length >= 2;
}

// ── Lists ─────────────────────────────────────────────────────────────────────────────────

type ListMode = 'way' | 'example' | 'partitive' | 'make' | 'colon' | 'composition';

/** How a printed list is introduced, and so how its members are cut apart. */
const LIST_CUES: ReadonlyArray<{ cue: RegExp; mode: ListMode; split?: true }> = [
  // «عن طريق أجهزة …، أو عن طريق بالونات أو أقمار اصطناعية أو صواريخ»
  { cue: /(?:^|\s)(?:عن طريق|بواسطه|باستخدام|باستعمال)\s+/gu, mode: 'way' },
  // «(مثل الشواطئ والجزر والمحميات الطبيعية)», «ومثل …», «مثلًا»
  { cue: /(?:^|[\s«"(])(?:و|ف|ك|كما\s+)?مثل\S{0,2}\s+/gu, mode: 'example' },
  // «ومنها الكتلة والطول والحجم», «الكثير من الراحة والرفاهية»
  { cue: /(?:^|\s)(?:و|ف)?منها\s+/gu, mode: 'partitive' },
  { cue: /(?:^|\s)ومن ذلك\s+/gu, mode: 'partitive' },
  // «مادة مكونة من الكلور والفلور والكربون»
  {
    cue: /(?:^|\s)(?:مكون|مكونه|يتكون|تتكون|يتألف|تتألف|مؤلف|مؤلفه)\s+من\s+/gu,
    mode: 'composition',
  },
  // «وتعد الكثافة واللون والرائحة … من الخواص»: an enumeration, and only when a «و» list follows
  {
    cue: /(?:^|\s)(?:وتعد|تعد|ويعد|يعد|وتشمل|تشمل|ويشمل|يشمل|وتتضمن|تتضمن|وتضم|تضم|وتمثل|تمثل)(?=\s+(?:ال)?[\u0600-\u06FF]{2,}\s+(?:وال|و|فال|ف))/gu,
    mode: 'partitive',
    // «تعد الكثافة واللون …»: after an enumeration every «و» joins, «ووحدات» included.
    split: true,
  },
  { cue: /(?:^|\s)الكثير من\s+/gu, mode: 'partitive' },
  // «بصناعة الكريمات التي …»
  { cue: /(?:^|\s)(?:و|ف|ب)?صناع[هة]\s+/gu, mode: 'make' },
  { cue: /(?:^|\s)تصنيع\s+/gu, mode: 'make' },
  // «إلى نوعين: الخواص غير المميزة، …، والخواص المميزة», «ثلاثة أشكال من المادة: …»
  {
    cue: new RegExp(
      '(?:^|\\s)(?:نوعين|ثلاثه|اربعه|خمسه|ستة|سبعه|ثمانيه|تسعه|عشره|عدد|عدة|انواع|اشكال|حالات|امثله|خطوات|خصائص|فوائد|استعمالات|اجزاء|اعضاء|مجموعات|طرق|طرائق|اهداف|مكونات|عناصر|فئات|فصائل|اقسام|مراحل|اماكن|ادوات|اجهزه|مواد|مركبات|غازات|معادن)(?:\\s+من\\s+[^\\s:]{1,14})?\\s*:\\s*',
      'gu',
    ),
    mode: 'colon',
  },
  // «ومن السوائل: الماء والدم والزئبق»
  { cue: /(?:^|\s)(?:و|ف)?من\s+[\u0600-\u06FF]{3,12}\s*:\s*/gu, mode: 'colon' },
];

/** A use stated as a light phrase («استعمالها في التبريد», «دراسة آليات تكاثر»). */
const LIGHT_USE =
  /^(?:استعمال|استخدام|استعمل|استخدم|دور|فاعليه|اهميه|فايده|فائده|دراسه|دراسات|بحث)\S*$/u;

/** The words a list's segment opens with, before its first member («كما في الثلاجات»). */
const SEGMENT_OPENER = new Set(['كما', 'في', 'مثل', 'من', 'وحتي', 'حتي', 'او', 'ام', 'سواء']);

// ── Terms ─────────────────────────────────────────────────────────────────────────────────

/** What a thing is called («تسمى البلازما», «يُسمّى المثال المضاد», «يسمّيها العلماء …»). */
const NAMING = /^(?:و|ف|ك|ب|ل)?(تسمي|يسمي|يدعي)(ها|ه|ان|ون|ت|نا|كما|ك|ني)?$/u;

/** «المادة هي كل شيء له كتلة»: a definition starts with one of these. */
const DEFINITION_START = new Set([
  'كل',
  'ما',
  'اي',
  'ايا',
  'احد',
  'احدي',
  'عمليه',
  'حاله',
  'خاصيه',
  'ماده',
  'جسم',
  'وحده',
  'علم',
  'دراسه',
  'تغير',
  'انتقال',
  'قدره',
  'صفه',
  'تركيب',
  'نظام',
  'مجموعه',
  'جزء',
  'فرع',
  'نوع',
  'شكل',
  'طريقه',
  'وسيله',
  'جهاز',
  'مكان',
  'زمن',
  'مده',
  'مقدار',
  'كميه',
  'عدد',
  'معدل',
  'نسبه',
  'دور',
  'شيء',
  'تطبيق',
  'استعمال',
  'استجابه',
  'تكيف',
  'زياده',
  'نقصان',
  'حركه',
  'سكون',
  'طاقه',
  'قوه',
  'سرعه',
  'مسافه',
  'طول',
  'كتله',
  'حجم',
  'وزن',
  'درجه',
  'قياس',
  'كائن',
  'مخلوق',
  'نبات',
  'حيوان',
  'انسان',
  'عضو',
  'نسيج',
  'خليه',
  'ذره',
  'جزيء',
  'عنصر',
  'مركب',
  'خليط',
  'محلول',
  'تفاعل',
  'رمز',
  'صيغه',
  'قانون',
  'قاعده',
  'نظريه',
  'مسلمه',
  'تعريف',
  'مصطلح',
  'مفهوم',
  'اسم',
  'دلاله',
  'معني',
  'مجموع',
  'مجموعه',
  'تغير',
]);

/** A Latin gloss beside its Arabic term («النمو growth», «المخلوق الحي organism»). */
const GLOSS = /^[a-z]{4,}$/u;

const THE_WORD = /^(?:و|ف|ب|ل|ك)?كلمه$/u;

/** «تشير إلى», «يدل على»: what a word refers to. */
const REFERS = /^(?:و|ف|ك|ب|ل)?(?:تشير|يدل|تعني|يقصد|ترمز|يرمز)$/u;

// ── Extraction ────────────────────────────────────────────────────────────────────────────

/** A comma or a bracket, alone or glued to a word: a token of its own. */
const GLUED = /([،,;؛()«»\[\]:])/u;

/** One sentence, its folded tokens aligned with the book's own words. */
interface Aligned {
  tokens: string[];
  /** The book's own word of each token, as printed («الثلاجات،» without its comma). */
  raw: string[];
  /** The sentence as the book prints it, LaTeX and all. */
  source: string;
}

function align(sentence: string): Aligned {
  const tokens: string[] = [];
  const raw: string[] = [];
  for (const word of sentence.split(/\s+/)) {
    if (word === '') continue;
    const pieces = soft(word).split(GLUED);
    const own = plainText(word).split(GLUED);
    pieces.forEach((piece, at) => {
      for (const token of piece.split(' ')) {
        if (token === '') continue;
        tokens.push(token);
        raw.push(own.length === pieces.length ? (own[at] ?? word) : word);
      }
    });
  }
  return { tokens, raw, source: sentence };
}

/** The book's words from token `from` to token `to`, as printed. */
function printed(a: Aligned, from: number, to: number): string {
  const words: string[] = [];
  for (let at = Math.max(from, 0); at <= Math.min(to, a.raw.length - 1); at += 1) {
    const word = a.raw[at]!.trim();
    if (word !== '' && words.at(-1) !== word) words.push(word);
  }
  // «300 دوبسون (DU)»: a bracket around the last word is closed with it.
  const closer = /^[)\]]/u.test(a.tokens[Math.min(to, a.tokens.length - 1) + 1] ?? '') ? ')' : '';
  return trimFact(`${words.join(' ')}${closer}`);
}

/** A fact as printed, without the brackets, the bullets and the full stop around it. */
function trimFact(text: string): string {
  const trimmed = text
    .replace(/^[\s(\[«"'“„]+/u, '')
    .replace(/[\s)\]»"'”„.,،;:•\-]+$/u, '')
    // «300 دوبسون ( DU)»: no space after an opening bracket, and a bracket the fact opened
    // is closed with it.
    .replace(/\(\s+/gu, '(')
    .trim();
  const opened = (trimmed.match(/\(/gu) ?? []).length - (trimmed.match(/\)/gu) ?? []).length;
  return opened > 0 ? `${trimmed}${')'.repeat(opened)}` : trimmed;
}

/** The token at a character offset of an aligned sentence. */
function tokenAt(a: Aligned, offset: number): number {
  let at = 0;
  let seen = 0;
  while (at < a.tokens.length && seen < offset) {
    seen += a.tokens[at]!.length + 1;
    at += 1;
  }
  return at;
}

function keyOf(kind: BookFactKind, match: FactMatch): string {
  const ranged = (value: string, to?: string): string => `${value}${to ? `-${to}` : ''}`;
  switch (match.type) {
    case 'number':
      return `number:${ranged(match.value, match.to)}:${match.unit ?? match.unitArabic?.join(' ') ?? ''}`;
    case 'percent':
      return `percent:${ranged(match.value, match.to)}`;
    case 'year':
      return `year:${ranged(match.value, match.to)}`;
    case 'acronym': {
      // «CFCs» and «CFC» are one fact.
      const token =
        match.token.length > 3 && match.token.endsWith('s')
          ? match.token.slice(0, -1)
          : match.token;
      return `acronym:${token}`;
    }
    case 'token':
      return `token:${[...match.anyOf].sort().join('|')}`;
    case 'phrase':
      // «بخاراً» and «بخار» are one fact.
      return `phrase:${termKey(match.tokens)}`;
    case 'definition':
      return `definition:${termKey(match.tokens)}`;
    case 'statement':
      return `statement:${match.words.join(' ')}`;
  }
}

/** A term's identity: its words without their article and endings («المادة», «مادة»). */
function termKey(tokens: readonly string[]): string {
  return tokens.map(reduced).join(' ');
}

/**
 * The facts a unit's text prints, in book order. Every fact names the paragraph group it
 * lies in and the sentence the book prints it in.
 */
export function extractBookFacts(unitText: string, blocks?: readonly FactTextBlock[]): BookFact[] {
  const effectiveText =
    Array.isArray(blocks) && blocks.length > 0 ? factTextFromBlocks(blocks) : unitText;
  const facts: BookFact[] = [];
  const seen = new Set<string>();
  const printed = new Set<string>();
  const add = (
    kind: BookFactKind,
    text: string,
    match: FactMatch,
    groupIndex: number,
    sentence: string,
    aliases: string[] = [],
  ): void => {
    const key = keyOf(kind, match);
    if (seen.has(key) || printed.has(text)) return;
    // A term's own definition replaces the bare term («مادة», «المادة: كل شيء …»).
    if (kind === 'definition' && match.type === 'definition') {
      const bare = `phrase:${termKey(match.tokens)}`;
      const bareAt = facts.findIndex((fact) => fact.key === bare);
      if (bareAt >= 0) facts.splice(bareAt, 1);
    }
    if (kind === 'term' && match.type === 'phrase') {
      if (seen.has(`definition:${termKey(match.tokens)}`)) return;
    }
    seen.add(key);
    printed.add(text);
    facts.push({
      kind,
      text,
      aliases,
      key,
      groupIndex,
      sentence,
      examinable: kind !== 'year',
      match,
    });
  };

  factGroupsOf(effectiveText).forEach((group, groupIndex) => {
    const lines = group.text
      .split('\n')
      .filter((line) => !isAltTextLine(line) && !SOURCE_LINE.test(line));
    // A section the book numbers and names starts a line («3 - النمو The Growth: …»).
    for (const line of lines) {
      const heading = align(line);
      headingFacts(
        heading,
        (index: number) => core(heading.tokens[index] ?? ''),
        groupIndex,
        line,
        add,
      );
    }
    // The book's bullets («•») in a line of their own: each is a key statement.
    for (const line of lines) {
      const bullets = line.split('•').map((bullet) => bullet.trim());
      if (bullets.length < 3) continue;
      for (const bullet of bullets.slice(1)) {
        if (bullet !== '') statementFacts(bullet, groupIndex, add);
      }
    }
    for (const sentence of sentencesOf(lines.join(' '))) {
      const a = align(sentence);
      const at = (index: number): string => core(a.tokens[index] ?? '');
      numberFacts(a, at, groupIndex, sentence, add);
      acronymFacts(a, groupIndex, sentence, add);
      nameFacts(a, at, groupIndex, sentence, add);
      instrumentFacts(a, at, groupIndex, sentence, add);
      listFacts(a, sentence, groupIndex, add);
      dateFacts(a, groupIndex, sentence, add);
      placeFacts(a, groupIndex, sentence, add);
      termFacts(a, at, groupIndex, sentence, add);
    }
  });
  // A unit the book names once in Arabic («300 دوبسون (DU)») is that Arabic name for every
  // number printed with its Latin unit in the same unit («125-200 DU»).
  const arabicOf = new Map<string, string>();
  for (const { match } of facts) {
    if (
      match.type === 'number' &&
      match.unit !== undefined &&
      match.unitArabic?.[0] !== undefined
    ) {
      arabicOf.set(match.unit, match.unitArabic[0]!);
    }
  }
  return facts.map((fact) =>
    fact.match.type === 'number' &&
    fact.match.unit !== undefined &&
    fact.match.unitArabic === undefined &&
    arabicOf.has(fact.match.unit)
      ? { ...fact, match: { ...fact.match, unitArabic: [arabicOf.get(fact.match.unit)!] } }
      : fact,
  );
}

function numberFacts(
  a: Aligned,
  at: (index: number) => string,
  groupIndex: number,
  sentence: string,
  add: Add,
): void {
  for (let index = 0; index < a.tokens.length; index += 1) {
    const parsed = NUMBER.exec(at(index));
    if (!parsed) continue;
    const value = parsed[1]!;
    let to = parsed[2];
    let mark = parsed[3];
    const percent = parsed[4];
    const degree = parsed[5];
    let end = index;
    // «10 - 50 km»: the dash stands alone.
    if (to === undefined && a.tokens[index + 1] === '-' && BARE_NUMBER.test(at(index + 2))) {
      to = at(index + 2);
      end = index + 2;
    }
    // «(371-428 هـ)»: the Hijri marker stands alone.
    if (mark === undefined && /^[مه]$/u.test(at(end + 1))) {
      mark = at(end + 1);
      end += 1;
    }
    const ranged = { value, ...(to ? { to } : {}) };
    if (percent !== undefined) {
      add('percent', printed(a, index, end), { type: 'percent', ...ranged }, groupIndex, sentence);
      index = end;
      continue;
    }
    if (degree !== undefined) {
      add(
        'number',
        printed(a, index, end),
        { type: 'number', ...ranged, unit: degree },
        groupIndex,
        sentence,
      );
      index = end;
      continue;
    }
    if (mark !== undefined) {
      // «1928م», «1417هـ», «1976-1889م»: a year; «50م»: a metre.
      if (mark === HIJRI || value.length === 4 || to !== undefined) {
        add('year', printed(a, index, end), { type: 'year', ...ranged }, groupIndex, sentence);
      } else {
        add(
          'number',
          printed(a, index, end),
          { type: 'number', ...ranged, unitArabic: ['م'] },
          groupIndex,
          sentence,
        );
      }
      index = end;
      continue;
    }
    // «300 دوبسون (DU)»: the unit's words are the next ones that are words; a bracket
    // between them is a token of its own and is stepped over.
    // W1: a full stop after a number («30. A», «25. A») ends the number; a Latin letter
    // starting the next sentence is never a unit.
    const numberEndedSentence = /\.\s*$/u.test(a.raw[end] ?? '');
    let afterUnit = end + 1;
    while (afterUnit < a.tokens.length && at(afterUnit) === '') afterUnit += 1;
    let afterArabic = afterUnit + 1;
    while (afterArabic < a.tokens.length && at(afterArabic) === '') afterArabic += 1;
    const next = at(afterUnit);
    const after = at(afterArabic);
    const arabicWord = ARABIC_ONLY.test(next);
    if (!numberEndedSentence && isLatinUnit(next)) {
      add(
        'number',
        printed(a, index, end + 1),
        { type: 'number', ...ranged, unit: next },
        groupIndex,
        sentence,
      );
      index = end + 1;
      continue;
    }
    if (arabicWord && isLatinUnit(after)) {
      // «300 دوبسون (DU)»: the Arabic unit word is the fact's other name.
      add(
        'number',
        printed(a, index, afterArabic),
        { type: 'number', ...ranged, unit: after, unitArabic: [next] },
        groupIndex,
        sentence,
        [next],
      );
      index = afterArabic;
      continue;
    }
    if (arabicWord && isUnitWord(next)) {
      add(
        'number',
        printed(a, index, afterUnit),
        { type: 'number', ...ranged, unitArabic: [next] },
        groupIndex,
        sentence,
        [next],
      );
      index = afterUnit;
      continue;
    }
    if (arabicWord && UNIT_WORD.test(next) && isUnitWord(after)) {
      add(
        'number',
        printed(a, index, afterArabic),
        { type: 'number', ...ranged, unitArabic: [after] },
        groupIndex,
        sentence,
        [after],
      );
      index = afterArabic;
      continue;
    }
    // «عام 1928», «لعام 2025», «سنة 1995»: a year is printed after its cue.
    if (
      to === undefined &&
      value.length === 4 &&
      YEAR_BEFORE.has(at(index - 1).replace(/^ل/u, ''))
    ) {
      add('year', printed(a, index, end), { type: 'year', value }, groupIndex, sentence);
    }
  }
}

type Add = (
  kind: BookFactKind,
  text: string,
  match: FactMatch,
  groupIndex: number,
  sentence: string,
  aliases?: string[],
) => void;

/** An Arabic word and nothing else. */
const ARABIC_ONLY = new RegExp(`^(?:${ARABIC_WORD})+$`, 'u');

/** A long lower-case run is a phrase's word or a command's name, never an acronym. */
const LONG_LOWER_RUN = /[a-z]{4,}/u;

/** «DU», «UVB», «CFCs», «O₃»: a Latin word that names something, whole and on its own. */
function acronymFacts(a: Aligned, groupIndex: number, sentence: string, add: Add): void {
  for (let index = 0; index < a.raw.length; index += 1) {
    const raw = trimFact(a.raw[index]!);
    if (!LATIN_WORD.test(raw) || !isAcronym(raw) || LONG_LOWER_RUN.test(raw)) continue;
    // An English phrase names nothing by its parts («Thomas Midgley», «King Faisal
    // PRIZE»), and a slogan's year is no unit («رؤية VISION 2030»).
    const token = a.tokens[index]!;
    const before = a.tokens[index - 1] ?? '';
    const after = a.tokens[index + 1] ?? '';
    if (/[a-z]$/u.test(before) && /^[a-z]/u.test(token)) continue;
    if (/[a-z]$/u.test(token) && /^[a-z]/u.test(after)) continue;
    if (/^\d{4}$/u.test(core(after))) continue;
    add('acronym', raw, { type: 'acronym', token: soft(raw) }, groupIndex, sentence);
  }
}

/** «العالم البريطاني دوبسون», «الدكتور كارل وايمان», «ابن سينا»: a scientist's name. */
function nameFacts(
  a: Aligned,
  at: (index: number) => string,
  groupIndex: number,
  sentence: string,
  add: Add,
): void {
  for (let index = 0; index < a.tokens.length; index += 1) {
    const title = at(index);
    const kin = IBN.test(title);
    if (!kin && (!NAME_TITLE.test(title) || NOT_A_TITLE.has(at(index - 1)))) continue;
    const words: string[] = [];
    let cursor = index + 1;
    if (kin) words.push('ابن');
    else while (cursor < index + 4 && NAME_QUALIFIER.has(at(cursor))) cursor += 1;
    const limit = kin || THREE_WORD_NAME.has(at(cursor)) ? 3 : 2;
    for (let taken = words.length; taken < limit; taken += 1, cursor += 1) {
      const word = at(cursor);
      const firstNameWord = words.length === (kin ? 1 : 0);
      if (
        word === '' ||
        (!firstNameWord && (BOUNDARY.has(word) || GENERIC.has(word))) ||
        word.startsWith('لل') ||
        !ARABIC_ONLY.test(word)
      ) {
        break;
      }
      words.push(word);
    }
    const name = kin ? words.slice(1) : words;
    if (name.length === 0) continue;
    const latin: string[] = [];
    for (let next = cursor; next < a.raw.length; next += 1) {
      const word = trimFact(a.raw[next]!);
      if (!LATIN_WORD.test(word) || !/^[A-Z]/u.test(word)) break;
      latin.push(word);
    }
    const distinctive = name.filter((word) => word.length >= 4);
    add(
      'name',
      printed(a, kin ? index : cursor - name.length, cursor - 1),
      { type: 'token', anyOf: distinctive.length > 0 ? distinctive : name },
      groupIndex,
      sentence,
      latin.length > 1 ? [latin.join(' ')] : [],
    );
  }
}

/** «مطياف بريور», «جهاز الحاسوب»: an instrument and its name. */
function instrumentFacts(
  a: Aligned,
  at: (index: number) => string,
  groupIndex: number,
  sentence: string,
  add: Add,
): void {
  for (let index = 0; index + 1 < a.tokens.length; index += 1) {
    const head = at(index);
    const next = at(index + 1);
    if (!INSTRUMENT.test(head) && head !== 'جهاز') continue;
    if (next === '' || BOUNDARY.has(next) || GENERIC.has(next) || !ARABIC_ONLY.test(next)) continue;
    // «جهاز لقياس …» says what a device is for; only «جهاز الحاسوب» names one.
    if (head === 'جهاز' && !next.startsWith('ال')) continue;
    add(
      'instrument',
      printed(a, index, index + 1),
      { type: 'token', anyOf: [next] },
      groupIndex,
      sentence,
    );
  }
}

/** The ways a list is introduced by, said again inside it: a member ends before them. */
const WAY_AGAIN = new Set(['بواسطه', 'باستخدام', 'باستعمال']);

const NOT_A_MEMBER = new Set([
  'غيرها',
  'غيرهم',
  'غيرهن',
  'ذلك',
  'هذه',
  'هذا',
  'تلك',
  'فيها',
  'فيه',
  'عليها',
  'عليه',
  'هؤلاء',
  'اولئك',
  'اخرى',
  'اخري',
  'بالاضافه',
  'اضافه',
  'ايضا',
  'كذلك',
  'مثل',
  'منها',
  'ومن',
  'اكثر',
]);

/** Nouns whose first letter is «و»: a «و» before one of them is the list's («ووحدات»
 *  is never printed), but the noun's own «و» stays («وحدات بنائية»). */
const WAW_WORDS = new Set([
  'احده',
  'حدات',
  'ظيفه',
  'ظائف',
  'رقه',
  'قود',
  'جه',
  'صف',
  'ضع',
  'ط',
  'سيط',
  'قت',
  'ادي',
  'سيله',
  'سائل',
  'طن',
  'رد',
  'عاء',
  'ديعه',
  'لايه',
]);

const NOT_A_MEMBER_START =
  /^(?:ل(?:ها|ه|هم|هن|هما|نا|كم|كي)|(?:ي|ت|ن)[\u0600-\u06FF]{3,}(?:ها|هم|هن|كما|نا|كم))$/u;

/** A noun with a possessive («موادها الغذائية») after «منها»: «من it», not «among which». */
const POSSESSED = /[\u0600-\u06FF]{3,}(?:ها|هم|هن|هما|كما|نا|كم)$/u;

const START_VERB = /^(?:ي|ت|ن)[\u0600-\u06FF]{3,}$/u;

/** After «مثال» the noun itself: «مثال واحد», «مثال معاكس», «مثال 3» — not «such as». */
const EXAMPLE_NOUN = /^(?:واحد|واحده|معاكس|مضاد|جيد|اخر|اخرى|(simila)r?)$|^\d/u;

function isMember(a: Aligned, indices: readonly number[], loose = false): boolean {
  const words = indices.map((index) => core(a.tokens[index]!));
  if (words.some((word) => NOT_A_MEMBER.has(word))) return false;
  // A member never starts with a particle or a pronoun («غير المميزة» follows «الخواص»).
  if (GENERIC.has(words[0]!) || BOUNDARY.has(words[0]!)) return false;
  // A way keeps its prepositions («أجهزة موجودة على الأرض»); any other member ends
  // before one («والمحافظة على» is no member).
  if (!loose && words.some((word) => BOUNDARY.has(word) && word !== 'غير')) return false;
  if (['و', 'او', 'ثم', 'ام'].includes(words.at(-1)!)) return false;
  return words.join('').length >= 4;
}

/** A list member: its tokens, and whether the list's «و» introduced it. */
interface Member {
  tokens: number[];
  joined: boolean;
}

function members(a: Aligned, start: number, mode: ListMode, split = false): Member[] {
  const found: Member[] = [];
  let current: number[] = [];
  let joined = false;
  let skipping = false;
  let fresh = true;
  const cap = mode === 'way' ? 6 : mode === 'composition' ? 2 : 3;
  const flush = (): void => {
    if (current.length > 0 && isMember(a, current, mode === 'way')) {
      found.push({ tokens: current, joined });
    }
    current = [];
    joined = false;
  };
  for (let index = start; index < a.tokens.length; index += 1) {
    const token = a.tokens[index]!;
    const word = core(token);
    // A separator has no core: it is read before the other punctuation is skipped.
    if (SEPARATOR.test(token)) {
      // What is made, given as an example, or made of, is the first segment alone; the
      // rest of the sentence says something else («كما دخلت في …»).
      flush();
      if (mode === 'make' || mode === 'example' || mode === 'composition') break;
      skipping = false;
      fresh = true;
      continue;
    }
    if (token === ':' && mode !== 'way' && mode !== 'colon') {
      flush();
      break;
    }
    if (word === '') {
      // A dash alone closes a list («ومنها الحيوانات والفطريات – فتحصل على …»).
      if (/[-–—]/u.test(token)) {
        flush();
        if (mode === 'way') skipping = true;
        else break;
      }
      continue;
    }
    if (fresh && SEGMENT_OPENER.has(word)) continue;
    // A closing bracket ends «(مثل …)» and is no part of its member.
    if (/[)\]»]$/u.test(token)) {
      current.push(index);
      flush();
      break;
    }
    // «تتكون من عدد كبير من الخلايا»: in a composition «من» separates, and what follows
    // it is the member.
    if (mode === 'composition' && word === 'من') {
      // «عدد كبير من الخلايا»: what precedes the «من» is a quantity, not a member.
      const last = found.at(-1);
      if (last && last.tokens.at(-1) === index - 1) found.pop();
      current = [];
      joined = false;
      skipping = false;
      fresh = true;
      continue;
    }
    // «خلية واحدة تضم مجموعة»: a verb ends what is made of.
    if (mode === 'composition' && current.length > 0 && START_VERB.test(word)) {
      flush();
      break;
    }
    if (skipping) continue;
    // «…، أو عن طريق بالونات»: the way is said again, and the next member follows it.
    if (WAY_AGAIN.has(word) || (word === 'عن' && core(a.tokens[index + 1] ?? '') === 'طريق')) {
      flush();
      if (word === 'عن') index += 1;
      fresh = true;
      continue;
    }
    if (word === 'او' || word === 'ام' || word === 'سواء') {
      flush();
      fresh = true;
      continue;
    }
    // The «و» that joins a list is a conjunction, never the first letter of the next noun.
    const bare = word.startsWith('و') && word.length > 2 ? word.slice(1) : word;
    if (
      mode !== 'way' &&
      current.length > 0 &&
      bare !== word &&
      !NOT_A_CONJUNCTION.has(word) &&
      (split || !WAW_WORDS.has(bare))
    ) {
      flush();
      current = [index];
      joined = true;
      continue;
    }
    // «غير» is inside a member («الخواص غير المميزة»), never the end of one. A pronoun
    // or a particle with one («وفيها», «ومنها») ends it.
    const endsMember =
      ((BOUNDARY.has(bare) && bare !== 'غير') || NOT_A_MEMBER.has(bare) || PURPOSE.test(word)) &&
      (mode !== 'way' || !PREPOSITION.has(bare));
    if (endsMember || word.startsWith('لل')) {
      // «استعمالها في التبريد»: the use is what follows the light phrase.
      if (current.length === 1 && LIGHT_USE.test(core(a.tokens[current[0]!]!)) && word === 'في') {
        current = [];
        fresh = false;
        continue;
      }
      flush();
      skipping = true;
      continue;
    }
    // «دراسة آليات تكاثر»: a use stated as a light word is no part of its member.
    if (
      mode !== 'way' &&
      current.length === 1 &&
      index === current[0]! + 1 &&
      LIGHT_USE.test(core(a.tokens[current[0]!]!))
    ) {
      current = [];
    }
    current.push(index);
    fresh = false;
    if (current.length >= cap) {
      flush();
      skipping = true;
    }
  }
  flush();
  return found;
}

/** «لقياس كمية الأوزون»: what a thing is for, never its name. */
const PURPOSE =
  /^ل(?:قياس|مراقبه|حفظ|تحديد|حساب|رفع|دفع|تصنيع|وقايه|علاج|تنظيف|تخزين|تبريد|تدفئه|وصف|شرح|توضيح|بيان|دلاله|تسهيل|زياده|تقليل|منع|حمايه|تحسين|تطوير|دراسه|بحث|فحص|كشف|ملاحظه|تحليل|عرض|تعريف|تسميه|اختبار|تجربه|استعمال|استخدام|انتاج|بناء|زراعه|نقل|فصل|تشكيل|تكوين)$/u;

/** A preposition a way's member keeps («أجهزة موجودة على الأرض»). */
const PREPOSITION = new Set(['علي', 'في', 'الي', 'مع', 'خلال', 'بين', 'نحو']);

function listFacts(a: Aligned, sentence: string, groupIndex: number, add: Add): void {
  const text = a.tokens.join(' ');
  for (const { cue, mode, split } of LIST_CUES) {
    for (const match of text.matchAll(cue)) {
      const start = tokenAt(a, (match.index ?? 0) + match[0].length);
      const first = core(a.tokens[start] ?? '');
      if (NOT_A_MEMBER_START.test(first)) continue;
      if (mode === 'example' && (START_VERB.test(first) || EXAMPLE_NOUN.test(first))) continue;
      if (mode === 'partitive' && /منها/u.test(match[0]) && POSSESSED.test(first)) continue;
      for (const { tokens, joined } of members(a, start, mode, split)) {
        const lead = core(a.tokens[tokens[0]!]!);
        // A member the list's «و» introduced, or one opening with «وال», is printed without
        // it; a noun of its own that starts with «و» («وحدات بنائية») keeps its letter.
        const conjunction =
          (joined || /^وال/u.test(lead)) && !WAW_WORDS.has(lead.replace(/^(?:و|وال)/u, ''));
        add(
          'list',
          printed(a, tokens[0]!, tokens.at(-1)!).replace(conjunction ? /^[وف]/u : /^$/u, ''),
          { type: 'phrase', tokens: tokens.map((index) => core(a.tokens[index]!)) },
          groupIndex,
          sentence,
        );
      }
    }
  }
}

function dateFacts(a: Aligned, groupIndex: number, sentence: string, add: Add): void {
  const text = a.tokens.join(' ');
  for (const match of text.matchAll(WORD_DATE)) {
    const from = tokenAt(a, match.index ?? 0);
    const to = tokenAt(a, (match.index ?? 0) + match[0].length) - 1;
    if (to < from) continue;
    const tokens: string[] = [];
    for (let index = from; index <= to; index += 1) tokens.push(core(a.tokens[index]!));
    add('year', printed(a, from, to), { type: 'phrase', tokens }, groupIndex, sentence);
  }
}

/** A section the book numbers and names («3 - النمو The Growth:», «1.5 نظرية»). */
function headingFacts(
  a: Aligned,
  at: (index: number) => string,
  groupIndex: number,
  sentence: string,
  add: Add,
): void {
  // The dash is read raw: `core` strips a lone punctuation token to nothing.
  if (!/^\d+$/u.test(at(0)) || !/^[.-]$/u.test(a.tokens[1] ?? '')) return;
  let cursor = 2;
  const tokens: string[] = [];
  for (; tokens.length < 4 && isTermWord(at(cursor)); cursor += 1) tokens.push(at(cursor));
  // «5 - الحاجة إلى الطاقة»: the first word alone names nothing.
  if (tokens.length === 0 || (tokens.length === 1 && GENERIC_TERM.has(tokens[0]!))) return;
  add('term', printed(a, 2, cursor - 1), { type: 'phrase', tokens }, groupIndex, sentence);
}

/** The fewest content words a bullet must print to be a statement of its own. */
const STATEMENT_MIN_WORDS = 5;

/** A key statement, as the book prints it between two bullets («• يكوّن مركب …»). */
function statementFacts(text: string, groupIndex: number, add: Add): void {
  const a = align(text);
  const words = definitionWords(a, 0, a.tokens.length - 1).filter((word) => ARABIC_ONLY.test(word));
  if (words.length < STATEMENT_MIN_WORDS) return;
  add(
    'statement',
    printed(a, 0, a.tokens.length - 1),
    { type: 'statement', words },
    groupIndex,
    printed(a, 0, a.tokens.length - 1),
  );
}

/** A place the book names: a place word and the name printed after it. */
const PLACE =
  /(?:^|\s)((?:وال|وف?ال)?(?:مدينه|قاره|جامعه|جزيره|مملكه|بحيره|وادي|قريه))\s+([\u0600-\u06FF]{3,})(?:\s+(ال(?!شكل|جدول|صور[هة]|رسم|نوع|جزء)[\u0600-\u06FF]{3,}))?/gu;

function placeFacts(a: Aligned, groupIndex: number, sentence: string, add: Add): void {
  const text = a.tokens.join(' ');
  for (const match of text.matchAll(PLACE)) {
    const from = tokenAt(a, match.index ?? 0);
    const to = tokenAt(a, (match.index ?? 0) + match[0].length) - 1;
    if (to < from) continue;
    add(
      'list',
      printed(a, from, to),
      { type: 'phrase', tokens: a.tokens.slice(from, to + 1).map(core) },
      groupIndex,
      sentence,
    );
  }
}

/** The relative pronouns, the copulas and the causes a term ends at. */
const STRONG_END = new Set([
  'الذي',
  'التي',
  'الذين',
  'اللواتي',
  'اللذان',
  'هي',
  'هو',
  'وهي',
  'وهو',
  'لان',
  'حيث',
  'اذ',
  'اما',
]);

/** A class noun names a thing after its definite phrase («المادة الصلبة حالة», «الخاصية
 *  الفيزيائية خاصية»). */
const CLASS_NOUN = new Set([
  'خاصيه',
  'حاله',
  'علم',
  'مرض',
  'تقنيه',
  'جهاز',
  'عضو',
  'جزيء',
  'ذره',
  'عنصر',
  'مركب',
  'خليط',
  'محلول',
  'تفاعل',
  'ظاهره',
  'عمليه',
  'وظيفه',
  'مرحله',
  'كائن',
  'مخلوق',
  'نبات',
  'حيوان',
  'اداه',
  'وسيله',
]);

/** A word a term is made of: Arabic, and never a particle or a pronoun («وهي»). */
function isTermWord(word: string): boolean {
  if (!ARABIC_ONLY.test(word) || word.length < 3) return false;
  const bare = word.replace(/^[وف]/u, '');
  return !BOUNDARY.has(bare) && !GENERIC.has(bare);
}

/** A noun that names a term only with another word («الطبقة الدنيا», never «الطبقة»). */
const GENERIC_TERM = new Set([
  'الطبقه',
  'الجزء',
  'النوع',
  'الشكل',
  'العدد',
  'الجهاز',
  'العضو',
  'المجموعه',
  'المقدار',
  'الكميه',
  'المرحله',
  'الوظيفه',
  'الحال',
  'القدره',
  'الماده',
  'العالم',
  'العلماء',
  'الاسئله',
  'السؤال',
  'الاشياء',
  'الاجسام',
  'الحياه',
  'الناس',
  'الحاجه',
  'المحافظه',
]);

/** How much of a definition's words a slide must print for the definition to be taught:
 *  the planner asks for the book's definition sentence verbatim, and the slide writer
 *  may drop a particle or two. */
export const DEFINITION_TAUGHT_SHARE = 0.6;

/** The words of a definition a slide is read for: its content words, four letters at least. */
function definitionWords(a: Aligned, from: number, to: number): string[] {
  const words: string[] = [];
  for (let index = from; index <= to; index += 1) {
    const word = core(a.tokens[index] ?? '');
    if (word.length >= 4 && !BOUNDARY.has(word) && !GENERIC.has(word) && !NOT_A_MEMBER.has(word)) {
      words.push(word);
    }
  }
  return words;
}

/** A term as one fact: the tokens `from`–`to`; a leading «ب/ك» article is not part of it.
 *  With `definition` (a token range of the same sentence) and three content words or
 *  more in it, the fact is the term AND its definition. */
function term(
  a: Aligned,
  at: (index: number) => string,
  from: number,
  to: number,
  groupIndex: number,
  sentence: string,
  add: Add,
  definition?: readonly [number, number],
): void {
  if (from < 0 || to >= a.tokens.length) return;
  const tokens: string[] = [];
  for (let index = from; index <= to; index += 1) {
    tokens.push(at(index).replace(/^(?:ب|ك)ال/u, 'ال'));
  }
  if (tokens.length === 0 || tokens.some((token) => !isTermWord(token))) return;
  // A lone generic noun names no term; nor do two forms of one word («السوائل السائل»).
  const words = definition ? definitionWords(a, definition[0], definition[1]) : [];
  if (words.length < 3 && tokens.length === 1 && GENERIC_TERM.has(tokens[0]!)) return;
  // Two forms of one word («المواد الصلبة» printed as a heading, then «المادة الصلبة
  // حالة …»): the heading's words are dropped and the sentence's own term is kept.
  let start = from;
  while (tokens.length > 1 && tokens.slice(1).some((other) => sameRoot(tokens[0]!, other))) {
    tokens.shift();
    start += 1;
  }
  const text = printed(a, start, to)
    .replace(/^[وف](?=ال)/u, '')
    .replace(/^[وف]?[بك]ال/u, 'ال');
  if (words.length >= 3) {
    add(
      'definition',
      `${text}: ${printed(a, definition![0], definition![1])}`,
      { type: 'definition', tokens, words },
      groupIndex,
      sentence,
    );
    return;
  }
  add('term', text, { type: 'phrase', tokens }, groupIndex, sentence);
}

/** Where a definition ends: the clause's separator, or the sentence's end. */
function clauseEnd(a: Aligned, from: number): number {
  for (let index = from; index < a.tokens.length; index += 1) {
    if (SEPARATOR.test(a.tokens[index]!)) return index - 1;
  }
  return a.tokens.length - 1;
}

function sameRoot(left: string, right: string): boolean {
  const root = (form: string): string => [...radicals(form.replace(/ه$/u, ''))].sort().join('');
  for (const a of uninflected(left.replace(ARTICLE, ''))) {
    for (const b of uninflected(right.replace(ARTICLE, ''))) {
      if (root(a).length >= 2 && root(a) === root(b)) return true;
    }
  }
  return false;
}

/** «يسمى عادة "ثقب الأوزون"»: how a thing is usually named is no part of its name. */
const ADVERB = new Set(['عاده', 'احيانا', 'كثيرا', 'دائما', 'غالبا']);

/** A clause that says why («لأن», «حيث»): no definition. */
const CAUSE = new Set(['لان', 'حيث', 'اذ', 'اما']);

/** A closing quote or bracket after a word: the term ended with that word. */
const CLOSER = /["”»)\]]$/u;

function namingTerm(
  a: Aligned,
  at: (index: number) => string,
  index: number,
  object: boolean,
  groupIndex: number,
  sentence: string,
  add: Add,
): void {
  let cursor = index + 1;
  while (cursor < a.tokens.length && at(cursor) === '') cursor += 1; // «تسمى «البلازما»»
  if (at(cursor).startsWith('بان')) return; // «يُعرف بأنه …»: the term came before it
  if (object && NAMER.has(at(cursor))) cursor += 1;
  if (ADVERB.has(at(cursor))) cursor += 1;
  // The next words are the term when a strong end closes them within five; else the
  // description comes first and the term is the clause's last words.
  let closesAt = -1;
  for (let step = 0; step < 5 && cursor + step < a.tokens.length; step += 1) {
    const token = a.tokens[cursor + step]!;
    const word = core(token);
    if (
      SEPARATOR.test(token) ||
      CLOSER.test(token) ||
      cursor + step === a.tokens.length - 1 ||
      STRONG_END.has(word) ||
      (step < 3 && /^و[\u0600-\u06FF]{2,}$/u.test(word) && !NOT_A_CONJUNCTION.has(word))
    ) {
      closesAt = cursor + step;
      break;
    }
  }
  if (closesAt >= 0) {
    let last = cursor - 1;
    for (
      let taken = 0;
      taken < 3 &&
      isTermWord(at(cursor + taken)) &&
      !CLOSER.test(a.tokens[cursor + taken - 1] ?? '');
      taken += 1
    ) {
      last = cursor + taken;
    }
    // «البلازما وهي حالة مميزة …»: what the strong end introduces is the definition. A
    // cause is none («فبخار الماء يسمى بخاراً لأن الماء يوجد …»).
    let start = last + 1;
    while (start < a.tokens.length && (at(start) === '' || STRONG_END.has(at(start)))) start += 1;
    const definition: readonly [number, number] | undefined =
      start >= a.tokens.length || CAUSE.has(at(start - 1))
        ? undefined
        : [start, a.tokens.length - 1];
    term(a, at, cursor, last, groupIndex, sentence, add, definition);
    return;
  }
  const clause: number[] = [];
  for (let at2 = cursor; at2 < a.tokens.length && !SEPARATOR.test(a.tokens[at2]!); at2 += 1) {
    clause.push(at2);
  }
  const last = clause.at(-1);
  if (last === undefined || !isTermWord(at(last))) return;
  const before = at(last - 1);
  const two = isTermWord(before) && !/^[وفلبك]/u.test(before);
  // The description that came first is the definition.
  term(
    a,
    at,
    two ? last - 1 : last,
    last,
    groupIndex,
    sentence,
    add,
    cursor < (two ? last - 1 : last) ? [cursor, (two ? last - 1 : last) - 1] : undefined,
  );
}

/** After a one-word term a class noun is its definition («الغاز حالة من …»); two words
 *  need no such word («المادة الصلبة حالة»), and «العلماء حالة أخرى» is none. */
const DEFINITION_FOLLOW = new Set([
  'من',
  'يمكن',
  'له',
  'لها',
  'تعتمد',
  'تسمح',
  'تحدث',
  'لا',
  'شيء',
  'ما',
]);

/** «هذه الأسئلة», «ذلك الشيء»: a demonstrative before a noun; the noun is no term. */
const DEMONSTRATIVE = new Set([
  'هذه',
  'هذا',
  'ذلك',
  'تلك',
  'هؤلاء',
  'اولئك',
  'وهذه',
  'وهذا',
  'وذلك',
  'وتلك',
]);

/** «تسمى البلازما», «المادة هي كل …», «النمو growth», «كلمة غاز». */
function termFacts(
  a: Aligned,
  at: (index: number) => string,
  groupIndex: number,
  sentence: string,
  add: Add,
): void {
  for (let index = 0; index < a.tokens.length; index += 1) {
    const word = at(index);
    const definite = (candidate: string): boolean =>
      candidate.startsWith('ال') && isTermWord(candidate);
    // The definite words before `head`, three at most: a term with its modifiers.
    const phraseBefore = (head: number): number[] => {
      const found: number[] = [head];
      for (let back = head - 1; back >= 0 && found.length < 3; back -= 1) {
        if (!definite(at(back))) break;
        found.unshift(back);
      }
      return found;
    };
    const naming = NAMING.exec(word);
    if (naming) namingTerm(a, at, index, naming[2] !== undefined, groupIndex, sentence, add);
    if (THE_WORD.test(word) && isTermWord(at(index + 1))) {
      // «كلمة غاز تشير إلى مادة توجد في الحالة الغازية …»: what it refers to.
      const refers = [1, 2, 3].find(
        (step) =>
          REFERS.test(at(index + 1 + step)) && /^(?:الي|علي|ب)$/u.test(at(index + 2 + step)),
      );
      term(
        a,
        at,
        index + 1,
        index + 1,
        groupIndex,
        sentence,
        add,
        refers === undefined ? undefined : [index + 3 + refers, clauseEnd(a, index + 3 + refers)],
      );
    }
    if ((word === 'هو' || word === 'هي') && DEFINITION_START.has(at(index + 1))) {
      // «المادة هي كل …», «التكيّف adaptation هو أي صفات …»: the thing defined is before,
      // never a verb's object («لم تُتسبق مشاهدتها هي …»).
      // …and never a noun after a demonstrative («مثل هذه الأسئلة هو ما يوجّه …»). A
      // closing quote or a Latin gloss before the copula is stepped over («البلازما» هي).
      let head = index - 1;
      while (head > 0 && (at(head) === '' || /^[a-z]/u.test(at(head)))) head -= 1;
      const shown = DEMONSTRATIVE.has(at(head - 1));
      if (!shown && isTermWord(at(head)) && !/(?:ها|هم|هن|هما|كما|نا|كم)$/u.test(at(head))) {
        const found = phraseBefore(head);
        // «المادة هي كل شيء له كتلة»: what follows the copula is the definition.
        term(a, at, found[0]!, head, groupIndex, sentence, add, [
          index + 1,
          clauseEnd(a, index + 1),
        ]);
      }
    }
    let beforeTerm = index - 1;
    while (beforeTerm > 0 && at(beforeTerm) === '') beforeTerm -= 1; // «النمو » growth»
    if (GLOSS.test(word) && isTermWord(at(beforeTerm)) && !isLaTeXCommand(a, word)) {
      // «المخلوق الحي organism», «الاتزان الداخلي homeostasis»: never a phrase's word
      // («Made of one or more cells»), an acronym's or a person's name.
      const latin = trimFact(a.raw[index] ?? '');
      const phrase =
        LATIN_WORD.test(trimFact(a.raw[index + 1] ?? '')) ||
        LATIN_WORD.test(trimFact(a.raw[index - 1] ?? ''));
      if (!phrase && latin.replace(/[^A-Z]/g, '').length < 2) {
        const found = phraseBefore(beforeTerm);
        term(a, at, found[0]!, beforeTerm, groupIndex, sentence, add);
      }
    }
    let beforeNoun = index - 1;
    while (beforeNoun > 0 && at(beforeNoun) === '') beforeNoun -= 1;
    if (
      (CLASS_NOUN.has(word) || word === 'كل') &&
      definite(at(beforeNoun)) &&
      !at(index + 1).startsWith('ال')
    ) {
      // «المادة الصلبة حالة من …», «الخاصية الفيزيائية خاصية يمكن …»
      const found = phraseBefore(beforeNoun);
      if (found.length > 1 || DEFINITION_FOLLOW.has(at(index + 1))) {
        // «المادة الصلبة حالة من حالات المادة، لها شكل وحجم محددان».
        term(a, at, found[0]!, beforeNoun, groupIndex, sentence, add, [index, a.tokens.length - 1]);
      }
    }
  }
}

/** A LaTeX command the linearizer keeps as its name (`\cong` → «cong»): no word of the book. */
function isLaTeXCommand(a: Aligned, word: string): boolean {
  return a.source.includes(`\\${word}`);
}

// ── Matching ──────────────────────────────────────────────────────────────────────────────

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A number or a range, as a slide may print it («125-200», «125 – 200», «125 إلى 200»). */
const range = (value: string, to?: string): string =>
  to === undefined
    ? escape(value)
    : `${escape(value)}(?:\\s*-\\s*|\\s+(?:الى|الي|حتي|حتى|و)\\s+)${escape(to)}`;

/** Never inside a longer number («1250» is not «125»). */
const NOT_A_NUMBER_PART = '(?<![\\d.])';

// ── W1: Arabic spoken cardinal number words ↔ digits (0–1000 + common hundreds/thousands) ──

const AR_UNITS: Record<string, number> = {
  صفر: 0,
  واحد: 1,
  واحده: 1,
  احد: 1,
  احدي: 1,
  اثنان: 2,
  اثنين: 2,
  اثنتان: 2,
  اثنتين: 2,
  تنين: 2,
  ثنتين: 2,
  ثلاث: 3,
  ثلاثه: 3,
  تلات: 3,
  تلاته: 3,
  اربع: 4,
  اربعه: 4,
  خمس: 5,
  خمسه: 5,
  ست: 6,
  سته: 6,
  سبع: 7,
  سبعه: 7,
  ثمان: 8,
  ثماني: 8,
  ثمانيه: 8,
  تسع: 9,
  تسعه: 9,
};

const AR_TENS: Record<string, number> = {
  عشر: 10,
  عشره: 10,
  عشرون: 20,
  عشرين: 20,
  ثلاثون: 30,
  ثلاثين: 30,
  تلاتون: 30,
  تلاتين: 30,
  اربعون: 40,
  اربعين: 40,
  خمسون: 50,
  خمسين: 50,
  ستون: 60,
  ستين: 60,
  سبعون: 70,
  سبعين: 70,
  ثمانون: 80,
  ثمانين: 80,
  تسعون: 90,
  تسعين: 90,
};

const AR_HUNDREDS: Record<string, number> = {
  مئه: 100,
  مائه: 100,
  ميه: 100,
  مايه: 100,
  مئتان: 200,
  مئتين: 200,
  مائتان: 200,
  مائتين: 200,
  ميتان: 200,
  ميتين: 200,
  مايتان: 200,
  مايتين: 200,
  مئتا: 200,
  ميتا: 200,
  مائتا: 200,
  مايتا: 200,
  ثلاثمئه: 300,
  ثلاثمائه: 300,
  ثلاثميه: 300,
  ثلاثمايه: 300,
  تلاتمئه: 300,
  تلاتمائه: 300,
  تلاتميه: 300,
  تلاتمايه: 300,
  اربعمئه: 400,
  اربعمائه: 400,
  اربعميه: 400,
  اربعمايه: 400,
  خمسمئه: 500,
  خمسمائه: 500,
  خمسميه: 500,
  خمسمايه: 500,
  ستمئه: 600,
  ستمائه: 600,
  ستميه: 600,
  ستمايه: 600,
  سبعمئه: 700,
  سبعمائه: 700,
  سبعميه: 700,
  سبعمايه: 700,
  ثمانمئه: 800,
  ثمانمائه: 800,
  ثمانميه: 800,
  ثمانمايه: 800,
  ثمانيمئه: 800,
  ثمانيمائه: 800,
  ثمانيميه: 800,
  ثمانيمايه: 800,
  تسعمئه: 900,
  تسعمائه: 900,
  تسعميه: 900,
  تسعمايه: 900,
};

const AR_HUNDRED_BASE = new Set(['مئه', 'مائه', 'ميه', 'مايه']);
const AR_THOUSAND_SINGULAR = new Set(['الف']);
const AR_THOUSAND_DUAL = new Set(['الفان', 'الفين']);
const AR_THOUSAND_PLURAL = new Set(['الاف']);
const AR_TEEN_ELEVEN_TWELVE: Record<string, number> = {
  احد: 1,
  احدي: 1,
  اثنا: 2,
  اثني: 2,
  اثنتا: 2,
  اثنتي: 2,
};

type NumberToken =
  | { kind: 'unit'; value: number }
  | { kind: 'ten'; value: number }
  | { kind: 'hundred'; value: number }
  | { kind: 'thousand'; value: number; plural?: boolean }
  | { kind: 'teenPrefix'; value: number };

function classifyArabicNumberWord(word: string): NumberToken | null {
  if (word in AR_HUNDREDS) return { kind: 'hundred', value: AR_HUNDREDS[word]! };
  if (AR_THOUSAND_SINGULAR.has(word)) return { kind: 'thousand', value: 1000 };
  if (AR_THOUSAND_DUAL.has(word)) return { kind: 'thousand', value: 2000 };
  if (AR_THOUSAND_PLURAL.has(word)) return { kind: 'thousand', value: 1000, plural: true };
  if (word in AR_TENS) return { kind: 'ten', value: AR_TENS[word]! };
  if (word in AR_UNITS) return { kind: 'unit', value: AR_UNITS[word]! };
  if (word in AR_TEEN_ELEVEN_TWELVE)
    return { kind: 'teenPrefix', value: AR_TEEN_ELEVEN_TWELVE[word]! };
  return null;
}

/**
 * Replace Arabic cardinal number words (0–1000 plus common hundreds/thousands) in folded
 * Arabic text with their ASCII digit equivalents («ثلاثمئه وحده دوبسون» -> «300 وحده دوبسون»).
 */
export function arabicNumberWordsToDigits(foldedText: string): string {
  const rawTokens = foldedText.split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) return foldedText;

  const out: string[] = [];
  let i = 0;

  while (i < rawTokens.length) {
    // Parse a single Arabic number phrase starting at i.
    let total = 0;
    let current = 0;
    let consumed = 0;
    let hasValue = false;
    let j = i;

    while (j < rawTokens.length) {
      let token = rawTokens[j]!;
      let precededByWa = false;

      if (hasValue && token === 'و' && j + 1 < rawTokens.length) {
        precededByWa = true;
        j += 1;
        token = rawTokens[j]!;
      } else if (hasValue && token.startsWith('و') && token.length > 2) {
        const stripped = token.slice(1);
        if (classifyArabicNumberWord(stripped) !== null) {
          precededByWa = true;
          token = stripped;
        }
      }

      const cls = classifyArabicNumberWord(token);
      if (!cls) {
        if (precededByWa) {
          // Backtrack the standalone 'و'
          j -= 1;
        }
        break;
      }

      // First token cannot be bare 'الاف' or a teen prefix without following 'عشر/عشره'.
      if (!hasValue && cls.kind === 'thousand' && cls.plural) break;

      // Two-word hundred: «ثلاث مئه» / «اربع مائه» (3..9 + مئه/مائه)
      if (
        cls.kind === 'unit' &&
        cls.value >= 3 &&
        cls.value <= 9 &&
        j + 1 < rawTokens.length &&
        AR_HUNDRED_BASE.has(rawTokens[j + 1]!)
      ) {
        current += cls.value * 100;
        hasValue = true;
        j += 2;
        consumed = j - i;
        continue;
      }

      // Two-word teen: «احد عشر», «اثني عشر», «خمسه عشر» (1..9 + عشر/عشره)
      if (
        (cls.kind === 'unit' || cls.kind === 'teenPrefix') &&
        cls.value >= 1 &&
        cls.value <= 9 &&
        j + 1 < rawTokens.length &&
        (rawTokens[j + 1] === 'عشر' || rawTokens[j + 1] === 'عشره')
      ) {
        current += 10 + cls.value;
        hasValue = true;
        j += 2;
        consumed = j - i;
        continue;
      }

      if (cls.kind === 'teenPrefix') {
        if (precededByWa) j -= 1;
        break;
      }

      if (cls.kind === 'thousand') {
        if (cls.value === 2000) {
          total += 2000;
        } else if (current > 0) {
          total += current * 1000;
          current = 0;
        } else if (!cls.plural) {
          total += 1000;
        } else {
          break;
        }
        hasValue = true;
        j += 1;
        consumed = j - i;
        continue;
      }

      if (cls.kind === 'hundred') {
        if (hasValue && !precededByWa && current > 0) {
          // Unjoined hundred after a number ends the previous phrase unless multiplied (handled above).
          break;
        }
        current += cls.value;
        hasValue = true;
        j += 1;
        consumed = j - i;
        continue;
      }

      if (cls.kind === 'ten') {
        if (hasValue && !precededByWa) {
          break;
        }
        current += cls.value;
        hasValue = true;
        j += 1;
        consumed = j - i;
        continue;
      }

      if (cls.kind === 'unit') {
        if (hasValue && !precededByWa) {
          break;
        }
        current += cls.value;
        hasValue = true;
        j += 1;
        consumed = j - i;
        continue;
      }
    }

    if (hasValue && consumed > 0) {
      out.push(String(total + current));
      i += consumed;
    } else {
      out.push(rawTokens[i]!);
      i += 1;
    }
  }

  return out.join(' ');
}

/** A part's teaching slides, folded: the one place a fact may appear in. */
/** Between two slides' words in a `FactHaystack`: matches no word of any fact. */
const SLIDE_BOUNDARY = '\u0000';

export class FactHaystack {
  private readonly text: string;
  private readonly tokens: string[];

  constructor(slideTexts: readonly string[]) {
    // A marker no word equals sits between two slides: a phrase is taught by ONE slide,
    // never by the last words of one and the first of the next (review L9).
    // W1: append a digit-normalized copy of any slide containing spoken Arabic number words
    // so «ثلاثمئة وحدة دوبسون» matches «300 دوبسون (DU)» without altering word-based matching.
    this.text = slideTexts
      .map((text) => {
        const folded = fold(text);
        const withDigits = arabicNumberWordsToDigits(folded);
        return withDigits === folded ? folded : `${folded}\n${withDigits}`;
      })
      .join(`\n${SLIDE_BOUNDARY}\n`);
    this.tokens = this.text.split(/\s+/).filter((token) => token !== '');
  }

  /** Whether the fact is printed somewhere in these slides. */
  taught(fact: BookFact): boolean {
    const m = fact.match;
    switch (m.type) {
      case 'number': {
        if (m.unit !== undefined) {
          // «25°C» is also printed «C°25»; «300 دوبسون (DU)» keeps its Arabic word between.
          const unit = m.unit;
          const pattern =
            unit.startsWith('°') && unit.length > 1
              ? `(?:°\\s*${escape(unit.slice(1))}|${escape(unit.slice(1))}\\s*°)`
              : escape(unit);
          const re = new RegExp(
            `${NOT_A_NUMBER_PART}${range(m.value, m.to)}(?:\\s+${ARABIC_WORD})?\\s*${pattern}(?![a-z0-9])`,
            'u',
          );
          if (re.test(this.text)) return true;
        }
        return m.unitArabic !== undefined && this.arabicUnit(range(m.value, m.to), m.unitArabic);
      }
      case 'percent':
        return new RegExp(
          `${NOT_A_NUMBER_PART}${range(m.value, m.to)}\\s*(?:%|بالمئه|في\\s+المئه|المئه|مئويا|percent)(?![a-z])`,
          'u',
        ).test(this.text);
      case 'year': {
        const printed = (value: string): boolean =>
          new RegExp(`${NOT_A_NUMBER_PART}${escape(value)}(?![\\d.])`, 'u').test(this.text);
        return printed(m.value) && (m.to === undefined || printed(m.to));
      }
      case 'acronym': {
        // «CFCs» and «CFC» are one fact.
        const stem =
          m.token.length > 3 && m.token.endsWith('s')
            ? `${escape(m.token.slice(0, -1))}s?`
            : escape(m.token);
        return new RegExp(`(?<![a-z0-9])${stem}(?![a-z0-9])`, 'u').test(this.text);
      }
      case 'token':
        return (
          m.anyOf.some((name) => this.tokens.some((token) => sameWord(name, token))) ||
          fact.aliases.some((alias) => this.text.includes(fold(alias)))
        );
      case 'phrase':
        return this.phrase(m.tokens);
      case 'definition':
        return this.phrase(m.tokens) && this.statementTaught(m.words);
      case 'statement':
        return this.statementTaught(m.words);
    }
  }

  /** Most of a statement's words (a list member's light morphology). */
  private statementTaught(words: readonly string[]): boolean {
    return this.count(words) >= Math.ceil(words.length * DEFINITION_TAUGHT_SHARE);
  }

  /** How many of these words the slides print (a list member's light morphology). */
  private count(words: readonly string[]): number {
    return words.filter((word) => this.tokens.some((token) => tokenMatches(word, token))).length;
  }

  /** «50 م» as «50 مترًا»: the word after the number is the fact's unit, by the comparator's aliases. */
  private arabicUnit(numbers: string, units: readonly string[]): boolean {
    const want = units.map((unit) => normalizeGuideUnit(unit));
    const re = new RegExp(
      `${NOT_A_NUMBER_PART}${numbers}\\s+(?:وحد[هة]\\s+|وحدات\\s+)?(${ARABIC_WORD})`,
      'gu',
    );
    for (const match of this.text.matchAll(re)) {
      if (want.includes(normalizeGuideUnit(match[1]!))) return true;
    }
    return false;
  }

  /** Every word of the phrase, in order, with one word allowed between two of them. */
  private phrase(tokens: readonly string[]): boolean {
    const words = this.tokens;
    outer: for (let at = 0; at < words.length; at += 1) {
      const end = Math.min(words.length, at + tokens.length + 1);
      let cursor = at;
      let matched = 0;
      for (let k = 0; k < tokens.length && cursor < end; k += 1) {
        for (let j = cursor; j < end; j += 1) {
          // A slide's end is never the one word a phrase may skip (re-check N5).
          if (words[j] === SLIDE_BOUNDARY) continue outer;
          if (!tokenMatches(tokens[k]!, words[j]!)) continue;
          matched += 1;
          cursor = j + 1;
          break;
        }
      }
      // A phrase of three words or more is taught with all but one of them.
      if (matched === tokens.length || (tokens.length >= 3 && matched === tokens.length - 1)) {
        return true;
      }
    }
    return false;
  }
}

/** Whether a fact is printed in these texts (folded here the same way). */
export function factIsTaught(fact: BookFact, slideTexts: readonly string[]): boolean {
  return new FactHaystack(slideTexts).taught(fact);
}

// ── The pure extractor's surface (fact coverage F-W2, "extracting facts"; A2) ───────────

/**
 * A printed fact as the pure extractor hands it on: its kind, the book's own words, and the
 * same text normalised for matching.
 */
export interface Fact {
  kind: BookFactKind;
  /** As the book prints it («300 دوبسون (DU)», «مطياف بريور»). */
  text: string;
  /**
   * `text` normalised, the form a slide's text is read in too: no diacritics or tatweel,
   * one alef and one ta-marbuta form, Western digits, a lower-case Latin.
   */
  normalized: string;
}

/**
 * The facts ONE unit's text prints, in book order, and nothing else (F-4: a fact is never
 * invented). It reads:
 * - a number with its unit or a per cent («300 دوبسون (DU)», «90%», «125-200 DU»), and a
 *   year or a date in words;
 * - a Latin acronym or formula («DU», «UVB», «CFCs», «O₃»);
 * - a scientist's name after a title («العالم البريطاني دوبسون» → «دوبسون»);
 * - an instrument («مطياف بريور»);
 * - a member of a printed list («عن طريق بالونات أو أقمار اصطناعية أو صواريخ»);
 * - a definition («المادة: كل شيء له كتلة ويشغل حيزًا») and a key statement.
 *
 * Pure on the text: no unit kind or length is read here. Which units are checked at all --
 * a concept unit, never a worked example or a check, and at least {@link FACT_UNIT_MIN_CHARS}
 * long -- is decided by {@link factUnitsOf} on the book's own units.
 */
export function extractUnitFacts(unitText: string): Fact[] {
  return extractBookFacts(unitText).map((fact) => ({
    kind: fact.kind,
    text: fact.text,
    normalized: fold(fact.text),
  }));
}

/**
 * Whether a teaching slide's text prints a {@link Fact}. The slide is read in the fact's
 * normalised form, with a light morphology: the article, and the singular or plural of a
 * list member («بالونات» is «البالونات» and «بالون»); a number is taught by its value with
 * either of its printed units.
 */
export function factTaught(fact: Fact, slideTexts: readonly string[]): boolean {
  return new FactHaystack(slideTexts).taught(factAsBookFact(fact));
}

/** The content words of a text (a definition's words), four letters at least, as the matcher reads them. */
function contentWords(text: string): string[] {
  return align(text)
    .tokens.map((token) => core(token))
    .filter(
      (word) =>
        word.length >= 4 && !BOUNDARY.has(word) && !GENERIC.has(word) && !NOT_A_MEMBER.has(word),
    );
}

/** No slide prints this: a fact whose text has no word at all is taught by nothing. */
const NOTHING = '\u0000';

/**
 * A {@link Fact} as the matcher reads it. The book's own match is read again from the fact's
 * text where the extractor can (a number with its unit, a per cent, a year, an acronym, an
 * instrument); otherwise the kind decides: a name by any of its distinctive words, a list
 * member or a term by its words in order, a definition by its term and most of its words, a
 * statement by most of its words.
 */
function factAsBookFact(fact: Fact): BookFact {
  const again = extractBookFacts(fact.text).find((own) => own.kind === fact.kind);
  const tokens = align(fact.text)
    .tokens.map((token) => core(token))
    .filter((token) => token !== '');
  let match: FactMatch;
  if (again) {
    match = again.match;
  } else if (tokens.length === 0) {
    match = { type: 'statement', words: [NOTHING] };
  } else if (fact.kind === 'name') {
    const distinctive = tokens.filter((token) => token.length >= 4);
    match = { type: 'token', anyOf: distinctive.length > 0 ? distinctive : tokens };
  } else if (fact.kind === 'acronym') {
    match = { type: 'acronym', token: soft(fact.text) };
  } else if (fact.kind === 'definition') {
    const colon = fact.text.indexOf(':');
    const words = colon < 0 ? [] : contentWords(fact.text.slice(colon + 1));
    const term = colon < 0 ? [] : align(fact.text.slice(0, colon)).tokens.map(core).filter(Boolean);
    // Without its defining words or its term, a definition is read by its words in order.
    match =
      words.length > 0 && term.length > 0
        ? { type: 'definition', tokens: term, words }
        : { type: 'phrase', tokens };
  } else if (fact.kind === 'statement') {
    match = { type: 'statement', words: tokens.filter((token) => ARABIC_ONLY.test(token)) };
  } else {
    match = { type: 'phrase', tokens };
  }
  return {
    kind: fact.kind,
    text: fact.text,
    aliases: [],
    key: '',
    groupIndex: 0,
    sentence: fact.text,
    examinable: fact.kind !== 'year',
    match,
  };
}

export function factNamedIn(fact: Pick<BookFact, 'text' | 'aliases'>, text: string): boolean {
  const hay = fold(text).split(/\s+/);
  const term = (fact.text.split(':')[0] ?? '').trim();
  return [fact.text, ...(term.length >= 8 ? [term] : []), ...fact.aliases].some((form) => {
    // Whole words, in order: «الكريمات» is not named by «الكيمياء» (review L1).
    const need = fold(form)
      .split(/\s+/)
      .filter((word) => word !== '');
    if (need.length === 0 || form.length < 3) return false;
    return hay.some((_, at) => need.every((word, offset) => hay[at + offset] === word));
  });
}

// ── Scope, slides and gaps ────────────────────────────────────────────────────────────────

/** A unit whose facts are checked: a required concept unit of a lesson part (F-5). */
export function isFactUnit(
  unit: Pick<KafuoBookStructureUnit, 'element' | 'partIndex' | 'required'>,
): boolean {
  return (
    unit.required &&
    unit.partIndex !== undefined &&
    (unit.element === 'key_concept' || unit.element === null)
  );
}

export interface FactUnit {
  unit: KafuoBookStructureUnit;
  facts: BookFact[];
}

/** The units whose facts are checked, in book order, with their facts. */
export function factUnitsOf(
  book: KafuoBookStructure,
  unitTexts: ReadonlyMap<string, string>,
  unitBlocks?: ReadonlyMap<string, readonly FactTextBlock[]>,
): FactUnit[] {
  const units: FactUnit[] = [];
  for (const unit of book.units) {
    if (!isFactUnit(unit)) continue;
    const unitId = String(unit.contentUnitId);
    const text = unitTexts.get(unitId) ?? '';
    const blocks = unitBlocks?.get(unitId);
    if (text.trim().length < FACT_UNIT_MIN_CHARS && (!blocks || blocks.length === 0)) continue;
    const facts = extractBookFacts(text, blocks);
    if (facts.length > 0) units.push({ unit, facts });
  }
  return units;
}

/**
 * The fact units of the lesson parts the `cited` units belong to (g5.v12: a check quiz
 * cites its objective block's units, so its part's printed facts are what it must test).
 */
export function factUnitsOfParts(
  book: Pick<KafuoBookStructure, 'units'>,
  cited: readonly (string | number)[] | null | undefined,
  units: readonly FactUnit[],
): FactUnit[] {
  const partOf = new Map<string, number>();
  for (const unit of book.units) {
    if (unit.partIndex !== undefined) partOf.set(String(unit.contentUnitId), unit.partIndex);
  }
  const parts = new Set(
    (cited ?? [])
      .map((id) => partOf.get(String(id)))
      .filter((part): part is number => part !== undefined),
  );
  return units.filter(({ unit }) => parts.has(unit.partIndex!));
}

/** Never a teaching slide: it opens a part, closes the lesson or sets a check. */
const NON_TEACHING_ROLE: ReadonlySet<string> = new Set([
  'orientation',
  'summary',
  'check_understanding',
]);
const STRUCTURAL_SLIDE: ReadonlySet<string> = new Set(['cover', 'contents', 'transition', 'end']);

/** The planned slides: title + key points (plus narrationPoints on g5.v13 when requested). */
export function factSlidesOfOutlines(
  outlines: readonly SceneOutline[],
  options?: { includeNarrationPoints?: boolean },
): FactSlide[] {
  const includeNarration = options?.includeNarrationPoints === true;
  return outlines.map((outline) => ({
    unitIds: (outline.sourceContentUnitIds ?? []).map(String),
    teaches:
      outline.type === 'slide' &&
      !STRUCTURAL_SLIDE.has(String(outline.slideType ?? '')) &&
      !NON_TEACHING_ROLE.has(String(outline.contentRole ?? '')),
    text: [
      outline.title ?? '',
      ...(outline.keyPoints ?? []),
      ...(includeNarration ? (outline.narrationPoints ?? []) : []),
    ]
      .filter((line): line is string => typeof line === 'string')
      .join('\n'),
  }));
}

/**
 * The Scenes whose plan entry is structural (a cover, a transition, an end): they teach
 * nothing, and a slide is never inserted after one (re-check N8).
 */
export function structuralSceneIds(
  scenes: readonly { id: string; outlineId?: string | null }[],
  outlines: readonly SceneOutline[],
): ReadonlySet<string> {
  const structural = new Set(
    outlines
      .filter((outline) => STRUCTURAL_SLIDE.has(String(outline.slideType ?? '')))
      .map((outline) => outline.id),
  );
  return new Set(
    scenes
      .filter((scene) => structural.has(String(scene.outlineId ?? '')))
      .map((scene) => scene.id),
  );
}

export interface FactSceneLike {
  id: string;
  outlineId?: string | null;
  title?: string;
  /**
   * A Scene's type where it lives: its content (`slide`, `quiz`), as the reviewer reads it;
   * with what its canvas shows (`canvas.elements`, or a written slide's `elements`).
   */
  content?: { type?: unknown; contentRole?: unknown; canvas?: unknown; elements?: unknown };
  sourceContentUnitIds?: readonly string[] | null;
  /** The Scene's narration actions (`speech`); a fact the learner only hears is taught. */
  actions?: readonly unknown[];
}

/** A slide's spoken lines, as the reviewer reads them (`sceneToReviewSlide`). */
function speechLines(actions: readonly unknown[] | undefined): string[] {
  return (actions ?? [])
    .map((action) => action as { type?: unknown; text?: unknown } | null)
    .filter((action) => action?.type === 'speech' && typeof action.text === 'string')
    .map((action) => (action!.text as string).trim())
    .filter(Boolean);
}

/**
 * The written slides: a Scene's title, what its canvas shows and what its narration says.
 * A Scene is a teaching slide when its content is a slide its plan entry does not make
 * structural (a cover, a transition) and its role is not a non-teaching one.
 */
export function factSlidesOfScenes(
  scenes: readonly FactSceneLike[],
  outlines: readonly SceneOutline[] = [],
): FactSlide[] {
  const structural = new Set(
    outlines
      .filter((outline) => STRUCTURAL_SLIDE.has(String(outline.slideType ?? '')))
      .map((outline) => outline.id),
  );
  return scenes.map((scene) => ({
    unitIds: (scene.sourceContentUnitIds ?? []).map(String),
    teaches:
      scene.content?.type === 'slide' &&
      !structural.has(String(scene.outlineId ?? '')) &&
      !NON_TEACHING_ROLE.has(String(scene.content?.contentRole ?? '')),
    text: [scene.title ?? '', ...canvasLines(scene.content), ...speechLines(scene.actions)].join(
      '\n',
    ),
  }));
}

/**
 * The facts no teaching slide of their lesson part carries (g5.v12). A fact is taught when
 * it appears on a teaching slide that cites its unit, or any unit of the same part.
 */
export function findFactGaps(
  slides: readonly FactSlide[],
  book: KafuoBookStructure,
  unitTexts: ReadonlyMap<string, string>,
): FactGap[] {
  const gaps: FactGap[] = [];
  const partOf = new Map<string, number>();
  for (const unit of book.units) {
    if (unit.partIndex !== undefined) partOf.set(String(unit.contentUnitId), unit.partIndex);
  }
  const pools = new Map<number, FactSlide[]>();
  for (const { unit, facts } of factUnitsOf(book, unitTexts)) {
    const unitId = String(unit.contentUnitId);
    const part = unit.partIndex!;
    let pool = pools.get(part);
    if (!pool) {
      pool = slides.filter(
        (slide) => slide.teaches && slide.unitIds.some((cited) => partOf.get(cited) === part),
      );
      pools.set(part, pool);
    }
    const haystack = new FactHaystack(pool.map((slide) => slide.text));
    for (const fact of facts) {
      if (haystack.taught(fact)) continue;
      gaps.push({
        code: FACT_NOT_TAUGHT,
        unitId,
        groupIndex: fact.groupIndex,
        fact,
        message: `unit ${unitId} prints «${fact.text}» (${fact.kind}); no teaching slide of part ${part} carries it`,
      });
    }
  }
  return gaps;
}

/** g5.v12/v13, on the plan: the facts no slide's title, key points (or narrationPoints on v13) carry. */
export function factGapsInPlan(
  outlines: readonly SceneOutline[],
  book: KafuoBookStructure,
  unitTexts: ReadonlyMap<string, string>,
  options?: { includeNarrationPoints?: boolean },
): FactGap[] {
  return findFactGaps(factSlidesOfOutlines(outlines, options), book, unitTexts);
}

/** W3 (g5.v13): a quiz-cited examinable fact placed in narrationPoints only (not visible in keyPoints). */
export const NARRATION_ONLY_QUIZ_FACT = 'NARRATION_ONLY_QUIZ_FACT';

export interface NarrationOnlyQuizFactIssue {
  code: typeof NARRATION_ONLY_QUIZ_FACT;
  unitId: string;
  quizOutlineId: string;
  fact: BookFact;
  message: string;
}

/**
 * W3 guard (g5.v13): a fact cited by a quiz of the same objective/part (`QUIZ_UNIT_NOT_TESTED`
 * source) cannot sit in `narrationPoints` only — it must be visible in `title` or `keyPoints`.
 */
export function findNarrationOnlyQuizFacts(
  outlines: readonly SceneOutline[],
  book: KafuoBookStructure,
  unitTexts: ReadonlyMap<string, string>,
): NarrationOnlyQuizFactIssue[] {
  const partOf = new Map<string, number>();
  for (const unit of book.units) {
    if (unit.partIndex !== undefined) partOf.set(String(unit.contentUnitId), unit.partIndex);
  }
  const factUnits = factUnitsOf(book, unitTexts);
  if (factUnits.length === 0) return [];

  const visibleSlides = factSlidesOfOutlines(outlines, { includeNarrationPoints: false });
  const narrationOnlySlides: FactSlide[] = outlines.map((outline, index) => ({
    unitIds: visibleSlides[index]!.unitIds,
    teaches: visibleSlides[index]!.teaches,
    text: (outline.narrationPoints ?? [])
      .filter((line): line is string => typeof line === 'string')
      .join('\n'),
  }));

  const issues: NarrationOnlyQuizFactIssue[] = [];
  const seen = new Set<string>();

  for (const quiz of outlines) {
    if (quiz.type !== 'quiz') continue;
    const quizFactUnits = factUnitsOfParts(book, quiz.sourceContentUnitIds, factUnits);
    for (const { unit, facts } of quizFactUnits) {
      const unitId = String(unit.contentUnitId);
      const part = unit.partIndex;
      if (part === undefined) continue;

      const visiblePool = visibleSlides.filter(
        (slide) => slide.teaches && slide.unitIds.some((cited) => partOf.get(cited) === part),
      );
      const narrationPool = narrationOnlySlides.filter(
        (slide) =>
          slide.teaches &&
          slide.text.trim().length > 0 &&
          slide.unitIds.some((cited) => partOf.get(cited) === part),
      );
      if (narrationPool.length === 0) continue;

      const visibleHaystack = new FactHaystack(visiblePool.map((slide) => slide.text));
      const narrationHaystack = new FactHaystack(narrationPool.map((slide) => slide.text));

      for (const fact of facts) {
        if (!fact.examinable) continue;
        if (visibleHaystack.taught(fact)) continue;
        if (!narrationHaystack.taught(fact)) continue;
        const dedupeKey = `${quiz.id}:${unitId}:${fact.key}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        issues.push({
          code: NARRATION_ONLY_QUIZ_FACT,
          unitId,
          quizOutlineId: quiz.id,
          fact,
          message: `quiz ${quiz.id} cites unit ${unitId}, whose examinable fact «${fact.text}» sits in narrationPoints only; move it to keyPoints`,
        });
      }
    }
  }
  return issues;
}

/** g5.v12, after the Scenes are written: the facts no slide shows. */
export function factGapsInScenes(
  scenes: readonly FactSceneLike[],
  outlines: readonly SceneOutline[],
  book: KafuoBookStructure,
  unitTexts: ReadonlyMap<string, string>,
): FactGap[] {
  return findFactGaps(factSlidesOfScenes(scenes, outlines), book, unitTexts);
}

// ── The written slide (fact coverage F-W2; A4) ───────────────────────────────────────────

/** The most book sentences the one regeneration's directive names. */
export const WRITTEN_FACT_DIRECTIVE_MAX = 3;

/**
 * The facts a slide's PLAN named -- in its title or key points -- that its WRITTEN canvas
 * dropped (`FACT_NOT_TAUGHT`): the writer's miss, read right after the content is written.
 * Only a teaching slide is read, and only the units it cites. A fact the plan itself does
 * not carry is none of the writer's: the plan's own check reports it.
 */
export function factsDroppedByWriter(
  outline: SceneOutline,
  written: FactSceneLike,
  factUnits: readonly FactUnit[],
): FactGap[] {
  const [plan] = factSlidesOfOutlines([outline]);
  const [canvas] = factSlidesOfScenes([written]);
  if (!plan.teaches || !canvas.teaches) return [];
  const planned = new FactHaystack([plan.text]);
  const shown = new FactHaystack([canvas.text]);
  const cited = new Set(plan.unitIds);
  const gaps: FactGap[] = [];
  for (const { unit, facts } of factUnits) {
    const unitId = String(unit.contentUnitId);
    if (!cited.has(unitId)) continue;
    for (const fact of facts) {
      if (shown.taught(fact) || !planned.taught(fact)) continue;
      gaps.push({
        code: FACT_NOT_TAUGHT,
        unitId,
        groupIndex: fact.groupIndex,
        fact,
        message: `slide ${outline.id} plans «${fact.text}» of unit ${unitId}, and its written canvas does not show it`,
      });
    }
  }
  return gaps;
}

/**
 * The correction of the one regeneration: the book's own sentences of the dropped facts,
 * verbatim, so the writer adds what the book prints and invents nothing (F-4). One sentence
 * once, however many facts it prints; at most {@link WRITTEN_FACT_DIRECTIVE_MAX}.
 */
export function writtenFactsDirective(gaps: readonly FactGap[]): string {
  const sentences = [...new Set(gaps.map((gap) => gap.fact.sentence))].slice(
    0,
    WRITTEN_FACT_DIRECTIVE_MAX,
  );
  return [
    'اكتب على هذه الشريحة ما يطبعه الكتاب ولم تكتبه الشريحة، بجمل الكتاب نفسها كما هي، ولا تغيّر شيئًا غير ذلك:',
    ...sentences.map((sentence) => `- «${sentence}»`),
  ].join('\n');
}

/**
 * How much of a slide's own words a paragraph group must print for the slide to be the
 * group's: read on the slide, not on the paragraph, so a short slide about one sentence of
 * a long paragraph still is its slide (lesson 309: the Dobson slide covers a fifth of its
 * paragraph's words, and all of its own are the paragraph's).
 */
export const GROUP_SLIDE_MIN_OVERLAP = 0.5;

/**
 * How much a slide must share with a group before it can be its slide: a weight, where a
 * word every group prints («الأوزون») counts for little. A slide of two common words
 * belongs to no group.
 */
export const GROUP_SLIDE_MIN_SHARED = 1.5;

/**
 * For each paragraph group of a unit, the slide (its index in `slides`, the teaching slides
 * of its part) that teaches it: the slide whose own words the group prints most of, among
 * those that share enough with it. `undefined` when the group has no slide.
 */
export function groupSlidesOf(
  unitText: string,
  slides: readonly FactSlide[],
): Array<number | undefined> {
  // A word's weight is the inverse of how many of the unit's groups print it.
  const groups = factGroupsOf(unitText).map((group) => {
    const words = new Set(
      fold(group.text)
        .split(' ')
        .filter((word) => word.length >= 4 && !BOUNDARY.has(word) && !GENERIC.has(word)),
    );
    return words;
  });
  const printedBy = new Map<string, number>();
  for (const words of groups) {
    for (const word of words) printedBy.set(word, (printedBy.get(word) ?? 0) + 1);
  }
  const weightOf = (word: string): number => 1 / (printedBy.get(word) ?? 1);
  const slideWords = slides.map((slide) => {
    const words = new Set(
      fold(slide.text)
        .split(' ')
        .filter((word) => word.length >= 4 && !BOUNDARY.has(word) && !GENERIC.has(word)),
    );
    return { words, total: [...words].reduce((sum, word) => sum + weightOf(word), 0) };
  });
  return groups.map((words) => {
    let best: number | undefined;
    let bestScore = 0;
    slides.forEach((_, index) => {
      const { words: own, total } = slideWords[index]!;
      const shared = [...own].filter((word) => words.has(word));
      const weight = shared.reduce((sum, word) => sum + weightOf(word), 0);
      if (shared.length < 2 || weight < GROUP_SLIDE_MIN_SHARED || total === 0) return;
      const score = weight / total;
      if (score > bestScore) {
        bestScore = score;
        best = index;
      }
    });
    return bestScore >= GROUP_SLIDE_MIN_OVERLAP ? best : undefined;
  });
}
