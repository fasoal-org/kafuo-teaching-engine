import {
  isWhiteboardEpisodeContent,
  whiteboardCueOrderViolations,
  whiteboardBoardLinksError,
  whiteboardBoardViewError,
  whiteboardCueSpans,
  whiteboardMarkSelectors,
  diagnoseWhiteboardEpisode,
  type WhiteboardFieldFailure,
  type WhiteboardProgramStep,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardOpKind,
} from '@openmaic/dsl';
import {
  parseActionsAndReportsFromStructuredOutput,
  type ScientificIssueReportInput,
} from './action-parser.js';
import { parseJsonResponseWithInfo } from './json-repair.js';
import { findInternalLeaks } from './learner-facing.js';

export type WhiteboardWriterFailureCode =
  | 'WHITEBOARD_WRITER_PROMPT_UNAVAILABLE'
  | 'WHITEBOARD_WRITER_INVALID_JSON'
  | 'WHITEBOARD_WRITER_INVALID_PROGRAM'
  | 'WHITEBOARD_NARRATION_ORDER'
  | 'WHITEBOARD_WRITER_WRONG_EPISODE'
  | 'WHITEBOARD_WRITER_UNAPPROVED_IMAGE'
  | 'WHITEBOARD_WRITER_INVALID_REPORT'
  | 'WHITEBOARD_WRITER_INTERNAL_LEAK';

export class WhiteboardWriterError extends Error {
  constructor(
    readonly code: WhiteboardWriterFailureCode,
    readonly path: string,
    detail: string,
    readonly failure?:
      | WhiteboardFieldFailure
      | {
          subReason:
            | 'PATCH_ANCHOR_COUNT_CHANGED'
            | 'PATCH_PROTECTED_VALUE_CHANGED'
            | 'PATCH_INDEX_NOT_EDITABLE'
            | 'PATCH_DUPLICATE_INDEX'
            | 'PATCH_SHAPE_INVALID';
          field: 'text' | 'index' | 'edits';
          row?: number;
        },
  ) {
    super(detail);
    this.name = 'WhiteboardWriterError';
  }
}

export interface WhiteboardEpisodeParseOptions {
  readonly episodeId: string;
  readonly language: string;
  /** Set only after the server-owned semantic-mark compiler runs. */
  readonly penGestures?: boolean;
  /** Set only after the trusted guided-board placement step. */
  readonly guidedBoard?: boolean;
  /** Set only after the trusted placement step stored the sources of new content. */
  readonly boardLinks?: boolean;
  /** Only the linked board placement pass may supply a revision. */
  readonly boardRevision?: 2;
  /** The trusted placement step may store the measured view of the board. */
  readonly boardView?: boolean;
  readonly predecessorObjectIds?: readonly string[];
  readonly approvedSourceRefs?: ReadonlySet<string>;
  readonly allowedReportUnitIds?: ReadonlySet<string>;
  readonly scientificIssueReporting?: boolean;
  readonly normalizeText?: (text: string) => string;
  readonly normalizeLatex?: (latex: string) => string;
  readonly hasDeliveryLeak?: (text: string) => boolean;
}

export interface ParsedWhiteboardEpisode {
  content: WhiteboardEpisodeContent;
  scientificIssueReports: ScientificIssueReportInput[];
}

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const OP_FIELDS = {
  write: ['id', 'x', 'y', 'text', 'size', 'color', 'anchor', 'underline'],
  line: ['id', 'x1', 'y1', 'x2', 'y2', 'color', 'width', 'arrow', 'dash'],
  rect: ['id', 'x', 'y', 'w', 'h', 'color', 'width', 'fill'],
  ellipse: ['id', 'cx', 'cy', 'rx', 'ry', 'rotate', 'color', 'width', 'fill'],
  path: ['id', 'd', 'color', 'width', 'fill', 'arrow', 'dash'],
  erase: ['ids', 'region', 'all'],
  widget: ['id', 'kind', 'params', 'expect'],
  equation: ['id', 'x', 'y', 'latex', 'size', 'color', 'anchor'],
  table: ['id', 'x', 'y', 'rows', 'size', 'color'],
  connector: ['id', 'from', 'to', 'relation', 'label', 'color', 'width', 'arrow', 'dash'],
  transform: ['target', 'kind', 'text', 'latex', 'dx', 'dy'],
  image: ['id', 'x', 'y', 'w', 'h', 'src', 'alt', 'crop'],
  refer: ['ids'],
  spotlight: ['target', 'focus'],
  laser: ['target', 'focus', 'part'],
  mark: ['id', 'style', 'target', 'to', 'persistence', 'sourceStep', 'targets', 'destinations'],
} as const satisfies Record<WhiteboardOpKind, readonly string[]>;

