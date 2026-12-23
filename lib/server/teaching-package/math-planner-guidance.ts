/**
 * Which content-specific blocks of the mathematics Planner V3 System message a lesson gets.
 *
 * The approved lesson metadata may carry `mathGuidance` on a Content Unit: a closed `status`
 * and a closed list of tags (proposal D-7; the backend does not send it yet). This module
 * joins the tags of the lesson's own units. A unit that says nothing usable is never read as
 * "nothing applies": the lesson then keeps every block, so an existing untagged lesson plans
 * with the whole guidance. Pure: the order of the units changes nothing and no unit is
 * changed.
 *
 * An answer can leave a block out only when it is proved to be about the unit as it is now.
 * The two proposed fields do not say which revision they were made for, so on their own they
 * confirm tags and never an absence. The proof is the optional `revision` of
 * {@link MathGuidanceRevision}, compared with what the same export says about the unit. That
 * field is a proposal to the backend owner. Until it is sent, every lesson keeps every block.
 */
import { createHash } from 'node:crypto';

import {
  MATH_PLANNER_CORE_FLAGS,
  MATH_PLANNER_GUIDANCE_FLAGS,
  type MathPlannerGuidance,
  type MathPlannerGuidanceFlag,
} from '@openmaic/generation';

import { canonicalJson } from '@/lib/server/tutor/canonical-json';

export type MathGuidanceStatus = 'matched' | 'none' | 'unknown';

/**
 * PROPOSED wire field `mathGuidance.revision`: which approved unit the answer was made for.
 * All four values are needed. The ids name the frozen snapshot, figures included, and the
 * digest shows that the text the classifier read is the text of this export.
 */
export interface MathGuidanceRevision {
  contentUnitId: string;
  contentRevisionId: string;
  approvedSnapshotId: string;
  /** Lowercase SHA-256 of the unit's exported `normalizedText`, UTF-8, byte for byte. */
  normalizedTextSha256: string;
}

/** The metadata's answer about one Content Unit. */
export interface MathGuidance {
  status: MathGuidanceStatus;
  tags: MathPlannerGuidanceFlag[];
  revision?: MathGuidanceRevision;
}

/** What the export itself says about a unit. Never read from `mathGuidance`. */
export interface MathGuidanceSource {
  contentRevisionId: string | null;
  approvedSnapshotId: string | null;
  /** The exported text, not the text the planner's source prints. */
  normalizedText: string | null;
}

export interface MathGuidanceUnit {
  id: string;
  /** The optional lesson metadata, as received. */
  mathGuidance?: unknown;
  /** {@link mathGuidanceSourcesOf}. Without it no answer can be proved current. */
  guidanceSource?: MathGuidanceSource;
  /** The unit's text, pinned when there is no `guidanceSource`. */
  text?: string;
}

/**
 * Why a unit cannot prove an absence.
 * - `missing`: no answer. `invalid`: not the closed shape, so no tag of it is used.
 * - `unknown`: the metadata itself is unsure.
 * - `unbound`: a well-formed answer that does not show which revision it was made for.
 * - `stale`: it was made for another revision of the unit.
 * - `duplicate`: the unit is listed twice, so neither entry shows what the unit is.
 * The confirmed tags of the last four are kept.
 */
export type MathGuidanceGap = 'missing' | 'invalid' | 'unknown' | 'unbound' | 'stale' | 'duplicate';

/** What one unit's part of the selection was read from. Digests and ids, never text. */
export interface MathGuidanceEvidence {
  unitId: string;
  /** SHA-256 of the unit's text, or null when it had none. */
  text: string | null;
  /** SHA-256 of the raw `mathGuidance`, or null when it was absent. */
  metadata: string | null;
  revision: { contentRevisionId: string | null; approvedSnapshotId: string | null };
}

/** What is retained about the selection: ids, tags, codes and digests, never lesson text. */
export interface MathGuidanceRecord {
  /** `classified`: every unit is proved. `fallback`: at least one is not, so every block is on. */
  basis: 'classified' | 'fallback';
  /** Tags the metadata confirmed, in the message's printed order. */
  knownTags: MathPlannerGuidanceFlag[];
  /** Units with no usable answer, sorted, with the reason. */
  uncertainUnits: Array<{ unitId: string; reason: MathGuidanceGap }>;
  /** Every unit is known and none needs a core block, so all seven are kept. */
  coreSafeguard?: true;
  /** What was judged, sorted by unit. A resume compares it before it reuses the selection. */
  evidence: MathGuidanceEvidence[];
  /** The lesson's evidence was not what an earlier run of this plan had pinned. */
  evidenceChanged?: true;
}

export interface MathGuidanceSelection {
  guidance: MathPlannerGuidance;
  record: MathGuidanceRecord;
}

