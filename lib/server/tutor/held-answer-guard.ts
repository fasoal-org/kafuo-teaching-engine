/**
 * GTP DG5 T4 (R-286, D7): the reply guard of a held scene. A Help reply, a Help-card
 * reply or a Pi reply about a scene the learner has not attempted yet must not state the
 * guide's approved answer of that scene. Where the hold applies (a capable client, or a
 * Stage with new content: `helpSceneHold`), the held answers of the anchor scene reach the
 * reply's post-check server-side only; a reply that states one is replaced with a fixed
 * "try first" message. The model is never asked again (no paid call).
 *
 * Built on the leak guard's own tests: `leaksGuideAnswer` (numbers and text answers, a
 * given in the item's book text is not a leak), `announcesGuideAnswer` (a choice letter or
 * a truth value announced) and, D-7, `guideTruthValue` (a stated truth value).
 *
 * A legacy client on a Stage with no new content never gets a guard (the hold returns
 * early there), so its Help, Help card and Pi replies are exactly today's.
 *
 * Pure apart from the anchor registry (a WeakMap keyed by the server-side anchor object).
 * Never logs a reply, an answer or a book text.
 */
import {
  announcesGuideAnswer,
  guideTruthValue,
  leaksGuideAnswer,
} from '@/lib/server/teaching-package/guide-answer-compare';
import type { KafuoTeacherGuideAnswer } from '@/lib/types/teaching-package';

/** One approved answer of a held scene, with the book text that may already hold it. */
export interface HeldAnswer {
  answer: KafuoTeacherGuideAnswer;
  /** The unit's own text: a value it already shows is a given, not a leak. */
  bookText?: string;
}

export const HELD_ANSWER_REPLY_AR =
  'جرّب تحل السؤال بنفسك أولًا، وبعد ما تجاوب نراجع الحل مع بعض. تقدر تسألني عن فكرة أو خطوة تساعدك تبدأ.';
export const HELD_ANSWER_REPLY_EN =
  "Try the question yourself first; once you have answered, we'll go over the solution together. You can ask me about an idea or a step that helps you start.";

/** The fixed "try first" reply in the learner's language. */
export function heldAnswerReply(language: 'ar' | 'en'): string {
  return language === 'en' ? HELD_ANSWER_REPLY_EN : HELD_ANSWER_REPLY_AR;
}

/** The reply's non-question lines (a question never states a truth value). */
function statedLines(reply: string): string[] {
  return reply
    .split(/[\n.!؛;]+/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/[؟?]\s*$/u.test(line));
}

/**
 * True when `reply` states one of the held answers before the learner's try.
 * `bookTexts` (optional) adds texts every answer may already be given in (the slide).
 */
export function heldAnswerViolation(
  reply: string,
  answers: readonly HeldAnswer[],
  bookTexts: readonly string[] = [],
): boolean {
  if (!reply.trim() || answers.length === 0) return false;
  return answers.some(({ answer, bookText }) => {
    const given = [bookText ?? '', ...bookTexts].join('\n');
    if (answer.type === 'number' || answer.type === 'text') {
      return leaksGuideAnswer(answer, reply, given, { spoken: true });
    }
    if (announcesGuideAnswer(answer, reply)) return true;
    // D-7: a line stating the approved truth value («العبارة صحيحة», «نعم، صحيح»).
    return (
      answer.type === 'bool' &&
      statedLines(reply).some((line) => guideTruthValue(line) === answer.value)
    );
  });
}

/**
 * What the post-check of a held scene's reply runs: `true` when the reply must be replaced
 * with {@link heldAnswerReply}.
 */
export type HeldAnswerReplyGuard = (reply: string) => boolean;

/** A reply guard over a held scene's answers. A guard error fails closed (`true`). */
export function heldAnswerReplyGuard(
  answers: readonly HeldAnswer[],
  bookTexts: readonly string[] = [],
): HeldAnswerReplyGuard {
  return (reply) => {
    try {
      return heldAnswerViolation(reply, answers, bookTexts);
    } catch {
      return true;
    }
  };
}

/**
 * GTP fix-plan V1.1 A2 (owner ruling A2-Q): the guard of a held scene whose guard set is
 * EMPTY (no guide answer, no activity key, no closed calculation). Nothing can be compared, so
 * every reply is replaced with the answer-free one until the scene is released; never fail
 * open. Callers use it in place of {@link heldAnswerReplyGuard} when the answers are empty.
 */
export const answerFreeReplyGuard: HeldAnswerReplyGuard = () => true;

// ── anchor registry (server-side only; the anchor's shape is unchanged) ─────────────────

const HELD_ANSWERS = new WeakMap<object, readonly HeldAnswer[]>();

/**
 * Marks a server-side anchor (a resolved Help scene) as held, with its answers. A2: an empty
 * list marks a held scene whose guard set is empty (answer-free help).
 */
export function rememberHeldAnswers(anchor: object, answers: readonly HeldAnswer[]): void {
  HELD_ANSWERS.set(anchor, answers);
}

/** The held answers of an anchor, or `undefined` when it is not held (every legacy read). */
export function heldAnswersOf(
  anchor: object | null | undefined,
): readonly HeldAnswer[] | undefined {
  return anchor ? HELD_ANSWERS.get(anchor) : undefined;
}
