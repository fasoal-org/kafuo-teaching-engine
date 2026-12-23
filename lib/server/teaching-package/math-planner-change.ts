/**
 * Mathematics Planner V3: what a change of a saved lesson's Scenes would take from what its plan
 * owes. A service that adds, replaces or removes a Scene asks here before it writes anything, so
 * that no lesson is left in a state that Submit refuses and nobody can put right.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import type { AppDocument, AppDocumentOutline } from '@/lib/document-store/persistence-types';
import {
  readAllContentUnitsForVersion,
  readRetainedVersionContext,
} from '@/lib/persistence/teaching-package';
import {
  addedDefects,
  readPlannerJudge,
  type PlannerDefect,
} from '@/lib/server/teaching-package/math-planner-delivery';
import {
  isConceptualFallback,
  retainedBindingOf,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { westernDigits } from '@/lib/server/teaching-package/math-planner-items';
import {
  MATH_PLANNER_INELIGIBLE,
  mathPlannerPin,
} from '@/lib/server/teaching-package/math-planner-version';
import type { AppScene, QuizQuestion } from '@/lib/types/stage';
import type { GenerationInputSnapshot } from '@/lib/types/teaching-package';

type Judge = Pick<Awaited<ReturnType<typeof readPlannerJudge>>, 'defectsOf'>;

/** The `failure` of a change that would leave a V3 lesson worse. */
export const MATH_PLANNER_DEFECT_ADDED = 'MATH_PLANNER_DEFECT_ADDED';
/** The rule the Agent API names when it refuses one, beside the `failure`. */
export const PLANNER_CHANGE_RULE = 'lesson_plan_owes_it';
/** An edited question whose key only the independent solution of its old text stood for. */
const CHECK_OUTDATED = 'QUIZ_CHECK_OUTDATED';

/** The Scenes with this one in the place of the one it replaces. */
export const withScene = (scenes: readonly AppScene[], candidate: AppScene): AppScene[] =>
  scenes.map((scene) => (scene.id === candidate.id ? candidate : scene));

/**
 * What is wrong in a question that is there, as against what a quiz or a lesson lacks. A quiz
 * that was wrong already is no excuse for writing another wrong question in it.
 */
const WRONG_QUESTION: ReadonlySet<string> = new Set([
  'QUIZ_ITEM_MISKEYED',
  'ATTEMPT_KEY_UNVERIFIED',
  'QUIZ_QUESTION_REPEATED',
  'QUIZ_QUESTION_FOREIGN',
  'QUIZ_QUESTION_REWORDED',
  'QUIZ_EXPLANATION_CONTRADICTS',
  CHECK_OUTDATED,
  'PRIVATE_REFERENCE_SHOWN',
]);

const wrongIn = (defects: readonly PlannerDefect[], sceneId: string): PlannerDefect[] =>
  defects.filter(
    (defect) => defect.blocking && defect.sceneId === sceneId && WRONG_QUESTION.has(defect.code),
  );

/**
 * What blocks after a change and did not block before it. One that a person only had to read
 * before, and that blocks now, is new.
 */
const newlyBlocking = (before: readonly PlannerDefect[], after: readonly PlannerDefect[]) => {
  const blocks = ({ blocking }: PlannerDefect) => blocking;
  return addedDefects(before.filter(blocks), after.filter(blocks));
};

const questionsOf = (scene: AppScene): readonly QuizQuestion[] =>
  scene.content.type === 'quiz' ? (scene.content.questions ?? []) : [];

/** What a learner is asked, graded on and told, whichever digits it is written in. */
const askedText = ({ question, type, options, answer, analysis }: QuizQuestion): string =>
  westernDigits(
    JSON.stringify([
      question,
      type,
      (options ?? []).map(({ label, value }) => [label, value]),
      answer,
      analysis,
    ]),
  );

/** The questions of a quiz that another version of it does not hold as they are. */
function questionsNotIn(scene: AppScene, other: AppScene): QuizQuestion[] {
  const known = new Set(questionsOf(other).map(askedText));
  return questionsOf(scene).filter((question) => !known.has(askedText(question)));
}

const withQuestions = (scene: AppScene, questions: QuizQuestion[]): AppScene =>
  ({ ...scene, content: { ...scene.content, questions } }) as AppScene;

/**
 * What a V3 lesson owes and would not deliver any more with this newly written Scene in its
 * place. A quiz written again has to be right itself: what was wrong before may not stay wrong.
 */
export function plannerDefectsAdded(
  judge: Judge,
  scenes: readonly AppScene[],
  candidate: AppScene,
): PlannerDefect[] {
  const after = judge.defectsOf(withScene(scenes, candidate));
  const added = newlyBlocking(judge.defectsOf(scenes), after);
  const old = scenes.find(({ id }) => id === candidate.id);
  const isRewritten = old !== undefined && questionsNotIn(candidate, old).length > 0;
  return [...new Set([...added, ...(isRewritten ? wrongIn(after, candidate.id) : [])])];
}

