/**
 * Global Teaching Performance DG2-WP1 T1: the one fixture lesson the effective-instruction
 * inventory renders for every Teaching Model version × subject. Test-time only.
 *
 * What is a FIXTURE here and what is real:
 * - Fixture (data the Backend or the book owns): the lesson item, its objectives, the book
 *   map, the unit texts, the plan the planner would return, and the Teaching Model Flow.
 *   The Flow comes from `subject-teaching-skills-fixtures.ts` (`g5V8Flow` / `g5V9Flow`, the
 *   mirror of Kafuo's `teaching_model_flows/g5_v2.py` policies and the subject Skill
 *   projection). Its instruction strings are placeholders: the Flow TEXT is Backend-owned
 *   and is guarded by the Backend's own flow tests, not by this inventory.
 * - Real (Teaching Engine bytes): every prompt the inventory records is rendered by the
 *   Teaching Engine's own builders from these inputs.
 */
import { isBoardV16Model } from '@/lib/server/teaching-package/book-coverage';
import type { KafuoBookStructure, TeachingFlowEntry } from '@/lib/types/teaching-package';

import matrixJson from '../../fixtures/version-subject-matrix.v1.json';
import { g5V8Flow, g5V9Flow, SHARED_FIXTURE } from '../subject-teaching-skills-fixtures';

interface VersionSubjectMatrix {
  versions: string[];
  subjects: string[];
  switches: Record<string, string[]>;
}

/**
 * The axes come from the DG1-WP4 shared matrix (mirrored byte-identical in the Backend), so
 * the inventory never keeps its own version or subject list. Its `versions` are exactly the
 * Backend's `PRODUCTION_TEACHING_FLOWS` (g5.v1–g5.v14): every one is still routed.
 */
export const SHARED_MATRIX = matrixJson as unknown as VersionSubjectMatrix;

/** The language every Kafuo lesson in the inventory is taught in. */
export const LESSON_LANGUAGE = 'ar';

/** The subject Skill a version-9-or-later Flow carries (shared fixture), or null. */
export function subjectSkillOf(subject: string) {
  return SHARED_FIXTURE.skills[subject] ?? null;
}

/** The Flow Kafuo sends: g5.v8 policies; g5.v9 and later add the subject Skill. */
export function flowFor(version: string, subject: string): TeachingFlowEntry[] {
  return SHARED_MATRIX.switches.subjectSkill!.includes(version) ? g5V9Flow(subject) : g5V8Flow();
}

export const UNIT = {
  keyConcept: '6807',
  example: '6808',
  check: '6809',
  exercise: '6810',
  exercise2: '6811',
} as const;

/** The g5.v7+ book map (a lesson-187-shaped science/maths map: concept, example, check, exercises). */
export const BOOK: KafuoBookStructure = {
  templateVersionId: 'science_concepts_v1',
  rules: [
    { kind: 'KEY_CONCEPT', element: 'key_concept', required: true },
    { kind: 'EXAMPLE', element: 'worked_example', required: true },
    { kind: 'CHECK', element: 'try_it', required: true },
    { kind: 'PRACTICE', element: 'exercise', required: false },
  ],
  exercisePolicy: { minExercises: 1, maxExercises: 2, minExerciseSlides: 1, maxExerciseSlides: 1 },
  units: [
    {
      contentUnitId: UNIT.keyConcept,
      kind: 'KEY_CONCEPT',
      element: 'key_concept',
      partIndex: 1,
      required: true,
    },
    {
      contentUnitId: UNIT.example,
      kind: 'EXAMPLE',
      element: 'worked_example',
      partIndex: 1,
      required: true,
    },
    {
      contentUnitId: UNIT.check,
      kind: 'CHECK',
      element: 'try_it',
      partIndex: 1,
      pairedExampleUnitId: UNIT.example,
      required: true,
    },
    {
      contentUnitId: UNIT.exercise,
      kind: 'PRACTICE',
      element: 'exercise',
      partIndex: 1,
      pairedExampleUnitId: UNIT.example,
      required: false,
    },
    {
      contentUnitId: UNIT.exercise2,
      kind: 'PRACTICE',
      element: 'exercise',
      partIndex: 1,
      pairedExampleUnitId: UNIT.example,
      required: false,
    },
  ],
};

