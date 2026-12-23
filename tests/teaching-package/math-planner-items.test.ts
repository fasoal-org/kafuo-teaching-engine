// Planner V3 (22 Dec 2026): one printed book item, cut with nothing of a sibling in it, or
// not at all. The passages are invented on the shapes a parsed page really has.
import { describe, expect, it } from 'vitest';
import { parseGuideLabel } from '@/lib/server/teaching-package/guide-answers';
import { itemEvidence } from '@/lib/server/teaching-package/math-planner-evidence';
import { figureNamesItem, needsFigure } from '@/lib/server/teaching-package/math-planner-figures';
import {
  checkHeadingsOf,
  exampleReferenceOf,
  marginReferencesOf,
  printedItemOf,
  printedLessonNumber,
  printedQuestionOf,
  printsExamplePage,
  taskSpanOf,
  type GuideSibling,
  type ItemRef,
} from '@/lib/server/teaching-package/math-planner-items';

const ref = (label: string, element: ItemRef['element'] = 'exercise', number?: null): ItemRef => {
  const parsed = parseGuideLabel(label);
  return { element, label, letter: parsed.letter, number: number === null ? null : parsed.number };
};
const approved = (...labels: string[]): GuideSibling[] =>
  labels.map((label) => ({ label, status: 'approved', answer: { type: 'text', value: 'x' } }));
const cut = (text: string, label: string, siblings: GuideSibling[] = []) =>
  printedItemOf(text, ref(label), siblings);

const TRIP = [
  'المثال 1 12) رحلة: يسير سائق بسرعة ثابتة قدرها 71 كيلومترًا في الساعة.',
  'a) اكتب معادلة تمثل المسافة y بعد x ساعة.',
  'b) مثّل المعادلة بيانيًا.',
  'c) كم المسافة بعد 5 ساعات؟',
].join('\n');

describe('a part of an exercise question', () => {
  it('is the shared setup and its own words', () => {
    const part = cut(TRIP, '12a', approved('12c'))!;
    expect(part.own).toBe('اكتب معادلة تمثل المسافة y بعد x ساعة.');
    expect(part.text).toContain('71 كيلومترًا');
    expect(part.text).not.toMatch(/مثّل|5 ساعات/u);
  });

  it('is cut the same when the guide keeps no question number for the unit', () => {
    const numberless = printedItemOf(TRIP, ref('12c', 'exercise', null), approved('12a'));
    expect(numberless).toEqual(cut(TRIP, '12c', approved('12a')));
    expect(numberless!.own).toBe('كم المسافة بعد 5 ساعات؟');
  });

  it('is nothing by itself when it asks about what another part made', () => {
    expect(cut(TRIP, '12b', approved('12a', '12c'))).toBeNull();
    const named = TRIP.replace('كم المسافة', 'استعمل نتيجة الفرع a: كم المسافة');
    expect(cut(named, '12c')).toBeNull();
  });

  it.each(['doubtful', 'changed'] as const)('is held by a %s part of its question', (status) => {
    expect(cut(TRIP, '12a', [{ label: '12c', status }])).toBeNull();
    // Of another question it holds nothing.
    expect(cut(`${TRIP}\n13) أوجد 5 + 9.`, '12a', [{ label: '13', status }])).not.toBeNull();
  });

  it('is held by a settled part a person left without an answer', () => {
    expect(cut(TRIP, '12a', [{ label: '12c', status: 'settled' }])).toBeNull();
  });

  it('has no boundary when a letter is missing, out of order or not printed', () => {
    expect(cut(TRIP.replace('b) ', ''), '12a')).toBeNull();
    expect(cut(TRIP.replace('b) ', 'd) '), '12a')).toBeNull();
    expect(cut(TRIP, '12a', approved('12e'))).toBeNull();
  });

  it('may share its line with the next parts', () => {
    const inline =
      '(39) هندسة: دائرة محيطها 71.\n(a) أوجد نصف قطرها. (b) أوجد 9 + 4. (c) أوجد 5 + 8.';
    expect(cut(inline, '39b')!.own).toBe('أوجد 9 + 4.');
    expect(printedQuestionOf(inline, 39)!.subparts).toEqual(['a', 'b', 'c']);
  });
});

