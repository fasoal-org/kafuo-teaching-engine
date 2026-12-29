/**
 * Action — the universal playback verb contract.
 *
 * Actions are the sole mechanism for agents to drive a presentation. Two
 * categories:
 * - Fire-and-forget: visual effects on slides (spotlight, laser)
 * - Synchronous: must wait for completion before the next action (speech,
 *   whiteboard, video, discussion, widget interactions)
 *
 * Both the online (streaming) and offline (playback) paths consume the same
 * Action types, so they belong in the contract alongside the lesson skeleton
 * (`Stage` / `Scene`): a consumer of `@openmaic/dsl` can now describe both what a
 * lesson *looks like* and how it *plays back*.
 *
 * No runtime dependencies. Pure types + plain data constants only.
 */

import type { AssetRef } from './storage.js';
import type { WhiteboardSegmentMap } from './whiteboard-timeline.js';

// ==================== Base ====================

export interface ActionBase {
  id: string;
  title?: string;
  description?: string;
}

// ==================== Visual targeting (additive, GTP DG4) ====================

/**
 * A subpart of one slide element (GTP DG4-WP3). Optional everywhere it appears;
 * a consumer that cannot resolve it treats the action as whole-element (today's
 * behaviour), never as a different element.
 *
 * - `text`: the `occurrence`-th (1-based, default 1) appearance of `text` in the
 *   element's visible text (tags removed, entities decoded, whitespace collapsed).
 * - `region`: a box inside the element, as fractions (0–1) of the element's own
 *   width and height, origin at its top-left corner.
 */
export type ActionTarget =
  | { kind: 'text'; text: string; occurrence?: number }
  | { kind: 'region'; x: number; y: number; width: number; height: number };

/**
 * Where inside a speech segment a visual cue belongs (GTP DG4-WP6): a character
 * offset into the `text` of the speech action `speechActionId` of the same scene.
 * A hint only: a consumer that ignores it fires the cue at its place in the action
 * list (segment level, today's behaviour).
 */
export interface ActionAnchor {
  speechActionId: string;
  textOffset: number;
}

// ==================== Fire-and-forget actions ====================

/** Spotlight — focus on a single element, dim everything else */
export interface SpotlightAction extends ActionBase {
  type: 'spotlight';
  elementId: string;
  dimOpacity?: number; // default 0.5
  /** A subpart of the element (GTP DG4-WP3). Absent: the whole element. */
  target?: ActionTarget;
  /** Phrase-level cue position (GTP DG4-WP6). Absent: segment level. */
  anchor?: ActionAnchor;
}

/** Laser — point at an element with a laser effect */
export interface LaserAction extends ActionBase {
  type: 'laser';
  elementId: string;
  color?: string; // default '#ff0000'
  /** A subpart of the element (GTP DG4-WP3). Absent: the element's centre. */
  target?: ActionTarget;
  /** Phrase-level cue position (GTP DG4-WP6). Absent: segment level. */
  anchor?: ActionAnchor;
}

/**
 * Annotate — a teaching mark bound to an existing slide element (GTP DG4-WP3,
 * FR-WB05). Drawn in a lecture-owned overlay: the slide element is never changed,
 * so removing the mark leaves the content intact. Lives until the scene ends, or until
 * its `until` action starts.
 */
export interface AnnotateAction extends ActionBase {
  type: 'annotate';
  elementId: string;
  mark: 'underline' | 'circle' | 'box' | 'label';
  /** A subpart of the element. Absent: the whole element. */
  target?: ActionTarget;
  /** The label text; required when `mark` is `'label'`. */
  label?: string;
  color?: string; // default '#e8590c'
  anchor?: ActionAnchor;
  /**
   * The id of a later action of the same scene: the mark is removed when that action
   * starts (GTP V1.1 E1, FR-WB05/WB11). Absent: the mark lives until the scene ends.
   */
  until?: string;
}

