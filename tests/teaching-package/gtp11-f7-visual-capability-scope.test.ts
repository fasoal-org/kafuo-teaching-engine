/**
 * GTP fix-plan V1.1 F7-followup (owner ruling: scope on the server), the pure half:
 * - `learnerDeliveryCapabilities` keeps `reveal_v1` / `annotate_v1` only for g5.v16 and drops
 *   them for any other or unresolved Teaching Model (fail closed); every other token stays;
 * - the TE web player declares both on its document and learner reads;
 * - a pinned read with the new declaration projects exactly as today's;
 * - a held scene still loses every reveal / annotate before release, even under g5.v16 with
 *   the tokens (the DG1-WP3 hold runs first and is never weakened).
 */
import { describe, expect, it, vi } from 'vitest';

import {
  parseClientCapabilities,
  projectDeliveryFor,
} from '@/lib/delivery/visual-action-compatibility';
import {
  heldMarkerOf,
  TE_WEB_DOCUMENT_CAPABILITIES,
  TE_WEB_LEARNER_CAPABILITIES,
} from '@/lib/playback/attempt-hold';
import { applyLearnerAttemptHold } from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  DEVELOPMENT_ONLY_LEARNER_CAPABILITIES,
  learnerDeliveryCapabilities,
  lectureBoardDeliveryFor,
} from '@/lib/server/teaching-package/learner-audience';

const PREVIOUS_DOCUMENT_CAPABILITIES =
  'activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1';

describe('learnerDeliveryCapabilities', () => {
  const declared = parseClientCapabilities(TE_WEB_LEARNER_CAPABILITIES);

  it('g5.v16 honours reveal_v1 and annotate_v1 (the same set)', () => {
    expect(learnerDeliveryCapabilities(declared, 'g5.v16')).toBe(declared);
  });

  // Vertical expandable whiteboard, P7b (EXPECTATION CHANGED, labelled; was "drops exactly
  // those two tokens", with the filter `(reveal|annotate)_v1`): the web learner string now
  // also declares `lecture_board_v1`, which is development-only like the two, so three
  // tokens are dropped. Every other token is kept, in order, as before.
  it('any other or unresolved version drops exactly the development-only tokens', () => {
    for (const version of ['g5.v15', 'g5.v1', 'g5.v16-draft', '', null, undefined]) {
      const effective = learnerDeliveryCapabilities(declared, version);
      expect(effective.has('reveal_v1')).toBe(false);
      expect(effective.has('annotate_v1')).toBe(false);
      expect(effective.has('lecture_board_v1')).toBe(false);
      expect([...effective]).toEqual(
        [...declared].filter((t) => !/^(reveal|annotate|lecture_board)_v1$/.test(t)),
      );
      expect([...effective]).toEqual([
        'attempt_release_v1',
        'activity_v1',
        'pause_v1',
        'typed_answer_v1',
        'activity_conditional_v1',
        'mark_until_v1',
      ]);
    }
  });

  it('a declaration without them is returned unchanged', () => {
    const plain = parseClientCapabilities(PREVIOUS_DOCUMENT_CAPABILITIES);
    expect(learnerDeliveryCapabilities(plain, 'g5.v15')).toBe(plain);
    expect(learnerDeliveryCapabilities(plain, null)).toBe(plain);
  });
});

/**
 * Vertical expandable whiteboard, plan §4.10: `lecture_board_v1` is a development-only token
 * (dropped for every other version and for one that could not be resolved), and the delivery
 * predicate reads the set AFTER that filter. The web client declares the token in both of
 * its strings, in the same commit that makes the server keep the board for it.
 */
