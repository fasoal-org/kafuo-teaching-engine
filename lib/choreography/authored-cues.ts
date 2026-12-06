/**
 * GTP fix-plan V1.1 E3 (WB12 phrase timing, plan §5 E3; g5.v16 only through
 * `screenDevelopmentVisualActions`): segment-first, capped anchors.
 *
 * A visual action (spotlight, laser, annotate, reveal) plays where it stands in the list,
 * at a segment boundary: that is the default and needs nothing. Only where a cue must fall
 * inside a sentence does the model write `"anchor": { "text": "<words>" }`, the words copied
 * from the sentence right after the action. This step, run before TTS:
 *
 * 1. resolves each such anchor to the first speech after its action (`textOffset` = where
 *    the quoted words start there), only when nothing but visual actions stands between
 *    them (E-review minor: the move must not cross a board step, an activity or a pause);
 * 2. keeps at most {@link MAX_CUE_SPLITS_PER_SCENE} anchors per scene, in list order;
 * 3. splits those speeches at the cues (`splitSpeechAtCues`): each part becomes its own
 *    clip, so the effect starts at a real clip boundary, not a proportional offset;
 * 4. drops every anchor that was not placed. A scene leaving this step never carries an
 *    `anchor`; an unplaced action stays right before its sentence (segment level).
 *
 * A speech that already has audio is never split (its clip would no longer match), so
 * existing lessons are not re-voiced. The step is the identity (the SAME list) for a scene
 * without anchors, and so idempotent. Pure (`@openmaic/dsl` types and the pure splitter).
 */
import type { Action } from '@openmaic/dsl';
import { splitSpeechAtCues, type SplitAtCueSkip } from './split-at-cue';

/** At most this many anchors (so at most this many extra clips) per scene. */
export const MAX_CUE_SPLITS_PER_SCENE = 2;

const ANCHORABLE_TYPES: ReadonlySet<string> = new Set(['spotlight', 'laser', 'annotate', 'reveal']);

export type AuthoredCueDropReason =
  | 'malformed'
  | 'no_following_speech'
  /** A non-visual action (board step, activity, pause…) stands between it and its speech. */
  | 'not_next_to_speech'
  | 'cue_text_not_found'
  | 'over_cap'
  | 'cut_refused'
  | SplitAtCueSkip['reason'];

export interface AuthoredCueResult {
  actions: Action[];
  /** Anchors placed at a clip boundary. */
  split: number;
  dropped: Array<{ actionId: string; reason: AuthoredCueDropReason }>;
}

export interface AuthoredCueOptions {
  maxCuts?: number;
  /**
   * A cut the caller forbids at `offset` of `text` (e.g. a speech that reads a verse).
   * `previous`: the text of the speech action just before that speech, or `null`.
   */
  refuseCut?: (text: string, offset: number, previous: string | null) => boolean;
}

function withoutAnchor(action: Action): Action {
  const { anchor: _anchor, ...rest } = action as Action & { anchor?: unknown };
  return rest as Action;
}

/** The authored words of an anchor (`{ text }`, optional 1-based `occurrence`). */
function authoredCueOf(anchor: unknown): { text: string; occurrence: number } | null {
  if (typeof anchor !== 'object' || anchor === null || Array.isArray(anchor)) return null;
  const record = anchor as { text?: unknown; occurrence?: unknown };
  if (typeof record.text !== 'string' || record.text.trim() === '') return null;
  const occurrence =
    typeof record.occurrence === 'number' && Number.isInteger(record.occurrence)
      ? record.occurrence
      : 1;
  return occurrence >= 1 ? { text: record.text.trim(), occurrence } : null;
}

function offsetOf(text: string, words: string, occurrence: number): number {
  let from = 0;
  for (let seen = 1; ; seen += 1) {
    const at = text.indexOf(words, from);
    if (at < 0 || seen === occurrence) return at;
    from = at + 1;
  }
}

/** Place the authored cues of one scene's action list (see the module comment). */
export function placeAuthoredCues(
  actions: readonly Action[],
  options: AuthoredCueOptions = {},
): AuthoredCueResult {
  if (!actions.some((action) => 'anchor' in action)) {
    return { actions: actions as Action[], split: 0, dropped: [] };
  }
  const maxCuts = options.maxCuts ?? MAX_CUE_SPLITS_PER_SCENE;
  const dropped: AuthoredCueResult['dropped'] = [];
  const drop = (action: Action, reason: AuthoredCueDropReason): Action => {
    dropped.push({ actionId: action.id, reason });
    return withoutAnchor(action);
  };

  let placed = 0;
  const resolved = actions.map((action, index): Action => {
    if (!('anchor' in action)) return action;
    if (!ANCHORABLE_TYPES.has(action.type)) return drop(action, 'malformed');
    const cue = authoredCueOf((action as { anchor?: unknown }).anchor);
    if (!cue) return drop(action, 'malformed');
    const speechIndex = actions.findIndex(
      (candidate, at) => at > index && candidate.type === 'speech',
    );
    const speech = speechIndex >= 0 ? actions[speechIndex] : undefined;
    if (!speech || speech.type !== 'speech') return drop(action, 'no_following_speech');
    // Placing moves the action past what stands before its speech: only visual actions may.
    if (
      actions.slice(index + 1, speechIndex).some((between) => !ANCHORABLE_TYPES.has(between.type))
    )
      return drop(action, 'not_next_to_speech');
    const previous = actions
      .slice(0, speechIndex)
      .reverse()
      .find((candidate) => candidate.type === 'speech');
    const offset = offsetOf(speech.text, cue.text, cue.occurrence);
    if (offset < 0) return drop(action, 'cue_text_not_found');
    // At the very start, the action already stands at its segment boundary.
    if (offset === 0) return drop(action, 'offset_at_edge');
    if (speech.audioId) return drop(action, 'speech_has_audio');
    if (placed >= maxCuts) return drop(action, 'over_cap');
    const previousText =
      previous?.type === 'speech' && typeof previous.text === 'string' ? previous.text : null;
    if (options.refuseCut?.(speech.text, offset, previousText)) return drop(action, 'cut_refused');
    placed += 1;
    return { ...action, anchor: { speechActionId: speech.id, textOffset: offset } } as Action;
  });

  const out = splitSpeechAtCues(resolved);
  for (const skip of out.skipped) dropped.push({ actionId: skip.actionId, reason: skip.reason });
  return {
    actions: out.actions.map((action) => ('anchor' in action ? withoutAnchor(action) : action)),
    split: out.movedCues,
    dropped,
  };
}
