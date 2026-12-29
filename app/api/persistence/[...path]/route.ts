import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import {
  createStorageHttpHandler,
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  type AssetIndirectByteEgress,
} from '@openmaic/storage/server';

import { readStageFreshnessManifest } from '@openmaic/storage';
import type { PauseAction, WhiteboardOp } from '@openmaic/dsl';
import {
  WHITEBOARD_EPISODE_CAPABILITY,
  WHITEBOARD_SENTENCE_HOLD_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { resolveAssetCollectionGraceMs } from '@/lib/persistence/asset-collection-grace';
import {
  decideDocumentAccess,
  parseDocumentAction,
  type DocumentAccess,
} from '@/lib/persistence/document-access';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  authenticatePersistenceRequest,
  SHARED_ASSET_PRINCIPAL,
} from '@/lib/persistence/server-auth';
import {
  getServerPersistenceProvider,
  type PersistencePoolFactory,
} from '@/lib/persistence/server-provider';
import { readStageMeta } from '@/lib/persistence/stage-meta';
import {
  readVersion,
  stageIsArchivedComparisonCandidate,
} from '@/lib/persistence/teaching-package';
import { APP_RUNTIME_PAYLOAD_VALIDATORS } from '@/lib/runtime/payload-validators';
import { withRequestOwnerId } from '@/lib/server/agent-runtime/with-owner';
import {
  assessmentAuthorityFence,
  type AssessmentAuthorityState,
} from '@/lib/server/teaching-package/assessment-authority-fence';
import { lectureBoardValidationFence } from '@/lib/server/teaching-package/lecture-board-validation-fence';
import { allowsDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import {
  assertStageWritable,
  teachingPackageStageGuardFence,
} from '@/lib/server/teaching-package/stage-guard';
import {
  isTeachingPackageStageLockedError,
  TeachingPackageError,
} from '@/lib/server/teaching-package/errors';
import {
  isBoardLearnerGrant,
  isStaffPreviewGrant,
  learnerAudienceAdmits,
  learnerAudienceRefusal,
  learnerDeliveryCapabilities,
  learnerGrantTeachingModel,
  lectureBoardDeliveryFor,
} from '@/lib/server/teaching-package/learner-audience';
import {
  deriveDocumentStageId,
  deriveRuntimeScope,
  LEARNER_HANDOFF_STATUSES,
  readEditorGrant,
  readEditorGrants,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import { signLearnerMediaUrls } from '@/lib/server/teaching-package/classroom-media-signature';
import { editorGrantCoversStage } from '@/lib/server/teaching-package/comparison-candidate';
import { hasAccessCookieOrNoGate } from '@/lib/server/teaching-package/editor-grant-tenant-access';
import {
  evaluateLearnerGrantAccess,
  learnerDeliveryError,
  readLearnerNativeSentenceCheckpoint,
  readLearnerNativeStepCheckpoint,
  readLearnerSceneCheckpoint,
  type LearnerAccessScope,
} from '@/lib/server/tutor/learner-access';
import {
  EXPANDABLE_LECTURE_BOARD_RUNTIME,
  LECTURE_BOARD_RUNTIME_HEADER,
  withoutLectureBoardDelivery,
  withoutVisualValidationDelivery,
} from '@/lib/server/teaching-package/lecture-board-delivery';
import {
  isRecord,
  sanitizeLearnerDelivery,
} from '@/lib/server/teaching-package/learner-quiz-delivery';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import {
  CLIENT_CAPABILITIES_HEADER,
  declaresAttemptRelease,
} from '@/lib/server/teaching-package/attempt-release';
import {
  parseClientCapabilities,
  projectDeliveryFor,
} from '@/lib/delivery/visual-action-compatibility';
import {
  applyLearnerAttemptHold,
  AttemptHoldUnavailable,
  cachedStageReleaseContext,
  type LearnerAttemptHoldDeps,
  type LearnerAttemptHoldInput,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  isMarkedProtectedStage,
  markProtectedStage,
} from '@/lib/server/teaching-package/protected-stage-marker';
import {
  getKafuoIntegrationClient,
  isKafuoIntegrationConfigured,
} from '@/lib/server/tutor/kafuo-integration-client';
import { getVerdictStore } from '@/lib/server/visual-compliance';
import { applyComplianceOverlay } from '@/lib/server/visual-compliance/delivery-hold';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { sacredTextEditRefusal } from '@/lib/server/teaching-package/sacred-text-edit-guard';
import { flowPositionDeleteRefusal } from '@/lib/server/teaching-package/flow-position-guard';
import {
  encodeSceneRevs,
  EXPECTED_SCENE_REVS_HEADER,
  parseExpectedSceneRevs,
  revisionPreconditionFence,
  revisionPreconditionTarget,
  SCENE_REVS_RESULT_HEADER,
  type RevisionPreconditionState,
} from '@/lib/server/teaching-package/revision-precondition-fence';
import { teachingPackageErrorResponse } from '@/lib/server/teaching-package/route-helpers';
import { isActivityAction, learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import { readNativeWhiteboardAuthorPreview } from '@/lib/server/teaching-package/whiteboard-episode/comparison-preview';
import {
  currentWhiteboardRenderedEvidence,
  readWhiteboardEvidenceCapture,
  saveWhiteboardRenderedEvidence,
  whiteboardEvidenceRuntimeHash,
} from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import {
  authorizedWhiteboardSceneProjections,
  type WhiteboardLearnerPosition,
} from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';
import {
  deriveNativeEpisodeProgressMetadata,
  hasNativeParticipation,
  verifyNativeSentenceCursor,
} from '@/lib/server/teaching-package/whiteboard-episode/progress-metadata';
import {
  readLearnerRasters,
  type WhiteboardLearnerRaster,
} from '@/lib/server/teaching-package/whiteboard-episode/learner-rasters';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import {
  authorizedWhiteboardPdfExport,
  authorizedWhiteboardStateExport,
} from '@/lib/server/teaching-package/whiteboard-episode/export';
import { WHITEBOARD_PDF_QUERY } from '@/lib/whiteboard/whiteboard-pdf-contract';
import { WHITEBOARD_FALLBACK_QUERY } from '@/lib/whiteboard/whiteboard-fallback-contract';
import {
  authorizedLearnerRendition,
  readWhiteboardCompletionHeader,
} from '@/lib/server/teaching-package/whiteboard-episode/learner-rendition';
import {
  nativeSentencePrefixOpIndices,
  releasedStepClipsFor,
  signNativeReplayAudio,
  signNativeStepAudio,
  stepNarrationPlaybackFor,
  type VerifiedNativeSentenceCursor,
} from '@/lib/server/teaching-package/whiteboard-episode/step-narration';
import { prepareStepNarration } from '@/lib/server/speech/step-audio-file';
import { whiteboardSections } from '@/lib/whiteboard/whiteboard-sections';
import { whiteboardEvidenceAuthoringFence } from '@/lib/server/teaching-package/whiteboard-episode/authoring-evidence-fence';
import {
  whiteboardDraftEditFence,
  type WhiteboardEditState,
} from '@/lib/server/teaching-package/whiteboard-episode/edit-guards';
import { WHITEBOARD_EVIDENCE_CONTENT_TYPE } from '@/lib/whiteboard/whiteboard-evidence-capture';
import type { Queryable } from '@openmaic/storage/document/pg';

export const runtime = 'nodejs';

const ROUTE_PREFIX = '/api/persistence';

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

interface GrantRefusal {
  status: number;
  code: string;
  message: string;
  /** ET-16 (c): `{ reason }` of a revoked learner grant. */
  details?: unknown;
  /** A fail-closed learner access check: `Retry-After` seconds. */
  retryAfterS?: number;
}

function refusalResponse(refusal: GrantRefusal): Response {
  const response = Response.json(
    {
      error: {
        code: refusal.code,
        message: refusal.message,
        ...(refusal.details === undefined ? {} : { details: refusal.details }),
      },
    },
    { status: refusal.status },
  );
  if (refusal.retryAfterS !== undefined) {
    response.headers.set('Retry-After', String(refusal.retryAfterS));
    response.headers.set('Cache-Control', 'no-store');
  }
  return response;
}

/**
 * ASSET_BYTE_EGRESS: set to `redirect` to answer asset byte GETs with a 302 to
 * a short-lived signed URL, when the byte layer can sign (S3 can; the
 * PostgreSQL byte column cannot, and falls back to direct bytes). Anything
 * else, including unset and `direct`, keeps the default byte-for-byte
 * behavior. The tradeoff this opts into -- the redirect target names the
 * content hash -- is specified in the storage package's asset HTTP contract.
 */
function configuredAssetByteEgress(value: string | undefined): 'redirect' | undefined {
  const raw = value?.trim().toLowerCase();
  if (raw === 'redirect') return 'redirect';
  if (raw === undefined || raw === '' || raw === 'direct') return undefined;
  console.warn(`ASSET_BYTE_EGRESS=${value} is not recognized; using direct byte egress`);
  return undefined;
}

/**
 * Redirect egress and the collection grace must agree: a signed URL that
 * outlives its object turns a valid read into an object-store error. The
 * handler enforces that invariant itself, on the grace passed here, and this
 * grace is resolved by the collector's own parser so both components run on one
 * number.
 *
 * A grace too short for the default lifetime degrades to direct egress with a
 * loud warning rather than failing initialization: the asset backend is
 * optional, and its misconfiguration must never take document and runtime
 * traffic down with it.
 */
function indirectEgressWithinGrace(
  egress: 'redirect' | undefined,
): AssetIndirectByteEgress | undefined {
  if (egress !== 'redirect') return undefined;
  const collectionGraceMs = resolveAssetCollectionGraceMs();
  if (collectionGraceMs < DEFAULT_SIGNED_URL_TTL_SECONDS * 1000 * 10) {
    console.warn(
      `ASSET_BYTE_EGRESS=redirect requires ASSET_COLLECTION_GRACE_MS to be at least ten times ` +
        `the signed URL lifetime (${DEFAULT_SIGNED_URL_TTL_SECONDS}s); got ${collectionGraceMs}ms. ` +
        `Falling back to direct byte egress.`,
    );
    return undefined;
  }
  return { mode: 'redirect', collectionGraceMs };
}

type DocumentMutationFence = (
  queryable: Queryable,
  operation: {
    stageId?: string;
    mode: 'create' | 'mutate' | 'read' | 'delete' | 'library';
    scope: 'content' | 'library';
  },
  phase: 'before' | 'after',
) => Promise<void>;

async function createPersistenceHandler(
  connectionString: string,
  ownerId: string,
  access: DocumentAccess,
  poolFactory?: PersistencePoolFactory,
  grantRuntimeLearnerKey?: string,
  revisionFence?: DocumentMutationFence,
  authorityFence?: DocumentMutationFence,
  boardFence?: DocumentMutationFence,
  whiteboardEditFence?: DocumentMutationFence,
  assetPrincipal: string = SHARED_ASSET_PRINCIPAL,
): Promise<RequestListener> {
  const { pool, runtimeStore, assetStore } = await getServerPersistenceProvider(
    connectionString,
    poolFactory,
  );
  const stageGuard = teachingPackageStageGuardFence();
  const evidenceFence = access === 'allow' ? whiteboardEvidenceAuthoringFence() : undefined;
  const documentStore = createOwnerBoundDocumentStore({
    pool,
    ownerId,
    validateScene: validateAppScene,
    validateStage: validateAppStage,
    // Teaching package immutability, inside every mutation transaction. A
    // grant-delegated Scene write composes its revision precondition FIRST
    // (single-slide-regeneration-plan §11.4): it takes `stage_meta` before the
    // guard reads the versions.
    //
    // GTP final closure (fix pass): the assessment-authority fence of a g5.v16 package
    // stage (`assessment-authority-fence.ts`) reads the stored scenes LAST in `'before'`
    // (a refused write is refused first, as before) and settles the written scenes FIRST
    // in `'after'`, so the revisions reported and the `scene_changed` events are those of
    // the bytes finally stored. It does nothing on every other stage.
    //
    // The board validation fence of such a stage (`lecture-board-validation-fence.ts`)
    // follows the authority fence in both phases: it reads its preimage after every
    // refusing fence, and it settles the board-derived record of a written scene after the
    // assessment normalization and before the revisions and the scene events are read. It
    // does nothing for a board in the legacy format.
    mutationFence: async (queryable, operation, phase) => {
      if (phase === 'after') {
        await authorityFence?.(queryable, operation, phase);
        await boardFence?.(queryable, operation, phase);
        await evidenceFence?.(queryable, operation, phase);
        await whiteboardEditFence?.(queryable, operation, phase);
      }
      await revisionFence?.(queryable, operation, phase);
      await stageGuard(queryable, operation, phase);
      if (phase === 'before') {
        await whiteboardEditFence?.(queryable, operation, phase);
        await authorityFence?.(queryable, operation, phase);
        await boardFence?.(queryable, operation, phase);
        await evidenceFence?.(queryable, operation, phase);
      }
    },
  });
  // Server-validated teaching grants have tenant-scoped assets. The legacy
  // standalone editor retains the original shared partition. Replacing or
  // deleting bytes through this endpoint is never authorized.
  //
  // Runtime requests still take their partition key from a client-supplied
  // header, because a runtime session genuinely is per-learner state. Before
  // runtime routes carry production data, their authenticator must be replaced
  // with real session verification.
  // Reclamation is not scheduled from here, and must not be: a route module
  // has no once-per-process guarantee and no shutdown hook. AssetCollector
  // runs from instrumentation.ts instead, over the byte store this same
  // lib/persistence/asset-byte-store selection produces, so the collector
  // always deletes through the layer the request path wrote through.
  const byteEgress = indirectEgressWithinGrace(
    configuredAssetByteEgress(process.env.ASSET_BYTE_EGRESS),
  );
  return createStorageHttpHandler(runtimeStore, documentStore, {
    authenticate: async (request) => {
      if (request.url?.startsWith('/documents')) return { learnerKey: ownerId };
      if (request.url?.startsWith('/assets')) {
        return { key: assetPrincipal, learnerKey: ownerId };
      }
      // A delegated runtime request under an Editor grant runs as the grant's
      // own isolated learner identity — never a client-supplied header — so
      // requireLearner pins every touched session to that sandbox.
      if (grantRuntimeLearnerKey) {
        return { key: SHARED_ASSET_PRINCIPAL, learnerKey: grantRuntimeLearnerKey };
      }
      return authenticatePersistenceRequest(request);
    },
    authorizeAssets: async (_principal, request) => {
      const method = (request.method ?? 'GET').toUpperCase();
      // Reads and allocations for everyone; mutations for nobody, because the
      // principal they would be scoped to is shared and therefore proves
      // nothing about who is asking.
      return method !== 'PUT' && method !== 'DELETE';
    },
    authorizeMerge: async () => false,
    authorizeAdmin: async () => false,
    authorizeDocuments: async () => access === 'allow',
    validateScene: validateAppScene,
    validateStage: validateAppStage,
    payloadValidators: APP_RUNTIME_PAYLOAD_VALIDATORS,
    assetStore,
    ...(byteEgress === undefined ? {} : { byteEgress }),
  });
}

function routeRelativePath(request: Request): string {
  const pathname = new URL(request.url).pathname;
  return pathname.startsWith(ROUTE_PREFIX) ? pathname.slice(ROUTE_PREFIX.length) || '/' : pathname;
}

function nodeRequest(request: Request): IncomingMessage {
  const url = new URL(request.url);
  const pathname = url.pathname.startsWith(ROUTE_PREFIX)
    ? url.pathname.slice(ROUTE_PREFIX.length) || '/'
    : url.pathname;
  const body = request.body
    ? Readable.fromWeb(
        request.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>,
      )
    : Readable.from([]);
  return Object.assign(body, {
    method: request.method,
    url: `${pathname}${url.search}`,
    headers: Object.fromEntries(request.headers.entries()),
  }) as IncomingMessage;
}

function setHeaders(target: Headers, source: Record<string, string | number | string[]>): void {
  for (const [name, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      for (const item of value) target.append(name, item);
    } else {
      target.set(name, String(value));
    }
  }
}

type ResponseCallback = () => void;

function responseEncoding(encodingOrCallback?: BufferEncoding | ResponseCallback): BufferEncoding {
  const encoding = typeof encodingOrCallback === 'string' ? encodingOrCallback : 'utf8';
  if (!Buffer.isEncoding(encoding)) {
    // Let Buffer produce Node's ERR_UNKNOWN_ENCODING TypeError.
    Buffer.from('', encoding);
  }
  return encoding;
}

function responseCallback(
  encodingOrCallback?: BufferEncoding | ResponseCallback,
  callback?: ResponseCallback,
): ResponseCallback | undefined {
  return typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
}

function suppressesResponseBody(request: Request, status: number): boolean {
  return request.method === 'HEAD' || status === 204 || status === 205 || status === 304;
}

function runNodeHandler(handler: RequestListener, request: Request): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    let status = 200;
    const headers = new Headers();
    let headersSent = false;
    // Buffered as bytes rather than as a string. A handler may end with a
    // `Uint8Array`, which `ServerResponse.end` accepts and which is not
    // necessarily valid UTF-8; decoding it would replace every unpaired byte
    // with U+FFFD and silently corrupt the response.
    const body: Buffer[] = [];

    const appendChunk = (chunk: string | Uint8Array, encoding: BufferEncoding) => {
      body.push(typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.from(chunk));
    };

    const response = {
      get headersSent() {
        return headersSent;
      },
      writeHead(
        statusCode: number,
        statusMessageOrHeaders?: string | Record<string, string | number | string[]>,
        outgoingHeaders?: Record<string, string | number | string[]>,
      ) {
        status = statusCode;
        headersSent = true;
        const values =
          typeof statusMessageOrHeaders === 'string' ? outgoingHeaders : statusMessageOrHeaders;
        if (values) setHeaders(headers, values);
        return this;
      },
      write(
        chunk: string | Uint8Array,
        encodingOrCallback?: BufferEncoding | ResponseCallback,
        callback?: ResponseCallback,
      ) {
        // `write` is part of the `ServerResponse` surface this object claims to
        // implement. Omitting it made any chunked handler a runtime TypeError
        // that the `as unknown as ServerResponse` cast hid from the compiler.
        headersSent = true;
        appendChunk(chunk, responseEncoding(encodingOrCallback));
        const done = responseCallback(encodingOrCallback, callback);
        if (done) process.nextTick(done);
        return true;
      },
      end(
        chunkOrCallback?: string | Uint8Array | ResponseCallback,
        encodingOrCallback?: BufferEncoding | ResponseCallback,
        callback?: ResponseCallback,
      ) {
        headersSent = true;
        const chunk = typeof chunkOrCallback === 'function' ? undefined : chunkOrCallback;
        const done =
          typeof chunkOrCallback === 'function'
            ? chunkOrCallback
            : responseCallback(encodingOrCallback, callback);
        if (chunk !== undefined) appendChunk(chunk, responseEncoding(encodingOrCallback));
        resolve(
          new Response(
            suppressesResponseBody(request, status) || body.length === 0
              ? undefined
              : Buffer.concat(body),
            {
              status,
              headers,
            },
          ),
        );
        if (done) process.nextTick(done);
        return this;
      },
      destroy(error?: Error) {
        reject(error ?? new Error('Persistence HTTP handler destroyed the response'));
        return this;
      },
    } as unknown as ServerResponse;

    try {
      handler(nodeRequest(request), response);
    } catch (error) {
      reject(error);
    }
  });
}

