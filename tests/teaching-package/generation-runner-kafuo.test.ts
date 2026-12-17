import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import type { OutlineDiagnostic } from '@openmaic/generation';

import type { AppScene } from '@/lib/types/stage';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  KafuoContentResource,
  TeachingFlowEntry,
  TeachingSkillPolicy,
} from '@/lib/types/teaching-package';
import { TEACHING_SKILLS_CONTRACT_V1 } from '@/lib/server/teaching-package/kafuo-request';
import { buildDeterministicKafuoRequirement } from '@/lib/server/teaching-package/kafuo-requirement';
import { REQUIREMENT_ITEM } from './kafuo-requirement-fixture';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';

const mocks = vi.hoisted(() => ({
  generateClassroom: vi.fn(),
  resolveModel: vi.fn(),
  acquireContentResource: vi.fn(),
  acquireNormalizedContentResource: vi.fn(),
  materializeSourceImages: vi.fn(),
  /** g5.v12 (slot-4 page images): the whole book pages a run stores for the reviewer. */
  materializeSourcePages: vi.fn(),
  logWarn: vi.fn(),
  /**
   * Called by the `generateClassroom` mocks at the exact point the real pipeline
   * starts Stage-2 work — after the Stage-1 outline gate, before `reserve`.
   * `not.toHaveBeenCalled()` is therefore the proof that an ungrounded response
   * cost no Stage and no Scene content.
   */
  sceneGenerationReached: vi.fn(),
  /** The outlines each run handed to `persistence.persist`, in order. */
  persistedOutlines: [] as Array<Array<{ sourceContentUnitIds?: unknown }>>,
}));

vi.mock('@/lib/server/classroom-generation', () => ({
  generateClassroom: mocks.generateClassroom,
}));
vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/server/teaching-package/content-resource', () => ({
  acquireContentResource: mocks.acquireContentResource,
  ContentResourceAcquisitionError: class extends Error {
    code: string;
    retryable: boolean;
    constructor(code: string, retryable: boolean, message: string) {
      super(message);
      this.code = code;
      this.retryable = retryable;
    }
  },
  recordPdfContentSummary: vi.fn((snapshot) => snapshot),
}));
vi.mock('@/lib/server/teaching-package/normalized-content-resource', () => ({
  acquireNormalizedContentResource: mocks.acquireNormalizedContentResource,
  recordNormalizedContentSummary: vi.fn((snapshot) => snapshot),
}));
vi.mock('@/lib/server/teaching-package/source-images', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/source-images')>()),
  materializeSourceImages: mocks.materializeSourceImages,
}));
vi.mock('@/lib/server/teaching-package/source-pages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/source-pages')>()),
  materializeSourcePages: mocks.materializeSourcePages,
}));
vi.mock('@/lib/logger', () => ({
  // `warn` is captured rather than discarded: the grounding refusal's diagnostics are part
  // of the contract now, because the outlines it rejects are gone by the time anyone reads
  // the stored attempt.
  createLogger: () => ({ info: vi.fn(), warn: mocks.logWarn, error: vi.fn(), debug: vi.fn() }),
}));

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 3,
  0, 0, 0, 2, 8, 6, 0, 0, 0,
]);
const DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;

class PGlitePool {
  constructor(readonly db: PGlite) {}

  /**
   * Generic passthrough: PGlite's own `Row` default renders row fields as
   * `{}` without it, hiding real property accesses from the checker.
   */
  query<Row = Record<string, unknown>>(text: string, params?: unknown[]) {
    return this.db.query<Row>(text, params);
  }

  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }
}

const FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_introduction', instructions: 'i' },
  { stage: 'outcome_teaching_cards', instructions: 'c' },
];

function flowScene(order: number, flowIndex: number): AppScene {
  return {
    ...makeSlideScene(`scene-f${order}`, 'stage-x', order, 'S'),
    teachingStage: { key: FLOW[flowIndex]!.stage, flowIndex },
  } as AppScene;
}

function flowOutline(order: number, flowIndex: number) {
  return {
    id: `outline-f${order}`,
    type: 'slide' as const,
    title: 'S',
    description: '',
    keyPoints: [],
    order,
    teachingStage: { key: FLOW[flowIndex]!.stage, flowIndex },
  };
}

/**
 * The two Stage-1 gates exactly where the real `generateClassroom` runs them —
 * after outlines, BEFORE `reserve`: the authority gate (`validateOutlines`,
 * throws), then the admin-correction checkpoint (slide-classification-admin-
 * correction-plan §3.2): app-authority findings (Content-Unit grounding,
 * Teaching Skill selections) pause the attempt instead of failing it. The
 * error class is imported here, at call time, so it is the instance the
 * freshly imported runner checks against.
 */
async function outlineGates(
  options: {
    validateOutlines?: (outlines: never) => unknown;
    correction?: { collectOutlineIssues?: (outlines: never) => unknown };
  },
  outlines: unknown[],
) {
  await options.validateOutlines?.(outlines as never);
  const issues = ((await options.correction?.collectOutlineIssues?.(outlines as never)) ??
    []) as import('@openmaic/generation').OutlineDiagnostic[];
  if (issues.length > 0) {
    const { GenerationCorrectionRequiredError } =
      await import('@/lib/server/teaching-package/outline-correction');
    throw new GenerationCorrectionRequiredError({
      phase: 'outline',
      outlines: outlines as never,
      courseTitle: null,
      languageDirective: '',
      diagnostics: issues,
      repairs: [],
    });
  }
}

/** The successful-run mock: reserve → persist → valid flow scenes. */
function mockValidRun(_stageId = 'stage-run-1') {
  mocks.generateClassroom.mockImplementation(async (_execution, options) => {
    // Pipeline order, faithfully: outlines → Stage-1 gate → reserve → scenes.
    // `sourceContentUnitIds` alone; the happy path deliberately sends NO
    // `sourceBlockIds`, which is the proof that block citation is not required.
    const outlines = FLOW.map((_, index) => ({
      ...flowOutline(index + 1, index),
      ...(_execution.pdfContent?.text?.includes('CONTENT_UNIT')
        ? { sourceContentUnitIds: ['cu-1'] }
        : {}),
    }));
    await outlineGates(options, outlines);
    mocks.sceneGenerationReached();
    const reserved = await options.persistence.reserve((id: string) => ({
      id,
      name: 'Generated',
      ...(_execution.teachingMode ? { teachingMode: _execution.teachingMode } : {}),
      createdAt: 1,
      updatedAt: 1,
    }));
    const scenes = FLOW.map((_, index) => flowScene(index + 1, index));
    scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
    mocks.persistedOutlines.push(outlines as never);
    await options.persistence.persist(
      {
        id: reserved.id,
        stage: reserved.stage,
        scenes: scenes as never,
        outlines: outlines as never,
      },
      options.baseUrl,
    );
    return {
      id: reserved.id,
      url: '',
      stage: reserved.stage,
      scenes: scenes as never,
      outlines: outlines as never,
      scenesCount: scenes.length,
      createdAt: new Date().toISOString(),
    };
  });
}

/**
 * A run whose outline citations the test dictates.
 *
 * `mockGenerate` above copies `['cu-1']` whenever the adapted text mentions CONTENT_UNIT,
 * which is the happy path and cannot express the failures below: ids of the wrong JSON
 * type, ids absent from the manifest, or no citations at all.
 */
function mockGenerateWithCitations(citations: {
  sourceContentUnitIds?: unknown;
  sourceBlockIds?: unknown;
}) {
  mocks.generateClassroom.mockImplementation(async (_execution, options) => {
    // The gate is injected INTO the pipeline, so the mock must honour where it
    // sits: outlines are validated before anything is reserved or generated. A
    // mock that reserved first would keep passing while proving nothing about
    // the boundary this test exists to pin.
    const outlines = FLOW.map((_, index) => ({
      ...flowOutline(index + 1, index),
      ...citations,
    }));
    await outlineGates(options, outlines);
    mocks.sceneGenerationReached();
    const reserved = await options.persistence.reserve((id: string) => ({
      id,
      name: 'Generated',
      createdAt: 1,
      updatedAt: 1,
    }));
    const scenes = FLOW.map((_, index) => flowScene(index + 1, index));
    scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
    mocks.persistedOutlines.push(outlines as never);
    await options.persistence.persist(
      {
        id: reserved.id,
        stage: reserved.stage,
        scenes: scenes as never,
        outlines: outlines as never,
      },
      options.baseUrl,
    );
    return {
      id: reserved.id,
      url: '',
      stage: reserved.stage,
      scenes: scenes as never,
      outlines: outlines as never,
      scenesCount: scenes.length,
      createdAt: new Date().toISOString(),
    };
  });
}

function normalizedSourceWithManifest() {
  return {
    text: '[[CONTENT_UNIT id=2900]] [[BLOCK id=51234]] normalized text',
    images: [DATA_URL],
    normalizedImages: [],
    visionImages: [],
    visionMapping: {},
    measuredBytes: 100,
    measuredSha256: 'b'.repeat(64),
    // Ids are strings in the manifest, exactly as Kafuo exports them (`str(...)`).
    manifest: { contentUnits: [{ id: '2900', blocks: [{ id: '51234' }] }] },
    blockCount: 1,
  };
}

function kafuoContext(): NonNullable<
  Parameters<
    (typeof import('@/lib/server/teaching-package/generation-runner'))['runGenerationAttempt']
  >[2]
> {
  return {
    aggregate: {
      tenantId: 'tenant-k',
      learningItem: { type: 'lesson', id: `li-k-${randomUUID()}` },
    },
    // Tier B by default: Kafuo-shaped, pre-Module-2 (no governance marker).
    // W8 tests override this with the contract string for the governed case.
    teachingSkillsContract: null,
    teachingFlow: FLOW,
    teachingModel: { key: 'g5', version: 'g5.v1' },
    learningObjectives: [{ objectiveRef: 'o1', snapshot: { statement: 's' } }],
    requirement: 'req',
    language: 'ar',
    contentResource: {
      id: 'cs-1',
      url: 'https://r2.example.test/lesson.pdf?sig=abc',
      mimeType: 'application/pdf',
    } satisfies KafuoContentResource,
    generation: {},
    versionId: null,
    // Kafuo R1 P4: the default routing mode is `enforced`, so every Kafuo
    // context carries a routed subject unless a test says otherwise.
    subjectCode: 'MATH',
    subjectOffering: {
      id: '10',
      name: 'Math',
      code: 'MATH',
      nameAr: 'الرياضيات',
      nameEn: 'Math',
      academicLanguage: 'ar',
    },
  };
}

function normalizedKafuoContext() {
  return {
    ...kafuoContext(),
    normalizedContentResource: {
      id: 'ncr-1',
      url: 'https://r2.example.test/n.zip?sig=secret',
      mimeType: 'application/zip' as const,
      schemaVersion: 'kafuo.normalized-content.v1' as const,
      contentSourceId: 'cs-1',
      contentRevisionId: 'rev-1',
      parseRunId: 'run-1',
      structureProfile: { id: 'p-1', versionId: 'pv-1' },
      fileSizeBytes: 100,
      checksumSha256: 'b'.repeat(64),
    },
  };
}

/** The admin-correction checkpoint a paused attempt persisted (plan §3.1). */
async function checkpointOf(
  pool: { query: PGlitePool['query'] },
  attemptId: string,
): Promise<{
  phase: string;
  state: string;
  revision: number;
  diagnostics: Array<{ code: string; field?: string; message: string; allowedValues?: unknown[] }>;
}> {
  const result = await pool.query<{
    phase: string;
    state: string;
    revision: number;
    diagnostics: unknown;
  }>(
    `SELECT phase, state, revision, diagnostics
       FROM teaching_package_generation_checkpoints WHERE attempt_id = $1`,
    [attemptId],
  );
  const row = result.rows[0]!;
  return { ...row, diagnostics: row.diagnostics as never };
}

