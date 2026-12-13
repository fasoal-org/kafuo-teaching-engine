/**
 * GTP remediation GT-02: a durable, database-independent record that a classroom Stage
 * carries NEW content (condition 2: the only Stages whose held files and scenes are enforced).
 *
 * The media route and the per-scene learner read classify a Stage from its stored document
 * (PostgreSQL). When that read fails cold (after a restart, or an eviction of the process
 * cache), they used to fall back to today's open delivery. This marker, written next to the
 * Stage's own media (`<CLASSROOMS_DIR>/<stageId>/`) the first time the server classifies the
 * Stage as new content, lets those fallbacks fail CLOSED instead, with no query.
 *
 * It only ever errs toward closed:
 * - it is consulted only when the Stage cannot be read; a Stage that reads is classified by
 *   its document, never by the marker;
 * - it is written only from an authoritative new-content classification;
 * - a Stage with no media directory gets no marker (it has no file to protect);
 * - a read error other than "no such file" counts as marked.
 *
 * A legacy Stage (no new content) is never marked, so DEC-04's exception is unchanged.
 */
import { promises as fs } from 'fs';
import path from 'path';

import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';

const MARKER_FILE = '.attempt-protected.json';
const MARKER_BODY = '{"newContent":true}\n';
const NATIVE_NARRATION_MARKER_FILE = '.native-narration-protected';

function markerPath(stageId: string, name: string): string | null {
  return isValidClassroomId(stageId) ? path.join(CLASSROOMS_DIR, stageId, name) : null;
}

/** Records that `stageId` carries new content. Best effort; never throws. */
export async function markProtectedStage(stageId: string): Promise<void> {
  const file = markerPath(stageId, MARKER_FILE);
  if (!file) return;
  try {
    await fs.writeFile(file, MARKER_BODY, { flag: 'wx' });
  } catch {
    // Already marked, or no media directory (nothing to protect).
  }
}

/** `true` when `stageId` was classified as new content (or the marker cannot be read). */
export async function isMarkedProtectedStage(stageId: string): Promise<boolean> {
  const file = markerPath(stageId, MARKER_FILE);
  if (!file) return false;
  try {
    return (await fs.readFile(file, 'utf8')) === MARKER_BODY;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

/** Native audio publication requires a private Stage marker, even before the Stage is saved. */
export async function markNativeNarrationStage(stageId: string): Promise<void> {
  const file = markerPath(stageId, NATIVE_NARRATION_MARKER_FILE);
  if (!file) throw new Error('Invalid native narration Stage ID');
  try {
    // Presence is the signal, so concurrent writers can rely on the exclusive creation.
    await fs.writeFile(file, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException | null)?.code !== 'EEXIST' ||
      !(await fs.lstat(file)).isFile()
    ) {
      throw error;
    }
  }
}

/** An absent marker permits the persisted classification. Read errors leave audio unavailable. */
export async function isMarkedNativeNarrationStage(stageId: string): Promise<boolean> {
  const file = markerPath(stageId, NATIVE_NARRATION_MARKER_FILE);
  if (!file) throw new Error('Invalid native narration Stage ID');
  try {
    await fs.lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return false;
    throw error;
  }
}
