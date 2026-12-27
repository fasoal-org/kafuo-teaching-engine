import { teacherPlannerFindings } from './whiteboard-episode/teacher-review';
/**
 * What a mathematics Planner V3 lesson really delivers of its plan, read from its live Scenes:
 * the final questions of each quiz, the episodes that wait for one, and the pause on a check
 * printed inside an example. The run, a regeneration, a restore, the review and Submit all
 * judge a lesson here, so none of them can accept what another refuses.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import { ATTEMPT_OUTLINE_SUFFIX } from '@/lib/server/teaching-package/attempt-quizzes';
import { isBankQuizScene } from '@/lib/server/teaching-package/bank-quiz-scene';
import type { WrittenQuestionText } from '@/lib/server/teaching-package/check-quiz-keys';
import { orderedScenes } from '@/lib/server/teaching-package/content-unit-coverage';
import { formatGuideAnswer } from '@/lib/server/teaching-package/guide-answers';
import { recordConflict } from '@/lib/server/teaching-package/math-planner-agreement';
import type {
  BoundAssessment,
  QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import { latestRunSettlements } from '@/lib/server/teaching-package/guide-answer-context';
import { unresolvedGates, wasAudited } from '@/lib/server/teaching-package/math-planner-counts';
import {
  boundQuizSourceUnits,
  currentEvidence,
  dutiesStand,
  isBindingCurrent,
  isConceptualFallback,
  owesBinding,
  retainedBindingOf,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { teachingOverlap } from '@/lib/server/teaching-package/math-planner-facts';
import { taskFigureRecords } from '@/lib/server/teaching-package/math-planner-figures';
import {
  exercisesSetOn,
  groupOf,
  groupsWithoutAttempt,
  readAttempt,
  type AttemptReading,
} from '@/lib/server/teaching-package/math-planner-exercises';
import {
  embeddedHoldRecords,
  teachingText,
  type EmbeddedHold,
  type EmbeddedHoldProblem,
  type EmbeddedHoldRecord,
} from '@/lib/server/teaching-package/math-planner-holds';
import {
  askedReference,
  asksConcept,
  isRefused,
  keyedOnReference,
} from '@/lib/server/teaching-package/math-planner-identity';
import {
  issuedReferencesOf,
  shownReferences,
} from '@/lib/server/teaching-package/math-planner-privacy';
import { readPlannerEvidence } from '@/lib/server/teaching-package/math-planner-retained';
import { isShownQuestion, shownQuestion } from '@/lib/server/teaching-package/math-planner-stem';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import { isTeachingScene, teachingRoleOf } from '@/lib/server/teaching-package/teaching-scene';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type {
  GenerationInputSnapshot,
  SourceVisualManifestEntry,
  TeachingModelLineage,
} from '@/lib/types/teaching-package';

const writtenQuestion = (question: unknown): WrittenQuestionText =>
  typeof question === 'object' && question !== null ? (question as WrittenQuestionText) : {};

/** What one final question is of its quiz's binding, and which bound item it is about. */
interface QuestionReading {
  is:
    | 'delivered'
    /** Rightly keyed on its book item, in other words than the approved ones. */
    | 'reworded'
    /** Its key is right, and its explanation or an option is of another task or result. */
    | 'contradicting'
    | 'miskeyed'
    | 'repeated'
    | 'foreign';
  item?: BoundAssessment;
  /**
   * Its key is the printed fact, or it stays on the passages of the conceptual question, and
   * nobody proved that it asks just that. A person reads it.
   */
  unproved?: true;
}

/**
 * Each final question read on its own. An item is delivered by the first question that is
 * proved to ask it AND is keyed on its approved answer. A matching answer alone proves
 * nothing, and neither does the right question under a wrong key. On a printed fact and on a
 * concept there is a third verdict, neither proved nor certainly another question: it is
 * delivered as not proved, never as proved. A book item is asked in the book's own words, so a
 * live question in any others was changed.
 */
function readQuestions(
  binding: QuizBinding,
  questions: readonly unknown[],
  evidence: AssessmentEvidence,
): QuestionReading[] | null {
  const references = currentEvidence(binding, evidence);
  if (!references) return null;
  const written = questions.map(writtenQuestion);
  if (isConceptualFallback(binding)) {
    const [item] = binding.items;
    const passages = boundQuizSourceUnits(
      binding,
      [...evidence.unitTexts].map(([id, text]) => ({ id, text })),
      evidence,
    ).map(({ text }) => text);
    // The approved fallback is one question alone. No book answer says which option is right:
    // the independent solution checked that when it was written.
    return written.map((question): QuestionReading => {
      const verdict = written.length === 1 ? asksConcept(question, passages) : 'other';
      if (isRefused(verdict, null)) return { is: 'foreign' };
      return { is: 'delivered', item, ...(verdict === 'bound' ? {} : { unproved: true }) };
    });
  }
  const delivered = new Set<BoundAssessment>();
  return written.map((question): QuestionReading => {
    const stem = question.question ?? '';
    const asked = references.flatMap((reference, index) => {
      if (!reference) return [];
      const verdict = askedReference(stem, reference, evidence, question);
      const isKeyed = keyedOnReference(question, reference);
      const printed = reference.fact ? null : reference.question;
      const contradicts =
        isKeyed &&
        // A fact has no printed question: only the result its explanation states is compared.
        recordConflict(
          question as Parameters<typeof recordConflict>[0],
          printed ?? '',
          formatGuideAnswer(reference.item.answer),
        ) !== null;
      const keyed = isKeyed && !contradicts && !isRefused(verdict, reference);
      // The stem alone still tells the right question under a wrong key from another question.
      return keyed || askedReference(stem, reference, evidence) === 'bound'
        ? [
            {
              item: binding.items[index]!,
              keyed,
              contradicts,
              // An item that a quiz cannot show in the book's words has none to be compared with.
              reworded:
                printed !== null &&
                shownQuestion(printed) !== null &&
                !isShownQuestion(stem, printed),
              unproved: keyed && verdict !== 'bound',
            },
          ]
        : [];
    });
    // Two units can print the same words: the approved answer then says whose question it is.
    // One that is proved to ask an item comes before one that only may.
    const open = asked.filter(({ item, keyed }) => keyed && !delivered.has(item));
    const own = open.find(({ unproved }) => !unproved) ?? open[0];
    if (own) {
      delivered.add(own.item);
      if (own.reworded) return { is: 'reworded', item: own.item };
      return { is: 'delivered', item: own.item, ...(own.unproved ? { unproved: true } : {}) };
    }
    const again = asked.find(({ keyed }) => keyed);
    if (again) return { is: 'repeated', item: again.item };
    const against = asked.find(({ contradicts, item }) => contradicts && !delivered.has(item));
    if (against) return { is: 'contradicting', item: against.item };
    const meant = asked.find(({ item }) => !delivered.has(item)) ?? asked[0];
    return meant ? { is: 'miskeyed', item: meant.item } : { is: 'foreign' };
  });
}

/**
 * Which bound items the final questions of a quiz really deliver, in the questions' order,
 * each once, and how many questions deliver none of them.
 */
