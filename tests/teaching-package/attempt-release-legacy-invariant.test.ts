import { EventEmitter } from 'events';

import type { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GTP DG1-WP3 review §5 (N1–N4, R-291/R-292): the governing invariant.
 *
 * "A client without `attempt_release_v1`, on a Stage that carries no new content, gets
 * exactly today's behaviour on every path — document read, per-scene read, Help (both
 * paths), media — including when the context read, the Stage load or the database fails."
 *
 * The 10 December 2026 owner decision updates the media invariant: Wave 2 pre-checks
 * run on each request and a database fault returns 503.
 *
 * Every path is driven through its real wiring (the persistence route's hold inputs, the TE
 * Help anchor, the backend Help card's slide reader, the media route over the real
 * protected-media module); only the storage, the backend client and the file system are
 * stubbed. "Today" is the same read without the hold. The capable and new-content
 * counterparts still fail closed.
 */

const STAGE = 'stage-inv';
const VERSION = 'tpv-inv';
const TENANT = '7';
const SOLUTION_TEXT = 'نعوّض الميل والمقطع، فتطلع المعادلة واي يساوي اثنين إكس زائد ثلاثة.';
const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';

// A-review minor 3 (harness addition): `release` faults only the backend release read (a
// transport failure); `release-refused` makes it a definitive 403 refusal.
type Fault = 'none' | 'context' | 'stage-load' | 'db' | 'release' | 'release-refused';

// GTP remediation GT-02: the classroom files of this suite live in a private temporary root,
// so the new-content marker (`protected-stage-marker.ts`) is written there and nowhere else.
const CLASSROOMS_ROOT = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? '/tmp'}/gt02-invariant-classrooms-${process.pid}`;
  process.env.OPENMAIC_CLASSROOMS_DIR = root;
  return root;
});

const state = vi.hoisted(() => ({
  fault: 'none' as Fault,
  document: null as unknown,
  /** The retained run's subject (N3: `null` = the run has none). */
  runSubject: 'MATH' as string | null,
  calls: { context: 0, releases: 0, access: 0, query: 0 },
  query: vi.fn<(sql: string) => unknown>(),
  /** GTP DG5 T4: the retained run's teacher guide (null on every earlier case). */
  guide: null as unknown,
  /** GTP DG5 T4: calls of the held-answer reply guard. */
  guardCalls: 0,
  /** GT-02: the Kafuo re-validation of a signed link's learner scope. */
  scopeOutcome: { kind: 'allowed' } as unknown,
  scopeChecks: 0,
  /** GT-01/GT-02 follow-up: the verified grants a Pi request carries. */
  piGrants: [] as unknown[],
  /** GTP fix-plan V1.1 A3: the release the backend reports for every asked activity. */
  releaseReasons: [] as string[],
  /** A3: per-Stage documents (a predecessor Stage); falls back to `document`. */
  documents: {} as Record<string, unknown>,
  /** A3: the request's `openmaic_access` cookie. */
  accessCookie: undefined as string | undefined,
  realpath: vi.fn(),
  stat: vi.fn(),
  createReadStream: vi.fn(),
}));

// Only the classroom files are stubbed; every other read (prompt snippets) is real.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const ours = (file: unknown) => String(file).includes('stage-inv');
  const promises = {
    ...actual.promises,
    realpath: (file: string, ...rest: never[]) =>
      ours(file) ? state.realpath(file) : actual.promises.realpath(file, ...rest),
    stat: (file: string, ...rest: never[]) =>
      ours(file) ? state.stat(file) : actual.promises.stat(file, ...rest),
  };
  const createReadStream = (file: string, ...rest: never[]) =>
    ours(file) ? state.createReadStream(file) : actual.createReadStream(file, ...rest);
  return {
    ...actual,
    default: { ...actual, promises, createReadStream },
    promises,
    createReadStream,
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readVersion: vi.fn(async () => ({
    id: VERSION,
    tenantId: TENANT,
    status: 'approved',
    currentStageId: STAGE,
  })),
  readRetainedVersionContext: vi.fn(async () => {
    state.calls.context += 1;
    if (state.fault === 'context' || state.fault === 'db') throw new Error('context down');
    return {
      inputSnapshot: {
        subjectCode: state.runSubject,
        bookStructure: {
          units: [
            { contentUnitId: 'u-key', element: 'key_concept' },
            { contentUnitId: 'u-check', element: 'try_it' },
          ],
        },
        teacherGuide: state.guide,
      },
    };
  }),
  readAllContentUnitsForVersion: vi.fn(async () => ({
    lineageStatus: 'own_attempt',
    resolvedAttemptId: 'a1',
    units: [
      { unitId: 'u-key', normalizedText: 'مفهوم' },
      { unitId: 'u-check', normalizedText: ITEM },
    ],
  })),
}));
// GTP DG5 T4: every reply-guard construction and check is counted.
vi.mock('@/lib/server/tutor/held-answer-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/tutor/held-answer-guard')>();
  return {
    ...actual,
    heldAnswerViolation: (...args: Parameters<typeof actual.heldAnswerViolation>) => {
      state.guardCalls += 1;
      return actual.heldAnswerViolation(...args);
    },
    heldAnswerReplyGuard: (...args: Parameters<typeof actual.heldAnswerReplyGuard>) => {
      state.guardCalls += 1;
      return actual.heldAnswerReplyGuard(...args);
    },
  };
});
vi.mock('@/lib/server/agent-runtime/owner-scoped-documents', () => ({
  getOwnerScopedDocumentStore: async () => ({
    loadDocument: async (stageId: string) => {
      if (state.fault === 'stage-load') throw new Error('stage store down');
      return state.documents[stageId] ?? state.document;
    },
  }),
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({
    pool: {
      query: state.query.mockImplementation(async () => {
        state.calls.query += 1;
        if (state.fault === 'db') throw new Error('db down');
        return { rows: [{ id: VERSION, tenant_id: TENANT }] };
      }),
    },
  }),
}));
vi.mock('@/lib/server/tutor/learner-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/learner-access')>()),
  checkLearnerAccessScope: vi.fn(async () => {
    state.scopeChecks += 1;
    return state.scopeOutcome;
  }),
  evaluateLearnerGrantAccess: vi.fn(async () => {
    state.calls.access += 1;
    if (state.fault === 'db') throw new Error('access down');
    return {
      kind: 'allowed',
      scope: {
        tenantId: TENANT,
        studentRef: 'ref-1',
        learningItemId: '9',
        learningItemType: 'lesson',
      },
    };
  }),
}));
vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>();
  return {
    ...actual,
    isKafuoIntegrationConfigured: () => true,
    getKafuoIntegrationClient: () => ({
      activityReleases: async (request: {
        activities: Array<{ sceneId: string; activityId: string }>;
      }) => {
        state.calls.releases += 1;
        if (state.fault === 'db') throw new Error('backend down');
        if (state.fault === 'release') throw new actual.KafuoUnreachableError('backend down');
        if (state.fault === 'release-refused') {
          throw new actual.KafuoIntegrationError('x', 403, 'teaching_stage_staff_preview_only');
        }
        return request.activities.flatMap((activity) =>
          state.releaseReasons.map((reason) => ({
            sceneId: activity.sceneId,
            activityId: activity.activityId,
            reason,
          })),
        );
      },
    }),
  };
});
// GT-01/GT-02 follow-up: the Pi request's grant cookie (empty everywhere else).
vi.mock('@/lib/server/teaching-package/editor-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/editor-grant')>()),
  readEditorGrants: () => state.piGrants,
}));
vi.mock('@/lib/server/teaching-package/editor-grant-tenant-access', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/teaching-package/editor-grant-tenant-access')
  >()),
  holdsLessonEditorGrant: async () => false,
}));

import { GET as mediaGET } from '@/app/api/classroom-media/[classroomId]/[...path]/route';
import { signLearnerMediaUrls } from '@/lib/server/teaching-package/classroom-media-signature';
import {
  applyLearnerAttemptHold,
  AttemptHoldUnavailable,
  cachedStageReleaseContext,
  clearStageReleaseContextCache,
  type LearnerAttemptHoldDeps,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { readLearnerScene, readVersionScene } from '@/lib/server/teaching-package/learner-scene';
import {
  attemptProtectionForApproval,
  clearProtectedMediaCache,
  heldMediaOfVersion,
  invalidateProtectedMedia,
} from '@/lib/server/teaching-package/protected-media';
import { createAccessToken } from '@/lib/server/access-token';
import {
  isMarkedProtectedStage,
  markProtectedStage,
} from '@/lib/server/teaching-package/protected-stage-marker';
import { mkdir, rm } from 'fs/promises';
import { buildReadSceneTool } from '@/lib/chat/pi/tools/read-scene';
import {
  resolvePiProtection,
  resolvePiReplyGuard,
  withServerHeldScenes,
} from '@/lib/server/tutor/pi-held-answer';
import type { StatelessChatRequest } from '@/lib/types/chat';
import { readVersion } from '@/lib/persistence/teaching-package';
import {
  clearPiStageModelCacheForTests,
  resolvePiStageModel,
} from '@/lib/server/tutor/pi-teaching-model';
import { prepareHelpTurn, resolveHelpAnchor } from '@/lib/server/tutor/help-service';
import {
  readLegacyHelpSlide,
  resolveLegacyHelpSlide,
} from '@/lib/server/tutor/legacy-help-service';
import { heldAnswersOf } from '@/lib/server/tutor/held-answer-guard';
import { getKafuoIntegrationClient } from '@/lib/server/tutor/kafuo-integration-client';
import type { VerifiedLearnerGrant } from '@/lib/server/tutor/guards';
import type { TutorRuntimeDeps } from '@/lib/server/tutor/runtime-deps';
import {
  CLIENT_CAPABILITIES_HEADER,
  declaresAttemptRelease,
} from '@/lib/server/teaching-package/attempt-release';
import {
  parseClientCapabilities,
  projectDeliveryFor,
} from '@/lib/delivery/visual-action-compatibility';
import {
  carriesLearnerStageContent,
  heldMarkerOf,
  resetLearnerStageGradingForTests,
  TE_WEB_DOCUMENT_CAPABILITIES,
  usesLearnerStageGrading,
} from '@/lib/playback/attempt-hold';

const audio = (id: string) => `/api/classroom-media/${STAGE}/media/tts-${id}-abc.mp3`;

const explain = {
  id: 'scene-explain',
  stageId: STAGE,
  type: 'slide',
  order: 1,
  title: 'الشرح',
  sourceContentUnitIds: ['u-key'],
  content: { type: 'slide', contentRole: 'explanation', canvas: { elements: [] } },
  actions: [{ id: 'e1', type: 'speech', text: 'شرح.', audioUrl: audio('e1') }],
};

/** A MATH one-slide check: held for a capable client until `show_solution`. */
const check = {
  id: 'scene-check',
  stageId: STAGE,
  type: 'slide',
  order: 2,
  title: 'تحقق: الميل والمقطع',
  sourceContentUnitIds: ['u-check'],
  content: {
    type: 'slide',
    contentRole: 'worked_example',
    canvas: {
      elements: [
        {
          id: 'el-item',
          type: 'text',
          content: `<p>${ITEM}</p>`,
          left: 0,
          top: 0,
          width: 9,
          height: 9,
        },
        { id: 'el-sol', type: 'latex', latex: 'y=2x+3', left: 0, top: 20, width: 9, height: 9 },
      ],
    },
  },
  actions: [
    { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
    { id: 's-read', type: 'speech', text: 'السؤال: اكتب المعادلة.', audioUrl: audio('s-read') },
    {
      id: 's-cue',
      type: 'speech',
      text: 'وقف الفيديو الحين وجرّب تحل بنفسك.',
      audioUrl: audio('s-cue'),
    },
    { id: 'sp-sol', type: 'spotlight', elementId: 'el-sol' },
    { id: 's-sol', type: 'speech', text: SOLUTION_TEXT, audioUrl: audio('s-sol') },
  ],
};

/** GTP DG5 T4: the check's approved guide answer (the intercept 3). */
const GUIDE = {
  items: [
    {
      contentUnitId: 'u-check',
      label: '1',
      status: 'approved',
      answer: { type: 'number', value: 3 },
    },
  ],
};

const EXISTING = [explain, check];
/** The same Stage with a generated boundary marker: new content (condition 2). */
const GENERATED = [explain, { ...check, attemptBoundary: { boundaryActionIndex: 3 } }];

function documentOf(scenes: unknown[], subjectCode: string | null = 'MATH') {
  return { stage: { id: STAGE, subjectCode }, scenes };
}

const FAULTS: Fault[] = ['none', 'context', 'stage-load', 'db'];

type Outcome = { ok: true; value: unknown } | { ok: false; error: string };

async function outcome(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? `${error.name}:${error.message}` : String(error),
    };
  }
}

const pool = {
  query: async () => {
    state.calls.query += 1;
    if (state.fault === 'db') throw new Error('db down');
    return { rows: [] };
  },
} as never;

/**
 * A copy of the persistence route's hold inputs (`attemptHoldFor`, not exported): the same
 * deps, `loadScenes` in the same object form (scenes + the Stage subject).
 */
function routeHold(capable: boolean): {
  input: Parameters<typeof applyLearnerAttemptHold>[0];
  deps: LearnerAttemptHoldDeps;
} {
  return {
    input: {
      body: null,
      stageId: STAGE,
      versionId: VERSION,
      tenantId: TENANT,
      scope: {
        tenantId: TENANT,
        studentRef: 'ref-1',
        learningItemId: '9',
        learningItemType: 'lesson',
      },
      capable,
    },
    deps: {
      context: (versionId, tenantId) => cachedStageReleaseContext(pool, versionId, tenantId),
      releases: (body) => getKafuoIntegrationClient().activityReleases(body),
      loadScenes: async () => {
        if (state.fault === 'stage-load') throw new Error('stage store down');
        const document = state.document as {
          stage?: { subjectCode?: unknown };
          scenes?: never[];
        } | null;
        if (!document?.scenes) return null;
        const subject = document.stage?.subjectCode;
        return {
          scenes: document.scenes,
          stageSubjectCode: typeof subject === 'string' ? subject : null,
        };
      },
      // GT-02: as the route, the durable new-content marker decides a Stage-load failure.
      knownNewContent: isMarkedProtectedStage,
      markNewContent: markProtectedStage,
    },
  };
}

const grant = {
  purpose: 'learner',
  tenantId: TENANT,
  versionId: VERSION,
  stageId: STAGE,
  capability: 'read',
  student: { studentRef: 'ref-1' },
} as unknown as VerifiedLearnerGrant;
/**
 * GTP fix-plan V1.1 A1a: a g5.v16 Stage is served only to a staff-preview learner grant (the
 * supervised preview identity); the protection below is what that identity gets. A real
 * learner grant on g5.v16 is refused before any protection (`gtp11-a1-…` tests).
 */
const staffGrant = { ...grant, audience: 'staff_preview' } as unknown as VerifiedLearnerGrant;

function helpDeps(): TutorRuntimeDeps {
  return {
    pool,
    loadStageDocument: async () => {
      if (state.fault === 'stage-load') throw new Error('stage store down');
      return state.document;
    },
  } as unknown as TutorRuntimeDeps;
}

const legacyRequest = {
  tenantId: TENANT,
  studentRef: 'ref-1',
  lesson: { learningItemType: 'lesson', learningItemId: '9', title: 'درس' },
  helpScope: { slide: { versionId: VERSION, sceneId: 'scene-check' } },
} as unknown as Parameters<typeof readLegacyHelpSlide>[0];

function stream() {
  const emitter = new EventEmitter() as EventEmitter & { destroy: () => void };
  emitter.destroy = vi.fn();
  queueMicrotask(() => {
    emitter.emit('data', Buffer.from('mp3'));
    emitter.emit('end');
  });
  return emitter;
}

function media(file: string, query = '', segments: string[] = ['media', file]) {
  return mediaOf(STAGE, segments, query);
}

function mediaOf(classroomId: string, segments: string[], query = '') {
  const url = `http://localhost/api/classroom-media/${classroomId}/${segments.join('/')}${query}`;
  const req = new Request(url);
  Object.assign(req, {
    nextUrl: new URL(url),
    cookies: {
      get: (name: string) =>
        name === 'openmaic_access' && state.accessCookie
          ? { value: state.accessCookie }
          : undefined,
    },
  });
  return mediaGET(req as unknown as NextRequest, {
    params: Promise.resolve({ classroomId, path: segments }),
  });
}

