/**
 * Coverage under a mathematics whiteboard instruction profile (teaching experience plan
 * §14.4, decisions D08 and D09). ONE computation, read by the runner (the planner's unit
 * list, the required set, repair and the pinned checkpoint set), by the fact context and
 * by Submit's re-check, so plan time and Submit always agree.
 *
 * Without a profile that has the teaching feature this returns nothing and every caller
 * behaves exactly as before.
 *
 * - A label-only unit (a bare example reference such as «المثال 1») is not required.
 * - An optional side note (a real-life link printed beside an example, with no task of its
 *   own) is offered to the planner as optional and is never required, never a gap and
 *   never synthesised by repair.
 * - An explanation episode keeps credit for the ideas it cites even when it also cites a
 *   check unit (the source may have merged the next section's opening into that check).
 *
 * Never changed here: the essential set, a unit the book map itself requires, a unit with
 * its own task or question, a caution, a study tip or a main idea.
 *
 * What decides (fourth review, F4-06 and F4-07), in this order:
 * 1. Structure, from the source and the book map. Only a unit both name a real-life link,
 *    a supporting element the map leaves optional, outside the essential set, that no
 *    other unit depends on and that is not printed beside a check or an exercise, can be
 *    optional. A definition, a property, a caution or a study tip is a unit of its own
 *    kind and is never read here.
 * 2. What the unit prints, as a form: a question mark, an item number, a command of the
 *    fixed list, a teaching word of the fixed list, a box label, mathematical notation.
 *    These lists are the approved ones and are read as broadly as before.
 *
 * What does NOT decide: what a plain sentence is about. «المربع مستطيل» and «الأسد حيوان»,
 * «طول الضلع عشرة أمتار» and «طول النهر عشرة أمتار» are the same sentence to a program that
 * has no meaning to read, and «استعملوا» is letter for letter "use" and "they used". The
 * word counts tried here made ordinary background required for one noun or one word
 * order and a definition optional for another. So a sentence with no printed mark, in a
 * unit that passes rule 1, is an optional side note: never required, and offered to the
 * planner, which does read the sentence, to cite when it supports the mathematics. This
 * is a known limit, kept on purpose: a guess about meaning never makes a unit required.
 */
import { whiteboardInstructionFeatures } from '@openmaic/generation';

import type { GenerationInputSnapshot, KafuoBookStructure } from '@/lib/types/teaching-package';

import { retainedWhiteboardProfile } from './whiteboard-instruction-profile';

export interface ProfileCoverageUnit {
  id: string;
  role?: string | null;
  subtype?: string | null;
  text?: string | null;
}

export interface WhiteboardProfileCoverage {
  /** A bare example reference. Never anchors a slide's position, never required. */
  labelOnlyIds: ReadonlySet<string>;
  /** A real-life link with no task of its own. Optional for the planner. */
  optionalSideNoteIds: ReadonlySet<string>;
  /** Both sets together: what the required set leaves out. */
  notRequiredIds: ReadonlySet<string>;
  /** The check-citation exclusion applies only to an outline that sets or solves a check. */
  explanationKeepsIdeaCredit: boolean;
}

const NONE: WhiteboardProfileCoverage = {
  labelOnlyIds: new Set(),
  optionalSideNoteIds: new Set(),
  notRequiredIds: new Set(),
  explanationKeepsIdeaCredit: false,
};

/** The whole text is a reference to one or more book examples: «المثال 1», «المثالان 2، 3». */
const EXAMPLE_REFERENCE =
  /^\s*(?:ال)?(?:مثال|مثالان|مثالين|أمثلة|امثلة)\s+[\d\u0660-\u0669]+(?:\s*(?:[،,\-–]|و)\s*[\d\u0660-\u0669]+)*\s*$/u;

// Task markers. A note that carries any of them has a task of its own and stays required.
const QUESTION_MARK = /[?؟]/u;
/** A numbered item at the start of a line: «1)», «(2», «٣.», «4-». */
const NUMBERED_ITEM = /(?:^|\n)\s*\(?\s*[\d\u0660-\u0669]+\s*[A-Za-z\u0621-\u064A]?\s*[).\-–]/u;
/**
 * Imperative task verbs of the mathematics books. Broad on purpose: a false match only
 * keeps a note required, as today. These are imperatives wherever they stand as a whole
 * word, also after «و», «ف» or «ثم».
 */
