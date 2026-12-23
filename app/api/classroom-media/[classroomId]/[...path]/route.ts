import { constants, promises as fs, createReadStream, type ReadStream } from 'fs';
import path from 'path';
import { readStageFreshnessManifest } from '@openmaic/storage';
import { NextRequest, NextResponse } from 'next/server';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { readVersion } from '@/lib/persistence/teaching-package';
import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';
import { parseRangeHeader } from '@/lib/server/http-range';
import { verifyAccessToken } from '@/lib/server/access-token';
import { createLogger } from '@/lib/logger';
import {
  type ClassroomMediaSignature,
  type MediaAccessScope,
  readClassroomMediaSignature,
  readGatedClassroomMediaAccess,
} from '@/lib/server/teaching-package/classroom-media-signature';
import {
  heldMediaOfVersion,
  type HeldMediaClassification,
  mediaFileKey,
  ProtectedMediaUnknown,
  protectedMediaClassificationOfStage,
  requiresNativeNarrationMediaGuard,
} from '@/lib/server/teaching-package/protected-media';
import { readReleased } from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  LEARNER_HANDOFF_STATUSES,
  readEditorGrant,
  readEditorGrants,
} from '@/lib/server/teaching-package/editor-grant';
import { comparisonMediaAccess } from '@/lib/server/teaching-package/comparison-candidate';
import { holdsLessonEditorGrant } from '@/lib/server/teaching-package/editor-grant-tenant-access';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { prepareStepNarration } from '@/lib/server/speech/step-audio-file';
import { isBoardLearnerGrant } from '@/lib/server/teaching-package/learner-audience';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import { isMaterializedSourceRasterPath } from '@/lib/server/teaching-package/source-images';
import { isMarkedNativeNarrationStage } from '@/lib/server/teaching-package/protected-stage-marker';
import {
  deriveNativeEpisodeProgressMetadata,
  verifyNativeSentenceCursor,
} from '@/lib/server/teaching-package/whiteboard-episode/progress-metadata';
import {
  readNativeReplayAudioLink,
  readNativeStepAudioLink,
  stepNarrationPlanFor,
} from '@/lib/server/teaching-package/whiteboard-episode/step-narration';
import {
  getKafuoIntegrationClient,
  isKafuoIntegrationConfigured,
  isKafuoIntegrationError,
} from '@/lib/server/tutor/kafuo-integration-client';
import {
  checkLearnerAccessScope,
  evaluateLearnerGrantAccess,
  learnerDeliveryError,
  readLearnerNativeSentenceCheckpoint,
  readLearnerNativeStepCheckpoint,
} from '@/lib/server/tutor/learner-access';
import { getVerdictStore } from '@/lib/server/visual-compliance';
import { checksumOfFile, isHeldChecksum } from '@/lib/server/visual-compliance/delivery-hold';

const log = createLogger('ClassroomMedia');

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
};

const CACHE_HEADERS = { 'Cache-Control': 'public, max-age=86400, immutable' } as const;
/** Behind ACCESS_CODE: the device may cache, a shared cache may not. */
const GATED_CACHE_HEADERS = { 'Cache-Control': 'private, max-age=86400, immutable' } as const;
const PRIVATE_MEDIA_HEADERS = { 'Cache-Control': 'private, no-store' } as const;

/** ET-16 (c) / P2 GT-09: the refusal for a learner scope Kafuo no longer allows (fails closed), or null. */
async function learnerScopeRefusal(
  scope: MediaAccessScope,
  options: { versionId?: string; bypassCache?: boolean } = {},
): Promise<NextResponse | null> {
  const checkedScope =
    typeof options.versionId === 'string' && options.versionId !== ''
      ? { ...scope, versionId: options.versionId }
      : scope;
  const refusal = learnerDeliveryError(
    await checkLearnerAccessScope(
      checkedScope,
      options.bypassCache ? { bypassCache: true } : undefined,
    ),
  );
  if (!refusal) return null;
  const retryAfter = (refusal.details as { retryAfterS?: unknown } | undefined)?.retryAfterS;
  return NextResponse.json(
    {
      error: {
        code: refusal.code,
        message: refusal.message,
        ...(refusal.details === undefined ? {} : { details: refusal.details }),
      },
    },
    {
      status: refusal.status,
      headers: {
        'Cache-Control': 'no-store',
        ...(typeof retryAfter === 'number' ? { 'Retry-After': String(retryAfter) } : {}),
      },
    },
  );
}

