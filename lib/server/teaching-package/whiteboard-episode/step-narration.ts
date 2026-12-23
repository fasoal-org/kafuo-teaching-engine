import {
  isWhiteboardEpisodeContent,
  sanitizeAudioProvenance,
  type WhiteboardParticipationEntry,
  type WhiteboardSentenceTiming,
} from '@openmaic/dsl';

import { isValidClassroomId } from '@/lib/server/classroom-storage';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { isLearnerSessionRef, type VerifiedEditorGrant } from '../editor-grant';
import { isBoardLearnerGrant } from '../learner-audience';
import { decodeSigned, encodeSigned, grantSecret, sign } from '../signed-token';
import type { AppScene } from '@/lib/types/stage';
import { projectWhiteboardEpisodeParticipation } from './participation';
import { buildWhiteboardEpisodeWindows } from './timeline-windows';

export interface ExistingStepNarration {
  fileName: string;
  stepId: string;
  durationMs: number;
  sentences: readonly Omit<WhiteboardSentenceTiming, 'words'>[];
}

export interface StepNarrationPlan extends ExistingStepNarration {
  sourceFileName: string;
  format: 'wav' | 'mp3';
  sourceDurationMs: number;
  startMs: number;
  endMs: number;
}

export interface VerifiedNativeSentenceCursor {
  readonly lastVisibleSentenceId: string;
  readonly activeHoldActionId: string | null;
}

/** Locate one contiguous authored step inside a measured, pre-hold run. */
export function stepNarrationPlanFor(
  scene: AppScene,
  stepId: string,
  cursor?: VerifiedNativeSentenceCursor,
): StepNarrationPlan | null {
  return measuredStepFor(scene, stepId, cursor)?.plan ?? null;
}

function measuredStepFor(scene: AppScene, stepId: string, cursor?: VerifiedNativeSentenceCursor) {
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

  const endId = cursor?.lastVisibleSentenceId ?? step.sentences.at(-1)!.id;
  const endIndex = step.sentences.findIndex(({ id }) => id === endId);
  if (endIndex < 0) return null;
  const authorizedSentences = step.sentences.slice(0, endIndex + 1);
  const anchor = cursor ? endId : step.sentences[0]!.id;
  const index = map.runs.findIndex(({ sentences }) =>
    sentences.some(({ sentenceId }) => sentenceId === anchor),
  );
  const run = map.runs[index];
  const action = speech[index];
  if (!run || !action || run.sentences.at(-1)?.endMs !== run.durationMs) return null;
  const runIds = new Set(run.sentences.map(({ sentenceId }) => sentenceId));
  const clipSentences = cursor
    ? authorizedSentences.filter(({ id }) => runIds.has(id))
    : authorizedSentences;
  const start = run.sentences.findIndex(({ sentenceId }) => sentenceId === clipSentences[0]?.id);
  const windows = run.sentences.slice(start, start + clipSentences.length);
  if (
    clipSentences.length === 0 ||
    windows.length !== clipSentences.length ||
    windows.at(-1)?.sentenceId !== endId ||
    windows.some(
      ({ sentenceId, startMs }, offset) =>
        sentenceId !== clipSentences[offset]?.id ||
        (offset > 0 && startMs !== windows[offset - 1]?.endMs),
    )
  )
    return null;
  let participation: WhiteboardParticipationEntry[];
  try {
    ({ participation } = projectWhiteboardEpisodeParticipation(content, map, actions));
    if (!cursor && participation.some(({ runBoundary }) => runBoundary <= index)) return null;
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
  const sourceFileName = narrationAudioFileName(action.id, provenance.fingerprint, format);
  const audioUrl = (action as { audioUrl?: unknown }).audioUrl;
  if (typeof audioUrl !== 'string') return null;
  try {
    const url = new URL(audioUrl, 'https://classroom.invalid');
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.search ||
      url.hash ||
      url.pathname !== audioPath(scene.stageId, sourceFileName)
    )
      return null;
  } catch {
    return null;
  }
  const startMs = windows[0]!.startMs;
  const endMs = windows.at(-1)!.endMs;
  const whole = startMs === 0 && endMs === run.durationMs;
  // The source run is immutable; a changed run or window gets a different name.
  const clipId = whole
    ? null
    : sha256Hex(
        JSON.stringify([
          'whiteboard-step-clip-v1',
          scene.stageId,
          scene.id,
          stepId,
          sourceFileName,
          provenance.fingerprint,
          run.durationMs,
          startMs,
          endMs,
        ]),
      );
  const plan: StepNarrationPlan = {
    fileName: clipId ? `tts-step-${clipId}.${format}` : sourceFileName,
    sourceFileName,
    format,
    sourceDurationMs: run.durationMs,
    startMs,
    endMs,
    stepId,
    durationMs: endMs - startMs,
    sentences: windows.map((window) => ({
      sentenceId: window.sentenceId,
      startMs: window.startMs - startMs,
      endMs: window.endMs - startMs,
      source: window.source,
    })),
  };
  return { plan, content, map, authorizedSentences, participation };
}

