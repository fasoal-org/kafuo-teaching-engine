/**
 * g5.v11 (teacher-guide answer referee plan §8, 16 Nov 2026), wave 3: the guide items
 * resolved to OUR book items, the exercise selection that prefers keyed items and never
 * picks a held one, and the approved answers placed on the solution slides and the
 * attempts' hidden keys — never on a try-it slide.
 */
import { describe, expect, it } from 'vitest';

import {
  insertAttemptQuizzes,
  keyedExercisePartsOf,
} from '@/lib/server/teaching-package/attempt-quizzes';
import { teacherParityBook } from '@/lib/server/teaching-package/book-coverage';
import { selectExercises } from '@/lib/server/teaching-package/exercise-selection';
import { createGuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { sanitizeLearnerDelivery } from '@/lib/server/teaching-package/learner-quiz-delivery';
import {
  formatGuideAnswer,
  guideFigureImageId,
  guideItemQuestionText,
  guideOutlinePlans,
  injectGuideAnswers,
  isGuideFigureImageId,
  parseGuideLabel,
  resolveTeacherGuide,
  SOLUTION_KEY_POINT_PREFIX,
  whiteboardSolutionWriterOutline,
  withGuideItems,
  withoutGuideAnswers,
  withoutHiddenAnswerKey,
} from '@/lib/server/teaching-package/guide-answers';
import type { BookUnitFacts } from '@/lib/server/teaching-package/hidden-step-types';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  KafuoTeacherGuide,
  KafuoTeacherGuideItem,
} from '@/lib/types/teaching-package';

const V10 = { key: 'g5', version: 'g5.v10' };
const V11 = { key: 'g5', version: 'g5.v11' };

// Item 208's shape: example 6230, check 6234 (1A, 1B), exercises 6247 (one question),
// 6249 (questions 11–14), 6250 (one question).
const BOOK: KafuoBookStructure = {
  templateVersionId: '3',
  rules: [],
  units: [
    {
      contentUnitId: '6230',
      kind: 'WORKED_EXAMPLE',
      element: 'worked_example',
      required: true,
      partIndex: 1,
    },
    {
      contentUnitId: '6234',
      kind: 'UNDERSTANDING_CHECK',
      element: 'try_it',
      required: true,
      partIndex: 1,
      pairedExampleUnitId: '6230',
    },
    {
      contentUnitId: '6247',
      kind: 'GUIDED_PRACTICE',
      element: 'exercise',
      required: false,
      partIndex: 2,
      pairedExampleUnitId: '6230',
    },
    {
      contentUnitId: '6249',
      kind: 'PRACTICE',
      element: 'exercise',
      required: false,
      partIndex: 2,
      pairedExampleUnitId: '6230',
    },
    {
      contentUnitId: '6250',
      kind: 'PRACTICE',
      element: 'exercise',
      required: false,
      partIndex: 2,
      pairedExampleUnitId: '6230',
    },
  ],
  exercisePolicy: { maxExercises: 3, maxExerciseSlides: 2, minExercises: 2, minExerciseSlides: 1 },
};

const FACTS: Record<string, BookUnitFacts> = {
  '6234': { itemLabels: ['1A', '1B'], hiddenSteps: [] },
  '6247': { itemLabels: [], hiddenSteps: [], questionNumbers: [1] },
  '6249': { itemLabels: [], hiddenSteps: [], questionNumbers: [11, 12, 13, 14] },
  '6250': { itemLabels: [], hiddenSteps: [] },
};

const approved = (contentUnitId: string, label: string, value: number): KafuoTeacherGuideItem => ({
  contentUnitId,
  label,
  status: 'approved',
  answer: { type: 'number', value },
});

function guide(items: KafuoTeacherGuideItem[]): KafuoTeacherGuide {
  return { guideId: 'tg-1', items };
}

describe('parseGuideLabel', () => {
  it.each([
    ['1A', 1, 'A'],
    ['ex 11b', 11, 'B'],
    ['س١١', 11, null],
    ['11', 11, null],
    ['3 ب', 3, 'B'],
    ['(2)', 2, null],
  ])('%s', (label, number, letter) => {
    expect(parseGuideLabel(label)).toEqual({ number, letter });
  });

  it('gives no number for a label that is not an item', () => {
    expect(parseGuideLabel('مسألة مفتوحة')).toEqual({ number: null, letter: null });
  });
});

describe('resolveTeacherGuide', () => {
  it('matches by OUR labels and question numbers, never by a number the unit lacks', () => {
    const resolved = resolveTeacherGuide(
      guide([
        approved('6249', 'ex 12', 72),
        approved('6234', '1B', 5),
        approved('6249', '15', 3),
        approved('6234', '2A', 3),
        approved('6230', '1', 4),
        { contentUnitId: '6249', label: '13', status: 'doubtful' },
        { contentUnitId: '6247', label: '1', status: 'settled' },
      ]),
      BOOK,
      FACTS,
    );
    expect(resolved.keyed.map((item) => `${item.contentUnitId}/${item.display}`)).toEqual([
      '6234/1B',
      '6249/س12',
    ]);
    expect(resolved.unresolved.map((item) => item.label)).toEqual(['15', '2A', '1']);
    expect(resolved.exerciseStatuses).toEqual({
      '6249': { '12': 'keyed', '13': 'held' },
      '6247': { '*': 'held' },
    });
  });

  it('formats each answer kind for the writers', () => {
    expect(formatGuideAnswer({ type: 'number', value: 11.25, unit: 'ريال' })).toBe('11.25 ريال');
    expect(formatGuideAnswer({ type: 'number', value: 72, approximate: true })).toBe('تقريبًا 72');
    expect(formatGuideAnswer({ type: 'bool', value: false })).toBe('خاطئة');
    expect(formatGuideAnswer({ type: 'choice', value: 'C' })).toBe('C');
    expect(formatGuideAnswer({ type: 'text', value: 'شوال' })).toBe('شوال');
  });
});