/**
 * Reveal — show slide elements that stay hidden until this action plays (GTP
 * DG4-WP4, FR-WB06). Every element named by any `reveal` of a scene starts hidden
 * at playback. Answer-bearing elements behind an attempt boundary are withheld at
 * delivery as well (DG1-WP3), so a reveal can never show what was not delivered.
 */
export interface RevealAction extends ActionBase {
  type: 'reveal';
  elementIds: string[];
  anchor?: ActionAnchor;
  /**
   * The id of a later action of the same scene: the elements are hidden again when that
   * action starts, unless another active reveal still shows them (GTP V1.1 E1, re-hide).
   * Absent: they stay shown until the scene ends.
   */
  until?: string;
}

// ==================== Interactive teaching (additive, GTP DG5) ====================

/** Why an authored pause exists (GTP DG5-WP1, FR-E4-01). */
export const PAUSE_PURPOSES = [
  'thinking',
  'processing',
  'observation',
  'emphasis',
  'suspense',
  'transition',
  'reflection',
] as const;
export type PausePurpose = (typeof PAUSE_PURPOSES)[number];

/** How an authored pause ends. */
export const PAUSE_RESUME_MODES = ['auto', 'learner'] as const;
export type PauseResumeMode = (typeof PAUSE_RESUME_MODES)[number];

/**
 * Pause — a real, purposeful interval in the lecture (GTP DG5-WP1, FR-E4-01/02).
 * The canvas and every effect still alive stay on screen; nothing is spoken.
 *
 * - `resume: 'auto'`: playback continues after `durationMs` (required, wall-clock
 *   milliseconds: a thinking interval is the learner's, so it is not shortened by the
 *   playback speed). Counted as authored teaching time (DEC-02 a).
 * - `resume: 'learner'`: playback waits until the learner continues (`durationMs`, if
 *   present, is only a suggested length). Student-controlled time: never counted.
 *
 * A consumer that does not know the action skips it (today's engines do), so an old
 * client loses only the silence.
 */
export interface PauseAction extends ActionBase {
  type: 'pause';
  purpose: PausePurpose;
  durationMs?: number;
  resume: PauseResumeMode;
  /** Only optional thinking intervals may end early on the learner's request. */
  allowContinue?: boolean;
}

/** The in-slide participation patterns (GTP DG5-WP4, FR-E8-01). */
export const ACTIVITY_PATTERNS = [
  'prediction',
  'guided_discovery',
  'knowledge_recall',
  'understanding_check',
  'self_explanation',
  'error_detection',
  'decision_making',
  'step_completion',
  'reasoning_challenge',
  'independent_application',
  'reflection',
] as const;
export type ActivityPattern = (typeof ACTIVITY_PATTERNS)[number];

/** What the learner enters (GTP DG5-WP3/WP4, FR-E8-02). */
export const ACTIVITY_INPUT_TYPES = [
  'choice',
  'true_false',
  'numeric',
  'math_expression',
  'free_text',
] as const;
export type ActivityInputType = (typeof ACTIVITY_INPUT_TYPES)[number];

/**
 * How a response is treated: `ack` is acknowledged, never judged; `deterministic` is
 * checked against `key` by the shared evaluator; `graded` needs an approved grader
 * (none is wired: such a response is kept for review and never scored).
 */
export const ACTIVITY_EVALUATIONS = ['ack', 'deterministic', 'graded'] as const;
export type ActivityEvaluation = (typeof ACTIVITY_EVALUATIONS)[number];

/**
 * GTP fix-plan V1.1 D3 (M09): what a `choice` option itself states, when it IS the method
 * (`strategy`) or the link between ideas (`connection`) the learner picks. Recognition claims
 * a demonstrated strategy / connection only from a chosen, recorded, correct option carrying
 * it. A grading secret like the key: the learner delivery never carries it.
 */
