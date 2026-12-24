/**
 * Which picture a mathematics Planner V3 task cannot be read without, and what proves that a
 * picture of its unit is that task's own.
 *
 * How many pictures a unit has proves nothing. One of three things does: its own label or
 * caption names the task; its own source block stands strictly among the blocks of the task;
 * or the unit prints one task, holds one figure tied to no other unit, and nothing else in it
 * can claim that figure. Anything else is not proved, and the caller refuses it.
 */
import { exerciseQuestionText } from '@/lib/server/teaching-package/attempt-quizzes';
import { withoutMathMarks } from '@/lib/server/teaching-package/check-quiz-keys';
import { checkItemLabels } from '@/lib/server/teaching-package/hidden-step-types';
import { arabicNumberWords } from '@/lib/server/teaching-package/guide-answer-compare';
import type { KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import {
  boardAfter,
  boardSteps,
  checkEpisodes,
  episodeOf,
  episodesOf,
  isFigure,
  stopsOf,
  type BoardStep,
  type HeldAction,
  type SourceFigure,
} from '@/lib/server/teaching-package/math-planner-board';
import {
  checkHeadingsOf,
  folded,
  labelPattern,
  printedNumberOf,
  printedNumbersIn,
  printedQuestionOf,
  restored,
  taskSpanOf,
  westernDigits,
  withValuesGuarded,
  type PrintedItem,
} from '@/lib/server/teaching-package/math-planner-items';
import { hasTaskMarker } from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type { SceneOutline } from '@/lib/types/generation';

/** A figure the planning request really attaches, or one it could not. */
export interface AssessmentFigure {
  id: string;
  /** The picture's own bytes. */
  sha256?: string;
  sourceContentUnitIds?: readonly string[];
  /** The source blocks that carry it: where on the page it stands. */
  sourceBlockIds?: readonly string[];
  figureLabel?: string;
  caption?: string;
}

// ── What a task needs ───────────────────────────────────────────────────────────────

// Every pattern here reads folded text.
/** «الشكل», «للشكلين», «الصورة», «المخطط»: the page's own word for a picture, or a topic. */
const PICTURE =
  '(?:ال|لل)(?:شكل(?:ين|ان)?|اشكال|صور(?:ه|تين|تان)?|رسم(?:ين|ان)?|مخطط(?:ين|ان|ات)?|خ(?:ريط|ارط)(?:ه|تين|تان))';
/** What points at a printed one. */
const POINTING =
  '(?:ال(?:مجاور|اتي|تالي|سابق|مقابل|مبين|موضح|ظاهر|معطي|مرسوم|مرفق|ملون|مظلل|مرقم|ممثل)(?:ه|ان|ين|تان|تين)?|ادناه|اعلاه|امامك)(?!\\p{L})';
/** An adjective of kind or form: «القياسي», «العلمية», «الشجري». «الثاني» and «الزاوية» are none. */
const KIND =
  '(?:ال(?!ثاني|زاوي|قضي|تالي|اتي|معطي)(?:\\p{L}+(?:ي|يه|يان|يين|يات)|عام(?:ه)?|مختصر(?:ه)?|مبسط(?:ه)?|منتظم(?:ه)?|مركب(?:ه)?|متشابه(?:ه)?|متطابق(?:ه)?|متماثل(?:ه)?|مغلق(?:ه)?|مفتوح(?:ه)?|مكافي(?:ه)?|موسع(?:ه)?))(?!\\p{L})';
/** Words that lead to a picture: «من الرسم البياني», «استعمل الرسم البياني». */
const LEADS = '(?:في|من|علي|الي|استعمل|استخدم|يبين|يوضح|يمثل|يظهر|تامل|لاحظ)';
/**
 * What names a picture and points at none. Each is taken out of the text before a cue is looked
 * for, so a real pointer in the same sentence stays.
 */
const TOPICS: readonly RegExp[] = [
  // «على الصورة y = mx + b», «بالشكل: D = R»: a form of writing.
  /(?<!\p{L})(?:علي ال|بال)(?:صوره|شكل)\s*(?:(?:الاتيه|التاليه|الاتي|التالي)\s*)?:?\s*(?!\\(?:angle|triangle|overline))(?=[(\\{]?\s*[A-Za-z\d\\])/gu,
  // «الرسم البياني» is a picture when something leads to it, and it is not an equation's own.
  new RegExp(
    `(?<!(?<!\\p{L})${LEADS}\\s+)(?:ال|لل)رسم البياني(?!\\s+${POINTING})|(?:ال|لل)رسم البياني(?=\\s+لل?(?:داله|دوال|معادل|متباين|مستقيم|علاق|نظام))`,
    'gu',
  ),
  // «الشكل القياسي», «الأشكال الرباعية». «الشكل الرباعي المجاور» points, and what is read «من
  // المخطط السهمي» is there to be read.
  new RegExp(
    `(?<!(?<!\\p{L})من\\s+(?=المخطط))${PICTURE}\\s+(?!${POINTING}|البياني)${KIND}(?!\\s+${POINTING})`,
    'gu',
  ),
  // «الشكل الذي رؤوسه …», «الصورة الناتجة عن …», «الشكل نفسه».
  new RegExp(
    `${PICTURE}(?:\\s+[A-Z]+)?\\s+(?:(?:الذي|التي)(?!\\s+(?:امامك|يظهر|تظهر|تراه|تراها))|الناتج\\p{L}*|نفس\\p{L}*)`,
    'gu',
  ),
  // «مربعة الشكل», «نفس الشكل», «مقياس الرسم».
  /(?<!\p{L})[وفبلك]?(?:(?:مربع|مستطيل|دائري|مثلث|بيضاوي|كروي|اسطواني|هرمي|مخروطي|مكعب|خماسي|سداسي|ثماني)\p{L}*|نفس)\s+الشكل|(?<!\p{L})[وفبلك]?(?:مقياس|ادوات|ورق\p{L}*)\s+الرسم/gu,
  // The side beside an angle, and the angle beside another.
  /(?<!\p{L})[وفبلك]?(?:ال)?(?:ضلع|زاوي(?:ه|تين|تان)|زوايا|راس)\s+(?:غير\s+)?المجاور\p{L}*/gu,
  // A distance on a map, unless the map is pointed at.
  new RegExp(`(?:ال|لل)خ(?:ريط|ارط)ه(?!\\s+${POINTING})`, 'gu'),
  // «الممثلة بالأزواج», «الممثل في الجدول».
  /الممثل\p{L}*\s+(?:ب(?!يان|ال(?:شكل|رسم|صوره|مخطط|تمثيل))|في (?:ال)?جدول)/gu,
];
/** The image a transformation makes. */
const TRANSFORMS = /(?<!\p{L})(?:ال|ب|بال)?(?:انعكاس|دوران|انسحاب|ازاح|تمدد|تحويل)/u;
const IMAGE_OF = new RegExp(
  `(?<!(?<!\\p{L})(?:في|من|الي|تامل)\\s+)(?:ال|لل)صوره(?!\\s+${POINTING})`,
  'gu',
);
/** A figure the text itself tells of, and «الشكل» that comes back to it. */
const TOLD_FIGURE = /(?<!\p{L})(?:شكلا|شكل\s+(?:\p{L}+ي|منتظم|مركب|مغلق))(?!\p{L})/u;
const THAT_FIGURE = new RegExp(`(?:ال|لل)شكل(?!\\s+(?:${POINTING}|\\(?\\d))`, 'gu');

/** The words that send the reader to a picture. */
const FIGURE_CUE = new RegExp(
  `${PICTURE}|المجاور|الممثل|المرقم|المظلل|التمثيل البياني (?:الاتي|التالي|ادناه|اعلاه)|(?:مما|فيما) ياتي\\s+(?:هو\\s+)?التمثيل البياني|(?<!\\p{L})كل (?:شكل|رسم|صوره)(?!\\p{L})|(?:مثلث|مضلع|مستطيل|مربع|دائر|مجسم|منشور|مستقيم|زاوي|نمط)\\p{L}*\\s+(?:ادناه|اعلاه|المبين(?:ه|ين|ان|تين|تان)?(?=\\s*(?:[.،؛:؟?!]|$)))|المبين\\p{L}*\\s+علي الشبك`,
  'u',
);
/** Things listed to look at, «المثلثات الآتية», when nothing else is said of them. */
const LISTED_FIGURES =
  /(?:المثلثات|المضلعات|المجسمات)\s+(?:الاتيه|التاليه)|(?<!\p{L})كل (?:مثلث|مضلع)(?!\p{L})/u;
const ITEM_LABELS =
  /^\s*\(?\d+\s*[A-H]?\s*\)?(?=\s|$)|المثال(?:ان|ين)?\s*\d+(?:\s*[,،و-]\s*\d+)*/gmu;
/** «محيط الشكل الرباعي», «قيمة x في الشكل الرباعي»: whatever its kind, it has to be seen. */
const MEASURED =
  /(?:محيط|مساحه|حجم|زوايا|اضلاع|ارتفاع)\s+الشكل|(?:قيمه|قياس|طول)\s[^.؟?\n]*في الشكل/u;

/** Folded text without what only sounds like a picture. */
function pointersIn(text: string): string {
  let plain = folded(withoutMathMarks(text));
  if (TRANSFORMS.test(plain)) plain = plain.replace(IMAGE_OF, ' ');
  const told = TOLD_FIGURE.exec(plain);
  if (told) plain = plain.slice(0, told.index) + plain.slice(told.index).replace(THAT_FIGURE, ' ');
  // A sentence that asks for a measure of «الشكل» and gives none itself.
  const isMeasured = plain
    .split(/(?<=[؟?\n]|\.(?!\d))/u)
    .some((one) => MEASURED.test(one) && !/[\d=]/u.test(one.replace(ITEM_LABELS, ' ')));
  return isMeasured ? plain : TOPICS.reduce((read, topic) => read.replace(topic, ' '), plain);
}
const sendsToPicture = (plain: string) =>
  FIGURE_CUE.test(plain) ||
  (LISTED_FIGURES.test(plain) && !/\d/u.test(plain.replace(ITEM_LABELS, ' ')));
/** An angle named by a number is named on a picture only. */
const NUMBERED_ANGLE = /(?:\\angle|∠|زاوي(?:ه|تان|تين))\s*\{?\s*(\d+)/u;
const NAMED_FIGURE = /\\(?:triangle|angle|overline|overleftrightarrow|overrightarrow)|[△∠]/u;
const REFERENCE_NUMBER =
  /(?:النظري(?:ه|تين|تان)|نظري(?:ه|تي)|الدرس|المثال|السؤال|المسلمه)\s*[\d.\-–]+/gu;
const A_GIVEN = /\d|[=≅≈<>≤≥⊥]|\\(?:cong|parallel|perp|sim)|اذا|المعطيات|حيث/u;

const ANGLE = String.raw`(?:\\angle|∠)\s*\{?\s*(\d+)\s*\}?`;
/** Two numbered angles a text ties by its own words: «∠3 و ∠4 متقابلتان بالرأس», «∠4 ≅ ∠7». */
const TIED_ANGLES = new RegExp(
  `${ANGLE}\\s*(?:(?:و|،|,)\\s*${ANGLE}\\s*(?:زاويت(?:ان|ين)\\s+)?(?:متقابلت|متكاملت|متتامت|متطابقت|متجاورت(?:ان|ين)\\s+علي مستقيم)|(?:\\\\cong|≅)\\s*${ANGLE})`,
  'gu',
);
/** Where a text stops giving and starts asking or concluding. */
const ASKS_OR_CONCLUDES = /(?<!\p{L})(?:ف?اوجد|اثبت|برهن|بين ان|المطلوب|فان|فما|ما)(?!\p{L})/u;

/** Whether a numbered angle of the text is tied to no other by what the text itself gives. */
function leavesAnAngleOpen(plain: string): boolean {
  if (!NUMBERED_ANGLE.test(plain)) return false;
  const turn = plain.search(ASKS_OR_CONCLUDES);
  const given = turn < 0 ? plain : plain.slice(0, turn);
  const tied = new Set(
    [...given.matchAll(TIED_ANGLES)].flatMap((match) => match.slice(1).filter(Boolean)),
  );
  return [...plain.matchAll(new RegExp(NUMBERED_ANGLE, 'gu'))].some(
    ([, number]) => !tied.has(number!),
  );
}

/** «قيمة x.», «أوجد قيمة كل من x, y»: a value asked for, and nothing it could come from. */
const GIVES_NOTHING =
  /^[^\p{L}\p{N}]*(?:ف?(?:اوجد|احسب)\s+)?قيمه\s+(?:كل(?:ا)?\s+من\s+)?[a-z](?:\s*(?:,|،|و)\s*[a-z])*\s*[.؟?]?\s*$/u;

// ── A pointer whose referent the text may give ──────────────────────────────────────

const ENDING = '(?:ه|ين|ان|تين|تان|ات)?(?!\\p{L})';
const THE = '(?<!\\p{L})[وف]?(?:ال|بال|كال|لل)';
/** «النقطة», «للمستقيم», «بالقطعة المستقيمة», «المستقيم m»: a definite thing that can be drawn. */
const DRAWN_THING = `${THE}(?:نقط|نقاط|راس|رؤوس|خط|خطوط|مستقيم|منحني|قطع|ضلع|اضلاع|زاوي|زوايا|شعاع|سهم|اسهم|متجه|قوس|وتر|قطر|مثلث|مضلع|مربع|مستطيل|معين|دائر|دوائر|قطاع|منطق|مناطق|جزء|اجزاء|مجسم|منشور|هرم|مخروط|اسطوان|مكعب|عمود|اعمده|تمثيل|شبك|جدول)${ENDING}(?:\\s+(?:المستقيم(?:ه|ين|تين)?|البياني(?:ه|ين)?|[A-Za-z]{1,3}|\\\\\\w+\\s*\\{[^{}]*\\}))?\\s+`;
const COLOURS = [
  'احمر|حمرا[ءو]',
  'ازرق|زرقا[ءو]',
  'اخضر|خضرا[ءو]',
  'اصفر|صفرا[ءو]',
  'اسود|سودا[ءو]',
  'برتقالي',
  'بنفسجي',
  'وردي',
  'رمادي',
];
const COLOUR = `(?:${COLOURS.join('|')})\\p{L}*`;
const IN_COLOUR = `(?:باللون\\p{L}*|بلون|بال${COLOUR})`;
const IN_FRONT = '(?:امامك|ادناه|اعلاه)(?!\\p{L})';
const ENDS = '(?=\\s*(?:[.,،؛:؟?!)\\n]|$))';
/**
 * What only an eye can follow. The thing comes first: «العدد الموضح» and «الكرة الحمراء» point at
 * nothing drawn. «المرسوم في نصف دائرة» and «المبيّن أطواله» go on in words, and point at none.
 */
const LOOKS_AT: readonly RegExp[] = [
  // «النقطة الملوّنة», «السهم الأزرق», «المستقيم الذي لونه أحمر». A coloured cube is a die.
  new RegExp(
    `(?!\\S*مكعب)${DRAWN_THING}(?:ال(?:ملون|مهشر)${ENDING}|ال${COLOUR}|(?:الذي|التي)\\s+لون(?:ه|ها)(?!\\p{L})|(?:ذات|ذو|ذي)\\s+اللون)`,
    'u',
  ),
  // «المضلع المرسوم أمامك», «التمثيل الموضّح.», «النقطة المبينة على الشبكة».
  new RegExp(
    `${DRAWN_THING}ال(?:مرسوم|موضح|مبين|معروض|ظاهر)${ENDING}(?:${ENDS}|\\s+(?:${IN_COLOUR}|${IN_FRONT}|(?:علي|في)\\s+(?:ال(?:شبك|شاش|سبور|لوح|مستوي|تمثيل)|خط الاعداد)))`,
    'u',
  ),
  // «النقطة المشار إليها بسهم», «الضلع المميّز باللون الأحمر».
  new RegExp(
    `${DRAWN_THING}ال(?:مميز|محدد|معلم|مشار|مؤشر)${ENDING}\\s+(?:(?:الي|علي)(?:ه|ها|هما)\\s+)?(?:${IN_COLOUR}|بعلامه|بسهم|بنجمه)`,
    'u',
  ),
  new RegExp(`${DRAWN_THING}(?:(?:الذي|التي)\\s+)?${IN_FRONT}`, 'u'),
  new RegExp(
    `(?<!\\p{L})امامك\\s+(?:مثلث|مضلع|مربع|مستطيل|دائره|مجسم|تمثيل|شبكه|جدول|مخطط|مستقيم|شكل|رسم|صوره)`,
    'u',
  ),
  // Only a picture stands opposite: «الضلع المقابل» and «الزاوية المقابلة» are of a triangle.
  new RegExp(
    `${THE}(?:تمثيل|رسم|مخطط|جدول|منحني|شبك)${ENDING}(?:\\s+البياني)?\\s+المقابل${ENDING}`,
    'u',
  ),
  new RegExp(
    `(?<!\\p{L})كما (?:هو|هي) (?:موضح|مبين|ظاهر|مرسوم)ه?(?!\\p{L})(?:${ENDS}|\\s+${IN_FRONT})`,
    'u',
  ),
  // A value read off a graph or a table. «ما فائدة التمثيل البياني؟» reads none.
  new RegExp(
    `(?<=(?<!\\p{L})(?:اوجد|احسب|اقرا|قدر|حدد|استنتج|اكتب)(?!\\p{L})[^.؟?\\n]*\\s)(?:(?:من|باستعمال|باستخدام)\\s+التمثيل(?:\\s+البياني)?|من\\s+الجدول)${ENDS}`,
    'u',
  ),
];
const ITS_NAMES = '(?:\\s+[A-Z](?:\\s*[,،و]\\s*[A-Z])*)?';
/** What names a place on a picture: only a printed place answers it, never a stray number. */
const LOOKS_AT_A_PLACE: readonly RegExp[] = [
  // «النقطة التي يمثلها السهم», «يشير إليها السهم». A vector is no pointer.
  /(?:يمثل|يحدد|يبين|يوضح)(?:ه|ها|هما)\s+ال(?:سهم|اسهم)|يشير\s+(?:الي(?:ه|ها|هما)\s+)?السهم/u,
  // «ما العدد الذي تمثله النقطة A على خط الأعداد؟». One told in words («التي تبعد 3 …») is given.
  new RegExp(
    `(?:العدد|الاعداد|الكسر|القيمه)\\s+(?:(?:الذي|التي)\\s+)?[يت]مثل\\p{L}*\\s+ال(?:نقط|نقاط|حرف|حروف)\\p{L}*${ITS_NAMES}\\s+علي\\s+خط\\s+الاعداد`,
    'u',
  ),
  // «ما إحداثيات النقطة P على الشبكة؟»
  new RegExp(
    `احداثي\\p{L}*\\s+(?:كل\\s+من\\s+)?ال(?:نقط|نقاط|راس|رؤوس)\\p{L}*${ITS_NAMES}\\s+(?:علي|في)\\s+(?:ال)?(?:شبك|مستوي)`,
    'u',
  ),
];
const ASKS_A_PLACE =
  /(?<!\p{L})(?<!المستوي\s+)(?:ال)?احداثي|(?<!\p{L})(?:ما|اي|حدد|سم|اوجد|اقرا)\s+(?:(?:هما|هي)\s+)?(?:ال)?(?:نقط|نقاط)/u;
/** A point, a relation, or «عند 5». */
const PRINTED_PLACE =
  /\([^()]*\d[^()]*[,،؛;][^()]*\d[^()]*\)|[=<>≤≥]|\\(?:leq?|geq?)(?![a-z])|عند\s+(?:العدد\s+)?-?\d/u;
/** The points a question offers to choose from say nothing of which one it is. */
const CHOICES_OF_A_PLACE = /((?<!\p{L})اي\s[^:؟?\n]*)[\s\S]*$/u;
/** A place found from others that are given. */
const FOUND_FROM_OTHERS = /منتصف|صوره|انعكاس|انسحاب|دوران|تمدد|تبعد|تقاطع/u;
const MEASURED_SIZE = /(?<!\p{L})(?:ال)?(?:محيط|مساح|حجم)/u;
/** One length is not enough for these, unless the text ties the others to it. */
const HAS_SEVERAL_LENGTHS = /مستطيل|مثلث|مضلع|منطق|مناطق|جزء|اجزاء|مجسم|منشور/u;
const TIES_LENGTHS = /منتظم|متطابق|متساوي|ضعف|امثال|نسبه|نصف|يزيد|يقل/u;
const ROUNDING = /(?:لاقرب|الي اقرب)\s+\S+(?:\s+من\s+\S+)?/gu;
const RELATION_SIGN = /[=≅≈<>≤≥⊥]|\\(?:cong|parallel|perp|sim|leq?|geq?)(?![a-z])/u;
/** «ارسم مثلثًا … ثم …», «مثّلها بيانيًّا …»: what comes after is of the learner's own drawing. */
const DRAWN_BY_THE_LEARNER =
  /(?<!\p{L})[وف]?(?:(?:ارسم|انشئ|كون|صمم)\s+(?!ال)\p{L}+(?:ا|ين|ه(?!\s+ال))(?!\p{L})[^\n]*?(?:[.،؛\n]|\sثم\s)|مثل(?:ه|ها|هما)?\s[^.؟?\n]*بيانيا)/u;
/** The printed solution of an example gives nothing: it is what has to be found. */
const SOLUTION_HEADING = /\n\s*(?:الحل|حل)\s*(?:[:：]|\n)/u;
/** «أوجد محيط المضلع.», «أوجد إحداثيات النقطة P.»: the whole task, and nothing it could come from. */
const MEASURES_NOTHING_GIVEN =
  /^[^\p{L}\p{N}]*ف?(?:اوجد|جد|احسب)\s+(?:(?:محيط|مساحه|حجم)\s+ال(?:مثلث|مضلع|مربع|مستطيل|معين|دائره|قطاع|منطقه|مجسم|منشور|هرم|مخروط|اسطوانه|مكعب|كره)|احداثي\p{L}*\s+النقطه)(?:\s+[A-Za-z]{1,5})?\s*[.؟?!]?\s*$/u;

/** The titles and labels a page prints round a task, in the order that leaves none behind. */
const TITLES_AND_LABELS: readonly RegExp[] = [
  // «مثال 3», «المثالان 2, 3», «3 مثال».
  /(?<!\p{L})(?:ال)?مثال(?:ان|ين)?\s*\d+(?:\s*[,،و-]\s*\d+)*|^\s*\d+\s*مثال(?!\p{L})/gmu,
  /(?<!\p{L})تحقق من فهمك(?!\p{L})\s*[:.]?/gu,
  // «3)», «(3)», «(3 », «3. » where a line opens. «(2, 3)» is a point.
  /^[\s✓✔]*(?:\(\s*\d{1,3}\s?[A-H]?(?:\s*\)|(?=\s)(?!\s*[,،؛;]))|\d{1,3}\s?[A-H]?\s*(?:\)|\.(?=\s)))/gmu,
  // «… (6» where it ends, as a page read from right to left prints it.
  /(?<=\s)\(\s*\d{1,3}\s?[A-H]?\s*\)?\s*$/gmu,
];
const withoutLabels = (task: string) =>
  TITLES_AND_LABELS.reduce((left, label) => left.replace(label, ' '), task);
/** «نصف قطر» and «ربع دائرة» name a length and a shape, and say no number. */
const HALF_OF_A_CIRCLE = /(?:نصف|ربع)\p{L}*\s+(?:ال)?(?:قطر|دائر)\p{L}*/gu;

/** How many numbers a task prints, in figures or in words, its labels and its rounding aside. */
function numbersGiven(task: string): number {
  const read = withoutLabels(task).replace(REFERENCE_NUMBER, ' ').replace(ROUNDING, ' ');
  const inFigures = read.match(/\d+(?:\.\d+)?/gu) ?? [];
  const words = read.replace(/\d+/gu, ' ').replace(HALF_OF_A_CIRCLE, ' ');
  return inFigures.length + arabicNumberWords(words).length;
}

/** «النقطة الزرقاء (1, 2). ما إحداثيا النقطة الحمراء؟»: the place printed is another one's. */
function isOfAnotherColour(task: string): boolean {
  const parts = task.split(/[؟?\n؛]|،(?!\s*-?\d)|\.(?!\d)/u);
  const at = parts.findIndex((part) => ASKS_A_PLACE.test(part));
  const asking = parts[at] ?? '';
  if (FOUND_FROM_OTHERS.test(asking) || PRINTED_PLACE.test(asking)) return false;
  const rest = parts.filter((_, index) => index !== at).join('\n');
  const coloursOf = (text: string) =>
    COLOURS.filter((colour) => new RegExp(colour, 'u').test(text));
  const [asked, told] = [coloursOf(asking), coloursOf(rest)];
  return asked.length > 0 && told.length > 0 && !asked.some((colour) => told.includes(colour));
}

/** Whether the text prints what the thing it points at is asked for. */
function givesWhatIsAsked(task: string, isPlace: boolean): boolean {
  if (isPlace || ASKS_A_PLACE.test(task)) {
    const given = isPlace ? task.replace(CHOICES_OF_A_PLACE, '$1') : task;
    // Four numbers and more are a printed table.
    return (PRINTED_PLACE.test(given) || numbersGiven(given) >= 4) && !isOfAnotherColour(given);
  }
  if (!MEASURED_SIZE.test(task)) return RELATION_SIGN.test(task) || numbersGiven(task) > 0;
  const read = task.replace(ROUNDING, ' ');
  const needed = HAS_SEVERAL_LENGTHS.test(read) && !TIES_LENGTHS.test(read) ? 2 : 1;
  return numbersGiven(task) >= needed;
}

/** «التمثيل الآتي», «التمثيلين البيانيين الآتيين» (also misprinted «الآتين»), «الجداول التالية». */
const REPRESENTATION = new RegExp(
  `${THE}(?:تمثيل|رسوم|منحني|شبك|(جدول|جداول))${ENDING}(?:\\s+البياني${ENDING})?\\s+ال(?:(?:اتي|تالي)${ENDING}|اتين(?!\\p{L}))`,
  'u',
);
/** A table of words after its pointer: «الجدول الآتي: …», «الاسم | العمر». */
const PRINTED_CELLS = /:\s*\S|\|/u;
/** The parser's English description of a picture: the learner never reads it. */
const isDescription = (line: string) =>
  !/[\u0621-\u064A]/u.test(line) &&
  (line.replace(/\\[a-z]+/giu, ' ').match(/(?<!\p{L})[a-z]{3,}(?!\p{L})/giu) ?? []).length >= 5;

/** «أوجد قياس الزاوية ABC», «ما طول الضلع AB؟»: the word for what \angle and \overline sign. */
const ASKS_A_NAMED_PART =
  /(?<!\p{L})ف?(?:اوجد|جد|احسب|حدد|ما|كم)\s+(?:(قياس)\s+(?:ال)?زاوي(?:ه|تين)|طول\s+(?:ال)?(?:ضلع|قطعه(?:\s+المستقيمه)?|وتر))\s+[A-Z]{1,3}(?![A-Za-z])/u;
/** Words that settle an angle with no number, and the few that settle a length. */
const SETTLES_AN_ANGLE =
  /متطابق|متساوي|يساوي|منتظم|قائم|مربع|مستطيل|متعامد|عمودي|ينصف|منصف|متتام|متكامل|متقابل|متناظر|متواز|يوازي|ضعف|امثال/u;
const SETTLES_A_LENGTH = /يساوي|ضعف|امثال/u;
const LEARNER_DRAWS = /(?<!\p{L})[وف]?(?:ارسم|انشئ)(?!\p{L})/u;

/** Whether it asks for a named angle or side, and prints nothing that could give it. */
function asksOfNothingGiven(task: string): boolean {
  const read = task
    .split('\n')
    .filter((line) => !isDescription(line))
    .map((line) => withoutLabels(line).replace(REFERENCE_NUMBER, ' ').replace(ROUNDING, ' '))
    .join('\n');
  const asked = ASKS_A_NAMED_PART.exec(read);
  if (!asked || LEARNER_DRAWS.test(read.slice(0, asked.index))) return false;
  const settles = asked[1] ? SETTLES_AN_ANGLE : SETTLES_A_LENGTH;
  return !A_GIVEN.test(read) && numbersGiven(read) === 0 && !settles.test(read);
}

/** What stands before the representations a task has to choose from: «أيّ», «أيّ جدول من», «ما». */
const CHOOSES =
  /(?<!\p{L})[وفب]?(?:(اي(?:ه|ا)?)|ما(?:\s+(?:هو|هي))?)(?:(?:\s+(?:ال)?(?:تمثيل|رسم|منحني|جدول|واحد)(?:ه)?(?:\s+(?:ال)?بياني)?)?\s+من)?\s+$/u;
const QUESTION_END = /[؟?:\n]|\.(?!\d)/u;
const ORDERED_PAIR = /\([^(),،;؛]+[,،;؛][^(),،;؛]+\)/gu;

/**
 * Whether the representations to choose from are printed themselves, after the question: ordered
 * pairs for two of them, or cells. An equation there is what they are matched with.
 */
function printsTheChoices(after: string, isTable: boolean): boolean {
  const end = after.search(QUESTION_END);
  const choices = (end < 0 ? '' : after.slice(end))
    .split('\n')
    .filter((line) => !RELATION_SIGN.test(line))
    .join('\n');
  return (
    (choices.match(ORDERED_PAIR) ?? []).length >= 2 ||
    numbersGiven(choices) >= 4 ||
    (isTable && PRINTED_CELLS.test(choices))
  );
}

/**
 * Whether it points at a representation, and neither its data nor its equation is printed. To
 * choose among several, a printed equation is not enough: they have to be seen.
 */
function pointsAtUnprinted(task: string): boolean {
  const printed = task
    .split('\n')
    .filter((line) => !isDescription(line))
    .join('\n');
  const found = REPRESENTATION.exec(printed);
  if (!found || DRAWN_BY_THE_LEARNER.test(printed.slice(0, found.index))) return false;
  const after = printed.slice(found.index + found[0].length);
  const chooses = CHOOSES.exec(printed.slice(0, found.index));
  if (chooses && (chooses[1] || /^[^؟?\n]*(?<!\p{L})(?:الذي|التي)(?!\p{L})/u.test(after)))
    return !printsTheChoices(after, found[1] !== undefined);
  return !(found[1] && PRINTED_CELLS.test(after)) && !givesWhatIsAsked(printed, false);
}

/** Whether the task points at something drawn, or measures it, and prints nothing to do it with. */
function isLeftToPicture(plain: string): boolean {
  const task = plain.split(SOLUTION_HEADING)[0]!;
  if (MEASURES_NOTHING_GIVEN.test(withoutLabels(task))) return true;
  if (asksOfNothingGiven(task) || pointsAtUnprinted(task)) return true;
  const given = withoutLabels(task).replace(REFERENCE_NUMBER, ' ');
  if (
    MEASURED_SIZE.test(given) &&
    /مستطيل/u.test(given) &&
    /مرسوم|مظلل|ملون/u.test(given) &&
    !TIES_LENGTHS.test(given) &&
    numbersGiven(given) < 2
  )
    return true;
  if (
    /احداثي/u.test(given) &&
    /نجم|علامه|رمز|دائره|ايقونه/u.test(given) &&
    !givesWhatIsAsked(given, true)
  )
    return true;
  if (
    /ميل/u.test(given) &&
    /منقط|متقطع|متصل|الجدول/u.test(given) &&
    !RELATION_SIGN.test(given) &&
    numbersGiven(given) < 4
  )
    return true;
  const firstOf = (pointers: readonly RegExp[]) =>
    Math.min(...pointers.map((one) => task.search(one)).filter((at) => at >= 0));
  const place = firstOf(LOOKS_AT_A_PLACE);
  const first = Math.min(place, firstOf(LOOKS_AT));
  if (first === Infinity || DRAWN_BY_THE_LEARNER.test(task.slice(0, first))) return false;
  return !givesWhatIsAsked(task, place < Infinity);
}

/**
 * Whether the item cannot be read without a picture, by its own words or its instruction. A page's
 * own pointer («في الشكل المجاور») is enough, whatever stands beside it. Any other pointer is
 * weighed against what the text gives.
 */
export function needsFigure(text: string): boolean {
  const plain = pointersIn(text);
  if (sendsToPicture(plain) || GIVES_NOTHING.test(plain) || isLeftToPicture(plain)) return true;
  if (NUMBERED_ANGLE.test(plain)) return leavesAnAngleOpen(plain);
  // «اكتب زوايا \triangle ABC مرتبة …»: a named figure of which nothing is given.
  return NAMED_FIGURE.test(plain) && !A_GIVEN.test(plain.replace(REFERENCE_NUMBER, ' '));
}

/** Whether a text names a drawn thing at all, so that a figure beside it may be its own. */
function speaksOfFigure(text: string): boolean {
  const plain = pointersIn(text);
  return NUMBERED_ANGLE.test(plain)
    ? sendsToPicture(plain) || leavesAnAngleOpen(plain)
    : sendsToPicture(plain) || NAMED_FIGURE.test(plain);
}

/** How many separate pictures the passage points at, one a line that does. */
export const figuresPointedAt = (text: string) =>
  text
    .split('\n')
    .filter((line) => /المجاور|ادناه|اعلاه|في الشكل|في الصوره/u.test(pointersIn(line))).length;

/**
 * How many pictures a passage says it has. The solution of an example comes back to its one
 * figure again and again, so there only another place on the page is another picture.
 */
function picturesNamed(text: string, kind: FigurePassage['kind']): number {
  if (kind !== 'example') return figuresPointedAt(text);
  const plain = folded(text);
  return ['المجاور', 'ادناه', 'اعلاه'].filter((place) => plain.includes(place)).length;
}

const PAIR = `${THE}(?:شكل|صورت|رسم|مخطط|تمثيل|منحني|شبكت)(?:ين|ان)(?!\\p{L})`;
/** «الشكلين المجاورين», «التمثيلين البيانيين الآتيين», «في الرسمين»: two pictures, not one. */
const POINTS_AT_A_PAIR = new RegExp(
  `${PAIR}(?:\\s+ال\\p{L}+)?\\s+(?:${POINTING}|الاتين(?!\\p{L}))|(?<!\\p{L})(?:في|تامل|لاحظ)\\s+${PAIR}`,
  'u',
);
const pointsAtAPair = (text: string) => POINTS_AT_A_PAIR.test(pointersIn(text));
/** «في كل من الشكلين الآتيين»: over several questions, one picture for each. */
const EACH_OF = /(?<!\p{L})كلا?\s+من\s+ال/u;

/** A single image can discharge both obligations only with an explicit source caption. */
function showsBoth(figure: AssessmentFigure): boolean {
  return /(?:تظهر|تضم|تشمل|تحتوي علي|تجمع|تعرض)\s+(?:الصوره\s+)?(?:الشكلين|الرسمين|التمثيلين)|(?:shows|contains) both (?:graphs|figures|diagrams)/u.test(
    folded(figure.caption ?? ''),
  );
}

function picturesNeeded(task: string, kind: FigurePassage['kind']): number {
  const named = picturesNamed(task, kind);
  return pointsAtAPair(task) ? Math.max(named, 2) : named;
}

/** A dangling instruction on the previous page applies to the short subquestions below it. */
export function pairInstruction(previous: string, next: string): string | undefined {
  const last = previous.trim().split('\n').at(-1) ?? '';
  if (!pointsAtAPair(last) || EACH_OF.test(folded(last)) || !/[:：]\s*$/u.test(last)) return;
  if (
    /^(?:المثال\s+\d+\s*)?\(?\d+[).]\s*(?:قيمه|قياس|طول|مساحه|محيط|اوجد)/u.test(folded(next).trim())
  )
    return last;
}

const BARE_LABEL = /^\(?\s*\d{1,2}\s?[A-H]?\s*\)?$/u;
/** How many items of a check print their label and nothing else: they are on pictures only. */
export function picturedItems(words: string): number {
  const lines = westernDigits(words)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const isBare = (line: string | undefined) => line !== undefined && BARE_LABEL.test(line);
  return lines.filter((line, index) => {
    const next = lines[index + 1];
    const alone = next === undefined || isBare(next);
    // Prose that asks and gives nothing is the teaching after the check, not the item's words.
    return isBare(line) && (alone || !(hasTaskMarker(next) || /[=<>+\d]/u.test(next)));
  }).length;
}

// ── The passages of a unit ──────────────────────────────────────────────────────────

/** One stretch of a unit's printed text that a figure can belong to. */
export interface FigurePassage {
  kind: 'example' | 'check' | 'question' | 'teaching';
  /** The labels it prints («3», «1A»), the example's own number for an example. */
  keys: string[];
  /** Its own words. -1 when the page does not show where they are. */
  from: number;
  to: number;
  /** The instruction it shares, and where the first question under that instruction opens. */
  shared?: { from: number; to: number; first: number };
}

/** An example's own title («مثال 2»), never the margin's reference to one («المثال 2»). */
const EXAMPLE_TITLE = /(?<!\p{L})(?:مثال\s*(\d+)|(\d+)\s*مثال)(?!\p{L})/u;
const hasWords = (text: string) => /\p{L}{2,}/u.test(text);

/** One question of a page in the words it is read with, its values in brackets whole. */
function questionTextOf(text: string, number: number): string | null {
  const own = printedQuestionOf(text, number)?.text;
  if (own !== undefined) return own;
  const read = exerciseQuestionText(withValuesGuarded(text), number, null, true);
  return read === null ? null : restored(read);
}

/** A line that prints a question's label, wherever it stands on it. */
const LABELLED = /\(\s*\d{1,3}\s*(?:\)|(?=\s)|$)|^\s*\d{1,3}\s*[).]/u;

/**
 * The words one question is read with: itself and its instruction. A page read from right to
 * left can print the label after its question, and then no reader isolates it: its own line
 * and the nearest instruction before it are read, never another question of the page.
 */
function questionWords(text: string, number: number): string {
  const read = questionTextOf(text, number);
  if (read) return read;
  const lines = westernDigits(withValuesGuarded(text)).split('\n');
  const label = new RegExp(labelPattern(String(number)), 'u');
  const at = lines.findIndex((line) => label.test(line));
  if (at < 0) return text;
  const instruction = lines
    .slice(0, at)
    .findLast((line) => line.trim() !== '' && !LABELLED.test(line) && hasTaskMarker(line));
  return restored([instruction ?? '', lines[at]!].join('\n').trim());
}

/** The questions of a stretch, each from its label to where its own words end. */
function questionPassages(
  text: string,
  start: number,
  end: number,
  numbers: readonly number[],
): FigurePassage[] {
  // Every place in it is the same: «f(9)» is no label of question 9.
  const digits = westernDigits(withValuesGuarded(text));
  const keysOf = (number: number) => [
    String(number),
    ...checkItemLabels(text.slice(start, end)).filter((label) =>
      new RegExp(`^${number}[A-H]$`, 'u').test(label),
    ),
  ];
  const unplaced = numbers.map(
    (number): FigurePassage => ({ kind: 'question', keys: keysOf(number), from: -1, to: -1 }),
  );
  // Each label opens its line, or follows an earlier one that does. A page read from right to
  // left can print it after its question: then nothing shows whose words are whose.
  const starts: number[] = [];
  let cursor = start;
  for (const [index, number] of numbers.entries()) {
    const label = new RegExp(labelPattern(String(number)), 'gu');
    label.lastIndex = cursor;
    const at = label.exec(digits)?.index ?? -1;
    if (at < 0 || at >= end) return unplaced;
    const line = digits.lastIndexOf('\n', at - 1) + 1;
    const before = digits
      .slice(Math.max(line, start), at)
      .replace(/^[^\d]*(?:مثال|الامثله|الأمثلة)[\d\s,،\-–و]*/u, '');
    const opens = !/[\p{L}\p{N}]/u.test(before) || (index > 0 && starts[index - 1]! >= line);
    const after = digits.slice(at).split('\n', 1)[0]!.replace(label, '');
    if (!opens || (line < at && after.trim() === '' && /[\p{L}\p{N}]/u.test(before)))
      return unplaced;
    starts.push(at);
    cursor = at + 1;
  }
  /** The instruction a question is read under, when it stands before its label. */
  const instructionOf = (index: number) => {
    const number = numbers[index]!;
    const read = questionTextOf(text, number);
    const first = read?.split('\n')[0];
    const from = first ? text.lastIndexOf(first, starts[index]! - 1) : -1;
    return first && from >= start && from + first.length <= starts[index]!
      ? { from, to: from + first.length }
      : null;
  };
  const instructions = numbers.map((_, index) => instructionOf(index));
  return numbers.map((number, index): FigurePassage => {
    const from = starts[index]!;
    const next = instructions[index + 1];
    const until = next && next.from > from ? next.from : (starts[index + 1] ?? end);
    const words = text.slice(from, until);
    const label = new RegExp(`^${labelPattern(String(number))}`, 'u').exec(westernDigits(words));
    const cut = label?.[0].length ?? 0;
    const span = taskSpanOf(words.slice(cut), true);
    const shared = instructions[index];
    return {
      kind: 'question',
      keys: keysOf(number),
      from,
      to: from + (span ? cut + span.end : words.trimEnd().length),
      ...(shared
        ? { shared: { ...shared, first: starts.find((at) => at > shared.from) ?? from } }
        : {}),
    };
  });
}

const distinctNumbers = (labels: readonly string[]) => [
  ...new Set(labels.map((label) => Number.parseInt(label, 10))),
];

/** One printed check from its title to the end of its task, and the teaching printed after. */
function checkPassages(text: string, from: number, start: number, end: number): FigurePassage[] {
  const words = text.slice(start, end);
  const labels = checkItemLabels(words);
  const numbers = distinctNumbers(labels);
  const teaching = (at: number): FigurePassage[] => {
    const rest = text.slice(at, end);
    const lead = rest.length - rest.trimStart().length;
    return hasWords(rest)
      ? [{ kind: 'teaching', keys: [], from: at + lead, to: at + rest.trimEnd().length }]
      : [];
  };
  if (numbers.length > 1) {
    const questions = questionPassages(text, start, end, numbers);
    const last = questions.at(-1)!.to;
    return last < 0 ? questions : [...questions, ...teaching(last)];
  }
  // A check printed on pictures ends with its last label, not with a picture's description.
  const labelled = [...westernDigits(words).matchAll(/[^\n]+/gu)].filter(([line]) =>
    BARE_LABEL.test(line.trim()),
  );
  const last = picturedItems(words) > 0 ? labelled.at(-1) : undefined;
  const span = last ? { end: last.index + last[0].trimEnd().length } : taskSpanOf(words);
  const to = span ? start + span.end : start + words.trimEnd().length;
  return [
    { kind: 'check', keys: [...new Set([...numbers.map(String), ...labels])], from, to },
    ...teaching(to),
  ];
}

/**
 * The passages of a unit. `kind` is how the lesson uses it: a check, a page of numbered
 * questions, or anything read as one whole (an example, a supporting task), whose own steps
 * may be numbered too. A check printed inside such a unit is a passage of its own. `numbers`
 * are the page's questions when the caller has already read them.
 */
export function figurePassages(
  text: string,
  kind: 'example' | 'check' | 'exercise',
  numbers: readonly number[] = kind === 'exercise' ? printedNumbersIn(text) : [],
): FigurePassage[] {
  const headings = checkHeadingsOf(text);
  if (kind === 'exercise') {
    // RTL pages sometimes have no readable line-start numbers. An explicit
    // example reference followed by a numbered task is still local evidence.
    // Keep the unrelated spans separate: they cannot borrow this task's figure.
    if (!numbers.length) {
      const markers = [
        ...westernDigits(text).matchAll(
          /^(?:ال)?مثال[ \t]+\d{1,3}[ \t]+\((\d{1,3})\)[ \t]+(?=\p{L})/gmu,
        ),
      ];
      if (markers.length === 1) {
        const marker = markers[0]!;
        const key = String(Number(marker[1]));
        const from = marker.index;
        const after = from + marker[0].length;
        const next = text.slice(after).search(/^(?:ال)?مثال[ \t]+[0-9٠-٩]{1,3}(?=\s|$)/mu);
        const to = next < 0 ? text.length : after + next;
        const local = text.slice(after, to);
        if (
          Number(key) > 0 &&
          needsFigure(local) &&
          printedQuestionOf(text, Number(key)) &&
          !needsFigure(text.slice(0, from)) &&
          !needsFigure(text.slice(to)) &&
          [...westernDigits(text).matchAll(new RegExp(labelPattern(key), 'gu'))].length === 1
        ) {
          return [
            ...(from > 0 ? [{ kind: 'question' as const, keys: [], from: 0, to: from }] : []),
            { kind: 'question', keys: [key], from, to },
            ...(to < text.length
              ? [{ kind: 'question' as const, keys: [], from: to, to: text.length }]
              : []),
          ];
        }
      }
    }
    return numbers.length > 0
      ? questionPassages(text, 0, text.length, numbers)
      : [{ kind: 'question', keys: [], from: 0, to: text.length }];
  }
  if (headings.length === 0 && kind === 'check') return checkPassages(text, 0, 0, text.length);
  const first = headings[0]?.from ?? text.length;
  const title = EXAMPLE_TITLE.exec(folded(text.slice(0, first)));
  const number = title?.[1] ?? title?.[2];
  return [
    ...(hasWords(text.slice(0, first))
      ? [{ kind: 'example' as const, keys: number ? [number] : [], from: 0, to: first }]
      : []),
    ...headings.flatMap(({ from, to }, index) =>
      checkPassages(text, from, to, headings[index + 1]?.from ?? text.length),
    ),
  ];
}

// ── Whose figure it is ──────────────────────────────────────────────────────────────

/** A unit with every figure of the lesson that is tied to it. */
export interface UnitFigures {
  layout?: readonly import('./math-source-resolution').LayoutTask[];
  id: string;
  text: string;
  blocks?: readonly { id: string; order: number; text?: string; blockType?: string }[];
  /** `rejected`: the screening refused it. It is counted, and it never comes back. */
  figures: readonly (AssessmentFigure & { rejected?: true })[];
  /** A figure of the unit was kept out, and nothing more is known of it. */
  withheld?: boolean;
  pairInstruction?: string;
}

export type FigureProblem =
  /** The unit has no figure at all. */
  | 'figure_missing'
  /** The figure of the task is one the screening refused. */
  | 'figure_rejected'
  /** Nothing proves which figure is the task's own. */
  | 'figure_unverified';

type Caption = { figureLabel?: string; caption?: string };
const saidOn = ({ figureLabel, caption }: Caption) =>
  [figureLabel, caption]
    .map((text) => folded(withoutMathMarks(text ?? '')).trim())
    .filter((text) => text !== '');

const ITEM = '\\(?\\s*\\d{1,3}(?!\\d|\\.\\d)\\s?(?:[A-H]|[ابجد])?(?!\\p{L})\\s*\\)?';
/** An item by its word: «تمرين 31», «للتمرينين 3 و 4», «exercises 3-5». Folded. */
const NAMED_ITEMS = new RegExp(
  `(?:(?:اسئله|سؤالين|تمارين|تمرينين|مسائل|exercises|questions|items)\\s*(?:رقم\\s*)?(${ITEM}(?:\\s*(?:و|,|،|and|&|-|الي|to)\\s*${ITEM})*)|(?:سؤال|تمرين|مساله|exercise|question|item)\\s*(?:رقم\\s*)?(${ITEM}(?:\\s*و\\s*${ITEM})*))`,
  'giu',
);
/** A label that is nothing but the item's own: «3», «(3)», «1A». */
const ONLY_LABEL = new RegExp(`^${ITEM}$`, 'iu');
const LETTERS: Record<string, string> = { ا: 'A', ب: 'B', ج: 'C', د: 'D' };
/** The items a list names. A range names every number in it. */
function itemsIn(list: string): string[] {
  const marks = [...list.matchAll(/(\d{1,3})\s?([A-H]|[ابجد](?!\p{L}))?/giu)].map((match) => ({
    number: Number(match[1]),
    letter: LETTERS[match[2] ?? ''] ?? match[2]?.toUpperCase() ?? '',
    from: match.index,
    to: match.index + match[0].length,
  }));
  return marks.flatMap(({ number, letter, from }, index) => {
    const before = marks[index - 1];
    const isRange =
      before !== undefined && /^[\s()]*(?:-|الي|to)[\s()]*$/iu.test(list.slice(before.to, from));
    const first = isRange && number - before.number < 50 ? before.number + 1 : number;
    const between = Array.from({ length: Math.max(0, number - first) }, (_, at) =>
      String(first + at),
    );
    return [...between, `${number}${letter}`];
  });
}
/**
 * The items a caption names by their word. The number of a figure, of a page or of a point is
 * none, and what a figure is said not to be is no name of it.
 */
const namedItems = (said: readonly string[]) =>
  said.flatMap((text) =>
    SAYS_NOT.test(text)
      ? []
      : [...text.matchAll(NAMED_ITEMS)].flatMap((match) => itemsIn(match[1] ?? match[2]!)),
  );
const bareLabels = (said: readonly string[]) =>
  said.flatMap((text) => (ONLY_LABEL.test(text) ? itemsIn(text) : []));

/** «ليس لتمرين 3», «not for exercise 3». «غير متوازيين» denies no task. Folded. */
const SAYS_NOT =
  /(?<!\p{L})(?:ليس\p{L}*|لا يخص|not)\s+(?:\p{L}+\s+){0,2}?(?:لل|ل|ب)?(?:ال)?(?:سؤال|اسئله|تمرين|تمارين|مساله|مثال|تحقق|exercise|question|item|example)|من (?:ال)?(?:درس|فصل|وحده) (?:السابق|الماضي|\d)/iu;
/** A picture of the solution. «لحل تمرين 3» is what the task is solved with. Folded. */
const SAYS_SOLUTION = /(?<!\p{L})(?:ال)?(?:حل|حلول|اجابه|اجابات|جواب)(?!\p{L})|solution|answer/iu;

/** Whether a figure's own label or caption names the item («1A», «(31)», «تمرين 31»). */
export function figureNamesItem(figure: Caption, key: string): boolean {
  const said = saidOn(figure);
  return (
    !said.some((text) => SAYS_SOLUTION.test(text)) &&
    [...namedItems(said), ...bareLabels(said)].includes(key)
  );
}

const SAYS_EXAMPLE = /(?:مثال|example)\s*\(?\s*(\d+)?/iu;
const SAYS_CHECK =
  /(?:تحقق من فهمك|check your (?:understanding|progress))\s*[:،,-]?\s*(\(?\s*\d{1,3}(?!\d)\s?[A-H]?(?!\p{L}))?/iu;

/** What a figure says of itself: this task, another one, or nothing that tells. */
function saysOf(
  figure: AssessmentFigure,
  passage: Pick<FigurePassage, 'kind' | 'keys'>,
  passages: readonly FigurePassage[],
): 'this' | 'other' | 'nothing' {
  const said = saidOn(figure);
  // What it is not, and a picture of a solution, is no task's figure.
  if (said.some((text) => SAYS_SOLUTION.test(text) || SAYS_NOT.test(text))) return 'other';
  const named = namedItems(said);
  const bare = bareLabels(said);
  const isIn = (names: readonly string[]) => names.some((name) => passage.keys.includes(name));
  const example = said.map((text) => SAYS_EXAMPLE.exec(text)).find(Boolean);
  const checks = said.flatMap((text) => {
    const check = SAYS_CHECK.exec(text);
    return check ? [check[1] ?? ''] : [];
  });
  if (example && checks.length === 0) {
    if (passage.kind !== 'example') return 'other';
    return example[1] === undefined || passage.keys.includes(example[1]) ? 'this' : 'other';
  }
  if (checks.length > 0) {
    if (passage.kind !== 'check') return 'other';
    const items = [...checks.flatMap(itemsIn), ...named, ...bare];
    const only = passages.filter(({ kind }) => kind === 'check').length === 1;
    if (items.length === 0) return only ? 'this' : 'nothing';
    return isIn(items) ? 'this' : 'other';
  }
  if (named.length > 0) return passage.kind !== 'example' && isIn(named) ? 'this' : 'other';
  if (passage.kind === 'example' || bare.length === 0) return 'nothing';
  // «1» beside «مثال 1» and «1)» names neither.
  const clashes = passages.some(({ kind, keys }) => kind === 'example' && isIn(keys));
  return !isIn(bare) ? 'other' : clashes ? 'nothing' : 'this';
}

/** Where each block's words stand in the unit's text, read in order. Null: they are not there. */
function blockRanges({ text, blocks }: UnitFigures) {
  // Compared without any spacing, which the export and the engine do not keep alike.
  const signs = [...text.matchAll(/\S/gu)];
  const written = signs.map(([sign]) => sign).join('');
  /** The place in `text` of each unit of `written`: a sign outside the first plane takes two. */
  const places = signs.flatMap(({ 0: sign, index }) =>
    Array.from({ length: sign.length }, (_, offset) => index + offset),
  );
  let cursor = 0;
  return [...(blocks ?? [])]
    .sort((a, b) => a.order - b.order)
    .map((block) => {
      const words = (block.text ?? '').replace(/\s+/gu, '');
      const at = words === '' ? -1 : written.indexOf(words, cursor);
      if (at < 0) return { id: block.id, range: null };
      cursor = at + words.length;
      return { id: block.id, range: { from: places[at]!, to: places[cursor - 1]! + 1 } };
    });
}

/** Where a figure stands in the unit's text. */
interface Place {
  from: number;
  to: number;
  /** Its block prints no words: it stands after the block before it and before the next. */
  between?: true;
}

/**
 * Whether the figure's own block stands with the task, with something else, or nowhere that
 * tells. A place on the edge of two passages may be either's, so it tells nothing. The export
 * ties a figure of another unit to the first block of this one: that is a link, not a place.
 */
function standsWith(
  figure: AssessmentFigure,
  passage: FigurePassage,
  unit: UnitFigures,
): 'this' | 'other' | 'nowhere' {
  const ranges = blockRanges(unit);
  const own = new Set((figure.sourceBlockIds ?? []).map(String));
  const elsewhere = (figure.sourceContentUnitIds?.length ?? 0) > 1;
  const places = ranges.flatMap(({ id, range }, index): Place[] => {
    if (!own.has(String(id)) || (elsewhere && index === 0)) return [];
    if (range) return [range];
    const before = ranges.slice(0, index).findLast((entry) => entry.range)?.range;
    const after = ranges.slice(index + 1).find((entry) => entry.range)?.range;
    return before && after ? [{ from: before.to, to: after.from, between: true }] : [];
  });
  if (places.length === 0) return 'nowhere';
  const { from, to, shared } = passage;
  const sharedSends = shared && needsFigure(unit.text.slice(shared.from, shared.to));
  const isInside = (place: Place) =>
    place.between
      ? (place.from > from && place.from < to && place.to > from && place.to < to) ||
        (sharedSends === true && place.from > shared.from && place.to <= shared.first)
      : place.from >= from && place.to <= to;
  if (places.every(isInside)) return 'this';
  const isOutside = places.every((place) => place.to <= from || place.from >= to);
  // On an edge it touches the passage: «after the last word of the task» is not outside it.
  const touches = places.some((place) => place.between && (place.from === to || place.to === from));
  return isOutside && !touches ? 'other' : 'nowhere';
}

/**
 * The figures proved to be one passage's own, or why none is. `keys` narrows a check or a
 * question to one lettered item of it.
 */
function evidenceFor(unit: UnitFigures, passage: FigurePassage) {
  if (!unit.layout?.length) return;
  const ordinal =
    passage.kind === 'check'
      ? String(checkHeadingsOf(unit.text).filter((h) => h.from <= passage.from).length || 1)
      : '';
  return unit.layout.find(
    (row) =>
      row.unitId === unit.id &&
      row.kind === passage.kind &&
      (passage.kind === 'question' ? passage.keys.includes(row.key) : row.key === ordinal),
  );
}

export function figuresOf(
  passage: FigurePassage,
  passages: readonly FigurePassage[],
  unit: UnitFigures,
  keys: readonly string[] = passage.keys,
  /** The task is all the unit prints: a figure of this unit alone, that names nothing, is its own. */
  isWhole = false,
): { figureIds: string[] } | { reason: FigureProblem } {
  const task = { ...passage, keys: [...keys] };
  const evidence = evidenceFor(unit, passage);
  if (evidence) {
    if (evidence.status !== 'linked') return { reason: 'figure_unverified' };
    const matched = evidence.figureIds.map((id) => unit.figures.find((f) => f.id === id));
    if (matched.some((f) => f?.rejected)) return { reason: 'figure_rejected' };
    if (!matched.length || matched.some((f) => !f?.sha256 || saysOf(f, task, passages) === 'other'))
      return { reason: 'figure_unverified' };
    return { figureIds: evidence.figureIds };
  }
  // A neighbouring task cannot borrow an already attributed or quarantined figure.
  const judged = unit.figures
    .filter((f) => !unit.layout?.some((t) => t.figureIds.includes(f.id)))
    .map((figure) => ({
      figure,
      says: saysOf(figure, task, passages),
      stands: standsWith(figure, passage, unit),
    }));
  const isOfUnitAlone = ({ sourceContentUnitIds: ids }: AssessmentFigure) =>
    ids?.length === 1 && String(ids[0]) === unit.id;
  const own = judged.filter(
    ({ figure, says, stands }) =>
      says === 'this' ||
      (says === 'nothing' && (stands === 'this' || (isWhole && isOfUnitAlone(figure)))),
  );
  if (own.some(({ figure }) => figure.rejected)) return { reason: 'figure_rejected' };
  if (own.length > 0) return { figureIds: own.map(({ figure }) => figure.id) };
  if (judged.length === 0) return { reason: 'figure_missing' };
  if (judged.every(({ figure }) => figure.rejected)) return { reason: 'figure_rejected' };

  // The one task and the one figure of a unit. A lettered item is not the whole task when a
  // sibling points at a picture of its own.
  const [only] = judged;
  const isAlone =
    judged.length === 1 &&
    !unit.withheld &&
    passages.filter(({ kind }) => kind !== 'teaching').length === 1 &&
    isOfUnitAlone(only!.figure) &&
    only!.says === 'nothing' &&
    only!.stands !== 'other' &&
    picturesNamed(unit.text, passage.kind) <= 1 &&
    picturedItems(unit.text) <= 1 &&
    !passages.some(
      ({ kind, from, to }) => kind === 'teaching' && speaksOfFigure(unit.text.slice(from, to)),
    );
  return isAlone ? { figureIds: [only!.figure.id] } : { reason: 'figure_unverified' };
}

/** The figures one assigned task needs. `reason`: it needs one, and none is proved its own. */
export interface TaskFigures {
  needs: boolean;
  figureIds: string[];
  reason?: FigureProblem;
}

/** The task a page prints under a question with no number of its own, or '' when it prints none. */
function unnumberedAfter(text: string, question: string): string {
  const last = question.trimEnd().split('\n').at(-1)!.trim();
  const at = last === '' ? -1 : text.lastIndexOf(last);
  const rest = at < 0 ? '' : text.slice(at + last.length);
  return hasTaskMarker(rest) ? rest : '';
}

/** A printed two-column data table may already be present verbatim in
 * the question. Only a complete, unambiguous series can supply the data
 * for a graph the learner must construct. Never use prose, a caption, or
 * numbers from another question in lieu of a diagram. */
function printedSeries(unit: UnitFigures, passage: FigurePassage, text: string): boolean {
  if (
    !unit.layout ||
    unit.withheld ||
    unit.figures.length ||
    passage.from < 0 ||
    passage.kind === 'example'
  )
    return false;
  const tables = unit.blocks?.filter((b) => b.blockType === 'table');
  if (tables?.length !== 1) return false;
  const raw = tables[0]?.text?.trim();
  if (!raw || !unit.text.includes(raw) || unit.text.indexOf(raw) !== unit.text.lastIndexOf(raw))
    return false;
  const frame = westernDigits(unit.text);
  if (
    !/الجدول المجاور/u.test(text) ||
    !/أنشئ التمثيل البياني/u.test(frame) ||
    /الشكل|الخريطة|المخطط|الصورة|الرسم|التمثيل البياني المجاور|\\angle/u.test(frame) ||
    (frame.match(/الجدول/gu) ?? []).length !== 1
  )
    return false;
  const lines = frame
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.filter((l) => /^(?:المثال\s+\d+\s+)?\(?\d{1,3}\)/u.test(l)).length !== 1) return false;
  if (passage.kind === 'check' && !unit.text.slice(passage.from, passage.to).includes(raw))
    return false;
  if (
    passage.kind === 'question' &&
    (passage.keys.length !== 1 ||
      !westernDigits(unit.text.slice(passage.from, passage.to)).startsWith(passage.keys[0] + ')'))
  )
    return false;
  const table = westernDigits(raw);
  const cells = table.match(/^([^\d\n]+?)\s+((?:\d+(?:\.\d+)?\s+)+\d+(?:\.\d+)?)$/u);
  if (!cells) return false;
  const header = cells[1]!.trim();
  const first = header.startsWith('السنة ');
  if (!first && !header.endsWith(' السنة')) return false;
  const measure = (
    first ? header.slice('السنة '.length) : header.slice(0, -' السنة'.length)
  ).trim();
  if (
    !/^[\p{Script=Arabic}\s()]+$/u.test(measure) ||
    !/\p{Script=Arabic}{2}/u.test(measure) ||
    measure.includes('السنة')
  )
    return false;
  const parts = lines.flatMap((line) => line.match(/^([a-hA-H])\)\s/u)?.[1] ?? []);
  if (parts.length < 2 || !['abcdefgh', 'ABCDEFGH'].some((seq) => seq.startsWith(parts.join(''))))
    return false;
  const values = cells[2]!.split(/\s+/u);
  if (values.length < 6 || values.length % 2) return false;
  let previous = 0;
  for (let i = 0; i < values.length; i += 2) {
    const year = values[i + (first ? 0 : 1)]!;
    if (!/^[12]\d{3}$/u.test(year) || Number(year) <= previous) return false;
    previous = Number(year);
  }
  return true;
}
/**
 * The figures of a whole task: a worked example, a printed check with all its items, or one
 * question. `own` are the passages it prints, each proved apart. `isWhole`: a unit of one
 * numbered question is solved whole, with the task printed under it whose number is lost.
 */
export function taskFigures(
  own: readonly FigurePassage[],
  passages: readonly FigurePassage[],
  unit: UnitFigures,
  isWhole = false,
): TaskFigures {
  const figureIds = new Set<string>();
  let needs = false;
  let reason: FigureProblem | undefined;
  for (const passage of own) {
    const { from, to, kind, keys } = passage;
    const read =
      kind === 'question' && keys.length > 0
        ? questionWords(unit.text, Number(keys[0]))
        : unit.text.slice(from, to);
    // Read apart, so that the numbers of the question above give the other task nothing.
    const other =
      isWhole && own.length === 1 && kind === 'question' && keys.length > 0
        ? unnumberedAfter(unit.text, read)
        : '';
    const until = Math.min(to, unit.text.length - other.length);
    const words = from >= 0 ? unit.text.slice(from, until) : read;
    const pictured = kind === 'check' ? picturedItems(words) : 0;
    const inherited = kind === 'question' ? unit.pairInstruction : undefined;
    const evidence = evidenceFor(unit, passage);
    if (!inherited && !pictured && !evidence && !other && printedSeries(unit, passage, read))
      continue;
    const isOwn = !!inherited || pictured > 0 || needsFigure(read) || !!evidence;
    const isOther = needsFigure(other);
    if (!isOwn && !isOther) continue;
    needs = true;
    // An instruction that sends every question under it to the same pair.
    const { shared } = passage;
    const sent = inherited ?? (shared ? unit.text.slice(shared.from, shared.to) : '');
    const asked = pointsAtAPair(sent) && !EACH_OF.test(folded(sent)) ? `${sent}\n${words}` : words;
    // Both tasks count, each when its own words need a picture: «الدالة أدناه» is printed.
    const needed = Math.max(
      (isOwn ? picturesNeeded(asked, kind) : 0) + (isOther ? picturesNeeded(other, kind) : 0),
      pictured,
    );
    const found = figuresOf(passage, passages, unit, keys, isOther);
    if ('reason' in found) reason ??= found.reason;
    else {
      const ids = new Set(found.figureIds);
      const composite =
        needed === 2 &&
        ids.size === 1 &&
        (pointsAtAPair(asked) || pointsAtAPair(other)) &&
        (unit.figures.some((f) => ids.has(f.id) && showsBoth(f)) ||
          (evidence?.triangles?.length === 2 &&
            evidence.triangles.every((name) =>
              [...asked.matchAll(/\\triangle\s*([A-Z]{3})\b/gu)].some((m) => m[1] === name),
            )));
      if (ids.size < needed && !composite) reason ??= 'figure_unverified';
      else ids.forEach((id) => figureIds.add(id));
    }
  }
  return { needs, figureIds: reason ? [] : [...figureIds], ...(reason ? { reason } : {}) };
}

/** The attached figures one item needs, or why their link to it is not proved. */
export function itemFigures(
  item: Pick<KeyedGuideItem, 'contentUnitId' | 'number' | 'letter' | 'label'> &
    Partial<Pick<KeyedGuideItem, 'element'>>,
  printed: Pick<PrintedItem, 'text'>,
  lesson: {
    /** The printed text of the item's unit. */
    unitText: string;
    /** The figures the request really attaches. */
    figures: readonly AssessmentFigure[];
    /** Units with a figure the request does not attach, whatever the reason. */
    withheldFigureUnitIds: ReadonlySet<string>;
    /** The unit's source blocks: with them, where a figure stands can prove whose it is. */
    blocks?: UnitFigures['blocks'];
    layout?: UnitFigures['layout'];
  },
): { figureIds: string[] } | { reason: 'figure_missing' | 'figure_unverified' } {
  if (!needsFigure(printed.text)) return { figureIds: [] };
  const id = String(item.contentUnitId);
  const text = lesson.unitText;
  const unit: UnitFigures = {
    id,
    text,
    layout: lesson.layout,
    ...(lesson.blocks ? { blocks: lesson.blocks } : {}),
    figures: lesson.figures.filter((figure) =>
      figure.sourceContentUnitIds?.map(String).includes(id),
    ),
    withheld: lesson.withheldFigureUnitIds.has(id),
  };
  if (unit.figures.length === 0) return { reason: 'figure_missing' };
  const isCheck = item.element === 'try_it' || checkHeadingsOf(text).length > 0;
  const passages = figurePassages(text, isCheck ? 'check' : 'exercise');
  const number = printedNumberOf(item);
  const keys =
    number === null ? [] : [String(number), ...(item.letter ? [`${number}${item.letter}`] : [])];
  const tasks = passages.filter(({ kind }) => kind === 'check' || kind === 'question');
  const own =
    tasks.find((passage) => passage.keys.some((key) => keys.includes(key))) ??
    (tasks.length === 1 ? tasks[0] : undefined);
  if (!own) return { reason: 'figure_unverified' };
  const found = figuresOf(own, passages, unit, keys);
  // A quiz question shows one picture. Two that are both the item's leave it open which.
  return 'figureIds' in found &&
    found.figureIds.length === 1 &&
    (!pointsAtAPair(printed.text) ||
      unit.figures.some((f) => f.id === found.figureIds[0] && showsBoth(f)))
    ? found
    : { reason: 'figure_unverified' };
}

// ── In the plan, and on the finished board ──────────────────────────────────────────

/** One assigned task whose figures are proved its own. Private to the engine. */
export interface TaskFigureEntry {
  unitId: string;
  /** The check, or the question, when the unit sets more than one task. */
  taskId?: string;
  figures: SourceFigure[];
  /** A printed check, embedded or not: the learner works on it with the figure in view. */
  attempt: boolean;
  /** The titles of the exercise groups that solve it. Absent: no group does. */
  groupTitles?: string[];
}

/** A title in one script, with one kind of dash and no spaces: «١–٣» and «1-3» are the same. */
const titleKey = (title: string) =>
  folded(title)
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu, '-')
    .replace(/\s+/gu, '');

/**
 * The episodes that set or solve one task, the one that asks it first. One that only cites the
 * unit sets nothing: an explanation, the summary, or an episode about another unit.
 */
function episodesSetting(
  outlines: readonly SceneOutline[],
  { unitId, taskId, attempt, groupTitles }: TaskFigureEntry,
  entries: readonly TaskFigureEntry[],
): SceneOutline[] {
  if (groupTitles) {
    const groups = episodesOf(outlines, 'worked_example', unitId);
    const keys = groupTitles.map(titleKey);
    const named = groups.filter(({ title }) => keys.includes(titleKey(title)));
    if (named.length > 0) return named;
    // Two groups can share a unit. One that another question names is not this one's, and with
    // nothing to tell the rest apart none is left blind.
    const others = new Set(entries.flatMap((entry) => (entry.groupTitles ?? []).map(titleKey)));
    const unnamed = groups.filter(({ title }) => !others.has(titleKey(title)));
    return unnamed.length > 0 ? unnamed : groups;
  }
  // A check with a task id is printed inside an example, and stays in the example's episode.
  if (attempt && taskId === undefined) return checkEpisodes(outlines, unitId);
  const solves = episodeOf(outlines, 'worked_example', unitId);
  return solves ? [solves] : [];
}

/**
 * The plan with the proved figures of each task selected in the episode that sets it: a board
 * can show only what its outline selects. What the plan selected itself stays first, nothing
 * else changes, and a second pass changes nothing.
 */
export function withTaskFigures(
  outlines: readonly SceneOutline[],
  taskFigures: readonly TaskFigureEntry[],
): SceneOutline[] {
  const wanted = new Map<SceneOutline, Set<string>>();
  for (const entry of taskFigures)
    for (const episode of episodesSetting(outlines, entry, taskFigures)) {
      const ids = wanted.get(episode) ?? new Set<string>();
      entry.figures.forEach(({ id }) => ids.add(id));
      wanted.set(episode, ids);
    }
  return outlines.map((outline) => {
    const selected = outline.sourceFigureIds ?? [];
    const added = [...(wanted.get(outline) ?? [])].filter((id) => !selected.includes(id));
    return added.length > 0 ? { ...outline, sourceFigureIds: [...selected, ...added] } : outline;
  });
}

/** What the finished board of a task's episode shows of the task's figures. */
export interface TaskFigureRecord {
  unitId: string;
  taskId?: string;
  /** The episode that sets the task. Null: the plan has none. */
  outlineId: string | null;
  attempt: boolean;
  /** Every figure of the task is there, by its id and its bytes. */
  shown: boolean;
  /** The figures that are not. */
  missing?: string[];
  /**
   * The board draws a figure of its own where the missing one was due. It says that something is
   * drawn, never that it is the right drawing: `shown` stays false, and a person looks.
   */
  alternative?: true;
  /**
   * For a question of a group: the plan's titles do not say which group solves it, and one that
   * may be it does not show the figure.
   */
  uncertain?: true;
  /**
   * For a check: whether the episode stops for the learner at all. When it does, `shown` means
   * in view at one of those stops. When it does not, `shown` means on the board at any time.
   */
  turn?: boolean;
}

const STROKES = new Set(['line', 'rect', 'ellipse', 'path']);
/** Opens the id of every part of a figure built for the Writer (`whiteboard-episode/figure-engine.ts`). */
const BUILT_FIGURE = 'wbfig_';
/** A triangle, or two axes and a line. Fewer loose strokes may be a rule or a frame round text. */
const STROKES_OF_A_DRAWING = 3;
/** A circle, or a path that closes or bends: one stroke that is a drawing by itself. */
const isShape = (op: BoardStep['ops'][number]) => {
  const { d = '' } = op as { d?: string };
  const bends = /z/iu.test(d) || (d.match(/[LHVCQA]/gu) ?? []).length > 1;
  return op.op === 'ellipse' || (op.op === 'path' && bends);
};
/** The steps with nothing but their strokes, which `boardAfter` leaves out as they write nothing. */
const strokesOf = (steps: readonly BoardStep[]): BoardStep[] =>
  steps.map((step) => ({
    ...step,
    ops: step.ops.flatMap((op): BoardStep['ops'] => {
      if (op.op === 'erase') return [op];
      if (!STROKES.has(op.op ?? '')) return [];
      const src = op.id?.startsWith(BUILT_FIGURE) || isShape(op) ? BUILT_FIGURE : 'stroke';
      return [{ op: op.op, id: op.id, x: op.x, y: op.y, src }];
    }),
  }));
/** Whether a figure is drawn on the board after one of these steps. Words and tables are none. */
function drawsFigure(steps: readonly BoardStep[], after: readonly number[]): boolean {
  const strokes = strokesOf(steps);
  return after.some((step) => {
    const live = boardAfter(strokes, step);
    return live.length >= STROKES_OF_A_DRAWING || live.some(({ src }) => src === BUILT_FIGURE);
  });
}

/**
 * Whether each task's figures are really on the finished board of its episode. A check's figure
 * has to be in view at a stop of the learner's. Which stop is the check's own is not read here:
 * in an example's episode `embeddedHoldRecords` ties it to the question. An episode that
 * `unwritten` names is left out.
 */
export function taskFigureRecords(
  outlines: readonly SceneOutline[],
  scenes: readonly { outlineId?: string | null; content?: unknown; actions?: unknown }[],
  taskFigures: readonly TaskFigureEntry[],
  unwritten: ReadonlySet<string> = new Set(),
): TaskFigureRecord[] {
  return taskFigures.flatMap((entry): TaskFigureRecord[] => {
    const { unitId, taskId, attempt, figures } = entry;
    const read = (outlineId: string | null): TaskFigureRecord => {
      const scene = scenes.find((one) => outlineId !== null && one.outlineId === outlineId);
      const steps = scene ? boardSteps(scene) : [];
      const stops = attempt
        ? stopsOf(steps, (scene?.actions ?? []) as HeldAction[]).filter(({ after }) => after >= 0)
        : [];
      const seenAfter = stops.length > 0 ? stops.map(({ after }) => after) : [...steps.keys()];
      const boards = seenAfter.map((step) => boardAfter(steps, step));
      // A comparison needs both diagrams at the same learner stop. Do not union
      // two boards across an erase. Examples may still explain them in sequence.
      const views = attempt && stops.length ? boards : [boards.flat()];
      const missing = views
        .map((board) =>
          figures
            .filter((figure) => !board.some(({ src }) => isFigure(src, figure)))
            .map(({ id }) => id),
        )
        .reduce(
          (best, ids) => (ids.length < best.length ? ids : best),
          figures.map(({ id }) => id),
        );
      return {
        unitId,
        ...(taskId ? { taskId } : {}),
        outlineId,
        attempt,
        shown: missing.length === 0,
        ...(missing.length > 0 ? { missing } : {}),
        ...(missing.length > 0 && drawsFigure(steps, seenAfter)
          ? { alternative: true as const }
          : {}),
        ...(attempt && scene ? { turn: stops.length > 0 } : {}),
      };
    };
    // A check is judged where it is asked. A question two groups may solve, on either board.
    const [first, ...others] = episodesSetting(outlines, entry, taskFigures).map(({ id }) => id);
    if (first === undefined) return [read(null)];
    const judged = entry.groupTitles ? [first, ...others] : [first];
    const records = judged.filter((id) => !unwritten.has(id)).map(read);
    if (records.length < judged.length) return [];
    const unseen = records.filter((record) => !record.shown);
    // A board with nothing in its place says more than one with a drawing.
    const blind = unseen.find((record) => !record.alternative) ?? unseen[0];
    if (!blind) return [records[0]!];
    // Which group solves it is not certain, and only some of their boards show it.
    return [{ ...blind, ...(judged.length > 1 ? { uncertain: true as const } : {}) }];
  });
}
