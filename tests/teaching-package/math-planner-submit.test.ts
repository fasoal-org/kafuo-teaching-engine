// Planner V3 (22 Dec 2026): Submit reads what a labelled lesson owes from its live Scenes, on
// real rows, and refuses what is missing. What the run dropped and recorded is a warning a
// person accepts. No model is called.
import { auditedQuestionDigest } from '@/lib/server/teaching-package/math-planner-counts';
import { PGlite } from '@electric-sql/pglite';
import { MATH_PLANNER_V3 } from '@openmaic/generation';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  readVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { resolveVersionWarnings } from '@/lib/server/teaching-package/gate-warning-sources';
import type { WarningAcceptanceRef } from '@/lib/server/teaching-package/gate-warnings';
import { submitBlockers, submitForReview } from '@/lib/server/teaching-package/lifecycle';
import { insertAttemptQuizzes } from '@/lib/server/teaching-package/attempt-quizzes';
import { createMathPlannerAssessments } from '@/lib/server/teaching-package/math-planner-assessment';
import { sealedDuties } from '@/lib/server/teaching-package/math-planner-evidence';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { runPackageReview } from '@/lib/server/teaching-package/package-review';
import { insertQueuedReview } from '@/lib/server/teaching-package/package-review-store';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type {
  GenerationInputSnapshot,
  SourceVisualManifestEntry,
} from '@/lib/types/teaching-package';
import { makeDocument, makeOutline } from '../agent-runtime/_stage-fixtures';
import { lessonUnits, mathLesson, teachingModel } from '../fixtures/math-planner-lesson';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';

const TENANT = 'tenant-test';
const STAGE = 'stage-planner-submit';
const VERSION = 'tpv-planner-submit';
const ATTEMPT = 'tpa-planner-submit';

// The third check is set on a figure of its own, so one bound question needs its image.
const FIGURE = {
  id: 'src-1',
  sha256: 'f'.repeat(64),
  sourceContentUnitIds: ['check-3'],
};
const LESSON = mathLesson({
  units: lessonUnits().map((unit) =>
    unit.id === 'check-3'
      ? { ...unit, text: '3) اكتب معادلة المستقيم في الشكل المجاور إذا كان ميله 7 ومقطعه 9.' }
      : unit,
  ),
  figures: [FIGURE] as never,
  // No run offers such an item today: a quiz has no place for a picture. The evidence of one is
  // judged here all the same, for the day it has.
  quizShowsFigures: true,
});
const MANIFEST = [
  {
    ...FIGURE,
    contentResourceId: 'cs-1',
    pageNumber: 1,
    mimeType: 'image/png',
    servingPath: '/x.png',
  },
] as SourceVisualManifestEntry[];

// ── The lesson as its run leaves it ─────────────────────────────────────────────────

const { pools } = LESSON.projection;
const recordOf = (objective: number, name: string) =>
  pools.objectives[objective]!.records.find(
    ({ identity }) => (identity.kind === 'item' ? identity.label : identity.kind) === name,
  )!;
const stageAt = (flowIndex: number) => ({ key: LESSON.flow[flowIndex]!.stage, flowIndex });
const episode = (id: string, flowIndex: number, teachingRole: string, units: string[]) =>
  ({
    id,
    type: 'whiteboard-episode',
    title: id,
    description: '',
    keyPoints: ['فكرة'],
    order: 0,
    teachingRole,
    predecessorEpisodeIds: [],
    teachingStage: stageAt(flowIndex),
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
    sourceContentUnitIds: [...new Set(records.flatMap(({ unitIds }) => unitIds))],
    quizConfig: { questionCount: records.length, difficulty: 'medium', questionTypes: ['single'] },
  }) as SceneOutline;

