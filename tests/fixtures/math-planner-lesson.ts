/**
 * A small invented mathematics lesson for the Planner V3 server tests: three objectives, the
 * passage shapes a parsed book page really has (labels printed after their question, a
 * heading apart from its task, teaching after a check, a shared instruction) and a teacher
 * guide. Every number and sentence is made up for the tests.
 */
import { v3Flow } from '../../packages/@openmaic/generation/test/fixtures/math-planner-v3';
import { requireTaughtUnits, teacherParityBook } from '@/lib/server/teaching-package/book-coverage';
import { factUnitsOf } from '@/lib/server/teaching-package/book-fact-coverage';
import {
  bookPartMapFor,
  listedPartUnitIds,
} from '@/lib/server/teaching-package/book-part-placement';
import { resolveTeacherGuide } from '@/lib/server/teaching-package/guide-answers';
import { askableFacts } from '@/lib/server/teaching-package/math-planner-pools';
import {
  projectMathPlannerInput,
  type MathPlannerProjection,
  type MathPlannerProjectionInput,
} from '@/lib/server/teaching-package/math-planner-projection';
import { plannerUnitFactsOf } from '@/lib/server/teaching-package/math-planner-values';
import type {
  KafuoBookStructure,
  KafuoTeacherGuide,
  KafuoTeacherGuideItem,
} from '@/lib/types/teaching-package';

export const teachingModel = { key: 'g5', version: 'g5.v16' };

interface LessonUnit {
  id: string;
  kind: string;
  element: string;
  part?: number;
  paired?: string;
  subtype?: string;
  title?: string;
  text: string;
}

const unit = (
  id: string,
  kind: string,
  element: string,
  text: string,
  rest: Partial<LessonUnit> = {},
): LessonUnit => ({ id, kind, element, text, ...rest });

/** The lesson's units in printed order. */
export function lessonUnits(): LessonUnit[] {
  return [
    unit('title', 'LESSON_TITLE', 'ignore', 'ميل المستقيم'),
    unit(
      'rule-1',
      'KEY_CONCEPT',
      'key_concept',
      'صيغة الميل\nالميل نسبة التغير الرأسي إلى الأفقي.',
      {
        part: 1,
      },
    ),
    unit(
      'example-1',
      'WORKED_EXAMPLE',
      'worked_example',
      'مثال 1\nحساب الميل\nالميل هنا يساوي 2.',
      {
        part: 1,
      },
    ),
    unit(
      'check-1',
      'UNDERSTANDING_CHECK',
      'try_it',
      'تحقق من فهمك\n1A) أوجد ميل المستقيم المار بالنقطتين (1, 2)، (3, 8).\n1B) أوجد ميل المستقيم المار بالنقطتين (0, 5)، (2, 11).',
      { part: 1, paired: 'example-1', subtype: 'CHECK_UNDERSTANDING' },
    ),
    unit(
      'rule-2',
      'KEY_CONCEPT',
      'key_concept',
      'صيغة الميل والمقطع\nتكتب المعادلة على صورة الميل والمقطع.',
      {
        part: 2,
      },
    ),
    unit(
      'example-2',
      'WORKED_EXAMPLE',
      'worked_example',
      'مثال 2\nكتابة معادلة المستقيم\nنعوض بالميل والمقطع.',
      { part: 2 },
    ),
    // The parse of a right-to-left page: each label is printed after its own question.
    unit(
      'check-2',
      'UNDERSTANDING_CHECK',
      'try_it',
      'تحقق من فهمك\n(4, 1), (6, 5) (2B\n(1, 3), (2, 8) (2A',
      { part: 2, paired: 'example-2', subtype: 'CHECK_UNDERSTANDING' },
    ),
    unit('heading-3', 'UNDERSTANDING_CHECK', 'try_it', 'تحقق من فهمك', {
      part: 2,
      paired: 'example-2',
      subtype: 'CHECK_UNDERSTANDING',
    }),
    unit(
      'check-3',
      'UNDERSTANDING_CHECK',
      'try_it',
      '3) اكتب معادلة المستقيم الذي ميله 7 ومقطعه 9.\nالمعطيات: الميل والمقطع معلومان.\nلاحظ أن النظرية الآتية تعمم هذه الفكرة: ميل المستقيم ثابت.',
      { part: 2, paired: 'example-2', subtype: 'CHECK_UNDERSTANDING' },
    ),
    unit(
      'rule-3',
      'KEY_CONCEPT',
      'key_concept',
      'المستقيمات المتوازية\nللمستقيمات المتوازية الميل نفسه.',
      {
        part: 3,
      },
    ),
    unit(
      'example-3',
      'WORKED_EXAMPLE',
      'worked_example',
      'مثال 3\nمقارنة ميلين\nالميلان متساويان.',
      {
        part: 3,
      },
    ),
    unit(
      'practice-1',
      'PRACTICE',
      'exercise',
      [
        'المثال 1',
        'أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:',
        '1) (2, 4)، (5, 13)',
        '2) (1, 7)، (4, 19)',
        '3) (3, 6)، (6, 15)',
        '4) (8, 10)، (9, 13)',
        '5) (12, 14)، (14, 20)',
        '6) (21, 23)، (22, 26)',
        '7) (31, 33)، (32, 36)',
        '8) (41, 43)، (42, 46)',
      ].join('\n'),
      // Assigned to the part whose example it applies. An exercise assigned to another part
      // than its example's is a conflict, never evidence (see the assessment tests).
      { part: 1, paired: 'example-1' },
    ),
    unit(
      'practice-2',
      'PRACTICE',
      'exercise',
      [
        'المثالان 1, 2',
        'اكتب معادلة المستقيم في كل مما يأتي:',
        '11) الميل 3 والمقطع 17',
        '12) الميل 5 والمقطع 18',
      ].join('\n'),
      { part: 3, paired: 'example-2' },
    ),
    unit('ahead', 'NEXT_LESSON_PREP', 'ignore', 'استعد للدرس اللاحق'),
  ];
}

