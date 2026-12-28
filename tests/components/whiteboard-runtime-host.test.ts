import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  frameWebBoard,
  verifyWhiteboardRuntimeArtifact,
  whiteboardEvidenceAcknowledged,
  whiteboardLoadAcknowledged,
  whiteboardPreviewLoad,
  whiteboardRuntimeReply,
  WHITEBOARD_IFRAME_SANDBOX,
} from '@/components/scene-renderers/WhiteboardRuntimeHost';
import {
  reportWhiteboardEpisodeFailure,
  whiteboardRuntimeFailure,
} from '@/lib/whiteboard/whiteboard-episode-failure';
import { whiteboardEpisodePlaybackProfile } from '@/lib/playback/whiteboard-episode-rates';
import {
  createWhiteboardWebPlayer,
  validateWhiteboardWebRun,
  type WhiteboardWebAudio,
  type WhiteboardWebNarrationRun,
} from '@/lib/playback/whiteboard-episode-bridge';
import {
  whiteboardRuntimeMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

const timeline = {
  entries: [
    { kind: 'op' as const, stepId: 'first', opIndex: 0, sentenceId: 'a', startMs: 20, endMs: 80 },
    { kind: 'op' as const, stepId: 'next', opIndex: 0, sentenceId: 'b', startMs: 110, endMs: 180 },
  ],
};
const episode: WhiteboardBridgeEpisode = {
  episodeId: 'ep',
  program: {
    episodeId: 'ep',
    title: 'Preview',
    lang: 'en',
    steps: [
      ['first', 'a'],
      ['next', 'b'],
    ].map(([id, sentenceId]) => ({
      id: id!,
      title: id!,
      say: sentenceId!,
      sentences: [{ id: sentenceId!, text: sentenceId! }],
      ops: [{ op: 'line', id: 'line-' + id, x1: 10, y1: 20, x2: 40, y2: 20 }],
    })),
  },
  timeline,
};
const run: WhiteboardWebNarrationRun = {
  audioId: 'authorized-audio',
  timeline,
  windows: [
    { sentenceId: 'a', startMs: 0, endMs: 100 },
    { sentenceId: 'b', startMs: 100, endMs: 200 },
  ],
  canFinish: true,
};

function harness(canFinish = true, initialRate?: number, thinkingBreakMs?: number) {
  let media = 0;
  let rate = 2;
  let playing = false;
  const sent: WhiteboardHostMessage[] = [];
  const onNarrationEnd = vi.fn();
  const onAudioFailure = vi.fn();
  const audio: WhiteboardWebAudio = {
    play: vi.fn(async () => {
      playing = true;
      return true;
    }),
    onEnded: vi.fn(),
    seek: vi.fn((at) => {
      media = at;
      return true;
    }),
    pause: vi.fn(() => {
      playing = false;
    }),
    resume: vi.fn(() => {
      playing = true;
    }),
    stop: vi.fn(() => {
      playing = false;
      media = 0;
    }),
    isPlaying: () => playing,
    getCurrentTime: () => media,
    getPlaybackRate: () => rate,
    setPlaybackRate: vi.fn((value: number) => {
      rate = value;
    }),
  };
  const player = createWhiteboardWebPlayer({
    audio,
    episode,
    run: { ...run, canFinish, thinkingBreakMs },
    profile: whiteboardEpisodePlaybackProfile('whiteboard', 1)!,
    initialRate,
    send: (message) => sent.push(message),
    onPlayback: vi.fn(),
    onNarrationEnd,
    onAudioFailure,
  });
  return {
    player,
    sent,
    audio,
    onNarrationEnd,
    onAudioFailure,
    mediaAt: (at: number) => {
      media = at;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('whiteboard failure diagnostics', () => {
  it('logs only a bounded identity and an allowlisted failure code', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const runtimeReply = whiteboardRuntimeMessage('error', {
        code: 'unexpected-provider-error',
        message: 'held answer and raw untrusted markup',
      });
      expect(whiteboardRuntimeFailure('sentence_failed')).toBe('sentence_failed');
      expect(whiteboardRuntimeFailure('evidence_failed')).toBeNull();
      expect(whiteboardRuntimeFailure('evidence_invalid')).toBeNull();
      const code = whiteboardRuntimeFailure(runtimeReply.code);
      expect(code).toBe('runtime_error');
      reportWhiteboardEpisodeFailure(code!, {
        stageId: 'staff-preview-42',
        sceneId: 'held answer and raw untrusted markup',
        episodeId: 'x'.repeat(129),
      });
      const line = warn.mock.calls[0]?.[0] as string;
      expect(line).toContain('"event":"whiteboard_episode_failure"');
      expect(line).toContain('"code":"runtime_error"');
      expect(line).toContain('"stageId":"staff-preview-42"');
      for (const unexpected of [runtimeReply.message, runtimeReply.code, 'sceneId', 'episodeId']) {
        expect(line).not.toContain(unexpected);
      }
    } finally {
      warn.mockRestore();
    }
  });
});

describe('whiteboard Web transport', () => {
  it('accepts the exact acknowledged predecessor order and rejects partial or extra scopes', () => {
    const prior = {
      ...episode,
      episodeId: 'prior',
      program: { ...episode.program, episodeId: 'prior' },
    };
    const load = whiteboardPreviewLoad(episode, [prior])!;
    expect(load.episodes).toEqual([prior, episode]);
    expect(whiteboardLoadAcknowledged(load, ['prior', 'ep'])).toBe(true);
    expect(whiteboardLoadAcknowledged(load, ['ep', 'prior'])).toBe(false);
    expect(whiteboardLoadAcknowledged(load, ['ep'])).toBe(false);
    expect(whiteboardLoadAcknowledged(load, ['prior', 'ep', 'later'])).toBe(false);
  });

  it('refuses a duplicate or malformed authorized predecessor without falling back to one episode', () => {
    expect(whiteboardPreviewLoad(episode, [episode])).toBeNull();
    expect(
      whiteboardPreviewLoad(episode, [{ ...episode, episodeId: 'not-the-program-id' }]),
    ).toBeNull();
  });

  it('accepts evidence only for its pending request and selected episode', () => {
    const request = { requestId: 'current', episodeId: 'ep' };
    const reply = whiteboardRuntimeMessage('evidence', {
      ...request,
      boxes: [],
      lint: { hard: [], soft: [] },
      snapshots: [],
    });
    expect(whiteboardEvidenceAcknowledged(request, reply)).toBe(true);
    expect(whiteboardEvidenceAcknowledged(request, { ...reply, requestId: 'previous' })).toBe(
      false,
    );
    expect(whiteboardEvidenceAcknowledged(request, { ...reply, episodeId: 'later' })).toBe(false);
  });

  it('verifies canonical bytes before adding its no-network iframe policy', async () => {
    const html = '<!DOCTYPE html>\n<html><head></head><body></body></html>';
    const sha256 = createHash('sha256').update(html).digest('hex');
    const protectedHtml = await verifyWhiteboardRuntimeArtifact({ html, sha256 });
    expect(protectedHtml).toContain("connect-src 'none'");
    expect(protectedHtml).toContain('font-src data:');
    expect(protectedHtml.replace(/<meta [^>]+>/, '')).toBe(html);
    const framed = frameWebBoard(protectedHtml);
    expect(framed).toContain('.boardonly #frame > svg#board');
    expect(framed).toContain('padding: clamp(8px, 2%, 24px)');
    expect(framed).toContain('aspect-ratio: 16 / 9');
    expect(framed).toContain('calc((100dvh - 2px) * 16 / 9)');
    expect(framed).toContain('max-height: 100%');
    expect(framed.replace(/<style>[^<]+<\/style>/, '')).toBe(protectedHtml);
    expect(WHITEBOARD_IFRAME_SANDBOX).toBe('allow-scripts');
    await expect(verifyWhiteboardRuntimeArtifact({ html: html + 'x', sha256 })).rejects.toThrow(
      'artifact mismatch',
    );
  });

  it('requires the owning opaque-origin iframe and a valid runtime message', () => {
    const frame = {} as Window;
    const ready = whiteboardRuntimeMessage('ready', {});
    expect(whiteboardRuntimeReply(frame, { source: frame, origin: 'null', data: ready })).toEqual(
      ready,
    );
    expect(
      whiteboardRuntimeReply(frame, { source: {} as Window, origin: 'null', data: ready }),
    ).toBeNull();
    expect(
      whiteboardRuntimeReply(frame, { source: frame, origin: 'https://host', data: ready }),
    ).toBeNull();
    expect(
      whiteboardRuntimeReply(frame, { source: frame, origin: 'null', data: { ...ready, v: 3 } }),
    ).toBeNull();
  });
});

describe('authorized episode playback', () => {
  it('starts a signed same-step continuation after restoring only earlier authorized ink', async () => {
    const [first, last] = episode.program.steps;
    const current = {
      ...first!,
      sentences: [...first!.sentences, ...last!.sentences],
      ops: [...first!.ops, ...last!.ops],
    };
    const continuationTimeline = {
      entries: [
        { ...timeline.entries[0]!, startMs: 0, endMs: 0 },
        { ...timeline.entries[1]!, stepId: current.id, opIndex: 1, startMs: 10, endMs: 80 },
      ],
    };
    const authorized = {
      ...episode,
      program: { ...episode.program, steps: [current] },
      timeline: continuationTimeline,
    };
    const continuation = {
      audioId: 'authorized-next-clip',
      stepId: current.id,
      startSentenceId: 'b',
      canFinish: false,
      timeline: continuationTimeline,
      windows: [{ sentenceId: 'b', startMs: 0, endMs: 100 }],
    };
    expect(validateWhiteboardWebRun(authorized, continuation)).toBe(true);
    expect(
      validateWhiteboardWebRun(authorized, {
        ...continuation,
        startSentenceId: 'a',
        windows: [{ sentenceId: 'a', startMs: 0, endMs: 100 }],
      }),
    ).toBe(false);
    expect(
      validateWhiteboardWebRun(
        {
          ...authorized,
          timeline: {
            entries: [
              { ...continuationTimeline.entries[0]!, endMs: 5 },
              continuationTimeline.entries[1]!,
            ],
          },
        },
        continuation,
      ),
    ).toBe(false);
  });

  it('refuses a run that is missing a delivered sentence or misaligns a drawing', () => {
    expect(validateWhiteboardWebRun(episode, run)).toBe(true);
    expect(validateWhiteboardWebRun(episode, { ...run, windows: run.windows.slice(0, 1) })).toBe(
      false,
    );
    expect(
      validateWhiteboardWebRun(episode, {
        ...run,
        windows: [{ sentenceId: 'a', startMs: 30, endMs: 100 }, run.windows[1]!],
      }),
    ).toBe(false);
  });

  it('advances once on natural end, never on reveal, stale audio or disposal', async () => {
    const { audio, player, onNarrationEnd } = harness();
    player.playPause();
    await Promise.resolve();
    const ended = () => vi.mocked(audio.onEnded).mock.calls.at(-1)![0];
    const stale = ended();
    player.finish();
    stale();
    expect(onNarrationEnd).not.toHaveBeenCalled();
    player.restart();
    await Promise.resolve();
    ended()();
    ended()();
    expect(onNarrationEnd).toHaveBeenCalledTimes(1);
    player.restart();
    await Promise.resolve();
    player.destroy();
    ended()();
    expect(onNarrationEnd).toHaveBeenCalledTimes(1);
  });

  it('uses the audio clock for play, pause, resume, next and restart', async () => {
    vi.useFakeTimers();
    const { player, sent, audio } = harness();
    player.playPause();
    await Promise.resolve();
    expect(sent).toContainEqual(expect.objectContaining({ kind: 'sentence', sentenceId: 'a' }));
    player.playPause();
    expect(player.mode).toBe('paused');
    expect(sent.at(-1)).toMatchObject({ kind: 'pause' });
    player.playPause();
    expect(player.mode).toBe('playing');
    expect(audio.resume).toHaveBeenCalledOnce();
    player.next();
    await Promise.resolve();
    expect(sent).toContainEqual(expect.objectContaining({ kind: 'seek', sentenceId: 'b' }));
    expect(sent.at(-1)).toMatchObject({ kind: 'sentence', sentenceId: 'b', episodeTimeMs: 100 });
    player.restart();
    await Promise.resolve();
    expect(sent.at(-1)).toMatchObject({ kind: 'sentence', sentenceId: 'a' });
    player.destroy();
  });

  it('keeps the approved rate on the audio and bridge through restart and reattachment', async () => {
    vi.useFakeTimers();
    const { player, sent, audio } = harness(true, 2);
    const rates = () => sent.flatMap((message) => (message.kind === 'rate' ? [message.rate] : []));
    expect(audio.getPlaybackRate?.()).toBe(1);
    player.reattachBoard();
    expect(rates().at(-1)).toBe(1);

    player.setRate(0.75);
    player.playPause();
    await Promise.resolve();
    expect(audio.getPlaybackRate?.()).toBe(0.75);
    expect(rates().at(-1)).toBe(0.75);
    player.playPause();
    player.setRate(1.5);
    player.reattachBoard();
    expect(player.mode).toBe('paused');
    expect(audio.getPlaybackRate?.()).toBe(1.5);
    expect(rates().at(-1)).toBe(1.5);

    player.restart();
    await Promise.resolve();
    expect(audio.getPlaybackRate?.()).toBe(1.5);
    expect(rates().at(-1)).toBe(1.5);
    player.setRate(4);
    expect(audio.getPlaybackRate?.()).toBe(1);
    expect(rates().at(-1)).toBe(1);
    expect(rates()).not.toContain(2);
    expect(rates()).not.toContain(4);
    player.destroy();
  });

  it('pauses before drawing the next step in manual mode and leaves finish fenced', async () => {
    vi.useFakeTimers();
    const { player, sent, mediaAt } = harness(false);
    player.setAuto(false);
    player.playPause();
    await Promise.resolve();
    mediaAt(100);
    vi.advanceTimersByTime(50);
    expect(player.mode).toBe('paused');
    expect(sent).not.toContainEqual(expect.objectContaining({ kind: 'sentence', sentenceId: 'b' }));
    player.finish();
    expect(player.mode).toBe('paused');
    player.destroy();
  });

  it('finishes only the authorized run and restores reduced motion after its final paint', () => {
    const { player, sent, audio } = harness();
    player.finish();
    expect(player.mode).toBe('finished');
    expect(sent).toEqual([
      expect.objectContaining({ kind: 'pause' }),
      expect.objectContaining({ kind: 'seek', sentenceId: null }),
      expect.objectContaining({ kind: 'motion', reduced: true }),
      expect.objectContaining({ kind: 'resume' }),
      expect.objectContaining({ kind: 'sentence', sentenceId: 'a', episodeTimeMs: 100 }),
      expect.objectContaining({ kind: 'sentence', sentenceId: 'b', episodeTimeMs: 200 }),
    ]);
    expect(audio.play).not.toHaveBeenCalled();
    player.painted('a');
    expect(sent.at(-1)).toMatchObject({ kind: 'sentence', sentenceId: 'b' });
    player.painted('b');
    expect(sent.at(-1)).toMatchObject({ kind: 'motion', reduced: false });
    player.destroy();
  });

  it('keeps narrating without a board transport and fences late audio starts', async () => {
    const { player, sent, audio } = harness();
    let finishOpening: (started: boolean) => void = () => {};
    vi.mocked(audio.play).mockReturnValueOnce(
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    );
    player.playPause();
    player.destroy();
    finishOpening(true);
    await Promise.resolve();
    expect(sent.map(({ kind }) => kind)).toEqual(['pause', 'seek', 'pause']);
  });
});

describe('reviewed thinking gap in a recording', () => {
  it.each(['elapsed', 'manual pause', 'skip', 'dispose', 'seek'])('respects %s', async (action) => {
    vi.useFakeTimers();
    const { player, mediaAt, audio } = harness(true, 1, 60);
    player.playPause();
    await Promise.resolve();
    mediaAt(65);
    vi.advanceTimersByTime(50);
    expect(player.mode).toBe('paused');
    expect(audio.pause).toHaveBeenCalledTimes(1);
    if (action === 'manual pause') player.pause();
    if (action === 'skip') player.playPause();
    if (action === 'dispose') player.destroy();
    if (action === 'seek') player.seek(120);
    vi.advanceTimersByTime(5100);
    expect(audio.resume).toHaveBeenCalledTimes(['elapsed', 'skip'].includes(action) ? 1 : 0);
    player.destroy();
  });
});