/** The approved unit texts (neutral Arabic; the same for every subject on purpose). */
export const UNIT_TEXTS: Record<string, string> = {
  [UNIT.keyConcept]: 'المفهوم الأساسي: التغير هو الفرق بين القيمة النهائية والقيمة الابتدائية.',
  [UNIT.example]: 'مثال ١: إذا كانت القيمة الابتدائية ٤ والقيمة النهائية ٩ فإن التغير ٥.',
  [UNIT.check]: 'تحقق من فهمك: ١أ) القيمة الابتدائية ٣ والنهائية ١٠، أوجد التغير.',
  [UNIT.exercise]: 'تدرب: ١) القيمة الابتدائية ٢ والنهائية ٧، أوجد التغير.',
  [UNIT.exercise2]: 'تدرب: ٢) القيمة الابتدائية ٦ والنهائية ١١، أوجد التغير.',
};

/** The normalized source as the planner reads it: one `[[CONTENT_UNIT]]` marker per unit. */
export const SOURCE_TEXT = Object.entries(UNIT_TEXTS)
  .map(([id, text]) => `[[CONTENT_UNIT id=${id}]]\n${text}`)
  .join('\n\n');

export const LEARNING_ITEM = {
  type: 'lesson',
  id: '9001',
  title: 'التغير بين قيمتين',
  lessonId: '9002',
  unit: { id: '90', title: 'الوحدة التجريبية' },
  language: LESSON_LANGUAGE,
  curriculum: { id: '1', name: 'المنهج' },
  curriculumVersion: { id: '2', versionLabel: '2026' },
  estimatedMinutes: 45,
};

export const LEARNING_OBJECTIVES = [
  { objectiveRef: '501', snapshot: { statement: 'Find the change between two values' } },
];

/** Flow indexes of `g5V8Flow` / `g5V9Flow`. */
const OPENER = 0;
const MAP = 1;
const OBJECTIVE = 2;
const QUIZ = 3;

/** The planner's tiered help for a check or practice slide (`SceneOutline.assistancePlan`). */
const ASSISTANCE_PLAN = {
  hint: 'Point to the final value first.',
  help: 'Subtract the initial value from the final value.',
  explanation: 'The change is the final value minus the initial value.',
};

const FEYNMAN = { skillId: 'feynman-learning', version: 'v2' };
const UBD = { skillId: 'understanding-by-design', version: 'v1' };

/** One planned scene of the fixture lesson, keyed by the recipient role it exercises. */
export interface FixtureOutlineSpec {
  role: string;
  outline: Record<string, unknown>;
}

/**
 * The plan the planner "returned": one scene per narration/canvas role the g5 lessons use.
 * Titles are unique tokens, so a captured prompt is matched to its scene by its title.
 */