describe('lecture_board_v1 and the lecture board delivery predicate', () => {
  const STAFF = { purpose: 'learner', audience: 'staff_preview' } as const;
  const LEARNER = { purpose: 'learner' } as const;
  /** The two strings of the web client as they were before this phase. */
  const DOCUMENT_BEFORE =
    'activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1';
  const LEARNER_BEFORE = `attempt_release_v1,${DOCUMENT_BEFORE}`;

  it('the web client declares it on both reads, and every other token of both is as it was', () => {
    expect(TE_WEB_DOCUMENT_CAPABILITIES).toBe(`${DOCUMENT_BEFORE},lecture_board_v1`);
    expect(TE_WEB_LEARNER_CAPABILITIES).toBe(`${LEARNER_BEFORE},lecture_board_v1`);
    // The document read still never declares the release capability.
    expect(parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES).has('attempt_release_v1')).toBe(
      false,
    );
  });

  it('the token is in the development-only list, beside the two it already held', () => {
    expect([...DEVELOPMENT_ONLY_LEARNER_CAPABILITIES]).toEqual([
      'reveal_v1',
      'annotate_v1',
      'lecture_board_v1',
    ]);
  });

  it('g5.v16 keeps it (the same set); any other or unresolved version drops it', () => {
    for (const raw of [TE_WEB_DOCUMENT_CAPABILITIES, TE_WEB_LEARNER_CAPABILITIES]) {
      const declared = parseClientCapabilities(raw);
      expect(learnerDeliveryCapabilities(declared, 'g5.v16')).toBe(declared);
      for (const version of ['g5.v15', 'g5.v1', 'g5.v16-draft', 'G5.V16', '', null, undefined]) {
        const effective = learnerDeliveryCapabilities(declared, version);
        expect(effective.has('lecture_board_v1'), String(version)).toBe(false);
        // Every token that is not development-only is kept, in order.
        expect([...effective], String(version)).toEqual(
          [...declared].filter((t) => !/^(reveal|annotate|lecture_board)_v1$/.test(t)),
        );
      }
    }
  });

  it('a declaration of the token alone is dropped to nothing outside g5.v16', () => {
    const only = parseClientCapabilities('lecture_board_v1');
    expect([...learnerDeliveryCapabilities(only, 'g5.v15')]).toEqual([]);
    expect([...learnerDeliveryCapabilities(only, null)]).toEqual([]);
    expect(learnerDeliveryCapabilities(only, 'g5.v16')).toBe(only);
  });

  it('true only for a staff preview grant, the g5.v16 model and the declared token', () => {
    const capabilities = learnerDeliveryCapabilities(
      parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES),
      'g5.v16',
    );
    expect(
      lectureBoardDeliveryFor({ grant: STAFF, teachingModelVersion: 'g5.v16', capabilities }),
    ).toBe(true);
  });

  it('condition 2 missing: any grant that is not a staff preview learner grant', () => {
    const capabilities = parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES);
    for (const grant of [
      LEARNER,
      { purpose: 'preview' },
      { purpose: 'edit' },
      {},
      // The audience on a grant that is not a learner grant is not a staff preview.
      { purpose: 'preview', audience: 'staff_preview' },
      { purpose: 'edit', audience: 'staff_preview' },
      { audience: 'staff_preview' },
    ] as const) {
      expect(
        lectureBoardDeliveryFor({
          grant: grant as Parameters<typeof lectureBoardDeliveryFor>[0]['grant'],
          teachingModelVersion: 'g5.v16',
          capabilities,
        }),
        JSON.stringify(grant),
      ).toBe(false);
    }
  });

  it('condition 3 missing: another model, or one that was not resolved', () => {
    const capabilities = parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES);
    for (const version of [
      'g5.v15',
      'g5.v1',
      'g5.v17',
      'g5.v16-draft',
      'G5.V16',
      '',
      null,
      undefined,
    ]) {
      expect(
        lectureBoardDeliveryFor({ grant: STAFF, teachingModelVersion: version, capabilities }),
        String(version),
      ).toBe(false);
    }
  });

  it('condition 4 missing: the client did not declare the token', () => {
    for (const raw of [
      DOCUMENT_BEFORE,
      LEARNER_BEFORE,
      PREVIOUS_DOCUMENT_CAPABILITIES,
      '',
      'lecture_board',
      'lecture_board_v2',
    ]) {
      expect(
        lectureBoardDeliveryFor({
          grant: STAFF,
          teachingModelVersion: 'g5.v16',
          capabilities: learnerDeliveryCapabilities(parseClientCapabilities(raw), 'g5.v16'),
        }),
        raw,
      ).toBe(false);
    }
  });

  it('the token declared under another model never reaches the predicate', () => {
    // The route filters the set with the resolved model first, then asks the predicate.
    for (const version of ['g5.v15', null]) {
      const capabilities = learnerDeliveryCapabilities(
        parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES),
        version,
      );
      expect(capabilities.has('lecture_board_v1')).toBe(false);
      // Even if the model were then read as g5.v16, the filtered set holds no token.
      expect(
        lectureBoardDeliveryFor({ grant: STAFF, teachingModelVersion: 'g5.v16', capabilities }),
      ).toBe(false);
    }
  });
});

