/**
 * Hand-built data for the mathematics Planner V3 pair. It proves the contract only: no value
 * here comes from a real lesson, and it says nothing about what a model would plan.
 */
import {
  MATH_PLANNER_GUIDANCE_FLAGS,
  type MathPlannerExerciseGroup,
  type MathPlannerGuidance,
  type MathPlannerTail,
  type MathPlannerUnit,
  type MathPlannerV3Input,
  type OutlineGenerationOptions,
  type PdfImage,
  type SceneOutline,
  type TeachingFlowEntry,
} from '@openmaic/generation';

export const V3_DIRECTIVE = 'DIRECTIVE-ONLY-ONCE اشرح باللهجة السعودية وحافظ على رموز الكتاب.';
export const LEGACY_REQUIREMENT = 'LEGACY-REQUIREMENT plan at most 30 scenes';
export const LEGACY_FLOW_PROSE = 'LEGACY-FLOW-PROSE state the idea within the first minute';

const ref = (skillId: string, version = 'v1') => ({ skillId, version });
const mathematics = ref('mathematics-academic-teaching', 'v6');

/** The position policies of g5.v16, for `objectives` objectives. */
export function v3Flow(objectives: number): TeachingFlowEntry[] {
  const opener: TeachingFlowEntry = {
    stage: 'lesson_opener',
    instructions: LEGACY_FLOW_PROSE,
    skillPolicy: {
      allowed: [ref('understanding-by-design'), ref('learning-to-learn')],
      required: [],
      preferred: [],
      combinationRestrictions: [],
    },
    scenePolicy: {
      sceneTypes: ['slide'],
      slideTypes: ['cover'],
      contentRoles: ['orientation'],
      visual: 'required',
      cardinality: 'exactly_one',
    },
  };
  const teaching: TeachingFlowEntry = {
    stage: 'outcome_visual_explanations',
    instructions: LEGACY_FLOW_PROSE,
    skillPolicy: {
      allowed: [ref('understanding-by-design'), mathematics],
      required: [{ skill: mathematics, scope: 'every_instructional_scene', role: 'primary' }],
      preferred: [ref('understanding-by-design')],
      combinationRestrictions: [],
    },
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: [
        'explanation',
        'procedure',
        'worked_example',
        'example',
        'activity',
        'check_understanding',
        'summary',
      ],
      visual: 'source_grounded',
      cardinality: 'one_or_more',
    },
  };
  const check: TeachingFlowEntry = {
    stage: 'outcome_check_understanding',
    instructions: LEGACY_FLOW_PROSE,
    skillPolicy: {
      allowed: [ref('feynman-learning', 'v2')],
      required: [],
      preferred: [ref('feynman-learning', 'v2')],
      combinationRestrictions: [],
    },
    scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
  };
  return [opener, ...Array.from({ length: objectives }, () => [teaching, check]).flat()];
}

export function guidance(...on: string[]): MathPlannerGuidance {
  return Object.fromEntries(
    MATH_PLANNER_GUIDANCE_FLAGS.map((flag) => [flag, on.includes(flag)]),
  ) as MathPlannerGuidance;
}

const marker = (id: string, order: number, body: string) =>
  `[[CONTENT_UNIT id=${id} order=${order} role=INSTRUCTIONAL]]\n${body}\n[[/CONTENT_UNIT]]`;

export interface V3FixtureShape {
  objectives?: number;
  /** `none`, one group or two, and where they stand beside the summary. */
  groups?: 0 | 1 | 2;
  tail?: MathPlannerTail;
  guide?: boolean;
  level?: string;
}

