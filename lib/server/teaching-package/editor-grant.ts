/**
 * Stage-scoped Editor grant (plan §12.2): Kafuo authorizes → TE mints a
 * handoff token (server-to-server) → the browser redeems it → the browser
 * holds a signed, HttpOnly capability for exactly one `stageId` (`read` for
 * preview, `write` for edit) plus an isolated runtime learner identity
 * (`tp:<nonce>`).
 *
 * Signing mirrors the repo's HMAC + digest/timing-safe idioms
 * (`middleware.ts`, `lib/persistence/server-auth.ts`); no new secret is
 * introduced (TEACHING_PACKAGE_GRANT_SECRET optionally overrides the service
 * key for rotation independence). The service owner principal is never written
 * to any cookie or response — the grant is the browser's only credential.
 */
import { createHmac, randomBytes } from 'node:crypto';

import {
  decodeSigned,
  encodeSigned,
  grantSecret,
} from '@/lib/server/teaching-package/signed-token';
import {
  isLearnerStudentContext,
  type LearnerStudentContext,
} from '@/lib/server/tutor/student-context';

export const TEACHING_PACKAGE_GRANT_COOKIE = 'teaching_package_grant';
export const TEACHING_PACKAGE_LEARNER_COOKIE = 'teaching_package_learner_key';

export type EditorGrantCapability = 'read' | 'write';

/**
 * Why a handoff was minted. `learner` (Kafuo question-flow closure, B2) is a
 * read-only playback handoff for a learner session pinned to an approved (or,
 * for an already-pinned session, superseded) version. Optional in the payload so
 * tokens minted before the field existed still verify.
 */
export type EditorHandoffPurpose = 'edit' | 'preview' | 'learner';

export function isComparisonRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Versions a learner handoff may open: the approved one and pinned history. */
export const LEARNER_HANDOFF_STATUSES = ['approved', 'superseded'] as const;

// The backend distinguishes registered test students from learners with a
// published session. Neither claim is valid on an authoring grant.
export const STAFF_PREVIEW_AUDIENCE = 'staff_preview' as const;
export const PUBLISHED_AUDIENCE = 'published_session' as const;
export type LearnerGrantAudience = typeof STAFF_PREVIEW_AUDIENCE | typeof PUBLISHED_AUDIENCE;

function knownAudience(value: unknown): value is LearnerGrantAudience {
  return value === STAFF_PREVIEW_AUDIENCE || value === PUBLISHED_AUDIENCE;
}

function validPublishedSession(payload: EditorGrantPayload | EditorHandoffPayload): boolean {
  return (
    payload.audience !== PUBLISHED_AUDIENCE ||
    (payload.purpose === 'learner' &&
      payload.capability === 'read' &&
      payload.teachingModelVersion === 'g5.v16' &&
      isLearnerSessionRef(payload.learnerRef) &&
      isLearnerStudentContext(payload.student) &&
      payload.comparisonRevision === undefined)
  );
}

export interface EditorHandoffPayload {
  v: 1;
  kind: 'handoff';
  /** Owning tenant (server-derived; never browser supplied). */
  tenantId: string;
  versionId: string;
  stageId: string;
  capability: EditorGrantCapability;
  nonce: string;
  exp: number;
  purpose?: EditorHandoffPurpose;
  comparisonRevision?: number;
  /**
   * Opaque learner reference (learner handoffs only). Kafuo sends an HMAC of its own
   * session identity — never a raw student id — so the runtime sandbox key stays
   * stable across redeems of the same learner session.
   */
  learnerRef?: string;
  /**
   * Kafuo R1 learner context (contracts §3.2): the student, academic scope,
   * the version's subject and the Help entitlement, embedded at mint and
   * carried onto the grant at redeem. Optional so tokens minted before the
   * field existed still verify; Help refuses a grant without it.
   */
  student?: LearnerStudentContext;
  /**
   * GTP fix-plan V1.1 A1b: learner handoffs only, copied from the backend's verified handoff
   * request (`audience: "staff_preview"`) and carried onto the grant at redeem. Absent
   * (every handoff minted before the field existed) ⇒ a real learner.
   */
  audience?: LearnerGrantAudience;
  /**
   * GTP fix-plan V1.1 A2: learner handoffs only, the pinned version's Teaching Model version
   * (`teachingModel.version` of the row the mint route read). Absent on older handoffs.
   */
  teachingModelVersion?: string;
}

