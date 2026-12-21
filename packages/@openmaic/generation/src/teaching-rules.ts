import type { SlideContentRole } from '@openmaic/dsl';

import { contextBoundariesFor } from './context-boundaries.js';
import { isDevelopmentModelVersion } from './development-model.js';
import { flowInstructionsForRole } from './flow-role-instructions.js';
import type { GenerationLogger } from './logger.js';
import { buildSpokenScriptContext, classifySceneTransition } from './narration-script.js';
import type { SceneOutline } from './outline-types.js';
import { sacredTextVars, type SacredTextPromptContext } from './sacred-text-policy.js';
import type { SceneActionsOptions } from './scene-generator.js';
import { MAX_SCENE_SOURCE_CHARS, type buildSceneSourceContext } from './source-unit-context.js';
import { kafuoTeacherIdentityFor } from './teacher-identity.js';

/** The sacred-text variables of one scene: the quotes of the units it cites. */
export function sceneSacredVars(
  outline: SceneOutline,
  sacredText: SacredTextPromptContext | undefined,
): Record<string, unknown> {
  return sacredTextVars(sacredText, outline.sourceContentUnitIds ?? []);
}

/** Template variables for a scene's approved source text; empty when there is none. */
export function sceneSourceVars(
  outline: SceneOutline,
  context: ReturnType<typeof buildSceneSourceContext>,
  log: GenerationLogger,
): Record<string, unknown> {
  if (!context.hasSourceContext) return {};
  if (context.clippedUnitIds.length > 0) {
    log.warn(
      `Source text for "${outline.title}" exceeds ${MAX_SCENE_SOURCE_CHARS} characters; ${context.clippedUnitIds.length} cited unit(s) shown in part or not at all`,
    );
  }
  return { hasSourceContext: true, sourceContextText: context.sourceContextText };
}

/** Template variables for the spoken-language policy; empty when there is none. */
export function spokenLanguagePolicyVars(policy: string | undefined): Record<string, unknown> {
  if (!policy) return {};
  return {
    hasSpokenLanguagePolicy: true,
    spokenLanguagePolicy: policy,
    // The in-template register rule is replaced by the policy, never combined.
    legacyArabicRegisterRule: false,
  };
}

/** Template variables for the spoken-script policy; empty when there is none. */
export function spokenScriptVars(
  options: Pick<SceneActionsOptions, 'spokenScript' | 'ctx' | 'flowContext'>,
  outline: SceneOutline,
): Record<string, unknown> {
  if (!options.spokenScript) return {};
  const ctx = options.ctx;
  return {
    ...buildSpokenScriptContext(
      options.spokenScript,
      classifySceneTransition(outline, ctx),
      ctx?.previousSpeeches[0],
      // GTP DG2 C-DEC05 (R-6, R-7): the development Teaching Model's transition wording.
      isDevelopmentModelVersion(options.flowContext?.teachingModelVersion),
    ),
    // The shared policy replaces the slide template's own Arabic wording and
    // formula rules, never combined with them.
    legacyArabicRegisterRule: false,
    legacySpokenScriptRule: false,
  };
}

/**
 * ONE resolved Teaching Model Flow position (Module 3/4 W1 — plan §7.1.2). No
 * array, no index lookup: orchestration resolved WHICH entry this Scene
 * teaches at; the generator only renders it. The structural twin of the app's
 * flow-context shape — the package cannot import from `lib/`, exactly as
 * `TeachingStageRef` / `SceneSkillRef` / `TeachingSkillPolicy` are twinned in
 * `outline-types.ts`.
 */
export interface SceneFlowContext {
  teachingModelKey: string;
  teachingModelVersion: string;
  stageKey: string;
  flowIndex: number;
  instructions: string;
}

/**
 * One exact canonical Teaching Skill definition, pre-resolved server-side
 * (Module 2 W11). The ROLE (primary/supporting) is derived from the outline's
 * `teachingSkills` carrier at pairing time — definitions themselves are
 * role-free (plan §B.10: identity rides the outline, text rides this option).
 */
export interface ResolvedSkillDefinition {
  skillId: string;
  version: string;
  /** The resolved SKILL.md body for this exact immutable version. */
  definition: string;
}

export interface SceneSkillPromptContext {
  hasSkillContext: boolean;
  skillContextText: string;
}

const NO_SKILL_CONTEXT: SceneSkillPromptContext = { hasSkillContext: false, skillContextText: '' };

export interface SceneFlowPromptContext {
  hasFlowContext: boolean;
  flowContextText: string;
}

const NO_FLOW_CONTEXT: SceneFlowPromptContext = { hasFlowContext: false, flowContextText: '' };

/**
 * Render the ONE resolved Teaching Model Flow position (Module 3/4 W1,
 * TAE-RQ-009/005/012 — plan §7.1.2). Pure: takes the already-resolved context
 * and NOTHING else — no `SceneOutline`, no `teachingStage` read, no Flow array,
 * no index lookup. The generator consumes WHEN; it never resolves WHEN, and
 * this signature makes that architectural invariant structural. Absent
 * `flowContext` → `NO_FLOW_CONTEXT`, which is what keeps every non-governed
 * call site byte-identical.
 */
