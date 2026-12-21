import { createHash } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { type SpeechAction, type WhiteboardEpisodeContent, type WhiteboardOp } from '@openmaic/dsl';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { describe, expect, it, vi } from 'vitest';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  listReviewEvents,
  readVersion,
  upsertContentUnits,
} from '@/lib/persistence/teaching-package';
import { WHITEBOARD_PREDECESSOR_CHANGED } from '@/lib/server/teaching-package/definition-verbatim-guard';
import { resolveVersionWarnings } from '@/lib/server/teaching-package/gate-warning-sources';
import type {
  ResolvedWarning,
  WarningAcceptanceRef,
} from '@/lib/server/teaching-package/gate-warnings';
import { approve, submitForReview } from '@/lib/server/teaching-package/lifecycle';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import {
  buildEditorGrantPayload,
  grantCookieValueForRedeem,
} from '@/lib/server/teaching-package/editor-grant';
import {
  encodeSceneRevs,
  EXPECTED_SCENE_REVS_HEADER,
} from '@/lib/server/teaching-package/revision-precondition-fence';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import {
  reviewBaselineOf,
  reviewInputDigest,
  reviewSlidesOf,
  teacherReviewSummary,
  sceneEditDigest,
  sceneToReviewSlide,
  slideInputDigest,
} from '@/lib/server/teaching-package/package-review-input';
import {
  renderBookBlock,
  renderSlidesBlock,
} from '@/lib/server/teaching-package/package-review-prompt';
import {
  claimReview,
  finishReview,
  insertQueuedReview,
} from '@/lib/server/teaching-package/package-review-store';
import {
  loadWhiteboardAcademicReviewSnapshot,
  runPackageReview,
} from '@/lib/server/teaching-package/package-review';
import {
  listScientificIssueReportsForVersion,
  persistScientificIssueReports,
} from '@/lib/server/teaching-package/scientific-issue-reports';
import {
  currentWhiteboardRenderedEvidence,
  whiteboardEvidenceInput,
} from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import {
  DERIVED_KEY_REVIEW,
  SYMBOL_REVIEW,
} from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import {
  WHITEBOARD_RENDER_DEFECT,
  WHITEBOARD_RENDER_EVIDENCE_MISSING,
} from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import type { WhiteboardAcademicReviewContext } from '@/lib/server/teaching-package/whiteboard-episode/review-projection';
import { makeScene, type AppScene } from '@/lib/types/stage';
import type { SceneOutline } from '@/lib/types/generation';
import { makeDocument, makeOutline, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { fixtureGeometry } from '../fixtures/whiteboard-episode/geometry';
import { cueRetimeScene, moveFixtureCue } from '../fixtures/whiteboard-episode/cue-retime';
import { orderSaveScene, swapFixtureOrder } from '../fixtures/whiteboard-episode/order-save';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';

const stageId = 'whiteboard-review';
const runtimeSha256 = 'a'.repeat(64);
const narration = 'Read the slope of the line.';
const approvedRef = '/api/classroom-media/whiteboard-review/media/source.png';
const foreignRef = '/api/classroom-media/other-stage/media/private.png';

function episode(
  id: string,
  order: number,
  ops: WhiteboardOp[],
  actions: AppScene['actions'] = [],
): AppScene {
  const content: WhiteboardEpisodeContent = {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: id,
      title: id,
      lang: 'en',
      steps: [
        {
          id: id + '-step',
          title: 'Observe',
          say: narration,
          sentences: [{ id: id + '-sentence', text: narration }],
          ops,
        },
      ],
    },
  };
  return makeScene(
    {
      id,
      stageId,
      outlineId: id,
      title: id,
      order,
      actions,
      sourceContentUnitIds: ['u-approved'],
      createdAt: 1,
      updatedAt: 1,
    },
    content,
  );
}

function planned(scene: AppScene, figures: string[] = []): SceneOutline {
  return {
    id: scene.id,
    order: scene.order,
    type: 'whiteboard-episode',
    title: scene.title,
    description: 'Explain slope from the source.',
    keyPoints: ['slope'],
    teachingRole: 'explanation',
    narrationBeats: ['Read the slope'],
    cameraNeeds: [],
    boardNeeds: [],
    sourceContentUnitIds: ['u-approved'],
    sourceFigureIds: figures,
    predecessorEpisodeIds: [],
  };
}

function action(episodeId: string): SpeechAction {
  return {
    id: 'native-narration',
    type: 'speech',
    text: narration,
    audioId: 'voiced-1',
    audioProvenance: {
      fingerprint: 'fp1:real-run-fingerprint',
      originalDigest: createHash('sha256').update(narration).digest('hex'),
      policyVersion: null,
      responseFormat: 'wav',
      providerId: 'fixture',
      modelId: 'pinned',
      voice: 'fixture-voice',
      speed: 1,
      preparedDigest: 'prepared',
      segments: 1,
      preparedChars: narration.length,
      originalChars: narration.length,
      warningCount: 0,
      generatedAt: '2026-11-01T00:00:00Z',
      reason: 'initial',
      measuredDurationMs: 650,
      episodeSegmentMap: {
        durationMs: 650,
        segments: [{ startMs: 0, endMs: 650, sentenceIds: [episodeId + '-sentence'] }],
      },
    },
  };
}

function quiz(order = 3): AppScene {
  return makeScene(
    {
      id: 'quiz',
      stageId,
      outlineId: 'quiz-outline',
      title: 'Check',
      order,
      actions: [],
      createdAt: 1,
      updatedAt: 1,
      sourceContentUnitIds: ['u-approved'],
    },
    {
      type: 'quiz',
      questions: [
        {
          id: 'slope-check',
          type: 'single',
          question: 'Which intercept is printed?',
          options: [
            { value: 'A', label: '3' },
            { value: 'B', label: '1' },
          ],
          answer: ['A'],
          analysis: 'The printed equation ends in +3.',
        },
      ],
    },
  );
}