export const SIDE_NOTE_TASK_VERBS = [
  'أوجد',
  'اوجد',
  'احسب',
  'اكتب',
  'ارسم',
  'برهن',
  'أثبت',
  'اثبت',
  'قارن',
  'استعمل',
  'استخدم',
  'اذكر',
  'أكمل',
  'اكمل',
  'ابحث',
  'ناقش',
  'اشرح',
  'انسخ',
  'اختر',
  'حدد',
  'وضح',
  'فسر',
  'خمن',
  'صنف',
  'علل',
] as const;
/**
 * These also read as ordinary words inside a sentence («حل المسألة», «مثل البرك»,
 * «بين عددين»), so they count only at the start of the text or of a sentence.
 */
export const SIDE_NOTE_OPENING_TASK_VERBS = [
  'حل',
  'بين',
  'رتب',
  'صف',
  'مثل',
  'قدر',
  'سم',
  'جد',
  'عين',
  'تحقق',
] as const;

/** Without diacritics or the tatweel, so «حدِّد» and «حدد» read the same. */
const bare = (text: string) => text.replace(/[\u064B-\u0652\u0670\u0640]/gu, '');
const WORD_END = '(?![\\u0621-\\u064A])';
/**
 * The same imperative addressed to the class or to a girl («رتّبوا», «احسبي»): the book
 * and a guide print both (second review R2-07). Broad on purpose, as the list itself.
 */
const ADDRESSED = '(?:وا|ي)?';
const TASK_VERB = new RegExp(
  '(?:^|[^\\u0621-\\u064A])(?:و|ف)?(?:' +
    SIDE_NOTE_TASK_VERBS.join('|') +
    ')' +
    ADDRESSED +
    WORD_END,
  'u',
);
/** An item number before the verb, in either printed form: «2)», «(2», «(2)», «٢-». */
const ITEM_NUMBER =
  '(?:\\(?\\s*[\\d\\u0660-\\u0669]+\\s*[A-Za-z\\u0621-\\u064A]?\\s*[).\\-–]?\\s+)?';
const OPENING_TASK_VERB = new RegExp(
  '(?:^|[\\n.!؟?:؛])\\s*' +
    ITEM_NUMBER +
    '(?:' +
    SIDE_NOTE_OPENING_TASK_VERBS.join('|') +
    ')' +
    ADDRESSED +
    WORD_END,
  'u',
);
/** «ثم حل المعادلة», «ثم بيّن»: the second task of a sentence, wherever «ثم» stands. */
const FOLLOWING_TASK_VERB = new RegExp(
  '(?:^|[^\\u0621-\\u064A])ثم\\s+(?:و|ف)?(?:' +
    [...SIDE_NOTE_TASK_VERBS, ...SIDE_NOTE_OPENING_TASK_VERBS].join('|') +
    ')' +
    ADDRESSED +
    WORD_END,
  'u',
);
/** «بيّن أن», «فبيّن أنّ»: "show that", a task wherever it stands in the sentence. */
const SHOW_THAT = /(?:^|[^\u0621-\u064A])(?:و|ف)?بين(?:وا|ي)?\s+[أا]ن(?![\u0621-\u064A])/u;
/** A bracketed item number anywhere: «(12) دراجات هوائية», «(2 حل». */
const BRACKETED_NUMBER = /\(\s*[\d\u0660-\u0669]{1,3}\s*(?:\)|(?=\s+[\u0621-\u064A]))/u;

export function hasTaskMarker(text: string): boolean {
  // A plural past-tense report can look like a classroom command. Mask just
  // its opening verb, never a second instruction or a numbered question.
  const plain = bare(text).replace(
    /(^|[\n.!؟?؛])\s*(?:و|ف)?(?:استعملوا|استخدموا)(?=\s+[^،.!؟?؛\n]*(?:قديما|في الماضي)\s*(?:[،.!؛\n]|$))/gu,
    '$1 ',
  );
  return (
    QUESTION_MARK.test(text) ||
    NUMBERED_ITEM.test(text) ||
    BRACKETED_NUMBER.test(text) ||
    TASK_VERB.test(plain) ||
    /(?:^|[\n.!؟?:؛])\s*(?:طلع(?:وا|ي)?\s+قيم[ةه]|قوم(?:وا|ي)?\s+ب(?:جمع|طرح|ضرب|قسمة))\s/u.test(
      plain,
    ) ||
    OPENING_TASK_VERB.test(plain) ||
    FOLLOWING_TASK_VERB.test(plain) ||
    SHOW_THAT.test(plain)
  );
}

/**
 * The imperatives of the list whose plural is written differently from their past plural:
 * the command carries a leading alef the past does not («احسبوا» is only "calculate"; the
 * past is «حسبوا»). Every other plural of the two lists is letter for letter also a
 * past-tense report: «استعملوا» "they used", «حددوا» "they set", «رتبوا» "they arranged".
 */