export function buildSceneFlowContext(
  flowContext: SceneFlowContext | undefined,
  options?: { role?: SlideContentRole },
): SceneFlowPromptContext {
  if (!flowContext) return NO_FLOW_CONTEXT;
  const instructions = options?.role
    ? flowInstructionsForRole(flowContext.instructions, options.role)
    : flowContext.instructions;
  return {
    hasFlowContext: true,
    flowContextText: [
      '## Teaching Model Flow Authority — WHEN this scene teaches (MANDATORY)',
      `Teaching Model: ${flowContext.teachingModelKey}@${flowContext.teachingModelVersion}`,
      `Flow position:  ${flowContext.stageKey} (position ${flowContext.flowIndex + 1})`,
      'Authoritative Flow Instructions for this position:',
      instructions,
      [
        'These instructions decide what this position teaches and when; they outrank',
        'every pedagogical default in this prompt, and within them the Teaching Skills',
        'below decide how it is taught. Generate Actions ONLY for this flow position. Do not',
        "teach another position's material, do not choose a different position, do not",
        'add or reorder positions, and do not emit Actions that navigate, advance,',
        'skip, re-enter, or select a flow position — the system owns ordering, not the',
        'Actions. Safety, source grounding, factual integrity, the language directive,',
        'valid element references, and the JSON output schema remain binding.',
      ].join('\n'),
    ].join('\n'),
  };
}

/**
 * Pair the outline's Teaching Skills carrier (identity) with the run's
 * pre-resolved definitions (text). Every prompt-assembly change downstream is
 * gated on the result being non-empty, which is what keeps the three non-Kafuo
 * call sites byte-identical: without `resolvedSkills` no block renders even
 * when a carrier is present.
 */
export function buildSceneSkillContext(
  outline: Pick<SceneOutline, 'teachingSkills'>,
  resolvedSkills: ResolvedSkillDefinition[] | undefined,
): SceneSkillPromptContext {
  const carrier = outline.teachingSkills;
  if (!resolvedSkills || resolvedSkills.length === 0) return NO_SKILL_CONTEXT;
  if (!carrier || (!carrier.primary && !(carrier.supporting && carrier.supporting.length > 0))) {
    return NO_SKILL_CONTEXT;
  }

  const find = (ref: { skillId: string; version: string }) =>
    resolvedSkills.find((skill) => skill.skillId === ref.skillId && skill.version === ref.version);

  const sections: string[] = [];
  if (carrier.primary) {
    const definition = find(carrier.primary);
    sections.push(
      `PRIMARY SKILL: ${carrier.primary.skillId}@${carrier.primary.version}\n\n${definition?.definition ?? '(definition was not supplied for this exact version)'}`,
    );
  }
  for (const ref of carrier.supporting ?? []) {
    const definition = find(ref);
    sections.push(
      `SUPPORTING SKILL: ${ref.skillId}@${ref.version} — a technique that supplements the primary strategy without replacing it. Use only the parts that fit this scene: it adds no scenes, projects, assessments or activities, never simulates learner answers or assumes understanding, and uses interaction methods (such as a teach-back cycle) only where this scene really has interaction.\n\n${definition?.definition ?? '(definition was not supplied for this exact version)'}`,
    );
  }
  if (sections.length === 0) return NO_SKILL_CONTEXT;
  return { hasSkillContext: true, skillContextText: sections.join('\n\n---\n\n') };
}

type TeachingRuleOptions = Pick<
  SceneActionsOptions,
  'ctx' | 'flowContext' | 'resolvedSkills' | 'sacredText' | 'spokenLanguagePolicy' | 'spokenScript'
> & { subjectCode?: string | null };

/** Teaching and source policy shared by the action and episode Writers. */
export function buildTeachingRuleVariables(
  outline: SceneOutline,
  options: TeachingRuleOptions,
  sourceContext: ReturnType<typeof buildSceneSourceContext>,
  log: GenerationLogger,
): Record<string, unknown> {
  const version = options.flowContext?.teachingModelVersion;
  const teacherIdentity = kafuoTeacherIdentityFor(version, options.subjectCode);

  return {
    ...(teacherIdentity
      ? {
          legacyNarratorIdentity: false,
          v16KafuoTeacherIdentity: true,
          kafuoTeacherIdentityText: teacherIdentity.core,
        }
      : {}),
    ...(isDevelopmentModelVersion(version)
      ? {
          v16TeachingNotFiller: true,
          v16TeachingIntent: true,
          v16ContextBoundaries: true,
          v16ContextBoundariesText: contextBoundariesFor(outline.contentRole),
        }
      : {}),
    ...spokenLanguagePolicyVars(options.spokenLanguagePolicy),
    ...spokenScriptVars(options, outline),
    ...buildSceneFlowContext(options.flowContext, { role: outline.contentRole }),
    ...buildSceneSkillContext(outline, options.resolvedSkills),
    ...sceneSourceVars(outline, sourceContext, log),
    ...sceneSacredVars(outline, options.sacredText),
  };
}
