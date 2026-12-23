import { create } from 'zustand';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import {
  commitWhiteboardEpisode,
  createWhiteboardEpisodeHistory,
  redoWhiteboardEpisode,
  undoWhiteboardEpisode,
  type WhiteboardEpisodeHistory,
} from '@/lib/edit/whiteboard-episode-history';
import {
  captureWhiteboardSaveAnchor,
  isSameWhiteboardSaveTarget,
  type WhiteboardSaveAnchor,
} from '@/lib/edit/whiteboard-visual-save';
import { isStageEditingLocked, stageDocumentWriteAccess, useStageStore } from '@/lib/store/stage';
import {
  applyWhiteboardProperties,
  findWhiteboardEditObject,
  type WhiteboardEditScene,
  type WhiteboardObjectSelection,
  type WhiteboardPropertiesEdit,
} from './whiteboard-edit-properties';

import type { WhiteboardDraftTiming } from './timeline/draft-timing';
import {
  applyWhiteboardSequenceChange,
  type WhiteboardSequenceChange,
  type WhiteboardSequenceFailure,
  type WhiteboardSequenceLocation,
} from './timeline/sequence-edits';

type EditFailure = 'unavailable' | 'selection' | 'invalid' | WhiteboardSequenceFailure;

interface WhiteboardEditSession {
  readonly source: WhiteboardEditScene | null;
  readonly history: WhiteboardEpisodeHistory | null;
  readonly selection: WhiteboardObjectSelection | null;
  readonly failure: EditFailure | null;
  readonly saveAnchor: WhiteboardSaveAnchor | null;
  seed: (scene: WhiteboardEditScene, replaceDraft?: boolean) => void;
  select: (selection: WhiteboardObjectSelection) => void;
  apply: (changes: WhiteboardPropertiesEdit) => void;
  applySequence: (
    location: WhiteboardSequenceLocation,
    change: WhiteboardSequenceChange,
    timing: WhiteboardDraftTiming | null,
  ) => boolean;
  undo: () => void;
  redo: () => void;
  end: () => void;
}

export function currentWhiteboardDraftScene() {
  const { stage, isOwner, readOnly, getCurrentScene } = useStageStore.getState();
  const scene = getCurrentScene();
  if (
    !stage ||
    stage.teachingMode !== 'whiteboard' ||
    !isOwner ||
    readOnly ||
    stageDocumentWriteAccess(stage.id) !== 'writable' ||
    scene?.type !== 'whiteboard-episode' ||
    scene.stageId !== stage.id
  )
    return null;

  return scene;
}

function currentPredecessors(scene: WhiteboardEditScene): WhiteboardEpisodeContent[] | null {
  const predecessors: WhiteboardEpisodeContent[] = [];
  const ordered = [...useStageStore.getState().scenes].sort((a, b) => a.order - b.order);
  for (const entry of ordered) {
    if (entry === scene) return predecessors;
    if (entry.stageId !== scene.stageId || entry.order === scene.order) return null;
    if (entry.type === 'whiteboard-episode') predecessors.push(entry.content);
    else if (entry.type !== 'quiz') return null;
  }
  return null;
}

/** The board episodes that come after this one. */
function currentSuccessors(scene: WhiteboardEditScene): WhiteboardEpisodeContent[] {
  return [...useStageStore.getState().scenes]
    .filter(({ stageId, order }) => stageId === scene.stageId && order > scene.order)
    .sort((a, b) => a.order - b.order)
    .flatMap((entry) => (entry.type === 'whiteboard-episode' ? [entry.content] : []));
}

/** The workspace owns this local session. A different live source ends its draft. */
export const useWhiteboardEditSession = create<WhiteboardEditSession>((set, get) => {
  const empty = { source: null, history: null, selection: null, failure: null, saveAnchor: null };
  const isCurrent = () => {
    const { source } = get();
    return (
      source && source === currentWhiteboardDraftScene() && !isStageEditingLocked(source.stageId)
    );
  };
  const move = (change: (history: WhiteboardEpisodeHistory) => WhiteboardEpisodeHistory) => {
    const { history } = get();
    if (!history || !isCurrent()) return;
    set({ history: change(history), failure: null });
  };

  return {
    ...empty,
    seed: (source, replaceDraft = false) => {
      const active = get();
      if (source !== currentWhiteboardDraftScene()) return;
      if (
        !replaceDraft &&
        isSameWhiteboardSaveTarget(active.saveAnchor, source) &&
        (source === active.source || active.history?.present !== active.source?.content)
      ) {
        return;
      }
      set({
        ...empty,
        source,
        history: createWhiteboardEpisodeHistory(source.content),
        saveAnchor: captureWhiteboardSaveAnchor(source),
      });
    },
    select: (selection) => {
      const { history } = get();
      if (!history || !isCurrent() || !findWhiteboardEditObject(history.present, selection)) return;
      set({ selection, failure: null });
    },
    apply: (changes) => {
      const { source, history, selection } = get();
      if (!source || !history || !selection || !isCurrent()) {
        set({ failure: 'unavailable' });
        return;
      }
      const predecessors = currentPredecessors(source);
      if (!predecessors) {
        set({ failure: 'unavailable' });
        return;
      }
      const result = applyWhiteboardProperties(
        source,
        history.present,
        selection,
        changes,
        predecessors,
        currentSuccessors(source),
      );
      if (!result.ok) {
        set({ failure: result.reason });
        return;
      }
      set({ history: commitWhiteboardEpisode(history, result.content), failure: null });
    },
    applySequence: (location, change, timing) => {
      const { source, history } = get();
      if (!source || !history || !isCurrent()) {
        set({ failure: 'unavailable' });
        return false;
      }
      const predecessors = currentPredecessors(source);
      if (!predecessors) {
        set({ failure: 'unavailable' });
        return false;
      }
      const result = applyWhiteboardSequenceChange(
        source,
        history.present,
        location,
        change,
        predecessors,
        timing,
      );
      if (!result.ok) {
        set({ failure: result.reason });
        return false;
      }
      set({
        history: commitWhiteboardEpisode(history, result.content),
        ...(change.kind === 'move' ? { selection: null } : {}),
        failure: null,
      });
      return true;
    },
    undo: () => move(undoWhiteboardEpisode),
    redo: () => move(redoWhiteboardEpisode),
    end: () => set(empty),
  };
});
