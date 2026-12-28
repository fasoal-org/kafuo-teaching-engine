// Planner V3 (22 Dec 2026), the whole path of a quiz: the real runner, the real pipeline, the
// real binding and the real answer check, on real attempt rows. Only the model transport is
// fake (`callLLM`), so what each model is asked is read exactly as it would be sent, and
// nothing is ever paid. The board Writer always fails here: it is not the subject.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { MATH_PLANNER_V3, type MathPlannerV3Input } from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';
import { MATH_PLANNER_VERSION_ENV } from '@/lib/server/teaching-package/math-planner-version';
import {
  quizFrom,
  quizStageReply,
  referencesIn,
  v3PlanFor,
  type AskedEntry,
} from '../fixtures/math-planner-replies';
import { mathLesson, teachingModel } from '../fixtures/math-planner-lesson';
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
type Snapshot = {
  mathPlannerAssessment?: {
    bindings: { outlineId: string; items: { ref: string }[] }[];
    offered: { ref: string; objectiveRef: string; task: string }[];
  };
  mathPlannerCounts?: { origins?: unknown };
};
const REFERENCE = /q\d+-[0-9a-f]{10}/i;
const TENANT = 'tenant-chain';
const DIGEST = 'a'.repeat(64);

const plain = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : (content as { text?: string }[]).map((part) => part.text ?? '').join('');

