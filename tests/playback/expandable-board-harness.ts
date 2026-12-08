/**
 * What the playback tests of the expandable runtime share: a narration player whose start,
 * position and reported length the test controls, a browser-speech fake, and one scene
 * played by the real `PlaybackEngine` and the real `ActionEngine` under a runtime provider.
 *
 * Nothing here selects the runtime in the app: a test hands the engines a provider.
 * Time is vitest's fake clock; a clip's media position is wall time × rate while it plays.
 * Not a test file.
 */
import { vi } from 'vitest';
import type { BoardState } from '@openmaic/dsl';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine, type ActionExecutionOptions } from '@/lib/action/engine';
import { lectureBoardFramePresented, type LectureBoardRuntime } from '@/lib/action/lecture-board';
import { PlaybackEngine } from '@/lib/playback/engine';
import type { PlaybackSnapshot } from '@/lib/playback/types';
import { useCanvasStore, type LectureBoardState } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

/** How `play()` answers: at once, after a load of so many ms, or not at all. */
export type ClipStart = 'now' | 'refused' | 'rejected' | 'never' | number;

export interface FakeClip {
  /** The media ms the clip really plays for. */
  mediaMs: number;
  start?: ClipStart;
  /** What `getDuration()` reports; the real length when absent. */
  reportedMs?: number;
}

/**
 * A narration player for timing tests: no bytes, no TTS. `play()` resolves true when the
 * clip starts. A stop during the load drops the clip, as the real player does. The engine
 * never pauses a clip that is still loading, so such a clip starts when its load ends.
 */
export class ControlledAudio {
  constructor(private readonly clips: Record<string, FakeClip>) {}

  private rate = 1;
  private clipId: string | null = null;
  private position = 0;
  private since = 0;
  private playing = false;
  private stalled = false;
  private loads = 0;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private ended: (() => void) | null = null;
  readonly plays: string[] = [];

  private advance(): void {
    const now = Date.now();
    if (this.playing && !this.stalled) this.position += (now - this.since) * this.rate;
    this.since = now;
  }

  private armEnd(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    if (!this.playing || this.stalled || this.clipId === null) return;
    const left = Math.max(0, this.clips[this.clipId]!.mediaMs - this.position);
    this.endTimer = setTimeout(() => {
      this.advance();
      this.playing = false;
      this.position = this.clips[this.clipId!]!.mediaMs;
      this.ended?.();
    }, left / this.rate);
  }

  async play(audioId: string): Promise<boolean> {
    if (this.endTimer) clearTimeout(this.endTimer);
    const load = ++this.loads;
    const clip = this.clips[audioId];
    const start = clip?.start ?? 'now';
    this.clipId = null;
    this.playing = false;
    if (!clip || start === 'refused') return false;
    if (start === 'rejected') throw new Error('play refused');
    if (start === 'never') return new Promise<boolean>(() => {});
    if (typeof start === 'number' && start > 0) {
      await new Promise((resolve) => setTimeout(resolve, start));
    }
    // A stop, or another play, during the load: this clip never starts.
    if (load !== this.loads) return false;
    this.plays.push(audioId);
    this.clipId = audioId;
    this.position = 0;
    this.since = Date.now();
    this.stalled = false;
    this.playing = true;
    this.armEnd();
    return true;
  }

  pause(): void {
    this.advance();
    this.playing = false;
    this.armEnd();
  }

  resume(): void {
    if (this.clipId === null || this.playing) return;
    this.advance();
    this.playing = true;
    this.armEnd();
  }

  stop(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.loads += 1;
    this.clipId = null;
    this.playing = false;
    this.position = 0;
  }

  /** Freeze (true) or release (false) the media clock of the playing clip: buffering. */
  stall(stalled: boolean): void {
    this.advance();
    this.stalled = stalled;
    this.armEnd();
  }

  /** The clip's media position becomes `ms`, as after the buffer filled past a gap. */
  seek(ms: number): void {
    this.advance();
    this.position = ms;
    this.armEnd();
  }

  /** The sentence ends now, whatever the clip did (a clip that never started). */
  end(): void {
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    this.playing = false;
    this.ended?.();
  }

  setPlaybackRate(rate: number): void {
    this.advance();
    this.rate = rate;
    this.armEnd();
  }

