import { teacherIssue } from './teacher-review';
import { createLogger } from '@/lib/logger';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import type { SceneOutline } from '@/lib/types/generation';
import { WHITEBOARD_UNGRADED_CHECK, type SceneGenerationIssue } from '@/lib/types/stage';
import type { GuideAnswerGuard } from '../guide-answer-guard';
import type { Action, ActivityAction, WhiteboardProgram } from '@openmaic/dsl';
import { WhiteboardWriterError, workedExampleGuidance, plannedExampleGuidance, guidedExampleGuidance, whiteboardInstructionFeatures, type ParsedWhiteboardEpisode, type SceneSourceContext } from '@openmaic/generation';
import { academicActivityFindings, activityStructureProblems } from '@/lib/interaction/activity';
import { entryRequest } from '@/lib/interaction/board-task-display';
import { equal, normalizeDigits, normalizeText, readExactNumber } from '@/lib/math-evaluator';
import type { TimingReview } from './timing-repair';
import { isTeachingMaterial } from './teaching-material';
import { TeachingTurnReview, validateTeachingTurns } from './teaching-turns';
import { thinkingDuration } from './thinking-time';
import { boardSpeechCue } from './participation-speech';
import { foldBoundaryText, numbersIn } from '../attempt-boundary';
import { hasTaskMarker } from '../whiteboard-profile-coverage';
import { policyEntries } from '@/lib/speech/scientific/policy';
import {
  bindableGuideItemsForOutline,
  verifyActivityBinding,
  promptCalculationValue,
  type BindableGuideItem,
} from '../activity-key-authority';

const log = createLogger('WhiteboardQuestions');

type Hold = Extract<Action, { type: 'pause' | 'activity' }>;
export type InteractiveEpisode = ParsedWhiteboardEpisode & {
  checks?: Map<string, Hold>;
  initialPause?: Hold;
  questionWarning?: SceneGenerationIssue;
  teacherWarnings?: SceneGenerationIssue[];
  timingReview?: TimingReview[];
};
export interface QuestionScope {
  items: BindableGuideItem[];
  required: boolean;
  requireAnswer?: boolean;
  subject?: string | null;
  /**
   * The task sentences of the book checks this episode cites, from the trusted source
   * only (never from the model's reply). Used to find where the assigned task is asked,
   * so an earlier prediction cannot stand in for the learner's own turn on it. Never part
   * of the instructions the model reads.
   */
  taskLines?: readonly string[];
  /**
   * The other printed lines of the same book tasks (their givens), from the trusted source
   * only. A step that repeats one right after the task still belongs to the task as asked,
   * so a turn the engine has to place comes after it. Never read by the model.
   */
  taskGivens?: readonly string[];
  /** Source-local continuation, never shared across questions or prompt inputs. */
  givensByTask?: ReadonlyMap<string, readonly string[]>;
  /**
   * Every line the trusted source prints with a task, by task sentence: its supplied data.
   * Board ink that only repeats one of them is never read as a disclosed answer. Used for
   * that comparison only, never read by the model.
   */
  printedByTask?: ReadonlyMap<string, readonly string[]>;
  /** Exact multi-line ink, used only to distinguish supplied relations from new ones. */
  printedChecks?: readonly string[];
  /**
   * An explanation that cites no learner task of any kind: the only episode an optional
   * prediction stop may be invited in. False or absent everywhere else, and whenever the
   * cited source cannot be read (uncertain is never eligible).
   */
  optionalStop?: boolean;
}

/** A cited unit of one of these kinds is a learner task: its episode takes no optional stop. */
const TASK_SUBTYPES: ReadonlySet<string> = new Set([
  'CHECK_UNDERSTANDING',
  'GUIDED_PRACTICE',
  'INDEPENDENT_PRACTICE',
  'HIGHER_ORDER_THINKING',
  'CUMULATIVE_REVIEW',
  'TEST_PREP',
  'NEXT_LESSON_PREP',
]);

/** Folded for comparison only: marks, hamza forms and digit style never decide a match. */
const foldTask = (text: string) =>
  foldBoundaryText(text)
    .replace(/[.،,:؛;!؟?«»"'“”()[\]{}\-–—]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

/**
 * The sentences of a book check that set a task: a question, a numbered item or an
 * imperative the mathematics books use. A heading («تحقق من فهمك») or a short fragment
 * is never one, so it cannot be mistaken for the task being asked.
 */
function sourceLines(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!؟?])\s+/u)
    .map((line) =>
      line.replace(/^\s*\(?\s*[\d\u0660-\u0669]+\s*[A-Za-z\u0621-\u064A]?\s*[).\-–]\s*/u, ''),
    );
}
/** Long enough to be found without mistaking it for ordinary speech; never the heading. */
const locatable = (line: string) =>
  line.split(' ').length >= 4 && line.length >= 12 && !/^تحقق من فهمك/u.test(line);

function taskLinesOf(text: string): string[] {
  return sourceLines(text)
    .filter((line) => hasTaskMarker(line))
    .map(foldTask)
    .filter(locatable);
}
/**
 * The lines of a task that are not themselves the task sentence. This list is used only
 * to place a stop the engine already has to add; a short or unrecognised task line that
 * lands here is never read as proof of anything about the learner's turn.
 */
function printedGivens(units: readonly { text: string }[]) {
  const byTask = new Map<string, string[]>();
  for (const unit of units) {
    let current: string[] | undefined;
    for (const raw of sourceLines(unit.text)) {
      const line = foldTask(raw);
      if (hasTaskMarker(raw)) {
        current = locatable(line) ? [] : undefined;
        if (current) byTask.set(line, current);
      } else if (current && line) {
        if (isGiven(line)) current.push(line);
        else current = undefined;
      }
    }
  }
  return byTask;
}
/**
 * What a source prints with its tasks, as printed. A line that itself states a result is
 * left out, so a printed solution is never taken for supplied data.
 */
function printedLines(sources: readonly string[]) {
  const byTask = new Map<string, string[]>();
  for (const text of sources) {
    // A task owns its own sentence and the lines up to the next task: the data of another
    // task of the same unit is never this task's supplied data (it may be this task's
    // answer). What the unit prints before its first task is shared by all of them.
    const shared: string[] = [];
    const own = new Map<string, string[]>();
    let current: string[] | undefined;
    let started = false;
    for (const raw of sourceLines(text)) {
      if (!raw.trim()) continue;
      const line = foldTask(raw);
      if (hasTaskMarker(raw)) {
        started = true;
        current = locatable(line) ? (own.get(line) ?? []) : undefined;
        if (current) own.set(line, current);
      }
      if (discloses(line)) continue;
      if (!started) shared.push(raw);
      else current?.push(raw);
    }
    for (const [task, lines] of own)
      byTask.set(task, [...(byTask.get(task) ?? []), ...shared, ...lines]);
  }
  return byTask;
}
export function nativeQuestionScope(
  outline: SceneOutline,
  guard: GuideAnswerGuard | undefined,
  units: readonly { id: string; text: string; subtype?: string | null }[] | undefined,
  subject?: string | null,
): QuestionScope {
  const cited = new Set(outline.sourceContentUnitIds ?? []);
  const tasks = units?.filter((u) => cited.has(u.id) && u.subtype === 'CHECK_UNDERSTANDING') ?? [];
  const required =
    outline.teachingRole === 'check_understanding' ||
    (outline.teachingRole === 'worked_example' &&
      (tasks.length > 0 || /تحقق|جرّ?ب|try it/i.test(outline.title)));
  const items = bindableGuideItemsForOutline(guard, outline.id).filter((item) =>
    cited.has(item.contentUnitId),
  );
  const keyed = items.some(
    (i) =>
      i.number !== null &&
      i.ownQuestion !== false &&
      i.questionText.trim() &&
      i.answer &&
      i.answer.type !== 'bool',
  );
  const calculation =
    subject?.toUpperCase() === 'MATH' &&
    tasks.some((u) => /أوجد|اوجد|احسب|قياس|قيمة/.test(u.text) && !/برهان|ارسم/.test(u.text));
  const citedUnits = units?.filter((u) => cited.has(u.id)) ?? [];
  // A real-life link that prints a task is a learner task too (the same evidence the
  // coverage rule reads). Any other kind keeps its own meaning: the question of a worked
  // example is the teacher's to solve and is never read as an assignment.
  const linkTasks = citedUnits.filter(
    (u) => u.subtype === 'REAL_WORLD_LINK' && hasTaskMarker(u.text),
  );
  const taskLines = [
    ...new Set([
      ...[...tasks, ...linkTasks].flatMap((u) => taskLinesOf(u.text)),
      // A guide item is the assigned task only in an episode that requires the attempt: a
      // solution after an attempt quiz repeats the item with no turn of its own.
      ...(required
        ? items.flatMap((item) =>
            item.ownQuestion !== false ? taskLinesOf(item.questionText) : [],
          )
        : []),
    ]),
  ];
  const givensByTask = printedGivens([...tasks, ...linkTasks]);
  const taskGivens = [...givensByTask.values()].flat();
  // The same sources the task sentences above are read from, and no other.
  const printedByTask = printedLines([
    ...[...tasks, ...linkTasks].map((u) => u.text),
    ...(required
      ? items.flatMap((item) => (item.ownQuestion !== false ? [item.questionText] : []))
      : []),
  ]);
  // Eligible only on positive evidence: every cited unit is known, and none of them is or
  // prints a learner task. A missing unit, no cited unit at all, or a task printed inside
  // a supporting unit is uncertain, and uncertain is never invited.
  const optionalStop =
    units !== undefined &&
    outline.type === 'whiteboard-episode' &&
    outline.teachingRole === 'explanation' &&
    !required &&
    items.length === 0 &&
    cited.size > 0 &&
    citedUnits.length === cited.size &&
    !citedUnits.some((u) => TASK_SUBTYPES.has(u.subtype ?? '') || hasTaskMarker(u.text));
  return {
    items,
    required,
    subject,
    requireAnswer: required && (keyed || calculation),
    ...(taskLines.length > 0 ? { taskLines } : {}),
    ...(taskGivens.length > 0 ? { taskGivens, givensByTask } : {}),
    ...(printedByTask.size > 0 ? { printedByTask } : {}),
    ...(subject?.toUpperCase() === 'MATH' && tasks.length === 1 && required
      ? { printedChecks: tasks.map((task) => task.text) }
      : {}),
    ...(optionalStop ? { optionalStop } : {}),
  };
}

