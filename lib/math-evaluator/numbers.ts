/**
 * Numbers of the shared deterministic evaluator (GTP DG5-WP3; DG4 prep §1.2.6 E-3 rule 5):
 * exact rationals (bigint numerator/denominator) for `+ − × ÷` and integer powers, floats
 * for `√` and `π`. Equality is exact when both sides are exact, else relative 1e-9.
 * Pure, no Node APIs: server- and client-safe.
 */

export type Num =
  | { readonly exact: true; readonly n: bigint; readonly d: bigint }
  | {
      readonly exact: false;
      readonly v: number;
    };

/** The relative tolerance of a float comparison (E-3 rule 5). */
export const FLOAT_TOLERANCE = 1e-9;
/** Integer exponents beyond this are evaluated as floats (keeps bigints small). */
const MAX_EXACT_EXPONENT = 64;

const abs = (value: bigint): bigint => (value < BigInt(0) ? -value : value);

function gcd(a: bigint, b: bigint): bigint {
  let x = abs(a);
  let y = abs(b);
  while (y !== BigInt(0)) [x, y] = [y, x % y];
  return x;
}

/** An exact rational in lowest terms with a positive denominator; null on a zero denominator. */
export function rational(n: bigint, d: bigint = BigInt(1)): Num | null {
  if (d === BigInt(0)) return null;
  const sign = d < BigInt(0) ? BigInt(-1) : BigInt(1);
  const g = gcd(n, d) || BigInt(1);
  return { exact: true, n: (sign * n) / g, d: (sign * d) / g };
}

export function float(v: number): Num | null {
  return Number.isFinite(v) ? { exact: false, v } : null;
}

/** A written decimal (`12`, `3.14`, `.5`) as an exact rational. */
export function fromDecimal(text: string): Num | null {
  const match = /^(\d*)(?:\.(\d+))?$/.exec(text);
  if (!match || (match[1] === '' && match[2] === undefined)) return null;
  const decimals = match[2] ?? '';
  return rational(BigInt((match[1] || '0') + decimals), BigInt(10) ** BigInt(decimals.length));
}

export function toNumber(value: Num): number {
  return value.exact ? Number(value.n) / Number(value.d) : value.v;
}

export const ZERO = rational(BigInt(0))!;
export const ONE = rational(BigInt(1))!;

export function add(a: Num, b: Num): Num | null {
  if (a.exact && b.exact) return rational(a.n * b.d + b.n * a.d, a.d * b.d);
  return float(toNumber(a) + toNumber(b));
}

export function negate(a: Num): Num {
  return a.exact ? { exact: true, n: -a.n, d: a.d } : { exact: false, v: -a.v };
}

export function sub(a: Num, b: Num): Num | null {
  return add(a, negate(b));
}

export function mul(a: Num, b: Num): Num | null {
  if (a.exact && b.exact) return rational(a.n * b.n, a.d * b.d);
  return float(toNumber(a) * toNumber(b));
}

/** Null on division by zero (an undefined sample, E-3 rule 4). */
export function div(a: Num, b: Num): Num | null {
  if (isZero(b)) return null;
  if (a.exact && b.exact) return rational(a.n * b.d, a.d * b.n);
  return float(toNumber(a) / toNumber(b));
}

export function isZero(a: Num): boolean {
  return a.exact ? a.n === BigInt(0) : a.v === 0;
}

/** The integer value of an exact number, or null. */
export function integerOf(a: Num): bigint | null {
  return a.exact && a.d === BigInt(1) ? a.n : null;
}

/** Null when undefined: `0^negative`, a negative base with a non-integer exponent. */
export function pow(base: Num, exponent: Num): Num | null {
  const whole = integerOf(exponent);
  if (whole !== null && base.exact && abs(whole) <= BigInt(MAX_EXACT_EXPONENT)) {
    if (whole < BigInt(0)) {
      if (base.n === BigInt(0)) return null;
      return rational(base.d ** -whole, base.n ** -whole);
    }
    return rational(base.n ** whole, base.d ** whole);
  }
  const b = toNumber(base);
  const e = toNumber(exponent);
  if (b < 0 && !Number.isInteger(e)) return null;
  if (b === 0 && e < 0) return null;
  return float(b ** e);
}

export function sqrt(a: Num): Num | null {
  const value = toNumber(a);
  return value < 0 ? null : float(Math.sqrt(value));
}

/**
 * GTP fix-plan V1.1 C4: an exact rational rounded to `places` decimals, half away from zero
 * (school rounding), still exact. Null for a float (no exact rounding exists).
 */
export function roundExact(a: Num, places: number): Num | null {
  if (!a.exact || !Number.isInteger(places) || places < 0) return null;
  const scale = BigInt(10) ** BigInt(places);
  const scaled = a.n * scale;
  let whole = scaled / a.d;
  const rest = abs(scaled % a.d);
  if (rest * BigInt(2) >= a.d) whole += scaled < BigInt(0) ? BigInt(-1) : BigInt(1);
  return rational(whole, scale);
}

/** Exact equality for two rationals, else relative {@link FLOAT_TOLERANCE}. */
export function equal(a: Num, b: Num): boolean {
  if (a.exact && b.exact) return a.n === b.n && a.d === b.d;
  const x = toNumber(a);
  const y = toNumber(b);
  return Math.abs(x - y) <= FLOAT_TOLERANCE * Math.max(1, Math.abs(x), Math.abs(y));
}
