/**
 * JSON-safe copies for stored board evidence (owner, 7 Dec 2026: one `NaN` in
 * `visualValidation.board.removed` made storage refuse a whole lesson).
 *
 * Everything the board screen stores (a removed action, an original, a correction) goes
 * through {@link jsonSafe}. The result always passes the storage layer's plain-JSON check
 * (`@openmaic/storage` `assertJsonValue`) and Postgres `jsonb`:
 * - a non-finite number becomes its name as a string (`"NaN"`, `"Infinity"`,
 *   `"-Infinity"`), so the evidence still shows what the value was; `-0` becomes `0`;
 * - `undefined`, functions and symbols are dropped (`null` inside an array);
 * - a string loses U+0000 and unpaired surrogates and is cut to 500 code points;
 * - arrays and objects are capped (64 entries) and nesting stops at depth 6;
 * - anything that is not a plain object or array is read by its own enumerable fields.
 *
 * Pure; never throws.
 */
const MAX_STRING = 500;
const MAX_ENTRIES = 64;
const MAX_DEPTH = 6;
const MAX_KEY = 64;

function safeString(value: string, limit: number): string {
  let out = '';
  let count = 0;
  for (const char of value) {
    if (count >= limit) break;
    const code = char.codePointAt(0)!;
    // `for…of` yields a lone surrogate as its own one-unit string.
    if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) continue;
    out += char;
    count += 1;
  }
  return out;
}

function safe(value: unknown, depth: number): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
      return safeString(value, MAX_STRING);
    case 'number':
      if (!Number.isFinite(value)) return String(value);
      return Object.is(value, -0) ? 0 : value;
    case 'boolean':
      return value;
    case 'bigint':
      return safeString(String(value), MAX_STRING);
    case 'object':
      break;
    default:
      return undefined;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : 'Invalid Date';
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return [];
    const out: unknown[] = [];
    for (let index = 0; index < Math.min(value.length, MAX_ENTRIES); index += 1) {
      const entry = safe(value[index], depth + 1);
      out.push(entry === undefined ? null : entry);
    }
    return out;
  }
  if (depth >= MAX_DEPTH) return {};
  const out: Record<string, unknown> = {};
  let kept = 0;
  let keys: string[] = [];
  try {
    keys = Object.keys(value as object);
  } catch {
    return {};
  }
  for (const key of keys) {
    if (kept >= MAX_ENTRIES) break;
    let entry: unknown;
    try {
      entry = safe((value as Record<string, unknown>)[key], depth + 1);
    } catch {
      continue;
    }
    if (entry === undefined) continue;
    const safeKey = safeString(key, MAX_KEY);
    if (safeKey === '' || safeKey === '__proto__') continue;
    out[safeKey] = entry;
    kept += 1;
  }
  return out;
}

/** A JSON-safe deep copy of `value` (`null` for a value JSON cannot hold at the top). */
export function jsonSafe(value: unknown): unknown {
  const out = safe(value, 0);
  return out === undefined ? null : out;
}

/** {@link jsonSafe} for a record: a non-object gives `{}`. */
export function jsonSafeRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return safe(value, 0) as Record<string, unknown>;
}
