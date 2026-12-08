/**
 * The g5.v16 board TeX grammar and its meaning-preserving normalization (owner, 7 Dec 2026:
 * math 214 lost boards to formulas the writer wrote correctly but outside the small
 * allowlist, e.g. `\leq`, `\left(`, `×`, or `\frac` with its backslash eaten by JSON).
 *
 * - {@link isBoardTexV16} is the default grammar (`isBoardTex` in
 *   `whiteboard-phase-guard.ts`) PLUS curriculum notation the board renderers certainly
 *   draw (KaTeX on the web board, `flutter_math_fork` on the native player): an absolute
 *   value `|x|`, `\sin \cos \tan \log \ln`, `\angle \triangle \parallel \perp \infty` and a
 *   prime right after its symbol (`f'(x)`). It is a separate copy on purpose: the default
 *   grammar is mirrored by the Teaching Engine's math evaluator and must not move.
 *   `\sqrt[n]{a}` is NOT added: the validation screen's completeness check reads a `\sqrt`
 *   that is not followed by `{` as an incomplete formula and fails the board.
 * - {@link normalizeBoardTexV16} rewrites a formula into the grammar only where the meaning
 *   cannot change (an alias, a Unicode sign for its command, wrapping `$…$`, a spacing
 *   command). It never guesses a brace and never turns one symbol into another.
 *
 * Pure and dependency-free.
 */

const BASE_SYMBOLS = [
  'times div cdot pm le ge ne approx rightarrow % circ pi',
  'rightleftharpoons Delta alpha beta theta lambda mu rho omega Omega',
]
  .join(' ')
  .split(' ');

/** The notation g5.v16 adds to the default grammar's symbol commands. */
export const V16_ADDED_TEX_SYMBOLS: readonly string[] = [
  'sin',
  'cos',
  'tan',
  'log',
  'ln',
  'angle',
  'triangle',
  'parallel',
  'perp',
  'infty',
];

const V16_SYMBOLS: ReadonlySet<string> = new Set([...BASE_SYMBOLS, ...V16_ADDED_TEX_SYMBOLS]);
const MAX_PRIMES = 3;

/** The default board TeX grammar plus the g5.v16 notation (see the file header). */
export function isBoardTexV16(tex: string): boolean {
  if (tex.length === 0 || tex.length > 160 || /<[\s\S]*>/.test(tex)) return false;
  let i = 0;
  const skip = () => {
    while (tex[i] === ' ') i++;
  };
  const command = (): string | null => {
    const match = /^\\([A-Za-z]+|%)/.exec(tex.slice(i));
    if (!match) return null;
    i += match[0].length;
    return match[1]!;
  };
  const group = (close: string): boolean => {
    i++;
    return expression(close);
  };
  const braced = (): boolean => {
    skip();
    return tex[i] === '{' && group('}');
  };
  const atom = (): boolean => {
    const c = tex[i] ?? '';
    if (/[0-9]/.test(c)) {
      while (/[0-9]/.test(tex[i] ?? '')) i++;
      return true;
    }
    if (/[A-Za-z]/.test(c)) {
      i++;
      return true;
    }
    if (c === '(') return group(')');
    if (c === '[') return group(']');
    if (c === '{') return group('}');
    // g5.v16: an absolute value is a balanced `| … |` group.
    if (c === '|') return group('|');
    if (c !== '\\') return false;
    const name = command();
    if (name === null) return false;
    if (V16_SYMBOLS.has(name)) return true;
    if (name === 'frac') return braced() && braced();
    if (name === 'sqrt') return braced();
    const mathrm = name === 'mathrm' ? /^\{[A-Za-z0-9]+\}/.exec(tex.slice(i)) : null;
    if (mathrm) i += mathrm[0].length;
    return mathrm !== null;
  };
  // One character, a `{}` group or a symbol command; `x^10` must be `x^{10}`.
  const scriptArgument = (): boolean => {
    skip();
    const c = tex[i] ?? '';
    if (c === '{') return group('}');
    if (c === '\\') return V16_SYMBOLS.has(command() ?? '');
    if (!/[0-9A-Za-z]/.test(c)) return false;
    i++;
    return !(/[0-9]/.test(c) && /[0-9]/.test(tex[i] ?? ''));
  };
  const term = (): boolean => {
    if (!atom()) return false;
    // g5.v16: primes come right after the symbol, before any script (`f'^{2}`; KaTeX
    // refuses `f^{2}'`).
    let primes = 0;
    while (tex[i] === "'") {
      i++;
      if (++primes > MAX_PRIMES) return false;
    }
    const used = new Set<string>();
    for (;;) {
      skip();
      const c = tex[i] ?? '';
      if (c !== '_' && c !== '^') return true;
      if (used.has(c)) return false;
      used.add(c);
      i++;
      if (!scriptArgument()) return false;
    }
  };
  function expression(close: string | null): boolean {
    for (;;) {
      skip();
      if (i >= tex.length) return close === null;
      const c = tex[i]!;
      if (c === close) {
        i++;
        return true;
      }
      if (')]}'.includes(c)) return false;
      if ('+-=<>,./'.includes(c)) i++;
      else if (!term()) return false;
    }
  }
  return expression(null);
}