describe('one mathematics lesson, from its request to its quizzes', () => {
  const lesson = mathLesson();
  let db: PGlite;
  let pool: PGlitePool;
  let storage: string;
  /** Every model request of the run in hand. */
  let requests: Request[];
  let handed: MathPlannerV3Input | undefined;
  let planner: (input: MathPlannerV3Input) => unknown;
  let quizWriter: (entries: AskedEntry[]) => unknown;

  beforeEach(async () => {
    vi.resetModules();
    storage = mkdtempSync(join(tmpdir(), 'math-planner-chain-'));
    vi.stubEnv('DATABASE_URL', `postgres://tp-planner-chain-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-32');
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3);
    requests = [];
    handed = undefined;
    planner = (input) => v3PlanFor(input);
    quizWriter = quizFrom;
    const callLLM = async (params: { messages: { content: unknown }[] }, stage: string) => {
      const [system, user] = params.messages.map(({ content }) => plain(content)) as [
        string,
        string,
      ];
      requests.push({ stage, system, user });
      const usage = { inputTokens: 10, outputTokens: 10 };
      const reply =
        stage === 'scene-outlines-stream'
          ? planner(handed!)
          : stage === 'scene-content:quiz'
            ? quizStageReply(system, user, quizWriter)
            : {};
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
    vi.doMock('@/lib/server/resolve-model', () => ({
      resolveModel: async () => ({
        model: { id: 'm' },
        modelInfo: { capabilities: { vision: true } },
        modelString: 'test:model',
        providerId: 'test',
        modelId: 'model',
        apiKey: '',
      }),
    }));
    vi.doMock('@/lib/server/classroom-generation', async (original) => {
      const real = await original<typeof import('@/lib/server/classroom-generation')>();
      return {
        ...real,
        generateClassroom: (
          execution: GenerateClassroomInput,
          options: Parameters<typeof real.generateClassroom>[1],
        ) => {
          handed = execution.mathPlannerV3;
          return real.generateClassroom(execution, options);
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
          blocks: [{ id: `block-${unit.id}`, text: unit.text }],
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
    vi.doMock(
      '@/lib/server/teaching-package/normalized-content-resource',
      async (importOriginal) => ({
        ...(await importOriginal<object>()),
        acquireNormalizedContentResource: async () => source,
      }),
    );
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const layout = await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await db.close();
    rmSync(storage, { recursive: true, force: true });
    for (const mocked of [
      '@/lib/ai/llm',
      '@/lib/ai/providers',
      '@/lib/server/resolve-model',
      '@/lib/server/classroom-generation',
      '@/lib/server/teaching-package/content-resource',
      '@/lib/server/teaching-package/normalized-content-resource',
    ])
      vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const learningItem = { type: 'lesson' as const, id: 'li-chain' };
  const contentResource = {
    id: 'cs-1',
    url: 'https://r2.example.test/lesson.pdf?sig=abc',
    mimeType: 'application/pdf',
  };

  async function request() {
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
      contentResource,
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
    } as never;
  }

  async function read(id: string) {
    const { rows } = await db.query<{ status: string; input_snapshot: Snapshot }>(
      'SELECT status, input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
      [id],
    );
    return { status: rows[0]!.status, snapshot: rows[0]!.input_snapshot };
  }

  async function generate(resumeFailedAttemptId?: string) {
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    const runner = await import('@/lib/server/teaching-package/generation-runner');
    const kafuo = await request();
    const started = await startGenerationAttempt(
      pool as never,
      {
        tenantId: TENANT,
        learningItem,
        teachingModel,
        teachingFlow: lesson.flow,
        teachingSkillsContract: (kafuo as { teachingSkillsContract: string })
          .teachingSkillsContract,
        subjectCode: 'MATH',
        teachingMode: 'whiteboard',
        resolvedTeachingMode: 'whiteboard',
        learningObjectives: lesson.objectives,
        bookStructure: lesson.input.book,
        normalizedContentResource: { id: 'ncr-1' },
        teacherGuide: lesson.guide ?? undefined,
        generation: { requirement: 'req', teachingFlow: lesson.flow },
        actorRef: 'actor-1',
        requestId: `chain-${randomUUID()}`,
        requestDigest: DIGEST,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
        ...(resumeFailedAttemptId ? { resumeFailedAttemptId } : {}),
      } as never,
    );
    const { id } = started.attempt;
    requests = [];
    await runner.runGenerationAttempt(id, started.execution, kafuo);
    return { id, execution: started.execution, ...(await read(id)) };
  }

  /** What a finished Scene keeps for the run that takes this one over. */
  const savedScenes = async () => {
    const { rows } = await db.query<{ payload: string }>(
      `SELECT payload::text AS payload FROM teaching_whiteboard_recovery WHERE part LIKE 'scene:%'`,
    );
    return rows.map(({ payload }) => payload).join(`\n`);
  };
  const asked = () => requests.filter(({ stage }) => stage === 'scene-content:quiz');
  /** What each quiz writer was given to write from, in the order of the quizzes. */
  const blocks = () =>
    asked()
      .map(({ user }) => referencesIn(user))
      .filter((entries) => entries.length > 0);
  /** The planning request itself. The plan repair and review share its stage, never its prompt. */
  const isPlanning = ({ stage, user }: Request) =>
    stage === 'scene-outlines-stream' && user.includes('# Mathematics lesson request');
  const plannings = () => requests.filter(isPlanning);

  it('plans once, writes each quiz from the exact items it chose, and keeps every reference in', async () => {
    const { snapshot } = await generate();
    expect(plannings()).toHaveLength(1);
    const { bindings, offered } = snapshot.mathPlannerAssessment!;
    expect(bindings.map(({ outlineId }) => outlineId)).toEqual(
      lesson.objectives.map(({ objectiveRef }) => `quiz-${objectiveRef}`),
    );
    // Each quiz request is made of its own objective's items, and names no other exercise.
    const chosen = v3PlanFor(handed!).outlines.filter(({ type }) => type === 'quiz');
    expect(
      bindings.map(({ items }) => items.map(({ ref }) => ref)),
      'what is bound is what the plan named',
    ).toEqual(
      chosen.map(({ keyPoints }) =>
        (keyPoints as string[]).map((point) => /\[(.+?)\]/.exec(point)![1]),
      ),
    );
    expect(offered.length).toBeGreaterThan(bindings.length);
    // The question of the item it chose is the one the lesson keeps.
    expect(await savedScenes()).toContain('(12, 14)، (14, 20)');
    // The private references stay between the Planner and the server.
    for (const request of requests)
      if (!isPlanning(request)) expect(request.system + request.user).not.toMatch(REFERENCE);
  });

  it.each(['math-board-34', 'math-board-35', 'math-board-36', 'math-board-37'])(
    '%s keeps quiz writing separate from the Najdi opening',
    async (profile) => {
      vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', profile);
      if (profile === 'math-board-37')
        planner = (input) => {
          const plan = v3PlanFor(input);
          let first = true;
          for (const o of plan.outlines) {
            if (o.type === 'quiz') {
              o.pacing = {
                targetDurationSeconds: 9,
                explanationDepth: 'concise',
                focusOn: '',
                highlight: null,
                examples: [],
              };
              continue;
            }
            const group = input.exerciseGroups.find((g) => o.id === 'group-' + g.order);
            const unit = input.unitMap.find((u) => o.id === 'u-' + u.id);
            const items =
              group?.items.map((item) => item.unitId) ??
              (o.teachingRole === 'worked_example' && unit
                ? Array(Math.max(1, unit.items?.length ?? 0)).fill(unit.id)
                : []);
            const cue = {
              focusOn: 'قارن المعطيات بعد المحاولة',
              highlight: { kind: 'text', target: 'النقطتين' },
            };
            o.pacing = {
              targetDurationSeconds: 140,
              explanationDepth: 'detailed',
              ...cue,
              examples: items.map((sourceContentUnitId, i) => {
                const explanationDepth = first ? 'detailed' : 'concise';
                first = false;
                return {
                  ...cue,
                  exampleGroupId: 'g1',
                  exampleIndex: i + 1,
                  sourceContentUnitId,
                  explanationDepth,
                  targetDurationSeconds: explanationDepth === 'detailed' ? 75 : 20,
                };
              }),
              ...(group &&
              input.unitMap.some(
                (u) => group.citedUnitIds.includes(u.id) && u.participation === 'engine_attempt',
              )
                ? { attempt: { targetDurationSeconds: 6, explanationDepth: 'concise' } }
                : {}),
            };
          }
          return plan;
        };
      await generate();
      expect(asked().length).toBeGreaterThan(0);
      for (const { system } of asked()) expect(system).not.toContain('You’re معلم كفو');
      const openings = requests.filter(({ system }) => system.includes('# Quiz Action Generator'));
      expect(openings.length).toBeGreaterThan(0);
      if (profile === 'math-board-37') {
        expect(plannings()).toHaveLength(1);
        expect(plannings()[0]?.system).toContain('Include pacing as a required common field');
        expect(openings.some(({ system }) => system.includes('about 9 seconds'))).toBe(true);
        for (const { system, user } of [...openings, ...asked()])
          expect(system + user).not.toMatch(/exampleGroupId|قارن المعطيات بعد المحاولة/);
      }
      for (const { system } of openings) {
        expect(system).toContain('You’re معلم كفو');
        expect(system).toContain('Speak natural modern Najdi Arabic');
        expect(system).toContain('NEVER reveal or hint at the correct answer');
        expect(system).not.toContain('offer a clue before finishing together');
        expect(system).not.toContain('Teach this example as a conversation.');
      }
    },
  );

  it('never keeps a question of another exercise that has the same answer', async () => {
    const other = 'أوجد ميل المستقيم المار بالنقطتين (31, 33)، (32, 36)';
    let written = 0;
    quizWriter = (entries) => {
      written += 1;
      return quizFrom(entries.map((entry) => ({ ...entry, question: other })));
    };
    const { snapshot } = await generate();
    expect(written).toBeGreaterThan(0);
    expect(await savedScenes()).not.toContain('(31, 33)، (32, 36)');
    expect(snapshot.mathPlannerAssessment!.bindings).toHaveLength(3);
  });

  it('takes a failed plan over with the same items and no second planning call', async () => {
    const first = await generate();
    const before = blocks();
    const second = await generate(first.id);
    expect(plannings()).toEqual([]);
    expect(second.snapshot.mathPlannerAssessment!.bindings).toEqual(
      first.snapshot.mathPlannerAssessment!.bindings,
    );
    expect(second.snapshot.mathPlannerCounts!.origins).toEqual(
      first.snapshot.mathPlannerCounts!.origins,
    );
    // A quiz already written is not written again. One that is, is written from the same items.
    for (const entries of blocks()) expect(before).toContainEqual(entries);
  });

  it('pauses on a quiz tied to nothing, and a person ties it to an offered item', async () => {
    planner = (input) => {
      const plan = v3PlanFor(input);
      const quiz = plan.outlines.find(({ type }) => type === 'quiz')!;
      quiz.keyPoints = (quiz.keyPoints as string[]).map((point) =>
        point.replace(REFERENCE, 'q9-0123456789'),
      );
      return plan;
    };
    const paused = await generate();
    // The one approved second try, and no third.
    expect(plannings()).toHaveLength(2);
    expect(paused.status).toBe('awaiting_admin_correction');
    expect(asked()).toEqual([]);

    const correction = await import('@/lib/server/teaching-package/generation-correction');
    const view = await correction.getGenerationCorrection(pool as never, paused.id, {
      tenantId: TENANT,
    } as never);
    const issue = view.blockingIssues.find(({ code }) => code === 'ASSESSMENT_BINDING_INVALID')!;
    expect(issue.outlineId).toBe('quiz-lo-1');
    const option = issue.allowedValues!.map(String).find((value) => REFERENCE.test(value))!;
    const edit = (operations: unknown[], expectedRevision: number) =>
      correction.editGenerationCorrection(pool as never, paused.id, {
        tenantId: TENANT,
        actorRef: 'admin-1',
        expectedRevision,
        operations,
      } as never);
    const set = (value: unknown) => ({
      op: 'set',
      outlineId: 'quiz-lo-1',
      field: 'keyPoints',
      value,
    });
    await expect(edit([set(['سؤال من عندي'])], view.revision)).rejects.toThrow(/keyPoints/);
    const edited = await edit([set([option])], view.revision);
    expect(edited.blockingIssues.map(({ code }) => code)).not.toContain(
      'ASSESSMENT_BINDING_INVALID',
    );

    await correction.resumeGenerationAttempt(pool as never, paused.id, {
      tenantId: TENANT,
      learningItem,
      actorRef: 'admin-1',
      expectedRevision: edited.revision,
      requestDigest: DIGEST,
    } as never);
    requests = [];
    const runner = await import('@/lib/server/teaching-package/generation-runner');
    await runner.runGenerationAttempt(paused.id, paused.execution, await request(), {
      resume: true,
    });
    expect(plannings()).toEqual([]);
    const { snapshot } = await read(paused.id);
    const bound = snapshot.mathPlannerAssessment!.bindings.find(
      ({ outlineId }) => outlineId === 'quiz-lo-1',
    )!;
    expect(bound.items.map(({ ref }) => ref)).toEqual([REFERENCE.exec(option)![0]]);
    expect(blocks().length).toBeGreaterThan(0);
    for (const { system, user } of requests) expect(system + user).not.toMatch(REFERENCE);
  });
});
