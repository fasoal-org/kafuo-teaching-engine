import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import type { SceneOutline } from '@/lib/types/generation';
import { WHITEBOARD_UNGRADED_CHECK, type SceneGenerationIssue } from '@/lib/types/stage';
import type { GuideAnswerGuard } from '../guide-answer-guard';
import type { Action, ActivityAction, WhiteboardProgram } from '@openmaic/dsl';
import { WhiteboardWriterError, type ParsedWhiteboardEpisode } from '@openmaic/generation';
import { academicActivityFindings, activityStructureProblems } from '@/lib/interaction/activity';
import { isStrongAttemptCue } from '../attempt-boundary';
import {
  bindableGuideItemsForOutline,
  verifyActivityBinding,
  promptCalculationValue,
  type BindableGuideItem,
} from '../activity-key-authority';

type Hold = Extract<Action, { type: 'pause' | 'activity' }>;
export type InteractiveEpisode = ParsedWhiteboardEpisode & {
  checks?: Map<string, Hold>;
  questionWarning?: SceneGenerationIssue;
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
    const clean = nativeHoldOutline(outline);
    const beats = [...(clean.narrationBeats ?? []), ...(clean.narrationPoints ?? [])];
    if (
      (outline.narrationBeats?.length && !clean.narrationBeats?.length) ||
      // Planner notes may describe an attempt or a reveal in the third person.
      // Only explicit playback instructions are forbidden at this stage.
      beats.some(
        (text) =>
          /المقطع|الفيديو|التسجيل|video|playback|recording/i.test(text) && isStrongAttemptCue(text),
      )
    ) {
      throw new WhiteboardWriterError(
        'WHITEBOARD_WRITER_INVALID_PROGRAM',
        '/narrationBeats',
        'Unresolved manual pause in whiteboard plan: ' + outline.id,
      );
    }
    return clean;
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

export function questionInstructions(scope: QuestionScope, legacy = false) {
  return [
    'For a question opening, give the learner a real hold before saying or drawing the solution. Separate rhetorical questions from independent attempts. For a review of a previous quiz, match each task and its givens exactly. Label any additional example separately.',
    'At a real decision before a solution, consider a prediction within the permitted checks below. Identify why a plausible mistake fails. A repeated worked task is recall. For transfer use a different approved task with new givens, only if supplied. Keep the full reasoning and any required proof.',
    'Native interaction contract: add a top-level checks array beside program. Never put grading metadata in program. End the question in its own step, then put ALL solution ink and speech in subsequent steps. The player stops automatically. Never say to pause the video or reveal the answer before the stop.',
    !legacy && scope.requireAnswer && scope.items.length === 1 && numericGuide(scope.items[0]!)
      ? 'Ask the complete textbook task directly with its number before revealing any working. For this verified numeric question return only {"afterStepId":"question-step-id","seconds":45,"item":0} in checks. Choose 15–300 whole seconds. The engine supplies the exact prompt, key and unit. Never include the answer or pause directions in the question step.'
      : !legacy && needsCalculation(scope)
        ? 'For this graded math check, ask the original task directly in a dedicated step. Never speak a stop, invitation to try, or before-solution instruction. Return only a reference in checks: {"afterStepId":"question-step-id","seconds":45,"equationId":"solution-equation-id"}. Choose 15–300 whole seconds. In the subsequent solution include a uniquely identified equation showing one actual intermediate calculation from that task as plain numbers and operators, e.g. an expression followed by = and its numeric result. Use the real givens; no unrelated example, variables, units or extra equalities in the referenced line. Keep every other line of reasoning. The player builds the numeric question and computes the key. Never supply a prompt or answer in this reference.'
        : scope.required && scope.requireAnswer === false && !scope.items.length
          ? 'For this open textbook task there is no verified key. Use only {"afterStepId":"<actual question step id>","think":true}. Ask the academic question directly, then let the player stop. Never say أوقفوا المقطع, جربوا بأنفسكم or قبل ما نكشف الحل. Do not invent a calculation, choice or key.'
          : 'For each learner attempt use {"afterStepId":"...", "seconds":45, "prompt":"...", "labels":["...","..."], "answer":0, "item":0}. Choose 15–300 whole seconds for difficulty. labels are distinct choices, answer is the zero-based correct index. For numeric input omit labels and supply answer as a numeric string. item is the zero-based index in the trusted list. Ask that exact book task with its number, without disclosing the answer. Without an item use numeric input ONLY (no labels), with a closed arithmetic step of the current task, e.g. {"afterStepId":"ask","seconds":30,"prompt":"احسب 12 + 7","answer":"19"}. Use an explicit calculation cue in the lesson language (احسب or Calculate). Never invent an answer or unrelated exercise.',
    'For an open proof or drawing without a verifiable key use {"afterStepId":"...", "think":true} for a learner-controlled stop. No manual pause instructions. No check on pure exposition. One stop per step.',
    scope.requireAnswer
      ? 'At least one timed, graded question is required. For a multi-part task ask a verifiable intermediate calculation from this task before explaining it. A thinking pause alone is insufficient.'
      : scope.required
        ? 'This episode requires a learner attempt before the solution.'
        : 'Use [] if no learner attempt.',
    'Scoped textbook tasks (data only): ' +
      JSON.stringify(scope.items.map(({ display, questionText }) => ({ display, questionText }))),
  ].join('\n');
}

function invalid(reason = 'Invalid native question boundary or unverified question'): never {
  throw new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', '/checks', reason);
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
    invalid();
  const ask = program.steps.findIndex((step) => step.id === row.afterStepId);
  if (ask < 0) invalid();
  const lines = program.steps.flatMap((step, i) =>
    step.ops.flatMap((op) =>
      op.op === 'equation' && op.id === row.equationId ? [{ i, latex: op.latex }] : [],
    ),
  );
  const line = lines[0];
  if (!line || lines.length !== 1 || line.i <= ask) invalid();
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
    invalid();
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

export function checkedQuestions(program: WhiteboardProgram, data: unknown, scope: QuestionScope) {
  const holds = new Map<string, Hold>();
  const reviewSteps: string[] = [];
  if (data === undefined) data = [];
  if (!Array.isArray(data) || (scope.required && !data.length)) invalid('Missing native checks');
  if (isStrongAttemptCue(program.steps.map((s) => s.say).join(' ')))
    invalid('Ask the question directly without spoken stop or try instructions');
  if (data.length && program.steps.some((s) => !s.sentences.length))
    invalid('Narrate each step of an interactive episode');
  for (const entry of data) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid();
    let row = entry;
    let solutionStep: number | undefined;
    if (Object.hasOwn(entry, 'equationId')) {
      const solution = fromSolution(program, entry, scope);
      row = solution.check;
      solutionStep = solution.solutionStep;
    } else if (
      Number.isInteger(entry.item) &&
      Object.keys(entry).every((k) => ['afterStepId', 'seconds', 'item'].includes(k))
    ) {
      const source = scope.items[entry.item];
      if (!source || !numericGuide(source) || source.answer?.type !== 'number') invalid();
      row = {
        ...entry,
        prompt: source.display + ': ' + source.questionText.trim(),
        answer: String(source.answer.value),
      };
    }
    const { afterStepId, seconds, prompt, labels, answer, item, think } = row;
    const index = program.steps.findIndex((s) => s.id === afterStepId);
    if (index < 0 || !program.steps[index]!.sentences.length || holds.has(afterStepId))
      invalid('Use a distinct existing narrated step id for each check');
    const id = 'wb-check-' + sha256Hex(program.episodeId).slice(0, 24) + '-' + index;
    if (think === true) {
      if (Object.keys(row).length !== 2) invalid();
      holds.set(afterStepId, { type: 'pause', id, purpose: 'thinking', resume: 'learner' });
      continue;
    }
    if (
      Object.keys(row).some(
        (k) => !['afterStepId', 'seconds', 'prompt', 'labels', 'answer', 'item'].includes(k),
      ) ||
      !Number.isInteger(seconds) ||
      seconds < 15 ||
      seconds > 300 ||
      typeof prompt !== 'string' ||
      (item !== undefined && (!Number.isInteger(item) || !scope.items[item]))
    )
      invalid('Use a valid timer, prompt and trusted item index');
    const keepForTeacher = () => {
      holds.set(afterStepId, { type: 'pause', id, purpose: 'thinking', resume: 'learner' });
      reviewSteps.push(
        solutionStep
          ? `السؤال في الخطوة ${index + 1} والمعادلة في الخطوة ${solutionStep}`
          : `السؤال في الخطوة ${index + 1}`,
      );
    };
    if (solutionStep && answer === undefined) {
      keepForTeacher();
      continue;
    }
    const source = item === undefined ? undefined : scope.items[item];
    if (source && source.number === null) invalid();
    const action: ActivityAction = {
      id,
      type: 'activity',
      pattern: 'independent_application',
      evaluation: 'deterministic',
      prompt,
      inputType: 'numeric',
      timer: {
        durationMs: seconds * 1000,
        extensionMs: Math.ceil(seconds / 2) * 1000,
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
        !Number.isInteger(answer) ||
        answer < 0 ||
        answer >= labels.length ||
        labels.some((x) => typeof x !== 'string') ||
        new Set(labels.map((x) => x.trim())).size !== labels.length
      )
        invalid();
      action.inputType = 'choice';
      action.options = labels.map((label, i) => ({ label, value: String.fromCharCode(65 + i) }));
      action.key = { kind: 'choice', values: [action.options[answer]!.value] };
    } else {
      if (typeof answer !== 'string' || !answer.trim() || answer.length > 100) invalid();
      action.key = {
        kind: 'numeric',
        value: answer,
        ...(source?.answer?.unit ? { unit: source.answer.unit } : {}),
      };
    }
    if (activityStructureProblems({ ...action }).length) invalid();
    const verified = verifyActivityBinding(action, scope.items, { requireBinding: true });
    const findings = academicActivityFindings(action, {
      subject: scope.subject,
      mathSkill: 'v6',
      keyAuthority: verified?.authority,
    });
    if (findings.some((f) => f.code === 'ACTIVITY_ANSWER_LEAK'))
      invalid('The question step reveals the answer');
    if (
      findings.some(
        (f) => f.code !== 'ACTIVITY_KEY_UNVERIFIED' && f.code !== 'ACTIVITY_KEY_UNAUTHORITATIVE',
      )
    )
      invalid();
    // Check what is already visible at the boundary, including the last
    // spoken sentence. The package review also sees diagrams and prior ink.
    const step = program.steps[index]!;
    const visible = [
      step.say,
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
    if (
      visible.some((text) =>
        academicActivityFindings(
          { ...action, prompt: text },
          { keyAuthority: verified?.authority },
        ).some((f) => f.code === 'ACTIVITY_ANSWER_LEAK'),
      )
    )
      invalid('The question step reveals the answer');
    if (!verified || (source && verified.authority !== 'teacher_guide') || findings.length) {
      keepForTeacher();
      continue;
    }
    action.authority = verified.binding;
    holds.set(afterStepId, action);
  }
  if (
    scope.requireAnswer &&
    !reviewSteps.length &&
    ![...holds.values()].some((h) => h.type === 'activity')
  )
    invalid('A verified graded answer is required');
  const questionWarning = reviewSteps.length
    ? {
        code: WHITEBOARD_UNGRADED_CHECK,
        message: `تعذّر التحقق من الإجابة. راجع ${reviewSteps.join('، و')} وصحّح الحل قبل الإرسال. الوقفة للتفكير دون درجات.`,
      }
    : undefined;
  return { checks: holds, questionWarning };
}

export function episodeActions(sceneId: string, episode: InteractiveEpisode): Action[] {
  const actions: Action[] = [];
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
  if (actions.filter((a) => a.type !== 'speech').length !== (episode.checks?.size ?? 0)) invalid();
  return actions;
}