function refuse(status: number, error: string, retryAfterS?: number): NextResponse {
  return NextResponse.json(
    { error },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        ...(retryAfterS === undefined ? {} : { 'Retry-After': String(retryAfterS) }),
      },
    },
  );
}

/**
 * GTP fix-plan V1.1 A3 rules 2, 3 and 5: the refusal for a protected (held) file, or null to
 * serve it (`private, no-store`). Only an editor grant (authoring), or a v2/v3 learner link
 * whose scope Kafuo still admits and one of whose held activities the backend reports
 * released, serves it. Never a v1 link, the `openmaic_access` cookie or an unsigned request.
 * On a classification fault the release cannot be read: a learner link is refused, retryable.
 */
async function heldMediaRefusal(input: {
  req: NextRequest;
  classroomId: string;
  fileKey: string;
  segments: readonly string[];
  signed: ClassroomMediaSignature;
  classificationFault: boolean;
  stageHeld: HeldMediaClassification | undefined;
  versionHeld: HeldMediaClassification | null;
  comparisonPreview: boolean;
}): Promise<NextResponse | null> {
  const { signed } = input;
  if (
    input.comparisonPreview ||
    (await holdsLessonEditorGrant(input.req.headers, input.classroomId, input.segments))
  )
    return null;
  if (signed.kind === 'none' || signed.kind === 'v1') {
    return refuse(401, 'Media link expired or invalid');
  }
  if (input.classificationFault) {
    return refuse(503, 'Media temporarily unavailable; retry', 5);
  }
  // ET-16 (c) / GT-02 / P2 GT-09: the learner the link was signed for must still be actively
  // admitted for this version (live check, zero stale cache on protected files / v3 links).
  const scopeVersionId = signed.kind === 'v3' ? signed.versionId : input.stageHeld?.versionId;
  const scopeRefusal = await learnerScopeRefusal(signed.scope, {
    ...(scopeVersionId ? { versionId: scopeVersionId } : {}),
    bypassCache: true,
  });
  if (scopeRefusal) return scopeRefusal;
  // Rule 3: the release of the held activities that reference this file, read with the
  // SIGNING version for v3 (rule 4) or the Stage's own version, derived on the server, for v2.
  const classification = signed.kind === 'v3' ? input.versionHeld : input.stageHeld;
  // A Stage that is no version's current Stage has no classification: fail closed.
  if (!classification) return refuse(403, 'Media not released');
  const activities = classification.activitiesByPath.get(input.fileKey) ?? [];
  // A-review B1: a superset file no unreleased activity withholds (the question narration,
  // the try cue, the item image the held view keeps) is what the learner's own delivery
  // hands out: served to the admitted, signed scope, `private, no-store`.
  if (activities.length === 0) return null;
  let released: Set<string>;
  try {
    released = await readReleased(
      activities,
      { scope: signed.scope, versionId: classification.versionId },
      {
        releases: isKafuoIntegrationConfigured()
          ? (body) => getKafuoIntegrationClient().activityReleases(body)
          : null,
      },
      classification.subjectCode,
    );
  } catch (error) {
    // A-review minor 3 + K1: a definitive backend refusal (a 4xx, e.g. 403
    // `teaching_stage_staff_preview_only`) is "not released", never retried; a fault (no
    // answer, a 5xx) is a retryable 503, never "not released".
    if (isKafuoIntegrationError(error) && error.status >= 400 && error.status < 500) {
      return refuse(403, 'Media not released');
    }
    log.warn(
      `Media release read unavailable [classroomId=${input.classroomId}]: ${error instanceof Error ? error.name : 'unknown'}`,
    );
    return refuse(503, 'Media temporarily unavailable; retry', 5);
  }
  // A file a released scene shows is no longer withheld from this learner.
  if (!activities.some((activity) => released.has(activity.activityId))) {
    return refuse(403, 'Media not released');
  }
  return null;
}

/** Bridge a fs ReadStream into a web ReadableStream, propagating errors and cancel. */
function toWebStream(stream: ReadStream): ReadableStream {
  return new ReadableStream({
    start(controller) {
      stream.on('data', (chunk: Buffer | string) => controller.enqueue(chunk));
      stream.on('end', () => controller.close());
      stream.on('error', (err) => controller.error(err));
    },
    cancel() {
      stream.destroy();
    },
  });
}

