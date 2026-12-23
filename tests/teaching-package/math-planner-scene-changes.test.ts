// Planner V3 (23 Dec 2026): a Scene of a saved labelled lesson is taken away, edited or put in by
// the Agent API's own services, on real rows. A change that would leave the lesson short of what
// its plan owes is refused before anything is written, and every other one goes on as it did.
import { auditedQuestionDigest } from '@/lib/server/teaching-package/math-planner-counts';
import { PGlite } from '@electric-sql/pglite';
import { MATH_PLANNER_V3 } from '@openmaic/generation';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  readAllContentUnitsForVersion,
  readRetainedVersionContext,
  readVersionById,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import { runAgentOp, type AgentOp } from '@/lib/server/teaching-package/agent-ops';
import { insertAttemptQuizzes } from '@/lib/server/teaching-package/attempt-quizzes';
import { createMathPlannerAssessments } from '@/lib/server/teaching-package/math-planner-assessment';
import { readPlannerJudge } from '@/lib/server/teaching-package/math-planner-delivery';
import {
  boundQuizReferences,
  sealedDuties,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { bookQuestionOf } from '@/lib/server/teaching-package/math-planner-stem';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { insertGeneratedSlide } from '@/lib/server/teaching-package/scene-insertion';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type { GenerationInputSnapshot } from '@/lib/types/teaching-package';
import { makeDocument, makeOutline } from '../agent-runtime/_stage-fixtures';
import { lessonUnits, mathLesson, teachingModel } from '../fixtures/math-planner-lesson';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';

const TENANT = 'tenant-test';
const STAGE = 'stage-planner-changes';
const VERSION = 'tpv-planner-changes';
const ATTEMPT = 'tpa-planner-changes';
const UNKNOWN = 'kafuo.math-planner.v9';

/** Two pages no Scene teaches yet, so that a slide may be put in for each. */
const UNTAUGHT = { rule: 'rule-more', exercises: 'practice-more' };
const THIRD = 'اكتب معادلة المستقيم الذي ميله 7 ومقطعه 9.';
const LESSON = mathLesson({
  units: [
    // The third check is its question alone, which its quiz asks word for word.
    ...lessonUnits().map((unit) =>
      unit.id === 'check-3' ? { ...unit, text: `3) ${THIRD}` } : unit,
    ),
    {
      id: UNTAUGHT.rule,
      kind: 'KEY_CONCEPT',
      element: 'key_concept',
      part: 1,
      text: 'إشارة الميل\nالميل الموجب يعني مستقيما صاعدا.',
    },
    {
      id: UNTAUGHT.exercises,
      kind: 'PRACTICE',
      element: 'exercise',
      text: 'أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:\n21) (61, 63)، (62, 66)\n22) (71, 73)، (72, 76)',
    },
  ],
});

// ── The lesson as its run leaves it ─────────────────────────────────────────────────

const recordOf = (objective: number, name: string) =>
  LESSON.projection.pools.objectives[objective]!.records.find(
    ({ identity }) => (identity.kind === 'item' ? identity.label : identity.kind) === name,
  )!;
const stageAt = (flowIndex: number) => ({ key: LESSON.flow[flowIndex]!.stage, flowIndex });
const skillsAt = (flowIndex: number) => {
  const { required, allowed } = LESSON.flow[flowIndex]!.skillPolicy!;
  return { primary: required[0]?.skill ?? allowed[0]!, classification: 'instructional' };
};
const episode = (id: string, flowIndex: number, teachingRole: string, units: string[]) =>
  ({
    id,
    type: 'whiteboard-episode',
    title: id,
    description: 'غرض الحلقة',
    keyPoints: ['فكرة'],
    order: 0,
    teachingRole,
    predecessorEpisodeIds: [],
    narrationBeats: ['خطوة'],
    boardNeeds: ['رسم'],
    cameraNeeds: [],
    teachingStage: stageAt(flowIndex),
    teachingSkills: skillsAt(flowIndex),
    sourceContentUnitIds: units,
  }) as unknown as SceneOutline;
const quiz = (id: string, flowIndex: number, records: ReturnType<typeof recordOf>[]) =>
  ({
    id,
    type: 'quiz',
    title: id,
    description: '',
    keyPoints: records.map(({ ref }) => `[${ref}] هدف السؤال`),
    order: 0,
    teachingStage: stageAt(flowIndex),
    teachingSkills: skillsAt(flowIndex),
    sourceContentUnitIds: [...new Set(records.flatMap(({ unitIds }) => unitIds))],
    quizConfig: { questionCount: records.length, difficulty: 'medium', questionTypes: ['single'] },
  }) as unknown as SceneOutline;

const assessments = createMathPlannerAssessments(LESSON.projection.pools);
const PLANNED = assessments.bind([
  episode('open', 0, 'orientation', ['rule-1']),
  episode('teach-1', 1, 'explanation', ['rule-1']),
  episode('example-1', 1, 'worked_example', ['example-1']),
  quiz('quiz-1', 2, [recordOf(0, '7'), recordOf(0, '8')]),
  episode('teach-2', 3, 'explanation', ['rule-2']),
  episode('example-2', 3, 'worked_example', ['example-2']),
  quiz('quiz-2', 4, [recordOf(1, '3')]),
  episode('teach-3', 5, 'explanation', ['rule-3']),
  episode('group-1', 5, 'worked_example', ['practice-1']),
  episode('group-2', 5, 'worked_example', ['practice-1']),
  quiz('quiz-3', 6, [recordOf(2, 'concept')]),
]);
/** Each group with the learner's attempt before it, as the engine itself puts it. */
const OUTLINES = insertAttemptQuizzes(PLANNED, LESSON.input.book as never, {
  unitTexts: LESSON.evidence.unitTexts,
  exerciseSlideQuestions: [{ 'practice-1': [1, 2, 3] }, { 'practice-1': [4, 5, 6] }],
  bookTextOnly: true,
  inlineQuestions: true,
  lessonBudget: true,
  oneSlideChecks: true,
});
const ATTEMPTS = ['group-1-attempt', 'group-2-attempt'];
const pointsOf = (id: string) => OUTLINES.find((outline) => outline.id === id)!.keyPoints!;

const choice = (id: string, question: string, right: string, ...wrong: string[]) => ({
  id,
  type: 'single',
  question,
  options: [right, ...wrong].map((label, index) => ({ value: 'ABCD'[index]!, label })),
  answer: ['A'],
  analysis: 'نقسم التغير الرأسي على الأفقي.',
});
const SEVENTH = '(31, 33)، (32, 36)';
const QUESTIONS: Record<string, object[]> = {
  // Items 7 and 8, in the book's own words.
  'quiz-1': boundQuizReferences(
    assessments.record().bindings.find(({ outlineId }) => outlineId === 'quiz-1'),
    LESSON.evidence,
  ).map((reference, index) =>
    choice(`q-${7 + index}`, bookQuestionOf(reference, LESSON.evidence)!, '3', '4', '5'),
  ),
  // The guide's own answer of it.
  'quiz-2': [choice('q-3', THIRD, 'ANSWER-3', 'y = 9')],
  'quiz-3': [
    choice('q-c', 'ما العلاقة بين ميلي مستقيمين متوازيين؟', 'الميل نفسه', 'الميلان مختلفان'),
  ],
  ...Object.fromEntries(
    ATTEMPTS.map((id) => [
      id,
      pointsOf(id).map((point, index) =>
        id === 'group-1-attempt' && index === 1
          ? choice(`${id}-${index + 1}`, point, '4', '3')
          : choice(`${id}-${index + 1}`, point, '3', '4'),
      ),
    ]),
  ),
};

/** One live Scene of a plan entry. A board writes this text, in one step. */
function sceneOf(
  outline: SceneOutline,
  ink = /^(teach|example)-/.test(outline.id)
    ? (LESSON.evidence.unitTexts.get(String(outline.sourceContentUnitIds?.[0])) ?? outline.id)
    : outline.id,
): AppScene {
  const base = {
    id: `s-${outline.id}`,
    stageId: STAGE,
    outlineId: outline.id,
    type: outline.type,
    title: outline.title,
    order: outline.order,
    teachingStage: outline.teachingStage,
    teachingSkills: outline.teachingSkills,
    sourceContentUnitIds: outline.sourceContentUnitIds,
    createdAt: 1,
    updatedAt: 1,
  };
  if (outline.type === 'quiz')
    return {
      ...base,
      ...(outline.id === 'quiz-3'
        ? { auditedQuestions: QUESTIONS[outline.id]!.map(auditedQuestionDigest) }
        : {}),
      content: { type: 'quiz', questions: QUESTIONS[outline.id] },
      actions: [],
    } as unknown as AppScene;
  const say = 'نشرح الفكرة.';
  const steps = [
    {
      id: 'only',
      title: 'only',
      say,
      sentences: [{ id: 'only-s', text: say }],
      ops: [{ op: 'write', id: `${outline.id}-w`, x: 100, y: 100, text: ink }],
    },
  ];
  return {
    ...base,
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: { episodeId: outline.id, title: outline.title, lang: 'ar', steps },
    },
    actions: [{ id: `a-${outline.id}`, type: 'speech', text: say }],
  } as unknown as AppScene;
}

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