const lead = episode('lead', 1, [
  { op: 'line', id: 'shared-axis', x1: 10, y1: 20, x2: 50, y2: 100 },
]);
const target = episode(
  'target',
  2,
  [
    { op: 'refer', ids: ['shared-axis'] },
    {
      op: 'equation',
      id: 'formula',
      latex: 'y=2x+1',
      x: 30,
      y: 55,
      cue: { sentenceId: 'target-sentence', text: 'slope' },
    },
    {
      op: 'widget',
      id: 'market',
      kind: 'supply-demand',
      params: { demandShift: 2 },
      expect: { price: 'up', quantity: 'up' },
    },
    {
      op: 'image',
      id: 'source-picture',
      src: approvedRef,
      alt: 'Textbook figure',
      x: 40,
      y: 70,
      w: 100,
      h: 110,
    },
    { op: 'image', id: 'unapproved-picture', src: foreignRef, x: 140, y: 70, w: 100, h: 110 },
  ],
  [action('target')],
);
const independent = episode('independent', 4, [
  { op: 'rect', id: 'own', x: 100, y: 100, w: 200, h: 220 },
]);

function reviewContext(scopes = [lead, target, independent]): WhiteboardAcademicReviewContext {
  return {
    stageId,
    runtimeSha256,
    outline: {
      ...makeOutline('native lesson'),
      outlines: scopes.map((scene) =>
        planned(scene, scene.id === target.id ? ['src-approved'] : []),
      ),
      sourceVisuals: [
        {
          id: 'src-approved',
          contentResourceId: 'pdf-1',
          pageNumber: 1,
          mimeType: 'image/png',
          sha256: 'b'.repeat(64),
          servingPath: approvedRef,
          sourceContentUnitIds: ['u-approved'],
        },
        {
          id: 'src-unapproved',
          contentResourceId: 'foreign',
          pageNumber: 1,
          mimeType: 'image/png',
          sha256: 'c'.repeat(64),
          servingPath: foreignRef,
          sourceContentUnitIds: ['foreign-unit'],
        },
      ],
    },
  };
}

function changeOp(scene: AppScene, index: number, edit: (op: WhiteboardOp) => void): AppScene {
  const copy = structuredClone(scene);
  const content = copy.content as WhiteboardEpisodeContent;
  edit(content.program.steps[0]!.ops[index]!);
  return copy;
}

function captured(scopes: AppScene[]): AppScene {
  const input = whiteboardEvidenceInput(stageId, target.id, scopes, runtimeSha256)!;
  const evidence = {
    inputDigest: input.inputDigest,
    runtimeSha256,
    captureStageRev: 1,
    captureSceneRev: 1,
    ...fixtureGeometry(input.prefix, input.inputDigest),
    lint: { hard: [], soft: [] },
  };
  return { ...target, visualValidation: { whiteboardEpisode: evidence } };
}

