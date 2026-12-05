'use client';

/**
 * GTP DG4: what the playback canvas must hide (`reveal` targets not yet revealed) and the
 * `annotate` marks to draw, for the scene it shows. Both are empty for every scene without
 * `reveal` / `annotate`, so today's scenes render as before.
 */
import { useMemo } from 'react';
import type { Action, AnnotateAction } from '@openmaic/dsl';
import { hiddenElementIdsFor } from '@/lib/choreography/lecture-marks';
import { lectureMarksFor, useLectureMarksStore } from '@/lib/store/lecture-marks';
import { useStageStore } from '@/lib/store/stage';

const NO_ACTIONS: readonly Action[] = [];

export function useLectureMarksView(sceneId: string): {
  /** `undefined` when nothing is hidden (the canvas prop stays absent, as today). */
  hiddenElementIds: string[] | undefined;
  annotations: readonly AnnotateAction[];
} {
  const actions = useStageStore(
    (state) => state.scenes.find((scene) => scene.id === sceneId)?.actions ?? NO_ACTIONS,
  ) as readonly Action[];
  const marks = lectureMarksFor(
    useLectureMarksStore((state) => state),
    sceneId,
  );
  const hidden = useMemo(
    () => hiddenElementIdsFor(actions, marks.revealedElementIds),
    [actions, marks.revealedElementIds],
  );
  return {
    hiddenElementIds: hidden.length > 0 ? hidden : undefined,
    annotations: marks.annotations,
  };
}
