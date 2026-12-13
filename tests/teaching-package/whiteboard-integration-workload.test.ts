/**
 * Vertical expandable whiteboard, plan v1.4, phase PI (integration): the provider workload
 * comparison of plan §7.5, on stub providers.
 *
 * "No additional AI call" (BR-06) is a claim about every provider. One lesson input is run
 * five times through the REAL generation pipeline (`generateClassroom`: the planner seam,
 * the slide content call, the slide action call with the g5.v16 guard, the contract screen
 * with cue placement, the validation screen, the narration synthesis). Only the Writer's
 * board additions differ between the runs: A is the base, B adds a group name to every
 * drawing, C a reference at the start of a sentence, D a reference right after an anchored
 * drawing, E a reference between two anchored drawings. The narration and the anchors are
 * the same in all five.
 *
 * Every provider is a stub that counts: the planner, the model boundary (`callLLM`), the
 * model resolution, the narration synthesis. A call of a kind this file does not know fails
 * the run, and so does any network request. Nothing is written outside a scratch directory
 * under the system's temporary folder and a private in-memory database.
 *
 * The file runs where the guard series is in the tree (S2, S3 of plan §9.2): a reference
 * and a group name are written only there.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import type { Queryable } from '@openmaic/storage/document/pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  planner: vi.fn(),
  callLLM: vi.fn(),
  provider: vi.fn(),
  synthesize: vi.fn(),
  /** Every line the pipeline logged at `info`. */
  info: [] as string[],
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
    generateSceneOutlinesFromRequirements: mocks.planner,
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
  createLogger: () => ({
    info: (...parts: unknown[]) => void mocks.info.push(parts.map(String).join(' ')),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
// The narration: one stub provider is configured, and the synthesis itself is the stub that
// counts. With no provider at all the pipeline skips narration, and every run would count 0.
vi.mock('@/lib/server/speech/teaching-route', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/speech/teaching-route')>()),
  teachingRouteForStage: () => null,
}));
vi.mock('@/lib/server/provider-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/provider-config')>()),
  getServerTTSProviders: () => ({ 'openai-tts': {} }),
  resolveTTSApiKey: () => 'wb-pi-stub-key',
  resolveTTSBaseUrl: () => 'http://127.0.0.1:9/wb-pi-never-called',
}));
vi.mock('@/lib/server/speech/narration-synthesis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/speech/narration-synthesis')>()),
  synthesizeNarration: mocks.synthesize,
}));

import { boardFormatOf, type BoardOperation } from '@openmaic/dsl';
import * as generation from '@openmaic/generation';

import { ensureBoardDiagnosticsSchema } from '@/lib/persistence/board-diagnostics';
import type { ClassroomPersistenceSink } from '@/lib/server/classroom-generation';
import { lectureBoardLines } from '@/lib/whiteboard/lecture-board-text';

import {
  declaredWhiteboardState,
  probeWhiteboardTree,
  V16,
  WB_WINDOW,
  WORKLOAD_ANCHORS,
  WORKLOAD_RUNS,
  WORKLOAD_SPEECH,
  workloadNarrationOf,
  workloadReply,
  type WorkloadRun,
} from '../../e2e/fixtures/whiteboard-boards';

const TREE = probeWhiteboardTree(process.cwd(), generation as unknown as Record<string, unknown>);
const STATE = TREE.state;
const DECLARED = declaredWhiteboardState();
const HAS_GUARD = STATE === 'S2' || STATE === 'S3';

describe('[S2][S3] the tree this file runs on', () => {
  it('holds the guard series, built whole, with its own built packages', () => {
    expect(TREE.problems).toEqual([]);
    // The workload comparison needs the guard that writes a group name and a reference. On
    // a tree without it (S1, S4) this file is not run: it fails here, plainly.
    expect(`the guard series is ${HAS_GUARD ? 'in' : 'not in'} this tree (${STATE})`).toBe(
      `the guard series is in this tree (${STATE})`,
    );
  });

  it('is the state that was asked for (WB_PI_STATE), when one was', () => {
    if (DECLARED !== null) expect(`asked for ${DECLARED}`).toBe(`asked for ${STATE}`);
  });
});

// ── The lesson input, the same in every run ─────────────────────────────────────────────

