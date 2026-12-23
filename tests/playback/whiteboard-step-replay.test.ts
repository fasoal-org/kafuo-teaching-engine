import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLessonReturn,
  createWhiteboardReplay,
  replaySegments,
  reviewSegments,
  sectionStarts,
  sourceParts,
  whiteboardReplayMaterial,
  writtenAt,
  type WhiteboardReplayMaterial,
} from '@/lib/playback/whiteboard-step-replay';
import { createComparisonWhiteboardAudio } from '@/lib/playback/signed-whiteboard-step';
import { createWhiteboardWebPlayer } from '@/lib/playback/whiteboard-episode-bridge';
import { whiteboardEpisodePlaybackProfile } from '@/lib/playback/whiteboard-episode-rates';
import { createWhiteboardReplayAudio } from '@/lib/playback/whiteboard-replay-audio';
import type { WhiteboardHostMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  linkedBoardContent,
  linkedBoardTimeline,
  LINKED_BOARD_WINDOWS,
} from '../fixtures/whiteboard-episode/linked-board';

const { program } = linkedBoardContent();

/** Clips of whole sentences, each on its own clock, as a learner receives them. */
function released(groups: readonly (readonly string[])[], open = async () => 'clip') {
  const { entries } = linkedBoardTimeline();
  return whiteboardReplayMaterial(
    'linked',
    groups.map((ids) => {
      const windows = LINKED_BOARD_WINDOWS.filter(({ sentenceId }) => ids.includes(sentenceId));
      const from = windows[0]!.startMs;
      const at = <T extends { startMs: number; endMs: number }>(item: T) => ({
        ...item,
        startMs: item.startMs - from,
        endMs: item.endMs - from,
      });
      return {
        durationMs: windows.at(-1)!.endMs - from,
        windows: windows.map(at),
        entries: entries.filter(({ sentenceId }) => ids.includes(sentenceId)).map(at),
        open,
      };
    }),
    [
      { stepId: 'ask', title: 'What moves the air?' },
      { stepId: 'work', title: 'Warm and cool air' },
    ],
  )!;
}
const whole = released([['s-ask'], ['s-heat', 's-move', 's-cool'], ['s-close']]);
const prefix = released([['s-ask'], ['s-heat', 's-move']]);

