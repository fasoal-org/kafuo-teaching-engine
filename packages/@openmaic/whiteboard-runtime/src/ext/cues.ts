const ARABIC_SCRIPT = /\p{Script=Arabic}/u;
const LETTER = /\p{Letter}/u;
const PLAYPEN = '"Playpen Sans Arabic"';

export function whiteboardTextLayout(text: string, fallbackFont: string) {
  if (!ARABIC_SCRIPT.test(text)) return null;
  const firstLetter = [...text].find((character) => LETTER.test(character));
  return {
    direction: firstLetter && ARABIC_SCRIPT.test(firstLetter) ? 'rtl' : 'ltr',
    font: PLAYPEN + ',' + fallbackFont,
  };
}

// linked-board:begin
/**
 * Every text of a linked board is drawn in the bundled faces, not only the Arabic one, so
 * each device shows the widths that were measured. The math face has what the text face
 * has not: arrows and Greek capitals.
 */
export function linkedTextLayout(text: string, fallbackFont: string) {
  const layout = whiteboardTextLayout(text, fallbackFont);
  return {
    direction: layout?.direction ?? 'ltr',
    font: PLAYPEN + ',"Kafuo Math",' + fallbackFont,
  };
}
// linked-board-2:begin
/** Classify the whole write before either renderer wraps it or splits off its formulas. */
export function linkedArabicItem(text: string): boolean {
  const prose = text.replace(/\\\([\s\S]*?\\\)/gu, ' ');
  const label = /^\s*\(?(?:[a-z]|\p{Script=Arabic}|\p{N}{1,2})\)/iu.exec(prose);
  if (!label) return false;
  // A point or segment name (A, AB) before the first word does not name a language.
  const body = prose.slice(label[0].length);
  const words = /\p{Script=Arabic}/u.test(body) ? body.replace(/\b[A-Z]{1,3}\b/gu, ' ') : body;
  const first = words.match(/\p{Letter}/u)?.[0];
  return !first || /\p{Script=Arabic}/u.test(first);
}
// linked-board-2:end
// linked-board:end
interface WhiteboardRevealRun {
  left: number;
  right: number;
  rtl: boolean;
}

// rtl-layout:begin
// WebKit can return increasing SVG character offsets even for shaped RTL text.
// Measure mixed runs in logical order using the browser's HTML bidi layout,
// then map their visual bounds back to the actual SVG ink (board coordinates).
function shapedBoardRuns(text: SVGTextElement): WhiteboardRevealRun[] | null {
  const value = text.textContent ?? '';
  const rtl = text.getAttribute('direction') === 'rtl';
  const box = text.getBBox();
  if (!value || !box.width) return null;
  const whole = [{ left: box.x, right: box.x + box.width, rtl }];
  if (rtl && !/\p{N}|(?!\p{Script=Arabic})\p{L}/u.test(value)) {
    return whole;
  }

  const mirror = document.createElement('span');
  const style = getComputedStyle(text);
  mirror.style.cssText =
    'position:fixed;top:0;left:0;visibility:hidden;white-space:pre;width:max-content';
  mirror.style.direction = rtl ? 'rtl' : 'ltr';
  mirror.style.fontFamily = style.fontFamily;
  mirror.style.fontSize = style.fontSize;
  mirror.style.fontWeight = style.fontWeight;
  mirror.style.letterSpacing = style.letterSpacing;
  const node = document.createTextNode(value);
  mirror.append(node);
  document.body.append(mirror);
  try {
    const bounds = mirror.getBoundingClientRect();
    if (!bounds.width) return whole;
    const range = document.createRange();
    const runs: WhiteboardRevealRun[] = [];
    const scale = box.width / bounds.width;
    for (const match of value.matchAll(/\P{M}\p{M}*/gu)) {
      const char = match[0];
      range.setStart(node, match.index!);
      range.setEnd(node, match.index! + char.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width) continue;
      const left = box.x + (rect.left - bounds.left) * scale;
      const right = box.x + (rect.right - bounds.left) * scale;
      const last = runs.at(-1);
      // Spaces and punctuation follow the adjoining visual edge. Digits,
      // including Arabic-Indic digits, always advance left to right.
      const backwards = LETTER.test(char)
        ? ARABIC_SCRIPT.test(char)
        : /\p{N}/u.test(char)
          ? false
          : last
            ? right <= last.left + 0.5
            : rtl;
      if (last && last.rtl === backwards && left <= last.right + 0.5 && right >= last.left - 0.5) {
        last.left = Math.min(last.left, left);
        last.right = Math.max(last.right, right);
      } else {
        runs.push({ left, right, rtl: backwards });
      }
    }
    return runs.length ? runs : whole;
  } finally {
    mirror.remove();
  }
}
// rtl-layout:end
/** Use the browser's shaped glyph positions while visiting runs in authored reading order. */
export function whiteboardArabicRuns(text: SVGTextElement): WhiteboardRevealRun[] {
  // rtl-layout:begin
  const shaped = shapedBoardRuns(text);
  if (shaped) return shaped;
  // rtl-layout:end
  const runs: WhiteboardRevealRun[] = [];
  let previousEnd = NaN;
  for (let index = 0; index < text.getNumberOfChars(); index++) {
    const from = text.getStartPositionOfChar(index).x;
    const to = text.getEndPositionOfChar(index).x;
    const extent = text.getExtentOfChar(index);
    const left = Math.min(from, to, extent.x);
    const right = Math.max(from, to, extent.x + extent.width);
    const last = runs.at(-1);
    const rtl = from === to ? (last?.rtl ?? text.getAttribute('direction') === 'rtl') : from > to;
    if (last && last.rtl === rtl && Math.abs(from - previousEnd) < 1) {
      last.left = Math.min(last.left, left);
      last.right = Math.max(last.right, right);
    } else {
      runs.push({ left, right, rtl });
    }
    previousEnd = to;
  }
  return runs;
}

export function whiteboardForeignReference(
  ids: readonly string[],
  drawn: ReadonlyMap<string, unknown>,
): string | undefined {
  return ids.find((id) => !drawn.has(id));
}