export interface EditorGrantPayload {
  v: 1;
  kind: 'grant';
  /** Owning tenant (server-derived; never browser supplied). */
  tenantId: string;
  versionId: string;
  stageId: string;
  capability: EditorGrantCapability;
  learnerKey: string;
  exp: number;
  /**
   * Why the grant exists, carried from the handoff at redeem time. Only
   * `learner` changes behaviour: planner documents (`outline`) are not learner
   * delivery and are omitted from document responses under it. Absent on
   * grants minted before the field existed → treated as not-learner.
   */
  purpose?: EditorHandoffPurpose;
  comparisonRevision?: number;
  /** Backend's opaque Teaching Session reference, for live staff-preview checkpoints only. */
  learnerRef?: string;
  /** Learner context carried from the handoff (see `EditorHandoffPayload.student`). */
  student?: LearnerStudentContext;
  /**
   * GTP fix-plan V1.1 A1: learner grants only (see {@link STAFF_PREVIEW_AUDIENCE}). Absent on
   * grants minted before the field existed ⇒ a real learner.
   */
  audience?: LearnerGrantAudience;
  /**
   * GTP fix-plan V1.1 A2: learner grants only, the pinned version's Teaching Model version,
   * signed at mint from the server's version row (approved / superseded versions are
   * immutable). When the version cannot be read, Pi and Help decide from THIS claim, never from
   * a client snapshot; a grant without it gets the answer-free reply (owner ruling A2-Q).
   */
  teachingModelVersion?: string;
}

export interface VerifiedEditorGrant {
  tenantId: string;
  versionId: string;
  stageId: string;
  capability: EditorGrantCapability;
  learnerKey: string;
  exp: number;
  purpose?: EditorHandoffPurpose;
  comparisonRevision?: number;
  /** Verified learner-session reference, distinct from the browser runtime's learner key. */
  learnerRef?: string;
  /** Present only on learner grants minted with the Kafuo R1 student context. */
  student?: LearnerStudentContext;
  /** GTP fix-plan V1.1 A1: signed learner delivery audience. */
  audience?: LearnerGrantAudience;
  /** GTP fix-plan V1.1 A2: the signed Teaching Model claim (learner grants only). */
  teachingModelVersion?: string;
}

const MAX_TEACHING_MODEL_VERSION_CHARS = 64;

export function isLearnerSessionRef(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
}

function isTeachingModelClaim(value: unknown): value is string {
  return (
    typeof value === 'string' && value !== '' && value.length <= MAX_TEACHING_MODEL_VERSION_CHARS
  );
}

const HANDOFF_TTL_MS = 5 * 60 * 1000;
const DEFAULT_SESSION_SECONDS = 28800; // 8h
const MAX_GRANT_ENTRIES = 5;

function hasValidComparisonClaim(
  payload: Pick<
    EditorHandoffPayload,
    'stageId' | 'versionId' | 'purpose' | 'capability' | 'comparisonRevision'
  >,
): boolean {
  return (
    payload.comparisonRevision === undefined ||
    (payload.purpose === 'preview' &&
      payload.capability === 'read' &&
      typeof payload.stageId === 'string' &&
      payload.stageId.length > 0 &&
      typeof payload.versionId === 'string' &&
      payload.versionId.length > 0 &&
      isComparisonRevision(payload.comparisonRevision))
  );
}

