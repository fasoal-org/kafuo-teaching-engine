// Planner V3 (22 Dec 2026), runner level: the real `runGenerationAttempt` on real attempt
// rows. `generateClassroom` is the boundary: what the runner hands it is captured, the
// runner's own steps are called there in the pipeline's order, and the run then stops or
// returns invented Scenes, so no planner, writer or model ever runs.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { MATH_PLANNER_V3, type MathPlannerV3Input } from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type { startGenerationAttempt as StartAttempt } from '@/lib/server/teaching-package/generation';
import {
  bookPartPlacementWarnings,
  DEFINITION_FIRST_NOTE,
  DEFINITION_NOT_FIRST,
} from '@/lib/server/teaching-package/book-coverage';
import { ATTEMPT_OUTLINE_SUFFIX } from '@/lib/server/teaching-package/attempt-quizzes';
import { keyConceptTitles } from '@/lib/server/teaching-package/key-concept-titles';
import type { MathPlannerCounts } from '@/lib/server/teaching-package/math-planner-counts';
import type { MathGuidanceRecord } from '@/lib/server/teaching-package/math-planner-guidance';
import { MATH_PLANNER_VERSION_ENV } from '@/lib/server/teaching-package/math-planner-version';
import type {
  ClassroomPersistenceSink,
  GenerateClassroomInput,
  GenerationCorrectionOptions,
} from '@/lib/server/classroom-generation';
import {
  lessonGuide,
  lessonUnits,
  mathLesson,
  teachingModel,
} from '../fixtures/math-planner-lesson';
import { auditedQuestionDigest } from '@/lib/server/teaching-package/math-planner-counts';
import { quizFrom, v3PlanFor } from '../fixtures/math-planner-replies';
import { whiteboardEpisodeContent } from '../fixtures/whiteboard-episode/episode-scene';

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

type Lesson = ReturnType<typeof mathLesson>;
type Options = {
  correction: GenerationCorrectionOptions;
  recovery: { save: (part: string, payload: string) => Promise<void> };
  persistence: ClassroomPersistenceSink;
};
type Started = Awaited<ReturnType<typeof StartAttempt>>;
type Metadata = (unit: { id: string; text: string }) => unknown;

const TENANT = 'tenant-planner';
const DIGEST = 'a'.repeat(64);
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** No step of these runs may reach a model. */
const noModel = async (): Promise<string> => {
  throw new Error('a model was called');
};

/** The lesson as the normalized export delivers it. */
function normalizedSource(lesson: Lesson, metadata?: Metadata) {
  return {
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
        approvedSnapshotId: `snap-${unit.id}`,
        ...(unit.subtype ? { subtype: unit.subtype } : {}),
        ...(metadata ? { mathGuidance: metadata(unit) } : {}),
        normalizedText: unit.text,
        blocks: [{ id: `block-${unit.id}`, text: unit.text }],
      })),
      visuals: [],
    },
    blockCount: lesson.units.length,
    pages: [],
  };
}

/**
 * The lesson without its check title printed as a unit of its own, which one case below reads
 * by itself.
 */
const unitsOf = () => lessonUnits().filter(({ id }) => id !== 'heading-3');

/** A plan that follows the pair's contract: an episode a unit, a quiz an objective. */
const planFor = (input: MathPlannerV3Input) =>
  v3PlanFor(input).outlines.map((outline, index) => ({
    // Every teaching position of the Flow requires the mathematics Skill as the primary one.
    ...(outline.type === 'quiz'
      ? {}
      : {
          teachingSkills: {
            classification: 'instructional',
            primary: { skillId: 'mathematics-academic-teaching', version: 'v6' },
          },
        }),
    ...outline,
    order: index + 1,
  })) as unknown as SceneOutline[];

const quizzesIn = (outlines: readonly SceneOutline[]) =>
  outlines.filter(({ type }) => type === 'quiz');
const countsOf = (snapshot: Record<string, unknown>) =>
  snapshot.mathPlannerCounts as MathPlannerCounts;
const guidanceOf = (snapshot: Record<string, unknown>) =>
  snapshot.mathPlannerGuidance as MathGuidanceRecord;