const assessments = createMathPlannerAssessments(pools);
const PLANNED = assessments.bind([
  episode('open', 0, 'orientation', ['rule-1']),
  episode('teach-1', 1, 'explanation', ['rule-1']),
  episode('example-1', 1, 'worked_example', ['example-1']),
  episode('check-1', 1, 'check_understanding', ['check-1']),
  episode('solve-1', 1, 'worked_example', ['check-1']),
  quiz('quiz-1', 2, [recordOf(0, '7'), recordOf(0, '8')]),
  episode('teach-2', 3, 'explanation', ['rule-2']),
  episode('example-2', 3, 'worked_example', ['example-2']),
  episode('check-2', 3, 'check_understanding', ['check-2']),
  episode('solve-2', 3, 'worked_example', ['check-2']),
  // The third check's title is a unit of its own: the run cites the two together.
  episode('check-3', 3, 'check_understanding', ['heading-3', 'check-3']),
  episode('solve-3', 3, 'worked_example', ['heading-3', 'check-3']),
  quiz('quiz-2', 4, [recordOf(1, '3')]),
  {
    ...episode('teach-3', 5, 'explanation', ['rule-3']),
    prerequisiteQuizOutlineIds: ['quiz-1'],
  },
  episode('example-3', 5, 'worked_example', ['example-3']),
  episode('group-1', 5, 'worked_example', ['practice-1']),
  quiz('quiz-3', 6, [recordOf(2, 'concept')]),
]);
/** With the learner's attempt before the group, as the engine itself puts it. */
const OUTLINES = insertAttemptQuizzes(PLANNED, LESSON.input.book as never, {
  unitTexts: LESSON.evidence.unitTexts,
  exerciseSlideQuestions: [{ 'practice-1': [1, 2, 3] }],
  bookTextOnly: true,
  inlineQuestions: true,
  lessonBudget: true,
  oneSlideChecks: true,
});
const GROUP_ATTEMPT = OUTLINES.find(({ id }) => id === 'group-1-attempt')!;

const choice = (question: string, right: string, ...wrong: string[]) => ({
  id: `q-${question.length}-${right}`,
  type: 'single',
  question,
  options: [right, ...wrong].map((label, index) => ({ value: 'ABCD'[index]!, label })),
  answer: ['A'],
});
const slope = (points: string, right = '3', wrong = '4') =>
  choice(`أوجد ميل المستقيم المار بالنقطتين ${points}`, right, wrong, '5');
/** An exercise of the group in the book's own words, as the server puts them on a quiz. */
const inPrint = (points: string) =>
  choice(`أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:\n${points}`, '3', '4', '5');
const SEVENTH = inPrint('(31, 33)، (32, 36)');
const EIGHTH = inPrint('(41, 43)، (42, 46)');
/** Item 7 in other words, which still ask it. */
const ANEW = slope('(31, 33)، (32, 36)');
const QUESTIONS: Record<string, object[]> = {
  'quiz-1': [SEVENTH, EIGHTH],
  'quiz-2': [
    choice('اكتب معادلة المستقيم في الشكل المجاور إذا كان ميله 7 ومقطعه 9.', 'ANSWER-3', 'y = 9'),
  ],
  'quiz-3': [choice('ما العلاقة بين ميلي مستقيمين متوازيين؟', 'الميل نفسه', 'الميلان مختلفان')],
  'group-1-attempt': GROUP_ATTEMPT.keyPoints!.map((point, index) =>
    index === 1 ? choice(point, '4', '3') : choice(point, '3', '4'),
  ),
};

const HOLD = {
  unitId: 'example-1',
  taskId: 'example-1#1',
  text: '1) أوجد ميل المستقيم المار بالنقطتين (51, 52)، (53, 58)',
};
const step = (id: string, say: string, text: string) => ({
  id,
  title: id,
  say,
  sentences: [{ id: `${id}-s`, text: say }],
  ops: [{ op: 'write', id: `${id}-w`, x: 100, y: 100, text }],
});