// A planner may describe a video pause. Keep the academic task, but do
// not hand the Writer a second, incompatible control for the native hold.
// Only an entire procedural sentence can be removed. Never rewrite the task.
export function stripPause(text: string) {
  return text
    .replace(
      /(^|[.!؟?]\s+)(?:أ|ا)?وقفوا (?:المقطع|الفيديو)(?: الحين)?(?: وجربوا| وجرّبوا| وحاولوا)?(?: قبل ما نكشف الحل)?[.!]?(?=\s*$)/u,
      '$1',
    )
    .trimEnd();
}

export function nativeHoldOutline(outline: SceneOutline): SceneOutline {
  return {
    ...outline,
    ...(outline.narrationBeats && {
      narrationBeats: outline.narrationBeats.map(stripPause).filter(Boolean),
    }),
    ...(outline.narrationPoints && {
      narrationPoints: outline.narrationPoints.map(stripPause).filter(Boolean),
    }),
  };
}

// Preflight fresh and resumed plans before any Writer or quiz calls.
export function preflightHolds(outlines: SceneOutline[]) {
  return outlines.map((outline) => {
    if (outline.type !== 'whiteboard-episode') return outline;
    // Remove separable directions, but let the Writer retain the academic task.
    // Any playback command that actually survives in speech gets a teacher flag.
    return nativeHoldOutline(outline);
  });
}

function numericGuide(item: BindableGuideItem) {
  return (
    item.number !== null &&
    item.ownQuestion !== false &&
    !!item.questionText.trim() &&
    item.answer?.type === 'number' &&
    Number.isFinite(item.answer.value)
  );
}

function needsCalculation(scope: QuestionScope) {
  return (
    scope.requireAnswer &&
    scope.subject?.toUpperCase() === 'MATH' &&
    !scope.items.some((item) => numericGuide(item) || item.answer?.type === 'choice')
  );
}

// A profile with thinking stops keeps optional prediction stops apart from required
// learner attempts (owner decision, code review fix CR-02), in the existing `think` form:
// - an explanation that cites no learner task may hold one optional ungraded stop;
// - an episode with a required attempt keeps only that task's own stops;
// - every other episode reads the original sentence, so it is never invited to add one.
// Without such a profile, and for every reconstructed old input, the sentence is the
// original, so every saved reply stays reachable under its own text.
const NO_EXPOSITION_CHECK = 'No check on pure exposition.';
const OPTIONAL_EXPOSITION_STOP =
  'This explanation sets no learner task, so one optional ungraded prediction stop is allowed: {"afterStepId":"...","think":true} at a genuine decision. The question ends its own step, the player waits for the learner, and its answer is said and drawn only in later steps. Never a graded check, an added quiz or guided practice. The episode may have none.';
const TIMED_EXPOSITION_STOP =
  'In this explanation, allow one optional ungraded thinking stop at a real decision. Never pause for rhetorical questions. Use {"afterStepId":"...","think":"prediction"}. Choose recall, prediction or relationship (5s), simpleCalculation (10s) or deeperReasoning (15s). End the step with the question. Only say or draw the answer in later steps. No extra quiz or guided practice.';
const REQUIRED_TASK_STOPS_ONLY =
  "No check on pure exposition. This episode sets an assigned learner task: use only the stops that task requires and add no prediction stop before or beside it. Show the complete task with its givens and its figure before the task's own stop, and keep every hint, method and solution after it.";

function timedExplanation(scope: QuestionScope, profile?: string) {
  return (
    whiteboardInstructionFeatures(profile)?.timedThinkingStops === true &&
    scope.subject?.toUpperCase() === 'MATH' &&
    scope.optionalStop === true &&
    !scope.required &&
    !scope.requireAnswer &&
    !scope.items.length &&
    !scope.taskLines?.length
  );
}

export function questionInstructions(
  scope: QuestionScope,
  legacy = false,
  /** The attempt's whiteboard instruction profile, already checked for its lesson. */
  profile?: string,
) {
  const stops = !legacy && whiteboardInstructionFeatures(profile)?.thinkingStops === true;
  // A required attempt takes precedence over everything else about the episode.
  const exposition = !stops
    ? NO_EXPOSITION_CHECK
    : scope.required || scope.requireAnswer
      ? REQUIRED_TASK_STOPS_ONLY
      : scope.optionalStop === true
        ? timedExplanation(scope, profile)
          ? TIMED_EXPOSITION_STOP
          : OPTIONAL_EXPOSITION_STOP
        : NO_EXPOSITION_CHECK;
  const guideNumber =
    !legacy && scope.requireAnswer && scope.items.length === 1 && numericGuide(scope.items[0]!);
  const calculation = !legacy && needsCalculation(scope);
  return [
    'For a question opening, give the learner a real hold before saying or drawing the solution. Separate rhetorical questions from independent attempts. For a review of a previous quiz, match each task and its givens exactly. Label any additional example separately.',
    'At a real decision before a solution, consider a prediction within the permitted checks below. Identify why a plausible mistake fails. A repeated worked task is recall. For transfer use a different approved task with new givens, only if supplied. Keep the full reasoning and any required proof.',
    'Native interaction contract: add a top-level checks array beside program. Never put grading metadata in program. End the question in its own step, then put ALL solution ink and speech in subsequent steps. The player stops automatically. Never say to pause the video or reveal the answer before the stop.',
    guideNumber
      ? 'Ask the complete textbook task with its number. Use {"afterStepId":"number-step-id","seconds":45,"item":0} for the timed check (15–300 whole seconds). The player repeats the exact guide question. The engine verifies the number and unit. If asked why, keep the written justification for self-check after entering the number.'
      : calculation
        ? 'Ask the original task directly. For the numeric check use {"afterStepId":"number-step-id","seconds":45,"equationId":"solution-equation-id"}. Choose 15–300 whole seconds. Reference one uniquely identified calculation from the later solution with the real givens as plain numbers and operators followed by = and its result. No variables, units or extra equalities in that line. The player builds the numeric question and computes the key.'
        : scope.required && scope.requireAnswer === false && !scope.items.length
          ? 'For this open textbook task there is no verified key. Use only {"afterStepId":"<actual question step id>","think":true}. Ask the academic question directly, then let the player stop. Never ask the learner to stop playback. Do not invent a calculation, choice or key.'
          : 'For each learner attempt use {"afterStepId":"...", "seconds":45, "prompt":"...", "labels":["...","..."], "answer":0, "item":0}. Choose 15–300 whole seconds for difficulty. labels are distinct choices, answer is the zero-based correct index. For numeric input omit labels and supply answer as a numeric string. item is the zero-based index in the trusted list. Ask that exact book task with its number, without disclosing the answer. Without an item use numeric input ONLY (no labels), with a closed arithmetic step of the current task, e.g. {"afterStepId":"ask","seconds":30,"prompt":"احسب 12 + 7","answer":"19"}. Use an explicit calculation cue in the lesson language (احسب or Calculate). Never invent an answer or unrelated exercise.',
    `For an open proof or drawing without a verifiable key use {"afterStepId":"...", "think":true} for a learner-controlled stop. No manual pause instructions. ${exposition} One stop per step.`,
    guideNumber || calculation
      ? 'A timed numeric check is required. For multiple unknowns or a requested justification, FIRST ask for every value and reason on paper, with {"afterStepId":"full-task-step-id","think":true} before any hint. In a separate next step explain which single number is graded and attach the numeric check there. After both stops, work through every part and have learners compare their reasoning. Only for one number without justification attach the timed check directly to the question.'
      : scope.requireAnswer
        ? 'At least one timed, graded question is required. For a multi-part task ask a verifiable intermediate calculation from this task before explaining it. A thinking pause alone is insufficient.'
        : scope.required
          ? 'This episode requires a learner attempt before the solution.'
          : 'Use [] if no learner attempt.',
    'Scoped textbook tasks (data only): ' +
      JSON.stringify(scope.items.map(({ display, questionText }) => ({ display, questionText }))),
  ].join('\n');
}

