/**
 * Stage / Scene / SceneContent — the universal lesson-skeleton contract.
 *
 * This module owns the *structural* part of a lesson: the top-level `Stage`
 * container and a per-page `Scene` whose `content` is a discriminated union of
 * the universal content kinds (`SlideContent`, `QuizContent`). Interactive, PBL
 * and whiteboard episode content contracts are exported alongside them and
 * compose through `Scene`'s generic content parameter. `Scene`'s
 * playback `actions` default to the contract's standard {@link Action} union
 * (defined in `./action.ts`); apps can still extend widget payloads and action
 * sets through `Scene`'s generic parameters.
 *
 * The split keeps `@openmaic/dsl` focused on the lesson skeleton while letting the
 * runtime engine, renderer, and importer share one source of truth for it.
 *
 * No runtime dependencies. Pure types + pure discriminant guards only.
 */
import type { Slide } from './slides.js';
import type { Action } from './action.js';
import type { SlideAssistance, SlideContentKind, SlideContentRole } from './slide-semantics.js';
import type { TextDirection } from './language.js';

/** How generated narration audio verbalises scientific notation. */
export type SpeechReadingMode = 'natural' | 'accessible';

/** The spoken-language register policy a Stage was generated under (`Stage.speechRegister`). */
export interface StageSpeechRegister {
  /** The server policy version, e.g. `ar-speech-register-1`. */
  policyVersion: string;
  /** `saudi-white-spoken`: Saudi narration over academic slides; `msa`: Arabic-language lessons. */
  register: 'saudi-white-spoken' | 'msa';
}

/**
 * The narration route a superadmin configured for the lesson's subject, frozen
 * on the Stage when the lesson is generated (`Stage.ttsRoute`). Every later
 * narration of the Stage uses it, so one lesson keeps one voice.
 */
export interface StageTtsRoute {
  routeId: 'configured';
  /** A Teaching Engine TTS provider id, e.g. `cartesia-tts`. */
  providerId: string;
  /** The model the voice speaks with, derived from the catalogue at generation. */
  modelId: string;
  voiceId: string;
  /** The voice's language family; equals the lesson language family. */
  language: 'ar' | 'en';
  /** The Kafuo runtime setting the route came from, e.g. `teaching_tts.route.CHEMISTRY`. */
  settingKey: string;
}

/**
 * The teaching mode a Stage was made in (Whiteboard Teaching Mode plan v1.2 S1, WB-C01):
 * `slide` (Slide-Based) or `whiteboard` (Whiteboard-Only). The request's reserved
 * `automatic` value is a request, never a Stage's mode.
 */
export type StageTeachingMode = 'slide' | 'whiteboard';

/** Frozen set of every valid {@link SpeechReadingMode}. */
export const SPEECH_READING_MODES = [
  'natural',
  'accessible',
] as const satisfies readonly SpeechReadingMode[];

/** Narrow an unknown value to a valid {@link SpeechReadingMode}. */
export function isSpeechReadingMode(value: unknown): value is SpeechReadingMode {
  return typeof value === 'string' && (SPEECH_READING_MODES as readonly string[]).includes(value);
}

/**
 * All scene kinds owned by the contract. `whiteboard-episode` is one episode of
 * Whiteboard-Only teaching, whose content is a board program
 * (`WhiteboardEpisodeContent`, `./whiteboard-episode.ts`).
 */
export type SceneType = 'slide' | 'quiz' | 'interactive' | 'pbl' | 'whiteboard-episode';

/** Frozen set of every valid {@link SceneType}, for cheap membership checks. */
export const SCENE_TYPES = [
  'slide',
  'quiz',
  'interactive',
  'pbl',
  'whiteboard-episode',
] as const satisfies readonly SceneType[];

// Compile-time exhaustiveness: every SceneType must appear in SCENE_TYPES.
// `satisfies` above proves the converse (each entry is a valid SceneType); this
// fails the build if the union gains a member the tuple is missing.
type _SceneTypesExhaustive = [SceneType] extends [(typeof SCENE_TYPES)[number]] ? true : never;
const _sceneTypesExhaustive: _SceneTypesExhaustive = true;
void _sceneTypesExhaustive;

/** Narrow an unknown value to a valid {@link SceneType}. Pure, no runtime deps. */
export function isSceneType(value: unknown): value is SceneType {
  return typeof value === 'string' && (SCENE_TYPES as readonly string[]).includes(value);
}

/** Lifecycle / interaction mode a {@link Stage} can be operated in. */
export type StageMode = 'autonomous' | 'playback' | 'edit';

