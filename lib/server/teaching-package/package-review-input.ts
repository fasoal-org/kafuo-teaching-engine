/**
 * The AI reviewer's input (ai-reviewer-layer plan §4.2, D-9): TEXT ONLY.
 *
 * Book units first (the reviewed attempt's retained Content Units; a PDF
 * fallback has none, so its retained extracted text is one block), then, per
 * Scene: id, order, title, contentRole, cited unit ids, the visible text (tags
 * stripped, LaTeX kept) and the narration. Quiz Scenes add their questions,
 * options, marked answers and explanations, so the reviewer can re-solve them
 * (checks Q1, Q2, Q5). No picture, no layout, no URL, no student data.
 * g5.v10's `package-review-v2` also reads a text description of the pictures,
 * charts and drawings (`visuals`: the book image id, chart values, segment
 * lengths), never the picture itself.
 *
 * RV-1 (27 Nov 2026), g5.v12 only: the reviewer also SEES the book's own figures
 * of the units each call judges (`loadReviewFigures`, `pickReviewFigures`), within
 * the owner's cost cap. Every other Teaching Model stays text only.
 */
import { createHash } from 'node:crypto';

import { isWhiteboardEpisodeContent, type WhiteboardOp } from '@openmaic/dsl';
import type { Queryable } from '@openmaic/storage/document/pg';

