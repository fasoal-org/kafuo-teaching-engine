/**
 * The approved textbook text a teaching scene cites, for its content and narration prompts.
 *
 * The outline already names the Content Units each slide teaches
 * (`sourceContentUnitIds`); without this, Scene generation saw only the
 * outline's title, key points and planner note, so definitions, reasoning and
 * worked-example steps could be lost between the textbook and the slide.
 *
 * - Cited units, in the order this scene names them.
 * - A check or practice scene keeps its answer boundary
 *   (its source could hand the model a solution to withhold), and an
 *   introduction or recap does not need the full text.
 * - Bounded: at most {@link MAX_SCENE_SOURCE_CHARS} characters per scene. A
 *   cut is stated in the prompt and reported to the caller — never silent.
 * - Unit titles only by default. SCI-02 can attach internal citations to
 *   the source sections whose text the model actually receives.
 *
 * Absent `sourceUnits` → `{ hasSourceContext: false }` and every prompt
 * renders byte-identically to before.
 */
import type { SceneOutline } from './outline-types.js';

/** One approved Content Unit's text, as the caller retained it. */
export interface SourceUnitText {
  id: string;
  title?: string | null;
  text: string;
  contentRevisionId?: string | null;
}

/** Per-scene budget for source text (characters), shared by content and narration. */
export const MAX_SCENE_SOURCE_CHARS = 12_000;

/** Roles that teach their cited units; an outline with no role yet also qualifies. */
const SOURCE_CONTEXT_ROLES: ReadonlySet<string> = new Set([
  'explanation',
  'example',
  'worked_example',
  'procedure',
]);

export interface SceneSourceContext {
  hasSourceContext: boolean;
  sourceContextText: string;
  /** Same bounded whiteboard excerpt, with internal headings kept apart from book text. */
  bookSections?: readonly { header: string; text: string }[];
  /** Units (ids) that did not fit the budget in full; empty when nothing was cut. */
  clippedUnitIds: string[];
  shownUnitIds: string[];
}

const NONE: SceneSourceContext = {
  hasSourceContext: false,
  sourceContextText: '',
  clippedUnitIds: [],
  shownUnitIds: [],
};

export function buildSceneSourceContext(
  outline: Pick<SceneOutline, 'type' | 'contentRole' | 'teachingRole' | 'sourceContentUnitIds'>,
  sourceUnits: readonly SourceUnitText[] | undefined,
  options: { allowSummary?: boolean; includeCitations?: boolean } = {},
): SceneSourceContext {
  if (!sourceUnits?.length || (outline.type !== 'slide' && outline.type !== 'whiteboard-episode')) {
    return NONE;
  }
  const role = outline.type === 'whiteboard-episode' ? outline.teachingRole : outline.contentRole;
  if (role && !SOURCE_CONTEXT_ROLES.has(role) && !(options.allowSummary && role === 'summary')) {
    return NONE;
  }
  return renderCitedUnits(
    outline.sourceContentUnitIds,
    sourceUnits,
    null,
    options.includeCitations,
    outline.type === 'whiteboard-episode',
  );
}

/**
 * g5.v12 (critical items 27 Nov 2026, QZ-1 and QZ-6): the questions written from the
 * book. The caller sets it for that Teaching Model only; absent → nothing changes.
 */
export interface BookGroundedQuestions {
  /** The book's check (try-it) units: the only text a try-it slide is given. */
  checkUnitIds: readonly string[];
  /**
   * Fact coverage (g5.v12, 28 Nov 2026): the quiz's Test Points name printed facts and its
   * keys are those facts as printed. Set for a keyed check quiz only, never for an attempt
   * quiz (whose keys the guide checks). Absent → the prompt is unchanged.
   */
  printedFacts?: true;
}

/**
 * The approved text a g5.v12 question is written from, with the same rendering, the same
 * bound and the same clip report as {@link buildSceneSourceContext}:
 * - a quiz: the units it cites (a check quiz cites its objective block's units), so its
 *   questions and keys come from the book, never from the outline's wording alone;
 * - a try-it slide (`check_understanding`): only its cited CHECK units — the questions as
 *   the book prints them (the student's book prints no answers) — never an example's or
 *   any other unit's text, which could carry a worked answer (the answer boundary).
 * Every other scene, and an absent `questions`: no context.
 */