function invalid(path: string, detail: string, failure?: WhiteboardFieldFailure): never {
  throw new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', path, detail, failure);
}

function checkKeys(row: Fields, keys: readonly string[], path: string): void {
  if (Object.keys(row).some((key) => !keys.includes(key))) {
    invalid(path, 'Contains a field outside the episode contract');
  }
}

function reserveId(pool: Set<string>, item: unknown): void {
  if (record(item) && typeof item.id === 'string') pool.add(item.id);
}

function supplyId(row: Fields, pool: Set<string>, base: string): void {
  if (row.id !== undefined) return;
  let id = base;
  let suffix = 2;
  while (pool.has(id)) id = base + '-' + suffix++;
  pool.add(id);
  row.id = id;
}

// The wire payload has one source of speech. Keep supporting older responses,
// but never overwrite contradictory narration or discard malformed sentences.
function hydrateSay(step: Fields): void {
  if (!Array.isArray(step.sentences)) return;
  const texts: string[] = [];
  for (const sentence of step.sentences) {
    if (!record(sentence) || typeof sentence.text !== 'string') return;
    texts.push(sentence.text);
  }
  const say = texts.join(' ');
  const spaces = (text: string) => text.trim().replace(/\s+/gu, ' ');
  if (
    step.say === undefined ||
    (typeof step.say === 'string' && spaces(step.say) === spaces(say))
  ) {
    step.say = say;
  }
}

// The strict shape check already resolved every anchor. An omitted occurrence
// can default to a word that has passed. Only one later match in that same
// sentence can disambiguate it. Never move an op or change explicit timing.
function resolveImplicitCueOrder(step: WhiteboardProgramStep): void {
  let previous: { sentenceId: string; start: number; end: number } | undefined;
  const sentences = new Map(step.sentences.map(({ id, text }) => [id, text]));
  for (const { cue } of step.ops) {
    if (!cue) continue;
    const spans = whiteboardCueSpans(sentences.get(cue.sentenceId)!, cue.text);
    let current = spans[(cue.occurrence ?? 1) - 1]!;
    const prior = previous;
    if (
      prior &&
      prior.sentenceId === cue.sentenceId &&
      cue.occurrence === undefined &&
      (current.start < prior.start || current.end < prior.end)
    ) {
      const next = spans.findIndex((span) => span.start >= prior.start && span.end >= prior.end);
      if (next < 0 || next !== spans.length - 1 || spans[next]!.start < prior.end) return;
      cue.occurrence = next + 1;
      current = spans[next]!;
    }
    previous = { sentenceId: cue.sentenceId, ...current };
  }
}

// A single sentence is the only legal owner of its step's cues. Leave
// explicit IDs untouched, and let C1 validate the text and occurrence.
function hydrateSingleSentenceCue(step: Fields, op: Fields): void {
  if (!record(op.cue) || op.cue.sentenceId !== undefined) return;
  if (!Array.isArray(step.sentences) || step.sentences.length !== 1) return;
  const sentence = step.sentences[0];
  if (record(sentence) && typeof sentence.id === 'string') op.cue.sentenceId = sentence.id;
}

