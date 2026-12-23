/**
 * Which picture a task needs, and what proves an attached one is that task's own. The shapes
 * are those of real passages and of the backend's export; the words and numbers are invented.
 */
import { describe, expect, it } from 'vitest';

import {
  figurePassages,
  figuresOf,
  itemFigures,
  needsFigure,
  picturedItems,
  taskFigureRecords,
  taskFigures,
  withTaskFigures,
  type AssessmentFigure,
  type FigurePassage,
  type TaskFigureEntry,
  type UnitFigures,
} from '@/lib/server/teaching-package/math-planner-figures';
import { embeddedHoldHost } from '@/lib/server/teaching-package/math-planner-holds';
import type { SceneOutline } from '@/lib/types/generation';

describe('what a task cannot be read without', () => {
  it.each([
    ['ما إحداثيات النجمة الفيروزية؟', ' عند (2،3)'],
    ['أوجد مساحة المستطيل المرسوم طوله 6 سم', ' وعرضه 2 سم'],
    ['ما ميل المستقيم المنقط؟', ' (0،1)، (1،2)'],
    ['ما ميل المستقيم في الجدول؟', '\nx 0 1\ny 3 5'],
  ])('requires the missing visual data of %s', (stem, data) => {
    expect(needsFigure(stem)).toBe(true);
    expect(needsFigure(stem + data)).toBe(false);
  });
  it.each([
    // The words send to a picture.
    ['في الشكل المجاور، \\angle 6 و \\angle 7 متجاورتان على مستقيم.', true],
    ['اكتب القياسات على الشكل.', true],
    // «على الصورة …» is a form of writing, not a picture.
    ['اكتب المعادلة على الصورة y = mx + b.', false],
    ['اكتب المعادلة على الصورة القياسية.', false],
    ['يمكنك كتابة المجال بالشكل: D = R', false],
    // An angle asked for that no printed relation reaches is on a picture only.
    ['إذا كان m\\angle ABC = 124^\\circ, m\\angle 1 = 37^\\circ فأوجد m\\angle 3.', true],
    ['إذا كان m\\angle 6 = (3x + 2)^\\circ و m\\angle 7 = (5x)^\\circ فأوجد قيمة x.', true],
    ['أثبت أنه إذا كان \\vec{DB} ينصف \\angle ADC، فإن \\angle 2 \\cong \\angle 3', true],
    // Every angle it names is tied to another by its own words: nothing is left to a picture.
    [
      'إذا كانت \\angle 3 و \\angle 4 متقابلتين بالرأس، وكان m\\angle 3 = (6x + 2)^\\circ و m\\angle 4 = (8x - 14)^\\circ، فأوجد m\\angle 3 و m\\angle 4.',
      false,
    ],
    [
      'المعطيات: \\angle 1 و \\angle 3 متتامتان.\n\\angle 2 و \\angle 3 متتامتان.\nالمطلوب: \\angle 1 \\cong \\angle 2',
      false,
    ],
    ['المعطيات: \\angle 4 \\cong \\angle 7\nالمطلوب: \\angle 5 \\cong \\angle 6', true],
    // It asks for a value and gives nothing: what gives it is printed somewhere else.
    ['قيمة x.', true],
    ['أوجد قيمة كلّ من x, y', true],
    ['أوجد قيمة x إذا كان 2x = 8.', false],
    // «المبيّن» points by itself, and what is only said to be shown in words does not.
    ['أوجد طول الضلع المجهول في المثلث المبيّن.', true],
    ['ما إحداثيات النقطة P المبينة على الشبكة؟', true],
    ['في المثلث المبيّن أطوال أضلاعه في الجدول، أوجد المحيط: 3، 4، 5.', false],
  ])('«%s» → %s', (text, needs) => {
    expect(needsFigure(text)).toBe(needs);
  });

  // The second independent check (N1): a word that only looks like a picture refused a lesson.
  it.each([
    // A form of writing.
    'اكتب المعادلة 3x + y = 5 على الشكل القياسي ثم أوجد الميل.',
    'اكتب كثيرة الحدود x + 3x^2 بالشكل القياسي.',
    'اكتب المعادلة y - 1 = 3(x - 2) في الصورة القياسية.',
    'اكتب العدد 4500 بالصورة العلمية.',
    'اكتب الأعداد الآتية بالصورة العلمية: 4500، 0.002',
    'اكتب بالصورة القياسية المعادلة الآتية: y = 3x + 1',
    'اكتب الجملة «ثلاثة أمثال العدد x يساوي 12» بالصورة الرياضية.',
    'حوّل المعادلة 2x = 6 - y إلى الصورة العامة.',
    'حوّل المعادلة 3x + y = 5 من الشكل القياسي إلى صيغة الميل والمقطع.',
    'اكتب الكسر 6/8 في أبسط صورة.',
    'اكتب المعادلة على الصورة الآتية:\ny = mx + b',
    // A kind of figure, as a subject of its own.
    'ما خصائص الأشكال الرباعية التي فيها ضلعان متوازيان؟',
    'صنّف الأشكال الهندسية بحسب عدد أضلاعها: 3، 4، 5.',
    'استعمل المخطط الشجري لإيجاد عدد نواتج رمي قطعتي نقد.',
    'استعمل الرسم البياني للمعادلة y = 2x + 1 لإيجاد المقطع.',
    'لمعادلة مثل y = 2x، ما ميزة الرسم البياني؟',
    // A figure told in words.
    'ما اسم الشكل الذي له 5 أضلاع؟',
    'ارسم الشكل الذي رؤوسه (0, 0)، (3, 0)، (0, 4).',
    'ارسم الشكل ABCD الذي رؤوسه (0, 0)، (3, 0)، (3, 2)، (0, 2).',
    'شكل رباعي أطوال أضلاعه 3، 4، 5، 6. أوجد محيط الشكل.',
    'قطعة أرض مربعة الشكل طول ضلعها 20 م. أوجد مساحتها.',
    'لوحة دائرية الشكل نصف قطرها 5. أوجد محيطها.',
    'مثلثان لهما الشكل نفسه وأطوال أضلاع الأول 3، 4، 5. ماذا تستنتج؟',
    // The image of a transformation.
    'أوجد إحداثيات الصورة الناتجة عن انسحاب النقطة (2, 3) وحدتين إلى اليمين.',
    'رؤوس مثلث (1, 1)، (4, 1)، (1, 5). أوجد رؤوس الصورة بعد انعكاسه حول المحور x.',
    // A word for a side or an angle, and a scale.
    'في مثلث قائم طول الضلع المجاور للزاوية يساوي 3 وطول الوتر 5. أوجد جيب التمام.',
    'المسافة على الخريطة 5 سم ومقياس الرسم 1 : 100. أوجد المسافة الحقيقية.',
    'العلاقة الممثلة بالأزواج المرتبة (1, 2)، (3, 4). أوجد مجالها.',
  ])('«%s» sends to no picture', (text) => {
    expect(needsFigure(text)).toBe(false);
  });

  it.each([
    'أوجد قيمة x في الشكل المجاور.',
    'أوجد الميل في الشكل الآتي.',
    'أوجد الميل في الشكل 3.',
    'انظر إلى الشكل (2-3)، ثم أوجد الميل.',
    'أوجد محيط الشكل الرباعي المجاور.',
    'استعمل الرسم البياني أدناه لإيجاد ميل المستقيم.',
    'أوجد المقطع من الرسم.',
    'أوجد المقطع من الرسم البياني.',
    'الزاوية 40° كما هو موضح في الشكل. أوجد الأخرى.',
    'في الشكل، إذا كان AB = 5 فأوجد BC.',
    'في الشكل المستقيم m يوازي المستقيم n، والزاوية بينهما وبين القاطع 40°.',
    'من الشكل الزاوية A تساوي 40°. أوجد الزاوية B.',
    'تأمل الشكلين الآتيين، أيهما مربع؟',
    'في الشكل الثاني، إذا كان AB = 5 فأوجد BC.',
    'أوجد مساحة الشكل المظلل.',
    'أوجد محيط الشكل.',
    'أوجد محيط الشكل الرباعي.\n3 + 4 + 5 + 6 = 18',
    'أوجد قيمة x في الشكل الرباعي.',
    'صف شكل التوزيع في الشكل.',
    'أكمل الشكل بحيث يكون متماثلًا حول المحور.',
    'أوجد مساحة الجزء المظلل إذا كان نصف القطر 5.',
    'اكتب معادلة المستقيم الممثل بيانيًا.',
    'استعمل المخطط السهمي المجاور لإيجاد المجال.',
    'أوجد مدى العلاقة من المخطط السهمي.',
    'المسافة بين المدينتين على الخريطة المجاورة 5 سم. أوجد المسافة الحقيقية.',
    'اكتب المعادلة على الصورة القياسية للمستقيم في الشكل المجاور.',
    // The two the check said were lost.
    'صنّف المثلثات الآتية بحسب أضلاعها.',
    'أوجد قياس الزاوية المجهولة في كل شكل.',
    'هل المثلثان أعلاه متطابقان؟',
    'أيّ مما يأتي هو التمثيل البياني للمستقيم المار بالنقطة (2, 3)؟',
    'المثالان 2, 3\nاكتب زوايا كل مثلث مرتّبةً من الأصغر إلى الأكبر في السؤالين الآتيين:',
  ])('«%s» sends to one', (text) => {
    expect(needsFigure(text)).toBe(true);
  });

  // Review 3, the fourth blocker: ordinary words point at a picture too.
  it('R3-core: needs a picture for what it points at and does not give, and none when it gives it', () => {
    for (const [pointing, given] of [
      ['ما إحداثيا النقطة الملوّنة بالأحمر؟', 'ما إحداثيا النقطة الملوّنة بالأحمر (2, 3)؟'],
      [
        'أي نقطة يمثلها السهم الأزرق؟',
        'يبدأ السهم الأزرق من نقطة الأصل وينتهي عند النقطة (2, 3). أي نقطة يمثلها السهم الأزرق؟',
      ],
      [
        'أوجد محيط المضلع المرسوم أمامك.',
        'أوجد محيط المضلع المرسوم أمامك الذي أطوال أضلاعه 3 سم، 4 سم، 5 سم.',
      ],
      [
        'اقرأ إحداثيات نقطة تقاطع الخطّين من التمثيل الموضّح.',
        'المستقيمان y = x + 1 و y = 3 ممثلان معًا. اقرأ إحداثيات نقطة تقاطع الخطّين من التمثيل الموضّح.',
      ],
    ] as const) {
      expect(needsFigure(pointing), pointing).toBe(true);
      expect(needsFigure(given), given).toBe(false);
    }
  });

  it.each([
    // The same words with other marks, prefixes, genders and numbers.
    'ما إحداثيا النّقطة المُلوَّنَة بالأحمر؟',
    'ما إحداثيا النقطة الملـوّنة بالأخضر؟',
    'ما إحداثيات النقطتين الملوّنتين؟',
    '7) ما إحداثيا النقطة الحمراء؟',
    'أوجد ميل المستقيم الأزرق.',
    'أوجد معادلةً للمستقيم المرسوم باللون الأحمر.',
    'أوجد مساحة المنطقة المهشّرة.',
    'أوجد طول الضلع المميّز باللون الأخضر.',
    'ما إحداثيا النقطة المشار إليها بسهم؟',
    'ما العدد الذي يشير إليه السهم على خط أعداد من 0 إلى 10؟',
    'ما العدد الذي تمثّله النقطة A على خط الأعداد؟',
    'ما إحداثيات النقطة P على الشبكة؟',
    'أوجد ميل المستقيم من التمثيل البياني.',
    'أوجد حلّ النظام من التمثيل المقابل.',
    'أوجد الميل من الجدول.',
    'أوجد القيمة العظمى للمنحنى الموضّح.',
    // What is printed does not settle what is asked.
    'النقطة الزرقاء (1, 2). ما إحداثيا النقطة الحمراء؟',
    'أي نقطة يمثلها السهم الأزرق: A(1, 2) أم B(3, 4)؟',
    'أوجد محيط المستطيل المرسوم أمامك إذا كان طوله 5 سم.',
    'أوجد محيط المضلع المرسوم أمامك إلى أقرب 0.1.',
    // The number of its example, its check or its label is no given.
    'مثال 3\nأوجد ميل المستقيم الأزرق.',
    'تحقق من فهمك 1) أوجد ميل المستقيم الأزرق.',
    'المثال 2 (3) أوجد ميل المستقيم الأزرق.',
    'أوجد ميل المستقيم الأزرق (6',
    'أوجد ميل المستقيم الأزرق. (مثال 4)',
    'أوجد نصف قطر الدائرة المرسومة أمامك.',
    'ما إحداثيات النقطتين A و B على الشبكة؟',
    // Nothing is given at all.
    'أوجد محيط المضلع.',
    'تحقق من فهمك\n1) أوجد محيط المضلع.',
    '4) احسب مساحة المثلث ABC.',
    'أوجد إحداثيات النقطة P.',
    // A named angle or side, in the word as with the sign.
    'أوجد قياس الزاوية ABC.',
    'أوجد قياس \\angle ABC.',
    'أوجد طول الضلع AB.',
    'مثال 3\nما طول القطعة المستقيمة AB؟',
    'أوجد قياس الزاوية ABC في المثلث ABC.',
    'جد مساحة المستطيل.',
    // A representation that is not printed: one, two or many, however the page spells it.
    'هل التمثيل الآتي يمثّل دالة؟',
    'أيّ التمثيلين الآتيين يمثّل دالة؟',
    'أيّ التمثيلين الآتين يمثّل دالة؟',
    'صف سلوك كل من التمثيلات البيانية الآتية.',
    'قارن بين المنحنيين التاليين.',
    'أيّ الرسوم البيانية الآتية يمثّل دالة خطية؟',
    '8) هل يمثّل الجدول الآتي دالة؟',
    // To choose among several, an equation is what they are matched with.
    'أيّ التمثيلات الآتية يمثّل y = 2x؟',
    'أيٌّ من التمثيلين البيانيين الآتيين يمثّل الدالة f(x) = 3x + 1؟',
    'ما التمثيل من التمثيلات التالية الذي يمثّل y = 2x؟',
    'أيّ الجداول الآتية يمثّل y = 2x؟',
    'أيّ المنحنيات الآتية يمرّ بالنقطتين (1, 2) و (3, 4)؟',
    // What the parser writes about a picture is not printed for the learner.
    'أيّ التمثيلين الآتيين يمثّل دالة؟\nA coordinate plane with one blue line from (-6, 2) to (3, 5).',
  ])('«%s» leaves it to a picture', (text) => {
    expect(needsFigure(text)).toBe(true);
  });

  it.each([
    'أوجد محيط مربع طول ضلعه 5 سم.',
    'مثّل بيانيًّا المعادلة y = 2x + 1.',
    'ما العدد الموضّح بالكلمات: مئة وخمسة؟',
    'أوجد طول السهم الذي مركبتاه (3, 4).',
    'إذا كان السهم الأزرق يمثل المتجه (3, 4)، فأوجد طوله.',
    'ماذا يمثل السهم في العبارة p → q؟',
    'أوجد بُعد النقطة الحمراء (2, 3) عن نقطة الأصل.',
    'النقطة الزرقاء (1, 2). ما إحداثيا النقطة الحمراء الناتجة عن انعكاسها حول المحور x؟',
    'في كيس 3 كرات حمراء و 5 زرقاء. ما احتمال سحب الكرة الحمراء؟',
    'أوجد مساحة المربع المرسوم أمامك إذا كان طول ضلعه خمسة سنتيمترات.',
    'أوجد مساحة الدائرة الملوّنة التي قطرها 6 إلى أقرب جزء من مئة.',
    'ما قياس الزاوية المحيطية المرسومة في نصف دائرة؟',
    'ارسم مستطيلًا ولوّن أحد أضلاعه، ثم قس الضلع الملوّن.',
    'مثّل كل معادلة بيانيًّا، ثم حدّد المقطع من التمثيل البياني.',
    'كيف تجد الميل من التمثيل البياني؟',
    'ما طول الضلع المقابل للزاوية التي قياسها 30° في مثلث قائم طول وتره 8؟',
    'أوجد الميل من الجدول.\nx: 1، 2، 3\ny: 5، 7، 9',
    'ما إحداثيات النقطة التي تبعد 3 وحدات يمين نقطة الأصل و 4 وحدات أعلاها في المستوى الإحداثي؟',
    'ما العدد الذي تمثله النقطة التي تبعد 3 وحدات يمين الصفر على خط الأعداد؟',
    'عند رمي المكعبين الأحمر والأزرق، ما احتمال ظهور العدد نفسه؟',
    'مثال 3\nأوجد مساحة الدائرة الملوّنة التي نصف قطرها 5.',
    // A formula asked for, not a measure.
    'ما مساحة المثلث؟',
    // A named angle or side whose givens are printed: angles, sides, an equation, points, a shape.
    'في المثلث ABC زاويتان قياسهما 50° و 60°. أوجد قياس الزاوية ABC.',
    'أوجد قياس الزاوية ABC إذا كانت قائمة.',
    'أوجد قياس الزاوية ABC في المثلث المتطابق الأضلاع ABC.',
    'مثلث قائم ضلعاه 3 و 4. أوجد طول الوتر AB.',
    'AB = BC و BC = x + 2. أوجد طول الضلع AB.',
    'أوجد طول القطعة المستقيمة AB حيث A(1, 2) و B(4, 6).',
    'أطوال أضلاع المضلع ABCD هي 3، 4، 5، 6 بالترتيب. ما طول الضلع BC؟',
    'ارسم الزاوية ABC، ثم أوجد قياس الزاوية ABC بالمنقلة.',
    // A representation whose values or equations are printed, and things that are none.
    'هل يمثّل الجدول الآتي دالة؟\nx: 1، 2، 3\ny: 5، 7، 9',
    'اقرأ الجدول الآتي: أحمر، أزرق، أخضر. كم لونًا فيه؟',
    'رتّب القائمة الآتية: 7، 2، 5.',
    'قارن بين التمثيلين الآتيين: y = 2x و y = x + 3.',
    'حلّ المعادلتين الآتيتين: x + y = 5 و x - y = 1.',
    'مثّل بيانيًّا الدالتين الآتيتين: y = 2x و y = 3x.',
    'مثّل بيانيًّا كلًّا من المتباينات الآتية.',
    'مثّل بيانيًّا y = 2x.',
    // Choices that are printed themselves.
    'أيّ المعادلات الآتية خطية: y = 2x أم y = x^2؟',
    'أيّ الجداول الآتية يمثّل y = 2x؟\nA) x: 1، 2، 3 | y: 2، 4، 6\nB) x: 1، 2، 3 | y: 3، 4، 5',
    'أيّ التمثيلات الآتية يمثّل y = 2x؟\nA) (1, 2)، (2, 4)\nB) (1, 3)، (2, 5)',
  ])('«%s» is left to none', (text) => {
    expect(needsFigure(text)).toBe(false);
  });

  it('is not sent to a picture by a list of things its own items give', () => {
    const intro = 'صنّف المثلثات الآتية بحسب أضلاعها:';
    expect(needsFigure(`${intro}\n3) أطوال أضلاعه 3، 4، 5`)).toBe(false);
    expect(needsFigure(`${intro}\n3)`)).toBe(true);
    expect(needsFigure('أوجد محيط كل مثلث:\n3) أطوال أضلاعه 3، 4، 5')).toBe(false);
    expect(needsFigure('أي مما يأتي هو ميل المستقيم y = 3x + 1؟')).toBe(false);
  });

  it('is the same between the marks of inline maths', () => {
    for (const [printed, wrapped] of [
      ['أوجد m\\angle 3.', 'أوجد \\(m\\angle 3\\).'],
      ['اكتب المعادلة على الصورة y = mx + b.', 'اكتب المعادلة على الصورة \\(y = mx + b\\).'],
      ['اكتب زوايا \\triangle ABC مرتبة.', 'اكتب زوايا $\\triangle ABC$ مرتبة.'],
      ['أوجد قيمة x.', 'أوجد قيمة \\(x\\).'],
      ['أوجد قيمة 2x إذا كان x = 3.', 'أوجد قيمة \\(2x\\) إذا كان \\(x = 3\\).'],
    ] as const)
      expect(needsFigure(wrapped)).toBe(needsFigure(printed));
  });

  it('counts the items that print nothing but their label', () => {
    expect(picturedItems('\n(1B\n(1A\nأداة الربط تعني أن العبارتين صحيحتان.')).toBe(2);
    expect(picturedItems('\n1)\nاكتب معادلة المستقيم.')).toBe(0);
    expect(picturedItems('\n1)\nx + 3 = 5')).toBe(0);
    expect(picturedItems('\n1A) أوجد الميل.\n1B) أوجد المقطع.')).toBe(0);
  });
});

