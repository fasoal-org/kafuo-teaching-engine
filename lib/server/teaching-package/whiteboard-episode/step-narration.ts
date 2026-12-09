import {
  isWhiteboardEpisodeContent,
  sanitizeAudioProvenance,
  type WhiteboardSentenceTiming,
} from '@openmaic/dsl';

import { isValidClassroomId } from '@/lib/server/classroom-storage';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { isLearnerSessionRef, type VerifiedEditorGrant } from '../editor-grant';
import { isStaffPreviewGrant } from '../learner-audience';
import { decodeSigned, encodeSigned, grantSecret, sign } from '../signed-token';
import type { AppScene } from '@/lib/types/stage';
import { projectWhiteboardEpisodeParticipation } from './participation';

export interface ExistingStepNarration {
  fileName: string;
  stepId: string;
  durationMs: number;
  sentences: readonly Omit<WhiteboardSentenceTiming, 'words'>[];
}

/** Pin the whole existing run to one authored step with its original measured windows. */
export function stepNarrationFor(scene: AppScene, stepId: string): ExistingStepNarration | null {
  if (scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(scene.content))
    return null;
  const { content } = scene;
  const step = content.program.steps.find(({ id }) => id === stepId);
  const actions = scene.actions;
  if (!step?.sentences.length || !actions) return null;
  const speech = actions.filter((action) => action.type === 'speech');
  const map = episodeSentenceTimeMap(
    content,
    speech.map((action) => {
      const provenance = sanitizeAudioProvenance(action.audioProvenance);
      const segments = provenance?.episodeSegmentMap;
      return !action.audioInvalidated &&
        segments &&
        provenance.measuredDurationMs === segments.durationMs
        ? segments
        : null;
    }),
  );
  if (!map) return null;

  const index = map.runs.findIndex(
    ({ sentences }) =>
      sentences.length === step.sentences.length &&
      sentences.every(({ sentenceId }, offset) => sentenceId === step.sentences[offset]?.id),
  );
  const run = map.runs[index];
  const action = speech[index];
  if (!run || !action || run.sentences.at(-1)?.endMs !== run.durationMs) return null;
  try {
    const { participation } = projectWhiteboardEpisodeParticipation(content, map, actions);
    if (participation.some(({ runBoundary }) => runBoundary <= index)) return null;
  } catch {
    return null;
  }

  const provenance = sanitizeAudioProvenance(action.audioProvenance);
  const format = provenance?.responseFormat;
  if (
    !provenance ||
    !/^fp1:[A-Za-z0-9_-]{43}$/.test(provenance.fingerprint) ||
    (format !== 'mp3' && format !== 'wav') ||
    !isValidClassroomId(scene.stageId)
  )
    return null;
  const fileName = narrationAudioFileName(action.id, provenance.fingerprint, format);
  const audioUrl = (action as { audioUrl?: unknown }).audioUrl;
  if (typeof audioUrl !== 'string') return null;
  try {
    const url = new URL(audioUrl, 'https://classroom.invalid');
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.search ||
      url.hash ||
      url.pathname !== audioPath(scene.stageId, fileName)
    )
      return null;
  } catch {
    return null;
  }
  return {
    fileName,
    stepId,
    durationMs: run.durationMs,
    sentences: run.sentences.map(({ sentenceId, startMs, endMs, source }) => ({
      sentenceId,
      startMs,
      endMs,
      source,
    })),
  };
}

interface NativeStepAudioPin {
  sceneId: string;
  stepId: string;
  stageRevision: number;
  programDigest: string;
}

interface NativeStepAudioToken extends NativeStepAudioPin {
  kind: 'whiteboard-step-audio-v1';
  binding: string;
  fileName: string;
  exp: number;
}

const KIND = 'whiteboard-step-audio-v1';

function audioPath(stageId: string, fileName: string): string {
  return `/api/classroom-media/${stageId}/audio/${fileName}`;
}

function grantBinding(grant: VerifiedEditorGrant): string | null {
  if (
    process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true' ||
    !grantSecret() ||
    !isStaffPreviewGrant(grant) ||
    grant.capability !== 'read' ||
    grant.comparisonRevision !== undefined ||
    !grant.student?.studentRef ||
    !isLearnerSessionRef(grant.learnerRef) ||
    !isValidClassroomId(grant.stageId) ||
    !Number.isSafeInteger(grant.exp) ||
    grant.exp <= Date.now()
  )
    return null;
  return sign(
    JSON.stringify([
      KIND,
      grant.tenantId,
      grant.versionId,
      grant.stageId,
      grant.learnerRef,
      grant.student.studentRef,
    ]),
  );
}

/** Issue only from a verified projection. The URL cannot authorize a different grant. */
export function signNativeStepAudio(
  grant: VerifiedEditorGrant,
  pin: NativeStepAudioPin,
  fileName: string,
): string | null {
  const binding = grantBinding(grant);
  if (!binding || !/^tts-[A-Za-z0-9_-]+\.(mp3|wav)$/.test(fileName)) return null;
  const token = encodeSigned<NativeStepAudioToken>({
    ...pin,
    kind: KIND,
    binding,
    fileName,
    exp: grant.exp,
  });
  return `${audioPath(grant.stageId, fileName)}?wbAudio=${token}`;
}

/** Verify link integrity and cookie scope. The caller still needs fresh step authorization. */
export function readNativeStepAudioLink(
  grant: VerifiedEditorGrant,
  fileName: string,
  params: URLSearchParams,
): NativeStepAudioPin | null {
  const binding = grantBinding(grant);
  const token = params.get('wbAudio');
  if (
    !binding ||
    !token ||
    token.length > 4096 ||
    params.size !== 1 ||
    !/^tts-[A-Za-z0-9_-]+\.(mp3|wav)$/.test(fileName)
  )
    return null;
  const decoded = decodeSigned<NativeStepAudioToken>(token);
  if (
    !decoded ||
    decoded.kind !== KIND ||
    decoded.binding !== binding ||
    decoded.fileName !== fileName ||
    !Number.isSafeInteger(decoded.exp) ||
    decoded.exp <= Date.now() ||
    decoded.exp > grant.exp ||
    typeof decoded.sceneId !== 'string' ||
    !decoded.sceneId ||
    typeof decoded.stepId !== 'string' ||
    !decoded.stepId ||
    !Number.isSafeInteger(decoded.stageRevision) ||
    decoded.stageRevision < 0 ||
    typeof decoded.programDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(decoded.programDigest)
  )
    return null;
  const { sceneId, stepId, stageRevision, programDigest } = decoded;
  return { sceneId, stepId, stageRevision, programDigest };
}