describe('parts that share one printed line', () => {
  const sum = (line: string) => `12) احسب:\n${line}`;
  /** As the guide sends a one-question unit: no question number, and no record of the sibling. */
  const alone = (text: string, label: string) =>
    printedItemOf(text, ref(label, 'exercise', null), []);

  it.each([
    ['Arabic letters', '(أ) 2 + 3 (ب) 4 + 5'],
    ['letters of two cases', '(a) 2 + 3 (B) 4 + 5'],
    ['an Arabic letter after a Latin one', '(a) 2 + 3 (ب) 4 + 5'],
    ['no space after the bracket', '(أ)2 + 3 (ب)4 + 5'],
    ['one bracket after the letter', 'أ) 2 + 3 ب) 4 + 5'],
    ['one bracket before it', '(a 2 + 3 (b 4 + 5'],
    ['full stops', 'a. 2 + 3 b. 4 + 5'],
    ['dashes', 'أ- 2 + 3 ب- 4 + 5'],
  ])('are cut apart without a record of the other: %s', (_name, line) => {
    expect(alone(sum(line), '12a')).toEqual({ text: 'احسب:\n2 + 3', own: '2 + 3' });
    expect(alone(sum(line), '12b')).toEqual({ text: 'احسب:\n4 + 5', own: '4 + 5' });
    expect(printedQuestionOf(sum(line), 12)!.subparts).toEqual(['a', 'b']);
  });

  it('are cut on the question’s own line too, and up to the later Arabic letters', () => {
    expect(alone('12) احسب: (أ) 2 + 3 (ب) 4 + 5', '12a')).toEqual({
      text: 'احسب:\n2 + 3',
      own: '2 + 3',
    });
    const five = '(أ) 1 + 1 (ب) 2 + 2\n(ج) 3 + 3 (د) 4 + 4 (هـ) 5 + 5';
    expect(alone(sum(five), '12d')!.own).toBe('4 + 4');
    expect(alone(sum(five), '12e')!.own).toBe('5 + 5');
  });

  it.each([
    ['a letter is skipped', '(a) 2 + 3 (c) 4 + 5'],
    ['a letter is repeated', '(أ) 2 + 3 (ب) 4 + 5 (أ) 6 + 7'],
    ['a letter is repeated on a line of its own', '(أ) 2 + 3\n(ب) 4 + 5\n(أ) 6 + 7'],
    ['the letters are out of order', '(ب) 4 + 5 (أ) 2 + 3'],
    ['a letter belongs to the other Arabic order', '(أ) 2 + 3 (ت) 4 + 5'],
    ['the first letter is not printed', '2 + 3 (ب) 4 + 5 (ج) 6 + 7'],
    ['the letters are printed after their tasks', '2 + 3 (أ) 4 + 5 (ب)'],
    ['a letter touches the number before it', '(a) 2 + 3(b) 4 + 5'],
    ['the letters stand inside a command', '\\text{(a)} 2 + 3 \\text{(b)} 4 + 5'],
    ['the next letter stands in square brackets', '(أ) 2 + 3 [ب] 4 + 5'],
    ['the next letter stands before a colon', '(أ) 2 + 3 ب: 4 + 5'],
    ['the next letter stands alone', '(أ) 2 + 3 ب 4 + 5'],
  ])('hold the whole question when %s', (_name, line) => {
    for (const label of ['12a', '12b', '12c', '12'])
      expect(alone(sum(line), label), label).toBeNull();
  });

  it.each([
    'والثاني 4 + 5',
    'ثم 4 + 5',
    '• 4 + 5',
    '؛ 4 + 5',
    '\\quad 4 + 5',
    '| 4 + 5',
    '(2) 4 + 5',
    '\n4 + 5',
    '',
  ])('are not cut when only the first has a letter: «(أ) 2 + 3 %s»', (rest) => {
    // Nobody letters a single part: the letter of the next one is lost.
    for (const label of ['12a', '12'])
      expect(alone(sum(`(أ) 2 + 3 ${rest}`), label), label).toBeNull();
  });

  it('leave the mark between two of them out of both', () => {
    for (const between of ['|', '•', '؛', '/'])
      expect(alone(sum(`(أ) 2 + 3 ${between} (ب) 4 + 5`), '12a')!.own, between).toBe('2 + 3');
    // A mark inside a part can hide one more.
    expect(alone(sum('(أ) 2 + 3 (ب) 4 + 5 • 6 + 7'), '12b')).toBeNull();
    expect(alone(sum('(a) |x| = 3 (b) |x| = 5'), '12a')!.own).toBe('|x| = 3');
  });

  it('may open with a bracket of their own', () => {
    const points = 'a) (2, 4)، (5, 13)\nb) (1, 7)، (4, 19)';
    for (const parts of [points, '(a) (2, 4)، (5, 13) (b) (1, 7)، (4, 19)']) {
      const page = `12) أوجد الميل:\n${parts}`;
      expect(alone(page, '12a')!.own, parts).toBe('(2, 4)، (5, 13)');
      expect(alone(page, '12b')!.own, parts).toBe('(1, 7)، (4, 19)');
      expect(printedQuestionOf(page, 12)!.subparts).toEqual(['a', 'b']);
    }
  });

  it('never start inside a word that ends with a mark', () => {
    const page = '12) اجمع كل عددين معًا. فسر إجابتك.\na) 1 + 2\nb) 3 + 4';
    expect(printedQuestionOf(page, 12)!.subparts).toEqual(['a', 'b']);
    expect(alone(page, '12a')!.own).toBe('1 + 2');
  });

  it.each([
    ['a point', '(a) النقطتان (2, 3)(b) النقطتان (4, 5)'],
    ['a degree', '(a) 45^\\circ(b) 60^\\circ'],
    ['a fraction', '(a) \\frac{1}{2}(B) \\frac{3}{4}'],
    ['a word', '(أ) النقطة الأولى(ب) النقطة الثانية'],
    ['a point, with one bracket', '(a النقطتان (2, 3)(b النقطتان (4, 5)'],
  ])('are not cut when the next letter touches %s', (_name, line) => {
    for (const label of ['12a', '12b']) expect(alone(sum(line), label), label).toBeNull();
  });

  it('keep a function of the letter they carry', () => {
    const values = '12) أوجد:\na) f(a) إذا كان a = 3\nb) f(b) إذا كان b = 5';
    expect(alone(values, '12a')!.own).toBe('f(a) إذا كان a = 3');
    expect(alone(values, '12b')!.own).toBe('f(b) إذا كان b = 5');
  });

  it('are not read in a function, an expression or the name of an earlier part', () => {
    const values = '12) أوجد f(a) + f(b) إذا كان f(x) = (a + b)x.';
    expect(alone(values, '12')!.own).toBe('أوجد f(a) + f(b) إذا كان f(x) = (a + b)x.');
    for (const parts of ['الفرع (a) و 7', 'الفرعين (a) و (b)', 'الفرعين أ و ب']) {
      const named = sum(`(a) 2 + 3 (b) 4 + 5 (c) اجمع ناتج ${parts}.`);
      expect(alone(named, '12b')!.own, parts).toBe('4 + 5');
    }
    // It asks about what another part made, so it is nothing by itself.
    expect(alone(sum('(a) 2 + 3 (b) اجمع ناتج الفرع (a) و 7.'), '12b')).toBeNull();
  });

  it('say which part a bare letter in the guide names, or nothing', () => {
    const bare = { element: 'exercise', label: 'أ', number: null, letter: null } as const;
    expect(printedItemOf('احسب:\n(أ) 2 + 3 (ب) 4 + 5', bare, [])).toBeNull();
    expect(printedItemOf('احسب: 2 + 3', bare, [])!.own).toBe('احسب: 2 + 3');
  });
});

