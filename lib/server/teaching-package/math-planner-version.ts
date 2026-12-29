/**
 * Which Planner prompt a mathematics whiteboard attempt plans with.
 *
 * Stored once on the attempt snapshot at admission, beside the instruction profile and the
 * board capability and independent of both: the profile says how the Writer teaches, this
 * label says which prompt drafts the outline. It is in no request, Flow or policy digest.
 *
 * - No label: today's Planner, byte for byte. That is the default of every new attempt
 *   until the switch below is set.
 * - A new label is written only when the request is known to be eligible: a whole lesson,
 *   governed by Teaching Skills, on the pair's instruction profile and on a board it was
 *   checked with. Anything else, or anything unknown at admission, leaves the attempt on
 *   today's Planner with no label and no refusal.
 * - A resumed attempt copies its failed predecessor's label, or its absence, with what the
 *   plan it takes over was made from: the quiz bindings, the guidance and the origins of the
 *   outlines.
 * - A labelled attempt never changes its Planner silently: a label this build does not know,
 *   or one whose lesson is no longer eligible, is a typed refusal before any model call.
 */
import { MATH_PLANNER_V3, requireMathPlannerInput } from '@openmaic/generation';

import type { Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';
import {
  effectiveWhiteboardProfile,
  episodeWhiteboardProfile,
  retainedWhiteboardProfile,
} from '@/lib/server/teaching-package/whiteboard-instruction-profile';
import type { GenerationInputSnapshot, TeachingFlowEntry } from '@/lib/types/teaching-package';

const log = createLogger('MathPlannerVersion');

/** The snapshot key. Also read by SQL in this module. */
export const MATH_PLANNER_VERSION_KEY = 'mathPlannerPromptVersion';

/** The operational switch. `baseline` or a Planner version this build knows. */
export const MATH_PLANNER_VERSION_ENV = 'KAFUO_MATH_PLANNER_PROMPT_VERSION';

export { mathPlannerPin } from '@/lib/server/teaching-package/math-planner-pin';

/** Off until the prompt experiment is approved. */
const ADMISSION_DEFAULT: string | null = null;

/** These profiles use the same V3 contract. The attempt pins its exact wording. */
export function supportsMathPlannerV3Profile(profile: unknown): boolean {
  return profile === 'math-board-32' || profile === 'math-board-33' || profile === 'math-board-34' || profile === 'math-board-35' || profile === 'math-board-36' || profile === 'math-board-37' || profile === 'math-board-38' || profile === 'math-board-39' || profile === 'math-board-40' || profile === 'math-board-41' || profile === 'math-board-42' || profile === 'math-board-43';
}

/**
 * The boards the pair runs on (plan §3 "Route decisions": "`math-board-32` profile with
 * compatible board capability"). `null` is a board with no capability label: "the board
 * exactly as it was" (`whiteboard-board-capability.ts`), which is the board the profile was
 * written on, with its one-episode checks and its native holds. `board-links-1` adds exact
 * sources of new work to that same profile and takes nothing from it.
 *
 * Written out, never read from the package's own table: a later capability is compatible
 * only when someone has checked it and added it here.
 */
export const MATH_PLANNER_BOARD_CAPABILITIES: readonly (string | null)[] = [null, 'board-links-1'];

/** The raw stored label decides. An unknown one is not the same as none. */
const boardIsCompatible = (label: unknown) =>
  MATH_PLANNER_BOARD_CAPABILITIES.includes(
    label === undefined || label === '' ? null : (label as string | null),
  );

/** The refusal code of a labelled attempt that can no longer plan with its own prompt. */
export const MATH_PLANNER_INELIGIBLE = 'MATH_PLANNER_INELIGIBLE';

/** The Planner a NEW eligible attempt is admitted on. A mistyped value selects none. */
export function admissionMathPlannerVersion(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const requested = env[MATH_PLANNER_VERSION_ENV]?.trim();
  if (!requested) return ADMISSION_DEFAULT;
  if (requested === 'baseline') return null;
  if (requested === MATH_PLANNER_V3) return requested;
  log.warn('MATH_PLANNER_VERSION_UNKNOWN', { source: 'switch' });
  return null;
}

/**
 * What a new attempt row carries: its label, or nothing. A resume inherits its predecessor's.
 * What the saved plan was made from comes along in the transaction that moves the plan, so a
 * resume that stops before it reads the lesson still leaves the next one a whole record. What
 * the failed attempt delivered stays with it: the new attempt has delivered nothing yet.
 */
export async function admittedMathPlanner(
  tx: Queryable,
  request: {
    tenantId: string;
    learningItem: { type: string };
    teachingModel: { key?: string | null; version?: string | null };
    teachingSkillsContract?: string | null;
    resumeFailedAttemptId?: string;
    resolvedTeachingMode?: string;
    subjectCode?: string | null;
    teachingFlow?: readonly TeachingFlowEntry[];
    learningObjectives?: readonly unknown[];
    bookStructure?: unknown;
    normalizedContentResource?: unknown;
  },
  /** The instruction profile the same admission stores. */
  profile: string | null,
  /** The board capability the same admission stores. */
  capability: string | null,
): Promise<
  Pick<
    GenerationInputSnapshot,
    | 'mathPlannerPromptVersion'
    | 'mathPlannerAssessment'
    | 'mathPlannerGuidance'
    | 'mathPlannerCounts'
  >
> {
  if (request.resumeFailedAttemptId) {
    const { rows } = await tx.query<{
      version: string | null;
      assessment: GenerationInputSnapshot['mathPlannerAssessment'] | null;
      guidance: GenerationInputSnapshot['mathPlannerGuidance'] | null;
      counts: GenerationInputSnapshot['mathPlannerCounts'] | null;
    }>(
      `SELECT input_snapshot->>'${MATH_PLANNER_VERSION_KEY}' AS version,
              input_snapshot->'mathPlannerAssessment' AS assessment,
              input_snapshot->'mathPlannerGuidance' AS guidance,
              input_snapshot->'mathPlannerCounts' AS counts
         FROM teaching_package_generation_attempts WHERE id = $1 AND tenant_id = $2`,
      [request.resumeFailedAttemptId, request.tenantId],
    );
    const { version, assessment, guidance, counts } = rows[0] ?? {};
    if (!version) return {};
    return {
      mathPlannerPromptVersion: version,
      ...(assessment && { mathPlannerAssessment: assessment }),
      ...(guidance && { mathPlannerGuidance: guidance }),
      ...(counts && { mathPlannerCounts: { ...counts, delivered: undefined } }),
    };
  }
  const version = admissionMathPlannerVersion();
  if (!version) return {};
  // The pair is filled from the lesson's objectives, its book map and its normalized content.
  // A request without one of them keeps today's route here, instead of being refused later.
  const hasLessonData =
    !!request.learningObjectives?.length &&
    !!request.bookStructure &&
    !!request.normalizedContentResource;
  // Then the profile's own rule: the model, MATH, the whiteboard, and a Flow that pins the
  // mathematics Skill, whose approved body resolves now.
  return request.learningItem.type === 'lesson' &&
    hasLessonData &&
    request.teachingSkillsContract &&
    boardIsCompatible(capability) &&
    supportsMathPlannerV3Profile(profile) &&
    effectiveWhiteboardProfile(profile, {
      teachingModel: request.teachingModel,
      subjectCode: request.subjectCode,
      teachingMode: request.resolvedTeachingMode,
      teachingFlow: request.teachingFlow,
    })
    ? { mathPlannerPromptVersion: version }
    : {};
}

export interface MathPlannerScope {
  /** The item the attempt was admitted for. The pair plans a whole lesson only. */
  learningItemType: string | null | undefined;
  /** The attempt's governance marker. Blank or absent: the lesson has no governed Skills. */
  teachingSkillsContract: string | null | undefined;
  teachingModel: { key?: string | null; version?: string | null };
  subjectCode: string | null | undefined;
  /** The resolved board mode. */
  teachingMode: string | null | undefined;
  teachingFlow: readonly TeachingFlowEntry[] | null | undefined;
  /**
   * The capability label as stored on the attempt, never the reading of it
   * (`retainedWhiteboardBoardCapability` turns an unknown label into none).
   */
  boardCapability: unknown;
}

export type MathPlannerRefusal =
  | 'unknown_version'
  | 'learning_item'
  | 'governance'
  | 'instruction_profile'
  | 'board_capability';

function refusalOf(
  label: unknown,
  profile: unknown,
  scope: MathPlannerScope,
): MathPlannerRefusal | null {
  if (label !== MATH_PLANNER_V3) return 'unknown_version';
  if (scope.learningItemType !== 'lesson') return 'learning_item';
  if (!scope.teachingSkillsContract) return 'governance';
  if (!supportsMathPlannerV3Profile(retainedWhiteboardProfile(profile, scope))) {
    return 'instruction_profile';
  }
  return boardIsCompatible(scope.boardCapability) ? null : 'board_capability';
}

/**
 * The Planner an attempt runs on, from what it retained and nothing else, so a first run, a
 * resume and a correction agree. `refusal` is set for a labelled attempt that cannot honour
 * its label: running today's Planner instead would mix two prompts under one attempt. The
 * approved Skill body is checked by {@link requireMathPlannerDefinitions}, from the
 * definitions the run really resolved.
 */
export function retainedMathPlannerVersion(
  label: unknown,
  profile: unknown,
  scope: MathPlannerScope,
): { version?: string; refusal?: MathPlannerRefusal } {
  if (label === undefined || label === null || label === '') return {};
  const refusal = refusalOf(label, profile, scope);
  if (!refusal) return { version: MATH_PLANNER_V3 };
  log.warn(MATH_PLANNER_INELIGIBLE, { reason: refusal });
  return { refusal };
}

/**
 * Stop a V3 run whose resolved Skills are not the ones the pair was written for: the pinned
 * mathematics Skill with its approved body. Called on every path of a V3 run, a fresh plan, a
 * resumed plan and resumed Scenes alike, before any model call: a saved plan does not prove
 * that the definitions its Scenes would be written with are still the same. Definitions that
 * could not be resolved are not proof either.
 */
export function requireMathPlannerDefinitions(run: {
  /** The instruction profile the attempt retained. */
  profile: string | null | undefined;
  teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  subjectCode: string | null | undefined;
  /** What `resolveFlowSkillPolicies` gave this run. */
  definitions: Parameters<typeof episodeWhiteboardProfile>[1]['resolvedSkills'];
}): void {
  requireMathPlannerInput(
    supportsMathPlannerV3Profile(
      episodeWhiteboardProfile(run.profile, {
        teachingModelKey: run.teachingModel?.key,
        teachingModelVersion: run.teachingModel?.version,
        subjectCode: run.subjectCode,
        resolvedSkills: run.definitions,
      }),
    ),
    'whiteboardInstructionProfile',
    'the lesson no longer runs on the instruction profile the pair belongs to',
  );
}
