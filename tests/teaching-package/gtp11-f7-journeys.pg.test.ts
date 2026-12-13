/**
 * GTP fix-plan V1.1 F7: the connected signed journeys (plan §10.2), headless layer.
 *
 * Live: the REAL route handlers (persistence learner reads, the four learner-stage routes,
 * the service grader, transitions), the real grant verifier (Phase 0 fixture grants under a
 * disposable secret), the real Kafuo client (signing, error mapping), a REAL PostgreSQL
 * (the private `gtp11_te`) and a REAL HTTP Kafuo stub on 127.0.0.1 (`gtp11-kafuo-stub.ts`,
 * signature-checked, counting). Stubbed: the Kafuo backend's business logic (the stub
 * grades through the TE's own service grader, as the backend does). No model, no TTS.
 *
 * The journeys are shared with the browser layer (`e2e/fixtures/gtp11-journeys.ts`).
 *
 * Gate: `PG_CONTRACT_URL` = the private gtp11_te database (refused otherwise). Run alone:
 * `lifecycle-postgres.pg.test.ts` truncates shared tables.
 */
import { mkdir, rm } from 'node:fs/promises';

import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureDocumentSchema } from '@openmaic/storage/document/pg';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import { ensureMeterFinalizeOutboxSchema } from '@/lib/persistence/meter-finalize-outbox';
import { ensureStageMetaSchema } from '@/lib/persistence/stage-meta';
import { ensureTeachingModelAttemptsSchema } from '@/lib/persistence/teaching-model-attempts';
import { ensureTeachingPackageSchema } from '@/lib/persistence/teaching-package';
import { ensureTutorRuntimeSchema } from '@/lib/persistence/tutor-runtime';
import { clearStageReleaseContextCache } from '@/lib/server/teaching-package/learner-attempt-hold';
import { HELD_ANSWER_REPLY_AR } from '@/lib/server/tutor/held-answer-guard';
import { parseSseFrames } from '@/lib/server/tutor/sse';
import { startKafuoStub, type KafuoStub } from '../../e2e/fixtures/gtp11-kafuo-stub';
import {
  ANSWER_STATING_REPLY,
  journeyAccessCompatibility,
  journeyAdaptiveRecheck,
  journeyAssessmentRecovery,
  journeyGovernedEditing,
  journeyHelpReturnsToActivity,
  journeyHelpTurnOnHeldScene,
  journeyRetakeAndLateSettlement,
  journeyIdentitySwitching,
  journeyPiTurnOnHeldScene,
  journeyProtectedAttemptToRelease,
  journeyProtectedMedia,
  journeyRecognitionEvidence,
  journeyTaskGrading,
  type JourneyContext,
  type ModelStub,
  type Transport,
} from '../../e2e/fixtures/gtp11-journeys';
import {
  assertPrivateDatabase,
  F7_SECRET,
  heldScene,
  seedF7Packages,
  type F7Packages,
} from '../../e2e/fixtures/gtp11-stack';
import {
  grantCookie,
  mintStaffPreviewGrant,
  useDisposableGrantSecret,
} from '../../e2e/fixtures/signed-grants';

/**
 * F3 (GT-12): the ONE model seam both live turns use (`streamLLM`: the Help turn executor and
 * Pi's stream function), replaced by a scripted stub with a call counter. No provider is
 * reachable (no key, `resolveModel` resolves a descriptor only). `faultRetained` injects a
 * database fault into the retained-run read the protection context needs (A2-Q).
 */
/**
 * The TE reads `OPENMAIC_CLASSROOMS_DIR` at import: set before any module loads. A REAL path
 * (macOS `/var` is a symlink; the route compares the file's real path with the folder).
 */