export function compileSpokenInk(step: Fields, index: number, reserved: Set<string>) {
  if (!Array.isArray(step.sentences) || !step.sentences.some((s) => record(s) && 'parts' in s))
    return;
  const fail = (message: string): never => {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
      '/program/steps/' + index,
      message,
    );
  };
  const external = step.ops;
  if (external !== undefined && !Array.isArray(external))
    return fail('Step operations must be an array');
  const ops: Fields[] = [];
  const sentences = step.sentences.map((s: unknown, si: number) => {
    if (!record(s)) return fail('Each sentence must be an object');
    if (!('parts' in s) && typeof s.text === 'string') return s;
    if (Object.keys(s).some((k) => !['id', 'text', 'parts'].includes(k)))
      return fail('Use only id and parts on the sentence, put ops on each spoken part');
    if (!Array.isArray(s.parts)) return fail('Sentence parts must be an array');
    if (!s.parts.length) {
      if (typeof s.text === 'string' && s.text.trim()) return { id: s.id, text: s.text };
      return fail('Sentence parts cannot be empty without spoken text');
    }
    let id = s.id;
    if (id === undefined) {
      const base = 'spoken-' + (index + 1) + '-' + (si + 1);
      id = base;
      let suffix = 1;
      while (reserved.has(String(id))) id = base + '-' + suffix++;
      reserved.add(String(id));
    }
    if (typeof id !== 'string' || !id.trim()) return fail('Use a nonempty sentence id');
    let text = '';
    for (const input of s.parts) {
      // Some JSON providers collapse text-only parts to strings or include
      // empty separators. Never infer timing for an operation with no words.
      const part =
        typeof input === 'string'
          ? { text: input }
          : record(input) &&
              'speech' in input &&
              !('text' in input) &&
              Object.keys(input).every((k) => k === 'speech' || k === 'ops')
            ? { text: input.speech, ops: input.ops }
            : input;
      if (
        record(part) &&
        typeof part.text === 'string' &&
        !part.text.trim() &&
        (part.ops === undefined || (Array.isArray(part.ops) && !part.ops.length)) &&
        Object.keys(part).every((k) => k === 'text' || k === 'ops')
      )
        continue;
      if (
        !record(part) ||
        typeof part.text !== 'string' ||
        !part.text.trim() ||
        Object.keys(part).some((k) => k !== 'text' && k !== 'ops')
      )
        return fail('Use nonempty spoken text and optional ops in each part');
      const phrase = part.text.trim();
      const start = text.length + (text ? 1 : 0);
      text += (text ? ' ' : '') + phrase;
      if (part.ops === undefined) continue;
      if (!Array.isArray(part.ops)) return fail('Part ops must be an array');
      if (!part.ops.length) continue;
      // Use the actual spoken slice, including attached Arabic particles.
      // Pick the first complete lexical word so punctuation cannot skew timing.
      const word = /[\p{L}\p{M}\p{N}_]+/u.exec(phrase);
      if (!word) return fail('Anchor operations to a spoken word');
      const spans = whiteboardCueSpans(text, word[0]);
      const occurrence = spans.findIndex((span) => span.start === start + word.index) + 1;
      if (!occurrence) return fail('Anchor operations to a complete word');
      for (const op of part.ops) {
        if (!record(op)) return fail('Each spoken part operation must be an object');
        // The spoken part owns timing. Overwrite any redundant cue and keep
        // every other field for the normal operation and reference checks.
        ops.push({ ...op, cue: { sentenceId: id, text: word[0], occurrence } });
      }
    }
    if (!text) return fail('Sentence parts cannot be empty without spoken text');
    if (s.text !== undefined && s.text !== text)
      return fail('Remove conflicting sentence text and use parts only');
    return { id, text };
  });
  // Accept the native layout only when it is the sole source of actions.
  // Every external action must carry a real anchor for the native parser.
  if (Array.isArray(external) && external.length) {
    if (ops.length || external.some((op) => !record(op) || (!record(op.cue) && op.cue !== 'same')))
      return fail('Put operations inside spoken parts only');
  } else step.ops = ops;
  step.sentences = sentences;
}

