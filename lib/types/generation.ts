/**
 * Generation Types - Two-Stage Content Generation System
 *
 * Stage 1: User requirements + documents → Scene Outlines (per-page)
 * Stage 2: Scene Outlines → Full Scenes (slide/quiz/interactive/pbl with actions)
 */

import type { SceneOutline as PlannerSceneOutline } from '@openmaic/generation';
import type { ActionType } from './action';
import type { MediaGenerationRequest } from '@/lib/media/types';

// ==================== PDF Image Types ====================

/**
 * Image extracted from PDF with metadata
 */
export interface PdfImage {
  id: string; // e.g., "img_1", "img_2"
  src: string; // base64 data URL (empty when stored in IndexedDB)
  pageNumber: number; // Page number in PDF
  description?: string; // Optional description for AI context
  storageId?: string; // Reference to IndexedDB (session_xxx_img_1)
  /**
   * Pool asset id of the image bytes. Present on server-backed deployments
   * (RFC #1153 part 2 B): the extracted images are pool assets, so generation
   * is fed by id and no IndexedDB bytes are materialized. Browser-backed
   * images carry `storageId` instead — never both.
   */
  assetId?: string; // Allocated asset-pool id (server-backed transport)
  width?: number; // Image width (px or normalized)
  height?: number; // Image height (px or normalized)
  originalId?: string; // ID assigned by the extractor before bundle-level normalization
  sourceDocumentId?: string; // DocumentBundle source ID
  sourceDocumentName?: string; // Original source filename for citation back to material
  sourceDocumentOrder?: number; // Upload order in the bundle
  visionPriority?: number; // Higher values are attached first when vision budget is limited
  sourceContentUnitIds?: string[];
  sourceBlockIds?: string[];
  sourceRole?: string;
  caption?: string;
  figureLabel?: string;
  providerVisualId?: string;
}

/**
 * Image mapping for post-processing: image_id → base64 URL
 */
export type ImageMapping = Record<string, string>;

export interface SelectedCourseMaterial {
  id: string;
  file: File;
  name: string;
  size: number;
  lastModified: number;
  type: string;
  order: number;
  /** Allocated asset-pool id once the file has been ingested (part 0). */
  assetId?: string;
  /**
   * SHA-256 of the file bytes, computed at upload time. This is the stable
   * half of the extraction-cache key: two uploads of the same bytes get
   * different allocated asset ids but the same digest (part 1).
   */
  contentDigest?: string;
}

export interface SessionDocumentSource {
  id: string;
  name: string;
  size: number;
  lastModified?: number;
  mimeType?: string;
  order: number;
  storageKey: string;
  /**
   * Allocated asset-pool id for this source. New sessions write it; legacy
   * sessions carry only `storageKey` and keep working (back-compat).
   */
  assetId?: string;
  /**
   * SHA-256 of the source bytes, computed at upload time. Together with the
   * extractor identity it keys the extraction derivation cache (part 1);
   * legacy sessions predating the digest carry only `storageKey`.
   */
  contentDigest?: string;
  providerId?: string;
}

// ==================== Stage 1 Input ====================

export interface UploadedDocument {
  id: string;
  name: string; // Original filename
  type: 'pdf' | 'docx' | 'pptx' | 'txt' | 'md' | 'image' | 'other';
  size: number; // Bytes
  uploadedAt: Date;
  contentSummary?: string; // Placeholder for parsing
  extractedTopics?: string[]; // Placeholder for parsing
  pageCount?: number;
  storageRef?: string;
}

/**
 * Simplified user requirements for course generation
 * All details (topic, duration, style, etc.) should be included in the requirement text
 */
export interface UserRequirements {
  requirement: string; // Single free-form text for all user input
  userNickname?: string; // Student nickname for personalization
  userBio?: string; // Student background for personalization
  webSearch?: boolean; // Enable web search for richer context
  interactiveMode?: boolean; // Enable Interactive Mode for interactive-first generation
  taskEngineMode?: boolean; // Enable vocational task-engine generation path
}

// ==================== Stage 1 Output: Scene Outlines (Simplified) ====================

/**
 * Widget outline configuration for interactive scenes
 * Unified for both normal and ultra modes
 */
export interface WidgetOutline {
  // Common field
  concept?: string;