export const ACTIVITY_OPTION_TAGS = ['strategy', 'connection'] as const;
export type ActivityOptionTag = (typeof ACTIVITY_OPTION_TAGS)[number];

export interface ActivityOption {
  label: string;
  value: string;
  /** GTP fix-plan V1.1 D3: optional; see {@link ACTIVITY_OPTION_TAGS}. */
  tag?: ActivityOptionTag;
  /**
   * GTP fix-plan V1.1 D1 (0.11.8, g5.v16 only): why choosing this option is wrong (or
   * right), in the learner's language. A grading secret like the key: the learner delivery
   * never carries it; the grader returns the CHOSEN option's rationale with a recorded
   * incorrect verdict, and the panel remediates with it.
   */
  rationale?: string;
}

/**
 * GTP fix-plan V1.1 D1: when an authored recheck plays. `incorrect`: after a recorded
 * incorrect verdict of the activity it names. Nothing else triggers one.
 */
export const ACTIVITY_CONDITIONAL_WHEN = ['incorrect'] as const;
export type ActivityConditionalWhen = (typeof ACTIVITY_CONDITIONAL_WHEN)[number];

/**
 * GTP fix-plan V1.1 D1 (0.11.8, g5.v16 only): an authored recheck. Skipped in the normal
 * flow; it plays once, right after the activity it names (`after`, the action directly
 * before it), when that activity's recorded verdict is `when`. It never triggers another.
 */
export interface ActivityConditional {
  after: string;
  when: ActivityConditionalWhen;
}

/**
 * The answer key of a `deterministic` activity. A grading secret: it never reaches a
 * learner (the delivery allowlist drops it), only the server grader and editors.
 */
export type ActivityKey =
  | { kind: 'choice'; values: string[] }
  | { kind: 'true_false'; value: boolean }
  | {
      kind: 'numeric';
      value: string;
      tolerance?: { absolute?: number; relative?: number };
      decimals?: number;
      unit?: string;
      unitRequired?: boolean;
      /**
       * GTP fix-plan V1.1 C4: the written form the book item asks for; absent = `any`.
       * Kept only when the bound item's own text states it.
       */
      form?: 'any' | 'fraction' | 'decimal' | 'scientific';
      /** C4, with `decimals`: the rounding the book item asks for (absent: today's rule). */
      rounding?: 'required' | 'at_least';
    }
  | {
      kind: 'math_expression';
      expression: string;
      syntax?: 'plain' | 'board_tex';
      /** C4: the written form the book item asks for (any term/factor order); absent = `any`. */
      form?: 'any' | 'expanded' | 'factored' | 'simplified';
    }
  | { kind: 'text'; accepted: string[] };

/**
 * An activity-scoped timer (GTP DG5-WP2, FR-E4-03). Expiry ends the attempt with no
 * answer (never a wrong one) and releases nothing by itself.
 */
export interface ActivityTimer {
  durationMs: number;
  /** "More time": each extension adds this many ms. Absent: no extension offered. */
  extensionMs?: number;
  /** How many extensions are allowed (default 1 when `extensionMs` is set). */
  maxExtensions?: number;
}

/** Escalating help for an activity (same tiers as `SlideAssistance`). */
export interface ActivityHelp {
  /** A nudge that does not reveal the method. */
  hint?: string;
  /** The approach or a partial structure. */
  help?: string;
  /** The full worked explanation: withheld from a learner until the attempt ends. */
  explanation?: string;
}

/**
 * GTP fix-plan V1.1 C2: what a checked or graded activity is checked against (g5.v16
 * only; pinned versions never carry an activity). Written by the generation gate after it
 * verified the binding; the grader reads it directly. A grading secret's neighbour: the
 * learner delivery allowlist never carries it.
 * - `guide_item`: one teacher-guide item of the book (its content unit, its question number
 *   and part letter);
 * - `bank`: one approved question-bank item at one revision;
 * - `calculation`: the one closed calculation the prompt states.
 */