/** Commands the grammar reads structurally (they take arguments). */
const STRUCTURAL = ['frac', 'sqrt', 'mathrm'];
/** `\alias` → the grammar's own command with the same meaning. */
const ALIASES: Readonly<Record<string, string>> = {
  leq: 'le',
  geq: 'ge',
  neq: 'ne',
  to: 'rightarrow',
  dfrac: 'frac',
  tfrac: 'frac',
  cdotp: 'cdot',
};
/** Words a JSON parser can leave behind as `<control character>` + the rest of the word. */
const RESTORABLE: ReadonlySet<string> = new Set([
  ...V16_SYMBOLS,
  ...STRUCTURAL,
  ...Object.keys(ALIASES),
  'left',
  'right',
]);
/** The JSON escapes that eat a backslash: `\b`, `\f`, `\n`, `\r`, `\t`. */
const EATEN: Readonly<Record<string, string>> = {
  '\u0008': 'b',
  '\u000c': 'f',
  '\u000a': 'n',
  '\u000d': 'r',
  '\u0009': 't',
};
const EATEN_COMMAND = /[\u0008\u000c\u000a\u000d\u0009]([A-Za-z]+)/g;

/** A Unicode sign and the grammar's exact equivalent. */
const UNICODE_SIGNS: Readonly<Record<string, string>> = {
  '−': '-',
  '×': '\\times',
  '÷': '\\div',
  '≤': '\\le',
  '≥': '\\ge',
  '≠': '\\ne',
  '≈': '\\approx',
  '·': '\\cdot',
  '⋅': '\\cdot',
  '±': '\\pm',
  '→': '\\rightarrow',
  '⇌': '\\rightleftharpoons',
  '∞': '\\infty',
  '∠': '\\angle',
  '△': '\\triangle',
  '∥': '\\parallel',
  '⊥': '\\perp',
  π: '\\pi',
  Δ: '\\Delta',
  α: '\\alpha',
  β: '\\beta',
  θ: '\\theta',
  λ: '\\lambda',
  μ: '\\mu',
  µ: '\\mu',
  ρ: '\\rho',
  ω: '\\omega',
  Ω: '\\Omega',
  '°': '^{\\circ}',
  '²': '^{2}',
  '³': '^{3}',
};
const UNICODE_SIGN = new RegExp(`[${Object.keys(UNICODE_SIGNS).join('')}]`, 'g');
const INVISIBLE = /[​-‏‪-‮⁦-⁩﻿]/g;
const WIDE_SPACE = /[  -   　]/g;
const ARABIC_DIGIT = /[٠-٩۰-۹]/g;

export interface BoardTexNormalization {
  tex: string;
  /** The stable ids of the rewrites that changed the formula, in the order applied. */
  rules: string[];
}

/** Whether a string holds a backslash command eaten by JSON (`<form feed>rac` for `\frac`). */
export function hasEatenTexCommand(text: string): boolean {
  return [...text.matchAll(EATEN_COMMAND)].some((match) =>
    RESTORABLE.has(`${EATEN[match[0][0]!]}${match[1]}`),
  );
}