describe('a whole exercise question', () => {
  const list = 'أوجد الميل في كل مما يأتي:\n1) (2, 4)، (5, 13)\n2) (1, 7)، (4, 19)';

  it('keeps the instruction it shares, and no other question', () => {
    expect(cut(list, '2', approved('1'))).toEqual({
      text: 'أوجد الميل في كل مما يأتي:\n(1, 7)، (4, 19)',
      own: '(1, 7)، (4, 19)',
    });
  });

  it('is not cut when the guide names a question the unit does not print after it', () => {
    expect(cut(list, '2', approved('3'))).toBeNull();
  });

  it('is not cut when labels are printed after their questions', () => {
    const after = 'أوجد الميل في كل مما يأتي:\n(2, 4)، (5, 13) (1\n(1, 7)، (4, 19) (2';
    expect(cut(after, '1', approved('2'))).toBeNull();
    expect(cut(after, '2', approved('1'))).toBeNull();
  });

  it('is not cut from an instruction that carries another question', () => {
    // The shape of a real page: two label-first givens stand under the shared instruction.
    const mixed =
      'أوجد قياس الزوايا في كل مما يأتي:\nm\\angle 3 = 23^\\circ \\quad (10)\nm\\angle 6 = 21^\\circ \\quad (11)\n(12) المعطيات: الزاوية قائمة.';
    expect(cut(mixed, '12')).toBeNull();
    expect(printedQuestionOf(mixed, 12)).toBeNull();
    expect(printedQuestionOf(list, 2)!.text).toBe('أوجد الميل في كل مما يأتي:\n(1, 7)، (4, 19)');
  });

  it('is not cut when the next number shares its line, read by the engine or not', () => {
    expect(cut('12) أوجد 2 + 3', '12')!.own).toBe('أوجد 2 + 3');
    expect(cut('12) أوجد 2 + 3 13) أوجد 4 + 5', '12')).toBeNull();
    expect(cut('12. أوجد 2 + 3 13. أوجد 4 + 5', '12')).toBeNull();
    // The number that closes a point is no label.
    expect(cut('12) أوجد ميل المستقيم المار بالنقطتين (2, 13)، (5, 13).', '12')).not.toBeNull();
    expect(cut(`${list}\n4) (2, 1)، (3, 2)`, '4')!.own).toBe('(2, 1)، (3, 2)');
  });

  it.each([
    '6) ',
    '(6) ',
    '(6 ',
    '6 ) ',
    '٦) ',
    '6. ',
    '6- ',
    '6 ',
    '[6] ',
    'س6: ',
    '⑥ ',
    'سؤال 6 ',
  ])('is not cut when the next question shares its line as «%s»', (label) => {
    // Refused, or cut where the next one starts: never with a word of it.
    for (const line of [`5) 2 + 3 ${label}4 + 5 7) 8 + 9`, `5) 2 + 3 ${label}4 + 5`])
      expect([undefined, '2 + 3'], line).toContain(cut(line, '5')?.own);
  });

  it('keeps the numbers of its own data, whatever follows them', () => {
    for (const words of [
      '8 + 6 - 4',
      'أوجد 3 × 6',
      'أوجد ميل المستقيم المار بالنقطتين (2, 6)، (7, 9).',
      'احسب (6 + 7) × 8',
      'رتب الأعداد 9، 6، 7.',
      'قطع سائق 30 كيلومترًا في 6 ساعات. أوجد سرعته.',
    ])
      expect(cut(`5) ${words}`, '5')!.own, words).toBe(words);
    // «6. أوجد» as a label would leave the question asking nothing at all.
    const sides = 'مستطيل طوله 9 وعرضه 6. أوجد مساحته.';
    expect(cut(`5) ${sides}`, '5')!.own).toBe(sides);
    expect(cut('5) أوجد مساحة مستطيل طوله 9 وعرضه 6. أوجد 4 + 5', '5')).toBeNull();
    expect(cut(`أوجد المساحة في كل مما يأتي:\n5) ${sides}`, '5')).toBeNull();
    // The dash of a label is no minus sign.
    expect(cut('5 – 2 + 3\n6 – 4 + 5', '5')!.own).toBe('2 + 3');
  });

  it('is not cut when its last line goes on elsewhere on the page', () => {
    const columns = 'أوجد القياس في كل مما يأتي:\n1) الأولى تساوي 28،\n2) الثانية تساوي 31.';
    expect(cut(columns, '1')).toBeNull();
    expect(cut(columns, '2')!.own).toBe('الثانية تساوي 31.');
    expect(cut(columns.replace('28،', '28.'), '1')!.own).toBe('الأولى تساوي 28.');
    // The rest of another column, printed under this question.
    expect(cut(`${columns}\n، والثالثة تساوي 105.`, '2')).toBeNull();
  });

  it('ends at the next example reference, however that is printed', () => {
    const page = (header: string) =>
      `المثال 1\nأوجد الميل في كل مما يأتي:\n1) (2, 4)، (5, 13)\n${header}\nاكتب معادلة المستقيم الذي ميله 7 ومقطعه 9\n2) الميل 5 والمقطع 4`;
    for (const header of ['المثال 2', 'المثال 2.', 'المثال 2 -', 'المثال ٢:', 'المثال الثاني']) {
      expect(cut(page(header), '1'), header).toEqual({
        text: 'أوجد الميل في كل مما يأتي:\n(2, 4)، (5, 13)',
        own: '(2, 4)، (5, 13)',
      });
      // The instruction of the example before it is not the one this question shares.
      expect(cut(page(header), '2')?.text ?? '', header).not.toContain('أوجد الميل');
    }
  });

  it('takes no instruction from under another example', () => {
    const page = 'المثال 1\nأوجد الميل في كل مما يأتي:\n1) (2, 4)، (5, 13)\nالمثال 2\n';
    // Data alone: whose instruction it is, is not printed.
    expect(cut(`${page}2) (1, 7)، (4, 19)`, '2')).toBeNull();
    // Its own words ask, so it needs none.
    expect(cut(`${page}2) اكتب معادلة المستقيم الأفقي.`, '2')).toEqual({
      text: 'اكتب معادلة المستقيم الأفقي.',
      own: 'اكتب معادلة المستقيم الأفقي.',
    });
    // An instruction printed above the first reference is the one its questions share.
    expect(cut(`أوجد الميل في كل مما يأتي:\nالمثال 1\n1) (2, 4)، (5, 13)`, '1')!.text).toBe(
      'أوجد الميل في كل مما يأتي:\n(2, 4)، (5, 13)',
    );
  });

  it('is read after a reference that ends with a mark on its own line', () => {
    const page = 'المثال 2: 7) أوجد 3 + 4.\nالمثال 3 - 8) أوجد 5 + 6.';
    expect(cut(page, '7')!.own).toBe('أوجد 3 + 4.');
    expect(cut(page, '8')!.own).toBe('أوجد 5 + 6.');
  });

  it.each([
    'أوجد ميل المستقيم الموازي للمستقيم في السؤال 5.',
    'إذا أضيف 3 إلى ناتج السؤال السابق، فما الناتج؟',
    'قارن 5 + 9 بإجابة التمرين (5).',
    'استعمل إجابتي السؤالين 4 و 5 لتجد 5 + 9.',
    'استعمله لكتابة معادلة المستقيم.',
    'ثم مثّلها بيانيًا.',
    'اضرب الناتج في 2.',
    'أوجد ميله.',
    'اكتب هذه المعادلة بصيغة الميل والمقطع.',
    'مثّل المعادلة التي كتبتها.',
    'قارن 5 + 9 بناتج السؤال الخامس.',
    'أوجد ميل المستقيم العمودي على مستقيم التمرين الذي قبله، ومقطعه 9.',
    'استعمل المسألة الخامسة لتجد 5 + 9.',
    'Use the previous problem to find 5 + 9.',
    'كرر ما سبق للنقطتين (4, 9)، (5, 12).',
    'كرّر الخطوات للنقطتين (4, 9)، (5, 12).',
    'أعد الحل للنقطتين (4, 9)، (5, 12).',
    'افعل الشيء نفسه للعددين 4 و 9.',
    'بالطريقة نفسها أوجد y عندما x = 3.',
    'أوجد أيضًا قيمة y عندما x = 3.',
    'كذلك للعددين 4 و 9.',
    'كررها للعددين 4 و 9.',
    'أعد إيجاد الميل إذا كانت النقطة الثانية (4, 9).',
    'استعمل إجابات 1-5 لتجد y عندما x = 3.',
    'أوجد y إذا كان الميل كما في 5 باستعمال الرسم.',
    'مما سبق، أوجد y عندما x = 3.',
    'أوجد ميل المستقيم نفسه إذا كان مقطعه 3.',
    'أوجد ميل العمودي عليه إذا كان ميله 3.',
    'المستقيم الأول يمر بالنقطة (1, 2). هل يوازي الثاني؟',
    'إذا زاد العدد بمقدار 3، فما الناتج الجديد؟',
    'Repeat for the points (4, 9), (5, 12).',
    'إذا كان المستقيم في 5 يمر بالنقطة (a, 26)، فأوجد a.',
    'ما العلاقة بين الميلين في 5 و 6؟',
    'قارن العدد 14 بإجابة 5.',
    'استعمل ما وجدته في (5) لتجد y عندما x = 3.',
    'أوجد المقطع إذا كان الميل يساوي ميل المستقيم 5.',
    'أوجد مجموع 14 وناتج 5.',
    'use your answer to 5 to find y when x = 3.',
    'compare the slopes in 5 and 6 with 14.',
  ])('is nothing by itself when it asks about its neighbour: «%s»', (words) => {
    expect(cut(`5) أوجد 5 + 9.\n6) ${words}`, '6')).toBeNull();
    expect(printedItemOf(`تحقق من فهمك\n6) ${words}`, ref('6', 'try_it'), [])).toBeNull();
  });

  it.each([
    'أوجد ناتج 5 + 9، ثم اضرب الناتج في 2.',
    'أوجد معادلة المستقيم، ثم استعملها لإيجاد y عندما x = 3.',
    'مستطيل طوله 7 وعرضه 5. أوجد مساحته.',
    'إذا ضرب عدد في 3 وأضيف إليه 5، فما الناتج؟',
    'ما الناتج إذا جمعت 5 و 9؟',
    'أوجد الحد السابق للحد 14 في المتتابعة 5، 9، 14.',
    'أوجد قيمة 5 + 9.',
    'اكتب هذه العبارة بالرموز: مجموع عدد و 5.',
    'أوجد 5 + 9، ثم فسر إجابتك عن هذا السؤال.',
    'مع خالد 5 كتب ومع سعد 9. ارسم شكلًا يوضح المسألة ثم حلها.',
    'أجب عن السؤال الآتي: كم ناتج 5 + 9؟',
    'قطع سائق 30 كيلومترًا في 5 دقائق. أوجد سرعته.',
    'أوجد عددًا كسريًا بين 5 و 6.',
    'أوجد المسافة بين النقطتين 5 و 6 على خط الأعداد.',
    'أوجد مجموع العددين 5 و 6.',
    'اضرب 3 في 5.',
    'ما ناتج 8 في 5؟',
    'إذا ضرب عدد في 5 كان الناتج 30، فما العدد؟',
    'أوجد ناتج 5 + 6.',
    'عدد لا يقل عن 5 ولا يزيد على 6. ما هو؟',
    'رمى خالد قطعة نقد وكرر التجربة 10 مرات، فظهرت الكتابة 5 مرات. أوجد النسبة.',
    'أعد كتابة المعادلة y + 3x = 5 بصيغة الميل والمقطع.',
    'أكمل النمط: 2، 4، 6',
    'سعر قميص 50 ريالًا، ثم زاد 10 ريالات. ما السعر الجديد؟',
    'عددان مجموعهما 9، الأول 4. أوجد الثاني.',
    'هل للمستقيمين y = 2x و y = 2x + 1 الميل نفسه؟',
    'أوجد ميل المستقيم العمودي على المستقيم y = 3x والمار بالنقطة (2, 5).',
    'المستقيم y = 3x. أوجد ميل العمودي عليه.',
    'أوجد ناتج 5 + 9، ثم تحقق من إجابتك بطريقة أخرى.',
    'كم 3 في 15؟',
    'تبدأ الحصة في 5:30 وتستمر 45 دقيقة. متى تنتهي؟',
    'يقرأ سعد 5 كتب في 3 أشهر. كم كتابًا يقرأ في 6 أشهر؟',
    'كرر سعد رمي مكعب 12 مرة فظهر العدد 3 مرتين. أوجد الاحتمال التجريبي.',
    'أعد سعد 12 فطيرة وأكل منها 5. كم بقي؟',
    'أوجد ناتج 9 - 5 - 1.',
    'أوجد ناتج 5 مضروبًا في 3.',
    'أوجد قياس الزاوية (أ) إذا كان قياس متممتها 30.',
    'أوجد قياس الزاوية (a) إذا كان قياس متممتها 30.',
  ])('stands alone when what it speaks of is its own: «%s»', (words) => {
    expect(cut(`5) أوجد 5 + 9.\n6) ${words}`, '6')!.own).toBe(words);
  });

  it('is nothing by itself when what it shares speaks of what was printed before', () => {
    const under = (instruction: string) => `${instruction}\n6) 5 + 9\n7) 7 + 8`;
    for (const instruction of [
      'استعمل المعادلة السابقة لإيجاد كل مما يأتي:',
      'استعملها لإيجاد كل مما يأتي:',
      'اضرب الناتج في كل مما يأتي:',
      'استعمل التخمين الذي وضعته لإيجاد كل مما يأتي:',
      'استعمل نتيجة السؤال الخامس لإيجاد كل مما يأتي:',
    ])
      expect(cut(under(instruction), '6'), instruction).toBeNull();
    for (const instruction of [
      'أوجد كلا مما يأتي:',
      'أوجد الناتج في كل من الأسئلة الآتية، ثم قرّب الناتج فيما يأتي:',
      'أجب عن الأسئلة مستعملًا الشكل أعلاه فيما يأتي:',
      'ينقص المبلغ كل يوم عن اليوم السابق. أوجد كلا مما يأتي:',
    ])
      expect(cut(under(instruction), '6'), instruction).not.toBeNull();
    // The setup of lettered parts, and of a check.
    const setup = (words: string) =>
      `6) المستقيم ${words} يمر بالنقطة (2, 3).\na) أوجد ميله.\nb) أوجد مقطعه.`;
    expect(cut(setup('في السؤال السابق'), '6a')).toBeNull();
    expect(cut(setup('في السؤال السابق'), '6')).toBeNull();
    expect(cut(setup('الذي ميله 4'), '6a')!.own).toBe('أوجد ميله.');
    const check = (words: string) => `تحقق من فهمك\n${words}\n1A) 5 + 9\n1B) 7 + 8`;
    expect(
      printedItemOf(check('استعمل المعادلة السابقة لتجد:'), ref('1A', 'try_it'), []),
    ).toBeNull();
    expect(printedItemOf(check('استعمل الجمع لتجد:'), ref('1A', 'try_it'), [])!.own).toBe('5 + 9');
    // A setup that only gives is part of each item, the description of a picture is not.
    const given = printedItemOf(
      check('مستقيم ميله 3 ومقطعه 5.\nA blue line crosses the axes.'),
      ref('1A', 'try_it'),
      [],
    );
    expect(given).toEqual({ text: 'مستقيم ميله 3 ومقطعه 5.\n5 + 9', own: '5 + 9' });
  });

  it('is nothing by itself when it only names what the question before it made', () => {
    const made = 'اكتب معادلة المستقيم الذي ميله 7 ومقطعه 9.';
    const pair = (words: string) => `5) ${made}\n6) ${words}`;
    expect(cut(pair('مثّل المعادلة بيانيًا.'), '6')).toBeNull();
    expect(cut(pair('هل المستقيم رأسي؟'), '6')).toBeNull();
    const check = (words: string) => `تحقق من فهمك\n1A) ${made}\n1B) ${words}`;
    expect(printedItemOf(check('مثّل المعادلة بيانيًا.'), ref('1B', 'try_it'), [])).toBeNull();
    // It gives its own data, or names what no question before it did, or comes first.
    for (const own of [
      'مثّل المعادلة y = 3x بيانيًا.',
      'أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).',
    ])
      expect(cut(pair(own), '6')!.own, own).toBe(own);
    expect(cut(pair('عرّف الزاوية القائمة.'), '6')!.own).toBe('عرّف الزاوية القائمة.');
    expect(cut('5) مثّل المعادلة بيانيًا.\n6) أوجد 5 + 9.', '5')).not.toBeNull();
    const second = printedItemOf(check('مثّل المعادلة y = 3x بيانيًا.'), ref('1B', 'try_it'), []);
    expect(second!.own).toBe('مثّل المعادلة y = 3x بيانيًا.');
  });

  it('keeps an inequality that looks like a tag', () => {
    for (const words of ['حل المتباينة 3 <b و 7> b.', 'رتب الأعداد إذا كان 2 <a و a<i و i> 5.'])
      expect(cut(`6) ${words}`, '6')!.own).toBe(words);
    expect(cut('6) أوجد <b>ميل</b> المستقيم <span class="x">y = 3x</span>.', '6')!.own).not.toMatch(
      /[<>]/u,
    );
  });

  it('of several parts may speak of its own parts', () => {
    const whole =
      '6) أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).\na) اكتب معادلته.\nb) اضرب الناتج في 2.';
    expect(cut(whole, '6')).not.toBeNull();
    // Each alone does not stand: what it speaks of was made before it.
    expect(cut(whole, '6b')).toBeNull();
    expect(cut(whole.replace('اضرب الناتج في 2', 'استعمله لتجد y'), '6b')).toBeNull();
  });

  it('takes no sentence that is addressed to another question', () => {
    const page = (scope: string) =>
      `${scope}، استعمل y = 3x + 2.\nأوجد كلا مما يأتي:\n11) 5 + 9\n12) 7 + 8`;
    expect(cut(page('في السؤال 11'), '11')!.text).toContain('y = 3x + 2');
    expect(cut(page('في السؤال 11'), '12')).toEqual({
      text: 'أوجد كلا مما يأتي:\n7 + 8',
      own: '7 + 8',
    });
    expect(cut(page('في السؤالين 11 و 12'), '12')!.text).toContain('y = 3x + 2');
    // With nothing left that asks, the data stands alone.
    expect(cut('في السؤال 11، أوجد الناتج.\n11) 5 + 9\n12) 7 + 8', '12')).toBeNull();
    // What an instruction takes from another question is not printed here.
    expect(cut('استعمل إجابة السؤال 4 لتجد كلا مما يأتي:\n11) 5 + 9\n12) 7 + 8', '12')).toBeNull();
  });

  it('has no boundary among records with neither number nor letter', () => {
    const plain = 'أوجد ميل المستقيم المار بالنقطتين (2, 4)، (5, 13).';
    const nameless = (siblings: GuideSibling[]) =>
      printedItemOf(
        plain,
        { element: 'exercise', label: 'أ1', letter: null, number: null },
        siblings,
      );
    expect(nameless([])!.own).toContain('(2, 4)');
    expect(nameless(approved('أ2'))).toBeNull();
  });
});

