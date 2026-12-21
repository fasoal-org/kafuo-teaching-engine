/**
 * The mathematics whiteboard instruction profile of a generation attempt.
 *
 * An internal compatibility label, stored once on the attempt snapshot at
 * admission (`whiteboardInstructionProfile`). It is not a Teaching Model
 * version and not a Skill version, and the Backend never sees it. It is not
 * part of the request digest, the Flow digest, the recovery scope or the
 * Skill policy digest, so no existing key changes.
 *
 * - No label: the instructions as they were before any profile, byte for byte.
 * - A resumed attempt copies its failed predecessor's label, or its absence.
 * - An unknown label reads as no label. It is logged and never an error.
 * - A label only has an effect on a mathematics, g5.v16, whiteboard attempt.
 */
import { createHash } from 'node:crypto';

import { whiteboardInstructionFeatures } from '@openmaic/generation';

import type { Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';
import { resolveCanonicalSkillVersion } from '@/lib/server/agent-runtime/canonical-skills';
import { skillsDir } from '@/lib/server/agent-runtime/skills';
import { skillRefsInPolicy } from '@/lib/server/teaching-package/skill-policy';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';

const log = createLogger('WhiteboardInstructionProfile');

/** The snapshot key. Also read by SQL in this module. */
export const WHITEBOARD_INSTRUCTION_PROFILE_KEY = 'whiteboardInstructionProfile';

/** The operational switch. `baseline` or a profile this build knows. */
export const WHITEBOARD_INSTRUCTION_PROFILE_ENV = 'WHITEBOARD_INSTRUCTION_PROFILE';

/**
 * New attempts take this profile when the switch is not set. Null is the baseline.
 * Set the switch to `baseline`, or to an earlier profile, to admit new attempts on
 * that one instead. An attempt already admitted keeps its own label either way.
 */
const ADMISSION_DEFAULT: string | null = 'math-board-12';

/**
 * The profile a NEW attempt is admitted on. The switch can select the baseline
 * or a known profile only. Any other value admits on the baseline: a mistyped
 * rollback must never select instructions by accident.
 */
export function admissionWhiteboardProfile(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const requested = env[WHITEBOARD_INSTRUCTION_PROFILE_ENV]?.trim();
  if (!requested) return ADMISSION_DEFAULT;
  if (requested === 'baseline') return null;
  if (whiteboardInstructionFeatures(requested)) return requested;
  log.warn('WB_INSTRUCTION_PROFILE_UNKNOWN', { source: 'switch' });
  return null;
}

/**
 * The label a new attempt row carries. A resume inherits its failed
 * predecessor's label, or its absence, whatever the current default is.
 */
export async function admittedWhiteboardProfile(
  tx: Queryable,
  request: {
    tenantId: string;
    teachingModel: { key?: string | null; version?: string | null };
    resumeFailedAttemptId?: string;
    teachingMode?: string;
    resolvedTeachingMode?: string;
  },
): Promise<string | null> {
  if (request.resumeFailedAttemptId) {
    const { rows } = await tx.query<{ profile: string | null }>(
      `SELECT input_snapshot->>'${WHITEBOARD_INSTRUCTION_PROFILE_KEY}' AS profile
         FROM teaching_package_generation_attempts WHERE id = $1 AND tenant_id = $2`,
      [request.resumeFailedAttemptId, request.tenantId],
    );
    return rows[0]?.profile ?? null;
  }
  // Only the development model can use a profile, and never a slide lesson.
  // The subject is checked where the label is read.
  if (request.teachingModel.key !== 'g5' || request.teachingModel.version !== 'g5.v16') return null;
  if ((request.resolvedTeachingMode ?? request.teachingMode) === 'slide') return null;
  return admissionWhiteboardProfile();
}

/** The one subject, model and Skill a profile can apply to. */
const PROFILE_SUBJECT = 'MATH';
const PROFILE_MODEL = { key: 'g5', version: 'g5.v16' } as const;
const PROFILE_SKILL = { skillId: 'mathematics-academic-teaching', version: 'v6' } as const;
/**
 * SHA-256 of the pinned mathematics Skill v6 body (front matter removed, trimmed), the
 * same register the generation package holds (`whiteboard-rule-projection.ts`). A test
 * keeps the two equal. The package sends its board method only for this exact body, so
 * a profile is in effect only for it too.
 */
const PROFILE_SKILL_BODY = '589ba071ccab9d66dd8306b3d8362d663768e9d25111a80c1a9c818e8f886281';

type SkillLike = { skillId: string; version: string; definition?: string; content?: string };

const isProfileSkill = (skill: { skillId?: string; version?: string } | null | undefined) =>
  skill?.skillId === PROFILE_SKILL.skillId && skill.version === PROFILE_SKILL.version;

function hasPinnedBody(skill: SkillLike): boolean {
  const text = skill.definition ?? skill.content;
  if (typeof text !== 'string') return false;
  const body = text
    .replace(/\r\n/g, '\n')
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .trim();
  return createHash('sha256').update(body).digest('hex') === PROFILE_SKILL_BODY;
}

/** Whether the attempt's own Flow pins the mathematics Skill v6. Retained data only. */
function flowNamesProfileSkill(flow: readonly TeachingFlowEntry[] | null | undefined): boolean {
  return (flow ?? []).some(
    (entry) => entry.skillPolicy && skillRefsInPolicy(entry.skillPolicy).some(isProfileSkill),
  );
}

/**
 * Whether the registry resolves that exact version with the approved body, now. Read at
 * every call and never remembered (second review R2-05): a remembered answer outlived a
 * changed body in one process and a passing failure in another, so two readers of one
 * lesson could disagree. A changed body under the same id and version is not the approved
 * Skill, whatever the registry's own manifest says.
 */
function approvedSkillResolves(dir: string): boolean {
  try {
    return hasPinnedBody(
      resolveCanonicalSkillVersion(PROFILE_SKILL.skillId, PROFILE_SKILL.version, dir),
    );
  } catch {
    // Never log the underlying error: registry paths are private.
    return false;
  }
}

/** What decides whether a stored label applies to an attempt or a stored package. */
export interface WhiteboardProfileScope {
  teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  /** The routing subject code as stored (normalised by `subjectCodeOf`). */
  subjectCode: string | null | undefined;
  /** The resolved board mode. */
  teachingMode: string | null | undefined;
  /** The attempt's own Flow: it must pin the mathematics Skill v6. */
  teachingFlow: readonly TeachingFlowEntry[] | null | undefined;
  /** Test seam for the canonical Skill registry directory. */
  skillsDir?: string;
}

/**
 * The profile an attempt or a stored package belongs to, from what its producing attempt
 * retained and from nothing else (second review R2-05): the stored label, the model, the
 * subject in its stored normalised form, the board mode and the attempt's own Flow, which
 * must pin the mathematics Skill v6. Undefined means the baseline.
 *
 * None of these can change after admission, so every reader gets the same answer in
 * every process and at every later time. This is what decides what the lesson was
 * REQUIRED to teach and how its plan's order is read (coverage, the placement-only units,
 * the fact context, a correction, Submit): a unit the run was allowed to leave out is
 * never turned into a required one by something that happened to the registry later.
 *
 * A scene with no Skill of its own (an opener, a transition) is still part of such a
 * lesson. A lesson whose Flow pins no such Skill is not: it is logged and reads the
 * baseline everywhere. Never an error and never a refusal.
 */
export function retainedWhiteboardProfile(
  label: unknown,
  scope: Omit<WhiteboardProfileScope, 'skillsDir'>,
): string | undefined {
  if (typeof label !== 'string' || !label) return undefined;
  if (!whiteboardInstructionFeatures(label)) {
    log.warn('WB_INSTRUCTION_PROFILE_UNKNOWN', { source: 'attempt' });
    return undefined;
  }
  if (
    scope.teachingModel?.key !== PROFILE_MODEL.key ||
    scope.teachingModel.version !== PROFILE_MODEL.version ||
    scope.subjectCode !== PROFILE_SUBJECT ||
    scope.teachingMode !== 'whiteboard'
  )
    return undefined;
  if (!flowNamesProfileSkill(scope.teachingFlow)) {
    // A mathematics whiteboard lesson of this model without its pinned Skill is not a
    // healthy inapplicable case: say so, with no lesson data.
    log.warn('WB_INSTRUCTION_PROFILE_INELIGIBLE', { reason: 'lesson_skill' });
    return undefined;
  }
  return label;
}

/**
 * Standalone registry check for callers that have no governed definitions. Never
 * pre-filter a retained label this way before a governed call: the planner and
 * writer check the definitions actually used via episodeWhiteboardProfile.
 */
export function effectiveWhiteboardProfile(
  label: unknown,
  scope: WhiteboardProfileScope,
): string | undefined {
  const retained = retainedWhiteboardProfile(label, scope);
  if (!retained) return undefined;
  if (!approvedSkillResolves(scope.skillsDir ?? skillsDir)) {
    log.warn('WB_INSTRUCTION_PROFILE_INELIGIBLE', { reason: 'lesson_skill' });
    return undefined;
  }
  return retained;
}

/**
 * The same decision at one Writer call, from what the call itself carries: the Flow
 * position's model, the subject and the lesson's resolved Skills. The check instructions
 * and the label handed to the generation package both read this, so they never differ.
 * A structural scene of an eligible lesson has no primary Skill and is still eligible.
 */
export function episodeWhiteboardProfile(
  label: string | null | undefined,
  call: {
    teachingModelKey?: string | null;
    teachingModelVersion?: string | null;
    subjectCode?: string | null;
    resolvedSkills?: readonly SkillLike[] | null;
  },
): string | undefined {
  if (typeof label !== 'string' || !whiteboardInstructionFeatures(label)) return undefined;
  return call.teachingModelKey === PROFILE_MODEL.key &&
    call.teachingModelVersion === PROFILE_MODEL.version &&
    call.subjectCode === PROFILE_SUBJECT &&
    (call.resolvedSkills ?? []).some((skill) => isProfileSkill(skill) && hasPinnedBody(skill))
    ? label
    : undefined;
}
