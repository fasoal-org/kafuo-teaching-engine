/**
 * The board TeX grammar (DG4 prep §1.2.6 E-2), COPIED — not imported — from the TE-J
 * lecture-board guard (`packages/@openmaic/generation/src/whiteboard-phase-guard.ts`
 * `TEX_SYMBOLS` :43-50 and `isBoardTex` :106-187 at TE-J `8b9496b7`), because that guard
 * exists only on TE-J. Keep the two byte-equivalent in behaviour; at the DEC-11 landing the
 * guard may import this copy instead.
 *
 * Atoms: a digit run, one Latin letter, a balanced `( )`, `[ ]` or `{ }` group, an
 * allowlisted command; the operators `+ - = < > , . /`; at most one `_` and one `^` per
 * atom; `\frac{A}{B}`, `\sqrt{A}` and `\mathrm{…}`. Everything else is rejected, Arabic
 * letters included.
 */

export const TEX_SYMBOLS: ReadonlySet<string> = new Set(
  [
    'times div cdot pm le ge ne approx rightarrow % circ pi',
    'rightleftharpoons Delta alpha beta theta lambda mu rho omega Omega',
  ]
    .join(' ')
    .split(' '),
);

export function isBoardTex(tex: string): boolean {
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
    if (c !== '\\') return false;
    const name = command();
    if (name === null) return false;
    if (TEX_SYMBOLS.has(name)) return true;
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
    if (c === '\\') return TEX_SYMBOLS.has(command() ?? '');
    if (!/[0-9A-Za-z]/.test(c)) return false;
    i++;
    return !(/[0-9]/.test(c) && /[0-9]/.test(tex[i] ?? ''));
  };
  const term = (): boolean => {
    if (!atom()) return false;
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
