/**
 * Signed classroom-media links for the `ACCESS_CODE`-gated deployment.
 *
 * The mobile player loads Stage images and narration audio with no credential
 * (`NetworkImage`, `just_audio`, `video_player` take a bare URL). So when the
 * gate is on, a learner's Stage document is delivered with every
 * `/api/classroom-media/<id>/(media|audio)/<file>` reference signed:
 * `?exp=<epoch s>&sig=<hmac>`. The media route then serves a read only with a
 * valid, unexpired signature for exactly that file, or with the browser's
 * access cookie (admins, whose pages use plain URLs).
 *
 * Signing happens at delivery, so it covers whatever the document references,
 * including a successor Stage's media still stored under its source Stage id
 * (`stage-clone.ts`). The signature binds the Stage id, the decoded file path
 * and the expiry, and expires with the learner grant that read the document.
 *
 * The key is derived from the grant secret with a domain-separation label, so
 * a media signature can never be presented as any grant token or vice versa.
 *
 * **Learner access scope (ET-16 c, G2).** A link delivered under a learner grant
 * that carries the Kafuo student block also carries `as=<scope>`: the grant's
 * tenant, opaque `studentRef` and learning item (base64url JSON). The scope is
 * inside the signed message, under its own key label (`…:v2`), so it can neither
 * be altered nor stripped (a stripped link fails the v1 check: different key,
 * different message). The media route re-validates the scope with Kafuo (cached
 * ≤ 5 min, `tutor/learner-access.ts`) before it serves, so a revoked learner stops
 * receiving media without waiting for the grant to expire. Links without `as`
 * (v1) are still accepted until their own expiry: grants minted before the scope
 * existed, and learner grants without the student block in local development.
 * The `studentRef` is an opaque Kafuo HMAC handle (contracts §1), never a student
 * id; it now appears in media URLs.
 *
 * **GTP fix-plan V1.1 A3.** A new-content Stage's learner read signs v3 links
 * (`…:v3`, `as=` + `vid=<signing version>`). A held file of such a Stage is never
 * opened by a v1 link or the access cookie, and a v2/v3 link opens it only after
 * its release (the media route); every other file accepts v1/v2/v3 as before.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { verifyAccessToken } from '@/lib/server/access-token';
import { grantSecret } from '@/lib/server/teaching-package/signed-token';

const KEY_LABEL = 'openmaic:classroom-media-url:v1';
/** Links that carry a learner access scope (`as=`). */
const SCOPED_KEY_LABEL = 'openmaic:classroom-media-url:v2';
/**
 * GTP fix-plan V1.1 A3 rule 1: links that carry a learner access scope AND the signing
 * version (`vid=`): issued only on a new-content Stage's learner delivery. The media route
 * reads the protected set and the release state of THAT version (rules 3–4).
 */
const VERSIONED_KEY_LABEL = 'openmaic:classroom-media-url:v3';
const VERSION_PARAM = /^[A-Za-z0-9_-]{1,128}$/;

/** The learner access scope a v2 link carries (the shape `tutor/learner-access.ts` checks). */
export interface MediaAccessScope {
  tenantId: string;
  studentRef: string;
  learningItemId: string;
  learningItemType: string | null;
}

const MAX_SCOPE_PARAM_CHARS = 1024;

function encodeScope(scope: MediaAccessScope): string {
  return Buffer.from(
    JSON.stringify([
      scope.tenantId,
      scope.studentRef,
      scope.learningItemType,
      scope.learningItemId,
    ]),
    'utf8',
  ).toString('base64url');
}

/** The scope a v2 link carries, or null for a malformed one. */
export function decodeMediaAccessScope(param: string): MediaAccessScope | null {
  if (
    param.length === 0 ||
    param.length > MAX_SCOPE_PARAM_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(param)
  ) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(param, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 4) return null;
    const [tenantId, studentRef, learningItemType, learningItemId] = parsed;
    if (
      typeof tenantId !== 'string' ||
      tenantId === '' ||
      typeof studentRef !== 'string' ||
      studentRef === '' ||
      typeof learningItemId !== 'string' ||
      learningItemId === '' ||
      (learningItemType !== null && typeof learningItemType !== 'string')
    ) {
      return null;
    }
    return { tenantId, studentRef, learningItemId, learningItemType };
  } catch {
    return null;
  }
}

