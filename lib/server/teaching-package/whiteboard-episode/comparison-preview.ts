import {
  isWhiteboardEpisodeContent,
  sanitizeAudioProvenance,
  type ActivityAction,
  type PauseAction,
  type SpeechAction,
  type WhiteboardTimeMap,
  type WhiteboardTimeline,
} from '@openmaic/dsl';
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  validateWhiteboardWebRun,
  type WhiteboardWebNarrationRun,
} from '@/lib/playback/whiteboard-episode-bridge';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { verifyNativeNarrationRun } from '@/lib/server/speech/step-audio-file';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { editorGrantCoversStage } from '@/lib/server/teaching-package/comparison-candidate';
import type { VerifiedEditorGrant } from '@/lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import type { AppScene } from '@/lib/types/stage';
import { whiteboardEvidenceInput } from './rendered-evidence';
import { readRenditionRasterDelivery, whiteboardProgramHasRaster } from './rendition-rasters';
import { whiteboardRuntimeDocumentForScenes } from './runtime-profile';
import { buildWhiteboardEpisodeTimeline } from './timeline';

async function readComparisonModel(pool: Queryable, grant: VerifiedEditorGrant) {
  const { rows } = await pool.query<{ key: string; version: string }>(
    `SELECT DISTINCT a.teaching_model_key AS key, a.teaching_model_version AS version
       FROM teaching_package_generation_attempts a
       JOIN document_stages s ON s.id = a.produced_stage_id
      WHERE a.tenant_id = $1 AND a.version_id = $2 AND s.id = $3
        AND a.status = 'succeeded' AND s.data->>'teachingMode' = 'whiteboard'`,
    [grant.tenantId, grant.versionId, grant.stageId],
  );
  return rows.length === 1 && isDevelopmentTeachingModel(rows[0]) ? rows[0] : null;
}

function savedNarration(scene: AppScene) {
  if (scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(scene.content))
    return null;
  const actions = scene.actions ?? [];
  const speech = actions.filter((action) => action.type === 'speech');
  const timeMap = episodeSentenceTimeMap(
    scene.content,
    speech.map((action) => {
      const provenance = sanitizeAudioProvenance(action.audioProvenance);
      const segmentMap = provenance?.episodeSegmentMap;
      return !action.audioInvalidated &&
        provenance &&
        segmentMap &&
        provenance.measuredDurationMs === segmentMap.durationMs
        ? segmentMap
        : null;
    }),
  );
  if (!timeMap) return null;
  const { timeline } = buildWhiteboardEpisodeTimeline(scene.content, timeMap, {
    actions,
  });
  return { speech, timeMap, timeline };
}

async function measuredPreviewRun(
  stageId: string,
  speech: SpeechAction,
  windows: WhiteboardTimeMap['runs'][number]['sentences'],
  timeline: WhiteboardTimeline,
  participating: boolean,
): Promise<WhiteboardWebNarrationRun | null> {
  const provenance = sanitizeAudioProvenance(speech.audioProvenance);
  const segmentMap = provenance?.episodeSegmentMap;
  const format = provenance?.responseFormat;
  if (
    !provenance ||
    !segmentMap ||
    provenance.measuredDurationMs !== segmentMap.durationMs ||
    !/^fp1:[A-Za-z0-9_-]{43}$/.test(provenance.fingerprint) ||
    (format !== 'mp3' && format !== 'wav')
  )
    return null;

  const fileName = narrationAudioFileName(speech.id, provenance.fingerprint, format);
  const audioId = `/api/classroom-media/${stageId}/audio/${fileName}`;
  const rawUrl = (speech as { audioUrl?: unknown }).audioUrl;
  if (typeof rawUrl !== 'string') return null;
  const source = new URL(rawUrl, 'https://comparison.invalid');
  if (
    !['http:', 'https:'].includes(source.protocol) ||
    source.pathname !== audioId ||
    source.search ||
    source.hash
  )
    return null;

  if (!(await verifyNativeNarrationRun(stageId, fileName, segmentMap))) return null;
  // A local author can mark a silent gap within one verified recording.
  // Bind the stop to that exact recording; a replacement must not inherit it.
  const stop = 'boardThinkingBreak' in speech ? speech.boardThinkingBreak : undefined;
  const at = stop && typeof stop === 'object' && 'fingerprint' in stop &&
    stop.fingerprint === provenance.fingerprint && 'atMs' in stop ? stop.atMs : undefined;
  return {
    audioId,
    ...(typeof at === 'number' && Number.isSafeInteger(at) &&
      windows.some((w) => w.startMs < at && at < w.endMs) && { thinkingBreakMs: at }),
    windows: windows.map(({ sentenceId, startMs, endMs }) => ({ sentenceId, startMs, endMs })),
    timeline,
    ...(participating ? { startSentenceId: windows[0]?.sentenceId } : {}),
    canFinish: !participating,
  };
}

