/**
 * g5.v10 (learner-first, plan `docs/frds/g5-v10-weak-student-fixes-plan-2026-11-15.md`):
 * the deterministic checks of a slide's narration against its own canvas. Run inside
 * the narration re-roll loop on g5.v10 runs only; every earlier Teaching Model never
 * reaches this module (D-9 B).
 *
 * The checks, each a weak-student failure seen on items 208 and 195 (15 Nov 2026):
 * - NARRATION_ITEM_MISSING: the slide shows several labelled items (أ، ب، ج …) and the
 *   narration never points to one of them (slides 10 and 13 spoke item أ only).
 * - IMAGE_APPEARANCE_NARRATION: the narration describes where something sits on the
 *   page («الزاوية السفلية») instead of what the picture teaches (slide 5). Narration V3
 *   (owner-agreed 29 Nov 2026): colours and line styles are no longer flagged, because the
 *   teacher now explains them when they carry meaning (an arrow's colour, a dashed line).
 * - SYMBOL_READING_ARABIC_NAME: a Latin letter on the canvas is read with an Arabic
 *   letter name («ألف باء هاء» for A, B, E; «جيم» for J), against owner decision D-3.
 *   Since the quality plan W3 also a single name: «سين» for x, «ثلاثة ألف» for 3a.
 * - CLOCK_TIME_READ_AS_NUMBER (W3): a canvas time read as a number («ثمانية وثلاثين»).
 * - CONJECTURE_CALLED_PROVED (W3): «التخمين صحيح» because examples satisfy it.
 */
/**
 * D-3 A: a Latin letter is read by its English name, in Arabic script. The same table
 * the narration prompt states (`packages/@openmaic/generation/src/learner-first.ts`,
 * `LATIN_LETTER_READINGS`); `tests/speech/learner-first-narration.test.ts` pins the two
 * equal.
 */
export const LATIN_LETTER_READINGS: Readonly<Record<string, string>> = Object.freeze({
  A: 'إيه',
  B: 'بي',
  C: 'سي',
  D: 'دي',
  E: 'إي',
  F: 'إف',
  G: 'جي',
  H: 'إتش',
  I: 'آي',
  J: 'جيه',
  K: 'كيه',
  L: 'إل',
  M: 'إم',
  N: 'إن',
  O: 'أو',
  P: 'بي',
  Q: 'كيو',
  R: 'آر',
  S: 'إس',
  T: 'تي',
  U: 'يو',
  V: 'في',
  W: 'دبليو',
  X: 'إكس',
  Y: 'واي',
  Z: 'زد',
});

/** Roles whose slide sets the learner a task: read every item, never solve it. */
export const LEARNER_TASK_ROLES: ReadonlySet<string> = new Set([
  'check_understanding',
  'practice',
  'activity',
]);

export type LearnerFirstNarrationIssueCode =
  | 'NARRATION_ITEM_MISSING'
  | 'IMAGE_APPEARANCE_NARRATION'
  | 'SYMBOL_READING_ARABIC_NAME'
  | 'CLOCK_TIME_READ_AS_NUMBER'
  | 'CONJECTURE_CALLED_PROVED';

export interface LearnerFirstNarrationIssue {
  code: LearnerFirstNarrationIssueCode;
  evidence: string;
}

/** The canvas the narration is checked against: ids, kinds and visible text. */
export interface NarrationCanvasElement {
  id: string;
  type: string;
  text: string;
}

interface NarrationAction {
  type: string;
  text?: unknown;
  elementId?: unknown;
}

// An item label at the start of an element's text: «٢أ», «تحقق ١ب», «أ)», «ب —»,
// «السؤال ٧», «تمرين ٣», and the book's own «(1A)», «1A», «(١أ)». Plain numbered steps
// («١. …») are steps of ONE item, not items.
const ITEM_LABEL =
  /^\s*\(?\s*(?:(?:تحقق|حل)\s*)?(?:[0-9٠-٩]{1,2}\s*[أبجدA-Da-d](?=[\s)\-—|:.،]|$)|[أبجد]\s*[)\-—|:]|(?:السؤال|سؤال|تمرين)\s*[0-9٠-٩]+)/u;