describe('an item of a check', () => {
  const check = 'تحقق من فهمك\n1A) أوجد 5 + 9.\n1B) أوجد 7 + 8.';

  it('is its own question', () => {
    expect(printedItemOf(check, ref('1A', 'try_it'), approved('1B'))!.own).toBe('أوجد 5 + 9.');
  });

  it('is refused with every sibling when one label stands after its question', () => {
    const mixed = 'تحقق من فهمك\n1A) أوجد 5 + 9.\nأوجد 7 + 8. (1B';
    for (const label of ['1A', '1B'])
      expect(printedItemOf(mixed, ref(label, 'try_it'), approved('1A', '1B'))).toBeNull();
  });

  it('is refused with its siblings when their letters prove no order', () => {
    const both = (text: string) =>
      ['1A', '1B'].map((label) => printedItemOf(text, ref(label, 'try_it'), [])?.own ?? null);
    expect(both(check)).toEqual(['أوجد 5 + 9.', 'أوجد 7 + 8.']);
    // A second label in the other case, a skipped one, a repeated one, and a reversed pair.
    expect(both(check.replace('1B', '1b'))).toEqual([null, null]);
    expect(both(check.replace('1B', '1C'))).toEqual([null, null]);
    expect(both(check.replace('1B)', '1B:'))).toEqual([null, null]);
    expect(both(`${check}\n1A) أوجد 6 + 6.`)).toEqual([null, null]);
    expect(both('تحقق من فهمك\n1B) أوجد 7 + 8.\n1A) أوجد 5 + 9.')).toEqual([null, null]);
  });

  it('is refused when the next number shares its line', () => {
    const numbered = (rest: string) =>
      printedItemOf(`تحقق من فهمك\n1) أوجد 5 + 9.${rest}`, ref('1', 'try_it'), []);
    expect(numbered('')!.own).toBe('أوجد 5 + 9.');
    expect(numbered(' 2) أوجد 7 + 8.')).toBeNull();
  });

  it('ends where the teaching printed after it starts', () => {
    const taught =
      'تحقق من فهمك\n(2 أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).\nلاحظ أن النظرية الآتية تعمم هذه الفكرة: ميل المستقيم ثابت.';
    const own = printedItemOf(taught, ref('2', 'try_it'), [])!.own;
    expect(own).toBe('أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).');
  });

  it('leaves out a line that only opens what the page prints next, and keeps its own givens', () => {
    const ownOf = (line: string) =>
      printedItemOf(
        `تحقق من فهمك\n4) أوجد ميل المستقيم. برر حلك.\n${line}`,
        ref('4', 'try_it'),
        [],
      )!.own;
    expect(ownOf('يمكن استعمال ما سبق لإثبات النظريات الآتية:')).toBe(
      'أوجد ميل المستقيم. برر حلك.',
    );
    expect(ownOf('حيث يمر المستقيم بالنقطتين (1, 5)، (3, 11).')).toContain('(3, 11)');
  });
});