interface PersistenceRequestDeps {
  poolFactory?: PersistencePoolFactory;
}

/**
 * Editor-grant delegation (plan §12.3). Delegated path families, and only
 * these:
 *
 *   documents  GET/PUT /documents/<stageId>, PUT …/stage, PUT/DELETE …/scenes/<id>,
 *              DELETE /documents/<stageId>   — Stage derived from the path;
 *              read grants forward reads only (mutations answer 403
 *              GRANT_READ_ONLY before any store exists); write grants forward
 *              everything onto the stage guard.
 *   runtime    POST /runtime/sessions (body), session-scoped routes (stored
 *              session), stage-scoped learner routes (path) — delegated only
 *              when the derived Stage AND learner equal the grant's
 *              (tp:<nonce>); anything else answers 403 GRANT_RUNTIME_SCOPE.
 *   assets     /assets/* — current grants use the verified tenant partition.
 *
 * GET /documents (list), learner merges, and admin deletes are never
 * delegated. Without a grant, every pre-existing branch behaves identically.
 *
 * ET-16 (c), G2: a document READ under a LEARNER grant is re-validated with
 * Kafuo (`tutor/learner-access.ts`, cached ≤ 5 min): a revoked learner gets
 * `403 LEARNER_ACCESS_REVOKED` (`details.reason`) or `403 ACCOUNT_INACTIVE`, and a
 * check that cannot be made fails closed with a retryable 503. Edit, preview and
 * write grants are never checked. Runtime writes retain their existing learner scope. Asset
 * grants must still match the live version and tenant.
 */
