/**
 * Warnings a person may accept (warning acceptance design, 28 Nov 2026): the one rule, and
 * the three gates that use it, with FAKE warnings.
 *
 * Owner, 28 Nov 2026: the code does not have the last word. A warning that no valid
 * acceptance covers refuses Submit or Approve with `WARNING_ACCEPTANCE_REQUIRED` and its
 * structured details; one that an acceptance still covers does not block; when the scope
 * changes the acceptance stops counting and the warning refuses again.
 *
 * No real check is converted yet, so both source registries are empty in production. These
 * tests push a fake source into them and clear it again: the gates' own code runs whole.
 * PGlite (in-process), the harness of submit-blockers-parity.test.ts.
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { ensureDocumentSchema, ensureStageMetaSchema } from '@/tests/teaching-package/helpers';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  readVersion,
} from '@/lib/persistence/teaching-package';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  boardRenderScopeDigest,
  MAX_ACCEPTED_WARNINGS,
  parseAcceptedWarnings,
  resolveGateWarnings,
  reviewScopeDigest,
  slideReviewScopeDigest,
  slideScopeDigest,
  unitScopeDigest,
  warningAcceptanceRequired,
  type GateWarning,
  type ResolvedWarning,
  type WarningAcceptanceRef,
} from '@/lib/server/teaching-package/gate-warnings';
import { reviewInputDigest } from '@/lib/server/teaching-package/package-review-input';
import {
  WARNING_SOURCES,
  resolveVersionWarnings,
  teachingIntentWarningSource,
  type WarningSource,
} from '@/lib/server/teaching-package/gate-warning-sources';
import { stampGenerationAlignmentBaselines } from '@/lib/server/teaching-package/alignment';
import { approve, submitBlockers, submitForReview } from '@/lib/server/teaching-package/lifecycle';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';
import { makeDocument, makeOutline, makeSlideScene } from '../agent-runtime/_stage-fixtures';

const FEYNMAN = { skillId: 'feynman-learning', version: 'v1' };
const LECTURE = { skillId: 'lecture-style', version: 'v1' };
const TENANT = 'tenant-warnings';
const V12 = 'g5.v12';
const V11 = 'g5.v11';

const flow: TeachingFlowEntry[] = [
  {
    stage: 'lesson_introduction',
    instructions: 'i',
    skillPolicy: {
      required: [],
      preferred: [],
      allowed: [FEYNMAN, LECTURE],
      combinationRestrictions: [],
    },
  },
  {
    stage: 'outcome_teaching_cards',
    instructions: 'c',
    skillPolicy: {
      required: [],
      preferred: [],
      allowed: [FEYNMAN, LECTURE],
      combinationRestrictions: [],
    },
  },
];

function rawGovernedScenes(stageId: string): AppScene[] {
  return [
    {
      ...makeSlideScene('s1', stageId, 1),
      teachingStage: { key: 'lesson_introduction', flowIndex: 0 },
      teachingSkills: { primary: FEYNMAN, classification: 'instructional' as const },
    },
    {
      ...makeSlideScene('s2', stageId, 2),
      teachingStage: { key: 'outcome_teaching_cards', flowIndex: 1 },
      teachingSkills: { classification: 'non-instructional' as const },
    },
  ];
}

const governedScenes = (stageId: string) =>
  stampGenerationAlignmentBaselines(rawGovernedScenes(stageId), 1);

/** A slide kept with a generation issue: Submit's first refusal. */
const withIssue = (scenes: AppScene[]) =>
  scenes.map((scene) =>
    scene.id === 's2'
      ? { ...scene, generationIssues: [{ code: 'ORIENTATION_VISUAL_MISSING', message: 'x' }] }
      : scene,
  );

class PGlitePool {
  constructor(readonly db: PGlite) {}

  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }

  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }

  async end() {
    await this.db.close();
  }
}

// ------------------------------------------------------------------ the fake warnings

const SUBMIT_WARNING: Omit<GateWarning, 'scope'> = {
  code: 'SLIDE_FAKE_ORDER',
  gate: 'submit',
  messageKey: 'teachingPackage.warnings.fakeOrder',
  message: 'Slide 2 is not in the order the book prints.',
  params: { position: 2 },
  scenes: [{ id: 's2', position: 2, title: 'Scene 2' }],
  units: [],
  fixActions: [{ id: 'move_to_book_place', kind: 'move_slide' }],
  accepterRole: 'teacher',
  reasonRequired: true,
};

