import type { SpeechAction, WhiteboardEpisodeContent } from '@openmaic/dsl';

import { readSpeechConfig } from '@/lib/server/speech/config';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { prepareEpisodeNarration } from '@/lib/server/speech/episode-narration';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import {
  planEpisodeSentenceSegments,
  synthesizeEpisodeNarrationRun,
} from '@/lib/server/speech/narration-synthesis';
import { matchNativeNarrationFile } from '@/lib/server/speech/step-audio-file';
import { teachingRouteForStage } from '@/lib/server/speech/teaching-route';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { SacredQuote } from '@/lib/server/teaching-package/sacred-text';
import type { AppStage } from '@/lib/document-store/persistence-types';
import type { LegacySpeechAction } from '@/lib/types/action';
import type { AppScene } from '@/lib/types/stage';
import { rewriteSavedWhiteboardSentence, WhiteboardNarrationEditError } from './narration-edit';
import { stepNarrationPlanFor } from './step-narration';
import { buildWhiteboardEpisodeTimeline } from './timeline';

export interface CachedNarrationRepair {
  stageRevision: number;
  sceneRevision: number;
  stepId: string;
  sentenceId: string;
  previousText: string;
  text: string;
}

function unavailable(): never {
  throw new TeachingPackageError(
    'NARRATION_AUDIO_UNAVAILABLE',
    'This sentence repair requires measured cached speech already present in the same run.',
  );
}

/** Use AU02's Stage-local cache only, and prove the original run before publishing a revision. */
export async function rebuildCachedWhiteboardNarration(
  scene: Extract<AppScene, { type: 'whiteboard-episode' }>,
  stage: AppStage,
  edit: CachedNarrationRepair,
  sourceQuotes: readonly SacredQuote[],
): Promise<AppScene> {
  const previousStep = stepNarrationPlanFor(scene, edit.stepId);
  if (!previousStep) unavailable();

  const proposal = (() => {
    try {
      return rewriteSavedWhiteboardSentence(scene, edit, sourceQuotes);
    } catch (error) {
      if (!(error instanceof WhiteboardNarrationEditError)) throw error;
      throw new TeachingPackageError(
        error.code === 'stale_sentence' ? 'SCENE_REVISION_CONFLICT' : 'INVALID_REQUEST',
        error.message,
      );
    }
  })();
  if (proposal.kind === 'unchanged') return scene;
  const { content, actions } = proposal.scene;
  if (content.type !== 'whiteboard-episode' || !actions) unavailable();

  const original = scene.actions?.find(
    (action): action is SpeechAction =>
      action.type === 'speech' && action.id === proposal.invalidatedRunActionId,
  );
  const revised = actions.find(
    (action): action is SpeechAction =>
      action.type === 'speech' && action.id === proposal.invalidatedRunActionId,
  );
  const originalProvenance = original?.audioProvenance;
  if (!original?.audioId || !revised || !originalProvenance?.episodeSegmentMap) unavailable();
  const sentenceIds = new Set(
    originalProvenance.episodeSegmentMap.segments.flatMap(({ sentenceIds: ids }) => ids),
  );
  // AU02 caches by Stage and fingerprint, without a scene or hold label. The
  // original measured run must already contain the replacement text.
  if (
    !scene.content.program.steps.some(({ sentences }) =>
      sentences.some(({ id, text }) => sentenceIds.has(id) && text === edit.text),
    )
  )
    unavailable();

  const route = teachingRouteForStage(stage);
  if (!route) unavailable();
  const config = readSpeechConfig();
  const rebuild = async (episode: WhiteboardEpisodeContent, action: SpeechAction) => {
    const program = {
      ...episode.program,
      steps: episode.program.steps.flatMap((step) => {
        const sentences = step.sentences.filter(({ id }) => sentenceIds.has(id));
        return sentences.length ? [{ ...step, sentences }] : [];
      }),
    };
    const sentences = await prepareEpisodeNarration(program, {
      stage,
      stageId: scene.stageId,
      config,
      route,
      fallback: {
        providerId: route.providerId,
        modelId: route.modelId,
        voice: route.voiceId,
        speed: action.speed ?? 1,
        requestSpeed: action.speed,
      },
      actionSpeed: action.speed,
    });
    return synthesizeEpisodeNarrationRun({
      stageId: scene.stageId,
      action,
      sentences: sentences.map(planEpisodeSentenceSegments),
      config,
      synthesizeSentence: async () => unavailable(),
    });
  };

  try {
    const prior = await rebuild(scene.content, original);
    if (
      prior.provenance.fingerprint !== originalProvenance.fingerprint ||
      prior.format !== originalProvenance.responseFormat ||
      canonicalJson(prior.provenance.episodeSegmentMap) !==
        canonicalJson(originalProvenance.episodeSegmentMap) ||
      !(await matchNativeNarrationFile(
        scene.stageId,
        previousStep.sourceFileName,
        prior.bytes,
        false,
      ))
    ) {
      unavailable();
    }

    const next = await rebuild(content, revised);
    const fileName = narrationAudioFileName(revised.id, next.provenance.fingerprint, next.format);
    const { audioInvalidated: _invalidation, ...speech } = revised;
    const current: LegacySpeechAction = {
      ...speech,
      audioId: original.audioId,
      audioUrl: `/api/classroom-media/${scene.stageId}/audio/${fileName}`,
      audioProvenance: next.provenance,
    };
    const nextActions = actions.map((action) => (action === revised ? current : action));
    const map = episodeSentenceTimeMap(
      content,
      nextActions.flatMap((action) =>
        action.type === 'speech' ? [action.audioProvenance?.episodeSegmentMap] : [],
      ),
    );
    if (!map) unavailable();
    const timing = buildWhiteboardEpisodeTimeline(content, map, { actions: nextActions });
    if (timing.unresolvedWordCues.some(({ sentenceId }) => sentenceIds.has(sentenceId)))
      unavailable();

    const candidate: AppScene = { ...scene, content, actions: nextActions };
    if (!stepNarrationPlanFor(candidate, edit.stepId)) unavailable();
    if (!(await matchNativeNarrationFile(scene.stageId, fileName, next.bytes, true))) unavailable();
    return candidate;
  } catch {
    unavailable();
  }
}
