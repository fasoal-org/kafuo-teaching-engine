/**
 * Hearing a released step of a board lesson again.
 *
 * Everything here runs on one clock, the replay clock: the released clips laid one after the
 * other. It is separate from the lesson's own player. A replay has its own audio element and
 * its own board, so the lesson keeps its place, its pause and its hold, and a replay can never
 * complete a step, record an answer or move a checkpoint.
 *
 * The Flutter player has the same rules (`runner_whiteboard_step_replay.dart`).
 */
import {
  walkWhiteboardContent,
  type WhiteboardBoardSource,
  type WhiteboardOp,
  type WhiteboardProgram,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { WhiteboardSection } from '@/lib/whiteboard/whiteboard-sections';
import {
  buildClockMessage,
  buildRateMessage,
  buildSeekMessage,
  buildSentenceMessage,
  WHITEBOARD_CLOCK_DEFAULT_INTERVAL_MS,
  type WhiteboardWebNarrationRun,
  type WhiteboardWebSentenceWindow,
} from './whiteboard-episode-bridge';
import type { WhiteboardReplayAudio } from './whiteboard-replay-audio';

type Timeline = NonNullable<WhiteboardBridgeEpisode['timeline']>;

/** One recording a learner has already been given, on the replay clock. */
export interface WhiteboardReplayClip {
  readonly startMs: number;
  readonly endMs: number;
  readonly windows: readonly WhiteboardWebSentenceWindow[];
  /** The recording's address, or null when it may not be heard. */
  readonly open: (signal: AbortSignal) => Promise<string | null>;
}

export interface WhiteboardReplayMaterial {
  readonly timeline: Timeline;
  readonly clips: readonly WhiteboardReplayClip[];
  readonly sections: readonly WhiteboardSection[];
}

export interface WhiteboardReplaySegment {
  readonly startMs: number;
  readonly endMs: number;
}

interface ClipSource {
  readonly durationMs: number;
  /** Times on the clip's own clock. */
  readonly windows: readonly WhiteboardWebSentenceWindow[];
  readonly entries: Timeline['entries'];
  readonly open: WhiteboardReplayClip['open'];
}

/** Lay released clips one after the other. */
export function whiteboardReplayMaterial(
  episodeId: string,
  sources: readonly ClipSource[],
  sections: readonly WhiteboardSection[] = [],
): WhiteboardReplayMaterial | null {
  const clips: WhiteboardReplayClip[] = [];
  const entries: Timeline['entries'] = [];
  let offset = 0;
  const at = <T extends { readonly startMs: number; readonly endMs: number }>(item: T): T => ({
    ...item,
    startMs: item.startMs + offset,
    endMs: item.endMs + offset,
  });
  for (const source of sources) {
    if (!(source.durationMs > 0) || !source.windows.length) return null;
    const own = new Set(source.windows.map(({ sentenceId }) => sentenceId));
    clips.push({
      startMs: offset,
      endMs: offset + source.durationMs,
      windows: source.windows.map(at),
      open: source.open,
    });
    entries.push(...source.entries.filter(({ sentenceId }) => own.has(sentenceId)).map(at));
    offset += source.durationMs;
  }
  return clips.length ? { timeline: { episodeId, entries }, clips, sections } : null;
}

/** A whole measured run a reviewer may already hear in full. */
export function runReplayMaterial(
  episodeId: string,
  run: WhiteboardWebNarrationRun,
  sections?: readonly WhiteboardSection[],
) {
  return whiteboardReplayMaterial(
    episodeId,
    [
      {
        durationMs: run.windows.at(-1)?.endMs ?? 0,
        windows: run.windows,
        entries: run.timeline.entries,
        open: async () => run.audioId,
      },
    ],
    sections,
  );
}

/** The runs a preview has reached. A run behind an open hold is not among them. */
export function authorReplayMaterial(
  episodeId: string,
  timeMap: WhiteboardTimeMap,
  timeline: Pick<Timeline, 'entries'>,
  reachedRuns: number,
  open: (runIndex: number, signal: AbortSignal) => Promise<string | null>,
  sections?: readonly WhiteboardSection[],
) {
  return whiteboardReplayMaterial(
    episodeId,
    timeMap.runs.slice(0, reachedRuns).map(({ durationMs, sentences }, index) => ({
      durationMs,
      windows: sentences,
      entries: timeline.entries,
      open: (signal: AbortSignal) => open(index, signal),
    })),
    sections,
  );
}

const overlaps = (clip: WhiteboardReplaySegment, ms: number) =>
  ms >= clip.startMs && ms < clip.endMs;

/** Ranges in order, joined where they touch. A pause in the voice of this size is not a gap. */
function joined(
  ranges: readonly WhiteboardReplaySegment[],
  clips: readonly WhiteboardReplayClip[],
) {
  const TOUCH_MS = 250;
  const out: { startMs: number; endMs: number }[] = [];
  for (const range of [...ranges].sort((a, b) => a.startMs - b.startMs)) {
    const last = out.at(-1);
    const sameClip =
      last && clips.some((c) => overlaps(c, last.startMs) && overlaps(c, range.startMs));
    if (last && sameClip && range.startMs <= last.endMs + TOUCH_MS)
      last.endMs = Math.max(last.endMs, range.endMs);
    else out.push({ ...range });
  }
  return out;
}

type WrittenPart = { readonly id: string; readonly version: number };
type SelectedPart = WrittenPart & { readonly sources: readonly WrittenPart[] };

/** One source exactly as the lesson stored it: the part it names and the versions it stood in. */
export function storedSource(
  program: Pick<WhiteboardProgram, 'boardLinks'>,
  selection: WrittenPart,
  index: number,
): WhiteboardBoardSource | undefined {
  return program.boardLinks?.links.find(
    ({ id, version }) => id === selection.id && version === selection.version,
  )?.sources[index];
}

/** What was written for one source. A drawn part or a table row is several pieces of ink. */
export function sourceParts(
  program: Pick<WhiteboardProgram, 'boardLinks'>,
  selection: SelectedPart,
  index: number,
): readonly WrittenPart[] {
  const source = selection.sources[index]!;
  const { target, versions } = storedSource(program, selection, index) ?? {};
  return target?.members && target.id === source.id
    ? target.members.map((id, i) => ({ id, version: versions![i]! }))
    : [source];
}

/**
 * One source and what its own line went on to make of it: `8(5c)` is explained by
 * `8(5c) = 40c`. Only a continuation that the lesson links to the source, and only up to the
 * line as it stood when the selected part was written.
 */
function explainedParts(
  program: Pick<WhiteboardProgram, 'boardLinks'>,
  selection: SelectedPart,
  index: number,
): readonly WrittenPart[] {
  const parts = [...sourceParts(program, selection, index)];
  const linked = ({ id, version }: WrittenPart) =>
    program.boardLinks?.links.find((link) => link.id === id && link.version === version)?.sources;
  const { target, versions } = linked(selection)?.[index] ?? {};
  const { id, version } = selection.sources[index]!;
  if (!target || target.members || target.id !== id) return parts;
  for (let next = version + 1; next <= versions![0]!; next++)
    if (
      linked({ id, version: next })?.some(
        (from) =>
          from.target.id === id && parts.some((part) => from.versions.includes(part.version)),
      )
    )
      parts.push({ id, version: next });
  return parts;
}

/**
 * The narration that explains one selected part: how each of its sources was worked out, then
 * how the part itself was written. Nothing between them is played. Two parts with the same
 * text have different sources, so they have different ranges. Empty when a released recording
 * explains only some of it: half an explanation is not offered as the whole one.
 */
export function replaySegments(
  program: Pick<WhiteboardProgram, 'steps' | 'boardLinks'>,
  material: WhiteboardReplayMaterial,
  selection: SelectedPart,
): WhiteboardReplaySegment[] {
  const windows = new Map(
    material.clips.flatMap((clip) => clip.windows.map((w) => [w.sentenceId, w] as const)),
  );
  const timed = new Map(
    material.timeline.entries.map((entry) => [entry.stepId + ' ' + entry.opIndex, entry]),
  );
  /** Every written part in the order it was written, with its time. */
  const parts: {
    id: string;
    version: number;
    startMs: number;
    endMs: number;
    said: WhiteboardWebSentenceWindow;
    cue: string;
  }[] = [];
  walkWhiteboardContent(
    program.steps as readonly { readonly ops: readonly WhiteboardOp[] }[],
    ({ id, version, stepIndex, opIndex, op }) => {
      const entry = timed.get(program.steps[stepIndex]!.id + ' ' + opIndex);
      const said = entry && windows.get(entry.sentenceId);
      const cue = JSON.stringify(op.cue ?? [id, version]);
      if (entry && said)
        parts.push({ id, version, startMs: entry.startMs, endMs: entry.endMs, said, cue });
    },
  );
  parts.sort((a, b) => a.startMs - b.startMs);
  const range = (id: string, version: number, whole: boolean): WhiteboardReplaySegment | null => {
    const at = parts.findIndex((part) => part.id === id && part.version === version);
    if (at < 0) return null;
    const { said, cue } = parts[at]!;
    let first = at;
    let last = at;
    // The same words explain everything that is drawn at them. A source is worked out from
    // the first part of its own line, when nothing else of that sentence stands in between.
    while (
      parts[first - 1]?.said.sentenceId === said.sentenceId &&
      (parts[first - 1]!.cue === parts[first]!.cue || (whole && parts[first - 1]!.id === id))
    )
      first--;
    while (parts[last + 1]?.said.sentenceId === said.sentenceId && parts[last + 1]!.cue === cue)
      last++;
    const before = parts[first - 1];
    const after = parts[last + 1];
    return {
      // The words before a part explain it, from where the part before it was finished.
      startMs:
        before?.said.sentenceId === said.sentenceId
          ? Math.min(Math.max(before.endMs, said.startMs), parts[first]!.startMs)
          : said.startMs,
      endMs:
        after?.said.sentenceId === said.sentenceId
          ? Math.max(after.startMs, parts[last]!.startMs)
          : said.endMs,
    };
  };
  const ranges = [
    ...selection.sources
      .flatMap((_, index) => explainedParts(program, selection, index))
      .map(({ id, version }) => (version > 0 ? range(id, version, true) : null)),
    range(selection.id, selection.version, false),
  ];
  const heard = ranges.flatMap((item) => (item && item.endMs > item.startMs ? [item] : []));
  return heard.length === ranges.length ? joined(heard, material.clips) : [];
}

/** Everything heard from one released moment to another, recording by recording. */
export function reviewSegments(
  material: WhiteboardReplayMaterial,
  fromMs: number,
  toMs = Infinity,
): WhiteboardReplaySegment[] {
  return material.clips
    .map(({ startMs, endMs }) => ({
      startMs: Math.max(startMs, fromMs),
      endMs: Math.min(endMs, toMs),
    }))
    .filter(({ startMs, endMs }) => endMs > startMs + 1);
}

/** The moment one part had just been written, or null when it has no released recording. */
export function writtenAt(
  program: Pick<WhiteboardProgram, 'steps'>,
  material: WhiteboardReplayMaterial,
  part: { readonly id: string; readonly version: number },
): number | null {
  let found: number | null = null;
  walkWhiteboardContent(
    program.steps as readonly { readonly ops: readonly WhiteboardOp[] }[],
    ({ id, version, stepIndex, opIndex }) => {
      if (id !== part.id || version !== part.version) return;
      const stepId = program.steps[stepIndex]!.id;
      const entry = material.timeline.entries.find(
        (item) => item.stepId === stepId && item.opIndex === opIndex,
      );
      const said = material.clips
        .flatMap(({ windows }) => windows)
        .find(({ sentenceId }) => sentenceId === entry?.sentenceId);
      if (entry && said) found = Math.min(entry.endMs, said.endMs - 1);
    },
  );
  return found;
}

/** When each released part starts, on the replay clock. */
export function sectionStarts(
  program: Pick<WhiteboardProgram, 'steps'>,
  material: WhiteboardReplayMaterial,
): { section: WhiteboardSection; startMs: number }[] {
  return material.sections.flatMap((section) => {
    const step = program.steps.find(({ id }) => id === section.stepId);
    const spoken = new Set(step?.sentences.map(({ id }) => id));
    const first = material.clips
      .flatMap(({ windows }) => windows)
      .find(({ sentenceId }) => spoken.has(sentenceId));
    return first ? [{ section, startMs: first.startMs }] : [];
  });
}

export type WhiteboardReplayEnd = 'done' | 'failed';

export interface WhiteboardReplayOptions {
  readonly episodeId: string;
  readonly material: WhiteboardReplayMaterial;
  readonly segments: readonly WhiteboardReplaySegment[];
  readonly audio: WhiteboardReplayAudio;
  readonly rate: number;
  /** Show the first moment and wait: the learner moved while the lesson was paused. */
  readonly paused?: boolean;
  readonly send: (message: WhiteboardHostMessage) => void;
  readonly onTime?: (ms: number) => void;
  readonly onSentence?: (sentenceId: string) => void;
  /** What the learner asked for, also while a recording is still opening. */
  readonly onPlaying?: (playing: boolean) => void;
  /** The device took the sound away. It is paused now and waits for the learner. */
  readonly onInterrupted?: () => void;
  /** Once, and never after `destroy`. */
  readonly onEnd: (end: WhiteboardReplayEnd) => void;
}

/** Plays the given ranges in order on their own audio and board, and stops at the last end. */
export function createWhiteboardReplay(options: WhiteboardReplayOptions) {
  const { episodeId, material, audio, send } = options;
  const segments = [...options.segments];
  const windows = material.clips.flatMap((clip) => clip.windows);
  const abort = new AbortController();
  let index = 0;
  let rate = options.rate;
  let over = false;
  let playing = false;
  let paused = options.paused === true;
  let ready = false;
  /** Shown without its recording, because the learner has not asked to hear it yet. */
  let waiting = false;
  let nextWindow = 0;
  let base = 0;
  let generation = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  const post = (message: WhiteboardHostMessage | null) => {
    if (message) send(message);
  };
  const time = () => base + audio.getCurrentTime();
  const setPlaying = (next: boolean) => {
    if (playing === next) return;
    playing = next;
    options.onPlaying?.(next);
  };
  const stopTicker = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const goOn = () => {
    audio.resume();
    post(whiteboardHostMessage('resume', {}));
    stopTicker();
    timer = setInterval(tick, WHITEBOARD_CLOCK_DEFAULT_INTERVAL_MS);
    // The first reading may already end a very short range.
    tick();
  };
  const end = (how: WhiteboardReplayEnd) => {
    if (over) return;
    over = true;
    abort.abort();
    stopTicker();
    audio.stop();
    post(whiteboardHostMessage('pause', {}));
    setPlaying(false);
    options.onEnd(how);
  };
  const advance = () => {
    index++;
    if (index < segments.length) void open();
    else end('done');
  };
  const say = (ms: number) => {
    const segment = segments[index]!;
    while (nextWindow < windows.length && windows[nextWindow]!.startMs <= ms) {
      const window = windows[nextWindow++]!;
      if (window.startMs >= segment.endMs) return;
      options.onSentence?.(window.sentenceId);
      post(buildSentenceMessage(episodeId, window.sentenceId, ms));
    }
  };
  /** Paint one moment with its words named, and stay there. */
  const hold = (ms: number, at: number) => {
    const { sentenceId } = windows[at]!;
    post(whiteboardHostMessage('resume', {}));
    post(buildSentenceMessage(episodeId, sentenceId, ms));
    post(whiteboardHostMessage('pause', {}));
    options.onSentence?.(sentenceId);
  };
  const tick = () => {
    if (over || paused || !ready || !audio.isPlaying()) return;
    const segment = segments[index]!;
    const ms = Math.min(time(), segment.endMs);
    post(buildClockMessage(episodeId, ms));
    say(ms);
    options.onTime?.(ms);
    if (ms >= segment.endMs) {
      audio.pause();
      stopTicker();
      advance();
    }
  };
  /**
   * Put the board at the start of a range, and the recording too, in silence. It is heard only
   * when both stand there and the learner has not paused in the meantime.
   */
  const open = async () => {
    const token = ++generation;
    const segment = segments[index]!;
    const clip = material.clips.find((item) => overlaps(item, segment.startMs));
    const at = windows.findIndex(({ startMs, endMs }) =>
      overlaps({ startMs, endMs }, segment.startMs),
    );
    ready = false;
    waiting = false;
    stopTicker();
    if (!clip || at < 0) return end('failed');
    nextWindow = at;
    post(buildSeekMessage(episodeId, windows[at]!.sentenceId, segment.startMs));
    options.onTime?.(segment.startMs);
    if (paused) {
      waiting = true;
      hold(segment.startMs, at);
      return;
    }
    setPlaying(true);
    try {
      const address = await clip.open(abort.signal);
      if (over || token !== generation) return;
      if (!address) return end('failed');
      audio.onEnded(() => {
        if (!over && token === generation && ready) advance();
      });
      audio.onError(() => {
        if (token === generation) end('failed');
      });
      audio.onInterrupted(() => {
        if (over || paused || token !== generation) return;
        playPause();
        options.onInterrupted?.();
      });
      audio.setPlaybackRate(rate);
      const stands = await audio.open(address, segment.startMs - clip.startMs);
      if (over || token !== generation) return;
      if (!stands) return end('failed');
      base = clip.startMs;
      ready = true;
      post(buildRateMessage(rate));
      if (!paused) goOn();
    } catch {
      if (!over && token === generation) end('failed');
    }
  };
  const playPause = () => {
    if (over) return;
    paused = !paused;
    if (waiting && !paused) {
      void open();
      return;
    }
    setPlaying(!paused);
    if (!ready) return;
    if (!paused) {
      goOn();
      return;
    }
    audio.pause();
    stopTicker();
    post(whiteboardHostMessage('pause', {}));
  };

  return {
    start() {
      if (over) return;
      if (segments.length) void open();
      else end('failed');
    },
    /** The board was rebuilt (a rotation). The sound is not touched. */
    reattachBoard() {
      if (over) return;
      const { startMs: from, endMs: to } = segments[index]!;
      const ms = ready ? Math.max(from, Math.min(time(), to - 1)) : from;
      const at = windows.findIndex(({ startMs, endMs }) => overlaps({ startMs, endMs }, ms));
      const window = windows[at];
      if (!window) return;
      post(buildRateMessage(rate));
      post(buildSeekMessage(episodeId, window.sentenceId, ms));
      if (paused) hold(ms, at);
      else if (ready) {
        post(whiteboardHostMessage('resume', {}));
        post(buildSentenceMessage(episodeId, window.sentenceId, ms));
      }
    },
    playPause,
    /** The page went away: stop the sound and wait for the learner. */
    pause() {
      if (!paused) playPause();
    },
    /** Another moment inside what is being reviewed. */
    seek(to: readonly WhiteboardReplaySegment[]) {
      if (over || !to.length) return;
      segments.splice(0, segments.length, ...to);
      index = 0;
      audio.stop();
      void open();
    },
    setRate(next: number) {
      rate = next;
      audio.setPlaybackRate(next);
      post(buildRateMessage(next));
    },
    destroy() {
      if (over) return;
      over = true;
      abort.abort();
      stopTicker();
      audio.stop();
    },
  };
}

export type WhiteboardReplay = ReturnType<typeof createWhiteboardReplay>;

/**
 * Where the lesson was before a learner looked at an earlier part. Saved when they select,
 * before anything is paused, so a lesson that was playing goes on by itself afterwards. It is
 * given back once, and only to the same lesson position: a new seek, another part, a changed
 * hold, an interruption or a refused recording drops it.
 */
export function createLessonReturn() {
  let saved: { position: string; playing: boolean } | null = null;
  return {
    get waiting() {
      return saved !== null;
    },
    save(position: string, playing: boolean) {
      saved ??= { position, playing };
    },
    drop() {
      saved = null;
    },
    /** Should the lesson go on now? */
    take(position: string): boolean {
      const was = saved;
      saved = null;
      return was !== null && was.playing && was.position === position;
    },
  };
}