describe('the title of a check', () => {
  it.each([
    ['alone on its line', 'مثال\nتحقق من فهمك\n1) أوجد 5 + 9.', 1],
    ['with marks and a colon', '✓ تَحقَّق مِن فَهمِك:\n1) أوجد 5 + 9.', 1],
    ['before its question', 'مثال\nتحقق من فهمك 1) أوجد 5 + 9.', 1],
    ['twice', 'تحقق من فهمك\n1) أوجد 5.\nفكرة\nتحقق من فهمك\n2) أوجد 9.', 2],
    ['only as the start of a sentence', 'تحقق من فهمك للفكرة قبل أن تنتقل.', 0],
    ['inside a sentence', 'ثم تحقق من فهمك\n1) أوجد 5 + 9.', 0],
  ])('is read %s', (_name, text, count) => {
    expect(checkHeadingsOf(text)).toHaveLength(count);
  });
});

describe('where a task ends', () => {
  const ends = (text: string) => {
    const span = taskSpanOf(text)!;
    return [text.slice(0, span.end), span.after === undefined ? null : text.slice(span.after)];
  };

  it('keeps the givens and the steps the task prints after its question', () => {
    const proof = '1) اكتب برهانًا.\nالمعطيات: الميلان متساويان.\nالمطلوب: المستقيمان متوازيان.';
    expect(ends(proof)).toEqual([proof, null]);
    const given = '1) أوجد قياس كل زاوية.\nm\\angle 7 = (5x + 12)^\\circ';
    expect(ends(`${given}\nالزاويتان المتتامتان\nمجموعهما 90.`)).toEqual([
      given,
      'الزاويتان المتتامتان\nمجموعهما 90.',
    ]);
  });

  it('never takes the description of a figure for the book’s teaching', () => {
    expect(
      taskSpanOf('1) أوجد ميل المستقيم.\nA blue line crosses the axes.')!.after,
    ).toBeUndefined();
  });

  it('is not exact when the task’s last line is no finished sentence', () => {
    expect(taskSpanOf('1) أوجد ميل المستقيم\nالمستقيم الأفقي ميله صفر.')!.exact).toBe(false);
    expect(taskSpanOf('1) أوجد ميل المستقيم.\nالمستقيم الأفقي ميله صفر.')!.exact).toBe(true);
    expect(taskSpanOf('الميل نسبة.')).toBeNull();
  });
});

