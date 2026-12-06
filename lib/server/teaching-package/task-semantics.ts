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

// GTP fix-plan V1.1 C-review M4: an instruction verb may carry a «و» / «ف» prefix («وحلّل»,
// «فبسّطها») and an attached pronoun or plural ending («حلّلها», «بسّطوا»); «ثم» is its own word.
const VERB_PREFIX = '(?:و|ف)?';
const VERB_SUFFIX = '(?:ها|هما|هم|ه|ي|وا)?';
const verb = (stems: string) => `${VERB_PREFIX}(?:${stems})${VERB_SUFFIX}`;

const EXPRESSION_FORMS: ReadonlyArray<readonly [StatedExpressionForm, RegExp]> = [
  ['expanded', new RegExp(` ${verb('فك|بفك|انشر|وسع')} | expand | multiply out `, 'u')],
  ['factored', new RegExp(` ${verb('حلل|بتحليل')} | factori[sz]e | factor `, 'u')],
  [
    'simplified',
    new RegExp(` ${verb('بسط')} | (?:في )?ابسط صوره | simplify | in simplest form `, 'u'),
  ],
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

// C-review M4: «لأقرب» or «إلى أقرب» (normalized «لاقرب» / «الي اقرب»); «مئة» / «المئة» /
// «مائة» normalize to «ميه» / «الميه» / «مايه»; a places phrase may carry «ب» («بمنزلتين»).
const NEAREST = '(?:ل|الي )اقرب';
const PLACES: ReadonlyArray<readonly [number, RegExp]> = [
  [
    0,
    new RegExp(
      ` ${NEAREST} (?:عدد صحيح|واحد) | (?:to the )?nearest (?:whole number|integer|unit|one) `,
      'u',
    ),
  ],
  [
    1,
    new RegExp(
      ` ${NEAREST} (?:عشر|جزء من (?:ال)?عشره) | (?:ب)?منزله عشريه واحده | (?:to the )?nearest tenth | one decimal place `,
      'u',
    ),
  ],
  [
    2,
    new RegExp(
      ` ${NEAREST} جزء من (?:ال)?(?:ميه|مايه) | (?:ب)?منزلتين عشريتين | (?:to the )?nearest hundredth | two decimal places `,
      'u',
    ),
  ],
  [
    3,
    new RegExp(
      ` ${NEAREST} جزء من (?:ال)?الف | (?:ب)?(?:ثلاث|3) منازل عشريه | (?:to the )?nearest thousandth | three decimal places `,
      'u',
    ),
  ],
];

const AT_LEAST = / علي الاقل | at least /gu;

/** The rounding a source text asks for («قرّب لأقرب جزء من مئة», "round to 2 decimal places"). */
export function statedRounding(source: string | null | undefined): StatedRounding | null {
  const text = textOf(source);
  const places = new Set<number>();
  // Where each places phrase sits (C-review m2: «على الأقل» counts only next to one).
  const spans: Array<readonly [number, number]> = [];
  for (const [count, pattern] of PLACES) {
    const match = pattern.exec(text);
    if (!match) continue;
    places.add(count);
    spans.push([match.index, match.index + match[0].length]);
  }
  for (const match of text.matchAll(
    / (\d+) (?:منازل|منزله|منزلات) عشريه | (\d+) decimal places? /gu,
  )) {
    places.add(Number(match[1] ?? match[2]));
    spans.push([match.index, match.index + match[0].length]);
  }
  if (places.size !== 1) return null;
  const decimals = [...places][0]!;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) return null;
  const atLeast = [...text.matchAll(AT_LEAST)].some((match) => {
    const start = match.index;
    const end = start + match[0].length;
    return spans.some(([from, to]) => end >= from - 1 && start <= to + 1);
  });
  return { decimals, rounding: atLeast ? 'at_least' : 'required' };
}