  onEnded(callback: () => void): void {
    this.ended = callback;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  hasActiveAudio(): boolean {
    return this.clipId !== null;
  }

  getCurrentTime(): number {
    this.advance();
    return this.position;
  }

  getDuration(): number {
    if (this.clipId === null) return 0;
    const clip = this.clips[this.clipId]!;
    return clip.reportedMs ?? clip.mediaMs;
  }

  setMuted(): void {}
  setVolume(): void {}
  destroy(): void {
    this.stop();
  }

  asPlayer(): AudioPlayer {
    return this as unknown as AudioPlayer;
  }
}

// ==================== Actions ====================

export const act = (id: string, type: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type, ...extra }) as unknown as Action;

/** A speech that plays the clip `audioId`. `measuredMs` is the clip length known at the cue. */
export const speech = (id: string, audioId?: string, measuredMs?: number): Action =>
  act(id, 'speech', {
    text: `${id} word word word`,
    ...(audioId ? { audioId } : {}),
    ...(measuredMs !== undefined ? { audioProvenance: { measuredDurationMs: measuredMs } } : {}),
  });

/** A text of the expandable format: a minted id and a group id. */
export const text = (n: number, y: number, extra: Record<string, unknown> = {}): Action =>
  act(`a-wb_${n}`, 'wb_draw_text', {
    elementId: `wb_${n}`,
    groupId: 'wbg_1',
    content: `line ${n}`,
    x: 60,
    y,
    width: 400,
    height: 60,
    ...extra,
  });

/** A text as boards were stored before the group field existed. */
export const legacyText = (id: string, y: number): Action =>
  act(id, 'wb_draw_text', { elementId: id, content: id, x: 60, y });

export const refer = (id: string, ...elementIds: string[]): Action =>
  act(id, 'wb_refer', { elementIds });

// ==================== One scene under a runtime provider ====================

export interface RunOptions {
  runtime?: LectureBoardRuntime;
  /** The provider of the action engine, when it differs from the playback engine's. */
  actionRuntime?: LectureBoardRuntime;
  speed?: { value: number };
}