function reset(fault: Fault, scenes: unknown[]) {
  state.fault = fault;
  state.document = documentOf(scenes);
  state.runSubject = 'MATH';
  state.calls = { context: 0, releases: 0, access: 0, query: 0 };
  state.guide = null;
  state.guardCalls = 0;
  state.scopeOutcome = { kind: 'allowed' };
  state.scopeChecks = 0;
  state.piGrants = [];
  state.releaseReasons = [];
  state.documents = {};
  state.accessCookie = undefined;
  clearPiStageModelCacheForTests();
  clearStageReleaseContextCache();
  clearProtectedMediaCache();
}

beforeEach(() => {
  vi.stubEnv('ACCESS_CODE', '');
  vi.stubEnv('DATABASE_URL', 'postgres://stub');
  vi.stubEnv('TEACHING_PACKAGE_GRANT_SECRET', 'grant-secret-for-media-tests-0123456789');
  state.realpath.mockImplementation(async (file: string) => file);
  state.stat.mockResolvedValue({ isFile: () => true, size: 3 });
  state.createReadStream.mockImplementation(() => stream());
});
afterEach(() => vi.unstubAllEnvs());

describe("invariant: legacy client + no new content = today's behaviour on every path", () => {
  for (const fault of FAULTS) {
    describe(`fault: ${fault}`, () => {
      it('document read: the stored body, links unsigned', async () => {
        reset(fault, EXISTING);
        const document = documentOf(EXISTING);
        const { input, deps } = routeHold(false);
        const out = await applyLearnerAttemptHold({ ...input, body: document }, deps);
        expect(out.body).toBe(document);
        expect(out.signLinks).toBe(false);
        expect(state.calls.releases).toBe(0);
      });

      // GTP final review fix 1: the TE web learner's document read of a pinned/existing
      // Stage declares no `attempt_release_v1` and gets today's document (no release read;
      // the delivery projection of its other capabilities is the identity).
      it('TE web learner document read: no attempt_release_v1, today’s document', async () => {
        reset(fault, EXISTING);
        const headers = new Headers({
          [CLIENT_CAPABILITIES_HEADER]: TE_WEB_DOCUMENT_CAPABILITIES,
        });
        expect(declaresAttemptRelease(headers)).toBe(false);
        const document = documentOf(EXISTING);
        const { input, deps } = routeHold(declaresAttemptRelease(headers));
        const out = await applyLearnerAttemptHold({ ...input, body: document }, deps);
        expect(out.body).toBe(document);
        expect(out.signLinks).toBe(false);
        expect(
          projectDeliveryFor(
            out.body,
            parseClientCapabilities(headers.get(CLIENT_CAPABILITIES_HEADER)),
          ),
        ).toBe(document);
        expect(state.calls.releases).toBe(0);
        // The quiz: no backend grading on this Stage, today's path (fix 1 c).
        resetLearnerStageGradingForTests();
        expect(carriesLearnerStageContent(document.scenes)).toBe(false);
        expect(usesLearnerStageGrading(STAGE, document.scenes)).toBe(false);
      });

      it('per-scene read (N4): the stored scene, never 503', async () => {
        reset(fault, EXISTING);
        const { input, deps } = routeHold(false);
        const out = await applyLearnerAttemptHold({ ...input, body: check }, deps);
        expect(out.body).toBe(check);
        expect(out.signLinks).toBe(false);
        expect(state.calls.releases).toBe(0);
      });

      it('TE Help (N1): grounds exactly as without the hold, with no access/context/release read', async () => {
        reset(fault, EXISTING);
        const today = await outcome(() =>
          readLearnerScene(
            { pool, loadStageDocument: helpDeps().loadStageDocument as never },
            grant,
            { versionId: VERSION, stageId: STAGE, sceneId: 'scene-check' },
          ).then((scene) => scene.sceneText),
        );
        reset(fault, EXISTING);
        const now = await outcome(() =>
          resolveHelpAnchor(helpDeps(), grant, {
            versionId: VERSION,
            stageId: STAGE,
            sceneId: 'scene-check',
            attemptReleaseCapable: false,
          }).then((scene) => scene.sceneText),
        );
        expect(now).toEqual(today);
        if (fault !== 'stage-load') expect(JSON.stringify(now)).toContain(SOLUTION_TEXT);
        expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
      });

      it('backend Help card (N1): grounds exactly as without the hold, with no context/release read', async () => {
        reset(fault, EXISTING);
        const today = await outcome(() =>
          readVersionScene(
            { pool },
            { tenantId: TENANT, versionId: VERSION, sceneId: 'scene-check' },
          ).then((scene) => scene.sceneText),
        );
        reset(fault, EXISTING);
        const now = await outcome(() =>
          readLegacyHelpSlide(legacyRequest, pool).then((slide) => slide.sceneText),
        );
        expect(now).toEqual(today);
        if (fault !== 'stage-load') expect(JSON.stringify(now)).toContain(SOLUTION_TEXT);
        expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
      });

      it('GTP DG5 T4: legacy TE Help never gets the reply guard and makes no extra read', async () => {
        reset(fault, EXISTING);
        state.guide = GUIDE;
        const now = await outcome(async () => {
          const anchor = await resolveHelpAnchor(helpDeps(), grant, {
            versionId: VERSION,
            stageId: STAGE,
            sceneId: 'scene-check',
            attemptReleaseCapable: false,
          });
          return heldAnswersOf(anchor) ?? 'no-guard';
        });
        if (fault !== 'stage-load') expect(now).toEqual({ ok: true, value: 'no-guard' });
        expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
        expect(state.guardCalls).toBe(0);
      });

      it('GTP DG5 T4: the legacy Help card never gets the reply guard and makes no extra read', async () => {
        reset(fault, EXISTING);
        state.guide = GUIDE;
        const now = await outcome(() =>
          readLegacyHelpSlide(legacyRequest, pool).then((slide) => 'heldAnswers' in slide),
        );
        if (fault !== 'stage-load') expect(now).toEqual({ ok: true, value: false });
        expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
        expect(state.guardCalls).toBe(0);
      });

      it('media (N2): unsigned, immutable when available; fail closed on lookup faults', async () => {
        reset(fault, EXISTING);
        for (const file of ['tts-s-sol-abc.mp3', 'tts-e1-abc.mp3']) {
          const res = await media(file);
          if (fault === 'db') {
            expect(res.status).toBe(503);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
            expect(res.headers.get('Retry-After')).toBe('5');
          } else if (fault === 'stage-load') {
            // GTP V1.1 P2 (GT-02a): a cold document-store fault on an unclassified Stage
            // fails closed (401 unsigned / 503 signed), never serving openly.
            expect(res.status).toBe(401);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
            expect(res.headers.get('Retry-After')).toBeNull();
          } else {
            expect(res.status).toBe(200);
            expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
          }
        }
        expect(state.calls.context).toBe(0);
        // Owner decision (10 Dec 2026): comparisonMediaAccess (WB-BE05 e126b59c) reads
        // the archived candidate and Stage meta per request. The first read stops a DB fault.
        // requiresNativeNarrationMediaGuard (WB-DL02 86488d5b) is for audio and source rasters;
        // these requests use /media/*.mp3, so that pre-check adds no reads here.
        expect(state.calls.query).toBe(fault === 'db' ? 2 : 4);
      });
    });
  }

  it('media (N2): a classroom that is no teaching package is served as before', async () => {
    reset('none', EXISTING);
    state.document = null;
    const res = await media('tts-s-sol-abc.mp3');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
  });
});

