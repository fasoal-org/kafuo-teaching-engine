import { BOARD_GROUP_ID } from '@openmaic/dsl';
import { boardLinksPrompt, SCIENTIFIC_ISSUE_CATEGORIES, type AICallFn } from '@openmaic/generation';
import { jsonSchema, Output, type JSONSchema7 } from 'ai';
import { z } from 'zod';
import { createLogger } from '@/lib/logger';
import { BOARD_SOURCE_OPERATIONS } from './board-links';
import { thinkingTimeMs } from './thinking-time';
import { geometrySpec } from './geometry-engine';
import { graphSpec } from './graph-engine';
import { scientificSpec } from './scientific-diagrams';

const transportLog = createLogger('WhiteboardWriter');

// This is the writer's wire format, before spoken parts are compiled into cues.
// Strict output requires every key. Only declared optional fields translate null
// to omission. In particular, a widget's ask:null is an intentional state change.
const optionalFields = new WeakSet<z.ZodType>();
const optional = (field: z.ZodType) => {
  const schema = field.nullable().transform((v) => v ?? undefined);
  optionalFields.add(schema);
  return schema;
};
const object = z.strictObject;
const text = z.string().regex(/\S/);
const number = z.number();
const positive = z.number().positive();
const index = z.int().min(0);
const color = optional(z.enum(['ink', 'blue', 'red', 'green', 'gray']));
const xy = { x: number, y: number };
const box = { ...xy, w: positive, h: positive };
const focus = optional(
  object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0.001).max(1),
    h: z.number().min(0.001).max(1),
  }),
);
const identity = { id: text, groupId: optional(z.string().regex(BOARD_GROUP_ID)) };
const font = { size: optional(positive), color };
const anchor = optional(z.enum(['start', 'middle']));
const stroke = { color, width: optional(positive) };
const line = {
  ...stroke,
  arrow: optional(z.union([z.boolean(), z.literal('both')])),
  dash: optional(z.boolean()),
};
const ids = z.array(text).min(1);
const kind = z.enum(['equivalence', 'approximation', 'representation']);
const drawing = [
  object({
    op: z.literal('write'),
    ...identity,
    ...xy,
    text,
    ...font,
    anchor,
    underline: optional(z.boolean()),
  }),
  object({ op: z.literal('equation'), ...identity, ...xy, latex: text, ...font, anchor }),
  object({
    op: z.literal('line'),
    ...identity,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    ...line,
  }),
  object({ op: z.literal('rect'), ...identity, ...box, ...stroke, fill: color }),
  object({
    op: z.literal('ellipse'),
    ...identity,
    cx: number,
    cy: number,
    rx: positive,
    ry: positive,
    rotate: optional(number),
    ...stroke,
    fill: color,
  }),
  object({ op: z.literal('path'), ...identity, d: text, ...line, fill: color }),
  object({ op: z.literal('erase'), ids }),
  object({ op: z.literal('refer'), ids }),
  object({
    op: z.literal('image'),
    ...identity,
    ...box,
    src: text,
    alt: optional(text),
    crop: focus,
  }),
  object({
    op: z.literal('table'),
    ...identity,
    ...xy,
    rows: z.array(z.array(z.string()).min(1)).min(1),
    ...font,
  }),
  object({
    op: z.literal('connector'),
    ...identity,
    from: text,
    to: text,
    relation: optional(z.enum(['causal', 'logical', 'spatial', 'procedural'])),
    label: optional(text),
    ...line,
  }),
  object({
    op: z.literal('transform'),
    target: text,
    kind: z.literal('geometric'),
    dx: number,
    dy: number,
  }),
  object({ op: z.literal('transform'), target: text, kind, text }),
  object({ op: z.literal('transform'), target: text, kind, latex: text }),
  object({
    op: z.literal('widget'),
    kind: z.literal('supply-demand'),
    ...identity,
    params: optional(
      object({
        show: optional(z.array(z.enum(['axes', 'demand', 'supply', 'equilibrium', 'readout']))),
        interactive: optional(z.enum(['curves', 'none'])),
        ask: z.literal('equilibrium').nullable(),
        demandShift: optional(z.number().min(-3).max(3)),
        supplyShift: optional(z.number().min(-3).max(3)),
      }),
    ),
    expect: optional(
      object({ price: z.enum(['up', 'down', 'same']), quantity: z.enum(['up', 'down', 'same']) }),
    ),
  }),
  object({
    op: z.literal('widget'),
    kind: z.literal('seasons'),
    ...identity,
    params: optional(
      object({
        show: optional(z.array(z.enum(['orbit', 'labels', 'zoom', 'readout', 'note']))),
        interactive: optional(z.enum(['earth', 'none'])),
        ask: z.enum(['north-summer', 'south-summer']).nullable(),
        position: optional(
          z.enum(['winter-solstice', 'spring-equinox', 'summer-solstice', 'autumn-equinox']),
        ),
      }),
    ),
    expect: optional(
      object({
        north: z.enum(['summer', 'winter', 'spring', 'autumn']),
        sun_overhead: z.enum(['north', 'south', 'equator']),
      }),
    ),
  }),
] as const;

