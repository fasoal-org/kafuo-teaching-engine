// Planner V3 (22 Dec 2026), whole lessons through the real runner and the real pipeline, from
// the request to the finished Stage. Only the model transport is fake: a plan made from the
// data the request carries, quizzes written from their own reference blocks, small valid
// boards measured in the real board font, and two checking models that approve everything. So
// these tests prove the path between the calls, and nothing about what a real model would
// plan or write.
//
// The invented lesson always runs. The five textbook lessons run only where their saved
// export is present, because textbook text must not enter the repository. What they show is
// kept as ids, labels and counts, never as text.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  boardAfter,
  boardSteps,
  stopsOf,
  visible,
  type HeldAction,
} from '@/lib/server/teaching-package/math-planner-board';
import { MATH_PLANNER_V3 } from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  GenerateClassroomInput,
  GenerateClassroomResult,
} from '@/lib/server/classroom-generation';
import {
  wasAudited,
  type MathPlannerCounts,
} from '@/lib/server/teaching-package/math-planner-counts';
import type { QuizBinding } from '@/lib/server/teaching-package/math-planner-assessment';
import type { EmbeddedHoldRecord } from '@/lib/server/teaching-package/math-planner-holds';
import type { MathPlannerProjection } from '@/lib/server/teaching-package/math-planner-projection';
import { MATH_PLANNER_VERSION_ENV } from '@/lib/server/teaching-package/math-planner-version';
import type { AppScene } from '@/lib/types/stage';
import type {
  KafuoBookStructure,
  KafuoTeacherGuide,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';
import { v3Flow } from '../../packages/@openmaic/generation/test/fixtures/math-planner-v3';
import {
  boardReply,
  conceptFrom,
  episodeIn,
  lessonBoard,
  lessonReply,
  taskBoard,
  quizRequestKind,
  referencesIn,
  v3PlanFor,
  type LessonWriters,
} from '../fixtures/math-planner-replies';
import {
  LONG_PASSAGE,
  gradedPracticeGuide,
  lessonUnits,
  mathLesson,
  teachingModel,
} from '../fixtures/math-planner-lesson';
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

/** A lesson as the export and the backend hand it over. */
interface SavedLesson {
  lesson: string;
  /** What the saved attempt was admitted with. */
  teachingModel?: { key: string; version: string };
  units: Array<{
    id: string | number;
    title?: string | null;
    subtype?: string | null;
    text: string;
  }>;
  objectives: Array<{ objectiveRef: string; contentUnitIds?: Array<string | number> }>;
  book: KafuoBookStructure;
  flow: TeachingFlowEntry[];
  guide?: KafuoTeacherGuide | null;
}

interface Request {
  stage: string;
  system: string;
  user: string;
}

/** Everything one run leaves behind. Made anew for each run: no lesson can show another's. */
interface Run {
  admission?: {
    context: import('@/lib/server/teaching-package/kafuo-request').KafuoGenerationContext;
    source: ReturnType<typeof sourceOf>;
    id: string;
    request: import('@/lib/server/teaching-package/generation').StartGenerationAttemptRequest;
  };
  requests: Request[];
  /** Requests no stand-in could answer. The run itself only sees a failed provider. */
  unanswered: string[];
  /** The lesson data as the runner built it, also when the lesson was then refused. */
  projection?: MathPlannerProjection;
  /** What the runner handed to the pipeline. Absent when the lesson was refused before it. */
  execution?: GenerateClassroomInput;
  result?: GenerateClassroomResult;
  status: string;
  code: string | null;
  error: string | null;
  snapshot: {
    mathPlannerCounts?: MathPlannerCounts;
    mathPlannerAssessment?: {
      bindings: QuizBinding[];
      bookUnits?: { applicationGroups?: string[][]; headingTasks?: Record<string, string> };
      embeddedHoldStatus?: EmbeddedHoldRecord[];
    };
  };
  checkpoint?: { revision: number; phase: string; diagnostics: Array<{ code: string }> };
}

/** A picture of one pixel for a unit, with the label it is given, if any. It proves no figure. */
type StandIn = readonly [unitId: string, label?: string];

interface Given extends LessonWriters {
  admittedRequest?: NonNullable<Run['admission']>['request'];
  reviewUnit?: string;
  replaySource?: ReturnType<typeof sourceOf>;
  standIns?: readonly StandIn[];
}

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const plain = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : (content as { text?: string }[]).map((part) => part.text ?? '').join('');

let db: PGlite;
let pool: PGlitePool;
let storage: string;

beforeEach(async () => {
  vi.resetModules();
  storage = mkdtempSync(join(tmpdir(), 'math-planner-lessons-'));
  vi.stubEnv('DATABASE_URL', `postgres://tp-planner-lessons-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
  vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
  vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-32');
  vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3);
  db = new PGlite();
  await db.waitReady;
  pool = new PGlitePool(db);
});

const MOCKED = [
  '@/lib/ai/llm',
  '@/lib/ai/providers',
  '@/lib/server/resolve-model',
  '@/lib/server/classroom-generation',
  '@/lib/server/teaching-package/math-planner-projection',
  '@/lib/server/teaching-package/content-resource',
  '@/lib/server/teaching-package/normalized-content-resource',
  '@/lib/server/teaching-package/source-visual-compliance',
];

afterEach(async () => {
  await db.close();
  rmSync(storage, { recursive: true, force: true });
  for (const mocked of MOCKED) vi.doUnmock(mocked);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The lesson's normalized export, with the stand-in pictures it is given. */
function sourceOf(lesson: SavedLesson, standIns: readonly StandIn[]) {
  // Named as the export names its pictures: a board shows one by this id and its digest.
  const pictures = standIns.map(([unitId, figureLabel], index) => ({
    id: `src-${index + 1}`,
    mimeType: 'image/png',
    data: Buffer.from(PIXEL, 'base64'),
    sha256: createHash('sha256')
      .update(`stand-in ${index + 1}`)
      .digest('hex'),
    pageNumber: 1,
    width: 400,
    height: 300,
    sourceContentUnitIds: [unitId],
    ...(figureLabel ? { figureLabel } : {}),
  }));
  const src = `data:image/png;base64,${PIXEL}`;
  return {
    text: lesson.units
      .map(({ id, text }, order) =>
        [
          `[[CONTENT_UNIT id=${id} order=${order} role=INSTRUCTIONAL]]`,
          text,
          '[[/CONTENT_UNIT]]',
        ].join('\n'),
      )
      .join('\n'),
    images: [],
    normalizedImages: pictures,
    visionImages: pictures.map((picture) => ({ ...picture, src })),
    visionMapping: Object.fromEntries(pictures.map(({ id }) => [id, src])),
    measuredBytes: 100,
    measuredSha256: 'b'.repeat(64),
    manifest: {
      contentRevisionId: 'rev-1',
      contentUnits: lesson.units.map(({ id, title, subtype, text }, orderIndex) => ({
        id: String(id),
        orderIndex,
        role: 'INSTRUCTIONAL',
        ...(title ? { title } : {}),
        ...(subtype ? { subtype } : {}),
        normalizedText: text,
        blocks: [{ id: `block-${id}`, orderIndex: 0, text }],
      })),
      visuals: [],
    },
    blockCount: lesson.units.length,
    pages: [],
  };
}

/** One lesson, from its admission to the end of its run. */
async function runLesson(lesson: SavedLesson, given: Given = {}): Promise<Run> {
  // The stand-ins below belong to this run alone, also when a test runs two lessons.
  vi.resetModules();
  const run: Run = {
    requests: [],
    unanswered: [],
    status: '',
    code: null,
    error: null,
    snapshot: {},
  };
  const callLLM = async (params: { messages: { content: unknown }[] }, stage: string) => {
    const [system, user] = params.messages.map(({ content }) => plain(content)) as [string, string];
    run.requests.push({ stage, system, user });
    const usage = { inputTokens: 10, outputTokens: 10 };
    try {
      const text = JSON.stringify(lessonReply(stage, system, user, run.execution!, given));
      return { text, finishReason: 'stop', usage, totalUsage: usage };
    } catch (error) {
      run.unanswered.push(`${stage}: ${(error as Error).message}`);
      throw error;
    }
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
  vi.doMock('@/lib/server/classroom-generation', async (original) => {
    const real = await original<typeof import('@/lib/server/classroom-generation')>();
    return {
      ...real,
      generateClassroom: async (
        execution: GenerateClassroomInput,
        options: Parameters<typeof real.generateClassroom>[1],
      ) => {
        run.execution = execution;
        run.result = await real.generateClassroom(execution, options);
        return run.result;
      },
    };
  });
  vi.doMock('@/lib/server/teaching-package/math-planner-projection', async (original) => {
    const real =
      await original<typeof import('@/lib/server/teaching-package/math-planner-projection')>();
    return {
      ...real,
      projectMathPlannerInput: (input: Parameters<typeof real.projectMathPlannerInput>[0]) => {
        run.projection = real.projectMathPlannerInput(input);
        return run.projection;
      },
    };
  });
  const source = given.replaySource ?? sourceOf(lesson, given.standIns ?? []);
  if (given.reviewUnit) {
    const unit = source.manifest.contentUnits.find((u) => u.id === given.reviewUnit)!;
    Object.assign(unit.blocks[0]!, { page: 1, disposition: 'included' });
    Object.assign(source.manifest, {
      contentSource: { id: 'cs-1', checksumSha256: 'd'.repeat(64) },
      parseRunId: 'run-1',
      mathResolution: {
        version: 'math-layout-1',
        inputDigest: 'a'.repeat(64),
        contentRevisionId: 'rev-1',
        sourceSha256: 'd'.repeat(64),
        parseRunId: 'run-1',
        tasks: [
          {
            unitId: unit.id,
            blockId: unit.blocks[0]!.id,
            page: 1,
            kind: 'check',
            key: '1',
            status: 'review',
            visualIds: [],
          },
        ],
      },
    });
  }
  vi.doMock('@/lib/server/teaching-package/source-visual-compliance', async (original) => ({
    ...(await original<object>()),
    screenSourceImages: async (images: unknown[]) => ({ approved: images, withheld: [] }),
  }));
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
  await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);

  const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
  const { TEACHING_SKILLS_CONTRACT_V1 } =
    await import('@/lib/server/teaching-package/kafuo-request');
  const runner = await import('@/lib/server/teaching-package/generation-runner');
  const aggregate = {
    tenantId: 'tenant-lessons',
    learningItem: { type: 'lesson' as const, id: `li-${lesson.lesson}` },
  };
  const shared = {
    teachingModel,
    teachingFlow: lesson.flow,
    teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
    learningObjectives: lesson.objectives,
    bookStructure: lesson.book,
    teacherGuide: lesson.guide ?? undefined,
  };
  const request =
    given.admittedRequest ??
    ({
      ...aggregate,
      ...shared,
      resolvedTeachingMode: 'whiteboard',
      normalizedContentResource: { id: 'ncr-1', checksumSha256: 'b'.repeat(64) },
      generation: { requirement: 'req', teachingFlow: lesson.flow },
      actorRef: 'actor-1',
      requestId: `lessons-${randomUUID()}`,
      requestDigest: 'a'.repeat(64),
      contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
    } as never);
  const started = await startGenerationAttempt(pool as never, request);
  const { id } = started.attempt;
  const context = {
    aggregate,
    ...shared,
    requirement: 'req',
    language: 'ar-SA',
    lesson: { title: `درس ${lesson.lesson}`, unitTitle: 'الوحدة', curriculum: 'الرياضيات' },
    contentResource: {
      id: 'cs-1',
      url: 'https://r2.example.test/lesson.pdf?sig=abc',
      mimeType: 'application/pdf',
    },
    normalizedContentResource: {
      id: request.normalizedContentResource!.id,
      url: 'https://r2.example.test/n.zip?sig=secret',
      mimeType: 'application/zip',
      schemaVersion: 'kafuo.normalized-content.v1',
      contentSourceId: 'cs-1',
      contentRevisionId: 'rev-1',
      parseRunId: 'run-1',
      structureProfile: { id: 'p-1', versionId: 'pv-1' },
      fileSizeBytes: 100,
      checksumSha256: request.normalizedContentResource!.checksumSha256,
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
  } as never;
  run.admission = { id, request, context, source };
  await runner.runGenerationAttempt(id, started.execution, context);
  const { rows } = await db.query<{
    status: string;
    error_code: string | null;
    error: string | null;
    input_snapshot: Run['snapshot'];
  }>(
    'SELECT status, error_code, error, input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
    [id],
  );
  const { rows: paused } = await db.query<NonNullable<Run['checkpoint']>>(
    'SELECT revision, phase, diagnostics FROM teaching_package_generation_checkpoints WHERE attempt_id = $1',
    [id],
  );
  const { status, error_code: code, error, input_snapshot: snapshot } = rows[0]!;
  return Object.assign(run, { status, code, error, snapshot, checkpoint: paused[0] });
}

/** Writes what a run showed to the folder a scratch configuration names. Nowhere else. */
function keep(name: string, evidence: unknown) {
  const folder = process.env.MATH_PLANNER_EVIDENCE;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `${name.replaceAll(' ', '-')}.json`),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
}

const sceneOf = (run: Run, outlineId: string) =>
  run.result?.scenes.find((scene) => scene.outlineId === outlineId) as AppScene | undefined;
const questionsOf = (run: Run, outlineId: string) => {
  const content = sceneOf(run, outlineId)?.content;
  return content?.type === 'quiz' ? content.questions : null;
};
const deliveryOf = (run: Run, objectiveRef: string) =>
  run.snapshot.mathPlannerCounts!.delivered!.assessments.find(
    (entry) => entry.objectiveRef === objectiveRef,
  )!;

/** A plan that selects none of the pictures its units have. */
const withoutPictures: LessonWriters['plan'] = (input) => {
  const plan = v3PlanFor(input);
  expect(plan.outlines.some((outline) => outline.sourceFigureIds)).toBe(true);
  for (const outline of plan.outlines) delete outline.sourceFigureIds;
  return plan;
};

describe('an invented lesson, to its end', () => {
  const CHECK = '2) اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.';
  const SOLUTION = 'y = 4x + 6';
  /**
   * One objective with an unsolved application, one with nothing but its ideas and a check
   * printed inside its example, and one with nothing but a printed fact.
   */
  const invented = (): SavedLesson => {
    const units = lessonUnits()
      .filter(({ id }) => !['heading-3', 'check-2', 'check-3'].includes(id))
      .map((unit) =>
        unit.id === 'example-2'
          ? { ...unit, text: `${unit.text}\nتحقق من فهمك\n${CHECK}` }
          : unit.id === 'rule-3'
            ? {
                ...unit,
                // Both its sentences are on the measure of an angle, and so is its title.
                text: `قياس الزوايا\n${LONG_PASSAGE}\nيقع قياس الزاوية بين 0^\\circ و 180^\\circ دائمًا.`,
              }
            : unit,
      );
    const { objectives, input, flow, guide } = mathLesson({ units, guide: gradedPracticeGuide() });
    return { lesson: 'invented', units, objectives, book: input.book, flow, guide };
  };
  /** The example, then its check as printed, the learner's turn, and only then the solution. */
  const board = (episodeId: string, execution: GenerateClassroomInput) =>
    episodeId === 'u-example-2'
      ? boardReply(episodeId, [
          { id: 'teach', say: 'نبدأ بالمثال ونكتب المعادلة خطوة خطوة.' },
          { id: 'ask', say: 'والحين دوركم، حاولوا في هذا السؤال.', write: CHECK, stop: true },
          { id: 'solve', say: 'خلونا نتأكد من الحل مع بعض.', write: SOLUTION },
        ])
      : lessonBoard(episodeId, execution);

  it('keeps an unresolved source and its turn out of a recoverable draft', async () => {
    const written: string[] = [];
    const run = await runLesson(invented(), {
      reviewUnit: 'example-2',
      board: (id, execution) => {
        written.push(id);
        return board(id, execution);
      },
    });
    expect(run.unanswered).toEqual([]);
    expect(run.execution?.pendingMathSourceUnitIds).toContain('example-2');
    expect(written).not.toContain('u-example-2');
    expect(written.length).toBeGreaterThan(0);
    expect(run.result?.pendingWhiteboard).toContainEqual(
      expect.objectContaining({
        outlineId: 'u-example-2',
        reason: expect.stringContaining('WB_SOURCE_REVIEW'),
      }),
    );
    expect(run.status, run.error ?? '').toBe('awaiting_admin_correction');
    expect(run.checkpoint?.phase).toBe('scenes');
    const { id, request, context, source } = run.admission!;
    const revision = run.checkpoint!.revision;
    const { resumeGenerationAttempt } =
      await import('@/lib/server/teaching-package/generation-correction');
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    for (const dryRun of [true, false]) {
      await expect(
        resumeGenerationAttempt(pool as never, id, {
          tenantId: request.tenantId,
          learningItem: request.learningItem,
          actorRef: 'super-1',
          isSuperadmin: true,
          expectedRevision: revision,
          requestDigest: 'a'.repeat(64),
          dryRun,
        }),
      ).rejects.toMatchObject({ code: 'CORRECTION_INCOMPLETE' });
    }
    const replace = {
      ...request,
      requestId: 'replace-' + randomUUID(),
      sourceReplacement: { attemptId: id, revision },
      requestDigest: 'd'.repeat(64),
    };
    await expect(startGenerationAttempt(pool as never, replace, context)).rejects.toMatchObject({
      code: 'CORRECTION_INCOMPLETE',
    });
    const fixed = {
      ...replace,
      normalizedContentResource: {
        ...request.normalizedContentResource!,
        id: 'ncr-2',
        checksumSha256: 'c'.repeat(64),
      },
    };
    await expect(
      startGenerationAttempt(pool as never, {
        ...fixed,
        sourceReplacement: { attemptId: id, revision: revision + 1 },
      }),
    ).rejects.toMatchObject({ code: 'STALE_STATE' });
    const nextContext = {
      ...context,
      normalizedContentResource: {
        ...context.normalizedContentResource!,
        id: 'ncr-2',
        checksumSha256: 'c'.repeat(64),
      },
    };
    source.measuredSha256 = 'c'.repeat(64);
    const calls = run.requests.length;
    await expect(startGenerationAttempt(pool as never, fixed, nextContext)).rejects.toMatchObject({
      code: 'CORRECTION_INCOMPLETE',
    });
    expect(run.requests).toHaveLength(calls);
    expect(
      (
        await db.query(
          'SELECT state FROM teaching_package_generation_checkpoints WHERE attempt_id=$1',
          [id],
        )
      ).rows,
    ).toEqual([{ state: 'awaiting' }]);
    Object.assign(source, sourceOf(invented(), []), { measuredSha256: 'c'.repeat(64) });
    const child = await startGenerationAttempt(pool as never, fixed, nextContext);
    expect(child.attempt.inputSnapshot.sourceReplacement).toEqual(replace.sourceReplacement);
    expect(child.attempt.inputSnapshot.mathSourceReview).toBeUndefined();
    expect((await startGenerationAttempt(pool as never, fixed)).created).toBe(false);
    expect(
      (
        await db.query(
          'SELECT state, phase FROM teaching_package_generation_checkpoints WHERE attempt_id = $1',
          [id],
        )
      ).rows,
    ).toEqual([{ state: 'abandoned', phase: 'scenes' }]);
    const correctedSource = sourceOf(invented(), []);
    correctedSource.measuredSha256 = 'c'.repeat(64);
    const completed = await runLesson(invented(), {
      board,
      admittedRequest: fixed,
      replaySource: correctedSource,
    });
    expect(completed.admission?.id).toBe(child.attempt.id);
    expect(completed.status, completed.error ?? '').toBe('succeeded');
    expect(sceneOf(completed, 'u-example-2')).toBeDefined();
    expect(completed.snapshot.mathPlannerAssessment?.embeddedHoldStatus).toContainEqual(
      expect.objectContaining({ status: 'stopped' }),
    );
  }, 120_000);
  it('delivers every quiz whole: a book item, a printed fact and the one conceptual question', async () => {
    const run = await runLesson(invented(), { board });
    const episode = sceneOf(run, 'u-example-2')?.content;
    keep('invented', {
      ...evidenceIn(run, invented(), [
        'the lesson is invented',
        'every model reply is a stand-in, and both checking models approve everything',
      ]),
      quizzes: ['quiz-lo-1', 'quiz-lo-2', 'quiz-lo-3'].map((id) => [id, questionsOf(run, id)]),
      board: {
        steps: episode?.type === 'whiteboard-episode' ? episode.program.steps : null,
        actions: sceneOf(run, 'u-example-2')?.actions,
      },
    });
    expect(run.unanswered).toEqual([]);
    expect([run.status, run.code, run.checkpoint]).toEqual(['succeeded', null, undefined]);
    const offered = run.execution!.mathPlannerV3!.assessmentRecords;
    expect(offered.map(({ records }) => [...new Set(records.map(({ use }) => use))])).toEqual([
      ['application', 'recall'],
      ['conceptual_fallback'],
      ['printed_fact'],
    ]);
    // Written, checked by the server and kept: none was dropped, short or added to.
    expect(run.snapshot.mathPlannerCounts!.delivered!.assessments).toEqual(
      run.execution!.mathPlannerV3!.objectiveMap.map(({ ref }) =>
        expect.objectContaining({
          objectiveRef: ref,
          outlineId: `quiz-${ref}`,
          status: 'delivered',
          missing: [],
        }),
      ),
    );
    expect(run.result!.outlines.filter((outline) => outline.checkQuizDropped)).toEqual([]);
    expect(questionsOf(run, 'quiz-lo-1')).toEqual([
      expect.objectContaining({ question: expect.stringContaining('أوجد ميل المستقيم') }),
    ]);
    const [fact] = questionsOf(run, 'quiz-lo-3')!;
    expect(fact!.question).toContain('يقع قياس الزاوية بين');
    expect(fact!.options!.find(({ value }) => value === fact!.answer![0])!.label).toBe('0°');
    // The conceptual one names no item, so it has to be solved again without its key.
    const [concept] = questionsOf(run, 'quiz-lo-2')!;
    expect(concept!.question).toContain('صيغة الميل والمقطع');
    expect(
      run.requests.filter(({ system }) => system.includes('Blind mathematics solver')),
    ).toHaveLength(1);
    // The Scene keeps what the independent check read, so a later edit of a question shows.
    const { auditedQuestions } = sceneOf(run, 'quiz-lo-2')!;
    expect(wasAudited(concept, auditedQuestions)).toBe(true);
    expect(wasAudited({ ...concept, analysis: 'شرح آخر.' }, auditedQuestions)).toBe(false);
  }, 120_000);

  it('shows the printed check whole, stops for the learner, and only then shows its solution', async () => {
    const run = await runLesson(invented(), { board });
    const scene = sceneOf(run, 'u-example-2')!;
    // What is said before the stop is the example and the question, and nothing of the solution.
    expect(scene.actions).toEqual([
      expect.objectContaining({ type: 'speech', text: expect.stringContaining('حاولوا') }),
      expect.objectContaining({ type: 'pause', purpose: 'thinking', resume: 'learner' }),
      expect.objectContaining({ type: 'speech', text: 'خلونا نتأكد من الحل مع بعض.' }),
    ]);
    if (scene.content.type !== 'whiteboard-episode') throw new Error('no board');
    const { steps } = scene.content.program;
    // The board breaks a long line between words.
    const inkOf = (id: string) =>
      steps
        .find((step) => step.id === id)!
        .ops.map((op) => ('text' in op ? op.text : ''))
        .join(' ')
        .replace(/\s+/gu, ' ');
    expect(inkOf('ask')).toContain(CHECK);
    for (const before of ['teach', 'ask']) expect(inkOf(before)).not.toContain(SOLUTION);
    expect(inkOf('solve')).toContain(SOLUTION);
    expect(run.snapshot.mathPlannerAssessment!.embeddedHoldStatus).toContainEqual(
      expect.objectContaining({
        unitId: 'example-2',
        outlineId: 'u-example-2',
        status: 'stopped',
      }),
    );
  }, 120_000);

  it('restores a missing pause through the real action assembly without another board request', async () => {
    let requests = 0;
    const run = await runLesson(invented(), {
      board: (id, execution) => {
        if (id !== 'u-example-2') return lessonBoard(id, execution);
        requests++;
        return boardReply(id, [
          { id: 'ask', say: 'والحين دوركم، حاولوا في هذا السؤال.', write: CHECK },
          { id: 'solve', say: 'خلونا نتأكد من الحل مع بعض.', write: SOLUTION },
        ]);
      },
    });
    expect(requests).toBe(1);
    expect(run.status).toBe('succeeded');
    const scene = sceneOf(run, 'u-example-2')!;
    expect(scene.actions!.map((a) => a.type)).toEqual(['speech', 'pause', 'speech']);
    expect(scene.actions![1]).toMatchObject({ resume: 'learner', purpose: 'thinking' });
    expect(run.snapshot.mathPlannerAssessment!.embeddedHoldStatus).toContainEqual(
      expect.objectContaining({ unitId: 'example-2', status: 'stopped' }),
    );
  }, 120_000);

  it('does not count a stop that comes after the solution as the learner’s turn', async () => {
    const run = await runLesson(invented(), {
      board: (episodeId, execution) =>
        episodeId === 'u-example-2'
          ? boardReply(episodeId, [
              { id: 'solve', say: 'هذا حل السؤال من البداية.', write: `${CHECK}\n${SOLUTION}` },
              { id: 'ask', say: 'والحين فكروا فيه.', write: 'فكروا في السؤال', stop: true },
            ])
          : lessonBoard(episodeId, execution),
    });
    expect(run.snapshot.mathPlannerAssessment!.embeddedHoldStatus).toContainEqual(
      expect.objectContaining({ unitId: 'example-2', status: 'not_held' }),
    );
    // The lesson is not finished with it: a person has to put it right.
    expect(run.status).toBe('awaiting_admin_correction');
    expect(run.checkpoint!.diagnostics.map(({ code }) => code)).toContain(
      'EMBEDDED_CHECK_NOT_HELD',
    );
  }, 120_000);

  it('never delivers a quiz on another fact, although its key is that fact', async () => {
    const run = await runLesson(invented(), {
      board,
      bound: (entries) =>
        entries.map(({ tag, question }, index) => ({
          id: `q${index + 1}`,
          type: 'single',
          question: tag.startsWith('FACT') ? 'ما قياس الزاوية المستقيمة؟' : question,
          options: [
            tag.startsWith('FACT') ? '180°' : entries[index]!.answer,
            'خيار أول',
            'خيار ثان',
            'خيار ثالث',
          ],
          answer: ['A'],
          analysis: 'من نص الكتاب.',
          reference: tag,
        })),
    });
    expect(questionsOf(run, 'quiz-lo-3')).toBeNull();
    expect(deliveryOf(run, 'lo-3')).toMatchObject({ status: 'dropped', delivered: 0 });
    expect(deliveryOf(run, 'lo-1')).toMatchObject({ status: 'delivered' });
  }, 120_000);

  it.each<[string, Given]>([
    [
      'the independent solution chooses another option',
      { solver: { choice: 2, reason: 'the rule', unique: true, grounded: true } },
    ],
    [
      'it asks about nothing the lesson teaches',
      {
        conceptual: (passages) =>
          conceptFrom(passages).map((question) => ({
            ...question,
            question: 'ما عاصمة فرنسا؟',
            options: ['باريس', 'روما', 'مدريد', 'لندن'],
          })),
      },
    ],
  ])(
    'never counts the conceptual question as delivered when %s',
    async (_name, given) => {
      const run = await runLesson(invented(), { board, ...given });
      expect(deliveryOf(run, 'lo-2').status).not.toBe('delivered');
      expect(deliveryOf(run, 'lo-3').status).toBe('delivered');
    },
    120_000,
  );

  describe('a printed check that cannot be read without its picture', () => {
    /** The same lesson, whose first check has its own picture and a plan that forgets it. */
    const pictured = (given: Given) => {
      const lesson = invented();
      return runLesson(
        {
          ...lesson,
          units: lesson.units.map((unit) =>
            unit.id === 'check-1'
              ? { ...unit, text: 'تحقق من فهمك\n1) أوجد ميل المستقيم الموضح في الشكل المجاور.' }
              : unit,
          ),
        },
        { standIns: [['check-1', 'تحقق من فهمك']], plan: withoutPictures, ...given },
      );
    };
    const picturesOn = (run: Run) =>
      JSON.stringify(sceneOf(run, 'u-check-1')?.content).match(/\/src_1_[0-9a-f]{8}\./gu) ?? [];

    it('is shown with it, although the plan selected none', async () => {
      const run = await pictured({
        board: (episodeId, execution, show) =>
          episodeId === 'u-example-2'
            ? board(episodeId, execution)
            : lessonBoard(episodeId, execution, show),
      });
      expect(run.unanswered).toEqual([]);
      expect([run.status, run.checkpoint]).toEqual(['succeeded', undefined]);
      expect(run.execution!.mathPlannerV3!.requiredFigureIds).toEqual(['src-1']);
      expect(picturesOn(run)).toHaveLength(1);
      // In front of the learner before the turn, and in no other episode.
      const scene = sceneOf(run, 'u-check-1')!;
      if (scene.content.type !== 'whiteboard-episode') throw new Error('no board');
      expect(JSON.stringify(scene.content.program.steps[0]!.ops)).toContain('/src_1_');
      expect(scene.actions!.map(({ type }) => type)).toEqual(['speech', 'pause', 'speech']);
      expect(
        run
          .result!.scenes.filter(({ content }) => JSON.stringify(content).includes('/src_1_'))
          .map(({ outlineId }) => outlineId),
      ).toEqual(['u-check-1']);
    }, 120_000);

    it('stops the lesson for a person when its board leaves the picture out', async () => {
      const run = await pictured({ board });
      expect(picturesOn(run)).toEqual([]);
      expect(run.status).toBe('awaiting_admin_correction');
      expect(run.checkpoint!.diagnostics.map(({ code }) => code)).toEqual([
        'EMBEDDED_CHECK_NOT_HELD',
      ]);
    }, 120_000);
  });

  describe('a page whose answers are values in brackets («8) f(9)»)', () => {
    const ASKED = 'إذا كانت f(x) = 3x + 2، فأوجد كلًا مما يأتي:';
    /** The lesson with this page of exercises, each value the book asks for. */
    const functions = (values: readonly number[], pictured?: number): SavedLesson => {
      const page = [
        'المثال 1',
        ASKED,
        ...values.map(
          (value, index) =>
            `${index + 1}) f(${value})${index + 1 === pictured ? ' من الشكل المجاور' : ''}`,
        ),
      ].join('\n');
      const units = lessonUnits()
        .filter(({ id }) => !['heading-3', 'check-2', 'check-3', 'practice-2'].includes(id))
        .map((unit) => (unit.id === 'practice-1' ? { ...unit, text: page } : unit));
      const saved = mathLesson({ units });
      const guide = {
        ...saved.guide!,
        items: [
          ...saved.guide!.items.filter(({ contentUnitId }) => contentUnitId === 'check-1'),
          // The guide has no answer to «f(0)», so no quiz can ask it.
          ...values.flatMap((value, index) =>
            value === 0
              ? []
              : [
                  {
                    contentUnitId: 'practice-1',
                    label: String(index + 1),
                    status: 'approved' as const,
                    answer: { type: 'number' as const, value: 3 * value + 2 },
                  },
                ],
          ),
        ],
      };
      const { objectives, input, flow } = mathLesson({ units, guide });
      return { lesson: 'functions', units, objectives, book: input.book, flow, guide };
    };
    /** Every value a text asks for after the page's own instruction. */
    const askedIn = (text: string) =>
      text.replaceAll(ASKED, '').match(/f(?:\(\d+\))?(?![\p{L}(])/gu) ?? [];

    it('asks each of them whole: the attempt, the solution and the quiz', async () => {
      const values = [2, 4, 5, 6, 7, 10, 0, 9];
      const run = await runLesson(functions(values), {});
      expect(run.unanswered).toEqual([]);
      const groups = run.execution!.mathPlannerV3!.exerciseGroups;
      const solved = groups.flatMap(({ items }) => items.map(({ question }) => question!));
      expect(solved.length).toBeGreaterThan(0);
      for (const group of groups) {
        const wanted = group.items.map(({ question }) => `f(${values[question! - 1]})`);
        const id = `group-${group.order}`;
        const outline = (key: string) => run.result!.outlines.find((one) => one.id === key)!;
        // The attempt's plan, its request and its saved questions.
        expect(outline(`${id}-attempt`).keyPoints!.flatMap(askedIn), id).toEqual(wanted);
        const questions = questionsOf(run, `${id}-attempt`)!;
        expect(
          questions.flatMap(({ question }) => askedIn(question)),
          id,
        ).toEqual(wanted);
        // Each keyed on its own approved answer.
        expect(
          questions.map(
            ({ options, answer }) => options!.find(({ value }) => value === answer![0])!.label,
          ),
          id,
        ).toEqual(group.items.map(({ question }) => String(3 * values[question! - 1]! + 2)));
        // The board that solves them is told each one, and given the page as printed.
        const board = run.requests.find(({ system }) => episodeIn(system) === id)!;
        for (const asked of wanted)
          for (const part of [board.system, board.user]) expect(part, id).toContain(asked);
      }
      // The quiz is asked for the item whole. Whether a question on it is then accepted is
      // for the identity rule, which its own tests hold.
      const references = run.requests.flatMap(({ system, user }) =>
        quizRequestKind(system, user) === 'bound' ? referencesIn(user) : [],
      );
      expect(references.map(({ question, answer }) => [askedIn(question), answer])).toContainEqual([
        ['f(9)'],
        '29',
      ]);
      // No request and nothing saved holds a cut value or a private sign.
      const everything = JSON.stringify([run.requests, run.result, run.snapshot]);
      expect(everything).not.toMatch(/[\uE000-\uF8FF]|\\ue[0-9a-f]{3}/u);
      expect([run.status, run.checkpoint]).toEqual(['succeeded', undefined]);
    }, 120_000);

    it('counts no exercise the page does not print', async () => {
      const run = await runLesson(functions([1, 5, 4]), {});
      const items = run.execution!.mathPlannerV3!.exerciseGroups.flatMap((group) => group.items);
      expect(items.map(({ question }) => question)).toEqual([1, 2, 3]);
    }, 120_000);
  });

  it('quarantines an unverified check even without layout evidence', async () => {
    const lesson = invented();
    const first = await runLesson(lesson, { board });
    expect(first.execution).toBeDefined();
    // The same lesson, whose printed check now needs a picture nobody attached.
    const refused = await runLesson({
      ...lesson,
      lesson: 'refused',
      units: lesson.units.map((unit) =>
        unit.id === 'example-2'
          ? { ...unit, text: unit.text.replace(CHECK, '2) أوجد ميل المستقيم في الشكل المجاور.') }
          : unit,
      ),
    });
    expect(refused.status, refused.error ?? '').toBe('awaiting_admin_correction');
    expect(refused.execution?.pendingMathSourceUnitIds).toContain('example-2');
    expect(sceneOf(refused, 'u-example-2')).toBeUndefined();
    expect(first.requests.length).toBeGreaterThan(0);
  }, 120_000);
});

// ── The saved textbook lessons ───────────────────────────────────────────────────────

const LESSONS =
  process.env.MATH_PLANNER_LESSONS ??
  'docs/frds/whiteboard-math-lesson-planner-v3/evidence/lessons.json';
const present = existsSync(LESSONS);
const saved: SavedLesson[] = present ? JSON.parse(readFileSync(LESSONS, 'utf8')) : [];

const CHECK_LABEL = 'تحقق من فهمك';
const exercise = (unitId: string, ...numbers: number[]): StandIn[] =>
  numbers.map((number) => [unitId, `تمرين ${number}`]);
/**
 * For each task that needs a picture, one stand-in labelled as that task's. The label is
 * written here, from the list of tasks the lesson was refused for: it stands in for what the
 * real picture has to say of itself, and proves nothing about it.
 */
const LABELLED: Record<string, StandIn[]> = {
  '195': [
    // Its two graphs are of a task whose own number the page lost: 35 is the only one it prints.
    ...exercise('5522', 35, 35),
    ...exercise('5525', 39),
  ],
  '212': [
    ['6344', 'مثال 1'],
    ['6344', CHECK_LABEL],
    ['6346', 'مثال 2'],
    ['6347', CHECK_LABEL],
    ['6351', 'مثال 3'],
    ['6353', CHECK_LABEL],
    ['6356', 'مثال 4'],
    ...exercise('6361', 1, 2),
    ...exercise('6362', 3),
    ...exercise('6363', 5),
    ...exercise('6364', 6, 7, 8),
    ...exercise('6365', 10, 11, 12),
  ],
  '214': [['6845', 'مثال 6']],
  '224': [
    // Its two items are printed on pictures only.
    ['6682', `${CHECK_LABEL} 1A`],
    ['6682', `${CHECK_LABEL} 1B`],
    ['6685', CHECK_LABEL],
    ['6690', CHECK_LABEL],
    ...exercise('6697', 3, 3, 4, 4),
  ],
  '225': [
    ['6716', 'مثال 1'],
    ['6717', CHECK_LABEL],
    ['6726', 'مثال 4'],
    ['6727', CHECK_LABEL],
    ...exercise('6733', 8, 9, 10),
    ...exercise('6735', 16, 17, 18),
  ],
};
/**
 * What becomes of each objective's quiz once the lesson has its pictures. A lost quiz does not
 * stop a lesson, so this table is what says that one was lost. `unproved` is delivered as well,
 * on the word of the independent check alone, which here approves everything: no lesson has one.
 */
const QUIZZES: Record<string, Record<string, 'proved' | 'unproved' | 'dropped'>> = {
  '195': { '220': 'proved', '221': 'proved' },
  '212': { '241': 'proved', '242': 'proved', '243': 'proved' },
  '214': { '244': 'proved', '245': 'proved' },
  '224': { '267': 'proved', '268': 'proved' },
  '225': { '269': 'proved' },
};
/** How many tasks each lesson assigns that need a picture. As saved, none of them has one. */
const PICTURED_TASKS: Record<string, number> = {
  '195': 2,
  '212': 17,
  '214': 1,
  '224': 5,
  '225': 10,
};
/** Each lesson as it was saved, which is without its pictures, and with the stand-ins. */
interface Case {
  name: string;
  lesson: string;
  standIns: StandIn[];
  /** Must quarantine the unresolved tasks and retain independent work. */
  refused?: true;
  /** The only tasks it is refused for, and why. */
  unproven?: { unitId: string; reason: string }[];
  /** The plan selects no picture for any episode. */
  blindPlan?: true;
}
const CASES: Case[] = [
  ...Object.entries(LABELLED).flatMap(([lesson, standIns]) => [
    { name: `${lesson} as saved`, lesson, standIns: [], refused: true as const },
    { name: `${lesson} with labelled stand-in pictures`, lesson, standIns },
  ]),
  {
    name: '195 with one picture for its task on two graphs',
    lesson: '195',
    standIns: [...exercise('5522', 35), ...exercise('5525', 39)],
    refused: true,
    unproven: [{ unitId: '5522', reason: 'figure_unverified' }],
  },
  {
    name: '224 with only one figure per question under the preceding pair instruction',
    lesson: '224',
    standIns: [...LABELLED['224']!.slice(0, 3), ...exercise('6697', 3, 4)],
    refused: true,
  },
  {
    name: '195 with pictures labelled as different tasks after the missing number',
    lesson: '195',
    standIns: [...exercise('5522', 36, 37), ...exercise('5525', 39)],
    refused: true,
    unproven: [{ unitId: '5522', reason: 'figure_unverified' }],
  },
  // As many pictures as tasks, and nothing that says whose each one is.
  {
    name: '212 with unlabelled stand-in pictures',
    lesson: '212',
    standIns: LABELLED['212']!.map(([unitId]) => [unitId]),
    refused: true,
  },
  {
    name: '225 with labelled stand-in pictures its plan does not select',
    lesson: '225',
    standIns: LABELLED['225']!,
    blindPlan: true,
  },
];

/** What of the real lesson is replaced here. None of it is proof of a figure or of eligibility. */
const substitutionsOf = (lesson: SavedLesson, standIns: readonly StandIn[]) => [
  'every model reply is a stand-in, and both checking models approve everything',
  'the source is rebuilt from the saved unit texts: one block a unit, no section or image blocks',
  ...(lesson.teachingModel?.version !== teachingModel.version
    ? [
        `the saved attempt is of ${lesson.teachingModel?.version}: it runs here on the test Flow of ${teachingModel.version}`,
      ]
    : []),
  standIns.length > 0
    ? `pictures of one pixel, ${standIns[0]![1] ? 'each with a label written for this test' : 'with no label and no caption'}, stand in for the figures of units ${standIns.map(([unitId], index) => `${unitId} (src-${index + 1})`).join(', ')}`
    : 'the saved export carries no picture, so no figure of the lesson is attached',
];

/** What a run shows of its lesson, as ids, labels and counts. */
function evidenceIn(run: Run, lesson: SavedLesson, substitutions: string[]) {
  const { projection, snapshot, result } = run;
  // The data as this run projected it, also when the lesson was then refused and handed nothing.
  const input = projection?.input;
  const elementOf = new Map(input?.unitMap.map((unit) => [unit.id, unit.element]));
  const identities = new Map(
    projection?.pools.objectives.flatMap(({ records }) =>
      records.map((record) => [record.ref, record.identity] as const),
    ),
  );
  const units = (find: (unit: NonNullable<typeof input>['unitMap'][number]) => boolean) =>
    input?.unitMap.filter(find).map(({ id }) => id) ?? [];
  return {
    lesson: lesson.lesson,
    substitutions,
    status: run.status,
    code: run.code,
    error: run.error,
    checkpoint: run.checkpoint && {
      phase: run.checkpoint.phase,
      codes: run.checkpoint.diagnostics.map(({ code }) => code),
    },
    requests: Object.fromEntries(
      [...new Set(run.requests.map(({ stage }) => stage))].map((stage) => [
        stage,
        run.requests.filter((request) => request.stage === stage).length,
      ]),
    ),
    // Refused by the runner, which then hands nothing on, or by the planning request itself.
    refusedBy: !run.execution ? 'runner' : run.requests.length === 0 ? 'planning request' : null,
    handedInput: run.execution?.mathPlannerV3 !== undefined,
    projected: input
      ? {
          unboundHoldUnitIds: projection!.unboundHoldUnitIds,
          ownership: input.objectiveMap.map((objective) => ({
            objectiveRef: objective.ref,
            parts: objective.parts,
            positions: [objective.teachingPosition, objective.assessmentPosition],
            unitIds: units((unit) => unit.objectiveRef === objective.ref),
          })),
          unowned: units((unit) => unit.objectiveRef === undefined),
          examples: input.unitMap
            .filter((unit) => unit.element === 'worked_example')
            .map(({ id, part, assignedRole, marginReferences }) => ({
              id,
              part,
              assignedRole,
              marginReferences,
            })),
          checks: input.unitMap
            .filter((unit) => unit.element === 'try_it' || unit.embeddedChecks?.length)
            .map((unit) => ({
              id: unit.id,
              part: unit.part,
              participation: unit.participation,
              items: unit.items,
              headingOf: unit.headingOf,
              headings: unit.headings,
              embedded: unit.embeddedChecks?.length ?? 0,
            })),
          applications: {
            unitIds: units((unit) => unit.element === 'exercise'),
            typedAsExamples: projection!.applicationUnitIds,
            groups: projection!.applicationGroups,
          },
          headingTasks: projection!.headingTasks,
          exerciseGroups: input.exerciseGroups.map((group) => ({
            order: group.order,
            citedUnitIds: group.citedUnitIds,
            items: group.items.map(({ label, unitId, question }) => ({ label, unitId, question })),
          })),
          tailOrder: input.tailOrder,
          requiredPassageIds: input.requiredPassageIds,
          requiredFigureIds: input.requiredFigureIds,
          unprovenFigureTasks: input.unprovenFigureTasks ?? [],
          offered: input.assessmentRecords.map(({ objectiveRef, records }) => ({
            objectiveRef,
            records: records.map((record) => ({
              ref: record.ref,
              priority: record.priority,
              use: record.use,
              unitIds: record.unitIds ?? [record.unitId],
              identity: identities.get(record.ref),
              element: elementOf.get(record.unitId),
              required: record.required ?? false,
            })),
          })),
          withheld: projection!.pools.withheld,
          mandatoryFacts: input.assessmentRecords.flatMap(({ objectiveRef, records }) =>
            records
              .filter(({ required }) => required)
              .map(({ ref, unitId }) => ({ objectiveRef, ref, unitId })),
          ),
        }
      : null,
    planned: snapshot.mathPlannerAssessment
      ? {
          chosen: snapshot.mathPlannerAssessment.bindings.map((binding) => ({
            outlineId: binding.outlineId,
            objectiveRef: binding.objectiveRef,
            addedRequired: binding.addedRequired ?? 0,
            items: binding.items.map(({ ref, priority, use, unitIds, identity, figureIds }) => ({
              ref,
              priority,
              use,
              unitIds,
              identity,
              figureIds: figureIds ?? [],
            })),
          })),
          embeddedHolds: (snapshot.mathPlannerAssessment.embeddedHoldStatus ?? []).map((record) => {
            const scene = record.outlineId ? sceneOf(run, record.outlineId) : undefined;
            if (!scene || !record.unproved) return record;
            const steps = boardSteps(scene);
            const stops = stopsOf(steps, (scene.actions ?? []) as unknown as HeldAction[]);
            const firstAfterWriting = stops.find((stop) => stop.after >= 0);
            const after = firstAfterWriting?.after;
            const plainText = (text: string) => visible(text).replace(/\s+/gu, '');
            const printed =
              run.projection?.embeddedHolds.find((h) => h.taskId === record.taskId)?.text ?? '';
            const ink =
              after === undefined
                ? ''
                : boardAfter(steps, after)
                    .map((o) => o.ink)
                    .join(' ');
            const board = plainText(ink);
            const words = plainText(printed);
            return {
              ...record,
              pauseCount: stops.length,
              after,
              exact: !!words && board === words,
              includesCheck: !!words && board.includes(words),
              printedLength: words.length,
              boardLength: board.length,
              genericReply:
                after !== undefined &&
                steps.slice(after + 1).some((s) => s.ink.join(' ').includes('نرجع لقاعدة الدرس')),
              positions: stops.map((stop) => stop.after),
              marker: firstAfterWriting?.action.type,
              sameNumbers:
                (board.match(/\d+/gu) ?? []).join(',') === (words.match(/\d+/gu) ?? []).join(','),
            };
          }),
          counts: snapshot.mathPlannerCounts,
          scenes: result?.scenes.map(({ outlineId, type, content, generationIssues }) => ({
            outlineId,
            type,
            pictures: JSON.stringify(content).match(/\/src_\d+(?=_[0-9a-f]{8}\.)/gu) ?? [],
            issues: generationIssues?.map(({ code }) => code) ?? [],
          })),
        }
      : null,
  };
}

describe('the saved textbook lessons', () => {
  it.skipIf(present)(`are skipped: ${LESSONS} is not here, and its text is not committed`, () => {
    expect(saved).toEqual([]);
  });

  it.runIf(present).each(CASES.map((entry) => [entry.name, entry] as const))(
    'lesson %s shows what it owes and what it was offered',
    async (name, { lesson: number, standIns, refused, unproven, blindPlan }) => {
      const found = saved.find(({ lesson }) => String(lesson) === number)!;
      const substitutions = [
        ...substitutionsOf(found, standIns),
        ...(blindPlan ? ['the plan selects no picture for any episode'] : []),
      ];
      const lesson =
        found.teachingModel?.version === teachingModel.version
          ? found
          : { ...found, flow: v3Flow(found.objectives.length) };
      // The one check of these lessons that is printed inside an example is solved with what it
      // prints itself: the angle it asks for, and the two measures it gives.
      const check = lesson.units
        .find(({ id }) => String(id) === '6344')
        ?.text.split(CHECK_LABEL)[1];
      const asked = /فأوجد\s+(m\\angle \d+)/u.exec(check ?? '')?.[1];
      const given = [...(check ?? '').matchAll(/= (\d+)\^/gu)].map(([, value]) => value);
      const board: LessonWriters['board'] = (episodeId, execution, show) =>
        lessonBoard(
          episodeId,
          execution,
          show,
          episodeId === 'u-6344' ? `${asked} = ${given.join(' - ')}` : undefined,
        );
      const run = await runLesson(lesson, {
        standIns,
        board,
        ...(blindPlan ? { plan: withoutPictures } : {}),
      });
      keep(name, evidenceIn(run, lesson, substitutions));
      // A checkpoint can contain every requested scene and still be a stalled run.
      if (!refused && !blindPlan)
        expect([run.status, run.checkpoint]).toEqual(['succeeded', undefined]);
      expect(run.unanswered).toEqual([]);
      if (number === '225' && standIns && !refused && !blindPlan) {
        const ramp = questionsOf(run, 'group-2-attempt')?.find((q) =>
          q.question.includes('منحدرات'),
        );
        expect(ramp?.question).toContain('XZ');
        expect(ramp?.question).toContain('YZ');
        expect(ramp?.question).not.toContain('A diagram of');
      }
      if (blindPlan) {
        // Every picture its work needs is on a board all the same.
        const shown = JSON.stringify(run.result!.scenes);
        for (const id of run.execution!.mathPlannerV3!.requiredFigureIds)
          expect(shown).toContain(`/${id.replace('-', '_')}_`);
      }
      if (refused) {
        expect(run.status, run.error ?? '').toBe('awaiting_admin_correction');
        expect(run.execution?.pendingMathSourceUnitIds?.length).toBeGreaterThan(0);
        expect(run.result?.scenes.length).toBeGreaterThan(0);
        expect(
          run.result?.pendingWhiteboard?.some((row) => row.reason.includes('WB_SOURCE_REVIEW')),
        ).toBe(true);
        for (const id of run.execution!.pendingMathSourceUnitIds!)
          expect(sceneOf(run, 'u-' + id)).toBeUndefined();
      }
      if (standIns.length === 0)
        expect(run.projection!.input.unprovenFigureTasks).toHaveLength(PICTURED_TASKS[number]!);
      if (unproven) expect(run.projection!.input.unprovenFigureTasks).toEqual(unproven);
      if (refused) return;
      const input = run.execution?.mathPlannerV3;
      if (run.code === 'MATH_PLANNER_INELIGIBLE') {
        // Refused before any work: nothing was handed on, asked or bound, and it says why.
        expect(input).toBeUndefined();
        expect(run.requests).toEqual([]);
        expect(run.snapshot.mathPlannerAssessment).toBeUndefined();
        expect(run.error).toMatch(/\(.+\)/);
        return;
      }
      const own = new Set(lesson.units.map(({ id }) => String(id)));
      // Everything it was given is this lesson's own.
      expect(input!.objectiveMap.map(({ ref }) => ref)).toEqual(
        lesson.objectives.map(({ objectiveRef }) => String(objectiveRef)),
      );
      expect(input!.unitMap.map(({ id }) => id).filter((id) => !own.has(id))).toEqual([]);
      expect(input!.requiredPassageIds.filter((id) => !own.has(id))).toEqual([]);
      const parts = new Map(input!.objectiveMap.map(({ ref, parts }) => [ref, parts]));
      for (const { objectiveRef, records } of input!.assessmentRecords)
        for (const { ref, part } of records)
          if (part !== undefined) expect(parts.get(objectiveRef), ref).toContain(part);
      // No question an exercise group solves is offered as an unsolved application.
      const solved = new Set(
        input!.exerciseGroups.flatMap(({ items }) =>
          items.map(({ unitId, question }) => `${unitId}/${question}`),
        ),
      );
      const applications = run.projection!.pools.objectives.flatMap(({ records }) =>
        records.flatMap(({ priority, printed, unitIds }) =>
          priority === 1 ? [`${unitIds[0]}/${printed?.question}`] : [],
        ),
      );
      expect(applications.filter((question) => solved.has(question))).toEqual([]);

      if (run.code === 'MATH_PLANNER_INPUT_INVALID') {
        // Its data was read, and the request refused to be made of it: no model was asked.
        expect(input!.unprovenFigureTasks).not.toEqual([]);
        expect(run.requests).toEqual([]);
        expect(run.snapshot.mathPlannerAssessment).toBeUndefined();
        return;
      }
      expect(input!.unprovenFigureTasks ?? []).toEqual([]);
      // Every passage it owes is in the one planning request.
      const plannings = run.requests.filter(({ user }) =>
        user.includes('# Mathematics lesson request'),
      );
      expect(plannings).toHaveLength(1);
      for (const id of input!.requiredPassageIds)
        expect(plannings[0]!.user).toMatch(new RegExp(`\\[\\[CONTENT_UNIT id="?${id}"?[ \\]]`));
      const { bindings } = run.snapshot.mathPlannerAssessment!;
      for (const { objectiveRef, records } of input!.assessmentRecords) {
        const chosen = bindings.find((binding) => binding.objectiveRef === objectiveRef)!;
        const refs = chosen.items.map(({ ref }) => ref);
        const offered = records.map(({ ref }) => ref);
        expect(refs.filter((ref) => !offered.includes(ref))).toEqual([]);
        // Each mandatory fact is in the quiz, whatever else it holds.
        const mandatory = records.filter(({ required }) => required).map(({ ref }) => ref);
        expect(refs).toEqual(expect.arrayContaining(mandatory));
      }
      expect(run.snapshot.mathPlannerCounts).toMatchObject({
        repeatedIds: [],
        duplicateIds: [],
        missingAssessments: [],
      });
      // Each delivered quiz is on the Stage with every question it was bound to.
      const { assessments } = run.snapshot.mathPlannerCounts!.delivered!;
      const became = assessments.map(({ objectiveRef, status, unproved }) => [
        objectiveRef,
        status === 'delivered' ? (unproved ? 'unproved' : 'proved') : status,
      ]);
      expect(Object.fromEntries(became)).toEqual(QUIZZES[number]);
      for (const { objectiveRef, items } of bindings)
        expect(questionsOf(run, `quiz-${objectiveRef}`)?.length ?? 0, objectiveRef).toBe(
          QUIZZES[number]![objectiveRef] === 'dropped' ? 0 : items.length,
        );
    },
    240_000,
  );
});

// Offline only. The source snapshot and the historical request use different unit ids.
// Verify the real archive first, then project the reference tasks onto the saved request.
const replayDir = process.env.KAFUO_MATH_LOCAL_REPLAY_DIR;
it.skipIf(!replayDir || !present)(
  'replays the reviewed geometry archive against lesson 212',
  async () => {
    const dir = replayDir!;
    const bytes = readFileSync(join(dir, 'actual.zip'));
    const lineage = JSON.parse(readFileSync(join(dir, 'lineage.json'), 'utf8'));
    const { reference } = JSON.parse(readFileSync(join(dir, 'replay.json'), 'utf8')) as {
      reference: {
        kind: string;
        key: string;
        unitId: string;
        requiresReview: boolean;
        referenceId: number | null;
      }[];
    };
    const { acquireNormalizedContentResource } = await vi.importActual<
      typeof import('@/lib/server/teaching-package/normalized-content-resource')
    >('@/lib/server/teaching-package/normalized-content-resource');
    const { readMathResolution } =
      await import('@/lib/server/teaching-package/math-source-resolution');
    const { toVisionPdfImages } = await import('@/lib/server/teaching-package/source-images');
    const actual = await acquireNormalizedContentResource(
      {
        ...lineage,
        url: 'https://r2.example.test/n.zip?sig=secret',
        mimeType: 'application/zip',
        schemaVersion: 'kafuo.normalized-content.v1',
      },
      { type: 'lesson', id: '313' },
      {
        secureFetch: (async () =>
          new Response(new Uint8Array(bytes), {
            status: 200,
            headers: { 'content-type': 'application/zip', 'content-length': String(bytes.length) },
          })) as never,
        dispatcher: {} as never,
      },
    );
    const { manifest, normalizedImages } = actual;
    const layout = readMathResolution(manifest, normalizedImages);
    expect(layout).toBeDefined();
    const found = saved.find((l) => String(l.lesson) === '212')!;
    const lesson = { ...found, flow: v3Flow(found.objectives.length) };
    const local = sourceOf(lesson, []);
    expect(reference).toHaveLength(17);
    const rows = reference.map(({ unitId, kind, key, requiresReview, referenceId }, i) => {
      const task = layout!.tasks.find(
        (t) => t.unitId === unitId && t.kind === kind && t.key === key,
      )!;
      expect(task.status).toBe('linked');
      expect(task.figureIds).toHaveLength(1);
      const at = normalizedImages.findIndex((im) => im.id === task.figureIds[0]);
      const image = normalizedImages[at]!;
      const v = manifest.visuals[at]!;
      expect(!!image.recoveredMathCrop).toBe(requiresReview);
      if (!requiresReview) expect(Number(v.candidateId)).toBe(referenceId);
      const [target] = LABELLED['212']![i]!;
      const block = local.manifest.contentUnits.find((u) => u.id === target)!.blocks[0]!;
      Object.assign(block, { page: v.pageNumber, disposition: 'included' });
      return {
        image: {
          ...image,
          id: 'src-' + (i + 1),
          sourceContentUnitIds: [target],
          sourceBlockIds: [block.id],
        },
        visual: { ...v, contentUnitIds: [target], sourceBlockId: block.id, blockIds: [block.id] },
        row: {
          unitId: target,
          blockId: block.id,
          page: v.pageNumber,
          kind,
          key,
          status: 'linked',
          visualIds: [v.id],
          ...(requiresReview ? { crop: { sha256: image.sha256 } } : {}),
        },
      };
    });
    const selected = rows.map((r) => r.image);
    const { MemoryVerdictStore, screenVisualWithDefaults, resolveMoeBrandProfile } =
      await import('@/lib/server/visual-compliance');
    const { screenSourceImages } = await vi.importActual<
      typeof import('@/lib/server/teaching-package/source-visual-compliance')
    >('@/lib/server/teaching-package/source-visual-compliance');
    const store = new MemoryVerdictStore();
    const offline = (pictures: typeof selected) =>
      screenSourceImages(pictures, (bytes, options) =>
        screenVisualWithDefaults(bytes, options, { store, vision: undefined }),
      );
    const crops = selected.filter((i) => i.recoveredMathCrop);
    expect(crops).toHaveLength(3);
    expect((await offline(crops)).approved).toHaveLength(0);
    for (const image of selected)
      await store.put({
        checksum: image.sha256,
        profileId: resolveMoeBrandProfile().id,
        method: 'operator',
        confirmedBy: 'local-test-only',
        reasons: [],
        screenedAt: Date.now(),
        verdict: 'approved',
      });
    const screened = await offline(selected);
    expect(screened.withheld).toHaveLength(0);
    const visionImages = toVisionPdfImages(screened.approved);
    Object.assign(local, {
      normalizedImages: screened.approved,
      visionImages,
      images: visionImages.map((i) => i.src),
      visionMapping: Object.fromEntries(visionImages.map((i) => [i.id, i.src])),
    });
    Object.assign(local.manifest, {
      contentSource: manifest.contentSource,
      parseRunId: 'run-1',
      visuals: rows.map((r) => r.visual),
      mathResolution: {
        ...(manifest.mathResolution as object),
        contentRevisionId: 'rev-1',
        parseRunId: 'run-1',
        tasks: rows.map((r) => r.row),
      },
    });
    expect(readMathResolution(local.manifest as never, selected)?.tasks).toHaveLength(17);
    const solutions: Record<string, string> = {
      'u-6344': String.raw`بجمع الزوايا وقياس القائمة، m\angle 3 = 131 - 23 - 90 = 18^\circ`,
      'u-6347': String.raw`لأنهما متكاملتان، 5x + 12 + 3x + 32 = 180، إذن x = 17، وبالتعويض m\angle 6 = 83^\circ و m\angle 7 = 97^\circ`,
      'u-6353': String.raw`بطرح قياس الزاوية المشتركة من القائمتين، m\angle ABD = 90^\circ - m\angle DBE = m\angle EBC، إذن \angle ABD \cong \angle EBC`,
      'u-6358': String.raw`بالتقابل بالرأس 6x + 2 = 8x - 14، إذن x = 8، وبالتعويض m\angle 3 = m\angle 4 = 50^\circ`,
    };
    // Simulate a compact Planner reply. No cross-objective joins or dropped citations.
    const compactPlan: NonNullable<LessonWriters['plan']> = (input) => {
      const plan = v3PlanFor(input);
      for (const [host, ...related] of [
        ['6339', '6338', '6342'],
        ['6344', '6343'],
        ['6346', '6345'],
        ['6351', '6348', '6349', '6350'],
        ['6356', '6355', '6357'],
        ['6361', '6359', '6360'],
        ['6363', '6366'],
      ]) {
        const merged = plan.outlines.filter((o) =>
          [host, ...related].some((id) => o.id === 'u-' + id),
        );
        const target = merged.find((o) => o.id === 'u-' + host)!;
        target.sourceContentUnitIds = merged.flatMap((o) => o.sourceContentUnitIds as string[]);
        const figures = merged.flatMap((o) => (o.sourceFigureIds as string[] | undefined) ?? []);
        if (figures.length) target.sourceFigureIds = [...new Set(figures)];
        plan.outlines = plan.outlines.filter((o) => !merged.includes(o) || o === target);
      }
      return plan;
    };
    const run = await runLesson(lesson, {
      replaySource: local,
      plan: compactPlan,
      board: (id, execution, show) => {
        if (id === 'u-6339' || id === 'u-6361') {
          const write =
            id === 'u-6339'
              ? 'تستعمل المنقلة للربط بين قياس زاوية وعدد حقيقي من صفر إلى مئة وثمانين درجة.'
              : 'يتقاطع المستقيمان المتعامدان ويكونان أربع زوايا قائمة. جميع الزوايا القائمة متطابقة.';
          return boardReply(id, [{ id: 'teach', say: write, write, show }]);
        }
        if (id === 'u-6353' || id === 'u-6358') {
          const unit = execution.sourceUnits!.find((u) => 'u-' + u.id === id)!;
          return taskBoard(id, unit.text.split('\n').slice(0, 2).join('\n'), solutions[id], show);
        }
        return lessonBoard(id, execution, show, solutions[id]);
      },
    });
    keep(
      '212-local-archive',
      evidenceIn(run, lesson, [
        'offline simulated review and model responses',
        'historical unit ids',
      ]),
    );
    expect(run.unanswered).toEqual([]);
    expect([run.status, run.code, run.error]).toEqual(['succeeded', null, null]);
    expect(run.projection?.input?.unprovenFigureTasks ?? []).toEqual([]);
    const turns = run.snapshot.mathPlannerAssessment!.embeddedHoldStatus!;
    expect(turns).toHaveLength(4);
    for (const turn of turns) {
      expect(turn.status).toBe('stopped');
      expect(turn.unproved).toBeFalsy();
      const scene = sceneOf(run, turn.outlineId!)!;
      expect(
        stopsOf(boardSteps(scene), scene.actions as unknown as HeldAction[]).map(
          (stop) => stop.after,
        ),
      ).toEqual([0]);
    }
    const delivered = run.snapshot.mathPlannerCounts!.delivered!;
    expect(delivered).toMatchObject({ authored: 18, attempts: 2, scenes: 20 });
    expect(delivered.assessments.map((a) => a.status)).toEqual([
      'delivered',
      'delivered',
      'delivered',
    ]);
    const rendered = evidenceIn(run, lesson, []).planned!.scenes!.flatMap((s) => s.pictures);
    expect(new Set(rendered).size).toBe(17);
  },
  120000,
);