export function deliveredIdentityOf(
  binding: QuizBinding | undefined,
  questions: readonly unknown[],
  evidence: AssessmentEvidence,
): { refs: string[]; unmatched: number; unproved?: number } {
  const delivered = ((binding && readQuestions(binding, questions, evidence)) ?? []).filter(
    ({ is }) => is === 'delivered',
  );
  const refs = delivered.map(({ item }) => item!.ref);
  const unproved = delivered.filter((reading) => reading.unproved).length;
  return {
    refs,
    unmatched: questions.length - refs.length,
    ...(unproved > 0 ? { unproved } : {}),
  };
}

// ── The one judgement ───────────────────────────────────────────────────────────────

export type PlannerDefectCode =
  /** The plan has no bound quiz for an objective. */
  | 'QUIZ_NOT_PLANNED'
  /** A bound quiz has no Scene, and no run recorded why. */
  | 'QUIZ_NOT_ON_STAGE'
  /** The run dropped it, its key not verified, and recorded that (owner decision A-32). */
  | 'QUIZ_DROPPED'
  | 'QUIZ_UNBOUND'
  | 'QUIZ_SECOND_SCENE'
  | 'QUIZ_EVIDENCE_CHANGED'
  | 'QUIZ_ITEM_MISSING'
  | 'QUIZ_ITEM_MISKEYED'
  /** A book item is asked in other words than the approved ones. */
  | 'QUIZ_QUESTION_REWORDED'
  /** The key is right, and the explanation or an option belongs to another task or result. */
  | 'QUIZ_EXPLANATION_CONTRADICTS'
  | 'QUIZ_QUESTION_REPEATED'
  /** A question that is none of the bound ones: a substitute, or one too many. */
  | 'QUIZ_QUESTION_FOREIGN'
  | 'QUIZ_OUT_OF_ORDER'
  /** Its key fits, and nobody proved that it asks its fact or its concept: a person reads it. */
  | 'QUIZ_QUESTION_NOT_PROVED'
  /** The same, and it was changed after the independent check read it. */
  | 'QUIZ_CHECK_OUTDATED'
  /** No episode before the quiz teaches the skill that its application needs. */
  | 'QUIZ_BEFORE_TEACHING'
  /** A board sets an unsolved application of a quiz before that quiz asks it. */
  | 'QUIZ_ITEM_SHOWN_BEFORE'
  /** An episode waits for a quiz the learner does not get whole before it. */
  | 'QUIZ_GATE_NOT_DELIVERED'
  /** A group of exercises is there, and the learner's own attempt is not before it. */
  | 'ATTEMPT_MISSING'
  /** The run dropped the attempt, every question of it giving its answer away, and recorded it. */
  | 'ATTEMPT_DROPPED'
  /** An exercise the attempt was made for has no question in it. */
  | 'ATTEMPT_QUESTION_MISSING'
  /** The attempt asks an item of the book that it was not made for. */
  | 'ATTEMPT_KEY_UNVERIFIED'
  | 'ATTEMPT_OTHER_ITEM'
  /** A check the book prints, inside an example or with an episode of its own. */
  | 'EMBEDDED_CHECK_NOT_HELD'
  /** The pause is there and no answer is graded: right, and a person is told. */
  | 'EMBEDDED_CHECK_UNGRADED'
  /** The lesson stops, and nothing shows that it stops on the book's own check. */
  | 'PRINTED_CHECK_NOT_PROVED'
  /** The board of a task never shows the proved figure the task is set on. */
  | 'TASK_FIGURE_NOT_SHOWN'
  /** A Scene shows a private reference of the lesson. */
  | 'PRIVATE_REFERENCE_SHOWN'
  /** The attempt's record of its checks and figures is not the one its run wrote. */
  | 'MATH_SOURCE_REVIEW'
  | 'LESSON_RECORD_CHANGED';

/** What keeps a V3 lesson from being accepted as delivered. */
export interface PlannerDefect {
  code: PlannerDefectCode;
  /** The plan entry it stands on, or null for one the plan or the lesson does not hold. */
  outlineId: string | null;
  objectiveRef?: string;
  /** The live Scene it stands on, when there is one. */
  sceneId?: string;
  /** The bound item it is about. Its reference is private: never shown, never logged. */
  item?: BoundAssessment;
  /** The book units it is about: the quiz's own, or the one that prints the check. */
  unitIds?: string[];
  /**
   * The plan entry whose Scene, written again, settles it: the episode that owes a pause or
   * gives an exercise away, the quiz or the attempt itself, and for a gate the quiz it waits
   * for. Absent when no new Scene can: nothing is bound, the evidence changed, the plan has no
   * such entry, or its order is wrong.
   */
  rewriteOutlineId?: string;
  /** Quiz that alone caused a not-delivered gate, even if it cannot be rewritten. */
  incompleteQuizId?: string;
  /** Why a printed check is not held. */
  problem?: EmbeddedHoldProblem;
  /** Which printed check of the unit is not held. */
  taskId?: string;
  /**
   * The turn itself is right, and this earlier Scene gives its answer. `ahead`: how many places
   * it stands before the turn.
   */
  revealedIn?: {
    outlineId: string;
    sceneId?: string;
    quiz?: true;
    intermediate?: true;
    ahead: number;
  };
  /** The printed check has an episode of its own: it stands inside no example. */
  own?: true;
  /** The figure is an example's, which the teacher solves, and no check's. */
  example?: true;
  /** Ids and labels only: it is logged. */
  message: string;
  /** Submit refuses the package while it stands. False: a person reads it. */
  blocking: boolean;
}

export interface PlannerDeliveryInput {
  /** `bookStructure` tells which units are exercises: without it a group is not recognized. */
  plan: Pick<
    GenerationInputSnapshot,
    | 'mathSourceReview'
    | 'mathPlannerAssessment'
    | 'mathPlannerCounts'
    | 'learningObjectives'
    | 'bookStructure'
    | 'guideAnswerSettlements'
  >;
  outlines: readonly SceneOutline[];
  /** The live Scenes, in play order. */
  scenes: readonly {
    id?: string;
    outlineId?: string | null;
    content?: unknown;
    actions?: unknown;
    /** The units it cites itself, where it says so. */
    sourceContentUnitIds?: unknown;
    /** What the independent check read of its questions (`auditedQuestionDigest`). */
    auditedQuestions?: unknown;
  }[];
  evidence: AssessmentEvidence;
  /**
   * The quizzes the producing run dropped: its own record of them, or its own set while it
   * still runs. A mark on a plan entry alone excuses nothing: an editor writes those.
   */
  droppedQuizIds?: ReadonlySet<string>;
  /** Plan entries the run still has to write: nothing is owed of them yet. */
  unwritten?: ReadonlySet<string>;
}

type LiveScene = PlannerDeliveryInput['scenes'][number];

const planIdOf = (scene: LiveScene) => scene.outlineId ?? scene.id ?? '';
const isQuizScene = (scene: LiveScene) =>
  (scene.content as { type?: unknown } | null | undefined)?.type === 'quiz';
const questionsOf = (scene: LiveScene): readonly unknown[] => {
  const { questions } = (scene.content ?? {}) as { questions?: unknown };
  return Array.isArray(questions) ? questions : [];
};

const unitsOf = (binding: QuizBinding) => [
  ...new Set(binding.items.flatMap(({ unitIds }) => unitIds)),
];

/** A bound item by its place in the book. Its words may be the answer, so they stay out. */
function nameOf({ identity, unitIds }: BoundAssessment): string {
  if (identity.kind === 'item') return `item ${identity.label} of unit ${identity.unitId}`;
  return identity.kind === 'fact'
    ? `a printed fact of unit ${identity.unitId}`
    : `the conceptual question on unit(s) ${unitIds.join(', ')}`;
}

