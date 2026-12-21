import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  boardContract,
  boardSchema,
  episodeFormat,
  normalizeEpisodePlaceholders,
  type BoardFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';

const write = {
  op: 'write',
  id: 'label',
  groupId: null,
  x: 200,
  y: 100,
  text: 'الميل',
  size: null,
  color: null,
  anchor: 'middle',
  underline: false,
};
const step = {
  id: 'step',
  title: 'الميل',
  sentences: [{ id: 's', parts: [{ text: 'الميل', ops: [write] }] }],
};
const program = { episodeId: 'lesson', lang: 'ar-SA', title: 'الميل', steps: [step] };
const episode = { type: 'whiteboard-episode', formatVersion: 1, program };
async function wire(format: BoardFormat) {
  const response = await boardContract(format).output.responseFormat;
  if (response?.type !== 'json' || !response.schema) throw new Error('Expected a JSON schema');
  return response.schema as z.core.JSONSchema.JSONSchema;
}

// Count definitions once in the serialized schema, but walk every use of a
// reference for nesting. A union itself adds no container to the reply.
function replyDepths(schema: z.core.JSONSchema.JSONSchema) {
  let objectDepth = 0;
  let containerDepth = 0;
  const widgetDepths: number[] = [];
  const stack = new Set<z.core.JSONSchema.JSONSchema>();
  function walk(node: z.core.JSONSchema._JSONSchema, path: string, objects: number, depth: number) {
    if (typeof node === 'boolean') return;
    if (stack.has(node)) throw new Error('Recursive board schema');
    stack.add(node);
    if (node.$ref) {
      const name = /^#\/\$defs\/([^/]+)$/.exec(node.$ref)?.[1];
      const definition = name && schema.$defs?.[name];
      if (!definition) throw new Error('Unresolved board schema reference');
      walk(definition, path, objects, depth);
    }
    for (const branch of node.anyOf ?? []) walk(branch, path, objects, depth);
    if (node.type === 'object') {
      objectDepth = Math.max(objectDepth, objects + 1);
      containerDepth = Math.max(containerDepth, depth + 1);
      for (const [key, child] of Object.entries(node.properties ?? {}))
        walk(child, path + '.' + key, objects + 1, depth + 1);
    } else if (node.type === 'array') {
      containerDepth = Math.max(containerDepth, depth + 1);
      if (path === '.program.steps[].sentences[].parts[].ops[].params.show')
        widgetDepths.push(depth + 1);
      if (node.items === undefined || Array.isArray(node.items))
        throw new Error('Expected one board item schema');
      // A silent step declares sentence items but permits only an empty array.
      if (node.maxItems !== 0) walk(node.items, path + '[]', objects, depth + 1);
    }
    stack.delete(node);
  }
  walk(schema, '', 0, 0);
  return { objectDepth, containerDepth, widgetDepths };
}

