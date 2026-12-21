// Source-figure quality report for one whiteboard lesson (mathematics teaching experience
// plan, Phase 2). For staff, on demand, read-only. It tells a person which stored book
// figures to look at before they are taught.
//
// Nothing in generation calls this file. It writes no package field, raises no scene issue,
// creates no scientific report and changes no source data. Acting on it (a new crop) is a
// separate, approved data task that creates a new source revision.
//
//   tsx scripts/whiteboard-figure-report.ts <stageId>
//
// DATABASE_URL names the database. Every query runs in a READ ONLY transaction.

/** A stored book figure as the outline record lists it. */
export interface StoredFigure {
  id: string;
  /** Pixel size of the stored file. */
  width: number;
  height: number;
  pageNumber?: number | null;
  sourceContentUnitIds: readonly string[];
  /** File name inside the stage's media folder. */
  fileName: string;
  /** Present only when the source records where the figure sits on its page. */
  pageBox?: { x: number; y: number; width: number; height: number } | null;
  pageFrame?: { width: number; height: number } | null;
}

/** One place a figure is drawn on the board, in board units (the board is 1600 wide). */
export interface FigurePlacement {
  fileName: string;
  sceneOrder: number;
  width: number;
  height: number;
}

export interface FigureReportRow {
  id: string;
  fileName: string;
  pixels: { width: number; height: number };
  pageNumber: number | null;
  citedByUnitIds: string[];
  shownInScenes: number[];
  /** The largest size it is displayed at, in board units. Null when it is never shown. */
  displayed: { width: number; height: number } | null;
  /** Source pixels per board unit at that size. */
  pixelsPerUnit: number | null;
  lowResolution: boolean;
  clipping: 'possible' | 'not_detected' | 'unknown';
  edgeInk?: EdgeInk;
}

/**
 * Low resolution: fewer source pixels than this per board unit at the displayed width.
 * Chosen from the 21 stored figures of lesson 225, whose values run from 0.40 to 0.72 with
 * a gap between 0.43 and 0.46: the five figures below the gap are the ones that are
 * enlarged the most. A phone in landscape shows about two device pixels per board unit, so
 * every one of them is enlarged more than four times.
 */
export const LOW_RESOLUTION_PIXELS_PER_UNIT = 0.45;

export function isLowResolution(
  pixelWidth: number,
  displayedWidth: number,
  factor = LOW_RESOLUTION_PIXELS_PER_UNIT,
): boolean {
  return displayedWidth > 0 && pixelWidth < displayedWidth * factor;
}

/**
 * A figure whose box lies within this share of the page's width or height from the page
 * frame may have been cut by the frame.
 */
export const CLIP_DISTANCE_SHARE = 0.01;

/**
 * Clipping is judged only from recorded geometry: the figure's box on its page and that
 * page's frame. Without both the answer is `unknown`, never `possible`: an image alone
 * cannot say whether ink at its edge was cut or simply cropped tightly.
 */
export function clippingOf(
  figure: Pick<StoredFigure, 'pageBox' | 'pageFrame'>,
  share = CLIP_DISTANCE_SHARE,
): FigureReportRow['clipping'] {
  const { pageBox: box, pageFrame: frame } = figure;
  if (
    !box ||
    !frame ||
    ![box.x, box.y, box.width, box.height, frame.width, frame.height].every(Number.isFinite) ||
    !(frame.width > 0 && frame.height > 0 && box.width > 0 && box.height > 0)
  )
    return 'unknown';
  const near =
    box.x <= frame.width * share ||
    box.y <= frame.height * share ||
    frame.width - (box.x + box.width) <= frame.width * share ||
    frame.height - (box.y + box.height) <= frame.height * share;
  return near ? 'possible' : 'not_detected';
}

export type EdgeInk = Record<'top' | 'right' | 'bottom' | 'left', number>;

/**
 * A measurement, not a verdict: the longest run of dark pixels on each outermost row or
 * column of a greyscale image. A long run means ink reaches that edge, which a person
 * should look at. A tight but complete crop also touches its edges, and a photograph is
 * dark everywhere, so this never becomes `clipping`.
 */
