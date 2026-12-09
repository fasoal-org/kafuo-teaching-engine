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

interface WhiteboardRevealRun {
  left: number;
  right: number;
  rtl: boolean;
}

/** Use the browser's shaped glyph positions while visiting runs in authored reading order. */
export function whiteboardArabicRuns(text: SVGTextElement): WhiteboardRevealRun[] {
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