describe('counterparts: a capable client or new content still fails closed', () => {
  // GT-09: the capable cases run on new content (on an existing package the capability is
  // not honoured: the GT-09 block below).
  it('document read: capable + context failure → AttemptHoldUnavailable; legacy + new content too', async () => {
    reset('context', GENERATED);
    const capable = routeHold(true);
    await expect(
      applyLearnerAttemptHold({ ...capable.input, body: documentOf(GENERATED) }, capable.deps),
    ).rejects.toBeInstanceOf(AttemptHoldUnavailable);
    reset('context', GENERATED);
    const legacy = routeHold(false);
    await expect(
      applyLearnerAttemptHold({ ...legacy.input, body: documentOf(GENERATED) }, legacy.deps),
    ).rejects.toBeInstanceOf(AttemptHoldUnavailable);
  });

  it('document read: normal conditions withhold the held check (capable; legacy on new content) and sign on new content', async () => {
    reset('none', GENERATED);
    const capable = routeHold(true);
    const held = await applyLearnerAttemptHold(
      { ...capable.input, body: documentOf(GENERATED) },
      capable.deps,
    );
    expect(JSON.stringify(held.body)).not.toContain(SOLUTION_TEXT);
    expect(held.signLinks).toBe(true);
    expect(state.calls.releases).toBe(1);
    reset('none', GENERATED);
    const legacy = routeHold(false);
    const generated = await applyLearnerAttemptHold(
      { ...legacy.input, body: documentOf(GENERATED) },
      legacy.deps,
    );
    expect(JSON.stringify(generated.body)).not.toContain(SOLUTION_TEXT);
    expect(generated.signLinks).toBe(true);
  });

  // GTP final review fix 1 (b, c): on new content the TE web learner's document read (no
  // `attempt_release_v1`) is enforced and marks the held scene, which is what makes the
  // player re-read that one scene with the capability, and what routes its quiz to the
  // backend. The marker stays the signal after the released scene is swapped in.
  it('TE web learner document read on new content: held and marked; its quiz goes to the backend', async () => {
    reset('none', GENERATED);
    const headers = new Headers({ [CLIENT_CAPABILITIES_HEADER]: TE_WEB_DOCUMENT_CAPABILITIES });
    const { input, deps } = routeHold(declaresAttemptRelease(headers));
    const out = await applyLearnerAttemptHold({ ...input, body: documentOf(GENERATED) }, deps);
    expect(JSON.stringify(out.body)).not.toContain(SOLUTION_TEXT);
    expect(state.calls.releases).toBe(0);
    const scenes = (out.body as { scenes: unknown[] }).scenes;
    expect(heldMarkerOf(scenes[1])).toMatchObject({ state: 'held' });
    resetLearnerStageGradingForTests();
    expect(usesLearnerStageGrading(STAGE, scenes)).toBe(true);
    // A released scene swapped in loses its marker; the Stage keeps the backend grading.
    expect(usesLearnerStageGrading(STAGE, [explain, check])).toBe(true);
    resetLearnerStageGradingForTests();
  });

  it('per-scene read: capable + Stage-load failure → AttemptHoldUnavailable; a new-content scene too', async () => {
    reset('stage-load', EXISTING);
    const capable = routeHold(true);
    await expect(
      applyLearnerAttemptHold({ ...capable.input, body: check }, capable.deps),
    ).rejects.toBeInstanceOf(AttemptHoldUnavailable);
    reset('stage-load', GENERATED);
    const legacy = routeHold(false);
    await expect(
      applyLearnerAttemptHold({ ...legacy.input, body: GENERATED[1] }, legacy.deps),
    ).rejects.toBeInstanceOf(AttemptHoldUnavailable);
  });

  // EXPECTATION CHANGED (A2-Q): owner ruling 6 Dec, "answer-free assistance whenever protection
  // context cannot be resolved" (commit 1a4e76f5). A context fault on a new-content scene no
  // longer rejects with SCENE_RUNTIME_UNAVAILABLE; Help grounds on no scene content and runs the
  // answer-free guard (an empty held list). Never fails open: the held text stays out.
  it('TE Help: capable → withheld view; capable + context failure → answer-free (A2-Q)', async () => {
    reset('none', GENERATED);
    const anchor = { versionId: VERSION, stageId: STAGE, sceneId: 'scene-check' };
    const shown = await resolveHelpAnchor(helpDeps(), grant, {
      ...anchor,
      attemptReleaseCapable: true,
    });
    expect(shown.sceneText).not.toContain(SOLUTION_TEXT);
    reset('context', GENERATED);
    const answerFree = await resolveHelpAnchor(helpDeps(), grant, {
      ...anchor,
      attemptReleaseCapable: true,
    });
    expect(heldAnswersOf(answerFree)).toEqual([]);
    expect(answerFree.sceneText).not.toContain(SOLUTION_TEXT);
  });

  it('GTP DG5 T4: TE Help capable on a held scene → the anchor carries its guide answers (server-side)', async () => {
    reset('none', GENERATED);
    state.guide = GUIDE;
    const anchor = await resolveHelpAnchor(helpDeps(), grant, {
      versionId: VERSION,
      stageId: STAGE,
      sceneId: 'scene-check',
      attemptReleaseCapable: true,
    });
    expect(anchor.sceneText).not.toContain(SOLUTION_TEXT);
    expect(heldAnswersOf(anchor)).toEqual([
      { answer: { type: 'number', value: 3 }, bookText: ITEM },
    ]);
    // The anchor's own shape is unchanged (nothing new reaches a response body).
    expect(JSON.stringify(anchor)).not.toContain('heldAnswers');
  });

  it('GTP DG5 T4: backend Help card on new content → the held slide carries its guide answers', async () => {
    reset('none', GENERATED);
    state.guide = GUIDE;
    const slide = await readLegacyHelpSlide(legacyRequest, pool);
    expect(slide.heldAnswers).toEqual([{ answer: { type: 'number', value: 3 }, bookText: ITEM }]);
  });

  // GTP fix-plan V1.1 A-review M2 (changed expectation, owner ruling A2-Q): the card no longer
  // falls back to answering from the book units on a context fault of a new-content slide; it
  // gets the answer-free reply (an empty held list, the answer-free guard). A held slide whose
  // guard set is empty keeps its empty list (was dropped: no guard at all).
  it('backend Help card: new content → withheld view; new content + context failure → answer-free', async () => {
    reset('none', GENERATED);
    const slide = await readLegacyHelpSlide(legacyRequest, pool);
    expect(slide.sceneText).not.toContain(SOLUTION_TEXT);
    // No guide answer for this check: held with an EMPTY guard set (answer-free guard).
    expect(slide.heldAnswers).toEqual([]);
    reset('context', GENERATED);
    await expect(readLegacyHelpSlide(legacyRequest, pool)).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
    });
    const resolved = await resolveLegacyHelpSlide(
      { ...legacyRequest, turnId: 'op:m2' },
      { queryable: pool as never },
    );
    // B-review Major 5 (changed expectation): the fault form also carries `unreadable`, so the
    // turn answers answer-free with no model call.
    expect(resolved).toEqual({ sceneTitle: '', sceneText: '', heldAnswers: [], unreadable: true });
  });

  it('media: on new content a held file needs a signed link; an unreadable set protects the file', async () => {
    reset('none', GENERATED);
    expect((await media('tts-s-sol-abc.mp3')).status).toBe(401);
    expect((await media('tts-e1-abc.mp3')).status).toBe(200);
    // GTP fix-plan V1.1 A3: a held file needs a learner-scoped link AND a release (an unscoped
    // v1 link, which this test served before A3, is refused: rule 2).
    const v1 = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-s-sol-abc.mp3`,
      Math.floor(Date.now() / 1000) + 600,
    );
    expect((await media('tts-s-sol-abc.mp3', v1.slice(v1.indexOf('?')))).status).toBe(401);
    state.releaseReasons = ['show_solution', 'verified_attempt'];
    const signed = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-s-sol-abc.mp3`,
      Math.floor(Date.now() / 1000) + 600,
      { tenantId: TENANT, studentRef: 'ref-1', learningItemId: '9', learningItemType: 'lesson' },
      VERSION,
    );
    const ok = await media('tts-s-sol-abc.mp3', signed.slice(signed.indexOf('?')));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
    reset('context', GENERATED);
    expect((await media('tts-e1-abc.mp3')).status).toBe(401);
  });
});

describe('N3: the Stage subject reaches the hold; an unknown subject keeps a check held', () => {
  const anchor = { versionId: VERSION, stageId: STAGE, sceneId: 'scene-check' };

  it('TE Help (capable): run subject null → the Stage subject decides; CHEMISTRY or none → held', async () => {
    // GT-09: on new content (the capability is not honoured on an existing package).
    // GTP fix-plan V1.1 A4 (changed expectation, owner ruling d-22/d-27): a CHEMISTRY check
    // now has approved events (verified attempt or show solution), so it is held, not ungated.
    reset('none', GENERATED);
    state.runSubject = null;
    state.document = documentOf(GENERATED, 'CHEMISTRY');
    const chemistry = await resolveHelpAnchor(helpDeps(), grant, {
      ...anchor,
      attemptReleaseCapable: true,
    });
    expect(chemistry.sceneText).not.toContain(SOLUTION_TEXT);
    reset('none', GENERATED);
    state.runSubject = null;
    state.document = documentOf(GENERATED, null);
    const unknown = await resolveHelpAnchor(helpDeps(), grant, {
      ...anchor,
      attemptReleaseCapable: true,
    });
    expect(unknown.sceneText).not.toContain(SOLUTION_TEXT);
  });

  it('per-scene read (capable): the subject comes from the loaded Stage; none → held', async () => {
    // GT-09: on new content (the capability is not honoured on an existing package).
    const { input, deps } = routeHold(true);
    reset('none', GENERATED);
    state.runSubject = null;
    state.document = documentOf(GENERATED, 'CHEMISTRY');
    const chemistry = await applyLearnerAttemptHold({ ...input, body: check }, deps);
    // A4 (changed expectation): held under CHEMISTRY too; the Stage subject still reaches
    // the hold, as the events of its marker show (non-Math check: either event).
    expect(JSON.stringify(chemistry.body)).not.toContain(SOLUTION_TEXT);
    expect(
      (chemistry.body as { attemptBoundary?: { releaseEvents?: string[] } }).attemptBoundary
        ?.releaseEvents,
    ).toEqual(['verified_attempt', 'show_solution']);
    reset('none', GENERATED);
    state.runSubject = null;
    state.document = documentOf(GENERATED, null);
    const unknown = await applyLearnerAttemptHold({ ...input, body: check }, deps);
    expect(JSON.stringify(unknown.body)).not.toContain(SOLUTION_TEXT);
    expect(unknown.heldSceneIds).toEqual(['scene-check']);
    // An unknown subject: the most restrictive events.
    expect(
      (unknown.body as { attemptBoundary?: { releaseEvents?: string[] } }).attemptBoundary
        ?.releaseEvents,
    ).toEqual(['show_solution']);
  });
});

/**
 * GTP remediation GT-09: the client capability is never authorization. `attempt_release_v1`
 * is honoured only on a Stage with new content; on an existing package a client that
 * declares it gets exactly the legacy client's delivery on every path, under every fault.
 */
