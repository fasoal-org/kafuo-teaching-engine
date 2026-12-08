/**
 * The board validation of an authorized edit: the database half.
 *
 * Generation, regeneration and insertion validate a board when they write it. A person who
 * edits a stored board changes what was validated. On a development-model (g5.v16) package
 * stage this fence validates the scene as it is finally stored, inside the write
 * transaction and before the write commits, so the board-derived part of
 * `visualValidation` (the board record, the standalone state, the render pre-flight) is
 * always the server's own answer for the stored actions. It covers the writes that replace
 * a scene: `PUT /documents/<s>` (whole document) and `PUT /documents/<s>/scenes/<x>`, and
 * the guarded single-scene write of the server paths (`writeSceneAtRev`).
 *
 * It acts on a scene only when its board is in the expandable format before the write or
 * after it ({@link settledBoardScene}). A scene whose board is in the legacy format before
 * and after, and a scene with no board, is not read and not changed: it keeps today's
 * rules. Every other stage (not a package stage, or a package of g5.v1–g5.v15) costs one
 * read of `teaching_package_versions` and nothing else.
 *
 * The fence never refuses a write and never changes an action: a legitimate edit is
 * accepted, and what the validation finds is reported through Submit and Approve. A
 * malformed stored action is refused earlier, at the write boundary. The board guard, the
 * Writer and the Academic Checker are not run.
 *
 * Compose it LAST in `'before'` (the refusing fences refuse first) and, in `'after'`, after
 * the assessment-authority fence and before the revision and scene-event fences, so the
 * revisions reported and the `scene_changed` events are those of the bytes finally stored.
 * The stored row is updated through the active transaction: no second write request and no
 * second event.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import { readDevelopmentVersionOfStage } from '@/lib/server/teaching-package/assessment-authority-fence';
import {
  boardDerivedValidation,
  boardValidationInputDigest,
  holdsExpandableBoard,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { SceneVisualValidation } from '@/lib/types/stage';

type StoredScene = Record<string, unknown> & {
  id: string;
  actions?: unknown;
  content?: unknown;
  visualValidation?: SceneVisualValidation;
};

type ModelRef = { key?: string | null; version?: string | null } | null | undefined;

function decode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  const decoded = decode(value);
  return decoded && typeof decoded === 'object' && !Array.isArray(decoded)
    ? (decoded as Record<string, unknown>)
    : null;
}

/**
 * The scene as it must finally be stored, or `null` when the stored bytes already are that.
 *
 * `previous` is the server's own stored scene before the write (the transaction's
 * preimage; `null` for a scene the store never held). `written` is the scene the write
 * stored. The board-derived fields a client sent are never kept.
 *
 * - The board is in the legacy format, or absent, before and after: `null`. Nothing is
 *   read and nothing changes.
 * - The board is in the expandable format after the write. When the checked input is the
 *   same as before (the digests of the previous and the written scene are equal) and the
 *   server's previous record was computed from it, that record is kept: an audio-only save,
 *   a reorder and an edit of anything the check does not read run no validation. Otherwise
 *   the board is validated again on the written scene.
 * - The board was in the expandable format and no longer is (its last group field or
 *   reference was removed, or the board itself): the standalone state and the pre-flight
 *   are cleared, and a board that is still there gets its legacy checker record, so
 *   removing a format marker cannot hide a geometry fault.
 */
export function settledBoardScene(
  previous: StoredScene | null,
  written: StoredScene,
  context: { teachingModel: ModelRef; subjectCode?: string | null },
): StoredScene | null {
  const wasExpandable = previous !== null && holdsExpandableBoard(previous.actions);
  const isExpandable = holdsExpandableBoard(written.actions);
  if (!wasExpandable && !isExpandable) return null;

  const server = previous?.visualValidation ?? null;
  let derived: Pick<SceneVisualValidation, 'board' | 'boardStandalone' | 'boardPreflight'> | null =
    null;
  if (isExpandable && wasExpandable && server?.boardStandalone) {
    const digestOf = (scene: StoredScene): string =>
      boardValidationInputDigest({
        sceneId: scene.id,
        teachingModel: context.teachingModel,
        actions: Array.isArray(scene.actions) ? scene.actions : [],
      });
    let current: string | null = null;
    try {
      const digest = digestOf(written);
      current = digest === digestOf(previous!) ? digest : null;
    } catch {
      current = null;
    }
    if (current !== null && server.boardStandalone.inputDigest === current) {
      derived = {
        ...(server.board ? { board: server.board } : {}),
        boardStandalone: server.boardStandalone,
        ...(server.boardPreflight ? { boardPreflight: server.boardPreflight } : {}),
      };
    }
  }
  derived ??= boardDerivedValidation({
    scene: written,
    previous: server,
    teachingModel: context.teachingModel,
    subjectCode: context.subjectCode ?? null,
  });

  // Everything of the record that is not derived from the board stays as it was written.
  const {
    board: _board,
    boardStandalone: _standalone,
    boardPreflight: _preflight,
    ...kept
  } = written.visualValidation ?? {};
  const record: SceneVisualValidation = { ...kept, ...derived };
  const { visualValidation: _sent, ...rest } = written;
  const settled = (
    Object.keys(record).length > 0 ? { ...rest, visualValidation: record } : rest
  ) as StoredScene;
  return canonicalJson(settled) === canonicalJson(written) ? null : settled;
}

