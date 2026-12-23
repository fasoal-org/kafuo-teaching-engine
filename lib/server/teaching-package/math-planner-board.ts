/**
 * The boards of a mathematics Planner V3 lesson: which planned episode sets a task of the book,
 * and what its finished board shows and says, step by step, up to each stop. Read by the
 * embedded checks (`math-planner-holds.ts`) and by the figures of the tasks
 * (`math-planner-figures.ts`), both from the same plain text.
 */
import { withoutMathMarks } from '@/lib/server/teaching-package/check-quiz-keys';
import { arabicNumberWords } from '@/lib/server/teaching-package/guide-answer-compare';
import { bareText, folded } from '@/lib/server/teaching-package/math-planner-items';
import type { SceneOutline } from '@/lib/types/generation';

// ── The episode that sets a task ────────────────────────────────────────────────────

export const cites = (outline: SceneOutline, unitId: string) =>
  (outline.sourceContentUnitIds ?? []).map(String).includes(unitId);
export const isAbout = (outline: SceneOutline, unitId: string) =>
  String(outline.sourceContentUnitIds?.[0] ?? '') === unitId;

/** The board episodes of one teaching role that cite the unit, in the plan's order. */
export const episodesOf = (
  outlines: readonly SceneOutline[],
  role: 'worked_example' | 'check_understanding',
  unitId: string,
) =>
  outlines.filter(
    (outline) =>
      outline.type === 'whiteboard-episode' &&
      outline.teachingRole === role &&
      cites(outline, unitId),
  );

/** The one episode of a role that is about the unit, else the first that cites it. */
export function episodeOf(
  outlines: readonly SceneOutline[],
  role: 'worked_example' | 'check_understanding',
  unitId: string,
): SceneOutline | undefined {
  const episodes = episodesOf(outlines, role, unitId);
  return episodes.find((outline) => isAbout(outline, unitId)) ?? episodes[0];
}

/**
 * The episodes of a check with an episode of its own, the one that asks it first: its check
 * episode, and the worked example that solves it apart. A lesson may do both in one.
 */
export function checkEpisodes(outlines: readonly SceneOutline[], unitId: string): SceneOutline[] {
  const solves = episodeOf(outlines, 'worked_example', unitId);
  const asks = episodeOf(outlines, 'check_understanding', unitId);
  if (!asks) return solves ? [solves] : [];
  const isItsSolution =
    solves !== undefined &&
    (isAbout(solves, unitId) ||
      (solves.sourceContentUnitIds ?? []).every((id) => cites(asks, String(id))));
  return isItsSolution ? [asks, solves] : [asks];
}

// ── The finished board ──────────────────────────────────────────────────────────────

interface BoardOp {
  op?: string;
  id?: string;
  text?: string;
  latex?: string;
  label?: string;
  rows?: string[][];
  src?: string;
  target?: string;
  ids?: string[];
  all?: boolean;
  region?: { x: number; y: number; w: number; h: number };
  x?: number;
  y?: number;
  /** The words a picture carries for who cannot see it. */
  alt?: string;
  /** What a widget is drawn with, its marks and labels included. */
  params?: unknown;
}

/** One thing on the board: what it writes or shows, and the step that put it there. */
export interface BoardObject {
  step: number;
  ink: string;
  src?: string;
}

export interface BoardStep {
  said: string;
  ink: string[];
  /** The same in the order it is drawn, a table cell by cell: «6x + 17 = 65». */
  lines: string[];
  /** What its pictures and widgets state without writing it: no part of the question. */
  carried: string[];
  ops: BoardOp[];
}

/** Signs nobody sees: joiners, directions, a soft hyphen. */
const INVISIBLE = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;
export const visible = (text: string) => text.replace(INVISIBLE, '');

/** One word that says a number, or the first word of one («اثنا» of «اثنا عشر»). */
const isNumberWord = (word: string) =>
  arabicNumberWords(word).length > 0 ||
  arabicNumberWords(`${word} عشر`)[0] !== 10 ||
  /^[اآ]لاف$/u.test(bareText(word));
/**
 * «خمسة و ستون», «خمسةو ستون» and a number broken over two lines are «خمسة وستون». Only between
 * two words that say numbers: any other «و» stays as it is written.
 */
const joinedNumbers = (text: string) =>
  text
    .replace(/(?<=ة\p{M}*)و(?=\p{M}*[\s\p{L}])/gu, ' و')
    .replace(
      /([\p{L}\p{M}]+)\s+و\p{M}*\s*(?=([\p{L}\p{M}]+))/gu,
      (all, before: string, after: string) =>
        isNumberWord(before) && isNumberWord(after) ? `${before} و` : all,
    );

