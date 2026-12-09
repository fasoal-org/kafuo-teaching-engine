import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Action,
  ActivityAction,
  PauseAction,
  SpeechAction,
  WhiteboardEpisodeContent,
  WhiteboardTimeMap,
} from '@openmaic/dsl';
import { authoredPauseMs } from '@/lib/choreography/pause';
import {
  canExtend,
  expiryRelease,
  reduceActivity,
  remainingMs,
  startActivity,
} from '@/lib/interaction/activity-runtime';
import {
  createWhiteboardWebPlayer,
  validateWhiteboardWebRun,
  type WhiteboardWebAudio,
} from '@/lib/playback/whiteboard-episode-bridge';
import { whiteboardEpisodePlaybackProfile } from '@/lib/playback/whiteboard-episode-rates';
import {
  createWhiteboardPreviewRunSequence,
  type WhiteboardPreviewRunRequest,
} from '@/lib/playback/whiteboard-preview-run-sequence';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { projectWhiteboardEpisodeParticipation } from '@/lib/server/teaching-package/whiteboard-episode/participation';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';

const sent = [
  { id: 'observe', text: 'Observe this.' },
  { id: 'worked', text: 'Here is how it works.' },
  { id: 'recap', text: 'Here is the result.' },
];
const step = {
  id: 'first-step',
  title: 'One step',
  say: sent.map(({ text }) => text).join(' '),
  sentences: sent,
  ops: [],
};
const content: WhiteboardEpisodeContent = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: { episodeId: 'lesson', title: 'Lesson', lang: 'en', steps: [step] },
};
const identity = {
  stageId: 'stage',
  sceneId: 'scene',
  episodeId: content.program.episodeId,
  playbackAttemptId: 'preview-1',
};
const durations = [400, 530, 710];
const timeMap: WhiteboardTimeMap = {
  episodeId: content.program.episodeId,
  formatVersion: 1,
  runs: sent.map(({ id }, index) => ({
    durationMs: durations[index]!,
    segments: [{ startMs: 0, endMs: durations[index]!, sentenceIds: [id] }],
    sentences: [
      {
        sentenceId: id,
        startMs: 0,
        endMs: durations[index]! - 30,
        source: 'provider',
      },
    ],
  })),
};

const speech = timeMap.runs.map(({ segments, durationMs }, index): SpeechAction => {
  const { id, text } = sent[index]!;
  return {
    id,
    type: 'speech',
    text,
    audioId: `local-${id}`,
    audioProvenance: {
      fingerprint: 'fixture',
      policyVersion: null,
      originalDigest: sha256Hex(text),
      preparedDigest: 'fixture',
      responseFormat: 'wav',
      providerId: 'local',
      modelId: 'fixture',
      voice: 'fixture',
      speed: 1,
      segments: segments.length,
      preparedChars: text.length,
      originalChars: text.length,
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00.000Z',
      reason: 'initial',
      measuredDurationMs: durationMs,
      episodeSegmentMap: { durationMs, segments },
    },
  };
});
const automatic: PauseAction = {
  type: 'pause',
  id: 'thinking',
  purpose: 'observation',
  resume: 'auto',
  durationMs: 300,
};
const manual: PauseAction = {
  type: 'pause',
  id: 'reflect',
  purpose: 'observation',
  resume: 'learner',
};
const activity: ActivityAction = {
  type: 'activity',
  id: 'check',
  prompt: 'What changed?',
  pattern: 'reflection',
  inputType: 'free_text',
  evaluation: 'ack',
  timer: { durationMs: 1000, extensionMs: 500, maxExtensions: 1 },
};
const actions: Action[] = [speech[0]!, automatic, activity, speech[1]!, manual, speech[2]!];
type Options = Parameters<typeof createWhiteboardPreviewRunSequence>[0];
type Hold = Parameters<Options['onHold']>[0];

function asset(request: WhiteboardPreviewRunRequest) {
  return {
    identity: request.identity,
    runIndex: request.runIndex,
    speechActionId: request.speechActionId,
    audioId: `local-${request.speechActionId}`,
  };
}

