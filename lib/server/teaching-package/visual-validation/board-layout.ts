/**
 * DG4-WP1 V7 layout geometry (GTP; DG4 TE-J prep §1.2.5, G-4, G-5, D4-8).
 *
 * - **Overlap:** text, latex and table boxes through `findLayoutOverlaps` (the slide
 *   check, ≥ 100 px²). A text box uses its EFFECTIVE height
 *   `min(height, lines × fontSize × 1.4 + 8)`, `lines = ceil(chars × fontSize × 0.55 / width)`,
 *   because the guard's 400×100 default and the snippet's 80 px line gap would otherwise
 *   make every normal stack overlap (G-5). Latex and tables use the declared box. Missing
 *   sizes take the guard defaults (text 400×100, latex 400×80, text font 18).
 * - **Minimum size:** latex `height < 32` or `width < 48`; text font below 16; a table row
 *   below 36 px.
 * - **Contrast** (WCAG, against the board's `#ffffff`): text < 24 px and latex ≥ 4.5; text
 *   ≥ 24 px ≥ 3; lines and shapes ≥ 3. Only EXPLICIT colours are checked (run log R-206:
 *   the DSL's implicit shape fill `#5b9bd5` is 2.95:1 and would flag every default shape).
 * - **Direction:** a `wb_draw_text` holding Arabic letters and a Latin equation fragment
 *   (`[A-Za-z]\s*=` or `=\s*[A-Za-z]`): bidi reorders it; it belongs in `wb_draw_latex`.
 *
 * Pure; codes and drawing ids only.
 */
import { effectiveTextHeight, LATEX_DEFAULT, TEXT_DEFAULT } from '@openmaic/generation';

import { findLayoutOverlaps, MIN_OVERLAP_AREA_PX } from '../agent-read/layout';
import {
  finding,
  isLatex,
  isLine,
  isShape,
  isTable,
  isText,
  isTransform,
  plainText,
  type BoardFinding,
  type BoardItem,
  type BoardPhase,
} from './types';

/**
 * The board's ONE size estimate (owner, 7 Dec 2026): the g5.v16 guard places lines with
 * these numbers and this screen measures with them (`@openmaic/generation`
 * `board-metrics.ts`; the values are this file's of 7 Dec 2026, unchanged). Re-exported so
 * every reader of this module keeps its import.
 */
export { effectiveTextHeight, LATEX_DEFAULT, TEXT_DEFAULT };
export const BOARD_BACKGROUND = '#ffffff';

/**
 * A VISIBLE overlap on the checked board (owner, 7 Dec 2026; g5.v16 enforce only): two
 * content boxes must share at least this much in BOTH axes, on top of the 100 px² area of
 * the slide check. The area rule alone calls a quarter-pixel contact of two 400-wide lines
 * an overlap. 8 px is the blank band a text box carries on every edge: its rendered height
 * is `lines × fontSize × 1.4 + 8`, so above and below the ink there is
 * `(0.4 × fontSize + 8) / 2` ≥ 7.2 px at the smallest allowed font (16 px), and the board
 * pads a text box by 10 px on each side. Ink meets ink only past the two margins together
 * (≥ 14.4 px), so a contact under 8 px is never visible and 8 px reports early, on the
 * safe side. A formula keeps
 * its declared box (no ink estimate exists for it), so for two formulas 8 px is a
 * tolerance: a quarter of the smallest formula height the screen allows (32 px).
 */
export const MATERIAL_OVERLAP_PX = { x: 8, y: 8 } as const;

const finite = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** The pairs of `boxes` the slide check reports, narrowed to the visible ones on request. */
function overlappingPairs(
  boxes: readonly Record<string, unknown>[],
  material: boolean,
): [string, string][] {
  const pairs = findLayoutOverlaps(boxes, MIN_OVERLAP_AREA_PX).map((pair): [string, string] => [
    pair.a,
    pair.b,
  ]);
  if (!material) return pairs;
  const byId = new Map(boxes.map((box) => [String(box.id ?? ''), box]));
  return pairs.filter(([a, b]) => {
    const first = byId.get(a);
    const second = byId.get(b);
    if (!first || !second) return true;
    const left = (box: Record<string, unknown>) => finite(box.left, 0);
    const top = (box: Record<string, unknown>) => finite(box.top, 0);
    const shared = (from: number, to: number) => Math.max(0, to - from);
    const dx = shared(
      Math.max(left(first), left(second)),
      Math.min(left(first) + finite(first.width, 0), left(second) + finite(second.width, 0)),
    );
    const dy = shared(
      Math.max(top(first), top(second)),
      Math.min(top(first) + finite(first.height, 0), top(second) + finite(second.height, 0)),
    );
    return dx >= MATERIAL_OVERLAP_PX.x && dy >= MATERIAL_OVERLAP_PX.y;
  });
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const digits = match[1]!.length === 3 ? [...match[1]!].map((d) => d + d).join('') : match[1]!;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16));
  return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
}

