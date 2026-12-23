import { setFakeRoutedModelReply } from '../fixtures/whiteboard-episode/fake-routed-model';

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { readStageFreshnessManifest } from '@openmaic/storage';
import { WhiteboardWriterError, type SceneOutline } from '@openmaic/generation';
import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { ensureTeachingModelAttemptsSchema } from '@/lib/persistence/teaching-model-attempts';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import {
  isAdvisorySceneIssue,
  WHITEBOARD_PREDECESSOR_CHANGED,
} from '@/lib/server/teaching-package/definition-verbatim-guard';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { createInsertionRoute } from '@/lib/server/teaching-package/routed-insertion-call';
import { createRegenerationRoute } from '@/lib/server/teaching-package/routed-regeneration-call';
import { insertGeneratedSlide } from '@/lib/server/teaching-package/scene-insertion';
import {
  regenerateSlideScene,
  restoreSlideScene,
} from '@/lib/server/teaching-package/scene-regeneration';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { episodeRunFingerprint } from '@/lib/server/speech/fingerprint';
import { writeNarrationAudio } from '@/lib/server/speech/narration-audio-store';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import { readNativeWhiteboardAuthorPreview } from '@/lib/server/teaching-package/whiteboard-episode/comparison-preview';
import {
  BOARD_PLAN_REASONS,
  PLACEMENT_REASONS,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import type { LegacySpeechAction } from '@/lib/types/action';
import { makeScene, type AppScene } from '@/lib/types/stage';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';
import { makeDocument, makeOutline } from '../agent-runtime/_stage-fixtures';
import { requireWhiteboardLedger } from '../fixtures/whiteboard-episode/ledger-trace';

const media = vi.hoisted(() => ({ root: '' }));
vi.mock('@/lib/server/classroom-storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/classroom-storage')>();
  return {
    ...actual,
    get CLASSROOMS_DIR() {
      return media.root || actual.CLASSROOMS_DIR;
    },
  };
});

const id = 'whiteboard-edit-stage';
const versionId = 'whiteboard-edit-version';
const attemptId = 'whiteboard-edit-attempt';
const tenantId = 'whiteboard-edit-tenant';
const grant = { tenantId, stageId: id, versionId, learnerKey: 'editor' };
const skill = { skillId: 'feynman-learning', version: 'v1' };
const flow: TeachingFlowEntry[] = [
  {
    stage: 'explain',
    instructions: 'Explain each unit through one example.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation'],
      cardinality: 'one_or_more',
    },
    skillPolicy: { required: [], preferred: [], allowed: [skill], combinationRestrictions: [] },
  },
];
const teachingStage = { key: 'explain', flowIndex: 0 };
const axisSpeech = 'The line shows the position.';
const changedSpeech = 'The line indicates the position.';
const write = (target: string): WhiteboardOp => ({
  op: 'line',
  id: target,
  x1: 30,
  y1: 40,
  x2: 190,
  y2: 40,
});
const refer = (target: string): WhiteboardOp => ({ op: 'refer', ids: [target] });

function plan(
  episodeId: string,
  order: number,
  units: string[],
  predecessors: string[],
): SceneOutline {
  return {
    id: episodeId,
    type: 'whiteboard-episode',
    order,
    title: episodeId,
    description: 'Teach the source text using the board.',
    keyPoints: ['Position on the line.'],
    teachingStage,
    teachingRole: 'explanation',
    teachingSkills: { primary: skill, classification: 'instructional' },
    narrationBeats: ['Describe what the line shows.'],
    boardNeeds: ['Draw or reference the line.'],
    cameraNeeds: [],
    sourceContentUnitIds: units,
    predecessorEpisodeIds: predecessors,
  };
}

function episode(episodeId: string, text: string, ops: WhiteboardOp[]): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId,
      title: episodeId,
      lang: 'en',
      steps: [
        { id: 'step', title: 'Observe', say: text, sentences: [{ id: 'sentence', text }], ops },
      ],
    },
  };
}

function scene(outline: SceneOutline, content: WhiteboardEpisodeContent): AppScene {
  return makeScene(
    {
      id: 'scene-' + outline.id,
      stageId: id,
      outlineId: outline.id,
      order: outline.order,
      title: outline.title,
      createdAt: 1,
      updatedAt: 1,
      teachingStage,
      teachingSkills: outline.teachingSkills,
      sourceContentUnitIds: outline.sourceContentUnitIds,
      actions: [
        {
          id: 'speech-' + outline.id,
          type: 'speech',
          text: content.program.steps[0]!.say,
          audioId: 'recorded-' + outline.id,
        },
      ],
    },
    content,
  );
}

