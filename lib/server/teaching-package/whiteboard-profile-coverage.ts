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
 */
import { whiteboardInstructionFeatures } from '@openmaic/generation';

import type { GenerationInputSnapshot, KafuoBookStructure } from '@/lib/types/teaching-package';

import { effectiveWhiteboardProfile } from './whiteboard-instruction-profile';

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
const TASK_VERB = new RegExp(
  '(?:^|[^\\u0621-\\u064A])(?:و|ف)?(?:' + SIDE_NOTE_TASK_VERBS.join('|') + ')' + WORD_END,
  'u',
);
const OPENING_TASK_VERB = new RegExp(
  '(?:^|[\\n.!؟?:؛])\\s*(?:' + SIDE_NOTE_OPENING_TASK_VERBS.join('|') + ')' + WORD_END,
  'u',
);

export function hasTaskMarker(text: string): boolean {
  const plain = bare(text);
  return (
    QUESTION_MARK.test(text) ||
    NUMBERED_ITEM.test(text) ||
    TASK_VERB.test(plain) ||
    OPENING_TASK_VERB.test(plain)
  );
}

export function isExampleReferenceLabel(text: string): boolean {
  return EXAMPLE_REFERENCE.test(bare(text));
}

/**
 * `profile` is the attempt's effective profile (`effectiveWhiteboardProfile`), so the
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
    if (
      unit.role === 'REFERENCE' &&
      unit.subtype === 'REAL_WORLD_LINK' &&
      !hasTaskMarker(text) &&
      attachedTo?.element !== 'try_it' &&
      attachedTo?.element !== 'exercise'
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
  const profile = effectiveWhiteboardProfile(input.snapshot.whiteboardInstructionProfile, {
    teachingModel: input.teachingModel,
    subjectCode: input.snapshot.subjectCode,
    teachingMode:
      input.teachingMode ?? ((stored.resolvedTeachingMode ?? stored.teachingMode) as string | null),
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
