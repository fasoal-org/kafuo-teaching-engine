// The host owns the one question presenter at a reached hold. Keep the
// rules in sync with runner_whiteboard_heard_question.dart.
import type { WhiteboardProgramStep } from '@openmaic/dsl';

const LONGEST = 200;
/** A task said without a question mark: «match …», «choose …». */
const TASK =
  /^(?:(?:و|ف)?(?:طابق|حدد|اختر|قارن|رتب|صنف|استنتج|توقع|احسب|اوجد|اثبت|عين|صل|match|choose|compare|find|decide|name)(?:وا|ي)?)(?=\s)/iu;
const MARKS = /[\u064B-\u065F\u0670\u0640]/gu;

const plain = (text: string): string =>
  text
    .replace(MARKS, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/ى/gu, 'ي')
    .replace(/ة/gu, 'ه')
    .toLowerCase();

/** The words that say what a text is about. Digits, formulas and short words are left out. */
const words = (text: string): string[] =>
  plain(text.replace(/\\\([\s\S]*?\\\)|\$[^$]*\$/gu, ' ')).match(/\p{L}{3,}/gu) ?? [];

// Accept one final request only. A colon may introduce a standalone
// question, but preceding directions and trailing speech are never copied.
const ASK =
  /^(?:وش|ايش|اي|اين|متي|ماذا|ما|كم|كيف|لماذا|من|عند اي|what|which|where|when|how|why|who)\s/iu;
// Unstructured speech has no trusted answer boundary. Accept only a
// request about known objects, never arbitrary prose following a question word.
const REQUEST_WORDS = new Set(
  [
    'كل لكل في من مع بين بينهما له لها هنا هذا هذه الشكل شكل حاله مثال المساله السؤال الرسم',
    'نظريه النظريه قاعده القاعده علاقه العلاقه قيمه القيمه فرق الفرق خاصيه الخاصيه قياس القياس قياسي مقدار المقدار طول مساحه محيط',
    'عدد العدد المتغير المجهول المطلوب المناسب المناسبه الاضافيه اضافيه المشترك المشتركه المقابل المقابله بالراس',
    'زاويه الزاويه زاويتان الزاويتين بالزاويه ضلع الضلع الضلعين مثلث المثلث شكلين الشكلين نقطه النقطه مستقيم المستقيم مستقيمان مستقيمين',
    'نستخدم نطبق نختار تناسب تنطبق يناسب ينطبق تساعدنا تساعد تكفي تربط اللي التي كي لكي عشان نثبت انهما ان كلا منهما',
    'the a an of in each between these this two with its to for from we do should is are applies apply holds use matches',
    'correct suitable corresponding opposite missing unknown required given angle angles side sides length area perimeter shape figure diagram case example',
    'point line lines triangle equation expression variable measure value relationship relation rule property theorem difference',
  ]
    .join(' ')
    .split(' '),
);
const GIVEN =
  /^(?:لو|اذا)\s+(?:عندنا|لدينا|كان|كانت)\s+(?:زاويتان|قطعتان|مستقيمان|مثلثان|شكلان)\s+(?:متطابقتان|متساويتان|متجاورتان|متطابقان|متساويان|متوازيان|متعامدان)$/u;
const GOAL =
  /\s+(?:نثبت|نبين)\s+(?:انهما|ان كلا منهما)\s+(?:قائمتان|متطابقتان|متساويتان|متطابقان|متساويان|متوازيان|متعامدان)$/u;
function knownRequest(text: string, start: RegExp): boolean {
  if (!start.test(text)) return false;
  const body = text.replace(start, '').replace(GOAL, '').trim();
  return body.split(/\s+/u).every((word) => REQUEST_WORDS.has(word) || /^[a-z]$/u.test(word));
}

function finalRequest(text: string): string | undefined {
  const questions = text.match(/[?؟]/gu)?.length ?? 0;
  if (questions > 1) return;
  if (!questions) {
    const task = plain(text.replace(/\.$/u, ''));
    return knownRequest(task, TASK) ? text : undefined;
  }
  const end = text.search(/[?؟]/u);
  // A later request supersedes this one. Only a short encouragement
  // may follow the question in the same recording.
  const after = plain(text.slice(end + 1).trim());
  if (after && !/^(?:فكر(?:وا|ي)?|جرب(?:وا|ي)?|think|try)(?:\s+[^.!?؟:،,؛;]+)?[.!]?$/iu.test(after))
    return;
  const body = text.slice(0, end);
  // Keep a conditional given only when it is a single clause of the request.
  const parts = body.split(/[.:]/u);
  const last = parts.at(-1)!.trim();
  const clauses = last.split(/[،,]/u);
  const ask = clauses.at(-1)!.trim();
  if (!knownRequest(plain(ask), ASK)) return;
  // A preceding instruction is not a given. Preserve a complete, recognized
  // condition or decline to quote the compound sentence.
  if (clauses.length > 1 && (clauses.length !== 2 || !GIVEN.test(plain(clauses[0]!.trim()))))
    return;
  const request = last;
  return request + text[end];
}

export function heardQuestion(
  step: Pick<WhiteboardProgramStep, 'ops' | 'sentences'>,
): string | undefined {
  const asked = finalRequest(step.sentences.at(-1)?.text.trim() ?? '');
  if (!asked || asked.length > LONGEST) return undefined;
  const wanted = new Set(words(asked));
  if (wanted.size < 2) return undefined;
  const onBoard = step.ops.some((op) => {
    if (op.op !== 'write') return false;
    const written = new Set(words(op.text));
    return [...wanted].filter((word) => written.has(word)).length >= wanted.size * 0.6;
  });
  return onBoard ? undefined : asked;
}