import { readContentUnitsForAttempt } from '@/lib/persistence/teaching-package';
import { citedContentUnitIds } from '@/lib/server/teaching-package/content-unit-coverage';
import { isBankQuizScene } from '@/lib/server/teaching-package/bank-quiz-scene';
import {
  formatGuideAnswer,
  guideItemKey,
  type ResolvedTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import { withoutNarrationAudio } from '@/lib/server/teaching-package/narration-audio-alignment';
import { annotationLabels, lectureBoardLines } from '@/lib/whiteboard/lecture-board-text';
import { readSourceVisualDataUrl } from '@/lib/server/teaching-package/source-visual-bytes';
import type { ReviewBaseline } from '@/lib/server/teaching-package/package-review-store';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import {
  teachingReviewNotes,
  whiteboardAcademicBoardLines,
  whiteboardAcademicProjection,
  WHITEBOARD_REVIEW_INPUT_PARTIAL,
  type WhiteboardAcademicProjection,
  type WhiteboardAcademicReviewContext,
} from '@/lib/server/teaching-package/whiteboard-episode/review-projection';
import type { AppScene } from '@/lib/types/stage';

/** Bounds that keep one review inside one call (plan §7: ~8k book, ~30k slide text). */
export const REVIEW_UNIT_TEXT_MAX_CHARS = 12_000;
export const REVIEW_BOOK_TOTAL_MAX_CHARS = 120_000;
export const REVIEW_SLIDE_TEXT_MAX_CHARS = 6_000;

export interface ReviewBookUnit {
  id: string;
  title: string | null;
  role: string | null;
  text: string;
}

export interface ReviewQuizQuestion {
  question: string;
  options: Array<{ value: string; label: string }>;
  answer: string[];
  explanation: string | null;
}

export interface ReviewSlide {
  id: string;
  order: number;
  title: string;
  sceneType: string;
  contentRole: string | null;
  citedUnitIds: string[];
  visibleText: string;
  narration: string;
  /** Quiz Scenes only. */
  questions?: ReviewQuizQuestion[];
  /**
   * g5.v10 quality plan W1 (15 Nov 2026): one line per picture, chart and group of
   * drawn lines or text-free shapes the visible text leaves out. Absent when the
   * slide has none. Rendered for `package-review-v2` only; v1 never shows it.
   */
  visuals?: string[];
  /**
   * g5.v11 (teacher-guide answer referee plan §8.6): one «إجابة دليل المعلم (<item>): …»
   * line per approved item of the units a solution slide or a quiz cites, then (a
   * solution slide only, 17 Nov 2026) one model-answer line per reference item with a
   * model answer. Absent on every other package, and on a slide with neither.
   */
  guideAnswers?: string[];
  /**
   * GTP DG1-WP4 T5 (closes D-12 for FR-DG1-07): what the lecture board writes, one line
   * per board line in action order (`lectureBoardLines`: text with tags stripped,
   * `LaTeX: …`, table rows). Absent on a board-free slide, so its digest is unchanged.
   */
  board?: string[];
  /** Exact native artifact inputs. The existing board block presents this evidence. */
  whiteboardEpisode?: WhiteboardAcademicProjection;
  whiteboardInputPartial?: true;
  /** Only for a complete private prompt restored from unused section space. */
  restoredBoardEvidence?: true;
  /** A bank quiz cannot be regenerated (`BANK_QUIZ_NOT_REGENERABLE`). */
  bankQuiz: boolean;
  /**
   * Set when the scene's stored format cannot be read. The scene is reported, not
   * dropped: its empty visible text means "unread", not "shows nothing". Absent on every
   * other scene, so their review input and digests are unchanged.
   */
  notYetSupported?: string;
}

/** Why an invalid stored episode is absent from its review slide. */
export const REVIEW_WHITEBOARD_EPISODE_NOT_YET_SUPPORTED =
  'whiteboard episode content is not yet supported by the package review: its board program is not read';

/** The reviewer's prefix of a guide answer line. */
export const REVIEW_GUIDE_ANSWER_PREFIX = 'إجابة دليل المعلم';

/** The reviewer's prefix of a guide model-answer line (owner, 17 Nov 2026). */
export const REVIEW_MODEL_ANSWER_PREFIX = 'الإجابة النموذجية في دليل المعلم';

const REVIEW_MODEL_ANSWER_KIND = {
  proof: 'برهان',
  possible: 'إجابة ممكنة',
  figure: 'رسمة',
} as const;

/** How a slide's stored guide answer drawing reads to the reviewer (owner, 17 Nov 2026). */
export const REVIEW_GUIDE_FIGURE_VISUAL = '[رسمة الإجابة من دليل المعلم معروضة]';

/**
 * g5.v11: each solution slide (contentRole worked_example) and quiz gets the approved or
 * settled guide answers of the units it cites. A try-it slide never does (it shows no
 * answer, so there is nothing to compare). Review finding 10: only the items resolved to
 * OUR book items (`resolveTeacherGuide`), named as the writers were told («1A», «س11»);
 * an unresolved item, and an exercise the run removed from the lesson, add nothing.
 * Owner, 17 Nov 2026: a solution slide (never a quiz) also gets the guide's model answer
 * of each reference item of its units («الإجابة النموذجية في دليل المعلم (<item>، برهان):
 * …»), so the reviewer checks its proof against it; never one of a removed question.
 */
export function withGuideAnswers(
  slides: readonly ReviewSlide[],
  guide:
    | (Pick<ResolvedTeacherGuide, 'keyed'> & Partial<Pick<ResolvedTeacherGuide, 'modelAnswers'>>)
    | null
    | undefined,
  removedItemKeys: ReadonlySet<string> = new Set(),
): ReviewSlide[] {
  const allKeyed = guide?.keyed ?? [];
  const keyed = allKeyed.filter((item) => !removedItemKeys.has(guideItemKey(item)));
  // A removed exercise leaves whole: its question's model answers leave with it.
  const question = (item: { contentUnitId: string; number: number | null }) =>
    `${item.contentUnitId}|${item.number ?? '*'}`;
  const removedQuestions = new Set(
    allKeyed.filter((item) => removedItemKeys.has(guideItemKey(item))).map(question),
  );
  const modelAnswers = (guide?.modelAnswers ?? []).filter(
    (item) => !removedQuestions.has(question(item)),
  );
  if (keyed.length === 0 && modelAnswers.length === 0) return [...slides];
  return slides.map((slide) => {
    const solution =
      (slide.sceneType === 'slide' || slide.sceneType === 'whiteboard-episode') &&
      slide.contentRole === 'worked_example';
    if (!solution && slide.sceneType !== 'quiz') return slide;
    const cited = (item: { contentUnitId: string }) =>
      slide.citedUnitIds.includes(item.contentUnitId);
    const lines = [
      ...keyed
        .filter(cited)
        .map(
          (item) =>
            `${REVIEW_GUIDE_ANSWER_PREFIX} (${item.display}): ${formatGuideAnswer(item.answer)}`,
        ),
      ...(solution
        ? modelAnswers.filter(cited).map((item) => {
            // A drawing may come with no note: the line then only says it exists.
            const text = item.modelAnswer.text?.trim() ?? '';
            return `${REVIEW_MODEL_ANSWER_PREFIX} (${item.display}، ${
              REVIEW_MODEL_ANSWER_KIND[item.modelAnswer.kind]
            })${text ? `: ${text}` : ''}`;
          })
        : []),
    ];
    return lines.length > 0 ? { ...slide, guideAnswers: lines } : slide;
  });
}

export interface PackageReviewInput {
  sourceKind: 'content_units' | 'pdf_text';
  units: ReviewBookUnit[];
  slides: ReviewSlide[];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Tags out, entities decoded, whitespace collapsed; LaTeX source is untouched text. */
export function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

type CanvasElement = Record<string, unknown>;

function elementText(element: CanvasElement): string | null {
  if (element.type === 'text' && typeof element.content === 'string') {
    return stripTags(element.content) || null;
  }
  if (element.type === 'shape') {
    const shapeText = (element.text as { content?: unknown } | undefined)?.content;
    return typeof shapeText === 'string' ? stripTags(shapeText) || null : null;
  }
  if (element.type === 'latex' && typeof element.latex === 'string') {
    return `$${element.latex}$`;
  }
  if (element.type === 'table' && Array.isArray(element.data)) {
    const rows: string[] = [];
    for (const row of element.data as unknown[]) {
      if (!Array.isArray(row)) continue;
      const cells = row
        .map((cell) =>
          typeof cell === 'object' &&
          cell !== null &&
          typeof (cell as { text?: unknown }).text === 'string'
            ? stripTags((cell as { text: string }).text)
            : '',
        )
        .filter(Boolean);
      if (cells.length > 0) rows.push(cells.join(' | '));
    }
    return rows.length > 0 ? rows.join('\n') : null;
  }
  return null;
}

function chartVisual(element: CanvasElement): string {
  const data = (element.data ?? {}) as {
    labels?: unknown[];
    series?: unknown[][];
    legends?: unknown[];
  };
  const labels = (data.labels ?? []).map(String);
  const series = (data.series ?? []).map((values, index) => {
    const legend = typeof data.legends?.[index] === 'string' ? `${data.legends[index]}: ` : '';
    const pairs = (values ?? []).map((value, at) =>
      labels[at] !== undefined ? `${labels[at]} → ${String(value)}` : String(value),
    );
    return `${legend}${pairs.join('، ')}`;
  });
  const kind = typeof element.chartType === 'string' ? element.chartType : 'chart';
  return `[رسم بياني (${kind}): ${series.join(' | ') || 'بلا قيم'}]`;
}

function lineLength(element: CanvasElement): number {
  const start = Array.isArray(element.start) ? (element.start as number[]) : [0, 0];
  const end = Array.isArray(element.end) ? (element.end as number[]) : [0, 0];
  return Math.round(Math.hypot((end[0] ?? 0) - (start[0] ?? 0), (end[1] ?? 0) - (start[1] ?? 0)));
}

/**
 * W1: what the text leaves out, so the reviewer never reports a shown picture, chart
 * or drawing as missing. A picture is named by its book image id (the reviewer cannot
 * see it); a chart gives its values; drawn segments give their lengths, so a drawing
 * that contradicts its givens (equal segments drawn unequal) is visible.
 */
export function slideVisuals(elements: readonly CanvasElement[]): string[] {
  const visuals: string[] = [];
  const segments: number[] = [];
  let arrows = 0;
  let plainShapes = 0;
  for (const element of elements) {
    if (element.type === 'image') {
      const src = typeof element.src === 'string' ? element.src : '';
      const id = /\/(src_\d+)(?:_[^/]*)?\.[a-z]+$/i.exec(src)?.[1];
      // A guide answer drawing is stored as `guide_<n>_<sha8>.png` (owner, 17 Nov 2026).
      const guideFigure = /\/guide_\d+_[0-9a-f]{8}\.png$/i.test(src);
      visuals.push(
        id
          ? `[صورة من الكتاب معروضة: ${id}]`
          : guideFigure
            ? REVIEW_GUIDE_FIGURE_VISUAL
            : '[صورة معروضة]',
      );
    } else if (element.type === 'chart') {
      visuals.push(chartVisual(element));
    } else if (element.type === 'line') {
      const points = Array.isArray(element.points) ? (element.points as unknown[]) : [];
      if (points.includes('arrow')) arrows += 1;
      else segments.push(lineLength(element));
    } else if (element.type === 'shape' && !elementText(element)) {
      plainShapes += 1;
    }
  }
  if (segments.length > 0) {
    visuals.push(`[قطع مستقيمة مرسومة، أطوالها بالبكسل: ${segments.join('، ')}]`);
  }
  if (arrows > 0) visuals.push(`[أسهم مرسومة: ${arrows}]`);
  if (plainShapes > 0)
    visuals.push(`[أشكال مرسومة بلا نص (نقاط، مستطيلات، دوائر): ${plainShapes}]`);
  return visuals;
}

function whiteboardVisibleText(op: WhiteboardOp): string[] {
  switch (op.op) {
    case 'write':
      return [op.text];
    case 'equation':
      return ['LaTeX: ' + op.latex];
    case 'table':
      return op.rows.map((row) => row.join(' | '));
    case 'image':
      return op.alt ? [op.alt] : [];
    case 'connector':
      return op.label ? [op.label] : [];
    case 'transform':
      return op.text !== undefined
        ? [op.text]
        : op.latex !== undefined
          ? ['LaTeX: ' + op.latex]
          : [];
    default:
      return [];
  }
}

/** One Scene as the reviewer reads it. */
export function sceneToReviewSlide(
  scene: AppScene,
  context?: WhiteboardAcademicReviewContext,
  scenes: readonly AppScene[] = [scene],
): ReviewSlide {
  if (scene.type === 'whiteboard-episode' && isWhiteboardEpisodeContent(scene.content)) {
    const { program } = scene.content;
    const episode = whiteboardAcademicProjection(scene, scene.content, scenes, context);
    const board = whiteboardAcademicBoardLines(episode);
    const outline = context?.stageId === scene.stageId ? context.outline : null;
    const planned = outline?.outlines.find(
      (entry) => entry.id === scene.outlineId && entry.type === 'whiteboard-episode',
    );
    return {
      id: scene.id,
      order: scene.order,
      title: scene.title ?? program.title,
      sceneType: 'whiteboard-episode',
      contentRole: planned?.teachingRole ?? null,
      citedUnitIds: citedContentUnitIds(scene, outline),
      visibleText: clip(
        program.steps.flatMap(({ ops }) => ops.flatMap(whiteboardVisibleText)).join('\n'),
        REVIEW_SLIDE_TEXT_MAX_CHARS,
      ),
      narration: clip(
        program.steps.flatMap(({ sentences }) => sentences.map(({ text }) => text)).join('\n'),
        REVIEW_SLIDE_TEXT_MAX_CHARS,
      ),
      board,
      whiteboardEpisode: episode,
      ...(board.includes(WHITEBOARD_REVIEW_INPUT_PARTIAL) && {
        whiteboardInputPartial: true as const,
      }),
      bankQuiz: false,
    };
  }
  const content = (scene as { content?: Record<string, unknown> }).content;
  const visible: string[] = [];
  let questions: ReviewQuizQuestion[] | undefined;
  let visuals: string[] = [];
  let notYetSupported: string | undefined;
  if (content?.type === 'slide') {
    const canvas = content.canvas as { elements?: CanvasElement[] } | undefined;
    for (const element of canvas?.elements ?? []) {
      const text = elementText(element);
      if (text) visible.push(text);
    }
    visuals = slideVisuals(canvas?.elements ?? []);
  } else if (content?.type === 'quiz') {
    questions = ((content.questions as Array<Record<string, unknown>> | undefined) ?? []).map(
      (question) => ({
        question: typeof question.question === 'string' ? stripTags(question.question) : '',
        options: ((question.options as Array<Record<string, unknown>> | undefined) ?? []).map(
          (option) => ({
            value: String(option.value ?? ''),
            label: typeof option.label === 'string' ? stripTags(option.label) : '',
          }),
        ),
        answer: Array.isArray(question.answer) ? (question.answer as unknown[]).map(String) : [],
        explanation: typeof question.analysis === 'string' ? stripTags(question.analysis) : null,
      }),
    );
  } else if (content?.type === 'whiteboard-episode') {
    // Older invalid native records remain visible to the caller as unread.
    notYetSupported = REVIEW_WHITEBOARD_EPISODE_NOT_YET_SUPPORTED;
  }
  const narration = (scene.actions ?? [])
    .map((action) => action as { type?: unknown; text?: unknown })
    .filter((action) => action.type === 'speech' && typeof action.text === 'string')
    .map((action) => (action.text as string).trim())
    .filter(Boolean)
    .join('\n');
  // GTP DG4 B.11 item 5 (g5.v16 only): an annotate label is visible slide text.
  for (const label of annotationLabels(scene.actions)) visible.push(`Annotation: ${label}`);
  const role = (content as { contentRole?: unknown } | undefined)?.contentRole;
  const boardText = clip(
    lectureBoardLines(scene.actions)
      .map((line) =>
        line.kind === 'text'
          ? stripTags(line.value)
          : line.kind === 'latex'
            ? `LaTeX: ${line.value.trim()}`
            : line.value.trim(),
      )
      .filter(Boolean)
      .join('\n'),
    REVIEW_SLIDE_TEXT_MAX_CHARS,
  );
  return {
    id: scene.id,
    order: typeof scene.order === 'number' ? scene.order : 0,
    title: scene.title ?? '',
    sceneType: typeof content?.type === 'string' ? content.type : 'unknown',
    contentRole: typeof role === 'string' ? role : null,
    citedUnitIds: [...(scene.sourceContentUnitIds ?? [])],
    visibleText: clip(visible.join('\n'), REVIEW_SLIDE_TEXT_MAX_CHARS),
    narration: clip(narration, REVIEW_SLIDE_TEXT_MAX_CHARS),
    ...(questions ? { questions } : {}),
    ...(visuals.length > 0 ? { visuals } : {}),
    ...(boardText ? { board: boardText.split('\n') } : {}),
    bankQuiz: isBankQuizScene(scene as never),
    ...(notYetSupported ? { notYetSupported } : {}),
  };
}

export interface ReviewBook {
  sourceKind: PackageReviewInput['sourceKind'];
  units: ReviewBookUnit[];
  /**
   * D-8: the reviewer did not read the whole book — a unit was cut at
   * `REVIEW_UNIT_TEXT_MAX_CHARS`, later units were dropped at
   * `REVIEW_BOOK_TOTAL_MAX_CHARS`, or the PDF text was cut.
   */
  truncated: boolean;
}

/** The reviewed attempt's book text: its retained units, else its retained PDF text. */
export async function loadReviewBookUnits(
  queryable: Queryable,
  scope: { tenantId: string; attemptId: string },
): Promise<ReviewBook> {
  const rows = await readContentUnitsForAttempt(queryable, scope.attemptId, {
    tenantId: scope.tenantId,
  });
  if (rows.length > 0) {
    let total = 0;
    let truncated = false;
    const units: ReviewBookUnit[] = [];
    for (const row of rows) {
      const text = clip(row.normalizedText, REVIEW_UNIT_TEXT_MAX_CHARS);
      if (total + text.length > REVIEW_BOOK_TOTAL_MAX_CHARS) {
        truncated = true;
        break;
      }
      if (row.normalizedText.length > REVIEW_UNIT_TEXT_MAX_CHARS) truncated = true;
      total += text.length;
      units.push({ id: row.unitId, title: row.title, role: row.role, text });
    }
    return { sourceKind: 'content_units', units, truncated };
  }
  const source = await queryable.query<{ text: string }>(
    `SELECT text FROM teaching_package_source_contexts WHERE attempt_id = $1 AND tenant_id = $2`,
    [scope.attemptId, scope.tenantId],
  );
  const text = source.rows[0]?.text;
  if (typeof text === 'string' && text.trim()) {
    return {
      sourceKind: 'pdf_text',
      units: [
        { id: 'book', title: null, role: null, text: clip(text, REVIEW_BOOK_TOTAL_MAX_CHARS) },
      ],
      truncated: text.length > REVIEW_BOOK_TOTAL_MAX_CHARS,
    };
  }
  return { sourceKind: 'content_units', units: [], truncated: false };
}

// ── RV-1 (g5.v12 only): the book's own figures for the units the reviewer judges ──────

/**
 * The owner's cap: the book images (whole pages, or the crops when a lesson has none)
 * add at most about $0.60 to one review run, worst case (page-images contract §4.3,
 * 27 Nov 2026: a whole lesson's pages fit the first call; lesson 226's worst case was
 * about $0.52; RV-1 had $0.30 for crops). Every image token is priced at the highest
 * input or cache-write rate of either reviewer model (`reviewerImageTokenPriceUsd`),
 * times the two paid attempts one reviewer call may make (primary, then fallback; no
 * same-model retry).
 */
export const REVIEW_IMAGE_BUDGET_USD = 0.6;
export const REVIEW_IMAGE_ATTEMPTS_PER_CALL = 2;
/**
 * A hard ceiling on the image tokens of one review run, whatever the rate card says
 * (review 27 Nov: an underpriced `MODEL_RATE_CARD_OVERRIDES_JSON` entry must never
 * widen the budget). 60,000 is the budget at today's $5/M: about 23 pages of 1568 px.
 */
export const REVIEW_IMAGE_MAX_TOKENS_PER_RUN = 60_000;
/** The first (whole-package) call's share, so re-reviews always keep the rest. */
export const REVIEW_FIRST_CALL_IMAGE_SHARE = 2 / 3;
/**
 * Opus 5.5's high-resolution tier (Claude API reference: 2576 px on the long edge,
 * about 3.75 MP, up to about 4,784 tokens per image). A figure with no known size is
 * never sent (`loadReviewFigures`); this is the count of the largest image.
 */
export const REVIEW_IMAGE_TOKENS_UNKNOWN_SIZE = 4_784;
/**
 * Request-size guards (review 27 Nov 2026), so a figure never makes the provider refuse
 * the call: one figure at most 3.75 MB (5 MB as base64, the per-image limit) and 2000 px
 * on each side (the limit when a request holds more than 20 images); one call at most 20
 * figures and 20 MB of base64 (the request limit is 32 MB, the text included).
 */
export const REVIEW_FIGURE_MAX_BASE64_CHARS = 5_000_000;
export const REVIEW_FIGURE_MAX_SIDE_PX = 2_000;
export const REVIEW_CALL_MAX_FIGURES = 20;
export const REVIEW_CALL_MAX_FIGURE_BASE64_CHARS = 20_000_000;
/** Only these reach the reviewer (both providers read them; a GIF may be animated). */
const REVIEW_FIGURE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);

export type ReviewFigureMediaType = 'image/png' | 'image/jpeg' | 'image/webp';

/** One book figure as the reviewer sees it (RV-1). Never logged, never stored. */
export interface ReviewFigure {
  /** The id a slide's PICTURES line names (`src_3`), from the TE-minted file name. */
  name: string;
  unitIds: string[];
  pageNumber: number | null;
  mediaType: ReviewFigureMediaType;
  /** Base64, no `data:` prefix. */
  data: string;
  /** `estimateImageTokens` of its width and height. */
  tokens: number;
  /**
   * Page images (contract 27 Nov 2026): a whole book page (`page_<N>`), sent instead of
   * the crops on it. Absent on a crop.
   */
  kind?: 'page';
  /** A page: the crops (`src_N`) on it, which are never sent beside it. */
  covers?: string[];
  /** A page: its readable crops, sent instead when the page itself does not fit a call. */
  coveredFigures?: ReviewFigure[];
}

/** A linked figure the reviewer could not be shown (its unit is reviewed from text). */
export interface UnreadableReviewFigure {
  name: string;
  unitIds: string[];
  /** The book page it is on, when known (a page image may show it instead). */
  pageNumber?: number | null;
  /** A whole page that could not be read (its crops are sent instead). */
  kind?: 'page';
}

export interface ReviewFigureSet {
  figures: ReviewFigure[];
  /**
   * Linked figures whose file could not be read or did not match its checksum. A finding
   * that names one cannot be closed without it, and no retry cures it (a person decides).
   */
  unreadable: UnreadableReviewFigure[];
  /**
   * Linked figures no call may ever send (no known size, over 2000 px, over 5 MB, not
   * PNG/JPEG/WebP). Nothing was ever read from them, so they never hold a finding open.
   */
  unsendable?: UnreadableReviewFigure[];
  /** The Stage's figures could not be listed at all (a figure a finding names is unread). */
  loadFailed?: boolean;
  /**
   * Review MEDIUM-B: the Stage has a page index that could not be read, so whether a page
   * a finding names exists is unknown: it stays unread, like a crop under `loadFailed`.
   */
  pagesUnknown?: boolean;
}

/**
 * An ESTIMATE of one image's input tokens, the larger of the two reviewer providers'
 * documented rules: Claude Opus 5.5 (high-resolution tier) scales an image to at most
 * 2576 px on its long edge and about 3.75 MP, then counts width × height / 750, at most
 * about 4,784; OpenAI (high detail; GPT-6 Sol's rule is assumed the same) fits it in
 * 2048 px, scales its short side to at most 768 px, and counts 85 + 170 per 512-px tile.
 * No provider call: the real count is only known from the ledger after a paid call.
 */
export function estimateImageTokens(width?: number | null, height?: number | null): number {
  if (!width || !height || width <= 0 || height <= 0) return REVIEW_IMAGE_TOKENS_UNKNOWN_SIZE;
  const a = Math.min(1, 2576 / Math.max(width, height), Math.sqrt(3_750_000 / (width * height)));
  const anthropic = Math.min(
    REVIEW_IMAGE_TOKENS_UNKNOWN_SIZE,
    Math.ceil((width * a * (height * a)) / 750),
  );
  const fit = Math.min(1, 2048 / Math.max(width, height));
  const short = Math.min(1, 768 / Math.min(width * fit, height * fit));
  const tiles = Math.ceil((width * fit * short) / 512) * Math.ceil((height * fit * short) / 512);
  return Math.max(anthropic, 85 + 170 * tiles);
}

/** The same `src_N` the slide's PICTURES line reads from an image's file name. */
const FIGURE_NAME = /\/(src_\d+)(?:_[^/]*)?\.[a-z]+$/i;

/**
 * The book figures linked to `unitIds` (`null`: every book figure of the Stage), read
 * back through the existing crop reader (`readSourceVisualDataUrl`: only the reviewed
 * Stage's media directory, checked against the manifest checksum). These are the figures
 * the generation selected and materialized (`sourceVisuals`); a teacher-guide answer
 * drawing (no unit, `guide_<n>` file) is never one, and neither is a path of another
 * Stage. FAIL-SOFT: a figure whose file cannot be read is listed in `unreadable`, one no
 * call may send (no known size, a request-size guard, another type) in `unsendable`, and
 * its unit is reviewed from its text, as before.
 */
export async function loadReviewFigures(
  sourceVisuals: readonly SourceVisualManifestEntry[] | null | undefined,
  unitIds: ReadonlySet<string> | null,
  options: { stageId?: string } = {},
  read: typeof readSourceVisualDataUrl = readSourceVisualDataUrl,
): Promise<ReviewFigureSet> {
  const figures: ReviewFigure[] = [];
  const unreadable: UnreadableReviewFigure[] = [];
  const unsendable: UnreadableReviewFigure[] = [];
  const stagePrefix = options.stageId ? `/api/classroom-media/${options.stageId}/media/` : null;
  for (const entry of sourceVisuals ?? []) {
    const figureUnits = (entry.sourceContentUnitIds ?? []).map(String);
    if (figureUnits.length === 0) continue;
    if (unitIds && !figureUnits.some((id) => unitIds.has(id))) continue;
    const name = FIGURE_NAME.exec(entry.servingPath)?.[1];
    if (!name || (stagePrefix && !entry.servingPath.startsWith(stagePrefix))) continue;
    const sized =
      typeof entry.width === 'number' &&
      typeof entry.height === 'number' &&
      entry.width > 0 &&
      entry.height > 0 &&
      Math.max(entry.width, entry.height) <= REVIEW_FIGURE_MAX_SIDE_PX;
    const pageNumber = entry.pageNumber ?? null;
    if (!sized) {
      unsendable.push({ name, unitIds: figureUnits, pageNumber });
      continue;
    }
    const dataUrl = await read(entry.servingPath, { sha256: entry.sha256 }).catch(() => undefined);
    const parsed = dataUrl ? /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
    if (!parsed) {
      unreadable.push({ name, unitIds: figureUnits, pageNumber });
      continue;
    }
    if (
      !REVIEW_FIGURE_TYPES.has(parsed[1]!) ||
      parsed[2]!.length > REVIEW_FIGURE_MAX_BASE64_CHARS
    ) {
      unsendable.push({ name, unitIds: figureUnits, pageNumber });
      continue;
    }
    figures.push({
      name,
      unitIds: figureUnits,
      pageNumber: entry.pageNumber ?? null,
      mediaType: parsed[1] as ReviewFigureMediaType,
      data: parsed[2]!,
      tokens: estimateImageTokens(entry.width, entry.height),
    });
  }
  return { figures, unreadable, unsendable };
}

/** Page images (contract 27 Nov 2026): a whole page's name in the labels and the evidence. */
export function pageFigureName(pageNumber: number): string {
  return `page_${pageNumber}`;
}

/** Whether a book-image name is a whole page's (`page_<N>`), not a crop's (`src_N`). */
function isPageName(name: string): boolean {
  return /^page_\d+$/.test(name);
}

/** One stored page, where the reviewed Stage serves it (`readStageSourcePages`). */
export interface ReviewPageSource {
  pageNumber: number;
  servingPath: string;
  sha256: string;
  width: number;
  height: number;
  unitIds: readonly string[];
}

/**
 * Page images (contract 27 Nov 2026, §4.3): the Stage's whole book pages REPLACE the crops
 * on them, so nothing is sent twice; a crop whose page has no readable image stays, as
 * the fallback. Each page names the crops it holds (`covers`), so a slide's `src_N` and a
 * finding's «[الشكل src_N]» map to it. Pages are read through the same checksum-verified
 * reader as the crops. A page that cannot be read is listed unread (a finding read from it
 * cannot be confirmed); one no call may send is never sendable; their crops stay. `null`
 * or no page: the crops' set as it is.
 */
export async function withReviewPages(
  set: ReviewFigureSet,
  pages: readonly ReviewPageSource[] | null,
  read: typeof readSourceVisualDataUrl = readSourceVisualDataUrl,
): Promise<ReviewFigureSet> {
  if (!pages || pages.length === 0) return set;
  const shown = new Map<number, ReviewFigure>();
  const unreadable: UnreadableReviewFigure[] = [];
  const unsendable: UnreadableReviewFigure[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const name = pageFigureName(page.pageNumber);
    const listed = {
      name,
      unitIds: [...page.unitIds],
      pageNumber: page.pageNumber,
      kind: 'page' as const,
    };
    if (Math.max(page.width, page.height) > REVIEW_FIGURE_MAX_SIDE_PX) {
      unsendable.push(listed);
      continue;
    }
    const dataUrl = await read(page.servingPath, { sha256: page.sha256 }).catch(() => undefined);
    const parsed = dataUrl ? /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
    if (!parsed) {
      unreadable.push(listed);
      continue;
    }
    if (parsed[1] !== 'image/jpeg' || parsed[2]!.length > REVIEW_FIGURE_MAX_BASE64_CHARS) {
      unsendable.push(listed);
      continue;
    }
    shown.set(page.pageNumber, {
      name,
      unitIds: [...page.unitIds],
      pageNumber: page.pageNumber,
      mediaType: 'image/jpeg',
      data: parsed[2]!,
      tokens: estimateImageTokens(page.width, page.height),
      kind: 'page',
      covers: [],
    });
  }
  /** The shown page a crop is on: it takes the crop's name and units. */
  const coveredBy = (
    crop: { name: string; unitIds: readonly string[] },
    pageNumber?: number | null,
  ) => {
    const page = pageNumber ? shown.get(pageNumber) : undefined;
    if (!page) return false;
    page.covers!.push(crop.name);
    for (const id of crop.unitIds) if (!page.unitIds.includes(id)) page.unitIds.push(id);
    return true;
  };
  const crops = set.figures.filter((figure) => {
    if (!coveredBy(figure, figure.pageNumber)) return true;
    // Its page shows it; kept on the page as the cheaper fallback (`pickReviewFigures`).
    const page = shown.get(figure.pageNumber!)!;
    page.coveredFigures = [...(page.coveredFigures ?? []), figure];
    return false;
  });
  const unreadCrops = set.unreadable.filter((figure) => !coveredBy(figure, figure.pageNumber));
  const unsendableCrops = (set.unsendable ?? []).filter(
    (figure) => !coveredBy(figure, figure.pageNumber),
  );
  return {
    figures: [...shown.values(), ...crops],
    unreadable: [...unreadable, ...unreadCrops],
    unsendable: [...unsendable, ...unsendableCrops],
    ...(set.loadFailed ? { loadFailed: true } : {}),
  };
}

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function westernDigits(digits: string): string {
  return digits
    .split('')
    .map((digit) => {
      const index = ARABIC_INDIC_DIGITS.indexOf(digit);
      return index >= 0 ? String(index) : digit;
    })
    .join('')
    .replace(/^0+(?=\d)/, '');
}

/**
 * Page images: every whole page a finding's book quote names, as `page_<N>` -- ONLY the
 * v12 rubric's bracketed «[الصفحة N]» (Arabic-Indic digits too). Review of 97cc78c3..4f6f8ddb
 * (H-1): a page number the book itself prints («تمرين صفحة 45») is book text, never a
 * name.
 */
export function namedPages(quote: string | null | undefined): string[] {
  const names = new Set<string>();
  // LOW: «[صفحة N]» too (with or without «ال»); the brackets stay required.
  const pattern = /\[\s*(?:ال)?صفحة\s*([0-9٠-٩]+)\s*\]/g;
  for (let match = pattern.exec(quote ?? ''); match; match = pattern.exec(quote ?? '')) {
    names.add(pageFigureName(Number(westernDigits(match[1]!))));
  }
  return [...names];
}

/** Every book image a finding's quote names: its crops (`src_N`) and its pages (`page_N`). */
export function namedBookImages(quote: string | null | undefined): string[] {
  return [...namedFigures(quote), ...namedPages(quote)];
}

/**
 * Every `src_N` a finding's book quote names (the v12 rubric's «[الشكل src_N]»), in the
 * form the figures carry: any case, `src_3`, `src-3` or `src 3`, Arabic-Indic digits too.
 */
export function namedFigures(quote: string | null | undefined): string[] {
  const names = new Set<string>();
  const pattern = /src[\s_-]?([0-9٠-٩]+)/gi;
  for (let match = pattern.exec(quote ?? ''); match; match = pattern.exec(quote ?? '')) {
    names.add(`src_${westernDigits(match[1]!)}`);
  }
  return [...names];
}

/** The units a call judges: every slide's on a first review, the focused ones' on a re-review. */
export function judgedUnitIds(
  slides: readonly Pick<ReviewSlide, 'id' | 'citedUnitIds'>[],
  focusIds?: ReadonlySet<string>,
): Set<string> {
  const judged = focusIds ? slides.filter((slide) => focusIds.has(slide.id)) : slides;
  return new Set(judged.flatMap((slide) => slide.citedUnitIds.map(String)));
}

/**
 * What one call could show of the figures it wanted (names only), sorted by whether a
 * fresh review run could cure it (RV-4: a re-check without the evidence is no proof).
 */
export interface ReviewFigureEvidence {
  /** Sent with the call. */
  sent: string[];
  /**
   * CURABLE: readable, not sent because this run's budget ran out or the run may send
   * none (a resumed run). A fresh first run (Regenerate flagged) sends them.
   */
  held: string[];
  /**
   * NOT CURABLE: wanted but unreadable (a read or checksum failure, the figures could not
   * be listed, or the provider refused them), or more than one call can ever carry (over
   * 20 figures, 20 MB or a whole run's budget). No retry cures these: a person decides.
   */
  unreadable: string[];
  /** Never sendable (`ReviewFigureSet.unsendable`): nothing was read from them; no hold. */
  unsendable: string[];
}

/** A book image's own name, and the crops it covers when it is a whole page. */
function namesOf(figure: Pick<ReviewFigure, 'name' | 'covers'>): string[] {
  return [figure.name, ...(figure.covers ?? [])];
}

/**
 * Whether a call wants one book image: one of its judged units' (`unitIds`), one a
 * finding names (`alsoNames`, a page by a crop it covers too), or -- on the first review
 * (`allPages`) -- any whole page of the lesson.
 */
function wantsBookImage(
  unitIds: ReadonlySet<string>,
  alsoNames: readonly string[],
  allPages: boolean,
) {
  const named = new Set(alsoNames);
  return (figure: {
    name: string;
    unitIds: readonly string[];
    kind?: 'page';
    covers?: readonly string[];
  }) =>
    (allPages && figure.kind === 'page') ||
    named.has(figure.name) ||
    (figure.covers ?? []).some((name) => named.has(name)) ||
    figure.unitIds.some((id) => unitIds.has(id));
}

/**
 * Pick one call's figures within `tokenCap`, in manifest order (a figure that does not
 * fit is left out, a smaller later one may still fit), at most `REVIEW_CALL_MAX_FIGURES`
 * and `REVIEW_CALL_MAX_FIGURE_BASE64_CHARS`. A call wants the figures of its judged
 * units and every figure `alsoNames` lists (the figures the slide's findings were read
 * from). `evidence` says what it could not show, and whether a fresh run would cure it:
 * `freshRunBudget` is what a fresh first run may send in all (`reviewImageTokenBudget`).
 *
 * Page images (contract 27 Nov 2026): `allPages` (the first review) wants every whole
 * page of the lesson; a page is also wanted when a name it `covers` is. Each evidence
 * list names a page together with the crops it covers, so a finding read from a crop on
 * a held page is held too.
 */
export function pickReviewFigures(
  set: ReviewFigureSet,
  unitIds: ReadonlySet<string>,
  tokenCap: number,
  alsoNames: readonly string[] = [],
  freshRunBudget: number = REVIEW_IMAGE_MAX_TOKENS_PER_RUN,
  options: { allPages?: boolean } = {},
): { figures: ReviewFigure[]; tokens: number; held: number; evidence: ReviewFigureEvidence } {
  const wants = wantsBookImage(unitIds, alsoNames, options.allPages === true);
  const wanted = set.figures.filter(wants);
  // A call whose wanted figures no fresh run could carry holds some on every run: those
  // holds are not curable (a retry would pay again and again for the same hold).
  const fitsOneRun =
    wanted.length <= REVIEW_CALL_MAX_FIGURES &&
    wanted.reduce((sum, figure) => sum + figure.data.length, 0) <=
      REVIEW_CALL_MAX_FIGURE_BASE64_CHARS &&
    wanted.reduce((sum, figure) => sum + figure.tokens, 0) <= freshRunBudget;
  const figures: ReviewFigure[] = [];
  let tokens = 0;
  let chars = 0;
  const place = (figure: ReviewFigure): boolean => {
    if (
      !figure.data ||
      tokens + figure.tokens > tokenCap ||
      figures.length >= REVIEW_CALL_MAX_FIGURES ||
      chars + figure.data.length > REVIEW_CALL_MAX_FIGURE_BASE64_CHARS
    ) {
      return false;
    }
    figures.push(figure);
    tokens += figure.tokens;
    chars += figure.data.length;
    return true;
  };
  for (const figure of wanted) {
    if (place(figure)) continue;
    // Review of 97cc78c3..4f6f8ddb (LOW): a whole page that does not fit still sends the
    // cheaper crops it covers, each one that fits.
    for (const crop of figure.coveredFigures ?? []) place(crop);
  }
  const sentNames = new Set(figures.map((figure) => figure.name));
  const sent = new Set(figures.flatMap(namesOf));
  const notSent = wanted
    .filter((figure) => !sentNames.has(figure.name))
    .flatMap(namesOf)
    .filter((name) => !sent.has(name));
  const known = new Set([
    ...set.figures.flatMap(namesOf),
    ...set.unreadable.map((figure) => figure.name),
    ...(set.unsendable ?? []).map((figure) => figure.name),
  ]);
  // No fresh run may send any figure (no reviewer price): nothing could ever be seen.
  const neverSent = freshRunBudget <= 0;
  const unreadable = [
    ...set.unreadable.filter(wants).map((figure) => figure.name),
    ...(fitsOneRun || neverSent ? [] : notSent),
    // A figure a finding names that the Stage's book figures do not hold (they could not
    // be listed, or the name is not among them) was never seen: unread, never closed by
    // this re-check. The set holds EVERY book figure of the Stage (`loadStageFigures`).
    // Review H-1: a PAGE name the Stage does not hold (no page index at all, or a page
    // outside the stored set) names nothing -- never unread, never a hold. MEDIUM-B: only
    // when the listing succeeded; under a failed listing or an unreadable page index the
    // page may exist, so it stays unread, like a crop.
    ...alsoNames.filter(
      (name) =>
        !known.has(name) &&
        (!isPageName(name) || set.loadFailed === true || set.pagesUnknown === true),
    ),
  ];
  return {
    figures,
    tokens,
    // NIT: the wanted images not sent (a page's crops sent in its place never count).
    held: wanted.filter((figure) => !sentNames.has(figure.name)).length,
    evidence: {
      sent: [...sent],
      held: fitsOneRun && !neverSent ? notSent : [],
      unreadable: [...new Set(unreadable)],
      unsendable: [
        ...(set.unsendable ?? []).filter(wants).map((figure) => figure.name),
        ...(neverSent ? notSent : []),
      ],
    },
  };
}

/**
 * RV-1/RV-4 (review 27 Nov 2026): whether one re-check of a slide can still be sent
 * every readable figure it wants out of `tokensLeft`, so the fix loop never pays for a
 * regeneration whose re-check would hold them back (a curable hold costs nothing then:
 * the next fresh run takes it). Wanted figures no fresh run may carry are not a budget
 * question (those holds are not curable), so they never block.
 */
export function figureRoomFor(
  set: ReviewFigureSet,
  unitIds: ReadonlySet<string>,
  alsoNames: readonly string[],
  tokensLeft: number,
  freshRunBudget: number,
  options: { cropsSuffice?: boolean } = {},
): boolean {
  const wanted = set.figures.filter(wantsBookImage(unitIds, alsoNames, false));
  const tokens = wanted.reduce((sum, figure) => sum + figure.tokens, 0);
  const chars = wanted.reduce((sum, figure) => sum + figure.data.length, 0);
  const fitsOneRun =
    wanted.length <= REVIEW_CALL_MAX_FIGURES &&
    chars <= REVIEW_CALL_MAX_FIGURE_BASE64_CHARS &&
    tokens <= freshRunBudget;
  if (wanted.length === 0 || !fitsOneRun) return true;
  // Review LOW: a whole page that does not fit is sent as its cheaper crops
  // (`pickReviewFigures`), so the room is priced with them too -- only when the crops
  // suffice (`cropsSuffice`: no finding of the slide is HIGH or names a page). Otherwise
  // the held page would hold the finding again after a paid regeneration.
  if (options.cropsSuffice !== true) return tokens <= tokensLeft;
  const cheapest = wanted.reduce((sum, figure) => {
    const crops = figure.coveredFigures ?? [];
    const cropTokens = crops.reduce((total, crop) => total + crop.tokens, 0);
    return sum + (crops.length > 0 ? Math.min(figure.tokens, cropTokens) : figure.tokens);
  }, 0);
  return tokens <= tokensLeft || cheapest <= tokensLeft;
}

// Never turn evidence gaps into academic errors or automated rewrites.
export function teacherReviewSummary(summary: string, slides: readonly ReviewSlide[]) {
  const partial = slides
    .filter((s) => s.whiteboardEpisode && s.board?.includes(WHITEBOARD_REVIEW_INPUT_PARTIAL))
    .map((s) => s.order);
  if (!partial.length) return summary;
  const notice =
    'للمعلّم — راجع المشاهد ' +
    partial.slice(0, 30).join('، ') +
    (partial.length > 30 ? ' وغيرها' : '') +
    ' يدويًا. لم تصل كل الأدلة إلى المراجع الآلي.';
  return notice + '\n' + summary;
}

/** Scenes in display order. */
export function reviewSlidesOf(
  scenes: readonly AppScene[],
  context?: WhiteboardAcademicReviewContext,
  includeTeachingNotes = false,
): ReviewSlide[] {
  return [...scenes]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((scene) => {
      const slide = sceneToReviewSlide(scene, context, scenes);
      if (includeTeachingNotes && context && slide.whiteboardEpisode && slide.board) {
        const notes = teachingReviewNotes(scene, context, slide.whiteboardEpisode);
        const board = [
          ...(slide.whiteboardInputPartial
            ? whiteboardAcademicBoardLines(slide.whiteboardEpisode, true)
            : slide.board),
          ...notes,
        ];
        return {
          ...slide,
          // Keep auto-repair eligibility conservative even if the private prompt fits.
          board,
          ...(slide.whiteboardInputPartial && !board.includes(WHITEBOARD_REVIEW_INPUT_PARTIAL)
            ? { restoredBoardEvidence: true as const }
            : {}),
          ...(notes.includes(WHITEBOARD_REVIEW_INPUT_PARTIAL)
            ? { whiteboardInputPartial: true as const }
            : {}),
        };
      }
      return slide;
    });
}

/**
 * A slide's material as the review last saw it (title, content, actions — the
 * same material the fix loop's "slide changed" guard compares). Stored on each
 * finding when a review finishes, so the flagged-slide regeneration can leave
 * out a slide a person edited since (15 Nov 2026). Content only: a scene
 * revision counter also moves on a save that changed nothing. The Agent API's
 * `reviewed_scene_digest` is this digest, so its per-finding `stale` keeps working.
 *
 * Review of 7d7dddc6 (MEDIUM-2), the rule: an edit is any change to the scene, ignoring
 * GEOMETRY only -- each canvas element's `left`, `top`, `width`, `height` and `rotate`
 * (groups' elements too) are left out, so a layout-only change (an auto-height autosave, a
 * moved box) is no edit. Everything else a teacher edits stays in: every action
 * (whiteboard drawing, narration text, voice and speed), every image source, the HTML with
 * its styles and sub- or superscript. Narration AUDIO stays out as before (each speech
 * action's `audioId`, `audioUrl`, `audioProvenance`, `audioInvalidated`): voicing a slide
 * is no edit of it.
 */
export function sceneEditDigest(scene: AppScene): string {
  // Review of ef78fd7a/4bc87796 (MEDIUM-A): canonical, so a slide built in memory (a
  // voiced scene) and the same slide read back from JSONB (which reorders keys) agree.
  // A digest stored before this differs once; nothing is approved in production yet.
  return createHash('sha256')
    .update(
      canonicalJson({
        title: scene.title,
        content: withoutGeometry(scene.content),
        actions: withoutNarrationAudio(scene).actions,
      }),
    )
    .digest('base64url')
    .slice(0, 22);
}

/** The element fields that place an element, and nothing else (review of 7d7dddc6). */
const GEOMETRY_FIELDS: ReadonlySet<string> = new Set(['left', 'top', 'width', 'height', 'rotate']);

/** A Scene's content with every canvas element's geometry fields left out. */
function withoutGeometry(content: unknown): unknown {
  const canvas = (content as { canvas?: { elements?: unknown } } | null | undefined)?.canvas;
  if (!canvas || !Array.isArray(canvas.elements)) return content;
  const strip = (element: unknown): unknown => {
    if (!element || typeof element !== 'object' || Array.isArray(element)) return element;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(element as Record<string, unknown>)) {
      if (GEOMETRY_FIELDS.has(key)) continue;
      out[key] = key === 'elements' && Array.isArray(value) ? value.map(strip) : value;
    }
    return out;
  };
  return {
    ...(content as Record<string, unknown>),
    canvas: { ...canvas, elements: canvas.elements.map(strip) },
  };
}

