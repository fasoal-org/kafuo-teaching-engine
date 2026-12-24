/**
 * The exercise groups a mathematics Planner V3 lesson solves, and the applications the book
 * prints under a margin reference to an earlier example.
 */
import type { MathPlannerExerciseGroup, MathPlannerExerciseItem } from '@openmaic/generation';

import { textsWithValuesGuarded } from './math-planner-values';
import {
  exerciseAttemptQuestions,
  keyedExercisePartsOf,
} from '@/lib/server/teaching-package/attempt-quizzes';
import { labelledExerciseGroups } from '@/lib/server/teaching-package/book-coverage';
import {
  EXERCISES_PER_SLIDE,
  selectExercises,
} from '@/lib/server/teaching-package/exercise-selection';
import { detectHiddenStepTypes } from '@/lib/server/teaching-package/hidden-step-types';
import {
  bareReferenceOf,
  checkHeadingsOf,
  exampleTitleOf,
  extraPartsOf,
  folded,
  mentionsAnExample,
  numberedExamplesOf,
  printedNumbersIn,
  printedQuestionOf,
  printsExamplePage,
  referenceBlocksOf,
  taskSpanOf,
  westernDigits,
} from '@/lib/server/teaching-package/math-planner-items';
import type { MathPlannerProjectionInput } from '@/lib/server/teaching-package/math-planner-projection';
import { hasTeachingContent } from '@/lib/server/teaching-package/whiteboard-profile-coverage';

/** What one margin reference prints: the words before its first question, and each question. */
interface PrintedApplications {
  instruction: string;
  questions: { number: number; text: string }[];
}

/**
 * The questions printed under margin references, each cut where the next begins: a bracketed
 * number that opens a line or follows its reference, and the next numbers bracketed on that
 * same line («(1) … (2) …»). An algebraic bracket («(x - 16)»), the digits read off a figure
 * and a proof's own lines («(a a)») are none of these.
 */
function printedApplicationsOf(text: string): PrintedApplications[] {
  return referenceBlocksOf(westernDigits(text), true).map(({ lines }) => {
    const block: PrintedApplications = { instruction: '', questions: [] };
    for (const line of lines) {
      const opening = /^\s*\(?\s*(\d{1,3})\s*\)/u.exec(line);
      if (!opening) {
        const current = block.questions.at(-1);
        if (current) current.text += `\n${line}`;
        else block.instruction += `\n${line}`;
        continue;
      }
      const rest = line.slice(opening[0].length);
      let number = Number(opening[1]);
      let from = 0;
      for (const mark of rest.matchAll(/\(\s*(\d{1,3})(?:\s*\)|\s)/gu)) {
        if (Number(mark[1]) !== number + 1) continue;
        block.questions.push({ number, text: rest.slice(from, mark.index) });
        number += 1;
        from = mark.index + mark[0].length;
      }
      block.questions.push({ number, text: rest.slice(from) });
    }
    return block;
  });
}

/** The numbers of the questions printed under margin references, each once. */
export const applicationItemsOf = (text: string): string[] => [
  ...new Set(
    printedApplicationsOf(text).flatMap(({ questions }) =>
      questions.map(({ number }) => String(number)),
    ),
  ),
];

/** One selected question, with the letters of the parts it prints. */
type GroupItem = MathPlannerExerciseItem & { subparts?: string[] };