const effect = object({ op: z.enum(['spotlight', 'laser']), target: text, focus });
const operations = [...drawing, effect] as const;
const part = object({
  text,
  ops: z.array(z.union(operations)),
});
const sentence = object({ id: text, parts: z.array(part).min(1) });
const narrated = object({ id: text, title: text, sentences: z.array(sentence).min(1) });
const silent = object({
  ops: z.array(z.union(drawing)).min(1),
  id: text,
  title: text,
  sentences: z.array(sentence).max(0),
});
const program = object({
  episodeId: text,
  title: text,
  lang: text,
  steps: z.array(z.union([narrated, silent])).min(1),
});

// Relational board (math-board-8, Phase 1). A written element names its relation to an
// earlier element and its visual role. The layout engine owns its coordinates, size,
// spacing and alignment. The coordinate forms stay available only for figure labels.
export const PLACE_RELATIONS = ['next', 'below', 'beside', 'label', 'inside'] as const;
export const PLACE_ROLES = ['title', 'body', 'step', 'result', 'note'] as const;
const placement = {
  place: object({ relation: z.enum(PLACE_RELATIONS), target: text.nullable() }),
  role: z.enum(PLACE_ROLES),
};
// A figure label keeps the coordinate keys in their order, with a required label size
// (28 to 34, never below 24) and a required anchor. Every other drawing stays as is.
const [coordinateWrite, coordinateEquation, ...coordinateShapes] = drawing;
const label = { size: z.number().min(24).max(34), anchor: z.enum(['start', 'middle']) };
const placedDrawing = [
  object({
    op: z.literal('write'),
    id: text,
    text,
    color,
    underline: optional(z.boolean()),
    ...placement,
  }),
  object({ op: z.literal('equation'), id: text, latex: text, color, ...placement }),
  object({ ...coordinateWrite.shape, ...label }),
  object({ ...coordinateEquation.shape, ...label }),
  ...coordinateShapes,
] as const;
const placedOperations = [...placedDrawing, effect] as const;

const placedPart = object({ text, ops: z.array(z.union(placedOperations)) });
const placedSentence = object({ id: text, parts: z.array(placedPart).min(1) });
const placedProgram = object({
  episodeId: text,
  title: text,
  lang: text,
  steps: z
    .array(
      z.union([
        object({ id: text, title: text, sentences: z.array(placedSentence).min(1) }),
        object({
          ops: z.array(z.union(placedDrawing)).min(1),
          id: text,
          title: text,
          sentences: z.array(placedSentence).max(0),
        }),
      ]),
    )
    .min(1),
});

