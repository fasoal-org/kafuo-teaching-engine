// Planner V3 (22 Dec 2026): the lesson data the mathematics Planner is filled with, built
// from an invented lesson by the functions a generation run uses.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MATH_PLANNER_GUIDANCE_FLAGS, buildMathPlannerPrompt } from '@openmaic/generation';
import {
  findBookCoverageGaps,
  ideasMergedSlides,
  mergedCheckSlides,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import {
  embeddedHoldsOf,
  projectMathPlannerInput,
} from '@/lib/server/teaching-package/math-planner-projection';
import type { SceneOutline } from '@/lib/types/generation';
import { requireMathPlannerWork } from '../../packages/@openmaic/generation/src/math-planner-prompt';
import { lessonGuide, lessonUnits, mathLesson } from '../fixtures/math-planner-lesson';

const lesson = mathLesson();
const mapped = (id: string, from = lesson) =>
  from.projection.input.unitMap.find((unit) => unit.id === id)!;
const withUnit = (id: string, text: string, rest: object = {}) =>
  lessonUnits().map((unit) => (unit.id === id ? { ...unit, text, ...rest } : unit));
const render = (from = lesson, attachedFigures: never[] = []) =>
  buildMathPlannerPrompt(from.projection.input, {
    authoritativeLanguageDirective: 'اشرح بالعربية.',
    skillPolicyText: '0. stage="lesson_opener"',
    sacredText: undefined,
    attachedFigures,
    maxSourceChars: 50_000,
  });

const episode = (id: string, cites: string[], teachingRole = 'worked_example') =>
  ({
    id,
    type: 'whiteboard-episode',
    teachingRole,
    title: id,
    description: '',
    keyPoints: [],
    order: 1,
    sourceContentUnitIds: cites,
  }) as unknown as SceneOutline;

describe('the unit map', () => {
  it('keeps every unit once, in printed order, with its part and its owner', () => {
    const { unitMap } = lesson.projection.input;
    expect(unitMap.map(({ id }) => id)).toEqual(lessonUnits().map(({ id }) => id));
    expect(mapped('rule-2')).toMatchObject({
      part: 2,
      objectiveRef: 'lo-2',
      required: true,
      assignedRole: 'explanation',
      participation: 'none',
    });
    expect(mapped('title')).toMatchObject({ assignedRole: 'not_assigned', required: false });
  });

  it('asks for the learner’s own attempt on a printed check, item by item', () => {
    expect(mapped('check-1')).toMatchObject({
      assignedRole: 'worked_example',
      participation: 'required_attempt',
      items: ['1A', '1B'],
    });
  });

  it.each([
    'تحقق من فهمك\n3A) استعمل الجدول لإيجاد القيم.\n(3D 3y + 6x = 18',
    'تحقق من فهمك\n(1B\n(1A',
  ])('keeps a check with missing parts or only pictured labels for source review: %s', (text) => {
    const from = mathLesson({ units: withUnit('check-1', text), guide: null });
    const projection = projectMathPlannerInput({ ...from.input, layout: [] });
    expect(projection.unboundHoldUnitIds).toContain('check-1');
    expect(projection.input.unitMap.find((u) => u.id === 'check-1')?.required).toBe(true);
  });

  it('ties a heading printed apart to the unit that prints its task', () => {
    expect(mapped('heading-3')).toMatchObject({
      assignedRole: 'heading',
      participation: 'none',
      headingOf: 'check-3',
    });
    expect(mapped('check-3').headings).toEqual(['heading-3']);
  });

  it('names the teaching printed after a check, past the givens of the check itself', () => {
    expect(mapped('check-3').teachingAfterTask?.startsWith).toMatch(/^لاحظ أن النظرية/);
    expect(mapped('check-1').teachingAfterTask).toBeUndefined();
  });

  it('links the next step of a proof to the unit it continues', () => {
    const proof = mathLesson({
      units: withUnit('example-3', 'البرهان:\nالميلان متساويان.', { element: 'supporting' }),
    });
    expect(mapped('example-3', proof).continues).toBe('rule-3');
  });

  it('counts a withheld figure without naming it', () => {
    const figures = mathLesson({
      figures: [{ id: 'src-1', sourceContentUnitIds: ['rule-1'] }],
      withheldFigures: [{ sourceContentUnitIds: ['rule-1'] }],
    });
    expect(mapped('rule-1', figures)).toMatchObject({
      figureIds: ['src-1'],
      figuresNotAttached: 1,
    });
  });
});

describe('objectives and the closing order', () => {
  it('gives each objective its own two positions and its own parts', () => {
    expect(
      lesson.projection.input.objectiveMap.map((objective) => [
        objective.ref,
        objective.parts,
        objective.teachingPosition,
        objective.assessmentPosition,
      ]),
    ).toEqual([
      ['lo-1', [1], 1, 2],
      ['lo-2', [2], 3, 4],
      ['lo-3', [3], 5, 6],
    ]);
  });

  it('puts the groups before the summary, and leaves the summary alone without exercises', () => {
    expect(lesson.projection.input.tailOrder).toEqual(['groups', 'summary']);
    const bare = mathLesson({
      units: lessonUnits().filter(({ element }) => element !== 'exercise'),
      guide: { guideId: 'g', items: lessonGuide().items.slice(0, 5) },
      exercises: false,
    });
    expect(bare.projection.input.exerciseGroups).toEqual([]);
    expect(bare.projection.input.tailOrder).toEqual(['summary']);
    expect(() => render(bare)).not.toThrow();
  });
});

describe('the exercise groups', () => {
  const { exerciseGroups } = lesson.projection.input;

  it('lists the engine’s own selection with continuous labels and exact citations', () => {
    const items = exerciseGroups.flatMap((group) => group.items);
    expect(items.map(({ label }) => label)).toEqual(
      items.map((_, index) => `تمرين ${'١٢٣٤٥٦٧٨٩'[index]}`),
    );
    for (const group of exerciseGroups)
      expect(group.citedUnitIds).toEqual([...new Set(group.items.map(({ unitId }) => unitId))]);
    expect(mapped(items[0]!.unitId)).toMatchObject({
      participation: 'engine_attempt',
      group: 1,
    });
  });

  /** The lesson with `practice-2` as a unit of the third part's own example. */
  const practised = (text: string, after: ReturnType<typeof lessonUnits> = []) => {
    const units = withUnit('practice-2', text, { paired: 'example-3' });
    units.splice(units.findIndex(({ id }) => id === 'practice-2') + 1, 0, ...after);
    const guide = lessonGuide();
    guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2');
    return mathLesson({ units, guide });
  };
  const groupOf = (id: string, from: typeof lesson) =>
    from.projection.input.exerciseGroups.find(({ items }) =>
      items.some(({ unitId }) => unitId === id),
    )!;
  const next = (id: string, element: string, text: string, rest: object = {}) => ({
    id,
    kind: 'PRACTICE',
    element,
    text,
    part: 3,
    ...rest,
  });

  it('carries the parts of a question, and a hidden step only on the item that has it', () => {
    const from = practised(
      'المثال 3\n12) يسير سائق بسرعة ثابتة قدرها 71 كيلومترًا في الساعة.\n(a) أوجد المسافة بعد 5 ساعات. (b) أوجد المسافة بعد 9 ساعات.',
    );
    const [solved] = groupOf('practice-2', from).items.filter(
      ({ unitId }) => unitId === 'practice-2',
    );
    expect(solved).toMatchObject({ subparts: ['a', 'b'] });
    for (const { items } of from.projection.input.exerciseGroups)
      for (const entry of items)
        if (entry.unitId !== 'practice-2') expect('subparts' in entry).toBe(false);
  });

  it('cites the rest of a proof only with the question it continues', () => {
    const rest = next(
      'proof-rest',
      'supporting',
      'المعطيات: الميلان متساويان.\nالمطلوب: المستقيمان متوازيان.',
    );
    const whole = practised('المثال 3\n12) برهان: اكتب برهانًا ذا عمودين.', [rest]);
    expect(groupOf('practice-2', whole).citedUnitIds).toEqual(
      expect.arrayContaining(['practice-2', 'proof-rest']),
    );
    // Twenty questions, of which the engine solves the first ones: the proof ends the last.
    const many = practised(
      [
        'المثال 3',
        'قارن بين الميلين في كل مما يأتي:',
        ...Array.from({ length: 20 }, (_, n) => `${n + 21}) الميل ${n + 41} والميل ${n + 71}`),
      ].join('\n'),
      [rest],
    );
    const group = groupOf('practice-2', many);
    expect(group.items.some(({ question }) => question === 40)).toBe(false);
    expect(group.citedUnitIds).not.toContain('proof-rest');
  });

  it('promises no attempt on a question the engine cannot read', () => {
    const labelledAfter = practised(
      'المثال 3\nقارن بين الميلين في كل مما يأتي:\nm = 41 (12 m = 42 (11',
    );
    expect(groupOf('practice-2', labelledAfter)).toBeDefined();
    expect(mapped('practice-2', labelledAfter).participation).toBe('none');
  });
});

describe('an exercise printed away from its example', () => {
  it('keeps its printed part and that part’s objective', () => {
    expect(mapped('practice-2')).toMatchObject({ part: 3, objectiveRef: 'lo-3' });
    expect(mapped('practice-1')).toMatchObject({ part: 1, objectiveRef: 'lo-1' });
  });
});

/** The checks of a lesson an example prints, apart from those that are units of their own. */
const printedInside = <Hold extends { own?: true }>(holds: readonly Hold[]) =>
  holds.filter(({ own }) => !own);

describe('a check printed inside another unit', () => {
  const example = 'مثال 1\nحساب الميل\nالميل هنا يساوي 2.';
  const task = '1) أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).';
  const inside = (text: string, shape: object = {}) =>
    mathLesson({ units: withUnit('example-1', text), ...shape });

  it.each([
    ['under its title', `✓ تحقق من فهمك\n\n${task}`],
    ['on the line of its title', `✓ تحقق من فهمك ${task}`],
  ])('is cut letter for letter, %s, without the teaching after it', (_name, check) => {
    const teaching = 'المستقيم الأفقي\nميل المستقيم الأفقي يساوي صفرًا دائمًا.';
    const text = `${example}\n${check}\n${teaching}`;
    const from = inside(text);
    expect(printedInside(from.projection.embeddedHolds)).toEqual([
      {
        unitId: 'example-1',
        taskId: 'example-1-check-1',
        heading: '✓ تحقق من فهمك',
        text: check,
        figureIds: [],
        needsFigure: false,
        figureProven: false,
      },
    ]);
    expect(text).toContain(from.projection.embeddedHolds[0]!.text);
    expect(from.projection.unboundHoldUnitIds).toEqual([]);
    expect(mapped('example-1', from)).toMatchObject({
      range: { startsWith: expect.stringMatching(/^مثال 1/) },
      embeddedChecks: [
        { taskId: 'example-1-check-1', items: ['1'], participation: 'required_attempt' },
      ],
      teachingAfterTask: { startsWith: expect.stringMatching(/^المستقيم الأفقي/) },
    });
  });

  it('retains the other learner attempt when one question in an example is unresolved', () => {
    const text = [
      example,
      'تحقق من فهمك',
      task,
      'الميل الأفقي',
      'ميل المستقيم الأفقي يساوي صفرًا.',
      'تحقق من فهمك',
      '2) أوجد ميل المستقيم',
      'المستقيم الأفقي ميله صفر.',
    ].join('\n');
    const { projection } = inside(text);
    expect(projection.unboundHoldTaskIds).toEqual(['example-1-check-2']);
    expect(printedInside(embeddedHoldsOf(projection)).map((t) => t.taskId)).toEqual([
      'example-1-check-1',
    ]);
    expect(
      projection.input.unitMap.find((u) => u.id === 'example-1')?.teachingAfterTask?.startsWith,
    ).toContain('الميل الأفقي');
  });
  it('is not bound when nothing shows where its words end', () => {
    const open = inside(
      `${example}\nتحقق من فهمك\n1) أوجد ميل المستقيم\nالمستقيم الأفقي ميله صفر.`,
    );
    expect(printedInside(open.projection.embeddedHolds)).toHaveLength(1);
    expect(open.projection.unboundHoldUnitIds).toEqual(['example-1']);
  });

  it('is bound to a figure it needs only when that figure is proved its own', () => {
    const text = `${example}\nتحقق من فهمك\n1) أوجد ميل المستقيم في الشكل المجاور.`;
    const own = { sourceContentUnitIds: ['example-1'] };
    const named = { ...own, caption: 'شكل تحقق من فهمك 1' };
    const hold = (shape: object) => {
      const { embeddedHolds, unboundHoldUnitIds, input } = inside(text, shape).projection;
      const { needsFigure, figureProven, figureIds } = embeddedHolds[0]!;
      const listed = input.unprovenFigureTasks!.map(({ taskId }) => taskId);
      return { needsFigure, figureProven, figureIds, unbound: unboundHoldUnitIds, listed };
    };
    const proved = {
      needsFigure: true,
      figureProven: true,
      figureIds: ['src-1'],
      unbound: [],
      listed: [],
    };
    expect(hold({ figures: [{ id: 'src-1', ...named }] })).toEqual(proved);
    // Another figure that was kept out changes nothing for one that names the check itself.
    expect(hold({ figures: [{ id: 'src-1', ...named }], withheldFigures: [own] })).toEqual(proved);
    const unproved = {
      needsFigure: true,
      figureProven: false,
      figureIds: [],
      unbound: ['example-1'],
      listed: ['example-1-check-1'],
    };
    expect(hold({})).toEqual(unproved);
    // One figure for the one task that needs it is a count, and so are two of the example's.
    expect(hold({ figures: [{ id: 'src-1', ...own }] })).toEqual(unproved);
    expect(
      hold({
        figures: ['src-1', 'src-2'].map((id) => ({ id, ...own, caption: 'مثال 1' })),
      }),
    ).toEqual(unproved);
  });

  it('is handed on with its own figure and the status of its answer, never the answer', () => {
    const text = `${example}\nتحقق من فهمك\n1) أوجد ميل المستقيم في الشكل المجاور.`;
    const sha256 = 'a1b2c3d4'.repeat(8);
    const figure = {
      id: 'src-1',
      sha256,
      sourceContentUnitIds: ['example-1'],
      figureLabel: 'السؤال 1 من تحقق من فهمك',
    };
    const handed = (record?: object) => {
      const guide = lessonGuide();
      if (record) guide.items.push({ contentUnitId: 'example-1', label: '1', ...record } as never);
      return printedInside(embeddedHoldsOf(inside(text, { figures: [figure], guide }).projection));
    };
    const hold = {
      unitId: 'example-1',
      taskId: 'example-1-check-1',
      text: 'تحقق من فهمك\n1) أوجد ميل المستقيم في الشكل المجاور.',
      figures: [{ id: 'src-1', sha256 }],
    };
    const answer = { type: 'text', value: 'ANSWER-1' };
    expect(handed()).toEqual([hold]);
    expect(handed({ status: 'missing' })).toEqual([hold]);
    expect(handed({ status: 'approved', answer })).toEqual([{ ...hold, guideAnswer: 'approved' }]);
    for (const status of ['settled', 'changed'])
      expect(handed({ status, answer })).toEqual([{ ...hold, guideAnswer: 'unapproved' }]);
    // One that is not proved is not handed on at all.
    expect(printedInside(embeddedHoldsOf(inside(text).projection))).toEqual([]);
  });

  it('is not bound when its items are printed on pictures only', () => {
    const pictured = inside(`${example}\nتحقق من فهمك\n(1B\n(1A`);
    expect(pictured.projection.unboundHoldUnitIds).toEqual(['example-1']);
  });

  it('is not seen in a sentence that only begins like the title', () => {
    const from = inside(`${example}\nتحقق من فهمك للميل قبل أن تنتقل إلى الفكرة التالية.`);
    expect(printedInside(from.projection.embeddedHolds)).toEqual([]);
  });
});

describe('a check that is a unit of its own', () => {
  const ownOf = (from = lesson) => from.projection.embeddedHolds.filter(({ own }) => own);

  it('owes the learner a turn too, by its printed words and never by its title alone', () => {
    expect(ownOf().map(({ unitId, taskId }) => [unitId, taskId])).toEqual([
      ['check-1', 'check-1-check-1'],
      ['check-2', 'check-2-check-1'],
      ['check-3', 'check-3-check-1'],
    ]);
    expect(ownOf()[0]).toEqual({
      unitId: 'check-1',
      taskId: 'check-1-check-1',
      own: true,
      heading: 'تحقق من فهمك',
      text: lessonUnits().find(({ id }) => id === 'check-1')!.text,
      figureIds: [],
      needsFigure: false,
      figureProven: false,
      guideAnswer: 'approved',
    });
    // The map keeps it as it was: a unit with a turn, not a passage with a check inside.
    expect(mapped('check-1')).toMatchObject({ participation: 'required_attempt' });
    expect(mapped('check-1')).not.toHaveProperty('embeddedChecks');
  });

  it('is cut without the teaching printed after it', () => {
    const [, , third] = ownOf();
    expect(third!.text).toContain('ميله 7 ومقطعه 9');
    expect(third!.text).not.toContain('النظرية الآتية');
  });

  it('is handed on as its own, with its picture', () => {
    const sha256 = 'a1b2c3d4'.repeat(8);
    const figure = {
      id: 'src-1',
      sha256,
      sourceContentUnitIds: ['check-1'],
      figureLabel: 'السؤال 1 من تحقق من فهمك',
    };
    const text = 'تحقق من فهمك\n1) أوجد ميل المستقيم في الشكل المجاور.';
    const from = mathLesson({ units: withUnit('check-1', text), figures: [figure] });
    expect(embeddedHoldsOf(from.projection)[0]).toMatchObject({
      unitId: 'check-1',
      own: true,
      text,
      figures: [{ id: 'src-1', sha256 }],
    });
  });

  it('keeps no lesson from being planned, whatever cannot be read of it', () => {
    for (const text of [
      'تحقق من فهمك\n(1B\n(1A',
      'تحقق من فهمك\n1) أوجد الميل في الشكل المجاور.',
    ]) {
      const from = mathLesson({ units: withUnit('check-1', text) });
      expect(ownOf(from).map(({ unitId }) => unitId)).toContain('check-1');
      expect(from.projection.unboundHoldUnitIds).toEqual([]);
    }
  });
});

describe('applications of earlier examples typed as worked examples', () => {
  const application = (id: string, text: string, part = 3) => ({
    id,
    kind: 'WORKED_EXAMPLE',
    element: 'worked_example',
    text,
    part,
  });
  const units = lessonUnits();
  units.splice(
    units.findIndex(({ id }) => id === 'practice-1'),
    0,
    application(
      'apply-1',
      'المثال 1 أوجد قياس كل زاوية فيما يأتي.\n(1) الأولى x والثانية (x - 16) (2) الأولى (3(x - 1)) والثانية (x + 7)\n6 8 7 5 2 1 4 3 A view of a tree.',
    ),
    application('apply-2', 'المثال 2 (3) موقف: أثبت أن المستقيمين متوازيان.'),
    application(
      'apply-3',
      'المثال 3 (4) برهان: أكمل البرهان.\nالمبررات العبارات؟ (a a) الأولى؟ (b b) الثانية\nالمثال 4 (5) برهان: اكتب برهانًا ذا عمودين.',
    ),
  );
  const from = mathLesson({ units });

  it('reads only their printed question numbers', () => {
    expect(['apply-1', 'apply-2', 'apply-3'].map((id) => mapped(id, from).items)).toEqual([
      ['1', '2'],
      ['3'],
      ['4', '5'],
    ]);
  });

  it('keeps every one, apart from the lesson’s own examples and with no turn of its own', () => {
    expect(from.projection.applicationUnitIds).toEqual(['apply-1', 'apply-2', 'apply-3']);
    for (const id of from.projection.applicationUnitIds)
      expect(mapped(id, from)).toMatchObject({
        assignedRole: 'worked_example',
        participation: 'none',
        required: true,
        marginReferences: expect.any(Array),
      });
    expect(lesson.projection.applicationUnitIds).toEqual([]);
  });

  it('is still an application when nobody can read which example it names', () => {
    const typed = (text: string) => {
      const page = lessonUnits();
      page.splice(
        page.findIndex(({ id }) => id === 'practice-1'),
        0,
        application('apply-9', text),
      );
      const shown = mathLesson({ units: page });
      const { items, marginReferences } = mapped('apply-9', shown);
      return [shown.projection.applicationUnitIds, items, marginReferences];
    };
    // The number is lost, or cannot be told from the question's own: only the word is stated.
    for (const [text, word] of [
      ['المثال ؟ (4) أوجد 5 + 9.', 'المثال'],
      ['المثال 4) أوجد 5 + 9.', 'المثال'],
      ['المثالان ؟ (4) أوجد 5 + 9.', 'المثالان'],
    ])
      expect(typed(text!)).toEqual([['apply-9'], ['4'], [word]]);
    expect(typed('المثال 2 (4) أوجد 5 + 9.')).toEqual([['apply-9'], ['4'], ['المثال 2']]);
    // An example with its own title is one, though its solution is numbered.
    expect(typed('مثال 4\nأوجد 5 + 9.\n1) نجمع الآحاد.\n2) نكتب 14.')).toEqual([
      [],
      undefined,
      undefined,
    ]);
  });

  // Two that do share an episode are in `math-planner-groups.test.ts`.
  it('lets none of them share an episode when each applies another example', () => {
    const merged = (cites: string[], book: CoverageBookStructure) =>
      ideasMergedSlides([episode('e', cites)], book).length;
    expect(from.projection.applicationGroups).toEqual([]);
    const book = {
      ...from.input.book,
      applicationGroups: from.projection.applicationGroups,
    };
    expect(merged(['apply-2', 'apply-3'], book)).toBe(1);
    // Every other caller sets no such field and still refuses them.
    expect(merged(['apply-2', 'apply-3'], from.input.book)).toBe(1);
    expect(merged(['example-3', 'apply-3'], book)).toBe(1);
    expect(merged(['example-1', 'apply-3'], book)).toBe(1);
  });
});

describe('a check whose title is a unit of its own', () => {
  const { headingTasks } = lesson.projection;
  const book = { ...lesson.input.book, headingTasks };
  const merged = (cites: string[], on: CoverageBookStructure = book) =>
    mergedCheckSlides([episode('e', cites)], on).map(({ units }) =>
      units.map(({ contentUnitId }) => contentUnitId),
    );
  /** The gaps of one unit, on a plan of the given episodes. */
  const gapsOf = (id: string, plan: SceneOutline[], on: CoverageBookStructure = book) =>
    findBookCoverageGaps(plan, on)
      .filter(({ unit }) => unit.contentUnitId === id)
      .map(({ kind }) => kind);

  it('is one check with its own task, and two with any other', () => {
    expect(headingTasks).toEqual({ 'heading-3': 'check-3' });
    expect(merged(['heading-3', 'check-3'])).toEqual([]);
    expect(merged(['heading-3', 'check-2'])).toEqual([['check-2', 'heading-3']]);
    expect(merged(['check-2', 'check-3'])).toEqual([['check-2', 'check-3']]);
    expect(merged(['heading-3', 'check-2', 'check-3'])).toEqual([['check-2', 'check-3']]);
    // Without the field the rule is the one every other caller has.
    expect(merged(['heading-3', 'check-3'], lesson.input.book)).toEqual([['heading-3', 'check-3']]);
  });

  it('is covered with its task, in one episode or in an attempt and its solution', () => {
    const one = [episode('e', ['heading-3', 'check-3'])];
    const two = [
      episode('try', ['heading-3', 'check-3'], 'check_understanding'),
      episode('solve', ['check-3']),
    ];
    for (const plan of [one, two])
      for (const id of ['heading-3', 'check-3']) expect(gapsOf(id, plan)).toEqual([]);
    expect(gapsOf('heading-3', two, lesson.input.book)).toEqual(['missing_solution']);
  });

  it('never stands for its task, and is still asked for when it is left out', () => {
    expect(gapsOf('check-3', [episode('e', ['heading-3'])])).toEqual([
      'missing_teaching',
      'missing_try_it',
    ]);
    expect(gapsOf('heading-3', [episode('e', ['check-3'])])).toEqual([
      'missing_teaching',
      'missing_try_it',
    ]);
  });
});

describe('the teacher guide index', () => {
  it('sends the status of every record and never an answer', () => {
    const records = lesson.projection.input.teacherGuideRecords!;
    expect(records).toHaveLength(lessonGuide().items.length);
    expect(records.find(({ label }) => label === '1A')).toEqual({
      unitId: 'check-1',
      label: '1A',
      question: 1,
      subpart: 'A',
      status: 'approved',
      matched: true,
    });
    expect(JSON.stringify(lesson.projection.input)).not.toMatch(/ANSWER-/);
    const { system, user } = render();
    expect(system + user).not.toMatch(/ANSWER-/);
  });

  it('shows a settled record without an answer as held', () => {
    const guide = lessonGuide();
    guide.items[0] = { contentUnitId: 'check-1', label: '1A', status: 'settled' };
    const held = mathLesson({ guide }).projection.input.teacherGuideRecords!;
    expect(held[0]!.status).toBe('held');
  });

  it('keeps the status of a record that matches no book item apart from the match', () => {
    const guide = lessonGuide();
    guide.items.push(
      { contentUnitId: 'check-1', label: '1Z', status: 'doubtful' },
      { contentUnitId: 'check-1', label: '1F', status: 'approved' },
    );
    const records = mathLesson({ guide }).projection.input.teacherGuideRecords!;
    const of = (label: string) => records.find((record) => record.label === label);
    expect(of('1Z')).toMatchObject({ status: 'doubtful' });
    // Approved without an answer is not approved.
    expect(of('1F')).toMatchObject({ status: 'held' });
  });

  it('is absent, not empty, for a lesson without a guide', () => {
    const without = mathLesson({ guide: null }).projection.input;
    expect('teacherGuideRecords' in without).toBe(false);
  });
});

describe('the guidance of an untagged lesson', () => {
  it('is the whole guidance, and one classified unit does not change that', () => {
    const on = (from: typeof lesson) =>
      MATH_PLANNER_GUIDANCE_FLAGS.filter((flag) => from.projection.input.guidance[flag]);
    expect(on(lesson)).toEqual([...MATH_PLANNER_GUIDANCE_FLAGS]);
    expect(lesson.projection.guidance.basis).toBe('fallback');
    const partly = mathLesson({
      mathGuidance: (id) =>
        id === 'rule-1' ? { status: 'matched', tags: ['useFormulas'] } : undefined,
    });
    expect(on(partly)).toEqual([...MATH_PLANNER_GUIDANCE_FLAGS]);
  });

  it('is only what the units need once every assigned unit has a current answer', () => {
    const source = (text: string) => ({
      contentRevisionId: 'rev-1',
      approvedSnapshotId: 'snap-1',
      normalizedText: text,
    });
    const classified = projectMathPlannerInput({
      ...lesson.input,
      units: lesson.input.units.map((unit) => ({
        ...unit,
        guidanceSource: source(unit.text),
        // Assigned to no episode, so its answer is not waited for.
        ...(unit.id === 'title' || unit.id === 'ahead'
          ? {}
          : {
              mathGuidance: {
                status: unit.id === 'rule-1' ? 'matched' : 'none',
                tags: unit.id === 'rule-1' ? ['useFormulas'] : [],
                revision: {
                  contentUnitId: unit.id,
                  contentRevisionId: 'rev-1',
                  approvedSnapshotId: 'snap-1',
                  normalizedTextSha256: createHash('sha256').update(unit.text).digest('hex'),
                },
              },
            }),
      })),
    });
    expect(classified.guidance.basis).toBe('classified');
    expect(MATH_PLANNER_GUIDANCE_FLAGS.filter((flag) => classified.input.guidance[flag])).toEqual([
      'useFormulas',
    ]);
  });
});

describe('what the request cannot be sent without', () => {
  it('keeps a required passage the lesson no longer holds, so the request stops on it', () => {
    const lost = projectMathPlannerInput({
      ...lesson.input,
      requiredUnitIds: [...lesson.input.requiredUnitIds, 'lost-unit'],
    });
    expect(lost.input.requiredPassageIds).toContain('lost-unit');
    expect(() => render({ ...lesson, projection: lost })).toThrow(/lost-unit/);
  });

  it('names an approved figure an assigned task needs, attached or not', () => {
    const units = withUnit(
      'check-3',
      '3) اكتب معادلة المستقيم في الشكل المجاور إذا كان ميله 7 ومقطعه 9.',
    );
    const own = { sourceContentUnitIds: ['check-3'] };
    const required = (figures: Parameters<typeof mathLesson>[0]) =>
      mathLesson({ units, ...figures }).projection.input.requiredFigureIds;
    expect(required({ figures: [{ id: 'src-1', ...own }] })).toEqual(['src-1']);
    expect(required({ withheldFigures: [{ id: 'src-2', approved: true, ...own }] })).toEqual([
      'src-2',
    ]);
    // One the screening refused is nobody's to require.
    expect(required({ withheldFigures: [{ id: 'src-3', ...own }] })).toEqual([]);
  });

  it('keeps a listed passage that was dropped before the required set was built', () => {
    // As the runner builds it: the unit has no text, so it is in no other list any more.
    const withoutUnit = (id: string, listed: readonly string[]) =>
      projectMathPlannerInput({
        ...lesson.input,
        units: lesson.input.units.filter((unit) => unit.id !== id),
        requiredUnitIds: lesson.input.requiredUnitIds.filter((entry) => entry !== id),
        listedUnitIds: listed,
        sourceText: lesson.input.sourceText.replace(
          new RegExp(`\\[\\[CONTENT_UNIT id=${id} [\\s\\S]*?\\[\\[/CONTENT_UNIT\\]\\]\\n?`),
          '',
        ),
      });
    const listed = lesson.input.requiredUnitIds;
    const lost = withoutUnit('rule-2', listed);
    expect(lost.input.requiredPassageIds).toContain('rule-2');
    expect(() => render({ ...lesson, projection: lost })).toThrow(/rule-2/);
    // The same lesson that never owed it goes on.
    const free = withoutUnit(
      'rule-2',
      listed.filter((id) => id !== 'rule-2'),
    );
    expect(() => render({ ...lesson, projection: free })).not.toThrow();
  });

  it('stops on a passage that lost a line between its two markers', () => {
    const cut = structuredClone(lesson.projection.input);
    cut.sourceText = cut.sourceText.replace('المعطيات: الميل والمقطع معلومان.\n', '');
    expect(() => render({ ...lesson, projection: { ...lesson.projection, input: cut } })).toThrow(
      /check-3/,
    );
  });

  describe('a task whose figure nobody can prove', () => {
    const task = '3) اكتب معادلة المستقيم في الشكل المجاور إذا كان ميله 7 ومقطعه 9.';
    const own = { sourceContentUnitIds: ['check-3'] };
    const tasksOf = (shape: Parameters<typeof mathLesson>[0]) => {
      const { unprovenFigureTasks, requiredFigureIds } = mathLesson(shape).projection.input;
      return { tasks: unprovenFigureTasks, required: requiredFigureIds };
    };

    it('is a printed check with no figure, or with one the screening refused', () => {
      const units = withUnit('check-3', task);
      expect(tasksOf({ units })).toEqual({
        tasks: [{ unitId: 'check-3', reason: 'figure_missing' }],
        required: [],
      });
      expect(tasksOf({ units, withheldFigures: [{ id: 'src-3', ...own }] })).toEqual({
        tasks: [{ unitId: 'check-3', reason: 'figure_rejected' }],
        required: [],
      });
      // The check the outline generator makes before it sends anything.
      const { input } = mathLesson({ units }).projection;
      const hosted: string[][] = Array.from({ length: 7 }, () => []);
      for (const { position, roles } of input.requiredRoles) hosted[position] = roles;
      expect(() => requireMathPlannerWork(input, hosted, [])).toThrow(/check-3 \(figure_missing\)/);
      expect(() => requireMathPlannerWork(lesson.projection.input, hosted, [])).not.toThrow();
      expect(tasksOf({ units, figures: [{ id: 'src-1', ...own }] })).toEqual({
        tasks: [],
        required: ['src-1'],
      });
      expect(tasksOf({})).toEqual({ tasks: [], required: [] });
    });

    it('is a check that points at a picture in any ordinary words, until its own is attached', () => {
      const pointing = '3) أوجد محيط المضلع المرسوم أمامك.';
      const units = withUnit('check-3', pointing);
      expect(tasksOf({ units })).toEqual({
        tasks: [{ unitId: 'check-3', reason: 'figure_missing' }],
        required: [],
      });
      const { input } = mathLesson({ units }).projection;
      const hosted: string[][] = Array.from({ length: 7 }, () => []);
      for (const { position, roles } of input.requiredRoles) hosted[position] = roles;
      expect(() => requireMathPlannerWork(input, hosted, [])).toThrow(/check-3 \(figure_missing\)/);
      // Another exercise's picture proves nothing.
      const other = { id: 'src-1', ...own, figureLabel: 'تمرين 9' };
      expect(tasksOf({ units, figures: [other] })).toEqual({
        tasks: [{ unitId: 'check-3', reason: 'figure_unverified' }],
        required: [],
      });
      const its = { ...other, figureLabel: 'تمرين 3' };
      expect(tasksOf({ units, figures: [its] })).toEqual({ tasks: [], required: ['src-1'] });
      // Its sides printed, it asks for none.
      const given = pointing.replace('أمامك', 'أمامك الذي أطوال أضلاعه 3، 4، 5');
      expect(tasksOf({ units: withUnit('check-3', given) })).toEqual({ tasks: [], required: [] });
    });

    it('is withheld from the quiz and stops the request alike, whatever number stands by it', () => {
      const units = withUnit('check-3', 'تحقق من فهمك 3) أوجد ميل المستقيم الأزرق.');
      const { input, pools } = mathLesson({ units }).projection;
      expect(input.unprovenFigureTasks).toContainEqual({
        unitId: 'check-3',
        reason: 'figure_missing',
      });
      const offered = pools.objectives.flatMap(({ records }) =>
        records.filter(({ priority }) => priority === 4).flatMap(({ unitIds }) => unitIds),
      );
      expect(offered).not.toContain('check-3');
    });

    it('is no check whose own words define every numbered angle it names', () => {
      // The words of a real check: the relation and both measures are printed, so x follows from
      // the text alone. It is offered as a recall and asks for no figure.
      const defined =
        '3) إذا كانت \\angle 3 و \\angle 4 متقابلتين بالرأس، وكان m\\angle 3 = (6x + 2)^\\circ و m\\angle 4 = (8x - 14)^\\circ، فأوجد m\\angle 3 و m\\angle 4.';
      const offered = (words: string) =>
        mathLesson({ units: withUnit('check-3', words) }).projection.pools.objectives.some(
          ({ records }) =>
            records.some(({ priority, unitIds }) => priority === 4 && unitIds.includes('check-3')),
        );
      expect(tasksOf({ units: withUnit('check-3', defined) }).tasks).toEqual([]);
      expect(offered(defined)).toBe(true);
      // Take the printed relation away, or ask for an angle it does not tie, and only a picture
      // can say how they stand: withheld, and the request stops.
      for (const open of [
        defined.replace('كانت \\angle 3 و \\angle 4 متقابلتين بالرأس، وكان ', 'كان '),
        defined.replace('فأوجد m\\angle 3 و m\\angle 4', 'فأوجد m\\angle 5'),
      ]) {
        expect(tasksOf({ units: withUnit('check-3', open) }).tasks).toEqual([
          { unitId: 'check-3', reason: 'figure_missing' },
        ]);
        expect(offered(open)).toBe(false);
      }
    });

    it('is a check whose items are printed on pictures only', () => {
      const units = withUnit('check-1', 'تحقق من فهمك\n(1B\n(1A');
      const figure = { sourceContentUnitIds: ['check-1'] };
      const figures = ['(1A)', '(1B)'].map((figureLabel, index) => ({
        id: `src-${index + 1}`,
        ...figure,
        figureLabel,
      }));
      expect(tasksOf({ units, figures })).toEqual({ tasks: [], required: ['src-1', 'src-2'] });
      expect(tasksOf({ units, figures: figures.slice(1) }).tasks).toEqual([
        { unitId: 'check-1', reason: 'figure_unverified' },
      ]);
    });

    it('is a worked example and an application of one, each by its own item', () => {
      const units = withUnit('example-2', 'مثال 2\nأوجد ميل المستقيم في الشكل المجاور.');
      units.splice(
        units.findIndex(({ id }) => id === 'practice-1'),
        0,
        {
          id: 'apply-1',
          kind: 'WORKED_EXAMPLE',
          element: 'worked_example',
          text: 'المثال 3 (4) أوجد الميل في الشكل المجاور.\nالمثال 3 (5) أوجد 2 + 3.',
          part: 3,
        },
      );
      expect(tasksOf({ units }).tasks).toEqual([
        { unitId: 'example-2', reason: 'figure_missing' },
        { unitId: 'apply-1', taskId: 'apply-1/4', reason: 'figure_missing' },
      ]);
    });

    it('is a question a group solves, and never one it leaves', () => {
      const text = [
        'المثال 3',
        '11) أوجد 5 + 9.',
        '12) أوجد 7 + 8.',
        ...Array.from({ length: 20 }, (_, n) => `${n + 13}) أوجد ${n + 41} + ${n + 71}.`),
        '40) أوجد الميل في الشكل المجاور.',
      ].join('\n');
      const guide = lessonGuide();
      guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2');
      const from = (words: string) =>
        tasksOf({ units: withUnit('practice-2', words, { paired: 'example-3' }), guide }).tasks;
      expect(from(text)).toEqual([]);
      expect(from(text.replace('أوجد 5 + 9.', 'أوجد الميل في الشكل المجاور.'))).toEqual([
        { unitId: 'practice-2', taskId: 'practice-2/11', reason: 'figure_missing' },
      ]);
    });

    it('is told apart from the tasks whose figure is proved, for the plan to select', () => {
      const pointing = 'أوجد الميل في الشكل المجاور.';
      const units = lessonUnits().map((unit) => {
        if (unit.id === 'example-1')
          return { ...unit, text: `${unit.text}\nتحقق من فهمك\n1) ${pointing}` };
        if (unit.id === 'example-2') return { ...unit, text: `مثال 2\n${pointing}` };
        if (unit.id === 'check-3') return { ...unit, text: `3) ${pointing}` };
        if (unit.id === 'practice-2')
          return { ...unit, text: `المثال 3\n12) ${pointing}`, paired: 'example-3' };
        return unit;
      });
      const guide = lessonGuide();
      guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2');
      const figureOf = (id: string, unitId: string, rest: object = {}) => ({
        id,
        sha256: id.slice(-1).repeat(64),
        sourceContentUnitIds: [unitId],
        ...rest,
      });
      const { projection } = mathLesson({
        units,
        guide,
        figures: [
          figureOf('src-1', 'example-1', { caption: 'تحقق من فهمك 1' }),
          figureOf('src-2', 'example-2'),
          figureOf('src-3', 'check-3'),
          figureOf('src-4', 'practice-2'),
          // Nobody's task: an explanation has it.
          figureOf('src-5', 'rule-2'),
        ],
      });
      const bytes = (id: string) => ({ id, sha256: id.slice(-1).repeat(64) });
      const [group] = projection.input.exerciseGroups.filter(({ items }) =>
        items.some(({ unitId }) => unitId === 'practice-2'),
      );
      expect(projection.input.unprovenFigureTasks).toEqual([]);
      expect(projection.taskFigures).toEqual([
        {
          unitId: 'example-1',
          taskId: 'example-1-check-1',
          figures: [bytes('src-1')],
          attempt: true,
        },
        { unitId: 'example-2', figures: [bytes('src-2')], attempt: false },
        { unitId: 'check-3', figures: [bytes('src-3')], attempt: true },
        // Its one question is the unit, so the group solves it whole.
        {
          unitId: 'practice-2',
          figures: [bytes('src-4')],
          attempt: false,
          groupTitles: [group!.title],
        },
      ]);
      // Private: the request holds neither the list nor a digest.
      expect(projection.input).not.toHaveProperty('taskFigures');
      expect(JSON.stringify(projection.input)).not.toContain('1'.repeat(64));
      expect(lesson.projection.taskFigures).toEqual([]);
    });

    it('is no explanation: only a task is asked with its figure', () => {
      const units = withUnit('rule-2', 'صيغة الميل والمقطع\nالمستقيم في الشكل المجاور ميله ثابت.');
      expect(tasksOf({ units })).toEqual({ tasks: [], required: [] });
    });
  });

  it('asks each teaching position for the roles its own units need', () => {
    expect(lesson.projection.input.requiredRoles).toEqual([
      { position: 0, roles: ['orientation'] },
      { position: 1, roles: ['explanation', 'worked_example'] },
      { position: 3, roles: ['explanation', 'worked_example'] },
      { position: 5, roles: ['explanation', 'worked_example', 'summary'] },
    ]);
    const bare = mathLesson({
      units: lessonUnits().filter(({ id }) => id !== 'example-3' && !id.startsWith('practice')),
      guide: null,
      exercises: false,
    });
    expect(bare.projection.input.requiredRoles!.at(-1)).toEqual({
      position: 5,
      roles: ['explanation', 'summary'],
    });
  });

  it('gives a printed activity its own role, from the kind the source filed it under', () => {
    const units = lessonUnits();
    units.splice(units.findIndex(({ id }) => id === 'rule-2') + 1, 0, {
      id: 'lab-2',
      kind: 'INVESTIGATION',
      element: 'supporting',
      text: 'ارسم مستقيمين متوازيين، ثم قس الزوايا الناتجة عن قاطع لهما ودوّن ما تلاحظه.',
      part: 2,
    });
    const from = mathLesson({ units });
    // The role alone never creates an attempt.
    expect(mapped('lab-2', from)).toMatchObject({
      assignedRole: 'activity',
      participation: 'none',
    });
    expect(mapped('lab-2', from).required).toBe(true);
    expect(from.projection.input.requiredRoles[2]!.roles).toContain('activity');
    expect(lesson.projection.input.requiredRoles[2]!.roles).not.toContain('activity');
  });
});

describe('the rendered request', () => {
  it('fills the pair from the lesson, and stops on a passage that is not whole', () => {
    const { user } = render();
    expect(user).not.toMatch(/\{\{/);
    for (const id of lesson.projection.input.requiredPassageIds)
      expect(user).toContain(`[[CONTENT_UNIT id=${id} `);
    const cut = structuredClone(lesson.projection.input);
    cut.sourceText = cut.sourceText.replace('تحقق من فهمك\n(4, 1)', '[[/CONTENT_UNIT]]');
    cut.sourceText = cut.sourceText.slice(0, cut.sourceText.indexOf('id=check-3'));
    expect(() => render({ ...lesson, projection: { ...lesson.projection, input: cut } })).toThrow(
      /MATH_PLANNER_INPUT_INVALID: pdfContent.*check-3/,
    );
  });

  it('is built from the lesson alone: the same lesson gives the same request', () => {
    const frozen = structuredClone(lesson.input.units);
    expect(render(mathLesson())).toEqual(render());
    expect(lesson.input.units).toEqual(frozen);
  });
});
