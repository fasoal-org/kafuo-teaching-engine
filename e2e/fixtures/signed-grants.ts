/**
 * GTP fix-plan V1.1 Phase 0 (F1): signed identities for the disposable test stack. TEST-ONLY.
 *
 * Mints the grants the Teaching Engine verifies, through the REAL grant code
 * (`editor-grant.ts` → `signed-token.ts`), never a parallel signer:
 * - synthetic learner grants (`purpose: 'learner'`, with the Kafuo R1 student block);
 * - synthetic staff-preview grants (learner grants with `audience: 'staff_preview'`, A1);
 * - authoring preview / edit grants (`purpose: 'preview' | 'edit'`).
 *
 * The signing secret is DISPOSABLE: {@link useDisposableGrantSecret} installs a random secret
 * (or the one given, e.g. the secret a separately started TE server was booted with) as
 * `TEACHING_PACKAGE_GRANT_SECRET` and returns a restore function. Nothing here reads a real
 * secret, a real account or a database.
 */
import { randomBytes } from 'node:crypto';

import {
  buildEditorGrantPayload,
  mintEditorHandoffToken,
  STAFF_PREVIEW_AUDIENCE,
  TEACHING_PACKAGE_GRANT_COOKIE,
  type EditorGrantCapability,
  type EditorGrantPayload,
} from '../../lib/server/teaching-package/editor-grant';
import type { LearnerStudentContext } from '../../lib/server/tutor/student-context';

const SECRET_ENV = 'TEACHING_PACKAGE_GRANT_SECRET';

/** A fresh random secret, never a service key. */
export function disposableGrantSecret(): string {
  return `gtp11-disposable-${randomBytes(24).toString('base64url')}`;
}

/**
 * Installs `secret` (random by default) as the grant secret of THIS process and returns a
 * function restoring the previous value. Pass the secret a test server was started with to
 * mint grants that server accepts.
 */
export function useDisposableGrantSecret(secret: string = disposableGrantSecret()): {
  secret: string;
  restore: () => void;
} {
  const previous = process.env[SECRET_ENV];
  process.env[SECRET_ENV] = secret;
  return {
    secret,
    restore: () => {
      if (previous === undefined) delete process.env[SECRET_ENV];
      else process.env[SECRET_ENV] = previous;
    },
  };
}

/** A synthetic, opaque learner reference (the shape Kafuo sends; never a real student id). */
export function syntheticStudentRef(label = 'learner'): string {
  return `gtp11_${label}_${randomBytes(9).toString('base64url')}`.slice(0, 64);
}

/** A synthetic Kafuo R1 student block (contracts §3.2). */
export function syntheticStudent(
  overrides: Partial<LearnerStudentContext> = {},
): LearnerStudentContext {
  return {
    studentRef: overrides.studentRef ?? syntheticStudentRef(),
    academic: overrides.academic ?? {
      curriculumName: 'Synthetic curriculum',
      curriculumVersionLabel: 'synthetic',
      gradeLabel: 'Grade 10',
    },
    subject: overrides.subject ?? {
      code: 'MATH',
      nameAr: null,
      nameEn: 'Mathematics',
      academicLanguage: 'ar',
    },
    entitlements: overrides.entitlements ?? { help: true },
    ...(overrides.localeHint ? { localeHint: overrides.localeHint } : {}),
  };
}

export interface GrantTarget {
  tenantId: string;
  versionId: string;
  stageId: string;
}

export interface MintedGrant {
  /** The signed grant token (one entry of the grant cookie). */
  token: string;
  payload: EditorGrantPayload;
}

/** A synthetic learner grant (real `buildEditorGrantPayload`, current secret). */
export function mintLearnerGrant(
  target: GrantTarget,
  options: { student?: LearnerStudentContext | null; learnerRef?: string; now?: number } = {},
): MintedGrant {
  const student = options.student === null ? undefined : (options.student ?? syntheticStudent());
  const { payload, token } = buildEditorGrantPayload({
    ...target,
    capability: 'read',
    purpose: 'learner',
    learnerRef: options.learnerRef ?? syntheticStudentRef('ref'),
    ...(student ? { student } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  return { token, payload };
}

/**
 * A synthetic STAFF-PREVIEW learner grant (`purpose: 'learner'`, `audience: 'staff_preview'`):
 * the DEC-03 supervised preview identity. Every learner protection applies to it.
 *
 * `teachingModelVersion` (optional): the signed Teaching Model claim every REDEEMED learner
 * grant carries (the redeem signs the pinned version's model onto it). Without the option
 * the grant has no claim, as before, and the model is read from the version row.
 */
export function mintStaffPreviewGrant(
  target: GrantTarget,
  options: {
    student?: LearnerStudentContext;
    learnerRef?: string;
    now?: number;
    teachingModelVersion?: string;
  } = {},
): MintedGrant {
  const { payload, token } = buildEditorGrantPayload({
    ...target,
    capability: 'read',
    purpose: 'learner',
    learnerRef: options.learnerRef ?? syntheticStudentRef('staff'),
    student: options.student ?? syntheticStudent({ studentRef: syntheticStudentRef('staff') }),
    audience: STAFF_PREVIEW_AUDIENCE,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.teachingModelVersion !== undefined
      ? { teachingModelVersion: options.teachingModelVersion }
      : {}),
  });
  return { token, payload };
}

/** An authoring grant: `preview` (read) or `edit` (write). Full access, never a learner. */
export function mintAuthoringGrant(
  target: GrantTarget,
  options: { purpose?: 'preview' | 'edit'; now?: number } = {},
): MintedGrant {
  const purpose = options.purpose ?? 'preview';
  const capability: EditorGrantCapability = purpose === 'edit' ? 'write' : 'read';
  const { payload, token } = buildEditorGrantPayload({
    ...target,
    capability,
    purpose,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  return { token, payload };
}

/** A learner handoff token (the redeem route's input), through the real minter. */
export function mintLearnerHandoff(
  target: GrantTarget,
  options: { student?: LearnerStudentContext; learnerRef?: string } = {},
): string {
  return mintEditorHandoffToken({
    ...target,
    capability: 'read',
    purpose: 'learner',
    learnerRef: options.learnerRef ?? syntheticStudentRef('ref'),
    student: options.student ?? syntheticStudent(),
  }).token;
}

/** The `Cookie` header value carrying these grant tokens (the browser's grant cookie). */
export function grantCookie(...grants: ReadonlyArray<MintedGrant | string>): string {
  const tokens = grants.map((grant) => (typeof grant === 'string' ? grant : grant.token));
  return `${TEACHING_PACKAGE_GRANT_COOKIE}=${encodeURIComponent(JSON.stringify(tokens))}`;
}

/** Request headers carrying the grant cookie (plus any extra headers). */
export function grantHeaders(
  grants: ReadonlyArray<MintedGrant | string>,
  extra: Record<string, string> = {},
): Headers {
  return new Headers({ ...extra, cookie: grantCookie(...grants) });
}