describe('g5.v11 exercise selection', () => {
  const v10Selection = selectExercises(teacherParityBook(BOOK, V10, FACTS)!, FACTS);

  it('is the g5.v10 selection on g5.v10 even when a guide is passed', () => {
    const book = teacherParityBook(BOOK, V10, FACTS, guide([approved('6249', '14', 1)]))!;
    expect(book.exerciseGuide).toBeUndefined();
    expect(selectExercises(book, FACTS)).toEqual(v10Selection);
  });

  it('is the g5.v10 selection on g5.v11 when the guide marks no exercise', () => {
    const book = teacherParityBook(BOOK, V11, FACTS, guide([approved('6234', '1A', 2)]))!;
    expect(selectExercises(book, FACTS)).toEqual(v10Selection);
  });

  it('never selects a held item and prefers a keyed one, keeping the caps', () => {
    const book = teacherParityBook(
      BOOK,
      V11,
      FACTS,
      guide([
        { contentUnitId: '6247', label: '1', status: 'changed' },
        { contentUnitId: '6249', label: '11', status: 'doubtful' },
        approved('6249', '14', 9),
      ]),
    )!;
    const selection = selectExercises(book, FACTS)!;
    const picked = selection.slides.flatMap((ids, index) =>
      ids.flatMap((id) =>
        (selection.slideQuestions?.[index]?.[id] ?? [0]).map((question) => `${id}:${question}`),
      ),
    );
    expect(picked).not.toContain('6247:0');
    expect(picked).not.toContain('6249:11');
    expect(picked).toContain('6249:14');
    expect(picked.length).toBeLessThanOrEqual(BOOK.exercisePolicy!.maxExercises);
    // Book order on the slides, whatever the pick order.
    const questions = picked
      .filter((entry) => entry.startsWith('6249:'))
      .map((entry) => Number(entry.split(':')[1]));
    expect(questions).toEqual([...questions].sort((a, b) => a - b));
  });

  it('keeps the g5.v10 set when every usable exercise is held (never a paused plan)', () => {
    const book = teacherParityBook(
      BOOK,
      V11,
      FACTS,
      guide([
        { contentUnitId: '6247', label: '1', status: 'doubtful' },
        ...[11, 12, 13, 14].map(
          (n): KafuoTeacherGuideItem => ({
            contentUnitId: '6249',
            label: String(n),
            status: 'changed',
          }),
        ),
        { contentUnitId: '6250', label: '1', status: 'doubtful' },
      ]),
    )!;
    expect(selectExercises(book, FACTS)?.unitIds).toEqual(v10Selection?.unitIds);
  });
});

// The planned lesson around the check and one exercise slide.
function outlines(): SceneOutline[] {
  const slide = (id: string, role: string, units: string[], keyPoints: string[]): SceneOutline =>
    ({
      id,
      type: 'slide',
      title: id,
      description: `plan of ${id}`,
      keyPoints,
      order: 0,
      slideType: 'content',
      contentRole: role,
      sourceContentUnitIds: units,
    }) as SceneOutline;
  return [
    slide(
      'try-1',
      'check_understanding',
      ['6234'],
      ['1A) أوجد الحد التالي', '1B) هل التخمين صحيح؟'],
    ),
    slide('sol-1', 'worked_example', ['6234'], ['نحسب الفرق بين الحدود']),
    slide('ex-1', 'worked_example', ['6249'], ['نحل السؤالين 11 و 12']),
  ].map((outline, index) => ({ ...outline, order: index + 1 }));
}

