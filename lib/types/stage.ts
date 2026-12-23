// Stage and Scene data types.
//
// The universal lesson skeleton (Stage / Scene / SceneContent / Whiteboard /
// VideoManifest / SlideContent / QuizContent / …) now lives in `@openmaic/dsl` and
// is re-exported below. `Scene` is generic there: the contract owns the
// structure and all five persisted content kinds, while richer interactive
// widget payloads and PBL learner/runtime state are composed in here.
//
// `Scene` is re-exported as an alias of the app's fully-instantiated
// `Scene<Action, AppSceneContent>`, so existing `import { Scene }` callers keep
// the same semantics (actions are `Action[]`, content spans all five kinds).
import type {
  InteractiveContent as DslInteractiveContent,
  PBLContent as DslPBLContent,
  Scene as DslScene,
  SceneContent as DslSceneContent,
  WhiteboardEpisodeContent as DslWhiteboardEpisodeContent,
} from '@openmaic/dsl';
import type { Action } from '@/lib/types/action';
import type { WidgetConfig } from '@/lib/types/widgets';
import type { PBLProjectConfig } from '@/lib/pbl/legacy/read';
import type { PBLProjectV2 } from '@/lib/pbl/v2/types';
import type {
  SceneAlignmentBaseline,
  SceneLearningObjectiveRef,
  SceneTeachingSkills,
  TeachingStageRef,
} from '@/lib/types/teaching-package';

export type {
  SceneType,
  StageMode,
  Whiteboard,
  VideoManifestEntry,
  VideoManifest,
  GeneratedAgentConfig,
  MultiAgentConfig,
  Stage,
  SlideContent,
  QuizOption,
  QuizQuestion,
  QuizContent,
} from '@openmaic/dsl';

// Pedagogical metadata carried by slide content (`SlideContent.contentRole` /
// `contentKind`). The vocabulary, the role -> kinds table and the pairing rule
// are owned by `@openmaic/dsl`; they are re-exported here so Teaching Package
// and app code share that single definition rather than restating the unions.
// Not to be confused with `SceneType` (scene kind), the canvas's `Slide.type`
// (deck-structural page kind), or the app-layer `teachingStage` annotation
// (per-teaching-model flow position).
export type {
  SlideContentRole,
  SlideContentKind,
  SlideContentKindOf,
  SlideContentKindByRole,
  SlideContentSemantics,
  ExplanationContentKind,
  ActivityContentKind,
  PracticeContentKind,
  SlideAssistance,
} from '@openmaic/dsl';
export {
  SLIDE_TYPES,
  isSlideType,
  SLIDE_ASSISTANCE_TIERS,
  SLIDE_ASSISTANCE_ROLES,
  slideRoleAllowsAssistance,
  slideSemanticsRequireAssistance,
  validateGeneratedSlideSemantics,
  SLIDE_CONTENT_ROLES,
  SLIDE_CONTENT_KINDS,
  SLIDE_CONTENT_KINDS_BY_ROLE,
  isSlideContentRole,
  isSlideContentKind,
  isSlideContentKindForRole,
  validateSlideContentSemantics,
} from '@openmaic/dsl';

// Stage-level content language + base text direction (`Stage.language` /
// `Stage.textDirection`). Owned by `@openmaic/dsl`: the language tag comes from
// the requester's authoritative lesson metadata and the direction is resolved
// from it once, at generation — never from generated text.
export type { TextDirection } from '@openmaic/dsl';
export { TEXT_DIRECTIONS, isTextDirection, resolveTextDirection } from '@openmaic/dsl';

// Stage-level narration reading mode (`Stage.speechReadingMode`). Absent means
// 'natural'. Owned by `@openmaic/dsl`.
export type { SpeechReadingMode } from '@openmaic/dsl';
// The spoken-language register policy a Stage was generated under (`Stage.speechRegister`).
export type { StageSpeechRegister } from '@openmaic/dsl';
// The configured narration route a Stage was generated under (`Stage.ttsRoute`).
export type { StageTtsRoute } from '@openmaic/dsl';
export { SPEECH_READING_MODES, isSpeechReadingMode } from '@openmaic/dsl';