  // Type-specific fields
  keyVariables?: string[]; // simulation
  diagramType?: 'flowchart' | 'mindmap' | 'hierarchy' | 'system'; // diagram
  language?: 'python' | 'javascript' | 'typescript' | 'java' | 'cpp'; // code
  gameType?: 'quiz' | 'puzzle' | 'strategy' | 'card' | 'action'; // game
  visualizationType?: 'molecular' | 'solar' | 'anatomy' | 'geometry' | 'physics' | 'custom'; // visualization3d
  objects?: string[]; // visualization3d
  interactions?: string[]; // visualization3d
  procedureType?: 'repair' | 'assembly' | 'inspection' | 'operation' | 'custom'; // procedural-skill
  task?: string; // procedural-skill - task to perform
  tools?: string[]; // procedural-skill - tools or materials involved
  steps?: string[]; // procedural-skill - ordered procedure steps
  successCriteria?: string[]; // procedural-skill - checks for completion
  errorConsequences?: string[]; // procedural-skill - consequences for unsafe or incorrect actions
  challenge?: string; // game - description of what player does
  playerControls?: string[]; // game - what player controls
  nodeCount?: number; // diagram - approximate node count
  nodes?: Array<{
    id: string;
    label: string;
    parentId?: string;
    icon?: string;
    details?: string;
  }>; // diagram - prescribed nodes and optional hierarchy
  challengeType?: string; // code - type of coding challenge
}

/**
 * Simplified scene outline
 * Gives AI more freedom, only requiring intent description and key points
 */
import type { SceneTeachingSkills, TeachingStageRef } from '@/lib/types/teaching-package';
import type { SlideAssistance, SlideContentKind, SlideContentRole, SlideType } from '@openmaic/dsl';

export interface SceneOutline extends Pick<
  PlannerSceneOutline,
  | 'type'
  | 'teachingRole'
  | 'narrationBeats'
  | 'pacing'
  | 'boardNeeds'
  | 'cameraNeeds'
  | 'sourceFigureIds'
  | 'predecessorEpisodeIds'
  | 'prerequisiteQuizOutlineIds'
  | 'transition'
> {
  id: string;
  title: string;
  description: string; // 1-2 sentences describing the purpose
  keyPoints: string[]; // 3-5 core key points
  // g5.v13 only (W3, decision D-4): supporting facts the teacher must say in narration
  // without rendering on the slide canvas. Never rendered by the slide writer.
  narrationPoints?: string[];
  teachingObjective?: string;
  estimatedDuration?: number; // seconds
  order: number;
  languageNote?: string; // LLM-inferred language note for this scene
  // Planned slide classification, decided at outline generation by pedagogical
  // intent: the intended `Slide.type`, the pedagogical `contentRole`, and the
  // role's `contentKind` (explanation / activity / practice only). Every newly
  // generated `slide` outline carries them (the outline generator rejects a
  // response that does not); never present on quiz/interactive/pbl outlines.
  // Optional so outlines persisted before the classification existed still
  // load — absence there means "unclassified", never a default.
  slideType?: SlideType;
  contentRole?: SlideContentRole;
  contentKind?: SlideContentKind;
  // Planner-only plan for the slide's on-demand assistance (what the hint /
  // help / full explanation should convey). Slide outlines only, beside
  // `practice` / `check_understanding`; required for `practice`/`independent`.
  // Never rendered and never an input to canvas or narration generation — the
  // solution path lives here, not in `description` / `keyPoints`.
  assistancePlan?: { hint?: string; help?: string; explanation?: string };
  // Planner-only visual plan of a slide (`image` / `native` / `omitted` with a
  // reason) — the same field the generation package plans and validates.
  visualPlan?: import('@openmaic/generation').VisualPlan;
  // Teaching Skills assignment + instructional classification (Module 2 W9
  // carrier, populated by W10's generation-time selection). Absent on legacy
  // and non-governed runs — that absence is explicit, never fabricated.
  teachingSkills?: SceneTeachingSkills;
  // Kafuo Teaching Model Flow identity — copied exactly from outline to scene,
  // never derived from title/type/order (Kafuo integration FRD §11.2).
  teachingStage?: TeachingStageRef;
  sourceContentUnitIds?: string[];
  sourceBlockIds?: string[];
  // Suggested image IDs (from PDF-extracted images)
  suggestedImageIds?: string[]; // e.g., ["img_1", "img_3"]
  // Planner-only teaching note per selected image (what it shows, what to notice)
  imagePlans?: import('@openmaic/generation').ImagePlan[];
  // AI-generated media requests (when PDF images are insufficient)
  mediaGenerations?: MediaGenerationRequest[]; // e.g., [{ type: 'image', prompt: '...', elementId: 'gen_img_1' }]
  // Quiz-specific config
  quizConfig?: {
    questionCount: number;
    difficulty: 'easy' | 'medium' | 'hard';
    questionTypes: ('single' | 'multiple' | 'text')[];
  };
  /**
   * @deprecated Use widgetType + widgetOutline instead
   * Legacy interactive config - kept for backward compatibility only
   */
  interactiveConfig?: {
    conceptName: string;
    conceptOverview: string;
    designIdea: string;
    subject?: string;
  };
  // PBL-specific config
  pblConfig?: {
    projectTopic: string;
    projectDescription: string;
    targetSkills: string[];
    issueCount?: number;
    /** Opt into role-play scenario planning on top of the standard PBL v2 structure. */
    scenarioRoleplay?: boolean;
    /** Optional scenario brief used only when scenarioRoleplay is true. */
    scenarioBrief?: string;
  };
  // Widget fields (required for type === 'interactive' in unified mode)
  widgetType?: WidgetType;
  widgetOutline?: WidgetOutline;
  /**
   * g5.v12 only (critical items 27 Nov 2026, QZ-2, decision A-32): this check quiz was
   * dropped as a Scene because no key could be verified by code after its one
   * regeneration. It stays in the plan, marked, so the exact-flow gate lets its position
   * be empty and the drop stays visible. Never set on any other model.
   */
  checkQuizDropped?: { reason: 'unverified_answer_key'; sceneId: string };
  /**
   * g5.v12 only (fact coverage, 28 Nov 2026): the units of this check quiz's lesson part
   * whose printed facts no verified question of it tests (QUIZ_UNIT_NOT_TESTED) after its
   * one regeneration. A record for the run and the reviewer, never a gate.
   */
  checkQuizUntested?: string[];
  /**
   * g5.v12 only (fact coverage, the written slide): the printed facts this teaching slide's
   * plan named and its written canvas still leaves out after the one regeneration, as
   * `{ unitId, fact }`. A record for the run, never a gate. Never set on any other model.
   */
  writtenFactsDropped?: Array<{ unitId: string; fact: string }>;
}