describe('approved answers in first (plan §8 table)', () => {
  const resolved = resolveTeacherGuide(
    guide([approved('6234', '1A', 12), approved('6249', '12', 71.9), approved('6249', '14', 3)]),
    BOOK,
    FACTS,
  );
  const slideQuestions = [{ '6249': [11, 12] }];
  const withAttempts = insertAttemptQuizzes(outlines(), BOOK, {
    facts: FACTS,
    exerciseSlideQuestions: slideQuestions,
  });
  const plans = guideOutlinePlans(withAttempts, BOOK, resolved, { slideQuestions, facts: FACTS });
  const injected = injectGuideAnswers(withAttempts, plans);
  const byId = new Map(injected.map((outline) => [outline.id, outline]));

  it('keeps native guide text private to the matching solution Writer and quiz content', () => {
    const native = withAttempts.map((outline): SceneOutline => {
      if (outline.type !== 'slide') return outline;
      const { slideType: _slideType, contentRole, ...rest } = outline;
      return { ...rest, type: 'whiteboard-episode', teachingRole: contentRole };
    });
    const nativePlans = guideOutlinePlans(native, BOOK, resolved, { slideQuestions, facts: FACTS });
    expect(nativePlans).toEqual(plans);
    const guard = createGuideAnswerGuard({ unitTexts: new Map() });
    guard.usePlans(nativePlans);
    const stored = injectGuideAnswers(native, nativePlans);
    for (const entry of stored) {
      if (entry.type === 'quiz') {
        expect(entry.description).toContain('HIDDEN ANSWER KEY');
        expect(withoutHiddenAnswerKey(entry)).toEqual(native.find((x) => x.id === entry.id));
        continue;
      }
      expect(entry).toBe(native.find((x) => x.id === entry.id));
      const writer = whiteboardSolutionWriterOutline(entry, guard);
      if (entry.id === 'try-1') expect(writer).toBe(entry);
      if (entry.id === 'sol-1') {
        expect(writer.description).toContain('الإجابة (1A): 12');
        expect(writer.description).not.toContain('71.9');
      }
      if (entry.id === 'ex-1') {
        expect(writer.description).toContain('71.9');
        expect(writer.description).not.toContain('الإجابة (1A)');
      }
      expect(writer.keyPoints).toBe(entry.keyPoints);
      expect(writer).not.toHaveProperty('suggestedImageIds');
      expect(writer).not.toHaveProperty('imagePlans');
    }
    const alone = stored.find((x) => x.id === 'sol-1')!;
    guard.usePlans(guideOutlinePlans([alone], BOOK, resolved, { facts: FACTS }));
    expect(whiteboardSolutionWriterOutline(alone, guard)).toBe(alone);
    guard.usePlans(
      guideOutlinePlans([alone], BOOK, resolved, { facts: FACTS, oneSlideChecks: true }),
    );
    expect(whiteboardSolutionWriterOutline(alone, guard).description).toContain('الإجابة (1A): 12');
  });

  it('maps each outline to the items it solves, tries or asks', () => {
    // The check slide solves its two items; the exercise slide its two questions.
    expect(plans.get('sol-1')).toMatchObject({ role: 'solution', solves: 2 });
    expect(plans.get('sol-1')!.items.map((item) => item.display)).toEqual(['1A']);
    expect(plans.get('try-1')).toMatchObject({ role: 'try' });
    expect(plans.get('try-1-attempt')!.items.map((item) => item.display)).toEqual(['1A']);
    // Question 14 is not on this slide; question 12 is.
    expect(plans.get('ex-1')!.items.map((item) => item.display)).toEqual(['س12']);
    expect(plans.get('ex-1')).toMatchObject({ solves: 2 });
    expect(plans.get('ex-1-attempt')!.items.map((item) => item.display)).toEqual(['س12']);
    // Without the unit texts, no attempt question can be told (review finding 6).
    expect(plans.get('ex-1-attempt')!.questionOf).toEqual({ '6249|12': null });
  });

  it('gives the solution slide the answer as key points and a writer instruction', () => {
    const solution = byId.get('sol-1')!;
    expect(solution.keyPoints).toContain(`${SOLUTION_KEY_POINT_PREFIX} (1A): 12`);
    expect(solution.description).toContain('- الإجابة (1A): 12');
    expect(solution.description).toContain('Never write «المعتمدة»');
    expect(byId.get('ex-1')!.keyPoints).toContain(`${SOLUTION_KEY_POINT_PREFIX} (س12): 71.9`);
  });

  it('gives the attempt a hidden key in its description, never in its key points', () => {
    for (const id of ['try-1-attempt', 'ex-1-attempt']) {
      const attempt = byId.get(id)!;
      const before = withAttempts.find((outline) => outline.id === id)!;
      expect(attempt.keyPoints).toEqual(before.keyPoints);
      expect(attempt.description).toContain('HIDDEN ANSWER KEY (g5.v11)');
    }
    expect(byId.get('try-1-attempt')!.description).toContain('- item 1A: 12');
  });

  it('never touches a try-it slide', () => {
    expect(byId.get('try-1')).toBe(withAttempts.find((outline) => outline.id === 'try-1'));
  });

  it('is idempotent on a resumed outline', () => {
    expect(injectGuideAnswers(injected, plans)).toBe(injected);
  });

  it('cuts the hidden key off before the narration writer (review finding 1)', () => {
    const attempt = byId.get('try-1-attempt')!;
    const spoken = withoutHiddenAnswerKey(attempt);
    expect(spoken.description).not.toContain('HIDDEN ANSWER KEY');
    expect(spoken.description).not.toContain('12');
    expect(spoken.description).toBe(withAttempts.find((o) => o.id === attempt.id)!.description);
    // Every other outline is returned as it is (g5.v8–v10 never carry a key).
    const plain = byId.get('try-1')!;
    expect(withoutHiddenAnswerKey(plain)).toBe(plain);
  });

  it('rebuilds a settled outline without the failing items (D-19)', () => {
    const exercise = byId.get('ex-1')!;
    const plan = plans.get('ex-1')!;
    const leftOut = withGuideItems(exercise, plan, [], plan.items);
    expect(leftOut.keyPoints.some((point) => point.startsWith(SOLUTION_KEY_POINT_PREFIX))).toBe(
      false,
    );
    expect(leftOut.description).not.toContain('71.9');
    expect(leftOut.description).toContain('LEFT OUT QUESTIONS (g5.v11)');
    expect(leftOut.description).toContain('- س12');
    // A resumed run rebuilds the same blocks from the guard's effective plans and its
    // left-out exercises: nothing is injected again.
    const resumed = injectGuideAnswers([leftOut], new Map(), new Map([['ex-1', plan.items]]));
    expect(resumed[0]).toBe(leftOut);
    // Unverified: no guide answer and no left-out note (the plain g5.v10 path).
    const unverified = withGuideItems(exercise, plan, []);
    expect(unverified.description).toBe(withAttempts.find((o) => o.id === 'ex-1')!.description);
    const attempt = withGuideItems(byId.get('ex-1-attempt')!, plans.get('ex-1-attempt')!, []);
    expect(attempt.description).not.toContain('HIDDEN ANSWER KEY');
  });
});

describe('re-review finding 1: a solution slide is keyed only after its check’s try', () => {
  const resolved = resolveTeacherGuide(
    guide([approved('6234', '1A', 12), approved('6249', '12', 71.9)]),
    BOOK,
    FACTS,
  );
  const [tryIt, solution, exercise] = outlines();
  const slideQuestions = [{ '6249': [11, 12] }];
  const plan = (lesson: SceneOutline[]) =>
    guideOutlinePlans(lesson, BOOK, resolved, { slideQuestions, facts: FACTS });

  it('keys a worked example placed after the try-it slide', () => {
    expect(plan([tryIt!, solution!]).get('sol-1')).toMatchObject({ role: 'solution' });
  });

  it('treats a worked example placed BEFORE the try (or with no try) as a try-side slide', () => {
    const before = plan([solution!, tryIt!]);
    expect(before.get('sol-1')).toMatchObject({ role: 'try' });
    expect(plan([solution!]).get('sol-1')).toMatchObject({ role: 'try' });
    // Never injected: the slide comes before the learner's try.
    const lesson = [solution!, tryIt!];
    expect(injectGuideAnswers(lesson, before)).toBe(lesson);
  });

  it('keys a mixed slide’s exercise and guards its untried check', () => {
    const mixed = { ...exercise!, sourceContentUnitIds: ['6249', '6234'] };
    const plans = plan([mixed, tryIt!]);
    expect(plans.get('ex-1')).toMatchObject({ role: 'solution' });
    expect(plans.get('ex-1')!.items.map((item) => item.display)).toEqual(['س12']);
    expect(plans.get('ex-1')!.beforeTry!.map((item) => item.display)).toEqual(['1A']);
    const [injected] = injectGuideAnswers([mixed], plans);
    expect(injected!.description).toContain('(س12): 71.9');
    expect(injected!.description).not.toContain('(1A)');
  });
});