describe('GT-09: declaring attempt_release_v1 on an existing package acquires nothing', () => {
  for (const fault of FAULTS) {
    it(`document read (${fault}): the stored body, no release read, links unsigned`, async () => {
      reset(fault, EXISTING);
      const document = documentOf(EXISTING);
      const { input, deps } = routeHold(true);
      const out = await applyLearnerAttemptHold({ ...input, body: document }, deps);
      expect(out.body).toBe(document);
      expect(out.signLinks).toBe(false);
      expect(out.heldSceneIds).toEqual([]);
      expect(state.calls.releases).toBe(0);
    });
  }

  it('per-scene read: the stored scene', async () => {
    reset('none', EXISTING);
    const { input, deps } = routeHold(true);
    expect((await applyLearnerAttemptHold({ ...input, body: check }, deps)).body).toBe(check);
  });

  it('TE Help: grounds on the stored scene, no held answers, no access/context/release read', async () => {
    reset('none', EXISTING);
    state.guide = GUIDE;
    const anchor = await resolveHelpAnchor(helpDeps(), grant, {
      versionId: VERSION,
      stageId: STAGE,
      sceneId: 'scene-check',
      attemptReleaseCapable: true,
    });
    expect(anchor.sceneText).toContain(SOLUTION_TEXT);
    expect(heldAnswersOf(anchor)).toBeUndefined();
    expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
  });
});

/**
 * GTP remediation GT-02: uncertainty never becomes open delivery of new protected content.
 * The Stage's media directory exists here (as in production), so the server's first
 * new-content classification leaves the durable marker; a later cold failure (a restart, a
 * cache eviction, the version query failing) fails closed. A Stage that is not marked keeps
 * today's behaviour under every fault (the invariant block above).
 */
describe('GT-02: protected scene and media delivery fail closed on new content', () => {
  const stageDir = `${CLASSROOMS_ROOT}/${STAGE}`;
  beforeEach(async () => {
    await mkdir(stageDir, { recursive: true });
  });
  afterEach(async () => {
    await rm(CLASSROOMS_ROOT, { recursive: true, force: true });
  });

  it('media: a cold Stage-load failure after a restart protects every file of a new-content Stage', async () => {
    reset('none', GENERATED);
    // The first classification (a held file's request) marks the Stage.
    expect((await media('tts-e1-abc.mp3')).status).toBe(200);
    // A restart (the process cache is gone), then the Stage store fails.
    clearProtectedMediaCache();
    state.fault = 'stage-load';
    expect((await media('tts-s-sol-abc.mp3')).status).toBe(401);
    expect((await media('tts-e1-abc.mp3')).status).toBe(401);
    expect(await isMarkedProtectedStage(STAGE)).toBe(true);
    // GTP fix-plan V1.1 A3 rule 5 (A-N6): while the set is unknown a learner link cannot be
    // checked against its release. Before A3 this signed v1 link was served; now an unscoped
    // link is refused and a scoped one is refused retryably (503).
    const signed = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-s-sol-abc.mp3`,
      Math.floor(Date.now() / 1000) + 600,
    );
    const refused = await media('tts-s-sol-abc.mp3', signed.slice(signed.indexOf('?')));
    expect(refused.status).toBe(401);
    expect(refused.headers.get('Cache-Control')).toBe('no-store');
    const scoped = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-s-sol-abc.mp3`,
      Math.floor(Date.now() / 1000) + 600,
      { tenantId: TENANT, studentRef: 'ref-1', learningItemId: '9', learningItemType: 'lesson' },
    );
    expect((await media('tts-s-sol-abc.mp3', scoped.slice(scoped.indexOf('?')))).status).toBe(503);
  });

  it('media: a version-resolution failure on new content is never "nothing protected"', async () => {
    reset('db', GENERATED);
    const res = await media('tts-s-sol-abc.mp3');
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(state.calls.context).toBe(0);
    expect(state.calls.query).toBe(1);
  });

  it('media: an aliased spelling of a held file is the same protected file', async () => {
    reset('none', GENERATED);
    for (const segments of [
      ['media', '', 'tts-s-sol-abc.mp3'],
      ['media', '.', 'tts-s-sol-abc.mp3'],
    ]) {
      const res = await media('tts-s-sol-abc.mp3', '', segments);
      expect(res.status).toBe(401);
    }
  });

  it('media: a link signed for another Stage or another file never opens a held file (already enforced)', async () => {
    reset('none', GENERATED);
    const exp = Math.floor(Date.now() / 1000) + 600;
    const foreign = signLearnerMediaUrls(
      '/api/classroom-media/stage-other/media/tts-s-sol-abc.mp3',
      exp,
    );
    expect((await media('tts-s-sol-abc.mp3', foreign.slice(foreign.indexOf('?')))).status).toBe(
      401,
    );
    const other = signLearnerMediaUrls(`/api/classroom-media/${STAGE}/media/tts-e1-abc.mp3`, exp);
    expect((await media('tts-s-sol-abc.mp3', other.slice(other.indexOf('?')))).status).toBe(401);
  });

  it('media: a held file on a scoped signed link is re-validated; a revoked or other learner is refused', async () => {
    reset('none', GENERATED);
    const scope = {
      tenantId: TENANT,
      studentRef: 'ref-1',
      learningItemId: '9',
      learningItemType: 'lesson',
    };
    const signed = signLearnerMediaUrls(
      `/api/classroom-media/${STAGE}/media/tts-s-sol-abc.mp3`,
      Math.floor(Date.now() / 1000) + 600,
      scope,
    );
    const query = signed.slice(signed.indexOf('?'));
    // GTP fix-plan V1.1 A3 rule 3: served only once released (A-N4 in the A3 block).
    state.releaseReasons = ['show_solution', 'verified_attempt'];
    expect((await media('tts-s-sol-abc.mp3', query)).status).toBe(200);
    expect(state.scopeChecks).toBe(1);
    state.scopeOutcome = { kind: 'denied', reason: 'subscription_inactive' };
    const refused = await media('tts-s-sol-abc.mp3', query);
    expect(refused.status).toBe(403);
    expect(refused.headers.get('Cache-Control')).toBe('no-store');
    // A file that is not held keeps today's open delivery (no scope check).
    state.scopeChecks = 0;
    expect((await media('tts-e1-abc.mp3')).status).toBe(200);
    expect(state.scopeChecks).toBe(0);
  });

  it('per-scene read: a Stage-load failure on a marked Stage fails closed for a legacy client too', async () => {
    await markProtectedStage(STAGE);
    reset('stage-load', GENERATED);
    const { input, deps } = routeHold(false);
    // The scene itself carries no new-content signal; only the Stage knows.
    await expect(applyLearnerAttemptHold({ ...input, body: check }, deps)).rejects.toBeInstanceOf(
      AttemptHoldUnavailable,
    );
  });

  it('a marker never overrides a Stage that reads: a legacy document is served as today', async () => {
    await markProtectedStage(STAGE);
    reset('none', EXISTING);
    const res = await media('tts-s-sol-abc.mp3');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
    const { input, deps } = routeHold(false);
    const document = documentOf(EXISTING);
    expect((await applyLearnerAttemptHold({ ...input, body: document }, deps)).body).toBe(document);
  });

  // GTP fix-plan V1.1 B-review Major 5 (lead ruling): a raw read fault (the version or the
  // Stage document) on a slide whose Stage carries the durable new-content marker is the
  // answer-free fault path (no slide text, empty held list, `unreadable`), never the
  // unguarded card from the book units. A legacy Stage is never marked: unchanged (R-291).
  it('B-review Major 5: a read fault on a marked new-content Stage → answer-free; legacy unchanged', async () => {
    const request = { ...legacyRequest, turnId: 'op:b-review-m5' };
    const deps = { queryable: pool as never };
    const ANSWER_FREE = { sceneTitle: '', sceneText: '', heldAnswers: [], unreadable: true };
    reset('none', GENERATED);
    await readLegacyHelpSlide(legacyRequest, pool);
    await markProtectedStage(STAGE);
    state.fault = 'stage-load';
    expect(await resolveLegacyHelpSlide(request, deps)).toEqual(ANSWER_FREE);
    // The version read itself fails: the Stage this version was read with decides.
    state.fault = 'none';
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    expect(await resolveLegacyHelpSlide(request, deps)).toEqual(ANSWER_FREE);
    // A known pinned, unmarked Stage keeps the book-unit fallback through the same faults.
    await rm(CLASSROOMS_ROOT, { recursive: true, force: true });
    await mkdir(stageDir, { recursive: true });
    reset('stage-load', EXISTING);
    const pinnedVersion = {
      id: VERSION,
      tenantId: TENANT,
      status: 'approved',
      currentStageId: STAGE,
      teachingModel: { key: 'g5', version: 'g5.v12' },
    } as never;
    vi.mocked(readVersion)
      .mockResolvedValueOnce(pinnedVersion)
      .mockResolvedValueOnce(pinnedVersion);
    expect(await resolveLegacyHelpSlide(request, deps)).toBeNull();
    reset('none', EXISTING);
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    expect(await resolveLegacyHelpSlide(request, deps)).toBeNull();
  });

  // GTP fix-plan V1.1 F4-review (owner ruling A2-Q, never fail open): a raw fault reading a
  // version this process never read leaves no remembered Stage, so the protection context is
  // unresolved: answer-free, never the unguarded book-unit card. A pinned version that reads
  // normally is unchanged (its stored slide, no guard).
  it('F4-review: a raw fault on a never-read version → answer-free; a normal pinned read unchanged', async () => {
    const ANSWER_FREE = { sceneTitle: '', sceneText: '', heldAnswers: [], unreadable: true };
    const neverRead = {
      ...legacyRequest,
      turnId: 'op:f4-never-read',
      helpScope: {
        ...legacyRequest.helpScope,
        slide: { ...legacyRequest.helpScope.slide!, versionId: 'tpv-f4-never-read' },
      },
    };
    reset('none', EXISTING);
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    expect(await resolveLegacyHelpSlide(neverRead, { queryable: pool as never })).toEqual(
      ANSWER_FREE,
    );
    reset('none', EXISTING);
    const normal = await resolveLegacyHelpSlide(
      { ...legacyRequest, turnId: 'op:f4-normal' },
      { queryable: pool as never },
    );
    expect(normal).not.toBeNull();
    expect(normal).not.toHaveProperty('unreadable');
    expect(normal).not.toHaveProperty('heldAnswers');
    expect(normal!.sceneText).toContain(SOLUTION_TEXT);
  });

  it('a legacy Stage is never marked by its reads', async () => {
    reset('none', EXISTING);
    expect((await media('tts-s-sol-abc.mp3')).status).toBe(200);
    expect(await isMarkedProtectedStage(STAGE)).toBe(false);
  });
});

/**
 * GTP remediation GT-01/GT-02 follow-up (FS-04): with a verified learner grant the SERVER
 * decides the Pi protection from the route's one version read. A client that omits the
 * held marker (and sends the full stored scene) on a held g5.v16 scene is still guarded,
 * and `read_scene` reads only the server's withheld view. A pinned Stage gets no guard and
 * no extra read; a failure fails closed.
 */