type QuestionDefect = Pick<PlannerDefect, 'code' | 'item' | 'message'> & { blocking?: false };

/** What the questions of one bound quiz do not deliver, or deliver beside it. */
function questionDefects(
  binding: QuizBinding,
  readings: readonly QuestionReading[],
  /** Whether the independent check read the question in this place as it is now. */
  isAudited: (index: number) => boolean | null,
): QuestionDefect[] {
  const quiz = `quiz ${binding.outlineId}`;
  const about = (is: QuestionReading['is']) =>
    readings.flatMap((reading) => (reading.is === is ? [reading.item] : []));
  const delivered = about('delivered').map((item) => item!);
  const miskeyed = about('miskeyed').map((item) => item!);
  const asked = new Set(readings.map(({ item }) => item));
  const missing = binding.items.filter((item) => !asked.has(item));
  const order = binding.items.filter((item) => delivered.includes(item));
  return [
    ...missing.map((item) => ({
      code: 'QUIZ_ITEM_MISSING' as const,
      item,
      message: `${quiz} does not ask ${nameOf(item)}`,
    })),
    ...miskeyed.map((item) => ({
      code: 'QUIZ_ITEM_MISKEYED' as const,
      item,
      message: `${quiz} asks ${nameOf(item)} under another key than its approved answer`,
    })),
    ...about('reworded').map((item) => ({
      code: 'QUIZ_QUESTION_REWORDED' as const,
      item,
      message: `${quiz} asks ${nameOf(item!)} in other words than the approved ones`,
    })),
    ...about('contradicting').map((item) => ({
      code: 'QUIZ_EXPLANATION_CONTRADICTS' as const,
      item,
      message: `${quiz} asks ${nameOf(item!)} with an explanation or an option that contradicts it`,
    })),
    ...about('repeated').map((item) => ({
      code: 'QUIZ_QUESTION_REPEATED' as const,
      item,
      message: `${quiz} asks ${nameOf(item!)} more than once`,
    })),
    ...about('foreign').map(() => ({
      code: 'QUIZ_QUESTION_FOREIGN' as const,
      message: `${quiz} has a question that is none of its bound ones`,
    })),
    ...(order.some((item, index) => item !== delivered[index])
      ? [
          {
            code: 'QUIZ_OUT_OF_ORDER' as const,
            message: `${quiz} asks its bound questions in another order`,
          },
        ]
      : []),
    ...readings.flatMap(({ is, unproved, item }, index): QuestionDefect[] => {
      // The words of a conceptual question can be proved, its answer and explanation never.
      const onCheckAlone = unproved || (is === 'delivered' && isConceptualFallback(binding));
      const audit = isAudited(index);
      const outdated = is === 'delivered' && (audit === false || (onCheckAlone && audit !== true));
      if (!unproved && !outdated) return [];
      // Nobody proved it, so it stands on the independent check alone.
      return outdated
        ? [
            {
              code: 'QUIZ_CHECK_OUTDATED' as const,
              item,
              message: `${quiz} may ask ${nameOf(item!)}, and lacks a matching independent check`,
            },
          ]
        : [
            {
              code: 'QUIZ_QUESTION_NOT_PROVED' as const,
              item,
              message: `${quiz} may ask ${nameOf(item!)}: its key fits, and its wording is not proved`,
              blocking: false as const,
            },
          ];
    }),
  ];
}

/**
 * What an engine attempt certainly does not ask, or asks beside its own exercises. `removed`:
 * how many of its questions the run took out itself, because they gave an answer away.
 */
function attemptDefects(
  attemptId: string,
  { lost, pictured, others, invalid = 0, forReview = 0 }: AttemptReading,
  removed: number,
): Pick<PlannerDefect, 'code' | 'message' | 'blocking'>[] {
  return [
    // One for each, so that an attempt that lost another one is worse than it was. What no
    // quiz can show, and what the run took out and recorded, a person reads.
    ...Array.from({ length: lost }, (_, index) => ({
      code: 'ATTEMPT_QUESTION_MISSING' as const,
      message: `attempt ${attemptId} has no question for an exercise it was made for`,
      blocking: index >= pictured + removed,
    })),
    ...Array.from({ length: forReview }, () => ({
      code: 'ATTEMPT_KEY_UNVERIFIED' as const,
      message: `attempt ${attemptId} lacks a guide answer for this exercise. Teacher verification required`,
      blocking: false,
    })),
    ...Array.from({ length: invalid }, () => ({
      code: 'ATTEMPT_KEY_UNVERIFIED' as const,
      message: `attempt ${attemptId} has an unverified key, option or explanation`,
      blocking: true,
    })),
    ...others.map(({ label, contentUnitId }) => ({
      code: 'ATTEMPT_OTHER_ITEM' as const,
      message: `attempt ${attemptId} asks item ${label} of unit ${contentUnitId}, which it was not made for`,
      blocking: true,
    })),
  ];
}

/** Roles that open, sum up or ask for a skill, and teach none (as the plan was judged). */
const TEACHES_NOTHING: ReadonlySet<string | undefined> = new Set([
  'orientation',
  'summary',
  'check_understanding',
]);
const citedBy = (entry: SceneOutline | undefined) =>
  (entry?.sourceContentUnitIds ?? []).map(String);
const teaches = (entry: SceneOutline) =>
  isTeachingScene(entry) && !TEACHES_NOTHING.has(teachingRoleOf(entry));

/**
 * The units whose skill a bound quiz applies and no Scene before it teaches. A plan is accepted
 * only when its episodes teach every skill of a quiz before it, so the binding itself says that
 * they did, and what is missing now was taken away or moved. An example is taught by solving
 * it, any other unit by the episode that explains it. A Scene the plan does not name cannot say
 * what it does there, and has the benefit of the doubt.
 *
 * A concept may cite several passages. Prefer the ones the actual question names most
 * closely. A citation alone does not show that a shortened board still teaches the idea.
 */