export function v3Input(shape: V3FixtureShape = {}): MathPlannerV3Input {
  const objectives = shape.objectives ?? 2;
  const groupCount = shape.groups ?? 1;
  const units: MathPlannerUnit[] = [];
  const source: string[] = [];
  let order = 0;
  const add = (unit: Omit<MathPlannerUnit, 'order'>, body: string) => {
    order += 1;
    units.push({ ...unit, order });
    source.push(marker(unit.id, order, body));
  };
  for (let n = 1; n <= objectives; n += 1) {
    const own = { part: n, objectiveRef: `lo-${n}`, required: true };
    add(
      {
        ...own,
        id: `idea-${n}`,
        element: 'key_concept',
        assignedRole: 'explanation',
        participation: 'none',
        figureIds: n === 1 ? ['src-1', 'src-2'] : [],
      },
      `الفكرة ${n}: نص المفهوم.`,
    );
    add(
      {
        ...own,
        id: `check-${n}`,
        element: 'try_it',
        assignedRole: 'worked_example',
        participation: 'required_attempt',
        items: ['1A', '1B'],
        figureIds: [],
      },
      `تحقق من فهمك ${n}: أوجد القيمة.`,
    );
  }
  const groups: MathPlannerExerciseGroup[] = [];
  for (let n = 1; n <= groupCount; n += 1) {
    add(
      {
        id: `exercise-${n}`,
        part: objectives,
        objectiveRef: `lo-${objectives}`,
        element: 'exercise',
        required: true,
        assignedRole: 'worked_example',
        participation: 'engine_attempt',
        group: n,
        figureIds: [],
      },
      `${n}) أوجد الحد التالي.`,
    );
    groups.push({
      order: n,
      title: n === 1 ? 'حل التمرين ١' : 'حل التمرين ٢',
      items: [
        {
          label: n === 1 ? 'تمرين ١' : 'تمرين ٢',
          unitId: `exercise-${n}`,
          question: n,
          bookReference: '(س١ في كتابك)',
          ...(n === 1 ? { hiddenSteps: ['ordered_named_set'] } : {}),
        },
      ],
      citedUnitIds: [`exercise-${n}`],
      pairedInstructionUnitIds: [],
      continuationUnitIds: [],
    });
  }
  add(
    {
      id: 'summary',
      element: 'summary',
      required: true,
      assignedRole: 'summary',
      participation: 'none',
      figureIds: [],
    },
    'ملخص الدرس.',
  );
  return {
    lessonIdentity: { title: 'درس تجريبي', subject: 'MATH', language: 'ar-SA' },
    ...(shape.level !== undefined ? { learnerLevel: shape.level } : {}),
    objectiveMap: Array.from({ length: objectives }, (_, index) => ({
      ref: `lo-${index + 1}`,
      order: index + 1,
      statement: `الهدف ${index + 1}`,
      parts: [index + 1],
      teachingPosition: 2 * index + 1,
      assessmentPosition: 2 * index + 2,
      teachingRoles: ['explanation', 'worked_example', 'activity', 'summary'],
    })),
    unitMap: units,
    applicationGroups: [],
    exerciseGroups: groups,
    tailOrder: shape.tail ?? (groupCount === 0 ? ['summary'] : ['summary', 'groups']),
    ...(shape.guide
      ? {
          teacherGuideRecords: [
            {
              unitId: 'check-1',
              label: '1A',
              question: 1,
              subpart: 'A',
              status: 'approved',
              matched: true,
            },
          ],
        }
      : {}),
    assessmentRecords: Array.from({ length: objectives }, (_, index) => ({
      objectiveRef: `lo-${index + 1}`,
      assessmentPosition: 2 * index + 2,
      records: [
        {
          ref: `q${index + 1}-1-abc123`,
          priority: 4 as const,
          use: 'recall' as const,
          part: index + 1,
          unitId: `check-${index + 1}`,
          task: '1A',
          skill: 'solved check item',
        },
      ],
    })),
    guidance: guidance('useDefinitions', 'useFormulas'),
    sourceText: source.join('\n'),
    requiredPassageIds: units.map((unit) => unit.id),
    // Read off the units above: each part has an idea and a check, and the lesson one summary.
    requiredRoles: [
      { position: 0, roles: ['orientation'] },
      ...Array.from({ length: objectives }, (_, index) => ({
        position: 2 * index + 1,
        roles: ['explanation', 'worked_example', ...(index + 1 === objectives ? ['summary'] : [])],
      })),
    ],
    // No assigned task here depends on a figure. A test that needs one names it.
    requiredFigureIds: [],
  };
}