function harness(overrides: Partial<Options> = {}) {
  let liveIdentity = { ...identity };
  let mediaMs = 0;
  let playing = false;
  let rate = 1;
  const ended: Array<() => void> = [];
  const holds: Hold[] = [];
  const heard: string[] = [];
  const audio: WhiteboardWebAudio = {
    play: vi.fn(async () => {
      playing = true;
      return true;
    }),
    onEnded: (callback) => ended.push(callback),
    seek: (ms) => {
      mediaMs = ms;
      return true;
    },
    getCurrentTime: () => mediaMs,
    isPlaying: () => playing,
    getPlaybackRate: () => rate,
    setPlaybackRate: (value) => {
      rate = value;
    },
    stop: () => {
      playing = false;
      mediaMs = 0;
    },
    pause: () => {
      playing = false;
    },
    resume: () => {
      playing = true;
    },
  };
  const timeline = buildWhiteboardEpisodeTimeline(content, timeMap, { actions }).timeline;
  const { runs } = projectWhiteboardEpisodeParticipation(content, timeMap, actions);
  const openRun = vi.fn<Options['openRun']>(
    overrides.openRun ?? (async (request) => asset(request)),
  );
  const playRun = vi.fn<Options['playRun']>(
    overrides.playRun ??
      ((request, audioId, signals) => {
        const sentence = sent[request.runIndex]!;
        const bridgeTimeline = { episodeId: identity.episodeId, entries: [] };
        const episode = {
          episodeId: identity.episodeId,
          timeline: bridgeTimeline,
          program: {
            ...content.program,
            steps: [{ ...step, say: sentence.text, sentences: [sentence] }],
          },
        };
        const run = {
          audioId,
          timeline: bridgeTimeline,
          windows: request.windows,
          canFinish: false,
        };
        expect(validateWhiteboardWebRun(episode, run)).toBe(true);
        const player = createWhiteboardWebPlayer({
          audio,
          episode,
          run,
          profile: whiteboardEpisodePlaybackProfile('whiteboard', 1)!,
          send: () => {},
          onPlayback: (mode) => {
            if (mode === 'finished') signals.ended();
          },
          onSentence: (id) => heard.push(id),
          onAudioFailure: signals.failed,
        });
        player.playPause();
        return () => player.destroy();
      }),
  );
  const sequence = createWhiteboardPreviewRunSequence({
    identity,
    currentIdentity: () => liveIdentity,
    content,
    timeMap,
    timeline,
    speechActionIds: runs.map(({ actionId }) => actionId),
    ...overrides,
    openRun,
    playRun,
    onHold: (hold) => {
      holds.push(hold);
      overrides.onHold?.(hold);
    },
  });
  return {
    sequence,
    openRun,
    playRun,
    audio,
    holds,
    heard,
    switchPreview: (selection: Partial<typeof identity>) => {
      liveIdentity = { ...liveIdentity, ...selection };
    },
    endAudio: async (index = ended.length - 1) => {
      // Only the current clip advances the shared audio clock. Earlier callbacks may arrive late.
      if (index === ended.length - 1) {
        const current = playRun.mock.lastCall![0];
        mediaMs = current.durationMs;
        playing = false;
      }
      ended[index]!();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

describe('a local author-preview run sequence', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('loads one asset at a time and resumes through the ordered existing pause and activity callbacks', async () => {
    const h = harness({
      onHold(hold) {
        if (hold.entry.actionId === automatic.id) {
          setTimeout(hold.resume, authoredPauseMs(automatic));
        }
      },
    });
    h.sequence.start();
    h.sequence.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.heard).toEqual(['observe']);
    expect(h.openRun.mock.calls.map(([request]) => request.speechActionId)).toEqual(['observe']);

    await h.endAudio();
    expect(h.sequence.state).toBe('held');
    expect(h.holds[0]?.entry).toEqual({
      kind: 'pause',
      actionId: 'thinking',
      runBoundary: 1,
      atMs: 400,
    });
    await vi.advanceTimersByTimeAsync(299);
    expect(h.audio.play).toHaveBeenCalledExactlyOnceWith('local-observe');
    await vi.advanceTimersByTimeAsync(1);
    expect(h.holds.map(({ entry }) => entry.actionId)).toEqual(['thinking', 'check']);
    expect(h.holds[0]!.resume()).toBe(false);
    expect(h.openRun).toHaveBeenCalledTimes(1);

    // Same user/Stage and currently completed panel. A timeout alone would not call this.
    expect(h.holds[1]!.resume()).toBe(true);
    expect(h.holds[1]!.resume()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.openRun.mock.lastCall?.[0]).toMatchObject({
      identity,
      runIndex: 1,
      speechActionId: 'worked',
      episodeOffsetMs: 400,
      durationMs: 530,
    });
    expect(h.heard).toEqual(['observe', 'worked']);
    await h.endAudio(0);
    expect(h.holds).toHaveLength(2);
    await h.endAudio();
    expect(h.holds[2]?.entry.actionId).toBe('reflect');
    expect(h.openRun).toHaveBeenCalledTimes(2);
    expect(h.holds[2]!.resume()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.openRun.mock.lastCall?.[0]).toMatchObject({ identity, episodeOffsetMs: 930 });
    expect(h.heard).toEqual(['observe', 'worked', 'recap']);
    await h.endAudio();
    expect(h.sequence.state).toBe('finished');
    expect(h.openRun).toHaveBeenCalledTimes(3);
  });

  it('uses the same activity timer semantics and fences old Done callbacks after a reset', async () => {
    const h = harness({
      onHold(hold) {
        if (hold.entry.kind === 'pause') hold.resume();
      },
    });
    h.sequence.start();
    await vi.advanceTimersByTimeAsync(0);
    await h.endAudio();
    const original = h.holds[1]!;
    let timer = startActivity(activity, 0);
    timer = reduceActivity(timer, { type: 'edit', draft: 'my draft' });
    expect(canExtend(timer)).toBe(true);
    timer = reduceActivity(timer, { type: 'extend', now: 400 });
    expect(timer.draft).toBe('my draft');
    expect(remainingMs(timer.timer!, 400)).toBe(1100);
    expect(canExtend(timer)).toBe(false);
    timer = reduceActivity(timer, { type: 'tick', now: 1500 });
    expect(timer).toMatchObject({ phase: 'timed_out', response: null, evaluation: null });
    expect(expiryRelease(['verified_attempt']).autoRelease).toBe(false);
    expect(h.openRun).toHaveBeenCalledTimes(1);

    h.sequence.reset();
    expect(original.resume()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    await h.endAudio();
    expect(original.resume()).toBe(false);
    const reset = startActivity(activity, 1500);
    expect(reset).toMatchObject({ phase: 'answering', draft: '' });
    expect(canExtend(reset)).toBe(true);
    expect(h.holds[3]!.resume()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.openRun.mock.calls.map(([request]) => request.runIndex)).toEqual([0, 0, 1]);
    h.sequence.destroy();
  });

  it.each([
    { stageId: 'another-stage' },
    { sceneId: 'another-scene' },
    { episodeId: 'another-episode' },
    { playbackAttemptId: 'preview-2' },
  ])('refuses a hold callback after switching the active identity to %o', async (changed) => {
    const h = harness();
    h.sequence.start();
    await vi.advanceTimersByTimeAsync(0);
    await h.endAudio();
    h.switchPreview(changed);
    expect(h.holds[0]!.resume()).toBe(false);
    expect(h.sequence.state).toBe('disposed');
    expect(h.openRun).toHaveBeenCalledTimes(1);
  });

  it.each([
    { runIndex: 1 },
    { speechActionId: 'worked' },
    { identity: { ...identity, playbackAttemptId: 'preview-old' } },
  ])('rejects an authorized run response with a mismatched identity %o', async (changed) => {
    const h = harness({ openRun: async (request) => ({ ...asset(request), ...changed }) });
    h.sequence.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sequence.state).toBe('failed');
    expect(h.playRun).not.toHaveBeenCalled();
    expect(h.holds).toEqual([]);
  });

  it('keeps the next run silent when its authorized asset response is absent', async () => {
    const h = harness({
      onHold: (hold) => {
        if (hold.entry.kind === 'pause') hold.resume();
      },
      openRun: async (request) => (request.runIndex === 0 ? asset(request) : null),
    });
    h.sequence.start();
    await vi.advanceTimersByTimeAsync(0);
    await h.endAudio();
    expect(h.openRun).toHaveBeenCalledTimes(1);
    expect(h.holds[1]!.resume()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.openRun.mock.calls.map(([request]) => request.runIndex)).toEqual([0, 1]);
    expect(h.heard).toEqual(['observe']);
    expect(h.audio.play).toHaveBeenCalledExactlyOnceWith('local-observe');
    expect(h.sequence.state).toBe('failed');
  });

  it('drops a pending asset response on dispose without decoding or playing its bytes', async () => {
    let ready: (() => void) | undefined;
    const h = harness({
      openRun: (request) =>
        new Promise((resolve) => {
          ready = () => resolve(asset(request));
        }),
    });
    h.sequence.start();
    expect(h.sequence.state).toBe('loading');
    h.sequence.destroy();
    ready!();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sequence.state).toBe('disposed');
    expect(h.playRun).not.toHaveBeenCalled();
    expect(h.holds).toEqual([]);
  });

  it('does not advance or show the hold when the media callback fails or repeats', async () => {
    const h = harness({
      playRun: (_request, _audioId, { failed, ended }) => {
        failed();
        ended();
        return () => {};
      },
    });
    h.sequence.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sequence.state).toBe('failed');
    expect(h.openRun).toHaveBeenCalledTimes(1);
    expect(h.holds).toEqual([]);
  });

  it('refuses malformed or omitted C2 boundaries before asking for any audio', () => {
    const { timeline } = buildWhiteboardEpisodeTimeline(content, timeMap, { actions });
    const openRun = vi.fn();
    expect(() =>
      harness({
        timeline: { ...timeline, participation: timeline.participation!.slice(0, 2) },
        openRun,
      }),
    ).toThrow('missing its authored hold');
    expect(() =>
      harness({
        timeline: {
          ...timeline,
          participation: [{ ...timeline.participation![0]!, atMs: 370 }],
        },
        openRun,
      }),
    ).toThrow('Invalid whiteboard preview run sequence');
    expect(openRun).not.toHaveBeenCalled();
  });
});
