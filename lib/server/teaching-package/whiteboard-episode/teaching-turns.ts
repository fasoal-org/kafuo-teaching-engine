import type { WhiteboardProgram, WhiteboardProgramStep } from '@openmaic/dsl';
import { WhiteboardWriterError, type SceneSourceContext } from '@openmaic/generation';
import { foldBoundaryText as fold, numbersIn } from '../attempt-boundary';

// This runs after the native checks have established identity, timing and order.
// Look at what the learner actually receives, never a title, ID or unspoken alt.
function ink(step: WhiteboardProgramStep) {
  return step.ops.flatMap((op) => {
    if (op.op === 'write') return [op.text];
    if (op.op === 'equation') return [op.latex];
    if (op.op === 'transform') return [op.text ?? op.latex ?? ''];
    if (op.op === 'table') return op.rows.flat();
    return [];
  });
}
const clauses = (s: string) =>
  fold(s)
    .split(/\.(?!\d)|[؟?؛!\n]/u)
    .map((x) => x.trim())
    .filter(Boolean);
const cue =
  /(?:^|\s)(?:و|ف)?(?:جرب|حاول|فكر|توقع|تامل|خمن|حدد|اختار|اختر|خذلك|اكتب|احسب|قارن|استنتج|برر|فسر|ارسم|اوجد|استعمل|برهن|قرر|تقدر|تقدرون|عطوني|وروني|وش رايك|دورك|بنفسك|لحالك|خذ وقتك|كيف ممكن|وش تتوقع|try|predict|decide|compare|think)(?:وا|ون|ي|كم|ها)?(?=[\s،:!؟?.]|$)/iu;
const question =
  /(?:^|\s)(?:وش|اي|ايش|كم|كيف|ليش|هل|ماذا|ما|وين|لماذا|what|which|how|why)(?:\s|$)/iu;
const generic =
  /^(?:جرب|حاول|فكر|خذ وقتك|لحظه|يلا|دورك|مستعد|جاهز|واضح|توقف|think|try|ready)(?:وا|ي)?(?:\s+(?:شوي|الحين|الان|قليلا|بس|فيها|زين|معي|معنا|لحظه|دقيقه|بنفسك|لحالك))*$/iu;
const conditional =
  /(?:^|[\s،])(?:اذا|لو|ان كنت|يمكن|ممكن|عسي|لعل|قد تكون|ربما|if|perhaps|might)(?:\s|$)/iu;
const clue =
  /(?:^|[\s،:])(?:و|ف)?(?:طالع|شوف|انتبه|لاحظ|ركز|ارجع|تذكر|تلميح|المفتاح|الخيط|قارن|خل|نفكر|ناخذ|مثل ما|لان|بما ان|يعني|تامل|look|notice|hint|because|remember)/iu;
const reasoning =
  /(?:^|[\s،:])(?:و|ف)?(?:لان|اذن|بالتالي|بما ان|عشان|لذلك|يعني|بالتعويض|عليه|فن|ن[\p{L}]{2,}|لكن|كل|نفس|سبب|اما|because|therefore|since|we )/iu;
const answer =
  /(?:^|[\s،:])(?:الجواب|الحل|الاجابه|الناتج|النتيجه|الاختيار الصحيح|the answer|the result)\s+(?:(?:هو|هي|يساوي|تساوي|is)\s+)?(.+)/iu;
const mathTarget =
  /(?:زاوي|علاق|تساوي|قياس|متطابق|متتام|متكامل|مستقيم|مثلث|عدد|ناتج|مقدار|معادل|برهان|خاصي|نظري|مسلم|خطو|سطر|عملي|مجموع|فرق|حل|شكل|رسم|قيم|مقارن|ضلع|دال|احتمال|سبب|اتجاه|ميل|قوس|تعبير|بسط|مقام|حجم|مساح|قاعد|كسر|[=+×÷^]|\d|equation|angle|value|sum|step|relationship|result)/iu;

function words(text: string) {
  return new Set(
    (fold(text).match(/[\p{L}\d]+/gu) ?? [])
      .map((w) => w.replace(/^(?:وال|ال)/u, ''))
      .filter(
        (w) =>
          w.length >= 3 &&
          !/^(?:اذا|علي|اللي|وهي|وهو|هذا|هذي|لكن|كان|جرب|فكر|انت|وش|يمكن|طريق|الحين|معنا|بنفسك)$/u.test(
            w,
          ),
      ),
  );
}
function overlaps(a: string, b: string) {
  const other = words(b);
  return [...words(a)].some((w) => other.has(w));
}

