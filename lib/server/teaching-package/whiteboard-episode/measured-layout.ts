import { boardLayoutIssue } from '@/lib/whiteboard/review-details';
import { linkedArabicItem } from '../../../../packages/@openmaic/whiteboard-runtime/src/ext/cues';
import { fitWhiteboardFrames } from '../../../../packages/@openmaic/whiteboard-runtime/src/ext/frames';
import {
  createGuidedInlineRows,
  setLinkedMathFaces,
} from '../../../../packages/@openmaic/whiteboard-runtime/src/ext/guided';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import katex from 'katex';
import { createLogger } from '@/lib/logger';
import {
  cutWhiteboardLayout,
  whiteboardBoardWidths,
  whiteboardInlineMathRuns,
  whiteboardLayoutWhole,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardBoardLayout,
} from '@openmaic/dsl';
import type { AppScene } from '@/lib/types/stage';
import { TeachingPackageError } from '../errors';
import {
  boardMeasurement,
  checkWhiteboardEpisode,
  fitMeasuredFigure,
  flowPlannedEpisode,
  flowWhiteboardEpisode,
  layoutBox,
  placeIndependentEpisode,
  translateEpisode,
  registerBoardMeasurement,
  boardReplacementMeasurement,
  registerBoardReplacementMeasurement,
  type WhiteboardCheckerResult,
} from './checker';
import { WHITEBOARD_CHECKER_CODES } from './checker-codes';
import { boardRoutes } from './board-routes';
import {
  BOARD_SIZES,
  boardContentAt,
  boardLayoutPrefix,
  boardWidthShared,
  type BoardPlanReport,
} from './board-view';

type Drawing = Exclude<Extract<WhiteboardOp, { id: string }>, { op: 'mark' }>;
type TextOp = Extract<Drawing, { op: 'write' | 'equation' | 'table' }>;
const textOp = (op: Drawing): op is TextOp => ['write', 'equation', 'table'].includes(op.op);
const ink = (content: WhiteboardEpisodeContent) =>
  content.program.steps
    .flatMap((s) => s.ops)
    .filter((op): op is Drawing => 'id' in op && op.op !== 'mark');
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

function renderEquation(latex: string, index: number, kind: 'equation' | 'write' = 'equation') {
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
      { kind, position: index + 1 },
    );
  }
}

