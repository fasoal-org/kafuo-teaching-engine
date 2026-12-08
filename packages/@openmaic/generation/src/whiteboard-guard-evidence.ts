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

/**
 * The routine codes of the guard's evidence (vertical expandable whiteboard plan v1.4 §4.5,
 * the table of the two classes): corrections that are the layout engine and the playback
 * timing doing their job. Every other code is not routine.
 *
 * The validation screen holds the list that decides a slide's status. The guard holds the
 * same list only to order its capped details, so a difference between the two could change
 * which details are listed and never the status.
 */
const ROUTINE_CODES: ReadonlySet<string> = new Set([
  'WB_LAYOUT_REFLOW',
  'WB_LAYOUT_GROUP_MOVE',
  'WB_GROUP_FALLBACK',
  'WB_REFER_ANCHOR_DROPPED',
  'WB_CAMERA_TARGET_OVERSIZED',
]);
export const isRoutineBoardGuardCode = (code: string): boolean =>
  ROUTINE_CODES.has(code) || code.startsWith('WB_FORMATION_');

type GuardOutcome = 'corrected' | 'dropped' | 'board-removed';
const OUTCOME_RANK: Readonly<Record<GuardOutcome, number>> = {
  corrected: 0,
  dropped: 1,
  'board-removed': 2,
};

/** One code of the guard's evidence summary, counted before the detail list is capped. */
export interface BoardGuardSummaryEntry {
  code: string;
  /** How many findings of this code the guard recorded, listed as a detail or not. */
  count: number;
  /** The rules seen under this code. */
  rules: string[];
  /** The first minted ids concerned. */
  elementIds: string[];
  /** The strongest outcome among them. */
  outcome: GuardOutcome;
}

/** A finding that is counted and never listed (a drawing the Writer left without a group). */
export interface BoardGuardCount {
  code: string;
  rule: string;
  count: number;
  elementIds: readonly string[];
}

/** How many minted ids a summary entry names. A storage limit: the count is never cut. */
const MAX_SUMMARY_IDS = 8;

/**
 * The evidence summary: one entry for each code, in the order the codes were first seen,
 * with an exact count. It is built from every detail, before any cap, plus the findings
 * that are only counted.
 */
export function summarizeBoardGuardEvidence(
  details: readonly { code: string; rule: string; outcome: GuardOutcome; mintedId?: string }[],
  counted: readonly BoardGuardCount[] = [],
): BoardGuardSummaryEntry[] {
  const entries = new Map<string, BoardGuardSummaryEntry>();
  const entryOf = (code: string): BoardGuardSummaryEntry => {
    let entry = entries.get(code);
    if (!entry) {
      entry = { code, count: 0, rules: [], elementIds: [], outcome: 'corrected' };
      entries.set(code, entry);
    }
    return entry;
  };
  const note = (entry: BoardGuardSummaryEntry, rule: string, ids: readonly string[]): void => {
    if (!entry.rules.includes(rule)) entry.rules.push(rule);
    for (const id of ids) {
      if (entry.elementIds.length >= MAX_SUMMARY_IDS) break;
      if (!entry.elementIds.includes(id)) entry.elementIds.push(id);
    }
  };
  for (const detail of details) {
    const entry = entryOf(detail.code);
    entry.count += 1;
    note(entry, detail.rule, detail.mintedId ? [detail.mintedId] : []);
    if (OUTCOME_RANK[detail.outcome] > OUTCOME_RANK[entry.outcome]) entry.outcome = detail.outcome;
  }
  for (const item of counted) {
    if (!(item.count > 0)) continue;
    const entry = entryOf(item.code);
    entry.count += item.count;
    note(entry, item.rule, item.elementIds);
  }
  return [...entries.values()];
}

/**
 * The details as they are listed: those that are not routine first, then the routine ones,
 * each class in the order recorded, and at most `max` in all. A detail past the limit is
 * counted in the summary and not listed.
 */
export function listBoardGuardDetails<T extends { code: string }>(
  details: readonly T[],
  max: number,
): T[] {
  return [
    ...details.filter((detail) => !isRoutineBoardGuardCode(detail.code)),
    ...details.filter((detail) => isRoutineBoardGuardCode(detail.code)),
  ].slice(0, max);
}

/** Whether a value holds a non-finite number anywhere (arrays and plain objects walked). */
export function hasNonFiniteNumber(value: unknown, depth = 0): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (typeof value !== 'object' || value === null || depth > 8) return false;
  const entries = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
  return entries.some((entry) => hasNonFiniteNumber(entry, depth + 1));
}
