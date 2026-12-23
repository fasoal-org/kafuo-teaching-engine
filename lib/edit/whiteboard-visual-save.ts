import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { HttpDocumentStore, HttpDocumentStoreError } from '@openmaic/storage';
import { isEqual } from 'lodash';

import {
  verifyWhiteboardCameraTarget,
  whiteboardCameraTargetDelta,
} from '@/components/edit/surfaces/whiteboard/timeline/durable-camera-target';
import {
  verifyWhiteboardCueRetime,
  whiteboardCueRetimeDelta,
} from '@/components/edit/surfaces/whiteboard/timeline/durable-cue-retime';
import {
  verifyWhiteboardAdjacentOrder,
  whiteboardAdjacentOrderDelta,
} from '@/components/edit/surfaces/whiteboard/timeline/durable-order';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { getDocumentStore } from '@/lib/document-store/store';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import {
  getPersistenceRequestHeaders,
  isBrowserPersistenceEnabled,
} from '@/lib/persistence/bootstrap';
import { isTeachingPackageGrantSession } from '@/lib/persistence/grant-session';
import {
  EXPECTED_SCENE_REVS_HEADER,
  fetchSceneRevisions,
  needsEvidenceReadback,
  readSceneRevResult,
  revisionAfterEvidence,
  sceneRev,
  SCENE_REVS_RESULT_HEADER,
} from '@/lib/persistence/scene-revision-registry';
import {
  beginStageInsertion,
  drainStageDocumentWrites,
  isSceneRegenerationLocked,
  isStageAutosaveHeld,
  isStageDocumentDurable,
  isStageEditingLocked,
  isStageWritesHeld,
  peekStageSceneLoadToken,
  replaceSceneFromServer,
  stageDocumentWriteAccess,
  useStageStore,
  type StageSceneLoadToken,
} from '@/lib/store/stage';
import type { AppScene } from '@/lib/types/stage';
import { queueStageWrite } from '@/lib/whiteboard/stage-write-queue';
import {
  isMeasuredBoard,
  measuredBoardChanges,
  whiteboardVisualDelta,
} from './whiteboard-episode-properties';

type NativeScene = Extract<AppScene, { type: 'whiteboard-episode' }>;

export interface WhiteboardSaveAnchor {
  readonly stageId: string;
  readonly sceneId: string;
  readonly loadToken: StageSceneLoadToken;
  readonly revision: number | undefined;
}

export function captureWhiteboardSaveAnchor(scene: NativeScene): WhiteboardSaveAnchor {
  return {
    stageId: scene.stageId,
    sceneId: scene.id,
    loadToken: peekStageSceneLoadToken(),
    revision: sceneRev(scene.stageId, scene.id),
  };
}

export function isSameWhiteboardSaveTarget(
  anchor: WhiteboardSaveAnchor | null,
  scene: NativeScene,
): boolean {
  return (
    anchor?.stageId === scene.stageId &&
    anchor.sceneId === scene.id &&
    anchor.loadToken === peekStageSceneLoadToken()
  );
}

export function whiteboardSaveIsAvailable(): boolean {
  return isBrowserPersistenceEnabled() && isTeachingPackageGrantSession();
}

export type WhiteboardSaveOutcome =
  | { kind: 'saved' | 'reloaded'; scene: NativeScene }
  /** The server's reason and the exact place, when it names them. */
  | { kind: 'refused'; at?: string }
  | {
      kind: 'inactive' | 'not-durable' | 'unsupported' | 'stale' | 'unconfirmed' | 'reload-failed';
    };

function exactSceneRevision(
  manifest: Awaited<ReturnType<typeof fetchSceneRevisions>>,
  id: string,
): number | undefined {
  const revision = manifest?.scenes.find((scene) => scene.id === id)?.rev;
  return typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
    ? revision
    : undefined;
}

/** Evidence storage changes exactly one server-owned field. Keep all author
 * data, including narration, alignment, ordering and other validation, in
 * the comparison even when the visual content itself has not changed. */
function withoutBoardEvidence(scene: NativeScene) {
  const { whiteboardEpisode: _capture, ...other } = scene.visualValidation ?? {};
  return { ...scene, visualValidation: other };
}