describe('GT-01/GT-02: the Pi guard decision is server-authoritative', () => {
  const v16 = {
    teachingModelVersion: 'g5.v16',
    failed: false,
    version: { id: VERSION, currentStageId: STAGE, status: 'approved' },
  };
  // A modified client: the stored held scene in full, no held marker, no capability.
  const clientState = () => ({
    stage: { id: STAGE, language: 'ar' },
    currentSceneId: 'scene-check',
    scenes: [explain, check] as unknown[],
  });
  beforeEach(() => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'svc');
  });

  // A guide answer the item text does not already give (3 is a given of the item).
  const GUIDE_SEVEN = {
    items: [
      {
        contentUnitId: 'u-check',
        label: '1',
        status: 'approved',
        answer: { type: 'number', value: 7 },
      },
    ],
  };

  it('a client omitting the held marker on a held g5.v16 scene is still guarded', async () => {
    reset('none', GENERATED);
    state.guide = GUIDE_SEVEN;
    state.piGrants = [staffGrant];
    const protection = await resolvePiProtection(
      new Headers(),
      clientState(),
      async () => helpDeps(),
      v16,
    );
    // FS-04 as it was: the client-snapshot decision (no server stage model) is bypassed by
    // this very request.
    const legacyResolveDeps = vi.fn(async () => helpDeps());
    expect(await resolvePiReplyGuard(new Headers(), clientState(), legacyResolveDeps)).toBeNull();
    expect(legacyResolveDeps).not.toHaveBeenCalled();
    expect(protection.guard?.check('الناتج يساوي 7')).toBe(true);
    expect(protection.guard?.check('ما هو الميل؟ ابدأ من المعادلة العامة.')).toBe(false);
    expect([...(protection.heldScenes?.keys() ?? [])]).toEqual(['scene-check']);
    expect(JSON.stringify(protection.heldScenes?.get('scene-check'))).not.toContain(SOLUTION_TEXT);
  });

  it('read_scene of a held scene under a guarded request returns no solution', async () => {
    reset('none', GENERATED);
    state.guide = GUIDE;
    state.piGrants = [staffGrant];
    const store = clientState();
    const protection = await resolvePiProtection(new Headers(), store, async () => helpDeps(), v16);
    const body = {
      messages: [],
      storeState: {
        ...store,
        mode: 'autonomous',
        whiteboardOpen: false,
        scenes: withServerHeldScenes(store.scenes as { id?: unknown }[], protection.heldScenes),
      },
      config: { agentIds: ['default-1'] },
      apiKey: '',
    } as unknown as StatelessChatRequest;
    const tool = buildReadSceneTool({ body });
    const read = await tool.execute('read-1', { sceneId: 'scene-check' });
    const text = JSON.stringify(read);
    expect(text).toContain('"status":"ok"');
    // The protected solution element (spotlighted only after the try cue) is withheld.
    expect(text).not.toContain('y=2x+3');
    expect(text).not.toContain(SOLUTION_TEXT);
    // The client's own copy, unprojected, would have carried it.
    const raw = await buildReadSceneTool({
      body: { ...body, storeState: { ...body.storeState, scenes: [explain, check] } },
    } as never).execute('read-2', { sceneId: 'scene-check' });
    expect(JSON.stringify(raw)).toContain('y=2x+3');
  });

  it('pinned versions: no guard and no read beyond the route version read', async () => {
    reset('none', GENERATED);
    state.piGrants = [grant];
    const resolveDeps = vi.fn(async () => helpDeps());
    for (const pinned of ['g5.v15', 'g5.v12', 'g5.v1']) {
      const capableHeaders = new Headers({ [CLIENT_CAPABILITIES_HEADER]: 'attempt_release_v1' });
      const marked = {
        ...clientState(),
        scenes: [explain, { ...check, attemptBoundary: { state: 'held' } }],
      };
      const protection = await resolvePiProtection(capableHeaders, marked, resolveDeps, {
        ...v16,
        teachingModelVersion: pinned,
      });
      expect(protection).toEqual({ guard: null });
    }
    expect(resolveDeps).not.toHaveBeenCalled();
    expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
  });

  it('a read failure on a verified grant fails closed; a true not-found and no grant do not', async () => {
    state.piGrants = [grant];
    // The route's version read failed (no cached version): GTP remediation challenge fix 3
    // (lead decision) fails closed when the client's snapshot shows new content, a held
    // marker or the capability (today's predicate)...
    reset('none', GENERATED);
    state.piGrants = [grant];
    const snapshots = [
      { headers: new Headers(), store: { ...clientState(), scenes: GENERATED } },
      {
        headers: new Headers(),
        store: {
          ...clientState(),
          scenes: [explain, { ...check, attemptBoundary: { state: 'held' } }],
        },
      },
      {
        headers: new Headers({ [CLIENT_CAPABILITIES_HEADER]: 'attempt_release_v1' }),
        store: clientState(),
      },
    ];
    for (const { headers, store } of snapshots) {
      const failedVersion = await resolvePiProtection(headers, store, async () => helpDeps(), {
        failed: true,
      });
      expect(failedVersion.guard?.check('أي رد')).toBe(true);
    }
    // GTP fix-plan V1.1 A2 (owner ruling A2-Q): the former residual is closed. A legacy-looking
    // snapshot no longer decides anything: a grant WITHOUT the signed Teaching Model claim gets
    // the answer-free reply (never fail open)...
    expect(
      (
        await resolvePiProtection(new Headers(), clientState(), async () => helpDeps(), {
          failed: true,
        })
      ).guard?.check('أي رد'),
    ).toBe(true);
    // ...and a grant whose signed claim names a pinned version keeps today's behaviour (DEC-04).
    state.piGrants = [{ ...grant, teachingModelVersion: 'g5.v12' }];
    expect(
      await resolvePiProtection(new Headers(), clientState(), async () => helpDeps(), {
        failed: true,
      }),
    ).toEqual({ guard: null });
    state.piGrants = [grant];
    // The held set cannot be computed (context, Stage store).
    for (const fault of ['context', 'stage-load'] as const) {
      reset(fault, GENERATED);
      state.piGrants = [staffGrant];
      const failed = await resolvePiProtection(
        new Headers(),
        clientState(),
        async () => helpDeps(),
        v16,
      );
      expect(failed.guard?.check('أي رد')).toBe(true);
    }
    // GTP V1.1 P2 (GT-01a): missing version / unknown authority and mismatched currentStageId
    // fail closed to answer-free assistance (never unrestricted delivery).
    reset('none', GENERATED);
    state.piGrants = [staffGrant];
    expect(
      (
        await resolvePiProtection(new Headers(), clientState(), async () => helpDeps(), {
          failed: false,
        })
      ).guard?.check('أي رد'),
    ).toBe(true);
    // A version whose current Stage is another: fails closed (answer-free), never unguarded.
    expect(
      (
        await resolvePiProtection(new Headers(), clientState(), async () => helpDeps(), {
          ...v16,
          version: { ...v16.version, currentStageId: 'stage-other' },
        })
      ).guard?.check('أي رد'),
    ).toBe(true);
    // No grant: unchanged.
    state.piGrants = [];
    expect(
      await resolvePiProtection(new Headers(), clientState(), async () => helpDeps(), v16),
    ).toEqual({ guard: null });
  });

  // GTP remediation challenge fix 1 (GT-01): the guard never depends on the client's
  // `currentSceneId`: on a verified g5.v16 grant it covers every held scene of the Stage.
  it('a client pointing currentSceneId at a non-held scene is still guarded on the held one', async () => {
    for (const currentSceneId of ['scene-explain', null]) {
      reset('none', GENERATED);
      state.guide = GUIDE_SEVEN;
      state.piGrants = [staffGrant];
      const forged = { ...clientState(), currentSceneId };
      const protection = await resolvePiProtection(
        new Headers(),
        forged,
        async () => helpDeps(),
        v16,
      );
      expect([...(protection.heldScenes?.keys() ?? [])]).toEqual(['scene-check']);
      expect(protection.guard).not.toBeNull();
      expect(protection.guard?.check('الناتج يساوي 7')).toBe(true);
      expect(protection.guard?.check('ما هو الميل؟ ابدأ من المعادلة العامة.')).toBe(false);
    }
  });

  // GTP remediation challenge fix 1 (GT-01 b): a Stage id the cookie holds no learner grant
  // for (or none at all) never makes a learner request unguarded: the one learner grant
  // names the Stage; with several, the request fails closed.
  it('a stage id the cookie holds no grant for resolves the Stage from the one learner grant', async () => {
    for (const stage of [{ id: 'stage-not-granted', language: 'ar' }, { language: 'ar' }]) {
      reset('none', GENERATED);
      state.guide = GUIDE_SEVEN;
      state.piGrants = [staffGrant];
      vi.mocked(readVersion).mockResolvedValueOnce({
        id: VERSION,
        tenantId: TENANT,
        status: 'approved',
        currentStageId: STAGE,
        teachingModel: { key: 'g5', version: 'g5.v16' },
      } as never);
      const forged = { ...clientState(), stage };
      const protection = await resolvePiProtection(new Headers(), forged, async () => helpDeps(), {
        failed: false,
      });
      expect(protection.guard).not.toBeNull();
      expect(protection.guard?.check('الناتج يساوي 7')).toBe(true);
      expect([...(protection.heldScenes?.keys() ?? [])]).toEqual(['scene-check']);
    }
  });

  /** The Pi route's own composition (`app/api/chat/pi/route.ts`): one stage model, then the protection. */
  async function piTurn(headers: Headers, store: ReturnType<typeof clientState>) {
    const stageModel = await resolvePiStageModel(headers, store.stage, async () => helpDeps());
    const protection = await resolvePiProtection(
      headers,
      store,
      async () => helpDeps(),
      stageModel,
    );
    return { teachingModelVersion: stageModel.teachingModelVersion, protection };
  }
  const pinnedRow = (teachingModelVersion: string) =>
    ({
      id: VERSION,
      tenantId: TENANT,
      status: 'approved',
      currentStageId: STAGE,
      teachingModel: { key: 'g5', version: teachingModelVersion },
    }) as never;

  // GTP remediation challenge fix 3: a pinned version is immutable, so its Teaching Model is
  // read at most once per version per process; a version-read fault on a pinned Stage keeps
  // today's behaviour (no guard, today's identity), never the fixed reply on every turn.
  it('route: a pinned-version Stage makes at most one version read per version per process', async () => {
    reset('none', EXISTING);
    state.piGrants = [grant];
    vi.mocked(readVersion).mockClear();
    vi.mocked(readVersion).mockResolvedValueOnce(pinnedRow('g5.v12'));
    const first = await piTurn(new Headers(), clientState());
    const second = await piTurn(new Headers(), clientState());
    expect(first).toEqual({ teachingModelVersion: 'g5.v12', protection: { guard: null } });
    expect(second).toEqual(first);
    expect(readVersion).toHaveBeenCalledTimes(1);
    // A cached pinned version survives a later read fault: no read, today's behaviour.
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    expect(await piTurn(new Headers(), clientState())).toEqual(first);
    expect(readVersion).toHaveBeenCalledTimes(1);
  });

  // GTP remediation round-3 fix 1: a draft's Teaching Model can change (`relinkVersionStage`
  // rewrites it with a new Stage), so only a learner read of a learner-servable version
  // (approved / superseded) is cached, keyed by tenant, version AND Stage.
  it('round-3 fix 1: a draft relinked from g5.v15 to g5.v16 is re-read; preview and draft reads never fill the cache', async () => {
    reset('none', EXISTING);
    const row = (model: string, stageId: string, status: string) =>
      ({
        id: VERSION,
        tenantId: TENANT,
        status,
        currentStageId: stageId,
        teachingModel: { key: 'g5', version: model },
      }) as never;
    const preview = { ...grant, purpose: 'preview', student: undefined, stageId: 'stage-old' };
    // Start from a clean mock (no queued value of an earlier case).
    vi.mocked(readVersion).mockReset();
    // 1) A staff preview of the g5.v15 draft on its old Stage.
    state.piGrants = [preview];
    vi.mocked(readVersion).mockResolvedValueOnce(row('g5.v15', 'stage-old', 'draft'));
    const first = await resolvePiStageModel(new Headers(), { id: 'stage-old' }, async () =>
      helpDeps(),
    );
    expect(first.teachingModelVersion).toBe('g5.v15');
    // 2) The draft is regenerated on g5.v16 (same version id, new Stage), approved, and a
    //    learner opens the new Stage: read again, never the stale g5.v15.
    state.piGrants = [grant];
    vi.mocked(readVersion).mockResolvedValueOnce(row('g5.v16', STAGE, 'approved'));
    const second = await resolvePiStageModel(new Headers(), { id: STAGE }, async () => helpDeps());
    expect(second.teachingModelVersion).toBe('g5.v16');
    expect(readVersion).toHaveBeenCalledTimes(2);
    // A learner read of a draft is not cached either (its model may still be relinked).
    reset('none', EXISTING);
    state.piGrants = [grant];
    vi.mocked(readVersion).mockClear();
    vi.mocked(readVersion).mockResolvedValueOnce(row('g5.v15', STAGE, 'draft'));
    vi.mocked(readVersion).mockResolvedValueOnce(row('g5.v16', STAGE, 'draft'));
    expect(
      (await resolvePiStageModel(new Headers(), { id: STAGE }, async () => helpDeps()))
        .teachingModelVersion,
    ).toBe('g5.v15');
    expect(
      (await resolvePiStageModel(new Headers(), { id: STAGE }, async () => helpDeps()))
        .teachingModelVersion,
    ).toBe('g5.v16');
    expect(readVersion).toHaveBeenCalledTimes(2);
    // A preview read of an approved version is not cached (only a learner read is).
    reset('none', EXISTING);
    state.piGrants = [{ ...preview, stageId: STAGE }];
    vi.mocked(readVersion).mockClear();
    vi.mocked(readVersion).mockResolvedValue(row('g5.v12', STAGE, 'approved'));
    await resolvePiStageModel(new Headers(), { id: STAGE }, async () => helpDeps());
    await resolvePiStageModel(new Headers(), { id: STAGE }, async () => helpDeps());
    expect(readVersion).toHaveBeenCalledTimes(2);
    vi.mocked(readVersion).mockReset();
    vi.mocked(readVersion).mockImplementation(
      async () =>
        ({ id: VERSION, tenantId: TENANT, status: 'approved', currentStageId: STAGE }) as never,
    );
  });

  it('route: a version-read fault decides from the signed grant claim, never the snapshot (A2)', async () => {
    reset('none', EXISTING);
    // GTP fix-plan V1.1 A2-Q: no claim (a grant minted before A2) ⇒ the answer-free reply,
    // whatever legacy-looking snapshot the client sends.
    state.piGrants = [grant];
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    const unclaimed = await piTurn(new Headers(), clientState());
    expect(unclaimed.teachingModelVersion).toBeUndefined();
    expect(unclaimed.protection.guard?.check('أي رد')).toBe(true);
    // A pinned claim keeps today's behaviour (no guard, today's identity) during the fault.
    state.piGrants = [{ ...grant, teachingModelVersion: 'g5.v12' }];
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    expect(await piTurn(new Headers(), clientState())).toEqual({
      teachingModelVersion: 'g5.v12',
      protection: { guard: null },
    });
    // A g5.v16 claim (staff preview) fails closed even on a legacy-looking snapshot.
    state.piGrants = [{ ...staffGrant, teachingModelVersion: 'g5.v16' }];
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    const v16Claim = await piTurn(new Headers(), clientState());
    expect(v16Claim.protection.guard?.check('أي رد')).toBe(true);
    // A-N1 during the fault: a real learner whose claim is g5.v16 is refused.
    state.piGrants = [{ ...grant, teachingModelVersion: 'g5.v16' }];
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    expect((await piTurn(new Headers(), clientState())).protection.refused).toBe(true);
    state.piGrants = [grant];
    // A snapshot showing new content still fails closed.
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    const generated = await piTurn(new Headers(), { ...clientState(), scenes: GENERATED });
    expect(generated.protection.guard?.check('أي رد')).toBe(true);
  });

  it('a stage id matching none of several learner grants fails closed', async () => {
    reset('none', GENERATED);
    state.piGrants = [grant, { ...grant, stageId: 'stage-two', versionId: 'tpv-two' }];
    const forged = { ...clientState(), stage: { id: 'stage-not-granted', language: 'ar' } };
    const protection = await resolvePiProtection(new Headers(), forged, async () => helpDeps(), {
      failed: false,
    });
    expect(protection.guard?.check('أي رد')).toBe(true);
  });

  // GTP remediation round-3 fix 4: path (b) keeps the legacy invariant. Several learner grants
  // none of which names the client's Stage: each grant's model comes through the cache; only
  // a g5.v16 or unknown one fails closed. One grant with a read fault: today's legacy-on-fault
  // rule (a cached g5.v16 or the snapshot predicate), never an unconditional fixed reply.
  describe('round-3 fix 4: path (b), legacy snapshots', () => {
    const TWO = 'tpv-two';
    const rowOf = (versionId: string, stageId: string, model?: string) =>
      ({
        id: versionId,
        tenantId: TENANT,
        status: 'approved',
        currentStageId: stageId,
        ...(model ? { teachingModel: { key: 'g5', version: model } } : {}),
      }) as never;
    const twoGrants = () => [grant, { ...grant, stageId: 'stage-two', versionId: TWO }];
    const unnamed = (scenes: unknown[]) => ({
      ...clientState(),
      stage: { id: 'stage-not-granted', language: 'ar' },
      scenes,
    });
    const restore = () => {
      vi.mocked(readVersion).mockReset();
      vi.mocked(readVersion).mockImplementation(
        async () =>
          ({ id: VERSION, tenantId: TENANT, status: 'approved', currentStageId: STAGE }) as never,
      );
    };
    afterEach(restore);

    it('two pinned (g5.v12) grants: no guard, and no read beyond the cache', async () => {
      reset('none', EXISTING);
      state.piGrants = twoGrants();
      vi.mocked(readVersion).mockReset();
      vi.mocked(readVersion).mockImplementation(async (_pool, versionId) =>
        versionId === TWO ? rowOf(TWO, 'stage-two', 'g5.v12') : rowOf(VERSION, STAGE, 'g5.v12'),
      );
      const turn = async () => {
        const store = unnamed(EXISTING);
        const stageModel = await resolvePiStageModel(new Headers(), store.stage, async () =>
          helpDeps(),
        );
        return resolvePiProtection(new Headers(), store, async () => helpDeps(), stageModel);
      };
      // Cold: one read per grant fills the cache.
      expect(await turn()).toEqual({ guard: null });
      expect(readVersion).toHaveBeenCalledTimes(2);
      vi.mocked(readVersion).mockClear();
      // Warm: no read at all.
      expect(await turn()).toEqual({ guard: null });
      expect(readVersion).not.toHaveBeenCalled();
      expect(state.calls).toEqual({ context: 0, releases: 0, access: 0, query: 0 });
    });

    it('several grants, one g5.v16 or unknown (fault, no model): fails closed', async () => {
      for (const second of [
        async () => rowOf(TWO, 'stage-two', 'g5.v16'),
        async () => {
          throw new Error('db down');
        },
        async () => rowOf(TWO, 'stage-two'),
      ]) {
        reset('none', EXISTING);
        state.piGrants = twoGrants();
        vi.mocked(readVersion).mockReset();
        vi.mocked(readVersion).mockImplementation(async (_pool, versionId) =>
          versionId === TWO ? second() : rowOf(VERSION, STAGE, 'g5.v12'),
        );
        const protection = await resolvePiProtection(
          new Headers(),
          unnamed(EXISTING),
          async () => helpDeps(),
          { failed: false },
        );
        expect(protection.guard?.check('أي رد')).toBe(true);
      }
    });

    it('one grant, version read fault: decided by the signed claim (A2), GENERATED fails closed', async () => {
      reset('none', EXISTING);
      vi.mocked(readVersion).mockReset();
      vi.mocked(readVersion).mockRejectedValue(new Error('db down'));
      // GTP fix-plan V1.1 A2-Q: no claim ⇒ answer-free, even on a legacy snapshot.
      state.piGrants = [grant];
      expect(
        (
          await resolvePiProtection(new Headers(), unnamed(EXISTING), async () => helpDeps(), {
            failed: false,
          })
        ).guard?.check('أي رد'),
      ).toBe(true);
      // A pinned claim: today's behaviour (DEC-04).
      state.piGrants = [{ ...grant, teachingModelVersion: 'g5.v12' }];
      expect(
        await resolvePiProtection(new Headers(), unnamed(EXISTING), async () => helpDeps(), {
          failed: false,
        }),
      ).toEqual({ guard: null });
      state.piGrants = [grant];
      // A snapshot showing new content (or a held marker, or the capability) fails closed.
      const generated = await resolvePiProtection(
        new Headers(),
        unnamed(GENERATED),
        async () => helpDeps(),
        { failed: false },
      );
      expect(generated.guard?.check('أي رد')).toBe(true);
      const capable = await resolvePiProtection(
        new Headers({ [CLIENT_CAPABILITIES_HEADER]: 'attempt_release_v1' }),
        unnamed(EXISTING),
        async () => helpDeps(),
        { failed: false },
      );
      expect(capable.guard?.check('أي رد')).toBe(true);
    });

    it('A2: several grants with a fault decide from their signed claims (pinned: no guard)', async () => {
      reset('none', EXISTING);
      state.piGrants = [
        { ...grant, teachingModelVersion: 'g5.v12' },
        { ...grant, stageId: 'stage-two', versionId: TWO, teachingModelVersion: 'g5.v12' },
      ];
      vi.mocked(readVersion).mockReset();
      vi.mocked(readVersion).mockRejectedValue(new Error('db down'));
      expect(
        await resolvePiProtection(new Headers(), unnamed(EXISTING), async () => helpDeps(), {
          failed: false,
        }),
      ).toEqual({ guard: null });
    });
  });
});

