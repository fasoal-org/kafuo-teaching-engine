/**
 * GTP DG4-WP6 T2 (FR-WB12, MP §6): where inside a speech segment an anchored cue falls,
 * as a media-time offset from the segment's start.
 *
 * MP §6 ladder: segment boundaries (exact, today) → split at cue (exact at phrase level,
 * `split-at-cue.ts`) → provider timestamps on a qualified route (DG4-WP6 T4, queued) →
 * **proportional text offset, flagged**. This module is the last rung: offset ∝ character
 * position over the measured duration. It drifts with rate, punctuation and SATTS
 * expansion (measured on 214 audio, DG4 evidence Part B), so its result always carries
 * `flagged: true`. Without a measured duration the cue stays at the segment start
 * (today's behaviour). A cue never lands past the segment's end.
 *
 * Pure (imports only `@openmaic/dsl` types). Intentionally dormant: engine timing of anchors
 * is not wired (run log R-230), and no generation path emits anchors (Q7); GT-10 pins that no
 * path calls it.
 */
import type { ActionAnchor, SpeechAction } from '@openmaic/dsl';

export interface AnchorTiming {
  /** Media ms from the start of the speech segment (divide by playback speed for wall ms). */
  offsetMs: number;
  method: 'segment-start' | 'proportional';
  /** True for the proportional rung: a fallback whose accuracy is not qualified. */
  flagged: boolean;
}

/** The measured duration a speech action carries (`audioProvenance.measuredDurationMs`). */
export function measuredDurationMsOf(speech: Pick<SpeechAction, 'audioProvenance'>): number | null {
  const value = speech.audioProvenance?.measuredDurationMs;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** The offset of an anchor inside its speech (see the module comment). */
export function anchorOffsetMs(
  speech: Pick<SpeechAction, 'text' | 'audioProvenance'>,
  textOffset: number,
): AnchorTiming {
  const duration = measuredDurationMsOf(speech);
  const length = speech.text.length;
  if (duration === null || length === 0 || !Number.isFinite(textOffset) || textOffset <= 0) {
    return { offsetMs: 0, method: 'segment-start', flagged: false };
  }
  const fraction = Math.min(textOffset, length) / length;
  // Strictly inside the segment: a cue at the very end would fire after the speech.
  const offsetMs = Math.min(Math.round(duration * fraction), Math.max(0, duration - 1));
  return { offsetMs, method: 'proportional', flagged: true };
}

/** Structural check of an anchor value. */
export function isWellFormedAnchor(value: unknown): value is ActionAnchor {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const anchor = value as Record<string, unknown>;
  return (
    typeof anchor.speechActionId === 'string' &&
    anchor.speechActionId !== '' &&
    Number.isInteger(anchor.textOffset) &&
    (anchor.textOffset as number) >= 0
  );
}