/** A lesson as it is, or as a change would leave it. */
type LessonState = Pick<AppDocument, 'scenes' | 'outline'>;

/** Why a change is not made, for the caller's own error. */
export interface PlannerChangeRefusal {
  message: string;
  details: { failure: string; defects?: string[] };
}

export type PlannerChangeCheck = (
  before: LessonState,
  after: LessonState,
) => PlannerChangeRefusal | null;

/**
 * The question a change of this lesson has to answer, or `null` for a lesson without a label,
 * of which nothing but the label is read. A lesson whose label this build does not know can be
 * judged by nobody here, so every change of it is refused, even one that changes nothing.
 */
export async function readPlannerChange(
  db: Queryable,
  version: Parameters<typeof readPlannerJudge>[1],
  document: Pick<AppDocument, 'stage' | 'outline'>,
  /** What the caller has read already. A `null` snapshot is a version that retained none. */
  known: {
    snapshot?: GenerationInputSnapshot | null;
    units?: Parameters<typeof readPlannerJudge>[3];
    /**
     * The change writes text that no run checked, as an edit does. A question whose key the
     * book does not prove was solved independently when it was written: with another text
     * that solution says nothing, and nobody here can repeat it.
     */
    unchecked?: boolean;
    /**
     * An earlier version of a Scene is put back. It has to be right itself: one that is wrong
     * or short is not put back, even in the place of one with more faults.
     */
    restored?: boolean;
  } = {},
): Promise<PlannerChangeCheck | null> {
  const scope = { tenantId: version.tenantId };
  const snapshot =
    known.snapshot !== undefined
      ? known.snapshot
      : (await readRetainedVersionContext(db, version.id, scope))?.inputSnapshot;
  const pin = mathPlannerPin(snapshot);
  if (!snapshot || pin === 'none') return null;
  if (pin === 'unknown')
    return () => ({
      message: 'the lesson was planned by a Planner this version does not know',
      details: { failure: MATH_PLANNER_INELIGIBLE },
    });
  const planOf = ({ outline }: Pick<AppDocument, 'outline'>) =>
    outline as AppDocumentOutline | undefined;
  const { defectsOf } = await readPlannerJudge(
    db,
    version,
    snapshot,
    known.units ?? (await readAllContentUnitsForVersion(db, version.id, scope)).units,
    { outline: planOf(document), language: document.stage.language },
  );
  return (before, after) => {
    const judged = {
      before: defectsOf(before.scenes, planOf(before)),
      after: defectsOf(after.scenes, planOf(after)),
    };
    const refused = newlyBlocking(judged.before, judged.after).map(({ code, message }) => ({
      code: code as string,
      message,
    }));
    for (const scene of after.scenes) {
      const old = before.scenes.find(({ id }) => id === scene.id);
      if (known.restored && old !== scene) {
        const isShort = ({ code, sceneId }: PlannerDefect) =>
          code === 'QUIZ_ITEM_MISSING' && sceneId === scene.id;
        refused.push(...wrongIn(judged.after, scene.id), ...judged.after.filter(isShort));
        continue;
      }
      const written = old && old !== scene ? questionsNotIn(scene, old) : [];
      if (!old || written.length === 0) continue;
      /** What is said of these questions alone, in the place of the quiz. */
      const only = (state: LessonState, quiz: AppScene, questions: QuizQuestion[]) =>
        defectsOf(withScene(state.scenes, withQuestions(quiz, questions)), planOf(state));
      // A quiz that was wrong already hides, in the difference, a question that is still wrong.
      // Fewer faults than before are a step forward and pass.
      if (wrongIn(judged.before, scene.id).length > 0) {
        const still = wrongIn(only(after, scene, written), scene.id);
        const were = wrongIn(only(before, old, questionsNotIn(old, scene)), scene.id);
        if (still.length >= were.length) refused.push(...still);
      }
      if (!known.unchecked) continue;
      const outlineId = scene.outlineId ?? scene.id;
      const isUnproved =
        isConceptualFallback(retainedBindingOf(outlineId, snapshot)) ||
        only(after, scene, written).some(
          ({ code, sceneId }) => code === 'QUIZ_QUESTION_NOT_PROVED' && sceneId === scene.id,
        );
      if (isUnproved)
        refused.push({
          code: CHECK_OUTDATED,
          message: `quiz ${outlineId} would keep a check that was made on its question before this change: write the quiz again instead`,
        });
    }
    if (refused.length === 0) return null;
    return {
      message: `the lesson would no longer deliver what its plan owes (${[...new Set(refused.map(({ message }) => message))].join('; ')})`,
      details: {
        failure: MATH_PLANNER_DEFECT_ADDED,
        defects: [...new Map(refused.map((entry) => [entry.message, entry.code])).values()],
      },
    };
  };
}