describe('a mathematics attempt at the runner', () => {
  let db: PGlite;
  let pool: PGlitePool;
  let storage: string;
  let lesson: Lesson;
  /** The optional lesson metadata of the export, a Content Unit at a time. */
  let metadata: Metadata | undefined;
  const handoff = vi.fn();
  const tx = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.resetModules();
    storage = mkdtempSync(join(tmpdir(), 'math-planner-runner-'));
    vi.stubEnv('DATABASE_URL', `postgres://tp-planner-runner-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-32');
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3);
    lesson = mathLesson({ units: unitsOf() });
    metadata = undefined;
    handoff.mockReset();
    // Everything else of the module is the real one: the runner asks it which figures fit.
    vi.doMock('@/lib/server/classroom-generation', async (importOriginal) => ({
      ...(await importOriginal<object>()),
      generateClassroom: handoff,
    }));
    vi.doMock('@/lib/server/resolve-model', () => ({
      resolveModel: async () => ({
        model: { id: 'm' },
        modelInfo: { capabilities: { vision: true } },
        modelString: 'test:model',
        providerId: 'test',
        apiKey: '',
      }),
    }));
    vi.doMock('@/lib/server/teaching-package/content-resource', () => ({
      acquireContentResource: async () => ({ ...normalizedSource(lesson), manifest: undefined }),
      ContentResourceAcquisitionError: class extends Error {},
      recordPdfContentSummary: (snapshot: unknown) => snapshot,
    }));
    vi.doMock(
      '@/lib/server/teaching-package/normalized-content-resource',
      async (importOriginal) => ({
        ...(await importOriginal<object>()),
        acquireNormalizedContentResource: async () => normalizedSource(lesson, metadata),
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
      '@/lib/server/classroom-generation',
      '@/lib/server/resolve-model',
      '@/lib/server/teaching-package/content-resource',
      '@/lib/server/teaching-package/normalized-content-resource',
    ])
      vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /**
   * Admits and runs one lesson; `there` acts where `generateClassroom` is. What it returns is
   * the generated lesson. When it returns nothing the run stops there.
   */
  async function run(
    options: {
      normalized?: false;
      label?: string;
      /** The board capability label as the attempt stored it. */
      board?: string;
      itemType?: 'lesson' | 'section';
      item?: string;
      resumeFailedAttemptId?: string;
      /** The same attempt once more, after a person resumed it. */
      again?: Started;
      /** The worker dies right after admission, before it reads the lesson. */
      lost?: true;
      there?: (execution: GenerateClassroomInput, options: Options) => unknown;
    } = {},
  ) {
    const { startGenerationAttempt, failGenerationAttempt } =
      await import('@/lib/server/teaching-package/generation');
    const { TEACHING_SKILLS_CONTRACT_V1 } =
      await import('@/lib/server/teaching-package/kafuo-request');
    const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
    const runner = await import('@/lib/server/teaching-package/generation-runner');
    const aggregate = {
      tenantId: TENANT,
      learningItem: {
        type: options.itemType ?? ('lesson' as const),
        id: options.item ?? `li-${randomUUID()}`,
      },
    };
    const contentResource = {
      id: 'cs-1',
      url: 'https://r2.example.test/lesson.pdf?sig=abc',
      mimeType: 'application/pdf',
    };
    const started =
      options.again ??
      (await startGenerationAttempt(tx(), {
        ...aggregate,
        teachingModel,
        teachingFlow: lesson.flow,
        learningObjectives: lesson.objectives,
        bookStructure: lesson.input.book,
        ...(options.normalized === false ? {} : { normalizedContentResource: { id: 'ncr-1' } }),
        subjectCode: 'MATH',
        teachingMode: 'whiteboard',
        resolvedTeachingMode: 'whiteboard',
        teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
        generation: { requirement: 'req', teachingFlow: lesson.flow },
        actorRef: 'actor-1',
        requestId: `planner-${randomUUID()}`,
        requestDigest: DIGEST,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
        ...(options.resumeFailedAttemptId
          ? { resumeFailedAttemptId: options.resumeFailedAttemptId }
          : {}),
      } as never));
    const id = started.attempt.id;
    const store = (key: string, value: string) =>
      db.query(
        `UPDATE teaching_package_generation_attempts
            SET input_snapshot = jsonb_set(input_snapshot::jsonb, $3::text[], to_jsonb($2::text))
          WHERE id = $1`,
        [id, value, [key]],
      );
    if (options.label) await store('mathPlannerPromptVersion', options.label);
    if (options.board) await store('whiteboardBoardCapability', options.board);
    let handed: GenerateClassroomInput | undefined;
    let unexpected: unknown;
    if (options.lost) {
      await db.query(
        `UPDATE teaching_package_generation_attempts SET status = 'running' WHERE id = $1`,
        [id],
      );
      await failGenerationAttempt(tx(), id, 'worker lost');
    } else {
      handoff.mockImplementationOnce(async (execution: GenerateClassroomInput, given: Options) => {
        handed = execution;
        try {
          const generated = await options.there?.(execution, given);
          if (generated) return generated;
        } catch (error) {
          // The runner turns any error into a failed attempt: the test's own must show.
          if (!('code' in (error as object))) unexpected = error;
          throw error;
        }
        throw new TeachingPackageError('INVALID_REQUEST', 'stopped at the hand-off');
      });
    }
    const kafuo = {
      aggregate,
      teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
      teachingFlow: lesson.flow,
      teachingModel,
      learningObjectives: lesson.objectives,
      requirement: 'req',
      language: 'ar-SA',
      lesson: { title: 'ميل المستقيم', unitTitle: 'التوازي', curriculum: 'الرياضيات' },
      contentResource,
      ...(options.normalized === false
        ? {}
        : {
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
          }),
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
    if (!options.lost)
      await runner.runGenerationAttempt(
        id,
        started.execution,
        kafuo,
        options.again ? { resume: true } : {},
      );
    if (unexpected) throw unexpected;
    const { rows } = await db.query<{
      status: string;
      error_code: string | null;
      error: string | null;
      input_snapshot: Record<string, unknown>;
    }>(
      'SELECT status, error_code, error, input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
      [id],
    );
    return { id, started, handed, attempt: rows[0]!, snapshot: rows[0]!.input_snapshot };
  }

  /** Reads a new plan as the pipeline does: assigned, bound, checked, and saved for a resume. */
  async function readPlan(
    execution: GenerateClassroomInput,
    options: Options,
    plan = planFor(execution.mathPlannerV3!),
    saved = (outlines: SceneOutline[]) => outlines,
  ): Promise<SceneOutline[]> {
    const bound = execution.assignPlanFields!(plan) as SceneOutline[];
    expect(execution.planProblems!(bound)).toEqual([]);
    expect(await options.correction.collectOutlineIssues!(bound)).toEqual([]);
    await options.recovery.save(
      'plan',
      JSON.stringify({ outlines: saved(bound), courseTitle: null, languageDirective: '' }),
    );
    return bound;
  }

  /** The first run of a lesson: each quiz is bound, and the plan is saved for a resume. */
  const planned = (
    item?: string,
    plan: { bound: SceneOutline[] } = { bound: [] },
    saved?: (outlines: SceneOutline[]) => SceneOutline[],
  ) =>
    run({
      item,
      there: async (execution, options) => {
        plan.bound = await readPlan(execution, options, undefined, saved);
      },
    });

  /** What the pipeline returns: a Scene of every outline `write` gives one for. */
  async function deliver(
    options: Options,
    outlines: SceneOutline[],
    write: (outline: SceneOutline) => Partial<AppScene> | null,
  ) {
    const reserved = await options.persistence.reserve((id) => ({
      id,
      name: 'ميل المستقيم',
      teachingMode: 'whiteboard',
      createdAt: 1,
      updatedAt: 1,
    }));
    const scenes = outlines.flatMap((outline, index) => {
      const written = write(outline);
      if (!written) return [];
      return [
        {
          id: `scene-${outline.id}`,
          stageId: reserved.id,
          outlineId: outline.id,
          order: index + 1,
          title: outline.title,
          type: outline.type,
          teachingStage: outline.teachingStage,
          actions: [],
          createdAt: 1,
          updatedAt: 1,
          ...written,
        },
      ];
    }) as unknown as AppScene[];
    await options.persistence.persist(
      { id: reserved.id, stage: reserved.stage, scenes, outlines } as never,
      '',
    );
    return {
      id: reserved.id,
      url: '',
      stage: reserved.stage,
      scenes,
      outlines,
      outlineRepairs: [],
      scenesCount: scenes.length,
      createdAt: new Date().toISOString(),
    };
  }

  /** A board that says and writes `text`, then what `after` adds, then the `solution` step. */
  const board = (outline: SceneOutline, text: string, after: unknown[] = [], solution?: string) => {
    const content = whiteboardEpisodeContent('stage');
    const [step] = content.program.steps;
    const shown = [text, ...(solution ? [solution] : [])];
    return {
      content: {
        ...content,
        program: {
          ...content.program,
          episodeId: outline.id,
          steps: shown.map((said, index) => ({
            ...step!,
            id: `step-${outline.id}-${index}`,
            say: said,
            sentences: [{ ...step!.sentences[0]!, id: `s-${outline.id}-${index}`, text: said }],
            ops: [
              {
                op: 'write',
                id: `text-${outline.id}-${index}`,
                x: 100,
                y: 100 + 80 * index,
                text: said,
              },
            ],
          })),
        },
      },
      actions: shown.flatMap((said, index) => [
        { id: `say-${outline.id}-${index}`, type: 'speech', text: said },
        ...(index === 0 ? after : []),
      ]),
    } as unknown as Partial<AppScene>;
  };

  /** A quiz that asks exactly the book items its outline was bound to, in the book's words. */
  const boundQuiz = (execution: GenerateClassroomInput, outline: SceneOutline) => {
    const references = execution.checkQuizKeys!.referencesOf(outline) ?? [];
    const answerOf = ({ item }: (typeof references)[number]) =>
      String((item as { answer: { value?: unknown } }).answer.value ?? '');
    const written =
      references.length > 0
        ? quizFrom(
            references.map((reference) => ({
              tag: reference.tag,
              question: reference.question ?? '',
              answer: answerOf(reference),
            })),
          )
        : outline.id.endsWith('-attempt')
          ? // The engine's own practice: a question for each exercise it was made for.
            quizFrom(
              outline.keyPoints!.map((question) => ({ tag: '', question, answer: 'الصحيح' })),
            )
          : [
              {
                id: 'q1',
                type: 'single',
                question: 'ما العلاقة بين ميلي مستقيمين متوازيين؟',
                options: ['الميل نفسه', 'الميلان مختلفان'],
                answer: ['A'],
              },
            ];
    // Simulate the finished scene, including its independent quiz audit.
    // The practice fixture has no approved key for its placeholder choices.
    const practice = outline.id.endsWith('-attempt');
    const questions = written.map((question) => ({
      ...question,
      ...(practice ? { answer: [], hasAnswer: false } : {}),
      options: question.options.map((label, index) => ({
        label,
        value: String.fromCharCode(65 + index),
      })),
    }));
    return {
      content: { type: 'quiz', questions },
      ...(!practice && { auditedQuestions: questions.map(auditedQuestionDigest) }),
    } as unknown as Partial<AppScene>;
  };

  it('hands an admitted lesson its data, ties each quiz to its item and records identity only', async () => {
    const plan: { bound: SceneOutline[] } = { bound: [] };
    const { handed, snapshot } = await planned(undefined, plan);
    const { bound } = plan;
    expect(handed!.whiteboardInstructionProfile).toBe('math-board-32');
    expect(handed!.mathPlannerV3!.objectiveMap.map(({ ref }) => ref)).toEqual(
      lesson.objectives.map(({ objectiveRef }) => objectiveRef),
    );
    expect(quizzesIn(bound).map((quiz) => quiz.teachingStage)).toEqual(
      lesson.objectives.map((_, index) => ({
        key: 'outcome_check_understanding',
        flowIndex: 2 * index + 2,
      })),
    );
    expect(snapshot.mathPlannerGuidance).toBeDefined();
    expect(snapshot.mathPlannerCounts).toMatchObject({ authored: bound.length });
    const record = snapshot.mathPlannerAssessment as { bindings: unknown[] };
    expect(record.bindings).toHaveLength(3);
    // Nothing retained holds a book answer. The question of an offered item is kept for the
    // correction editor, and never with a binding or a count.
    expect(JSON.stringify(record)).not.toMatch(/ANSWER/);
    expect(JSON.stringify([record.bindings, snapshot.mathPlannerCounts])).not.toMatch(
      /ANSWER|أوجد|اكتب/,
    );
  });

  it('accepts one episode for a check whose title the book prints as a unit of its own', async () => {
    lesson = mathLesson();
    const plan: { bound: SceneOutline[] } = { bound: [] };
    const { handed } = await planned(undefined, plan);
    // The lesson data itself says that the title belongs with the check after it.
    expect(handed!.mathPlannerV3!.unitMap.find(({ id }) => id === 'check-3')!.headings).toEqual([
      'heading-3',
    ]);
    expect(plan.bound.find(({ id }) => id === 'u-check-3')!.sourceContentUnitIds).toEqual([
      'heading-3',
      'check-3',
    ]);
  });

  it('writes each quiz from the same items after a resume, and after a resume of a lost one', async () => {
    const item = 'li-resumed';
    const written = (execution: GenerateClassroomInput, outlines: SceneOutline[]) =>
      quizzesIn(outlines).map((quiz) => ({
        references: execution.checkQuizKeys!.referencesOf(quiz),
        passages: execution.checkQuizKeys!.sourceUnitsOf!(quiz),
        derives: execution.checkQuizKeys!.mayDerive!(quiz),
        // No item of this lesson needs a figure: the quiz is told so, not left to its units'.
        figures: execution.checkQuizKeys!.figuresOf!(quiz),
      }));
    const plan: { bound: SceneOutline[] } = { bound: [] };
    const first = await planned(item, plan);
    const before = written(first.handed!, plan.bound);
    expect(before[0]!.references).toHaveLength(1);
    expect(before.map(({ derives }) => derives)).toContain(true);
    expect(before.map(({ figures }) => figures)).toEqual([[], [], []]);

    // The second attempt never read the lesson. The third takes the plan over from it.
    const lost = await run({ item, resumeFailedAttemptId: first.id, lost: true });
    let after: unknown;
    const third = await run({
      item,
      resumeFailedAttemptId: lost.id,
      there: async (execution, options) => {
        const { outlines } = options.correction.resumeOutlines!;
        after = written(execution, outlines);
        await options.correction.collectOutlineIssues!(outlines);
      },
    });
    expect(after).toEqual(before);
    expect(third.snapshot.mathPlannerAssessment).toEqual(first.snapshot.mathPlannerAssessment);
    expect(third.snapshot.mathPlannerCounts).toEqual(first.snapshot.mathPlannerCounts);
  });

  it('names a quiz whose item the lesson no longer proves, and writes nothing for it', async () => {
    const item = 'li-corrected-answer';
    const first = await planned(item);
    // The approved answers of the exercise the first quiz was tied to were corrected.
    const guide = lessonGuide();
    lesson = mathLesson({
      units: unitsOf(),
      guide: {
        ...guide,
        items: guide.items.map((entry) =>
          entry.contentUnitId === 'practice-1'
            ? { ...entry, answer: { type: 'number' as const, value: 9 } }
            : entry,
        ),
      },
    });
    let issues: { code: string; outlineId?: string; message: string; allowedValues?: unknown[] }[];
    let written: unknown[] = [];
    const second = await run({
      item,
      resumeFailedAttemptId: first.id,
      there: async (execution, options) => {
        const { outlines } = options.correction.resumeOutlines!;
        issues = (await options.correction.collectOutlineIssues!(outlines)) as typeof issues;
        written = quizzesIn(outlines).map((quiz) => [
          quiz.id,
          (execution.checkQuizKeys!.referencesOf(quiz) ?? []).length,
          execution.checkQuizKeys!.mayDerive!(quiz),
        ]);
      },
    });
    expect(issues!.map(({ code, outlineId }) => [code, outlineId])).toEqual([
      ['ASSESSMENT_BINDING_INVALID', 'quiz-lo-1'],
    ]);
    expect(issues![0]!.message).toContain('stale_evidence');
    expect(issues![0]!.allowedValues!.length).toBeGreaterThan(0);
    // It has nothing to be written from, and is not free to invent. The others are untouched.
    expect(written[0]).toEqual(['quiz-lo-1', 0, false]);
    expect((written[1] as unknown[])[1]).toBeGreaterThan(0);
    expect(second.snapshot.mathPlannerAssessment).toMatchObject({
      rejected: [{ outlineId: 'quiz-lo-1', problems: ['stale_evidence'] }],
    });
  });

  // The check of the passages runs with a new request, and a plan taken up again sends none.
  it('does not take up a plan of a lesson that lost a passage it has to teach', async () => {
    const item = 'li-lost-passage';
    const first = await planned(item);
    lesson = mathLesson({
      units: unitsOf().map((unit) => (unit.id === 'rule-1' ? { ...unit, text: ' ' } : unit)),
    });
    const { attempt, handed } = await run({ item, resumeFailedAttemptId: first.id });
    expect(attempt).toMatchObject({ status: 'failed', error_code: 'MATH_PLANNER_INELIGIBLE' });
    expect(attempt.error).toContain('passages rule-1');
    expect(handed).toBeUndefined();
  });

  it('hands a lesson without the label exactly the keys it had', async () => {
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, '');
    const { handed, snapshot } = await run();
    expect(handed).toBeDefined();
    expect(handed).not.toHaveProperty('mathPlannerV3');
    expect(handed).not.toHaveProperty('planProblems');
    expect(handed).not.toHaveProperty('embeddedCheckUnitsOf');
    expect(Object.keys(snapshot).filter((key) => key.startsWith('mathPlanner'))).toEqual([]);
  });

  it.each([
    ['a section', { itemType: 'section' as const }],
    ['a lesson without normalized content', { normalized: false as const }],
  ])('admits %s without the label', async (_name, options) => {
    const { handed, snapshot } = await run(options);
    expect(handed).toBeDefined();
    expect(handed).not.toHaveProperty('mathPlannerV3');
    expect(snapshot).not.toHaveProperty('mathPlannerPromptVersion');
  });

  it.each([
    ['its label is of no version this build has', { label: 'math-planner-v9' }, 'unknown_version'],
    [
      'it has no normalized lesson',
      { normalized: false as const, label: MATH_PLANNER_V3 },
      'lesson_data',
    ],
    ['its board has a capability nobody checked', { board: 'board-links-9' }, 'board_capability'],
    ['it is a section', { itemType: 'section' as const, label: MATH_PLANNER_V3 }, 'learning_item'],
  ])('refuses an admitted attempt before any work when %s', async (_name, options, reason) => {
    const { attempt } = await run(options);
    expect(handoff).not.toHaveBeenCalled();
    expect(attempt).toMatchObject({ status: 'failed', error_code: 'MATH_PLANNER_INELIGIBLE' });
    expect(attempt.error).toContain(`(${reason})`);
  });

  it('refuses a resumed lesson whose approved Skill no longer resolves, before any work', async () => {
    const item = 'li-skill-gone';
    const first = await planned(item);
    handoff.mockClear();
    const skills = await import('@/lib/server/teaching-package/skill-policy');
    vi.spyOn(skills, 'resolveFlowSkillPolicies').mockReturnValue(new Map());
    const { attempt } = await run({ item, resumeFailedAttemptId: first.id });
    expect(handoff).not.toHaveBeenCalled();
    expect(attempt).toMatchObject({ status: 'failed', error_code: 'MATH_PLANNER_INELIGIBLE' });
    expect(attempt.error).toContain('(skill_definitions)');
  });

  describe('the guidance blocks of its lesson metadata', () => {
    /** An answer about a unit, made for the text this export carries unless `revision` says so. */
    const answer = (
      unit: { id: string; text: string },
      tags: string[] = [],
      revision: object = {},
    ) => ({
      status: tags.length > 0 ? 'matched' : 'none',
      tags,
      revision: {
        contentUnitId: unit.id,
        contentRevisionId: 'rev-1',
        approvedSnapshotId: `snap-${unit.id}`,
        normalizedTextSha256: sha256(unit.text),
        ...revision,
      },
    });
    const tagged =
      (tags: Record<string, string[]>): Metadata =>
      (unit) =>
        answer(unit, tags[unit.id]);
    const blocksOn = (handed: GenerateClassroomInput | undefined) =>
      Object.entries(handed!.mathPlannerV3!.guidance)
        .filter(([, on]) => on)
        .map(([flag]) => flag);

    it('are selected once for a plan, and no resume of it turns one off', async () => {
      const item = 'li-guidance';
      metadata = tagged({ 'rule-1': ['useFormulas', 'useStraightLines'] });
      const first = await planned(item);
      expect(blocksOn(first.handed)).toEqual(['useFormulas', 'useStraightLines']);
      expect(guidanceOf(first.snapshot).basis).toBe('classified');

      const same = await run({ item, resumeFailedAttemptId: first.id });
      expect(blocksOn(same.handed)).toEqual(blocksOn(first.handed));
      expect(same.snapshot.mathPlannerGuidance).toEqual(first.snapshot.mathPlannerGuidance);

      // Classified again since: what the plan was made with stays, what is new is added.
      metadata = tagged({ 'rule-3': ['useProof'] });
      const later = await run({ item, resumeFailedAttemptId: same.id });
      expect(blocksOn(later.handed)).toEqual(['useProof', 'useFormulas', 'useStraightLines']);
      expect(guidanceOf(later.snapshot).evidenceChanged).toBe(true);
    });

    it.each<[string, Metadata | undefined, string]>([
      ['are all kept without any metadata', undefined, 'missing'],
      [
        'are all kept when one answer was made for an earlier approval of its unit',
        (unit) =>
          answer(
            unit,
            ['useFormulas'],
            unit.id === 'rule-2' ? { approvedSnapshotId: 'snap-old' } : {},
          ),
        'stale',
      ],
      [
        'are all kept when one answer does not say which revision it was made for',
        (unit) =>
          unit.id === 'rule-2' ? { status: 'none', tags: [] } : answer(unit, ['useFormulas']),
        'unbound',
      ],
    ])('%s, and stay kept on a resume', async (_name, given, reason) => {
      const item = `li-guidance-${reason}`;
      metadata = given;
      const first = await planned(item);
      expect(blocksOn(first.handed)).toHaveLength(17);
      expect(guidanceOf(first.snapshot)).toMatchObject({
        basis: 'fallback',
        uncertainUnits: expect.arrayContaining([{ unitId: 'rule-2', reason }]),
      });
      // Every unit is proved now. The plan was still made with the whole guidance.
      metadata = tagged({ 'rule-1': ['useFormulas'] });
      const second = await run({ item, resumeFailedAttemptId: first.id });
      expect(blocksOn(second.handed)).toHaveLength(17);
      expect(guidanceOf(second.snapshot).basis).toBe('fallback');
    });
  });

  it('keeps who wrote each outline across a resume, and counts what was really delivered', async () => {
    const item = 'li-origins';
    const plan: { bound: SceneOutline[] } = { bound: [] };
    // The saved plan holds one outline no recorded step explains.
    const first = await planned(item, plan, (outlines) => [
      ...outlines.slice(0, 2),
      { ...outlines[1]!, id: 'unexplained' },
      ...outlines.slice(2),
    ]);
    const ids = plan.bound.map(({ id }) => id);
    expect(countsOf(first.snapshot)).toMatchObject({
      authored: ids.length,
      insertedAttempts: 0,
      addedAfterPlanning: 0,
      origins: { planned: ids, inserted: {} },
    });
    expect(countsOf(first.snapshot)).not.toHaveProperty('delivered');

    let final: SceneOutline[] = [];
    const second = await run({
      item,
      resumeFailedAttemptId: first.id,
      there: async (execution, options) => {
        const { outlines } = options.correction.resumeOutlines!;
        expect(await options.correction.collectOutlineIssues!(outlines)).toEqual([]);
        final = options.correction.finalizeOutlines!(outlines);
        // The lesson loses its second quiz, and one attempt.
        const lost = ['quiz-lo-2', final.find(({ id }) => id.endsWith(ATTEMPT_OUTLINE_SUFFIX))!.id];
        return deliver(options, final, (outline) =>
          lost.includes(outline.id)
            ? null
            : outline.type === 'quiz'
              ? boundQuiz(execution, outline)
              : board(outline, 'نشرح الفكرة.'),
        );
      },
    });
    const attempts = final.map(({ id }) => id).filter((id) => !ids.includes(id));
    attempts.splice(attempts.indexOf('unexplained'), 1);
    expect(attempts.length).toBeGreaterThan(1);
    const counts = countsOf(second.snapshot);
    expect(counts.origins).toEqual({
      planned: ids,
      inserted: {
        unexplained: 'unknown',
        ...Object.fromEntries(attempts.map((id) => [id, 'attempt'])),
      },
    });
    expect(counts).toMatchObject({
      authored: ids.length + 1,
      insertedAttempts: attempts.length,
      added: { person: 0, unknown: 1 },
      delivered: {
        scenes: final.length - 2,
        // Without the quiz that has no Scene, which stays in the authored count of the plan.
        authored: ids.length,
        attempts: attempts.length - 1,
      },
    });
    expect(
      counts.delivered!.assessments.map(({ outlineId, status }) => [outlineId, status]),
    ).toContainEqual(['quiz-lo-2', 'dropped']);
    expect(counts.delivered!.assessments[0]).toMatchObject({
      outlineId: 'quiz-lo-1',
      status: 'delivered',
    });
  });

  /** The lesson with one check printed inside the passage of its second example. */
  const withEmbeddedCheck = (check: string) =>
    mathLesson({
      units: unitsOf().map((unit) =>
        unit.id === 'example-2' ? { ...unit, text: `${unit.text}\nتحقق من فهمك\n${check}` } : unit,
      ),
    });
  const CHECK = '2) اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.';

  /** A plan that forgot an episode, paused, then given it by a person who resumes the run. */
  async function corrected(item: string) {
    const { GenerationCorrectionRequiredError } =
      await import('@/lib/server/teaching-package/outline-correction');
    let whole: SceneOutline[] = [];
    const paused = await run({
      item,
      there: async (execution, options) => {
        const plan = planFor(execution.mathPlannerV3!);
        // The plan forgot the episode of the first example.
        const short = plan.filter(({ id }) => id !== 'u-example-1');
        whole = execution.assignPlanFields!(plan) as SceneOutline[];
        const outlines = execution.assignPlanFields!(short) as SceneOutline[];
        const diagnostics = await options.correction.collectOutlineIssues!(outlines);
        expect(diagnostics.length).toBeGreaterThan(0);
        throw new GenerationCorrectionRequiredError({
          phase: 'outline',
          outlines,
          courseTitle: null,
          languageDirective: '',
          diagnostics,
          repairs: [],
        });
      },
    });
    expect(paused.attempt.status).toBe('awaiting_admin_correction');

    const { applyCheckpointEdit, readCheckpoint } =
      await import('@/lib/persistence/generation-checkpoint');
    const { resumeGenerationAttempt } =
      await import('@/lib/server/teaching-package/generation-correction');
    const checkpoint = (await readCheckpoint(tx(), paused.id, { tenantId: TENANT }))!;
    // The editor's own write. It places a book slide after a slide only, so the operation is
    // recorded here as the plan review's is, on the episode the lesson needs.
    const edited = await applyCheckpointEdit(tx(), paused.id, {
      tenantId: TENANT,
      expectedRevision: checkpoint.revision,
      outlines: whole.map(
        (outline) => checkpoint.outlines.find(({ id }) => id === outline.id) ?? outline,
      ),
      diagnostics: [],
      repairs: [],
      logEntry: {
        event: 'edited',
        actorRef: 'admin-1',
        at: Date.now(),
        operations: [{ op: 'insert_book_slide', outlineId: 'u-rule-1', unitId: 'example-1' }],
        blockingCount: 0,
      },
      now: Date.now(),
    });
    await resumeGenerationAttempt(tx(), paused.id, {
      tenantId: TENANT,
      learningItem: { type: 'lesson', id: item },
      actorRef: 'admin-1',
      expectedRevision: edited!.revision,
      requestDigest: DIGEST,
    });
    return { paused, whole };
  }

  it('keeps an outline a person added in the correction theirs after the resume', async () => {
    const item = 'li-person';
    const { paused, whole } = await corrected(item);
    let issues: unknown;
    const { snapshot } = await run({
      item,
      again: paused.started,
      there: async (_execution, options) => {
        issues = await options.correction.collectOutlineIssues!(
          options.correction.resumeOutlines!.outlines,
        );
      },
    });
    expect(issues).toEqual([]);
    expect(countsOf(snapshot)).toMatchObject({
      authored: whole.length,
      addedAfterPlanning: 1,
      added: { person: 1, unknown: 0, refinement: 0, coverage_repair: 0 },
      origins: { inserted: { 'u-example-1': 'person' } },
    });
    expect(countsOf(snapshot).origins.planned).not.toContain('u-example-1');
  });

  it('refuses the resume of written Scenes too when the approved Skill no longer resolves', async () => {
    const item = 'li-scenes-skill-gone';
    const { paused } = await corrected(item);
    await db.query(
      `UPDATE teaching_package_generation_checkpoints SET phase = 'scenes' WHERE attempt_id = $1`,
      [paused.id],
    );
    handoff.mockClear();
    const skills = await import('@/lib/server/teaching-package/skill-policy');
    vi.spyOn(skills, 'resolveFlowSkillPolicies').mockReturnValue(new Map());
    const { attempt } = await run({ item, again: paused.started });
    expect(handoff).not.toHaveBeenCalled();
    expect(attempt).toMatchObject({ status: 'failed', error_code: 'MATH_PLANNER_INELIGIBLE' });
    expect(attempt.error).toContain('(skill_definitions)');
  });

  it('saves who wrote a repaired episode before the plan pauses, and asks for it without a private reference', async () => {
    const reference = 'q9-0123456789';
    const sent: string[] = [];
    let open: string[] = [];
    const { snapshot } = await run({
      there: async (execution, options) => {
        const plan = planFor(execution.mathPlannerV3!);
        const forgotten = plan.find(({ id }) => id === 'u-example-1')!;
        // One episode is missing, and the ones beside the gap still name a reference.
        const short = plan
          .filter(({ id }) => id !== forgotten.id)
          .map((outline) =>
            outline.type === 'quiz' ? outline : { ...outline, title: `عنوان [${reference}]` },
          );
        const outlines = execution.assignPlanFields!(short) as SceneOutline[];
        const blocking = await options.correction.collectOutlineIssues!(outlines);
        const repaired = await options.correction.repairOutlines!(
          outlines,
          blocking,
          async (system, user) => {
            sent.push(system, user);
            const { teachingSkills: _skills, order: _order, ...episode } = forgotten;
            return JSON.stringify({ languageDirective: 'ar', outlines: [episode] });
          },
        );
        expect(repaired!.outlines).toHaveLength(outlines.length + 1);
        // The binding is still open, so the pipeline pauses here and nothing later runs.
        open = repaired!.blocking.map(({ code }) => code);
      },
    });
    expect(open).toContain('ASSESSMENT_BINDING_INVALID');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join('\n')).toContain('عنوان [ref]');
    expect(sent.join('\n')).not.toContain(reference);
    expect(Object.values(countsOf(snapshot).origins.inserted)).toEqual(['coverage_repair']);
    expect(countsOf(snapshot).added).toMatchObject({ coverage_repair: 1, unknown: 0, person: 0 });
  });

  it('offers a check printed inside another passage to the board as a check, for its one episode', async () => {
    lesson = withEmbeddedCheck(CHECK);
    const { handed, snapshot } = await planned();
    const episode = (id: string, teachingRole: string) =>
      ({
        id,
        type: 'whiteboard-episode',
        teachingRole,
        sourceContentUnitIds: ['example-2'],
      }) as unknown as SceneOutline;
    const plan = [episode('idea', 'explanation'), episode('example', 'worked_example')];
    expect(handed!.embeddedCheckUnitsOf!(plan[1]!, plan)).toEqual([
      {
        id: 'example-2',
        text: expect.stringContaining('ميله 4 ومقطعه 6'),
        subtype: 'CHECK_UNDERSTANDING',
      },
    ]);
    expect(handed!.embeddedCheckUnitsOf!(plan[0]!, plan)).toEqual([]);
    expect(snapshot.mathPlannerAssessment).toMatchObject({
      embeddedHolds: expect.arrayContaining([expect.objectContaining({ unitId: 'example-2' })]),
    });
  });

  it('refuses it when what the check needs to be asked is not proved', async () => {
    lesson = withEmbeddedCheck('2) أوجد ميل المستقيم الموضح في الشكل المجاور.');
    expect(lesson.projection.unboundHoldUnitIds).toEqual(['example-2']);
    const { attempt } = await run();
    expect(handoff).not.toHaveBeenCalled();
    expect(attempt.error_code).toBe('MATH_PLANNER_INELIGIBLE');
    expect(attempt.error).toContain('embedded_check_without_hold: example-2');
  });

  describe('what the finished lesson holds', () => {
    /** One whole lesson. `stop` is what its board does after the embedded check is shown. */
    const finished = (stop: unknown[], dropped: string[] = []) => {
      lesson = withEmbeddedCheck(CHECK);
      return run({
        there: async (execution, options) => {
          const plan = planFor(execution.mathPlannerV3!).map((outline) =>
            outline.id === 'u-rule-2'
              ? { ...outline, prerequisiteQuizOutlineIds: ['quiz-lo-1'] }
              : outline,
          );
          const outlines = options.correction.finalizeOutlines!(
            await readPlan(execution, options, plan),
          ).map((outline) =>
            dropped.includes(outline.id)
              ? {
                  ...outline,
                  checkQuizDropped: { sceneId: `scene-${outline.id}`, reason: 'unkeyed' },
                }
              : outline,
          ) as SceneOutline[];
          return deliver(options, outlines, (outline) =>
            dropped.includes(outline.id)
              ? null
              : outline.type === 'quiz'
                ? boundQuiz(execution, outline)
                : outline.id === 'u-example-2'
                  ? board(outline, CHECK, stop, 'ص = 4س + 6')
                  : checkOf(outline)
                    ? board(
                        outline,
                        checkOf(outline)!.text,
                        PAUSE,
                        'نرجع لقاعدة الدرس ونطبقها على المعطيات.',
                      )
                    : board(
                        outline,
                        lesson.units.find((u) => String(u.id) === outline.id.slice(2))?.text ??
                          'نشرح الفكرة.',
                      ),
          );
        },
      });
    };
    /** The printed check an episode of its own sets: its board gives the learner a turn too. */
    const checkOf = ({ id }: SceneOutline) =>
      lesson.projection.embeddedHolds.find(({ own, unitId }) => own && id === `u-${unitId}`);
    /** What is recorded of the check the example prints. */
    const holdOf = (snapshot: Record<string, unknown>) =>
      (
        snapshot.mathPlannerAssessment as { embeddedHoldStatus?: { unitId: string }[] }
      ).embeddedHoldStatus?.filter(({ unitId }) => unitId === 'example-2');
    const plannerWarnings = (snapshot: Record<string, unknown>) =>
      ((snapshot.planWarnings ?? []) as { code: string; outlineId?: string }[])
        .filter(({ code }) => /^(?:QUIZ_|EMBEDDED_CHECK_)/.test(code))
        .map(({ code, outlineId }) => [code, outlineId]);
    const PAUSE = [{ id: 'stop', type: 'pause', purpose: 'thinking', resume: 'learner' }];
    /** What a person is asked to have written again, when the run stopped before delivery. */
    const pausedOn = async (id: string) => {
      const { rows } = await db.query<{
        phase: string;
        diagnostics: { code: string; outlineId?: string; message: string }[];
      }>('SELECT * FROM teaching_package_generation_checkpoints WHERE attempt_id = $1', [id]);
      return rows[0] && { phase: rows[0].phase, ...pendingOf(rows[0].diagnostics) };
    };
    const pendingOf = (diagnostics: { outlineId?: string; message: string }[]) => ({
      pending: diagnostics.map(({ outlineId }) => outlineId),
      reasons: diagnostics.map(({ message }) => /^\w+/.exec(message)?.[0]),
    });

    it('is not delivered when the board never stops on the check and an episode waits for a lost quiz', async () => {
      const { id, attempt, snapshot } = await finished([], ['quiz-lo-1']);
      expect(holdOf(snapshot)).toEqual([
        expect.objectContaining({
          unitId: 'example-2',
          outlineId: 'u-example-2',
          status: 'not_held',
        }),
      ]);
      expect(countsOf(snapshot).delivered!.assessments[0]).toMatchObject({ status: 'dropped' });
      expect(attempt.status).not.toBe('succeeded');
      // The Scenes that settle it: the lost quiz, not the episode that waits, and the board.
      expect(await pausedOn(id)).toEqual({
        phase: 'scenes',
        pending: ['quiz-lo-1', 'u-example-2'],
        reasons: ['QUIZ_GATE_NOT_DELIVERED', 'EMBEDDED_CHECK_NOT_HELD'],
      });
    });

    it('is delivered with a warning when the pause is there and no answer can be graded', async () => {
      const { id, attempt, snapshot } = await finished(PAUSE);
      expect(holdOf(snapshot)).toEqual([
        expect.objectContaining({ unitId: 'example-2', status: 'stopped' }),
      ]);
      expect(await pausedOn(id)).toBeUndefined();
      expect(attempt.error).toBeNull();
      expect(plannerWarnings(snapshot)).toEqual([['EMBEDDED_CHECK_UNGRADED', 'u-example-2']]);
    });
  });

  describe('the notes written for a slide', () => {
    /** The same plan through the runner's own refinement, with the label and without it. */
    const refined = async (version: string) => {
      vi.stubEnv(MATH_PLANNER_VERSION_ENV, version);
      // Its first key concept carries the book's own box title.
      lesson = mathLesson({
        units: unitsOf().map((unit) =>
          unit.id === 'rule-1' ? { ...unit, text: `مفهوم أساسي\n${unit.text}` } : unit,
        ),
      });
      const result: { before: SceneOutline[]; after: SceneOutline[] } = { before: [], after: [] };
      await run({
        there: async (execution, options) => {
          result.before = execution.assignPlanFields!(
            planFor(lesson.projection.input),
          ) as SceneOutline[];
          await options.correction.collectOutlineIssues!(result.before);
          result.after =
            (await options.correction.refineOutlines!(result.before, noModel)) ?? result.before;
        },
      });
      // Both notes have something to say about this lesson: a key concept with an official
      // title, and a first use of it that is no definition.
      const texts = new Map(lesson.units.map(({ id, text }) => [id, text]));
      expect(keyConceptTitles(lesson.book.units, texts).has('rule-1')).toBe(true);
      expect(
        bookPartPlacementWarnings(result.after, lesson.book)
          .filter(({ code }) => code === DEFINITION_NOT_FIRST)
          .map(({ outlineId }) => outlineId),
      ).toContain('u-rule-1');
      return result;
    };
    const wordsOf = (outlines: SceneOutline[]) =>
      outlines.map(({ id, title, description }) => [id, title, description]);

    it('never reach an episode the mathematics Planner wrote', async () => {
      const { before, after } = await refined(MATH_PLANNER_V3);
      expect(new Map(wordsOf(after).map((row) => [row[0], row]))).toEqual(
        new Map(wordsOf(before).map((row) => [row[0], row])),
      );
    });

    it('still reach the same plan without the label', async () => {
      const { after } = await refined('');
      expect(after.find(({ id }) => id === 'u-rule-1')!.description).toContain(
        DEFINITION_FIRST_NOTE,
      );
    });
  });
});