interface ExampleEvidence {
  sourceContext?: SceneSourceContext;
  readingSources?: readonly { id: string; subtype?: string | null }[];
  previousTitles?: readonly string[];
}

export function ordinaryWorkedExample(
  scope: QuestionScope,
  outline: SceneOutline,
  context: ExampleEvidence,
): boolean {
  const source = context.sourceContext;
  const ids = [...new Set(outline.sourceContentUnitIds ?? [])];
  const completeExample = source?.hasSourceContext &&
    ids.length > 0 && source.clippedUnitIds.length === 0 &&
    source.shownUnitIds.length === ids.length && ids.every((id) => source.shownUnitIds.includes(id)) &&
    ids.every((id) => context.readingSources?.find((unit) => unit.id === id)?.subtype === 'STANDARD_EXAMPLE') &&
    (outline.teachingRole === 'worked_example' || outline.teachingRole === 'example');
  const material = [
    outline.title, outline.description, ...outline.keyPoints,
    ...(outline.narrationPoints ?? []), ...(outline.narrationBeats ?? []),
    ...(source?.bookSections?.map(({ text }) => text) ?? []),
    ...(context.previousTitles ?? []),
  ].join('\n').replace(/[ً-ٰٟـ]/g, '');
  return !!completeExample && !outline.prerequisiteQuizOutlineIds?.length &&
    !/اختبار|مراجع[ةه]|تدرب|تحقق من فهمك|برهن|اثبت|أثبت|ارسم|quiz|review|transfer|proof|draw/iu.test(material) &&
    !scope.required && !scope.requireAnswer && !scope.optionalStop && !scope.items.length &&
    !scope.taskLines?.length;
}

// The textbook may ask the teacher to draw or prove something in a worked solution.
// Decide from this episode's own role and complete citations, not words in earlier titles.
export function eligibleTeachingTurns(
  scope: QuestionScope,
  outline: SceneOutline,
  context: ExampleEvidence,
  profile: string,
): boolean {
  if (!whiteboardInstructionFeatures(profile)?.mandatoryThinkingTurns)
    return ordinaryWorkedExample(scope, outline, context);
  if (
    scope.subject?.toUpperCase() !== 'MATH' || scope.required || scope.requireAnswer ||
    scope.items.length || scope.taskLines?.length || outline.prerequisiteQuizOutlineIds?.length
  ) return false;
  const source = context.sourceContext;
  const ids = [...new Set(outline.sourceContentUnitIds ?? [])];
  if (!source?.hasSourceContext || !ids.length || source.clippedUnitIds.length ||
      ids.length !== source.shownUnitIds.length || !ids.every(id => source.shownUnitIds.includes(id)))
    return false;
  if (whiteboardInstructionFeatures(profile)?.scopedMathTeaching)
    return isTeachingMaterial(outline, source, context.readingSources);
  // nativeQuestionScope sets optionalStop only for verified, task-free explanations.
  if (outline.teachingRole === 'explanation') return scope.optionalStop === true;
  if (scope.optionalStop || (outline.teachingRole !== 'worked_example' && outline.teachingRole !== 'example'))
    return false;
  const kinds = ids.map(id => context.readingSources?.find(unit => unit.id === id)?.subtype);
  return kinds.includes('STANDARD_EXAMPLE') &&
    kinds.every(kind => kind === 'STANDARD_EXAMPLE' || kind === 'STUDY_GUIDANCE');
}

/** A new-profile Writer projection only; the normal/recovery instruction builder is untouched. */
export function compactEpisodeQuestionInstructions(
  scope: QuestionScope,
  profile: string,
  outline: SceneOutline,
  context: ExampleEvidence,
  workedTurns = false,
) {
  const features = whiteboardInstructionFeatures(profile);
  const scoped = features?.scopedMathTeaching;
  const planned = features?.plannedMathTeaching && outline.pacing?.thinkingPauses;
  const hasTurn = planned && (planned.length || outline.pacing?.examples.some(
    (item) => item.thinkingPauses?.length,
  ));
  const ordinaryExample = !scoped && ordinaryWorkedExample(scope, outline, context);
  const required = scope.required || scope.requireAnswer;
  const optionalThinkingOnly = !required && scope.optionalStop === true && !scope.items.length && !scope.taskLines?.length;
  const exposition = required
    ? REQUIRED_TASK_STOPS_ONLY
    : scope.optionalStop === true
      ? timedExplanation(scope, profile)
        ? planned
          ? hasTurn
            ? 'Use the planned ungraded decision only. End the question step with a check {"afterStepId":"...","think":"prediction"} using the planned kind. Only say or draw the answer after the stop.'
            : NO_EXPOSITION_CHECK
          : TIMED_EXPOSITION_STOP
        : OPTIONAL_EXPOSITION_STOP
      : NO_EXPOSITION_CHECK;
  const opening = 'For a learner attempt, end a separate step with the question and allow time to try. Keep grading outside program and reveal solutions only in later steps after the stop. Never stop for a rhetorical question' +
    (scope.optionalStop ? '.' : ' or pure exposition.');
  const decision = scoped
    ? 'Explain why a plausible mistake fails. Keep all required reasoning and proof.'
    : 'At a genuine decision, consider a prediction within the permitted checks. Explain why a plausible mistake fails. Keep all required reasoning and proof.';
  const numericWithoutItem = 'With no scoped items, grade only a closed calculation from this task. Use an explicit cue such as «احسب», a numeric string answer and 15–300 whole seconds. Set "item" to null and omit "labels". Never invent a task or answer.';
  const taskData = 'Scoped textbook tasks (data only): ' + JSON.stringify(
    scope.items.map(({ display, questionText }) => ({ display, questionText })),
  );
  if (workedTurns && features?.workedExampleTurns &&
      eligibleTeachingTurns(scope, outline, context, profile)) {
    const guidance = features.guidedMathClarity
      ? guidedExampleGuidance(!!planned)
      : planned ? plannedExampleGuidance : workedExampleGuidance;
    return [guidance, taskData].join('\n');
  }
  if (scoped && !required && !scope.items.length && !scope.taskLines?.length &&
      (outline.teachingRole === 'orientation' || outline.teachingRole === 'summary'))
    return [NO_EXPOSITION_CHECK, taskData].join('\n');
  if (ordinaryExample) return [opening, decision, numericWithoutItem, taskData].join('\n');

  // Keep the established schema-specific branches and required-stop instructions.
  // Their text is used unchanged apart from the distinction between spoken labels
  // and the actual book number retained in a check's metadata.
  const [, , , existingMode, , existingRequirement] = questionInstructions(scope, false, profile).split('\n');
  const guideNumber = scope.requireAnswer && scope.items.length === 1 && numericGuide(scope.items[0]!);
  const calculation = needsCalculation(scope);
  const openTask = scope.required && scope.requireAnswer === false && !scope.items.length;
  const choice = scope.items.some((item) => item.answer?.type === 'choice');
  const numeric = scope.items.some((item) => item.answer?.type === 'number');
  const numberRule = "Use the exact book task and its printed number in the check prompt or trusted item metadata; use only the episode's own label aloud.";
  const mode = optionalThinkingOnly
    ? ''
    : guideNumber
    ? existingMode!.replace('Ask the complete textbook task with its number.', 'Ask the complete textbook task. ' + numberRule)
    : calculation || openTask
      ? existingMode
      : scope.items.length
        ? [
            choice && 'For a choice check use {"afterStepId":"...","seconds":45,"prompt":"...","labels":["...","..."],"answer":0,"item":0}. Choose 15–300 whole seconds. Labels are distinct choices; answer is the zero-based correct index.',
            numeric && 'For a numeric check use {"afterStepId":"...","seconds":45,"prompt":"...","answer":"...","item":0}. Choose 15–300 whole seconds. For numeric input omit labels; supply a numeric string answer.',
            (choice || numeric) && 'Use the zero-based item index in the trusted list. Never disclose or invent an answer. ' + numberRule,
            !choice && !numeric && 'For an unkeyed open textbook task, use an ungraded learner-controlled stop. Ask the exact task without inventing a choice, calculation or key.',
            scope.requireAnswer && 'For a required verifiable calculation without a trusted item, use a closed arithmetic step of this task, an explicit calculation cue, a numeric string answer and item:null; omit labels.',
          ].filter(Boolean).join('\n')
        : numericWithoutItem;
  return [
    opening,
    'For a review of a previous quiz, match each task and its givens exactly. Label any additional example separately.',
    decision,
    'A repeated worked task is recall. For transfer use a different approved task with new givens, only if supplied.',
    mode,
    (optionalThinkingOnly ? '' : 'For an open proof or drawing without a verifiable key use {"afterStepId":"...","think":true} for a learner-controlled stop. ') +
      'No manual pause instructions. ' + exposition + ' One stop per step.',
    (required && existingRequirement !== 'Use [] if no learner attempt.') ? existingRequirement : '',
    taskData,
  ].filter(Boolean).join('\n');
}