describe('re-review finding 2: the guide blocks follow the CURRENT role', () => {
  const resolved = resolveTeacherGuide(guide([approved('6234', '1A', 12)]), BOOK, FACTS);
  const plansOf = (lesson: SceneOutline[]) =>
    guideOutlinePlans(lesson, BOOK, resolved, { facts: FACTS });
  const keyed = injectGuideAnswers(outlines(), plansOf(outlines()));
  const stale = keyed.find((outline) => outline.id === 'sol-1')!;

  it('strips a former solution slide that a correction made a check, then rebuilds nothing', () => {
    expect(stale.description).toContain('APPROVED FINAL ANSWERS');
    // A scenes-phase correction turned the solution slide into a check.
    const corrected = keyed.map((outline) =>
      outline.id === 'sol-1'
        ? { ...outline, contentRole: 'check_understanding' as const }
        : outline,
    );
    const resumed = injectGuideAnswers(corrected, plansOf(corrected));
    const now = resumed.find((outline) => outline.id === 'sol-1')!;
    expect(now.description).toBe('plan of sol-1');
    expect(now.keyPoints.some((point) => point.startsWith(SOLUTION_KEY_POINT_PREFIX))).toBe(false);
  });

  it('never lets a check attempt copy a stale key point', () => {
    const corrected = keyed.map((outline) =>
      outline.id === 'sol-1'
        ? { ...outline, contentRole: 'check_understanding' as const }
        : outline,
    );
    const withAttempts = insertAttemptQuizzes(withoutGuideAnswers(corrected), BOOK, {
      facts: FACTS,
    });
    const attempt = withAttempts.find((outline) => outline.id === 'sol-1-attempt')!;
    expect(attempt.keyPoints.some((point) => point.startsWith(SOLUTION_KEY_POINT_PREFIX))).toBe(
      false,
    );
    // The narration writer never reads one either, even on an outline that kept it.
    const copied = { ...attempt, keyPoints: [...attempt.keyPoints, stale.keyPoints.at(-1)!] };
    expect(
      withoutHiddenAnswerKey(copied).keyPoints.some((point) =>
        point.startsWith(SOLUTION_KEY_POINT_PREFIX),
      ),
    ).toBe(false);
    // A solution slide's own narration still follows its key points.
    expect(withoutHiddenAnswerKey(stale)).toBe(stale);
  });
});

describe('attempt questions told apart (review finding 6)', () => {
  const unitTexts = new Map([
    ['6234', '1A) الأعداد 3، 6، 9 … ما الحد التالي؟\n1B) هل التخمين «12 عدد زوجي» صحيح؟'],
    [
      '6249',
      [
        'استعمل الأنماط للإجابة:',
        '11) أسعار: 2، 4، 8، 16. ما العدد التالي؟',
        '12) إنتاج مصنع: 41.6، 51.8، 61.7. ما الإنتاج المتوقع؟',
        '13) ما الحد التالي في 5، 10، 15؟',
        '14) ما الحد التالي في 1، 3، 5؟',
      ].join('\n'),
    ],
  ]);
  const resolved = resolveTeacherGuide(
    guide([approved('6234', '1B', 1), approved('6249', '12', 71.9), approved('6249', '11', 32)]),
    BOOK,
    FACTS,
  );
  const slideQuestions = [{ '6249': [11, 12] }];
  const withAttempts = insertAttemptQuizzes(outlines(), BOOK, {
    facts: FACTS,
    unitTexts,
    exerciseSlideQuestions: slideQuestions,
  });
  const plans = guideOutlinePlans(withAttempts, BOOK, resolved, {
    slideQuestions,
    facts: FACTS,
    unitTexts,
  });

  it('ties each exercise item to the question of its own book statement', () => {
    const attempt = plans.get('ex-1-attempt')!;
    expect(attempt.questionCount).toBe(2);
    expect(attempt.questionOf).toEqual({ '6249|11': 0, '6249|12': 1 });
  });

  it('ties each check item to its label position', () => {
    expect(plans.get('try-1-attempt')!.questionOf).toEqual({ '6234|1B': 1 });
  });
});