/**
 * A minus that opens a formula belongs to it, however far the formula sets it off: «- 2x = 8» in
 * an equation is no item of a list, and a reader of plain text must not take it for one.
 */
const withSign = (latex: string) => latex.replace(/^(\s*)[-−–]\s+(?=\S)/u, '$1-');
const withSigns = (text: string) =>
  text.replace(/(\\[([]|(?<!\$)\$\$?)\s*[-−–]\s+(?=[\dA-Za-z(\\])/gu, '$1-');

/** A text whose lines end in HTML («<br>», «</li>») with its line breaks written as such. */
export const withBreaks = (text: string) =>
  text
    .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr)>/giu, '\n')
    .replace(
      /<(?:p|div|li|ul|ol|span|strong|em)(?:\s[^<>]*)?>|<\/(?:ul|ol|span|strong|em)>/giu,
      ' ',
    );
/**
 * What a text holds line by line, however its lines are broken: a new line, HTML, or the «\\»
 * of TeX with the environment around it.
 */
export const textLines = (text: string): string[] =>
  withBreaks(text)
    .replace(/\\begin\s*\{(?:array|tabular|alignedat)\}\s*\{[^{}]*\}/gu, ' ')
    .replace(/\\(?:begin|end)\s*\{[^{}]*\}/gu, ' ')
    .split(/\n|\\\\(?:\s*\[\s*-?[\d.]+\s*(?:pt|em|ex|mm|cm)\s*\]|(?![()[\]]))/u)
    .filter((line) => line.trim() !== '');

const inkOf = (op: BoardOp) =>
  [
    withSigns(withBreaks(op.text ?? '')),
    withSign(op.latex ?? ''),
    op.label ?? '',
    ...(op.rows ?? []).map((row) => row.join(' ')),
  ]
    .filter((ink) => ink.trim() !== '')
    .map(withoutMathMarks)
    .join('\n');

/** A cell that is one value, which only its column or its row says what it is of. */
const isValueCell = (cell: string) => /^\s*-?[\d٠-٩][^=<>≤≥]*$/u.test(cell);
/** What an op writes, line by line. A value in a table is read with its column's name and alone. */
function linesOf(op: BoardOp): string[] {
  if (!op.rows) return joinedNumbers(inkOf(op)).split('\n');
  const [head = [], ...rows] = op.rows;
  const isHeaded = rows.length > 0 && !head.some(isValueCell);
  const cells = (isHeaded ? rows : op.rows).flatMap((row) =>
    row.flatMap((cell, at) => {
      const name = isHeaded ? head[at] : at > 0 && !isValueCell(row[0]!) ? row[0] : undefined;
      return isValueCell(cell) && name?.trim() ? [`${name} = ${cell}`, cell] : [cell];
    }),
  );
  return cells.map(withoutMathMarks);
}

/** Every word and number inside a value, whatever holds them. */
function wordsIn(value: unknown): string[] {
  if (typeof value === 'string' || typeof value === 'number')
    return [withoutMathMarks(String(value))];
  return value !== null && typeof value === 'object' ? Object.values(value).flatMap(wordsIn) : [];
}

/**
 * The names that are out once a step is: the scene's, the board's, and those of the steps up to
 * it. A later step is sent to the learner when it is released and not before
 * (`whiteboard-episode/learner-projection.ts`), so its name may say what it comes to.
 */
export function boardTitles(scene: { content?: unknown }, last: number): string[] {
  const { title, content } = scene as {
    title?: unknown;
    content?: { program?: { title?: unknown; steps?: { title?: unknown }[] } };
  };
  const program = content?.program;
  const steps = (program?.steps ?? []).slice(0, last + 1);
  return wordsIn([title, program?.title, steps.map((step) => step?.title)]);
}

export function boardSteps(scene: { content?: unknown }): BoardStep[] {
  const steps = (scene.content as { program?: { steps?: unknown[] } } | undefined)?.program?.steps;
  return (steps ?? []).map((step) => {
    const { say, sentences, ops } = (step ?? {}) as {
      say?: string;
      sentences?: { text?: string }[];
      ops?: BoardOp[];
    };
    const said = (sentences ?? []).map((sentence) => sentence.text ?? '').join(' ');
    return {
      said: said.trim() === '' ? (say ?? '') : said,
      ink: (ops ?? []).map(inkOf).filter((ink) => ink !== ''),
      lines: (ops ?? []).flatMap(linesOf).filter((line) => line.trim() !== ''),
      carried: (ops ?? []).flatMap(({ alt, params }) => wordsIn([alt, params])),
      ops: ops ?? [],
    };
  });
}

/** What is still on the board after step `last`. */
export function boardAfter(steps: readonly BoardStep[], last: number): BoardObject[] {
  const live = new Map<string, BoardObject & { x?: number; y?: number }>();
  steps.slice(0, last + 1).forEach(({ ops }, step) =>
    ops.forEach((op, index) => {
      if (op.op === 'erase') {
        for (const [id, { x, y }] of live) {
          const { region } = op;
          const inside =
            region !== undefined &&
            x !== undefined &&
            y !== undefined &&
            x >= region.x &&
            x <= region.x + region.w &&
            y >= region.y &&
            y <= region.y + region.h;
          if (op.all || op.ids?.includes(id) || inside) live.delete(id);
        }
        return;
      }
      const ink = inkOf(op);
      const id = op.op === 'transform' ? op.target : (op.id ?? `${step}/${index}`);
      if (id === undefined || (ink === '' && op.src === undefined)) return;
      const { x, y } = { ...live.get(id), ...op };
      live.set(id, { step, ink, ...(op.src !== undefined ? { src: op.src } : {}), x, y });
    }),
  );
  return [...live.values()];
}

export interface HeldAction {
  type?: string;
  text?: string;
  prompt?: string;
  purpose?: string;
  resume?: string;
  practice?: string;
  key?: { kind?: string; value?: unknown; values?: unknown[] };
  options?: { label?: string; value?: string }[];
  authority?: { source?: string };
}

/** One real stop and the last step the learner has seen when it comes, -1 before the first. */
export interface Stop {
  after: number;
  action: HeldAction;
}

const spoken = (text: string) => text.replace(/\s+/gu, ' ').trim();

/**
 * The stops of a scene, each tied to the step it follows. Speech is saved in step order, so
 * the steps are walked through it once: a sentence said twice is never taken for its first
 * time. A pause is the learner's turn only when it is there for thinking and ends when the
 * learner says so.
 */
export function stopsOf(steps: readonly BoardStep[], actions: readonly HeldAction[]): Stop[] {
  let all = '';
  const stops: { offset: number; action: HeldAction }[] = [];
  for (const action of actions) {
    if (action.type === 'speech') all = spoken(`${all} ${action.text ?? ''}`);
    const waits =
      action.type === 'pause' && action.purpose === 'thinking' && action.resume === 'learner';
    if (action.type === 'activity' || waits) stops.push({ offset: all.length, action });
  }
  let cursor = 0;
  /** Where each spoken step ends. One whose words were changed since ends with the one before. */
  const ends = steps.flatMap(({ said }, index) => {
    const words = spoken(said);
    if (words === '') return [];
    const at = all.indexOf(words, cursor);
    if (at >= 0) cursor = at + words.length;
    return [{ index, end: cursor }];
  });
  return stops.map(({ offset, action }) => ({
    after: ends.filter(({ end }) => end <= offset).at(-1)?.index ?? -1,
    action: {
      ...action,
      ...(action.prompt !== undefined
        ? { prompt: withoutMathMarks(withBreaks(action.prompt)) }
        : {}),
    },
  }));
}

// ── What is said, as it would be written ────────────────────────────────────────────

/** The one number a run of words says, or null. */
const saidNumber = (words: string) => {
  const numbers = /\d/u.test(words) ? [] : arabicNumberWords(words);
  return numbers.length === 1 ? numbers[0]! : null;
};

/** The words for a sign or a variable, folded. */
const SPOKEN_SIGNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<!\p{L})[وفب]?(?:ال)?اكس(?!\p{L})/gu, 'x'],
  [/(?<!\p{L})[فب]?(?:ال)?واي(?!\p{L})/gu, 'y'],
  // «أربعة عشر باي».
  [/(?<=\d\s+)باي(?!\p{L})/gu, 'π'],
  [/(?<!\p{L})زا[ئي]د(?!\p{L})/gu, '+'],
  [/(?<!\p{L})ناقص(?!\p{L})/gu, '-'],
  [/(?<!\p{L})(?:مضروب(?:ا|ه)?\s+(?:في|ب)|ضرب)(?!\p{L})/gu, '×'],
  [/(?<!\p{L})(?:مقسوم(?:ا|ه)?\s+علي|تقسيم|قسمه)(?!\p{L})/gu, '÷'],
  // «القطعة KL تطابق القطعة ML».
  [/(?<=(?<![A-Za-z])[A-Z]{1,3}\s+)[يت]طابق(?=\s+(?:ال\p{L}+\s+)?[A-Z∠\\])/gu, '≅'],
  // «قيمتها عند 6 تساوي 13»: what stands before the word is no side of an equation.
  [/(?<=[\u0621-\u064A](?<!زاويه)\s+-?\d+(?:\.\d+)?\s+)ب?[يتن]ساوي(?!\p{L})/gu, '، ='],
  [/(?<!\p{L})ب?[يتن]ساوي(?!\p{L})/gu, '='],
  [/(?<=\d\s+)في(?=\s+\d)/gu, '×'],
  [/(?<=\d\s+)علي(?=\s+\d)/gu, '÷'],
  [/(?<!\p{L})(?:اكبر|اكثر)\s+من(?=\s+(?:-?\d|(?:ال)?زاويه\s+(?:\d|[A-Z])|[A-Z∠]))/gu, '>'],
  [/(?<!\p{L})(?:اصغر|اقل)\s+من(?=\s+(?:-?\d|(?:ال)?زاويه\s+(?:\d|[A-Z])|[A-Z∠]))/gu, '<'],
  // «قياسها هو 108» says what «= 108» writes.
  [/(?<!\p{L})(?:هو|هي)(?=\s+-?\d)/gu, '='],
  // A negative number, after a sign or on its own: never a subtraction.
  [/(?<=[=+×÷]\s*)سالب\s+(?=\d)/gu, '-'],
  [/(?<!\p{L})[وب]?سالب\s+(?=\d)/gu, '، -'],
];

