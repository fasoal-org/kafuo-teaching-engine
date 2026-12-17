import { BOARD_GROUP_ID } from '@openmaic/dsl';
import { SCIENTIFIC_ISSUE_CATEGORIES, type AICallFn } from '@openmaic/generation';
import { jsonSchema, Output, type JSONSchema7 } from 'ai';
import { z } from 'zod';

// This is the writer's wire format, before spoken parts are compiled into cues.
// Strict output requires every key. Only declared optional fields translate null
// to omission. In particular, a widget's ask:null is an intentional state change.
const optional = (field: z.ZodType) => field.nullable().transform((v) => v ?? undefined);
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

const part = object({
  text,
  ops: z.array(
    z.union([
      ...drawing,
      object({
        op: z.enum(['spotlight', 'laser']),
        target: text,
        focus,
      }),
    ]),
  ),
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

const timed = { afterStepId: text, seconds: z.int().min(15).max(300) };
const checks = z.array(
  z.union([
    object({ think: z.literal(true), afterStepId: text }),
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
const schemas = {
  episode: object(envelope),
  episode_checks: object({ ...envelope, checks }),
  episode_reports: object({ ...envelope, scientificIssueReports: reports }),
  episode_checks_reports: object({ ...envelope, checks, scientificIssueReports: reports }),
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

export function episodeFormat(checks: boolean, reports: boolean): BoardFormat {
  if (checks) return reports ? 'episode_checks_reports' : 'episode_checks';
  return reports ? 'episode_reports' : 'episode';
}

function createContract(format: BoardFormat) {
  const spec: z.ZodType = schemas[format];
  const schema = z.toJSONSchema(spec, { io: 'input', reused: 'ref' });
  delete schema.$schema;
  const output = Output.object({
    name: 'kafuo_whiteboard_' + format,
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