export function edgeInkOf(image: {
  data: ArrayLike<number>;
  width: number;
  height: number;
}): EdgeInk {
  const { data, width, height } = image;
  const sorted = Uint8Array.from(data as ArrayLike<number>).sort();
  const background = sorted[Math.floor(sorted.length * 0.9)] ?? 255;
  const dark = (x: number, y: number) => data[y * width + x]! < background - 60;
  const longest = (length: number, at: (index: number) => boolean) => {
    let best = 0;
    let run = 0;
    for (let index = 0; index < length; index += 1) {
      run = at(index) ? run + 1 : 0;
      if (run > best) best = run;
    }
    return best;
  };
  return {
    top: longest(width, (x) => dark(x, 0)),
    right: longest(height, (y) => dark(width - 1, y)),
    bottom: longest(width, (x) => dark(x, height - 1)),
    left: longest(height, (y) => dark(0, y)),
  };
}

export function figureReport(
  figures: readonly StoredFigure[],
  placements: readonly FigurePlacement[],
  edgeInk: ReadonlyMap<string, EdgeInk> = new Map(),
): FigureReportRow[] {
  return figures.map((figure) => {
    const shown = placements.filter((placement) => placement.fileName === figure.fileName);
    const largest = shown.reduce<FigurePlacement | null>(
      (best, placement) => (!best || placement.width > best.width ? placement : best),
      null,
    );
    const ink = edgeInk.get(figure.fileName);
    return {
      id: figure.id,
      fileName: figure.fileName,
      pixels: { width: figure.width, height: figure.height },
      pageNumber: figure.pageNumber ?? null,
      citedByUnitIds: [...figure.sourceContentUnitIds],
      shownInScenes: [...new Set(shown.map((placement) => placement.sceneOrder))].sort(
        (a, b) => a - b,
      ),
      displayed: largest ? { width: largest.width, height: largest.height } : null,
      pixelsPerUnit: largest ? Math.round((figure.width / largest.width) * 1000) / 1000 : null,
      lowResolution: largest ? isLowResolution(figure.width, largest.width) : false,
      clipping: clippingOf(figure),
      ...(ink ? { edgeInk: ink } : {}),
    };
  });
}

/** A numbered task line of a book check: «1A)», «(2», «(3)», «٤)». */
const TASK_LINE = /^\s*\(?\s*[\d\u0660-\u0669]+\s*[A-Za-z\u0621-\u064A]?\s*\)/u;
/** A short title, a colon, then running text: the way the book opens a section. */
const SECTION_OPENING = /^\s*[^\d\u0660-\u0669(✓\s][^:：\n]{3,60}[:：]\s+\S/u;

/**
 * Check units whose text runs on into the next section: after the last numbered task a
 * line opens like a section («عنوان قصير: نص…») and at least 80 characters follow. Such a
 * unit makes the planner cite a check on an explanation. A task whose own line carries a
 * title is not one of them.
 */
export function unitsContinuingIntoNextSection(
  units: readonly { unitId: string; role: string; text: string }[],
): { unitId: string; trailingCharacters: number }[] {
  const found: { unitId: string; trailingCharacters: number }[] = [];
  for (const unit of units) {
    if (unit.role !== 'UNDERSTANDING_CHECK') continue;
    const lines = unit.text.split('\n');
    const lastTask = lines.reduce((last, line, index) => (TASK_LINE.test(line) ? index : last), -1);
    if (lastTask < 0) continue;
    const opening = lines.findIndex(
      (line, index) => index > lastTask && SECTION_OPENING.test(line),
    );
    if (opening < 0) continue;
    const trailing = lines.slice(opening).join('\n').trim().length;
    if (trailing >= 80) found.push({ unitId: unit.unitId, trailingCharacters: trailing });
  }
  return found;
}

export function renderFigureReport(
  stageId: string,
  rows: readonly FigureReportRow[],
  merged: readonly { unitId: string; trailingCharacters: number }[],
): string {
  const ink = (row: FigureReportRow) =>
    row.edgeInk
      ? (['top', 'right', 'bottom', 'left'] as const)
          .map((edge) => edge[0] + row.edgeInk![edge])
          .join(' ')
      : '-';
  return [
    `# Source-figure report for ${stageId}`,
    '',
    `Low resolution: fewer than ${LOW_RESOLUTION_PIXELS_PER_UNIT} source pixels per board unit at the largest displayed width.`,
    'Clipping: judged only from a recorded page box and page frame. `unknown` means the source records neither.',
    'Edge ink: longest run of dark pixels on each outermost row or column (t r b l). A measurement to guide the eye, not a verdict.',
    '',
    '| Figure | File | Pixels | Page | Units | Scenes | Displayed | px/unit | Low resolution | Clipping | Edge ink |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) =>
      [
        '',
        row.id,
        row.fileName,
        `${row.pixels.width}×${row.pixels.height}`,
        row.pageNumber ?? '-',
        row.citedByUnitIds.join(', ') || '-',
        row.shownInScenes.join(', ') || '-',
        row.displayed ? `${row.displayed.width}×${row.displayed.height}` : '-',
        row.pixelsPerUnit ?? '-',
        row.lowResolution ? 'yes' : 'no',
        row.clipping,
        ink(row),
        '',
      ]
        .join(' | ')
        .trim(),
    ),
    '',
    '## Check units whose text continues into the next section',
    '',
    ...(merged.length
      ? merged.map(
          ({ unitId, trailingCharacters }) =>
            `- unit ${unitId}: ${trailingCharacters} characters after its last numbered task open like a new section`,
        )
      : ['- none found']),
    '',
  ].join('\n');
}