/** The teens as they are said in the Gulf, and what a page would write for them. */
const SPOKEN_TEENS: ReadonlyArray<readonly [RegExp, string]> = (
  [
    ['[اأ]?حد[اع]?عش', 'أحد عشر'],
    ['[اأإ]?(?:ث|ط)ن[اع]?(?:ط)?عش', 'اثنا عشر'],
    ['ثل(?:ا?ث)?[طت]عش', 'ثلاثة عشر'],
    ['[اأ]ربع?[طت]عش', 'أربعة عشر'],
    ['خمس[طت]عش', 'خمسة عشر'],
    ['س(?:ت[طت]?|ط)عش', 'ستة عشر'],
    ['سبع?[طت]عش', 'سبعة عشر'],
    ['ثم(?:ا?ن)?[طت]عش', 'ثمانية عشر'],
    ['تسع?[طت]عش', 'تسعة عشر'],
  ] as const
).map(([said, written]) => [
  new RegExp(`(?<!\\p{L})(و?)(?:ال|ب|بال|لل|ل)?${said}ر?(?!\\p{L})`, 'gu'),
  `$1${written}`,
]);

/**
 * A sentence with its spoken mathematics written out: «ستة في ثمانية» is «6 × 8» and «مئة
 * وأربعة وعشرين» is one number. The other words stay, folded. Only for comparing.
 */
