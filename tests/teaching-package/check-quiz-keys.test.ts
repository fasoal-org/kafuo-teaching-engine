/**
 * g5.v12 (critical items 27 Nov 2026, QZ-2, decision Q-AK): a check quiz's keys are
 * checked by code against the approved answers of the book items it cites; what is not
 * verified is dropped, and nothing unverified is ever kept.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { teacherParityBook } from '@/lib/server/teaching-package/book-coverage';
import { factUnitsOf, factUnitsOfParts } from '@/lib/server/teaching-package/book-fact-coverage';
import {
  checkQuizReferences,
  FACT_REFERENCES_PER_UNIT,
  isBankedCheckQuiz,
  keyedQuestionCount,
  keyCorrection,
  QUIZ_UNIT_NOT_TESTED,
  quizUnitsNotTested,
  quizUnitsNotTestedOf,
  referenceDirective,
  completeVerifiedQuiz,
  verifyCheckQuizKeys,
} from '@/lib/server/teaching-package/check-quiz-keys';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import type { KafuoBookStructure, KafuoBookStructureUnit } from '@/lib/types/teaching-package';
import type { SceneOutline } from '@/lib/types/generation';
import type { QuizQuestion } from '@/lib/types/stage';

const item = (
  contentUnitId: string,
  label: string,
  answer: KeyedGuideItem['answer'],
): KeyedGuideItem => ({
  contentUnitId,
  label,
  element: 'try_it',
  number: 1,
  letter: null,
  display: label,
  answer,
});

const GUIDE = {
  keyed: [
    item('u2', '1', { type: 'number', value: 300, unit: 'Pa' }),
    item('u5', '1', { type: 'bool', value: true }),
    item('u9', '1', { type: 'text', value: 'الكتلة' }),
  ],
};

// The tags the references carry, in book order.
const T1 = 'ITEM_1';
const T2 = 'ITEM_2';
const T3 = 'ITEM_3';

const checkQuiz = (units: string[], extra: Partial<SceneOutline> = {}): SceneOutline =>
  ({
    id: 'q1',
    type: 'quiz',
    title: 'q1',
    description: '',
    keyPoints: [],
    order: 1,
    teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
    sourceContentUnitIds: units,
    ...extra,
  }) as SceneOutline;

const question = (
  reference: string | undefined,
  labels: string[],
  answer: string[],
  type: QuizQuestion['type'] = 'single',
  stem = 'السؤال',
): QuizQuestion =>
  ({
    id: `q-${reference ?? 'none'}-${labels.join('')}`,
    type,
    question: stem,
    options: labels.map((label, index) => ({ label, value: String.fromCharCode(65 + index) })),
    answer,
    ...(reference ? { reference } : {}),
  }) as unknown as QuizQuestion;

describe('which quizzes are gated', () => {
  it('the check quiz the bank imports, never an attempt or a teaching quiz', () => {
    expect(isBankedCheckQuiz(checkQuiz(['u2']))).toBe(true);
    expect(isBankedCheckQuiz(checkQuiz(['u2'], { id: 'try1-attempt' }))).toBe(false);
    expect(
      isBankedCheckQuiz(
        checkQuiz(['u2'], { teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 } }),
      ),
    ).toBe(false);
    expect(isBankedCheckQuiz({ ...checkQuiz(['u2']), type: 'slide' })).toBe(false);
  });

  it('references are the keyed guide items the quiz cites, tagged in book order', () => {
    const references = checkQuizReferences(
      checkQuiz(['u5', 'u2']),
      GUIDE,
      new Map([['u2', 'ماذا قرأت؟\n(١) احسب الضغط']]),
    );
    expect(references.map((reference) => [reference.tag, reference.item.contentUnitId])).toEqual([
      [T1, 'u2'],
      [T2, 'u5'],
    ]);
    expect(references[0]!.question).toContain('احسب الضغط');
    // No guide (a section item, or a lesson with no matched guide): no reference.
    expect(checkQuizReferences(checkQuiz(['u2']), null)).toEqual([]);
    expect(checkQuizReferences(checkQuiz(['u7']), GUIDE)).toEqual([]);
  });
});

describe('verifyCheckQuizKeys', () => {
  const STATEMENT = 'كتلة الجسم ثابتة عند نقله من مكان إلى آخر';
  const references = checkQuizReferences(
    checkQuiz(['u2', 'u5', 'u9']),
    GUIDE,
    new Map([['u5', `(١) ${STATEMENT}`]]),
  );
  const statement = (labels: string[], key: string, stem = `صح أم خطأ: ${STATEMENT}`) =>
    question(T2, labels, [key], 'single', stem);

  it('combines only complete independently verifiable quiz items across a correction', () => {
    const bound = { identityOf: () => 'bound' as const };
    const first = verifyCheckQuizKeys(
      [question(T1, ['150 Pa', '300 Pa'], ['B'], 'single', 'ما الضغط؟')],
      references,
      bound,
    );
    const second = verifyCheckQuizKeys(
      [
        statement(['صحيحة', 'خاطئة'], 'A'),
        question(T3, ['الحجم', 'الكتلة'], ['B'], 'single', 'ما الكمية؟'),
      ],
      references,
      bound,
    );
    const whole = completeVerifiedQuiz(first, second, references, bound);
    expect(whole?.verifiedTags).toEqual([T1, T2, T3]);
    expect(new Set(whole!.verified.map((q) => q.id)).size).toBe(3);
    expect(completeVerifiedQuiz(first, first, references, bound)).toBeUndefined();
    expect(
      completeVerifiedQuiz(first, second, references, { identityOf: () => 'other' }),
    ).toBeUndefined();
  });
  it('keeps a question whose key states the approved answer, without its tag', () => {
    const result = verifyCheckQuizKeys(
      [
        question(T1, ['150 Pa', '300 Pa'], ['B']),
        statement(['صحيحة', 'خاطئة'], 'A'),
        question(T3, ['الحجم', 'الكتلة'], ['B']),
      ],
      references,
    );
    expect(result.failed).toEqual([]);
    expect(result.verified).toHaveLength(3);
    for (const kept of result.verified) expect(kept).not.toHaveProperty('reference');
  });

  it('a physics stem naming resistors R1 and R2 is not mistaken for an internal tag', () => {
    const result = verifyCheckQuizKeys(
      [question(T1, ['150 Pa', '300 Pa'], ['B'], 'single', 'المقاومتان R1 و R2 على التوالي')],
      references,
    );
    expect(result.failed).toEqual([]);
  });

  it('drops a wrong key (the fixture), an untagged question and an unknown tag', () => {
    const result = verifyCheckQuizKeys(
      [
        question(T1, ['150 Pa', '300 Pa'], ['A']), // keys 150: the wrong number
        question(undefined, ['x', 'y'], ['A']),
        question('ITEM_9', ['x', 'y'], ['A']),
        statement(['صحيحة', 'خاطئة'], 'B'), // keys «false»
      ],
      references,
    );
    expect(result.verified).toEqual([]);
    expect(result.failed.map((entry) => entry.reason)).toEqual([
      'its key is not the approved answer',
      'names no book item',
      'names an unknown book item',
      'its key is not the approved answer',
    ]);
  });

  it('drops what code cannot check: two keys, a multiple question, a second question on one item', () => {
    const result = verifyCheckQuizKeys(
      [
        question(T1, ['300 Pa', '300 Pa'], ['A', 'B']),
        question(T1, ['300 Pa', '300'], ['A']),
        question(T2, ['صحيحة', 'خاطئة'], ['A'], 'multiple', `صح أم خطأ: ${STATEMENT}`),
        question(T3, ['الحجم', 'الكتلة'], ['B']),
        question(T3, ['الكتلة', 'الحجم'], ['A']),
      ],
      references,
    );
    expect(result.verified).toHaveLength(1);
    expect(result.failed.map((entry) => entry.reason)).toEqual([
      'not exactly one correct option',
      'another option also states the approved answer',
      'a multiple question cannot be checked',
      'a second question on the same book item',
    ]);
  });

  it.each(['other', 'unproven'] as const)(
    'Planner V3: a right key on a question read as %s is refused, with its own reason',
    (verdict) => {
      const asked = question(T1, ['150 Pa', '300 Pa'], ['B'], 'single', 'ما ضغط السائل؟');
      const read = vi.fn(() => verdict);
      const result = verifyCheckQuizKeys([asked], references, { identityOf: read });
      expect(result.verified).toEqual([]);
      expect(result.failed.map(({ reason }) => reason)).toEqual(['it asks another book item']);
      // The stem, its reference, and the whole question: an option can name another item.
      expect(read).toHaveBeenCalledExactlyOnceWith('ما ضغط السائل؟', references[0], asked);
    },
  );

  it('Planner V3: a bound question is kept with the tag it answered; a wrong key still is not', () => {
    const [right, wrong] = [
      question(T1, ['150 Pa', '300 Pa'], ['B']),
      question(T3, ['الحجم', 'الكتلة'], ['A']),
    ];
    const bound = { identityOf: () => 'bound' as const };
    const result = verifyCheckQuizKeys([right!, wrong!], references, bound);
    expect(result.verified).toHaveLength(1);
    expect(result.verifiedTags).toEqual([T1]);
    expect(result.failed.map(({ reason }) => reason)).toEqual([
      'its key is not the approved answer',
    ]);
    // Without the check of identity nothing is read differently.
    expect(verifyCheckQuizKeys([right!, wrong!], references)).toEqual(result);
  });

  it.each([
    ['a number within the comparison’s tolerance', { type: 'number', value: 300 }, '300', '301'],
    ['a number without its unit', { type: 'number', value: 300, unit: 'Pa' }, '300 Pa', '300'],
    [
      'an interval closed at the other end',
      { type: 'text', value: '[-4, -1)' },
      '[-4, -1)',
      '(-4, -1]',
    ],
  ] as const)(
    'Planner V3: %s is not the approved answer; every other caller reads it as before',
    (_name, answer, exact, near) => {
      const own = [{ tag: T1, item: item('u2', '1', answer), question: null }];
      const bound = { identityOf: () => 'bound' as const };
      const asked = (key: string) => [question(T1, [key, 'لا شيء مما سبق'], ['A'])];
      expect(verifyCheckQuizKeys(asked(exact), own, bound).verified).toHaveLength(1);
      // The reason is one the writer's correction already uses: no new wording reaches a model.
      expect(verifyCheckQuizKeys(asked(near), own, bound).failed).toEqual([
        { index: 0, tag: T1, reason: 'its key is not the approved answer' },
      ]);
      expect(verifyCheckQuizKeys(asked(near), own).verified).toHaveLength(1);
    },
  );

  it('Planner V3: a sign set apart from its number is read; every other caller reads as before', () => {
    const kept = (value: number, key: string, how = {}) =>
      verifyCheckQuizKeys(
        [question(T1, [key, 'لا شيء مما سبق'], ['A'])],
        [{ tag: T1, item: item('u2', '1', { type: 'number', value }), question: null }],
        how,
      ).verified.length;
    const bound = { identityOf: () => 'bound' as const };
    for (const key of ['- 5', '\\(- 5\\)', '−5', '—5']) {
      expect([kept(-5, key, bound), kept(5, key, bound)]).toEqual([1, 0]);
    }
    expect([kept(-5, '- 5'), kept(5, '- 5')]).toEqual([0, 1]);
  });

  it('Planner V3: another relation is another option; every other caller reads as before', () => {
    const failed = (wrong: string, how = {}) =>
      verifyCheckQuizKeys(
        [question(T1, ['x \\le 3', wrong], ['A'])],
        [{ tag: T1, item: item('u2', '1', { type: 'text', value: 'x \\le 3' }), question: null }],
        how,
      ).failed.map(({ reason }) => reason);
    const bound = { identityOf: () => 'bound' as const };
    const second = ['another option also states the approved answer'];
    for (const wrong of ['x \\ge 3', '\\(x \\geq 3\\)', 'x \\lt 3', 'x < 3'])
      expect(failed(wrong, bound)).toEqual([]);
    // The right option written twice is still two right options.
    for (const wrong of ['x \\leq 3', '\\(x \\le 3\\)'])
      expect(failed(wrong, bound)).toEqual(second);
    // The same quiz without the check of identity: the relations are not compared.
    expect(failed('x \\ge 3')).toEqual(second);
    expect(failed('x \\lt 3')).toEqual(second);
    expect(failed('x \\leq 3')).toEqual(second);
  });

  it('Planner V3: a typed key carries the approved unit; without the pin it is read as before', () => {
    const own = [
      {
        tag: T1,
        item: item('u2', '1', { type: 'number', value: 300, unit: 'Pa' }),
        question: null,
      },
    ];
    const typed = (numeric: QuizQuestion['numeric']) => {
      const written = { id: 'n', type: 'numeric', question: 'ما الضغط؟', answer: ['300'], numeric };
      return [{ ...written, reference: T1 }] as unknown as QuizQuestion[];
    };
    const today = { typedAnswers: true };
    const bound = { ...today, identityOf: () => 'bound' as const };
    const kept = (numeric: QuizQuestion['numeric'], how: typeof today) =>
      verifyCheckQuizKeys(typed(numeric), own, how).verified.length;
    expect([kept({ unit: 'Pa' }, bound), kept({}, bound)]).toEqual([1, 0]);
    expect([kept({ unit: 'Pa' }, today), kept({}, today)]).toEqual([1, 1]);
  });

  it('Wave 3 review H1/M1/L5: a right-looking key on wrong content is never verified', () => {
    const result = verifyCheckQuizKeys(
      [
        // A negated statement keyed «true»: the key is wrong for the stem as written.
        statement(['صحيحة', 'خاطئة'], 'A', `صح أم خطأ: كتلة الجسم ليست ثابتة عند نقله`),
        // A statement that is not the book's own.
        statement(['صحيحة', 'خاطئة'], 'A', 'صح أم خطأ: الوزن ثابت في كل مكان'),
        // «ليس الكتلة» contains «الكتلة» but says the opposite.
        question(T3, ['الحجم', 'ليس الكتلة'], ['B']),
        // A number key with a negation.
        question(T1, ['150 Pa', 'ليس 300 Pa'], ['B']),
        // The internal tag echoed to a learner.
        { ...question(T1, ['150 Pa', '300 Pa'], ['B']), question: `${T1}: احسب الضغط` },
        // Two options sharing one value.
        {
          ...question(T1, ['150 Pa', '300 Pa'], ['B']),
          options: [
            { label: '150 Pa', value: 'B' },
            { label: '300 Pa', value: 'B' },
          ],
        } as unknown as QuizQuestion,
      ],
      references,
    );
    expect(result.verified).toEqual([]);
    expect(result.failed.map((entry) => entry.reason)).toEqual([
      'its statement is not the book’s own',
      'its statement is not the book’s own',
      'its key is not the approved answer',
      'its key is not the approved answer',
      'it shows an internal item tag',
      'two options share one value',
    ]);
  });

  it('re-review N1/N2: a one-item check’s statement and a respaced equation key verify', () => {
    const guide = {
      keyed: [
        item('u6', '1', { type: 'bool', value: false }),
        item('u7', '1', { type: 'text', value: 'y = 2x + 3' }),
      ],
    };
    // A one-item check read whole: box title, instruction, then the statement.
    const refs = checkQuizReferences(
      checkQuiz(['u6', 'u7']),
      { keyed: guide.keyed.map((entry) => ({ ...entry, number: null })) },
      new Map([['u6', 'ماذا قرأت؟\nحدّد صحة العبارة:\nالماء يغلي عند 50 درجة']]),
    );
    const result = verifyCheckQuizKeys(
      [
        question(T1, ['صحيحة', 'خاطئة'], ['B'], 'single', 'صح أم خطأ: الماء يغلي عند 50 درجة'),
        question(T2, ['y=2x+3', 'y=3x+2'], ['A']),
      ],
      refs,
    );
    expect(result.failed).toEqual([]);
    expect(result.verified).toHaveLength(2);
  });

  it('follow-on review: a wrapped statement matches whole, the fallback is one-item only, an equation key is the same equation', () => {
    const wrapped = checkQuizReferences(
      checkQuiz(['u6']),
      { keyed: [{ ...item('u6', '1', { type: 'bool', value: true }), number: null }] },
      new Map([['u6', 'ماذا قرأت؟\nكل عدد أولي أكبر من 2\nهو عدد فردي']]),
    );
    const bool = (stem: string) =>
      verifyCheckQuizKeys([question(T1, ['صحيحة', 'خاطئة'], ['A'], 'single', stem)], wrapped).failed
        .length;
    expect(bool('صح أم خطأ: كل عدد أولي أكبر من 2 هو عدد فردي')).toBe(0);
    // Only the second line of the wrapped statement: not the book's statement.
    expect(bool('صح أم خطأ: كل عدد زوجي هو عدد فردي')).toBe(1);
    // A numbered item never falls back to a unit line (it could be another item's).
    const numbered = checkQuizReferences(
      checkQuiz(['u6']),
      { keyed: [item('u6', '1', { type: 'bool', value: true })] },
      new Map([['u6', 'ماذا قرأت؟\nالعبارة الأولى صحيحة تماما\nالعبارة الثانية خاطئة تماما']]),
    );
    expect(
      verifyCheckQuizKeys(
        [
          question(
            T1,
            ['صحيحة', 'خاطئة'],
            ['A'],
            'single',
            'صح أم خطأ: العبارة الثانية خاطئة تماما',
          ),
        ],
        numbered,
      ).failed,
    ).toHaveLength(1);
    // An equation key that states more than the approved one is not it.
    const equation = checkQuizReferences(checkQuiz(['u7']), {
      keyed: [item('u7', '1', { type: 'text', value: 'x = 3' })],
    });
    expect(
      verifyCheckQuizKeys([question(T1, ['x = 3, x = -3', 'x = 4'], ['A'])], equation).failed,
    ).toHaveLength(1);
    expect(verifyCheckQuizKeys([question(T1, ['x=3', 'x = 4'], ['A'])], equation).failed).toEqual(
      [],
    );
  });

  it('a book choice answer is never a reference: its letter names the book’s own options', () => {
    const guide = { keyed: [item('u3', '2', { type: 'choice', value: 'ب' })] };
    expect(checkQuizReferences(checkQuiz(['u3']), guide)).toEqual([]);
  });

  it('the directive and the correction name each item and its approved answer, never an id', () => {
    const directive = referenceDirective(references);
    expect(directive).toContain(T1);
    expect(directive).toContain('300 Pa');
    expect(directive).not.toContain('u2');
    const correction = keyCorrection(
      [{ index: 0, tag: T1, reason: 'its key is not the approved answer' }],
      references,
    );
    expect(correction).toContain('question 1: its key is not the approved answer');
    expect(correction).toContain('300 Pa');
  });
});

describe('F-W4: a printed fact as a reference (lesson 309, part 2)', () => {
  const lesson = () =>
    JSON.parse(
      readFileSync(
        join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
        'utf8',
      ),
    ) as {
      rules: KafuoBookStructure['rules'];
      units: KafuoBookStructureUnit[];
      texts: Record<string, string>;
    };
  const { rules, units, texts: printed } = lesson();
  // The book as a g5.v12 run requires it: every listed unit with text is required.
  const book = teacherParityBook(
    {
      templateVersionId: '7',
      rules,
      units: units.map((unit) =>
        unit.partIndex !== undefined ? { ...unit, required: true } : unit,
      ),
    },
    { key: 'g5', version: 'g5.v12' },
    undefined,
  )!;
  const texts = new Map(Object.entries(printed));
  const everyFactUnit = factUnitsOf(book, texts);
  /** Part 2 (objective 211): the units its check quiz cites. */
  const PART2_UNITS = ['5690', '5691', '5692', '5693', '5694'];
  const PART2 = checkQuiz(PART2_UNITS);
  const part2 = () => factUnitsOfParts(book, PART2_UNITS, everyFactUnit);

  it('the facts of the quiz’s lesson part, and of no other', () => {
    expect(part2().map(({ unit }) => String(unit.contentUnitId))).toEqual(['5691', '5693']);
    // Part 1 (objective 210): its own unit only.
    expect(
      factUnitsOfParts(book, ['5686', '5688'], everyFactUnit).map(({ unit }) =>
        String(unit.contentUnitId),
      ),
    ).toEqual(['5688']);
    // A unit of no lesson part brings none.
    expect(factUnitsOfParts(book, ['5682'], everyFactUnit)).toEqual([]);
  });

  it('each unit no keyed item tests adds its two most askable facts — Dobson and the DU for 5693', () => {
    const references = checkQuizReferences(PART2, null, texts, part2());
    expect(references.map((reference) => [reference.tag, reference.item.contentUnitId])).toEqual([
      ['FACT_1', '5691'],
      ['FACT_2', '5691'],
      ['FACT_3', '5693'],
      ['FACT_4', '5693'],
    ]);
    // The key is the fact as the book prints it (a definition by its term).
    expect(references.map((reference) => reference.item.answer)).toEqual([
      { type: 'text', value: '90%' },
      { type: 'text', value: 'المخلوقات الحية' },
      { type: 'text', value: '300 دوبسون (DU)' },
      { type: 'text', value: 'دوبسون' },
    ]);
    expect(references.every((reference) => reference.question === null)).toBe(true);
    expect(references.every((reference) => reference.item.display === 'printed fact')).toBe(true);
    expect(references[2]!.fact).toEqual({
      unitId: '5693',
      kind: 'number',
      text: '300 دوبسون (DU)',
    });
    // Two a unit at most.
    expect(FACT_REFERENCES_PER_UNIT).toBe(2);
  });

  it('a unit a keyed item tests adds no fact; without fact units nothing changes', () => {
    const guide = { keyed: [item('5691', '3', { type: 'number', value: 50, unit: 'km' })] };
    const references = checkQuizReferences(PART2, guide, texts, part2());
    expect(references.map((reference) => [reference.tag, reference.item.contentUnitId])).toEqual([
      ['ITEM_1', '5691'],
      ['FACT_1', '5693'],
      ['FACT_2', '5693'],
    ]);
    // Every model before g5.v12, and a run that read no facts: the references as they were.
    expect(checkQuizReferences(PART2, null, texts)).toEqual([]);
    expect(checkQuizReferences(PART2, guide, texts).map((reference) => reference.tag)).toEqual([
      'ITEM_1',
    ]);
  });

  it('the directive names the facts and says what a fact entry is; with none it is the old directive', () => {
    const references = checkQuizReferences(PART2, null, texts, part2());
    const directive = referenceDirective(references);
    expect(directive).toContain(
      'Write the questions ONLY from the book items and the printed facts below, at most one question per entry:',
    );
    expect(directive).toContain(
      '- FACT_3 (a printed fact of the lesson)\n   Printed fact: 300 دوبسون (DU)\n   Approved answer: 300 دوبسون (DU)',
    );
    expect(directive).toContain('naming its entry ("ITEM_1", "FACT_1", …)');
    expect(directive).toContain(
      'A printed fact (FACT_1, …) is a fact the book prints in its text, with no question of its own: write one question a learner answers with that fact, its correct option being the fact as printed.',
    );
    // No fact among the references: word for word the directive of a quiz keyed from book items.
    const old = referenceDirective(checkQuizReferences(checkQuiz(['u2', 'u5', 'u9']), GUIDE));
    expect(old).toContain(
      'Write the questions ONLY from the book items below, at most one question per item:',
    );
    expect(old).toContain('naming its item ("ITEM_1", …)');
    expect(old).not.toContain('FACT');
    expect(old).not.toContain('printed fact');
    // No id and no unit number reaches the writer.
    expect(directive).not.toContain('5693');
  });

  it('a fact’s key is the fact as printed, exactly — never a paraphrase, never a leaked tag', () => {
    const references = checkQuizReferences(PART2, null, texts, part2());
    const verified = verifyCheckQuizKeys(
      [question('FACT_3', ['300 دوبسون (DU)', '400 دوبسون (DU)'], ['A'])],
      references,
    );
    expect(verified.failed).toEqual([]);
    expect(verified.verifiedTags).toEqual(['FACT_3']);
    expect(verified.verified[0]).not.toHaveProperty('reference');
    // The same words whatever their brackets: normalization, not a byte compare.
    expect(
      verifyCheckQuizKeys([question('FACT_3', ['300 دوبسون DU', 'x'], ['A'])], references).failed,
    ).toEqual([]);
    // «300 وحدة دوبسون» is a paraphrase: never mere containment (review M1).
    expect(
      verifyCheckQuizKeys(
        [question('FACT_3', ['300 وحدة دوبسون', 'x'], ['A'])],
        references,
      ).failed.map((entry) => entry.reason),
    ).toEqual(['its key is not the approved answer']);
    // The key names no option; another option also states the fact.
    expect(
      verifyCheckQuizKeys(
        [
          question('FACT_4', ['دوبسون', 'ميجلي'], ['C']),
          question('FACT_4', ['دوبسون', 'دوبسون'], ['A']),
        ],
        references,
      ).failed.map((entry) => entry.reason),
    ).toEqual(['its key names no option', 'another option also states the approved answer']);
    // Nothing internal reaches a learner: a fact tag shown is a leak.
    expect(
      verifyCheckQuizKeys([question('FACT_4', ['FACT_4', 'ميجلي'], ['A'])], references).failed.map(
        (entry) => entry.reason,
      ),
    ).toEqual(['it shows an internal item tag']);
  });

  it('names the units the quiz tests no printed fact of (QUIZ_UNIT_NOT_TESTED)', () => {
    const references = checkQuizReferences(PART2, null, texts, part2());
    const untested = (questions: Parameters<typeof verifyCheckQuizKeys>[0]) =>
      quizUnitsNotTested(verifyCheckQuizKeys(questions, references), references);
    expect(QUIZ_UNIT_NOT_TESTED).toBe('QUIZ_UNIT_NOT_TESTED');
    // Both units of the part, when nothing was written for their facts.
    expect(untested([])).toEqual(['5691', '5693']);
    // One verified question on a unit tests it.
    expect(untested([question('FACT_3', ['300 دوبسون (DU)', 'x'], ['A'])])).toEqual(['5691']);
    expect(untested([question('FACT_2', ['المخلوقات الحية', 'x'], ['A'])])).toEqual(['5693']);
    expect(
      untested([
        question('FACT_1', ['90%', 'x'], ['A']),
        question('FACT_4', ['دوبسون', 'x'], ['A']),
      ]),
    ).toEqual([]);
    // A question whose key was not verified tests nothing.
    expect(
      untested([
        question('FACT_2', ['المخلوقات', 'x'], ['A']),
        question('FACT_3', ['300 دوبسون (DU)', 'x'], ['A']),
      ]),
    ).toEqual(['5691']);
    // No fact reference at all (a quiz keyed from book items only): nothing to test.
    expect(
      quizUnitsNotTested(
        { verified: [], failed: [], verifiedTags: [] },
        checkQuizReferences(checkQuiz(['u2']), GUIDE),
      ),
    ).toEqual([]);
  });

  it('the one regeneration names the facts no question tested; with none, the correction as it was', () => {
    const references = checkQuizReferences(PART2, null, texts, part2());
    const untested = references.filter((reference) => reference.tag === 'FACT_3');
    const correction = keyCorrection([], references, untested);
    expect(correction).toContain(
      'No question tests these printed facts: write one question for each, its correct option being the fact as printed: FACT_3 «300 دوبسون (DU)».',
    );
    expect(keyCorrection([], references)).not.toContain('No question tests');
  });

  it('on a written quiz, whose questions carry no tag: a unit is untested when no stem or correct option names a fact of it', () => {
    const questions = [
      {
        question: 'من العالم الذي بدأ قياس غاز الأوزون في الغلاف الجوي؟',
        answer: ['A'],
        options: [
          { label: 'دوبسون', value: 'A' },
          { label: 'ديفي', value: 'B' },
        ],
      },
      {
        question: 'سؤال آخر',
        answer: ['B'],
        options: [
          { label: 'x', value: 'A' },
          { label: 'y', value: 'B' },
        ],
      },
    ];
    expect(quizUnitsNotTestedOf(questions, part2(), new Set())).toEqual(['5691']);
    // «90%» as a distractor tests nothing: a stem or a correct option names the fact.
    expect(
      quizUnitsNotTestedOf(
        [
          ...questions,
          {
            question: 'كم نسبة الأوزون في الستراتوسفير؟',
            answer: ['B'],
            options: [
              { label: '90%', value: 'A' },
              { label: '10%', value: 'B' },
            ],
          },
        ],
        part2(),
        new Set(),
      ),
    ).toEqual(['5691']);
    expect(
      quizUnitsNotTestedOf(
        [
          ...questions,
          {
            question: 'كم نسبة الأوزون في الستراتوسفير؟',
            answer: ['A'],
            options: [
              { label: '90%', value: 'A' },
              { label: '10%', value: 'B' },
            ],
          },
        ],
        part2(),
        new Set(),
      ),
    ).toEqual([]);
    // A unit a keyed item tests: never untested here.
    expect(quizUnitsNotTestedOf([], part2(), new Set(['5691', '5693']))).toEqual([]);
    expect(quizUnitsNotTestedOf(questions, part2(), new Set(['5691']))).toEqual([]);
  });

  it('review H1: a quiz asks one question a reference, and never fewer than its references', () => {
    const references = checkQuizReferences(PART2, null, texts, part2());
    // The plan said two questions; four references (two units' facts) each have their
    // question, or a unit of the part could never be tested.
    expect(keyedQuestionCount(2, references)).toBe(4);
    // Keyed items only, as before: never more than planned, one a reference at most.
    const keyed = checkQuizReferences(checkQuiz(['u2', 'u5', 'u9']), GUIDE);
    expect(keyedQuestionCount(2, keyed)).toBe(2);
    expect(keyedQuestionCount(undefined, keyed)).toBe(3);
    // The planned count's room decides a second fact: none beyond one a unit.
    expect(
      checkQuizReferences(PART2, null, texts, part2(), 2).map((reference) => [
        reference.tag,
        reference.fact?.text,
      ]),
    ).toEqual([
      ['FACT_1', '90%'],
      ['FACT_2', '300 دوبسون (DU)'],
    ]);
    // One room: the first unit's second fact, in book order.
    expect(checkQuizReferences(PART2, null, texts, part2(), 3).map((r) => r.fact?.text)).toEqual([
      '90%',
      '300 دوبسون (DU)',
      'المخلوقات الحية',
    ]);
    // Room for all, or no planned count: each unit's two stay together.
    expect(checkQuizReferences(PART2, null, texts, part2(), 4).map((r) => r.fact?.text)).toEqual([
      '90%',
      'المخلوقات الحية',
      '300 دوبسون (DU)',
      'دوبسون',
    ]);
    // A keyed item counts: the one question the plan has room for beyond it is 5693's first.
    const guide = { keyed: [item('5691', '3', { type: 'number', value: 50, unit: 'km' })] };
    expect(
      checkQuizReferences(PART2, guide, texts, part2(), 2).map((reference) => reference.tag),
    ).toEqual(['ITEM_1', 'FACT_1']);
  });

  it('re-check N1: a unit that prints no fact a question can be keyed on adds nothing, and never breaks the builder', () => {
    const [ozoneLayer, ozone] = part2();
    const keyable = checkQuizReferences(PART2, null, texts, part2(), 2);
    // A unit of the same part whose only facts are too long for an option, or not examinable.
    const bare = {
      unit: { ...ozone.unit, contentUnitId: 'x1' },
      facts: [
        {
          ...ozone.facts[0]!,
          text: 'المادة الصلبة: حالة من حالات المادة تكون فيها الجزيئات متقاربة ومرتبة في مواضع ثابتة',
          key: 'long',
          examinable: true,
        },
        { ...ozone.facts[1]!, key: 'not-examinable', examinable: false },
      ],
    };
    const units = [ozoneLayer, bare, ozone];
    // No throw, and the same references as without it.
    const references = checkQuizReferences(PART2, null, texts, units, 2);
    expect(references).toEqual(keyable);
    expect(references.map((reference) => reference.fact?.text)).toEqual(['90%', '300 دوبسون (DU)']);
    expect(keyedQuestionCount(2, references)).toBe(references.length);
  });

  it('re-check N3: with facts the count is the references’ own — never a spare question beyond them', () => {
    const keyed = checkQuizReferences(checkQuiz(['u2', 'u5', 'u9']), GUIDE);
    const mixed = [...keyed.slice(0, 1), checkQuizReferences(PART2, null, texts, part2())[0]!];
    // The plan said five; two references are two questions.
    expect(keyedQuestionCount(5, mixed)).toBe(2);
    // The room beyond one question a unit becomes second facts, never a spare question.
    const wide = checkQuizReferences(PART2, null, texts, part2(), 5);
    expect(wide).toHaveLength(4);
    expect(keyedQuestionCount(5, wide)).toBe(4);
  });
});