// ── Whose picture it is ─────────────────────────────────────────────────────────────

const EXAMPLE = 'مثال 1\nجمع القياسات\nإذا كان m\\angle ABC = 150^\\circ فأوجد m\\angle 1.';
const CHECK = 'تحقق من فهمك\n1) إذا كان m\\angle ABC = 124^\\circ فأوجد m\\angle 3.';
const AFTER = 'الزاويتان المتتامتان\nهما زاويتان مجموع قياسيهما 90^\\circ.';
const UNIT = [EXAMPLE, CHECK, AFTER].join('\n');

const figure = (rest: Partial<AssessmentFigure> = {}, id = 'src-1'): AssessmentFigure => ({
  id,
  sourceContentUnitIds: ['u1'],
  ...rest,
});
/** Printed blocks in order; an entry without text is a picture's own block. */
const blocksOf = (...parts: (string | null)[]) =>
  parts.map((text, order) => ({ id: `b${order}`, order, ...(text === null ? {} : { text }) }));
const unitOf = (
  figures: UnitFigures['figures'],
  text = UNIT,
  blocks?: UnitFigures['blocks'],
): UnitFigures => ({ id: 'u1', text, figures, ...(blocks ? { blocks } : {}) });
const passage = (kind: FigurePassage['kind'], passages: readonly FigurePassage[]) =>
  passages.find((entry) => entry.kind === kind)!;