// Only these fixed technical diagnostics are safe to record. Never include Writer text.
export class TeachingTurnReview extends WhiteboardWriterError {}

function fail(index: number, message: string): never {
  throw new TeachingTurnReview(
    'WHITEBOARD_WRITER_INVALID_PROGRAM',
    '/program/steps/' + index + '/sentences',
    message,
  );
}

// Only explicit, distinct book subparts (not numbered proof rows) establish
// separate cases. Ignore isolated symbols, e.g. a point name in a diagram.
function caseLabels(source?: SceneSourceContext) {
  const labels = new Set<string>();
  for (const { text } of source?.bookSections ?? []) {
    for (const line of text.split('\n')) {
      const heading =
        /^الحاله\s+(الاولي|الثانيه|الثالثه|الرابعه|الخامسه|السادسه|\d+)(?=\s|[:.،-]|$)/u.exec(
          fold(line),
        );
      if (heading) labels.add('الحاله ' + heading[1]);
    }
    if (!/(?:كل\s+(?:مما|من)|لكل|الحالات|الفقرات|each|following)/iu.test(fold(text))) continue;
    for (const line of text.split('\n')) {
      const label = /^\s*\(?([a-hأبجدهوزح])\)\s*\S|\S\s+\(([a-hأبجدهوزح])\)?\s*$/iu.exec(line);
      if (label) labels.add((label[1] ?? label[2]!).toLowerCase());
    }
  }
  return [...labels];
}
function matchesCase(step: WhiteboardProgramStep, label: string) {
  const names: Record<string, string> = {
    a: 'ايه',
    b: 'بي',
    c: 'سي',
    d: 'دي',
    e: 'اي',
    f: 'اف',
    g: 'جي',
    h: 'اتش',
    أ: 'الف',
    ب: 'باء',
    ج: 'جيم',
    د: 'دال',
  };
  const written = ink(step).join(' ').toLowerCase();
  if (label.startsWith('الحاله ')) {
    const title = new RegExp('(?:^|\\s)' + label + '(?=[\\s:،؛.!؟-]|$)', 'u');
    return title.test(fold(written)) || title.test(fold(step.say));
  }
  return (
    written.includes('(' + label + ')') ||
    written.includes(label + ') ') ||
    new RegExp(
      '(?:الفقره|الجزء|الحاله|part|case)\\s+(?:' +
        fold(label) +
        '|' +
        (names[label] ?? fold(label)) +
        ')(?=[\\s،:!؟?.]|$)',
      'iu',
    ).test(fold(step.say))
  );
}

/** Arabic active participle vs. the verb in the givens (ينصف / المنصف).
 * Require an explicit attempt and the same consonants, not a generic compliment. */
function namesPriorOperation(line: string, context: string) {
  if (!/(?:فكرت|تفكر|بديت|بدات|لاحظت|اخذت|استعملت|استخدمت)\s/u.test(line)) return false;
  const verbs = new Set(fold(context).match(/[\p{Script=Arabic}]+/gu));
  for (const [, form, stem] of line.matchAll(
    /(?:^|\s)(?:ب|ف)?ال([مت])([\p{Script=Arabic}]{3,5})(?=[\s.،؛]|$)/gu,
  )) {
    if (form === 'م' && verbs.has('ي' + stem)) return true;
    if (form === 'ت' && ['تان', 'تين', 'ان', 'ين'].some((s) => verbs.has('مت' + stem + s)))
      return true;
  }
  return false;
}

