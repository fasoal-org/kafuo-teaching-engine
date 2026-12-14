import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import type { SceneOutline } from '@/lib/types/generation';
import type { GuideAnswerGuard } from '../guide-answer-guard';
import type { Action, ActivityAction, WhiteboardProgram } from '@openmaic/dsl';
import { WhiteboardWriterError, type ParsedWhiteboardEpisode } from '@openmaic/generation';
import { academicActivityFindings, activityStructureProblems } from '@/lib/interaction/activity';
import { isStrongAttemptCue } from '../attempt-boundary';
import {
  bindableGuideItemsForOutline,
  verifyActivityBinding,
  type BindableGuideItem,
} from '../activity-key-authority';

type Hold = Extract<Action, { type: 'pause' | 'activity' }>;
export type InteractiveEpisode = ParsedWhiteboardEpisode & { checks?: Map<string, Hold> };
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

export function questionInstructions(scope: QuestionScope) {
  return [
    'For a question opening, give the learner a real hold before saying or drawing the solution. Separate rhetorical questions from independent attempts. For a review of a previous quiz, match each task and its givens exactly. Label any additional example separately.',
    'At a real decision before a solution, consider a prediction within the permitted checks below. Identify why a plausible mistake fails. A repeated worked task is recall. For transfer use a different approved task with new givens, only if supplied. Keep the full reasoning and any required proof.',
    'Native interaction contract: add a top-level checks array beside program. Never put grading metadata in program. End the question in its own step, then put ALL solution ink and speech in subsequent steps. The player stops automatically. Never say to pause the video or reveal the answer before the stop.',
    'For each learner attempt use {"afterStepId":"...", "seconds":45, "prompt":"...", "labels":["...","..."], "answer":0, "item":0}. Choose 15–300 whole seconds for difficulty. labels are distinct choices, answer is the zero-based correct index. For numeric input omit labels and supply answer as a numeric string. item is the zero-based index in the trusted list. Ask that exact book task with its number, without disclosing the answer. Without an item use numeric input ONLY (no labels), with a closed arithmetic step of the current task, e.g. {"afterStepId":"ask","seconds":30,"prompt":"احسب 12 + 7","answer":"19"}. Use an explicit calculation cue in the lesson language (احسب or Calculate). Never invent an answer or unrelated exercise.',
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

function invalid(): never {
  throw new WhiteboardWriterError(
    'WHITEBOARD_WRITER_INVALID_PROGRAM',
    '/checks',
    'Invalid native question boundary or unverified question',
  );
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

export function checkedQuestions(program: WhiteboardProgram, data: unknown, scope: QuestionScope) {
  const holds = new Map<string, Hold>();
  if (data === undefined) data = [];
  if (
    !Array.isArray(data) ||
    (scope.required && !data.length) ||
    isStrongAttemptCue(program.steps.map((s) => s.say).join(' '))
  )
    invalid();
  if (data.length && program.steps.some((s) => !s.sentences.length)) invalid();
  for (const row of data) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid();
    const { afterStepId, seconds, prompt, labels, answer, item, think } = row;
    const index = program.steps.findIndex((s) => s.id === afterStepId);
    if (index < 0 || !program.steps[index]!.sentences.length || holds.has(afterStepId)) invalid();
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
      invalid();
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
    if (
      !verified ||
      (source && verified.authority !== 'teacher_guide') ||
      academicActivityFindings(action, {
        subject: scope.subject,
        mathSkill: 'v6',
        keyAuthority: verified.authority,
      }).length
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
          { keyAuthority: verified.authority },
        ).some((f) => f.code === 'ACTIVITY_ANSWER_LEAK'),
      )
    )
      invalid();
    action.authority = verified.binding;
    holds.set(afterStepId, action);
  }
  if (scope.requireAnswer && ![...holds.values()].some((h) => h.type === 'activity')) invalid();
  return holds;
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
