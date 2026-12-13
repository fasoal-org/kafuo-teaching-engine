'use client';

import { whiteboardSaveIsAvailable } from '@/lib/edit/whiteboard-visual-save';
import { useEffect } from 'react';
import { isWhiteboardEpisodeContent, type WhiteboardEpisodeContent } from '@openmaic/dsl';
import type { SurfaceState } from '@/lib/edit/scene-editor-surface';
import {
  peekStageSceneLoadToken,
  stageDocumentWriteAccess,
  useStageEditingLocked,
  useStageStore,
} from '@/lib/store/stage';
import { useWorkbenchPanelState } from '@/lib/workbench/panel-context';
import { useWhiteboardEditSession } from './whiteboard-edit-session';
import type { WhiteboardObjectSelection } from './whiteboard-edit-properties';

export function useWhiteboardWorkspace() {
  const editing = useStageStore((s) => s.mode === 'edit');
  const { hosted, editPinned } = useWorkbenchPanelState();
  const stage = useStageStore((state) => state.stage);
  const owned = useStageStore((state) => state.isOwner && !state.readOnly);
  const current = useStageStore((state) => state.getCurrentScene());
  const locked = useStageEditingLocked(stage?.id);
  const scene =
    (editPinned || (!hosted && editing && whiteboardSaveIsAvailable())) &&
    stage?.teachingMode === 'whiteboard' &&
    owned &&
    stageDocumentWriteAccess(stage.id) === 'writable' &&
    current?.type === 'whiteboard-episode' &&
    current.stageId === stage.id &&
    isWhiteboardEpisodeContent(current.content)
      ? current
      : null;
  return { scene, locked };
}

export function useWhiteboardDraftLifecycle() {
  const { scene, locked } = useWhiteboardWorkspace();
  const stageId = scene?.stageId;
  const sceneId = scene?.id;
  const loadToken = peekStageSceneLoadToken();
  useEffect(() => () => useWhiteboardEditSession.getState().end(), [stageId, sceneId, loadToken]);
  useEffect(() => {
    if (scene) useWhiteboardEditSession.getState().seed(scene);
  }, [scene, loadToken]);
  return { scene, locked };
}

const emptyContent: WhiteboardEpisodeContent = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: { episodeId: '', title: '', lang: 'en', steps: [] },
};

export function useWhiteboardSurfaceState(): SurfaceState<
  WhiteboardEpisodeContent,
  WhiteboardObjectSelection | null
> {
  const { scene, locked } = useWhiteboardWorkspace();
  const { source, history, selection, undo, redo } = useWhiteboardEditSession();
  const current = scene !== null && source === scene;
  return {
    content: (current ? history?.present : undefined) ?? scene?.content ?? emptyContent,
    selection: current ? selection : null,
    hasSelection: current && selection !== null,
    history: current
      ? {
          canUndo: !locked && Boolean(history?.past.length),
          canRedo: !locked && Boolean(history?.future.length),
          undo,
          redo,
        }
      : undefined,
    insertItems: [],
    floatingActions: [],
    commands: [],
  };
}
