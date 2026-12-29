/**
 * The learner-safe projection of quiz content (no server dependencies, so the
 * persistence route can import it). See `learner-quiz.ts` for the grading half.
 *
 * Every quiz payload a LEARNER grant reads is rebuilt through an ALLOWLIST:
 * `{ type, questions: [{ id, type, question, options: [{ label, value }],
 * points, attemptFigures?: [{src}] }] }`. Answer keys (`answer`), explanations (`analysis`), rubrics
 * (`commentPrompt`), `hasAnswer` and any field added later are withheld.
 *
 * WB-C04: a whiteboard episode is refused on a LEARNER read until its per-episode
 * projection exists (WB-DL01): the scene is rebuilt through an allowlist that keeps
 * its identity and place and nothing it teaches ({@link WHITEBOARD_EPISODE_LEARNER_REFUSAL}).
 */
import { stageFigurePath } from './stage-figure-path';
import { bookSectionOf } from '@/lib/whiteboard/book-section';
import { isActivityAction, learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import type { WhiteboardBridgeProgram } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

// --------------------------------------------------------------------------
// Delivery: the learner-safe projection
// --------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function learnerQuestion(raw: unknown, attemptStage?: string): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  const question: Record<string, unknown> = {};
  if (typeof raw.id === 'string') question.id = raw.id;
  if (typeof raw.type === 'string') question.type = raw.type;
  if (typeof raw.question === 'string') question.question = raw.question;
  if (
    attemptStage &&
    Array.isArray(raw.attemptFigures) &&
    raw.attemptFigures.length > 0 &&
    raw.attemptFigures.length <= 8 &&
    raw.attemptFigures.every((f) => isRecord(f) && stageFigurePath(f.src, attemptStage))
  ) {
    question.attemptFigures = raw.attemptFigures.map(({ src }) => ({ src }));
  }
  if (Array.isArray(raw.options)) {
    question.options = raw.options.filter(isRecord).map((option) => ({
      ...(typeof option.label === 'string' ? { label: option.label } : {}),
      ...(typeof option.value === 'string' ? { value: option.value } : {}),
    }));
  }
  if (typeof raw.points === 'number' && Number.isFinite(raw.points)) {
    question.points = raw.points;
  }
  // GTP DG5-WP3: a `numeric` question shows its expected unit (part of the task, not the
  // key). Absent on every other question, so their projection is unchanged.
  if (raw.type === 'numeric' && isRecord(raw.numeric) && typeof raw.numeric.unit === 'string') {
    question.unit = raw.numeric.unit;
  }
  return question;
}

export function isQuizContent(
  value: unknown,
): value is Record<string, unknown> & { type: 'quiz'; questions: unknown[] } {
  return isRecord(value) && value.type === 'quiz' && Array.isArray(value.questions);
}

// --------------------------------------------------------------------------
// WB-C04: the whiteboard episode is refused on a learner read
// --------------------------------------------------------------------------

/**
 * What a LEARNER grant reads as the content of a whiteboard episode until the
 * per-episode learner projection exists (WB-DL01, which replaces this refusal): no
 * board program, no episode, step, sentence or object id, no narration, no media.
 */
export const WHITEBOARD_EPISODE_LEARNER_REFUSAL = Object.freeze({
  type: 'whiteboard-episode',
  unavailable: 'not_yet_supported',
} as const);

/** What a refused episode scene keeps: its identity and its place, nothing it teaches. */
const REFUSED_EPISODE_SCENE_FIELDS = ['id', 'stageId', 'type', 'title', 'order'] as const;

/** A whiteboard episode scene, or its content, anywhere in a delivered payload. */
function isWhiteboardEpisode(value: Record<string, unknown>): boolean {
  return (
    value.type === 'whiteboard-episode' ||
    (isRecord(value.content) && value.content.type === 'whiteboard-episode')
  );
}

/**
 * The title of a board as a learner may read it. A title can say the answer, so it is sent only
 * when the whole board is out. That its words were already read is no reason: "9" is in the
 * question "Is it 9 or 12?" too. Until then the board carries the label of its first released
 * step. A stop still open after the last sentence (`holdOpen`) keeps the board unfinished.
 */
export function releasedBoardTitle(
  title: string,
  stored: { readonly steps: readonly { readonly sentences: readonly unknown[] }[] },
  delivered: readonly { readonly title: string; readonly sentences: readonly unknown[] }[],
  holdOpen = false,
): string {
  const whole =
    !holdOpen &&
    delivered.length === stored.steps.length &&
    delivered.at(-1)?.sentences.length === stored.steps.at(-1)?.sentences.length;
  return whole ? title : (delivered[0]?.title ?? '');
}