function streamMedia(
  req: NextRequest,
  size: number,
  contentType: string,
  cacheHeaders: Record<string, string>,
  openStream: (bounds?: { start: number; end: number }) => ReadStream,
  rangeRefusalCache = 'no-store',
): NextResponse {
  const range = parseRangeHeader(req.headers.get('range'), size);
  if (range.kind === 'unsatisfiable') {
    // A cached 416 would poison the media URL for later valid requests.
    return new NextResponse(null, {
      status: 416,
      headers: { 'Cache-Control': rangeRefusalCache, 'Content-Range': `bytes */${size}` },
    });
  }

  const headers = { ...cacheHeaders, 'Content-Type': contentType, 'Accept-Ranges': 'bytes' };
  const head = req.method === 'HEAD';
  if (range.kind === 'range') {
    return new NextResponse(
      head ? null : toWebStream(openStream({ start: range.start, end: range.end })),
      {
        status: 206,
        headers: {
          ...headers,
          'Content-Length': String(range.end - range.start + 1),
          'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        },
      },
    );
  }
  return new NextResponse(head ? null : toWebStream(openStream()), {
    status: 200,
    headers: { ...headers, 'Content-Length': String(size) },
  });
}

/** Is the whole clip at or before the learner's live position, and before any hold? */
function releasedReplayClip(
  scene: Awaited<ReturnType<typeof readStageScenesOn>>[number],
  metadata: NonNullable<ReturnType<typeof deriveNativeEpisodeProgressMetadata>>,
  liveStepId: string | null,
  cursor: ReturnType<typeof verifyNativeSentenceCursor>,
  link: NonNullable<ReturnType<typeof readNativeReplayAudioLink>>,
): boolean {
  if (scene.type !== 'whiteboard-episode' || !liveStepId) return false;
  const { steps } = scene.content.program;
  const step = steps.find(({ id }) => id === link.stepId);
  const last = link.sentenceCursor.lastVisibleSentenceId;
  if (!step?.sentences.some(({ id }) => id === last)) return false;
  if (link.position === 'sentence') {
    if (!cursor) return false;
    const order = steps.flatMap(({ sentences }) => sentences.map(({ id }) => id));
    return order.indexOf(last) <= order.indexOf(cursor.lastVisibleSentenceId);
  }
  const { stepIds, firstUnverifiedStepId } = metadata;
  const at = stepIds.indexOf(link.stepId);
  const held =
    firstUnverifiedStepId === null ? stepIds.length : stepIds.indexOf(firstUnverifiedStepId);
  return at >= 0 && at <= stepIds.indexOf(liveStepId) && at < held;
}

async function nativeStepAudio(
  req: NextRequest,
  classroomId: string,
  segments: string[],
  replaying = false,
): Promise<NextResponse> {
  const [directory, fileName] = segments;
  const missing = () => refuse(404, 'Not found');
  if (
    process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true' ||
    !isValidClassroomId(classroomId) ||
    segments.length !== 2 ||
    directory !== 'audio' ||
    !fileName ||
    fileName === '.' ||
    fileName.includes('..') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('\0')
  ) {
    return missing();
  }

  const search = req.nextUrl.searchParams;
  const matched = readEditorGrant(req.headers, classroomId);
  if (matched?.capability !== 'read' || !isBoardLearnerGrant(matched)) return missing();
  const replay = replaying ? readNativeReplayAudioLink(matched, fileName, search) : null;
  const link = replaying ? replay : readNativeStepAudioLink(matched, fileName, search);
  if (!link) return missing();
  // The clip's own sentence never proves a position. The live checkpoint does.
  const bySentence = replay ? replay.position === 'sentence' : link.sentenceCursor !== undefined;

  try {
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const version = await readVersion(pool, matched.versionId, { tenantId: matched.tenantId });
    if (
      !version ||
      version.id !== matched.versionId ||
      version.currentStageId !== classroomId ||
      version.teachingMode !== 'whiteboard' ||
      !isDevelopmentTeachingModel(version.teachingModel) ||
      !LEARNER_HANDOFF_STATUSES.some((status) => status === version.status) ||
      version.submittedStageRev !== link.stageRevision
    ) {
      return missing();
    }

    const access = await evaluateLearnerGrantAccess(matched, {
      pool,
      bypassCache: true,
      teachingModelVersion: version.teachingModel.version,
    });
    if (access.kind !== 'allowed' || access.scope?.learningItemId !== version.learningItem.id)
      return missing();
    const sentences = bySentence
      ? await readLearnerNativeSentenceCheckpoint(matched, access.scope)
      : null;
    const proof = bySentence
      ? sentences
      : await readLearnerNativeStepCheckpoint(matched, access.scope);
    if (
      !proof ||
      proof.stageId !== classroomId ||
      proof.versionId !== version.id ||
      proof.currentSceneId !== link.sceneId ||
      proof.nativeEpisode.stageRevision !== link.stageRevision ||
      proof.nativeEpisode.programDigest !== link.programDigest ||
      (!replay && proof.nativeEpisode.lastVisibleStepId !== link.stepId)
    ) {
      return missing();
    }

    const scenes = await readStageScenesOn(pool, classroomId);
    // Read the revision after the scenes so a newer revision cannot validate an older read.
    const freshness = await readStageFreshnessManifest(classroomId, pool);
    if (freshness.rev !== link.stageRevision) return missing();
    const current = scenes.find((scene) => scene.id === link.sceneId);
    if (!current) return missing();
    const metadata = deriveNativeEpisodeProgressMetadata(current, {
      stageId: classroomId,
      stageRevision: freshness.rev,
      submittedStageRevision: version.submittedStageRev,
      sentenceContinuation: bySentence,
    });
    if (
      !metadata ||
      metadata.episodeId !== proof.nativeEpisode.episodeId ||
      metadata.programDigest !== link.programDigest
    ) {
      return missing();
    }
    const stepIndex = metadata.stepIds.indexOf(link.stepId);
    const holdIndex =
      metadata.firstUnverifiedStepId === null
        ? metadata.stepIds.length
        : metadata.stepIds.indexOf(metadata.firstUnverifiedStepId);
    const cursor = sentences && verifyNativeSentenceCursor(metadata, sentences.nativeEpisode);
    if (replay) {
      if (
        !releasedReplayClip(
          current,
          metadata,
          proof.nativeEpisode.lastVisibleStepId,
          cursor,
          replay,
        )
      )
        return missing();
    } else if (link.sentenceCursor) {
      if (
        cursor?.lastVisibleSentenceId !== link.sentenceCursor.lastVisibleSentenceId ||
        cursor.activeHoldActionId !== link.sentenceCursor.activeHoldActionId
      )
        return missing();
    } else if (stepIndex < 0 || stepIndex >= holdIndex) return missing();
    const plan = stepNarrationPlanFor(
      current,
      link.stepId,
      replay ? replay.sentenceCursor : (cursor ?? undefined),
    );
    if (plan?.fileName !== fileName) return missing();
    // A released clip is cut only when this learner asks to hear it again.
    if (replay && !(await prepareStepNarration(classroomId, plan))) return missing();

    // Trust the configured root's canonical path, but reject aliases in the Stage path.
    const storageRoot = await fs.realpath(CLASSROOMS_DIR);
    const expected = path.join(storageRoot, classroomId, 'audio', fileName);
    if ((await fs.realpath(expected)) !== expected) return missing();
    if (!(replay ? readNativeReplayAudioLink : readNativeStepAudioLink)(matched, fileName, search))
      return missing();
    const file = await fs.open(
      expected,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let streaming = false;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || (await fs.realpath(expected)) !== expected) return missing();
      return streamMedia(
        req,
        stat.size,
        MIME_TYPES[path.extname(expected).toLowerCase()] ?? 'application/octet-stream',
        PRIVATE_MEDIA_HEADERS,
        (bounds) => {
          const stream = file.createReadStream({ ...bounds, autoClose: true });
          streaming = true;
          return stream;
        },
        PRIVATE_MEDIA_HEADERS['Cache-Control'],
      );
    } finally {
      if (!streaming) await file.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return missing();
    log.warn('Native step narration authorization or storage unavailable');
    return refuse(503, 'Media temporarily unavailable; retry', 5);
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ classroomId: string; path: string[] }> },
) {
  const { classroomId, path: pathSegments } = await params;
  if (req.nextUrl.searchParams.has('wbAudio')) {
    return nativeStepAudio(req, classroomId, pathSegments);
  }
  if (req.nextUrl.searchParams.has('wbReplay')) {
    return nativeStepAudio(req, classroomId, pathSegments, true);
  }

  // Validate classroomId
  if (!isValidClassroomId(classroomId)) {
    return NextResponse.json({ error: 'Invalid classroom ID' }, { status: 400 });
  }

  // Validate path segments — no traversal
  const joined = pathSegments.join('/');
  if (joined.includes('..') || pathSegments.some((s) => s.includes('\0'))) {
    return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
  }

  // Only allow media/ and audio/ subdirectories
  const subDir = pathSegments[0];
  if (subDir !== 'media' && subDir !== 'audio') {
    return NextResponse.json({ error: 'Invalid path' }, { status: 404 });
  }

  const accessCode = process.env.ACCESS_CODE;
  const accessCookie = req.cookies.get('openmaic_access')?.value;
  let comparisonAccess: Awaited<ReturnType<typeof comparisonMediaAccess>>;
  try {
    comparisonAccess = await comparisonMediaAccess(
      req.headers,
      classroomId,
      pathSegments,
      !accessCode || Boolean(accessCookie && verifyAccessToken(accessCookie, accessCode)),
    );
  } catch {
    return refuse(503, 'Media temporarily unavailable; retry', 5);
  }
  if (comparisonAccess === 'refused') return refuse(404, 'Not found');
  const canReadNativeMedia = async () =>
    comparisonAccess !== 'ordinary' ||
    (await holdsLessonEditorGrant(req.headers, classroomId, pathSegments));

  const normalizedSegments = path.normalize(joined).split(path.sep);
  let nativeRaster = false;
  if (isMaterializedSourceRasterPath(normalizedSegments)) {
    try {
      nativeRaster = await requiresNativeNarrationMediaGuard(classroomId);
      if (nativeRaster && !(await canReadNativeMedia())) return refuse(404, 'Not found');
    } catch {
      return refuse(503, 'Media temporarily unavailable; retry', 5);
    }
  }

  const signed = readClassroomMediaSignature({
    classroomId,
    segments: pathSegments,
    searchParams: new URL(req.url).searchParams,
  });
  let nativeNarration = false;
  if (subDir === 'audio') {
    // Native run authorization is unavailable. A fresh result is required before any
    // audio read, since a failed lookup cannot establish that the ordinary gate applies.
    try {
      nativeNarration = await requiresNativeNarrationMediaGuard(
        classroomId,
        signed.kind === 'v3'
          ? { versionId: signed.versionId, tenantId: signed.scope.tenantId }
          : undefined,
      );
    } catch {
      return refuse(503, 'Media temporarily unavailable; retry', 5);
    }
    if (nativeNarration && !(await canReadNativeMedia())) {
      return refuse(404, 'Not found');
    }
  }

  // GTP fix-plan V1.1 A3: the legacy hold set uses the physical Stage and, for a v3 link,
  // the signing version (rule 4). Classification faults protect files under rule 5.
  const fileKey = mediaFileKey(classroomId, pathSegments);
  let protectedFile = false;
  let classificationFault = false;
  let stageHeld: HeldMediaClassification | undefined;
  let versionHeld: HeldMediaClassification | null = null;
  try {
    const stage = await protectedMediaClassificationOfStage(classroomId);
    protectedFile = stage.paths.has(fileKey);
    stageHeld = stage.held;
  } catch (error) {
    log.warn(
      `Protected media set unavailable [classroomId=${classroomId}]: ${error instanceof Error ? error.name : 'unknown'}`,
    );
    classificationFault = error instanceof ProtectedMediaUnknown;
    protectedFile = classificationFault;
  }
  if (signed.kind === 'v3') {
    try {
      versionHeld = await heldMediaOfVersion(signed.versionId, signed.scope.tenantId);
      // Rule 4: for a v3 link the SIGNING version alone decides whether the file is held (a
      // successor that no longer holds a file it shares with its predecessor's Stage serves
      // it, as its own delivery did); a fault of the Stage's set still applies (rule 5).
      if (!classificationFault) protectedFile = versionHeld.paths.has(fileKey);
    } catch (error) {
      log.warn(
        `Protected media set of the signing version unavailable [classroomId=${classroomId}]: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      // A v3 link is issued only on new content: its version's set unknown is a fault.
      classificationFault = true;
      protectedFile = true;
    }
  }
  if (protectedFile) {
    const refused = await heldMediaRefusal({
      req,
      classroomId,
      fileKey,
      segments: pathSegments,
      signed,
      classificationFault,
      stageHeld,
      versionHeld,
      comparisonPreview: comparisonAccess === 'preview',
    });
    if (refused) return refused;
  }

  // ACCESS_CODE gate: a read needs the browser's access cookie (admins) or a
  // link signed at learner delivery (the mobile player, which sends no
  // credential). Without ACCESS_CODE the read stays open, as before.
  if (
    accessCode &&
    !nativeNarration &&
    !nativeRaster &&
    !protectedFile &&
    comparisonAccess === 'ordinary'
  ) {
    let access = readGatedClassroomMediaAccess({
      accessCode,
      accessCookie,
      classroomId,
      segments: pathSegments,
      searchParams: req.nextUrl.searchParams,
    });
    // D-O1-1 / D-O1-6 (Roles Module phase 1): a teacher's edit/preview grant
    // for this Stage, or for another Stage of the same lesson, in its own
    // tenant reads the media as the admin's access cookie does (a successor
    // Stage keeps its predecessor's media links). It only ever adds access: a
    // learner grant is not accepted here and still needs its signed link, so
    // the scope check below keeps running.
    if (!access.allowed && (await holdsLessonEditorGrant(req.headers, classroomId, pathSegments))) {
      access = { allowed: true, scope: null };
    }
    if (!access.allowed) {
      return NextResponse.json(
        { error: 'Media link expired or invalid' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    // ET-16 (c), G2: a link signed for a learner carries the learner's access
    // scope; Kafuo re-validates it (cached ≤ 5 min) before any byte is served, so a
    // revoked learner stops receiving media before the grant expires. Fails closed.
    if (access.scope) {
      const refused = await learnerScopeRefusal(
        access.scope,
        signed.kind === 'v3' ? { versionId: signed.versionId, bypassCache: true } : undefined,
      );
      if (refused) return refused;
    }
  }

  const filePath = path.join(CLASSROOMS_DIR, classroomId, ...pathSegments);
  const resolvedBase = path.resolve(CLASSROOMS_DIR, classroomId);

  try {
    // Resolve symlinks and verify the real path stays within the classroom dir
    const realPath = await fs.realpath(filePath);
    if (!realPath.startsWith(resolvedBase + path.sep) && realPath !== resolvedBase) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const stat = await fs.stat(realPath);
    if (!stat.isFile()) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    if (subDir === 'audio' && !nativeNarration) {
      // A producer may have published this file after the early classification.
      try {
        nativeNarration = await isMarkedNativeNarrationStage(classroomId);
      } catch {
        return refuse(503, 'Media temporarily unavailable; retry', 5);
      }
      if (nativeNarration && !(await canReadNativeMedia())) {
        return refuse(404, 'Not found');
      }
    }

    // An alias inside this Stage may resolve to a protected source image even when its own
    // requested name did not have the source-image form.
    if (subDir === 'media' && !nativeRaster && realPath !== filePath) {
      try {
        if (isMaterializedSourceRasterPath(path.relative(resolvedBase, realPath).split(path.sep))) {
          nativeRaster = await requiresNativeNarrationMediaGuard(classroomId);
          if (nativeRaster && !(await canReadNativeMedia())) return refuse(404, 'Not found');
        }
      } catch {
        return refuse(503, 'Media temporarily unavailable; retry', 5);
      }
    }

    const ext = path.extname(realPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    // RSS 7.5.8 — hold. An image whose bytes carry a `rejected` compliance
    // verdict is not served to learners: 404 unless the request holds a `write`
    // grant for this Stage (an editor remediating it), and then never with the
    // public, immutable cache header.
    let cacheHeaders: Record<string, string> =
      nativeNarration || nativeRaster || protectedFile || comparisonAccess !== 'ordinary'
        ? { 'Cache-Control': 'private, no-store' }
        : accessCode
          ? GATED_CACHE_HEADERS
          : CACHE_HEADERS;
    if (subDir === 'media' && contentType.startsWith('image/')) {
      const checksum = await checksumOfFile(realPath);
      if (checksum && (await isHeldChecksum(await getVerdictStore(), checksum))) {
        const canEdit =
          comparisonAccess === 'ordinary' &&
          readEditorGrants(req.headers).some(
            (grant) => grant.stageId === classroomId && grant.capability === 'write',
          );
        if (!canEdit) return NextResponse.json({ error: 'Not found' }, { status: 404 });
        cacheHeaders = { 'Cache-Control': 'private, no-store' };
      }
    }

    return streamMedia(req, stat.size, contentType, cacheHeaders, (bounds) =>
      bounds ? createReadStream(realPath, bounds) : createReadStream(realPath),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    log.error(
      `Classroom media serving failed [classroomId=${classroomId}, path=${joined}]:`,
      error,
    );
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
