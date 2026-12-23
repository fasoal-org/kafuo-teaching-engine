import type { PromptId } from './types.js';

export type { LoadedPrompt, PromptId, SnippetId } from './types.js';
export {
  buildPrompt,
  interpolateVariables,
  loadPrompt,
  loadSnippet,
  processConditionalBlocks,
  processSnippets,
} from './loader.js';

export const PROMPT_IDS = {
  REQUIREMENTS_TO_OUTLINES: 'requirements-to-outlines',
  WHITEBOARD_MATH_LESSON_PLANNER_V3: 'whiteboard-math-lesson-planner-v3',
  SLIDE_CONTENT: 'slide-content',
  QUIZ_CONTENT: 'quiz-content',
  SIMULATION_CONTENT: 'simulation-content',
  DIAGRAM_CONTENT: 'diagram-content',
  CODE_CONTENT: 'code-content',
  GAME_CONTENT: 'game-content',
  VISUALIZATION3D_CONTENT: 'visualization3d-content',
  PROCEDURAL_SKILL_CONTENT: 'procedural-skill-content',
  SLIDE_ACTIONS: 'slide-actions',
  WHITEBOARD_EPISODE: 'whiteboard-episode',
  SLIDE_ASSISTANCE: 'slide-assistance',
  QUIZ_ACTIONS: 'quiz-actions',
  INTERACTIVE_ACTIONS: 'interactive-actions',
  PBL_ACTIONS: 'pbl-actions',
} as const satisfies Record<string, PromptId>;