function untaughtBefore(
  binding: QuizBinding,
  before: readonly LiveScene[],
  exampleUnitIds: readonly string[] | undefined,
  planned: ReadonlyMap<string, SceneOutline>,
  unwritten: ReadonlySet<string>,
  evidence: AssessmentEvidence,
  question: string,
): string[][] {
  const passage = (id: string) => evidence.unitTexts.get(id) ?? '';
  const teaching = before.flatMap((scene) => {
    const entry = planned.get(planIdOf(scene));
    if (isQuizScene(scene) || (entry && !teaches(entry))) return [];
    const own = scene.sourceContentUnitIds;
    const units = Array.isArray(own) && own.length > 0 ? own.map(String) : citedBy(entry);
    const shown = teachingText(scene);
    return [
      {
        role: entry && teachingRoleOf(entry),
        // A Scene may be stored without its citations: its plan entry has them.
        units: units.filter((id) => teachingOverlap(passage(id), shown) > 0),
        shown,
      },
    ];
  });
  const pending = new Set([...unwritten].flatMap((id) => citedBy(planned.get(id))));
  if (isConceptualFallback(binding)) {
    const { unitIds } = binding.items[0]!;
    const scores = unitIds.map((id) => teachingOverlap(passage(id), question));
    const best = Math.max(...scores);
    const isTaught = unitIds.some(
      (unitId, index) =>
        scores[index] === best &&
        (pending.has(unitId) ||
          // The same passage may be introduced on one board and explained on the next.
          // Count distinct terms once, across only its own earlier teaching boards.
          teachingOverlap(
            passage(unitId),
            teaching
              .filter(({ units }) => units.includes(unitId))
              .map(({ shown }) => shown)
              .join('\n'),
          ) >= Math.min(2, Math.max(1, best))),
    );
    return isTaught || unitIds.length === 0 ? [] : [unitIds];
  }
  const untaught = binding.items.flatMap((item) => {
    const skills =
      item.use === 'printed_fact'
        ? item.unitIds
        : (item.skillUnitIds ?? (item.skillUnitId === undefined ? [] : [item.skillUnitId]));
    return skills.filter((unitId) => {
      const isExample =
        item.use !== 'printed_fact' &&
        (exampleUnitIds?.includes(unitId) ?? !item.unitIds.includes(unitId));
      return !teaching.some(
        ({ role, units }) =>
          units.includes(unitId) && (!isExample || role === undefined || role === 'worked_example'),
      );
    });
  });
  return [...new Set(untaught)].flatMap((unitId) => (pending.has(unitId) ? [] : [[unitId]]));
}

/** A printed check as the record names it. `own`: it has an episode of its own. */
type PrintedCheck = EmbeddedHold & { own?: true };
/** `unproved`: the lesson stops there, and nothing shows that the stop is on this check. */
type CheckTurn = EmbeddedHoldRecord & { unproved?: true };

/**
 * Everything a V3 lesson owes and does not deliver. A Scene proves nothing by being there: a
 * quiz counts when it asks its bound items, all, once, in order and well keyed, and an episode
 * may wait only for such a quiz, before it.
 */