/** The ids of the canvas elements that each start one labelled item. */
export function itemElementIds(elements: readonly NarrationCanvasElement[]): string[] {
  return elements
    .filter(
      (element) =>
        (element.type === 'text' || element.type === 'shape') && ITEM_LABEL.test(element.text),
    )
    .map((element) => element.id);
}

/**
 * Experiment C5.10 (owner, 2 Dec 2026): each item's block, by its label's id: the label
 * element and every canvas element after it, in canvas element order, up to the next item
 * label. Elements before the first label belong to no item.
 */
export function itemBlocks(
  elements: readonly NarrationCanvasElement[],
  items: readonly string[] = itemElementIds(elements),
): Map<string, string[]> {
  const labels = new Set(items);
  const blocks = new Map<string, string[]>(items.map((id) => [id, [] as string[]]));
  let current: string[] | undefined;
  for (const element of elements) {
    if (labels.has(element.id)) current = blocks.get(element.id);
    current?.push(element.id);
  }
  return blocks;
}

const IMAGE_CUE = /(الصورة|الصور|الشكل|الأشكال|الرسم|الرسوم|المخطط|الرسمة)/u;
// Narration V3 (owner-agreed 29 Nov 2026, ported 2 Dec 2026): only page placement is
// flagged; colours and line styles may carry meaning and are explained when they do.
const APPEARANCE_WORDS = ['الزاوية السفلية', 'الزاوية العلوية', 'الركن السفلي', 'الركن العلوي'];

/**
 * The appearance words a line uses that the canvas itself does not print. A colour or
 * line style that is the slide's own data («الكرات الحمراء», «دالة متقطعة») is allowed.
 */
function appearanceWords(line: string, canvasText: string): string[] {
  return APPEARANCE_WORDS.filter((word) => line.includes(word) && !canvasText.includes(word));
}

/** D-3: the Arabic letter name a Latin letter must never be read with. */
const ARABIC_NAME_OF: Readonly<Record<string, readonly string[]>> = Object.freeze({
  A: ['ألف'],
  B: ['باء'],
  C: ['جيم'],
  D: ['دال'],
  E: ['هاء'],
  F: ['فاء'],
  H: ['حاء'],
  J: ['جيم'],
  K: ['كاف'],
  L: ['لام'],
  M: ['ميم'],
  N: ['نون'],
  R: ['راء'],
  S: ['سين'],
  T: ['تاء'],
  X: ['سين'],
  Y: ['صاد'],
});
const LETTER_NAMES = [...new Set(Object.values(ARABIC_NAME_OF).flat())];
const NAME = `(?:${LETTER_NAMES.join('|')})`;
// Two or more letter names in a row («ألف باء هاء»), or one after a symbol cue
// («المتغير نون», «النقطة كاف»). A year read as «ألف وأربعمئة» never matches; «ألف» after a
// number cue («سالب ألف», «العدد ألف») is the number one thousand, not the letter.
const NAME_RUN = new RegExp(`(?:^|[\\s،,(«])(${NAME}(?:\\s+${NAME})+)(?=$|[\\s،,.)»؟])`, 'u');
const SYMBOL_CUED_NAME = new RegExp(
  `(?:المتغير|المتغيّر|النقطة|القطعة|الزاوية|المستقيم)\\s+(${NAME})(?=$|[\\s،,.)»؟])`,
  'u',
);
const NAME_WITHOUT_THOUSAND = `(?:${LETTER_NAMES.filter((name) => name !== 'ألف').join('|')})`;
const NUMBER_CUED_NAME = new RegExp(
  `(?:سالب|العدد)\\s+(${NAME_WITHOUT_THOUSAND})(?=$|[\\s،,.)»؟])`,
  'u',
);

// ── Quality plan W3 (15 Nov 2026) ─────────────────────────────────────────────────
// A single letter name (item 195: «سين أصغر من…», «ثلاثة ألف زائد ثمانية»), a clock
// time read as a number (item 208: 8:30 «ثمانية وثلاثين»), and one checked case called
// a proof (item 208: «إذن التخمين صحيح»).

