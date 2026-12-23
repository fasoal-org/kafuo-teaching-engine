// Planner V3 (22 Dec 2026): which book evidence a quiz may use, who owns each item, and why an
// answered item is withheld. What binds a planned quiz to it: `math-planner-assessment.test.ts`.
import { describe, expect, it } from 'vitest';
import { factUnitsOf } from '@/lib/server/teaching-package/book-fact-coverage';
import type { AuthorizedAssessment } from '@/lib/server/teaching-package/math-planner-pools';
import { projectMathPlannerInput } from '@/lib/server/teaching-package/math-planner-projection';
import {
  LONG_PASSAGE,
  lessonGuide,
  lessonUnits,
  mathLesson,
} from '../fixtures/math-planner-lesson';

const lesson = mathLesson();
const poolOf = (ref: string, from = lesson) =>
  from.projection.pools.objectives.find(({ objectiveRef }) => objectiveRef === ref)!;
const withheldOf = (from = lesson) =>
  from.projection.pools.withheld.map(({ unitId, label, reason }) => `${unitId}/${label}/${reason}`);
const labelled = (record: AuthorizedAssessment) =>
  record.identity.kind === 'item' ? record.identity.label : record.identity.kind;
const item = (label: string, ref = 'lo-1', from = lesson) =>
  poolOf(ref, from).records.find((record) => labelled(record) === label)!;
/** Every offered book item of the lesson, as `unit/label`. */
const offeredItems = (from = lesson) =>
  from.projection.pools.objectives.flatMap((pool) =>
    pool.records.flatMap(({ identity }) =>
      identity.kind === 'item' ? [`${identity.unitId}/${identity.label}`] : [],
    ),
  );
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

