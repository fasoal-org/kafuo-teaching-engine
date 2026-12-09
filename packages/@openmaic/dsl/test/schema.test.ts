import { describe, it, expect } from 'vitest';
import Ajv from 'ajv';
import {
  BOARD_ELEMENT_ID,
  BOARD_GROUP_ID,
  WHITEBOARD_EPISODE_FORMAT_VERSION,
  validateAction,
  validateScene,
} from '@openmaic/dsl';
// JS codegen helper (the build-only generator); vitest/esbuild resolves it at
// runtime and tsc infers its exports via allowJs.
import { generateSchema } from '../scripts/gen-schema.mjs';

// Generate every root schema once (the generator parses the TS program a single
// time and is reused), then compile per case — no repeated heavy codegen.
const schemas = {
  Stage: generateSchema('Stage'),
  Action: generateSchema('Action'),
  SerializedScene: generateSchema('SerializedScene'),
} as const;

type GeneratedSchema = {
  definitions: Record<
    string,
    {
      type?: string;
      properties?: Record<string, Record<string, unknown>>;
      additionalProperties?: unknown;
    }
  >;
};

function validator(root: keyof typeof schemas) {
  return new Ajv({ allErrors: true, strict: false }).compile(schemas[root]);
}

describe('generated JSON Schema — asset references', () => {
  it.each(Object.entries(schemas))('%s defines AssetRef as a string', (_root, schema) => {
    expect((schema as GeneratedSchema).definitions.AssetRef).toMatchObject({ type: 'string' });
  });

  it.each(Object.entries(schemas))('%s emits only boolean deprecated keywords', (root, schema) => {
    for (const [definitionName, definition] of Object.entries(
      (schema as GeneratedSchema).definitions,
    )) {
      for (const [propertyName, property] of Object.entries(definition.properties ?? {})) {
        if (!Object.prototype.hasOwnProperty.call(property, 'deprecated')) continue;
        const path = `${root}.definitions.${definitionName}.properties.${propertyName}.deprecated`;
        expect(typeof property.deprecated, `${path} = ${JSON.stringify(property.deprecated)}`).toBe(
          'boolean',
        );
      }
    }
  });
});

describe('generated JSON Schema — Stage', () => {
  const v = validator('Stage');
  it('accepts a well-formed stage', () => {
    expect(v({ id: 's', name: 'n', createdAt: 1, updatedAt: 2 })).toBe(true);
  });
  it('rejects a stage missing required fields', () => {
    expect(v({ id: 's' })).toBe(false);
  });
  it('accepts a roster with and without the optional voice fields', () => {
    const agent = {
      id: 'gen-1',
      name: 'Narrator',
      role: 'teacher',
      persona: 'p',
      avatar: 'a',
      color: '#000',
      priority: 10,
    };
    const voiced = {
      ...agent,
      id: 'gen-2',
      voiceConfig: { providerId: 'tts', modelId: 'model-1', voiceId: 'v1' },
      voiceDesign: { identity: 'adult narrator', texture: 'low', delivery: 'calm' },
    };
    expect(
      v({
        id: 's',
        name: 'n',
        createdAt: 1,
        updatedAt: 2,
        generatedAgentConfigs: [agent, voiced],
      }),
    ).toBe(true);
  });
});

describe('generated JSON Schema — speech metadata', () => {
  const stageDefs = (schemas.Stage as GeneratedSchema).definitions;
  const actionDefs = (schemas.Action as GeneratedSchema).definitions;

  it('Stage carries the optional subjectCode and speechReadingMode properties', () => {
    expect(stageDefs.Stage.properties).toHaveProperty('subjectCode');
    expect(stageDefs.Stage.properties).toHaveProperty('speechReadingMode');
    const v = validator('Stage');
    const stage = { id: 's', name: 'n', createdAt: 1, updatedAt: 2 };
    expect(v({ ...stage, subjectCode: 'MATH', speechReadingMode: 'accessible' })).toBe(true);
    expect(v({ ...stage, speechReadingMode: 'fast' })).toBe(false);
  });

  it('Stage carries the optional teachingMode property (R1-07 / R1-06)', () => {
    expect(stageDefs.Stage.properties).toHaveProperty('teachingMode');
    const v = validator('Stage');
    const stage = { id: 's', name: 'n', createdAt: 1, updatedAt: 2 };
    expect(v(stage)).toBe(true);
    expect(v({ ...stage, teachingMode: 'slide' })).toBe(true);
    expect(v({ ...stage, teachingMode: 'whiteboard' })).toBe(true);
    expect(v({ ...stage, teachingMode: 'automatic' })).toBe(false);
    expect(v({ ...stage, teachingMode: 'video' })).toBe(false);
  });

  it('SpeechAction carries the optional audioProvenance property', () => {
    expect(actionDefs.SpeechAction.properties).toHaveProperty('audioProvenance');
    expect(actionDefs.SpeechAudioProvenance.properties).toHaveProperty('fingerprint');
    const v = validator('Action');
    expect(
      v({
        id: 'a',
        type: 'speech',
        text: 'hi',
        audioId: 'x',
        audioProvenance: {
          fingerprint: 'fp1:abc',
          policyVersion: null,
          originalDigest: 'd0',
          responseFormat: 'mp3',
          providerId: 'openai-tts',
          modelId: 'gpt-4o-mini-tts',
          voice: 'alloy',
          speed: 1,
          preparedDigest: 'd1',
          segments: 1,
          preparedChars: 2,
          originalChars: 2,
          warningCount: 0,
          generatedAt: '2026-09-28T00:00:00.000Z',
          reason: 'initial',
        },
      }),
    ).toBe(true);
  });
});