const approved = (
  contentUnitId: string,
  label: string,
  value: string | number,
): KafuoTeacherGuideItem => ({
  contentUnitId,
  label,
  status: 'approved',
  answer: typeof value === 'number' ? { type: 'number', value } : { type: 'text', value },
});

/** A passage long enough for the engine to read printed facts from it, and holding none. */
export const LONG_PASSAGE =
  'تربط المنقلة بين كل زاوية وعدد حقيقي واحد، ونستعمل هذه الفكرة في كل قياس يأتي بعد ذلك في الدرس، ثم نجمع القياسات المتجاورة ونقارن بينها خطوة بعد خطوة حتى نصل إلى قياس الزاوية الكبيرة من أجزائها.';

/** Every slope of `practice-1` is 3 or 4: two different items often share one answer. */
export function lessonGuide(): KafuoTeacherGuide {
  return {
    guideId: 'guide-test',
    items: [
      approved('check-1', '1A', 3),
      approved('check-1', '1B', 3),
      approved('check-2', '2A', 'ANSWER-2A'),
      approved('check-2', '2B', 'ANSWER-2B'),
      approved('check-3', '3', 'ANSWER-3'),
      approved('practice-1', '1', 3),
      approved('practice-1', '2', 4),
      ...['3', '4', '5', '6', '7', '8'].map((label) => approved('practice-1', label, 3)),
      approved('practice-2', '11', 'ANSWER-11'),
      { contentUnitId: 'practice-2', label: '12', status: 'reference' },
    ],
  };
}

/** Complete guide for integration tests that deliver both graded practice groups. */
export function gradedPracticeGuide() {
  const guide = lessonGuide();
  for (const item of guide.items) {
    if (item.contentUnitId !== 'practice-2') continue;
    item.status = 'approved';
    item.answer = { type: 'text', value: item.label === '11' ? 'y = 3x + 17' : 'y = 5x + 18' };
  }
  return guide;
}

