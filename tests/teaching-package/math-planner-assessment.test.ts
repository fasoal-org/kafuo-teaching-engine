// Planner V3 (22 Dec 2026): which book evidence a quiz may use, the private binding between
// a planned quiz and its exact items, and what a resume and a correction read of it. What the
// writer and the key check read of a binding: `math-planner-identity.test.ts`.
import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import {
  ASSESSMENT_BINDING_INVALID,
  createMathPlannerAssessments,
  retainedBindingIssues,
  type AssessmentBindingRecord,
  type AuthorizedAssessment,
  type QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import {
  boundQuizReferences,
  boundQuizSourceUnits,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { assignTeachingStages } from '@/lib/server/teaching-package/plan-stage-assignment';
import {
  LONG_PASSAGE,
  lessonGuide,
  lessonUnits,
  mathLesson,
} from '../fixtures/math-planner-lesson';

const lesson = mathLesson();
const poolOf = (ref: string, from = lesson) =>
  from.projection.pools.objectives.find(({ objectiveRef }) => objectiveRef === ref)!;
const labelled = (record: AuthorizedAssessment) =>
  record.identity.kind === 'item' ? record.identity.label : record.identity.kind;
const item = (label: string, ref = 'lo-1', from = lesson) =>
  poolOf(ref, from).records.find((record) => labelled(record) === label)!;
const textOf = (id: string) => lessonUnits().find((unit) => unit.id === id)!.text;
const withUnit = (id: string, change: object) =>
  lessonUnits().map((unit) => (unit.id === id ? { ...unit, ...change } : unit));
const approved = (contentUnitId: string, label: string, value: string) => ({
  contentUnitId,
  label,
  status: 'approved' as const,
  answer: { type: 'text' as const, value },
});
const WITH_A_FACT = `صيغة الميل\n${LONG_PASSAGE}\nيقع قياس الزاوية بين 0^\\circ و 180^\\circ دائمًا.`;

const point = (record: AuthorizedAssessment, purpose = 'هدف السؤال') =>
  `[${record.ref}] ${purpose}`;
/** A quiz as the Planner has to write it: the units, the count and the type of its items. */
const quiz = (
  id: string,
  records: readonly AuthorizedAssessment[],
  extra: Partial<SceneOutline> = {},
): SceneOutline =>
  ({
    id,
    type: 'quiz',
    title: 'تقييم',
    description: 'المهارة',
    keyPoints: records.map((record) => point(record)),
    order: 1,
    sourceContentUnitIds: [...new Set(records.flatMap(({ unitIds }) => unitIds))],
    quizConfig: {
      questionCount: records.length,
      difficulty: 'easy',
      questionTypes: ['single'],
    },
    ...extra,
  }) as SceneOutline;
const episode = (id: string, cites: string[], extra: Partial<SceneOutline> = {}): SceneOutline =>
  ({
    id,
    type: 'whiteboard-episode',
    teachingRole: 'worked_example',
    title: 'شرح',
    description: 'شرح الفكرة',
    keyPoints: ['الفكرة'],
    order: 1,
    sourceContentUnitIds: cites,
    ...extra,
  }) as SceneOutline;
const at = (outline: SceneOutline, flowIndex: number): SceneOutline =>
  ({ ...outline, teachingStage: { key: 'k', flowIndex } }) as SceneOutline;
const make = (from = lesson, restored?: AssessmentBindingRecord) =>
  createMathPlannerAssessments(from.projection.pools, restored);
/** The problems of one outline, or of an objective without a quiz. */
const problemsAt = (
  assessments: ReturnType<typeof make>,
  outlines: readonly SceneOutline[],
  id: string,
) => assessments.problemsOf(outlines).find(({ outlineId }) => outlineId === id)?.problems ?? [];
/** The plan with other items named in its first quiz, as a person's correction leaves it. */
const named = (planned: readonly SceneOutline[], records: readonly AuthorizedAssessment[]) => [
  { ...planned[0]!, keyPoints: records.map((record) => point(record)) },
  ...planned.slice(1),
];
/** One accepted quiz for every objective of the lesson. */
const wholePlan = () => [
  quiz('q-1', [item('7'), item('1B')]),
  quiz('q-2', [item('3', 'lo-2')]),
  quiz('q-3', [item('concept', 'lo-3')]),
];

describe('binding a planned quiz', () => {
  it('takes the references out and keeps what the quiz said', () => {
    const assessments = make();
    const [bound] = assessments.bind([
      quiz('q-1', [item('7'), item('1B')], {
        keyPoints: [point(item('7')), point(item('1B'), 'تذكر')],
      }),
    ]);
    expect(bound).toMatchObject({
      keyPoints: ['هدف السؤال', 'تذكر'],
      sourceContentUnitIds: ['check-1', 'practice-1'],
      quizConfig: { questionCount: 2, difficulty: 'easy', questionTypes: ['single'] },
    });
    expect(JSON.stringify(bound)).not.toContain(item('7').ref);
    expect(assessments.positionOf('q-1')).toBe(2);
    expect(problemsAt(assessments, [bound!], 'q-1')).toEqual([]);
    expect(assessments.bindingOf('q-1')!.items[0]).toMatchObject({
      use: 'application',
      part: 1,
      skillUnitId: 'example-1',
    });
  });

  it.each([
    ['no point at all', { keyPoints: [] }, 'no_reference'],
    ['a point without brackets', { keyPoints: ['سؤال عن الميل'] }, 'malformed_reference'],
    ['a reference nobody issued', { keyPoints: ['[q99-0000000000] س'] }, 'unknown_reference'],
    [
      'the same item twice',
      { keyPoints: [point(item('7')), point(item('7'))] },
      'repeated_reference',
    ],
    [
      'items of two objectives',
      { keyPoints: [point(item('7')), point(item('3', 'lo-2'))] },
      'other_objective',
    ],
    // The Planner's own fields, before the server states them.
    ['a citation nobody made', { sourceContentUnitIds: ['made-up'] }, 'wrong_citation'],
    [
      'a citation beside the right one',
      { sourceContentUnitIds: ['practice-1', 'rule-1'] },
      'wrong_citation',
    ],
    ['no citation', { sourceContentUnitIds: [] }, 'wrong_citation'],
    [
      'another number of questions',
      { quizConfig: { questionCount: 9, difficulty: 'easy', questionTypes: ['single'] } },
      'wrong_count',
    ],
    [
      'another type of question',
      { quizConfig: { questionCount: 1, difficulty: 'easy', questionTypes: ['multiple'] } },
      'wrong_question_types',
    ],
  ])('refuses %s', (_name, change, problem) => {
    const assessments = make();
    const planned = assessments.bind([quiz('q-1', [item('7')], change as Partial<SceneOutline>)]);
    expect(assessments.bindingOf('q-1')).toBeUndefined();
    expect(problemsAt(assessments, planned, 'q-1')).toContain(problem);
    expect(assessments.diagnostics(planned)[0]).toMatchObject({
      code: ASSESSMENT_BINDING_INVALID,
      outlineId: 'q-1',
    });
  });

  it('refuses a recall whose own skill has an unsolved application', () => {
    const assessments = make();
    const planned = assessments.bind([quiz('q-1', [item('1A')])]);
    expect(problemsAt(assessments, planned, 'q-1')).toEqual(['lower_priority_chosen']);
    // Beside an application of that skill it only adds to it.
    const both = make();
    expect(problemsAt(both, both.bind([quiz('q-1', [item('7'), item('1B')])]), 'q-1')).toEqual([]);
  });

  it('refuses a second quiz of one objective, and ids the engine cannot tell apart', () => {
    const assessments = make();
    const planned = assessments.bind([
      quiz('q-1', [item('7')]),
      quiz('q-2', [item('8')]),
      quiz('q-3-attempt', [item('3', 'lo-2')]),
      quiz('q-4', [item('concept', 'lo-3')]),
      quiz('q-4', [item('concept', 'lo-3')]),
    ]);
    expect(problemsAt(assessments, planned, 'q-1')).toEqual([]);
    expect(problemsAt(assessments, planned, 'q-2')).toContain('second_quiz_of_objective');
    expect(problemsAt(assessments, planned, 'q-3-attempt')).toContain('reserved_id');
    expect(problemsAt(assessments, planned, 'q-4')).toContain('repeated_id');
  });

  it('asks for a quiz of every objective, and accepts the plan that has them', () => {
    const assessments = make();
    const planned = assessments.bind(wholePlan().slice(0, 1));
    expect(problemsAt(assessments, planned, 'lo-1')).toEqual([]);
    for (const ref of ['lo-2', 'lo-3'])
      expect(problemsAt(assessments, planned, ref)).toEqual(['missing_assessment']);
    const missing = assessments.diagnostics(planned).find(({ flowIndex }) => flowIndex === 4)!;
    expect(missing.allowedValues!.join()).toContain(item('3', 'lo-2').ref);
    const whole = make();
    expect(whole.problemsOf(whole.bind(wholePlan()))).toEqual([]);
  });

  it('adds the printed fact the objective owes before the count is fixed', () => {
    const owing = mathLesson({ units: withUnit('rule-1', { text: WITH_A_FACT }) });
    const required = poolOf('lo-1', owing).records.filter((record) => record.required);
    expect(required).toHaveLength(1);
    const assessments = make(owing);
    const [bound] = assessments.bind([quiz('q-1', [item('7', 'lo-1', owing)])]);
    expect(bound!.quizConfig!.questionCount).toBe(2);
    expect(bound!.sourceContentUnitIds).toContain('rule-1');
    expect(assessments.bindingOf('q-1')).toMatchObject({ addedRequired: 1 });
  });

  it('notices a quiz a later step moved, shortened, reworded or grounded elsewhere', () => {
    const assessments = make();
    const [bound] = assessments.bind([quiz('q-1', [item('7'), item('8')])]);
    const changed: Partial<SceneOutline>[] = [
      { sourceContentUnitIds: ['practice-1', 'rule-1'] },
      { quizConfig: { ...bound!.quizConfig!, questionCount: 1 } },
      { keyPoints: ['هدف آخر', 'هدف السؤال'] },
      { teachingStage: { key: 'outcome_check_understanding', flowIndex: 4 } } as never,
    ];
    for (const change of changed)
      expect(problemsAt(assessments, [{ ...bound!, ...change }], 'q-1')).toContain(
        'changed_after_binding',
      );
    // What a step of the engine changed is put back.
    expect(assessments.reapply([{ ...bound!, ...changed[0] }])).toEqual([bound]);
  });

  it('refuses a reference left in another outline', () => {
    const assessments = make();
    const planned = assessments.bind([
      ...wholePlan(),
      episode('s-1', ['rule-1'], { description: `يمهد للسؤال ${item('7').ref}` }),
    ]);
    expect(assessments.problemsOf(planned)).toEqual([
      { outlineId: 's-1', outlineIndex: 3, problems: ['stray_reference'] },
    ]);
  });

  it('replaces every binding when the plan is read again', () => {
    const assessments = make();
    assessments.bind([quiz('q-1', [item('7')])]);
    assessments.bind([quiz('q-9', [item('8')])]);
    expect(assessments.bindingOf('q-1')).toBeUndefined();
    expect([...assessments.plannedIds]).toEqual(['q-9']);
  });

  it('names the skills whose applications the quiz of an objective leaves out', () => {
    const numbers = [9, 10, 11, 12, 13, 14, 15, 16];
    const guide = lessonGuide();
    guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2');
    for (const n of numbers) guide.items.push(approved('practice-1', String(n), `y = ${n}`));
    const units = withUnit('practice-1', {
      text: [
        textOf('practice-1'),
        'المثال 4',
        'أوجد الميل من القيم في كل مما يأتي:',
        ...numbers.map((n) => `${n}) ${n + 50}, ${n + 60}`),
      ].join('\n'),
    });
    units.splice(3, 0, {
      ...units.find(({ id }) => id === 'example-1')!,
      id: 'example-1b',
      text: 'مثال 4\nحساب الميل من جدول\nالميل هنا يساوي 5.',
    });
    const two = mathLesson({ units, guide });
    const applications = poolOf('lo-1', two).records.filter(({ priority }) => priority === 1);
    expect(new Set(applications.map(({ skillUnitId }) => skillUnitId))).toEqual(
      new Set(['example-1', 'example-1b']),
    );
    const assessments = make(two);
    const one = applications.find(({ skillUnitId }) => skillUnitId === 'example-1')!;
    const [bound] = assessments.bind([quiz('q-1', [one])]);
    expect(problemsAt(assessments, [bound!], 'q-1')).toEqual([]);
    expect(assessments.untestedSkills()).toEqual([
      { objectiveRef: 'lo-1', skillUnitIds: ['example-1b'] },
    ]);
  });
});

describe('a quiz beside the lesson that comes before it', () => {
  const plan = (before: SceneOutline[]) => {
    const assessments = make();
    const [bound] = assessments.bind([quiz('q-1', [item('7'), item('1B')])]);
    return problemsAt(assessments, [...before, at(bound!, 2)], 'q-1');
  };

  it('asks only what an earlier episode taught, and recalls only a check it solved', () => {
    expect(plan([at(episode('s-1', ['example-1', 'check-1']), 1)])).toEqual([]);
    expect(plan([at(episode('s-1', ['example-1']), 1)])).toEqual(['skill_not_taught']);
    expect(plan([at(episode('s-1', ['example-1', 'check-1']), 3)])).toEqual(['skill_not_taught']);
  });

  /** The problems of a quiz of these items after one outline of the earlier position. */
  const after = (
    before: Partial<SceneOutline>,
    records = [item('7')],
    pools: Parameters<typeof createMathPlannerAssessments>[0] = lesson.projection.pools,
  ) => {
    const assessments = createMathPlannerAssessments(pools);
    const [bound] = assessments.bind([quiz('q-1', records)]);
    return problemsAt(
      assessments,
      [at(episode('s-1', ['example-1'], before), 1), at(bound!, 2)],
      'q-1',
    );
  };
  const role = (teachingRole: string) => ({ teachingRole }) as Partial<SceneOutline>;

  // A citation alone never proves that a skill was taught.
  it.each<[string, Partial<SceneOutline>, boolean]>([
    ['a worked example', role('worked_example'), true],
    [
      'a worked example on a slide',
      { type: 'slide', contentRole: 'worked_example' } as Partial<SceneOutline>,
      true,
    ],
    ['an explanation', role('explanation'), false],
    ['an orientation', role('orientation'), false],
    ['a summary', role('summary'), false],
    ['a check', role('check_understanding'), false],
    ['an episode of no role', role(undefined as never), false],
    ['a quiz', { type: 'quiz', contentRole: 'worked_example' } as Partial<SceneOutline>, false],
  ])('takes the skill of an example from %s: %s', (_name, before, taught) => {
    expect(after(before).includes('skill_not_taught')).toBe(!taught);
  });

  it('takes a skill no example teaches from the episode that explains it', () => {
    const [first, ...rest] = lesson.projection.pools.objectives;
    const record = { ...item('7'), skillUnitId: 'rule-1' };
    const pools = {
      ...lesson.projection.pools,
      objectives: [{ ...first!, records: [record] }, ...rest],
      exampleUnitIds: ['example-1', 'example-2', 'example-3'],
    };
    const explained = (teachingRole: string) =>
      after({ ...role(teachingRole), sourceContentUnitIds: ['rule-1'] }, [record], pools);
    expect(explained('explanation')).toEqual([]);
    expect(explained('orientation')).toEqual(['skill_not_taught']);
    // The editor judges it from the record alone, by the same rule.
    const assessments = createMathPlannerAssessments(pools);
    const [bound] = assessments.bind([quiz('q-1', [record])]);
    const plan = [
      at(episode('s-1', ['rule-1'], role('explanation')), 1),
      at(bound!, 2),
    ] as SceneOutline[];
    expect(
      retainedBindingIssues(assessments.record(), plan).filter(
        ({ outlineId }) => outlineId === 'q-1',
      ),
    ).toEqual([]);
  });

  it('asks for every example its printed reference names', () => {
    const [first, ...rest] = lesson.projection.pools.objectives;
    const record = { ...item('7'), skillUnitIds: ['example-1', 'example-1b'] };
    const pools = {
      ...lesson.projection.pools,
      objectives: [{ ...first!, records: [record] }, ...rest],
    };
    const citing = (sourceContentUnitIds: string[]) =>
      after({ sourceContentUnitIds }, [record], pools);
    expect(citing(['example-1', 'example-1b'])).toEqual([]);
    expect(citing(['example-1'])).toEqual(['skill_not_taught']);
    const assessments = createMathPlannerAssessments(pools);
    assessments.bind([quiz('q-1', [record])]);
    expect(assessments.bindingOf('q-1')!.items[0]).toMatchObject({
      skillUnitIds: ['example-1', 'example-1b'],
    });
  });

  it('is no application of a question an episode prints whole', () => {
    const taught = ['example-1', 'check-1'];
    const own = item('7').printed!.own;
    expect(plan([at(episode('s-1', taught, { keyPoints: [own] }), 1)])).toEqual([
      'solved_in_lesson',
    ]);
    // A group that solves another question of the same unit cites the unit and nothing more.
    expect(
      plan([
        at(episode('s-1', taught), 1),
        at(episode('s-2', ['practice-1'], { keyPoints: ['(س1 في كتابك)'] }), 5),
      ]),
    ).toEqual([]);
  });

  it('is put at its objective, not where its cited exercise is printed', () => {
    const assessments = make();
    const bound = assessments.bind([quiz('q-1', [item('7')])]);
    const { outlines } = assignTeachingStages(
      bound,
      lesson.bookParts,
      lesson.flow,
      assessments.positionOf,
    );
    expect(outlines[0]!.teachingStage?.flowIndex).toBe(2);
  });
});

/** The same JSON value with the keys of every object turned around, as a database may. */
const reordered = <T>(value: T): T =>
  (Array.isArray(value)
    ? value.map(reordered)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, entry]) => [key, reordered(entry)]),
        )
      : value) as T;