export function plannerDefects(input: PlannerDeliveryInput): PlannerDefect[] {
  const { plan, outlines, scenes, evidence } = input;
  const dropped = input.droppedQuizIds ?? new Set<string>();
  const unwritten = input.unwritten ?? new Set<string>();
  const record = plan.mathPlannerAssessment;
  const bindings = record?.bindings ?? [];
  /** What the producing run settled itself in the learner's attempts, and recorded. */
  const settled = latestRunSettlements(plan.guideAnswerSettlements);
  const planned = new Map(outlines.map((outline) => [outline.id, outline]));
  const live = new Set(scenes.map(planIdOf));
  const placeOf = (outlineId: string) => scenes.findIndex((scene) => planIdOf(scene) === outlineId);
  const sceneIdOf = (outlineId: string | null) => {
    const id = scenes.find((scene) => outlineId !== null && planIdOf(scene) === outlineId)?.id;
    return id === undefined ? {} : { sceneId: id };
  };
  /** Only a quiz of the plan whose evidence stands can be written again from its items. */
  const rewritten = (quizId: string) => {
    const binding = retainedBindingOf(quizId, plan);
    return planned.has(quizId) &&
      (binding ? isBindingCurrent(binding, evidence) : !owesBinding(quizId, plan))
      ? { rewriteOutlineId: quizId }
      : {};
  };

  const whole = new Set<string>();
  const shown = new Set<string>();
  const onStage = scenes.filter(isQuizScene).flatMap((scene): PlannerDefect[] => {
    const outlineId = planIdOf(scene);
    const binding = retainedBindingOf(outlineId, plan);
    const defect = {
      outlineId,
      ...(binding ? { objectiveRef: binding.objectiveRef, unitIds: unitsOf(binding) } : {}),
      ...(scene.id !== undefined ? { sceneId: scene.id } : {}),
      blocking: true,
    };
    if (!binding) {
      // The learner's questions of a bank quiz are the bank's, which no plan binds.
      if (isBankQuizScene(scene as { questionSource?: unknown })) {
        whole.add(outlineId);
        return [];
      }
      // An engine attempt owes no binding: it owes the exercises it was made for.
      if (!owesBinding(outlineId, plan)) {
        const found = attemptDefects(
          outlineId,
          readAttempt(planned.get(outlineId), questionsOf(scene), evidence),
          settled.reduce(
            (sum, entry) =>
              entry.outlineId === outlineId ? sum + entry.removedQuestions.length : sum,
            0,
          ),
        );
        if (found.every((entry) => !entry.blocking && entry.code === 'ATTEMPT_KEY_UNVERIFIED'))
          whole.add(outlineId);
        return found.map((entry) => ({ ...defect, ...rewritten(outlineId), ...entry }));
      }
      return [
        { ...defect, code: 'QUIZ_UNBOUND', message: `quiz ${outlineId} is bound to no book item` },
      ];
    }
    if (shown.has(outlineId))
      return [
        {
          ...defect,
          code: 'QUIZ_SECOND_SCENE',
          message: `quiz ${outlineId} is on the Stage more than once`,
        },
      ];
    shown.add(outlineId);
    const readings = readQuestions(binding, questionsOf(scene), evidence);
    if (!readings)
      return [
        {
          ...defect,
          code: 'QUIZ_EVIDENCE_CHANGED',
          message: `quiz ${outlineId} is bound to evidence the lesson no longer has as it was`,
        },
      ];
    const found = questionDefects(binding, readings, (index) =>
      wasAudited(questionsOf(scene)[index], scene.auditedQuestions),
    );
    if (found.every(({ blocking }) => blocking === false)) whole.add(outlineId);
    return found.map((entry) => ({
      ...defect,
      ...rewritten(outlineId),
      ...entry,
    }));
  });

  const absent = bindings
    .filter(({ outlineId }) => !shown.has(outlineId) && !unwritten.has(outlineId))
    .map((binding): PlannerDefect => {
      const { outlineId, objectiveRef } = binding;
      const recorded = dropped.has(outlineId);
      return {
        code: recorded ? 'QUIZ_DROPPED' : 'QUIZ_NOT_ON_STAGE',
        outlineId,
        objectiveRef,
        unitIds: unitsOf(binding),
        ...rewritten(outlineId),
        message: recorded
          ? `quiz ${outlineId} was dropped by the run, its key not verified: objective ${objectiveRef} is not assessed`
          : `quiz ${outlineId} is not in the lesson: objective ${objectiveRef} is not assessed`,
        blocking: !recorded,
      };
    });
  // An objective whose quiz the plan could not bind: one on the Stage is stated above.
  const answered = new Set([
    ...bindings.map(({ objectiveRef }) => objectiveRef),
    ...(record?.rejected ?? [])
      .filter(({ outlineId }) => live.has(outlineId))
      .map(({ objectiveRef }) => objectiveRef),
  ]);
  const unplanned = plan.learningObjectives
    .filter(({ objectiveRef }) => !answered.has(objectiveRef))
    .map(
      ({ objectiveRef }): PlannerDefect => ({
        code: 'QUIZ_NOT_PLANNED',
        outlineId: null,
        objectiveRef,
        message: `objective ${objectiveRef} has no quiz bound to the book`,
        blocking: true,
      }),
    );

  // An exercise that a board already set is not new when the quiz asks it.
  const shownBefore = bindings.flatMap((binding) => {
    const { outlineId: quizId, objectiveRef } = binding;
    return scenes.slice(0, Math.max(0, placeOf(quizId))).flatMap((scene) => {
      if (isQuizScene(scene)) return [];
      const outlineId = planIdOf(scene);
      return exercisesSetOn(binding, scene, planned.get(outlineId), evidence).map(
        (item): PlannerDefect => ({
          code: 'QUIZ_ITEM_SHOWN_BEFORE',
          outlineId,
          ...sceneIdOf(outlineId),
          objectiveRef,
          item,
          unitIds: item.unitIds,
          ...(planned.has(outlineId) ? { rewriteOutlineId: outlineId } : {}),
          message: `episode ${outlineId} sets ${nameOf(item)} before quiz ${quizId} asks it as new`,
          blocking: true,
        }),
      );
    });
  });

  // The learner tries a group's exercises before the lesson solves them. The engine made the
  // attempt when it put it in the plan, and it has to have made one for every group.
  const made = [
    ...outlines
      .filter(({ id, type }) => type === 'quiz' && !owesBinding(id, plan))
      .map(({ id }) => id),
    ...Object.entries(plan.mathPlannerCounts?.origins.inserted ?? {})
      .filter(([, source]) => source === 'attempt')
      .map(([id]) => id),
    ...groupsWithoutAttempt(outlines, plan.bookStructure, evidence.unitTexts).map(
      ({ id }) => `${id}${ATTEMPT_OUTLINE_SUFFIX}`,
    ),
  ];
  const attempts = [...new Set(made)].flatMap((outlineId): PlannerDefect[] => {
    const groupId = groupOf(outlineId);
    if (groupId === null || !live.has(groupId) || unwritten.has(outlineId)) return [];
    const isThere = live.has(outlineId);
    if (isThere && placeOf(outlineId) < placeOf(groupId)) return [];
    // Every question of it gave its answer away, so the run left it out and recorded that. It
    // stays out of every resume: blocked, the lesson could never go on (as a dropped quiz, A-32).
    if (!isThere && settled.some(({ dropped: left }) => left.includes(outlineId)))
      return [
        {
          code: 'ATTEMPT_DROPPED',
          outlineId,
          ...sceneIdOf(groupId),
          unitIds: (planned.get(groupId)?.sourceContentUnitIds ?? []).map(String),
          message: `the learner's attempt ${outlineId} was dropped by the run: each of its questions gave its answer away`,
          blocking: false,
        },
      ];
    return [
      {
        code: 'ATTEMPT_MISSING',
        outlineId,
        ...sceneIdOf(groupId),
        unitIds: (planned.get(groupId)?.sourceContentUnitIds ?? []).map(String),
        ...(!isThere && planned.has(outlineId) ? { rewriteOutlineId: outlineId } : {}),
        message: `the learner's attempt ${outlineId} is not before episode ${groupId}, which solves its exercises`,
        blocking: true,
      },
    ];
  });

  // A gate is judged once its episode is there, or is still to be written.
  const awaited = outlines.filter(
    ({ id, type }) => type === 'quiz' || live.has(id) || unwritten.has(id),
  );
  const gates = unresolvedGates(
    awaited,
    new Set([...whole, ...unwritten]),
    (quizId, episodeId) =>
      [quizId, episodeId].some((id) => placeOf(id) < 0) || placeOf(quizId) < placeOf(episodeId),
  ).map(
    ({ outlineId, quizId, reason }): PlannerDefect => ({
      code: 'QUIZ_GATE_NOT_DELIVERED',
      outlineId,
      ...sceneIdOf(outlineId),
      ...(reason === 'not_delivered' ? { ...rewritten(quizId), incompleteQuizId: quizId } : {}),
      message: `episode ${outlineId} waits for quiz ${quizId}, which ${
        reason === 'not_in_plan'
          ? 'is no quiz of the plan'
          : reason === 'not_before'
            ? 'comes after it'
            : 'the lesson does not deliver whole'
      }`,
      blocking: true,
    }),
  );

  const checks: readonly PrintedCheck[] = record?.embeddedHolds ?? [];
  const checkOf = (unitId: string, taskId: string) =>
    checks.find((check) => check.unitId === unitId && check.taskId === taskId);
  const turns: readonly CheckTurn[] = embeddedHoldRecords(
    outlines,
    scenes,
    checks,
    (unitId) => evidence.unitTexts.get(unitId),
    unwritten,
    evidence.guideItems,
  );
  const holds = turns.flatMap((turn): PlannerDefect[] => {
    const { unitId, taskId, outlineId, status, problem, unproved, revealedIn } = turn;
    const own = checkOf(unitId, taskId)?.own === true;
    const printed = `the book's own check ${taskId}, ${own ? 'of' : 'printed inside'} unit ${unitId}`;
    const defect = {
      outlineId,
      ...sceneIdOf(outlineId),
      unitIds: [unitId],
      ...(own ? { own: true as const } : {}),
    };
    if (status === 'not_held' && outlineId !== null && revealedIn !== undefined) {
      const at = placeOf(revealedIn);
      const isQuiz = at >= 0 && isQuizScene(scenes[at]!);
      return [
        {
          ...defect,
          code: 'EMBEDDED_CHECK_NOT_HELD',
          ...(problem ? { problem } : {}),
          taskId,
          revealedIn: {
            outlineId: revealedIn,
            ...sceneIdOf(revealedIn),
            ...(isQuiz ? { quiz: true as const } : {}),
            ...(turn.intermediate ? { intermediate: true as const } : {}),
            ahead: placeOf(outlineId) - at,
          },
          // The episode of the turn is right. Only the Scene that tells the answer can settle it.
          ...(turn.intermediate
            ? {}
            : isQuiz
              ? rewritten(revealedIn)
              : planned.has(revealedIn)
                ? { rewriteOutlineId: revealedIn }
                : {}),
          message: turn.intermediate
            ? 'Earlier worked example ' +
              revealedIn +
              ' reaches the equation of ' +
              printed +
              '. Review the overlap before submission'
            : `scene ${revealedIn} gives the answer of ${printed}, before the learner's turn on it in episode ${outlineId}`,
          blocking: true,
        },
      ];
    }
    if (status === 'not_held') {
      // A repeated attempt has to go and a wrong host has to change: writing that episode
      // again settles neither.
      const isRewritten = outlineId !== null && problem !== 'duplicate' && problem !== 'wrong_host';
      return [
        {
          ...defect,
          code: 'EMBEDDED_CHECK_NOT_HELD',
          ...(problem ? { problem } : {}),
          taskId,
          ...(isRewritten ? { rewriteOutlineId: outlineId } : {}),
          message: `the lesson does not hold ${printed}, as a turn of the learner (${problem ?? 'missing_pause'})`,
          blocking: true,
        },
      ];
    }
    if (unproved)
      return [
        {
          ...defect,
          code: 'PRINTED_CHECK_NOT_PROVED',
          message: `the lesson stops for the learner, and nothing proves that it stops on ${printed}`,
          blocking: false,
        },
      ];
    // The board says itself that it grades no answer of a check with its own episode
    // (`WHITEBOARD_UNGRADED_CHECK`).
    if (status === 'graded' || own) return [];
    return [
      {
        ...defect,
        code: 'EMBEDDED_CHECK_UNGRADED',
        message: `the lesson stops on ${printed}, and grades no answer`,
        blocking: false,
      },
    ];
  });
  // The figure of a check is judged with its turn, above. Where nothing proved the turn, or a
  // check with its own episode does not know its figures, nobody has judged it yet.
  const isJudged = (unitId: string, taskId: string | undefined) =>
    turns.some((turn) => {
      const check = checkOf(turn.unitId, turn.taskId);
      const own = check?.own === true;
      const isIt = taskId !== undefined ? turn.taskId === taskId : own && turn.unitId === unitId;
      return isIt && !turn.unproved && (!own || !!check?.figures?.length);
    });
  const blind = taskFigureRecords(outlines, scenes, record?.taskFigures ?? [], unwritten).filter(
    ({ shown, unitId, taskId, attempt }) => !shown && !(attempt && isJudged(unitId, taskId)),
  );
  const figures = [
    ...new Set(blind.map(({ outlineId, attempt }) => JSON.stringify([outlineId, attempt]))),
  ].map((key): PlannerDefect => {
    const [outlineId, attempt] = JSON.parse(key) as [string | null, boolean];
    const own = blind.filter((entry) => entry.outlineId === outlineId && entry.attempt === attempt);
    const unitIds = [...new Set(own.map(({ unitId }) => unitId))];
    // Neither the figure nor another drawing, on the board that certainly solves the task.
    const isBare =
      outlineId !== null && own.some(({ alternative, uncertain }) => !alternative && !uncertain);
    return {
      code: 'TASK_FIGURE_NOT_SHOWN',
      outlineId,
      ...sceneIdOf(outlineId),
      unitIds,
      ...(outlineId !== null ? { rewriteOutlineId: outlineId } : {}),
      message: `the lesson does not show the figure ${[...new Set(own.flatMap(({ missing }) => missing ?? []))].join(', ')} that ${attempt ? 'the check' : 'the task'} of unit ${unitIds.join(', ')} is set on`,
      ...(attempt ? {} : { example: true as const }),
      // The learner cannot work a check without it. An example is explained by the teacher: when
      // its board draws something in the figure's place, a person looks whether it will do.
      blocking: attempt || isBare,
    };
  });

  // An application asked before its skill is taught. Submit's book rules say that a section has
  // no slide or stands out of order. This says what it costs the quiz, so that a change of the
  // lesson is judged by it before Submit.
  const untaught = bindings.flatMap((binding): PlannerDefect[] => {
    const { outlineId, objectiveRef } = binding;
    const at = placeOf(outlineId);
    if (at < 0 || !isBindingCurrent(binding, evidence)) return [];
    const before = scenes.slice(0, at);
    return untaughtBefore(
      binding,
      before,
      record?.exampleUnitIds,
      planned,
      unwritten,
      evidence,
      String(writtenQuestion(questionsOf(scenes[at]!)[0]).question ?? ''),
    ).map((unitIds) => {
      // An episode of the plan that is not in the lesson can be written. No writing settles
      // one that was moved.
      const gone = outlines.find(
        (entry) =>
          teaches(entry) &&
          citedBy(entry).some((unitId) => unitIds.includes(unitId)) &&
          !live.has(entry.id),
      );
      return {
        code: 'QUIZ_BEFORE_TEACHING',
        outlineId,
        ...sceneIdOf(outlineId),
        objectiveRef,
        unitIds,
        ...(gone ? { rewriteOutlineId: gone.id } : {}),
        message: `quiz ${outlineId} asks what unit(s) ${unitIds.join(', ')} teach, and no episode before it teaches that`,
        blocking: true,
      };
    });
  });

  const issued = issuedReferencesOf(record);
  const exposed = scenes.flatMap((scene) => {
    const outlineId = planIdOf(scene);
    return shownReferences(scene, issued).map(
      (path): PlannerDefect => ({
        code: 'PRIVATE_REFERENCE_SHOWN',
        outlineId,
        ...(scene.id !== undefined ? { sceneId: scene.id } : {}),
        ...(isQuizScene(scene)
          ? rewritten(outlineId)
          : planned.has(outlineId)
            ? { rewriteOutlineId: outlineId }
            : {}),
        message: `scene ${outlineId} shows a private reference of the lesson in ${path}`,
        blocking: true,
      }),
    );
  });
  // Without it nobody knows which pauses and pictures are owed, so none is known to be there.
  const unknown: PlannerDefect[] = dutiesStand(record)
    ? []
    : [
        {
          code: 'LESSON_RECORD_CHANGED',
          outlineId: null,
          message: 'the record of the checks and figures the lesson owes is missing or was changed',
          blocking: true,
        },
      ];
  if (plan.mathSourceReview?.pendingUnitIds.length) {
    unknown.push({
      code: 'MATH_SOURCE_REVIEW',
      outlineId: null,
      unitIds: plan.mathSourceReview.pendingUnitIds,
      message: 'The source still has unresolved questions or diagrams.',
      blocking: true,
    });
  }
  return [
    ...onStage,
    ...absent,
    ...unplanned,
    ...shownBefore,
    ...attempts,
    ...gates,
    ...holds,
    ...figures,
    ...untaught,
    ...exposed,
    ...unknown,
  ];
}

