import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import type { SceneOutline } from '@/lib/types/generation';
import { WHITEBOARD_UNGRADED_CHECK, type SceneGenerationIssue } from '@/lib/types/stage';
import type { GuideAnswerGuard } from '../guide-answer-guard';
import type { Action, ActivityAction, WhiteboardProgram } from '@openmaic/dsl';
import { whiteboardInstructionFeatures, type ParsedWhiteboardEpisode } from '@openmaic/generation';
import { academicActivityFindings, activityStructureProblems } from '@/lib/interaction/activity';
import { equal, normalizeDigits, normalizeText, readExactNumber } from '@/lib/math-evaluator';
import type { TimingReview } from './timing-repair';
import { boardSpeechCue } from './participation-speech';
import {
  bindableGuideItemsForOutline,
  verifyActivityBinding,
  promptCalculationValue,
  type BindableGuideItem,
} from '../activity-key-authority';

type Hold = Extract<Action, { type: 'pause' | 'activity' }>;
export type InteractiveEpisode = ParsedWhiteboardEpisode & {
  checks?: Map<string, Hold>;
  initialPause?: Hold;
  questionWarning?: SceneGenerationIssue;
  timingReview?: TimingReview[];
};
export interface QuestionScope {
  items: BindableGuideItem[];
  required: boolean;
  requireAnswer?: boolean;
  subject?: string | null;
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
  return { items, required, subject, requireAnswer: required && (keyed || calculation) };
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

// A profile with thinking stops allows one optional stop on pure exposition, in the
// existing `think` form. Without one, and for every reconstructed old input, the sentence
// is the original, so every saved reply stays reachable under its own text.
const NO_EXPOSITION_CHECK = 'No check on pure exposition.';
const OPTIONAL_EXPOSITION_STOP =
  'On pure exposition one optional {"afterStepId":"...","think":true} is allowed at a genuine decision: the question ends its own step, and its answer is said and drawn only in later steps. Never a graded check, an added quiz or guided practice there. A lesson may have none.';

export function questionInstructions(
  scope: QuestionScope,
  legacy = false,
  /** The attempt's whiteboard instruction profile, already checked for its lesson. */
  profile?: string,
) {
  const exposition =
    !legacy && whiteboardInstructionFeatures(profile)?.thinkingStops
      ? OPTIONAL_EXPOSITION_STOP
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
  return action;
}

export function checkedQuestions(
  program: WhiteboardProgram,
  data: unknown,
  scope: QuestionScope,
  section = false,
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
  const rows = Array.isArray(data) ? data : [];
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
      const hold = readCheck(program, scope, index, prefix + index, entry, followsThink);
      if (!duplicate) holds.set(step.id, hold);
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