const axisPlan = plan('axis', 1, ['u-axis'], []);
const dependent = plan('used-axis', 2, ['u-dependent'], ['axis']);
const independent = plan('other-line', 3, ['u-independent'], []);
const axis = scene(axisPlan, episode('axis', axisSpeech, [write('axis-line')]));
const usesAxis = scene(dependent, episode('used-axis', 'Compare the marks.', [refer('axis-line')]));
const other = scene(
  independent,
  episode('other-line', 'Look at the separate line.', [write('other-line')]),
);

function measuredPcm(durationMs: number, sample: number): Buffer {
  const size = durationMs * 48;
  const audio = Buffer.alloc(44 + size);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(24_000, 24);
  audio.writeUInt32LE(48_000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(size, 40);
  for (let offset = 44; offset < audio.length; offset += 2) audio.writeInt16LE(sample, offset);
  return audio;
}

async function measuredAction(
  actionId: string,
  sentenceId: string,
  text: string,
  durationMs: number,
  sample: number,
) {
  const bytes = measuredPcm(durationMs, sample);
  const originalDigest = createHash('sha256').update(text).digest('hex');
  const fingerprint = episodeRunFingerprint([
    {
      sentenceId,
      fingerprint: 'fixture-sentence-' + sentenceId,
      audioDigest: createHash('sha256').update(bytes).digest('hex'),
    },
  ]);
  const ref = await writeNarrationAudio({
    stageId: id,
    actionId,
    fingerprint,
    bytes,
    format: 'wav',
    rootDir: media.root,
  });
  const action: LegacySpeechAction = {
    id: actionId,
    type: 'speech',
    text,
    audioId: 'tts_s1_' + actionId,
    audioUrl: ref.relativeUrl,
    audioProvenance: {
      fingerprint,
      policyVersion: null,
      originalDigest,
      responseFormat: 'wav',
      providerId: 'fixture',
      modelId: 'recorded',
      voice: 'fixture',
      speed: 1,
      preparedDigest: originalDigest,
      preparedChars: text.length,
      originalChars: text.length,
      segments: 1,
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00Z',
      reason: 'initial',
      measuredDurationMs: durationMs,
      episodeSegmentMap: {
        durationMs,
        segments: [{ startMs: 0, endMs: durationMs, sentenceIds: [sentenceId] }],
      },
    },
  };
  return { action, bytes, path: join(media.root, id, ref.subPath) };
}

async function measuredObservation() {
  media.root = await mkdtemp(join(tmpdir(), 'wbtm-held-style-'));
  const heldText = 'Now look at the second line.';
  const original = episode('axis', axisSpeech, [write('axis-line')]);
  original.program.steps.push({
    id: 'following-step',
    title: 'Return to the lines',
    say: heldText,
    sentences: [{ id: 'following-sentence', text: heldText }],
    ops: [{ op: 'line', id: 'following-line', x1: 30, y1: 160, x2: 190, y2: 160 }],
  });
  const before = await measuredAction('before-observation', 'sentence', axisSpeech, 420, 900);
  const after = await measuredAction(
    'after-observation',
    'following-sentence',
    heldText,
    680,
    4_000,
  );
  const held: Extract<AppScene, { type: 'whiteboard-episode' }> = {
    ...axis,
    type: 'whiteboard-episode',
    content: original,
    actions: [
      before.action,
      {
        type: 'pause',
        id: 'observation',
        purpose: 'observation',
        resume: 'auto',
        durationMs: 1200,
      },
      after.action,
    ],
  };
  return { held, before, after };
}

function changeLineColor(content: WhiteboardEpisodeContent, stepIndex = 0) {
  const edited = structuredClone(content);
  const op = edited.program.steps[stepIndex]!.ops[0]!;
  if (op.op !== 'line') throw new Error('Expected a saved line');
  op.color = 'blue';
  return edited;
}

const regenerateRequest = {
  instruction: 'Explain the line clearly.',
  reason: 'Internal audit reason.',
  idempotencyKey: 'regenerate-axis',
};
const insertRequest = {
  instruction: 'Cover the omitted section.',
  reason: 'Internal insertion audit reason.',
  idempotencyKey: 'insert-episode',
  afterSceneId: axis.id,
  beforeSceneId: usesAxis.id,
  unitIds: ['u-new'],
  teachingStage,
};

describe('Whiteboard-Only scene editing through the authorized services', () => {
  let db: PGlite;
  let pool: ConnectableQueryable;
  let store: ReturnType<typeof createOwnerBoundDocumentStore<AppScene, AppStage>>;
  let stages: string[];
  let insertionId: string;
  const voice = vi.fn();

  beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    const query = db.query.bind(db);
    pool = {
      query,
      connect: async () => ({ query, release() {} }),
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
    const outline = {
      ...makeOutline('native edit'),
      outlines: [axisPlan, dependent, independent],
      teachingFlow: flow,
    };
    const doc = makeDocument(id, 'Position', [axis, usesAxis, other], outline);
    await store.saveDocument({
      ...doc,
      stage: { ...doc.stage, language: 'en', subjectCode: 'MATH', teachingMode: 'whiteboard' },
    });
    const item = { type: 'lesson' as const, id: 'native-edit-lesson' };
    const teachingModel = LESSON_BUDGET_V16_TEACHING_MODEL;
    const aggregate = { tenantId, learningItem: item };
    await insertVersion(pool, {
      id: versionId,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: id,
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
        teachingFlow: flow,
        subjectCode: 'MATH',
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'Position',
        pdfContentSummary: null,
        requestedAt: 1,
      },
    });
    await upsertSourceContext(pool, {
      tenantId,
      attemptId,
      contentResourceId: 'cs-edit',
      measuredSha256: 'a'.repeat(64),
      text: 'approved source',
      sourceKind: 'kafuo_normalized',
    });
    await upsertContentUnits(pool, {
      tenantId,
      attemptId,
      units: ['axis', 'dependent', 'independent', 'new'].map((name, index) => ({
        unitId: 'u-' + name,
        orderIndex: index + 1,
        title: name,
        role: 'CONCEPT',
        normalizedText: 'Approved ' + name + ' source. The line shows the position.',
      })),
    });
    stages = [];
    voice.mockClear();
  });

  afterEach(async ({ task }) => {
    try {
      const rows = await requireWhiteboardLedger(pool, { tenantId, attemptId }, task.name);
      expect(rows.map(({ stage }) => stage).sort()).toEqual([...stages].sort());
      const regenerations = (
        await db.query<{ id: string; scene_id: string }>(
          'SELECT id, scene_id FROM teaching_package_scene_regenerations',
        )
      ).rows;
      const insertions = (
        await db.query<{ id: string; new_outline_id: string }>(
          'SELECT id, new_outline_id FROM teaching_package_scene_insertions',
        )
      ).rows;
      for (const row of rows) {
        expect(row).toMatchObject({ version_id: versionId, generation_run: null });
        if (row.capability === 'scene_regeneration') {
          expect(row).toMatchObject({
            stage: 'scene-actions',
            scene_id: axis.id,
            scene_insertion_id: null,
          });
          expect(regenerations).toContainEqual({
            id: row.scene_regeneration_id,
            scene_id: row.scene_id,
          });
        } else {
          expect(row).toMatchObject({
            capability: 'scene_insertion',
            scene_id: null,
            scene_regeneration_id: null,
          });
          expect(insertions).toContainEqual({
            id: row.scene_insertion_id,
            new_outline_id: insertionId,
          });
        }
      }
    } finally {
      await db.close();
      if (media.root) {
        await rm(media.root, { recursive: true, force: true });
        media.root = '';
      }
    }
  });

  type Reply = (stage: string, user: string) => unknown | Promise<unknown>;

  function setReply(reply: Reply) {
    setFakeRoutedModelReply((stage, user) => {
      stages.push(stage);
      expect(user).not.toContain('Internal audit reason');
      expect(user).not.toContain('Internal insertion audit reason');
      return reply(stage, user);
    });
  }

  function regenerate(reply: Reply) {
    setReply(reply);
    return regenerateSlideScene(grant, axis.id, regenerateRequest, {
      pool,
      createRoute: (input) => createRegenerationRoute({ ...input, mode: 'enforced' }),
      voice,
    });
  }

  function insert(writer: Reply) {
    setReply((stage, user) => {
      if (stage === 'scene-outlines-stream') {
        const minted = user.match(/Set id to "(ins_[^"]+)"/)?.[1];
        expect(minted).toBeTruthy();
        insertionId = minted!;
        expect(user).toContain('Approved new source');
        expect(user).not.toContain('Approved dependent source');
        return { outlines: [plan(insertionId, 2, ['u-new'], ['axis'])] };
      }
      return writer(stage, user);
    });
    return insertGeneratedSlide(grant, insertRequest, {
      pool,
      voice,
      createRoute: (input) => createInsertionRoute({ ...input, mode: 'enforced' }),
    });
  }

  async function sceneRevision(sceneId: string) {
    return (
      await db.query<{ rev: number }>(
        'SELECT rev FROM document_scene_revision WHERE stage_id = $1 AND scene_id = $2',
        [id, sceneId],
      )
    ).rows[0]?.rev;
  }

  it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
    'lays out and persists a single rewritten Arabic episode with the same RTL margin',
    async () => {
      await db.query(
        `UPDATE document_stages SET data = data || '{"language":"ar-SA"}'::jsonb WHERE id = $1`,
        [id],
      );
      const answer = episode('axis', 'شوفوا مكان الخط.', [
        write('axis-line'),
        { op: 'write', id: 'axis-label', x: 100, y: 210, text: 'معادلة المستقيم' },
      ]);
      answer.program.lang = 'ar-SA';
      const result = await regenerate(() => answer);
      expect(result.status).toBe(200);
      const stored = (await store.loadDocument(id))!.scenes[0]!.content;
      if (stored.type !== 'whiteboard-episode') throw new Error('Missing Arabic board');
      const label = stored.program.steps[0]!.ops[1]!;
      if (label.op !== 'write') throw new Error('Missing RTL label');
      expect(label.x).toBeGreaterThan(1000);
      expect(label.anchor).toBe('middle');
      expect(label.text).toBe('معادلة المستقيم');
      expect(stored.program.steps[0]!.ops[0]).toEqual(write('axis-line'));
    },
    30000,
  );

  // The board is placed inside the Writer step. These boards are not relational, so the
  // refusal is raised where the same step reads the reply.
  async function refuseBoard(message: string) {
    const repair = await import('@/lib/server/teaching-package/whiteboard-episode/writer-repair');
    const refused = vi.spyOn(repair, 'bindEpisodeAnchors').mockImplementation(() => {
      throw new WhiteboardWriterError(
        'WHITEBOARD_WRITER_INVALID_PROGRAM',
        '/program/steps/0/ops/0',
        message,
      );
    });
    onTestFinished(() => refused.mockRestore());
  }
  const refusedPlan = {
    code: 'SCENE_CONTENT_GENERATION_FAILED',
    details: {
      boardReview: {
        code: 'WB_PLAN_OVERLAP_S1_O1',
        message: expect.stringContaining('الخطوة 1، العملية 1'),
        step: 1,
        opIndex: 0,
      },
    },
  };

  it.each([
    ['the planner', BOARD_PLAN_REASONS.overlap, 1, refusedPlan],
    [
      'the Writer check',
      PLACEMENT_REASONS.overlap,
      2,
      { code: 'WHITEBOARD_WRITER_INVALID_PROGRAM' },
    ],
  ] as const)('keeps the saved board when %s fails', async (_, message, count, seen) => {
    await refuseBoard(message);
    const before = (await store.loadDocument(id))!.scenes;
    await expect(
      regenerate(() => episode('axis', changedSpeech, [write('axis-line')])),
    ).rejects.toMatchObject(seen);
    expect(stages).toEqual(Array(count).fill('scene-actions'));
    expect((await store.loadDocument(id))!.scenes).toEqual(before);
  });

  it.each([
    ['the planner', BOARD_PLAN_REASONS.overlap, 1, refusedPlan],
    [
      'the Writer check',
      PLACEMENT_REASONS.overlap,
      2,
      { message: 'the slide could not be generated; nothing was written' },
    ],
  ] as const)('inserts nothing when %s refuses the board', async (_, message, count, seen) => {
    await refuseBoard(message);
    await expect(
      insert(() => episode(insertionId, 'Study the marks on the line.', [refer('axis-line')])),
    ).rejects.toMatchObject(seen);
    expect(stages).toEqual(['scene-outlines-stream', ...Array(count).fill('scene-actions')]);
    expect((await store.loadDocument(id))!.scenes).toHaveLength(3);
  });

  it('regenerates natively, invalidates exactly the authored dependents, and removes stale voice', async () => {
    const unrelatedRev = await sceneRevision(other.id);
    const result = await regenerate((stage, user) => {
      expect(stage).toBe('scene-actions');
      expect(user).toContain('Approved axis source');
      expect(user).not.toContain('Approved dependent source');
      return episode('axis', changedSpeech, [write('axis-line')]);
    });
    expect(result.status).toBe(200);
    expect(stages).toEqual(['scene-actions']);
    expect(voice).not.toHaveBeenCalled();
    const state = await store.loadDocument(id);
    const [newAxis, dependentAfter, unrelatedAfter] = state!.scenes;
    expect(newAxis!.actions).toEqual([
      { id: 'wb-speech-' + axis.id, type: 'speech', text: changedSpeech },
    ]);
    expect(dependentAfter).toMatchObject({
      content: usesAxis.content,
      actions: usesAxis.actions,
      generationIssues: [{ code: 'WHITEBOARD_PREDECESSOR_CHANGED' }],
    });
    expect(isAdvisorySceneIssue(dependentAfter!.generationIssues![0]!)).toBe(true);
    expect(unrelatedAfter).toEqual(expect.objectContaining(other));
    expect(await sceneRevision(other.id)).toBe(unrelatedRev);
  });

  it('finds an underdeclared live reference even when its target ID and narration survive', async () => {
    const original = (await store.loadDocument(id))!;
    const outline = original.outline as AppDocumentOutline;
    await store.saveDocument({
      ...original,
      outline: {
        ...outline,
        outlines: outline.outlines.map((entry) =>
          entry.id === dependent.id ? { ...entry, predecessorEpisodeIds: [] } : entry,
        ),
      },
    });
    const unrelatedRev = await sceneRevision(other.id);
    const result = await regenerate(() =>
      episode('axis', axisSpeech, [
        { op: 'line', id: 'axis-line', x1: 70, y1: 40, x2: 220, y2: 40 },
      ]),
    );
    expect(result.status).toBe(200);
    const live = (await store.loadDocument(id))!;
    expect(live.scenes[0]?.actions).toEqual(axis.actions);
    expect(live.scenes[1]).toMatchObject({
      content: usesAxis.content,
      actions: usesAxis.actions,
      generationIssues: [{ code: 'WHITEBOARD_PREDECESSOR_CHANGED' }],
    });
    expect(await sceneRevision(other.id)).toBe(unrelatedRev);
    expect(stages).toEqual(['scene-actions']);
  });

  it('stores a teacher warning and no unsafe grade on a regenerated board', async () => {
    const result = await regenerate(() => ({
      ...axis.content,
      checks: [{ afterStepId: 'step', prompt: 'Calculate 2 + 3', seconds: 30, answer: '6' }],
    }));
    expect(result.status).toBe(200);
    const saved = (await store.loadDocument(id))!.scenes[0]!;
    expect(saved.actions).toMatchObject([{ type: 'speech' }, { type: 'pause', resume: 'learner' }]);
    expect(saved.generationIssues).toContainEqual(
      expect.objectContaining({ code: 'WHITEBOARD_UNGRADED_CHECK' }),
    );
  });

  it('adds a verified question even if the underlying board is unchanged', async () => {
    const result = await regenerate(() => ({
      ...axis.content,
      checks: [{ afterStepId: 'step', prompt: 'Calculate 2 + 3', seconds: 30, answer: '5' }],
    }));
    expect(result.status).toBe(200);
    expect((await store.loadDocument(id))!.scenes[0]?.actions).toMatchObject([
      { type: 'speech' },
      { type: 'activity', timer: { durationMs: 30000 }, authority: { source: 'calculation' } },
    ]);
  });

  it('completes a byte-equivalent rewrite and idempotent replay without another scene revision or losing media', async () => {
    await store.putScene(id, {
      ...axis,
      generationIssues: [
        { code: WHITEBOARD_PREDECESSOR_CHANGED, message: 'Review the earlier board edit.' },
      ],
    });
    const before = await store.loadDocument(id);
    const initial = await sceneRevision(axis.id);
    const result = await regenerate(() => axis.content);
    expect(result.status).toBe(200);
    expect(await sceneRevision(axis.id)).toBe(initial);
    const replay = await regenerate(() => {
      throw new Error('replay invoked a model');
    });
    expect(replay).toMatchObject({ status: 200, body: { replayed: true } });
    expect(await store.loadDocument(id)).toEqual(before);
    expect(stages).toEqual(['scene-actions']);
  });

  it('reuses held actions on an exact no-op and records an authorized scientific report', async () => {
    const held: AppScene = {
      ...axis,
      actions: [
        ...(axis.actions ?? []),
        { id: 'observe', type: 'pause', purpose: 'observation', durationMs: 1200, resume: 'auto' },
      ],
    };
    await store.putScene(id, held);
    const before = await store.loadDocument(id);
    const saved = await regenerate(() => ({
      ...axis.content,
      scientificIssueReports: [
        {
          type: 'scientific_issue_report',
          category: 'formula_or_calculation_error',
          suspectedContent: 'The scale contradicts the diagram.',
          proposedCorrection: 'Correct the scale on the diagram.',
          explanation: 'The tick interval and labels disagree.',
          sourceUnitIds: ['u-axis'],
        },
      ],
    }));
    expect(saved.status).toBe(200);
    expect(await store.loadDocument(id)).toEqual(before);
    const reports = await db.query<{ origin_path: string }>(
      'SELECT origin_path FROM teaching_package_scientific_issue_reports WHERE scene_id = $1',
      [axis.id],
    );
    expect(reports.rows).toEqual([{ origin_path: 'full_regeneration' }]);
  });

  it('refuses changed authored content when preserving a saved participation boundary is unproven', async () => {
    await store.putScene(id, {
      ...axis,
      actions: [
        ...(axis.actions ?? []),
        { id: 'hold', type: 'pause', purpose: 'observation', durationMs: 1200, resume: 'auto' },
      ],
    });
    const before = await store.loadDocument(id);
    await expect(
      regenerate(() => episode('axis', changedSpeech, [write('axis-line')])),
    ).rejects.toMatchObject({ code: 'SCENE_RUNTIME_UNAVAILABLE' });
    expect(await store.loadDocument(id)).toEqual(before);
  });

  it('keeps both measured assets and the original pause when the Writer changes one pre-hold line color', async () => {
    const { held, before, after } = await measuredObservation();
    await store.putScene(id, held);
    const stored = (await store.loadDocument(id))!.scenes[0]!;
    const baseRev = await sceneRevision(axis.id);
    const unrelatedRev = await sceneRevision(other.id);
    const candidate = changeLineColor(held.content);
    const result = await regenerate(() => candidate);
    expect(result.status).toBe(200);
    const { scenes } = (await store.loadDocument(id))!;
    expect(scenes[0]).toMatchObject({
      content: candidate,
      actions: stored.actions,
      sourceContentUnitIds: held.sourceContentUnitIds,
    });
    expect(scenes[0]?.actions).toEqual(stored.actions);
    const map = episodeSentenceTimeMap(held.content, [
      before.action.audioProvenance?.episodeSegmentMap,
      after.action.audioProvenance?.episodeSegmentMap,
    ])!;
    const timeline = buildWhiteboardEpisodeTimeline(candidate, map, {
      actions: scenes[0]?.actions,
    });
    expect(timeline).toEqual(
      buildWhiteboardEpisodeTimeline(held.content, map, { actions: held.actions }),
    );
    expect(timeline.timeline.participation).toEqual([
      { kind: 'pause', actionId: 'observation', runBoundary: 1, atMs: 420 },
    ]);
    expect(timeline.timeline.entries).toEqual([
      { kind: 'op', stepId: 'step', opIndex: 0, sentenceId: 'sentence', startMs: 0, endMs: 420 },
      {
        kind: 'op',
        stepId: 'following-step',
        opIndex: 0,
        sentenceId: 'following-sentence',
        startMs: 0,
        endMs: 680,
      },
    ]);
    expect(await readFile(before.path)).toEqual(before.bytes);
    expect(await readFile(after.path)).toEqual(after.bytes);
    const { rev } = await readStageFreshnessManifest(id, pool);
    const author = {
      ...grant,
      capability: 'write',
      purpose: 'edit',
      exp: Date.now() + 60_000,
    } as const;
    const preview = await readNativeWhiteboardAuthorPreview(pool, author, axis.id, rev);
    expect(preview).toMatchObject({
      run: { audioId: before.action.audioUrl, canFinish: false },
      participation: { speechActionIds: [before.action.id, after.action.id] },
    });
    expect(JSON.stringify(preview)).not.toContain(after.action.audioUrl);
    const continuation = await readNativeWhiteboardAuthorPreview(pool, author, axis.id, rev, 1);
    expect(continuation).toMatchObject({
      runIndex: 1,
      speechActionId: after.action.id,
      run: { audioId: after.action.audioUrl },
    });
    expect(await sceneRevision(axis.id)).toBeGreaterThan(baseRev!);
    expect(await sceneRevision(other.id)).toBe(unrelatedRev);
    expect(scenes[1]?.generationIssues).toContainEqual(
      expect.objectContaining({ code: WHITEBOARD_PREDECESSOR_CHANGED }),
    );
    expect(voice).not.toHaveBeenCalled();
    expect(stages).toEqual(['scene-actions']);
  });

  it('opens the exact widget-bound activity in saved author preview with later audio withheld', async () => {
    const { held, before, after } = await measuredObservation();
    const step = held.content.program.steps[0]!;
    step.ops.push({ op: 'widget', id: 'demand', kind: 'supply-demand' });
    held.actions = [
      before.action,
      {
        id: 'observe-demand',
        type: 'activity',
        pattern: 'understanding_check',
        evaluation: 'deterministic',
        inputType: 'numeric',
        prompt: 'How far did the demand curve move?',
        key: { kind: 'numeric', value: '2' },
        authority: { source: 'calculation' },
        whiteboardWidgetInput: { stepId: step.id, widgetId: 'demand' },
      },
      after.action,
    ];
    await store.putScene(id, held);
    const { rev } = await readStageFreshnessManifest(id, pool);
    const author = {
      ...grant,
      capability: 'write',
      purpose: 'edit',
      exp: Date.now() + 60_000,
    } as const;
    const preview = await readNativeWhiteboardAuthorPreview(pool, author, axis.id, rev);
    expect(preview).toMatchObject({
      versionId,
      run: { audioId: before.action.audioUrl, canFinish: false },
      participation: {
        timeline: {
          participation: [
            {
              actionId: 'observe-demand',
              widgetInput: { stepId: step.id, widgetId: 'demand', opIndex: 1 },
            },
          ],
        },
      },
    });
    expect(JSON.stringify(preview)).not.toContain(after.action.audioUrl);
    await expect(
      readNativeWhiteboardAuthorPreview(pool, author, axis.id, rev - 1),
    ).resolves.toBeNull();
    await expect(
      readNativeWhiteboardAuthorPreview(pool, { ...author, capability: 'read' }, axis.id, rev),
    ).resolves.toBeNull();
  });

  it.each(['held color', 'geometry', 'missing asset', 'stale provenance', 'graded activity'])(
    'refuses %s without changing an existing measured observation episode',
    async (problem) => {
      const { held, before } = await measuredObservation();
      const candidate = changeLineColor(held.content, problem === 'held color' ? 1 : 0);
      if (problem === 'geometry') {
        const line = candidate.program.steps[0]!.ops[0]!;
        if (line.op === 'line') line.x2 += 20;
      } else if (problem === 'missing asset') {
        await unlink(before.path);
      } else if (problem === 'stale provenance') {
        before.action.audioProvenance!.originalDigest = '0'.repeat(64);
      } else if (problem === 'graded activity') {
        held.actions![1] = {
          type: 'activity',
          id: 'observation',
          pattern: 'understanding_check',
          prompt: 'How many lines did you see?',
          inputType: 'numeric',
          evaluation: 'deterministic',
          key: { kind: 'numeric', value: '1' },
          authority: { source: 'calculation' },
        };
      }
      await store.putScene(id, held);
      const stored = await store.loadDocument(id);
      await expect(regenerate(() => candidate)).rejects.toMatchObject({
        code: 'SCENE_RUNTIME_UNAVAILABLE',
      });
      expect(await store.loadDocument(id)).toEqual(stored);
      expect(voice).not.toHaveBeenCalled();
      expect(stages).toEqual(['scene-actions']);
    },
  );

  it('rejects a native replacement after even a different episode changes during the Writer call', async () => {
    await expect(
      regenerate(async () => {
        await store.putScene(id, { ...other, title: 'Concurrent edit' });
        return episode('axis', changedSpeech, [write('axis-line')]);
      }),
    ).rejects.toMatchObject({ code: 'SCENE_CHANGED_DURING_REGENERATION' });
    const after = await store.loadDocument(id);
    expect(after!.scenes[0]).toEqual(expect.objectContaining(axis));
    expect(after!.scenes[2]!.title).toBe('Concurrent edit');
    expect(stages).toEqual(['scene-actions']);
  });

  it('refuses native undo without the stage-wide dependency screen', async () => {
    const result = await regenerate(() => episode('axis', changedSpeech, [write('axis-line')]));
    const before = await store.loadDocument(id);
    expect(result.status).toBe(200);
    await expect(restoreSlideScene(pool, grant, result.body.regenerationId)).rejects.toMatchObject({
      code: 'REGENERATION_NOT_RESTORABLE',
    });
    expect(await store.loadDocument(id)).toEqual(before);
  });

  it('refuses an edit that breaks a later board reference and retains every scene', async () => {
    const before = await store.loadDocument(id);
    await expect(
      regenerate(() => episode('axis', changedSpeech, [write('replacement-line')])),
    ).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
      details: { sceneId: usesAxis.id },
    });
    expect(await store.loadDocument(id)).toEqual(before);
    expect(stages).toEqual(['scene-actions']);
  });

  it('inserts a native episode and its graph node with only the authorized Planner and Writer', async () => {
    const result = await insert((stage, user) => {
      expect(stage).toBe('scene-actions');
      expect(user).toContain('axis-line');
      expect(user).not.toContain('other-line');
      return episode(insertionId, 'Study the marks on the line.', [refer('axis-line')]);
    });
    expect(result.status).toBe(200);
    expect(stages).toEqual(['scene-outlines-stream', 'scene-actions']);
    expect(voice).not.toHaveBeenCalled();
    const inserted = result.body.insertion;
    const ledger = await requireWhiteboardLedger(pool, { tenantId, attemptId });
    expect(ledger.map(({ scene_insertion_id }) => scene_insertion_id)).toEqual([
      inserted.insertionId,
      inserted.insertionId,
    ]);
    const live = await store.loadDocument(id);
    expect(live!.scenes.find(({ outlineId }) => outlineId === insertionId)?.id).toBe(
      inserted.newSceneId,
    );
    expect(live!.scenes.map(({ outlineId }) => outlineId)).toEqual([
      'axis',
      insertionId,
      'used-axis',
      'other-line',
    ]);
    expect((live!.outline as AppDocumentOutline).outlines.map(({ id }) => id)).toEqual([
      'axis',
      insertionId,
      'used-axis',
      'other-line',
    ]);
    expect(live!.scenes[2]?.actions).toEqual(usesAxis.actions);
  });

  it('refuses a native insertion if the Writer depended on an older stage snapshot', async () => {
    await expect(
      insert(async () => {
        await store.putScene(id, { ...axis, title: 'Concurrent teacher edit' });
        return episode(insertionId, 'Study the marks on the line.', [refer('axis-line')]);
      }),
    ).rejects.toMatchObject({ code: 'INSERTION_POSITION_CHANGED' });
    const live = await store.loadDocument(id);
    expect(live!.scenes).toHaveLength(3);
    expect(live!.scenes[0]?.title).toBe('Concurrent teacher edit');
    expect(stages).toEqual(['scene-outlines-stream', 'scene-actions']);
  });

  it('refuses insertion when Writer findings need an unsupported scientific report origin', async () => {
    await expect(
      insert(() => ({
        ...episode(insertionId, 'Study the marks on the line.', [refer('axis-line')]),
        scientificIssueReports: [
          {
            type: 'scientific_issue_report',
            category: 'formula_or_calculation_error',
            suspectedContent: 'The printed scale contradicts the diagram.',
            proposedCorrection: 'Correct the scale shown on the diagram.',
            explanation: 'The tick interval and coordinate labels disagree.',
            sourceUnitIds: ['u-new'],
          },
        ],
      })),
    ).rejects.toMatchObject({ code: 'INSERTION_NOT_SUPPORTED' });
    expect((await store.loadDocument(id))!.scenes).toHaveLength(3);
    expect(stages).toEqual(['scene-outlines-stream', 'scene-actions']);
  });
});