export async function commitWhiteboardDraft(
  source: NativeScene,
  anchor: WhiteboardSaveAnchor,
  mode:
    | { kind: 'save' | 'save-sequence'; draft: WhiteboardEpisodeContent }
    | {
        kind: 'save-narration';
        stepId: string;
        sentenceId: string;
        previousText: string;
        text: string;
      }
    | { kind: 'reload' },
  isDraftCurrent: () => boolean,
): Promise<WhiteboardSaveOutcome> {
  const { stageId, sceneId, loadToken } = anchor;
  return queueStageWrite(stageId, async (): Promise<WhiteboardSaveOutcome> => {
    const boundRevision = revisionAfterEvidence(stageId, sceneId, anchor.revision);
    const current = () => {
      const state = useStageStore.getState();
      const scene = state.getCurrentScene();
      return (
        isDraftCurrent() &&
        peekStageSceneLoadToken() === loadToken &&
        state.stage?.id === stageId &&
        state.stage.teachingMode === 'whiteboard' &&
        state.isOwner &&
        !state.readOnly &&
        stageDocumentWriteAccess(stageId) === 'writable' &&
        scene?.id === sceneId &&
        scene.type === 'whiteboard-episode' &&
        scene.stageId === stageId &&
        source.id === sceneId &&
        source.stageId === stageId
      );
    };
    if (!current() || !whiteboardSaveIsAvailable()) return { kind: 'inactive' };
    const board =
      mode.kind === 'save' && isMeasuredBoard(source.content)
        ? measuredBoardChanges(source.content, mode.draft)
        : undefined;
    if (board === null || board?.length === 0) return { kind: 'unsupported' };
    if (mode.kind === 'save' && !board) {
      const delta = whiteboardVisualDelta(source.content, mode.draft);
      if (delta.kind !== 'visual' || !delta.changes.length) return { kind: 'unsupported' };
    }
    const retime =
      mode.kind === 'save-sequence' ? whiteboardCueRetimeDelta(source.content, mode.draft) : null;
    const order =
      mode.kind === 'save-sequence' && !retime
        ? whiteboardAdjacentOrderDelta(source.content, mode.draft)
        : null;
    const camera =
      mode.kind === 'save-sequence' && !retime && !order
        ? whiteboardCameraTargetDelta(source.content, mode.draft)
        : null;
    if (mode.kind === 'save-sequence' && !retime && !order && !camera)
      return { kind: 'unsupported' };
    if (
      isStageEditingLocked(stageId) ||
      isStageWritesHeld(stageId) ||
      isStageAutosaveHeld(stageId) ||
      isSceneRegenerationLocked(stageId, sceneId)
    ) {
      return { kind: 'not-durable' };
    }

    const handle = beginStageInsertion(stageId);
    handle.lock();
    let sent = false;
    try {
      await drainStageDocumentWrites(stageId);
      const live = () => handle.isCurrent() && current();
      if (!live()) return { kind: 'inactive' };
      if (!isStageDocumentDurable(stageId)) return { kind: 'not-durable' };
      handle.holdWrites();
      if (!isStageDocumentDurable(stageId)) return { kind: 'not-durable' };
      const originalIsCurrent = () =>
        useStageStore.getState().getCurrentScene() === source &&
        boundRevision !== undefined &&
        sceneRev(stageId, sceneId) === boundRevision;
      if (mode.kind !== 'reload' && !originalIsCurrent()) return { kind: 'stale' };
      if (mode.kind === 'save-sequence') {
        const scenes = [...useStageStore.getState().scenes].sort(
          (left, right) => left.order - right.order,
        );
        const at = scenes.indexOf(source);
        if (at < 0) return { kind: 'stale' };
        const episodes = (scope: AppScene[]) =>
          scope.flatMap(({ content }) => (content.type === 'whiteboard-episode' ? [content] : []));
        const predecessors = episodes(scenes.slice(0, at));
        const timing = retime
          ? await verifyWhiteboardCueRetime(source, mode.draft, retime, predecessors)
          : camera
            ? await verifyWhiteboardCameraTarget(source, mode.draft, camera, predecessors)
            : await verifyWhiteboardAdjacentOrder(
                source,
                mode.draft,
                order!,
                predecessors,
                episodes(scenes.slice(at + 1)),
              );
        if (!live()) return { kind: 'inactive' };
        if (!timing) return { kind: 'unsupported' };
      }

      let acceptedRevision: number | undefined;
      let repaired: NativeScene | undefined;
      let revision = boundRevision;
      const documents = getDocumentStore({
        store: new HttpDocumentStore<AppScene, AppStage>({
          baseUrl: '/api/persistence',
          validateScene: validateAppScene,
          validateStage: validateAppStage,
          headers: async ({ method }) => ({
            ...(await getPersistenceRequestHeaders()),
            ...(method === 'PUT' && {
              [EXPECTED_SCENE_REVS_HEADER]: encodeURIComponent(
                JSON.stringify({ [sceneId]: revision }),
              ),
            }),
          }),
          fetch: async (input, init) => {
            if (init?.method === 'PUT') {
              if (!live() || !isStageDocumentDurable(stageId) || !originalIsCurrent()) {
                throw new Error('The visual draft lost its write binding.');
              }
              sent = true;
            }
            const response = await fetch(input, {
              ...init,
              cache: 'no-store',
              credentials: 'same-origin',
            });
            if (init?.method === 'PUT' && response.status === 204) {
              acceptedRevision = readSceneRevResult(
                response.headers.get(SCENE_REVS_RESULT_HEADER),
                sceneId,
              );
            }
            return response;
          },
        }),
      });

      // Recover the precondition for this write only. Do not replace the
      // draft or rebind the document until its own write is confirmed.
      const recover = mode.kind !== 'reload' && needsEvidenceReadback(stageId, sceneId);
      let manifest;
      if (recover || mode.kind === 'save-narration' || board) {
        manifest = await fetchSceneRevisions(stageId);
        if (!live()) return { kind: 'inactive' };
        const before = exactSceneRevision(manifest, sceneId);
        if (
          before === undefined ||
          revision === undefined ||
          before < revision ||
          !originalIsCurrent()
        )
          return { kind: 'stale' };
        if (recover && before !== revision) {
          const saved = await documents.getScene(stageId, sceneId);
          if (!live()) return { kind: 'inactive' };
          manifest = await fetchSceneRevisions(stageId);
          if (!live()) return { kind: 'inactive' };
          if (
            exactSceneRevision(manifest, sceneId) !== before ||
            !originalIsCurrent() ||
            saved?.type !== 'whiteboard-episode' ||
            !saved.visualValidation?.whiteboardEpisode ||
            !isEqual(withoutBoardEvidence(saved), withoutBoardEvidence(source))
          )
            return { kind: 'stale' };
          revision = before;
        }
      }
      if (mode.kind === 'save-narration' || board) {
        if (!live()) return { kind: 'inactive' };
        if (
          !manifest ||
          exactSceneRevision(manifest, sceneId) !== revision ||
          !originalIsCurrent()
        ) {
          return { kind: 'stale' };
        }
        const headers = await getPersistenceRequestHeaders();
        if (!live() || !originalIsCurrent() || !isStageDocumentDurable(stageId))
          return { kind: 'inactive' };
        sent = true;
        const endpoint = `/api/stages/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}/${board ? 'board-edit' : 'narration-audio'}`;
        const response = await fetch(endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({
            stageRevision: manifest.rev,
            sceneRevision: revision,
            ...(mode.kind === 'save-narration'
              ? {
                  stepId: mode.stepId,
                  sentenceId: mode.sentenceId,
                  previousText: mode.previousText,
                  text: mode.text,
                  allowSynthesis: true,
                }
              : { changes: board }),
          }),
        });
        if (!live()) return { kind: 'inactive' };
        if (!response.ok) {
          if (response.status === 409) return { kind: 'stale' };
          if (board && response.status >= 500) return { kind: 'unconfirmed' };
          const refusal = board && (await response.json().catch(() => null));
          const at: unknown = refusal?.error?.details?.at;
          return { kind: 'refused', ...(typeof at === 'string' && { at }) };
        }
        const body: { scene?: AppScene; rev?: number } = await response.json();
        if (body.scene?.type !== 'whiteboard-episode' || typeof body.rev !== 'number')
          return { kind: 'unconfirmed' };
        repaired = body.scene;
        acceptedRevision = body.rev;
      } else if (mode.kind !== 'reload') {
        await documents.putScene(stageId, {
          ...source,
          content: mode.draft,
          updatedAt: Date.now(),
        });
        if (!live()) return { kind: 'inactive' };
      }
      if (mode.kind !== 'reload') {
        if (
          acceptedRevision === undefined ||
          revision === undefined ||
          acceptedRevision <= revision
        ) {
          return { kind: 'unconfirmed' };
        }
      }

      const failed = mode.kind === 'reload' ? 'reload-failed' : 'unconfirmed';
      const before = exactSceneRevision(await fetchSceneRevisions(stageId), sceneId);
      if (!live()) return { kind: 'inactive' };
      if (before === undefined || (acceptedRevision !== undefined && before !== acceptedRevision)) {
        return { kind: failed };
      }
      const scene = await documents.getScene(stageId, sceneId);
      if (!live()) return { kind: 'inactive' };
      const after = exactSceneRevision(await fetchSceneRevisions(stageId), sceneId);
      if (!live()) return { kind: 'inactive' };
      if (
        after !== before ||
        !isStageDocumentDurable(stageId) ||
        (mode.kind !== 'reload' && !originalIsCurrent()) ||
        scene?.type !== 'whiteboard-episode' ||
        scene.stageId !== stageId ||
        scene.id !== sceneId ||
        !validateAppScene(scene).valid ||
        ((mode.kind === 'save' || mode.kind === 'save-sequence') &&
          !board &&
          !isEqual(scene.content, mode.draft)) ||
        ((mode.kind === 'save-narration' || board) &&
          (!isEqual(scene.content, repaired?.content) ||
            !isEqual(scene.actions, repaired?.actions)))
      ) {
        return { kind: failed };
      }

      const applied = replaceSceneFromServer(stageId, scene, after);
      if (applied?.type !== 'whiteboard-episode') return { kind: failed };
      return { kind: mode.kind === 'reload' ? 'reloaded' : 'saved', scene: applied };
    } catch (error) {
      if (!handle.isCurrent() || !current()) return { kind: 'inactive' };
      if (mode.kind === 'reload') return { kind: 'reload-failed' };
      if (error instanceof HttpDocumentStoreError) {
        if (error.status === 409 || error.status === 428) return { kind: 'stale' };
        if (error.status >= 400 && error.status < 500) return { kind: 'refused' };
      }
      if (sent) return { kind: 'unconfirmed' };
      return { kind: isStageDocumentDurable(stageId) ? 'stale' : 'not-durable' };
    } finally {
      handle.release();
    }
  });
}