describe('native academic review projection', () => {
  it('presents native steps, actual board reads, rendered states, widget definitions and only approved source figures using the existing prompt', () => {
    const scenes = [lead, captured([lead, target]), quiz(), independent];
    const projected = reviewSlidesOf(scenes, reviewContext());
    const native = projected[1]!;
    const prompt = renderSlidesBlock(projected, undefined, { learnerFirst: true });
    expect(native.notYetSupported).toBeUndefined();
    expect(native.contentRole).toBe('explanation');
    expect(native.whiteboardEpisode).toMatchObject({
      runtimeSha256,
      rendered: { state: 'current', artifact: { snapshots: [{ stepId: 'target-step' }] } },
      widgets: [
        {
          kind: 'supply-demand',
          runtimeSha256,
          definition: expect.stringContaining('intersection'),
        },
      ],
      sourceFigures: [{ id: 'src-approved', unitIds: ['u-approved'] }],
      narration: {
        measuredSentences: {
          runs: [{ sentences: [{ sentenceId: 'target-sentence', source: 'segment', endMs: 650 }] }],
        },
        wordTiming: 'unqualified',
        operationTiming: 'unqualified',
      },
    });
    expect(prompt).toContain('LaTeX: y=2x+1');
    expect(prompt).toContain('"stepId":"target-step"');
    expect(prompt).toContain('"id":"shared-axis"');
    expect(prompt).toContain('src-approved');
    expect(prompt).toContain('type=quiz');
    expect(prompt).toContain('MARKED ANSWER: A');
    expect(prompt).not.toContain(foreignRef);
    expect(prompt).not.toContain(approvedRef);
    expect(prompt).not.toContain('src-unapproved');
    expect(prompt).not.toContain('voiced-1');
  });

  it('sends exact native speech and labels once, keeping partial or divergent evidence', () => {
    const label = 'example label';
    const scene = episode('compact', 1, [{ op: 'write', id: 'label', x: 25, y: 50, text: label }]);
    const slide = reviewSlidesOf([scene], reviewContext([scene]))[0]!;
    const block = renderSlidesBlock([slide]);
    expect(block.split(narration)).toHaveLength(2);
    expect(block.split(label)).toHaveLength(2);
    expect(block).toContain('sentences[].text as NARRATION');
    for (const row of slide.board!) expect(block).toContain(row);
    for (const fallback of [{ whiteboardInputPartial: true as const }, { board: ['incomplete'] }]) {
      const partial = renderSlidesBlock([{ ...slide, ...fallback }]);
      expect(partial).toContain('NARRATION:\n' + narration);
      expect(partial).toContain('VISIBLE TEXT:\n' + label);
    }
    const edited = renderSlidesBlock([
      { ...slide, narration: 'other narration', visibleText: 'other label' },
    ]);
    expect(edited).toContain('other narration');
    expect(edited).toContain('other label');
    expect(edited).toContain(narration);
  });

  it('updates the native academic scopes for geometry, a cue, measured audio, and only relevant predecessor reads', () => {
    const context = reviewContext();
    const original = [lead, target, independent];
    const baseline = reviewBaselineOf(original, context);
    const move = changeOp(target, 1, (op) => {
      if (op.op === 'equation') op.x += 10;
    });
    const cue = changeOp(target, 1, (op) => {
      op.cue = { sentenceId: 'target-sentence', text: 'line' };
    });
    const nextAudio = { ...action('target'), audioId: 'voiced-2' };
    const audio = { ...target, actions: [nextAudio] };
    const longer = action('target');
    longer.audioProvenance!.measuredDurationMs = 750;
    longer.audioProvenance!.episodeSegmentMap!.durationMs = 750;
    longer.audioProvenance!.episodeSegmentMap!.segments[0]!.endMs = 750;
    const timing = { ...target, actions: [longer] };
    const shiftedLead = changeOp(lead, 0, (op) => {
      if (op.op === 'line') op.x1 += 10;
    });
    for (const modified of [
      [lead, move, independent],
      [lead, cue, independent],
      [lead, audio, independent],
      [lead, timing, independent],
      [shiftedLead, target, independent],
    ]) {
      const revised = reviewBaselineOf(modified, context);
      expect(revised.digest).not.toBe(baseline.digest);
      expect(revised.slides.target).not.toBe(baseline.slides.target);
      expect(revised.slides.independent).toBe(baseline.slides.independent);
    }
    expect(sceneEditDigest(audio)).toBe(sceneEditDigest(target));
    expect(sceneEditDigest(timing)).toBe(sceneEditDigest(target));
    expect(sceneEditDigest(move)).not.toBe(sceneEditDigest(target));
    expect(sceneEditDigest(cue)).not.toBe(sceneEditDigest(target));
  });

  it('binds an episode review to the earlier board context of its declared predecessor', () => {
    const followUp = episode('follow-up', 3, [
      { op: 'rect', id: 'local-box', x: 30, y: 80, w: 60, h: 80 },
    ]);
    const scenes = [lead, target, followUp, independent];
    const context = reviewContext(scenes);
    context.outline!.outlines.find(({ id }) => id === followUp.outlineId)!.predecessorEpisodeIds = [
      target.id,
    ];
    const shiftedLead = changeOp(lead, 0, (op) => {
      if (op.op === 'line') op.x1 += 10;
    });
    const revised = [shiftedLead, target, followUp, independent];

    expect(slideInputDigest(followUp, context, revised)).not.toBe(
      slideInputDigest(followUp, context, scenes),
    );
    expect(slideInputDigest(independent, context, revised)).toBe(
      slideInputDigest(independent, context, scenes),
    );
  });

  it('marks stale or missing evidence and unverified voice windows unqualified', () => {
    const evidence = captured([lead, target]);
    const moved = changeOp(lead, 0, (op) => {
      if (op.op === 'line') op.y1 += 15;
    });
    const badAudio = {
      ...evidence,
      actions: [
        {
          ...action('target'),
          audioProvenance: {
            ...action('target').audioProvenance!,
            originalDigest: 'different-text',
          },
        },
      ],
    };
    const context = reviewContext();
    const review = sceneToReviewSlide(badAudio, context, [moved, badAudio]);
    expect(review.whiteboardEpisode).toMatchObject({
      rendered: { state: 'unqualified' },
      narration: { measuredSentences: null, wordTiming: 'unqualified' },
    });
    expect(review.board!.join(' ')).not.toContain('"bbox":[30,55');
    const edited = structuredClone(target);
    const program = (edited.content as WhiteboardEpisodeContent).program;
    program.steps[0]!.sentences[0]!.text = 'Read the intercept of the line.';
    program.steps[0]!.say = program.steps[0]!.sentences[0]!.text;
    program.steps[0]!.ops[1]!.cue!.text = 'intercept';
    const editedReview = sceneToReviewSlide(edited);
    expect(editedReview.whiteboardEpisode?.narration.measuredSentences).toBeNull();
    expect(editedReview.board).toContain('Stored speech actions: "Read the slope of the line."');
    expect(
      slideInputDigest(evidence, { ...context, runtimeSha256: 'e'.repeat(64) }, [lead, evidence]),
    ).not.toBe(slideInputDigest(evidence, context, [lead, evidence]));
  });

  it('marks over-budget board material partial while keeping its artifact identity', () => {
    const ops: WhiteboardOp[] = Array.from({ length: 13 }, (_, index) => ({
      op: 'write',
      id: 'long-' + index,
      text: 'source explanation '.repeat(56),
      x: 40,
      y: 40 + index * 50,
    }));
    const long = episode('long', 1, ops);
    const input = sceneToReviewSlide(long);
    expect(input.whiteboardInputPartial).toBe(true);
    expect(input.board).toContain(
      'Review input is partial because additional rows exceeded its limit.',
    );
    expect(input.whiteboardEpisode?.steps[0]?.ops).toHaveLength(13);
    const recovered = reviewSlidesOf([long], reviewContext([long]), true);
    expect(renderSlidesBlock(recovered)).toContain('long-12');
    expect(recovered[0]?.whiteboardInputPartial).toBe(true);
    expect(teacherReviewSummary('ok', recovered)).toBe('ok');
    expect(teacherReviewSummary('ok', [input])).toContain('راجع المشاهد 1');
    const changed = changeOp(long, 12, (op) => {
      if (op.op === 'write') op.text += 'amended';
    });
    expect(slideInputDigest(long)).not.toBe(slideInputDigest(changed));
  });

  it('preserves the legacy slide and quiz projection and digests even when native context is present', () => {
    const slide = makeSlideScene('slide', stageId, 1);
    const legacy = [slide, quiz()];
    const contextual = reviewSlidesOf(legacy, reviewContext());
    expect(contextual).toEqual(reviewSlidesOf(legacy));
    expect(contextual.every((scene) => !Object.hasOwn(scene, 'whiteboardEpisode'))).toBe(true);
    expect(reviewInputDigest(legacy, reviewContext())).toBe(reviewInputDigest(legacy));
    expect(sceneToReviewSlide(legacy[1]!, reviewContext()).questions).toMatchObject([
      { question: 'Which intercept is printed?', answer: ['A'] },
    ]);
  });
});

