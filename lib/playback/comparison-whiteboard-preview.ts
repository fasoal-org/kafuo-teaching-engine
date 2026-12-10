'use client';

import { useEffect, useState } from 'react';

import { isWhiteboardRuntimeDigest } from '@/lib/delivery/whiteboard-episode-capability';
import { comparisonWhiteboardAudioStage } from '@/lib/playback/signed-whiteboard-step';
import type { Scene } from '@/lib/types/stage';
import {
  parseWhiteboardHostMessage,
  WHITEBOARD_BRIDGE_CHANNEL,
  WHITEBOARD_BRIDGE_VERSION,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  validateWhiteboardWebRun,
  type WhiteboardWebNarrationRun,
  type WhiteboardWebRuntimeArtifact,
} from './whiteboard-episode-bridge';

export type WhiteboardComparisonSelection = { version: string; revision: string };
type WhiteboardScene = Extract<Scene, { type: 'whiteboard-episode' }>;

function comparisonPreview(value: unknown, stageId: string, sceneId: string) {
  const data = value as {
    scene?: WhiteboardScene;
    artifact?: WhiteboardWebRuntimeArtifact;
    teachingModel?: { key?: unknown; version?: unknown };
    run?: WhiteboardWebNarrationRun;
    predecessors?: unknown[];
  } | null;
  const { scene, artifact, run, predecessors, teachingModel } = data ?? {};
  if (
    scene?.id !== sceneId ||
    scene.stageId !== stageId ||
    scene.type !== 'whiteboard-episode' ||
    scene.content?.type !== 'whiteboard-episode' ||
    typeof artifact?.html !== 'string' ||
    !isWhiteboardRuntimeDigest(artifact.sha256) ||
    teachingModel?.key !== 'g5' ||
    teachingModel.version !== 'g5.v16' ||
    typeof run?.audioId !== 'string' ||
    comparisonWhiteboardAudioStage(run.audioId) !== stageId ||
    run.stepId !== undefined ||
    run.canFinish !== true ||
    !Array.isArray(run.windows) ||
    !Array.isArray(predecessors)
  )
    return null;

  const program = scene.content.program;
  const load = parseWhiteboardHostMessage({
    channel: WHITEBOARD_BRIDGE_CHANNEL,
    v: WHITEBOARD_BRIDGE_VERSION,
    kind: 'load',
    episodes: [...predecessors, { episodeId: program?.episodeId, program, timeline: run.timeline }],
  });
  const episode = load?.kind === 'load' ? load.episodes.at(-1) : undefined;
  if (
    load?.kind !== 'load' ||
    !episode ||
    !run.windows.every((window) => window && typeof window === 'object') ||
    !validateWhiteboardWebRun(episode, run)
  )
    return null;
  return {
    scene,
    artifact,
    teachingModel: { key: teachingModel.key, version: teachingModel.version },
    run,
    predecessors: load.episodes.slice(0, -1),
  };
}

export function useComparisonWhiteboardPreview(
  selection: WhiteboardComparisonSelection | undefined,
  stageId: string,
  sceneId: string,
) {
  const partition =
    selection &&
    sceneId &&
    JSON.stringify([stageId, sceneId, selection.version, selection.revision]);
  const version = selection?.version;
  const revision = selection?.revision;
  const [loaded, setLoaded] = useState<{
    partition: string;
    preview: ReturnType<typeof comparisonPreview>;
  } | null>(null);
  const [lastPartition, setLastPartition] = useState(partition);
  if (lastPartition !== partition) {
    setLastPartition(partition);
    setLoaded(null);
  }

  useEffect(() => {
    if (!partition || version === undefined || revision === undefined) return;
    let active: AbortController | undefined;
    const load = () => {
      active?.abort();
      const request = new AbortController();
      active = request;
      const query = new URLSearchParams({ version, revision });
      const route = `/api/teaching-packages/whiteboard-comparison/${encodeURIComponent(stageId)}/${encodeURIComponent(sceneId)}`;
      void (async () => {
        let preview: ReturnType<typeof comparisonPreview> = null;
        try {
          const response = await fetch(`${route}?${query}`, {
            signal: request.signal,
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
          });
          if (response.ok) preview = comparisonPreview(await response.json(), stageId, sceneId);
        } catch {
          // No legacy fallback for a comparison without the exact measured run.
        }
        if (!request.signal.aborted) {
          setLoaded((previous) =>
            previous?.partition === partition &&
            previous.preview?.artifact.sha256 === preview?.artifact.sha256
              ? previous
              : { partition, preview },
          );
        }
      })();
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      window.removeEventListener('focus', load);
      active?.abort();
    };
  }, [partition, revision, sceneId, stageId, version]);
  return loaded && loaded.partition === partition ? loaded.preview : null;
}
