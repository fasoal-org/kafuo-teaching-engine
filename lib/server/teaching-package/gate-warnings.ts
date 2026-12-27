/**
 * Warnings a person may accept instead of fix (warning acceptance design, 28 Nov 2026).
 *
 * Owner, 28 Nov 2026: the code does not have the last word. When an automatic check finds
 * a problem it cannot fix, Submit or Approve does not simply refuse: it names the problem
 * as a **warning** and lets a person decide — fix it with one button, or «سيبها كده» with a
 * reason. The acceptance is recorded in Kafuo's backend, shown to the human reviewer before
 * Approve, and kept in the audit trail.
 *
 * Who decides what:
 * - Kafuo's backend keeps the decision record (who, when, why, the scope and its digest);
 * - this module alone says whether an acceptance is still **in force**. It computes the
 *   warnings and the digests of what they are about. An acceptance covers a warning while
 *   the code, the scope (the slides or units, whatever their order) and the scope's digest
 *   are the same. When the scope changes nothing matches, the acceptance stops counting
 *   and the warning is refused again. Nothing is deleted.
 *
 * ONE rule for every gate. `resolveGateWarnings` is the pure match; `gate-warning-sources.ts`
 * runs a gate's sources through it, and `submitForReview`, `submitBlockers` and `approve`
 * all go through that, so the refusal and the blocker list can never disagree.
 *
 * The digests are the package reviewer's own (`package-review-input.ts`), so an acceptance
 * lasts exactly as long as the reviewed content does:
 * - `slideScopeDigest`: each slide's content (`sceneEditDigest`: any change but pure
 *   geometry), for a warning about slides;
 * - `reviewScopeDigest` / `slideReviewScopeDigest`: the review input (`reviewInputDigest`,
 *   which follows slide order, or `slideInputDigest`), for a warning about what the
 *   reviewer read;
 * - `unitScopeDigest`: the book units, for a warning about units.
 *
 * Nothing here is paid, written or locked: every function is a read of what it is given.
 */
import { createHash } from 'node:crypto';

import {
  canonicalJson,
  reviewInputDigest,
  sceneEditDigest,
  slideInputDigest,
} from '@/lib/server/teaching-package/package-review-input';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { AppScene } from '@/lib/types/stage';

/** The gate a warning blocks. */
export type WarningGate = 'submit' | 'approve';
export type WarningScopeKind = 'slides' | 'units' | 'review';
/** Who may accept a warning. Kafuo's backend requires the role's own capability. */
export type WarningAccepterRole = 'teacher' | 'reviewer' | 'content_reviewer';

export interface WarningScope {
  kind: WarningScopeKind;
  sceneIds: string[];
  unitIds: string[];
  /** The digest of the scope's content when the warning was raised. */
  digest: string;
  /**
   * What tells apart two warnings about the same slides or units (two findings on one
   * slide). Absent for most warnings; part of the scope's identity when present.
   */
  key?: string;
}

export interface WarningFixAction {
  /** Stable inside its warning; what the admin runs when the person presses the button. */
  id: string;
  /** What kind of fix it is. The admin labels each kind it knows and shows no other. */
  kind: string;
  /** The fix overwrites what a teacher wrote by hand: the admin asks first. */
  confirmOverwrite?: boolean;
}

/** A slide or a unit as a warning names it, for display: never a bare id on screen. */
export interface WarningScene {
  id: string;
  /** 1-based place in the package. */
  position: number;
  title: string | null;
}
export interface WarningUnit {
  id: string;
  title: string | null;
}

/**
 * A warning as a source raises it. Every field but `params`, `scenes`, `units` and
 * `fixActions` is required: Kafuo's backend refuses a resolve answer without it, rather
 * than let a person waive a warning that does not say who may or why.
 */
export interface GateWarning {
  /** The kind of problem, e.g. `SLIDE_OUT_OF_BOOK_ORDER`. */
  code: string;
  gate: WarningGate;
  scope: WarningScope;
  /** The admin's copy key; Arabic and English live there, keyed by this. */
  messageKey: string;
  /** The English sentence, the fallback when the admin has no copy for the key. */
  message: string;
  /** What the copy interpolates. Scalars only. */
  params?: Record<string, unknown>;
  /** Every slide the warning names, for display. */
  scenes?: WarningScene[];
  /** Every unit the warning names, for display. */
  units?: WarningUnit[];
  fixActions?: WarningFixAction[];
  accepterRole: WarningAccepterRole;
  reasonRequired: boolean;
}