describe('the pool of an objective', () => {
  it('offers unsolved applications first, then the solved check as recall', () => {
    const { records } = poolOf('lo-1');
    expect(records.map(({ priority }) => priority)).toEqual(
      [...records.map(({ priority }) => priority)].sort(),
    );
    expect(records.filter(({ priority }) => priority === 1).map(labelled)).toEqual(
      expect.arrayContaining(['7', '8']),
    );
    expect(records.filter(({ priority }) => priority === 4).map(labelled)).toEqual(['1A', '1B']);
    expect(records.some(({ priority }) => (priority as number) === 2)).toBe(false);
  });

  it('never offers a question an exercise group solves, beside its free siblings', () => {
    const solved = lesson.projection.input.exerciseGroups.flatMap((group) =>
      group.items.map((entry) => `${entry.unitId}/${entry.question}`),
    );
    expect(solved.length).toBeGreaterThan(0);
    const offered = offeredItems();
    expect(offered.filter((entry) => solved.includes(entry))).toEqual([]);
    // The same unit holds both: being reserved is a matter of one question, not of its unit.
    expect(offered.some((entry) => entry.startsWith('practice-1/'))).toBe(true);
    expect(withheldOf().some((entry) => /^practice-1\/\d\/reserved$/.test(entry))).toBe(true);
  });

  it('refuses a check whose labels are printed after their questions', () => {
    // Read forward, «2B» would get the question of «2A» with the answer of «2B».
    expect(withheldOf()).toEqual(
      expect.arrayContaining(['check-2/2A/text_not_isolated', 'check-2/2B/text_not_isolated']),
    );
    expect(poolOf('lo-2').records.map(labelled)).toEqual(['3']);
  });

  it('refuses a question whose shared line carries other numbered questions', () => {
    const guide = lessonGuide();
    guide.items.push(approved('practice-1', '53', 'y = 1'));
    const mixed = mathLesson({
      units: withUnit('practice-1', {
        text: `${textOf('practice-1')}\nحدد هل المستقيمان متوازيان في كل مما يأتي:\ny = 2x + 4 \\quad (51) y = 3x + 7 \\quad (52)\n(53 اكتب معادلة المستقيم المار بالنقطة (61, 62).`,
      }),
      guide,
    });
    expect(withheldOf(mixed)).toContain('practice-1/53/text_not_isolated');
    // The questions printed before the shared line keep their own text.
    expect(poolOf('lo-1', mixed).records.map(labelled)).toEqual(expect.arrayContaining(['7', '8']));
  });

  it('refuses an exercise that applies the skills of two objectives', () => {
    const numbers = [13, 14, 15, 16, 17, 18];
    const guide = lessonGuide();
    for (const n of numbers)
      guide.items.push(approved('practice-2', String(n), `y = ${n + 50}x + 1`));
    const shared = mathLesson({
      units: withUnit('practice-2', {
        text: [textOf('practice-2'), ...numbers.map((n) => `${n}) الميل ${n + 50} والمقطع 1`)].join(
          '\n',
        ),
      }),
      guide,
    });
    // Its header names an example of each objective, so its owner is not known.
    expect(withheldOf(shared)).toEqual(
      expect.arrayContaining(['practice-2/18/skill_in_several_objectives']),
    );
    expect(offeredItems(shared).some((entry) => entry.startsWith('practice-2/'))).toBe(false);
  });

  it('refuses a book choice, whose letters name the book’s own options', () => {
    const guide = lessonGuide();
    guide.items = guide.items.map((entry) =>
      entry.contentUnitId === 'check-3'
        ? { ...entry, answer: { type: 'choice' as const, value: 'B' } }
        : entry,
    );
    expect(withheldOf(mathLesson({ guide }))).toContain('check-3/3/book_choice');
  });

  it('owes one printed fact a unit, and never the name of a figure or a printed label', () => {
    const fact = mathLesson({ units: withUnit('rule-3', { text: WITH_A_FACT }) });
    const printed = poolOf('lo-3', fact).records.filter(({ priority }) => priority === 3);
    expect(printed.length).toBeGreaterThan(0);
    expect(printed.filter(({ required }) => required)).toHaveLength(1);
    // The fact is its own answer: the request names only its kind and its unit.
    expect(JSON.stringify(fact.projection.input.assessmentRecords)).not.toContain('180');

    const figure = mathLesson({
      units: withUnit('rule-3', {
        text: `المضلعات المتطابقة\n${LONG_PASSAGE}\nالمضلع PQRS \\cong المضلع GFED.`,
      }),
    });
    // The shared reader does offer the name of the figure as a fact.
    expect(figure.evidence.factUnits.flatMap(({ facts }) => facts.map((f) => f.text))).toContain(
      'GFED',
    );
    expect(poolOf('lo-3', figure).records.map(({ priority }) => priority)).toEqual([5]);
  });

  /** The facts `rule-3` owes, and every one the shared reader finds in it. */
  const factsOf = (text: string, change: object = {}) => {
    const units = withUnit('rule-3', { text: `${text}\n${LONG_PASSAGE}`, ...change });
    const from = mathLesson({ units });
    const texts = new Map(units.map((unit) => [unit.id, unit.text]));
    return {
      owed: poolOf('lo-3', from).records.filter(({ required }) => required),
      // Before a fact that no question can be proved to ask is left out.
      read: factUnitsOf(from.input.book, texts).flatMap(({ facts }) =>
        facts.map((fact) => fact.text),
      ),
    };
  };

  it('owes no number that is only the label of an exercise', () => {
    // The shapes of lesson 224's unit 6700: a practice page the book map gives no element.
    const page = 'x (10)   y (11)   z (12)   w (13)\n(17) برهان: اكتب برهانًا ذا عمودين.';
    const practice = factsOf(page, { kind: 'PRACTICE_CONTINUED', element: null });
    expect(practice.read).toContain('12');
    expect(practice.owed).toEqual([]);
    // An amount an exercise gives is asked with, never taught.
    const given = factsOf('1) أوجد الزاوية الثالثة إذا كان مجموع قياسات الزوايا 180 درجة.', {
      kind: 'PRACTICE_CONTINUED',
      element: null,
    });
    expect(given.read.some((text) => text.includes('180'))).toBe(true);
    expect(given.owed).toEqual([]);
    // The same labels in a unit the map calls a rule: the number is still only a label.
    expect(factsOf('x (10)   y (11)   z (12)   w (13)').owed).toEqual([]);
  });

  it('owes no number read together with the symbol of the next line of a table', () => {
    // The shape of lesson 195's unit 5486.
    const table = 'Z الأعداد الصحيحة -5, 17, -23, 8 W الأعداد الكلية 0, 1, 2, 3.';
    expect(factsOf(table).read).toContain('8 W');
    expect(factsOf(table).owed).toEqual([]);
  });

  it.each([
    ['a sum of angles', 'مجموع قياسات زوايا المثلث 180 درجة.', {}],
    ['a measured quantity', 'تبلغ قدرة المصباح 60 W في هذا المثال.', {}],
    // An explanation in numbered lines sets no exercise, whatever element the map gives it.
    [
      'an explanation in numbered lines',
      'مجموع قياسات زوايا المثلث 180 درجة.\n1) لفظيًا: جملة تصف العلاقة.\n2) بيانيًا: نقاط في المستوى.',
      { kind: 'CORE', element: null },
    ],
  ])('still owes %s', (_name, text, change) => {
    const { owed } = factsOf(text, change);
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ priority: 3, use: 'printed_fact', unitIds: ['rule-3'] });
  });

  it('shows the Planner a task and a skill, and keeps identity and answers private', () => {
    const shown = lesson.projection.input.assessmentRecords;
    const allowed = [
      'ref',
      'priority',
      'use',
      'part',
      'unitId',
      'unitIds',
      'task',
      'skill',
      'required',
    ];
    for (const record of shown.flatMap(({ records }) => records))
      expect(Object.keys(record).filter((key) => !allowed.includes(key))).toEqual([]);
    expect(JSON.stringify(shown)).not.toMatch(/ANSWER-/);
    const refs = shown.flatMap(({ records }) => records.map(({ ref }) => ref));
    expect(new Set(refs).size).toBe(refs.length);
  });
});