type GrantEvaluation =
  | { covered: false }
  | {
      covered: true;
      refusal?: GrantRefusal;
      mode: 'documents' | 'runtime' | 'assets';
      grant: VerifiedEditorGrant;
      /** The runtime learner identity a delegated runtime request runs as. */
      runtimeLearnerKey?: string;
      assetPrincipal?: string;
      /** The re-validated learner scope a learner read signs into its media links. */
      learnerScope?: LearnerAccessScope | null;
      /**
       * GTP fix-plan V1.1 F7-followup: the learner grant's resolved Teaching Model version
       * (A1a), which scopes the development-only delivery capabilities. Absent → unresolved.
       */
      teachingModel?: string | null;
    };

async function evaluateEditorGrant(
  request: Request,
  path: string,
  deps: PersistenceRequestDeps,
  connectionString: string,
): Promise<GrantEvaluation> {
  const grants = readEditorGrants(request.headers);
  if (grants.length === 0) return { covered: false };

  if (path === '/documents' || path.startsWith('/documents/')) {
    const stageId = deriveDocumentStageId(parseDocumentAction(request.method, path));
    if (stageId === null) return { covered: false };
    const grant = grants.find((candidate) => candidate.stageId === stageId);
    if (!grant) return { covered: false };
    // The grant must belong to the Stage's tenant (plan §4.4.5): a Stage A
    // grant never authorizes Stage B documents, and a cross-tenant grant
    // behaves exactly like an absent one.
    const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
    const belongs = await editorGrantCoversStage(pool, grant).catch(() => false);
    if (!belongs) {
      return grant.comparisonRevision === undefined
        ? { covered: false }
        : {
            covered: true,
            mode: 'documents',
            grant,
            refusal: {
              status: 404,
              code: 'DOCUMENT_NOT_FOUND',
              message: '@openmaic/storage: document not found',
            },
          };
    }
    const method = request.method.toUpperCase();
    const mutating = method !== 'GET' && method !== 'HEAD';
    if (mutating && grant.capability === 'read') {
      return {
        covered: true,
        mode: 'documents',
        grant,
        refusal: {
          status: 403,
          code: 'GRANT_READ_ONLY',
          message: 'this editor grant is read-only; the stage cannot be modified',
        },
      };
    }
    if (grant.purpose === 'learner') {
      // GTP fix-plan V1.1 A1a: a g5.v16 Stage opens only for a staff-preview learner grant;
      // any other learner grant reads it like an absent anchor (404). A Teaching Model that
      // cannot be resolved is a retryable 503, never an admission.
      let teachingModel: string | null;
      try {
        teachingModel = await learnerGrantTeachingModel(pool, grant);
      } catch (error) {
        if (!(error instanceof TeachingPackageError)) throw error;
        return {
          covered: true,
          mode: 'documents',
          grant,
          refusal: {
            status: error.status,
            code: error.code,
            message: error.message,
            retryAfterS: 5,
          },
        };
      }
      if (!learnerAudienceAdmits(grant, teachingModel)) {
        const refusal = learnerAudienceRefusal();
        return {
          covered: true,
          mode: 'documents',
          grant,
          refusal: { status: refusal.status, code: refusal.code, message: refusal.message },
        };
      }
      const outcome = await evaluateLearnerGrantAccess(grant, {
        pool,
        teachingModelVersion: teachingModel,
      });
      const error = learnerDeliveryError(outcome);
      if (error) {
        const retryAfter = (error.details as { retryAfterS?: unknown } | undefined)?.retryAfterS;
        return {
          covered: true,
          mode: 'documents',
          grant,
          refusal: {
            status: error.status,
            code: error.code,
            message: error.message,
            ...(typeof retryAfter === 'number'
              ? { retryAfterS: retryAfter }
              : error.details === undefined
                ? {}
                : { details: error.details }),
          },
        };
      }
      return {
        covered: true,
        mode: 'documents',
        grant,
        learnerScope: outcome.kind === 'allowed' ? outcome.scope : null,
        teachingModel,
      };
    }
    return { covered: true, mode: 'documents', grant };
  }

  if (path === '/runtime' || path.startsWith('/runtime/')) {
    let body: unknown = null;
    if (request.method.toUpperCase() === 'POST') {
      body = await request
        .clone()
        .json()
        .catch(() => null);
    }
    const { runtimeStore } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
    const scope = await deriveRuntimeScope(request.method, path, body, runtimeStore);
    if (scope === null) {
      // Admin/merge routes are never delegated; unknown sessions pass through
      // under the first grant's principal so the handler answers its own 404.
      if (
        (request.method === 'DELETE' &&
          (path === '/runtime' || /^\/runtime\/stages\/[^/]+$/.test(path))) ||
        (request.method === 'POST' && path === '/runtime/learners/merge')
      ) {
        return { covered: false };
      }
      return {
        covered: true,
        mode: 'runtime',
        grant: grants[0]!,
        runtimeLearnerKey: grants[0]!.learnerKey,
      };
    }
    const grant = grants.find((candidate) => candidate.stageId === scope.stageId);
    if (grant) {
      const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
      const belongs = await editorGrantCoversStage(pool, grant).catch(() => false);
      if (!belongs) {
        return {
          covered: true,
          mode: 'runtime',
          grant: grants[0]!,
          refusal: {
            status: 403,
            code: 'GRANT_RUNTIME_SCOPE',
            message: 'this editor grant does not cover that stage and learner',
          },
        };
      }
    }
    if (!grant || grant.learnerKey !== scope.learnerKey) {
      return {
        covered: true,
        mode: 'runtime',
        grant: grants[0]!,
        refusal: {
          status: 403,
          code: 'GRANT_RUNTIME_SCOPE',
          message: 'this editor grant does not cover that stage and learner',
        },
      };
    }
    return { covered: true, mode: 'runtime', grant, runtimeLearnerKey: grant.learnerKey };
  }

  if (path === '/assets' || path.startsWith('/assets/')) {
    // Teacher voice (owner, 22 Nov 2026): the middleware now lets a grant-cookie
    // holder allocate (`POST /assets`) and read an asset's bytes
    // (`GET|HEAD /assets/:id/content`) without the access code, so a teacher can
    // store a line's narration and re-voice a line voiced before. Without the
    // access cookie, allocation needs a WRITE editing grant (not learner, not
    // preview) and a read needs a non-learner grant; a learner grant keeps the
    // middleware's answer.
    const teacher = grants.find(
      (candidate) => candidate.purpose !== 'learner' && candidate.comparisonRevision === undefined,
    );
    const writer = grants.find(
      (candidate) =>
        candidate.capability === 'write' &&
        candidate.purpose !== 'learner' &&
        candidate.purpose !== 'preview',
    );
    const method = request.method.toUpperCase();
    const needed = method === 'POST' ? writer : teacher;
    if (
      (method === 'POST' || method === 'GET' || method === 'HEAD') &&
      !needed &&
      !hasAccessCookieOrNoGate(request.headers)
    ) {
      return {
        covered: true,
        mode: 'assets',
        grant: grants[0]!,
        refusal: {
          status: 401,
          code: 'INVALID_REQUEST',
          message: 'Access code required',
        },
      };
    }
    const key = request.headers.get('x-learner-key');
    const eligible = grants.filter(
      (g) =>
        g.comparisonRevision === undefined &&
        (!key || g.learnerKey === key) &&
        (hasAccessCookieOrNoGate(request.headers) ||
          (g.purpose !== 'learner' &&
            (method !== 'POST' || (g.capability === 'write' && g.purpose !== 'preview')))),
    );
    const deny = (status: number): GrantEvaluation => ({
      covered: true,
      mode: 'assets',
      grant: grants[0]!,
      refusal: {
        status,
        code: status === 503 ? 'PERSISTENCE_UNAVAILABLE' : 'NOT_FOUND',
        message: 'Asset unavailable',
      },
    });
    // An unqualified request cannot choose between multiple tenant identities.
    if (!eligible.length || new Set(eligible.map((g) => g.tenantId)).size !== 1) return deny(404);
    try {
      const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
      for (const grant of eligible) {
        const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
        if (!version || version.currentStageId !== grant.stageId || version.status === 'discarded')
          continue;
        const meta = await readStageMeta(pool, grant.stageId);
        if (!meta || meta.deletedAt || meta.ownerId !== TEACHING_PACKAGE_STAGE_OWNER) continue;
        const assetPrincipal = 'teaching-tenant:' + grant.tenantId;
        return { covered: true, mode: 'assets', grant, assetPrincipal };
      }
      return deny(404);
    } catch {
      return deny(503);
    }
  }
  return { covered: false };
}