// Phase 2 places tables and images, and fills individual cells at teaching cues.
const blockPlace = {
  place: object({ relation: z.enum([...PLACE_RELATIONS, 'column']), target: text.nullable() }),
};
const blockDrawing = [
  object({ ...placedDrawing[0].shape, ...blockPlace }),
  object({ ...placedDrawing[1].shape, ...blockPlace }),
  ...placedDrawing
    .slice(2)
    .filter(
      ({ shape }) =>
        !shape.op.values.has('table' as never) && !shape.op.values.has('image' as never),
    ),
  object({
    op: z.literal('table'),
    id: text,
    rows: z.array(z.array(z.string()).min(1)).min(1),
    color,
    ...blockPlace,
  }),
  object({
    op: z.literal('image'),
    id: text,
    src: text,
    alt: optional(text),
    crop: focus,
    ...blockPlace,
  }),
  object({ op: z.literal('cell'), target: text, row: index, column: index, text }),
] as const;
// A figure only exists on the wire. Layout expands its reveals into existing
// drawing operations before validation, storage or learner playback.
const figureDrawing = [
  ...blockDrawing,
  object({
    op: z.literal('figure'),
    id: text,
    ...blockPlace,
    spec: z.union([geometrySpec, graphSpec, scientificSpec]),
  }),
  object({ op: z.literal('reveal'), target: text }),
  object({
    op: z.literal('recolor'),
    target: text,
    color: z.enum(['ink', 'blue', 'red', 'green', 'gray']),
  }),
] as const;
// Author selectors carry names only. Members, areas and paths are reserved for
// the trusted compiler. Strict output uses null for the unused selector keys.
const markTarget = object({
  id: text,
  text: optional(text),
  math: optional(text),
  occurrence: optional(z.int().min(1)),
  row: optional(index),
  column: optional(index),
  region: optional(text),
});
const markBase = {
  op: z.literal('mark'),
  id: text,
  target: markTarget,
  persistence: z.enum(['temporary', 'persistent']),
};
const marks = [
  object({
    ...markBase,
    style: z.enum(['circle', 'underline', 'double_underline', 'box', 'trace']),
  }),
  object({ ...markBase, style: z.literal('arrow'), to: markTarget }),
  object({ ...markBase, style: z.literal('cancel'), sourceStep: text }),
  object({ op: z.literal('laser'), target: text, part: optional(markTarget) }),
] as const;

const extend = object({ op: z.literal('extend'), target: text, latex: text });

const sourceList = () => z.array(markTarget).min(1).nullable();
const wireOptions = { io: 'input', reused: 'ref' } as const;

/**
 * The linked board. Every operation that writes new content names its exact earlier
 * sources, or null when it has none. The key is required: a missing key is an error and
 * never means null. Descriptions come from the approved asset only, and it is read on
 * first use: a missing asset stops the linked board and no other request.
 */
function linkedOperations() {
  const approved = boardLinksPrompt().schemaDescriptions;
  const from = sourceList();
  // On the wire the field only refers to the one definition that `linkedSchema` adds.
  from._zod.toJSONSchema = () => ({ $ref: '#/$defs/boardSources' });
  const drawing = figureDrawing.map((variant) => {
    const { shape } = variant as z.ZodObject;
    const kinds = shape.op instanceof z.ZodLiteral ? Array.from(shape.op.values) : [];
    const writes =
      kinds.some((name) => BOARD_SOURCE_OPERATIONS.has(String(name))) && !('dx' in shape);
    return writes ? object({ ...shape, from }) : variant;
  }) as unknown as typeof figureDrawing;
  const effects = [
    object({
      ...markBase,
      style: z
        .enum(['circle', 'underline', 'double_underline', 'box', 'trace'])
        .describe(approved.simpleStyles),
    }),
    object({ ...markBase, style: z.literal('arrow').describe(approved.arrow), to: markTarget }),
    object({
      ...markBase,
      style: z.literal('cancel').describe(approved.cancel),
      sourceStep: text,
    }),
    // Registered in place. `describe` returns a copy, and the parts that the copy shares with
    // its original would then count as used twice and become definitions of their own.
    object({ op: z.literal('laser'), target: text, part: optional(markTarget) }).register(
      z.globalRegistry,
      { description: approved.laser },
    ),
    object({ ...extend.shape, from }),
    object({
      op: markBase.op,
      id: text,
      persistence: markBase.persistence,
      style: z.literal('brace').describe(approved.brace),
      targets: z.array(markTarget).min(2),
    }),
    object({
      ...markBase,
      style: z.literal('distribution').describe(approved.distribution),
      destinations: z.array(markTarget).min(2),
    }),
  ] as unknown as typeof marks;
  return { drawing, effects };
}

