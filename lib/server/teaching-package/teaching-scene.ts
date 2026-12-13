import type { SceneOutline } from '@/lib/types/generation';

/** The two scene families that can teach source content. */
export function isTeachingScene(scene: Pick<SceneOutline, 'type'>): boolean {
  return scene.type === 'slide' || scene.type === 'whiteboard-episode';
}

/** An orientation episode in an opening Flow position is a structural book anchor. */
export function isWhiteboardOpening(
  outline: Pick<SceneOutline, 'type' | 'teachingRole' | 'teachingStage'>,
): boolean {
  return (
    outline.type === 'whiteboard-episode' &&
    outline.teachingRole === 'orientation' &&
    /^lesson_(opener|introduction|learning_map)$/.test(outline.teachingStage?.key ?? '')
  );
}

/** Teaching purpose uses the field owned by the scene's authored format. */
export function teachingRoleOf(
  outline: Pick<SceneOutline, 'type' | 'contentRole' | 'teachingRole'>,
) {
  return outline.type === 'whiteboard-episode' ? outline.teachingRole : outline.contentRole;
}

/** Selected source figures use the field owned by the scene's authored format. */
export function teachingFigureIdsOf(
  outline: Pick<SceneOutline, 'type' | 'suggestedImageIds' | 'sourceFigureIds'>,
): readonly string[] {
  return (
    (outline.type === 'whiteboard-episode' ? outline.sourceFigureIds : outline.suggestedImageIds) ??
    []
  );
}
