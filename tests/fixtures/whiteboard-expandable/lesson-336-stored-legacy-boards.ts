/**
 * The stored lecture boards of lesson 336 (learning item 214), frozen.
 *
 * A test that needs boards as they are stored today, in the LEGACY format (no `groupId`,
 * no `wb_refer`), reads them here. It never runs the guard to build them: the guard of a
 * later commit gives another format, and a stored board does not change when the guard
 * does. `lesson-336-stored-legacy-boards.json` holds the six lists as the trunk g5.v16
 * guard gave them at commit a4c139d3, captured once; its header states the rule and the
 * ids. That file is never regenerated.
 *
 * Nothing is imported at run time, so a test may mock `@openmaic/dsl` or
 * `@openmaic/generation` as it likes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Action } from '@openmaic/dsl';

export const LESSON_336_STORED_LEGACY_BOARDS_PATH =
  'tests/fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards.json';

/** What the guard reported for one board when its list was captured. */
export interface StoredBoardGuardFindings {
  codes: string[];
  details?: Record<string, unknown>[];
  removedBoard?: Record<string, unknown>[];
}

export interface StoredLegacyBoard {
  /** The number of the scene in the lesson: 8, 12, 21, 22, 24 or 25. */
  scene: number;
  /** The stored action list of the scene, in the legacy format. */
  actions: Action[];
  /** The guard's findings for this list, or `null` when it reported none. */
  guardFindings: StoredBoardGuardFindings | null;
}

const text = readFileSync(join(process.cwd(), LESSON_336_STORED_LEGACY_BOARDS_PATH), 'utf8');

/**
 * The six boards, in lesson order. Every call gives new objects, so a test may change
 * what it is given.
 */
export function lesson336StoredLegacyBoards(): StoredLegacyBoard[] {
  return (JSON.parse(text) as { boards: StoredLegacyBoard[] }).boards;
}