/** The exercise groups the engine selected, with exactly what each may cite. */
export function exerciseGroupsOf(
  input: MathPlannerProjectionInput,
  continues: ReadonlyMap<string, string>,
): {
  groups: MathPlannerExerciseGroup[];
  selection: ReturnType<typeof selectExercises>;
  /** The units whose every selected question the engine's own attempt can read. */
  attempted: Set<string>;
} {
  const attempted = new Set<string>();
  const selection = selectExercises(input.book, input.book.unitFacts);
  if (!selection) return { groups: [], selection, attempted };
  const ordered = [...input.units].sort((a, b) => a.order - b.order).map((unit) => unit.id);
  const position = new Map(ordered.map((id, index) => [id, index]));
  const unitOf = new Map(input.book.units.map((unit) => [String(unit.contentUnitId), unit]));
  const textOf = new Map(input.units.map((unit) => [unit.id, unit.text]));
  // Read as the run reads it when it inserts the attempts.
  const attempt = {
    unitTexts: textsWithValuesGuarded(textOf),
    facts: input.book.unitFacts,
    inlineQuestions: true,
    separateAppliedProblems: true,
    bookTextOnly: true,
    ...(input.resolvedGuide ? { keyedParts: keyedExercisePartsOf(input.resolvedGuide.keyed) } : {}),
  };
  const isInstruction = (id: string | undefined) =>
    id !== undefined && unitOf.get(id)?.exerciseUnusableReason === 'instructions_only';
  /**
   * The shared instruction a selected unit is solved under: the nearest one printed before
   * it, with nothing between them but exercises of the same part and example.
   */
  const instructionFor = (id: string): string | undefined => {
    const own = unitOf.get(id);
    if (own?.pairedExampleUnitId === undefined || own.partIndex === undefined) return undefined;
    for (let at = (position.get(id) ?? 0) - 1; at >= 0; at -= 1) {
      const before = ordered[at]!;
      const root = unitOf.get(continues.get(before) ?? before);
      if (
        root?.element !== 'exercise' ||
        root.partIndex !== own.partIndex ||
        root.pairedExampleUnitId !== own.pairedExampleUnitId
      )
        return undefined;
      if (isInstruction(before)) return before;
    }
    return undefined;
  };

  const groups = labelledExerciseGroups(selection).map(({ title, items }, index) => {
    const own = [...new Set(items.map((item) => item.unitId))];
    const pairedInstructionUnitIds = [
      ...new Set(own.flatMap((id) => (isInstruction(id) ? [] : (instructionFor(id) ?? [])))),
    ];
    // A unit printed after a selected one continues its last question: it is cited only when
    // that question is one this group solves.
    const solvesLastOf = (root: string) => {
      const numbers = selection.slideQuestions?.[index]?.[root];
      const last = printedNumbersIn(textOf.get(root) ?? '').at(-1);
      return !numbers?.length || last === undefined || numbers.includes(last);
    };
    const continuationUnitIds = [...continues]
      .filter(
        ([id, root]) =>
          own.includes(root) &&
          unitOf.get(id)?.element !== 'exercise' &&
          unitOf.get(id)?.partIndex === unitOf.get(root)?.partIndex &&
          solvesLastOf(root),
      )
      .map(([id]) => id);
    for (const id of own) {
      const numbers = selection.slideQuestions?.[index]?.[id];
      const read = exerciseAttemptQuestions([id], attempt, numbers ? { [id]: numbers } : undefined);
      const readable = numbers
        ? numbers.every((number) => read.some((question) => question.number === number))
        : read.length > 0;
      if (readable) attempted.add(id);
    }
    return {
      order: index + 1,
      title,
      items: items.map((item): GroupItem => {
        // Read on the item's own printed question, so one item's step never reaches another.
        const printed = printedQuestionOf(textOf.get(item.unitId) ?? '', item.question);
        const hiddenSteps = detectHiddenStepTypes(printed?.text ?? '');
        return {
          ...item,
          ...(printed?.subparts.length ? { subparts: printed.subparts } : {}),
          ...(hiddenSteps.length > 0 ? { hiddenSteps } : {}),
        };
      }),
      citedUnitIds: [
        ...new Set([...own, ...pairedInstructionUnitIds, ...continuationUnitIds]),
      ].sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0)),
      pairedInstructionUnitIds,
      continuationUnitIds,
    };
  });
  return { groups, selection, attempted };
}

/**
 * Whether a unit the source typed as an example only prints applications of an earlier one: its
 * questions stand under a reference, read or not, and it has no example title of its own.
 */
export const printsApplications = (text: string) =>
  exampleTitleOf(text) === null &&
  referenceBlocksOf(text, true).some(({ reference }) => reference.status !== 'none') &&
  applicationItemsOf(text).length > 0;

/** Tasks a page sets apart by what they ask for. They can only keep two applications apart. */
const ASKS_A_PROOF =
  /(?<!\p{L})[وف]?(?:ال)?(?:برهان|برهانا|برهن\p{L}{0,2}|اثبت\p{L}{0,2}|اثبات|المعطيات|المبررات|بين\p{L}{0,2}\s+ان)(?!\p{L})/u;