describe('margin references', () => {
  it('are read with the article only, alone or before a question', () => {
    expect(
      marginReferencesOf('مثال 2\nالمثال 3 (4) برهان\nالمثالان 1, 2\nالأمثلة 1-3 أوجد'),
    ).toEqual(['المثال 3', 'المثالان 1, 2', 'الأمثلة 1-3']);
    expect(marginReferencesOf('في المثال 3، لاحظ أن الميل ثابت.')).toEqual([]);
    // Only what they name, without the marks around it.
    expect(marginReferencesOf('المثال 2: أوجد\n(المثال ٣)\nالمثال الثاني')).toEqual([
      'المثال 2',
      'المثال ٣',
    ]);
  });

  const NONE = { status: 'none' };
  const UNREADABLE = { status: 'unreadable' };
  const read = (...numbers: number[]) => ({ status: 'read', numbers });
  const under = (header: string, item = ref('7')) =>
    exampleReferenceOf(`${header}\nأوجد الميل في كل مما يأتي:\n7) (2, 4)، (5, 13)`, item);

  it.each([
    ['المثال 2', [2]],
    ['المثال 2:', [2]],
    ['المثال ٢:', [2]],
    ['المثال ۲:', [2]],
    ['المثال 2 -', [2]],
    ['المثال 2 –', [2]],
    ['المثال 2.', [2]],
    ['المثال 2،', [2]],
    ['المثال (2)', [2]],
    ['(المثال 2)', [2]],
    ['(المثال ٢):', [2]],
    ['(مثال 2)', [2]],
    ['مثال 2', [2]],
    ['المِثال 2', [2]],
    ['المثال: 2', [2]],
    ['المثال رقم 2', [2]],
    ['المثال 3b', [3]],
    ['مثال رقم 2', [2]],
    ['مثال: 2', [2]],
    ['مثال - 2', [2]],
    ['للمثال 2', [2]],
    ['بالمثال 2', [2]],
    ['انظر المثال 2', [2]],
    ['راجع المثال 2:', [2]],
    ['كما في المثال 2', [2]],
    ['تمارين على المثال 2', [2]],
    ['(انظر المثال ٢)', [2]],
    ['Example 2', [2]],
    ['EXAMPLE 2:', [2]],
    ['<b>المثال 2</b>', [2]],
    ['<p><strong>Example 2</strong></p>', [2]],
    ['\u200fالمثال\u200f 2', [2]],
    ['**المثال 2**', [2]],
    ['Examples 1-3', [1, 2, 3]],
    ['للأمثلة 1-3', [1, 2, 3]],
    ['تأكد المثال 2', [2]],
    ['المثالان 3, 4', [3, 4]],
    ['المثالان ٣ و ٤:', [3, 4]],
    ['(المثالان 3، 4)', [3, 4]],
    ['الأمثلة 1-3', [1, 2, 3]],
    ['الأمثلة ١ – ٣:', [1, 2, 3]],
    ['الأمثلة ۱ إلى ۳', [1, 2, 3]],
    ['الأمثلة 1، 3-5', [1, 3, 4, 5]],
  ])('are read: «%s»', (header, numbers) => {
    expect(under(header)).toEqual(read(...numbers));
  });

  it.each([
    'المثال',
    'المثال:',
    'المثال ؟',
    'المثال الثاني',
    'المثال السابق',
    'المثال II',
    'المثال 2.5',
    'المثال 2؟',
    'المثال 2x + 3',
    'المثال 0',
    // One, two or several examples, against what the word itself says.
    'المثال 2-1',
    'المثال 1, 2',
    'المثالان 3',
    'المثالان 2-4',
    'الأمثلة 3',
    'الأمثلة 3-1',
    '(المثال ؟)',
    'أمثلة: 2',
    'مثال ثان',
    'مثال',
    'مثال: 5 + 9 = 14',
    'Ex. 2',
    'Ex 2',
    'Examples 2',
    'Example',
    'انظر المثال السابق',
    'انظر المثال 2 قبل أن تبدأ',
    'استعمل طريقة المثال 2 فيما يأتي',
    '<i>مثال ثان</i>',
    'المثا ل 2',
    'ﺍﻟﻤﺜﺎﻝ 2 أعلاه',
    'مثالي 2 و 1',
    'المثاليين 2 و 3',
    'مثالك الثاني',
    'مثالنا 2',
    'النموذج 2',
    'المسألة المحلولة 2',
    'Exemple 2',
    'E.g. 2',
    'Beispiel 2',
    'م. 2',
    'م 2',
    'مثل 2',
    'تدريب على المفهوم 2',
    'انظر الفقرة 2',
    '[2]',
    'المثال 1 ، الدرس 2',
  ])('are never taken for no reference: «%s»', (header) => {
    expect(under(header)).toEqual(UNREADABLE);
  });

  it.each([
    'تأكد',
    'الدرس 3-2',
    'الوحدة 2',
    'صفحة 45',
    '3-2',
    'الأسئلة 7-8',
    '6 8 7 5 2 1 4 3',
    'y = 2',
    'ثمن الكتاب 2 ريال وثمن القلم 5 ريالات.',
    'A graph with 2 lines.',
  ])('are none under a line that is no header of an example: «%s»', (line) => {
    expect(under(line)).toEqual(NONE);
  });

  it('are unreadable under a numbered header nobody knows, on each side of a question', () => {
    const page = '5) أوجد 5 + 9.\nالنموذج 2\nأوجد الميل في كل مما يأتي:\n7) (2, 4)، (5, 13)';
    expect(exampleReferenceOf(page, ref('7'))).toEqual(UNREADABLE);
    // A reference that is read stands, whatever other header is beside it.
    expect(under('المثال 2\nالمفهوم 3')).toEqual(read(2));
    // Data under a question is its own.
    const data = '5) استعمل البيانات:\nعدد الكتب 12\nعدد الأقلام 9\n7) أوجد 5 + 9.';
    expect(exampleReferenceOf(data, ref('7'))).toEqual(NONE);
  });

  it.each([
    'المثال 2 ص 45',
    'المثال 2 ص. 45:',
    'المثال 2 (صفحة 45)',
    'المثال 2، صفحة 45',
    'المثال (2) ص 45',
    '(المثال 2، ص 45)',
    'المثال 2 ص 45-46',
    'Example 2, page 45',
  ])('are read beside the page they are printed on: «%s»', (header) => {
    const page = `${header}\nأوجد الميل في كل مما يأتي:\n7) (2, 4)، (5, 13)`;
    expect(exampleReferenceOf(page, ref('7'))).toEqual(read(2));
    // The page is no word of the question, nor of what it shares.
    expect(cut(page, '7')!.text).toBe('أوجد الميل في كل مما يأتي:\n(2, 4)، (5, 13)');
  });

  it('keep the lesson printed beside them, which this one may not be', () => {
    for (const header of [
      'المثال 2، الدرس 2-3',
      'المثال 2 من الدرس 2-3',
      '(المثال 2، الدرس 2-3)',
    ]) {
      const page = `${header}\nأوجد الميل في كل مما يأتي:\n7) (2, 4)، (5, 13)`;
      expect(exampleReferenceOf(page, ref('7')), header).toEqual({
        ...UNREADABLE,
        ofLesson: { lesson: '2-3', numbers: [2] },
      });
      expect(cut(page, '7')!.text).toBe('أوجد الميل في كل مما يأتي:\n(2, 4)، (5, 13)');
      expect(marginReferencesOf(page)).toEqual([]);
    }
  });

  it('say when one of them stands with its page', () => {
    for (const text of ['المثال 1\nالمثال 2 ص 47', 'المثال 1 (صفحة ٤٥)'])
      expect(printsExamplePage(text), text).toBe(true);
    for (const text of ['المثال 1\nالمثال 2', 'صفحة 45', 'المثال 1، الدرس 2-3'])
      expect(printsExamplePage(text), text).toBe(false);
  });

  it('know the lesson by the number it prints alone', () => {
    expect(printedLessonNumber(['صيغ معادلة المستقيم\nEquations of Line\n٢-٥'])).toBe('2-5');
    expect(printedLessonNumber(['ميل المستقيم', '2 – 5', 'الدرس 2-5'])).toBe('2-5');
    expect(printedLessonNumber(['ميل المستقيم'])).toBeUndefined();
    expect(printedLessonNumber(['2-5', '3-1'])).toBeUndefined();
  });

  it('are none on a page that prints none, wherever the item is', () => {
    expect(under('تدرب وحل المسائل')).toEqual(NONE);
    expect(under('تأكد', ref('99'))).toEqual(NONE);
    expect(exampleReferenceOf('تحقق من فهمك\n1A) 5 + 9', ref('1A', 'try_it'))).toEqual(NONE);
  });

  it.each([
    'مثّل كل مستقيم بيانيًا.',
    'أعط مثالًا على مستقيم رأسي.',
    'اكتب مثالين لكل حالة.',
    'مثال على مستقيم رأسي',
    'فسّر إجابتك، على سبيل المثال بالرسم.',
    'إذا كانت العبارة خاطئة فأعط مثالًا مضادًا.',
    'Give an example of a vertical line.',
  ])('are none where the word only asks for an example or a drawing: «%s»', (line) => {
    expect(under(line)).toEqual(NONE);
    expect(exampleReferenceOf(`7) أوجد 5 + 9. ${line}`, ref('7'))).toEqual(NONE);
  });

  it('inside a question that no one can read as a header withhold that question alone', () => {
    // The sentence goes on over two lines: it heads nothing, and cuts nothing.
    const sentence = '7) أوجد الميل بالطريقة المتبعة في\nالمثال 2 للمستقيم نفسه.\n8) أوجد 5 + 9.';
    expect(cut(sentence, '7')!.own).toContain('المثال 2 للمستقيم نفسه.');
    for (const page of [
      sentence,
      '7) (2, 4)، (32, 36) كما في المثال 2\n8) أوجد 5 + 9.',
      '7) استعمل المثال 2 لتجد 5 + 9.\n8) أوجد 5 + 9.',
      '7) Use Ex. 2 to find 5 + 9.\n8) أوجد 5 + 9.',
    ]) {
      expect(exampleReferenceOf(page, ref('7')), page).toEqual(UNREADABLE);
      expect(exampleReferenceOf(page, ref('8')), page).toEqual(NONE);
    }
    const closed = '7) (2, 4)، (32, 36) (انظر المثال 2)\n8) أوجد 5 + 9.';
    expect(exampleReferenceOf(closed, ref('7'))).toEqual(read(2));
    expect(exampleReferenceOf(closed, ref('8'))).toEqual(NONE);
  });

  it('on a line of their own that cannot be read withhold every question they can govern', () => {
    const page = (first: string, last = '') =>
      `المثال 1\nأوجد كلا مما يأتي:\n${first}1) 5 + 9\n2) 7 + 8\n${last}`;
    // Above the questions: those after it. Under all of them: any of them.
    expect(exampleReferenceOf(page('كما ورد في المثال 2 أعلاه\n'), ref('1'))).toEqual(UNREADABLE);
    const between = page('').replace('2) 7', 'كما ورد في المثال 2 أعلاه\n2) 7');
    expect(exampleReferenceOf(between, ref('2'))).toEqual(UNREADABLE);
    for (const label of ['1', '2'])
      expect(exampleReferenceOf(page('', 'كما ورد في المثال 2 أعلاه'), ref(label))).toEqual(
        UNREADABLE,
      );
    // A reference that is read starts again.
    const next = `${between}المثال 3\nأوجد كلا مما يأتي:\n3) 6 + 9`;
    expect(exampleReferenceOf(next, ref('3'))).toEqual(read(3));
  });

  it.each([
    ['a row of a table', '| 5-8 | 2 |'],
    ['a table with a header', '| الأسئلة | المثال |\n| 1-4 | 1 |\n| 5-8 | 2 |'],
    ['a table in tags', '<table><tr><td>5-8</td><td>2</td></tr></table>'],
    ['one row for each question', '| 5 | 1 |\n| 6 | 2 |\n| 7 | 2 |'],
    ['an arrow', '5-8 ← 2'],
    ['words for the questions alone', 'الأسئلة 5-8: 2'],
    ['a sentence', 'للأسئلة 1-4 انظر المثال 1، وللأسئلة 5-8 انظر المثال 2'],
  ])('printed as a list of questions withhold the whole page: %s', (_name, list) => {
    const questions = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${n}) ${n + 10} + ${n + 20}`).join('\n');
    const page = 'أوجد كلا مما يأتي:';
    for (const text of [`${list}\n${page}\n${questions}`, `${page}\n${questions}\n${list}`])
      for (const label of ['1', '4', '5', '8'])
        expect(exampleReferenceOf(text, ref(label)), `${label} ${text}`).toEqual(UNREADABLE);
    // The same shape with data in it is a table of data.
    for (const data of ['| س | 1 | 2 |', '| 0-4 | 5 |', '5) 5-8'])
      expect(exampleReferenceOf(`${data}\n${page}\n${questions}`, ref('1')), data).toEqual(NONE);
  });

  it('own the items printed after them, up to the next one', () => {
    const page =
      'المثال 2\nأوجد 5 مرات:\n1) 5 + 9\n2) 7 + 8\nالأمثلة 3-5\nأوجد 7 مرات:\n3) 6 + 9\n4) 9 + 9';
    expect(exampleReferenceOf(page, ref('2'))).toEqual(read(2));
    expect(exampleReferenceOf(page, ref('4'))).toEqual(read(3, 4, 5));
    const doubtful = page.replace('الأمثلة 3-5', 'الأمثلة ؟-5');
    expect(exampleReferenceOf(doubtful, ref('2'))).toEqual(read(2));
    expect(exampleReferenceOf(doubtful, ref('4'))).toEqual(UNREADABLE);
    // The page has references, and where the item stands among them is not known.
    expect(exampleReferenceOf(page, ref('9'))).toEqual({ ...UNREADABLE, unplaced: true });
    // A list whose lines end with a comma goes on past no reference.
    const commas = page.replace('7 + 8', '7 + 8،');
    expect(exampleReferenceOf(commas, ref('4'))).toEqual(read(3, 4, 5));
  });

  it('are told apart from the label of the question beside them', () => {
    const own = (line: string, label: string) => exampleReferenceOf(line, ref(label));
    expect(own('المثال 6 41) أوجد 5 + 9.', '41')).toEqual(read(6));
    expect(own('المثال 6 (12 أوجد 5 + 9.', '12')).toEqual(read(6));
    expect(own('المثال 2 - 7) أوجد 5 + 9.', '7')).toEqual(read(2));
    expect(own('المثالان 2, 3 7) أوجد 5 + 9.', '7')).toEqual(read(2, 3));
    // The example's own number is lost, or cannot be told from the question's.
    expect(own('المثال 7) أوجد 5 + 9.', '7')).toEqual(UNREADABLE);
    expect(own('المثالان 2, 7) أوجد 5 + 9.', '7')).toEqual(UNREADABLE);
  });

  it('may close an instruction or a question, in brackets', () => {
    const page = [
      'أوجد الميل في كل مما يأتي: (المثالان 1, 2)',
      '1) (2, 4)، (5, 13)',
      '2) (1, 7)، (4, 19)',
      'اكتب المعادلة في كل مما يأتي: (مثال 3)',
      '3) الميل 5 والمقطع 4',
      '4) سيارة: أوجد سرعة السيارة. (مثال 5)',
      '5) الميل 6 والمقطع 8',
    ].join('\n');
    expect(exampleReferenceOf(page, ref('2'))).toEqual(read(1, 2));
    expect(exampleReferenceOf(page, ref('3'))).toEqual(read(3));
    // It closes its own question under an instruction that names another example.
    expect(exampleReferenceOf(page, ref('4'))).toEqual(UNREADABLE);
    expect(exampleReferenceOf(page, ref('5'))).toEqual(read(3));
    expect(cut(page, '3')).toEqual({
      text: 'اكتب المعادلة في كل مما يأتي:\nالميل 5 والمقطع 4',
      own: 'الميل 5 والمقطع 4',
    });
  });

  it('alone in brackets between two questions may belong to either', () => {
    const page = '1) أوجد 5 + 9.\n2) أوجد 7 + 8.\n(المثال 2)\n3) أوجد 6 + 9.';
    expect(exampleReferenceOf(page, ref('1'))).toEqual(NONE);
    for (const between of [page, page.replace('المثال 2', 'المثال ؟')])
      for (const label of ['2', '3'])
        expect(exampleReferenceOf(between, ref(label))).toEqual(UNREADABLE);
    // On a page that opens with one, each heads what follows it.
    const headed = `(المثال 1)\n${page}`;
    expect(exampleReferenceOf(headed, ref('2'))).toEqual(read(1));
    expect(exampleReferenceOf(headed, ref('3'))).toEqual(read(2));
  });
});

describe('an item that needs a figure', () => {
  it.each([
    ['الشكل المجاور', 'أوجد x في الشكل المجاور.', true],
    ['المستقيم الممثل', 'اكتب معادلة المستقيم الممثل بيانيًا.', true],
    ['a numbered angle', 'إذا كان m\\angle 1 = 23^\\circ فأوجد m\\angle 3.', true],
    ['a named figure of which nothing is given', 'رتّب زوايا \\triangle ABC.', true],
    ['a named figure with its measures', 'في \\triangle ABC، إذا كان AB = 7 فأوجد BC.', false],
    ['two points', 'أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).', false],
  ])('says so by %s', (_name, text, needs) => {
    expect(needsFigure(text)).toBe(needs);
  });

  it('is named by a figure’s own label or caption, never by part of a number', () => {
    expect(figureNamesItem({ figureLabel: '(3)' }, '3')).toBe(true);
    expect(figureNamesItem({ caption: 'شكل التمرين (31)' }, '31')).toBe(true);
    expect(figureNamesItem({ figureLabel: '(31)' }, '3')).toBe(false);
    expect(figureNamesItem({ caption: 'مستقيم يقطع المحور' }, '3')).toBe(false);
  });
});

describe('the digest of what an item was authorized with', () => {
  const printed = { text: 'أوجد 5 + 9.', own: 'أوجد 5 + 9.' };
  const owner = { objectiveRef: 'lo-1', part: 1 };
  const digest = (answer: object, from = printed, by = owner) =>
    itemEvidence({ contentUnitId: 'u', label: '1', answer: answer as never }, from, by);

  it('does not depend on the order a database gives the keys back in', () => {
    expect(digest({ value: '14', type: 'text' })).toBe(digest({ type: 'text', value: '14' }));
  });

  it('changes with the words, the answer, the objective and the part', () => {
    const same = digest({ type: 'text', value: '14' });
    expect(digest({ type: 'text', value: '15' })).not.toBe(same);
    expect(digest({ type: 'text', value: '14' }, { ...printed, text: 'أوجد 5 + 8.' })).not.toBe(
      same,
    );
    expect(
      digest({ type: 'text', value: '14' }, printed, { ...owner, objectiveRef: 'lo-2' }),
    ).not.toBe(same);
    expect(digest({ type: 'text', value: '14' }, printed, { ...owner, part: 2 })).not.toBe(same);
  });
});

describe('a number in brackets', () => {
  const functions = 'إذا كانت f(x) = 3x + 2، فأوجد كلًا مما يأتي:';
  /** Question 8 of a page that prints 7, 9 and 10 too. `lost`: no line opens with 9. */
  const eight = (words: string, lost = false) =>
    cut(`${functions}\n7) f(4)\n8) ${words}${lost ? '' : '\n9) f(6)'}\n10) f(2)`, '8');

  it.each([
    'f(9)',
    'f(٩)',
    "f'(9)",
    'د(9)',
    'P(9)',
    '6(9)',
    '-(9)',
    '12 - (9)',
    '12 + (9)',
    '12 × (9)',
    '12 \\times (9)',
    '12 - (9) + 3',
    '(3)(9)',
    '(10)(9)',
    '(x + 1)(9)',
    '|x|(9)',
    '\\sqrt{2}(9)',
    'f(9) + f(10)',
    'f(9) = 29',
    'f(9)، ثم f(10)',
    'f(10) - f(9)',
    'A[9]',
    '12 - [9]',
    'x⑨ + 3',
    'f(9 \\times 2)',
    '3 + (9 \\cdot 2)',
  ])('is a value of the question it is joined to: «%s»', (words) => {
    expect(eight(words)).toEqual({ text: `${functions}\n${words}`, own: words });
  });

  it('is the value of every question of the page, and of a check', () => {
    const page = `${functions}\n5) f(6)\n6) 9 - (7)\n7) 6(8)\n8) f(9)`;
    expect(['5', '6', '7', '8'].map((label) => cut(page, label)?.own)).toEqual([
      'f(6)',
      '9 - (7)',
      '6(8)',
      'f(9)',
    ]);
    expect(printedQuestionOf(page, 8)).not.toBeNull();
    const check = 'تحقق من فهمك\nإذا كانت f(x) = 3x + 2، فأوجد:\n1) f(2)\n2) f(3)';
    expect(printedItemOf(check, ref('1', 'try_it'), [])!.own).toBe('f(2)');
    expect(printedItemOf(check, ref('2', 'try_it'), [])!.own).toBe('f(3)');
  });

  it.each([
    ['4 + 5 (9)', '4 + 5'],
    ['4 + 5 (9', '4 + 5'],
    ['4 + 5 (9 7 + 8', '4 + 5'],
    ['4 + 5 \\quad (9)', '4 + 5 \\quad'],
    ['(2, 4)، (5, 13) (9)', '(2, 4)، (5, 13)'],
    ['(2, 4)، (5, 13)(9)', '(2, 4)، (5, 13)'],
    ['أوجد f(4). (9)', 'أوجد f(4).'],
  ])('is the label of the next question after a finished one: «%s»', (words, own) => {
    expect(eight(words, true)!.own).toBe(own);
  });

  it.each([
    // It can be either, so the question is never offered without it.
    'أوجد مضاعفات العدد (9)',
    'أوجد قيمة الدالة عند (9)',
    'f (9)',
    'أوجد 4 + 5 = (9)',
    'أوجد المقطع إذا كان ميله ميل المستقيم في السؤال(9)',
    // A label that lost its space, with the next question after it.
    '4 + 5(9) 7 + 8',
    'f(9) أوجد 7 + 8',
    '(2, 4)، (5, 13)(9) (1, 7)، (4, 19)',
    '4 + 5[9] 7 + 8',
    '4 + 5⑨ 7 + 8',
    '4 + 5 [9] 7 + 8',
    '4 + 5 ⑨ 7 + 8',
    '4 + 5 9. 7 + 8',
  ])('withholds the question when a label may follow: «%s»', (words) => {
    expect(eight(words, true)).toBeNull();
    expect(eight(words)).toBeNull();
  });

  it('withholds the question when its last number opens a line of its own too', () => {
    // «28 (9)» can be a product: the page prints the label of 9 elsewhere, and only once.
    for (const words of ['28 (9)', '2x (9)', '(x + 1) (9)']) {
      expect(eight(words), words).toBeNull();
      expect(eight(words, true), words).not.toBeNull();
    }
  });

  it('stays a label on a line that opens with none, or with the same one', () => {
    // The parse of a right-to-left page prints a label after its question.
    expect(cut('1) 2 + 3\n4 + 5(2)\n6 + 7(3)', '1')!.own).toBe('2 + 3');
    expect(cut('2 + 3(9)\n4 + 5(10)', '9')).toBeNull();
    expect(cut('(36)', '36')).toBeNull();
    // A line that goes on with the question: 9 has a label of its own.
    expect(eight('إذا كان الميل 3\nأوجد f(9)')!.own).toBe('إذا كان الميل 3\nأوجد f(9)');
    expect(eight('إذا كان الميل 3\nأوجد f(9)', true)).toBeNull();
  });

  it('that ends a sentence after a joining word is no label', () => {
    for (const words of ['أوجد مجموع 4 و 9. فسر إجابتك.', 'اكتب الأعداد من 4 حتى 9. فسر إجابتك.'])
      expect(eight(words)!.own, words).toBe(words);
  });

  it('keeps a header’s own label beside it', () => {
    expect(cut('تأكد(8) أوجد 4 + 5\n9) أوجد 7 + 8', '8')).toEqual(
      cut('تأكد (8) أوجد 4 + 5\n9) أوجد 7 + 8', '8'),
    );
    const under = (page: string) => exampleReferenceOf(page, ref('8'));
    expect(under('المثال(2)\n8) f(9)\n9) f(4)')).toEqual({ status: 'read', numbers: [2] });
    expect(under('8) f(9) كما في المثال(2)\n9) f(4)')).toEqual({ status: 'unreadable' });
  });
});