/**
 * A whiteboard slide. Structurally a {@link Slide} minus the fields that only
 * make sense on a primary canvas (`theme`, `turningMode`, `sectionTag`, `type`).
 */
export type Whiteboard = Omit<Slide, 'theme' | 'turningMode' | 'sectionTag' | 'type'>;

export interface VideoManifestEntry {
  type: 'video';
  prompt: string;
  aspectRatio?: string;
}

export type VideoManifest = Record<string, VideoManifestEntry>;

/**
 * Provider-neutral vocal identity for an agent, described as a 3-layer recipe.
 * Consumed by any TTS integration: as an inline voice prompt where supported,
 * or as the seed for a registered/cloned voice. Part of the contract so an
 * agent's voice travels with the document (export/import, device switches)
 * instead of living in device-local storage.
 */
export interface VoiceDesign {
  /** gender / age / role */
  identity: string;
  /** pitch / vocal quality */
  texture: string;
  /** emotion / pace */
  delivery: string;
}

/**
 * A concrete TTS voice binding for an agent. `providerId` is an open string at
 * the contract level — the set of available TTS providers is app-defined, and
 * readers must treat an unknown provider as "no bound voice". Deliberately
 * minimal: fields are added here only once a producer actually emits them.
 */
export interface AgentVoiceConfig {
  providerId: string;
  /** Model the voice was selected or enrolled for, when model-bound. */
  modelId?: string;
  voiceId: string;
}

/**
 * Generated agent configuration. Embedded in the persisted stage document
 * (`stage.generatedAgentConfigs`) so clients can hydrate the agent registry
 * without relying on IndexedDB pre-population. Present for generated-roster
 * classrooms; preset classrooms carry `agentIds` instead.
 *
 * The voice fields are optional and additive: documents written before they
 * existed simply lack them, and readers treat an absent voice as "no bound
 * voice" (the TTS path falls back at call time). Adding them did not change
 * the meaning of any existing field, so within this codebase — whose
 * structural validators tolerate unknown fields — the addition is
 * non-breaking and does not bump `DSL_VERSION` (see `version.ts`).
 *
 * It is NOT transparent to schema-validating consumers, however: the
 * generated `stage.schema.json` sets `additionalProperties: false` on every
 * definition, so a cross-language consumer validating against a pinned copy
 * of an older published schema artifact rejects any document that carries
 * these fields. Under strict schema validation, additive fields ARE a
 * breaking change — such consumers must upgrade their schema artifact in
 * lockstep with the documents they accept. (A `DSL_VERSION` bump would not
 * help them: an old schema rejects the new documents either way.)
 */
export interface GeneratedAgentConfig {
  id: string;
  name: string;
  role: string;
  persona: string;
  avatar: string;
  color: string;
  priority: number;
  /** Bound TTS voice, when the generation pipeline selected one. */
  voiceConfig?: AgentVoiceConfig;
  /** 3-layer vocal descriptor for automatic voice synthesis/registration. */
  voiceDesign?: VoiceDesign;
}

/**
 * Multi-agent discussion configuration for a single scene.
 */
export interface MultiAgentConfig {
  /** Enable multi-agent for this scene. */
  enabled: boolean;
  /** Which agents to include (from the registry). */
  agentIds: string[];
  /** Optional custom director instructions. */
  directorPrompt?: string;
}

/**
 * Stage - Represents the entire classroom/course.
 */
