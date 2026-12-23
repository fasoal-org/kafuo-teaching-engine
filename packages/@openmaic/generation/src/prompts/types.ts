/**
 * Simplified prompt system type definitions
 */

/** Prompt template identifier for generation-owned prompts. */
export type PromptId =
  | 'requirements-to-outlines'
  | 'whiteboard-math-lesson-planner-v3'
  | 'slide-content'
  | 'quiz-content'
  | 'simulation-content'
  | 'diagram-content'
  | 'code-content'
  | 'game-content'
  | 'visualization3d-content'
  | 'procedural-skill-content'
  | 'slide-actions'
  | 'whiteboard-episode'
  | 'slide-assistance'
  | 'quiz-actions'
  | 'interactive-actions'
  | 'pbl-actions';

/** Snippets referenced by generation-owned prompt templates. */
export type SnippetId =
  | 'json-output-rules'
  | 'image-instructions'
  | 'slide-classification-contract'
  | 'video-instructions'
  | 'media-safety-guidelines'
  | 'slide-image-instructions'
  | 'slide-generated-image-instructions'
  | 'slide-video-instructions'
  | 'spoken-language-policy'
  | 'sacred-text-policy'
  | 'sacred-text-short-line'
  | 'slide-whiteboard'
  | 'slide-whiteboard-v16'
  | 'teaching-mission'
  | 'teaching-single-voice'
  | 'teaching-speech-accuracy'
  | 'teaching-quality'
  | 'teaching-saudi-register'
  | 'teaching-continuity'
  | 'teaching-pacing'
  | 'teaching-self-review'
  | 'whiteboard-protocol-v1'
  | 'whiteboard-protocol-v1.1-widgets'
  | 'whiteboard-kafuo-visual'
  /** GTP DG5 W1: in-slide participation (activity, pause) on the development version. */
  | 'slide-participation-v16'
  /**
   * Challenge 2 (WB03–WB06): spotlight/laser target, annotate, reveal. GTP fix-plan V1.1
   * E3: sentence-first, with at most two quoted-words anchors per slide (the Teaching
   * Engine splits the narration there before TTS).
   */
  | 'slide-visual-actions-v16';

/** Loaded prompt template. */
export interface LoadedPrompt {
  id: PromptId;
  systemPrompt: string;
  userPromptTemplate: string;
}

export type PromptVariableDefaults = Partial<Record<PromptId, Readonly<Record<string, unknown>>>>;