describe('Whiteboard strict output', () => {
  it('scopes strict schemas to OpenAI and the two enabled Qwen models', () => {
    const contract = boardContract('episode');
    expect(contract.supports('openai', 'gpt-6-luna')).toBe(true);
    expect(contract.supports('qwen', 'qwen3.7-flash')).toBe(true);
    expect(contract.supports('qwen', 'qwen4-max')).toBe(true);
    expect(contract.supports('qwen', 'qwen3.6-flash')).toBe(false);
    expect(contract.supports('custom', 'qwen4-max')).toBe(false);
  });
  it('closes every object in the actual provider schema and requires every declared key', async () => {
    function visit(node: unknown, counts: { properties: number; required: number; enums: number }) {
      if (!node || typeof node !== 'object') return;
      if ('enum' in node && Array.isArray(node.enum)) counts.enums += node.enum.length;
      if ('type' in node && node.type === 'object') {
        if (!('properties' in node) || typeof node.properties !== 'object' || !node.properties)
          throw new Error('Missing properties');
        expect(node).toMatchObject({
          additionalProperties: false,
          required: Object.keys(node.properties),
        });
        counts.properties += Object.keys(node.properties).length;
        if ('required' in node && Array.isArray(node.required))
          counts.required += node.required.length;
      }
      if ('$ref' in node) expect(Object.keys(node)).toEqual(['$ref']);
      for (const key of ['allOf', 'oneOf', 'not', 'if', 'then', 'else', '$schema'])
        expect(Object.hasOwn(node, key)).toBe(false);
      for (const child of Object.values(node)) visit(child, counts);
    }
    const inventory = [];
    const formats = [
      'episode',
      'episode_checks',
      'episode_reports',
      'episode_checks_reports',
      'episode_timed_checks',
      'episode_timed_checks_reports',
      'checks',
      'coordinate',
      'cue',
      'timing',
      'speech',
    ] as const satisfies readonly BoardFormat[];
    for (const format of formats) {
      const schema = await wire(format);
      expect(schema.type).toBe('object');
      const counts = { properties: 0, required: 0, enums: 0 };
      visit(schema, counts);
      expect(counts.required).toBe(counts.properties);
      const { objectDepth, containerDepth, widgetDepths } = replyDepths(schema);
      // Both widget variants reach params.show through the narrated path.
      // Report arrays separately rather than inferring provider acceptance.
      if (format.startsWith('episode')) {
        expect(widgetDepths).toEqual([containerDepth, containerDepth]);
        expect(objectDepth).toBe(7);
        expect(containerDepth).toBe(12);
      }
      const json = JSON.stringify(schema);
      inventory.push({
        format,
        ...counts,
        objectDepth,
        containerDepth,
        chars: Array.from(json).length,
        bytes: Buffer.byteLength(json),
      });
    }
    console.info('Board schema inventory', JSON.stringify(inventory));
  });
  it('rejects the misplaced checks and string step seen in production on the wire', async () => {
    const contract = z.fromJSONSchema(await wire('episode_checks'));
    const valid = { ...episode, checks: [{ think: true, afterStepId: 'step' }] };
    expect(contract.safeParse(valid).success).toBe(true);
    for (const think of [false, 5, 'rhetorical', '5s'])
      expect(
        contract.safeParse({ ...episode, checks: [{ afterStepId: 'step', think }] }).success,
      ).toBe(false);
    for (const steps of [[{ ...step, checks: [] }], [step, 'checks'], [], [{ ...step, ops: [] }]]) {
      expect(contract.safeParse({ ...valid, program: { ...program, steps } }).success).toBe(false);
    }
  });
  it.each([
    ['episode_checks', false],
    ['episode_checks_reports', false],
    ['episode_timed_checks', true],
    ['episode_timed_checks_reports', true],
    ['episode_placed_checks', true],
    ['episode_placed_checks_reports', true],
    ['episode_placed_blocks_checks', true],
    ['episode_placed_blocks_checks_reports', true],
    ['episode_placed_blocks_figures_checks', true],
    ['episode_placed_blocks_figures_checks_reports', true],
    ['episode_placed_blocks_figures_marks_checks', true],
    ['episode_placed_blocks_figures_marks_checks_reports', true],
    ['episode_placed_blocks_figures_marks_guided_checks', true],
    ['episode_placed_blocks_figures_marks_guided_checks_reports', true],
  ] as const)('checks the typed thinking contract for %s', async (format, acceptsTyped) => {
    const contract = z.fromJSONSchema(await wire(format));
    const brief = {
      ...episode,
      program: {
        ...program,
        steps: [{ ...step, sentences: [{ id: 's', parts: [{ text: 'الميل', ops: [] }] }] }],
      },
      ...(format.endsWith('reports') && { scientificIssueReports: null }),
    };
    for (const think of [
      true,
      'recall',
      'prediction',
      'relationship',
      'simpleCalculation',
      'deeperReasoning',
    ]) {
      const reply = { ...brief, checks: [{ afterStepId: 'step', think }] };
      expect(contract.safeParse(reply).success).toBe(think === true || acceptsTyped);
    }
    for (const think of [false, 5, 'rhetorical', '5s']) {
      const reply = { ...brief, checks: [{ afterStepId: 'step', think }] };
      expect(contract.safeParse(reply).success).toBe(false);
    }
  });
  it('keeps the provider names of timed coordinate contracts stable', async () => {
    for (const [legacy, current] of [
      ['episode_checks', 'episode_timed_checks'],
      ['episode_checks_reports', 'episode_timed_checks_reports'],
    ] as const) {
      const before = await boardContract(legacy).output.responseFormat;
      const after = await boardContract(current).output.responseFormat;
      expect(before).toMatchObject({ name: 'kafuo_whiteboard_' + legacy });
      expect(after).toMatchObject({ name: 'kafuo_whiteboard_' + legacy });
    }
  });
  it.each([{ cue: { text: 'الميل' } }, { x: '20' }, { groupId: 'bad' }])(
    'normalizes both drawings without masking the defect in the second op %j',
    (defect) => {
      const second = { ...write, id: 'second', ...defect };
      const raw = {
        ...episode,
        program: {
          ...program,
          steps: [
            { ...step, sentences: [{ id: 's', parts: [{ text: 'الميل', ops: [write, second] }] }] },
          ],
        },
      };
      const expected = {
        op: 'write',
        id: 'label',
        x: 200,
        y: 100,
        text: 'الميل',
        anchor: 'middle',
        underline: false,
      };
      const clean = boardContract('episode').normalize(raw) as typeof raw;
      expect(clean.program.steps[0].sentences[0].parts[0].ops).toStrictEqual([
        expected,
        { ...expected, id: 'second', ...defect },
      ]);
      expect(write).toHaveProperty('groupId', null);
      expect(second).toHaveProperty('color', null);
    },
  );
  it('does not turn overflowing numbers into removable optional nulls across transport passes', () => {
    const raw = JSON.parse(JSON.stringify(episode).replace('"size":null', '"size":1e400'));
    const first = JSON.stringify(boardContract('episode').normalize(raw));
    const second = JSON.stringify(boardContract('episode').normalize(JSON.parse(first)));
    expect(JSON.parse(second).program.steps[0].sentences[0].parts[0].ops[0].size).toEqual({
      invalidNumber: true,
    });
  });
  it('never turns numeric overflow into a widget reset', () => {
    const ops = [Infinity, null].map((ask) => ({ op: 'widget', kind: 'seasons', params: { ask } }));
    const normalized = boardContract('episode').normalize({ program: { steps: [{ ops }] } });
    expect(
      JSON.parse(JSON.stringify(normalized)).program.steps[0].ops.map(
        (op: { params: { ask: unknown } }) => op.params.ask,
      ),
    ).toEqual([false, null]);
  });
  it('counts optional nulls once without logging the reply or accepting unauthorized reports', () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    vi.stubEnv('LOG_FORMAT', 'text');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const raw = { ...episode, scientificIssueReports: null };
      const normalized = boardContract('episode').normalize(raw);
      expect(normalized).toHaveProperty('scientificIssueReports', null);
      expect(boardContract('episode').normalize(normalized)).toStrictEqual(normalized);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0]![0]).toContain('whiteboard.writer.null_cleanup');
      expect(log.mock.calls[0]![0]).toContain('"count":3');
      expect(log.mock.calls[0]![0]).not.toContain('الميل');
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it('preserves invalid required fields, reset semantics and unknown values on partial output', () => {
    const raw = {
      ...episode,
      program: {
        ...program,
        steps: [
          {
            id: 'silent',
            title: 'الفصول',
            sentences: [],
            ops: [
              { ...write, x: null, extension: null },
              {
                op: 'widget',
                id: 'w',
                kind: 'seasons',
                params: { ask: null, show: null },
                expect: null,
              },
              { op: 'image', id: 'im', src: null, crop: null },
              { op: 'unknown', color: null },
            ],
          },
        ],
      },
      checks: [
        { item: null, answer: 'yes' },
        { item: null, labels: ['a', 'b'], answer: 0 },
      ],
      scientificIssueReports: [{ sourceEvidence: null, sourceUnitIds: null, explanation: null }],
    };
    const result = normalizeEpisodePlaceholders(raw) as typeof raw;
    const ops = result.program.steps[0].ops;
    expect(ops[0]).toMatchObject({ x: null, extension: null });
    expect(ops[0]).not.toHaveProperty('color');
    expect(ops[1]).toStrictEqual({ op: 'widget', id: 'w', kind: 'seasons', params: { ask: null } });
    expect(ops[2]).toStrictEqual({ op: 'image', id: 'im', src: null });
    expect(ops[3]).toStrictEqual(raw.program.steps[0].ops[3]);
    expect(result.checks).toStrictEqual([{ answer: 'yes' }, raw.checks[1]]);
    expect(result.scientificIssueReports).toStrictEqual([{ explanation: null }]);
    expect(normalizeEpisodePlaceholders(result)).toStrictEqual(result);
    expect(boardContract('timing').normalize(raw)).toBe(raw);
  });
  it.each([
    write,
    { op: 'image', id: 'figure', x: 0, y: 0, w: 80, h: 80, src: 'src-1', alt: null, crop: null },
  ])('constrains $op group IDs before the board parser', async (drawing) => {
    const schema = z.fromJSONSchema(await wire('episode'));
    const response = (groupId: string | null) => ({
      ...episode,
      program: {
        ...program,
        steps: [{ id: 's1', title: 'title', sentences: [], ops: [{ ...drawing, groupId }] }],
      },
    });
    for (const group of [null, 'wbg_1', 'wbg_120'])
      expect(schema.safeParse(response(group)).success).toBe(true);
    for (const group of ['labels', 'wbg_group', 'wbg_2_extra', 'wbg_'])
      expect(schema.safeParse(response(group)).success).toBe(false);
  });
  it('enables checks and reports independently and restores omitted drawing fields', async () => {
    for (const checks of [false, true])
      for (const reports of [false, true]) {
        const format = episodeFormat(checks, reports);
        const raw = {
          ...episode,
          ...(checks ? { checks: [] } : {}),
          ...(reports ? { scientificIssueReports: null } : {}),
        };
        const contract = z.fromJSONSchema(await wire(format));
        expect(contract.safeParse(raw).success).toBe(true);
        const clean = JSON.parse(JSON.stringify(boardContract(format).normalize(raw)));
        expect(clean.checks).toEqual(checks ? [] : undefined);
        expect(clean).not.toHaveProperty('scientificIssueReports');
        expect(clean.program.steps[0].sentences[0].parts[0].ops[0]).toEqual({
          op: 'write',
          id: 'label',
          x: 200,
          y: 100,
          text: 'الميل',
          anchor: 'middle',
          underline: false,
        });
        if (!checks) expect(() => contract.parse({ ...raw, checks: [] })).toThrow();
        if (!reports)
          expect(() => contract.parse({ ...raw, scientificIssueReports: null })).toThrow();
      }
  });
  it('keeps silent ink separate and disallows silent pointing', async () => {
    const build = (op: unknown) => ({
      ...episode,
      program: { ...program, steps: [{ id: 'silent', title: 'رسم', sentences: [], ops: [op] }] },
    });
    const { parse } = z.fromJSONSchema(await wire('episode'));
    expect(parse(build(write))).toBeDefined();
    expect(() => parse(build({ op: 'laser', target: 'label', focus: null }))).toThrow();
  });
  // Relational board (math-board-8): the only coordinate write or equation is a figure
  // label, with a required label size of 24 to 34 and a required anchor. The coordinate
  // formats keep their original write and equation.
  it('accepts only figure labels as coordinate writes and equations in the placed formats', async () => {
    const reply = (op: unknown, format: BoardFormat, silent: boolean) => ({
      ...episode,
      program: {
        ...program,
        steps: [
          silent
            ? { id: 'silent', title: 'رسم', sentences: [], ops: [op] }
            : { ...step, sentences: [{ id: 's', parts: [{ text: 'الميل', ops: [op] }] }] },
        ],
      },
      ...(format.includes('checks') ? { checks: [] } : {}),
      ...(format.endsWith('reports') ? { scientificIssueReports: null } : {}),
    });
    const label = { ...write, size: 30, anchor: 'middle', underline: null };
    const equation = {
      op: 'equation',
      id: 'eq',
      groupId: null,
      x: 200,
      y: 100,
      latex: 'm',
      size: 28,
      color: null,
      anchor: 'start',
    };
    const placed = {
      op: 'write',
      id: 'title',
      text: 'الميل',
      color: null,
      underline: null,
      place: { relation: 'next', target: null },
      role: 'title',
    };
    const loose = [
      { ...label, size: 40 },
      { ...label, size: null },
      { ...label, anchor: null },
      { ...equation, size: 40 },
      { ...equation, size: null },
      { ...equation, anchor: null },
    ];
    const cases = {
      episode_placed: {
        accepted: [label, { ...label, size: 24 }, { ...label, size: 34 }, equation, placed],
        rejected: [
          ...loose,
          { ...label, size: 20 },
          { ...placed, x: 200 },
          { ...label, place: placed.place, role: 'title' },
        ],
      },
      episode: { accepted: [label, equation, ...loose], rejected: [placed] },
    };
    for (const [kind, { accepted, rejected }] of Object.entries(cases))
      for (const checks of [false, true])
        for (const reports of [false, true]) {
          const format = episodeFormat(checks, reports, kind === 'episode_placed');
          const strict = z.fromJSONSchema(await wire(format));
          for (const silent of [false, true]) {
            for (const op of accepted) {
              expect(boardSchema(format).safeParse(reply(op, format, silent)).success).toBe(true);
              expect(strict.safeParse(reply(op, format, silent)).success).toBe(true);
            }
            for (const op of rejected) {
              expect(boardSchema(format).safeParse(reply(op, format, silent)).success).toBe(false);
              expect(strict.safeParse(reply(op, format, silent)).success).toBe(false);
            }
          }
        }
  });
  it('keeps real reports and widget resets while removing only transport placeholders', async () => {
    const widget = {
      op: 'widget',
      id: 'w',
      kind: 'seasons',
      groupId: null,
      params: { show: null, interactive: null, ask: null, position: 'summer-solstice' },
      expect: null,
    };
    const report = {
      type: 'scientific_issue_report',
      category: 'unit_or_value_error',
      suspectedContent: '2',
      proposedCorrection: '3',
      explanation: 'Source',
      sourceUnitIds: ['a'],
      sourceEvidence: null,
    };
    const raw = {
      ...episode,
      program: {
        ...program,
        steps: [{ ...step, sentences: [{ id: 's', parts: [{ text: 'الفصول', ops: [widget] }] }] }],
      },
      scientificIssueReports: [report],
    };
    const schema = z.fromJSONSchema(await wire('episode_reports'));
    expect(schema.safeParse(raw).success).toBe(true);
    const clean = JSON.parse(JSON.stringify(boardContract('episode_reports').normalize(raw)));
    expect(clean.scientificIssueReports[0]).not.toHaveProperty('sourceEvidence');
    expect(clean.scientificIssueReports[0].sourceUnitIds).toEqual(['a']);
    expect(clean.program.steps[0].sentences[0].parts[0].ops[0].params).toEqual({
      ask: null,
      position: 'summer-solstice',
    });
    expect(
      schema.safeParse({ ...raw, scientificIssueReports: Array(11).fill(report) }).success,
    ).toBe(false);
  });
  it('restricts repairs to the requested edit only', async () => {
    const responses = {
      checks: { checks: [{ afterStepId: 's', seconds: 45, equationId: 'eq' }] },
      coordinate: { value: 0 },
      cue: { cue: { sentenceId: 's', text: 'الميل', occurrence: 1 } },
      timing: { edits: [{ operation: 1, words: [1, 2] }] },
      speech: { edits: [{ index: 0, text: 'الميل' }] },
    };
    for (const [format, value] of Object.entries(responses)) {
      const schema = z.fromJSONSchema(await wire(format as BoardFormat));
      expect(schema.safeParse(value).success).toBe(true);
      expect(schema.safeParse({ ...value, program }).success).toBe(false);
    }
    expect(z.fromJSONSchema(await wire('speech')).safeParse(responses.timing).success).toBe(false);
    expect(z.fromJSONSchema(await wire('timing')).safeParse(responses.speech).success).toBe(false);
    const historicalChecks = z.fromJSONSchema(await wire('checks'));
    expect(
      historicalChecks.safeParse({ checks: [{ think: true, afterStepId: 's' }] }).success,
    ).toBe(true);
    expect(
      historicalChecks.safeParse({ checks: [{ think: 'prediction', afterStepId: 's' }] }).success,
    ).toBe(false);
  });
});