it('reviews a mixed saved package and sends native SCI-02 candidates to the existing reviewer without attempting legacy repairs', async () => {
  const db = new PGlite();
  await db.waitReady;
  const query = db.query.bind(db);
  const pool = {
    query,
    connect: async () => ({ query, release() {} }),
  } as unknown as ConnectableQueryable;
  try {
    await ensureDocumentSchema(pool);
    await ensureStageMetaSchema(pool);
    await ensureTeachingPackageSchema(pool);
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
    });
    const outline = reviewContext().outline as AppDocumentOutline;
    const doc = makeDocument(stageId, 'Native review', [lead, target, quiz()], outline);
    await store.saveDocument({
      ...doc,
      stage: { ...doc.stage, teachingMode: 'whiteboard', language: 'en', subjectCode: 'MATH' },
    });
    const versionId = 'v-review';
    const attemptId = 'attempt-native-review';
    const reviewId = 'queued-native-review';
    const tenantId = 'review-tenant';
    const aggregate = { tenantId, learningItem: { type: 'lesson' as const, id: 'native' } };
    const teachingModel = LESSON_BUDGET_V16_TEACHING_MODEL;
    await insertVersion(pool, {
      id: versionId,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      currentAttemptId: attemptId,
      teachingModel,
      now: 1,
    });
    await insertAttempt(pool, {
      id: attemptId,
      aggregate,
      versionId,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'fixture',
      teachingModel,
      inputSnapshot: { lessonTitle: 'Slope' } as never,
      now: 1,
    });
    await upsertContentUnits(pool, {
      tenantId,
      attemptId,
      units: [
        {
          unitId: 'u-approved',
          orderIndex: 1,
          role: 'concept',
          title: 'Slope',
          normalizedText: 'The book equation is y=2x+3.',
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
    await persistScientificIssueReports(
      pool,
      {
        tenantId,
        versionId,
        attemptId,
        stageId,
        sceneId: target.id,
        sceneDigest: sceneEditDigest(target),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'formula_or_calculation_error',
          suspectedContent: 'y=2x+1',
          proposedCorrection: 'y=2x+3',
          explanation: 'Use the printed intercept.',
          sourceUnitIds: ['u-approved'],
        },
      ],
    );
    const fixLoop = vi.fn();
    const result = await runPackageReview(reviewId, {
      pool,
      workerId: 'fixture',
      fixLoop,
      loadFigures: async () => ({ figures: [], unreadable: [] }),
      callReviewer: async ({ slides, candidateReports }) => {
        expect(slides.map(({ sceneType }) => sceneType)).toEqual([
          'whiteboard-episode',
          'whiteboard-episode',
          'quiz',
        ]);
        expect(candidateReports).toMatchObject([
          { sceneId: target.id, sourceUnitIds: ['u-approved'] },
        ]);
        expect(renderSlidesBlock(slides)).toContain('LaTeX: y=2x+1');
        expect(renderSlidesBlock(slides)).toContain('MARKED ANSWER: A');
        return {
          answer: {
            summary: 'The native equation uses the wrong intercept.',
            findings: [
              {
                targetId: target.id,
                check: 'S1',
                severity: 'high',
                bookEvidence: { quote: 'y=2x+3', unitId: 'u-approved' },
                whatIsWrong: 'The episode shows y=2x+1 rather than y=2x+3.',
                fixNote: 'Write y=2x+3 in the formula.',
              },
            ],
          },
          call: { provider: 'openai', modelString: 'fixture', usage: null },
        };
      },
    });
    expect(fixLoop).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'needs_teacher',
      findings: [{ targetId: target.id, sceneDigest: sceneEditDigest(target) }],
    });
    const snapshot = (await loadWhiteboardAcademicReviewSnapshot(pool, stageId))!;
    expect(result!.reviewedStageDigest).toBe(reviewInputDigest(snapshot.scenes, snapshot.context));
    const reports = await listScientificIssueReportsForVersion(pool, { tenantId, versionId });
    expect(reports).toMatchObject([{ status: 'confirmed', originPath: 'initial_generation' }]);
  } finally {
    await db.close();
  }
});

type NativeReviewEdit = 'visual' | 'cue timing' | 'drawing order';