describe('experiment 1 Dec 2026: a quiz citing only worked examples takes its part’s keyed items', () => {
  // Item 214's shape: the quiz cites Examples 1 and 2 (no guide key); the same part has
  // checks c1, c2 and exercise e1 with approved answers; part 2's check c3 is out of scope.
  const unit = (
    contentUnitId: string,
    element: KafuoBookStructureUnit['element'],
    partIndex: number,
  ): KafuoBookStructureUnit =>
    ({ contentUnitId, kind: 'X', element, required: true, partIndex }) as KafuoBookStructureUnit;
  const book: Pick<KafuoBookStructure, 'units'> = {
    units: [
      unit('ex1', 'worked_example', 1),
      unit('c1', 'try_it', 1),
      unit('ex2', 'worked_example', 1),
      unit('c2', 'try_it', 1),
      unit('e1', 'exercise', 1),
      unit('c3', 'try_it', 2),
    ],
  };
  const guide = {
    keyed: [
      item('e1', '11', { type: 'text', value: 'y = 4x + 9' }),
      item('c3', '5A', { type: 'text', value: 'y = 2' }),
      item('c2', '2A', { type: 'text', value: 'y = 2x + 3' }),
      item('c1', '1A', { type: 'text', value: 'y = 3x - 2' }),
      item('c1', '1B', { type: 'choice', value: 'ج' }),
    ],
  };

  it('takes the part’s keyed checks and exercises in book order, never a choice or another part', () => {
    const references = checkQuizReferences(
      checkQuiz(['ex1', 'ex2']),
      guide,
      undefined,
      undefined,
      undefined,
      book,
    );
    expect(references.map((reference) => reference.item.contentUnitId)).toEqual(['c1', 'c2', 'e1']);
    expect(references.map((reference) => reference.tag)).toEqual([T1, T2, T3]);
  });

  it('keeps to the planned question count', () => {
    const references = checkQuizReferences(
      checkQuiz(['ex1', 'ex2']),
      guide,
      undefined,
      undefined,
      2,
      book,
    );
    expect(
      references.map((reference) => ('label' in reference.item ? reference.item.label : null)),
    ).toEqual(['1A', '2A']);
  });

  it('changes nothing when a cited unit is keyed, or without the book', () => {
    expect(
      checkQuizReferences(checkQuiz(['c2']), guide, undefined, undefined, undefined, book).map(
        (reference) => ('label' in reference.item ? reference.item.label : null),
      ),
    ).toEqual(['2A']);
    expect(checkQuizReferences(checkQuiz(['ex1', 'ex2']), guide)).toEqual([]);
  });
});
