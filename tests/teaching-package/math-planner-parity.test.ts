// Planner V3 (22 Dec 2026): a mathematics lesson without the exact V3 label is today's lesson
// at every step after its admission: its run, a correction and its resume, a regeneration and
// a restore, the package review and Submit. Records only V3 writes change nothing on it, even
// when they stand in its snapshot.
//
// Two lives of one lesson are compared here, one of them with such records planted. The same
// file also runs on an earlier build through a scratch configuration (`PARITY_OUT` names where
// each life is written), so it imports nothing the V3 work added.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppScene } from '@/lib/types/stage';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';
import { v3Flow } from '../../packages/@openmaic/generation/test/fixtures/math-planner-v3';
import { lessonGuide, lessonUnits, teachingModel } from '../fixtures/math-planner-lesson';
import {
  episodeIn,
  lessonQuizReply,
  taskBoard,
  teachingBoard,
} from '../fixtures/math-planner-replies';
import { streamReply } from '../fixtures/whiteboard-episode/stream-reply';

const LABEL_ENV = 'KAFUO_MATH_PLANNER_PROMPT_VERSION';
const V3_LABEL = 'whiteboard-math-lesson-planner-v3';
const TENANT = 'tenant-parity';
const DIGEST = 'a'.repeat(64);

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

// ── The lesson, and today's plan of it ───────────────────────────────────────────────

const units = lessonUnits();
const book: KafuoBookStructure = {
  templateVersionId: 't',
  rules: [],
  units: units.map(({ id, kind, element, part, paired }) => ({
    contentUnitId: id,
    kind,
    element,
    required: ['key_concept', 'worked_example', 'try_it'].includes(element),
    ...(part !== undefined ? { partIndex: part } : {}),
    ...(paired ? { pairedExampleUnitId: paired } : {}),
  })),
  exercisePolicy: { maxExercises: 6, minExercises: 4, maxExerciseSlides: 3, minExerciseSlides: 2 },
};
const objectives = [1, 2, 3].map((part) => ({
  objectiveRef: `lo-${part}`,
  snapshot: { statement: `هدف الجزء ${part}` },
  contentUnitIds: units
    .filter((unit) => unit.part === part && unit.element !== 'exercise')
    .map(({ id }) => id),
}));
const flow = v3Flow(objectives.length);
/**
 * Two answers a person settled and nobody approved. A V3 lesson uses neither; today's lesson
 * uses both as it always has, one in a quiz and its board, one in a practice attempt.
 */
const SETTLED = ['check-1/1B', 'practice-1/2'];
const guide = lessonGuide();
const teacherGuide = {
  ...guide,
  items: guide.items.map((item) =>
    SETTLED.includes(`${item.contentUnitId}/${item.label}`)
      ? { ...item, status: 'settled' as const }
      : item,
  ),
};

type Plan = { courseTitle: string; languageDirective: string; outlines: Record<string, unknown>[] };

/**
 * One episode a unit, one quiz an objective, the exercises and the summary at the end.
 * `short` is a plan a person has to correct: nothing in it teaches the check title the book
 * prints as a unit of its own. Today's rules read that unit as a check.
 */
