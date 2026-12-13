/**
 * Lesson 2-5 (17 Nov 2026, item 214 scene 33): a line that asks the learner to try before
 * reading the solution («اكتب المعادلة … قبل قراءة الحل», «قبل ما تتابعون الحل»). On a
 * solution slide it puts the try beside its answer.
 *
 * GTP DG1-WP3 T4 (D-09, 4 Dec 2026): the g5.v13 MATH one-slide check prompt's own cue
 * («وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل», `narration-script.ts`) matched no
 * branch: «نشوف» was missing from the «قبل ما …» verbs, and one verb may now stand between
 * the try verb and «بنفسك» («جرّب تحل بنفسك»). Runtime check only; no prompt changes.
 */
const TRY_PROMPT =
  /قبل\s+(?:ما\s+)?(?:قراءة|كشف|إظهار|عرض|نكشف|نعرض|نشوف|تشوف\S*|تتابع\S*|تقرأ\S*|تكمل\S*)\s+(?:ال)?حل|(?:جرّب|جرب|حاول)(?:وا)?\s+(?:\S+\s+)?(?:بنفسك|بأنفسكم)/u;

export function asksForTry(text: unknown): boolean {
  return typeof text === 'string' && TRY_PROMPT.test(text.replace(/<[^>]*>/g, ' '));
}