const APPROVE_WARNING: Omit<GateWarning, 'scope'> = {
  code: 'FAKE_REVIEW_FAILED_TWICE',
  gate: 'approve',
  messageKey: 'teachingPackage.warnings.fakeReviewFailed',
  message: 'The AI review failed twice in a row.',
  params: {},
  scenes: [],
  units: [{ id: 'u9', title: 'Unit 9' }],
  fixActions: [],
  accepterRole: 'reviewer',
  reasonRequired: true,
};

/**
 * The submit warning about slide s2, its digest read from the live slides the context
 * hands over (the same connection as the gate), as a real source does. Never through the
 * owner-scoped document store: inside Approve's transaction that hangs the request.
 */
const submitSource: WarningSource = async (context) => {
  const scope = (await context.scenes()).filter((scene) => scene.id === 's2');
  return [
    {
      ...SUBMIT_WARNING,
      scenes: scope.map((scene) => ({ id: scene.id, position: scene.order, title: scene.title })),
      scope: {
        kind: 'slides',
        sceneIds: ['s2'],
        unitIds: [],
        digest: slideScopeDigest(scope),
      },
    },
  ];
};

const approveSource: WarningSource = async () => [
  {
    ...APPROVE_WARNING,
    scope: { kind: 'units', sceneIds: [], unitIds: ['u9'], digest: unitScopeDigest(['u9']) },
  },
];

/** How often each source was asked: a v11 package must not reach it at all. */
const asked = { submit: 0, approve: 0 };
const countingSubmit: WarningSource = async (context) => {
  asked.submit += 1;
  return submitSource(context);
};
const countingApprove: WarningSource = async (context) => {
  asked.approve += 1;
  return approveSource(context);
};

interface RefusalDetails {
  gate: string;
  warnings: ResolvedWarning[];
}

function detailsOf(error: TeachingPackageError): RefusalDetails {
  return error.details as RefusalDetails;
}

/** The refusal `promise` throws, or a failure: a submission is never "no refusal" here. */
async function refusalOf(promise: Promise<unknown>): Promise<TeachingPackageError> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(TeachingPackageError);
  return error as TeachingPackageError;
}

let acceptances = 0;
/** What the admin sends back: the refusal's warning, by its identity, role and digest. */
function acceptanceOf(warning: ResolvedWarning): WarningAcceptanceRef {
  acceptances += 1;
  return {
    acceptanceId: `acc-${acceptances}`,
    code: warning.code,
    accepterRole: warning.accepterRole,
    scope: warning.scope,
  };
}

