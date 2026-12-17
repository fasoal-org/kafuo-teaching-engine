import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  boardContract,
  episodeFormat,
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
    function visit(node: unknown) {
      if (!node || typeof node !== 'object') return;
      if ('type' in node && node.type === 'object') {
        if (!('properties' in node) || typeof node.properties !== 'object' || !node.properties)
          throw new Error('Missing properties');
        expect(node).toMatchObject({
          additionalProperties: false,
          required: Object.keys(node.properties),
        });
      }
      if ('$ref' in node) expect(Object.keys(node)).toEqual(['$ref']);
      for (const key of ['allOf', 'oneOf', 'not', 'if', 'then', 'else', '$schema'])
        expect(Object.hasOwn(node, key)).toBe(false);
      for (const child of Object.values(node)) visit(child);
    }
    for (const format of [
      'episode_checks_reports',
      'checks',
      'coordinate',
      'cue',
      'timing',
      'speech',
    ] as const) {
      const schema = await wire(format);
      expect(schema.type).toBe('object');
      visit(schema);
    }
  });
  it('rejects the misplaced checks and string step seen in production on the wire', async () => {
    const contract = z.fromJSONSchema(await wire('episode_checks'));
    const valid = { ...episode, checks: [{ think: true, afterStepId: 'step' }] };
    expect(contract.safeParse(valid).success).toBe(true);
    for (const steps of [[{ ...step, checks: [] }], [step, 'checks'], [], [{ ...step, ops: [] }]]) {
      expect(contract.safeParse({ ...valid, program: { ...program, steps } }).success).toBe(false);
    }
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
  });
});