export interface LessonShape {
  units?: LessonUnit[];
  guide?: KafuoTeacherGuide | null;
  figures?: MathPlannerProjectionInput['figures'];
  withheldFigures?: MathPlannerProjectionInput['withheldFigures'];
  /** As on the day a quiz can show a picture. No run says so today. */
  quizShowsFigures?: true;
  mathGuidance?: (id: string) => unknown;
  exercises?: false;
}

/** The lesson built with the same functions a generation run uses. */
export function mathLesson(shape: LessonShape = {}) {
  const units = shape.units ?? lessonUnits();
  const guide = shape.guide === undefined ? lessonGuide() : shape.guide;
  const structure: KafuoBookStructure = {
    templateVersionId: 't',
    rules: [],
    units: units.map(({ id, kind, element, part, paired }) => ({
      contentUnitId: id,
      kind,
      element,
      required: ['key_concept', 'worked_example', 'try_it'].includes(element),
      ...(part !== undefined ? { partIndex: part } : {}),
      ...(paired ? { pairedExampleUnitId: paired } : {}),
    })),
    ...(shape.exercises === false
      ? {}
      : {
          exercisePolicy: {
            maxExercises: 6,
            minExercises: 4,
            maxExerciseSlides: 3,
            minExerciseSlides: 2,
          },
        }),
  };
  const parts = [...new Set(units.flatMap((entry) => entry.part ?? []))];
  const objectives = parts.map((part) => ({
    objectiveRef: `lo-${part}`,
    snapshot: { statement: `هدف الجزء ${part}` },
    contentUnitIds: units
      .filter((entry) => entry.part === part && entry.element !== 'exercise')
      .map((entry) => entry.id),
  }));
  const flow = v3Flow(objectives.length);
  const texts = units.map(({ id, text }) => ({ id, text }));
  const facts = plannerUnitFactsOf(structure, texts, { inlineQuestions: true });
  const bookParts = bookPartMapFor(teachingModel, structure, objectives, flow)!;
  const required = listedPartUnitIds(bookParts);
  const book = teacherParityBook(
    requireTaughtUnits(structure, required),
    teachingModel,
    facts,
    guide,
    'MATH',
  )!;
  const resolvedGuide = guide ? resolveTeacherGuide(guide, structure, facts) : null;
  const textOf = new Map(texts.map(({ id, text }) => [id, text]));
  const factUnits = askableFacts(factUnitsOf(book, textOf), textOf);
  const input: MathPlannerProjectionInput = {
    lesson: { title: 'ميل المستقيم' },
    subjectCode: 'MATH',
    language: 'ar-SA',
    objectives,
    flow,
    book,
    bookParts,
    units: units.map(({ id, title, subtype, text }, order) => ({
      id,
      order,
      title: title ?? null,
      subtype: subtype ?? null,
      text,
      ...(shape.mathGuidance ? { mathGuidance: shape.mathGuidance(id) } : {}),
    })),
    requiredUnitIds: required,
    coverage: { labelOnlyIds: new Set(), optionalSideNoteIds: new Set() },
    placementOnlyIds: [],
    figures: shape.figures ?? [],
    withheldFigures: shape.withheldFigures ?? [],
    ...(shape.quizShowsFigures ? { quizShowsFigures: true } : {}),
    teacherGuide: guide,
    resolvedGuide,
    factUnits,
    sourceText: units
      .map(
        ({ id, text }, order) =>
          `[[CONTENT_UNIT id=${id} order=${order}]]\n${text}\n[[/CONTENT_UNIT]]`,
      )
      .join('\n'),
  };
  const projection: MathPlannerProjection = projectMathPlannerInput(input);
  const evidence = {
    guide: resolvedGuide,
    guideItems: guide?.items ?? [],
    unitTexts: textOf,
    factUnits,
  };
  return { units, guide, objectives, flow, book, bookParts, input, projection, evidence };
}