// The two discriminant guards are runtime functions, so they must be value
// re-exported — a bare `export type {}` erases them and leaves the import as
// `undefined` at runtime / "cannot be used as a value" at the type level.
export { isSlideContent, isQuizContent } from '@openmaic/dsl';

// `@openmaic/dsl` inlines the question-type union on `QuizQuestion.type` rather than
// exporting a named alias; derive it here so editor quiz code can keep importing
// `QuizQuestionType` from `@/lib/types/stage`.
export type QuizQuestionType = import('@openmaic/dsl').QuizQuestion['type'];

// The contract's compatibility-default `SceneContent` is slide | quiz. Reach it
// under a distinct name; the contract-owned interactive and PBL shapes are
// widened below, and the whiteboard episode added, before composing the app's
// full five-way union.
export type { SceneContent as SceneContentBase } from '@openmaic/dsl';

// The raw, generic contract Scene is reachable under a distinct name for
// callers (e.g. read-only renderers) that want the feature-free skeleton.
export type { Scene as SceneShape } from '@openmaic/dsl';

/**
 * Interactive content - Interactive web page (iframe).
 *
 * The contract owns the shared interactive shape; the app supplies its richer
 * Ultra-mode widget-config union through the contract's generic extension point.
 */
export type InteractiveContent = DslInteractiveContent<WidgetConfig>;

/**
 * PBL content - Project-based learning.
 *
 * The contract records the stored field names and opaque legacy configuration;
 * the app retains its read-only typed view of that record and widens
 * `projectV2` with learner/runtime state.
 */
export type PBLContent = DslPBLContent & {
  projectConfig?: PBLProjectConfig & Record<string, unknown>;
  projectV2?: PBLProjectV2;
};

/**
 * Whiteboard episode content (WB-C02 / WB-C04, TC-01 route A): one episode of
 * Whiteboard-Only teaching, carrying a board program. Contract-owned, composed
 * here unchanged. A learner read refuses it until the per-episode projection
 * exists (`learner-quiz-delivery.ts`).
 */
export type WhiteboardEpisodeContent = DslWhiteboardEpisodeContent;

/**
 * The app's full scene-content union: the contract's universal kinds plus the
 * app-widened feature kinds and the whiteboard episode. This is what
 * `@/lib/types/stage` callers know as `SceneContent` (all five cases).
 */
export type AppSceneContent =
  | DslSceneContent
  | InteractiveContent
  | PBLContent
  | WhiteboardEpisodeContent;

/**
 * The app's `SceneContent` — the full five-way union. Overrides the contract's
 * narrower `SceneContentBase` (slide | quiz) so call sites that switch on all
 * five `content.type` cases keep compiling.
 */
export type SceneContent = AppSceneContent;

/**
 * The app's concrete scene type: the contract skeleton instantiated with the
 * app's playback action set and full content union.
 *
 * Aliased as `Scene` so existing `import { Scene } from '@/lib/types/stage'`
 * callers keep their original semantics (actions are `Action[]`, content spans
 * all five kinds).
 */