export async function handlePersistenceRequest(
  request: Request,
  deps: PersistenceRequestDeps = {},
): Promise<Response> {
  const path = routeRelativePath(request);
  const query = new URL(request.url).searchParams;
  const stateExport = query.getAll('whiteboardState');
  const pdfExport = query.getAll(WHITEBOARD_PDF_QUERY);
  const fallbackExport = query.getAll(WHITEBOARD_FALLBACK_QUERY);
  const whiteboardExport = fallbackExport.length
    ? 'fallback'
    : stateExport.length
      ? 'state'
      : pdfExport.length
        ? 'pdf'
        : null;
  const completion =
    whiteboardExport === 'fallback' ? readWhiteboardCompletionHeader(request.headers) : null;
  const exportValues = [...stateExport, ...pdfExport, ...fallbackExport];
  const connectionString = process.env.DATABASE_URL;
  const staffPreview = query.has('whiteboardStaffPreview');
  if (staffPreview || query.has('whiteboardAuthorPreview')) {
    const headers = { 'Cache-Control': 'private, no-store' };
    const unavailable = () => new Response(null, { status: 404, headers });
    const preview = query.getAll(
      staffPreview ? 'whiteboardStaffPreview' : 'whiteboardAuthorPreview',
    );
    const revisions = query.getAll('revision');
    const revision = Number(revisions[0]);
    const runs = query.getAll('run');
    const runIndex = runs.length === 1 ? Number(runs[0]) : undefined;
    const action = parseDocumentAction(request.method, path);
    if (
      preview.length !== 1 ||
      preview[0] !== '1' ||
      revisions.length !== 1 ||
      !/^\d+$/.test(revisions[0]!) ||
      !Number.isSafeInteger(revision) ||
      query.size !== 2 + runs.length ||
      runs.length > 1 ||
      (runIndex !== undefined && (!/^\d+$/.test(runs[0]!) || !Number.isSafeInteger(runIndex))) ||
      whiteboardExport ||
      !connectionString ||
      action.kind !== 'read' ||
      !/^\/documents\/[^/]+\/scenes\/[^/]+$/.test(path)
    )
      return unavailable();

    const grant = readEditorGrant(request.headers, action.stageId);
    if (!grant) return unavailable();

    try {
      const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
      const sceneId = decodeURIComponent(path.split('/')[4]!);
      const result = await readNativeWhiteboardAuthorPreview(
        pool,
        grant,
        sceneId,
        revision,
        runIndex,
        staffPreview ? 'staff' : 'author',
      );
      return result ? Response.json(result, { headers }) : unavailable();
    } catch {
      return new Response(null, { status: 503, headers });
    }
  }
  if (
    whiteboardExport &&
    (exportValues.length !== 1 ||
      exportValues[0] !== '1' ||
      (whiteboardExport === 'fallback' && !completion) ||
      request.method !== 'GET' ||
      !/^\/documents\/[^/]+\/scenes\/[^/]+$/.test(path) ||
      process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true' ||
      !connectionString)
  )
    return whiteboardExportRefusal(whiteboardExport);
  if (!connectionString) {
    return jsonError(404, 'PERSISTENCE_NOT_CONFIGURED', 'server persistence not configured');
  }

  const grantEvaluation = await evaluateEditorGrant(request, path, deps, connectionString).catch(
    (error: unknown) => {
      if (whiteboardExport === 'fallback') return { covered: false } as const;
      throw error;
    },
  );
  if (
    whiteboardExport &&
    (!grantEvaluation.covered ||
      grantEvaluation.refusal ||
      grantEvaluation.mode !== 'documents' ||
      !(whiteboardExport === 'fallback'
        ? isBoardLearnerGrant(grantEvaluation.grant)
        : isStaffPreviewGrant(grantEvaluation.grant)))
  )
    return whiteboardExportRefusal(whiteboardExport);

  if (!process.env.PERSISTENCE_DEV_TOKEN && !grantEvaluation.covered) {
    return jsonError(
      503,
      'PERSISTENCE_DEV_TOKEN_MISSING',
      'server persistence requires PERSISTENCE_DEV_TOKEN (development auth only)',
    );
  }

  return withRequestOwnerId(request, async (ownerId, responseHeaders) => {
    try {
      const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
      if (mediaType === WHITEBOARD_EVIDENCE_CONTENT_TYPE) {
        const target = revisionPreconditionTarget(request.method, path);
        if (
          target?.kind !== 'scene' ||
          target.method !== 'PUT' ||
          !grantEvaluation.covered ||
          grantEvaluation.mode !== 'documents'
        ) {
          return new Response('Not found', { status: 404 });
        }
        let response: Response;
        if (grantEvaluation.grant.stageId !== target.stageId) {
          return new Response('Not found', { status: 404 });
        }
        if (grantEvaluation.refusal) {
          response = refusalResponse(grantEvaluation.refusal);
        } else {
          try {
            const { grant } = grantEvaluation;
            if (
              grant.capability !== 'write' ||
              grant.purpose === 'preview' ||
              grant.purpose === 'learner'
            ) {
              throw new TeachingPackageError(
                'READ_ONLY_GRANT',
                'An authoring write grant is required',
              );
            }
            const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
            const evidence = await readWhiteboardEvidenceCapture(request);
            const result = await saveWhiteboardRenderedEvidence(
              pool,
              grant,
              target.sceneId,
              evidence,
            );
            response = Response.json(result, {
              headers: {
                'Cache-Control': 'private, no-store',
                [SCENE_REVS_RESULT_HEADER]: encodeSceneRevs({ [target.sceneId]: result.sceneRev }),
              },
            });
          } catch (error) {
            const refusal = teachingPackageErrorResponse(error);
            if (!refusal) throw error;
            response = refusal;
          }
        }
        for (const [name, value] of responseHeaders.entries()) response.headers.append(name, value);
        return response;
      }
      const action = parseDocumentAction(request.method, path);
      // Delegation to the service owner exists only inside this request, and
      // only when a grant covered it; the service owner is never persisted in
      // a cookie or response.
      const delegated =
        grantEvaluation.covered &&
        !grantEvaluation.refusal &&
        (grantEvaluation.mode === 'documents' || grantEvaluation.mode === 'runtime');
      const effectiveOwnerId = delegated ? TEACHING_PACKAGE_STAGE_OWNER : ownerId;
      let access: DocumentAccess = 'allow';
      if (path === '/documents' || path.startsWith('/documents/')) {
        if (grantEvaluation.covered && grantEvaluation.refusal) {
          const refusal = grantEvaluation.refusal;
          const response = refusalResponse(refusal);
          for (const [name, value] of responseHeaders.entries()) {
            response.headers.append(name, value);
          }
          return response;
        }
        const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
        const queryable = pool;
        access = await decideDocumentAccess(
          action,
          effectiveOwnerId,
          (stageId) => readStageMeta(queryable, stageId),
          (stageId) =>
            pool
              .query('SELECT 1 FROM document_stages WHERE id = $1', [stageId])
              .then((result) => result.rows.length > 0),
          (stageId) => readStageMeta(queryable, stageId),
        );
        // Teaching package pre-check (the in-tx fence is authoritative; this
        // supplies the status code for the common case). Runs after the access
        // decision, only for mutating document actions it allowed.
        if (
          access === 'allow' &&
          (action.kind === 'create' || action.kind === 'write' || action.kind === 'delete')
        ) {
          try {
            await assertStageWritable(queryable, {
              stageId: action.stageId,
              mode: action.kind === 'write' ? 'mutate' : action.kind,
            });
          } catch (error) {
            if (isTeachingPackageStageLockedError(error)) {
              const response = jsonError(423, 'STAGE_LOCKED', error.message);
              for (const [name, value] of responseHeaders.entries()) {
                response.headers.append(name, value);
              }
              return response;
            }
            throw error;
          }
          // Q-14 (Quran/hadith plan): a write that changes a pinned verse or
          // hadith of a package is refused before the store runs.
          const sacred = await sacredTextEditRefusal(request, path, queryable);
          if (sacred) {
            const response = Response.json(
              {
                error: {
                  code: sacred.code,
                  message: sacred.message,
                  details: { scenes: sacred.scenes },
                },
              },
              { status: sacred.status },
            );
            for (const [name, value] of responseHeaders.entries()) {
              response.headers.append(name, value);
            }
            return response;
          }
          // ED-3 (critical items, 27 Nov 2026): a write that takes the only page of a
          // lesson flow position away is refused before the store runs.
          const emptied = await flowPositionDeleteRefusal(request, path, queryable);
          if (emptied) {
            const response = Response.json(
              {
                error: {
                  code: emptied.code,
                  message: emptied.message,
                  details: { positions: emptied.positions, scenes: emptied.scenes },
                },
              },
              { status: emptied.status },
            );
            for (const [name, value] of responseHeaders.entries()) {
              response.headers.append(name, value);
            }
            return response;
          }
        }
      } else if (grantEvaluation.covered && grantEvaluation.refusal) {
        const refusal = grantEvaluation.refusal;
        const response = refusalResponse(refusal);
        for (const [name, value] of responseHeaders.entries()) {
          response.headers.append(name, value);
        }
        return response;
      }

      // Mandatory revision preconditions (single-slide-regeneration-plan §11):
      // a grant-delegated write that can replace or delete a Scene must say
      // which revisions it is based on. Without them nothing is written — an
      // old client never falls back to last-writer-wins. Owner (non-grant)
      // writes are untouched.
      const preconditionTarget =
        delegated && grantEvaluation.covered && grantEvaluation.mode === 'documents'
          ? revisionPreconditionTarget(request.method, path)
          : null;
      const preconditionState: RevisionPreconditionState = {};
      let revisionFence: DocumentMutationFence | undefined;
      if (preconditionTarget && access === 'allow') {
        const expected = parseExpectedSceneRevs(request.headers.get(EXPECTED_SCENE_REVS_HEADER));
        if (!expected) {
          const response = jsonError(
            428,
            'PRECONDITION_REQUIRED',
            `this write must carry the ${EXPECTED_SCENE_REVS_HEADER} revisions it is based on; reload the editor`,
          );
          for (const [name, value] of responseHeaders.entries()) {
            response.headers.append(name, value);
          }
          return response;
        }
        revisionFence = revisionPreconditionFence(preconditionTarget, expected, preconditionState);
      }
      // GTP final closure (fix pass): assessment authority on every document write that
      // replaces or removes a scene (grant-delegated or not), inside the write transaction.
      const authorityState: AssessmentAuthorityState = {};
      const authorityFence: DocumentMutationFence | undefined =
        access === 'allow' &&
        (action.kind === 'create' || action.kind === 'write' || action.kind === 'delete')
          ? assessmentAuthorityFence(authorityState)
          : undefined;
      // The board validation of an authorized edit, on every document write that replaces
      // a scene (whole document or one scene), inside the same write transaction.
      const boardFence: DocumentMutationFence | undefined =
        access === 'allow' && (action.kind === 'create' || action.kind === 'write')
          ? lectureBoardValidationFence()
          : undefined;
      const whiteboardEditState: WhiteboardEditState = {};
      const whiteboardEditFence =
        access === 'allow' &&
        delegated &&
        grantEvaluation.covered &&
        grantEvaluation.mode === 'documents' &&
        (action.kind === 'create' || action.kind === 'write')
          ? whiteboardDraftEditFence(
              grantEvaluation.grant,
              Boolean(revisionFence),
              whiteboardEditState,
            )
          : undefined;

      let response =
        access === 'not-found'
          ? jsonError(404, 'DOCUMENT_NOT_FOUND', '@openmaic/storage: document not found')
          : await runNodeHandler(
              await createPersistenceHandler(
                connectionString,
                effectiveOwnerId,
                access,
                deps.poolFactory,
                grantEvaluation.covered &&
                  grantEvaluation.mode === 'runtime' &&
                  !grantEvaluation.refusal
                  ? grantEvaluation.runtimeLearnerKey
                  : undefined,
                revisionFence,
                authorityFence,
                boardFence,
                whiteboardEditFence,
                grantEvaluation.covered && grantEvaluation.mode === 'assets'
                  ? grantEvaluation.assetPrincipal
                  : undefined,
              ),
              request,
            );
      if (response.ok && action.kind === 'read') {
        const { pool } = await getServerPersistenceProvider(connectionString, deps.poolFactory);
        const comparisonGrant =
          delegated &&
          grantEvaluation.covered &&
          grantEvaluation.mode === 'documents' &&
          grantEvaluation.grant.comparisonRevision !== undefined
            ? grantEvaluation.grant
            : null;
        // Recheck after reading the bytes. A revision can change while a current
        // comparison is loading, and an ordinary read cannot follow a relink
        // onto a newly archived Stage even with the development token.
        const allowed = comparisonGrant
          ? await editorGrantCoversStage(pool, comparisonGrant)
          : !(await stageIsArchivedComparisonCandidate(pool, action.stageId));
        if (!allowed) {
          response = jsonError(404, 'DOCUMENT_NOT_FOUND', '@openmaic/storage: document not found');
        }
      }
      if (whiteboardEditState.refusal) {
        const { status, code, message, sceneId } = whiteboardEditState.refusal;
        const refused = Response.json(
          { error: { code, message, ...(sceneId && { details: { sceneId } }) } },
          { status },
        );
        for (const [name, value] of responseHeaders.entries()) {
          refused.headers.append(name, value);
        }
        return refused;
      }
      if (authorityState.refusal) {
        // As the precondition below: the fence recorded its refusal before throwing (the
        // write was rolled back); the storage handler's generic answer is replaced.
        const refusal = authorityState.refusal;
        const refused = Response.json(
          {
            error: {
              code: refusal.code,
              message: refusal.message,
              details: { scenes: refusal.scenes },
            },
          },
          { status: refusal.status },
        );
        for (const [name, value] of responseHeaders.entries()) {
          refused.headers.append(name, value);
        }
        return refused;
      }
      if (preconditionState.refusal) {
        // The fence recorded its refusal before throwing; the storage handler
        // answered it as a generic failure. Replace that answer, whatever its
        // status, with the precondition outcome.
        const refusal = preconditionState.refusal;
        const conflict = Response.json(
          {
            error: {
              code: refusal.code,
              message: refusal.message,
              details: { scenes: refusal.scenes },
            },
          },
          { status: refusal.status },
        );
        for (const [name, value] of responseHeaders.entries()) {
          conflict.headers.append(name, value);
        }
        return conflict;
      }
      if (preconditionTarget && response.ok && preconditionState.resultRevs) {
        // The revisions read inside the write transaction: exactly the bytes
        // this request wrote.
        response.headers.set(
          SCENE_REVS_RESULT_HEADER,
          encodeSceneRevs(preconditionState.resultRevs),
        );
      }
      // RSS 7.5.8 — the learner delivery boundary. A document READ served under
      // a `read` grant (learner and preview) passes through the compliance
      // overlay, which blanks a confirmed MOE-prohibited visual. The stored
      // document is untouched and `write`-grant editors see the original. It is
      // the only read-time transformation of the authoritative document (plus,
      // behind ACCESS_CODE, signed media links for a learner).
      const overlaid =
        request.method === 'GET' &&
        grantEvaluation.covered &&
        !grantEvaluation.refusal &&
        grantEvaluation.mode === 'documents' &&
        grantEvaluation.grant.capability === 'read'
          ? await withLearnerDelivery(
              response,
              grantEvaluation.grant.purpose === 'learner',
              grantEvaluation.grant.exp,
              grantEvaluation.learnerScope ?? null,
              grantEvaluation.grant.purpose === 'learner'
                ? attemptHoldFor(
                    request,
                    grantEvaluation.grant,
                    grantEvaluation.learnerScope ?? null,
                    grantEvaluation.teachingModel ??
                      grantEvaluation.grant.teachingModelVersion ??
                      null,
                    {
                      connectionString,
                      deps,
                    },
                  )
                : null,
              // GTP fix-plan V1.1 F7-followup (owner ruling): `reveal_v1` / `annotate_v1` are
              // honoured only under a g5.v16 grant; any other or unresolved version drops them
              // (fail closed), so pinned g5.v1–g5.v15 projection is unchanged. One rule for the
              // document read and the per-scene read (both served here).
              learnerDeliveryCapabilities(
                parseClientCapabilities(request.headers.get(CLIENT_CAPABILITIES_HEADER)),
                grantEvaluation.teachingModel ?? null,
              ),
              // Expandable whiteboard (plan §4.10): what the lecture board predicate reads of
              // this read, given only here, inside the branch of a successful evaluation of a
              // learner grant. The model is the one the admission resolved; the grant's own
              // claim is never a fallback for it.
              grantEvaluation.grant.purpose === 'learner'
                ? {
                    grant: grantEvaluation.grant,
                    teachingModelVersion: grantEvaluation.teachingModel ?? null,
                  }
                : null,
              () =>
                getServerPersistenceProvider(connectionString, deps.poolFactory).then(
                  ({ pool }) => pool,
                ),
              whiteboardExport,
              completion,
            )
          : response;
      for (const [name, value] of responseHeaders.entries()) overlaid.headers.append(name, value);
      // A grant-covered document read differs by grant (a learner's has no quiz
      // keys; a preview or edit grant's does) at the SAME URL. Never let a shared
      // or browser cache serve one grant's body to another.
      if (
        request.method === 'GET' &&
        grantEvaluation.covered &&
        !grantEvaluation.refusal &&
        grantEvaluation.mode === 'documents'
      ) {
        overlaid.headers.set('Cache-Control', 'private, no-store');
      }
      return overlaid;
    } catch (error) {
      console.error('Embedded persistence route initialization failed', error);
      if (whiteboardExport === 'fallback') return whiteboardExportRefusal('fallback');
      const response = jsonError(
        500,
        'PERSISTENCE_INIT_FAILED',
        'server persistence initialization failed',
      );
      for (const [name, value] of responseHeaders.entries()) response.headers.append(name, value);
      return response;
    }
  });
}