/** Match the projected last step's ink to the original C2 sentence assignments. */
export function nativeSentencePrefixOpIndices(
  scene: AppScene,
  stepId: string,
  cursor: VerifiedNativeSentenceCursor,
): ReadonlySet<number> | null {
  const measured = measuredStepFor(scene, stepId, cursor);
  if (!measured) return null;
  const { content, map, authorizedSentences } = measured;
  const { timeline } = buildWhiteboardEpisodeWindows(content, map);
  const sentenceIds = new Set(authorizedSentences.map(({ id }) => id));
  return new Set(
    timeline.entries.flatMap((entry) =>
      entry.stepId === stepId && sentenceIds.has(entry.sentenceId) ? [entry.opIndex] : [],
    ),
  );
}

/** Project the original AU04 op windows onto the allowed step and its clip clock. */
export function stepNarrationPlaybackFor(
  scene: AppScene,
  stepId: string,
  sourceStepOpIndices: readonly number[],
  cursor?: VerifiedNativeSentenceCursor,
) {
  const measured = measuredStepFor(scene, stepId, cursor);
  if (!measured) return null;
  const { plan, content, map, participation } = measured;
  const { timeline } = buildWhiteboardEpisodeWindows(content, map);
  const deliveredIndices = new Map(sourceStepOpIndices.map((source, index) => [source, index]));
  const clipSentences = new Set(plan.sentences.map(({ sentenceId }) => sentenceId));
  const entries = timeline.entries.flatMap((entry) => {
    const opIndex = deliveredIndices.get(entry.opIndex);
    if (entry.stepId !== stepId || opIndex === undefined) return [];
    // The earlier authorized run's ops replay instantly at seek. Only the current
    // clip's sentences are paced by its audio clock.
    const usesClip = clipSentences.has(entry.sentenceId);
    return {
      ...entry,
      opIndex,
      startMs: usesClip ? entry.startMs - plan.startMs : 0,
      endMs: usesClip ? entry.endMs - plan.startMs : 0,
    };
  });
  if (entries.length !== sourceStepOpIndices.length) return null;
  return {
    plan,
    timeline: { formatVersion: timeline.formatVersion, episodeId: timeline.episodeId, entries },
    hold: cursor?.activeHoldActionId
      ? participation.find(({ actionId }) => actionId === cursor.activeHoldActionId)
      : undefined,
  };
}

/**
 * Every released part of the narration, one clip per step and recorded run, up to the last
 * sentence this learner was given. A clip holds only its own sentences and ink windows, on
 * its own clock. Nothing after `end` is measured, named or counted.
 */
export function releasedStepClipsFor(
  scene: AppScene,
  delivered: ReadonlyMap<string, readonly number[]>,
  end?: Pick<VerifiedNativeSentenceCursor, 'lastVisibleSentenceId'>,
) {
  if (scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(scene.content)) return [];
  const clips: Omit<NonNullable<ReturnType<typeof stepNarrationPlaybackFor>>, 'hold'>[] = [];
  for (const step of scene.content.program.steps) {
    const ops = delivered.get(step.id);
    if (!ops) break;
    let last = step.sentences.length - 1;
    const stop = step.sentences.findIndex(({ id }) => id === end?.lastVisibleSentenceId);
    if (stop >= 0) last = stop;
    // From the last sentence back: each plan names the run it belongs to.
    const own: typeof clips = [];
    while (last >= 0) {
      const playback = stepNarrationPlaybackFor(scene, step.id, ops, {
        lastVisibleSentenceId: step.sentences[last]!.id,
        activeHoldActionId: null,
      });
      if (!playback) break;
      const { plan, timeline } = playback;
      const spoken = new Set(plan.sentences.map(({ sentenceId }) => sentenceId));
      own.unshift({
        plan,
        timeline: {
          ...timeline,
          entries: timeline.entries.filter(({ sentenceId }) => spoken.has(sentenceId)),
        },
      });
      last -= plan.sentences.length;
    }
    clips.push(...own);
    if (stop >= 0) break;
  }
  return clips;
}

