/**
 * Mathematics Planner V3: a check the book prints INSIDE another unit's passage (an example
 * with its «تحقق من فهمك» in the same unit) keeps the learner's own attempt.
 *
 * The board already holds an attempt natively for a cited unit typed as a check. An embedded
 * check has no unit of its own, so its exact printed words are offered to that same decision
 * as a check, for the one episode that hosts it. Nothing else changes: the unit, its text and
 * what every other reader of the lesson gets stay as they were.
 *
 * What the board really holds is then read from the finished scene. A turn on the check counts
 * only when, in this order, the whole printed question and its figure are on the board, nothing
 * gives its answer or its method away, the lesson really stops for the learner, and the
 * solution follows. The numbers of a stop alone never prove which task it is on.
 */
import type { OutlineDiagnostic } from '@openmaic/generation';

import { compareEquations, evaluate, parseMath } from '@/lib/math-evaluator';
import { promptCalculationValue } from '@/lib/server/teaching-package/activity-key-authority';
import { withoutMathMarks } from '@/lib/server/teaching-package/check-quiz-keys';
import {
  arabicNumberWords,
  normalizeGuideUnit,
} from '@/lib/server/teaching-package/guide-answer-compare';
import {
  parseGuideLabel,
  type GuideOutlinePlan,
  type KeyedGuideItem,
} from '@/lib/server/teaching-package/guide-answers';
import { canvasLines } from '@/lib/server/teaching-package/guide-answer-guard';
import { checkItemLabels } from '@/lib/server/teaching-package/hidden-step-types';
import {
  taskConflict,
  withoutListMarks,
} from '@/lib/server/teaching-package/math-planner-agreement';
import {
  boardAfter,
  boardSteps,
  boardTitles,
  checkEpisodes,
  cites,
  episodeOf,
  episodesOf,
  inNotation,
  isAbout,
  isFigure,
  stopsOf,
  textLines,
  visible,
  withBreaks,
  type BoardObject,
  type BoardStep,
  type HeldAction,
  type SourceFigure,
  type Stop,
} from '@/lib/server/teaching-package/math-planner-board';
import { needsFigure } from '@/lib/server/teaching-package/math-planner-figures';
import { askedItem } from '@/lib/server/teaching-package/math-planner-identity';
import {
  checkHeadingsOf,
  folded,
  printedItemOf,
  westernDigits,
} from '@/lib/server/teaching-package/math-planner-items';
import type { SceneOutline } from '@/lib/types/generation';
import type { QuizQuestion } from '@/lib/types/stage';
import type { KafuoTeacherGuideItem } from '@/lib/types/teaching-package';

/** One printed check that owes the learner a turn: its exact words, nothing after them. */
export interface EmbeddedHold {
  unitId: string;
  taskId: string;
  /** It has an episode of its own. Absent: it is printed inside an example, which hosts it. */
  own?: true;
  text: string;
  /** The figures proved to be the check's own, by id and bytes. Absent: none was proved. */
  figures?: SourceFigure[];
  /**
   * Whether the teacher guide's own answer to the check is approved, never the answer. Only
   * an approved one can grade the learner: one that is only settled cannot. Absent: the guide
   * holds none for it.
   */
  guideAnswer?: 'approved' | 'unapproved';
}

export type EmbeddedHoldStatus =
  /** A real turn on the check, graded on an answer that is verified. */
  | 'graded'
  /** A real turn on the check whose answer is not verified: ungraded, never a defect. */
  | 'stopped'
  /** No real turn on the check. */
  | 'not_held';

/** Why a check is not held as it must be. Any problem is a defect. */
export type EmbeddedHoldProblem =
  /** The question is there and the lesson never stops for the learner after it. */
  | 'missing_pause'
  /** The answer or the method is given before the stop. */
  | 'revealed_early'
  /** What is asked before the stop, or by it, is not the whole printed check. */
  | 'wrong_task'
  /** The turn stands in another episode than the worked example the check is printed in. */
  | 'wrong_host'
  /** A separate episode repeats the attempt that the host has. */
  | 'duplicate'
  /** The check's own figure is not on the board during the turn. */
  | 'figure_not_shown'
  /** Nothing after the stop solves the check, or what does gives another answer than its own. */
  | 'solution_missing';

/** What the lesson proves of the solution after the stop. */
export type HeldSolution =
  /** It reaches the check's known answer: worked out from its own words, or approved. */
  | 'verified'
  /** It works on the check's own givens. No answer is known, so a wrong one looks the same. */
  | 'unverified';

export interface EmbeddedHoldRecord {
  unitId: string;
  taskId: string;
  outlineId: string | null;
  status: EmbeddedHoldStatus;
  problem?: EmbeddedHoldProblem;
  /**
   * Only with `revealed_early`, and only when the turn itself has no fault: the earlier Scene
   * that answers the check, by its plan id, else by its own. Writing the episode of the turn
   * again settles nothing then.
   */
  revealedIn?: string;
  /** Another worked example reaches the printed equation inside its derivation. */
  intermediate?: true;
  /** Only for a check that is held and proved. A graded one is always `verified`. */
  solution?: HeldSolution;
  /**
   * Only for a check with its own episode, and only `stopped`: the lesson stops for the learner,
   * and nothing proves whether what stands there is this check, whole and solved.
   */
  unproved?: true;
  /** Inconclusive evidence for review only, never a proven fault. */
  evidenceGap?: EmbeddedHoldProblem;
}

export const EMBEDDED_CHECK_WITHOUT_EPISODE = 'EMBEDDED_CHECK_WITHOUT_EPISODE';
export const EMBEDDED_CHECK_REPEATED = 'EMBEDDED_CHECK_REPEATED';
export const EMBEDDED_CHECK_NOT_HELD = 'EMBEDDED_CHECK_NOT_HELD';

// ── The episode that hosts it ───────────────────────────────────────────────────────

const HOST_ROLE = 'worked_example';

const isEpisode = (outline: SceneOutline) => outline.type === 'whiteboard-episode';

/**
 * The one episode that hosts the unit's embedded check: the worked example the check is
 * printed in. That is the first one about the unit, else the first that cites it. A separate
 * check episode never hosts it: the check would be asked away from its example, or twice.
 */
export const embeddedHoldHost = (
  outlines: readonly SceneOutline[],
  unitId: string,
): SceneOutline | undefined => episodeOf(outlines, HOST_ROLE, unitId);

/** What the native attempt decision reads for this episode, beside the lesson's own units. */
export function embeddedCheckUnitsOf(
  outline: Pick<SceneOutline, 'id'>,
  outlines: readonly SceneOutline[],
  holds: readonly EmbeddedHold[],
  sourceText?: ReadonlyMap<string, string>,
): Array<{ id: string; text: string; subtype: 'CHECK_UNDERSTANDING' }> {
  return holds
    .filter((hold) => {
      if (!hold.own) return embeddedHoldHost(outlines, hold.unitId)?.id === outline.id;
      // The board still needs the whole unit for teaching. For the learner turn
      // alone prefer its verified task span when a separate lesson passage follows.
      const source = sourceText?.get(hold.unitId)?.trim();
      return (
        !!source &&
        !!hold.text.trim() &&
        source.startsWith(hold.text + '\n') &&
        checkEpisodes(outlines, hold.unitId)[0]?.id === outline.id
      );
    })
    .map((hold) => ({ id: hold.unitId, text: hold.text, subtype: 'CHECK_UNDERSTANDING' }));
}

/** A plan with no episode that can hold the check, or with two, never goes on silently. */
export function embeddedHoldDiagnostics(
  outlines: readonly SceneOutline[],
  holds: readonly EmbeddedHold[],
): OutlineDiagnostic[] {
  return holds.flatMap((hold): OutlineDiagnostic[] => {
    const { unitId, taskId } = hold;
    // The plan's own rules already ask for the episode of a check that is a unit.
    if (hold.own) return [];
    const host = embeddedHoldHost(outlines, unitId);
    const at = (outlineIndex: number) => ({
      disposition: 'admin_correctable' as const,
      ...(outlines[outlineIndex] ? { outlineIndex, outlineId: outlines[outlineIndex]!.id } : {}),
      // The correction editor sets an episode's teaching role through this field.
      field: 'contentRole',
    });
    if (!host) {
      return [
        {
          ...at(outlines.findIndex((outline) => cites(outline, unitId))),
          code: EMBEDDED_CHECK_WITHOUT_EPISODE,
          allowedValues: [HOST_ROLE],
          message: `no worked example cites unit ${unitId}, whose passage prints the learner's check ${taskId}`,
        },
      ];
    }
    return outlines.flatMap((outline, index) => {
      const repeats =
        outline.id !== host.id &&
        isEpisode(outline) &&
        ((outline.teachingRole === 'check_understanding' && cites(outline, unitId)) ||
          (outline.teachingRole === HOST_ROLE && isAbout(outline, unitId)));
      return repeats
        ? [
            {
              ...at(index),
              code: EMBEDDED_CHECK_REPEATED,
              message: `the check ${taskId} stays in episode ${host.id}, with the example of unit ${unitId}: this one repeats it`,
            },
          ]
        : [];
    });
  });
}

// ── One notation ────────────────────────────────────────────────────────────────────

const FRAC = /\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu;
/** One notation for comparing: signs and names as the book and the board both write them. */
const plain = (text: string) =>
  withoutMathMarks(westernDigits(visible(text)))
    // «³⁄₅» and «½», as a guide types them.
    .replace(
      /[⁰¹²³⁴-⁹]+⁄[₀-₉]+|[¼-¾⅐-⅞]/gu,
      (one) => `(${one.normalize('NFKC').replace('⁄', ')/(')})`,
    )
    .replace(/⁄/gu, '/')
    .replace(/\\(?:begin|end)\s*\{[^{}]*\}|&/gu, ' ')
    .replace(/\\(?:overline|overrightarrow|overleftrightarrow|vec)\s*\{([^{}]*)\}/gu, ' $1 ')
    .replace(/\\(?:text|mathrm)\s*\{([^{}]*)\}/gu, ' $1 ')
    .replace(/\^\s*\{?\s*\\circ\s*\}?|°/gu, '')
    .replace(/\^\s*\{\s*(\w)\s*\}/gu, '^$1')
    .replace(/\^\s*\{([^{}]*)\}/gu, '^($1)')
    .replace(/²/gu, '^2')
    .replace(/³/gu, '^3')
    // The number under a name belongs to the name: «x_1 = -3» says nothing of 1.
    .replace(/_\s*(?:\{([^{}]*)\}|(\w))/gu, (_, group: string | undefined, one: string) =>
      [...(group ?? one)]
        .map((sign) => (/\d/u.test(sign) ? String.fromCharCode(0x2080 + Number(sign)) : 'ₙ'))
        .join(''),
    )
    // A number against a fraction of numbers is one mixed number.
    .replace(/(?<![\d.])(\d+)\s*\\(?:d|t)?frac\s*\{(\d+)\}\s*\{(\d+)\}/gu, '($1+$2/$3)')
    .replace(FRAC, '($1)/($2)')
    .replace(/\\sqrt\s*\{([^{}]*)\}/gu, '√($1)')
    .replace(FRAC, '($1)/($2)')
    .replace(/\\pi(?![A-Za-z])/gu, 'π')
    .replace(/\\pm(?![A-Za-z])/gu, '±')
    .replace(/\\(?:times|cdot)(?![A-Za-z])|\*/gu, '×')
    .replace(/\\div(?![A-Za-z])/gu, '÷')
    .replace(/\\angle(?![A-Za-z])/gu, '∠')
    .replace(/\\triangle(?![A-Za-z])/gu, '△')
    .replace(/\\cong(?![A-Za-z])/gu, '≅')
    .replace(/\\parallel(?![A-Za-z])/gu, '∥')
    .replace(/\\perp(?![A-Za-z])/gu, '⊥')
    .replace(/\\approx(?![A-Za-z])/gu, '≈')
    .replace(/\\leq?(?![A-Za-z])/gu, '≤')
    .replace(/\\geq?(?![A-Za-z])/gu, '≥')
    .replace(/\\(?:left|right|,|;|!|quad|qquad)(?![A-Za-z])/gu, ' ')
    // The book's «ص = 4س + 6» and the board's «y = 4x + 6» are one line.
    .replace(/(?<!\p{L})س(?!\p{L})/gu, 'x')
    .replace(/(?<!\p{L})ص(?!\p{L})/gu, 'y')
    .replace(/[−–]/gu, '-')
    .replace(/[${}]/gu, '');
const rounded = (value: number) => String(Number(Math.abs(value).toFixed(6)));
const FRACTION = /(?<![\d.])\(?(\d+(?:\.\d+)?)\)?\s*\/\s*\(?(\d+(?:\.\d+)?)\)?(?!\.?\d)/gu;
/** A fraction as the one number it is, so that «ثلاثة أرباع» and 3/4 are the same. */
const inDecimals = (text: string) =>
  text
    .replace(FRACTION, (whole, over: string, under: string) =>
      Number(under) === 0 ? whole : rounded(Number(over) / Number(under)),
    )
    .replace(/\d+\.\d{7,}/gu, (value) => rounded(Number(value)));
/** The same without its spaces, a product written by brackets as one written by its sign. */
const compact = (text: string) =>
  plain(text)
    .replace(/\s+/gu, '')
    .replace(/(?<=[\d)])×(?=[A-Za-z(∠])/gu, '')
    .replace(/(?<=\d)\((\d+(?:\.\d+)?)\)/gu, '×$1');
const signsOf = (text: string) => inDecimals(compact(text));

/** A number that only names something: an angle («\angle 3») or the item's own label («1)»). */
const NAMES = /(?:∠|زاوي(?:ة|ه|تان|تين)\s)\s*\d+|^\s*\(?\d+\s*[A-H]?\s*\)/gmu;
const digitsOf = (text: string) =>
  [...plain(text).matchAll(/\d+(?:\.\d+)?/gu)].map(([value]) => String(Number(value)));