/**
 * The read-time behaviours of a document served under a `read` grant,
 * applied in a fixed order: (1) omit the planner `outline` for a LEARNER grant —
 * planner documents (which also hold `assistancePlan` / `visualPlan`) are not
 * learner delivery; edit and preview grants keep receiving it — (1b) strip
 * quiz grading secrets for a LEARNER grant (`learner-quiz.ts`) — then (2) the
 * compliance overlay — then (3), only while `ACCESS_CODE` gates the media
 * route, sign a LEARNER's classroom-media links until the grant expires (after
 * the overlay, so a held visual stays blank and is never signed). `stage` and
 * `scenes` are otherwise returned as stored. A re-validated learner `scope`
 * (ET-16 c) is signed into every link, so the media route repeats the check.
 */
/**
 * GTP DG1-WP3 T6: the withholding step's inputs for a learner read (whole document or the
 * gated per-scene read). The capability is read from the request; it never authorizes.
 */
function attemptHoldFor(
  request: Request,
  grant: VerifiedEditorGrant,
  scope: LearnerAccessScope | null,
  teachingModelVersion: string | null,
  persistence: { connectionString: string; deps: PersistenceRequestDeps },
): AttemptHold {
  const pool = async () =>
    (await getServerPersistenceProvider(persistence.connectionString, persistence.deps.poolFactory))
      .pool;
  return {
    input: {
      stageId: grant.stageId,
      versionId: grant.versionId,
      tenantId: grant.tenantId,
      scope,
      capable: declaresAttemptRelease(request.headers),
      teachingModelVersion,
    },
    deps: {
      context: async (versionId, tenantId) =>
        cachedStageReleaseContext(await pool(), versionId, tenantId),
      releases: isKafuoIntegrationConfigured()
        ? (body) => getKafuoIntegrationClient().activityReleases(body)
        : null,
      loadScenes: async (stageId) => {
        const { getOwnerScopedDocumentStore } =
          await import('@/lib/server/agent-runtime/owner-scoped-documents');
        const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
        const document = (await store.loadDocument(stageId)) as {
          stage?: { subjectCode?: unknown };
          scenes?: unknown[];
        } | null;
        if (!document?.scenes) return null;
        // Review N3: the per-scene body carries no Stage; its subject comes from here.
        const subject = document.stage?.subjectCode;
        return {
          scenes: document.scenes as never,
          stageSubjectCode: typeof subject === 'string' ? subject : null,
        };
      },
      // GTP remediation GT-02: the durable new-content marker decides a Stage-load failure
      // (fail closed); a new-content read records it for the media route's cold failures.
      knownNewContent: isMarkedProtectedStage,
      markNewContent: markProtectedStage,
    },
  };
}

interface AttemptHold {
  input: Omit<LearnerAttemptHoldInput, 'body'>;
  deps: LearnerAttemptHoldDeps;
}

interface AuthorizedLearnerRead {
  grant: VerifiedEditorGrant;
  teachingModelVersion: string | null;
}

interface AuthorizedWhiteboardNarration {
  stageId: string;
  sceneId: string;
  episodeId: string;
  predecessors: WhiteboardBridgeEpisode[];
  value: Pick<
    NonNullable<ReturnType<typeof stepNarrationPlaybackFor>>['plan'],
    'stepId' | 'durationMs' | 'sentences'
  > & {
    audioUrl: string;
    timeline: NonNullable<ReturnType<typeof stepNarrationPlaybackFor>>['timeline'];
    lastVisibleSentenceId?: string;
    cursorVersion?: number;
    versionId?: string;
    /** What this learner already heard, to hear a step again. Never what follows. */
    replay?: {
      clips: ReleasedWhiteboardClip[];
      sections: { stepId: string; title: string }[];
    };
    activeHold?: {
      kind: 'activity' | 'pause';
      action: Record<string, unknown>;
      widgetInput?: { stepId: string; widgetId: string; opIndex: number };
      autoPauseRemainingMs?: number | null;
    };
  };
}