const ASKS_A_DRAWING =
  /(?<!\p{L})[وف]?(?:ارسم|انشئ)(?!\p{L})|(?<!\p{L})[وف]?مثل\p{L}*\s+(?:\S+\s+){0,4}بيانيا/u;
/** It prints its own solution, so it leaves nothing to attempt. */
const PRINTS_A_SOLUTION = /(?<!\p{L})ال(?:حل|اجابه|جواب)\s*[:：]/u;
/** It needs what another question gives, so that one has to be revealed before it is tried. */
const LEANS_ON_ANOTHER =
  /(?<!\p{L})[وف]?[بل]?(?:(?:اجابت|نتيجت|ناتج)ك|(?:ال|لل)?سابق\p{L}*|(?:ال|لل)(?:سؤال|تمرين|فرع)\p{L}*)(?!\p{L})/u;

// ── What a question asks for ────────────────────────────────────────────────────────

type WordKind = 'request' | 'quantity' | 'operation' | 'other';
/**
 * The words a question is read by, as `folded` leaves them, without article, prefix or ending.
 * - `request` opens what is asked for, and is no skill of its own.
 * - `quantity` can be what is asked for: the first one after the request is.
 * - `operation` says what is done.
 * - `other` is a thing or a condition that is printed in more than one form.
 * A word that is not here stands for itself, so two questions that differ in one stay apart.
 */
const VOCABULARY: Record<WordKind, Record<string, string>> = {
  request: { find: 'اوجد|احسب|جد|حدد|عين|اكتب|اعط|ما|ماذا|كم|اي' },
  quantity: {
    slope: 'ميل|ميول',
    intercept: 'مقطع|مقاطع',
    equation: 'معادل',
    inequality: 'متباين',
    coordinates: 'احداثي',
    perimeter: 'محيط',
    area: 'مساح',
    volume: 'حجم|حجوم',
    radius: 'نصفقطر',
    diameter: 'قطر|اقطار',
    length: 'طول|اطوال',
    width: 'عرض',
    height: 'ارتفاع',
    distance: 'مساف',
    midpoint: 'منتصف',
    measure: 'قياس',
    probability: 'احتمال',
    mean: 'متوسط',
    median: 'وسيط',
    mode: 'منوال',
    range: 'مدي',
    domain: 'مجال',
    ratio: 'نسب',
    sum: 'مجموع',
    difference: 'فرق',
    product: 'ضرب',
    quotient: 'قسم',
    factor: 'عامل|عوامل',
    root: 'جذر|جذور',
    limit: 'نهاي',
    derivative: 'مشتق',
    integral: 'تكامل',
  },
  operation: {
    compare: 'قارن',
    draw: 'ارسم|انشئ',
    simplify: 'بسط',
    factorise: 'حلل',
    round: 'قرب',
    estimate: 'قدر',
    classify: 'صنف',
    order: 'رتب',
  },
  other: {
    solve: 'حل',
    through: 'مار|يمر|تمر',
    point: 'نقط|نقاط',
    line: 'مستقيم',
    angle: 'زاوي|زوايا',
    side: 'ضلع|اضلاع',
    number: 'عدد|اعداد',
    triangle: 'مثلث',
    square: 'مربع',
    rectangle: 'مستطيل',
    circle: 'دائر|دوائر',
    figure: 'شكل|اشكال|رسم|رسوم',
    graph: 'بياني',
    table: 'جدول|جداول',
  },
};
const PREFIX = '[وف]?(?:بال|كال|لل|ال|ب|ل|ك)?';
const ENDING = '(?:ا|وا|ه|ها|هما|هم|ي|يه|يها|يهما|ين|ان|ات|ته|تها|تهما|تي|تين|تان|اته|اتها)?';
const READ_WORDS = Object.entries(VOCABULARY).flatMap(([kind, words]) =>
  Object.entries(words).map(([name, stems]) => ({
    kind: kind as WordKind,
    name,
    form: new RegExp(
      kind === 'request' ? `^[وف]?(?:${stems})(?:ي|وا)?$` : `^${PREFIX}(?:${stems})${ENDING}$`,
      'u',
    ),
  })),
);
/** Words that say nothing of the skill. «قيمة» and «ناتج» are asked of everything. */
const SMALL_WORDS = new Set(
  [
    'من في علي الي عن مع بين ان انه او ثم كل كلا لكل بكل مما فيما كما بما ياتي يلي',
    'الاتي الاتيه التالي التاليه اذا كان كانت يكون تكون هو هي الذي التي اللذين اللتين هذا هذه',
    'حيث علما بان رقم المعطي المعطاه المجاور المجاوره اعلاه ادناه قيمه القيمه قيم ناتج الناتج',
    'الاول الاولي الثاني الثانيه الثالث الثالثه الرابع الرابعه',
  ].flatMap((words) => words.split(' ')),
);
/** The unit of a given value, with its power. */
const UNIT_OF_A_VALUE =
  /(?<=\d\s*)(?:سم|ملم|مم|كم|م|متر\p{L}*|سنتيمتر\p{L}*|كيلومتر\p{L}*|درج\p{L}*|cm|mm|km)(?!\p{L})(?:\s*(?:²|³|\^\s*\{?\d\}?|مربع\p{L}*|مكعب\p{L}*))?/gu;
