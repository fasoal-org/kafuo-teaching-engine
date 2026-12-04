/**
 * DG4-WP1 V1a / V1b (GTP; DG4 TE-J prep §1.2 table, §1.2.1, D4-9).
 *
 * - **V1a slide LaTeX strict parse:** KaTeX with `throwOnError: true` in a VALIDATION pass
 *   only — the render path keeps `throwOnError: false`. Run twice: `strict: 'ignore'`
 *   first (a throw is `TEX_PARSE_ERROR`), then `strict: 'error'` (a throw is `TEX_STRICT`,
 *   e.g. Arabic letters in math mode). Slide elements are flagged, never stripped.
 * - **V1b board TeX completeness:** for a WHOLE board line only (never a formation prefix):
 *   an empty `{}` argument of `\frac`/`\sqrt`/`_`/`^`, a trailing binary operator or
 *   relation, or a doubled relation (`==`). The grammar and KaTeX both accept these (G-3).
 *
 * Pure; unwired on staging.
 */
import katex from 'katex';

export type SlideLatexCode = 'TEX_PARSE_ERROR' | 'TEX_STRICT';

/** V1a for one LaTeX string: null when it parses strictly. */
export function strictTexError(latex: string): SlideLatexCode | null {
  const render = (strict: 'ignore' | 'error'): boolean => {
    try {
      katex.renderToString(latex, {
        throwOnError: true,
        strict,
        displayMode: true,
        output: 'html',
      });
      return true;
    } catch {
      return false;
    }
  };
  if (!render('ignore')) return 'TEX_PARSE_ERROR';
  return render('error') ? null : 'TEX_STRICT';
}

export interface SlideLatexResult {
  verdict: 'pass' | 'flag';
  findings: { code: SlideLatexCode; elementIds: string[] }[];
}

/** V1a over a slide's elements: every `latex` element with its `latex` string. */
export function validateSlideLatex(
  elements: readonly { id?: unknown; type?: unknown; latex?: unknown }[],
): SlideLatexResult {
  const byCode = new Map<SlideLatexCode, string[]>();
  for (const element of elements) {
    if (element.type !== 'latex' || typeof element.latex !== 'string') continue;
    const code = strictTexError(element.latex);
    if (!code) continue;
    byCode.set(code, [...(byCode.get(code) ?? []), String(element.id ?? '')]);
  }
  const findings = [...byCode].map(([code, elementIds]) => ({ code, elementIds }));
  return { verdict: findings.length > 0 ? 'flag' : 'pass', findings };
}

/** The content of the `{…}` group opening at `open`, or null when unbalanced. */
function groupAt(tex: string, open: number): { inner: string; end: number } | null {
  if (tex[open] !== '{') return null;
  let depth = 0;
  for (let i = open; i < tex.length; i += 1) {
    if (tex[i] === '{') depth += 1;
    else if (tex[i] === '}') {
      depth -= 1;
      if (depth === 0) return { inner: tex.slice(open + 1, i), end: i + 1 };
    }
  }
  return null;
}

const skipSpaces = (tex: string, at: number): number => {
  let i = at;
  while (tex[i] === ' ') i += 1;
  return i;
};

const TRAILING_OPERATOR =
  /(?:[+\-=<>,./]|\\(?:times|div|cdot|pm|le|ge|ne|approx|rightarrow|rightleftharpoons))\s*$/;

/** V1b: whether a whole board TeX line is incomplete. */
export function isIncompleteBoardTex(latex: string): boolean {
  const tex = latex.trim();
  if (tex === '' || TRAILING_OPERATOR.test(tex) || /=\s*=/.test(tex)) return true;
  // An empty script argument: `x_{}`, `x^{ }`.
  if (/[_^]\s*\{\s*\}/.test(tex)) return true;
  // An empty `\frac` / `\sqrt` argument, nested groups included.
  for (const match of tex.matchAll(/\\(frac|sqrt)(?![A-Za-z])/g)) {
    let at = skipSpaces(tex, match.index + match[0].length);
    const count = match[1] === 'frac' ? 2 : 1;
    for (let k = 0; k < count; k += 1) {
      const group = groupAt(tex, at);
      if (!group || group.inner.trim() === '') return true;
      at = skipSpaces(tex, group.end);
    }
  }
  return false;
}