const WORD_END = '(?=$|[\\s،,.)»؟:؛!])';
// A prefix the spoken word may carry: «و», «ب», «ف», «ل», with or without «ال» («للسين»).
const WORD_START = '(?:^|[\\s،,(«:—-])(?:[وفبل]?(?:ال|لل)?)';
/** x, y and s are read «سين» / «صاد» nowhere else in a lesson; one alone is the letter. */
const LONE_STRONG = new RegExp(`${WORD_START}(سين|صاد)${WORD_END}`, 'gu');
/** Names that are also Arabic item letters (أ ب ج) or words; checked with the guards below. */
const GUARDED_NAMES = ['ألف', 'باء', 'جيم', 'هاء', 'ميم', 'نون'] as const;
const LONE_GUARDED = new RegExp(`${WORD_START}(${GUARDED_NAMES.join('|')})${WORD_END}`, 'gu');
/** «الفقرة ألف», «البند باء», «الحالتين باء وجيم»: an item cue names an Arabic item letter. */
const ITEM_CUE =
  /(?:الفقرة|فقرة|الجزء|جزء|الفرع|فرع|البند|بند|الحالة|حالة|الحالتين|الحالتان|السؤال|المطلوب)$/u;
/** The Arabic item letter a guarded name reads. */
const ARABIC_ITEM_OF: Readonly<Record<string, string>> = { ألف: 'أ', باء: 'ب', جيم: 'ج' };
const NUMBER_WORD =
  /^و?(?:واحد|اثن|ثلاث|أربع|خمس|ست|سبع|ثمان|تسع|عشر|مئة|مائة|مئت|ميت|مية|ألفين|آلاف)/u;
/**
 * The word before «ألف» that makes it the number: «العدد ألف», «أحد عشر ألف», «عشرين
 * ألف», «مية ألف». Three to ten take «آلاف», so «ثلاثة ألف» is 3a (item 195), never 3000.
 */
const THOUSAND_BEFORE =
  /^(?:العدد|عدد|الرقم|رقم|و?(?:عشر|عشرين|ثلاثين|أربعين|خمسين|ستين|سبعين|ثمانين|تسعين|\S*مئة|\S*مائة|\S*مية|مئتين|مائتين|ميتين))$/u;

/**
 * The Arabic item letters (أ ب ج د) the canvas labels items with: «أ)», «٢أ:», «(ب».
 * Experiment C5.10 (owner, 2 Dec 2026): also an Arabic letter before the book's own tag,
 * «أ (3A)», «ب (3B)» (C5.3 slide 12: its «الفقرة ألف» read the canvas «أ» and was
 * rejected as a Latin A).
 */