/** Commands that only set type. Any other («\angle», «\perp») is a condition of its question. */
const SETS_TYPE = /^(?:text|mathrm|mathbf|left|right|q?quad|circ|degree|displaystyle)$/u;

/** What the notation of a question holds: the operations, and the form its data comes in. */
function notationOf(text: string): { does: string[]; holds: string[] } {
  const plain = text
    .replace(UNIT_OF_A_VALUE, ' ')
    .replace(/\^\s*\{?\s*\\circ\s*\}?/gu, '')
    .replace(/\\(?:times|cdot)(?!\p{L})/gu, '×')
    .replace(/\\div(?!\p{L})/gu, '÷')
    .replace(/\\[dt]?frac(?!\p{L})/gu, '⁄')
    .replace(/\\sqrt(?!\p{L})/gu, '√')
    .replace(/\\(?:leq?|geq?|lt|gt)(?!\p{L})/gu, '<')
    .replace(/\\(sin|cos|tan|log|ln|lim)(?!\p{L})/gu, ' $1 ')
    .replace(/²/gu, '^2')
    .replace(/³/gu, '^3');
  const commands = [...plain.matchAll(/\\([A-Za-z]+)/gu)].map(([, name]) => name!);
  const written = plain.replace(/\\[A-Za-z]+/gu, ' ');
  const hasUnknown = /(?<!\p{L})[A-Za-zسص](?!\p{L})/u.test(written);
  const operand = '[A-Za-zسص\\d)}]';
  const joins = (sign: string) =>
    new RegExp(`${operand}\\s*${sign}\\s*[A-Za-zسص\\d({√⁄]`, 'u').test(written);
  const signs = [...(joins('\\+') ? ['+'] : []), ...(joins('[-−–]') ? ['-'] : [])];
  return {
    does: [
      // Beside an unknown, adding and taking away are steps of the same work. With numbers
      // alone they are two operations.
      ...(hasUnknown && signs.length > 0 ? ['±'] : signs),
      ...(/[×*]/u.test(written) ? ['×'] : []),
      ...(/÷/u.test(written) ? ['÷'] : []),
      ...(/⁄/u.test(written) || joins('/') ? ['fraction'] : []),
      ...(/√/u.test(written) ? ['√'] : []),
      ...(/[<>≤≥]/u.test(written) ? ['<'] : []),
      ...(hasUnknown && written.includes('=') ? ['='] : []),
      ...[...written.matchAll(/[A-Za-zسص\d)}]\s*\^\s*\{?\s*([A-Za-z\d]+)/gu)].map(
        ([, power]) => `^${power}`,
      ),
      ...[...written.matchAll(/(?<![A-Za-z])(?:sin|cos|tan|log|ln|lim)(?![A-Za-z])/gu)].map(
        ([name]) => name,
      ),
    ],
    holds: [
      ...commands.filter((name) => !SETS_TYPE.test(name)),
      ...(/\(\s*[-−–+]?[\d./]+\s*[,،]\s*[-−–+]?[\d./]+\s*\)/u.test(written) ? ['(,)'] : []),
    ],
  };
}

