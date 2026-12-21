/**
 * GTP DG2 C-DEC05 (owner d-8: DEC-05 rows D-1…D-F approved as written, D-N not needed;
 * prep doc §3 and conflicts C3 / C8e): the eligible fictional framing and external
 * real-world context of the development Teaching Model (g5.v16), as one narration block
 * per slide role. Rendered only on g5.v16 (`v16ContextBoundaries`); every pinned version
 * keeps today's book-bound narration.
 *
 * Fixed for every row: definition-first and exact definitions; the book's examples,
 * numbers and figures never changed or replaced; no fabricated fact, name, date,
 * statistic or quantity; answer protection; the Quran and hadith rules; Mathematics R1–R11.
 */

const FIXED =
  "Fixed on every slide: definitions come first and stay exact; the book's examples, numbers and figures are never changed or replaced; never fabricate a fact, name, date, statistic or quantity; never hint at an answer before the learner's attempt; nothing playful or imagined ever sits beside a Quran verse or a hadith.";

/** D-7 (history of science), D-8 (ARABIC), D-9 (other subjects), D-F (humor). */
const EVERY_ROLE = [
  'History of science: never an invented dialogue with a real scientist, and no name, date or «scientists found that…» claim beyond what a printed sidebar of the book states.',
  "In an Arabic-language lesson, a labelled situation may frame only the book's own example sentences; never write new example sentences for the grammar point. In a lesson of another subject with no subject Teaching Skill (English, social studies), a labelled framing may use only the book's content, and no real-world context the book does not print.",
  'Humor that is imagined (a playful scenario, a comic exaggeration, a personified object) follows the same limits as this slide role, is said as playful, never changes the meaning, and is left out wherever it would distract.',
] as const;

/** D-1…D-6 by slide role (the narration's own `contentRole`). */
const BY_ROLE: Readonly<Record<string, string>> = {
  orientation:
    "On the opener: never an invented story. On the opener a Skill's «hook» is the book's own hook question or situation. Only when the lesson has no hook of the book's own, one imagined question said as imagined («تخيّلوا…»), at most one sentence and with no numbers, is allowed. One sentence on a widely known, qualitative everyday use of the lesson's idea (no figures, names or dates) is allowed after the book's hook, never answering it.",
  explanation:
    "On a concept's first slide, only after the definition (and the book's figure or example): one analogy or personification said as an analogy, with the point where it stops being true, and one qualitative real-world use of the idea, scientifically valid and consistent with the book, never with invented data. On a concept's later slides and at transitions: a labelled hypothetical («لو…») or a callback to an earlier labelled scenario, one or two sentences, and at most one sentence of real use.",
  worked_example:
    "On a worked example: an imagined frame only around the book's own example, unchanged; no new characters that change the givens, and no context beyond the book's own.",
  practice:
    "On a practice slide: nothing imagined or real-world before the learner's attempt; after the solution is released, at most one sentence of callback to an existing thread or of one qualitative real use.",
  check_understanding:
    "On a check slide: nothing imagined or real-world before the learner's attempt; after the solution is released, at most one sentence of callback to an existing thread or of one qualitative real use.",
  summary:
    'On the closing summary: a callback that resolves an earlier labelled thread, and one sentence linking the whole lesson to a real use; no new story and no new content.',
};

/** The g5.v16 context-boundaries narration text for a slide role. */
export function contextBoundariesFor(contentRole: string | null | undefined): string {
  const role = BY_ROLE[contentRole ?? ''];
  return [
    '**Imagined framing and real-world context (this lesson):**',
    ...(role ? [role] : []),
    ...EVERY_ROLE,
    FIXED,
  ].join(' ');
}

// The episode Writer places this after the stable Skill text.
export function episodeContextBoundaries(
  role: string | undefined,
  math: boolean,
  legacy = false,
  // Natural humor has its own guidance, separate from academic illustrations.
  separateHumor = false,
): string {
  const [history, otherSubjects, humor] = EVERY_ROLE;
  const context =
    role === 'practice' || role === 'check_understanding'
      ? 'After the solution allow at most one sentence recalling an existing thread or one qualitative real use.'
      : BY_ROLE[role ?? ''];
  const rules = legacy
    ? [BY_ROLE[role ?? ''], history, math ? '' : otherSubjects, humor, FIXED]
    : [
        context,
        math ? '' : otherSubjects,
        separateHumor ? '' : humor,
        separateHumor
          ? 'Never invent dialogue with a real scientist.'
          : 'Never invent dialogue with a real scientist. Nothing playful or imagined beside a Quran verse or hadith.',
      ];
  return rules
    .filter(Boolean)
    .join(' ')
    .replace('this slide role', "this episode's role")
    .replaceAll('slide', 'episode');
}