export function editorSessionSeconds(): number {
  const raw = Number(process.env.TEACHING_PACKAGE_EDITOR_SESSION_SECONDS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_SESSION_SECONDS;
}

/** Handoff lifetime: short-lived and configurable, never a permanent constant. */
export function handoffTtlMs(): number {
  const raw = Number(process.env.TEACHING_PACKAGE_HANDOFF_TTL_SECONDS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) * 1000 : HANDOFF_TTL_MS;
}

/** Mint a single-purpose handoff token bound to one tenant/version/stage. */
export function mintEditorHandoffToken(input: {
  tenantId: string;
  versionId: string;
  stageId: string;
  capability: EditorGrantCapability;
  purpose?: EditorHandoffPurpose;
  comparisonRevision?: number;
  learnerRef?: string;
  /** Learner handoffs only (contracts §3.2); ignored for other purposes. */
  student?: LearnerStudentContext;
  /** A1b: learner handoffs only; ignored for other purposes. */
  audience?: LearnerGrantAudience;
  /** A2: learner handoffs only; ignored for other purposes. */
  teachingModelVersion?: string;
  now?: number;
}): { token: string; expiresAt: number } {
  const now = input.now ?? Date.now();
  const expiresAt = now + handoffTtlMs();
  const payload: EditorHandoffPayload = {
    v: 1,
    kind: 'handoff',
    tenantId: input.tenantId,
    versionId: input.versionId,
    stageId: input.stageId,
    capability: input.capability,
    nonce: randomBytes(12).toString('base64url'),
    exp: expiresAt,
    ...(input.purpose ? { purpose: input.purpose } : {}),
    ...(input.comparisonRevision !== undefined
      ? { comparisonRevision: input.comparisonRevision }
      : {}),
    ...(input.learnerRef ? { learnerRef: input.learnerRef } : {}),
    ...(input.purpose === 'learner' && input.student ? { student: input.student } : {}),
    ...(input.purpose === 'learner' && knownAudience(input.audience)
      ? { audience: input.audience }
      : {}),
    ...(input.purpose === 'learner' && isTeachingModelClaim(input.teachingModelVersion)
      ? { teachingModelVersion: input.teachingModelVersion }
      : {}),
  };
  return { token: encodeSigned(payload), expiresAt };
}

/**
 * ET-16 (a), launch plan Wave 2: a LEARNER handoff is single-use. Returns
 * `false` when this handoff's nonce was already redeemed (on any instance), so
 * the redeem route answers it exactly like an invalid token and the app takes
 * its normal "fresh handoff" path (`TeachingEngineRefusal.isStaleHandoff`).
 * Edit and preview handoffs (admin browser redirects, which a browser may
 * re-request) are not claimed and always answer `true`.
 *
 * Wiring: `app/api/teaching-packages/editor-handoff/route.ts` calls this right
 * after `verifyEditorHandoffToken` (outside W2-C3's file scope; see the wave report).
 */
export async function claimLearnerHandoffOnce(
  payload: EditorHandoffPayload,
  now: number = Date.now(),
): Promise<boolean> {
  if (payload.purpose !== 'learner') return true;
  const { claimHandoffNonce } = await import('@/lib/server/tutor/handoff-nonce-store');
  return claimHandoffNonce({
    kind: 'learner-handoff',
    nonce: payload.nonce,
    tenantId: payload.tenantId,
    expiresAtMs: payload.exp,
    nowMs: now,
  });
}

export function verifyEditorHandoffToken(token: string): EditorHandoffPayload | null {
  const payload = decodeSigned<EditorHandoffPayload>(token);
  if (!payload || payload.v !== 1 || payload.kind !== 'handoff') return null;
  if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
  if (typeof payload.tenantId !== 'string' || payload.tenantId === '') return null;
  if (!hasValidComparisonClaim(payload) || !validPublishedSession(payload)) return null;
  if (payload.student !== undefined && !isLearnerStudentContext(payload.student)) return null;
  // Only signed learner handoffs can carry an audience.
  if (
    payload.audience !== undefined &&
    (!knownAudience(payload.audience) || payload.purpose !== 'learner')
  ) {
    return null;
  }
  return payload;
}

function grantFromPayload(payload: EditorGrantPayload): VerifiedEditorGrant | null {
  if (payload.v !== 1 || payload.kind !== 'grant') return null;
  if (payload.capability !== 'read' && payload.capability !== 'write') return null;
  if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
  if (typeof payload.stageId !== 'string' || typeof payload.learnerKey !== 'string') return null;
  if (typeof payload.tenantId !== 'string' || payload.tenantId === '') return null;
  if (!hasValidComparisonClaim(payload) || !validPublishedSession(payload)) return null;
  return {
    tenantId: payload.tenantId,
    versionId: payload.versionId,
    stageId: payload.stageId,
    capability: payload.capability,
    learnerKey: payload.learnerKey,
    exp: payload.exp,
    ...(payload.purpose === 'edit' || payload.purpose === 'preview' || payload.purpose === 'learner'
      ? { purpose: payload.purpose }
      : {}),
    ...(payload.comparisonRevision !== undefined
      ? { comparisonRevision: payload.comparisonRevision }
      : {}),
    // Only a structurally complete block is surfaced: a grant with a partial
    // or malformed one behaves exactly like a grant without it.
    ...(payload.purpose === 'learner' && isLearnerStudentContext(payload.student)
      ? { student: payload.student }
      : {}),
    // Only recognized audiences on learner grants, anything else reads as absent
    // (a real learner), never as staff preview.
    ...(payload.purpose === 'learner' && knownAudience(payload.audience)
      ? { audience: payload.audience }
      : {}),
    ...(payload.purpose === 'learner' &&
    knownAudience(payload.audience) &&
    payload.capability === 'read' &&
    isLearnerSessionRef(payload.learnerRef)
      ? { learnerRef: payload.learnerRef }
      : {}),
    // A2: only a well-formed claim, only on a learner grant; anything else reads as absent
    // (no claim ⇒ the answer-free reply on a version-read fault).
    ...(payload.purpose === 'learner' && isTeachingModelClaim(payload.teachingModelVersion)
      ? { teachingModelVersion: payload.teachingModelVersion }
      : {}),
  };
}

/** Build a fresh grant payload for one tenant+stage (redeem-time). */
export function buildEditorGrantPayload(input: {
  tenantId: string;
  versionId: string;
  stageId: string;
  capability: EditorGrantCapability;
  /** When present, the runtime learner key is derived (stable) instead of random. */
  learnerRef?: string;
  /** The handoff's purpose, carried onto the grant (see `EditorGrantPayload.purpose`). */
  purpose?: EditorHandoffPurpose;
  comparisonRevision?: number;
  /** The handoff's learner context, carried onto the grant (learner purpose only). */
  student?: LearnerStudentContext;
  /** A1: the handoff's audience, carried onto the grant (learner purpose only). */
  audience?: LearnerGrantAudience;
  /** A2: the pinned version's Teaching Model, signed onto the grant (learner purpose only). */
  teachingModelVersion?: string;
  now?: number;
}): { payload: EditorGrantPayload; token: string } {
  const now = input.now ?? Date.now();
  const payload: EditorGrantPayload = {
    v: 1,
    kind: 'grant',
    tenantId: input.tenantId,
    versionId: input.versionId,
    stageId: input.stageId,
    capability: input.capability,
    learnerKey: input.learnerRef
      ? stableLearnerKey(input.tenantId, input.versionId, input.learnerRef)
      : `tp:${randomBytes(12).toString('base64url')}`,
    exp: now + editorSessionSeconds() * 1000,
    ...(input.purpose ? { purpose: input.purpose } : {}),
    ...(input.comparisonRevision !== undefined
      ? { comparisonRevision: input.comparisonRevision }
      : {}),
    ...(input.purpose === 'learner' && input.student ? { student: input.student } : {}),
    ...(input.purpose === 'learner' && knownAudience(input.audience)
      ? { audience: input.audience }
      : {}),
    ...(input.purpose === 'learner' &&
    knownAudience(input.audience) &&
    input.capability === 'read' &&
    isLearnerSessionRef(input.learnerRef)
      ? { learnerRef: input.learnerRef }
      : {}),
    ...(input.purpose === 'learner' && isTeachingModelClaim(input.teachingModelVersion)
      ? { teachingModelVersion: input.teachingModelVersion }
      : {}),
  };
  return { payload, token: encodeSigned(payload) };
}

/**
 * A learner's runtime sandbox key, stable for one (tenant, version, learnerRef) and
 * unlinkable across them: the same learner session re-opening its pinned Stage keeps
 * its runtime state, while another session, version or tenant gets a different key.
 * Keeps the `tp:` prefix the browser bootstrap requires.
 */
export function stableLearnerKey(tenantId: string, versionId: string, learnerRef: string): string {
  const digest = createHmac('sha256', grantSecret())
    .update(`learner-key|${tenantId}|${versionId}|${learnerRef}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
  return `tp:${digest}`;
}

/**
 * GTP fix-plan V1.1 B-review Major 2: the browser's opaque learner reference, the same for one
 * student of one tenant across every lesson (version), different between students, and never
 * the raw student ref. The browser compares it only to decide whether a learner partition
 * belongs to another learner (purge) or to the same learner's other lesson (keep). A
 * partition hint, never a credential.
 */
export function browserLearnerRef(tenantId: string, studentRef: string): string {
  const digest = createHmac('sha256', grantSecret())
    .update(`browser-learner-ref|${tenantId}|${studentRef}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
  return `lr:${digest}`;
}

/**
 * The audit session reference of a reviewer-driven slide regeneration
 * (single-slide-regeneration-plan §10.2): a keyed digest of the grant's
 * sandbox identity, built like {@link stableLearnerKey}. It links the
 * regenerations one editor session made without storing the raw learner key,
 * the grant, or any cookie.
 */
export function sceneRegenerationSessionRef(
  tenantId: string,
  versionId: string,
  learnerKey: string,
): string {
  const digest = createHmac('sha256', grantSecret())
    .update(`scene-regeneration-session|${tenantId}|${versionId}|${learnerKey}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
  return `tps:${digest}`;
}

/**
 * The Set-Cookie pair a redeem writes: the HttpOnly grant cookie (whose value
 * is the serialized JSON array of grant tokens — the credential) and the
 * readable companion learner key (a partition name, not a credential).
 */
export function editorGrantCookieHeaders(grantCookieValue: string, learnerKey: string): string[] {
  const maxAge = editorSessionSeconds();
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return [
    `${TEACHING_PACKAGE_GRANT_COOKIE}=${encodeURIComponent(grantCookieValue)}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
    `${TEACHING_PACKAGE_LEARNER_COOKIE}=${encodeURIComponent(learnerKey)}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`,
  ];
}

/** The Set-Cookie pair that releases a grant session. */
export function editorGrantReleaseCookieHeaders(): string[] {
  const expired = '=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0';
  const expiredLearner = '=; Path=/; SameSite=Lax; Max-Age=0';
  return [
    `${TEACHING_PACKAGE_GRANT_COOKIE}${expired}`,
    `${TEACHING_PACKAGE_LEARNER_COOKIE}${expiredLearner}`,
  ];
}

function parseCookieHeader(headers: Headers, name: string): string | undefined {
  const raw = headers.get('cookie');
  if (!raw) return undefined;
  for (const item of raw.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Every currently-valid grant entry the browser holds (newest last). */
export function readEditorGrants(headers: Headers): VerifiedEditorGrant[] {
  const raw = parseCookieHeader(headers, TEACHING_PACKAGE_GRANT_COOKIE);
  if (!raw) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const grants: VerifiedEditorGrant[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const payload = decodeSigned<EditorGrantPayload>(entry);
    const grant = payload ? grantFromPayload(payload) : null;
    if (grant) grants.push(grant);
  }
  return grants;
}

/** Ordinary editor routes do not accept the comparison-only proof. Never throws. */
export function readEditorGrant(
  headers: Headers,
  stageId: string,
  options: { allowComparison?: boolean } = {},
): VerifiedEditorGrant | null {
  return (
    readEditorGrants(headers).find(
      (grant) =>
        grant.stageId === stageId &&
        (options.allowComparison || grant.comparisonRevision === undefined),
    ) ?? null
  );
}

/**
 * Serialize the cookie's entries with a new grant: replaces the entry for the
 * same Stage and evicts the oldest beyond the cap (§12.2).
 */
export function serializeGrantCookie(
  existingTokenEntries: string[],
  newToken: string,
  newStageId: string,
): string {
  // Keep only entries that are still valid and not for the replaced Stage.
  const kept = existingTokenEntries.filter((token) => {
    const payload = decodeSigned<EditorGrantPayload>(token);
    const grant = payload ? grantFromPayload(payload) : null;
    return grant !== null && grant.stageId !== newStageId;
  });
  while (kept.length >= MAX_GRANT_ENTRIES) kept.shift();
  kept.push(newToken);
  return JSON.stringify(kept);
}

/**
 * Serialize a new grant cookie value from the current request cookie and the
 * fresh grant token (redeem-time helper).
 */
export function grantCookieValueForRedeem(
  requestHeaders: Headers,
  newToken: string,
  newStageId: string,
): string {
  const raw = parseCookieHeader(requestHeaders, TEACHING_PACKAGE_GRANT_COOKIE);
  let entries: string[] = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) entries = parsed.filter((e): e is string => typeof e === 'string');
    } catch {
      entries = [];
    }
  }
  return serializeGrantCookie(entries, newToken, newStageId);
}

/** The minimal runtime-store surface Stage derivation needs. */
export interface RuntimeScopeStore {
  getSession(sessionId: string): Promise<
    | {
        stageId: string;
        learnerKey: string;
      }
    | undefined
  >;
}

export interface DerivedRuntimeScope {
  stageId: string;
  learnerKey: string;
  /** False for an unknown session: the handler should answer its own 404. */
  known: boolean;
}

/**
 * Derive the (stageId, learnerKey) scope a runtime request acts on, mirroring
 * the storage handler's path grammar — from the body (`POST /runtime/sessions`),
 * the path (stage-scoped routes), or the stored session. Admin and merge
 * routes derive nothing (they are not Stage-scoped) and answer null.
 */
export async function deriveRuntimeScope(
  method: string,
  path: string,
  body: unknown,
  runtimeStore: RuntimeScopeStore,
): Promise<DerivedRuntimeScope | null> {
  let parts: string[];
  try {
    // Segments arrive percent-encoded (learner keys contain `:`); decode them
    // exactly like the storage handler and parseDocumentAction do.
    parts = new URL(path, 'http://runtime.invalid').pathname
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (parts[0] !== 'runtime') return null;
  const rest = parts.slice(1);

  // POST /runtime/sessions — scope from the JSON body.
  if (method === 'POST' && rest.length === 1 && rest[0] === 'sessions') {
    const init = body as { stageId?: unknown; learnerKey?: unknown } | null;
    if (
      init &&
      typeof init.stageId === 'string' &&
      init.stageId !== '' &&
      typeof init.learnerKey === 'string' &&
      init.learnerKey !== ''
    ) {
      return { stageId: init.stageId, learnerKey: init.learnerKey, known: true };
    }
    return null;
  }

  // Session-scoped routes: /runtime/sessions/<id>[/status|/records[/...]].
  if (rest[0] === 'sessions' && rest.length >= 2) {
    const session = await runtimeStore.getSession(rest[1]!).catch(() => undefined);
    if (!session) return null;
    return { stageId: session.stageId, learnerKey: session.learnerKey, known: false };
  }

  // Stage-scoped routes:
  // GET /runtime/stages/<stageId>/learners/<lk>/sessions,
  // DELETE /runtime/stages/<stageId>/learners/<lk>.
  if (rest[0] === 'stages' && rest[2] === 'learners') {
    if (rest.length === 5 && rest[4] === 'sessions') {
      return { stageId: rest[1]!, learnerKey: rest[3]!, known: true };
    }
    if (method === 'DELETE' && rest.length === 4) {
      return { stageId: rest[1]!, learnerKey: rest[3]!, known: true };
    }
  }

  // Admin/merge/everything else: not Stage-scoped.
  return null;
}

/** The Stage a document action targets, or null for list/unknown actions. */
export function deriveDocumentStageId(action: { kind: string; stageId?: string }): string | null {
  if (
    (action.kind === 'read' ||
      action.kind === 'create' ||
      action.kind === 'write' ||
      action.kind === 'delete') &&
    typeof action.stageId === 'string'
  ) {
    return action.stageId;
  }
  return null;
}