interface FenceSnapshot {
  teachingModel: { key: string; version: string };
  subjectCode: string | null;
  /** The scenes the write may replace, as the server stored them before it. */
  scenes: Map<string, StoredScene>;
  /** Those of them that could hold a board in the expandable format. */
  candidates: Set<string>;
}

interface FenceOperation {
  stageId?: string;
  mode: string;
  scope?: string;
  sceneId?: string;
  lookup?: true;
}

/**
 * A scene can hold a board in the expandable format only when its stored text names a
 * group field or a reference. The test only narrows what is read (a slide element carries
 * a field of the same name); {@link settledBoardScene} decides.
 */
const CANDIDATE = `(data::text LIKE '%"groupId"%' OR data::text LIKE '%"wb_refer"%')`;

/**
 * The stored scenes before the write. A candidate is read whole. Any other scene is read
 * by its validation record alone: should the write turn its board into the expandable
 * format, the guard's part of that record is what the new record carries.
 */
async function readPreimage(
  queryable: Queryable,
  stageId: string,
  sceneId: string | undefined,
): Promise<{ scenes: Map<string, StoredScene>; candidates: Set<string> }> {
  const result = await queryable.query<{
    id: string;
    candidate: boolean;
    data: unknown;
    record: unknown;
  }>(
    `SELECT id, ${CANDIDATE} AS candidate,
            CASE WHEN ${CANDIDATE} THEN data END AS data,
            data->'visualValidation' AS record
       FROM document_scenes
      WHERE stage_id = $1 AND ($2::text IS NULL OR id = $2)
      ORDER BY scene_order, id`,
    [stageId, sceneId ?? null],
  );
  const scenes = new Map<string, StoredScene>();
  const candidates = new Set<string>();
  for (const row of result.rows) {
    const data = row.candidate ? recordOf(row.data) : null;
    const record = recordOf(row.record);
    if (data) candidates.add(row.id);
    scenes.set(row.id, {
      ...(data ?? (record ? { visualValidation: record } : {})),
      id: row.id,
    } as StoredScene);
  }
  return { scenes, candidates };
}

/** The scenes as the write stored them: the candidates, and those that were candidates. */
async function readWritten(
  queryable: Queryable,
  stageId: string,
  sceneId: string | undefined,
  were: readonly string[],
): Promise<Map<string, StoredScene>> {
  const result = await queryable.query<{ id: string; data: unknown }>(
    `SELECT id, data FROM document_scenes
      WHERE stage_id = $1
        AND ($2::text IS NULL OR id = $2)
        AND (${CANDIDATE} OR id = ANY($3::text[]))
      ORDER BY scene_order, id`,
    [stageId, sceneId ?? null, [...were]],
  );
  const scenes = new Map<string, StoredScene>();
  for (const row of result.rows) {
    const data = recordOf(row.data);
    if (data) scenes.set(row.id, { ...data, id: row.id } as StoredScene);
  }
  return scenes;
}

/**
 * The owner-bound `mutationFence` half for one scene-replacing write. See the file header
 * for where it is composed.
 */
export function lectureBoardValidationFence(): (
  queryable: Queryable,
  operation: FenceOperation,
  phase: 'before' | 'after',
) => Promise<void> {
  const snapshots = new WeakMap<Queryable, FenceSnapshot>();
  return async (queryable, operation, phase) => {
    const stageId = operation.stageId;
    if (!stageId || operation.scope === 'library' || operation.lookup) return;
    // `saveDocument` (tagged `create`, an overwrite included) and the single-scene writes.
    const wholeDocument = operation.mode === 'create';
    const sceneWrite = operation.mode === 'mutate' && operation.sceneId !== undefined;
    if (!wholeDocument && !sceneWrite) return;

    if (phase === 'before') {
      const version = await readDevelopmentVersionOfStage(queryable, stageId);
      if (!version) return;
      // Re-entrant with the owner-bound store's own lock: the snapshot below is the state
      // this write replaces, whatever another writer does meanwhile.
      await queryable.query('SELECT 1 FROM stage_meta WHERE stage_id = $1 FOR UPDATE', [stageId]);
      const stage = await queryable.query<{ data: unknown }>(
        'SELECT data FROM document_stages WHERE id = $1',
        [stageId],
      );
      const stageData = recordOf(stage.rows[0]?.data);
      snapshots.set(queryable, {
        teachingModel: version.teachingModel,
        subjectCode: typeof stageData?.subjectCode === 'string' ? stageData.subjectCode : null,
        ...(await readPreimage(queryable, stageId, operation.sceneId)),
      });
      return;
    }

    const before = snapshots.get(queryable);
    if (!before) return;
    snapshots.delete(queryable);
    const written = await readWritten(queryable, stageId, operation.sceneId, [
      ...before.candidates,
    ]);
    for (const [sceneId, scene] of written) {
      const settled = settledBoardScene(before.scenes.get(sceneId) ?? null, scene, before);
      if (!settled) continue;
      await queryable.query(
        'UPDATE document_scenes SET data = $3::jsonb WHERE stage_id = $1 AND id = $2',
        [stageId, sceneId, JSON.stringify(settled)],
      );
    }
  };
}