type ReleasedWhiteboardClip = Pick<
  ReturnType<typeof releasedStepClipsFor>[number]['plan'],
  'stepId' | 'durationMs' | 'sentences'
> & {
  audioUrl: string;
  timeline: ReturnType<typeof releasedStepClipsFor>[number]['timeline'];
};

interface AuthorizedLeadingWhiteboardPause {
  stageId: string;
  sceneId: string;
  value: {
    versionId: string;
    cursorVersion: number;
    action: Pick<PauseAction, 'id' | 'type' | 'purpose' | 'resume'>;
    autoPauseRemainingMs?: number | null;
  };
}

type WhiteboardExportKind = 'state' | 'pdf' | 'fallback';

function whiteboardExportRefusal(kind: WhiteboardExportKind): Response {
  return Response.json(
    {
      error:
        kind === 'fallback'
          ? { code: 'WHITEBOARD_FALLBACK_NOT_AVAILABLE', message: 'Board still unavailable' }
          : kind === 'state'
            ? { code: 'WHITEBOARD_STATE_NOT_AVAILABLE', message: 'Board state unavailable' }
            : { code: 'WHITEBOARD_PDF_NOT_AVAILABLE', message: 'Board PDF unavailable' },
    },
    { status: 404, headers: { 'Cache-Control': 'private, no-store' } },
  );
}

async function staffPreviewWhiteboardDelivery(
  body: unknown,
  authorization: AuthorizedLearnerRead | null,
  scope: LearnerAccessScope | null,
  heldSceneIds: readonly string[],
  capabilities: ReadonlySet<string>,
  getPool: () => Promise<Queryable>,
  whiteboardExport: WhiteboardExportKind | null,
  completion: object | null,
): Promise<
  | {
      programs: ReturnType<typeof authorizedWhiteboardSceneProjections>;
      runtimeDigest?: string;
      gradedQuizIds?: ReadonlySet<string>;
      /** The current board, while its stop still waits for the learner. */
      openHoldSceneId?: string;
      rasters?: ReadonlyMap<string, readonly WhiteboardLearnerRaster[]>;
      narration?: AuthorizedWhiteboardNarration;
      leadingPause?: AuthorizedLeadingWhiteboardPause;
      state?: ReturnType<typeof authorizedWhiteboardStateExport>;
      pdf?: ReturnType<typeof authorizedWhiteboardPdfExport>;
      fallback?: Awaited<ReturnType<typeof authorizedLearnerRendition>>;
    }
  | undefined
