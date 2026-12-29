import { citedReadings } from '../speech/book-readings';
import type { WriterIssues } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
/**
 * Generate the replacement for ONE slide Scene (single-slide-regeneration-plan
 * §7). No authorization, no persistence: the caller (the regeneration service)
 * owns both.
 *
 * Built on the same pieces the agent's `generate_scene` tool uses — the
 * persisted Scene seeds its own outline (`outlineFromScene`), the content pass
 * runs in edit mode with the reviewer's instruction and the lifted baseline,
 * on-demand assistance is carried, the classification is asserted — plus the
 * package pipeline's guards: the spoken-language register re-roll
 * (`generateRegisterCompliantActions`), fallback Actions refused, the Action
 * structure gate, and the invariants that keep everything but the canvas and
 * narration identical to the pre-image.
 *
 * `instruction` is the ONLY reviewer text this module receives. The audit
 * `reason` is deliberately not a parameter, so it can never reach a prompt.
 */
import type { Action } from '@openmaic/dsl';
import {
  assertGeneratedSlideScene,
  buildCompleteScene,
  buildNarrationImageNotes,
  generateSceneActions,
  generateSceneContent,
  type AICallFn,
  type GeneratedSlideContent,
  type NarrationImageNote,
  type PdfImage,
  type SceneActionsFallback,
  type ScientificIssueReportInput,
  type SourceUnitText,
  type VisualPlan,
} from '@openmaic/generation';

import { NARRATION_DELETED_IMAGE_ISSUE_CODE } from '@/lib/edit/dangling-element-actions';
import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene } from '@/lib/document-store/validators';
import { omitUndefinedObjectMembers } from '@/lib/persistence/plain-json';
import {
  actionContext,
  filterKnownActions,
  outlineFromScene,
  ownPlanSnapshot,
  withCarriedAssistance,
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
  ACTIVITY_AUTHORITY_MISSING_CODE,
  ACTIVITY_RECHECK_DROPPED,
  activityAuthorityMissingIssue,
  activityGateCodes,
  activityGateFor,
  activityRecheckDroppedIssue,
  isRecheckOnlyRemoval,
  persistedRequiredObligationsOf,
  probeActivityGate,
  requiredAssessmentObligationsOf,
  settleActivityGate,
  stripActivityGate,
  type RequiredAssessmentObligation,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  anchoredRequiredObligations,
  regeneratedAuthorityMark,
  type AuthorityScene,
  type SceneAuthorityInputs,
} from '@/lib/server/teaching-package/assessment-authority';
import {
  screenBoardContractOf,
  screenDevelopmentVisualActions,
  type DevelopmentScreenOptions,
} from '@/lib/server/teaching-package/development-visual-actions';
import { buildSceneAlignmentBaseline } from '@/lib/server/teaching-package/alignment';
import { citedContentUnitIds } from '@/lib/server/teaching-package/content-unit-coverage';
import { namedFigures } from '@/lib/server/teaching-package/package-review-input';
import {
  TeachingPackageError,
  type TeachingPackageErrorCode,
} from '@/lib/server/teaching-package/errors';
import type { GovernedRegenerationContext } from '@/lib/server/teaching-package/governed-regeneration';
import {
  issuesAfterNarrationRepair,
  stageHasNarrationAudio,
} from '@/lib/server/teaching-package/narration-audio-issue';
import { liftSlideImages } from '@/lib/server/teaching-package/scene-regeneration-images';
import { bankQuizActions, isBankQuizScene } from '@/lib/server/teaching-package/bank-quiz-scene';
import {
  guideAnswerGuardFor,
  type GuideAnswerContext,
} from '@/lib/server/teaching-package/guide-answer-context';
import {
  guardedSceneContent,
  type GuideAnswerGuard,
} from '@/lib/server/teaching-package/guide-answer-guard';
import {
  DEFINITION_NOT_VERBATIM,
  definitionNotVerbatimIssue,
  guardDefinitions,
  guardedDefinitionSentences,
} from '@/lib/server/teaching-package/definition-verbatim-guard';
import {
  INTENT_DROPPED,
  INTENT_DROPPED_AFTER_FIX,
  droppedDerivedObligations,
  droppedIntentIds,
  editedSinceGeneration,
  formatIntentObligationsDirective,
  hasIntentDropMark,
  intentDroppedAfterFixIssue,
  intentDroppedIssue,
  intentLabelText,
  isIntentDropIssue,
  resolveSlideDerivedObligations,
  spokenTextOf,
} from '@/lib/server/teaching-package/intent-preservation';
import {
  guardKeyConceptHeading,
  keyConceptHeadingOf,
} from '@/lib/server/teaching-package/key-concept-titles';
import { createLogger } from '@/lib/logger';

