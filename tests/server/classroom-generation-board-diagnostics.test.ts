/**
 * Owner, 7 Dec 2026 (math 214): a generation that fails AFTER the board screen (here the
 * package save throws) still leaves its board diagnostics. The real `generateClassroom`
 * path on the checked board (g5.v16 MATH); only the LLM boundary, the planner and the
 * database handle (a private in-memory PGlite) are replaced.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Queryable } from '@openmaic/storage/document/pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ensureBoardDiagnosticsSchema,
  listBoardDiagnostics,
} from '@/lib/persistence/board-diagnostics';
import type { ClassroomPersistenceSink } from '@/lib/server/classroom-generation';

import { assertJsonValue } from '../../packages/@openmaic/storage/src/runtime/json-value';

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  generateSceneOutlinesFromRequirements: vi.fn(),
  callLLM: vi.fn(),
  provider: vi.fn(),
}));

vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));
vi.mock('@/lib/ai/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/llm')>()),
  callLLM: mocks.callLLM,
}));
vi.mock('@openmaic/generation', async (importOriginal) => {
  const original = await importOriginal<typeof import('@openmaic/generation')>();
  return {
    ...original,
    generateSceneOutlinesFromRequirements: mocks.generateSceneOutlinesFromRequirements,
    withGenerationRetry: <T>(
      operation: (attempt: number) => Promise<T>,
      options: Parameters<typeof original.withGenerationRetry>[1],
    ) => original.withGenerationRetry(operation, { ...options, baseDelayMs: 1, maxDelayMs: 1 }),
  };
});
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: mocks.provider,
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const STAGE_ID = 'stage-board';
const flow = [{ stage: 'lesson_introduction', instructions: 'Explain the idea.' }];

const outlines = [
  {
    id: 'solve',
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'explanation' as const,
    title: 'حل المعادلة',
    description: 'Solve the equation step by step. [board: the worked steps]',
    keyPoints: ['2x + 6 = 20'],
    order: 1,
    sourceContentUnitIds: ['u1'],
    teachingStage: { key: 'lesson_introduction', flowIndex: 0 },
    teachingSkills: { classification: 'instructional' as const },
  },
];

const input = {
  requirement: 'Kafuo run',
  pdfContent: { text: 'pdf body', images: [] },
  teachingFlow: flow,
  subjectCode: 'MATH',
  boardTeaching: true,
  boardV16: true,
  sourceUnits: [
    { id: 'u1', text: 'حل المعادلة 2x + 6 = 20. نطرح 6 من الطرفين: 2x = 14، إذن x = 7' },
  ],
  governed: {
    contract: 'kafuo.teaching-skills.v1',
    teachingModel: { key: 'g5', version: 'g5.v16' },
    flow,
  },
  attribution: {
    tenantId: 'tenant-a',
    generationAttemptId: 'attempt-214',
    generationRun: 1,
    learningItemType: 'lesson',
    learningItemId: '214',
  },
};

const slideContent = JSON.stringify({
  elements: [
    {
      type: 'text',
      content: '<p>حل المعادلة 2x + 6 = 20</p>',
      left: 100,
      top: 100,
      width: 600,
      height: 60,
    },
  ],
  remark: '',
});
const draw = (name: string, params: Record<string, unknown>) => ({ type: 'action', name, params });
/**
 * A board with a connector, an erase, a transform, and ONE drawing outside the board
 * grammar (`\text{…}`).
 */
const BOARD_ANSWER = JSON.stringify([
  { type: 'text', content: 'نبدأ بالمعادلة.' },
  draw('wb_draw_latex', { elementId: 'e1', latex: '2x + 6 = 20', x: 60, y: 40 }),
  draw('wb_draw_text', { elementId: 'note', content: 'نطرح 6 من الطرفين', x: 520, y: 40 }),
  { type: 'text', content: 'نطرح ستة من الطرفين.' },
  draw('wb_draw_latex', { elementId: 'e2', latex: '2x = 14', x: 60, y: 140 }),
  draw('wb_draw_line', { from: 'e1', to: 'e2', points: ['', 'arrow'] }),
  draw('wb_draw_latex', { latex: '\\text{slope} = 3', x: 60, y: 240 }),
  { type: 'text', content: 'ثم نقسم على اثنين.' },
  draw('wb_delete', { elementId: 'note' }),
  draw('wb_transform', { elementId: 'e2', kind: 'equivalence', latex: 'x = 7' }),
  { type: 'text', content: 'فيكون الناتج سبعة.' },
  draw('wb_draw_latex', { elementId: 'e3', latex: 'x = 7', x: 60, y: 340 }),
  { type: 'text', content: 'وهذا هو الحل.' },
]);

