import { expandExerciseBlock, type PrintedExercise } from './math-attempt-groups';
import { isDeepStrictEqual } from 'node:util';
import type { SceneOutline } from '@/lib/types/generation';
import type { QuizQuestion } from '@/lib/types/stage';
import type {
  KafuoBookStructure,
  KafuoTeacherGuideAnswer,
  KafuoTeacherGuideModelAnswer,
} from '@/lib/types/teaching-package';
import {
  ATTEMPT_OUTLINE_SUFFIX,
  bookLinesByUnit,
  exerciseStatementEntries,
  isAttemptOutline,
  isChoiceInstruction,
  keyedExercisePartsOf,
} from './attempt-quizzes';
import { mapProofScaffold, readProofScaffold } from '@/lib/quiz/proof-scaffold';
import { normalizeQuizPoints } from './learner-first-source';
import { formatGuideAnswer, parseGuideLabel } from './guide-answers';
import { recordConflict } from './math-planner-agreement';
import { isEngineAttempt, type PlanOrigins } from './math-planner-counts';
import { flat, type AssessmentEvidence } from './math-planner-evidence';
import { folded, shortDigest, westernDigits } from './math-planner-items';
import { hasMathCode, hasUndrawnMath, shownQuestion } from './math-planner-stem';
import {
  attemptBookTexts,
  attemptText,
  determinantAttempt,
  inlineAngleExercises,
} from './math-planner-values';

type Outline = Pick<
  SceneOutline,
  'id' | 'type' | 'keyPoints' | 'sourceContentUnitIds' | 'quizConfig'
>;
type Source = Pick<AssessmentEvidence, 'unitTexts' | 'guide'>;
type Entry = { unitId: string; number: number | null; letter?: string; statement: string };

export type BookAttemptItem = {
  id: string;
  attemptId: string;
  solutionId: string;
  unitId: string;
  number: number | null;
  letter: string | null;
  statement: string;
  kind: 'proof' | 'calculation' | 'construction' | 'written' | 'choice';
  inferredNumber?: true;
  status: 'approved' | 'missing' | 'partial' | 'review';
  provenance: 'teacher_guide' | 'teacher' | 'none';
  answer?: KafuoTeacherGuideAnswer;
  modelAnswer?: KafuoTeacherGuideModelAnswer;
};

export type BookAttempt = {
  /** As the learner reads them: the printed words, with their formulas set apart. */
  questions: QuizQuestion[];
  /** The same questions exactly as printed, which is how earlier lessons stored them. */
  printed: QuizQuestion[];
  /** Private, including guide evidence. Never spread into a Scene or narration. */
  items: BookAttemptItem[];
  /** Positions in the assignment, not exercise numbers. */
  unresolved: number[];
  /** Questions with a formula that cannot be drawn whole: they stay as printed, for review. */
  undrawn: number[];
};

/**
 * A group solution cannot be compared wholesale to each exercise. Only
 * check a line whose explicit exercise label identifies one assignment,
 * or a solution to a single assignment. A missing claim proves nothing.
 */
export function bookSolutionConflicts(items: readonly BookAttemptItem[], text: string) {
  const conflicts = new Set<string>();
  if (!text.trim()) return conflicts;
  const header = /^(?:ال)?(?:سؤال|تمرين|مسألة)\s+(?:رقم\s+)?([0-9]{1,3})\s*[:：.)-]\s*/u;
  const inspect = (item: BookAttemptItem, analysis: string) => {
    if (!item.answer || !['approved', 'partial'].includes(item.status)) return;
    if (recordConflict({ analysis }, item.statement, formatGuideAnswer(item.answer)))
      conflicts.add(item.id);
  };
  if (items.length === 1) inspect(items[0]!, text);
  else
    for (const line of westernDigits(text).split('\n')) {
      const clean = line.trim();
      const match = header.exec(clean);
      if (!match) continue;
      const selected = items.filter(
        (item) => item.number === Number(match[1]) && !item.inferredNumber,
      );
      const claim = clean.slice(match[0].length);
      if (selected.length === 1 && !/(?:سؤال|تمرين|مسألة)\s+(?:رقم\s+)?[0-9]/u.test(claim))
        inspect(selected[0]!, claim);
    }
  return conflicts;
}