const COMMAND_ONLY_PLURALS: readonly string[] = [
  'احسب',
  'اكتب',
  'ارسم',
  'اذكر',
  'ابحث',
  'اشرح',
  'انسخ',
];
/**
 * A form written like a command to the class or to a girl and also like something else:
 * the past plural of a list verb, or an opening word with an ending («سمي البرج», «جدي»,
 * «بيني»). Text without vowel marks cannot tell the two readings apart.
 */
const TWO_READINGS = new RegExp(
  '(^|[^\\u0621-\\u064A])(?:و|ف)?(?:(?:' +
    SIDE_NOTE_TASK_VERBS.filter((verb) => !COMMAND_ONLY_PLURALS.includes(verb)).join('|') +
    ')وا|(?:' +
    SIDE_NOTE_OPENING_TASK_VERBS.join('|') +
    ')(?:وا|ي))' +
    WORD_END,
  'gu',
);

/**
 * Whether a side note sets a task of its own, for coverage only (fourth review, F4-06).
 * The printed marks and the fixed list are read as `hasTaskMarker` reads them, with one
 * difference: a form of two readings is no evidence. So «استعملوا القوارب في الصيد قديما»
 * is not a task wherever its words stand, while «احسبوا», «احسبي», «استعملي» and every
 * command in the form the list prints it stay tasks. `hasTaskMarker` itself is unchanged.
 */
export function sideNoteSetsTask(text: string): boolean {
  return (
    QUESTION_MARK.test(text) ||
    NUMBERED_ITEM.test(text) ||
    BRACKETED_NUMBER.test(text) ||
    hasTaskMarker(bare(text).replace(TWO_READINGS, '$1_'))
  );
}

/**
 * Words that mark teaching text printed inside a unit: a concept summary, a definition,
 * a theorem or property, a proof table, a caution, a study tip. They are read wherever
 * they stand. Broad on purpose: a false match only keeps a note required, as today.
 */
const TEACHING_WORDS = [
  'ملخص',
  'تعريف',
  'التعريف',
  'يسمى',
  'تسمى',
  'يرمز',
  'ويرمز',
  'تقرا',
  'وتقرا',
  'يقرا',
  'ويقرا',
  'الرموز',
  'بالرموز',
  'برهان',
  'البرهان',
  'المبررات',
  'العبارات',
  'معطى',
  'المعطيات',
  'المطلوب',
  'تنبيه',
  'انتبه',
  'تحذير',
  'ارشاد',
  'ارشادات',
  'مطويتك',
  'المفردات',
  'تذكير',
] as const;
const TEACHING_WORD = new RegExp(
  '(?:^|[^\\u0621-\\u064A])(?:' + TEACHING_WORDS.join('|') + ')' + WORD_END,
  'u',
);
/**
 * Words that are a book heading in one place and an ordinary word in another (second
 * review R2-07): «نتيجة 5.1» is a corollary, «بلغت نتيجة المباراة هدفين» is a score;
 * «قاعدة:» is a rule, «قاعدة البرج» is the foot of a tower. They mark teaching text only
 * where the word itself carries the mark of a label: its number or a colon right after it
 * («نظرية 3.1», «قاعدة:»). With more words after it the same shape is a box label in one
 * unit and ordinary prose in another («خاصية التوزيع: …» and «نتيجة المباراة: …», «مفهوم
 * أساسي» above its text and «نتيجة المباراة» above a score), and no form tells them apart,
 * so that shape decides nothing (fourth review, F4-06; its independent review, F-R1).
 */
const HEADING_WORDS = [
  'مفهوم',
  'نظرية',
  'مسلمة',
  'خاصية',
  'قاعدة',
  'نتيجة',
  'مثال',
  'الحل',
  'تحقق',
  'تمرين',
  'تمارين',
] as const;
const HEADING_LABEL = new RegExp(
  // The word and its number or colon, wherever it stands.
  '(?:^|[^\\u0621-\\u064A])(?:ال)?(?:' +
    HEADING_WORDS.join('|') +
    ')\\s*(?:[:：]|[\\d\\u0660-\\u0669])',
  'u',
);
/** A study reminder addressed to the learner: «تذكّر أن», «لاحظوا أنّ», «تذكّر:». */
const REMINDER =
  /(?:^|[^\u0621-\u064A])(?:و|ف)?(?:تذكر|لاحظ|اعلم)(?:وا|ي)?\s*(?:[:：]|\s[أا]ن(?![\u0621-\u064A]))/u;

