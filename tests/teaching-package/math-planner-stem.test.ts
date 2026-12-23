// Planner V3 (owner decision, 23 December 2026): a quiz question on a book item is the book's own.
// The run and the regeneration are tested where they live: `whiteboard-episode-pipeline.test.ts`
// and `regenerate-one-scene.test.ts`. The items that make no question: `math-planner-pools.test.ts`.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { renderQuizMathText } from '@/lib/quiz/math-text';
import {
  referenceDirective,
  verifyCheckQuizKeys,
  type CheckQuizReference,
  type QuestionIdentity,
} from '@/lib/server/teaching-package/check-quiz-keys';
import { parseGuideLabel } from '@/lib/server/teaching-package/guide-answers';
import { normalizeDigits } from '@/lib/server/teaching-package/learner-first-source';
import { printedQuestionProblem } from '@/lib/server/teaching-package/math-planner-eligibility';
import {
  boundQuizReferences,
  sealed,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { needsFigure } from '@/lib/server/teaching-package/math-planner-figures';
import { askedReference } from '@/lib/server/teaching-package/math-planner-identity';
import { bareText, printedItemOf } from '@/lib/server/teaching-package/math-planner-items';
import {
  bookQuestionDirective,
  bookQuestionOf,
  isShownQuestion,
  shownQuestion,
  withBookQuestions,
} from '@/lib/server/teaching-package/math-planner-stem';
import {
  localQuizIssues,
  unkeyedCheckDirective,
} from '@/lib/server/teaching-package/whiteboard-episode/source-quality';
import type { QuizQuestion } from '@/lib/types/stage';
import { mathLesson } from '@/tests/fixtures/math-planner-lesson';

/** What the learner's screen writes as plain letters. */
const plainOf = (text: string) =>
  renderQuizMathText(text)
    .filter(({ type }) => type === 'text')
    .map(({ value }) => value)
    .join(' ');
const CODE = /\\[A-Za-z({]|[\^{}]/u;

describe('a printed question as a learner reads it', () => {
  it.each([
    ['اكتب معادلة المستقيم الذي ميله 3 ومقطعه 5.', 'اكتب معادلة المستقيم الذي ميله 3 ومقطعه 5.'],
    [
      'مستقيم ميله \\frac{1}{2}، ومقطعه 8. ما معادلته؟',
      'مستقيم ميله \\(\\frac{1}{2}\\)، ومقطعه 8. ما معادلته؟',
    ],
    ['أوجد:\nm = -\\frac{3}{2}, b = 5', 'أوجد:\n\\(m = -\\frac{3}{2}, b = 5\\)'],
    [
      'إذا كان m\\angle 3 = (6x + 2)^\\circ و m\\angle 4 = 50^\\circ، فأوجد m\\angle 3.',
      'إذا كان \\(m\\angle 3 = (6x + 2)^\\circ\\) و \\(m\\angle 4 = 50^\\circ\\)، فأوجد \\(m\\angle 3\\).',
    ],
    // A unit after a formula, and a bracket of the sentence around it.
    ['طوله 11\\frac{1}{2} in، فما محيطه؟', 'طوله \\(11\\frac{1}{2}\\) in، فما محيطه؟'],
    ['ما قياس الزاوية (قياسها x^2)؟', 'ما قياس الزاوية (قياسها \\(x^2\\))؟'],
    // Arabic inside a formula, and a formula over several lines.
    ['مساحته 5\\text{ سم}^2. ما ضلعه؟', 'مساحته \\(5\\text{ سم}^2\\). ما ضلعه؟'],
    [
      'ما قيمة f(2)؟\nf(x) = \\begin{cases} 2x, & x > 0 \\\\ 0, & x \\leq 0 \\end{cases}',
      'ما قيمة f(2)؟\n\\(f(x) = \\begin{cases} 2x, & x > 0 \\\\ 0, & x \\leq 0 \\end{cases}\\)',
    ],
    // What the page already sets apart stays as it is.
    ['ما قيمة \\(x^2\\) و y^2؟', 'ما قيمة \\(x^2\\) و \\(y^2\\)؟'],
    ['ثمنه $5. كم ثمن اثنين؟', 'ثمنه $5. كم ثمن اثنين؟'],
  ])('%s', (printed, expected) => {
    const shown = shownQuestion(printed);
    expect(shown).toBe(expected);
    expect(plainOf(shown!)).not.toMatch(CODE);
  });

  it.each([
    ['nothing', '  '],
    ['a piece of a label', ') x \\leq -3'],
    ['a formula that cannot be drawn', 'أوجد \\frac{1}{.'],
    ['an unknown command', 'أوجد \\notacommand{2}.'],
    ['words of the parser about a picture', 'أوجد x.\nThe diagram shows two horizontal lines.'],
  ])('is none when it prints %s', (_name, printed) => {
    expect(shownQuestion(printed)).toBeNull();
  });
});

describe('a formula the page has to read whole', () => {
  it.each([
    ['أوجد قيمة س^{2} + 5 عند س = 3', 'أوجد قيمة \\(س^{2} + 5\\) عند س = 3'],
    ['أوجد ٣\\frac{١}{٢} + ٤', 'أوجد \\(٣\\frac{١}{٢} + ٤\\)'],
    ['أوجد ٢^٣ + ٤', 'أوجد \\(٢^٣ + ٤\\)'],
    ['ما قيمة x^2 و y^2؟', 'ما قيمة \\(x^2\\) و \\(y^2\\)؟'],
    ['ميله = \\frac{1}{2}. ما معادلته؟', 'ميله \\(= \\frac{1}{2}\\). ما معادلته؟'],
    // The page does not read «$…$» in Arabic digits, which the lesson can take later.
    ['أوجد قيمة $x^2$ عند x=2', 'أوجد قيمة \\(x^2\\) عند x=2'],
    ['ثمن القلم $5 وثمن الدفتر $7. كم ثمنهما؟', 'ثمن القلم $5 وثمن الدفتر $7. كم ثمنهما؟'],
    ['أكمل: 5 + ___ = 8', 'أكمل: 5 + ___ = 8'],
    ['أوجد ٢^٣ = ؟', 'أوجد \\(٢^٣ =\\) ؟'],
    ['أوجد 2^3 = ___', 'أوجد \\(2^3 =\\) ___'],
    // A function of an Arabic letter, and brackets whose other half is outside the formula.
    ['أوجد قيمة f(س) = س^{2} + ١ عند س = 3', 'أوجد قيمة \\(f(س) = س^{2} + ١\\) عند س = 3'],
    ['إذا كان د(س) = س^{2}، فما قيمة د(٣)؟', 'إذا كان \\(د(س) = س^{2}\\)، فما قيمة د(٣)؟'],
    ['مثال (أ) x^{2} + 1. ما قيمته؟', 'مثال (أ) \\(x^{2} + 1\\). ما قيمته؟'],
    ['مساحته x^{2} (بالأمتار). ما ضلعه؟', 'مساحته \\(x^{2}\\) (بالأمتار). ما ضلعه؟'],
    ['ما طول الفترة [2, 3^{2})؟', 'ما طول الفترة \\([2, 3^{2})\\)؟'],
    ['أوجد (3 \\times 2)^2', 'أوجد \\((3 \\times 2)^2\\)'],
    ['أوجد:\n1) x^2\n2) y^2', 'أوجد:\n\\(1) x^2\\)\n\\(2) y^2\\)'],
  ])('«%s»', (printed, expected) => {
    expect(shownQuestion(printed)).toBe(expected);
    for (const text of [expected, normalizeDigits(expected, 'arabic-indic')])
      expect(plainOf(text)).not.toMatch(CODE);
  });

  it.each([
    ['أوجد قيمة $x^٢$ عند x=2'],
    ['أوجد النسبة \\%20 من 50'],
    ['أوجد قيمة العدد^{2} + 5'],
    ['أوجد قيمة $٢ + ٣$'],
    ['أوجد x^2 + العدد'],
    ['أوجد \\(x^2\\) + ٤'],
    ['ما عناصر A = {1, 2} و x^2؟'],
    ['أوجد قيمة f(س، ص) = س^{2} عند س = 3'],
    ['أوجد قيمة د(س + ١) = س^{2} عند س = 3'],
    ['أوجد قيمة f(العدد) = x^{2}'],
  ])('is none for «%s»', (printed) => {
    expect(shownQuestion(printed)).toBeNull();
  });
});

describe('a live question beside the approved one', () => {
  const EQUATION = 'أوجد قيمة x إذا كان 2x = 8.';
  it.each([
    ['the same', EQUATION, EQUATION],
    ['Arabic digits and other spaces', 'أوجد  قيمة x إذا كان\n٢x = ٨.', EQUATION],
    ['math delimiters', 'أوجد قيمة x إذا كان \\(2x = 8\\).', EQUATION],
    ['marks and tatweel', 'أَوجِد قيمـة x إذا كان\u200f 2x = 8.', EQUATION],
    ['a formula set apart', 'أوجد \\(\\frac{1}{2} + 3\\).', 'أوجد \\frac{1}{2} + 3.'],
    ['a decimal', 'أوجد ٢٫٥ + 1.', 'أوجد 2.5 + 1.'],
  ])('is shown with %s', (_name, live, printed) => {
    expect(isShownQuestion(live, printed)).toBe(true);
  });

  it.each([
    ['a minus on a line of its own', 'أوجد قيمة x إذا كان\n\\(- 2x = 8\\).', EQUATION],
    ['another operator', 'أوجد 2 × 2.', 'أوجد 2 + 2.'],
    ['another verb', 'احسب ميل المستقيم.', 'أوجد ميل المستقيم.'],
    ['two numbers joined', 'رتب 12 ثم 3.', 'رتب 1 2 ثم 3.'],
    ['the currency lost', 'ثمنه 5. كم ثمن اثنين؟', 'ثمنه $5. كم ثمن اثنين؟'],
    ['no display text', 'أوجد \\%20.', 'أوجد \\%20.'],
  ])('is changed by %s', (_name, live, printed) => {
    expect(isShownQuestion(live, printed)).toBe(false);
  });
});

describe('a written quiz', () => {
  const PRINTED = 'أوجد قيمة \\frac{1}{2} + \\frac{1}{4}.';
  const SHOWN = 'أوجد قيمة \\(\\frac{1}{2} + \\frac{1}{4}\\).';
  const item = (tag: string, question: string | null, answer: object): CheckQuizReference =>
    ({
      tag,
      item: {
        contentUnitId: 'u',
        label: '1',
        element: 'exercise',
        number: 1,
        letter: null,
        answer,
      },
      question,
    }) as never;
  const ITEM = item('ITEM_1', PRINTED, { type: 'text', value: '3/4' });
  const FACT = {
    ...item('FACT_1', null, { type: 'text', value: '180 درجة' }),
    fact: { unitId: 'u', kind: 'number', text: '180 درجة' },
  };
  const written = (reference: string | undefined, question = 'نصف وربع، كم يصيران؟') =>
    ({
      id: 'q',
      type: 'single',
      question,
      options: ['3/4', '1/2', '2/6', '1'].map((label, at) => ({ label, value: 'ABCD'[at]! })),
      answer: ['A'],
      analysis: 'نوحد المقامين.',
      ...(reference ? { reference } : {}),
    }) as unknown as QuizQuestion;
  const says = (verdict: ReturnType<QuestionIdentity>) => () => verdict;

  // The reader of wordings calls most new ones `other`, so its word alone never decides here.
  it.each(['bound', 'unproven', 'other'] as const)(
    'takes the book’s words when its own are read as %s',
    (read) => {
      const [question] = withBookQuestions([written(' item_1 ')], [ITEM], says(read));
      expect(question).toEqual({ ...written(' item_1 '), question: SHOWN });
    },
  );

  it.each([
    ['prints a value the book does not', written('ITEM_1', 'ما ناتج 1/2 + 1/8؟'), [ITEM], 'other'],
    ['names no item', written(undefined), [ITEM], 'bound'],
    ['names an unknown item', written('ITEM_7'), [ITEM], 'bound'],
    ['is on a printed fact', written('FACT_1'), [FACT], 'unproven'],
    [
      'is on an item that cannot be shown',
      written('ITEM_1'),
      [{ ...ITEM, question: 'أوجد \\frac{1}{.' }],
      'bound',
    ],
  ] as const)('keeps its own words when it %s', (_name, question, references, read) => {
    expect(withBookQuestions([question], references, says(read))).toEqual([question]);
  });

  it.each([
    ['أجرته 1500 ريال', 'أجرته 1,500 ريال', true],
    ['أجرته 1,500 ريال', 'أجرته ١٥٠٠ ريال', true],
    ['طوله 11\\frac{1}{2}', 'طوله 11½', true],
    ['قيمة 5^2', 'قيمة 5²', true],
    ['قيمة 5^2', 'قيمة 52', false],
    ['طوله 2.5', 'طوله ٢٫٥', true],
    ['طوله 2.5', 'طوله 25', false],
  ])('reads the values of «%s» beside «%s»', (printed, stem, isSame) => {
    const reference = { ...ITEM, question: `أوجد: ${printed}` };
    const [question] = withBookQuestions([written('ITEM_1', stem)], [reference], says('other'));
    expect(question!.question !== stem).toBe(isSame);
  });

  describe('beside the real reader of wordings', () => {
    const lesson = mathLesson();
    const records = lesson.projection.pools.objectives[0]!.records;
    const itemOf = (label: string) =>
      records.find(({ identity }) => identity.kind === 'item' && identity.label === label)!;
    const references = boundQuizReferences(
      sealed({
        outlineId: 'o1',
        objectiveRef: 'lo-1',
        assessmentPosition: 2,
        items: [itemOf('7'), itemOf('8')],
        points: ['السابع', 'الثامن'],
      }),
      lesson.evidence,
    );
    const identityOf: QuestionIdentity = (stem, reference, question) =>
      askedReference(stem, reference, lesson.evidence, question);
    const slope = (question: string): QuizQuestion => ({
      ...written('ITEM_1', question),
      options: ['3', '4', '5', '6'].map((label, at) => ({ label, value: 'ABCD'[at]! })),
    });
    const read = (question: string) => {
      const questions = withBookQuestions([slope(question)], references, identityOf);
      return verifyCheckQuizKeys(questions, references, { identityOf }).verified;
    };

    // None of them is a wording the reader knows, and today's rule lost every one.
    it.each([
      'خط يعبر (31, 33) ثم (32, 36). كم تبلغ درجة انحداره يا ترى؟',
      'طريق يصعد من (31, 33) إلى (32, 36)، ما مقدار انحداره؟',
      'لدينا النقطتان A(31, 33) و B(32, 36). احسب ميل AB.',
      'كم يتغير y لكل وحدة في x على المستقيم المار بـ (31, 33) و (32, 36)؟',
      'رسمت هند مستقيمًا يمر بالنقطتين (٣١، ٣٣)، (٣٢، ٣٦). ما ميله؟',
      'How steep is the line through (31, 33) and (32, 36)?',
      // A real model opened some of its questions with the number the book gives them.
      '(7) خط يعبر (31, 33) ثم (32, 36). ما انحداره؟',
    ])('delivers the book’s question for «%s»', (stem) => {
      expect(identityOf(stem, references[0]!, slope(stem))).not.toBe('bound');
      expect(read(stem).map(({ question }) => question)).toEqual([references[0]!.question]);
    });

    it.each([
      ['another item of the quiz', 'ما ميل المستقيم المار بالنقطتين (41, 43)، (42, 46)؟'],
      ['another item of the page', 'ما ميل المستقيم المار بالنقطتين (21, 23)، (22, 26)؟'],
      ['a value of its own', 'مستقيم يمر بالنقطتين (31, 33)، (32, 36) وميله 7. ما مقطعه؟'],
    ])('refuses one written for %s', (_name, stem) => {
      expect(read(stem)).toEqual([]);
    });
  });

  it('tells the writer only where a book question is among the references', () => {
    // The approved wording, whole.
    expect(bookQuestionDirective([ITEM, FACT])).toBe(
      'For each ITEM entry with a Book question, copy the complete Book question into "question". The learner will see that exact text. Use its givens, units and requested result for every option and for the explanation. Explain why the keyed option answers that question. Leave FACT entries under the printed-fact rules above.',
    );
    expect(bookQuestionDirective([FACT])).toBeNull();
    // A conceptual quiz has no reference, and an item without its text has no Book question.
    expect(bookQuestionDirective([])).toBeNull();
    expect(bookQuestionDirective([item('ITEM_1', null, { type: 'number', value: 4 })])).toBeNull();
  });

  // No other route carries it: neither the shared directive nor the one of an unkeyed check.
  it('leaves the directives every other quiz reads without it', () => {
    for (const shared of [referenceDirective([ITEM, FACT]), unkeyedCheckDirective])
      expect(shared).not.toContain('For each ITEM entry with a Book question');
  });

  const asks = (printed: string, stem: string, read: ReturnType<QuestionIdentity>) => {
    const reference = { ...ITEM, question: printed };
    const [question] = withBookQuestions([written('ITEM_1', stem)], [reference], says(read));
    return question!.question;
  };
  const MEAN = 'أوجد متوسط القيم 2، 4، 6.';

  it('R3-core keeps a question that contradicts the book’s, and replaces a paraphrase', () => {
    // The reader of wordings has called the first one `bound`: the contradiction is read first.
    const equation = 'أوجد قيمة x إذا كان 2x = 8.';
    const negative = 'أوجد قيمة x إذا كان:\n\\(- 2x = 8\\)';
    expect(asks(equation, negative, 'bound')).toBe(negative);
    const repeated = 'ما متوسط القيم 2، 4، 4، 6؟';
    expect(asks(MEAN, repeated, 'other')).toBe(repeated);
    const median = 'ما وسيط القيم 2، 4، 6؟';
    expect(asks(MEAN, median, 'other')).toBe(median);
    expect(asks(MEAN, 'ما المتوسط الحسابي للأعداد 2، 4، 6؟', 'other')).toBe(MEAN);
  });

  it.each([
    [MEAN, 'ما مدى القيم 2، 4، 6؟'],
    ['أوجد قيمة 2 + 2.', 'ما قيمة 2 × 2؟'],
    ['أوجد قيمة 2 + 2.', 'ما قيمة 2²؟'],
    ['أوجد قيمة 4 + 3.', 'ما قيمة - 4 + 3؟'],
    ['أوجد قيمة -\\frac{3}{2} + 1.', 'ما قيمة \\frac{3}{2} + 1؟'],
  ])('keeps the model’s question for «%s»: «%s»', (printed, stem) => {
    expect(asks(printed, stem, 'other')).toBe(stem);
  });

  it.each([
    ['أوجد قيمة 5 - 3.', 'ما ناتج طرح 3 من 5؟'],
    ['مستقيم ميله -3 ومقطعه 5. ما معادلته؟', 'اكتب معادلة مستقيم ميله −3 ومقطعه 5.'],
    ['مستقيم ميله -3 ومقطعه 5. ما معادلته؟', 'اكتب معادلة مستقيم ميله سالب 3 ومقطعه 5.'],
  ])('replaces a sound rewording of «%s»: «%s»', (printed, stem) => {
    expect(asks(printed, stem, 'other')).toBe(printed);
  });

  it('still states a true or false statement whose formulas are set apart', () => {
    const statement = item('ITEM_1', 'صح أم خطأ: \\frac{1}{2} أكبر من \\frac{1}{4}.', {
      type: 'bool',
      value: true,
    });
    const question = {
      ...written('ITEM_1'),
      options: [
        { label: 'صح', value: 'A' },
        { label: 'خطأ', value: 'B' },
      ],
    } as QuizQuestion;
    const identityOf = says('bound');
    const questions = withBookQuestions([question], [statement], identityOf);
    expect(questions[0]!.question).toContain('\\(\\frac{1}{2}\\)');
    expect(verifyCheckQuizKeys(questions, [statement], { identityOf }).verified).toHaveLength(1);
  });
});

// The five textbook lessons, where their saved copy is present (see the identity evaluation).
const CORPUS = resolve(
  process.cwd(),
  process.env.MATH_IDENTITY_CORPUS ??
    'docs/frds/whiteboard-math-lesson-planner-v3/evidence/identity-corpus.json',
);
describe.skipIf(!existsSync(CORPUS))('the printed questions of five lessons', () => {
  const corpus = JSON.parse(existsSync(CORPUS) ? readFileSync(CORPUS, 'utf8') : '{}') as {
    lessons: Record<
      string,
      {
        units: { id: string; text: string; element: string | null }[];
        records: AssessmentEvidence['guideItems'];
      }
    >;
  };
  const read = Object.entries(corpus.lessons ?? {}).flatMap(([lesson, { units, records }]) =>
    records.flatMap(({ contentUnitId, label, answer }) => {
      const unit = units.find(({ id }) => id === String(contentUnitId))!;
      const siblings = records.filter((record) => record.contentUnitId === contentUnitId);
      const item = {
        contentUnitId: String(contentUnitId),
        label,
        element: unit.element ?? 'exercise',
        ...parseGuideLabel(label),
        ...(siblings.length === 1 ? { number: null } : {}),
        display: label,
        answer: answer ?? { type: 'text', value: '—' },
      } as never;
      const printed = printedItemOf(unit.text, item, siblings);
      // What a quiz may be offered: a check or an exercise that needs no picture.
      const isTask = ['try_it', 'exercise', null].includes(unit.element);
      if (!printed || !isTask || needsFigure(printed.text)) return [];
      const evidence: AssessmentEvidence = {
        guide: null,
        guideItems: records,
        unitTexts: new Map(units.map(({ id, text }) => [id, text])),
        factUnits: [],
      };
      const reference = { item, question: printed.text };
      const shown = bookQuestionOf(reference, evidence);
      const asks = (stem: string) => askedReference(stem, reference, evidence);
      return [{ id: `${lesson}/${unit.id}/${label}`, printed: printed.text, shown, asks }];
    }),
  );
  const asked = read.filter(({ shown }) => shown !== null);

  it('are questions by themselves, but for those that print values and no request', () => {
    expect(asked).toHaveLength(59);
    expect(read.filter(({ shown }) => shown === null).map(({ id }) => id)).toEqual([
      '195/5489/1A',
      '195/5489/1B',
      '195/5489/1C',
      '195/5493/2A',
      '195/5493/2B',
      '195/5493/2C',
    ]);
  });

  // What options cannot assess is withheld from the quiz (`math-planner-eligibility.ts`).
  it('are offered whole, unless they also ask for a drawing, a proof or a reason', () => {
    const refused = asked.flatMap(({ id, printed }) => {
      const problem = printedQuestionProblem(printed);
      return problem ? [{ id, printed: bareText(printed), problem }] : [];
    });
    for (const { id, printed, problem } of refused) {
      expect(problem, id).toBe('not_a_choice_task');
      expect(printed, id).toMatch(/بياني|برهان|برر|فسر|وضح|ارسم|أثبت|أنشئ|تبرير/u);
    }
    const refusedIds = refused.map(({ id }) => id);
    for (const id of ['214/6828/1', '214/6857/42d', '212/6358/4']) expect(refusedIds).toContain(id);
    for (const label of [
      '6837/4',
      '6842/5',
      '6846/6',
      '6856/37',
      '6856/40',
      '6857/41a',
      '6857/42c',
    ])
      expect(refusedIds).not.toContain(`214/${label}`);
  });

  // The digits of a quiz follow the lesson after its check, inside a formula too.
  it('are the same questions, and drawn, in Arabic digits', () => {
    for (const { shown, asks } of asked) {
      const arabic = normalizeDigits(shown!, 'arabic-indic');
      expect(asks(arabic)).toBe('bound');
      expect(plainOf(arabic)).not.toMatch(CODE);
    }
  });

  it('keep every word of the book, and show no code', () => {
    const withoutMarks = (text: string) => text.replace(/\\[()]/gu, '');
    for (const { shown, printed } of asked) {
      expect(withoutMarks(shown!)).toBe(withoutMarks(printed.trim()));
      expect(plainOf(shown!)).not.toMatch(CODE);
      // A fault found in the words themselves would ask for a repair that nobody can make.
      expect(localQuizIssues({ question: shown!, analysis: '', type: 'single' })).toEqual([]);
    }
  });
});
