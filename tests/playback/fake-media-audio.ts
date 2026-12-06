/**
 * A fake narration clip player for playback timing tests (GTP Fix Plan V1.1 E2, Phase 8):
 * synthetic clips of known media duration, no bytes and no TTS. Media time advances as
 * wall time × playback rate under vitest fake timers; `ended` fires when the clip's media
 * position reaches its duration. `stall()` freezes the media clock while wall time runs
 * (a buffering clip), so a test can tell media time from wall time.
 */
import type { AudioPlayer } from '@/lib/utils/audio-player';

export class FakeMediaAudio {
  /**
   * Media ms of each clip, by `audioId`. Missing ids are "no audio" (play → false).
   * `startDelayMs`: wall ms `play()` takes to resolve and start the clip (loading).
   */
  constructor(
    private readonly clips: Record<string, number>,
    private readonly startDelayMs = 0,
  ) {}

  private rate = 1;
  private clipId: string | null = null;
  private position = 0; // media ms at `since`
  private since = 0; // wall ms the position was last measured at
  private playing = false;
  private stalled = false;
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
    const left = Math.max(0, this.clips[this.clipId]! - this.position);
    this.endTimer = setTimeout(() => {
      this.advance();
      this.playing = false;
      this.position = this.clips[this.clipId!]!;
      this.ended?.();
    }, left / this.rate);
  }

  async play(audioId: string): Promise<boolean> {
    if (this.endTimer) clearTimeout(this.endTimer);
    if (!(audioId in this.clips)) {
      this.clipId = null;
      this.playing = false;
      return false;
    }
    if (this.startDelayMs > 0) {
      this.clipId = null;
      this.playing = false;
      await new Promise((resolve) => setTimeout(resolve, this.startDelayMs));
    }
    this.plays.push(audioId);
    this.clipId = audioId;
    this.position = 0;
    this.since = Date.now();
    this.playing = true;
    this.stalled = false;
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
    this.clipId = null;
    this.playing = false;
    this.position = 0;
  }

  /** Freeze (true) or release (false) the media clock of the playing clip. */
  stall(stalled: boolean): void {
    this.advance();
    this.stalled = stalled;
    this.armEnd();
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

  /** The id of the clip loaded now (playing, paused or ended), or null. */
  currentClip(): string | null {
    return this.clipId;
  }

  getDuration(): number {
    return this.clipId === null ? 0 : this.clips[this.clipId]!;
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