interface NativeStepAudioPin {
  sceneId: string;
  stepId: string;
  stageRevision: number;
  programDigest: string;
  sentenceCursor?: VerifiedNativeSentenceCursor;
}

/**
 * A released clip to hear again. Its cursor is the clip's own last sentence. It opens nothing
 * by itself: every read is checked against the learner's live position.
 */
interface NativeReplayAudioPin extends NativeStepAudioPin {
  sentenceCursor: VerifiedNativeSentenceCursor;
  /** Which live position this delivery was made from. */
  position: 'sentence' | 'step';
}

interface NativeStepAudioToken extends NativeStepAudioPin {
  kind: 'whiteboard-step-audio-v1' | 'whiteboard-replay-audio-v1';
  position?: 'sentence' | 'step';
  binding: string;
  fileName: string;
  exp: number;
}

const KIND = 'whiteboard-step-audio-v1';
const REPLAY_KIND = 'whiteboard-replay-audio-v1';

function audioPath(stageId: string, fileName: string): string {
  return `/api/classroom-media/${stageId}/audio/${fileName}`;
}

function grantBinding(
  grant: VerifiedEditorGrant,
  kind: NativeStepAudioToken['kind'] = KIND,
): string | null {
  if (
    process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true' ||
    !grantSecret() ||
    !isBoardLearnerGrant(grant) ||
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
      kind,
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

/** A separate link kind: a replay link never opens the live clip, nor the live link a replay. */
export function signNativeReplayAudio(
  grant: VerifiedEditorGrant,
  pin: NativeReplayAudioPin,
  fileName: string,
): string | null {
  const binding = grantBinding(grant, REPLAY_KIND);
  if (!binding || !/^tts-[A-Za-z0-9_-]+\.(mp3|wav)$/.test(fileName)) return null;
  const token = encodeSigned<NativeStepAudioToken>({
    ...pin,
    kind: REPLAY_KIND,
    binding,
    fileName,
    exp: grant.exp,
  });
  return `${audioPath(grant.stageId, fileName)}?wbReplay=${token}`;
}

export function readNativeReplayAudioLink(
  grant: VerifiedEditorGrant,
  fileName: string,
  params: URLSearchParams,
): NativeReplayAudioPin | null {
  const link = readAudioLink(grant, fileName, params, 'wbReplay', REPLAY_KIND);
  return link?.sentenceCursor && link.position
    ? { ...link, sentenceCursor: link.sentenceCursor, position: link.position }
    : null;
}

/** Verify link integrity and cookie scope. The caller still needs fresh step authorization. */
export function readNativeStepAudioLink(
  grant: VerifiedEditorGrant,
  fileName: string,
  params: URLSearchParams,
): NativeStepAudioPin | null {
  const link = readAudioLink(grant, fileName, params, 'wbAudio', KIND);
  if (!link) return null;
  const { position: _none, ...pin } = link;
  return pin;
}

function readAudioLink(
  grant: VerifiedEditorGrant,
  fileName: string,
  params: URLSearchParams,
  name: string,
  kind: NativeStepAudioToken['kind'],
): (NativeStepAudioPin & Pick<NativeStepAudioToken, 'position'>) | null {
  const binding = grantBinding(grant, kind);
  const token = params.get(name);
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
    decoded.kind !== kind ||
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
  const { sceneId, stepId, stageRevision, programDigest, sentenceCursor, position } = decoded;
  if (position !== undefined && position !== 'sentence' && position !== 'step') return null;
  if (
    sentenceCursor !== undefined &&
    (!sentenceCursor ||
      typeof sentenceCursor.lastVisibleSentenceId !== 'string' ||
      !sentenceCursor.lastVisibleSentenceId ||
      (sentenceCursor.activeHoldActionId !== null &&
        (typeof sentenceCursor.activeHoldActionId !== 'string' ||
          !sentenceCursor.activeHoldActionId)))
  )
    return null;
  return {
    sceneId,
    stepId,
    stageRevision,
    programDigest,
    ...(sentenceCursor && { sentenceCursor }),
    ...(position && { position }),
  };
}