const STAGE_ID = 'stage-wbpi-workload';
const flow = [{ stage: 'lesson_introduction', instructions: 'Explain the idea.' }];
const outlines = [
  {
    id: 'solve',
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'explanation' as const,
    title: 'حل المعادلة',
    // The planner asks for the board: without the tag the Writer is never offered one.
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
  enableTTS: true,
  sourceUnits: [
    { id: 'u1', text: 'حل المعادلة 2x + 6 = 20. نطرح 6 من الطرفين: 2x = 14، إذن x = 7' },
  ],
  governed: {
    contract: 'kafuo.teaching-skills.v1',
    teachingModel: V16,
    flow,
  },
  attribution: {
    tenantId: 'tenant-wbpi',
    generationAttemptId: 'attempt-wbpi',
    generationRun: 1,
    learningItemType: 'lesson',
    learningItemId: 'wbpi',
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

// ── The counters ────────────────────────────────────────────────────────────────────────

type StoredAction = Record<string, unknown> & { id: string; type: string };
interface RunResult {
  run: WorkloadRun;
  /** Model calls by kind. An unknown kind fails the run before it is counted. */
  calls: Record<string, number>;
  /** Model resolutions by stage label. */
  resolved: Record<string, number>;
  planner: number;
  ttsJobs: number;
  ttsSummary: { generated: number; reused: number; skipped: number; failed: number } | null;
  network: number;
  actions: StoredAction[];
  issues: { code: string; message: string }[];
  /** The slide action prompt the Writer stub was given. */
  writerPrompt: string;
  board: unknown;
}

/**
 * The kinds of model call this pipeline may make for a board slide, told by the heading of
 * the prompt each one sends. Any other call is of a kind this comparison does not know (a
 * reviewer, an image model, a repair, a rewrite) and fails the run.
 */
const kindOf = (system: string): string => {
  if (system.startsWith('# Slide Action Generator')) return 'Writer: slide actions';
  if (system.startsWith('# Slide Content Generator')) return 'Writer: slide content';
  throw new Error(`PI workload: a model call of an unknown kind was made: ${system.slice(0, 60)}`);
};
/**
 * The model resolutions this pipeline may ask for, by stage label: the run's one base model
 * (`lib/server/classroom-generation.ts`, `resolveModel({ stage: 'generate-classroom' })`).
 * A resolution under any other label (a web search rewrite, an outline stream, a per-stage
 * model) is a provider this comparison does not know, and fails the run.
 */
const KNOWN_MODEL_STAGES: ReadonlySet<string> = new Set(['generate-classroom']);

const results = new Map<WorkloadRun, RunResult>();
let db: PGlite;
let scratch = '';
let networkCalls = 0;
const realFetch = globalThis.fetch;

async function runOnce(run: WorkloadRun): Promise<RunResult> {
  for (const mock of [
    mocks.resolveModel,
    mocks.isProviderKeyRequired,
    mocks.planner,
    mocks.callLLM,
    mocks.provider,
    mocks.synthesize,
  ]) {
    mock.mockReset();
  }
  mocks.info.length = 0;
  networkCalls = 0;
  const calls: Record<string, number> = {};
  const resolved: Record<string, number> = {};
  let writerPrompt = '';
  mocks.provider.mockResolvedValue({ pool: db as unknown as Queryable });
  mocks.resolveModel.mockImplementation(async (request: { stage?: string } = {}) => {
    const label = String(request.stage ?? '(none)');
    if (!KNOWN_MODEL_STAGES.has(label)) {
      throw new Error(`PI workload: a model of an unknown stage was asked for: ${label}`);
    }
    resolved[label] = (resolved[label] ?? 0) + 1;
    return {
      model: { id: 'language-model' },
      modelInfo: { capabilities: { vision: true } },
      modelString: 'stub-model',
      providerId: 'test',
      apiKey: '',
    };
  });
  mocks.isProviderKeyRequired.mockReturnValue(false);
  mocks.planner.mockResolvedValue({
    success: true,
    data: { languageDirective: 'Arabic.', outlines },
  });
  mocks.callLLM.mockImplementation(
    async (request: { messages: Array<{ role: string; content: string }> }) => {
      const system = request.messages.find((message) => message.role === 'system')?.content ?? '';
      const kind = kindOf(system);
      calls[kind] = (calls[kind] ?? 0) + 1;
      if (kind === 'Writer: slide actions') {
        writerPrompt = system;
        return { text: JSON.stringify(workloadReply(run)) };
      }
      return { text: slideContent };
    },
  );
  mocks.synthesize.mockImplementation(
    async (request: {
      action: { id: string };
      stageId: string;
      reason: string;
      plan: { path: unknown };
    }) => ({
      reason: request.reason,
      path: request.plan.path,
      warnings: [],
      outcome: 'generated',
      audioRef: `/api/classroom-media/${request.stageId}/audio/${request.action.id}.mp3`,
      provenance: { responseFormat: 'mp3' },
      audio: { bytes: Buffer.alloc(8), durationSeconds: 1 },
    }),
  );

  const sink: ClassroomPersistenceSink = {
    reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
    persist: async ({ id, stage, scenes }) => ({
      id,
      url: '',
      stage,
      scenes,
      createdAt: '2026-12-09T00:00:00.000Z',
    }),
    release: async () => {},
  };
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  const result = await generateClassroom(input as never, { baseUrl: '', persistence: sink });
  const scene = result.scenes.find((item) => item.outlineId === 'solve')!;
  const summaryLine = mocks.info.find((line) => line.startsWith('TTS generation complete'));
  const summary = summaryLine
    ? (JSON.parse(summaryLine.slice(summaryLine.indexOf('{'))) as RunResult['ttsSummary'])
    : null;
  return {
    run,
    calls,
    resolved,
    planner: mocks.planner.mock.calls.length,
    ttsJobs: mocks.synthesize.mock.calls.length,
    ttsSummary: summary,
    network: networkCalls,
    actions: (scene.actions ?? []) as unknown as StoredAction[],
    issues: ((scene as unknown as { generationIssues?: RunResult['issues'] }).generationIssues ??
      []) as RunResult['issues'],
    writerPrompt,
    board: scene.visualValidation?.board ?? null,
  };
}

beforeAll(async () => {
  if (!HAS_GUARD) return;
  // Nothing is written outside the test: the classrooms folder is a scratch directory under
  // the system's temporary folder, set before the pipeline's modules are loaded.
  scratch = mkdtempSync(join(tmpdir(), 'wb-pi-workload-'));
  vi.resetModules();
  vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', scratch);
  vi.stubEnv('DATABASE_URL', 'postgres://private-test-only/none');
  // The pacing between two narration requests of one provider is for a real provider.
  vi.stubEnv('TTS_BATCH_START_GAP_MS', '0');
  globalThis.fetch = (async (target: unknown) => {
    networkCalls += 1;
    throw new Error(`PI workload: a network request was made: ${String(target)}`);
  }) as typeof fetch;
  db = new PGlite();
  await db.waitReady;
  await ensureBoardDiagnosticsSchema(db as unknown as Queryable);
  for (const run of WORKLOAD_RUNS) results.set(run, await runOnce(run));
}, 240_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  await db?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const speechOf = (actions: readonly StoredAction[]) =>
  actions.filter((action) => action.type === 'speech');
const typesOf = (actions: readonly StoredAction[]) => actions.map((action) => action.type);
const result = (run: WorkloadRun) => results.get(run)!;

describe.runIf(HAS_GUARD)(`[${STATE}] plan §7.5: the provider workload comparison`, () => {
  it('the five Writer replies share the narration and the anchors, word for word', () => {
    const base = workloadNarrationOf(workloadReply('A'));
    expect(base.speech).toEqual([...WORKLOAD_SPEECH]);
    expect(base.anchors).toEqual([
      ['e3', { text: WORKLOAD_ANCHORS[0] }],
      ['e4', { text: WORKLOAD_ANCHORS[1] }],
    ]);
    // Each anchor is copied from the sentence after its drawing, and the two differ.
    expect(WORKLOAD_SPEECH[2]).toContain(WORKLOAD_ANCHORS[0]);
    expect(WORKLOAD_SPEECH[2]).toContain(WORKLOAD_ANCHORS[1]);
    for (const run of WORKLOAD_RUNS) {
      expect(workloadNarrationOf(workloadReply(run)), run).toEqual(base);
    }
    // What differs, by hand: nothing in A; five group names in B; one reference in C, D, E.
    const additions = (run: WorkloadRun) => {
      const reply = workloadReply(run);
      return {
        groups: reply.filter((item) => item.type === 'action' && 'groupId' in item.params).length,
        references: reply.filter((item) => item.type === 'action' && item.name === 'wb_refer')
          .length,
      };
    };
    expect(WORKLOAD_RUNS.map(additions)).toEqual([
      { groups: 0, references: 0 },
      { groups: 5, references: 0 },
      { groups: 0, references: 1 },
      { groups: 0, references: 1 },
      { groups: 0, references: 1 },
    ]);
  });

  it('nothing is written outside the scratch directory, and no image or video is asked for', async () => {
    expect(resolve(scratch).startsWith(resolve(tmpdir()))).toBe(true);
    // The pipeline's own classrooms folder IS the scratch directory, and the narration
    // phase made its audio folder there and nowhere else.
    const { CLASSROOMS_DIR } = await import('@/lib/server/classroom-storage');
    expect(CLASSROOMS_DIR).toBe(resolve(scratch));
    expect(existsSync(join(scratch, STAGE_ID, 'audio'))).toBe(true);
    expect(input).not.toHaveProperty('enableImageGeneration');
    expect(input).not.toHaveProperty('enableVideoGeneration');
  });

  it('run A is a real base: a board was generated, cut twice, and narrated', () => {
    const base = result('A');
    // The Writer was offered the board of g5.v16: the prompt holds its section, with the
    // values of this build filled in (a stale build would leave `{{…}}` in it).
    expect(base.writerPrompt).toContain('There is no bottom limit.');
    expect(base.writerPrompt).toContain('wb_refer');
    expect(base.writerPrompt).not.toContain('{{');
    // A board was stored, in the expandable format, with the five drawings as written.
    expect(boardFormatOf(base.actions as unknown as BoardOperation[])).toBe('expandable');
    expect(
      base.actions
        .filter((action) => action.type.startsWith('wb_draw_'))
        .map((action) => [action.elementId, action.y]),
    ).toEqual([
      ['wb_1', 40],
      ['wb_2', 140],
      ['wb_3', 240],
      ['wb_4', 340],
      ['wb_5', 620],
    ]);
    expect(base.actions.find((action) => action.elementId === 'wb_5')!.y as number).toBeGreaterThan(
      WB_WINDOW.height - 20.5,
    );
    // By hand. Four sentences. The third is cut at each of its two anchors, so it is three
    // parts: 4 + 2 = 6 speech parts. Each part is one narration job.
    expect(speechOf(base.actions)).toHaveLength(6);
    expect(
      speechOf(base.actions)
        .map((action) => action.text)
        .join(' ')
        .replace(/\s+/g, ' '),
    ).toBe(WORKLOAD_SPEECH.join(' '));
    expect(speechOf(base.actions).filter((action) => action.id.includes('__cue'))).toHaveLength(2);
    // No anchor is left on a stored action, and none was dropped (the note is written only
    // when one is).
    expect(JSON.stringify(base.actions)).not.toContain('"anchor"');
    expect(base.issues.filter((issue) => issue.code === 'AUTHORED_CUES_PLACED')).toEqual([]);
    // Every compared count is above zero in the base, so "equal" below is never 0 = 0: one
    // planner call, one model resolution, one call for the slide and one for its actions.
    expect(base.planner).toBe(1);
    expect(base.resolved).toEqual({ 'generate-classroom': 1 });
    expect(base.calls).toEqual({ 'Writer: slide content': 1, 'Writer: slide actions': 1 });
    expect(base.ttsJobs).toBe(6);
    expect(base.ttsSummary).toMatchObject({ generated: 6, reused: 0, skipped: 0, failed: 0 });
    expect(base.network).toBe(0);
  });

  it.each(['B', 'C', 'D', 'E'] as const)(
    'run %s: the same calls of every provider kind, the same speech parts, cuts and narration jobs as run A',
    (run) => {
      const base = result('A');
      const other = result(run);
      // Calls per provider kind. The reviewer is not a call of this pipeline: the Academic
      // Checker reads a package after generation. What it would be given is compared below.
      expect(other.planner).toBe(base.planner);
      expect(other.calls).toEqual(base.calls);
      expect(other.resolved).toEqual(base.resolved);
      expect(other.network).toBe(0);
      // Speech actions and speech parts after cue placement: equal, and no extra clip.
      expect(speechOf(other.actions).map((action) => action.text)).toEqual(
        speechOf(base.actions).map((action) => action.text),
      );
      expect(speechOf(other.actions).map((action) => action.id.includes('__cue'))).toEqual(
        speechOf(base.actions).map((action) => action.id.includes('__cue')),
      );
      // Anchors placed and dropped.
      expect(JSON.stringify(other.actions)).not.toContain('"anchor"');
      expect(other.issues.filter((issue) => issue.code === 'AUTHORED_CUES_PLACED')).toEqual([]);
      // Narration jobs, and reused clips.
      expect(other.ttsJobs).toBe(base.ttsJobs);
      const counts = (summary: RunResult['ttsSummary']) =>
        summary && {
          generated: summary.generated,
          reused: summary.reused,
          skipped: summary.skipped,
          failed: summary.failed,
        };
      expect(counts(other.ttsSummary)).toEqual({ generated: 6, reused: 0, skipped: 0, failed: 0 });
      expect(counts(other.ttsSummary)).toEqual(counts(base.ttsSummary));
      // The reviewer's board input: the text of the board is the same.
      expect(lectureBoardLines(other.actions)).toEqual(lectureBoardLines(base.actions));
      expect(lectureBoardLines(base.actions).length).toBe(5);
    },
  );

  it('the stored order: every drawing keeps its cut, and a reference lands with the drawing before it', () => {
    // By hand. Step 2 is [e3 anchored, e4 anchored, sentence]. Each anchored drawing goes to
    // its own cut of the sentence: part, e3, part, e4, part. A reference is transparent to
    // that: it follows the anchored drawing stored before it to that drawing's cut.
    const stepTwo = (run: WorkloadRun) => {
      const { actions } = result(run);
      const from = actions.findIndex((action) => action.elementId === 'wb_3');
      const to = actions.findIndex((action) => action.elementId === 'wb_5');
      // From the sentence part that now stands before the first anchored drawing, up to
      // the drawing of the next step.
      return typesOf(actions.slice(from - 1, to));
    };
    const cut = ['speech', 'wb_draw_latex', 'speech', 'wb_draw_text', 'speech'];
    expect(stepTwo('A')).toEqual(cut);
    expect(stepTwo('B')).toEqual(cut);
    // C: the reference opens the next step, at the start of its sentence.
    expect(stepTwo('C')).toEqual([...cut, 'wb_refer']);
    // D: right after the second anchored drawing, at that drawing's cut.
    expect(stepTwo('D')).toEqual([
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_text',
      'wb_refer',
      'speech',
    ]);
    // E: between the two anchored drawings, at the first one's cut.
    expect(stepTwo('E')).toEqual([
      'speech',
      'wb_draw_latex',
      'wb_refer',
      'speech',
      'wb_draw_text',
      'speech',
    ]);
    // The references are stored with the minted ids of what they name.
    const references = (run: WorkloadRun) =>
      result(run)
        .actions.filter((action) => action.type === 'wb_refer')
        .map((action) => action.elementIds);
    expect(references('A')).toEqual([]);
    expect(references('B')).toEqual([]);
    expect(references('C')).toEqual([['wb_1']]);
    expect(references('D')).toEqual([['wb_2']]);
    expect(references('E')).toEqual([['wb_2']]);
    // B: one named group; every other run: the groups detection gives.
    expect(
      result('B')
        .actions.filter((action) => action.type.startsWith('wb_draw_'))
        .map((action) => action.groupId),
    ).toEqual(['wbg_1', 'wbg_1', 'wbg_1', 'wbg_1', 'wbg_1']);
    expect(
      result('A')
        .actions.filter((action) => action.type.startsWith('wb_draw_'))
        .map((action) => action.groupId),
    ).toEqual(['wbg_1', 'wbg_1', 'wbg_2', 'wbg_2', 'wbg_3']);
  });

  it('the guard, the checker, the standalone check and the pre-flight call no provider', async () => {
    const { normalizeLectureBoard, parseActionsFromStructuredOutput } = generation;
    const { screenLectureBoardValidation } =
      await import('@/lib/server/teaching-package/lecture-board-validation-screen');
    const { boardStandaloneOf } =
      await import('@/lib/server/teaching-package/lecture-board-standalone');
    const { boardPreflightOf } =
      await import('@/lib/server/teaching-package/lecture-board-preflight');
    const counted = () => ({
      model: mocks.callLLM.mock.calls.length,
      resolved: mocks.resolveModel.mock.calls.length,
      planner: mocks.planner.mock.calls.length,
      narration: mocks.synthesize.mock.calls.length,
      network: networkCalls,
    });
    const before = counted();
    // Run E's reply: a reference between two anchored drawings.
    const parsed = (
      parseActionsFromStructuredOutput as unknown as (...args: unknown[]) => unknown[]
    )(JSON.stringify(workloadReply('E')), 'slide', undefined, undefined, ['wb_refer']);
    let findings: unknown = { codes: [] };
    const guarded = normalizeLectureBoard(
      parsed as never,
      {
        eligible: true,
        profile: 'g5.v16',
        onBoardFindings: (found: unknown) => {
          findings = found;
        },
      } as never,
    ) as unknown as StoredAction[];
    expect(guarded.filter((action) => action.type === 'wb_refer')).toHaveLength(1);
    expect(counted()).toEqual(before);
    const scene = { id: 'scene-calls', content: { type: 'slide', elements: [] }, actions: guarded };
    screenLectureBoardValidation(scene as never, {
      mode: 'enforce',
      sourceTexts: [input.sourceUnits[0]!.text],
      subjectCode: 'MATH',
      guardFindings: findings as never,
      teachingModel: V16,
    });
    expect(counted()).toEqual(before);
    expect(boardStandaloneOf(guarded).state).toBe('unknown');
    expect(counted()).toEqual(before);
    expect(boardPreflightOf(guarded as never)).toEqual([]);
    expect(counted()).toEqual(before);
  });
});