describe('the narration that explains one part', () => {
  const effect = { id: 'effect', version: 1, sources: [{ id: 'cause', version: 1 }] };
  const result = {
    id: 'result',
    version: 1,
    sources: [
      { id: 'effect', version: 1 },
      { id: 'cause', version: 2 },
    ],
  };

  it('is its source and then the part itself, without what stands before them', () => {
    expect(replaySegments(program, whole, effect)).toEqual([{ startMs: 1000, endMs: 3000 }]);
  });

  it('covers every contributor and skips the unrelated words between them', () => {
    // `cause` version 1 (1000 to 2000) is not a source: the same id was written again later.
    expect(replaySegments(program, whole, result)).toEqual([
      { startMs: 2000, endMs: 4000 },
      { startMs: 4000, endMs: 5000 },
    ]);
  });

  it('is offered only when recordings this learner was given explain all of it', () => {
    expect(replaySegments(program, prefix, effect)).toEqual([{ startMs: 1000, endMs: 3000 }]);
    // The result itself was not released, only what it came from.
    expect(replaySegments(program, prefix, result)).toEqual([]);
    // The result was released, but not the work it came from.
    expect(replaySegments(program, released([['s-close']]), result)).toEqual([]);
    // Work an earlier lesson part left on the board has no recording here.
    const [first] = result.sources;
    const earlier = { ...result, sources: [first!, { id: 'cause', version: 0 }] };
    expect(replaySegments(program, whole, earlier)).toEqual([]);
    expect(replaySegments(program, whole, { ...result, sources: [first!] })).not.toEqual([]);
  });

  it('hears every piece of ink that one drawn source is made of', () => {
    const drawn = {
      ...program,
      boardLinks: {
        v: 1 as const,
        links: [
          {
            id: 'result',
            version: 1,
            sources: [{ target: { id: 'air', members: ['topic', 'effect'] }, versions: [1, 1] }],
          },
        ],
      },
    };
    const picked = { id: 'result', version: 1, sources: [{ id: 'air', version: 1 }] };
    expect(sourceParts(drawn, picked, 0)).toEqual([
      { id: 'topic', version: 1 },
      { id: 'effect', version: 1 },
    ]);
    expect(replaySegments(drawn, whole, picked)).toEqual([
      { startMs: 0, endMs: 1000 },
      { startMs: 2000, endMs: 3000 },
      { startMs: 4000, endMs: 5000 },
    ]);
  });

  it('hears what the line itself went on to make of a source, when the lesson links them', () => {
    // `cause` is written (1000 to 2000), then goes on in its second version (3000 to 4000).
    const picked = { id: 'result', version: 1, sources: [{ id: 'cause', version: 1 }] };
    const linked = (from: string) => ({
      ...program,
      boardLinks: {
        v: 1 as const,
        links: [
          { id: 'cause', version: 2, sources: [{ target: { id: from }, versions: [1] }] },
          {
            id: 'result',
            version: 1,
            sources: [{ target: { id: 'cause', math: 'x' }, versions: [2] }],
          },
        ],
      },
    });
    expect(replaySegments(linked('cause'), whole, picked)).toEqual([
      { startMs: 1000, endMs: 2000 },
      { startMs: 3000, endMs: 4000 },
      { startMs: 4000, endMs: 5000 },
    ]);
    // A continuation that came from something else does not explain this source.
    expect(replaySegments(linked('topic'), whole, picked)).toEqual([
      { startMs: 1000, endMs: 2000 },
      { startMs: 4000, endMs: 5000 },
    ]);
  });

  it('keeps parts that are drawn at the same words together', () => {
    const steps = program.steps.map((step) =>
      step.id !== 'work'
        ? step
        : {
            ...step,
            ops: step.ops.map((op) => ({ ...op, cue: (step.ops[0] as { cue: unknown }).cue })),
          },
    ) as typeof program.steps;
    const material = released([['s-ask'], ['s-heat', 's-move', 's-cool'], ['s-close']]);
    const together = {
      ...material,
      timeline: {
        ...material.timeline,
        entries: material.timeline.entries.map((entry) =>
          entry.stepId === 'work'
            ? { ...entry, sentenceId: 's-heat', startMs: 1300, endMs: 1700 }
            : entry,
        ),
      },
    };
    // The words before and after the shared cue explain each of them.
    expect(replaySegments({ steps }, together, { id: 'effect', version: 1, sources: [] })).toEqual([
      { startMs: 1000, endMs: 2000 },
    ]);
  });

  it('knows when an erased part was on the board, by its exact version', () => {
    expect(writtenAt(program, whole, { id: 'cause', version: 1 })).toBe(1700);
    expect(writtenAt(program, whole, { id: 'cause', version: 2 })).toBe(3700);
    expect(writtenAt(program, prefix, { id: 'cause', version: 2 })).toBeNull();
    expect(writtenAt(program, whole, { id: 'cause', version: 3 })).toBeNull();
  });

  it('starts each released section at its first recorded words and cuts a review to its range', () => {
    expect(sectionStarts(program, whole).map(({ startMs }) => startMs)).toEqual([0, 1000]);
    expect(sectionStarts(program, released([['s-ask']])).map(({ startMs }) => startMs)).toEqual([
      0,
    ]);
    expect(reviewSegments(whole, 500, 3500)).toEqual([
      { startMs: 500, endMs: 1000 },
      { startMs: 1000, endMs: 3500 },
    ]);
  });
});