/** What proves the figures of the first passage of one kind. */
const proved = (
  kind: FigurePassage['kind'],
  unit: UnitFigures,
  as: 'example' | 'check' | 'exercise' = 'example',
) => {
  const passages = figurePassages(unit.text, as);
  return figuresOf(passage(kind, passages), passages, unit);
};

describe('the passages of a unit', () => {
  it('are the example, its check without its title’s neighbours, and the teaching after', () => {
    const passages = figurePassages(UNIT, 'example');
    expect(passages.map(({ kind, keys, from, to }) => [kind, keys, UNIT.slice(from, to)])).toEqual([
      ['example', ['1'], `${EXAMPLE}\n`],
      ['check', ['1'], CHECK],
      ['teaching', [], AFTER],
    ]);
  });

  it('are the questions of an exercise page, each up to the next instruction', () => {
    const page =
      'المثال 1\nأوجد الميل في الشكل المجاور:\n1) المستقيم الأول.\n2) المستقيم الثاني.\nقارن بين الميلين:\n3) الأول والثاني.';
    const passages = figurePassages(page, 'exercise');
    expect(passages.map(({ keys, from, to }) => [keys, page.slice(from, to)])).toEqual([
      [['1'], '1) المستقيم الأول.'],
      [['2'], '2) المستقيم الثاني.'],
      [['3'], '3) الأول والثاني.'],
    ]);
    expect(passages[1]!.shared).toMatchObject({ first: page.indexOf('1)') });
    expect(passages[2]!.shared).toMatchObject({ first: page.indexOf('3)') });
  });
});