export interface Stage {
  id: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
  // Stage metadata
  languageDirective?: string;
  /**
   * Language of instruction as a BCP-47 tag (see `./language.ts`), copied from
   * the requester's authoritative lesson/curriculum metadata — never inferred
   * from generated content. Distinct from the free-form `languageDirective`.
   * Optional and additive: absent on legacy data and on courses generated
   * without authoritative language metadata.
   */
  language?: string;
  /**
   * Base text direction of the course content, resolved ONCE from
   * {@link language} by `resolveTextDirection` at generation. Renderers read
   * this instead of inspecting slide text. Absent on legacy data, where it
   * means "unknown" — readers must not fabricate a direction.
   */
  textDirection?: TextDirection;
  /**
   * Authoritative lesson subject code copied from the requester's curriculum
   * metadata (e.g. Kafuo `subjectOffering.code`). Never inferred from content.
   * Absent on legacy and non-governed Stages. Unknown-but-well-formed codes are
   * valid and mean "no subject-specific behaviour".
   */
  subjectCode?: string;
  /**
   * Narration reading mode for generated audio. Absent ⇒ `'natural'`. Set only
   * by an owner/editor for Stages marked as needing accessible narration.
   */
  speechReadingMode?: SpeechReadingMode;
  /**
   * The server spoken-language register policy the Stage was generated under
   * (derived from {@link language} and {@link subjectCode}, never from
   * content). When present, `languageDirective` is that policy's directive,
   * not a model's. Absent on legacy Stages and non-Arabic lessons.
   */
  speechRegister?: StageSpeechRegister;
  /**
   * The configured narration route the Stage was generated under. Absent on
   * legacy Stages and on subjects left on the default routing table.
   */
  ttsRoute?: StageTtsRoute;
  /**
   * The teaching mode the Stage was made in, stamped at generation when the mode used is
   * known (an explicit request mode). Absent on legacy Stages, on Stages generated
   * without a mode, and while an automatic selection is unresolved (PPD-08).
   */
  teachingMode?: StageTeachingMode;
  style?: string;
  // Whiteboard data
  whiteboard?: Whiteboard[];
  // Generated video requests keyed by the mediaRef used by PPTVideoElement.
  // Runtime media state lives in the media task store / persisted media files.
  videoManifest?: VideoManifest;
  // Agent IDs selected when this classroom was created
  agentIds?: string[];
  /**
   * Server-generated agent configurations. See {@link GeneratedAgentConfig}.
   */
  generatedAgentConfigs?: GeneratedAgentConfig[];
  /**
   * True when this classroom was generated with Interactive Mode enabled
   * (the INTERACTIVE_OUTLINES prompt branch).
   * Absent on legacy classrooms, imports, and regular-mode generations.
   */
  interactiveMode?: boolean;
  /**
   * True when this classroom was generated with the vocational Task Engine
   * path enabled. This is distinct from `interactiveMode`: task-engine
   * classrooms are interactive, but not every interactive classroom is
   * vocational.
   */
  taskEngineMode?: boolean;
}

/**
 * Slide content - PPTist Canvas data.
 *
 * `schemaVersion` tags the on-disk shape of this content so future schema
 * changes can ship behind a migration step (see the app's `migrateSlideContent`).
 * Optional for backward compatibility — legacy / pre-versioning data lacks the
 * field and the app normalizes it.
 */
export interface SlideContent {
  type: 'slide';
  schemaVersion?: number;
  // PPTist slide data structure
  canvas: Slide;
  /**
   * Pedagogical purpose of this slide (see `./slide-semantics.ts`). Distinct
   * from the scene `type` and from the canvas's deck-structural `Slide.type`.
   * Optional and additive: absent on legacy data, where it means
   * "unclassified" — readers must not fabricate a role.
   */
  contentRole?: SlideContentRole;
  /**
   * Specialization of {@link contentRole}. Only valid alongside a
   * `contentRole` that defines it (`SLIDE_CONTENT_KINDS_BY_ROLE`); the pairing
   * is enforced by `validateScene`. Absent on legacy data and on roles without
   * specializations.
   */
  contentKind?: SlideContentKind;
  /**
   * On-demand learner assistance (hint / help / full explanation) — see
   * `SlideAssistance`. Held here, never on the canvas, so the displayed task
   * does not contain its own solution. Only meaningful beside a `contentRole`
   * of `practice` or `check_understanding`. Absent on legacy data.
   */
  assistance?: SlideAssistance;
}

export interface QuizOption {
  label: string; // Display text
  value: string; // Selection key: "A", "B", "C", "D"
}

/**
 * Typed answer questions (additive, GTP DG5-WP3, FR-E8-02). Their `answer` holds the
 * key as text: `numeric` → the value (a decimal or `a/b`), `math_expression` → one or
 * more accepted expressions or equations, `true_false` → `'true'` or `'false'`. They are
 * graded by the shared deterministic evaluator on the server only, and are delivered as
 * themselves only to a client that declares `typed_answer_v1`.
 */
export const TYPED_QUIZ_QUESTION_TYPES = ['numeric', 'math_expression', 'true_false'] as const;
export type TypedQuizQuestionType = (typeof TYPED_QUIZ_QUESTION_TYPES)[number];

/** Grading rule of a `numeric` question (a grading secret, like `answer`). */
export interface QuizNumericRule {
  /** Accept within `max(absolute, relative·|key|)`. Absent: exact. */
  tolerance?: { absolute?: number; relative?: number };
  /** The answer is asked rounded to this many decimals. */
  decimals?: number;
  /** Checked only when set (`m/s`, `g mol^-1`, `%`). Also shown to the learner. */
  unit?: string;
  /** With `unit`: a response with no unit is incorrect (`MISSING_UNIT`). */
  unitRequired?: boolean;
}

