/**
 * Mathematics Planner V3 only: how the engine's own readers are asked about a page that prints
 * values in brackets.
 *
 * The shared line reader takes «(4)» at the end of a line for the label of question 4, whatever
 * it is joined to. A page with «2) f(4)» was counted with questions it does not print, and the
 * learner's attempt asked «f». Every earlier lesson was made with that reader, so it stays as it
 * is: a V3 lesson hands it texts whose values wear private signs (`withValuesGuarded`), and
 * gives the printed ones back to whatever was made of them.
 */
import { bookUnitFactsOf } from '@/lib/server/teaching-package/book-coverage';
import {
  guideItemQuestionText,
  type ResolvedGuideItem,
} from '@/lib/server/teaching-package/guide-answers';
import type { GuideWrittenAttempt } from '@/lib/server/teaching-package/guide-written-attempts';
import type { BookUnitFacts } from '@/lib/server/teaching-package/hidden-step-types';
import { restored, withValuesGuarded } from '@/lib/server/teaching-package/math-planner-items';
import type { SceneOutline } from '@/lib/types/generation';

/** The texts of a lesson's units, ready for a reader of labels. */
export const textsWithValuesGuarded = (texts: ReadonlyMap<string, string>): Map<string, string> =>
  new Map([...texts].map(([id, text]) => [id, withValuesGuarded(text)] as const));

/** What was made from such texts, with every string as the book prints it. */
export function restoredIn<T>(made: T): T {
  if (typeof made === 'string') return restored(made) as T;
  if (Array.isArray(made)) return made.map((entry) => restoredIn(entry)) as T;
  if (made === null || typeof made !== 'object') return made;
  return Object.fromEntries(
    Object.entries(made).map(([key, value]) => [key, restoredIn(value)]),
  ) as T;
}

/** The plan with the attempts the engine put into it. Every other outline stays the same object. */
export const withAttemptsRestored = (
  planned: readonly SceneOutline[],
  withAttempts: SceneOutline[],
): SceneOutline[] =>
  withAttempts === planned
    ? withAttempts
    : withAttempts.map((outline) => (planned.includes(outline) ? outline : restoredIn(outline)));

export const withWrittenRestored = (
  written: ReadonlyMap<string, GuideWrittenAttempt>,
): Map<string, GuideWrittenAttempt> =>
  new Map([...written].map(([id, attempt]) => [id, restoredIn(attempt)] as const));

/**
 * `bookUnitFactsOf` for a V3 lesson: the questions a page prints, and no value among them. The
 * steps hidden in an item («شوال (10)») are read from the printed text.
 */
export function plannerUnitFactsOf(
  ...[book, units, options]: Parameters<typeof bookUnitFactsOf>
): Record<string, BookUnitFacts> {
  const printed = bookUnitFactsOf(book, units, options);
  const read = bookUnitFactsOf(
    book,
    units.map(({ id, text }) => ({ id, text: withValuesGuarded(text) })),
    options,
  );
  return Object.fromEntries(
    Object.entries(read).map(([id, facts]) => [
      id,
      { ...facts, hiddenSteps: printed[id]!.hiddenSteps },
    ]),
  );
}

/** `guideItemQuestionText` for a V3 lesson: the item's own question, whole. */
export const plannerQuestionText = (
  text: string,
  item: Pick<ResolvedGuideItem, 'element' | 'number' | 'letter'>,
): string => restored(guideItemQuestionText(withValuesGuarded(text), item));