/**
 * GTP fix-plan V1.1 A2 (GT-01, R3-04; owner ruling A2-Q): the guard corpus of a held scene
 * also covers its activities' own stored keys and the value of a closed calculation its
 * prompt asks for (provisional until C2 binds activity authority). A held scene whose guard
 * set is still EMPTY gets the answer-free reply in both Pi (Stage-wide, whatever
 * `currentSceneId` says) and Stage Help. A version read fault in Help never reaches the model.
 */
describe('A2: guard corpus and the empty-set rule (Pi and Help)', () => {
  const v16 = {
    teachingModelVersion: 'g5.v16',
    failed: false,
    version: { id: VERSION, currentStageId: STAGE, status: 'approved' },
  };
  const activity = (prompt: string, key: unknown) => ({
    id: 'act-1',
    type: 'activity',
    pattern: 'check',
    prompt,
    inputType: 'numeric',
    evaluation: 'deterministic',
    key,
  });
  const withActivity = (act: unknown) => [
    explain,
    { ...check, attemptBoundary: { boundaryActionIndex: 3 }, actions: [...check.actions, act] },
  ];
  const piState = (scenes: unknown[], currentSceneId = 'scene-check') => ({
    stage: { id: STAGE, language: 'ar' },
    currentSceneId,
    scenes,
  });
  beforeEach(() => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'svc');
  });

  it('A-N3 / empty set: a held scene with no guide answer and no key gets the answer-free reply in Pi', async () => {
    for (const currentSceneId of ['scene-check', 'scene-explain']) {
      reset('none', GENERATED);
      state.guide = null;
      state.piGrants = [staffGrant];
      const protection = await resolvePiProtection(
        new Headers(),
        piState(GENERATED, currentSceneId),
        async () => helpDeps(),
        v16,
      );
      expect([...(protection.heldScenes?.keys() ?? [])]).toEqual(['scene-check']);
      // Stage-wide: every reply of the turn is replaced while the scene is held.
      expect(protection.guard?.check('ابدأ بتحديد الميل.')).toBe(true);
    }
  });

  it('the guard covers an activity key and the prompt’s closed-calculation value', async () => {
    reset('none', withActivity(activity('كم ناتج 15 ÷ 3؟', { kind: 'numeric', value: '5' })));
    state.piGrants = [staffGrant];
    const byKey = await resolvePiProtection(
      new Headers(),
      piState(withActivity(activity('كم ناتج 15 ÷ 3؟', { kind: 'numeric', value: '5' }))),
      async () => helpDeps(),
      v16,
    );
    expect(byKey.guard?.check('الناتج يساوي 5')).toBe(true);
    expect(byKey.guard?.check('ابدأ بتحديد الميل.')).toBe(false);
    // No key at all: the prompt's own closed calculation is still guarded.
    const noKey = withActivity(activity('كم ناتج 15 ÷ 3؟', undefined));
    reset('none', noKey);
    state.piGrants = [staffGrant];
    const byCalculation = await resolvePiProtection(
      new Headers(),
      piState(noKey),
      async () => helpDeps(),
      v16,
    );
    expect(byCalculation.guard?.check('الناتج يساوي 5')).toBe(true);
    expect(byCalculation.guard?.check('ابدأ بتحديد الميل.')).toBe(false);
  });

  async function helpGuard(grantUsed: VerifiedLearnerGrant) {
    const anchor = await resolveHelpAnchor(helpDeps(), grantUsed, {
      versionId: VERSION,
      stageId: STAGE,
      sceneId: 'scene-check',
      attemptReleaseCapable: true,
    });
    const prepared = await prepareHelpTurn(
      { history: [], turnId: 't-1' } as never,
      {
        academic: null,
        selection: {
          units: [],
          capped: false,
          droppedUnitIds: [],
          totalChars: 0,
          truncated: false,
        },
        scope: { decision: 'scene', overlap: 0, keywordCount: 0 },
        lineage: { status: 'own_attempt', resolvedAttemptId: null },
        anchor,
        candidates: [],
        stepRef: null,
        intentHint: null,
      } as never,
    );
    return (prepared as { replyGuard?: (reply: string) => boolean }).replyGuard;
  }

  it('A-N12: Stage Help on a held scene with an empty guard set gets the answer-free reply', async () => {
    reset('none', GENERATED);
    state.guide = null;
    const guard = await helpGuard(staffGrant);
    expect(guard).toBeDefined();
    expect(guard?.('ابدأ بتحديد الميل.')).toBe(true);
  });

  it('Help with a non-empty set stays value-based (an activity key guarded)', async () => {
    reset('none', withActivity(activity('كم ناتج 15 ÷ 3؟', { kind: 'numeric', value: '5' })));
    const guard = await helpGuard(staffGrant);
    expect(guard?.('الناتج يساوي 5')).toBe(true);
    expect(guard?.('ابدأ بتحديد الميل.')).toBe(false);
  });

  it('legacy (pinned, no new content) Help still gets no guard', async () => {
    reset('none', EXISTING);
    expect(await helpGuard(grant)).toBeUndefined();
  });

  it('A2 Help: a version read fault never reaches the model (fails closed, retryable)', async () => {
    reset('none', GENERATED);
    vi.mocked(readVersion).mockRejectedValueOnce(new Error('db down'));
    await expect(helpGuard(staffGrant)).rejects.toThrow();
  });
});