/** Compare only engine-owned fields. Media is checked separately by callers
 * that have already verified a stage manifest and pass the expected paths.
 * `expected` holds each trusted form of one question, all built from the book. The stored
 * text is never changed to fit one: a moved or missing formula mark fits none of them. */
export function matchesBookQuestion(
  stored: unknown,
  expected: QuizQuestion | readonly QuizQuestion[],
  paths?: readonly string[],
): boolean {
  if ('length' in expected)
    return expected.some((form) => matchesBookQuestion(stored, form, paths));
  if (!stored || typeof stored !== 'object') return false;
  const { attemptFigures = [], ...question } = stored as Record<string, unknown>;
  // Digit presentation, layout controls and JSON serialization may differ.
  // Compare every other field exactly, including signs and option identities.
  if (typeof question.question !== 'string') return false;
  const view = (text: string) =>
    flat(
      text
        .replace(/[\u061c\u200e\u200f\u2066-\u2069]/gu, '')
        .replace(/(?<=[٠-٩۰-۹])٫(?=[٠-٩۰-۹])/gu, '.'),
    );
  const compare = (q: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(q)
        .filter(([, v]) => v !== undefined)
        .map(([key, v]) => [
          key,
          key === 'question' && typeof v === 'string'
            ? view(v)
            : key === 'options' && Array.isArray(v)
              ? v.map((o) => (typeof o?.label === 'string' ? { ...o, label: view(o.label) } : o))
              : v,
        ]),
    );
  return (
    isDeepStrictEqual(compare(question), compare({ ...expected })) &&
    (paths === undefined ||
      isDeepStrictEqual(
        attemptFigures,
        paths.map((src) => ({ src })),
      ))
  );
}

/** The suffix alone cannot distinguish a check or a user-created assessment. */
export function isBookAttempt(
  outline: Pick<Outline, 'id' | 'type' | 'sourceContentUnitIds'>,
  origins: PlanOrigins | undefined,
  book: Pick<KafuoBookStructure, 'units'> | null | undefined,
): boolean {
  if (!origins || !isAttemptOutline(outline) || !isEngineAttempt(outline.id, origins)) return false;
  // An incomplete book map cannot authorize the generic quiz generator.
  // The only other engine attempts belong to identified try-it units.
  const cited = outline.sourceContentUnitIds ?? [];
  return (
    !cited.length ||
    !cited.every((id) =>
      book?.units.some((u) => u.element === 'try_it' && String(u.contentUnitId) === String(id)),
    )
  );
}

/** Read the same numbered statements for assembly, media and final validation. */
export function printedAttempt(cited: readonly string[], evidence: Source, direct = true) {
  const book = attemptBookTexts(evidence.unitTexts);
  const texts = new Map(
    cited.map((id) => {
      const raw = book.get(id) ?? '';
      return [id, attemptText(direct ? inlineAngleExercises(raw) : raw)] as const;
    }),
  );
  const context = {
    unitTexts: texts,
    inlineQuestions: true,
    separateAppliedProblems: true,
    keyedParts: keyedExercisePartsOf(evidence.guide?.keyed ?? []),
  };
  const printed = exerciseStatementEntries(cited, context, undefined);
  return { texts, printed, context };
}

const partKey = (letter: string | null | undefined) =>
  letter ? (parseGuideLabel('1' + letter).letter ?? letter.toUpperCase()) : null;

function kindOf(statement: string): BookAttemptItem['kind'] {
  if (isChoiceInstruction(statement)) return 'choice';
  const text = folded(statement);
  if (
    /برهان|برهن|اثبت|بين ان|اظهر ان|دليل علي|\b(?:prove|proof|show that|demonstrate that)\b/iu.test(
      text,
    )
  )
    return 'proof';
  if (/انشئ|انشيء|ارسم|\b(?:construct|draw)\b/iu.test(text)) return 'construction';
  if (/اوجد|احسب|قيمه|قياس|\b(?:calculate|evaluate|compute)\b/iu.test(text)) return 'calculation';
  return 'written';
}