/**
 * The defects a lesson has after a change and did not have before it, by what they are about:
 * a quiz that loses another question is worse, though it was short already.
 *
 * Of the Scenes that give away the answer of a check, only the first is said, and only once the
 * turn itself is right. So one that shows when the turn, or a Scene before it, was put right was
 * there already. One further ahead than the one before it is new.
 */
export function addedDefects(
  before: readonly PlannerDefect[],
  after: readonly PlannerDefect[],
): PlannerDefect[] {
  const keyOf = ({ code, outlineId, objectiveRef, item, message }: PlannerDefect) =>
    JSON.stringify([
      code,
      outlineId,
      objectiveRef,
      item?.ref,
      // The place of a reference moves with every question or step put before it.
      code === 'PRIVATE_REFERENCE_SHOWN' ? '' : message,
    ]);
  const hidBefore = (old: PlannerDefect, { code, outlineId, taskId, revealedIn }: PlannerDefect) =>
    revealedIn !== undefined &&
    old.code === code &&
    old.outlineId === outlineId &&
    old.taskId === taskId &&
    (old.revealedIn === undefined || revealedIn.ahead <= old.revealedIn.ahead);
  const had = before.map((defect) => ({ defect, key: keyOf(defect) }));
  return after.filter((defect) => {
    const key = keyOf(defect);
    const same = had.findIndex((old) => old.key === key);
    const at = same >= 0 ? same : had.findIndex((old) => hidBefore(old.defect, defect));
    if (at >= 0) had.splice(at, 1);
    return at < 0;
  });
}

// ── The same judgement after the run ────────────────────────────────────────────────

/** A saved lesson, as its Stage holds it now. */
export interface PlannerStage {
  outline:
    | { outlines?: readonly SceneOutline[]; sourceVisuals?: SourceVisualManifestEntry[] }
    | null
    | undefined;
  /** The Stage's language. */
  language: string | null | undefined;
}

/**
 * The judgement of a finished V3 version, for the review and Submit: its evidence is read once
 * from what the producing attempt retained, and any state of its Scenes is judged with it.
 */
