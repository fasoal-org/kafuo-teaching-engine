/**
 * Experiment C5.11 (owner, 2 Dec 2026; fix prompt `definition-verbatim-guard-fix-prompt`):
 * a formal definition stays word for word on its slide, guaranteed by code.
 *
 * C5 math 214 slide 2: the plan's key point held the book's sentence «صيغة الميل ونقطة
 * لمعادلة المستقيم هي … حيث (x₁, y₁) إحداثيًا أي نقطة على المستقيم، m ميل المستقيم.»
 * and the slide writer split it into a heading, the formula and the gloss «إحداثيا نقطة
 * على المستقيم، و m ميله» — «لمعادلة المستقيم هي … حيث … أي» gone. Nothing checked the
 * slide against the book. No prompt text changes here (owner rule, 1 Dec 2026): this is a
 * check after the slide is written, and a repair by code with no model call.
 *
 * 1. Which sentences: for each key-concept unit, on the FIRST teaching slide citing it
 *    (the rule `bookPartPlacementWarnings` uses), the key points of that slide's outline
 *    that appear word for word in the unit's own text and carry a definition cue. A
 *    bold label before the sentence («**صيغة الميل والمقطع:** …») is not part of it.
 * 2. Present: the sentence's normalised tokens appear, in order, in the slide's visible
 *    text (text and LaTeX elements, canvas order). Forgiving in form (diacritics,
 *    hamza forms, digits, punctuation, LaTeX and Unicode subscripts, − vs -), strict in
 *    words: a missing «أي» or «هي» is not present.
 * 3. Repair: the text element that is a SHORTENED form of the sentence (most of its own
 *    words belong to the sentence) gets the book sentence, keeping its id and style. The
 *    box grows, what is below it moves down, and the font shrinks (never below the
 *    slide's smallest body font) when the slide would overflow. Nothing else changes.
 *    No such element, or no room → the sentence is reported unresolved.
 */
import { teaches } from '@/lib/server/teaching-package/book-coverage';
import type { SceneOutline } from '@/lib/types/generation';

/** The definition cues of a book sentence (normalised forms). */
const DEFINITION_CUES = [
  'هي',
  'هو',
  'حيث',
  'يسمي',
  'تسمي',
  'نسمي',
  'تعرف',
  'يعرف',
  'يعني',
] as const;

/** The canvas: 1000 × 562.5 (viewport ratio 0.5625), 50 px margins. */
const CANVAS_BOTTOM = 562.5 - 50;
/** The slide prompt's text height table: 10 px padding each side, line-height 1.5. */
const textHeight = (fontSize: number, lines: number) => 22 + 1.5 * fontSize * lines;
/**
 * Characters per line of a text box: the slide prompt's own rule, (width − 20) / font
 * size. It is conservative (one character per em; the writer's own boxes often fit more),
 * so a repaired box may be taller than it needs, never too short: a box too short would
 * let the written definition spill out of it in front of the learner.
 */
const charsPerLine = (width: number, fontSize: number) =>
  Math.max(1, Math.floor((width - 20) / fontSize));
/** The smallest body font a repair may shrink to, when the slide shows none smaller. */
const MIN_BODY_FONT = 16;

const SUBSCRIPT_DIGITS: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
};
const TO_SUBSCRIPT: Record<string, string> = Object.fromEntries(
  Object.entries(SUBSCRIPT_DIGITS).map(([sub, digit]) => [digit, sub]),
);

/**
 * The comparable tokens of a text: forgiving in form, strict in words. HTML tags go,
 * LaTeX becomes plain symbols (`y_1`, `y_{1}`, `y₁` → `y1`; `\left(` → `(`; `\quad`,
 * `\,` → nothing), Arabic diacritics and tatweel go, أ/إ/آ → ا, ى → ي, ة → ه, Arabic
 * digits → Latin, − → -, punctuation (، , . : ؛ ؟ ! « » " ') goes, and math symbols
 * (= + - × ÷ / ( ) [ ]) stand as their own tokens, so «y = mx + b» equals «y=mx+b».
 */