async function main(stageId: string) {
  const [{ default: pg }, { default: sharp }, { join }, { existsSync }] = await Promise.all([
    import('pg'),
    import('sharp'),
    import('node:path'),
    import('node:fs'),
  ]);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    const base = (path: string) => path.split('/').at(-1)!;
    const visuals = await client.query<{ figures: StoredFigure[] | null }>(
      `SELECT data->'sourceVisuals' AS figures FROM document_outlines WHERE stage_id = $1`,
      [stageId],
    );
    const figures = (
      (visuals.rows[0]?.figures ?? []) as unknown as (StoredFigure & { servingPath: string })[]
    ).map((figure) => ({ ...figure, fileName: base(figure.servingPath) }));
    const placed = await client.query<{ src: string; scene: number; w: number; h: number }>(
      `SELECT o->>'src' AS src, s.scene_order::int AS scene,
              (o->>'w')::float AS w, (o->>'h')::float AS h
         FROM document_scenes s,
              jsonb_array_elements(s.data->'content'->'program'->'steps') step,
              jsonb_array_elements(step->'ops') o
        WHERE s.stage_id = $1 AND o->>'op' = 'image'`,
      [stageId],
    );
    const units = await client.query<{ unitId: string; role: string; text: string }>(
      `SELECT u.unit_id AS "unitId", u.role, u.normalized_text AS text
         FROM teaching_package_content_units u
         JOIN teaching_package_generation_attempts a ON a.id = u.attempt_id
        WHERE a.produced_stage_id = $1 OR a.stage_id = $1
        ORDER BY u.order_index`,
      [stageId],
    );
    await client.query('ROLLBACK');
    const folder = join(process.env.OPENMAIC_CLASSROOMS_DIR ?? 'data/classrooms', stageId, 'media');
    const edgeInk = new Map<string, EdgeInk>();
    for (const { fileName } of figures) {
      const file = join(folder, fileName);
      if (!existsSync(file)) continue;
      const { data, info } = await sharp(file)
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      edgeInk.set(fileName, edgeInkOf({ data, width: info.width, height: info.height }));
    }
    const rows = figureReport(
      figures,
      placed.rows.map(({ src, scene, w, h }) => ({
        fileName: base(src),
        sceneOrder: scene,
        width: w,
        height: h,
      })),
      edgeInk,
    );
    process.stdout.write(
      renderFigureReport(stageId, rows, unitsContinuingIntoNextSection(units.rows)),
    );
  } finally {
    await client.end();
  }
}

const invoked = process.argv[1]?.endsWith('whiteboard-figure-report.ts');
if (invoked) {
  const stageId = process.argv[2];
  if (!stageId || !/^[A-Za-z0-9_-]+$/.test(stageId)) {
    process.stderr.write('Usage: tsx scripts/whiteboard-figure-report.ts <stageId>\n');
    process.exitCode = 2;
  } else {
    main(stageId).catch((error: unknown) => {
      process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
      process.exitCode = 1;
    });
  }
}