/** JSON with every object's keys in sorted order (arrays keep theirs), `undefined` dropped. */
export function canonicalJson(value: unknown): string {
  const sorted = (input: unknown): unknown => {
    if (Array.isArray(input))
      return input.map((item) => (item === undefined ? null : sorted(item)));
    if (input === null || typeof input !== 'object') return input;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input as Record<string, unknown>).sort()) {
      const item = (input as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = sorted(item);
    }
    return out;
  };
  return JSON.stringify(sorted(value)) ?? 'null';
}

/**
 * A-34b (27 Nov 2026): the WHOLE Stage as the package reviewer reads it -- the digest of
 * the review input itself (`reviewSlidesOf`, the exact slides every reviewer call is
 * built from), in slide order. A verdict stays fresh while this is unchanged.
 *
 * It covers the slide SEQUENCE -- each slide's id in its place (a reorder, an added or a
 * deleted slide all change it) -- and, per slide: title, scene type, content role, cited
 * units, the visible text (text boxes, shape text, LaTeX, table cells; tags out as
 * `stripTags` reads them, so `10<sup>3</sup>` stays «10 3»; clipped where the
 * reviewer's copy is), the narration text, a quiz's questions, options, answers and
 * explanations, pictures by book image id, charts by their values, drawn line lengths,
 * arrow and text-free shape counts, and the bank-quiz flag.
 *
 * It ignores what the reviewer never reads: the stored `order` numbers themselves (a
 * renumbering that moves no slide stays fresh), element positions and sizes (so a text
 * auto-height pass, or any layout-only move of a text box, picture or shape, stays fresh),
 * styles and markup around the same words, narration audio references, alignment
 * baselines, and every other field of the Scene. (A tag added INSIDE a word -- a coloured
 * letter -- reads as a space, so it counts as a change: one extra review, failing safe.)
 */