describe('generated JSON Schema — Action', () => {
  const v = validator('Action');
  it('accepts a spotlight action', () => {
    expect(v({ id: 'a', type: 'spotlight', elementId: 'e' })).toBe(true);
  });
  it('rejects an action missing its required discriminated fields', () => {
    expect(v({ id: 'a', type: 'spotlight' /* missing elementId */ })).toBe(false);
  });
});

describe('generated JSON Schema — the lecture board additions', () => {
  // The generator carries `@pattern` and `@minItems` from the annotations on the types, so
  // the schema states the canonical form validateAction enforces (`boardContractIssues`).
  const v = validator('Action');
  const definitions = (schemas.Action as GeneratedSchema).definitions;
  const text = { id: 'd', type: 'wb_draw_text', content: 'x', x: 40, y: 60 };

  it('states the two id patterns and the minimum length, the same as the validator', () => {
    // The ASCII digits are written out: `\d` is a wider set in some schema validators.
    expect(definitions.BoardElementId).toMatchObject({ type: 'string', pattern: '^wb_[0-9]+$' });
    expect(definitions.BoardGroupId).toMatchObject({ type: 'string', pattern: '^wbg_[0-9]+$' });
    expect(definitions.BoardElementId).toMatchObject({ pattern: BOARD_ELEMENT_ID.source });
    expect(definitions.BoardGroupId).toMatchObject({ pattern: BOARD_GROUP_ID.source });
    expect(definitions.WbReferAction!.properties!.elementIds).toMatchObject({
      type: 'array',
      minItems: 1,
      items: { $ref: '#/definitions/BoardElementId' },
    });
    for (const name of [
      'WbDrawTextAction',
      'WbDrawShapeAction',
      'WbDrawLatexAction',
      'WbDrawTableAction',
      'WbDrawLineAction',
    ]) {
      expect(definitions[name]!.properties!.groupId, name).toMatchObject({
        $ref: '#/definitions/BoardGroupId',
      });
    }
    // No other action declares the field, and no action accepts an undeclared one.
    for (const name of ['SpeechAction', 'WbTransformAction', 'WbDeleteAction', 'WbReferAction']) {
      expect(definitions[name]!.properties!.groupId, name).toBeUndefined();
      expect(definitions[name]!.additionalProperties, name).toBe(false);
    }
    expect(definitions.WbDrawChartAction!.properties!.groupId).toBeUndefined();
  });

  it.each([
    ['wb_refer with ["wb_3"]', { id: 'r', type: 'wb_refer', elementIds: ['wb_3'] }, true],
    ['wb_refer with two ids', { id: 'r', type: 'wb_refer', elementIds: ['wb_1', 'wb_2'] }, true],
    ['wb_refer with no elementIds', { id: 'r', type: 'wb_refer' }, false],
    ['wb_refer with a string', { id: 'r', type: 'wb_refer', elementIds: 'wb_1' }, false],
    ['wb_refer with []', { id: 'r', type: 'wb_refer', elementIds: [] }, false],
    ['wb_refer with [""]', { id: 'r', type: 'wb_refer', elementIds: [''] }, false],
    ['wb_refer with ["graph"]', { id: 'r', type: 'wb_refer', elementIds: ['graph'] }, false],
    ['wb_refer with a number', { id: 'r', type: 'wb_refer', elementIds: ['wb_1', 7] }, false],
    ['wb_refer with a group id', { id: 'r', type: 'wb_refer', elementIds: ['wbg_1'] }, false],
    ['a drawing with groupId "wbg_1"', { ...text, groupId: 'wbg_1' }, true],
    ['a drawing with no groupId', text, true],
    ['a drawing with groupId ""', { ...text, groupId: '' }, false],
    ['a drawing with groupId "graph"', { ...text, groupId: 'graph' }, false],
    ['a drawing with groupId "wbg_"', { ...text, groupId: 'wbg_' }, false],
    ['a drawing with groupId "wbg_1a"', { ...text, groupId: 'wbg_1a' }, false],
    ['a drawing with groupId 7', { ...text, groupId: 7 }, false],
    ['a drawing with groupId null', { ...text, groupId: null }, false],
    ['a speech with groupId', { id: 's', type: 'speech', text: 'x', groupId: 'wbg_1' }, false],
    ['a wb_open with groupId', { id: 'o', type: 'wb_open', groupId: 'wbg_1' }, false],
    [
      'a wb_refer with groupId',
      { id: 'r', type: 'wb_refer', elementIds: ['wb_1'], groupId: 'wbg_1' },
      false,
    ],
    [
      'wb_refer with Arabic-Indic digits',
      { id: 'r', type: 'wb_refer', elementIds: ['wb_١٢'] },
      false,
    ],
    ['a drawing with a full-width digit in its groupId', { ...text, groupId: 'wbg_１' }, false],
    ['wb_refer with a null item', { id: 'r', type: 'wb_refer', elementIds: [null] }, false],
  ])('the schema and validateAction agree: %s', (_name, action, valid) => {
    expect(v(action)).toBe(valid);
    expect(validateAction(action).valid).toBe(valid);
  });
});