/** A measurement is not notation: a unit set in text mode, a degree sign. */
const MEASUREMENT = /\\text\s*\{[^}]*\}|\^\s*\{?\s*\\circ\s*\}?|°/gu;
/** Mathematical notation: a command, a relation or an operator between numbers. */
const NOTATION =
  /\\[A-Za-z]+|[=≅≈≠<>≤≥∧∨∼~^∠△⊥∥√∑π]|[\d\u0660-\u0669]\s*[+×÷*/]\s*[\d\u0660-\u0669]/u;
/** A variable standing alone («p», «x»), read only where no English prose is printed. */
const VARIABLE = /(?:^|[^A-Za-z0-9\\])[a-z](?![A-Za-z0-9])/u;
const ENGLISH_PROSE = /[A-Za-z]{3,}/u;

/**
 * Whether a side unit's text prints teaching content of its own (review fix CR-04): a
 * real-life paragraph can be printed in one unit together with a concept summary,
 * definitions, a proof table, a caution, a study reminder or notation. Such a mixed unit
 * is never optional as a whole.
 *
 * Read from what is printed only: a teaching word, a box label, a reminder addressed to
 * the learner, notation. A plain sentence is not weighed by its vocabulary (fourth review,
 * F4-06 and F4-07; see the top of this file): that reading made «طول النهر يساوي عشرة
 * أمتار» teaching content and «المربع مستطيل» none.
 */
export function hasTeachingContent(text: string): boolean {
  const plain = bare(text).replace(/[أإآٱ]/gu, 'ا');
  const symbols = text.replace(MEASUREMENT, ' ');
  return (
    TEACHING_WORD.test(plain) ||
    HEADING_LABEL.test(plain) ||
    REMINDER.test(plain) ||
    NOTATION.test(symbols) ||
    (!ENGLISH_PROSE.test(symbols) && VARIABLE.test(symbols))
  );
}

export function isExampleReferenceLabel(text: string): boolean {
  return EXAMPLE_REFERENCE.test(bare(text));
}

/**
 * `profile` is the attempt's retained profile (`retainedWhiteboardProfile`), so the
 * subject, the model and the mode are already checked by the caller.
 */
export function whiteboardProfileCoverage(input: {
  profile: string | null | undefined;
  book: KafuoBookStructure | undefined;
  units: readonly ProfileCoverageUnit[];
  essentialUnitIds: readonly (string | number)[] | null | undefined;
}): WhiteboardProfileCoverage {
  if (!whiteboardInstructionFeatures(input.profile)?.teaching || !input.book) return NONE;
  const essential = new Set((input.essentialUnitIds ?? []).map(String));
  const map = new Map(input.book.units.map((unit) => [String(unit.contentUnitId), unit]));
  const labelOnlyIds = new Set<string>();
  const optionalSideNoteIds = new Set<string>();
  // Units another unit of the book map is attached to or paired with.
  const dependedOn = new Set<string>();
  for (const unit of input.book.units) {
    if (unit.attachesToUnitId !== undefined) dependedOn.add(String(unit.attachesToUnitId));
    if (unit.pairedExampleUnitId !== undefined) dependedOn.add(String(unit.pairedExampleUnitId));
  }
  for (const unit of input.units) {
    const id = String(unit.id);
    const placed = map.get(id);
    const text = unit.text ?? '';
    // Only a unit the book map leaves optional can become optional here.
    if (!placed || placed.required || essential.has(id) || !text.trim()) continue;
    if (isExampleReferenceLabel(text)) {
      labelOnlyIds.add(id);
      continue;
    }
    const attachedTo =
      placed.attachesToUnitId === undefined ? undefined : map.get(String(placed.attachesToUnitId));
    // Optional only as a standalone real-life note (review fix CR-04). A doubt about its
    // structure or a printed mark keeps the unit required, as for every other attempt:
    // - the source AND the book map both name it a real-life link, a supporting element;
    // - nothing is paired with it or attached to it, and it is not paired itself;
    // - it is not printed beside a check or an exercise;
    // - its text prints no task and no teaching content (a question, an item number, a
    //   command, a concept summary, a definition, a caution, a study tip, a proof,
    //   notation).
    // A doubt about what a plain sentence means decides nothing (see the top of the file).
    if (
      unit.role === 'REFERENCE' &&
      unit.subtype === 'REAL_WORLD_LINK' &&
      placed.kind === 'REAL_WORLD_LINK' &&
      placed.element === 'supporting' &&
      placed.pairedExampleUnitId === undefined &&
      !dependedOn.has(id) &&
      attachedTo?.element !== 'try_it' &&
      attachedTo?.element !== 'exercise' &&
      !sideNoteSetsTask(text) &&
      !hasTeachingContent(text)
    ) {
      optionalSideNoteIds.add(id);
    }
  }
  return {
    labelOnlyIds,
    optionalSideNoteIds,
    notRequiredIds: new Set([...labelOnlyIds, ...optionalSideNoteIds]),
    explanationKeepsIdeaCredit: true,
  };
}