describe('a figure is proved a task’s own', () => {
  it('never by how many there are: the review’s two figures of the example', () => {
    const two = [figure({ caption: 'مثال 1' }), figure({ caption: 'مثال 1' }, 'src-2')];
    expect(proved('check', unitOf(two))).toEqual({ reason: 'figure_unverified' });
    expect(proved('example', unitOf(two))).toEqual({ figureIds: ['src-1', 'src-2'] });
    // Two with nothing said of them prove neither task.
    const unnamed = [figure(), figure({}, 'src-2')];
    for (const kind of ['example', 'check'] as const)
      expect(proved(kind, unitOf(unnamed))).toEqual({ reason: 'figure_unverified' });
  });

  it('by a label or a caption that names it', () => {
    const named = (rest: Partial<AssessmentFigure>) =>
      proved('check', unitOf([figure(rest), figure({}, 'src-2')]));
    expect(named({ caption: 'شكل تحقق من فهمك 1' })).toEqual({ figureIds: ['src-1'] });
    expect(named({ figureLabel: 'السؤال 1' })).toEqual({ figureIds: ['src-1'] });
    expect(named({ caption: 'تحقق من فهمك 2' })).toEqual({ reason: 'figure_unverified' });
    // The example and its check print the same number, so the number alone names neither.
    for (const label of ['1', '(1)'])
      expect(named({ figureLabel: label })).toEqual({ reason: 'figure_unverified' });
  });

  it('by its own block, strictly among the blocks of the task', () => {
    const at = (figures: UnitFigures['figures'], ...parts: (string | null)[]) => {
      const unit = unitOf(figures, UNIT, blocksOf(...parts));
      return [proved('example', unit), proved('check', unit)];
    };
    const [title, task] = CHECK.split('\n') as [string, string];
    const unverified = { reason: 'figure_unverified' };
    const inCheck = figure({ sourceBlockIds: ['b2'] });
    expect(at([inCheck], EXAMPLE, title, null, task, AFTER)).toEqual([
      unverified,
      { figureIds: ['src-1'] },
    ]);
    // Between two passages it may be either's.
    expect(at([inCheck], EXAMPLE, CHECK, null, AFTER)).toEqual([unverified, unverified]);
    expect(at([figure({ sourceBlockIds: ['b1'] })], EXAMPLE, null, CHECK, AFTER)).toEqual([
      unverified,
      unverified,
    ]);
    // The real page prints the example and its check in one block: it places nothing.
    expect(at([figure({ sourceBlockIds: ['b1'] })], `${EXAMPLE}\n${CHECK}`, null, AFTER)).toEqual([
      unverified,
      unverified,
    ]);
    expect(at([figure({ sourceBlockIds: ['b0'] })], `${EXAMPLE}\n${CHECK}`, AFTER)).toEqual([
      unverified,
      unverified,
    ]);
  });

  it('by its place whatever signs and spacing the printed blocks hold', () => {
    const task = '2) إذا كان 56 - x = [3/4] (تقريبًا)، فأوجد x في الشكل المجاور.';
    const more = 'برّر خطوات حلّك. * + ? ^ $ {} | \\ /';
    const text = `تحقق من فهمك\n\n${task}\n${more}`;
    const blocks = blocksOf('تحقق  من فهمك', task.replaceAll(' ', '  '), null, more);
    const placed = unitOf([figure({ sourceBlockIds: ['b2'] }), figure({}, 'src-2')], text, blocks);
    const whole = [{ kind: 'check' as const, keys: ['2'], from: 0, to: text.length }];
    expect(figuresOf(whole[0]!, whole, placed)).toEqual({ figureIds: ['src-1'] });
  });

  it('not by the block the export ties a figure of another unit to', () => {
    // A reviewed link puts the figure on the first block of the unit it names: no place at all.
    const text = `${CHECK}\n${AFTER}`;
    const [title, task] = CHECK.split('\n') as [string, string];
    const linked = figure({ sourceContentUnitIds: ['u0', 'u1'], sourceBlockIds: ['x9', 'b0'] });
    expect(proved('check', unitOf([linked], text, blocksOf(title, task, AFTER)), 'check')).toEqual({
      reason: 'figure_unverified',
    });
  });

  it('by its place under the instruction that sends to it, for every question there', () => {
    const intro = 'أوجد الميل في الشكل المجاور:';
    const page = `${intro}\n1) المستقيم الأول.\n2) المستقيم الثاني.\nقارن بين الميلين:\n3) الأول والثاني.`;
    const lines = page.split('\n');
    const at = (index: number) => {
      const parts: (string | null)[] = [...lines];
      parts.splice(index, 0, null);
      const unit = unitOf([figure({ sourceBlockIds: [`b${index}`] })], page, blocksOf(...parts));
      const passages = figurePassages(page, 'exercise');
      return passages.map((entry) => 'figureIds' in figuresOf(entry, passages, unit));
    };
    expect(at(1)).toEqual([true, true, false]);
    // Between two questions, or under an instruction that sends to no picture, it proves nothing.
    expect(at(2)).toEqual([false, false, false]);
    expect(at(4)).toEqual([false, false, false]);
  });
});