/** The words of a text in order, each as what it is read as. */
const wordsRead = (text: string): { kind: WordKind | 'unread'; name: string }[] =>
  [
    ...folded(text)
      .replace(UNIT_OF_A_VALUE, ' ')
      .replace(/\\[A-Za-z]+/gu, ' ')
      // «نصف القطر» is one quantity, and not half of another.
      .replace(/نصف\s+(?:ال)?(?=قطر)/gu, 'نصف')
      .matchAll(/[\u0621-\u064A]{2,}/gu),
  ].flatMap(([word]): { kind: WordKind | 'unread'; name: string }[] => {
    if (SMALL_WORDS.has(word) || SMALL_WORDS.has(word.replace(/^[وف]/u, ''))) return [];
    const known = READ_WORDS.find(({ form }) => form.test(word));
    return known
      ? [{ kind: known.kind, name: known.name }]
      : [{ kind: 'unread', name: word.replace(/^[وف]?(?:بال|كال|لل|ال)(?=.{3})/u, '') }];
  });

/** A line of the parser's English description of a figure, which the book does not print. */
const DESCRIBES_A_FIGURE = /(?:(?<![\\A-Za-z])[a-z]{3,}\s+){3}/u;

/**
 * What a question asks for and how, in a form two questions can be compared by: the quantity
 * asked for, and everything else that is read, in whatever order. Null when neither a quantity
 * nor an operation is read, for then nothing shows what its skill is.
 */
function skillOf(question: string): string | null {
  const text = question
    .split('\n')
    .filter((line) => !DESCRIBES_A_FIGURE.test(line))
    .join('\n');
  const words = wordsRead(text);
  const { does, holds } = notationOf(text);
  const opens = words.findIndex(({ kind }) => kind === 'request' || kind === 'operation');
  const quantities = words.flatMap(({ kind, name }, at) =>
    kind === 'quantity' ? [{ name, at }] : [],
  );
  const target = (quantities.find(({ at }) => at > opens) ?? quantities[0])?.name ?? null;
  if (target === null && does.length === 0 && !words.some(({ kind }) => kind === 'operation'))
    return null;
  const said = words.filter(({ kind }) => kind !== 'request').map(({ name }) => name);
  return JSON.stringify([target, [...new Set([...said, ...does, ...holds])].sort()]);
}

/** An instruction that says it is for the questions after it. */
const IS_SHARED = /[:：]\s*$|(?<!\p{L})(?:مما|فيما)\s+(?:ياتي|يلي)(?!\p{L})|(?<!\p{L})الاتي/u;

/**
 * The one skill every question of a unit asks for, or null when they differ or one of them is
 * not read. A question that prints only its data is asked by the instruction above it, else by
 * the one `standing` from the application right before.
 */
function skillOfUnit(
  text: string,
  standing: string | undefined,
): { skill: string; standing?: string } | null {
  const skills = new Set<string | null>();
  for (const { instruction, questions } of printedApplicationsOf(text)) {
    const isPrinted = wordsRead(instruction).length > 0;
    if (isPrinted) standing = IS_SHARED.test(folded(instruction)) ? instruction : undefined;
    for (const question of questions) {
      if (isPrinted) skills.add(skillOf(`${instruction}\n${question.text}`));
      else if (wordsRead(question.text).length === 0)
        skills.add(standing ? skillOf(`${standing}\n${question.text}`) : null);
      else {
        // It asks for itself, so no instruction from before stands over what follows it.
        standing = undefined;
        skills.add(skillOf(question.text));
      }
    }
  }
  const [skill] = skills;
  if (skills.size !== 1 || !skill) return null;
  return { skill, ...(standing ? { standing } : {}) };
}

/** What an episode of one application would hold, when that is proved. */
interface Application {
  id: string;
  /** Where it belongs: its example, part and objective, the example first. */
  place: string;
  /** What two applications of one episode have in common: place, representation and skill. */
  method: string;
  /** Its printed questions, each lettered part counted. */
  load: number;
  /** The shared instruction it leaves standing for an application that prints only data. */
  standing?: string;
}

/**
 * The applications that may share an episode, as groups of unit ids in printed order. Two
 * units of different groups never do. An application in no group keeps an episode of its own.
 *
 * Both units print one same reference, to one example of this lesson printed before them. They
 * stand in one part and objective, one right after the other with nothing to teach between
 * them, and together hold no more questions than a solution episode may
 * ({@link EXERCISES_PER_SLIDE}). One example can still have applications of two skills, so
 * every question of both has to be read as asking for the same thing in the same way
 * ({@link skillOf}): what is not read is never taken for alike. One that prints its solution,
 * or needs the answer of another question, is revealed in its own place, and a proof fills an
 * episode by itself.
 */