/**
 * What Kafuo's backend sends back: one recorded decision, by its identity. The role it
 * was accepted as travels with it, so an acceptance made as a teacher never covers a
 * warning the owner reserved for the reviewer.
 */
export interface WarningAcceptanceRef {
  acceptanceId: string;
  code: string;
  accepterRole: WarningAccepterRole;
  scope: WarningScope;
}

/** A current warning, and the recorded decision that covers it, if any. */
export type ResolvedWarning = GateWarning & { accepted: boolean; acceptanceId: string | null };

const SCOPE_KINDS: readonly string[] = ['slides', 'units', 'review'];
const ACCEPTER_ROLES: readonly string[] = ['teacher', 'reviewer', 'content_reviewer'];

/** The most acceptances a transition carries; Kafuo's backend sends the newest this many. */
export const MAX_ACCEPTED_WARNINGS = 200;
const ID_MAX_LENGTH = 128;
const DIGEST_MAX_LENGTH = 64;
const KEY_MAX_LENGTH = 128;

// ------------------------------------------------------------------ scope digests

function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('base64url').slice(0, 22);
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// A different figure, source unit, teaching block or slide edit needs a new decision.
export function boardSourceDigest(scene: AppScene, evidence: unknown): string {
  return digestOf([scene.id, sceneEditDigest(scene), evidence]);
}

/** A `slides` scope: each slide's content except its geometry, in id order. */
export function slideScopeDigest(scenes: readonly AppScene[]): string {
  return digestOf([...scenes].sort(byId).map((scene) => [scene.id, sceneEditDigest(scene)]));
}

/**
 * A `slides` scope of the board render warning: the digest of the board input that was
 * checked (`boardValidationInputDigest`, `lecture-board-validation-screen.ts`) combined
 * with the findings the warning names, each by its code and its sorted ids, the list
 * sorted. An acceptance therefore covers exactly the findings it named on exactly the board
 * it was given for: a change of either asks again.
 */
export function boardRenderScopeDigest(
  inputDigest: string,
  findings: readonly { code: string; elementIds: readonly string[] }[],
): string {
  const named = findings
    .map((finding) => canonicalJson([finding.code, [...finding.elementIds].sort()]))
    .sort();
  return digestOf({ input: inputDigest, findings: named });
}

/**
 * A `review` scope of several slides: the review input of exactly these slides, in slide
 * order. A reorder, an edit or a deletion among them changes it.
 */
export function reviewScopeDigest(scenes: readonly AppScene[]): string {
  return reviewInputDigest(scenes);
}

/** A `review` scope of one slide: that slide's review input. */
export function slideReviewScopeDigest(scene: AppScene): string {
  return slideInputDigest(scene);
}

/** A `units` scope: the book units themselves, in id order. */
export function unitScopeDigest(unitIds: readonly string[]): string {
  return digestOf([...unitIds].sort());
}

// ------------------------------------------------------------------ the rule

/**
 * The same kind, the same slides or units whatever the order they are named in, and the
 * same key: two findings on one slide are two scopes.
 */
export function scopeMatches(left: WarningScope, right: WarningScope): boolean {
  return (
    left.kind === right.kind &&
    canonicalJson([...left.sceneIds].sort()) === canonicalJson([...right.sceneIds].sort()) &&
    canonicalJson([...left.unitIds].sort()) === canonicalJson([...right.unitIds].sort()) &&
    (left.key ?? '') === (right.key ?? '')
  );
}

/**
 * An acceptance covers a warning while the code, the role it was accepted as, the scope
 * and the digest are the same.
 */
export function acceptanceCovers(acceptance: WarningAcceptanceRef, warning: GateWarning): boolean {
  return (
    acceptance.code === warning.code &&
    acceptance.accepterRole === warning.accepterRole &&
    scopeMatches(acceptance.scope, warning.scope) &&
    acceptance.scope.digest === warning.scope.digest
  );
}