> {
  // B12/Wave 2 G2. Leave off until the signed Stage and player pass release qualification.
  if (
    process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true' ||
    !authorization ||
    authorization.grant.purpose !== 'learner' ||
    authorization.grant.capability !== 'read' ||
    !scope ||
    !isBoardLearnerGrant(authorization.grant) ||
    !allowsDevelopmentVisualActions({ version: authorization.teachingModelVersion }) ||
    !capabilities.has(WHITEBOARD_EPISODE_CAPABILITY) ||
    !isRecord(body)
  )
    return undefined;
  const responseScenes: unknown[] = Array.isArray(body.scenes) ? body.scenes : [body];
  if (!responseScenes.some((scene) => isRecord(scene) && scene.type === 'whiteboard-episode')) {
    return undefined;
  }
  const { grant } = authorization;
  try {
    const pool = await getPool();
    const version = await readVersion(pool, grant.versionId, { tenantId: grant.tenantId });
    if (
      !version ||
      version.currentStageId !== grant.stageId ||
      version.teachingMode !== 'whiteboard' ||
      !LEARNER_HANDOFF_STATUSES.some((status) => status === version.status) ||
      version.teachingModel.version !== authorization.teachingModelVersion ||
      version.submittedStageRev === null
    )
      return undefined;

    const checkpoint = await readLearnerSceneCheckpoint(grant, scope);
    if (!checkpoint) return undefined;
    const freshness = await readStageFreshnessManifest(grant.stageId, pool);
    if (freshness.rev !== version.submittedStageRev) return undefined;
    const scenes = await readStageScenesOn(pool, grant.stageId);
    const runtime = await whiteboardEvidenceRuntimeHash(scenes);
    const byId = new Map(scenes.map((scene) => [scene.id, scene] as const));
    let currentProof:
      | {
          position: WhiteboardLearnerPosition;
          programDigest: string;
          sentenceCursor?: VerifiedNativeSentenceCursor;
          cursorVersion?: number;
          autoPauseRemainingMs?: number | null;
        }
      | undefined;
    let leadingPause: AuthorizedLeadingWhiteboardPause | undefined;
    const heldAfter = new Set<string>();
    const currentScene = byId.get(checkpoint.currentSceneId);
    if (
      currentScene?.type === 'whiteboard-episode' &&
      responseScenes.some((scene) => isRecord(scene) && scene.id === currentScene.id)
    ) {
      const metadata = deriveNativeEpisodeProgressMetadata(currentScene, {
        stageId: grant.stageId,
        stageRevision: freshness.rev,
        submittedStageRevision: version.submittedStageRev,
        sentenceContinuation: hasNativeParticipation(scenes),
      });
      if (metadata) {
        for (const { afterSentenceId } of metadata.sentenceHolds ?? [])
          if (afterSentenceId) heldAfter.add(afterSentenceId);
        const sentences =
          metadata.sentenceSpans && capabilities.has(WHITEBOARD_SENTENCE_HOLD_CAPABILITY)
            ? await readLearnerNativeSentenceCheckpoint(grant, scope)
            : null;
        const proof = sentences ?? (await readLearnerNativeStepCheckpoint(grant, scope));
        const position = proof?.nativeEpisode;
        if (
          proof &&
          proof.currentSceneId === currentScene.id &&
          proof.previousSceneIds.length === checkpoint.previousSceneIds.length &&
          proof.previousSceneIds.every((id, index) => id === checkpoint.previousSceneIds[index]) &&
          position?.episodeId === metadata.episodeId &&
          position.stageRevision === metadata.stageRevision &&
          position.programDigest === metadata.programDigest
        ) {
          if (position.lastVisibleStepId === null) {
            const initial = sentences?.nativeEpisode;
            const pending = metadata.sentenceHolds?.find(
              ({ actionId, afterSentenceId }) =>
                actionId === initial?.activeHoldActionId && afterSentenceId === null,
            );
            const action = currentScene.actions?.find(({ id }) => id === pending?.actionId);
            if (
              !whiteboardExport &&
              initial?.lastVisibleSentenceId === null &&
              initial.cursorVersion !== undefined &&
              initial.cursorVersion > 0 &&
              pending?.kind === 'pause' &&
              pending.resume === initial.activePauseResume &&
              action?.type === 'pause' &&
              action.resume === pending.resume &&
              !heldSceneIds.includes(currentScene.id) &&
              capabilities.has(whiteboardRuntimeCapability(runtime)) &&
              currentWhiteboardRenderedEvidence(grant.stageId, currentScene, scenes, runtime)
            ) {
              leadingPause = {
                stageId: grant.stageId,
                sceneId: currentScene.id,
                value: {
                  versionId: version.id,
                  cursorVersion: initial.cursorVersion,
                  action: {
                    id: action.id,
                    type: 'pause',
                    purpose: action.purpose,
                    resume: action.resume,
                  },
                  ...(action.resume === 'auto' && {
                    autoPauseRemainingMs: initial.autoPauseRemainingMs ?? null,
                  }),
                },
              };
            }
          } else if (metadata.stepIds.includes(position.lastVisibleStepId)) {
            const sentenceCursor =
              sentences && verifyNativeSentenceCursor(metadata, sentences.nativeEpisode);
            const allowedOpIndices =
              sentenceCursor &&
              nativeSentencePrefixOpIndices(
                currentScene,
                position.lastVisibleStepId,
                sentenceCursor,
              );
            if (!sentences || (sentenceCursor && allowedOpIndices)) {
              currentProof = {
                position: {
                  episodeId: position.episodeId,
                  lastVisibleStepId: position.lastVisibleStepId,
                  firstHeldStepId: sentenceCursor ? null : metadata.firstUnverifiedStepId,
                  ...(sentenceCursor &&
                    allowedOpIndices && {
                      sentenceBoundary: {
                        lastVisibleSentenceId: sentenceCursor.lastVisibleSentenceId,
                        allowedOpIndices,
                        holdOpen: sentenceCursor.activeHoldActionId !== null,
                      },
                    }),
                },
                programDigest: metadata.programDigest,
                ...(sentenceCursor && {
                  sentenceCursor,
                  cursorVersion: sentences?.nativeEpisode.cursorVersion,
                  ...(sentences?.nativeEpisode.activePauseResume === 'auto' && {
                    autoPauseRemainingMs: sentences.nativeEpisode.autoPauseRemainingMs ?? null,
                  }),
                }),
              };
            }
          }
        }
      }
    }
    let sourceStepOpIndices: readonly number[] | undefined;
    let sourceOpIndices: ReadonlyMap<string, readonly number[]> | undefined;
    const projectionBody = whiteboardExport
      ? { scenes: scenes.map((scene) => (scene.id === body.id ? body : scene)) }
      : body;
    const verifiedNativePredecessors = new Set<string>();
    if (currentProof?.sentenceCursor) {
      for (const previousId of checkpoint.previousSceneIds) {
        const previous = byId.get(previousId);
        if (!previous) continue;
        const metadata = deriveNativeEpisodeProgressMetadata(previous, {
          stageId: grant.stageId,
          stageRevision: freshness.rev,
          submittedStageRevision: version.submittedStageRev,
        });
        if (metadata?.sentenceHolds?.length && metadata.firstUnverifiedSentenceId === null) {
          verifiedNativePredecessors.add(previousId);
        }
      }
    }
    const projection = {
      stageId: grant.stageId,
      versionId: version.id,
      checkpoint,
      scenes,
      heldSceneIds,
      currentPosition: currentProof?.position,
      verifiedNativePredecessors,
      includePredecessors: !whiteboardExport,
      includeCurrentCues: !whiteboardExport,
      capabilities,
      runtimeDigestFor: (sceneId: string) => {
        const scene = byId.get(sceneId);
        return scene && currentWhiteboardRenderedEvidence(grant.stageId, scene, scenes, runtime)
          ? runtime
          : null;
      },
    };
    const rememberIndices = (
      indices: readonly number[],
      all: ReadonlyMap<string, readonly number[]>,
    ) => {
      sourceStepOpIndices = indices;
      sourceOpIndices = all;
    };
    const sourceOps = new Map<string, readonly WhiteboardOp[]>();
    let programs = authorizedWhiteboardSceneProjections(
      projectionBody,
      whiteboardExport
        ? projection
        : { ...projection, onSourceOps: (id, ops) => sourceOps.set(id, ops) },
      rememberIndices,
    );
    const rasters = new Map<string, readonly WhiteboardLearnerRaster[]>();
    if (!whiteboardExport && currentScene && programs.size) {
      const sources = await readLearnerRasters(pool, grant.stageId, runtime, scenes, programs, {
        currentSceneId: currentScene.id,
        sourceOps,
      });
      if (
        sources.size &&
        (await readStageFreshnessManifest(grant.stageId, pool)).rev === freshness.rev
      ) {
        sourceStepOpIndices = undefined;
        programs = authorizedWhiteboardSceneProjections(
          projectionBody,
          {
            ...projection,
            imageRefsFor: (sceneId) =>
              new Map(
                [...(sources.get(sceneId) ?? [])].map(([path, raster]) => [path, raster.ref]),
              ),
          },
          rememberIndices,
        );
        for (const [sceneId, program] of programs) {
          const used = new Set(
            program.steps.flatMap(({ ops }) =>
              ops.flatMap((op) => (op.op === 'image' ? [op.src] : [])),
            ),
          );
          const assets = [...(sources.get(sceneId)?.values() ?? [])].filter(({ ref }) =>
            used.has(ref),
          );
          if (assets.length) rasters.set(sceneId, assets);
        }
      }
    }
    const delivery = {
      programs,
      // Select from the full approved stage even when only a legacy prefix is visible.
      ...(scenes.some(
        ({ content }) =>
          content.type === 'whiteboard-episode' &&
          (content.program.guidedBoard || content.program.boardLinks || content.program.boardView),
      ) && { runtimeDigest: runtime }),
      gradedQuizIds: new Set(checkpoint.quizAttemptProof?.sceneIds),
      ...(currentProof?.position.sentenceBoundary?.holdOpen && {
        openHoldSceneId: checkpoint.currentSceneId,
      }),
      ...(rasters.size ? { rasters } : {}),
      ...(leadingPause && { leadingPause }),
    };
    if (!currentScene || !currentProof) return delivery;
    const program = programs.get(currentScene.id);

    // Existing fallback and state captures are reviewed at authored step ends.
    const endsAtSentence = currentProof.sentenceCursor?.lastVisibleSentenceId;
    if (
      whiteboardExport &&
      endsAtSentence &&
      currentScene.type === 'whiteboard-episode' &&
      currentScene.content.program.steps
        .find(({ id }) => id === currentProof.position.lastVisibleStepId)
        ?.sentences.at(-1)?.id !== endsAtSentence
    )
      return delivery;

    if (whiteboardExport === 'fallback') {
      const fallback =
        completion &&
        (await authorizedLearnerRendition({
          pool,
          grant,
          scope,
          version,
          stageRevision: freshness.rev,
          scene: currentScene,
          scenes,
          runtimeSha256: runtime,
          programs,
          projectImageRefs: (refs) =>
            authorizedWhiteboardSceneProjections(projectionBody, {
              ...projection,
              imageRefsFor: (sceneId) => refs.get(sceneId),
            }),
          position: currentProof.position,
          programDigest: currentProof.programDigest,
          previousSceneIds: checkpoint.previousSceneIds,
          observation: completion,
          ...(currentProof.sentenceCursor && {
            sentenceCheckpoint: {
              cursor: currentProof.sentenceCursor,
              version: currentProof.cursorVersion,
            },
          }),
        }));
      return { programs, fallback };
    }

    if (whiteboardExport) {
      const exportInput = {
        stageId: grant.stageId,
        stageRevision: freshness.rev,
        sceneId: currentScene.id,
        scenes,
        runtimeSha256: runtime,
        programs,
      };
      return {
        programs,
        ...(whiteboardExport === 'state'
          ? { state: authorizedWhiteboardStateExport(exportInput) }
          : { pdf: authorizedWhiteboardPdfExport(exportInput) }),
      };
    }

    const stepId = currentProof.position.lastVisibleStepId;
    if (program?.steps.at(-1)?.id !== stepId || !sourceStepOpIndices) return delivery;

    try {
      const playback = stepNarrationPlaybackFor(
        currentScene,
        stepId,
        sourceStepOpIndices,
        currentProof.sentenceCursor,
      );
      if (!playback || !(await prepareStepNarration(grant.stageId, playback.plan))) {
        return delivery;
      }
      const { plan, timeline, hold } = playback;
      const audioUrl = signNativeStepAudio(
        grant,
        {
          sceneId: currentScene.id,
          stepId,
          stageRevision: freshness.rev,
          programDigest: currentProof.programDigest,
          ...(currentProof.sentenceCursor && { sentenceCursor: currentProof.sentenceCursor }),
        },
        plan.fileName,
      );
      if (!audioUrl) return delivery;
      const holdAction = hold && currentScene.actions?.find(({ id }) => id === hold.actionId);
      let activeHold: AuthorizedWhiteboardNarration['value']['activeHold'];
      if (holdAction?.type === 'pause') {
        const { id, purpose, resume, durationMs } = holdAction;
        activeHold = {
          kind: 'pause',
          action: {
            id,
            type: 'pause',
            purpose,
            resume,
            durationMs,
            ...(holdAction.allowContinue === true && { allowContinue: true }),
          },
          ...(resume === 'auto' && {
            autoPauseRemainingMs: currentProof.autoPauseRemainingMs ?? null,
          }),
        };
      } else if (isActivityAction(holdAction)) {
        const {
          help: _withheldHelp,
          title: _withheldTitle,
          ...action
        } = learnerActivityAction(holdAction);
        const input = hold?.widgetInput;
        const widgetStep = input && program.steps.find(({ id }) => id === input.stepId);
        const opIndex =
          input &&
          widgetStep?.ops.findIndex((op) => op.op === 'widget' && op.id === input.widgetId);
        if (input && (opIndex === undefined || opIndex < 0)) return delivery;
        activeHold = {
          kind: 'activity',
          action,
          ...(input &&
            opIndex !== undefined &&
            opIndex >= 0 && {
              widgetInput: { stepId: input.stepId, widgetId: input.widgetId, opIndex },
            }),
        };
      }
      if (hold && !activeHold) return delivery;
      // A measured board can be traced, and a released step heard again. Older boards, whose
      // players never ask, keep exactly the delivery they had.
      let replay: AuthorizedWhiteboardNarration['value']['replay'];
      if (program.boardView && sourceOpIndices) {
        const pin = {
          sceneId: currentScene.id,
          stageRevision: freshness.rev,
          programDigest: currentProof.programDigest,
          position: currentProof.sentenceCursor ? ('sentence' as const) : ('step' as const),
        };
        const clips = releasedStepClipsFor(
          currentScene,
          sourceOpIndices,
          currentProof.sentenceCursor,
        ).flatMap(({ plan: clip, timeline: windows }) => {
          const url = signNativeReplayAudio(
            grant,
            {
              ...pin,
              stepId: clip.stepId,
              sentenceCursor: {
                lastVisibleSentenceId: clip.sentences.at(-1)!.sentenceId,
                activeHoldActionId: null,
              },
            },
            clip.fileName,
          );
          return url
            ? [
                {
                  stepId: clip.stepId,
                  audioUrl: url,
                  durationMs: clip.durationMs,
                  sentences: clip.sentences,
                  timeline: windows,
                },
              ]
            : [];
        });
        if (clips.length)
          replay = { clips, sections: whiteboardSections(program.steps, heldAfter) };
      }
      const predecessors = checkpoint.previousSceneIds.flatMap((id) => {
        const previous = programs.get(id);
        if (!previous) return [];
        const assets = rasters.get(id);
        return [
          {
            episodeId: previous.episodeId,
            program: previous,
            ...(assets && { rasters: [...assets] }),
          },
        ];
      });
      return {
        ...delivery,
        narration: {
          stageId: grant.stageId,
          sceneId: currentScene.id,
          episodeId: currentProof.position.episodeId,
          predecessors,
          value: {
            stepId,
            audioUrl,
            durationMs: plan.durationMs,
            sentences: plan.sentences,
            timeline,
            ...(endsAtSentence && { lastVisibleSentenceId: endsAtSentence }),
            ...(endsAtSentence && { versionId: version.id }),
            ...(currentProof.cursorVersion !== undefined && {
              cursorVersion: currentProof.cursorVersion,
            }),
            ...(activeHold && { activeHold }),
            ...(replay && { replay }),
          },
        },
      };
    } catch {
      // The approved board remains available when its audio cannot be issued.
      return delivery;
    }
  } catch {
    // An unavailable checkpoint, revision, or pinned runtime leaves WB-C04 in force.
    return undefined;
  }
}

function withWhiteboardRuntimeAssets(
  body: unknown,
  rasters?: ReadonlyMap<string, readonly WhiteboardLearnerRaster[]>,
  runtimeDigest?: string,
): unknown {
  if (!isRecord(body)) return body;
  function attach(scene: unknown): unknown {
    if (
      !isRecord(scene) ||
      scene.type !== 'whiteboard-episode' ||
      typeof scene.id !== 'string' ||
      !isRecord(scene.content) ||
      scene.content.type !== 'whiteboard-episode' ||
      !isRecord(scene.content.program)
    )
      return scene;
    const assets = rasters?.get(scene.id);
    if (!assets && !runtimeDigest) return scene;
    return {
      ...scene,
      content: {
        ...scene.content,
        ...(assets && { rasters: assets }),
        ...(runtimeDigest && { runtimeDigest }),
      },
    };
  }
  return Array.isArray(body.scenes) ? { ...body, scenes: body.scenes.map(attach) } : attach(body);
}

