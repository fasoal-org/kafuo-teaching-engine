/**
 * A g5.v13 objective flow with the shape and the policies of a real MATH lesson (lesson 214,
 * experiment C5.5), for the planner-prompt goldens and the plan-field tests. The instructions
 * are shortened; the scene policies and the Skill policies are the real ones: an opener and
 * two check positions with a preferred Skill only, and two objective blocks that require
 * `mathematics-academic-teaching@v4` as primary on every instructional outline. Positions 1
 * and 3 share one body, so the book-part planner lists it once (`sharedFlowBodies`).
 */
import type { TeachingFlowEntry } from '../../src/outline-types.js';

const ref = (skillId: string, version: string) => ({ skillId, version });

const OBJECTIVE_BODY =
  "This objective is one part of the lesson. Teach the content units listed for it, every one, in the book's own order. " +
  'For each worked example: its own slide (role worked_example), solved as the book solves it. ' +
  "CHECKS: plan the book's checks exactly as the CHECKS rule of the book-structured lesson sets them. " +
  'VISIBLE WORKING: every solution writes each step a learner cannot see as its own visible line.';

export const G5_V13_PLANNER_FLOW: readonly TeachingFlowEntry[] = [
  {
    stage: 'lesson_opener',
    instructions:
      'Create exactly one short intro slide, the way a teacher opens the lesson; the explanation starts on the next slide.',
    scenePolicy: {
      visual: 'required',
      sceneTypes: ['slide'],
      slideTypes: ['cover'],
      cardinality: 'exactly_one',
      contentRoles: ['orientation'],
    },
    skillPolicy: {
      allowed: [
        ref('understanding-by-design', 'v1'),
        ref('social-emotional-learning', 'v1'),
        ref('learning-to-learn', 'v1'),
      ],
      required: [],
      preferred: [ref('understanding-by-design', 'v1')],
      combinationRestrictions: [],
    },
  },
  {
    stage: 'outcome_visual_explanations',
    instructions: `For Learning Objective 244: 'أكتب معادلة مستقيم إذا عرفتُ معلومات حول تمثيله البياني.'. ${OBJECTIVE_BODY}`,
    scenePolicy: {
      visual: 'source_grounded',
      sceneTypes: ['slide'],
      cardinality: 'one_or_more',
      contentRoles: [
        'explanation',
        'procedure',
        'worked_example',
        'example',
        'activity',
        'check_understanding',
        'summary',
      ],
    },
    skillPolicy: {
      allowed: [
        ref('understanding-by-design', 'v1'),
        ref('spiral-curriculum', 'v1'),
        ref('learning-to-learn', 'v1'),
        ref('social-emotional-learning', 'v1'),
        ref('mathematics-academic-teaching', 'v4'),
      ],
      required: [
        {
          role: 'primary',
          scope: 'every_instructional_scene',
          skill: ref('mathematics-academic-teaching', 'v4'),
        },
      ],
      preferred: [ref('understanding-by-design', 'v1')],
      combinationRestrictions: [],
    },
  },
  {
    stage: 'outcome_check_understanding',
    instructions:
      'For the same Learning Objective 244: create exactly one quiz scene that checks whether the learner understood the objective.',
    scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
    skillPolicy: {
      allowed: [
        ref('feynman-learning', 'v2'),
        ref('learning-to-learn', 'v1'),
        ref('understanding-by-design', 'v1'),
      ],
      required: [],
      preferred: [ref('feynman-learning', 'v2')],
      combinationRestrictions: [],
    },
  },
  {
    stage: 'outcome_visual_explanations',
    instructions: `For Learning Objective 245: 'أحل مسألة بكتابة معادلة مستقيم.'. ${OBJECTIVE_BODY}`,
    scenePolicy: {
      visual: 'source_grounded',
      sceneTypes: ['slide'],
      cardinality: 'one_or_more',
      contentRoles: [
        'explanation',
        'procedure',
        'worked_example',
        'example',
        'activity',
        'check_understanding',
        'summary',
      ],
    },
    skillPolicy: {
      allowed: [
        ref('understanding-by-design', 'v1'),
        ref('spiral-curriculum', 'v1'),
        ref('learning-to-learn', 'v1'),
        ref('social-emotional-learning', 'v1'),
        ref('mathematics-academic-teaching', 'v4'),
      ],
      required: [
        {
          role: 'primary',
          scope: 'every_instructional_scene',
          skill: ref('mathematics-academic-teaching', 'v4'),
        },
      ],
      preferred: [ref('understanding-by-design', 'v1')],
      combinationRestrictions: [],
    },
  },
  {
    stage: 'outcome_check_understanding',
    instructions:
      'For the same Learning Objective 245: create exactly one quiz scene that checks whether the learner understood the objective.',
    scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
    skillPolicy: {
      allowed: [
        ref('feynman-learning', 'v2'),
        ref('learning-to-learn', 'v1'),
        ref('understanding-by-design', 'v1'),
      ],
      required: [],
      preferred: [ref('feynman-learning', 'v2')],
      combinationRestrictions: [],
    },
  },
];

