import type { WhiteboardClockSource, WhiteboardQuietOpening } from './whiteboard-episode-bridge';

/** The sound of one replay. It is not heard before it stands at the moment that was asked for. */
export interface WhiteboardReplayAudio extends WhiteboardClockSource {
  /**
   * Open a recording in silence and leave it paused at one moment of it. `resume` makes it
   * heard. False when it cannot be opened or does not reach that moment.
   */
  open(address: string, atMs: number): Promise<boolean>;
  resume(): void;
  pause(): void;
  stop(): void;
  setPlaybackRate(rate: number): void;
  onEnded(callback: () => void): void;
  /** An open recording failed, or could not go on. */
  onError(callback: () => void): void;
  /** The device paused it, for example for a call. */
  onInterrupted(callback: () => void): void;
}

const SEEK_TIMEOUT_MS = 10_000;
const SEEK_TOLERANCE_MS = 100;

/** Move a paused element, and say whether it is really there. */
async function standAt(media: HTMLAudioElement, atMs: number): Promise<boolean> {
  const moved = await new Promise<boolean>((resolve) => {
    const settle = (reached: boolean) => {
      clearTimeout(timer);
      media.onseeked = media.onerror = media.onemptied = null;
      resolve(reached);
    };
    const timer = setTimeout(settle, SEEK_TIMEOUT_MS, false);
    media.onseeked = () => settle(true);
    media.onerror = media.onemptied = () => settle(false);
    media.currentTime = atMs / 1000;
  });
  return moved && Math.abs(media.currentTime * 1000 - atMs) <= SEEK_TOLERANCE_MS;
}

/** The same silent opening for a lesson's own recording. `hush` only covers the sound. */
export function quietOpening(
  current: () => HTMLAudioElement | null | undefined,
  hush: (silent: boolean) => void,
): WhiteboardQuietOpening {
  return {
    begin: () => hush(true),
    async standAt(timeMs) {
      const media = current();
      if (!media) return false;
      media.pause();
      return (await standAt(media, timeMs)) && current() === media;
    },
    async goOn() {
      const media = current();
      if (!media) return false;
      hush(false);
      try {
        await media.play();
        return current() === media;
      } catch {
        return false;
      }
    },
  };
}

/** `resolve` gives the source of an address, or null when it may not be heard. */
export function createWhiteboardReplayAudio(resolve: (address: string) => Promise<string | null>) {
  let media: HTMLAudioElement | undefined;
  let source = '';
  let generation = 0;
  let wanted = false;
  let rate = 1;
  let volume = 1;
  let muted = false;
  /** Opening. The learner's own mute waits until the recording stands at its moment. */
  let silent = false;
  let ended: (() => void) | undefined;
  let failed: (() => void) | undefined;
  let interrupted: (() => void) | undefined;

  const release = (address: string | null) => {
    if (address?.startsWith('blob:')) URL.revokeObjectURL(address);
  };
  const audio = {
    async open(address: string, atMs: number) {
      audio.stop();
      const token = generation;
      const found = await resolve(address);
      if (!found || token !== generation) {
        release(found);
        return false;
      }
      const next = new Audio();
      media = next;
      source = found;
      next.src = found;
      next.playbackRate = rate;
      next.volume = volume;
      next.muted = silent = true;
      try {
        // A phone loads nothing before it plays, so it plays without sound first.
        await next.play();
        next.pause();
        const stands = await standAt(next, atMs);
        if (token !== generation) return false;
        if (!stands) {
          audio.stop();
          return false;
        }
      } catch {
        if (token === generation) audio.stop();
        return false;
      }
      silent = false;
      next.muted = muted;
      next.onended = () => ended?.();
      next.onerror = () => failed?.();
      next.onpause = () => {
        if (wanted && next.paused && !next.ended) interrupted?.();
      };
      return true;
    },
    resume() {
      const now = media;
      if (!now) return;
      wanted = true;
      now.play().catch(() => {
        if (media === now && wanted) failed?.();
      });
    },
    pause() {
      wanted = false;
      media?.pause();
    },
    stop() {
      generation++;
      wanted = false;
      if (!media) return;
      media.onended = media.onpause = null;
      media.pause();
      media.removeAttribute('src');
      media.load();
      media.onerror = null;
      media = undefined;
      release(source);
    },
    onEnded(callback: () => void) {
      ended = callback;
    },
    onError(callback: () => void) {
      failed = callback;
    },
    onInterrupted(callback: () => void) {
      interrupted = callback;
    },
    setPlaybackRate(next: number) {
      rate = next;
      if (media) media.playbackRate = next;
    },
    getPlaybackRate: () => rate,
    setMuted(next: boolean) {
      muted = next;
      if (media && !silent) media.muted = next;
    },
    setVolume(next: number) {
      volume = next;
      if (media) media.volume = next;
    },
    getCurrentTime: () => (media?.currentTime ?? 0) * 1000,
    isPlaying: () => media !== undefined && !media.paused && !media.ended,
  } satisfies WhiteboardReplayAudio & {
    setMuted(value: boolean): void;
    setVolume(value: number): void;
  };
  return audio;
}
