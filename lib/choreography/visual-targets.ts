/**
 * GTP DG4-WP3 (FR-WB03/04/05): the one rule for an action's subpart `target`, shared by
 * the server validator (`action-validation.ts`) and the playback overlay, so the two can
 * never disagree on what a target means.
 *
 * - **Text target** `{kind:'text', text, occurrence?}`: the `occurrence`-th (1-based)
 *   appearance of `text` in the element's *visible text*. Visible text = the element's HTML
 *   with tags removed (no replacement: the DOM's `textContent` inserts nothing at tag
 *   boundaries either), entities decoded, whitespace runs collapsed to one space, ends
 *   trimmed. Text targets apply to `text` and `shape` elements only (KaTeX output is not
 *   the LaTeX source, so LaTeX subparts use a region).
 * - **Region target** `{kind:'region', x, y, width, height}`: fractions 0–1 of the
 *   element's own box. Any element except `line`.
 *
 * A target that does not resolve is never moved to another element or another match:
 * the consumer falls back to the whole element (today's behaviour) and the validator
 * reports it (WP3-T4).
 *
 * Pure: no DOM, no Node APIs.
 */
import type { ActionTarget } from '@openmaic/dsl';

export type TargetProblem =
  | 'TARGET_MALFORMED'
  | 'TARGET_UNSUPPORTED_ELEMENT'
  | 'TARGET_TEXT_NOT_FOUND'
  | 'TARGET_REGION_OUT_OF_BOUNDS';

/** Max characters of a text target (a term or an expression part, not a passage). */
export const MAX_TARGET_TEXT = 200;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) return safeCodePoint(parseInt(lower.slice(2), 16), match);
    if (lower.startsWith('#')) return safeCodePoint(parseInt(lower.slice(1), 10), match);
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function safeCodePoint(value: number, fallback: string): string {
  try {
    return Number.isFinite(value) ? String.fromCodePoint(value) : fallback;
  } catch {
    return fallback;
  }
}

/** A whitespace character as the collapse rule sees it (includes NBSP). */
function isSpace(char: string): boolean {
  return /\s/.test(char);
}

/**
 * Normalize raw text segments (DOM text nodes, or one decoded string) into the visible
 * text, keeping for every normalized character the segment and offset it came from.
 */
export function mapNormalizedText(segments: readonly string[]): {
  text: string;
  positions: Array<{ segment: number; offset: number }>;
} {
  let text = '';
  const positions: Array<{ segment: number; offset: number }> = [];
  let pendingSpace: { segment: number; offset: number } | null = null;
  segments.forEach((segment, segmentIndex) => {
    for (let offset = 0; offset < segment.length; offset++) {
      const char = segment[offset]!;
      if (isSpace(char)) {
        if (text.length > 0 && !pendingSpace) pendingSpace = { segment: segmentIndex, offset };
        continue;
      }
      if (pendingSpace) {
        text += ' ';
        positions.push(pendingSpace);
        pendingSpace = null;
      }
      text += char;
      positions.push({ segment: segmentIndex, offset });
    }
  });
  return { text, positions };
}

/** The visible text of an element's HTML string (the rule above). */
export function visibleTextOf(html: string): string {
  return mapNormalizedText([decodeEntities(html.replace(/<[^>]*>/g, ''))]).text;
}

interface ElementLike {
  type?: unknown;
  content?: unknown;
  text?: unknown;
}

/** The visible text a text target is matched against, or `null` for other element kinds. */
export function targetableTextOf(element: ElementLike): string | null {
  if (element.type === 'text' && typeof element.content === 'string') {
    return visibleTextOf(element.content);
  }
  if (element.type === 'shape') {
    const text = element.text as { content?: unknown } | undefined;
    return typeof text?.content === 'string' ? visibleTextOf(text.content) : '';
  }
  return null;
}

/** `[start, end)` of the target's occurrence in `text`, or `null`. */
export function findTextTarget(
  text: string,
  target: { text: string; occurrence?: number },
): { start: number; end: number } | null {
  const needle = mapNormalizedText([target.text]).text;
  if (!needle) return null;
  const occurrence = target.occurrence ?? 1;
  let from = 0;
  for (let seen = 1; ; seen++) {
    const at = text.indexOf(needle, from);
    if (at < 0) return null;
    if (seen === occurrence) return { start: at, end: at + needle.length };
    from = at + 1;
  }
}

function isFraction(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Structural check of a target value (no element needed). */
export function isWellFormedTarget(value: unknown): value is ActionTarget {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const target = value as Record<string, unknown>;
  if (target.kind === 'text') {
    if (typeof target.text !== 'string') return false;
    const text = target.text.trim();
    if (!text || text.length > MAX_TARGET_TEXT) return false;
    if (target.occurrence === undefined) return true;
    return Number.isInteger(target.occurrence) && (target.occurrence as number) >= 1;
  }
  if (target.kind === 'region') {
    return (
      isFraction(target.x) &&
      isFraction(target.y) &&
      isFraction(target.width) &&
      isFraction(target.height) &&
      (target.width as number) > 0 &&
      (target.height as number) > 0
    );
  }
  return false;
}

/** Why a target does not resolve inside its element, or `null` when it does. */
export function targetProblem(target: unknown, element: ElementLike): TargetProblem | null {
  if (!isWellFormedTarget(target)) return 'TARGET_MALFORMED';
  if (target.kind === 'region') {
    if (element.type === 'line') return 'TARGET_UNSUPPORTED_ELEMENT';
    // A tiny epsilon absorbs float sums such as 0.1 + 0.2.
    if (target.x + target.width > 1 + 1e-9 || target.y + target.height > 1 + 1e-9) {
      return 'TARGET_REGION_OUT_OF_BOUNDS';
    }
    return null;
  }
  const text = targetableTextOf(element);
  if (text === null) return 'TARGET_UNSUPPORTED_ELEMENT';
  return findTextTarget(text, target) ? null : 'TARGET_TEXT_NOT_FOUND';
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The sub-box of `box` a region target names (same units as `box`). */
export function regionBox(
  box: Box,
  region: { x: number; y: number; width: number; height: number },
): Box {
  return {
    left: box.left + region.x * box.width,
    top: box.top + region.y * box.height,
    width: region.width * box.width,
    height: region.height * box.height,
  };
}