/** The values a text gives, each as often as it gives it, without the numbers that only name. */
const valuesOf = (text: string) => digitsOf(plain(text).replace(NAMES, ' '));
/** Every number a text writes or says in words, in any reading: for what is not new. */
const numbersOf = (text: string) => {
  const read = plain(inNotation(text));
  return new Set([...digitsOf(read), ...digitsOf(inDecimals(read))]);
};
/** Whether `part` holds nothing `whole` does not, a repeated value counted each time. */
const within = (part: readonly string[], whole: readonly string[]) => {
  const left = [...whole];
  return part.every((value) => {
    const at = left.indexOf(value);
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
};

const linesOf = (texts: readonly string[]) =>
  texts.flatMap((text) => text.split('\n')).filter((line) => line.trim() !== '');
const sentencesOf = (text: string) =>
  text
    .replace(/\\\\(?![()[\]])/gu, '\n')
    .split(/(?<=(?<!\d)!|[؟?؛\n]|\.(?!\d))/u)
    .filter((sentence) => sentence.trim() !== '');
/**
 * The label of an item or a line: «2)», «(2)», «2. », and the book's «(2 اكتب», whose bracket
 * the page turned round. A bracket or a number that is worked on is none.
 */
const LABEL =
  /^\s*(?:\(?\s*[\d٠-٩]+\s*[A-H]?\s*\)(?=\s+(?:[^\s\d+×÷/*=(-]|\d.*[=<>])|\s*$)|\(\s*[\d٠-٩]+\s*[A-H]?\s+(?=[\u0600-\u06FF\\])|[\d٠-٩]+\s*[.-]\s+(?=[\u0600-\u06FF]))/u;
/** The words before a name or a value that say what kind of thing it is, folded. */
const KIND = /(?<!\p{L})[وف]?(?:ال)?(?:قطعه|زاويه|مثلث|ضلع|مستقيم|قياس|طول)\s+(?=∠|△|[A-Z])/gu;
/** «الزاوية 3» names an angle as «∠3» does. */
const withAngles = (text: string) =>
  text.replace(/(?<!\p{L})[وفبل]?(?:ال|لل)?زاوي[هة]\s+(\d+|[A-Z]{1,3}(?![A-Za-z]))/gu, ' ∠$1 ');
/** Whether the signs stand in the text, with no number cut in two. */
function isPrinted(signs: string, text: string): boolean {
  const cuts = (inside: string | undefined, outside: string | undefined) =>
    /[\d.]/u.test(inside ?? '') && /\d/u.test(outside ?? '');
  if (signs === '') return true;
  for (let at = text.indexOf(signs); at >= 0; at = text.indexOf(signs, at + 1))
    if (!cuts(signs[0], text[at - 1]) && !cuts(signs.at(-1), text[at + signs.length])) return true;
  return false;
}
/** The Arabic words of a text, folded, and what is left of one without what is joined to it. */
const wordsOf = (text: string) => folded(text).match(/[\u0621-\u064A]{2,}/gu) ?? [];
function stemOf(word: string): string {
  const bare = folded(word).replace(/^[وف]?(?:بال|كال|لل|ال|[بلك](?=\p{L}{4}))?(?=\p{L}{2})/u, '');
  const stem = bare.replace(/(?:تها|تهم|ته|ها|هما|هم|ه|تان|تين|ان|ين|ات)$/u, '');
  return stem.length > 1 ? stem : bare;
}
/** Signs that notation is made of. A comma stands inside a number only between two digits. */
const NOTATION = /(?:[\dA-Za-z₀-₉ₙ∠△()[\]|√π±%:+\-×÷/^.<>≤≥≅∥⊥≈=\s]|(?<=\d),(?=\d))+/gu;
/** What goes on where a run stops: a name in one Arabic letter, a unit in a sum, another sign. */
const GOES_ON =
  /^(?:(?!و)\p{L}(?!\p{L})|\p{L}+\s*[+\-×÷/^(=]|و?الباق|[^\s\p{L}،,.؛;:؟?)\]»"'(–—])/u;
interface Run {
  run: string;
  /** It is a piece of something longer that is not read whole: nobody can say if it holds. */
  isCut: boolean;
  /** All that comes before it, what stands between it and the run before, and all after it. */
  lead: string;
  before: string;
  after: string;
}
/** The runs of notation in a text, what is said in words written out. */
const piecesIn = (text: string): Run[] =>
  sentencesOf(text).flatMap((sentence) => {
    // «الزاوية أربعة ثمانية إكس»: two numbers side by side are no one number.
    const parts = withAngles(plain(inNotation(sentence)).replace(LABEL, ' '))
      .replace(KIND, ' ')
      .split(/(?<=\d)\s+(?=\d)/u);
    return parts.flatMap((part, index) => {
      let read = 0;
      return [...part.matchAll(NOTATION)].flatMap((match): Run[] => {
        const [raw] = match;
        const before = part.slice(0, match.index);
        const after = part.slice(match.index + raw.length);
        const between = part.slice(read, match.index);
        const run = raw
          .replace(/^[\s.:]+|[\s.:=+×÷/([-]+$/gu, '')
          .replace(/^\(([^()]*[=<>][^()]*)\)$/u, '$1');
        if (run === '') return [];
        const isCut =
          (before === ''
            ? index > 0
            : /^[+\-×÷/^)\]]/u.test(raw.trim()) && /\p{L}\s*$/u.test(before)) ||
          (!/^\s/u.test(raw) && /[^\s\p{L}،,.:؛;(«"'[]$/u.test(before)) ||
          (after === '' ? index < parts.length - 1 : GOES_ON.test(after)) ||
          /[+\-×÷/^]\s*$/u.test(raw);
        read = match.index + raw.length;
        return [{ run, isCut, lead: before, before: between, after }];
      });
    });
  });
const runsIn = (text: string) => piecesIn(text).map(({ run }) => run);
/** The variables a text names. The «m» of a measure is none, nor is the name of an axis. */
const lettersOf = (text: string) =>
  [
    ...plain(inNotation(text)).matchAll(
      /(?<![A-Za-z\\]|محور\s+)[a-z](?![A-Za-z∠])(?!\s*[-–]?\s*(?:axis|intercept))/gu,
    ),
  ].map(([letter]) => letter);

// ── The printed check ───────────────────────────────────────────────────────────────

/** A record of the teacher guide, as the attempt holds it. */
type GuideRecord = Pick<KafuoTeacherGuideItem, 'contentUnitId' | 'label' | 'status'> &
  Partial<Pick<KafuoTeacherGuideItem, 'answer'>>;

/** What the check comes to, from its own words or approved by the guide. */
interface KnownAnswer {
  /** One number, and what it is the value of when the answer says so («x = 5»). */
  value?: number;
  subject?: string;
  unit?: string;
  /** Any other answer, in its own words or as an equation. */
  text?: string;
}

/** What the judgement below reads of one printed check. */
interface PrintedCheck {
  /** Its words, without the box's title and its own number. */
  task: string;
  /** The same as one run of signs, to tell what is only read out from what is worked out. */
  printed: string;
  /** The same line by line, without the labels of its parts. */
  lines: string[];
  /** Its own numbers in the book, «2» of «2)». */
  labels: Set<string>;
  /** The values it gives, digit by digit. */
  values: string[];
  /** The same, each once and a fraction as one number. */
  givens: string[];
  /** Every number it prints, the names' too. */
  numbers: Set<string>;
  /** The things it names («∠ABC», «AB»), and the points they are made of. */
  names: string[];
  points: Set<string>;
  letters: Set<string>;
  /** The words of it, and of what it asks for («قيمة», «المساحة»), as stems. */
  stems: Set<string>;
  asked: Set<string>;
  /** Which word stands before each value: «ميله 4» is not «مقطعه 4». */
  holders: Map<string, Set<string>>;
  /** What it asks for, when that is a name or a variable («∠3», «x»). */
  unknowns: string[];
  /** What it comes to, when that is one number and it is known. */
  result: number | null;
  known: KnownAnswer[];
  /** Every item of it has a known answer. */
  isKnown: boolean;
  /** What two of its givens make in one operation: the first line of a solution. */
  firstResults: Set<string>;
  figures: NonNullable<EmbeddedHold['figures']>;
  needsFigure: boolean;
  /** Every number the unit prints outside the check, and its text as one run of signs. */
  elsewhere: Set<string>;
  around: string;
  /** Whether the unit prints this answer outside the check, as the example's own. */
  isAround: (answer: KnownAnswer) => boolean;
  /** All that the unit of a check with its own episode prints. */
  page?: string;
  /** An example prints it: a value of the example proves nothing of the check. */
  isInside?: true;
  /** It is one part of a check, asked by itself. */
  isPart?: true;
}

/** «قيمة 6x + 17 إذا كان x = 8» → 65. Null when its own words do not give every variable. */
function resultOf(task: string): number | null {
  const text = folded(plain(task));
  const given = new Map(
    [...text.matchAll(/(?<![A-Za-z\d.)])([a-z])\s*=\s*(-?\d+(?:\.\d+)?)(?![\w(])/gu)].map(
      ([, name, value]) => [name!, value!],
    ),
  );
  const asked = /قيمه\s+(?:العباره\s+|المقدار\s+)?([\da-z+\-×÷/^().\s]*[\da-z)])/u.exec(text)?.[1];
  if (!asked || !/[a-z]/u.test(asked)) return null;
  const letters = [...new Set(asked.match(/[a-z]/gu))];
  if (letters.some((name) => !given.has(name))) return null;
  const expression = asked
    .replace(/(?<=[\d)a-z])\s*(?=[a-z(])/gu, '×')
    .replace(/[a-z]/gu, (name) => `(${given.get(name)!})`);
  return promptCalculationValue(`احسب ${expression}`);
}

const isNumber = (side: string) => /^-?\d+(?:\.\d+)?$/u.test(side);
/** What a side of an equation comes to, when it is numbers alone and can be read one way. */
function amountOf(side: string): number | null {
  if (isNumber(side)) return Number(side);
  if (!/\d/u.test(side) || !/^[\d+\-×÷/().√^]+$/u.test(side)) return null;
  if (!/[√^]/u.test(side)) return promptCalculationValue(`احسب ${side}`);
  if (/[÷/]\(?\d+\)?[(√]/u.test(side)) return null;
  const parsed = parseMath(side, 'plain');
  const result = parsed.ok && parsed.kind === 'expression' ? evaluate(parsed.ast, {}) : null;
  return result?.ok && Number.isFinite(result.value) ? result.value : null;
}
/**
 * Whether two sides come to the same, as they are written: «3.33» stands for 10 ÷ 3, and 18
 * never for 17.5. `places` is how much of the last written decimal may be off.
 */
function isSameAmount(a: string, b: string, places: number): boolean {
  const [x, y] = [amountOf(a), amountOf(b)];
  if (x === null || y === null) return false;
  const decimals = [a, b].filter(isNumber).flatMap((side) => side.split('.')[1]?.length ?? []);
  const off = decimals.length > 0 ? places * 10 ** -Math.min(...decimals) : 0;
  return Math.abs(x - y) <= off + 1e-9;
}

/**
 * The guide's approved answers to what the check prints. No other status is an answer, and
 * with no printed label only the unit's one record can be the check's.
 */
function approvedAnswers(
  { unitId }: EmbeddedHold,
  labels: ReadonlySet<string>,
  guideItems: readonly GuideRecord[],
): KnownAnswer[] {
  const records = guideItems.filter((item) => String(item.contentUnitId) === unitId);
  const own = records.filter(({ label }) => {
    if (labels.size === 0) return records.length === 1;
    const { number, letter } = parseGuideLabel(label);
    return labels.has(`${number ?? ''}${letter ?? ''}`);
  });
  return own.flatMap(({ status, answer }): KnownAnswer[] => {
    if (status !== 'approved' || !answer) return [];
    if (answer.type === 'number') return [{ value: answer.value, unit: answer.unit }];
    // An option's letter or a truth value stands in no line of a solution.
    if (answer.type !== 'text') return [];
    const parts = answer.value.split(/[,،؛;]|\s(?:أو|او|و|or|and)\s/u);
    if (!parts.every((part) => part.includes('='))) return [{ text: answer.value }];
    return parts.map((part) => {
      const [subject, right = '', ...more] = compact(part).split('=');
      const value = more.length > 0 ? null : amountOf(right);
      return value === null ? { text: part.trim() } : { subject, value };
    });
  });
}

/** The words that open a request, folded. «دوركم» and «معكم» are none. */
const REQUEST =
  /(?<!\p{L})[وف]?(?:(?:اوجد|احسب|اثبت|حدد|اكتب)(?:وا|ي)?|بين ان|ما قيمه|ما قياس|كم)(?!\p{L})/u;
/** What a request asks for: «أوجد مساحة المستطيل», «ما نوع الزاوية». */
const ASKED =
  /(?<!\p{L})[وف]?(?:اوجد|احسب|حدد|ما|كم)\s+(?:هو\s+|هي\s+|كلا?\s+من\s+)?([\u0621-\u064A]{3,})(?:\s+([\u0621-\u064A]{3,}))?/u;

/** The word before each value of a text, as a stem: «ميله 4» → 4 is a «ميل». */
function holdersIn(text: string): Map<string, Set<string>> {
  const holders = new Map<string, Set<string>>();
  const read = plain(inNotation(text)).replace(LABEL, ' ');
  for (const match of read.matchAll(/([\u0621-\u064A]{2,})\s*[=:]?\s*-?(\d+(?:\.\d+)?)/gu)) {
    const value = String(Number(match[2]));
    holders.set(value, (holders.get(value) ?? new Set()).add(stemOf(match[1]!)));
  }
  return holders;
}

function printedCheck(
  hold: EmbeddedHold,
  unitText: string,
  guideItems: readonly GuideRecord[],
  around = unitText.replace(hold.text, '\n'),
): PrintedCheck {
  const heading = checkHeadingsOf(hold.text)[0];
  const own = withoutMathMarks(heading ? hold.text.slice(heading.to) : hold.text).trim();
  const task = own.replace(/^\(?\s*[\d٠-٩]+\s*[A-H]?\s*[).]\s*/u, '').replace(LABEL, '');
  const signs = folded(plain(task));
  const printed = signsOf(task);
  const names = [...signs.matchAll(/∠\s*[A-Z\d]+|(?<![A-Za-z])[A-Z]{2,}(?![a-z])/gu)].map(
    ([name]) => compact(name),
  );
  // The exponent of «x^2» is no value it gives.
  const values = inDecimals(
    plain(task)
      .replace(NAMES, ' ')
      .replace(/(?<=\p{L})\^\d/gu, ' '),
  );
  const givens = [...new Set(digitsOf(values))];
  const numbers = numbersOf(task);
  const request = signs.slice(Math.max(signs.search(REQUEST), 0));
  const labels = new Set(checkItemLabels(own));
  const worked = resultOf(task);
  const known = worked === null ? approvedAnswers(hold, labels, guideItems) : [{ value: worked }];
  const pairs = givens.flatMap((a, at) =>
    givens.slice(at + 1).map((b) => [Number(a), Number(b)] as const),
  );
  const total = givens.reduce((sum, value) => sum + Number(value), 0);
  const isGivenIn = (name: string) =>
    new RegExp(
      `${name.replace(/[()]/gu, '\\$&')}=-?\\d+(?:\\.\\d+)?(?![\\d.(A-Za-z+×÷/^-])`,
      'u',
    ).test(printed);
  const check: PrintedCheck = {
    task,
    printed,
    ...(hold.own ? { page: spaced(unitText) } : { isInside: true as const }),
    lines: linesOf([task.replace(PART_LABEL, '\n').replace(QUAD, '\n')]).map(signsOf),
    labels: new Set([...labels].flatMap(digitsOf)),
    values: valuesOf(task),
    givens,
    numbers,
    names: [...new Set(names)],
    points: new Set(names.flatMap((name) => name.match(/[A-Z]/gu) ?? [])),
    letters: new Set(lettersOf(task)),
    stems: new Set(wordsOf(signs).map(stemOf)),
    asked: new Set((ASKED.exec(request)?.slice(1) ?? []).filter(Boolean).map(stemOf)),
    holders: holdersIn(task),
    unknowns: [
      ...new Set(
        [
          ...request.matchAll(
            /∠\s*[A-Z\d]+|(?<![A-Za-z∠△])[A-Z]{2}(?![A-Za-z])|(?<![A-Za-z\d∠])(?:[a-z]\(-?\d+\)|[a-z](?![A-Za-z(]|\s*∠))/gu,
          ),
        ]
          .map(([name]) => compact(name))
          // «إذا كان x = 8» gives x: it is not what is asked for.
          .filter((name) => !isGivenIn(name)),
      ),
    ],
    result: known.length === 1 ? (known[0]!.value ?? null) : null,
    known,
    isKnown: known.length > 0 && known.length >= labels.size,
    firstResults: new Set(
      pairs
        .flatMap(([a, b]) => [a + b, a - b, a * b, a / b, b / a, total])
        .filter(Number.isFinite)
        .map(rounded)
        .filter((value) => !numbers.has(value)),
    ),
    figures: hold.figures ?? [],
    needsFigure: needsFigure(task),
    elsewhere: numbersOf(around),
    around: signsOf(around),
    isAround: (answer) =>
      readingsIn(around, true).some((reading) => givesAnswer(reading, answer, check)),
  };
  return check;
}

const asksCheck = (text: string, check: PrintedCheck) =>
  text.trim() !== '' &&
  askedItem(text, check.task, []) === 'bound' &&
  !setsOther([text], check, []);

// ── Another task in its place ───────────────────────────────────────────────────────

/** The one formula a question is on, and the value it gives each letter. */
interface Formula {
  form: string;
  given: ReadonlyMap<string, number>;
}
/** An Arabic letter that stands alone, as a variable does: «6ن + 17». «ب)» is a label. */
const aloneLetter = (letter: string) => new RegExp(`(?<!\\p{L})${letter}(?!\\p{L}|\\s*\\))`, 'gu');
/**
 * The one formula of a question, or null when it has none, more than one, or a piece that cannot
 * be read. A calculation without a letter is a question only where something asks for it.
 */
function formulaOf(text: string): Formula | null {
  // A dash before words marks an entry of a list. One before mathematics is its minus.
  const read = folded(withoutListMarks(visible(text))).replace(
    /^\s*(?:•\s+|[–—]\s+(?=[\u0621-\u064A]{2}))/gmu,
    ' ',
  );
  // «و» joins and «م» measures. The two letters of the book are read by `plain`.
  const names = [...new Set(read.match(aloneLetter('[\u0621-\u064A]')))].filter(
    (name) => !/[وسصم]/u.test(name),
  );
  const free = [...'nktabcduvw'].filter((name) => !read.includes(name));
  if (names.length > free.length) return null;
  const latin = names.reduce((out, name, at) => out.replace(aloneLetter(name), free[at]!), read);
  const pieces = piecesIn(latin);
  if (pieces.some(({ isCut }) => isCut)) return null;
  const given = new Map<string, number>();
  const forms = new Set<string>();
  for (const { run } of pieces) {
    const signs = compact(run).replace(/^=/u, '');
    if (/[A-Z∠△<>≤≥≅∥⊥≈]/u.test(signs)) return null;
    // «عند x = 8 هي 65»: what comes after the value is said of the whole.
    const [, name, value] = /^([a-z])=(-?\d+(?:\.\d+)?)(?:=.*)?$/u.exec(signs) ?? [];
    if (name !== undefined) {
      if (given.has(name) && given.get(name) !== Number(value)) return null;
      given.set(name, Number(value));
    } else if (signs.includes('=') || CALCULATES.test(signs)) forms.add(signs);
  }
  const [form, ...more] = forms;
  if (form === undefined || more.length > 0) return null;
  if (!/[a-z]/u.test(form) && !REQUEST.test(folded(text)) && !/[؟?]/u.test(text)) return null;
  return { form, given };
}

/** What a form comes to with these values, or null. */
function valueAt(form: string, values: ReadonlyMap<string, number>): number | null {
  // «1/2x» is read in two ways.
  if (/[÷/](?:[\d.]+[a-z(]|[a-z][a-z\d(])/u.test(form)) return null;
  const parsed = parseMath(form, 'plain');
  if (!parsed.ok || parsed.kind !== 'expression') return null;
  if (parsed.variables.some((name) => !values.has(name))) return null;
  const result = evaluate(parsed.ast, Object.fromEntries(values));
  return result.ok && Number.isFinite(result.value) ? result.value : null;
}

/**
 * Whether two questions are on the same formula with the same values, or certainly on another
 * one: the same numbers with another sign or operation. Null when neither is sure. What the only
 * letter is called says nothing.
 */
function agreementOf(mine: Formula, its: Formula): 'same' | 'other' | null {
  const lettersIn = ({ form }: Formula) => [...new Set(form.match(/[a-z]/gu))].sort();
  const [own, printed] = [lettersIn(mine), lettersIn(its)];
  const isRenamed = own.length === 1 && printed.length === 1;
  if (own.length > 0 && !isRenamed && own.join() !== printed.join()) return null;
  const named = (text: string) => (isRenamed ? text.replaceAll(own[0]!, printed[0]!) : text);
  const given = new Map([...mine.given].map(([name, value]) => [named(name), value]));
  let form = named(mine.form);
  // «6x + 17 = 65» says what the printed expression comes to.
  if (form.includes('=') && !its.form.includes('=')) {
    const open = form.split('=').filter((side) => amountOf(side) === null);
    if (open.length !== 1) return null;
    form = open[0]!;
  }
  if (form.includes('=') !== its.form.includes('=')) return null;
  const numbersIn = (text: string, values: ReadonlyMap<string, number>) =>
    [...digitsOf(text), ...[...values.values()].map(rounded)].sort().join();
  if (numbersIn(form, given) !== numbersIn(its.form, its.given)) return null;

  if (form.includes('=')) {
    const { verdict } = compareEquations(form, its.form, { syntax: 'plain' });
    if (verdict === 'equivalent') return 'same';
    const withoutSigns = (text: string) => text.replace(/[+-]/gu, '');
    return verdict === 'not_equivalent' || withoutSigns(form) === withoutSigns(its.form)
      ? 'other'
      : null;
  }
  const agree = (a: number | null, b: number | null) =>
    a === null || b === null ? null : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  // «6 × 8 + 17»: the values stand in the calculation itself.
  if (own.length === 0 && printed.length > 0) {
    const isSame = agree(valueAt(form, given), valueAt(its.form, its.given));
    return isSame === null ? null : isSame ? 'same' : 'other';
  }
  if ([...its.given].some(([name, value]) => given.has(name) && given.get(name) !== value))
    return 'other';
  const tries = [2, 3, 7].map((first) => {
    const values = new Map(printed.map((name, at) => [name, first + at]));
    return agree(valueAt(form, values), valueAt(its.form, values));
  });
  if (tries.includes(null)) return null;
  if (tries.includes(false)) return 'other';
  return [...its.given.keys()].every((name) => given.has(name)) ? 'same' : null;
}

/** Whether the printed question stands in a text, whatever stands beside it. */
function isWhole(text: string, { task }: PrintedCheck): boolean {
  const signsIn = (from: string) => folded(compact(from)).replace(/[.،؟?]+$/u, '');
  const signs = signsIn(task);
  if (signs === '' || !isPrinted(signs, folded(compact(text)))) return false;
  // «- 2x = 8» holds «2x = 8» letter for letter and is another equation.
  return !linesOf([withoutListMarks(visible(text))]).some((line) => {
    const [, own] = /^[-−–]([\da-z(√].*)$/iu.exec(signsIn(line)) ?? [];
    return own !== undefined && (signs.startsWith(own) || own.startsWith(signs));
  });
}
const calculatesIn = (text: string) => runsIn(text).some((run) => CALCULATES.test(compact(run)));
/** Whether a text states every value the check gives. */
const statesAll = (text: string, { values }: PrintedCheck) => {
  const stated = digitsOf(inNotation(text));
  return values.length > 0 && values.every((value) => stated.includes(value));
};

/**
 * Whether these texts certainly set another task on the check's own numbers: another sign,
 * another operation or another quantity, the median for the mean. What only words it otherwise,
 * leaves a part of it out or cannot be read is no such thing, and neither is anything beside the
 * check itself. `siblings` are its other parts.
 */
function setsOther(
  texts: readonly string[],
  check: PrintedCheck,
  siblings: readonly PrintedCheck[],
): boolean {
  const its = formulaOf(check.task);
  const verdicts = texts.map((text): 'same' | 'other' | 'target' | 'open' | null => {
    if (isWhole(text, check)) return 'same';
    const mine = formulaOf(text);
    const verdict = mine && its && agreementOf(mine, its);
    const isAsked = statesAll(text, check) && REQUEST.test(folded(text));
    // «احسب 124 - 37» is how an angle is found: its minus is no other sign of a printed value.
    const conflictWith = ({ task }: PrintedCheck) =>
      isAsked && calculatesIn(text) === calculatesIn(task) ? taskConflict(text, task) : undefined;
    const conflict = conflictWith(check);
    if (verdict === 'same') {
      // «نصف قيمة 6x + 17» is on the same formula and wants something else. «قيمة n» for
      // «قيمة x» only calls it otherwise.
      const named = (from: string) => [...new Set(lettersOf(from))].sort().join();
      const isRenamed = named(text) !== named(check.task);
      return conflict === 'target' && !isRenamed ? conflict : verdict;
    }
    const isAnothers = siblings.some((one) => {
      const own = mine && formulaOf(one.task);
      return isWhole(text, one) || (own && agreementOf(mine, own) === 'same');
    });
    if (isAnothers) return null;
    if (verdict === 'other') return verdict;
    if (conflict === 'sign' || conflict === 'operation') return 'other';
    // Another part may have the same values, and be what this asks in other words.
    if (conflict === 'target')
      return siblings.some((one) => conflictWith(one) === null) ? null : conflict;
    return conflict === null ? 'open' : null;
  });
  if (verdicts.includes('same')) return false;
  if (verdicts.includes('other')) return true;
  // A question on these values that nothing speaks against may be the check in other words, and
  // what stands beside it a step towards it.
  return verdicts.includes('target') && !verdicts.includes('open');
}

/** The sums, differences and products a text names, as stems. */
const joinsIn = (text: string) =>
  [...folded(text).matchAll(JOINS)].map(([word]) => stemOf(word)).filter((one) => one !== 'حاصل');
/** Quantities found on the way to another, never the other way round. Folded. */
const LEADS_TO: ReadonlyArray<readonly [step: RegExp, goal: RegExp]> = [
  [/(?<!\p{L})(?:ال)?(?:مساح[هت]|محيط)/u, /(?<!\p{L})(?:ال)?حجم/u],
  [/(?<!\p{L})(?:ال)?محيط/u, /(?<!\p{L})(?:ال)?مساح[هت]/u],
  [/(?<!\p{L})(?:ال)?ميل/u, /(?<!\p{L})(?:ال)?مقطع/u],
];
/**
 * Whether a prompt may ask for a step of the check: the sum on the way to a mean or to half of
 * that sum, the area of a base on the way to a volume, the value before its half. A product is
 * no step of a printed sum.
 */
function asksStep(prompt: string, { task }: PrintedCheck): boolean {
  const [asked, wanted] = [folded(prompt), folded(task)];
  if (LEADS_TO.some(([step, goal]) => step.test(asked) && !goal.test(asked) && goal.test(wanted)))
    return true;
  const [mine, printed] = [joinsIn(prompt), joinsIn(task)];
  if (mine.length > 0) return printed.length === 0 || mine.some((one) => printed.includes(one));
  const [own, its] = [formulaOf(prompt), formulaOf(task)];
  const isChanged = /(?:نصف|ضعف|مقلوب|باقي)/u.test(folded(prompt));
  return !isChanged && own !== null && its !== null && agreementOf(own, its) === 'same';
}
/** Whether a prompt certainly sets another task on the check's numbers, and no step of it. */
const promptSetsOther = (
  prompt: string,
  check: PrintedCheck,
  siblings: readonly PrintedCheck[],
): boolean =>
  setsOther([prompt, ...textLines(prompt)], check, siblings) &&
  !(asksStep(prompt, check) && taskConflict(prompt, check.task) === 'target');
/**
 * Whether a prompt under the printed question certainly asks for another quantity: «أوجد
 * الوسيط» where the check wants the mean. It leans on the values the board shows, so it need not
 * state them. «القيمة» and «الناتج» name no quantity: they may be short for the asked one.
 */
const asksOtherThing = (
  prompt: string,
  check: PrintedCheck,
  siblings: readonly PrintedCheck[],
): boolean =>
  !asksStep(prompt, check) &&
  !/قيمه|ناتج/u.test(folded(prompt)) &&
  [check, ...siblings].every(({ task }) => taskConflict(prompt, task) === 'target');

/** A text word by word, to find it whole in another. */
const spaced = (text: string) => ` ${folded(plain(text)).replace(/\s+/gu, ' ').trim()} `;
/** Whether a line stands in the book's own unit: a board that copies it gives nothing away. */
const isOfThePage = (line: string, { page }: PrintedCheck) => page?.includes(spaced(line)) ?? false;

/** What one thing on the board states, in the words of a question. */
function clauseOf(ink: string): string {
  const [heading] = checkHeadingsOf(ink);
  const words = (heading ? ink.slice(0, heading.from) + ink.slice(heading.to) : ink)
    .trim()
    .replace(/^\(?\s*[\d٠-٩]+\s*[A-H]?\s*\)\s*/u, '')
    .replace(LABEL, '');
  // A board asks for a thing by «المطلوب: X» or «X = ؟». What is to be proved stays as it is.
  const open = /^([^=<>]+?)\s*=\s*[?؟]+\s*$/u.exec(words)?.[1];
  const wanted = /^المطلوب\s*[:：]?\s*([^=<>≅]+)$/u.exec(words)?.[1];
  const named = open ?? (wanted?.includes('\\cong') ? undefined : wanted);
  return named ? `أوجد ${named.trim()}` : words;
}

/**
 * What a write says without the breaks the board put in to fit its line (`measureInk`). A break
 * the check prints itself, between the same two words, is the book's and stays.
 */
function unwrapped(ink: string, task: string): string {
  const between = (before: string, after: string) =>
    `${compact(/\S+\s*$/u.exec(before)?.[0] ?? '')}|${compact(/^\s*\S+/u.exec(after)?.[0] ?? '')}`;
  const breaksOf = (text: string) => {
    const lines = text.split('\n');
    return lines.slice(1).map((line, index) => between(lines[index]!, line));
  };
  const printed = new Set(breaksOf(task));
  const [first = '', ...rest] = ink.split('\n');
  const breaks = breaksOf(ink);
  return rest.reduce(
    (text, line, index) => `${text}${printed.has(breaks[index]!) ? '\n' : ' '}${line}`,
    first,
  );
}

/** A place left for the learner's own writing. */
const BLANK = /_{2,}|\.{3,}|…+|ـ{3,}/gu;
/** «الخطوة الأولى»: a place in the work, and no prime number. */
const STEP_NAME =
  /(?<!\p{L})(?:ال)?خطوة\s+(?:ال)?(?:أولى|اولى|ثانية|ثالثة|رابعة|أخيرة|اخيرة)(?!\p{L})/gu;
/** Words that can give more, or take something back: «موازٍ», «موجب», «بدون», «قرّب». Folded. */
const SAYS_MORE =
  /(?<!\p{L})[وف]?(?:ال)?(?:اذا|بشرط|علما|علمت|حيث|عدا|ليس\p{L}*|لا|بدون|لكن|غير|الا|قرب\p{L}*|يوازي|مواز\p{L}*|عمودي\p{L}*|متعامد\p{L}*|متواز\p{L}*|متطابق\p{L}*|متكامل\p{L}*|متتام\p{L}*|قائم\p{L}*|منتظم\p{L}*|موجب\p{L}*|سالب\p{L}*|زوجي\p{L}*|فردي\p{L}*|اولي\p{L}*|صحيح\p{L}*|متساوي\p{L}*)(?!\p{L})/gu;
/** What only speaks of the work itself, as stems: «خطوات الحل», «الإجابة», «كل الحلول». */
const OF_THE_WORK = new Set(
  'حل حلول خطو اجاب جواب مبرر تبرير سؤال سوال تحقق فهمك فهم معطي مطلوب ناتج كل جميع'.split(' '),
);

/** Whether a thing beside the question says more than the check: «موازٍ للمحور», «قرّب». */
const addsWords = (text: string, check: PrintedCheck) =>
  [...folded(text).matchAll(SAYS_MORE)].some(([word]) => !check.stems.has(stemOf(word)));
const isPiece = (ink: string, check: PrintedCheck) => {
  const signs = folded(compact(ink));
  return signs !== '' && folded(compact(check.task)).includes(signs);
};

/** Whether a thing beside the question is a frame: a heading, a time, a place to write. */
function isFrame(ink: string, check: PrintedCheck): boolean {
  const text = clauseOf(ink).replace(BLANK, ' ').replace(STEP_NAME, 'الخطوة');
  const words = wordsOf(text);
  if (words.length === 0 && digitsOf(text).every((value) => check.labels.has(value)))
    return lettersOf(text).length === 0 && !/[A-Z∠△]/u.test(plain(text));
  if (isPiece(text, check) && !words.every((word) => OF_THE_WORK.has(stemOf(word)))) return false;
  if (statedIn(text, check).length > 0 || addsWords(text, check)) return false;
  if (piecesIn(readOf(text, check)).some(({ run }) => /[A-Za-z∠△=<>]/u.test(run))) return false;
  const [verb, ...asked] = words;
  const isOther = (word: string) => !OF_THE_WORK.has(stemOf(word));
  if (verb && REQUEST.test(verb)) return !asked.some(isOther);
  return !words.some((word) => isOther(word) && check.stems.has(stemOf(word)));
}

/** Whether a thing beside the question says a part of it again, as it is: «الميل = 4». */
function isRestatement(ink: string, check: PrintedCheck): boolean {
  const text = clauseOf(ink)
    .replace(/^\s*(?:أوجد|المطلوب|المعطيات)\s*[:：]?/u, ' ')
    .replace(BLANK, '؟');
  if (addsWords(text, check)) return false;
  // «m∠3 = ؟», «المحيط = ؟», «y = ____»: what is asked for, never what is given.
  const wanted =
    /^([^؟?]+?)\s*[=:]?\s*[؟?]+\s*$/u.exec(text)?.[1]?.replace(/[،,\s]+$/u, '') ?? text;
  const signs = signsOf(wanted).replace(/^m(?=∠)/u, '');
  if (check.unknowns.includes(signs)) return true;
  if (/^[A-Za-z]$/u.test(signs))
    return /[؟?]/u.test(ink.replace(BLANK, '؟')) && !check.letters.has(signs);
  const values = statedIn(wanted, check);
  const holders = holdersIn(wanted);
  const isSame = values.every(
    (value) =>
      check.givens.includes(value) &&
      ([...(holders.get(value) ?? [])].some((stem) => check.holders.get(value)?.has(stem)) ||
        isPrinted(signs.replace(/،/gu, ','), check.printed.replace(/،/gu, ','))),
  );
  if (!isSame || runsIn(wanted).some((run) => isWorking(run, check))) return false;
  const named = compact(wanted).match(/∠\w+|[A-Z]{2,}/gu) ?? [];
  if (values.length === 0 && named.length > 0) return false;
  const words = wordsOf(wanted).map(stemOf);
  return (
    named.every((name) => check.names.includes(name)) &&
    (values.length > 0 || (words.length > 0 && words.every((stem) => check.stems.has(stem))))
  );
}

/**
 * Whether what stands on the board puts the whole check, its givens and its request. Words that
 * are only said are gone while the learner works, so they are no part of it. Two things on the
 * board are two clauses. A line break is read as it stands and as the board's own wrapping: it
 * adds no word, so either reading has to be the check itself. A frame beside it, or a part of
 * it said again, changes nothing. Anything else does.
 */
function putsCheck(ink: readonly string[], check: PrintedCheck): boolean {
  const reads = (texts: readonly string[]) => {
    const clauses = texts.map(clauseOf);
    const joined = (parts: readonly string[]) => parts.filter((part) => part !== '').join('، ');
    return (
      asksCheck(joined(clauses), check) ||
      asksCheck(joined(clauses.map((clause) => unwrapped(clause, check.task))), check)
    );
  };
  if (reads(ink)) return true;
  const framed = ink.filter((one) => !isFrame(one, check));
  if (framed.length < ink.length && reads(framed)) return true;
  const isMore = (one: string) => !isRestatement(one, check);
  const readsAll = (from: number, to: number) => {
    const part = framed.slice(from, to + 1);
    // The question reader is slow, and a part without every given is no question.
    const stated = part.flatMap((one) => digitsOf(one));
    return check.values.every((value) => stated.includes(value)) && reads(part);
  };
  // The question gives its own givens too, so what is said again is taken off its two ends only.
  const [first, last] = [framed.findIndex(isMore), framed.findLastIndex(isMore)];
  return framed.some((_, from) =>
    framed.some((__, to) => {
      const isWhole = from <= to && to - from + 1 < framed.length;
      return isWhole && (first < 0 || (from <= first && last <= to)) && readsAll(from, to);
    }),
  );
}

// ── What a text states ──────────────────────────────────────────────────────────────

/** A number that counts something of the lesson, or its time: «الخطوة 3», «صفحة 17», folded. */
const COUNTED =
  /(?:خطوه|جزء|مثال|درس|صفحه|فقره|فصل|وحده|شكل|دقيقه|ثانيه|مره|كل|step|part|page|figure)\s*(?:رقم\s*)?\(?\s*\d+(?:[-.]\d+)*|\d+\s*(?:ثاني|ثوان|دقيق|دق[اي][ئي]ق|مرات|مره|خطوات|محاولات|طرق)\p{L}*|(?<=\p{L}{2}(?:ين|ان)\s+)2(?![\d.])|^\s*\d+\s*-\s*\d+(?=\s+\p{L})/giu;
/** The number of a question, which counts nothing only when it is the check's own. */
const QUESTION_NUMBER =
  /(?:سؤال|تمرين|رقم|فهمك|تحقق|question|exercise)\s*(?:رقم\s*)?[:(]?\s*(\d+)(?:\s*[A-H](?![a-z]))?/giu;

/** The same where it is certainly a question's number, whichever question that is. Folded. */
const ASKED_NUMBER = /(?:سؤال|سوال|تمرين|question|exercise)\s*(?:رقم\s*)?\(?\s*\d+(?:\.\d+)?/giu;

/** A clause in one notation, without the numbers that only label or count. */
const readOf = (text: string, check: Pick<PrintedCheck, 'labels'>) =>
  plain(inNotation(text))
    .replace(LABEL, ' ')
    .replace(COUNTED, ' ')
    .replace(QUESTION_NUMBER, (words, number: string) => (check.labels.has(number) ? ' ' : words));
/** The values a text states, written or said. */
function statedIn(text: string, check: PrintedCheck): string[] {
  // The square of a unit is no value: «15 سم²».
  const read = readOf(text, check)
    .replace(NAMES, ' ')
    .replace(/(?<=[\p{L}])\s*\^\(?[23]\)?/gu, ' ');
  return [...new Set([...digitsOf(read), ...digitsOf(inDecimals(read.replace(/÷/gu, '/')))])];
}
/** The check's own givens a text uses, each once. */
const usedIn = (text: string, check: PrintedCheck) =>
  statedIn(text, check).filter((value) => check.givens.includes(value));
/** The things of the check a text names: «∠1», «AB». */
const namesIn = (text: string, { names }: PrintedCheck) => {
  const signs = compact(withAngles(plain(inNotation(text))));
  return names.filter((name) => isPrinted(name, signs));
};

/** Notation that works something out or states a relation, not a name or a lone value. */
const WORKING = /[\dA-Za-z₀-₉ₙ)\]|π%]\s*[+×÷/=<>≤≥≅≈∥⊥±-]\s*[\dA-Za-z([|√π±∠△-]|^\s*[=≅<>]\s*\S/u;
/** Whether a run of notation works on something the check itself does not print. */
function isWorking(run: string, check: PrintedCheck): boolean {
  if (!WORKING.test(run)) return false;
  const signs = signsOf(run);
  // «الميل = 4» reads a given out, and so does any piece of the printed words.
  const alone = /^=-?(\d+(?:\.\d+)?)$/u.exec(signs)?.[1];
  if (alone !== undefined) return !check.numbers.has(alone);
  // Read aloud, a formula loses its brackets.
  const bare = (text: string) => text.replace(/(?<=\d)[()]+(?=\d)/gu, '|').replace(/[()]/gu, '');
  if ([check.printed, ...check.lines].some((line) => isPrinted(bare(signs), bare(line))))
    return false;
  // «11 = 2x + 3» is the printed equation read from its other end.
  const sides = signs.split('=');
  return sides.length !== 2 || !isPrinted(`${sides[1]}=${sides[0]}`, check.printed);
}
/** Whether a run calculates, rather than names, gives or compares. */
const CALCULATES = /[+×÷√±]|(?<=[\dA-Za-z)])[-/^]|\d[a-zπ(]|\)\(/u;

/** One line of a board, or one thing said. */
interface Line {
  step: number;
  text: string;
  isInk: boolean;
}
/** One thing a line states in notation. A chain drawn line by line is one. */
interface Statement {
  run: string;
  isCut: boolean;
  /** The words just before it. */
  noun: string;
  /** Nothing but a unit stands beside it. */
  isAlone: boolean;
}
interface Reading extends Line {
  sentence: string;
  statements: Statement[];
}

const sidesOf = (run: string) => compact(run).split(/[=≈]/u);
/** What an equation is about. A measure and its angle are one thing here: «m∠3» is «∠3». */
const subjectOf = (run: string) => sidesOf(run)[0]!.replace(/^m(?=∠)/u, '');

/**
 * The lines, sentence by sentence, with what each states. On the board a line that opens with
 * «=» goes on from the one before, whatever words stand between, and so does «m∠3 = 118» after
 * «m∠3 = 131 - 23». A lone value goes on from nothing.
 */
function readingsOf(lines: readonly Line[]): Reading[] {
  let open: Statement | undefined;
  return lines.flatMap((line) =>
    sentencesOf(line.text).map((sentence): Reading => {
      const pieces = piecesIn(sentence);
      const statements = pieces.map(({ run, isCut, lead, before, after }): Statement => {
        const isFirst = before.trim() === '';
        const own: Statement = {
          run,
          isCut,
          // «قيمتها عند 6 تساوي 13»: the words before the other number still say what is 13.
          noun: run.startsWith('=') && wordsOf(before).length === 0 ? lead : before,
          isAlone: pieces.length === 1 && isFirst && wordsOf(after).length < 3,
        };
        if (!line.isInk) return own;
        const [subject = '', ...rest] = sidesOf(run);
        const last = open && sidesOf(open.run).at(-1)!;
        const goesOn =
          open !== undefined &&
          isFirst &&
          (subject === '' ||
            (rest.length > 0 &&
              !isNumber(subject) &&
              subject === sidesOf(open.run)[0] &&
              !isNumber(last!) &&
              amountOf(last!) !== null));
        const read: Statement = goesOn
          ? {
              ...own,
              run: `${open!.run} = ${rest.join(' = ')}`,
              isCut: isCut || open!.isCut,
              noun: open!.noun,
            }
          : own;
        if (/[=≈A-Za-z√]/u.test(run) || CALCULATES.test(compact(run))) open = read;
        else if (own.isAlone) open = undefined;
        return read;
      });
      return { ...line, sentence, statements };
    }),
  );
}
const readingsIn = (text: string, isInk = false) => readingsOf([{ step: 0, text, isInk }]);

// ── The answer, wherever it is given ────────────────────────────────────────────────

/** Words that hand over what something comes to, as stems. */
const HANDS_OVER = new Set('جواب ناتج نتيج اجاب قيم يطلع تطلع نطلع يعطي تعطي يصير تصير'.split(' '));
/** Whether a statement is about what the check asks for, by its name or by its noun. */
function isAboutAsked({ run, noun }: Statement, check: PrintedCheck): boolean {
  const subject = subjectOf(run);
  if (subject !== '' && check.unknowns.includes(subject)) return true;
  if (subject !== '' && amountOf(subject) === null) return false;
  return wordsOf(noun)
    .slice(-3)
    .map(stemOf)
    .some((stem) => check.asked.has(stem) || HANDS_OVER.has(stem));
}
/** The same without doubt: «الحد الأول» is not «الحد التالي», and «الناتج» may be a step's. */
function isSurelyAsked({ noun }: Statement, check: PrintedCheck): boolean {
  const stems = wordsOf(noun).slice(-3).map(stemOf);
  const at = stems.findIndex((stem) => check.asked.has(stem));
  return at >= 0 && stems.slice(at + 1).every((stem) => check.stems.has(stem));
}
/** One letter a board calls a result by, «A» or «d₁», and not one of the check's own. */
const isBoardName = (side: string, { letters }: PrintedCheck) =>
  /^[A-Za-z][₀-₉ₙ]?$/u.test(side) && !letters.has(side);
/** What a known number is the value of, when the answer or the check says so. */
const subjectOfAnswer = ({ subject }: KnownAnswer, { unknowns }: PrintedCheck) =>
  subject ?? (unknowns.length === 1 ? unknowns[0] : undefined);

const isSameEquation = (a: string, b: string) =>
  compareEquations(plain(a), plain(b), { syntax: 'plain' }).verdict === 'equivalent';
const TURNED: Record<string, string> = { '<': '>', '>': '<', '≤': '≥', '≥': '≤' };
/** «4 < x» and «x > 7 - 3» are «x > 4». Null when it is no comparison with one number. */
function comparisonOf(run: string): string | null {
  const [, left = '', sign = '', right = ''] =
    /^([^<>≤≥=]+)([<>≤≥])([^<>≤≥=]+)$/u.exec(compact(run)) ?? [];
  const [a, b] = [amountOf(left), amountOf(right)];
  if (/[a-z]/iu.test(left) && b !== null) return `${left}${sign}${b}`;
  return /[a-z]/iu.test(right) && a !== null ? `${right}${TURNED[sign]!}${a}` : null;
}

/** «cm^2», «سم²» and «سم مربع» are one unit. */
function unitKey(unit: string): string {
  const flat = plain(unit).replace(/مربع/u, '^2').replace(/مكعب/u, '^3');
  const power = /[23]/u.exec(flat)?.[0] ?? '';
  return normalizeGuideUnit(flat.replace(/\s*\^?[23]/gu, '')) + power;
}

/** Whether a statement gives the known answer, and not the same number of something else. */
function statesAnswer(statement: Statement, answer: KnownAnswer, check: PrintedCheck): boolean {
  const { run, isAlone } = statement;
  const { value, unit, text } = answer;
  const [first = '', ...rest] = plain(run).split(/[=≈]/u);
  if (value === undefined) {
    if (text!.includes('='))
      return rest.some((side) => isSameEquation(text!, `${first} = ${side}`));
    const wanted = comparisonOf(text!);
    if (wanted !== null) return comparisonOf(run) === wanted;
    return /[\dπ]/u.test(text!) && [run, ...rest].some((part) => signsOf(part) === signsOf(text!));
  }
  const subject = subjectOfAnswer(answer, check);
  const isAbout =
    isAboutAsked(statement, check) ||
    [first, ...rest].some((side) => subject !== undefined && subjectOf(side) === subject) ||
    (subject === undefined && rest.length > 0 && isBoardName(first.trim(), check));
  if (answer.subject !== undefined && !isAbout) return false;
  // A value the check gives is the answer only of what is asked for.
  if (!isAbout && !isAlone && check.numbers.has(rounded(value))) return false;
  if (!isAbout && !isAlone && !(rest.length > 0 && usedIn(run, check).length > 0)) return false;
  return [first, ...rest].some((side) => {
    const signs = compact(side);
    const [, bare, letters] = /^(-?\d+(?:\.\d+)?)([A-Za-z]+\^?\d?)$/u.exec(signs) ?? [];
    const isUnit =
      letters !== undefined && unit !== undefined && unitKey(letters) === unitKey(unit);
    // «6(8) + 17» still has to be worked out.
    const isDone = isUnit || /^-?\(?\d+(?:\.\d+)?\)?(?:\/\(?\d+\)?)?$/u.test(signs);
    return isDone && isSameAmount(String(value), isUnit ? bare! : signs, 0.5);
  });
}

/** How often a text says that something is not so, folded. */
const negationsIn = (text: string) =>
  folded(text).match(/(?<!\p{L})[وف]?(?:ليس\p{L}*|لا|لن|غير|مو|مب|مهو)(?!\p{L})/gu)?.length ?? 0;
/** Words that point back at the asked thing, as stems. */
const POINTS_BACK = new Set([
  'هو',
  'هي',
  'هما',
  'يعن',
  'يعني',
  'اذن',
  'اذا',
  'جواب',
  'اجاب',
  'نسم',
]);
/** Whether a sentence gives an answer in words, or a point, that is no single statement. */
function saysAnswer(sentence: string, { text }: KnownAnswer, check: PrintedCheck): boolean {
  if (text === undefined || /[=<>≤≥]/u.test(text)) return false;
  // A point or a list of names: «(4, 7)», «∠C, ∠A, ∠B».
  const signs = inDecimals(compact(text).replace(/،/gu, ','));
  if (wordsOf(text).length === 0 && signs.includes(',')) {
    const read = plain(inNotation(sentence));
    if (isPrinted(signs, signsOf(read).replace(/،/gu, ','))) return true;
    const stems = wordsOf(read).map(stemOf);
    return (
      stems.some((stem) => check.asked.has(stem) || HANDS_OVER.has(stem)) &&
      digitsOf(signs).length > 0 &&
      statedIn(sentence, check).join() === digitsOf(signs).join()
    );
  }
  const wanted = wordsOf(text).map(stemOf);
  const words = wordsOf(sentence).map(stemOf);
  if (wanted.length === 0 || !wanted.every((stem) => words.includes(stem))) return false;
  // Asked, or one of several: «قائمة أم حادة؟».
  if (/[؟?]|(?<!\p{L})(?:ام|او|هل)(?!\p{L})/u.test(folded(sentence))) return false;
  if (negationsIn(text) !== negationsIn(sentence)) return false;
  // «قائمة» is a list too: the asked thing, a given or a word that points back stands beside it.
  return (
    words.length <= wanted.length ||
    words.some((stem) => check.stems.has(stem) || POINTS_BACK.has(stem)) ||
    usedIn(sentence, check).length > 0
  );
}
const givesAnswer = (reading: Reading, answer: KnownAnswer, check: PrintedCheck) =>
  reading.statements.some((statement) => statesAnswer(statement, answer, check)) ||
  saysAnswer(reading.sentence, answer, check);

/** The number of a page or a lesson, whatever is said beside it. Folded. */
const OF_THE_BOOK = /(?:صفحه|درس|فقره|فصل|page|lesson)\s*(?:رقم\s*)?\(?\s*\d+(?:\.\d+)?/giu;
/** The number of a question, and a time to think, unless an answer is spoken of. Folded. */
const OF_THE_TURN =
  /\d+(?:\.\d+)?\s*(?:ثاني|ثوان|دقيق|دق[اي][ئي]ق)\p{L}*|(?:سؤال|سوال|تمرين|مثال|نشاط|شريحه|وحده|رقم)\s*(?:رقم\s*)?\(?\s*\d+(?:\.\d+)?/gu;
const SPEAKS_OF_TIME = /ثاني[هت]|ثوان|دقيق|دق[اي][ئي]ق|ساع[هات]|زمن|وقت|(?<!\p{L})(?:ال)?مده/u;
/** Whether a sentence has the answer's number only as a page, a question or a time to think. */
function isOnlyCounted(
  { sentence }: Reading,
  { value, unit = '' }: KnownAnswer,
  check: PrintedCheck,
): boolean {
  if (value === undefined) return false;
  const read = plain(inNotation(sentence));
  const has = (text: string) => digitsOf(text).includes(rounded(value));
  if (!has(read)) return false;
  const isHanded =
    SPEAKS_OF_TIME.test(folded(`${check.task} ${unit}`)) ||
    wordsOf(read)
      .map(stemOf)
      .some((stem) => HANDS_OVER.has(stem) || check.asked.has(stem));
  const rest = read.replace(OF_THE_BOOK, ' ');
  return !has(isHanded ? rest : rest.replace(OF_THE_TURN, ' '));
}
/**
 * «الحل 65», «الحل: 65», «الحل هو الرقم 65»: the number right after the word, and what the clause
 * goes on with. «الحل في صفحة 65» and «الحل 1)» are none.
 */
const SOLUTION_IS =
  /(?<!\p{L})[وف]?(?:الحل|حلها|حله)\s*(?:(?:النهائي|الصحيح)\s*)?(?:هو\s*)?[:=\s]*(?:(?:الرقم|العدد)\s+)?(-?\s*\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)(?!\d|[.,]\d|\s*[)/])([^.،,؛;!\n]*)/gu;
/** A measure after a number, or a word that leaves it as it is. Folded. */
const MEASURED =
  /^(?:سم|مم|كم|م|متر\p{L}*|سنتيمتر\p{L}*|درج(?:ه|ات)|وحد(?:ه|ات)|[ckm]?m|%|بالضبط|فقط|تقريبا)(?:\s*(?:\^?[23]|مربع\p{L}*|مكعب\p{L}*))?$/u;
/**
 * Whether a sentence calls the answer the solution. A number that goes on to count something,
 * «الحل 4 أسطر», or to be worked with is no certain answer, and neither is a time to think.
 */
const saysSolution = (sentence: string, { value, unit = '' }: KnownAnswer, check: PrintedCheck) =>
  value !== undefined &&
  [...plain(inNotation(sentence)).matchAll(SOLUTION_IS)].some(([, given, after]) => {
    const rest = folded(after!).replace(/^[\s:»"']+|[\s:»"']+$/gu, '');
    const isTime = SPEAKS_OF_TIME.test(rest);
    const isMeasure =
      rest === '' || MEASURED.test(rest) || (unit !== '' && unitKey(rest) === unitKey(unit));
    return (
      isSameAmount(String(value), given!.replace(/\s+/gu, ''), 0.5) &&
      (isTime ? SPEAKS_OF_TIME.test(folded(`${check.task} ${unit}`)) : isMeasure)
    );
  });
/** Whether a reading tells the learner the answer. */
const discloses = (reading: Reading, answer: KnownAnswer, check: PrintedCheck) =>
  (givesAnswer(reading, answer, check) && !isOnlyCounted(reading, answer, check)) ||
  saysSolution(reading.sentence, answer, check);
/** Whether a sentence says something of its number: one alone may be one of the choices. */
const saysOfIt = ({ sentence, statements }: Reading) => {
  const words = wordsOf(sentence);
  return (
    words.length > 1 ||
    words.some((word) => HANDS_OVER.has(stemOf(word)) || stemOf(word) === 'حل') ||
    statements.some(({ run }) => sidesOf(run).length > 1)
  );
};
/** Whether what a stop asks tells its own answer: «أوجد قيمة العبارة. الجواب 65». */
const promptTells = ({ prompt }: HeldAction, check: PrintedCheck) =>
  prompt !== undefined &&
  check.known.some(
    (answer) =>
      answer.value !== undefined &&
      !check.numbers.has(rounded(answer.value)) &&
      !check.isAround(answer) &&
      withSteps(prompt)
        .flatMap((text) => readingsIn(text))
        .some((reading) => !/[؟?]/u.test(reading.sentence) && discloses(reading, answer, check)),
  );

// ── What gives the check away ───────────────────────────────────────────────────────

/** The clauses of a sentence. What stands in brackets is one thing. */
function clausesOf(sentence: string): string[] {
  let depth = 0;
  let from = 0;
  const clauses: string[] = [];
  [...sentence].forEach((sign, at, signs) => {
    if (/[([]/u.test(sign)) depth += 1;
    if (/[)\]]/u.test(sign)) depth = Math.max(0, depth - 1);
    if (depth > 0 || !/[،؛:]/u.test(sign)) return;
    clauses.push(signs.slice(from, at).join(''));
    from = at + 1;
  });
  return [...clauses, [...sentence].slice(from).join('')].filter((clause) => clause.trim() !== '');
}

/** Verbs of arithmetic, told or said together: «اطرحوا», «نقسم», «عوّض». Folded. */
const WORKS =
  '(?:[ينتا](?:ست)?(?:عوض|طرح|ضرب|قسم|جمع|نقص|خصم|حذف|وحد|حول)(?:وا|و|ي|ون|ين)?|(?:عوض|طرح|ضرب|قسم|جمع|وحد|حول|ضاعف|زيد|زود|شيل)(?:وا|و|ي)|[ينتا]?(?:زيد|زود|ضيف|ضف|شيل|ضاعف))';
/** Everyday verbs that put a value somewhere. */
const PUTS =
  '(?:[ينتا]?(?:حط|خذ|اخذ|خل|بدل|نقل|ضع|كتب)(?:وا|و|ي|ون|ين)|[ينت](?:حط|اخذ|بدل|نقل|ضع|كتب)|ود(?:وا|و|ي))';
const LINKS = '(?:(?:علي|من|ب|في|عن|الي|العدد|الرقم|قيمه|قياس|كل)\\s+){0,2}';
const OPERAND = '(?:ال)?(∠\\s*\\w+|[A-Z]{2,3}(?![A-Za-z])|-?\\d+(?:\\.\\d+)?|[a-z](?![A-Za-z(]))';
const GOVERNS = new RegExp(
  `(?<!\\p{L})[وفس]?(?:(${WORKS})|${PUTS})(ها|هم|ه)?(?!\\p{L})\\s*${LINKS}(?:${OPERAND}|((?:بال|ال)?(?:متغير|مجهول|طرفين|مقام|مقامات|مقامين|بسط|حدود|قيم|زاويتين|قياسين|عددين|اضلاع|اعداد|نقطه|نقطتين)(?!\\p{L})))?`,
  'gu',
);
/** Nouns that join two values: «الفرق بين», «مجموع». The name of a theorem joins none. */
const JOINS =
  /(?<!(?:مسلمه|نظريه|قاعده|خاصيه|قانون|تعريف)\s+)(?<!\p{L})[وفب]?(?:(?:ال)?(?:فرق|مجموع|حاصل|باقي|متبقي|جمع|طرح|ضرب|قسمه)(?:هما|هم|ها)?|[يت]بقي)(?!\p{L})/gu;
/** «أربعة قدام إكس», «ثمانية مكان إكس»: a value given a place beside a letter. */
const PLACED =
  /(\d+(?:\.\d+)?)\s+(?:\p{L}+\s+)?(?:قدام|مكان|جنب|بدل|محل|امام|مع)\s+(?:ال)?[a-z](?![A-Za-z])/gu;

/**
 * Whether a clause does a step of the solution: it puts one of the check's own values to work,
 * joins two of them, or states what they come to. A verb about anything else does none of it.
 */
function worksOut(clause: string, check: PrintedCheck, computed: ReadonlySet<string>): boolean {
  const own = usedIn(clause, check);
  const names = namesIn(clause, check);
  const isNew = (value: string) => !check.numbers.has(value);
  const written = readingsIn(clause).some(({ statements }) =>
    statements.some(({ run }) => {
      if (!isWorking(run, check)) return false;
      if (CALCULATES.test(compact(run)))
        return usedIn(run, check).length > 0 || namesIn(run, check).length > 1;
      // «KL = ML», «∠C < ∠A»: a relation between things made of the check's own points.
      const sides = compact(run)
        .replace(/m(?=∠)/gu, '')
        .split(/[=≅<>≤≥∥⊥]/u);
      const isOwn = (side: string) =>
        check.names.includes(side) ||
        (/^[∠△]?[A-Z]{1,3}$/u.test(side) &&
          [...side].every((sign) => /[∠△]/u.test(sign) || check.points.has(sign)));
      const flat = (text: string) => text.replace(/=/gu, '≅').replace(/[△∠]|m(?=∠)/gu, '');
      const isRead = isPrinted(flat(compact(run)), flat(check.printed));
      const isName = (side: string) => /^[∠△]?(?:[A-Z]{1,3}|\d+)$/u.test(side) && !isNumber(side);
      return (
        sides.length > 1 &&
        !isRead &&
        !/[؟?]/u.test(clause) &&
        (sides.every(isOwn) ||
          (sides.every(isName) && sides.some((side) => check.names.includes(side))))
      );
    }),
  );
  if (written) return true;

  const read = withAngles(readOf(clause, check));
  const isPrintedWord = (word: string) => check.stems.has(stemOf(word));
  const governs = [...read.matchAll(GOVERNS)].some((match) => {
    const { index } = match;
    const [all, works, pronoun, operand, thing] = match;
    if (isPrintedWord(/\p{L}+/u.exec(all)![0])) return false;
    if (works && (pronoun || thing)) return true;
    if (operand === undefined) return false;
    const signs = compact(operand);
    // «اكتبوا 2x + 3 = 11» reads the question out.
    const reads = runsIn(read.slice(index + all.length - operand.length))[0];
    if (reads && compact(reads) !== signs && isPrinted(signsOf(reads), check.printed)) return false;
    if (/^[a-z]$/u.test(signs)) return works !== undefined || own.length > 0;
    if (!/^-?\d/u.test(signs)) return works !== undefined && check.names.includes(signs);
    const value = String(Math.abs(Number(signs)));
    // To write a value down is not to work with it.
    const puts = works !== undefined || !/كتب/u.test(all);
    return puts && (check.givens.includes(value) || (works !== undefined && computed.has(value)));
  });
  if (governs) return true;

  if ([...read.matchAll(PLACED)].some(([, value]) => check.givens.includes(value!))) return true;
  const both = (pattern: RegExp) =>
    [...plain(inNotation(clause)).matchAll(pattern)].some(([, a, b]) =>
      [a, b].every((value) => check.givens.includes(String(Number(value)))),
    );
  // «مئة وواحد وثلاثين إلا ثلاثة وعشرين», «ثمانية ست مرات».
  if (both(/(\d+(?:\.\d+)?)\s+الا\s+(\d+(?:\.\d+)?)/gu)) return true;
  if (both(/(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*مر(?:ات|ه)/gu)) return true;

  const stated = statedIn(clause, check);
  const comesTo = stated.some((value) => isNew(value) && computed.has(value));
  const joins = [...folded(clause).matchAll(JOINS)].some(([word]) => !isPrintedWord(word));
  if (joins)
    return (
      own.length + names.length > 1 ||
      comesTo ||
      (own.length + names.length > 0 && stated.some(isNew))
    );
  const handsOver = wordsOf(clause).some((word) => HANDS_OVER.has(stemOf(word)));
  return comesTo && (own.length > 0 || handsOver || /=/u.test(read));
}

/** The steps that put a question. */
interface Question {
  from: number;
  to: number;
}
interface Answers {
  /** What the check comes to: the known answers, the stops' keys, what the board ends on. */
  list: KnownAnswer[];
  /** What its own values make, in one step or on the way of its solution. */
  computed: Set<string>;
  /** What the board's own solution comes to on its way, and the known answers. */
  reached: Set<string>;
}

/** Words that tell to work something out, or what it comes to. Folded. */
const TELLS_TO_WORK = /ضرب|مضروب|حسب|جمع|طرح|قسم|ناتج|حاصل|[يتن]ساوي|[يتن]طلع|[يتن]صير|[يت]عطي/u;
/**
 * The product of a size said aloud, «سجادة خمسة في ثلاثة»: two values joined by «في» alone, with
 * no word that tells to multiply them and no result. That is how a shape is named, and not
 * certainly a calculation. Null when the sentence says no such thing, or more.
 */
function sizeSaidIn(sentence: string, check: PrintedCheck): number | null {
  if (statedIn(sentence, check).some((value) => !check.numbers.has(value))) return null;
  const sizes = clausesOf(sentence).flatMap((clause) => {
    const read = plain(inNotation(clause));
    if (!CALCULATES.test(compact(read))) return [];
    const [, a, b] = /^[^+×÷√=]*?(\d+(?:\.\d+)?)\s*×\s*(\d+(?:\.\d+)?)[^+×÷√=]*$/u.exec(read) ?? [];
    const isNamed = /(?<!\p{L})في(?!\p{L})/u.test(clause) && !TELLS_TO_WORK.test(folded(clause));
    return [isNamed && a && b ? Number(a) * Number(b) : null];
  });
  return sizes.length === 1 ? sizes[0]! : null;
}
/** Whether a size said aloud is no step of the way to what the board comes to. */
const isOnlySize = (
  sentence: string,
  isInk: boolean,
  { reached }: Answers,
  check: PrintedCheck,
) => {
  const product = isInk ? null : sizeSaidIn(sentence, check);
  return product !== null && reached.size > 0 && !reached.has(rounded(product));
};

/** Whether words that stand with the question, or after it, give it away. */
const tells = (text: string, isInk: boolean, answers: Answers, check: PrintedCheck) =>
  readingsIn(text, isInk).some((reading) => {
    // «السؤال 65» only counts, whether or not that is the check's own number. «حل السؤال: 65»
    // and «الرقم 65» may be the answer.
    const stated = statedIn(inNotation(reading.sentence).replace(ASKED_NUMBER, ' '), check);
    return (
      answers.list.some(
        (answer) =>
          discloses(reading, answer, check) ||
          // From here on the answer's own number is the answer, whatever is said of it.
          (answer.value !== undefined &&
            stated.includes(rounded(answer.value)) &&
            !check.numbers.has(rounded(answer.value))),
      ) ||
      (!isOnlySize(reading.sentence, isInk, answers, check) &&
        clausesOf(reading.sentence).some((clause) => worksOut(clause, check, answers.computed)))
    );
  });

/**
 * Whether words that stand away from the question give it away: a title, what a picture
 * carries, or a step before it. The example works by the same method there and may come to the
 * same number, so only what is the check's own counts.
 */
function givesAway(
  text: string,
  isInk: boolean,
  isTitle: boolean,
  answers: Answers,
  check: PrintedCheck,
): boolean {
  const { list, computed } = answers;
  return readingsIn(text, isInk).some((reading) => {
    const used = usedIn(reading.sentence, check);
    const isOwn =
      used.some((value) => !check.elsewhere.has(value)) ||
      (used.length > 1 && used.length === check.givens.length);
    const gives = list.some((answer) => {
      if (!discloses(reading, answer, check) || check.isAround(answer)) return false;
      if (isTitle || isOwn) return true;
      const { value, text: words } = answer;
      if (value === undefined) return /[=<>≤≥]/u.test(words!);
      const isNew = !check.numbers.has(rounded(value)) && !check.elsewhere.has(rounded(value));
      return (
        isNew &&
        reading.statements.some(
          (statement) => statement.isAlone || check.unknowns.includes(subjectOf(statement.run)),
        )
      );
    });
    if (gives) return true;
    return (
      isOwn &&
      used.length >= Math.min(2, check.givens.length) &&
      !isPrinted(signsOf(reading.sentence), check.around) &&
      !isOnlySize(reading.sentence, isInk, answers, check) &&
      clausesOf(reading.sentence).some((clause) => worksOut(clause, check, computed))
    );
  });
}

/** Where a lesson turns to another example or task: «مثال 2: …», «ننتقل للسؤال الثاني». Folded. */
const TURNS_TO_ANOTHER =
  /^[^\p{L}\d]*(?:[وف]?(?:الحين|الان|ننتقل|نجي|ناخذ|ناخد|نشوف|عندنا|الي|الا)\s+)*(?:ل|لل|ال|الي\s+)?(مثال|سؤال|سوال|تمرين|نشاط|درس|فقره|جزء)\s*[:(]?\s*(?:(\d+)|(?:ال)?(?:ثاني|ثالث|رابع|جديد|اخر|تالي|قادم)(?!\p{L}))/u;

/** The first step after the stop that belongs to another task, by its stop or by its words. */
function turnEnd(
  steps: readonly BoardStep[],
  stops: readonly Stop[],
  stop: Stop,
  check: PrintedCheck,
): { byStop: number; byWords: number } {
  const next = stops.find(({ after, action }) => {
    if (after <= stop.after) return false;
    if (action.type === 'activity')
      return taskOf(action, steps.slice(after + 1), check) === 'other';
    return steps[after]!.ink.some((ink) => REQUEST.test(folded(ink)));
  });
  const turns = (text: string) => {
    const [, thing = '', number] = TURNS_TO_ANOTHER.exec(folded(text)) ?? [];
    // «السؤال 1: الحل» is this one.
    return thing !== '' && !(/[سؤو]ال|تمرين/u.test(thing) && check.labels.has(number ?? ''));
  };
  const turned = steps.findIndex(
    ({ said, lines }, step) => step > stop.after && [said, ...lines].some(turns),
  );
  return { byStop: next?.after ?? steps.length, byWords: turned < 0 ? steps.length : turned };
}

const LAST_UNIT = /(?<=\d)\s*م[²³]?(?=\s*[.،]?\s*$)/u;
/** What follows the stop on this check: the board first, then what is said, step by step. */
function solutionLines(
  steps: readonly BoardStep[],
  stops: readonly Stop[],
  stop: Stop,
  check: PrintedCheck,
) {
  const { byStop, byWords } = turnEnd(steps, stops, stop, check);
  // The check may be finished after another stop. What contradicts it has to come before one.
  const last = byWords - 1;
  const lines = steps.flatMap(({ lines: ink, said }, step): Line[] =>
    step > stop.after && step <= last
      ? [
          // A metre is one letter, «16 م», and no name that goes on.
          ...ink.map((text) => ({ step, text: text.replace(LAST_UNIT, ''), isInk: true })),
          ...(said.trim() === '' ? [] : [{ step, text: said, isInk: false }]),
        ]
      : [],
  );
  return { readings: readingsOf(lines), end: byStop };
}

/** Words that show a mistake as one, or speak of something else, folded. */
const MISTAKE = /خطا|غلط|✗|✘|❌|≠/u;
const ASIDE =
  /(?<!\p{L})[وفبل]?(?:ال)?مثال(?!\p{L})|(?<!\p{L})[وف]?(?:لو|لنفرض|نفرض|افرض|جربنا|بينما|مقارنه)(?!\p{L})/u;
const isAside = ({ sentence }: Reading) =>
  MISTAKE.test(folded(sentence)) || ASIDE.test(folded(sentence));

function answersOf(
  steps: readonly BoardStep[],
  stops: readonly Stop[],
  stop: Stop,
  check: PrintedCheck,
): Answers {
  const { readings, end } = solutionLines(steps, stops, stop, check);
  const keys = stops.flatMap(({ after, action }): KnownAnswer[] => {
    const key = after >= stop.after && after < end ? keyValue(action) : null;
    return key === null ? [] : [{ value: key }];
  });
  const computed = new Set(check.firstResults);
  const reached = new Set(
    check.known.flatMap(({ value }) => (value === undefined ? [] : [rounded(value)])),
  );
  let asked: KnownAnswer | undefined;
  let worked: KnownAnswer | undefined;
  for (const reading of readings.filter((one) => one.isInk && !isAside(one)))
    for (const statement of reading.statements) {
      if (statement.isCut) continue;
      const sides = sidesOf(statement.run);
      for (const side of sides) {
        const amount = amountOf(side);
        if (amount !== null) reached.add(rounded(amount));
        const isOwn = digitsOf(side).every(
          (value) => check.givens.includes(value) || computed.has(value),
        );
        if (amount !== null && !isNumber(side) && isOwn) computed.add(rounded(amount));
      }
      const last = amountOf(sides.at(-1)!);
      if (last === null || sides.length < 2) continue;
      if (isAboutAsked(statement, check)) asked = { value: last };
      else if (usedIn(statement.run, check).length > 0) worked = { value: last };
    }
  // With no answer known, what the board itself ends on is what it must not tell before.
  const own = asked ?? worked;
  return {
    list: [...check.known, ...keys, ...(check.known.length === 0 && own ? [own] : [])],
    computed: new Set([...computed].filter((value) => !check.numbers.has(value))),
    reached,
  };
}

/** Numbers of the rules themselves: the angles of a triangle, a percentage, a half. */
const OF_RULES: ReadonlySet<string> = new Set(['2', '90', '100', '180', '360']);

/**
 * Whether a line calculates with the values the check gives and no others: a step of its own
 * solution, certainly. What is said counts only in numbers, since a formula read aloud is heard
 * in more ways than one.
 */
function worksItOut(lines: readonly Line[], check: PrintedCheck, least = 2): boolean {
  const needed = Math.min(least, new Set(check.givens).size);
  if (needed === 0) return false;
  /** The value of the check a number is: 0.15 is its 15%. */
  const valueOf = (value: string) => {
    const percent = rounded(Number(value) * 100);
    if (check.numbers.has(value)) return value;
    return /[%٪]/u.test(check.task) && check.numbers.has(percent) ? percent : null;
  };
  const isItsOwn = (numbers: readonly string[]) => {
    const own = new Set(numbers.map(valueOf).filter((value) => check.givens.includes(value ?? '')));
    return (
      own.size >= needed &&
      (!check.isInside || [...own].some((value) => !check.elsewhere.has(value!))) &&
      numbers.every((value) => valueOf(value) !== null || OF_RULES.has(value))
    );
  };
  // «(3D 3y + 6x = 18»: the page may turn a label round, and it is no part of the equation.
  // «خمسة في ثلاثة خمسة عشر»: said with what it comes to.
  const saysProduct = (sentence: string) =>
    [
      ...plain(inNotation(sentence)).matchAll(
        /(\d+(?:\.\d+)?)\s*×\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?![\d.]*\d)/gu,
      ),
    ].some(([, a, b, c]) => Number(a) * Number(b) === Number(c) && isItsOwn([a!, b!]));
  const unlabelled = lines.map((line) => ({ ...line, text: line.text.replace(PART_LABEL, ' ') }));
  return readingsOf(unlabelled).some(
    (reading) =>
      !isAside(reading) &&
      !/[؟?]/u.test(reading.sentence) &&
      (reading.isInk || sizeSaidIn(reading.sentence, check) === null) &&
      ((!reading.isInk && saysProduct(reading.sentence)) ||
        reading.statements.some(({ run, isCut }) => {
          const signs = compact(run);
          const sides = sidesOf(run);
          if (isCut || !CALCULATES.test(signs) || !isWorking(run, check)) return false;
          if (reading.isInk ? sides.length < 2 : /[A-Za-z]/u.test(signs)) return false;
          if (!reading.isInk && isPrinted(signs.replace(/÷/gu, '/'), check.printed)) return false;
          // What it comes to is no value it works with.
          const works = sides
            .filter(
              (side, index) =>
                index === 0 || amountOf(side) === null || usedIn(side, check).length >= needed,
            )
            .join(' ');
          // «5)/(2» is no fraction, and «3/4» is one: either reading will do.
          return isItsOwn(digitsOf(works)) || isItsOwn(digitsOf(inDecimals(works)));
        })),
  );
}

/**
 * Whether the answer or a step of the solution is before the learner at the stop, in anything
 * shown or said by then.
 */
function isRevealed(
  steps: readonly BoardStep[],
  titles: readonly string[],
  question: Question,
  last: number,
  answers: Answers,
  check: PrintedCheck,
): boolean {
  if (titles.some((title) => givesAway(title, true, true, answers, check))) return true;
  // A step without a word beside the stop may be drawn before it: nothing in it says.
  const spokenNext = steps.findIndex(({ said }, index) => index > last && said.trim() !== '');
  const seen = steps.slice(0, spokenNext < 0 ? steps.length : spokenNext);
  return seen.some(({ said, lines: ink, carried }, step) => {
    const lines = ink.filter((line) => !isOfThePage(line, check));
    if (carried.some((text) => givesAway(text, true, true, answers, check))) return true;
    // What solves one part uses its own numbers, and the next part may have some of them.
    if (check.isPart && step < question.from)
      return worksItOut(
        [...lines.map((text) => ({ step, text, isInk: true })), { step, text: said, isInk: false }],
        check,
      );
    return step >= question.from
      ? tells(said, false, answers, check) || tells(lines.join('\n'), true, answers, check)
      : givesAway(said, false, false, answers, check) ||
          givesAway(lines.join('\n'), true, false, answers, check);
  });
}

// ── The solution ────────────────────────────────────────────────────────────────────

/**
 * Whether a written calculation does not come out: «6(8) + 17 = 60». A side that goes on from
 * the one before it («6 × 8 = 48 + 17 = 65») is how a board often runs on, and no false one.
 */
function isFalse(run: string): boolean {
  const sides = compact(run)
    .split('=')
    .filter((side) => amountOf(side) !== null);
  return sides.slice(1).some((side, index) => {
    const before = sides[index]!;
    const goesOn =
      !isNumber(side) && Number(/^-?\d+(?:\.\d+)?/u.exec(side)?.[0]) === amountOf(before);
    // A decimal cut short («2 ÷ 3 = 0.66») is no mistake.
    return !goesOn && !isSameAmount(before, side, 1);
  });
}

/** Words that reason or compare, folded: a solution in words has one of them. */
const REASON =
  /(?<!\p{L})[وف]?(?:لان\p{L}*|اذن|بما ان|لذلك|بالتالي|حسب|اكبر|اصغر|اطول|اقصر|اقل|اكثر|افضل|[يت]ساوي|متطابق\p{L}*|متناظر\p{L}*|متبادل\p{L}*|متتام\p{L}*|متكامل\p{L}*)(?!\p{L})/u;

/** Whether a sentence works on this very check: a relation of its givens, or of its own names. */
function worksOn({ sentence, statements }: Reading, check: PrintedCheck): boolean {
  const { givens, points, unknowns, names, letters } = check;
  const needed = Math.max(1, Math.min(2, givens.length));
  const relates = statements.some(({ run }) => {
    if (!/[=≅<>≤≥∥⊥≈]/u.test(run) || !isWorking(run, check)) return false;
    const used = usedIn(run, check).length;
    const signs = compact(run);
    const own = signs.match(/[A-Z]/gu) ?? [];
    const named =
      (own.length > 0 && own.every((point) => points.has(point))) ||
      [...names, ...unknowns].some((name) => signs.includes(name));
    return used >= needed || (named && (used > 0 || givens.length === 0));
  });
  if (relates) return true;
  const signs = signsOf(sentence);
  if (isPrinted(signs, check.printed)) return false;
  // Not one given: what it asks for is a thing or an order of things, «∠C, ∠A, ∠B».
  if (givens.length === 0 && names.length > 0)
    return (
      /∠|(?<![A-Za-z])[A-Z]{2}/u.test(plain(sentence)) &&
      (points.size === 0 || (signs.match(/[A-Z]/gu) ?? []).every((point) => points.has(point)))
    );
  // In words: its givens compared or, for a check of words alone, its own words.
  if (!REASON.test(folded(sentence))) return false;
  if (givens.length > 0) return usedIn(sentence, check).length >= needed;
  if (letters.size > 0) return false;
  return wordsOf(sentence).some((word) => word.length > 3 && check.stems.has(stemOf(word)));
}

/** What a statement gives to the thing the answer is of, and nothing when it is of another. */
function isClaim(
  statement: Statement,
  answer: KnownAnswer,
  named: ReadonlySet<string>,
  check: PrintedCheck,
): boolean {
  const { run } = statement;
  const sides = sidesOf(run);
  const [subject, last] = [subjectOf(run), sides.at(-1)!];
  if (answer.value !== undefined) {
    if (amountOf(last) === null) return false;
    const wanted = subjectOfAnswer(answer, check);
    if (sides.length > 1 && subject !== '' && amountOf(subject) === null)
      return subject === wanted || (wanted === undefined && named.has(subject));
    return isSurelyAsked(statement, check);
  }
  const text = compact(answer.text!);
  if (text.includes('=')) {
    const [left, right = ''] = text.split('=');
    const variables = [...new Set(right.match(/[a-z]/gu))];
    return (
      sides.length > 1 &&
      subject === left &&
      /\d/u.test(last) &&
      variables.every((name) => last.includes(name)) &&
      usedIn(run, check).length > 0
    );
  }
  const [wanted, given] = [comparisonOf(answer.text!), comparisonOf(run)];
  return wanted !== null && given !== null && /^[^<>≤≥]+/u.exec(wanted)![0] === subjectIn(given);
}
const subjectIn = (comparison: string) => /^[^<>≤≥]+/u.exec(comparison)?.[0];

/**
 * Whether the board certainly solves it wrong: a calculation it writes does not come out, or the
 * last thing it gives to what is asked is not the answer. With `sureUntil`, the last step to
 * read, a number in words, in another unit or among the givens is not taken for another one.
 */
function isSolvedWrong(
  steps: readonly BoardStep[],
  stops: readonly Stop[],
  stop: Stop,
  check: PrintedCheck,
  sureUntil?: number,
): boolean {
  const isSure = sureUntil !== undefined;
  const { readings, end } = solutionLines(steps, stops, stop, check);
  const onBoard = readings.filter(
    (one) => one.isInk && one.step < end && one.step <= (sureUntil ?? end) && !isAside(one),
  );
  const statements = onBoard.flatMap((one) => one.statements);
  if (statements.some(({ run, isCut }) => !isCut && isFalse(run))) return true;
  if (isSure && onBoard.some(({ text }) => arabicNumberWords(text).length > 0)) return false;
  // What the check does not name goes by the name the board gives its answer, else its first.
  const namesOf = (ones: readonly Statement[]) =>
    ones.map(({ run }) => subjectOf(run)).filter((name) => isBoardName(name, check));
  const naming = statements.filter((one) =>
    check.known.some((answer) => statesAnswer(one, answer, check)),
  );
  const named = new Set([...namesOf(naming), ...namesOf(statements)].slice(0, 1));
  return check.known.some((answer) => {
    const claims = statements.filter((one) => isClaim(one, answer, named, check));
    const last = claims.at(-1);
    // «السعر 240 ريالًا» says a given again, and the answer may stand in a line after it.
    const isGivenAgain = ({ run }: Statement) => {
      const sides = sidesOf(run);
      const isNamed = sides.length > 1 && sides[0] !== '';
      return (
        check.numbers.has(sides.at(-1)!) && (!isNamed || isPrinted(signsOf(run), check.printed))
      );
    };
    if (isSure && last) {
      const rest = statements.slice(statements.lastIndexOf(last));
      if (isGivenAgain(last) || rest.some((one) => statesAnswer(one, answer, check))) return false;
    }
    if (last === undefined || check.known.some((known) => endsOn(last, known, check))) return false;
    // «150 دقيقة» for two hours and a half: nobody says that it is wrong.
    const amount = amountOf(sidesOf(last.run).at(-1)!);
    const mayBeIt = ({ value }: KnownAnswer) =>
      amount !== null && value !== undefined && amount !== value && mayBeSame(amount, value);
    return !isSure || !check.known.some(mayBeIt);
  });
}

/**
 * What follows the stop as a solution of this check, or null when nothing does. A known answer
 * has to be reached, and the last thing the board gives to what is asked has to be it. When a
 * part of the board cannot be read, or none is known, work on the check's own givens is all
 * that can be asked, and a wrong one looks the same.
 */
function solutionOf(
  steps: readonly BoardStep[],
  stops: readonly Stop[],
  stop: Stop,
  check: PrintedCheck,
): HeldSolution | null {
  const { readings, end } = solutionLines(steps, stops, stop, check);
  const onBoard = readings.filter((one) => one.isInk && one.step < end && !isAside(one));
  if (isSolvedWrong(steps, stops, stop, check)) return null;

  const main = readings.filter(({ sentence }) => !MISTAKE.test(folded(sentence)));
  const isGiven = (answer: KnownAnswer) => main.some((one) => givesAnswer(one, answer, check));

  const missing = check.known.filter((answer) => !isGiven(answer));
  if (check.known.length > 0 && missing.length === 0)
    return check.isKnown ? 'verified' : 'unverified';
  const isUnread = onBoard.some(
    ({ text, statements: own }) =>
      own.some(({ isCut }) => isCut) || /\\[A-Za-z]/u.test(plain(text)),
  );
  // An answer in words may be given in others. One that is said not to be so is denied.
  const isInWords = ({ text }: KnownAnswer) =>
    text !== undefined && (!/[\d=<>≤≥]/u.test(text) || wordsOf(text).length > 2);
  const isDenied = ({ text }: KnownAnswer) =>
    main.some(({ sentence }) => {
      const words = wordsOf(sentence).map(stemOf);
      return (
        wordsOf(text!).every((word) => words.includes(stemOf(word))) &&
        negationsIn(sentence) > negationsIn(text!)
      );
    });
  if (missing.some((answer) => (isInWords(answer) ? isDenied(answer) : !isUnread))) return null;
  return main.some((one) => worksOn(one, check)) ? 'unverified' : null;
}
/** Whether a statement ends on the answer: a chain is worth what its last side is. */
function endsOn(statement: Statement, answer: KnownAnswer, check: PrintedCheck): boolean {
  if (answer.value === undefined) return statesAnswer(statement, answer, check);
  const sides = sidesOf(statement.run);
  return statesAnswer({ ...statement, run: `${sides[0]} = ${sides.at(-1)}` }, answer, check);
}

// ── The figure ──────────────────────────────────────────────────────────────────────

/**
 * Whether every figure proved to be the check's own is on the board, by its id and its bytes. A
 * check with its own episode is planned only when its figure is proved or it needs none, so
 * nothing is missing where none is named. One part of several may be set on one of the pictures.
 */
function showsFigures(
  board: readonly BoardObject[],
  { figures, needsFigure, isPart }: PrintedCheck,
  isOwn = false,
): boolean {
  if (figures.length === 0) return isOwn || !needsFigure;
  const isThere = (figure: SourceFigure) => board.some(({ src }) => isFigure(src, figure));
  return isPart ? figures.some(isThere) : figures.every(isThere);
}

/** Whether each of the figures is in view at one of the learner's stops. */
const seesFigures = ({ steps, stops }: Play, figures: readonly SourceFigure[]) => {
  const boards = stops.flatMap(({ after }) => (after >= 0 ? [boardAfter(steps, after)] : []));
  return figures.every((figure) =>
    boards.some((board) => board.some(({ src }) => isFigure(src, figure))),
  );
};

// ── What a graded stop asks ─────────────────────────────────────────────────────────

/** The number a stop is keyed on, or null when it is keyed on none. */
function keyValue({ key, options }: HeldAction): number | null {
  const value =
    key?.kind === 'choice'
      ? options?.find((option) => option.value === key.values?.[0])?.label
      : key?.value;
  const text = westernDigits(String(value ?? '')).trim();
  return /^-?\d+(?:\.\d+)?$/u.test(text) ? Number(text) : null;
}

/** Whether the solution gives this value to what the check asks for («m∠3 = 124 - 37 = 87»). */
const solvedTo = (later: readonly BoardStep[], value: number, { unknowns }: PrintedCheck) =>
  later
    .flatMap(({ ink }) => linesOf(ink))
    .some((line) => {
      const sides = compact(line).split('=');
      return (
        sides.length > 1 &&
        unknowns.includes(sides[0]!.replace(/^m(?=∠)/u, '')) &&
        Number(sides.at(-1)) === value
      );
    });

type StopTask =
  /** The check itself, or the calculation that answers it. */
  | 'check'
  /** A step of the check's own solution, which nothing proves to be its answer. */
  | 'step'
  | 'other';

/**
 * What a stop with a prompt asks. The check's own numbers in another calculation are another
 * task, so a calculation is the check's only when it works out to what the check asks for.
 */
function taskOf(action: HeldAction, later: readonly BoardStep[], check: PrintedCheck): StopTask {
  const prompt = action.prompt ?? '';
  if (asksCheck(prompt, check)) return 'check';
  const value = promptCalculationValue(plain(prompt));
  const values = valuesOf(prompt);
  if (value !== null && values.length > 1 && within(values, check.values)) {
    if (check.result === null ? solvedTo(later, value, check) : value === check.result)
      return 'check';
    if (check.result !== null && values.length === check.values.length) return 'other';
  }
  const expression = /[\d(][\d+×÷/().-]*\d\)?/u.exec(compact(prompt))?.[0];
  const isStep =
    value !== null &&
    expression !== undefined &&
    later
      .flatMap(({ ink }) => linesOf(ink))
      .some((line) => {
        const signs = compact(line);
        const at = signs.indexOf(expression);
        return (
          at >= 0 &&
          !/[\d.]/u.test(signs[at - 1] ?? '') &&
          !/[\d.]/u.test(signs[at + expression.length] ?? '')
        );
      });
  return isStep ? 'step' : 'other';
}

/** Whether a prompt gives all the values of the check and no other: a page may print no request. */
const setsSameValues = ({ prompt = '' }: HeldAction, check: PrintedCheck) => {
  const values = statedIn(prompt, check);
  return (
    check.givens.length > 0 &&
    check.givens.every((value) => values.includes(value)) &&
    values.every((value) => check.numbers.has(value))
  );
};

/** Whether the stop grades the learner on a verified answer to the check. */
function isGraded(action: HeldAction, hold: EmbeddedHold, check: PrintedCheck): boolean {
  if (action.practice === 'ungraded' || action.key === undefined) return false;
  const known = promptCalculationValue(plain(action.prompt ?? '')) ?? check.result;
  const key = keyValue(action);
  if (known !== null && key !== known) return false;
  return action.authority?.source === 'guide_item'
    ? hold.guideAnswer === 'approved'
    : known !== null;
}

// ── The learner's turn ──────────────────────────────────────────────────────────────

interface Turn {
  status: EmbeddedHoldStatus;
  problem?: EmbeddedHoldProblem;
  solution?: HeldSolution;
  unproved?: true;
  /** Inconclusive evidence for review only, never a proven fault. */
  evidenceGap?: EmbeddedHoldProblem;
  /** The episode puts the whole check and stops after it, well or badly. */
  asked: boolean;
  /** The first steps where the whole question is proved to stand on the board. */
  putAt?: Question;
}

type SceneLike = { content?: unknown; actions?: unknown };

/** The episodes that set one check, as the learner goes through them. */
interface Play {
  steps: BoardStep[];
  stops: Stop[];
  titlesAt: (last: number) => string[];
}
function playOf(scenes: readonly SceneLike[]): Play {
  const steps: BoardStep[] = [];
  const stops: Stop[] = [];
  const starts: number[] = [];
  for (const scene of scenes) {
    const from = steps.length;
    starts.push(from);
    const own = boardSteps(scene);
    // The next episode opens on an empty board.
    steps.push(
      ...own.map((step, index) =>
        from > 0 && index === 0
          ? { ...step, ops: [{ op: 'erase', all: true }, ...step.ops] }
          : step,
      ),
    );
    stops.push(
      ...stopsOf(own, (scene.actions ?? []) as HeldAction[]).map(({ after, action }) => ({
        after: after + from,
        action,
      })),
    );
  }
  const titlesAt = (last: number) =>
    scenes.flatMap((scene, index) =>
      index === 0 || last >= starts[index]! ? boardTitles(scene, last - starts[index]!) : [],
    );
  return { steps, stops, titlesAt };
}

/** The turn on one question, whole and proved, or the first thing that is wrong with it. */
function turnOf(
  { steps, stops, titlesAt }: Play,
  check: PrintedCheck,
  hold: EmbeddedHold,
  printedText = hold.text,
): Turn {
  const putBy = (from: number, to: number, last: number) => {
    const board = boardAfter(steps, last).filter(({ ink }) => ink !== '');
    const now = board.filter(({ step }) => step >= from && step <= to);
    const inkOf = (objects: readonly BoardObject[]) => objects.map(({ ink }) => ink);
    // A check copied as one multi-line object can include a cases environment
    // or several RTL labels. Match the full string before splitting its clauses.
    // This establishes only the question. Figure, disclosure and solution checks
    // are still mandatory below.
    if (
      hold.own &&
      now.length === 1 &&
      hold.text.includes('\n') &&
      /[\p{L}]{2,}/u.test(check.task) &&
      [hold.text, printedText].some(
        (source) =>
          visible(now[0]!.ink).trim().replace(/\s+/gu, ' ') ===
          visible(withoutMathMarks(source)).trim().replace(/\s+/gu, ' '),
      )
    )
      return true;
    if (putsCheck(inkOf(now), check)) return true;
    // A step with nothing but frames puts nothing, whatever still stands there from before.
    if (inkOf(now).every((ink) => isFrame(ink, check))) return false;
    // A part leans on the words all parts share, which stand on the board from before.
    const shared = board.filter(({ step, ink }) => step < from && isPiece(ink, check));
    const whole = inkOf([...shared, ...now]);
    if (check.isPart && shared.length > 0 && putsCheck(whole, check)) return true;
    return printsCheck(whole, hold, check);
  };
  // The check has a question step of its own, which may give its data in the step before.
  const questions = steps.flatMap((_, to) => {
    const from = [to, to - 1].find((start) => start >= 0 && putBy(start, to, to));
    return from === undefined ? [] : [{ from, to }];
  });

  const failed = (problem: EmbeddedHoldProblem, asked = false): Turn => ({
    status: 'not_held',
    problem,
    asked,
    ...(questions[0] ? { putAt: questions[0] } : {}),
  });
  if (questions.length === 0) return failed(stops.length > 0 ? 'wrong_task' : 'missing_pause');

  const turns = questions.map((question): Turn => {
    let problem: EmbeddedHoldProblem = 'missing_pause';
    const following = stops.filter(({ after }) => after >= question.to);
    for (const stop of following) {
      const later = steps.slice(stop.after + 1);
      const answers = answersOf(steps, stops, stop, check);
      const revealedAt = (last: number) =>
        isRevealed(steps, titlesAt(last), question, last, answers, check);
      if (revealedAt(stop.after) || promptTells(stop.action, check))
        return failed('revealed_early', true);
      if (!putBy(question.from, question.to, stop.after)) return failed('wrong_task', true);
      if (!showsFigures(boardAfter(steps, stop.after), check, hold.own))
        return failed('figure_not_shown', true);
      if (
        stop.action.type === 'activity' &&
        taskOf(stop.action, later, check) === 'other' &&
        !(
          hold.own &&
          setsSameValues(stop.action, check) &&
          !promptSetsOther(stop.action.prompt ?? '', check, [])
        )
      ) {
        problem = 'wrong_task';
        continue;
      }
      const solution = solutionOf(steps, stops, stop, check);
      if (solution === null) return failed('solution_missing', true);
      // The learner may think first and give the number at a later stop. With no answer known,
      // nothing says that the number is right.
      const graded = following.some(
        ({ after, action }) =>
          solution === 'verified' &&
          after >= stop.after &&
          action.type === 'activity' &&
          taskOf(action, steps.slice(after + 1), check) === 'check' &&
          isGraded(action, hold, check) &&
          !revealedAt(after),
      );
      return { status: graded ? 'graded' : 'stopped', solution, asked: true, putAt: question };
    }
    return failed(problem, following.length > 0);
  });
  const best =
    turns.find(({ status }) => status === 'graded') ??
    turns.find(({ status }) => status === 'stopped') ??
    turns[0]!;
  return { ...best, asked: turns.some(({ asked }) => asked) };
}

/** The wide space a page puts between two parts. */
const QUAD = /\\q?quad(?![A-Za-z])/gu;
/** A label of a part wherever the page prints it: «2A)», «(2A», «(2A)». */
const PART_LABEL =
  /\(\s*(\d{1,2})\s?([A-H])(?![A-Za-z\d])\s*\)?|(?<![\d.])(\d{1,2})\s?([A-H])\s*\)/gu;
/** The lines of a text that describe a picture in English: the page's reader wrote them. */
const withoutDescriptions = (text: string) =>
  text
    .split('\n')
    .filter(
      (line) => (line.replace(/\\[A-Za-z]+/gu, ' ').match(/\b[a-z]{2,}\b/gu) ?? []).length < 6,
    )
    .join('\n');

/** What a check prints for all its parts, and for each: the page may print a label after it. */
function printedParts(text: string): { shared: string; parts: { label: string; own: string }[] } {
  const heading = checkHeadingsOf(text)[0];
  const task = (heading ? text.slice(heading.to) : text).replace(QUAD, '\n');
  const labels = [...task.matchAll(PART_LABEL)].map((match) => ({
    label: `${match[1] ?? match[3]}${match[2] ?? match[4]}`,
    from: match.index,
    to: match.index + match[0].length,
  }));
  if (labels.length < 2) return { shared: '', parts: [] };
  const linesIn = (from: number, to: number) => linesOf([task.slice(from, to)]);
  const first = linesIn(0, labels[0]!.from);
  // «f(12) (4A»: when nothing follows the last label, each stands after its own words.
  const isAfter = linesIn(labels.at(-1)!.to, task.length).length === 0;
  const parts = labels.map(({ label, from, to }, index) => {
    const own = isAfter
      ? linesIn(labels[index - 1]?.to ?? 0, from).slice(index === 0 ? -1 : 0)
      : linesIn(to, labels[index + 1]?.from ?? task.length);
    return { label, own: own.join('\n').trim() };
  });
  return { shared: (isAfter ? first.slice(0, -1) : first).join('\n').trim(), parts };
}

/**
 * The parts of a check that can be asked one by one, «2A» and «2B», each with what they share.
 * For a check with its own episode the page's order is enough: nothing is proved by it alone.
 */
function partsOf(hold: EmbeddedHold): EmbeddedHold[] {
  const labels = checkItemLabels(hold.text);
  if (labels.length < 2) return [];
  const siblings = labels.map((label) => ({ label, status: 'approved' as const }));
  const parts = labels.flatMap((label) => {
    const { number, letter } = parseGuideLabel(label);
    const item = { element: 'try_it' as const, number, letter, label };
    const printed = printedItemOf(hold.text, item, siblings);
    return printed ? [{ ...hold, text: `${label}) ${printed.text}` }] : [];
  });
  if (parts.length === labels.length) return parts;
  if (!hold.own) return [];
  const { shared, parts: printed } = printedParts(hold.text);
  return printed.length === labels.length && printed.every(({ own }) => own !== '')
    ? printed.map(({ label, own }) => ({ ...hold, text: `${label}) ${shared}\n${own}` }))
    : [];
}

/**
 * Whether the board prints the check letter for letter as the book does: every line of it is
 * there, and beside them nothing but frames. A book may print two questions, or data and no
 * request, so its words cannot always be read as one question. A request the board adds of its
 * own proves nothing.
 */
function printsCheck(ink: readonly string[], hold: EmbeddedHold, check: PrintedCheck): boolean {
  const labelled = (text: string) => text.replace(PART_LABEL, '\n').replace(QUAD, '\n');
  const signsIn = (text: string) =>
    linesOf([labelled(text)])
      .map((line) => folded(signsOf(clauseOf(line))).replace(/[.،,:]+$/u, ''))
      .filter((signs) => signs !== '');
  const heading = checkHeadingsOf(hold.text)[0];
  const printed = signsIn(heading ? hold.text.slice(heading.to) : hold.text);
  const shown = linesOf(ink.filter((one) => !isFrame(one, check)));
  const [task, board] = [printed.join('\n'), shown.flatMap(signsIn).join('\n')];
  return (
    printed.length > 0 &&
    printed.every((line) => isPrinted(line, board)) &&
    shown.every(
      (line) => isOfThePage(line, check) || signsIn(line).every((signs) => isPrinted(signs, task)),
    )
  );
}

/** What the board says of a check that could not be read whole, step by step. */
function traceOf({ steps, stops }: Play, check: PrintedCheck, siblings: readonly PrintedCheck[]) {
  // What a stop asks in its own prompt is asked as much as what the board writes.
  const textsIn = (from: number, to: number) => [
    ...steps
      .slice(Math.max(0, from), to + 1)
      .flatMap(({ said, ink, carried }) => [said, ...ink, ...carried]),
    ...stops.flatMap(({ after, action }) =>
      after >= from && after <= to && action.prompt ? [action.prompt] : [],
    ),
  ];
  const states = (texts: readonly string[], tokens: readonly string[], one = check) =>
    texts.some((text) => {
      const read = text.replace(PART_LABEL, ' ').replace(LABEL, ' ');
      const stated = new Set([...numbersOf(read), ...namesIn(read, one)]);
      return tokens.some((token) => stated.has(token));
    });
  // What one part alone prints: a value it shares proves nothing of it, and neither does one
  // of the example that prints the check.
  const tokensOf = ({ givens, names }: PrintedCheck) => [...givens, ...names];
  const isOfExample = (token: string, { isInside, elsewhere, around }: PrintedCheck) =>
    isInside === true &&
    (elsewhere.has(token) || (!/^\d/u.test(token) && isPrinted(token, around)));
  const ownOf = (one: PrintedCheck, others: readonly PrintedCheck[]) =>
    tokensOf(one).filter(
      (token) =>
        !isOfExample(token, one) && !others.some((other) => tokensOf(other).includes(token)),
    );
  const own = ownOf(check, siblings);
  const counts = steps.map(
    (_, step) => own.filter((token) => states(textsIn(step, step), [token])).length,
  );
  /** The step where most of it stands: an example before it may share a value. */
  const setAt = (last: number) => {
    const most = Math.max(0, ...counts.slice(0, last + 1));
    return most > 0 ? counts.indexOf(most) : null;
  };
  return { textsIn, states, tokensOf, ownOf, own, counts, setAt };
}

/**
 * What the board and its stop ask where most of the check stands: each thing written there, each
 * step, and all of it together, since a question may be drawn in pieces.
 */
function askedAt(play: Play, check: PrintedCheck, siblings: readonly PrintedCheck[]): string[] {
  const { steps, stops } = play;
  const last = Math.max(-1, ...stops.map(({ after }) => after));
  const from = traceOf(play, check, siblings).setAt(last);
  const stop = from === null ? undefined : stops.find(({ after }) => after >= from);
  if (from === null || !stop) return [];
  const inks = steps.slice(from, stop.after + 1).map(({ ink }) => ink);
  // The prompt may ask for the first step of a question the board sets in its own words.
  const isStep = (prompt: string) =>
    asksStep(prompt, check) && taskConflict(prompt, check.task) === 'target';
  const prompts = stops.flatMap(({ after, action: { prompt } }) =>
    after >= from && after <= stop.after && prompt && !isStep(prompt) ? [prompt] : [],
  );
  const each = [...inks.flat(), ...prompts];
  // Lines written as one thing are read as those written apart.
  const lines = each.flatMap(textLines);
  return [
    ...new Set([...each, ...lines, ...inks.map((ink) => ink.join('\n')), inks.flat().join('\n')]),
  ];
}

/** Words that only hand the turn over. Folded. */
const INVITES: ReadonlySet<string> = new Set(
  (
    'دوركم دورك جربوا جربوها جربوه حاولوا حاولوها حاولوه فكروا فكر وقفوا توقفوا خذوا وقتكم وقت دقيقة دقيقتين ' +
    'معكم عندكم لكم بأنفسكم بنفسك أنفسكم لحالكم الكتاب سؤالكم المعطيات معطيات معطى'
  )
    .split(' ')
    .map((word) => folded(word)),
);
/**
 * Whether the board gives the numbers of the check and certainly asks nothing of them. A word
 * that is neither the check's nor an invitation may ask it in some other way.
 */
function isNothingAsked(texts: readonly string[], check: PrintedCheck): boolean {
  const [, thing] =
    new RegExp(`${REQUEST.source}\\s+(\\p{L}{3,})`, 'u').exec(folded(check.task)) ?? [];
  const wanted = new Set([...check.asked, ...(thing ? [stemOf(thing)] : [])]);
  const isKnown = wanted.size + check.unknowns.length > 0;
  return texts.every((text) => {
    // «m∠1 = 37°» only gives a value to a name.
    const read = withAngles(plain(inNotation(text))).replace(
      /m?∠\s*\w+\s*=\s*\d+(?:\.\d+)?|(?<![A-Za-z])[A-Z]{2}\s*=\s*\d+(?:\.\d+)?/gu,
      ' ',
    );
    return (
      !/[؟?]/u.test(text) &&
      !/[A-Za-z∠△]/u.test(read.replace(/(?<=\d\s*)(?:cm|km|mm|kg|g)\b/gu, ' ')) &&
      !REQUEST.test(folded(text)) &&
      wordsOf(text).every((word) => {
        const stem = stemOf(word);
        if (wanted.has(stem)) return false;
        return INVITES.has(folded(word)) || isTalk(word) || (isKnown && check.stems.has(stem));
      })
    );
  });
}

/**
 * What certainly keeps a check from the learner, when its question could not be read whole, or
 * null. The board may set the question in other words, so only this is certain: no stop comes
 * after anything of the check, its solution comes first, nothing is asked of its numbers, or
 * the values of another question stand where its own should. `siblings` are its other parts,
 * one of which may be asked already, and a check set on a picture may take from it what no
 * text gives.
 */
function faultOf(
  play: Play,
  check: PrintedCheck,
  siblings: readonly PrintedCheck[],
  isPictured: boolean,
): EmbeddedHoldProblem | null {
  const { steps, stops, titlesAt } = play;
  const lastStop = Math.max(-1, ...stops.map(({ after }) => after));
  if (lastStop < 0) return 'missing_pause';
  // A page may print nothing but the labels of its parts: the questions are on its pictures.
  if (!/[\p{L}\d]/u.test(check.task.replace(PART_LABEL, ' '))) return null;
  const { textsIn, states, tokensOf, ownOf, own, counts, setAt } = traceOf(play, check, siblings);
  const before = [...titlesAt(lastStop), ...textsIn(0, lastStop)];
  const isSiblingAsked = siblings.some((one) => states(before, ownOf(one, [check]), one));
  // A part all of whose values the others print too is missing only when one of those is asked,
  // and nothing beside it states any of them.
  if (own.length === 0) {
    const beside = textsIn(0, lastStop)
      .flatMap(runsIn)
      .filter((run) => !siblings.some(({ printed }) => isPrinted(compact(run), printed)));
    const shared = tokensOf(check);
    return isSiblingAsked && shared.length > 0 && !states(beside, shared) ? 'wrong_task' : null;
  }

  // Its question comes after the last stop: the learner had the turn on something else.
  const most = Math.max(0, ...counts.slice(0, lastStop + 1));
  const isSetLater = steps.some(
    ({ ink }, step) =>
      step > lastStop &&
      counts[step]! > most &&
      ink.some((one) => /[؟?]/u.test(one) || REQUEST.test(folded(one))),
  );
  if (isSetLater) return 'missing_pause';

  if (!states(before, own)) {
    const added = linesOf(textsIn(0, lastStop)).filter((line) => !isOfThePage(line, check));
    if (setsAnother(added, check, siblings, isPictured)) return 'wrong_task';
    // The picture may say what the board does not, but no part is asked by it beside one that is.
    if (isPictured) return isSiblingAsked ? 'wrong_task' : null;
    return states(textsIn(lastStop + 1, steps.length), own) ? 'missing_pause' : 'wrong_task';
  }
  const from = setAt(lastStop) ?? 0;
  // An example before it has the same words with numbers of its own.
  const stop = stops.find(({ after }) => after >= from)!;
  const since = check.isInside ? textsIn(from, stop.after) : before;
  if (changesGiven(since, check)) return 'wrong_task';
  if (isSolvedFirst(play, check, siblings, { from, to: from })) return 'revealed_early';
  // The step before may ask for what this one gives the numbers of.
  const mayAsk = linesOf(textsIn(from - 1, from - 1)).some(
    (line) =>
      !isOfThePage(line, check) &&
      (/[؟?]/u.test(line) ||
        REQUEST.test(folded(line)) ||
        wordsOf(line).some((word) => check.asked.has(stemOf(word)))),
  );
  const isAsked = mayAsk || !isNothingAsked(linesOf(textsIn(from, stop.after)), check);
  return isAsked ? null : 'wrong_task';
}

/**
 * Whether the answer to a check, or a line of its solution, certainly comes
 * before the first stop after its question. A method told in words is no such line, and neither
 * is what solves another part before this one is set.
 */
function isSolvedFirst(
  { steps, stops, titlesAt }: Play,
  check: PrintedCheck,
  siblings: readonly PrintedCheck[],
  question: Question,
): boolean {
  const stop = stops.find(({ after }) => after >= question.to);
  if (!stop) return false;
  /** A step of a line, read apart: what the check or its page prints is told by nobody. */
  const isTold = (text: string) =>
    !isOfThePage(text, check) && !isPrinted(signsOf(text), check.printed);
  const inkOf = (from: number, to: number) =>
    steps.slice(from, to).flatMap(({ lines }, index) =>
      lines
        .filter((text) => !isOfThePage(text, check))
        .flatMap((text) => [text, ...withSteps(text).slice(1).filter(isTold)])
        .map((text): Line => ({ step: from + index, text, isInk: true })),
    );
  const saidOf = (from: number, to: number) =>
    steps
      .slice(from, to)
      .flatMap(({ said }, index) =>
        [said, ...withSteps(said, saidIn(said)).slice(1).filter(isTold)].map(
          (text): Line => ({ step: from + index, text, isInk: false }),
        ),
      );
  const end = stop.after + 1;
  const isAnothers = (answer: KnownAnswer) =>
    siblings.some(({ known }) => known.some((one) => one.value === answer.value));
  // With no answer known, what the board itself ends on is what it must not tell before.
  const wanted =
    check.known.length > 0 || siblings.length > 0
      ? check.known
      : answersOf(steps, stops, stop, check).list;
  const answers = wanted.filter((one) => !check.isAround(one) && !isAnothers(one));
  // Such an end is told only by a line on this check: a reminder may come to the same number.
  const isOnIt = (sentence: string, { value }: KnownAnswer) =>
    check.known.length > 0 ||
    statedIn(sentence, check).every(
      (one) => check.numbers.has(one) || (value !== undefined && one === rounded(value)),
    );
  const states = (lines: readonly Line[], isTitle = false) =>
    readingsOf(lines).some(
      (reading) =>
        !isAside(reading) &&
        !/[؟?]/u.test(reading.sentence) &&
        // A number alone may be one of the choices, but not in a title.
        (isTitle || saysOfIt(reading)) &&
        answers.some(
          (answer) => discloses(reading, answer, check) && isOnIt(reading.sentence, answer),
        ),
    );
  const titles = titlesAt(stop.after).map((text): Line => ({ step: 0, text, isInk: true }));
  // What a picture says of itself is read by whoever cannot see it.
  const carried = steps
    .slice(question.from, end)
    .flatMap((one, at) =>
      one.carried.map((text) => ({ step: question.from + at, text, isInk: true })),
    );
  if (states(titles, true) || states(carried, true)) return true;
  if (promptTells(stop.action, check)) return true;
  if (states(inkOf(question.from, end)) || states(saidOf(question.from, end))) return true;
  if (worksItOut(inkOf(question.from, end), check)) return true;
  if (worksItOut(saidOf(question.from, end), check)) return true;
  // Before its question an example may use a number or two of the same.
  return siblings.length === 0 && worksItOut(inkOf(0, question.from), check, 3);
}

/** The things a text names: «∠ABC», «PQ». */
const allNames = (text: string) =>
  compact(withAngles(plain(inNotation(text)))).match(/∠\w+|[A-Z]{2,}/gu) ?? [];

/** Whether a prompt sets a calculation that comes to something else than the known answer. */
const calculatesAnother = (prompt: string, { known }: PrintedCheck) => {
  const value = promptCalculationValue(plain(prompt));
  const values = known.flatMap((answer) => answer.value ?? []);
  return value !== null && values.length > 0 && !values.some((one) => mayBeSame(one, value));
};

/**
 * Whether the board asks for something with values or names none of which are the check's. A
 * picture has values and names of its own: beside one, only a name that shares no point with
 * any the check prints is another's.
 */
function setsAnother(
  texts: readonly string[],
  check: PrintedCheck,
  siblings: readonly PrintedCheck[],
  isPictured: boolean,
): boolean {
  const known = [check, ...siblings];
  const printed = new Set(known.flatMap(({ points }) => [...points]));
  return texts.some((text) => {
    const words = wordsOf(text);
    const asks = REQUEST.test(folded(text)) || words.some((word) => check.asked.has(stemOf(word)));
    if (!asks) return false;
    if (isPictured)
      return allNames(text).some((name) => {
        const points = name.replace('∠', '');
        return (
          printed.size > 0 &&
          /^[A-Z]+$/u.test(points) &&
          ![...points].some((one) => printed.has(one))
        );
      });
    const values = statedIn(text, check).filter(
      (value) => !known.some(({ numbers }) => numbers.has(value)),
    );
    const names = allNames(text).filter(
      (name) =>
        !known.some(
          ({ names: own, points }) =>
            own.includes(name) || (points.size > 0 && [...name].every((sign) => points.has(sign))),
        ),
    );
    return values.length + names.length > 0;
  });
}

/** Whether a given of the check is nowhere, and another value stands in its very place. */
function changesGiven(texts: readonly string[], check: PrintedCheck): boolean {
  // «ميله 6 ومقطعه 4» for «ميله 4 ومقطعه 6»: each word has the value of the other.
  const heldBy = (holders: Map<string, Set<string>>, stem: string) =>
    [...holders].flatMap(([value, stems]) => (stems.has(stem) ? [value] : []));
  const stems = new Set([...check.holders.values()].flatMap((one) => [...one]));
  const swapped = [...stems].filter((stem) => {
    const [given, ...others] = heldBy(check.holders, stem);
    const found = new Set(texts.flatMap((text) => heldBy(holdersIn(text), stem)));
    return (
      others.length === 0 &&
      found.size === 1 &&
      !found.has(given!) &&
      check.numbers.has([...found][0]!)
    );
  });
  if (swapped.length > 1) return true;
  // The very words of the question with its own numbers in other places.
  const sameWords = folded(compact(check.task))
    .replace(/\d+(?:\.\d+)?/gu, '#')
    .replace(/[.،]+$/u, '');
  const numbersIn = (text: string) => compact(text).match(/\d+(?:\.\d+)?/gu) ?? [];
  const isShuffled = texts.some((text) => {
    const line = text.replace(LABEL, ' ');
    const words = folded(compact(line))
      .replace(/\d+(?:\.\d+)?/gu, '#')
      .replace(/[.،]+$/u, '');
    const [mine, its] = [numbersIn(line), numbersIn(check.task)];
    return (
      words === sameWords &&
      mine.join() !== its.join() &&
      [...mine].sort().join() === [...its].sort().join()
    );
  });
  if (isShuffled) return true;
  const seen = new Set(texts.flatMap((text) => [...numbersOf(text)]));
  const isGone = (value: string) => !seen.has(value);
  if (![...check.givens].some(isGone)) return false;
  const isOfExample = (value: string) => check.isInside === true && check.elsewhere.has(value);
  // «ميله 9» for «ميله 4».
  const isHeldByAnother = texts.some((text) =>
    [...holdersIn(text)].some(
      ([value, holders]) =>
        !check.numbers.has(value) &&
        !isOfExample(value) &&
        [...check.holders].some(
          ([given, own]) => isGone(given) && [...holders].some((stem) => own.has(stem)),
        ),
    ),
  );
  if (isHeldByAnother) return true;
  // The same words and signs with another number among them.
  const maskOf = (text: string) => folded(compact(text)).replace(/\d+(?:\.\d+)?/gu, '#');
  const listOf = (text: string) => (compact(text).match(/\d+(?:\.\d+)?/gu) ?? []).map(Number);
  const [whole, given] = [maskOf(check.task), listOf(check.task)];
  const pieces = texts.flatMap((text) => [text.replace(LABEL, ' '), ...runsIn(text)]);
  return pieces.some((piece) => {
    const [mask, numbers] = [maskOf(piece), listOf(piece)];
    if (numbers.length === 0 || mask.replace(/#/gu, '').length < 6) return false;
    const places: { same: number; isChanged: boolean }[] = [];
    for (let at = whole.indexOf(mask); at >= 0; at = whole.indexOf(mask, at + 1)) {
      const from = (whole.slice(0, at).match(/#/gu) ?? []).length;
      const own = given.slice(from, from + numbers.length);
      places.push({
        same: own.filter((value, index) => value === numbers[index]).length,
        isChanged: own.some(
          (value, index) =>
            value !== numbers[index] &&
            isGone(String(value)) &&
            !isOfExample(String(numbers[index])),
        ),
      });
    }
    // The question may print one form twice: the place that fits best is the one it is about.
    const best = Math.max(-1, ...places.map(({ same }) => same));
    return places.length > 0 && places.every((one) => one.same < best || one.isChanged);
  });
}

// ── A solution that is certainly missing ────────────────────────────────────────────

/** What only moves a lesson on: praise, the way to the next part, a solution announced. */
const TALK: ReadonlySet<string> = new Set(
  (
    'أحسنتم أحسنت ممتاز ممتازين رائع رائعين تمام شكرا مبروك موفقين بالتوفيق خلصنا انتهينا انتهى خلاص نهاية ' +
    'يا شباب أبطال بطل بنات طلاب ننتقل نشوفكم خير نروح نجي نكمل نواصل نمشي نبدأ نشوف شوفوا خلونا الحين الآن طيب يلا ' +
    'بعد بعدها بعدين ثم من في على إلى مع بعض هذا هذي هذه كلنا اليوم هنا درس دروس جزء فقرة قسم سؤال مثال ' +
    'تمرين نشاط فكرة موضوع تالي تالية قادم قادمة جاي جاية جديد جديدة حل نحل نحله نحلها خطوة خطوات نصل نتأكد نراجع'
  )
    .split(' ')
    .map((word) => folded(word)),
);
/** «الجزء الثاني»: an ordinal is talk only after what it counts. Alone it may be the answer. */
const NEXT_THING =
  /(?<!\p{L})(?:ل|لل|ال)?(?:درس|جزء|فقره|قسم|سؤال|سوال|مثال|تمرين|نشاط|فكره)\s+(?:\d+|(?:ال)?(?:ثاني|ثانيه|ثالث|ثالثه|رابع|رابعه|اخير|اخيره))(?![\p{L}\d])/gu;
const isTalk = (text: string) =>
  (
    folded(text)
      .replace(NEXT_THING, ' ')
      .match(/[^\s.،,:؛;!…«»"'()-]+/gu) ?? []
  ).every((word) =>
    [word, word.replace(/^[وف]/u, '')].some(
      (one) => TALK.has(one) || TALK.has(one.replace(/^(?:ال|لل|بال)/u, '')),
    ),
  );

/** Whether nothing at all follows a stop but talk: no line, no picture, no other question. */
function isNothingAfter({ steps, stops, titlesAt }: Play, { after }: Stop): boolean {
  const before = titlesAt(after);
  const titles = titlesAt(steps.length - 1).filter((title) => !before.includes(title));
  return (
    !titles.some((title) => /[\dA-Za-z∠]/u.test(plain(title))) &&
    !stops.some((one) => one.after > after && one.action.prompt) &&
    steps
      .slice(after + 1)
      .every(
        ({ said, ink, carried, ops }) =>
          carried.length === 0 &&
          ops.every(({ op, text }) => op === 'erase' || (op === 'write' && text !== undefined)) &&
          [said, ...ink].every(isTalk),
      )
  );
}

/** Whether two numbers may be one answer: rounded, in percent, or in a smaller unit. */
const mayBeSame = (a: number, b: number) =>
  [1, 60, 100, 1000].some((scale) =>
    [
      [a * scale, b],
      [a, b * scale],
    ].some(([x, y]) =>
      Number.isInteger(x) && Number.isInteger(y)
        ? x === y
        : Math.abs(x! - y!) <= Math.max(Math.abs(x!), Math.abs(y!)) * 0.01,
    ),
  );

/** Whether two sides in one letter certainly differ: at some value they come to two numbers. */
function differ(a: string, b: string): boolean {
  const letters = [...new Set(`${a}${b}`.match(/[A-Za-z]/gu))];
  const [left, right] = [a, b].map((side) => parseMath(side, 'plain'));
  if (letters.length !== 1 || !left!.ok || !right!.ok) return false;
  if (left.kind !== 'expression' || right.kind !== 'expression') return false;
  return [2, 3, 7].some((value) => {
    const [x, y] = [left.ast, right.ast].map((ast) => evaluate(ast, { [letters[0]!]: value }));
    return x!.ok && y!.ok && !mayBeSame(x!.value, y!.value);
  });
}

/**
 * Whether what follows a stop certainly comes to something else than the approved answer: that
 * answer stands nowhere in it, written or said, and the last thing the board comes to can be
 * read and is another. What cannot be read contradicts nothing.
 */
function endsElsewhere(
  { steps, stops }: Play,
  stop: Stop,
  until: number,
  check: PrintedCheck,
): boolean {
  if (check.known.length === 0) return false;
  const { readings: following } = solutionLines(steps, stops, stop, check);
  const readings = following.filter(({ step }) => step <= until);
  const onBoard = readings.filter((one) => one.isInk && !isAside(one));
  const statements = onBoard.flatMap((one) => one.statements);
  const last = statements.at(-1);
  // «أربعة أكواب ونصف»: a number in words may be heard in more than one way.
  const isUnread = onBoard.some(
    ({ text, statements: own }) =>
      own.some(({ isCut }) => isCut) ||
      /\\[A-Za-z]/u.test(plain(text)) ||
      arabicNumberWords(text).length > 0,
  );
  // A number that stands by itself. «5x» does not say 5.
  const alone = /(?<![\dA-Za-z.)^+×÷/*√-]\s*)\d+(?:\.\d+)?(?![.\d]*\s*[\dA-Za-z(^√×÷/+*-])/gu;
  const amounts = [
    ...readings.flatMap(({ text }) => {
      const read = plain(inNotation(text)).replace(LABEL, ' ');
      return [read, inDecimals(read.replace(/÷/gu, '/'))].flatMap((one) =>
        [...one.matchAll(alone)].map(([value]) => Number(value)),
      );
    }),
    // «240 - 36 = 206» writes 206, whatever it should be.
    ...statements.flatMap(({ run }) =>
      sidesOf(run)
        .filter((side) => /^-?\(?\d+(?:\.\d+)?\)?(?:\/\(?\d+(?:\.\d+)?\)?)?$/u.test(side))
        .flatMap((side) => amountOf(side) ?? []),
    ),
  ];
  const lastSide = last && sidesOf(last.run).at(-1)!;
  const values = check.known.flatMap(({ value }) => value ?? []);
  if (values.length === check.known.length) {
    const amount =
      lastSide === undefined || isUnread || last!.run.includes('≈') ? null : amountOf(lastSide);
    if (amount === null) return false;
    if (!values.some((value) => [amount, ...amounts].some((one) => mayBeSame(one, value))))
      return true;
    // One of several is there. Another is wrong only by its own name.
    return check.known.some((answer) => {
      if (answer.subject === undefined) return false;
      const claim = statements.filter((one) => isClaim(one, answer, new Set(), check)).at(-1);
      const given = claim && amountOf(sidesOf(claim.run).at(-1)!);
      return (
        typeof given === 'number' &&
        !values.some((value) => mayBeSame(given, value)) &&
        !amounts.some((one) => mayBeSame(one, answer.value!))
      );
    });
  }
  const [answer, ...more] = check.known;
  const text = answer!.text;
  if (text === undefined || more.length > 0) return false;
  const signs = signsOf(text);
  if (/[\d=<>≤≥]/u.test(text) && wordsOf(text).length === 0) {
    if (isUnread || !last || readings.some((one) => givesAnswer(one, answer!, check))) return false;
    const wanted = comparisonOf(text);
    const compared = comparisonOf(last.run);
    if (wanted !== null)
      return compared !== null && subjectIn(compared) === subjectIn(wanted) && compared !== wanted;
    if (text.includes('=')) {
      const [left, right = ''] = compact(text).split('=');
      return sidesOf(last.run)[0] === left && /[a-z]/u.test(lastSide!) && differ(right, lastSide!);
    }
    // «7π» for «14π»: the same form with other numbers.
    const formOf = (one: string) => one.replace(/\d+(?:\.\d+)?/gu, '#');
    const given = signsOf(lastSide!);
    return /^#[^\d#]+$/u.test(formOf(signs)) && formOf(given) === formOf(signs) && given !== signs;
  }
  // In words: the answer itself denied, or another of the choices the question prints.
  const wanted = wordsOf(text).map(stemOf);
  if (wanted.length === 0 || negationsIn(text) > 0) return false;
  const said = readings
    .filter(({ sentence }) => !/[؟?]/u.test(sentence) && !MISTAKE.test(folded(sentence)))
    .map(({ sentence }) => wordsOf(sentence));
  // «ليسا متوازيين», «غير متوازيين»: the word before it, or the one before that.
  const isDenied = (words: readonly string[], at: number) =>
    [1, 2].some((back) => at >= back && negationsIn(words[at - back]!) > 0);
  const places = said.flatMap((words) =>
    words.flatMap((_, at) =>
      wanted.every((stem, next) => stemOf(words[at + next] ?? '') === stem)
        ? [isDenied(words, at)]
        : [],
    ),
  );
  if (places.length > 0) return places.every(Boolean);
  if (wanted.length > 1) return false;
  const choices = [
    ...folded(check.task).matchAll(/([\u0621-\u064A]{3,})\s+ام\s+(?=([\u0621-\u064A]{3,}))/gu),
  ]
    .flatMap(([, before, after]) => [before!, after!])
    .map(stemOf);
  const others = choices.filter((choice) => choice !== wanted[0]);
  return (
    others.length < choices.length &&
    onBoard.some(({ sentence }) => {
      const stems = wordsOf(sentence).map(stemOf);
      return negationsIn(sentence) === 0 && others.some((choice) => stems.includes(choice));
    })
  );
}

/**
 * The turn on a check, asked whole or part by part. One inside an example has to be proved
 * whole. One with an episode of its own is refused only for what is certain, and otherwise
 * said to be unproved.
 */
function turnFor(
  play: Play,
  printed: EmbeddedHold,
  unitText: string,
  guideItems: readonly GuideRecord[],
  isElsewhere = false,
): Turn {
  const rest = unitText.replace(printed.text, '\n');
  const hold = printed.own ? { ...printed, text: withoutDescriptions(printed.text) } : printed;
  const check = printedCheck(hold, unitText, guideItems, rest);
  // A provider description can be present on the source copy but must not
  // supply an answer, a missing diagram or the actual task being judged.
  const whole = turnOf(play, check, hold, printed.text);
  if (whole.solution) return whole;

  const cut = partsOf(hold);
  const parts = cut.map((part) => {
    const around = [rest, ...cut.filter((other) => other !== part).map(({ text }) => text)];
    const own = {
      ...printedCheck(part, unitText, guideItems, around.join('\n')),
      isPart: true as const,
      // Which part a picture is of is not said, and one of them may need none.
      ...(hold.own ? { figures: [] } : {}),
    };
    return { check: own, turn: turnOf(play, own, part) };
  });
  const turns = parts.map(({ turn }) => turn);
  const isSeen = seesFigures(play, hold.figures ?? []);
  if (isSeen && turns.length > 0 && turns.every(({ solution }) => solution))
    return {
      status: turns.every(({ status }) => status === 'graded') ? 'graded' : 'stopped',
      solution: turns.every(({ solution }) => solution === 'verified') ? 'verified' : 'unverified',
      asked: true,
    };
  const asked = whole.asked || turns.some((turn) => turn.asked);
  // What the unit prints beside it is copied, not told.
  const page = spaced(unitText);
  const readable = <Of extends PrintedCheck>(one: Of): Of => ({ ...one, page });

  const isPictured = check.needsFigure || check.figures.length > 0;
  const certain = (
    { putAt, problem }: Turn,
    own: PrintedCheck,
    siblings: readonly PrintedCheck[],
  ): EmbeddedHoldProblem | null => {
    if (!putAt)
      return (
        faultOf(play, own, siblings, isPictured) ??
        (setsOther(askedAt(play, own, siblings), own, siblings) ? 'wrong_task' : null)
      );
    if (problem === 'missing_pause') return problem;
    if (isSolvedFirst(play, own, siblings, putAt)) return 'revealed_early';
    // The stops after it ask something, and all of them of other values.
    const following = play.stops.filter(({ after }) => after >= putAt.to);
    return problem === 'wrong_task' &&
      following.every(
        ({ action }) =>
          action.prompt &&
          (setsAnother([action.prompt], own, siblings, isPictured) ||
            calculatesAnother(action.prompt, own) ||
            promptSetsOther(action.prompt, own, siblings) ||
            asksOtherThing(action.prompt, own, siblings)),
      )
      ? problem
      : null;
  };
  const faults =
    whole.putAt || parts.length === 0
      ? [certain(whole, readable(check), [])]
      : parts.map(({ check: own, turn }) =>
          turn.solution
            ? null
            : certain(
                turn,
                readable(own),
                parts.flatMap((other) => (other.check === own ? [] : [other.check])),
              ),
        );
  /** Nothing solves it, or something certainly solves it wrong. */
  const isUnsolved = () => {
    const last = Math.max(-1, ...play.stops.map(({ after }) => after));
    const at = whole.putAt?.to ?? traceOf(play, check, []).setAt(last) ?? (hold.own ? 0 : null);
    const first = at === null ? undefined : play.stops.find(({ after }) => after >= at);
    if (first && !isElsewhere && isNothingAfter(play, first)) return true;
    const each = whole.putAt || parts.length === 0 ? [{ check, turn: whole }] : parts;
    return each.some(({ check: one, turn: { putAt, solution } }) => {
      const stop = putAt ? play.stops.find(({ after }) => after >= putAt.to) : first;
      if (solution || !stop || (one.isPart && !putAt)) return false;
      const next = one.isPart ? play.stops.find(({ after }) => after > stop.after) : undefined;
      const until = next?.after ?? play.steps.length;
      return (
        isSolvedWrong(play.steps, play.stops, stop, one, until) ||
        endsElsewhere(play, stop, until, one)
      );
    });
  };
  const problem =
    faults.find((fault) => fault !== null) ??
    (!isSeen ? 'figure_not_shown' : isUnsolved() ? 'solution_missing' : null);
  if (problem) return { status: 'not_held', problem, asked };
  return { status: 'stopped', unproved: true, asked, evidenceGap: whole.problem };
}

// ── An earlier Scene ────────────────────────────────────────────────────────────────

type Shown = Pick<BoardStep, 'said' | 'ink' | 'lines' | 'carried'>;

/**
 * Each question of a quiz as the learner has it once it is answered: what it asks, the keyed
 * answer, then the explanation. An option that is not keyed is only one of the choices.
 *
 * The engine's own practice attempt needs no exemption. In a lesson of this Planner it is made
 * for exercises only (`oneSlideChecks`), and no exercise is ever a hold.
 */
function quizQuestionsIn({ content }: SceneLike): Shown[][] {
  const { questions } = (content ?? {}) as { questions?: unknown };
  if (!Array.isArray(questions)) return [];
  const written = (text: string): Shown[] => {
    const read = withoutMathMarks(withBreaks(text));
    return read.trim() === ''
      ? []
      : [{ said: '', ink: [read], lines: linesOf([read]), carried: [] }];
  };
  return (questions as (Partial<QuizQuestion> | null)[]).map((entry) => {
    const { question, options, answer, analysis } = entry ?? {};
    const keyed = (Array.isArray(answer) ? answer : []).map(
      (key) => options?.find(({ value }) => value === key)?.label ?? key,
    );
    return [
      ...written(question ?? ''),
      ...keyed.flatMap((key) => written(`الجواب: ${key}`)),
      ...written(analysis ?? ''),
    ];
  });
}

/** A Scene step by step. A slide is one step: what stands on it and what is said over it. */
function shownIn(scene: SceneLike): Shown[] {
  const steps = boardSteps(scene);
  if (steps.length > 0) return steps;
  const said = ((scene.actions ?? []) as HeldAction[])
    .flatMap(({ type, text }) => (type === 'speech' && text ? [text] : []))
    .join(' ');
  const lines = canvasLines(scene.content).map(withoutMathMarks);
  return [{ said, ink: lines, lines, carried: [] }];
}

/** The words and notation actually shown or spoken, excluding titles and citations. */
export function teachingText(scene: SceneLike): string {
  return shownIn(scene)
    .flatMap(({ lines, said }) => [...lines, said])
    .join('\n');
}

/** What leads from one step to the next on a line: an arrow, «إذن», «ومنه». */
const LEADS_ON =
  /[→⇒⟹⟶←⇐⟸∴]|(?<=\s)[-=]+>(?=\s)|\\(?:[Ll]ong)?(?:[Ll]eft|[Rr]ight)arrow(?![A-Za-z])|\\(?:implies|therefore|to)(?![A-Za-z])|(?<!\p{L})(?:[وف]?(?:إذن|اذن|إذًا|إذاً)|ومنها?|وبالتالي)(?![\p{L}\p{M}])/gu;
/** The steps a text writes: its lines, and what one line joins by an arrow or «إذن». */
const stepsIn = (text: string): string[] =>
  textLines(visible(text))
    .flatMap((line) => line.split(LEADS_ON))
    .filter((step) => /[\p{L}\d]/u.test(step));
/** A text as it stands, and each step it writes when there are more. */
const withSteps = (text: string, steps = stepsIn(text)): string[] =>
  steps.length > 1 ? [text, ...steps] : [text];
/** What a step of a board says, step by step. */
const saidIn = (said: string) => sentencesOf(said).flatMap(stepsIn);

/** Whether a text sets a check: its words, its formula with its values, or its whole request. */
function setterOf(check: PrintedCheck): (text: string) => boolean {
  const its = formulaOf(check.task);
  return (text) => {
    if (isWhole(text, check)) return true;
    const mine = its && formulaOf(text);
    if (mine && agreementOf(mine, its) === 'same') return true;
    return statesAll(text, check) && asksCheck(clauseOf(text), check);
  };
}
/** Whether a line sets the check, or two or three that follow one another do. */
const setsInRow = (lines: readonly string[], sets: (text: string) => boolean) =>
  lines.some((_, from) =>
    [1, 2, 3].some(
      (count) => from + count <= lines.length && sets(lines.slice(from, from + count).join('\n')),
    ),
  );

/**
 * Whether a Scene goes on with the check that the one before left open: that one ends on the
 * check, and this one opens with a step from its values and turns to nothing else.
 */
function goesOnWith(before: SceneLike, scene: SceneLike, check: PrintedCheck): boolean {
  const states = (text: string) => /=/u.test(compact(inNotation(text)));
  const written = (shown: readonly Shown[]) =>
    shown.flatMap(({ lines, said }) => [...lines.flatMap(stepsIn), ...saidIn(said)]);
  const [open, next] = [shownIn(before), shownIn(scene)];
  const [left, taken] = [open.flatMap(({ lines }) => lines.flatMap(stepsIn)), written(next)];
  const last = left.findLastIndex(states);
  const first = taken.find(states);
  if (last < 0 || first === undefined) return false;
  if (!setsInRow(left.slice(Math.max(0, last - 2), last + 1), setterOf(check))) return false;
  const turns = (text: string) =>
    /[؟?]/u.test(text) ||
    REQUEST.test(folded(text)) ||
    /(?<!\p{L})[وف]?حل(?:وا|ي)?\s+(?:ال)?(?:معادل|متباين|نظام)/u.test(folded(text)) ||
    ASIDE.test(folded(text)) ||
    TURNS_TO_ANOTHER.test(folded(text));
  if (taken.some(turns)) return false;
  const answers = check.known.flatMap(({ value }) => (value === undefined ? [] : rounded(value)));
  const numbers = statedIn(first, check).filter(
    (value) => check.givens.includes(value) || !answers.includes(value),
  );
  const made = numbers.filter((value) => !check.givens.includes(value));
  const isStep =
    made.length < numbers.length &&
    made.every((value) => check.firstResults.has(value)) &&
    (made.length === 0 || numbers.length < check.givens.length);
  return isStep && answersIt([...open, ...next], [], check);
}

/**
 * Whether an earlier Scene certainly answers this check: it sets the check and then gives its
 * answer or works on it, or one line of it works with every value of the check and ends on the
 * answer. The answer's number alone, the method on other values, or the question left open for
 * the learner tells nothing.
 */
function isAnsweredIn(scene: SceneLike, check: PrintedCheck): boolean {
  const steps = shownIn(scene);
  return (
    answersIt(steps, boardTitles(scene, steps.length), check) ||
    quizQuestionsIn(scene).some((shown) => answersIt(shown, [], check))
  );
}
function answersIt(
  steps: readonly Shown[],
  titles: readonly string[],
  check: PrintedCheck,
): boolean {
  const linesFrom = (from: number) =>
    steps.slice(from).flatMap(({ said, lines, carried }, index): Line[] => [
      // What the book prints beside the check is copied, not told.
      ...[
        ...lines
          .filter((line) => !isOfThePage(line, check))
          .flatMap((line) => withSteps(line))
          .filter((line) => !isOfThePage(line, check)),
        ...carried,
      ].map((text) => ({ step: from + index, text, isInk: true })),
      ...(said.trim() === '' ? [] : withSteps(said, saidIn(said))).map((text) => ({
        step: from + index,
        text,
        isInk: false,
      })),
    ]);
  const sets = setterOf(check);
  // How a Scene splits its lines over what it writes decides nothing.
  const at = titles.some(sets)
    ? 0
    : steps.findIndex(
        ({ said, ink, lines, carried }) =>
          [said, ...ink, ink.join('\n'), ...carried].some(sets) ||
          setsInRow(lines.flatMap(stepsIn), sets) ||
          setsInRow(saidIn(said), sets),
      );
  if (at < 0) {
    const all = linesFrom(0);
    return (
      check.givens.length > 2 &&
      worksItOut(all, check, check.givens.length) &&
      readingsOf(all).some(
        (reading) =>
          !isAside(reading) &&
          reading.statements.some(
            (statement) =>
              !statement.isCut &&
              usedIn(statement.run, check).length === check.givens.length &&
              check.known.some((answer) => endsOn(statement, answer, check)),
          ),
      )
    );
  }
  const following = linesFrom(at);
  const answers = check.known.filter((answer) => !check.isAround(answer));
  // «أوجد المتوسط للقيم 3، 5، 7» prints its answer and does not give it.
  // Neither does its «x = 4», read apart, when 4 is what the check comes to as well.
  const isRead = (text: string, { value }: KnownAnswer) =>
    value !== undefined &&
    check.numbers.has(rounded(value)) &&
    (sets(text) || (/=/u.test(text) && isPrinted(signsOf(text), check.printed)));
  const tellsIt = (lines: readonly Line[]) => {
    const readings = readingsOf(lines).filter(
      (reading) => !isAside(reading) && !/[؟?]/u.test(reading.sentence),
    );
    // One number alone under the question is its answer. Several are its choices.
    const alone = readings.filter((reading) => reading.isInk && !saysOfIt(reading));
    const numbers = new Set(alone.flatMap(({ sentence }) => statedIn(sentence, check)));
    return readings.some(
      (reading) =>
        (saysOfIt(reading) || (reading.isInk && numbers.size === 1)) &&
        answers.some((one) => discloses(reading, one, check) && !isRead(reading.text, one)),
    );
  };
  const headings = titles.map((text): Line => ({ step: 0, text, isInk: true }));
  // The question in other words, «7 + 2x = 17», is no work on it.
  const working = following.filter(({ text }) => !sets(text));
  return tellsIt(following) || tellsIt(headings) || worksItOut(working, check);
}

/** Follow an explicit equation through intervening non-mathematical Scenes.
 * Only a value assigned to the same unknown that satisfies the actual equation
 * proves a disclosure. Repeated assignments on one line can be a choice list.
 */
function equationDisclosure<Of extends SceneLike>(
  scenes: readonly Of[],
  check: PrintedCheck,
): Of | undefined {
  const task = formulaOf(check.task);
  if (!task || task.given.size || !task.form.includes('=')) return;
  const [left, right, extra] = task.form.split('=');
  const names = new Set(task.form.match(/[a-z]/gu));
  if (!left || !right || extra !== undefined || names.size !== 1) return;
  const [name] = [...names];
  const sets = setterOf(check);
  const assignment = new RegExp('^' + name + '=([0-9.()+×÷/^√-]+)$', 'u');
  let open = false;
  // Board narration repeats the ink. Never join two different quiz items.
  const tells = (steps: readonly Shown[]) => {
    for (const step of steps) {
      for (const raw of [...step.lines, step.said].flatMap(stepsIn)) {
        const clauses = raw.split(/[،,]\s*(?=[^،,]*=)/u);
        // On a board the answer label belongs to the sentence. Strip only an
        // affirmative prefix, never negation, a choice list or a question.
        const equation = (line: string) =>
          compact(
            line.replace(
              /^\s*(?:الحل|الجواب|الإجابة|الاجابة)(?:\s+الصحيح[ة]?)?\s*(?:هو|هي|:|=)?\s*(?=[a-z]\s*=)/u,
              '',
            ),
          );
        if (clauses.filter((t) => assignment.test(equation(t))).length > 1) continue;
        for (const line of clauses) {
          const text = folded(line);
          const math = equation(line);
          if (sets(line) && !assignment.test(math)) {
            open = true;
            continue;
          }
          if (!open) continue;
          if (
            /^(?:حل|اوجد|احسب|solve|find)\s/u.test(text.trim()) ||
            REQUEST.test(text) ||
            ASIDE.test(text) ||
            TURNS_TO_ANOTHER.test(text) ||
            /[?؟]/u.test(line)
          ) {
            open = false;
            continue;
          }
          const written = assignment.exec(math)?.[1];
          if (written !== undefined) {
            const answer = amountOf(written);
            // The page may have assigned this value to the same letter in a different example.
            if (answer === null) continue;
            const values = new Map([[name!, answer]]);
            const a = valueAt(left, values),
              b = valueAt(right, values);
            if (a !== null && b !== null && Math.abs(a - b) < 1e-9) return true;
            open = false;
          } else if (math.includes('=') && !sets(line)) {
            const digits = statedIn(line, check);
            if (!digits.some((n) => check.givens.includes(n))) open = false;
          }
        }
      }
    }
    return false;
  };
  for (const scene of scenes) {
    const questions = quizQuestionsIn(scene);
    if (!questions.length && tells(shownIn(scene))) return scene;
    for (const q of questions) {
      open = false;
      // The label "answer" is added by quizQuestionsIn, not part of its equation.
      if (
        tells(
          q.map((step) => ({
            ...step,
            lines: step.lines.map((line) =>
              line.replace(
                /^الجواب:\s*(?:(?:الحل|الجواب|الإجابة)(?:\s+الصحيح[ة]?)?\s*(?:هو|هي|:|=)?\s*)?/u,
                '',
              ),
            ),
          })),
        )
      )
        return scene;
      open = false;
    }
  }
}

/** The first of these Scenes that answers a check, asked whole or one of its parts. */
function answeredBefore<Of extends SceneLike>(
  scenes: readonly Of[],
  printed: EmbeddedHold,
  unitText: string,
  guideItems: readonly GuideRecord[],
): Of | undefined {
  if (scenes.length === 0) return undefined;
  const rest = unitText.replace(printed.text, '\n');
  const hold = printed.own ? { ...printed, text: withoutDescriptions(printed.text) } : printed;
  const cut = partsOf(hold);
  const checks = [
    printedCheck(hold, unitText, guideItems, rest),
    ...cut.map((part) => {
      const others = cut.filter((other) => other !== part).map(({ text }) => text);
      return printedCheck(part, unitText, guideItems, [rest, ...others].join('\n'));
    }),
  ].map((check) => ({ ...check, page: spaced(unitText) }));
  const disclosed = scenes.find((scene, at) =>
    checks.some(
      (check) =>
        isAnsweredIn(scene, check) || (at > 0 && goesOnWith(scenes[at - 1]!, scene, check)),
    ),
  );
  if (disclosed) return disclosed;
  for (const check of checks) {
    const earlier = equationDisclosure(scenes, check);
    if (earlier) return earlier;
  }
  return undefined;
}

/**
 * What the lesson holds now for every printed check that owes a turn, from its live Scenes: the
 * one reading the run, a regeneration, a restore, the review and Submit all use. One record for
 * each check, and one more, never held, for each separate episode that repeats the attempt of
 * one inside an example. A check whose episode is planned and not written yet is left out only
 * when `unwritten` names it. What the unit prints beside a check is no part of its own solution.
 * `scenes` stand in the order they play: one before the turn that answers the check reveals it.
 * `guideItems` are the attempt's records of the teacher guide:
 * without them no answer but the one a check's own words define is known, and nothing else can
 * be graded or found wrong. Every reader has to pass the same ones.
 */
export function embeddedHoldRecords(
  outlines: readonly SceneOutline[],
  scenes: readonly {
    id?: string;
    outlineId?: string | null;
    content?: unknown;
    actions?: unknown;
  }[],
  holds: readonly EmbeddedHold[],
  unitTextOf: (unitId: string) => string | undefined,
  unwritten: ReadonlySet<string> = new Set(),
  guideItems: readonly GuideRecord[] = [],
): EmbeddedHoldRecord[] {
  return holds.flatMap((hold) => {
    const { unitId, taskId } = hold;
    const unitText = unitTextOf(unitId) ?? hold.text;
    const record = (
      outlineId: string | null,
      status: EmbeddedHoldStatus,
      problem?: EmbeddedHoldProblem,
    ): EmbeddedHoldRecord => ({
      unitId,
      taskId,
      outlineId,
      status,
      ...(problem ? { problem } : {}),
    });
    const read = (played: readonly SceneLike[], isElsewhere = false) =>
      turnFor(playOf(played), hold, unitText, guideItems, isElsewhere);
    const sceneOf = (id: string) => scenes.find(({ outlineId }) => outlineId === id);
    const held = (host: string, { status, problem, solution, unproved, evidenceGap }: Turn) => ({
      ...record(host, status, problem),
      ...(solution ? { solution } : {}),
      ...(unproved ? { unproved, evidenceGap } : {}),
    });
    // A sound turn is none when an earlier Scene gave the answer. What is wrong with the turn
    // itself is said first: writing its episode again settles that.
    const judged = (host: string, turn: Turn, episodes: readonly string[]) => {
      if (turn.status === 'not_held') return held(host, turn);
      const first = scenes.findIndex(
        ({ outlineId }) => typeof outlineId === 'string' && episodes.includes(outlineId),
      );
      const before = scenes.slice(0, Math.max(0, first));
      const teller = answeredBefore(before, hold, unitText, guideItems);
      if (!teller) return held(host, turn);
      // Keep publication gated when a different worked example solves the
      // equation as an intermediate step. Let a teacher edit the overlap.
      const prior = outlines.find((o) => o.id === teller.outlineId);
      const intermediate = () => {
        if (
          !prior ||
          prior.teachingRole !== 'worked_example' ||
          !prior.sourceContentUnitIds?.length ||
          cites(prior, unitId)
        )
          return false;
        const task = formulaOf(printedCheck(hold, unitText, guideItems).task)?.form;
        if (!task?.includes('=')) return false;
        const lines = boardSteps(teller).flatMap((step) => step.lines.flatMap(stepsIn));
        const at = lines.findIndex((line) => compact(line) === task);
        return (
          at > 0 &&
          lines.slice(0, at).some((line) => {
            const form = formulaOf(line)?.form;
            return form?.includes('=') && form !== task;
          })
        );
      };
      return {
        ...record(host, 'not_held', 'revealed_early'),
        ...(intermediate() ? { intermediate: true as const } : {}),
        ...(teller.outlineId || teller.id ? { revealedIn: teller.outlineId || teller.id } : {}),
      };
    };
    // Another board that teaches the unit may hold the solution: then none is certainly missing.
    const isTaughtElsewhere = (episodes: readonly string[]) =>
      outlines.some(
        (outline) =>
          outline.type === 'whiteboard-episode' &&
          cites(outline, unitId) &&
          !episodes.includes(outline.id) &&
          !/^(?:orientation|summary)$/u.test(outline.teachingRole ?? ''),
      );

    if (hold.own) {
      // One episode may ask it and the next solve it, or each may set one part: that is one
      // turn, through every episode about it in the plan's order.
      const own = checkEpisodes(outlines, unitId);
      const host = own[0]?.id;
      const about = (['check_understanding', 'worked_example'] as const).flatMap((role) =>
        episodesOf(outlines, role, unitId).filter((outline) => isAbout(outline, unitId)),
      );
      const episodes = outlines
        .filter((outline) => own.includes(outline) || about.includes(outline))
        .map(({ id }) => id);
      if (host === undefined) return [record(null, 'not_held', 'wrong_host')];
      if (episodes.some((id) => unwritten.has(id))) return [];
      const turn = read(
        episodes.flatMap((id) => sceneOf(id) ?? []),
        isTaughtElsewhere(episodes),
      );
      return [judged(host, turn, episodes)];
    }

    const host = embeddedHoldHost(outlines, unitId)?.id;
    // No episode to write again: the plan itself has no place for the check.
    if (host === undefined) return [record(null, 'not_held', 'wrong_host')];
    const elsewhere = scenes.flatMap((scene) =>
      scene.outlineId && scene.outlineId !== host && read([scene]).asked ? [scene.outlineId] : [],
    );
    const repeated = elsewhere.map((outlineId) => record(outlineId, 'not_held', 'duplicate'));
    if (unwritten.has(host)) return repeated;
    const scene = sceneOf(host);
    const turn = scene && read([scene], isTaughtElsewhere([host]));
    if (turn && turn.status !== 'not_held') return [judged(host, turn, [host]), ...repeated];
    const problem = elsewhere.length > 0 ? 'wrong_host' : (turn?.problem ?? 'missing_pause');
    return [record(host, 'not_held', problem), ...repeated];
  });
}

// ── What the board may grade on ─────────────────────────────────────────────────────

/**
 * The guide as the native decision of a V3 episode may read it: only an approved answer grades
 * a learner. A question whose answer is only settled keeps its own turn, and the engine grades
 * it on its own closed calculation or not at all. Every other reader keeps the whole guide.
 */
export function approvedAnswersOnly<
  Guard extends { planOf(outlineId: string): GuideOutlinePlan | undefined },
>(
  guard: Guard | undefined,
  guideItems: readonly Pick<KafuoTeacherGuideItem, 'contentUnitId' | 'label' | 'status'>[],
): Guard | undefined {
  if (!guard) return undefined;
  const keyOf = (item: { contentUnitId: string | number; label: string }) =>
    JSON.stringify([String(item.contentUnitId), item.label]);
  const approved = new Set(
    guideItems.filter(({ status }) => status === 'approved').map((item) => keyOf(item)),
  );
  const isApproved = (item: KeyedGuideItem) => approved.has(keyOf(item));
  return {
    ...guard,
    planOf: (outlineId: string) => {
      const plan = guard.planOf(outlineId);
      return (
        plan && {
          ...plan,
          items: plan.items.filter(isApproved),
          ...(plan.beforeTry ? { beforeTry: plan.beforeTry.filter(isApproved) } : {}),
        }
      );
    },
  };
}

// ── A resume ────────────────────────────────────────────────────────────────────────

export interface EmbeddedHoldChanges {
  /** Retained, and proved no more: nothing would hold the learner's attempt on it. */
  lost: EmbeddedHold[];
  /** Retained with other words or another figure than the lesson proves now. */
  changed: EmbeddedHold[];
  /** Proved now, and unknown to the plan the attempt retained. */
  added: EmbeddedHold[];
}

/**
 * The holds an attempt retained against those its lesson proves now. A plan taken up again
 * goes on only while none is lost or changed: its episode was planned on the retained one.
 */
export function compareEmbeddedHolds(
  retained: readonly EmbeddedHold[] | undefined,
  proved: readonly EmbeddedHold[],
): EmbeddedHoldChanges {
  const same = (a: EmbeddedHold, b: EmbeddedHold) => a.unitId === b.unitId && a.taskId === b.taskId;
  const evidence = ({ own, text, figures }: EmbeddedHold) =>
    JSON.stringify([
      own === true,
      text,
      (figures ?? []).map(({ id, sha256 }) => `${id}/${sha256 ?? ''}`).sort(),
    ]);
  const before = retained ?? [];
  const nowOf = (hold: EmbeddedHold) => proved.find((entry) => same(entry, hold));
  return {
    lost: before.filter((hold) => !nowOf(hold)),
    changed: before.filter((hold) => {
      const now = nowOf(hold);
      return now !== undefined && evidence(now) !== evidence(hold);
    }),
    added: proved.filter((hold) => !before.some((entry) => same(entry, hold))),
  };
}