/** One live Scene of the plan entry. The example holds its own check unless told otherwise. */
function sceneOf(outline: SceneOutline, held: boolean): AppScene {
  const base = {
    id: `s-${outline.id}`,
    stageId: STAGE,
    outlineId: outline.id,
    type: outline.type,
    title: outline.title,
    order: outline.order,
    teachingStage: outline.teachingStage,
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
  const steps =
    outline.id === 'example-1'
      ? [
          step('ask', 'جربوا هذا السؤال قبل الحل.', HOLD.text),
          step('solve', 'الآن نحسب الميل.', '(58 - 52) / (53 - 51) = 3'),
        ]
      : [
          step(
            'only',
            'نشرح الفكرة.',
            /^(teach|example)-/.test(outline.id)
              ? (LESSON.evidence.unitTexts.get(String(outline.sourceContentUnitIds?.[0])) ??
                  outline.id)
              : outline.id,
          ),
        ];
  const [first, ...rest] = steps.map(({ id, say }) => ({
    id: `a-${id}`,
    type: 'speech',
    text: say,
  }));
  const pause = { id: 'a-pause', type: 'pause', purpose: 'thinking', resume: 'learner' };
  return {
    ...base,
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: { episodeId: outline.id, title: outline.title, lang: 'ar', steps },
    },
    actions: [first, ...(rest.length > 0 && held ? [pause] : []), ...rest],
  } as unknown as AppScene;
}

interface Case {
  label?: string | null;
  /** The live Scenes a person or a regeneration left. */
  scenes?: (scenes: AppScene[]) => AppScene[];
  held?: boolean;
  /** The quizzes the run dropped and recorded. */
  dropped?: string[];
  outlines?: (outlines: SceneOutline[]) => SceneOutline[];
  visuals?: SourceVisualManifestEntry[];
  /** What the saved record of the attempt lost since its run. */
  lost?: Record<string, unknown>;
}
const asks = (id: string, questions: object[]) => (scenes: AppScene[]) =>
  scenes.map((scene) =>
    scene.outlineId === id
      ? ({ ...scene, content: { type: 'quiz', questions } } as unknown as AppScene)
      : scene,
  );
const without = (id: string) => (scenes: AppScene[]) =>
  scenes.filter(({ outlineId }) => outlineId !== id);
/** One board that writes this text too, in a last step of its own, after a stop or not. */
const writes =
  (id: string, text: string, stops = false) =>
  (scenes: AppScene[]) =>
    scenes.map((scene) => {
      if (scene.outlineId !== id) return scene;
      const board = structuredClone(scene) as unknown as {
        content: { program: { steps: object[] } };
        actions: object[];
      };
      const say = 'ونكمل بمسألة أخرى.';
      board.content.program.steps.push(step('more', say, text));
      if (stops)
        board.actions.push({
          id: 'a-stop',
          type: 'pause',
          purpose: 'thinking',
          resume: 'learner',
        });
      board.actions.push({ id: 'a-more', type: 'speech', text: say });
      return board as unknown as AppScene;
    });

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

