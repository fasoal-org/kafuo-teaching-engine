/**
 * Save one staff correction of a measured board. The board is worked out from the stored lesson
 * first, with no lock held. It is then written once, under the guards of the ordinary Save, and
 * only while the lesson is still the one it was worked out from.
 */
import { readStageFreshnessManifest } from '@openmaic/storage';
import { z } from 'zod';

import { withPlainJsonDocumentWrites } from '@/lib/document-store/plain-json-store';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { isMeasuredBoard } from '@/lib/edit/whiteboard-episode-properties';
import {
  createOwnerBoundDocumentStore,
  type TransactionSource,
} from '@/lib/persistence/owner-bound-document-store';
import type { AppScene } from '@/lib/types/stage';
import {
  assessmentAuthorityFence,
  type AssessmentAuthorityState,
} from '../assessment-authority-fence';
import { TeachingPackageError } from '../errors';
import { lectureBoardValidationFence } from '../lecture-board-validation-fence';
import { TEACHING_PACKAGE_STAGE_OWNER } from '../owner';
import { readStageScenesOn } from '../package-review-freshness';
import type { ResolvedRegenerationGrant } from '../regeneration-grant';
import {
  revisionPreconditionFence,
  type RevisionPreconditionState,
} from '../revision-precondition-fence';
import { listRunningSceneRegenerations, readLiveScene } from '../scene-regeneration-store';
import { teachingPackageStageGuardFence } from '../stage-guard';
import { whiteboardEvidenceAuthoringFence } from './authoring-evidence-fence';
import { deriveBoardEdit } from './board-edit';
import {
  whiteboardDraftEditFence,
  type ServerBoardEdit,
  type WhiteboardEditState,
} from './edit-guards';

const revision = z.number().int().nonnegative().safe();
export const boardEditSchema = z
  .object({
    stageRevision: revision,
    sceneRevision: revision,
    /** In the order they apply. A null takes an optional property away. */
    changes: z
      .array(
        z
          .object({
            stepId: z.string().min(1).max(256),
            opIndex: z.number().int().nonnegative().max(10_000),
            fields: z.record(z.string().max(32), z.unknown()),
          })
          .strict(),
      )
      .min(1)
      .max(256),
  })
  .strict();

/** The ordinary Save's own refusal, which it records before it rolls back. */
export class WhiteboardEditGuardRefusal extends Error {
  constructor(readonly refusal: NonNullable<WhiteboardEditState['refusal']>) {
    super(refusal.message);
  }
}

export async function saveBoardEdit(
  { pool, grant }: ResolvedRegenerationGrant,
  sceneId: string,
  request: z.infer<typeof boardEditSchema>,
): Promise<{ sceneId: string; scene: AppScene; rev: number }> {
  const { stageId } = grant;
  const changed = () =>
    new TeachingPackageError('SCENE_REVISION_CONFLICT', 'The whiteboard draft changed.');
  const stageRevision = async (db: Parameters<typeof readStageScenesOn>[0]) =>
    (await readStageFreshnessManifest(stageId, db)).rev;

  const live = await readLiveScene(pool, stageId, sceneId);
  if (!live) throw new TeachingPackageError('SCENE_NOT_FOUND', 'The scene was not found.');
  if (live.rev !== request.sceneRevision || (await stageRevision(pool)) !== request.stageRevision)
    throw changed();
  const { scene } = live;
  if (scene.type !== 'whiteboard-episode' || !isMeasuredBoard(scene.content))
    throw new TeachingPackageError(
      'SCENE_TYPE_NOT_EDITABLE',
      'Only a board that was measured for several widths is saved this way.',
    );
  if ((await listRunningSceneRegenerations(pool, stageId, Date.now())).length)
    throw new TeachingPackageError(
      'SCENE_REGENERATION_IN_PROGRESS',
      'A scene is being regenerated.',
    );

  const scenes = await readStageScenesOn(pool, stageId);
  const made: ServerBoardEdit = {
    sceneId,
    ...(await deriveBoardEdit(scenes, sceneId, request.changes)),
  };
  if (!made.changes.length) return { sceneId, scene, rev: live.rev };

  const states: {
    revision: RevisionPreconditionState;
    edit: WhiteboardEditState;
    authority: AssessmentAuthorityState;
    saved?: { rev: number; scene: AppScene };
  } = { revision: {}, edit: {}, authority: {} };
  // The same guards in the same order as a scene write of the editor.
  const precondition = revisionPreconditionFence(
    { kind: 'scene', stageId, sceneId, method: 'PUT' },
    { [sceneId]: request.sceneRevision },
    states.revision,
  );
  const guard = teachingPackageStageGuardFence();
  const editing = whiteboardDraftEditFence(grant, true, states.edit, made);
  const authority = assessmentAuthorityFence(states.authority);
  const board = lectureBoardValidationFence();
  const evidence = whiteboardEvidenceAuthoringFence();
  const store = withPlainJsonDocumentWrites(
    createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as unknown as TransactionSource,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: async (db, operation, phase) => {
        if (phase === 'after') {
          await authority(db, operation, phase);
          await board(db, operation, phase);
          await evidence(db, operation, phase);
          await editing(db, operation, phase);
        }
        await precondition(db, operation, phase);
        await guard(db, operation, phase);
        // Capture the validated row while this transaction still owns it.
        // A later editor may already have committed by the time putScene returns.
        if (phase === 'after' && operation.mode !== 'read') {
          const saved = await readLiveScene(db, stageId, sceneId);
          if (!saved || saved.rev !== states.revision.resultRevs?.[sceneId]) throw changed();
          states.saved = saved;
        }
        if (phase === 'before') {
          // The scenes before and after this one were part of the calculation too.
          if (operation.mode !== 'read' && (await stageRevision(db)) !== request.stageRevision)
            throw changed();
          await editing(db, operation, phase);
          await authority(db, operation, phase);
          await board(db, operation, phase);
          await evidence(db, operation, phase);
        }
      },
    }),
  );
  try {
    await store.putScene(stageId, { ...scene, content: made.content, updatedAt: Date.now() });
  } catch (error) {
    if (states.edit.refusal) throw new WhiteboardEditGuardRefusal(states.edit.refusal);
    if (states.revision.refusal) throw changed();
    throw error;
  }
  if (!states.saved) throw changed();
  return { sceneId, ...states.saved };
}