export function fixtureOutlines(version: string, subject: string): FixtureOutlineSpec[] {
  const subjectSkill = SHARED_MATRIX.switches.subjectSkill!.includes(version)
    ? subjectSkillOf(subject)
    : null;
  const objectivePrimary = subjectSkill ?? UBD;
  const slide = (
    order: number,
    role: string,
    flowIndex: number,
    stageKey: string,
    fields: Record<string, unknown>,
    primary: { skillId: string; version: string },
  ): FixtureOutlineSpec => ({
    role,
    outline: {
      id: `inv-o${order}`,
      type: 'slide',
      slideType: 'content',
      title: `مشهد-${order}`,
      description: `خطة المشهد ${order} (${role}).`,
      keyPoints: [`النقطة الأولى للمشهد ${order}`, `النقطة الثانية للمشهد ${order}`],
      order,
      teachingStage: { key: stageKey, flowIndex },
      teachingSkills: { classification: 'instructional', primary },
      ...fields,
    },
  });
  // Owner, 7 Dec 2026: on the checked board (g5.v16 board subjects) the planner decides
  // which slides are taught on the whiteboard. The fixture plan chooses it on the three
  // board scenes (3, 4, 6); every other version × subject keeps the plan byte for byte.
  const BOARD_PLANNED_ROLES = ['explanation-definition', 'worked-example', 'check-solution'];
  const boardPlanned = (specs: FixtureOutlineSpec[]): FixtureOutlineSpec[] =>
    isBoardV16Model({ key: 'g5', version }, subject)
      ? specs.map((spec) =>
          BOARD_PLANNED_ROLES.includes(spec.role)
            ? {
                ...spec,
                outline: {
                  ...spec.outline,
                  description: `${String(spec.outline.description)} [board: خطوات المثال]`,
                },
              }
            : spec,
        )
      : specs;
  return boardPlanned([
    slide(1, 'orientation', OPENER, 'lesson_opener', { contentRole: 'orientation' }, UBD),
    slide(
      2,
      'learning-map',
      MAP,
      'lesson_learning_map',
      { contentRole: 'orientation', sourceContentUnitIds: [UNIT.keyConcept] },
      UBD,
    ),
    slide(
      3,
      'explanation-definition',
      OBJECTIVE,
      'outcome_visual_explanations',
      {
        contentRole: 'explanation',
        contentKind: 'definition',
        sourceContentUnitIds: [UNIT.keyConcept],
      },
      objectivePrimary,
    ),
    slide(
      4,
      'worked-example',
      OBJECTIVE,
      'outcome_visual_explanations',
      { contentRole: 'worked_example', sourceContentUnitIds: [UNIT.example] },
      objectivePrimary,
    ),
    slide(
      5,
      'check-understanding',
      OBJECTIVE,
      'outcome_visual_explanations',
      {
        contentRole: 'check_understanding',
        sourceContentUnitIds: [UNIT.check],
        assistancePlan: ASSISTANCE_PLAN,
      },
      objectivePrimary,
    ),
    slide(
      6,
      'check-solution',
      OBJECTIVE,
      'outcome_visual_explanations',
      { contentRole: 'worked_example', sourceContentUnitIds: [UNIT.check] },
      objectivePrimary,
    ),
    slide(
      7,
      'practice-guided',
      OBJECTIVE,
      'outcome_visual_explanations',
      {
        contentRole: 'practice',
        contentKind: 'guided',
        sourceContentUnitIds: [UNIT.exercise, UNIT.exercise2],
        assistancePlan: ASSISTANCE_PLAN,
      },
      objectivePrimary,
    ),
    slide(
      8,
      'summary',
      OBJECTIVE,
      'outcome_visual_explanations',
      { contentRole: 'summary', sourceContentUnitIds: [UNIT.keyConcept] },
      objectivePrimary,
    ),
    {
      role: 'quiz',
      outline: {
        id: 'inv-o9',
        type: 'quiz',
        title: 'مشهد-9',
        description: 'اختبار قصير على المفهوم.',
        keyPoints: ['التغير = النهائية - الابتدائية'],
        order: 9,
        teachingStage: { key: 'outcome_check_understanding', flowIndex: QUIZ },
        teachingSkills: { classification: 'instructional', primary: FEYNMAN },
        sourceContentUnitIds: [UNIT.keyConcept],
        quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
      },
    },
  ]);
}

/** The plan of the ungoverned (non-Kafuo) generation path: no Flow, no Skills. */
export function ungovernedOutlines(): FixtureOutlineSpec[] {
  return fixtureOutlines('g5.v1', 'MATH').map(({ role, outline }) => {
    const { teachingStage: _stage, teachingSkills: _skills, ...rest } = outline;
    return { role, outline: rest };
  });
}
