// Planner V3 (22 Dec 2026), the whole life of one invented lesson on real rows: a plan that is
// refused, a person's correction, a board that never stops for the learner, a second resume, a
// quiz written again, a repair, a restore, the package review and Submit. The runner, the
// pipeline, the correction, the regeneration, the review and Submit are the real ones, each
// reading what the one before it saved. Only the model transport is fake, so this proves the
// path and nothing about what a real model would write.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { MATH_PLANNER_V3 } from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';
import { MATH_PLANNER_VERSION_ENV } from '@/lib/server/teaching-package/math-planner-version';
import type { AppScene } from '@/lib/types/stage';
import {
  gradedPracticeGuide,
  lessonUnits,
  mathLesson,
  teachingModel,
} from '../fixtures/math-planner-lesson';
import {
  attemptFrom,
  boardReply,
  lessonBoard,
  lessonQuizReply,
  lessonReply,
  v3PlanFor,
  type LessonWriters,
} from '../fixtures/math-planner-replies';
import { streamReply } from '../fixtures/whiteboard-episode/stream-reply';

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

type Request = { stage: string; system: string; user: string };

const TENANT = 'tenant-life';
const DIGEST = 'a'.repeat(64);
const REFERENCE = /q\d+-[0-9a-f]{10}/i;
const CHECK = '2) اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.';
/** The first group's exercises, with answers that none of their givens is. */
const FIRST_GROUP = ['1', '2', '3'];
const guide = gradedPracticeGuide();
for (const item of guide.items)
  if (item.contentUnitId === 'practice-1' && FIRST_GROUP.includes(item.label))
    item.answer = { type: 'number', value: 100 + Number(item.label) };
/** The example prints a check of its own, so its episode owes the learner a turn. */
const lesson = mathLesson({
  guide,
  units: lessonUnits()
    .filter(({ id }) => !['heading-3', 'check-2', 'check-3'].includes(id))
    .map((unit) =>
      unit.id === 'example-2' ? { ...unit, text: `${unit.text}\nتحقق من فهمك\n${CHECK}` } : unit,
    ),
});
const learningItem = { type: 'lesson' as const, id: 'li-life' };
const plain = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : (content as { text?: string }[]).map((part) => part.text ?? '').join('');

const MOCKED = [
  '@/lib/ai/llm',
  '@/lib/ai/providers',
  '@/lib/server/resolve-model',
  '@/lib/server/classroom-generation',
  '@/lib/server/teaching-package/content-resource',
  '@/lib/server/teaching-package/normalized-content-resource',
];

