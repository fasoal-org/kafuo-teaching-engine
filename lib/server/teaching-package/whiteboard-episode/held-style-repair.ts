import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  sanitizeAudioProvenance,
  type SpeechAction,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
} from '@openmaic/dsl';
import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';
import {
  episodeSentenceTimeMap,
  probeEpisodeAudioRun,
} from '@/lib/server/speech/episode-alignment';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { LegacySpeechAction } from '@/lib/types/action';
import type { AppScene } from '@/lib/types/stage';
import { WhiteboardParticipationError } from './participation';
import { buildWhiteboardEpisodeTimeline, WhiteboardTimelineBuildError } from './timeline';

const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);

function withoutLineColor(content: WhiteboardEpisodeContent) {
  return {
    ...content,
    program: {
      ...content.program,
      steps: content.program.steps.map((step) => ({
        ...step,
        ops: step.ops.map((op) => (op.op === 'line' ? { ...op, color: undefined } : op)),
      })),
    },
  };
}

function changedLine(before: WhiteboardEpisodeContent, after: WhiteboardEpisodeContent) {
  if (!same(withoutLineColor(before), withoutLineColor(after))) return null;
  let changed: { stepId: string; opIndex: number } | null = null;
  for (const [index, step] of before.program.steps.entries()) {
    const next = after.program.steps[index]!;
    for (const [opIndex, op] of step.ops.entries()) {
      const candidate: WhiteboardOp = next.ops[opIndex]!;
      if (same(op, candidate)) continue;
      if (
        changed ||
        op.op !== 'line' ||
        candidate.op !== 'line' ||
        (op.color ?? 'ink') === (candidate.color ?? 'ink')
      )
        return null;
      changed = { stepId: step.id, opIndex };
    }
  }
  return changed;
}

function savedSegments(action: SpeechAction) {
  const provenance = sanitizeAudioProvenance(action.audioProvenance);
  const segments = provenance?.episodeSegmentMap;
  if (!action.audioId?.trim() || action.audioInvalidated || !segments) return null;
  return provenance.measuredDurationMs === segments.durationMs ? segments : null;
}

async function hasMeasuredLocalAsset(stageId: string, action: SpeechAction) {
  const segments = savedSegments(action);
  const provenance = action.audioProvenance;
  const audioUrl = (action as LegacySpeechAction).audioUrl;
  if (
    !segments ||
    !provenance ||
    !/^fp1:[A-Za-z0-9_-]{43}$/.test(provenance.fingerprint) ||
    (provenance.responseFormat !== 'mp3' && provenance.responseFormat !== 'wav') ||
    !audioUrl
  )
    return false;

  const fileName = narrationAudioFileName(
    action.id,
    provenance.fingerprint,
    provenance.responseFormat,
  );
  try {
    // AU02 writes an immutable asset under the current Stage using this exact reference.
    const url = new URL(audioUrl, 'https://openmaic.invalid');
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.pathname !== `/api/classroom-media/${stageId}/audio/${fileName}`
    )
      return false;
    const root = await fs.realpath(CLASSROOMS_DIR);
    const expected = path.join(root, stageId, 'audio', fileName);
    if ((await fs.realpath(expected)) !== expected || !(await fs.stat(expected)).isFile())
      return false;
    const bytes = await fs.readFile(expected);
    return (
      probeEpisodeAudioRun({ bytes, format: provenance.responseFormat, segmentMap: segments }) !==
      null
    );
  } catch {
    return false;
  }
}

/** Prove that a draft stroke color repair leaves the original observation boundary intact. */
export async function retainsMeasuredObservationForLineColor(
  previous: Extract<AppScene, { type: 'whiteboard-episode' }>,
  content: WhiteboardEpisodeContent,
): Promise<boolean> {
  const actions = previous.actions ?? [];
  const [leading, pause, following] = actions;
  if (
    !isValidClassroomId(previous.stageId) ||
    actions.length !== 3 ||
    leading?.type !== 'speech' ||
    pause?.type !== 'pause' ||
    pause.purpose !== 'observation' ||
    pause.resume !== 'auto' ||
    following?.type !== 'speech' ||
    leading.audioId === following.audioId
  )
    return false;

  const changed = changedLine(previous.content, content);
  if (!changed) return false;
  const timeMap = episodeSentenceTimeMap(previous.content, [
    savedSegments(leading),
    savedSegments(following),
  ]);
  if (!timeMap || timeMap.runs.length !== 2) return false;

  try {
    const before = buildWhiteboardEpisodeTimeline(previous.content, timeMap, { actions });
    const after = buildWhiteboardEpisodeTimeline(content, timeMap, { actions });
    const opCount = previous.content.program.steps.reduce(
      (count, { ops }) => count + ops.length,
      0,
    );
    if (
      before.timeline.entries.length !== opCount ||
      before.unresolvedWordCues.length ||
      !same(before, after)
    )
      return false;

    const firstRun = timeMap.runs[0]!;
    const boundary = before.timeline.participation;
    const changedWindow = before.timeline.entries.find(
      (entry) => entry.stepId === changed.stepId && entry.opIndex === changed.opIndex,
    );
    if (
      !changedWindow ||
      changedWindow.endMs <= changedWindow.startMs ||
      !firstRun.sentences.some(({ sentenceId }) => sentenceId === changedWindow.sentenceId) ||
      !same(boundary, [
        { kind: 'pause', actionId: pause.id, runBoundary: 1, atMs: firstRun.durationMs },
      ])
    )
      return false;
  } catch (error) {
    if (
      error instanceof WhiteboardTimelineBuildError ||
      error instanceof WhiteboardParticipationError
    )
      return false;
    throw error;
  }

  return (
    await Promise.all([
      hasMeasuredLocalAsset(previous.stageId, leading),
      hasMeasuredLocalAsset(previous.stageId, following),
    ])
  ).every(Boolean);
}