/**
 * `/api/classroom-media/<id>/(media|audio)/<file>[?]`, relative or inside an
 * absolute URL, an HTML attribute or CSS `url(…)`. A following `?` is consumed
 * so an existing query string is kept after the signature.
 */
const MEDIA_REFERENCE =
  /\/api\/classroom-media\/([A-Za-z0-9_-]+)\/((?:media|audio)\/[^\s"'<>()?#\\&]+)(\?)?/g;

function mediaKey(label: string = KEY_LABEL): Buffer | null {
  const secret = grantSecret();
  if (!secret) return null;
  return createHmac('sha256', secret).update(label).digest();
}

/**
 * The signed message: Stage id, the DECODED path the route resolves, expiry,
 * and (v2 only) the encoded learner access scope.
 */
function signature(
  key: Buffer,
  classroomId: string,
  segments: readonly string[],
  exp: number,
  scopeParam?: string,
  versionParam?: string,
) {
  const message = `${classroomId}\n${segments.join('/')}\n${exp}`;
  const scoped = scopeParam === undefined ? message : `${message}\n${scopeParam}`;
  return createHmac('sha256', key)
    .update(versionParam === undefined ? scoped : `${scoped}\n${versionParam}`)
    .digest('base64url');
}

/** Decode `media/a%20b.png` the way the route receives it, or null when malformed. */
function decodeSegments(encodedPath: string): string[] | null {
  try {
    return encodedPath.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/** Whether stored content contains the same classroom file the route will serve. */
export function hasClassroomMediaReference(
  content: unknown,
  classroomId: string,
  segments: readonly string[],
): boolean {
  const canonicalPath = (parts: readonly string[]) =>
    parts.filter((part) => part !== '' && part !== '.').join('/');
  const expected = canonicalPath(segments);
  const contains = (value: unknown): boolean => {
    if (typeof value === 'string') {
      for (const [, id, encoded] of value.matchAll(MEDIA_REFERENCE)) {
        if (id !== classroomId) continue;
        const path = decodeSegments(encoded!);
        if (path && canonicalPath(path) === expected) return true;
      }
    } else if (value !== null && typeof value === 'object') {
      return Object.values(value).some(contains);
    }
    return false;
  };
  return contains(content);
}

/** Sign every classroom-media reference in one string. */
function signString(
  value: string,
  key: Buffer,
  exp: number,
  scopeParam?: string,
  versionParam?: string,
): string {
  if (!value.includes('/api/classroom-media/')) return value;
  return value.replace(
    MEDIA_REFERENCE,
    (match, classroomId: string, encodedPath: string, query: string | undefined) => {
      const segments = decodeSegments(encodedPath);
      if (!segments) return match;
      const sig = signature(key, classroomId, segments, exp, scopeParam, versionParam);
      const params =
        scopeParam === undefined
          ? `exp=${exp}&sig=${sig}`
          : versionParam === undefined
            ? `exp=${exp}&as=${scopeParam}&sig=${sig}`
            : `exp=${exp}&as=${scopeParam}&vid=${versionParam}&sig=${sig}`;
      // `…/a.png?v=2` becomes `…/a.png?exp=…&sig=…&v=2`.
      return `/api/classroom-media/${classroomId}/${encodedPath}?${params}${query ? '&' : ''}`;
    },
  );
}

/**
 * Deep copy of a delivered document with every classroom-media reference
 * signed until `expSeconds`. Unchanged (same value) when no signing key is
 * configured, so a deployment without the Teaching Package API is untouched.
 * With `scope` (a learner grant with the student block, ET-16 c) every link is a
 * v2 link carrying that scope.
 *
 * GTP fix-plan V1.1 A3 rule 1: with `versionId` too (a new-content Stage's learner read,
 * `signLinks`) every link is a v3 link binding that version. Without it (every pinned or
 * no-new-content read) the output is byte-identical to before.
 */
export function signLearnerMediaUrls<T>(
  payload: T,
  expSeconds: number,
  scope?: MediaAccessScope | null,
  versionId?: string | null,
): T {
  const versionParam =
    scope && typeof versionId === 'string' && VERSION_PARAM.test(versionId) ? versionId : undefined;
  const key = mediaKey(
    versionParam !== undefined ? VERSIONED_KEY_LABEL : scope ? SCOPED_KEY_LABEL : KEY_LABEL,
  );
  if (!key) return payload;
  const scopeParam = scope ? encodeScope(scope) : undefined;
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return signString(value, key, expSeconds, scopeParam, versionParam);
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === 'object') {
      const copy: Record<string, unknown> = {};
      for (const [name, child] of Object.entries(value)) copy[name] = walk(child);
      return copy;
    }
    return value;
  };
  return walk(payload) as T;
}

/**
 * Whether `sig` is a valid, unexpired signature for this exact file. With
 * `scopeParam` (the link's `as=`) the v2 key and message are checked.
 */
export function verifyClassroomMediaSignature(
  classroomId: string,
  segments: readonly string[],
  exp: string | null,
  sig: string | null,
  nowMs: number = Date.now(),
  scopeParam?: string | null,
  versionParam?: string | null,
): boolean {
  const scoped = scopeParam !== undefined && scopeParam !== null;
  const versioned = versionParam !== undefined && versionParam !== null;
  // A v3 link always carries its scope: a `vid` without `as` is malformed.
  if (versioned && (!scoped || !VERSION_PARAM.test(versionParam))) return false;
  const key = mediaKey(versioned ? VERSIONED_KEY_LABEL : scoped ? SCOPED_KEY_LABEL : KEY_LABEL);
  if (!key || !exp || !sig || !/^\d{1,12}$/.test(exp)) return false;
  if (scoped && decodeMediaAccessScope(scopeParam) === null) return false;
  const expSeconds = Number(exp);
  if (expSeconds * 1000 < nowMs) return false;
  const expected = signature(
    key,
    classroomId,
    segments,
    expSeconds,
    scoped ? scopeParam : undefined,
    versioned ? versionParam : undefined,
  );
  const left = createHash('sha256').update(sig).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

/**
 * GTP fix-plan V1.1 A3: what a request's signature is: none (or invalid), a v1 link (no
 * learner scope), a v2 link (scope), or a v3 link (scope + the signing version).
 */
export type ClassroomMediaSignature =
  | { kind: 'none' }
  | { kind: 'v1' }
  | { kind: 'v2'; scope: MediaAccessScope }
  | { kind: 'v3'; scope: MediaAccessScope; versionId: string };

export function readClassroomMediaSignature(input: {
  classroomId: string;
  segments: readonly string[];
  searchParams: URLSearchParams;
  nowMs?: number;
}): ClassroomMediaSignature {
  const search = input.searchParams;
  const scopeParam = search.get('as');
  const versionParam = search.get('vid');
  const valid = verifyClassroomMediaSignature(
    input.classroomId,
    input.segments,
    search.get('exp'),
    search.get('sig'),
    input.nowMs ?? Date.now(),
    scopeParam,
    versionParam,
  );
  if (!valid) return { kind: 'none' };
  if (scopeParam === null) return { kind: 'v1' };
  const scope = decodeMediaAccessScope(scopeParam);
  if (!scope) return { kind: 'none' };
  return versionParam === null
    ? { kind: 'v2', scope }
    : { kind: 'v3', scope, versionId: versionParam };
}

export type GatedClassroomMediaAccess =
  | { allowed: false }
  /** `scope` is the learner access scope a v2 link carries (to re-validate), else null. */
  | { allowed: true; scope: MediaAccessScope | null };

/**
 * The gate for one media read while `ACCESS_CODE` is set: the browser's valid
 * access cookie (admins: never re-validated), or a valid signature from learner
 * delivery (a v2 link returns its learner access scope for the caller to check).
 */
export function readGatedClassroomMediaAccess(input: {
  accessCode: string;
  accessCookie: string | undefined;
  classroomId: string;
  segments: readonly string[];
  searchParams: URLSearchParams;
  nowMs?: number;
}): GatedClassroomMediaAccess {
  if (input.accessCookie && verifyAccessToken(input.accessCookie, input.accessCode)) {
    return { allowed: true, scope: null };
  }
  const signed = readClassroomMediaSignature(input);
  if (signed.kind === 'none') return { allowed: false };
  return { allowed: true, scope: signed.kind === 'v1' ? null : signed.scope };
}

/** {@link readGatedClassroomMediaAccess} as a boolean (the signature/cookie gate only). */
export function canReadGatedClassroomMedia(input: {
  accessCode: string;
  accessCookie: string | undefined;
  classroomId: string;
  segments: readonly string[];
  searchParams: URLSearchParams;
  nowMs?: number;
}): boolean {
  return readGatedClassroomMediaAccess(input).allowed;
}