export type ActivityAuthority =
  | { source: 'guide_item'; unitId: string; number: number; letter?: string; part?: string }
  | { source: 'bank'; questionId: number; rowVersion: number }
  | { source: 'calculation' };

/**
 * Activity — a response-expected formative task inside a slide (GTP DG5-WP4). The
 * lecture waits on it; its evidence is formative only (never mastery). Formal
 * assessment stays in quiz scenes.
 */
export interface ActivityAction extends ActionBase {
  type: 'activity';
  pattern: ActivityPattern;
  prompt: string;
  /**
   * Native Whiteboard only. What the entry box asks for, when `prompt` is the calculation or
   * the whole task the key is bound to. It is shown and never graded: every check reads `prompt`.
   */
  entryPrompt?: string;
  inputType: ActivityInputType;
  /** The choices, for `choice` (and optionally labels for `true_false`). */
  options?: ActivityOption[];
  evaluation: ActivityEvaluation;
  key?: ActivityKey;
  /** GTP fix-plan V1.1 C2 (0.11.8): the verified binding a checked activity is graded by. */
  authority?: ActivityAuthority;
  /** Native Whiteboard only. The authored widget that supplies this numeric answer draft. */
  whiteboardWidgetInput?: { stepId: string; widgetId: string };
  /**
   * GTP fix-plan V1.1 C1-refusal (0.11.8, g5.v16 only): set by the generation gate on an
   * optional activity it kept as ungraded practice (no trusted authority); the learner sees
   * it labelled as practice that is not counted.
   */
  practice?: 'ungraded';
  /**
   * GTP fix-plan V1.1 C-review M2 (g5.v16 only): set by the generation gate on a REQUIRED
   * activity (`independent_application`) still without a trusted authority after the one
   * re-ask. It keeps its evaluation and key (never converted to `ack`), is never graded
   * (`not_gradable`), and blocks validation (ACTIVITY_AUTHORITY_MISSING). Not delivered.
   */
  unvalidated?: true;
  /** GTP fix-plan V1.1 D1 (0.11.8): an authored recheck; see {@link ActivityConditional}. */
  conditional?: ActivityConditional;
  timer?: ActivityTimer;
  help?: ActivityHelp;
}

// ==================== Synchronous actions ====================

/**
 * Why a narration audio asset is valid: the digests and profile that produced
 * it. Written only together with `audioId` and removed wherever `audioId` is
 * removed. Carries no secrets, URLs or prepared text — digests and counts only —
 * so it may pass through learner delivery unchanged.
 */
export interface SpeechAudioProvenance {
  /** Selection at preparation time. Absent on legacy audio with unknown routing. */
  /** Reapply the same rendering policy during a scoped narration repair. */
  episodeVoiceProfile?: 'sa-board-b1';
  episodeRoute?: 'configured' | 'en-openai' | 'ar-qwen-plus' | 'ar-chemistry-cartesia' | 'default';
  /** `'fp1:' + base64url(sha256(canonical material inputs))`. */
  fingerprint: string;
  /** `null` = general path (no scientific policy applied). */
  policyVersion: string | null;
  policyStatus?: 'approved' | 'experimental';
  /** sha256 of the original text. */
  originalDigest: string;
  /** e.g. `'mp3'`. */
  responseFormat: string;
  /** sha256 of the delivery instructions sent; `null` when none. */
  deliveryDigest?: string | null;
  /** Subject actually applied (`null` = general). */
  subjectCode?: string | null;
  /** Subject on the Stage at generation time (may be non-scientific). */
  stageSubjectCode?: string | null;
  language?: string | null;
  readingMode?: 'natural' | 'accessible';
  providerId: string;
  /** Resolved (requested) model id, e.g. a pinned snapshot. */
  modelId: string;
  voice: string;
  speed: number;
  /** e.g. `'ar-SA-saudi-edu-v1'`; `null` when no instructions were sent. */
  deliveryProfile?: string | null;
  /** sha256 of the exact provider-bound prepared text (joined segments). */
  preparedDigest: string;
  /** Provider calls that produced this asset. */
  segments: number;
  /** Provider-bound characters (sum over segments). */
  preparedChars: number;
  originalChars: number;
  warningCount: number;
  /** ISO timestamp; informational, NOT part of the fingerprint. */
  generatedAt: string;
  reason: 'initial' | 'stale' | 'manual' | 'policy' | 'repair';
  /**
   * Measured duration of this audio asset in ms (GTP DG4-WP6). Informational, NOT
   * part of the fingerprint; it lives here so it disappears wherever `audioId` and
   * its provenance are removed. Absent on audio measured before it existed.
   */
  measuredDurationMs?: number;
  /** Native whiteboard only. Contiguous provider segments of this hold-bounded audio asset. */
  episodeSegmentMap?: WhiteboardSegmentMap;
}