/** A printed section number («3-2») that names its section and teaches nothing. */
const SECTION_NUMBER_LABEL = /^\s*\p{N}+\s*[-–−]\s*\p{N}+\s*$/u;

/**
 * The units that are cited but never place an episode in book order: on any whiteboard
 * attempt a core-concept unit whose whole text is a printed section number, and under a
 * profile the bare example references. ONE list, applied to every parts map that judges
 * the same plan (`markPlacementOnlyUnits`): the run's, a correction's (from the
 * checkpoint) and Submit's (from the retained units). It is a placement flag only: what
 * the plan must teach is decided separately (`notRequiredIds`, the essential set).
 */
export function placementOnlyUnitIds(input: {
  whiteboard: boolean;
  units: readonly ProfileCoverageUnit[];
  coverage: Pick<WhiteboardProfileCoverage, 'labelOnlyIds'>;
}): string[] {
  const ids = new Set<string>();
  if (input.whiteboard) {
    for (const unit of input.units) {
      if (unit.subtype === 'CORE_CONCEPT' && SECTION_NUMBER_LABEL.test(unit.text ?? '')) {
        ids.add(String(unit.id));
      }
    }
  }
  for (const id of input.coverage.labelOnlyIds) ids.add(id);
  return [...ids];
}

/**
 * The same classification for a stored package, from what its producing attempt retained:
 * the snapshot's own label and the retained units. Used wherever a version's coverage
 * book is rebuilt after generation (Submit, the fact context), so a package made on a
 * profile is judged by the rule it was planned with, and every other package as before.
 */
export function versionProfileCoverage(input: {
  snapshot: GenerationInputSnapshot;
  teachingModel: { key?: string | null; version?: string | null };
  /** The Stage's mode when the caller knows it; else the snapshot's. */
  teachingMode?: string | null;
  book: KafuoBookStructure | undefined;
  units: readonly {
    unitId: string;
    role: string;
    subtype: string | null;
    normalizedText: string;
  }[];
  essentialUnitIds: readonly (string | number)[] | null | undefined;
}): WhiteboardProfileCoverage {
  const stored = input.snapshot as unknown as Record<string, unknown>;
  // From retained data only (second review R2-05): the rule the package was planned with
  // is read the same way in every process and at every later time.
  const profile = retainedWhiteboardProfile(input.snapshot.whiteboardInstructionProfile, {
    teachingModel: input.teachingModel,
    subjectCode: input.snapshot.subjectCode,
    teachingMode:
      input.teachingMode ?? ((stored.resolvedTeachingMode ?? stored.teachingMode) as string | null),
    teachingFlow: input.snapshot.teachingFlow,
  });
  if (!profile) return NONE;
  return whiteboardProfileCoverage({
    profile,
    book: input.book,
    units: input.units.map((unit) => ({
      id: unit.unitId,
      role: unit.role,
      subtype: unit.subtype,
      text: unit.normalizedText,
    })),
    essentialUnitIds: input.essentialUnitIds,
  });
}

/**
 * The placement-only units of a stored package, from the same retained rows and the same
 * rule the run used (`placementOnlyUnitIds`). The mode is the Stage's when the caller
 * knows it, else the snapshot's.
 */
export function versionPlacementOnlyUnitIds(input: {
  snapshot: GenerationInputSnapshot;
  teachingMode?: string | null;
  units: readonly { unitId: string; subtype: string | null; normalizedText: string }[];
  coverage: Pick<WhiteboardProfileCoverage, 'labelOnlyIds'>;
}): string[] {
  const stored = input.snapshot as unknown as Record<string, unknown>;
  const mode = input.teachingMode ?? stored.resolvedTeachingMode ?? stored.teachingMode;
  return placementOnlyUnitIds({
    whiteboard: mode === 'whiteboard',
    units: input.units.map((unit) => ({
      id: unit.unitId,
      subtype: unit.subtype,
      text: unit.normalizedText,
    })),
    coverage: input.coverage,
  });
}