const FLAGS: ReadonlySet<string> = new Set(MATH_PLANNER_GUIDANCE_FLAGS);
const CORE: ReadonlySet<string> = new Set(MATH_PLANNER_CORE_FLAGS);
const REVISION_IDS = ['contentUnitId', 'contentRevisionId', 'approvedSnapshotId'] as const;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_ID_LENGTH = 200;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Known tags, each once, in the printed order. Null for any other list. */
function tagsOf(value: unknown): MathPlannerGuidanceFlag[] | null {
  if (!Array.isArray(value) || new Set(value).size !== value.length) return null;
  if (!value.every((tag) => typeof tag === 'string' && FLAGS.has(tag))) return null;
  return MATH_PLANNER_GUIDANCE_FLAGS.filter((flag) => value.includes(flag));
}

function revisionOf(value: unknown): MathGuidanceRevision | null {
  if (!isRecord(value) || Object.keys(value).length !== REVISION_IDS.length + 1) return null;
  const { normalizedTextSha256: digest } = value;
  if (typeof digest !== 'string' || !SHA256.test(digest)) return null;
  const named = REVISION_IDS.every((key) => {
    const id = value[key];
    return typeof id === 'string' && id.trim() !== '' && id.length <= MAX_ID_LENGTH;
  });
  return named ? (value as unknown as MathGuidanceRevision) : null;
}

/**
 * The closed wire shape, or null for anything else. A tag twice in one answer breaks the
 * proposed schema, so the whole answer is unusable. The same tag on two units is ordinary.
 */
export function parseMathGuidance(raw: unknown): MathGuidance | null {
  if (!isRecord(raw)) return null;
  const { status, tags: list, revision: claimed, ...extra } = raw;
  const tags = tagsOf(list);
  if (!tags || Object.keys(extra).length > 0) return null;
  const revision = 'revision' in raw ? revisionOf(claimed) : undefined;
  if (revision === null) return null;
  const complete =
    status === 'matched'
      ? tags.length > 0
      : status === 'none'
        ? tags.length === 0
        : status === 'unknown';
  return complete
    ? { status: status as MathGuidanceStatus, tags, ...(revision && { revision }) }
    : null;
}

/** What the export says about each unit, to compare an answer's `revision` with. */
export function mathGuidanceSourcesOf(manifest: {
  contentRevisionId?: string;
  contentUnits: ReadonlyArray<{
    id: string;
    approvedSnapshotId?: string;
    normalizedText?: string;
  }>;
}): Map<string, MathGuidanceSource> {
  return new Map(
    manifest.contentUnits.map((unit) => [
      String(unit.id),
      {
        contentRevisionId: manifest.contentRevisionId ?? null,
        approvedSnapshotId: unit.approvedSnapshotId ?? null,
        normalizedText: unit.normalizedText ?? null,
      },
    ]),
  );
}

/** Why this answer cannot leave a block out, or null when it can. */
function gapOf(unit: MathGuidanceUnit, answer: MathGuidance): MathGuidanceGap | null {
  if (answer.status === 'unknown') return 'unknown';
  const { revision } = answer;
  const source = unit.guidanceSource;
  if (
    !revision ||
    !source?.contentRevisionId ||
    !source.approvedSnapshotId ||
    source.normalizedText === null
  ) {
    return 'unbound';
  }
  return revision.contentUnitId === unit.id &&
    revision.contentRevisionId === source.contentRevisionId &&
    revision.approvedSnapshotId === source.approvedSnapshotId &&
    revision.normalizedTextSha256 === sha256(source.normalizedText)
    ? null
    : 'stale';
}

function evidenceOf(units: readonly MathGuidanceUnit[]): MathGuidanceEvidence[] {
  return units
    .map(({ id, mathGuidance, guidanceSource, text }) => {
      const judged = guidanceSource?.normalizedText ?? text ?? null;
      return {
        unitId: id,
        text: judged === null ? null : sha256(judged),
        metadata:
          mathGuidance === undefined || mathGuidance === null
            ? null
            : // Through JSON first: a number too large for JSON must not stop the lesson.
              sha256(canonicalJson(JSON.parse(JSON.stringify(mathGuidance)))),
        revision: {
          contentRevisionId: guidanceSource?.contentRevisionId ?? null,
          approvedSnapshotId: guidanceSource?.approvedSnapshotId ?? null,
        },
      };
    })
    .sort((a, b) => byText(a.unitId, b.unitId));
}

/** The blocks a retained selection turns on. Nothing else decides them. */
function guidanceOf(record: MathGuidanceRecord): MathPlannerGuidance {
  const known: ReadonlySet<string> = new Set(record.knownTags);
  return Object.fromEntries(
    MATH_PLANNER_GUIDANCE_FLAGS.map((flag) => [
      flag,
      record.basis === 'fallback' ||
        known.has(flag) ||
        (record.coreSafeguard === true && CORE.has(flag)),
    ]),
  ) as MathPlannerGuidance;
}