describe('native review lifecycle', () => {
  let fixtureCount = 0;

  async function withSavedPackage(
    run: (fixture: Awaited<ReturnType<typeof seed>>) => Promise<void>,
    edit: NativeReviewEdit = 'visual',
  ) {
    const db = new PGlite();
    await db.waitReady;
    try {
      await run(await seed(db, edit));
    } finally {
      vi.unstubAllEnvs();
      await db.close();
    }
  }

  async function seed(db: PGlite, edit: NativeReviewEdit) {
    const query = db.query.bind(db);
    const pool = {
      query,
      connect: async () => ({ query, release() {} }),
    } as unknown as ConnectableQueryable;
    await ensureDocumentSchema(pool);
    await ensureStageMetaSchema(pool);
    await ensureTeachingPackageSchema(pool);
    const native = episode(
      'target',
      2,
      [{ op: 'refer', ids: ['shared-axis'] }],
      [action('target')],
    );
    const marked = {
      ...native,
      generationIssues: [
        { code: WHITEBOARD_PREDECESSOR_CHANGED, message: 'Review the earlier board edit.' },
      ],
    };
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
    });
    let firstScene = lead;
    if (lead.type === 'whiteboard-episode') {
      if (edit === 'cue timing') firstScene = cueRetimeScene(lead, 'shared-axis');
      if (edit === 'drawing order') firstScene = orderSaveScene(lead, 'shared-axis');
    }
    const doc = makeDocument(
      stageId,
      'Native lifecycle',
      [firstScene, marked, quiz()],
      reviewContext([firstScene, native]).outline ?? undefined,
    );
    await store.saveDocument({
      ...doc,
      stage: { ...doc.stage, teachingMode: 'whiteboard', language: 'en', subjectCode: 'MATH' },
    });
    const versionId = 'v-lifecycle';
    const attemptId = 'attempt-lifecycle';
    const tenantId = 'lifecycle-tenant';
    const aggregate = {
      tenantId,
      learningItem: { type: 'lesson' as const, id: 'native-lifecycle' },
    };
    const teachingModel = LESSON_BUDGET_V16_TEACHING_MODEL;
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
      versionId,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'fixture',
      teachingModel,
      inputSnapshot: { lessonTitle: 'Slope' } as never,
      now: 1,
    });
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    vi.stubEnv('DATABASE_URL', `postgres://whiteboard-lifecycle-ck04-${++fixtureCount}`);
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const command = { tenantId, versionId, actorRef: 'author' };
    const version = async () => (await readVersion(pool, versionId, { tenantId }))!;
    const snapshot = async () => (await loadWhiteboardAcademicReviewSnapshot(pool, stageId))!;
    const manifest = () => readStageFreshnessManifest(stageId, pool);
    let reviewNumber = 0;
    async function beginReview() {
      const id = `review-ck04-${++reviewNumber}`;
      await insertQueuedReview(pool, {
        id,
        aggregate,
        versionId,
        attemptId: `${attemptId}-${reviewNumber}`,
        stageId,
        subjectCode: 'MATH',
        now: 10 + reviewNumber,
      });
      return id;
    }
    async function finish(id: string, oldRuntime?: string) {
      const { rev, scenes, context } = await snapshot();
      const baseline = reviewBaselineOf(
        scenes,
        oldRuntime ? { ...context, runtimeSha256: oldRuntime } : context,
      );
      const worker = 'lifecycle-fixture';
      expect(
        await claimReview(pool, id, { workerId: worker, now: 200, leaseMs: 1000 }),
      ).not.toBeNull();
      await finishReview(
        pool,
        id,
        worker,
        {
          status: 'passed',
          reviewedStageRev: rev,
          reviewedStageDigest: baseline.digest,
          reviewBaseline: baseline,
        },
        300 + reviewNumber,
      );
      return baseline;
    }
    async function capture(defect = false) {
      const { rev, scenes, context } = await snapshot();
      const runtime = context.runtimeSha256!;
      for (const scene of scenes.filter(({ type }) => type === 'whiteboard-episode')) {
        const input = whiteboardEvidenceInput(stageId, scene.id, scenes, runtime)!;
        await store.putScene(stageId, {
          ...scene,
          visualValidation: {
            whiteboardEpisode: {
              inputDigest: input.inputDigest,
              runtimeSha256: runtime,
              captureStageRev: rev,
              captureSceneRev: 1,
              ...fixtureGeometry(input.prefix, input.inputDigest),
              lint: {
                hard: [],
                soft:
                  defect && scene.id === 'target'
                    ? [{ code: 'OVERLAP', step: 1, ids: ['shared-axis'] }]
                    : [],
              },
            },
          },
        });
      }
    }
    const warnings = async (acceptances: readonly WarningAcceptanceRef[] = []) =>
      resolveVersionWarnings(pool, await version(), acceptances);
    return {
      pool,
      store,
      command,
      version,
      manifest,
      beginReview,
      finish,
      capture,
      warnings,
    };
  }

  function acceptance({ code, accepterRole, scope }: ResolvedWarning): WarningAcceptanceRef {
    return { acceptanceId: `accepted-${accepterRole}-${code}`, code, accepterRole, scope };
  }

  it('refuses Submit and Approve for an equal-revision review of another runtime', async () => {
    await withSavedPackage(
      async ({ pool, command, manifest, version, beginReview, finish, capture }) => {
        await capture();
        await finish(await beginReview(), '0'.repeat(64));
        const rev = (await manifest())!.rev;
        await expect(submitForReview(pool, command)).rejects.toMatchObject({
          code: 'PACKAGE_REVIEW_STALE',
          details: { reviewedStageRev: rev, currentRev: rev },
        });
        expect((await version()).status).toBe('draft');
        await finish(await beginReview());
        await expect(submitForReview(pool, command)).resolves.toMatchObject({
          status: 'in_review',
          submittedStageRev: rev,
        });
        await finish(await beginReview(), '0'.repeat(64));
        await expect(approve(pool, command)).rejects.toMatchObject({
          code: 'PACKAGE_REVIEW_STALE',
          details: { reviewedStageRev: rev, currentRev: rev },
        });
        expect((await version()).status).toBe('in_review');
        expect(
          (await listReviewEvents(pool, command.versionId)).map(({ eventType }) => eventType),
        ).toEqual(['submitted_for_review']);
      },
    );
  });

  it.each(['visual', 'cue timing', 'drawing order'] as const)(
    'refuses an old verdict and render capture after a signed %s edit',
    async (kind) => {
      await withSavedPackage(
        async ({ pool, store, command, version, beginReview, finish, capture, manifest }) => {
          await capture();
          await finish(await beginReview());
          const before = (await manifest())!;
          const old = (await loadWhiteboardAcademicReviewSnapshot(pool, stageId))!;
          const oldTarget = old.scenes.find(({ id }) => id === 'target')!;
          const runtime = old.context.runtimeSha256!;
          const historicalCapture = currentWhiteboardRenderedEvidence(
            stageId,
            oldTarget,
            old.scenes,
            runtime,
          );
          expect(historicalCapture).not.toBeNull();
          const saved = await store.getScene(stageId, lead.id);
          if (saved?.type !== 'whiteboard-episode') throw new Error('Missing native fixture');
          const candidate =
            kind === 'cue timing'
              ? moveFixtureCue(saved)
              : kind === 'drawing order'
                ? swapFixtureOrder(saved)
                : saved;
          if (kind === 'visual') {
            Object.assign(candidate.content.program.steps[0]!.ops[0]!, { y1: 110, y2: 110 });
          }
          vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'native-review-edit-fixture');
          const { token } = buildEditorGrantPayload({
            tenantId: command.tenantId,
            versionId: command.versionId,
            stageId,
            capability: 'write',
          });
          const { handlePersistenceRequest } =
            await import('@/app/api/persistence/[...path]/route');
          const response = await handlePersistenceRequest(
            new Request(`http://localhost/api/persistence/documents/${stageId}/scenes/${lead.id}`, {
              method: 'PUT',
              headers: {
                cookie: `teaching_package_grant=${encodeURIComponent(grantCookieValueForRedeem(new Headers(), token, stageId))}`,
                'content-type': 'application/json',
                [EXPECTED_SCENE_REVS_HEADER]: encodeSceneRevs({
                  [lead.id]: before.scenes.find(({ id }) => id === lead.id)!.rev,
                }),
              },
              body: JSON.stringify(candidate),
            }),
            { poolFactory: () => pool as never },
          );
          expect(response.status).toBe(204);
          const after = (await manifest())!;
          expect(after.rev).toBeGreaterThan(before.rev);
          const current = (await loadWhiteboardAcademicReviewSnapshot(pool, stageId))!;
          const currentTarget = current.scenes.find(({ id }) => id === 'target')!;
          expect(currentTarget.visualValidation?.whiteboardEpisode).toEqual(historicalCapture);
          expect(
            currentWhiteboardRenderedEvidence(stageId, currentTarget, current.scenes, runtime),
          ).toBeNull();
          await expect(submitForReview(pool, command)).rejects.toMatchObject({
            code: 'PACKAGE_REVIEW_STALE',
            details: { reviewedStageRev: before.rev, currentRev: after.rev },
          });

          // Isolate the Approve gate from its separate submission-revision fence.
          await pool.query(
            "UPDATE teaching_package_versions SET status = 'in_review', submitted_stage_rev = $2 WHERE id = $1",
            [command.versionId, after.rev],
          );
          await expect(approve(pool, command)).rejects.toMatchObject({
            code: 'PACKAGE_REVIEW_STALE',
            details: { reviewedStageRev: before.rev, currentRev: after.rev },
          });
          expect((await version()).status).toBe('in_review');
        },
        kind,
      );
    },
  );

  it('settles a predecessor warning only when a finished review matches its particular episode', async () => {
    await withSavedPackage(
      async ({ pool, store, command, beginReview, finish, capture, manifest, warnings }) => {
        await capture();
        const prior = await beginReview();
        const markedWarnings = async (accepted: readonly WarningAcceptanceRef[] = []) =>
          (await warnings(accepted)).filter(({ code }) => code === WHITEBOARD_PREDECESSOR_CHANGED);
        const queued = await markedWarnings();
        expect(queued.map(({ gate, accepted }) => ({ gate, accepted }))).toEqual([
          { gate: 'submit', accepted: false },
          { gate: 'approve', accepted: false },
        ]);
        expect(await markedWarnings([acceptance(queued[0]!)])).toMatchObject([
          { accepted: true },
          { accepted: false },
        ]);
        const beforeReview = await manifest();
        await finish(prior);
        expect(await markedWarnings()).toEqual([]);
        expect(await manifest()).toEqual(beforeReview);
        expect((await store.getScene(stageId, 'target'))?.generationIssues).toContainEqual(
          expect.objectContaining({ code: WHITEBOARD_PREDECESSOR_CHANGED }),
        );
        await store.putScene(stageId, { ...quiz(), title: 'Unrelated quiz revision' });
        expect(await markedWarnings()).toEqual([]);
        await store.putScene(
          stageId,
          changeOp(lead, 0, (op) => {
            if (op.op === 'line') op.x2 += 8;
          }),
        );
        await capture();
        const updated = await markedWarnings([acceptance(queued[0]!)]);
        expect(updated).toHaveLength(2);
        expect(updated[0]).toMatchObject({ accepted: false });
        expect(updated[0]!.scope.digest).not.toBe(queued[0]!.scope.digest);
        await expect(submitForReview(pool, command)).rejects.toMatchObject({
          code: 'PACKAGE_REVIEW_STALE',
        });
        const beforeRereview = await manifest();
        await finish(await beginReview());
        expect(await markedWarnings()).toEqual([]);
        expect(await manifest()).toEqual(beforeRereview);
      },
    );
  });

  it('requires distinct board symbol and derived key decisions at both gates', async () => {
    await withSavedPackage(
      async ({ pool, store, command, beginReview, finish, capture, warnings }) => {
        await store.putScene(stageId, {
          ...lead,
          generationIssues: [{ code: SYMBOL_REVIEW, message: 'listen' }],
        });
        const check = quiz();
        if (check.content.type !== 'quiz') throw new Error('Missing quiz fixture');
        check.content.questions[0]!.options!.push({ value: 'C', label: '2' });
        await store.putScene(stageId, {
          ...check,
          teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
          generationIssues: [{ code: DERIVED_KEY_REVIEW, message: 'verify key' }],
        });
        await capture();
        await finish(await beginReview());
        const decisions = (await warnings()).filter(
          ({ code }) => code === SYMBOL_REVIEW || code === DERIVED_KEY_REVIEW,
        );
        for (const [gate, transition] of [
          ['submit', submitForReview],
          ['approve', approve],
        ] as const) {
          const acceptedWarnings = decisions.filter((w) => w.gate === gate).map(acceptance);
          expect(acceptedWarnings).toHaveLength(2);
          for (const single of acceptedWarnings) {
            await expect(
              transition(pool, { ...command, acceptedWarnings: [single] }),
            ).rejects.toMatchObject({
              code: 'WARNING_ACCEPTANCE_REQUIRED',
            });
          }
          await expect(transition(pool, { ...command, acceptedWarnings })).resolves.toMatchObject({
            status: gate === 'submit' ? 'in_review' : 'approved',
          });
        }
      },
    );
  });

  it('lets a person accept a missing native capture with a reason instead of refusing Submit', async () => {
    await withSavedPackage(async ({ pool, command, warnings }) => {
      const pending = (await warnings()).filter(({ gate }) => gate === 'submit');
      expect(
        pending.filter(({ code }) => code === WHITEBOARD_RENDER_EVIDENCE_MISSING),
      ).toHaveLength(2);
      await expect(submitForReview(pool, command)).rejects.toMatchObject({
        code: 'WARNING_ACCEPTANCE_REQUIRED',
      });
      await expect(
        submitForReview(pool, { ...command, acceptedWarnings: pending.map(acceptance) }),
      ).resolves.toMatchObject({ status: 'in_review' });
    });
  });

  it('asks for a decision on a missing native capture and allows scoped acceptance of a measured render defect', async () => {
    await withSavedPackage(
      async ({ pool, store, command, beginReview, finish, capture, warnings }) => {
        const missing = (await warnings()).filter(
          ({ gate, code }) => gate === 'submit' && code === WHITEBOARD_RENDER_EVIDENCE_MISSING,
        );
        expect(missing).toHaveLength(2);
        await expect(submitForReview(pool, command)).rejects.toMatchObject({
          code: 'WARNING_ACCEPTANCE_REQUIRED',
        });
        await capture();
        await store.putScene(
          stageId,
          changeOp(lead, 0, (op) => {
            if (op.op === 'line') op.x2 += 8;
          }),
        );
        // The edit made both captures stale: a warning again, never a refusal.
        expect(
          (await warnings()).filter(
            ({ gate, code }) => gate === 'submit' && code === WHITEBOARD_RENDER_EVIDENCE_MISSING,
          ),
        ).toHaveLength(2);
        await expect(submitForReview(pool, command)).rejects.toMatchObject({
          code: 'WARNING_ACCEPTANCE_REQUIRED',
        });
        await capture(true);
        await finish(await beginReview());
        const defect = (await warnings()).filter(({ code }) => code === WHITEBOARD_RENDER_DEFECT);
        expect(defect.map(({ gate, accepterRole }) => [gate, accepterRole])).toEqual([
          ['submit', 'teacher'],
          ['approve', 'reviewer'],
        ]);
        await expect(submitForReview(pool, command)).rejects.toMatchObject({
          code: 'WARNING_ACCEPTANCE_REQUIRED',
        });
        const [teacher, reviewer] = defect.map(acceptance);
        await expect(
          submitForReview(pool, { ...command, acceptedWarnings: [teacher!] }),
        ).resolves.toMatchObject({ status: 'in_review' });
        await expect(
          approve(pool, { ...command, acceptedWarnings: [teacher!] }),
        ).rejects.toMatchObject({ code: 'WARNING_ACCEPTANCE_REQUIRED' });
        await expect(
          approve(pool, { ...command, acceptedWarnings: [reviewer!] }),
        ).resolves.toMatchObject({ status: 'approved' });
      },
    );
  });
});

