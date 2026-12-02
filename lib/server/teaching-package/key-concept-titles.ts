/**
 * Experiment C5.17 (owner, 2 Dec 2026; spec "Preserve Textbook Key Concept Identity"):
 * every textbook key-concept box keeps its official title, exactly as the book prints it.
 *
 * Root cause (lesson 214, stage `stage-q2rLD7OB5bm6`):
 * - The planner sees a key-concept unit headed only by its box label («مفهوم أساسي») and
 *   names the slide itself («صيغتا الميل والمقطع والميل ونقطة»; «… الأفقية والرأسية» for
 *   «… الأفقية أو الرأسية»). The slide writer copies the outline title onto the canvas.
 * - Extraction can split a box: when the box title sits on the label's line, the OCR reads
 *   it first and the unit starts at the label, so the title lands alone in the unit before
 *   (unit 6825: «أضف إلى / طوبتك / معادلة المستقيم غير الرأسي»).
 *
 * The fix, deterministic and with no model call:
 * 1. `keyConceptTitles` reads each key-concept unit's official title from the book text:
 *    the first title line after the box label (the «أضف إلى مطويتك» sticker skipped), else
 *    the one title line of the unit just before it (a split box). No title, no change: a
 *    title is never invented.
 * 2. `withKeyConceptTitles` gives the first teaching slide of each key concept the heading
 *    «<label>: <title>» as its title, with a writer and narration note; a later slide of
 *    the same key concept gets a short continuation note, never the full heading again.
 * 3. `guardKeyConceptHeading` writes the heading back onto the canvas when the slide
 *    writer changed it (run and regeneration alike), before the narration is written.
 * 4. `keyConceptTitleNotSaid` marks a narration that never names the key concept, as an
 *    advisory note (no retry, never a block).
 */
import type { SceneOutline } from '@/lib/types/generation';

/** The box labels a textbook key concept is printed under. */
const KEY_CONCEPT_LABELS: readonly string[] = ['مفهوم أساسي', 'مفهوم أساس', 'المفهوم الأساسي'];

/** The «أضف إلى مطويتك» sticker and its OCR forms: never part of a title. */
const STICKER_LINE = /^(?:أضف\s+(?:إلى|الى)|(?:إلى\s+)?م?[طظ]و[يب]?تك|مطوبتك|مطويتك|طوبتك)$/u;

/** The scene issue a narration that never names its key concept gets (advisory). */
export const KEY_CONCEPT_TITLE_NOT_SAID = 'KEY_CONCEPT_TITLE_NOT_SAID';

/** The marker of the notes this module adds to an outline description. */
const NOTE_MARKER = 'KEY CONCEPT';

export interface KeyConceptTitle {
  /** The box label as the book prints it («مفهوم أساسي»). */
  label: string;
  /** The official title, exactly as the book prints it. */
  title: string;
  /** «<label>: <title>»: the slide heading. */
  heading: string;
}

export interface KeyConceptUnit {
  contentUnitId: string;
  element: string | null | undefined;
}

const normalizeSpaces = (line: string) => line.replace(/\s+/g, ' ').trim();

function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(normalizeSpaces)
    .filter((line) => line.length > 0);
}

function labelOf(line: string): string | undefined {
  return KEY_CONCEPT_LABELS.find((label) => line === label);
}

/** A line that reads as a box title: short, no formula, no sentence. */
function isTitleLine(line: string): boolean {
  if (labelOf(line) || STICKER_LINE.test(line)) return false;
  if (line.length < 3 || line.length > 70) return false;
  if (line.split(' ').length > 9) return false;
  if (/[=\\$<>{}]|\brightarrow\b/u.test(line)) return false;
  if (/[.،؛:؟?!]$/u.test(line)) return false;
  if (/(?:^|\s)(?:هي|هو|حيث|إذا|فإن)(?:\s|$)/u.test(line)) return false;
  return true;
}

/**
 * Each key-concept unit's official title, by unit id. `units` are the book's units in book
 * order; `texts` their approved text by unit id. A unit with no box label at its head, or
 * with no title the book prints, is left out (nothing is invented).
 */
export function keyConceptTitles(
  units: readonly KeyConceptUnit[],
  texts: ReadonlyMap<string, string>,
): Map<string, KeyConceptTitle> {
  const titles = new Map<string, KeyConceptTitle>();
  units.forEach((unit, index) => {
    if (unit.element !== 'key_concept') return;
    const id = String(unit.contentUnitId);
    const lines = linesOf(texts.get(id) ?? '');
    const label = lines[0] ? labelOf(lines[0]) : undefined;
    if (!label) return;
    const rest = lines.slice(1).filter((line) => !STICKER_LINE.test(line));
    let title = rest[0] && isTitleLine(rest[0]) ? rest[0] : undefined;
    // A split box: the title alone (with the sticker) in the unit just before.
    if (!title && index > 0) {
      const before = linesOf(texts.get(String(units[index - 1]!.contentUnitId)) ?? '').filter(
        (line) => !STICKER_LINE.test(line) && !labelOf(line),
      );
      if (before.length === 1 && isTitleLine(before[0]!)) title = before[0];
    }
    if (title) titles.set(id, { label, title, heading: `${label}: ${title}` });
  });
  return titles;
}