function selectionOf(
  known: ReadonlySet<MathPlannerGuidanceFlag>,
  fallback: boolean,
  /** The seven core blocks were already kept once for this plan. */
  keptCore: boolean,
  rest: Pick<MathGuidanceRecord, 'uncertainUnits' | 'evidence' | 'evidenceChanged'>,
): MathGuidanceSelection {
  const wholeCore = keptCore || !MATH_PLANNER_CORE_FLAGS.some((flag) => known.has(flag));
  const record: MathGuidanceRecord = {
    basis: fallback ? 'fallback' : 'classified',
    knownTags: MATH_PLANNER_GUIDANCE_FLAGS.filter((flag) => known.has(flag)),
    ...(!fallback && wholeCore ? { coreSafeguard: true as const } : {}),
    ...rest,
  };
  return { guidance: guidanceOf(record), record };
}

export function selectMathGuidance(units: readonly MathGuidanceUnit[]): MathGuidanceSelection {
  const known = new Set<MathPlannerGuidanceFlag>();
  const uncertain = new Map<string, MathGuidanceGap>();
  const seen = new Set<string>();
  for (const unit of units) {
    const absent = unit.mathGuidance === undefined || unit.mathGuidance === null;
    const answer = absent ? null : parseMathGuidance(unit.mathGuidance);
    answer?.tags.forEach((tag) => known.add(tag));
    const found = answer ? gapOf(unit, answer) : absent ? 'missing' : 'invalid';
    const gap = seen.has(unit.id) ? 'duplicate' : found;
    seen.add(unit.id);
    if (gap) uncertain.set(unit.id, gap);
  }
  // What an unproved unit needs cannot be bounded from here, so it may need any block.
  return selectionOf(known, units.length === 0 || uncertain.size > 0, false, {
    uncertainUnits: [...uncertain]
      .map(([unitId, reason]) => ({ unitId, reason }))
      .sort((a, b) => byText(a.unitId, b.unitId)),
    evidence: evidenceOf(units),
  });
}

/** The retained selection, or null when the stored value is not one this module wrote. */
function pinnedRecord(value: unknown): MathGuidanceRecord | null {
  if (!isRecord(value) || !tagsOf(value.knownTags)) return null;
  if (value.basis !== 'classified' && value.basis !== 'fallback') return null;
  if (!Array.isArray(value.uncertainUnits) || !Array.isArray(value.evidence)) return null;
  // A selection that left blocks out has proved every unit it read.
  if (
    value.basis === 'classified' &&
    (value.uncertainUnits.length > 0 || value.evidence.length === 0)
  ) {
    return null;
  }
  return value.evidence.every(
    (entry) => isRecord(entry) && typeof entry.unitId === 'string' && isRecord(entry.revision),
  )
    ? (value as unknown as MathGuidanceRecord)
    : null;
}

const sameEvidence = (a: readonly MathGuidanceEvidence[], b: readonly MathGuidanceEvidence[]) =>
  a.length === b.length &&
  a.every((entry, index) => {
    const other = b[index]!;
    return (
      entry.unitId === other.unitId &&
      entry.text === other.text &&
      entry.metadata === other.metadata &&
      entry.revision.contentRevisionId === other.revision.contentRevisionId &&
      entry.revision.approvedSnapshotId === other.revision.approvedSnapshotId
    );
  });

/** Whether a retained selection was read from exactly what these units say now. */
export function guidanceStillCurrent(
  record: unknown,
  units: readonly Pick<MathGuidanceUnit, 'id' | 'mathGuidance' | 'guidanceSource' | 'text'>[],
): boolean {
  const pinned = pinnedRecord(record);
  return pinned !== null && sameEvidence(pinned.evidence, evidenceOf(units));
}

/**
 * The selection of a run that takes over an earlier one: `retained` is what the attempt row
 * holds, `current` what the lesson gives today ({@link selectMathGuidance}).
 *
 * - Nothing retained: today's selection. This is the attempt's first plan.
 * - The same evidence: the retained selection, unchanged.
 * - Other evidence: never fewer blocks than the attempt started with. What was confirmed then
 *   stays, what is confirmed now is added, and a fallback on either side is a fallback. A
 *   retained value that cannot be read says nothing about what was left out: a fallback too.
 */
export function continueMathGuidance(
  retained: unknown,
  current: MathGuidanceSelection,
): MathGuidanceSelection {
  if (retained === undefined || retained === null) return current;
  const pinned = pinnedRecord(retained);
  const { basis, knownTags, uncertainUnits, evidence } = current.record;
  if (pinned && sameEvidence(pinned.evidence, evidence)) {
    return { guidance: guidanceOf(pinned), record: pinned };
  }
  return selectionOf(
    new Set([...(pinned?.knownTags ?? []), ...knownTags]),
    !pinned || pinned.basis === 'fallback' || basis === 'fallback',
    pinned?.coreSafeguard === true,
    { uncertainUnits, evidence, evidenceChanged: true },
  );
}

/** {@link continueMathGuidance} from the units themselves. */
export function restoreMathGuidance(
  record: unknown,
  units: readonly MathGuidanceUnit[],
): MathGuidanceSelection {
  return continueMathGuidance(record, selectMathGuidance(units));
}