async function savedPreview(
  pool: Queryable,
  scenes: AppScene[],
  stageId: string,
  sceneId: string,
  teachingModel: { key: string; version: string },
  mode: 'author' | 'comparison' | 'staff',
  runIndex = 0,
  includeArtifact = true,
) {
  const source = scenes.find((scene) => scene.id === sceneId);
  if (source?.type !== 'whiteboard-episode' || source.stageId !== stageId) return null;
  let run: WhiteboardWebNarrationRun | null;
  let narration: NonNullable<ReturnType<typeof savedNarration>>;
  try {
    const saved = savedNarration(source);
    if (!saved) return null;
    narration = saved;
    const speech = narration.speech[runIndex];
    const measured = narration.timeMap.runs[runIndex];
    const participating = Boolean(narration.timeline.participation?.length);
    if (!speech || !measured || (!participating && narration.speech.length !== 1)) return null;
    run = await measuredPreviewRun(
      stageId,
      speech,
      measured.sentences,
      narration.timeline,
      participating,
    );
  } catch {
    // Invalid stored URLs or timing can't be replayed with an inferred clock.
    return null;
  }
  if (!run) return null;
  const participating = Boolean(narration.timeline.participation?.length);
  const { html, sha256 } = await whiteboardRuntimeDocumentForScenes(scenes);
  if (Buffer.byteLength(html, 'utf8') > 3 * 1024 * 1024) return null;
  const input = whiteboardEvidenceInput(stageId, sceneId, scenes, sha256);
  if (!input) return null;
  const hasBoundWidget = narration.timeline.participation?.some(({ widgetInput }) => widgetInput);
  if (
    mode !== 'comparison' &&
    input.delivery.some(({ episodeId, program }) =>
      program.steps.some(({ ops }) =>
        ops.some(
          ({ op }) =>
            op === 'widget' && (!hasBoundWidget || episodeId !== source.content.program.episodeId),
        ),
      ),
    )
  )
    return null;
  let delivery = input.delivery;
  if (input.delivery.some(whiteboardProgramHasRaster)) {
    const resolved = await readRenditionRasterDelivery(
      pool,
      stageId,
      sha256,
      scenes,
      input.prefix.map(({ id }, index) => ({ id, episode: input.delivery[index]! })),
      'preview',
    );
    if (!resolved) return null;
    delivery = resolved.episodes;
    if (resolved.currentOpIndices.size) {
      // The preview omits references to images outside the bounded history.
      // Keep every retained op and widget on its original narration clock.
      const reindex = <T extends { stepId: string; opIndex: number }>(entry: T) => {
        const indices = resolved.currentOpIndices.get(entry.stepId);
        return indices ? { ...entry, opIndex: indices.indexOf(entry.opIndex) } : entry;
      };
      const timeline = {
        ...narration.timeline,
        entries: narration.timeline.entries.map(reindex).filter(({ opIndex }) => opIndex >= 0),
        participation: narration.timeline.participation?.map((hold) =>
          hold.widgetInput ? { ...hold, widgetInput: reindex(hold.widgetInput) } : hold,
        ),
      };
      narration = { ...narration, timeline };
      run = { ...run, timeline };
    }
  }
  const episode = delivery.at(-1);
  if (!episode || !validateWhiteboardWebRun({ ...episode, timeline: run.timeline }, run))
    return null;
  if (!includeArtifact) return { runIndex, speechActionId: narration.speech[runIndex]?.id, run };
  const scene = {
    id: source.id,
    stageId: source.stageId,
    title: source.title,
    type: source.type,
    order: source.order,
    content: { type: source.type, formatVersion: 1, program: episode.program },
    actions: [],
  };
  const holds = (source.actions ?? []).filter(
    (action): action is PauseAction | ActivityAction =>
      action.type === 'pause' || action.type === 'activity',
  );
  return {
    artifact: { html, sha256 },
    teachingModel,
    run,
    scene,
    predecessors: delivery.slice(0, -1),
    ...(episode.rasters && { rasters: episode.rasters }),
    ...(participating
      ? {
          participation: {
            timeMap: narration.timeMap,
            timeline: narration.timeline,
            speechActionIds: narration.speech.map(({ id }) => id),
            actions:
              mode === 'author'
                ? holds
                : holds.map((hold) =>
                    hold.type === 'pause'
                      ? hold
                      : {
                          type: hold.type,
                          id: hold.id,
                          pattern: hold.pattern,
                          prompt: hold.prompt,
                          inputType: hold.inputType,
                          evaluation: hold.evaluation,
                          ...(hold.conditional && { conditional: hold.conditional }),
                        },
                  ),
          },
        }
      : {}),
  };
}