it('compresses only consecutive identical anchors in complete native evidence', () => {
  const cue = { sentenceId: 'wire-sentence', text: 'line' };
  const scene = episode(
    'wire',
    1,
    [1, 2, 3].map((i) => ({
      op: 'write' as const,
      id: 'x' + i,
      x: 20,
      y: 20 * i,
      text: 'x',
      cue: i === 3 ? { ...cue, occurrence: 1 } : cue,
    })),
  );
  const slide = reviewSlidesOf([scene], reviewContext([scene]))[0]!;
  const before = JSON.stringify(slide);
  const prompt = renderSlidesBlock([slide]);
  expect(prompt).toContain('"cue":{"text":"line"}');
  expect(prompt.split('"cue":"same"')).toHaveLength(2);
  expect(prompt).toContain('"occurrence":1');
  expect(JSON.stringify(slide)).toEqual(before);
  expect(renderSlidesBlock([{ ...slide, whiteboardInputPartial: true }])).toContain(
    slide.board![1],
  );
});
it('keeps every unit ID and all divergent or truncated text', () => {
  const text = 'exact book paragraph '.repeat(20);
  const units = ['a', 'b', 'c'].map((id, i) => ({
    id,
    title: null,
    role: null,
    text: i === 2 ? text + '!' : text,
  }));
  const block = renderBookBlock(units, { compactNative: true });
  expect(block).toContain('unit_id=b');
  expect(block).toContain('Same exact text as book unit #1');
  expect(block).toContain(text + '!');
  expect(block.split(text)).toHaveLength(3);
  expect(renderBookBlock(units, { compactNative: true, truncated: true }).split(text)).toHaveLength(
    4,
  );
  expect(renderBookBlock(units).split(text)).toHaveLength(4);
});