describe('the figures of a whole task', () => {
  const task = (unit: UnitFigures, kind: 'check' | 'exercise', number?: number) => {
    const passages = figurePassages(unit.text, kind);
    const own = passages.filter(
      ({ kind: of, keys }) =>
        of !== 'teaching' && (number === undefined || keys.includes(String(number))),
    );
    return taskFigures(own, passages, unit);
  };

  it('are every picture a check is printed on, when its items are nothing but labels', () => {
    // As the parse prints such a check: the pictures' descriptions, then the labels alone.
    const first = 'A triangle PQR. The angle at P is 52^\\circ and AB \\cong CD.';
    const second = 'A quadrilateral ZYWX with \\angle Z \\cong \\angle X.';
    const after = 'أداة الربط تعني أن العبارتين صحيحتان معًا.';
    const text = ['تحقق من فهمك', first, second, '(1B', '(1A', after].join('\n');
    const blocks = blocksOf('تحقق من فهمك', first, second, '(1B', '(1A', after);
    const both = [figure({ sourceBlockIds: ['b1'] }), figure({ sourceBlockIds: ['b2'] }, 'src-2')];
    expect(task(unitOf([], text), 'check')).toMatchObject({
      needs: true,
      reason: 'figure_missing',
    });
    expect(task(unitOf(both, text, blocks), 'check')).toEqual({
      needs: true,
      figureIds: ['src-1', 'src-2'],
    });
    // One picture for two items is one too few.
    expect(task(unitOf(both.slice(1), text, blocks), 'check')).toEqual({
      needs: true,
      figureIds: [],
      reason: 'figure_unverified',
    });
  });

  it('are needed by every question under an instruction that sends to them', () => {
    const page =
      'الأمثلة 1-3 أوجد قياس الزوايا المرقّمة في كلّ مما يأتي:\n(6 m\\angle 5 = m\\angle 6\n\n(7 \\angle 2 و \\angle 3 متتامتان،\n\n(8 \\angle 2 و \\angle 4 متكاملتان،';
    for (const number of [6, 7, 8])
      expect(task(unitOf([], page), 'exercise', number).needs).toBe(true);
  });

  it('are read from a question’s own line when the page prints its label after it', () => {
    const page = [
      'اكتب كل مجموعة مما يأتي باستعمال رمز الفترة:',
      'x < -13 (2 x > 50 (1',
      'x \\le -4 (4 x \\ge 7 (3',
      'أوجد الميل في الشكل المجاور:',
      'الأول (6 الثاني (5',
    ].join('\n');
    const passages = figurePassages(page, 'exercise', [1, 2, 3, 4, 5, 6]);
    const needs = (number: number) =>
      taskFigures(
        passages.filter(({ keys }) => keys.includes(String(number))),
        passages,
        unitOf([], page),
      ).needs;
    // Another question of the page that has a picture gives these none.
    expect([1, 2, 3, 4].map(needs)).toEqual([false, false, false, false]);
    expect([5, 6].map(needs)).toEqual([true, true]);
  });

  it('are needed by a unit solved whole when the task under its question lost its number', () => {
    const question = '(21) تمثّل الدالة f(x) = 4x + 90 ثمن x من الكتب، فأوجد: f(12), f(30)';
    const other = 'حدّد ما إذا كان كل من التمثيلين الآتيين يمثّل دالة أم لا.';
    const read = (text: string, figures: AssessmentFigure[], isWhole: boolean) => {
      const passages = figurePassages(text, 'exercise');
      return taskFigures(passages, passages, unitOf(figures, text), isWhole);
    };
    const page = `${question}\n${other}`;
    expect(read(page, [], true)).toEqual({ needs: true, figureIds: [], reason: 'figure_missing' });
    // The unit's one label is the number of the question above it.
    const its = figure({ figureLabel: 'تمرين 21' });
    expect(read(page, [its], true).reason).toBe('figure_unverified');
    const graph = 'A coordinate plane with one blue curve that opens to the right.';
    expect(read(`${page}\n${graph}`, [its], true).reason).toBe('figure_unverified');
    const described = `${page}\n${graph}\n${graph.replace('right', 'left')}`;
    const unverified = { needs: true, figureIds: [], reason: 'figure_unverified' };
    expect(read(described, [its], true)).toEqual(unverified);
    // With both it is sound: the second one is of this unit alone, and names no other task.
    const second = figure({}, 'src-2');
    const both = { needs: true, figureIds: ['src-1', 'src-2'] };
    expect(read(described, [its, second], true)).toEqual(both);
    expect(read(described, [figure(), second], true)).toEqual(both);
    const elsewhere = figure({ figureLabel: 'تمرين 9' }, 'src-2');
    expect(read(described, [its, elsewhere], true)).toEqual(unverified);
    const shared = figure({ sourceContentUnitIds: ['u1', 'u2'] }, 'src-2');
    expect(read(described, [its, shared], true)).toEqual(unverified);
    const refused = { ...second, rejected: true as const };
    expect(read(described, [its, refused], true).reason).toBe('figure_rejected');
    // The question alone needs none, and neither does a task that prints its equations.
    expect(read(page, [], false).needs).toBe(false);
    expect(read(question, [], true).needs).toBe(false);
    expect(read(`${question}\n${other} y = 2x، y = 5`, [], true).needs).toBe(false);
  });

  it('are two for a question that points at a pair', () => {
    const pair = '5) قارن بين المستقيمين في الشكلين المجاورين.';
    const its = figure({ figureLabel: 'تمرين 5' });
    const second = figure({ figureLabel: '(5)' }, 'src-2');
    const other = figure({ figureLabel: 'تمرين 6' }, 'src-2');
    expect(task(unitOf([its, second], pair), 'exercise', 5).figureIds).toEqual(['src-1', 'src-2']);
    expect(task(unitOf([its], pair), 'exercise', 5).reason).toBe('figure_unverified');
    expect(
      task(unitOf([{ ...its, caption: 'تعرض الصورة الشكلين' }], pair), 'exercise', 5).figureIds,
    ).toEqual(['src-1']);
    expect(task(unitOf([its, its], pair), 'exercise', 5).reason).toBe('figure_unverified');
    expect(task(unitOf([its, other], pair), 'exercise', 5).reason).toBe('figure_unverified');
    const single = pair.replace('الشكلين المجاورين', 'الشكل المجاور');
    expect(task(unitOf([its, other], single), 'exercise', 5).figureIds).toEqual(['src-1']);
    // An instruction over two questions: both pictures for each, or one picture each.
    const under = (instruction: string) =>
      task(unitOf([its, other], `${instruction}\n5) قيمة x.\n6) قيمة y.`), 'exercise', 5);
    expect(under('في الشكلين المجاورين مثلثان متطابقان، فأوجد:').reason).toBe('figure_unverified');
    expect(under('أوجد ما يأتي في كل من الشكلين المجاورين:').figureIds).toEqual(['src-1']);
  });
});

describe('the one task and the one figure of a unit', () => {
  const alone = 'تحقق من فهمك\n2) أوجد ميل المستقيم في الشكل المجاور.';
  const only = (unit: UnitFigures) => proved('check', unit, 'check');

  it('belong together when nothing else can claim it', () => {
    expect(only(unitOf([figure()], alone))).toEqual({ figureIds: ['src-1'] });
    expect(only(unitOf([figure({ caption: 'الشكل 3-2' })], alone))).toEqual({
      figureIds: ['src-1'],
    });
    // A whole worked example is one task too, however it numbers its steps.
    const example = 'مثال 2\nأوجد x في الشكل المجاور.\n1) معطيات\n2) تعريف';
    expect(proved('example', unitOf([figure()], example))).toEqual({ figureIds: ['src-1'] });
  });

  it.each<[string, UnitFigures]>([
    [
      'the figure is another unit’s too',
      unitOf([figure({ sourceContentUnitIds: ['u0', 'u1'] })], alone),
    ],
    ['it names another task', unitOf([figure({ figureLabel: '(3)' })], alone)],
    ['it names the example', unitOf([figure({ caption: 'مثال 2' })], alone)],
    ['a second one is attached', unitOf([figure(), figure({}, 'src-2')], alone)],
    [
      'the screening refused a second one',
      unitOf([figure(), { ...figure({}, 'src-2'), rejected: true }], alone),
    ],
    [
      'the unit points at two pictures',
      unitOf([figure()], `${alone}\nوأوجد مقطعه في الشكل أدناه.`),
    ],
    [
      // A real unit: its check reads the figure of the example before it, and the triangle in
      // the unit is the one of the teaching printed after the check.
      'the teaching after the task speaks of a figure of its own',
      unitOf(
        [figure()],
        'تحقق من فهمك\n1A) قياساتها أقل من m\\angle 1\n1B) قياساتها أكبر من m\\angle 8\nلاحظ أن أطول ضلع في \\triangle ABC يقابل أكبر زاوية.',
      ),
    ],
  ])('do not when %s', (_name, unit) => {
    expect(only(unit)).toEqual({ reason: 'figure_unverified' });
  });

  it('do not when its block stands with the teaching after the task', () => {
    const text = `${alone}\nالمستقيم الأفقي\nميله صفر دائمًا.`;
    const parts = blocksOf(alone, 'المستقيم الأفقي', null, 'ميله صفر دائمًا.');
    const unit = unitOf([figure({ sourceBlockIds: ['b2'] })], text, parts);
    expect(only(unit)).toEqual({ reason: 'figure_unverified' });
    expect(only({ ...unit, figures: [figure()] })).toEqual({ figureIds: ['src-1'] });
  });

  it('are missing or refused, and never made up for', () => {
    expect(only(unitOf([], alone))).toEqual({ reason: 'figure_missing' });
    const refused = { ...figure(), rejected: true as const };
    expect(only(unitOf([refused], alone))).toEqual({ reason: 'figure_rejected' });
    // The task's own figure was refused: another one of the unit does not stand in for it.
    expect(only(unitOf([{ ...refused, figureLabel: '(2)' }, figure({}, 'src-2')], alone))).toEqual({
      reason: 'figure_rejected',
    });
  });
});