/** Attach only to the same projected scene in the two persistence GET shapes. */
function withWhiteboardStepNarration(
  body: unknown,
  narration: AuthorizedWhiteboardNarration,
): unknown {
  if (!isRecord(body)) return body;
  function attach(scene: unknown): unknown {
    if (
      !isRecord(scene) ||
      scene.id !== narration.sceneId ||
      scene.stageId !== narration.stageId ||
      scene.type !== 'whiteboard-episode' ||
      !isRecord(scene.content) ||
      scene.content.type !== 'whiteboard-episode' ||
      scene.content.formatVersion !== 1 ||
      !isRecord(scene.content.program) ||
      scene.content.program.episodeId !== narration.episodeId ||
      !Array.isArray(scene.content.program.steps)
    )
      return scene;
    const lastStep: unknown = scene.content.program.steps.at(-1);
    if (!isRecord(lastStep) || lastStep.id !== narration.value.stepId) return scene;
    return {
      ...scene,
      content: {
        ...scene.content,
        narration: narration.value,
        ...(narration.predecessors.length && { predecessors: narration.predecessors }),
      },
    };
  }
  return Array.isArray(body.scenes) ? { ...body, scenes: body.scenes.map(attach) } : attach(body);
}

/** A leading pause authorizes only its controls, before the first sentence. */
function withLeadingWhiteboardPause(
  body: unknown,
  pause: AuthorizedLeadingWhiteboardPause,
): unknown {
  if (!isRecord(body)) return body;
  function attach(scene: unknown): unknown {
    if (
      !isRecord(scene) ||
      scene.id !== pause.sceneId ||
      scene.stageId !== pause.stageId ||
      scene.type !== 'whiteboard-episode' ||
      !isRecord(scene.content) ||
      scene.content.type !== 'whiteboard-episode' ||
      scene.content.unavailable !== 'not_yet_supported'
    )
      return scene;
    return { ...scene, content: { ...scene.content, pauseHold: pause.value } };
  }
  return Array.isArray(body.scenes) ? { ...body, scenes: body.scenes.map(attach) } : attach(body);
}

async function withLearnerDelivery(
  response: Response,
  learner: boolean,
  grantExpMs: number,
  scope: LearnerAccessScope | null,
  hold: AttemptHold | null,
  capabilities: ReadonlySet<string>,
  /**
   * Expandable whiteboard (plan §4.10): the grant and the resolved Teaching Model of a
   * LEARNER read whose evaluation succeeded; `null` for every other read.
   */
  learnerRead: AuthorizedLearnerRead | null,
  getPool: () => Promise<Queryable>,
  whiteboardExport: WhiteboardExportKind | null,
  completion: object | null,
): Promise<Response> {
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    return whiteboardExport ? whiteboardExportRefusal(whiteboardExport) : response;
  }
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  if (body === undefined)
    return whiteboardExport ? whiteboardExportRefusal(whiteboardExport) : response;
  let delivered = body;
  if (learner && typeof body === 'object' && body !== null && 'outline' in body) {
    const { outline: _planner, ...learnerDocument } = body as Record<string, unknown>;
    delivered = learnerDocument;
  }
  // (1a) GTP DG1-WP3 T6: held activities withheld (before any link is signed), then the
  // quiz keys stripped from whatever is delivered.
  let signLinks = false;
  let heldSceneIds: readonly string[] = [];
  if (learner && hold) {
    try {
      const stageSubjectCode = (delivered as { stage?: { subjectCode?: unknown } } | null)?.stage
        ?.subjectCode;
      const held = await applyLearnerAttemptHold(
        {
          ...hold.input,
          body: delivered,
          ...(typeof stageSubjectCode === 'string' ? { stageSubjectCode } : {}),
        },
        hold.deps,
      );
      delivered = held.body as typeof delivered;
      signLinks = held.signLinks;
      heldSceneIds = held.heldSceneIds;
    } catch (error) {
      // Review M1: the held set could not be computed; never deliver what it might hold.
      if (error instanceof AttemptHoldUnavailable) {
        if (whiteboardExport) return whiteboardExportRefusal(whiteboardExport);
        return Response.json(
          {
            success: false,
            error: {
              code: 'ATTEMPT_HOLD_UNAVAILABLE',
              message: 'the lesson cannot be delivered right now; retry',
            },
          },
          { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' } },
        );
      }
      throw error;
    }
  }
  const whiteboardDelivery =
    learner && hold
      ? await staffPreviewWhiteboardDelivery(
          delivered,
          learnerRead,
          scope,
          heldSceneIds,
          capabilities,
          getPool,
          whiteboardExport,
          completion,
        )
      : undefined;
  if (whiteboardExport === 'fallback') {
    return whiteboardDelivery?.fallback
      ? Response.json(whiteboardDelivery.fallback, {
          headers: { 'Cache-Control': 'private, no-store' },
        })
      : whiteboardExportRefusal('fallback');
  }
  if (whiteboardExport === 'pdf') {
    return whiteboardDelivery?.pdf
      ? Response.json(whiteboardDelivery.pdf, { headers: { 'Cache-Control': 'private, no-store' } })
      : whiteboardExportRefusal('pdf');
  }
  if (whiteboardExport === 'state') {
    if (!whiteboardDelivery?.state) return whiteboardExportRefusal('state');
    return Response.json(whiteboardDelivery.state, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': 'attachment; filename="whiteboard-state.json"',
      },
    });
  }
  // (1a') GTP DG4 delivery compatibility (AD-6): the DG4 visual additions (`annotate`,
  // `reveal`, `target`, `anchor`, measured durations) reach a LEARNER only when the client
  // declares their capability; everyone else gets today's delivery. The identity for a
  // document without them. Preview and edit grants read the Stage unchanged (DEC-03 c).
  if (learner) delivered = projectDeliveryFor(delivered, capabilities) as typeof delivered;
  // (1b) A LEARNER grant never receives quiz grading secrets: answer keys,
  // explanations, rubrics. Every quiz payload is rebuilt through an allowlist
  // (always a new object, so the identity check below cannot short-circuit to
  // the unsanitized bytes); grading happens server-side via
  // `POST /api/teaching-packages/{versionId}/quiz-grades`.
  if (learner)
    delivered = sanitizeLearnerDelivery(
      delivered,
      whiteboardDelivery?.programs,
      whiteboardDelivery?.openHoldSceneId,
      whiteboardDelivery?.gradedQuizIds,
    ) as typeof delivered;
  // (1c) Owner D-5 (lecture whiteboard plan §5.8): a LEARNER grant reads every scene
  // without its `wb_*` Actions; the speech stands alone. Editor grants read it unchanged.
  // Expandable whiteboard (plan §4.10): the reviewer's verdict (`visualValidation`) is
  // removed for EVERY learner, and the `wb_*` Actions are kept for exactly one read: a staff
  // preview grant, the g5.v16 model the admission resolved, and a client that declared
  // `lecture_board_v1` (the set after the version filter). The hold above has already decided
  // which actions of a held scene are in the body; nothing is added back here.
  const boardRead =
    learner &&
    learnerRead !== null &&
    lectureBoardDeliveryFor({
      grant: learnerRead.grant,
      teachingModelVersion: learnerRead.teachingModelVersion,
      capabilities,
    });
  if (learner) {
    delivered = (
      boardRead
        ? withoutVisualValidationDelivery(delivered)
        : withoutLectureBoardDelivery(delivered)
    ) as typeof delivered;
  }
  let overlaid: unknown = await applyComplianceOverlay(delivered, await getVerdictStore());
  // D6 (c): a protected file needs a signed link even without ACCESS_CODE. Review N2
  // (R-292): the media route enforces only on a Stage with new content, so exactly those
  // reads sign every link (`signLinks`); a Stage with no new content keeps today's links.
  // Review m9: a pinned-delivery change in open mode, to verify on mobile.
  // GTP fix-plan V1.1 A3 rule 1: on a new-content Stage (`signLinks`) a scoped link also
  // binds the signing version (v3); every other read signs exactly as before.
  if (learner && (process.env.ACCESS_CODE || signLinks)) {
    overlaid = signLearnerMediaUrls(
      overlaid,
      Math.floor(grantExpMs / 1000),
      scope,
      signLinks && hold ? hold.input.versionId : null,
    );
  }
  // Native step links use their own proof and signature envelope.
  if (whiteboardDelivery?.narration) {
    overlaid = withWhiteboardStepNarration(overlaid, whiteboardDelivery.narration);
  }
  if (whiteboardDelivery?.leadingPause) {
    overlaid = withLeadingWhiteboardPause(overlaid, whiteboardDelivery.leadingPause);
  }
  if (whiteboardDelivery?.rasters || whiteboardDelivery?.runtimeDigest) {
    overlaid = withWhiteboardRuntimeAssets(
      overlaid,
      whiteboardDelivery.rasters,
      whiteboardDelivery.runtimeDigest,
    );
  }
  // Expandable whiteboard (plan §4.10, §4.14): the decision that kept the board also names
  // the session's player runtime, on this same response. Set only here, on a projected 2xx
  // body: a refusal, a hold that could not be computed and every other read carry no such
  // header. A held scene may carry it with no board action in its body.
  if (overlaid === body) {
    setLectureBoardRuntime(response.headers, boardRead);
    return response;
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('etag');
  if (
    whiteboardDelivery?.rasters ||
    whiteboardDelivery?.runtimeDigest ||
    whiteboardDelivery?.leadingPause
  )
    headers.set('cache-control', 'private, no-store');
  setLectureBoardRuntime(headers, boardRead);
  return new Response(JSON.stringify(overlaid), { status: response.status, headers });
}

/** The runtime header is on a projected read exactly when the lecture board predicate held. */
function setLectureBoardRuntime(headers: Headers, boardRead: boolean): void {
  if (boardRead) headers.set(LECTURE_BOARD_RUNTIME_HEADER, EXPANDABLE_LECTURE_BOARD_RUNTIME);
  else headers.delete(LECTURE_BOARD_RUNTIME_HEADER);
}

export const GET = (request: Request) => handlePersistenceRequest(request);
export const POST = (request: Request) => handlePersistenceRequest(request);
export const PUT = (request: Request) => handlePersistenceRequest(request);
export const PATCH = (request: Request) => handlePersistenceRequest(request);
export const DELETE = (request: Request) => handlePersistenceRequest(request);
