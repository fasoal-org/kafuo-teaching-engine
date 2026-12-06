/**
 * GTP DG4-WP3 T5 / WP4 T2 / WP6 (AD-6): the delivery compatibility list. A learner client
 * receives `annotate`, `reveal`, `target`, `anchor` and measured durations only when it
 * declares their capability; a client that declares nothing gets exactly the document it
 * would have got had the additions never been authored; a document without additions is
 * delivered as the SAME object. In a held scene the additions are removed for everyone
 * (never weakening the DG1-WP3 hold), and a Stage carrying them is new content for
 * condition 2. Pinned versions never keep them at generation.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  ACTION_TARGET_CAPABILITY,
  ANNOTATE_CAPABILITY,
  REVEAL_CAPABILITY,
  SPEECH_TIMING_CAPABILITY,
  VISUAL_DELIVERY_COMPATIBILITY,
  carriesDevelopmentVisualActions,
  parseClientCapabilities,
  projectDeliveryFor,
} from '@/lib/delivery/visual-action-compatibility';
import { detectAttemptBoundaries } from '@/lib/server/teaching-package/attempt-boundary';
import { heldActivitiesOf, withholdScene } from '@/lib/server/teaching-package/attempt-release';
import { applyLearnerAttemptHold } from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  screenDevelopmentVisualActions,
  screenDevelopmentVisualActionsInPlace,
} from '@/lib/server/teaching-package/development-visual-actions';

const PROVENANCE = {
  fingerprint: 'fp1:abc',
  providerId: 'p',
  modelId: 'm',
  voice: 'v',
  preparedDigest: 'd',
};

/** A slide authored WITHOUT any DG4 addition (today's package). */
function plainScene() {
  return {
    id: 'scene-1',
    type: 'slide',
    content: { type: 'slide', canvas: { elements: [{ id: 'el-eq', type: 'text' }] } },
    actions: [
      { id: 'sp', type: 'spotlight', elementId: 'el-eq' },
      { id: 's1', type: 'speech', text: 'نشوف المعادلة', audioProvenance: { ...PROVENANCE } },
      { id: 'la', type: 'laser', elementId: 'el-eq', color: '#f00' },
    ],
  };
}

/** The same slide WITH every DG4 addition. */
function enrichedScene() {
  return {
    id: 'scene-1',
    type: 'slide',
    content: { type: 'slide', canvas: { elements: [{ id: 'el-eq', type: 'text' }] } },
    actions: [
      { id: 'rv', type: 'reveal', elementIds: ['el-eq'] },
      {
        id: 'sp',
        type: 'spotlight',
        elementId: 'el-eq',
        target: { kind: 'text', text: '2x' },
        anchor: { speechActionId: 's1', textOffset: 3 },
      },
      {
        id: 's1',
        type: 'speech',
        text: 'نشوف المعادلة',
        audioProvenance: { ...PROVENANCE, measuredDurationMs: 2100 },
      },
      { id: 'an', type: 'annotate', elementId: 'el-eq', mark: 'label', label: 'الميل' },
      {
        id: 'la',
        type: 'laser',
        elementId: 'el-eq',
        color: '#f00',
        target: { kind: 'region', x: 0, y: 0, width: 0.5, height: 1 },
      },
    ],
  };
}

const NONE = new Set<string>();
const ALL = new Set([
  ANNOTATE_CAPABILITY,
  REVEAL_CAPABILITY,
  ACTION_TARGET_CAPABILITY,
  SPEECH_TIMING_CAPABILITY,
]);

describe('the compatibility list', () => {
  it('names every DG4 addition with its capability', () => {
    expect(VISUAL_DELIVERY_COMPATIBILITY).toEqual([
      { kind: 'action', actionType: 'annotate', capability: 'annotate_v1' },
      { kind: 'action', actionType: 'reveal', capability: 'reveal_v1' },
      {
        kind: 'field',
        actionTypes: ['spotlight', 'laser'],
        field: 'target',
        capability: 'action_target_v1',
      },
      {
        kind: 'field',
        actionTypes: ['spotlight', 'laser', 'annotate', 'reveal'],
        field: 'anchor',
        capability: 'speech_timing_v1',
      },
      { kind: 'provenance', field: 'measuredDurationMs', capability: 'speech_timing_v1' },
      // EXPECTATION CHANGED (GTP fix-plan V1.1 E1, DSL 0.11.9): the mark `until` field joins
      // the list in the change that adds it, under its own capability.
      {
        kind: 'field',
        actionTypes: ['annotate', 'reveal'],
        field: 'until',
        capability: 'mark_until_v1',
      },
    ]);
  });

  it('parses the header (comma separated, trimmed, lower case); it never authorizes', () => {
    expect([...parseClientCapabilities(' Reveal_V1, attempt_release_v1 ,,')]).toEqual([
      'reveal_v1',
      'attempt_release_v1',
    ]);
    expect(parseClientCapabilities(null).size).toBe(0);
  });
});