export const v3Figures: PdfImage[] = [
  {
    id: 'src-1',
    src: '',
    pageNumber: 1,
    caption: 'الشكل الأول',
    sourceContentUnitIds: ['idea-1'],
  },
  { id: 'src-2', src: '', pageNumber: 2, sourceContentUnitIds: ['idea-1'] },
];

/** The planner options of an eligible run. The stage hook is the server's. */
export function v3Options(input: MathPlannerV3Input): OutlineGenerationOptions {
  const flow = v3Flow(input.objectiveMap.length);
  return {
    teachingMode: 'whiteboard',
    oneEpisodeMathChecks: true,
    whiteboardInstructionProfile: 'math-board-32',
    visionEnabled: true,
    imageMapping: { 'src-1': 'data:image/png;base64,AAAA' },
    teachingFlow: flow,
    normalizedGrounding: true,
    bookPartPlacement: true,
    developmentModel: true,
    lessonBudget: true,
    skillPolicy: true,
    subjectSkillText: 'LEGACY-SKILL-BODY',
    teacherContext: 'LEGACY-TEACHER-CONTEXT',
    researchContext: 'LEGACY-RESEARCH',
    authoritativeLanguageDirective: V3_DIRECTIVE,
    assignPlanFields: (outlines) =>
      outlines.map((outline) => {
        const flowIndex = Number(/@(\d+)$/.exec(outline.id)?.[1] ?? 0);
        return { ...outline, teachingStage: { key: flow[flowIndex]!.stage, flowIndex } };
      }),
    mathPlannerV3: input,
  };
}

/** A two-key answer that follows the contract, for a fake transport. Ids end in `@<position>`. */
export function v3Answer(input: MathPlannerV3Input): string {
  const board = (id: string, teachingRole: string, units: string[], extra: object = {}) => ({
    id,
    type: 'whiteboard-episode',
    title: `عنوان ${id}`,
    description: 'غرض الحلقة',
    keyPoints: ['نقطة'],
    teachingRole,
    sourceContentUnitIds: units,
    narrationBeats: ['خطوة'],
    boardNeeds: ['رسم'],
    cameraNeeds: [],
    predecessorEpisodeIds: [],
    ...extra,
  });
  const last = input.objectiveMap.length;
  const outlines: object[] = [
    board('open@0', 'orientation', ['idea-1'], {
      teachingSkills: {
        classification: 'instructional',
        primary: { skillId: 'understanding-by-design', version: 'v1' },
      },
    }),
  ];
  input.objectiveMap.forEach((objective, index) => {
    const n = index + 1;
    const at = objective.teachingPosition;
    outlines.push(
      board(`idea-${n}@${at}`, 'explanation', [`idea-${n}`]),
      board(`check-${n}@${at}`, 'worked_example', [`check-${n}`]),
    );
    if (n === last) {
      for (const entry of input.tailOrder) {
        if (entry === 'summary') outlines.push(board(`summary@${at}`, 'summary', ['summary']));
        else
          input.exerciseGroups.forEach((group) =>
            outlines.push(
              board(`group-${group.order}@${at}`, 'worked_example', group.citedUnitIds),
            ),
          );
      }
    }
    const record = input.assessmentRecords[index]!.records[0]!;
    outlines.push({
      id: `quiz-${n}@${objective.assessmentPosition}`,
      type: 'quiz',
      title: `تقييم ${n}`,
      description: 'المهارة',
      keyPoints: [`[${record.ref}] تذكّر`],
      sourceContentUnitIds: [record.unitId],
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    });
  });
  return JSON.stringify({ courseTitle: 'درس تجريبي', outlines });
}

export type V3Outline = SceneOutline;
