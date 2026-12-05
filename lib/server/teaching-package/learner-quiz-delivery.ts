/**
 * The learner-safe projection of quiz content (no server dependencies, so the
 * persistence route can import it). See `learner-quiz.ts` for the grading half.
 *
 * Every quiz payload a LEARNER grant reads is rebuilt through an ALLOWLIST:
 * `{ type, questions: [{ id, type, question, options: [{ label, value }],
 * points }] }`. Answer keys (`answer`), explanations (`analysis`), rubrics
 * (`commentPrompt`), `hasAnswer` and any field added later are withheld.
 */
import { isActivityAction, learnerActivityAction } from '@/lib/delivery/interactive-compatibility';

// --------------------------------------------------------------------------
// Delivery: the learner-safe projection
// --------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function learnerQuestion(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  const question: Record<string, unknown> = {};
  if (typeof raw.id === 'string') question.id = raw.id;
  if (typeof raw.type === 'string') question.type = raw.type;
  if (typeof raw.question === 'string') question.question = raw.question;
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

export function isQuizContent(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value.type === 'quiz' && Array.isArray(value.questions);
}

/**
 * Deep-copies [payload], replacing every quiz content object (`{ type: 'quiz',
 * questions }`) with its learner projection. Works on any documents GET shape —
 * a whole document, a single scene, or anything nesting them.
 */
export function sanitizeLearnerDelivery(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(sanitizeLearnerDelivery);
  if (!isRecord(payload)) return payload;
  // GTP DG5-WP4: an in-slide activity's key and full explanation never reach a learner,
  // whatever the client declares (allowlist, like quiz content).
  if (isActivityAction(payload)) return learnerActivityAction(payload);
  if (isQuizContent(payload)) {
    return {
      type: 'quiz',
      questions: (payload.questions as unknown[])
        .map(learnerQuestion)
        .filter((question): question is Record<string, unknown> => question !== null),
    };
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) copy[key] = sanitizeLearnerDelivery(value);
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