// Require an explicit choice direction and a complete, ordered set of printed
// markers. A list of proof steps or lettered parts is not a set of alternatives.
function asQuestion(item: BookAttemptItem): QuizQuestion | null {
  const { id, statement } = item;
  if (item.kind !== 'choice')
    return { id, type: 'short_answer', question: statement, hasAnswer: false };
  const markers = [...statement.matchAll(/(?:^|\s)\(?([A-Ha-hأابجد])\s*[.)]\s+(?=\S)/gu)];
  const question = statement.slice(0, markers[0]?.index).trim();
  const options = markers.map((m, i) => ({
    value: partKey(m[1])!,
    label: statement.slice(m.index! + m[0].length, markers[i + 1]?.index).trim(),
  }));
  if (
    !question ||
    options.length < 2 ||
    options.some((o, i) => !o.label || o.value !== 'ABCDEFGH'[i]) ||
    new Set(options.map((o) => flat(o.label))).size !== options.length
  )
    return null;
  const multiple = /اختر (?:جميع الإجابات|كل ما ينطبق)|select all that apply/iu.test(statement);
  return { id, type: multiple ? 'multiple' : 'single', question, options, hasAnswer: false };
}

/** «direction — 7) …»: the number of an exercise, joined to the direction it stands under. */
const JOINED_LABEL = /( — \(?\p{Nd}{1,3}\)?\s+)/u;

const hasBareTex = ({ question, options }: QuizQuestion): boolean =>
  [question, ...(options ?? []).map(({ label }) => label)].some(hasUndrawnMath);

/** One printed piece with its formulas set apart, or null when one cannot be drawn whole. */
function shownPiece(piece: string): string | null {
  if (!hasMathCode(piece)) return piece;
  const [, before, body, after] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(piece)!;
  const shown = shownQuestion(body!);
  return shown === null ? null : before + shown + after;
}

/** The words before an exercise's own number, the number and the task are separate pieces. */
function shownStem(text: string): string | null {
  const [direction, label, ...task] = text.split(JOINED_LABEL);
  if (label === undefined) return shownPiece(text);
  const pieces = [shownPiece(direction!), label, shownPiece(task.join(''))];
  return pieces.includes(null) ? null : pieces.join('');
}

/** The display form of a printed question. What cannot be drawn whole stays as printed. */
export function asShown(printed: QuizQuestion): QuizQuestion {
  const scaffold = readProofScaffold(printed.question);
  const question = scaffold ? mapProofScaffold(scaffold, shownStem) : shownStem(printed.question);
  return {
    ...printed,
    question: question ?? printed.question,
    ...(printed.options && {
      options: printed.options.map((o) => ({ ...o, label: shownPiece(o.label) ?? o.label })),
    }),
  };
}