/** Speech — teacher narration (wait for TTS to finish) */
export interface SpeechAction extends ActionBase {
  type: 'speech';
  text: string;
  /**
   * An asset reference for narration audio. Documents converted by the app-side
   * reference converter (#1007 part 2, step c) hold allocated asset ids here.
   * Unconverted legacy documents may still carry TTS-derived ids until they are
   * opened and converted; such values are foreign to the asset pool and resolve
   * through the app's legacy read fallbacks.
   */
  audioId?: AssetRef;
  /** Prevent legacy derived-id fallback after an edit invalidates old narration. */
  audioInvalidated?: boolean;
  voice?: string;
  speed?: number; // default 1.0
  /** Why `audioId` is valid. See {@link SpeechAudioProvenance}. */
  audioProvenance?: SpeechAudioProvenance;
}

/** Open whiteboard (wait for animation) */
export interface WbOpenAction extends ActionBase {
  type: 'wb_open';
}

/**
 * GTP DG4-WP2 (g5.v16 lecture board): the unit forms part by part; the parts joined
 * (whitespace ignored) equal the whole line. The board guard checks it and sets `partMs`;
 * a version other than the development one never keeps it.
 */
export interface BoardFormation {
  parts: string[];
  partMs?: number;
}

/**
 * The stored id of a lecture board drawing, minted by the board guard. The pattern names
 * the ASCII digits, so a schema validator of any language reads the same set.
 *
 * @pattern ^wb_[0-9]+$
 */
export type BoardElementId = string;

/**
 * The stored id of a lecture board group, minted by the board guard.
 *
 * @pattern ^wbg_[0-9]+$
 */
export type BoardGroupId = string;

/** Draw text on whiteboard (wait for render) */
export interface WbDrawTextAction extends ActionBase {
  type: 'wb_draw_text';
  elementId?: string; // Custom element ID for later reference (e.g. wb_delete)
  content: string; // HTML string or plain text
  x: number;
  y: number;
  width?: number; // default 400
  height?: number; // default 100
  fontSize?: number; // default 18
  color?: string; // default '#333333'
  /** GTP DG4-WP2: progressive writing (g5.v16 lecture board only). */
  formation?: BoardFormation;
  /** GTP DG4-WP5 T4: the board region it is placed in (g5.v16 lecture board only). */
  region?: BoardRegion;
  /**
   * Educational group of this drawing on its own slide's board. Membership only: no
   * position, no camera. Stored as a minted id (`wbg_N`).
   */
  groupId?: BoardGroupId;
}

/** Draw shape on whiteboard (wait for render) */
export interface WbDrawShapeAction extends ActionBase {
  type: 'wb_draw_shape';
  elementId?: string; // Custom element ID for later reference (e.g. wb_delete)
  shape: 'rectangle' | 'circle' | 'triangle';
  x: number;
  y: number;
  width: number;
  height: number;
  fillColor?: string; // default '#5b9bd5'
  /** GTP DG4-WP5 T4: the board region it is placed in (g5.v16 lecture board only). */
  region?: BoardRegion;
  /**
   * Educational group of this drawing on its own slide's board. Membership only: no
   * position, no camera. Stored as a minted id (`wbg_N`).
   */
  groupId?: BoardGroupId;
}

