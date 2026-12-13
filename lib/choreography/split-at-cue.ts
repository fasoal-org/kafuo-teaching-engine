/**
 * GTP DG4-WP6 T3 (MP §6, rung 2 "split at cue"): a generation option that turns a
 * phrase-level cue into a segment-level one. Each speech action with anchored visual
 * actions is split at word boundaries near the anchors, and each anchored action moves
 * to just before the part where its phrase starts, with its `anchor` removed. Playback
 * then needs nothing new: today's engine fires a cue at a segment boundary exactly.
 *
 * Code only, intentionally dormant. It is selectable only on a development Teaching Model
 * version (`splitAtCueSelectable`: g5.v16) and is wired into no generation path: lead
 * decision Q7 (run log R-310) keeps speech anchors out of the prompt (anchor ids are minted
 * after generation), so split at cue in generation is not built. GT-10 pins that no path
 * calls it (`tests/choreography/dg4-speech-timing.test.ts`). It would run before TTS:
 * a speech that already has audio is never split (its audio would no longer match).
 *
 * Rules (deterministic, no model call):
 * - A boundary is one whitespace character with non-space text on both sides, outside
 *   `$…$` / `$$…$$` / `\(…\)` / `\[…\]` math and not between two digits ("1 000").
 * - An anchor snaps to the nearest boundary (the earlier one on a tie). No boundary →
 *   the anchor is left as it is (reported).
 * - The whitespace stays at the end of the earlier part, so the parts joined give back
 *   the original text exactly: no character is lost or added.
 * - The first part keeps the speech's id; part k (k ≥ 1) is `<id>__cue<k>`. Other speech
 *   fields (voice, speed) are copied; nothing else in the list moves.
 *
 * Pure (imports only `@openmaic/dsl` types).
 */
import type { Action, SpeechAction } from '@openmaic/dsl';

export interface SplitAtCueSkip {
  actionId: string;
  reason: 'speech_not_found' | 'speech_has_audio' | 'no_word_boundary' | 'offset_at_edge';
}

export interface SplitAtCueResult {
  actions: Action[];
  /** Speech actions split (each counts once, whatever its number of parts). */
  splitSpeeches: number;
  /** Anchored actions moved to a part boundary. */
  movedCues: number;
  skipped: SplitAtCueSkip[];
}

type Anchored = Action & { anchor: { speechActionId: string; textOffset: number } };

function anchorOf(action: Action): { speechActionId: string; textOffset: number } | null {
  const anchor = (action as { anchor?: unknown }).anchor as
    | { speechActionId?: unknown; textOffset?: unknown }
    | undefined;
  if (!anchor || typeof anchor.speechActionId !== 'string') return null;
  if (typeof anchor.textOffset !== 'number' || !Number.isInteger(anchor.textOffset)) return null;
  return { speechActionId: anchor.speechActionId, textOffset: anchor.textOffset };
}

const MATH_SPANS = /\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g;

/** Indices of the whitespace characters a speech may be split at. */
export function wordBoundariesOf(text: string): number[] {
  const masked = new Array<boolean>(text.length).fill(false);
  for (const match of text.matchAll(MATH_SPANS)) {
    for (let i = match.index!; i < match.index! + match[0].length; i++) masked[i] = true;
  }
  const out: number[] = [];
  for (let i = 1; i < text.length - 1; i++) {
    if (masked[i] || !/\s/.test(text[i]!)) continue;
    // Non-space text on both sides (the first character of a run of spaces).
    if (/\s/.test(text[i - 1]!)) continue;
    let after = i + 1;
    while (after < text.length && /\s/.test(text[after]!)) after++;
    if (after >= text.length) continue;
    if (/[0-9٠-٩۰-۹]/.test(text[i - 1]!)) {
      if (/[0-9٠-٩۰-۹]/.test(text[after]!)) continue;
    }
    out.push(i);
  }
  return out;
}

function nearestBoundary(boundaries: readonly number[], offset: number): number | null {
  let best: number | null = null;
  for (const boundary of boundaries) {
    if (best === null || Math.abs(boundary - offset) < Math.abs(best - offset)) best = boundary;
  }
  return best;
}

/** Split anchored speech actions at their cues (see the module comment). */
export function splitSpeechAtCues(actions: readonly Action[]): SplitAtCueResult {
  const skipped: SplitAtCueSkip[] = [];
  const speechById = new Map<string, SpeechAction>();
  for (const action of actions) if (action.type === 'speech') speechById.set(action.id, action);

  // speech id → cue boundary → the anchored actions that move there (in list order).
  const plan = new Map<string, Map<number, Anchored[]>>();
  const moved = new Set<Action>();
  for (const action of actions) {
    const anchor = anchorOf(action);
    if (!anchor || action.type === 'speech') continue;
    const speech = speechById.get(anchor.speechActionId);
    if (!speech) {
      skipped.push({ actionId: action.id, reason: 'speech_not_found' });
      continue;
    }
    if (speech.audioId) {
      skipped.push({ actionId: action.id, reason: 'speech_has_audio' });
      continue;
    }
    if (anchor.textOffset <= 0 || anchor.textOffset >= speech.text.length) {
      skipped.push({ actionId: action.id, reason: 'offset_at_edge' });
      continue;
    }
    const boundary = nearestBoundary(wordBoundariesOf(speech.text), anchor.textOffset);
    if (boundary === null) {
      skipped.push({ actionId: action.id, reason: 'no_word_boundary' });
      continue;
    }
    const bySpeech = plan.get(speech.id) ?? new Map<number, Anchored[]>();
    plan.set(speech.id, bySpeech);
    bySpeech.set(boundary, [...(bySpeech.get(boundary) ?? []), action as Anchored]);
    moved.add(action);
  }
  if (moved.size === 0) {
    return { actions: [...actions], splitSpeeches: 0, movedCues: 0, skipped };
  }

  const out: Action[] = [];
  for (const action of actions) {
    if (moved.has(action)) continue;
    const cues = action.type === 'speech' ? plan.get(action.id) : undefined;
    if (!cues) {
      out.push(action);
      continue;
    }
    const speech = action as SpeechAction;
    const boundaries = [...cues.keys()].sort((a, b) => a - b);
    let start = 0;
    boundaries.forEach((boundary, index) => {
      out.push({
        ...speech,
        id: index === 0 ? speech.id : `${speech.id}__cue${index}`,
        text: speech.text.slice(start, boundary + 1),
      });
      for (const cue of cues.get(boundary)!) {
        const { anchor: _anchor, ...rest } = cue;
        out.push(rest as Action);
      }
      start = boundary + 1;
    });
    out.push({
      ...speech,
      id: `${speech.id}__cue${boundaries.length}`,
      text: speech.text.slice(start),
    });
  }
  return { actions: out, splitSpeeches: plan.size, movedCues: moved.size, skipped };
}