describe('generateClassroom — board diagnostics survive a failed save (g5.v16 MATH)', () => {
  let db: PGlite;
  let pool: Queryable;

  beforeEach(async () => {
    vi.unstubAllEnvs();
    for (const mock of Object.values(mocks)) mock.mockReset();
    db = new PGlite();
    await db.waitReady;
    pool = db as unknown as Queryable;
    await ensureBoardDiagnosticsSchema(pool);
    mocks.provider.mockResolvedValue({ pool });
    vi.stubEnv('DATABASE_URL', 'postgres://private-test-only/none');
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'language-model' },
      modelInfo: { capabilities: { vision: true } },
      modelString: 'vision-model',
      providerId: 'test',
      apiKey: '',
    });
    mocks.isProviderKeyRequired.mockReturnValue(false);
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: { languageDirective: 'Arabic.', outlines },
    });
    mocks.callLLM.mockImplementation(
      async (request: { messages: Array<{ role: string; content: string }> }) => {
        const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
        return { text: /Action Generator/.test(system) ? BOARD_ANSWER : slideContent };
      },
    );
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.close();
  });

  const run = async (sink: ClassroomPersistenceSink) => {
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    return generateClassroom(input as never, { baseUrl: '', persistence: sink });
  };

  it('the save throws after the screen: the run fails, its board evidence row is already stored', async () => {
    const released: string[] = [];
    const persist = vi.fn(async () => {
      throw new Error('PACKAGE_SAVE_FAILED');
    });
    await expect(
      run({
        reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
        persist: persist as never,
        release: async (id) => {
          released.push(id);
        },
      }),
    ).rejects.toThrow('PACKAGE_SAVE_FAILED');
    // The failure is the save's own: the screen and the diagnostics write came before it.
    expect(persist).toHaveBeenCalledTimes(1);
    expect(released).toEqual([STAGE_ID]);

    const rows = await listBoardDiagnostics(pool, {
      tenantId: 'tenant-a',
      attemptId: 'attempt-214',
    });
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      tenantId: 'tenant-a',
      operation: 'generation',
      attemptId: 'attempt-214',
      learningItemType: 'lesson',
      learningItemId: '214',
      stageId: STAGE_ID,
      outlineId: 'solve',
      sceneOrder: 1,
      outcome: 'partial',
      codes: ['WB_GUARD_PROJECTION'],
    });
    expect(row!.record.evidence).toEqual([
      expect.objectContaining({
        source: 'guard',
        code: 'WB_GUARD_PROJECTION',
        rule: 'latex.grammar',
        actionType: 'wb_draw_latex',
        outcome: 'removed',
        original: expect.objectContaining({ latex: '\\text{slope} = 3' }),
      }),
    ]);
    expect(() => assertJsonValue(row, 'row')).not.toThrow();
    // Another tenant reads nothing.
    expect(
      await listBoardDiagnostics(pool, { tenantId: 'tenant-b', attemptId: 'attempt-214' }),
    ).toEqual([]);
  });

  it('the same run with a working save: the scene keeps the valid board and the same evidence', async () => {
    let saved: { scenes: Array<{ actions?: Array<{ type: string }>; visualValidation?: unknown }> };
    const result = await run({
      reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
      persist: async ({ id, stage, scenes }) => {
        // What the package save is given for the board is a plain JSON value. (Only the
        // board parts are checked: the slide canvas built by the content generator holds
        // an `undefined` background when the model names none; that is not board data.)
        for (const scene of scenes) {
          assertJsonValue(scene.actions ?? [], 'actions');
          assertJsonValue(scene.visualValidation ?? null, 'visualValidation');
        }
        saved = { scenes: scenes as never };
        return { id, url: '', stage, scenes, createdAt: '2026-12-07T00:00:00.000Z' };
      },
      release: async () => {},
    });
    const scene = result.scenes.find((item) => item.outlineId === 'solve')!;
    const types = (scene.actions ?? []).map((action) => action.type);
    expect(types.filter((type) => type.startsWith('wb_'))).toEqual([
      'wb_open',
      'wb_draw_latex',
      'wb_draw_text',
      'wb_draw_latex',
      'wb_draw_line',
      'wb_delete',
      'wb_transform',
      'wb_draw_latex',
      'wb_clear',
      'wb_close',
    ]);
    expect(types.filter((type) => type === 'speech')).toHaveLength(5);
    expect(JSON.stringify(scene.actions)).not.toContain('slope');
    expect(scene.visualValidation?.board).toMatchObject({
      outcome: 'partial',
      codes: ['WB_GUARD_PROJECTION'],
    });
    expect(saved!.scenes[0]!.visualValidation).toEqual(scene.visualValidation);
    const rows = await listBoardDiagnostics(pool, {
      tenantId: 'tenant-a',
      attemptId: 'attempt-214',
    });
    expect(rows.map((row) => row.record.evidence)).toEqual([
      scene.visualValidation!.board!.evidence,
    ]);
  });

  it('a dead diagnostics database never fails the generation', async () => {
    mocks.provider.mockRejectedValue(new Error('database down'));
    const result = await run({
      reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
      persist: async ({ id, stage, scenes }) => ({
        id,
        url: '',
        stage,
        scenes,
        createdAt: '2026-12-07T00:00:00.000Z',
      }),
      release: async () => {},
    });
    expect(result.scenes).toHaveLength(1);
    expect(result.scenes[0]!.visualValidation?.board?.outcome).toBe('partial');
  });
});