/** Draw chart on whiteboard (wait for render) */
export interface WbDrawChartAction extends ActionBase {
  type: 'wb_draw_chart';
  elementId?: string; // Custom element ID for later reference (e.g. wb_delete)
  chartType: 'bar' | 'column' | 'line' | 'pie' | 'ring' | 'area' | 'radar' | 'scatter';
  x: number;
  y: number;
  width: number;
  height: number;
  data: {
    labels: string[];
    legends: string[];
    series: number[][];
  };
  themeColors?: string[];
}

/** Draw LaTeX formula on whiteboard (wait for render) */
export interface WbDrawLatexAction extends ActionBase {
  type: 'wb_draw_latex';
  elementId?: string; // Custom element ID for later reference (e.g. wb_delete)
  latex: string;
  x: number;
  y: number;
  width?: number; // default 400
  height?: number; // auto-calculated based on formula aspect ratio
  color?: string; // default '#000000'
  /** GTP DG4-WP2: progressive writing (g5.v16 lecture board only). */
  formation?: BoardFormation;
  /** GTP DG4-WP5 T4: the board region it is placed in (g5.v16 lecture board only). */
  region?: BoardRegion;
  /**
   * Educational group of this drawing on its own slide's board. Membership only: no
   * position, no camera. Stored as a minted id (`wbg_N`).
   */
  groupId?: BoardGroupId;
}

/** Draw table on whiteboard (wait for render) */
export interface WbDrawTableAction extends ActionBase {
  type: 'wb_draw_table';
  elementId?: string; // Custom element ID for later reference (e.g. wb_delete)
  x: number;
  y: number;
  width: number;
  height: number;
  data: string[][]; // Simplified 2D string array, first row is header
  outline?: { width: number; style: string; color: string };
  theme?: { color: string };
  /** GTP DG4-WP5 T4: the board region it is placed in (g5.v16 lecture board only). */
  region?: BoardRegion;
  /**
   * Educational group of this drawing on its own slide's board. Membership only: no
   * position, no camera. Stored as a minted id (`wbg_N`).
   */
  groupId?: BoardGroupId;
}

/** Draw line/arrow on whiteboard (wait for render) */
export interface WbDrawLineAction extends ActionBase {
  type: 'wb_draw_line';
  elementId?: string; // Custom element ID for later reference (e.g. wb_delete)
  startX: number; // Start X position (0-1000)
  startY: number; // Start Y position (0-562)
  endX: number; // End X position (0-1000)
  endY: number; // End Y position (0-562)
  color?: string; // Default '#333333'
  width?: number; // Line width, default 2
  style?: 'solid' | 'dashed'; // Default 'solid'
  points?: ['', 'arrow'] | ['arrow', ''] | ['arrow', 'arrow'] | ['', '']; // Endpoint markers, default ['', '']
  /**
   * GTP DG4-WP5 T1 (g5.v16 lecture board): an element-bound connector. `from` and `to`
   * name earlier drawings of the phase (the guard writes their minted `wb_N` ids and the
   * endpoints, `boardConnectorEndpoints`); the engine recomputes the endpoints from the
   * drawn elements.
   */
  from?: string;
  to?: string;
  relation?: BoardConnectorRelation;
  /** A short learner-visible label written beside the connector's midpoint. */
  label?: string;
  /** GTP DG4-WP5 T4: the board region it is placed in (g5.v16 lecture board only). */
  region?: BoardRegion;
  /**
   * Educational group of this drawing on its own slide's board. Membership only: no
   * position, no camera. Stored as a minted id (`wbg_N`).
   */
  groupId?: BoardGroupId;
}