export async function readPlannerJudge(
  db: Queryable,
  version: { id: string; tenantId: string; teachingModel: TeachingModelLineage },
  snapshot: GenerationInputSnapshot,
  retainedUnits: Parameters<typeof readPlannerEvidence>[1]['retainedUnits'],
  { outline, language }: PlannerStage,
): Promise<{
  evidence: AssessmentEvidence;
  defectsOf: (scenes: readonly AppScene[], plan?: PlannerStage['outline']) => PlannerDefect[];
}> {
  // The producing attempt's own record of the quizzes it dropped (`droppedCheckQuizzes`).
  const { droppedCheckQuizzes } = snapshot as { droppedCheckQuizzes?: { outlineId?: string }[] };
  const droppedQuizIds = new Set(
    (droppedCheckQuizzes ?? []).flatMap(({ outlineId }) => outlineId ?? []),
  );
  const evidence = await readPlannerEvidence(db, {
    version,
    snapshot,
    retainedUnits,
    language,
    visuals: outline?.sourceVisuals ?? [],
  });
  return {
    evidence,
    defectsOf: (scenes, plan = outline) => {
      const findings = plannerDefects({
        plan: snapshot,
        outlines: plan?.outlines ?? [],
        scenes: orderedScenes(scenes),
        evidence,
        droppedQuizIds,
      });
      return scenes.some(scene => scene.type === 'whiteboard-episode')
        ? teacherPlannerFindings(findings) : findings;
    },
  };
}

/**
 * What does not block, a warning a group: the same thing about the same plan entry is one
 * warning, so that accepting it never covers another one that looks the same.
 */
export function plannerWarningGroupsOf(defects: readonly PlannerDefect[]): PlannerDefect[][] {
  const groups = new Map<string, PlannerDefect[]>();
  for (const defect of defects) {
    if (defect.blocking) continue;
    const key = JSON.stringify([defect.code, defect.outlineId, defect.objectiveRef]);
    groups.set(key, [...(groups.get(key) ?? []), defect]);
  }
  return [...groups.values()];
}

/** What a person reads of the defects of one Scene, or of one quiz the lesson does not have. */
export interface PlannerStatement {
  /** The Scene it is about, or `''` when the lesson has none. */
  sceneId: string;
  unitId: string;
  text: string;
  /** The bound items it names, in the book's words. Empty when they are not given. */
  items: string[];
  blocking: boolean;
  /** Writing its own Scene again from the plan settles it. */
  rewritable: boolean;
}

/** Codes one statement puts together: the questions of one quiz, or of one attempt. */
const QUESTION_CODES: ReadonlySet<PlannerDefectCode> = new Set([
  'QUIZ_ITEM_MISSING',
  'QUIZ_ITEM_MISKEYED',
  'QUIZ_QUESTION_REWORDED',
  'QUIZ_EXPLANATION_CONTRADICTS',
  'QUIZ_CHECK_OUTDATED',
  'QUIZ_QUESTION_REPEATED',
  'QUIZ_QUESTION_FOREIGN',
  'QUIZ_OUT_OF_ORDER',
  'ATTEMPT_QUESTION_MISSING',
  'ATTEMPT_KEY_UNVERIFIED',
  'ATTEMPT_OTHER_ITEM',
]);

/** The check as a person knows it: with a slide of its own, or printed inside an example. */
const checkNamed = (own: boolean) =>
  own ? 'سؤال «تحقق من فهمك»' : 'سؤال «تحقق من فهمك» المطبوع داخل المثال';

/** What a person reads of a check that the learner does not get as a turn. */
function unheld(problem: EmbeddedHoldProblem, own: boolean): string {
  const check = checkNamed(own);
  const said: Record<EmbeddedHoldProblem, string> = {
    missing_pause: `لا تتوقف ليحاول الطالب ${check} قبل حله.`,
    revealed_early: `تكشف حل ${check} قبل أن يحاوله الطالب.`,
    wrong_task: `لا تعرض ${check} كاملًا عند وقفة الطالب.`,
    wrong_host: own
      ? 'ليست الشريحة المخصصة لسؤال «تحقق من فهمك» الذي توقفت عنده.'
      : 'ليس فيها سؤال «تحقق من فهمك»، وهو مطبوع داخل المثال الذي تشرحه.',
    duplicate: own
      ? 'تكرر محاولة سؤال «تحقق من فهمك» الموجودة في شريحته.'
      : 'تكرر محاولة سؤال «تحقق من فهمك» الموجودة في شريحة المثال نفسه.',
    figure_not_shown: `تتوقف عند ${check} من غير عرض شكله.`,
    solution_missing: `تتوقف عند ${check} ولا تصل بعد المحاولة إلى حله الصحيح.`,
  };
  return said[problem];
}

/**
 * The defects in a person's words: one statement for the questions of a quiz, one for anything
 * else. `printed` gives a bound item in the book's words, where a person may read them. Without
 * it the items are only counted.
 */
