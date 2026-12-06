/**
 * Experiment C5.6 (owner, 1 Dec 2026, N1 narration): on a g5.v13 MATH run narrations run
 * side by side. The ledger stays the serial loop's: every narration row names its own Scene,
 * and a rejected narration's codes land on that narration's own row — never on another
 * Scene's, which one shared "last narration call" id would have done.
 *
 * `generateClassroom` runs for real on the subject route (executor, ledger, PGlite), with the
 * content generator mocked at the `@openmaic/generation` seam (each mock calls the AICallFn
 * it is handed) and the REAL narration generator building its prompts and parsing.
 */
import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';
import type { TeachingModelAttemptRow } from '@/lib/persistence/teaching-model-attempts';

/** A ledger row, with the narration-codes column the shared row type does not list. */
type NarrationAttemptRow = TeachingModelAttemptRow & {
  narration_rejection_codes: string[] | null;
};

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  generateSceneOutlinesFromRequirements: vi.fn(),
  applyOutlineFallbacks: vi.fn(),
  generateSceneContent: vi.fn(),
  createSceneWithActions: vi.fn(),
  reserveClassroom: vi.fn(),
  releaseClassroomReservation: vi.fn(),
  persistClassroom: vi.fn(),
  generateClassroomId: vi.fn(),
  generateMediaForClassroom: vi.fn(),
  replaceMediaPlaceholders: vi.fn(),
  generateTTSForClassroom: vi.fn(),
  callLLM: vi.fn(),
  streamLLM: vi.fn(),
  resolveClassroomWebSearchConfig: vi.fn(),
  searchWeb: vi.fn(),
}));

vi.mock('@/lib/server/resolve-model', async () => {
  const providers = await import('@/lib/ai/providers');
  return {
    resolveModel: async (params: { modelString?: string; stage?: string }) => {
      mocks.resolveModel(params);
      const { getStageModel } = await import('@/lib/server/model-routes');
      const modelString =
        (params.stage ? getStageModel(params.stage) : undefined) ??
        params.modelString ??
        'test:base-model';
      const { providerId, modelId } = providers.parseModelString(modelString);
      return {
        model: { provider: providerId, modelId, modelString },
        modelInfo: providers.getModelInfo(providerId, modelId) ?? {},
        modelString,
        providerId,
        modelId,
        apiKey: 'k',
        thinkingConfig: undefined,
      };
    },
  };
});

vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));

vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM, streamLLM: mocks.streamLLM }));

// The narration generator is the real one; only the planner and the content generator are replaced.
vi.mock('@openmaic/generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@openmaic/generation')>()),
  generateSceneOutlinesFromRequirements: mocks.generateSceneOutlinesFromRequirements,
  applyOutlineFallbacks: mocks.applyOutlineFallbacks,
  generateSceneContent: mocks.generateSceneContent,
}));

vi.mock('@/lib/server/scene-generation', () => ({
  createSceneWithActions: mocks.createSceneWithActions,
}));

vi.mock('@/lib/server/classroom-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/classroom-storage')>()),
  reserveClassroom: mocks.reserveClassroom,
  releaseClassroomReservation: mocks.releaseClassroomReservation,
  persistClassroom: mocks.persistClassroom,
  generateClassroomId: mocks.generateClassroomId,
}));

vi.mock('@/lib/server/classroom-media-generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/classroom-media-generation')>()),
  generateMediaForClassroom: mocks.generateMediaForClassroom,
  replaceMediaPlaceholders: mocks.replaceMediaPlaceholders,
  generateTTSForClassroom: mocks.generateTTSForClassroom,
}));