// Require a named general rule, a matching dual/plural noun in the stated theorem,
// and a new application to distinct numbered objects. A result on the invitation
// itself or a previously named pair is always subject to the disclosure guard.
function priorRule(
  line: string,
  before: WhiteboardProgramStep[],
  after: WhiteboardProgramStep[],
  request: string,
) {
  const result =
    /^(?:في (?:ال[\p{Script=Arabic}]{3,}ين|كل ال[\p{Script=Arabic}]+|كلتا ال[\p{Script=Arabic}]+) )?النتيجه (تطابق) ال([\p{Script=Arabic}]{3,})(?:تين|تان)$/u.exec(
      line,
    );
  if (!result || numbersIn(line).size || !/نستنتج|استنتج/u.test(request)) return false;
  const invitation = before.at(-1)!;
  const prior = before.slice(0, -1);
  const [, relation, noun] = result;
  const title = relation + ' ال' + noun + 'ات';
  const stated = prior.some((s) => {
    const lines = ink(s).map(fold);
    return (
      clauses(s.say).includes(line) &&
      lines.some(
        (t) => /^(?:نظريه|مسلمه)(?:\s+[\d.]+)?\s*[:：]?\s+/u.test(t) && t.endsWith(title),
      ) &&
      lines.some(
        (t) =>
          !numbersIn(t).size &&
          /^[\p{Script=Arabic} .،]+$/u.test(t) &&
          t.includes('ال' + noun + 'تان ') &&
          /(?:تكونان|هما) متطابقت(?:ان|ين)[.]?$/u.test(t),
      )
    );
  });
  if (!stated || clauses(invitation.say).includes(line)) return false;
  const givens = invitation.ops.filter((o) => o.op === 'equation').map((o) => fold(o.latex));
  if (new Set(givens).size < 2 || !givens.every((eq) => eq.includes('=') && !eq.includes('\\cong')))
    return false;
  const conclusion = after[0]?.ops.find((o) => o.op === 'equation');
  if (!conclusion || !/^\\angle\s*\d+\s*\\cong\s*\\angle\s*\d+$/u.test(fold(conclusion.latex)))
    return false;
  const labels = [...numbersIn(conclusion.latex)];
  const hasBoth = (t: string) => labels.every((n) => numbersIn(t).has(n));
  return (
    labels.length === 2 &&
    labels.every((n) => givens.some((eq) => numbersIn(eq).has(n))) &&
    !before.some((s) =>
      [...ink(s), ...clauses(s.say)].some(
        (t) => hasBoth(t) && /تطابق|تتطابق|متطابق|≅|\\cong/u.test(t),
      ),
    )
  );
}

function disclosure(
  before: WhiteboardProgramStep[],
  after: WhiteboardProgramStep[],
  prompt: string,
) {
  const spoken = before.flatMap((s) => clauses(s.say));
  const shown = before.flatMap(ink).map(fold);
  const response = after.flatMap((s) => [...clauses(s.say), ...ink(s).map(fold)]);
  const invitation = before.at(-1)!;
  const invitedSentence = invitation.sentences.at(-1)!;
  const feedback = response.join(' ');
  // A comparison by sum is already answered if BOTH named definitions
  // with their totals were supplied and the response just recalls those
  // totals. A pair of givens or a new application is still legitimate.
  if (
    /(?:تميز|تفرق|الفرق|قارن)/u.test(prompt) &&
    /مجموع/u.test(prompt) &&
    !numbersIn(prompt).size
  ) {
    const totals = new Set<string>();
    for (const line of shown) {
      if (!/مجموع/u.test(line) || /[؟?]/u.test(line)) continue;
      const total = /مجموع[^0-9=؟?]*?(\d+)(?=\s*(?:\^|°|درج))/u.exec(line)?.[1];
      if (total) totals.add(total);
    }
    if (totals.size >= 2 && /مجموع/u.test(feedback) && /(?:الفرق|تميز|تفرق)/u.test(feedback))
      return true;
  }
  const requestsValue = /(?:قيمه|احسب|قياس|كم|اوجد|ناتج|find|calculate|value)/iu.test(prompt);
  const results = response.flatMap((line) => {
    const value = answer.exec(line)?.[1] ?? /(?:=|يساوي|تساوي)\s*([^=،؛]+)$/u.exec(line)?.[1];
    return value && !/[?؟]/u.test(value) ? [value.trim()] : [];
  });
  for (const line of [...spoken, ...shown]) {
    if (cue.test(line) || question.test(line) || /[؟?]/u.test(line)) continue;
    // Compare a solved quantity with the actual requested expression. A
    // given for a different variable or an earlier proof line is legitimate.
    const solved = /^(.+?)\s*(?:=|تساوي|يساوي)\s*(.+)$/u.exec(line);
    if (
      solved &&
      requestsValue &&
      prompt.includes(solved[1]!.trim()) &&
      (numbersIn(solved[2]!).size || results.includes(solved[2]!.trim()))
    )
      return true;
    const value = answer.exec(line)?.[1];
    if (
      value &&
      !/^(?:في |لاحقا|بعد |السابق|الاخر|خطوه)/u.test(value) &&
      (numbersIn(value).size || overlaps(value, feedback)) &&
      !priorRule(line, before, after, prompt)
    )
      return true;
    if (
      /^(?:اذن|بالتالي|نستنتج|تساوي|يساوي)\s/u.test(line) &&
      results.some((v) => line.endsWith(v))
    )
      return true;
  }
  for (const op of before.flatMap((step) => step.ops)) {
    if (op.op !== 'write' && op.op !== 'equation' && op.op !== 'transform') continue;
    const value = fold(
      op.op === 'write' ? op.text : op.op === 'equation' ? op.latex : (op.text ?? op.latex ?? ''),
    );
    if (/[؟?]/u.test(value)) continue;
    // Givens are legitimate. A completed result on the invitation cue,
    // or a revealed target worked again after the hold, is not.
    const eq = /^(.*?)=\s*([^=]+)$/u.exec(value);
    const atInvite = op.cue?.sentenceId === invitedSentence.id && cue.test(fold(op.cue.text));
    if (eq) {
      const lhs = eq[1]!.trim();
      const rhs = eq[2]!.trim();
      // A newly supplied value is not the answer simply because it occurs on the
      // same step. Match the requested variable, a computed result, or a blank.
      const target =
        lhs &&
        (shown.some((line) => line.startsWith(lhs) && /[؟?]/u.test(line)) ||
          (prompt.includes(lhs) && /(?:اوجد|احسب|قيمه|ما قياس|find|solve)/iu.test(prompt)));
      if (
        target ||
        (atInvite && results.includes(rhs)) ||
        (/[+×÷*/-]/u.test(lhs) && (results.includes(rhs) || /^[-+]?\d+(?:\.\d+)?$/u.test(rhs)))
      )
        return true;
    }
    if (atInvite && (answer.test(value) || results.includes(value))) return true;
  }
  const named = /(?:الناتج|الجواب|الحل|يساوي|تساوي)\s+(.+)$/u.exec(prompt);
  return Boolean(named && !question.test(prompt) && results.includes(named[1]!));
}