describe('taking a plan up again', () => {
  const retained = () => {
    const first = make();
    const planned = first.bind(wholePlan());
    return {
      planned,
      first,
      record: JSON.parse(JSON.stringify(first.record())) as AssessmentBindingRecord,
    };
  };
  const guideWith = (label: string, entry: ReturnType<typeof lessonGuide>['items'][number]) => {
    const guide = lessonGuide();
    guide.items = guide.items.map((item) =>
      item.contentUnitId === 'practice-1' && item.label === label ? entry : item,
    );
    return mathLesson({ guide });
  };

  it('keeps ids, labels, purposes and task names, and never an answer', () => {
    const { planned, first, record } = retained();
    expect(JSON.stringify(record)).not.toMatch(/ANSWER/);
    const resumed = make(mathLesson(), record);
    expect(resumed.bindingOf('q-1')).toEqual(first.bindingOf('q-1'));
    expect(resumed.positionOf('q-1')).toBe(2);
    expect(resumed.resume(planned)).toEqual(planned);
    expect(resumed.problemsOf(planned)).toEqual([]);
    expect(resumed.record()).toEqual(first.record());
  });

  it('reads a record and a guide whose keys came back in another order as the same', () => {
    const { planned, first, record } = retained();
    const stored = reordered(record);
    expect(Object.keys(stored.bindings[0]!.items[0]!.identity)).not.toEqual(
      Object.keys(record.bindings[0]!.items[0]!.identity),
    );
    const resumed = make(mathLesson({ guide: reordered(lessonGuide()) }), stored);
    expect(resumed.problemsOf(planned)).toEqual([]);
    expect(resumed.record()).toEqual(first.record());
    expect(retainedBindingIssues(stored, planned)).toEqual([]);
  });

  it.each([
    [
      'the words of its item changed',
      () =>
        mathLesson({
          units: withUnit('practice-1', {
            text: textOf('practice-1').replace('(31, 33)', '(31, 34)'),
          }),
        }),
    ],
    [
      'its approved answer changed',
      () => guideWith('7', approved('practice-1', '7', 'ANSWER-NEW')),
    ],
    [
      'its answer is no longer approved',
      () => guideWith('7', { contentUnitId: 'practice-1', label: '7', status: 'doubtful' }),
    ],
    [
      'its objective owes a new printed fact',
      () => mathLesson({ units: withUnit('rule-1', { text: WITH_A_FACT }) }),
    ],
  ])('does not believe a binding when %s', (_name, changed) => {
    const { planned, record } = retained();
    const resumed = make(changed(), record);
    expect(resumed.bindingOf('q-1')).toBeUndefined();
    expect(problemsAt(resumed, planned, 'q-1')).toEqual(['stale_evidence']);
    // Only the quiz whose evidence changed is lost.
    expect(problemsAt(resumed, planned, 'q-2')).toEqual([]);
  });

  /** The same lesson, with the available record of one item as `change` leaves it. */
  const offering = (label: string, change: (record: AuthorizedAssessment) => object | null) => {
    const from = mathLesson();
    const [pool] = from.projection.pools.objectives;
    pool!.records = pool!.records.flatMap((record) => {
      if (labelled(record) !== label) return [record];
      const changed = change(record);
      return changed ? [{ ...record, ...changed } as AuthorizedAssessment] : [];
    });
    return from;
  };
  // Second review, blocker 4: only the picture of an available item was replaced, and the
  // resumed quiz took the new one without a word.
  it.each<[string, Partial<AuthorizedAssessment>]>([
    ['figure', { figureIds: ['another'] }],
    ['skill', { skillUnitId: 'example-2' }],
    ['priority', { priority: 4 }],
    ['use', { use: 'recall' }],
    ['part', { part: 2 }],
    ['cited unit', { unitIds: ['practice-1', 'rule-1'] }],
  ])('does not take another %s of its item, on either side', (_name, change) => {
    const { planned, record } = retained();
    const available = make(
      offering('7', () => change),
      record,
    );
    expect(available.bindingOf('q-1')).toBeUndefined();
    expect(problemsAt(available, planned, 'q-1')).toEqual(['stale_evidence']);
    expect(problemsAt(available, planned, 'q-2')).toEqual([]);

    const edited = structuredClone(record);
    Object.assign(edited.bindings[0]!.items[0]!, change);
    expect(problemsAt(make(mathLesson(), edited), planned, 'q-1')).toEqual(['stale_evidence']);
  });

  it('does not believe a binding whose item a group solves now', () => {
    const { planned, record } = retained();
    const resumed = make(
      offering('7', () => null),
      record,
    );
    expect(problemsAt(resumed, planned, 'q-1')).toEqual(['stale_evidence']);
  });

  it('does not keep a recall once its skill has an unsolved application', () => {
    const guide = lessonGuide();
    guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-1');
    const poorer = mathLesson({ guide });
    const first = make(poorer);
    const planned = first.bind([
      quiz('q-1', [item('1A', 'lo-1', poorer)]),
      ...wholePlan().slice(1),
    ]);
    expect(problemsAt(first, planned, 'q-1')).toEqual([]);
    expect(problemsAt(make(poorer, first.record()), planned, 'q-1')).toEqual([]);
    expect(problemsAt(make(mathLesson(), first.record()), planned, 'q-1')).toEqual([
      'lower_priority_chosen',
    ]);
  });

  it.each<[string, (binding: QuizBinding) => Partial<QuizBinding>]>([
    ['in another order', ({ items }) => ({ items: [...items].reverse() })],
    ['one short', ({ items, points }) => ({ items: [items[0]!], points: [points[0]!] })],
    ['with one twice', ({ items }) => ({ items: [items[0]!, items[0]!] })],
    ['at another position', () => ({ assessmentPosition: 4 })],
    ['with other purposes', () => ({ points: ['هدف آخر', 'هدف السؤال'] })],
  ])('does not believe a binding whose items came back %s', (_name, change) => {
    const { planned, record } = retained();
    const [first, ...rest] = record.bindings;
    const edited = { ...record, bindings: [{ ...first!, ...change(first!) }, ...rest] };
    expect(problemsAt(make(mathLesson(), edited), planned, 'q-1')).toEqual(['stale_evidence']);
  });

  it('believes neither of two bindings of one quiz', () => {
    const { planned, record } = retained();
    const twice = { ...record, bindings: [...record.bindings, record.bindings[0]!] };
    const resumed = make(mathLesson(), twice);
    expect(resumed.bindingOf('q-1')).toBeUndefined();
    expect(problemsAt(resumed, planned, 'q-1')).toEqual(['stale_evidence']);
  });

  it.each<[string, string[], string]>([
    [
      'one of its references is unknown',
      ['[q99-0000000000] هدف السؤال', 'هدف السؤال'],
      'unknown_reference',
    ],
    ['one of its points names none', [point(item('7')), 'هدف السؤال'], 'malformed_reference'],
    ['one is named twice', [point(item('7')), point(item('7'))], 'repeated_reference'],
  ])('refuses a plan taken up again when %s', (_name, keyPoints, problem) => {
    const { planned, record } = retained();
    const resumed = make(mathLesson(), record);
    const taken = resumed.resume([{ ...planned[0]!, keyPoints }, ...planned.slice(1)]);
    expect(resumed.bindingOf('q-1')).toBeUndefined();
    expect(problemsAt(resumed, taken, 'q-1')).toContain(problem);
  });

  it('refuses its accepted purposes in another order, and keeps one that opens with a bracket', () => {
    const first = make();
    const planned = first.bind([
      quiz('q-1', [item('7'), item('8')], {
        keyPoints: [point(item('7'), '[0, 5] فترة'), point(item('8'), 'تذكر')],
      }),
      ...wholePlan().slice(1),
    ]);
    const same = make(mathLesson(), first.record());
    expect(same.problemsOf(same.resume(planned))).toEqual([]);
    const other = make(mathLesson(), first.record());
    const taken = other.resume([
      { ...planned[0]!, keyPoints: [...planned[0]!.keyPoints!].reverse() },
      ...planned.slice(1),
    ]);
    expect(problemsAt(other, taken, 'q-1')).toEqual(['changed_after_binding']);
  });

  it('takes no quiz for the engine’s own attempt because of the end of its id', () => {
    const { planned, record } = retained();
    const added = { ...planned[0]!, id: 's-1-attempt', keyPoints: ['سؤال من أي مكان'] };
    const by = (engine: string[]) => {
      const resumed = createMathPlannerAssessments(mathLesson().projection.pools, record, {
        isAttempt: (id) => engine.includes(id),
      });
      return problemsAt(resumed, resumed.resume([...planned, added]), 's-1-attempt');
    };
    expect(by(['s-1-attempt'])).toEqual([]);
    expect(by([])).toContain('no_reference');
  });

  it('sees a reference that a letter was put in front of', () => {
    const { planned, record } = retained();
    const resumed = make(mathLesson(), record);
    const titled = [{ ...planned[0]!, title: `تقييم X${item('7').ref}` }, ...planned.slice(1)];
    expect(problemsAt(resumed, titled, 'q-1')).toEqual(['stray_reference']);
  });

  it('binds a quiz a person named offered items in, and lets go of one taken out', () => {
    const { planned, record } = retained();
    const resumed = make(mathLesson(), record);
    const taken = resumed.resume([
      { ...planned[0]!, keyPoints: [point(item('8'), 'سؤال آخر')] },
      planned[1]!,
    ]);
    expect(taken[0]).toMatchObject({
      keyPoints: ['سؤال آخر'],
      sourceContentUnitIds: ['practice-1'],
      quizConfig: { questionCount: 1 },
    });
    expect(resumed.bindingOf('q-1')!.items.map(({ ref }) => ref)).toEqual([item('8').ref]);
    expect(resumed.bindingOf('q-3')).toBeUndefined();
    expect(resumed.problemsOf(taken)).toEqual([
      { outlineId: 'lo-3', outlineIndex: -1, problems: ['missing_assessment'] },
    ]);
  });

  it('never takes a person’s edit for the engine’s own step', () => {
    const { planned, record } = retained();
    const resumed = make(mathLesson(), record);
    const own = ['سؤال من خارج الكتاب', 'تذكر'];
    const taken = resumed.resume([{ ...planned[0]!, keyPoints: own }, ...planned.slice(1)]);
    expect(taken[0]!.keyPoints).toEqual(own);
    expect(problemsAt(resumed, taken, 'q-1')).toEqual(['changed_after_binding']);
  });

  it('gives the correction the same judgement from the record alone', () => {
    const { planned, record } = retained();
    const change = (id: string, keyPoints: string[]) =>
      planned.map((outline) => (outline.id === id ? { ...outline, keyPoints } : outline));
    expect(retainedBindingIssues(record, planned)).toEqual([]);
    expect(retainedBindingIssues(record, change('q-2', ['سؤال حر']))).toEqual([
      expect.objectContaining({
        code: ASSESSMENT_BINDING_INVALID,
        outlineId: 'q-2',
        field: 'keyPoints',
        allowedValues: ['هدف السؤال'],
      }),
    ]);
    expect(retainedBindingIssues(record, planned.slice(0, 2))).toEqual([
      expect.objectContaining({ code: ASSESSMENT_BINDING_INVALID, flowIndex: 6 }),
    ]);
    expect(retainedBindingIssues(record, change('q-1', [point(item('8'))]))).toEqual([]);
  });

  // The editor once accepted what the resume then refused, so a person could not see why.
  it.each<[string, (planned: SceneOutline[]) => SceneOutline[], string | null]>([
    ['another application', (all) => named(all, [item('8')]), null],
    ['a recall in place of an application', (all) => named(all, [item('1A')]), 'lower_priority'],
    ['one item twice', (all) => named(all, [item('7'), item('7')]), 'repeated_reference'],
    [
      'items of two objectives',
      (all) => named(all, [item('7'), item('3', 'lo-2')]),
      'other_objective',
    ],
    ['an objective that has its quiz', (all) => named(all, [item('3', 'lo-2')]), 'second_quiz'],
    [
      'an application an episode prints whole',
      (all) => [
        at(episode('s-1', ['example-1'], { keyPoints: [item('8').printed!.own] }), 1),
        ...named(all, [item('8')]).map((outline, index) => at(outline, 2 * index + 2)),
      ],
      'solved_in_lesson',
    ],
    [
      'an application of a skill no earlier episode teaches',
      (all) => [
        at(episode('s-1', ['rule-1']), 1),
        ...named(all, [item('8')]).map((outline, index) => at(outline, 2 * index + 2)),
      ],
      'skill_not_taught',
    ],
    [
      'a quiz only named like an attempt',
      (all) => [...all, { ...all[0]!, id: 's-1-attempt' }],
      'no_reference',
    ],
    ['no quiz for an objective', (all) => all.slice(0, 2), 'missing_assessment'],
  ])('and refuses in the editor what the resume refuses: %s', (_name, edit, problem) => {
    const { planned, record } = retained();
    const outlines = edit(planned);
    const inEditor = retainedBindingIssues(record, outlines);
    const resumed = createMathPlannerAssessments(mathLesson().projection.pools, record, {
      isAttempt: () => false,
    });
    expect(inEditor).toEqual(resumed.diagnostics(resumed.resume(outlines)));
    if (problem === null) expect(inEditor).toEqual([]);
    else expect(inEditor.map(({ message }) => message).join('\n')).toContain(problem);
  });

  it('asks in the editor for the quiz of an objective that is offered nothing', () => {
    const { record } = retained();
    const bare = {
      ...record,
      bindings: record.bindings.slice(0, 2),
      offered: record.offered.filter(({ objectiveRef }) => objectiveRef !== 'lo-3'),
    };
    const issues = retainedBindingIssues(bare, retained().planned.slice(0, 2));
    expect(issues).toEqual([expect.objectContaining({ flowIndex: 6 })]);
  });
});

it('binds evidence the writer finds again: the item’s own words, and none of a sibling’s', () => {
  const assessments = make();
  assessments.bind([quiz('q-1', [item('8'), item('1A')])]);
  const binding = assessments.bindingOf('q-1')!;
  const references = boundQuizReferences(binding, lesson.evidence);
  expect(references.map(({ tag, item }) => [tag, 'label' in item ? item.label : null])).toEqual([
    ['ITEM_1', '8'],
    ['ITEM_2', '1A'],
  ]);
  const units = lesson.input.units.map(({ id, text }) => ({ id, text }));
  const cut = boundQuizSourceUnits(binding, units, lesson.evidence);
  expect(cut.map(({ id }) => id)).toEqual(['check-1', 'practice-1']);
  expect(cut[1]!.text).toContain('(41, 43)');
  expect(cut[1]!.text).not.toContain('(31, 33)');
});