function hydrateProgram(program: Fields, options: WhiteboardEpisodeParseOptions): void {
  if (program.episodeId === undefined) program.episodeId = options.episodeId;
  if (!Array.isArray(program.steps)) return;
  const steps = new Set<string>();
  const sentences = new Set<string>();
  const objects = new Set(options.predecessorObjectIds);
  for (const step of program.steps) {
    reserveId(steps, step);
    if (!record(step)) continue;
    if (Array.isArray(step.sentences))
      for (const sentence of step.sentences) reserveId(sentences, sentence);
    if (Array.isArray(step.ops)) for (const op of step.ops) reserveId(objects, op);
  }
  for (const [index, step] of program.steps.entries()) {
    if (!record(step)) continue;
    const base = options.episodeId + '-step-' + (index + 1);
    supplyId(step, steps, base);
    compileSpokenInk(step, index, sentences);
    hydrateSay(step);
    if (Array.isArray(step.sentences)) {
      for (const [i, sentence] of step.sentences.entries()) {
        if (record(sentence)) supplyId(sentence, sentences, base + '-sentence-' + (i + 1));
      }
    }
    if (Array.isArray(step.ops)) {
      for (const [i, op] of step.ops.entries()) {
        if (record(op) && typeof op.op === 'string' && Object.hasOwn(OP_FIELDS, op.op)) {
          // Expand only inside the current step, before the usual C1 and timing checks.
          if (op.cue === 'same') {
            const previous = step.ops[i - 1];
            if (!record(previous) || !record(previous.cue))
              invalid('/program/steps/' + index + '/ops/' + i + '/cue', 'Missing preceding cue');
            op.cue = { ...previous.cue };
          }
          hydrateSingleSentenceCue(step, op);
          const fields: readonly string[] = OP_FIELDS[op.op as WhiteboardOpKind];
          if (fields.includes('id')) supplyId(op, objects, base + '-object-' + (i + 1));
        }
      }
    }
  }
}

/** C1 accepts unknown keys for stored-data compatibility. The Writer's response is closed. */
function checkProgramFields(content: WhiteboardEpisodeContent): void {
  checkKeys(
    content.program as unknown as Fields,
    [
      'episodeId',
      'title',
      'lang',
      'steps',
      'penGestures',
      'guidedBoard',
      'guidedViewTops',
      'boardLinks',
      'boardRevision',
      'boardView',
      'boardLayouts',
    ],
    '/program',
  );
  for (const [i, step] of content.program.steps.entries()) {
    const stepPath = '/program/steps/' + i;
    checkKeys(step as unknown as Fields, ['id', 'title', 'say', 'sentences', 'ops'], stepPath);
    for (const [si, sentence] of step.sentences.entries()) {
      // Expressive delivery fields are opted in by the separately governed WB-WR06 route.
      checkKeys(sentence as unknown as Fields, ['id', 'text'], stepPath + '/sentences/' + si);
    }
    for (const [oi, op] of step.ops.entries()) {
      const path = stepPath + '/ops/' + oi;
      const fields = OP_FIELDS[op.op];
      const row = op as unknown as Fields;
      checkKeys(
        row,
        ['op', 'cue', ...('id' in op && op.op !== 'mark' ? ['groupId'] : []), ...fields],
        path,
      );
      if (op.cue)
        checkKeys(op.cue as unknown as Fields, ['sentenceId', 'text', 'occurrence'], path + '/cue');
      if (op.op === 'erase') {
        const selectors = ['ids', 'region', 'all'].filter((key) => key in row);
        if (selectors.length !== 1 || ('all' in op && op.all !== true))
          invalid(path, 'Invalid erase selector');
        if ('region' in op)
          checkKeys(op.region as unknown as Fields, ['x', 'y', 'w', 'h'], path + '/region');
        if ('ids' in op && op.ids.some((id) => !id.trim()))
          invalid(path + '/ids', 'Expected object IDs');
      }
      for (const key of ['dash', 'underline']) {
        if (row[key] !== undefined && typeof row[key] !== 'boolean')
          invalid(path, 'Expected a boolean drawing style', {
            subReason: 'STYLE_BOOLEAN_INVALID',
            field: key,
            operation: op.op,
          });
      }
      if (op.op === 'ellipse' && op.rotate !== undefined && !Number.isFinite(op.rotate))
        invalid(path, 'Expected a finite angle', {
          subReason: 'NUMBER_NOT_FINITE',
          field: 'rotate',
          operation: op.op,
        });
      for (const key of ['color', 'fill']) {
        if (row[key] !== undefined && typeof row[key] !== 'string')
          invalid(path, 'Expected a named colour', {
            subReason: key === 'color' ? 'COLOR_INVALID' : 'FILL_INVALID',
            field: key,
            operation: op.op,
          });
      }
      if (
        op.op === 'widget' &&
        (typeof op.kind !== 'string' || (op.expect !== undefined && !record(op.expect)))
      ) {
        invalid(path, 'Invalid widget kind or expected state');
      }
    }
  }
}

