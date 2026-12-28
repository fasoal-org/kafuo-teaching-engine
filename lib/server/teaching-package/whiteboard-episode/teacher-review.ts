import type { GeneratedQuizContent } from '@openmaic/generation';
import type { MathPlannerProjection } from '../math-planner-projection';
import { OUTLINE_EPISODE_SEMANTICS_ERROR } from '@openmaic/generation';
import type { PlannerDefect } from '../math-planner-delivery';
import type { OutlineDiagnostic } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import type { SceneGenerationIssue } from '@/lib/types/stage';
import type { ExactFlowResult } from '../exact-flow';

const messages = {
  WB_REVIEW_DIAGRAM_FOCUS: 'تم تحديد الرسم بالكامل. راجع موضع الإشارة لو الشرح بيقصد جزء محدد.',
  WB_REVIEW_DIAGRAM_CROP: 'راجع حدود الصورة الأصلية والحروف عند الأطراف. ما تضيفش أي حروف من غير مصدر واضح.',
  WB_REVIEW_BOARD_LAYOUT: 'راجع مواضع الرسم وصفوف البرهان. تعذّر جمع العناصر بأمان في نفس اللقطة.',
  WB_REVIEW_QUIZ_SOURCE: 'راجع مصدر السؤال والرسم المرتبط بيه. السؤال غير متاح للتصحيح التلقائي.',
  WB_REVIEW_QUIZ_CONTENT: 'راجع السؤال ومفتاح الإجابة والحل. التصحيح التلقائي متوقف للسؤال غير المتحقق منه.',
  WB_REVIEW_QUIZ_STRUCTURE: 'بنية الاختبار غير صالحة للعرض. راجع المشهد قبل اعتماده.',
  WB_REVIEW_FLOW: 'راجع ترتيب مراحل التدريس وعدد المشاهد في كل مرحلة.',
  WB_REVIEW_TEACHING: 'راجع دور المشهد والتصنيف واختيار مهارة التدريس.',
  WB_REVIEW_BOOK: 'راجع تغطية أجزاء الدرس والأمثلة وترتيبها في الكتاب.',
  WB_REVIEW_CHECK: 'راجع ترتيب السؤال والحل وتكرار السؤال وارتباطه بهدف الدرس.',
  WB_REVIEW_VISUAL: 'راجع نوع الصورة وملاحظات شرحها ومدى الحاجة إليها.',
  WB_REVIEW_IMAGE: 'الصورة غير متاحة ضمن الصور المعتمدة. راجع المشهد بعد استبعادها.',
  WB_REVIEW_GENERATED_IMAGE: 'راجع طلب استخدام صورة مولّدة في موضع مخصص لصور الكتاب.',
  WB_REVIEW_DIRECTIONS: 'اتشالت تعليمات داخلية من النص. راجع الشرح قبل الاعتماد.',
  WB_REVIEW_TURN: 'راجع وقفة التفكير ومدتها وظهور الحل بعد فرصة الطالب للمحاولة.',
  WB_REVIEW_OVERLAP: 'راجع التداخل البسيط بين عناصر السبورة.',
} as const;

export type TeacherCode = keyof typeof messages;
export function teacherIssue(code: TeacherCode): SceneGenerationIssue {
  return { code, message: messages[code] };
}
export function isTeacherCode(code: string): code is TeacherCode {
  return Object.hasOwn(messages, code);
}