function todaysPlan(short = false): Plan {
  const outlines: Record<string, unknown>[] = [];
  const board = (
    id: string,
    teachingRole: string,
    sourceContentUnitIds: string[],
    extra: object = {},
  ) =>
    outlines.push({
      ...extra,
      id,
      type: 'whiteboard-episode',
      title: `عنوان ${id}`,
      description: 'غرض الحلقة',
      keyPoints: ['نقطة'],
      teachingRole,
      sourceContentUnitIds,
      narrationBeats: ['خطوة'],
      boardNeeds: ['رسم'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    });
  board('open', 'orientation', ['title'], {
    teachingSkills: {
      classification: 'instructional',
      primary: { skillId: 'understanding-by-design', version: 'v1' },
    },
  });
  for (const { objectiveRef, contentUnitIds } of objectives) {
    for (const id of contentUnitIds) {
      const { element } = units.find((unit) => unit.id === id)!;
      const role = element === 'key_concept' ? 'explanation' : 'worked_example';
      board(`u-${id}`, role, short && id === 'heading-3' ? ['title'] : [id]);
    }
    if (objectiveRef === 'lo-3') {
      board('group-1', 'worked_example', ['practice-1']);
      board('group-2', 'worked_example', ['practice-1', 'practice-2']);
      board('summary', 'summary', ['example-3']);
    }
    outlines.push({
      id: `quiz-${objectiveRef}`,
      type: 'quiz',
      title: 'اختبار الهدف',
      description: 'المهارة',
      keyPoints: ['مهارة أولى', 'مهارة ثانية'],
      sourceContentUnitIds: contentUnitIds.slice(-1),
      quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single'] },
    });
  }
  return { courseTitle: 'درس تجريبي', languageDirective: 'x', outlines };
}

/** Records only a V3 run writes, each saying something else than the lesson does. */
const PLANTED = {
  mathPlannerAssessment: {
    bindings: objectives.map(({ objectiveRef }, index) => ({
      outlineId: `quiz-${objectiveRef}`,
      objectiveRef,
      assessmentPosition: 2 * index + 2,
      items: [
        {
          ref: `q${index + 1}-0a1b2c3d4e`,
          priority: 1,
          use: 'application',
          unitIds: ['practice-1'],
          skillUnitId: 'example-1',
          identity: { kind: 'item', unitId: 'practice-1', label: '8' },
          figureIds: [],
          evidence: '0'.repeat(10),
        },
      ],
      points: ['سؤال مزروع'],
    })),
    rejected: [{ outlineId: 'quiz-lo-2', problems: ['stale_evidence'], objectiveRef: 'lo-2' }],
    untestedSkills: [{ objectiveRef: 'lo-1', skillUnitIds: ['example-1'] }],
    planned: ['open'],
    offered: [
      { ref: 'q1-0a1b2c3d4e', objectiveRef: 'lo-1', assessmentPosition: 2, task: 'سؤال مزروع' },
    ],
    applicationNotChosen: ['quiz-lo-1'],
    exampleUnitIds: ['example-1', 'example-2', 'example-3'],
    bookUnits: {
      headingTasks: { 'heading-3': 'check-3' },
      applicationGroups: [['example-1', 'example-2']],
      applicationUnitIds: ['example-1', 'example-2'],
    },
    embeddedHolds: [
      { unitId: 'example-2', taskId: 'example-2-check-1', text: '2) أوجد قيمة 4 + 6.' },
    ],
    embeddedHoldStatus: [
      {
        unitId: 'example-2',
        taskId: 'example-2-check-1',
        outlineId: 'u-example-2',
        status: 'not_held',
      },
    ],
  },
  mathPlannerCounts: {
    parsed: 1,
    accepted: 1,
    repeatedIds: [],
    authored: 1,
    addedAfterPlanning: 0,
    added: { coverage_repair: 0, refinement: 0, person: 0, unknown: 0 },
    renamedAfterPlanning: 0,
    removedAfterPlanning: 0,
    insertedAttempts: 0,
    suffixCollisions: [],
    duplicateIds: [],
    missingAssessments: ['lo-1'],
    target: { min: 15, max: 20 },
    advisory: 'below',
    origins: { planned: ['open'], inserted: { 'quiz-lo-1': 'attempt' } },
  },
  mathPlannerGuidance: { basis: 'classified', selected: ['useProof'], units: [] },
};

// ── What is compared ─────────────────────────────────────────────────────────────────

/**
 * A step without what differs between any two runs of one build: random ids, times, the
 * digests made over them and the scratch folder. Nothing else is taken out.
 */
function settled(value: unknown): unknown {
  const text = JSON.stringify(value ?? null)
    .replaceAll(storage, 'STORAGE')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, 'UUID')
    .replace(/\b(tpa|tpv|tma|tsr|stage)-[\w-]{12}(?![\w-])/gu, '$1-ID')
    .replace(/\btpr-[\w-]{16}(?![\w-])/gu, 'tpr-ID')
    .replace(/\bscene_[\w-]{10}(?!\w)/gu, 'scene_ID')
    .replace(/\baction_[\w-]{8}(?!\w)/gu, 'action_ID')
    .replace(/("(?:\w*[dD]igest|fingerprint)":)"[^"]+"/gu, '$1"DIGEST"')
    .replace(/("scene_ID":)"[\w-]{22}"/gu, '$1"DIGEST"') // The review's own digest of a scene.
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/gu, 'TIME')
    .replace(/(?<=":)1[78]\d{8,11}(?:\.\d+)?(?=[,}\]])/gu, '0');
  // A planted record is left out where it stands exactly as it was planted, and only there: one
  // a step changed, and one a step wrote on a lesson that had none, both show.
  return JSON.parse(text, (key, entry) =>
    key in PLANTED && isDeepStrictEqual(entry, PLANTED[key as keyof typeof PLANTED])
      ? undefined
      : entry,
  );
}

interface Request {
  stage: string;
  messages: unknown;
}
/** One life of the lesson, a step at a time. */
type Life = Record<string, unknown>;

const OUT = process.env.PARITY_OUT;

let db: PGlite;
let storage: string;

/** An entry's outcome as its caller sees it. */
async function outcomeOf(work: () => Promise<unknown>) {
  try {
    return { value: await work() };
  } catch (error) {
    const { code, message, details, status } = error as Record<string, unknown>;
    return { refused: { code, message, status, details } };
  }
}

const plain = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : (content as { text?: string }[]).map((part) => part.text ?? '').join('');

async function live(name: string, planted: boolean): Promise<Life> {
  vi.resetModules();
  storage = mkdtempSync(join(tmpdir(), 'math-planner-parity-'));
  vi.stubEnv('DATABASE_URL', `postgres://tp-planner-parity-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
  vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
  vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-32');
  vi.stubEnv(LABEL_ENV, '');
  db = new PGlite();
  await db.waitReady;
  const pool = new PGlitePool(db) as never;

  // The transport. Every request is kept as it would be sent.
  let requests: Request[] = [];
  let short = false;
  const plan = () => todaysPlan(short);
  const boardOf = (episodeId: string) => {
    const outline = plan().outlines.find(({ id }) => id === episodeId);
    const cited = (outline?.sourceContentUnitIds ?? []) as string[];
    const check = units.find(({ id, element }) => element === 'try_it' && cited.includes(id));
    return check
      ? taskBoard(episodeId, check.text, 'نصل إلى الحل خطوة خطوة.')
      : teachingBoard(episodeId);
  };
  const callLLM = async (params: { messages: { content: unknown }[] }, stage: string) => {
    requests.push({ stage, messages: params.messages });
    const [system = '', user = ''] = params.messages.map(({ content }) => plain(content));
    const both = `${system}\n${user}`;
    const episodeId = episodeIn(both);
    const reply =
      stage === 'scene-outlines-stream'
        ? system.includes('# Whiteboard Lesson Planner')
          ? plan()
          : { ops: [] } // The plan review: it has nothing to change.
        : both.includes('## Approved textbook source these questions test') ||
            /^(?:Blind|Independent) mathematics/u.test(system)
          ? lessonQuizReply(system, user)
          : episodeId
            ? boardOf(episodeId)
            : [{ type: 'text', content: 'خلونا نشوف وش فهمنا من الدرس، وجاوبوا بأنفسكم.' }];
    const usage = { inputTokens: 10, outputTokens: 10 };
    return { text: JSON.stringify(reply), finishReason: 'stop', usage, totalUsage: usage };
  };
  vi.doMock('@/lib/ai/llm', async (original) => ({
    ...(await original<object>()),
    callLLM,
    streamLLM: (params: never, stage: string) => streamReply(callLLM(params, stage)),
  }));
  vi.doMock('@/lib/ai/providers', async (original) => ({
    ...(await original<object>()),
    isProviderKeyRequired: () => false,
  }));
  vi.doMock('@/lib/server/resolve-model', async () => {
    const { getModelInfo, parseModelString } = await import('@/lib/ai/providers');
    return {
      resolveModel: async ({ modelString = 'openai:gpt-5.6-terra' }: { modelString?: string }) => {
        const { providerId, modelId } = parseModelString(modelString);
        return {
          model: { provider: providerId, modelId, modelString },
          modelInfo: getModelInfo(providerId, modelId) ?? {},
          modelString,
          providerId,
          modelId,
          apiKey: 'fixture-only',
        };
      },
    };
  });
  const source = {
    text: units
      .map(
        ({ id, text }, order) =>
          `[[CONTENT_UNIT id=${id} order=${order} role=INSTRUCTIONAL]]\n${text}\n[[/CONTENT_UNIT]]`,
      )
      .join('\n'),
    images: [],
    normalizedImages: [],
    visionImages: [],
    visionMapping: {},
    measuredBytes: 100,
    measuredSha256: 'b'.repeat(64),
    manifest: {
      contentRevisionId: 'rev-1',
      contentUnits: units.map(({ id, subtype, text }, orderIndex) => ({
        id,
        orderIndex,
        role: 'INSTRUCTIONAL',
        ...(subtype ? { subtype } : {}),
        normalizedText: text,
        blocks: [{ id: `block-${id}`, orderIndex: 0, text }],
      })),
      visuals: [],
    },
    blockCount: units.length,
    pages: [],
  };
  vi.doMock('@/lib/server/teaching-package/content-resource', () => ({
    acquireContentResource: async () => ({ ...source, manifest: undefined }),
    ContentResourceAcquisitionError: class extends Error {},
    recordPdfContentSummary: (snapshot: unknown) => snapshot,
  }));
  vi.doMock('@/lib/server/teaching-package/normalized-content-resource', async (original) => ({
    ...(await original<object>()),
    acquireNormalizedContentResource: async () => source,
  }));
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool);

  const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
  const { TEACHING_SKILLS_CONTRACT_V1 } =
    await import('@/lib/server/teaching-package/kafuo-request');
  const runner = await import('@/lib/server/teaching-package/generation-runner');
  const correction = await import('@/lib/server/teaching-package/generation-correction');
  const { parseCorrectionOperations } =
    await import('@/lib/server/teaching-package/outline-correction');
  const regeneration = await import('@/lib/server/teaching-package/scene-regeneration');
  const review = await import('@/lib/server/teaching-package/package-review');
  const lifecycle = await import('@/lib/server/teaching-package/lifecycle');
  const documents = await import('@/lib/persistence/owner-bound-document-store');
  const validators = await import('@/lib/document-store/validators');
  const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
  const { teachingPackageStageGuardFence } =
    await import('@/lib/server/teaching-package/stage-guard');
  const store = documents.createOwnerBoundDocumentStore({
    pool,
    ownerId: TEACHING_PACKAGE_STAGE_OWNER,
    validateScene: validators.validateAppScene,
    validateStage: validators.validateAppStage,
    mutationFence: teachingPackageStageGuardFence(),
  });

  const life: Life = {};
  const step = async (key: string, work: () => Promise<unknown>) => {
    requests = [];
    const outcome = await work();
    // Quizzes and boards of one lesson are written side by side: their order is not a result.
    const sent = requests.map((request) => JSON.stringify(settled(request))).sort();
    life[key] = { outcome: settled(outcome), requests: sent.map((entry) => JSON.parse(entry)) };
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    writeFileSync(
      join(OUT, `${name}-${key.replaceAll(' ', '-')}.json`),
      `${JSON.stringify(life[key], null, 1)}\n`,
    );
  };

  const shared = {
    teachingModel,
    teachingFlow: flow,
    teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
    learningObjectives: objectives,
    bookStructure: book,
    teacherGuide,
  };
  const setSnapshot = (id: string, patch: object) =>
    db.query(
      `UPDATE teaching_package_generation_attempts
          SET input_snapshot = input_snapshot::jsonb || $2::jsonb WHERE id = $1`,
      [id, JSON.stringify(patch)],
    );
  const admit = async (item: string) => {
    const aggregate = { tenantId: TENANT, learningItem: { type: 'lesson' as const, id: item } };
    const started = await startGenerationAttempt(pool, {
      ...aggregate,
      ...shared,
      resolvedTeachingMode: 'whiteboard',
      normalizedContentResource: { id: 'ncr-1' },
      generation: { requirement: 'req', teachingFlow: flow },
      actorRef: 'actor-1',
      requestId: `parity-${item}`,
      requestDigest: DIGEST,
      contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
    } as never);
    const { id } = started.attempt;
    if (planted) await setSnapshot(id, PLANTED);
    const run = (options = {}) =>
      runner.runGenerationAttempt(
        id,
        started.execution,
        {
          aggregate,
          ...shared,
          requirement: 'req',
          language: 'ar-SA',
          lesson: { title: 'ميل المستقيم', unitTitle: 'التوازي', curriculum: 'الرياضيات' },
          contentResource: {
            id: 'cs-1',
            url: 'https://r2.example.test/lesson.pdf?sig=abc',
            mimeType: 'application/pdf',
          },
          normalizedContentResource: {
            id: 'ncr-1',
            url: 'https://r2.example.test/n.zip?sig=secret',
            mimeType: 'application/zip',
            schemaVersion: 'kafuo.normalized-content.v1',
            contentSourceId: 'cs-1',
            contentRevisionId: 'rev-1',
            parseRunId: 'run-1',
            structureProfile: { id: 'p-1', versionId: 'pv-1' },
            fileSizeBytes: 100,
            checksumSha256: 'b'.repeat(64),
          },
          generation: {},
          versionId: null,
          subjectOffering: {
            id: '10',
            name: 'Math',
            code: 'MATH',
            nameAr: 'الرياضيات',
            nameEn: 'Math',
            academicLanguage: 'ar',
          },
        } as never,
        options,
      );
    return { id, aggregate, run };
  };
  /** The attempt as it stands, without the planted records, which have to stand untouched. */
  const attemptOf = async (id: string) => {
    const { rows } = await db.query<Record<string, unknown>>(
      'SELECT status, error_code, error, input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
      [id],
    );
    const { rows: checkpoints } = await db.query<Record<string, unknown>>(
      'SELECT phase, state, revision, diagnostics, outlines, repairs FROM teaching_package_generation_checkpoints WHERE attempt_id = $1',
      [id],
    );
    const { input_snapshot: snapshot, ...attempt } = rows[0]!;
    // Standing there untouched, or not there at all.
    if (planted) expect(snapshot).toMatchObject(PLANTED);
    else expect(Object.keys(snapshot as object).join()).not.toContain('mathPlanner');
    return { ...attempt, snapshot, checkpoints };
  };

  const stageOf = async (stageId: string) => {
    const document = await store.loadDocument(stageId);
    return { stage: document!.stage, scenes: document!.scenes, outline: document!.outline };
  };
  /** The package an attempt finished, when it finished one. */
  const versionOf = async (attemptId: string) => {
    const { rows } = await db.query<{ id: string; stage: string }>(
      'SELECT id, current_stage_id AS stage FROM teaching_package_versions WHERE current_attempt_id = $1',
      [attemptId],
    );
    return rows[0] ? { versionId: rows[0].id, stageId: rows[0].stage } : null;
  };
  const finished = async (attemptId: string) => {
    const version = await versionOf(attemptId);
    return {
      attempt: await attemptOf(attemptId),
      stage: version ? await stageOf(version.stageId) : null,
    };
  };
  /** The package review of an attempt, by a reviewer who finds nothing. */
  const reviewed = async (attemptId: string) => {
    const { rows } = await db.query<{ id: string }>(
      'SELECT id FROM teaching_package_reviews WHERE attempt_id = $1',
      [attemptId],
    );
    const asked: unknown[] = [];
    const row = await review.runPackageReview(rows[0]!.id, {
      pool,
      workerId: 'parity',
      loadFigures: async () => ({ figures: [], unreadable: [] }),
      callReviewer: async ({ slides, factCheck, candidateReports }) => {
        asked.push({ slides, factCheck, candidateReports });
        return {
          answer: { summary: 'لا ملاحظات.', findings: [] },
          call: { provider: 'openai', modelString: 'fixture', usage: null },
        } as never;
      },
    });
    return { asked, row };
  };
  /** What stands between a package and its review, and what Submit does once it is accepted. */
  const submitted = async (versionId: string) => {
    const blockers = await lifecycle.submitBlockers(pool, versionId, TENANT);
    const warnings = blockers.flatMap(
      ({ details }) =>
        (details as { warnings?: { code: string; accepterRole: string; scope: unknown }[] })
          ?.warnings ?? [],
    );
    const outcome = await outcomeOf(() =>
      lifecycle.submitForReview(pool, {
        versionId,
        tenantId: TENANT,
        actorRef: 'actor-1',
        acceptedWarnings: warnings.map(({ code, accepterRole, scope }, index) => ({
          acceptanceId: `accepted-${index}`,
          code,
          accepterRole,
          scope,
        })),
      } as never),
    );
    return { blockers, outcome };
  };

  // 1. The run.
  const lesson = await admit('li-parity');
  await step('generation', async () => {
    await lesson.run();
    return finished(lesson.id);
  });
  const version = await versionOf(lesson.id);
  if (version) {
    const { versionId, stageId } = version;
    const { scenes } = await stageOf(stageId);

    // 2. The package review, the first reader of the finished Stage.
    await step('review', () => reviewed(lesson.id));

    // 3. A quiz and a board written again, and put back.
    for (const outlineId of ['quiz-lo-1', 'u-example-2']) {
      const target = (scenes as AppScene[]).find((scene) => scene.outlineId === outlineId)!.id;
      const grant = { tenantId: TENANT, versionId, stageId, learnerKey: 'learner-parity' };
      let regenerationId = '';
      await step(`regeneration of ${outlineId}`, () =>
        outcomeOf(async () => {
          const answer = await regeneration.regenerateSlideScene(
            grant,
            target,
            {
              instruction: 'أعد كتابة المشهد',
              reason: 'مراجعة',
              idempotencyKey: `parity-key-${outlineId}`,
            },
            { pool, voice: async (scene: AppScene) => scene } as never,
          );
          regenerationId = String(
            (answer.body as { regenerationId?: unknown }).regenerationId ?? '',
          );
          return { answer, stage: await stageOf(stageId) };
        }),
      );
      await step(`restore of ${outlineId}`, () =>
        outcomeOf(async () => ({
          restored: await regeneration.restoreSlideScene(pool, grant, regenerationId),
          stage: await stageOf(stageId),
        })),
      );
    }

    // 4. Submit, after a person put a check and its printed title in one episode.
    await step('submit of a changed Stage', async () => {
      const document = (await store.loadDocument(stageId))!;
      const changed = (document.scenes as unknown as AppScene[])
        .filter(({ outlineId }) => outlineId !== 'u-heading-3')
        .map((scene) =>
          scene.outlineId === 'u-check-3'
            ? { ...scene, sourceContentUnitIds: ['heading-3', 'check-3'] }
            : scene,
        );
      await store.saveDocument({ ...document, scenes: changed } as never);
      return submitted(versionId);
    });
    if (!planted) {
      // The same records on the same Stage once its attempt really has the label: they are
      // read then, so a life without the label would show it if it read them too.
      await setSnapshot(lesson.id, { ...PLANTED, mathPlannerPromptVersion: V3_LABEL });
      control = JSON.stringify(await lifecycle.submitBlockers(pool, versionId, TENANT));
    }
  }

  // 5. A plan a person has to correct, corrected and resumed.
  short = true;
  const paused = await admit('li-parity-corrected');
  await step('pause', async () => {
    await paused.run();
    return attemptOf(paused.id);
  });
  const scope = { tenantId: TENANT };
  let revision = 0;
  await step('correction', async () => {
    const view = await correction.getGenerationCorrection(pool, paused.id, scope);
    revision = view.revision;
    const edit = (operations: unknown[]) =>
      outcomeOf(async () => {
        const edited = await correction.editGenerationCorrection(pool, paused.id, {
          ...scope,
          actorRef: 'admin-1',
          expectedRevision: revision,
          operations: parseCorrectionOperations(operations),
        } as never);
        revision = edited.revision;
        return edited;
      });
    const set = (outlineId: string, field: string, value: unknown) => ({
      op: 'set',
      outlineId,
      field,
      value,
    });
    return {
      view,
      // What only a labelled quiz may be given, here and now.
      points: await edit([set('quiz-lo-1', 'keyPoints', ['[q1-0a1b2c3d4e] سؤال مزروع'])]),
      corrected: await edit([set('u-heading-3', 'sourceContentUnitIds', ['heading-3'])]),
    };
  });
  await step('resume', async () => {
    const resumed = await outcomeOf(() =>
      correction.resumeGenerationAttempt(pool, paused.id, {
        ...scope,
        learningItem: paused.aggregate.learningItem,
        actorRef: 'admin-1',
        expectedRevision: revision,
        requestDigest: DIGEST,
      } as never),
    );
    if ('value' in resumed) await paused.run({ resume: true });
    return { resumed, ...(await finished(paused.id)) };
  });
  const corrected = await versionOf(paused.id);
  if (corrected) {
    // 6. Submit, of a lesson as its run left it and its review read it.
    await step('review of the corrected lesson', () => reviewed(paused.id));
    await step('submit', () => submitted(corrected.versionId));
  }

  await db.close();
  rmSync(storage, { recursive: true, force: true });
  return life;
}

const STEPS = [
  'generation',
  'review',
  'regeneration of quiz-lo-1',
  'restore of quiz-lo-1',
  'regeneration of u-example-2',
  'restore of u-example-2',
  'submit of a changed Stage',
  'pause',
  'correction',
  'resume',
  'review of the corrected lesson',
  'submit',
];
let clean: Life;
let planted: Life;
let control = '';

describe('a mathematics lesson without the V3 label', () => {
  beforeAll(async () => {
    clean = await live('clean', false);
    planted = await live('planted', true);
  }, 300_000);
  afterAll(() => {
    for (const mocked of [
      '@/lib/ai/llm',
      '@/lib/ai/providers',
      '@/lib/server/resolve-model',
      '@/lib/server/teaching-package/content-resource',
      '@/lib/server/teaching-package/normalized-content-resource',
    ])
      vi.doUnmock(mocked);
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('really lives through every step', () => {
    expect(Object.keys(clean)).toEqual(STEPS);
    const text = (key: string) => JSON.stringify(clean[key]);
    expect(clean.generation).toMatchObject({ outcome: { attempt: { status: 'succeeded' } } });
    expect(clean.pause).toMatchObject({ outcome: { status: 'awaiting_admin_correction' } });
    expect(clean.resume).toMatchObject({ outcome: { attempt: { status: 'succeeded' } } });
    for (const id of ['quiz-lo-1', 'u-example-2'])
      expect(clean[`regeneration of ${id}`]).toMatchObject({
        outcome: { value: { answer: { status: 200 } } },
      });
    expect(clean['restore of quiz-lo-1']).toMatchObject({ outcome: { value: {} } });
    // Later episodes were written on this one, so a board is not put back alone.
    expect(clean['restore of u-example-2']).toMatchObject({
      outcome: { refused: { code: 'REGENERATION_NOT_RESTORABLE' } },
    });
    expect(clean.submit).toMatchObject({
      outcome: { outcome: { value: { status: 'in_review' } } },
    });
    // The settled answers are really in use: in a quiz, in its regeneration and in an attempt.
    expect(teacherGuide.items.filter(({ status }) => status === 'settled')).toHaveLength(2);
    const quizKey = /ITEM_2 \(book item 1B\)(?:(?!ITEM_)[\s\S])*?Approved answer: 3/u;
    expect(text('generation')).toMatch(quizKey);
    expect(text('regeneration of quiz-lo-1')).toMatch(quizKey);
    expect(text('generation')).toContain('- question 2 (book item س2): 4');
    expect(text('correction')).toContain('is not editable');
    // The title and its task are two checks for today's rules, in the plan and on the Stage.
    expect(text('pause')).toContain('UNDERSTANDING_CHECK heading-3 in part 2');
    expect(text('submit of a changed Stage')).toContain('CHECKS_MERGED');
    // With the label the same record makes them one, so the comparison below can fail.
    expect(control).not.toBe('');
    expect(control).not.toContain('CHECKS_MERGED');
    // Nor does the V3 judgement of a finished lesson speak without its label.
    expect(control).toContain('math_planner_delivery');
    expect(text('submit of a changed Stage') + text('submit')).not.toContain(
      'math_planner_delivery',
    );
    // And no Scene of it, new or written again, says what the independent check read.
    expect(JSON.stringify(clean)).not.toContain('auditedQuestions');
  });

  it.each(STEPS)('is the same with V3 records planted in its snapshot: %s', (key) => {
    expect(planted[key]).toEqual(clean[key]);
  });
});