const proofRequest = /(?:برهن|اثبت|علل|برر|prove|justify)\s/iu;
const calculationRequest = /(?:احسب|اجمع|اطرح|اضرب|اقسم|calculate|subtract|multiply)\s/iu;

function invitation(say: string) {
  const parts = clauses(say);
  const tail = parts.at(-1) ?? '';
  const prompt = parts.slice(-2).join(' ');
  const request = cue.test(tail) && question.test(parts.at(-2) ?? '') ? prompt : tail;
  return { parts, tail, prompt, request };
}

/** Correct only explicit ungraded, unambiguous timing choices on a private
 * sidecar. The original response, hold identity and subsequent guards stay intact. */
export function normalizedTeachingChecks(
  program: WhiteboardProgram,
  checks: unknown,
  audit?: (index: number, before: string, after: string) => void,
): unknown {
  if (!Array.isArray(checks)) return checks;
  return checks.map((row) => {
    if (
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row) ||
      Object.keys(row).length !== 2 ||
      !['relationship', 'prediction', 'simpleCalculation', 'deeperReasoning'].includes(row.think)
    )
      return row;
    const index = program.steps.findIndex((step) => step.id === row.afterStepId);
    if (index < 0 || index + 1 >= program.steps.length) return row;
    const { request } = invitation(program.steps[index]!.say);
    const next = proofRequest.test(request)
      ? 'deeperReasoning'
      : calculationRequest.test(request) && row.think !== 'deeperReasoning'
        ? 'simpleCalculation'
        : row.think;
    if (next === row.think) return row;
    audit?.(index, row.think, next);
    return { ...row, think: next };
  });
}

/** A feedback step may end with another invitation. Split only for validation:
 * playback retains every original step id, cue, sentence, drawing and hold.
 * The full step still goes through the next invitation's disclosure guard. */
function responsePrefix(step: WhiteboardProgramStep): WhiteboardProgramStep | undefined {
  const last = step.sentences.at(-1);
  if (!last || step.sentences.length < 2) return;
  const { parts, tail } = invitation(last.text);
  if (
    !(cue.test(tail) || (/[؟?]\s*$/u.test(last.text) && question.test(tail))) ||
    (generic.test(tail) && !question.test(parts.at(-2) ?? ''))
  )
    return;
  const sentences = step.sentences.slice(0, -1);
  const prior = new Set(sentences.map((s) => s.id));
  if (prior.has(last.id) || prior.size !== sentences.length) return;
  const ops: WhiteboardProgramStep['ops'][number][] = [];
  let atInvitation = false;
  for (const op of step.ops) {
    const id = op.cue?.sentenceId;
    if (id === last.id) {
      atInvitation = true;
      continue;
    }
    if (!id || !prior.has(id) || atInvitation) return;
    ops.push(op);
  }
  return { ...step, sentences, say: sentences.map((s) => s.text).join(' '), ops };
}