const advice = new Map<string, TeacherCode>();
function group(code: TeacherCode, keys: string[]) {
  for (const key of keys) advice.set(key, code);
}
group('WB_REVIEW_TEACHING', [
  'SKILL_REQUIREMENT_UNSATISFIED', 'SCENE_CLASSIFICATION_INVALID',
  'TEACHING_ROLE_NOT_ALLOWED', 'CONTENT_ROLE_NOT_ALLOWED',
]);
group('WB_REVIEW_BOOK', ['BOOK_COVERAGE_INCOMPLETE', 'SLIDE_OUT_OF_BOOK_ORDER']);
group('WB_REVIEW_CHECK', [
  'CHECK_BEFORE_ITS_PART', 'CHECKS_MERGED', 'EMBEDDED_CHECK_REPEATED',
  'EMBEDDED_CHECK_WITHOUT_EPISODE',
]);
group('WB_REVIEW_VISUAL', [
  'VISUAL_TEACHING_NOTE_MISSING', 'VISUAL_MODE_MISMATCH', 'SOURCE_VISUAL_NOT_SELECTED',
  'VISUAL_REQUIRED', 'BOARD_NEEDS_REQUIRED',
]);
group('WB_REVIEW_GENERATED_IMAGE', ['AI_IMAGE_NOT_ALLOWED']);

export function planAdvice(
  issue: OutlineDiagnostic,
  entries: readonly SceneOutline[],
  flow: readonly { stage: string }[] = [],
): TeacherCode | undefined {
  if (issue.code === OUTLINE_EPISODE_SEMANTICS_ERROR) {
    const row = issue.outlineId ? entries.find(e => e.id === issue.outlineId)
      : entries[issue.outlineIndex ?? -1];
    if (row?.type !== 'whiteboard-episode') return undefined;
    if (issue.field === 'mediaGenerations' && Array.isArray(row.mediaGenerations) &&
        row.mediaGenerations.every(r => r?.type === 'image')) return 'WB_REVIEW_GENERATED_IMAGE';
    if (issue.field === 'imagePlans' || issue.field === 'suggestedImageIds')
      return 'WB_REVIEW_VISUAL';
  }
  if (issue.code !== 'FLOW_SEQUENCE_INVALID' && issue.code !== 'POSITION_CARDINALITY')
    return advice.get(issue.code);
  if (flow.length && flow.every(({ stage }, i) =>
    entries.some(e => e.teachingStage?.flowIndex === i && e.teachingStage.key === stage)
  )) return 'WB_REVIEW_FLOW';
}

// Only sequence changes can be waived. Missing, foreign, or ambiguous stages cannot.
export function reviewableSequence(check: ExactFlowResult): boolean {
  if (check.valid) return false;
  const { reason, actual, expected } = check.violation;
  return ['stage_reentry', 'reordered_stage'].includes(reason) &&
    !!actual && expected.every(i => actual.includes(i));
}

// An unsupported slide image request must never reach a media provider.
export function omitUnsupportedImages(entry: SceneOutline): SceneOutline {
  if (entry.type !== 'whiteboard-episode') return entry;
  const copy = { ...entry };
  if (Array.isArray(copy.mediaGenerations) && copy.mediaGenerations.every(r => r?.type === 'image'))
    delete copy.mediaGenerations;
  delete copy.imagePlans;
  delete copy.suggestedImageIds;
  return copy;
}

export function isQuizDefect(issue: OutlineDiagnostic, entry?: SceneOutline) {
  if (!entry) {
    // An unbound objective has no quiz ID. A missing planner record is still fatal.
    return issue.code === 'ASSESSMENT_BINDING_INVALID' && issue.field === 'keyPoints' &&
      !issue.outlineId && issue.outlineIndex === undefined;
  }
  return entry.type === 'quiz' && (
    ['ASSESSMENT_BINDING_INVALID', 'GROUNDING_MISSING', 'GROUNDING_UNKNOWN'].includes(issue.code) ||
    (issue.code === 'SCENE_CONFIG_INVALID' && issue.field === 'quizConfig')
  );
}

export function unsupportedScenes(entries: readonly SceneOutline[], issues: readonly OutlineDiagnostic[]) {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== 'whiteboard-episode' && entry.type !== 'quiz') ids.add(entry.id);
  }
  for (const diagnostic of issues) {
    if (!['SCENE_TYPE_NOT_ALLOWED', 'WIDGET_TYPE_NOT_ALLOWED'].includes(diagnostic.code)) continue;
    const entry = diagnostic.outlineId
      ? entries.find(e => e.id === diagnostic.outlineId)
      : entries[diagnostic.outlineIndex ?? -1];
    if (entry) ids.add(entry.id);
  }
  return ids;
}