describe('projectDeliveryFor (learner delivery)', () => {
  it("a client declaring nothing gets exactly today's document (deep-equal to the plain one)", () => {
    const document = { stage: { id: 'st' }, scenes: [enrichedScene(), { id: 'q', actions: [] }] };
    expect(projectDeliveryFor(document, NONE)).toEqual({
      stage: { id: 'st' },
      scenes: [plainScene(), { id: 'q', actions: [] }],
    });
    // The single-scene (gated per-scene read) body too.
    expect(projectDeliveryFor(enrichedScene(), NONE)).toEqual(plainScene());
  });

  it('a document without additions is returned as the SAME object, for every client', () => {
    const document = { stage: { id: 'st' }, scenes: [plainScene()] };
    expect(projectDeliveryFor(document, NONE)).toBe(document);
    expect(projectDeliveryFor(document, ALL)).toBe(document);
    const scene = plainScene();
    expect(projectDeliveryFor(scene, NONE)).toBe(scene);
  });

  it('a client declaring everything gets the authored document unchanged', () => {
    const document = { scenes: [enrichedScene()] };
    expect(projectDeliveryFor(document, ALL)).toBe(document);
  });

  it('each capability unlocks exactly its own additions', () => {
    const only = (capability: string) =>
      (
        projectDeliveryFor(enrichedScene(), new Set([capability])) as ReturnType<
          typeof enrichedScene
        >
      ).actions;
    expect(only(REVEAL_CAPABILITY).map((a) => a.id)).toEqual(['rv', 'sp', 's1', 'la']);
    expect(only(ANNOTATE_CAPABILITY).map((a) => a.id)).toEqual(['sp', 's1', 'an', 'la']);
    const targeted = only(ACTION_TARGET_CAPABILITY);
    expect(targeted.find((a) => a.id === 'sp')).toEqual({
      id: 'sp',
      type: 'spotlight',
      elementId: 'el-eq',
      target: { kind: 'text', text: '2x' },
    });
    const timed = only(SPEECH_TIMING_CAPABILITY);
    expect(timed.find((a) => a.id === 'sp')).toHaveProperty('anchor');
    expect(timed.find((a) => a.id === 'sp')).not.toHaveProperty('target');
    expect(
      (timed.find((a) => a.id === 's1') as { audioProvenance: object }).audioProvenance,
    ).toHaveProperty('measuredDurationMs', 2100);
  });

  it('flags a Stage that carries any addition (new content, condition 2)', () => {
    expect(carriesDevelopmentVisualActions([plainScene()])).toBe(false);
    expect(carriesDevelopmentVisualActions([plainScene(), enrichedScene()])).toBe(true);
  });
});

describe('generation: pinned versions keep none of the additions', () => {
  it('screens a generated scene for every version outside the (empty) development set', () => {
    for (const model of [
      null,
      { key: 'g5', version: 'g5.v14' },
      { key: 'g5', version: 'g5.v15' },
    ]) {
      expect(screenDevelopmentVisualActions(enrichedScene(), model)).toEqual(plainScene());
    }
  });

  it('returns the SAME scene when there is nothing to screen', () => {
    const scene = plainScene();
    expect(screenDevelopmentVisualActions(scene, { key: 'g5', version: 'g5.v14' })).toBe(scene);
    const scenes = [plainScene(), plainScene()];
    const before = scenes.map((s) => s.actions);
    expect(screenDevelopmentVisualActionsInPlace(scenes, null)).toBe(0);
    expect(scenes.map((s) => s.actions)).toEqual(before);
    expect(scenes[0]!.actions).toBe(before[0]);
  });
});

// ---------------------------------------------------------------------------
// The DG1-WP3 hold is never weakened (WP4 T2)
// ---------------------------------------------------------------------------

const STAGE = 'stage-dg4';
const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
const SOLUTION_TEXT = 'نعوّض الميل والمقطع، فتطلع المعادلة واي يساوي اثنين إكس زائد ثلاثة.';