export type AppScene = DslScene<Action, SceneContent> & {
  /**
   * Stable id of the generation outline this scene was built from. Lets editor
   * agent tools resolve a scene's outline by identity instead of by the mutable
   * `order`, which Pro-mode insert / reorder / delete rebalances (matching by
   * `order` after a reorder attaches another slide's outline). An app-layer
   * annotation only — not part of the `@openmaic/dsl` Scene contract. Absent on
   * inserted scenes and pre-existing data, where callers fall back to a
   * scene-derived outline.
   */
  outlineId?: string;
  /**
   * Kafuo Learning Objectives this scene serves. App-layer, optional, additive:
   * absent on legacy data (BR-019), never part of the `@openmaic/dsl` Scene
   * contract, and never rewritten when Kafuo later changes the objective.
   */
  learningObjectives?: SceneLearningObjectiveRef[];
  /**
   * Teaching-stage identity for Kafuo-generated packages. App-layer,
   * optional, additive: absent on legacy and non-Kafuo stages; present on
   * every Kafuo-generated scene and copied exactly from its outline.
   */
  teachingStage?: TeachingStageRef;
  /**
   * Teaching Skills assignment + instructional classification (Module 2 W9).
   * App-layer, optional, additive: absent on legacy data — and that absence IS
   * the backward-compatibility mechanism (AC-TS-034: legacy lineage absence is
   * explicit, never fabricated). Present on every Module-2-governed
   * instructional scene once W10 performs generation-time selection; copied
   * exactly from its outline by `buildCompleteScene`'s four branches, the same
   * seam as `teachingStage`. Never part of the `@openmaic/dsl` Scene contract.
   */
  teachingSkills?: SceneTeachingSkills;
  /**
   * The durable alignment baseline (Module 2 W14/W15, plan §K). App-layer,
   * optional, additive — package Scene/Stage lifecycle data, not
   * generation-attempt state: it travels with a same-model clone, is governed
   * by Stage editability, and freezes with approved content. Alignment STATE
   * is never stored here or anywhere — it is derived at read by comparing the
   * Scene (material fingerprint + assignment + classification) against this
   * baseline. `sceneRev` is not part of the binding.
   */
  alignmentBaseline?: SceneAlignmentBaseline;
  /**
   * Problems package generation recorded on this scene instead of failing the
   * whole package (3 Oct 2026): the scene was kept as generated (or as a
   * placeholder when nothing usable came back) and the reviewer decides —
   * regenerate it, edit it, or publish it. App-layer, optional, additive;
   * never read at runtime and never shown to learners. A successful
   * single-slide regeneration builds a fresh scene without it.
   */
  generationIssues?: SceneGenerationIssue[];
  /**
   * GTP DG4-L1 (g5.v16 checked board only): what the board validators and the g5.v16
   * guard decided for this scene. App-layer, optional, additive; reviewer-facing only —
   * learner reads and the video export drop it (owner d-12).
   */
  visualValidation?: SceneVisualValidation;
  /**
   * Mathematics Planner V3 only: a digest of each quiz question the independent mathematics
   * check read and found right, so a question changed afterwards shows. App-layer, optional,
   * additive; server-side only. A digest covers the answer key, so learner reads drop it.
   */
  auditedQuestions?: string[];
  /**
   * W6 one question source (1 Nov 2026): `'bank'` on a Kafuo quiz Scene at an
   * objective's `outcome_check_understanding` position. Its content carries no
   * questions (`{ questions: [] }`); the classroom reads the objective's
   * approved Kafuo question-bank questions and grades through Kafuo. Such a
   * Scene is never regenerated. App-layer, optional, additive: absent on every
   * older and non-Kafuo quiz, which keep their own questions.
   */
  questionSource?: SceneQuestionSource;
};
export type Scene = AppScene;

/** Where a quiz Scene's questions come from (see `AppScene.questionSource`). */
export type SceneQuestionSource = 'bank';

/**
 * One thing the checked board's guard or validators did to one board element, with its
 * evidence (owner, 7 Dec 2026: correction before removal, nothing removed silently).
 * Reviewer-facing; every value is a plain JSON value (a non-finite number is stored as
 * its name, e.g. `"NaN"`).
 */
export interface SceneBoardEvidence {
  /** `guard`: the g5.v16 board guard (before the screen); `validator`: the board validators. */
  source: 'guard' | 'validator';
  code: string;
  /** The exact sub-rule, when the source names one (`latex.grammar`, `dependent`, …). */
  rule?: string;
  /** One short English sentence: what was wrong. Never board text. */
  reason: string;
  actionType: string;
  elementId?: string;
  /** The action (or its params) as it was. */
  original: Record<string, unknown>;
  /** The changed fields, when `outcome` is `corrected`. */
  corrected?: Record<string, unknown>;
  /**
   * `corrected`: changed and kept; `removed`: this element (or a dependent of a removed
   * one) was taken off and the rest of the board kept; `kept-flagged`: left as written for
   * a person to judge; `board-removed`: the whole board went.
   */
  outcome: 'corrected' | 'removed' | 'kept-flagged' | 'board-removed';
  /** What the validators said about the board after this action: `not-run` when they did not run. */
  revalidation: 'pass' | 'fail' | 'unverifiable' | 'not-run';
  /**
   * A guard entry only: the minted id (`wb_N`) of its drawing, beside the authored name in
   * `elementId`, so the entry joins the validators' entries, which use minted ids.
   */
  mintedId?: string;
  /**
   * `WB_LAYOUT_OCCLUSION` only: the other drawing of the pair, the predicate that found the
   * pair and what it measured. Ids and numbers, never board text.
   */
  pair?: { with: string; predicate: string; measure: number };
}