describe('the rule (gate-warnings.ts)', () => {
  const scope = (digest: string, sceneIds: string[] = ['s2']) => ({
    kind: 'slides' as const,
    sceneIds,
    unitIds: [],
    digest,
  });
  const warning: GateWarning = { ...SUBMIT_WARNING, scope: scope('digest-A') };
  const acceptance = (overrides: Partial<WarningAcceptanceRef> = {}): WarningAcceptanceRef => ({
    acceptanceId: 'acc-1',
    code: warning.code,
    accepterRole: warning.accepterRole,
    scope: warning.scope,
    ...overrides,
  });

  it('leaves a warning nobody accepted blocking', () => {
    const [resolved] = resolveGateWarnings([warning], []);
    expect(resolved).toMatchObject({ accepted: false, acceptanceId: null });
  });

  it('covers a warning whose code, role, scope and digest an acceptance repeats', () => {
    const [resolved] = resolveGateWarnings([warning], [acceptance()]);
    expect(resolved).toMatchObject({ accepted: true, acceptanceId: 'acc-1' });
  });

  it('does not cover it when the digest moved: the scope changed after the acceptance', () => {
    const [resolved] = resolveGateWarnings([warning], [acceptance({ scope: scope('digest-B') })]);
    expect(resolved.accepted).toBe(false);
  });

  it('does not cover it when it was accepted as another role', () => {
    // The same warning about the same slides, reserved for the reviewer: a teacher's
    // acceptance never stands in for the reviewer's own decision.
    const reviewers: GateWarning = {
      ...warning,
      gate: 'approve',
      accepterRole: 'reviewer',
    };
    const [resolved] = resolveGateWarnings([reviewers], [acceptance({ accepterRole: 'teacher' })]);
    expect(resolved.accepted).toBe(false);
  });

  it('tells apart two warnings about the same slides by the scope key', () => {
    const first: GateWarning = { ...warning, scope: { ...scope('digest-A'), key: 'finding-1' } };
    const second: GateWarning = { ...warning, scope: { ...scope('digest-A'), key: 'finding-2' } };
    const plain: GateWarning = warning;

    const [a, b, c] = resolveGateWarnings(
      [first, second, plain],
      [acceptance({ scope: { ...scope('digest-A'), key: 'finding-1' } })],
    );
    expect([a!.accepted, b!.accepted, c!.accepted]).toEqual([true, false, false]);
  });

  it('does not cover another code, another slide, or another kind of scope', () => {
    expect(
      resolveGateWarnings([warning], [acceptance({ code: 'SOMETHING_ELSE' })])[0]!.accepted,
    ).toBe(false);
    expect(
      resolveGateWarnings([warning], [acceptance({ scope: scope('digest-A', ['s1']) })])[0]!
        .accepted,
    ).toBe(false);
    expect(
      resolveGateWarnings(
        [warning],
        [acceptance({ scope: { ...scope('digest-A'), kind: 'review' } })],
      )[0]!.accepted,
    ).toBe(false);
  });

  it('reads the scope as a set: the order the ids are named in never matters', () => {
    const two: GateWarning = { ...warning, scope: scope('digest-A', ['s2', 's1']) };
    expect(
      resolveGateWarnings([two], [acceptance({ scope: scope('digest-A', ['s1', 's2']) })])[0]!
        .accepted,
    ).toBe(true);
  });

  it('names every unaccepted warning in the refusal, with its gate', () => {
    const error = warningAcceptanceRequired('submit', [
      { ...warning, accepted: false, acceptanceId: null },
      { ...APPROVE_WARNING, scope: scope('d'), accepted: false, acceptanceId: null },
    ]);
    expect(error.code).toBe('WARNING_ACCEPTANCE_REQUIRED');
    expect(error.status).toBe(409);
    expect((error.details as RefusalDetails).gate).toBe('submit');
    expect((error.details as RefusalDetails).warnings.map((entry) => entry.code)).toEqual([
      'SLIDE_FAKE_ORDER',
      'FAKE_REVIEW_FAILED_TWICE',
    ]);
  });

  describe('the digests are the reviewer’s own', () => {
    const slide = (title: string, left: number, text: string): AppScene => {
      const base = makeSlideScene('s2', 'stage', 2, title);
      const content = base.content as Extract<AppScene['content'], { type: 'slide' }>;
      return {
        ...base,
        content: {
          ...content,
          canvas: {
            ...content.canvas,
            elements: [
              { id: 't', type: 'text', left, top: 10, width: 10, height: 10, rotate: 0, text },
            ],
          },
        },
      } as unknown as AppScene;
    };

    it('a slide scope changes with the slide’s content, not with a pure move', () => {
      const before = slide('Title', 10, 'text');
      expect(slideScopeDigest([slide('Title', 10, 'text')])).toBe(slideScopeDigest([before]));
      expect(slideScopeDigest([slide('Title', 999, 'text')])).toBe(slideScopeDigest([before]));
      expect(slideScopeDigest([slide('Title', 10, 'other')])).not.toBe(slideScopeDigest([before]));
      expect(slideScopeDigest([slide('Edited', 10, 'text')])).not.toBe(slideScopeDigest([before]));
    });

    it('a slide scope does not depend on the order the slides are given in', () => {
      const a = makeSlideScene('a', 'stage', 1);
      const b = makeSlideScene('b', 'stage', 2);
      expect(slideScopeDigest([a, b])).toBe(slideScopeDigest([b, a]));
    });

    it('a review scope follows slide order', () => {
      const a = makeSlideScene('a', 'stage', 1);
      const b = makeSlideScene('b', 'stage', 2);
      // The reviewer's own digest of exactly these slides, as it reads them: sorted by each
      // slide's `order`, so the list's own order is nothing.
      expect(reviewScopeDigest([a, b])).toBe(reviewInputDigest([a, b]));
      expect(reviewScopeDigest([a, b])).toBe(reviewScopeDigest([b, a]));
      // The same slides with their places swapped is another review input.
      expect(
        reviewScopeDigest([
          { ...a, order: 2 },
          { ...b, order: 1 },
        ]),
      ).not.toBe(reviewScopeDigest([a, b]));
    });

    it('one slide’s review scope is that slide alone', () => {
      const a = makeSlideScene('a', 'stage', 1);
      expect(slideReviewScopeDigest(a)).not.toBe(
        slideReviewScopeDigest(makeSlideScene('a', 'stage', 1, 'T')),
      );
    });

    it('a unit scope is the units, in any order', () => {
      expect(unitScopeDigest(['u1', 'u2'])).toBe(unitScopeDigest(['u2', 'u1']));
      expect(unitScopeDigest(['u1'])).not.toBe(unitScopeDigest(['u1', 'u2']));
    });

    it('a board render scope is the checked board input with the findings it names', () => {
      const findings = [
        { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_2', 'wb_1'] },
        { code: 'WB_PREFLIGHT_TARGET_MISSING', elementIds: ['wb_9'] },
      ];
      const digest = boardRenderScopeDigest('input-A', findings);
      // The form of every scope digest: 22 characters of base64url, inside the 64 the wire takes.
      expect(digest).toMatch(/^[A-Za-z0-9_-]{22}$/);
      // The ids of a finding and the list itself are read sorted.
      expect(
        boardRenderScopeDigest('input-A', [
          { code: 'WB_PREFLIGHT_TARGET_MISSING', elementIds: ['wb_9'] },
          { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1', 'wb_2'] },
        ]),
      ).toBe(digest);
      // Another board input, another finding, another id: another scope.
      expect(boardRenderScopeDigest('input-B', findings)).not.toBe(digest);
      expect(boardRenderScopeDigest('input-A', findings.slice(0, 1))).not.toBe(digest);
      expect(
        boardRenderScopeDigest('input-A', [
          { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1'] },
          findings[1]!,
        ]),
      ).not.toBe(digest);
      // A finding with no id is a finding of its own.
      expect(
        boardRenderScopeDigest('input-A', [{ code: 'WB_PREFLIGHT_REPLAY_FAILED', elementIds: [] }]),
      ).not.toBe(boardRenderScopeDigest('input-A', []));
    });

    it('the board render warning is told apart from the board warning by its code and its key', () => {
      const scope = (key: string, digest: string) => ({
        kind: 'slides' as const,
        sceneIds: ['s2'],
        unitIds: [],
        digest,
        key,
      });
      const render: GateWarning = {
        ...SUBMIT_WARNING,
        code: 'LECTURE_BOARD_RENDER_DEFECT',
        scope: scope('s2:board-render', 'digest-R'),
      };
      const accepted = (code: string, key: string, digest: string): WarningAcceptanceRef => ({
        acceptanceId: 'acc-board',
        code,
        accepterRole: render.accepterRole,
        scope: scope(key, digest),
      });
      // An accepted board warning never covers it: not with its own code, and not even if
      // someone gave it the render warning's code or its digest.
      for (const acceptance of [
        accepted('LECTURE_BOARD_UNVERIFIED', 's2:board', 'digest-R'),
        accepted('LECTURE_BOARD_STRIPPED', 's2:board', 'digest-R'),
        accepted('LECTURE_BOARD_RENDER_DEFECT', 's2:board', 'digest-R'),
        accepted('LECTURE_BOARD_UNVERIFIED', 's2:board-render', 'digest-R'),
      ]) {
        expect(resolveGateWarnings([render], [acceptance])[0]!.accepted).toBe(false);
      }
      // Its own acceptance covers it, until the digest moves.
      expect(
        resolveGateWarnings(
          [render],
          [accepted('LECTURE_BOARD_RENDER_DEFECT', 's2:board-render', 'digest-R')],
        )[0]!.accepted,
      ).toBe(true);
      expect(
        resolveGateWarnings(
          [render],
          [accepted('LECTURE_BOARD_RENDER_DEFECT', 's2:board-render', 'digest-Q')],
        )[0]!.accepted,
      ).toBe(false);
    });
  });

  describe('acceptedWarnings on the wire', () => {
    it('reads a well-formed list, with the role it was accepted as and a scope key', () => {
      expect(
        parseAcceptedWarnings([
          {
            acceptanceId: 'acc-1',
            code: 'C',
            accepterRole: 'teacher',
            scope: { kind: 'slides', sceneIds: ['s2'], digest: 'd', key: 'finding-1' },
          },
        ]),
      ).toEqual([
        {
          acceptanceId: 'acc-1',
          code: 'C',
          accepterRole: 'teacher',
          scope: {
            kind: 'slides',
            sceneIds: ['s2'],
            unitIds: [],
            digest: 'd',
            key: 'finding-1',
          },
        },
      ]);
    });

    it('is none when absent', () => {
      expect(parseAcceptedWarnings(undefined)).toEqual([]);
    });

    it('takes a scope with more slides than there are acceptances', () => {
      // A scope this engine raised must always come back: a cap here could lock a package.
      const many = Array.from({ length: MAX_ACCEPTED_WARNINGS + 50 }, (_, index) => `s${index}`);
      const [read] = parseAcceptedWarnings([
        {
          acceptanceId: 'acc-1',
          code: 'C',
          accepterRole: 'teacher',
          scope: { kind: 'slides', sceneIds: many, digest: 'd' },
        },
      ]);
      expect(read!.scope.sceneIds).toHaveLength(many.length);
    });

    it.each([
      ['not a list', 'nope'],
      ['a list that is too long', Array.from({ length: MAX_ACCEPTED_WARNINGS + 1 }, () => ({}))],
      ['an entry that is not an object', ['nope']],
      ['an entry without a scope', [{ acceptanceId: 'a', code: 'C', accepterRole: 'teacher' }]],
      [
        'an unknown scope kind',
        [
          {
            acceptanceId: 'a',
            code: 'C',
            accepterRole: 'teacher',
            scope: { kind: 'pages', digest: 'd' },
          },
        ],
      ],
      [
        'a missing digest',
        [{ acceptanceId: 'a', code: 'C', accepterRole: 'teacher', scope: { kind: 'slides' } }],
      ],
      [
        'an empty code',
        [
          {
            acceptanceId: 'a',
            code: '',
            accepterRole: 'teacher',
            scope: { kind: 'slides', digest: 'd' },
          },
        ],
      ],
      [
        'a list of ids that is not one',
        [
          {
            acceptanceId: 'a',
            code: 'C',
            accepterRole: 'teacher',
            scope: { kind: 'slides', sceneIds: 's2', digest: 'd' },
          },
        ],
      ],
      ['no role', [{ acceptanceId: 'a', code: 'C', scope: { kind: 'slides', digest: 'd' } }]],
      [
        'a role that is not one of the three',
        [
          {
            acceptanceId: 'a',
            code: 'C',
            accepterRole: 'robot',
            scope: { kind: 'slides', digest: 'd' },
          },
        ],
      ],
      [
        'a blank key',
        [
          {
            acceptanceId: 'a',
            code: 'C',
            accepterRole: 'teacher',
            scope: { kind: 'slides', digest: 'd', key: '   ' },
          },
        ],
      ],
    ])('refuses %s as INVALID_REQUEST: never read as "none"', async (_name, value) => {
      const error = await refusalOf(Promise.resolve().then(() => parseAcceptedWarnings(value)));
      expect(error.code).toBe('INVALID_REQUEST');
    });
  });
});

// ------------------------------------------------------------------ the gates

describe('the gates with fake warnings', () => {
  let pool: PGlitePool;
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}-warnings-${(counter += 1)}`;
  const qp = () => pool as never;
  const txPool = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://warnings-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
    WARNING_SOURCES.submit.length = 0;
    WARNING_SOURCES.approve.length = 0;
    asked.submit = 0;
    asked.approve = 0;
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  function makeStore() {
    return createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
  }

  /** A governed package on `model` (version and attempt agree, so the lineage holds). */
  async function seed(
    model: string,
    scenes: (stageId: string) => AppScene[] = governedScenes,
  ): Promise<{ versionId: string; stageId: string }> {
    const item = { type: 'lesson' as const, id: nextId('li') };
    const stageId = nextId('stage');
    await makeStore().saveDocument(makeDocument(stageId, 'Warnings', scenes(stageId)));
    const versionId = nextId('tpv');
    const attemptId = nextId('tpa');
    const teachingModel = { key: 'g5', version: model };
    await insertVersion(qp(), {
      id: versionId,
      aggregate: { tenantId: TENANT, learningItem: item },
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      currentAttemptId: attemptId,
      teachingModel,
      now: 1,
    });
    await insertAttempt(qp(), {
      id: attemptId,
      aggregate: { tenantId: TENANT, learningItem: item },
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'actor-1',
      teachingModel,
      teachingSkillsContract: 'kafuo.teaching-skills.v1',
      inputSnapshot: {
        learningItem: item,
        teachingModel,
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'p',
        pdfContentSummary: null,
        requestedAt: 1,
        teachingFlow: flow,
      },
      now: 1,
    });
    return { versionId, stageId };
  }

  const command = (versionId: string, acceptedWarnings?: WarningAcceptanceRef[]) => ({
    tenantId: TENANT,
    versionId,
    actorRef: 'reviewer-1',
    ...(acceptedWarnings ? { acceptedWarnings } : {}),
  });

  const statusOf = async (versionId: string) =>
    (await readVersion(qp(), versionId, { tenantId: TENANT }))!.status;

  /**
   * Slide s2 regenerated with a new title, saved the way a regeneration leaves the Stage:
   * new content and a fresh alignment baseline, so nothing else refuses first. (A hand
   * edit keeps the old baseline and is refused `SKILL_ALIGNMENT_UNRESOLVED` before any
   * warning; that gate is not this mechanism's.)
   */
  async function regenerateSlideTitle(stageId: string, title: string) {
    const regenerated = governedScenes(stageId).map((scene) =>
      scene.id === 's2' ? { ...scene, title } : scene,
    );
    await makeStore().saveDocument(
      makeDocument(stageId, 'Warnings', stampGenerationAlignmentBaselines(regenerated, 1)),
    );
  }

  describe('Submit', () => {
    it('refuses with WARNING_ACCEPTANCE_REQUIRED and the warning’s details', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V12);

      const error = await refusalOf(submitForReview(txPool(), command(versionId)));

      expect(error.code).toBe('WARNING_ACCEPTANCE_REQUIRED');
      expect(error.status).toBe(409);
      const { gate, warnings } = detailsOf(error);
      expect(gate).toBe('submit');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({
        code: 'SLIDE_FAKE_ORDER',
        gate: 'submit',
        messageKey: 'teachingPackage.warnings.fakeOrder',
        message: 'Slide 2 is not in the order the book prints.',
        params: { position: 2 },
        scenes: [{ id: 's2', position: 2, title: 'Scene 2' }],
        fixActions: [{ id: 'move_to_book_place', kind: 'move_slide' }],
        accepterRole: 'teacher',
        // Owner, 17 Dec 2026: the source asked for a reason; Submit never does.
        reasonRequired: false,
      });
      expect(warnings[0]!.scope).toMatchObject({ kind: 'slides', sceneIds: ['s2'] });
      expect(warnings[0]!.scope.digest).toHaveLength(22);
      expect(await statusOf(versionId)).toBe('draft');
    });

    it('lets the package through once the warning is accepted', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V12);
      const accepted = acceptanceOf(
        detailsOf(await refusalOf(submitForReview(txPool(), command(versionId)))).warnings[0]!,
      );

      const submitted = await submitForReview(txPool(), command(versionId, [accepted]));

      expect(submitted.status).toBe('in_review');
    });

    it('GTP V1.1 D2-rereview minor 6: g5.v16 -- the intent note a regeneration left is a Submit warning; accepted, the package goes through', async () => {
      const outline = {
        ...makeOutline('Warnings'),
        outlines: [
          {
            id: 'p1',
            type: 'slide',
            title: 'Scene 1',
            description: 'Open.',
            keyPoints: [],
            teachingStage: { key: 'lesson_introduction', flowIndex: 0 },
          },
          {
            id: 'p2',
            type: 'slide',
            title: 'Scene 2',
            description: 'Explain. [thread T1: the rolling ball]',
            keyPoints: [],
            teachingStage: { key: 'outcome_teaching_cards', flowIndex: 1 },
          },
        ],
      } as unknown as AppDocumentOutline;
      const noted = (stageId: string) =>
        stampGenerationAlignmentBaselines(
          rawGovernedScenes(stageId).map((scene) =>
            scene.id === 's2'
              ? ({
                  ...scene,
                  outlineId: 'p2',
                  actions: [{ id: 'a2', type: 'speech', text: 'Friction is a force.' }],
                  generationIssues: [
                    { code: 'INTENT_DROPPED_AFTER_FIX', message: 'T1', intentIds: ['T1'] },
                  ],
                } as AppScene)
              : scene,
          ),
          1,
        );
      // The harness empties WARNING_SOURCES before each test; register the real
      // production intent source (no fake) so this exercises the shipped B2 path.
      WARNING_SOURCES.submit.push(teachingIntentWarningSource);
      const { versionId, stageId } = await seed('g5.v16', noted);
      await makeStore().saveDocument(makeDocument(stageId, 'Warnings', noted(stageId), outline));

      const error = await refusalOf(submitForReview(txPool(), command(versionId)));

      expect(error.code).toBe('WARNING_ACCEPTANCE_REQUIRED');
      const { warnings } = detailsOf(error);
      expect(warnings.find((warning) => warning.code === 'TEACHING_INTENT_DROPPED')).toMatchObject({
        scope: { kind: 'slides', sceneIds: ['s2'], key: 's2:intent-dropped:T1' },
        accepterRole: 'teacher',
        reasonRequired: false,
      });
      const submitted = await submitForReview(
        txPool(),
        command(versionId, warnings.map(acceptanceOf)),
      );
      expect(submitted.status).toBe('in_review');
    });

    it('refuses again when the scope changes after the acceptance', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId, stageId } = await seed(V12);
      const first = detailsOf(await refusalOf(submitForReview(txPool(), command(versionId))))
        .warnings[0]!;
      await regenerateSlideTitle(stageId, 'Regenerated after the acceptance');

      const error = await refusalOf(
        submitForReview(txPool(), command(versionId, [acceptanceOf(first)])),
      );

      expect(error.code).toBe('WARNING_ACCEPTANCE_REQUIRED');
      const again = detailsOf(error).warnings[0]!;
      expect(again.scope.digest).not.toBe(first.scope.digest);
      expect(again.scenes).toEqual([
        { id: 's2', position: 2, title: 'Regenerated after the acceptance' },
      ]);
    });

    it('does not change a refusal that is not a warning: the hard ones still come first', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V12, (stageId) => withIssue(governedScenes(stageId)));

      const error = await refusalOf(submitForReview(txPool(), command(versionId)));

      expect(error.code).toBe('SLIDES_NEED_REGENERATION');
      expect(asked.submit).toBe(0);
    });

    it('is unchanged off g5.v12: the same source raises nothing and nothing is read', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V11);

      const submitted = await submitForReview(
        txPool(),
        command(versionId, [
          {
            acceptanceId: 'acc-x',
            code: 'SLIDE_FAKE_ORDER',
            accepterRole: 'teacher',
            scope: { kind: 'slides', sceneIds: ['s2'], unitIds: [], digest: 'whatever' },
          },
        ]),
      );

      expect(submitted.status).toBe('in_review');
      expect(asked.submit).toBe(0);
    });

    it('never runs the approve gate’s sources', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      WARNING_SOURCES.approve.push(countingApprove);
      const { versionId } = await seed(V12);

      await refusalOf(submitForReview(txPool(), command(versionId)));

      expect(asked.approve).toBe(0);
    });

    it('belongs a mislabelled warning to the gate that raised it', async () => {
      // A source that writes the other gate's name: the admin would drop its warning as
      // not this refusal's. The gate stamps its own name on every warning it raises.
      WARNING_SOURCES.submit.push(async () => [
        {
          ...APPROVE_WARNING,
          gate: 'approve',
          scope: { kind: 'units', sceneIds: [], unitIds: [], digest: 'd' },
        },
      ]);
      const { versionId } = await seed(V12);

      const error = await refusalOf(submitForReview(txPool(), command(versionId)));

      const { gate, warnings } = detailsOf(error);
      expect(gate).toBe('submit');
      expect(warnings.map((entry) => entry.gate)).toEqual(['submit']);
    });
  });

  describe('submitBlockers lists what Submit refuses on, in the same order', () => {
    it('names the warning as a blocker, first, with the same details as the refusal', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V12);

      const blockers = await submitBlockers(txPool(), versionId, TENANT);
      const error = await refusalOf(submitForReview(txPool(), command(versionId)));

      expect(blockers).toHaveLength(1);
      expect(blockers[0]).toMatchObject({
        code: 'WARNING_ACCEPTANCE_REQUIRED',
        message: error.message,
      });
      expect(blockers[0]!.details).toEqual(error.details);
    });

    it('lists nothing once the warning is accepted, and Submit agrees', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V12);
      const accepted = acceptanceOf(
        detailsOf(await refusalOf(submitForReview(txPool(), command(versionId)))).warnings[0]!,
      );

      const blockers = await submitBlockers(txPool(), versionId, TENANT, {
        acceptedWarnings: [accepted],
      });

      expect(blockers).toEqual([]);
      expect((await submitForReview(txPool(), command(versionId, [accepted]))).status).toBe(
        'in_review',
      );
    });
  });

  describe('Approve', () => {
    /** A v12 package in review: submitted with nothing pending, so `submittedStageRev` is set. */
    async function seedInReview() {
      const seeded = await seed(V12);
      await submitForReview(txPool(), command(seeded.versionId));
      return seeded;
    }

    it('refuses with WARNING_ACCEPTANCE_REQUIRED for the approve gate', async () => {
      WARNING_SOURCES.approve.push(countingApprove);
      const { versionId } = await seedInReview();

      const error = await refusalOf(approve(txPool(), command(versionId)));

      expect(error.code).toBe('WARNING_ACCEPTANCE_REQUIRED');
      const { gate, warnings } = detailsOf(error);
      expect(gate).toBe('approve');
      expect(warnings[0]).toMatchObject({
        code: 'FAKE_REVIEW_FAILED_TWICE',
        accepterRole: 'reviewer',
        // Owner, 17 Dec 2026: no gate asks for a reason; the reviewer approves anyway.
        reasonRequired: false,
        fixActions: [],
      });
      expect(await statusOf(versionId)).toBe('in_review');
    });

    it('approves once the warning is accepted', async () => {
      WARNING_SOURCES.approve.push(countingApprove);
      const { versionId } = await seedInReview();
      const accepted = acceptanceOf(
        detailsOf(await refusalOf(approve(txPool(), command(versionId)))).warnings[0]!,
      );

      const approved = await approve(txPool(), command(versionId, [accepted]));

      expect(approved.status).toBe('approved');
    });

    it('is unchanged off g5.v12', async () => {
      WARNING_SOURCES.approve.push(countingApprove);
      const { versionId } = await seed(V11);
      await submitForReview(txPool(), command(versionId));

      const approved = await approve(txPool(), command(versionId));

      expect(approved.status).toBe('approved');
      expect(asked.approve).toBe(0);
    });

    it('keeps every hard refusal first: a Stage that changed since submission', async () => {
      WARNING_SOURCES.approve.push(countingApprove);
      const { versionId, stageId } = await seedInReview();
      // A content change after submission, hidden from the service (the Stage is locked
      // in review, as `lifecycle.test.ts` does it).
      await pool.query(
        `INSERT INTO document_scenes (stage_id, id, scene_order, data)
         VALUES ($1, 'scene-3', 3, '{}'::jsonb)
         ON CONFLICT (stage_id, id) DO NOTHING`,
        [stageId],
      );

      const error = await refusalOf(approve(txPool(), command(versionId)));

      expect(error.code).toBe('STAGE_CHANGED_SINCE_SUBMISSION');
      expect(asked.approve).toBe(0);
    });
  });

  it('rejects a hidden query failure before running another source or committing', async () => {
    const { versionId } = await seed(V12);
    WARNING_SOURCES.submit.push(async ({ queryable }) => {
      await queryable.query('SELECT 1 / 0').catch(() => null);
      return [];
    }, countingSubmit);
    await expect(submitForReview(txPool(), command(versionId))).rejects.toMatchObject({
      code: '22012',
    });
    expect(asked.submit).toBe(0);
    expect((await readVersion(qp(), versionId, { tenantId: TENANT }))!.status).toBe('draft');
  });

  it('runs the sources serially on the same transaction', async () => {
    const { versionId } = await seed(V12);
    const version = (await readVersion(qp(), versionId, { tenantId: TENANT }))!;
    const order: string[] = [];
    WARNING_SOURCES.submit.push(
      async ({ scenes }) => {
        order.push('reading');
        await scenes();
        order.push('done');
        return [];
      },
      async () => {
        order.push('next');
        return [];
      },
    );
    await resolveVersionWarnings(txPool(), version);
    expect(order).toEqual(['reading', 'done', 'next']);
  });

  describe('the resolve read', () => {
    it('answers both gates’ warnings, each with the acceptance in force', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      WARNING_SOURCES.approve.push(countingApprove);
      const { versionId } = await seed(V12);
      const version = (await readVersion(qp(), versionId, { tenantId: TENANT }))!;
      const pending = await resolveVersionWarnings(txPool() as never, version);
      const submitAcceptance = acceptanceOf(pending.find((warning) => warning.gate === 'submit')!);

      const resolved = await resolveVersionWarnings(txPool() as never, version, [submitAcceptance]);

      expect(
        resolved.map((warning) => [warning.gate, warning.accepted, warning.acceptanceId]),
      ).toEqual([
        ['submit', true, submitAcceptance.acceptanceId],
        ['approve', false, null],
      ]);
    });

    it('is empty off g5.v12', async () => {
      WARNING_SOURCES.submit.push(countingSubmit);
      const { versionId } = await seed(V11);
      const version = (await readVersion(qp(), versionId, { tenantId: TENANT }))!;

      expect(await resolveVersionWarnings(txPool() as never, version)).toEqual([]);
      expect(asked.submit).toBe(0);
    });
  });
});
