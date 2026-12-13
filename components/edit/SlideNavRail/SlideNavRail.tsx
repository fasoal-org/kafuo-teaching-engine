'use client';

import { BoardRail } from '../surfaces/whiteboard/BoardRail';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, Reorder, motion, useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useIsDesktop } from '@/lib/brand/brand-context';
import { BrandLockup } from '@/components/brand/brand-lockup';
import { useStageStore } from '@/lib/store';
import { useSettingsStore } from '@/lib/store/settings';
import { useI18n } from '@/lib/hooks/use-i18n';
import { useDeletedSceneRecycle } from '@/lib/edit/deleted-scene-recycle';
import { duplicateSlideScene } from '@/lib/edit/slide-defaults';
import {
  createBlankEditableScene,
  insertSceneAtIndex,
  inOrderOf,
  isBlankSlideScene,
  isOnlySceneAtItsPosition,
  keepsTeachingOrder,
  rebuildsBankCheckQuiz,
  type EditableSceneType,
  teachingSkillsForInsertion,
  teachingStageForInsertion,
} from '@/lib/edit/scene-defaults';
import { SCENE_CREATION_ENABLED } from '@/lib/edit/scene-creation-enabled';
import { CHROME_DURATION_MS, CHROME_EASE, CHROME_EASE_CSS } from '@/lib/edit/transitions';
import { useInWorkbenchPanel } from '@/lib/workbench/panel-context';
import type { Scene } from '@/lib/types/stage';
import { ThumbItem } from './ThumbItem';
import { InsertionZone } from './InsertionZone';
import { RegenerateSlideDialog } from '@/components/edit/RegenerateSlideDialog';
import {
  canRegenerateScene,
  fetchRegenerationGate,
  regenerationCanFill,
  type RegenerationGate,
} from '@/lib/edit/scene-regeneration-client';
import { isTeachingPackageGrantSession } from '@/lib/persistence/grant-session';
import { runNarrationAudioRegeneration } from '@/lib/edit/narration-audio-client';
import { NARRATION_DELETED_IMAGE_ISSUE_CODE } from '@/lib/edit/dangling-element-actions';
import {
  FLOW_POSITION_REFUSAL_CODE,
  holdStageAutosave,
  isStageEditingLocked,
  onStageSaveConflict,
  type StageAutosaveHold,
  useStageEditingLocked,
} from '@/lib/store/stage';
import { GenerateSlideForPartDialog } from '@/components/edit/GenerateSlideForPartDialog';
import { MovePartDialog } from '@/components/edit/MovePartDialog';
import { LessonPartsPanel, type LessonPartsMode } from '@/components/edit/LessonPartsPanel';
import {
  canInsertScene,
  fetchContentUnits,
  fetchInsertionGate,
  type ContentUnitsResponse,
  type InsertionGate,
  type InsertionPosition,
} from '@/lib/edit/scene-insertion-client';

// Collapsed, the rail is a slim edge handle — just wide enough to hold the
// expand chevron — rather than a narrow column of page numbers. The point of
// collapsing is to give the horizontal space back to the canvas, so it keeps
// almost none; the handle is the only thing that survives, so the rail can be
// brought back.
const RAIL_HANDLE_PX = 16;
const RAIL_MIN_PX = 180;
const RAIL_MAX_PX = 360;
/** ED-5: the longest a rail drag holds the autosave. */
const DRAG_HOLD_MAX_MS = 30_000;

/**
 * Pro mode slide-navigation left rail (Studio Editor aesthetic).
 *
 * Layout: a vertical thumbnail strip with monospaced index captions
 * below each tile, inter-thumb "+" insertion zones revealed on hover,
 * and a collapse chevron on the rail/slide boundary. All scene types are
 * first-class — slides render a live `ThumbnailSlide`, non-slide scenes
 * get a type-icon stub but stay clickable, draggable, and right-clickable
 * so page-level management is uniform across the deck.
 *
 * Visuals: low-chroma zinc surface + single violet brand accent, no
 * per-row chrome (rejected `EditModeSidebar` pattern). Drag uses an
 * explicit grip handle on the thumb so the whole tile remains
 * click-to-switch.
 */