describe('Submit of a labelled lesson', () => {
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
    vi.stubEnv('DATABASE_URL', `postgres://planner-submit-${(counter += 1)}`);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });
  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  /** Save the Stage as a run, a person or a repair leaves it. */
  async function saveStage(given: Case = {}) {
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: qp(),
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    const dropped = given.dropped ?? [];
    const planned = OUTLINES.map((outline) =>
      dropped.includes(outline.id)
        ? { ...outline, checkQuizDropped: { reason: 'unverified_answer_key', sceneId: outline.id } }
        : outline,
    ) as SceneOutline[];
    const outlines = given.outlines ? given.outlines(planned) : planned;
    const written = planned
      .filter(({ id }) => !dropped.includes(id))
      .map((outline) => sceneOf(outline, given.held ?? true));
    const document = makeDocument(
      STAGE,
      'Planner',
      given.scenes ? given.scenes(written) : written,
      {
        ...makeOutline('planner'),
        outlines,
        sourceVisuals: given.visuals ?? MANIFEST,
      } as AppDocumentOutline,
    );
    await store.saveDocument({
      ...document,
      stage: { ...document.stage, language: 'ar-SA', teachingMode: 'whiteboard' } as never,
    });
  }

  async function seed(given: Case = {}) {
    await saveStage(given);
    const dropped = given.dropped ?? [];
    const learningItem = { type: 'lesson' as const, id: 'li-planner-submit' };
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
        ...(label ? { mathPlannerPromptVersion: label } : {}),
        mathPlannerAssessment: {
          ...assessments.record(),
          ...sealedDuties({ embeddedHolds: [HOLD], taskFigures: [] }),
          ...given.lost,
          bookUnits: { headingTasks: LESSON.projection.headingTasks },
        },
        // Who wrote each outline: only what the engine recorded as its own is an attempt.
        mathPlannerCounts: {
          origins: {
            planned: PLANNED.map(({ id }) => id),
            inserted: { [GROUP_ATTEMPT.id]: 'attempt' },
          },
        },
        ...(dropped.length > 0
          ? { droppedCheckQuizzes: dropped.map((outlineId) => ({ sceneId: outlineId, outlineId })) }
          : {}),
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

  const command = (acceptedWarnings: WarningAcceptanceRef[] = []) => ({
    tenantId: TENANT,
    versionId: VERSION,
    actorRef: 'teacher-1',
    acceptedWarnings,
  });
  /** A teacher's «as it is» on every warning the lesson has now. */
  async function accepted() {
    const version = (await readVersion(qp(), VERSION, { tenantId: TENANT }))!;
    return (await resolveVersionWarnings(qp(), version))
      .filter(({ gate }) => gate === 'submit')
      .map(
        ({ code, scope, accepterRole }, index): WarningAcceptanceRef => ({
          acceptanceId: `a-${index}`,
          code,
          scope,
          accepterRole,
        }),
      );
  }
  /** The refusal of Submit with every warning accepted, checked against the readiness read. */
  async function refused() {
    const acceptedWarnings = await accepted();
    const [first] = await submitBlockers(tx(), VERSION, TENANT, { acceptedWarnings });
    const error = await submitForReview(tx(), command(acceptedWarnings)).then(
      () => null,
      (thrown: unknown) => thrown as TeachingPackageError,
    );
    if (!error) {
      expect(first).toBeUndefined();
      return null;
    }
    expect(error).toBeInstanceOf(TeachingPackageError);
    expect(first).toEqual({ code: error.code, message: error.message, details: error.details });
    return error;
  }

  it('takes a whole lesson, a question on its own figure included', async () => {
    await seed();
    expect(await refused()).toBeNull();
    expect((await readVersion(qp(), VERSION, { tenantId: TENANT }))!.status).toBe('in_review');
  });

  it.each<[string, Case, string[], string[]]>([
    [
      'a quiz a question short',
      { scenes: asks('quiz-1', [SEVENTH]) },
      ['QUIZ_ITEM_MISSING', 'QUIZ_GATE_NOT_DELIVERED'],
      ['s-quiz-1'],
    ],
    [
      'a right question under a wrong key',
      { scenes: asks('quiz-1', [SEVENTH, slope('(41, 43)، (42, 46)', '4', '3')]) },
      ['QUIZ_ITEM_MISKEYED', 'QUIZ_GATE_NOT_DELIVERED'],
      ['s-quiz-1'],
    ],
    [
      'a book question in other words than the book’s',
      { scenes: asks('quiz-1', [ANEW, EIGHTH]) },
      ['QUIZ_QUESTION_REWORDED', 'QUIZ_GATE_NOT_DELIVERED'],
      ['s-quiz-1'],
    ],
    [
      'its questions in another order',
      { scenes: asks('quiz-1', [EIGHTH, SEVENTH]) },
      ['QUIZ_OUT_OF_ORDER', 'QUIZ_GATE_NOT_DELIVERED'],
      ['s-quiz-1'],
    ],
    [
      'a conceptual question on nothing the lesson teaches',
      { scenes: asks('quiz-3', [choice('ما عاصمة فرنسا؟', 'باريس', 'لندن')]) },
      ['QUIZ_ITEM_MISSING', 'QUIZ_QUESTION_FOREIGN'],
      ['s-quiz-3'],
    ],
    [
      'an example that no longer stops on its check',
      { held: false },
      ['EMBEDDED_CHECK_NOT_HELD'],
      ['s-example-1'],
    ],
    [
      'an attempt that lost an exercise of its group',
      { scenes: asks('group-1-attempt', QUESTIONS['group-1-attempt']!.slice(0, 2)) },
      ['ATTEMPT_QUESTION_MISSING'],
      ['s-group-1-attempt'],
    ],
    [
      'an attempt that asks what a quiz keeps for itself',
      { scenes: asks('group-1-attempt', [...QUESTIONS['group-1-attempt']!, ANEW]) },
      ['ATTEMPT_OTHER_ITEM'],
      ['s-group-1-attempt'],
    ],
    [
      'a board that solves an exercise before the quiz asks it as new',
      { scenes: writes('teach-1', `${ANEW.question}\n(36 - 33) / (32 - 31) = 3`) },
      ['QUIZ_ITEM_SHOWN_BEFORE'],
      ['s-teach-1'],
    ],
  ])('refuses %s, and names the slide to generate again', async (_name, given, codes, slides) => {
    await seed(given);
    const error = (await refused())!;
    expect(error).toMatchObject({
      code: 'SLIDES_NEED_REGENERATION',
      details: { reason: 'math_planner_delivery' },
    });
    const details = error.details as {
      findings: { code: string }[];
      slides: { sceneId: string }[];
    };
    expect(details.findings.map(({ code }) => code)).toEqual(codes);
    expect(details.slides.map(({ sceneId }) => sceneId)).toEqual(slides);
  });

  // A board that stops for the learner is only written again where the plan owes that stop.
  it.each([
    ['promises a new board where the plan owes the learner its turn', 'example-1', true],
    ['promises none for a stop the plan does not owe', 'teach-1', false],
  ])('%s', async (_name, id, isPromised) => {
    await seed({ scenes: writes(id, ANEW.question, !isPromised) });
    const error = (await refused())!;
    expect(error.details).toMatchObject({
      findings: [{ code: 'QUIZ_ITEM_SHOWN_BEFORE', sceneId: `s-${id}` }],
    });
    if (isPromised) expect(error.details).toMatchObject({ slides: [{ sceneId: `s-${id}` }] });
    else expect(error.details).not.toHaveProperty('slides');
  });

  it('says the whole sentence when no slide generated again settles it', async () => {
    await seed({ visuals: [] });
    const error = (await refused())!;
    // The figure the question was bound with is not what the Stage holds now.
    expect(error.details).toMatchObject({ findings: [{ code: 'QUIZ_EVIDENCE_CHANGED' }] });
    expect(error.details).not.toHaveProperty('slides');
    expect(error.message).toContain('فلا يمكن التحقق منه');
  });

  // Independent check of round 2: with the list of checks gone, an example without its pause
  // had no finding left.
  it.each([
    ['gone', undefined],
    ['emptied', []],
  ])('refuses a lesson whose record of its printed checks is %s', async (_name, embeddedHolds) => {
    await seed({ held: false, lost: { embeddedHolds } });
    const error = (await refused())!;
    expect(error.details).toMatchObject({
      reason: 'math_planner_delivery',
      findings: [{ code: 'LESSON_RECORD_CHANGED' }],
    });
    expect(error.message).toContain('فلا يمكن التحقق منها');
  });

  describe('a quiz that is not in the lesson', () => {
    it('is a warning when the run dropped and recorded it, and goes on once it is accepted', async () => {
      await seed({ dropped: ['quiz-3'] });
      const warnings = await accepted();
      expect(warnings.map(({ code }) => code)).toContain('QUIZ_DROPPED');
      const others = warnings.filter(({ code }) => code !== 'QUIZ_DROPPED');
      await expect(submitForReview(tx(), command(others))).rejects.toMatchObject({
        code: 'WARNING_ACCEPTANCE_REQUIRED',
        details: { warnings: [{ code: 'QUIZ_DROPPED' }] },
      });
      expect(await refused()).toBeNull();
    });

    it('is refused when an episode waits for it, recorded or not', async () => {
      await seed({ dropped: ['quiz-1'] });
      const error = (await refused())!;
      expect(error.details).toMatchObject({ findings: [{ code: 'QUIZ_GATE_NOT_DELIVERED' }] });
      expect(error.details).not.toHaveProperty('slides');
    });

    it('is refused when a person took it out, though its plan entry was marked', async () => {
      await seed({
        scenes: without('quiz-3'),
        outlines: (outlines) =>
          outlines.map((outline) => ({
            ...outline,
            ...(outline.id === 'quiz-3'
              ? { checkQuizDropped: { reason: 'unverified_answer_key', sceneId: 'x' } }
              : {}),
          })) as SceneOutline[],
      });
      expect(await refused()).not.toBeNull();
    });
  });

  it('cannot submit a greeting left in place of a cited explanation', async () => {
    await seed({
      scenes: (ss) =>
        ss.map((scene) => {
          if (scene.outlineId !== 'teach-3') return scene;
          const shortened = structuredClone(scene);
          (shortened.content as unknown as { program: { steps: object[] } }).program.steps = [
            step('only', 'مرحبا', 'مرحبا'),
          ];
          shortened.actions = [{ id: 'a-only', type: 'speech', text: 'مرحبا' }];
          return shortened;
        }),
    });
    expect(await refused()).toMatchObject({ details: { reason: 'math_planner_delivery' } });
  });

  it('cannot submit an unchecked concept even after accepting warnings', async () => {
    await seed({
      scenes: (ss) =>
        ss.map((z) => {
          if (z.outlineId !== 'quiz-3') return z;
          const changed = { ...z };
          delete changed.auditedQuestions;
          return changed;
        }),
    });
    expect(await refused()).toMatchObject({ details: { reason: 'math_planner_delivery' } });
  });
  it.each([
    ['the wrong key', { answer: ['B'] }],
    [
      'two equivalent options',
      {
        options: [
          { value: 'A', label: '3' },
          { value: 'B', label: '3' },
        ],
      },
    ],
    ['a contradictory explanation', { analysis: 'الميل يساوي 17 لأن 34 ÷ 2 = 17.' }],
  ] as const)('cannot submit an exercise with %s', async (_name, change) => {
    const [first, ...rest] = QUESTIONS['group-1-attempt']!;
    await seed({ scenes: asks('group-1-attempt', [{ ...first, ...change }, ...rest]) });
    expect(await refused()).toMatchObject({ details: { reason: 'math_planner_delivery' } });
  });

  // The safety of the third verdict: nobody proved the question, so a person has to take it.
  it('asks a person to accept a question nobody proved, and goes on only then', async () => {
    const unproved = choice(
      'لو توازى مستقيمان، فماذا تتوقع عن الميل نفسه لكل منهما؟',
      'لها الميل نفسه',
      'لا علاقة بين الميلين',
    );
    await seed({
      scenes: (scenes) =>
        asks('quiz-3', [unproved])(scenes).map((scene) =>
          scene.outlineId === 'quiz-3'
            ? { ...scene, auditedQuestions: [auditedQuestionDigest(unproved)] }
            : scene,
        ),
    });
    const warnings = await accepted();
    expect(warnings.map(({ code }) => code)).toContain('QUIZ_QUESTION_NOT_PROVED');
    const others = warnings.filter(({ code }) => code !== 'QUIZ_QUESTION_NOT_PROVED');
    await expect(submitForReview(tx(), command(others))).rejects.toMatchObject({
      code: 'WARNING_ACCEPTANCE_REQUIRED',
      details: { warnings: [{ code: 'QUIZ_QUESTION_NOT_PROVED' }] },
    });
    expect(await refused()).toBeNull();
    expect((await readVersion(qp(), VERSION, { tenantId: TENANT }))!.status).toBe('in_review');
  });

  it('judges a save that lands while the lesson is being judged', async () => {
    await seed();
    const acceptedWarnings = await accepted();
    const miskeyed = asks('quiz-1', [SEVENTH, slope('(41, 43)، (42, 46)', '4', '3')]);
    /** Submit, with this save right after the Stage was read for the judgement. */
    const submitDuring = async (save: () => Promise<void>) => {
      const query = pool.query.bind(pool);
      // The first read is for the marks of its slides, the second is the one that is judged.
      let reads = 0;
      let isSaved = false;
      pool.query = async (text, params) => {
        const result = await query(text, params);
        if (/^\s*SELECT[\s\S]*FROM document_outlines/u.test(text)) reads += 1;
        else if (reads === 2 && !isSaved && /teaching_package_/u.test(text)) {
          isSaved = true;
          await save();
        }
        return result;
      };
      const error = await submitForReview(tx(), command(acceptedWarnings)).then(
        () => null,
        (thrown: unknown) => thrown as TeachingPackageError,
      );
      pool.query = query;
      expect(isSaved).toBe(true);
      return error;
    };
    expect(await submitDuring(() => saveStage({ scenes: miskeyed }))).toMatchObject({
      code: 'SLIDES_NEED_REGENERATION',
      details: { reason: 'math_planner_delivery' },
    });
    expect((await readVersion(qp(), VERSION, { tenantId: TENANT }))!.status).toBe('draft');
    // A sound save in the same place costs one more judgement and nothing else.
    await saveStage();
    expect(await submitDuring(() => saveStage())).toBeNull();
    expect((await readVersion(qp(), VERSION, { tenantId: TENANT }))!.status).toBe('in_review');
  });

  it('judges none of this in a lesson without the label, whatever its attempt holds', async () => {
    await seed({ label: null, held: false, scenes: asks('quiz-1', [SEVENTH]) });
    const codes = (await accepted()).map(({ code }) => code);
    expect(codes.filter((code) => /QUIZ_|EMBEDDED_/u.test(code))).toEqual([]);
    // Today's rules alone: a title cited with its task is two checks there, as it always was.
    const blockers = await submitBlockers(tx(), VERSION, TENANT, {
      acceptedWarnings: await accepted(),
    });
    expect(blockers).toMatchObject([
      {
        code: 'ESSENTIAL_SECTION_UNCOVERED',
        details: { findings: [{ code: 'CHECKS_MERGED' }, { code: 'CHECKS_MERGED' }] },
      },
    ]);
  });

  it('refuses a label this build does not know before it judges anything', async () => {
    await seed({ label: 'later-planner', held: false });
    expect(await refused()).toMatchObject({
      code: 'STALE_STATE',
      details: { reason: 'math_planner_version_unknown' },
    });
  });

  describe('and the package review of the same lesson', () => {
    /** The review with its own readers. The reviewer finds nothing; `repair` is its fix loop. */
    async function reviewed(repair?: () => Promise<void>) {
      await insertQueuedReview(qp(), {
        id: 'tpr-planner',
        aggregate: { tenantId: TENANT, learningItem: { type: 'lesson', id: 'li-planner-submit' } },
        versionId: VERSION,
        attemptId: ATTEMPT,
        stageId: STAGE,
        subjectCode: 'MATH',
        now: 1,
      });
      const review = await runPackageReview('tpr-planner', {
        pool: tx(),
        workerId: 'w',
        loadFigures: async () => ({ figures: [], unreadable: [] }),
        callReviewer: async () => ({
          answer: { summary: 's', findings: [] },
          call: { provider: 'openai', modelString: 'fixture', usage: null },
        }),
        ...(repair && {
          nativeFixLoop: async ({ findings }) => {
            await repair();
            return { findings, fixes: [], requiresFreshReview: true };
          },
        }),
      });
      return review!.findings
        .filter(({ quizOf }) => quizOf !== undefined)
        .filter(({ severity }) => severity === 'high')
        .map(({ targetId, status }) => [targetId, status]);
    }

    it('states nothing grave of a whole lesson, a question on its own figure included', async () => {
      await seed();
      expect(await reviewed()).toEqual([]);
    });

    it('states what Submit refuses, quizzes, gates and pauses alike', async () => {
      await seed({ held: false, scenes: asks('quiz-1', [SEVENTH]) });
      expect(await reviewed()).toEqual([
        ['s-quiz-1', 'open'],
        ['s-teach-3', 'open'],
        ['s-example-1', 'open'],
      ]);
      expect(await refused()).not.toBeNull();
    });

    it('reads the Stage again after a repair that lost a pause and settled a quiz', async () => {
      await seed({ scenes: asks('quiz-3', [choice('ما عاصمة فرنسا؟', 'باريس', 'لندن')]) });
      expect(await reviewed(() => saveStage({ held: false }))).toEqual([
        ['s-quiz-3', 'fixed'],
        ['s-example-1', 'open'],
      ]);
    });
  });
});