/**
 * GTP fix-plan V1.1 A3 (GT-02, d-23): held media of a new-content (g5.v16) Stage. A valid
 * signature alone never serves a held file: only an editor grant, or a v2/v3 learner link
 * whose scope Kafuo still admits AND whose held activities the backend reports released
 * (the existing release read). v1 links and the `openmaic_access` cookie never open a held
 * file; a v3 link's set is its signing version's (the predecessor gap); a classification
 * fault treats every learner-signed file of the Stage as protected (refused, retryable);
 * pinned versions keep DEC-04.
 */
describe('A3: held media is released media; old links and the access cookie never open it', () => {
  const stageDir = `${CLASSROOMS_ROOT}/${STAGE}`;
  const SCOPE = {
    tenantId: TENANT,
    studentRef: 'ref-1',
    learningItemId: '9',
    learningItemType: 'lesson',
  };
  const HELD = 'tts-s-sol-abc.mp3';
  const OPEN = 'tts-e1-abc.mp3';
  const RELEASED = ['show_solution', 'verified_attempt'];
  const exp = () => Math.floor(Date.now() / 1000) + 600;
  function link(stageId: string, file: string, scope: typeof SCOPE | null, versionId?: string) {
    const signed = signLearnerMediaUrls(
      `/api/classroom-media/${stageId}/media/${file}`,
      exp(),
      scope,
      versionId,
    );
    return signed.slice(signed.indexOf('?'));
  }
  beforeEach(async () => {
    await mkdir(stageDir, { recursive: true });
  });
  afterEach(async () => {
    await rm(CLASSROOMS_ROOT, { recursive: true, force: true });
  });

  it('rule 1: a v3 link binds the signing version; without a version the links are unchanged', async () => {
    const v3 = link(STAGE, HELD, SCOPE, VERSION);
    expect(v3).toContain(`&vid=${VERSION}&sig=`);
    const e = exp();
    const doc = { a: `/api/classroom-media/${STAGE}/media/${HELD}` };
    expect(signLearnerMediaUrls(doc, e, SCOPE, null)).toEqual(signLearnerMediaUrls(doc, e, SCOPE));
    expect(JSON.stringify(signLearnerMediaUrls(doc, e, SCOPE))).not.toContain('vid=');
    // A v3 link with its version changed is no link at all.
    reset('none', GENERATED);
    state.releaseReasons = RELEASED;
    expect((await media(OPEN, link(STAGE, OPEN, SCOPE, VERSION))).status).toBe(200);
    const forged = link(STAGE, HELD, SCOPE, VERSION).replace(`vid=${VERSION}`, 'vid=tpv-other');
    expect((await media(HELD, forged)).status).toBe(401);
  });

  it('A-N4: a held file on a valid v2 or v3 link is refused before release, served after', async () => {
    for (const query of [link(STAGE, HELD, SCOPE), link(STAGE, HELD, SCOPE, VERSION)]) {
      reset('none', GENERATED);
      const refused = await media(HELD, query);
      expect(refused.status).toBe(403);
      expect(refused.headers.get('Cache-Control')).toBe('no-store');
      expect(state.calls.releases).toBe(1);
      state.releaseReasons = RELEASED;
      const ok = await media(HELD, query);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
    }
  });

  it('A-N4: a released file is still refused to a learner Kafuo no longer admits', async () => {
    reset('none', GENERATED);
    state.releaseReasons = RELEASED;
    state.scopeOutcome = { kind: 'denied', reason: 'subscription_inactive' };
    expect((await media(HELD, link(STAGE, HELD, SCOPE, VERSION))).status).toBe(403);
  });

  it('A-N10: an unscoped v1 link or the access cookie never opens a held file', async () => {
    reset('none', GENERATED);
    state.releaseReasons = RELEASED;
    expect((await media(HELD, link(STAGE, HELD, null))).status).toBe(401);
    vi.stubEnv('ACCESS_CODE', 'gate-code');
    state.accessCookie = createAccessToken('gate-code');
    const cookie = await media(HELD);
    expect(cookie.status).toBe(401);
    expect(cookie.headers.get('Cache-Control')).toBe('no-store');
    expect((await media(HELD, link(STAGE, HELD, null))).status).toBe(401);
    // A file no held scene references keeps the cookie and v1 paths (today's).
    expect((await media(OPEN)).status).toBe(200);
    state.accessCookie = undefined;
    expect((await media(OPEN, link(STAGE, OPEN, null))).status).toBe(200);
    // Under the gate the v3 learner link still serves a released held file.
    expect((await media(HELD, link(STAGE, HELD, SCOPE, VERSION))).status).toBe(200);
  });

  it('A-N5: a predecessor-Stage file a held scene references is refused before release', async () => {
    const PRED = 'stage-inv-pred';
    const PRED_FILE = 'tts-s-sol-pred.mp3';
    const predCheck = {
      ...(GENERATED[1] as typeof check),
      actions: check.actions.map((action) =>
        action.id === 's-sol'
          ? { ...action, audioUrl: `/api/classroom-media/${PRED}/media/${PRED_FILE}` }
          : action,
      ),
    };
    reset('none', [explain, predCheck]);
    // The predecessor Stage itself carries no new content (its own classification is empty).
    state.documents[PRED] = documentOf(EXISTING);
    await mkdir(`${CLASSROOMS_ROOT}/${PRED}`, { recursive: true });
    const query = link(PRED, PRED_FILE, SCOPE, VERSION);
    const refused = await mediaOf(PRED, ['media', PRED_FILE], query);
    expect(refused.status).toBe(403);
    state.releaseReasons = RELEASED;
    const ok = await mediaOf(PRED, ['media', PRED_FILE], query);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('A-N6: a cold classifier fault on a g5.v16 Stage refuses the held file and withholds the held scene', async () => {
    reset('none', GENERATED);
    state.releaseReasons = RELEASED;
    expect((await media(OPEN)).status).toBe(200); // classifies and marks the Stage
    clearProtectedMediaCache();
    state.fault = 'stage-load';
    for (const query of [link(STAGE, HELD, SCOPE), link(STAGE, HELD, SCOPE, VERSION)]) {
      const res = await media(HELD, query);
      expect(res.status).toBe(503);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('Retry-After')).toBe('5');
    }
    expect((await media(HELD, link(STAGE, HELD, null))).status).toBe(401);
    const { input, deps } = routeHold(false);
    await expect(applyLearnerAttemptHold({ ...input, body: check }, deps)).rejects.toBeInstanceOf(
      AttemptHoldUnavailable,
    );
  });

  it('A-N11: on a classification fault a v2 or v3 learner link to ANY file of the Stage is protected', async () => {
    reset('context', GENERATED);
    state.releaseReasons = RELEASED;
    for (const query of [link(STAGE, OPEN, SCOPE), link(STAGE, OPEN, SCOPE, VERSION)]) {
      const res = await media(OPEN, query);
      expect(res.status).toBe(503);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    expect((await media(OPEN, link(STAGE, OPEN, null))).status).toBe(401);
    expect((await media(OPEN)).status).toBe(401);
  });

  it('A-N13 / rule 8: pinned versions keep v1, v2 and the cookie exactly as today', async () => {
    reset('none', EXISTING);
    for (const query of ['', link(STAGE, HELD, null), link(STAGE, HELD, SCOPE)]) {
      const res = await media(HELD, query);
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
    }
    vi.stubEnv('ACCESS_CODE', 'gate-code');
    state.accessCookie = createAccessToken('gate-code');
    const cookie = await media(HELD);
    expect(cookie.status).toBe(200);
    expect(cookie.headers.get('Cache-Control')).toBe('private, max-age=86400, immutable');
    state.accessCookie = undefined;
    for (const query of [link(STAGE, HELD, null), link(STAGE, HELD, SCOPE)]) {
      const res = await media(HELD, query);
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, max-age=86400, immutable');
    }
    expect(state.calls.releases).toBe(0);
  });

  it('rule 6: an empty set of a new-content Stage is never cached; invalidation drops a cached set', async () => {
    const paused = { ...explain, actions: [...explain.actions, { id: 'p1', type: 'pause' }] };
    const holdSetReads = () =>
      state.query.mock.calls.filter(([sql]) =>
        /SELECT id, tenant_id FROM teaching_package_versions\s+WHERE current_stage_id = \$1 ORDER BY id LIMIT 1/.test(
          sql,
        ),
      ).length;

    // Each /media request adds two comparison pre-check reads, independently of the hold cache.
    reset('none', [paused]);
    state.query.mockClear();
    expect((await media(OPEN)).status).toBe(200);
    expect(holdSetReads()).toBe(1);
    expect((await media(OPEN)).status).toBe(200);
    expect(state.calls.query).toBe(6);
    expect(holdSetReads()).toBe(2);

    reset('none', GENERATED);
    state.query.mockClear();
    expect((await media(OPEN)).status).toBe(200);
    expect(holdSetReads()).toBe(1);
    expect((await media(OPEN)).status).toBe(200);
    expect(state.calls.query).toBe(5);
    expect(holdSetReads()).toBe(1);
    invalidateProtectedMedia();
    expect((await media(OPEN)).status).toBe(200);
    expect(state.calls.query).toBe(8);
    expect(holdSetReads()).toBe(2);
  });

  it('rule 7: an approval records the classification; the v3 path reads it first', async () => {
    reset('none', GENERATED);
    const recorded = await attemptProtectionForApproval({
      id: VERSION,
      tenantId: TENANT,
      currentStageId: STAGE,
    });
    expect(recorded).toMatchObject({
      v: 1,
      stageId: STAGE,
      heldSceneIds: ['scene-check'],
      protectedMedia: expect.arrayContaining([`${STAGE}/media/${HELD}`]),
    });
    expect(recorded?.protectedMedia).not.toContain(`${STAGE}/media/${OPEN}`);
    const set = await heldMediaOfVersion(VERSION, TENANT, {
      readRecorded: async () => recorded,
      loadVersionStage: async () => {
        throw new Error('stage store down');
      },
    });
    expect([...set.paths]).toEqual(recorded?.protectedMedia);
    expect(set.activitiesByPath.get(`${STAGE}/media/${HELD}`)?.[0]?.sceneId).toBe('scene-check');
    // No new content, or a context fault: nothing recorded (the approval is never blocked).
    reset('none', EXISTING);
    expect(
      await attemptProtectionForApproval({ id: VERSION, tenantId: TENANT, currentStageId: STAGE }),
    ).toBeNull();
    reset('context', GENERATED);
    expect(
      await attemptProtectionForApproval({ id: VERSION, tenantId: TENANT, currentStageId: STAGE }),
    ).toBeNull();
  });

  // A-review blocker B1: only a file an unreleased activity actually WITHHOLDS waits for the
  // release. The question narration and the try cue the held view keeps are delivered to the
  // learner (signed), so they are served before release to an admitted v2/v3 scope; they stay
  // in the superset (a signature is required; `private, no-store`).
  it('A-review B1: the kept narration of a held scene is served before release; the solution is not', async () => {
    for (const kept of ['tts-s-read-abc.mp3', 'tts-s-cue-abc.mp3']) {
      for (const query of [link(STAGE, kept, SCOPE), link(STAGE, kept, SCOPE, VERSION)]) {
        reset('none', GENERATED);
        const ok = await media(kept, query);
        expect(ok.status).toBe(200);
        expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
        expect(state.calls.releases).toBe(0);
      }
      // Still in the superset: never unsigned, never a v1 link or the access cookie.
      expect((await media(kept)).status).toBe(401);
      expect((await media(kept, link(STAGE, kept, null))).status).toBe(401);
      // An admitted scope is still required.
      state.scopeOutcome = { kind: 'denied', reason: 'subscription_inactive' };
      expect((await media(kept, link(STAGE, kept, SCOPE, VERSION))).status).toBe(403);
    }
    reset('none', GENERATED);
    expect((await media(HELD, link(STAGE, HELD, SCOPE, VERSION))).status).toBe(403);
  });

  it('A-review B1: the approval records per activity only the files it withholds', async () => {
    reset('none', GENERATED);
    const recorded = await attemptProtectionForApproval({
      id: VERSION,
      tenantId: TENANT,
      currentStageId: STAGE,
    });
    expect(recorded?.activities).toHaveLength(1);
    expect(recorded?.activities[0]?.files).toEqual([`${STAGE}/media/${HELD}`]);
    // The superset (signature required) still lists the kept narration.
    expect(recorded?.protectedMedia).toEqual(
      expect.arrayContaining([
        `${STAGE}/media/tts-s-read-abc.mp3`,
        `${STAGE}/media/tts-s-cue-abc.mp3`,
        `${STAGE}/media/${HELD}`,
      ]),
    );
  });

  it('A-review B1: a withheld file another (unheld) scene shows openly is not release-gated', async () => {
    const shared = {
      ...explain,
      actions: [
        ...explain.actions,
        { id: 'e2', type: 'speech', text: 'x', audioUrl: audio('s-sol') },
      ],
    };
    reset('none', [shared, GENERATED[1]]);
    const ok = await media(HELD, link(STAGE, HELD, SCOPE, VERSION));
    expect(ok.status).toBe(200);
    expect(state.calls.releases).toBe(0);
  });

  // A-review minor 3 + K1: a release-read FAULT is a retryable 503, never "not released"; a
  // definitive backend refusal (403 teaching_stage_staff_preview_only) is "not released".
  it('A-review minor 3: a release-read fault is 503 Retry-After; a backend refusal is 403', async () => {
    for (const query of [link(STAGE, HELD, SCOPE), link(STAGE, HELD, SCOPE, VERSION)]) {
      reset('release', GENERATED);
      const fault = await media(HELD, query);
      expect(fault.status).toBe(503);
      expect(fault.headers.get('Retry-After')).toBe('5');
      expect(fault.headers.get('Cache-Control')).toBe('no-store');
      reset('release-refused', GENERATED);
      const refused = await media(HELD, query);
      expect(refused.status).toBe(403);
      expect(refused.headers.get('Retry-After')).toBeNull();
    }
  });

  it('rule 4: a stored alias of a held file is canonical in the protected set', async () => {
    const aliasCheck = {
      ...(GENERATED[1] as typeof check),
      actions: check.actions.map((action) =>
        action.id === 's-sol'
          ? { ...action, audioUrl: `/api/classroom-media/${STAGE}/media/./${HELD}` }
          : action,
      ),
    };
    reset('none', [explain, aliasCheck]);
    expect((await media(HELD)).status).toBe(401);
    expect((await media(HELD, link(STAGE, HELD, SCOPE, VERSION))).status).toBe(403);
  });

  it('rule 4: for a v3 link the signing version alone decides (a successor that no longer holds the file)', async () => {
    const SUCCESSOR = 'tpv-inv-succ';
    const SUCCESSOR_STAGE = 'stage-inv-succ';
    const paused = {
      ...explain,
      stageId: SUCCESSOR_STAGE,
      actions: [...explain.actions, { id: 'p1', type: 'pause' }],
    };
    reset('none', GENERATED);
    state.documents[SUCCESSOR_STAGE] = documentOf([paused]);
    vi.mocked(readVersion).mockImplementation(
      async (_pool, id) =>
        ({
          id,
          tenantId: TENANT,
          status: 'approved',
          currentStageId: id === SUCCESSOR ? SUCCESSOR_STAGE : STAGE,
        }) as never,
    );
    try {
      // The successor's delivery showed this predecessor-Stage file unwithheld: served, with
      // no release read under a version this learner never used.
      const ok = await media(HELD, link(STAGE, HELD, SCOPE, SUCCESSOR));
      expect(ok.status).toBe(200);
      expect(state.calls.releases).toBe(0);
      // The Stage's own learners (v2, or v3 of its own version) still need the release.
      expect((await media(HELD, link(STAGE, HELD, SCOPE))).status).toBe(403);
      expect((await media(HELD, link(STAGE, HELD, SCOPE, VERSION))).status).toBe(403);
    } finally {
      vi.mocked(readVersion).mockImplementation(
        async () =>
          ({ id: VERSION, tenantId: TENANT, status: 'approved', currentStageId: STAGE }) as never,
      );
    }
  });
});

/**
 * GTP fix-plan V1.1 A5 (M01 cache): the caches hold context and the Teaching Model, never
 * release state. A release is read on every learner read, every Pi turn and every held media
 * request, so a release (or its absence) is seen at once, within any cache's TTL.
 */
describe('A5: caches hold context and model, never release state', () => {
  const RELEASED = ['show_solution', 'verified_attempt'];
  const v16Version = {
    id: VERSION,
    tenantId: TENANT,
    status: 'approved',
    currentStageId: STAGE,
    teachingModel: { key: 'g5', version: 'g5.v16' },
  };
  const clientState = () => ({
    stage: { id: STAGE, language: 'ar' },
    currentSceneId: 'scene-check',
    scenes: [explain, check] as unknown[],
  });
  beforeEach(() => {
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'svc');
  });

  it('cachedStageReleaseContext: the context is read once, the release on every read', async () => {
    reset('none', GENERATED);
    const { input, deps } = routeHold(true);
    const first = await applyLearnerAttemptHold({ ...input, body: documentOf(GENERATED) }, deps);
    expect(JSON.stringify(first.body)).not.toContain(SOLUTION_TEXT);
    state.releaseReasons = RELEASED;
    const second = await applyLearnerAttemptHold({ ...input, body: documentOf(GENERATED) }, deps);
    expect(JSON.stringify(second.body)).toContain(SOLUTION_TEXT);
    expect(state.calls.context).toBe(1);
    expect(state.calls.releases).toBe(2);
    // A withdrawn release is seen at once too (the context is still cached).
    state.releaseReasons = [];
    const third = await applyLearnerAttemptHold({ ...input, body: documentOf(GENERATED) }, deps);
    expect(JSON.stringify(third.body)).not.toContain(SOLUTION_TEXT);
    expect(state.calls.context).toBe(1);
    expect(state.calls.releases).toBe(3);
  });

  it('resolvePiStageModel: the model never carries the release; each Pi turn reads it', async () => {
    reset('none', GENERATED);
    state.guide = GUIDE;
    state.piGrants = [staffGrant];
    vi.mocked(readVersion).mockResolvedValue(v16Version as never);
    try {
      const turn = async () => {
        const model = await resolvePiStageModel(new Headers(), clientState().stage, async () =>
          helpDeps(),
        );
        expect(model).not.toHaveProperty('released');
        return resolvePiProtection(new Headers(), clientState(), async () => helpDeps(), model);
      };
      const held = await turn();
      expect([...(held.heldScenes?.keys() ?? [])]).toEqual(['scene-check']);
      state.releaseReasons = RELEASED;
      const released = await turn();
      expect([...(released.heldScenes?.keys() ?? [])]).toEqual([]);
      expect(state.calls.releases).toBe(2);
    } finally {
      vi.mocked(readVersion).mockReset();
      vi.mocked(readVersion).mockImplementation(
        async () =>
          ({ id: VERSION, tenantId: TENANT, status: 'approved', currentStageId: STAGE }) as never,
      );
    }
  });

  it('media: a cached protected set never caches the release (A3 rule 6 is the set rule)', async () => {
    await mkdir(`${CLASSROOMS_ROOT}/${STAGE}`, { recursive: true });
    try {
      reset('none', GENERATED);
      const signed = signLearnerMediaUrls(
        `/api/classroom-media/${STAGE}/media/tts-s-sol-abc.mp3`,
        Math.floor(Date.now() / 1000) + 600,
        { tenantId: TENANT, studentRef: 'ref-1', learningItemId: '9', learningItemType: 'lesson' },
        VERSION,
      );
      const query = signed.slice(signed.indexOf('?'));
      expect((await media('tts-s-sol-abc.mp3', query)).status).toBe(403);
      state.releaseReasons = RELEASED;
      const ok = await media('tts-s-sol-abc.mp3', query);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('Cache-Control')).toBe('private, no-store');
      state.releaseReasons = [];
      expect((await media('tts-s-sol-abc.mp3', query)).status).toBe(403);
      expect(state.calls.releases).toBe(3);
    } finally {
      await rm(CLASSROOMS_ROOT, { recursive: true, force: true });
    }
  });
});
