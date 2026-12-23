import type { SpeechAction } from '@openmaic/dsl';
import { afterEach, expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import type { VerifiedEditorGrant } from '@/lib/server/teaching-package/editor-grant';
import {
  readNativeReplayAudioLink,
  readNativeStepAudioLink,
  releasedStepClipsFor,
  signNativeReplayAudio,
  signNativeStepAudio,
  stepNarrationPlanFor,
} from '@/lib/server/teaching-package/whiteboard-episode/step-narration';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';
import {
  linkedBoardContent,
  LINKED_BOARD_WINDOWS,
} from '../fixtures/whiteboard-episode/linked-board';

const fingerprint = `fp1:${'s'.repeat(43)}`;
const fileName = narrationAudioFileName('speech', fingerprint, 'wav');

afterEach(() => vi.unstubAllEnvs());

it('reuses a whole step and plans separate, zero-based clips inside a measured run', () => {
  const scene = whiteboardEpisodeScene('scene', 'stage', 0);
  if (scene.type !== 'whiteboard-episode') throw new Error('Expected a whiteboard episode');
  const step = scene.content.program.steps[0]!;
  const sentence = step.sentences[0]!;
  const digest = sha256Hex(sentence.text);
  const speech: SpeechAction & { audioUrl: string } = {
    id: 'speech',
    type: 'speech',
    text: sentence.text,
    audioId: 'stored-audio',
    audioUrl: `/api/classroom-media/stage/audio/${fileName}`,
    audioProvenance: {
      fingerprint,
      policyVersion: null,
      originalDigest: digest,
      preparedDigest: digest,
      providerId: 'local',
      modelId: 'recorded',
      voice: 'local',
      speed: 1,
      responseFormat: 'wav',
      segments: 1,
      originalChars: sentence.text.length,
      preparedChars: sentence.text.length,
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00Z',
      reason: 'initial',
      measuredDurationMs: 400,
      episodeSegmentMap: {
        durationMs: 400,
        segments: [{ startMs: 0, endMs: 400, sentenceIds: [sentence.id] }],
      },
    },
  };
  scene.actions = [speech];
  expect(stepNarrationPlanFor(scene, step.id)).toEqual({
    fileName,
    sourceFileName: fileName,
    format: 'wav',
    sourceDurationMs: 400,
    startMs: 0,
    endMs: 400,
    stepId: step.id,
    durationMs: 400,
    sentences: [{ sentenceId: sentence.id, startMs: 0, endMs: 400, source: 'segment' }],
  });
  const next = { id: 'next-sentence', text: 'Later.' };
  scene.content.program.steps.push({
    id: 'next-step',
    title: 'Later',
    say: next.text,
    sentences: [next],
    ops: [],
  });
  speech.text += ` ${next.text}`;
  speech.audioProvenance!.originalDigest = sha256Hex(speech.text);
  speech.audioProvenance!.measuredDurationMs = 800;
  const segments = speech.audioProvenance!.episodeSegmentMap!;
  segments.durationMs = 800;
  segments.segments.push({ startMs: 400, endMs: 800, sentenceIds: [next.id] });
  const firstClip = stepNarrationPlanFor(scene, step.id);
  const secondClip = stepNarrationPlanFor(scene, 'next-step');
  expect(firstClip).toMatchObject({
    sourceFileName: fileName,
    startMs: 0,
    endMs: 400,
    durationMs: 400,
    sentences: [{ sentenceId: sentence.id, startMs: 0, endMs: 400 }],
  });
  expect(secondClip).toMatchObject({
    sourceFileName: fileName,
    startMs: 400,
    endMs: 800,
    durationMs: 400,
    sentences: [{ sentenceId: next.id, startMs: 0, endMs: 400 }],
  });
  expect(new Set([fileName, firstClip!.fileName, secondClip!.fileName]).size).toBe(3);
});

it('cuts one clip for each released step, up to the last sentence that was given', () => {
  const scene = whiteboardEpisodeScene('scene', 'stage', 0);
  if (scene.type !== 'whiteboard-episode') throw new Error('Expected a whiteboard episode');
  scene.content = linkedBoardContent();
  const text = scene.content.program.steps.map(({ say }) => say).join(' ');
  const digest = sha256Hex(text);
  const speech = {
    id: 'speech',
    type: 'speech',
    text,
    audioId: 'stored-audio',
    audioUrl: `/api/classroom-media/stage/audio/${fileName}`,
    audioProvenance: {
      fingerprint,
      policyVersion: null,
      originalDigest: digest,
      preparedDigest: digest,
      providerId: 'local',
      modelId: 'recorded',
      voice: 'local',
      speed: 1,
      responseFormat: 'wav',
      segments: LINKED_BOARD_WINDOWS.length,
      originalChars: text.length,
      preparedChars: text.length,
      warningCount: 0,
      generatedAt: '2026-12-22T00:00:00Z',
      reason: 'initial',
      measuredDurationMs: 5000,
      episodeSegmentMap: {
        durationMs: 5000,
        segments: LINKED_BOARD_WINDOWS.map(({ sentenceId, startMs, endMs }) => ({
          startMs,
          endMs,
          sentenceIds: [sentenceId],
        })),
      },
    },
  };
  scene.actions = [speech as unknown as SpeechAction];
  const all = new Map([
    ['ask', [0]],
    ['work', [0, 1, 2, 3]],
  ]);
  const clips = releasedStepClipsFor(scene, all);
  expect(clips.map(({ plan }) => [plan.stepId, plan.durationMs, plan.sentences.length])).toEqual([
    ['ask', 1000, 1],
    ['work', 3000, 3],
  ]);
  expect(clips[1]!.plan.sentences[0]).toMatchObject({ sentenceId: 's-heat', startMs: 0 });
  expect(clips[1]!.timeline.entries.map(({ opIndex }) => opIndex)).toEqual([0, 1, 2, 3]);

  const held = releasedStepClipsFor(
    scene,
    new Map([
      ['ask', [0]],
      ['work', [0]],
    ]),
    { lastVisibleSentenceId: 's-heat' },
  );
  expect(held.map(({ plan }) => plan.sentences.map(({ sentenceId }) => sentenceId))).toEqual([
    ['s-ask'],
    ['s-heat'],
  ]);
  expect(held[1]!.plan.durationMs).toBe(1000);
  expect(held[1]!.plan.fileName).not.toBe(clips[1]!.plan.fileName);
  expect(JSON.stringify(held)).not.toMatch(/s-move|s-cool|s-close|close/);
});

it.each(['staff_preview', 'published_session'] as const)(
  'binds the signed link to the same %s session and exact file',
  (audience) => {
    vi.stubEnv('TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED', 'true');
    vi.stubEnv('TEACHING_PACKAGE_GRANT_SECRET', 'test-step-narration-signature');
    const grant = {
      tenantId: 'tenant',
      versionId: 'version',
      stageId: 'stage',
      exp: Date.now() + 30000,
      purpose: 'learner',
      capability: 'read',
      audience,
      teachingModelVersion: 'g5.v16',
      learnerRef: 'opaque-staff-session',
      learnerKey: 'tp:key',
      student: { studentRef: 'opaque-student-ref' },
    } as VerifiedEditorGrant;
    const pin = {
      sceneId: 'scene',
      stepId: 'step',
      stageRevision: 8,
      programDigest: 'b'.repeat(64),
    };
    const link = new URL(signNativeStepAudio(grant, pin, fileName)!, 'https://classroom.test');
    expect(readNativeStepAudioLink(grant, fileName, link.searchParams)).toEqual(pin);
    expect(
      readNativeStepAudioLink(
        { ...grant, learnerRef: 'other-staff-session' },
        fileName,
        link.searchParams,
      ),
    ).toBeNull();
    expect(readNativeStepAudioLink(grant, 'tts-held.wav', link.searchParams)).toBeNull();

    // A link to hear a step again is another kind. Neither opens what the other one does.
    const again = {
      ...pin,
      sentenceCursor: { lastVisibleSentenceId: 'said', activeHoldActionId: null },
      position: 'step' as const,
    };
    const replay = new URL(signNativeReplayAudio(grant, again, fileName)!, 'https://a.test');
    const token = replay.searchParams.get('wbReplay')!;
    expect(readNativeReplayAudioLink(grant, fileName, replay.searchParams)).toEqual(again);
    expect(readNativeStepAudioLink(grant, fileName, replay.searchParams)).toBeNull();
    expect(
      readNativeStepAudioLink(grant, fileName, new URLSearchParams({ wbAudio: token })),
    ).toBeNull();
    expect(
      readNativeReplayAudioLink(
        grant,
        fileName,
        new URLSearchParams({ wbReplay: link.searchParams.get('wbAudio')! }),
      ),
    ).toBeNull();
    expect(
      readNativeReplayAudioLink(
        { ...grant, learnerRef: 'other-staff-session' },
        fileName,
        replay.searchParams,
      ),
    ).toBeNull();
    expect(readNativeReplayAudioLink(grant, 'tts-held.wav', replay.searchParams)).toBeNull();
    vi.stubEnv('TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED', '');
    expect(readNativeStepAudioLink(grant, fileName, link.searchParams)).toBeNull();
  },
);