export function applicationGroupsOf(
  applicationUnitIds: readonly string[],
  input: MathPlannerProjectionInput,
): string[][] {
  const units = [...input.units].sort((a, b) => a.order - b.order);
  const position = new Map(units.map((unit, index) => [unit.id, index]));
  const textOf = (id: string) => units[position.get(id) ?? -1]?.text ?? '';
  const book = new Map(input.book.units.map((unit) => [String(unit.contentUnitId), unit]));
  const objectiveOf = new Map(
    input.bookParts.parts.map((part) => [part.partIndex, part.objectiveRef]),
  );
  const examples = numberedExamplesOf(input.book.units, textOf);
  const labels = new Set([...input.placementOnlyIds, ...input.coverage.labelOnlyIds].map(String));

  /** `before`: the application right before it, when nothing is printed between them. */
  const applicationOf = (id: string, before: Application | null): Application | null => {
    const text = textOf(id);
    // An example named with its page: which lesson's it is, nothing here proves.
    if (printsExamplePage(text)) return null;
    const unit = book.get(id);
    const objective = unit?.partIndex === undefined ? undefined : objectiveOf.get(unit.partIndex);
    const blocks = referenceBlocksOf(text, true);
    // Another example in its own words: which one it applies is not certain.
    if (blocks.some(({ lines }) => lines.some(mentionsAnExample))) return null;
    const references = blocks.map(({ reference }) => reference);
    const [reference] = references;
    if (unit?.element !== 'worked_example' || objective === undefined) return null;
    if (
      !reference ||
      references.some((other) => other.status !== 'read' || other.numbers.length !== 1) ||
      new Set(references.map((other) => other.status === 'read' && other.numbers[0])).size !== 1
    )
      return null;
    const number = reference.status === 'read' ? reference.numbers[0]! : 0;
    const example = examples.get(number);
    if (example === undefined || position.get(example)! >= position.get(id)!) return null;
    // A real example, a check, or teaching printed after the tasks is more than an application.
    const after = taskSpanOf(text)?.after;
    if (
      exampleTitleOf(text) !== null ||
      checkHeadingsOf(text).length > 0 ||
      (after !== undefined && hasTeachingContent(text.slice(after)))
    )
      return null;
    const plain = folded(text);
    const extra = extraPartsOf(text);
    if (
      extra === null ||
      [ASKS_A_PROOF, PRINTS_A_SOLUTION, LEANS_ON_ANOTHER].some((form) => form.test(plain))
    )
      return null;
    const place = JSON.stringify([number, unit.partIndex, objective]);
    const read = skillOfUnit(text, before?.place === place ? before.standing : undefined);
    if (!read) return null;
    return {
      id,
      place,
      method: JSON.stringify([place, ASKS_A_DRAWING.test(plain), read.skill]),
      load: applicationItemsOf(text).length + extra,
      ...(read.standing ? { standing: read.standing } : {}),
    };
  };
  /** A unit that says nothing: a figure's own mark, or a label naming the same example. */
  const saysNothing = (id: string, place: string) => {
    const text = textOf(id);
    if (!/\p{L}/u.test(text)) return true;
    const reference = bareReferenceOf(text);
    if (reference.status === 'read')
      return reference.numbers.length === 1 && place.startsWith(`[${reference.numbers[0]},`);
    return reference.status === 'none' && labels.has(id);
  };

  const groups: Application[][] = [];
  let last: Application | null = null;
  for (const id of [...applicationUnitIds].sort((a, b) => position.get(a)! - position.get(b)!)) {
    const previous: Application | null = last;
    const between = units.slice((position.get(previous?.id ?? '') ?? 0) + 1, position.get(id));
    const isNext =
      previous !== null && between.every((unit) => saysNothing(unit.id, previous.place));
    const next = applicationOf(id, isNext ? previous : null);
    const group = groups.at(-1);
    if (
      next &&
      isNext &&
      group &&
      next.method === previous.method &&
      group.reduce((sum, { load }) => sum + load, next.load) <= EXERCISES_PER_SLIDE
    )
      group.push(next);
    else if (next) groups.push([next]);
    last = next;
  }
  return groups.filter((group) => group.length > 1).map((group) => group.map(({ id }) => id));
}