function checkText(text: string, path: string, hasDeliveryLeak?: (text: string) => boolean): void {
  if (findInternalLeaks([text]).length || hasDeliveryLeak?.(text)) {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INTERNAL_LEAK',
      path,
      'Internal directions or metadata reached learner content',
    );
  }
}

function normalizeBoardOp(
  op: WhiteboardOp,
  path: string,
  options: WhiteboardEpisodeParseOptions,
): void {
  const text = (value: string) => {
    checkText(value, path);
    return options.normalizeText?.(value) ?? value;
  };
  const latex = (value: string) => {
    checkText(value, path);
    return options.normalizeLatex?.(value) ?? value;
  };
  switch (op.op) {
    case 'write':
      op.text = text(op.text);
      break;
    case 'equation':
      op.latex = latex(op.latex);
      break;
    case 'table':
      op.rows = op.rows.map((row) => row.map(text));
      break;
    case 'connector':
      if (op.label !== undefined) op.label = text(op.label);
      break;
    case 'transform':
      if (op.text !== undefined) op.text = text(op.text);
      if (op.latex !== undefined) op.latex = latex(op.latex);
      break;
    case 'image':
      if (!options.approvedSourceRefs?.has(op.src)) {
        throw new WhiteboardWriterError(
          'WHITEBOARD_WRITER_UNAPPROVED_IMAGE',
          path,
          'Image needs an approved source reference',
        );
      }
      if (op.alt !== undefined) op.alt = text(op.alt);
      break;
    case 'mark':
      for (const target of whiteboardMarkSelectors(op)) {
        if (target.text !== undefined) checkText(target.text, path);
        if (target.math !== undefined) checkText(target.math, path);
      }
      break;
    case 'laser':
      if (op.part?.text !== undefined) checkText(op.part.text, path);
      if (op.part?.math !== undefined) checkText(op.part.math, path);
      break;
    case 'widget': {
      const values = (value: unknown): void => {
        if (typeof value === 'string') checkText(value, path);
        else if (Array.isArray(value)) value.forEach(values);
        else if (record(value)) Object.values(value).forEach(values);
      };
      values(op.params);
      values(op.expect);
      break;
    }
  }
  if (op.cue) checkText(op.cue.text, path + '/cue/text');
}

function scientificReports(
  value: unknown,
  options: WhiteboardEpisodeParseOptions,
): ScientificIssueReportInput[] {
  if (value === undefined) return [];
  const fail = (): never => {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_REPORT',
      '/scientificIssueReports',
      'Expected a valid, authorized SCI-02 report array',
    );
  };
  if (!options.scientificIssueReporting || !Array.isArray(value)) return fail();
  for (const report of value) {
    if (
      !record(report) ||
      report.type !== 'scientific_issue_report' ||
      Object.keys(report).some(
        (key) =>
          ![
            'type',
            'category',
            'suspectedContent',
            'proposedCorrection',
            'explanation',
            'sourceEvidence',
            'sourceUnitIds',
          ].includes(key),
      )
    )
      return fail();
    if (report.sourceEvidence !== undefined && typeof report.sourceEvidence !== 'string')
      return fail();
    if (
      report.sourceUnitIds !== undefined &&
      (!Array.isArray(report.sourceUnitIds) ||
        report.sourceUnitIds.some(
          (id) => typeof id !== 'string' || !options.allowedReportUnitIds?.has(id),
        ))
    )
      return fail();
  }
  const parsed = parseActionsAndReportsFromStructuredOutput(
    JSON.stringify(value),
  ).scientificIssueReports;
  if (parsed.length !== value.length) return fail();
  return parsed;
}