/** GTP DG4-WP5 T1: what a board connector says about its two drawings. */
export type BoardConnectorRelation = 'causal' | 'logical' | 'spatial' | 'procedural';

/**
 * GTP DG4-WP5 T4 (prep §3.5): a board region. `reference` is a top band kept for the
 * rule; a comparison puts its first item in `compare_right` (Arabic reading order) and
 * its second in `compare_left`.
 */
export type BoardRegion = 'reference' | 'work' | 'graph' | 'compare_right' | 'compare_left';

/** Clear all whiteboard elements */
export interface WbClearAction extends ActionBase {
  type: 'wb_clear';
}

/** Delete a specific whiteboard element by ID */
export interface WbDeleteAction extends ActionBase {
  type: 'wb_delete';
  elementId: string;
}

/**
 * GTP DG4-WP5 T3 (g5.v16 lecture board): turn one drawing into its next form in place.
 * `elementId` is a phase-local name the guard rewrites to the target's minted `wb_N`.
 */
export interface WbTransformAction extends ActionBase {
  type: 'wb_transform';
  elementId: string;
  kind: 'equivalence' | 'approximation' | 'representation' | 'geometric';
  /** The result for a formula target. */
  latex?: string;
  /** The result for a text target. */
  content?: string;
  /** `geometric`: a translation only (first cut). */
  dx?: number;
  dy?: number;
}

/**
 * A teaching-target reference: the explanation turns to drawings already on this slide's
 * board. It names them and nothing else (no coordinate, zoom, duration or direction); it
 * draws nothing and changes no element.
 */
export interface WbReferAction extends ActionBase {
  type: 'wb_refer';
  /**
   * Minted ids (`wb_N`) of earlier drawings on this slide's own board. Never empty.
   *
   * @minItems 1
   */
  elementIds: BoardElementId[];
}

/** Close whiteboard (wait for animation) */
export interface WbCloseAction extends ActionBase {
  type: 'wb_close';
}

/** Draw code block on whiteboard (wait for typing animation) */
export interface WbDrawCodeAction extends ActionBase {
  type: 'wb_draw_code';
  elementId?: string;
  language: string;
  code: string; // Raw code text, lines separated by \n
  x: number;
  y: number;
  width?: number; // Default 500
  height?: number; // Default 300
  fileName?: string;
}

/** Edit code block on whiteboard (line-level operations) */
export interface WbEditCodeAction extends ActionBase {
  type: 'wb_edit_code';
  elementId: string; // Target code block ID
  operation: 'insert_after' | 'insert_before' | 'delete_lines' | 'replace_lines';
  lineId?: string; // Reference line ID for insert operations
  lineIds?: string[]; // Target line IDs for delete/replace operations
  content?: string; // New content for insert/replace, lines separated by \n
}

/** Play video — start playback of a video element on the slide */
export interface PlayVideoAction extends ActionBase {
  type: 'play_video';
  elementId: string;
}

/** Discussion — trigger a roundtable discussion */
export interface DiscussionAction extends ActionBase {
  type: 'discussion';
  topic: string;
  prompt?: string;
  agentId?: string;
}

// ==================== Widget Interaction Actions ====================

/** Widget Highlight — highlight an element in a widget iframe */
export interface WidgetHighlightAction extends ActionBase {
  type: 'widget_highlight';
  target: string; // CSS selector or element ID in the iframe
  content?: string; // Speech text to accompany the highlight
}

/** Widget SetState — set widget state (e.g., simulation variables) */
export interface WidgetSetStateAction extends ActionBase {
  type: 'widget_setState';
  state: Record<string, unknown>;
  content?: string; // Speech text to accompany the state change
}

/** Widget Annotation — add floating annotation to an element */
export interface WidgetAnnotationAction extends ActionBase {
  type: 'widget_annotation';
  target: string;
  content?: string;
}