describe('playing a part again', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function player(
    material: WhiteboardReplayMaterial,
    segments: { startMs: number; endMs: number }[],
    paused = false,
  ) {
    let at = 0;
    let running = false;
    let last = Date.now();
    const on: Record<'ended' | 'error' | 'interrupted', () => void> = {
      ended: () => {},
      error: () => {},
      interrupted: () => {},
    };
    const read = () => {
      const now = Date.now();
      if (running) at += now - last;
      last = now;
      return at;
    };
    const audio = {
      open: vi.fn(async (_address: string, ms: number) => {
        read();
        at = ms;
        running = false;
        return true;
      }),
      pause: vi.fn(() => {
        read();
        running = false;
      }),
      resume: vi.fn(() => {
        read();
        running = true;
      }),
      stop: vi.fn(() => {
        read();
        running = false;
      }),
      getCurrentTime: read,
      isPlaying: () => running,
      setPlaybackRate: vi.fn(),
      onEnded: (callback: () => void) => (on.ended = callback),
      onError: (callback: () => void) => (on.error = callback),
      onInterrupted: (callback: () => void) => (on.interrupted = callback),
    };
    const sent: { kind: string; sentenceId?: string | null }[] = [];
    const times: number[] = [];
    const onEnd = vi.fn();
    const onPlaying = vi.fn();
    const onInterrupted = vi.fn();
    const replay = createWhiteboardReplay({
      episodeId: 'linked',
      material,
      segments,
      audio: audio as never,
      rate: 1,
      paused,
      send: (message) => sent.push(message as never),
      onTime: (ms) => times.push(ms),
      onPlaying,
      onInterrupted,
      onEnd,
    });
    return { replay, audio, on, sent, times, onEnd, onPlaying, onInterrupted };
  }

  it('plays each range from its own recording, stops at the last end and tells it once', async () => {
    const opened: number[] = [];
    const material = {
      ...whole,
      clips: whole.clips.map((clip, i) => ({
        ...clip,
        open: async () => (opened.push(i), 'clip' + i),
      })),
    };
    const { replay, audio, times, onEnd, sent } = player(material, [
      { startMs: 2000, endMs: 3000 },
      { startMs: 4000, endMs: 5000 },
    ]);
    replay.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(opened).toEqual([1, 2]);
    expect(audio.open.mock.calls).toEqual([
      ['clip1', 1000],
      ['clip2', 0],
    ]);
    expect(times.some((ms) => ms > 3000 && ms < 4000)).toBe(false);
    expect(Math.max(...times)).toBe(5000);
    expect(onEnd.mock.calls).toEqual([['done']]);
    expect(sent.filter(({ kind }) => kind === 'sentence').map((m) => m.sentenceId)).toEqual([
      's-move',
      's-close',
    ]);
    replay.playPause();
    replay.destroy();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('ends without sound when the recording is refused, and never after it was left', async () => {
    const refused = released([['s-ask']], async () => null as never);
    const first = player(refused, [{ startMs: 0, endMs: 1000 }]);
    first.replay.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(first.audio.open).not.toHaveBeenCalled();
    expect(first.onEnd.mock.calls).toEqual([['failed']]);

    const second = player(whole, [{ startMs: 0, endMs: 1000 }]);
    second.replay.start();
    second.replay.destroy();
    await vi.advanceTimersByTimeAsync(3000);
    expect(second.onEnd).not.toHaveBeenCalled();
    expect(second.audio.open).not.toHaveBeenCalled();
  });

  it('never sounds after a pause that came while the recording was opening', async () => {
    const { replay, audio, onPlaying, onEnd } = player(whole, [{ startMs: 2000, endMs: 3000 }]);
    let opened = (_stands: boolean) => {};
    audio.open.mockImplementation(() => new Promise((resolve) => (opened = resolve)));
    replay.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(onPlaying.mock.calls).toEqual([[true]]);
    replay.playPause();
    expect(onPlaying.mock.lastCall).toEqual([false]);
    opened(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(audio.resume).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    replay.playPause();
    await vi.advanceTimersByTimeAsync(100);
    expect(audio.resume).toHaveBeenCalledTimes(1);
    expect(audio.isPlaying()).toBe(true);
    replay.destroy();
  });

  it('fails once when the recording cannot stand at its moment, or breaks later', async () => {
    const elsewhere = player(whole, [{ startMs: 2000, endMs: 3000 }]);
    elsewhere.audio.open.mockResolvedValue(false);
    elsewhere.replay.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(elsewhere.audio.resume).not.toHaveBeenCalled();
    expect(elsewhere.onEnd.mock.calls).toEqual([['failed']]);

    const { replay, on, times, onEnd, onPlaying } = player(whole, [{ startMs: 2000, endMs: 3000 }]);
    replay.start();
    await vi.advanceTimersByTimeAsync(200);
    on.error();
    on.error();
    const heard = times.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(times).toHaveLength(heard);
    expect(vi.getTimerCount()).toBe(0);
    expect(onEnd.mock.calls).toEqual([['failed']]);
    expect(onPlaying.mock.lastCall).toEqual([false]);
  });

  it('waits for the learner after the device took the sound away', async () => {
    const { replay, audio, on, onEnd, onInterrupted } = player(whole, [
      { startMs: 2000, endMs: 3000 },
    ]);
    replay.start();
    await vi.advanceTimersByTimeAsync(200);
    on.interrupted();
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(audio.isPlaying()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(onEnd).not.toHaveBeenCalled();
    expect(audio.resume).toHaveBeenCalledTimes(1);
    replay.destroy();
  });

  it('opens on a still moment, without asking for its recording, when the lesson was paused', async () => {
    const { replay, audio, sent } = player(whole, [{ startMs: 2000, endMs: 3000 }], true);
    replay.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(audio.open).not.toHaveBeenCalled();
    expect(sent.at(-1)!.kind).toBe('pause');
    replay.playPause();
    await vi.advanceTimersByTimeAsync(200);
    expect(audio.open).toHaveBeenCalledTimes(1);
    expect(audio.isPlaying()).toBe(true);
  });

  it('keeps the same recording and moment when the board is rebuilt', async () => {
    const { replay, audio, sent } = player(whole, [{ startMs: 1000, endMs: 3000 }]);
    replay.start();
    await vi.advanceTimersByTimeAsync(600);
    sent.length = 0;
    replay.reattachBoard();
    expect(sent.map(({ kind }) => kind)).toEqual(['rate', 'seek', 'resume', 'sentence']);
    expect(audio.open).toHaveBeenCalledTimes(1);
    expect(audio.isPlaying()).toBe(true);
    replay.destroy();
  });
});

/** A media element that needs a moment for everything, and notes what could be heard. */
class Media {
  static last: Media;
  static log: string[] = [];
  /** Where a move really ends, when a server cannot serve that part. */
  static lands?: number;
  static refuse = false;
  paused = true;
  ended = false;
  muted = false;
  volume = 1;
  playbackRate = 1;
  src = '';
  onseeked: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onemptied: (() => void) | null = null;
  onended: (() => void) | null = null;
  onpause: (() => void) | null = null;
  private at = 0;
  constructor() {
    Media.last = this;
  }
  get currentTime() {
    return this.at;
  }
  set currentTime(to: number) {
    this.at = to;
    setTimeout(() => {
      this.at = Media.lands ?? to;
      this.onseeked?.();
    }, 30);
  }
  async play() {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (Media.refuse && !this.muted) throw new Error('refused');
    this.paused = false;
    if (!this.muted) Media.log.push(`heard from ${this.at}`);
  }
  pause() {
    this.paused = true;
    setTimeout(() => this.onpause?.(), 1);
  }
  removeAttribute() {
    this.src = '';
  }
  load() {
    setTimeout(() => this.onemptied?.(), 1);
  }
}

function fakeMedia() {
  vi.useFakeTimers();
  vi.stubGlobal('Audio', Media);
  Media.log = [];
  Media.lands = undefined;
  Media.refuse = false;
}
function realMedia() {
  vi.useRealTimers();
  vi.unstubAllGlobals();
}

describe('the sound of a replay', () => {
  beforeEach(fakeMedia);
  afterEach(realMedia);
  const opened = async (audio: ReturnType<typeof createWhiteboardReplayAudio>, atMs: number) => {
    const opening = audio.open('clip', atMs);
    await vi.advanceTimersByTimeAsync(500);
    return opening;
  };

  it('is silent until it stands at its moment and is asked to go on', async () => {
    const audio = createWhiteboardReplayAudio(async (address) => address);
    // The learner's own sound switch does not end the silence of an opening recording.
    const opening = audio.open('clip', 30_000);
    await vi.advanceTimersByTimeAsync(30);
    audio.setMuted(false);
    expect(Media.last.muted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(await opening).toBe(true);
    expect(audio.isPlaying()).toBe(false);
    expect(Media.log).toEqual([]);
    audio.resume();
    await vi.advanceTimersByTimeAsync(50);
    expect(Media.log).toEqual(['heard from 30']);
  });

  it('is refused when its address is, when it lands elsewhere or when it was left', async () => {
    expect(
      await opened(
        createWhiteboardReplayAudio(async () => null),
        0,
      ),
    ).toBe(false);
    Media.lands = 0;
    const audio = createWhiteboardReplayAudio(async (address) => address);
    expect(await opened(audio, 30_000)).toBe(false);
    Media.lands = undefined;
    const left = audio.open('clip', 30_000);
    await vi.advanceTimersByTimeAsync(30);
    audio.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(await left).toBe(false);
    expect(Media.log).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tells a pause of the device and a refused start, but not its own pause', async () => {
    const audio = createWhiteboardReplayAudio(async (address) => address);
    const [failed, interrupted] = [vi.fn(), vi.fn()];
    audio.onError(failed);
    audio.onInterrupted(interrupted);
    expect(await opened(audio, 1000)).toBe(true);
    audio.resume();
    await vi.advanceTimersByTimeAsync(50);
    audio.pause();
    await vi.advanceTimersByTimeAsync(50);
    expect(interrupted).not.toHaveBeenCalled();
    audio.resume();
    await vi.advanceTimersByTimeAsync(50);
    Media.last.pause();
    await vi.advanceTimersByTimeAsync(50);
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
    Media.refuse = true;
    audio.resume();
    await vi.advanceTimersByTimeAsync(50);
    expect(failed).toHaveBeenCalledTimes(1);
    // Stopping is no failure.
    audio.resume();
    audio.stop();
    await vi.advanceTimersByTimeAsync(50);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe('a recording that opens at the moment the learner chose', () => {
  // Five sentences of three seconds. A stop stands after the last one, at 15 seconds.
  const windows = ['s-ask', 's-heat', 's-move', 's-cool', 's-close'].map((sentenceId, i) => ({
    sentenceId,
    startMs: i * 3000,
    endMs: i * 3000 + 3000,
    source: 'segment' as const,
  }));
  const url = '/api/classroom-media/stage/audio/tts-clip.wav';
  function lesson(options: { measured?: boolean; startMs?: number } = {}) {
    const { program } = linkedBoardContent();
    if (options.measured === false) {
      delete program.boardView;
      delete program.boardLayouts;
    }
    const audio = createComparisonWhiteboardAudio();
    const [modes, sent, said]: [string[], WhiteboardHostMessage[], string[]] = [[], [], []];
    const failed = vi.fn();
    const player = createWhiteboardWebPlayer({
      audio,
      episode: { episodeId: 'linked', program } as never,
      run: { audioId: url, windows, canFinish: false },
      profile: whiteboardEpisodePlaybackProfile('whiteboard', 1)!,
      send: (message) => sent.push(message),
      onPlayback: (mode) => modes.push(mode),
      onSentence: (id) => said.push(id),
      onAudioFailure: failed,
    });
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    return { audio, player, modes, sent, said, failed, wait };
  }
  beforeEach(fakeMedia);
  afterEach(realMedia);

  it('is first heard at the last moment that was chosen', async () => {
    const { player, sent, said, wait } = lesson();
    player.playPause();
    expect(player.opening).toBe(true);
    await wait(5);
    expect(player.choose(8_000)).toBe(true);
    expect(Media.last.muted).toBe(true);
    // The board shows the chosen moment at once.
    expect(sent.at(-1)).toMatchObject({ kind: 'seek', sentenceId: 's-move', episodeTimeMs: 8000 });
    await wait(25);
    expect(player.choose(11_000)).toBe(true);
    await wait(500);
    expect(Media.log).toEqual(['heard from 11']);
    expect(said).toEqual(['s-cool']);
    expect([player.mode, player.seekable, player.opening]).toEqual(['playing', true, false]);
    player.destroy();
  });

  it('never opens past its own end, so the stop after it still holds', async () => {
    const { player, wait } = lesson();
    player.playPause();
    player.choose(99_000);
    await wait(500);
    expect(Media.log).toEqual(['heard from 14.999']);
    player.destroy();
  });

  it('stays silent when it is paused, left or lost while it opens', async () => {
    const paused = lesson();
    paused.player.playPause();
    paused.player.choose(8_000);
    await paused.wait(30);
    paused.player.pause();
    await paused.wait(500);
    expect([Media.log, paused.player.mode]).toEqual([[], 'paused']);
    // Another moment can be chosen meanwhile, and playing goes on from there.
    expect(paused.player.choose(5_000)).toBe(true);
    await paused.wait(500);
    expect(Media.log).toEqual([]);
    paused.player.playPause();
    await paused.wait(500);
    expect(Media.log).toEqual(['heard from 5']);
    paused.player.destroy();

    Media.log = [];
    const left = lesson();
    left.player.playPause();
    left.player.choose(8_000);
    await left.wait(30);
    left.player.destroy();
    await left.wait(500);
    expect([Media.log, left.failed.mock.calls]).toEqual([[], []]);

    // It lands somewhere else: that is a failure, told once, and nothing is heard.
    Media.lands = 0;
    const lost = lesson();
    lost.player.playPause();
    lost.player.choose(8_000);
    await lost.wait(500);
    expect([Media.log, lost.player.mode, lost.failed.mock.calls.length]).toEqual([[], 'idle', 1]);
    lost.player.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is heard only as the learner has set the sound', async () => {
    const { audio, player, wait } = lesson();
    audio.setMuted(true);
    player.playPause();
    player.choose(8_000);
    await wait(500);
    expect([Media.last.muted, Media.log, player.mode]).toEqual([true, [], 'playing']);
    audio.setMuted(false);
    expect(Media.last.muted).toBe(false);
    player.destroy();

    const other = lesson();
    other.player.playPause();
    other.player.choose(8_000);
    // The switch does not end the silence of an opening recording.
    other.audio.setMuted(true);
    other.audio.setMuted(false);
    expect(Media.last.muted).toBe(true);
    await other.wait(500);
    expect(Media.log).toEqual(['heard from 8']);
    other.player.destroy();
  });

  it('opens as before without a choice, and on an older board', async () => {
    const plain = lesson();
    plain.player.playPause();
    await plain.wait(500);
    expect(Media.log).toEqual(['heard from 0']);
    expect(plain.player.choose(8_000)).toBe(false);
    plain.player.destroy();
    Media.log = [];
    const older = lesson({ measured: false });
    older.player.playPause();
    expect(older.player.choose(8_000)).toBe(false);
    await older.wait(500);
    expect(Media.log).toEqual(['heard from 0']);
    older.player.destroy();
  });
});

describe('returning to the lesson', () => {
  it('goes on once, only when it was playing, and only at the same place', () => {
    const back = createLessonReturn();
    back.save('run 1', true);
    // Choosing another part while the first is open does not count as a paused lesson.
    back.save('run 1', false);
    expect(back.take('run 1')).toBe(true);
    expect(back.take('run 1')).toBe(false);

    back.save('run 1', false);
    expect(back.take('run 1')).toBe(false);

    back.save('run 1', true);
    expect(back.take('run 1, held')).toBe(false);

    back.save('run 1', true);
    back.drop();
    expect(back.waiting).toBe(false);
    expect(back.take('run 1')).toBe(false);
  });
});