describe('the figure of one assessment item', () => {
  const item = (label: string, element: 'try_it' | 'exercise' = 'exercise') => {
    const [, number, letter] = /^(\d+)([A-H]?)$/.exec(label)!;
    return { contentUnitId: 'u1', number: Number(number), letter: letter || null, label, element };
  };
  const own = (text: string) => ({ text });
  const lesson = (unitText: string, figures: AssessmentFigure[], rest: object = {}) => ({
    unitText,
    figures,
    withheldFigureUnitIds: new Set<string>(),
    ...rest,
  });

  it('is not the only figure of a page with several questions', () => {
    const page =
      '5) أوجد الميل في الشكل المجاور.\n6) أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).';
    const five = own('أوجد الميل في الشكل المجاور.');
    expect(itemFigures(item('5'), five, lesson(page, [figure()]))).toEqual({
      reason: 'figure_unverified',
    });
    expect(itemFigures(item('5'), five, lesson(page, [figure({ figureLabel: '(5)' })]))).toEqual({
      figureIds: ['src-1'],
    });
    // One that needs none is given none.
    const six = own('أوجد ميل المستقيم المار بالنقطتين (1, 5)، (3, 11).');
    expect(itemFigures(item('6'), six, lesson(page, [figure()]))).toEqual({ figureIds: [] });
  });

  it('is found by its block when the caller has the unit’s blocks', () => {
    const lines = ['5) أوجد الميل في الشكل المجاور.', 'وأوجد المقطع.', '6) أوجد 2 + 3.'];
    const page = lines.join('\n');
    const five = own(lines.slice(0, 2).join('\n').slice(3));
    const placed = [figure({ sourceBlockIds: ['b1'] })];
    const blocks = blocksOf(lines[0]!, null, lines[1]!, lines[2]!);
    expect(itemFigures(item('5'), five, lesson(page, placed, { blocks }))).toEqual({
      figureIds: ['src-1'],
    });
    expect(itemFigures(item('5'), five, lesson(page, placed))).toEqual({
      reason: 'figure_unverified',
    });
  });

  it('is not its sibling’s', () => {
    const check =
      'تحقق من فهمك\n1A) أوجد الميل في الشكل المجاور.\n1B) أوجد المقطع في الشكل المجاور.';
    const lone = own('أوجد الميل في الشكل المجاور.');
    const of = (figures: AssessmentFigure[]) =>
      itemFigures(item('1A', 'try_it'), lone, lesson(check, figures));
    expect(of([figure({ figureLabel: '(1B)' })])).toEqual({ reason: 'figure_unverified' });
    expect(of([figure({ figureLabel: '(1B)' }), figure({ figureLabel: '(1A)' }, 'src-2')])).toEqual(
      { figureIds: ['src-2'] },
    );
  });

  // The independent check of round 2: any «(3)» or «3)» was read as the item's number.
  describe('by the number of an item, and by no other number', () => {
    const page =
      'أوجد ميل كل مستقيم:\n3) المستقيم في الشكل المجاور\n4) المستقيم في الشكل المجاور\n7) المستقيم المار بالنقطتين (1, 2)، (5, 8)';
    const words = own('أوجد ميل كل مستقيم:\nالمستقيم في الشكل المجاور');
    const forItem = (label: string, rest: Partial<AssessmentFigure>) =>
      itemFigures(item(label), words, lesson(page, [figure(rest)]));
    const isOf = (label: string, rest: Partial<AssessmentFigure>) =>
      'figureIds' in forItem(label, rest);

    it.each([
      'الشكل (3) لتمرين 4',
      'شكل (3)',
      'الشكل 3',
      'يمر المستقيم بالنقطة (3) على المحور',
      'صفحة 3)',
      '(3) سنتيمترات',
      'Figure (3)',
      'تمرين 4، طول الضلع (3)',
      'هذا الشكل ليس لتمرين 3',
      'تمرين 3.1',
      'تمرين 3 من الدرس السابق',
    ])('«%s» says nothing of item 3', (said) => {
      expect(isOf('3', { caption: said })).toBe(false);
      expect(isOf('3', { figureLabel: said })).toBe(false);
    });

    it.each(['3', '(3)', '3)', 'تمرين 3', 'السؤال (3)', 'شكل التمرين رقم 3', 'Exercise 3'])(
      '«%s» is item 3',
      (said) => {
        expect(isOf('3', { figureLabel: said })).toBe(true);
        expect(isOf('4', { figureLabel: said })).toBe(false);
      },
    );

    it('is the item the words name, whatever the number of the figure itself', () => {
      expect(isOf('4', { caption: 'الشكل (3) لتمرين 4' })).toBe(true);
      // One picture of two questions is each one's, and nobody else's.
      for (const both of ['للتمرينين 3 و 4', 'تمرين 3 وتمرين 4', 'التمارين 3-4']) {
        expect(isOf('3', { caption: both })).toBe(true);
        expect(isOf('4', { caption: both })).toBe(true);
        expect(isOf('7', { caption: both })).toBe(false);
      }
    });

    it('is never a picture of the solution', () => {
      const alone = '3) المستقيم في الشكل المجاور';
      const one = own('المستقيم في الشكل المجاور');
      const lone = (caption?: string) =>
        itemFigures(item('3'), one, lesson(alone, [figure(caption ? { caption } : {})]));
      expect(lone()).toEqual({ figureIds: ['src-1'] });
      expect(lone('لحل تمرين 3')).toEqual({ figureIds: ['src-1'] });
      // Not even as the one figure of the one question.
      for (const caption of ['حل تمرين 3', 'حلّ السؤال (3)', 'الحل', 'إجابة تمرين 3', 'Solution 3'])
        expect(lone(caption)).toEqual({ reason: 'figure_unverified' });
      // Nor is one that says it is not the question's.
      expect(lone('هذا الشكل ليس لتمرين 3')).toEqual({ reason: 'figure_unverified' });
      expect(lone('مستقيمان غير متوازيين')).toEqual({ figureIds: ['src-1'] });
      expect(proved('example', unitOf([figure({ caption: 'حل المثال 1' })], EXAMPLE))).toEqual({
        reason: 'figure_unverified',
      });
    });

    it('nor the number of a figure beside the title of a check or an example', () => {
      const two = `${CHECK}\nتحقق من فهمك\n2) أوجد m\\angle 4 في الشكل المجاور.`;
      const [first, second] = figurePassages(two, 'check').filter(({ kind }) => kind === 'check');
      const of = (caption: string) =>
        [first!, second!].map(
          (one) =>
            'figureIds' in
            figuresOf(one, figurePassages(two, 'check'), unitOf([figure({ caption })], two)),
        );
      expect(of('تحقق من فهمك 2')).toEqual([false, true]);
      expect(of('الشكل 1: تحقق من فهمك 2')).toEqual([false, true]);
      expect(of('تحقق من فهمك (الشكل 2)')).toEqual([false, false]);
      const of1 = (caption: string) => proved('example', unitOf([figure({ caption })]));
      expect(of1('الشكل 2 للمثال 1')).toEqual({ figureIds: ['src-1'] });
      // A picture of a numbered exercise is no example's.
      expect(proved('example', unitOf([figure({ caption: 'تمرين 5' })], EXAMPLE))).toEqual({
        reason: 'figure_unverified',
      });
    });
  });

  it('is missing or not proved, as the pool states it', () => {
    const page = '3) اكتب معادلة المستقيم في الشكل المجاور.';
    const three = own('اكتب معادلة المستقيم في الشكل المجاور.');
    expect(itemFigures(item('3'), three, lesson(page, []))).toEqual({ reason: 'figure_missing' });
    expect(itemFigures(item('3'), three, lesson(page, [figure()]))).toEqual({
      figureIds: ['src-1'],
    });
    const withheldFigureUnitIds = new Set(['u1']);
    expect(
      itemFigures(item('3'), three, lesson(page, [figure()], { withheldFigureUnitIds })),
    ).toEqual({ reason: 'figure_unverified' });
  });
});