// Extract the private sidecar before the strict board parser. Never ship keys in program.
export function splitQuestions(raw: string) {
  let data;
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    return { body: raw, checks: undefined };
  }
  if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'checks'))
    return { body: raw, checks: undefined };
  const { checks, ...body } = data;
  return { body: JSON.stringify(body), checks };
}

// Only these bounded, server-authored findings can become a teacher warning.
// A disclosed answer needs a hold before the affected step. Never turn a
// validator exception into a successful check.
class CheckReview extends Error {
  constructor(
    message: string,
    readonly beforeStep?: number,
  ) {
    super(message);
  }
}
function review(reason: string): never {
  throw new CheckReview(reason);
}

// A reference is private writer metadata. The client receives the same
// activity as before, subject to the same exact binding and leak checks.
function fromSolution(
  program: WhiteboardProgram,
  row: Record<string, unknown>,
  scope: QuestionScope,
) {
  if (
    !needsCalculation(scope) ||
    typeof row.equationId !== 'string' ||
    !row.equationId.trim() ||
    Object.keys(row).some((k) => !['afterStepId', 'seconds', 'equationId'].includes(k))
  )
    review('راجع مرجع العملية الحسابية ونوع السؤال.');
  const ask = program.steps.findIndex((step) => step.id === row.afterStepId);
  if (ask < 0) review('حدّد خطوة السؤال.');
  const lines = program.steps.flatMap((step, i) =>
    step.ops.flatMap((op) =>
      op.op === 'equation' && op.id === row.equationId ? [{ i, latex: op.latex }] : [],
    ),
  );
  const line = lines[0];
  if (!line) review('معادلة الحل المشار إليها غير موجودة.');
  if (line.i <= ask)
    throw new CheckReview(
      `انقل معادلة الحل من الخطوة ${line.i + 1} إلى خطوة لاحقة للسؤال.`,
      line.i,
    );
  if (lines.length !== 1) review('مرجع معادلة الحل مكرّر.');
  const parts = line.latex
    .replace(/\\times\b/g, '×')
    .replace(/\\div\b/g, '÷')
    .replace(/[−]/g, '-')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace(/٫/g, '.')
    .split('=')
    .map((s) => s.trim());
  const [expression, result] = parts;
  if (
    parts.length > 2 ||
    !expression ||
    expression.length > 120 ||
    !/^[0-9.+*/×÷()\s-]+$/u.test(expression) ||
    !/[0-9)]\s*[+*/×÷-]/u.test(expression) ||
    (result !== undefined && !/^-?\d+(?:\.\d+)?$/u.test(result))
  )
    review(`راجع المعادلة في الخطوة ${line.i + 1} واكتب عملية عددية واحدة دون متغيرات أو وحدات.`);
  const prompt = (program.lang.startsWith('ar') ? 'احسب ' : 'Calculate ') + expression;
  const value = promptCalculationValue(prompt);
  // Preserve the actual equation for the teacher. Never replace a printed
  // result with the computed value to manufacture a passing key.
  return {
    solutionStep: line.i + 1,
    check: {
      afterStepId: row.afterStepId,
      seconds: row.seconds,
      prompt,
      answer: result ?? value?.toString(),
    },
  };
}

function thinkingPause(id: string): Hold {
  return { type: 'pause', id, purpose: 'thinking', resume: 'learner' };
}

function visibleAt(step: WhiteboardProgram['steps'][number]) {
  return [
    step.say ?? '',
    ...step.ops.flatMap((op) => {
      switch (op.op) {
        case 'write':
          return [op.text];
        case 'equation':
          return [op.latex];
        case 'connector':
          return [op.label ?? ''];
        case 'image':
          return [op.alt ?? ''];
        case 'table':
          return op.rows.map((row) => row.join(' '));
        case 'transform':
          return [op.text ?? '', op.latex ?? ''];
        default:
          return [];
      }
    }),
  ];
}

function readCheck(
  program: WhiteboardProgram,
  scope: QuestionScope,
  index: number,
  id: string,
  entry: Record<string, unknown>,
  followsThink: boolean,
  neutralEntry = false,
): Hold {
  if (entry.reviewSection === 'before')
    throw new CheckReview('افصل السؤال عن الحل وراجع موضع الوقفة.', index);
  if (entry.reviewSection === true) review('راجع سؤال التمرين وحدود الوقفة ومفتاح الحل.');
  let row = entry;
  let solutionStep: number | undefined;
  if (Object.hasOwn(entry, 'equationId')) {
    const solution = fromSolution(program, entry, scope);
    row = solution.check;
    solutionStep = solution.solutionStep;
  } else if (
    typeof entry.item === 'number' &&
    Number.isInteger(entry.item) &&
    Object.keys(entry).every((k) => ['afterStepId', 'seconds', 'item'].includes(k))
  ) {
    const source = scope.items[entry.item];
    if (!source || !numericGuide(source) || source.answer?.type !== 'number')
      review('راجع ربط السؤال بالإجابة العددية في دليل المعلم.');
    row = {
      ...entry,
      prompt: source.display + ': ' + source.questionText.trim(),
      answer: String(source.answer.value),
    };
  }
  const { seconds, prompt, labels, answer, item, think } = row;
  if (think === true) {
    if (Object.keys(row).length !== 2) review('راجع بيانات وقفة التفكير.');
    return thinkingPause(id);
  }
  if (
    item !== undefined &&
    (typeof item !== 'number' || !Number.isInteger(item) || !scope.items[item])
  )
    review('مرجع السؤال غير موجود في دليل المعلم.');
  const source = item === undefined ? undefined : scope.items[item];
  const unverified = solutionStep
    ? `تعذّر التحقق من الإجابة. راجع المعادلة في الخطوة ${solutionStep}.`
    : 'تعذّر التحقق من الإجابة. راجع الحل ومفتاح التصحيح.';
  if (solutionStep && answer === undefined) review(unverified);
  // Establish the answer and check for disclosure even if the timer is invalid.
  const duration = typeof seconds === 'number' ? seconds : 0;
  const action: ActivityAction = {
    id,
    type: 'activity',
    pattern: 'independent_application',
    evaluation: 'deterministic',
    prompt: typeof prompt === 'string' ? prompt : '',
    inputType: 'numeric',
    timer: {
      durationMs: duration * 1000,
      extensionMs: Math.ceil(duration / 2) * 1000,
      maxExtensions: 1,
    },
    authority: source
      ? {
          source: 'guide_item',
          unitId: source.contentUnitId,
          number: source.number!,
          ...(source.letter ? { letter: source.letter } : {}),
        }
      : { source: 'calculation' },
  };
  if (labels !== undefined) {
    if (
      !Array.isArray(labels) ||
      labels.length > 6 ||
      typeof answer !== 'number' ||
      !Number.isInteger(answer) ||
      answer < 0 ||
      answer >= labels.length ||
      labels.some((x) => typeof x !== 'string') ||
      new Set(labels.map((x) => x.trim())).size !== labels.length
    )
      review('راجع الاختيارات وترتيب الإجابة الصحيحة.');
    action.inputType = 'choice';
    action.options = labels.map((label, i) => ({ label, value: String.fromCharCode(65 + i) }));
    action.key = { kind: 'choice', values: [action.options[answer]!.value] };
  } else {
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 100)
      review('راجع صيغة الإجابة العددية.');
    action.key = {
      kind: 'numeric',
      value: answer,
      ...(source?.answer?.unit ? { unit: source.answer.unit } : {}),
    };
  }
  // Compare whole numbers following an explicit answer marker. A final
  // period is punctuation, while trailing fractional zeros preserve value.
  const numeric = action.key.kind === 'numeric' ? readExactNumber(action.key.value) : null;
  const discloses = (text: string) => {
    if (numeric && action.key?.kind === 'numeric') {
      // An operand after '=' is not a stated result. Mask it for both
      // matchers, retaining any subsequent result in the same sentence.
      text = normalizeText(text)
        .replace(/\^\s*(?:\\circ\b|\{\s*\\circ\s*\})|°/gu, '')
        .replace(/\d+(?:\.\d+)?(?=\s*(?:[+*/×÷^-]|\\(?:times|div|cdot)\b)\s*\S)/gu, '#')
        .replace(/#\s*(?:[+*/×÷^-]|\\(?:times|div|cdot)\b)\s*[+-]?\d+(?:\.\d+)?/gu, '#');
      const answers = text.matchAll(
        /(?:=|الجواب|الاجابه|الاجابة|\banswer)\s*[:：]?\s*([+-]?\d+(?:\.\d+)?)/gu,
      );
      for (const match of answers) {
        const value = readExactNumber(match[1]!);
        if (value && equal(value.value, numeric.value)) return true;
      }
      if (!text.match(/-?\d+(?:\.\d+)?/gu)?.includes(normalizeDigits(action.key.value)))
        return false;
    }
    return academicActivityFindings({ ...action, prompt: text }, {}).some(
      (f) => f.code === 'ACTIVITY_ANSWER_LEAK',
    );
  };
  // Inspect the full-task stop first. A longer given such as 1100 must
  // not count as a disclosure of 110 in the earlier problem statement.
  if (followsThink && action.key.kind === 'numeric') {
    if (visibleAt(program.steps[index - 1]!).some(discloses))
      throw new CheckReview('انقل الإجابة الظاهرة أو المنطوقة إلى ما بعد وقفة السؤال.', index - 1);
  }
  if (visibleAt(program.steps[index]!).some(discloses))
    throw new CheckReview('انقل الإجابة الظاهرة أو المنطوقة إلى ما بعد وقفة السؤال.', index);
  if (!Number.isInteger(duration) || duration < 15 || duration > 300)
    review('اضبط مدة السؤال بين 15 و300 ثانية.');
  if (source && source.number === null) review('راجع رقم السؤال في دليل المعلم.');
  if (
    Object.keys(row).some(
      (k) => !['afterStepId', 'seconds', 'prompt', 'labels', 'answer', 'item'].includes(k),
    ) ||
    typeof prompt !== 'string' ||
    activityStructureProblems({ ...action }).length
  )
    review('راجع نص السؤال وبيانات الإجابة.');
  const verified = verifyActivityBinding(action, scope.items, { requireBinding: true });
  const findings = academicActivityFindings(action, {
    subject: scope.subject,
    mathSkill: 'v6',
    keyAuthority: verified?.authority,
  });
  if (findings.some((f) => f.code === 'ACTIVITY_ANSWER_LEAK')) review('احذف الإجابة من نص السؤال.');
  if (!verified || (source && verified.authority !== 'teacher_guide') || findings.length)
    review(unverified);
  action.authority = verified.binding;
  // The bound prompt stays as it was verified. Only the box says what to enter.
  if (neutralEntry && followsThink && action.inputType === 'numeric')
    action.entryPrompt = entryRequest(program.steps[index]!.say ?? '', program.lang.startsWith('ar'));
  return action;
}