it('binds only earlier same-stage prerequisite stems to review without private keys or explanations', () => {
  const ctx = reviewContext([target]);
  ctx.outline!.outlines[0]!.prerequisiteQuizOutlineIds = ['quiz-outline'];
  const review = (q: AppScene) => renderSlidesBlock([sceneToReviewSlide(target, ctx, [q, target])]);
  const block = review(quiz(1));
  expect(block).toContain('slope-check');
  expect(block).toContain('Which intercept is printed?');
  expect(block).not.toContain('The printed equation ends in +3.');
  expect(review(quiz(3))).not.toContain('slope-check');
  expect(review({ ...quiz(1), stageId: 'elsewhere' })).not.toContain('slope-check');
});

it('matches the engine-created attempt by exact outline suffix even with no planned prerequisite', async () => {
  const { attemptReviewContext } = await import('@/lib/server/teaching-package/attempt-quizzes');
  const q = { ...quiz(1), outlineId: 'target-attempt' };
  const writer = attemptReviewContext(planned(target), stageId, [q]);
  expect(writer).toContain('Which intercept is printed?');
  expect(writer).not.toContain('The printed equation ends');
  expect(writer).not.toContain('"answer"');
  expect(attemptReviewContext(planned(target), stageId, [quiz(1)])).toBe('');
  expect(sceneToReviewSlide(target, reviewContext(), [q, target]).board?.join(' ')).toContain(
    'slope-check',
  );
});

