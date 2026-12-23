import { citedReadings } from '../speech/book-readings';
import type { WriterIssues } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
/**
 * Generate the NEW slide of a reviewer-generated insertion (reviewer-
 * generated-slide-for-lesson-part-plan §10.3). No authorization, no
 * persistence: the insertion service owns both. `regenerate-one-scene.ts` is
 * not modified; this module composes the same exported pieces:
 *
 * - content: `generateSceneContent` on the NORMALIZED planned outline, with no
 *   caller `editDirective` and no caller `baselineContent` (the generator's own
 *   native-visual correction and assistance authoring run as they always do,
 *   leak checks included);
 * - actions: `generateRegisterCompliantActions` around `generateSceneActions`,
 *   fallback defaults refused, with a sentinel for the new Scene in the page
 *   context;
 * - assembly: `buildCompleteScene` under the minted Scene id, the minted
 *   `ins_…` outline id (which resolves to no outline entry, D-6), and
 *   `assertGeneratedSlideScene`.
 *
 * Neither the reviewer's reason nor any edit directive is a parameter.
 */
import type { Action } from '@openmaic/dsl';
import {
  assertGeneratedSlideScene,
  buildCompleteScene,
  buildNarrationImageNotes,
  generateSceneActions,
  generateSceneContent,
  type AICallFn,
  type PdfImage,
  type SceneActionsFallback,
  type SceneOutline,
  type SourceUnitText,
} from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene } from '@/lib/document-store/validators';
import { omitUndefinedObjectMembers } from '@/lib/persistence/plain-json';
import {
  actionContext,
  filterKnownActions,
  outlineFromScene,
} from '@/lib/server/agent-runtime/generation-tools';
import { sceneContentStage } from '@/lib/server/agent-runtime/generation-ai-call';
import {
  generateRegisterCompliantActions,
  learnerFirstNarrationCheck,
} from '@/lib/server/classroom-generation';
import {
  resolveSpokenScriptOptions,
  type SpeechRegisterPolicy,
} from '@/lib/server/speech/register-policy';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import {
  activityAuthorityMissingIssue,
  activityGateFor,
  activityRecheckDroppedIssue,
  isRecheckOnlyRemoval,
  probeActivityGate,
  requiredAssessmentObligationsOf,
  settleActivityGate,
  type RequiredAssessmentObligation,
} from '@/lib/server/teaching-package/activity-generation-gate';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import {
  TeachingPackageError,
  type TeachingPackageErrorCode,
} from '@/lib/server/teaching-package/errors';
import type { GovernedRegenerationContext } from '@/lib/server/teaching-package/governed-regeneration';
import {
  guideAnswerGuardFor,
  type GuideAnswerContext,
} from '@/lib/server/teaching-package/guide-answer-context';
import {
  guardedSceneContent,
  guideLeakIssue,
  type GuideAnswerFinding,
} from '@/lib/server/teaching-package/guide-answer-guard';
import {
  INTENT_DROPPED,
  derivedInsertionObligations,
  droppedDerivedObligations,
  insertionIntentPromptDirective,
  intentDroppedIssue,
  intentLabelText,
  spokenTextOf,
} from '@/lib/server/teaching-package/intent-preservation';
import {
  issuesAfterNarrationRepair,
  stageHasNarrationAudio,
} from '@/lib/server/teaching-package/narration-audio-issue';
import {
  isBoardTeachingModel,
  isBoardV16Model,
  isBookPartPlacementModel,
  isDevelopmentTeachingModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isMathV5Path,
  isOneSlideCheckLesson,
  isTeacherParityModel,
} from '@/lib/server/teaching-package/book-coverage';
import {
  canInsertSceneWithinBudget,
  lessonBudgetLimits,
} from '@/lib/server/teaching-package/lesson-budget';
import {
  pinnedQuotesIn,
  sacredPolicyModeFor,
  sacredQuotesForPrompt,
  singleSceneExerciseScope,
  singleSceneSacredFindings,
  stripSacredExerciseItems,
  stripSacredNarration,
  withCandidateQuotes,
  type SacredQuotePin,
} from '@/lib/server/teaching-package/sacred-text';
import { screenLectureBoardSacredText } from '@/lib/server/teaching-package/lecture-board-sacred-screen';
import {
  screenLectureBoardValidation,
  type BoardGuardFindingsInput,
  type LectureBoardScreenReport,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { writeEditedWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/edit';
import type { AppScene, Scene } from '@/lib/types/stage';
import type { SourceVisualManifestEntry, TeachingModelLineage } from '@/lib/types/teaching-package';

export interface InsertOneSceneInput {
  /**
   * L3 correction B3 (C-R / O-4): as `RegenerateOneSceneInput.authorityRepair` — `false`
   * for a request made under editor permissions alone: no authority-repair call.
   * Absent: the bounded repair runs, as before.
   */
  authorityRepair?: boolean;
  /** The normalized planned outline (id = the minted `ins_…`, order = its position). */
  outline: SceneOutline;
  newSceneId: string;
  /** Every live Scene of the Stage BEFORE the insertion (page context + Action references). */
  scenes: readonly AppScene[];
  stage: AppStage;
  /** Only the eligible approved visuals linked to the chosen units (§10.4). */
  eligibleImages: readonly PdfImage[];
  native?: {
    outlineRecord: AppDocumentOutline;
    approvedVisuals: readonly SourceVisualManifestEntry[];
    instruction: string;
  };
  aiCallFor: (stage: string, whiteboardWriter?: boolean) => AICallFn;
  assertRouteAvailable?: () => void;
  registerPolicy: SpeechRegisterPolicy | null;
  /** The package's own whiteboard instruction profile (its retained attempt snapshot). */
  whiteboardInstructionProfile?: string;
  /** The package's own board capability, from the same retained snapshot. */
  whiteboardBoardCapability?: string;
  governed?: GovernedRegenerationContext;
  /**
   * The package version's Teaching Model: a g5.v8 (teacher-parity) package
   * generates an inserted solving slide under the visible-working rule.
   */
  teachingModel?: TeachingModelLineage | null;
  /**
   * Quran and hadith (plan Q-4, Q-5, Q-7, Q-14): the package's pins and the
   * chosen units' text. Present → the prompts carry the policy and the pinned
   * quotes found in the text, narration is stripped, and a slide that alters a
   * quote is refused. Absent (a package from before the rule) → unchanged.
   */
  sacred?: {
    pins: SacredQuotePin[];
    sourceTexts: readonly string[];
    /**
     * g5.v8 (4 Nov 2026): the book's exercise and «تأكد» check unit ids. Present
     * (with a teacher-parity model) → a slide citing one shows no verse or hadith item.
     */
    exerciseUnitIds?: readonly string[];
  };
  /**
   * g5.v11 (review finding 2): the package's pinned guide (`guideAnswerContextOf`).
   * Present → an inserted try-it slide is leak-checked like the run's. Absent → unchanged.
   */
  guideAnswers?: GuideAnswerContext;
  /**
   * GTP DG2-WP4 W4 (g5.v16 only): the stored plan's outlines (`outline.outlines`), so the
   * inserted slide's narration gets the plan's live questions and threads. Ignored on
   * every other version.
   */
  planOutlines?: readonly SceneOutline[];
  /**
   * GTP DG4-L1 (checked board): the chosen units' text the board validators read. Absent
   * → the validators see no source text (warn-only runs are unaffected).
   */
  boardSourceTexts?: readonly string[];
  /**
   * Owner, 7 Dec 2026 (checked board only): what the board guard and validators corrected,
   * removed or flagged on the inserted slide, for the caller's diagnostics store. Never
   * changes the result.
   */
  onBoardReport?: (report: LectureBoardScreenReport) => void;
  /**
   * GT-07 (g5.v16 only): the chosen units' book text, the inserted slide's source
   * boundary for its content and narration, as full generation gives them. Absent on
   * every other version (their prompts unchanged).
   */
  sourceUnits?: readonly SourceUnitText[];
  /**
   * GTP fix-plan V1.1 F4-review m3: persist the narration's activity-gate codes on its
   * scene-actions ledger row, as a regeneration does (`onNarrationIssues`).
   */
  onNarrationIssues?: WriterIssues;
  now?: () => number;
  /** Test seams. */
  generateContent?: typeof generateSceneContent;
  generateActions?: typeof generateSceneActions;
}

export type InsertOneSceneResult =
  | { ok: true; scene: AppScene }
  | { ok: false; code: TeachingPackageErrorCode; message: string; details?: unknown };

function failure(
  code: TeachingPackageErrorCode,
  message: string,
  details?: unknown,
): InsertOneSceneResult {
  return { ok: false, code, message, ...(details === undefined ? {} : { details }) };
}

/**
 * g5.v11: the lesson's outlines in order — each live Scene as its outline (its stored
 * classification and units), the inserted outline at its position (`order`: the Scenes
 * from that order on come after it).
 */
function lessonOutlinesWith(scenes: readonly AppScene[], outline: SceneOutline): SceneOutline[] {
  const ordered = [...scenes].sort((a, b) => a.order - b.order);
  const asOutline = (scene: AppScene): SceneOutline => ({
    ...outlineFromScene(scene as Scene, undefined),
    ...(scene.sourceContentUnitIds
      ? { sourceContentUnitIds: [...scene.sourceContentUnitIds] }
      : {}),
  });
  return [
    ...ordered.filter((scene) => scene.order < outline.order).map(asOutline),
    outline,
    ...ordered.filter((scene) => scene.order >= outline.order).map(asOutline),
  ];
}

/**
 * GTP DG2-WP4 W4: the lesson's plan in Scene order — each live Scene as its stored plan
 * outline (by outline id; its own outline when the plan has none) — with the inserted
 * outline at its position.
 */
function planOutlinesWith(
  scenes: readonly AppScene[],
  planOutlines: readonly SceneOutline[],
  outline: SceneOutline,
): SceneOutline[] {
  const byId = new Map(planOutlines.map((planned) => [planned.id, planned]));
  const asPlanned = (scene: AppScene): SceneOutline =>
    (scene.outlineId ? byId.get(scene.outlineId) : undefined) ??
    outlineFromScene(scene as Scene, undefined);
  const ordered = [...scenes].sort((a, b) => a.order - b.order);
  return [
    ...ordered.filter((scene) => scene.order < outline.order).map(asPlanned),
    outline,
    ...ordered.filter((scene) => scene.order >= outline.order).map(asPlanned),
  ];
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** On a voiced package the new slide is marked exactly as regeneration marks it (D-11). */
function withNarrationAudioMark(candidate: AppScene, scenes: readonly AppScene[]): AppScene {
  if (!stageHasNarrationAudio(scenes)) return candidate;
  const issues = issuesAfterNarrationRepair(candidate.generationIssues, candidate);
  const { generationIssues: _built, ...rest } = candidate;
  return (issues ? { ...rest, generationIssues: issues } : rest) as AppScene;
}

export async function insertOneScene(input: InsertOneSceneInput): Promise<InsertOneSceneResult> {
  const { outline, stage } = input;
  if (stage.teachingMode !== 'whiteboard' && outline.type !== 'slide') {
    return failure('SCENE_CONTENT_GENERATION_FAILED', 'only a slide can be inserted');
  }
  const budgetCheck = canInsertSceneWithinBudget(
    input.scenes.length,
    isLessonBudgetModel(input.teachingModel),
    lessonBudgetLimits(stage.subjectCode).maxScenes,
  );
  // g5.v15 MATH (owner, 3 Dec 2026, D5): the scene number is a reference reported as a
  // warning on Submit and Approve; a needed slide is never refused because of it.
  if (!budgetCheck.allowed && !isMathV5Path(input.teachingModel, stage.subjectCode)) {
    return failure('SCENE_CONTENT_GENERATION_FAILED', budgetCheck.message);
  }
  if (stage.teachingMode === 'whiteboard') {
    if (!input.native || outline.type !== 'whiteboard-episode') {
      return failure(
        'SCENE_CONTENT_GENERATION_FAILED',
        'Only a native episode can be inserted in Whiteboard-Only mode',
      );
    }
    try {
      const { scene, scientificIssueReports } = await writeEditedWhiteboardEpisode({
        ...input,
        sceneId: input.newSceneId,
        outlines: input.native.outlineRecord.outlines,
        outlineRecord: input.native.outlineRecord,
        approvedVisuals: input.native.approvedVisuals,
        instruction: input.native.instruction,
      });
      if (scientificIssueReports.length > 0) {
        return failure(
          'INSERTION_NOT_SUPPORTED',
          'This episode raises a scientific issue that the current insertion workflow cannot record. Review the source before inserting.',
        );
      }
      return { ok: true, scene };
    } catch (error) {
      if (error instanceof TeachingPackageError)
        return failure(error.code, error.message, error.details);
      throw error;
    }
  }
  const assertRoute = input.assertRouteAvailable ?? (() => {});
  const generateContent = input.generateContent ?? generateSceneContent;
  const generateActions = input.generateActions ?? generateSceneActions;
  const now = input.now ?? Date.now;
  const sacredQuotes = input.sacred
    ? pinnedQuotesIn(input.sacred.sourceTexts, input.sacred.pins)
    : null;
  // S-9 (L-2): decided per LESSON like the insertion planner — the full block
  // when the package pins any book quote or the Stage is ARABIC.
  const sacredPrompt =
    sacredQuotes && input.sacred
      ? {
          sacredText: {
            quotes: sacredQuotesForPrompt(sacredQuotes),
            mode: sacredPolicyModeFor({ subjectCode: stage.subjectCode, pins: input.sacred.pins }),
          },
        }
      : {};

  // 1. Content — the normalized outline, never an edit mode.
  const selected = new Set(outline.suggestedImageIds ?? []);
  const assignedImages = input.eligibleImages.filter((image) => selected.has(image.id));
  const imageMapping = Object.fromEntries(assignedImages.map((image) => [image.id, image.src]));
  const agents = stage.generatedAgentConfigs;
  const languageDirective = input.registerPolicy?.directive ?? stage.languageDirective ?? '';
  let contentFailure: { code: string; detail?: string } | undefined;
  let content: Awaited<ReturnType<typeof generateSceneContent>>;
  // g5.v11 (review finding 2): an inserted try-it slide is leak-checked like the run's.
  // An inserted solution slide gets no guide answer (the plain g5.v10 path), so it has
  // nothing to compare.
  // Re-review finding 1: planned among the lesson's slides in order, so a solution slide
  // inserted after its check's try is told from one placed before it.
  const guideGuard = input.guideAnswers
    ? guideAnswerGuardFor(input.guideAnswers, lessonOutlinesWith(input.scenes, outline))
    : null;
  const leakGuard = guideGuard?.planOf(outline.id)?.role === 'try' ? guideGuard : null;
  // Re-review finding 5c: what the kept try-it slide may still state after its check
  // (canvas or narration); it is marked like the run's, so the reviewer sees it.
  const leaks: GuideAnswerFinding[] = [];
  // GTP fix-plan V1.1 C1-refusal: a required activity kept unscored (blocks validation).
  let authorityMissing: { code: string; message: string } | null = null;
  // F4-review M1: the kept narration's recheck-only removal (an advisory note).
  let recheckDropped: { code: string; message: string } | null = null;
  const developmentInsert = isDevelopmentTeachingModel(input.teachingModel);
  const generateSlide = (correctiveNote?: string) =>
    generateContent(outline, input.aiCallFor(sceneContentStage('slide')), {
      agents,
      languageDirective,
      ...(stage.textDirection ? { textDirection: stage.textDirection } : {}),
      allowProceduralSkill: true,
      ...(assignedImages.length > 0 ? { assignedImages, imageMapping } : {}),
      ...(input.governed ? { resolvedSkills: input.governed.resolvedSkills } : {}),
      // GT-07 (g5.v16 only): the Flow position and the source boundary of full generation.
      ...(developmentInsert && input.governed ? { flowContext: input.governed.flowContext } : {}),
      ...(developmentInsert && input.sourceUnits?.length ? { sourceUnits: input.sourceUnits } : {}),
      ...(isTeacherParityModel(input.teachingModel) ? { visibleWorkingSteps: true } : {}),
      // g5.v10 (learner-first plan W4): the same canvas rules as the run.
      ...(isLearnerFirstModel(input.teachingModel) ? { learnerFirst: true } : {}),
      // g5.v12 (W2.5): the opener carries no objectives and no big idea, as in the run.
      ...(isBookPartPlacementModel(input.teachingModel) ? { bookPartOpener: true } : {}),
      ...sacredPrompt,
      ...(correctiveNote ? { correctiveNote } : {}),
      onFailure: (event) => {
        contentFailure = event;
      },
    });
  try {
    content = await generateSlide();
    if (leakGuard && content && 'elements' in content) {
      assertRoute();
      const checked = await guardedSceneContent(
        leakGuard,
        outline,
        content,
        async (_outline, correction) => {
          const next = await generateSlide(correction);
          assertRoute();
          return next && 'elements' in next ? next : null;
        },
        { removal: false },
      );
      content = checked.content;
      leaks.push(...checked.leaks);
    }
  } catch (error) {
    assertRoute();
    if (error instanceof TeachingPackageError) {
      return failure(error.code, error.message, error.details);
    }
    if (codeOf(error) === 'ORIENTATION_VISUAL_MISSING') {
      return failure('ORIENTATION_VISUAL_MISSING', (error as Error).message);
    }
    throw error;
  }
  assertRoute();
  if (!content || !('elements' in content)) {
    return failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      'the slide content could not be generated; nothing was written',
      contentFailure ? { failure: contentFailure.code } : undefined,
    );
  }

  // 2. Actions under the register policy; fallback defaults refused.
  const sentinel = {
    id: input.newSceneId,
    order: outline.order,
    title: outline.title,
    actions: [],
  } as unknown as Scene;
  // GTP DG4-L2: the g5.v16 board guard's findings (the last narration call wins).
  let boardGuardFindings: BoardGuardFindingsInput | null = null;
  const sceneCtx = actionContext(
    [
      ...(input.scenes as Scene[]).map((scene) =>
        scene.order >= outline.order ? ({ ...scene, order: scene.order + 1 } as Scene) : scene,
      ),
      sentinel,
    ],
    sentinel,
    // GTP DG2-WP4 W4 (g5.v16 only): the plan's live intents at the insertion point, and on
    // MATH the same independence as full generation. Every other version: unchanged.
    isDevelopmentTeachingModel(input.teachingModel)
      ? {
          outlines: planOutlinesWith(input.scenes, input.planOutlines ?? [], outline),
          currentOutlineId: outline.id,
          mathIndependent: isOneSlideCheckLesson(input.teachingModel, stage.subjectCode),
        }
      : undefined,
  );
  const fallbackCode: TeachingPackageErrorCode = input.governed
    ? 'GOVERNED_ACTION_GENERATION_FAILED'
    : 'SCENE_ACTION_GENERATION_FAILED';
  const slideContent = content;
  let actions;
  try {
    const spokenScript = resolveSpokenScriptOptions(stage.language, input.registerPolicy);
    const narrate = (guideNote?: string) =>
      generateRegisterCompliantActions(
        async (registerCorrection) => {
          const correctiveContext =
            [guideNote, registerCorrection].filter(Boolean).join('\n\n') || undefined;
          let fellBack: SceneActionsFallback | undefined;
          const generated = await generateActions(
            outline,
            slideContent,
            input.aiCallFor('scene-actions'),
            {
              ctx: sceneCtx,
              agents,
              languageDirective,
              ...(input.registerPolicy
                ? { spokenLanguagePolicy: input.registerPolicy.directive }
                : {}),
              ...(spokenScript ? { spokenScript } : {}),
              ...(correctiveContext ? { correctiveContext } : {}),
              ...(input.governed ? { flowContext: input.governed.flowContext } : {}),
              ...(input.governed ? { resolvedSkills: input.governed.resolvedSkills } : {}),
              ...(developmentInsert && input.sourceUnits?.length
                ? { sourceUnits: input.sourceUnits }
                : {}),
              ...(assignedImages.length > 0
                ? { imageNotes: buildNarrationImageNotes(outline, assignedImages, imageMapping) }
                : {}),
              ...(isLearnerFirstModel(input.teachingModel) ? { learnerFirst: true } : {}),
              ...(isBookPartPlacementModel(input.teachingModel) ? { bookPartOpener: true } : {}),
              // Lecture whiteboard plan rev 4 §5.2 (W3): `isBoardTeachingModel`, as in the run.
              ...(isBoardTeachingModel(input.teachingModel, stage.subjectCode)
                ? { boardTeaching: true }
                : {}),
              // GTP DG4-L2 (d-14): the checked board's guard profile and its strip codes.
              ...(isBoardV16Model(input.teachingModel, stage.subjectCode)
                ? {
                    boardV16: true,
                    onBoardFindings: (findings: BoardGuardFindingsInput) => {
                      boardGuardFindings = findings;
                    },
                  }
                : {}),
              ...sacredPrompt,
              onFallback: (info) => {
                fellBack = info;
              },
            },
          );
          if (fellBack) {
            assertRoute();
            throw new TeachingPackageError(
              fallbackCode,
              'the narration could not be generated (the model answer was unusable); nothing was written',
              { fallback: fellBack.code },
            );
          }
          return filterKnownActions(generated);
        },
        input.registerPolicy,
        {
          title: outline.title,
          outlineId: outline.id,
          readingSources: citedReadings(outline, input.sourceUnits),
        },
        { outline, ctx: sceneCtx },
        undefined,
        learnerFirstNarrationCheck(
          isLearnerFirstModel(input.teachingModel),
          slideContent,
          undefined,
          outline.contentRole,
        ),
      );
    // GTP DG5 T1 (H-1, g5.v16 only): every narration kept passes the activity gate first
    // (one re-ask with a codes-only note, then the failing pause/activity leaves and the
    // speech stays). A null gate (every other version), or nothing to judge: `null`, the
    // narration kept as it came.
    const plannedForInsertion = developmentInsert
      ? planOutlinesWith(input.scenes, input.planOutlines ?? [], outline)
      : [];
    const insertionIntentDirective = developmentInsert
      ? insertionIntentPromptDirective(plannedForInsertion, outline, input.sourceUnits)
      : undefined;
    const activityGate = activityGateFor(
      input.teachingModel,
      stage.subjectCode,
      leakGuard ?? null,
      outline,
    );
    type Narration = Awaited<ReturnType<typeof narrate>>;
    // V11-02 / C-R: carry required assessment obligations across re-ask and guide-leak
    // re-narration so an inserted slide cannot drop or retype a required assessment cleanly.
    let requiredObligations: RequiredAssessmentObligation[] = [];
    // F4-review m2: `reask: false` on the guide-leak re-narration (no second gate re-ask).
    const gateActivities = (
      produced: Narration,
      guideNote?: string,
      // L3 correction B3: `false` on every narration of a request with no repair authorization.
      reask = input.authorityRepair !== false,
    ): Promise<Narration> | null => {
      // GTP fix-plan V1.1 C1-refusal: the kept narration's own blocking issue only.
      authorityMissing = null;
      recheckDropped = null;
      const producedRequired = requiredAssessmentObligationsOf(
        produced as Action[],
        outline,
        activityGate?.bindableItems,
      );
      if (requiredObligations.length === 0 && producedRequired.length > 0) {
        requiredObligations = producedRequired;
      }
      // F4-review m1: the probe's round travels to the settle, so what `check` drops or
      // labels in place (tag, rationale, authored practice) is recorded.
      const first = probeActivityGate(activityGate, produced as Action[], { requiredObligations });
      return !first
        ? null
        : (settleActivityGate(
            activityGate,
            produced as Action[],
            async (correction) =>
              (await narrate(
                [insertionIntentDirective, guideNote, correction].filter(Boolean).join('\n\n'),
              )) as Action[],
            {
              // F4-review m3: the gate's codes are recorded, as a regeneration records them.
              onCodes: (codes) => input.onNarrationIssues?.(codes),
              // F4-review M1: a recheck-only removal is the run's advisory note here too (a
              // mixed removal of a required activity is reported through `onAuthorityMissing`).
              onStripped: (findings) => {
                if (isRecheckOnlyRemoval(findings)) recheckDropped = activityRecheckDroppedIssue();
              },
              onAuthorityMissing: (findings, unresolved) => {
                authorityMissing = activityAuthorityMissingIssue(findings, unresolved);
              },
            },
            { first, reask, requiredObligations },
          ) as Promise<Narration>);
    };
    actions = await narrate(insertionIntentDirective);
    const gated = gateActivities(actions);
    if (gated) actions = await gated;
    // g5.v11: the inserted try-it slide's narration never states a checked answer:
    // one more narration with a correction naming no value, then kept (D-19) and marked.
    const spoken = leakGuard ? leakGuard.checkNarration(outline, actions) : [];
    if (leakGuard && spoken.length > 0) {
      const guideNote = leakGuard.correction(outline, spoken);
      actions = await narrate([insertionIntentDirective, guideNote].filter(Boolean).join('\n\n'));
      const regated = gateActivities(actions, guideNote, false);
      if (regated) actions = await regated;
      const left = leakGuard.checkNarration(outline, actions);
      if (left.length > 0 && leakGuard.settleNarration(outline, left) === 'keep') {
        leaks.push(...left);
      }
    }
  } catch (error) {
    assertRoute();
    if (error instanceof TeachingPackageError) {
      return failure(error.code, error.message, error.details);
    }
    throw error;
  }
  assertRoute();

  // 3. Assembly under the minted ids.
  const built = buildCompleteScene(outline, content, actions, stage.id, {
    sceneId: input.newSceneId,
  }) as AppScene | null;
  if (!built || built.content.type !== 'slide') {
    return failure('SCENE_CONTENT_GENERATION_FAILED', 'the slide could not be assembled');
  }
  const assembled: AppScene = {
    // GTP DG4: DG4 visual additions are kept only on a development version (none yet).
    // E-review B1: with the run's source quotes, as the board screen below reads them.
    ...screenDevelopmentVisualActions(built, input.teachingModel, {
      sacredQuotes:
        input.sacred && sacredQuotes
          ? withCandidateQuotes(built, input.sacred.pins, sacredQuotes)
          : (sacredQuotes ?? []),
    }),
    id: input.newSceneId,
    outlineId: outline.id,
    order: outline.order,
    teachingStage: outline.teachingStage,
    sourceContentUnitIds: [...(outline.sourceContentUnitIds ?? [])],
    ...(outline.teachingSkills ? { teachingSkills: outline.teachingSkills } : {}),
    createdAt: now(),
    updatedAt: now(),
  } as AppScene;
  try {
    // WB-C04: `assembled` is the slide built above; only its type widened (whiteboard episode).
    assertGeneratedSlideScene(assembled as Parameters<typeof assertGeneratedSlideScene>[0]);
  } catch (error) {
    return failure('SCENE_CONTENT_GENERATION_FAILED', (error as Error).message);
  }

  // Lecture whiteboard plan W4 (§5.9): a board that shows a verse or hadith is removed
  // (its speech stays) before the repair, the checks and the stamp.
  screenLectureBoardSacredText(
    assembled,
    input.sacred && sacredQuotes
      ? withCandidateQuotes(assembled, input.sacred.pins, sacredQuotes)
      : (sacredQuotes ?? []),
  );
  // GTP DG4-L1 (d-14, R-310 Q2): the board validators, after the sacred screen — enforced
  // on the checked board, warn-only on every other governed board scene.
  if (input.governed) {
    const checkedBoard = isBoardV16Model(input.teachingModel, stage.subjectCode);
    screenLectureBoardValidation(assembled, {
      mode: checkedBoard ? 'enforce' : 'warn-only',
      sourceTexts: input.boardSourceTexts ?? [],
      ...(checkedBoard && input.onBoardReport ? { onReport: input.onBoardReport } : {}),
      subjectCode: stage.subjectCode ?? null,
      guardFindings: boardGuardFindings,
    });
  }

  // 4. Validation (repeated in T2 on the exact snapshot).
  if (input.sacred && sacredQuotes) {
    // S-5: the candidate's own pinned quotes too (repair and checks).
    const checkQuotes = withCandidateQuotes(assembled, input.sacred.pins, sacredQuotes);
    // H-2 (4 Nov 2026 rule): an inserted exercise or check slide of a g5.v8
    // package drops its verse and hadith items before the repair and checks.
    const scope = isTeacherParityModel(input.teachingModel)
      ? singleSceneExerciseScope(
          assembled,
          outline.sourceContentUnitIds ?? [],
          input.sacred.exerciseUnitIds,
        )
      : undefined;
    if (scope) stripSacredExerciseItems([assembled], checkQuotes, scope);
    stripSacredNarration([assembled], checkQuotes);
    const sacredFindings = singleSceneSacredFindings(
      assembled,
      input.sacred.pins,
      checkQuotes,
      scope,
    );
    if (sacredFindings.length > 0) {
      return failure(
        'SACRED_TEXT_ALTERED',
        `${sacredFindings.map((finding) => `${finding.code}: ${finding.message}`).join('; ')}; nothing was written`,
        { findings: sacredFindings.map((finding) => finding.code) },
      );
    }
  }
  const findings = validateSceneActionStructure([...input.scenes, assembled], { stage }).filter(
    (finding) => finding.sceneId === assembled.id,
  );
  if (findings.length > 0) {
    const first = findings[0]!;
    return failure(first.code, first.message, { findings: findings.length });
  }
  // Re-review finding 5c: an inserted try-it slide kept while it may still state a
  // checked answer carries the run's GUIDE_ANSWER_LEAK issue (item names only), so the
  // package reviewer's fix loop sees it. Never set without the pinned guide (g5.v11).
  const leakMarked: AppScene =
    leaks.length > 0
      ? {
          ...assembled,
          generationIssues: [
            ...(assembled.generationIssues ?? []).filter(
              (issue) => issue.code !== 'GUIDE_ANSWER_LEAK',
            ),
            guideLeakIssue(leaks),
          ],
        }
      : assembled;
  // GTP fix-plan V1.1 C1-refusal: a required activity kept unscored blocks validation.
  // F4-review M1: and a recheck-only removal is an advisory note (the same rule).
  type GateIssue = { code: string; message: string };
  const gateIssues = [
    authorityMissing as GateIssue | null,
    recheckDropped as GateIssue | null,
  ].filter((issue): issue is GateIssue => issue !== null);
  const gateCodes = new Set(gateIssues.map((issue) => issue.code));
  const authorityMarked: AppScene =
    gateIssues.length > 0
      ? {
          ...leakMarked,
          generationIssues: [
            ...(leakMarked.generationIssues ?? []).filter((issue) => !gateCodes.has(issue.code)),
            ...gateIssues,
          ],
        }
      : leakMarked;
  // GTP Fix Plan V1.1 D2 / GT-07a (g5.v16 only): derive required teaching-intent and
  // planned-payoff obligations from explicit tags, surrounding active plan intents at the
  // insertion point, and the inserted outline's own key points / source units. Persist
  // derived obligations on the issue so subsequent regenerations and lifecycle rechecks
  // evaluate the exact same obligation even when `ins_*` is absent from `outlineSnapshot`.
  const planned = developmentInsert
    ? planOutlinesWith(input.scenes, input.planOutlines ?? [], outline)
    : [];
  const hasExplicitTags = developmentInsert && intentLabelText(planned, outline.id).trim() !== '';
  const derivedObligations = developmentInsert
    ? derivedInsertionObligations(planned, outline, input.sourceUnits)
    : [];
  const droppedObligations = developmentInsert
    ? droppedDerivedObligations(derivedObligations, spokenTextOf(authorityMarked.actions as never))
    : [];
  const dropped = droppedObligations.map((entry) => entry.id);
  const marked: AppScene =
    dropped.length > 0
      ? {
          ...authorityMarked,
          generationIssues: [
            ...(authorityMarked.generationIssues ?? []).filter(
              (issue) => issue.code !== INTENT_DROPPED,
            ),
            intentDroppedIssue(dropped, hasExplicitTags ? undefined : droppedObligations),
          ],
        }
      : authorityMarked;
  const storable = omitUndefinedObjectMembers(withNarrationAudioMark(marked, input.scenes));
  const validation = validateAppScene(storable);
  if (!validation.valid) {
    return failure(
      'SCENE_CONTENT_GENERATION_FAILED',
      `the generated slide is not a valid scene: ${validation.errors
        .map((error) => `${error.path || '/'}: ${error.message}`)
        .join('; ')}`,
    );
  }
  return { ok: true, scene: storable };
}