describe('the life of a mathematics lesson', () => {
  let db: PGlite;
  let pool: PGlitePool;
  let storage: string;
  /** Every model request since the last step. */
  let requests: Request[];
  let execution: GenerateClassroomInput | undefined;
  let writers: LessonWriters;
  let reviews = 0;

  beforeEach(async () => {
    vi.resetModules();
    reviews = 0;
    storage = mkdtempSync(join(tmpdir(), 'math-planner-life-'));
    vi.stubEnv('DATABASE_URL', `postgres://tp-planner-life-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-32');
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3);
    requests = [];
    execution = undefined;
    writers = {};
    const callLLM = async (params: { messages: { content: unknown }[] }, stage: string) => {
      const [system, user] = params.messages.map(({ content }) => plain(content)) as [
        string,
        string,
      ];
      requests.push({ stage, system, user });
      const usage = { inputTokens: 10, outputTokens: 10 };
      const text = JSON.stringify(lessonReply(stage, system, user, execution!, writers));
      return { text, finishReason: 'stop', usage, totalUsage: usage };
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
        // A route the board Writer accepts. Nothing is ever sent to it.
        resolveModel: async ({
          modelString = 'openai:gpt-5.6-terra',
        }: {
          modelString?: string;
        }) => {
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
    vi.doMock('@/lib/server/classroom-generation', async (original) => {
      const real = await original<typeof import('@/lib/server/classroom-generation')>();
      return {
        ...real,
        generateClassroom: (
          given: GenerateClassroomInput,
          options: Parameters<typeof real.generateClassroom>[1],
        ) => {
          execution = given;
          return real.generateClassroom(given, options);
        },
      };
    });
    const source = {
      text: lesson.input.sourceText,
      images: [],
      normalizedImages: [],
      visionImages: [],
      visionMapping: {},
      measuredBytes: 100,
      measuredSha256: 'b'.repeat(64),
      manifest: {
        contentRevisionId: 'rev-1',
        contentUnits: lesson.units.map((unit, orderIndex) => ({
          id: unit.id,
          orderIndex,
          role: 'INSTRUCTIONAL',
          ...(unit.subtype ? { subtype: unit.subtype } : {}),
          normalizedText: unit.text,
          blocks: [{ id: `block-${unit.id}`, orderIndex: 0, text: unit.text }],
        })),
        visuals: [],
      },
      blockCount: lesson.units.length,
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
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });

  afterEach(async () => {
    await db.close();
    rmSync(storage, { recursive: true, force: true });
    for (const mocked of MOCKED) vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const tx = () => pool as never;

  async function requestOf() {
    const { TEACHING_SKILLS_CONTRACT_V1 } =
      await import('@/lib/server/teaching-package/kafuo-request');
    return {
      aggregate: { tenantId: TENANT, learningItem },
      teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
      teachingFlow: lesson.flow,
      teachingModel,
      learningObjectives: lesson.objectives,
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
      subjectCode: 'MATH',
      subjectOffering: {
        id: '10',
        name: 'Math',
        code: 'MATH',
        nameAr: 'الرياضيات',
        nameEn: 'Math',
        academicLanguage: 'ar',
      },
      teachingMode: 'whiteboard',
      bookStructure: lesson.input.book,
      teacherGuide: lesson.guide ?? undefined,
    };
  }

  async function start() {
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    const { aggregate, ...shared } = await requestOf();
    const started = await startGenerationAttempt(tx(), {
      ...aggregate,
      ...shared,
      resolvedTeachingMode: 'whiteboard',
      normalizedContentResource: { id: 'ncr-1' },
      contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      generation: { requirement: 'req', teachingFlow: lesson.flow },
      versionId: undefined,
      actorRef: 'actor-1',
      requestId: `life-${randomUUID()}`,
      requestDigest: DIGEST,
    } as never);
    return { id: started.attempt.id, execution: started.execution };
  }
  type Started = Awaited<ReturnType<typeof start>>;

  async function run(attempt: Started, resume = false) {
    requests = [];
    const runner = await import('@/lib/server/teaching-package/generation-runner');
    await runner.runGenerationAttempt(
      attempt.id,
      attempt.execution,
      (await requestOf()) as never,
      resume ? { resume: true } : {},
    );
    const { rows } = await db.query<{ status: string; error: string | null }>(
      'SELECT status, error FROM teaching_package_generation_attempts WHERE id = $1',
      [attempt.id],
    );
    return rows[0]!;
  }

  const correctionOf = async (attempt: Started) => {
    const correction = await import('@/lib/server/teaching-package/generation-correction');
    const view = await correction.getGenerationCorrection(tx(), attempt.id, {
      tenantId: TENANT,
    } as never);
    const resume = (expectedRevision: number) =>
      correction.resumeGenerationAttempt(tx(), attempt.id, {
        tenantId: TENANT,
        learningItem,
        actorRef: 'admin-1',
        expectedRevision,
        requestDigest: DIGEST,
      } as never);
    const edit = (operations: unknown[]) =>
      correction.editGenerationCorrection(tx(), attempt.id, {
        tenantId: TENANT,
        actorRef: 'admin-1',
        expectedRevision: view.revision,
        operations,
      } as never);
    return { view, edit, resume };
  };

  async function draft() {
    const { rows } = await db.query<{ id: string; current_stage_id: string; status: string }>(
      'SELECT id, current_stage_id, status FROM teaching_package_versions',
    );
    expect(rows).toHaveLength(1);
    return { versionId: rows[0]!.id, stageId: rows[0]!.current_stage_id, status: rows[0]!.status };
  }

  async function stageStore() {
    const { createOwnerBoundDocumentStore } =
      await import('@/lib/persistence/owner-bound-document-store');
    const { validateAppScene, validateAppStage } = await import('@/lib/document-store/validators');
    const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
    const { teachingPackageStageGuardFence } =
      await import('@/lib/server/teaching-package/stage-guard');
    return createOwnerBoundDocumentStore<AppScene, never>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage as never,
      mutationFence: teachingPackageStageGuardFence(),
    });
  }
  const liveScene = async (outlineId: string) => {
    const document = await (await stageStore()).loadDocument((await draft()).stageId);
    return document!.scenes.find((scene) => scene.outlineId === outlineId) as AppScene;
  };
  const stems = async (outlineId: string) =>
    (
      (await liveScene(outlineId)).content as unknown as { questions: { question: string }[] }
    ).questions.map(({ question }) => question);

  /** One quiz written again through the real regeneration, by `reply`. */
  async function regenerate(outlineId: string, reply = lessonQuizReply) {
    const { regenerateSlideScene } =
      await import('@/lib/server/teaching-package/scene-regeneration');
    const { versionId, stageId } = await draft();
    const asked: string[] = [];
    const result = await regenerateSlideScene(
      { tenantId: TENANT, versionId, stageId, learnerKey: 'learner-life' },
      (await liveScene(outlineId)).id,
      { instruction: 'أعد كتابة السؤال', reason: 'مراجعة', idempotencyKey: randomUUID() },
      {
        pool: pool as never,
        createRoute: (async () => ({
          aiCallFor: () => async (system: string, user: string) => {
            asked.push(`${system}\n${user}`);
            return JSON.stringify(
              /Blind mathematics solver|Independent mathematics verifier/.test(system) ||
                user.includes('Approved answer')
                ? reply(system, user)
                : [{ type: 'text', content: 'خلونا نشوف وش فهمنا.' }],
            );
          },
          assertAvailable: () => {},
          description: { mode: 'test' },
        })) as never,
        voice: async (scene: AppScene) => scene,
      } as never,
    ).then(
      ({ body }) => ({ regenerationId: (body as { regenerationId: string }).regenerationId }),
      (error: { code: string; details?: { failure?: string } }) => ({ error }),
    );
    return { asked, ...result };
  }

  /** The package review with its own readers. The reviewer model finds nothing of its own. */
  async function review(repair?: () => Promise<unknown>) {
    const { insertQueuedReview, stageReviewAttemptId } =
      await import('@/lib/server/teaching-package/package-review-store');
    const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
    const { versionId, stageId } = await draft();
    const { rows } = await db.query<{ id: string }>(
      'SELECT id FROM teaching_package_generation_attempts',
    );
    // Only the review the finished run queued itself repairs. One a person asks for reads.
    reviews += 1;
    const id = await insertQueuedReview(pool as never, {
      id: `tpr-${randomUUID()}`,
      aggregate: { tenantId: TENANT, learningItem },
      versionId,
      attemptId: repair ? rows[0]!.id : stageReviewAttemptId(rows[0]!.id, `${stageId}-${reviews}`),
      stageId,
      subjectCode: 'MATH',
      now: Date.now(),
    });
    const finished = await runPackageReview(id, {
      pool: tx(),
      workerId: 'w',
      loadFigures: async () => ({ figures: [], unreadable: [] }),
      callReviewer: async () => ({
        answer: { summary: 's', findings: [] },
        call: { provider: 'openai', modelString: 'fixture', usage: null },
      }),
      ...(repair && {
        nativeFixLoop: async ({ findings }: { findings: never }) => {
          await repair();
          return { findings, fixes: [], requiresFreshReview: true };
        },
      }),
    } as never);
    return finished!.findings
      .filter(({ quizOf, severity }) => quizOf !== undefined && severity === 'high')
      .map(({ status, whatIsWrong }) => ({ status, whatIsWrong }));
  }

  const blockers = async () => {
    const { submitBlockers } = await import('@/lib/server/teaching-package/lifecycle');
    return submitBlockers(tx(), (await draft()).versionId, TENANT);
  };
  /** What a person has to accept before Submit goes on. */
  const warnings = async () => {
    const { resolveVersionWarnings } =
      await import('@/lib/server/teaching-package/gate-warning-sources');
    const { readVersion } = await import('@/lib/persistence/teaching-package');
    const version = await readVersion(tx(), (await draft()).versionId, { tenantId: TENANT });
    return (await resolveVersionWarnings(tx(), version!))
      .filter(({ gate }) => gate === 'submit')
      .map(({ code, scope, accepterRole }, index) => ({
        acceptanceId: `a-${index}`,
        code,
        scope,
        accepterRole,
      }));
  };

  /** The board of the example with its check: whole, then the learner's turn, then its solution. */
  const held = (episodeId: string, given: GenerateClassroomInput) =>
    episodeId === 'u-example-2'
      ? boardReply(episodeId, [
          { id: 'teach', say: 'نبدأ بالمثال ونكتب المعادلة خطوة خطوة.' },
          { id: 'ask', say: 'والحين دوركم، حاولوا في هذا السؤال.', write: CHECK, stop: true },
          { id: 'solve', say: 'خلونا نتأكد من الحل مع بعض.', write: 'y = 4x + 6' },
        ])
      : lessonBoard(episodeId, given);
  /**
   * The same board with its solution told first, so its stop is no turn of the learner. A board
   * that only forgets the stop is not enough: the native engine adds that one itself.
   */
  const unheld = (episodeId: string, given: GenerateClassroomInput) =>
    episodeId === 'u-example-2'
      ? boardReply(episodeId, [
          { id: 'teach', say: 'نبدأ بالمثال ونكتب المعادلة خطوة خطوة.' },
          { id: 'solve', say: 'هذا حل السؤال من البداية.', write: `${CHECK}\ny = 4x + 6` },
          { id: 'ask', say: 'والحين فكروا فيه.', write: 'فكروا في السؤال', stop: true },
        ])
      : lessonBoard(episodeId, given);

  it('is refused, corrected, held back, resumed, repaired, restored, reviewed and submitted', async () => {
    // ── The plan names evidence nobody offered: no lesson is written ──
    writers = {
      board: unheld,
      plan: (input) => {
        const plan = v3PlanFor(input);
        const quiz = plan.outlines.find(({ type }) => type === 'quiz')!;
        quiz.keyPoints = (quiz.keyPoints as string[]).map((point) =>
          point.replace(REFERENCE, 'q9-0123456789'),
        );
        // A gate that no objective of the lesson asks for.
        plan.outlines.find(({ id }) => id === 'u-rule-2')!.prerequisiteQuizOutlineIds = [quiz.id];
        return plan;
      },
    };
    const attempt = await start();
    expect(await run(attempt)).toMatchObject({ status: 'awaiting_admin_correction' });
    expect(requests.every(({ stage }) => stage === 'scene-outlines-stream')).toBe(true);

    // ── A person ties the quiz to an offered item ──
    const first = await correctionOf(attempt);
    const issue = first.view.blockingIssues.find(
      ({ code }) => code === 'ASSESSMENT_BINDING_INVALID',
    )!;
    const option = issue.allowedValues!.map(String).find((value) => REFERENCE.test(value))!;
    const edited = await first.edit([
      { op: 'set', outlineId: issue.outlineId, field: 'keyPoints', value: [option] },
    ]);
    expect(edited.blockingIssues).toEqual([]);
    await first.resume(edited.revision);

    // ── The boards are written, and one never stops for the learner: not delivered ──
    expect(await run(attempt, true)).toMatchObject({ status: 'awaiting_admin_correction' });
    const second = await correctionOf(attempt);
    expect(
      second.view.blockingIssues.map(({ code, outlineId }) => [code, outlineId]),
      'only the board that owes a turn is written again',
    ).toEqual([['EMBEDDED_CHECK_NOT_HELD', 'u-example-2']]);

    // ── The resume writes that board alone ──
    writers = { board: held };
    await second.resume(second.view.revision);
    expect(await run(attempt, true)).toMatchObject({ status: 'succeeded', error: null });
    expect([...new Set(requests.map(({ stage }) => stage))]).toEqual(['scene-actions']);
    expect((await draft()).status).toBe('draft');
    const planned = await stems('quiz-lo-1');
    expect(planned).toHaveLength(1);
    expect(option).toContain(/\([^)]*\)، \([^)]*\)/.exec(planned[0]!)![0]);

    // ── The invented gate was left out, so no episode waits for a quiz ──
    const saved = await (await stageStore()).loadDocument((await draft()).stageId);
    const { outlines } = saved!.outline as unknown as {
      outlines: { id: string; prerequisiteQuizOutlineIds?: string[] }[];
    };
    expect(outlines.map(({ id }) => id)).toContain('u-rule-2');
    expect(outlines.filter((entry) => entry.prerequisiteQuizOutlineIds?.length)).toEqual([]);

    // ── What the run proved, the saved lesson still proves ──
    const accepted = await blockers();
    expect(accepted.map(({ code }) => code)).toEqual(['WARNING_ACCEPTANCE_REQUIRED']);
    expect(await review()).toEqual([]);

    // ── A quiz written again asks its own item or is not saved ──
    const foreign = await regenerate('quiz-lo-1', (system, user) =>
      lessonQuizReply(system, user, {
        bound: (entries) =>
          entries.map(({ tag, answer }) => ({
            id: 'q1',
            type: 'single',
            question: 'أوجد ميل المستقيم المار بالنقطتين (21, 23)، (22, 26)',
            options: [answer, '15', '17', '19'],
            answer: ['A'],
            analysis: 'من نص الكتاب.',
            reference: tag,
          })),
      }),
    );
    expect(foreign).toMatchObject({ error: { code: expect.any(String) } });
    expect(await stems('quiz-lo-1')).toEqual(planned);
    const again = await regenerate('quiz-lo-1');
    expect(again).toHaveProperty('regenerationId');
    expect(again.asked.join('\n')).not.toMatch(REFERENCE);
    expect(await stems('quiz-lo-1')).toEqual(planned);

    // ── The quiz changes places with the example it applies: asked before it is taught ──
    const { stageId, versionId } = await draft();
    const quiz = await liveScene('quiz-lo-1');
    const example = await liveScene('u-example-1');
    expect(example.order).toBeLessThan(quiz.order);
    const place = async (quizAt: number, exampleAt: number) => {
      const store = await stageStore();
      await store.putScene(stageId, { ...quiz, order: quizAt });
      await store.putScene(stageId, { ...example, order: exampleAt });
    };
    const label = (patch: string) =>
      db.query(
        `UPDATE teaching_package_generation_attempts SET input_snapshot = input_snapshot::jsonb ${patch}`,
      );
    /** What the V3 judgement alone refuses, by its codes. */
    const plannerFindings = async () =>
      (await blockers()).flatMap(({ details }) => {
        const { reason, findings } = (details ?? {}) as {
          reason?: string;
          findings?: { code: string; outlineId?: string }[];
        };
        return reason === 'math_planner_delivery'
          ? (findings ?? []).map(({ code, outlineId }) => [code, outlineId])
          : [];
      });
    expect(await plannerFindings()).toEqual([]);
    await place(example.order, quiz.order);
    expect(await plannerFindings()).toContainEqual(['QUIZ_BEFORE_TEACHING', 'quiz-lo-1']);
    // The same Stage without the label is judged by today's rules alone.
    await label(`- 'mathPlannerPromptVersion'`);
    expect(await plannerFindings()).toEqual([]);
    await label(`|| '${JSON.stringify({ mathPlannerPromptVersion: MATH_PLANNER_V3 })}'::jsonb`);
    expect(await plannerFindings()).not.toEqual([]);
    await place(quiz.order, example.order);
    expect(await plannerFindings()).toEqual([]);

    // ── An edit gives it a wrong key. The review sees it, the repair settles it ──
    const wrong = structuredClone(quiz) as AppScene & {
      content: { questions: { answer: string[] }[] };
    };
    wrong.content.questions[0]!.answer = ['B'];
    await (await stageStore()).putScene(stageId, wrong);
    expect((await blockers()).map(({ code }) => code)).toContain('SLIDES_NEED_REGENERATION');
    let repairId = '';
    const repaired = await review(async () => {
      const repair = await regenerate('quiz-lo-1');
      expect(repair).toHaveProperty('regenerationId');
      repairId = (repair as { regenerationId: string }).regenerationId;
    });
    expect(repaired).toEqual([expect.objectContaining({ status: 'fixed' })]);
    // Settled, and still not submitted on the strength of its own repair.
    expect((await blockers()).map(({ code }) => code)).toEqual([
      'PACKAGE_REVIEW_STALE',
      'WARNING_ACCEPTANCE_REQUIRED',
    ]);

    // ── Taking the repair back would bring the wrong key back ──
    const { restoreSlideScene } = await import('@/lib/server/teaching-package/scene-regeneration');
    await expect(
      restoreSlideScene(tx(), { tenantId: TENANT, versionId, stageId }, repairId),
    ).rejects.toMatchObject({ code: 'REGENERATION_NOT_RESTORABLE' });
    expect(await review()).toEqual([]);

    // ── A person accepts the ungraded pause, and the lesson goes to review ──
    const { submitForReview } = await import('@/lib/server/teaching-package/lifecycle');
    const command = { tenantId: TENANT, versionId, actorRef: 'reviewer-1' };
    await expect(submitForReview(tx(), command)).rejects.toMatchObject({
      code: 'WARNING_ACCEPTANCE_REQUIRED',
    });
    const submitted = await submitForReview(tx(), {
      ...command,
      acceptedWarnings: (await warnings()) as never,
    });
    expect(submitted.status).toBe('in_review');
  }, 300_000);

  // ── What the learner has to meet as new, and what the run itself left out ──

  const DROPPED = 'group-1-attempt';
  /**
   * The first question says its answer until the engine asks without that answer. The last reply
   * leaves it out, and each question it still has says its own. The guard reads the last reply
   * only for the answers it still holds: a question that told its answer in every reply is not
   * read again and stays in the lesson.
   */
  const tellsItsAnswers = (request: string) => {
    const asked = attemptFrom(request);
    const told = asked.map((question, index) => ({
      ...question,
      question: `${question.question} (الميل = ${100 + Number(FIRST_GROUP[index])})`,
    }));
    return /^- question 1 \(book item/mu.test(request)
      ? [told[0], ...asked.slice(1)]
      : told.slice(1);
  };
  /** The first group's attempt told so, the other group's as the book prints it. */
  const attempts = (request: string) => {
    // The source in a later request can still mention the first group.
    const questions = attemptFrom(request);
    return questions.some(({ question }) => question.includes('(2, 4)، (5, 13)'))
      ? tellsItsAnswers(request)
      : questions;
  };
  const isThere = async (outlineId: string) => (await liveScene(outlineId)) !== undefined;
  const submit = async (acceptedWarnings: unknown) => {
    const { submitForReview } = await import('@/lib/server/teaching-package/lifecycle');
    const { versionId } = await draft();
    const command = { tenantId: TENANT, versionId, actorRef: 'reviewer-1', acceptedWarnings };
    return submitForReview(tx(), command as never);
  };
  /** The dropped attempt is a warning of its own: the lesson waits for a person to accept it. */
  const waitsForItsAcceptance = async () => {
    const all = await warnings();
    expect(all.filter(({ code }) => code === 'ATTEMPT_DROPPED')).toHaveLength(1);
    await expect(
      submit(all.filter(({ code }) => code !== 'ATTEMPT_DROPPED')),
    ).rejects.toMatchObject({
      code: 'WARNING_ACCEPTANCE_REQUIRED',
      details: { warnings: [{ code: 'ATTEMPT_DROPPED' }] },
    });
    expect((await submit(all)).status).toBe('in_review');
  };

  it('ends with a warning when the run dropped an attempt that gave its answers away', async () => {
    writers = { board: held, attempt: attempts };
    const attempt = await start();
    expect(await run(attempt)).toMatchObject({ status: 'succeeded', error: null });
    expect([await isThere(DROPPED), await isThere('group-1')]).toEqual([false, true]);
    // The other group keeps its attempt.
    expect(await stems('group-2-attempt')).not.toEqual([]);
    expect((await blockers()).map(({ code }) => code)).toEqual(['WARNING_ACCEPTANCE_REQUIRED']);
    await waitsForItsAcceptance();
  }, 300_000);

  it.each([
    ['', undefined],
    [' and leaves the dropped attempt out', attempts],
  ])(
    'asks the Writer again for the one board that sets an exercise before its quiz%s',
    async (_name, attemptWriter) => {
      const EXERCISE = '(12, 14)، (14, 20)';
      const asked: string[] = [];
      const board = (givesAway: boolean) => (episodeId: string, given: GenerateClassroomInput) => {
        asked.push(episodeId);
        return givesAway && episodeId === 'u-example-1'
          ? boardReply(episodeId, [
              {
                id: 'teach',
                say: 'نطبق القاعدة على مستقيم.',
                write: `أوجد ميل المستقيم المار بالنقطتين ${EXERCISE}\n(20 - 14) / (14 - 12) = 3`,
              },
            ])
          : held(episodeId, given);
      };
      writers = { board: board(true), ...(attemptWriter && { attempt: attemptWriter }) };
      const attempt = await start();
      expect(await run(attempt)).toMatchObject({ status: 'awaiting_admin_correction' });
      expect(asked.length).toBeGreaterThan(1);
      const { view, resume } = await correctionOf(attempt);
      expect(view.blockingIssues.map(({ code, outlineId }) => [code, outlineId])).toEqual([
        ['QUIZ_ITEM_SHOWN_BEFORE', 'u-example-1'],
      ]);

      asked.length = 0;
      writers = { board: board(false), ...(attemptWriter && { attempt: attemptWriter }) };
      await resume(view.revision);
      expect(await run(attempt, true)).toMatchObject({ status: 'succeeded', error: null });
      // The saved reply is not read again, and nothing else is written or paid for.
      expect(asked).toEqual(['u-example-1']);
      expect(requests.map(({ stage }) => stage)).toEqual(['scene-actions']);
      expect(JSON.stringify((await liveScene('u-example-1')).content)).not.toContain(EXERCISE);
      expect((await stems('quiz-lo-1')).join()).toContain(EXERCISE);

      expect(await isThere(DROPPED)).toBe(attemptWriter === undefined);
      expect((await blockers()).map(({ code }) => code)).toEqual(['WARNING_ACCEPTANCE_REQUIRED']);
      if (attemptWriter) await waitsForItsAcceptance();
      else expect((await submit(await warnings())).status).toBe('in_review');
    },
    300_000,
  );
});