export function definitionTokens(text: string): string[] {
  const plain = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\*\*/g, ' ')
    // LaTeX → plain symbols.
    .replace(/\\(?:left|right|displaystyle|mathrm|text|mathit|operatorname)\b/g, '')
    .replace(/\\(?:qquad|quad)\b/g, ' ')
    .replace(/\\[,;:! ]/g, '')
    .replace(/\\(?:cdot|times)\b/g, '×')
    .replace(/\\div\b/g, '÷')
    .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
    .replace(/_\{([^{}]*)\}/g, '$1')
    .replace(/_(\w)/g, '$1')
    .replace(/[₀-₉]/g, (digit) => SUBSCRIPT_DIGITS[digit] ?? digit)
    .replace(/[{}\\]/g, ' ')
    // Arabic form.
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[−–—]/g, '-')
    // Punctuation goes; math symbols stand alone.
    .replace(/[،,.:؛;؟?!«»"'“”‘’]/g, ' ')
    .replace(/([=+\-×÷/()[\]<>])/g, ' $1 ');
  return plain
    .split(/\s+/u)
    .map((token) => token.toLowerCase())
    .filter(Boolean);
}

/** Whether `needle` occurs in `haystack` as one contiguous run of tokens. */
function containsRun(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Whether every token of `needle` appears in `haystack`, in order, within one short span:
 * the sentence may be split over a heading, a formula and a gloss (gaps allowed), but its
 * words may not be gathered from all over the slide (a second definition on the same
 * slide shares «لمعادلة المستقيم هي … حيث»). The span holds at most twice the sentence's
 * tokens plus 12.
 */
function inOrder(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0) return false;
  const limit = needle.length * 2 + 12;
  for (let start = 0; start < haystack.length; start += 1) {
    if (haystack[start] !== needle[0]) continue;
    let at = 1;
    let end = start;
    for (let index = start + 1; index < haystack.length && at < needle.length; index += 1) {
      if (index - start + 1 > limit) break;
      if (haystack[index] === needle[at]) {
        at += 1;
        end = index;
      }
    }
    if (at === needle.length && end - start + 1 <= limit) return true;
  }
  return false;
}

/** The key point without a leading bold label («**صيغة الميل والمقطع:** …»). */
function withoutLabel(point: string): string {
  return point.replace(/^\s*\*\*[^*]{1,80}\*\*\s*[:：]?\s*/u, '').trim();
}

/**
 * The definition sentences an outline's slide must show word for word: only on the first
 * teaching slide citing a key-concept unit; only key points found word for word in that
 * unit's text and carrying a definition cue. Never an invented sentence.
 */
export function guardedDefinitionSentences(
  outline: SceneOutline,
  outlines: readonly SceneOutline[],
  /** Key-concept unit id → the unit's approved text. */
  keyConcepts: ReadonlyMap<string, string>,
): string[] {
  if (outline.type !== 'slide' || !teaches(outline)) return [];
  const sentences: string[] = [];
  const definitionsOf = (candidate: SceneOutline, unitTokens: readonly string[]) =>
    (candidate.keyPoints ?? []).map(withoutLabel).filter((sentence) => {
      const tokens = definitionTokens(sentence);
      return (
        tokens.length >= 4 &&
        DEFINITION_CUES.some((cue) => tokens.includes(cue)) &&
        containsRun(unitTokens, tokens)
      );
    });
  for (const id of (outline.sourceContentUnitIds ?? []).map(String)) {
    const unitText = keyConcepts.get(id);
    if (unitText === undefined) continue;
    const unitTokens = definitionTokens(unitText);
    // The teaching slides citing the unit, in plan order. A definition sentence is guarded
    // on the FIRST of them whose key points carry it: the first slide citing the unit
    // (`bookPartPlacementWarnings`' rule) when it holds them all, and also a later slide
    // when the plan split one unit's definitions over two slides (C5.3: slope-intercept
    // on slide 3, point-slope on slide 4, both unit 6826).
    const citing = outlines.filter(
      (candidate) =>
        teaches(candidate) &&
        (candidate.sourceContentUnitIds ?? []).some((cited) => String(cited) === id),
    );
    const at = citing.findIndex((candidate) => candidate.id === outline.id);
    if (at < 0) continue;
    const earlier = new Set(
      citing.slice(0, at).flatMap((candidate) => definitionsOf(candidate, unitTokens)),
    );
    for (const sentence of definitionsOf(outline, unitTokens)) {
      if (!earlier.has(sentence) && !sentences.includes(sentence)) sentences.push(sentence);
    }
  }
  return sentences;
}

/** The canvas element fields this guard reads and writes. */
export interface GuardedElement {
  id: string;
  type: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  content?: string;
  latex?: string;
  [key: string]: unknown;
}

const visibleTokens = (elements: readonly GuardedElement[]): string[] =>
  elements
    .filter((element) => element.type === 'text' || element.type === 'latex')
    .flatMap((element) => definitionTokens(String(element.content ?? element.latex ?? '')));

/** Whether the sentence's words appear, in order, in the slide's visible text. */
export function definitionPresent(sentence: string, elements: readonly GuardedElement[]): boolean {
  return inOrder(visibleTokens(elements), definitionTokens(sentence));
}

const fontSizeOf = (html: string): number | null => {
  const match = /font-size\s*:\s*(\d+(?:\.\d+)?)px/i.exec(html);
  return match ? Number(match[1]) : null;
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The sentence as slide text: `y_1` / `y_{1}` → `y₁`, the rest as the book prints it. */
function displayText(sentence: string): string {
  return sentence
    .replace(/_\{(\d+)\}/g, (_, digits: string) =>
      [...digits].map((digit) => TO_SUBSCRIPT[digit] ?? digit).join(''),
    )
    .replace(/_(\d)/g, (_, digit: string) => TO_SUBSCRIPT[digit] ?? digit);
}

/** The element's HTML with its text replaced, its first paragraph's style kept. */
function rewrittenHtml(html: string, text: string, fontSize: number | null): string {
  const style = /<p\b([^>]*)>/i.exec(html)?.[1] ?? ' style="text-align:right;"';
  const sized =
    fontSize === null
      ? style
      : /font-size\s*:/i.test(style)
        ? style.replace(/font-size\s*:\s*\d+(?:\.\d+)?px/i, `font-size:${fontSize}px`)
        : style.replace(/style="/i, `style="font-size:${fontSize}px; `);
  return `<p${sized}>${escapeHtml(text)}</p>`;
}

export interface DefinitionGuardResult<E extends GuardedElement = GuardedElement> {
  elements: E[];
  /** Sentences written in by code (each a book sentence, word for word). */
  written: string[];
  /** Sentences still not present: the scene is marked for review. */
  unresolved: string[];
}

/** One repair: the sentence written into the element that is its shortened form. */
function repairOne<E extends GuardedElement>(sentence: string, elements: readonly E[]): E[] | null {
  const sentenceTokens = definitionTokens(sentence);
  const bag = new Map<string, number>();
  for (const token of sentenceTokens) bag.set(token, (bag.get(token) ?? 0) + 1);
  // The element that is a shortened form of the sentence: most of its own words belong
  // to the sentence (never an unrelated box), and it shares the most words with it.
  let best: { index: number; shared: number } | null = null;
  elements.forEach((element, index) => {
    if (element.type !== 'text') return;
    // A heading is a label, never the place for a definition sentence: a 24 px+ font, or
    // a text wholly in bold.
    const html = String(element.content ?? '');
    const size = fontSizeOf(html);
    if (size !== null && size >= 24) return;
    if (/^\s*<p\b[^>]*>\s*<(?:strong|b)\b[^>]*>[\s\S]*<\/(?:strong|b)>\s*<\/p>\s*$/i.test(html)) {
      return;
    }
    const tokens = definitionTokens(html);
    if (tokens.length === 0) return;
    const left = new Map(bag);
    let shared = 0;
    for (const token of tokens) {
      const count = left.get(token) ?? 0;
      if (count > 0) {
        shared += 1;
        left.set(token, count - 1);
      }
    }
    if (shared < 2 || shared / tokens.length < 0.7) return;
    if (!best || shared > best.shared) best = { index, shared };
  });
  if (!best) return null;
  const target = elements[(best as { index: number }).index]!;
  const html = String(target.content ?? '');
  const text = displayText(sentence);
  const width = target.width ?? 0;
  const top = target.top ?? 0;
  const height = target.height ?? 0;
  if (width <= 20) return null;
  const slideFonts = elements
    .filter((element) => element.type === 'text')
    .map((element) => fontSizeOf(String(element.content ?? '')))
    .filter((size): size is number => size !== null);
  const startFont = fontSizeOf(html) ?? 18;
  const floor = Math.min(startFont, Math.max(MIN_BODY_FONT, Math.min(...slideFonts, startFont)));
  const oldBottom = top + height;
  const overlaps = (element: GuardedElement) => {
    const a0 = element.left ?? 0;
    const a1 = a0 + (element.width ?? 0);
    const b0 = target.left ?? 0;
    const b1 = b0 + width;
    return a0 < b1 && b0 < a1;
  };
  for (let fontSize = startFont; fontSize >= floor; fontSize -= 2) {
    const lines = Math.ceil(text.length / charsPerLine(width, fontSize));
    const needed = Math.max(height, textHeight(fontSize, lines));
    const delta = needed - height;
    // What moves: every element of the same column (it overlaps the target horizontally)
    // starting at or below the old bottom moves down by delta; a box holding the target
    // (above and around it, overlapping) grows by delta. The other column never moves.
    const next = elements.map((element) => {
      if (element === target) {
        return {
          ...element,
          height: needed,
          content: rewrittenHtml(html, text, fontSize === startFont ? null : fontSize),
        };
      }
      if (delta === 0) return element;
      const eTop = element.top ?? 0;
      const eBottom = eTop + (element.height ?? 0);
      if (eTop >= oldBottom - 0.5 && overlaps(element)) return { ...element, top: eTop + delta };
      if (eTop <= top && eBottom >= oldBottom - 0.5 && overlaps(element)) {
        return { ...element, height: (element.height ?? 0) + delta };
      }
      return element;
    });
    const lowest = Math.max(
      ...next.map((element) => (element.top ?? 0) + (element.height ?? 0)),
      0,
    );
    if (lowest <= CANVAS_BOTTOM || delta === 0) return next as E[];
  }
  return null;
}

/**
 * The slide's elements with every guarded definition sentence present: each missing one
 * written in by code (no model call), then checked again. Never a deleted element, never
 * another element's text changed; an element below the rewritten one only moves down.
 */
export function guardDefinitions<E extends GuardedElement>(
  elements: readonly E[],
  sentences: readonly string[],
): DefinitionGuardResult<E> {
  let current = [...elements];
  const written: string[] = [];
  const unresolved: string[] = [];
  for (const sentence of sentences) {
    if (definitionPresent(sentence, current)) continue;
    const repaired = repairOne(sentence, current);
    if (repaired && definitionPresent(sentence, repaired)) {
      current = repaired;
      written.push(sentence);
    } else {
      unresolved.push(sentence);
    }
  }
  return { elements: current, written, unresolved };
}

/** The scene issue of a definition the code could not write in (the existing issue path). */
export const DEFINITION_NOT_VERBATIM = 'DEFINITION_NOT_VERBATIM';
export const WHITEBOARD_PREDECESSOR_CHANGED = 'WHITEBOARD_PREDECESSOR_CHANGED';

/**
 * Owner decision (2 Dec 2026): a definition the code could not write in is a NOTE for the
 * reviewer, never a block. It is shown with the slide (its thumbnail, the agent's review
 * flags, the "slides need review" count) but never refuses Submit or Approve, never becomes
 * a G1 finding the AI reviewer regenerates, and never keeps a fix "still wrong". The slide
 * ships with the shortened definition, recorded.
 */
const ADVISORY_SCENE_ISSUE_CODES: ReadonlySet<string> = new Set([
  DEFINITION_NOT_VERBATIM,
  'WHITEBOARD_DIALECT_NOTE',
  'WHITEBOARD_TOPIC_REVIEW',
  // Experiment C5.17 (owner, 2 Dec 2026): a narration that never names its key concept
  // (`key-concept-titles.ts`) is a note too.
  'KEY_CONCEPT_TITLE_NOT_SAID',
  // GTP Fix Plan V1.1 D2: `INTENT_DROPPED` (a re-written g5.v16 narration that no longer
  // voices the slide's tagged question or thread, `intent-preservation.ts`) is no longer a
  // note: it blocks the validated state (Submit / Approve, a G1 for the fix loop). Only a
  // g5.v16 run ever writes it. The plan's intent diagnostics stay run warnings.
  // D2-review B2 (lead ruling): the note a regeneration leaves once the slide had its one
  // regeneration (`INTENT_DROPPED_AFTER_FIX`) blocks nothing; it is an accepted-warnings gate
  // warning (`teaching-intent-warnings.ts`).
  'INTENT_DROPPED_AFTER_FIX',
  // GTP Fix Plan V1.1 E-review minor: what the E3 step did to a g5.v16 scene's anchors
  // (placed / dropped counts, `development-visual-actions.ts`) is a note only.
  'AUTHORED_CUES_PLACED',
  // GTP Fix Plan V1.1 F4-review M1: an optional recheck that could never play, removed alone
  // (`ACTIVITY_RECHECK_DROPPED`, `activity-generation-gate.ts`), is a note only.
  'ACTIVITY_RECHECK_DROPPED',
  // WR05: the affected native episode passed its technical screen. The
  // review needs the updated board context, rather than a new Writer run.
  WHITEBOARD_PREDECESSOR_CHANGED,
]);

/** Whether a scene issue is a note only (it never blocks or triggers a regeneration). */
export function isAdvisorySceneIssue(issue: { code: string }): boolean {
  return ADVISORY_SCENE_ISSUE_CODES.has(issue.code);
}

export function definitionNotVerbatimIssue(unresolved: readonly string[]): {
  code: typeof DEFINITION_NOT_VERBATIM;
  message: string;
} {
  return {
    code: DEFINITION_NOT_VERBATIM,
    message: `التعريف ليس بنص الكتاب على الشريحة، ولم يمكن كتابته آليًا (${unresolved.length}): ${unresolved
      .map((sentence) => `«${sentence.slice(0, 80)}${sentence.length > 80 ? '…' : ''}»`)
      .join('، ')}`,
  };
}