const log = createLogger('RegenerateOneScene');
import {
  injectGuideAnswers,
  withoutHiddenAnswerKey,
} from '@/lib/server/teaching-package/guide-answers';
import {
  isGuideWrittenQuestionId,
  withGuideWrittenQuestions,
} from '@/lib/server/teaching-package/guide-written-attempts';
import {
  isBoardTeachingModel,
  isBoardV16Model,
  isBookPartPlacementModel,
  isDevelopmentTeachingModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isOneSlideCheckLesson,
  isTeacherParityModel,
} from '@/lib/server/teaching-package/book-coverage';
import { DERIVED_KEY_REVIEW, isBoardReviewIssue } from './whiteboard-episode/review-issues';
import {
  auditMathQuiz,
  solveUnkeyedCheck,
  quizEvidence,
  mathQuestionRules,
  unkeyedCheckDirective,
} from './whiteboard-episode/source-quality';
import { asksForTry } from '@/lib/server/teaching-package/try-prompt';
import { isAttemptCue, isStrongAttemptCue } from '@/lib/server/teaching-package/attempt-boundary';
import { retitledExerciseSolution } from '@/lib/server/teaching-package/exercise-slide-title';
import {
  normalizeQuizPoints,
  normalizeBoardTitles,
  normalizeSceneDigits,
  packageDigitStyle,
} from '@/lib/server/teaching-package/learner-first-source';
import {
  isMathSubject,
  normalizeSceneLogicNotation,
  packageLogicNotation,
} from '@/lib/server/teaching-package/math-logic-notation';
import {
  pinnedQuotesIn,
  readSacredQuotePins,
  sacredPolicyModeFor,
  sacredQuotesForPrompt,
  shownSceneTexts,
  singleSceneExerciseScope,
  singleSceneSacredFindings,
  stripSacredExerciseItems,
  stripSacredNarration,
  withCandidateQuotes,
  type SacredQuote,
  type SacredQuotePin,
} from '@/lib/server/teaching-package/sacred-text';
import {
  CHECK_QUIZ_KEY_UNVERIFIED,
  keyCorrection,
  keyedQuestionCount,
  referenceDirective,
  verifyCheckQuizKeys,
  type CheckQuizReference,
  type QuestionIdentity,
} from '@/lib/server/teaching-package/check-quiz-keys';
import { screenLectureBoardSacredText } from '@/lib/server/teaching-package/lecture-board-sacred-screen';
import { auditedQuestionDigest } from '@/lib/server/teaching-package/math-planner-counts';
import {
  bookQuestionDirective,
  withBookQuestions,
} from '@/lib/server/teaching-package/math-planner-stem';
import {
  screenLectureBoardValidation,
  type BoardGuardFindingsInput,
  type LectureBoardScreenReport,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { writeEditedWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/edit';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import type { SceneOutline } from '@/lib/types/generation';
import type { TeachingModelLineage } from '@/lib/types/teaching-package';
import type { AppScene, QuizQuestion, Scene } from '@/lib/types/stage';

/**
 * Reviewer `bookEvidence` item propagated during scientific correction (Variant C,
 * validated in `docs/frds/evidence-propagation-exp-2026-11-29/`).
 */
export interface ReviewEvidenceItem {
  check?: string;
  unitId?: string | null;
  quote: string;
}

export interface RegenerateOneSceneInput {
  /**
   * L3 correction B3 (C-R / O-4): whether a narration whose in-slide assessment fails the
   * academic-authority gate may be asked ONCE more with a correction (the bounded repair,
   * one more model call). `false` for a request made under editor permissions alone: no
   * repair call; what fails is kept as the gate keeps it (a required assessment stays
   * unvalidated and the slide carries `ACTIVITY_AUTHORITY_MISSING`), for the teacher to
   * correct by hand. Absent: the repair runs, as before.
   */
  authorityRepair?: boolean;
  /** The pre-image (a slide Scene). */
  scene: AppScene;
  /** Every Scene of the Stage, the pre-image included (page context + Action references). */
  scenes: readonly AppScene[];
  stage: AppStage;
  outlineSnapshot?: AppDocumentOutline;
  /** Approved figures from the saved outline's linked pinned source. */
  approvedWhiteboardVisuals?: readonly SourceVisualManifestEntry[];
  /** The reviewer's requirements for the AI — the edit directive. */
  instruction: string;
  /**
   * Variant C: relevant `bookEvidence` quotes from the reviewer's findings for this slide.
   * Absent or empty → prompts stay unchanged.
   */
  reviewEvidence?: readonly ReviewEvidenceItem[];
  /**
   * Variant C: original Content Units from the Teaching Package's pinned generation
   * attempt (`readAllContentUnitsForVersion`). Filtered strictly to this slide's cited
   * units plus any `reviewEvidence[].unitId` present in the same attempt — never newer
   * revisions or unrelated units. Absent or empty → prompts stay unchanged.
   */
  sourceUnits?: readonly SourceUnitText[];
  /**
   * Owner, 7 Dec 2026 (checked board only): what the board guard and validators corrected,
   * removed or flagged on the candidate, for the caller's diagnostics store. Called at
   * most once per screened candidate; never changes the result.
   */
  onBoardReport?: (report: LectureBoardScreenReport) => void;
  /**
   * Variant C: when true (automatic scientific correction), `summary` slides also receive
   * their relevant original Content Units under the standard source heading, matching the
   * experimentally validated E05/E06 behavior without relaxing `SOURCE_CONTEXT_ROLES` for
   * initial generation.
   */
  allowSummarySourceContext?: boolean;
  /**
   * D-5 A (2 Nov 2026): regenerate the slide's narration (its Actions) only.
   * The canvas is kept exactly as stored — no content model call, no image
   * re-offer — so an image the reviewer deleted never comes back.
   */
  narrationOnly?: boolean;
  /**
   * Owner, 14 Nov 2026 (a lesson part moved between slides): the slide's new
   * lesson-part list. The whole slide is rewritten, the candidate carries this
   * list, and the invariant check expects it instead of the pre-image's. Absent
   * → the list is kept exactly. A slide only; never with `narrationOnly`.
   */
  sourceContentUnitIds?: readonly string[];
  /**
   * With `sourceContentUnitIds`: the slide planned again from its new parts'
   * text (`replan-moved-slide.ts`). The slide is then generated FRESH from this
   * plan — no old canvas baseline, no old key points — keeping only its own place
   * and classification. Absent → the edit-mode rewrite of the current slide.
   */
  replannedOutline?: SceneOutline;
  /**
   * The package version's Teaching Model: a g5.v8 (teacher-parity) package
   * regenerates a solving slide under the visible-working rule, as its run did.
   */
  teachingModel?: TeachingModelLineage | null;
  /**
   * g5.v8 (4 Nov 2026): the book's exercise and «تأكد» check unit ids. Present
   * (with a teacher-parity model) → a slide citing one shows no verse or hadith item.
   */
  sacredExerciseUnitIds?: readonly string[];
  /**
   * g5.v11 (review finding 2): the package's pinned guide, read from the producing
   * attempt's `inputSnapshot.teacherGuide` (`guideAnswerContextOf`). Present → the
   * regenerated slide or quiz is checked like the run's (one corrected regeneration,
   * then D-19 without removal: the failing items lose their guide answer), and an
   * attempt's narration never reads its hidden key. Absent → unchanged.
   */
  guideAnswers?: GuideAnswerContext;
  /**
   * g5.v12 only (QZ-2, decision Q-AK): a check quiz the question bank imports is
   * regenerated from these references and every key is checked by code, as in the run;
   * an empty list refuses the regeneration (nothing is written: no key could be
   * verified). Absent → unchanged (every other scene and every other model).
   */
  checkQuizReferences?: readonly CheckQuizReference[];
  /** Mathematics Planner V3 only: whether a question asks the item its quiz is bound to. */
  checkQuizIdentityOf?: QuestionIdentity;
  /**
   * Mathematics Planner V3 only: the bound items these questions really ask, and how many
   * questions ask none. The new quiz never delivers less of its binding than the one it
   * replaces.
   */
  checkQuizDeliveredOf?: (questions: readonly unknown[]) => { refs: string[]; unmatched: number };
  /**
   * Mathematics Planner V3 only: the quiz is bound to the objective's one conceptual question,
   * and `sourceUnits` are exactly the passages it may be written from. It is written and
   * solved independently as in the run, whatever guide the lesson has for other items.
   */
  checkQuizConceptual?: true;
  /**
   * Mathematics Planner V3 only: the pictures the bound items cannot be read without, and no
   * other. The writer gets them as the run's own writer does. Absent: no picture is sent.
   */
  checkQuizFigures?: readonly PdfImage[];
  /**
   * Experiment C5.11 (owner, 2 Dec 2026), g5.v13 only: the book's key-concept units (id →
   * approved text). The regenerated slide's formal definitions are checked and written in
   * word for word by code, as in the run, so a later rewrite cannot drop them again; one
   * the code cannot write marks the slide `DEFINITION_NOT_VERBATIM`. Absent → unchanged.
   */
  definitionKeyConcepts?: ReadonlyMap<string, string>;
  /**
   * GTP DG1-WP3 T4 (D-08), g5.v13/g5.v14 MATH only: the book's `try_it` unit ids. A
   * `worked_example` slide citing one is a one-slide check, whose try line is its design,
   * so it is never refused as a try beside an answer. Absent → read from `guideAnswers`.
   */
  oneSlideCheckUnitIds?: readonly string[];
  /**
   * GTP Fix Plan V1.1 D2-review B2 (g5.v16): this is the AI reviewer's fix-loop
   * regeneration (origin `auto_fix`), the slide's one G1 regeneration -- a narration that
   * still drops a tagged intent leaves the advisory `INTENT_DROPPED_AFTER_FIX` note, never
   * the blocking mark. Absent → unchanged.
   */
  intentAfterFix?: boolean;
  aiCallFor: (stage: string, whiteboardWriter?: boolean) => AICallFn;
  /** Re-raise a route failure the generators swallowed (routed runs). */
  assertRouteAvailable?: () => void;
  /** Natural narration W1: persist sanitized validator codes on the scene-actions ledger row. */
  onNarrationIssues?: WriterIssues;
  registerPolicy: SpeechRegisterPolicy | null;
  /** The package's own whiteboard instruction profile (its retained attempt snapshot). */
  whiteboardInstructionProfile?: string;
  /** The package's own board capability, from the same retained snapshot. */
  whiteboardBoardCapability?: string;
  governed?: GovernedRegenerationContext;
  /** Refuse model-free fallback Actions (every package regeneration does). */
  refuseFallbackActions: boolean;
  now?: () => number;
  /** Test seams. */
  generateContent?: typeof generateSceneContent;
  generateActions?: typeof generateSceneActions;
}

export type RegenerateOneSceneResult =
  | {
      ok: true;
      scene: AppScene;
      unchanged?: boolean;
      scientificIssueReports?: ScientificIssueReportInput[];
    }
  | { ok: false; code: TeachingPackageErrorCode; message: string; details?: unknown };

function failure(
  code: TeachingPackageErrorCode,
  message: string,
  details?: unknown,
): RegenerateOneSceneResult {
  return { ok: false, code, message, ...(details === undefined ? {} : { details }) };
}

/**
 * Quran and hadith (plan Q-4, Q-5, Q-7, Q-14) on a package generated under the
 * rule (its outline record carries pins): the pre-image's pinned quotes are the
 * exact book text the prompts may show. A package without pins is unchanged.
 */
function sacredContextOf(
  input: RegenerateOneSceneInput,
): { pins: SacredQuotePin[]; quotes: SacredQuote[] } | null {
  const pins = readSacredQuotePins(input.outlineSnapshot?.sacredQuotes);
  if (!pins) return null;
  return { pins, quotes: pinnedQuotesIn(shownSceneTexts([input.scene]), pins) };
}

function sacredPromptOf(input: RegenerateOneSceneInput) {
  const sacred = sacredContextOf(input);
  if (!sacred) return {};
  // S-9 (L-2): decided per LESSON like the planner — the full block when the
  // package pins any book quote or the Stage is ARABIC, else the short line.
  const mode = sacredPolicyModeFor({ subjectCode: input.stage.subjectCode, pins: sacred.pins });
  return { sacredText: { quotes: sacredQuotesForPrompt(sacred.quotes), mode } };
}

/**
 * Lecture whiteboard plan W4 (§5.9): before the alignment stamp and the checks, a board
 * that shows a verse or hadith is removed (its speech stays). A copy when it changed.
 */
function sacredScreenedBoard(
  input: RegenerateOneSceneInput,
  candidate: AppScene,
  /** GTP DG4-L2: the g5.v16 guard's findings for this candidate (codes and evidence). */
  guardFindings?: BoardGuardFindingsInput | null,
): AppScene {
  // The run's source quotes: every pinned quote the package shows on any slide, not only
  // this one's, plus the candidate's own (W4 review).
  const pins = readSacredQuotePins(input.outlineSnapshot?.sacredQuotes);
  const quotes = pins
    ? withCandidateQuotes(candidate, pins, pinnedQuotesIn(shownSceneTexts(input.scenes), pins))
    : [];
  const copy = { ...candidate };
  let changed = screenLectureBoardSacredText(copy, quotes);
  // GTP DG4-L1 (d-14, R-310 Q2): the board validators, after the sacred screen — enforced
  // on the checked board, warn-only on every other governed board scene.
  if (input.governed) {
    const before = copy.actions;
    const checkedBoard = isBoardV16Model(input.teachingModel, input.stage.subjectCode);
    screenLectureBoardValidation(copy, {
      mode: checkedBoard ? 'enforce' : 'warn-only',
      sourceTexts: (input.sourceUnits ?? []).map((unit) => unit.text),
      ...(checkedBoard && input.onBoardReport ? { onReport: input.onBoardReport } : {}),
      subjectCode: input.stage.subjectCode ?? null,
      guardFindings: guardFindings ?? null,
    });
    changed = changed || copy.actions !== before || copy.visualValidation !== undefined;
  }
  return changed ? copy : candidate;
}

/**
 * GTP fix-plan V1.1 E-review B1: the run's source quotes for the g5.v16 screen's cut
 * refusal, exactly as `sacredScreenedBoard` reads them (`[]` for a package without pins).
 */
function developmentScreenOptionsOf(
  input: RegenerateOneSceneInput,
  candidate: AppScene,
): DevelopmentScreenOptions {
  const pins = readSacredQuotePins(input.outlineSnapshot?.sacredQuotes);
  return {
    sacredQuotes: pins
      ? withCandidateQuotes(candidate, pins, pinnedQuotesIn(shownSceneTexts(input.scenes), pins))
      : [],
  };
}

/** Narration stripped of quotes, then the one-scene checks; a finding writes nothing. */
function sacredTextRefusal(
  input: RegenerateOneSceneInput,
  candidate: AppScene,
): RegenerateOneSceneResult | null {
  const sacred = sacredContextOf(input);
  if (!sacred) return null;
  // S-5: the candidate's own pinned quotes too, so its narration repair and
  // checks know every quote it shows.
  const quotes = withCandidateQuotes(candidate, sacred.pins, sacred.quotes);
  // H-2 (4 Nov 2026 rule): an exercise or check slide of a g5.v8 package drops
  // its verse and hadith items before the narration repair and the checks.
  const scope = isTeacherParityModel(input.teachingModel)
    ? singleSceneExerciseScope(
        candidate,
        [
          ...(candidate.sourceContentUnitIds ?? []),
          ...(input.outlineSnapshot?.outlines.find((outline) => outline.id === candidate.outlineId)
            ?.sourceContentUnitIds ?? []),
        ],
        input.sacredExerciseUnitIds,
      )
    : undefined;
  if (scope) stripSacredExerciseItems([candidate], quotes, scope);
  stripSacredNarration([candidate], quotes);
  const findings = singleSceneSacredFindings(candidate, sacred.pins, quotes, scope);
  if (findings.length === 0) return null;
  return failure(
    'SACRED_TEXT_ALTERED',
    `${findings.map((finding) => `${finding.code}: ${finding.message}`).join('; ')}; nothing was written`,
    { findings: findings.map((finding) => finding.code) },
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The fields a regeneration never changes (plan §7.3.2). `sourceContentUnitIds`
 * is the one exception, and only when a lesson part was moved (owner, 14 Nov
 * 2026): then the candidate must carry exactly `expectedUnitIds`.
 */
export function regenerationInvariantViolations(
  pre: AppScene,
  candidate: AppScene,
  expectedUnitIds?: readonly string[],
): string[] {
  const violations: string[] = [];
  const check = (field: string, before: unknown, after: unknown) => {
    if (!deepEqual(before, after)) violations.push(field);
  };
  check('id', pre.id, candidate.id);
  check('order', pre.order, candidate.order);
  check('type', pre.type, candidate.type);
  check('stageId', pre.stageId, candidate.stageId);
  check('outlineId', pre.outlineId, candidate.outlineId);
  if (pre.content.type === 'slide' && candidate.content.type === 'slide') {
    check('canvas.type', pre.content.canvas.type, candidate.content.canvas.type);
    check('contentRole', pre.content.contentRole, candidate.content.contentRole);
    check('contentKind', pre.content.contentKind, candidate.content.contentKind);
  } else if (pre.content.type !== 'quiz' || candidate.content.type !== 'quiz') {
    violations.push('content.type');
  }
  check('teachingStage', pre.teachingStage, candidate.teachingStage);
  check('teachingSkills', pre.teachingSkills, candidate.teachingSkills);
  check('learningObjectives', pre.learningObjectives, candidate.learningObjectives);
  check(
    'sourceContentUnitIds',
    expectedUnitIds ? [...expectedUnitIds] : pre.sourceContentUnitIds,
    candidate.sourceContentUnitIds,
  );
  return violations;
}

/**
 * The outline seeded from the persisted Scene, with the fields a regeneration
 * must keep taken from the pre-image ONLY. The stored plan may carry values the
 * persisted Scene never received (package Scenes are stored without
 * `sourceContentUnitIds`), and `buildCompleteScene` copies them from the
 * outline — which would fail the invariant check after both model calls.
 */
function seededOutline(
  pre: AppScene,
  snapshot: AppDocumentOutline | undefined,
  scenes: readonly AppScene[],
): SceneOutline {
  const seeded = outlineFromScene(pre as Scene, ownPlanSnapshot(pre, snapshot, scenes));
  const {
    mediaGenerations: _stripped,
    teachingStage: _plannedStage,
    teachingSkills: _plannedSkills,
    sourceContentUnitIds: _plannedUnits,
    ...withoutMedia
  } = seeded as SceneOutline & { mediaGenerations?: unknown };
  return {
    ...withoutMedia,
    ...(pre.teachingStage ? { teachingStage: pre.teachingStage } : {}),
    ...(pre.teachingSkills ? { teachingSkills: pre.teachingSkills } : {}),
    ...(pre.sourceContentUnitIds ? { sourceContentUnitIds: [...pre.sourceContentUnitIds] } : {}),
  };
}

/**
 * The re-plan's content (key points, description, visuals, assistance) with the
 * slide's own title, place and classification (owner, 14 Nov 2026), so the
 * regeneration invariants hold and a move renames nothing: title, outline id,
 * type, order, slide type, content role and kind, teaching stage and Skills
 * come from the seeded outline.
 */
function withSlideIdentity(
  planned: SceneOutline,
  seeded: SceneOutline,
  unitIds: readonly string[] | undefined,
): SceneOutline {
  const {
    mediaGenerations: _media,
    slideType: _slideType,
    contentRole: _contentRole,
    contentKind: _contentKind,
    teachingStage: _stage,
    teachingSkills: _skills,
    sourceContentUnitIds: _units,
    ...content
  } = planned as SceneOutline & { mediaGenerations?: unknown };
  return {
    ...content,
    id: seeded.id,
    type: seeded.type,
    order: seeded.order,
    title: seeded.title,
    ...(seeded.slideType !== undefined ? { slideType: seeded.slideType } : {}),
    ...(seeded.contentRole !== undefined ? { contentRole: seeded.contentRole } : {}),
    ...(seeded.contentKind !== undefined ? { contentKind: seeded.contentKind } : {}),
    ...(seeded.teachingStage !== undefined ? { teachingStage: seeded.teachingStage } : {}),
    ...(seeded.teachingSkills !== undefined ? { teachingSkills: seeded.teachingSkills } : {}),
    ...(unitIds ? { sourceContentUnitIds: [...unitIds] } : {}),
  };
}

/**
 * A regeneration writes new narration and never synthesizes audio (4 Oct
 * 2026). On a package that uses TTS, its unvoiced lines are marked exactly as
 * the package build marks them, so the reviewer sees "Regenerate audio"
 * instead of a silent slide with no mark.
 */
function withNarrationAudioMark(candidate: AppScene, scenes: readonly AppScene[]): AppScene {
  if (!stageHasNarrationAudio(scenes)) return candidate;
  const issues = issuesAfterNarrationRepair(candidate.generationIssues, candidate);
  const { generationIssues: _built, ...rest } = candidate;
  return (issues ? { ...rest, generationIssues: issues } : rest) as AppScene;
}

/** A legacy Scene without `outlineId` keeps none (the outline id is its own id). */
function withPreImageOutlineId(pre: AppScene, built: AppScene): AppScene {
  if (pre.outlineId !== undefined) return built;
  const { outlineId: _seeded, ...rest } = built;
  return rest as AppScene;
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * g5.v11 (review finding 2): the guard over the package's outline, its run's
 * settlements restored, and the outline to generate with its guide blocks rebuilt for
 * its current plan (re-review finding 2) — or null (no guide pinned). `guard` is null
 * when this outline holds no keyed item. Re-review finding 3: the plans are made with
 * THIS outline in the package's outline, so a moved lesson part's slide is planned with
 * its new units, never the stored ones.
 */
function guideGuardOf(
  input: RegenerateOneSceneInput,
  outline: SceneOutline,
): {
  guard: GuideAnswerGuard | null;
  outline: SceneOutline;
  /** Owner (17 Nov 2026): the attempt's engine-written questions (keyed or not). */
  written: QuizQuestion[];
} | null {
  if (!input.guideAnswers) return null;
  // A moved part's slide is planned with the units it will carry.
  const planned = input.sourceContentUnitIds
    ? { ...outline, sourceContentUnitIds: [...input.sourceContentUnitIds] }
    : outline;
  const stored = (input.outlineSnapshot?.outlines ?? []) as SceneOutline[];
  const outlines = stored.some((entry) => entry.id === planned.id)
    ? stored.map((entry) => (entry.id === planned.id ? planned : entry))
    : [...stored, planned];
  const guard = guideAnswerGuardFor(input.guideAnswers, outlines);
  const [rebuilt] = injectGuideAnswers([planned], guard.effectivePlans(), guard.leftOut());
  return {
    guard: guard.planOf(outline.id) ? guard : null,
    written: guard.writtenQuestionsOf(outline.id),
    // Only the guide blocks change; the generated outline keeps its own fields.
    outline:
      rebuilt && rebuilt !== planned
        ? { ...outline, description: rebuilt.description, keyPoints: rebuilt.keyPoints }
        : outline,
  };
}

/** Re-review finding 5c: a regenerated slide that still states a checked answer is not kept. */
const GUIDE_LEAK_KEPT_AS_IT_WAS =
  "the regenerated slide still states a checked answer before the learner's try; the slide was kept as it was";

/**
 * Lesson 2-5 (17 Nov 2026, item 214 scene 33): a regenerated solution slide that asks the
 * learner to try on the screen that shows the answer is not kept: the try belongs on a
 * slide or attempt before it, which no single-slide edit can add.
 */
const TRY_ON_SOLUTION_KEPT_AS_IT_WAS =
  'the regenerated solution slide asks the learner to try on the screen that shows the answer; the slide was kept as it was';

/**
 * GTP DG1-WP3 T4 (D-08): a g5.v13/g5.v14 MATH one-slide check is ONE `worked_example` slide
 * that states its «تحقق من فهمك» items, asks for a try, then solves (C1/C2), so its try line
 * is the design, not a try beside an answer. Such a slide cites a `try_it` unit of a
 * one-slide-check lesson: from `oneSlideCheckUnitIds` (the run's book map) or, without it,
 * from the pinned guide context's book map when that context marks one-slide checks.
 */
function isOneSlideCheckSlide(input: RegenerateOneSceneInput): boolean {
  const checkUnitIds =
    input.oneSlideCheckUnitIds ??
    (input.guideAnswers?.oneSlideChecks === true
      ? input.guideAnswers.book.units
          .filter((unit) => unit.element === 'try_it')
          .map((unit) => String(unit.contentUnitId))
      : []);
  if (checkUnitIds.length > 0) {
    const checks = new Set(checkUnitIds);
    return (input.scene.sourceContentUnitIds ?? []).some((id) => checks.has(String(id)));
  }
  // Review m6: no retained run context (no book map, no pinned guide). On a one-slide-check
  // lesson (v13/v14 MATH by the Stage's subject), a worked example with no attempt quiz
  // before it whose STORED narration already asks for the try is that check: its try line
  // is its design. An exercise solution (after its attempt quiz) keeps the refusal.
  if (!isOneSlideCheckLesson(input.teachingModel, input.stage.subjectCode)) return false;
  const pre = input.scene;
  if (pre.content.type !== 'slide' || pre.content.contentRole !== 'worked_example') return false;
  const index = input.scenes.findIndex((scene) => scene.id === pre.id);
  for (let at = index - 1; at >= 0; at -= 1) {
    const previous = input.scenes[at]!;
    if (previous.type === 'quiz') return false;
    if (previous.type === 'slide') break;
  }
  return (pre.actions ?? []).some(
    (action) => action.type === 'speech' && isAttemptCue((action as { text?: unknown }).text),
  );
}

/** g5.v11: whether a regenerated solution slide poses a try (see the note above). */
function posesTryOnSolution(
  input: RegenerateOneSceneInput,
  elements: ReadonlyArray<Record<string, unknown>>,
  actions?: ReadonlyArray<{ type: string; text?: unknown }>,
): boolean {
  const pre = input.scene;
  if (!isGuideAnswerModel(input.teachingModel)) return false;
  if (pre.content.type !== 'slide' || pre.content.contentRole !== 'worked_example') return false;
  if (isOneSlideCheckSlide(input)) return false;
  // GTP DG2 C7 (g5.v16 only): the DG1-WP3 boundary classifier's strong cue set (which
  // includes `TRY_PROMPT`) decides, so the check never depends on one spoken phrase. Every
  // pinned version keeps the fixed `TRY_PROMPT` detector unchanged.
  const posesTry = isDevelopmentTeachingModel(input.teachingModel)
    ? isStrongAttemptCue
    : asksForTry;
  if (elements.some((element) => posesTry(element.content))) return true;
  return (actions ?? []).some((action) => action.type === 'speech' && posesTry(action.text));
}

/**
 * Format reviewer `bookEvidence` quotes for regeneration context (Variant C).
 * Empty quotes are skipped; identical entries are deduplicated; missing evidence
 * returns `''` without inventing content.
 */
export function formatReviewEvidenceBlock(
  evidence: readonly ReviewEvidenceItem[] | undefined,
): string {
  if (!evidence?.length) return '';
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of evidence) {
    const quote = item.quote?.trim() ?? '';
    if (!quote) continue;
    const check = item.check?.trim() ?? '';
    const unitId = item.unitId?.trim() ?? '';
    const key = `${check}|${unitId}|${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const meta = [check, unitId ? `الوحدة ${unitId}` : ''].filter(Boolean).join('، ');
    lines.push(meta ? `- (${meta}) «${quote}»` : `- «${quote}»`);
  }
  if (lines.length === 0) return '';
  return `الدليل المصدري المعتمد من الكتاب (التزم به حرفيًا ولا تخترع قيمًا أو صيغًا غير موجودة فيه):\n${lines.join('\n')}\n\nUse the source and reviewer evidence for the affected scientific claim. Treat the old planner's note, visual interpretation and prior slide as context for the teaching purpose and the edit, not as evidence against the source. Preserve unaffected parts, their own givens and conditions, and valid equivalent formulations. Keep the Flow, Skills and learner answer boundaries.`;
}

/**
 * Filter caller-supplied original-attempt Content Units strictly to those relevant to
 * this slide: its cited `sourceContentUnitIds` plus any `reviewEvidence[].unitId` that
 * exists in the same pinned attempt. Never includes unrelated units or invents missing ones.
 */
export function resolveRegenerationSourceUnits(
  outline: SceneOutline,
  sourceUnits: readonly SourceUnitText[] | undefined,
  reviewEvidence: readonly ReviewEvidenceItem[] | undefined,
): { relevantUnits: SourceUnitText[]; outlineForSource: SceneOutline } {
  if (!sourceUnits?.length) {
    return { relevantUnits: [], outlineForSource: outline };
  }
  const byId = new Map<string, SourceUnitText>();
  for (const unit of sourceUnits) {
    const id = String(unit.id ?? '').trim();
    if (id && unit.text?.trim()) byId.set(id, unit);
  }
  const wantedIds: string[] = [];
  const seen = new Set<string>();
  const addId = (raw: string | null | undefined) => {
    const id = String(raw ?? '').trim();
    if (!id || seen.has(id) || !byId.has(id)) return;
    seen.add(id);
    wantedIds.push(id);
  };
  for (const id of outline.sourceContentUnitIds ?? []) addId(id);
  for (const item of reviewEvidence ?? []) addId(item.unitId);
  if (wantedIds.length === 0) {
    return { relevantUnits: [], outlineForSource: outline };
  }
  const relevantUnits = wantedIds.map((id) => byId.get(id)!);
  const outlineForSource: SceneOutline = {
    ...outline,
    sourceContentUnitIds: wantedIds,
  };
  return { relevantUnits, outlineForSource };
}

/** Legacy scenes can read their linked plan's citations without changing saved scene identity. */
function sourceOutlineOf(input: RegenerateOneSceneInput, outline: SceneOutline): SceneOutline {
  return outline.sourceContentUnitIds !== undefined
    ? outline
    : { ...outline, sourceContentUnitIds: citedContentUnitIds(input.scene, input.outlineSnapshot) };
}

export async function regenerateOneScene(
  input: RegenerateOneSceneInput,
): Promise<RegenerateOneSceneResult> {
  const pre = input.scene;
  if (input.stage.teachingMode === 'whiteboard' && pre.type !== 'quiz') {
    if (
      pre.type !== 'whiteboard-episode' ||
      input.narrationOnly ||
      input.replannedOutline ||
      input.sourceContentUnitIds
    ) {
      return failure(
        'SCENE_TYPE_NOT_REGENERABLE',
        'Only a whole native episode can be regenerated in Whiteboard-Only mode',
      );
    }
    const outline = input.outlineSnapshot?.outlines.find(({ id }) => id === pre.outlineId);
    if (outline?.type !== 'whiteboard-episode' || !input.outlineSnapshot) {
      return failure('SCENE_RUNTIME_UNAVAILABLE', 'The episode has no saved native plan');
    }
    const pinned = citedContentUnitIds(pre, input.outlineSnapshot);
    try {
      const result = await writeEditedWhiteboardEpisode({
        ...input,
        outline: { ...outline, order: pre.order, sourceContentUnitIds: pinned },
        outlines: input.outlineSnapshot.outlines,
        outlineRecord: input.outlineSnapshot,
        sceneId: pre.id,
        previous: pre,
        approvedVisuals: input.approvedWhiteboardVisuals,
      });
      return { ok: true, ...result };
    } catch (error) {
      if (error instanceof TeachingPackageError)
        return failure(error.code, error.message, error.details);
      throw error;
    }
  }
  if (
    input.sourceContentUnitIds &&
    (input.narrationOnly || pre.type !== 'slide' || pre.content.type !== 'slide')
  ) {
    return failure(
      'SCENE_TYPE_NOT_REGENERABLE',
      'only a whole slide can take or give up a lesson part',
    );
  }
  if (input.narrationOnly && (pre.type !== 'slide' || pre.content.type !== 'slide')) {
    return failure(
      'SCENE_TYPE_NOT_REGENERABLE',
      'only a slide’s narration can be regenerated alone',
    );
  }
  if (isBankQuizScene(pre)) {
    // W6: the questions live in the Kafuo question bank; nothing is generated.
    return failure(
      'BANK_QUIZ_NOT_REGENERABLE',
      'this quiz shows the approved question-bank questions; it cannot be regenerated',
    );
  }
  if (pre.type === 'quiz' && pre.content.type === 'quiz') return regenerateQuizScene(input);
  if (pre.type !== 'slide' || pre.content.type !== 'slide') {
    return failure('SCENE_TYPE_NOT_REGENERABLE', 'only slides and quizzes can be regenerated');
  }
  if (input.narrationOnly) return regenerateSlideNarration(input);
  const assertRoute = input.assertRouteAvailable ?? (() => {});
  const generateContent = input.generateContent ?? generateSceneContent;
  const now = input.now ?? Date.now;

  // 1. The outline, seeded from the persisted Scene and its stored plan. No AI
  //    image generation: planned media generations are stripped. A moved lesson
  //    part (owner, 14 Nov 2026) replaces the content fields with the re-plan.
  const seeded = seededOutline(pre, input.outlineSnapshot, input.scenes);
  const replanned = input.replannedOutline
    ? withSlideIdentity(input.replannedOutline, seeded, input.sourceContentUnitIds)
    : null;
  // g5.v11: the guard planned with THIS outline (a moved part's new units, re-review
  // finding 3), and the outline's guide blocks rebuilt for its current plan.
  const guided = guideGuardOf(input, replanned ?? seeded);
  const outline = guided?.outline ?? replanned ?? seeded;
  const legacyInPlace =
    outline.slideType === undefined &&
    outline.contentRole === undefined &&
    outline.contentKind === undefined;
  const evidenceBlock = formatReviewEvidenceBlock(input.reviewEvidence);
  const sourceVisuals = input.outlineSnapshot?.sourceVisuals;
  let suggestedImageIds = outline.suggestedImageIds;
  if (evidenceBlock && !replanned) {
    const shownSources = new Set(
      pre.content.canvas.elements.flatMap((element) =>
        element.type === 'image' ? [element.src] : [],
      ),
    );
    const reviewedFigures = new Set(
      (input.reviewEvidence ?? []).flatMap(({ quote }) => namedFigures(quote)),
    );
    // Older selections may point at a deleted or misattributed asset. A correction
    // can reuse what is visible or a figure explicitly identified by the reviewer.
    suggestedImageIds = sourceVisuals
      ?.filter(
        ({ id, servingPath }) =>
          shownSources.has(servingPath) || reviewedFigures.has(id.replace(/^src-/, 'src_')),
      )
      .map(({ id }) => id);
  }

  // 2. Book images (§7.4). A re-planned slide starts from an empty canvas: only the
  //    visuals its new plan selects are offered, never the old slide's images.
  const lifted = liftSlideImages({
    canvas: replanned
      ? { elements: [], background: pre.content.canvas.background }
      : pre.content.canvas,
    sourceVisuals,
    suggestedImageIds,
    // The app outline type predates the planner field; the stored plan carries it.
    visualPlan: (outline as { visualPlan?: VisualPlan }).visualPlan,
  });
  if (!lifted.ok) return failure(lifted.code, lifted.message);
  const { baseline, assignedImages, imageMapping } = lifted.lifted;
  const hasImageMapping = Object.keys(imageMapping).length > 0;

  // 3. Content (single shot), in edit mode.
  const stage = input.stage;
  const agents = stage.generatedAgentConfigs;
  const languageDirective = input.registerPolicy?.directive ?? stage.languageDirective ?? '';
  let contentFailure: { code: string; detail?: string } | undefined;
  let content: Awaited<ReturnType<typeof generateSceneContent>>;
  // g5.v11 (review finding 2): the regenerated slide is checked like the run's.
  const guard = guided?.guard ?? null;
  let settledOutline = outline;
  const sourceOutline = sourceOutlineOf(input, outline);
  const { relevantUnits, outlineForSource } = resolveRegenerationSourceUnits(
    sourceOutline,
    input.sourceUnits,
    input.reviewEvidence,
  );
  const effectiveEditDirective = [input.instruction, evidenceBlock].filter(Boolean).join('\n\n');

  const generateSlide = (fromOutline: SceneOutline, correctiveNote?: string) => {
    const contentOutline: SceneOutline = {
      ...fromOutline,
      ...(relevantUnits.length > 0
        ? { sourceContentUnitIds: outlineForSource.sourceContentUnitIds }
        : {}),
      // A finding can invalidate a stored interpretation without changing the asset identity.
      ...(evidenceBlock ? { imagePlans: undefined } : {}),
    };
    const correction = [replanned ? evidenceBlock : '', correctiveNote]
      .filter(Boolean)
      .join('\n\n');
    return generateContent(contentOutline, input.aiCallFor(sceneContentStage('slide')), {
      agents,
      languageDirective,
      ...(stage.textDirection ? { textDirection: stage.textDirection } : {}),
      allowProceduralSkill: true,
      ...(assignedImages.length > 0 ? { assignedImages } : {}),
      ...(hasImageMapping ? { imageMapping } : {}),
      // A re-planned slide is generated fresh from its plan, as an inserted slide
      // is; every other regeneration edits the current slide.
      ...(replanned ? {} : { editDirective: effectiveEditDirective, baselineContent: baseline }),
      sourceUnits: relevantUnits,
      allowSummarySourceContext: input.allowSummarySourceContext,
      scientificCorrection: Boolean(evidenceBlock),
      ...(input.governed
        ? { resolvedSkills: input.governed.resolvedSkills, flowContext: input.governed.flowContext }
        : {}),
      ...(isTeacherParityModel(input.teachingModel) ? { visibleWorkingSteps: true } : {}),
      // g5.v10 (learner-first plan W4): the same canvas rules as the run.
      ...(isLearnerFirstModel(input.teachingModel) ? { learnerFirst: true } : {}),
      // g5.v12 (W2.5): the opener carries no objectives and no big idea, as in the run.
      ...(isBookPartPlacementModel(input.teachingModel) ? { bookPartOpener: true } : {}),
      ...sacredPromptOf(input),
      ...(correction ? { correctiveNote: correction } : {}),
      onFailure: (event) => {
        contentFailure = event;
      },
    });
  };
  try {
    content = await generateSlide(outline);
    if (guard && content && 'elements' in content) {
      assertRoute();
      const checked = await guardedSceneContent(
        guard,
        outline,
        content,
        async (fromOutline, correction) => {
          const next = await generateSlide(fromOutline, correction);
          assertRoute();
          return next && 'elements' in next ? next : null;
        },
        { removal: false },
      );
      // Re-review finding 5c: still stating a checked answer before the try → the slide
      // stays as it was before this regeneration (nothing is written).
      if (checked.leaks.length > 0) {
        return failure(
          input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
          GUIDE_LEAK_KEPT_AS_IT_WAS,
          { failure: 'GUIDE_ANSWER_LEAK' },
        );
      }
      content = checked.content;
      settledOutline = checked.outline;
    }
  } catch (error) {
    assertRoute();
    if (error instanceof TeachingPackageError)
      return failure(error.code, error.message, error.details);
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
  // Owner, 26 Nov 2026 (local recheck): a regeneration that brings nothing to show is
  // never saved as a success — a blank page's Regenerate came back with an empty canvas
  // and the teacher saw «the slide was regenerated» over an empty slide.
  if (content.elements.length === 0) {
    return failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      'the regenerated slide came back empty; nothing was written',
      { failure: 'EMPTY_SLIDE' },
    );
  }
  // Lesson 2-5 (17 Nov 2026): a try on the screen that shows the answer → kept as it was.
  if (posesTryOnSolution(input, content.elements as never)) {
    return failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      TRY_ON_SOLUTION_KEPT_AS_IT_WAS,
      { failure: 'TRY_ON_SOLUTION_SLIDE' },
    );
  }
  // Experiment C5.11 (owner, 2 Dec 2026): the slide's formal definitions stand word for
  // word before the narration is written, as in the run (`definition-verbatim-guard.ts`).
  let definitionsUnresolved: string[] = [];
  if (input.definitionKeyConcepts) {
    const outlines = (input.outlineSnapshot?.outlines ?? []) as SceneOutline[];
    const sentences = guardedDefinitionSentences(
      settledOutline,
      outlines.some((outline) => outline.id === settledOutline.id)
        ? outlines.map((outline) => (outline.id === settledOutline.id ? settledOutline : outline))
        : [...outlines, settledOutline],
      input.definitionKeyConcepts,
    );
    if (sentences.length > 0) {
      const guarded = guardDefinitions(content.elements as never, sentences);
      if (guarded.written.length > 0) {
        content = { ...content, elements: guarded.elements as never };
        log.info(
          `Regenerated slide ${pre.id}: DEFINITION_WRITTEN — ${guarded.written.length} definition sentence(s) written in word for word by code`,
        );
      }
      definitionsUnresolved = guarded.unresolved;
    }
  }
  // Experiment C5.17 (owner, 2 Dec 2026), g5.v13 only: a regenerated key-concept slide keeps
  // its official heading («مفهوم أساسي: <title>»); one the fix dropped is written back by code.
  const keyConceptHeading = input.definitionKeyConcepts
    ? keyConceptHeadingOf(settledOutline)
    : undefined;
  if (keyConceptHeading) {
    const kept = guardKeyConceptHeading(content.elements as never, keyConceptHeading);
    if (kept.written) {
      content = { ...content, elements: kept.elements as never };
      log.info(`Regenerated slide ${pre.id}: KEY_CONCEPT_HEADING_WRITTEN by code`);
    }
  }

  // 4. Actions under the register policy; fallback defaults refused.
  // Each lifted book image reaches narration with its own planned note.
  const imageNotes = hasImageMapping
    ? buildNarrationImageNotes(
        {
          suggestedImageIds: assignedImages.map(({ id }) => id),
          ...(evidenceBlock ? {} : { imagePlans: outline.imagePlans }),
        },
        assignedImages,
        imageMapping,
      )
    : undefined;
  // A moved lesson part (owner, 14 Nov 2026): the narration follows the move too,
  // so the narration model gets the same directive as the content model.
  // g5.v10 (learner-first plan W4): EVERY edit's instruction reaches the narration
  // too (an AI-review fix changed «اليمين» to «اليسار» on the canvas only, item 208
  // slide 21), and the narration is checked against the new canvas.
  const learnerFirst = isLearnerFirstModel(input.teachingModel);
  const narrationDirective =
    evidenceBlock || input.sourceContentUnitIds || (learnerFirst && !replanned)
      ? input.instruction
      : undefined;
  const generatedActions = await slideActions(input, settledOutline, content, {
    imageNotes,
    ...(narrationDirective ? { directive: narrationDirective } : {}),
    ...(learnerFirst ? { learnerFirst: true } : {}),
    ...(guard ? { guard } : {}),
  });
  if (!generatedActions.ok) return generatedActions;
  const actions = generatedActions.actions;
  if (posesTryOnSolution(input, content.elements as never, actions as never)) {
    return failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      TRY_ON_SOLUTION_KEPT_AS_IT_WAS,
      { failure: 'TRY_ON_SOLUTION_SLIDE' },
    );
  }

  // 5. Assembly: same id, carried assistance, the pre-image's canvas frame.
  const built = buildCompleteScene(
    settledOutline,
    withCarriedAssistance(content, pre as Scene),
    actions,
    pre.stageId,
    { sceneId: pre.id },
  ) as AppScene | null;
  if (!built || built.content.type !== 'slide') {
    return failure('SCENE_CONTENT_GENERATION_FAILED', 'the slide could not be assembled');
  }
  if (!legacyInPlace) {
    try {
      // WB-C04: the slide guard above narrows `built.content`; the assertion reads only these.
      assertGeneratedSlideScene({ title: built.title, content: built.content });
    } catch (error) {
      return failure('SCENE_CONTENT_GENERATION_FAILED', (error as Error).message);
    }
  }
  const preCanvas = pre.content.canvas;
  let candidate: AppScene = {
    ...withPreImageOutlineId(pre, built),
    createdAt: pre.createdAt,
    updatedAt: now(),
    content: {
      ...built.content,
      canvas: {
        ...built.content.canvas,
        id: preCanvas.id,
        viewportSize: preCanvas.viewportSize,
        viewportRatio: preCanvas.viewportRatio,
        theme: preCanvas.theme,
      },
    },
    ...(pre.teachingStage !== undefined ? { teachingStage: pre.teachingStage } : {}),
    ...(pre.teachingSkills !== undefined ? { teachingSkills: pre.teachingSkills } : {}),
    ...(pre.learningObjectives !== undefined ? { learningObjectives: pre.learningObjectives } : {}),
    // A moved lesson part (owner, 14 Nov 2026) sets the new list; otherwise kept.
    ...(input.sourceContentUnitIds
      ? { sourceContentUnitIds: [...input.sourceContentUnitIds] }
      : pre.sourceContentUnitIds !== undefined
        ? { sourceContentUnitIds: pre.sourceContentUnitIds }
        : {}),
  } as AppScene;
  candidate = learnerFirstNormalized(input, candidate);
  candidate = logicNotationNormalized(input, candidate);
  // Lesson 2-5 (17 Nov 2026, g5.v11): an exercise solution slide's title names exactly
  // the exercises its new canvas solves (scene 35: «حل التمارين ٤–٦» over ex 20 alone).
  if (isGuideAnswerModel(input.teachingModel) && candidate.content.type === 'slide') {
    const retitled = retitledExerciseSolution(candidate.title ?? '', candidate.content.canvas);
    if (retitled) {
      candidate = {
        ...candidate,
        title: retitled.title,
        content: { ...candidate.content, canvas: retitled.content },
      } as AppScene;
    }
  }
  candidate = withAuthorityMissing(
    sacredScreenedBoard(input, candidate, generatedActions.boardGuardFindings),
    generatedActions.authorityMissing,
    generatedActions.recheckDropped,
  );
  // GTP DG4: screened before the baseline stamp, so the stamp covers the kept actions
  // (`validatedSlideCandidate` screens again: then a no-op returning the same scene).
  candidate = screenDevelopmentVisualActions(
    candidate,
    input.teachingModel,
    developmentScreenOptionsOf(input, candidate),
  );
  if (input.governed) {
    // A governed regeneration is a fresh generation-origin baseline (W4.4).
    const stamped = buildSceneAlignmentBaseline(candidate, { origin: 'generation', now: now() });
    if (stamped) candidate = { ...candidate, alignmentBaseline: stamped };
  }
  // Experiment C5.11: a definition the code could not write in marks the slide.
  if (definitionsUnresolved.length > 0) {
    log.warn(
      `Regenerated slide ${pre.id}: ${definitionsUnresolved.length} definition sentence(s) not word for word and not writable by code; marked ${DEFINITION_NOT_VERBATIM}`,
    );
    candidate = {
      ...candidate,
      generationIssues: [
        ...(candidate.generationIssues ?? []).filter(
          (issue) => issue.code !== DEFINITION_NOT_VERBATIM,
        ),
        definitionNotVerbatimIssue(definitionsUnresolved),
      ],
    } as AppScene;
  }

  // 6. Validation (repeated inside the store write).
  return validatedSlideCandidate(
    input,
    candidate,
    settledOutline.id,
    generatedActions.scientificIssueReports,
  );
}

/**
 * Quality plan W5 (g5.v10): a regenerated slide or quiz gets the run's digit style and
 * quiz points, which until now only fresh scenes got — item 208's review fixes came
 * back in the reviewer's Arabic-Indic digits. A copy; the pre-image is never touched.
 */
function learnerFirstNormalized(input: RegenerateOneSceneInput, candidate: AppScene): AppScene {
  if (!isLearnerFirstModel(input.teachingModel)) return candidate;
  const others = input.scenes.filter((scene) => scene.id !== input.scene.id);
  const style = packageDigitStyle(others as never, input.stage.language);
  const copy = structuredClone(candidate);
  normalizeBoardTitles(copy as never, style);
  normalizeSceneDigits(copy as never, style);
  normalizeQuizPoints(copy as never);
  return copy;
}

/**
 * Owner, 23 Nov 2026 (lessons 1-2 / 1-3): a regenerated MATH slide keeps the logic
 * notation the package's other slides use (`\sim` / ∼, T / F), which the run took from
 * the book. A copy, only when something changes; the pre-image is never touched.
 */
function logicNotationNormalized(input: RegenerateOneSceneInput, candidate: AppScene): AppScene {
  if (!isMathSubject(input.stage.subjectCode)) return candidate;
  const others = input.scenes.filter((scene) => scene.id !== input.scene.id);
  const notation = packageLogicNotation(others as never);
  if (!notation.tildeNegation && !notation.latinTruthValues) return candidate;
  const copy = structuredClone(candidate);
  return normalizeSceneLogicNotation(copy as never, notation) > 0 ? copy : candidate;
}

/**
 * GTP Fix Plan V1.1 D2 (g5.v16 only, audit GT-07): the regenerated narration (slide,
 * narration-only or quiz) keeps the Scene's tagged question or thread (a quiz: the
 * question it resolves), or the Scene carries a blocking `INTENT_DROPPED`
 * (the trim's and the native fallback's lexical check, on the same outlines the
 * narration writer's live intents came from). A slide already marked compares against
 * its tag labels, so a narration that still omits them stays marked; one that voices
 * them clears the mark. Idempotent (validation repeats inside the store write). Every
 * other version: unchanged.
 *
 * D2-review B2 (lead ruling): after the slide's one regeneration -- a slide already marked
 * (either mark), or the fix loop's own regeneration (`intentAfterFix`) -- a narration that
 * still drops an intent leaves the advisory `INTENT_DROPPED_AFTER_FIX` note (an
 * accepted-warnings gate warning) instead of the blocking mark.
 */
function withIntentCheck(
  input: RegenerateOneSceneInput,
  candidate: AppScene,
  outlineId: string,
): AppScene {
  if (!isDevelopmentTeachingModel(input.teachingModel)) return candidate;
  const pre = input.scene;
  const outlines = (input.outlineSnapshot?.outlines ?? []) as SceneOutline[];
  const alreadyMarked = hasIntentDropMark(pre);
  // D2-rereview M-C: a slide a person edited since it was generated compares against its tag
  // labels too -- the edited narration is no evidence of what was said, and the fresh
  // generation baseline this regeneration stamps would hide the edit's loss afterwards.
  const planIsBefore = alreadyMarked || editedSinceGeneration(pre);
  const before = [
    spokenTextOf(pre.actions as never),
    planIsBefore ? intentLabelText(outlines, outlineId) : '',
  ].join('\n');
  const spoken = spokenTextOf(candidate.actions as never);
  const droppedExplicit = droppedIntentIds(outlines, outlineId, before, spoken, { planIsBefore });
  // GT-07a: preserve and re-check derived insertion/payoff obligations across both
  // narration-only and full regeneration (persisted on pre.generationIssues or derived
  // from an untagged inserted outline in outlines).
  const derivedObligations = resolveSlideDerivedObligations(outlines, outlineId, pre as never);
  const droppedDerived = droppedDerivedObligations(derivedObligations, spoken);
  const dropped = [...new Set([...droppedExplicit, ...droppedDerived.map((entry) => entry.id)])];
  const others = (candidate.generationIssues ?? []).filter((issue) => !isIntentDropIssue(issue));
  const afterFix = alreadyMarked || input.intentAfterFix === true;
  if (dropped.length > 0) {
    log.warn(
      `Regenerated slide ${pre.id}: marked ${afterFix ? INTENT_DROPPED_AFTER_FIX : INTENT_DROPPED} (${dropped.join(', ')})`,
    );
  }
  const persistedDerived = droppedDerived.length > 0 ? droppedDerived : undefined;
  const mark = afterFix
    ? intentDroppedAfterFixIssue(dropped, persistedDerived)
    : intentDroppedIssue(dropped, persistedDerived);
  const issues = dropped.length > 0 ? [...others, mark] : others;
  const { generationIssues: _kept, ...rest } = candidate;
  return (issues.length > 0 ? { ...rest, generationIssues: issues } : rest) as AppScene;
}

/** Step 6 of a slide regeneration: invariants, Actions, the write boundary. */
function validatedSlideCandidate(
  input: RegenerateOneSceneInput,
  candidate: AppScene,
  outlineId: string,
  scientificIssueReports?: ScientificIssueReportInput[],
): RegenerateOneSceneResult {
  const pre = input.scene;
  // GTP DG4: DG4 visual additions are kept only on a development version (none yet).
  candidate = screenDevelopmentVisualActions(
    candidate,
    input.teachingModel,
    developmentScreenOptionsOf(input, candidate),
  );
  const sacredRefusal = sacredTextRefusal(input, candidate);
  if (sacredRefusal) return sacredRefusal;
  const violations = regenerationInvariantViolations(pre, candidate, input.sourceContentUnitIds);
  if (violations.length > 0) {
    return failure(
      'SCENE_CONTENT_GENERATION_FAILED',
      `the regenerated slide changed fields it must keep: ${violations.join(', ')}`,
    );
  }
  const others = input.scenes.filter((scene) => scene.id !== pre.id);
  const findings = validateSceneActionStructure([...others, candidate], {
    stage: input.stage,
  }).filter((finding) => finding.sceneId === pre.id);
  if (findings.length > 0) {
    const first = findings[0]!;
    return failure(first.code, first.message, { findings: findings.length });
  }
  candidate = withIntentCheck(input, candidate, outlineId);
  const storable = omitUndefinedObjectMembers(withNarrationAudioMark(candidate, input.scenes));
  const validation = validateAppScene(storable);
  if (!validation.valid) {
    return failure(
      'SCENE_CONTENT_GENERATION_FAILED',
      `the regenerated slide is not a valid scene: ${validation.errors
        .map((error) => `${error.path || '/'}: ${error.message}`)
        .join('; ')}`,
    );
  }
  return {
    ok: true,
    scene: storable,
    ...(scientificIssueReports && scientificIssueReports.length > 0
      ? { scientificIssueReports }
      : {}),
  };
}

type RegenerationFailure = Extract<RegenerateOneSceneResult, { ok: false }>;
type SlideActionsResult =
  | {
      ok: true;
      actions: ReturnType<typeof filterKnownActions>;
      scientificIssueReports?: ScientificIssueReportInput[];
      /** GTP DG4-L2: the g5.v16 guard's findings (the last narration call wins). */
      boardGuardFindings?: BoardGuardFindingsInput;
      /** GTP fix-plan V1.1 C1-refusal: a required activity kept unscored (blocking). */
      authorityMissing?: { code: string; message: string };
      /** F4-review M1: the kept narration's recheck-only removal (an advisory note). */
      recheckDropped?: { code: string; message: string };
    }
  | RegenerationFailure;

/**
 * C1-refusal: the scene carries the kept narration's ACTIVITY_AUTHORITY_MISSING issue.
 * F4-review M1: and its ACTIVITY_RECHECK_DROPPED note (the same replace-by-code rule).
 */
function withAuthorityMissing(
  scene: AppScene,
  issue: { code: string; message: string } | undefined,
  recheckDropped?: { code: string; message: string },
): AppScene {
  const issues = [issue, recheckDropped].filter(
    (entry): entry is { code: string; message: string } => entry !== undefined,
  );
  if (issues.length === 0) return scene;
  const codes = new Set(issues.map((entry) => entry.code));
  return {
    ...scene,
    generationIssues: [
      ...(scene.generationIssues ?? []).filter((entry) => !codes.has(entry.code)),
      ...issues,
    ],
  } as AppScene;
}

/**
 * Step 4 of a slide regeneration: the Actions under the register policy, with
 * model-free fallback Actions refused. `directive` (narration-only) carries the
 * reviewer's requirements to the narration model.
 */
async function slideActions(
  input: RegenerateOneSceneInput,
  outline: SceneOutline,
  content: GeneratedSlideContent,
  options: {
    imageNotes?: Record<string, NarrationImageNote>;
    directive?: string;
    /** g5.v10: learner-first narration rules and the canvas check. */
    learnerFirst?: boolean;
    /**
     * g5.v11: a try-it slide's narration never states a checked answer — one more
     * narration with a correction naming no value; still stating it, nothing is written
     * and the slide stays as it was (re-review finding 5c).
     */
    guard?: GuideAnswerGuard;
  },
): Promise<SlideActionsResult> {
  const pre = input.scene;
  const assertRoute = input.assertRouteAvailable ?? (() => {});
  const generateActions = input.generateActions ?? generateSceneActions;
  // GTP DG4-L2: the g5.v16 guard's findings (the last narration call wins).
  let boardGuardFindings: BoardGuardFindingsInput | null = null;
  // GTP fix-plan V1.1 C1-refusal: the kept narration's blocking issue (reset per gating).
  let authorityMissing: { code: string; message: string } | undefined;
  // F4-review M1: the kept narration's recheck-only removal note (reset per gating).
  let recheckDropped: { code: string; message: string } | undefined;
  const agents = input.stage.generatedAgentConfigs;
  const languageDirective = input.registerPolicy?.directive ?? input.stage.languageDirective ?? '';
  const fallbackCode: TeachingPackageErrorCode = input.governed
    ? 'GOVERNED_ACTION_GENERATION_FAILED'
    : 'SCENE_ACTION_GENERATION_FAILED';
  const { imageNotes, directive, guard } = options;
  const derivedIntentNote = isDevelopmentTeachingModel(input.teachingModel)
    ? formatIntentObligationsDirective(
        resolveSlideDerivedObligations(
          (input.outlineSnapshot?.outlines ?? []) as SceneOutline[],
          outline.id,
          pre as never,
        ),
      )
    : undefined;
  const effectiveDirective =
    [directive, derivedIntentNote].filter(Boolean).join('\n\n') || undefined;
  const evidenceBlock = formatReviewEvidenceBlock(input.reviewEvidence);
  const sourceOutline = sourceOutlineOf(input, outline);
  const { relevantUnits, outlineForSource } = resolveRegenerationSourceUnits(
    sourceOutline,
    input.sourceUnits,
    input.reviewEvidence,
  );
  const actionsOutline = evidenceBlock
    ? { ...outlineForSource, visualPlan: undefined }
    : outlineForSource;

  let latestReports: ScientificIssueReportInput[] = [];
  const narrationOf = (narrationDirective: string | undefined) => {
    // GTP DG2-WP4 W4 (g5.v16 only): the plan's live intents, and on MATH the same
    // independence as full generation. Every other version: today's context.
    const sceneCtx = regenerationActionContext(input, pre, outline.id);
    const spokenScript = resolveSpokenScriptOptions(input.stage.language, input.registerPolicy);
    return generateRegisterCompliantActions(
      async (registerCorrection) => {
        latestReports = [];
        const correctiveContext =
          [narrationDirective, evidenceBlock, registerCorrection].filter(Boolean).join('\n\n') ||
          undefined;
        let fellBack: SceneActionsFallback | undefined;
        const generated = await generateActions(
          actionsOutline,
          content,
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
            sourceUnits: relevantUnits,
            allowSummarySourceContext: input.allowSummarySourceContext,
            useCanvasKeyPoints: true,
            ...(input.governed ? { flowContext: input.governed.flowContext } : {}),
            ...(input.governed ? { resolvedSkills: input.governed.resolvedSkills } : {}),
            ...(imageNotes ? { imageNotes } : {}),
            ...(options.learnerFirst ? { learnerFirst: true } : {}),
            ...(isBookPartPlacementModel(input.teachingModel) ? { bookPartOpener: true } : {}),
            // Lecture whiteboard plan rev 4 §5.2 (W3): full-slide and narration-only
            // regeneration of a board slide (`isBoardTeachingModel`), as in the run (never the
            // quiz path).
            ...(isBoardTeachingModel(input.teachingModel, input.stage.subjectCode)
              ? { boardTeaching: true }
              : {}),
            // GTP DG4-L2 (d-14): the checked board's guard profile and its strip codes.
            ...(isBoardV16Model(input.teachingModel, input.stage.subjectCode)
              ? {
                  boardV16: true,
                  onBoardFindings: (findings: BoardGuardFindingsInput) => {
                    boardGuardFindings = findings;
                  },
                }
              : {}),
            ...sacredPromptOf(input),
            scientificIssueReporting: true,
            onScientificIssueReports: (reports) => {
              latestReports = reports;
            },
            onFallback: (info) => {
              fellBack = info;
              latestReports = [];
            },
          },
        );
        if (fellBack && input.refuseFallbackActions) {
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
        title: pre.title,
        outlineId: outline.id,
        readingSources: citedReadings(outline, input.sourceUnits),
      },
      { outline, ctx: sceneCtx },
      undefined,
      learnerFirstNarrationCheck(options.learnerFirst, content, undefined, outline.contentRole),
      input.onNarrationIssues,
    );
  };
  // GTP DG5 T1 (H-1, g5.v16 only): every narration kept passes the activity gate first
  // (one re-ask with a codes-only note, then the failing pause/activity leaves and the
  // speech stays), so the guide-answer check below judges gated actions. A null gate
  // (every other version), or nothing to judge: `null`, the narration kept as it came.
  const activityGate = activityGateFor(
    input.teachingModel,
    input.stage.subjectCode,
    guard ?? null,
    outline,
  );
  type Narration = Awaited<ReturnType<typeof narrationOf>>;
  // V11-02 / C-R: carry pre-image AND persisted unresolved required assessment obligations
  // (`independent_application` + objective/source identity) across repeated regenerations,
  // authority repair, and guide-leak re-narration so dropping, omitting, or replacing with an
  // unrelated task always remains blocking (`ACTIVITY_AUTHORITY_MISSING`).
  // Fix pass round 4 (third review, finding 1; g5.v16 only — the gate exists): the pre-image's
  // obligations are read by WHAT EACH COVERS, as the editor path reads them, never "the
  // persisted list, then the stored activities beyond its length" (an editor save that left
  // 1A open beside 1B's assessment used to hand regeneration `[1A]` alone).
  const authorityInputs: SceneAuthorityInputs | null =
    activityGate && input.teachingModel
      ? {
          teachingModel: input.teachingModel,
          subjectCode: input.stage.subjectCode ?? null,
          bindable: () => activityGate.bindableItems ?? [],
          outline,
        }
      : null;
  let requiredObligations: RequiredAssessmentObligation[] = authorityInputs
    ? anchoredRequiredObligations(pre as unknown as AuthorityScene, authorityInputs)
    : persistedRequiredObligationsOf(pre as never, outline, activityGate?.bindableItems);
  const gateActivities = (
    produced: Narration,
    narrationDirective: string | undefined,
    // F4-review m2: `false` on the guide-leak re-narration (no second gate re-ask).
    // L3 correction B3: and on every narration of a request with no repair authorization.
    reask = input.authorityRepair !== false,
  ): Promise<Narration> | null => {
    authorityMissing = undefined;
    recheckDropped = undefined;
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
            (await narrationOf(
              [narrationDirective, correction].filter(Boolean).join('\n\n'),
            )) as Action[],
          {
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
  let actions;
  try {
    actions = await narrationOf(effectiveDirective);
    const gated = gateActivities(actions, effectiveDirective);
    if (gated) actions = await gated;
    const leaks = guard ? guard.checkNarration(outline, actions) : [];
    if (guard && leaks.length > 0) {
      await input.onNarrationIssues?.(['GUIDE_ANSWER_LEAK']);
      const guideDirective = [effectiveDirective, guard.correction(outline, leaks)]
        .filter(Boolean)
        .join('\n\n');
      actions = await narrationOf(guideDirective);
      const regated = gateActivities(actions, guideDirective, false);
      if (regated) actions = await regated;
      const left = guard.checkNarration(outline, actions);
      if (left.length > 0) {
        await input.onNarrationIssues?.(['GUIDE_ANSWER_LEAK']);
        guard.settleNarration(outline, left);
        // Re-review finding 5c: the slide stays as it was before this regeneration.
        throw new TeachingPackageError(
          fallbackCode,
          GUIDE_LEAK_KEPT_AS_IT_WAS.replace('regenerated slide', "regenerated slide's narration"),
          { failure: 'GUIDE_ANSWER_LEAK' },
        );
      }
    }
  } catch (error) {
    assertRoute();
    if (error instanceof TeachingPackageError)
      return failure(error.code, error.message, error.details) as RegenerationFailure;
    throw error;
  }
  assertRoute();
  // Round 4: the mark of the narration that is kept names the obligations still open by
  // identity (the gate's first-fit could name the item that is still there, a mark Submit
  // then reads as answered). The gate's own mark is never weakened here.
  if (authorityInputs) {
    authorityMissing = regeneratedAuthorityMark(
      pre as unknown as AuthorityScene,
      actions as Action[],
      authorityInputs,
      authorityMissing,
    );
  }
  return {
    ok: true,
    actions,
    ...(latestReports.length > 0 ? { scientificIssueReports: latestReports } : {}),
    ...(boardGuardFindings ? { boardGuardFindings } : {}),
    ...(authorityMissing ? { authorityMissing } : {}),
    ...(recheckDropped ? { recheckDropped } : {}),
  };
}

/**
 * D-5 A (2 Nov 2026): a slide's narration regenerated alone, after the
 * reviewer deleted an image the old narration described. The canvas is the
 * stored one, untouched: no content call, no image re-offer (a full
 * regeneration offers the outline's selected images again, so a deleted
 * Ministry logo could come back). Only images still on the canvas reach the
 * narration with their planned notes. Everything else — Action gate,
 * invariants, audio mark, write boundary — is the slide path's.
 */
async function regenerateSlideNarration(
  input: RegenerateOneSceneInput,
): Promise<RegenerateOneSceneResult> {
  const pre = input.scene;
  if (pre.content.type !== 'slide') {
    return failure(
      'SCENE_TYPE_NOT_REGENERABLE',
      'only a slide’s narration can be regenerated alone',
    );
  }
  const now = input.now ?? Date.now;
  const canvas = pre.content.canvas;
  const shownSources = new Set(
    canvas.elements
      .map((element) => (element.type === 'image' ? (element as { src?: unknown }).src : undefined))
      .filter((src): src is string => typeof src === 'string'),
  );
  const shown = (input.outlineSnapshot?.sourceVisuals ?? []).filter((entry) =>
    shownSources.has(entry.servingPath),
  );
  const seeded = seededOutline(pre, input.outlineSnapshot, input.scenes);
  // The outline keeps only the images still shown: a deleted one has no note.
  const outline: SceneOutline = {
    ...seeded,
    suggestedImageIds: shown.map(({ id }) => id),
  };
  const notes =
    shown.length > 0
      ? buildNarrationImageNotes(
          input.reviewEvidence?.length ? { ...outline, imagePlans: undefined } : outline,
          shown,
          Object.fromEntries(shown.map((entry) => [entry.id, entry.servingPath])),
        )
      : {};
  const narrationGuard = guideGuardOf(input, outline)?.guard ?? null;
  const generated = await slideActions(
    input,
    outline,
    { elements: canvas.elements, background: canvas.background } as GeneratedSlideContent,
    {
      ...(Object.keys(notes).length > 0 ? { imageNotes: notes } : {}),
      directive: `Rewrite only this slide's narration. The slide's canvas is final: describe and point at only the elements listed above, never an image or element that is not listed. The reviewer's requirements:\n${input.instruction}`,
      ...(isLearnerFirstModel(input.teachingModel) ? { learnerFirst: true } : {}),
      // g5.v11 (review finding 2): a try-it slide's narration is leak-checked here too.
      ...(narrationGuard ? { guard: narrationGuard } : {}),
    },
  );
  if (!generated.ok) return generated;

  // GTP DG4-L1: the pre-image's board verdict never carries over; the screen judges the
  // new narration's board afresh (a passing board then raises no stale warning).
  const { generationIssues: preIssues, visualValidation: _preVerdict, ...rest } = pre;
  // GTP fix-plan V1.1 C-review M3: the old narration's ACTIVITY_AUTHORITY_MISSING leaves with
  // it; only the new narration's own issue (`generated.authorityMissing`) is added below.
  // F4-review M1: so does its ACTIVITY_RECHECK_DROPPED note.
  const remaining = (preIssues ?? []).filter(
    (issue) =>
      issue.code !== NARRATION_DELETED_IMAGE_ISSUE_CODE &&
      issue.code !== ACTIVITY_AUTHORITY_MISSING_CODE &&
      issue.code !== ACTIVITY_RECHECK_DROPPED,
  );
  const candidate = {
    ...rest,
    actions: generated.actions,
    updatedAt: now(),
    ...(remaining.length > 0 ? { generationIssues: remaining } : {}),
  } as AppScene;
  return validatedSlideCandidate(
    input,
    withAuthorityMissing(
      sacredScreenedBoard(input, candidate, generated.boardGuardFindings),
      generated.authorityMissing,
      generated.recheckDropped,
    ),
    outline.id,
    generated.scientificIssueReports,
  );
}

/**
 * The narration page context of a regenerated Scene: on the development Teaching Model
 * (g5.v16, DG2-WP4 W4 and GT-07) the plan's live intents and, on a MATH lesson, the same
 * narration independence as full generation; every other version today's context
 * exactly. One builder for the slide and the quiz regeneration.
 */
function regenerationActionContext(
  input: RegenerateOneSceneInput,
  pre: AppScene,
  outlineId: string,
) {
  return actionContext(
    input.scenes as Scene[],
    pre as Scene,
    isDevelopmentTeachingModel(input.teachingModel)
      ? {
          outlines: (input.outlineSnapshot?.outlines ?? []) as SceneOutline[],
          currentOutlineId: outlineId,
          mathIndependent: isOneSlideCheckLesson(input.teachingModel, input.stage.subjectCode),
        }
      : undefined,
  );
}

/** What the run itself writes on a question it solved independently, in the same words. */
const DERIVED_KEY_ISSUE = {
  code: DERIVED_KEY_REVIEW,
  message:
    'سؤال جديد من محتوى الدرس. وافق الحل المستقل الإجابة المقترحة. راجع السؤال ومفتاحه قبل الاعتماد.',
};

/**
 * A reviewer's regeneration of one quiz Scene (3 Oct 2026) — the slide path's
 * contract, minus the canvas: the outline seeded from the persisted Scene, the
 * reviewer's requirements (with the current questions) as the edit directive,
 * single-shot content, Actions under the register policy with fallbacks
 * refused, and the same invariant, Action and write-boundary validation.
 */
async function regenerateQuizScene(
  input: RegenerateOneSceneInput,
): Promise<RegenerateOneSceneResult> {
  const pre = input.scene;
  if (pre.content.type !== 'quiz') {
    return failure('SCENE_TYPE_NOT_REGENERABLE', 'only slides and quizzes can be regenerated');
  }
  const assertRoute = input.assertRouteAvailable ?? (() => {});
  const generateContent = input.generateContent ?? generateSceneContent;
  const generateActions = input.generateActions ?? generateSceneActions;
  const now = input.now ?? Date.now;

  const seeded: SceneOutline = {
    ...seededOutline(pre, input.outlineSnapshot, input.scenes),
    type: 'quiz',
  };
  // g5.v11: an attempt's hidden key rebuilt for its current plan (re-review finding 2).
  const guided = guideGuardOf(input, seeded);
  // g5.v12 (QZ-2, Q-AK): a banked check quiz is keyed from its references, checked by
  // code; with none, nothing is generated and nothing is written (fail closed).
  // The server mark distinguishes a previously verified independent question
  // from an unkeyed textbook item. Never convert the latter on a reviewer edit.
  // Planner V3: the plan's own binding says so instead, whatever became of the saved question.
  // The guide's answers stay out of it: it is given the bound passages and nothing else.
  const conceptual = input.checkQuizConceptual === true;
  const derivedEvidence =
    input.checkQuizReferences?.length === 0 &&
    input.stage.teachingMode === 'whiteboard' &&
    isDevelopmentTeachingModel(input.teachingModel) &&
    isMathSubject(input.stage.subjectCode) &&
    (conceptual ||
      (!guided &&
        pre.generationIssues?.some((i) => i.code === DERIVED_KEY_REVIEW) &&
        isBoardReviewIssue(pre, DERIVED_KEY_REVIEW)))
      ? quizEvidence(
          input.sourceUnits ?? [],
          conceptual
            ? (input.sourceUnits ?? []).map(({ id }) => String(id))
            : (pre.sourceContentUnitIds ?? []),
          [],
        )
      : undefined;
  const derived = derivedEvidence?.source.some((u) => u.text.trim()) ? derivedEvidence : undefined;
  const keyReferences = derived ? undefined : input.checkQuizReferences;
  if (keyReferences && keyReferences.length === 0) {
    return failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      'the check quiz has no approved answer for the book items it tests, so no answer key can be verified; nothing was written',
      { failure: CHECK_QUIZ_KEY_UNVERIFIED },
    );
  }
  // Planner V3: every bound item the quiz in place asks stays asked, each once, and no
  // question of another item joins them. Read from the questions, never from their count.
  const deliveredOf = input.checkQuizDeliveredOf;
  const deliveredBefore = deliveredOf?.(pre.content.questions).refs ?? [];
  // One that the quiz in place asks in other words, or under a wrong key, is asked as well.
  const asksInPlace = input.checkQuizIdentityOf;
  const inPlace = pre.content.questions;
  const askedBefore =
    deliveredOf && asksInPlace
      ? (keyReferences ?? []).filter((reference) =>
          inPlace.some(({ question }) => asksInPlace(question ?? '', reference) === 'bound'),
        )
      : [];
  const keepsBoundItems = (questions: readonly unknown[], tags?: readonly string[]) => {
    if (!deliveredOf) return true;
    if (tags && askedBefore.some(({ tag }) => !tags.includes(tag))) return false;
    const { refs, unmatched } = deliveredOf(questions);
    return refs.length > 0 && unmatched === 0 && deliveredBefore.every((ref) => refs.includes(ref));
  };
  const boundItemsLost = () =>
    failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      'the regenerated quiz does not ask every book item it is bound to as the book does; nothing was written',
      { failure: CHECK_QUIZ_KEY_UNVERIFIED },
    );
  const guidedOutline = guided?.outline ?? seeded;
  const outline: SceneOutline =
    keyReferences || derived
      ? {
          ...guidedOutline,
          quizConfig: {
            ...(guidedOutline.quizConfig ?? { difficulty: 'medium' }),
            // Fact coverage F-W4: never fewer questions than references.
            // Planner V3: one a bound item, however many the quiz in place has left.
            questionCount: keyReferences
              ? deliveredOf
                ? keyReferences.length
                : keyedQuestionCount(guidedOutline.quizConfig?.questionCount, keyReferences)
              : 1,
            questionTypes: ['single'],
          } as NonNullable<SceneOutline['quizConfig']>,
        }
      : guidedOutline;

  const stage = input.stage;
  const agents = stage.generatedAgentConfigs;
  const languageDirective = input.registerPolicy?.directive ?? stage.languageDirective ?? '';
  // Owner (17 Nov 2026): the engine's written questions are never the model's to rewrite;
  // they are appended again after the checks, under the same ids.
  const ownQuestions = pre.content.questions.filter(
    (question) => !isGuideWrittenQuestionId(question.id),
  );
  const editDirective = `${input.instruction}\n\nThe quiz's current questions, to be rewritten according to the requirements above for the same learning objective:\n${JSON.stringify(ownQuestions)}${
    keyReferences
      ? `\n\n${[
          referenceDirective(keyReferences),
          input.checkQuizIdentityOf ? bookQuestionDirective(keyReferences) : null,
        ]
          .filter(Boolean)
          .join('\n')}`
      : derived
        ? '\n\n' + unkeyedCheckDirective + '\n' + mathQuestionRules
        : ''
  }`;
  let contentFailure: { code: string; detail?: string } | undefined;
  let content: Awaited<ReturnType<typeof generateSceneContent>>;
  // g5.v11 (review finding 2): an attempt's regenerated key is checked like the run's.
  const guard = guided?.guard ?? null;
  let settledOutline = outline;
  // GTP DG5 T2 (D-2): g5.v16 checks a typed question's key against the approved answer;
  // every other version keeps today's rule (it cannot be checked).
  const keyVerification = {
    typedAnswers: isDevelopmentTeachingModel(input.teachingModel),
    ...(input.checkQuizIdentityOf ? { identityOf: input.checkQuizIdentityOf } : {}),
  };
  /** Which reference each kept question answers: the tag itself is never stored. */
  let verifiedTags: string[] = [];
  // GT-07 (g5.v16 only): the quiz writer gets the governed context full generation gives
  // it: the Flow position (which selects the typed-answer block and strips intent tags)
  // and the cited units' book text. Every other version: today's inputs exactly.
  const developmentQuiz = isDevelopmentTeachingModel(input.teachingModel);
  const quizSource = developmentQuiz
    ? resolveRegenerationSourceUnits(
        sourceOutlineOf(input, outline),
        input.sourceUnits,
        input.reviewEvidence,
      )
    : null;
  // Planner V3: the bound pictures, with the request the run itself shows its writer.
  const pictured = input.checkQuizFigures?.length
    ? quizEvidence(
        [],
        [
          ...(outline.sourceContentUnitIds ?? []),
          ...(keyReferences ?? []).map(({ item }) => String(item.contentUnitId)),
        ],
        input.checkQuizFigures,
      )
    : null;
  const quizCall = (): AICallFn => {
    const call = input.aiCallFor(sceneContentStage('quiz'));
    if (!pictured) return call;
    return (system, user) =>
      call(
        `${system}\n${mathQuestionRules}`,
        `${user}\nTextbook figure associations (evidence only): ${JSON.stringify(pictured.figures)}`,
        pictured.images,
      );
  };
  const generateQuiz = async (fromOutline: SceneOutline, correction?: string) => {
    const written = await generateContent(fromOutline, quizCall(), {
      agents,
      languageDirective,
      editDirective: correction ? `${editDirective}\n\n${correction}` : editDirective,
      ...(input.governed ? { resolvedSkills: input.governed.resolvedSkills } : {}),
      ...(developmentQuiz && input.governed ? { flowContext: input.governed.flowContext } : {}),
      ...(quizSource && quizSource.relevantUnits.length > 0
        ? {
            sourceUnits: quizSource.relevantUnits,
            // Challenge 2 (GT-07 a): the writer renders a quiz's cited units only under
            // `bookGroundedQuestions`, as full generation passes it (`classroom-generation`
            // `generateContent`); the printed-facts line for a keyed check quiz only. A quiz
            // cites no try-it slide units, so `checkUnitIds` is not read.
            bookGroundedQuestions: keyReferences?.length
              ? { checkUnitIds: [], printedFacts: true as const }
              : { checkUnitIds: [] },
          }
        : {}),
      ...sacredPromptOf(input),
      onFailure: (event) => {
        contentFailure = event;
      },
    });
    // Planner V3: a question on a book item is the book's own, as in the run.
    const identityOf = input.checkQuizIdentityOf;
    return identityOf && keyReferences && written && 'questions' in written
      ? { ...written, questions: withBookQuestions(written.questions, keyReferences, identityOf) }
      : written;
  };
  try {
    content = await generateQuiz(outline);
    if (guard && content && 'questions' in content) {
      assertRoute();
      const checked = await guardedSceneContent(
        guard,
        outline,
        content,
        async (fromOutline, correction) => {
          const next = await generateQuiz(fromOutline, correction);
          assertRoute();
          return next && 'questions' in next ? next : null;
        },
        { removal: false },
      );
      content = checked.content;
      settledOutline = checked.outline;
    }
    // g5.v12 (QZ-2): every key checked; one regeneration naming the approved answers;
    // what is still unverified is dropped, and a quiz left with none is not written.
    if (keyReferences && content && 'questions' in content) {
      let checked = verifyCheckQuizKeys(content.questions, keyReferences, keyVerification);
      if (checked.failed.length > 0) {
        const again = await generateQuiz(outline, keyCorrection(checked.failed, keyReferences));
        assertRoute();
        if (again && 'questions' in again) {
          const second = verifyCheckQuizKeys(again.questions, keyReferences, keyVerification);
          const [keepsFirst, keepsSecond] = [checked, second].map((read) =>
            keepsBoundItems(read.verified, read.verifiedTags),
          );
          if (
            keepsFirst === keepsSecond
              ? second.verified.length >= checked.verified.length
              : keepsSecond
          ) {
            checked = second;
            content = again;
          }
        }
      }
      if (checked.verified.length === 0) {
        return failure(
          input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
          'no regenerated question kept an answer key that matches its approved answer; nothing was written',
          { failure: CHECK_QUIZ_KEY_UNVERIFIED },
        );
      }
      // Before the narration is paid for.
      if (!keepsBoundItems(checked.verified, checked.verifiedTags)) return boundItemsLost();
      // Planner V3: after the one correction a bound item is still asked wrongly. The quiz in
      // place stays, even one that did not ask that item: a fault is never dropped in silence.
      if (
        deliveredOf &&
        checked.failed.length > 0 &&
        checked.verified.length < keyReferences.length
      )
        return boundItemsLost();
      let kept = checked.verified.map((question, index) => ({
        question,
        tag: checked.verifiedTags[index]!,
      }));
      if (deliveredOf) {
        // The order of the binding, whatever order the model answered in.
        const order = keyReferences.map(({ tag }) => tag);
        kept = [...kept].sort((a, b) => order.indexOf(a.tag) - order.indexOf(b.tag));
      }
      verifiedTags = kept.map(({ tag }) => tag);
      content = { ...content, questions: kept.map(({ question }) => question) };
    }
    // Owner (17 Nov 2026): the written questions after the model's (none of its own kept).
    if (guided && content && 'questions' in content) {
      content = withGuideWrittenQuestions(content, guided.written);
    }
  } catch (error) {
    assertRoute();
    if (error instanceof TeachingPackageError)
      return failure(error.code, error.message, error.details);
    throw error;
  }
  assertRoute();
  if (!content || !('questions' in content) || content.questions.length === 0) {
    return failure(
      input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
      'the quiz could not be generated; nothing was written',
      contentFailure ? { failure: contentFailure.code } : undefined,
    );
  }

  if (derived) {
    const call = input.aiCallFor(sceneContentStage('quiz'));
    const problems = await auditMathQuiz(content.questions, derived, call);
    assertRoute();
    const verified =
      !problems.length && (await solveUnkeyedCheck(content.questions, derived, call));
    assertRoute();
    if (!verified)
      return failure(
        input.governed ? 'GOVERNED_SCENE_GENERATION_FAILED' : 'SCENE_CONTENT_GENERATION_FAILED',
        'Independent mathematics verification failed; nothing was written',
        { failure: CHECK_QUIZ_KEY_UNVERIFIED },
      );
    if (!keepsBoundItems(content.questions)) return boundItemsLost();
  }
  const fallbackCode: TeachingPackageErrorCode = input.governed
    ? 'GOVERNED_ACTION_GENERATION_FAILED'
    : 'SCENE_ACTION_GENERATION_FAILED';
  // Review finding 1: an attempt's narration writer never reads its hidden key (the
  // SAME outline when it carries none, as on every other Teaching Model).
  const narrationOutline = withoutHiddenAnswerKey(settledOutline);
  const quizContent = content;
  let actions;
  try {
    // GT-07 (g5.v16 only): the same page context as the slide regeneration and the run
    // (the plan's live intents; on MATH no earlier narration). Others: today's context.
    const sceneCtx = regenerationActionContext(input, pre, outline.id);
    const spokenScript = resolveSpokenScriptOptions(input.stage.language, input.registerPolicy);
    const narrate = (guideNote?: string) =>
      generateRegisterCompliantActions(
        async (registerCorrection) => {
          const correctiveContext =
            [guideNote, registerCorrection].filter(Boolean).join('\n\n') || undefined;
          let fellBack: SceneActionsFallback | undefined;
          const generated = await generateActions(
            narrationOutline,
            quizContent,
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
              ...sacredPromptOf(input),
              onFallback: (info) => {
                fellBack = info;
              },
            },
          );
          if (fellBack && input.refuseFallbackActions) {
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
          title: pre.title,
          outlineId: outline.id,
          readingSources: citedReadings(outline, input.sourceUnits),
        },
        { outline: narrationOutline, ctx: sceneCtx },
        undefined,
        undefined,
        input.onNarrationIssues,
      );
    actions = await narrate();
    // g5.v11: an attempt's narration never states a checked answer (D-19: one more
    // narration with a correction naming no value, then the model-free one).
    const leaks = guard ? guard.checkNarration(settledOutline, actions) : [];
    if (guard && leaks.length > 0) {
      await input.onNarrationIssues?.(['GUIDE_ANSWER_LEAK']);
      actions = await narrate(guard.correction(settledOutline, leaks));
      const left = guard.checkNarration(settledOutline, actions);
      if (left.length > 0) {
        await input.onNarrationIssues?.(['GUIDE_ANSWER_LEAK']);
      }
      if (left.length > 0 && guard.settleNarration(settledOutline, left) === 'model_free') {
        actions = bankQuizActions(input.stage.language, input.stage.subjectCode);
      }
    }
    // GTP DG5 T1 (D-10, g5.v16 only): a quiz narration keeps no pause or activity (removed,
    // never re-asked). A null gate (every other version): the SAME actions.
    const quizGated = stripActivityGate(
      activityGateFor(input.teachingModel, input.stage.subjectCode, guard ?? null, settledOutline),
      actions as Action[],
    );
    if (quizGated.findings.length > 0) {
      await input.onNarrationIssues?.(activityGateCodes(quizGated.findings));
      actions = quizGated.actions as typeof actions;
    }
  } catch (error) {
    assertRoute();
    if (error instanceof TeachingPackageError)
      return failure(error.code, error.message, error.details);
    throw error;
  }
  assertRoute();

  const built = buildCompleteScene(settledOutline, content, actions, pre.stageId, {
    sceneId: pre.id,
  }) as AppScene | null;
  if (!built || built.content.type !== 'quiz') {
    return failure('SCENE_CONTENT_GENERATION_FAILED', 'the quiz could not be assembled');
  }
  let candidate: AppScene = {
    ...withPreImageOutlineId(pre, built),
    createdAt: pre.createdAt,
    updatedAt: now(),
    ...(pre.teachingStage !== undefined ? { teachingStage: pre.teachingStage } : {}),
    ...(pre.teachingSkills !== undefined ? { teachingSkills: pre.teachingSkills } : {}),
    ...(pre.learningObjectives !== undefined ? { learningObjectives: pre.learningObjectives } : {}),
    ...(pre.sourceContentUnitIds !== undefined
      ? { sourceContentUnitIds: pre.sourceContentUnitIds }
      : {}),
  } as AppScene;
  candidate = learnerFirstNormalized(input, candidate);
  // A quiz takes no other step of the development screen. What the write boundary would
  // refuse of a model's own writing is removed before the Action gate below, and before
  // the baseline stamp, so the stamp covers the kept actions.
  candidate = screenBoardContractOf(candidate);
  // A newly verified book key has no independent audit of this new wording.
  if (input.checkQuizIdentityOf && !derived && candidate.auditedQuestions !== undefined) {
    candidate = { ...candidate };
    delete candidate.auditedQuestions;
  }
  if (derived) {
    if (!isBoardReviewIssue(candidate, DERIVED_KEY_REVIEW))
      return failure('SCENE_CONTENT_GENERATION_FAILED', 'Invalid independent check', {
        failure: CHECK_QUIZ_KEY_UNVERIFIED,
      });
    candidate = {
      ...candidate,
      generationIssues: [
        ...(candidate.generationIssues ?? []),
        // Planner V3: the mark is of the solution just made, never of the question before it.
        (conceptual
          ? undefined
          : pre.generationIssues?.find((i) => i.code === DERIVED_KEY_REVIEW)) ?? DERIVED_KEY_ISSUE,
      ],
      ...(conceptual && candidate.content.type === 'quiz'
        ? { auditedQuestions: candidate.content.questions.map(auditedQuestionDigest) }
        : {}),
    };
  }
  if (input.governed) {
    const stamped = buildSceneAlignmentBaseline(candidate, { origin: 'generation', now: now() });
    if (stamped) candidate = { ...candidate, alignmentBaseline: stamped };
  }

  const sacredRefusal = sacredTextRefusal(input, candidate);
  if (sacredRefusal) return sacredRefusal;
  const violations = regenerationInvariantViolations(pre, candidate);
  if (violations.length > 0) {
    return failure(
      'SCENE_CONTENT_GENERATION_FAILED',
      `the regenerated quiz changed fields it must keep: ${violations.join(', ')}`,
    );
  }
  const others = input.scenes.filter((scene) => scene.id !== pre.id);
  const findings = validateSceneActionStructure([...others, candidate], { stage }).filter(
    (finding) => finding.sceneId === pre.id,
  );
  if (findings.length > 0) {
    const first = findings[0]!;
    return failure(first.code, first.message, { findings: findings.length });
  }
  // GTP Fix Plan V1.1 D2: the question the quiz resolves, as on the slide paths.
  candidate = withIntentCheck(input, candidate, outline.id);
  const storable = omitUndefinedObjectMembers(withNarrationAudioMark(candidate, input.scenes));
  const validation = validateAppScene(storable);
  if (!validation.valid) {
    return failure(
      'SCENE_CONTENT_GENERATION_FAILED',
      `the regenerated quiz is not a valid scene: ${validation.errors
        .map((error) => `${error.path || '/'}: ${error.message}`)
        .join('; ')}`,
    );
  }
  // Planner V3: the questions as they will be stored, after every step above changed them.
  if (deliveredOf) {
    const written = storable.content.type === 'quiz' ? storable.content.questions : [];
    const checkedAgain =
      keyReferences &&
      verifyCheckQuizKeys(
        written.map(
          (question, index) => ({ ...question, reference: verifiedTags[index] }) as QuizQuestion,
        ),
        keyReferences,
        keyVerification,
      );
    if (checkedAgain?.failed.length || !keepsBoundItems(written)) return boundItemsLost();
  }
  return { ok: true, scene: storable };
}