vi.mock('@/lib/server/web-search-config', () => ({
  resolveClassroomWebSearchConfig: mocks.resolveClassroomWebSearchConfig,
}));
vi.mock('@/lib/web-search', () => ({
  searchWeb: mocks.searchWeb,
  formatSearchResultsAsContext: () => '',
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query<Row = Record<string, unknown>>(text: string, params?: unknown[]) {
    return this.db.query<Row>(text, params);
  }
  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }
  async end() {
    await this.db.close();
  }
}

const PAGES = 4;
const flow = [
  { stage: 'lesson_introduction', instructions: 'Open the lesson.' },
  { stage: 'outcome_teaching_cards', instructions: 'Teach the cards.' },
];
const outlines = Array.from({ length: PAGES }, (_unused, index) => ({
  id: `c56o${index + 1}`,
  type: 'slide',
  slideType: 'content',
  contentRole: 'explanation',
  title: `Page ${index + 1}`,
  description: `Body of page ${index + 1}.`,
  keyPoints: [`Point ${index + 1}`],
  order: index + 1,
  teachingStage: {
    key: index < PAGES / 2 ? 'lesson_introduction' : 'outcome_teaching_cards',
    flowIndex: index < PAGES / 2 ? 0 : 1,
  },
  teachingSkills: { classification: 'instructional' as const },
}));

const AGENTS_JSON = JSON.stringify({
  agents: [
    { name: 'Teacher', role: 'teacher', persona: 'Patient. Clear.' },
    { name: 'Learner', role: 'student', persona: 'Curious. Asks.' },
  ],
});
const USAGE = { inputTokens: 500, outputTokens: 40, inputTokenDetails: { cacheReadTokens: 0 } };
const ok = (text: string) => ({ text, finishReason: 'stop', usage: USAGE, totalUsage: USAGE });
const slideContent = {
  elements: [
    { type: 'text', id: 'text_1', content: 'Body', left: 100, top: 100, width: 600, height: 60 },
  ],
  remark: '',
};
/**
 * Formal Arabic with no Saudi classroom marker and over forty words: MSA_ONLY_NARRATION.
 * Experiment C5.10 (owner, 2 Dec 2026): the register check judges 40 words and up, so the
 * sentence gained one formal clause; what it tests is unchanged.
 */
const MSA_NARRATION =
  'في هذا الدرس سوف نتعلم كيفية كتابة معادلة المستقيم من نقطتين معلومتين، ثم نحسب الميل باستخدام القانون العام، وبعد ذلك نعوض بإحدى النقطتين لإيجاد المقطع، وأخيرا نتحقق من صواب المعادلة بالتعويض عن النقطة الأخرى، كما سنقوم بتمثيل المستقيم بيانيا على المستوى الإحداثي للتأكد من أن النقطتين تقعان عليه.';
const REJECTED_PAGE = 2;

/** One attribution per run: the ledger keeps every run of a test, and each reads its own rows. */
const attributionFor = (run: number) => ({
  tenantId: 'tenant-c56',
  generationAttemptId: `tpa-c56-${run}`,
  generationRun: 1,
  learningItemType: 'lesson',
  learningItemId: '214',
});
let narrationMaxInFlight = 0;

const G5_V13 = { key: 'g5', version: 'g5.v13' };
const G5_V12 = { key: 'g5', version: 'g5.v12' };

describe('C5.6: the ledger of narrated slides on the subject route', () => {
  let pool: PGlitePool;

  async function policyFor(code: string) {
    const { resolveSubjectModelPolicy } =
      await import('@/lib/server/teaching-model/resolve-policy');
    const policy = await resolveSubjectModelPolicy(code);
    mocks.resolveModel.mockClear();
    return policy;
  }

  async function ledgerRows(attemptId: string): Promise<NarrationAttemptRow[]> {
    const result = await pool.query<NarrationAttemptRow>(
      `SELECT * FROM teaching_model_attempts WHERE generation_attempt_id = $1
        ORDER BY started_at ASC, attempt_index ASC`,
      [attemptId],
    );
    return result.rows;
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://c56-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    for (const mock of Object.values(mocks)) mock.mockReset();

    mocks.isProviderKeyRequired.mockReturnValue(false);
    mocks.generateSceneOutlinesFromRequirements.mockImplementation(
      async (_req, _pdf, images, aiCall) => {
        await aiCall('sys-outline', 'user-outline', images);
        return { success: true, data: { languageDirective: 'Use Arabic.', outlines } };
      },
    );
    mocks.applyOutlineFallbacks.mockImplementation((value) => value);
    mocks.generateSceneContent.mockImplementation(async (sceneOutline, aiCall, options) => {
      await aiCall(
        `sys-content-${sceneOutline.title}`,
        'user-content',
        options?.resolvedVisionImages,
      );
      return slideContent;
    });
    mocks.createSceneWithActions.mockImplementation((sceneOutline, content, actions, api, id) => {
      const created = api.scene.create({
        ...(id !== undefined ? { id } : {}),
        type: sceneOutline.type,
        title: sceneOutline.title,
        order: sceneOutline.order,
        content: {
          type: 'slide',
          canvas: {
            id: 'slide-1',
            viewportSize: 1000,
            viewportRatio: 0.5625,
            elements: content.elements,
          },
        },
        actions,
      });
      return created.success ? (created.data ?? null) : null;
    });
    mocks.persistClassroom.mockImplementation(async ({ id, stage, scenes }) => ({
      id,
      url: `/classroom/${id}`,
      stage,
      scenes,
      createdAt: '2026-12-02T00:00:00.000Z',
    }));
    mocks.reserveClassroom.mockResolvedValue(undefined);
    mocks.releaseClassroomReservation.mockResolvedValue(undefined);
    mocks.generateMediaForClassroom.mockResolvedValue({});
    mocks.replaceMediaPlaceholders.mockImplementation(() => undefined);
    mocks.generateTTSForClassroom.mockResolvedValue(undefined);
    mocks.generateClassroomId.mockReturnValue('stage-c56-1');
    mocks.resolveClassroomWebSearchConfig.mockReturnValue(undefined);
    mocks.searchWeb.mockResolvedValue({ sources: [] });

    mocks.callLLM.mockImplementation(async (_params, source: string) =>
      ok(source === 'agent-profiles' ? AGENTS_JSON : `generated for ${source}`),
    );

    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  let runs = 0;
  async function narrate(teachingModel: { key: string; version: string }) {
    runs += 1;
    const attribution = attributionFor(runs);
    // The narration model: page REJECTED_PAGE's first answer is formal Arabic (rejected by the
    // register check, asked once more); every other answer is spoken Saudi. The first page is
    // the slowest, so on a pooled run the narrations interleave.
    const narrationAttempts = new Map<number, number>();
    let narrationInFlight = 0;
    narrationMaxInFlight = 0;
    mocks.callLLM.mockImplementation(async (params, source: string) => {
      if (source === 'agent-profiles') return ok(AGENTS_JSON);
      if (source !== 'scene-actions') return ok(`generated for ${source}`);
      const user = (params as { messages: Array<{ content: string }> }).messages[1]!.content;
      const page = /Position: This is the FIRST page/.test(user)
        ? 1
        : /Position: This is the LAST page/.test(user)
          ? PAGES
          : Number(/Position: Page (\d+) of/.exec(user)?.[1] ?? 0);
      const attempt = (narrationAttempts.get(page) ?? 0) + 1;
      narrationAttempts.set(page, attempt);
      narrationInFlight += 1;
      narrationMaxInFlight = Math.max(narrationMaxInFlight, narrationInFlight);
      await new Promise((resolve) => setTimeout(resolve, (PAGES + 1 - page) * 15));
      narrationInFlight -= 1;
      return ok(
        JSON.stringify([
          {
            type: 'text',
            content:
              page === REJECTED_PAGE && attempt === 1
                ? MSA_NARRATION
                : 'الحين نشوف هذي النقطة كذا.',
          },
        ]),
      );
    });

    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const input = {
      requirement: 'Teach the equation of a line',
      modelPolicy: await policyFor('MATH'),
      attribution,
      agentMode: 'generate',
      language: 'ar',
      subjectCode: 'MATH',
      teachingFlow: flow,
      governed: { contract: 'kafuo.teaching-skills.v1', teachingModel, flow },
    } as unknown as GenerateClassroomInput;
    const result = (await generateClassroom(input, { baseUrl: '' })) as {
      scenes: Array<{ id: string; title: string; generationIssues?: Array<{ code: string }> }>;
    };
    const rows = await ledgerRows(attribution.generationAttemptId);
    return { result, rows };
  }

  /** What the ledger says per row, in a order-free form: stage, Scene, codes. */
  const ledgerOf = (rows: NarrationAttemptRow[], sceneIds: string[]) =>
    rows
      .filter((row) => row.stage === 'scene-content:slide' || row.stage === 'scene-actions')
      .map((row) => [
        row.stage,
        sceneIds.indexOf(String(row.scene_id)),
        row.narration_rejection_codes ?? null,
      ])
      .sort(
        (a, b) =>
          String(a[0]).localeCompare(String(b[0])) ||
          Number(a[1]) - Number(b[1]) ||
          String(a[2] ?? '').localeCompare(String(b[2] ?? '')),
      );

  it('a g5.v13 MATH run: narrations overlap, each row names its own Scene, codes land on their own row', async () => {
    const { result, rows } = await narrate(G5_V13);
    const sceneIds = result.scenes.map((scene) => scene.id);

    expect(result.scenes.map((scene) => scene.title)).toEqual(
      outlines.map((outline) => outline.title),
    );
    expect(narrationMaxInFlight).toBeGreaterThan(1);

    const content = rows.filter((row) => row.stage === 'scene-content:slide');
    const narrations = rows.filter((row) => row.stage === 'scene-actions');
    expect(content).toHaveLength(PAGES);
    // Four first narrations and the one re-ask of the rejected page.
    expect(narrations).toHaveLength(PAGES + 1);
    expect(
      [...content, ...narrations].every((row) => sceneIds.includes(String(row.scene_id))),
    ).toBe(true);

    const rejected = narrations.filter((row) => row.narration_rejection_codes !== null);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.narration_rejection_codes).toEqual(['MSA_ONLY_NARRATION']);
    // The codes are on a row of the REJECTED page's own Scene, and that Scene was asked twice.
    expect(rejected[0]!.scene_id).toBe(sceneIds[REJECTED_PAGE - 1]);
    expect(narrations.filter((row) => row.scene_id === sceneIds[REJECTED_PAGE - 1])).toHaveLength(
      2,
    );
    for (const sceneId of sceneIds) {
      if (sceneId !== sceneIds[REJECTED_PAGE - 1]) {
        expect(narrations.filter((row) => row.scene_id === sceneId)).toHaveLength(1);
      }
    }
    // No scene is marked: the re-ask met the register.
    expect(result.scenes.flatMap((scene) => scene.generationIssues ?? [])).toEqual([]);
  });

  // GTP fix-plan V1.1 F4-review m1: on g5.v16 what the activity gate drops or labels IN PLACE
  // (a misplaced tag, an authored-ack practice label, a leaking wrong-option rationale) lands
  // on the narration's own ledger row; the tag and the rationale stay dropped.
  it('F4-review m1 (g5.v16): the gate’s in-place drops and labels land on the narration rows', async () => {
    runs += 1;
    const attribution = attributionFor(runs);
    const TAGGED = {
      pattern: 'prediction',
      prompt: 'ماذا تتوقع أن يحدث للمستقيم إذا زاد الميل؟',
      inputType: 'choice',
      evaluation: 'ack',
      options: [
        { label: 'يصبح أشد انحدارا', value: 'o1', tag: 'guess' },
        { label: 'يبقى كما هو', value: 'o2' },
      ],
    };
    const AUTHORED_ACK = {
      pattern: 'understanding_check',
      prompt: 'ما الذي يحدث للمستقيم عندما يزيد الميل؟',
      inputType: 'free_text',
      evaluation: 'ack',
    };
    const LEAKY = {
      pattern: 'understanding_check',
      prompt: 'أي معادلة تمثل مستقيما يمر بنقطة الأصل؟',
      inputType: 'choice',
      evaluation: 'deterministic',
      options: [
        { label: 'ص = ٢س', value: 'A' },
        { label: 'ص = ٢س + ١', value: 'B', rationale: 'هذا خطأ، الصحيح هو (A).' },
      ],
      key: { kind: 'choice', values: ['A'] },
    };
    const SPEECH = { type: 'text', content: 'الحين نشوف هذي النقطة كذا.' };
    const activity = (params: Record<string, unknown>) => ({
      type: 'action',
      name: 'activity',
      params,
    });
    // The first page: a clean narration (no finding: the settle never ran before m1). Every
    // other page: the leaking rationale on the first narration only (its re-ask has no
    // activity, so only the first narration's drop can record the code).
    mocks.callLLM.mockImplementation(async (params, source: string) => {
      if (source === 'agent-profiles') return ok(AGENTS_JSON);
      if (source !== 'scene-actions') return ok(`generated for ${source}`);
      const user = (params as { messages: Array<{ content: string }> }).messages[1]!.content;
      if (/Position: This is the FIRST page/.test(user)) {
        return ok(JSON.stringify([SPEECH, activity(TAGGED), activity(AUTHORED_ACK)]));
      }
      if (user.includes('CORRECTION (in-slide activities')) return ok(JSON.stringify([SPEECH]));
      return ok(JSON.stringify([SPEECH, activity(LEAKY)]));
    });
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const teachingModel = { key: 'g5', version: 'g5.v16' };
    const input = {
      requirement: 'Teach the equation of a line',
      modelPolicy: await policyFor('MATH'),
      attribution,
      agentMode: 'generate',
      language: 'ar',
      subjectCode: 'MATH',
      teachingFlow: flow,
      governed: { contract: 'kafuo.teaching-skills.v1', teachingModel, flow },
    } as unknown as GenerateClassroomInput;
    const result = (await generateClassroom(input, { baseUrl: '' })) as {
      scenes: Array<{ actions?: unknown[] }>;
    };
    const rows = await ledgerRows(attribution.generationAttemptId);
    const codes = rows
      .filter((row) => row.stage === 'scene-actions')
      .flatMap((row) => row.narration_rejection_codes ?? []);
    expect(codes).toEqual(
      expect.arrayContaining([
        'ACTIVITY_OPTION_TAG_DROPPED',
        'ACTIVITY_UNGRADED_PRACTICE',
        'ACTIVITY_OPTION_RATIONALE_DROPPED',
      ]),
    );
    const kept = JSON.stringify(result.scenes.map((scene) => scene.actions ?? []));
    expect(kept).not.toContain('guess');
    expect(kept).not.toContain('الصحيح هو (A)');
  });

  it('the pooled ledger is the serial ledger (g5.v12 MATH narrates one at a time)', async () => {
    const pooled = await narrate(G5_V13);
    expect(narrationMaxInFlight).toBeGreaterThan(1);

    const serial = await narrate(G5_V12);
    expect(narrationMaxInFlight).toBe(1);

    const pooledSceneIds = pooled.result.scenes.map((scene) => scene.id);
    const serialSceneIds = serial.result.scenes.map((scene) => scene.id);
    expect(ledgerOf(pooled.rows, pooledSceneIds)).toEqual(ledgerOf(serial.rows, serialSceneIds));
    expect(
      ledgerOf(serial.rows, serialSceneIds).map(
        ([stage, scene, codes]) => `${stage}:${scene}:${codes === null ? '-' : String(codes)}`,
      ),
    ).toEqual([
      'scene-actions:0:-',
      'scene-actions:1:-',
      'scene-actions:1:MSA_ONLY_NARRATION',
      'scene-actions:2:-',
      'scene-actions:3:-',
      'scene-content:slide:0:-',
      'scene-content:slide:1:-',
      'scene-content:slide:2:-',
      'scene-content:slide:3:-',
    ]);
  });
});
