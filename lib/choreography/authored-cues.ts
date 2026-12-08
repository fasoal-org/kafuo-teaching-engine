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
import { splitSpeechAtCues, wordBoundariesOf, type SplitAtCueSkip } from './split-at-cue';

/** At most this many anchors (so at most this many extra clips) per scene. */
export const MAX_CUE_SPLITS_PER_SCENE = 2;

const OVERLAY_ANCHORABLE_TYPES: ReadonlySet<string> = new Set([
  'spotlight',
  'laser',
  'annotate',
  'reveal',
]);

/**
 * GTP V1.1 P6 (RN-55): lecture board step operations eligible for capped phrase-aligned
 * progressive drawing stages on `g5.v16`.
 */
export const BOARD_ANCHORABLE_TYPES: ReadonlySet<string> = new Set([
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_transform',
  'wb_delete',
]);

const ANCHORABLE_TYPES: ReadonlySet<string> = new Set([
  ...OVERLAY_ANCHORABLE_TYPES,
  ...BOARD_ANCHORABLE_TYPES,
]);

/**
 * The teaching-target reference. It is not anchorable and never carries an anchor of its
 * own: an anchor at a new boundary would split the speech into one more part, and so one
 * more clip. It is transparent to the placement of the other anchors, and it follows the
 * anchored board operation stored before it to that operation's cut (see
 * {@link placeAuthoredCues}), so stored order is kept and no speech part is added.
 */
const REFERENCE_TYPE = 'wb_refer';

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

function nearestBoundary(boundaries: readonly number[], offset: number): number | null {
  let best: number | null = null;
  for (const boundary of boundaries) {
    if (best === null || Math.abs(boundary - offset) < Math.abs(best - offset)) best = boundary;
  }
  return best;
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
  const boardMeta = new Map<number, { speechIndex: number; boundary: number }>();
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
    // Overlay cues may only cross other overlay cues; board cues may cross overlay cues
    // and later board cues ONLY when board drawing order is preserved (verified below).
    const isBoard = BOARD_ANCHORABLE_TYPES.has(action.type);
    const allowedBetween = isBoard ? ANCHORABLE_TYPES : OVERLAY_ANCHORABLE_TYPES;
    // A reference between the action and its speech does not count.
    if (
      actions
        .slice(index + 1, speechIndex)
        .some((between) => between.type !== REFERENCE_TYPE && !allowedBetween.has(between.type))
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
    const snapped = nearestBoundary(wordBoundariesOf(speech.text), offset);
    if (snapped === null) return drop(action, 'no_word_boundary');
    if (placed >= maxCuts) return drop(action, 'over_cap');
    const previousText =
      previous?.type === 'speech' && typeof previous.text === 'string' ? previous.text : null;
    if (options.refuseCut?.(speech.text, offset, previousText)) return drop(action, 'cut_refused');
    placed += 1;
    if (isBoard) boardMeta.set(index, { speechIndex, boundary: snapped });
    return { ...action, anchor: { speechActionId: speech.id, textOffset: offset } } as Action;
  });

  // GTP V1.1 P6 (RN-55): never reorder an anchored board drawing past a later board
  // operation before the same speech that remains at an earlier boundary (unanchored = 0,
  // dropped/over_cap = 0, or snapped to an earlier boundary).
  for (let index = resolved.length - 1; index >= 0; index--) {
    const meta = boardMeta.get(index);
    if (!meta) continue;
    let invertsOrder = false;
    for (let later = index + 1; later < meta.speechIndex; later++) {
      if (!BOARD_ANCHORABLE_TYPES.has(actions[later]!.type)) continue;
      const laterBoundary = boardMeta.get(later)?.boundary ?? 0;
      if (meta.boundary > laterBoundary) {
        invertsOrder = true;
        break;
      }
    }
    if (invertsOrder) {
      boardMeta.delete(index);
      resolved[index] = drop(actions[index]!, 'not_next_to_speech');
    }
  }

  // A reference takes the resolved cut of the nearest anchorable board operation stored
  // before it when that operation's anchor was placed; otherwise it stays at the start of
  // the sentence. Other references and slide cues in between are skipped, since a board
  // cue may cross both; anything else (a speech first of all) ends the search. The splitter
  // moves the actions of one boundary in list order, so the reference lands right after
  // that operation. This runs after the order rule above, which may still take a placed
  // anchor away.
  const following = new Set<Action>();
  resolved.forEach((action, index) => {
    if (action.type !== REFERENCE_TYPE) return;
    let lead = index - 1;
    while (
      lead >= 0 &&
      (actions[lead]!.type === REFERENCE_TYPE || OVERLAY_ANCHORABLE_TYPES.has(actions[lead]!.type))
    )
      lead -= 1;
    if (!boardMeta.has(lead)) return;
    const follower = {
      ...action,
      anchor: (resolved[lead] as { anchor?: unknown }).anchor,
    } as Action;
    resolved[index] = follower;
    following.add(follower);
  });

  const out = splitSpeechAtCues(resolved);
  // A reference is not an authored cue: it is neither counted as placed nor reported.
  const referenceIds = new Set([...following].map((action) => action.id));
  let unmovedReferences = 0;
  for (const skip of out.skipped) {
    if (referenceIds.has(skip.actionId)) unmovedReferences += 1;
    else dropped.push({ actionId: skip.actionId, reason: skip.reason });
  }
  return {
    actions: out.actions.map((action) => ('anchor' in action ? withoutAnchor(action) : action)),
    split: out.movedCues - (following.size - unmovedReferences),
    dropped,
  };
}