function canvasArabicItemLetters(elements: readonly NarrationCanvasElement[]): Set<string> {
  const letters = new Set<string>();
  for (const element of elements) {
    for (const match of element.text.matchAll(
      /(?:^|[\s(])([أبجد])\s*[):.\-—|]|[0-9٠-٩]\s*([أبجد])(?![\p{L}])|(?:^|[\s(])([أبجد])\s*\((?=\s*[0-9٠-٩])/gu,
    )) {
      letters.add((match[1] ?? match[2] ?? match[3])!);
    }
  }
  return letters;
}

/**
 * The first single letter name the line reads a canvas Latin letter with, or null.
 * «سين» / «صاد» always count when the canvas shows x / y / s. «ألف», «باء», «جيم» …
 * do not count after an item cue, when the canvas labels items with that Arabic
 * letter, or when «ألف» is the number thousand (before «و» and a number, or on a
 * slide whose canvas prints a number of four digits).
 */
function loneLetterName(
  line: string,
  forbidden: ReadonlySet<string>,
  arabicItems: ReadonlySet<string>,
  arabicSymbols: ReadonlySet<string>,
  canvasHasThousands: boolean,
): string | null {
  const allowed = (name: string) => {
    const symbol = ARABIC_SYMBOL_OF[name];
    return symbol !== undefined && arabicSymbols.has(symbol);
  };
  for (const match of line.matchAll(LONE_STRONG)) {
    const strong = match[1]!;
    if (forbidden.has(strong) && !allowed(strong)) return strong;
  }
  for (const match of line.matchAll(LONE_GUARDED)) {
    const name = match[1]!;
    if (!forbidden.has(name) || allowed(name)) continue;
    const item = ARABIC_ITEM_OF[name];
    if (item && arabicItems.has(item)) continue;
    const before = line.slice(0, match.index).trimEnd();
    const previous = before.split(/[\s،,(«:]+/u).pop() ?? '';
    if (ITEM_CUE.test(previous)) continue;
    if (name === 'ألف') {
      if (canvasHasThousands || THOUSAND_BEFORE.test(previous)) continue;
      const after = line.slice((match.index ?? 0) + match[0].length).trimStart();
      if (NUMBER_WORD.test(after.split(/\s+/u)[0] ?? '')) continue;
    }
    return name;
  }
  return null;
}

/** The hour each spoken hour word names (review MED-6: matched against the canvas hour). */
const HOUR_OF: Readonly<Record<string, number>> = {
  واحدة: 1,
  وحدة: 1,
  الواحدة: 1,
  اثنين: 2,
  ثنتين: 2,
  الثانية: 2,
  ثلاث: 3,
  ثلاثة: 3,
  الثالثة: 3,
  أربع: 4,
  أربعة: 4,
  الرابعة: 4,
  خمس: 5,
  خمسة: 5,
  الخامسة: 5,
  ست: 6,
  ستة: 6,
  السادسة: 6,
  سبع: 7,
  سبعة: 7,
  السابعة: 7,
  ثمان: 8,
  ثمانية: 8,
  الثامنة: 8,
  تسع: 9,
  تسعة: 9,
  التاسعة: 9,
  عشر: 10,
  عشرة: 10,
  العاشرة: 10,
  'إحدى عشرة': 11,
  احدعش: 11,
  'الحادية عشرة': 11,
  'اثنا عشر': 12,
  'اثني عشر': 12,
  اثنعش: 12,
  'الثانية عشرة': 12,
};
const byLength = (words: string[]) => [...words].sort((a, b) => b.length - a.length).join('|');
const HOUR_CARDINAL = `(${byLength(Object.keys(HOUR_OF).filter((word) => !word.startsWith('ال')))})`;
const HOUR_ORDINAL = `(${byLength(Object.keys(HOUR_OF).filter((word) => word.startsWith('ال')))})`;
const TENS: Readonly<Record<string, number>> = {
  عشرين: 20,
  العشرون: 20,
  ثلاثين: 30,
  الثلاثون: 30,
  أربعين: 40,
  الأربعون: 40,
  خمسين: 50,
  الخمسون: 50,
};
/**
 * «ثمانية وثلاثين» (38) or «الثامنة والثلاثون» (the 38th) for a canvas time 8:30.
 * Groups: 1 cardinal hour, 2 its tens; 3 ordinal hour, 4 its tens.
 */
const TIME_AS_NUMBER = new RegExp(
  `(?:^|[\\s،,(«])[وبلف]?(?:${HOUR_CARDINAL}\\s+و(عشرين|ثلاثين|أربعين|خمسين)|${HOUR_ORDINAL}\\s+و(العشرون|الثلاثون|الأربعون|الخمسون))${WORD_END}`,
  'gu',
);

/**
 * Every clock time the canvas prints, as «hour:minutes» on a 12-hour dial: «8:30»,
 * «١٠:٣٠», «10{:}30», «14:30» → «2:30».
 */
function canvasClockTimes(elements: readonly NarrationCanvasElement[]): Set<string> {
  const times = new Set<string>();
  for (const element of elements) {
    const text = element.text.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
    for (const match of text.matchAll(/(?<![\d.])([0-2]?\d)\s*(?:\{:\}|:)\s*([0-5]\d)(?!\d)/g)) {
      const hour = Number(match[1]) % 12 || 12;
      times.add(`${hour}:${Number(match[2])}`);
    }
  }
  return times;
}

/**
 * «التخمين صحيح» as a verdict — not a question («هل التخمين صحيح؟», «صحيحًا أم خاطئًا»)
 * and not a line that shows it in general («بصورة عامة», «لأي عدد», a proof).
 */
const CONJECTURE_PROVED = /التخمين\s+(?:صحيح|صحيحًا|صحيحا|صح)(?![\p{L}])/u;
/** A question about the verdict, in the verdict's own line. */
const NOT_A_VERDICT =
  /(?<![\p{L}])(?:هل(?![\p{L}])|إذا كان|إن كان|ما إذا|من أن|أم\s+خاطئ|أو\s+خاطئ|أم\s+لا)/u;
/**
 * A general argument anywhere on the slide, its voice or its canvas (review LOW-MED-7:
 * an algebra line before «إذن التخمين صحيح» is a proof, not one checked case).
 */
const SHOWN_IN_GENERAL =
  /(?<![\p{L}])(?:بصورة عامة|بشكل عام|لأي عدد|لكل عدد|لكل قيمة|لجميع|في كل الحالات|برهان|نبرهن|أثبتنا|جبريًا|جبريا|من الطرفين|للطرفين)/u;

/**
 * Arabic letters the canvas prints as symbols («س», «ص», «ن»): their names are right.
 * A letter touching a digit is a book tag («(س٣٥ في كتابك)»), not a symbol (review MED-5).
 */
function canvasArabicSymbols(elements: readonly NarrationCanvasElement[]): Set<string> {
  const symbols = new Set<string>();
  for (const element of elements) {
    for (const match of element.text.matchAll(/(?<![\p{L}\p{N}])([سصنمه])(?![\p{L}\p{N}])/gu)) {
      symbols.add(match[1]!);
    }
  }
  return symbols;
}
const ARABIC_SYMBOL_OF: Readonly<Record<string, string>> = {
  سين: 'س',
  صاد: 'ص',
  نون: 'ن',
  ميم: 'م',
  هاء: 'ه',
};

// Units and LaTeX/HTML leftovers that are not point names or variables.
const NOT_A_SYMBOL =
  /\\[A-Za-z]+|&[A-Za-z]+;|\b(?:cm|mm|km|kg|mg|ml|m²|m³|cm²|cm³|km²|sec|min|hr|pH)\b/g;

/**
 * The Latin letters a canvas shows as symbols, upper-cased: capital point or segment
 * names (A, AB, ABC) and single-letter variables (n, x). Words, units, LaTeX commands
 * and HTML entities are not symbols.
 */
export function canvasLatinLetters(elements: readonly NarrationCanvasElement[]): Set<string> {
  const letters = new Set<string>();
  for (const element of elements) {
    const text = element.text.replace(NOT_A_SYMBOL, ' ');
    for (const match of text.matchAll(/(?<![A-Za-z])([A-Z]{1,3}|[a-z])(?![A-Za-z])/g)) {
      for (const char of match[1]!) letters.add(char.toUpperCase());
    }
  }
  return letters;
}

function spoken(actions: readonly NarrationAction[]): string[] {
  return actions
    .filter((action) => action.type === 'speech' || action.type === 'text')
    .map((action) => String(action.text ?? '').trim())
    .filter(Boolean);
}

// Staff review can locate all affected rows without changing the validator's verdict.
export function* symbolReadingMatches(
  lines: readonly string[],
  elements: readonly NarrationCanvasElement[],
): Generator<{ index: number; evidence: string }, void> {
  const letters = canvasLatinLetters(elements);
  if (letters.size > 0) {
    const forbidden = new Set(
      [...letters].flatMap((letter) => [...(ARABIC_NAME_OF[letter] ?? [])]),
    );
    const arabicItems = canvasArabicItemLetters(elements);
    const arabicSymbols = canvasArabicSymbols(elements);
    const canvasHasThousands = elements.some((element) =>
      /[0-9٠-٩]{4,}|[0-9٠-٩]{1,3}[,٬][0-9٠-٩]{3}/u.test(element.text),
    );
    for (const [index, line] of lines.entries()) {
      const run =
        NAME_RUN.exec(line)?.[1] ??
        SYMBOL_CUED_NAME.exec(line)?.[1] ??
        NUMBER_CUED_NAME.exec(line)?.[1];
      if (run && run.split(/\s+/).some((name) => forbidden.has(name))) {
        yield { index, evidence: run };
        continue;
      }
      // W3: one letter name alone («سين أصغر من سالب ثلاثة»).
      const lone = loneLetterName(line, forbidden, arabicItems, arabicSymbols, canvasHasThousands);
      if (lone) yield { index, evidence: lone };
    }
  }
}

/** Every learner-first issue of one slide's narration, against its canvas. */
export function validateLearnerFirstNarration(
  actions: readonly NarrationAction[],
  elements: readonly NarrationCanvasElement[],
): LearnerFirstNarrationIssue[] {
  const issues: LearnerFirstNarrationIssue[] = [];
  const lines = spoken(actions);

  const items = itemElementIds(elements);
  if (items.length >= 2) {
    const pointed = new Set(
      actions
        .filter((action) => action.type === 'spotlight' || action.type === 'laser')
        .map((action) => String(action.elementId ?? '')),
    );
    // Experiment C5.10 (owner, 2 Dec 2026): an item is pointed when its label or ANY
    // element of its block is (C5.3 slide 26 spotlighted each exercise's equations, not
    // its «تمرين N» label, and paid one more call for a false finding).
    const blocks = itemBlocks(elements, items);
    const missing = items.filter((id) => !blocks.get(id)!.some((member) => pointed.has(member)));
    if (missing.length > 0) {
      const labels = missing
        .map((id) => elements.find((element) => element.id === id)?.text.slice(0, 24) ?? id)
        .map((label) => `"${label}"`);
      issues.push({
        code: 'NARRATION_ITEM_MISSING',
        evidence: `never explained: ${labels.join(', ')} (element ${missing.join(', ')})`,
      });
    }
  }

  if (elements.some((element) => element.type === 'image')) {
    const canvasText = elements.map((element) => element.text).join('\n');
    const described = lines.find(
      (line) => IMAGE_CUE.test(line) && appearanceWords(line, canvasText).length > 0,
    );
    if (described) {
      issues.push({ code: 'IMAGE_APPEARANCE_NARRATION', evidence: described.slice(0, 160) });
    }
  }

  // Validation and correction still stop at the first symbol finding.
  const first = symbolReadingMatches(lines, elements).next().value;
  if (first) issues.push({ code: 'SYMBOL_READING_ARABIC_NAME', evidence: first.evidence });

  // W3: a clock time the canvas prints, read as a number («ثمانية وثلاثين» for 8:30).
  // Only the hour and minutes of a time the canvas prints count, so a duration
  // («خمسة وثلاثين دقيقة») is never taken for a time (review MED-6).
  const times = canvasClockTimes(elements);
  if (times.size > 0) {
    const misread = lines
      .flatMap((line) => [...line.matchAll(TIME_AS_NUMBER)])
      .find((match) => {
        const hour = HOUR_OF[(match[1] ?? match[3])!];
        const tens = TENS[(match[2] ?? match[4])!];
        return hour !== undefined && tens !== undefined && times.has(`${hour}:${tens}`);
      });
    if (misread) {
      issues.push({ code: 'CLOCK_TIME_READ_AS_NUMBER', evidence: misread[0].trim() });
    }
  }

  // W3: examples support a conjecture, they never prove it. A general argument
  // anywhere on the slide (voice or canvas) makes the verdict a proof's.
  const general =
    lines.some((line) => SHOWN_IN_GENERAL.test(line)) ||
    elements.some((element) => SHOWN_IN_GENERAL.test(element.text));
  const proved = general
    ? undefined
    : lines.find((line) => CONJECTURE_PROVED.test(line) && !NOT_A_VERDICT.test(line));
  if (proved) issues.push({ code: 'CONJECTURE_CALLED_PROVED', evidence: proved.slice(0, 160) });
  return issues;
}

// ── Experiment C5.10 (owner, 2 Dec 2026): SYMBOL_READING_ARABIC_NAME repaired in code ──
// C5.3 slide 12 read the canvas items «3A», «3B» as «في ألف … في باء» and paid one more
// narration call to say «إيه», «بي». The repair below swaps exactly those names in place.

const SYMBOL_CUE = /^(?:المتغير|المتغيّر|النقطة|القطعة|الزاوية|المستقيم)$/u;
const NUMBER_CUE = /^(?:سالب|العدد)$/u;
/** A letter name with the prefix a spoken word may carry («وباء», «للسين»). */
const NAME_OCCURRENCE = new RegExp(
  `(^|[\\s،,(«:—-])([وفبل]?(?:ال|لل)?)(${NAME})(?=$|[\\s،,.)»؟:؛!])`,
  'gu',
);
const isLetterName = (word: string) => LETTER_NAMES.includes(word);

/**
 * The narration with every Latin canvas letter it reads by an Arabic letter name read by
 * its English name instead (D-3, `LATIN_LETTER_READINGS`): «في ألف» → «في إيه». It swaps
 * what `validateLearnerFirstNarration` flags, with the same guards:
 * - a name in a run («ألف باء»), after a symbol cue («النقطة كاف») or a number cue
 *   («سالب باء»);
 * - «سين» / «صاد» alone;
 * - «ألف», «باء», «جيم», «هاء», «ميم», «نون» alone, but never one whose Arabic item letter
 *   the canvas prints («أ)»), never «ألف» as the number thousand, and never a name of an
 *   Arabic symbol the canvas prints («س»).
 *
 * Also «ألف», «باء», «جيم» after an item cue («الفقرة ألف»), but only when the canvas
 * prints no Arabic item letter of that name. Then the item can only be the canvas's Latin
 * letter, and the narration names it one way throughout.
 *
 * A name is swapped only when it belongs to exactly ONE Latin letter on the canvas. «سين»
 * is S and X, «جيم» is C and J: with both letters on the canvas it stays, and today's
 * re-roll handles it. Only the spoken text of speech actions changes: their order, every
 * element id and the canvas are untouched. Returns null when nothing changed.
 */
export function repairLatinLetterNames<T extends NarrationAction>(
  actions: readonly T[],
  elements: readonly NarrationCanvasElement[],
): T[] | null {
  const letters = canvasLatinLetters(elements);
  if (letters.size === 0) return null;
  const letterOf = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const letter of letters) {
    for (const name of ARABIC_NAME_OF[letter] ?? []) {
      const known = letterOf.get(name);
      if (known !== undefined && known !== letter) ambiguous.add(name);
      else letterOf.set(name, letter);
    }
  }
  for (const name of ambiguous) letterOf.delete(name);
  if (letterOf.size === 0) return null;
  const arabicItems = canvasArabicItemLetters(elements);
  const arabicSymbols = canvasArabicSymbols(elements);
  const canvasHasThousands = elements.some((element) =>
    /[0-9٠-٩]{4,}|[0-9٠-٩]{1,3}[,٬][0-9٠-٩]{3}/u.test(element.text),
  );

  const repairLine = (line: string): string => {
    const swaps: Array<{ start: number; end: number; reading: string }> = [];
    for (const match of line.matchAll(NAME_OCCURRENCE)) {
      const name = match[3]!;
      const letter = letterOf.get(name);
      if (!letter) continue;
      const symbol = ARABIC_SYMBOL_OF[name];
      if (symbol !== undefined && arabicSymbols.has(symbol)) continue;
      const start = (match.index ?? 0) + match[1]!.length + match[2]!.length;
      const end = start + name.length;
      const before = line.slice(0, (match.index ?? 0) + match[1]!.length);
      const after = line.slice(end);
      const previous =
        before
          .trimEnd()
          .split(/[\s،,(«:]+/u)
          .pop() ?? '';
      // A run is names separated by spaces only (`NAME_RUN`).
      const previousToken = /\s$/u.test(before) ? (before.trimEnd().split(/\s+/u).pop() ?? '') : '';
      const nextToken = /^\s/u.test(after) ? (after.trimStart().split(/\s+/u)[0] ?? '') : '';
      const inRun =
        (match[2] === '' && isLetterName(previousToken)) ||
        isLetterName(nextToken.replace(/[،,.)»؟:؛!]+$/u, ''));
      let swap =
        inRun ||
        (match[2] === '' && SYMBOL_CUE.test(previous)) ||
        (match[2] === '' && name !== 'ألف' && NUMBER_CUE.test(previous)) ||
        name === 'سين' ||
        name === 'صاد';
      if (!swap && (GUARDED_NAMES as readonly string[]).includes(name)) {
        const item = ARABIC_ITEM_OF[name];
        if (item !== undefined && arabicItems.has(item)) swap = false;
        else if (ITEM_CUE.test(previous)) swap = item !== undefined;
        else if (
          name === 'ألف' &&
          (canvasHasThousands ||
            THOUSAND_BEFORE.test(previous) ||
            NUMBER_WORD.test(after.trimStart().split(/\s+/u)[0] ?? ''))
        ) {
          swap = false;
        } else swap = true;
      }
      if (swap) swaps.push({ start, end, reading: LATIN_LETTER_READINGS[letter]! });
    }
    let next = line;
    for (const { start, end, reading } of swaps.reverse()) {
      next = `${next.slice(0, start)}${reading}${next.slice(end)}`;
    }
    return next;
  };

  let changed = false;
  const repaired = actions.map((action) => {
    if ((action.type !== 'speech' && action.type !== 'text') || typeof action.text !== 'string') {
      return action;
    }
    const text = repairLine(action.text);
    if (text === action.text) return action;
    changed = true;
    return { ...action, text };
  });
  return changed ? repaired : null;
}

/** The corrective context of a learner-first re-roll, one line per issue. */
export function formatLearnerFirstNarrationCorrection(
  issues: readonly LearnerFirstNarrationIssue[],
  elements: readonly NarrationCanvasElement[],
  /** The slide's contentRole: a learner task (a try-it) is read, never solved. */
  contentRole?: string | null,
): string {
  const letters = [...canvasLatinLetters(elements)]
    .filter((letter) => LATIN_LETTER_READINGS[letter])
    .map((letter) => `${letter} «${LATIN_LETTER_READINGS[letter]}»`)
    .join('، ');
  const learnerTask = LEARNER_TASK_ROLES.has(String(contentRole ?? ''));
  const lines = issues.map((issue) => {
    switch (issue.code) {
      case 'NARRATION_ITEM_MISSING':
        return learnerTask
          ? `- NARRATION_ITEM_MISSING: your narration skipped items the slide shows (${issue.evidence}). Spotlight EACH item element and read it aloud, in order. This slide is the learner's task: never solve an item or hint its answer.`
          : `- NARRATION_ITEM_MISSING: your narration skipped items the slide shows (${issue.evidence}). Spotlight EACH item element and explain it fully, in order.`;
      case 'IMAGE_APPEARANCE_NARRATION':
        return `- IMAGE_APPEARANCE_NARRATION: you described where something sits on the page («${issue.evidence}»). Explain what the picture teaches and how to read it instead; mention a colour, arrow, direction or line style only when it carries meaning, and never where something sits on the page.`;
      case 'SYMBOL_READING_ARABIC_NAME':
        return `- SYMBOL_READING_ARABIC_NAME: you read Latin letters with Arabic letter names («${issue.evidence}»). Read each Latin letter by its English name: ${letters}. Never «سين» for x, «صاد» for y or «ألف» for a, not even once.`;
      case 'CLOCK_TIME_READ_AS_NUMBER':
        return `- CLOCK_TIME_READ_AS_NUMBER: you read a clock time as a number («${issue.evidence}»). Read it as an hour and its part: 8:30 «الثامنة والنصف», 9:10 «التاسعة وعشر دقائق», 9:50 «التاسعة وخمسون دقيقة».`;
      case 'CONJECTURE_CALLED_PROVED':
        return `- CONJECTURE_CALLED_PROVED: you called a conjecture true because examples satisfy it («${issue.evidence}»). Examples support a conjecture, they never prove it: say «المثال يؤيد التخمين».`;
    }
  });
  return `Your previous narration broke these lesson rules; fix every one:\n${lines.join('\n')}`;
}