/** WCAG contrast ratio of `color` against `background`; null for an unreadable colour. */
export function contrastRatio(color: string, background: string = BOARD_BACKGROUND): number | null {
  const a = luminance(color);
  const b = luminance(background);
  if (a === null || b === null) return null;
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The content boxes of a phase in the slide-layout shape `findLayoutOverlaps` reads. */
function layoutBoxes(phase: BoardPhase): Record<string, unknown>[] {
  return phase.items.flatMap((item) => {
    if (isText(item)) {
      const width = finite(item.action.width, TEXT_DEFAULT.width);
      const fontSize = finite(item.action.fontSize, TEXT_DEFAULT.fontSize);
      const height = effectiveTextHeight(
        plainText(item.action.content),
        width,
        finite(item.action.height, TEXT_DEFAULT.height),
        fontSize,
      );
      return [
        { id: item.id, type: 'text', left: item.action.x, top: item.action.y, width, height },
      ];
    }
    if (isLatex(item)) {
      const width = finite(item.action.width, LATEX_DEFAULT.width);
      const height = finite(item.action.height, LATEX_DEFAULT.height);
      return [
        { id: item.id, type: 'latex', left: item.action.x, top: item.action.y, width, height },
      ];
    }
    if (isTable(item)) {
      const { x, y, width, height } = item.action;
      return [{ id: item.id, type: 'table', left: x, top: y, width, height }];
    }
    return [];
  });
}

/** The overlapping pairs (prep F-LAY-01 / F-LAY-05 `pairs`). */
export function overlapPairs(phase: BoardPhase): [string, string][] {
  return overlappingPairs(layoutBoxes(phase), false);
}

/**
 * GTP Fix Plan V1.1 E5/E6 (WB10): the overlapping content boxes among the elements ON the
 * board at one playback cursor (the lecture board after a jump's silent prefix replay), so
 * a drawing erased before the cursor never counts and a moved one counts where it stands.
 * A text element uses its effective height (the font size read from its paragraph, else
 * the default); latex and tables keep their box; lines and shapes are not content (as V7).
 */
export function cursorOverlapPairs(
  elements: readonly Record<string, unknown>[],
  options: { material?: boolean } = {},
): [string, string][] {
  const boxes = elements.map((element) => {
    if (element.type !== 'text') return element;
    const content = typeof element.content === 'string' ? element.content : '';
    const size = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(content)?.[1];
    const width = finite(element.width, TEXT_DEFAULT.width);
    const height = effectiveTextHeight(
      plainText(content),
      width,
      finite(element.height, TEXT_DEFAULT.height),
      size ? Number(size) : TEXT_DEFAULT.fontSize,
    );
    return { ...element, width, height };
  });
  return overlappingPairs(boxes, options.material === true);
}

/**
 * GTP Fix Plan V1.1 WB10 (lead ruling, 6 Dec): the overlap pairs of a phase read on the
 * board as it stands after every operation, as playback builds it: a drawing adds its box,
 * `wb_delete` removes it, a `geometric` `wb_transform` moves it, a text transform rewrites
 * it. Each state is checked with {@link cursorOverlapPairs}; a pair counts only when both
 * drawings are on the board together (an erased line and its replacement never are).
 * Every intermediate state is read, so an overlap seen at any cursor is still found.
 */
export function cursorPhaseOverlapPairs(
  phase: BoardPhase,
  options: { material?: boolean } = {},
): [string, string][] {
  const board = new Map<string, Record<string, unknown>>();
  const found = new Map<string, [string, string]>();
  const targetOf = (item: BoardItem): string | null => {
    const id = (item.action as { elementId?: unknown }).elementId;
    return typeof id === 'string' && id ? id : null;
  };
  for (const item of phase.items) {
    if (item.action.type === 'wb_delete') {
      const target = targetOf(item);
      if (target) board.delete(target);
      continue;
    }
    if (isTransform(item)) {
      const target = targetOf(item);
      const element = target ? board.get(target) : undefined;
      if (!target || !element) continue;
      const action = item.action;
      if (action.kind === 'geometric') {
        board.set(target, {
          ...element,
          left: finite(element.left, 0) + finite(action.dx, 0),
          top: finite(element.top, 0) + finite(action.dy, 0),
        });
      } else if (element.type === 'text' && typeof action.content === 'string') {
        const size = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(String(element.content))?.[1];
        board.set(target, {
          ...element,
          content: `<p style="font-size: ${size ?? TEXT_DEFAULT.fontSize}px;">${action.content}</p>`,
        });
      }
    } else {
      const box = layoutBoxes({ items: [item] })[0];
      if (!box) continue;
      const fontSize = isText(item) ? finite(item.action.fontSize, TEXT_DEFAULT.fontSize) : null;
      board.set(item.id, {
        ...box,
        ...(isText(item)
          ? {
              height: finite(item.action.height, TEXT_DEFAULT.height),
              content: `<p style="font-size: ${fontSize}px;">${String(item.action.content ?? '')}</p>`,
            }
          : {}),
      });
    }
    for (const pair of cursorOverlapPairs([...board.values()], options))
      if (!found.has(pair.join('|'))) found.set(pair.join('|'), pair);
  }
  return [...found.values()];
}

const ARABIC = /[ء-ي]/;
const LATIN_EQUATION = /[A-Za-z]\s*=|=\s*[A-Za-z]/;

/**
 * `options.cursor` (GTP V1.1 WB10, the g5.v16 enforce screen only): overlap on the board as
 * it stands at each cursor ({@link cursorPhaseOverlapPairs}); otherwise the whole-phase
 * check, unchanged for every pinned (warn-only) run. `options.material` (owner, 7 Dec 2026,
 * the same screen only): an overlap counts only when it is visible
 * ({@link MATERIAL_OVERLAP_PX}); absent, the 100 px² area rule as before.
 */
export function layoutFindings(
  phase: BoardPhase,
  options: { cursor?: boolean; material?: boolean } = {},
): BoardFinding[] {
  const small: string[] = [];
  const contrast: string[] = [];
  const direction: string[] = [];
  const lowContrast = (color: string | undefined, minimum: number): boolean => {
    const ratio = color ? contrastRatio(color) : null;
    return ratio !== null && ratio < minimum;
  };

  for (const item of phase.items) {
    if (isText(item)) {
      const fontSize = finite(item.action.fontSize, TEXT_DEFAULT.fontSize);
      const text = plainText(item.action.content);
      if (fontSize < 16) small.push(item.id);
      if (lowContrast(item.action.color, fontSize < 24 ? 4.5 : 3)) contrast.push(item.id);
      if (ARABIC.test(text) && LATIN_EQUATION.test(text)) direction.push(item.id);
    } else if (isLatex(item)) {
      const width = finite(item.action.width, LATEX_DEFAULT.width);
      const height = finite(item.action.height, LATEX_DEFAULT.height);
      if (height < 32 || width < 48) small.push(item.id);
      if (lowContrast(item.action.color, 4.5)) contrast.push(item.id);
    } else if (isTable(item)) {
      const rows = Array.isArray(item.action.data) ? item.action.data.length : 0;
      if (rows > 0 && finite(item.action.height, 0) / rows < 36) small.push(item.id);
    } else if (isLine(item)) {
      if (lowContrast(item.action.color, 3)) contrast.push(item.id);
    } else if (isShape(item)) {
      if (lowContrast(item.action.fillColor, 3)) contrast.push(item.id);
    }
  }

  const findings: BoardFinding[] = [];
  const material = options.material === true;
  const pairs = options.cursor
    ? cursorPhaseOverlapPairs(phase, { material })
    : overlappingPairs(layoutBoxes(phase), material);
  if (pairs.length > 0)
    findings.push(finding('WB_LAYOUT_OVERLAP', 'fail', [...new Set(pairs.flat())]));
  if (small.length > 0) findings.push(finding('WB_LAYOUT_TOO_SMALL', 'fail', small));
  if (contrast.length > 0) findings.push(finding('WB_LAYOUT_CONTRAST', 'fail', contrast));
  if (direction.length > 0) findings.push(finding('WB_TEXT_MIXED_DIRECTION', 'fail', direction));
  return findings;
}