type BoardStep = WhiteboardProgram['steps'][number];

const invitation =
  /^(?:و|ف)?(?:(?:ماذا|ايش|وش|ما)\s+)?(?:تتوقع(?:ون|ين)?|توقع(?:وا|ي)?|ماذا لو)\s+(.+)$/u;
/** A plain prediction is a short question. Beyond this many words it may hold a second request. */
const PLAIN_PREDICTION_WORDS = 4;
/**
 * The whole sentence is one invitation to predict and nothing else. The opening words
 * prove only themselves, so every sign of a second part fails this test: a mark inside
 * the sentence, no closing question mark, «ثم», a word joined by «و» or «ف», any word
 * that could open a task, or a sentence too long to be read with confidence.
 */
function invitesOnly(text: string) {
  if (!/^[^.،,:؛;!؟?\n«»"“”()\-–—]+[؟?]$/u.test(text.trim())) return false;
  const rest = invitation.exec(foldTask(text))?.[1]?.split(' ');
  return (
    !!rest &&
    rest.length <= PLAIN_PREDICTION_WORDS &&
    // «ماذا لو حسبتم…», «ماذا لو تحلون…»: a verb addressed to the learners asks them to
    // do something, which is more than a prediction.
    !/^(?:\S+ت[من]|ت\S+(?:ون|ين))$/u.test(rest[0] ?? '') &&
    !hasTaskMarker(text.replace(/[؟?]/gu, '')) &&
    !rest.some(
      (word, k) =>
        word === 'ثم' || /^[وف]\S{2,}$/u.test(word) || hasTaskMarker(rest.slice(k).join(' ')),
    )
  );
}

// A returned stop is an extra only on positive evidence that its step is nothing but a
// plain prediction. A question mark, the absence of a recognised verb or the order of
// returned rows cannot establish that, and neither can the opening words of a longer
// step: an extra ungraded pause is harmless, a lost learner attempt is not.
function plainPrediction(step: BoardStep, answer?: BoardStep) {
  if (step.sentences.length !== 1 || step.ops.length) return false;
  const text = step.sentences[0]!.text;
  // A generic comparison and its immediate conceptual answer, with no measurements
  // or named objects. An open question beside actual data is not enough.
  if (
    /^و?اي (?:ضلع|زاويه) (?:اطول|اقصر|اكبر|اصغر)$/u.test(foldTask(text)) &&
    answer?.sentences.length === 1 &&
    !answer.ops.length &&
    /^(?:(?:الضلع|الزاويه) )?المقابل(?:ه)? لل?(?:زاويه|ضلع) (?:الاطول|الاقصر|الاكبر|الاصغر)$/u.test(
      foldTask(answer.sentences[0]!.text),
    )
  )
    return true;
  return invitesOnly(text);
}

interface LocatedTask {
  start: number;
  end: number;
  statedTo: number;
  asked: boolean;
  mixed: boolean;
  answered: boolean;
  givens: readonly string[];
  /** The lines the source prints with this task: ink that repeats one is supplied data. */
  print: readonly string[];
  /** Where the task sentence stands among the sentences of its first step. */
  at: number;
  /** What is said in that step before the task sentence, other task sentences left out. */
  lead: readonly string[];
}

// Never extend a release through a hint, a result or just any other printed sentence.
const resultCue =
  /(?:^|\s)(?:اذن|بالتعويض|نحصل علي|نبدا ب|تبدا من|نبدا من|نعوض|نطرح|نقسم|نجمع|نضرب|تلميح)(?:\s|$)/u;
// A heading or a mention of a solution is not a solution. This is the conservative
// reading: it protects the turn of a task that is already known to be assigned, and it
// never decides on its own that a quoted task was assigned (see `statesValue`).
const answerCue =
  /^(?:و|ف)?(?:الترتيب|الحل|الجواب|الاجابه|الناتج|النتيجه)\s+(?!(?:في|عن|من|سابقا|لاحقا|اليوم|مؤجل|المطلوب)(?:\s|$))\S/u;
const discloses = (line: string) => answerCue.test(line) || resultCue.test(line);

// Affirmative evidence that a task was answered, for an episode that is not an assigned
// task by its role: a sentence that opens with an answer word and states a value at once
// (a number, a letter, or the name a letter is read by), directly or after «هو», «هي» or
// the reading of «=». Anything else only talks about the solution (postponed, recalled,
// kept for later, found elsewhere), in whatever words, and is never evidence. Every such
// sentence also matches `answerCue`, so this reading is narrower than the one it replaces
// and can add no stop and no review mark.
const answerValue =
  /^(?:و|ف)?(?:الترتيب|الحل|الجواب|الاجابه|الناتج|النتيجه)\s+(?:(?:هو|هي|يساوي|تساوي)\s+)?(\S+)/u;
let letterNames: ReadonlySet<string> | undefined;
/** The names the approved reading tables give to letters. A two-letter name is also a common word. */
function readsAsLetter(word: string) {
  letterNames ??= new Set(
    policyEntries()
      .filter((entry) => entry.table === 'letters' || entry.table === 'arabic-letters')
      .map((entry) => foldTask(entry.natural))
      .filter((name) => name.length >= 3),
  );
  return letterNames.has(word);
}
const isValue = (word: string) =>
  /^[+-]?\d/u.test(word) ||
  // «و» joins two words and is never a variable.
  (/^\p{L}$/u.test(word) && word !== 'و') ||
  numbersIn(word).size > 0 ||
  readsAsLetter(word);
function statesValue(line: string) {
  const word = answerValue.exec(line)?.[1];
  return !!word && isValue(word);
}
// The stricter reading, for the one place where a stated value creates a turn that the
// reply did not have (an answer said between two requests): the whole sentence is the
// answer, nothing but values and the words that join them. «الحل ست خطوات» and «الناتج
// سبعة في المثال السابق» open like an answer and are not one; they create nothing.
const answerWhole = /^(?:و|ف)?(?:الترتيب|الحل|الجواب|الاجابه|الناتج|النتيجه)\s+(.+)$/u;
const joinsValues = /^(?:ثم|و|هو|هي|يساوي|تساوي)$/u;
function statesOnlyValues(line: string) {
  const words = answerWhole.exec(line)?.[1]?.split(' ') ?? [];
  return (
    statesValue(line) &&
    words.every(
      (word) => joinsValues.test(word) || isValue(word) || isValue(word.replace(/^و/u, '')),
    )
  );
}

const isGiven = (line: string) =>
  /^(?:في (?:المثلث|الشكل|الرسم|الدائره)|(?:اذا كان|المعطي|المعطيات|اطوال|قياسات|طول|قياس|لدينا|معطي ان)\s)/u.test(
    line,
  ) && !discloses(line);
const figureCue =
  /^(?:انظر(?:وا|ي)? الي |تامل(?:وا|ي)? |هذا هو |امامكم )?(?:الشكل|الرسم|الصوره)(?:\s|$)/u;
const writtenText = (step: BoardStep) =>
  step.ops.flatMap((op) =>
    op.op === 'write' || (op.op === 'transform' && op.text !== undefined) ? [op.text ?? ''] : [],
  );

// Layout wraps text at a space. Never remove a boundary between tokens.
const printedSpacing = (text: string) => text.trim().replace(/\s+/gu, ' ');

const relation = /=|<|>|\\(?:lt|gt|le|ge)\b/u;

interface MathToken {
  text: string;
  /** Nothing stands between this token and the one before it. */
  glued: boolean;
}
/**
 * A formula as the tokens it is made of, so the same formula reads the same whether the
 * book prints it or the board draws it: LaTeX spelling of a relation or an operator,
 * braces, spacing, digit style and Arabic marks never decide. Letters stay as written
 * (the board uses the book's own letters), and so does their case.
 */
function mathTokens(text: string): MathToken[] {
  const plain = normalizeDigits(text)
    .replace(/[\u064B-\u0652\u0670\u0640]/gu, '')
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, '$1/$2')
    .replace(/\\(?:text|mathrm)\s*\{([^{}]*)\}/gu, ' $1 ')
    .replace(/\\(?:leq|le)\b|<=/gu, '≤')
    .replace(/\\(?:geq|ge)\b|>=/gu, '≥')
    .replace(/\\(?:neq|ne)\b/gu, '≠')
    .replace(/\\lt\b/gu, '<')
    .replace(/\\gt\b/gu, '>')
    .replace(/\\times\b/gu, '×')
    .replace(/\\div\b/gu, '÷')
    .replace(/\\cdot\b/gu, '·')
    .replace(/\$|\\[,;:! ]|\\(?:left|right|quad|qquad)\b/gu, ' ')
    .replace(/[{}^]/gu, '');
  const tokens: MathToken[] = [];
  let apart = false;
  for (const match of plain.matchAll(/(\s*)(\d+(?:\.\d+)?|\p{L}+|\S)/gu)) {
    // Sentence marks and brackets only separate: they are never part of the formula.
    if (/^[.،,:؛;!؟?«»"'“”()[\]]$/u.test(match[2]!)) apart = true;
    else {
      tokens.push({ text: match[2]!, glued: match[1] === '' && !apart });
      apart = false;
    }
  }
  return tokens;
}
const arithmetic = /^[+\-*/×÷·]$/u;
const operand = /^[\p{L}\d]/u;
/**
 * Whether the source prints this ink, whole: the same tokens in the same order, and not
 * as a piece of a longer term («x = 3» is not printed by «2x = 3» or by «y + x = 3»).
 */
function isPrinted(ink: string, printed: readonly string[]) {
  const wanted = mathTokens(ink);
  if (!wanted.length) return false;
  return printed.some((line) => {
    const have = mathTokens(line);
    for (let at = 0; at + wanted.length <= have.length; at++) {
      if (!wanted.every((token, k) => have[at + k]!.text === token.text)) continue;
      const before = have[at - 1];
      const after = have[at + wanted.length];
      if (
        before &&
        (arithmetic.test(before.text) || (have[at]!.glued && operand.test(before.text)))
      )
        continue;
      if (after && (arithmetic.test(after.text) || (after.glued && operand.test(after.text))))
        continue;
      return true;
    }
    return false;
  });
}

// Matching a spoken given does not license every formula on the same step.
// Check each piece of ink against the printed task or its stated data.
function hasNewRelation(
  step: BoardStep,
  /** The task sentence and the givens said on this step, folded. */
  stated: readonly string[] = [],
  /** The lines the source prints with the task, as printed. */
  print: readonly string[] = [],
  copiedCheck?: string,
) {
  const ink = [
    ...writtenText(step),
    ...step.ops.flatMap((op) =>
      op.op === 'equation' || op.op === 'transform' ? [op.latex ?? ''] : [],
    ),
  ];
  return ink.some((raw) => {
    if (!relation.test(raw) || /[؟?]/u.test(raw)) return false;
    const compact = foldTask(raw).replace(/\s/g, '');
    if (compact && stated.some((line) => line.replace(/\s/g, '').includes(compact))) return false;
    // Keep signs, powers, part numbers and the order of the printed lines.
    // An extra relation in a separate op must still be checked independently.
    if (copiedCheck && printedSpacing(raw) === copiedCheck) return false;
    // Supplied data: the book prints this very relation with the task.
    if (isPrinted(raw, print)) return false;
    // A single comparison of named sides can illustrate a printed side-length
    // comparison. A chain of ordered angles cannot.
    const sideComparison = /^[A-Z]{2}\s*(?:<|>|\\lt|\\gt)\s*[A-Z]{2}$/u.test(raw.trim());
    return !(
      sideComparison &&
      stated.some(
        (line) =>
          /(?:ضلع|اضلاع)/u.test(line) && /(?:اقصر|اطول)/u.test(line) && !hasTaskMarker(line),
      )
    );
  });
}

const clauses = (text: string) => sourceLines(text).map(foldTask).filter(Boolean);
function showsResult(step: BoardStep, print: readonly string[] = []): boolean {
  return (
    hasNewRelation(step, [], print) ||
    [...step.sentences.map((s) => s.text), ...writtenText(step)].flatMap(clauses).some(discloses)
  );
}

// Bind evidence to the same occurrence. Prefer the actual spoken request over an
// earlier quoted fragment or a heading. Do not concatenate words across unrelated steps.
function locatedTasks(steps: WhiteboardProgram['steps'], scope: QuestionScope): LocatedTask[] {
  if (!scope.taskLines?.length) return [];
  const said = steps.map((step) =>
    step.sentences
      .flatMap((s) => clauses(s.text))
      .map((text) => text.replace(/^الس[ؤو]ال يقول /u, '')),
  );
  const written = steps.map((step) => writtenText(step).flatMap(clauses));
  const formsOf = (line: string) => [line, line.replace(' ', 'وا '), line.replace(' ', 'ي ')];
  const requests = new Set(scope.taskLines.flatMap(formsOf));
  const found: LocatedTask[] = [];
  for (const line of scope.taskLines) {
    const forms = formsOf(line);
    const givens = scope.givensByTask?.get(line) ?? [];
    const print = scope.printedByTask?.get(line) ?? [];
    let match: LocatedTask | undefined;
    for (const [i, sentences] of said.entries()) {
      const full = sentences.findIndex((sentence) => forms.includes(sentence));
      const split = i > 0 && forms.includes(said[i - 1]!.at(-1) + ' ' + sentences[0]);
      const spoken = sentences.join(' ');
      const combined = forms.find((form) => spoken.startsWith(form + ' '));
      const onBoard = written[i]!.some((text) => forms.includes(text));
      if (full < 0 && !split && !combined && !onBoard) continue;
      const asked = full >= 0 || split || !!combined;
      // An embedded mention is not an assignment. A combined ask and answer has no
      // releasable boundary between them, even when a think follows the step.
      const trailing =
        full >= 0
          ? sentences.slice(full + 1)
          : split
            ? sentences.slice(1)
            : combined
              ? [spoken.slice(combined.length).trim()]
              : sentences;
      const after = [...trailing, ...written[i]!.filter((text) => !forms.includes(text))];
      // Only a stated value answers the task. A sentence about its solution does not.
      const answered = after.some(statesValue);
      const stated = sentences.filter((text) => givens.includes(text));
      // Ink the source prints with the task is its supplied data, not an answer.
      const copy = scope.printedChecks?.find((text) => {
        if (!text.includes('\n') || !taskLinesOf(text).includes(line)) return false;
        // Only a relation in the givens before an explicit request can be
        // exempted. A source unit can continue with a printed answer.
        const request = text.search(/(?:[فوأ]?[أا]وجد|احسب|[أا]ثبت|برهن)/u);
        if (request < 0 || relation.test(text.slice(request)) || clauses(text).some(discloses))
          return false;
        return writtenText(steps[i]!).some((raw) => printedSpacing(raw) === printedSpacing(text));
      });
      const mixed =
        after.some(discloses) ||
        hasNewRelation(steps[i]!, [line, ...stated], print, copy && printedSpacing(copy));
      // A repeated request supersedes a quote, not a separate solved occurrence.
      if (!match || asked || !match.asked) {
        if (
          match &&
          (match.mixed || steps.slice(match.end + 1, i).some((step) => showsResult(step, print)))
        )
          found.push(match);
        // What the step says before the request begins.
        const before = split ? said[i - 1]!.slice(0, -1) : sentences.slice(0, Math.max(full, 0));
        match = {
          start: split ? i - 1 : i,
          end: i,
          statedTo: i,
          asked,
          mixed,
          answered,
          givens,
          print,
          at: split ? said[i - 1]!.length - 1 : Math.max(full, 0),
          // From the request said before this one in the step, or from the step's start.
          lead: before.slice(before.map((text) => requests.has(text)).lastIndexOf(true) + 1),
        };
      }
    }
    if (match) found.push(match);
  }
  found.sort((a, b) => a.start - b.start || a.at - b.at || a.end - b.end);
  const tasks: LocatedTask[] = [];
  for (const task of found) {
    const last = tasks.at(-1);
    // Requests asked one after the other share one turn. An answer stated between them
    // belongs to the first: that one keeps its own turn, before the answer. Only a stated
    // value separates them; anything else said in between is not known to be an answer.
    if (last && task.start <= last.end + 1 && !task.lead.some(statesOnlyValues)) {
      last.end = Math.max(last.end, task.end);
      last.statedTo = last.end;
      last.asked ||= task.asked;
      last.mixed ||= task.mixed;
      last.answered ||= task.answered;
      last.givens = [...new Set([...last.givens, ...task.givens])];
      last.print = [...new Set([...last.print, ...task.print])];
    } else tasks.push(task);
  }
  for (const [k, task] of tasks.entries()) {
    const next = tasks[k + 1]?.start ?? steps.length;
    while (task.statedTo + 1 < next) {
      const index = task.statedTo + 1;
      const step = steps[index]!;
      const lines = said[index]!;
      if (!lines.length || written[index]!.some(discloses)) break;
      // A figure newly supplied for a question belongs before its turn. Do
      // not cross a step which also reveals a method or a solution.
      const showsFigure = step.ops.some((op) => op.op === 'image');
      const printed = lines.filter((line) => task.givens.includes(line));
      // The task is not stretched over a step only because it draws the printed data: a
      // stop the writer put right after the task sentence stays that task's own turn.
      if (hasNewRelation(step, printed) || lines.some(discloses)) break;
      if (
        !lines.every(
          (line) => printed.includes(line) || isGiven(line) || showsFigure || figureCue.test(line),
        )
      )
        break;
      task.statedTo = index;
    }
  }
  return tasks;
}
export function checkedQuestions(
  program: WhiteboardProgram,
  data: unknown,
  scope: QuestionScope,
  section = false,
  /** The attempt's whiteboard instruction profile, already checked for its lesson. */
  profile?: string,
  workedTurns = false,
  teachingSource?: SceneSourceContext,
  allowTurnReview = false,
) {
  const holds = new Map<string, Hold>();
  const notes = new Set<string>();
  const targets: NonNullable<SceneGenerationIssue['boardTargets']> = [];
  const prefix = 'wb-check-' + sha256Hex(program.episodeId).slice(0, 24) + '-';
  const { steps } = program;
  const cues = steps.map((step) => boardSpeechCue(step.say ?? ''));

  let initialPause: Hold | undefined;
  function flag(index: number, reason: string, reviewAt = index) {
    const step = steps[index];
    if (step?.sentences.length) {
      holds.set(step.id, thinkingPause(prefix + index));
      notes.add(`الخطوة ${reviewAt + 1} — ${reason}`);
      targets.push({ stepId: steps[reviewAt]!.id, message: reason + ' الوقفة للتفكير دون درجات.' });
    } else {
      // Never guess a question/solution boundary from a missing or foreign id.
      initialPause = thinkingPause(prefix + 'start');
      notes.add(`قبل بداية المشهد — ${reason}`);
    }
  }
  const before = new Map<number, number>();
  let exposedAttempt = false;
  /** The plain thinking rows the writer returned, by step: never a fallback stop. */
  const plainThinks = new Map<string, Hold>();
  // Run the ordinary disclosure and independent-attempt checks before enabling a timer.
  const requestedTimes = new Map<string, number>();
  const rows = (Array.isArray(data) ? data : []).map((row) => {
    const duration = thinkingDuration(row?.think);
    if (!duration || typeof row.afterStepId !== 'string' || Object.keys(row).length !== 2)
      return row;
    requestedTimes.set(row.afterStepId, duration);
    return { afterStepId: row.afterStepId, think: true };
  });
  // Link by adjacent program steps, irrespective of sidecar ordering.
  // Never infer a pair from a fallback pause created by a failed check.
  const explicitThinking = new Set(
    rows.flatMap((row) =>
      row?.think === true && typeof row.afterStepId === 'string' && Object.keys(row).length === 2
        ? [row.afterStepId]
        : [],
    ),
  );
  for (const entry of rows) {
    const index = steps.findIndex((s) => s.id === entry?.afterStepId);
    const step = steps[index];
    if (!step?.sentences.length || Array.isArray(entry)) {
      flag(section ? 0 : -1, 'حدّد خطوة منطوقة للسؤال قبل عرض الحل.');
      continue;
    }
    const duplicate = holds.has(step.id);
    const previous = steps[index - 1];
    const followsThink = !!previous?.sentences.length && explicitThinking.has(previous.id);
    if (duplicate) flag(index, 'يوجد أكثر من سؤال عند الوقفة نفسها.');
    try {
      // Even a duplicate must pass the disclosure check.
      const hold = readCheck(
        program,
        scope,
        index,
        prefix + index,
        entry,
        followsThink,
        whiteboardInstructionFeatures(profile)?.lessonClarity === true,
      );
      if (!duplicate) {
        holds.set(step.id, hold);
        if (hold.type === 'pause') plainThinks.set(step.id, hold);
      }
    } catch (error) {
      if (!(error instanceof CheckReview)) throw error;
      if (error.beforeStep !== undefined)
        before.set(index, Math.min(before.get(index) ?? index, error.beforeStep));
      if (followsThink && error.beforeStep === index - 1) {
        // Neither stop can remain after the disclosure.
        exposedAttempt = true;
        if (!before.has(index - 1)) before.set(index - 1, index - 1);
        flag(index, error.message, index - 1);
      } else flag(index, error.message);
    }
  }
  for (const [i, cue] of cues.entries()) {
    if (cue === 'playback') flag(i, 'احذف أمر إيقاف التشغيل من الشرح، فالمشغّل يتوقف تلقائيًا.');
    if (cue === 'attempt' && !holds.has(steps[i]!.id))
      flag(i, 'راجع موضع وقفة المحاولة المستقلة قبل عرض الحل.');
  }
  // Everything from here to the end of the optional-stop rule exists for one reason: a
  // profile with thinking stops invites an optional prediction stop, and that stop must
  // never stand in for the learner's own turn on a book task. Under every other label
  // (none, unknown, or a profile without thinking stops), for every subject and for every
  // saved reply read again, the reply is read exactly as before this work.
  const thinkingStops = whiteboardInstructionFeatures(profile)?.thinkingStops === true;
  // A cited question alone is only a reference. Outside an assigned episode a review
  // obligation needs both: the task asked as its own sentence, and its answer stated
  // right after it. A sentence that only talks about the solution is neither.
  const located = thinkingStops && !section && !initialPause ? locatedTasks(steps, scope) : [];
  if (located.length) {
    const assigned = scope.required || scope.requireAnswer === true;
    const index = new Map(steps.map((step, i) => [step.id, i]));
    const stops = [...holds.keys()].map((id) => index.get(id)!).sort((a, b) => a - b);
    let unsettled = 0;
    /** Steps already marked as exposed: two tasks of one step share that mark. */
    const exposed = new Set<number>();
    for (const [k, task] of located.entries()) {
      const later = located[k + 1];
      const next = later?.start ?? steps.length;
      const own = stops.filter((i) => i >= task.statedTo && i < next);
      const revealOffset = steps
        .slice(task.statedTo + 1, next)
        .findIndex((step) => showsResult(step, task.print));
      const firstReveal = revealOffset < 0 ? next : task.statedTo + 1 + revealOffset;
      const following = steps[task.statedTo + 1];
      const linked =
        task.answered ||
        (task.statedTo + 1 < next &&
          following &&
          [...following.sentences.map((s) => s.text), ...writtenText(following)].some((text) =>
            statesValue(foldTask(text)),
          )) ||
        // The answer said right before the next request, in that request's own step.
        (!!later && later.start <= task.statedTo + 1 && later.lead.some(statesOnlyValues));
      if (!assigned && !(task.asked && linked)) {
        unsettled++;
        continue;
      }
      if (task.mixed) {
        // No boundary inside the exposed step. Keep existing holds (including verified
        // siblings) and review the offending step at the last safe boundary.
        exposedAttempt = true;
        if (exposed.has(task.start)) continue;
        exposed.add(task.start);
        const prior = task.start - 1;
        const reason = 'افصل سؤال الكتاب عن الحل قبل عرض الإجابة.';
        if (prior < 0 || holds.has(steps[prior]!.id)) {
          if (prior < 0) initialPause = thinkingPause(prefix + 'start');
          notes.add(`الخطوة ${task.start + 1} — ${reason}`);
          targets.push({ stepId: steps[task.start]!.id, message: reason });
        } else flag(prior, reason, task.start);
        continue;
      }
      if (own[0] === task.statedTo) continue;
      if (own.length && own[0]! < firstReveal) {
        // A later hold without evidence of disclosure is not a reason to flag a reply.
        unsettled++;
        continue;
      }
      flag(task.statedTo, 'ضع وقفة محاولة الطالب بعد سؤال الكتاب كاملًا وقبل أي تلميح أو حل.');
    }
    if (unsettled)
      log.info('Whiteboard task turn left as written', {
        episodeId: program.episodeId,
        tasks: located.length,
        unsettled,
      });
  }
  const mandatory = workedTurns && whiteboardInstructionFeatures(profile)?.mandatoryThinkingTurns === true &&
    scope.subject?.toUpperCase() === 'MATH' && !section && !scope.required && !scope.requireAnswer &&
    !scope.items.length && !scope.taskLines?.length;
  // Only convert explicit, validated thinking turns with a subsequent solution.
  // A malformed, graded or required stop must keep its existing review path.
  if (
    workedTurns &&
    whiteboardInstructionFeatures(profile)?.workedExampleTurns &&
    scope.subject?.toUpperCase() === 'MATH' &&
    !section && !initialPause && !notes.size && !before.size &&
    !scope.required && !scope.requireAnswer && (!scope.optionalStop || mandatory) &&
    !scope.items.length && !scope.taskLines?.length &&
    [...holds.values()].every((hold) => hold.type === 'pause')
  ) {
    for (const step of steps.slice(0, -1)) {
      const durationMs = requestedTimes.get(step.id);
      const hold = plainThinks.get(step.id);
      if (durationMs && hold?.type === 'pause' && holds.get(step.id) === hold)
        holds.set(step.id, { ...hold, resume: 'auto', durationMs, allowContinue: true });
    }
  }
  // Preserve every uncertain turn. Only explicit prediction rows can be extras.
  if (!mandatory && !section && !initialPause && !notes.size && scope.optionalStop === true && thinkingStops) {
    const optional = steps.flatMap((step, i) =>
      plainThinks.get(step.id) === holds.get(step.id) &&
      plainThinks.has(step.id) &&
      cues[i] !== 'attempt' &&
      (plainPrediction(step, steps[i + 1]) ||
        (timedExplanation(scope, profile) && requestedTimes.has(step.id) && !!steps[i + 1])) &&
      holds.get(steps[i + 1]?.id ?? '')?.type !== 'activity' &&
      !before.has(i)
        ? [step.id]
        : [],
    );
    for (const id of optional.slice(1)) holds.delete(id);
    const first = optional[0];
    if (first && timedExplanation(scope, profile) && holds.size === 1 && !before.size) {
      const durationMs = requestedTimes.get(first);
      const hold = holds.get(first);
      if (durationMs && hold?.type === 'pause')
        holds.set(first, { ...hold, resume: 'auto', durationMs, allowContinue: true });
    }
  }
  if (section && steps.length < 2) {
    before.set(0, 0);
    flag(0, 'افصل سؤال التمرين عن الحل في خطوتين.');
  } else if (section && (holds.size !== 1 || holds.get(steps[0]!.id)?.type !== 'pause')) {
    holds.clear();
    flag(0, 'ضع وقفة تفكير واحدة بعد سؤال التمرين.');
  } else if (
    !holds.size &&
    !initialPause &&
    (scope.required || scope.requireAnswer || (data !== undefined && !Array.isArray(data)))
  ) {
    flag(-1, 'حدّد السؤال وموضع الوقفة قبل عرض الحل.');
  }
  if (scope.requireAnswer && !notes.size && ![...holds.values()].some((h) => h.type === 'activity'))
    flag(
      steps.findIndex((s) => holds.has(s.id)),
      'راجع السؤال المطلوب تصحيحه ومفتاح إجابته.',
    );
  if (holds.size && steps.some((s) => !s.sentences.length)) {
    holds.clear();
    flag(-1, 'راجع الخطوات الصامتة وحدّد موضع السؤال في الشرح المنطوق.');
  }
  // A pause after an exposed answer is too late. Move it to the preceding
  // boundary, retaining an existing verified activity at that boundary.
  for (const index of before.keys()) holds.delete(steps[index]!.id);
  for (const index of before.values()) {
    const previous = steps[index - 1];
    if (!previous || initialPause || !previous.sentences.length)
      initialPause = thinkingPause(prefix + 'start');
    else if (!holds.has(previous.id)) holds.set(previous.id, thinkingPause(prefix + (index - 1)));
  }
  // A graded sibling can already occupy the only safe boundary. Preserve
  // it and keep an actual thinking pause for the ungraded review.
  if (exposedAttempt && !initialPause && ![...holds.values()].some((hold) => hold.type === 'pause'))
    initialPause = thinkingPause(prefix + 'start');
  // Never silently invent a stop, drop a case, or accept an invitation after the solution.
  // Only an authored, validated, timed turn followed by narration can satisfy this profile.
  try {
    if (mandatory && (
      initialPause || notes.size || !holds.size || holds.size !== rows.length ||
      rows.some((row) => row?.think !== true || !requestedTimes.has(row.afterStepId)) ||
      [...holds.values()].some(hold => hold.type !== 'pause' || hold.resume !== 'auto')
    )) {
      const Failure = whiteboardInstructionFeatures(profile)?.scopedMathTeaching
        ? TeachingTurnReview
        : WhiteboardWriterError;
      throw new Failure(
        'WHITEBOARD_WRITER_INVALID_PROGRAM',
        '/checks',
        'End each invitation with a timed ungraded thinking check before the next solution step.',
      );
    }
    if (mandatory && whiteboardInstructionFeatures(profile)?.scopedMathTeaching)
      validateTeachingTurns(program, data, teachingSource);
  } catch (error) {
    if (!allowTurnReview || !(error instanceof TeachingTurnReview)) throw error;
    return { checks: holds, initialPause, questionWarning: teacherIssue('WB_REVIEW_TURN') };
  }
  const questionWarning = notes.size
    ? {
        code: WHITEBOARD_UNGRADED_CHECK,
        ...(targets.length === notes.size && { boardTargets: targets }),
        message: `راجع قبل الإرسال. ${[...notes].join(' ')} الوقفة للتفكير دون درجات.`,
      }
    : undefined;
  return { checks: holds, initialPause, questionWarning };
}

export function episodeActions(sceneId: string, episode: InteractiveEpisode): Action[] {
  const actions: Action[] = episode.initialPause ? [episode.initialPause] : [];
  let words: string[] = [];
  const flush = () => {
    if (words.length)
      actions.push({
        type: 'speech',
        id: 'wb-speech-' + sceneId + (actions.length ? '-' + actions.length : ''),
        text: words.join(' '),
      });
    words = [];
  };
  for (const step of episode.content.program.steps) {
    words.push(...step.sentences.map((s) => s.text));
    const hold = episode.checks?.get(step.id);
    if (hold) {
      flush();
      actions.push(hold);
    }
  }
  flush();
  if (
    actions.filter((a) => a.type !== 'speech').length !==
    (episode.checks?.size ?? 0) + (episode.initialPause ? 1 : 0)
  )
    throw new Error('Whiteboard interaction lost during action assembly');
  return actions;
}
