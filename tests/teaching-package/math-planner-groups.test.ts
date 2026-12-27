// Planner V3 (22 Dec 2026): which printed applications of an earlier example may share an
// episode, what the coverage rule does with them, and that one question of an exercise group
// carries nothing of another.
import { buildMathPlannerPrompt } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import {
  ideasMergedSlides,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import { applicationItemsOf } from '@/lib/server/teaching-package/math-planner-groups';
import { lessonGuide, lessonUnits, mathLesson } from '../fixtures/math-planner-lesson';

type Unit = ReturnType<typeof lessonUnits>[number];
/** The book types a margin application as a worked example. */
const application = (id: string, text: string, rest: Partial<Unit> = {}): Unit => ({
  id,
  kind: 'WORKED_EXAMPLE',
  element: 'worked_example',
  part: 3,
  text,
  ...rest,
});
/** The lesson with these units printed after its last example. */
const lessonWith = (...printed: Unit[]) => {
  const units = lessonUnits();
  units.splice(units.findIndex(({ id }) => id === 'example-3') + 1, 0, ...printed);
  return mathLesson({ units });
};
const groupsOf = (...printed: Unit[]) => lessonWith(...printed).projection.applicationGroups;

const FIRST = application('apply-1', 'المثال 3 (1) قارن بين الميلين 5 و 7.');
const SECOND = application('apply-2', 'المثال 3 (2) قارن بين الميلين 4 و 9.');
const THIRD = application('apply-3', 'المثال 3 (3) قارن بين الميلين 6 و 8.');

describe('the applications that may share an episode', () => {
  it('sends precisely the groups used for coverage, in book order, apart from exercises', () => {
    const { projection } = lessonWith(FIRST, SECOND, THIRD);
    expect(projection.input.applicationGroups).toEqual([['apply-1', 'apply-2', 'apply-3']]);
    expect(projection.input.applicationGroups).toEqual(projection.applicationGroups);
    const { system, user } = buildMathPlannerPrompt(projection.input, {
      authoritativeLanguageDirective: 'اشرح بالعربية.',
      skillPolicyText: '0. stage="lesson_opener"',
      sacredText: undefined,
      attachedFigures: [],
      maxSourceChars: 50_000,
    });
    const groups = JSON.stringify(projection.applicationGroups, null, 2);
    expect(system).not.toContain('apply-1');
    expect(user).toContain(
      groups +
        '\n\n## Selected exercise groups in order\n\n' +
        JSON.stringify(projection.input.exerciseGroups, null, 2),
    );
    expect(lessonWith(FIRST).projection.input.applicationGroups).toEqual([]);
  });

  it('apply one same example, one right after the other, in one part', () => {
    expect(groupsOf(FIRST, SECOND)).toEqual([['apply-1', 'apply-2']]);
    expect(groupsOf(FIRST, SECOND, THIRD)).toEqual([['apply-1', 'apply-2', 'apply-3']]);
    expect(groupsOf(FIRST)).toEqual([]);
  });

  it('are not two that name different examples, several, or one nobody can read', () => {
    const naming = (reference: string) => ({
      ...SECOND,
      text: SECOND.text.replace('المثال 3', reference),
    });
    expect(groupsOf(FIRST, naming('المثال 2'))).toEqual([]);
    expect(groupsOf(FIRST, naming('المثالان 2, 3'))).toEqual([]);
    expect(groupsOf(FIRST, naming('المثال ؟'))).toEqual([]);
    // The right reference, and another example in its own words.
    expect(groupsOf(FIRST, { ...SECOND, text: `${SECOND.text} استعمل طريقة المثال 2.` })).toEqual(
      [],
    );
    // The same example, but the lesson prints no such one.
    const absent = (unit: Unit) => ({ ...unit, text: unit.text.replace('المثال 3', 'المثال 8') });
    expect(groupsOf(absent(FIRST), absent(SECOND))).toEqual([]);
    // Two in one unit: which of them its episode would apply is not one thing.
    expect(
      groupsOf(FIRST, { ...SECOND, text: `${SECOND.text}\nالمثال 2 (3) اكتب المعادلة.` }),
    ).toEqual([]);
  });

  // No unit carries its printed page, so an example named with one may be another lesson's.
  it('are not grouped by an example that is named with its page', () => {
    const on = (unit: Unit, page: number) => ({
      ...unit,
      text: unit.text.replace('المثال 3', `المثال 3 ص ${page}`),
    });
    expect(groupsOf(FIRST, SECOND)).toEqual([['apply-1', 'apply-2']]);
    for (const page of [45, 12]) expect(groupsOf(on(FIRST, 45), on(SECOND, page))).toEqual([]);
  });

  it('are not two with anything to teach between them', () => {
    const between = (rest: Partial<Unit> & Pick<Unit, 'text'>): Unit => ({
      id: 'between',
      kind: 'CONCEPT_DEVELOPMENT',
      element: 'supporting',
      part: 3,
      ...rest,
    });
    expect(
      groupsOf(FIRST, between({ text: 'الميل السالب يعني مستقيمًا هابطًا.' }), SECOND),
    ).toEqual([]);
    // Left out of the lesson by the map, and still printed teaching.
    expect(
      groupsOf(
        FIRST,
        between({ element: 'ignore', text: 'انتبه إلى إشارة الميل دائمًا.' }),
        SECOND,
      ),
    ).toEqual([]);
    // A figure's own mark says nothing.
    expect(groupsOf(FIRST, between({ element: 'ignore', text: '3' }), SECOND)).toEqual([
      ['apply-1', 'apply-2'],
    ]);
  });

  it('are not two of different parts', () => {
    expect(groupsOf({ ...FIRST, part: 2 }, SECOND)).toEqual([]);
  });

  // The review's own case: an angle measure and a two-column proof under one reference.
  it('are not a calculation beside a proof or a drawing, nor two proofs', () => {
    const asks = (id: string, number: number, task: string) =>
      application(id, `المثال 3 (${number}) ${task}`);
    const proof = asks('proof', 2, 'برهان: اكتب برهانًا ذا عمودين.');
    expect(groupsOf(FIRST, proof)).toEqual([]);
    expect(groupsOf(asks('first', 1, 'أثبت أن الميلين متساويان.'), proof)).toEqual([]);
    expect(groupsOf(FIRST, asks('drawing', 2, 'مثّل المستقيم بيانيًا.'))).toEqual([]);
    expect(
      groupsOf(asks('one', 1, 'ارسم المستقيم الأول.'), asks('two', 2, 'ارسم المستقيم الثاني.')),
    ).toEqual([['one', 'two']]);
  });

  // One example number is no proof of one skill: it has to be read in both.
  it('R3-core ask for one same thing in one same way, or keep an episode each', () => {
    const asks = (number: number, task: string) =>
      application(`apply-${number}`, `المثال 3 (${number}) ${task}`);
    const pair = (one: string, two: string) => groupsOf(asks(1, one), asks(2, two));
    const BY_POINTS = 'أوجد ميل المستقيم المار بالنقطتين (1, 2)، (3, 8).';
    const together = [['apply-1', 'apply-2']];
    // The control: one skill twice, in the same words and in others.
    expect(pair(BY_POINTS, BY_POINTS.replace('(3, 8)', '(4, 11)'))).toEqual(together);
    expect(pair(BY_POINTS, 'ما مَيْلُ المستقيم الذي يمرّ بالنقطتين (2, 5)، (4, 9)؟')).toEqual(
      together,
    );
    // Another quantity, another shape of it, and the same two quantities the other way round.
    expect(pair('احسب محيط المربع.', 'احسب احتمال ظهور الصورة.')).toEqual([]);
    expect(pair('أوجد ميل المستقيم.', 'أوجد مساحة المربع.')).toEqual([]);
    expect(pair('أوجد مساحة المربع.', 'أوجد مساحة الدائرة.')).toEqual([]);
    expect(
      pair('أوجد محيط الدائرة التي نصف قطرها 5 سم.', 'أوجد نصف قطر الدائرة التي محيطها 5 سم.'),
    ).toEqual([]);
    // The same quantity from other data, and another operation on the same numbers.
    expect(pair(BY_POINTS, 'أوجد ميل المستقيم في الشكل المجاور.')).toEqual([]);
    expect(pair('أوجد 5 + 9.', 'أوجد 7 + 8.')).toEqual(together);
    expect(pair('أوجد 5 + 9.', 'أوجد 5 × 9.')).toEqual([]);
    // Alike in every word, and nothing in them says what the skill is.
    expect(pair('أوجد قيمة x.', 'أوجد قيمة x.')).toEqual([]);
  });

  it('are read through the instruction that stands over questions of data alone', () => {
    const shared = application(
      'apply-1',
      'المثال 3 أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:\n(1) (1, 2)، (3, 8)',
    );
    const data = (number: number, text: string) =>
      application(`apply-${number}`, `المثال 3 (${number}) ${text}`);
    const [second, third] = [data(2, '(2, 5)، (4, 9)'), data(3, '(0, 1)، (2, 7)')];
    expect(groupsOf(shared, second)).toEqual([['apply-1', 'apply-2']]);
    expect(groupsOf(shared, second, third)).toEqual([['apply-1', 'apply-2', 'apply-3']]);
    // Data of another kind, a request of its own, and no instruction at all.
    expect(groupsOf(shared, data(2, 'y = 3x + 2'))).toEqual([]);
    expect(groupsOf(shared, data(2, 'أوجد مساحة المربع.'), third)).toEqual([]);
    expect(groupsOf(second, third)).toEqual([]);
  });

  it('are not a unit whose own questions differ, nor one that is revealed in its own place', () => {
    const area = 'أوجد مساحة المربع.';
    const unit = (id: string, text: string) => application(id, `المثال 3 ${text}`);
    const next = unit('next', `(3) ${area}`);
    expect(groupsOf(unit('both', `(1) ${area} (2) ${area}`), next)).toEqual([['both', 'next']]);
    expect(groupsOf(unit('both', `(1) أوجد محيط المربع. (2) ${area}`), next)).toEqual([]);
    expect(groupsOf(unit('told', `(2) ${area}\nالحل: 25`), next)).toEqual([]);
    const leaning = 'أوجد مساحة المربع في السؤال السابق.';
    expect(groupsOf(unit('one', `(2) ${leaning}`), unit('two', `(3) ${leaning}`))).toEqual([]);
  });

  it('hold no more questions than one solution episode, their lettered parts counted', () => {
    const many = application(
      'apply-2',
      'المثال 3 قارن بين الميلين في كل مما يأتي:\n(2) 4 و 9\n(3) 5 و 9\n(4) 6 و 9\n(5) 7 و 9',
    );
    expect(groupsOf(FIRST, many)).toEqual([]);
    const parts = 'المثال 3 (2) قارن بين الميلين:\n(أ) 4 و 9 (ب) 5 و 9 (ج) 6 و 9';
    expect(groupsOf(FIRST, { ...SECOND, text: parts })).toHaveLength(1);
    expect(groupsOf(FIRST, { ...SECOND, text: `${parts} (د) 7 و 9` })).toEqual([]);
    // Letters that prove no order do not say how much there is.
    expect(groupsOf(FIRST, { ...SECOND, text: parts.replace('(ب)', '(د)') })).toEqual([]);
    const touching = 'المثال 3 (2) قارن بين الزاويتين:\n(a) 45^\\circ(b) 60^\\circ';
    // Beside another comparison of angles: one of slopes would keep both apart by itself.
    const angles = { ...FIRST, text: 'المثال 3 (1) قارن بين الزاويتين 30° و 70°.' };
    expect(groupsOf(angles, { ...SECOND, text: touching })).toEqual([]);
    expect(groupsOf(angles, { ...SECOND, text: touching.replace('(b)', ' (b)') })).toHaveLength(1);
    expect(groupsOf(FIRST, { ...SECOND, text: touching.replace('(b)', ' (b)') })).toEqual([]);
  });

  it('are never the lesson’s own example, nor one that prints a check or teaches on', () => {
    expect(groupsOf({ ...FIRST, text: `مثال 4\n${FIRST.text}` }, SECOND)).toEqual([]);
    expect(
      groupsOf({ ...FIRST, text: `${FIRST.text}\nتحقق من فهمك\n4) أوجد 5 + 9.` }, SECOND),
    ).toEqual([]);
    expect(
      groupsOf(
        {
          ...FIRST,
          text: `${FIRST.text}\nلاحظ أن النظرية الآتية تعمم هذه الفكرة: ميل المستقيم ثابت.`,
        },
        SECOND,
      ),
    ).toEqual([]);
  });

  it('gives three applications of three examples an episode each', () => {
    // The shape of lesson 212, units 6361–6363, with other numbers.
    expect(
      groupsOf(
        application(
          'a',
          'المثال 1 أوجد قياس كل زاوية.\n(1) الأولى x والثانية 23 (2) الأولى 31 والثانية x',
        ),
        application('b', 'المثال 2 (3) موقف: أثبت أن الزاويتين متطابقتان.'),
        application('c', 'المثال 3 (4) برهان: أكمل البرهان.\nالمثال 4 (5) برهان: اكتب برهانًا.'),
      ),
    ).toEqual([]);
  });
});

describe('the coverage rule for a merged episode', () => {
  const episode = (cites: string[]): SceneOutline =>
    ({
      id: 'e',
      type: 'whiteboard-episode',
      teachingRole: 'worked_example',
      title: 'حل',
      description: 'حل',
      keyPoints: ['الفكرة'],
      order: 1,
      sourceContentUnitIds: cites,
    }) as unknown as SceneOutline;
  const from = lessonWith(FIRST, SECOND, THIRD);
  const merged = (cites: string[], change: Partial<CoverageBookStructure> = {}) =>
    ideasMergedSlides([episode(cites)], {
      ...from.input.book,
      applicationGroups: from.projection.applicationGroups,
      ...change,
    }).length;

  it('lets a run of one group share it, and refuses one that passes over the middle', () => {
    expect(merged(['apply-1', 'apply-2'])).toBe(0);
    expect(merged(['apply-3', 'apply-1', 'apply-2'])).toBe(0);
    expect(merged(['apply-1', 'apply-3'])).toBe(1);
  });

  it('refuses a real worked example beside them, another part, and every other lesson', () => {
    expect(merged(['example-3', 'apply-1'])).toBe(1);
    expect(merged(['example-3', 'apply-1', 'apply-2'])).toBe(1);
    expect(merged(['apply-1', 'apply-2'], { applicationGroups: undefined })).toBe(1);
    expect(merged(['apply-1', 'apply-2'], { applicationGroups: [['apply-1'], ['apply-2']] })).toBe(
      1,
    );
    const elsewhere = from.input.book.units.map((unit) =>
      unit.contentUnitId === 'apply-2' ? { ...unit, partIndex: 2 } : unit,
    );
    expect(merged(['apply-1', 'apply-2'], { units: elsewhere })).toBe(1);
  });
});

describe('the questions a unit of applications prints', () => {
  it('are the same however their reference ends', () => {
    for (const reference of ['المثال 2', 'المثال 2:', 'المثال ٢ -', '(المثال 2)'])
      expect(applicationItemsOf(`${reference} (3) أوجد 5 + 9 (4) أوجد 7 + 8`), reference).toEqual([
        '3',
        '4',
      ]);
    expect(applicationItemsOf('المثال 2: أوجد (x - 16) + (a a)')).toEqual([]);
  });
});

describe('one question of an exercise group', () => {
  const grouped = (text: string, labels: string[]) => {
    const guide = lessonGuide();
    guide.items = [
      ...guide.items.filter(({ contentUnitId }) => contentUnitId !== 'practice-2'),
      ...labels.map((label) => ({
        contentUnitId: 'practice-2',
        label,
        status: 'approved' as const,
        answer: { type: 'text' as const, value: 'x' },
      })),
    ];
    return mathLesson({
      units: lessonUnits().map((unit) =>
        unit.id === 'practice-2' ? { ...unit, paired: 'example-3', text } : unit,
      ),
      guide,
    })
      .projection.input.exerciseGroups.flatMap(({ items }) => items)
      .filter(({ unitId }) => unitId === 'practice-2');
  };
  const DAYS = 'إذا كان اليوم هو الأحد فأي يوم يأتي بعد 10 أيام من يوم الثلاثاء؟';

  it('shows its own hidden step, and never one of the question beside it', () => {
    const items = grouped(`المثال 3\n11) أوجد ميل المستقيم الأفقي.\n12) ${DAYS}`, ['11', '12']);
    expect(items.find(({ question }) => question === 12)?.hiddenSteps).toEqual([
      'ordered_named_set',
    ]);
    expect(items.find(({ question }) => question === 11)).not.toHaveProperty('hiddenSteps');
    // The label stands after the days: they are under the instruction the next one shares.
    const mixed = grouped(
      `المثال 3\nأجب عن كل مما يأتي:\n${DAYS} \\quad (11)\nأوجد ميل المستقيم الأفقي \\quad (12)\n(13) أوجد ميل المستقيم الرأسي.`,
      ['11', '12', '13'],
    );
    expect(mixed.length).toBeGreaterThan(0);
    for (const entry of mixed) expect(entry).not.toHaveProperty('hiddenSteps');
  });

  it('names the parts it prints, on one line or on several', () => {
    const [item] = grouped('المثال 3\n12) احسب:\n(أ) 2 + 3 (ب) 4 + 5', ['12a']);
    expect(item).toMatchObject({ subparts: ['a', 'b'] });
    const [broken] = grouped('المثال 3\n12) احسب:\n(a) 2 + 3 (c) 4 + 5', ['12a']);
    expect(broken).not.toHaveProperty('subparts');
  });
});