interface Case {
  /** The attempt's Planner label; `null` for a lesson of today's Planner. */
  label?: string | null;
  scenes?: (scenes: AppScene[]) => AppScene[];
}

describe('a change of a saved labelled lesson', () => {
  let db: PGlite;
  let pool: PGlitePool;
  let counter = 0;
  const qp = () => pool as never;
  const tx = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
    vi.stubEnv('DATABASE_URL', `postgres://planner-changes-${(counter += 1)}`);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });
  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  const store = () =>
    createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: qp(),
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });

  async function seed(given: Case = {}) {
    const written = OUTLINES.map((outline) => sceneOf(outline));
    const document = makeDocument(
      STAGE,
      'Planner',
      given.scenes ? given.scenes(written) : written,
      { ...makeOutline('planner'), outlines: OUTLINES } as AppDocumentOutline,
    );
    await store().saveDocument({
      ...document,
      stage: {
        ...document.stage,
        language: 'ar-SA',
        subjectCode: 'MATH',
        teachingMode: 'whiteboard',
      } as never,
    });
    const learningItem = { type: 'lesson' as const, id: 'li-planner-changes' };
    const aggregate = { tenantId: TENANT, learningItem };
    const label = given.label === undefined ? MATH_PLANNER_V3 : given.label;
    await insertVersion(qp(), {
      id: VERSION,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: STAGE,
      currentAttemptId: ATTEMPT,
      teachingModel,
      teachingMode: 'whiteboard',
      now: 1,
    });
    await insertAttempt(qp(), {
      id: ATTEMPT,
      aggregate,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'kafuo',
      teachingModel,
      teachingSkillsContract: 'kafuo.teaching-skills.v1',
      inputSnapshot: {
        learningItem,
        teachingModel,
        learningObjectives: LESSON.objectives,
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'p',
        pdfContentSummary: null,
        requestedAt: 1,
        subjectCode: 'MATH',
        teachingFlow: LESSON.flow,
        bookStructure: LESSON.input.book,
        teacherGuide: LESSON.guide!,
        ...(label !== null ? { mathPlannerPromptVersion: label } : {}),
        mathPlannerAssessment: {
          ...assessments.record(),
          ...sealedDuties({ embeddedHolds: [], taskFigures: [] }),
          bookUnits: { headingTasks: LESSON.projection.headingTasks },
        },
        mathPlannerCounts: {
          origins: {
            planned: PLANNED.map(({ id }) => id),
            inserted: Object.fromEntries(ATTEMPTS.map((id) => [id, 'attempt'])),
          },
        },
      } as unknown as GenerationInputSnapshot,
      now: 1,
    });
    await upsertSourceContext(qp(), {
      tenantId: TENANT,
      attemptId: ATTEMPT,
      contentResourceId: 'cs-1',
      measuredSha256: 'a'.repeat(64),
      text: 'source',
      sourceKind: 'kafuo_normalized',
    });
    await upsertContentUnits(qp(), {
      tenantId: TENANT,
      attemptId: ATTEMPT,
      units: LESSON.units.map((unit, orderIndex) => ({
        unitId: unit.id,
        orderIndex,
        role: 'INSTRUCTIONAL',
        subtype: unit.subtype ?? null,
        title: null,
        normalizedText: unit.text,
      })) as never,
    });
  }

  /** What is stored, and the revision every write of the Stage moves. */
  async function stored() {
    const { rev } = await readStageFreshnessManifest(STAGE, qp());
    const document = (await store().loadDocument(STAGE))!;
    return { rev: Number(rev), scenes: document.scenes, ids: document.scenes.map(({ id }) => id) };
  }

  /** One operation of the Agent API, as its route runs it. */
  async function agent(op: AgentOp, body: Record<string, unknown>, dryRun = false) {
    const version = (await readVersionById(qp(), VERSION))!;
    return runAgentOp(
      op,
      { pool: tx(), version, tenantId: TENANT, actorRef: 'agent:1', dryRun } as never,
      { reason: 'شريحة مكررة', ...body, expectedRevision: (await stored()).rev },
    );
  }

  /** Refused, with the same words when it is only asked, and nothing of the lesson moved. */
  async function refuses(op: AgentOp, body: Record<string, unknown>, error: object) {
    const before = await stored();
    for (const dryRun of [true, false])
      await expect(agent(op, body, dryRun)).rejects.toMatchObject(error);
    expect(await stored()).toEqual(before);
  }

  const DEFECT = 'MATH_PLANNER_DEFECT_ADDED';
  const INELIGIBLE = 'MATH_PLANNER_INELIGIBLE';

  it('starts from a lesson that owes nothing', async () => {
    await seed();
    const scope = { tenantId: TENANT };
    const judge = await readPlannerJudge(
      qp(),
      (await readVersionById(qp(), VERSION))!,
      (await readRetainedVersionContext(qp(), VERSION, scope))!.inputSnapshot,
      (await readAllContentUnitsForVersion(qp(), VERSION, scope)).units,
      { outline: { outlines: OUTLINES }, language: 'ar-SA' },
    );
    expect(judge.defectsOf((await stored()).scenes).filter(({ blocking }) => blocking)).toEqual([]);
  });

  // ── The agent takes a duplicate away ──────────────────────────────────────────────

  const duplicate = { sceneId: 's-group-1-attempt', keepSceneId: 's-group-2-attempt' };

  it('keeps the attempt of one group, though the next group cites the same page', async () => {
    await seed();
    await refuses('delete', duplicate, {
      code: 'SCENE_NOT_DUPLICATE',
      details: { reason: 'lesson_plan_owes_it', failure: DEFECT, defects: ['ATTEMPT_MISSING'] },
    });
  });

  it('takes away a copy that the lesson owes to nobody', async () => {
    const copy = (scenes: AppScene[]) =>
      scenes.flatMap((scene) =>
        scene.outlineId === 'group-1-attempt' ? [scene, { ...scene, id: 's-copy' }] : [scene],
      );
    await seed({ scenes: copy });
    const { ids } = await stored();
    const body = { sceneId: 's-copy', keepSceneId: 's-group-1-attempt' };
    await expect(agent('delete', body, true)).resolves.toMatchObject({
      body: { status: 'would_delete' },
    });
    await expect(agent('delete', body)).resolves.toMatchObject({ body: { deleted: true } });
    expect((await stored()).ids).toEqual(ids.filter((id) => id !== 's-copy'));
  });

  it('takes away the same quiz as before in a lesson without the label', async () => {
    await seed({ label: null });
    await expect(agent('delete', duplicate)).resolves.toMatchObject({ body: { deleted: true } });
    expect((await stored()).ids).not.toContain('s-group-1-attempt');
  });

  it('changes nothing of a lesson whose label this build does not know', async () => {
    await seed({ label: UNKNOWN });
    await refuses('delete', duplicate, {
      code: 'SCENE_NOT_DUPLICATE',
      details: { failure: INELIGIBLE },
    });
    await refuses(
      'quiz-item-edit',
      { sceneId: 's-group-1-attempt', itemId: 'group-1-attempt-1', explanation: 'شرح آخر.' },
      { code: 'INVALID_REQUEST', details: { failure: INELIGIBLE } },
    );
  });

  // ── The agent edits a quiz ────────────────────────────────────────────────────────

  const item = { sceneId: 's-group-1-attempt', itemId: 'group-1-attempt-2' };
  const itemsOf = async (id: string) =>
    (
      (await stored()).scenes.find((scene) => scene.id === id)!.content as unknown as {
        questions: { id: string; question: string; analysis?: string }[];
      }
    ).questions;

  it.each<[string, AgentOp, Record<string, unknown>, string]>([
    ['takes an exercise out of an attempt', 'quiz-item-delete', item, 'ATTEMPT_QUESTION_MISSING'],
    [
      'takes a bound question out of a quiz',
      'quiz-item-delete',
      { sceneId: 's-quiz-1', itemId: 'q-8' },
      'QUIZ_ITEM_MISSING',
    ],
    [
      'turns an exercise of an attempt into one a quiz keeps for itself',
      'quiz-item-edit',
      { ...item, stem: `أوجد ميل المستقيم المار بالنقطتين ${SEVENTH}` },
      'ATTEMPT_OTHER_ITEM',
    ],
  ])('refuses an edit that %s', async (_name, op, body, defect) => {
    await seed();
    await refuses(op, body, {
      code: 'INVALID_REQUEST',
      details: {
        rule: 'lesson_plan_owes_it',
        failure: DEFECT,
        defects: expect.arrayContaining([defect]),
      },
    });
  });

  // ── What an edit makes wrong in a question that stays ─────────────────────────────

  const SUM = 'الإجابة هي 5 لأن 2 + 3 = 5.';
  const EDITS: Record<string, Record<string, unknown>> = {
    repeatedPractice: {
      sceneId: 's-group-1-attempt',
      itemId: 'group-1-attempt-1',
      options: [{ id: 'B', text: '3' }],
    },
    incorrectExplanation: {
      sceneId: 's-group-1-attempt',
      itemId: 'group-1-attempt-1',
      explanation: 'الميل يساوي 17 لأن 34 ÷ 2 = 17.',
    },
    wrongPractice: {
      sceneId: 's-group-1-attempt',
      itemId: 'group-1-attempt-1',
      correctOptionIds: ['B'],
    },
    contradiction: { sceneId: 's-quiz-1', itemId: 'q-8', explanation: SUM },
    reference: { ...item, explanation: `راجع ${recordOf(0, '7').ref}.` },
    // Its key stands on the independent solution of the question as it was written.
    concept: { sceneId: 's-quiz-3', itemId: 'q-c', explanation: 'لأن الميلين متساويان.' },
  };

  it.each<[string, string, string[]]>([
    ['a repeated right option in practice', 'repeatedPractice', ['ATTEMPT_KEY_UNVERIFIED']],
    ['a wrong practice explanation', 'incorrectExplanation', ['ATTEMPT_KEY_UNVERIFIED']],
    ['a wrong practice key', 'wrongPractice', ['ATTEMPT_KEY_UNVERIFIED']],
    ['an explanation of another task', 'contradiction', []],
    ['a private reference in an explanation', 'reference', ['PRIVATE_REFERENCE_SHOWN']],
    ['a conceptual question after its check', 'concept', ['QUIZ_CHECK_OUTDATED']],
  ])('refuses an edit that leaves %s', async (_name, edit, defects) => {
    await seed();
    await refuses('quiz-item-edit', EDITS[edit]!, {
      code: 'INVALID_REQUEST',
      details: { failure: DEFECT, defects: expect.arrayContaining(defects) },
    });
  });

  it('refuses a changed sign in a bound question, as before', async () => {
    await seed();
    const stem = 'أوجد ميل المستقيم المار بالنقطتين (-41, 43)، (42, 46)';
    await refuses(
      'quiz-item-edit',
      { sceneId: 's-quiz-1', itemId: 'q-8', stem },
      { code: 'INVALID_REQUEST', details: { rule: 'check_quiz_keys_verified_by_code' } },
    );
  });

  it('refuses another wrong text in a quiz that was wrong already', async () => {
    await seed({
      scenes: (scenes) =>
        scenes.map((scene) =>
          scene.outlineId === 'quiz-1'
            ? ({
                ...scene,
                content: {
                  type: 'quiz',
                  questions: [
                    QUESTIONS['quiz-1']![0],
                    choice('q-8', 'ما لون السماء؟', 'أزرق', 'أخضر'),
                  ],
                },
              } as unknown as AppScene)
            : scene,
        ),
    });
    const body = { sceneId: 's-quiz-1', explanation: 'شرح آخر.' };
    await refuses(
      'quiz-item-edit',
      { ...body, itemId: 'q-8' },
      { details: { failure: DEFECT, defects: ['QUIZ_QUESTION_FOREIGN'] } },
    );
    // The sound question beside it is judged on its own.
    await expect(agent('quiz-item-edit', { ...body, itemId: 'q-7' })).resolves.toMatchObject({
      body: { status: 'done' },
    });
  });

  it.each(Object.keys(EDITS))('makes the same edit without the label (%s)', async (edit) => {
    await seed({ label: null });
    await expect(agent('quiz-item-edit', EDITS[edit]!)).resolves.toMatchObject({
      body: { status: 'done' },
    });
  });

  it('lets an edit through that takes nothing the lesson owes', async () => {
    await seed();
    await expect(
      agent('quiz-item-edit', { ...item, explanation: 'شرح آخر.' }),
    ).resolves.toMatchObject({ body: { status: 'done' } });
    expect((await itemsOf(item.sceneId))[1]!.analysis).toBe('شرح آخر.');
  });

  it('lets an edit put right one of two exercises an attempt lost', async () => {
    const foreign = 'ما لون السماء؟';
    await seed({
      scenes: (scenes) =>
        scenes.map((scene) =>
          scene.outlineId === 'group-1-attempt'
            ? ({
                ...scene,
                content: {
                  type: 'quiz',
                  questions: QUESTIONS['group-1-attempt']!.map((entry, index) =>
                    index === 0
                      ? entry
                      : choice(`group-1-attempt-${index + 1}`, foreign, 'أزرق', 'أخضر'),
                  ),
                },
              } as unknown as AppScene)
            : scene,
        ),
    });
    const stem = pointsOf('group-1-attempt')[1]!;
    await expect(
      agent('quiz-item-edit', {
        ...item,
        stem,
        options: [
          { id: 'A', text: '4' },
          { id: 'B', text: '3' },
        ],
      }),
    ).resolves.toMatchObject({
      body: { status: 'done' },
    });
    expect((await itemsOf(item.sceneId))[1]!.question).toBe(stem);
  });

  it('edits the same quiz as before in a lesson without the label', async () => {
    await seed({ label: null });
    await expect(agent('quiz-item-delete', item)).resolves.toMatchObject({
      body: { deleted: true },
    });
    expect((await itemsOf(item.sceneId)).map(({ id }) => id)).not.toContain(item.itemId);
  });

  // ── A slide is put in for a page nobody teaches ───────────────────────────────────

  async function insert(
    unitId: string,
    [after, before]: [string, string],
    role: string,
    ink: string,
  ) {
    const { teachingStage } = OUTLINES.find(({ id }) => `s-${id}` === after)!;
    const written = vi.fn();
    const outcome = await insertGeneratedSlide(
      { tenantId: TENANT, versionId: VERSION, stageId: STAGE, learnerKey: 'learner-1' } as never,
      {
        unitIds: [unitId],
        afterSceneId: after,
        beforeSceneId: before,
        teachingStage: teachingStage!,
        instruction: '',
        reason: 'جزء ناقص من الدرس',
        idempotencyKey: `insert-${unitId}`,
      } as never,
      {
        pool: tx(),
        createRoute: (async () => ({
          aiCallFor: () => async () => {
            throw new Error('no model is called here');
          },
          assertAvailable: () => {},
          description: { mode: 'test' },
        })) as never,
        plan: (async ({ outlineId, order }: { outlineId: string; order: number }) => ({
          ok: true,
          repairs: [],
          calls: 1,
          outline: {
            ...episode(outlineId, teachingStage!.flowIndex, role, [unitId]),
            order,
          },
        })) as never,
        insert: (async ({ outline, newSceneId }: { outline: SceneOutline; newSceneId: string }) => {
          written();
          return { ok: true, scene: { ...sceneOf(outline, ink), id: newSceneId } };
        }) as never,
      },
    ).then(
      ({ body }) => ({ status: body.insertion.status }),
      (error: { code?: string; details?: object }) => ({
        code: error.code,
        details: error.details,
      }),
    );
    const { rows } = await db.query<{ status: string }>(
      'SELECT status FROM teaching_package_scene_insertions',
    );
    return { outcome, rows, written };
  }
  const RULE: [string, string] = ['s-teach-1', 's-example-1'];
  const GROUP: [string, string] = ['s-teach-3', 's-group-1-attempt'];
  const setsSeventh = `أوجد ميل المستقيم المار بالنقطتين ${SEVENTH}`;

  it.each<[string, Parameters<typeof insert>, string]>([
    [
      'sets a question of the quiz after it',
      [UNTAUGHT.rule, RULE, 'explanation', setsSeventh],
      'QUIZ_ITEM_SHOWN_BEFORE',
    ],
    [
      'owes its learner an attempt that no service can make',
      [UNTAUGHT.exercises, GROUP, 'explanation', 'نراجع الفكرة'],
      'ATTEMPT_MISSING',
    ],
  ])('does not put in a slide that %s', async (_name, given, defect) => {
    await seed();
    const before = await stored();
    const { outcome, rows } = await insert(...given);
    expect(outcome).toMatchObject({
      code: 'SCENE_CONTENT_GENERATION_FAILED',
      details: { failure: DEFECT, defects: [defect] },
    });
    expect(rows).toEqual([{ status: 'failed' }]);
    expect(await stored()).toEqual(before);
  });

  it('puts in a slide that only teaches its page', async () => {
    await seed();
    const { outcome } = await insert(UNTAUGHT.rule, RULE, 'explanation', 'الميل الموجب صاعد');
    expect(outcome).toEqual({ status: 'succeeded' });
    expect((await stored()).ids).toHaveLength(OUTLINES.length + 1);
  });

  it('puts in the same slide as before in a lesson without the label', async () => {
    await seed({ label: null });
    const { outcome } = await insert(UNTAUGHT.rule, RULE, 'explanation', setsSeventh);
    expect(outcome).toEqual({ status: 'succeeded' });
  });

  it('writes no slide into a lesson whose label this build does not know', async () => {
    await seed({ label: UNKNOWN });
    const before = await stored();
    const { outcome, rows, written } = await insert(UNTAUGHT.rule, RULE, 'explanation', 'فكرة');
    expect(outcome).toMatchObject({
      code: 'INSERTION_NOT_SUPPORTED',
      details: { failure: INELIGIBLE },
    });
    expect(written).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
    const [afterSceneId, beforeSceneId] = RULE;
    const asked = { unitIds: [UNTAUGHT.rule], afterSceneId, beforeSceneId, instruction: '' };
    await expect(agent('generate', asked, true)).rejects.toMatchObject({
      code: 'INSERTION_NOT_SUPPORTED',
      details: { failure: INELIGIBLE },
    });
    expect(await stored()).toEqual(before);
  });
});