export function reviewInputDigest(
  scenes: readonly AppScene[],
  context?: WhiteboardAcademicReviewContext,
): string {
  // Ties in `order` are broken by id, so every reader of the Stage gives one sequence.
  const ordered = [...scenes].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  // The sequence is the array; the order numbers are dropped (review LOW).
  const slides = reviewSlidesOf(ordered, context).map(({ order: _order, ...slide }) => slide);
  return createHash('sha256').update(canonicalJson(slides)).digest('base64url').slice(0, 32);
}

/** Review MEDIUM-2: one slide's review input (`reviewInputDigest`'s material, one slide). */
export function slideInputDigest(
  scene: AppScene,
  context?: WhiteboardAcademicReviewContext,
  scenes: readonly AppScene[] = [scene],
): string {
  const { order: _order, ...slide } = sceneToReviewSlide(scene, context, scenes);
  return createHash('sha256').update(canonicalJson(slide)).digest('base64url').slice(0, 22);
}

/** Review MEDIUM-2: the baseline a first answer or a verdict records of the slides it read. */
export function reviewBaselineOf(
  scenes: readonly AppScene[],
  context?: WhiteboardAcademicReviewContext,
): ReviewBaseline {
  const ordered = [...scenes].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return {
    digest: reviewInputDigest(ordered, context),
    sequence: ordered.map((scene) => scene.id),
    slides: Object.fromEntries(
      ordered.map((scene) => [scene.id, slideInputDigest(scene, context, ordered)]),
    ),
  };
}