describe('who owns an item', () => {
  const numbered = (from: number, to: number, line: (n: number) => string) =>
    Array.from({ length: to - from + 1 }, (_, index) => `${from + index}) ${line(from + index)}`);
  /**
   * The shape of a real page: one practice unit of the last part, whose first questions apply
   * an example of an earlier objective and whose last ones apply its own.
   */
  const mixedPage = () => {
    const guide = lessonGuide();
    guide.items = [
      ...guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2'),
      ...Array.from({ length: 16 }, (_, index) =>
        approved('practice-2', String(11 + index), `y = ${index + 51}x + 1`),
      ),
    ];
    return mathLesson({
      units: withUnit('practice-2', {
        paired: 'example-3',
        text: [
          'المثال 2',
          'اكتب معادلة المستقيم في كل مما يأتي:',
          ...numbered(11, 18, (n) => `الميل ${n + 40} والمقطع 1`),
          'المثال 3',
          'قارن بين الميلين في كل مما يأتي:',
          ...numbered(19, 26, (n) => `الميل ${n + 40} والميل ${n + 60}`),
        ].join('\n'),
      }),
      guide,
    });
  };

  it('follows the reference nearest before each item, and keeps the unit’s other items', () => {
    const page = mixedPage();
    const conflicts = withheldOf(page).filter((entry) => entry.endsWith('/owner_conflict'));
    expect(conflicts.length).toBeGreaterThan(0);
    for (const entry of conflicts) expect(Number(entry.split('/')[1])).toBeLessThan(19);
    const offered = offeredItems(page).filter((entry) => entry.startsWith('practice-2/'));
    expect(offered.length).toBeGreaterThan(0);
    for (const entry of offered) expect(Number(entry.split('/')[1])).toBeGreaterThan(18);
    // Neither the objective of the example it names nor any other earlier one takes it.
    for (const ref of ['lo-1', 'lo-2'])
      expect(poolOf(ref, page).records.some(({ unitIds }) => unitIds.includes('practice-2'))).toBe(
        false,
      );
  });

  it('states the printed part, and the example as the skill', () => {
    for (const record of poolOf('lo-3', mixedPage()).records)
      expect(record).toMatchObject({ part: 3, skillUnitId: 'example-3' });
    expect(item('7')).toMatchObject({ part: 1, skillUnitId: 'example-1' });
  });

  /** `practice-1`, printed under another header. Example 1 is its paired example. */
  const headed = (header: string) =>
    mathLesson({
      units: withUnit('practice-1', {
        text: textOf('practice-1').replace('المثال 1', header),
      }),
    });
  const freeItems = (from: ReturnType<typeof mathLesson>) =>
    offeredItems(from).filter((entry) => entry.startsWith('practice-1/'));

  it.each(['المثال 2', 'المثال 2:', 'المثال ٢:', 'المثال ۲ -', '(المثال 2)', 'المثال 2.'])(
    'never falls back to the paired example under «%s»',
    (header) => {
      const other = headed(header);
      expect(freeItems(other)).toEqual([]);
      expect(withheldOf(other)).toEqual(
        expect.arrayContaining(['practice-1/7/owner_conflict', 'practice-1/8/owner_conflict']),
      );
      // The same header with the item's own example offers what the plain one does.
      const own = headed(header.replace(/[2٢۲]/u, '1'));
      expect(freeItems(own)).toEqual(freeItems(lesson));
      expect(item('7', 'lo-1', own).skillUnitId).toBe('example-1');
    },
  );

  it.each(['المثال ؟', 'المثال الأول', 'المثال 1.5', 'المثال 1-2', 'الأمثلة 1'])(
    'withholds the items under «%s», which no one can read, with its own reason',
    (header) => {
      const doubtful = headed(header);
      expect(freeItems(doubtful)).toEqual([]);
      expect(withheldOf(doubtful)).toEqual(
        expect.arrayContaining([
          'practice-1/7/reference_unreadable',
          'practice-1/8/reference_unreadable',
        ]),
      );
    },
  );

  it.each([
    'مثال رقم 2',
    'مثال: 2',
    'مثال - 2',
    'أمثلة: 2',
    'مثال ثان',
    'للمثال 2',
    'بالمثال 2',
    'انظر المثال 2',
    'راجع المثال 2',
    'كما في المثال 2',
    'تمارين على المثال 2',
    'Example 2',
    'Ex. 2',
    '<b>المثال 2</b>',
    '| 5-8 | 2 |',
    'ﺍﻟﻤﺜﺎﻝ 2',
    'الم\u200cثال 2',
    'المثا ل 2',
    'مثالي 2 و 1',
    'النموذج 2',
    'المسألة المحلولة 2',
    'Exemple 2',
    'م 2',
    'المثال 1، الدرس 2',
    'للأسئلة 1-4 انظر المثال 1، وللأسئلة 5-8 انظر المثال 2',
  ])('offers nothing under the paired example when another is named: «%s»', (header) => {
    const other = headed(header);
    expect(freeItems(other)).toEqual([]);
    const reasons = withheldOf(other).filter((entry) => /^practice-1\/[78]\//.test(entry));
    expect(reasons).toHaveLength(2);
    for (const entry of reasons)
      expect(entry).toMatch(/\/(?:reference_unreadable|owner_conflict)$/);
  });

  it('reads an example of this lesson by its page or by the lesson’s own number', () => {
    const under = (header: string, title: string, other = textOf('practice-2')) =>
      mathLesson({
        units: lessonUnits().map((unit) =>
          unit.id === 'title'
            ? { ...unit, text: title }
            : unit.id === 'practice-1'
              ? { ...unit, text: unit.text.replace('المثال 1', header) }
              : unit.id === 'practice-2'
                ? { ...unit, text: other }
                : unit,
        ),
      });
    const numbered = 'ميل المستقيم\n2-3';
    expect(freeItems(under('المثال 1، الدرس 2-3', numbered))).toEqual(freeItems(lesson));
    expect(withheldOf(under('المثال 2، الدرس 2-3', numbered))).toContain(
      'practice-1/7/owner_conflict',
    );
    // Another lesson's example, one nobody can tell, and one with a page: no unit carries its own.
    const doubtful = [
      under('المثال 1 ص 45', 'ميل المستقيم'),
      under('المثال 1 (صفحة 45)', 'ميل المستقيم'),
      under('المثال 1، الدرس 2-4', numbered),
      under('المثال 1، الدرس 2', numbered),
      under('المثال 1، الدرس 2-3', 'ميل المستقيم'),
      under('المثال 1 ص 12', 'ميل المستقيم', `${textOf('practice-2')}\nالمثال 1 ص 45`),
    ];
    for (const [index, one] of doubtful.entries()) {
      expect(freeItems(one), String(index)).toEqual([]);
      expect(withheldOf(one), String(index)).toContain('practice-1/7/reference_unreadable');
    }
  });

  it.each(['التقويم 2', 'تدريب 2', 'تدريبات 2', 'اختبار 2'])(
    'takes the section’s own number for no reference: «%s»',
    (header) => {
      expect(freeItems(headed(header))).toEqual(freeItems(lesson));
    },
  );

  it('reads an example named after the question, and withholds what it cannot read', () => {
    const after = (words: string) =>
      mathLesson({
        units: withUnit('practice-1', {
          text: `${textOf('practice-1').replace('المثال 1\n', '')} ${words}`,
        }),
      });
    expect(withheldOf(after('(انظر المثال 2)'))).toContain('practice-1/8/owner_conflict');
    expect(withheldOf(after('كما في المثال 2'))).toContain('practice-1/8/reference_unreadable');
    for (const words of ['(انظر المثال 1)', ''])
      expect(freeItems(after(words)), words).toEqual(freeItems(lesson));
    // A check too: the example in its own words is not the one it is paired with.
    const check = mathLesson({
      units: withUnit('check-3', {
        text: '3) أوجد ميل المستقيم الذي معادلته y = 7x كما في المثال 1.',
      }),
    });
    expect(withheldOf(check)).toContain('check-3/3/reference_unreadable');
  });

  it('takes the paired example only when the page prints no reference', () => {
    const plain = headed('تدرب وحل المسائل');
    expect(freeItems(plain)).toEqual(freeItems(lesson));
    expect(item('7', 'lo-1', plain).skillUnitId).toBe('example-1');
  });

  it('reads a reference the parser made a unit of its own', () => {
    const split = (header: string, after = 0) => {
      const units = withUnit('practice-1', {
        text: textOf('practice-1').replace('المثال 1\n', ''),
      });
      const at = units.findIndex(({ id }) => id === 'practice-1');
      units.splice(at + after, 0, {
        id: 'margin',
        kind: 'GUIDED_PRACTICE',
        element: 'ignore',
        part: 1,
        text: header,
      });
      return mathLesson({ units });
    };
    expect(freeItems(split('المثال 1'))).toEqual(freeItems(lesson));
    expect(withheldOf(split('المثال 2'))).toContain('practice-1/7/owner_conflict');
    for (const header of [
      'المثال ؟',
      'مثال ثان',
      'Ex. 2',
      'للأسئلة 1-4 انظر المثال 1، وللأسئلة 5-8 انظر المثال 2',
    ])
      expect(withheldOf(split(header)), header).toContain('practice-1/7/reference_unreadable');
    // Printed after the exercises, a list of them names them all the same, a header does not.
    const list = '| الأسئلة | المثال |\n| 1-4 | 1 |\n| 5-8 | 2 |';
    expect(withheldOf(split(list, 1))).toContain('practice-1/7/reference_unreadable');
    expect(freeItems(split('المثال 2', 1))).toEqual(freeItems(lesson));
    // A sentence of the lesson before it that speaks of an example heads no exercise.
    expect(freeItems(split('يمكنك استعمال صيغة الميل في المثال 2 لإيجاد المقطع أيضًا.'))).toEqual(
      freeItems(lesson),
    );
  });

  it('refuses an item printed before its example, and a number two parts give an example', () => {
    const units = lessonUnits();
    const practice = units.findIndex(({ id }) => id === 'practice-1');
    const [moved] = units.splice(practice, 1);
    const early = [...units];
    early.splice(1, 0, moved!);
    expect(withheldOf(mathLesson({ units: early }))).toContain('practice-1/7/owner_conflict');

    const twice = withUnit('example-3', { text: textOf('example-3').replace('مثال 3', 'مثال 1') });
    expect(withheldOf(mathLesson({ units: twice }))).toContain('practice-1/7/skill_unverified');
  });

  it('names no single skill when the reference names several examples', () => {
    const units = withUnit('example-2', { part: 1 }).map((unit) =>
      unit.id === 'practice-1'
        ? { ...unit, text: unit.text.replace('المثال 1', 'المثالان 1, 2') }
        : unit,
    );
    const several = mathLesson({ units });
    expect(item('7', 'lo-1', several)).toMatchObject({
      skillUnitIds: ['example-1', 'example-2'],
      skill: 'هدف الجزء 1',
    });
    expect(item('7')).not.toHaveProperty('skillUnitIds');
    expect(item('7').skill).toBe('حساب الميل');
  });

  it('lists the lesson’s own examples, without the units that only apply one', () => {
    const listed = (text: string) => {
      const units = lessonUnits();
      units.splice(units.findIndex(({ id }) => id === 'example-3') + 1, 0, {
        id: 'printed',
        kind: 'WORKED_EXAMPLE',
        element: 'worked_example',
        part: 3,
        text,
      });
      return mathLesson({ units }).projection.pools.exampleUnitIds;
    };
    const own = ['example-1', 'example-2', 'example-3'];
    expect(listed('المثال 3: (1) قارن بين الميلين 5 و 7.')).toEqual(own);
    expect(listed('المثال ؟ (1) قارن بين الميلين 5 و 7.')).toEqual(own);
    // Its own title makes it an example, whatever a line of its solution starts with.
    expect(listed('مثال 4\n1) نحسب الميل.\nالمثال السابق يوضح ذلك.\n2) نقارن.')).toEqual([
      ...own,
      'printed',
    ]);
  });

  it('refuses an item whose reference names no example of the lesson', () => {
    const unknown = mathLesson({
      units: withUnit('practice-1', {
        text: textOf('practice-1').replace('المثال 1', 'المثال 9'),
      }),
    });
    expect(withheldOf(unknown)).toContain('practice-1/8/skill_unverified');
    expect(offeredItems(unknown).some((entry) => entry.startsWith('practice-1/'))).toBe(false);
  });
});

describe('an item that is not alone', () => {
  const lettered = `${textOf('practice-1')}\n9) يسير سائق بسرعة ثابتة قدرها 71 كيلومترًا في الساعة.\na) أوجد المسافة بعد 5 ساعات.\nb) أوجد المسافة بعد 9 ساعات.`;
  const withParts = (statusOfB: 'approved' | 'doubtful' | 'missing') => {
    const guide = lessonGuide();
    guide.items.push(
      approved('practice-1', '9a', '355'),
      statusOfB === 'approved'
        ? approved('practice-1', '9b', '639')
        : { contentUnitId: 'practice-1', label: '9b', status: statusOfB },
    );
    return mathLesson({ units: withUnit('practice-1', { text: lettered }), guide });
  };
  /** The same question on a page of its own, under no instruction of another list. */
  const alone = (parts: readonly string[]) => {
    const guide = lessonGuide();
    guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-1');
    guide.items.push(...parts.map((label) => approved('practice-1', label, '355')));
    const text = `المثال 1\n${lettered.slice(lettered.indexOf('9) يسير'))}`;
    // No exercise group, which would solve the only question of the page.
    return mathLesson({ units: withUnit('practice-1', { text }), guide, exercises: false });
  };

  it('is never offered under an instruction that asks something else', () => {
    // A learner would read «أوجد ميل المستقيم …» above a question about a driver.
    expect(withheldOf(withParts('approved'))).toContain('practice-1/9a/no_question_of_its_own');
  });

  it.each([
    ['values and no request', '(3, 5), (5, 11)', 'no_question_of_its_own'],
    ['a formula nothing can draw', 'أوجد قيمة \\frac{1}{.', 'not_displayable'],
  ])('is never offered when it prints %s', (_name, text, reason) => {
    const guide = lessonGuide();
    guide.items = guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-1');
    guide.items.push(approved('practice-1', '1', '3'));
    const units = withUnit('practice-1', { text: `المثال 1\n1) ${text}` });
    expect(withheldOf(mathLesson({ units, guide, exercises: false }))).toContain(
      `practice-1/1/${reason}`,
    );
  });

  it('offers each part of a question with the setup they share and nothing else', () => {
    const { task } = item('9a', 'lo-1', alone(['9a', '9b']));
    expect(task).toContain('71 كيلومترًا');
    expect(task).toContain('5 ساعات');
    expect(task).not.toContain('9 ساعات');
  });

  it('holds the whole question of a doubtful part, and no other question', () => {
    const held = withParts('doubtful');
    expect(withheldOf(held)).toContain('practice-1/9a/held_sibling');
    expect(offeredItems(held)).toEqual(expect.arrayContaining(['practice-1/7', 'practice-1/8']));
    // A part the guide only has no answer for marks a boundary and holds nothing.
    expect(withheldOf(withParts('missing'))).not.toContain('practice-1/9a/held_sibling');
    const { task } = item('9a', 'lo-1', alone(['9a']));
    expect(task).not.toContain('9 ساعات');
  });

  it.each([
    ['6. (21, 23)، (22, 26)'],
    ['6- (21, 23)، (22, 26)'],
    ['٦- (21, 23)، (22, 26)'],
    ['[6] (21, 23)، (22, 26)'],
    ['⑥ (21, 23)، (22, 26)'],
    ['| 6. (21, 23)، (22, 26)'],
    ['7) (31, 33)، (32, 36)'],
  ])('is never offered with the question that shares its line: «%s»', (next) => {
    const guide = lessonGuide();
    guide.items = guide.items.filter(
      ({ contentUnitId, label }) => contentUnitId !== 'practice-1' || Number(label) <= 5,
    );
    const page = (line: string) =>
      mathLesson({
        units: withUnit('practice-1', {
          text:
            textOf('practice-1').split('\n5)')[0]! +
            `\n5) (12, 14)، (14, 20)${line}\n9) (51, 53)، (52, 56)\n10) (61, 63)، (62, 66)\n11) (71, 73)، (72, 76)`,
        }),
        guide,
      });
    expect(offeredItems(page(''))).toContain('practice-1/5');
    const shared = page(` ${next}`);
    expect(offeredItems(shared)).not.toContain('practice-1/5');
    expect(withheldOf(shared)).toContain('practice-1/5/text_not_isolated');
  });

  it('is cut from the part beside it, without a record of that part', () => {
    const inline = (parts: string) => {
      const guide = lessonGuide();
      guide.items.push(approved('practice-1', '9a', '5'));
      return mathLesson({
        units: withUnit('practice-1', {
          text: `${textOf('practice-1')}\n9) احسب:\n${parts}`,
        }),
        guide,
      });
    };
    for (const parts of ['(أ) 2 + 3 (ب) 4 + 5', '(a) 2 + 3 (B) 4 + 5']) {
      const { task, printed } = item('9a', 'lo-1', inline(parts));
      expect(printed!.own).toBe('2 + 3');
      expect(task).not.toContain('4 + 5');
    }
    expect(withheldOf(inline('(a) 2 + 3 (c) 4 + 5'))).toContain('practice-1/9a/text_not_isolated');
  });

  it('reserves every part of a question a group solves, whatever its record is called', () => {
    const guide = lessonGuide();
    guide.items = [
      ...guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2'),
      approved('practice-2', '12a', '355'),
      { contentUnitId: 'practice-2', label: '12b', status: 'missing' },
      approved('practice-2', '12c', '71'),
    ];
    const grouped = mathLesson({
      units: withUnit('practice-2', {
        paired: 'example-3',
        text: 'المثال 3\n12) يسير سائق بسرعة ثابتة قدرها 71 كيلومترًا في الساعة.\na) أوجد المسافة بعد 5 ساعات.\nb) أوجد المسافة بعد 9 ساعات.\nc) أوجد ميل المستقيم الذي يمثل الحركة.',
      }),
      guide,
    });
    const solved = grouped.projection.input.exerciseGroups.flatMap(({ items }) => items);
    expect(solved.find(({ unitId }) => unitId === 'practice-2')).toMatchObject({
      subparts: ['a', 'b', 'c'],
    });
    expect(withheldOf(grouped)).toEqual(
      expect.arrayContaining(['practice-2/12a/reserved', 'practice-2/12c/reserved']),
    );
  });
});

// Owner decision G (22 Dec 2026): `settled` alone is no approval for the V3 Planner.
describe('an answer nobody approved', () => {
  const withStatus = (
    contentUnitId: string,
    label: string,
    status: 'approved' | 'settled',
    extra: object[] = [],
  ) => {
    const guide = lessonGuide();
    guide.items = [
      ...guide.items.map((entry) =>
        entry.contentUnitId === contentUnitId && entry.label === label
          ? { ...entry, status }
          : entry,
      ),
      ...(extra as typeof guide.items),
    ];
    return mathLesson({ guide });
  };

  it.each([
    ['practice-1', '7'],
    ['check-1', '1B'],
  ])('is never evidence, in an exercise or a check: %s/%s', (unitId, label) => {
    const settled = withStatus(unitId, label, 'settled');
    // The shared resolver still keys it, as it does for every lesson.
    expect(settled.input.resolvedGuide!.keyed.some((entry) => entry.label === label)).toBe(true);
    expect(withheldOf(settled)).toContain(`${unitId}/${label}/not_approved`);
    expect(offeredItems(settled)).not.toContain(`${unitId}/${label}`);
    // Only itself: the approved items beside it stay, and an approved one is offered.
    expect(offeredItems(settled)).toEqual(expect.arrayContaining(['practice-1/8', 'check-1/1A']));
    expect(offeredItems(withStatus(unitId, label, 'approved'))).toContain(`${unitId}/${label}`);
  });

  it('is not approved by a second record of the same label', () => {
    for (const status of ['settled', 'approved'] as const) {
      const doubled = withStatus('practice-1', '7', 'approved', [
        { ...approved('practice-1', '7', '3'), status },
      ]);
      expect(offeredItems(doubled), status).not.toContain('practice-1/7');
      expect(withheldOf(doubled), status).toContain('practice-1/7/not_approved');
    }
  });
});

describe('an item that needs a figure', () => {
  const units = withUnit('check-3', {
    text: '3) اكتب معادلة المستقيم في الشكل المجاور إذا كان ميله 7.',
  });
  const own = { id: 'src-1', sourceContentUnitIds: ['check-3'] };
  /** The lesson on the day a quiz question can show a picture. */
  const showing = (shape: Parameters<typeof mathLesson>[0]) => {
    const from = mathLesson(shape);
    return {
      ...from,
      projection: projectMathPlannerInput({ ...from.input, quizShowsFigures: true }),
    };
  };

  it('is offered to no quiz today, whatever its figure proves', () => {
    for (const figures of [[own], []]) {
      const today = mathLesson({ units, figures });
      expect(withheldOf(today)).toContain('check-3/3/figure_not_shown_in_quiz');
      expect(offeredItems(today)).not.toContain('check-3/3');
      expect(JSON.stringify(today.projection.pools.objectives)).not.toContain('src-1');
    }
    // It stays the printed check that the board sets and solves, and an item that needs no
    // picture is offered as before.
    const mapped = (from: ReturnType<typeof mathLesson>) =>
      from.projection.input.unitMap.find(({ id }) => id === 'check-3')!;
    expect(mapped(mathLesson({ units, figures: [own] }))).toMatchObject({
      assignedRole: 'worked_example',
      participation: 'required_attempt',
      figureIds: ['src-1'],
    });
    expect(offeredItems()).toContain('check-3/3');
  });

  it('leaves its objective the one conceptual question when it has nothing else', () => {
    const today = mathLesson({ units, figures: [own] });
    expect(poolOf('lo-2', today).records.map(({ priority }) => priority)).toEqual([5]);
    expect(poolOf('lo-2', showing({ units, figures: [own] })).records).toHaveLength(1);
  });

  it('is refused when none is attached', () => {
    expect(withheldOf(showing({ units }))).toContain('check-3/3/figure_missing');
  });

  it('is offered with the only figure of its unit, and requires it', () => {
    const shown = showing({ units, figures: [own] });
    expect(item('3', 'lo-2', shown).figureIds).toEqual(['src-1']);
    expect(shown.projection.input.requiredFigureIds).toContain('src-1');
  });

  it('is refused when another figure of its unit was kept out', () => {
    const doubtful = showing({
      units,
      figures: [own],
      withheldFigures: [{ sourceContentUnitIds: ['check-3'] }],
    });
    expect(withheldOf(doubtful)).toContain('check-3/3/figure_unverified');
  });

  it('takes the one of two figures whose own label names it', () => {
    const named = showing({
      units,
      figures: [
        { ...own, figureLabel: '(3)' },
        { ...own, id: 'src-2' },
      ],
      withheldFigures: [{ sourceContentUnitIds: ['check-3'] }],
    });
    expect(item('3', 'lo-2', named).figureIds).toEqual(['src-1']);
    const unnamed = showing({ units, figures: [own, { ...own, id: 'src-2' }] });
    expect(withheldOf(unnamed)).toContain('check-3/3/figure_unverified');
  });
});

describe('the sole conceptual question', () => {
  it('stands only where nothing else exists', () => {
    expect(poolOf('lo-3').records).toEqual([
      expect.objectContaining({
        priority: 5,
        use: 'conceptual_fallback',
        identity: { kind: 'concept' },
        unitIds: ['rule-3'],
      }),
    ]);
    for (const ref of ['lo-1', 'lo-2'])
      expect(poolOf(ref).records.some(({ priority }) => priority === 5)).toBe(false);
  });

  it('is what a lesson without a guide has for each objective, on what teaches it', () => {
    const without = mathLesson({ guide: null });
    expect(
      without.projection.pools.objectives.map(({ records }) =>
        records.map(({ priority, unitIds }) => [priority, unitIds]),
      ),
    ).toEqual([[[5, ['rule-1']]], [[5, ['rule-2']]], [[5, ['rule-3']]]]);
  });

  it('names every unit it stands on, in its task and in its own list', () => {
    const units = lessonUnits();
    const rule = units.findIndex(({ id }) => id === 'rule-3');
    units.splice(rule + 1, 0, {
      ...units[rule]!,
      id: 'rule-3b',
      text: 'المستقيمات المتعامدة\nحاصل ضرب ميليهما سالب واحد.',
    });
    const [record] = mathLesson({ units }).projection.input.assessmentRecords.at(-1)!.records;
    expect(record!.unitIds).toEqual(['rule-3', 'rule-3b']);
    for (const id of record!.unitIds!) expect(record!.task).toContain(id);
  });

  it('is never asked on an example: an objective nothing teaches has an empty pool', () => {
    const bare = mathLesson({ units: withUnit('rule-3', { element: 'worked_example' }) });
    expect(poolOf('lo-3', bare).records).toEqual([]);
  });
});