describe('experiment 1 Dec 2026: keyed lettered parts are their own attempt questions', () => {
  // Item 214's shape: Q11 one item; Q12 has parts a) b) c), the guide keys 12a and 12c
  // (12b is a drawing). Before, Q12 was ONE attempt question bound to two answers.
  const unitTexts = new Map([
    [
      '6249',
      [
        '11) اكتب معادلة المستقيم الموازي.',
        '12) عروض: يقارن سلمان بين عرضين.',
        'a) اكتب معادلة تمثل التكلفة الشهرية لكلّ من العرضين.',
        'b) مثّل كلتا المعادلتين بيانيًّا.',
        'c) إذا كان سلمان يريد الذهاب 7 مرات، فأي العرضين يختار؟',
        '13) ما الحد التالي في 5، 10، 15؟',
      ].join('\n'),
    ],
  ]);
  const resolved = resolveTeacherGuide(
    guide([approved('6249', '11', 9), approved('6249', '12a', 150), approved('6249', '12c', 170)]),
    BOOK,
    FACTS,
  );
  const slideQuestions = [{ '6249': [11, 12] }];
  const keyedParts = keyedExercisePartsOf(resolved.keyed);
  const withAttempts = insertAttemptQuizzes(outlines(), BOOK, {
    facts: FACTS,
    unitTexts,
    exerciseSlideQuestions: slideQuestions,
    keyedParts,
  });
  const plans = guideOutlinePlans(withAttempts, BOOK, resolved, {
    slideQuestions,
    facts: FACTS,
    unitTexts,
  });
  const injected = injectGuideAnswers(withAttempts, plans);
  const attemptOutline = injected.find((outline) => outline.id === 'ex-1-attempt')!;

  it('asks 11, 12a and 12c as three questions; the unkeyed drawing part is not asked', () => {
    expect(keyedParts.get('6249')?.get(12)).toEqual(['a', 'c']);
    expect(attemptOutline.keyPoints).toHaveLength(3);
    expect(attemptOutline.keyPoints[1]).toContain('اكتب معادلة تمثل التكلفة');
    expect(attemptOutline.keyPoints[1]).not.toContain('مثّل كلتا');
    expect(attemptOutline.keyPoints[2]).toContain('7 مرات');
    expect(attemptOutline.keyPoints.join(' ')).not.toContain('مثّل كلتا');
  });

  it('binds each keyed item to its own question, one key per question', () => {
    const attempt = plans.get('ex-1-attempt')!;
    expect(attempt.questionCount).toBe(3);
    const indexes = Object.values(attempt.questionOf ?? {});
    expect(indexes).toEqual(expect.arrayContaining([0, 1, 2]));
    expect(new Set(indexes).size).toBe(indexes.length);
  });

  it('splits a SINGLE-question unit too, whose resolved items carry no question number', () => {
    // Item 214's real shape: unit 6852 prints only Q12, so the resolver stores number null.
    const single = new Map([
      [
        '6250',
        [
          '12) عروض: يقارن سلمان بين عرضين.',
          'a) اكتب معادلة تمثل التكلفة الشهرية لكلّ من العرضين.',
          'b) مثّل كلتا المعادلتين بيانيًّا.',
          'c) إذا كان سلمان يريد الذهاب 7 مرات، فأي العرضين يختار؟',
        ].join('\n'),
      ],
    ]);
    const guideSingle = resolveTeacherGuide(
      guide([approved('6250', '12a', 150), approved('6250', '12c', 170)]),
      BOOK,
      FACTS,
    );
    expect(guideSingle.keyed.map((item) => [item.number, item.letter])).toEqual([
      [null, 'A'],
      [null, 'C'],
    ]);
    const slide = {
      id: 'ex-s',
      type: 'slide',
      title: 'ex-s',
      description: 'plan',
      keyPoints: ['نحل السؤال 12'],
      order: 1,
      slideType: 'content',
      contentRole: 'worked_example',
      sourceContentUnitIds: ['6250'],
    } as SceneOutline;
    const withSingle = insertAttemptQuizzes([slide], BOOK, {
      facts: FACTS,
      unitTexts: single,
      keyedParts: keyedExercisePartsOf(guideSingle.keyed),
    });
    const attempt = withSingle.find((outline) => outline.id === 'ex-s-attempt')!;
    expect(attempt.keyPoints).toHaveLength(2);
    expect(attempt.keyPoints[0]).toContain('اكتب معادلة تمثل التكلفة');
    expect(attempt.keyPoints[1]).toContain('7 مرات');
    const plansSingle = guideOutlinePlans(withSingle, BOOK, guideSingle, {
      facts: FACTS,
      unitTexts: single,
    });
    const indexes = Object.values(plansSingle.get('ex-s-attempt')?.questionOf ?? {});
    expect(new Set(indexes)).toEqual(new Set([0, 1]));
  });

  it('owner, 2 Dec 2026 (lesson 350): two keyed parts on one unsplit question bind to no question', () => {
    // The book prints no part lines the attempt can split, so 12a and 12c share Q12's one
    // statement: neither item may be checked or re-keyed on it.
    const whole = new Map([['6250', '12) عروض: يقارن سلمان بين عرضين، ويختار الأوفر.']]);
    const guideWhole = resolveTeacherGuide(
      guide([approved('6250', '12a', 150), approved('6250', '12c', 170)]),
      BOOK,
      FACTS,
    );
    const slide = {
      id: 'ex-w',
      type: 'slide',
      title: 'ex-w',
      description: 'plan',
      keyPoints: ['نحل السؤال 12'],
      order: 1,
      slideType: 'content',
      contentRole: 'worked_example',
      sourceContentUnitIds: ['6250'],
    } as SceneOutline;
    const withWhole = insertAttemptQuizzes([slide], BOOK, {
      facts: FACTS,
      unitTexts: whole,
      keyedParts: keyedExercisePartsOf(guideWhole.keyed),
    });
    const plansWhole = guideOutlinePlans(withWhole, BOOK, guideWhole, {
      facts: FACTS,
      unitTexts: whole,
    });
    const questionOf = plansWhole.get('ex-w-attempt')?.questionOf ?? {};
    expect(Object.values(questionOf).every((index) => index === null)).toBe(true);
  });

  it('names the question of every answer in the hidden key, in question order', () => {
    const description = attemptOutline.description;
    const q1 = description.indexOf('- question 1 (book item');
    const q2 = description.indexOf('- question 2 (book item');
    const q3 = description.indexOf('- question 3 (book item');
    expect(q1).toBeGreaterThan(-1);
    expect(q2).toBeGreaterThan(q1);
    expect(q3).toBeGreaterThan(q2);
    expect(description).toContain("never with another item's");
  });
});

describe('an item’s own question text (review finding 3)', () => {
  const check = '1A) الأعداد 3، 6، 9 … ما الحد التالي؟\n1B) هل العدد 12 زوجي؟';
  const exercise = 'المثال 3 12) كم ضلعًا للمضلع ذي 7 أضلاع؟\n13) كم وجهًا للمكعب؟';

  it('cuts a check item from its label to the next one, the label out', () => {
    const text = guideItemQuestionText(check, { element: 'try_it', number: 1, letter: 'A' });
    expect(text).toContain('3، 6، 9');
    expect(text).not.toContain('12');
    expect(text).not.toContain('1A');
  });

  it('reads one exercise question without its number or margin header', () => {
    const text = guideItemQuestionText(exercise, { element: 'exercise', number: 12, letter: null });
    expect(text).toContain('7 أضلاع');
    expect(text).not.toMatch(/12|المثال|وجه/u);
  });

  it('falls back to the unit text with every label out when the item is not printed', () => {
    const text = guideItemQuestionText(exercise, { element: 'exercise', number: 40, letter: null });
    expect(text).not.toMatch(/(?:^|\s)(?:12|13)\)/u);
    expect(text).toContain('7');
  });
});

