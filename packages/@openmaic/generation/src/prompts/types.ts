/**
 * Simplified prompt system type definitions
 */

/** Prompt template identifier for generation-owned prompts. */
export type PromptId =
  | 'requirements-to-outlines'
  | 'slide-content'
  | 'quiz-content'
  | 'simulation-content'
  | 'diagram-content'
  | 'code-content'
  | 'game-content'
  | 'visualization3d-content'
  | 'procedural-skill-content'
  | 'slide-actions'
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
  /** GTP DG5 W1: in-slide participation (activity, pause) on the development version. */
  | 'slide-participation-v16'
  /** Challenge 2 (WB03–WB06): spotlight/laser target, annotate, reveal (no anchor). */
  | 'slide-visual-actions-v16';

/** Loaded prompt template. */
export interface LoadedPrompt {
  id: PromptId;
  systemPrompt: string;
  userPromptTemplate: string;
}

export type PromptVariableDefaults = Partial<Record<PromptId, Readonly<Record<string, unknown>>>>;