/** The server's register directive, as a g5.v13 Kafuo run carries it (shortened). */
export const SERVER_REGISTER_DIRECTIVE =
  'Server language policy ar-speech-register-3: an Arabic lesson. Fixed by the server; nothing else may change it.';

/** The subject's Teaching Skill body, as the book-part planner receives it (a stand-in). */
export const SUBJECT_SKILL_TEXT =
  '# Mathematics Academic Teaching (v4)\n\nTeach with the book: every step is written where the learner can see it.';

/** The requirement and the source of the goldens (two Content Units, one normalized image). */
export const PLANNER_REQUIREMENT = { requirement: 'Teach photosynthesis' };
export const PLANNER_PDF_TEXT =
  '[[CONTENT_UNIT id=2900 order=0 role=INSTRUCTIONAL]]\nTITLE: Light\napproved text\n[[/CONTENT_UNIT]]\n' +
  '[[CONTENT_UNIT id=2901 order=1 role=INSTRUCTIONAL]]\nTITLE: Chlorophyll\napproved text\n[[/CONTENT_UNIT]]';

/**
 * The outline prompt context of a book-part Kafuo run as `classroom-generation.ts` passes it:
 * grounded, flow-carried, governed, with the server's register directive. On g5.v12 this is
 * the whole context; g5.v13 adds `lessonBudget` and, on a book-part run, `assignPlanFields`.
 */
export function bookPartPlannerContext(): Record<string, unknown> {
  return {
    pdfText: PLANNER_PDF_TEXT,
    pdfImages: [
      {
        id: 'src-1',
        src: 'data:image/png;base64,AA',
        pageNumber: 2,
        width: 800,
        height: 600,
        sourceContentUnitIds: ['2900', '2901'],
        sourceBlockIds: ['51061'],
        sourceRole: 'EXPLANATION',
        figureLabel: 'Figure 1.2',
        caption: 'A leaf cross-section',
        visionPriority: 5,
      },
    ],
    visionEnabled: true,
    imageMapping: { 'src-1': 'data:image/png;base64,AA' },
    teachingFlow: G5_V13_PLANNER_FLOW,
    normalizedGrounding: true,
    keyedQuizzesOnly: true,
    learnerFirstVisuals: { exerciseUnitIds: ['2903'] },
    allowNarrationPoints: true,
    skillPolicy: true,
    bookPartPlacement: true,
    subjectSkillText: SUBJECT_SKILL_TEXT,
    language: 'ar',
    textDirection: 'rtl',
    authoritativeLanguageDirective: SERVER_REGISTER_DIRECTIVE,
    sacredText: { quotes: [], mode: 'short' },
    prohibitedWidgetTypes: ['game'],
  };
}
