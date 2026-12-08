/**
 * The standalone state of a lecture board in the expandable format: whether the narration
 * of the board's steps is complete without the board.
 *
 * The state is decided by code, from the stored actions alone. No model is called, the
 * Writer instruction is never an input, and the Academic Checker is not involved.
 *
 * - `dependent`: the narration spoken while the board is taught holds a phrase that points
 *   at the board ({@link BOARD_POINTING_PHRASES}).
 * - `complete`: no such phrase; the board holds text drawings only; every text is found
 *   whole, after the comparison normalisation (`normalizeGuideText`), in the narration of
 *   its own step; and the board holds no `wb_transform`, no `wb_delete` and no `wb_refer`.
 *   A text-only board can still change after it is written: a transform replaces a text
 *   with one the narration may never say, a delete removes something the explanation may
 *   still rely on, and a reference sends the viewer back to an earlier drawing. Code cannot
 *   show that the explanation is complete in any of these cases.
 * - `unknown`: everything else. It is handled exactly like `dependent`.
 *
 * A board with a formula, a table, a line, a marker or a connector is therefore always
 * `unknown`. A match counts only in the narration of the text's own step: a word spoken in
 * another sentence of the slide is not evidence.
 *
 * The state is an input to the Submit and Approve warning and to nothing else.
 */
import { isLectureStepEntry, lectureStepRun, type BoardOperation } from '@openmaic/dsl';

import { normalizeGuideText } from '@/lib/server/teaching-package/guide-answer-compare';
import { plainText } from '@/lib/server/teaching-package/visual-validation/types';

export type BoardStandaloneState = 'complete' | 'dependent' | 'unknown';

/** Why a board is not `complete`. Codes only, never narration or board text. */
export const BOARD_STANDALONE_CODES = {
  /** The narration points at the board. */
  pointingPhrase: 'WB_STANDALONE_POINTING_PHRASE',
  /** The board holds a drawing that is not a text. */
  notTextOnly: 'WB_STANDALONE_NOT_TEXT_ONLY',
  /** The board holds a transform, a delete or a reference. */
  boardChanges: 'WB_STANDALONE_BOARD_CHANGES',
  /** A text is not spoken whole in the narration of its own step. */
  textNotSpoken: 'WB_STANDALONE_TEXT_NOT_SPOKEN',
  /** The board could not be validated, so nothing supports a claim. */
  unchecked: 'WB_STANDALONE_UNCHECKED',
} as const;

/**
 * The phrases that point at the board. The Writer instruction forbids "the board",
 * "look here" and "as I write"; these are those phrases with their Arabic forms. Kept as
 * data: a phrase is matched as written here, after the same normalisation as the narration.
 */
export const BOARD_POINTING_PHRASES: readonly string[] = [
  'the board',
  'look here',
  'as I write',
  'السبورة',
  'للسبورة',
  'اللوح',
  'للوح',
  'انظر هنا',
  'انظروا هنا',
  'انظري هنا',
  'كما أكتب',
  'وأنا أكتب',
  'بينما أكتب',
];

const NORMALISED_PHRASES: readonly string[] = BOARD_POINTING_PHRASES.map((phrase) =>
  normalizeGuideText(phrase),
);

const typeOf = (action: unknown): string => {
  const type = (action as { type?: unknown } | null | undefined)?.type;
  return typeof type === 'string' ? type : '';
};

const spokenOf = (action: unknown): string => {
  const text = (action as { text?: unknown } | null | undefined)?.text;
  return typeof text === 'string' ? normalizeGuideText(text) : '';
};

/** Whether `needle` stands whole in `text`: between word boundaries, both normalised. */
const holdsWhole = (text: string, needle: string): boolean =>
  needle !== '' && ` ${text} `.includes(` ${needle} `);

/** The standalone state of one scene's board, with the codes that say why. */
export function boardStandaloneOf(actions: readonly unknown[]): {
  state: BoardStandaloneState;
  codes: string[];
} {
  const board = actions.flatMap((action, index) =>
    typeOf(action).startsWith('wb_') ? [index] : [],
  );
  if (board.length === 0) return { state: 'unknown', codes: [BOARD_STANDALONE_CODES.notTextOnly] };
  const first = board[0]!;
  const last = board[board.length - 1]!;

  // Every sentence spoken while the board is taught: from the first board action to the
  // last one, and the sentence a last step is drawn for when no control ends the board.
  const lastIsEntry = isLectureStepEntry(actions[last] as BoardOperation);
  const pointing = actions.some((action, index) => {
    if (typeOf(action) !== 'speech' || index < first) return false;
    if (index > last && !(lastIsEntry && index === last + 1)) return false;
    const spoken = spokenOf(action);
    return NORMALISED_PHRASES.some((phrase) => phrase !== '' && spoken.includes(phrase));
  });
  if (pointing) return { state: 'dependent', codes: [BOARD_STANDALONE_CODES.pointingPhrase] };

  const codes: string[] = [];
  const types = board.map((index) => typeOf(actions[index]));
  if (types.some((type) => type.startsWith('wb_draw_') && type !== 'wb_draw_text')) {
    codes.push(BOARD_STANDALONE_CODES.notTextOnly);
  }
  if (
    types.some((type) => type === 'wb_transform' || type === 'wb_delete' || type === 'wb_refer')
  ) {
    codes.push(BOARD_STANDALONE_CODES.boardChanges);
  }

  // Each text against the narration of its own step: the sentence its run is drawn for.
  const spokenTexts = new Set<number>();
  actions.forEach((action, index) => {
    if (typeOf(action) !== 'speech') return;
    const run = lectureStepRun(actions as readonly BoardOperation[], index);
    const narration = spokenOf(action);
    for (let at = run.start; at < run.end; at += 1) {
      const entry = actions[at] as { type?: unknown; content?: unknown };
      if (entry.type !== 'wb_draw_text') continue;
      if (holdsWhole(narration, normalizeGuideText(plainText(entry.content)))) spokenTexts.add(at);
    }
  });
  const texts = board.filter((index) => typeOf(actions[index]) === 'wb_draw_text');
  // A board with no text at all shows nothing the narration could be compared with.
  if (texts.length === 0 && !codes.includes(BOARD_STANDALONE_CODES.notTextOnly)) {
    codes.push(BOARD_STANDALONE_CODES.notTextOnly);
  }
  if (texts.some((index) => !spokenTexts.has(index))) {
    codes.push(BOARD_STANDALONE_CODES.textNotSpoken);
  }
  return codes.length === 0 ? { state: 'complete', codes: [] } : { state: 'unknown', codes };
}