// ── The figure in the plan and on the board ─────────────────────────────────────────

const SHA = '9f3ac27e'.repeat(8);
const PICTURE = { id: 'src-4', sha256: SHA };
const episode = (id: string, teachingRole: string, units: string[], rest: object = {}) =>
  ({
    id,
    type: 'whiteboard-episode',
    title: id,
    description: '',
    keyPoints: ['x'],
    teachingRole,
    sourceContentUnitIds: units,
    ...rest,
  }) as unknown as SceneOutline;
const quiz = { id: 'quiz', type: 'quiz', sourceContentUnitIds: ['u1'] } as unknown as SceneOutline;
const selected = (outlines: readonly SceneOutline[]) =>
  Object.fromEntries(outlines.map(({ id, sourceFigureIds }) => [id, sourceFigureIds]));

describe('the plan selects the figure of each task it sets', () => {
  const check: TaskFigureEntry = { unitId: 'u1', figures: [PICTURE], attempt: true };
  const example: TaskFigureEntry = { unitId: 'u1', figures: [PICTURE], attempt: false };

  it('in the episode that sets the task, and in no other that cites the unit', () => {
    const plan = [
      episode('idea', 'explanation', ['u1']),
      episode('task', 'worked_example', ['u1']),
      episode('sum', 'summary', ['u1']),
      quiz,
    ];
    const before = structuredClone(plan);
    for (const entry of [check, example]) {
      const after = withTaskFigures(plan, [entry]);
      expect(selected(after)).toEqual({ task: ['src-4'] });
      expect(after[1]).toEqual({ ...plan[1], sourceFigureIds: ['src-4'] });
      // Everything else is the very same outline.
      for (const index of [0, 2, 3]) expect(after[index]).toBe(plan[index]);
    }
    expect(plan).toEqual(before);
  });

  it('once, after what the plan selected itself, and the same when it runs again', () => {
    const plan = [
      episode('a', 'worked_example', ['u1'], { sourceFigureIds: ['src-9', 'src-2'] }),
      episode('b', 'worked_example', ['u2'], { sourceFigureIds: ['src-4'] }),
    ];
    const entries: TaskFigureEntry[] = [
      { ...example, figures: [{ id: 'src-2' }, PICTURE] },
      { ...example, unitId: 'u2' },
    ];
    const once = withTaskFigures(plan, entries);
    expect(selected(once)).toEqual({ a: ['src-9', 'src-2', 'src-4'], b: ['src-4'] });
    expect(once[1]).toBe(plan[1]);
    const twice = withTaskFigures(once, entries);
    expect(twice).toEqual(once);
    twice.forEach((outline, index) => expect(outline).toBe(once[index]));
  });

  it('for an embedded check, in the example’s own episode', () => {
    const embedded = { ...check, taskId: 'u1-check-1' };
    const plan = [
      episode('early', 'worked_example', ['u0', 'u1']),
      episode('host', 'worked_example', ['u1']),
      episode('apart', 'check_understanding', ['u1']),
    ];
    expect(embeddedHoldHost(plan, 'u1')?.id).toBe('host');
    expect(selected(withTaskFigures(plan, [embedded]))).toEqual({ host: ['src-4'] });
    expect(withTaskFigures([plan[2]!], [embedded])[0]).toBe(plan[2]);
  });

  it('for a printed check asked and solved apart, in both of its episodes', () => {
    const plan = [
      episode('heading-first', 'check_understanding', ['title', 'u1']),
      episode('solve', 'worked_example', ['u1']),
      episode('other', 'worked_example', ['u2', 'u1']),
    ];
    expect(selected(withTaskFigures(plan, [check]))).toEqual({
      'heading-first': ['src-4'],
      solve: ['src-4'],
    });
  });

  it('for a group, in the episode of the group that solves the question', () => {
    const group = (title: string, units: string[]) =>
      episode(title, 'worked_example', units, { title });
    const plan = [group('حل التمارين ١–٣', ['p1']), group('حل التمارين ٤–٦', ['p1', 'p2'])];
    const second: TaskFigureEntry = {
      unitId: 'p1',
      taskId: 'p1/16',
      figures: [PICTURE],
      attempt: false,
      groupTitles: ['حل التمارين ٤–٦'],
    };
    expect(selected(withTaskFigures(plan, [second]))).toEqual({ 'حل التمارين ٤–٦': ['src-4'] });
    // Another script or another dash is the same title.
    const typed = plan.map((outline, index) => ({
      ...outline,
      title: `حل التمارين ${index ? '4-6' : '1-3'}`,
    }));
    expect(Object.values(selected(withTaskFigures(typed, [second])))).toEqual([
      undefined,
      ['src-4'],
    ]);
    // With no title to tell them apart, neither solves the question blind.
    const renamed = plan.map((outline, index) => ({ ...outline, title: `حل ${index}` }));
    expect(Object.values(selected(withTaskFigures(renamed, [second])))).toEqual([
      ['src-4'],
      ['src-4'],
    ]);
  });
});

