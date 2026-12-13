import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { sceneEditorRegistry } from '@/lib/edit/scene-editor-registry';
import type { SceneEditorSurface } from '@/lib/edit/scene-editor-surface';
import { WhiteboardEpisodeEditor } from './WhiteboardEpisodeEditor';
import type { WhiteboardObjectSelection } from './whiteboard-edit-properties';
import { useWhiteboardSurfaceState } from './use-whiteboard-surface';

export const whiteboardEpisodeSurface: SceneEditorSurface<
  WhiteboardEpisodeContent,
  WhiteboardObjectSelection | null
> = {
  sceneType: 'whiteboard-episode',
  SurfaceComponent: WhiteboardEpisodeEditor,
  useSurfaceState: useWhiteboardSurfaceState,
};

sceneEditorRegistry.register(whiteboardEpisodeSurface);