function answerFor(item: BookAttemptItem, evidence: AssessmentEvidence, onlyNumber: boolean) {
  // A letter-only label is meaningful only for a single numbered exercise.
  const matches = (number: number | null, letter: string | null) =>
    (number === item.number || (number === null && onlyNumber)) &&
    partKey(letter) === partKey(item.letter);
  const keys =
    evidence.guide?.keyed.filter(
      (k) =>
        String(k.contentUnitId) === item.unitId &&
        k.element === 'exercise' &&
        matches(k.number, k.letter) &&
        (parseGuideLabel(k.label).number === null ||
          parseGuideLabel(k.label).number === item.number),
    ) ?? [];
  const records = evidence.guideItems.filter((r) => {
    if (String(r.contentUnitId) !== item.unitId) return false;
    if (keys.some((k) => k.label === r.label)) return true;
    const parsed = parseGuideLabel(r.label);
    if (parsed.number === null)
      return onlyNumber && !!item.letter && partKey(r.label) === partKey(item.letter);
    return matches(parsed.number, parsed.letter);
  });
  if (!records.length && !keys.length) return;
  const record = records[0];
  if (!record || records.length !== 1 || keys.length > 1) {
    item.status = 'review';
    return;
  }
  if (record.status === 'missing' && !keys.length && !record.answer) return;
  item.status = 'review';
  item.provenance = record.status === 'settled' ? 'teacher' : 'teacher_guide';
  if (record.status === 'reference' && record.modelAnswer) {
    item.modelAnswer = record.modelAnswer;
    return;
  }
  const key = keys[0];
  if (
    !key ||
    key.label !== record.label ||
    !record.answer ||
    !isDeepStrictEqual(record.answer, key.answer)
  )
    return;
  if (record.status !== 'approved' && record.status !== 'settled') return;
  item.answer = key.answer;
  if (record.status !== 'approved') return;
  // A checked final value alone never verifies a proof, drawing or explanation.
  if (
    item.kind === 'proof' ||
    item.kind === 'construction' ||
    /تبرر|تبرير|برر|فسر|وضح|علل|اشرح|استدل|اذكر السبب|لماذا|بين كيف|بين خطوات|\b(?:justify|explain|why|give reasons?|show your work)\b/iu.test(
      folded(item.statement),
    )
  ) {
    item.status = 'partial';
  } else if (item.kind === 'written' && key.answer.type === 'number') {
    item.status = 'review';
  } else if (item.kind === 'choice') {
    if (
      key.answer.type === 'choice' &&
      asQuestion(item)?.options?.some((o) => o.value === partKey(String(key.answer.value)))
    )
      item.status = 'approved';
  } else if (key.answer.type !== 'choice') item.status = 'approved';
}

function wholeUnits(texts: ReadonlyMap<string, string>, printed: readonly Entry[]): Entry[] {
  return [...texts].flatMap(([unitId, text]): Entry[] => {
    const body = text.trim().replace(/^(?:تأكّ?د|تدرب|تمارين)\s*\n/u, '');
    const first = determinantAttempt(body);
    if (first) return [{ unitId, number: 1, statement: first }];
    if (!body || printed.some((p) => p.unitId === unitId)) return [];
    return [
      {
        unitId,
        number: null,
        statement: body
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' '),
      },
    ];
  });
}

/** The immutable plan selects the exercise. Only the student book supplies its contents.
 * Re-read complete numbered groups so older plans split by available keys also include
 * the remaining parts. No generated content, inferred options or answers enter a quiz. */