/**
 * One code of the board guard's evidence summary, counted before any cap: how many
 * findings, the rules seen, the first minted ids concerned and the strongest outcome.
 */
export interface SceneBoardGuardSummaryEntry {
  code: string;
  count: number;
  rules: string[];
  elementIds: string[];
  outcome: 'corrected' | 'dropped' | 'board-removed';
}

/** One finding of the render pre-flight: a code and the minted ids it names. */
export interface SceneBoardPreflightFinding {
  code: string;
  elementIds: string[];
}

/** Bounded, server-owned evidence measured by the native authoring preview. */
export interface SceneWhiteboardRenderedEvidence {
  /** Stage, scene, ordered authored program prefix and runtime used to measure. */
  inputDigest: string;
  runtimeSha256: string;
  /** Server replay stamp binding measured geometry and hard layout findings. */
  replayDigest?: string;
  /** Revisions of the stored input before the evidence write advanced them. */
  captureStageRev: number;
  captureSceneRev: number;
  /** Fingerprints only. The corresponding PNG bytes stay in private Stage storage. */
  rendition?: import('@/lib/server/teaching-package/whiteboard-episode/derived-rendition').WhiteboardDerivedRendition;
  boxes: import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol').WhiteboardMeasuredBox[];
  lint: Record<
    'hard' | 'soft',
    Array<
      Omit<
        import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol').WhiteboardLintEntry,
        'msg'
      >
    >
  >;
  snapshots: Array<{
    stepId: string;
    objects: Array<
      Pick<
        import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol').WhiteboardBoardStateObject,
        'id' | 'type' | 'bbox' | 'color' | 'step' | 'groupId'
      >
    >;
    widgets: import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol').WhiteboardBoardWidgetState[];
  }>;
}

/**
 * GTP DG4-L1: the checked board's verdict on one scene. `codes` only, never board text in
 * logs. `removed` holds the drawings a VALIDATOR strip of the whole board took off (after
 * the sacred screen).
 *
 * `outcome` (additive since 7 Dec 2026; a record written before then holds `stripped` or
 * `unverified` and no `evidence`):
 * - `stripped`: the whole board was removed (by the validators or the guard);
 * - `unverified`: the board is kept, something on it could not be verified;
 * - `partial`: some elements were removed, the rest of the board is kept;
 * - `corrected`: an element was corrected deterministically, nothing was removed;
 * - `flagged`: the board is kept with a presentational fault (overlap, size, contrast,
 *   mixed direction).
 *
 * `boardStandalone` and `boardPreflight` are written for a scene whose board is in the
 * expandable format only (a `groupId` or a `wb_refer` among its stored board actions). A
 * legacy-format board never carries either. Both are results of validation, written by the
 * server; they are read by the Submit and Approve warning and by nothing else.
 */
export interface SceneVisualValidation {
  board?: {
    outcome: 'stripped' | 'unverified' | 'partial' | 'corrected' | 'flagged';
    codes: string[];
    removed?: unknown[];
    validator: string;
    /** What was corrected, removed or flagged, element by element (absent when empty). */
    evidence?: SceneBoardEvidence[];
    /**
     * The guard's evidence summary, when the guard gave one: exact counts for each code,
     * whatever the evidence limit left out of `evidence`.
     */
    guardSummary?: SceneBoardGuardSummaryEntry[];
    /**
     * The codes of the validators' own findings on the board as it was checked (`[]` when
     * they found nothing). Written for a board in the expandable format only. `codes`
     * holds the guard's codes and the validators' together, and `evidence` is limited, so
     * this list is what says whose a code is when its entries were left out.
     */
    validatorCodes?: string[];
  };
  /** Slide LaTeX the strict check flags (never stripped, Q3). */
  slideLatex?: { codes: string[]; elementIds: string[] };
  /**
   * Whether the narration of the board's steps is complete without the board, decided by
   * code: `complete`, `dependent` (the narration points at the board) or `unknown`
   * (everything else, handled like `dependent`). `codes` say why. The state counts only for
   * the input it was computed from: `inputDigest` is the digest of that input.
   */
  boardStandalone?: {
    state: 'complete' | 'dependent' | 'unknown';
    codes: string[];
    inputDigest: string;
  };
  /**
   * What the render pre-flight found: codes and minted ids only. These codes are stored
   * here and nowhere else, and act only through their own warning.
   */
  boardPreflight?: { findings: SceneBoardPreflightFinding[] };
  /** Rendered evidence from the registered native authoring capture. */
  whiteboardEpisode?: SceneWhiteboardRenderedEvidence;
}