export interface QuizQuestion {
  id: string;
  type: 'single' | 'multiple' | 'short_answer' | TypedQuizQuestionType;
  question: string;
  options?: QuizOption[];
  answer?: string[]; // Correct answer values: ["A"], ["A","C"], or undefined for text
  analysis?: string; // Explanation shown after grading
  commentPrompt?: string; // Grading guidance for text questions
  hasAnswer?: boolean; // Whether auto-grading is possible
  points?: number; // Points per question (default 1)
  /** `numeric` only (GTP DG5-WP3). */
  numeric?: QuizNumericRule;
  /** `math_expression` only: how the key is written (default `plain`). */
  expressionSyntax?: 'plain' | 'board_tex';
}

/**
 * Quiz content - React component props/data.
 */
export interface QuizContent {
  type: 'quiz';
  questions: QuizQuestion[];
}

/**
 * The universal scene-content subset used by {@link Scene}'s compatibility
 * default. Interactive, PBL and whiteboard episode content are also
 * contract-owned and are composed into concrete scene unions through the
 * generic content parameter.
 */
export type SceneContent = SlideContent | QuizContent;

/**
 * The content-kind-independent fields of a {@link Scene}. Everything except the
 * `type` discriminant and the `content` payload, which {@link Scene} binds
 * together per kind.
 */
export interface SceneCore<TAction = Action> {
  id: string;
  stageId: string; // ID of the parent stage (for data integrity checks)
  title: string;
  order: number; // Display order

  // Actions to execute during playback (app-injected)
  actions?: TAction[];

  // Whiteboards to explain deeply
  whiteboards?: Slide[];

  // Multi-agent discussion configuration
  multiAgent?: MultiAgentConfig;

  /**
   * Identifiers of the source Content Units this scene was generated from
   * (Kafuo R1, plan §5.1 / §8.3): the outline's citations, copied verbatim
   * onto the scene by the builder and carried through clones and successors.
   *
   * Additive and optional. **Absent means unknown** — a scene persisted
   * before the binding existed, or generated from an ungrounded source.
   * Readers must never fabricate, infer, or default this list; an absent
   * field is reported as "no binding", not as an empty binding.
   */
  sourceContentUnitIds?: string[];

  // Metadata
  createdAt?: number;
  updatedAt?: number;
}

/**
 * Scene - Represents a single page/scene in the course.
 *
 * The scene-level `type` discriminant is **bound to its `content`**: a
 * slide-typed scene must carry `SlideContent`, a quiz-typed scene `QuizContent`,
 * and so on. This is a real invariant — consumers branch on `scene.type` and
 * then read `scene.content` as the matching shape — so the contract enforces it
 * at the type level rather than leaving the two free to disagree.
 *
 * Implemented as a distributive conditional over `TContent`: the binding holds
 * per member of the content union, so the default `Scene<Action, SlideContent |
 * QuizContent>` is `({ type: 'slide'; content: SlideContent } | { type: 'quiz';
 * content: QuizContent }) & SceneCore`; consumers compose the exported
 * interactive, PBL and whiteboard episode types into `TContent`, and every
 * member ties its own `type` to its shape.
 *
 * ```ts
 * // app side — widen content; widen actions only if the app adds its own
 * type AppScene = Scene<Action, AppSceneContent>;
 * ```
 *
 * Skeleton-only consumers that reject actions entirely can still opt out with
 * `Scene<never, …>`.
 *
 * @template TAction  - The playback action type (defaults to the standard {@link Action} union).
 * @template TContent - The scene-content union; any object union tagged with a
 *                      `type: {@link SceneType}` discriminant (defaults to the
 *                      slide/quiz compatibility subset). Each member binds its
 *                      own `type`.
 */
export type Scene<
  TAction = Action,
  TContent extends { type: SceneType } = SlideContent | QuizContent,
> = TContent extends unknown
  ? SceneCore<TAction> & { type: TContent['type']; content: TContent }
  : never;

// ---------------------------------------------------------------------------
// Pure discriminant guards
// ---------------------------------------------------------------------------

/**
 * Narrow a candidate to {@link SlideContent}. Accepts any value tagged with a
 * `type: SceneType` discriminant, including a consumer-specialized interactive
 * content union.
 * Pure, no runtime deps.
 */
export function isSlideContent<T extends { type: SceneType }>(
  content: T,
): content is T & SlideContent {
  return content.type === 'slide';
}

/**
 * Narrow a candidate to {@link QuizContent}. Accepts any value tagged with a
 * `type: SceneType` discriminant, including a consumer-specialized interactive
 * content union.
 * Pure, no runtime deps.
 */
export function isQuizContent<T extends { type: SceneType }>(
  content: T,
): content is T & QuizContent {
  return content.type === 'quiz';
}