/** Widget Reveal — reveal hidden content in widget */
export interface WidgetRevealAction extends ActionBase {
  type: 'widget_reveal';
  target: string;
  content?: string;
}

// ==================== Union type ====================

export type Action =
  | SpotlightAction
  | LaserAction
  | PlayVideoAction
  | SpeechAction
  | WbOpenAction
  | WbDrawTextAction
  | WbDrawShapeAction
  | WbDrawChartAction
  | WbDrawLatexAction
  | WbDrawTableAction
  | WbDrawLineAction
  | WbClearAction
  | WbDeleteAction
  | WbCloseAction
  | WbDrawCodeAction
  | WbEditCodeAction
  | DiscussionAction
  | WidgetHighlightAction
  | WidgetSetStateAction
  | WidgetAnnotationAction
  | WidgetRevealAction
  | AnnotateAction
  | RevealAction
  | PauseAction
  | ActivityAction
  | WbTransformAction
  | WbReferAction;

export type ActionType = Action['type'];

/** Action types that fire immediately without blocking */
export const FIRE_AND_FORGET_ACTIONS: ActionType[] = ['spotlight', 'laser', 'annotate', 'reveal'];

/** Action types that only work on slide scenes (require slide canvas elements) */
export const SLIDE_ONLY_ACTIONS: ActionType[] = ['spotlight', 'laser', 'annotate', 'reveal'];

/**
 * Action types that must complete before the next action runs.
 *
 * `wb_refer` is in none of the three lists: it is a board action, not a slide effect, and
 * it never makes playback wait.
 */
export const SYNC_ACTIONS: ActionType[] = [
  'speech',
  'play_video',
  'wb_open',
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_chart',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_draw_code',
  'wb_edit_code',
  'wb_clear',
  'wb_delete',
  'wb_close',
  'discussion',
  'widget_highlight',
  'widget_setState',
  'widget_annotation',
  'widget_reveal',
  // GTP DG5: an authored pause and an in-slide activity block the lecture until they end.
  'pause',
  'activity',
  // GTP DG4-L6 T3: a lecture board transform lands like a drawing.
  'wb_transform',
];

/** Frozen set of every valid {@link ActionType}, for cheap membership checks. */
export const ACTION_TYPES = [
  'spotlight',
  'laser',
  'play_video',
  'speech',
  'wb_open',
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_chart',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_draw_code',
  'wb_edit_code',
  'wb_clear',
  'wb_delete',
  'wb_close',
  'discussion',
  'widget_highlight',
  'widget_setState',
  'widget_annotation',
  'widget_reveal',
  'annotate',
  'reveal',
  'pause',
  'activity',
  'wb_transform',
  'wb_refer',
] as const satisfies readonly ActionType[];

// Compile-time exhaustiveness: every ActionType must appear in ACTION_TYPES.
// `satisfies` above proves the converse (each entry is a valid ActionType); this
// fails the build if the Action union gains a member the tuple is missing — so
// the validators never silently reject a valid, newly-added action type.
type _ActionTypesExhaustive = [ActionType] extends [(typeof ACTION_TYPES)[number]] ? true : never;
const _actionTypesExhaustive: _ActionTypesExhaustive = true;
void _actionTypesExhaustive;

/** Narrow an unknown value to a valid {@link ActionType}. Pure, no runtime deps. */
export function isActionType(value: unknown): value is ActionType {
  return typeof value === 'string' && (ACTION_TYPES as readonly string[]).includes(value);
}

// ==================== Canvas utility types (non-action) ====================

/**
 * Percentage-based geometry (0-100 coordinate system)
 * Used by spotlight/laser overlays for responsive positioning.
 */
export interface PercentageGeometry {
  x: number; // 0-100
  y: number; // 0-100
  w: number; // 0-100
  h: number; // 0-100
  centerX: number; // 0-100
  centerY: number; // 0-100
}
