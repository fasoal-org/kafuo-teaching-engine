import { whiteboardInstructionFeatures, whiteboardLanguagePolicy } from '@openmaic/generation';
import {
  SPEECH_REGISTER_POLICY_VERSION_V4,
  type SpeechRegisterIssue,
  type SpeechRegisterPolicy,
} from './register-policy';

/** Keep the legacy directive exclusively on pinned writers and lookup keys. */
export function currentBoardRegister(policy: SpeechRegisterPolicy | null, profile?: string) {
  if (policy?.version !== SPEECH_REGISTER_POLICY_VERSION_V4) return undefined;
  const prior = whiteboardInstructionFeatures(profile);
  return prior?.teaching && !prior.naturalHumor ? undefined : policy.register;
}

export function boardPlannerDirective(policy: SpeechRegisterPolicy, profile?: string) {
  // The native Planner supplies its own terminal period.
  return (
    whiteboardLanguagePolicy(
      currentBoardRegister(policy, profile),
      whiteboardInstructionFeatures(profile)?.najdiExplanations,
    ).replace(/\.$/, '') ||
    policy.directive
  );
}

// Historical prompt reconstruction only.
export const SAUDI_BOARD_GUIDANCE = [
  'Saudi whiteboard classroom speech — sustain natural spoken Saudi phrasing through the reasoning, the worked example and the conclusion. A colloquial opener alone is insufficient.',
  'Speak directly to the class in short connected thoughts. Ask what changes, point to the ink, then explain why in everyday syntax. Vary the wording. Do not pad sentences with stock connectors.',
  'Examples of style only: «لو نحرّك النقطة هنا، وش يتغيّر؟» «لاحظوا إن القيمة نفسها ما تغيّرت.» «نعوّض بالقيمة هنا، وش يطلع معنا؟» Avoid textbook transitions like «وبذلك نحصل على» and formal dual pronouns in conversational explanations.',
  'Preserve the source facts, values, Saudi units and precise curriculum terminology. Read formulas naturally and exactly. Keep quotations verbatim and visible board text academic. Build cue anchors from the final spoken sentences.',
].join('\n');

// Judge connected explanations, not the proportion of individual dialect words.
// A formula, short label or verbatim quotation supplies no evidence either way.
const spoken =
  /^(?:[وف])?(?:وش|ايش|ليش|وين|هذي|هال\p{L}+|اللي|كذا|عشان|علشان|الحين|خلونا|خلنا|نبغى|نبي|تقدرون|تقدر|نقدر|شوفوا|شفنا|نشوف|تشوفون|تلاحظون|تتوقعون|بعدين|مو|بس|يطلع|بتطلع|يطلعلك|يصير|تصير|نلقى|عندنا|راح|نخلي|نحط|بن(?:كتب|شوف|حسب|قارن|جرب|عوض|ستخدم|تعلم|مثل|طبق))$/u;
const formal =
  /^(?:[وف])?(?:حيث|بينما|لذلك|بالتالي|بذلك|اذن|عندئذ|لهما|بينهما|فيهما|احدهما|كلاهما|رسومهما|تكلفتيهما|نحصل|ينتج|لدينا|يتضح|نستنتج|تكونان|متساويتان)$/u;
const reading =
  /^(?:واي|اكس|بي|سي|ايه|ميم|صاد|سين|صفر|واحد|اثنين|ثلاثة|اربعة|خمسة|ستة|سبعة|ثمانية|تسعة|عشرة|ناقص|زائد|سالب|موجب|يساوي|تساوي|على|في|ضرب|قسمة|تربيع|فاصلة|قوس|افتح|اقفل)$/u;

/** Use the same exclusions for formal-passage detection and speech-only edits. */
export function explanationTokens(text: string) {
  const tokens =
    text
      .replace(/«[^»]*»|“[^”]*”|"[^"]*"/gu, ' ')
      .replace(/[ً-ْٰـ]/gu, '')
      .replace(/[أإآٱ]/gu, 'ا')
      .match(/[ء-ي]+/gu) ?? [];
  if (tokens.length < 4 || tokens.filter((w) => !reading.test(w)).length < 3) return [];
  return tokens;
}

export function whiteboardRegisterDrift(texts: readonly string[]): SpeechRegisterIssue | undefined {
  return formalPassages(texts).next().value?.issue;
}

/** Collect all flagged windows in one scan for a single scoped language edit. */
export function* formalPassages(texts: readonly string[]): Generator<
  {
    issue: SpeechRegisterIssue;
    indices: number[];
    evidenceIndices: number[];
  },
  void
> {
  const window: { index: number; text: string; count: number; spoken: boolean; formal: boolean }[] =
    [];
  for (const [index, text] of texts.entries()) {
    const tokens = explanationTokens(text);
    if (!tokens.length) continue;
    window.push({
      index,
      text,
      count: tokens.length,
      spoken: tokens.some((w) => spoken.test(w)),
      formal: tokens.some((w) => formal.test(w)),
    });
    if (window.length > 5) window.shift();
    const conversational = window.filter((s) => s.spoken).length;
    const bookish = window.filter((s) => s.formal && !s.spoken);
    const words = window.reduce((n, s) => n + s.count, 0);
    if (
      (words >= 28 && bookish.length >= 2 && conversational <= 1) ||
      (window.length === 5 && words >= 40 && conversational === 0)
    ) {
      const evidence = bookish.length ? bookish : window;
      yield {
        issue: {
          code: 'FORMAL_NARRATION',
          evidence: evidence.slice(-2).map((s) => s.text.slice(0, 100)),
        },
        indices: window.map((s) => s.index),
        evidenceIndices: evidence.map((s) => s.index),
      };
    }
  }
}
