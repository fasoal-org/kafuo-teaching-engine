import { readGrantLearnerKeyCookie } from '@/lib/persistence/grant-session';
import { MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES } from '@/lib/whiteboard/whiteboard-evidence-capture';
import {
  WHITEBOARD_BAND_HEIGHT,
  WHITEBOARD_MAX_BANDS,
} from '@/lib/whiteboard/whiteboard-pdf-contract';
import {
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { CLIENT_CAPABILITIES_HEADER, TE_WEB_DOCUMENT_CAPABILITIES } from './attempt-hold';
import {
  WHITEBOARD_COMPLETION_HEADER,
  WHITEBOARD_FALLBACK_QUERY,
  type WhiteboardFallback,
} from '@/lib/whiteboard/whiteboard-fallback-contract';

export interface CompletedWhiteboardStep {
  readonly stepId: string;
  readonly audioUrl: string;
  readonly sentenceId: string;
}

export async function fetchWhiteboardFallback(
  stageId: string,
  sceneId: string,
  learnerKey: string,
  runtimeDigest: string,
  completion: CompletedWhiteboardStep,
  signal: AbortSignal,
): Promise<WhiteboardFallback['bands'] | null> {
  if (readGrantLearnerKeyCookie() !== learnerKey) return null;
  const path = `/api/persistence/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
  const response = await fetch(`${path}?${WHITEBOARD_FALLBACK_QUERY}=1`, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: {
      'x-learner-key': learnerKey,
      [WHITEBOARD_COMPLETION_HEADER]: JSON.stringify({
        audioUrl: completion.audioUrl,
        sentenceId: completion.sentenceId,
      }),
      [CLIENT_CAPABILITIES_HEADER]: [
        TE_WEB_DOCUMENT_CAPABILITIES,
        WHITEBOARD_EPISODE_CAPABILITY,
        whiteboardRuntimeCapability(runtimeDigest),
      ].join(','),
    },
  });
  if (!response.ok || readGrantLearnerKeyCookie() !== learnerKey) return null;
  const value = await response.json();
  if (
    value?.stepId !== completion.stepId ||
    !Array.isArray(value.bands) ||
    !value.bands.length ||
    value.bands.length > WHITEBOARD_MAX_BANDS
  )
    return null;
  let bottom = 0;
  let bytes = 0;
  for (const band of value.bands) {
    if (
      !band ||
      band.top !== bottom ||
      band.width !== 1600 ||
      !Number.isInteger(band.height) ||
      band.height <= 0 ||
      band.height > WHITEBOARD_BAND_HEIGHT ||
      typeof band.pngBase64 !== 'string' ||
      band.pngBase64.length > MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES - bytes ||
      !/^iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(band.pngBase64)
    )
      return null;
    bottom += band.height;
    bytes += band.pngBase64.length;
  }
  return bottom === value.boardHeight ? value.bands : null;
}