export const WHITEBOARD_TIMING_REVIEW = 'WHITEBOARD_TIMING_REVIEW';
export const WHITEBOARD_UNGRADED_CHECK = 'WHITEBOARD_UNGRADED_CHECK';

/** One problem package generation recorded on a scene it kept. */
export interface SceneGenerationIssue {
  /** Staff-only references within the saved program. Never part of the player payload. */
  boardTargets?: { stepId: string; objectId?: string; opIndex?: number; message?: string }[];
  /** The typed failure code that used to fail the package (e.g. ORIENTATION_VISUAL_MISSING). */
  code: string;
  /** The human-readable reason, shown to the reviewer. */
  message: string;
  /**
   * GTP Fix Plan V1.1 D2-rereview (minor 1): on a teaching-intent mark (`INTENT_DROPPED`,
   * `INTENT_DROPPED_AFTER_FIX`) only, the tagged question/thread ids it names, written by
   * the server. Absent (an older mark) → every tag of the slide counts.
   */
  intentIds?: string[];
  /**
   * GTP Fix Plan V1.1 P4 (GT-07a): derived insertion/payoff obligations persisted on
   * `INTENT_DROPPED` / `INTENT_DROPPED_AFTER_FIX` so narration-only regeneration, full
   * regeneration, and lifecycle rechecks evaluate the exact same obligation even when the
   * inserted `ins_*` outline is absent from `outlineSnapshot`.
   */
  intentObligations?: Array<{
    id: string;
    label: string;
    kind: 'open' | 'thread' | 'resolve' | 'payoff';
  }>;
  /**
   * GTP Fix Plan V1.1 P4 (V11-02): unresolved required assessment obligations persisted on
   * `ACTIVITY_AUTHORITY_MISSING` so repeated regenerations and saves keep the blocker until
   * a verified required task satisfies the same learning objective / source identity.
   */
  requiredObligations?: Array<{
    pattern: 'independent_application';
    inputType?: string;
    taskIdentity?: string;
    sourceContentUnitIds?: string[];
    learningObjectives?: string[];
    objectiveWords?: string[];
  }>;
}

/**
 * A partial update for {@link AppScene} — the patch shape used by `updateScene` /
 * `applyScenePatchInSync` / the regenerate-apply plan.
 *
 * `Partial<AppScene>` is unusable here: `AppScene` is a discriminated union, and
 * `Partial<>` *distributes* over it into a union of per-kind partials
 * (`Partial<SlideScene> | Partial<QuizScene> | …`). A generic patch such as
 * `{ content }`, where `content: SceneContent` spans all five kinds, then matches
 * none of those members. `ScenePatch` is a single (non-distributive) object type
 * that keeps `type` and `content` as independently-optional wide unions, which is
 * exactly what a shallow-merge patch needs.
 */
export type ScenePatch = Partial<Omit<AppScene, 'type' | 'content'>> & {
  type?: SceneContent['type'];
  content?: SceneContent;
};

/**
 * Build an {@link AppScene} from its kind-independent {@link SceneCore} plus a
 * concrete content payload, binding `type` to `content.type`.
 *
 * The lone `as` is unavoidable and is the *only* cast in the scene-construction
 * path: `AppScene` is a distributive discriminated union, and TS cannot prove
 * that the freshly-built `{ ...core, type, content }` literal lands in the member
 * matching `content`'s kind when that kind is only known through a generic. The
 * generic return type re-narrows the result to the single member whose `type`
 * equals `content.type`, so every call site still sees a correctly discriminated
 * scene. `type` is always derived from `content.type`, which makes the binding
 * impossible to violate at a call site.
 */
export function makeScene<C extends SceneContent>(
  core: Omit<AppScene, 'type' | 'content'>,
  content: C,
): Extract<AppScene, { type: C['type'] }> {
  return { ...core, type: content.type, content } as Extract<AppScene, { type: C['type'] }>;
}