export function inNotation(text: string): string {
  const said = joinedNumbers(
    SPOKEN_TEENS.reduce(
      (read, [teen, written]) => read.replace(teen, written),
      withoutMathMarks(bareText(visible(text))),
    ),
  );
  const parts = said.split(/(\s+)/u);
  const written: string[] = [];
  for (let at = 0; at < parts.length; at += 2) {
    let value = saidNumber(parts[at]!);
    let last = at;
    // «اثنا» is a number only with its «عشر».
    if (value === null && at + 2 < parts.length) {
      const teen = saidNumber(parts.slice(at, at + 3).join(''));
      if (teen !== null && teen !== saidNumber(parts[at + 2]!)) [value, last] = [teen, at + 2];
    }
    // A longer run of words that still says one number, up to a mark that ends it.
    while (value !== null && last + 2 < parts.length && !/[^\p{L}\p{M}]$/u.test(parts[last]!)) {
      const longer = saidNumber(parts.slice(at, last + 3).join(''));
      if (longer === null || longer === value) break;
      value = longer;
      last += 2;
    }
    const mark = /[^\p{L}\p{N}\p{M}]*$/u.exec(parts[last]!)![0];
    written.push(value === null ? parts[at]! : `${value}${mark}`, parts[last + 1] ?? '');
    at = last;
  }
  return SPOKEN_SIGNS.reduce(
    (sentence, [words, sign]) => sentence.replace(words, sign),
    folded(written.join('')),
  );
}

// ── A source figure on the board ────────────────────────────────────────────────────

/** A source figure's file on the Stage carries its logical id and the start of its digest. */
const FIGURE_FILE = /\/src_(\d+)_([0-9a-f]{8})\.\w+$/u;

/** One source figure, by its id and its bytes. */
export interface SourceFigure {
  id: string;
  sha256?: string;
}

/** Whether a placed image is this very figure: the same id and, when known, the same bytes. */
export function isFigure(src: string | undefined, { id, sha256 }: SourceFigure): boolean {
  const [, number, digest] = FIGURE_FILE.exec(src ?? '') ?? [];
  return `src-${number}` === id && (sha256 === undefined || sha256.startsWith(digest!));
}