export function validateTeachingTurns(
  program: WhiteboardProgram,
  checks: unknown,
  source?: SceneSourceContext,
) {
  const rows = new Map(
    (Array.isArray(checks) ? checks : []).map((row) => [row.afterStepId, row.think]),
  );
  const steps = program.steps;
  const stops = steps.flatMap((step, i) => (rows.has(step.id) ? [i] : []));
  const labels = caseLabels(source);
  // A release belongs to the preceding case. Do not mistake its result
  // for ink or narration that answers a different, later invitation.
  const starts = new Map<number, number>();
  if (labels.length > 1) {
    let from = 0;
    for (const label of labels) {
      const first = steps.findIndex((s, i) => i >= from && matchesCase(s, label));
      const stop = stops.find((n) => n >= first && n >= from);
      if (first < 0 || stop === undefined)
        fail(
          Math.min(from, steps.length - 1),
          'Give each labelled case its own thinking turn before working it.',
        );
      starts.set(stop, first);
      from = stop + 1;
    }
  }
  for (const [j, index] of stops.entries()) {
    const step = steps[index]!;
    const { parts, tail, prompt, request } = invitation(step.say);
    const next = stops[j + 1] ?? steps.length;
    const response = steps.slice(index + 1, starts.get(next) ?? next);
    if (!response.length && next === index + 1 && next < steps.length && !starts.has(next)) {
      const prefix = responsePrefix(steps[next]!);
      if (prefix) response.push(prefix);
    }
    const release = response[0];
    const kind = rows.get(step.id);
    const before = steps.slice(starts.get(index) ?? (j ? index : 0), index + 1);
    const context = [...before.flatMap(ink), ...parts.slice(0, -1)].join(' ');
    const asked = /[؟?]\s*$/u.test(step.say) && question.test(tail);
    if (
      !release ||
      !(cue.test(tail) || asked) ||
      (generic.test(tail) && !question.test(parts.at(-2) ?? '')) ||
      !(
        mathTarget.test(prompt) ||
        overlaps(prompt, context + ' ' + (release?.say ?? '')) ||
        numbersIn(prompt).size
      )
    )
      fail(index, 'End the step with a meaningful invitation before the response.');
    if (!['prediction', 'relationship', 'simpleCalculation', 'deeperReasoning'].includes(kind))
      fail(index, 'Choose a thinking duration from the approved example instructions.');
    const proof = proofRequest.test(request);
    const compute = calculationRequest.test(request);
    if (
      (proof && kind !== 'deeperReasoning') ||
      (compute && !proof && (kind === 'prediction' || kind === 'relationship'))
    )
      fail(index, 'Match the thinking time to the requested calculation or justification.');
    if (disclosure(before, response, request))
      fail(index, 'Keep the relevant answer out of narration and ink until after the invitation.');
    const feedback = fold(release.say);
    const continuation = response.map((s) => s.say).join(' ');
    const work = response.flatMap(ink);
    const attempt = feedback
      .split(/(?<=[؟?.!؛])\s*/u)
      .filter((line) => !/[؟?]$/u.test(line))
      .find(
        (line) =>
          conditional.test(line) &&
          !/^(?:اذا|لو)\s+(?:جاوبت|اجبت|قلت|حليت|فكرت|عرفت)(?:\s+(?:صح|صحيح|تمام|ممتاز|زين))?\s*(?:،|$)(?:\s*(?:ف?ممتاز|احسنت|برافو|رائع|فانت علي الطريق))?\s*$/u.test(
            line.trim(),
          ) &&
          (overlaps(line, prompt + ' ' + context) ||
            mathTarget.test(line) ||
            namesPriorOperation(line, context) ||
            /(?:قلت|كتبت|لاحظت|لقيت|فكرت|بديت|اخذت|حطيت|اخترت|وجدت|جربت|وصلت|عرفت|ربطت|حسبت|انتبهت|قلتوا|توصلت|you )/iu.test(
              line,
            )),
      );
    const grounded =
      overlaps(context, continuation) ||
      overlaps(prompt, continuation) ||
      work.length > 0 ||
      numbersIn(continuation).size > 0;
    if (
      !attempt ||
      !grounded ||
      !(
        clue.test(fold(continuation)) ||
        (clauses(feedback).length > 1 && overlaps(feedback, context))
      ) ||
      !(
        reasoning.test(fold(continuation)) ||
        (/تجمع|تربط|تضم/u.test(feedback) &&
          /مع بعض (?:يعط|يثبت|يدل|ينتج)/u.test(feedback) &&
          /معطي/u.test(feedback) &&
          work.length > 0) ||
        work.some((line) => /[=+×÷]/u.test(line))
      )
    )
      fail(
        index + 1,
        'Respond to a plausible partial attempt, give a useful clue and work through the reasoning together.',
      );
  }
}
