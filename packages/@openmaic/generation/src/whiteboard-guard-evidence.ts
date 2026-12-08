/**
 * JSON-safe evidence for the g5.v16 lecture board guard (owner, 7 Dec 2026: math 214 lost
 * three boards to `WB_GUARD_PROJECTION` with nothing recorded, and one `NaN` in a stored
 * board failed the whole lesson).
 *
 * Everything here is pure. A value that leaves these helpers survives
 * `JSON.parse(JSON.stringify(value))` unchanged: finite numbers only (a non-finite number
 * becomes the string `"NaN"`, `"Infinity"` or `"-Infinity"`), strings cut to 500
 * characters, arrays and objects capped, no functions, symbols or `undefined`.
 */

const MAX_STRING = 500;
const MAX_ARRAY = 24;
const MAX_KEYS = 32;
const MAX_DEPTH = 4;

function safeValue(value: unknown, depth: number): unknown {
  if (value === null) return null;
  if (typeof value === 'string')
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value).slice(0, MAX_STRING);
  if (typeof value !== 'object') return undefined;
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((entry) => {
      const safe = safeValue(entry, depth + 1);
      return safe === undefined ? null : safe;
    });
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
    const safe = safeValue(entry, depth + 1);
    if (safe !== undefined) out[key.slice(0, 64)] = safe;
  }
  return out;
}

/** A JSON-safe copy of an object's own fields, minus `omit`. */
export function jsonSafeRecord(
  value: unknown,
  omit: readonly string[] = [],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const fields: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!omit.includes(key)) fields[key] = entry;
  }
  return safeValue(fields, 0) as Record<string, unknown>;
}

/** Whether a value holds a non-finite number anywhere (arrays and plain objects walked). */
export function hasNonFiniteNumber(value: unknown, depth = 0): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (typeof value !== 'object' || value === null || depth > 8) return false;
  const entries = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
  return entries.some((entry) => hasNonFiniteNumber(entry, depth + 1));
}