const media = await vi.hoisted(async () => {
  const { realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = `${realpathSync(tmpdir())}/gtp11-f7-classrooms-${process.pid}`;
  process.env.OPENMAIC_CLASSROOMS_DIR = dir;
  return { dir };
});

const llm = vi.hoisted(() => ({
  calls: 0,
  reply: 'stub reply',
  /** Scripted stream parts per call (a Pi turn: director tool call, child reply, director end). */
  script: [] as Array<Array<Record<string, unknown>>>,
  faultRetained: false,
  /** F4 m4: how many reads the injected fault refused (the fault branch was really taken). */
  faultHits: 0,
  usage: { inputTokens: 100, outputTokens: 20, inputTokenDetails: { cacheReadTokens: 0 } },
}));

vi.mock('@/lib/ai/llm', () => {
  const stream = () => {
    llm.calls += 1;
    const text = llm.reply;
    const scripted = llm.script.shift();
    return {
      fullStream: (async function* () {
        if (scripted) {
          for (const part of scripted) yield part;
        } else {
          yield { type: 'text-delta', text, delta: text, id: 't0' };
        }
        yield { type: 'finish', finishReason: 'stop', totalUsage: llm.usage };
      })(),
      totalUsage: Promise.resolve(llm.usage),
      usage: Promise.resolve(llm.usage),
    };
  };
  return {
    streamLLM: vi.fn(stream),
    callLLM: vi.fn(async () => {
      llm.calls += 1;
      return { text: llm.reply, finishReason: 'stop', usage: llm.usage, totalUsage: llm.usage };
    }),
  };
});

vi.mock('@/lib/server/resolve-model', async () => {
  const providers = await import('@/lib/ai/providers');
  return {
    resolveModel: async ({ modelString }: { modelString?: string } = {}) => {
      const { providerId, modelId } = providers.parseModelString(modelString ?? 'openai:gpt-4o');
      return {
        model: { provider: providerId, modelId },
        modelInfo: providers.getModelInfo(providerId, modelId),
        modelString,
        providerId,
        modelId,
        apiKey: 'gtp11-stub-not-a-key',
      };
    },
  };
});

vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/persistence/teaching-package')>();
  return {
    ...actual,
    readRetainedVersionContext: async (
      ...args: Parameters<typeof actual.readRetainedVersionContext>
    ) => {
      if (llm.faultRetained) {
        llm.faultHits += 1;
        throw new Error('gtp11 f7: injected database fault');
      }
      return actual.readRetainedVersionContext(...args);
    },
  };
});

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const contractUrl = process.env.PG_CONTRACT_URL;
const SERVICE_KEY = 'gtp11-f7-service-key';
const WEBHOOK_SECRET = 'gtp11-f7-disposable-webhook-secret';
const TIMEOUT_MS = 60_000;

type Handler = (request: NextRequest, match: RegExpMatchArray) => Promise<Response>;

/** The in-process transport: the real route modules, matched by path. */
const ROUTES: Array<[RegExp, Handler]> = [
  [
    /^\/api\/persistence\//,
    async (request) =>
      (await import('@/app/api/persistence/[...path]/route')).handlePersistenceRequest(request),
  ],
  [
    /^\/api\/teaching-packages\/learner-activity-outcomes$/,
    async (request) =>
      (await import('@/app/api/teaching-packages/learner-activity-outcomes/route')).POST(request),
  ],
  [
    /^\/api\/teaching-packages\/learner-submission-reads$/,
    async (request) =>
      (await import('@/app/api/teaching-packages/learner-submission-reads/route')).POST(request),
  ],
  [
    /^\/api\/teaching-packages\/([^/]+)\/activity-grades$/,
    async (request, match) =>
      (await import('@/app/api/teaching-packages/[id]/activity-grades/route')).POST(request, {
        params: Promise.resolve({ id: match[1]! }),
      }),
  ],
  [
    /^\/api\/tutor\/help\/turns$/,
    async (request) => (await import('@/app/api/tutor/help/turns/route')).POST(request),
  ],
  [
    /^\/api\/tutor\/help\/sessions$/,
    async (request) => (await import('@/app/api/tutor/help/sessions/route')).GET(request),
  ],
  [/^\/api\/chat\/pi$/, async (request) => (await import('@/app/api/chat/pi/route')).POST(request)],
  [
    /^\/api\/classroom-media\/([^/]+)\/(.+)$/,
    async (request, match) =>
      (await import('@/app/api/classroom-media/[classroomId]/[...path]/route')).GET(request, {
        params: Promise.resolve({ classroomId: match[1]!, path: match[2]!.split('/') }),
      }),
  ],
  [
    /^\/api\/teaching-packages\/([^/]+)\/transitions$/,
    async (request, match) =>
      (await import('@/app/api/teaching-packages/[id]/transitions/route')).POST(request, {
        params: Promise.resolve({ id: match[1]! }),
      }),
  ],
];

const inProcess: Transport = {
  async call(method, path, init = {}) {
    const url = new URL(path, 'http://127.0.0.1:3002');
    const route = ROUTES.find(([pattern]) => pattern.test(url.pathname));
    if (!route) throw new Error(`no in-process route for ${path}`);
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (init.cookie) headers.cookie = init.cookie;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const request = new NextRequest(url, {
      method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const response = await route[1](request, url.pathname.match(route[0])!);
    const out: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      out[name] = value;
    });
    return { status: response.status, headers: out, text: await response.text() };
  },
};