function heldCheckScene(extra: { preBoundary?: unknown[]; postBoundary?: unknown[] } = {}) {
  return {
    id: 'scene-check',
    stageId: STAGE,
    type: 'slide',
    order: 2,
    title: 'تحقق: الميل والمقطع',
    sourceContentUnitIds: ['u-check'],
    content: {
      type: 'slide',
      contentRole: 'worked_example',
      canvas: {
        elements: [
          {
            id: 'el-title',
            type: 'text',
            content: '<p>تحقق: الميل والمقطع</p>',
            left: 0,
            top: 0,
            width: 10,
            height: 10,
          },
          {
            id: 'el-item',
            type: 'text',
            content: `<p>${ITEM}</p>`,
            left: 0,
            top: 20,
            width: 10,
            height: 10,
          },
          {
            id: 'el-solution',
            type: 'latex',
            latex: 'y=2x+3',
            left: 5,
            top: 40,
            width: 30,
            height: 12,
          },
        ],
      },
    },
    actions: [
      { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
      ...(extra.preBoundary ?? []),
      {
        id: 's-read',
        type: 'speech',
        text: 'السؤال: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.',
      },
      { id: 's-cue', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
      ...(extra.postBoundary ?? []),
      { id: 'sp-sol', type: 'spotlight', elementId: 'el-solution' },
      { id: 's-sol', type: 'speech', text: SOLUTION_TEXT },
    ],
  };
}

const CONTEXT = {
  detector: {
    units: [{ contentUnitId: 'u-check', element: 'try_it', text: ITEM }],
  },
  subjectCode: 'MATH',
  unitTexts: new Map([['u-check', ITEM]]),
};

const PRE = [
  {
    id: 'an-pre',
    type: 'annotate',
    elementId: 'el-item',
    mark: 'label',
    label: 'y = 2x + 3',
  },
  { id: 'rv-pre', type: 'reveal', elementIds: ['el-solution'] },
];
const POST = [{ id: 'rv-post', type: 'reveal', elementIds: ['el-solution'] }];

describe('the DG1-WP3 hold with DG4 additions (never weakened)', () => {
  it('detects the same held activity with or without the additions', () => {
    const plain = detectAttemptBoundaries([heldCheckScene()] as never, CONTEXT.detector);
    const enriched = detectAttemptBoundaries(
      [heldCheckScene({ preBoundary: PRE, postBoundary: POST })] as never,
      CONTEXT.detector,
    );
    expect(heldActivitiesOf(plain).map((a) => a.activityId)).toEqual(
      heldActivitiesOf(enriched).map((a) => a.activityId),
    );
    expect(heldActivitiesOf(enriched)).toHaveLength(1);
  });

  it('a held scene carries no annotate (label text), no reveal, no target or anchor', () => {
    const scene = heldCheckScene({
      preBoundary: [
        ...PRE,
        {
          id: 'sp-target',
          type: 'spotlight',
          elementId: 'el-item',
          target: { kind: 'text', text: 'ميله 2' },
          anchor: { speechActionId: 's-read', textOffset: 4 },
        },
      ],
      postBoundary: POST,
    });
    const [activity] = heldActivitiesOf(
      detectAttemptBoundaries([scene] as never, CONTEXT.detector),
    );
    const withheld = withholdScene(scene, activity!, { itemsCard: ITEM, releaseEvents: [] });
    const text = JSON.stringify(withheld.actions);
    expect(text).not.toContain('y = 2x + 3');
    expect(text).not.toContain(SOLUTION_TEXT);
    for (const action of withheld.actions as Array<Record<string, unknown>>) {
      expect(['annotate', 'reveal']).not.toContain(action.type);
      expect(action).not.toHaveProperty('target');
      expect(action).not.toHaveProperty('anchor');
    }
    const solution = (
      withheld.content as { canvas: { elements: Array<Record<string, unknown>> } }
    ).canvas.elements.find((e) => e.id === 'el-solution');
    expect(solution).toMatchObject({ type: 'text', content: '', attemptProtected: true });
  });

  it('condition 2: a Stage with DG4 additions is withheld from a client without attempt_release_v1', async () => {
    const document = {
      stage: { id: STAGE },
      scenes: [heldCheckScene({ postBoundary: POST })],
    };
    const out = await applyLearnerAttemptHold(
      {
        body: document,
        stageId: STAGE,
        versionId: 'tpv-1',
        tenantId: '1',
        scope: null,
        capable: false,
      },
      { context: async () => CONTEXT as never, releases: vi.fn() },
    );
    expect(JSON.stringify(out.body)).not.toContain(SOLUTION_TEXT);
    expect(JSON.stringify(out.body)).not.toContain('rv-post');
  });

  it("an existing Stage (no addition) keeps today's legacy delivery (DEC-04 i)", async () => {
    const document = { stage: { id: STAGE }, scenes: [heldCheckScene()] };
    const out = await applyLearnerAttemptHold(
      {
        body: document,
        stageId: STAGE,
        versionId: 'tpv-1',
        tenantId: '1',
        scope: null,
        capable: false,
      },
      { context: async () => CONTEXT as never, releases: vi.fn() },
    );
    expect(out.body).toBe(document);
  });
});
