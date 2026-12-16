import type {
  OutlineGenerationOptions,
  PdfImage,
  SceneOutline,
  TeachingFlowEntry,
  UserRequirements,
} from '@openmaic/generation';

export const mathRequirements: UserRequirements = {
  requirement: 'Teach the book section on equations of straight lines in Saudi Arabic.',
};

export const mathSource = [
  '[[CONTENT_UNIT id=opener order=1 role=LESSON_OPENER]] لماذا يمثل الخط المستقيم ميلًا ثابتًا؟',
  '[[CONTENT_UNIT id=slope order=2 role=INSTRUCTIONAL]] ميل المستقيم هو نسبة التغير الرأسي إلى الأفقي.',
  '[[CONTENT_UNIT id=example order=3 role=INSTRUCTIONAL]] المثال: أوجد ميل المستقيم المار بنقطتين.',
  '[[CONTENT_UNIT id=practice order=4 role=EXERCISE]] جرّب إيجاد ميل المستقيم بين النقطتين.',
  '[[CONTENT_UNIT id=check order=5 role=EXERCISE]] تحقق من فهمك: احسب الميل ثم فسّر إشارته.',
  '[[CONTENT_UNIT id=objective order=6 role=INSTRUCTIONAL]] الهدف: ربط إشارة الميل باتجاه المستقيم.',
].join('\n');

const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
const skillPolicy = {
  allowed: [primary],
  required: [],
  preferred: [primary],
  combinationRestrictions: [],
};

export const mathFigures: PdfImage[] = [
  {
    id: 'approved-slope-diagram',
    src: '',
    pageNumber: 1,
    description: 'The approved diagram shows the rise and run.',
    sourceContentUnitIds: ['slope'],
  },
];

const mathFlow: TeachingFlowEntry[] = [
  {
    skillPolicy,
    stage: 'lesson_opener',
    instructions: 'Open with the exact book question without answering it.',
    scenePolicy: {
      sceneTypes: ['slide'],
      slideTypes: ['cover'],
      contentRoles: ['orientation'],
      visual: 'required',
      cardinality: 'exactly_one',
    },
  },
  {
    skillPolicy,
    stage: 'outcome_visual_explanations',
    instructions: 'Teach the definition first, then work the book example.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation', 'worked_example'],
      visual: 'source_grounded',
      cardinality: 'one_or_more',
    },
  },
  {
    skillPolicy,
    stage: 'part_practice',
    instructions: 'Set the independent practice task and leave the answer withheld.',
    scenePolicy: { sceneTypes: ['slide'], contentRoles: ['practice'], cardinality: 'exactly_one' },
  },
  {
    skillPolicy,
    stage: 'book_check',
    instructions: 'Keep the complete book check in one teaching unit.',
    scenePolicy: {
      sceneTypes: ['slide'],
      slideTypes: ['content'],
      contentRoles: ['worked_example'],
      cardinality: 'exactly_one',
    },
  },
  {
    skillPolicy,
    stage: 'outcome_check_understanding',
    instructions: 'Give one separate objective quiz.',
    scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
  },
];

export const mathPlannerOptions: OutlineGenerationOptions = {
  teachingMode: 'whiteboard',
  visionEnabled: true,
  imageMapping: { 'approved-slope-diagram': 'slope-pixels' },
  teachingFlow: mathFlow,
  authoritativeLanguageDirective: 'Teach in Saudi Arabic. Preserve the textbook notation.',
  normalizedGrounding: true,
  bookPartPlacement: true,
  oneEpisodeMathChecks: true,
  skillPolicy: true,
};

function episode(
  id: string,
  title: string,
  teachingRole: NonNullable<SceneOutline['teachingRole']>,
  flowIndex: number,
  details: Pick<
    SceneOutline,
    'narrationBeats' | 'boardNeeds' | 'cameraNeeds' | 'predecessorEpisodeIds'
  >,
): SceneOutline {
  return {
    id,
    type: 'whiteboard-episode',
    title,
    description: details.narrationBeats![0]!,
    keyPoints: [title],
    teachingRole,
    teachingStage: { key: mathFlow[flowIndex]!.stage, flowIndex },
    teachingSkills: { classification: 'instructional', primary },
    sourceContentUnitIds: [id],
    order: 0,
    ...details,
  };
}

export function mathPlanOutlines(): SceneOutline[] {
  return [
    episode('opener', 'افتتاح الدرس', 'orientation', 0, {
      narrationBeats: ['اطرح سؤال الكتاب.'],
      boardNeeds: ['ارسم خطًا مستقيمًا يوضح موضوع السؤال دون كشف الحل.'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    }),
    {
      ...episode('slope', 'ميل المستقيم', 'explanation', 1, {
        narrationBeats: ['عرّف الميل بصيغة الكتاب، واربطه بالتغير الرأسي والأفقي.'],
        boardNeeds: ['قارن الخط الموجود بالشكل الطباعي لإظهار اتجاهَي التغير.'],
        cameraNeeds: ['أظهر التغير الرأسي والأفقي معًا.'],
        predecessorEpisodeIds: ['opener'],
      }),
      sourceFigureIds: ['approved-slope-diagram'],
    },
    episode('example', 'مثال محلول', 'worked_example', 1, {
      narrationBeats: ['اعرض نقطتي المثال ثم اشرح حساب الميل.'],
      boardNeeds: ['اكتب قسمة التغير الرأسي على الأفقي.'],
      cameraNeeds: [],
      predecessorEpisodeIds: ['slope'],
    }),
    episode('practice', 'تدرّب', 'practice', 2, {
      narrationBeats: ['اطرح مسألة التدريب ودع المتعلم يحاول.'],
      boardNeeds: ['اكتب معطيات المسألة فقط.'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    }),
    episode('check', 'تحقق من فهمك', 'worked_example', 3, {
      narrationBeats: [
        'اطرح البندين بالترتيب.',
        'ادعُ المتعلم إلى المحاولة.',
        'حلّ البندين بالتفصيل.',
      ],
      boardNeeds: ['اعرض السؤالين واحجب خطوات الحل حتى وقت الكشف.'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    }),
    {
      id: 'objective',
      type: 'quiz',
      title: 'اختبار الهدف',
      description: 'تحقق من فهم إشارة الميل.',
      keyPoints: ['إشارة الميل'],
      order: 0,
      sourceContentUnitIds: ['objective'],
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 4 },
      teachingSkills: { classification: 'instructional', primary },
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    },
  ];
}