export function runScene(
  actions: Action[],
  clips: Record<string, FakeClip> = {},
  options: RunOptions = {},
) {
  const speed = options.speed ?? { value: 1 };
  const audio = new ControlledAudio(clips);
  audio.setPlaybackRate(speed.value);
  const scene = {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
  const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: 'scene-1' }) };
  const runtime = options.runtime ?? 'expandable';
  const provider = vi.fn(() => runtime);
  const actionProvider = vi.fn(() => options.actionRuntime ?? runtime);
  const actionEngine = new ActionEngine(
    stage as unknown as StageStore,
    audio.asPlayer(),
    null,
    'scene-1',
    actionProvider,
  );

  const t0 = Date.now();
  /**
   * Every lecture board operation the action engine was handed, in order, with its time.
   * `replay`: it was replayed into a reconstruction's draft, not landed in linear play.
   */
  const executed: { id: string; type: string; at: number; silent: boolean; replay: boolean }[] = [];
  /** A test can make the action engine drop an operation: `dropped.when` says which. */
  const dropped: {
    when: ((action: Action, options: ActionExecutionOptions) => boolean) | null;
  } = { when: null };
  const execute = actionEngine.execute.bind(actionEngine);
  vi.spyOn(actionEngine, 'execute').mockImplementation((action, executionOptions = {}) => {
    if (action.type.startsWith('wb_')) {
      executed.push({
        id: action.id,
        type: action.type,
        at: Date.now() - t0,
        silent: executionOptions.silent === true,
        replay: executionOptions.expandable?.draft !== undefined,
      });
    }
    if (dropped.when?.(action, executionOptions)) return Promise.resolve();
    return execute(action, executionOptions);
  });

  const started = new Map<string, number>();
  /** Every speech that started, in order, with its time. */
  const spoken: { text: string; at: number }[] = [];
  const progress: PlaybackSnapshot[] = [];
  /**
   * The board's state when each position was reported for the first time: the moment its
   * action is about to be dispatched, with everything before it landed.
   */
  const boundary = new Map<number, BoardState | null>();
  const engine: PlaybackEngine = new PlaybackEngine(
    [scene],
    actionEngine,
    audio.asPlayer(),
    {
      getPlaybackSpeed: () => speed.value,
      onSpeechStart: (line) => {
        started.set(line.split(' ')[0]!, Date.now() - t0);
        spoken.push({ text: line, at: Date.now() - t0 });
      },
      onProgress: (snapshot) => {
        progress.push(snapshot);
        if (!boundary.has(snapshot.actionIndex)) {
          boundary.set(snapshot.actionIndex, engine.getLectureBoardState());
        }
      },
    },
    provider,
  );

  /**
   * Every landing of linear play on the expandable runtime, in order, with its time: the
   * engine advances the board's state in one place, which is watched here. A reference
   * lands there and nowhere else, since it writes no element.
   */
  const landings: { id: string; type: string; at: number }[] = [];
  const internals = engine as unknown as {
    landBoardEvent: (lifetime: unknown, index: number, action: Action, moveMs?: number) => void;
  };
  const land = internals.landBoardEvent.bind(engine);
  internals.landBoardEvent = (lifetime, index, action, moveMs) => {
    landings.push({ id: action.id, type: action.type, at: Date.now() - t0 });
    land(lifetime, index, action, moveMs);
  };

  /** When each element was first in the store's lecture board. */
  const landed = new Map<string, number>();
  /** Every lecture board record the store was given, in order. */
  const writes: (LectureBoardState | null)[] = [];
  let last = useCanvasStore.getState().lectureBoard;
  const unsubscribe = useCanvasStore.subscribe((state) => {
    if (state.lectureBoard !== last) {
      last = state.lectureBoard;
      writes.push(last);
    }
    for (const element of state.lectureBoard?.whiteboard.elements ?? []) {
      if (!landed.has(element.id)) landed.set(element.id, Date.now() - t0);
    }
  });

  const record = (): LectureBoardState | null => useCanvasStore.getState().lectureBoard;
  return {
    audio,
    engine,
    actionEngine,
    provider,
    actionProvider,
    scene,
    speed,
    executed,
    dropped,
    started,
    spoken,
    progress,
    boundary,
    landed,
    writes,
    record,
    /**
     * The time `id` landed in linear play, or undefined: its landing in the board's state on
     * the expandable runtime, and the moment it was handed to its executor on the legacy one.
     */
    at: (id: string): number | undefined =>
      (
        landings.find((entry) => entry.id === id) ??
        executed.find((entry) => entry.id === id && !entry.replay)
      )?.at,
    /** The board operations of linear play, in the order they landed. */
    order: (): string[] =>
      (landings.length > 0
        ? landings.filter((entry) => entry.type.startsWith('wb_'))
        : executed.filter((entry) => !entry.replay)
      ).map((entry) => entry.id),
    elementIds: (): string[] => (record()?.whiteboard.elements ?? []).map((el) => el.id),
    state: () => engine.getLectureBoardState(),
    /**
     * The frame driver: the canvas reports that it painted a frame for the record's view.
     * `windowHeight` is the window it shows the board in (the base sheet's height here).
     */
    present: (windowHeight = 562.5): void => {
      const board = record();
      if (!board) return;
      lectureBoardFramePresented({
        boardId: board.whiteboard.id,
        view: board.view ?? 0,
        windowHeight,
      });
    },
    dispose: (): void => {
      unsubscribe();
      engine.stop();
    },
  };
}

export type Run = ReturnType<typeof runScene>;

/** Lets every microtask that is already due run, without moving the clock. */
export async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

// ==================== Browser speech ====================

export interface SpokenUtterance {
  text: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

/**
 * `window.speechSynthesis` and `SpeechSynthesisUtterance` for a test: every utterance the
 * engine speaks is kept, and the test fires its events. Returns the fake and its undo.
 */
export function installBrowserSpeech() {
  const spoken: SpokenUtterance[] = [];
  let cancels = 0;
  class Utterance implements SpokenUtterance {
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    rate = 1;
    volume = 1;
    lang = '';
    voice: unknown = null;
    constructor(readonly text: string) {}
  }
  const synthesis = {
    speak: (utterance: SpokenUtterance) => spoken.push(utterance),
    cancel: () => {
      cancels += 1;
    },
    getVoices: () => [{ voiceURI: 'fake', lang: 'en-US' }],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  vi.stubGlobal('window', { speechSynthesis: synthesis });
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  return {
    spoken,
    cancels: () => cancels,
    /** The utterance spoken last. */
    current: (): SpokenUtterance => spoken[spoken.length - 1]!,
    uninstall: () => vi.unstubAllGlobals(),
  };
}