export function browserFault(error: unknown, phase: string): Fault {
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

const isProse = (text: string) => /[ء-ي]{2,}\s+[^\n]*[ء-ي]/u.test(text);
const framePadding = 32;

function wrapSpace(op: Extract<TextOp, { op: 'write' }>, drawings: Drawing[]) {
  const full = { maxWidth: width - 2 * margin, maxHeight: null };
  if (!isProse(op.text)) return full;
  const height = (op.size ?? 40) * 1.3;
  // Only rewrap a standalone callout. A rectangle in a chart or a table
  // does not authorize moving the chart labels or consuming another row.
  for (const frame of drawings) {
    if (
      frame.op !== 'rect' ||
      frame.groupId ||
      frame.w < 480 ||
      op.x < frame.x ||
      op.x > frame.x + frame.w ||
      op.y < frame.y ||
      op.y + height > frame.y + frame.h
    )
      continue;
    const occupied = drawings.some((peer) => {
      if (peer === op || peer === frame) return false;
      const box = layoutBox(peer);
      return (
        box &&
        box.y < frame.y + frame.h &&
        box.y + box.height > op.y &&
        box.x < frame.x + frame.w &&
        box.x + box.width > frame.x
      );
    });
    if (!occupied)
      return {
        maxWidth: Math.min(full.maxWidth, frame.w - 2 * framePadding),
        maxHeight: frame.y + frame.h - op.y - 8,
      };
  }
  return full;
}

// The page receives plain strings and trusted KaTeX output, no URLs or scripts.
// Prepare once outside the retry loop. Do not commit a partially measured batch.
async function measureInk(
  ops: TextOp[],
  drawings?: Drawing[],
  /** The relational layout engine's own wrap widths, for its Arabic writes only. */
  wraps?: ReadonlyMap<TextOp, number>,
  guided?: ReadonlySet<TextOp>,
  /** Ink the linked board draws, in its own mathematics faces and line height. */
  linked?: ReadonlySet<TextOp>,
  /** Ink of the second linked board, which reads every row of a labelled item from the right. */
  itemRows?: ReadonlySet<TextOp>,
) {
  if (!ops.length) return;
  const rows = ops.map((op, index) => ({
    linked: linked?.has(op) ?? false,
    itemRows: itemRows?.has(op) ?? false,
    listed: itemRows?.has(op) === true && op.op === 'write' && linkedArabicItem(op.text),
    size: op.size ?? (op.op === 'table' ? 32 : 40),
    table: op.op === 'table',
    wrap:
      op.op === 'write' &&
      wraps?.has(op) &&
      (arabic.test(op.text) || (guided?.has(op) && op.text.includes('\\(')))
        ? { maxWidth: wraps.get(op)!, maxHeight: null }
        : drawings && op.op === 'write' && !op.groupId && arabic.test(op.text)
          ? wrapSpace(op, drawings)
          : null,
    cells:
      op.op === 'table'
        ? op.rows
        : op.op === 'write'
          ? op.text.split('\n').map((line) => [line])
          : [],
    math: op.op === 'equation' ? renderEquation(op.latex, index) : '',
    inline:
      op.op === 'write' && guided?.has(op) && op.text.includes('\\(')
        ? [
            ...new Set(
              (whiteboardInlineMathRuns(op.text) ?? [])
                .filter(({ kind }) => kind === 'math')
                .map(({ value }) => value),
            ),
          ].map((latex) => [latex, renderEquation(latex, index, 'write')] as const)
        : undefined,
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
        registerBoardMeasurement(op, {
          width: metric.width,
          height: metric.height,
          ...('columnWidths' in metric && metric.columnWidths
            ? { columnWidths: metric.columnWidths }
            : {}),
          ...('spans' in metric && metric.spans ? { spans: metric.spans } : {}),
        });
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
  rows: {
    size: number;
    linked: boolean;
    itemRows: boolean;
    listed: boolean;
    table: boolean;
    wrap: { maxWidth: number; maxHeight: number | null } | null;
    cells: string[][];
    math: string;
    inline?: readonly (readonly [string, string])[];
  }[],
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
  const linkedCss = rows.some((row) => row.linked)
    ? (
        await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs')
      ).linkedMathCss()
    : '';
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
        ')}' +
        (rows.some((row) => row.inline)
          ? '@font-face{font-family:"Playpen Sans Arabic";src:url(data:font/ttf;base64,' +
            font.toString('base64') +
            ')}'
          : '') +
        '</style>' +
        (linkedCss && `<style id="linked">${linkedCss}</style>`) +
        '<svg width="1600" height="900"></svg>',
    );
    setPhase('evaluate');
    const measurement = page.evaluate(
      async ({ rows, inlineConstructor, linkedFaces }) => {
        const loaded = await document.fonts.load('40px Board', 'العربية').catch(() => []);
        if (!loaded.length || loaded.some((face) => face.status !== 'loaded'))
          throw new Error('Board font unavailable');
        const inline = inlineConstructor
          ? (new Function(
              'const __name = (value) => value; return (' + inlineConstructor + ')',
            )() as typeof createGuidedInlineRows)
          : undefined;
        if (inline) {
          const fonts = await document.fonts
            .load('40px "Playpen Sans Arabic"', 'العربية')
            .catch(() => []);
          if (!fonts.length || fonts.some((face) => face.status !== 'loaded'))
            throw new Error('Board font unavailable');
        }
        const faces = linkedFaces
          ? (new Function(
              'const __name = (value) => value; return (' + linkedFaces + ')',
            )() as typeof setLinkedMathFaces)
          : undefined;
        if (faces)
          for (const face of ['Kafuo Math', 'Kafuo Math Italic'])
            if (!(await document.fonts.load(`40px "${face}"`, 'x')).length)
              throw new Error('Board font unavailable');
        const linkedStyle = document.querySelector<HTMLStyleElement>('#linked');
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
          document.documentElement.dataset.wbItemRows = row.listed
            ? 'item'
            : row.itemRows
              ? 'rtl'
              : '';
          if (linkedStyle) linkedStyle.sheet!.disabled = !row.linked;
          if (row.math) {
            math.style.fontSize = size + 'px';
            math.style.fontFamily = row.linked ? '"Segoe UI","Microsoft YaHei",sans-serif' : '';
            math.style.lineHeight = row.linked ? '1.55' : '';
            math.innerHTML = row.math;
            if (row.linked) faces!(math);
            const { width, height } = math.getBoundingClientRect();
            return { width, height };
          }
          if (row.inline && inline) {
            const equations = new Map(row.inline);
            const measure = (value: string) => {
              const content = inline(document, value, size, 'middle', 'black', (latex) => {
                const markup = equations.get(latex);
                if (!markup) throw new Error('Missing inline equation measurement');
                return markup;
              });
              if (row.linked) faces!(content);
              document.body.append(content);
              try {
                const rect = content.getBoundingClientRect();
                return {
                  width: rect.width,
                  height: rect.height,
                  rtl: content.dataset.wbInlineDirection === 'rtl',
                };
              } finally {
                content.remove();
              }
            };
            const original = row.cells.map(([line]) => line!).join('\n');
            let value = original;
            if (row.wrap) {
              const maxWidth = row.wrap.maxWidth;
              // Candidate breaks are existing prose whitespace only. No whitespace
              // or token within a math delimiter pair may become a line break.
              const paragraphs: string[] = [];
              let paragraphFrom = 0;
              let mathOpen = false;
              for (let i = 0; i < original.length; i++) {
                if (original.startsWith('\\(', i)) {
                  mathOpen = true;
                  i++;
                  continue;
                }
                if (original.startsWith('\\)', i)) {
                  mathOpen = false;
                  i++;
                  continue;
                }
                if (!mathOpen && original[i] === '\n') {
                  paragraphs.push(original.slice(paragraphFrom, i));
                  paragraphFrom = i + 1;
                }
              }
              paragraphs.push(original.slice(paragraphFrom));
              const wrapped = paragraphs
                .flatMap((line) => {
                  if (measure(line).width <= maxWidth) return [line];
                  const words: string[] = [];
                  let inMath = false;
                  let from = 0;
                  for (let i = 0; i < line.length; i++) {
                    if (line.startsWith('\\(', i)) {
                      inMath = true;
                      i++;
                      continue;
                    }
                    if (line.startsWith('\\)', i)) {
                      inMath = false;
                      i++;
                      continue;
                    }
                    if (!inMath && /\s/u.test(line[i]!)) {
                      if (i > from) words.push(line.slice(from, i));
                      from = i + 1;
                    }
                  }
                  if (from < line.length) words.push(line.slice(from));
                  const lines: string[] = [];
                  let current = '';
                  for (const word of words) {
                    const next = current ? current + ' ' + word : word;
                    if (current && measure(next).width > maxWidth) {
                      lines.push(current);
                      current = word;
                    } else current = next;
                  }
                  lines.push(current);
                  return lines;
                })
                .join('\n');
              if (row.wrap.maxHeight === null || measure(wrapped).height <= row.wrap.maxHeight)
                value = wrapped;
            }
            const { width, height, rtl } = measure(value);
            return {
              width,
              height,
              wrapped: row.wrap ? value : undefined,
              spans: {
                start: { left: rtl ? -width : 0, right: rtl ? 0 : width },
                middle: { left: -width / 2, right: width / 2 },
                end: { left: rtl ? 0 : -width, right: rtl ? width : 0 },
              },
            };
          }
          t.style.fontSize = size + 'px';
          t.style.fontWeight = 'normal';
          // Match the player's appendBoardText and whiteboardTextLayout per line.
          // The same "start" can extend in opposite directions within one write.
          function setLine(value: string) {
            const ar = /\p{Script=Arabic}/u;
            const rtl = row.listed || ar.test(value.match(/\p{Letter}/u)?.[0] ?? '');
            t.setAttribute('direction', rtl ? 'rtl' : 'ltr');
            t.setAttribute('unicode-bidi', row.listed || ar.test(value) ? 'embed' : 'normal');
            // A linked board draws every text in the bundled faces (linkedTextLayout).
            t.style.fontFamily =
              (row.linked ? 'Board,"Kafuo Math",' : ar.test(value) ? 'Board,' : '') +
              '"Ink Free","Segoe Print",KaiTi,STKaiti,"Microsoft YaHei",cursive';
            t.textContent = value;
          }
          t.setAttribute('text-anchor', 'middle');
          if (row.table) {
            const widths: number[] = [];
            row.cells.forEach((cells, i) =>
              cells.forEach((value, j) => {
                setLine(value);
                t.style.fontWeight = i === 0 ? 'bold' : 'normal';
                widths[j] = Math.max(widths[j] ?? 0, size * 2, t.getBBox().width + size);
              }),
            );
            return {
              width: widths.reduce((a, b) => a + b, 0),
              columnWidths: widths,
              height: row.cells.length * size * 1.65,
            };
          }
          if (row.wrap) {
            const { maxWidth, maxHeight } = row.wrap;
            const lines = row.cells.flatMap(([line]) => {
              setLine(line!);
              if (t.getBBox().width <= maxWidth) return [[line!]];
              const wrapped: string[][] = [];
              let current = '';
              for (const word of line!.split(' ')) {
                const next = current ? current + ' ' + word : word;
                setLine(next);
                if (current && t.getBBox().width > maxWidth) {
                  wrapped.push([current]);
                  current = word;
                } else current = next;
              }
              return [...wrapped, [current]];
            });
            if (maxHeight === null || lines.length * size * 1.3 <= maxHeight) row.cells = lines;
          }
          const spans = {
            start: { left: Infinity, right: -Infinity },
            middle: { left: Infinity, right: -Infinity },
            end: { left: Infinity, right: -Infinity },
          };
          for (const [line] of row.cells) {
            if (!line) continue;
            setLine(line);
            for (const anchor of ['start', 'middle', 'end'] as const) {
              t.setAttribute('text-anchor', anchor);
              const box = t.getBBox();
              const span = spans[anchor];
              span.left = Math.min(span.left, box.x);
              span.right = Math.max(span.right, box.x + box.width);
            }
          }
          return {
            wrapped: row.wrap ? row.cells.map((c) => c[0]).join('\n') : undefined,
            width: spans.middle.right - spans.middle.left,
            height: row.cells.length * size * 1.3,
            spans,
          };
        });
      },
      {
        rows,
        inlineConstructor: rows.some((row) => row.inline)
          ? createGuidedInlineRows.toString()
          : undefined,
        linkedFaces: linkedCss ? setLinkedMathFaces.toString() : undefined,
      },
    );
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

/**
 * Measure written ink in the board font and KaTeX for the relational layout engine, in
 * one browser batch. A wrap width breaks an Arabic write between words, as the board
 * does; the op's text then holds the line breaks. Measurements register on the ops.
 */
export async function measureBoardInk(
  entries: readonly { op: TextOp; maxWidth?: number; guidedBoard?: boolean }[],
  linkedBoard = false,
  itemRows = false,
) {
  const guided = new Set(entries.filter((entry) => entry.guidedBoard).map(({ op }) => op));
  const wraps = new Map<TextOp, number>();
  for (const { op, maxWidth } of entries) if (maxWidth !== undefined) wraps.set(op, maxWidth);
  await measureInk(
    entries.map(({ op }) => op),
    undefined,
    wraps,
    guided,
    linkedBoard ? new Set(entries.map(({ op }) => op)) : undefined,
    itemRows ? new Set(entries.map(({ op }) => op)) : undefined,
  );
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
  const missing: {
    op: TextOp;
    outlineId?: string;
    guidedBoard?: boolean;
    linkedBoard?: boolean;
    itemRows?: boolean;
    replacement?: Extract<WhiteboardOp, { op: 'transform' }>;
  }[] = [];
  const live = new Map<string, Drawing>();
  for (const { content, outlineId } of boards) {
    const guidedBoard = content.program.guidedBoard === true;
    const linkedBoard = Boolean(content.program.boardLinks || content.program.boardView);
    const itemRows = content.program.boardRevision === 2 && arabicProgram(content);
    if (arabicProgram(content) || guidedBoard) {
      missing.push(
        ...ink(content)
          .filter(textOp)
          .filter((op) => !boardMeasurement(op) && (op.op !== 'write' || op.text.trim()))
          .map((op) => ({ op, outlineId, guidedBoard, linkedBoard, itemRows })),
      );
    }
    for (const step of content.program.steps)
      for (const op of step.ops) {
        if ('id' in op && op.op !== 'mark') {
          live.set(op.id, op);
          continue;
        }
        if (op.op === 'erase') {
          if ('ids' in op) for (const id of op.ids) live.delete(id);
          if ('all' in op) live.clear();
          continue;
        }
        if (op.op !== 'transform' || op.kind === 'geometric') continue;
        const prior = live.get(op.target);
        if (!prior || (prior.op !== 'write' && prior.op !== 'equation')) continue;
        const position = {
          id: op.target,
          x: prior.x,
          y: prior.y,
          size: prior.size,
          anchor: prior.anchor,
        };
        const replacement: TextOp | undefined =
          op.latex !== undefined
            ? { ...position, op: 'equation', latex: op.latex }
            : op.text !== undefined
              ? { ...position, op: 'write', text: op.text }
              : undefined;
        if (!replacement) continue;
        if (guidedBoard && !boardReplacementMeasurement(op, replacement))
          missing.push({
            op: replacement,
            outlineId,
            guidedBoard,
            linkedBoard,
            itemRows,
            replacement: op,
          });
        live.set(op.target, replacement);
      }
  }
  try {
    await measureInk(
      missing.map(({ op }) => op),
      undefined,
      undefined,
      new Set(missing.filter((entry) => entry.guidedBoard).map(({ op }) => op)),
      new Set(missing.filter((entry) => entry.linkedBoard).map(({ op }) => op)),
      new Set(missing.filter((entry) => entry.itemRows).map(({ op }) => op)),
    );
    for (const entry of missing)
      if (entry.replacement) registerBoardReplacementMeasurement(entry.replacement, entry.op);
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
  const { program } = content;
  const result = await checkBoard(content, prior);
  const routes = program.boardView && boardRoutes();
  // The same words are already reported once. Only another geometry adds a finding.
  const add = (findings: WhiteboardCheckerResult['findings']) => {
    for (const finding of findings)
      if (!result.findings.some((f) => f.code === finding.code && f.path === finding.path))
        result.findings.push(finding);
  };
  const checkRoutes = async (boards: readonly WhiteboardEpisodeContent[]) => {
    const blocked = await routes?.first(boards.map((board) => board.program));
    if (!blocked) return;
    const [step, op] = blocked.at;
    add([
      {
        code: WHITEBOARD_CHECKER_CODES.LAYOUT_OVERLAP,
        severity: 'error',
        episodeId: program.episodeId,
        path: `/program/steps/${step}/ops/${op}`,
        message: `the teacher mark ${blocked.id} has no free way around the other work`,
        objectIds: [blocked.id],
      },
    ]);
    result.verdict = 'fail';
  };
  const phone = BOARD_SIZES.at(-1)!.width;
  const upright = program.boardLayouts?.find(({ width }) => width === phone);
  // The planner omits the phone view when a margin cannot be repaired.
  // A stored but incomplete phone view remains a separate integrity failure.
  const shared = boardWidthShared(prior, phone);
  if (!upright && program.boardView?.width === BOARD_SIZES[0].width && shared) {
    add([
      {
        code: WHITEBOARD_CHECKER_CODES.OUT_OF_BOUNDS,
        severity: 'warning',
        episodeId: program.episodeId,
        path: '/program/boardLayouts',
        message: 'راجع عرض المشهد على الموبايل. قد يحتاج الطالب لتدوير الشاشة لعرض السبورة كاملة.',
      },
    ]);
  }
  if (upright && shared && !whiteboardLayoutWhole(upright, program.steps)) {
    const step = program.steps.findIndex((item) => !whiteboardLayoutWhole(upright, [item]));
    const op = upright.steps[program.steps[step]!.id]!.indexOf(null);
    add([
      {
        code: WHITEBOARD_CHECKER_CODES.LAYOUT_OVERLAP,
        severity: 'error',
        episodeId: program.episodeId,
        path: `/program/steps/${step}/ops/${Math.max(0, op)}`,
        message: 'the board of an upright phone has no readable place for this',
      },
    ]);
    result.verdict = 'fail';
  }
  try {
    await checkRoutes([...prior, content]);
    for (const { width: at } of program.boardLayouts ?? []) {
      // The host shows earlier ink without a place at this width on the main board instead.
      if (!boardWidthShared(prior, at)) continue;
      if (!whiteboardBoardWidths(program).includes(at)) continue;
      const boards = [...prior, content].map((episode) => boardContentAt(episode, at));
      const other = await checkBoard(boards.at(-1)!, boards.slice(0, -1));
      add(other.findings);
      if (other.verdict === 'fail') result.verdict = 'fail';
      await checkRoutes(boards);
    }
  } finally {
    await routes?.close();
  }
  return result;
}

async function checkBoard(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
) {
  await ensureBoardMeasurements([...prior, content]);
  return checkWhiteboardEpisode(content, { predecessors: prior });
}

/**
 * Keep each stored width as far as its own rendered board passes. From the first operation that
 * does not, it has no places, and the report says why. Earlier work never depends on that.
 */
async function settleBoardLayouts(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
  onBoardPlan?: (report: BoardPlanReport) => void,
) {
  const { program } = content;
  if (!program.boardView || !program.boardLayouts) return content;
  /**
   * An error that names no operation. It is looked for in ever longer beginnings, so work that
   * is still to come never takes this width away from the work before it.
   */
  const firstFailure = async (layout: WhiteboardBoardLayout): Promise<[number, number]> => {
    const spots = program.steps.flatMap(({ ops }, step) =>
      ops.map((_, op) => [step, op] as [number, number]),
    );
    for (const [i, spot] of spots.entries()) {
      const next = spots[i + 1];
      const beginning = next ? cutWhiteboardLayout(program, layout, ...next) : layout;
      if (!Object.values(beginning.steps).some((places) => places.some(Boolean))) continue;
      const checked = await checkBoard(
        boardContentAt(boardLayoutPrefix(content, beginning), layout.width),
        prior.map((episode) => boardContentAt(episode, layout.width)),
      );
      if (checked.verdict !== 'pass') return spot;
    }
    return spots.at(-1) ?? [0, 0];
  };
  const layouts = await Promise.all(
    program.boardLayouts.map(async (layout): Promise<WhiteboardBoardLayout> => {
      const checked = await checkBoard(
        boardContentAt(boardLayoutPrefix(content, layout), layout.width),
        prior.map((episode) => boardContentAt(episode, layout.width)),
      );
      if (checked.verdict === 'pass') return layout;
      const errors = checked.findings.filter(({ severity }) => severity === 'error');
      const places = errors
        .flatMap(({ path }) => {
          const at = /^\/program\/steps\/(\d+)\/ops\/(\d+)/.exec(path);
          return at ? [[Number(at[1]), Number(at[2])] as const] : [];
        })
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const reasons = errors.map(({ code, path }) => code + ' ' + path);
      onBoardPlan?.({
        width: layout.width,
        clusters: [],
        fallback: reasons.slice(0, 4).join('; '),
      });
      return cutWhiteboardLayout(program, layout, ...(places[0] ?? (await firstFailure(layout))));
    }),
  );
  return { ...content, program: { ...program, boardLayouts: layouts } };
}

// A saved scene can carry unrelated review decisions, including symbol pronunciation.
// Replace only findings covered by the new measurement.
export function refreshBoardLayoutIssues(scene: AppScene, checked: WhiteboardCheckerResult) {
  const layoutCode = (code: string) =>
    code === 'WHITEBOARD_LAYOUT_OVERLAP' || code === 'WHITEBOARD_OUT_OF_BOUNDS';
  const issues = [
    ...(scene.generationIssues ?? []).filter(
      ({ code }) =>
        !layoutCode(code) &&
        code !== 'WB_REVIEW_OVERLAP' &&
        code !== 'WHITEBOARD_MEASUREMENT_UNAVAILABLE',
    ),
    ...checked.findings
      .filter(({ code }) => layoutCode(code))
      .map((f) => boardLayoutIssue(f, scene.content)),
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

// Only a complete grid of exact authored anchors proves the same columns
// recur under one another. Never infer a grid from nearby labels or shapes.
function fitMeasuredColumns(drawings: Drawing[], initial: boolean): boolean {
  const rows = new Map<number, { height: number; anchors: Set<number> }>();
  type Span = { left: number; right: number };
  const columns = new Map<number, Span & { middle: Span; candidates: TextOp[] }>();
  for (const op of drawings) {
    if (!textOp(op) || op.groupId || !boardMeasurement(op)) return false;
    const box = layoutBox(op);
    if (!box || box.y < 0) return false;
    const row = rows.get(op.y) ?? { height: 0, anchors: new Set<number>() };
    if (row.anchors.has(op.x)) return false;
    row.anchors.add(op.x);
    row.height = Math.max(row.height, Math.ceil(box.height));
    rows.set(op.y, row);
    // Keep the same anchor even when RTL and LTR ink extend on opposite sides.
    const column = columns.get(op.x) ?? {
      left: 0,
      right: 0,
      middle: { left: 0, right: 0 },
      candidates: [] as TextOp[],
    };
    const left = op.x - box.x;
    const right = box.x + box.width - op.x;
    column.left = Math.max(column.left, Math.ceil(left));
    column.right = Math.max(column.right, Math.ceil(right));
    const middle = op.op === 'write' ? boardMeasurement(op)?.spans?.middle : undefined;
    const center = middle && middle.right > middle.left && middle.right - middle.left <= box.width;
    if (center) column.candidates.push(op);
    column.middle.left = Math.max(column.middle.left, Math.ceil(center ? -middle.left : left));
    column.middle.right = Math.max(column.middle.right, Math.ceil(center ? middle.right : right));
    columns.set(op.x, column);
  }
  if (columns.size < 2 || [...rows.values()].some((row) => row.anchors.size !== columns.size))
    return false;
  // Preserve a saved comparison exactly. A later edit may use absolute positions.
  if (!initial) return true;

  const gap = 32;
  let remaining = (columns.size - 1) * gap;
  for (const column of columns.values()) remaining += column.left + column.right;
  // An RTL heading and an LTR equation can extend in opposite directions.
  // Compare their combined spans even when the heading itself is no narrower.
  const centered = new Set<TextOp>();
  if (remaining > width - 2 * margin) {
    for (const column of columns.values()) {
      const saved = column.left + column.right - column.middle.left - column.middle.right;
      if (saved <= 0) continue;
      column.left = column.middle.left;
      column.right = column.middle.right;
      remaining -= saved;
      for (const op of column.candidates) centered.add(op);
    }
    if (remaining > width - 2 * margin) return true;
  }
  const xs = new Map<number, number>();
  let left = margin;
  for (const [x, column] of [...columns].sort(([a], [b]) => a - b)) {
    const rightmost = width - margin - remaining;
    const origin = column.candidates.some((op) => centered.has(op))
      ? rightmost
      : Math.max(left, Math.min(x - column.left, rightmost));
    xs.set(x, origin + column.left);
    left = origin + column.left + column.right + gap;
    remaining -= column.left + column.right + gap;
  }
  const ys = new Map<number, number>();
  let top = margin;
  for (const [y, row] of [...rows].sort(([a], [b]) => a - b)) {
    const placed = Math.max(y, top);
    ys.set(y, placed);
    top = placed + row.height + gap;
  }
  for (const op of drawings) {
    if (!textOp(op)) continue;
    if (op.op === 'write' && centered.has(op)) op.anchor = 'middle';
    op.x = xs.get(op.x)!;
    op.y = ys.get(op.y)!;
  }
  return true;
}

export function alignArabicRows(drawings: Drawing[], initial = true) {
  if (fitMeasuredColumns(drawings, initial)) return;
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
    (op.op === 'table' || (op.op === 'equation' ? op.latex.length > 3 : isProse(op.text)));
  const framed = new Set(
    boxes.filter((a) =>
      boxes.some(
        (b) =>
          b.op.op === 'rect' &&
          b.y <= a.y &&
          b.y + b.height >= a.y + a.height &&
          textOp(a.op) &&
          a.op.x >= b.x &&
          a.op.x <= b.x + b.width,
      ),
    ),
  );
  for (const row of boxes) {
    const { op } = row;
    if (!textOp(op) || op.groupId || pointLabels.has(op)) continue;
    const prose = op.op === 'write' && isProse(op.text);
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
        peer.x <= op.x &&
        op.x <= peer.x + peer.width
      ) {
        left = Math.max(left, peer.x + framePadding);
        right = Math.min(right, peer.x + peer.width - framePadding);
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
    // Opposite-direction lines can shrink to a narrower union when centered.
    // Use that measured union now so replay and a second layout agree.
    const middle = boardMeasurement(op)?.spans?.middle;
    const placedWidth = middle ? middle.right - middle.left : row.width;
    if (blocked || right - left < placedWidth) continue;
    const x = prose ? right - placedWidth : Math.max(left, Math.min(row.x, right - placedWidth));
    if (op.op === 'table') op.x = x;
    else {
      op.anchor = 'middle';
      op.x = x - (middle?.left ?? -placedWidth / 2);
    }
    row.x = x;
    row.width = placedWidth;
  }
  // A short label or a mixed-script line may not qualify for prose flow.
  // Repair only a clear horizontal move. Keep point labels, diagrams and
  // groups intact and let the normal checker surface unresolved warnings.
  for (const row of boxes) {
    const { op } = row;
    if (
      !textOp(op) ||
      op.groupId ||
      pointLabels.has(op) ||
      framed.has(row) ||
      (row.x >= 0 && row.x + row.width <= width) ||
      row.width > width - 2 * margin
    )
      continue;
    const target = Math.max(margin, Math.min(row.x, width - margin - row.width));
    const blocked = boxes.some((peer) => {
      if (peer === row) return false;
      const gap = textOp(peer.op) ? 12 : Math.max(24, row.height);
      return (
        peer.y <= row.y + row.height + gap &&
        peer.y + peer.height >= row.y - gap &&
        peer.x <= Math.max(row.x, target) + row.width + gap &&
        peer.x + peer.width >= Math.min(row.x, target) - gap
      );
    });
    if (!blocked) {
      op.x += target - row.x;
      row.x = target;
    }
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
    if (!textOp(op) || (!initial && op.op !== 'write')) continue;
    // A figure can block the first alignment. Mixed RTL/LTR lines may still
    // have a wide start-anchor union even though the centered ink fits.
    const middle = boardMeasurement(op)?.spans?.middle;
    const placedWidth = middle ? middle.right - middle.left : row.width;
    if (placedWidth <= width - 2 * margin) {
      const rightmost = width - margin - placedWidth;
      const target = op.op === 'write' ? rightmost : Math.max(margin, Math.min(row.x, rightmost));
      const occupied = boxes.some(
        (b) =>
          b !== row &&
          b.y < row.y + row.height &&
          b.y + b.height > row.y &&
          b.x < target + placedWidth &&
          b.x + b.width > target,
      );
      if (!occupied) {
        row.x = target;
        row.width = placedWidth;
        if (op.op === 'table') op.x = target;
        else {
          op.anchor = 'middle';
          op.x = target - (middle?.left ?? -placedWidth / 2);
        }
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
  if (content.program.boardView) return flowPlannedEpisode(content, prior);
  return placeIndependentEpisode(reserveBoardHeading(content), prior);
}

// A group can be just one standalone note. Measure a line-wrapped alternative
// in the same batch, without giving the row aligner permission to move the group.
async function measurePlacedInk(drawings: Drawing[], initial: boolean, guidedBoard = false) {
  const probes = drawings.flatMap((op) => {
    if (
      !initial ||
      op.op !== 'write' ||
      !op.groupId ||
      op.anchor !== 'middle' ||
      op.x !== width / 2 ||
      !isProse(op.text) ||
      drawings.some((peer) => peer !== op && peer.groupId === op.groupId)
    )
      return [];
    return [{ op, probe: { ...op, groupId: undefined } }];
  });
  const measured = [...drawings.filter(textOp), ...probes.map(({ probe }) => probe)];
  await measureInk(measured, drawings, undefined, guidedBoard ? new Set(measured) : undefined);
  for (const { op, probe } of probes) {
    const original = layoutBox(op);
    const box = layoutBox(probe);
    const metric = boardMeasurement(probe);
    if (
      !original ||
      (original.x >= 0 && original.x + original.width <= width) ||
      !box ||
      !metric ||
      box.x < margin ||
      box.x + box.width > width - margin ||
      probe.text.replaceAll('\n', ' ') !== op.text.replaceAll('\n', ' ')
    )
      continue;
    // Keep diagram labels, framed notes and rows without vertical room intact.
    const occupied = drawings.some((peer) => {
      if (peer === op) return false;
      const other = layoutBox(peer);
      return !other || (other.y < box.y + box.height + 24 && other.y + other.height > box.y - 24);
    });
    if (occupied) continue;
    op.text = probe.text;
    registerBoardMeasurement(op, metric);
  }
}

export async function layoutEpisode(
  content: WhiteboardEpisodeContent,
  prior: readonly WhiteboardEpisodeContent[],
  compact = false,
  source: 'initial' | 'saved' = 'saved',
  onBoardPlan?: (report: BoardPlanReport) => void,
) {
  await ensureBoardMeasurements(prior);
  // A planned board is already aligned. It only takes its place under the earlier ink.
  if (content.program.boardView)
    return settleBoardLayouts(flowWhiteboardEpisode(content, prior, compact), prior, onBoardPlan);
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
  await measurePlacedInk(placedInk, source === 'initial', content.program.guidedBoard === true);
  if (source === 'initial') {
    const figure = fitMeasuredFigure(placed, prior, margin);
    if (figure !== placed) return figure;
  }
  alignArabicRows(placedInk, source === 'initial');
  for (const step of placed.program.steps) {
    step.ops = fitWhiteboardFrames(step.ops, (op) =>
      'id' in op && op.op !== 'mark' ? (layoutBox(op) ?? null) : null,
    );
  }
  return reserveBoardHeading(placed);
}