describe('model answers of proofs and open questions (owner, 17 Nov 2026)', () => {
  const PROOF = 'المعطيات: 3، 6، 9.\n\nالبرهان: كل حد يزيد 3 على الذي قبله.';
  const POSSIBLE = 'إجابة ممكنة: 61.7 + 10 تقريبًا.';
  const LATER = 'برهان السؤال 14 لا يُعطى هنا.';
  const reference = (
    contentUnitId: string,
    label: string,
    kind: 'proof' | 'possible',
    text: string,
  ): KafuoTeacherGuideItem => ({
    contentUnitId,
    label,
    status: 'reference',
    modelAnswer: { kind, text },
  });
  // The check slide holds a keyed item beside a model answer; the exercise slide only
  // model answers.
  const keyedItems = [approved('6234', '1A', 12)];
  const modelItems = [
    reference('6234', '1B', 'proof', PROOF),
    reference('6249', '12', 'possible', POSSIBLE),
    reference('6249', '14', 'proof', LATER),
    { contentUnitId: '6249', label: '13', status: 'reference' as const },
  ];
  const plainResolved = resolveTeacherGuide(guide(keyedItems), BOOK, FACTS);
  const resolved = resolveTeacherGuide(guide([...modelItems, ...keyedItems]), BOOK, FACTS);
  const slideQuestions = [{ '6249': [11, 12] }];
  const withAttempts = insertAttemptQuizzes(outlines(), BOOK, {
    facts: FACTS,
    exerciseSlideQuestions: slideQuestions,
  });
  const planOf = (guideAnswers: typeof resolved, lesson = withAttempts) =>
    guideOutlinePlans(lesson, BOOK, guideAnswers, { slideQuestions, facts: FACTS });
  const plainPlans = planOf(plainResolved);
  const plans = planOf(resolved);
  const injected = injectGuideAnswers(withAttempts, plans);
  const byId = new Map(injected.map((outline) => [outline.id, outline]));
  const plainById = new Map(
    injectGuideAnswers(withAttempts, plainPlans).map((outline) => [outline.id, outline]),
  );
  const planned = new Map(withAttempts.map((outline) => [outline.id, outline]));

  it('lists them apart, in book order, never as keys and never in `answer`', () => {
    expect(resolved.modelAnswers.map((item) => `${item.contentUnitId}/${item.display}`)).toEqual([
      '6234/1B',
      '6249/س12',
      '6249/س14',
    ]);
    expect(resolved.modelAnswers[0]!.modelAnswer).toEqual({ kind: 'proof', text: PROOF });
    expect(resolved.modelAnswers.some((item) => 'answer' in item)).toBe(false);
    // The keyed items and the exercise marks are exactly those of the guide without them.
    expect(resolved.keyed).toEqual(plainResolved.keyed);
    expect(resolved.exerciseStatuses).toEqual(plainResolved.exerciseStatuses);
    expect(plainResolved.modelAnswers).toEqual([]);
  });

  it('plans them on the solution slides only, after the try, and keeps every key as it was', () => {
    expect(plans.get('sol-1')!.modelAnswers!.map((item) => item.display)).toEqual(['1B']);
    // A slide with no keyed item still gets its writer's model answers.
    expect(plainPlans.has('ex-1')).toBe(false);
    expect(plans.get('ex-1')).toMatchObject({ role: 'solution', items: [], solves: 2 });
    // Question 14 is not on this slide.
    expect(plans.get('ex-1')!.modelAnswers!.map((item) => item.display)).toEqual(['س12']);
    for (const [id, plan] of plainPlans) {
      const { modelAnswers: _modelAnswers, ...rest } = plans.get(id)!;
      expect(rest).toEqual(plan);
    }
    for (const id of ['try-1', 'try-1-attempt']) {
      expect(plans.get(id)!.modelAnswers).toBeUndefined();
    }
    expect(plans.has('ex-1-attempt')).toBe(plainPlans.has('ex-1-attempt'));
  });

  it('gives the solution writer the model answer, never as a key point', () => {
    const solution = byId.get('sol-1')!;
    expect(solution.description).toContain('GUIDE MODEL ANSWERS (g5.v11)');
    expect(solution.description).toContain('- item 1B (proof):\n  المعطيات: 3، 6، 9.\n  \n');
    expect(solution.description).toContain('  البرهان: كل حد يزيد 3 على الذي قبله.');
    expect(solution.description).toContain('Never write «دليل المعلم» or «الدليل»');
    // The keyed blocks are unchanged around it.
    expect(solution.description).toContain('- الإجابة (1A): 12');
    expect(solution.keyPoints).toEqual(plainById.get('sol-1')!.keyPoints);
    const exercise = byId.get('ex-1')!;
    expect(exercise.description).toContain(
      '- item س12 (one possible answer; other correct answers exist):',
    );
    expect(exercise.description).toContain(POSSIBLE);
    expect(exercise.description).not.toContain(LATER);
    expect(exercise.keyPoints).toEqual(planned.get('ex-1')!.keyPoints);
  });

  it('never reaches a try-it slide, an attempt, or a narration before the try', () => {
    expect(byId.get('try-1')).toBe(planned.get('try-1'));
    for (const outline of injected) {
      if (outline.contentRole === 'worked_example' && outline.type === 'slide') continue;
      const text = `${outline.description}\n${outline.keyPoints.join('\n')}`;
      for (const model of [PROOF, POSSIBLE, LATER, 'GUIDE MODEL ANSWERS']) {
        expect(text).not.toContain(model.split('\n')[0]!);
      }
      expect(withoutHiddenAnswerKey(outline).description).not.toContain('GUIDE MODEL ANSWERS');
    }
    // A worked example before the check's try (or with no try) gets none.
    const [tryIt, solution] = outlines();
    const before = planOf(resolved, [solution!, tryIt!]);
    expect(before.get('sol-1')).toMatchObject({ role: 'try' });
    expect(before.get('sol-1')!.modelAnswers).toBeUndefined();
    const lesson = [solution!, tryIt!];
    expect(injectGuideAnswers(lesson, before)).toBe(lesson);
  });

  it('never changes a try-side plan: a slide guarding a check before its try keeps it', () => {
    // A worked example citing the check BEFORE its try (keyed 1A) and the exercise whose
    // question 12 carries a model answer: still the plain try-side plan, leak-checked.
    const [tryIt, , exercise] = outlines();
    const mixed = { ...exercise!, sourceContentUnitIds: ['6249', '6234'] };
    const lesson = [mixed, tryIt!];
    const withModels = planOf(resolved, lesson);
    expect(withModels.get('ex-1')).toEqual({
      role: 'try',
      items: plainResolved.keyed.filter((item) => item.display === '1A'),
    });
    expect(withModels.get('ex-1')).toEqual(planOf(plainResolved, lesson).get('ex-1'));
    expect(injectGuideAnswers(lesson, withModels)).toBe(lesson);
  });

  it('is idempotent, and is taken out with the other guide blocks', () => {
    expect(injectGuideAnswers(injected, plans)).toBe(injected);
    const clean = withoutGuideAnswers(injected);
    for (const outline of clean) {
      expect(outline.description).toBe(planned.get(outline.id)!.description);
    }
    // A former solution slide that a correction made a check keeps nothing.
    const corrected = injected.map((outline) =>
      outline.id === 'ex-1' ? { ...outline, contentRole: 'check_understanding' as const } : outline,
    );
    const resumed = injectGuideAnswers(corrected, planOf(resolved, corrected));
    expect(resumed.find((outline) => outline.id === 'ex-1')!.description).toBe('plan of ex-1');
  });

  it('stays with the guard’s effective plans, and leaves with its question (D-19)', () => {
    const guard = createGuideAnswerGuard({ unitTexts: new Map() });
    guard.usePlans(plans);
    const effective = guard.effectivePlans();
    expect(effective.get('ex-1')!.modelAnswers!.map((item) => item.display)).toEqual(['س12']);
    expect(injectGuideAnswers(withAttempts, effective, guard.leftOut())).toEqual(injected);
    // A keyed part that leaves the slide takes its question's model answer with it.
    const parts = resolveTeacherGuide(
      guide([approved('6249', '12a', 5), reference('6249', '12b', 'proof', PROOF)]),
      BOOK,
      FACTS,
    );
    const partPlans = planOf(parts);
    const plan = partPlans.get('ex-1')!;
    expect(plan.items.map((item) => item.display)).toEqual(['س12a']);
    expect(plan.modelAnswers!.map((item) => item.display)).toEqual(['س12b']);
    const exercise = injectGuideAnswers(withAttempts, partPlans).find((o) => o.id === 'ex-1')!;
    const leftOut = withGuideItems(exercise, plan, [], plan.items);
    expect(leftOut.description).toContain('LEFT OUT QUESTIONS (g5.v11)');
    expect(leftOut.description).not.toContain('GUIDE MODEL ANSWERS');
    // Unverified (no key, nothing left out): the model answer stays for the writer.
    expect(withGuideItems(exercise, plan, []).description).toContain('- item س12b (proof):');
  });

  it('is withheld from the learner delivery of a quiz', () => {
    const quiz = {
      type: 'quiz',
      questions: [
        {
          id: 'q1',
          type: 'short_answer',
          question: 'أثبت أن الحد التالي 12',
          answer: [PROOF],
          analysis: PROOF,
          commentPrompt: POSSIBLE,
          modelAnswer: { kind: 'proof', text: PROOF },
          points: 1,
        },
      ],
    };
    const delivered = JSON.stringify(sanitizeLearnerDelivery({ scenes: [{ content: quiz }] }));
    expect(delivered).not.toContain('البرهان');
    expect(delivered).not.toContain(POSSIBLE);
    expect(delivered).not.toContain('modelAnswer');
    expect(delivered).toContain('أثبت أن الحد التالي 12');
  });
});