/**
 * Each warning with the acceptance in force that covers it. A warning with none is
 * blocking; one whose acceptance went stale (its scope changed) is blocking again.
 */
export function resolveGateWarnings(
  warnings: readonly GateWarning[],
  acceptances: readonly WarningAcceptanceRef[],
): ResolvedWarning[] {
  return warnings.map((warning) => {
    const covering = acceptances.find((acceptance) => acceptanceCovers(acceptance, warning));
    return {
      ...warning,
      accepted: covering !== undefined,
      acceptanceId: covering?.acceptanceId ?? null,
    };
  });
}

/**
 * The refusal for the warnings nobody accepted: `WARNING_ACCEPTANCE_REQUIRED`, with
 * `{ gate, warnings }`. Every unaccepted warning is named, so a person sees the whole
 * list at once and decides each one.
 */
export function warningAcceptanceRequired(
  gate: WarningGate,
  blocking: readonly ResolvedWarning[],
): TeachingPackageError {
  return new TeachingPackageError(
    'WARNING_ACCEPTANCE_REQUIRED',
    `${blocking.length} warning(s) on this Teaching Package must be fixed or accepted with a reason before it is ${
      gate === 'submit' ? 'submitted' : 'approved'
    }`,
    { gate, warnings: [...blocking] },
  );
}

// ------------------------------------------------------------------ the wire in

const WIRE_SHAPE =
  '{ acceptanceId, code, accepterRole, scope: { kind, sceneIds, unitIds, digest, key? } }';

function refuse(detail: string): never {
  throw new TeachingPackageError(
    'INVALID_REQUEST',
    `acceptedWarnings ${detail}: expected at most ${MAX_ACCEPTED_WARNINGS} of ${WIRE_SHAPE}`,
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > ID_MAX_LENGTH) {
    refuse(`${field} must be a non-empty string`);
  }
  return value as string;
}

/** A list of ids. Not capped by count: a scope this engine raised must always be sent back. */
function idList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every(
      (item) => typeof item === 'string' && item.length > 0 && item.length <= ID_MAX_LENGTH,
    )
  ) {
    refuse(`${field} must be a list of ids`);
  }
  return value as string[];
}

/**
 * `acceptedWarnings` as Kafuo's backend sends it on a transition or the resolve read.
 * Absent is none. Anything else is `INVALID_REQUEST`: a malformed acceptance is never
 * read as "no acceptance" silently, and never as a valid one.
 */
export function parseAcceptedWarnings(value: unknown): WarningAcceptanceRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) refuse('must be a list');
  if (value.length > MAX_ACCEPTED_WARNINGS) refuse('has too many entries');
  return value.map((entry) => {
    const raw = record(entry);
    if (!raw) refuse('entries must be objects');
    const scope = record(raw.scope);
    if (!scope) refuse('entries need a scope');
    const kind = scope.kind;
    if (typeof kind !== 'string' || !SCOPE_KINDS.includes(kind)) {
      refuse('scope.kind must be slides, units or review');
    }
    const digest = scope.digest;
    if (typeof digest !== 'string' || digest.length === 0 || digest.length > DIGEST_MAX_LENGTH) {
      refuse('scope.digest must be a non-empty string');
    }
    const key = scope.key;
    if (
      key !== undefined &&
      (typeof key !== 'string' || key.trim() === '' || key.length > KEY_MAX_LENGTH)
    ) {
      refuse('scope.key must be a non-empty string when present');
    }
    const accepterRole = raw.accepterRole;
    if (typeof accepterRole !== 'string' || !ACCEPTER_ROLES.includes(accepterRole)) {
      refuse('accepterRole must be teacher, reviewer or content_reviewer');
    }
    return {
      acceptanceId: identifier(raw.acceptanceId, 'acceptanceId'),
      code: identifier(raw.code, 'code'),
      accepterRole: accepterRole as WarningAccepterRole,
      scope: {
        kind: kind as WarningScopeKind,
        sceneIds: idList(scope.sceneIds, 'scope.sceneIds'),
        unitIds: idList(scope.unitIds, 'scope.unitIds'),
        digest: digest as string,
        ...(typeof key === 'string' ? { key: key.trim() } : {}),
      },
    };
  });
}