/**
 * Review MEDIUM-2: whether a run that did not ask for the first answer starts from the
 * slides its baseline read -- the same slides in the same sequence, and each one the same
 * review input. A slide an earlier run of this review rewrote (a resume after a fix) is
 * compared instead with the digest that run recorded on its findings after the fix
 * (`rewritten`: slide id → that finding digest, a `sceneEditDigest`; review of 9009dfc4,
 * LOW-B), so an edit made on it since is caught too; none recorded fails closed. No
 * baseline (a row from before A-34): no.
 */
export function startsFromBaseline(
  baseline: ReviewBaseline | null,
  scenes: readonly AppScene[],
  rewritten: ReadonlyMap<string, string | undefined>,
  context?: WhiteboardAcademicReviewContext,
): boolean {
  if (!baseline) return false;
  const now = reviewBaselineOf(scenes, context);
  if (now.sequence.length !== baseline.sequence.length) return false;
  if (now.sequence.some((id, index) => baseline.sequence[index] !== id)) return false;
  if (rewritten.size === 0) return now.digest === baseline.digest;
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  return now.sequence.every((id) =>
    rewritten.has(id)
      ? rewritten.get(id) !== undefined && sceneEditDigest(byId.get(id)!) === rewritten.get(id)
      : now.slides[id] === baseline.slides[id],
  );
}