const isTeachingSlide = (outline: SceneOutline) =>
  outline.type === 'slide' &&
  outline.contentRole !== 'summary' &&
  outline.slideType !== 'end' &&
  outline.slideType !== 'cover';

const cites = (outline: SceneOutline, id: string) =>
  (outline.sourceContentUnitIds ?? []).some((cited) => String(cited) === id);

export function keyConceptFirstNote(concept: KeyConceptTitle): string {
  return `${NOTE_MARKER}: this slide introduces the textbook key concept «${concept.title}». Its title on the slide is exactly «${concept.heading}», word for word, as the slide's heading; present the concept's definitions and formulas under it as one key-concept box with the slide's normal design, each definition in the book's words. In the narration, name it once as a key concept in the book's words («${concept.heading}») before teaching its content, then explain what it means.`;
}

export function keyConceptContinuationNote(concept: KeyConceptTitle): string {
  return `${NOTE_MARKER} (continued): this slide continues the key concept «${concept.title}» introduced earlier; keep its definitions in the book's words and refer to it by name where it helps, without repeating its full heading.`;
}

/**
 * The outlines with each key concept's heading on its first teaching slide (title and a
 * note) and a continuation note on its later teaching slides. Idempotent; never mutates.
 */
export function withKeyConceptTitles(
  outlines: readonly SceneOutline[],
  titles: ReadonlyMap<string, KeyConceptTitle>,
): SceneOutline[] {
  if (titles.size === 0) return [...outlines];
  const result = outlines.map((outline) => ({ ...outline }));
  for (const [id, concept] of titles) {
    let introduced = false;
    for (const outline of result) {
      if (!isTeachingSlide(outline) || !cites(outline, id)) continue;
      const description = outline.description ?? '';
      if (!introduced) {
        introduced = true;
        outline.title = concept.heading;
        const note = keyConceptFirstNote(concept);
        if (!description.includes(note)) {
          outline.description = description ? `${description}\n\n${note}` : note;
        }
      } else if (outline.title !== concept.heading) {
        const note = keyConceptContinuationNote(concept);
        if (!description.includes(note)) {
          outline.description = description ? `${description}\n\n${note}` : note;
        }
      }
    }
  }
  return result;
}

/** The key-concept heading an outline carries as its title, if any. */
export function keyConceptHeadingOf(outline: Pick<SceneOutline, 'title'>): string | undefined {
  const title = normalizeSpaces(outline.title ?? '');
  return KEY_CONCEPT_LABELS.some((label) => title.startsWith(`${label}: `)) ? title : undefined;
}

export interface HeadingElement {
  id?: string;
  type?: string;
  content?: unknown;
  top?: number;
  left?: number;
}

const plain = (html: unknown) =>
  typeof html === 'string'
    ? normalizeSpaces(
        html
          .replace(/<[^>]*>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/&amp;/g, '&'),
      )
    : '';

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The element's HTML with its visible text replaced, its outer tags kept. */
function withText(html: string, text: string): string {
  const match = /^(\s*(?:<[^/][^>]*>\s*)*)([\s\S]*?)((?:\s*<\/[^>]+>\s*)*)$/.exec(html);
  if (!match) return `<p>${escapeHtml(text)}</p>`;
  return `${match[1]}${escapeHtml(text)}${match[3]}`;
}

/**
 * The canvas with the key-concept heading on it: unchanged when a text element already
 * reads it exactly; otherwise the slide's title element (the text element equal to the
 * outline's planned title, else the topmost text element) is rewritten to it.
 */
export function guardKeyConceptHeading<E extends HeadingElement>(
  elements: readonly E[],
  heading: string,
): { elements: E[]; written: boolean } {
  const texts = elements.filter((element) => element.type === 'text');
  if (texts.some((element) => plain(element.content) === heading)) {
    return { elements: [...elements], written: false };
  }
  if (texts.length === 0) return { elements: [...elements], written: false };
  const top = texts.reduce((chosen, element) =>
    (element.top ?? Infinity) < (chosen.top ?? Infinity) ? element : chosen,
  );
  return {
    elements: elements.map((element) =>
      element === top
        ? { ...element, content: withText(String(element.content ?? ''), heading) }
        : element,
    ),
    written: true,
  };
}

const normalizeArabic = (text: string) =>
  normalizeSpaces(
    text
      .replace(/[\u064B-\u0652\u0670]/g, '')
      .replace(/[إأآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[«»"'،.:؛]/g, ' '),
  );

/** Whether a narration never names the key concept its slide introduces. */
export function keyConceptTitleNotSaid(speech: readonly string[], heading: string): boolean {
  const separator = heading.indexOf(': ');
  const title = separator >= 0 ? heading.slice(separator + 2) : heading;
  const spoken = normalizeArabic(speech.join(' '));
  return !spoken.includes(normalizeArabic(title));
}

export function keyConceptTitleNotSaidIssue(heading: string): { code: string; message: string } {
  return {
    code: KEY_CONCEPT_TITLE_NOT_SAID,
    message: `The narration never names the key concept «${heading}» (advisory note, never a block).`,
  };
}