export function bookAttemptQuestions(
  outline: Outline,
  evidence: AssessmentEvidence,
  book?: Pick<KafuoBookStructure, 'units'> | null,
): BookAttempt | null {
  if (!isAttemptOutline(outline)) return null;
  const cited = (outline.sourceContentUnitIds ?? []).map(String);
  if (
    book !== undefined &&
    (!cited.length ||
      !cited.every((id) =>
        book?.units.some((u) => u.element === 'exercise' && String(u.contentUnitId) === id),
      ))
  ) {
    return { questions: [], printed: [], items: [], unresolved: [0], undrawn: [] };
  }
  const { printed, texts, context } = printedAttempt(cited, evidence);
  const whole = wholeUnits(texts, printed);

  const complete = [
    ...exerciseStatementEntries(cited, { ...context, completeExercises: true }, undefined),
    ...whole,
  ];
  // A guide corrected between saves can change keyed-part segmentation.
  // Accept only an exact statement under the original or complete split.
  const unsplit = context.keyedParts.size
    ? exerciseStatementEntries(cited, { ...context, keyedParts: undefined }, undefined)
    : [];
  // A saved whole-unit assignment can omit a direction already used by
  // another unit in this group. Reproduce that exact projection only to
  // identify the unit. Restore the FULL direction from its own book text.
  // Never complete truncated rows, missing formulas or ambiguous matches.
  const shared: Entry[] = [];
  if (whole.length > 1 && !printed.length) {
    for (const { id, lines } of bookLinesByUnit(cited, context)) {
      const unit = whole.find((x) => x.unitId === id && x.number === null);
      const full =
        texts
          .get(id)
          ?.split('\n')
          .map((x) => x.trim())
          .filter(Boolean) ?? [];
      const omitted = full.filter((line) => !lines.includes(line));
      const prior = cited.slice(0, cited.indexOf(id));
      if (
        !unit ||
        !lines.length ||
        !omitted.length ||
        !omitted.every(
          (line) =>
            /[:：]$/u.test(line) &&
            prior.some((key) =>
              texts
                .get(key)
                ?.split('\n')
                .some((x) => x.trim() === line),
            ),
        )
      )
        continue;
      shared.push({ ...unit, statement: lines.join(' ') });
    }
  }
  const selected = [...printed, ...whole, ...shared];
  const result: BookAttempt = { questions: [], printed: [], items: [], unresolved: [], undrawn: [] };
  const groups = new Set<string>();
  const points = outline.keyPoints.map(flat);
  for (const [i, point] of points.entries()) {
    let matches = selected.filter((entry) => flat(entry.statement) === point);
    if (!matches.length) matches = complete.filter((entry) => flat(entry.statement) === point);
    if (!matches.length) matches = unsplit.filter((entry) => flat(entry.statement) === point);
    const one = matches[0];
    if (!point || !one || matches.length !== 1 || points.indexOf(point) !== i) {
      result.unresolved.push(i);
      continue;
    }
    const group = JSON.stringify([one.unitId, one.number]);
    if (groups.has(group)) continue;
    groups.add(group);
    const parts = complete.filter((p) => p.unitId === one.unitId && p.number === one.number);
    if (!parts.length || new Set(parts.map((p) => partKey(p.letter))).size !== parts.length) {
      result.unresolved.push(i);
      continue;
    }
    const onlyNumber =
      new Set(complete.filter((p) => p.unitId === one.unitId).map((p) => p.number)).size === 1;
    const expanded = parts.map((part) => expandExerciseBlock(part, texts));
    if (expanded.includes(null)) {
      result.unresolved.push(i);
      continue;
    }
    for (const entry of expanded.flatMap((p) => p ?? []) as PrintedExercise[]) {
      const { unitId, number, statement } = entry;
      const letter = entry.letter ?? null;
      const id = 'practice-' + shortDigest([outline.id, unitId, number, letter, statement]);
      const item: BookAttemptItem = {
        id,
        attemptId: outline.id,
        solutionId: outline.id.slice(0, -ATTEMPT_OUTLINE_SUFFIX.length),
        unitId,
        number,
        letter,
        statement,
        kind: kindOf(statement),
        status: 'missing',
        provenance: 'none',
      };
      const question = asQuestion(item);
      if (!question || !statement.trim() || statement.trim().endsWith('…')) {
        if (!result.unresolved.includes(i)) result.unresolved.push(i);
        continue;
      }
      const display = asShown(question);
      // Different printed options can collapse to the same visible formula.
      // Send the source to review before binding any letter to an answer.
      if (
        display.options &&
        new Set(display.options.map(({ label }) => flat(label))).size !== display.options.length
      ) {
        if (!result.unresolved.includes(i)) result.unresolved.push(i);
        continue;
      }
      if (entry.inferredNumber) item.inferredNumber = true;
      else answerFor(item, evidence, onlyNumber && expanded.flat().length === 1);
      result.printed.push(question);
      if (hasBareTex(display)) result.undrawn.push(result.questions.length);
      result.questions.push(display);
      result.items.push(item);
    }
  }
  if (!points.length || points.length < (outline.quizConfig?.questionCount ?? 0))
    result.unresolved.push(points.length);
  // Assembly sets these weights on every learner-first quiz. The pristine
  // copy used by resume, regeneration and review must be identical, too.
  for (const questions of [result.questions, result.printed])
    normalizeQuizPoints({ type: 'quiz', content: { questions } });
  return result;
}
