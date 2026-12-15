import { fitWhiteboardFrames } from '../../../../packages/@openmaic/whiteboard-runtime/src/ext/frames';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import katex from 'katex';
import { createLogger } from '@/lib/logger';
import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import type { AppScene } from '@/lib/types/stage';
import { TeachingPackageError } from '../errors';
import {
  boardMeasurement,
  checkWhiteboardEpisode,
  flowWhiteboardEpisode,
  layoutBox,
  placeIndependentEpisode,
  translateEpisode,
  registerBoardMeasurement,
  type WhiteboardCheckerResult,
} from './checker';

type Drawing = Extract<WhiteboardOp, { id: string }>;
type TextOp = Extract<Drawing, { op: 'write' | 'equation' | 'table' }>;
const textOp = (op: Drawing): op is TextOp => ['write', 'equation', 'table'].includes(op.op);
const ink = (content: WhiteboardEpisodeContent) =>
  content.program.steps.flatMap((s) => s.ops).filter((op): op is Drawing => 'id' in op);
const arabic = /[ء-ي]/u;
const margin = 56;
const width = 1600;

const log = createLogger('BoardMeasurement');
type Fault =
  | 'WB_TEX_UNSUPPORTED_COMMAND'
  | 'WB_TEX_PARSE_FAILED'
  | 'WB_INVALID_DIMENSIONS'
  | 'WB_FONT_UNAVAILABLE'
  | 'WB_CHROMIUM_UNAVAILABLE'
  | 'WB_BROWSER_TIMEOUT'
  | 'WB_BROWSER_CLOSED'
  | 'WB_BROWSER_RESOURCE_LIMIT'
  | 'WB_BROWSER_EVALUATION_FAILED';

export class BoardMeasurementError extends TeachingPackageError {
  constructor(
    readonly fault: Fault,
    readonly phase: string,
    readonly attempt: number,
    readonly element?: { kind: TextOp['op']; position: number },
    readonly retainedOutlineId?: string,
  ) {
    super('SCENE_RUNTIME_UNAVAILABLE', 'Whiteboard measurement failed (' + fault + ')', {
      reason: 'WHITEBOARD_MEASUREMENT_UNAVAILABLE',
      fault,
      phase,
      attempt,
      element,
    });
  }
  get preserveWriter() {
    return !this.element;
  }
}

function renderEquation(latex: string, index: number) {
  try {
    return katex.renderToString(latex, {
      output: 'mathml',
      // Arabic letters in math mode are expected. Keep all parse failures fatal.
      strict: (code) => (code === 'unicodeTextInMathMode' ? 'ignore' : 'warn'),
      throwOnError: true,
      trust: false,
      maxExpand: 1000,
      maxSize: 50,
    });
  } catch (error) {
    // KaTeX error messages include the source. Only expose the category.
    throw new BoardMeasurementError(
      error instanceof Error && error.message.includes('Undefined control sequence')
        ? 'WB_TEX_UNSUPPORTED_COMMAND'
        : 'WB_TEX_PARSE_FAILED',
      'mathml',
      1,
      { kind: 'equation', position: index + 1 },
    );
  }
}

function browserFault(error: unknown, phase: string): Fault {
  const message = error instanceof Error ? error.message : '';
  if (phase === 'font' || message.includes('Board font unavailable')) return 'WB_FONT_UNAVAILABLE';
  if (
    /timeout|timed out/i.test(message) ||
    (error instanceof Error && error.name === 'TimeoutError')
  )
    return 'WB_BROWSER_TIMEOUT';
  if (/has been closed|browser closed|disconnected|crashed/i.test(message))
    return 'WB_BROWSER_CLOSED';
  if (/EAGAIN|ENOMEM|resource temporarily unavailable/i.test(message))
    return 'WB_BROWSER_RESOURCE_LIMIT';
  return phase === 'launch' ? 'WB_CHROMIUM_UNAVAILABLE' : 'WB_BROWSER_EVALUATION_FAILED';
}

