import { isWhiteboardEpisodeContent, sanitizeAudioProvenance } from '@openmaic/dsl';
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
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import type { AppScene } from '@/lib/types/stage';
import { whiteboardEvidenceInput } from './rendered-evidence';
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

async function comparisonNarration(scene: AppScene): Promise<WhiteboardWebNarrationRun | null> {
  if (scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(scene.content))
    return null;
  const actions = scene.actions ?? [];
  const [speech, anotherSpeech] = actions.filter((action) => action.type === 'speech');
  if (!speech || anotherSpeech || speech.audioInvalidated) return null;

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
  const audioId = `/api/classroom-media/${scene.stageId}/audio/${fileName}`;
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

  const timeMap = episodeSentenceTimeMap(scene.content, [segmentMap]);
  if (!timeMap) return null;
  const { timeline, unresolvedWordCues } = buildWhiteboardEpisodeTimeline(scene.content, timeMap, {
    actions,
  });
  if (timeline.participation?.length || unresolvedWordCues.length) return null;
  if (!(await verifyNativeNarrationRun(scene.stageId, fileName, segmentMap))) return null;

  const windows = timeMap.runs[0]!.sentences.map(({ sentenceId, startMs, endMs }) => ({
    sentenceId,
    startMs,
    endMs,
  }));
  return { audioId, windows, timeline, canFinish: true };
}

/** Build only for the live saved candidate proved by the existing comparison grant. */
export async function readNativeWhiteboardComparison(
  pool: Queryable,
  grant: VerifiedEditorGrant,
  sceneId: string,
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
  const source = scenes.find((scene) => scene.id === sceneId);
  if (source?.type !== 'whiteboard-episode' || source.stageId !== grant.stageId) return null;
  let run: WhiteboardWebNarrationRun | null;
  try {
    run = await comparisonNarration(source);
  } catch {
    // Invalid stored URLs or timing can't be replayed with an inferred clock.
    return null;
  }
  if (!run) return null;
  const { getRuntimeDocument } =
    await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
  const { html, sha256 } = getRuntimeDocument();
  if (Buffer.byteLength(html, 'utf8') > 3 * 1024 * 1024) return null;
  const input = whiteboardEvidenceInput(grant.stageId, sceneId, scenes, sha256);
  if (!input) return null;
  const episode = input.delivery.at(-1);
  if (!episode || !validateWhiteboardWebRun({ ...episode, timeline: run.timeline }, run))
    return null;
  if (!(await editorGrantCoversStage(pool, grant))) return null;

  const scene = {
    id: source.id,
    stageId: source.stageId,
    title: source.title,
    type: source.type,
    order: source.order,
    content: { type: source.type, formatVersion: 1, program: episode.program },
    actions: [],
  };
  return {
    artifact: { html, sha256 },
    teachingModel,
    run,
    scene,
    predecessors: input.delivery.slice(0, -1),
  };
}