describe('the TE web player declares reveal_v1 and annotate_v1 on learner reads', () => {
  it('document and learner-stage declarations both carry them', () => {
    for (const raw of [TE_WEB_DOCUMENT_CAPABILITIES, TE_WEB_LEARNER_CAPABILITIES]) {
      const set = parseClientCapabilities(raw);
      expect(set.has('reveal_v1')).toBe(true);
      expect(set.has('annotate_v1')).toBe(true);
    }
  });

  it('a pinned (g5.v15) read with the new declaration projects exactly as today', () => {
    const doc = {
      id: 'stage',
      scenes: [
        {
          id: 'sc',
          actions: [
            { id: 's0', type: 'speech', text: 'x' },
            { id: 'an1', type: 'annotate', elementId: 'el', mark: 'circle' },
            { id: 'rv1', type: 'reveal', elementIds: ['el-2'] },
          ],
        },
      ],
    };
    const today = projectDeliveryFor(doc, parseClientCapabilities(PREVIOUS_DOCUMENT_CAPABILITIES));
    const now = projectDeliveryFor(
      doc,
      learnerDeliveryCapabilities(parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES), 'g5.v15'),
    );
    expect(JSON.stringify(now)).toBe(JSON.stringify(today));
    const v16 = projectDeliveryFor(
      doc,
      learnerDeliveryCapabilities(parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES), 'g5.v16'),
    );
    expect(v16).toBe(doc);
  });
});

// ---------------------------------------------------------------------------
// A held scene: reveal / annotate stay stripped before release (fixture as in the DG4
// delivery-compatibility test).
// ---------------------------------------------------------------------------

const STAGE = 'stage-f7-held';
const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
const SOLUTION_TEXT = 'نعوّض الميل والمقطع، فتطلع المعادلة واي يساوي اثنين إكس زائد ثلاثة.';

function heldCheckScene() {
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
            content: '<p>تحقق</p>',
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
      { id: 'an-pre', type: 'annotate', elementId: 'el-item', mark: 'label', label: 'y = 2x + 3' },
      { id: 'rv-pre', type: 'reveal', elementIds: ['el-solution'] },
      {
        id: 's-read',
        type: 'speech',
        text: 'السؤال: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.',
      },
      { id: 's-cue', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
      { id: 'rv-post', type: 'reveal', elementIds: ['el-solution'] },
      { id: 'sp-sol', type: 'spotlight', elementId: 'el-solution' },
      { id: 's-sol', type: 'speech', text: SOLUTION_TEXT },
    ],
  };
}

const CONTEXT = {
  detector: { units: [{ contentUnitId: 'u-check', element: 'try_it', text: ITEM }] },
  subjectCode: 'MATH',
  unitTexts: new Map([['u-check', ITEM]]),
};

describe('held scenes still withhold reveal / annotate before release', () => {
  for (const [label, raw, capable] of [
    ['document read', TE_WEB_DOCUMENT_CAPABILITIES, false],
    ['per-scene read', TE_WEB_LEARNER_CAPABILITIES, true],
  ] as const) {
    it(`${label}: g5.v16 with the tokens, a held scene carries no reveal / annotate`, async () => {
      const plain = {
        id: 'scene-plain',
        stageId: STAGE,
        type: 'slide',
        order: 1,
        title: 'شرح',
        content: { type: 'slide', canvas: { elements: [] } },
        actions: [
          { id: 's-plain', type: 'speech', text: 'نشرح الفكرة.' },
          { id: 'an-plain', type: 'annotate', elementId: 'el-x', mark: 'circle' },
          { id: 'rv-plain', type: 'reveal', elementIds: ['el-y'] },
        ],
      };
      const document = { stage: { id: STAGE }, scenes: [plain, heldCheckScene()] };
      const held = await applyLearnerAttemptHold(
        {
          body: document,
          stageId: STAGE,
          versionId: 'tpv-f7',
          tenantId: '1',
          scope: null,
          capable,
        },
        { context: async () => CONTEXT as never, releases: vi.fn(async () => []) as never },
      );
      const delivered = projectDeliveryFor(
        held.body,
        learnerDeliveryCapabilities(parseClientCapabilities(raw), 'g5.v16'),
      ) as { scenes: Array<{ actions?: Array<{ type: string; id: string }> }> };
      const text = JSON.stringify(delivered);
      expect(text).not.toContain(SOLUTION_TEXT);
      expect(text).not.toContain('y = 2x + 3');
      // The non-held scene keeps its delivered reveal / annotate (g5.v16 + tokens).
      expect((delivered.scenes[0]!.actions ?? []).map((a) => a.id)).toEqual([
        's-plain',
        'an-plain',
        'rv-plain',
      ]);
      // The held scene is delivered (held), with no reveal / annotate before release.
      const heldScene = delivered.scenes[1]!;
      expect(heldMarkerOf(heldScene)).toMatchObject({ state: 'held' });
      expect((heldScene.actions ?? []).map((a) => a.id)).toContain('sp-item');
      for (const scene of [heldScene]) {
        for (const action of scene.actions ?? []) {
          expect(['annotate', 'reveal']).not.toContain(action.type);
        }
      }
    });
  }
});