export function SlideNavRail() {
  const { t } = useI18n();
  const router = useRouter();
  const isDesktop = useIsDesktop();
  const inWorkbenchPanel = useInWorkbenchPanel();
  const scenes = useStageStore.use.scenes();
  const currentSceneId = useStageStore.use.currentSceneId();
  const setCurrentSceneId = useStageStore.use.setCurrentSceneId();
  const setScenes = useStageStore.use.setScenes();
  const insertSceneAfter = useStageStore.use.insertSceneAfter();
  const deleteScene = useStageStore.use.deleteScene();
  const stage = useStageStore.use.stage();
  const stageId = stage?.id;
  // Single-slide regeneration (single-slide-regeneration-plan §12.1): the
  // action exists only for an editable package Stage under a write grant.
  const [gateState, setGateState] = useState<{
    stageId: string;
    gate: RegenerationGate | null;
  } | null>(null);
  // Keyed by Stage, so a navigation never shows the previous Stage's answer.
  const regenerationGate = gateState && gateState.stageId === stageId ? gateState.gate : null;
  const [regenerating, setRegenerating] = useState<{
    id: string;
    title: string;
    type: 'slide' | 'quiz';
    /** Narration only, from the deleted-image warning (D-5 A). */
    mode?: 'narration';
  } | null>(null);
  // A scene's missing narration audio, regenerated on the server (4 Oct 2026).
  const [regeneratingAudio, setRegeneratingAudio] = useState<ReadonlySet<string>>(() => new Set());

  // Reviewer-generated slide for an uncovered lesson part
  // (reviewer-generated-slide-for-lesson-part-plan §5): the insertion gate and
  // the lesson parts, both keyed by Stage like the regeneration gate.
  const [insertionGateState, setInsertionGateState] = useState<{
    stageId: string;
    gate: InsertionGate | null;
  } | null>(null);
  const insertionGate =
    insertionGateState && insertionGateState.stageId === stageId ? insertionGateState.gate : null;
  const [contentUnitsState, setContentUnitsState] = useState<{
    stageId: string;
    data: ContentUnitsResponse | null;
    failed: boolean;
  } | null>(null);
  const contentUnits =
    contentUnitsState && contentUnitsState.stageId === stageId ? contentUnitsState : null;
  // The open insertion dialog: units pre-filled (panel) or position fixed ("+").
  // Keyed by Stage: the rail outlives a Stage switch, and a dialog opened for
  // one Stage must never render (or resend its request) for the next.
  const [insertingState, setInserting] = useState<{
    stageId: string;
    unitIds?: string[];
    position?: InsertionPosition;
  } | null>(null);
  const inserting = insertingState && insertingState.stageId === stageId ? insertingState : null;
  // A previous Stage's dialog is forgotten on a switch (its run, if any, keeps
  // its own handle and settles on its own).
  useEffect(() => {
    setInserting((current) => (current && current.stageId !== stageId ? null : current));
  }, [stageId]);
  // The Stage whose insertion run is in flight here: only THAT Stage's rail
  // refuses mutations (the lock itself is Stage-scoped too).
  const [runningInsertionStageId, setRunningInsertionStageId] = useState<string | null>(null);
  const insertionRunning = runningInsertionStageId !== null && runningInsertionStageId === stageId;
  // True while an insertion holds the Stage-wide editing lock (plan §5.1).
  const editingLocked = useStageEditingLocked(stageId);
  // Owner, 14 Nov 2026: a lesson part moving between slides (two regenerations),
  // keyed by Stage like the insertion dialog.
  const [movingState, setMoving] = useState<{ stageId: string; unitId: string } | null>(null);
  const moving = movingState && movingState.stageId === stageId ? movingState : null;
  const [moveRunning, setMoveRunning] = useState(false);
  // Same-tab mutual exclusion (plan §11.7): an insertion never starts while a
  // slide or audio regeneration (or a part move) is open or in flight here, and
  // neither starts while an insertion runs.
  const localGenerationRunning = regenerating !== null || regeneratingAudio.size > 0 || moveRunning;
  const insertionBusy = insertionRunning || editingLocked;
  /** Every rail mutation refuses while an insertion runs (no-op, no dirt). */
  const refuseWhileInserting = useCallback(() => {
    if (!insertionRunning && !isStageEditingLocked(stageId)) return false;
    toast.warning(t('edit.slideInsertion.lockedNotice'));
    return true;
  }, [insertionRunning, stageId, t]);

  const insertionRequest = useRef(0);
  // The Stage on screen now: a callback bound to an earlier Stage (a run that
  // settles after a switch) must not touch the current Stage's state.
  const currentStageIdRef = useRef(stageId);
  currentStageIdRef.current = stageId;
  // Re-read on Stage change, on every dialog/panel open (the gate's `running`
  // must be fresh) and after a slide was added (coverage changed).
  const refreshInsertion = useCallback(async () => {
    if (!stageId || !isTeachingPackageGrantSession()) return;
    if (currentStageIdRef.current !== stageId) return;
    const request = ++insertionRequest.current;
    const gate = await fetchInsertionGate(stageId).catch(() => null);
    if (request !== insertionRequest.current) return;
    setInsertionGateState({ stageId, gate });
    if (!canInsertScene(gate)) return;
    try {
      const data = await fetchContentUnits(stageId);
      if (request !== insertionRequest.current) return;
      setContentUnitsState({ stageId, data, failed: false });
    } catch {
      if (request !== insertionRequest.current) return;
      setContentUnitsState((current) => ({
        stageId,
        data: current?.stageId === stageId ? current.data : null,
        failed: true,
      }));
    }
  }, [stageId]);
  useEffect(() => {
    void refreshInsertion();
  }, [refreshInsertion]);
  // The "+" zones' third choice exists only when the gate allows an insertion.
  const canGenerateWithAi = canInsertScene(insertionGate);
  const lessonPartsMode: LessonPartsMode | null =
    !insertionGate || insertionGate.capability !== 'write' || !insertionGate.editable
      ? null
      : insertionGate.supported
        ? 'units'
        : insertionGate.unsupportedReason === 'no_content_units'
          ? 'no-parts'
          : null;
  const openInsertion = useCallback(
    (entry: { unitIds?: string[]; position?: InsertionPosition }) => {
      if (!stageId || refuseWhileInserting()) return;
      setInserting({ ...entry, stageId });
      void refreshInsertion();
    },
    [refreshInsertion, refuseWhileInserting, stageId],
  );
  const sceneRefs = useMemo(
    () => scenes.map((scene) => ({ id: scene.id, title: scene.title })),
    [scenes],
  );

  const regenerateAudio = useCallback(
    async (sceneId: string) => {
      if (!stageId || refuseWhileInserting()) return;
      setRegeneratingAudio((current) => new Set(current).add(sceneId));
      try {
        const outcome = await runNarrationAudioRegeneration({ stageId, sceneId });
        if (outcome.kind === 'success') toast.success(t('edit.narrationAudio.success'));
        else if (outcome.kind === 'partial') {
          toast.warning(t('edit.narrationAudio.partial', { missing: outcome.missing }));
        } else if (outcome.kind === 'not-durable') {
          toast.error(t('edit.narrationAudio.notDurable'));
        } else if (outcome.kind === 'failed') {
          toast.error(t('edit.narrationAudio.failed', { code: outcome.code }));
        }
      } finally {
        setRegeneratingAudio((current) => {
          const next = new Set(current);
          next.delete(sceneId);
          return next;
        });
      }
    },
    [refuseWhileInserting, stageId, t],
  );
  useEffect(() => {
    if (!stageId || !isTeachingPackageGrantSession()) return;
    let cancelled = false;
    void fetchRegenerationGate(stageId)
      .then((gate) => {
        if (!cancelled) setGateState({ stageId, gate });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [stageId]);
  // A slide changed elsewhere: the editor now shows the server copy.
  useEffect(
    () =>
      onStageSaveConflict((conflict) => {
        if (conflict.stageId !== stageId) return;
        // ED-3: the server kept a page that is alone in its part of the lesson.
        if (conflict.code === FLOW_POSITION_REFUSAL_CODE) {
          toast.warning(
            t('edit.nav.deleteOnlyOfPartKeep', {
              defaultValue:
                'This is the only page of its part of the lesson, so it cannot be deleted.',
            }),
          );
          return;
        }
        toast.warning(
          t(
            conflict.code === 'PRECONDITION_REQUIRED'
              ? 'edit.slideRegeneration.reloadNotice'
              : 'edit.slideRegeneration.conflictNotice',
          ),
        );
      }),
    [stageId, t],
  );
  const collapsed = useSettingsStore((s) => s.editRailCollapsed);
  const setCollapsed = useSettingsStore((s) => s.setEditRailCollapsed);
  const persistedWidth = useSettingsStore((s) => s.editRailWidth);
  const setPersistedWidth = useSettingsStore((s) => s.setEditRailWidth);
  const prefersReducedMotion = useReducedMotion();

  // Drag-to-resize.
  //
  // We mutate the rail's `style.width` directly on the DOM during pointer
  // move (bypassing React entirely) and only commit the final width to the
  // settings store on pointer-up. This is what makes the handle feel glued
  // to the cursor: there's no React render → reconcile → DOM commit
  // latency between move events and the visible width change.
  //
  // Pointer Events (with `setPointerCapture` on the handle) replace the
  // older `document` mousemove/mouseup binding. With capture, the handle
  // receives `pointerup` / `pointercancel` even if the cursor leaves the
  // window, the OS reclaims focus, or a tab switch interrupts the gesture
  // — none of which fire `document` mouseup, which previously left the
  // rail stuck in a "drag is still in progress" state until remount.
  //
  // `isDragging` is still React state so we can turn off the CSS
  // `transition: width` for the duration of the gesture — otherwise the
  // 280ms tween from the collapse/expand animation would fight every
  // direct width write.
  const railRef = useRef<HTMLElement>(null);
  const dragStateRef = useRef<{
    startX: number;
    startWidth: number;
    lastWidth: number;
    pointerId: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const cleanupDrag = useCallback(() => {
    dragStateRef.current = null;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    setIsDragging(false);
  }, []);

  const handleResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (collapsed) return;
      // Only primary button; ignore right-click / middle-click.
      if (e.button !== 0) return;
      e.preventDefault();
      const target = e.currentTarget;
      // Pointer capture guarantees this element receives pointermove /
      // pointerup / pointercancel for the duration of the gesture, even
      // when the cursor leaves the window.
      try {
        target.setPointerCapture(e.pointerId);
      } catch {
        // Spec-wise `setPointerCapture` can only throw `InvalidPointerId`,
        // which shouldn't happen inside the same pointer's `pointerdown`.
        // This catch is paranoia, NOT a real fallback: if capture
        // genuinely fails the gesture still tracks for in-window moves
        // but `pointerup` outside the handle's bbox won't route here and
        // the rail will stay in `isDragging` until SlideNavRail
        // unmounts. The pointermove path remains useful so dropping the
        // throw on the floor is preferable to bailing the gesture.
      }
      dragStateRef.current = {
        startX: e.clientX,
        startWidth: persistedWidth,
        lastWidth: persistedWidth,
        pointerId: e.pointerId,
      };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      setIsDragging(true);
    },
    [collapsed, persistedWidth],
  );

  const handleResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    // In an RTL page (Arabic) the rail sits on the right and grows to the left, so a
    // leftward drag widens it.
    const sign = getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1;
    const delta = (e.clientX - drag.startX) * sign;
    const next = Math.min(RAIL_MAX_PX, Math.max(RAIL_MIN_PX, drag.startWidth + delta));
    drag.lastWidth = next;
    if (railRef.current) railRef.current.style.width = `${next}px`;
  }, []);

  const handleResizeEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Capture may already have been released by a pointercancel.
      }
      // Commit final width to persisted settings exactly once per gesture.
      // React will re-render with `style.width = persistedWidth`, which
      // matches the DOM value we already wrote — no visual jump.
      setPersistedWidth(drag.lastWidth);
      cleanupDrag();
    },
    [cleanupDrag, setPersistedWidth],
  );

  useEffect(
    () => () => {
      // Belt and suspenders: clear any document-level overrides on unmount.
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    },
    [],
  );

  const slideCount = useMemo(() => scenes.filter((s) => s.type === 'slide').length, [scenes]);
  // For non-slide scenes (no recreate path), only allow delete if there's
  // more than one scene overall — otherwise the deck would become empty.
  const totalScenes = scenes.length;

  // Owner, 26 Nov 2026: a slide dropped into another part of the lesson broke its
  // teaching order (every new slide and Submit were then refused). The order before
  // the drag is kept, and a drop that breaks a sound order is put back with the
  // reason; moving a slide within its own part stays free. A lesson whose order was
  // already broken (an older drag) is never put back, so dragging can repair it.
  const dragStartScenes = useRef<Scene[] | null>(null);
  // ED-5 (critical items, 27 Nov 2026): every drag step reorders the store, and a drag
  // held past the 500 ms debounce autosaved an order the drop then put back. The
  // autosave is held for the whole drag, so only the order the drop keeps is saved.
  const dragHold = useRef<{ hold: StageAutosaveHold; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  const releaseDragHold = useCallback(() => {
    if (!dragHold.current) return;
    clearTimeout(dragHold.current.timer);
    dragHold.current.hold.release();
    dragHold.current = null;
  }, []);
  // Never left held: a Stage switch or an unmount mid-drag lifts it, and at most
  // DRAG_HOLD_MAX_MS (a drag end the motion library never reports).
  useEffect(() => releaseDragHold, [stageId, releaseDragHold]);
  const handleDragStart = useCallback(() => {
    dragStartScenes.current = useStageStore.getState().scenes;
    releaseDragHold();
    const dragStageId = useStageStore.getState().stage?.id;
    if (dragStageId) {
      dragHold.current = {
        hold: holdStageAutosave(dragStageId),
        timer: setTimeout(releaseDragHold, DRAG_HOLD_MAX_MS),
      };
    }
  }, [releaseDragHold]);
  const handleDragEnd = useCallback(() => {
    try {
      const before = dragStartScenes.current;
      dragStartScenes.current = null;
      if (!before || !keepsTeachingOrder(before)) return;
      const current = useStageStore.getState().scenes;
      if (keepsTeachingOrder(current)) return;
      // Only the order goes back: a slide regenerated during the drag keeps its new content.
      const restored = inOrderOf(current, before);
      if (!restored) return;
      setScenes(restored);
      toast.warning(
        t('edit.nav.reorderAcrossParts', {
          defaultValue:
            'This slide belongs to another part of the lesson, so it went back to its place. A slide can only move within its own part.',
        }),
      );
    } finally {
      // After the revert: the save the release schedules writes the order that stays.
      releaseDragHold();
    }
  }, [releaseDragHold, setScenes, t]);

  const onReorderIds = useCallback(
    (newOrder: string[]) => {
      // Fires on every drag step: refuse silently while an insertion runs.
      if (insertionRunning || isStageEditingLocked(stageId)) return;
      const byId = new Map(scenes.map((s) => [s.id, s] as const));
      const next: Scene[] = newOrder
        .map((id) => byId.get(id))
        .filter((s): s is Scene => Boolean(s));
      if (next.length !== scenes.length) return;
      const rebalanced = next.map((s, i) => (s.order === i + 1 ? s : { ...s, order: i + 1 }));
      setScenes(rebalanced);
    },
    [insertionRunning, scenes, setScenes, stageId],
  );

  const handleActivate = useCallback(
    (sceneId: string) => {
      if (sceneId === currentSceneId) return;
      // Switching to a non-slide scene is fine — Stage will auto-exit Pro
      // mode the moment the new scene is uneditable.
      setCurrentSceneId(sceneId);
    },
    [currentSceneId, setCurrentSceneId],
  );

  const handleInsertAt = useCallback(
    (insertIndex: number, type: EditableSceneType) => {
      if (!stage || refuseWhileInserting()) return;
      const title = type === 'slide' ? t('edit.nav.untitledSlide') : t('edit.sceneType.quiz');
      // A scene inserted into a Kafuo package stage inherits its teaching
      // stage from the previous scene (the first scene when inserting at 0),
      // so an editor-created scene stays submit-capable; the identity is
      // never inferred from titles. Never an objective check quiz's own
      // position (owner, 26 Nov 2026): after the lesson's last check quiz there
      // is no valid one, so the page is refused with the reason.
      const inheritedTeachingStage = teachingStageForInsertion(scenes, insertIndex, type);
      if (inheritedTeachingStage === null) {
        toast.warning(
          t('edit.nav.noPageAfterLastCheck', {
            defaultValue:
              "A page cannot be added after the lesson's last check quiz. Add it before that quiz.",
          }),
        );
        return;
      }
      // ED-6: on a Skills-governed package the page carries its position's Skills, so
      // Submit does not refuse it for having none (legacy packages get none).
      const teachingSkills = teachingSkillsForInsertion(
        scenes,
        insertIndex,
        inheritedTeachingStage,
        type,
      );
      const blank = createBlankEditableScene(type, stage.id, title, insertIndex + 1, {
        ...(inheritedTeachingStage !== undefined && { teachingStage: inheritedTeachingStage }),
        ...(teachingSkills && { teachingSkills }),
      });
      // A rebuilt check quiz is served from the question bank like its siblings.
      const scene: Scene = rebuildsBankCheckQuiz(scenes, inheritedTeachingStage, type)
        ? { ...blank, questionSource: 'bank' }
        : blank;
      setScenes(insertSceneAtIndex(scenes, scene, insertIndex));
      setCurrentSceneId(scene.id);
    },
    [refuseWhileInserting, scenes, setCurrentSceneId, setScenes, stage, t],
  );

  const handleDuplicate = useCallback(
    (sceneId: string) => {
      const source = scenes.find((s) => s.id === sceneId);
      if (!source || refuseWhileInserting()) return;
      const anchorIndex = scenes.findIndex((s) => s.id === sceneId);
      const newOrder = anchorIndex + 2;
      // Slide scenes get a deep clone with reseeded element IDs; non-slide
      // scenes just get a shallow id + title bump.
      const copy: Scene =
        source.type === 'slide'
          ? duplicateSlideScene(source, t('edit.nav.copySuffix'), newOrder)
          : {
              ...source,
              id: crypto.randomUUID(),
              title: `${source.title} ${t('edit.nav.copySuffix')}`,
              order: newOrder,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
      insertSceneAfter(sceneId, copy);
      setCurrentSceneId(copy.id);
    },
    [insertSceneAfter, refuseWhileInserting, scenes, setCurrentSceneId, t],
  );

  const handleDelete = useCallback(
    (sceneId: string) => {
      const source = scenes.find((s) => s.id === sceneId);
      if (!source || refuseWhileInserting()) return;
      // Hold deck-empty guard at the rail layer; the store doesn't enforce.
      if (source.type === 'slide' && slideCount <= 1) return;
      if (totalScenes <= 1) return;
      // Owner, 26 Nov 2026: a package scene alone at its flow position (an objective's
      // check quiz, an objective's last slide) is never deleted — without it the lesson
      // refuses every new slide and Submit, and the teacher cannot put it back.
      if (isOnlySceneAtItsPosition(scenes, source)) {
        // ED-2: "Regenerate it instead" only where Regenerate can fill the page — never a
        // question-bank quiz (refused BANK_QUIZ_NOT_REGENERABLE), a blank page (an empty
        // result is refused) or a page the gate offers no regeneration for.
        toast.warning(
          regenerationCanFill(regenerationGate, source)
            ? t('edit.nav.deleteOnlyOfPart', {
                defaultValue:
                  'This is the only page of its part of the lesson, so it cannot be deleted. Regenerate it instead.',
              })
            : t('edit.nav.deleteOnlyOfPartKeep', {
                defaultValue:
                  'This is the only page of its part of the lesson, so it cannot be deleted.',
              }),
        );
        return;
      }
      const index = scenes.findIndex((s) => s.id === sceneId);
      useDeletedSceneRecycle.getState().capture(source, index);
      deleteScene(sceneId);
      toast(t('edit.nav.deleted'), {
        description: source.title,
        duration: 5000,
        action: {
          label: t('edit.nav.undo'),
          onClick: (event) => {
            // The toast outlives the modal insertion dialog: refuse the restore
            // while an insertion holds the Stage, and keep the toast (and its
            // recycle entry) so the undo stays available afterwards.
            if (isStageEditingLocked(useStageStore.getState().stage?.id)) {
              event.preventDefault();
              toast.warning(t('edit.slideInsertion.lockedNotice'));
              return;
            }
            const entry = useDeletedSceneRecycle.getState().consume();
            if (!entry) return;
            // Stage-scope guard: if the user has navigated to a
            // different stage while the toast was up, the recycle
            // entry belongs to the previous stage and `insertSceneAfter`
            // would reject it on stage-id mismatch (silently losing the
            // deleted scene). Drop the undo when stages don't match
            // rather than blasting the entry into the wrong deck.
            const currentStage = useStageStore.getState().stage;
            if (!currentStage || currentStage.id !== entry.stageId) return;
            const live = useStageStore.getState().scenes;
            // Prepend path — `insertSceneAfter` requires an anchor, but
            // restoring index 0 (the previously-first slide) has no
            // predecessor to anchor on. Clamping `entry.index - 1` to 0
            // and inserting after `live[0]` would land the entry at
            // position 1 instead of 0. setScenes-with-rebalance
            // preserves the original "first slide" semantics.
            if (entry.index === 0 || live.length === 0) {
              useStageStore.getState().setScenes([entry.scene, ...live]);
              useStageStore.getState().setCurrentSceneId(entry.scene.id);
              return;
            }
            const anchorIndex = Math.min(entry.index - 1, live.length - 1);
            const anchor = live[anchorIndex];
            useStageStore.getState().insertSceneAfter(anchor.id, entry.scene);
            useStageStore.getState().setCurrentSceneId(entry.scene.id);
          },
        },
        onDismiss: () => useDeletedSceneRecycle.getState().clear(),
        onAutoClose: () => useDeletedSceneRecycle.getState().clear(),
      });
    },
    [deleteScene, refuseWhileInserting, regenerationGate, scenes, slideCount, totalScenes, t],
  );

  const canDeleteAny = totalScenes > 1;
  const canDeleteSlide = slideCount > 1;

  // Plain CSS transition mirrors playback `SceneSidebar` exactly: zero
  // motion.dev overhead, instant width updates while dragging. The earlier
  // `motion.aside animate={false}` still ran motion's element-tracking
  // pipeline per frame even with animation off, which produced the
  // perceptible drag lag the user reported.
  const widthTransitionCss = isDragging
    ? 'none'
    : prefersReducedMotion
      ? 'none'
      : `width ${CHROME_DURATION_MS}ms ${CHROME_EASE_CSS}`;

  return (
    <aside
      ref={railRef}
      data-testid="slide-nav-rail"
      data-collapsed={collapsed}
      // Mirrors playback SceneSidebar: white/translucent surface, soft
      // right border, backdrop blur. `overflow-hidden` clips tiles to
      // the rail's current width — without it, mid-drag widths leak
      // children rightward (the inner scroll body has overflow-x-hidden
      // but it sits inside this aside and only clips its own
      // descendants, not the aside's edge).
      //
      // Width is React-driven only outside drag gestures. During a drag,
      // `handleResizeStart` writes `style.width` directly on this element
      // for instant, cursor-locked tracking; React's render value would
      // arrive too late.
      className={cn(
        'relative flex h-full shrink-0 flex-col overflow-hidden',
        'border-e border-gray-100 dark:border-gray-800',
        'bg-white/80 dark:bg-slate-900/80 backdrop-blur-xl',
        'shadow-[2px_0_24px_rgba(0,0,0,0.02)] rtl:shadow-[-2px_0_24px_rgba(0,0,0,0.02)]',
      )}
      style={{
        width: collapsed ? RAIL_HANDLE_PX : persistedWidth,
        transition: widthTransitionCss,
      }}
    >
      {/* Resize handle — right edge, 6px hit zone, only enabled when
          expanded. Pointer Events with capture: once the gesture starts
          this element owns the move/up/cancel stream regardless of
          cursor location, so the rail can't get stuck in a "still
          dragging" state on alt-tab / window blur / cursor-leaves-
          window. */}
      {!collapsed && (
        <div
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          className="group absolute end-0 top-0 bottom-0 w-1.5 cursor-col-resize touch-none hover:bg-violet-400/30 dark:hover:bg-violet-500/30 active:bg-violet-500/50 transition-colors"
        >
          <div className="absolute end-0.5 top-1/2 -translate-y-1/2 w-0.5 h-8 rounded-full bg-gray-300 dark:bg-gray-600 group-hover:bg-violet-400 dark:group-hover:bg-violet-500 transition-colors" />
        </div>
      )}
      {/* Collapse / expand control. Two forms of one toggle (stable testid):
          - EXPANDED: a faint chevron on the rail/slide boundary, one register
            lighter than a pane seam because this is a boundary inside a pane.
          - COLLAPSED: the whole slim handle IS the control — a full-height edge
            strip with a centred chevron — so the rail that gave its width back to
            the canvas is still easy to find and bring back. */}
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label={t('edit.nav.expand')}
          title={t('edit.nav.expand')}
          data-testid="slide-nav-rail-collapse"
          className={cn(
            'absolute inset-0 z-10 flex items-center justify-center',
            'text-zinc-400/70 dark:text-zinc-500/70',
            'hover:bg-gray-100/80 hover:text-zinc-600 dark:hover:bg-gray-800/80 dark:hover:text-zinc-300',
            'focus-visible:outline-none focus-visible:bg-gray-100/80 focus-visible:text-zinc-600 focus-visible:ring-1 focus-visible:ring-violet-400/50 dark:focus-visible:bg-gray-800/80 dark:focus-visible:text-zinc-300',
            'active:bg-gray-200/90 active:text-zinc-700 dark:active:bg-gray-700/90 dark:active:text-zinc-200',
            'transition-colors duration-150',
          )}
        >
          <ChevronRight className="h-3 w-3 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-label={t('edit.nav.collapse')}
          title={t('edit.nav.collapse')}
          data-testid="slide-nav-rail-collapse"
          className={cn(
            'absolute end-0 top-1/2 z-10 flex h-8 w-6 -translate-y-1/2 items-center justify-center rounded-s-md',
            'text-zinc-400/70 dark:text-zinc-500/70',
            'hover:bg-gray-100/80 hover:text-zinc-600 dark:hover:bg-gray-800/80 dark:hover:text-zinc-300',
            'focus-visible:outline-none focus-visible:bg-gray-100/80 focus-visible:text-zinc-600 focus-visible:ring-1 focus-visible:ring-violet-400/50 dark:focus-visible:bg-gray-800/80 dark:focus-visible:text-zinc-300',
            'active:bg-gray-200/90 active:text-zinc-700 dark:active:bg-gray-700/90 dark:active:text-zinc-200',
            'transition-colors duration-150',
          )}
        >
          <ChevronLeft className="h-3 w-3 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}

      {/* Header band — mirrors playback `SceneSidebar`: brand lockup on
          the left (click → home). Height (h-10 + mt-3 + mb-1 = ~56px)
          matches playback so the chrome top edge stays at the same screen
          pixel across the mode swap. Inside the workbench panel the band
          is dropped entirely — its only other occupant, the collapse
          control, now lives on the rail/slide boundary — so the first
          thumbnail starts on the same 12px rhythm as the canvas. */}
      {!inWorkbenchPanel && !collapsed && (
        <div className="shrink-0 px-3 mt-3 mb-1 h-10 flex items-center">
          {!collapsed && !isDesktop && (
            <button
              type="button"
              onClick={() => router.push('/')}
              title={t('generation.backToHome')}
              className="flex items-center gap-2 cursor-pointer rounded-lg px-1.5 -mx-1.5 py-1 -my-1 hover:bg-gray-100/80 dark:hover:bg-gray-800/60 active:scale-[0.97] transition-all duration-150"
            >
              {/* Desktop client: the Electron title bar already shows the brand icon + name, so the edit rail doesn't repeat it;
                  returning home is handled by the edit bar's CommandBar back arrow. */}
              <BrandLockup
                logoClassName="h-6 w-auto"
                markClassName="size-6"
                textClassName="text-sm"
              />
            </button>
          )}
        </div>
      )}

      {/* Body — list padding (p-2 space-y-2) matches playback's scene
          list so spacing/density read the same. Collapsed, there is no body at
          all: the slim handle above is the whole rail. */}
      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-hide pt-1">
          <AnimatePresence initial={false}>
            <motion.div
              key="expanded-list"
              initial={prefersReducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.18, ease: CHROME_EASE }}
              className="p-2"
            >
              {lessonPartsMode ? (
                <LessonPartsPanel
                  mode={lessonPartsMode}
                  data={contentUnits?.data ?? null}
                  loadFailed={contentUnits?.failed ?? false}
                  busy={localGenerationRunning || insertionBusy}
                  onOpen={() => void refreshInsertion()}
                  onGenerate={(unitId) => openInsertion({ unitIds: [unitId] })}
                  onMove={(unitId) => {
                    if (!stageId || refuseWhileInserting()) return;
                    setMoving({ stageId, unitId });
                    void refreshInsertion();
                  }}
                  slideNumber={(sceneId) => {
                    const index = scenes.findIndex((scene) => scene.id === sceneId);
                    return index >= 0 ? index + 1 : null;
                  }}
                />
              ) : null}
              {stage?.teachingMode === 'whiteboard' ? (
                <BoardRail
                  key={stage.id}
                  scenes={scenes}
                  active={currentSceneId}
                  open={handleActivate}
                  locked={insertionBusy}
                />
              ) : (
                <Reorder.Group
                  axis="y"
                  values={scenes.map((s) => s.id)}
                  onReorder={onReorderIds}
                  as="ol"
                  className="m-0 list-none p-0"
                >
                  {/* Leading zone — hover the top padding to insert
                    before the first thumb. Hits the `+ at top` use
                    case the user called out. */}
                  {SCENE_CREATION_ENABLED && scenes[0] ? (
                    <InsertionZone
                      label={t('edit.nav.addPage')}
                      slideLabel={t('edit.sceneType.slide')}
                      quizLabel={t('edit.sceneType.quiz')}
                      onInsert={(type) => handleInsertAt(0, type)}
                      disabled={insertionBusy}
                      generateLabel={t('edit.slideInsertion.aiChoice')}
                      generateDisabled={localGenerationRunning || insertionBusy}
                      generateDisabledHint={t('edit.slideInsertion.busyHint')}
                      onGenerate={
                        canGenerateWithAi
                          ? () =>
                              openInsertion({
                                position: { afterSceneId: null, beforeSceneId: scenes[0]!.id },
                              })
                          : undefined
                      }
                    />
                  ) : null}
                  {scenes.map((scene, index) => (
                    <Fragment key={scene.id}>
                      <ThumbItem
                        scene={scene}
                        index={index}
                        onDragStart={handleDragStart}
                        onDragEnd={handleDragEnd}
                        active={scene.id === currentSceneId}
                        canDelete={scene.type === 'slide' ? canDeleteSlide : canDeleteAny}
                        onActivate={() => handleActivate(scene.id)}
                        onDuplicate={() => handleDuplicate(scene.id)}
                        onDelete={() => handleDelete(scene.id)}
                        // ED-7: a blank page cannot be filled by Regenerate (an empty result
                        // is refused): its menu offers «Generate with AI» at this place
                        // instead — the "+" zone right after it — when the lesson allows one.
                        onGenerateWithAi={
                          isBlankSlideScene(scene) && canGenerateWithAi
                            ? () =>
                                openInsertion({
                                  position: {
                                    afterSceneId: scene.id,
                                    beforeSceneId: scenes[index + 1]?.id ?? null,
                                  },
                                })
                            : undefined
                        }
                        onRegenerate={
                          canRegenerateScene(regenerationGate, scene) && !isBlankSlideScene(scene)
                            ? () => {
                                if (refuseWhileInserting()) return;
                                setRegenerating({
                                  id: scene.id,
                                  title: scene.title,
                                  type: scene.type === 'quiz' ? 'quiz' : 'slide',
                                });
                              }
                            : undefined
                        }
                        onRegenerateNarration={
                          canRegenerateScene(regenerationGate, scene) && scene.type === 'slide'
                            ? () => {
                                if (refuseWhileInserting()) return;
                                setRegenerating({
                                  id: scene.id,
                                  title: scene.title,
                                  type: 'slide',
                                  mode: 'narration',
                                });
                              }
                            : undefined
                        }
                        onDismissNarrationWarning={() => {
                          // The reviewer keeps the narration as it is (D-5 A).
                          if (refuseWhileInserting()) return;
                          const remaining = (scene.generationIssues ?? []).filter(
                            (issue) => issue.code !== NARRATION_DELETED_IMAGE_ISSUE_CODE,
                          );
                          useStageStore.getState().updateScene(scene.id, {
                            generationIssues: remaining.length > 0 ? remaining : undefined,
                          });
                        }}
                        onRegenerateAudio={
                          canRegenerateScene(regenerationGate, scene)
                            ? () => void regenerateAudio(scene.id)
                            : undefined
                        }
                        regeneratingAudio={regeneratingAudio.has(scene.id)}
                      />
                      {SCENE_CREATION_ENABLED && (
                        <InsertionZone
                          label={t('edit.nav.addPage')}
                          slideLabel={t('edit.sceneType.slide')}
                          quizLabel={t('edit.sceneType.quiz')}
                          onInsert={(type) => handleInsertAt(index + 1, type)}
                          disabled={insertionBusy}
                          generateLabel={t('edit.slideInsertion.aiChoice')}
                          generateDisabled={localGenerationRunning || insertionBusy}
                          generateDisabledHint={t('edit.slideInsertion.busyHint')}
                          onGenerate={
                            canGenerateWithAi
                              ? () =>
                                  openInsertion({
                                    position: {
                                      afterSceneId: scene.id,
                                      beforeSceneId: scenes[index + 1]?.id ?? null,
                                    },
                                  })
                              : undefined
                          }
                        />
                      )}
                    </Fragment>
                  ))}
                </Reorder.Group>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      )}
      {stageId && regenerating ? (
        <RegenerateSlideDialog
          open
          onOpenChange={(open) => {
            if (!open) setRegenerating(null);
          }}
          stageId={stageId}
          sceneId={regenerating.id}
          sceneTitle={regenerating.title}
          sceneType={regenerating.type}
          {...(regenerating.mode ? { mode: regenerating.mode } : {})}
        />
      ) : null}
      {stageId && inserting ? (
        <GenerateSlideForPartDialog
          key={stageId}
          open
          loadFailed={contentUnits?.failed ?? false}
          onOpenChange={(open) => {
            // Only this Stage's dialog: a run settling after a switch must not
            // close the next Stage's open dialog.
            const dialogStageId = stageId;
            if (!open)
              setInserting((current) => (current?.stageId === dialogStageId ? null : current));
          }}
          stageId={stageId}
          data={contentUnits?.data ?? null}
          scenes={sceneRefs}
          initialUnitIds={inserting.unitIds}
          fixedPosition={inserting.position}
          localGenerationRunning={localGenerationRunning}
          gateRunning={insertionGate?.running}
          onRunningChange={(running) => {
            const runStageId = stageId;
            setRunningInsertionStageId((current) =>
              running ? runStageId : current === runStageId ? null : current,
            );
            // Re-read after every settled run: a success or an "already
            // covered" refusal changes coverage, and a `busy` retry needs the
            // gate's current `running` (a frozen `unknown` retry resends its
            // own body, so the refresh cannot change it).
            if (!running) void refreshInsertion();
          }}
        />
      ) : null}
      {stageId && moving
        ? (() => {
            const unit = contentUnits?.data?.units.find((entry) => entry.id === moving.unitId);
            if (!unit) return null;
            return (
              <MovePartDialog
                key={`${stageId}:${moving.unitId}`}
                open
                onOpenChange={(open) => {
                  const dialogStageId = stageId;
                  if (!open)
                    setMoving((current) => (current?.stageId === dialogStageId ? null : current));
                }}
                stageId={stageId}
                unit={unit}
                data={contentUnits?.data ?? null}
                slides={scenes.map((scene) => ({
                  id: scene.id,
                  title: scene.title,
                  type: scene.type,
                  contentRole:
                    scene.content.type === 'slide'
                      ? ((scene.content as { contentRole?: string | null }).contentRole ?? null)
                      : null,
                }))}
                busy={insertionBusy || regenerating !== null || regeneratingAudio.size > 0}
                onRunningChange={(running) => {
                  setMoveRunning(running);
                  // Coverage changed after each settled run: re-read the parts.
                  if (!running) void refreshInsertion();
                }}
              />
            );
          })()
        : null}
    </aside>
  );
}