describe('teaching package generation runner — Kafuo Layer B', () => {
  let pool: PGlitePool;
  let tmp: string;
  const qp = () => pool as never;
  const txPool = () => pool as unknown as ConnectableQueryable;

  async function freshModules() {
    return import('@/lib/server/teaching-package/generation-runner');
  }

  async function startKafuo(context = kafuoContext()) {
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    const runner = await freshModules();
    const started = await startGenerationAttempt(txPool(), {
      tenantId: context.aggregate.tenantId,
      learningItem: context.aggregate.learningItem,
      teachingModel: { key: 'g5', version: 'g5.v1' },
      generation: { requirement: 'req', teachingFlow: FLOW },
      actorRef: 'actor-1',
      requestId: `kafuo-run-${randomUUID()}`,
      requestDigest: 'a'.repeat(64),
      teachingFlow: FLOW,
      contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
    });
    await runner.runGenerationAttempt(started.attempt.id, started.execution, context);
    return started.attempt.id;
  }

  // Repeated WASM allocations can outlive close() and exhaust a CI runner.
  // Only the in-memory engine is shared. Each test gets an empty schema, a
  // fresh pool wrapper and the full application bootstrap on its own URL.
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://tp-kafuo-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kafuo-run-'));
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', tmp);
    mocks.generateClassroom.mockReset();
    mocks.sceneGenerationReached.mockReset();
    mocks.persistedOutlines.length = 0;
    mocks.logWarn.mockReset();
    mocks.resolveModel.mockReset();
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'm' },
      modelInfo: { capabilities: { vision: true } },
      modelString: 'test:model',
      providerId: 'test',
      apiKey: '',
    });
    mocks.materializeSourcePages.mockReset();
    mocks.materializeSourcePages.mockResolvedValue(0);
    mocks.materializeSourceImages.mockReset();
    mocks.materializeSourceImages.mockResolvedValue({
      servingMapping: { 'src-1': `/api/classroom-media/stage-x/media/src_1_ab.png` },
      visionMapping: { 'src-1': DATA_URL },
      manifest: [],
    });
    mocks.acquireContentResource.mockReset();
    mocks.acquireNormalizedContentResource.mockReset();
    mocks.acquireContentResource.mockResolvedValue({
      text: 'pdf text',
      images: [DATA_URL],
      normalizedImages: [
        {
          id: 'src-1',
          data: PNG,
          mimeType: 'image/png',
          sha256: '0'.repeat(64),
          pageNumber: 1,
        },
      ],
      visionImages: [{ id: 'src-1', src: DATA_URL, pageNumber: 1 }],
      visionMapping: { 'src-1': DATA_URL },
      measuredBytes: 128,
      measuredSha256: 'b'.repeat(64),
    });
    mockValidRun();

    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });

  afterEach(async () => {
    await db.exec('ROLLBACK');
    await db.exec('DISCARD ALL');
    // Restore the initial public search path after DISCARD sets it to pg_catalog.
    await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public; SET search_path TO public');
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // Owner, 5 Dec 2026 (GTP run 2, O-3): the board version is `g5.v16` only; d-13 adds
  // BIOLOGY on g5.v16 only.
  it('hands generation boardTeaching for g5.v16 MATH, PHYSICS, CHEMISTRY and BIOLOGY only (§5.2, W4, O-3, d-13)', async () => {
    const boardVersion = { key: 'g5', version: 'g5.v16' };
    const offering = (code: string) => ({ ...kafuoContext().subjectOffering!, code });
    await startKafuo({ ...kafuoContext(), teachingModel: boardVersion });
    // GTP DG4-L2: the checked board also runs the g5.v16 guard profile.
    expect(mocks.generateClassroom.mock.calls[0]![0]).toMatchObject({
      boardTeaching: true,
      boardV16: true,
    });
    for (const code of ['PHYSICS', 'CHEMISTRY', 'BIOLOGY']) {
      mocks.generateClassroom.mockClear();
      await startKafuo({
        ...kafuoContext(),
        teachingModel: boardVersion,
        subjectCode: code,
        subjectOffering: offering(code),
      });
      expect(mocks.generateClassroom.mock.calls[0]![0]).toMatchObject({ boardTeaching: true });
    }
    for (const context of [
      ...['g5.v10', 'g5.v11', 'g5.v12', 'g5.v13', 'g5.v14', 'g5.v15'].map((version) => ({
        ...kafuoContext(),
        teachingModel: { key: 'g5', version },
      })),
      {
        ...kafuoContext(),
        teachingModel: { key: 'g5', version: 'g5.v15' },
        subjectCode: 'BIOLOGY',
        subjectOffering: offering('BIOLOGY'),
      },
      {
        ...kafuoContext(),
        teachingModel: boardVersion,
        subjectCode: 'ARABIC',
        subjectOffering: offering('ARABIC'),
      },
    ]) {
      mocks.generateClassroom.mockClear();
      await startKafuo(context);
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
      expect(mocks.generateClassroom.mock.calls[0]![0]).not.toHaveProperty('boardTeaching');
      expect(mocks.generateClassroom.mock.calls[0]![0]).not.toHaveProperty('boardV16');
    }
  });

  it('hands generation the configured narration route only when the request carried one', async () => {
    const ttsRoute = {
      routeId: 'configured' as const,
      providerId: 'cartesia-tts',
      modelId: 'sonic-3.6',
      voiceId: '92f27ee5-d8b9-4c0a-a0c2-f401f6ab0a72',
      language: 'ar' as const,
      settingKey: 'teaching_tts.route.MATH',
    };
    await startKafuo({ ...kafuoContext(), ttsRoute });
    expect(mocks.generateClassroom.mock.calls[0]![0]).toMatchObject({ ttsRoute });
    mocks.generateClassroom.mockClear();
    await startKafuo();
    expect(mocks.generateClassroom.mock.calls[0]![0]).not.toHaveProperty('ttsRoute');
  });

  it('protects active scene progress beyond 30 minutes from scoped and periodic reclaim', async () => {
    const { reclaimStaleAttempts, readAttemptById } =
      await import('@/lib/persistence/teaching-package');
    const generate = mocks.generateClassroom.getMockImplementation()!;
    const context = kafuoContext();
    const reclaimed: string[] = [];
    mocks.generateClassroom.mockImplementationOnce(async (execution, options) => {
      const cutoff = Date.now() - 30 * 60_000;
      await pool.query(
        `UPDATE teaching_package_generation_attempts
            SET created_at = $1, started_at = $1, last_progress_at = $1
          WHERE status = 'running'`,
        [cutoff - 60_000],
      );
      await options.onProgress({
        step: 'generating_scenes',
        progress: 72,
        message: 'Generated 14/20 scenes',
        scenesGenerated: 14,
        totalScenes: 20,
      });
      for (const scope of [context.aggregate, null]) {
        const rows = await reclaimStaleAttempts(qp(), scope, cutoff);
        reclaimed.push(...rows.map((row) => row.id));
      }
      return generate(execution, options);
    });
    const id = await startKafuo(context);
    expect(reclaimed).toEqual([]);
    expect(await readAttemptById(qp(), id)).toMatchObject({
      status: 'succeeded',
      progress: { step: 'generating_scenes', scenesGenerated: 14, totalScenes: 20 },
    });
  });

  it('acquires once, runs once for a valid flow, and binds version 1 draft', async () => {
    const attemptId = await startKafuo();
    const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');
    const after = (await readAttemptById(qp(), attemptId))!;
    expect(after.status).toBe('succeeded');
    expect(after.versionId).toMatch(/^tpv-/);
    expect(after.generationRuns).toBe(1);
    expect(mocks.acquireContentResource).toHaveBeenCalledTimes(1);
    expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    // The runner hands generation the lesson's authoritative language.
    expect(mocks.generateClassroom.mock.calls[0]![0]).toMatchObject({ language: 'ar' });
    // …and its authoritative subject code, which generation stamps on the Stage.
    expect(mocks.generateClassroom.mock.calls[0]![0]).toMatchObject({ subjectCode: 'MATH' });
    const version = (await readVersion(qp(), after.versionId!, {
      tenantId: 'tenant-k',
    }))!;
    expect(version).toMatchObject({ version: 1, status: 'draft' });
    // The snapshot kept the secret-free resource facts — never the URL.
    const raw = await pool.query(
      `SELECT input_snapshot::text AS s FROM teaching_package_generation_attempts WHERE id = $1`,
      [attemptId],
    );
    expect((raw.rows[0] as { s: string }).s).not.toContain('sig=abc');
    // B1.2: Layer A retained the extracted lesson text for question generation after
    // approval — the text and measured identity only, never the URL.
    const retained = await pool.query(
      `SELECT tenant_id, text, measured_sha256, row_to_json(c)::text AS j
         FROM teaching_package_source_contexts c WHERE attempt_id = $1`,
      [attemptId],
    );
    const row = retained.rows[0] as { tenant_id: string; measured_sha256: string; j: string };
    expect(row).toMatchObject({ tenant_id: 'tenant-k', measured_sha256: 'b'.repeat(64) });
    expect(row.j).not.toContain('sig=abc');
    expect(row.j).not.toContain('http');
  });

  it('records the server spoken-language register policy on the attempt before generation', async () => {
    const attemptId = await startKafuo();
    const { resolveSpeechRegisterPolicy } = await import('@/lib/server/speech/register-policy');
    const policy = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' })!;
    const raw = await pool.query(
      `SELECT input_snapshot->'speechRegister' AS r FROM teaching_package_generation_attempts WHERE id = $1`,
      [attemptId],
    );
    const recorded = (raw.rows[0] as { r: unknown }).r;
    expect(typeof recorded === 'string' ? JSON.parse(recorded) : recorded).toEqual({
      policyVersion: policy.version,
      register: 'saudi-white-spoken',
      directiveDigest: createHash('sha256').update(policy.directive, 'utf8').digest('hex'),
    });
  });

  it('D-18: real admission keeps the pin record, so the 202 and its replay echo it', async () => {
    const context = kafuoContext();
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    const { readAttemptByRequestId } = await import('@/lib/persistence/teaching-package');
    const { routePinEchoOf } = await import('@/lib/server/teaching-package/original-route-pin');
    const requestId = `kafuo-pin-${randomUUID()}`;
    const started = await startGenerationAttempt(txPool(), {
      tenantId: context.aggregate.tenantId,
      learningItem: context.aggregate.learningItem,
      teachingModel: { key: 'g5', version: 'g5.v1' },
      generation: { requirement: 'req', teachingFlow: FLOW },
      actorRef: 'actor-1',
      requestId,
      requestDigest: 'a'.repeat(64),
      teachingFlow: FLOW,
      contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      // Admission does not check the pin itself (the route resolved it already).
      routePin: { mode: 'original', sourceAttemptId: 'tpa-x' },
    });
    const echo = { applied: 'original', sourceAttemptId: 'tpa-x' };
    expect(routePinEchoOf(started.attempt)).toEqual(echo);
    // The replay lookup the route answers with reads the same record back.
    const replayed = await readAttemptByRequestId(txPool(), context.aggregate, requestId);
    expect(routePinEchoOf(replayed)).toEqual(echo);
    // An unpinned attempt echoes nothing.
    expect(
      routePinEchoOf({ inputSnapshot: { ...started.attempt.inputSnapshot, routePin: undefined } }),
    ).toBeNull();
  });

  describe('teachingMode (Whiteboard Teaching Mode plan v1.2 S1, WB-C01)', () => {
    /** A Kafuo wire for one learning item, parsed and built exactly as the generate route does. */
    async function modeRequest(
      itemId: string,
      requestId: string,
      teachingMode?: unknown,
      version = 'g5.v1',
    ) {
      const { buildKafuoStartRequest, parseKafuoGenerationRequest } =
        await import('@/lib/server/teaching-package/kafuo-request');
      const { request, aggregate } = parseKafuoGenerationRequest({
        requestId,
        tenantContext: { tenantId: 'tenant-k' },
        actorRef: 'actor-1',
        learningItem: {
          type: 'lesson',
          id: itemId,
          title: 'Lesson',
          unit: { id: 'u-1', title: 'Unit' },
          curriculum: { id: 'c-1', name: 'Curriculum' },
          curriculumVersion: { id: 'cv-1', versionLabel: '2026-A' },
          subjectOffering: kafuoContext().subjectOffering,
          language: 'ar',
        },
        learningObjectives: [{ objectiveRef: 'o1', snapshot: { statement: 's' } }],
        teachingModel: { key: 'g5', version, flow: FLOW },
        contentResource: {
          id: 'cs-1',
          url: 'https://r2.example.test/lesson.pdf?sig=abc',
          mimeType: 'application/pdf',
        },
        generation: {},
        ...(teachingMode === undefined ? {} : { teachingMode }),
      });
      return buildKafuoStartRequest(request, aggregate);
    }

    async function admit(
      itemId: string,
      requestId: string,
      teachingMode?: unknown,
      version?: string,
    ) {
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const { start, kafuo } = await modeRequest(itemId, requestId, teachingMode, version);
      return { ...(await startGenerationAttempt(txPool(), start)), kafuo };
    }

    async function versionModeOf(versionId: string): Promise<unknown> {
      const raw = await pool.query<{ teaching_mode: unknown }>(
        `SELECT teaching_mode FROM teaching_package_versions WHERE id = $1`,
        [versionId],
      );
      return raw.rows[0]!.teaching_mode;
    }

    it('admission keeps the requested and the used mode on the snapshot; the 202 and its replay echo the requested one', async () => {
      const { readAttemptByRequestId } = await import('@/lib/persistence/teaching-package');
      const { teachingModeEchoOf } = await import('@/lib/server/teaching-package/kafuo-request');
      for (const [mode, used] of [
        ['slide', 'slide'],
        ['whiteboard', 'whiteboard'],
        ['automatic', undefined],
      ] as const) {
        const itemId = `li-mode-${randomUUID()}`;
        const requestId = `kafuo-mode-${randomUUID()}`;
        const started = await admit(itemId, requestId, mode);
        expect(started.created).toBe(true);
        const snapshot = started.attempt.inputSnapshot as unknown as Record<string, unknown>;
        expect(snapshot.teachingMode).toBe(mode);
        expect(snapshot.resolvedTeachingMode).toBe(used);
        // `automatic` is echoed as requested, never as a resolved mode.
        expect(teachingModeEchoOf(started.attempt)).toBe(mode);
        const replayed = await readAttemptByRequestId(
          txPool(),
          { tenantId: 'tenant-k', learningItem: { type: 'lesson', id: itemId } },
          requestId,
        );
        expect(teachingModeEchoOf(replayed)).toBe(mode);
      }
      // No mode: neither key is written, so the snapshot is today's and nothing is echoed.
      const plain = await admit(`li-mode-${randomUUID()}`, `kafuo-mode-${randomUUID()}`);
      expect(plain.attempt.inputSnapshot).not.toHaveProperty('teachingMode');
      expect(plain.attempt.inputSnapshot).not.toHaveProperty('resolvedTeachingMode');
      expect(teachingModeEchoOf(plain.attempt)).toBeNull();
    });

    function loseNextCommitResponse() {
      const connect = pool.connect.bind(pool);
      let armed = true;
      vi.spyOn(pool, 'connect').mockImplementation(async () => {
        const client = await connect();
        return {
          ...client,
          query: async (sql: string, params?: unknown[]) => {
            const result = await client.query(sql, params);
            if (sql === 'COMMIT' && armed) {
              armed = false;
              throw new Error('commit acknowledgement lost');
            }
            return result;
          },
        };
      });
    }

    it('recovers a queued admission after a lost COMMIT without rerunning a claimed job', async () => {
      const item = randomUUID(),
        request = randomUUID();
      loseNextCommitResponse();
      await expect(admit(item, request, 'whiteboard', 'g5.v16')).resolves.toMatchObject({
        created: true,
      });
      const retry = await admit(item, request, 'whiteboard', 'g5.v16');
      expect(retry).toMatchObject({ created: false, recoverQueued: true });
      const { claimQueuedAttemptForRun } = await import('@/lib/persistence/teaching-package');
      expect(await claimQueuedAttemptForRun(qp(), retry.attempt.id, Date.now())).toBeTruthy();
      expect(await claimQueuedAttemptForRun(qp(), retry.attempt.id, Date.now())).toBeNull();
      expect((await admit(item, request, 'whiteboard', 'g5.v16')).recoverQueued).toBeUndefined();
    });

    it('the same requestId with another mode is IDEMPOTENCY_CONFLICT; the same mode replays', async () => {
      const itemId = `li-mode-${randomUUID()}`;
      const requestId = `kafuo-mode-${randomUUID()}`;
      const first = await admit(itemId, requestId, 'whiteboard');
      for (const other of ['slide', 'automatic', undefined]) {
        await expect(admit(itemId, requestId, other)).rejects.toMatchObject({
          code: 'IDEMPOTENCY_CONFLICT',
        });
      }
      const again = await admit(itemId, requestId, 'whiteboard');
      expect(again.created).toBe(false);
      expect(again.attempt.id).toBe(first.attempt.id);
      // And the other way round: an attempt admitted without a mode refuses a mode.
      const plainItem = `li-mode-${randomUUID()}`;
      const plainId = `kafuo-mode-${randomUUID()}`;
      await admit(plainItem, plainId);
      await expect(admit(plainItem, plainId, 'slide')).rejects.toMatchObject({
        code: 'IDEMPOTENCY_CONFLICT',
      });
    });

    it('the binding marks the version row with the used mode; automatic and no mode leave it NULL', async () => {
      const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');
      const runner = await freshModules();
      for (const [mode, marked] of [
        ['slide', 'slide'],
        ['whiteboard', 'whiteboard'],
        ['automatic', null],
        [undefined, null],
      ] as const) {
        const started = await admit(
          `li-mode-${randomUUID()}`,
          `kafuo-mode-${randomUUID()}`,
          mode,
          mode === 'whiteboard' ? 'g5.v16' : undefined,
        );
        await runner.runGenerationAttempt(started.attempt.id, started.execution, started.kafuo);
        const bound = (await readAttemptById(qp(), started.attempt.id))!;
        expect(bound.status).toBe('succeeded');
        expect(await versionModeOf(bound.versionId!)).toBe(marked);
        const version = (await readVersion(qp(), bound.versionId!, { tenantId: 'tenant-k' }))!;
        if (marked === null) expect(version).not.toHaveProperty('teachingMode');
        else expect(version.teachingMode).toBe(marked);
      }
    });

    it('hands generation the used mode to stamp on the Stage; automatic and no mode hand it no key', async () => {
      const runner = await freshModules();
      for (const [mode, used] of [
        ['slide', 'slide'],
        ['whiteboard', 'whiteboard'],
        ['automatic', undefined],
        [undefined, undefined],
      ] as const) {
        const started = await admit(
          `li-mode-${randomUUID()}`,
          `kafuo-mode-${randomUUID()}`,
          mode,
          mode === 'whiteboard' ? 'g5.v16' : undefined,
        );
        mocks.generateClassroom.mockClear();
        await runner.runGenerationAttempt(started.attempt.id, started.execution, started.kafuo);
        const input = mocks.generateClassroom.mock.calls[0]![0] as Record<string, unknown>;
        expect('teachingMode' in input).toBe(used !== undefined);
        expect(input.teachingMode).toBe(used);
      }
    });

    function boardOutlines() {
      return FLOW.map((_, i) => ({
        ...flowOutline(i + 1, i),
        id: 'episode-wb-' + (i + 1),
        type: 'whiteboard-episode',
        description: 'Equation',
        keyPoints: ['equation'],
        teachingRole: 'explanation',
        narrationBeats: ['Explain'],
        boardNeeds: ['Draw'],
        cameraNeeds: [],
        predecessorEpisodeIds: [],
      }));
    }

    it.each(['ledger', 'legacy chain', 'changed screening'])(
      'pauses a spent failed board (%s) before dispatch and resumes once on confirmation',
      async (kind) => {
        const runner = await freshModules();
        const layout =
          await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
        vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
        const { startGenerationAttempt, failGenerationAttempt } =
          await import('@/lib/server/teaching-package/generation');
        const { getGenerationCorrection, resumeGenerationAttempt } =
          await import('@/lib/server/teaching-package/generation-correction');
        const { reserveBoardWork } =
          await import('@/lib/server/teaching-package/whiteboard-episode/job-budget');
        const { readAttemptById } = await import('@/lib/persistence/teaching-package');
        const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
        const compliance = await import('@/lib/server/teaching-package/source-visual-compliance');
        const screen = vi
          .spyOn(compliance, 'screenSourceImages')
          .mockImplementation(async (images) => ({ approved: images, withheld: [] }));
        const item = randomUUID();
        const first = await admit(item, randomUUID(), 'whiteboard', 'g5.v16');
        let parent = first.attempt.id;
        mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
          await options.recovery.save(
            'plan',
            JSON.stringify({
              outlines: boardOutlines().map((o, i) =>
                i ? o : { ...o, sourceFigureIds: ['src-1'] },
              ),
              courseTitle: 'Fixture',
              languageDirective: '',
            }),
          );
          throw new TeachingPackageError('INVALID_REQUEST', 'interrupted after planning');
        });
        await runner.runGenerationAttempt(parent, first.execution, first.kafuo);
        expect((await readAttemptById(qp(), parent))?.status).toBe('failed');
        const now = vi.spyOn(Date, 'now').mockReturnValue(first.attempt.createdAt + 46 * 60_000);
        try {
          const reopen = async () => {
            const { start } = await modeRequest(item, randomUUID(), 'whiteboard', 'g5.v16');
            return startGenerationAttempt(txPool(), { ...start, resumeFailedAttemptId: parent });
          };
          if (kind === 'legacy chain') {
            await pool.query(
              "DELETE FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part='generation-budget:v1'",
              [parent],
            );
            parent = (await reopen()).attempt.id;
            await pool.query(
              "UPDATE teaching_package_generation_attempts SET status='running' WHERE id=$1",
              [parent],
            );
            await failGenerationAttempt(txPool(), parent, 'interrupted during acquisition');
          }
          expect(screen).toHaveBeenCalledTimes(1);
          screen.mockClear();
          const next = await reopen();
          const { id, tenantId, learningItem, requestDigest } = next.attempt;
          mocks.generateClassroom.mockClear();
          await runner.runGenerationAttempt(id, next.execution, first.kafuo);
          const view = await getGenerationCorrection(qp(), id, { tenantId });
          expect(view).toMatchObject({
            attemptStatus: 'awaiting_admin_correction',
            phase: 'outline',
            canResume: true,
            planReview: { status: 'reviewed' },
          });
          expect(view.blockingIssues).toHaveLength(1);
          expect(view.blockingIssues[0]?.message).toContain('٤٥ دقيقة');
          expect(screen).not.toHaveBeenCalled();
          expect(mocks.generateClassroom).not.toHaveBeenCalled();
          const command = {
            tenantId,
            learningItem,
            actorRef: 'teacher',
            requestDigest: requestDigest!,
            expectedRevision: view.revision,
          };
          expect((await resumeGenerationAttempt(txPool(), id, command)).resumed).toBe(true);
          expect((await resumeGenerationAttempt(txPool(), id, command)).resumed).toBe(false);
          if (kind === 'changed screening') {
            screen.mockResolvedValueOnce({ approved: [], withheld: [] });
            await runner.runGenerationAttempt(id, next.execution, first.kafuo, {
              resume: true,
              expectedRevision: view.revision,
            });
            expect((await readAttemptById(qp(), id))?.status).toBe('failed');
            expect(mocks.generateClassroom).not.toHaveBeenCalled();
            return;
          }
          let dispatched = 0;
          mockPartialWhiteboard(async () => {
            const ticket = await reserveBoardWork({ kind: 'model', timeoutMs: 120000 });
            await ticket!.confirm();
            dispatched++;
          });
          await runner.runGenerationAttempt(id, next.execution, first.kafuo, {
            resume: true,
            expectedRevision: view.revision,
          });
          expect(screen).toHaveBeenCalledTimes(1);
          expect(dispatched).toBe(1);
          expect((await getGenerationCorrection(qp(), id, { tenantId })).phase).toBe('scenes');
        } finally {
          screen.mockRestore();
          now.mockRestore();
        }
      },
    );

    it.each([5, 46])(
      'traces a legacy failed all-timeout board package reopened after %i minutes',
      async (minutes) => {
        const runner = await freshModules();
        const layout =
          await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
        vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
        const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
        const { getGenerationCorrection, resumeGenerationAttempt } =
          await import('@/lib/server/teaching-package/generation-correction');
        const { readAttemptById } = await import('@/lib/persistence/teaching-package');
        const { TeachingModelUnavailableError } =
          await import('@/lib/server/teaching-model/execute');
        const { writerAllowance, beginWriterDispatch, reserveWriterRetry } =
          await import('@/lib/server/teaching-model/whiteboard-dispatch');
        const { recoverySummary } =
          await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
        const item = randomUUID();
        const first = await admit(item, randomUUID(), 'whiteboard', 'g5.v16');
        const original = first.attempt.id;
        const plan = { outlines: boardOutlines(), courseTitle: 'Fixture', languageDirective: '' };
        const requests = vi.fn();
        // Previously failed plans predate the timeout checkpoint. Reproduce their
        // spent dispatch allowance to verify resume across the old window.
        const exhaust = async (
          _input: unknown,
          options: {
            recovery: import('@/lib/server/teaching-package/whiteboard-episode/recovery').WhiteboardRecovery;
          },
        ) => {
          await options.recovery.save('plan', JSON.stringify(plan));
          const failed = await Promise.allSettled(
            plan.outlines.map(async (o, index) => {
              const send = writerAllowance([o.id], options.recovery.reserveWriter!(index));
              return send(0, 'episode', 'system', 'user', async () => {
                await beginWriterDispatch();
                do {
                  requests(o.id);
                } while (await reserveWriterRetry());
                throw new TeachingModelUnavailableError('timeout fixture', {
                  attemptIds: ['1', '2', '3', '4'],
                  retryable: true,
                  outcomes: Array.from({ length: 4 }, () => ({
                    role: 'primary' as const,
                    outcome: 'timeout' as const,
                  })),
                });
              });
            }),
          );
          const cause = failed.find((r) => r.status === 'rejected');
          if (cause?.status === 'rejected') throw cause.reason;
          throw new Error('Expected the provider to time out');
        };
        mocks.generateClassroom.mockImplementationOnce(exhaust);
        await runner.runGenerationAttempt(original, first.execution, first.kafuo);
        const { tenantId, learningItem, requestDigest } = first.attempt;
        expect(requests).toHaveBeenCalledTimes(4 * plan.outlines.length);
        expect(await readAttemptById(qp(), original)).toMatchObject({
          status: 'failed',
          errorCode: 'TEACHING_MODEL_UNAVAILABLE',
        });
        expect(await recoverySummary(qp(), original)).toMatchObject({ scenes: 0, audio: 0 });
        await expect(getGenerationCorrection(qp(), original, { tenantId })).rejects.toMatchObject({
          code: 'CORRECTION_NOT_AWAITING',
        });
        const now = vi
          .spyOn(Date, 'now')
          .mockReturnValue(first.attempt.createdAt + minutes * 60000);
        try {
          const { start, kafuo } = await modeRequest(item, randomUUID(), 'whiteboard', 'g5.v16');
          const next = await startGenerationAttempt(txPool(), {
            ...start,
            resumeFailedAttemptId: original,
          });
          const id = next.attempt.id;
          requests.mockClear();
          mocks.generateClassroom.mockClear();
          if (minutes === 5) mocks.generateClassroom.mockImplementationOnce(exhaust);
          await runner.runGenerationAttempt(id, next.execution, kafuo);
          expect(requests).not.toHaveBeenCalled();
          if (minutes === 5) {
            expect(await readAttemptById(qp(), id)).toMatchObject({
              status: 'failed',
              errorCode: 'WB_WRITER_EXHAUSTED',
            });
            expect(await recoverySummary(qp(), id)).toMatchObject({ scenes: 0, audio: 0 });
            await expect(getGenerationCorrection(qp(), id, { tenantId })).rejects.toMatchObject({
              code: 'CORRECTION_NOT_AWAITING',
            });
            return;
          }
          expect(mocks.generateClassroom).not.toHaveBeenCalled();
          const view = await getGenerationCorrection(qp(), id, { tenantId });
          expect(view.canResume).toBe(true);
          expect(view.blockingIssues[0]?.message).toContain('٤٥ دقيقة');
          expect(
            (
              await resumeGenerationAttempt(txPool(), id, {
                tenantId,
                learningItem,
                requestDigest: requestDigest!,
                actorRef: 'teacher',
                expectedRevision: view.revision,
              })
            ).resumed,
          ).toBe(true);
          mocks.generateClassroom.mockImplementationOnce(exhaust);
          await runner.runGenerationAttempt(id, next.execution, kafuo, {
            resume: true,
            expectedRevision: view.revision,
          });
          expect(requests).toHaveBeenCalledTimes(4 * plan.outlines.length);
        } finally {
          now.mockRestore();
        }
      },
    );

    it('pauses the first zero-scene timeout and renews only on manual confirmation', async () => {
      const runner = await freshModules();
      const layout =
        await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
      vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
      const { getGenerationCorrection, resumeGenerationAttempt } =
        await import('@/lib/server/teaching-package/generation-correction');
      const { writerAllowance, beginWriterDispatch, reserveWriterRetry } =
        await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const started = await admit(randomUUID(), randomUUID(), 'whiteboard', 'g5.v16');
      const { id, tenantId, learningItem, requestDigest } = started.attempt;
      const outlines = boardOutlines();
      const missing = outlines.map((o) => o.id);
      const requests: string[] = [];
      const timeOutBoards = async (
        recovery: import('@/lib/server/teaching-package/whiteboard-episode/recovery').WhiteboardRecovery,
      ) => {
        for (const [index, outline] of outlines.entries()) {
          const send = writerAllowance([outline.id], recovery.reserveWriter!(index));
          await send(0, 'episode', 'system', 'user', async () => {
            await beginWriterDispatch();
            do {
              requests.push(outline.id);
            } while (await reserveWriterRetry());
            return '';
          });
        }
        return missing.map((outlineId) => ({
          outlineId,
          completedSections: [],
          reason: 'المشهد يحتاج إصلاحًا (WB_WRITER_TIMEOUT)',
        }));
      };
      mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'Fixture',
          teachingMode: 'whiteboard',
          createdAt: 1,
          updatedAt: 1,
        }));
        const pendingWhiteboard = await timeOutBoards(options.recovery);
        await options.persistence.persist({ ...reserved, scenes: [], outlines }, '');
        return { ...reserved, scenes: [], outlines, pendingWhiteboard };
      });
      await runner.runGenerationAttempt(id, started.execution, started.kafuo);
      const view = await getGenerationCorrection(qp(), id, { tenantId });
      expect(view).toMatchObject({
        attemptStatus: 'awaiting_admin_correction',
        phase: 'scenes',
        canResume: true,
      });
      expect(view.partialWhiteboard?.map((row) => row.outlineId)).toEqual(missing);
      expect(view.blockingIssues[0]?.message).toContain('انتهت المهلة');
      expect(view.partialWhiteboard?.[0]?.notes[0]).toContain('المشاهد الناقصة فقط');
      expect(view.partialWhiteboard?.[0]?.notes[0]).not.toContain('WB_WRITER');
      const command = {
        tenantId,
        learningItem,
        requestDigest: requestDigest!,
        actorRef: 'teacher',
        expectedRevision: view.revision,
      };
      expect((await resumeGenerationAttempt(txPool(), id, command)).resumed).toBe(true);
      expect((await resumeGenerationAttempt(txPool(), id, command)).resumed).toBe(false);
      expect(requests).toEqual(missing.flatMap((o) => Array(4).fill(o)));
      requests.length = 0;
      mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
        const { resumeScenes } = options.correction;
        expect(resumeScenes.regenerateOutlineIds).toEqual(missing);
        expect(resumeScenes.scenes).toEqual([]);
        return {
          id: resumeScenes.stageId,
          stage: resumeScenes.stage,
          scenes: [],
          outlines,
          pendingWhiteboard: await timeOutBoards(options.recovery),
        };
      });
      await runner.runGenerationAttempt(id, started.execution, started.kafuo, {
        resume: true,
        expectedRevision: view.revision,
      });
      expect(requests).toEqual(missing.flatMap((o) => Array(4).fill(o)));
      const again = await getGenerationCorrection(qp(), id, { tenantId });
      expect(again.revision).toBeGreaterThan(view.revision);
      expect(again.canResume).toBe(true);
    });

    function mockPartialWhiteboard(
      onSaved?: (stageId: string) => Promise<void>,
      reason = 'Pending',
    ) {
      mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'Fixture',
          teachingMode: 'whiteboard',
          createdAt: 1,
          updatedAt: 1,
        }));
        const outlines = boardOutlines();
        const saved = whiteboardEpisodeScene('kept', reserved.id, 1);
        saved.outlineId = outlines[0]!.id;
        await options.persistence.persist({ ...reserved, scenes: [saved], outlines }, '');
        await onSaved?.(reserved.id);
        await options.recovery.save('audio:fixture', 'saved clip');
        await options.recovery.save('scene:0', 'original board');
        await options.recovery.save('section:0:0', 'original section');
        await options.recovery.save('section:1:0', 'unaffected section');
        return {
          ...reserved,
          scenes: [saved],
          outlines,
          pendingWhiteboard: [{ outlineId: outlines[1]!.id, completedSections: [1], reason }],
        };
      });
    }

    it.each(['REFUSAL', 'REQUEST_REJECTED', 'TOO_LARGE', 'IMAGE', 'COST', 'UNAVAILABLE'])(
      'enforces the pending board action on GET, save and resume for %s',
      async (code) => {
        const runner = await freshModules();
        const layout =
          await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
        vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
        const { getGenerationCorrection, editGenerationCorrection, resumeGenerationAttempt } =
          await import('@/lib/server/teaching-package/generation-correction');
        const started = await admit(randomUUID(), randomUUID(), 'whiteboard', 'g5.v16');
        const { id, tenantId, learningItem, requestDigest } = started.attempt;
        const reason = 'المشهد يحتاج إصلاحًا (WB_WRITER_' + code + ')';
        mockPartialWhiteboard(undefined, reason);
        await runner.runGenerationAttempt(id, started.execution, started.kafuo);
        const view = await getGenerationCorrection(qp(), id, { tenantId });
        const restricted = code === 'UNAVAILABLE' || code === 'COST';
        const request = {
          tenantId,
          learningItem,
          actorRef: 'teacher',
          requestDigest: requestDigest!,
          expectedRevision: view.revision,
        };
        expect(view.canResume).toBe(restricted);
        expect(view.partialWhiteboard?.[1]?.notes[0]).toContain(
          restricted ? 'المشرف العام' : 'احفظها',
        );
        await expect(resumeGenerationAttempt(txPool(), id, request)).rejects.toMatchObject({
          code: 'CORRECTION_INCOMPLETE',
        });
        const outlineId = 'episode-wb-2';
        const edited = await editGenerationCorrection(txPool(), id, {
          tenantId,
          actorRef: 'teacher',
          expectedRevision: view.revision,
          operations: [
            { op: 'set', outlineId, field: 'recoveryInstruction', value: 'Clarify the relation' },
          ],
        });
        request.expectedRevision = edited.revision;
        if (restricted) {
          expect(edited.resumeRequiresSuperadmin).toBe(true);
          await expect(resumeGenerationAttempt(txPool(), id, request)).rejects.toMatchObject({
            code: 'CORRECTION_INCOMPLETE',
          });
          expect(
            (
              await resumeGenerationAttempt(txPool(), id, {
                ...request,
                actorRef: 'superadmin',
                isSuperadmin: true,
              })
            ).resumed,
          ).toBe(true);
          return;
        }
        expect(view.resumeNeedsInstruction).toBe(true);
        expect(edited.canResume).toBe(true);
        expect(edited.resumeNeedsInstruction).toBeUndefined();
        expect((await resumeGenerationAttempt(txPool(), id, request)).resumed).toBe(true);
        mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
          const { resumeScenes, resumeOutlines } = options.correction;
          expect(resumeOutlines.outlines[1].recoveryInstruction).toBe('Clarify the relation');
          expect(resumeScenes.regenerateOutlineIds).toEqual([outlineId]);
          return {
            id: resumeScenes.stageId,
            stage: resumeScenes.stage,
            scenes: resumeScenes.scenes,
            outlines: resumeOutlines.outlines,
            pendingWhiteboard: [{ outlineId, completedSections: [1], reason }],
          };
        });
        await runner.runGenerationAttempt(id, started.execution, started.kafuo, {
          resume: true,
          expectedRevision: edited.revision,
        });
        const after = await getGenerationCorrection(qp(), id, { tenantId });
        expect(after.partialWhiteboard?.[1]?.notes[0]).toContain('المشرف العام');
        expect(after.blockingIssues[0]?.message).toContain('المشرف العام');
        expect(JSON.stringify(after)).not.toContain('WB_INSTRUCTION_RETRIED');
        expect(after.resumeNeedsInstruction).toBe(true);
        await expect(
          resumeGenerationAttempt(txPool(), id, { ...request, expectedRevision: after.revision }),
        ).rejects.toMatchObject({ code: 'CORRECTION_INCOMPLETE' });
        const revised = await editGenerationCorrection(txPool(), id, {
          tenantId,
          actorRef: 'superadmin',
          expectedRevision: after.revision,
          operations: [
            {
              op: 'set',
              outlineId,
              field: 'recoveryInstruction',
              value: 'Use the approved diagram',
            },
          ],
        });
        expect(revised.canResume).toBe(true);
      },
    );

    it('keeps a private teacher revision when a repaired board pauses again', async () => {
      const runner = await freshModules();
      const layout =
        await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
      vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
      const { readCheckpoint } = await import('@/lib/persistence/generation-checkpoint');
      const { editGenerationCorrection, resumeGenerationAttempt, getGenerationCorrection } =
        await import('@/lib/server/teaching-package/generation-correction');
      const started = await admit(randomUUID(), randomUUID(), 'whiteboard', 'g5.v16');
      const { id, tenantId, learningItem, requestDigest } = started.attempt;
      mockPartialWhiteboard();
      await runner.runGenerationAttempt(id, started.execution, started.kafuo);
      const outlineId = 'episode-wb-2';
      for (const [index, value] of ['Explain why', 'Show both sides'].entries()) {
        const view = await getGenerationCorrection(qp(), id, { tenantId });
        const edited = await editGenerationCorrection(txPool(), id, {
          tenantId,
          actorRef: 'teacher',
          expectedRevision: view.revision,
          operations: [{ op: 'set', outlineId, field: 'recoveryInstruction', value }],
        });
        await resumeGenerationAttempt(txPool(), id, {
          tenantId,
          learningItem,
          actorRef: 'teacher',
          requestDigest: requestDigest!,
          expectedRevision: edited.revision,
        });
        mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
          const { resumeOutlines, resumeScenes } = options.correction;
          expect(resumeOutlines.outlines[1].recoveryInstruction).toBe(value);
          if (index)
            expect(resumeScenes.sectionRevisions).toEqual([
              { outlineId, section: 2, instruction: 'Explain why' },
            ]);
          const outlines = structuredClone(resumeOutlines.outlines);
          delete outlines[1].recoveryInstruction;
          return {
            id: resumeScenes.stageId,
            stage: resumeScenes.stage,
            scenes: resumeScenes.scenes,
            outlines,
            pendingWhiteboard: [{ outlineId, completedSections: [1, 2], reason: 'Pending' }],
          };
        });
        await runner.runGenerationAttempt(id, started.execution, started.kafuo, {
          resume: true,
          expectedRevision: edited.revision,
        });
        const after = await getGenerationCorrection(qp(), id, { tenantId });
        expect(after.outlines[1]?.recoveryInstruction).toBe(value);
        expect(after.outlines[0]?.recoveryInstruction).toBeUndefined();
        expect((await readCheckpoint(qp(), id, { tenantId }))?.sourceRefs.sectionRevisions).toEqual(
          [{ outlineId, section: 2, instruction: 'Explain why' }],
        );
        expect(JSON.stringify(after.partialWhiteboard)).not.toContain('Explain why');
      }
    });

    it.each([
      { fault: 'before commit', rollbacks: 1, loseReply: false },
      { fault: 'after commit', rollbacks: 0, loseReply: true },
      { fault: 'retry reply lost', rollbacks: 1, loseReply: true },
      { fault: 'final reply lost', rollbacks: 3, loseReply: true },
      { fault: 'overtaken', rollbacks: 0, loseReply: true },
      { fault: 'persistent outage', rollbacks: 4, loseReply: false },
    ])(
      'protects the first partial whiteboard checkpoint ($fault)',
      async ({ fault, rollbacks, loseReply }) => {
        const runner = await freshModules();
        const layout =
          await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
        vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
        const { readCheckpoint } = await import('@/lib/persistence/generation-checkpoint');
        const { readAttemptById, claimQueuedAttemptForRun } =
          await import('@/lib/persistence/teaching-package');
        const { resumeGenerationAttempt } =
          await import('@/lib/server/teaching-package/generation-correction');
        const started = await admit(randomUUID(), randomUUID(), 'whiteboard', 'g5.v16');
        const { id, tenantId, learningItem, requestDigest } = started.attempt;
        let stageId = '';
        let clip = '';
        mockPartialWhiteboard(async (reserved) => {
          stageId = reserved;
          clip = path.join(tmp, reserved, 'audio', 'original.mp3');
          await fs.mkdir(path.dirname(clip), { recursive: true });
          await fs.writeFile(clip, 'original audio');
        });

        let writes = 0;
        let claimed = false;
        const connect = pool.connect.bind(pool);
        vi.spyOn(pool, 'connect').mockImplementation(async () => {
          const client = await connect();
          let saving = false;
          return {
            ...client,
            query: async (sql: string, params?: unknown[]) => {
              if (sql.includes('INSERT INTO teaching_package_generation_checkpoints'))
                saving = true;
              if (!saving || sql !== 'COMMIT') return client.query(sql, params);
              writes++;
              if (writes <= rollbacks)
                throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
              const result = await client.query(sql, params);
              if (fault === 'overtaken' && writes === 1) {
                await resumeGenerationAttempt(txPool(), id, {
                  tenantId,
                  learningItem,
                  actorRef: 'teacher',
                  requestDigest: requestDigest!,
                  expectedRevision: 1,
                });
                claimed = !!(await claimQueuedAttemptForRun(qp(), id, Date.now(), {
                  resume: true,
                  expectedRevision: 1,
                }));
              }
              if (loseReply && writes === rollbacks + 1) throw new Error('checkpoint reply lost');
              return result;
            },
          };
        });

        await runner.runGenerationAttempt(id, started.execution, started.kafuo);
        expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
        expect(await fs.readFile(clip, 'utf8')).toBe('original audio');
        const live = await pool.query(
          `SELECT s.id FROM document_scenes s JOIN stage_meta m USING (stage_id)
         WHERE s.stage_id = $1 AND m.deleted_at IS NULL`,
          [stageId],
        );
        expect(live.rows).toEqual([{ id: 'kept' }]);
        const checkpoint = await readCheckpoint(qp(), id, { tenantId });
        const attempt = await readAttemptById(qp(), id);
        const events = await pool.query(
          "SELECT event_type FROM teaching_package_webhook_deliveries WHERE event_type IN ('teaching_package.generation_awaiting_correction', 'teaching_package.generation_failed')",
        );
        if (fault === 'persistent outage') {
          expect(writes).toBe(4);
          expect(attempt?.status).toBe('running');
          expect(checkpoint).toBeNull();
          expect(events.rows).toEqual([]);
          return;
        }
        expect(writes).toBe(rollbacks + 1);
        expect(claimed).toBe(fault === 'overtaken');
        expect(attempt?.status).toBe(claimed ? 'running' : 'awaiting_admin_correction');
        if (!claimed)
          expect(mocks.logWarn).toHaveBeenCalledWith(
            'WHITEBOARD_PARTIAL',
            expect.objectContaining({ attemptId: id }),
          );
        expect(checkpoint).toMatchObject({
          reservedStageId: stageId,
          revision: 1,
          pauseCount: 1,
          state: claimed ? 'resumed' : 'awaiting',
          pendingOutlineIds: ['episode-wb-2'],
        });
        expect(events.rows).toEqual([
          { event_type: 'teaching_package.generation_awaiting_correction' },
        ]);
      },
    );

    it('runs and resumes a normal whiteboard without any evaluation budget query', async () => {
      const runner = await freshModules();
      const layout =
        await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
      vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
      const { readCheckpoint } = await import('@/lib/persistence/generation-checkpoint');
      const { resumeGenerationAttempt } =
        await import('@/lib/server/teaching-package/generation-correction');
      const query = pool.query.bind(pool);
      const budgetQueries: string[] = [];
      vi.spyOn(pool, 'query').mockImplementation(async (sql: string, params?: unknown[]) => {
        if (sql.includes('evaluationSpend')) {
          budgetQueries.push(sql);
          throw new Error('budget storage is offline');
        }
        return query(sql, params);
      });
      const started = await admit(randomUUID(), randomUUID(), 'whiteboard', 'g5.v16');
      const { id, tenantId, learningItem, requestDigest } = started.attempt;
      mockPartialWhiteboard();
      await runner.runGenerationAttempt(id, started.execution, started.kafuo);
      expect(budgetQueries).toEqual([]);
      const checkpoint = (await readCheckpoint(qp(), id, { tenantId }))!;
      await resumeGenerationAttempt(txPool(), id, {
        tenantId,
        learningItem,
        actorRef: 'teacher',
        requestDigest: requestDigest!,
        expectedRevision: checkpoint.revision,
      });
      mocks.generateClassroom.mockRejectedValueOnce(
        new layout.BoardMeasurementError('WB_BROWSER_TIMEOUT', 'evaluate', 2),
      );
      await runner.runGenerationAttempt(id, started.execution, started.kafuo, {
        resume: true,
        expectedRevision: checkpoint.revision,
      });
      expect(budgetQueries).toEqual([]);
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(2);
      expect(await readCheckpoint(qp(), id, { tenantId })).toMatchObject({
        state: 'awaiting',
        revision: checkpoint.revision + 1,
        reservedStageId: checkpoint.reservedStageId,
      });
    });

    it.each([
      'preflight',
      'lost claim reply',
      'isolated spend read',
      'spend refused',
      'pause overtaken',
      'late failure while queued',
      'late failure after claim',
      'pause read',
      'pause commit',
      'pause rollback',
      'lost resume response',
      'retained read',
      'lost stage save',
      'lost stage readback',
      'aborted stage readback',
      'changed stage readback',
      'checkpoint read',
      'recordEngineBuild',
      'recordSpeechRegister',
      'readAttemptById',
      'generating_outlines',
      'generating_scenes',
      'validation',
      'lost checkpoint response',
      'generating_media',
      'generating_tts',
      'persisting',
      'measurement',
      'source',
      'provider',
      'board rate limit',
      'board job time',
      'retained reference',
      'retained TeX',
      'retained dimensions',
      'unscoped dimensions',
      'terminal',
    ] as const)(
      'keeps the same whiteboard checkpoint and audio after a %s failure',
      async (failure) => {
        const runner = await freshModules();
        const layout =
          await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
        const { readCheckpoint } = await import('@/lib/persistence/generation-checkpoint');
        const { readAttemptById } = await import('@/lib/persistence/teaching-package');
        const { resumeGenerationAttempt } =
          await import('@/lib/server/teaching-package/generation-correction');
        const { TeachingModelUnavailableError } =
          await import('@/lib/server/teaching-model/execute');
        const { ContentResourceAcquisitionError } =
          await import('@/lib/server/teaching-package/content-resource');
        const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
        const renderer = vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
        const started = await admit(randomUUID(), randomUUID(), 'whiteboard', 'g5.v16');
        const { id, tenantId, learningItem, requestDigest } = started.attempt;
        mockPartialWhiteboard();
        const run = (resume = false) =>
          runner.runGenerationAttempt(id, started.execution, started.kafuo, { resume });
        let lost = false;
        if (failure === 'lost checkpoint response') {
          const connect = pool.connect.bind(pool);
          vi.spyOn(pool, 'connect').mockImplementation(async () => {
            const client = await connect();
            let saving = false;
            return {
              ...client,
              query: async (sql: string, params?: unknown[]) => {
                if (sql.includes('INSERT INTO teaching_package_generation_checkpoints'))
                  saving = true;
                const response = await client.query(sql, params);
                if (sql === 'COMMIT' && saving && !lost) {
                  lost = true;
                  throw new Error('checkpoint reply lost');
                }
                return response;
              },
            };
          });
        }
        await run();
        if (failure === 'lost checkpoint response') expect(lost).toBe(true);
        const before = (await readCheckpoint(qp(), id, { tenantId }))!;
        expect(before).toMatchObject({ state: 'awaiting', phase: 'scenes' });
        const directory = path.join(tmp, before.reservedStageId!, 'audio');
        await fs.mkdir(directory, { recursive: true });
        const clip = path.join(directory, 'kept.mp3');
        await fs.writeFile(clip, 'fixture audio');
        const resume = (revision: number) =>
          resumeGenerationAttempt(txPool(), id, {
            tenantId,
            learningItem,
            actorRef: 'teacher',
            requestDigest: requestDigest!,
            expectedRevision: revision,
          });
        if (failure === 'lost resume response') {
          loseNextCommitResponse();
          await expect(resume(before.revision)).resolves.toMatchObject({ resumed: true });
          await expect(
            resumeGenerationAttempt(txPool(), id, {
              tenantId,
              learningItem,
              actorRef: 'teacher',
              requestDigest: '0'.repeat(64),
              expectedRevision: before.revision,
            }),
          ).rejects.toMatchObject({ code: 'CORRECTION_REQUEST_MISMATCH' });
          expect(await resume(before.revision)).toMatchObject({
            resumed: false,
            recoverQueued: true,
          });
          const { claimQueuedAttemptForRun } = await import('@/lib/persistence/teaching-package');
          expect(await claimQueuedAttemptForRun(qp(), id, Date.now())).toBeNull();
          expect(
            await claimQueuedAttemptForRun(qp(), id, Date.now(), {
              resume: true,
              expectedRevision: before.revision + 1,
            }),
          ).toBeNull();
          expect(
            await claimQueuedAttemptForRun(qp(), id, Date.now(), {
              resume: true,
              expectedRevision: before.revision,
            }),
          ).toBeTruthy();
          expect(
            await claimQueuedAttemptForRun(qp(), id, Date.now(), {
              resume: true,
              expectedRevision: before.revision,
            }),
          ).toBeNull();
          return;
        }
        await resume(before.revision);
        const outage = new layout.BoardMeasurementError('WB_BROWSER_TIMEOUT', 'evaluate', 2);
        const broken =
          failure === 'retained TeX' ||
          failure === 'retained dimensions' ||
          failure === 'retained reference';
        let injected = false;
        if (failure === 'spend refused' || failure === 'isolated spend read') {
          // A genuine refusal must never be retried or bypassed as a reconnect.
          await pool.query(
            "UPDATE teaching_package_generation_attempts SET input_snapshot = jsonb_set(input_snapshot, '{evaluationSpend}', $2::jsonb) WHERE id = $1",
            [
              id,
              JSON.stringify({
                evaluationId: 'fixture',
                limitMicros: 100,
                reservedMicros: 0,
                requestBoundsMicros: {},
                claims: {},
                stopped: 'limit_exceeded',
              }),
            ],
          );
          if (failure === 'isolated spend read') {
            const query = pool.query.bind(pool);
            vi.spyOn(pool, 'query').mockImplementation(async (sql: string, params?: unknown[]) => {
              if (!injected && sql.includes('AS has_spend')) {
                injected = true;
                throw Object.assign(new Error('interrupted connection'), { code: 'ECONNRESET' });
              }
              return query(sql, params);
            });
            await run(true);
            expect(injected).toBe(true);
            expect(await readCheckpoint(qp(), id, { tenantId })).toMatchObject({
              state: 'awaiting',
              revision: before.revision + 1,
              reservedStageId: before.reservedStageId,
            });
            await resume(before.revision + 1);
          }
          await run(true);
          expect(await readAttemptById(qp(), id)).toMatchObject({
            status: 'failed',
            errorCode: 'EVALUATION_SPEND_REFUSED',
          });
          expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
          expect(await fs.readFile(clip, 'utf8')).toBe('fixture audio');
          return;
        }
        const pauseFault =
          failure === 'pause read' || failure === 'pause commit' || failure === 'pause rollback';
        const disconnected = () =>
          Object.assign(new Error('interrupted connection'), { code: 'ECONNRESET' });
        if (failure === 'lost claim reply' || failure === 'pause read') {
          const query = pool.query.bind(pool);
          let pausing = false;
          vi.spyOn(pool, 'query').mockImplementation(async (sql: string, params?: unknown[]) => {
            if (!injected && pausing && sql.includes('teaching_package_generation_attempts')) {
              injected = true;
              throw disconnected();
            }
            const response = await query(sql, params);
            if (
              !injected &&
              failure === 'lost claim reply' &&
              sql.includes("SET status = 'running'")
            ) {
              injected = true;
              throw disconnected();
            }
            return response;
          });
          if (failure === 'pause read')
            mocks.generateClassroom.mockImplementationOnce(async () => {
              pausing = true;
              throw disconnected();
            });
        }
        const lateFailure =
          failure === 'late failure while queued' || failure === 'late failure after claim';
        if (
          lateFailure ||
          failure === 'pause commit' ||
          failure === 'pause rollback' ||
          failure === 'pause overtaken'
        ) {
          const connect = pool.connect.bind(pool);
          vi.spyOn(pool, 'connect').mockImplementation(async () => {
            const client = await connect();
            let saving = false;
            return {
              ...client,
              query: async (sql: string, params?: unknown[]) => {
                if (sql.includes('INSERT INTO teaching_package_generation_checkpoints'))
                  saving = true;
                if (!injected && saving && sql === 'COMMIT') {
                  injected = true;
                  if (failure !== 'pause rollback') await client.query(sql, params);
                  if (failure === 'pause overtaken' || lateFailure) {
                    // Another worker claims the NEXT revision before the old reply arrives.
                    await resume(before.revision + 1);
                    if (failure === 'late failure while queued')
                      throw new Error('Query read timeout');
                    const { claimQueuedAttemptForRun } =
                      await import('@/lib/persistence/teaching-package');
                    await claimQueuedAttemptForRun(qp(), id, Date.now(), {
                      resume: true,
                      expectedRevision: before.revision + 1,
                    });
                    if (lateFailure) throw new Error('Query read timeout');
                  }
                  throw disconnected();
                }
                return client.query(sql, params);
              },
            };
          });
        }
        if (failure === 'checkpoint read') {
          const cp = await import('@/lib/persistence/generation-checkpoint');
          vi.spyOn(cp, 'readCheckpointByAttemptId').mockRejectedValueOnce(
            Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }),
          );
          await run(true);
          expect(await readAttemptById(qp(), id)).toMatchObject({ status: 'queued' });
          expect(await resume(before.revision)).toMatchObject({ recoverQueued: true });
        }
        const unavailableReadback = failure.endsWith('stage readback');
        const aborted = failure === 'aborted stage readback';
        const lostSave = failure === 'lost stage save' || unavailableReadback;
        let readLost = false;
        let recovered = false;
        if (failure === 'retained read' || lostSave) {
          const connect = pool.connect.bind(pool);
          vi.spyOn(pool, 'connect').mockImplementation(async () => {
            const client = await connect();
            let writes = false;
            return {
              ...client,
              query: async (sql: string, params?: unknown[]) => {
                if (failure === 'retained read' && !injected && /FROM document_stages/.test(sql)) {
                  injected = true;
                  throw new Error('temporary stage read connection reset');
                }
                if (
                  unavailableReadback &&
                  !recovered &&
                  injected &&
                  /FROM document_stages/.test(sql)
                ) {
                  readLost = true;
                  throw new Error('temporary stage read connection reset');
                }
                if (/INTO document_scenes/.test(sql)) writes = true;
                if (aborted && writes && sql === 'COMMIT' && !injected) {
                  injected = true;
                  throw new Error('connection lost before COMMIT');
                }
                const result = await client.query(sql, params);
                if (lostSave && writes && sql === 'COMMIT' && !injected) {
                  injected = true;
                  throw new Error('stage saved, ACK lost');
                }
                return result;
              },
            };
          });
          if (lostSave) {
            mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
              await options.onProgress({
                step: 'persisting',
                progress: 98,
                scenesGenerated: 2,
                message: 'fixture',
              });
              const { stageId, stage, scenes } = options.correction.resumeScenes;
              const second = whiteboardEpisodeScene('second', stageId, 2);
              second.outlineId = before.pendingOutlineIds![0]!;
              await options.recovery.save('scene:1', 'new board');
              await options.persistence.persist(
                { id: stageId, stage, scenes: [...scenes, second], outlines: before.outlines },
                '',
              );
              throw outage;
            });
          }
        } else if (
          failure === 'recordEngineBuild' ||
          failure === 'recordSpeechRegister' ||
          failure === 'readAttemptById'
        ) {
          const interrupted = Object.assign(new Error('database unavailable'), { code: '57P01' });
          if (failure === 'readAttemptById') {
            const db = await import('@/lib/persistence/teaching-package');
            vi.spyOn(db, 'readAttemptById').mockRejectedValueOnce(interrupted);
          } else {
            const generation = await import('@/lib/server/teaching-package/generation');
            vi.spyOn(generation, failure).mockRejectedValueOnce(interrupted);
          }
        } else if (['generating_outlines', 'generating_scenes', 'validation'].includes(failure)) {
          mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
            await options.onProgress({
              step: failure,
              progress: 62,
              scenesGenerated: 1,
              message: 'fixture',
            });
            throw Object.assign(new Error('database unavailable'), { code: '57P01' });
          });
        } else if (failure === 'pause read') {
          // The connection faults above interrupt this run.
        } else if (failure === 'preflight') renderer.mockRejectedValueOnce(outage);
        else if (['generating_media', 'generating_tts', 'persisting'].includes(failure)) {
          mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
            await options.onProgress({
              step: failure,
              progress: 85,
              scenesGenerated: 1,
              message: 'fixture',
            });
            throw new Error('Temporary storage interruption');
          });
        } else if (failure === 'terminal')
          mocks.generateClassroom.mockRejectedValueOnce(
            new TeachingPackageError('INVALID_REQUEST', 'Non-retryable failure'),
          );
        else if (failure === 'retained TeX')
          mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
            const saved = options.correction.resumeScenes.scenes[0];
            saved.content.program.steps[0].ops[0].latex = '\\unsupportedcommand';
            await layout.measureSavedBoards([saved]);
            throw new Error('Expected measurement to fail');
          });
        else if (failure === 'retained dimensions' || failure === 'unscoped dimensions')
          mocks.generateClassroom.mockRejectedValueOnce(
            new layout.BoardMeasurementError(
              'WB_INVALID_DIMENSIONS',
              'dimensions',
              1,
              { kind: 'equation', position: 1 },
              broken ? 'episode-wb-1' : undefined,
            ),
          );
        else if (failure === 'retained reference')
          mocks.generateClassroom.mockRejectedValueOnce(
            new TeachingPackageError('SCENE_RUNTIME_UNAVAILABLE', 'Technical screen failed', {
              outlineId: 'episode-wb-1',
              findings: [{ code: 'WHITEBOARD_REFERENCE_NOT_LIVE', path: '/program/steps/0/ops/0' }],
            }),
          );
        else if (failure === 'board job time') {
          const { WriterLimit } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
          mocks.generateClassroom.mockRejectedValueOnce(new WriterLimit('WB_WRITER_TIME'));
        } else if (failure === 'board rate limit') {
          const { recordPausedBoard } =
            await import('@/lib/server/teaching-package/whiteboard-episode/pending-reason');
          const error = new TeachingModelUnavailableError('private', {
            retryable: true,
            attemptIds: ['one', 'two'],
            outcomes: [
              { role: 'primary', outcome: 'timeout' },
              { role: 'fallback', outcome: 'rate_limited' },
            ],
          });
          recordPausedBoard(error, before.pendingOutlineIds![0]!);
          mocks.generateClassroom.mockRejectedValueOnce(error);
        } else if (failure === 'source')
          mocks.acquireContentResource.mockRejectedValueOnce(
            new ContentResourceAcquisitionError(
              'CONTENT_DOWNLOAD_FAILED',
              true,
              'Temporary outage',
            ),
          );
        else
          mocks.generateClassroom.mockRejectedValueOnce(
            failure === 'measurement'
              ? outage
              : new TeachingModelUnavailableError('Temporary outage', {
                  retryable: true,
                  attemptIds: [],
                  outcomes: [],
                }),
          );
        await run(true);
        expect(await fs.readFile(clip, 'utf8')).toBe('fixture audio');
        if (failure === 'pause overtaken' || lateFailure) {
          expect(injected).toBe(true);
          expect(await readAttemptById(qp(), id)).toMatchObject({
            status: failure === 'late failure while queued' ? 'queued' : 'running',
            error: null,
          });
          expect(
            (
              await pool.query(
                "SELECT id FROM teaching_package_webhook_deliveries WHERE event_type = 'teaching_package.generation_failed'",
              )
            ).rows,
          ).toEqual([]);
          expect(await readCheckpoint(qp(), id, { tenantId })).toMatchObject({
            state: 'resumed',
            resumedRevision: before.revision + 1,
          });
          return;
        }
        if (failure === 'terminal') {
          expect(await readAttemptById(qp(), id)).toMatchObject({
            status: 'failed',
            errorCode: 'INVALID_REQUEST',
            versionId: null,
          });
          return;
        }
        expect(await readAttemptById(qp(), id)).toMatchObject({
          status: 'awaiting_admin_correction',
          versionId: null,
          generationRuns: 1,
        });
        const after = (await readCheckpoint(qp(), id, { tenantId }))!;
        if (failure === 'retained read' || lostSave || failure === 'lost claim reply' || pauseFault)
          expect(injected).toBe(true);
        if (lostSave) {
          if (unavailableReadback) {
            expect(readLost).toBe(true);
            expect(after.sourceRefs.unconfirmedStageSave).toMatchObject({
              before: expect.stringMatching(/^[0-9a-f]{64}$/),
              expected: expect.stringMatching(/^[0-9a-f]{64}$/),
            });
            recovered = true;
          } else {
            expect(after.pendingOutlineIds).toEqual([]);
            expect(after.sourceRefs.partialWhiteboard?.every((row) => !row.pending)).toBe(true);
          }
          await resume(after.revision);
          if (failure === 'changed stage readback') {
            await pool.query(
              `UPDATE document_scenes SET data = jsonb_set(data, '{title}', '"changed"') WHERE stage_id = $1 AND id = 'second'`,
              [after.reservedStageId],
            );
            const calls = mocks.generateClassroom.mock.calls.length;
            await run(true);
            expect(mocks.generateClassroom.mock.calls).toHaveLength(calls);
            expect(await readAttemptById(qp(), id)).toMatchObject({
              status: 'failed',
              errorCode: 'CORRECTION_SOURCE_DRIFT',
            });
            expect(await fs.readFile(clip, 'utf8')).toBe('fixture audio');
            return;
          }
          let observed: unknown;
          mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
            const { regenerateOutlineIds, scenes } = options.correction.resumeScenes;
            observed = {
              regenerateOutlineIds,
              ids: scenes.map((s: AppScene) => s.id),
              cache: await options.recovery.read('scene:1'),
            };
            throw outage;
          });
          await run(true);
          expect(observed).toEqual({
            regenerateOutlineIds: aborted ? before.pendingOutlineIds : [],
            ids: aborted ? ['kept'] : ['kept', 'second'],
            cache: 'new board',
          });
          const retried = (await readCheckpoint(qp(), id, { tenantId }))!;
          expect(retried.sourceRefs.unconfirmedStageSave).toBeUndefined();
          expect(retried.pendingOutlineIds).toEqual(aborted ? before.pendingOutlineIds : []);
          return;
        }
        if (failure === 'board job time') {
          expect(after.diagnostics.some((d) => d.message.includes('WB_WRITER_TIME'))).toBe(true);
        }
        if (failure === 'board rate limit') {
          const { pendingBoardMessage } =
            await import('@/lib/server/teaching-package/whiteboard-episode/pending-reason');
          const diagnostic = after.diagnostics.find(
            (d) => d.outlineId === before.pendingOutlineIds![0],
          );
          expect(pendingBoardMessage(diagnostic!.message)).toContain('حدّ الطلبات');
          expect(JSON.stringify(after.diagnostics)).not.toContain('private');
        }
        const pending = broken ? ['episode-wb-1', 'episode-wb-2'] : before.pendingOutlineIds;
        expect(after).toMatchObject({
          state: 'awaiting',
          revision: before.revision + 1,
          reservedStageId: before.reservedStageId,
          pendingOutlineIds: pending,
          outlines: before.outlines,
        });
        if (broken) {
          const reason = {
            'retained TeX': 'WB_TEX_UNSUPPORTED_COMMAND',
            'retained dimensions': 'WB_INVALID_DIMENSIONS',
            'retained reference': 'WHITEBOARD_REFERENCE_NOT_LIVE',
          }[failure];
          const [saved, gap] = before.sourceRefs.partialWhiteboard!;
          expect(after.sourceRefs).toEqual({
            ...before.sourceRefs,
            partialWhiteboard: [
              {
                ...saved,
                pending: true,
                notes: [expect.stringContaining(reason)],
              },
              gap,
            ],
          });
          expect(after.diagnostics).toContainEqual(
            expect.objectContaining({
              outlineId: 'episode-wb-1',
              message: expect.stringContaining(reason),
            }),
          );
        } else expect(after.sourceRefs).toEqual(before.sourceRefs);
        expect(mocks.generateClassroom).toHaveBeenCalledTimes(
          [
            'preflight',
            'recordEngineBuild',
            'recordSpeechRegister',
            'readAttemptById',
            'source',
            'retained read',
          ].includes(failure)
            ? 1
            : 2,
        );
        await resume(after.revision);
        mocks.generateClassroom.mockImplementationOnce(async (_, options) => {
          expect(options.correction.resumeScenes.regenerateOutlineIds).toEqual(pending);
          expect(await options.recovery.read('audio:fixture')).toBe('saved clip');
          expect(await options.recovery.read('scene:0')).toBe(broken ? null : 'original board');
          expect(await options.recovery.read('section:0:0')).toBe(
            broken ? null : 'original section',
          );
          expect(await options.recovery.read('section:1:0')).toBe('unaffected section');
          expect(options.correction.resumeScenes.scenes.map((s: AppScene) => s.id)).toEqual([
            'kept',
          ]);
          expect(options.correction.resumeScenes.completedSections.get('episode-wb-2')).toEqual([
            1,
          ]);
          throw outage;
        });
        await run(true);
        expect((await readCheckpoint(qp(), id, { tenantId }))?.revision).toBe(after.revision + 1);
        expect(await fs.readFile(clip, 'utf8')).toBe('fixture audio');
      },
    );

    it('fails an older model’s Whiteboard-Only attempt before acquiring the content resource', async () => {
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const runner = await freshModules();
      const started = await admit(
        `li-mode-${randomUUID()}`,
        `kafuo-mode-${randomUUID()}`,
        'whiteboard',
      );
      await runner.runGenerationAttempt(started.attempt.id, started.execution, started.kafuo);
      expect(await readAttemptById(qp(), started.attempt.id)).toMatchObject({
        status: 'failed',
        errorCode: 'SCENE_RUNTIME_UNAVAILABLE',
      });
      expect(mocks.acquireContentResource).not.toHaveBeenCalled();
      expect(mocks.generateClassroom).not.toHaveBeenCalled();
    });

    it('a regeneration rewrites the mark: its own used mode, or NULL when it has none', async () => {
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const runner = await freshModules();
      const itemId = `li-mode-${randomUUID()}`;
      const initial = await admit(itemId, `kafuo-mode-${randomUUID()}`, 'whiteboard', 'g5.v16');
      await runner.runGenerationAttempt(initial.attempt.id, initial.execution, initial.kafuo);
      const versionId = (await readAttemptById(qp(), initial.attempt.id))!.versionId!;
      expect(await versionModeOf(versionId)).toBe('whiteboard');
      const { teachingMode: _initialMode, ...context } = initial.kafuo;
      for (const [mode, marked] of [
        [undefined, null],
        ['slide', 'slide'],
      ] as const) {
        const regeneration = await startGenerationAttempt(txPool(), {
          tenantId: 'tenant-k',
          learningItem: { type: 'lesson', id: itemId },
          teachingModel: context.teachingModel,
          generation: { requirement: 'again', teachingFlow: FLOW },
          versionId,
          actorRef: 'actor-2',
          requestId: `kafuo-regen-${randomUUID()}`,
          requestDigest: 'c'.repeat(64),
          teachingFlow: FLOW,
          contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
          ...(mode ? { teachingMode: mode, resolvedTeachingMode: mode } : {}),
        });
        await runner.runGenerationAttempt(regeneration.attempt.id, regeneration.execution, {
          ...context,
          ...(mode ? { teachingMode: mode } : {}),
          versionId,
        });
        expect((await readAttemptById(qp(), regeneration.attempt.id))!.status).toBe('succeeded');
        expect(await versionModeOf(versionId)).toBe(marked);
      }
    });
  });

  it('records the engine build that ran the attempt (S5.5 / G4), NULL when the image carries none', async () => {
    vi.stubEnv('KAFUO_BUILD_SHA', 'FCE7B150AABBCCDDEEFF00112233445566778899');
    const attemptId = await startKafuo();
    const build = async (id: string) => {
      const raw = await pool.query(
        `SELECT input_snapshot->'engineBuild' AS b, input_snapshot->'resumeEngineBuild' AS r
           FROM teaching_package_generation_attempts WHERE id = $1`,
        [id],
      );
      const row = raw.rows[0] as { b: unknown; r: unknown };
      const parse = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);
      return { first: parse(row.b), resumed: parse(row.r) };
    };
    expect(await build(attemptId)).toEqual({
      first: { sha: 'fce7b150aabbccddeeff00112233445566778899' },
      resumed: null,
    });
    const { engineBuildSha } = await import('@/lib/server/teaching-package/generation');
    vi.stubEnv('KAFUO_BUILD_SHA', 'not a sha');
    expect(engineBuildSha()).toBeNull();
    vi.stubEnv('KAFUO_BUILD_SHA', '');
    expect(engineBuildSha()).toBeNull();
  });

  it('uses normalized acquisition exclusively and never calls the PDF path', async () => {
    mocks.acquireNormalizedContentResource.mockResolvedValue({
      text: '[[CONTENT_UNIT id=cu-1]] normalized text',
      images: [DATA_URL],
      normalizedImages: [
        {
          id: 'src-1',
          data: PNG,
          mimeType: 'image/png',
          sha256: '0'.repeat(64),
          pageNumber: 1,
          sourceContentUnitIds: ['cu-1'],
          sourceBlockIds: ['block-1'],
        },
      ],
      visionImages: [
        {
          id: 'src-1',
          src: DATA_URL,
          pageNumber: 1,
          sourceContentUnitIds: ['cu-1'],
          sourceBlockIds: ['block-1'],
        },
      ],
      visionMapping: { 'src-1': DATA_URL },
      measuredBytes: 100,
      measuredSha256: 'b'.repeat(64),
      manifest: { contentUnits: [{ id: 'cu-1', blocks: [{ id: 'block-1' }] }] },
      blockCount: 1,
    });
    const attemptId = await startKafuo(normalizedKafuoContext());
    expect(mocks.acquireNormalizedContentResource).toHaveBeenCalledTimes(1);
    expect(mocks.acquireContentResource).not.toHaveBeenCalled();
    expect(mocks.generateClassroom.mock.calls[0]![0].pdfContent.text).toContain('cu-1');
    const retained = await pool.query(
      `SELECT source_kind, normalized_package_id, content_revision_id, parse_run_id,
              structure_profile_id, structure_profile_version_id
         FROM teaching_package_source_contexts WHERE attempt_id = $1`,
      [attemptId],
    );
    expect(retained.rows[0]).toMatchObject({
      source_kind: 'kafuo_normalized',
      normalized_package_id: 'ncr-1',
      content_revision_id: 'rev-1',
      parse_run_id: 'run-1',
      structure_profile_id: 'p-1',
      structure_profile_version_id: 'pv-1',
    });
  });

  it('does not fall back to PDF when normalized acquisition fails', async () => {
    mocks.acquireNormalizedContentResource.mockRejectedValue(
      Object.assign(new Error('safe normalized failure'), {
        name: 'ContentResourceAcquisitionError',
        code: 'NORMALIZED_CONTENT_ARCHIVE_INVALID',
        retryable: false,
      }),
    );
    await startKafuo(normalizedKafuoContext());
    expect(mocks.acquireNormalizedContentResource).toHaveBeenCalledTimes(1);
    expect(mocks.acquireContentResource).not.toHaveBeenCalled();
    expect(mocks.generateClassroom).not.toHaveBeenCalled();
  });

  it('does not replay the full classroom after an invalid flow', async () => {
    let call = 0;
    mocks.generateClassroom.mockImplementation(async (_execution, options) => {
      call += 1;
      const reserved = await options.persistence.reserve((id: string) => ({
        id,
        name: 'G',
        createdAt: 1,
        updatedAt: 1,
      }));
      // A hypothetical second call would be valid, but the full-classroom
      // budget is exactly one so it must never be reached.
      const indices = call === 1 ? [0] : [0, 1];
      const scenes = indices.map((flowIndex, index) => flowScene(index + 1, flowIndex));
      scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
      const outlines = indices.map((flowIndex, index) => flowOutline(index + 1, flowIndex));
      await options.persistence.persist(
        {
          id: reserved.id,
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: outlines as never,
        },
        options.baseUrl,
      );
      return {
        id: reserved.id,
        url: '',
        stage: reserved.stage,
        scenes: scenes as never,
        outlines: outlines as never,
        scenesCount: scenes.length,
        createdAt: new Date().toISOString(),
      };
    });

    const attemptId = await startKafuo();
    const { readAttemptById } = await import('@/lib/persistence/teaching-package');
    const after = (await readAttemptById(qp(), attemptId))!;
    expect(after.status).toBe('failed');
    expect(after.errorCode).toBe('TEACHING_MODEL_FLOW_MISMATCH');
    expect(after.generationRuns).toBe(1);
    expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    // The invalid run's stage was compensated (tombstoned + media removed).
    const live = await pool.query(
      `SELECT COUNT(*)::int AS n FROM stage_meta WHERE deleted_at IS NULL`,
    );
    expect((live.rows[0] as { n: number }).n).toBe(0);
  });

  it('fails after exhausting bounded runs on persistent flow mismatch (no version created)', async () => {
    mocks.generateClassroom.mockImplementation(async (_execution, options) => {
      const reserved = await options.persistence.reserve((id: string) => ({
        id,
        name: 'G',
        createdAt: 1,
        updatedAt: 1,
      }));
      const scenes = [flowScene(1, 0)]; // never covers position 1
      scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
      await options.persistence.persist(
        {
          id: reserved.id,
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: [flowOutline(1, 0)] as never,
        },
        options.baseUrl,
      );
      return {
        id: reserved.id,
        url: '',
        stage: reserved.stage,
        scenes: scenes as never,
        outlines: [flowOutline(1, 0)] as never,
        scenesCount: 1,
        createdAt: new Date().toISOString(),
      };
    });

    const attemptId = await startKafuo();
    const { readAttemptById } = await import('@/lib/persistence/teaching-package');
    const after = (await readAttemptById(qp(), attemptId))!;
    expect(after.status).toBe('failed');
    expect(after.errorCode).toBe('TEACHING_MODEL_FLOW_MISMATCH');
    expect(after.versionId).toBeNull();
    expect(after.generationRuns).toBe(1);
    // No live stage survived compensation.
    const live = await pool.query(
      `SELECT COUNT(*)::int AS n FROM stage_meta WHERE deleted_at IS NULL`,
    );
    expect((live.rows[0] as { n: number }).n).toBe(0);
  });

  it('cleans a thrown run’s media directory without replaying the classroom', async () => {
    let calls = 0;
    mocks.generateClassroom.mockImplementation(async (_execution, options) => {
      calls += 1;
      const reserved = await options.persistence.reserve((id: string) => ({
        id,
        name: 'G',
        createdAt: 1,
        updatedAt: 1,
      }));
      // Simulate media written for the reserved stage.
      await fs.mkdir(path.join(tmp, reserved.id, 'media'), { recursive: true });
      await fs.writeFile(path.join(tmp, reserved.id, 'media', 'x.png'), PNG);
      if (calls === 1) throw new Error('model exploded mid-run');
      const scenes = FLOW.map((_, index) => flowScene(index + 1, index));
      scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
      const outlines = FLOW.map((_, index) => flowOutline(index + 1, index));
      await options.persistence.persist(
        {
          id: reserved.id,
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: outlines as never,
        },
        options.baseUrl,
      );
      return {
        id: reserved.id,
        url: '',
        stage: reserved.stage,
        scenes: scenes as never,
        outlines: outlines as never,
        scenesCount: scenes.length,
        createdAt: new Date().toISOString(),
      };
    });

    const attemptId = await startKafuo();
    const { readAttemptById } = await import('@/lib/persistence/teaching-package');
    const after = (await readAttemptById(qp(), attemptId))!;
    expect(after.status).toBe('failed');
    expect(after.generationRuns).toBe(1);
    expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'PACKAGE_RUN_FAILED',
      expect.objectContaining({
        attemptId,
        run: 1,
        code: 'CLASSROOM_GENERATION_FAILED',
        willRetry: false,
      }),
    );
    expect(JSON.stringify(mocks.logWarn.mock.calls)).not.toContain('model exploded mid-run');
    // The thrown run's stage directory was removed; no replay directory exists.
    const entries = await fs.readdir(tmp);
    expect(entries).toEqual([]);
  });

  it('keeps the previous usable stage when a regeneration fails', async () => {
    // First: a valid initial generation.
    const attemptId = await startKafuo();
    const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');
    const first = (await readAttemptById(qp(), attemptId))!;
    const versionId = first.versionId!;
    const before = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!;
    const stageBefore = before.currentStageId;
    // W6.6 (TAE-RQ-028/030): snapshot the predecessor document BEFORE the
    // failing regen runs — Scenes, Actions and lineage carriers byte-for-byte.
    // loadDocument migrates on read, so both comparison sides are loads.
    const { getOwnerScopedDocumentStore } =
      await import('@/lib/server/agent-runtime/owner-scoped-documents');
    const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
    const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
    const documentBefore = (await store.loadDocument(stageBefore))!;
    expect(documentBefore.scenes.length).toBeGreaterThan(0);
    expect(
      documentBefore.scenes.some((scene) => scene.teachingStage !== undefined),
      'the seeded predecessor carries flow lineage to compare against',
    ).toBe(true);

    // Then: a regeneration of the same version that always fails.
    mocks.generateClassroom.mockReset();
    mocks.generateClassroom.mockRejectedValue(new Error('regeneration exploded'));
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    const runner = await freshModules();
    const regeneration = await startGenerationAttempt(txPool(), {
      tenantId: 'tenant-k',
      learningItem: first.learningItem,
      teachingModel: { key: 'g5', version: 'g5.v1' },
      generation: { requirement: 'again', teachingFlow: FLOW },
      versionId,
      actorRef: 'actor-2',
      requestId: `kafuo-regen-${randomUUID()}`,
      requestDigest: 'b'.repeat(64),
      teachingFlow: FLOW,
      contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
    });
    const context = kafuoContext();
    await runner.runGenerationAttempt(regeneration.attempt.id, regeneration.execution, {
      ...context,
      aggregate: { tenantId: 'tenant-k', learningItem: first.learningItem },
      versionId,
    });

    const failed = (await readAttemptById(qp(), regeneration.attempt.id))!;
    expect(failed.status).toBe('failed');
    const after = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!;
    expect(after.currentStageId).toBe(stageBefore);
    expect(after.status).toBe('draft');
    const documentAfter = (await store.loadDocument(stageBefore))!;
    expect(JSON.stringify(documentAfter)).toBe(JSON.stringify(documentBefore));
  });

  it('fails terminally when Layer A acquisition is non-retryable', async () => {
    const { ContentResourceAcquisitionError } =
      await import('@/lib/server/teaching-package/content-resource');
    mocks.acquireContentResource.mockRejectedValue(
      new ContentResourceAcquisitionError(
        'CONTENT_RESOURCE_NOT_PDF',
        false,
        'the retrieved resource is not a PDF',
      ),
    );
    const attemptId = await startKafuo();
    const { readAttemptById } = await import('@/lib/persistence/teaching-package');
    const after = (await readAttemptById(qp(), attemptId))!;
    expect(after.status).toBe('failed');
    expect(after.errorCode).toBe('CONTENT_RESOURCE_NOT_PDF');
    expect(after.versionId).toBeNull();
    expect(mocks.generateClassroom).not.toHaveBeenCalled();
  });

  describe('normalized outline grounding', () => {
    /**
     * Lesson 282 / Learning Item 121 failed here with
     * `NORMALIZED_CONTENT_LINEAGE_MISMATCH` on a manifest that was provably correct:
     * 18 content units and 93 blocks, checksum verified. Two defects met there. The gate
     * compared the model's citations against `Set<string>` while the projection showed the
     * model bare unquoted ids and asked it to copy them "exactly" -- a model doing exactly
     * that emits JSON numbers. And the code itself blamed the package for what was a model
     * output error; `OUTLINE_CONTENT_UNIT_GROUNDING_INVALID` now says so.
     */
    it('accepts numeric ids that name real manifest entries', async () => {
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      // What a compliant model returns when it copies `id=2900` out of the source text.
      mockGenerateWithCitations({ sourceContentUnitIds: [2900] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT status, error_code FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]).toMatchObject({ status: 'succeeded', error_code: null });
      // ...and the accepted numeric id is normalized before it is persisted, so the
      // declared `string[]` stays true through persistence, merge and cloning.
      const persisted = mocks.persistedOutlines.at(-1)!;
      expect(persisted[0]!.sourceContentUnitIds).toEqual(['2900']);
    });

    it('accepts string ids, as it always did', async () => {
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: ['2900'] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT status FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]!.status).toBe('succeeded');
    });

    it('never requires block ids: a Content-Unit-only citation succeeds', async () => {
      /* The model is no longer shown a single `[[BLOCK]]` marker, so it cannot be asked
         to cite one. An outline carrying ONLY `sourceContentUnitIds` is complete. */
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: ['2900'] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT status FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]!.status).toBe('succeeded');
    });

    it('does not ask the model for block ids', async () => {
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: ['2900'] });

      await startKafuo(normalizedKafuoContext());

      const execution = mocks.generateClassroom.mock.calls[0]![0] as {
        requirement: string;
        normalizedGrounding?: boolean;
      };
      expect(execution.requirement).toContain('sourceContentUnitIds');
      expect(execution.requirement).not.toContain('sourceBlockIds');
      expect(execution.requirement).not.toContain('[[BLOCK');
      // The contract is an explicit generation option, not prose alone: this is what
      // switches the outline templates onto the grounded schema.
      expect(execution.normalizedGrounding).toBe(true);
    });

    it('hands Scene generation the retained Content Units’ own text', async () => {
      const source = normalizedSourceWithManifest();
      mocks.acquireNormalizedContentResource.mockResolvedValue({
        ...source,
        manifest: {
          contentUnits: [
            {
              id: '2900',
              orderIndex: 0,
              role: 'CONCEPT_EXPLANATION',
              title: 'Pressure',
              normalizedText: 'Pressure is force per unit area.',
              blocks: [{ id: '51234' }],
            },
          ],
        },
      });
      mockGenerateWithCitations({ sourceContentUnitIds: ['2900'] });

      await startKafuo(normalizedKafuoContext());

      const execution = mocks.generateClassroom.mock.calls[0]![0] as {
        sourceUnits?: Array<{ id: string; title: string | null; text: string }>;
      };
      expect(execution.sourceUnits).toEqual([
        {
          id: '2900',
          title: 'Pressure',
          subtype: null,
          text: 'Pressure is force per unit area.',
          // SCI-02 (9d932834): each unit carries its revision, for source citations.
          contentRevisionId: 'rev-1',
        },
      ]);
    });

    it('leaves the non-normalized PDF path without the grounding contract', async () => {
      mockValidRun();

      await startKafuo(kafuoContext());

      const execution = mocks.generateClassroom.mock.calls[0]![0] as {
        normalizedGrounding?: boolean;
        sourceUnits?: unknown;
      };
      expect(execution.normalizedGrounding).toBeUndefined();
      expect(execution.sourceUnits).toBeUndefined();
    });

    it('refuses ids that name nothing in the manifest', async () => {
      /* The check the normalization must not throw away: a hallucinated citation is still
         ungrounded, whatever its JSON type. Since the admin-correction plan (§2.4) the
         grounding is admin-correctable: the attempt pauses for a person instead of failing. */
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: [9999] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT status, error_code FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]).toMatchObject({ status: 'awaiting_admin_correction', error_code: null });
      const checkpoint = await checkpointOf(pool, attemptId);
      expect(checkpoint).toMatchObject({ phase: 'outline', state: 'awaiting', revision: 1 });
      expect(checkpoint.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        'GROUNDING_UNKNOWN',
        'GROUNDING_UNKNOWN',
      ]);
    });

    it('refuses an outline that cites nothing at all', async () => {
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: [] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT status, error_code FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]).toMatchObject({ status: 'awaiting_admin_correction', error_code: null });
      const checkpoint = await checkpointOf(pool, attemptId);
      expect(checkpoint.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        'GROUNDING_MISSING',
        'GROUNDING_MISSING',
      ]);
    });

    it('refuses an outline with no sourceContentUnitIds field at all', async () => {
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      // Exactly the real failure: every outline omitted the field.
      mockGenerateWithCitations({});

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT status, error_code FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]).toMatchObject({ status: 'awaiting_admin_correction', error_code: null });
      const checkpoint = await checkpointOf(pool, attemptId);
      expect(
        checkpoint.diagnostics.every(
          (diagnostic) =>
            diagnostic.code === 'GROUNDING_MISSING' &&
            diagnostic.field === 'sourceContentUnitIds' &&
            diagnostic.message.includes('sourceContentUnitIds missing'),
        ),
      ).toBe(true);
    });

    it('does not reuse NORMALIZED_CONTENT_LINEAGE_MISMATCH for a model output error', async () => {
      /* That code is reserved for a genuine package/request lineage mismatch. Reporting a
         bad answer under it is what sent the last diagnosis hunting a correct package. */
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: [9999] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT error_code FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]!.error_code).not.toBe('NORMALIZED_CONTENT_LINEAGE_MISMATCH');
    });

    it('rejects before any Scene content is generated or any Stage reserved', async () => {
      /* The point of the whole change: this used to be discovered only after
         `generateClassroom` had produced and persisted all 33 Scenes. */
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: [9999] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
      const stages = await pool.query(`SELECT count(*)::int AS n FROM stage_meta`);
      expect(stages.rows[0]!.n).toBe(0);
      const row = await pool.query(
        `SELECT version_id FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(row.rows[0]!.version_id).toBeNull();
    });

    it('defaults to one full generation run on a grounding miss', async () => {
      /* A structural model-output miss must not replay the whole classroom by
         default. Cheap corrective outline re-rolls live inside that one run. */
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: [9999] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const row = await pool.query(
        `SELECT generation_runs FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(Number(row.rows[0]!.generation_runs)).toBe(1);
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
      // ...and the rejected run produced no Scene content.
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
    });

    it('records the rejected citations and what the manifest offered', async () => {
      /* The refusal used to be diagnosable only from a log line because the run's
         compensation discarded the outlines. A paused attempt now KEEPS them: the
         checkpoint carries the offending values and the ids an administrator may choose. */
      mocks.acquireNormalizedContentResource.mockResolvedValue(normalizedSourceWithManifest());
      mockGenerateWithCitations({ sourceContentUnitIds: [9999] });

      const attemptId = await startKafuo(normalizedKafuoContext());

      const logged = mocks.logWarn.mock.calls.flat().join(' ');
      expect(logged).toContain('paused for admin correction');
      const checkpoint = await checkpointOf(pool, attemptId);
      const [first] = checkpoint.diagnostics;
      expect(first!.message).toContain('9999');
      expect(first!.allowedValues).toEqual(['2900']);
      // Blocks are internal: the refusal never reports missing block grounding.
      expect(JSON.stringify(checkpoint.diagnostics)).not.toContain('sourceBlockIds');
    });
  });

  describe('teaching skills fail-closed at the Stage-1 gate (Module 2 W8)', () => {
    /**
     * BR-TS-048: a request carrying the governance marker fails closed on
     * missing / unresolvable policy inside `options.validateOutlines` — after
     * outlines, BEFORE `sink.reserve`. The mode arrives on the context as the
     * W6-derived value (`teachingSkillsContract`); the marker is never re-tested.
     */
    const policy = (overrides: Partial<TeachingSkillPolicy> = {}): TeachingSkillPolicy => ({
      required: [],
      preferred: [{ skillId: 'feynman-learning', version: 'v1' }],
      allowed: [
        { skillId: 'feynman-learning', version: 'v1' },
        { skillId: 'learning-to-learn', version: 'v1' },
      ],
      combinationRestrictions: [],
      ...overrides,
    });

    /** Real registry ids at v1, so governed success resolves against the live W1 catalog. */
    const governedFlow = (): TeachingFlowEntry[] => [
      { stage: 'lesson_introduction', instructions: 'i', skillPolicy: policy() },
      { stage: 'outcome_teaching_cards', instructions: 'c', skillPolicy: policy() },
    ];

    function governedContext(flow: TeachingFlowEntry[] = governedFlow()) {
      return {
        ...kafuoContext(),
        teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
        teachingFlow: flow,
      };
    }

    async function attemptRow(attemptId: string) {
      const row = await pool.query<{
        status: string;
        error_code: string | null;
        error_retryable: boolean | null;
        version_id: string | null;
      }>(
        `SELECT status, error_code, error_retryable, version_id
           FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      return row.rows[0]!;
    }

    it('governed + policy MISSING: refuses SKILL_POLICY_REQUIRED with no Stage, Scene, or re-roll', async () => {
      const flow = governedFlow();
      // A governed request that lost a projected policy — the fail-open hole §M
      // closes. It must refuse, never silently degrade to unrestricted selection
      // or reclassify itself legacy.
      delete flow[1]!.skillPolicy;

      const attemptId = await startKafuo(governedContext(flow));
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('failed');
      expect(row.error_code).toBe('SKILL_POLICY_REQUIRED');
      expect(row.error_retryable).toBe(false);
      expect(row.version_id).toBeNull();
      // Nothing past the gate: no Scene content, no reserved Stage.
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
      const stages = await pool.query(`SELECT count(*)::int AS n FROM stage_meta`);
      expect(stages.rows[0]!.n).toBe(0);
      // Configuration faults are terminal — the run budget is not spent re-rolling.
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    });

    it('governed + unresolvable exact version: refuses SKILL_VERSION_UNRESOLVED, never substitutes', async () => {
      const flow: TeachingFlowEntry[] = [
        {
          stage: 'lesson_introduction',
          instructions: 'i',
          skillPolicy: policy({
            preferred: [{ skillId: 'feynman-learning', version: 'v99' }],
            allowed: [
              { skillId: 'feynman-learning', version: 'v99' },
              { skillId: 'learning-to-learn', version: 'v1' },
            ],
          }),
        },
        { stage: 'outcome_teaching_cards', instructions: 'c', skillPolicy: policy() },
      ];

      const attemptId = await startKafuo(governedContext(flow));
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('failed');
      expect(row.error_code).toBe('SKILL_VERSION_UNRESOLVED');
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    });

    it('governed + unknown identity: refuses SKILL_NOT_FOUND', async () => {
      const flow: TeachingFlowEntry[] = [
        {
          stage: 'lesson_introduction',
          instructions: 'i',
          skillPolicy: policy({
            preferred: [{ skillId: 'no-such-canonical-skill', version: 'v1' }],
            allowed: [
              { skillId: 'no-such-canonical-skill', version: 'v1' },
              { skillId: 'learning-to-learn', version: 'v1' },
            ],
          }),
        },
        { stage: 'outcome_teaching_cards', instructions: 'c', skillPolicy: policy() },
      ];

      const attemptId = await startKafuo(governedContext(flow));
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('failed');
      expect(row.error_code).toBe('SKILL_NOT_FOUND');
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
    });

    it('governed + complete resolvable policy: generates normally — landing is not activation', async () => {
      // W8 lands the enforcement infrastructure only; governed traffic with a
      // valid policy still generates exactly as before until W10 adds selection.
      const attemptId = await startKafuo(governedContext());
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('succeeded');
      expect(row.version_id).toMatch(/^tpv-/);
      expect(mocks.sceneGenerationReached).toHaveBeenCalledTimes(1);
    });

    it('tier B — Kafuo flow WITHOUT the marker still generates with no policy on any entry', async () => {
      // kafuoContext() defaults to tier B: contract null, FLOW carries no policy.
      // Explicitly pin that the absence of the marker keeps the legacy path open.
      const attemptId = await startKafuo(kafuoContext());
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('succeeded');
      expect(mocks.sceneGenerationReached).toHaveBeenCalledTimes(1);
      expect(kafuoContext().teachingFlow.every((entry) => entry.skillPolicy === undefined)).toBe(
        true,
      );
    });

    it('tier A — non-Kafuo legacy generation (no flow, no context) is untouched', async () => {
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const runner = await freshModules();
      const started = await startGenerationAttempt(txPool(), {
        tenantId: 'tenant-k',
        learningItem: { type: 'lesson', id: `li-a-${randomUUID()}` },
        teachingModel: { key: 'g5', version: 'g5.v1' },
        generation: { requirement: 'legacy requirement, no teaching flow' },
        actorRef: 'actor-1',
      });
      await runner.runGenerationAttempt(started.attempt.id, started.execution);

      const row = await attemptRow(started.attempt.id);
      expect(row.status).toBe('succeeded');
      expect(row.version_id).toMatch(/^tpv-/);
      expect(mocks.sceneGenerationReached).toHaveBeenCalledTimes(1);
    });
  });

  describe('teaching skills selection at the Stage-1 gate (Module 2 W10)', () => {
    /**
     * The W10 prohibitions are enforced by CODE inside `options.validateOutlines`
     * — invented identity, out-of-policy selection, unsatisfied required
     * scope/role — never by prompt wording alone (VAL-TS-001/004/005,
     * BR-TS-048/011). Preferred guides and never binds: omitting a preferred
     * Skill is legal end-to-end.
     */

    const policy = (overrides: Partial<TeachingSkillPolicy> = {}): TeachingSkillPolicy => ({
      required: [],
      preferred: [{ skillId: 'feynman-learning', version: 'v1' }],
      allowed: [
        { skillId: 'feynman-learning', version: 'v1' },
        { skillId: 'learning-to-learn', version: 'v1' },
      ],
      combinationRestrictions: [],
      ...overrides,
    });

    const governedFlow = (flowPolicy: () => TeachingSkillPolicy): TeachingFlowEntry[] => [
      { stage: 'lesson_introduction', instructions: 'i', skillPolicy: flowPolicy() },
      { stage: 'outcome_teaching_cards', instructions: 'c', skillPolicy: flowPolicy() },
    ];

    function governedContext(flow: TeachingFlowEntry[]) {
      return {
        ...kafuoContext(),
        teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
        teachingFlow: flow,
      };
    }

    async function attemptRow(attemptId: string) {
      const row = await pool.query<{
        status: string;
        error_code: string | null;
        error_retryable: boolean | null;
        version_id: string | null;
      }>(
        `SELECT status, error_code, error_retryable, version_id
           FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      return row.rows[0]!;
    }

    /** Paused (not failed) with one checkpoint diagnostic of `code` on the Skill field. */
    async function expectPausedFor(attemptId: string, code: string) {
      const row = await attemptRow(attemptId);
      expect(row).toMatchObject({
        status: 'awaiting_admin_correction',
        error_code: null,
        error_retryable: null,
      });
      const checkpoint = await checkpointOf(pool, attemptId);
      expect(checkpoint.diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
      expect(
        checkpoint.diagnostics.every((diagnostic) => diagnostic.field === 'teachingSkills'),
      ).toBe(true);
    }

    /** A run whose outlines carry the `teachingSkills` selections the test dictates. */
    function mockGenerateWithSelections(
      selections: Array<
        | {
            classification?: string;
            primary?: { skillId: string; version: string };
            supporting?: Array<{ skillId: string; version: string }>;
          }
        | undefined
      >,
    ) {
      mocks.generateClassroom.mockImplementation(async (_execution, options) => {
        const outlines = FLOW.map((_, index) => ({
          ...flowOutline(index + 1, index),
          ...(selections[index] ? { teachingSkills: selections[index] } : {}),
        }));
        await outlineGates(options, outlines);
        mocks.sceneGenerationReached();
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'Generated',
          createdAt: 1,
          updatedAt: 1,
        }));
        const scenes = FLOW.map((_, index) => flowScene(index + 1, index));
        scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
        mocks.persistedOutlines.push(outlines as never);
        await options.persistence.persist(
          {
            id: reserved.id,
            stage: reserved.stage,
            scenes: scenes as never,
            outlines: outlines as never,
          },
          options.baseUrl,
        );
        return {
          id: reserved.id,
          url: '',
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: outlines as never,
          scenesCount: scenes.length,
          createdAt: new Date().toISOString(),
        };
      });
    }

    it('governed + out-of-policy selection: pauses on SKILL_ASSIGNMENT_INVALID with no Stage, Scene, or re-roll', async () => {
      // lecture-style resolves in the live catalog but is not in the position's
      // permitted set — the unrestricted catalog is never a fallback (BR-TS-048).
      mockGenerateWithSelections([
        {
          classification: 'instructional',
          primary: { skillId: 'lecture-style', version: 'v1' },
        },
        undefined,
      ]);

      const attemptId = await startKafuo(governedContext(governedFlow(() => policy())));
      const row = await attemptRow(attemptId);

      // A Skill SELECTION is the model's answer, not authority data: since the
      // admin-correction plan (§2.4) it pauses for a person instead of failing.
      await expectPausedFor(attemptId, 'SKILL_ASSIGNMENT_INVALID');
      expect(row.version_id).toBeNull();
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
      const stages = await pool.query(`SELECT count(*)::int AS n FROM stage_meta`);
      expect(stages.rows[0]!.n).toBe(0);
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    });

    it('governed + invented identity: pauses on SKILL_NOT_FOUND from the selection itself', async () => {
      mockGenerateWithSelections([
        undefined,
        {
          classification: 'instructional',
          primary: { skillId: 'made-up-pedagogy', version: 'v1' },
        },
      ]);

      const attemptId = await startKafuo(governedContext(governedFlow(() => policy())));
      const row = await attemptRow(attemptId);

      expect(row.version_id).toBeNull();
      await expectPausedFor(attemptId, 'SKILL_NOT_FOUND');
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
    });

    it('governed + unresolvable exact version on a selection: pauses on SKILL_VERSION_UNRESOLVED, never substitutes', async () => {
      mockGenerateWithSelections([
        undefined,
        {
          classification: 'instructional',
          primary: { skillId: 'feynman-learning', version: 'v99' },
        },
      ]);

      const attemptId = await startKafuo(governedContext(governedFlow(() => policy())));
      const row = await attemptRow(attemptId);

      expect(row.version_id).toBeNull();
      await expectPausedFor(attemptId, 'SKILL_VERSION_UNRESOLVED');
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
    });

    it('governed + required scope/role ignored: pauses on SKILL_REQUIREMENT_UNSATISFIED', async () => {
      // Position 1 requires feynman as primary somewhere in the position; the
      // only selection there is learning-to-learn as primary — permitted, but
      // the required rule is unsatisfied (VAL-TS-005: preferred-legal is not
      // required-satisfied).
      mockGenerateWithSelections([
        undefined,
        {
          classification: 'instructional',
          primary: { skillId: 'learning-to-learn', version: 'v1' },
        },
      ]);

      const attemptId = await startKafuo(
        governedContext(
          governedFlow(() =>
            policy({
              required: [
                {
                  skill: { skillId: 'feynman-learning', version: 'v1' },
                  scope: 'flow_position',
                  role: 'primary',
                },
              ],
            }),
          ),
        ),
      );
      const row = await attemptRow(attemptId);

      expect(row.version_id).toBeNull();
      await expectPausedFor(attemptId, 'SKILL_REQUIREMENT_UNSATISFIED');
      expect(mocks.sceneGenerationReached).not.toHaveBeenCalled();
    });

    it('governed + legal selection with the preferred Skill OMITTED: generates and persists the carriers', async () => {
      // BR-TS-011 pinned end-to-end: preferred guides, it does not bind. The
      // PRIMARY selection at every position is a permitted Skill that is NOT
      // the preferred one, the one required rule (supporting, scoped to
      // position 1 only) is satisfied there, and the run succeeds with the
      // selections on the persisted outlines.
      mockGenerateWithSelections([
        {
          classification: 'instructional',
          primary: { skillId: 'learning-to-learn', version: 'v1' },
        },
        {
          classification: 'instructional',
          primary: { skillId: 'learning-to-learn', version: 'v1' },
          supporting: [{ skillId: 'feynman-learning', version: 'v1' }],
        },
      ]);

      const flow: TeachingFlowEntry[] = [
        { stage: 'lesson_introduction', instructions: 'i', skillPolicy: policy() },
        {
          stage: 'outcome_teaching_cards',
          instructions: 'c',
          skillPolicy: policy({
            required: [
              {
                skill: { skillId: 'feynman-learning', version: 'v1' },
                scope: 'flow_position',
                role: 'supporting',
              },
            ],
          }),
        },
      ];

      const attemptId = await startKafuo(governedContext(flow));
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('succeeded');
      expect(row.version_id).toMatch(/^tpv-/);
      expect(mocks.sceneGenerationReached).toHaveBeenCalledTimes(1);
      const persisted = mocks.persistedOutlines[0] as Array<{
        teachingSkills?: { primary?: { skillId: string } };
      }>;
      expect(persisted?.[1]?.teachingSkills?.primary?.skillId).toBe('learning-to-learn');
    });

    it('tier B — selections without governance pass through untouched (no marker, no gate)', async () => {
      // Without the marker the assembled validator never runs: a tier-B run
      // carrying outline selections is legacy behavior, byte-for-byte.
      mockGenerateWithSelections([
        { classification: 'instructional', primary: { skillId: 'lecture-style', version: 'v1' } },
        undefined,
      ]);

      const attemptId = await startKafuo(kafuoContext());
      const row = await attemptRow(attemptId);

      expect(row.status).toBe('succeeded');
      expect(mocks.sceneGenerationReached).toHaveBeenCalledTimes(1);
    });
  });

  describe('Module 3/4 W2 — governed failure codes bind nothing', () => {
    /**
     * Level A (tests/server/classroom-generation-governed-failures.test.ts)
     * proves the REAL pipeline throws these codes under real model failure.
     * This level proves what the runner does with them: compensate every run,
     * re-roll within the bounded budget for the retryable pair, fail the
     * attempt with the code itself, and leave the version's bound Stage
     * untouched.
     */
    async function startFailingRegeneration(
      code:
        | 'GOVERNED_ACTION_GENERATION_FAILED'
        | 'GOVERNED_SCENE_GENERATION_FAILED'
        | 'GOVERNED_FLOW_CONTEXT_UNRESOLVED'
        | 'SPEECH_REGISTER_NONCOMPLIANT',
    ) {
      // First: a valid initial generation binds version 1.
      const attemptId = await startKafuo();
      const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');
      const first = (await readAttemptById(qp(), attemptId))!;
      const versionId = first.versionId!;
      const stageBefore = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!
        .currentStageId;

      // Then: a regeneration whose governed run reserves a Stage, writes
      // media, and refuses with the code under test.
      mocks.generateClassroom.mockReset();
      const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
      mocks.generateClassroom.mockImplementation(async (_execution, options) => {
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'G',
          createdAt: 1,
          updatedAt: 1,
        }));
        await fs.mkdir(path.join(tmp, reserved.id, 'media'), { recursive: true });
        await fs.writeFile(path.join(tmp, reserved.id, 'media', 'x.png'), PNG);
        throw new TeachingPackageError(code, `injected ${code} refusal`);
      });
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const runner = await freshModules();
      const regeneration = await startGenerationAttempt(txPool(), {
        tenantId: 'tenant-k',
        learningItem: first.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        generation: { requirement: 'again', teachingFlow: FLOW },
        versionId,
        actorRef: 'actor-2',
        requestId: `kafuo-w2-${randomUUID()}`,
        requestDigest: 'c'.repeat(64),
        teachingFlow: FLOW,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      await runner.runGenerationAttempt(regeneration.attempt.id, regeneration.execution, {
        ...kafuoContext(),
        aggregate: { tenantId: 'tenant-k', learningItem: first.learningItem },
        versionId,
      });
      return { versionId, stageBefore, attemptId: regeneration.attempt.id };
    }

    it.each([
      ['GOVERNED_ACTION_GENERATION_FAILED', true],
      ['GOVERNED_SCENE_GENERATION_FAILED', true],
    ] as const)(
      '%s: attempt fails with its own code, compensates the run, keeps the bound Stage',
      async (code, _retryable) => {
        const { versionId, stageBefore, attemptId } = await startFailingRegeneration(code);
        const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');

        const version = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!;
        const failed = (await readAttemptById(qp(), attemptId))!;
        expect(failed.status).toBe('failed');
        expect(failed.errorCode).toBe(code);
        expect(failed.generationRuns).toBe(1);
        // Nothing new was bound: the version still points at the Stage the
        // valid initial generation bound.
        expect(version.currentStageId).toBe(stageBefore);
        // compensateRun ran on every failed run — no live stage survived
        // beyond the original binding...
        const live = await pool.query(
          `SELECT COUNT(*)::int AS n FROM stage_meta WHERE deleted_at IS NULL`,
        );
        expect((live.rows[0] as { n: number }).n).toBe(1);
        // ...and every failed run's media directory was removed.
        const entries = await fs.readdir(tmp);
        expect(entries).toHaveLength(0);
      },
    );

    it('GOVERNED_FLOW_CONTEXT_UNRESOLVED stays NON-retryable: one run, then the attempt fails', async () => {
      const { versionId, stageBefore, attemptId } = await startFailingRegeneration(
        'GOVERNED_FLOW_CONTEXT_UNRESOLVED',
      );
      const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');

      const version = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!;
      const failed = (await readAttemptById(qp(), attemptId))!;
      expect(failed.status).toBe('failed');
      expect(failed.errorCode).toBe('GOVERNED_FLOW_CONTEXT_UNRESOLVED');
      // An unresolvable authoritative context is a bad request: exactly one
      // run was spent, never re-rolled open.
      expect(failed.generationRuns).toBe(1);
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
      expect(version.currentStageId).toBe(stageBefore);
    });
  });

  describe('spoken-language register policy failures stay scene-scoped', () => {
    it('SPEECH_REGISTER_NONCOMPLIANT is NON-retryable at the attempt level: one run, no package re-roll', async () => {
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const attemptId = await startKafuo();
      const first = (await readAttemptById(qp(), attemptId))!;
      mocks.generateClassroom.mockReset();
      const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
      mocks.generateClassroom.mockImplementation(async () => {
        throw new TeachingPackageError(
          'SPEECH_REGISTER_NONCOMPLIANT',
          'scene narration still breaks the saudi-white-spoken register policy after 3 attempts',
        );
      });
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const generationRunner = await freshModules();
      const regeneration = await startGenerationAttempt(txPool(), {
        tenantId: 'tenant-k',
        learningItem: first.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        generation: { requirement: 'again', teachingFlow: FLOW },
        versionId: first.versionId!,
        actorRef: 'actor-2',
        requestId: `kafuo-register-${randomUUID()}`,
        requestDigest: 'd'.repeat(64),
        teachingFlow: FLOW,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      await generationRunner.runGenerationAttempt(regeneration.attempt.id, regeneration.execution, {
        ...kafuoContext(),
        aggregate: { tenantId: 'tenant-k', learningItem: first.learningItem },
        versionId: first.versionId!,
      });
      const failed = (await readAttemptById(qp(), regeneration.attempt.id))!;
      expect(failed.status).toBe('failed');
      expect(failed.errorCode).toBe('SPEECH_REGISTER_NONCOMPLIANT');
      // The scene already spent its bounded re-rolls; the package is never regenerated.
      expect(failed.generationRuns).toBe(1);
      expect(mocks.generateClassroom).toHaveBeenCalledTimes(1);
    });
  });

  describe('Module 3/4 W3 — the canonical Action generation gate', () => {
    const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

    /**
     * Scenes that pass exact-flow and carry the given actions on scene 1.
     * `scene1Type` picks the carrier: the write barrier's lenient unknown-type
     * path applies to interactive scenes (slide/quiz scenes validate Actions
     * through the strict DSL branch), while reference cases want a real slide
     * canvas to resolve against.
     */
    function scenesWithActions(
      actions: unknown[],
      scene1Type: 'slide' | 'interactive' = 'interactive',
    ): AppScene[] {
      const scenes = FLOW.map((_, index) => flowScene(index + 1, index));
      const first = scenes[0]!;
      (first as { actions?: unknown }).actions = actions;
      if (scene1Type === 'slide') {
        (first.content as { canvas?: { elements?: unknown[] } }).canvas = {
          ...((first.content as { canvas?: object }).canvas ?? {}),
          elements: [
            {
              id: 'el-text-1',
              type: 'text',
              content: 'Body',
              left: 0,
              top: 0,
              width: 100,
              height: 10,
            },
          ],
        };
      } else {
        (first as { type?: unknown }).type = 'interactive';
        (first as { content?: unknown }).content = {
          type: 'interactive',
          url: '',
          html: '<!DOCTYPE html><html><head></head><body></body></html>',
          widgetType: 'simulation',
          widgetConfig: {},
        };
      }
      return scenes;
    }

    /**
     * Bind version 1 with a valid governed generation, then run a governed
     * REGENERATION whose mock persists `runsActions` per run (last repeats).
     * `persist` false returns the result without writing the document — for
     * payloads the write barrier itself refuses (a structurally invalid
     * canonical Action on a slide), so the GATE can still be exercised.
     */
    async function regenerateWithActions(
      runsActions: readonly (readonly unknown[])[],
      caseOptions: { scene1Type?: 'slide' | 'interactive'; persist?: boolean } = {},
    ): Promise<{ versionId: string; stageBefore: string; attemptId: string }> {
      // The governed context's flow must carry Skill Policies — the Stage-1
      // gate (requireCompleteFlowPolicies) refuses a governed attempt without
      // them. Same stage keys as FLOW so the mocked scenes cover it exactly.
      const governedW3Flow: TeachingFlowEntry[] = FLOW.map((entry) => ({
        ...entry,
        skillPolicy: {
          required: [],
          preferred: [],
          allowed: [
            { skillId: 'feynman-learning', version: 'v1' },
            { skillId: 'learning-to-learn', version: 'v1' },
          ],
          combinationRestrictions: [],
        },
      }));
      const governedContext = {
        ...kafuoContext(),
        teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
        teachingFlow: governedW3Flow,
      };
      const attemptId = await startKafuo(governedContext);
      const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');
      const first = (await readAttemptById(qp(), attemptId))!;
      const versionId = first.versionId!;
      const stageBefore = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!
        .currentStageId;

      let call = 0;
      mocks.generateClassroom.mockReset();
      mocks.generateClassroom.mockImplementation(async (_execution, options) => {
        call += 1;
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'G',
          createdAt: 1,
          updatedAt: 1,
        }));
        await fs.mkdir(path.join(tmp, reserved.id, 'media'), { recursive: true });
        await fs.writeFile(path.join(tmp, reserved.id, 'media', 'x.png'), PNG);
        const actions = [...runsActions[Math.min(call - 1, runsActions.length - 1)]!];
        const scenes = scenesWithActions(actions, caseOptions.scene1Type ?? 'interactive');
        scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
        const outlines = FLOW.map((_, index) => flowOutline(index + 1, index));
        if (caseOptions.persist !== false) {
          await options.persistence.persist(
            {
              id: reserved.id,
              stage: reserved.stage,
              scenes: scenes as never,
              outlines: outlines as never,
            },
            options.baseUrl,
          );
        }
        return {
          id: reserved.id,
          url: '',
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: outlines as never,
          scenesCount: scenes.length,
          createdAt: new Date().toISOString(),
        };
      });
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const runner = await freshModules();
      const regeneration = await startGenerationAttempt(txPool(), {
        tenantId: 'tenant-k',
        learningItem: first.learningItem,
        teachingModel: { key: 'g5', version: 'g5.v1' },
        generation: { requirement: 'again', teachingFlow: FLOW },
        versionId,
        actorRef: 'actor-2',
        requestId: `kafuo-w3-${randomUUID()}`,
        requestDigest: 'd'.repeat(64),
        teachingFlow: FLOW,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      await runner.runGenerationAttempt(regeneration.attempt.id, regeneration.execution, {
        ...governedContext,
        aggregate: { tenantId: 'tenant-k', learningItem: first.learningItem },
        versionId,
      });
      return { versionId, stageBefore, attemptId: regeneration.attempt.id };
    }

    it.each([
      [
        'an unknown Action type',
        [{ id: 'a-unknown', type: 'legacy_teleport' }],
        'ACTION_TYPE_UNKNOWN',
        // The write barrier's lenient unknown-type path is the interactive
        // branch — the persisted artifact reaches the gate for real.
        { scene1Type: 'interactive' as const },
      ],
      [
        'a structurally invalid canonical Action',
        [{ id: 'a-speech', type: 'speech' }],
        'ACTION_STRUCTURE_INVALID',
        // The write barrier refuses this payload on ANY scene kind (known
        // types run the DSL variant validation everywhere), so the run is
        // returned without persisting — the GATE is still what classifies it.
        { persist: false },
      ],
      [
        'a broken laser.elementId',
        [{ id: 'a-laser', type: 'laser', elementId: 'el-missing' }],
        'ACTION_REFERENCE_INVALID',
        // A variant-valid reference failure persists fine; the gate catches
        // what the barrier was never meant to.
        { scene1Type: 'slide' as const },
      ],
    ] as const)(
      'governed regeneration persisting %s fails the attempt, binds nothing, compensates',
      async (_label, actions, code, caseOptions) => {
        const { versionId, stageBefore, attemptId } = await regenerateWithActions(
          [actions],
          caseOptions,
        );
        const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');

        const failed = (await readAttemptById(qp(), attemptId))!;
        expect(failed.status).toBe('failed');
        expect(failed.errorCode).toBe(code);
        expect(failed.generationRuns).toBe(1);
        // Nothing new bound: the version still points at the valid Stage.
        const version = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!;
        expect(version.currentStageId).toBe(stageBefore);
        // compensateRun ran on every failed run — no live stage beyond the
        // original binding, and no media directory survived.
        const live = await pool.query(
          `SELECT COUNT(*)::int AS n FROM stage_meta WHERE deleted_at IS NULL`,
        );
        expect((live.rows[0] as { n: number }).n).toBe(1);
        expect(await fs.readdir(tmp)).toHaveLength(0);
      },
    );

    it('does not replay the classroom when a later hypothetical Action answer would be valid', async () => {
      const { versionId, stageBefore, attemptId } = await regenerateWithActions([
        [{ id: 'a-unknown', type: 'legacy_teleport' }],
        [{ id: 'a-ok', type: 'speech', text: 'Canonical.' }],
      ]);
      const { readAttemptById, readVersion } = await import('@/lib/persistence/teaching-package');

      const failed = (await readAttemptById(qp(), attemptId))!;
      expect(failed.status).toBe('failed');
      expect(failed.generationRuns).toBe(1);
      const version = (await readVersion(qp(), versionId, { tenantId: 'tenant-k' }))!;
      expect(version.currentStageId).toBe(stageBefore);
    });

    it('the legacy (non-Kafuo) binding path gained no gate', async () => {
      // Source pin: exactly ONE validateSceneActionStructure call site exists,
      // inside runKafuoAttempt — the legacy branch below runGenerationAttempt
      // never validates.
      const source = readFileSync(
        path.join(repoRoot, 'lib/server/teaching-package/generation-runner.ts'),
        'utf-8',
      );
      const callMatches = source.match(/validateSceneActionStructure\(/g) ?? [];
      expect(callMatches).toHaveLength(1);
      const splitAt = source.indexOf('export function runGenerationAttempt');
      const [kafuoHalf, legacyHalf] = [source.slice(0, splitAt), source.slice(splitAt)];
      expect(kafuoHalf).toContain('validateSceneActionStructure(');
      expect(legacyHalf).not.toContain('validateSceneActionStructure');
    });
  });

  describe('Kafuo R1 P4 — generation on the subject route', () => {
    const POLICY_CALLS = () =>
      mocks.resolveModel.mock.calls.map((call) => call[0] as Record<string, unknown>);

    async function snapshotOf(attemptId: string) {
      const raw = await pool.query<{
        input_snapshot: Record<string, unknown>;
        subject_code: string | null;
      }>(
        `SELECT input_snapshot, subject_code FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      return raw.rows[0]!;
    }

    it('resolves the subject policy ONCE before Layer A, records it on the attempt, and hands generation the policy + attribution', async () => {
      const attemptId = await startKafuo();
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      expect((await readAttemptById(qp(), attemptId))!.status).toBe('succeeded');

      // Exactly the policy pair, with NO stage: the stage route can never win.
      expect(POLICY_CALLS()).toEqual([
        { modelString: 'openai:gpt-6-luna' },
        { modelString: 'qwen:qwen3.7-flash' },
      ]);
      expect(POLICY_CALLS().some((call) => 'stage' in call)).toBe(false);

      // Snapshot: the route, not `resolvedLlmModel`; first-class subject_code.
      const row = await snapshotOf(attemptId);
      expect(row.subject_code).toBe('MATH');
      expect(row.input_snapshot).toMatchObject({
        subjectCode: 'MATH',
        policyVersion: 'r1-2026-09',
        primaryModel: 'openai:gpt-6-luna',
        fallbackModel: 'qwen:qwen3.7-flash',
      });
      expect(row.input_snapshot.resolvedLlmModel).toBeUndefined();
      // A table route freezes no configured route (teaching-generation-model plan D-10).
      expect(row.input_snapshot).not.toHaveProperty('generationRoute');

      // Execution input: the policy value + ledger attribution for run 1.
      const execution = mocks.generateClassroom.mock.calls[0]![0];
      expect(execution.modelPolicy).toMatchObject({
        subjectCode: 'MATH',
        primary: { role: 'primary', modelString: 'openai:gpt-6-luna' },
        fallback: { role: 'fallback', modelString: 'qwen:qwen3.7-flash' },
      });
      expect(execution.attribution).toEqual({
        tenantId: 'tenant-k',
        generationAttemptId: attemptId,
        generationRun: 1,
        learningItemType: 'lesson',
        learningItemId: expect.stringMatching(/^li-k-/),
      });
    });

    it('resolves the policy once per attempt and attributes the single full run', async () => {
      let call = 0;
      mocks.generateClassroom.mockImplementation(async (_execution, options) => {
        call += 1;
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'G',
          createdAt: 1,
          updatedAt: 1,
        }));
        const indices = call === 1 ? [0] : [0, 1];
        const scenes = indices.map((flowIndex, index) => flowScene(index + 1, flowIndex));
        scenes.forEach((scene) => ((scene as { stageId?: string }).stageId = reserved.id));
        const outlines = indices.map((flowIndex, index) => flowOutline(index + 1, flowIndex));
        await options.persistence.persist(
          {
            id: reserved.id,
            stage: reserved.stage,
            scenes: scenes as never,
            outlines: outlines as never,
          },
          options.baseUrl,
        );
        return {
          id: reserved.id,
          url: '',
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: outlines as never,
          scenesCount: scenes.length,
          createdAt: new Date().toISOString(),
        };
      });
      const attemptId = await startKafuo();
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      expect((await readAttemptById(qp(), attemptId))!.generationRuns).toBe(1);
      expect(POLICY_CALLS()).toHaveLength(2);
      const runs = mocks.generateClassroom.mock.calls.map((c) => c[0].attribution.generationRun);
      expect(runs).toEqual([1]);
    });

    it.each([
      ['a null code (unrouted master subject)', null],
      ['a code outside the policy table', 'FRENCH'],
    ])(
      '%s fails the attempt with SUBJECT_ROUTE_UNAVAILABLE: no Layer A, no run, no version',
      async (_label, subjectCode) => {
        const attemptId = await startKafuo({ ...kafuoContext(), subjectCode });
        const { readAttemptById } = await import('@/lib/persistence/teaching-package');
        const after = (await readAttemptById(qp(), attemptId))!;
        expect(after.status).toBe('failed');
        expect(after.errorCode).toBe('SUBJECT_ROUTE_UNAVAILABLE');
        expect(after.errorRetryable).toBe(false);
        expect(after.versionId).toBeNull();
        expect(mocks.acquireContentResource).not.toHaveBeenCalled();
        expect(mocks.generateClassroom).not.toHaveBeenCalled();
        expect(mocks.resolveModel).not.toHaveBeenCalled();
        const versions = await pool.query(
          `SELECT COUNT(*)::int AS n FROM teaching_package_versions`,
        );
        expect((versions.rows[0] as { n: number }).n).toBe(0);
        expect((await snapshotOf(attemptId)).subject_code).toBeNull();
      },
    );

    it('a policy target the registry cannot resolve fails the attempt the same way — never DEFAULT_MODEL', async () => {
      mocks.resolveModel.mockRejectedValue(new Error('qwen: no API key configured'));
      const attemptId = await startKafuo();
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const after = (await readAttemptById(qp(), attemptId))!;
      expect(after.status).toBe('failed');
      expect(after.errorCode).toBe('SUBJECT_ROUTE_UNAVAILABLE');
      expect(mocks.acquireContentResource).not.toHaveBeenCalled();
      expect(mocks.generateClassroom).not.toHaveBeenCalled();
    });

    describe('a superadmin-configured route (teaching-generation-model plan D-10, D-11)', () => {
      const ROUTE = {
        primary: { model: 'openai:gpt-6.1-terra', thinking: 'medium' },
        fallback: { model: 'qwen:qwen4-max', thinking: 'on' },
        settingKey: 'teaching_generation.route.MATH',
      };

      it('resolves the configured pair instead of the table, hands it down, and freezes it on the attempt', async () => {
        const attemptId = await startKafuo({ ...kafuoContext(), modelRoute: ROUTE });
        const { readAttemptById, readRetainedVersionContext } =
          await import('@/lib/persistence/teaching-package');
        const attempt = (await readAttemptById(qp(), attemptId))!;
        expect(attempt.status).toBe('succeeded');

        // Exactly the configured pair, still with NO stage.
        expect(POLICY_CALLS()).toEqual([
          { modelString: 'openai:gpt-6.1-terra' },
          { modelString: 'qwen:qwen4-max' },
        ]);

        const execution = mocks.generateClassroom.mock.calls[0]![0];
        expect(execution.modelPolicy).toMatchObject({
          subjectCode: 'MATH',
          policyVersion: 'configured-2026-11',
          primary: {
            modelString: 'openai:gpt-6.1-terra',
            thinking: { mode: 'enabled', effort: 'medium' },
            thinkingLabel: 'medium',
          },
          fallback: {
            modelString: 'qwen:qwen4-max',
            thinking: { mode: 'enabled' },
            thinkingLabel: 'on',
          },
        });

        // Frozen on the snapshot beside the subject route (D-10) ...
        const row = await snapshotOf(attemptId);
        expect(row.subject_code).toBe('MATH');
        expect(row.input_snapshot).toMatchObject({
          subjectCode: 'MATH',
          policyVersion: 'configured-2026-11',
          primaryModel: 'openai:gpt-6.1-terra',
          fallbackModel: 'qwen:qwen4-max',
          generationRoute: ROUTE,
        });
        // ... and it survives the read paths the later steps use (write → read).
        expect(attempt.inputSnapshot.generationRoute).toEqual(ROUTE);
        const retained = await readRetainedVersionContext(qp(), attempt.versionId!, {
          tenantId: 'tenant-k',
        });
        expect(retained?.attemptId).toBe(attemptId);
        expect(retained?.inputSnapshot.generationRoute).toEqual(ROUTE);
      });

      it('a planning route (§3c) is resolved as its own policy, handed down as planPolicy, and frozen beside the generation route', async () => {
        const PLAN = {
          primary: { model: 'anthropic:claude-opus-5-5', thinking: 'high' },
          fallback: { model: 'openai:gpt-6-luna', thinking: 'low' },
          settingKey: 'teaching_generation.plan_route.MATH',
        };
        const attemptId = await startKafuo({
          ...kafuoContext(),
          modelRoute: ROUTE,
          planRoute: PLAN,
        });
        const { readAttemptById, readRetainedVersionContext } =
          await import('@/lib/persistence/teaching-package');
        const attempt = (await readAttemptById(qp(), attemptId))!;
        expect(attempt.status).toBe('succeeded');
        expect(POLICY_CALLS()).toEqual([
          { modelString: 'openai:gpt-6.1-terra' },
          { modelString: 'qwen:qwen4-max' },
          { modelString: 'anthropic:claude-opus-5-5' },
          { modelString: 'openai:gpt-6-luna' },
        ]);
        const execution = mocks.generateClassroom.mock.calls[0]![0];
        expect(execution.modelPolicy.primary.modelString).toBe('openai:gpt-6.1-terra');
        expect(execution.planPolicy).toMatchObject({
          subjectCode: 'MATH',
          policyVersion: 'configured-2026-11',
          primary: {
            modelString: 'anthropic:claude-opus-5-5',
            thinking: { mode: 'enabled', effort: 'high' },
            thinkingLabel: 'high',
          },
          fallback: { modelString: 'openai:gpt-6-luna', thinkingLabel: 'low' },
        });
        const row = await snapshotOf(attemptId);
        expect(row.input_snapshot).toMatchObject({ generationRoute: ROUTE, planRoute: PLAN });
        expect(attempt.inputSnapshot.planRoute).toEqual(PLAN);
        const retained = await readRetainedVersionContext(qp(), attempt.versionId!, {
          tenantId: 'tenant-k',
        });
        expect(retained?.inputSnapshot.planRoute).toEqual(PLAN);
      });

      it('no planning route: no planPolicy is handed down and nothing is frozen (planning follows the generation route)', async () => {
        const attemptId = await startKafuo({ ...kafuoContext(), modelRoute: ROUTE });
        const execution = mocks.generateClassroom.mock.calls[0]![0];
        expect(execution).not.toHaveProperty('planPolicy');
        expect((await snapshotOf(attemptId)).input_snapshot).not.toHaveProperty('planRoute');
      });

      it('a planning target the registry cannot resolve fails the attempt closed, like the generation route', async () => {
        mocks.resolveModel.mockImplementation(async (params: { modelString?: string }) => {
          if (params.modelString === 'anthropic:claude-opus-5-5') {
            throw new Error('anthropic: no API key configured');
          }
          return { model: { id: 'm' }, modelInfo: { capabilities: { vision: true } } };
        });
        const attemptId = await startKafuo({
          ...kafuoContext(),
          planRoute: {
            primary: { model: 'anthropic:claude-opus-5-5', thinking: 'high' },
            fallback: { model: 'openai:gpt-6-luna', thinking: 'low' },
            settingKey: 'teaching_generation.plan_route.MATH',
          },
        });
        const { readAttemptById } = await import('@/lib/persistence/teaching-package');
        const after = (await readAttemptById(qp(), attemptId))!;
        expect(after.status).toBe('failed');
        expect(after.errorCode).toBe('SUBJECT_ROUTE_UNAVAILABLE');
        expect(mocks.generateClassroom).not.toHaveBeenCalled();
        expect((await snapshotOf(attemptId)).input_snapshot).not.toHaveProperty('planRoute');
      });

      it('a stored route of the wrong shape reads as absent with a warning, never a crash', async () => {
        const attemptId = await startKafuo({ ...kafuoContext(), modelRoute: ROUTE });
        await pool.query(
          `UPDATE teaching_package_generation_attempts
              SET input_snapshot = jsonb_set(input_snapshot, '{generationRoute}', '{"primary":"openai:gpt-6-sol"}'::jsonb)
            WHERE id = $1`,
          [attemptId],
        );
        mocks.logWarn.mockClear();
        const { readAttemptById, readRetainedVersionContext } =
          await import('@/lib/persistence/teaching-package');
        const attempt = (await readAttemptById(qp(), attemptId))!;
        expect(attempt.inputSnapshot).not.toHaveProperty('generationRoute');
        expect(attempt.inputSnapshot.subjectCode).toBe('MATH');
        const retained = await readRetainedVersionContext(qp(), attempt.versionId!, {
          tenantId: 'tenant-k',
        });
        expect(retained?.inputSnapshot).not.toHaveProperty('generationRoute');
        expect(mocks.logWarn).toHaveBeenCalledWith(
          expect.stringContaining('generationRoute is malformed'),
        );
      });

      it('a configured target the registry cannot resolve fails the attempt closed — never the table', async () => {
        mocks.resolveModel.mockImplementation(async (params: { modelString?: string }) => {
          if (params.modelString === 'openai:gpt-6.1-terra') {
            throw new Error('openai: no API key configured');
          }
          return { model: { id: 'm' }, modelInfo: { capabilities: { vision: true } } };
        });
        const attemptId = await startKafuo({ ...kafuoContext(), modelRoute: ROUTE });
        const { readAttemptById } = await import('@/lib/persistence/teaching-package');
        const after = (await readAttemptById(qp(), attemptId))!;
        expect(after.status).toBe('failed');
        expect(after.errorCode).toBe('SUBJECT_ROUTE_UNAVAILABLE');
        expect(POLICY_CALLS().map((call) => call.modelString)).not.toContain('openai:gpt-6-luna');
        expect(mocks.acquireContentResource).not.toHaveBeenCalled();
        expect(mocks.generateClassroom).not.toHaveBeenCalled();
        expect((await snapshotOf(attemptId)).input_snapshot).not.toHaveProperty('generationRoute');
      });
    });

    it('TEACHING_SUBJECT_ROUTING=off keeps today’s behaviour: stage route recorded, no policy handed down', async () => {
      vi.stubEnv('TEACHING_SUBJECT_ROUTING', 'off');
      const attemptId = await startKafuo({
        ...kafuoContext(),
        subjectCode: null,
        subjectOffering: null,
      });
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      expect((await readAttemptById(qp(), attemptId))!.status).toBe('succeeded');
      expect(POLICY_CALLS()).toEqual([{ stage: 'generate-classroom' }]);
      const row = await snapshotOf(attemptId);
      expect(row.subject_code).toBeNull();
      expect(row.input_snapshot.resolvedLlmModel).toBe('test:model');
      expect(row.input_snapshot.subjectCode).toBeUndefined();
      const execution = mocks.generateClassroom.mock.calls[0]![0];
      expect(execution.modelPolicy).toBeUndefined();
      expect(execution.attribution).toBeUndefined();
    });

    it('TEACHING_MODEL_UNAVAILABLE ends the attempt after the single full run', async () => {
      const { TeachingModelUnavailableError } = await import('@/lib/server/teaching-model/execute');
      let calls = 0;
      const valid = mocks.generateClassroom.getMockImplementation()!;
      mocks.generateClassroom.mockImplementation(async (execution, options) => {
        calls += 1;
        if (calls === 1) {
          throw new TeachingModelUnavailableError(
            'subject MATH (scene-content:slide): primary=timeout, fallback=rate_limited',
            {
              attemptIds: ['tma-1', 'tma-2'],
              outcomes: [
                { role: 'primary', outcome: 'timeout' },
                { role: 'fallback', outcome: 'rate_limited' },
              ],
              retryable: true,
            },
          );
        }
        return valid(execution, options);
      });
      const attemptId = await startKafuo();
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const after = (await readAttemptById(qp(), attemptId))!;
      expect(after.status).toBe('failed');
      expect(after.errorCode).toBe('TEACHING_MODEL_UNAVAILABLE');
      expect(after.generationRuns).toBe(1);

      // A safety refusal is not "try again later": one run, then the attempt fails.
      mocks.generateClassroom.mockImplementation(async () => {
        throw new TeachingModelUnavailableError(
          'subject MATH (scene-actions): primary=safety_refused',
          {
            attemptIds: ['tma-3'],
            outcomes: [{ role: 'primary', outcome: 'safety_refused' }],
            retryable: false,
          },
        );
      });
      const refusedId = await startKafuo();
      const refused = (await readAttemptById(qp(), refusedId))!;
      expect(refused.status).toBe('failed');
      expect(refused.errorCode).toBe('TEACHING_MODEL_UNAVAILABLE');
      expect(refused.generationRuns).toBe(1);
      expect(refused.versionId).toBeNull();
    });

    it('retains the manifest’s Content Units for a normalized attempt under the prompt’s skip rule; a PDF attempt retains none', async () => {
      mocks.acquireNormalizedContentResource.mockResolvedValue({
        text: '[[CONTENT_UNIT id=cu-1]] normalized text',
        images: [],
        normalizedImages: [],
        visionImages: [],
        visionMapping: {},
        measuredBytes: 100,
        measuredSha256: 'b'.repeat(64),
        manifest: {
          contentRevisionId: 'rev-1',
          contentUnits: [
            // Out of order on purpose: retention follows the manifest ORDER.
            {
              id: 'cu-2',
              orderIndex: 2,
              role: 'CONCEPT',
              subtype: 'definition',
              title: 'Two',
              normalizedText: 'second text',
              blocks: [],
            },
            {
              id: 'cu-1',
              orderIndex: 1,
              role: 'CONCEPT',
              normalizedText: '  first text  ',
              blocks: [],
            },
            // Figure-only: no text, a visual — skipped from the prompt AND from retention.
            {
              id: 'cu-fig',
              orderIndex: 3,
              role: 'FIGURE',
              blocks: [{ id: 'b1', associatedVisualIds: ['v1'] }],
            },
            // Non-instructional: no text — skipped.
            { id: 'cu-ref', orderIndex: 4, role: 'reference', blocks: [] },
          ],
        },
        blockCount: 1,
      });
      const attemptId = await startKafuo(normalizedKafuoContext());
      const { readAttemptById, readContentUnitsForAttempt } =
        await import('@/lib/persistence/teaching-package');
      expect((await readAttemptById(qp(), attemptId))!.status).toBe('succeeded');
      const units = await readContentUnitsForAttempt(qp(), attemptId, { tenantId: 'tenant-k' });
      expect(units.map((unit) => [unit.unitId, unit.orderIndex, unit.normalizedText])).toEqual([
        ['cu-1', 1, 'first text'],
        ['cu-2', 2, 'second text'],
      ]);
      expect(units[1]).toMatchObject({
        tenantId: 'tenant-k',
        attemptId,
        role: 'CONCEPT',
        subtype: 'definition',
        title: 'Two',
        textLength: 'second text'.length,
        contentRevisionId: 'rev-1',
      });
      // Retained rows are tenant-scoped reads.
      expect(await readContentUnitsForAttempt(qp(), attemptId, { tenantId: 'other' })).toEqual([]);

      const pdfAttemptId = await startKafuo();
      expect(
        await readContentUnitsForAttempt(qp(), pdfAttemptId, { tenantId: 'tenant-k' }),
      ).toEqual([]);
    });
  });

  describe('Kafuo Release 1 defers generated games', () => {
    /** g5.v6's positions for one objective: opener, map, objective slides, native quiz. */
    const V6_FLOW: TeachingFlowEntry[] = [
      {
        stage: 'lesson_opener',
        instructions: 'Open.',
        scenePolicy: { sceneTypes: ['slide'], cardinality: 'exactly_one' },
      },
      {
        stage: 'lesson_learning_map',
        instructions: 'Map.',
        scenePolicy: { sceneTypes: ['slide'], cardinality: 'exactly_one' },
      },
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach o1.',
        scenePolicy: { sceneTypes: ['slide'], cardinality: 'one_or_more' },
      },
      {
        stage: 'outcome_check_understanding',
        instructions: 'Check o1.',
        scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
      },
    ];
    /** g5.v5: the same positions plus the final learning game. */
    const V5_FLOW: TeachingFlowEntry[] = [
      ...V6_FLOW,
      {
        stage: 'lesson_learning_game',
        instructions: 'Play.',
        scenePolicy: {
          sceneTypes: ['interactive'],
          widgetTypes: ['game'],
          cardinality: 'exactly_one',
        },
      },
    ];

    function contextFor(flow: TeachingFlowEntry[], version: string) {
      return { ...kafuoContext(), teachingFlow: flow, teachingModel: { key: 'g5', version } };
    }

    async function startWith(context: ReturnType<typeof contextFor>) {
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const runner = await freshModules();
      const started = await startGenerationAttempt(txPool(), {
        tenantId: context.aggregate.tenantId,
        learningItem: context.aggregate.learningItem,
        teachingModel: context.teachingModel,
        generation: { requirement: 'req', teachingFlow: context.teachingFlow },
        actorRef: 'actor-1',
        requestId: `kafuo-run-${randomUUID()}`,
        requestDigest: 'a'.repeat(64),
        teachingFlow: context.teachingFlow,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      await runner.runGenerationAttempt(started.attempt.id, started.execution, context);
      return started.attempt.id;
    }

    /** A faithful game-free run over `V6_FLOW`: slides for the slide positions, a quiz for the check. */
    function mockGameFreeRun() {
      mocks.generateClassroom.mockImplementation(async (_execution, options) => {
        const outlines = V6_FLOW.map((entry, index) => ({
          id: `outline-v6-${index}`,
          type: entry.scenePolicy!.sceneTypes[0],
          title: entry.stage,
          description: '',
          keyPoints: [],
          order: index + 1,
          teachingStage: { key: entry.stage, flowIndex: index },
        }));
        await outlineGates(options, outlines);
        mocks.sceneGenerationReached();
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'Generated',
          createdAt: 1,
          updatedAt: 1,
        }));
        const scenes = V6_FLOW.map((entry, index) => {
          const slide = makeSlideScene(`scene-v6-${index}`, reserved.id, index + 1, entry.stage);
          const scene =
            entry.stage === 'outcome_check_understanding'
              ? { ...slide, type: 'quiz', content: { type: 'quiz', questions: [] } }
              : slide;
          return { ...scene, teachingStage: { key: entry.stage, flowIndex: index } } as AppScene;
        });
        await options.persistence.persist(
          {
            id: reserved.id,
            stage: reserved.stage,
            scenes: scenes as never,
            outlines: outlines as never,
          },
          options.baseUrl,
        );
        return {
          id: reserved.id,
          url: '',
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: outlines as never,
          scenesCount: scenes.length,
          createdAt: new Date().toISOString(),
        };
      });
    }

    it('generates, submits and approves a game-free g5.v6 package that keeps its native quiz', async () => {
      mockGameFreeRun();
      const attemptId = await startWith(contextFor(V6_FLOW, 'g5.v6'));
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const attempt = (await readAttemptById(qp(), attemptId))!;
      expect(attempt.status).toBe('succeeded');
      // Every Kafuo run generates with games prohibited.
      expect(mocks.generateClassroom.mock.calls[0]![0]).toMatchObject({
        prohibitedWidgetTypes: ['game'],
        teachingFlow: V6_FLOW,
      });

      const { getOwnerScopedDocumentStore } =
        await import('@/lib/server/agent-runtime/owner-scoped-documents');
      const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
      const { readVersion } = await import('@/lib/persistence/teaching-package');
      const version = (await readVersion(qp(), attempt.versionId!, { tenantId: 'tenant-k' }))!;
      const store = await getOwnerScopedDocumentStore(TEACHING_PACKAGE_STAGE_OWNER);
      const document = (await store.loadDocument(version.currentStageId))!;
      expect(document.scenes.map((scene) => scene.type)).toEqual([
        'slide',
        'slide',
        'slide',
        'quiz',
      ]);
      expect(document.scenes.some((scene) => scene.type === 'interactive')).toBe(false);

      const { submitForReview, approve } = await import('@/lib/server/teaching-package/lifecycle');
      const command = { tenantId: 'tenant-k', versionId: version.id, actorRef: 'reviewer-1' };
      expect((await submitForReview(txPool(), command)).status).toBe('in_review');
      expect((await approve(txPool(), command)).status).toBe('approved');
    });

    it('fails a game-bearing g5.v5 attempt before any acquisition or generation', async () => {
      const attemptId = await startWith(contextFor(V5_FLOW, 'g5.v5'));
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      const attempt = (await readAttemptById(qp(), attemptId))!;
      expect(attempt.status).toBe('failed');
      expect(attempt.errorCode).toBe('GAME_GENERATION_DEFERRED');
      expect(attempt.error).toContain('lesson_learning_game');
      expect(mocks.acquireContentResource).not.toHaveBeenCalled();
      expect(mocks.generateClassroom).not.toHaveBeenCalled();
    });
  });

  describe('AI package review (ai-reviewer-layer plan §4.6, Phase 2)', () => {
    const OPUS = 'anthropic:claude-opus-5-5';

    async function queuedReview(attemptId: string) {
      const rows = await pool.query(
        `SELECT id, status, version_id, stage_id, subject_code FROM teaching_package_reviews WHERE attempt_id = $1`,
        [attemptId],
      );
      return rows.rows as Array<{
        id: string;
        status: string;
        version_id: string;
        stage_id: string;
        subject_code: string;
      }>;
    }

    async function events(type: string) {
      const rows = await pool.query(
        `SELECT payload FROM teaching_package_webhook_deliveries WHERE event_type = $1 ORDER BY sequence`,
        [type],
      );
      return (rows.rows as Array<{ payload: Record<string, unknown> }>).map((r) => r.payload);
    }

    function answering(findings: Array<Record<string, unknown>>, summary = 'ملخص') {
      return vi.fn(async () => ({
        answer: { summary, findings: findings as never },
        call: { provider: 'anthropic' as const, modelString: OPUS, usage: null },
      }));
    }

    it('a Kafuo binding queues ONE review in the binding transaction and names it on generation_succeeded', async () => {
      const attemptId = await startKafuo();
      const reviews = await queuedReview(attemptId);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ status: 'queued', subject_code: 'MATH' });
      const [succeeded] = await events('teaching_package.generation_succeeded');
      expect(succeeded!.review).toEqual({ id: reviews[0]!.id, status: 'queued' });
      expect((succeeded!.version as { id: string }).id).toBe(reviews[0]!.version_id);
    });

    it('L-5: queuing a review for an attempt that already has one returns the stored id, never a new one', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const { insertQueuedReview } =
        await import('@/lib/server/teaching-package/package-review-store');
      const id = await insertQueuedReview(pool as never, {
        id: 'tpr-never-stored',
        aggregate: { tenantId: 'tenant-k', learningItem: { type: 'lesson', id: 'li-x' } },
        versionId: review!.version_id,
        attemptId,
        stageId: review!.stage_id,
        subjectCode: 'MATH',
        now: 1,
      });
      expect(id).toBe(review!.id);
      expect(await queuedReview(attemptId)).toHaveLength(1);
    });

    it('no findings → passed, one review_completed event with counts; a second run claims nothing', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([], 'لا توجد أخطاء.');
      const queries = vi.spyOn(pool, 'query');
      const done = await runPackageReview(review!.id, { pool: txPool(), callReviewer });
      expect(queries.mock.calls.some(([sql]) => sql.includes('evaluationSpend'))).toBe(false);
      expect(done).toMatchObject({ status: 'passed', provider: 'anthropic', model: OPUS });
      // The reviewer read the slides as text, and the retained book text (PDF fallback) once.
      const [request] = callReviewer.mock.calls[0] as unknown as [
        { units: Array<{ text: string }>; slides: Array<{ id: string }> },
      ];
      expect(request.units).toEqual([expect.objectContaining({ id: 'book', text: 'pdf text' })]);
      expect(request.slides.map((slide) => slide.id)).toEqual(['scene-f1', 'scene-f2']);
      const [completed] = await events('teaching_package.review_completed');
      expect(completed).toEqual({
        review: expect.objectContaining({
          id: review!.id,
          status: 'passed',
          provider: 'anthropic',
          model: OPUS,
          counts: { findings: 0, open: 0, fixed: 0 },
          openChecks: [],
          errorCode: null,
        }),
      });
      expect(await runPackageReview(review!.id, { pool: txPool(), callReviewer })).toBeNull();
      expect(callReviewer).toHaveBeenCalledTimes(1);
    });

    it('findings → needs_teacher; each open finding names why it waits; the event carries no book text', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: answering([
          {
            targetId: 'scene-f1',
            check: 'S2',
            severity: 'high',
            bookEvidence: { quote: 'BOOKQUOTEMARKER requirement', unitId: null },
            whatIsWrong: 'الناتج خطأ',
            fixNote: 'صحح الناتج إلى ١٢',
          },
          {
            targetId: '',
            check: 'S5',
            severity: 'medium',
            bookEvidence: { quote: 'تأكد', unitId: null },
            whatIsWrong: 'جزء ناقص',
            fixNote: 'أضف الجزء',
          },
        ]),
      });
      expect(done?.status).toBe('needs_teacher');
      expect(done?.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
        ['f1', 'S2', 'open', 'NOT_ATTEMPTED'],
        ['f2', 'S5', 'open', 'S5_TEACHER_ONLY'],
      ]);
      expect(done?.findings[0]).toMatchObject({ targetTitle: 'S', targetOrder: 1 });
      const [completed] = await events('teaching_package.review_completed');
      expect(completed!.review).toMatchObject({
        status: 'needs_teacher',
        counts: { findings: 2, open: 2, fixed: 0 },
        openChecks: ['S2', 'S5'],
      });
      expect(JSON.stringify(completed)).not.toContain('BOOKQUOTEMARKER');
    });

    it('reviewer unavailable (both routes failed) → unavailable + the event: the Backend gate never waits forever', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const { TeachingModelUnavailableError } = await import('@/lib/server/teaching-model/execute');
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: vi.fn(async () => {
          throw new TeachingModelUnavailableError('both failed', {
            attemptIds: [],
            outcomes: [],
            retryable: true,
          });
        }),
      });
      expect(done).toMatchObject({ status: 'unavailable', errorCode: 'REVIEWER_UNAVAILABLE' });
      const [completed] = await events('teaching_package.review_completed');
      expect(completed!.review).toMatchObject({
        status: 'unavailable',
        errorCode: 'REVIEWER_UNAVAILABLE',
      });
    });

    it('Phase 3: the fix loop runs on the stored findings; everything fixed → fixed, with its progress kept', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const fixLoop = vi.fn(async (context: { findings: Array<Record<string, unknown>> }) => ({
        findings: context.findings.map((f) => ({ ...f, status: 'fixed', teacherReason: null })),
        fixes: [{ sceneId: 'scene-f1', findingIds: ['f1'], outcome: 'fixed', code: null }],
      }));
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: answering([
          {
            targetId: 'scene-f1',
            check: 'S3',
            severity: 'high',
            bookEvidence: { quote: 'q', unitId: null },
            whatIsWrong: 'w',
            fixNote: 'n',
          },
        ]),
        fixLoop: fixLoop as never,
      });
      expect(fixLoop).toHaveBeenCalledTimes(1);
      expect(done).toMatchObject({ status: 'fixed' });
      const [completed] = await events('teaching_package.review_completed');
      expect(completed!.review).toMatchObject({
        status: 'fixed',
        counts: { findings: 1, open: 0, fixed: 1 },
        openChecks: [],
      });
    });

    it('the version moved to another Stage → unavailable VERSION_CHANGED, the reviewer is never called', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      await pool.query(
        `UPDATE teaching_package_reviews SET stage_id = 'stage-elsewhere' WHERE id = $1`,
        [review!.id],
      );
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([]);
      const done = await runPackageReview(review!.id, { pool: txPool(), callReviewer });
      expect(done).toMatchObject({ status: 'unavailable', errorCode: 'VERSION_CHANGED' });
      expect(callReviewer).not.toHaveBeenCalled();
    });

    it('a crashed worker’s review is resumed by the sweep and never pays for the first answer twice', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      // A previous worker stored the paid answer, then died holding the lease.
      await pool.query(
        `UPDATE teaching_package_reviews
            SET status = 'running', lease_owner = 'dead', lease_until = 1, run_attempts = 1,
                reviewed_at = 5, summary = 'محفوظ', provider = 'anthropic', model = $2,
                findings = $3::jsonb
          WHERE id = $1`,
        [
          review!.id,
          OPUS,
          JSON.stringify([
            {
              id: 'f1',
              targetId: 'scene-f2',
              targetTitle: 'S',
              targetOrder: 2,
              check: 'S4',
              severity: 'low',
              bookEvidence: { quote: 'q', unitId: null },
              whatIsWrong: 'w',
              fixNote: 'n',
              status: 'open',
              teacherReason: null,
            },
          ]),
        ],
      );
      const { sweepPackageReviews } = await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([]);
      // No fix loop here: this case is about the resume (the fix loop has its own file).
      const started = await sweepPackageReviews({
        pool: txPool(),
        callReviewer,
        fixLoop: undefined,
      });
      expect(started).toEqual([review!.id]);
      await vi.waitFor(async () => {
        const [row] = await queuedReview(attemptId);
        expect(row!.status).toBe('needs_teacher');
      });
      expect(callReviewer).not.toHaveBeenCalled();
    });

    /** A reviewer that answers only when the test opens its gate (one per call, in call order). */
    function gatedReviewer() {
      const gates: Array<(answer: { summary: string; findings: unknown[] }) => void> = [];
      const gateOf = new Map<string, (answer: { summary: string; findings: unknown[] }) => void>();
      const callReviewer = vi.fn(
        (request: { review: { id: string } }) =>
          new Promise((resolve) => {
            const open = (answer: { summary: string; findings: unknown[] }) =>
              resolve({
                answer,
                call: { provider: 'anthropic' as const, modelString: OPUS, usage: null },
              });
            gates.push(open);
            gateOf.set(request.review.id, open);
          }),
      );
      return {
        gates,
        gateOf,
        callReviewer: callReviewer as unknown as ReturnType<typeof answering>,
      };
    }

    async function statusOf(id: string) {
      const rows = await pool.query(
        `SELECT status, lease_owner, summary FROM teaching_package_reviews WHERE id = $1`,
        [id],
      );
      return rows.rows[0] as { status: string; lease_owner: string | null; summary: string | null };
    }

    it('D-6: the sweep runs at most 2 reviews at once; the next one starts only after one ends', async () => {
      const ids: string[] = [];
      for (let index = 0; index < 3; index += 1) {
        const [queued] = await queuedReview(await startKafuo());
        // A fixed creation order: the sweep takes the oldest first.
        await pool.query(`UPDATE teaching_package_reviews SET created_at = $2 WHERE id = $1`, [
          queued!.id,
          index + 1,
        ]);
        ids.push(queued!.id);
      }
      const { sweepPackageReviews } = await import('@/lib/server/teaching-package/package-review');
      const { gateOf, callReviewer } = gatedReviewer();
      const deps = { pool: txPool(), callReviewer, fixLoop: undefined };
      expect(await sweepPackageReviews(deps)).toEqual([ids[0], ids[1]]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(2));
      // Both slots are taken: nothing else is even listed.
      expect(await sweepPackageReviews(deps)).toEqual([]);
      gateOf.get(ids[0]!)!({ summary: 'لا توجد أخطاء.', findings: [] });
      await vi.waitFor(async () => expect((await statusOf(ids[0]!)).status).toBe('passed'));
      await vi.waitFor(async () => expect(await sweepPackageReviews(deps)).toEqual([ids[2]]));
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(3));
      // One at a time: the test database is a single connection, so two finishing
      // transactions must not interleave.
      gateOf.get(ids[1]!)!({ summary: 's', findings: [] });
      await vi.waitFor(async () => expect((await statusOf(ids[1]!)).status).toBe('passed'));
      gateOf.get(ids[2]!)!({ summary: 's', findings: [] });
      await vi.waitFor(async () => expect((await statusOf(ids[2]!)).status).toBe('passed'));
    });

    it('M-A: an eviction that lands while the lease renewal is in flight still stops the paid call', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const controller = new AbortController();
      // The renewal before the first call succeeds in the database, but the
      // sweep evicts the run while it is in flight.
      const evictingDuringRenewal = {
        query: async (text: string, params?: unknown[]) => {
          const result = await pool.query(text, params);
          if (text.includes('SET lease_until')) controller.abort();
          return result;
        },
        connect: () => pool.connect(),
      } as unknown as ConnectableQueryable;
      const callReviewer = answering([]);
      expect(
        await runPackageReview(review!.id, {
          pool: evictingDuringRenewal,
          callReviewer,
          signal: controller.signal,
        }),
      ).toBeNull();
      expect(callReviewer).not.toHaveBeenCalled();
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    it('M-A / LOW-5: an eviction during a fix-loop renewal stops the regeneration, or the TTS after it; the lease is then released', async () => {
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const { createPackageReviewFixLoop } =
        await import('@/lib/server/teaching-package/package-review-fix-loop');
      const finding = {
        targetId: 'scene-f1',
        check: 'S1',
        severity: 'high',
        bookEvidence: { quote: 'q', unitId: null },
        whatIsWrong: 'w',
        fixNote: 'n',
      };
      /** Aborts the run while its Nth lease renewal is in flight (1 = before the first call). */
      const run = async (abortOnRenewal: number) => {
        const [review] = await queuedReview(await startKafuo());
        const controller = new AbortController();
        let renewals = 0;
        const pooled = {
          query: async (text: string, params?: unknown[]) => {
            const result = await pool.query(text, params);
            if (text.includes('SET lease_until')) {
              renewals += 1;
              if (renewals === abortOnRenewal) controller.abort();
            }
            return result;
          },
          connect: () => pool.connect(),
        } as unknown as ConnectableQueryable;
        const regenerated = {
          id: 'scene-f1',
          order: 1,
          title: 'S',
          content: { type: 'slide', canvas: { elements: [] } },
          actions: [],
        };
        const regenerate = vi.fn(async () => ({
          status: 200,
          body: {
            regenerationId: 'tsr-x',
            status: 'succeeded',
            replayed: false,
            sceneId: 'scene-f1',
            scene: regenerated,
            resultSceneRev: 2,
            current: { rev: 2, scene: regenerated },
          },
        }));
        const regenerateAudio = vi.fn(async () => ({
          sceneId: 'scene-f1',
          scene: regenerated,
          rev: 3,
          generated: 1,
          missing: 0,
        }));
        const done = await runPackageReview(review!.id, {
          pool: pooled,
          signal: controller.signal,
          callReviewer: answering([finding]),
          fixLoop: createPackageReviewFixLoop({
            regenerate: regenerate as never,
            regenerateAudio: regenerateAudio as never,
          }),
        });
        return { review: review!, done, regenerate, regenerateAudio };
      };

      // The renewal right before the paid regeneration (the 2nd) is evicted.
      const beforeRegeneration = await run(2);
      expect(beforeRegeneration.done).toBeNull();
      expect(beforeRegeneration.regenerate).not.toHaveBeenCalled();
      expect(beforeRegeneration.regenerateAudio).not.toHaveBeenCalled();
      await vi.waitFor(async () =>
        expect((await statusOf(beforeRegeneration.review.id)).lease_owner).toBeNull(),
      );

      // The renewal right before the TTS (the 3rd) is evicted.
      const beforeTts = await run(3);
      expect(beforeTts.done).toBeNull();
      expect(beforeTts.regenerate).toHaveBeenCalledTimes(1);
      expect(beforeTts.regenerateAudio).not.toHaveBeenCalled();
      await vi.waitFor(async () =>
        expect((await statusOf(beforeTts.review.id)).lease_owner).toBeNull(),
      );
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    it('LOW-5: an eviction during the finalize ledger read (the 2nd check in end) finalizes nothing', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const controller = new AbortController();
      const evictingDuringFinalizeRead = {
        query: async (text: string, params?: unknown[]) => {
          const result = await pool.query(text, params);
          if (text.includes('review_id = $3')) controller.abort();
          return result;
        },
        connect: () => pool.connect(),
      } as unknown as ConnectableQueryable;
      const callReviewer = answering([]);
      expect(
        await runPackageReview(review!.id, {
          pool: evictingDuringFinalizeRead,
          signal: controller.signal,
          callReviewer,
        }),
      ).toBeNull();
      expect(callReviewer).toHaveBeenCalledTimes(1);
      // The first answer was stored before the abort; the review is not finalized.
      expect(await statusOf(review!.id)).toMatchObject({ status: 'running' });
      expect(await events('teaching_package.review_completed')).toEqual([]);
      await vi.waitFor(async () => expect((await statusOf(review!.id)).lease_owner).toBeNull());
    });

    it('L-A: an eviction that lands during the spend read skips the usage and failed-spend writes', async () => {
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const { TeachingModelUnavailableError } = await import('@/lib/server/teaching-model/execute');
      const evictingDuringSpendRead = (controller: AbortController) =>
        ({
          query: async (text: string, params?: unknown[]) => {
            const result = await pool.query(text, params);
            if (text.includes('FROM teaching_model_attempts')) controller.abort();
            return result;
          },
          connect: () => pool.connect(),
        }) as unknown as ConnectableQueryable;

      // recordUsage: the first answer is not stored.
      const [answered] = await queuedReview(await startKafuo());
      await ledgerAttempt('tma-la-1', OPUS, { input: 100, output: 10, cost: 0.01 });
      const first = new AbortController();
      const answeredCall = vi.fn(async () => ({
        answer: { summary: 'جديد', findings: [] },
        call: {
          provider: 'anthropic',
          modelString: OPUS,
          usage: null,
          attemptIds: ['tma-la-1'],
        },
      }));
      expect(
        await runPackageReview(answered!.id, {
          pool: evictingDuringSpendRead(first),
          signal: first.signal,
          callReviewer: answeredCall as never,
        }),
      ).toBeNull();
      // LOW-5: the call did run; only its write after the abort was skipped.
      expect(answeredCall).toHaveBeenCalledTimes(1);
      const kept = await pool.query(
        `SELECT summary, reviewed_at, input_tokens FROM teaching_package_reviews WHERE id = $1`,
        [answered!.id],
      );
      expect(kept.rows[0]).toMatchObject({ summary: null, reviewed_at: null, input_tokens: null });

      // recordFailedSpend: a failed call's spend is not added.
      const [failed] = await queuedReview(await startKafuo());
      await ledgerAttempt('tma-la-2', OPUS, { input: 400, output: 0, cost: 0.1 });
      const second = new AbortController();
      const failing = vi.fn(async () => {
        throw new TeachingModelUnavailableError('both failed', {
          attemptIds: ['tma-la-2'],
          outcomes: [],
          retryable: true,
        });
      });
      expect(
        await runPackageReview(failed!.id, {
          pool: evictingDuringSpendRead(second),
          signal: second.signal,
          callReviewer: failing,
        }),
      ).toBeNull();
      expect(failing).toHaveBeenCalledTimes(1);
      const spent = await pool.query(
        `SELECT status, input_tokens FROM teaching_package_reviews WHERE id = $1`,
        [failed!.id],
      );
      expect(spent.rows[0]).toMatchObject({ status: 'running', input_tokens: null });
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    it('L-D / item 5: with no revoke, an answer after the abort is dropped and the run gives its own lease up at once', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const { listClaimableReviewIds } =
        await import('@/lib/server/teaching-package/package-review-store');
      const controller = new AbortController();
      const t = Date.now();
      // The sweep's revoke never ran (or failed): only the run itself can let go.
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        workerId: 'w-evicted',
        signal: controller.signal,
        now: () => t,
        callReviewer: vi.fn(async () => {
          controller.abort();
          return {
            answer: {
              summary: 'قديم',
              findings: [
                {
                  targetId: 'scene-f1',
                  check: 'S1',
                  severity: 'high',
                  bookEvidence: { quote: 'q', unitId: null },
                  whatIsWrong: 'w',
                  fixNote: 'n',
                },
              ],
            },
            call: { provider: 'anthropic', modelString: OPUS, usage: null },
          };
        }) as never,
      });
      expect(done).toBeNull();
      await vi.waitFor(async () => expect((await statusOf(review!.id)).lease_owner).toBeNull());
      expect(await statusOf(review!.id)).toMatchObject({ status: 'running', summary: null });
      // Claimable at once, not 40 minutes later.
      expect(await listClaimableReviewIds(pool as never, t)).toEqual([review!.id]);
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    it('HIGH-1: a run stalled BEFORE its first call whose lease moved on never pays and writes nothing', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      let release!: () => void;
      const stalled = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The reads before the call hang (no pool timeout) …
      const loadScenes = vi.fn(async () => {
        await stalled;
        return [
          {
            id: 'scene-f1',
            order: 1,
            title: 'S',
            content: { type: 'slide', canvas: { elements: [] } },
            actions: [],
          },
        ] as never;
      });
      const callReviewer = answering([]);
      const running = runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer,
        loadScenes,
        workerId: 'stale-worker',
      });
      await vi.waitFor(() => expect(loadScenes).toHaveBeenCalledTimes(1));
      // … meanwhile the lease lapsed and another worker claimed the review.
      await pool.query(
        `UPDATE teaching_package_reviews SET lease_owner = 'other-worker' WHERE id = $1`,
        [review!.id],
      );
      release();
      expect(await running).toBeNull();
      expect(callReviewer).not.toHaveBeenCalled();
      expect(await statusOf(review!.id)).toMatchObject({
        status: 'running',
        lease_owner: 'other-worker',
        summary: null,
      });
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    it('L-10: a run that stops keeping its lease is evicted and resumed; the stale run writes nothing', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { sweepPackageReviews, REVIEW_LEASE_MS } =
        await import('@/lib/server/teaching-package/package-review');
      let t = Date.now();
      const { gates, callReviewer } = gatedReviewer();
      const deps = { pool: txPool(), callReviewer, fixLoop: undefined, now: () => t };
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(1));
      const firstOwner = (await statusOf(review!.id)).lease_owner;
      // Inside the lease: the run is alive, nothing is started twice.
      t += REVIEW_LEASE_MS - 1_000;
      expect(await sweepPackageReviews(deps)).toEqual([]);
      // A whole lease without a renewal: hung → evicted → resumed under a new owner.
      t += 2_000;
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(2));
      // HIGH-1 (c): the evicted run's reviewer call is aborted; the new run's is not.
      const signals = callReviewer.mock.calls.map(
        (args) => (args as unknown as [{ signal?: AbortSignal }])[0].signal,
      );
      expect(signals[0]?.aborted).toBe(true);
      expect(signals[1]?.aborted).toBe(false);
      const secondOwner = (await statusOf(review!.id)).lease_owner;
      expect(secondOwner).not.toBeNull();
      expect(secondOwner).not.toBe(firstOwner);
      // The stale run wakes up with an answer: every write is refused by the lease guard.
      gates[0]!({
        summary: 'قديم',
        findings: [
          {
            targetId: 'scene-f1',
            check: 'S1',
            severity: 'high',
            bookEvidence: { quote: 'q', unitId: null },
            whatIsWrong: 'w',
            fixNote: 'n',
          },
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await statusOf(review!.id)).toMatchObject({
        status: 'running',
        lease_owner: secondOwner,
        summary: null,
      });
      gates[1]!({ summary: 'جديد', findings: [] });
      await vi.waitFor(async () => expect((await statusOf(review!.id)).status).toBe('passed'));
      expect((await statusOf(review!.id)).summary).toBe('جديد');
      expect(await events('teaching_package.review_completed')).toHaveLength(1);
    });

    it('HIGH-1: eviction revokes the lease even when no run resumes the review in that sweep', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { sweepPackageReviews, REVIEW_LEASE_MS } =
        await import('@/lib/server/teaching-package/package-review');
      let t = Date.now();
      const { gates, callReviewer } = gatedReviewer();
      const deps = { pool: txPool(), callReviewer, fixLoop: undefined, now: () => t };
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(1));
      // The evicting sweep cannot list what to start (the listing query fails).
      const listingDown = {
        query: (text: string, params?: unknown[]) =>
          text.includes('FROM teaching_package_reviews') && text.includes('LIMIT')
            ? Promise.reject(new Error('listing down'))
            : pool.query(text, params),
        connect: () => pool.connect(),
      } as unknown as ConnectableQueryable;
      t += REVIEW_LEASE_MS + 1_000;
      expect(await sweepPackageReviews({ ...deps, pool: listingDown })).toEqual([]);
      // L-2: the revoke is not awaited by the sweep.
      await vi.waitFor(async () => expect((await statusOf(review!.id)).lease_owner).toBeNull());
      // The evicted run wakes up with an answer: nothing it writes lands.
      gates[0]!({
        summary: 'قديم',
        findings: [
          {
            targetId: 'scene-f1',
            check: 'S1',
            severity: 'high',
            bookEvidence: { quote: 'q', unitId: null },
            whatIsWrong: 'w',
            fixNote: 'n',
          },
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await statusOf(review!.id)).toMatchObject({
        status: 'running',
        lease_owner: null,
        summary: null,
      });
      expect(await events('teaching_package.review_completed')).toEqual([]);
      // A normal sweep then resumes the review.
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(2));
      gates[1]!({ summary: 'جديد', findings: [] });
      await vi.waitFor(async () => expect((await statusOf(review!.id)).status).toBe('passed'));
      expect(await events('teaching_package.review_completed')).toHaveLength(1);
    });

    it('L-2: a revoke that hangs never holds up the sweep', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { sweepPackageReviews, REVIEW_LEASE_MS } =
        await import('@/lib/server/teaching-package/package-review');
      let t = Date.now();
      const { callReviewer } = gatedReviewer();
      let hangRevoke = false;
      const hanging = {
        query: (text: string, params?: unknown[]) =>
          hangRevoke && text.includes('SET lease_owner = NULL')
            ? new Promise(() => {})
            : pool.query(text, params),
        connect: () => pool.connect(),
      } as unknown as ConnectableQueryable;
      const deps = { pool: hanging, callReviewer, fixLoop: undefined, now: () => t };
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(1));
      t += REVIEW_LEASE_MS + 1_000;
      hangRevoke = true;
      // The sweep returns (and resumes the review) although the revoke never settles.
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(callReviewer).toHaveBeenCalledTimes(2));
    });

    it('HIGH-1: when the revoke of an evicted lease fails, the evicted run still never renews nor finalizes', async () => {
      const [review] = await queuedReview(await startKafuo());
      const { sweepPackageReviews, REVIEW_LEASE_MS } =
        await import('@/lib/server/teaching-package/package-review');
      let t = Date.now();
      // The fix loop stalls (a long TTS, say), then tries to keep its lease.
      let release!: () => void;
      const stalled = new Promise<void>((resolve) => {
        release = resolve;
      });
      const kept: boolean[] = [];
      const fixLoop = vi.fn(
        async (context: {
          findings: Array<Record<string, unknown>>;
          heartbeat: () => Promise<boolean>;
        }) => {
          await stalled;
          kept.push(await context.heartbeat());
          return { findings: context.findings, fixes: [] };
        },
      );
      const finding = {
        targetId: 'scene-f1',
        check: 'S1',
        severity: 'high',
        bookEvidence: { quote: 'q', unitId: null },
        whatIsWrong: 'w',
        fixNote: 'n',
      };
      // The revoke and (in the evicting sweep) the listing both fail.
      let listingDown = false;
      const flaky = {
        query: (text: string, params?: unknown[]) =>
          text.includes('SET lease_owner = NULL') ||
          (listingDown && text.includes('FROM teaching_package_reviews') && text.includes('LIMIT'))
            ? Promise.reject(new Error('database blip'))
            : pool.query(text, params),
        connect: () => pool.connect(),
      } as unknown as ConnectableQueryable;
      const deps = {
        pool: flaky,
        callReviewer: answering([finding]),
        fixLoop: fixLoop as never,
        now: () => t,
      };
      expect(await sweepPackageReviews(deps)).toEqual([review!.id]);
      await vi.waitFor(() => expect(fixLoop).toHaveBeenCalledTimes(1));
      const staleOwner = (await statusOf(review!.id)).lease_owner;
      t += REVIEW_LEASE_MS + 1_000;
      listingDown = true;
      expect(await sweepPackageReviews(deps)).toEqual([]);
      listingDown = false;
      // The revoke failed: the row still names the evicted run.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await statusOf(review!.id)).lease_owner).toBe(staleOwner);
      release();
      await vi.waitFor(() => expect(kept).toEqual([false]));
      await new Promise((resolve) => setTimeout(resolve, 100));
      // Not renewed, not finalized, no event: the review is left to be resumed.
      const row = await pool.query(
        `SELECT status, lease_owner, lease_until FROM teaching_package_reviews WHERE id = $1`,
        [review!.id],
      );
      expect(row.rows[0]).toMatchObject({ status: 'running', lease_owner: staleOwner });
      expect(Number((row.rows[0] as { lease_until: number }).lease_until)).toBeLessThan(t);
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    /** One paid reviewer attempt in the ledger (the authority the row totals read). */
    async function ledgerAttempt(
      id: string,
      modelString: string,
      spend: { input: number; output: number; cost: number },
      tenantId = 'tenant-k',
      link: { reviewId?: string; generationAttemptId?: string } = {},
    ) {
      await pool.query(
        `INSERT INTO teaching_model_attempts
           (id, tenant_id, capability, subject_code, policy_version, stage, provider_id, model_id,
            model_string, role, attempt_index, accounting_status, origin, generation_attempt_id,
            worker_id, created_at, started_at, input_tokens_total, output_tokens_total, cost_usd,
            review_id)
         VALUES ($1, $8, 'package_review', 'MATH', 'reviewer-2026-11', 'package-review',
                 $2, $3, $4, 'primary', 1, 'complete', 'openmaic_runtime', $9, 'w', 1, 1,
                 $5, $6, $7, $10)`,
        [
          id,
          modelString.split(':')[0],
          modelString.split(':')[1],
          modelString,
          spend.input,
          spend.output,
          spend.cost,
          tenantId,
          link.generationAttemptId ?? 'ga-l4',
          link.reviewId ?? null,
        ],
      );
    }

    it('item 5: an aborted call that throws (like the executor) ends nothing and adds no spend', async () => {
      const [review] = await queuedReview(await startKafuo());
      await ledgerAttempt('tma-ab-1', OPUS, { input: 300, output: 0, cost: 0.05 });
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const { TeachingCallAbortedError } = await import('@/lib/server/teaching-model/execute');
      const controller = new AbortController();
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        workerId: 'w-evicted',
        signal: controller.signal,
        callReviewer: vi.fn(async () => {
          controller.abort(); // the sweep evicts the run mid-call
          throw new TeachingCallAbortedError(['tma-ab-1']);
        }),
      });
      expect(done).toBeNull();
      // Not `unavailable` / REVIEW_FAILED, no spend written (recordFailedSpend skipped), no event.
      const row = await pool.query(
        `SELECT status, error_code, input_tokens FROM teaching_package_reviews WHERE id = $1`,
        [review!.id],
      );
      expect(row.rows[0]).toMatchObject({
        status: 'running',
        error_code: null,
        input_tokens: null,
      });
      expect(await events('teaching_package.review_completed')).toEqual([]);
      await vi.waitFor(async () => expect((await statusOf(review!.id)).lease_owner).toBeNull());
    });

    it('item 5 / LOW-3: with its lease still held (failed revoke), an aborted run makes no re-review call and writes no progress', async () => {
      const [review] = await queuedReview(await startKafuo());
      await ledgerAttempt('tma-skip-first', OPUS, { input: 100, output: 10, cost: 0.01 });
      await ledgerAttempt('tma-skip-rereview', OPUS, { input: 50, output: 5, cost: 0.005 });
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const controller = new AbortController();
      let rereviewRefusal: unknown = null;
      const finding = {
        targetId: 'scene-f1',
        check: 'S1',
        severity: 'high',
        bookEvidence: { quote: 'q', unitId: null },
        whatIsWrong: 'w',
        fixNote: 'n',
      };
      const callReviewer = vi
        .fn()
        .mockResolvedValueOnce({
          answer: { summary: 's', findings: [finding] },
          call: {
            provider: 'anthropic',
            modelString: OPUS,
            usage: null,
            attemptIds: ['tma-skip-first'],
          },
        })
        .mockResolvedValueOnce({
          answer: { summary: 's', findings: [] },
          call: {
            provider: 'anthropic',
            modelString: OPUS,
            usage: null,
            attemptIds: ['tma-skip-rereview'],
          },
        });
      const fixLoop = vi.fn(
        async (context: {
          review: unknown;
          units: unknown;
          slides: unknown;
          findings: Array<Record<string, unknown>>;
          callReviewer: (request: unknown) => Promise<unknown>;
          recordProgress: (findings: unknown[], fixes: unknown[]) => Promise<void>;
        }) => {
          controller.abort(); // evicted while fixing; the revoke never landed
          // LOW-3: the re-review is refused before any paid call.
          try {
            await context.callReviewer({
              review: context.review,
              units: context.units,
              slides: context.slides,
              focusIds: new Set(['scene-f1']),
            });
          } catch (error) {
            rereviewRefusal = error;
          }
          const fixed = context.findings.map((f) => ({
            ...f,
            status: 'fixed',
            teacherReason: null,
          }));
          const fixes = [{ sceneId: 'scene-f1', findingIds: ['f1'], outcome: 'fixed', code: null }];
          await context.recordProgress(fixed, fixes);
          return { findings: fixed, fixes };
        },
      );
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        workerId: 'w-evicted',
        signal: controller.signal,
        callReviewer: callReviewer as never,
        fixLoop: fixLoop as never,
      });
      expect(done).toBeNull();
      expect(fixLoop).toHaveBeenCalledTimes(1);
      // Only the first review reached the reviewer; the re-review after the abort never did.
      expect(callReviewer).toHaveBeenCalledTimes(1);
      expect(rereviewRefusal).toMatchObject({ name: 'TeachingCallAbortedError' });
      const row = await pool.query(
        `SELECT status, input_tokens, findings, fixes FROM teaching_package_reviews WHERE id = $1`,
        [review!.id],
      );
      const stored = row.rows[0] as {
        status: string;
        input_tokens: string | number;
        findings: Array<{ status: string }>;
        fixes: unknown[];
      };
      // Only the first answer (before the abort) is on the row.
      expect(stored.status).toBe('running');
      expect(Number(stored.input_tokens)).toBe(100);
      expect(stored.findings.map((f) => f.status)).toEqual(['open']);
      expect(stored.fixes).toEqual([]);
      expect(await events('teaching_package.review_completed')).toEqual([]);
    });

    it('L-B: at the end the row totals are the ledger’s for the review id — an evicted run’s paid attempt included', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const link = { reviewId: review!.id, generationAttemptId: attemptId };
      // An evicted run paid for a call it never recorded on the row …
      await ledgerAttempt(
        'tma-lb-evicted',
        OPUS,
        { input: 500, output: 100, cost: 0.3 },
        'tenant-k',
        link,
      );
      // … the resumed run's own call …
      await ledgerAttempt(
        'tma-lb-served',
        OPUS,
        { input: 200, output: 50, cost: 0.1 },
        'tenant-k',
        link,
      );
      // … and neither another tenant's row nor another review's row counts.
      await ledgerAttempt(
        'tma-lb-foreign',
        OPUS,
        { input: 9_000, output: 9_000, cost: 9 },
        'tenant-other',
        link,
      );
      await ledgerAttempt(
        'tma-lb-other',
        OPUS,
        { input: 7_000, output: 7_000, cost: 7 },
        'tenant-k',
        {
          reviewId: 'tpr-other',
          generationAttemptId: attemptId,
        },
      );
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: vi.fn(async () => ({
          answer: { summary: 's', findings: [] },
          call: {
            provider: 'anthropic',
            modelString: OPUS,
            usage: null,
            attemptIds: ['tma-lb-served'],
          },
        })) as never,
      });
      expect(done).toMatchObject({ status: 'passed' });
      expect(done!.inputTokens).toBe(700);
      expect(done!.outputTokens).toBe(150);
      expect(done!.costUsd).toBeCloseTo(0.4, 8);
    });

    it('L-4: the row sums every paid attempt (a failed one too); provider and model stay the first review’s', async () => {
      const SOL = 'openai:gpt-6-sol';
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      // LOW-5: real ledger rows of this review (review_id set), as the executor writes them.
      const link = { reviewId: review!.id, generationAttemptId: attemptId };
      // First review: Opus answered truncated (paid), then Sol served.
      await ledgerAttempt(
        'tma-l4-opus',
        OPUS,
        { input: 1000, output: 500, cost: 0.5 },
        'tenant-k',
        link,
      );
      await ledgerAttempt(
        'tma-l4-sol',
        SOL,
        { input: 800, output: 300, cost: 0.2 },
        'tenant-k',
        link,
      );
      // The re-review was served by Opus.
      await ledgerAttempt(
        'tma-l4-rereview',
        OPUS,
        { input: 100, output: 50, cost: 0.05 },
        'tenant-k',
        link,
      );
      const finding = {
        targetId: 'scene-f1',
        check: 'S3',
        severity: 'high',
        bookEvidence: { quote: 'q', unitId: null },
        whatIsWrong: 'w',
        fixNote: 'n',
      };
      const callReviewer = vi
        .fn()
        .mockResolvedValueOnce({
          answer: { summary: 's', findings: [finding] },
          call: {
            provider: 'openai',
            modelString: SOL,
            usage: null,
            attemptIds: ['tma-l4-opus', 'tma-l4-sol'],
          },
        })
        .mockResolvedValueOnce({
          answer: { summary: 's', findings: [] },
          call: {
            provider: 'anthropic',
            modelString: OPUS,
            usage: null,
            attemptIds: ['tma-l4-rereview'],
          },
        });
      const fixLoop = vi.fn(
        async (context: {
          findings: Array<Record<string, unknown>>;
          callReviewer: (request: unknown) => Promise<unknown>;
          review: unknown;
          units: unknown;
          slides: unknown;
        }) => {
          await context.callReviewer({
            review: context.review,
            units: context.units,
            slides: context.slides,
            focusIds: new Set(['scene-f1']),
          });
          return {
            findings: context.findings.map((f) => ({ ...f, status: 'fixed', teacherReason: null })),
            fixes: [],
          };
        },
      );
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: callReviewer as never,
        fixLoop: fixLoop as never,
      });
      expect(done).toMatchObject({ status: 'fixed', provider: 'openai', model: SOL });
      expect(done!.inputTokens).toBe(1900);
      expect(done!.outputTokens).toBe(850);
      expect(done!.costUsd).toBeCloseTo(0.75, 8);
      const [completed] = await events('teaching_package.review_completed');
      expect(completed!.review).toMatchObject({ provider: 'openai', model: SOL });
    });

    it('L-4: a reviewer call that failed after paying still adds its spend to the unavailable row', async () => {
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      // LOW-5: real ledger rows of this review (review_id set), as the executor writes them.
      const link = { reviewId: review!.id, generationAttemptId: attemptId };
      await ledgerAttempt(
        'tma-l4-down-1',
        OPUS,
        { input: 400, output: 0, cost: 0.1 },
        'tenant-k',
        link,
      );
      await ledgerAttempt(
        'tma-l4-down-2',
        'openai:gpt-6-sol',
        { input: 300, output: 0, cost: 0.05 },
        'tenant-k',
        link,
      );
      // LOW-3: an attempt id of ANOTHER tenant never counts on this tenant's row.
      await ledgerAttempt(
        'tma-l4-foreign',
        OPUS,
        { input: 9_000, output: 9_000, cost: 9 },
        'tenant-other',
        link,
      );
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const { TeachingModelUnavailableError } = await import('@/lib/server/teaching-model/execute');
      const done = await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: vi.fn(async () => {
          throw new TeachingModelUnavailableError('both failed', {
            attemptIds: ['tma-l4-down-1', 'tma-l4-down-2', 'tma-l4-foreign'],
            outcomes: [],
            retryable: true,
          });
        }),
      });
      expect(done).toMatchObject({ status: 'unavailable', errorCode: 'REVIEWER_UNAVAILABLE' });
      expect(done!.inputTokens).toBe(700);
      expect(done!.costUsd).toBeCloseTo(0.15, 8);
    });

    it('a review claimed more than 3 times ends unavailable REVIEW_ATTEMPTS_EXHAUSTED without a call', async () => {
      const [review] = await queuedReview(await startKafuo());
      await pool.query(
        `UPDATE teaching_package_reviews
            SET status = 'running', lease_owner = 'dead', lease_until = 1, run_attempts = 3
          WHERE id = $1`,
        [review!.id],
      );
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([]);
      const done = await runPackageReview(review!.id, { pool: txPool(), callReviewer });
      expect(done).toMatchObject({ status: 'unavailable', errorCode: 'REVIEW_ATTEMPTS_EXHAUSTED' });
      expect(callReviewer).not.toHaveBeenCalled();
      const [completed] = await events('teaching_package.review_completed');
      expect(completed!.review).toMatchObject({ errorCode: 'REVIEW_ATTEMPTS_EXHAUSTED' });
    });

    it('the signed GET routes return the review text to the Backend, scoped to the tenant', async () => {
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'review-route-key');
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      await runPackageReview(review!.id, {
        pool: txPool(),
        callReviewer: answering([
          {
            targetId: 'scene-f1',
            check: 'S1',
            severity: 'high',
            bookEvidence: { quote: 'نص الكتاب', unitId: null },
            whatIsWrong: 'يخالف الكتاب',
            fixNote: 'التزم بنص الكتاب',
          },
        ]),
      });
      const { NextRequest } = await import('next/server');
      const one = await import('@/app/api/teaching-packages/[id]/reviews/[reviewId]/route');
      const list = await import('@/app/api/teaching-packages/[id]/reviews/route');
      const auth = { headers: { authorization: 'Bearer review-route-key' } };
      const base = `http://localhost/api/teaching-packages/${review!.version_id}/reviews`;
      const ok = await one.GET(new NextRequest(`${base}/${review!.id}?tenantId=tenant-k`, auth), {
        params: Promise.resolve({ id: review!.version_id, reviewId: review!.id }),
      });
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as { review: Record<string, unknown> };
      expect(body.review).toMatchObject({
        id: review!.id,
        status: 'needs_teacher',
        summary: 'ملخص',
        bookTruncated: false,
        counts: { findings: 1, open: 1, fixed: 0 },
        findings: [
          expect.objectContaining({
            check: 'S1',
            bookEvidence: { quote: 'نص الكتاب', unitId: null },
          }),
        ],
      });
      const other = await one.GET(
        new NextRequest(`${base}/${review!.id}?tenantId=tenant-other`, auth),
        {
          params: Promise.resolve({ id: review!.version_id, reviewId: review!.id }),
        },
      );
      expect(other.status).toBe(404);
      const unsigned = await one.GET(new NextRequest(`${base}/${review!.id}?tenantId=tenant-k`), {
        params: Promise.resolve({ id: review!.version_id, reviewId: review!.id }),
      });
      expect(unsigned.status).toBe(401);
      const listed = await list.GET(new NextRequest(`${base}?tenantId=tenant-k`, auth), {
        params: Promise.resolve({ id: review!.version_id }),
      });
      expect(((await listed.json()) as { reviews: unknown[] }).reviews).toHaveLength(1);
    });

    it('D-8: a book cut to fit the review is recorded (bookTruncated) on the row, the GET and the list, and the reviewer is told', async () => {
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'review-route-key');
      const attemptId = await startKafuo();
      const [review] = await queuedReview(attemptId);
      await pool.query(
        `UPDATE teaching_package_source_contexts SET text = repeat('ك', 120001) WHERE attempt_id = $1`,
        [attemptId],
      );
      const { runPackageReview, callPackageReviewer } =
        await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([]);
      const done = await runPackageReview(review!.id, { pool: txPool(), callReviewer });
      expect(done).toMatchObject({ status: 'passed', bookTruncated: true });
      const [request] = callReviewer.mock.calls[0] as unknown as [{ bookTruncated?: boolean }];
      expect(request.bookTruncated).toBe(true);
      const row = await pool.query(
        `SELECT book_truncated FROM teaching_package_reviews WHERE id = $1`,
        [review!.id],
      );
      expect((row.rows[0] as { book_truncated: boolean }).book_truncated).toBe(true);
      // The production call puts the one sentence in the book block it sends.
      const { BOOK_TRUNCATED_NOTE } =
        await import('@/lib/server/teaching-package/package-review-prompt');
      const reviewerCall = await import('@/lib/server/teaching-model/reviewer-call');
      const run = vi.spyOn(reviewerCall, 'runReviewerCall').mockResolvedValue({
        parsed: { summary: 's', findings: [] },
        provider: 'anthropic',
        modelString: OPUS,
        attemptIds: [],
        usage: null,
        switched: null,
      });
      const controller = new AbortController();
      await callPackageReviewer({
        review: done!,
        units: [{ id: 'book', title: null, role: null, text: 'x' }],
        slides: [],
        bookTruncated: true,
        signal: controller.signal,
        pool: txPool(),
      });
      expect(run.mock.calls[0]![0].stablePrompt).toContain(BOOK_TRUNCATED_NOTE);
      // L-5: the run's abort signal reaches the reviewer call (eviction stops it).
      expect(run.mock.calls[0]![0].signal).toBe(controller.signal);
      run.mockRestore();
      const { NextRequest } = await import('next/server');
      const one = await import('@/app/api/teaching-packages/[id]/reviews/[reviewId]/route');
      const list = await import('@/app/api/teaching-packages/[id]/reviews/route');
      const auth = { headers: { authorization: 'Bearer review-route-key' } };
      const base = `http://localhost/api/teaching-packages/${review!.version_id}/reviews`;
      const ok = await one.GET(new NextRequest(`${base}/${review!.id}?tenantId=tenant-k`, auth), {
        params: Promise.resolve({ id: review!.version_id, reviewId: review!.id }),
      });
      expect(
        ((await ok.json()) as { review: { bookTruncated: boolean } }).review.bookTruncated,
      ).toBe(true);
      const listed = await list.GET(new NextRequest(`${base}?tenantId=tenant-k`, auth), {
        params: Promise.resolve({ id: review!.version_id }),
      });
      expect(
        ((await listed.json()) as { reviews: Array<{ bookTruncated: boolean }> }).reviews[0]!
          .bookTruncated,
      ).toBe(true);
    });
  });

  describe('Regenerate only the flagged slides (owner, 15 Nov 2026)', () => {
    const OPUS = 'anthropic:claude-opus-5-5';
    const S2_ON_F1 = {
      targetId: 'scene-f1',
      check: 'S2',
      severity: 'high',
      bookEvidence: { quote: 'q', unitId: null },
      whatIsWrong: 'الناتج خطأ',
      fixNote: 'صحح الناتج إلى ١٢',
    };
    const S5_MISSING = {
      targetId: '',
      check: 'S5',
      severity: 'medium',
      bookEvidence: { quote: 'تأكد', unitId: null },
      whatIsWrong: 'جزء ناقص',
      fixNote: 'أضف الجزء',
    };

    function answering(findings: Array<Record<string, unknown>>) {
      return vi.fn(async () => ({
        answer: { summary: 'ملخص', findings: findings as never },
        call: { provider: 'anthropic' as const, modelString: OPUS, usage: null },
      }));
    }

    /** A Kafuo draft whose first review finished (no fix loop: every open finding waits). */
    async function reviewed(findings: Array<Record<string, unknown>>) {
      const attemptId = await startKafuo();
      const rows = await pool.query(
        `SELECT id, version_id FROM teaching_package_reviews WHERE attempt_id = $1`,
        [attemptId],
      );
      const row = rows.rows[0] as { id: string; version_id: string };
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const done = await runPackageReview(row.id, {
        pool: txPool(),
        callReviewer: answering(findings),
      });
      return { attemptId, done: done!, versionId: row.version_id };
    }

    /** The Admin's real key shape (colons included), forwarded as it is by Kafuo. */
    const adminKey = (n: number) => `learning_item_tp_command:208:regeneration:stamp:${n}:k3j9x2`;
    const REQUEUED_AT = 1_894_715_466_674;

    async function refix(versionId: string, idempotencyKey = adminKey(1)) {
      const { queueFlaggedSlideRefix } =
        await import('@/lib/server/teaching-package/package-review-refix');
      return queueFlaggedSlideRefix(
        txPool(),
        { tenantId: 'tenant-k', versionId, idempotencyKey },
        { now: () => REQUEUED_AT },
      );
    }

    it('re-queues the finished review under a new id, resetting only what a regeneration may fix', async () => {
      const { attemptId, done, versionId } = await reviewed([S2_ON_F1, S5_MISSING]);
      expect(done.findings.map((f) => f.teacherReason)).toEqual([
        'NOT_ATTEMPTED',
        'S5_TEACHER_ONLY',
      ]);
      // A finished review keeps each slide finding's slide as it saw it.
      expect(done.findings[0]!.sceneDigest).toEqual(expect.any(String));
      expect(done.findings[1]!.sceneDigest).toBeUndefined();
      const queued = await refix(versionId);
      expect(queued).toMatchObject({
        previousReviewId: done.id,
        sceneIds: ['scene-f1'],
        replayed: false,
      });
      expect(queued.review.id).not.toBe(done.id);
      expect(queued.review).toMatchObject({
        status: 'queued',
        attemptId,
        fixes: [],
        reviewedAt: done.reviewedAt,
        summary: done.summary,
        completedAt: null,
        // Kafuo's stuck-review guard counts from this (`queued_at`): it must be the re-queue.
        createdAt: REQUEUED_AT,
      });
      expect(queued.review.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
        ['f1', 'open', null],
        ['f2', 'open', 'S5_TEACHER_ONLY'],
      ]);
      // Still one review per attempt: the row was re-queued, not copied.
      const rows = await pool.query(
        `SELECT id FROM teaching_package_reviews WHERE attempt_id = $1`,
        [attemptId],
      );
      expect(rows.rows).toEqual([{ id: queued.review.id }]);
    });

    it('never pays for a whole-package review again: the run goes straight to the fix loop under the new id', async () => {
      const { versionId } = await reviewed([S2_ON_F1, S5_MISSING]);
      const queued = await refix(versionId);
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([]);
      const fixLoop = vi.fn(async (context: { findings: Array<Record<string, unknown>> }) => ({
        findings: context.findings.map((f) =>
          f.id === 'f1' ? { ...f, status: 'fixed', teacherReason: null } : f,
        ) as never,
        fixes: [{ sceneId: 'scene-f1', findingIds: ['f1'], outcome: 'fixed' as const, code: null }],
      }));
      const finished = await runPackageReview(queued.review.id, {
        pool: txPool(),
        callReviewer,
        fixLoop: fixLoop as never,
      });
      expect(callReviewer).not.toHaveBeenCalled();
      expect(fixLoop).toHaveBeenCalledTimes(1);
      const [context] = fixLoop.mock.calls[0]! as unknown as [
        { review: { id: string }; findings: Array<{ id: string; teacherReason: string | null }> },
      ];
      expect(context.review.id).toBe(queued.review.id);
      expect(context.findings.find((f) => f.id === 'f1')!.teacherReason).toBeNull();
      expect(finished).toMatchObject({ id: queued.review.id, status: 'needs_teacher' });
      const completed = await pool.query(
        `SELECT payload FROM teaching_package_webhook_deliveries
          WHERE event_type = 'teaching_package.review_completed' ORDER BY sequence`,
      );
      const last = (completed.rows.at(-1) as { payload: { review: Record<string, unknown> } })
        .payload.review;
      expect(last).toMatchObject({
        id: queued.review.id,
        counts: { findings: 2, open: 1, fixed: 1 },
        openChecks: ['S5'],
      });
    });

    it('a retry with the same key returns the review it queued; another press while it runs is refused', async () => {
      const { versionId } = await reviewed([S2_ON_F1]);
      const queued = await refix(versionId, adminKey(1));
      const again = await refix(versionId, adminKey(1));
      expect(again).toMatchObject({ replayed: true, previousReviewId: null });
      expect(again.review.id).toBe(queued.review.id);
      await expect(refix(versionId, adminKey(2))).rejects.toMatchObject({
        code: 'PACKAGE_REVIEW_IN_PROGRESS',
      });
      await expect(refix(versionId, 'has space')).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
    });

    it('a slide the teacher edited after the review is never regenerated over their edit', async () => {
      const { done, versionId } = await reviewed([S2_ON_F1]);
      await pool.query(
        `UPDATE document_scenes SET data = jsonb_set(data, '{title}', '"عدّله المعلم"')
          WHERE id = 'scene-f1'`,
      );
      // A-34: the verdict is of an earlier revision, so the press asks ONE fresh review
      // that only reviews -- never a regeneration over the edit.
      const queued = await refix(versionId);
      expect(queued).toMatchObject({ previousReviewId: done.id, sceneIds: [], replayed: false });
      expect(queued.review).toMatchObject({
        status: 'queued',
        findings: [],
        reviewedAt: null,
        reviewedStageRev: null,
      });
      const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
      const callReviewer = answering([S2_ON_F1]);
      const finished = await runPackageReview(queued.review.id, { pool: txPool(), callReviewer });
      // One whole-package call; its finding waits for the teacher's next press.
      expect(callReviewer).toHaveBeenCalledTimes(1);
      expect(finished).toMatchObject({ id: queued.review.id, status: 'needs_teacher' });
      expect(finished!.findings.map((f) => f.teacherReason)).toEqual(['NOT_ATTEMPTED']);
      // Its verdict is about the edited Stage, which nothing regenerated.
      expect(finished!.reviewedStageRev).toEqual(expect.any(Number));
      const title = await pool.query(
        `SELECT data->>'title' AS title FROM document_scenes WHERE id = 'scene-f1'`,
      );
      expect(title.rows).toEqual([{ title: 'عدّله المعلم' }]);
      const rows = await pool.query(`SELECT id, status FROM teaching_package_reviews`);
      expect(rows.rows).toEqual([{ id: queued.review.id, status: 'needs_teacher' }]);
    });

    it('only teacher-only issues left: NO_REGENERABLE_SLIDES, and the review is left as it was', async () => {
      const { done, versionId } = await reviewed([S5_MISSING]);
      await expect(refix(versionId)).rejects.toMatchObject({ code: 'NO_REGENERABLE_SLIDES' });
      const rows = await pool.query(`SELECT id, status FROM teaching_package_reviews`);
      expect(rows.rows).toEqual([{ id: done.id, status: 'needs_teacher' }]);
    });

    it('refuses before the first review finished, and on a version that is not a draft', async () => {
      const attemptId = await startKafuo();
      const rows = await pool.query(
        `SELECT version_id FROM teaching_package_reviews WHERE attempt_id = $1`,
        [attemptId],
      );
      const versionId = (rows.rows[0] as { version_id: string }).version_id;
      await expect(refix(versionId)).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_NOT_READY' });
      await pool.query(`UPDATE teaching_package_versions SET status = 'in_review' WHERE id = $1`, [
        versionId,
      ]);
      await expect(refix(versionId)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    });

    it('the signed POST route: 202 with the queued review; a refusal keeps its code', async () => {
      vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'review-route-key');
      const { done, versionId } = await reviewed([S2_ON_F1]);
      const { NextRequest } = await import('next/server');
      const route = await import('@/app/api/teaching-packages/[id]/reviews/route');
      const post = (idempotencyKey: string) =>
        route.POST(
          new NextRequest(`http://localhost/api/teaching-packages/${versionId}/reviews`, {
            method: 'POST',
            headers: {
              authorization: 'Bearer review-route-key',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ tenantContext: { tenantId: 'tenant-k' }, idempotencyKey }),
          }),
          { params: Promise.resolve({ id: versionId }) },
        );
      const accepted = await post(adminKey(1));
      expect(accepted.status).toBe(202);
      expect(await accepted.json()).toMatchObject({
        review: { status: 'queued', versionId },
        previousReviewId: done.id,
        sceneIds: ['scene-f1'],
        replayed: false,
      });
      const refused = await post(adminKey(2));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: { code: 'PACKAGE_REVIEW_IN_PROGRESS' } });
    });
  });

  describe('g5.v12: the book-part rules in the run (critical items, 27 Nov 2026)', () => {
    /** Two objectives: each its slides (slides and the engine's attempt quizzes), then its quiz. */
    const BOOK_FLOW: TeachingFlowEntry[] = [
      {
        stage: 'lesson_opener',
        instructions: 'Open.',
        scenePolicy: { sceneTypes: ['slide'], cardinality: 'exactly_one' },
      },
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach o1.',
        scenePolicy: { sceneTypes: ['slide', 'quiz'], cardinality: 'one_or_more' },
      },
      {
        stage: 'outcome_check_understanding',
        instructions: 'Check o1.',
        scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
      },
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach o2.',
        scenePolicy: { sceneTypes: ['slide', 'quiz'], cardinality: 'one_or_more' },
      },
      {
        stage: 'outcome_check_understanding',
        instructions: 'Check o2.',
        scenePolicy: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
      },
    ];
    const bookUnit = (
      contentUnitId: string,
      element: string | null,
      partIndex: number,
    ): KafuoBookStructure['units'][number] => ({
      contentUnitId,
      kind: element === null ? null : element === 'try_it' ? 'UNDERSTANDING_CHECK' : 'KEY_CONCEPT',
      element,
      required: element === 'key_concept' || element === 'try_it',
      partIndex,
    });
    /** u3 and u6 are kind-less; u8 is an untyped practice unit the runner types as an exercise. */
    const BOOK: KafuoBookStructure = {
      templateVersionId: '4',
      rules: [{ kind: 'GUIDED_PRACTICE', element: 'exercise', required: false }],
      units: [
        bookUnit('u1', 'key_concept', 1),
        bookUnit('u2', 'try_it', 1),
        bookUnit('u3', null, 1),
        bookUnit('u4', 'key_concept', 2),
        bookUnit('u5', 'try_it', 2),
        bookUnit('u6', null, 2),
        bookUnit('u8', null, 2),
      ],
    };
    const UNITS = [
      {
        id: 'u1',
        orderIndex: 1,
        role: 'CONCEPT_EXPLANATION',
        title: 'u1',
        normalizedText: 'نص الوحدة الأولى',
        blocks: [],
      },
      {
        id: 'u2',
        orderIndex: 2,
        role: 'UNDERSTANDING_CHECK',
        title: 'ماذا قرأت؟',
        normalizedText: 'ماذا قرأت؟\n(١) السؤال الأول',
        blocks: [],
      },
      {
        id: 'u3',
        orderIndex: 3,
        role: 'CONCEPT_EXPLANATION',
        title: 'u3',
        normalizedText: 'نص الوحدة الثالثة',
        blocks: [],
      },
      {
        id: 'u4',
        orderIndex: 4,
        role: 'CONCEPT_EXPLANATION',
        title: 'u4',
        normalizedText: 'نص الوحدة الرابعة',
        blocks: [],
      },
      {
        id: 'u5',
        orderIndex: 5,
        role: 'UNDERSTANDING_CHECK',
        title: 'ماذا قرأت؟',
        normalizedText: 'ماذا قرأت؟\n(١) السؤال الثاني',
        blocks: [],
      },
      {
        id: 'u6',
        orderIndex: 6,
        role: 'CONCEPT_EXPLANATION',
        title: 'u6',
        normalizedText: 'نص الوحدة السادسة',
        blocks: [],
      },
      {
        id: 'u8',
        orderIndex: 8,
        role: 'PRACTICE_SET',
        subtype: 'GUIDED_PRACTICE',
        title: 'تأكد',
        normalizedText: 'تأكد\n(١) سؤال',
        blocks: [],
      },
    ];
    const OBJECTIVES = [
      { objectiveRef: 'o1', snapshot: { statement: 's1' }, contentUnitIds: ['u1', 'u2', 'u3'] },
      {
        objectiveRef: 'o2',
        snapshot: { statement: 's2' },
        contentUnitIds: ['u4', 'u5', 'u6', 'u8'],
      },
    ];

    const at = (flowIndex: number) => ({ key: BOOK_FLOW[flowIndex]!.stage, flowIndex });
    const slide = (
      id: string,
      flowIndex: number,
      units: string[],
      extra: Partial<SceneOutline> = {},
    ) =>
      ({
        id,
        type: 'slide',
        title: id,
        description: '',
        keyPoints: [],
        order: 0,
        slideType: 'content',
        contentRole: 'explanation',
        teachingStage: at(flowIndex),
        sourceContentUnitIds: units,
        ...extra,
      }) as SceneOutline;
    const quiz = (id: string, flowIndex: number, units: string[]) =>
      ({
        id,
        type: 'quiz',
        title: id,
        description: '',
        keyPoints: [],
        order: 0,
        teachingStage: at(flowIndex),
        sourceContentUnitIds: units,
      }) as SceneOutline;

    /** A plan with a gap the book repair can close: u6 (essential) has no slide, neither check a solution. */
    const planWithGaps = () => [
      slide('cover', 0, ['u1'], { slideType: 'cover' }),
      slide('c1', 1, ['u1'], { contentKind: 'definition' }),
      slide('c2', 1, ['u3']),
      slide('try1', 1, ['u2'], { contentRole: 'check_understanding' }),
      // (Every outline is grounded: the cover and each objective's quiz cite a unit too.)
      quiz('q1', 2, ['u2']),
      slide('c3', 3, ['u4'], { contentKind: 'definition' }),
      slide('try2', 3, ['u5'], { contentRole: 'check_understanding' }),
      quiz('q2', 4, ['u5']),
    ];
    /** A slide teaching units of two objective blocks, inside the first block: no deterministic fix repairs it. */
    const withMixedSlide = () => [
      ...planWithGaps().slice(0, 3),
      slide('x', 1, ['u2', 'u4']),
      ...planWithGaps().slice(3),
    ];

    interface Seen {
      requirement?: string;
      /** Whether the run was given the re-ask hook at all (g5.v12 with a parts map only). */
      reaskHook?: boolean;
      /** The violation codes the hook returned for the first answer. */
      reask?: string[];
      final?: SceneOutline[];
      /** QZ-1/QZ-6: the execution's book-grounded questions option. */
      bookGroundedQuestions?: unknown;
      /** The source text the planner reads, its unit markers annotated. */
      pdfText?: string;
      /** F-W4: the run's keyed check-quiz option (`referencesOf`). */
      checkQuizKeys?: { referencesOf: (outline: SceneOutline) => unknown } | undefined;
      /** A4 (the written slide): the lesson's fact units the run was handed. */
      writtenFactUnits?: readonly { unit: { contentUnitId: string }; facts: unknown[] }[];
    }

    /**
     * The runner's hooks, driven in the real pipeline's order (`generateClassroom` is the
     * mock): the re-ask is decided on the first answer before anything else; then the
     * rule fixes with the placement, the book repair (its planner doubles for the model
     * and answers the role its instruction names), the pause check, the final planning
     * step, the cleanup.
     */
    function mockBookRun(
      plans: {
        first: () => SceneOutline[];
        second?: () => SceneOutline[];
        /** A-32: the check quiz the pipeline drops (no Scene; its plan entry marked). */
        dropCheckQuiz?: string;
        /** The key points of a planned slide, read from what the planner was asked; `undefined`: the double's own. */
        keyPointsFor?: (user: string) => string[] | undefined;
        /** F-W4: the check quiz the pipeline left with a unit no question tests (its record on the plan entry). */
        untestedQuiz?: { outlineId: string; unitIds: string[] };
        /** A4: a teaching slide whose canvas still leaves facts out after its one regeneration. */
        droppedFacts?: { outlineId: string; gaps: Array<{ unitId: string; fact: string }> };
      },
      seen: Seen,
    ) {
      mocks.generateClassroom.mockImplementation(async (execution, options) => {
        const correction = options.correction!;
        seen.requirement = execution.requirement;
        seen.pdfText = execution.pdfContent?.text;
        seen.writtenFactUnits = (
          execution as { writtenFactUnits?: Seen['writtenFactUnits'] }
        ).writtenFactUnits;
        seen.checkQuizKeys = (execution as { checkQuizKeys?: Seen['checkQuizKeys'] }).checkQuizKeys;
        seen.bookGroundedQuestions = (
          execution as { bookGroundedQuestions?: unknown }
        ).bookGroundedQuestions;
        // A slide plan the planner accepts: a content slide with a title, a description
        // and 3–6 key points, the asked role, and the kind an explanation needs.
        const aiCall = async (_system: string, user: string) => {
          const role = /contentRole (\w+)/.exec(user)?.[1] ?? 'explanation';
          return JSON.stringify({
            slideType: 'content',
            title: 'شريحة من الكتاب',
            description: 'شرح من الكتاب',
            keyPoints: plans.keyPointsFor?.(user) ?? [
              'النقطة الأولى',
              'النقطة الثانية',
              'النقطة الثالثة',
            ],
            contentRole: role,
            ...(role === 'explanation' ? { contentKind: 'concept' } : {}),
          });
        };
        const run = async (planned: SceneOutline[]) => {
          let outlines = planned;
          let blocking = (await correction.collectOutlineIssues?.(outlines)) ?? [];
          const fixed = blocking.length
            ? await correction.autoFixOutlines?.(outlines, blocking)
            : null;
          if (fixed) {
            outlines = fixed.outlines;
            blocking = fixed.blocking;
          }
          if (blocking.length && correction.repairOutlines) {
            const repaired = await correction.repairOutlines(outlines, blocking, aiCall);
            if (repaired) {
              outlines = repaired.outlines;
              blocking = repaired.blocking;
            }
          }
          return { outlines, blocking };
        };
        const first = plans.first();
        seen.reaskHook = typeof correction.reaskPlan === 'function';
        const violations: OutlineDiagnostic[] = (await correction.reaskPlan?.(first)) ?? [];
        seen.reask = violations.map((issue) => issue.code);
        const { outlines, blocking } = violations.length
          ? await run(plans.second!())
          : await run(first);
        if (blocking.length > 0) {
          const { GenerationCorrectionRequiredError } =
            await import('@/lib/server/teaching-package/outline-correction');
          throw new GenerationCorrectionRequiredError({
            phase: 'outline',
            outlines,
            courseTitle: null,
            languageDirective: '',
            diagnostics: blocking,
            repairs: [],
          });
        }
        const refined: SceneOutline[] | null = await correction.refineOutlines?.(outlines, aiCall);
        const finalized: SceneOutline[] =
          correction.finalizeOutlines?.(refined ?? outlines) ?? refined ?? outlines;
        // A-32: the dropped check quiz keeps its plan entry, marked, with no Scene.
        const final: SceneOutline[] = finalized.map((outline) => {
          if (outline.id === plans.dropCheckQuiz) {
            return {
              ...outline,
              checkQuizDropped: {
                reason: 'unverified_answer_key' as const,
                sceneId: `dropped-${outline.id}`,
              },
            };
          }
          // F-W4: a quiz kept on the Stage, with the units its questions test no fact of.
          if (plans.untestedQuiz?.outlineId === outline.id) {
            return { ...outline, checkQuizUntested: plans.untestedQuiz.unitIds };
          }
          // A4: a teaching slide whose canvas still leaves facts out after its regeneration.
          if (plans.droppedFacts?.outlineId === outline.id) {
            return { ...outline, writtenFactsDropped: plans.droppedFacts.gaps };
          }
          return outline;
        });
        seen.final = final;
        mocks.sceneGenerationReached();
        const reserved = await options.persistence.reserve((id: string) => ({
          id,
          name: 'Generated',
          createdAt: 1,
          updatedAt: 1,
        }));
        const scenes = final.flatMap((outline, index) => {
          if (outline.checkQuizDropped) return [];
          const base = makeSlideScene(
            `scene-b-${index}`,
            reserved.id,
            index + 1,
            outline.title ?? '',
          );
          const scene =
            outline.type === 'quiz'
              ? { ...base, type: 'quiz', content: { type: 'quiz', questions: [] } }
              : base;
          return [
            {
              ...scene,
              outlineId: outline.id,
              teachingStage: outline.teachingStage,
              sourceContentUnitIds: outline.sourceContentUnitIds ?? [],
            } as unknown as AppScene,
          ];
        });
        await options.persistence.persist(
          {
            id: reserved.id,
            stage: reserved.stage,
            scenes: scenes as never,
            outlines: final as never,
          },
          options.baseUrl,
        );
        return {
          id: reserved.id,
          url: '',
          stage: reserved.stage,
          scenes: scenes as never,
          outlines: final as never,
          scenesCount: scenes.length,
          createdAt: new Date().toISOString(),
        };
      });
    }

    function bookContext(version: string) {
      return {
        ...normalizedKafuoContext(),
        teachingFlow: BOOK_FLOW,
        teachingModel: { key: 'g5', version },
        learningObjectives: OBJECTIVES,
        bookStructure: BOOK,
      };
    }

    /** `marked` (review M4): the attempt already had its fact repair round. */
    async function startBook(
      context: ReturnType<typeof bookContext>,
      pages: unknown[] = [],
      units: typeof UNITS = UNITS,
      marked = false,
    ) {
      mocks.acquireNormalizedContentResource.mockResolvedValue({
        text: units
          .map((unit) => `[[CONTENT_UNIT id=${unit.id}]] ${unit.normalizedText}`)
          .join('\n'),
        images: [],
        normalizedImages: [],
        visionImages: [],
        visionMapping: {},
        measuredBytes: 100,
        measuredSha256: 'b'.repeat(64),
        manifest: { contentRevisionId: 'rev-1', contentUnits: units },
        blockCount: 1,
        pages,
      });
      const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
      const runner = await freshModules();
      const started = await startGenerationAttempt(txPool(), {
        tenantId: context.aggregate.tenantId,
        learningItem: context.aggregate.learningItem,
        teachingModel: context.teachingModel,
        generation: { requirement: 'req', teachingFlow: context.teachingFlow },
        actorRef: 'actor-1',
        requestId: `kafuo-run-${randomUUID()}`,
        requestDigest: 'a'.repeat(64),
        teachingFlow: context.teachingFlow,
        bookStructure: context.bookStructure,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
      });
      if (marked) {
        await (
          qp() as unknown as { query: (sql: string, params?: unknown[]) => Promise<unknown> }
        ).query(
          `UPDATE teaching_package_generation_attempts
              SET input_snapshot = input_snapshot || '{"factRepairDone": true}'::jsonb
            WHERE id = $1`,
          [started.attempt.id],
        );
      }
      await runner.runGenerationAttempt(started.attempt.id, started.execution, context);
      return started.attempt.id;
    }

    /** The attempt's raw snapshot: the runner's own keys, before any reader shapes them. */
    async function snapshotOf(attemptId: string): Promise<Record<string, unknown>> {
      const result = await pool.query<{ input_snapshot: Record<string, unknown> }>(
        `SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      return result.rows[0]!.input_snapshot;
    }

    it('EN-3: the planner gets the parts list from the TYPED book, with the rules it is held to', async () => {
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps }, seen);
      const attemptId = await startBook(bookContext('g5.v12'));
      const requirement = seen.requirement!;
      // Kind-less units are listed in their book place… (u2 and u5 print two paragraphs: the
      // planner is told how many, one teaching slide per paragraph group)
      // Review L8: only a concept unit's paragraphs are counted. The only multi-line units
      // here are the checks u2 and u5, whose question lines are no paragraphs a slide is
      // planned for, so no part prints a count.
      expect(requirement).toContain('units u1, u2, u3');
      expect(requirement).toContain('units u4, u5, u6');
      expect(requirement).not.toContain('paragraphs)');
      // …the untyped practice unit the runner typed as an exercise is not.
      expect(requirement).not.toMatch(/units [^\n]*\bu8\b/);
      // …and the rule itself, word for word (its lines read as one sentence).
      expect(
        requirement
          .slice(requirement.indexOf('- A listed unit with several paragraphs'))
          .replace(/\n {2}/g, ' '),
      ).toMatch(
        /^- A listed unit with several paragraphs, or with headed sub-sections, gets one teaching slide per paragraph group, in book order\. Each slide's keyPoints name that group's printed facts: numbers with their units, names, methods, lists and definitions\./u,
      );
      // The count is on the unit's own marker too, never on a one-paragraph unit's.
      // Review L8: a check unit's question lines are no paragraphs: its marker names none.
      expect(seen.pdfText).toMatch(/\[\[CONTENT_UNIT id=u2 [^\]]* part=1\]\]/u);
      expect(seen.pdfText).toMatch(/\[\[CONTENT_UNIT id=u1 [^\]]* part=1\]\]/u);
      expect(requirement).toContain('ONE CHECK PER SLIDE');
      expect(requirement).toContain('never checks of two parts');
      expect(requirement).toContain('NO TITLE-ONLY SLIDE');
      // The list comes right after the request's own requirement and before the engine's
      // grounding note, where the request parser appended it before.
      expect(requirement.startsWith('req\nLESSON PARTS IN BOOK ORDER')).toBe(true);
      expect(requirement.indexOf('LESSON PARTS IN BOOK ORDER')).toBeLessThan(
        requirement.indexOf('For every outline, return a non-empty'),
      );
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
    });

    describe('C5.9: the requirement asks for teachingStage only where the planner still writes it', () => {
      const realRequirement = (version: string) =>
        buildDeterministicKafuoRequirement({
          learningItem: REQUIREMENT_ITEM,
          learningObjectives: OBJECTIVES,
          teachingModel: { key: 'g5', version, flow: BOOK_FLOW },
        });
      const OLD_CONSTRAINT =
        '- Every outline carries `teachingStage` exactly as specified above (5).';
      const NEW_CONSTRAINT =
        "- The server assigns each outline's `teachingStage`; do not return it (5).";

      it('g5.v13 with a book-part map (the server assigns the stage): the two sentences say so', async () => {
        const seen: Seen = {};
        mockBookRun({ first: planWithGaps }, seen);
        await startBook({ ...bookContext('g5.v13'), requirement: realRequirement('g5.v13') });
        const requirement = seen.requirement!;
        expect(requirement).not.toContain('MUST carry');
        expect(requirement).not.toContain(OLD_CONSTRAINT);
        expect(requirement).toContain(NEW_CONSTRAINT);
        expect(requirement).toContain(
          "The server assigns each outline's\n`teachingStage` from the Content Units it cites and the lesson parts: do not return\n`teachingStage`.",
        );
      });

      it('g5.v13 without a book-part map and g5.v12: the requirement is sent as built', async () => {
        const v13Seen: Seen = {};
        mockBookRun({ first: planWithGaps }, v13Seen);
        const noMap = { ...bookContext('g5.v13'), requirement: realRequirement('g5.v13') };
        delete (noMap as { bookStructure?: unknown }).bookStructure;
        await startBook(noMap as ReturnType<typeof bookContext>);
        expect(v13Seen.requirement!.startsWith(realRequirement('g5.v13'))).toBe(true);
        expect(v13Seen.requirement).toContain(OLD_CONSTRAINT);
        expect(v13Seen.requirement).not.toContain(NEW_CONSTRAINT);

        const v12Seen: Seen = {};
        mockBookRun({ first: planWithGaps }, v12Seen);
        await startBook({ ...bookContext('g5.v12'), requirement: realRequirement('g5.v12') });
        expect(v12Seen.requirement!.startsWith(realRequirement('g5.v12'))).toBe(true);
        expect(v12Seen.requirement).toContain(OLD_CONSTRAINT);
        expect(v12Seen.requirement).not.toContain(NEW_CONSTRAINT);
      });
    });

    it('EN-2 / EN-7: the plan is placed inside the repair stage, and a gap the repair taught is no gap at Submit', async () => {
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps }, seen);
      const attemptId = await startBook(bookContext('g5.v12'));
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      const snapshot = await snapshotOf(attemptId);
      // u6 was a gap on the first plan; the repair gave it a slide, so Submit's authority lists none.
      expect(snapshot.sectionCoverage).toEqual({
        essentialContentUnitIds: ['u1', 'u3', 'u4', 'u6'],
        gapContentUnitIds: [],
      });
      expect(snapshot.bookPartPlacement).toMatchObject({
        placed: true,
        restaged: expect.any(Number),
      });
      // Nothing asked the planner again, and nothing is left to warn about but the missing summary.
      expect(snapshot.plannerReask).toEqual({ asked: false, violations: [] });
      expect(
        (snapshot.planWarnings as Array<{ code: string }>).map((warning) => warning.code),
      ).toEqual(['NO_CLOSING_SUMMARY']);
      // Every listed unit is taught, so nothing is recorded as untaught (EN-8).
      expect(snapshot).not.toHaveProperty('untaughtListedUnits');
      // The final plan follows the book: u1, the check u2 and its solution, u3, then the
      // quiz; u4, the check u5 and its solution, u6, then the quiz.
      const position = (id: string) => seen.final!.findIndex((outline) => outline.id === id);
      const firstInsertedAfter = (anchor: string, unitId: string) =>
        seen.final!.findIndex(
          (outline, index) =>
            index > position(anchor) &&
            (outline.sourceContentUnitIds ?? []).includes(unitId) &&
            outline.id !== anchor,
        );
      const solU2 = firstInsertedAfter('try1', 'u2');
      const solU5 = firstInsertedAfter('try2', 'u5');
      const u6 = seen.final!.find((outline) =>
        (outline.sourceContentUnitIds ?? []).includes('u6'),
      )!;
      expect(position('cover')).toBeLessThan(position('c1'));
      expect(position('c1')).toBeLessThan(position('try1'));
      expect(solU2).toBeGreaterThan(position('try1'));
      expect(solU2).toBeLessThan(position('c2'));
      expect(position('c2')).toBeLessThan(position('q1'));
      expect(position('q1')).toBeLessThan(position('c3'));
      expect(position('c3')).toBeLessThan(position('try2'));
      expect(solU5).toBeGreaterThan(position('try2'));
      expect(solU5).toBeLessThan(position(u6.id));
      expect(position(u6.id)).toBeLessThan(position('q2'));
      // Nothing was moved after the plan was placed: the two blocks are the planner's own.
      expect(seen.final!.find((outline) => outline.id === 'c3')!.teachingStage!.flowIndex).toBe(3);
      // Still one full generation run: the re-ask is the planner's, inside the same run.
      expect((await readAttemptByIdFor(attemptId)).generationRuns).toBe(1);
    });

    it('EN-4: a violation no deterministic fix repairs asks the planner once more, and it is recorded', async () => {
      const seen: Seen = {};
      mockBookRun({ first: withMixedSlide, second: planWithGaps }, seen);
      const attemptId = await startBook(bookContext('g5.v12'));
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      expect(seen.reaskHook).toBe(true);
      expect(seen.reask).toEqual(['SLIDE_OUT_OF_BOOK_ORDER']);
      const snapshot = await snapshotOf(attemptId);
      expect(snapshot.plannerReask).toEqual({
        asked: true,
        violations: ['SLIDE_OUT_OF_BOOK_ORDER'],
      });
      // The second plan is the one the package was built from.
      expect(seen.final!.some((outline) => outline.id === 'x')).toBe(false);
      expect(snapshot.sectionCoverage).toMatchObject({ gapContentUnitIds: [] });
    });

    it('QZ-1/QZ-6 (wave 3): a g5.v12 run writes its quizzes and try-its from the book; g5.v11 does not', async () => {
      const v12: Seen = {};
      mockBookRun({ first: planWithGaps }, v12);
      const v12Attempt = await startBook(bookContext('g5.v12'));
      // The book's check units: the only text a try-it slide is given.
      expect(v12.bookGroundedQuestions).toEqual({ checkUnitIds: ['u2', 'u5'] });
      // QZ-4: the number check's record is on the attempt (none here), never a gate.
      expect((await snapshotOf(v12Attempt)).slideNumberFindings).toEqual([]);
      const v11: Seen = {};
      mockBookRun({ first: planWithGaps }, v11);
      const v11Attempt = await startBook(bookContext('g5.v11'));
      expect(v11.bookGroundedQuestions).toBeUndefined();
      expect(await snapshotOf(v11Attempt)).not.toHaveProperty('slideNumberFindings');
    });

    // Slot-4 page images (runner-pages, integration review LOW-3): a g5.v12 run keeps the
    // export's whole pages and stores them in its Stage for the reviewer; every other model
    // keeps none and stores nothing; a failed write never fails the run.
    it('page images: g5.v12 keeps and stores the book pages; g5.v11 neither; a failed write never fails the run', async () => {
      const PAGES = [{ pageNumber: 4, sha256: 'c'.repeat(64), mimeType: 'image/png' }];
      const producedStageOf = async (attemptId: string) =>
        (
          await pool.query<{ produced_stage_id: string | null }>(
            `SELECT produced_stage_id FROM teaching_package_generation_attempts WHERE id = $1`,
            [attemptId],
          )
        ).rows[0]?.produced_stage_id;

      mockBookRun({ first: planWithGaps }, {});
      const v12 = await startBook(bookContext('g5.v12'), PAGES);
      expect((await readAttemptByIdFor(v12)).status).toBe('succeeded');
      expect(mocks.acquireNormalizedContentResource.mock.calls.at(-1)![2]).toEqual({
        keepPages: true,
      });
      expect(mocks.materializeSourcePages).toHaveBeenCalledTimes(1);
      const [pages, stageId] = mocks.materializeSourcePages.mock.calls[0]!;
      expect(pages).toEqual(PAGES);
      // Into the Stage the run reserved, which is the Stage it produced.
      expect(stageId).toBe(await producedStageOf(v12));

      mocks.materializeSourcePages.mockClear();
      mocks.generateClassroom.mockReset();
      mockBookRun({ first: planWithGaps }, {});
      const v11 = await startBook(bookContext('g5.v11'), PAGES);
      expect(mocks.acquireNormalizedContentResource.mock.calls.at(-1)![2]).toEqual({
        keepPages: false,
      });
      expect(mocks.materializeSourcePages).not.toHaveBeenCalled();
      expect(v11).toEqual(expect.any(String));

      mocks.generateClassroom.mockReset();
      mocks.materializeSourcePages.mockRejectedValue(new Error('disk full'));
      mockBookRun({ first: planWithGaps }, {});
      const failedWrite = await startBook(bookContext('g5.v12'), PAGES);
      expect(mocks.materializeSourcePages).toHaveBeenCalledTimes(1);
      expect((await readAttemptByIdFor(failedWrite)).status).toBe('succeeded');
    });

    it('A-32: a dropped check quiz passes the exact-flow gate, is recorded, and its check’s try-it stays', async () => {
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps, dropCheckQuiz: 'q1' }, seen);
      const attemptId = await startBook(bookContext('g5.v12'));
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      expect((await snapshotOf(attemptId)).droppedCheckQuizzes).toEqual([
        { sceneId: 'dropped-q1', outlineId: 'q1', flowIndex: 2, reason: 'unverified_answer_key' },
      ]);
      expect(seen.final!.some((outline) => outline.id === 'try1')).toBe(true);
      // The same Stage without the marker fails the exact-flow gate, as before.
      const unmarked: Seen = {};
      mocks.generateClassroom.mockReset();
      mockBookRun({ first: () => planWithGaps().filter((o) => o.id !== 'q1') }, unmarked);
      const refused = await startBook(bookContext('g5.v12'));
      expect((await readAttemptByIdFor(refused)).status).not.toBe('succeeded');
    });

    it('QZ-3 (wave 3): the run asks a title-only try-it’s attempt from the book lines on g5.v12, from the title on g5.v11', async () => {
      // try1 and try2 carry no key point of their own (only their title).
      const attemptOf = (final: SceneOutline[], slideId: string) =>
        final.find((outline) => outline.id === `${slideId}-attempt`);
      const v12: Seen = {};
      mockBookRun({ first: planWithGaps }, v12);
      await startBook(bookContext('g5.v12'));
      expect(attemptOf(v12.final!, 'try1')?.keyPoints).toEqual(['(١) السؤال الأول']);
      expect(attemptOf(v12.final!, 'try2')?.keyPoints).toEqual(['(١) السؤال الثاني']);
      for (const outline of v12.final!.filter((entry) => entry.id.endsWith('-attempt'))) {
        expect(outline.keyPoints).not.toContain(outline.id.replace(/-attempt$/, ''));
      }
      // g5.v11 is unchanged: the attempt keeps the slide's own key points (none here), so
      // the model asks from the title, exactly as before (the defect v12 fixes).
      const v11: Seen = {};
      mockBookRun({ first: planWithGaps }, v11);
      await startBook(bookContext('g5.v11'));
      expect(attemptOf(v11.final!, 'try1')).toBeDefined();
      expect(attemptOf(v11.final!, 'try1')?.keyPoints).toEqual([]);
    });

    it('fact coverage (28 Nov 2026): g5.v12 checks the plan for the unit’s printed facts, repairs once and records the rest; g5.v11 does neither', async () => {
      // u1 prints lesson 309's unit 5693 as the book prints it: how ozone forms, how it is
      // measured, the scientist Dobson, the unit DU. c1 cites it and names none of that.
      const lesson309 = JSON.parse(
        readFileSync(
          path.join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
          'utf8',
        ),
      ) as { texts: Record<string, string> };
      const units = UNITS.map((unit) =>
        unit.id === 'u1' ? { ...unit, normalizedText: lesson309.texts['5693']! } : unit,
      );
      // A planner that teaches what it was asked to for a paragraph's facts (every other
      // slide it plans as the double always does).
      const namedFacts = (user: string): string[] | undefined =>
        user.includes('Its key points must name these printed facts')
          ? [...user.matchAll(/«([^»]+)»/gu)].map((match) => match[1]!)
          : undefined;
      const v12: Seen = {};
      mockBookRun({ first: planWithGaps, keyPointsFor: namedFacts }, v12);
      const attemptId = await startBook(bookContext('g5.v12'), [], units);
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      const snapshot = await snapshotOf(attemptId);
      // Seven paragraph groups, none with a slide: the insert planner gave each one its slide.
      expect(snapshot.factCoverage).toMatchObject({ checked: 16, inserted: 7, amended: 0 });
      expect((snapshot.factCoverage as { missing: unknown[] }).missing).toEqual([]);
      const inserted = v12.final!.filter((outline) =>
        outline.id.startsWith('c1-book-missing_fact_group'),
      );
      expect(inserted).toHaveLength(7);
      // After the repair the facts are in the key points of the slides that cite the unit.
      const printed = inserted.map((outline) => (outline.keyPoints ?? []).join(' ')).join('\n');
      for (const fact of ['دوبسون', '300 دوبسون', 'بالونات', 'أقمار اصطناعية', 'مطياف بريور']) {
        expect(printed).toContain(fact);
      }
      expect(inserted.every((outline) => outline.sourceContentUnitIds?.join() === 'u1')).toBe(true);
      // g5.v11 is unchanged: no check, no repair, no record.
      const v11: Seen = {};
      mockBookRun({ first: planWithGaps }, v11);
      const v11Attempt = await startBook(bookContext('g5.v11'), [], units);
      expect((await snapshotOf(v11Attempt)).factCoverage).toBeUndefined();
      expect(v11.final!.some((outline) => outline.id.includes('missing_fact_group'))).toBe(false);
    });

    it('fact coverage: a miss the repair cannot close is a record, never a gate', async () => {
      const lesson309 = JSON.parse(
        readFileSync(
          path.join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
          'utf8',
        ),
      ) as { texts: Record<string, string> };
      const units = UNITS.map((unit) =>
        unit.id === 'u1' ? { ...unit, normalizedText: lesson309.texts['5693']! } : unit,
      );
      // A planner that answers the asked role and no fact (the double's own points).
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps }, seen);
      const attemptId = await startBook(bookContext('g5.v12'), [], units);
      // The run succeeds: a lexical miss alone never blocks.
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      const record = (await snapshotOf(attemptId)).factCoverage as {
        checked: number;
        taught: number;
        missing: Array<{ unitId: string; groupIndex: number; kind: string; fact: string }>;
        inserted: number;
      };
      expect(record.checked).toBe(16);
      expect(record.inserted).toBe(7);
      expect(record.missing.length).toBeGreaterThan(0);
      expect(record.missing[0]).toMatchObject({ unitId: 'u1' });
      expect(record.missing.map((entry) => entry.fact)).toEqual(
        expect.arrayContaining(['دوبسون', 'مطياف بريور']),
      );
      // Nothing else of the plan changed shape: the slides the plan started with are all there.
      expect(
        seen.final!.filter((outline) => !outline.id.includes('missing_fact_group')).length,
      ).toBeGreaterThan(0);
    });

    /** Lesson 309's unit 5693 on u1, as the fact tests read it. */
    const unitsWith5693 = () => {
      const lesson309 = JSON.parse(
        readFileSync(
          path.join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
          'utf8',
        ),
      ) as { texts: Record<string, string> };
      return UNITS.map((unit) =>
        unit.id === 'u1' ? { ...unit, normalizedText: lesson309.texts['5693']! } : unit,
      );
    };
    /** A planner that teaches what it was asked to for a paragraph's facts. */
    const namedFacts = (user: string): string[] | undefined =>
      user.includes('Its key points must name these printed facts')
        ? [...user.matchAll(/«([^»]+)»/gu)].map((match) => match[1]!)
        : undefined;

    it('review M4: the fact repair round runs once an attempt; an attempt already repaired is never repaired again, and what is missing is recorded', async () => {
      // An attempt whose round ran: its plan is a person's edit now.
      const marked: Seen = {};
      mockBookRun({ first: planWithGaps, keyPointsFor: namedFacts }, marked);
      const attemptId = await startBook(bookContext('g5.v12'), [], unitsWith5693(), true);
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      const snapshot = await snapshotOf(attemptId);
      expect(snapshot.factRepairDone).toBe(true);
      expect(snapshot.factCoverage).toMatchObject({ checked: 16, amended: 0, inserted: 0 });
      expect((snapshot.factCoverage as { missing: unknown[] }).missing.length).toBeGreaterThan(0);
      // No sentence added, no slide inserted: the plan is the person's.
      expect(marked.final!.some((outline) => outline.id.includes('missing_fact_group'))).toBe(
        false,
      );
      expect(marked.final!.find((outline) => outline.id === 'c1')!.keyPoints).toEqual([]);
      // A fresh attempt: the round runs, and the attempt is marked.
      const fresh: Seen = {};
      mockBookRun({ first: planWithGaps, keyPointsFor: namedFacts }, fresh);
      const freshAttempt = await startBook(bookContext('g5.v12'), [], unitsWith5693());
      expect((await snapshotOf(freshAttempt)).factRepairDone).toBe(true);
      expect((await snapshotOf(freshAttempt)).factCoverage).toMatchObject({ inserted: 7 });
    });

    it('review L8: only a concept unit’s paragraphs are counted for the planner', async () => {
      const base = unitsWith5693();
      // u2 is the check (try-it) unit: three question lines are no three paragraphs a
      // slide is planned for.
      const units = base.map((unit) =>
        unit.id === 'u2'
          ? {
              ...unit,
              normalizedText: '(١) السؤال الأول\n(٢) السؤال الثاني\n(٣) السؤال الثالث',
            }
          : unit,
      );
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps, keyPointsFor: namedFacts }, seen);
      await startBook(bookContext('g5.v12'), [], units);
      const pdf = seen.pdfText ?? '';
      // The concept unit's marker names its seven paragraph groups; the check's names none.
      expect(pdf).toMatch(/id=u1[^\n]*paragraphs=7/);
      expect(pdf).not.toMatch(/id=u2[^\n]*paragraphs=/);
    });

    it('A4 (the written slide): g5.v12 hands the run the lesson’s fact units; g5.v11 none', async () => {
      const units = unitsWith5693();
      const v12: Seen = {};
      mockBookRun({ first: planWithGaps }, v12);
      await startBook(bookContext('g5.v12'), [], units);
      // Every fact unit of the book, the kind-less 5693 on u1 among them, with its facts.
      expect(v12.writtenFactUnits?.map((unit) => String(unit.unit.contentUnitId))).toContain('u1');
      expect(
        v12.writtenFactUnits?.find((unit) => String(unit.unit.contentUnitId) === 'u1')!.facts,
      ).toHaveLength(16);
      // g5.v11 is unchanged: no units, so no slide is checked.
      const v11: Seen = {};
      mockBookRun({ first: planWithGaps }, v11);
      await startBook(bookContext('g5.v11'), [], units);
      expect(v11.writtenFactUnits).toBeUndefined();
    });

    it('A4 (the written slide): facts a written slide still leaves out are recorded on the attempt, never a gate', async () => {
      const units = unitsWith5693();
      const dropped: Seen = {};
      mockBookRun(
        {
          first: planWithGaps,
          keyPointsFor: namedFacts,
          droppedFacts: { outlineId: 'c1', gaps: [{ unitId: 'u1', fact: '300 دوبسون (DU)' }] },
        },
        dropped,
      );
      const attemptId = await startBook(bookContext('g5.v12'), [], units);
      // The run succeeds: a fact still missing after its one regeneration is a record.
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      expect((await snapshotOf(attemptId)).writtenFactGaps).toEqual([
        { outlineId: 'c1', unitId: 'u1', fact: '300 دوبسون (DU)' },
      ]);
      // Nothing left out: no record at all.
      const clean: Seen = {};
      mockBookRun({ first: planWithGaps, keyPointsFor: namedFacts }, clean);
      const cleanAttempt = await startBook(bookContext('g5.v12'), [], units);
      expect((await readAttemptByIdFor(cleanAttempt)).status).toBe('succeeded');
      expect((await snapshotOf(cleanAttempt)).writtenFactGaps).toBeUndefined();
    });

    it('F-W4 (fact coverage): g5.v12 gives a check quiz its lesson part’s printed facts as references; g5.v11 keys no quiz', async () => {
      const lesson309 = JSON.parse(
        readFileSync(
          path.join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
          'utf8',
        ),
      ) as { texts: Record<string, string> };
      const units = UNITS.map((unit) =>
        unit.id === 'u1' ? { ...unit, normalizedText: lesson309.texts['5693']! } : unit,
      );
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps }, seen);
      await startBook(bookContext('g5.v12'), [], units);
      const referencesOf = seen.checkQuizKeys!.referencesOf as (outline: SceneOutline) => unknown;
      const [q1, q2] = ['q1', 'q2'].map(
        (id) => planWithGaps().find((outline) => outline.id === id)!,
      );
      // q1 cites its block's check unit u2; its lesson part prints Dobson and the DU in u1,
      // and no keyed item tests u1: two printed facts are references the quiz must test.
      expect(
        (referencesOf(q1) as Array<{ tag: string; fact?: { unitId: string; text: string } }>).map(
          (reference) => [reference.tag, reference.fact?.unitId, reference.fact?.text],
        ),
      ).toEqual([
        ['FACT_1', 'u1', '300 دوبسون (DU)'],
        ['FACT_2', 'u1', 'دوبسون'],
      ]);
      // A lesson part the book prints no fact in: no reference there.
      expect(referencesOf(q2)).toEqual([]);
      // Only a quiz is keyed: a slide never.
      expect(referencesOf(planWithGaps().find((outline) => outline.id === 'c1')!)).toBeNull();
      // g5.v11 is unchanged: no keyed check quiz at all.
      const v11: Seen = {};
      mockBookRun({ first: planWithGaps }, v11);
      await startBook(bookContext('g5.v11'), [], units);
      expect(v11.checkQuizKeys).toBeUndefined();
    });

    it('F-W4 (fact coverage): a check quiz left with a unit no question tests is recorded on the attempt, never a gate', async () => {
      const lesson309 = JSON.parse(
        readFileSync(
          path.join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
          'utf8',
        ),
      ) as { texts: Record<string, string> };
      const units = UNITS.map((unit) =>
        unit.id === 'u1' ? { ...unit, normalizedText: lesson309.texts['5693']! } : unit,
      );
      // A planner that teaches what it was asked to for a paragraph's facts.
      const namedFacts = (user: string): string[] | undefined =>
        user.includes('Its key points must name these printed facts')
          ? [...user.matchAll(/«([^»]+)»/gu)].map((match) => match[1]!)
          : undefined;
      const seen: Seen = {};
      mockBookRun(
        {
          first: planWithGaps,
          keyPointsFor: namedFacts,
          untestedQuiz: { outlineId: 'q1', unitIds: ['u1'] },
        },
        seen,
      );
      const attemptId = await startBook(bookContext('g5.v12'), [], units);
      // The run succeeds: an untested unit alone never blocks.
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      // The record names the quiz's plan entry and the unit, never book text.
      expect((await snapshotOf(attemptId)).quizUnitsNotTested).toEqual([
        { outlineId: 'q1', unitIds: ['u1'] },
      ]);
      // Every unit tested: no record at all.
      const clean: Seen = {};
      mockBookRun({ first: planWithGaps, keyPointsFor: namedFacts }, clean);
      const cleanAttempt = await startBook(bookContext('g5.v12'), [], units);
      expect((await readAttemptByIdFor(cleanAttempt)).status).toBe('succeeded');
      expect((await snapshotOf(cleanAttempt)).quizUnitsNotTested).toBeUndefined();
    });

    it('M4 (wave 1 review): a book map whose parts cannot be laid on the blocks fails closed before any model call', async () => {
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps }, seen);
      const refused = {
        ...bookContext('g5.v12'),
        // o2 lost its unit list: no part of it can be placed or order-gated.
        learningObjectives: [OBJECTIVES[0]!, { objectiveRef: 'o2', snapshot: { statement: 's2' } }],
      };
      const attemptId = await startBook(refused as ReturnType<typeof bookContext>);
      const after = await readAttemptByIdFor(attemptId);
      expect(after.status).toBe('failed');
      expect(after.errorCode).toBe('TEACHING_MODEL_FLOW_MISMATCH');
      expect(mocks.generateClassroom).not.toHaveBeenCalled();

      // g5.v11: the same request runs as before (no parts there at all).
      mocks.generateClassroom.mockClear();
      mockBookRun({ first: planWithGaps }, seen);
      const v11 = await startBook({
        ...refused,
        teachingModel: { key: 'g5', version: 'g5.v11' },
      } as ReturnType<typeof bookContext>);
      expect((await readAttemptByIdFor(v11)).status).toBe('succeeded');
    });

    it('M2 (wave 1 review): a try-it merging the checks of two blocks is split by the repair, never re-asked', async () => {
      // Lesson 227 slide 17: one try-it sets 6767 (part 2) and 6772 (part 3). Here u2
      // (block 1) and u5 (block 2), inside block 1: an order break only the merge made.
      const withMergedTry = () => [
        slide('cover', 0, ['u1'], { slideType: 'cover' }),
        slide('c1', 1, ['u1'], { contentKind: 'definition' }),
        slide('c2', 1, ['u3']),
        slide('tm', 1, ['u2', 'u5'], { contentRole: 'check_understanding' }),
        quiz('q1', 2, ['u2']),
        slide('c3', 3, ['u4'], { contentKind: 'definition' }),
        quiz('q2', 4, ['u5']),
      ];
      const seen: Seen = {};
      mockBookRun({ first: withMergedTry, second: planWithGaps }, seen);
      const attemptId = await startBook(bookContext('g5.v12'));
      expect(seen.reaskHook).toBe(true);
      expect(seen.reask).toEqual([]);
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      expect((await snapshotOf(attemptId)).plannerReask).toEqual({ asked: false, violations: [] });
      // The split put u5's own try-it in the block that owns its part.
      const tryU5 = seen.final!.find(
        (outline) =>
          outline.contentRole === 'check_understanding' &&
          (outline.sourceContentUnitIds ?? []).join() === 'u5',
      );
      expect(tryU5?.teachingStage?.flowIndex).toBe(3);
      expect(
        seen.final!.some((outline) => (outline.sourceContentUnitIds ?? []).join() === 'u2,u5'),
      ).toBe(false);
    });

    it('fails closed: a second plan that still breaks the order pauses with the finding, and is not asked a third time', async () => {
      const seen: Seen = {};
      mockBookRun({ first: withMixedSlide, second: withMixedSlide }, seen);
      const attemptId = await startBook(bookContext('g5.v12'));
      expect((await readAttemptByIdFor(attemptId)).status).toBe('awaiting_admin_correction');
      const checkpoint = await checkpointOf(qp(), attemptId);
      expect(checkpoint.phase).toBe('outline');
      expect(checkpoint.diagnostics.map((issue) => issue.code)).toContain(
        'SLIDE_OUT_OF_BOOK_ORDER',
      );
      // L1 (wave 1 review): the re-ask is on the attempt although the run paused.
      expect((await snapshotOf(attemptId)).plannerReask).toEqual({
        asked: true,
        violations: ['SLIDE_OUT_OF_BOOK_ORDER'],
      });
    });

    it('g5.v11 is unchanged: no parts list, no placement, no re-ask, and a gap stays sticky as before', async () => {
      const seen: Seen = {};
      mockBookRun({ first: planWithGaps, second: planWithGaps }, seen);
      const attemptId = await startBook(bookContext('g5.v11'));
      expect((await readAttemptByIdFor(attemptId)).status).toBe('succeeded');
      const requirement = seen.requirement!;
      expect(requirement.startsWith('req\n\n')).toBe(true);
      expect(requirement).not.toContain('LESSON PARTS IN BOOK ORDER');
      expect(seen.reaskHook).toBe(false);
      expect(seen.reask).toEqual([]);
      const snapshot = await snapshotOf(attemptId);
      expect(snapshot).not.toHaveProperty('bookPartPlacement');
      expect(snapshot).not.toHaveProperty('plannerReask');
      expect(snapshot).not.toHaveProperty('planWarnings');
      // The same repaired gap stays recorded on v11 (F10), exactly as before.
      expect(snapshot.sectionCoverage).toMatchObject({ gapContentUnitIds: ['u6'] });
      expect(
        seen.final!.some((outline) => (outline.sourceContentUnitIds ?? []).includes('u6')),
      ).toBe(true);
    });

    async function readAttemptByIdFor(attemptId: string) {
      const { readAttemptById } = await import('@/lib/persistence/teaching-package');
      return (await readAttemptById(qp(), attemptId))!;
    }
  });
});
