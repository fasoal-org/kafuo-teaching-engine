/**
 * Effect lifetime — how long a fire-and-forget effect (spotlight / laser) stays
 * on screen (DG1-WP2, FR-DG1-03). The single rule the live engine and the video
 * exporter both read, so they cannot disagree.
 *
 * Existing packages carry no reference metadata; their pattern is effect → the
 * speech it introduces. So an effect lives until the **end of the speech segment
 * that follows it** (a segment-level proxy for its reference), or until:
 * - the next effect of the **same kind** replaces it (a spotlight and a laser
 *   keep independent lifetimes, as they coexist on screen today);
 * - the scene ends (the engine clears every effect at a scene boundary);
 * - for a laser, {@link LASER_MAX_MS} of media time (a pointer is brief by purpose).
 *
 * When no speech follows before a discussion, a video, the next same-kind effect
 * or the scene end, the effect gets a fixed media-time cap instead:
 * {@link EFFECT_FALLBACK_MS} for a spotlight (today's value), {@link LASER_MAX_MS}
 * for a laser. Caps are media time: at playback speed `s` they last `cap / s`.
 *
 * Pure (imports only `@openmaic/dsl` types and the timing spec).
 */
import type { Action } from '@openmaic/dsl';
import { EFFECT_AUTO_CLEAR_MS } from './timing';

/** Media-time cap (ms) on a laser pointer, with or without a following speech. */
export const LASER_MAX_MS = 2500;

/** Media-time lifetime (ms) of a spotlight that has no following speech. */
export const EFFECT_FALLBACK_MS = EFFECT_AUTO_CLEAR_MS;

export type EffectKind = 'spotlight' | 'laser';

export interface EffectLifetime {
  /**
   * Index (in the same scene's action list) of the speech whose end clears the
   * effect, or `null` when no speech follows before a stop.
   */
  holdSpeechIndex: number | null;
  /** Media-time cap (ms) from the moment the effect fires, or `null` for none. */
  capMs: number | null;
}

export function isEffectKind(type: string): type is EffectKind {
  return type === 'spotlight' || type === 'laser';
}

/** Actions that end the search for a following speech (the canvas moves on). */
function stopsHoldSearch(type: string): boolean {
  // GTP DG5-WP4: an in-slide activity hands the canvas to the learner, like a discussion.
  // (An authored `pause` does not stop the search: the effect stays through the interval.)
  return type === 'discussion' || type === 'play_video' || type === 'activity';
}

/**
 * GTP V1.1 E-review M1: a wait whose length a seek cannot know (the learner's or a
 * video's time): a hold-search stop, or an authored pause the learner ends.
 */
function isUnboundedWait(action: Action): boolean {
  if (stopsHoldSearch(action.type)) return true;
  return action.type === 'pause' && (action as { resume?: unknown }).resume !== 'auto';
}

/** The following speech of the effect at `effectIndex`, or `null`. */
function followingSpeechIndex(
  actions: readonly Action[],
  effectIndex: number,
  kind: EffectKind,
): number | null {
  for (let i = effectIndex + 1; i < actions.length; i++) {
    const type = actions[i].type;
    if (type === 'speech') return i;
    if (type === kind || stopsHoldSearch(type)) return null;
  }
  return null;
}

/**
 * The lifetime of the effect at `actions[effectIndex]`. `actions` is that
 * effect's own scene. Returns `null` when the index is not an effect.
 */
export function planEffectLifetime(
  actions: readonly Action[],
  effectIndex: number,
): EffectLifetime | null {
  const type = actions[effectIndex]?.type;
  if (!type || !isEffectKind(type)) return null;
  const holdSpeechIndex = followingSpeechIndex(actions, effectIndex, type);
  if (type === 'laser') return { holdSpeechIndex, capMs: LASER_MAX_MS };
  return { holdSpeechIndex, capMs: holdSpeechIndex === null ? EFFECT_FALLBACK_MS : null };
}

/**
 * The effects visible when playback starts at `targetIndex` of a scene (a seek):
 * per kind, the latest effect before the target whose following speech is at or
 * after the target (it has not finished yet). Without `mediaDurationOf`, cap-only
 * effects are not restored (their remaining time depends on history a seek does not
 * have) and a restored cap is the full cap, as before.
 *
 * GTP V1.1 E2 (WB03/WB04): with `mediaDurationOf` (the media ms an action holds the
 * cursor: a speech's clip, a pause's interval; 0 for the rest), the media time from the
 * effect to the target is known. A cap-only effect still inside its cap is restored, and
 * every restored cap carries only what is left of it (`capMs`), never a fresh full cap.
 *
 * GTP V1.1 E-review M1: a capped effect never outlives an unbounded wait between it and the
 * target — a discussion, a video, an in-slide activity or a learner pause (learner or media
 * time a seek cannot know). Linear play has cleared such an effect by the time it reaches
 * the target, so a seek past the wait does not restore it. `mediaDurationOf` also gets the
 * action's index, so a wait that depends on the prefix (a board clear) can be resolved.
 */
export function effectsAliveAt(
  actions: readonly Action[],
  targetIndex: number,
  mediaDurationOf?: (action: Action, index: number) => number,
): { index: number; lifetime: EffectLifetime }[] {
  const alive: { index: number; lifetime: EffectLifetime }[] = [];
  const seen = new Set<EffectKind>();
  for (let i = Math.min(targetIndex, actions.length) - 1; i >= 0; i--) {
    const type = actions[i].type;
    if (!isEffectKind(type) || seen.has(type)) continue;
    seen.add(type);
    const lifetime = planEffectLifetime(actions, i);
    if (!lifetime) continue;
    const held = lifetime.holdSpeechIndex !== null && lifetime.holdSpeechIndex >= targetIndex;
    if (!mediaDurationOf) {
      if (held) alive.push({ index: i, lifetime });
      continue;
    }
    // A hold that already ended (its speech is before the target) ended the effect too.
    if (!held && lifetime.holdSpeechIndex !== null) continue;
    if (lifetime.capMs === null) {
      if (held) alive.push({ index: i, lifetime });
      continue;
    }
    let elapsed = 0;
    for (let j = i + 1; j < targetIndex && j < actions.length; j++) {
      if (isUnboundedWait(actions[j])) {
        elapsed = Number.POSITIVE_INFINITY;
        break;
      }
      const ms = mediaDurationOf(actions[j], j);
      if (Number.isFinite(ms) && ms > 0) elapsed += ms;
    }
    const capMs = lifetime.capMs - elapsed;
    if (capMs > 0) alive.push({ index: i, lifetime: { ...lifetime, capMs } });
  }
  return alive.reverse();
}