export function plannerStatementsOf(
  defects: readonly PlannerDefect[],
  scenes: readonly Pick<AppScene, 'id' | 'order' | 'title'>[],
  objectives: GenerationInputSnapshot['learningObjectives'],
  printed?: (item: BoundAssessment) => string,
): PlannerStatement[] {
  const positions = scenePlayPositions(scenes);
  const groups = new Map<string, PlannerDefect[]>();
  defects.forEach((defect, index) => {
    const key = QUESTION_CODES.has(defect.code)
      ? `quiz ${defect.outlineId}`
      : defect.code === 'PRIVATE_REFERENCE_SHOWN'
        ? `reference ${defect.outlineId}`
        : `${index}`;
    groups.set(key, [...(groups.get(key) ?? []), defect]);
  });
  return [...groups.values()].map((group): PlannerStatement => {
    const [first] = group;
    const { code, sceneId = '', objectiveRef, unitIds, item, own = false } = first!;
    const scene = scenes.find(({ id }) => id === sceneId);
    const named = (kind: string, of = scene) =>
      of ? `${kind} ${positions.get(of.id) ?? of.order}: «${of.title ?? ''}»` : kind;
    const { revealedIn } = first!;
    const teller = revealedIn && scenes.find(({ id }) => id === revealedIn.sceneId);
    /** The Scene that gives the answer of a check away before its turn. */
    const told = teller
      ? named(revealedIn.quiz ? 'الاختبار' : 'الشريحة', teller)
      : 'جزء سابق من الدرس';
    const quiz = named('الاختبار');
    const episode = named('الشريحة');
    const objective =
      objectives.find((entry) => entry.objectiveRef === objectiveRef)?.snapshot.statement ?? '';
    const itemsOf = (only: PlannerDefectCode) =>
      group.flatMap((defect) => (defect.code === only && defect.item ? [defect.item] : []));
    const listed = (items: readonly BoundAssessment[]) =>
      printed ? items.map((item) => `«${printed(item)}»`).join('، ') : `${items.length}`;
    const missing = itemsOf('QUIZ_ITEM_MISSING');
    const miskeyed = itemsOf('QUIZ_ITEM_MISKEYED');
    const reworded = itemsOf('QUIZ_QUESTION_REWORDED');
    const contradicted = itemsOf('QUIZ_EXPLANATION_CONTRADICTS');
    const outdated = group.filter((defect) => defect.code === 'QUIZ_CHECK_OUTDATED').length;
    const extra = group.filter((defect) =>
      ['QUIZ_QUESTION_REPEATED', 'QUIZ_QUESTION_FOREIGN'].includes(defect.code),
    ).length;
    const reordered = group.some((defect) => defect.code === 'QUIZ_OUT_OF_ORDER');
    const lost = group.filter((defect) => defect.code === 'ATTEMPT_QUESTION_MISSING').length;
    const others = group.filter((defect) => defect.code === 'ATTEMPT_OTHER_ITEM').length;
    const questions = [
      group.some(({ code }) => code === 'ATTEMPT_KEY_UNVERIFIED') &&
        `${quiz} فيه تمرين لم نتحقق من إجابته أو شرحه من الدليل. راجع السؤال والإجابة والشرح قبل اعتمادها.`,
      missing.length > 0 &&
        (printed
          ? `${quiz} لا يسأل عن ما يطبعه الكتاب: ${listed(missing)}.`
          : `${quiz} ينقصه من الأسئلة المحددة له: ${listed(missing)}.`),
      miskeyed.length > 0 &&
        `${quiz} يصحّح بإجابة غير الإجابة المعتمدة في الأسئلة: ${listed(miskeyed)}.`,
      reworded.length > 0 && `${quiz} يعرض بغير نص الكتاب المعتمد الأسئلة: ${listed(reworded)}.`,
      contradicted.length > 0 &&
        `${quiz} فيه شرح أو خيار يناقض السؤال أو إجابته المعتمدة في الأسئلة: ${listed(contradicted)}.`,
      outdated > 0 && `${quiz} فيه ${outdated} من الأسئلة بلا تحقق مطابق لنصها وإجاباتها الحالية.`,
      extra > 0 && `${quiz} فيه ${extra} من الأسئلة ليست من الأسئلة المحددة له.`,
      reordered && `${quiz} يسأل الأسئلة المحددة له بترتيب آخر.`,
      lost > 0 && `${quiz} ينقصه ${lost} من أسئلة التمارين التي تُحل بعده.`,
      others > 0 && `${quiz} فيه ${others} من الأسئلة عن تمارين غير التي تُحل بعده.`,
    ]
      .filter(Boolean)
      .join(' ');
    const said: Record<PlannerDefectCode, string> = {
      QUIZ_ITEM_MISSING: questions,
      QUIZ_ITEM_MISKEYED: questions,
      QUIZ_QUESTION_REWORDED: questions,
      QUIZ_EXPLANATION_CONTRADICTS: questions,
      QUIZ_CHECK_OUTDATED: questions,
      QUIZ_QUESTION_REPEATED: questions,
      QUIZ_QUESTION_FOREIGN: questions,
      QUIZ_OUT_OF_ORDER: questions,
      ATTEMPT_QUESTION_MISSING: questions,
      ATTEMPT_KEY_UNVERIFIED: questions,
      ATTEMPT_OTHER_ITEM: questions,
      QUIZ_QUESTION_NOT_PROVED: `${quiz} فيه سؤال لم تتأكد مطابقته لنص الكتاب، وإجابته لا تخالفه. راجع السؤال وإجابته.`,
      ATTEMPT_MISSING: `${episode} تحل تمارين لم تُطلب من الطالب قبلها في اختبار «جرّب بنفسك».`,
      ATTEMPT_DROPPED: `${episode} تحل تمارين لم يحاولها الطالب قبلها: كل أسئلة «جرّب بنفسك» كشفت إجابتها وقت التوليد فلم تُضف.`,
      QUIZ_ITEM_SHOWN_BEFORE: `${episode} تعرض ${printed && item ? `التمرين «${printed(item)}»` : 'تمرينًا'} قبل أن يسأله اختبار الهدف على أنه جديد.`,
      QUIZ_BEFORE_TEACHING: `${quiz} يسأل عن مهارة أو فكرة لا تشرحها أي شريحة قبله. ضع شريحة شرحها قبل الاختبار.`,
      PRIVATE_REFERENCE_SHOWN: `${episode} يظهر فيها رمز داخلي من خطة الدرس لا يراه الطالب.`,
      QUIZ_NOT_PLANNED: `لا يوجد في الدرس اختبار مربوط بالكتاب لهذا الهدف: «${objective}».`,
      QUIZ_NOT_ON_STAGE: `لا يوجد في الدرس الاختبار المخطط له لهذا الهدف: «${objective}».`,
      QUIZ_DROPPED: `لا يوجد اختبار لهذا الهدف: «${objective}». لم تتأكد إجابته وقت التوليد فلم يُضف، والهدف غير مُقيَّم.`,
      QUIZ_UNBOUND: `${quiz} غير مربوط بأسئلة محددة من الكتاب، فلا يمكن التحقق منه.`,
      QUIZ_SECOND_SCENE: `${quiz} مكرر: خطة الدرس فيها اختبار واحد بهذه الأسئلة.`,
      QUIZ_EVIDENCE_CHANGED: `${quiz} مربوط بأسئلة تغيّر نصها أو إجابتها المعتمدة، فلا يمكن التحقق منه.`,
      QUIZ_GATE_NOT_DELIVERED: `${episode} تنتظر اختبارًا لا يصل إلى الطالب كاملًا قبلها.`,
      EMBEDDED_CHECK_NOT_HELD: revealedIn?.intermediate
        ? 'تظهر معادلة السؤال ضمن خطوات مثال آخر في ' +
          told +
          '. راجع الخطوات وعدّلها حتى لا يرى الطالب الحل قبل المحاولة.'
        : revealedIn
          ? `${episode} فيها ${checkNamed(own)}، لكن حله يظهر للطالب قبلها في ${told}. التعديل مطلوب هناك.`
          : `${episode} ${unheld(first!.problem ?? 'missing_pause', own)}`,
      EMBEDDED_CHECK_UNGRADED: `${episode} تتوقف عند ${checkNamed(own)} من غير تصحيح إجابة الطالب.`,
      PRINTED_CHECK_NOT_PROVED: `${episode} تتوقف ليحاول الطالب، ولم يتأكد أن المعروض عند الوقفة هو ${checkNamed(own)} كما في الكتاب. راجعها.`,
      TASK_FIGURE_NOT_SHOWN: !first!.example
        ? `${episode} لا تعرض شكل الكتاب الذي يحتاجه الطالب وهو يحاول سؤال «تحقق من فهمك».`
        : first!.blocking
          ? `${episode} لا تعرض شكل الكتاب الذي تعتمد عليه المسألة ولا رسمًا بديلًا له.`
          : // One drawing stands for every task of its board, so nobody knows whose it is.
            `${episode} لا تعرض شكل الكتاب الذي تعتمد عليه المسألة. راجع ما تعرضه مكانه لكل مسألة فيها على حدة.`,
      MATH_SOURCE_REVIEW:
        'بعض أسئلة الدرس أو رسومها في انتظار مراجعة المصدر. راجع السؤال والرسم ومحاولة الطالب قبل النشر.',
      LESSON_RECORD_CHANGED:
        'سجل أسئلة «تحقق من فهمك» وأشكال الكتاب المطلوبة في الدرس ناقص أو تغيّر، فلا يمكن التحقق منها.',
    };
    return {
      sceneId,
      unitId: unitIds?.[0] ?? '',
      text: said[code],
      items: printed ? [...missing, ...miskeyed, ...reworded, ...contradicted].map(printed) : [],
      blocking: group.some((defect) => defect.blocking),
      // The order alone is not in what a quiz is written from, so a new writing proves nothing.
      rewritable:
        [missing, miskeyed, reworded, contradicted].flat().length + outdated + extra > 0 &&
        group.every(({ rewriteOutlineId }) => rewriteOutlineId !== undefined),
    };
  });
}