/** Parse the whole reply. A complete outer JSON fence is the only tolerated wrapper. */
export function parseWhiteboardEpisodeResponse(
  raw: string,
  options: WhiteboardEpisodeParseOptions,
): ParsedWhiteboardEpisode {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed)?.[1];
  const result = parseJsonResponseWithInfo<unknown>(fenced ?? trimmed);
  if (!result.info?.exact) {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_JSON',
      '',
      'Expected one complete whiteboard episode JSON object',
    );
  }
  const envelope = result.value;
  if (!record(envelope)) return invalid('', 'Expected a whiteboard episode object');
  checkKeys(envelope, ['type', 'formatVersion', 'program', 'scientificIssueReports'], '');
  const { scientificIssueReports, ...content } = envelope;
  if (record(content.program)) hydrateProgram(content.program, options);
  if (!isWhiteboardEpisodeContent(content)) {
    const issue = diagnoseWhiteboardEpisode(content)[0]!;
    return invalid(issue.path, issue.message, issue.failure);
  }
  if (
    content.program.episodeId !== options.episodeId ||
    content.program.lang !== options.language
  ) {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_WRONG_EPISODE',
      '/program',
      'Writer changed the requested episode or language',
    );
  }

  if (content.program.guidedBoard && options.guidedBoard !== true)
    invalid('/program/guidedBoard', 'Only the trusted placement step may enable guided board');
  if (content.program.boardLinks && options.boardLinks !== true)
    invalid('/program/boardLinks', 'Only the trusted placement step may store board links');
  if (
    content.program.boardRevision !== undefined &&
    (options.boardLinks !== true || options.boardRevision !== content.program.boardRevision)
  )
    invalid('/program/boardRevision', 'Only the trusted placement step may set the board revision');
  if ((content.program.boardView || content.program.boardLayouts) && options.boardView !== true)
    invalid('/program/boardView', 'Only the trusted placement step may store a board view');
  if (content.program.penGestures && options.penGestures !== true)
    invalid('/program/penGestures', 'Only the trusted placement step may enable pen gestures');
  if (
    options.penGestures !== true &&
    content.program.steps.some((step) =>
      step.ops.some((op) => op.op === 'mark' || (op.op === 'laser' && op.part)),
    )
  )
    invalid('/program', 'Semantic marks require an enabled server profile');
  checkProgramFields(content);
  checkText(content.program.title, '/program/title');
  for (const [i, step] of content.program.steps.entries()) {
    const path = '/program/steps/' + i;
    checkText(step.title, path + '/title');
    for (const [si, { text }] of step.sentences.entries()) {
      checkText(text, path + '/sentences/' + si + '/text', options.hasDeliveryLeak);
    }
    checkText(step.say, path + '/say', options.hasDeliveryLeak);
    step.ops.forEach((op, oi) => normalizeBoardOp(op, path + '/ops/' + oi, options));
    let violations = whiteboardCueOrderViolations(step);
    if (violations.size) {
      resolveImplicitCueOrder(step);
      violations = whiteboardCueOrderViolations(step);
    }
    for (const [current, previous] of violations) {
      // Only numeric positions go into the corrective prompt, never raw model text.
      throw new WhiteboardWriterError(
        'WHITEBOARD_NARRATION_ORDER',
        path + '/ops/' + current + '/cue',
        `In step ${i + 1}, operation ${current + 1} cues earlier than operation ${previous + 1}. ` +
          'Keep drawing dependencies intact. Choose the intended later word occurrence or revise the narration so both cue boundaries move forward or stay equal.',
      );
    }
  }
  // The saved text was normalized above. The stored ranges must still describe it.
  const linkError = whiteboardBoardLinksError(content.program);
  if (linkError) invalid('/program/boardLinks', linkError);
  // A line that breaks elsewhere on another board width is the same saved text.
  for (const { steps } of content.program.boardLayouts ?? [])
    for (const place of Object.values(steps).flat())
      if (typeof place?.text === 'string')
        place.text = options.normalizeText?.(place.text) ?? place.text;
  const viewError = whiteboardBoardViewError(content.program);
  if (viewError) invalid('/program/boardView', viewError);
  return { content, scientificIssueReports: scientificReports(scientificIssueReports, options) };
}
