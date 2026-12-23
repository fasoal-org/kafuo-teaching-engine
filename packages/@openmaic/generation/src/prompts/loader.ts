/**
 * Prompt loader for packaged Markdown templates and snippets.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoadedPrompt, PromptId, PromptVariableDefaults, SnippetId } from './types.js';

// `src/prompts` and `dist/prompts` have the same depth below the package root.
// Resolve from this module's URL via path operations so app bundlers do not
// mistake the Markdown directory for a statically imported module asset.
const DEFAULT_PROMPTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Experiment C5.5 (owner, 1 Dec 2026): on g5.v13 the planner no longer returns
 * `languageDirective`, `id`, `order`, `teachingStage` or `teachingSkills` — the code fills
 * them — and `buildOutlinePrompt` passes these variables to say so in the planner's
 * templates. Their DEFAULTS are today's lines, word for word: a builder that passes none of
 * them (a direct `buildPrompt` caller, every Teaching Model before g5.v13) renders exactly
 * the prompt of before. `buildOutlinePrompt` reads them too, for the one partial case (a
 * flow position whose Skill the code cannot fill).
 */
export const OUTLINE_PLAN_FIELD_TODAY = {
  topLevelKeyCount: 'three',
  languageDirectiveKeysRule:
    'Never omit \`languageDirective\` or \`courseTitle\`. All three keys are required.',
  finalShapeReminder:
    'your entire response must be a JSON **object** with exactly three top-level keys — \`languageDirective\` (string), \`courseTitle\` (string, ≤30 chars, in the teaching language), and \`outlines\` (array).',
  teachingStageRule:
    'Every scene outline MUST carry a \`teachingStage\` object: \`{ "key": <string>, "flowIndex": <number> }\`, where \`key\` is the \`stage\` value and \`flowIndex\` is the zero-based position copied **exactly** from the list above.',
  teachingStageReminder:
    'every outline carries \`teachingStage: { key, flowIndex }\` copied exactly from the flow list; ',
  teachingStageRow:
    '| teachingStage     | object                   | ✅       | \`{ key, flowIndex }\` copied exactly from the authoritative Teaching Model Flow                    |\n',
  teachingStageSentence:
    'Every outline carries \`teachingStage: { "key": <stage>, "flowIndex": <index> }\` copied exactly from this list; ',
  teachingStageExample:
    '\nExample outline field: \`"teachingStage": { "key": "lesson_introduction", "flowIndex": 0 }\`\n',
  teachingSkillsRule:
    'Every **instructional** outline carries exactly one \`primary\` \`{ "skillId", "version" }\` from its position\'s permitted Skills, plus intentional \`0..N\` \`supporting\` refs from the same permitted set. ',
  teachingSkillsRow:
    '| teachingSkills    | object                   | ✅ (instructional) | \`classification\` + one permitted \`primary\` \`{skillId, version}\` + intentional \`supporting\` refs |\n',
  teachingSkillsExample:
    ',\n      "teachingSkills": { "classification": "instructional", "primary": { "skillId": "feynman-learning", "version": "v1" } }',
  teachingSkillsExampleQuiz:
    '\n      "teachingSkills": { "classification": "instructional", "primary": { "skillId": "feynman-learning", "version": "v1" }, "supporting": [{ "skillId": "social-emotional-learning", "version": "v1" }] },',
  teachingSkillsExampleMinimum:
    ',\n  "teachingSkills": { "classification": "instructional", "primary": { "skillId": "feynman-learning", "version": "v1" } }',
  teachingSkillsReminder:
    '\n\n**Teaching Skills on every outline:** each instructional outline carries \`teachingSkills.classification: "instructional"\`, exactly one permitted \`primary\` \`{ "skillId", "version" }\` copied exactly from its flow position\'s policy table, and any intentional \`supporting\` refs. A genuinely structural, non-pedagogical outline instead carries \`"classification": "non-instructional"\` and NO primary — never a fake Skill, never because a Skill was merely absent, and never decided by scene type. Required Skills are honored exactly as scoped; preferred Skills guide but never bind.',
  teachingSkillsSection:
    '\n### Teaching Skill Selection\n\nEvery outline you return MUST carry \`teachingSkills\`: \`"classification"\` set to \`"instructional"\` or \`"non-instructional"\` by the outline\'s actual pedagogical purpose (never by scene type, never by Skill absence), and when instructional, exactly one \`primary: { "skillId": "<id>", "version": "<version>" }\` plus any intentional \`supporting\` refs — every ref copied exactly from that flow position\'s permitted Skills in the system prompt\'s policy table.\n\nExample outline field: \`"teachingSkills": { "classification": "instructional", "primary": { "skillId": "feynman-learning", "version": "v1" } }\`\n',
} as const;

