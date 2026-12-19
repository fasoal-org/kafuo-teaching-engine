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
import { whiteboardInstructionFeatures } from '@openmaic/generation';

import type { Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';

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
const ADMISSION_DEFAULT: string | null = 'math-board-3';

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

/**
 * The profile in effect for one attempt or package, from its stored label.
 * Undefined means the baseline instructions.
 */
export function effectiveWhiteboardProfile(
  label: unknown,
  scope: {
    teachingModel: { key?: string | null; version?: string | null } | null | undefined;
    subjectCode: string | null | undefined;
    teachingMode: string | null | undefined;
  },
): string | undefined {
  if (typeof label !== 'string' || !label) return undefined;
  if (!whiteboardInstructionFeatures(label)) {
    log.warn('WB_INSTRUCTION_PROFILE_UNKNOWN', { source: 'attempt' });
    return undefined;
  }
  return scope.teachingModel?.key === 'g5' &&
    scope.teachingModel.version === 'g5.v16' &&
    scope.subjectCode?.trim().toUpperCase() === 'MATH' &&
    scope.teachingMode === 'whiteboard'
    ? label
    : undefined;
}