/**
 * A formula rewritten into the board grammar where the meaning cannot change. `rules` is
 * empty when nothing changed. The result is NOT checked here: the caller runs the grammar.
 */
export function normalizeBoardTexV16(raw: string): BoardTexNormalization {
  const rules: string[] = [];
  let tex = raw;
  const step = (rule: string, next: string) => {
    if (next !== tex) {
      rules.push(rule);
      tex = next;
    }
  };
  // 1. A backslash eaten by JSON: the control character plus the rest of the word is put
  //    back only when the whole word is a command the grammar knows.
  step(
    'latex.json-escape',
    tex.replace(EATEN_COMMAND, (match: string, rest: string) => {
      const word = `${EATEN[match[0]!]}${rest}`;
      return RESTORABLE.has(word) ? `\\${word}` : match;
    }),
  );
  step('latex.invisible-marks', tex.replace(INVISIBLE, ''));
  step('latex.spaces', tex.replace(WIDE_SPACE, ' '));
  // 2. Wrapping math delimiters.
  const trimmed = tex.trim();
  const wrapped =
    /^\$\$([^$]+)\$\$$/.exec(trimmed) ??
    /^\$([^$]+)\$$/.exec(trimmed) ??
    /^\\\(([\s\S]+)\\\)$/.exec(trimmed) ??
    /^\\\[([\s\S]+)\\\]$/.exec(trimmed);
  if (wrapped) step('latex.math-delimiters', wrapped[1]!);
  // 3. Unicode signs, Arabic-Indic digits and Arabic punctuation.
  step(
    'latex.unicode-signs',
    tex.replace(UNICODE_SIGN, (sign: string, offset: number, whole: string) => {
      const command = UNICODE_SIGNS[sign]!;
      const glued = /^\\[A-Za-z]+$/.test(command) && /[A-Za-z]/.test(whole[offset + 1] ?? '');
      return glued ? `${command} ` : command;
    }),
  );
  step(
    'latex.arabic-digits',
    tex.replace(ARABIC_DIGIT, (digit: string) => {
      const code = digit.charCodeAt(0);
      return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
    }),
  );
  step('latex.arabic-punctuation', tex.replace(/،/g, ',').replace(/٫/g, '.'));
  // 4. Spacing commands carry no meaning.
  step('latex.spacing-commands', tex.replace(/\\[,;:!]|\\(?:quad|qquad)(?![A-Za-z])/g, ' '));
  // 5. Aliases, then `\left` / `\right` before a bracket.
  step(
    'latex.command-aliases',
    tex.replace(
      /\\(leq|geq|neq|to|dfrac|tfrac|cdotp)(?![A-Za-z])/g,
      (_match: string, name: string) => `\\${ALIASES[name]}`,
    ),
  );
  step('latex.left-right', tex.replace(/\\(?:left|right)(?![A-Za-z])\s*(?=[()[\]|])/g, ''));
  const tidy = tex.replace(/ {2,}/g, ' ').trim();
  if (rules.length > 0) tex = tidy;
  return { tex, rules };
}

/** One short English sentence naming what the grammar refuses in `tex` (already trimmed). */
export function describeBoardTexProblemV16(tex: string): string {
  if (/<[\s\S]*>/.test(tex)) return 'The formula holds an HTML-like `<…>` span.';
  for (const match of tex.matchAll(/\\([A-Za-z]+)/g)) {
    const name = match[1]!;
    if (!V16_SYMBOLS.has(name) && !STRUCTURAL.includes(name)) {
      return `The command \\${name.slice(0, 24)} is not in the board formula grammar.`;
    }
  }
  if (/[؀-ۿ]/.test(tex)) return 'The formula holds Arabic letters; a formula is Latin only.';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(tex)) {
    return 'The formula holds a control character (a tab, a line break or an eaten backslash).';
  }
  const odd = /[^\sA-Za-z0-9+\-=<>,./()[\]{}|'_^\\%]/.exec(tex);
  if (odd) return `The character "${odd[0]}" is not in the board formula grammar.`;
  return 'The formula is not well formed: an unbalanced bracket, a repeated script or a misplaced symbol.';
}
