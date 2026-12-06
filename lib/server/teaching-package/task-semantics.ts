/**
 * GTP fix-plan V1.1 C4: the task semantics a SOURCE text states — the bound guide item's own
 * question text (or, for a calculation binding, the prompt that states the calculation):
 * the written form it asks for and the rounding it asks for. Never invented: a text that
 * states none (or two that disagree) gives `null`, and the task then takes any form at
 * today's precision. Arabic and English instruction words; pure; never throws.
 */
import { normalizeGuideText } from '@/lib/server/teaching-package/guide-answer-compare';

export type StatedNumberForm = 'fraction' | 'decimal' | 'scientific';
export type StatedExpressionForm = 'expanded' | 'factored' | 'simplified';
export interface StatedRounding {
  decimals: number;
  rounding: 'required' | 'at_least';
}

/** `normalizeGuideText` (marks out, alef unified, «ة» → «ه», punctuation → space), padded. */
const textOf = (text: string | null | undefined) => ` ${normalizeGuideText(text ?? '')} `;

const NUMBER_FORMS: ReadonlyArray<readonly [StatedNumberForm, RegExp]> = [
  // Normalized spellings: «على» reads «علي», «صورة» «صوره», «علمية» «علميه».
  [
    'decimal',
    / (?:في|علي) صوره (?:عدد|كسر) عشري | ك(?:عدد|كسر) عشري | as a decimal | in decimal form /u,
  ],
  ['fraction', / (?:في|علي) صوره كسر(?! عشري) | ككسر(?! عشري) | كسر اعتيادي | as a fraction /u],
  ['scientific', / (?:بال|ال|في ال|علي ال)?(?:صيغه|صوره) (?:ال)?علميه | scientific notation /u],
];

const EXPRESSION_FORMS: ReadonlyArray<readonly [StatedExpressionForm, RegExp]> = [
  ['expanded', / (?:فك|بفك|انشر|وسع) | expand | multiply out /u],
  ['factored', / (?:حلل|حللي|بتحليل) | factori[sz]e | factor /u],
  ['simplified', / (?:بسط|بسطي) | (?:في )?ابسط صوره | simplify | in simplest form /u],
];

/** One stated form, or null (none, or two different ones). */
function onlyOne<T extends string>(
  text: string,
  table: ReadonlyArray<readonly [T, RegExp]>,
): T | null {
  const found = table.filter(([, pattern]) => pattern.test(text)).map(([form]) => form);
  return found.length === 1 ? found[0]! : null;
}

/** The written number form a source text asks for («في صورة كسر», "as a decimal"), or null. */
export function statedNumberForm(source: string | null | undefined): StatedNumberForm | null {
  return onlyOne(textOf(source), NUMBER_FORMS);
}

/** The expression form a source text asks for («حلّل», «فك», «بسّط», "expand"), or null. */
export function statedExpressionForm(
  source: string | null | undefined,
): StatedExpressionForm | null {
  return onlyOne(textOf(source), EXPRESSION_FORMS);
}

const PLACES: ReadonlyArray<readonly [number, RegExp]> = [
  [0, / لاقرب (?:عدد صحيح|واحد) | (?:to the )?nearest (?:whole number|integer|unit|one) /u],
  [
    1,
    / لاقرب (?:عشر|جزء من عشره) | منزله عشريه واحده | (?:to the )?nearest tenth | one decimal place /u,
  ],
  [
    2,
    / لاقرب جزء من (?:ميه|مايه|المييه|ماييه) | منزلتين عشريتين | (?:to the )?nearest hundredth | two decimal places /u,
  ],
  [
    3,
    / لاقرب جزء من (?:الف|الالف) | (?:ثلاث|3) منازل عشريه | (?:to the )?nearest thousandth | three decimal places /u,
  ],
];

/** The rounding a source text asks for («قرّب لأقرب جزء من مئة», "round to 2 decimal places"). */
export function statedRounding(source: string | null | undefined): StatedRounding | null {
  const text = textOf(source);
  const places = new Set<number>();
  for (const [count, pattern] of PLACES) if (pattern.test(text)) places.add(count);
  for (const match of text.matchAll(
    / (\d+) (?:منازل|منزله|منزلات) عشريه | (\d+) decimal places? /gu,
  )) {
    places.add(Number(match[1] ?? match[2]));
  }
  if (places.size !== 1) return null;
  const decimals = [...places][0]!;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) return null;
  return {
    decimals,
    rounding: / علي الاقل | at least /u.test(text) ? 'at_least' : 'required',
  };
}
