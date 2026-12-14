import { describe, expect, it } from 'vitest';

import {
  detectAttemptBoundaries,
  detectSceneAttemptBoundary,
  expectedAnswersFromTeacherGuide,
  isAttemptCue,
  isStrongAttemptCue,
  numbersIn,
  type BoundaryActionInput,
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';

/**
 * GTP DG1-WP3 T3 (D1 + D2): the deterministic attempt-boundary detector and the
 * protected-element classifier, on synthetic one-slide checks and exercise solutions.
 */

const ITEM = 'تحقق من فهمك\n1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
const CONTEXT: BoundaryDetectorContext = {
  units: [
    { contentUnitId: 'u-ex1', element: 'worked_example', text: 'مثال 1' },
    { contentUnitId: 'u-check', element: 'try_it', text: ITEM },
    { contentUnitId: 'u-exercise', element: 'exercise', text: '4) اكتب معادلة المستقيم.' },
  ],
  expectedAnswers: { 'u-check': ['y = 2x + 3'], 'u-exercise': ['y = 5x - 7'] },
};

const READ = 'الحين عندنا تحقق: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.';
const CUE = 'وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل.';
const SOLVE = 'نعوّض الميل والمقطع في الصيغة، فتطلع المعادلة واي يساوي اثنين إكس زائد ثلاثة.';

function check(
  speech: string[],
  options: {
    elements?: Array<Record<string, unknown>>;
    extra?: BoundarySceneInput['actions'];
  } = {},
): BoundarySceneInput {
  const actions: BoundaryActionInput[] = [
    { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
  ];
  speech.forEach((text, index) => {
    if (index === speech.length - 1 && speech.length > 2) {
      actions.push({ id: 'sp-solution', type: 'spotlight', elementId: 'el-solution' });
    }
    actions.push({ id: `s${index}`, type: 'speech', text });
  });
  actions.push(...(options.extra ?? []));
  return {
    id: 'scene-check',
    type: 'slide',
    order: 3,
    title: 'تحقق: الميل والمقطع',
    sourceContentUnitIds: ['u-check'],
    content: {
      type: 'slide',
      contentRole: 'worked_example',
      canvas: {
        elements: options.elements ?? [
          { id: 'el-title', type: 'text', content: '<p><strong>تحقق: الميل والمقطع</strong></p>' },
          {
            id: 'el-item',
            type: 'text',
            content: '<p>1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.</p>',
          },
          { id: 'el-solution', type: 'latex', latex: 'y=2x+3' },
          { id: 'el-step', type: 'text', content: '<p>نعوّض في الصيغة</p>' },
          { id: 'el-line', type: 'line' },
        ],
      },
    },
    actions,
  };
}

function detectOne(scene: BoundarySceneInput, context = CONTEXT) {
  return detectSceneAttemptBoundary([scene], 0, context);
}

describe('isAttemptCue (D1 step 1: the extended cue set)', () => {
  it('matches the canonical prompt cue, the real 214 cue and plural forms', () => {
    expect(isAttemptCue(CUE)).toBe(true);
    expect(
      isAttemptCue('وقفوا المقطع وحاولوا تحلون السؤال، وبعدين خلونا نشوف التعويض والرسم.'),
    ).toBe(true);
    expect(isAttemptCue('جرّبوا بأنفسكم قبل المتابعة.')).toBe(true);
    expect(isAttemptCue('خذ وقتك وفكّر.')).toBe(true);
    expect(isAttemptCue('الحين دورك.')).toBe(true);
  });

  it('never matches inside a word or the narrator’s own solving', () => {
    expect(isAttemptCue('يتوقف الجسم عن الحركة في الموقف الثاني.')).toBe(false);
    expect(isAttemptCue('جرّبنا التعويض فطلع الناتج صحيح.')).toBe(false);
    expect(isAttemptCue('نحاول نبسّط الطرف الأيسر.')).toBe(false);
    expect(isAttemptCue('هذي تجربة في المختبر.')).toBe(false);
    expect(isAttemptCue(undefined)).toBe(false);
  });
});

describe('numbersIn', () => {
  it('reads digits, Arabic-Indic digits, fractions and spoken numbers', () => {
    expect([...numbersIn('ميله ½ ومقطعه ٨')].sort()).toEqual(['1/2', '8']);
    expect([...numbersIn('\\frac{3}{4}x')]).toEqual(['3/4']);
    expect(numbersIn('خمسة وسبعون ريالًا').has('75')).toBe(true);
    expect(numbersIn('خمسة وسبعون ريالًا').has('5')).toBe(false);
    expect(numbersIn('واي يساوي ثمانية').has('8')).toBe(true);
  });
});

describe('detectSceneAttemptBoundary — one-slide check (D1 + D2)', () => {
  it('clean: items, one cue, then the solution; items shown, the rest held', () => {
    const scene = check([READ, CUE, SOLVE]);
    const result = detectOne(scene);
    expect(result).toMatchObject({
      candidate: 'one-slide-check',
      speechClass: 'clean',
      elementClass: 'separable',
      boundaryClass: 'clean',
      fullyProtected: false,
      checkUnitIds: ['u-check'],
      itemActionIds: ['s0'],
      cueActionIds: ['s1'],
      legacyValidator: 'agrees',
    });
    // The first held action is the spotlight that introduces the solution.
    expect(scene.actions![result.boundaryActionIndex!]!.id).toBe('sp-solution');
    expect(result.preReleaseActionIds).toEqual(['sp-item', 's0', 's1']);
    expect(result.protectedActionIds).toEqual(['sp-solution', 's2']);
    expect(result.itemElementIds).toEqual(['el-item']);
    expect(result.decorationElementIds).toEqual(['el-title', 'el-line']);
    expect(result.protectedElementIds).toEqual(['el-solution', 'el-step']);
  });

  it('missing: no cue → fully protected', () => {
    const result = detectOne(check([READ, SOLVE]));
    expect(result).toMatchObject({
      speechClass: 'missing',
      boundaryClass: 'missing',
      fullyProtected: true,
      boundaryActionIndex: null,
      preReleaseActionIds: [],
      itemElementIds: [],
    });
    expect(result.protectedElementIds).toEqual(['el-item', 'el-solution', 'el-step']);
  });

  it('mixed: the cue and the solution in the same speech action', () => {
    const result = detectOne(check([READ, `${CUE} ${SOLVE}`]));
    expect(result).toMatchObject({ speechClass: 'mixed', fullyProtected: true });
    expect(result.cueActionIds).toEqual(['s1']);
    expect(result.reasons).toContain('solution_in_cue_action');
  });

  it('a short signpost after the cue in the same action is not a solution', () => {
    const result = detectOne(check([READ, `${CUE} بعدها نشوف الخطوات مع بعض.`, SOLVE]));
    expect(result.speechClass).toBe('clean');
  });

  it('ambiguous: an answer before the first cue', () => {
    const result = detectOne(check([`${READ} الجواب: y = 2x + 3`, CUE, SOLVE]), {
      ...CONTEXT,
      expectedAnswers: { 'u-check': ['y = 2x + 3', '5'] },
    });
    expect(result.speechClass).toBe('ambiguous');
    expect(result.reasons).toContain('solution_step_before_cue');
    const spoken = detectOne(check(['السؤال: المقطع ثلاثة، والناتج خمسة.', CUE, SOLVE]), {
      ...CONTEXT,
      expectedAnswers: { 'u-check': ['5'] },
    });
    expect(spoken.speechClass).toBe('ambiguous');
    expect(spoken.reasons).toContain('answer_before_cue');
  });

  it('givens the items print are no answer evidence', () => {
    const result = detectOne(check([READ, CUE, SOLVE]), {
      ...CONTEXT,
      expectedAnswers: { 'u-check': ['3'] },
    });
    expect(result.speechClass).toBe('clean');
  });

  it('ambiguous: several cue candidates apart, or no solution after the cue', () => {
    expect(
      detectOne(check([READ, CUE, SOLVE, 'جرّبوا تحلونها بأنفسكم مرة ثانية.'])).speechClass,
    ).toBe('ambiguous');
    const last = detectOne(check([READ, CUE]));
    expect(last.speechClass).toBe('ambiguous');
    expect(last.reasons).toContain('no_solution_after_cue');
  });

  it('adjacent cue actions are one cue', () => {
    const result = detectOne(check([READ, 'وقف المقطع الحين.', 'وجرّب تحل بنفسك.', SOLVE]));
    expect(result.speechClass).toBe('clean');
    expect(result.cueActionIds).toEqual(['s1', 's2']);
  });

  it('the old validator disagreeing downgrades clean to ambiguous', () => {
    // «حاولوا تحلونها بأنفسكم» is a cue here, but the old pause regex has no branch for it.
    const result = detectOne(check([READ, 'حاولوا تحلونها بأنفسكم.', SOLVE]));
    expect(result).toMatchObject({
      speechClass: 'ambiguous',
      legacyValidator: 'disagrees',
      fullyProtected: true,
    });
    expect(result.reasons).toContain('legacy_validator_missing_pause');
  });

  it('unsafe-split: a shown item element carries the answer', () => {
    const result = detectOne(
      check([READ, CUE, SOLVE], {
        elements: [
          {
            id: 'el-item',
            type: 'text',
            content:
              '<p>1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3. الحل: y = 2x + 3، والناتج 5</p>',
          },
          { id: 'el-solution', type: 'latex', latex: 'y=2x+3' },
        ],
      }),
      { ...CONTEXT, expectedAnswers: { 'u-check': ['5'] } },
    );
    expect(result).toMatchObject({
      speechClass: 'clean',
      elementClass: 'unsafe-split',
      boundaryClass: 'unsafe-split',
      fullyProtected: true,
      itemElementIds: [],
    });
    expect(result.reasons).toContain('answer_in_item_element');
    // D3: the clean item reading is still heard; the canvas waits.
    expect(result.preReleaseActionIds).toEqual(['s0', 's1']);
  });

  it('unsafe-split: an image spotlighted before the boundary (its source is unproven)', () => {
    const scene = check([READ, CUE, SOLVE], {
      elements: [
        {
          id: 'el-item',
          type: 'text',
          content: '<p>1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.</p>',
        },
        { id: 'el-figure', type: 'image', src: '/x.png' },
      ],
    });
    scene.actions = [
      { id: 'sp-fig', type: 'spotlight', elementId: 'el-figure' },
      ...scene.actions!,
    ];
    const result = detectOne(scene);
    expect(result.elementClass).toBe('unsafe-split');
    expect(result.reasons).toContain('item_image_unverified');
  });

  it('a formula sharing digits with the items is never an item', () => {
    const result = detectOne(
      check([READ, CUE, SOLVE], {
        elements: [
          {
            id: 'el-item',
            type: 'text',
            content: '<p>1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.</p>',
          },
          { id: 'el-check', type: 'latex', latex: '3=2(0)+3' },
          { id: 'el-label', type: 'latex', latex: 'A' },
        ],
      }),
    );
    expect(result.itemElementIds).toEqual(['el-item']);
    expect(result.protectedElementIds).toEqual(['el-check', 'el-label']);
  });

  it('without a book map, a «تحقق» worked example is still a candidate (fails safe)', () => {
    const result = detectOne(check([READ, CUE, SOLVE]), {});
    expect(result.candidate).toBe('one-slide-check');
    expect(result.reasons).toContain('unit_map_missing_title_fallback');
    // No item text to verify the shown element against: D2's spotlight rule decides.
    expect(result.speechClass).toBe('clean');
  });
});

describe('detectAttemptBoundaries — other candidates', () => {
  const quiz = (id: string, outlineId: string, units: string[]): BoundarySceneInput => ({
    id,
    type: 'quiz',
    outlineId,
    sourceContentUnitIds: units,
    actions: [{ id: `${id}-s`, type: 'speech', text: 'خذ وقتك وجرّب تحل الأسئلة بنفسك.' }],
  });
  const solution: BoundarySceneInput = {
    id: 'scene-solution',
    type: 'slide',
    title: 'حل التمرين ٤',
    outlineId: 'scene_9',
    sourceContentUnitIds: ['u-exercise'],
    content: {
      type: 'slide',
      contentRole: 'worked_example',
      canvas: {
        elements: [
          { id: 'el-title', type: 'text', content: '<p>حل التمرين ٤</p>' },
          { id: 'el-answer', type: 'latex', latex: 'y=5x-7' },
        ],
      },
    },
    actions: [
      { id: 'a0', type: 'spotlight', elementId: 'el-answer' },
      { id: 'a1', type: 'speech', text: 'نعوّض فتطلع المعادلة.' },
    ],
  };

  it('an exercise solution after its attempt quiz: boundary at the scene start, all held', () => {
    const [attempt, result] = detectAttemptBoundaries(
      [quiz('q', 'scene_9-attempt', ['u-exercise']), solution],
      CONTEXT,
    );
    expect(attempt).toMatchObject({ candidate: 'none', speechClass: 'not-applicable' });
    expect(result).toMatchObject({
      candidate: 'exercise-solution',
      speechClass: 'clean',
      elementClass: 'separable',
      boundaryActionIndex: 0,
      fullyProtected: false,
      preReleaseActionIds: [],
      protectedActionIds: ['a0', 'a1'],
      protectedElementIds: ['el-answer'],
      checkUnitIds: ['u-exercise'],
    });
  });

  it('an exercise solution with no attempt quiz before it is not a candidate', () => {
    const [result] = detectAttemptBoundaries([solution], CONTEXT);
    expect(result).toMatchObject({ candidate: 'none', speechClass: 'not-applicable' });
    expect(result!.reasons).toContain('exercise_without_attempt');
  });

  it('quizzes and slides that cite no check are not applicable', () => {
    const explanation: BoundarySceneInput = {
      ...solution,
      id: 'scene-explain',
      sourceContentUnitIds: ['u-ex1'],
      content: { ...solution.content, contentRole: 'explanation' },
    };
    const results = detectAttemptBoundaries(
      [quiz('q2', 'scene_2', ['u-check']), explanation],
      CONTEXT,
    );
    expect(results.map((result) => result.boundaryClass)).toEqual([
      'not-applicable',
      'not-applicable',
    ]);
  });
});

// R-119 (after the first blind scoring run): the attempt quiz is the cue only for the tasks
// it posed.
describe('exercise solution — every solved task must be posed by the attempt quiz (R-119)', () => {
  const POSED_TASK =
    'إذا تفاعل 12.2 g من مادة X مع عينة من Y ونتج 78.9 g من XY، فما كتلة Y المتفاعلة؟';
  const UNPOSED_TASK =
    'إذا تفاعل 22.99 g من الصوديوم تمامًا مع 35.45 g من الكلور، فما كتلة كلوريد الصوديوم الناتج؟';
  const attempt: BoundarySceneInput = {
    id: 'q-attempt',
    type: 'quiz',
    outlineId: 'sol-attempt',
    sourceContentUnitIds: ['u-exercise'],
    content: {
      type: 'quiz',
      questions: [{ question: POSED_TASK, options: [{ label: '66.7 g' }, { label: '91.1 g' }] }],
    },
    actions: [],
  };
  const solution = (tasks: string[], speech: string[] = ['نجمع الكتلتين فيطلع الناتج.']) =>
    ({
      id: 'sol',
      type: 'slide',
      outlineId: 'sol',
      title: 'حل التمرين ٤',
      sourceContentUnitIds: ['u-exercise'],
      content: {
        type: 'slide',
        contentRole: 'worked_example',
        canvas: {
          elements: [
            ...tasks.map((task, i) => ({
              id: `task-${i}`,
              type: 'text',
              content: `<p>${task}</p>`,
            })),
            {
              id: 'step',
              type: 'text',
              content: '<p>ارسم سهمًا من الموقع الأول إلى الموقع التالي في اتجاه الحركة.</p>',
            },
            {
              id: 'answer',
              type: 'text',
              content: '<p><strong>الإجابة (س13a): 58.44 g</strong></p>',
            },
          ],
        },
      },
      actions: speech.map((text, i) => ({ id: `s${i}`, type: 'speech', text })),
    }) as BoundarySceneInput;

  it('clean through the quiz when the quiz posed every task (a numberless imperative step is no task)', () => {
    const [, result] = detectAttemptBoundaries([attempt, solution([POSED_TASK])], CONTEXT);
    expect(result).toMatchObject({ candidate: 'exercise-solution', boundaryClass: 'clean' });
    expect(result!.reasons).toContain('boundary_is_attempt_quiz');
  });

  it('missing (fully protected) when it also solves a task the quiz never posed, with no cue', () => {
    const [, result] = detectAttemptBoundaries(
      [attempt, solution([`تمرين 4: أ ${UNPOSED_TASK}`, POSED_TASK])],
      CONTEXT,
    );
    expect(result).toMatchObject({
      candidate: 'exercise-solution',
      speechClass: 'missing',
      boundaryClass: 'missing',
      fullyProtected: true,
      preReleaseActionIds: [],
    });
    expect(result!.reasons).toContain('task_not_posed_by_attempt_quiz');
  });

  it('with a cue of its own, the unposed task is classified by the speech', () => {
    const [, result] = detectAttemptBoundaries(
      [
        attempt,
        solution(
          [UNPOSED_TASK, POSED_TASK],
          ['في الفقرة ألف، تفاعل الصوديوم مع الكلور.', CUE, 'نجمع الكتلتين فيطلع الناتج.'],
        ),
      ],
      CONTEXT,
    );
    expect(result!.reasons).toEqual(
      expect.arrayContaining(['task_not_posed_by_attempt_quiz', 'own_cue_in_slide']),
    );
    expect(result!.speechClass).toBe('clean');
    expect(result!.cueActionIds).toEqual(['s1']);
  });
});

// R-120: a real pause-and-try on a slide whose units are not checks is still a candidate.
describe('slide-try — a pause-and-try on any slide (R-120)', () => {
  const example = (speech: string[]): BoundarySceneInput => ({
    id: 'ex',
    type: 'slide',
    title: 'قياسات الزوايا المرقمة',
    sourceContentUnitIds: ['u-ex1'],
    content: {
      type: 'slide',
      contentRole: 'worked_example',
      canvas: { elements: [{ id: 'el-step', type: 'latex', latex: 'x+x-16=90' }] },
    },
    actions: speech.map((text, i) => ({ id: `s${i}`, type: 'speech', text })),
  });

  it('a worked example with «أوقف المقطع … وحاول تحل» before its solution is classified', () => {
    const [result] = detectAttemptBoundaries(
      [
        example([
          'في الجزء ألف، المطلوب قياس الزاويتين اثنين وثلاثة.',
          'أوقف المقطع الحين، وحاول تحل الجزأين.',
          'نعوض بقياسي الزاويتين، فنحصل على اثنين إكس ناقص ستة عشر يساوي تسعين.',
        ]),
      ],
      CONTEXT,
    );
    expect(result).toMatchObject({ candidate: 'slide-try', speechClass: 'clean' });
    expect(result!.reasons).toContain('pause_and_try_in_slide');
    // No item text and nothing spotlighted before the boundary: the canvas waits.
    expect(result!.fullyProtected).toBe(true);
  });

  it('a soft invitation makes only a worked example a candidate; a cue with nothing after it, none', () => {
    // R-140: on a worked example any cue counts (when in doubt, protect).
    const soft = detectAttemptBoundaries(
      [example(['خذ وقتك وفكّر في الشكل.', 'نعوض بقياسي الزاويتين.'])],
      CONTEXT,
    );
    expect(soft[0]!.candidate).toBe('slide-try');
    const explanation = example(['خذ وقتك وفكّر في الشكل.', 'نعوض بقياسي الزاويتين.']);
    explanation.content = { ...explanation.content, contentRole: 'explanation' };
    expect(detectAttemptBoundaries([explanation], CONTEXT)[0]!.candidate).toBe('none');
    const last = detectAttemptBoundaries(
      [example(['المطلوب قياس الزاويتين.', 'أوقف المقطع وحاول تحلها بنفسك.'])],
      CONTEXT,
    );
    expect(last[0]!.candidate).toBe('none');
  });

  it('R-140: «جرّب تقرأ الرسم وتصف التغير بنفسك قبل ما نحل» on any slide is a candidate', () => {
    expect(isStrongAttemptCue('جرّب تقرأ الرسم وتصف التغير بنفسك قبل ما نحل.')).toBe(true);
    expect(isStrongAttemptCue('خلونا نتأكد قبل ما نحل المسألة.')).toBe(true);
    expect(isStrongAttemptCue('Pause this recording and solve it.')).toBe(true);
    expect(isAttemptCue('Pause playback.')).toBe(true);
    expect(isStrongAttemptCue('a pause in the motion')).toBe(false);
    expect(isStrongAttemptCue('جرّبنا القراءة فطلع التركيز يزيد.')).toBe(false);
    const graph = example([
      'كيف تغيرت الكمية بين العامين؟ جرّب تقرأ الرسم وتصف التغير بنفسك قبل ما نحل.',
      'طيب، الحل يعتمد على مقارنة التركيز عبر السنوات.',
    ]);
    graph.content = { ...graph.content, contentRole: 'explanation' };
    const [result] = detectAttemptBoundaries([graph], CONTEXT);
    expect(result!.candidate).toBe('slide-try');
    expect(result!.boundaryClass).not.toBe('not-applicable');
  });
});

describe('expectedAnswersFromTeacherGuide', () => {
  it('keeps approved and settled answers per unit, never booleans or other statuses', () => {
    expect(
      expectedAnswersFromTeacherGuide({
        items: [
          { contentUnitId: 'u1', status: 'approved', answer: { type: 'number', value: 8 } },
          { contentUnitId: 'u1', status: 'settled', answer: { type: 'text', value: 'y = x' } },
          { contentUnitId: 'u2', status: 'approved', answer: { type: 'bool', value: true } },
          { contentUnitId: 'u3', status: 'reference' },
        ],
      }),
    ).toEqual({ u1: ['8', 'y = x'] });
  });
});
