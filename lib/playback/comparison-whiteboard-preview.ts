'use client';

import { useEffect, useState } from 'react';
import { isWhiteboardTimeline } from '@openmaic/dsl';

import { isWhiteboardRuntimeDigest } from '@/lib/delivery/whiteboard-episode-capability';
import { comparisonWhiteboardAudioStage } from '@/lib/playback/signed-whiteboard-step';
import { fetchSceneRevisions } from '@/lib/persistence/scene-revision-registry';
import type { Scene } from '@/lib/types/stage';
import {
  afterEvidenceWrite,
  observeStageEvidence,
  trackAuthorEvidenceScope,
  playbackEvidenceScope,
  type WhiteboardEvidenceScope,
} from '@/lib/whiteboard/post-whiteboard-evidence';
import type { WhiteboardAuthorPlayback } from './whiteboard-author-player';
import type {
  WhiteboardAuthorParticipation,
  WhiteboardPreviewRunRequest,
} from './whiteboard-preview-run-sequence';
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

function parseStaffWhiteboardPreview(
  value: unknown,
  stageId: string,
  sceneId: string,
  author = false,
) {
  const data = value as {
    scene?: WhiteboardScene;
    artifact?: WhiteboardWebRuntimeArtifact;
    teachingModel?: { key?: unknown; version?: unknown };
    run?: WhiteboardWebNarrationRun;
    predecessors?: unknown[];
    rasters?: unknown;
    participation?: WhiteboardAuthorParticipation;
    versionId?: unknown;
  } | null;
  const { scene, artifact, run, predecessors, teachingModel, participation, versionId } =
    data ?? {};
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
    (participation === undefined
      ? run.canFinish !== true || run.startSentenceId !== undefined
      : run.canFinish !== false || typeof run.startSentenceId !== 'string') ||
    !Array.isArray(run.windows) ||
    !Array.isArray(predecessors)
  )
    return null;

  if (
    participation &&
    (!isWhiteboardTimeline(participation.timeline, scene.content, participation.timeMap) ||
      !Array.isArray(participation.speechActionIds) ||
      !Array.isArray(participation.actions) ||
      !participation.timeline.participation?.length ||
      participation.timeline.participation.some(
        ({ actionId, kind }) =>
          !participation.actions.some((action) => action.id === actionId && action.type === kind),
      ))
  )
    return null;

  const program = scene.content.program;
  const load = parseWhiteboardHostMessage({
    channel: WHITEBOARD_BRIDGE_CHANNEL,
    v: WHITEBOARD_BRIDGE_VERSION,
    kind: 'load',
    episodes: [
      ...predecessors,
      {
        episodeId: program?.episodeId,
        program,
        timeline: run.timeline,
        ...(data?.rasters !== undefined && { rasters: data.rasters }),
      },
    ],
  });
  const episode = load?.kind === 'load' ? load.episodes.at(-1) : undefined;
  if (
    load?.kind !== 'load' ||
    !episode ||
    // Generic load messages also accept unresolved authoring programs. Playback
    // has no filesystem or network fallback for an unbound source image.
    load.episodes.some(
      ({ rasters, program }) =>
        !rasters && program.steps.some(({ ops }) => ops.some(({ op }) => op === 'image')),
    ) ||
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
    rasters: episode.rasters,
    participation,
    versionId: author && typeof versionId === 'string' ? versionId : undefined,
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
    preview: ReturnType<typeof parseStaffWhiteboardPreview>;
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
        let preview: ReturnType<typeof parseStaffWhiteboardPreview> = null;
        try {
          const response = await fetch(`${route}?${query}`, {
            signal: request.signal,
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
          });
          if (response.ok)
            preview = parseStaffWhiteboardPreview(await response.json(), stageId, sceneId);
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

export function useAuthorWhiteboardPreview(scene: WhiteboardScene | null, readOnly = false) {
  return useAuthorPreviewState(scene, readOnly).preview;
}

export function useAuthorPreviewState(scene: WhiteboardScene | null, readOnly = false) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    source: WhiteboardScene;
    readOnly: boolean;
    preview:
      | (NonNullable<ReturnType<typeof parseStaffWhiteboardPreview>> & {
          evidenceScope: WhiteboardEvidenceScope;
        })
      | null;
  } | null>(null);
  const [selected, setSelected] = useState(scene);
  if (selected !== scene) {
    setSelected(scene);
    setLoaded(null);
  }

  useEffect(() => {
    if (!scene) return;
    const { stageId, id: sceneId } = scene;
    let active: AbortController | undefined;
    let previous: NonNullable<typeof loaded>['preview'] = null;
    let release: (() => void) | undefined;
    const load = () => {
      active?.abort();
      const request = new AbortController();
      active = request;
      // If a sibling PUT commits between the manifest and the preview GET,
      // discard the whole read and start again from the new saved manifest.
      const stopWatching = !readOnly ? observeStageEvidence(stageId, load) : undefined;
      if (stopWatching) request.signal.addEventListener('abort', stopWatching, { once: true });
      const read: typeof fetch = (input, init) =>
        fetch(input, { ...init, signal: request.signal, redirect: 'error' });
      void (async () => {
        let revision: number | undefined;
        let preview: NonNullable<typeof loaded>['preview'] = null;
        try {
          for (let pass = 0; pass < 2; pass++) {
            const saved = await fetchSceneRevisions(stageId, read);
            if (pass && saved?.rev === revision) break;
            if (request.signal.aborted) return;
            const savedScene = saved?.scenes.find(({ id }) => id === sceneId);
            if (saved && savedScene) {
              revision = saved.rev;
              const query = new URLSearchParams({
                [readOnly ? 'whiteboardStaffPreview' : 'whiteboardAuthorPreview']: '1',
                revision: String(revision),
              });
              const route = `/api/persistence/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
              const response = await read(`${route}?${query}`, {
                credentials: 'same-origin',
                cache: 'no-store',
              });
              if (response.status === 404 && !pass) continue;
              if (response.ok) {
                const parsed = parseStaffWhiteboardPreview(
                  await response.json(),
                  stageId,
                  sceneId,
                  true,
                );
                if (parsed)
                  preview = {
                    ...parsed,
                    evidenceScope: {
                      stageId,
                      sceneId,
                      stageRev: saved.rev,
                      sceneRev: savedScene.rev,
                    },
                  };
              }
            }
            break;
          }
        } catch {
          // The editor has no preview until the exact saved document and its media are verified.
        }
        if (request.signal.aborted) return;
        stopWatching?.();
        if (
          previous &&
          preview &&
          playbackEvidenceScope(previous.evidenceScope).stageRev === revision &&
          previous.artifact.sha256 === preview.artifact.sha256
        )
          return;
        release?.();
        previous = preview;
        if (preview && !readOnly) release = trackAuthorEvidenceScope(preview.evidenceScope, load);
        setLoaded({ source: scene, readOnly, preview });
      })();
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      window.removeEventListener('focus', load);
      active?.abort();
      release?.();
    };
  }, [scene, readOnly, attempt]);
  const result = loaded?.source === scene && loaded.readOnly === readOnly ? loaded : null;
  return {
    preview: result?.preview ?? null,
    loading: !!scene && !result,
    failed: !!result && !result.preview,
    retry: () => {
      setLoaded(null);
      setAttempt((n) => n + 1);
    },
  };
}

export async function openAuthorWhiteboardRun(
  scope: WhiteboardEvidenceScope,
  request: WhiteboardPreviewRunRequest,
  signal: AbortSignal,
  readOnly = false,
) {
  const { stageId, sceneId } = scope;
  const { identity, runIndex } = request;
  if (stageId !== identity.stageId || sceneId !== identity.sceneId) return null;
  let { stageRev } = readOnly ? scope : playbackEvidenceScope(scope);
  const query = new URLSearchParams({
    [readOnly ? 'whiteboardStaffPreview' : 'whiteboardAuthorPreview']: '1',
    revision: String(stageRev),
    run: String(runIndex),
  });
  const route = `/api/persistence/documents/${encodeURIComponent(stageId)}/scenes/${encodeURIComponent(sceneId)}`;
  while (!signal.aborted) {
    let stale = false;
    const run = await openPreviewRun(route, query, request, signal, () => {
      stale = true;
    });
    if (run || signal.aborted || !stale) return run;
    if (readOnly) {
      // Reopen only an unchanged scene after a sibling advanced the Stage.
      const manifest = await fetchSceneRevisions(stageId, (url, init) =>
        fetch(url, { ...init, signal, redirect: 'error' }),
      );
      if (
        !manifest ||
        signal.aborted ||
        manifest.rev <= stageRev ||
        manifest.scenes.find((s) => s.id === sceneId)?.rev !== scope.sceneRev
      )
        return null;
      query.set('revision', String(manifest.rev));
      return openPreviewRun(route, query, request, signal);
    }
    // A second save may overtake even the retry. Open a given revision at
    // most once, advancing only along acknowledged evidence-only writes.
    const saved = await afterEvidenceWrite(scope);
    if (saved.stageRev <= stageRev) return null;
    stageRev = saved.stageRev;
    query.set('revision', String(stageRev));
  }
  return null;
}

export function openComparisonWhiteboardRun(
  selection: WhiteboardComparisonSelection,
  request: WhiteboardPreviewRunRequest,
  signal: AbortSignal,
) {
  const { stageId, sceneId } = request.identity;
  const query = new URLSearchParams({ ...selection, run: String(request.runIndex) });
  const route = `/api/teaching-packages/whiteboard-comparison/${encodeURIComponent(stageId)}/${encodeURIComponent(sceneId)}`;
  return openPreviewRun(route, query, request, signal);
}

/** Staff can continue a held clip with Play inside the current comparison pane. */
export function comparisonWhiteboardPlayback(
  preview: NonNullable<ReturnType<typeof parseStaffWhiteboardPreview>>,
  selection: WhiteboardComparisonSelection,
): WhiteboardAuthorPlayback | undefined {
  const { scene, participation } = preview;
  if (!participation) return undefined;
  return {
    content: scene.content,
    scope: { stageId: scene.stageId, sceneId: scene.id },
    plan: participation,
    openRun: (request, signal) => openComparisonWhiteboardRun(selection, request, signal),
    resumeHoldOnPlay: true,
    presentHold: () => () => {},
  };
}

async function openPreviewRun(
  route: string,
  query: URLSearchParams,
  request: WhiteboardPreviewRunRequest,
  signal: AbortSignal,
  onStale?: () => void,
) {
  const { identity, runIndex, speechActionId } = request;
  const response = await fetch(`${route}?${query}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if (response.status === 404) onStale?.();
  if (!response.ok) return null;
  const saved = await response.json();
  const run = saved?.run as WhiteboardWebNarrationRun | undefined;
  if (
    saved?.runIndex !== runIndex ||
    saved?.speechActionId !== speechActionId ||
    typeof run?.audioId !== 'string' ||
    comparisonWhiteboardAudioStage(run.audioId) !== identity.stageId ||
    run.timeline?.episodeId !== identity.episodeId ||
    run.startSentenceId !== request.windows[0]?.sentenceId ||
    !Array.isArray(run.windows) ||
    run.windows.length !== request.windows.length ||
    request.windows.some((window, index) => {
      const received = run.windows[index];
      return (
        received?.sentenceId !== window.sentenceId ||
        received.startMs !== window.startMs ||
        received.endMs !== window.endMs
      );
    })
  )
    return null;
  return { identity, runIndex, speechActionId, audioId: run.audioId };
}