describe('answer drawings of «مثّل بيانيًا» questions (owner, 17 Nov 2026)', () => {
  const IMAGE = { checksumSha256: 'c'.repeat(64), mimeType: 'image/png' as const, sizeBytes: 900 };
  const drawing = (contentUnitId: string, label: string, text?: string): KafuoTeacherGuideItem => ({
    contentUnitId,
    label,
    status: 'reference',
    modelAnswer: { kind: 'figure', image: IMAGE, ...(text ? { text } : {}) },
  });
  // Items 0 (check 1B), 1 (exercise 12, with a note), 2 (exercise 14, not on the slide),
  // then a keyed item: the drawings are `src-guide-1`, `src-guide-2` and `src-guide-3`.
  const items = [
    drawing('6234', '1B'),
    drawing('6249', '12', 'المستقيم يمر بالنقطتين (0، 1) و(2، 5).'),
    drawing('6249', '14'),
    approved('6234', '1A', 12),
  ];
  const attached = new Set(['src-guide-1', 'src-guide-2', 'src-guide-3']);
  const resolved = resolveTeacherGuide(guide(items), BOOK, FACTS, { attachedFigureIds: attached });
  const slideQuestions = [{ '6249': [11, 12] }];
  const withAttempts = insertAttemptQuizzes(outlines(), BOOK, {
    facts: FACTS,
    exerciseSlideQuestions: slideQuestions,
  });
  const planOf = (guideAnswers: typeof resolved, lesson = withAttempts) =>
    guideOutlinePlans(lesson, BOOK, guideAnswers, { slideQuestions, facts: FACTS });
  const plans = planOf(resolved);
  const injected = injectGuideAnswers(withAttempts, plans);
  const byId = new Map(injected.map((outline) => [outline.id, outline]));
  const planned = new Map(withAttempts.map((outline) => [outline.id, outline]));

  it('lists a drawing only when the run stored it, named by its place in the guide', () => {
    expect(guideFigureImageId(0)).toBe('src-guide-1');
    expect(isGuideFigureImageId('src-guide-12')).toBe(true);
    expect(isGuideFigureImageId('src-1')).toBe(false);
    expect(
      resolved.modelAnswers.map((item) => `${item.display}=${item.figureImageId ?? '-'}`),
    ).toEqual(['1B=src-guide-1', 'س12=src-guide-2', 'س14=src-guide-3']);
    // Without the option (every reader after the run), and for a drawing that failed:
    // as if never sent.
    expect(resolveTeacherGuide(guide(items), BOOK, FACTS).modelAnswers).toEqual([]);
    const partial = resolveTeacherGuide(guide(items), BOOK, FACTS, {
      attachedFigureIds: new Set(['src-guide-2']),
    });
    expect(partial.modelAnswers.map((item) => item.display)).toEqual(['س12']);
    expect(resolved.keyed).toEqual(resolveTeacherGuide(guide(items), BOOK, FACTS).keyed);
  });

  it('selects the drawing on the worked solution of its question only, after the try', () => {
    const solution = byId.get('sol-1')!;
    expect(solution.suggestedImageIds).toEqual(['src-guide-1']);
    expect(solution.imagePlans).toEqual([
      {
        imageId: 'src-guide-1',
        shows: 'the finished drawing that answers item 1B (its graph or figure)',
        teachingPoint: "how this drawing answers item 1B, after the item's working",
      },
    ]);
    expect(solution.description).toContain(
      '- item 1B (a drawing: image src-guide-1, attached to this slide; رسمة الإجابة في دليل المعلم مرفقة)',
    );
    expect(solution.description).toContain("Each attached drawing is the guide's drawing");
    const exercise = byId.get('ex-1')!;
    // Question 14 is solved on no slide: its drawing goes nowhere.
    expect(exercise.suggestedImageIds).toEqual(['src-guide-2']);
    expect(exercise.description).toContain(
      '- item س12 (a drawing: image src-guide-2, attached to this slide; رسمة الإجابة في دليل المعلم مرفقة):\n  المستقيم يمر بالنقطتين (0، 1) و(2، 5).',
    );
    expect(exercise.description).not.toContain('src-guide-3');
    // The keyed item keeps its blocks; key points get no drawing.
    expect(solution.description).toContain('- الإجابة (1A): 12');
    expect(solution.keyPoints.some((point) => point.includes('guide-'))).toBe(false);
  });

  it('never reaches a try-it slide, an attempt, or a slide before the try', () => {
    for (const outline of injected) {
      if (outline.type === 'slide' && outline.contentRole === 'worked_example') continue;
      expect(outline.suggestedImageIds ?? []).toEqual(
        planned.get(outline.id)!.suggestedImageIds ?? [],
      );
      expect(JSON.stringify(outline)).not.toContain('guide-');
      expect(JSON.stringify(outline)).not.toContain('رسمة');
    }
    expect(byId.get('try-1')).toBe(planned.get('try-1'));
    // A worked example before the check's try gets no drawing.
    const [tryIt, solution] = outlines();
    const lesson = [solution!, tryIt!];
    const before = planOf(resolved, lesson);
    expect(injectGuideAnswers(lesson, before)).toBe(lesson);
    // An attempt built from a resumed solution never copies its drawing.
    const resumed = insertAttemptQuizzes(withoutGuideAnswers(injected), BOOK, {
      facts: FACTS,
      exerciseSlideQuestions: slideQuestions,
    });
    for (const outline of resumed) expect(JSON.stringify(outline)).not.toContain('guide-');
  });

  it('keeps the planner’s own images, is idempotent, and is taken out with the guide blocks', () => {
    const withBook = withAttempts.map((outline) =>
      outline.id === 'ex-1'
        ? {
            ...outline,
            suggestedImageIds: ['src-4'],
            imagePlans: [{ imageId: 'src-4', shows: 'a table', teachingPoint: 'read it' }],
          }
        : outline,
    );
    const lesson = injectGuideAnswers(withBook, planOf(resolved, withBook));
    const exercise = lesson.find((outline) => outline.id === 'ex-1')!;
    expect(exercise.suggestedImageIds).toEqual(['src-4', 'src-guide-2']);
    expect(exercise.imagePlans!.map((plan) => plan.imageId)).toEqual(['src-4', 'src-guide-2']);
    expect(injectGuideAnswers(lesson, planOf(resolved, lesson))).toBe(lesson);
    const clean = withoutGuideAnswers(lesson);
    expect(clean.find((outline) => outline.id === 'ex-1')).toEqual(
      withBook.find((outline) => outline.id === 'ex-1'),
    );
    expect(withoutGuideAnswers(injected)).toEqual(withAttempts);
    // A drawing the planner somehow named on a try-it slide is taken out there.
    const stray = withAttempts.map((outline) =>
      outline.id === 'try-1' ? { ...outline, suggestedImageIds: ['src-guide-1'] } : outline,
    );
    const fixed = injectGuideAnswers(stray, planOf(resolved, stray));
    expect(fixed.find((outline) => outline.id === 'try-1')!.suggestedImageIds).toBeUndefined();
  });

  it('leaves the slide with its question (D-19), and stays without a key', () => {
    const parts = resolveTeacherGuide(
      guide([approved('6249', '12a', 5), drawing('6249', '12b')]),
      BOOK,
      FACTS,
      { attachedFigureIds: new Set(['src-guide-2']) },
    );
    const partPlans = planOf(parts);
    const plan = partPlans.get('ex-1')!;
    const exercise = injectGuideAnswers(withAttempts, partPlans).find((o) => o.id === 'ex-1')!;
    expect(exercise.suggestedImageIds).toEqual(['src-guide-2']);
    const leftOut = withGuideItems(exercise, plan, [], plan.items);
    expect(leftOut.suggestedImageIds).toBeUndefined();
    expect(leftOut.imagePlans).toBeUndefined();
    expect(leftOut.description).not.toContain('src-guide-2');
    // Unverified (no key, nothing left out): the drawing stays for the writer.
    expect(withGuideItems(exercise, plan, []).suggestedImageIds).toEqual(['src-guide-2']);
    // A drawing without a stored image adds nothing, even when a caller passes it.
    const { figureImageId: _id, ...unstored } = plan.modelAnswers![0]!;
    const without = withGuideItems(exercise, { ...plan, modelAnswers: [unstored] }, []);
    expect(without.suggestedImageIds).toBeUndefined();
    expect(without.description).not.toContain('GUIDE MODEL ANSWERS');
  });
});