function learnerWhiteboardScene(
  value: Record<string, unknown>,
  program?: WhiteboardBridgeProgram,
  holdOpen = false,
): Record<string, unknown> {
  // Content alone (no scene around it): the refusal is the whole answer.
  if (!('content' in value)) return { ...WHITEBOARD_EPISODE_LEARNER_REFUSAL };
  const scene: Record<string, unknown> = {};
  for (const field of REFUSED_EPISODE_SCENE_FIELDS) {
    if (field in value) scene[field] = value[field];
  }
  // A board that is not out yet has no name. The client shows a neutral one.
  const stored = isRecord(value.content) && value.content.program;
  if ('title' in scene)
    scene.title =
      program && isRecord(stored) && typeof scene.title === 'string'
        ? releasedBoardTitle(
            scene.title,
            stored as unknown as Parameters<typeof releasedBoardTitle>[1],
            program.steps,
            holdOpen,
          )
        : '';
  // Only the source-assigned section number is authorized. A matching
  // step or scene title says nothing about the separate printed heading.
  const section = bookSectionOf({ teachingStage: value.teachingStage });
  if (program?.steps.length && section) scene.bookSection = { order: section.order };
  scene.content = program
    ? { type: 'whiteboard-episode', formatVersion: 1, program }
    : { ...WHITEBOARD_EPISODE_LEARNER_REFUSAL };
  return scene;
}

/**
 * Deep-copies [payload], replacing every quiz content object (`{ type: 'quiz',
 * questions }`) with its learner projection and every whiteboard episode with its
 * refusal. Works on any documents GET shape — a whole document, a single scene, or
 * anything nesting them. [openHoldSceneId] is the board whose current stop is still open.
 */
export function sanitizeLearnerDelivery(
  payload: unknown,
  completedWhiteboardPrograms?: ReadonlyMap<string, WhiteboardBridgeProgram>,
  openHoldSceneId?: string,
  gradedQuizIds?: ReadonlySet<string>,
): unknown {
  return sanitizeLearnerNode(
    payload,
    completedWhiteboardPrograms,
    true,
    openHoldSceneId,
    gradedQuizIds,
  );
}

function sanitizeLearnerNode(
  payload: unknown,
  completedWhiteboardPrograms?: ReadonlyMap<string, WhiteboardBridgeProgram>,
  documentRoot = false,
  openHoldSceneId?: string,
  gradedQuizIds?: ReadonlySet<string>,
  attemptStage?: string,
): unknown {
  if (Array.isArray(payload)) return payload.map((entry) => sanitizeLearnerNode(entry));
  if (!isRecord(payload)) return payload;
  // WB-C04/DL01: the server may provide a new allowlisted program for this read.
  // The stored episode's fields are never copied.
  if (isWhiteboardEpisode(payload)) {
    const program = typeof payload.id === 'string' && completedWhiteboardPrograms?.get(payload.id);
    return learnerWhiteboardScene(
      payload,
      program || undefined,
      openHoldSceneId !== undefined && payload.id === openHoldSceneId,
    );
  }
  // GTP DG5-WP4: an in-slide activity's key and full explanation never reach a learner,
  // whatever the client declares (allowlist, like quiz content).
  if (isActivityAction(payload)) return learnerActivityAction(payload);
  if (isQuizContent(payload)) {
    return {
      type: 'quiz',
      questions: (payload.questions as unknown[])
        .map((q) => learnerQuestion(q, attemptStage))
        .filter((question): question is Record<string, unknown> => question !== null),
    };
  }
  const copy: Record<string, unknown> = {};
  const quizScene = payload.type === 'quiz' || isQuizContent(payload.content);
  const graded = typeof payload.id === 'string' && gradedQuizIds?.has(payload.id) === true;
  for (const [key, value] of Object.entries(payload)) {
    // A question is public, but its enclosing scene title can be the answer.
    if (quizScene && key === 'title' && !graded) {
      copy.title = '';
      continue;
    }
    // Ignore incoming aliases, even when the quiz was graded. Rebuild
    // the single public field from the source assignment below. Recurse
    // normally through teachingStage so nested activities lose their keys.
    if (key === 'bookSection') continue;
    // Planner V3: these digests cover the answer key, and the options are known, so a learner
    // could work the key out from them.
    if (key === 'auditedQuestions') continue;
    // Document and per-scene GET are the only payload shapes for a projected program.
    copy[key] =
      documentRoot && key === 'scenes' && Array.isArray(value)
        ? value.map((scene) =>
            sanitizeLearnerNode(
              scene,
              completedWhiteboardPrograms,
              false,
              openHoldSceneId,
              gradedQuizIds,
            ),
          )
        : key === 'content' &&
            payload.type === 'quiz' &&
            typeof payload.stageId === 'string' &&
            typeof payload.outlineId === 'string' &&
            payload.outlineId.endsWith('-attempt') &&
            isQuizContent(value)
          ? sanitizeLearnerNode(value, undefined, false, undefined, undefined, payload.stageId)
          : sanitizeLearnerNode(value);
  }
  if (quizScene || (typeof payload.stageId === 'string' && isRecord(payload.content))) {
    const section = bookSectionOf({ teachingStage: payload.teachingStage });
    if (section) copy.bookSection = { order: section.order };
  }
  return withoutActivityFallbackExplanation(copy);
}

/**
 * GTP review m7: an activity without its own `help` falls back to the slide's
 * `content.assistance` as its rungs (`activity-panel.tsx`), whose `explanation` is the full
 * worked answer. On a scene that carries an activity, that explanation never reaches a
 * learner; the hint and help rungs stay (they are not the solution).
 */
function withoutActivityFallbackExplanation(
  scene: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(scene.actions) || !scene.actions.some(isActivityAction)) return scene;
  const content = scene.content;
  if (!isRecord(content) || !isRecord(content.assistance)) return scene;
  if (!('explanation' in content.assistance)) return scene;
  const { explanation: _withheld, ...assistance } = content.assistance;
  return { ...scene, content: { ...content, assistance } };
}
