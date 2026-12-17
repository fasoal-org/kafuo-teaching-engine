import { setFakeRoutedModelReply } from '../fixtures/whiteboard-episode/fake-routed-model';

import { PGlite } from '@electric-sql/pglite';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import type { SceneOutline } from '@openmaic/generation';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { ensureTeachingModelAttemptsSchema } from '@/lib/persistence/teaching-model-attempts';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  readVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import {
  runPackageReview,
  type ReviewCallRequest,
} from '@/lib/server/teaching-package/package-review';
import { refuseStaleReview } from '@/lib/server/teaching-package/package-review-freshness';
import type { ReviewerFinding } from '@/lib/server/teaching-package/package-review-prompt';
import { queueFlaggedSlideRefix } from '@/lib/server/teaching-package/package-review-refix';
import {
  insertQueuedReview,
  releaseReviewLease,
} from '@/lib/server/teaching-package/package-review-store';
import {
  regenerateSlideScene,
  type SceneRegenerationDeps,
} from '@/lib/server/teaching-package/scene-regeneration';
import { createRegenerationRoute } from '@/lib/server/teaching-package/routed-regeneration-call';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { createNativePackageReviewFixLoop } from '@/lib/server/teaching-package/whiteboard-episode/review-repair';
import { refuseBrokenWhiteboardRenderedEvidence } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import { makeScene, type AppScene } from '@/lib/types/stage';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';
import { makeDocument, makeOutline } from '../agent-runtime/_stage-fixtures';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';
import { requireWhiteboardLedger } from '../fixtures/whiteboard-episode/ledger-trace';

const stageId = 'whiteboard-review-repair';
const sceneId = 'slope-scene';
const versionId = 'repair-version';
const attemptId = 'repair-attempt';
const reviewId = 'repair-review';
const tenantId = 'repair-tenant';
const item = { type: 'lesson' as const, id: 'slope-lesson' };
const aggregate = { tenantId, learningItem: item };
const teachingModel = LESSON_BUDGET_V16_TEACHING_MODEL;
const teachingStage = { key: 'explain', flowIndex: 0 };
const skill = { skillId: 'feynman-learning', version: 'v1' };
const sourceUnitId = 'u-book-equation';
const quote = 'The printed equation is y=2x+3.';
const narration = 'Read the equation on the board.';
const teachingFlow: TeachingFlowEntry[] = [
  {
    stage: 'explain',
    instructions: 'Explain from the pinned source.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation'],
      cardinality: 'one_or_more',
    },
    skillPolicy: { required: [], preferred: [], allowed: [skill], combinationRestrictions: [] },
  },
];
const outline: SceneOutline = {
  id: 'slope',
  type: 'whiteboard-episode',
  order: 1,
  title: 'Slope and intercept',
  description: 'Explain the formula from the book.',
  keyPoints: ['Slope and intercept.'],
  teachingStage,
  teachingRole: 'explanation',
  teachingSkills: { primary: skill, classification: 'instructional' },
  narrationBeats: ['Read the formula.'],
  boardNeeds: ['Show the equation.'],
  cameraNeeds: [],
  sourceContentUnitIds: [sourceUnitId],
  predecessorEpisodeIds: [],
};

function episode(latex: string, text = narration): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: outline.id,
      title: outline.title,
      lang: 'en',
      steps: [
        {
          id: 'step',
          title: 'Read the equation',
          say: text,
          sentences: [{ id: 'slope-sentence', text }],
          ops: [{ op: 'equation', id: 'equation', latex, x: 30, y: 40 }],
        },
      ],
    },
  };
}

const scene = makeScene(
  {
    id: sceneId,
    stageId,
    outlineId: outline.id,
    order: 1,
    title: outline.title,
    createdAt: 1,
    updatedAt: 1,
    teachingStage,
    teachingSkills: outline.teachingSkills,
    sourceContentUnitIds: [sourceUnitId],
    actions: [{ id: 'narration', type: 'speech', text: narration, audioId: 'synthetic-voice' }],
  },
  episode('y=2x+1'),
);

const originalFinding: ReviewerFinding = {
  targetId: sceneId,
  check: 'S1',
  severity: 'medium',
  bookEvidence: { unitId: sourceUnitId, quote },
  whatIsWrong: 'The printed intercept differs.',
  fixNote: 'Replace the final 1 with 3 in the displayed equation.',
};
const regression: ReviewerFinding = {
  ...originalFinding,
  check: 'S2',
  severity: 'high',
  whatIsWrong: 'The proposed equation has a new calculation error.',
};

