/**
 * The board capability of a whiteboard generation attempt, for every subject.
 *
 * It is stored once on the attempt snapshot at admission, beside the mathematics
 * instruction profile and independent of it. The profile says how mathematics is taught.
 * This label says what the board can do: exact sources of new work and the group marks.
 *
 * - No label: the board exactly as it was. That is also the default of a new attempt,
 *   until the switch below is set.
 * - A resumed attempt copies its failed predecessor's label, or its absence.
 * - An unknown label reads as no label. It is logged and never an error.
 * - A stored package is edited and regenerated with its own label.
 */
import { isWhiteboardBoardCapability } from '@openmaic/generation';

import type { Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';

const log = createLogger('WhiteboardBoardCapability');

/** The snapshot key. Also read by SQL in this module. */
export const WHITEBOARD_BOARD_CAPABILITY_KEY = 'whiteboardBoardCapability';

/** The operational switch. `baseline` or a capability this build knows. */
export const WHITEBOARD_BOARD_CAPABILITY_ENV = 'WHITEBOARD_BOARD_CAPABILITY';

/** Off until the readers of the new board are released. */
const ADMISSION_DEFAULT: string | null = null;

/** The capability a NEW attempt is admitted on. A mistyped value selects none. */
export function admissionWhiteboardBoardCapability(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const requested = env[WHITEBOARD_BOARD_CAPABILITY_ENV]?.trim();
  if (!requested) return ADMISSION_DEFAULT;
  if (requested === 'baseline') return null;
  if (isWhiteboardBoardCapability(requested)) return requested;
  log.warn('WB_BOARD_CAPABILITY_UNKNOWN', { source: 'switch' });
  return null;
}

/** The label a new attempt row carries. A resume inherits its predecessor's, or none. */
export async function admittedWhiteboardBoardCapability(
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
    const { rows } = await tx.query<{ capability: string | null }>(
      `SELECT input_snapshot->>'${WHITEBOARD_BOARD_CAPABILITY_KEY}' AS capability
         FROM teaching_package_generation_attempts WHERE id = $1 AND tenant_id = $2`,
      [request.resumeFailedAttemptId, request.tenantId],
    );
    return rows[0]?.capability ?? null;
  }
  if (request.teachingModel.key !== 'g5' || request.teachingModel.version !== 'g5.v16') return null;
  if ((request.resolvedTeachingMode ?? request.teachingMode) === 'slide') return null;
  return admissionWhiteboardBoardCapability();
}

/**
 * The capability an attempt or a stored package belongs to, from what its producing attempt
 * retained and from nothing else. Undefined means the board as it was.
 */
export function retainedWhiteboardBoardCapability(
  label: unknown,
  scope: {
    teachingModel: { key?: string | null; version?: string | null } | null | undefined;
    teachingMode: string | null | undefined;
  },
): string | undefined {
  if (typeof label !== 'string' || !label) return undefined;
  if (!isWhiteboardBoardCapability(label)) {
    log.warn('WB_BOARD_CAPABILITY_UNKNOWN', { source: 'attempt' });
    return undefined;
  }
  return scope.teachingModel?.key === 'g5' &&
    scope.teachingModel.version === 'g5.v16' &&
    scope.teachingMode === 'whiteboard'
    ? label
    : undefined;
}