function programWithBlocks(
  ink: typeof blockDrawing | typeof figureDrawing,
  semanticMarks = false,
  guidedBoard = false,
  linkedEffects?: typeof marks,
) {
  const effects =
    linkedEffects ??
    (guidedBoard ? ([...marks, extend] as const) : semanticMarks ? marks : ([effect] as const));
  const blockPart = object({ text, ops: z.array(z.union([...ink, ...effects])) });
  const blockSentence = object({ id: text, parts: z.array(blockPart).min(1) });
  return object({
    episodeId: text,
    title: text,
    lang: text,
    steps: z
      .array(
        z.union([
          object({ id: text, title: text, sentences: z.array(blockSentence).min(1) }),
          object({
            ops: z.array(z.union(ink)).min(1),
            id: text,
            title: text,
            sentences: z.array(blockSentence).max(0),
          }),
        ]),
      )
      .min(1),
  });
}
const blockProgram = programWithBlocks(blockDrawing);
const timed = { afterStepId: text, seconds: z.int().min(15).max(300) };
const gradedChecks = [
  object({ equationId: text, ...timed }),
  object({ item: index, ...timed }),
  object({ prompt: text, ...timed, answer: text, item: optional(index) }),
  object({
    labels: z.array(text).min(2).max(6),
    ...timed,
    prompt: text,
    answer: index,
    item: index,
  }),
] as const;
// Older profiles use the original boolean-only thinking stop on the wire.
const checks = z.array(
  z.union([object({ think: z.literal(true), afterStepId: text }), ...gradedChecks]),
);
const timedChecks = z.array(
  z.union([
    object({
      think: z.union([z.literal(true), z.enum(Object.keys(thinkingTimeMs))]),
      afterStepId: text,
    }),
    ...gradedChecks,
  ]),
);
const reports = optional(
  z
    .array(
      object({
        type: z.literal('scientific_issue_report'),
        category: z.enum(SCIENTIFIC_ISSUE_CATEGORIES),
        suspectedContent: text,
        proposedCorrection: text,
        explanation: text,
        sourceEvidence: optional(text),
        sourceUnitIds: optional(z.array(text)),
      }),
    )
    .min(1)
    .max(10),
);
const envelope = { type: z.literal('whiteboard-episode'), formatVersion: z.literal(1), program };
const placedEnvelope = { ...envelope, program: placedProgram };
const blockEnvelope = { ...envelope, program: blockProgram };
const figureEnvelope = { ...envelope, program: programWithBlocks(figureDrawing) };
const markEnvelope = { ...envelope, program: programWithBlocks(figureDrawing, true) };
const guidedEnvelope = { ...envelope, program: programWithBlocks(figureDrawing, true, true) };
let linkedProgram: ReturnType<typeof programWithBlocks> | undefined;
/** One linked format, built on first use like its approved wording. */
function linkedFormat(sideChannels: { [key: string]: z.ZodType } = {}) {
  if (!linkedProgram) {
    const { drawing, effects } = linkedOperations();
    linkedProgram = programWithBlocks(drawing, true, true, effects);
  }
  return object({ ...envelope, program: linkedProgram, ...sideChannels });
}
const schemas = {
  episode: object(envelope),
  episode_checks: object({ ...envelope, checks }),
  episode_reports: object({ ...envelope, scientificIssueReports: reports }),
  episode_checks_reports: object({ ...envelope, checks, scientificIssueReports: reports }),
  episode_timed_checks: object({ ...envelope, checks: timedChecks }),
  episode_timed_checks_reports: object({
    ...envelope,
    checks: timedChecks,
    scientificIssueReports: reports,
  }),
  // The placed names keep the "episode" prefix and the "checks"/"reports" words that
  // dispatch accounting, normalization and the strict instructions read.
  episode_placed: object(placedEnvelope),
  episode_placed_checks: object({ ...placedEnvelope, checks: timedChecks }),
  episode_placed_reports: object({ ...placedEnvelope, scientificIssueReports: reports }),
  episode_placed_checks_reports: object({
    ...placedEnvelope,
    checks: timedChecks,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks: object(blockEnvelope),
  episode_placed_blocks_checks: object({ ...blockEnvelope, checks: timedChecks }),
  episode_placed_blocks_reports: object({ ...blockEnvelope, scientificIssueReports: reports }),
  episode_placed_blocks_checks_reports: object({
    ...blockEnvelope,
    checks: timedChecks,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks_figures: object(figureEnvelope),
  episode_placed_blocks_figures_checks: object({ ...figureEnvelope, checks: timedChecks }),
  episode_placed_blocks_figures_reports: object({
    ...figureEnvelope,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks_figures_checks_reports: object({
    ...figureEnvelope,
    checks: timedChecks,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks_figures_marks: object(markEnvelope),
  episode_placed_blocks_figures_marks_checks: object({ ...markEnvelope, checks: timedChecks }),
  episode_placed_blocks_figures_marks_reports: object({
    ...markEnvelope,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks_figures_marks_checks_reports: object({
    ...markEnvelope,
    checks: timedChecks,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks_figures_marks_guided: object(guidedEnvelope),
  episode_placed_blocks_figures_marks_guided_checks: object({
    ...guidedEnvelope,
    checks: timedChecks,
  }),
  episode_placed_blocks_figures_marks_guided_reports: object({
    ...guidedEnvelope,
    scientificIssueReports: reports,
  }),
  episode_placed_blocks_figures_marks_guided_checks_reports: object({
    ...guidedEnvelope,
    checks: timedChecks,
    scientificIssueReports: reports,
  }),
  get episode_placed_blocks_figures_marks_guided_linked() {
    return linkedFormat();
  },
  get episode_placed_blocks_figures_marks_guided_linked_checks() {
    return linkedFormat({ checks: timedChecks });
  },
  get episode_placed_blocks_figures_marks_guided_linked_reports() {
    return linkedFormat({ scientificIssueReports: reports });
  },
  get episode_placed_blocks_figures_marks_guided_linked_checks_reports() {
    return linkedFormat({ checks: timedChecks, scientificIssueReports: reports });
  },
  checks: object({ checks }),
  coordinate: object({ value: number }),
  cue: object({ cue: object({ sentenceId: text, text, occurrence: z.int().min(1) }) }),
  timing: object({
    edits: z.array(object({ operation: z.int().min(1), words: z.array(z.int().min(1)).length(2) })),
  }),
  speech: object({ edits: z.array(object({ index, text })) }),
};
export type BoardFormat = keyof typeof schemas;
export type BoardAICall = (
  ...args: [...Parameters<AICallFn>, format?: BoardFormat]
) => Promise<string>;

export function episodeFormat(
  checks: boolean,
  reports: boolean,
  placed = false,
  blockLayout = false,
  semanticFigures = false,
  semanticMarks = false,
  guidedBoard = false,
  timedThinkingStops = false,
  boardLinks = false,
): BoardFormat {
  if (boardLinks) {
    if (checks)
      return reports
        ? 'episode_placed_blocks_figures_marks_guided_linked_checks_reports'
        : 'episode_placed_blocks_figures_marks_guided_linked_checks';
    return reports
      ? 'episode_placed_blocks_figures_marks_guided_linked_reports'
      : 'episode_placed_blocks_figures_marks_guided_linked';
  }
  if (guidedBoard) {
    if (checks)
      return reports
        ? 'episode_placed_blocks_figures_marks_guided_checks_reports'
        : 'episode_placed_blocks_figures_marks_guided_checks';
    return reports
      ? 'episode_placed_blocks_figures_marks_guided_reports'
      : 'episode_placed_blocks_figures_marks_guided';
  }
  if (semanticMarks) {
    if (checks)
      return reports
        ? 'episode_placed_blocks_figures_marks_checks_reports'
        : 'episode_placed_blocks_figures_marks_checks';
    return reports
      ? 'episode_placed_blocks_figures_marks_reports'
      : 'episode_placed_blocks_figures_marks';
  }
  if (semanticFigures) {
    if (checks)
      return reports
        ? 'episode_placed_blocks_figures_checks_reports'
        : 'episode_placed_blocks_figures_checks';
    return reports ? 'episode_placed_blocks_figures_reports' : 'episode_placed_blocks_figures';
  }
  if (blockLayout) {
    if (checks)
      return reports ? 'episode_placed_blocks_checks_reports' : 'episode_placed_blocks_checks';
    return reports ? 'episode_placed_blocks_reports' : 'episode_placed_blocks';
  }
  if (placed) {
    if (checks) return reports ? 'episode_placed_checks_reports' : 'episode_placed_checks';
    return reports ? 'episode_placed_reports' : 'episode_placed';
  }
  if (checks && timedThinkingStops)
    return reports ? 'episode_timed_checks_reports' : 'episode_timed_checks';
  if (checks) return reports ? 'episode_checks_reports' : 'episode_checks';
  return reports ? 'episode_reports' : 'episode';
}

/**
 * Whether an answer format may use the linked board: the approved example must be a valid
 * answer of that format, exactly as it is written.
 *
 * TEMPORARY (owner decision 3C, 22 Dec 2026). The one approved example shows `checks` and
 * `scientificIssueReports`, so a format without either of them stays on the existing board
 * until Codex supplies an approved example for it. The example is never edited to fit. This
 * is the only place that decides it.
 */
export function linkedExampleFits(checks: boolean, reports: boolean): boolean {
  const { episodeExample } = boardLinksPrompt().systemSections;
  const example: unknown = JSON.parse(episodeExample.slice('Example episode: '.length));
  const format = episodeFormat(checks, reports, true, true, true, true, true, true, true);
  return boardSchema(format).safeParse(example).success;
}

/** The strict schema of one Writer format, as the contract sends it. */
export const boardSchema = (format: BoardFormat): z.ZodType => schemas[format];

/** Whether a Writer format carries relational placement for written elements. */
export const isPlacedFormat = (format: BoardFormat) => format.startsWith('episode_placed');

// Read the declared fields from the same schemas used on the wire. A transform
// or widget has several variants, so keep the union of their field names.
const fields = new Map<string, Set<string>>();
const placeholders = new Map<string, Set<string>>();
for (const { shape } of operations) {
  const kinds = shape.op instanceof z.ZodEnum ? shape.op.options : shape.op.values;
  for (const name of kinds) {
    const keys = fields.get(name) ?? new Set<string>();
    const nullable = placeholders.get(name) ?? new Set<string>();
    for (const [key, field] of Object.entries(shape)) {
      keys.add(key);
      if (optionalFields.has(field)) nullable.add(key);
    }
    fields.set(name, keys);
    placeholders.set(name, nullable);
  }
}
export const operationFields: ReadonlyMap<string, ReadonlySet<string>> = fields;

// A relational reply may also carry place and role on a write or an equation. Only the
// placed transport reads this table, so every other reply keeps its field cleaning.
const placedFields = new Map<string, Set<string>>();
for (const [name, keys] of fields) placedFields.set(name, new Set(keys));
for (const { shape } of placedDrawing.slice(0, 2)) {
  for (const name of shape.op.values) {
    const keys = placedFields.get(name)!;
    for (const key of Object.keys(shape)) keys.add(key);
  }
}
export const placedOperationFields: ReadonlyMap<string, ReadonlySet<string>> = placedFields;

const blockFields = new Map<string, Set<string>>();
for (const { shape } of [...blockDrawing, effect]) {
  const kinds = shape.op instanceof z.ZodEnum ? shape.op.options : shape.op.values;
  for (const name of kinds) {
    const keys = blockFields.get(name) ?? new Set<string>();
    for (const key of Object.keys(shape)) keys.add(key);
    blockFields.set(name, keys);
  }
}
export const blockOperationFields: ReadonlyMap<string, ReadonlySet<string>> = blockFields;
export const isMarkFormat = (format: BoardFormat) =>
  format.startsWith('episode_placed_blocks_figures_marks');
export const isBlockFormat = (format: BoardFormat) => format.startsWith('episode_placed_blocks');
export const isLinkedFormat = (format: BoardFormat) => format.includes('_guided_linked');

export type EpisodeRowKind =
  | 'envelope'
  | 'program'
  | 'step'
  | 'sentence'
  | 'part'
  | 'op'
  | 'cue'
  | 'area'
  | 'check'
  | 'report';

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

// A malformed sibling must not disable null removal for the entire response.
// Traverse only writer-owned locations, before strict program validation. Keep
// the original provider reply intact for diagnostics and preserve invalid data.
export function normalizeEpisodePlaceholders(
  value: unknown,
  visit?: (row: Row, kind: EpisodeRowKind, path: string) => void,
  reports = true,
  semanticMarks = false,
  boardLinks = false,
): unknown {
  let removedNulls = 0;
  // Unused selector subfields are null on the wire. The selector list itself, and a null
  // `from`, stay as written: null means "no earlier source" and a missing key is an error.
  const selectors = (value: unknown): unknown =>
    Array.isArray(value) ? value.map((item) => (isRow(item) ? selector(item) : item)) : value;
  function selector(input: Row): Row {
    const row = { ...input };
    for (const key of ['text', 'math', 'occurrence', 'row', 'column', 'region']) omitNull(row, key);
    return row;
  }
  function omitNull(row: Row, key: string) {
    // JSON.parse can yield Infinity for 1e400. JSON.stringify would turn
    // that into an optional null on the next pass. Keep it invalid instead.
    if (typeof row[key] === 'number' && !Number.isFinite(row[key])) {
      row[key] = key === 'params' || key === 'expect' ? false : { invalidNumber: true };
    } else if (row[key] === null) {
      delete row[key];
      removedNulls++;
    }
  }
  function clean(input: unknown, kind: EpisodeRowKind, path: string): unknown {
    if (!isRow(input)) return input;
    const row = { ...input };
    const child = (key: string, type: EpisodeRowKind) => {
      if (isRow(row[key])) row[key] = clean(row[key], type, path + '/' + key);
    };
    const children = (key: string, type: EpisodeRowKind) => {
      if (Array.isArray(row[key]))
        row[key] = row[key].map((v, i) => clean(v, type, path + '/' + key + '/' + i));
    };
    switch (kind) {
      case 'envelope':
        child('program', 'program');
        children('checks', 'check');
        if (reports) {
          omitNull(row, 'scientificIssueReports');
          children('scientificIssueReports', 'report');
        }
        break;
      case 'program':
        children('steps', 'step');
        break;
      case 'step':
        children('sentences', 'sentence');
        children('ops', 'op');
        break;
      case 'sentence':
        children('parts', 'part');
        break;
      case 'part':
        children('ops', 'op');
        break;
      case 'op':
        if (typeof row.op !== 'string') break;
        for (const key of placeholders.get(row.op) ?? []) omitNull(row, key);
        if (semanticMarks && (row.op === 'mark' || row.op === 'laser')) {
          if (row.op === 'laser') omitNull(row, 'part');
          for (const field of row.op === 'mark' ? ['target', 'to'] : ['part']) {
            if (!isRow(row[field])) continue;
            const selector = { ...row[field] };
            for (const key of ['text', 'math', 'occurrence', 'row', 'column', 'region'])
              omitNull(selector, key);
            row[field] = selector;
          }
        }
        if (boardLinks) {
          for (const key of ['targets', 'destinations'])
            if (row.op === 'mark' && key in row) row[key] = selectors(row[key]);
          if (BOARD_SOURCE_OPERATIONS.has(row.op) && 'from' in row) row.from = selectors(row.from);
        }
        if (row.op === 'widget' && isRow(row.params)) {
          const params = { ...row.params };
          // Only a genuine null is a reset. An overflowing number must still fail validation.
          if (typeof params.ask === 'number' && !Number.isFinite(params.ask)) params.ask = false;
          const keys =
            row.kind === 'seasons'
              ? ['show', 'interactive', 'position']
              : row.kind === 'supply-demand'
                ? ['show', 'interactive', 'demandShift', 'supplyShift']
                : [];
          for (const key of keys) omitNull(params, key);
          row.params = params;
        }
        child('cue', 'cue');
        if (row.op === 'image') child('crop', 'area');
        if (row.op === 'laser' || row.op === 'spotlight') child('focus', 'area');
        if (row.op === 'erase') child('region', 'area');
        break;
      case 'report':
        omitNull(row, 'sourceEvidence');
        omitNull(row, 'sourceUnitIds');
        break;
      case 'check':
        // The item index is required for choices, optional for written answers.
        if (typeof row.answer === 'string' && !('labels' in row)) omitNull(row, 'item');
        break;
    }
    visit?.(row, kind, path);
    return row;
  }
  const result = clean(value, 'envelope', '');
  if (removedNulls)
    transportLog.info({ event: 'whiteboard.writer.null_cleanup', count: removedNulls });
  return result;
}

/**
 * The approved schema keeps every definition of the older format under its own name and adds
 * `boardSources` after them. The source list is therefore converted after the reply.
 */
function linkedSchema(spec: z.ZodType) {
  const { prefixItems, $defs } = z.toJSONSchema(z.tuple([spec, sourceList()]), wireOptions);
  const [reply, sources] = prefixItems as z.core.JSONSchema.JSONSchema[];
  const { from } = boardLinksPrompt().schemaDescriptions;
  return { ...reply, $defs: { ...$defs, boardSources: { description: from, ...sources } } };
}

function createContract(format: BoardFormat) {
  const spec: z.ZodType = schemas[format];
  const schema: z.core.JSONSchema.JSONSchema = isLinkedFormat(format)
    ? linkedSchema(spec)
    : z.toJSONSchema(spec, wireOptions);
  delete schema.$schema;
  const output = Output.object({
    name: format.startsWith('episode_placed_blocks_figures_marks_guided')
      ? 'kafuo_whiteboard_guided' +
        // The approved request of the linked board carries this same public name.
        format.slice('episode_placed_blocks_figures_marks_guided'.length).replace('_linked', '')
      : 'kafuo_whiteboard_' + format.replace(/^episode_timed_checks/, 'episode_checks'),
    description: format.startsWith('episode')
      ? 'Use [] for text-only part ops, zero for an unchanged translation axis, and null for unused optional fields, including absent scientific reports when enabled.'
      : 'Return only the requested correction. Use null for unused optional fields.',
    schema: jsonSchema(schema as JSONSchema7),
  });
  return {
    output,
    supports(providerId: string, modelId: string) {
      return (
        providerId === 'openai' ||
        (providerId === 'qwen' && (modelId === 'qwen3.7-flash' || modelId === 'qwen4-max'))
      );
    },
    // The schema constrains generation. The existing Writer owns validation,
    // compatibility and targeted repair. Never turn a legacy reply or a board
    // error into a provider failure (which would spend a fallback request).
    normalize(value: unknown): unknown {
      if (format.startsWith('episode'))
        return normalizeEpisodePlaceholders(
          value,
          undefined,
          format.endsWith('_reports'),
          isMarkFormat(format),
          isLinkedFormat(format),
        );
      const result = spec.safeParse(value);
      return result.success ? result.data : value;
    },
  };
}
export type BoardContract = ReturnType<typeof createContract>;
const contracts = new Map<BoardFormat, BoardContract>();
export function boardContract(format: BoardFormat): BoardContract {
  let contract = contracts.get(format);
  if (!contract) {
    contract = createContract(format);
    contracts.set(format, contract);
  }
  return contract;
}