function assessed(findings: ReviewerFinding[]) {
  return {
    answer: { summary: 'Fixture academic review', findings },
    call: { provider: 'openai' as const, modelString: 'fixture-reviewer', usage: null },
  };
}

describe('native academic review repair against the saved draft', () => {
  let db: PGlite;
  let pool: ConnectableQueryable;
  let store: ReturnType<typeof createOwnerBoundDocumentStore<AppScene, AppStage>>;
  let writerStages: string[];
  let writerNotes: string[];
  let connections: number;
  const voice = vi.fn();
  const legacyFix = vi.fn();

  beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    const query = db.query.bind(db);
    connections = 0;
    pool = {
      query,
      connect: async () => {
        connections += 1;
        return { query, release() {} };
      },
    } as unknown as ConnectableQueryable;
    await ensureDocumentSchema(pool);
    await ensureStageMetaSchema(pool);
    await ensureTeachingPackageSchema(pool);
    await ensureTeachingModelAttemptsSchema(pool);
    store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    const doc = makeDocument(stageId, 'Native repair', [scene], {
      ...makeOutline('Native repair'),
      outlines: [outline],
      teachingFlow,
    });
    await store.saveDocument({
      ...doc,
      stage: { ...doc.stage, teachingMode: 'whiteboard', language: 'en', subjectCode: 'MATH' },
    });
    await insertVersion(pool, {
      id: versionId,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      currentAttemptId: attemptId,
      teachingModel,
      teachingMode: 'whiteboard',
      now: 1,
    });
    await insertAttempt(pool, {
      id: attemptId,
      aggregate,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'fixture',
      teachingModel,
      teachingSkillsContract: 'kafuo.teaching-skills.v1',
      now: 1,
      inputSnapshot: {
        learningItem: item,
        teachingModel,
        teachingFlow,
        subjectCode: 'MATH',
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'Slope',
        pdfContentSummary: null,
        requestedAt: 1,
      },
    });
    await upsertSourceContext(pool, {
      tenantId,
      attemptId,
      contentResourceId: 'source',
      measuredSha256: 'a'.repeat(64),
      text: quote,
      sourceKind: 'kafuo_normalized',
    });
    await upsertContentUnits(pool, {
      tenantId,
      attemptId,
      units: [
        {
          unitId: sourceUnitId,
          orderIndex: 1,
          title: 'Equation',
          role: 'CONCEPT',
          normalizedText: quote,
        },
      ],
    });
    await insertQueuedReview(pool, {
      id: reviewId,
      aggregate,
      versionId,
      attemptId,
      stageId,
      subjectCode: 'MATH',
      now: 1,
    });
    writerStages = [];
    writerNotes = [];
    voice.mockClear();
    legacyFix.mockClear();
  });

  afterEach(async ({ task }) => {
    try {
      expect(voice).not.toHaveBeenCalled();
      expect(legacyFix).not.toHaveBeenCalled();
      expect(writerStages.every((stage) => stage === 'scene-actions')).toBe(true);
      const rows = await requireWhiteboardLedger(pool, { tenantId, attemptId }, task.name);
      expect(rows.map(({ stage }) => stage)).toEqual(writerStages);
      const regenerations = (
        await db.query<{ id: string; scene_id: string; actor_ref: string }>(
          'SELECT id, scene_id, actor_ref FROM teaching_package_scene_regenerations',
        )
      ).rows;
      for (const row of rows) {
        expect(row).toMatchObject({
          capability: 'scene_regeneration',
          version_id: versionId,
          generation_run: null,
          scene_id: sceneId,
          scene_insertion_id: null,
        });
        expect(regenerations).toContainEqual({
          id: row.scene_regeneration_id,
          scene_id: sceneId,
          actor_ref: 'system:package-reviewer',
        });
      }
    } finally {
      await db.close();
    }
  });

  const manifest = () => readStageFreshnessManifest(stageId, pool);
  const saved = () => store.getScene(stageId, sceneId);

  function execute(options: {
    writer?: (attempt: number) => unknown;
    reviewer: (request: ReviewCallRequest) => Promise<ReviewerFinding[]> | ReviewerFinding[];
    afterAccepted?: (
      candidate: NonNullable<SceneRegenerationDeps['nativeReview']>,
    ) => Promise<void>;
    afterProgress?: () => Promise<void>;
    beforeProgress?: () => Promise<void>;
    loseRepairReply?: boolean;
    workerId?: string;
  }) {
    let attempts = 0;
    setFakeRoutedModelReply((stage, user) => {
      writerStages.push(stage);
      writerNotes.push(user);
      return options.writer?.(++attempts) ?? episode('y=2x+3');
    });
    const nativeFixLoop = createNativePackageReviewFixLoop({
      regenerate: async (grant, sceneId, request, deps) => {
        const nativeReview = deps.nativeReview!;
        const reply = await regenerateSlideScene(grant, sceneId, request, {
          ...deps,
          createRoute: (input) => createRegenerationRoute({ ...input, mode: 'enforced' }),
          voice,
          nativeReview: {
            ...nativeReview,
            verify: async (candidate) => {
              await nativeReview.verify(candidate);
              await options.afterAccepted?.(nativeReview);
            },
          },
        });
        if (options.loseRepairReply) throw Error('lost response');
        return reply;
      },
    });
    return runPackageReview(reviewId, {
      pool,
      workerId: options.workerId ?? 'repair-worker',
      fixLoop: legacyFix,
      nativeFixLoop: (context) =>
        nativeFixLoop({
          ...context,
          recordProgress: async (findings, fixes) => {
            await options.beforeProgress?.();
            await context.recordProgress(findings, fixes);
            await options.afterProgress?.();
          },
        }),
      loadFigures: async () => ({ figures: [], unreadable: [] }),
      callReviewer: async (request) => assessed(await options.reviewer(request)),
    });
  }

  it('commits a source-backed static repair only after focused review and leaves fresh evidence required', async () => {
    const before = await manifest();
    const result = await execute({
      reviewer: async (request) => {
        if (!request.focusIds) return [originalFinding];
        expect([...request.focusIds]).toEqual([sceneId]);
        expect((await saved())?.content).toEqual(scene.content);
        expect(request.slides[0]).toMatchObject({
          whiteboardEpisode: {
            steps: [{ ops: [{ op: 'equation', latex: 'y=2x+3' }] }],
            rendered: { state: 'unqualified' },
            narration: { wordTiming: 'unqualified' },
          },
        });
        return [];
      },
    });
    expect(writerStages).toEqual(['scene-actions']);
    expect(writerNotes[0]).toContain(quote);
    expect(result).toMatchObject({
      status: 'fixed',
      reviewedStageRev: null,
      reviewedStageDigest: null,
      findings: [{ status: 'fixed' }],
      fixes: [{ outcome: 'fixed', reviewModel: 'fixture-reviewer' }],
    });
    expect((await saved())?.content).toEqual(episode('y=2x+3'));
    expect((await saved())?.actions).toEqual(scene.actions);
    const after = await manifest();
    expect(after!.rev).toBeGreaterThan(before!.rev);
    const version = (await readVersion(pool, versionId, { tenantId }))!;
    await expect(refuseStaleReview(pool, version, after!.rev)).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_STALE',
    });
    // The repaired board has no capture yet: a warning for a person, never a refusal.
    await expect(
      refuseBrokenWhiteboardRenderedEvidence(version, [(await saved())!]),
    ).resolves.toBeUndefined();
  });

  it('retries one worse candidate and leaves both proposals out of the Stage if the retry is worse', async () => {
    const before = await manifest();
    const result = await execute({
      writer: (attempt) => episode(attempt === 1 ? 'y=9x+4' : 'y=8x+5'),
      reviewer: async (request) => {
        if (!request.focusIds) return [originalFinding];
        expect(await manifest()).toEqual(before);
        expect((await saved())?.content).toEqual(scene.content);
        return [regression];
      },
    });
    expect(writerStages).toEqual(['scene-actions', 'scene-actions']);
    expect(writerNotes[1]).toContain(regression.whatIsWrong);
    expect(result).toMatchObject({
      status: 'needs_teacher',
      findings: [{ status: 'open', teacherReason: 'STILL_WRONG' }],
      fixes: [{ outcome: 'still_wrong', code: 'NATIVE_CANDIDATE_WORSENED' }],
    });
    expect(await manifest()).toEqual(before);
    expect((await saved())?.content).toEqual(scene.content);
  });

  it('refuses a second candidate with new SCI-02 evidence without paying for or applying another re-review', async () => {
    const before = await manifest();
    let rechecks = 0;
    const result = await execute({
      writer: (attempt) =>
        attempt === 1
          ? episode('y=9x+4')
          : {
              ...episode('y=2x+3'),
              scientificIssueReports: [
                {
                  type: 'scientific_issue_report',
                  category: 'formula_or_calculation_error',
                  suspectedContent: 'A figure may show a different slope.',
                  proposedCorrection: 'Verify the original figure.',
                  explanation: 'The slope might conflict with the figure.',
                  sourceUnitIds: [sourceUnitId],
                },
              ],
            },
      reviewer: (request) => {
        if (!request.focusIds) return [originalFinding];
        rechecks += 1;
        return [regression];
      },
    });
    expect(writerStages).toHaveLength(2);
    expect(rechecks).toBe(1);
    expect(result).toMatchObject({ status: 'needs_teacher', fixes: [{ outcome: 'refused' }] });
    expect(await manifest()).toEqual(before);
    expect(
      (await db.query('SELECT id FROM teaching_package_scientific_issue_reports')).rows,
    ).toEqual([]);
  });

  it('refuses a stale candidate if the teacher edits during the re-review', async () => {
    const teacherContent = episode('y=2x+7');
    const result = await execute({
      reviewer: async (request) => {
        if (!request.focusIds) return [originalFinding];
        await store.putScene(stageId, { ...scene, content: teacherContent });
        return [];
      },
    });
    expect(writerStages).toHaveLength(1);
    expect(result).toMatchObject({
      status: 'needs_teacher',
      reviewedStageRev: null,
      fixes: [{ outcome: 'stopped', code: 'SCENE_CHANGED_DURING_REGENERATION' }],
    });
    expect((await saved())?.content).toEqual(teacherContent);
  });

  it('fences a late second candidate when its review lease is lost after re-review', async () => {
    const before = await manifest();
    let rechecks = 0;
    const result = await execute({
      reviewer: (request) => {
        if (!request.focusIds) return [originalFinding];
        rechecks += 1;
        return rechecks === 1 ? [regression] : [];
      },
      afterAccepted: async ({ lease }) => {
        await db.query(
          'UPDATE teaching_package_reviews SET lease_owner = $2 WHERE id = $1 AND lease_owner = $3',
          [lease.reviewId, 'new-worker', lease.workerId],
        );
      },
    });
    expect(result).toBeNull();
    expect(writerStages).toHaveLength(2);
    expect(await manifest()).toEqual(before);
    expect((await saved())?.content).toEqual(scene.content);
    expect(
      (
        await db.query(
          "SELECT error_code FROM teaching_package_scene_regenerations WHERE error_code = 'REGENERATION_LEASE_LOST'",
        )
      ).rows,
    ).toEqual([{ error_code: 'REGENERATION_LEASE_LOST' }]);
  });

  it('refuses a drifted review hand-off before making the Writer call', async () => {
    const teacherContent = episode('y=2x+7');
    const reviewer = vi.fn(async () => {
      await store.putScene(stageId, { ...scene, content: teacherContent });
      return [originalFinding];
    });
    const result = await execute({ reviewer });
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(writerStages).toEqual([]);
    expect(result).toMatchObject({
      status: 'needs_teacher',
      reviewedStageRev: null,
      fixes: [{ outcome: 'stopped' }],
    });
    expect((await saved())?.content).toEqual(teacherContent);
  });

  it('retries an interrupted uncommitted repair once without repeating the first review', async () => {
    const before = await manifest();
    const lost = await execute({
      reviewer: async (request) => {
        if (!request.focusIds) return [originalFinding];
        await releaseReviewLease(pool, reviewId, { workerId: 'repair-worker', now: Date.now() });
        throw new Error('Interrupted during focused check');
      },
    });
    expect(lost).toBeNull();
    expect(await manifest()).toEqual(before);
    const reviewer = vi.fn((request: ReviewCallRequest) => {
      expect(request.focusIds).toEqual(new Set([sceneId]));
      return [];
    });
    const resumed = await execute({ reviewer, workerId: 'resume-worker' });
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(writerStages).toHaveLength(2);
    expect(resumed).toMatchObject({
      status: 'fixed',
      reviewedStageRev: null,
      reviewedStageDigest: null,
      fixes: [{ outcome: 'fixed' }],
    });
    expect((await saved())?.content).toEqual(episode('y=2x+3'));
  });

  it('survives a lost repair response without a repeat or an incorrect refusal', async () => {
    const result = await execute({
      reviewer: (request) => (request.focusIds ? [] : [originalFinding]),
      loseRepairReply: true,
    });
    expect(result).toMatchObject({
      status: 'fixed',
      reviewedStageRev: null,
      reviewedStageDigest: null,
      fixes: [{ outcome: 'fixed' }],
    });
    expect(writerStages).toHaveLength(1);
    expect((await saved())?.content).toEqual(episode('y=2x+3'));
  });

  it('recovers after the scene commit but before the worker reports progress', async () => {
    const lost = await execute({
      reviewer: (request) => (request.focusIds ? [] : [originalFinding]),
      beforeProgress: async () => {
        expect(
          await releaseReviewLease(pool, reviewId, { workerId: 'repair-worker', now: Date.now() }),
        ).toBe(true);
      },
    });
    expect(lost).toBeNull();
    const revision = await manifest();
    const reviewer = vi.fn(() => []);
    const resumed = await execute({ reviewer, workerId: 'resumed' });
    expect(reviewer).not.toHaveBeenCalled();
    expect(writerStages).toHaveLength(1);
    expect(resumed).toMatchObject({
      status: 'fixed',
      reviewedStageRev: null,
      reviewedStageDigest: null,
      fixes: [{ outcome: 'fixed' }],
    });
    expect(await manifest()).toEqual(revision);
  });

  it('resumes a committed repair without repeating a call or turning it into a current verdict', async () => {
    const lost = await execute({
      reviewer: (request) => (request.focusIds ? [] : [originalFinding]),
      afterProgress: async () => {
        expect(
          await releaseReviewLease(pool, reviewId, { workerId: 'repair-worker', now: Date.now() }),
        ).toBe(true);
      },
    });
    expect(lost).toBeNull();
    expect((await saved())?.content).toEqual(episode('y=2x+3'));
    const beforeResume = await manifest();
    const reviewer = vi.fn(() => []);
    const resumed = await execute({ reviewer, workerId: 'resume-worker' });
    expect(reviewer).not.toHaveBeenCalled();
    expect(writerStages).toHaveLength(1);
    expect(resumed).toMatchObject({
      status: 'fixed',
      reviewedStageRev: null,
      reviewedStageDigest: null,
    });
    expect(await manifest()).toEqual(beforeResume);
  });

  it('queues a current native flagged review on one connection and refuses a tombstoned Stage', async () => {
    const result = await execute({ reviewer: () => [originalFinding] });
    expect(result).toMatchObject({
      status: 'needs_teacher',
      findings: [{ teacherReason: 'STILL_WRONG' }],
    });
    const request = { tenantId, versionId, idempotencyKey: 'refix-whiteboard-repair' };
    await db.query('UPDATE stage_meta SET deleted_at = now() WHERE stage_id = $1', [stageId]);
    await expect(queueFlaggedSlideRefix(pool, request)).rejects.toMatchObject({
      code: 'STAGE_NOT_LIVE',
    });
    await db.query('UPDATE stage_meta SET deleted_at = NULL WHERE stage_id = $1', [stageId]);
    const before = connections;
    await expect(queueFlaggedSlideRefix(pool, request)).resolves.toMatchObject({
      sceneIds: [sceneId],
      replayed: false,
    });
    expect(connections - before).toBe(1);
  });

  it('leaves ungrounded findings open without invoking the Writer', async () => {
    const reviewer = vi.fn(() => [
      {
        ...originalFinding,
        bookEvidence: { unitId: sourceUnitId, quote: 'This text was invented.' },
      },
    ]);
    const result = await execute({ reviewer });
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(writerStages).toEqual([]);
    expect(result).toMatchObject({
      status: 'needs_teacher',
      findings: [{ status: 'open', teacherReason: 'REGENERATION_REFUSED' }],
    });
  });

  it('refuses changed speech and audio before paying for candidate review', async () => {
    const before = await manifest();
    const reviewer = vi.fn(() => [originalFinding]);
    const result = await execute({
      writer: () => episode('y=2x+3', 'Read the revised equation.'),
      reviewer,
    });
    expect(writerStages).toEqual(['scene-actions']);
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'needs_teacher', fixes: [{ outcome: 'refused' }] });
    expect(await manifest()).toEqual(before);
    expect((await saved())?.actions).toEqual(scene.actions);
  });
});