/** Build only for the live saved candidate proved by the existing comparison grant. */
export async function readNativeWhiteboardComparison(
  pool: Queryable,
  grant: VerifiedEditorGrant,
  sceneId: string,
  runIndex?: number,
) {
  if (
    grant.purpose !== 'preview' ||
    grant.capability !== 'read' ||
    grant.comparisonRevision === undefined ||
    !(await editorGrantCoversStage(pool, grant))
  )
    return null;
  const teachingModel = await readComparisonModel(pool, grant);
  if (!teachingModel) return null;
  const scenes = await readStageScenesOn(pool, grant.stageId);
  const preview = await savedPreview(
    pool,
    scenes,
    grant.stageId,
    sceneId,
    teachingModel,
    'comparison',
    runIndex ?? 0,
    runIndex === undefined,
  );
  return preview && (await editorGrantCoversStage(pool, grant)) ? preview : null;
}

async function readCurrentDraftModel(
  pool: Queryable,
  grant: VerifiedEditorGrant,
  revision: number,
) {
  const { rows } = await pool.query<{ key: string; version: string }>(
    `SELECT v.teaching_model_key AS key, v.teaching_model_version AS version
       FROM teaching_package_versions v
       JOIN stage_meta m ON m.stage_id = v.current_stage_id
       JOIN document_stages s ON s.id = v.current_stage_id
       LEFT JOIN document_stage_revision r ON r.stage_id = v.current_stage_id
      WHERE v.id = $1 AND v.tenant_id = $2 AND v.current_stage_id = $3
        AND v.status IN ('draft', 'rejected') AND v.teaching_mode = 'whiteboard'
        AND m.owner_id = $4 AND m.deleted_at IS NULL
        AND s.data->>'teachingMode' = 'whiteboard' AND COALESCE(r.rev, 0) = $5`,
    [grant.versionId, grant.tenantId, grant.stageId, TEACHING_PACKAGE_STAGE_OWNER, revision],
  );
  const teachingModel = rows[0];
  return teachingModel && isDevelopmentTeachingModel(teachingModel) ? teachingModel : null;
}

/** An author can preview only a measured run from their exact current saved draft. */
export async function readNativeWhiteboardAuthorPreview(
  pool: Queryable,
  grant: VerifiedEditorGrant,
  sceneId: string,
  revision: number,
  runIndex?: number,
  access: 'author' | 'staff' = 'author',
) {
  const allowed =
    access === 'staff'
      ? grant.capability === 'read' && grant.purpose === 'preview'
      : grant.capability === 'write' && grant.purpose !== 'preview' && grant.purpose !== 'learner';
  if (!allowed || grant.comparisonRevision !== undefined) return null;
  const teachingModel = await readCurrentDraftModel(pool, grant, revision);
  if (!teachingModel) return null;
  const scenes = await readStageScenesOn(pool, grant.stageId);
  const preview = await savedPreview(
    pool,
    scenes,
    grant.stageId,
    sceneId,
    teachingModel,
    access,
    runIndex ?? 0,
    runIndex === undefined,
  );
  return preview && (await readCurrentDraftModel(pool, grant, revision))
    ? { ...preview, ...(access === 'author' && { versionId: grant.versionId }) }
    : null;
}
