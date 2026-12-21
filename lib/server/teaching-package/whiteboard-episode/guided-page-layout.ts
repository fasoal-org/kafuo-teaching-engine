/** A measured, optional page arrangement for independent worked examples. */
export const GUIDED_PAGE_HEIGHT = 900;
const MARGIN = 56;
const WIDTH = 1600;
const GAP = 56;
const HALF = (WIDTH - 2 * MARGIN - GAP) / 2;
const RIGHT = WIDTH - MARGIN - HALF / 2;
const LEFT = MARGIN + HALF / 2;
const MIDDLE = WIDTH / 2;
const FULL = WIDTH - 2 * MARGIN;

export interface GuidedPageRow<T> {
  row: T;
  width: number;
  height: number;
  role: string;
  math: boolean;
  single: boolean;
  /** The minimum separation below the preceding row. */
  gapBefore: number;
  /** A leading equals sign may align to a previous row in the same column. */
  align?: { row: T; offset: number };
}

interface RowPosition<T> {
  row: T;
  left: number;
  top: number;
}
interface Arrangement<T> {
  positions: RowPosition<T>[];
  tops: number[];
}

const header = <T>(rows: GuidedPageRow<T>[]) =>
  rows.length >= 2 &&
  rows[0]!.role === 'title' &&
  !rows[0]!.math &&
  rows[0]!.single &&
  rows[1]!.math &&
  rows[1]!.single;
const worked = <T>(rows: GuidedPageRow<T>[]) =>
  header(rows) &&
  rows.length >= 3 &&
  rows.at(-1)!.role === 'result' &&
  rows.at(-1)!.single &&
  rows.slice(1, -1).every((row) => row.role !== 'title' && row.role !== 'result');

function contentHeight<T>(rows: GuidedPageRow<T>[]) {
  return rows.reduce((sum, row, i) => sum + row.height + (i ? row.gapBefore : 0), 0);
}

/** Keep a connected leading-equals run aligned while centering each independent row. */
function horizontal<T>(rows: GuidedPageRow<T>[], center: number, available: number) {
  const chains = new Map<T, { root: T; offset: number }>();
  const extents = new Map<T, { min: number; max: number }>();
  for (const row of rows) {
    const previous = row.align && chains.get(row.align.row);
    const chain = previous
      ? { root: previous.root, offset: previous.offset + row.align!.offset }
      : { root: row.row, offset: 0 };
    chains.set(row.row, chain);
    const extent = extents.get(chain.root) ?? { min: Infinity, max: -Infinity };
    extent.min = Math.min(extent.min, chain.offset);
    extent.max = Math.max(extent.max, chain.offset + row.width);
    extents.set(chain.root, extent);
  }
  if ([...extents.values()].some(({ min, max }) => max - min > available - 2)) return;
  return rows.map((row) => {
    const chain = chains.get(row.row)!;
    const extent = extents.get(chain.root)!;
    return center - (extent.min + extent.max) / 2 + chain.offset;
  });
}

/** Distribute spare vertical space between existing rows, keeping their measured gaps. */
function column<T>(
  rows: GuidedPageRow<T>[],
  center: number,
  width: number,
  top: number,
  bottom: number,
) {
  if (!rows.length) return [];
  const height = contentHeight(rows);
  if (height > bottom - top + 0.01) return;
  const lefts = horizontal(rows, center, width);
  if (!lefts) return;
  const extra = rows.length === 1 ? 0 : (bottom - top - height) / (rows.length - 1);
  let cursor = top;
  return rows.map((row, i) => {
    if (i) cursor += row.gapBefore + extra;
    const position = { row: row.row, left: lefts[i]!, top: cursor };
    cursor += row.height;
    return position;
  });
}

function across<T>(rows: GuidedPageRow<T>[], top: number) {
  const right = column([rows[0]!], RIGHT, HALF, top, top + rows[0]!.height);
  const left = column([rows[1]!], LEFT, HALF, top, top + rows[1]!.height);
  if (!right || !left) return;
  return {
    positions: [...right, ...left],
    bottom: top + Math.max(rows[0]!.height, rows[1]!.height),
  };
}

/**
 * Pack complete consecutive branches; a longer branch may have a separate page split at a
 * written section heading with the result spanning both sections. If any complete branch
 * cannot be arranged comfortably, let the normal relational layout handle the episode.
 */
export function arrangeGuidedPages<T>(
  groups: GuidedPageRow<T>[][],
  firstTop: number,
): Arrangement<T> | undefined {
  const intro =
    groups[0]?.length === 2 && header(groups[0]) && !worked(groups[0]) ? groups[0] : undefined;
  const branches = intro ? groups.slice(1) : groups;
  if (!branches.length || !branches.every(worked)) return;
  const positions: RowPosition<T>[] = [];
  const tops: number[] = [];
  let organized = false;
  for (let index = 0; index < branches.length; ) {
    const pageTop = firstTop + tops.length * GUIDED_PAGE_HEIGHT;
    const pageBottom = pageTop + GUIDED_PAGE_HEIGHT - MARGIN - 12;
    const pageHeader = index === 0 && intro ? across(intro, pageTop + MARGIN - 12) : undefined;
    if (index === 0 && intro && !pageHeader) return;
    const start = pageHeader ? pageHeader.bottom + 72 : pageTop + MARGIN - 12;
    const branch = branches[index]!;
    const next = branches[index + 1];
    if (next) {
      const first = column(branch, RIGHT, HALF, start, pageBottom);
      const second = column(next, LEFT, HALF, start, pageBottom);
      if (first && second) {
        positions.push(...(pageHeader?.positions ?? []), ...first, ...second);
        tops.push(pageTop);
        organized = true;
        index += 2;
        continue;
      }
    }

    // The title and initial substitution introduce the complete long problem.
    // Split only where the teacher begins another named part of the working.
    const problemHeader = across(branch, start);
    const result = branch.at(-1)!;
    const middle = branch.slice(2, -1);
    const resultTop = pageBottom - result.height;
    const finalRow = column([result], MIDDLE, FULL, resultTop, pageBottom);
    let split: { positions: RowPosition<T>[]; imbalance: number } | undefined;
    if (problemHeader && finalRow) {
      for (let cut = 2; cut < middle.length - 1; cut++) {
        if (middle[cut]!.math || middle[cut]!.role === 'note') continue;
        const rightRows = middle.slice(0, cut);
        const leftRows = middle.slice(cut);
        const sectionTop = problemHeader.bottom + 80;
        const sectionBottom = resultTop - 56;
        const first = column(rightRows, RIGHT, HALF, sectionTop, sectionBottom);
        const second = column(leftRows, LEFT, HALF, sectionTop, sectionBottom);
        if (!first || !second) continue;
        const imbalance = Math.abs(contentHeight(rightRows) - contentHeight(leftRows));
        if (!split || imbalance < split.imbalance)
          split = { positions: [...first, ...second], imbalance };
      }
    }
    if (split) {
      positions.push(
        ...(pageHeader?.positions ?? []),
        ...problemHeader!.positions,
        ...split.positions,
        ...finalRow!,
      );
      organized = true;
    } else {
      const stack = column(branch, MIDDLE, FULL, start, pageBottom);
      if (!stack) return;
      positions.push(...(pageHeader?.positions ?? []), ...stack);
    }
    tops.push(pageTop);
    index++;
  }
  return organized ? { positions, tops } : undefined;
}