export function buildQuestionSourceContext(
  outline: Pick<SceneOutline, 'type' | 'contentRole' | 'sourceContentUnitIds'>,
  sourceUnits: readonly SourceUnitText[] | undefined,
  questions: BookGroundedQuestions | undefined,
): SceneSourceContext {
  if (!questions || !sourceUnits?.length) return NONE;
  if (outline.type === 'quiz') {
    return renderCitedUnits(outline.sourceContentUnitIds, sourceUnits, null);
  }
  if (outline.type === 'slide' && outline.contentRole === 'check_understanding') {
    return renderCitedUnits(
      outline.sourceContentUnitIds,
      sourceUnits,
      new Set(questions.checkUnitIds.map(String)),
    );
  }
  return NONE;
}

/**
 * A line that opens a worked answer: «الحل», «الإجابة», «الجواب», "Solution", "Answer";
 * a bare «حل» / «إجابة» only as a heading («حل:»), never the imperative that opens a
 * question («حلّ المعادلة»).
 */
const SOLUTION_CUE =
  /^\s*(?:[-•*]\s*)?(?:ال(?:حل|إجابة|اجابة|جواب)(?=[\s:：.]|$)|(?:حل|إجابة|اجابة|جواب)(?=\s*[:：]|\s*$)|(?:solution|answer)\s*(?:[:：]|$))/iu;

/** Arabic diacritics and tatweel, read through when a line is tested («الحَلّ»). */
const ARABIC_MARKS = /[ً-ٰٟـ]/g;

/**
 * A check unit's text up to its first worked-answer line: a unit still merged with the
 * text after its box (MG-5), or a book printing an answer beside its check, never hands
 * a try-it slide the answer (Wave 3 review L1).
 */
function withoutWorkedAnswer(text: string): string {
  const lines = text.split('\n');
  const cut = lines.findIndex((line) => SOLUTION_CUE.test(line.replace(ARABIC_MARKS, '')));
  return (cut < 0 ? lines : lines.slice(0, cut)).join('\n');
}

/** The cited units' text in citation order (only `only` when given), within the bound. */
function renderCitedUnits(
  citedIds: readonly string[] | undefined,
  sourceUnits: readonly SourceUnitText[],
  only: ReadonlySet<string> | null,
  includeCitations = false,
  separateBook = false,
): SceneSourceContext {
  const byId = new Map(sourceUnits.map((unit) => [String(unit.id), unit]));
  const cited = [...new Set((citedIds ?? []).map(String))]
    .filter((id) => only === null || only.has(id))
    .map((id) => byId.get(id))
    .map((unit) =>
      unit && only !== null ? { ...unit, text: withoutWorkedAnswer(unit.text) } : unit,
    )
    .filter((unit): unit is SourceUnitText => !!unit && unit.text.trim() !== '');
  if (cited.length === 0) return NONE;

  let budget = MAX_SCENE_SOURCE_CHARS;
  const sections: string[] = [];
  const clippedUnitIds: string[] = [];
  const shownUnitIds: string[] = [];
  const bookSections: { header: string; text: string }[] = [];
  for (const [index, unit] of cited.entries()) {
    const heading = `Source section ${index + 1}${unit.title?.trim() ? `: ${unit.title.trim()}` : ''}`;
    const text = unit.text.trim();
    if (budget <= 0) {
      clippedUnitIds.push(String(unit.id));
      sections.push(`${heading}\n[not shown: the source for this slide exceeds the length limit]`);
      continue;
    }
    const citation = includeCitations
      ? `\n[[CONTENT_UNIT id=${JSON.stringify(String(unit.id))}${unit.contentRevisionId ? ` revision=${JSON.stringify(unit.contentRevisionId)}` : ''}]]`
      : '';
    shownUnitIds.push(String(unit.id));
    const header = heading + citation;
    if (text.length > budget) {
      clippedUnitIds.push(String(unit.id));
      const lastCompleteLine = text.lastIndexOf('\n', budget);
      const excerpt = text.slice(0, lastCompleteLine > 0 ? lastCompleteLine : budget);
      sections.push(`${header}\n${excerpt}\n[the rest of this section is not shown: length limit]`);
      if (separateBook) bookSections.push({ header, text: excerpt });
      budget = 0;
      continue;
    }
    sections.push(`${header}\n${text}`);
    if (separateBook) bookSections.push({ header, text });
    budget -= text.length;
  }
  return {
    hasSourceContext: true,
    sourceContextText: sections.join('\n\n'),
    ...(separateBook && { bookSections }),
    clippedUnitIds,
    shownUnitIds,
  };
}