// The page receives plain strings and trusted KaTeX output, no URLs or scripts.
// Prepare once outside the retry loop. Do not commit a partially measured batch.
async function measureInk(ops: TextOp[], wrap = false) {
  if (!ops.length) return;
  const rows = ops.map((op, index) => ({
    size: op.size ?? (op.op === 'table' ? 32 : 40),
    table: op.op === 'table',
    wrap: wrap && op.op === 'write' && !op.groupId && arabic.test(op.text),
    cells:
      op.op === 'table'
        ? op.rows
        : op.op === 'write'
          ? op.text.split('\n').map((line) => [line])
          : [],
    math: op.op === 'equation' ? renderEquation(op.latex, index) : '',
  }));
  for (let attempt = 1; ; attempt++) {
    let phase = 'launch';
    try {
      const metrics = await measureInBrowser(rows, (next) => {
        phase = next;
      });
      for (const [i, op] of ops.entries()) {
        const metric = metrics[i];
        if (op.op === 'write' && !op.text.trim()) continue;
        if (
          !metric ||
          !Number.isFinite(metric.width) ||
          !Number.isFinite(metric.height) ||
          metric.width <= 0 ||
          metric.height <= 0
        )
          throw new BoardMeasurementError('WB_INVALID_DIMENSIONS', 'dimensions', attempt, {
            kind: op.op,
            position: i + 1,
          });
      }
      for (const [i, op] of ops.entries()) {
        const metric = metrics[i]!;
        if (op.op === 'write' && 'wrapped' in metric && metric.wrapped) op.text = metric.wrapped;
        registerBoardMeasurement(op, { width: metric.width, height: metric.height });
      }
      return;
    } catch (error) {
      if (error instanceof BoardMeasurementError) throw error;
      const fault = browserFault(error, phase);
      if (
        attempt >= 2 ||
        !['WB_BROWSER_TIMEOUT', 'WB_BROWSER_CLOSED', 'WB_BROWSER_RESOURCE_LIMIT'].includes(fault)
      )
        throw new BoardMeasurementError(fault, phase, attempt);
      log.warn('WB_MEASUREMENT_RETRY', { fault, phase, attempt });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

async function measureInBrowser(
  rows: { size: number; table: boolean; wrap: boolean; cells: string[][]; math: string }[],
  setPhase: (phase: string) => void,
) {
  const { chromium } = await import('playwright-core');
  setPhase('font');
  const font = await readFile(
    path.join(
      process.cwd(),
      'packages/@openmaic/whiteboard-runtime/assets/fonts/PlaypenSansArabic[wght].ttf',
    ),
  );
  setPhase('launch');
  const browser = await chromium.launch({
    headless: true,
    timeout: 10000,
    executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
  });
  // Playwright's default page timeout does not bound evaluate() itself.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    setPhase('page');
    const page = await browser.newPage({ offline: true });
    page.setDefaultTimeout(10000);
    await page.setContent(
      '<style>@font-face{font-family:Board;src:url(data:font/ttf;base64,' +
        font.toString('base64') +
        ')}</style><svg width="1600" height="900"></svg>',
    );
    setPhase('evaluate');
    const measurement = page.evaluate(async (rows) => {
      const loaded = await document.fonts.load('40px Board', 'العربية').catch(() => []);
      if (!loaded.length || loaded.some((face) => face.status !== 'loaded'))
        throw new Error('Board font unavailable');
      const svg = document.querySelector('svg')!;
      const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      t.style.whiteSpace = 'pre';
      svg.append(t);
      const math = document.createElement('div');
      math.style.width = 'max-content';
      math.style.direction = 'ltr';
      document.body.append(math);
      return rows.map((row) => {
        const size = row.size;
        if (row.math) {
          math.style.fontSize = size + 'px';
          math.innerHTML = row.math;
          const { width, height } = math.getBoundingClientRect();
          return { width, height };
        }
        const widths: number[] = [];
        t.style.fontSize = size + 'px';
        if (row.wrap) {
          t.style.fontFamily = 'Board,cursive';
          t.style.fontWeight = 'normal';
          row.cells = row.cells.flatMap(([line]) => {
            if (!line) return [['']];
            t.textContent = line;
            if (t.getBBox().width <= 1488) return [[line]];
            const wrapped: string[][] = [];
            let current = '';
            for (const word of line.split(' ')) {
              t.textContent = current ? current + ' ' + word : word;
              if (current && t.getBBox().width > 1488) {
                wrapped.push([current]);
                current = word;
              } else current = t.textContent;
            }
            return [...wrapped, [current]];
          });
        }
        row.cells.forEach((cells, i) =>
          cells.forEach((value, j) => {
            t.style.fontFamily = /[ء-ي]/u.test(value)
              ? 'Board,cursive'
              : '"Ink Free","Segoe Print",KaiTi,STKaiti,"Microsoft YaHei",cursive';
            t.style.fontWeight = row.table && i === 0 ? 'bold' : 'normal';
            t.textContent = value;
            widths[j] = Math.max(
              widths[j] ?? 0,
              row.table ? size * 2 : 0,
              t.getBBox().width + (row.table ? size : 0),
            );
          }),
        );
        return {
          wrapped: row.wrap ? row.cells.map((c) => c[0]).join('\n') : undefined,
          width: widths.reduce((a, b) => a + b, 0),
          height: row.cells.length * size * (row.table ? 1.65 : 1.3),
        };
      });
    }, rows);
    return await Promise.race([
      measurement,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Board evaluation timeout')), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => log.warn('WB_BROWSER_CLOSE_FAILED'));
  }
}

const arabicProgram = (content: WhiteboardEpisodeContent) =>
  /^ar(?:-|$)/i.test(content.program.lang);

// Read-only replay measures the saved strings exactly, including authored newlines.
// Batch all missing predecessor metrics into one isolated browser invocation.
export async function ensureBoardMeasurements(contents: readonly WhiteboardEpisodeContent[]) {
  await measureSavedBoards(contents.map((content) => ({ content })));
}

export async function measureSavedBoards(
  boards: readonly { content: WhiteboardEpisodeContent; outlineId?: string }[],
) {
  // Keep ownership through filtering: a measurement position indexes missing
  // text operations, not all of the original operations or even all boards.
  const missing = boards.flatMap(({ content, outlineId }) =>
    arabicProgram(content)
      ? ink(content)
          .filter(textOp)
          .filter((op) => !boardMeasurement(op) && (op.op !== 'write' || op.text.trim()))
          .map((op) => ({ op, outlineId }))
      : [],
  );
  try {
    await measureInk(missing.map(({ op }) => op));
  } catch (error) {
    if (!(error instanceof BoardMeasurementError) || !error.element) throw error;
    const outlineId = missing[error.element.position - 1]?.outlineId;
    if (!outlineId) throw error;
    throw new BoardMeasurementError(
      error.fault,
      error.phase,
      error.attempt,
      error.element,
      outlineId,
    );
  }
}

export async function checkMeasuredEpisode(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
) {
  await ensureBoardMeasurements([...prior, content]);
  return checkWhiteboardEpisode(content, { predecessors: prior });
}

// A saved scene can carry unrelated review decisions, including symbol pronunciation.
// Replace only findings covered by the new measurement.
export function refreshBoardLayoutIssues(scene: AppScene, checked: WhiteboardCheckerResult) {
  const layoutCode = (code: string) =>
    code === 'WHITEBOARD_LAYOUT_OVERLAP' || code === 'WHITEBOARD_OUT_OF_BOUNDS';
  const issues = [
    ...(scene.generationIssues ?? []).filter(
      ({ code }) => !layoutCode(code) && code !== 'WHITEBOARD_MEASUREMENT_UNAVAILABLE',
    ),
    ...checked.findings
      .filter(({ code }) => layoutCode(code))
      .map(({ code, message }) => ({
        code,
        message,
      })),
  ];
  if (issues.length) scene.generationIssues = issues;
  else delete scene.generationIssues;
}

export async function requireBoardRenderer(language: string) {
  if (!/^ar(?:-|$)/i.test(language)) return;
  await measureInk([
    { op: 'write', id: 'font', x: 0, y: 0, text: 'الرياضيات' },
    { op: 'equation', id: 'math', x: 0, y: 0, latex: 'x+1' },
  ]);
}

export function alignArabicRows(drawings: Drawing[]) {
  const boxes = drawings.flatMap((op) => {
    const box = layoutBox(op);
    return box ? [{ op, ...box }] : [];
  });
  // Treat raster figures and grouped graphics as fixed obstacles. Only
  // ungrouped text may flow; do not move individual graph labels or arrows.
  // A multi-word caption directly beside a point is just as spatial as
  // a single-letter label. Do not detach it in either RTL layout pass.
  const pointLabels = new Set<Drawing>();
  const points = drawings.filter((op) => op.op === 'ellipse');
  for (const { op, x, y, width: w, height: h } of boxes) {
    if (op.op !== 'write' || op.anchor !== 'middle' || op.text.includes('\n')) continue;
    if (
      points.some(
        (dot) =>
          dot.op === 'ellipse' &&
          dot.rx <= h / 2 &&
          dot.ry <= h / 2 &&
          Math.abs(dot.cx - (x + w / 2)) <= Math.max(2, dot.rx) &&
          Math.min(Math.abs(dot.cy - y), Math.abs(dot.cy - (y + h))) <= h,
      )
    )
      pointLabels.add(op);
  }
  const movable = (op: Drawing) =>
    !pointLabels.has(op) &&
    textOp(op) &&
    !op.groupId &&
    (op.op === 'table' ||
      (op.op === 'equation' ? op.latex.length > 3 : /[ء-ي]{2,}\s+[^\n]*[ء-ي]/u.test(op.text)));
  const framed = new Set(
    boxes.filter((a) =>
      boxes.some(
        (b) =>
          b.op.op === 'rect' &&
          b.y <= a.y &&
          b.y + b.height >= a.y + a.height &&
          a.x + a.width / 2 >= b.x &&
          a.x + a.width / 2 <= b.x + b.width,
      ),
    ),
  );
  for (const row of boxes) {
    const { op } = row;
    if (!textOp(op) || op.groupId || pointLabels.has(op)) continue;
    const prose = op.op === 'write' && /[ء-ي]{2,}\s+[^\n]*[ء-ي]/u.test(op.text);
    // Figure labels, graphs and math symbols have physical coordinates.
    if (op.op === 'write' && !prose) continue;
    if (op.op === 'equation' && op.latex.trim().length === 1) continue;
    let left = margin,
      right = width - margin;
    const center = row.x + row.width / 2;
    let blocked = false;
    for (const peer of boxes) {
      if (peer === row || peer.y + peer.height <= row.y || peer.y >= row.y + row.height) continue;
      if (
        peer.op.op === 'rect' &&
        peer.y <= row.y &&
        peer.y + peer.height >= row.y + row.height &&
        peer.x <= center &&
        center <= peer.x + peer.width
      ) {
        left = Math.max(left, peer.x + 32);
        right = Math.min(right, peer.x + peer.width - 32);
        continue;
      }
      // Anchor parallel headings to the divider, not the previous position
      // of a moving label in the opposite column.
      if (
        prose &&
        peer.op.op === 'write' &&
        movable(peer.op) &&
        Math.abs(peer.y - row.y) < Math.min(peer.height, row.height) / 2 &&
        peer.width <= width / 2 - margin - 12 &&
        row.width <= width / 2 - margin - 12
      ) {
        if (center < width / 2 && peer.x >= width / 2) {
          right = Math.min(right, width / 2 - 12);
          continue;
        }
        if (center > width / 2 && peer.x + peer.width <= width / 2) {
          left = Math.max(left, width / 2 + 12);
          continue;
        }
      }
      if (peer.x + peer.width <= center) left = Math.max(left, peer.x + peer.width + 24);
      else if (peer.x >= center) right = Math.min(right, peer.x - 24);
      else blocked = true;
    }
    if (blocked || right - left < row.width) {
      if (prose && (!op.anchor || op.anchor === 'start')) {
        op.x = row.x + row.width / 2;
        op.anchor = 'middle';
      }
      continue;
    }
    const x = prose ? right - row.width : Math.max(left, Math.min(row.x, right - row.width));
    if (op.op === 'table') op.x = x;
    else {
      op.anchor = 'middle';
      op.x = x + row.width / 2;
    }
    row.x = x;
  }
  // Resolve actual collisions after alignment. Keep the source order of
  // prose and allow the board to grow downward instead of shrinking glyphs.
  const fixed = boxes.filter((b) => !movable(b.op) || framed.has(b));
  const free = boxes.filter((b) => movable(b.op) && !framed.has(b)).sort((a, b) => a.y - b.y);
  const shifted: typeof free = [];
  for (const row of free) {
    const op = row.op;
    if (!textOp(op)) continue;
    const originalY = row.y;
    for (const peer of [...fixed].sort((a, b) => a.y - b.y)) {
      if (
        peer.x + peer.width <= row.x ||
        row.x + row.width <= peer.x ||
        peer.y + peer.height <= row.y ||
        row.y + row.height <= peer.y
      )
        continue;
      if (
        peer.op.op === 'rect' &&
        peer.x <= row.x &&
        peer.x + peer.width >= row.x + row.width &&
        peer.y <= row.y &&
        peer.y + peer.height >= row.y + row.height
      )
        continue;
      // A path, line or ellipse can be the label's own diagram.
      if (!textOp(peer.op) && peer.op.op !== 'image' && peer.op.op !== 'rect') continue;
      row.y = Math.ceil(peer.y + peer.height + 24);
      op.y = row.y;
    }
    fixed.push(row);
    if (row.y !== originalY) shifted.push(row);
  }
  // Finish vertical placement first so a moved row cannot vacate its
  // original column while a following row is still being positioned.
  for (const row of shifted) {
    const op = row.op;
    if (op.op === 'write' && row.width <= width - 2 * margin) {
      const target = width - margin - row.width;
      const occupied = boxes.some(
        (b) =>
          b !== row &&
          b.y < row.y + row.height &&
          b.y + b.height > row.y &&
          b.x < width - margin &&
          b.x + b.width > target,
      );
      if (!occupied) {
        row.x = target;
        op.anchor = 'middle';
        op.x = target + row.width / 2;
      }
    }
  }
}

// An opening title belongs above the drawing. Keep the drawing and every
// label together, and leave grouped headings and absolute edits untouched.
export function reserveBoardHeading(content: WhiteboardEpisodeContent) {
  const ops = content.program.steps.flatMap((s) => s.ops);
  const first = ops[0];
  if (
    first?.op !== 'write' ||
    first.groupId ||
    (first.size ?? 40) < 48 ||
    !/[ء-ي]{2,}\s+[ء-ي]/u.test(first.text) ||
    ops.some((op) => ['erase', 'transform', 'widget', 'connector'].includes(op.op))
  )
    return content;
  const title = layoutBox(first);
  if (!title) return content;
  const drawings = ink(content)
    .slice(1)
    .map((op) => ({ op, box: layoutBox(op) }));
  if (
    !drawings.some(
      ({ op, box }) =>
        op.op === 'path' &&
        box &&
        box.x < title.x + title.width &&
        box.x + box.width > title.x &&
        box.y < title.y + title.height &&
        box.y + box.height > title.y,
    )
  )
    return content;
  const top = Math.min(...drawings.map(({ box }) => box?.y ?? Infinity));
  if (!Number.isFinite(top) || top < title.y - 2 * title.height) return content;
  const moved = translateEpisode(content, Math.ceil(title.height + 48));
  const heading = moved.program.steps[0]?.ops[0];
  if (heading?.op !== 'write') return content;
  heading.y = top;
  return moved;
}

// A checkpoint can have been painted before a previously missing sibling.
// Retain its ink and references, but recheck placement against the final prefix.
export function settleSavedEpisode(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
) {
  return placeIndependentEpisode(reserveBoardHeading(content), prior);
}

export async function layoutEpisode(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
  compact = false,
) {
  await ensureBoardMeasurements(prior);
  if (!arabicProgram(content)) return flowWhiteboardEpisode(content, prior, compact);
  const ops = content.program.steps.flatMap((s) => s.ops);
  if (ops.some((o) => ['transform', 'erase', 'widget', 'connector'].includes(o.op)))
    return flowWhiteboardEpisode(content, prior, compact);
  const draft = structuredClone(content);
  const drawings = ink(draft);
  for (const op of drawings)
    if (op.op === 'write' && arabic.test(op.text)) {
      op.text = op.text.replace(/\*\*([^*\n]+)\*\*/gu, '$1');
    }
  // Measure the placed objects, so the final checker sees the very same ink.
  const placed = flowWhiteboardEpisode(draft, prior, compact, true);
  const placedInk = ink(placed);
  await measureInk(placedInk.filter(textOp), true);
  alignArabicRows(placedInk);
  for (const step of placed.program.steps) {
    step.ops = fitWhiteboardFrames(step.ops, (op) => ('id' in op ? (layoutBox(op) ?? null) : null));
  }
  return reserveBoardHeading(placed);
}