export function sceneTypeFinding(issue: OutlineDiagnostic, entry?: SceneOutline) {
  if (!entry) return false;
  if (issue.code === 'SCENE_TYPE_NOT_ALLOWED' || issue.code === 'WIDGET_TYPE_NOT_ALLOWED') return true;
  return entry.type !== 'whiteboard-episode' && entry.type !== 'quiz' &&
    [OUTLINE_EPISODE_SEMANTICS_ERROR, 'OUTLINE_SLIDE_SEMANTICS_INVALID',
     'SCENE_CONFIG_INVALID', 'SLIDE_TYPE_NOT_ALLOWED'].includes(issue.code);
}

const questionWarnings = new Set<PlannerDefect['code']>([
  'QUIZ_NOT_PLANNED', 'QUIZ_NOT_ON_STAGE', 'QUIZ_UNBOUND', 'QUIZ_EVIDENCE_CHANGED',
  'QUIZ_ITEM_MISSING', 'QUIZ_ITEM_MISKEYED', 'QUIZ_QUESTION_REWORDED',
  'QUIZ_EXPLANATION_CONTRADICTS', 'QUIZ_QUESTION_REPEATED', 'QUIZ_QUESTION_FOREIGN',
  'QUIZ_OUT_OF_ORDER', 'QUIZ_CHECK_OUTDATED', 'QUIZ_BEFORE_TEACHING',
  'QUIZ_ITEM_SHOWN_BEFORE', 'ATTEMPT_MISSING', 'ATTEMPT_QUESTION_MISSING',
  'ATTEMPT_KEY_UNVERIFIED', 'ATTEMPT_OTHER_ITEM', 'EMBEDDED_CHECK_NOT_HELD',
]);

// Never suppress missing dependencies, corrupted lesson records or unrelated board failures.
export function teacherPlannerFindings(defects: PlannerDefect[]): PlannerDefect[] {
  const advisory = (d: PlannerDefect) => questionWarnings.has(d.code) ||
    (d.code === 'TASK_FIGURE_NOT_SHOWN' && !d.example);
  const reviewable = new Set(defects.filter(d => advisory(d) ||
    d.code === 'QUIZ_DROPPED' || d.code === 'ATTEMPT_DROPPED').map(d => d.outlineId));
  for (const d of defects) {
    if (d.blocking && !advisory(d)) reviewable.delete(d.outlineId);
  }
  return defects.flatMap(d => {
    if (!d.blocking) return [d];
    // A gate derived solely from a reviewable quiz defect must not pause its successor.
    const quizId = d.incompleteQuizId ?? d.rewriteOutlineId;
    if (d.code === 'QUIZ_GATE_NOT_DELIVERED' && quizId && reviewable.has(quizId)) return [];
    return [advisory(d) ? { ...d, blocking: false } : d];
  });
}

export function reviewQuizContent(rtl: boolean): GeneratedQuizContent {
  return { questions: [{
    id: 'review_question', type: 'short_answer', hasAnswer: false,
    question: rtl ? 'السؤال قيد المراجعة. يمكنك متابعة الدرس بدون درجة لهذا السؤال.'
      : 'This question is under review. You can continue without a score for it.',
  }] };
}

// An unclear check in an otherwise usable lesson passage only needs a teacher decision.
// Do not relax a missing essential drawing or an invalid source unit.
export function questionSourceWarnings(projection: Pick<MathPlannerProjection,
  'embeddedHolds' | 'unboundHoldUnitIds'>) {
  const essential = new Set(projection.embeddedHolds
    .filter(h => h.needsFigure && !h.figureProven).map(h => h.unitId));
  return projection.unboundHoldUnitIds.filter(id => !essential.has(id));
}