/** Presentation words for shared teaching-rule snippets used by the slide Writer. */
export const SLIDE_TEACHING_WORDING = {
  teachingSurface: 'slide',
  teachingUnit: 'slide',
  teachingContinuityUnit: 'page',
  teachingFocusCheck: 'points at the element it is speaking about',
} as const;

const PROMPT_VARIABLE_DEFAULTS = {
  // The in-template Arabic register rule renders unless a server spoken-language
  // policy replaces it (`spokenLanguagePolicyVars`).
  // Likewise its Arabic spoken-formula rules, unless the shared spoken-script
  // policy replaces them (`spokenScriptVars`).
  // GTP DG2-WP2: the narrator's identity line renders unless a version with its own Kafuo
  // teacher identity (g5.v16) replaces it.
  'slide-actions': {
    ...SLIDE_TEACHING_WORDING,
    legacyArabicRegisterRule: true,
    legacySpokenScriptRule: true,
    legacyNarratorIdentity: true,
  },
  'whiteboard-episode': {
    teachingSurface: 'whiteboard',
    historicalNarrator: true,
    teachingUnit: 'episode',
    teachingContinuityUnit: 'episode',
    teachingFocusCheck: 'refers to the board object it is speaking about',
    legacyArabicRegisterRule: true,
    legacySpokenScriptRule: true,
    legacyNarratorIdentity: true,
    // The standard wording renders unless a mathematics whiteboard instruction
    // profile replaces it (`whiteboardTeaching`). Recovery inputs never set it.
    mathBoardStandard: true,
    originalBoardActions: true,
    // Writes and equations take coordinates unless a relational profile places them.
    coordinateBoard: true,
    legacyEffects: true,
    legacyFormulaParts: true,
    boardImagePointing:
      'Point to the whole image and name its parts aloud. Never use focus if the geometry is uncertain.',
    placedSampleEffect: '{"op":"spotlight","target":"slope_title"}',
    coordinateBlocks: true,
    episodeContextLocation: 'the user message',
    includeGuideSupport: true,
  },
  'pbl-actions': {
    projectSummary:
      '(No generated milestones are available; introduce the project topic without inventing any.)',
  },
  // The opener's objectives and big-idea rules render unless a g5.v12 run replaces them
  // (`bookPartPlacement`, Wave 2 W2.5): every other caller keeps them byte for byte.
  // Experiment C5.5 (g5.v13): the lines that ask the model to return what the code fills
  // render as before unless `buildOutlinePrompt` says otherwise (see OUTLINE_PLAN_FIELD_TODAY).
  'requirements-to-outlines': {
    standardOpener: true,
    // The whiteboard Planner's standard wording, unless a profile replaces it.
    standardBoardPlanner: true,
    planIdsAsked: true,
    languageDirectiveAsked: true,
    ...OUTLINE_PLAN_FIELD_TODAY,
  },
} satisfies PromptVariableDefaults;

function isMissingFileError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/**
 * Load a packaged prompt asset that is resolved in TypeScript rather than via
 * `{{snippet:…}}` (e.g. the per-role guidance under `snippets/slide-roles/`).
 * `relativePath` is relative to the package's prompt root.
 */
export function loadPromptAsset(
  relativePath: string,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): string {
  return readFileSync(join(promptsDir, relativePath), 'utf-8').trim();
}

/** The exact bytes of a packaged asset, for a value that is pinned by its digest. */
export function readPromptAssetBytes(
  relativePath: string,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): Buffer {
  return readFileSync(join(promptsDir, relativePath));
}

/** Load a snippet by ID. */
export function loadSnippet(
  snippetId: SnippetId,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): string {
  const snippetPath = join(promptsDir, 'snippets', `${snippetId}.md`);

  try {
    return readFileSync(snippetPath, 'utf-8').trim();
  } catch {
    // Fail loud rather than silently shipping `{{snippet:foo}}` to the model.
    throw new Error(`Snippet not found: ${snippetId}`);
  }
}

/** Replace snippet includes with their file content. */
export function processSnippets(
  template: string,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): string {
  return template.replace(/\{\{snippet:(\w[\w.-]*)\}\}/g, (_, snippetId) => {
    return loadSnippet(snippetId as SnippetId, promptsDir);
  });
}