it('keeps attempt writer input stable on resume while retaining ordered givens', async () => {
  const { attemptReviewContext } = await import('@/lib/server/teaching-package/attempt-quizzes');
  const context = (id: string, stems: string[]) => {
    const scene = { ...quiz(1), id, stageId: id, outlineId: 'target-attempt' };
    if (scene.content.type !== 'quiz') throw new Error('expected a quiz');
    const first = scene.content.questions[0]!;
    scene.content.questions = stems.map((question, i) => ({ ...first, question, id: id + i }));
    return attemptReviewContext(planned(target), id, [scene]);
  };
  const writer = context('original-id', ['Find x', 'Find y']);
  expect(writer).not.toContain('original-id');
  expect(context('new-id', ['Find x', 'Find y'])).toBe(writer);
  expect(context('new-id', ['Find y', 'Find x'])).not.toBe(writer);
  expect(context('new-id', ['Find x', 'Find z'])).not.toBe(writer);
});

it('keeps scoped plan and measured attention evidence in the private prompt only', () => {
  const voice = action('aim');
  const segment = voice.audioProvenance!.episodeSegmentMap!.segments[0]!;
  segment.words = [
    { start: 9, end: 14, startMs: 200, endMs: 360, source: 'provider' },
    { start: 22, end: 26, startMs: 500, endMs: 620, source: 'provider' },
  ];
  const scene = episode(
    'aim',
    1,
    [
      { op: 'line', id: 'axis', x1: 10, x2: 50, y1: 20, y2: 100 },
      { op: 'spotlight', target: 'axis', cue: { sentenceId: 'aim-sentence', text: 'slope' } },
      { op: 'write', id: 'label', text: 'Slope', x: 150, y: 150 },
      { op: 'spotlight', target: 'label', cue: { sentenceId: 'aim-sentence', text: 'line' } },
    ],
    [voice],
  );
  const context = reviewContext([scene]);
  Object.assign(context.outline!.outlines[0]!, {
    teachingObjective: 'Compare slopes',
    boardNeeds: ['Decision map'],
    cameraNeeds: ['Both axes'],
  });
  const baseline = reviewSlidesOf([scene], context);
  const notes = reviewSlidesOf([scene], context, true);
  const prompt = renderSlidesBlock(notes);
  expect(notes[0]!.whiteboardEpisode?.narration.wordTiming).toBe('word-windows-present');
  for (const value of [
    'Never infer attention',
    'stylistic alternative',
    'Compare slopes',
    'Decision map',
    'Both axes',
    'Read the slope',
    'Measured audio ms excluding holds: 650',
    '[0,"aim-step",1,200,500,"provider","writing"]',
    '[0,"aim-step",3,500,650,"provider"]',
  ])
    expect(prompt).toContain(value);
  expect(renderSlidesBlock(baseline)).not.toContain('Compare slopes');
  expect(
    renderSlidesBlock(reviewSlidesOf([scene], { ...context, stageId: 'foreign' }, true)),
  ).not.toContain('Compare slopes');
  expect(reviewSlidesOf([scene], context)).toEqual(baseline);
});

it('keeps rows that fit and refers incomplete evidence without inferring student outcomes', () => {
  const scene = episode(
    'attention',
    1,
    [
      writeForTest(),
      ...Array.from({ length: 105 }, () => ({
        op: 'spotlight' as const,
        target: 'focus',
        cue: { sentenceId: 'attention-sentence', text: 'slope' },
      })),
    ],
    [action('attention')],
  );
  function writeForTest(): WhiteboardOp {
    return { op: 'write', id: 'focus', text: 'موضع', x: 100, y: 100 };
  }
  const review = reviewSlidesOf([scene], reviewContext([scene]), true);
  const prompt = renderSlidesBlock(review);
  expect(prompt).toContain('"estimated"');
  expect(prompt).toContain('Review input is partial');
  expect(teacherReviewSummary('ok', review)).toContain('يدويًا');
  expect(prompt).toContain('independent success');
  expect(prompt).not.toContain('audioUrl');
});