describe('generated JSON Schema — SerializedScene', () => {
  const v = validator('SerializedScene');
  const slideScene = {
    id: 'sc',
    stageId: 'st',
    type: 'slide',
    title: 't',
    order: 0,
    content: {
      type: 'slide',
      canvas: {
        id: 'c',
        viewportSize: 1920,
        viewportRatio: 0.5625,
        theme: { themeColors: [], fontColor: '#000', fontName: 'Arial', backgroundColor: '#fff' },
        elements: [],
      },
    },
  };
  const legacyPBLScene = {
    id: 'legacy-pbl',
    stageId: 'st',
    type: 'pbl',
    title: 'Legacy project',
    order: 1,
    content: {
      type: 'pbl',
      projectConfig: {
        projectInfo: {
          title: 'Neighborhood garden',
          description: 'Plan a shared garden for the neighborhood.',
        },
        agents: [{ id: 'mentor-1', name: 'Mentor', role: 'mentor' }],
        issueboard: {
          issues: [{ id: 'issue-1', title: 'Choose the site', description: 'Compare options.' }],
        },
        chat: {
          messages: [{ id: 'message-1', role: 'assistant', content: 'Let us compare sites.' }],
        },
      },
    },
  };
  const plannerPBLScene = {
    id: 'planner-pbl',
    stageId: 'st',
    type: 'pbl',
    title: 'Planner project',
    order: 2,
    content: {
      type: 'pbl',
      projectV2: {
        uiPhase: 'hero',
        title: 'Build a weather station',
        description: 'Create and explain a simple weather station.',
        learningObjective: 'Interpret sensor readings and communicate uncertainty.',
        gains: ['Read sensors', 'Explain observations'],
        tags: ['science', 'sensors'],
        language: 'en-US',
        proficiency: 'beginner',
        status: 'active',
        roles: [
          {
            id: 'instructor',
            type: 'instructor',
            name: 'Instructor',
            description: 'Guides the project.',
          },
        ],
        milestones: [
          {
            id: 'milestone-1',
            title: 'Assemble the station',
            status: 'active',
            order: 0,
            microtasks: [
              {
                id: 'task-1',
                title: 'Connect the sensor',
                status: 'todo',
                assignee: 'user',
                hints: ['Check the pin labels.'],
                order: 0,
              },
            ],
            documents: [
              {
                id: 'doc-1',
                title: 'Wiring guide',
                content: '# Sensor wiring',
                docType: 'markdown',
              },
            ],
          },
        ],
        submissions: [],
        evaluations: [],
        threads: [{ agentId: 'instructor', messages: [] }],
        engagementEvents: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    },
  };
  const interactiveScene = {
    id: 'interactive-scene',
    stageId: 'st',
    type: 'interactive',
    title: 'Simulation',
    order: 3,
    content: {
      type: 'interactive',
      html: '<!doctype html><div id="simulation"></div>',
      widgetType: 'simulation',
      widgetConfig: {
        type: 'simulation',
        concept: 'projectile motion',
        variables: [{ name: 'velocity', initialValue: 12 }],
        controls: { reset: true, pause: true },
      },
    },
  };
  const whiteboardEpisodeScene = {
    id: 'wb-episode-1',
    stageId: 'st',
    type: 'whiteboard-episode',
    title: 'Whiteboard Episode',
    order: 4,
    sourceContentUnitIds: ['cu-1'],
    content: {
      type: 'whiteboard-episode',
      formatVersion: WHITEBOARD_EPISODE_FORMAT_VERSION,
      program: {
        episodeId: 'episode-1',
        title: 'حل المعادلة',
        lang: 'ar',
        steps: [
          {
            id: 'step-1',
            title: 'البداية',
            say: 'نكتب المعادلة أولا.',
            sentences: [
              {
                id: 's-1',
                text: 'نكتب المعادلة أولا.',
                delivery: { mode: 'focused', rate: 0.95, emphasis: true },
              },
            ],
            ops: [
              {
                op: 'write',
                id: 'w1',
                x: 100,
                y: 80,
                text: 'المعادلة',
                color: 'blue',
                anchor: 'start',
                underline: true,
                groupId: 'wbg_1',
                cue: { sentenceId: 's-1', text: 'المعادلة' },
              },
              { op: 'line', id: 'l1', x1: 10, y1: 20, x2: 100, y2: 20, arrow: 'both', dash: true },
              { op: 'rect', id: 'r1', x: 10, y: 40, w: 80, h: 40, fill: 'green' },
              { op: 'ellipse', id: 'e1', cx: 200, cy: 100, rx: 40, ry: 20, rotate: 15 },
              { op: 'path', id: 'p1', d: 'M 0 0 L 10 10 Z', color: 'red' },
              { op: 'equation', id: 'eq1', x: 100, y: 200, latex: 'x^2 = 4', groupId: 'wbg_2' },
              {
                op: 'table',
                id: 't1',
                x: 100,
                y: 300,
                rows: [
                  ['س', 'ص'],
                  ['1', '2'],
                ],
              },
              {
                op: 'connector',
                id: 'c1',
                from: 'eq1',
                to: 't1',
                relation: 'logical',
                label: 'نعوض',
              },
              {
                op: 'transform',
                target: 'eq1',
                kind: 'equivalence',
                latex: 'x = \\pm 2',
              },
              {
                op: 'image',
                id: 'im1',
                x: 400,
                y: 200,
                w: 300,
                h: 200,
                src: '/api/classroom-media/st/media/img-1.png',
                alt: 'شكل',
              },
              { op: 'refer', ids: ['eq1', 't1'] },
              { op: 'widget', id: 'wg1', kind: 'supply-demand', params: { shift: 1 } },
              { op: 'erase', ids: ['l1'] },
              { op: 'erase', region: { x: 0, y: 0, w: 100, h: 100 } },
              { op: 'erase', all: true },
            ],
          },
        ],
      },
    },
    actions: [{ id: 'a1', type: 'speech', text: 'نكتب المعادلة أولا.' }],
  };
  it('accepts a well-formed slide scene', () => {
    expect(v(slideScene)).toBe(true);
  });
  it('rejects a scene missing required fields', () => {
    expect(v({ id: 'sc' })).toBe(false);
  });
  it('accepts the optional sourceContentUnitIds binding on every scene kind and rejects a malformed one', () => {
    const typed = schemas.SerializedScene as unknown as GeneratedSchema;
    // Emitted on the contract's scene definitions (SceneCore is inlined per kind).
    const carrying = Object.entries(typed.definitions).filter(
      ([, def]) => def.properties && 'sourceContentUnitIds' in def.properties,
    );
    expect(carrying.length).toBeGreaterThan(0);
    for (const [, def] of carrying) {
      expect(def.properties!.sourceContentUnitIds).toMatchObject({
        type: 'array',
        items: { type: 'string' },
      });
    }
    expect(v({ ...slideScene, sourceContentUnitIds: ['2900'] })).toBe(true);
    expect(v({ ...slideScene, sourceContentUnitIds: [2900] })).toBe(false);
    expect(v({ ...slideScene, sourceContentUnitIds: '2900' })).toBe(false);
  });
  it('accepts slide content with and without the optional pedagogical metadata', () => {
    const withSemantics = (extra: Record<string, unknown>) => ({
      ...slideScene,
      content: { ...slideScene.content, ...extra },
    });
    // Legacy documents carry neither field (nor a canvas `type`).
    expect(v(slideScene)).toBe(true);
    expect(v(withSemantics({ contentRole: 'orientation' }))).toBe(true);
    expect(v(withSemantics({ contentRole: 'explanation', contentKind: 'concept' }))).toBe(true);
    // On-demand assistance is an additive, closed object beside the canvas.
    const practice = { contentRole: 'practice', contentKind: 'independent' };
    expect(v(withSemantics({ ...practice, assistance: { hint: 'h', explanation: 'e' } }))).toBe(
      true,
    );
    expect(v(withSemantics({ ...practice, assistance: { answer: 'x' } }))).toBe(false);
    // The schema checks each field's vocabulary; the role<->kind pairing is a
    // value-level rule owned by `validateScene`.
    expect(v(withSemantics({ contentRole: 'learning_objectives' }))).toBe(false);
    expect(v(withSemantics({ contentRole: 'practice', contentKind: 'bogus' }))).toBe(false);
  });
  it('keeps the pedagogical metadata off the canvas and off non-slide content', () => {
    const typed = schemas.SerializedScene as unknown as GeneratedSchema;
    expect(Object.keys(typed.definitions.SlideContent.properties ?? {})).toEqual(
      expect.arrayContaining(['contentRole', 'contentKind']),
    );
    for (const name of ['Slide', 'QuizContent']) {
      const props = Object.keys(typed.definitions[name].properties ?? {});
      expect(props).not.toContain('contentRole');
      expect(props).not.toContain('contentKind');
    }
  });
  it('accepts a realistic legacy PBL scene with opaque v1 projectConfig', () => {
    expect(v(legacyPBLScene), JSON.stringify(v.errors)).toBe(true);
  });
  it('accepts a planner-produced v2 project with the full seeded skeleton', () => {
    expect(v(plannerPBLScene), JSON.stringify(v.errors)).toBe(true);
  });
  it('accepts realistic app-owned widget config fields but rejects an unknown widget type', () => {
    expect(v(interactiveScene), JSON.stringify(v.errors)).toBe(true);
    expect(
      v({
        ...interactiveScene,
        content: {
          ...interactiveScene.content,
          widgetConfig: { ...interactiveScene.content.widgetConfig, type: 'bogus' },
        },
      }),
    ).toBe(false);
    const { type: _type, ...configWithoutType } = interactiveScene.content.widgetConfig;
    expect(
      v({
        ...interactiveScene,
        content: { ...interactiveScene.content, widgetConfig: configWithoutType },
      }),
    ).toBe(false);
  });
  it('keeps the widget config and historical PBL runtime-overlay surfaces open', () => {
    const definitions = (schemas.SerializedScene as GeneratedSchema).definitions;
    expect(definitions.WidgetConfigBase.additionalProperties).not.toBe(false);
    for (const name of ['PBLProject', 'PBLMilestone', 'PBLMicrotask', 'PBLThreadSeat']) {
      expect(definitions[name].additionalProperties, name).not.toBe(false);
    }

    const project = plannerPBLScene.content.projectV2;
    const sceneWithRuntimeOverlay = {
      ...plannerPBLScene,
      content: {
        ...plannerPBLScene.content,
        projectV2: {
          ...project,
          runtimeEvents: [],
          milestones: project.milestones.map((milestone) => ({
            ...milestone,
            microtasks: milestone.microtasks.map((microtask) => ({
              ...microtask,
              engagement: { learnerTurnCount: 2 },
            })),
          })),
        },
      },
    };
    expect(v(sceneWithRuntimeOverlay), JSON.stringify(v.errors)).toBe(true);
  });
  it('rejects a cross-kind slide/PBL content mismatch', () => {
    expect(v({ ...slideScene, content: legacyPBLScene.content })).toBe(false);
  });
  it('rejects a scene whose type disagrees with its content (type<->content bound)', () => {
    expect(v({ ...slideScene, type: 'quiz' })).toBe(false);
    expect(v({ ...slideScene, type: 'whiteboard-episode' })).toBe(false);
    expect(v({ ...whiteboardEpisodeScene, type: 'slide' })).toBe(false);
  });
  it('accepts a valid whiteboard-episode scene and rejects malformed ones in lockstep with validateScene (R1-06)', () => {
    expect(v(whiteboardEpisodeScene), JSON.stringify(v.errors)).toBe(true);
    expect(validateScene(whiteboardEpisodeScene)).toEqual({ valid: true });

    const withContent = (patch: Record<string, unknown>) => ({
      ...whiteboardEpisodeScene,
      content: { ...whiteboardEpisodeScene.content, ...patch },
    });
    const withOp = (op: unknown) => ({
      ...whiteboardEpisodeScene,
      content: {
        ...whiteboardEpisodeScene.content,
        program: {
          ...whiteboardEpisodeScene.content.program,
          steps: [{ ...whiteboardEpisodeScene.content.program.steps[0], ops: [op] }],
        },
      },
    });

    const invalidCases: [string, unknown][] = [
      ['unsupported formatVersion', withContent({ formatVersion: 2 })],
      [
        'missing program',
        { ...whiteboardEpisodeScene, content: { type: 'whiteboard-episode', formatVersion: 1 } },
      ],
      ['unknown op kind', withOp({ op: 'polygon', id: 'x' })],
      [
        'invalid groupId pattern',
        withOp({ op: 'write', id: 'w1', x: 0, y: 0, text: 'a', groupId: 'graph' }),
      ],
      ['unknown color', withOp({ op: 'write', id: 'w1', x: 0, y: 0, text: 'a', color: 'purple' })],
      ['erase without target', withOp({ op: 'erase' })],
      ['erase with two targets', withOp({ op: 'erase', ids: ['w1'], all: true })],
      ['unknown widget kind', withOp({ op: 'widget', id: 'wg', kind: 'pendulum' })],
      [
        'cross-kind slide content on whiteboard-episode scene',
        { ...whiteboardEpisodeScene, content: slideScene.content },
      ],
    ];
    for (const [label, doc] of invalidCases) {
      expect(v(doc), `schema should reject ${label}`).toBe(false);
      expect(validateScene(doc).valid, `validateScene should reject ${label}`).toBe(false);
    }
  });
});

describe('validateAction variant fields stay in lockstep with the Action schema', () => {
  // The schema is generated from the TS types, so it is the source of truth for
  // each variant's required fields and their types. These checks pin the
  // hand-written required-field map in validate.ts to it BOTH ways: it cannot
  // under-list (a schema-required field validateAction ignores), over-list (an
  // optional field validateAction wrongly demands), or mis-type a field.
  const schema = schemas.Action as {
    definitions: Record<
      string,
      {
        anyOf?: { $ref: string }[];
        properties?: Record<string, { const?: string; type?: string }>;
        required?: string[];
      }
    >;
  };
  const GOOD: Record<string, unknown> = {
    string: 's',
    number: 1,
    boolean: true,
    object: {},
    array: [],
  };
  const BAD: Record<string, unknown> = {
    string: 1,
    number: 's',
    boolean: 's',
    object: 's',
    array: {},
  };
  // A required field whose canonical form validateAction checks beyond its kind: the
  // kind table tests the container only, and the schema states the rest (below).
  const CANONICAL: Record<string, Record<string, unknown>> = {
    wb_refer: { elementIds: ['wb_1'] },
  };
  const paths = (doc: unknown) => {
    const r = validateAction(doc);
    return r.valid ? [] : r.errors.map((e) => e.path);
  };

  const branches = schema.definitions.Action.anyOf ?? [];
  for (const branch of branches) {
    const def = schema.definitions[branch.$ref.split('/').pop() as string];
    const type = def.properties?.type?.const;
    if (!type) continue;
    const required = (def.required ?? []).filter((f) => f !== 'id' && f !== 'type');
    const kinds = Object.fromEntries(required.map((f) => [f, def.properties?.[f]?.type]));

    it(`validateAction accepts a fully-typed ${type} (no over-listing)`, () => {
      const good = Object.fromEntries(
        required.map((f) => [f, CANONICAL[type]?.[f] ?? GOOD[kinds[f] ?? 'string']]),
      );
      expect(validateAction({ id: 'a', type, ...good })).toEqual({ valid: true });
    });

    it(`validateAction flags ${type}'s missing/mis-typed required fields [${required.join(', ')}]`, () => {
      for (const f of required) {
        // missing → flagged
        expect(paths({ id: 'a', type })).toContain(`/${f}`);
        // present but wrong-typed → flagged
        const st = kinds[f];
        if (typeof st === 'string' && st in BAD) {
          expect(paths({ id: 'a', type, [f]: BAD[st] })).toContain(`/${f}`);
        }
      }
    });
  }
});
