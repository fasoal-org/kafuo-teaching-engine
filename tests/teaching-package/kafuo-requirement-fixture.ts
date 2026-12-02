/**
 * Experiment C5.9 (owner, 2 Dec 2026): one deterministic requirement input, shaped like
 * a g5.v13 MATH lesson (an opener, two objective blocks sharing one body, two checks),
 * for the requirement goldens. The golden `goldens/kafuo-requirement-v13-c58.txt` was
 * rendered from it by the C5.8 code, before the C5.9 change.
 */
import type {
  KafuoLearningItemContext,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

const SHARED_BODY =
  "Teach the content units listed for it, every one, in the book's own order. The «لماذا؟» box is posed and not solved.";

export const REQUIREMENT_FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_opener', instructions: 'Open the lesson on one short slide.' },
  {
    stage: 'outcome_visual_explanations',
    instructions: `For Learning Objective 244: 'Write the equation of a line'. ${SHARED_BODY}`,
  },
  { stage: 'outcome_check_understanding', instructions: 'Check the first objective.' },
  {
    stage: 'outcome_visual_explanations',
    instructions: `For Learning Objective 245: 'Solve problems with linear equations'. ${SHARED_BODY}`,
  },
  { stage: 'outcome_check_understanding', instructions: 'Check the second objective.' },
] as TeachingFlowEntry[];

export const REQUIREMENT_ITEM: KafuoLearningItemContext = {
  type: 'lesson',
  id: '214',
  title: 'صيغ معادلة المستقيم',
  lessonId: '336',
  unit: { id: '40', title: 'الدوال الخطية' },
  language: 'ar',
  curriculum: { id: '1', name: 'المنهج' },
  curriculumVersion: { id: '2', versionLabel: '2026' },
  estimatedMinutes: 45,
};

export const REQUIREMENT_OBJECTIVES = [
  { objectiveRef: '244', snapshot: { statement: 'Write the equation of a line' } },
  { objectiveRef: '245', snapshot: { statement: 'Solve problems with linear equations' } },
] as unknown as LearningObjectiveRef[];

export const requirementInput = (version: string) => ({
  learningItem: REQUIREMENT_ITEM,
  learningObjectives: REQUIREMENT_OBJECTIVES,
  teachingModel: { key: 'g5', version, flow: REQUIREMENT_FLOW },
});