describe('the finished board shows it', () => {
  const step = (id: string, ops: unknown[] = []) => ({
    id,
    say: `نقول ${id}.`,
    sentences: [{ id: `${id}-s`, text: `نقول ${id}.` }],
    ops,
  });
  const picture = (name = 'src_4_9f3ac27e.png') => ({
    op: 'image',
    id: 'fig',
    src: `/api/classroom-media/stage/media/${name}`,
  });
  const pause = { type: 'pause', purpose: 'thinking', resume: 'learner' };
  type Step = ReturnType<typeof step>;
  const board = (steps: Step[], stopAfter: string[] = []) => ({
    outlineId: 'task',
    content: { type: 'whiteboard-episode', program: { steps } },
    actions: steps.flatMap(({ id, say }) => [
      { type: 'speech', text: say },
      ...(stopAfter.includes(id) ? [pause] : []),
    ]),
  });
  const plan = [episode('task', 'worked_example', ['u1'])];
  const of = (attempt: boolean, scenes: unknown[], outlines = plan, unwritten?: Set<string>) =>
    taskFigureRecords(
      outlines,
      scenes as never,
      [{ unitId: 'u1', figures: [PICTURE], attempt }],
      unwritten,
    );
  const shown = (attempt: boolean, scene: unknown) => of(attempt, [scene])[0]!.shown;

  it('for an example, wherever the board shows it, by its id and its bytes', () => {
    expect(of(false, [board([step('a'), step('b', [picture()])])])).toEqual([
      { unitId: 'u1', outlineId: 'task', attempt: false, shown: true },
    ]);
    for (const other of ['src_3_9f3ac27e.png', 'src_4_00000000.png'])
      expect(of(false, [board([step('a', [picture(other)])])])).toEqual([
        { unitId: 'u1', outlineId: 'task', attempt: false, shown: false, missing: ['src-4'] },
      ]);
    expect(shown(false, board([step('a')]))).toBe(false);
  });

  const built = { op: 'line', id: 'wbfig_tri.ab', x1: 0, y1: 0, x2: 90, y2: 0 };
  it('R3-core: is never called shown by a drawing, which is recorded as an alternative', () => {
    const missing = {
      unitId: 'u1',
      outlineId: 'task',
      attempt: false,
      shown: false,
      missing: ['src-4'],
    };
    const frame = { op: 'rect', id: 'box', x: 0, y: 0, w: 90, h: 40 };
    const words = { op: 'write', id: 'w', x: 0, y: 0, text: '3 + 4 = 7' };
    // Nothing, or a frame round some words, stands for no picture.
    expect(of(false, [board([step('a')])])).toEqual([missing]);
    expect(of(false, [board([step('a', [words, frame])])])).toEqual([missing]);
    expect(of(false, [board([step('a'), step('b', [built])])])).toEqual([
      { ...missing, alternative: true },
    ]);
    // With the picture itself there is nothing to stand for.
    expect(of(false, [board([step('a', [built, picture()])])])).toEqual([
      { unitId: 'u1', outlineId: 'task', attempt: false, shown: true },
    ]);
  });

  it('nor by one that is gone when the learner thinks, or on one board of two', () => {
    const gone = { op: 'erase', ids: ['wbfig_tri.ab'] };
    const asked = board([step('ask', [built]), step('think', [gone]), step('solve')], ['think']);
    expect(of(true, [asked])[0]!.alternative).toBeUndefined();
    const loose = ['p', 'q', 'r'].map((id) => ({ ...built, id }));
    const drawn = [
      [{ op: 'path', id: 'p', d: 'M 0 0 L 9 0 L 9 9 Z' }],
      [{ op: 'ellipse', id: 'c', cx: 5, cy: 5, rx: 4, ry: 4 }],
      loose,
    ];
    for (const ops of drawn)
      expect(of(false, [board([step('a', ops)])])[0]!.alternative).toBe(true);
    expect(of(false, [board([step('a', loose.slice(1))])])[0]!.alternative).toBeUndefined();
    // Which group solves it is open: the board without a drawing is the one that is told.
    const groups = ['g1', 'g2'].map((id) => episode(id, 'worked_example', ['u1']));
    const scenes = [
      { ...board([step('a', [built])]), outlineId: 'g1' },
      { ...board([step('a')]), outlineId: 'g2' },
    ];
    const entry = { unitId: 'u1', figures: [PICTURE], attempt: false, groupTitles: ['حل'] };
    const [record] = taskFigureRecords(groups, scenes as never, [entry]);
    expect([record!.outlineId, record!.alternative]).toEqual(['g2', undefined]);
  });

  it('requires both comparison figures together at a single learner stop', () => {
    const second = { ...picture('src_5_9f3ac27e.png'), id: 'other' };
    const seen = (erase: boolean) =>
      taskFigureRecords(
        plan,
        [
          board(
            [
              step('a', [picture()]),
              step('b', [...(erase ? [{ op: 'erase', ids: ['fig'] }] : []), second]),
              step('c'),
            ],
            ['a', 'b'],
          ),
        ],
        [{ unitId: 'u1', figures: [PICTURE, { ...PICTURE, id: 'src-5' }], attempt: true }],
      )[0]!.shown;
    expect(seen(true)).toBe(false);
    expect(seen(false)).toBe(true);
  });
  it('for a check, during a turn of the learner', () => {
    const erase = { op: 'erase', ids: ['fig'] };
    const asked = [step('intro'), step('ask', [picture()]), step('solve')];
    expect(of(true, [board(asked, ['ask'])])).toEqual([
      { unitId: 'u1', outlineId: 'task', attempt: true, shown: true, turn: true },
    ]);
    // A stop the engine put before the question does not hide the real one after it.
    expect(shown(true, board(asked, ['intro', 'ask']))).toBe(true);
    // Shown with the solution only, or taken away before the learner thinks.
    expect(shown(true, board(asked, ['intro']))).toBe(false);
    expect(
      shown(
        true,
        board([step('ask', [picture()]), step('think', [erase]), step('solve')], ['think']),
      ),
    ).toBe(false);
  });

  it('and says so when a check has no turn to judge', () => {
    // The missing stop is a finding of its own: here only the board is read.
    expect(of(true, [board([step('ask', [picture()]), step('solve')])])).toEqual([
      { unitId: 'u1', outlineId: 'task', attempt: true, shown: true, turn: false },
    ]);
  });

  it('or not at all, when the episode or its board is not there', () => {
    expect(of(false, [])).toMatchObject([{ outlineId: 'task', shown: false }]);
    expect(of(false, [], [])).toMatchObject([{ outlineId: null, shown: false }]);
    expect(of(false, [], plan, new Set(['task']))).toEqual([]);
  });

  describe('for a question of a group', () => {
    const group = (id: string, title: string) => episode(id, 'worked_example', ['u1'], { title });
    const entry = (title: string): TaskFigureEntry => ({
      unitId: 'u1',
      figures: [PICTURE],
      attempt: false,
      groupTitles: [title],
    });
    /** Two groups of one unit: which boards show the picture, and what is said of the first. */
    const read = (
      [first, second]: [string, string],
      shows: [boolean, boolean],
      entries = [entry('حل التمارين ١–٣')],
    ) => {
      const scenes = shows.map((isShown, index) => ({
        ...board([step('a', isShown ? [picture()] : [])]),
        outlineId: `g${index + 1}`,
      }));
      const [record] = taskFigureRecords(
        [group('g1', first), group('g2', second)],
        scenes as never,
        entries,
      );
      return [record!.outlineId, record!.shown, record!.uncertain === true];
    };

    it.each([
      'حل التمارين ١–٣',
      'حل التمارين ١-٣',
      'حل التمارين 1–3',
      'حل التمارين 1 — 3 ',
      'حلّ التمارين ١-٣',
    ])('is read on the board of its one group, titled «%s»', (title) => {
      expect(read([title, 'حل التمارين ٤–٦'], [true, false])).toEqual(['g1', true, false]);
      // The picture on the other group's board hides nothing.
      expect(read([title, 'حل التمارين ٤–٦'], [false, true])).toEqual(['g1', false, false]);
    });

    it('is found by leaving out the groups other questions name', () => {
      const both = [entry('حل التمارين ١–٣'), entry('حل التمارين ٤–٦')];
      expect(read(['مجموعة أولى', 'حل التمارين ٤-٦'], [false, true], both)).toEqual([
        'g1',
        false,
        false,
      ]);
    });

    it('is not called shown while nothing says which group it is', () => {
      const titles: [string, string] = ['مجموعة أولى', 'مجموعة ثانية'];
      expect(read(titles, [false, true])).toEqual(['g1', false, true]);
      expect(read(titles, [true, false])).toEqual(['g2', false, true]);
      // On every board it may be, it is there whichever it is.
      expect(read(titles, [true, true])).toEqual(['g1', true, false]);
      // A title one number off names another group, not this one.
      expect(read(['حل التمارين ١–٤', 'حل التمارين ٥–٦'], [false, true])).toEqual([
        'g1',
        false,
        true,
      ]);
    });
  });
});