/** Include or remove non-nested conditional blocks according to truthiness. */
export function processConditionalBlocks(
  template: string,
  conditions: Record<string, unknown>,
): string {
  return template.replace(
    /\{\{#if (\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_, conditionName: string, content: string) => {
      return conditions[conditionName] ? content : '';
    },
  );
}

const WHITEBOARD_OUTLINE_SECTION = '\n<!-- whiteboard-outline -->\n';

/** The Planner stores its two modes in parallel sections of the same template. */
function selectOutlineSection(
  source: string,
  promptId: PromptId,
  whiteboardPlanner: boolean,
): string {
  if (promptId !== 'requirements-to-outlines') return source;
  const boundary = source.indexOf(WHITEBOARD_OUTLINE_SECTION);
  if (!whiteboardPlanner) return boundary === -1 ? source : source.slice(0, boundary);
  if (boundary === -1) throw new Error('Whiteboard outline template section not found');
  return source.slice(boundary + WHITEBOARD_OUTLINE_SECTION.length);
}

/** Load a prompt by ID. */
export function loadPrompt(
  promptId: PromptId,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
  whiteboardPlanner = false,
): LoadedPrompt | null {
  const promptDir = join(promptsDir, 'templates', promptId);
  const systemPath = join(promptDir, 'system.md');
  let systemPrompt: string;

  try {
    systemPrompt = selectOutlineSection(
      readFileSync(systemPath, 'utf-8'),
      promptId,
      whiteboardPlanner,
    ).trim();
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  systemPrompt = processSnippets(systemPrompt, promptsDir);

  const userPath = join(promptDir, 'user.md');
  let userPromptTemplate = '';
  try {
    userPromptTemplate = selectOutlineSection(
      readFileSync(userPath, 'utf-8'),
      promptId,
      whiteboardPlanner,
    ).trim();
  } catch (error) {
    // user.md is optional, but only when it is genuinely absent.
    if (!isMissingFileError(error)) throw error;
  }
  userPromptTemplate = processSnippets(userPromptTemplate, promptsDir);

  return {
    id: promptId,
    systemPrompt,
    userPromptTemplate,
  };
}

/** Replace camelCase or snake_case placeholders with supplied values. */
export function interpolateVariables(template: string, variables: Record<string, unknown>): string {
  // `\w+` leaves kebab-case placeholders untouched by design.
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    const value = variables[key];
    if (value === undefined) return match;
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
  });
}

function applyPromptVariableDefaults(
  promptId: PromptId,
  variables: Record<string, unknown>,
): Record<string, unknown> {
  const defaults = PROMPT_VARIABLE_DEFAULTS[promptId as keyof typeof PROMPT_VARIABLE_DEFAULTS];
  if (!defaults) return variables;

  const resolved = { ...variables };
  // The flat template syntax cannot nest the case and language conditions.
  // Unselected whiteboard callers (including R2 recovery) see every case.
  if (promptId === 'whiteboard-episode') {
    resolved.physicsExamples ??= variables.arabicNarration;
    resolved.decimalExample ??= resolved.physicsExamples;
    for (const name of ['Opening', 'NewTopic', 'Continuation', 'Worked', 'Practice', 'Summary']) {
      resolved['post' + name] ??= true;
      resolved['sample' + name] ??= variables.saudiExamples;
    }
    resolved.postExamples ??= variables.saudiExamples;
    // Only explicit historical inputs reconstruct the register-specific humor.
    resolved.saudiClassroomStandard ??= variables.historicalSaudiPolicy;
  }
  for (const [key, value] of Object.entries(defaults)) {
    if (resolved[key] === undefined) resolved[key] = value;
  }
  return resolved;
}

/**
 * Build a complete prompt in this order: snippets, conditionals, variables.
 */
export function buildPrompt(
  promptId: PromptId,
  variables: Record<string, unknown>,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): { system: string; user: string } | null {
  const prompt = loadPrompt(promptId, promptsDir, variables.whiteboardPlanner === true);
  if (!prompt) return null;
  return renderPrompt(prompt, variables);
}

export function renderPrompt(prompt: LoadedPrompt, variables: Record<string, unknown>) {
  const resolvedVariables = applyPromptVariableDefaults(prompt.id, variables);

  return {
    system: interpolateVariables(
      processConditionalBlocks(prompt.systemPrompt, resolvedVariables),
      resolvedVariables,
    ),
    user: interpolateVariables(
      processConditionalBlocks(prompt.userPromptTemplate, resolvedVariables),
      resolvedVariables,
    ),
  };
}