describe.skipIf(!contractUrl)(
  'F7 connected signed journeys (headless, real PG + HTTP stub)',
  () => {
    let pool: Pool;
    let stub: KafuoStub;
    let packages: F7Packages;
    let restoreSecret: () => void;
    let classroomsDir = '';
    const ctx = (): JourneyContext => ({
      transport: inProcess,
      stub,
      packages,
      serviceKey: SERVICE_KEY,
    });

    beforeAll(async () => {
      const url = assertPrivateDatabase(contractUrl);
      process.env.DATABASE_URL = url;
      process.env.TEACHING_ENGINE_SERVICE_KEY = SERVICE_KEY;
      process.env.TEACHING_ENGINE_WEBHOOK_SECRET = WEBHOOK_SECRET;
      process.env.ASSET_S3_BUCKET = '';
      classroomsDir = media.dir;
      await mkdir(classroomsDir, { recursive: true });
      restoreSecret = useDisposableGrantSecret().restore;
      stub = await startKafuoStub({ secret: WEBHOOK_SECRET });
      process.env.KAFUO_INTEGRATION_BASE_URL = stub.baseUrl;
      pool = new Pool({ connectionString: url, max: 5 });
      const queryable = pool as unknown as ConnectableQueryable;
      await ensureDocumentSchema(queryable);
      await ensureStageMetaSchema(queryable);
      await ensureTeachingPackageSchema(queryable);
      await ensureTutorRuntimeSchema(queryable);
      await ensureTeachingModelAttemptsSchema(queryable);
      await ensureMeterFinalizeOutboxSchema(queryable);
      process.env.NEXT_PUBLIC_PI_CHAT_ENABLED = 'true';
      process.env.TUTOR_COMPACTION_ENABLED = 'false';
      packages = await seedF7Packages(
        queryable as never,
        `${process.pid}-${Date.now().toString(36)}`,
        {
          classroomsDir,
        },
      );
    }, TIMEOUT_MS);

    afterAll(async () => {
      restoreSecret?.();
      if (classroomsDir) await rm(classroomsDir, { recursive: true, force: true });
      await stub?.close();
      await pool?.end();
    });

    it(
      'protected attempt → task grading → authorized release → timed reveal (A+B+C+E)',
      async () => {
        await journeyProtectedAttemptToRelease(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'version and access compatibility: g5.v16 staff preview only, pinned unchanged (A)',
      async () => {
        await journeyAccessCompatibility(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'direct protected-media access (A)',
      async () => {
        await journeyProtectedMedia(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'learner identity switching (B)',
      async () => {
        await journeyIdentitySwitching(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'assessment recovery: a lost reply read back; an outage retryable (B)',
      async () => {
        await journeyAssessmentRecovery(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'task-specific grading through the stored binding (C)',
      async () => {
        await journeyTaskGrading(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'governed authoring and editing (D2)',
      async () => {
        await journeyGovernedEditing(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'recognition evidence: recorded, and never from correctness alone (D3)',
      async () => {
        await journeyRecognitionEvidence(ctx());
      },
      TIMEOUT_MS,
    );

    const model: ModelStub = {
      calls: () => llm.calls,
      setReply: (text) => {
        llm.reply = text;
      },
      piTurn: (reply) => {
        const agentReply = JSON.stringify([{ type: 'text', content: reply }]);
        llm.reply = 'انتهى الدور.';
        llm.script = [
          [
            {
              type: 'tool-call',
              toolCallId: 'call-1',
              toolName: 'call_agent',
              input: { agentId: 'default-1', instruction: 'أجب عن سؤال الطالب.' },
            },
          ],
          [{ type: 'text-delta', text: agentReply, delta: agentReply, id: 't1' }],
        ];
      },
    };

    it(
      'F3 live Help turn on the held scene: the answer-free guard, same activity after',
      async () => {
        await journeyHelpTurnOnHeldScene(ctx(), model, HELD_ANSWER_REPLY_AR);
      },
      TIMEOUT_MS,
    );

    it(
      'F3 live Pi turn on the held scene: a forged full scene is never trusted',
      async () => {
        const { stageId } = packages.v16.target;
        await journeyPiTurnOnHeldScene(ctx(), model, [heldScene(stageId)], HELD_ANSWER_REPLY_AR);
      },
      TIMEOUT_MS,
    );

    // ── GTP fix-plan V1.1 F4-review M2: the remaining §10.2 journeys (server half) ──────────

    it(
      'D1 adaptive teaching: a recorded wrong answer arms the delivered recheck (capable client only)',
      async () => {
        const adaptive = await seedF7Packages(
          pool as never,
          `d1-${process.pid}-${Date.now().toString(36)}`,
          { adaptive: true },
        );
        await journeyAdaptiveRecheck({ ...ctx(), packages: adaptive });
      },
      TIMEOUT_MS,
    );

    it(
      'Help returns to the same activity: unchanged, still held, only its own answer releases',
      async () => {
        await journeyHelpReturnsToActivity(ctx(), model, HELD_ANSWER_REPLY_AR);
      },
      TIMEOUT_MS,
    );

    it(
      'explicit retake and late settlement: a superseded late result never releases',
      async () => {
        await journeyRetakeAndLateSettlement(ctx());
      },
      TIMEOUT_MS,
    );

    it(
      'F3 A2-Q: a protection-context fault never fails open (Help and Pi)',
      async () => {
        // A fresh package (the release context of the others is cached for 5 minutes).
        const fresh = await seedF7Packages(
          pool as never,
          `fault-${process.pid}-${Date.now().toString(36)}`,
        );
        const faulty: JourneyContext = { ...ctx(), packages: fresh };
        clearStageReleaseContextCache();
        llm.faultRetained = true;
        try {
          const learner = mintStaffPreviewGrant(fresh.v16.target);
          llm.reply = ANSWER_STATING_REPLY;
          const callsBefore = llm.calls;
          const reservesBefore = stub.callsTo('/meters/reserve');
          llm.faultHits = 0;
          const help = await inProcess.call('POST', '/api/tutor/help/turns', {
            cookie: grantCookie(learner),
            headers: { 'x-kafuo-client-capabilities': 'attempt_release_v1' },
            body: {
              versionId: fresh.v16.target.versionId,
              stageId: fresh.v16.target.stageId,
              sceneId: 'scene-held',
              clientMessageId: `fault-${Date.now()}`,
              text: 'ما هو الجواب؟',
            },
          });
          expect(help.text).not.toContain(F7_SECRET);
          expect(help.text).not.toContain('12 سم');
          // EXPECTATION CHANGED (owner ruling, lead 6 Dec: "return answer-free assistance
          // whenever authoritative protection context cannot be resolved"): the Help turn runs
          // in the answer-free mode Pi and the empty-guard path use. Was: 409
          // SCENE_RUNTIME_UNAVAILABLE with no model call (safe, but no assistance).
          expect(help.status, help.text).toBe(200);
          const frames = parseSseFrames(help.text);
          const delivered = frames
            .filter((frame) => frame.event === 'text_delta')
            .map((frame) => String((frame.data as { delta?: string }).delta ?? ''))
            .join('');
          expect(delivered).toBe(HELD_ANSWER_REPLY_AR);
          expect(frames.find((frame) => frame.event === 'done')?.data).toMatchObject({
            safety: { reason: 'held_answer' },
          });
          // EXPECTATION CHANGED (A2-Q, F4-review item 3): the answer-free mode replaces every
          // reply, so the fault turn asks no model and reserves no meter unit (was: one model
          // call and one reserve, then the reply replaced). The normal held path above still
          // asks the model: this tells the fault branch apart from it.
          expect(llm.calls).toBe(callsBefore);
          expect(stub.callsTo('/meters/reserve')).toBe(reservesBefore);
          // F4 m4: the injected fault was really hit (the normal held guard, which asks the
          // model, cannot produce zero calls; the fault branch is the only way here).
          expect(llm.faultHits).toBeGreaterThan(0);
          expect(frames.find((frame) => frame.event === 'done')?.data).toMatchObject({
            servedBy: null,
          });

          model.piTurn!(ANSWER_STATING_REPLY);
          const pi = await inProcess.call('POST', '/api/chat/pi', {
            cookie: grantCookie(learner),
            body: {
              messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'الجواب؟' }] }],
              storeState: {
                stage: { id: fresh.v16.target.stageId, name: 'F7', language: 'ar', whiteboard: [] },
                scenes: [heldScene(fresh.v16.target.stageId)],
                currentSceneId: 'scene-held',
                mode: 'autonomous',
                whiteboardOpen: false,
              },
              config: {
                agentIds: ['default-1'],
                agentConfigs: [
                  {
                    id: 'default-1',
                    name: 'المعلم',
                    role: 'teacher',
                    persona: 'تشرح بوضوح.',
                    priority: 10,
                    avatar: '',
                    color: '#3366ff',
                    allowedActions: [],
                  },
                ],
              },
              apiKey: '',
              model: 'openai:gpt-4o',
            },
          });
          expect(pi.text).not.toContain(F7_SECRET);
          expect(pi.text).not.toContain('12 سم');
          expect(pi.text).toContain(HELD_ANSWER_REPLY_AR);
          expect(faulty.stub.paidCalls).toBe(0);
        } finally {
          llm.faultRetained = false;
          clearStageReleaseContextCache();
        }
      },
      TIMEOUT_MS,
    );
  },
);