// ==================== Stage 3 Output: Generated Content ====================

import type { PPTElement, SlideBackground } from '@openmaic/dsl';
import type { QuizQuestion } from './stage';

/**
 * AI-generated slide content
 */
export interface GeneratedSlideContent {
  elements: PPTElement[];
  background?: SlideBackground;
  remark?: string;
  // On-demand assistance authored separately from the canvas; the scene
  // builder places it on `SlideContent.assistance` for roles that allow it.
  assistance?: SlideAssistance;
}

/**
 * AI-generated quiz content
 */
export interface GeneratedQuizContent {
  questions: QuizQuestion[];
}

// ==================== PBL Generation Types ====================

import type { PBLProjectV2 } from '@/lib/pbl/v2/types';

/**
 * AI-generated PBL content.
 *
 * PBL generation produces only the v2 project payload.
 */
export interface GeneratedPBLContent {
  projectV2: PBLProjectV2;
}

// ==================== Interactive Generation Types ====================

import type { WidgetConfig, WidgetType } from './widgets';

/**
 * Scientific model output from scientific modeling stage
 */
export interface ScientificModel {
  core_formulas: string[];
  mechanism: string[];
  constraints: string[];
  forbidden_errors: string[];
}

/**
 * AI-generated interactive content
 */
export interface GeneratedInteractiveContent {
  html: string;
  scientificModel?: ScientificModel;
  widgetType?: WidgetType;
  widgetConfig?: WidgetConfig;
}

// ==================== Legacy Types (for compatibility) ====================

export interface SuggestedSlideElement {
  type: 'text' | 'image' | 'shape' | 'chart' | 'latex' | 'line';
  purpose: 'title' | 'subtitle' | 'content' | 'example' | 'diagram' | 'formula' | 'highlight';
  contentHint: string;
  position?: 'top' | 'center' | 'bottom' | 'left' | 'right';
  chartType?: 'bar' | 'line' | 'pie' | 'radar';
  textOutline?: string[];
}

export interface SuggestedQuizQuestion {
  type: 'single' | 'multiple' | 'short_answer';
  questionOutline: string;
  suggestedOptions?: string[];
  targetConceptId?: string;
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface SuggestedAction {
  type: ActionType;
  description: string;
  timing?: 'start' | 'middle' | 'end' | 'after-content';
}
