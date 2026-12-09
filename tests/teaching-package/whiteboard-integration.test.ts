/**
 * Vertical expandable whiteboard, plan v1.4, phase PI (integration). The state-check file of
 * plan §9.2, and the round trips of the full tip.
 *
 * What runs depends on the tree, which is read first and never guessed from behaviour
 * (`probeWhiteboardTree`): S2 is the tip; S1 is the tip with the guard series reverted; S3
 * the tip with the one P7b commit reverted; S4 both. `WB_PI_STATE`, when given, must name
 * the probed state.
 *
 * - every state: the state checks C1 to C13, on the new-format documents that were written
 *   at S2 through the real write endpoints and exported once
 *   (`e2e/fixtures/whiteboard-stored-documents.s2.json`), loaded here as stored rows; the
 *   rows of the difference table of plan §4.12 held closed; the legacy runtime with
 *   new-format data; the screen's half of the code table of plan §4.5;
 * - S2 and S3 (the guard series is in the tree): the round trips, from a Writer-shaped
 *   reply to the player, and the guard's half of the code table.
 *
 * `WB_PI_WRITE_FIXTURES=1` (S2 only) writes the two exported files again. Without it every
 * run at S2 and S3 builds the documents again and compares them with the files.
 *
 * Every expected value is stated by hand in `e2e/fixtures/whiteboard-boards.ts`.
 * No provider is called: the model seam is a stub that counts, and every other seam fails
 * the test when it is reached. This file imports nothing that the P7b commit or the guard
 * series adds: their strings are literals, and their one export is looked up by name.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stubs = vi.hoisted(() => ({
  /** Calls to the model boundary of the app. Must stay 0. */
  llm: 0,
  /** Calls to the backend stub, by method. */
  kafuo: { checkLearnerAccess: 0, activityReleases: 0 } as Record<string, number>,
  /** Anything else that was reached and must not be. */
  forbidden: [] as string[],
}));

vi.mock('@/lib/ai/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/llm')>()),
  callLLM: async () => {
    stubs.llm += 1;
    throw new Error('PI: the model boundary was called');
  },
}));
vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>();
  const client = {
    async checkLearnerAccess() {
      stubs.kafuo.checkLearnerAccess! += 1;
      return { allowed: true };
    },
    async activityReleases() {
      stubs.kafuo.activityReleases! += 1;
      return [];
    },
  };
  return {
    ...actual,
    // A strict stub: the two reads a learner read may make, and nothing else.
    getKafuoIntegrationClient: () =>
      new Proxy(client, {
        get(target, name) {
          if (name in target) return target[name as keyof typeof target];
          if (name === 'then') return undefined;
          return () => {
            stubs.forbidden.push(`kafuo.${String(name)}`);
            throw new Error(`PI: the backend stub was asked for ${String(name)}`);
          };
        },
      }),
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
// The four client modules the two engines import; replaced as every engine test does.
vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({ whiteboard: { get: () => ({ success: false }) } }),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ pushSnapshot: vi.fn() }) },
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

import {
  boardFormatOf,
  boardStateAt,
  lectureStepRun,
  type BoardOperation,
  type BoardState,
} from '@openmaic/dsl';
import * as generation from '@openmaic/generation';
import { HttpDocumentStore } from '@openmaic/storage';

import { endLectureBoard, lectureBoardFramePresented } from '@/lib/action/lecture-board';
import type { AppDocument, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import {
  bindStageSceneRevs,
  clearStageSceneRevs,
  expectedSceneRevsHeader,
  fetchSceneRevisions,
  manifestSceneRevs,
  revisionAwareFetch,
  withExpectedSceneRevs,
} from '@/lib/persistence/scene-revision-registry';
import { ensureTeachingPackageSchema } from '@/lib/persistence/teaching-package';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import {
  boardValidationInputDigest,
  isRoutineGuardCode,
  screenLectureBoardValidation,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Action } from '@/lib/types/action';
import type { AppScene, SceneVisualValidation } from '@/lib/types/stage';

import { useDisposableGrantSecret } from '../../e2e/fixtures/signed-grants';
import {
  boardDocumentOf,
  boardFlowContext,
  boardOutlineOf,
  boardSceneOf,
  boardSlideContentOf,
  canonicalJson,
  declaredWhiteboardState,
  EXPORTED_FIXTURES,
  exportStoredRows,
  grantCookieOf,
  GUARD_CODES_OUTSIDE_THE_TABLE,
  LEGACY_SCENE_ID,
  loadStoredRows,
  mintAuthoringGrantFor,
  mintLearnerClaimGrant,
  mintStaffPreviewClaimGrant,
  NON_ROUTINE_GUARD_CODES,
  PINNED_BOARD_ACTIONS,
  PINNED_SCENE_ID,
  pinnedDocument,
  probeWhiteboardTree,
  ROUTINE_GUARD_CODES,
  seedPackageVersion,
  serviceDocumentStore,
  V15,
  V16,
  WB_CAPABILITIES_HEADER,
  WB_CAPABILITY_TOKEN,
  WB_RUNTIME_EXPANDABLE,
  WB_RUNTIME_HEADER,
  WB_STAGES,
  WB_WINDOW,
  withoutBoardAdditions,
  WRITER_FIXTURES,
  writerFixture,
  type ExpectedState,
  type StoredRows,
  type WbGrant,
  type WbTarget,
  type WriterFixture,
  type WriterItem,
} from '../../e2e/fixtures/whiteboard-boards';
import {
  sampledBoxOverlap,
  SAMPLING_TOLERANCE,
} from '../../packages/@openmaic/dsl/test/board-sampling-reference';
import { lesson336StoredLegacyBoards } from '../fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards';
import { runScene, type Run } from '../playback/expandable-board-harness';
import { ensureDocumentSchema, ensureStageMetaSchema } from './helpers';

// ── The tree ────────────────────────────────────────────────────────────────────────────

const ROOT = process.cwd();
const TREE = probeWhiteboardTree(ROOT, generation as unknown as Record<string, unknown>);
const STATE = TREE.state;
const DECLARED = declaredWhiteboardState();
/** The guard series is in the tree: `g5.v16` generation writes the expandable format. */
const HAS_GUARD = STATE === 'S2' || STATE === 'S3';
/** The P7b commit is in the tree: a Staff Preview read may carry the board. */
const HAS_P7B = STATE === 'S1' || STATE === 'S2';
/** Writes the two exported fixture files again. At S2 only. */
const WRITE_FIXTURES = process.env.WB_PI_WRITE_FIXTURES === '1';

const STORED_DOCUMENTS_FILE = 'e2e/fixtures/whiteboard-stored-documents.s2.json';
const PINNED_BASELINE_FILE = 'e2e/fixtures/whiteboard-pinned-read-baseline.json';

describe('[S1][S2][S3][S4] the tree this file runs on', () => {
  it('is one of the four code states of plan §9.2, built whole, with its own built packages', () => {
    expect(TREE.problems).toEqual([]);
    expect(['S1', 'S2', 'S3', 'S4']).toContain(STATE);
  });

  it('is the state that was asked for (WB_PI_STATE), when one was', () => {
    // A run that asks for the checks of one state on the tree of another is a mistake of
    // the run, and never a silent pass.
    if (DECLARED !== null) expect(`asked for ${DECLARED}`).toBe(`asked for ${STATE}`);
  });

  it('writes the exported fixtures only at S2', () => {
    if (WRITE_FIXTURES) expect(STATE).toBe('S2');
  });
});

// ── Shared helpers ──────────────────────────────────────────────────────────────────────

type Stored = Record<string, unknown> & { id: string; type: string };
interface GuardFindings {
  codes: string[];
  details?: {
    code: string;
    rule: string;
    outcome: string;
    corrected?: Record<string, unknown>;
  }[];
  summary?: { code: string; count: number; rules?: string[]; outcome: string }[];
}
type StoredScene = Omit<AppScene, 'actions'> & {
  actions: Stored[];
  visualValidation?: SceneVisualValidation;
};

const asOps = (actions: readonly unknown[]): BoardOperation[] =>
  actions as unknown as BoardOperation[];
const boardOf = (actions: readonly Stored[]) =>
  actions.filter((action) => action.type.startsWith('wb_'));
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The guard gives every board action a random id; a stored list is named by position. */
const namedByPosition = (fixture: WriterFixture, actions: readonly unknown[]): Stored[] =>
  actions.map((action, index) => ({
    ...(action as Stored),
    id: `${fixture.id.toLowerCase()}-a${String(index).padStart(2, '0')}`,
  }));

/**
 * Legs 1 and 2: the Writer's reply through the REAL slide action generation of the built
 * package (the parse, the admission of a reference by name, the `g5.v16` guard). The model
 * is a stub that returns the reply and counts its calls.
 */
async function generateBoard(fixture: WriterFixture, reply: readonly WriterItem[] = fixture.reply) {
  const found: GuardFindings[] = [];
  let calls = 0;
  const actions = await generation.generateSceneActions(
    boardOutlineOf(fixture) as never,
    boardSlideContentOf(fixture) as never,
    async () => {
      calls += 1;
      return JSON.stringify(reply);
    },
    {
      boardTeaching: true,
      boardV16: true,
      flowContext: boardFlowContext(),
      onBoardFindings: (findings: unknown) => found.push(findings as GuardFindings),
    } as never,
  );
  return {
    actions: namedByPosition(fixture, actions),
    findings: found[0] ?? ({ codes: [] } as GuardFindings),
    reports: found.length,
    calls,
  };
}

/** Leg 3: the contract screen. Leg 4: the checker, the standalone check and the pre-flight. */
function screenBoard(
  fixture: WriterFixture,
  actions: Stored[],
  findings: GuardFindings,
  stageId = 'stage-wbpi-screen',
  order = 1,
) {
  const contract = screenDevelopmentVisualActions({ actions }, V16, { sacredQuotes: [] });
  const scene = boardSceneOf(stageId, fixture.sceneId, order, fixture.title, [
    ...(contract.actions as Stored[]),
  ]) as unknown as StoredScene;
  const outcome = screenLectureBoardValidation(scene as never, {
    mode: 'enforce',
    sourceTexts: [fixture.source],
    subjectCode: 'MATH',
    guardFindings: findings as never,
    teachingModel: V16,
  });
  return { contract: contract.actions as Stored[], scene, outcome };
}

const drawingsOf = (actions: readonly Stored[]) =>
  actions.filter((action) => action.type.startsWith('wb_draw_'));
const referencesOf = (actions: readonly Stored[]) =>
  actions.filter((action) => action.type === 'wb_refer').map((action) => action.elementIds);
const boxOf = (action: Stored) => ({
  x: action.x as number,
  y: action.y as number,
  width: action.width as number,
  height: action.height as number,
});

/** What of a state the fixtures state by hand. */
const stated = (state: BoardState | null) =>
  state && {
    lifecycle: state.lifecycle,
    live: [...state.live.keys()],
    deleted: [...state.deleted].sort(),
    extent: state.extent,
    view: state.view,
  };
const expectedState = (state: ExpectedState) => ({
  lifecycle: state.lifecycle,
  live: state.live,
  deleted: [...state.deleted].sort(),
  extent: state.extent,
  view: state.view,
});
/** The whole state, as the fold and the player are compared. */
const whole = (state: BoardState | null) =>
  state && {
    format: state.format,
    lifecycle: state.lifecycle,
    live: [...state.live.entries()],
    unnamed: state.unnamed,
    bindings: [...state.bindings.entries()],
    deleted: [...state.deleted].sort(),
    extent: state.extent,
    target: state.target,
    view: state.view,
    events: state.events,
  };

// ── The player (the real engines, the fake clock) ───────────────────────────────────────

let runs: Run[] = [];
function player(actions: readonly Stored[], runtime: 'legacy' | 'expandable'): Run {
  const run = runScene(actions as unknown as Action[], {}, { runtime });
  runs.push(run);
  return run;
}
function closePlayer(run: Run): void {
  run.dispose();
  runs = runs.filter((entry) => entry !== run);
  endLectureBoard();
}
const windowIs = (height: number): void =>
  lectureBoardFramePresented({ boardId: 'no-board', view: 0, windowHeight: height });

function startPlayerClock(): void {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  windowIs(WB_WINDOW.height);
}
function stopPlayerClock(): void {
  for (const run of runs) run.dispose();
  runs = [];
  endLectureBoard();
  windowIs(WB_WINDOW.height);
  vi.useRealTimers();
}

interface Drawn {
  left: number;
  top: number;
  width: number;
  height: number;
}
/**
 * Linear play of a whole scene on the reading timer (no clip), in steps of 50 ms. `drawn`:
 * every element the store's lecture board ever held, where it was first drawn. `open`:
 * whether the board was open when each sentence started.
 */
async function playLinear(actions: readonly Stored[], runtime: 'legacy' | 'expandable') {
  const run = player(actions, runtime);
  const drawn = new Map<string, Drawn>();
  const open: boolean[] = [];
  const unsubscribe = useCanvasStore.subscribe((state) => {
    for (const element of state.lectureBoard?.whiteboard.elements ?? []) {
      if (drawn.has(element.id)) continue;
      const { left, top, width, height } = element as unknown as Drawn;
      drawn.set(element.id, { left, top, width, height });
    }
  });
  run.engine.start();
  for (let step = 0; step < 8000 && run.engine.getMode() !== 'idle'; step += 1) {
    await vi.advanceTimersByTimeAsync(50);
    while (open.length < run.spoken.length) open.push(run.record()?.open === true);
  }
  unsubscribe();
  expect(run.engine.getMode()).toBe('idle');
  return { run, drawn, open };
}

// ── The world: one private in-memory database, the real routes, a browser's two halves ──

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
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

/** One request a client half sent, and what the server answered in its headers. */
interface Exchange {
  method: string;
  path: string;
  capabilities: string | null;
  status: number;
  runtime: string | null;
}

interface RoundTripScene {
  fixture: WriterFixture;
  generated: Awaited<ReturnType<typeof generateBoard>>;
  screened: ReturnType<typeof screenBoard>;
}
interface RoundTripStage {
  target: WbTarget;
  /** What generation stored, read from the database before any endpoint wrote. */
  generated: Map<string, StoredScene>;
  /** The status of the whole-document save, and of each scene save. */
  documentSave: number;
  sceneSaves: Map<string, number>;
  /** What is stored after both endpoints wrote the documents back unchanged. */
  stored: Map<string, StoredScene>;
}

const RT = {
  draft: {
    tenantId: 'tenant-wbpi',
    versionId: 'tpv-wbpi-rt-draft',
    stageId: 'stage-wbpi-rt-draft',
  },
  approved: {
    tenantId: 'tenant-wbpi',
    versionId: 'tpv-wbpi-rt-approved',
    stageId: 'stage-wbpi-rt-approved',
  },
  pinned: {
    tenantId: 'tenant-wbpi',
    versionId: 'tpv-wbpi-rt-pinned',
    stageId: 'stage-wbpi-rt-pinned',
  },
  more: { tenantId: 'tenant-wbpi', versionId: 'tpv-wbpi-rt-more', stageId: 'stage-wbpi-rt-more' },
} as const;

/** The capability strings a browser tab that kept an old bundle still sends. */
const STILL_SENT_DOCUMENT = `activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1,${WB_CAPABILITY_TOKEN}`;
const STILL_SENT_SCENE = `attempt_release_v1,${STILL_SENT_DOCUMENT}`;

const world = {
  pool: null as unknown as PGlitePool,
  restoreSecret: () => {},
  /** The real handlers, of the module graph the database was registered in. */
  persistence: null as unknown as (
    request: Request,
    options: { poolFactory: () => never },
  ) => Promise<Response>,
  stageMeta: null as unknown as (
    request: NextRequest,
    context: { params: Promise<{ stageId: string }> },
  ) => Promise<Response>,
  sceneRevisions: null as unknown as (
    request: NextRequest,
    context: { params: Promise<{ id: string }> },
  ) => Promise<Response>,
  /** The browser's cookie jar: the grant cookie of the session in the tab. */
  jar: { cookie: '' },
  exchanges: [] as Exchange[],
  /** The editor's document store: the real HTTP store against the real route. */
  editor: null as unknown as HttpDocumentStore<AppScene, AppStage>,
  lastStatus: 0,
  lastBody: '',
  roundTrip: {
    scenes: new Map<string, RoundTripScene>(),
    stages: new Map<string, RoundTripStage>(),
    rows: null as StoredRows | null,
  },
  committed: null as { rows: StoredRows } | null,
  /** The rows the state data was loaded from. */
  rows: null as StoredRows | null,
  pinned: {} as Record<string, { status: number; runtime: string | null; text: string }>,
  /** The browser half: modules loaded after the page's globals exist. */
  client: null as unknown as {
    documents: typeof import('@/lib/document-store');
    signal: typeof import('@/lib/classroom/stage-ownership-signal');
    stageMeta: typeof import('@/lib/classroom/stage-meta-client');
    attemptHold: typeof import('@/lib/playback/attempt-hold');
  },
};

// A page's globals exist only while a client half runs, and never while the server does.
const PAGE_GLOBALS = ['window', 'document', 'localStorage'] as const;
const originalGlobals = new Map<string, PropertyDescriptor | undefined>(
  [...PAGE_GLOBALS, 'fetch'].map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]),
);
const setGlobal = (name: string, value: unknown): void => {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};
const restoreGlobal = (name: string): void => {
  const original = originalGlobals.get(name);
  if (original) Object.defineProperty(globalThis, name, original);
  else delete (globalThis as Record<string, unknown>)[name];
};
let page: Record<(typeof PAGE_GLOBALS)[number], unknown> | null = null;
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => void values.delete(key),
    setItem: (key: string, value: string) => void values.set(key, String(value)),
  } as Storage;
}
/** A tab that holds `grant`: its cookie jar, and the readable companion cookie. */
function openTab(grant: WbGrant): void {
  world.jar.cookie = grantCookieOf(grant);
  page = {
    window: {},
    document: {
      cookie: `teaching_package_learner_key=${encodeURIComponent(grant.payload.learnerKey)}`,
    },
    localStorage: memoryStorage(),
  };
  for (const name of PAGE_GLOBALS) setGlobal(name, page[name]);
}
function closeTab(): void {
  page = null;
  for (const name of PAGE_GLOBALS) restoreGlobal(name);
  world.jar.cookie = '';
}
/** The server never sees a page's globals. */
async function asServer<T>(work: () => Promise<T>): Promise<T> {
  const held = page;
  for (const name of PAGE_GLOBALS) restoreGlobal(name);
  try {
    return await work();
  } finally {
    if (held && page === held) for (const name of PAGE_GLOBALS) setGlobal(name, held[name]);
  }
}

/** The one network of this file: the three routes of this process, and nothing else. */
async function route(url: URL, init: RequestInit, headers: Headers): Promise<Response> {
  const poolFactory = () => world.pool as never;
  if (url.pathname.startsWith('/api/persistence/')) {
    return world.persistence(new Request(url, { ...init, headers }), { poolFactory });
  }
  const meta = /^\/api\/stage-meta\/([^/]+)$/.exec(url.pathname);
  if (meta) {
    const stageId = decodeURIComponent(meta[1]!);
    return world.stageMeta(new NextRequest(url, { headers }), {
      params: Promise.resolve({ stageId }),
    });
  }
  const revisions = /^\/api\/stages\/([^/]+)\/scene-revisions$/.exec(url.pathname);
  if (revisions) {
    return world.sceneRevisions(new NextRequest(url, { headers }), {
      params: Promise.resolve({ id: decodeURIComponent(revisions[1]!) }),
    });
  }
  stubs.forbidden.push(`fetch ${url.href}`);
  throw new Error(`PI: a request left the process: ${url.href}`);
}

/** The `fetch` of the browser: same origin, the jar's cookie, every exchange recorded. */
const browserFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, 'http://localhost');
  if (url.origin !== 'http://localhost') {
    stubs.forbidden.push(`fetch ${url.href}`);
    throw new Error(`PI: a request left the process: ${url.href}`);
  }
  const headers = new Headers(init.headers);
  if (world.jar.cookie) headers.set('cookie', world.jar.cookie);
  const { credentials: _credentials, cache: _cache, ...rest } = init;
  const response = await asServer(() => route(url, rest, headers));
  world.exchanges.push({
    method: (init.method ?? 'GET').toUpperCase(),
    path: url.pathname.replace('/api/persistence', ''),
    capabilities: headers.get(WB_CAPABILITIES_HEADER),
    status: response.status,
    runtime: response.headers.get(WB_RUNTIME_HEADER),
  });
  world.lastStatus = response.status;
  world.lastBody = response.status >= 400 ? await response.clone().text() : '';
  return response;
}) as typeof fetch;

/** A read made by hand: the cookie and the capability header exactly as given. */
async function read(path: string, grant: WbGrant, capabilities?: string, method = 'GET') {
  const url = new URL(`http://localhost/api/persistence${path}`);
  const headers = new Headers({
    cookie: grantCookieOf(grant),
    ...(capabilities === undefined ? {} : { [WB_CAPABILITIES_HEADER]: capabilities }),
  });
  const response = await route(url, { method }, headers);
  return {
    status: response.status,
    runtime: response.headers.get(WB_RUNTIME_HEADER),
    text: await response.text(),
  };
}

/** What is stored, read straight from the database. */
async function storedScene(stageId: string, sceneId: string): Promise<StoredScene | null> {
  const result = await world.pool.query(
    'SELECT data FROM document_scenes WHERE stage_id = $1 AND id = $2',
    [stageId, sceneId],
  );
  const row = result.rows[0] as { data: unknown } | undefined;
  if (!row) return null;
  return (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) as StoredScene;
}

/** The editor opening a Stage: the document, and the scene revisions it is based on. */
async function openInEditor(stageId: string): Promise<AppDocument> {
  const document = await world.editor.loadDocument(stageId);
  const manifest = await fetchSceneRevisions(stageId, browserFetch);
  bindStageSceneRevs(stageId, manifestSceneRevs(manifest!));
  return document as unknown as AppDocument;
}

const digestOf = (scene: { id: string; actions?: unknown }) =>
  boardValidationInputDigest({
    sceneId: scene.id,
    teachingModel: V16,
    actions: (scene.actions ?? []) as unknown[],
  });

/**
 * One stored legacy board of lesson 336, from the frozen fixture: the first whose slide asks
 * the learner nothing (no pause). A slide with a try is a held scene, and a held scene
 * delivers no board action before its release, whatever the format of its board.
 */
const frozenLegacyBoard = (): Stored[] =>
  lesson336StoredLegacyBoards().find(
    (board) => !board.actions.some((action) => (action.type as string) === 'pause'),
  )!.actions as unknown as Stored[];
const legacyScene = (stageId: string): AppScene =>
  boardSceneOf(stageId, LEGACY_SCENE_ID, 9, 'درس 336', frozenLegacyBoard());

/** Stored rows under other Stage and version names: every id is a plain string of the row. */
const renamed = (rows: StoredRows, from: string, to: string): StoredRows =>
  JSON.parse(JSON.stringify(rows).split(from).join(to)) as StoredRows;

async function buildRoundTrip(): Promise<void> {
  const service = serviceDocumentStore(world.pool);
  // Legs 1 to 4 for every fixture.
  const sceneFor = async (fixture: WriterFixture, stageId: string, order: number) => {
    const generated = await generateBoard(fixture);
    const screened = screenBoard(fixture, generated.actions, generated.findings, stageId, order);
    return { fixture, generated, screened };
  };
  const stageOf = async (target: WbTarget, ids: readonly WriterFixture['id'][]) => {
    const scenes: RoundTripScene[] = [];
    for (const [index, id] of ids.entries()) {
      const scene = await sceneFor(writerFixture(id), target.stageId, index + 1);
      scenes.push(scene);
      if (target === RT.draft || target === RT.more) world.roundTrip.scenes.set(id, scene);
    }
    // Leg 5a: generation stores the document through the service's own store.
    await service.saveDocument(
      boardDocumentOf(
        target.stageId,
        `WB ${target.stageId}`,
        scenes.map((scene) => scene.screened.scene as unknown as AppScene),
      ),
    );
    await seedPackageVersion(world.pool, target, { model: V16, status: 'draft' });
    const generated = new Map<string, StoredScene>();
    for (const scene of scenes) {
      generated.set(scene.fixture.id, (await storedScene(target.stageId, scene.fixture.sceneId))!);
    }
    // Leg 5b: an author opens it and saves it back, unchanged, through BOTH write endpoints.
    world.jar.cookie = grantCookieOf(mintAuthoringGrantFor(target, 'edit'));
    const document = await openInEditor(target.stageId);
    await world.editor.saveDocument(document as never);
    const documentSave = world.lastStatus;
    const sceneSaves = new Map<string, number>();
    for (const scene of document.scenes) {
      await world.editor.putScene(target.stageId, scene as AppScene);
      sceneSaves.set(scene.id, world.lastStatus);
    }
    world.jar.cookie = '';
    clearStageSceneRevs(target.stageId);
    const stored = new Map<string, StoredScene>();
    for (const scene of scenes) {
      stored.set(scene.fixture.id, (await storedScene(target.stageId, scene.fixture.sceneId))!);
    }
    world.roundTrip.stages.set(target.stageId, {
      target,
      generated,
      documentSave,
      sceneSaves,
      stored,
    });
  };
  await stageOf(RT.draft, EXPORTED_FIXTURES);
  await stageOf(RT.approved, EXPORTED_FIXTURES);
  await stageOf(RT.more, ['W2', 'W4', 'W5', 'W7']);
  // The pinned package: a legacy board, stored as generation stored one before the feature.
  const pinned = pinnedDocument();
  await service.saveDocument(
    JSON.parse(
      JSON.stringify(pinned).split(WB_STAGES.pinned.stageId).join(RT.pinned.stageId),
    ) as AppDocument,
  );
  const fresh = await exportStoredRows(world.pool, [
    RT.draft.stageId,
    RT.approved.stageId,
    RT.pinned.stageId,
  ]);
  world.roundTrip.rows = renamed(fresh, 'stage-wbpi-rt-', 'stage-wbpi-');
}

/** The six pinned-version reads of C8. */
async function readPinned() {
  const { pinned } = WB_STAGES;
  const preview = mintAuthoringGrantFor(pinned, 'preview');
  const learner = mintLearnerClaimGrant(pinned, V15.version);
  const staff = mintStaffPreviewClaimGrant(pinned, V15.version);
  const document = `/documents/${pinned.stageId}`;
  const scene = `${document}/scenes/${PINNED_SCENE_ID}`;
  return {
    'preview, document': await read(document, preview),
    'preview, scene': await read(scene, preview),
    'ordinary learner, document': await read(document, learner, STILL_SENT_DOCUMENT),
    'ordinary learner, scene': await read(scene, learner, STILL_SENT_SCENE),
    'staff preview with the token, document': await read(document, staff, STILL_SENT_DOCUMENT),
    'staff preview with the token, scene': await read(scene, staff, STILL_SENT_SCENE),
  };
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', `postgres://wb-pi-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'wb-pi-service-key');
  vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
  world.restoreSecret = useDisposableGrantSecret().restore;

  const db = new PGlite();
  await db.waitReady;
  world.pool = new PGlitePool(db);
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  await getServerPersistenceProvider(process.env.DATABASE_URL!, () => world.pool as never);
  await ensureDocumentSchema(world.pool as never);
  await ensureStageMetaSchema(world.pool as never);
  await ensureTeachingPackageSchema(world.pool as never);

  world.persistence = (await import('@/app/api/persistence/[...path]/route'))
    .handlePersistenceRequest as never;
  world.stageMeta = (await import('@/app/api/stage-meta/[stageId]/route')).GET as never;
  world.sceneRevisions = (await import('@/app/api/stages/[id]/scene-revisions/route')).GET as never;
  world.editor = new HttpDocumentStore<AppScene, AppStage>({
    baseUrl: '/api/persistence',
    headers: async (context) => withExpectedSceneRevs({}, context),
    fetch: revisionAwareFetch(browserFetch),
    validateScene: validateAppScene,
    validateStage: validateAppStage,
  });

  // S2 and S3: the round trips build the documents again, from the Writer's replies.
  if (HAS_GUARD) await buildRoundTrip();

  const file = join(ROOT, STORED_DOCUMENTS_FILE);
  if (existsSync(file)) world.committed = JSON.parse(readFileSync(file, 'utf8'));
  if (WRITE_FIXTURES && STATE === 'S2') {
    world.committed = {
      rows: world.roundTrip.rows!,
    };
    writeFileSync(
      file,
      `${JSON.stringify(
        {
          header: {
            what: 'The stored rows of three Stages, written at code state S2 of plan §9.2: the new-format documents of the Writer fixtures W1, W3 and W6 (a draft and an approved g5.v16 package), stored by generation and then saved back through the whole-document and the per-scene write endpoints, and a pinned g5.v15 package with a legacy board.',
            writer:
              'tests/teaching-package/whiteboard-integration.test.ts, WB_PI_WRITE_FIXTURES=1, at S2. Every run at S2 and S3 builds the same rows again and compares them with this file.',
            load: 'Loaded as rows (no store, no validator) in every state: the way a rollback finds data written before it.',
          },
          rows: world.roundTrip.rows,
        },
        null,
        2,
      )}\n`,
    );
  }

  // Every state: the documents as a rollback finds them, as stored rows.
  world.rows = world.committed?.rows ?? null;
  if (world.rows) {
    await loadStoredRows(world.pool, world.rows);
    // The frozen legacy board of lesson 336 beside them, stored before the versions exist:
    // an approved version locks its Stage.
    const service = serviceDocumentStore(world.pool);
    await service.putScene(WB_STAGES.draft.stageId, legacyScene(WB_STAGES.draft.stageId));
    await service.putScene(WB_STAGES.approved.stageId, legacyScene(WB_STAGES.approved.stageId));
    await seedPackageVersion(world.pool, WB_STAGES.draft, { model: V16, status: 'draft' });
    await seedPackageVersion(world.pool, WB_STAGES.approved, { model: V16, status: 'approved' });
    await seedPackageVersion(world.pool, WB_STAGES.pinned, { model: V15, status: 'approved' });

    for (const [name, answer] of Object.entries(await readPinned())) world.pinned[name] = answer;
    if (WRITE_FIXTURES && STATE === 'S2') {
      writeFileSync(
        join(ROOT, PINNED_BASELINE_FILE),
        `${JSON.stringify(
          {
            header: {
              what: 'The response bodies of six reads of the pinned g5.v15 package of whiteboard-stored-documents.s2.json, as the persistence route answered them at code state S2. In S3 and S4 the route file is the trunk’s, so equality there is equality with the code before the feature.',
              writer:
                'tests/teaching-package/whiteboard-integration.test.ts, WB_PI_WRITE_FIXTURES=1, at S2.',
            },
            reads: Object.fromEntries(
              Object.entries(world.pinned).map(([name, answer]) => [
                name,
                { status: answer.status, sha256: sha256(answer.text), text: answer.text },
              ]),
            ),
          },
          null,
          2,
        )}\n`,
      );
    }
  }

  // The browser half: its modules are loaded after a page exists, as a browser loads them,
  // and with the `fetch` of the page. The server half keeps the module graph the database
  // was registered in.
  vi.resetModules();
  setGlobal('fetch', browserFetch);
  for (const name of PAGE_GLOBALS) {
    setGlobal(
      name,
      name === 'window' ? {} : name === 'document' ? { cookie: '' } : memoryStorage(),
    );
  }
  world.client = {
    documents: await import('@/lib/document-store'),
    signal: await import('@/lib/classroom/stage-ownership-signal'),
    stageMeta: await import('@/lib/classroom/stage-meta-client'),
    attemptHold: await import('@/lib/playback/attempt-hold'),
  };
  for (const name of PAGE_GLOBALS) restoreGlobal(name);
}, 240_000);

afterAll(async () => {
  for (const name of [...PAGE_GLOBALS, 'fetch']) restoreGlobal(name);
  clearStageSceneRevs();
  world.restoreSecret();
  vi.unstubAllEnvs();
  await world.pool?.end();
  // No provider, no request outside this process, and no backend method outside the two a
  // learner read may make.
  expect(stubs.llm).toBe(0);
  expect(stubs.forbidden).toEqual([]);
});

// ── Plan PI row, "Round trips on the full tip": the generation legs ─────────────────────

describe.runIf(HAS_GUARD)(
  `[${STATE}] round trips: a Writer-shaped reply through the g5.v16 guard, the contract screen and the checker`,
  () => {
    describe.each(WRITER_FIXTURES.map((fixture) => [fixture.id, fixture] as const))(
      '%s',
      (id, fixture) => {
        const trip = () => world.roundTrip.scenes.get(id)!;

        it('the guard stores the board the fixture states: types, minted ids, groups, places, references', () => {
          const board = trip().generated;
          expect(board.calls).toBe(1);
          expect(board.reports).toBe(1);
          expect(board.actions.map((action) => action.type)).toEqual(fixture.expected.types);
          expect(
            drawingsOf(board.actions).map((action) => ({
              elementId: action.elementId,
              groupId: action.groupId,
              type: action.type,
              ...boxOf(action),
            })),
          ).toEqual(fixture.expected.drawings.map(({ name: _name, ...drawing }) => drawing));
          expect(referencesOf(board.actions)).toEqual(fixture.expected.references);
          // Only a drawing stores a group id, and a reference stores its ids and nothing else.
          for (const action of board.actions) {
            if (!action.type.startsWith('wb_draw_')) expect(action).not.toHaveProperty('groupId');
            if (action.type === 'wb_refer') {
              expect(Object.keys(action).sort()).toEqual(['elementIds', 'id', 'type']);
            }
          }
          // No authored name is stored: every id of the board is a minted one.
          const text = JSON.stringify(boardOf(board.actions));
          for (const drawing of fixture.expected.drawings) {
            expect(text).not.toContain(`"${drawing.name}"`);
          }
          expect(boardFormatOf(asOps(board.actions))).toBe('expandable');
        });

        it('the guard reports what the fixture states, and removes nothing', () => {
          const { findings } = trip().generated;
          expect(findings.codes).toEqual(fixture.expected.guard.codes);
          const summary = Object.fromEntries(
            (findings.summary ?? []).map((entry) => [
              entry.code,
              { count: entry.count, rules: [...(entry.rules ?? [])].sort() },
            ]),
          );
          expect(summary).toEqual(fixture.expected.guard.summary);
          expect((findings.details ?? []).map((d) => [d.code, d.rule, d.outcome]).sort()).toEqual(
            [...fixture.expected.guard.details].sort(),
          );
        });

        it('the contract screen removes nothing, and the checker reads the guard’s board unchanged', () => {
          const { generated, screened } = trip();
          expect(screened.contract).toEqual(generated.actions);
          expect(screened.scene.actions).toEqual(generated.actions);
          expect(screened.outcome).toBe(fixture.expected.screen.outcome);
          const record = screened.scene.visualValidation;
          expect(record?.board?.codes ?? []).toEqual(fixture.expected.screen.boardCodes);
          expect(record?.boardStandalone).toMatchObject(fixture.expected.screen.standalone);
          // The pre-flight found nothing the player could not draw.
          expect(record?.boardPreflight).toBeUndefined();
        });

        it('the two detectors and the point-sampling reference each give the stated material pairs', () => {
          const { generated, screened } = trip();
          const byId = new Map(drawingsOf(generated.actions).map((a) => [a.elementId, a]));
          const stated = fixture.expected.materialPairs.map((pair) => [...pair].sort());
          // The guard: every pair it left is named by a detail, with both drawings.
          const guardPairs = (generated.findings.details ?? [])
            .filter((detail) => detail.code === 'WB_LAYOUT_UNRESOLVED')
            .flatMap((detail) =>
              Array.isArray(detail.corrected?.elementIds)
                ? [[...(detail.corrected.elementIds as string[])].sort()]
                : [],
            );
          expect(guardPairs).toEqual(stated);
          // The Whiteboard Checker, on the stored board, with its own walk.
          const checked = validateBoardActions(
            screened.scene.actions as never,
            {
              sourceTexts: [fixture.source],
              canvasLines: [],
              subjectCode: 'MATH',
              cursorLayout: true,
            } as never,
          );
          const checkerPairs = checked.findings
            .filter((f) => f.code === 'WB_LAYOUT_OVERLAP' || f.code === 'WB_LAYOUT_OCCLUSION')
            .map((finding) => [...finding.drawingIds].sort());
          expect(checkerPairs).toEqual(stated);
          // The reference, written apart from both: every pair of stored content boxes is
          // sampled; the stated pairs share at least 8 by 8, and no other pair shares both.
          const sampled: string[][] = [];
          const ids = [...byId.keys()] as string[];
          for (const [at, one] of ids.entries()) {
            for (const other of ids.slice(at + 1)) {
              const shared = sampledBoxOverlap(boxOf(byId.get(one)!), boxOf(byId.get(other)!));
              if (
                shared.sharedWidth >= 8 - SAMPLING_TOLERANCE &&
                shared.sharedHeight >= 8 - SAMPLING_TOLERANCE
              ) {
                sampled.push([one, other].sort());
              }
            }
          }
          expect(sampled).toEqual(stated);
          // Their agreement with each other is recorded here and is not the evidence: each
          // was compared with the hand-stated list above.
          expect({ guard: guardPairs, checker: checkerPairs, reference: sampled }).toEqual({
            guard: stated,
            checker: stated,
            reference: stated,
          });
        });

        it('the state fold over the stored board gives the stated state at every sentence', () => {
          const { actions } = trip().generated;
          for (const state of fixture.expected.states) {
            expect(actions[state.at]!.type).toBe('speech');
            expect(
              stated(boardStateAt(asOps(actions), state.at, WB_WINDOW)),
              `before action ${state.at}`,
            ).toEqual(expectedState(state));
          }
        });
      },
    );
  },
);

describe.runIf(HAS_GUARD)(
  `[${STATE}] round trips: the stored document, the validators and both write endpoints`,
  () => {
    const stages = () => [...world.roundTrip.stages.values()];

    it('generation’s document is accepted by the whole-document and by the per-scene endpoint, saved back unchanged', () => {
      expect(stages().map((stage) => stage.target.stageId)).toEqual([
        RT.draft.stageId,
        RT.approved.stageId,
        RT.more.stageId,
      ]);
      for (const stage of stages()) {
        expect(stage.documentSave, stage.target.stageId).toBeLessThan(300);
        expect(stage.sceneSaves.size).toBe(stage.stored.size);
        for (const [sceneId, status] of stage.sceneSaves) {
          expect(status, `${stage.target.stageId} ${sceneId}`).toBeLessThan(300);
        }
      }
    });

    it('what is stored after both saves is the guard’s board, action for action, with the record generation gave it', () => {
      let compared = 0;
      for (const stage of stages()) {
        for (const [id, stored] of stage.stored) {
          const fixture = writerFixture(id as WriterFixture['id']);
          const generated = stage.generated.get(id)!;
          // The guard's stored board is the endpoints' input and output, unchanged.
          expect(stored.actions, `${stage.target.stageId} ${id}`).toEqual(generated.actions);
          expect(drawingsOf(stored.actions).map((a) => [a.elementId, a.groupId, a.y])).toEqual(
            fixture.expected.drawings.map((d) => [d.elementId, d.groupId, d.y]),
          );
          // The record: the write validated the scene as stored and found what generation
          // found. A current record: its digest is the digest of the stored actions.
          const record = stored.visualValidation;
          expect(record?.boardStandalone).toEqual({
            ...fixture.expected.screen.standalone,
            inputDigest: digestOf(stored),
          });
          expect(record?.board?.codes ?? []).toEqual(fixture.expected.screen.boardCodes);
          expect(record?.board?.outcome ?? 'pass').toBe(fixture.expected.screen.outcome);
          expect(record).toEqual(generated.visualValidation);
          compared += 1;
        }
      }
      expect(compared).toBe(3 + 3 + 4);
    });

    it('the documents built now are the exported ones, row for row', () => {
      // The exported file is what every state loads. It is never its own evidence: the
      // rows built in this run, from the Writer's replies, must equal it.
      expect(world.committed, `${STORED_DOCUMENTS_FILE} is missing: write it at S2`).not.toBeNull();
      expect(canonicalJson(world.roundTrip.rows)).toBe(canonicalJson(world.committed!.rows));
      const scenes = world.committed!.rows.document_scenes.map((row) => [row.stage_id, row.id]);
      expect(scenes).toEqual([
        [WB_STAGES.approved.stageId, 'scene-w1'],
        [WB_STAGES.approved.stageId, 'scene-w3'],
        [WB_STAGES.approved.stageId, 'scene-w6'],
        [WB_STAGES.draft.stageId, 'scene-w1'],
        [WB_STAGES.draft.stageId, 'scene-w3'],
        [WB_STAGES.draft.stageId, 'scene-w6'],
        [WB_STAGES.pinned.stageId, PINNED_SCENE_ID],
      ]);
    });
  },
);

describe.runIf(HAS_GUARD)(`[${STATE}] round trips: the player`, () => {
  beforeEach(startPlayerClock);
  afterEach(stopPlayerClock);

  it.each(WRITER_FIXTURES.map((fixture) => [fixture.id, fixture] as const))(
    '%s: linear play holds the fold of the stored board at every position, and the stated states',
    async (id, fixture) => {
      const { actions } = world.roundTrip.scenes.get(id)!.generated;
      const { run } = await playLinear(actions, 'expandable');
      // Every position the player dispatched: the fold of the same stored list. The cursor
      // goes from a step's first entry to its speech, dispatched at the cue with only the
      // first entry landed; every other position has everything before it landed.
      let compared = 0;
      for (const [position, state] of run.boundary) {
        const start = lectureStepRun(asOps(actions), position).start;
        const landed = start < position ? start + 1 : position;
        expect(whole(state), `position ${position}`).toEqual(
          whole(boardStateAt(asOps(actions), landed, WB_WINDOW)),
        );
        compared += 1;
      }
      expect(compared).toBeGreaterThanOrEqual(fixture.expected.states.length);
      // The stated states, on the player: a sentence's whole step has landed when the action
      // after the sentence is about to be dispatched.
      for (const state of fixture.expected.states) {
        expect(stated(run.boundary.get(state.at + 1) ?? null), `after action ${state.at}`).toEqual(
          expectedState(state),
        );
      }
      closePlayer(run);
    },
  );

  it.each(EXPORTED_FIXTURES.map((id) => [id, writerFixture(id)] as const))(
    '%s: a seek to the last sentence and back rebuilds the stated boards',
    async (id, fixture) => {
      const { actions } = world.roundTrip.scenes.get(id)!.generated;
      const run = player(actions, 'expandable');
      const lines = fixture.expected.states.map((state) => state.at);
      const first = lines[0]!;
      const last = lines[lines.length - 1]!;
      const before = (line: number) => fixture.expected.states[lines.indexOf(line) - 1] ?? null;
      for (const line of [last, first, last]) {
        expect(await run.engine.jumpToAction(line, { autoplay: false })).toBe(true);
        // A seek stops where the sentence's step starts: the board of the sentence before.
        const start = lectureStepRun(asOps(actions), line).start;
        expect(whole(run.state()), `seek to ${line}`).toEqual(
          whole(boardStateAt(asOps(actions), start, WB_WINDOW)),
        );
        const earlier = before(line);
        if (earlier) {
          expect(stated(run.state())).toMatchObject({
            live: earlier.live,
            deleted: [...earlier.deleted].sort(),
            extent: earlier.extent,
            view: earlier.view,
          });
        }
      }
      closePlayer(run);
    },
  );
});

// ── Plan §9.2: the state checks, on the documents written at S2 ─────────────────────────

describe(`[${STATE}] the state checks of plan §9.2, on the documents written at S2`, () => {
  const exportedScene = (stageId: string, sceneId: string): StoredScene => {
    const row = world.rows!.document_scenes.find(
      (entry) => entry.stage_id === stageId && entry.id === sceneId,
    )!;
    return row.data as StoredScene;
  };
  const sceneIdOf = (id: WriterFixture['id']) => writerFixture(id).sceneId;

  beforeEach(() => {
    world.exchanges.length = 0;
    world.client.signal.resetStageOwnershipSignals();
  });
  afterEach(() => {
    closeTab();
    clearStageSceneRevs();
  });

  it('the exported documents are loaded, and they are in the new format', () => {
    expect(world.rows, `${STORED_DOCUMENTS_FILE} is missing: write it at S2`).not.toBeNull();
    for (const id of EXPORTED_FIXTURES) {
      const fixture = writerFixture(id);
      for (const stage of [WB_STAGES.draft, WB_STAGES.approved]) {
        const scene = exportedScene(stage.stageId, fixture.sceneId);
        // The file is not its own evidence: its boards are the hand-stated ones.
        expect(scene.actions.map((action) => action.type)).toEqual(fixture.expected.types);
        expect(
          drawingsOf(scene.actions).map((action) => ({
            elementId: action.elementId,
            groupId: action.groupId,
            type: action.type,
            ...boxOf(action),
          })),
        ).toEqual(fixture.expected.drawings.map(({ name: _name, ...drawing }) => drawing));
        expect(referencesOf(scene.actions)).toEqual(fixture.expected.references);
        expect(boardFormatOf(asOps(scene.actions))).toBe('expandable');
      }
    }
    // The legacy board beside them is the frozen one, in the legacy format.
    const legacy = frozenLegacyBoard();
    // Read in the fixture: the slides of scenes 8, 22 and 25 hold a pause (a try, so a held
    // scene); the board used here is the first of the other three, scene 12.
    const frozen = lesson336StoredLegacyBoards();
    expect(
      frozen
        .filter((board) => board.actions.some((action) => (action.type as string) === 'pause'))
        .map((board) => board.scene),
    ).toEqual([8, 22, 25]);
    expect(legacy).toEqual(frozen.find((board) => board.scene === 12)!.actions);
    expect(boardFormatOf(asOps(legacy))).toBe('legacy');
    expect(JSON.stringify(legacy)).not.toMatch(/"groupId"|wb_refer/);
    expect(boardFormatOf(asOps(PINNED_BOARD_ACTIONS as Stored[]))).toBe('legacy');
  });

  it('C4: an authoring read returns the stored board (a preview grant, an edit grant)', async () => {
    for (const [stage, purpose] of [
      [WB_STAGES.approved, 'preview'],
      [WB_STAGES.draft, 'edit'],
    ] as const) {
      const grant = mintAuthoringGrantFor(stage, purpose);
      const answer = await read(`/documents/${stage.stageId}`, grant);
      expect(answer.status).toBe(200);
      // An authoring read never carries the Staff Preview selection.
      expect(answer.runtime).toBeNull();
      const document = JSON.parse(answer.text) as { scenes: StoredScene[] };
      for (const id of EXPORTED_FIXTURES) {
        const served = document.scenes.find((scene) => scene.id === sceneIdOf(id))!;
        const stored = exportedScene(stage.stageId, sceneIdOf(id));
        expect(served.actions, `${purpose} ${id}`).toEqual(stored.actions);
        expect(served.visualValidation).toEqual(stored.visualValidation);
        const one = await read(`/documents/${stage.stageId}/scenes/${sceneIdOf(id)}`, grant);
        expect(one.status).toBe(200);
        expect((JSON.parse(one.text) as StoredScene).actions).toEqual(stored.actions);
      }
    }
  });

  it('C12: the rollback inventory lists exactly the new-format scenes, each with its three flags', async () => {
    const sql = readFileSync(join(ROOT, 'scripts/lecture-board-format-inventory.sql'), 'utf8');
    const [hits] = await world.pool.db.exec(sql);
    const stateStages: string[] = [
      WB_STAGES.draft.stageId,
      WB_STAGES.approved.stageId,
      WB_STAGES.pinned.stageId,
    ];
    const mine = (hits!.rows as Record<string, unknown>[])
      .filter((row) => stateStages.includes(String(row.document_id)))
      .map((row) => [
        row.document_id,
        row.scene_id,
        row.has_wb_refer,
        row.has_group_id,
        row.has_drawing_below_base_sheet,
      ]);
    // By hand. W1: two references, group ids, drawings at y 600, 800 and 900. W3: references
    // and group ids, nothing below y 542. W6: no reference, group ids, drawings at y 700 and
    // 620. The legacy board of lesson 336 and the pinned board are not listed at all.
    const flags = [
      ['scene-w1', true, true, true],
      ['scene-w3', true, true, false],
      ['scene-w6', false, true, true],
    ];
    expect(mine).toEqual([
      ...flags.map((row) => [WB_STAGES.approved.stageId, ...row]),
      ...flags.map((row) => [WB_STAGES.draft.stageId, ...row]),
    ]);
  });

  describe('C5: an authoring session runs the expandable runtime', () => {
    beforeEach(startPlayerClock);
    afterEach(stopPlayerClock);

    it.each([
      ['a preview grant on the approved package', WB_STAGES.approved, 'preview', 'W1'],
      ['an edit grant on the draft package', WB_STAGES.draft, 'edit', 'W6'],
    ] as const)('%s', async (_name, stage, purpose, id) => {
      const fixture = writerFixture(id);
      const grant = mintAuthoringGrantFor(stage, purpose);
      vi.useRealTimers();
      // The server's answer to the session: the field, for this Stage.
      const raw = await route(
        new URL(`http://localhost/api/stage-meta/${stage.stageId}`),
        {},
        new Headers({ cookie: grantCookieOf(grant) }),
      );
      expect(raw.status).toBe(200);
      expect(await raw.json()).toMatchObject({
        isOwner: purpose === 'edit',
        lectureBoardRuntime: WB_RUNTIME_EXPANDABLE,
      });

      // The page: it asks the sidecar, records the answer, and loads the document.
      openTab(grant);
      const { signal, stageMeta, documents } = world.client;
      expect(signal.lectureBoardRuntimeFor(stage.stageId)).toBe('legacy');
      const answer = await stageMeta.fetchStageMeta(stage.stageId);
      expect(answer.outcome).toBe('found');
      if (answer.outcome !== 'found') return;
      signal.noteStageOwnership(stage.stageId, true, {
        isOwner: answer.meta.isOwner,
        learnerDelivery: answer.meta.learnerDelivery,
        learnerKey: answer.meta.learnerKey ?? null,
        ...(answer.meta.lectureBoardRuntime
          ? { lectureBoardRuntime: answer.meta.lectureBoardRuntime }
          : {}),
      } as never);
      expect(documents.isDocumentStorageConfigured()).toBe(true);
      const document = (await documents
        .getDocumentStore()
        .loadDocument(stage.stageId)) as unknown as AppDocument;
      // The document read of an authoring session selects nothing and clears nothing.
      const loaded = world.exchanges.find(
        (exchange) => exchange.path === `/documents/${stage.stageId}`,
      )!;
      expect(loaded.status).toBe(200);
      expect(loaded.runtime).toBeNull();
      const runtime = signal.lectureBoardRuntimeFor(stage.stageId);
      expect(runtime).toBe('expandable');

      // The player, built with what the reader answers: the stored tall board is played
      // whole, on the expandable runtime, also below the base sheet.
      const scene = document.scenes.find((entry) => entry.id === fixture.sceneId)!;
      const actions = scene.actions as unknown as Stored[];
      expect(actions).toEqual(exportedScene(stage.stageId, fixture.sceneId).actions);
      startPlayerClock();
      const { run } = await playLinear(actions, runtime);
      for (const state of fixture.expected.states) {
        expect(stated(run.boundary.get(state.at + 1) ?? null), `after action ${state.at}`).toEqual(
          expectedState(state),
        );
      }
      const last = fixture.expected.states[fixture.expected.states.length - 1]!;
      expect(last.extent).toBeGreaterThan(WB_WINDOW.height);
      expect(run.record() === null || run.record()!.runtime === 'expandable').toBe(true);
      closePlayer(run);
    });
  });

  describe('C6: a Staff Preview learner read', () => {
    /** What a delivered scene must hold of the stored board, by state. */
    const expectDelivery = (delivered: Stored[], stored: Stored[], label: string) => {
      if (HAS_P7B) {
        // The stored board, field by field: group ids and references included.
        expect(boardOf(delivered), label).toEqual(boardOf(stored));
        expect(delivered.map((action) => action.id)).toEqual(stored.map((action) => action.id));
      } else {
        expect(boardOf(delivered), label).toEqual([]);
        expect(delivered.map((action) => action.id)).toEqual(
          stored.filter((action) => !action.type.startsWith('wb_')).map((action) => action.id),
        );
      }
    };

    it('C6a + C6c: through the client’s own read path, with the header the client itself sends', async () => {
      const stage = WB_STAGES.approved;
      const grant = mintStaffPreviewClaimGrant(stage);
      expect(grant.payload.teachingModelVersion).toBe(V16.version);
      openTab(grant);
      const { signal, documents, attemptHold } = world.client;
      const document = (await documents
        .getDocumentStore()
        .loadDocument(stage.stageId)) as unknown as AppDocument;
      const exchange = world.exchanges.find(
        (entry) => entry.path === `/documents/${stage.stageId}`,
      )!;
      expect(exchange.status).toBe(200);
      // C6c: what the client declared on its document read.
      expect(exchange.capabilities).not.toBeNull();
      expect(exchange.capabilities!.split(',').includes(WB_CAPABILITY_TOKEN)).toBe(HAS_P7B);
      // The answer: the runtime header, and the selection the reader then gives.
      expect(exchange.runtime).toBe(HAS_P7B ? WB_RUNTIME_EXPANDABLE : null);
      expect(signal.lectureBoardRuntimeFor(stage.stageId)).toBe(HAS_P7B ? 'expandable' : 'legacy');
      for (const id of EXPORTED_FIXTURES) {
        const delivered = document.scenes.find((scene) => scene.id === sceneIdOf(id))!;
        expectDelivery(
          delivered.actions as unknown as Stored[],
          exportedScene(stage.stageId, sceneIdOf(id)).actions,
          `document read, ${id}`,
        );
        // C11: no learner read holds the validation record.
        expect(delivered).not.toHaveProperty('visualValidation');
      }

      // The re-read of one scene, with the string the release hook passes.
      const declared = attemptHold.TE_WEB_LEARNER_CAPABILITIES;
      expect(declared.split(',').includes(WB_CAPABILITY_TOKEN)).toBe(HAS_P7B);
      world.exchanges.length = 0;
      const scene = await attemptHold.fetchReleasedScene(
        stage.stageId,
        sceneIdOf('W1'),
        browserFetch,
        declared,
      );
      expect(world.exchanges).toHaveLength(1);
      expect(world.exchanges[0]).toMatchObject({
        status: 200,
        capabilities: declared,
        runtime: HAS_P7B ? WB_RUNTIME_EXPANDABLE : null,
      });
      expectDelivery(
        (scene as unknown as StoredScene).actions,
        exportedScene(stage.stageId, sceneIdOf('W1')).actions,
        'scene re-read, W1',
      );

      // The end of the chain: the DELIVERED list is the player's input, unchanged, and the
      // player is built with what the reader answers for this session.
      const fixture = writerFixture('W1');
      const delivered = document.scenes.find((entry) => entry.id === fixture.sceneId)!
        .actions as unknown as Stored[];
      const runtime = signal.lectureBoardRuntimeFor(stage.stageId);
      startPlayerClock();
      try {
        const { run, drawn } = await playLinear(delivered, runtime);
        if (HAS_P7B) {
          // The fold over the delivered board, and the player on it: the stated states.
          for (const state of fixture.expected.states) {
            expect(
              stated(boardStateAt(asOps(delivered), state.at, WB_WINDOW)),
              `the fold, before action ${state.at}`,
            ).toEqual(expectedState(state));
            expect(
              stated(run.boundary.get(state.at + 1) ?? null),
              `the player, after action ${state.at}`,
            ).toEqual(expectedState(state));
          }
          expect([...drawn.keys()]).toEqual(fixture.expected.drawings.map((d) => d.elementId));
        } else {
          // No board was delivered: the session is on the legacy runtime with nothing to
          // draw, and the narration plays whole.
          expect(run.state()).toBeNull();
          expect([...drawn.keys()]).toEqual([]);
          expect(run.spoken).toHaveLength(
            delivered.filter((action) => action.type === 'speech').length,
          );
        }
        closePlayer(run);
      } finally {
        stopPlayerClock();
      }
    });

    it('C6b: with a request that still sends the token, whatever the client build', async () => {
      const stage = WB_STAGES.approved;
      const grant = mintStaffPreviewClaimGrant(stage);
      const document = await read(`/documents/${stage.stageId}`, grant, STILL_SENT_DOCUMENT);
      expect(document.status).toBe(200);
      expect(document.runtime).toBe(HAS_P7B ? WB_RUNTIME_EXPANDABLE : null);
      expect(document.text).not.toContain('visualValidation');
      expect(document.text.includes('"wb_')).toBe(HAS_P7B);
      const scenes = (JSON.parse(document.text) as { scenes: StoredScene[] }).scenes;
      for (const id of EXPORTED_FIXTURES) {
        expectDelivery(
          scenes.find((scene) => scene.id === sceneIdOf(id))!.actions,
          exportedScene(stage.stageId, sceneIdOf(id)).actions,
          `document read, ${id}`,
        );
        const one = await read(
          `/documents/${stage.stageId}/scenes/${sceneIdOf(id)}`,
          grant,
          STILL_SENT_SCENE,
        );
        expect(one.status).toBe(200);
        expect(one.runtime).toBe(HAS_P7B ? WB_RUNTIME_EXPANDABLE : null);
        expect(one.text).not.toContain('visualValidation');
        expectDelivery(
          (JSON.parse(one.text) as StoredScene).actions,
          exportedScene(stage.stageId, sceneIdOf(id)).actions,
          `scene read, ${id}`,
        );
      }
      // The legacy-format board of the same package is delivered by the same rule.
      const legacy = scenes.find((scene) => scene.id === LEGACY_SCENE_ID)!;
      expect(legacy).not.toHaveProperty('attemptBoundary');
      expectDelivery(legacy.actions, frozenLegacyBoard(), 'document read, the legacy board');
      // Without the token nothing is delivered in any state, and no header.
      const plain = await read(`/documents/${stage.stageId}`, grant);
      expect(plain.status).toBe(200);
      expect(plain.runtime).toBeNull();
      expect(plain.text).not.toContain('"wb_');
    });
  });

  it('C7: an ordinary learner on the g5.v16 package is refused with 404, with or without the token', async () => {
    const stage = WB_STAGES.approved;
    const grant = mintLearnerClaimGrant(stage);
    for (const [path, capabilities] of [
      [`/documents/${stage.stageId}`, STILL_SENT_DOCUMENT],
      [`/documents/${stage.stageId}`, undefined],
      [`/documents/${stage.stageId}/scenes/${sceneIdOf('W1')}`, STILL_SENT_SCENE],
      [`/documents/${stage.stageId}/scenes/${sceneIdOf('W1')}`, undefined],
    ] as const) {
      const answer = await read(path, grant, capabilities);
      expect(answer.status, path).toBe(404);
      expect(answer.runtime).toBeNull();
      expect(answer.text).not.toContain('scenes');
      expect(answer.text).not.toContain('wb_');
    }
    // A HEAD carries nothing either (the handler, not how the framework dispatches one).
    const head = await read(
      `/documents/${stage.stageId}`,
      mintStaffPreviewClaimGrant(stage),
      STILL_SENT_DOCUMENT,
      'HEAD',
    );
    expect(head.runtime).toBeNull();
    expect(head.text).not.toContain('wb_');
  });

  it('C8 + C11: a pinned-version document is read back byte-identical, by every kind of reader', () => {
    const file = join(ROOT, PINNED_BASELINE_FILE);
    expect(existsSync(file), `${PINNED_BASELINE_FILE} is missing: write it at S2`).toBe(true);
    const baseline = (
      JSON.parse(readFileSync(file, 'utf8')) as {
        reads: Record<string, { status: number; sha256: string; text: string }>;
      }
    ).reads;
    expect(Object.keys(world.pinned).sort()).toEqual(Object.keys(baseline).sort());
    for (const [name, answer] of Object.entries(world.pinned)) {
      expect(answer.status, name).toBe(200);
      expect(answer.runtime, name).toBeNull();
      expect(answer.text, name).toBe(baseline[name]!.text);
      expect(sha256(answer.text), name).toBe(baseline[name]!.sha256);
    }
    // What the bytes are, by hand: an authoring read holds the stored board; a learner
    // read of a pinned version holds none, with or without the audience and the token.
    const boardIds = (text: string) => {
      const body = JSON.parse(text) as { scenes?: StoredScene[]; actions?: Stored[] };
      const actions = body.scenes ? body.scenes[0]!.actions : body.actions!;
      return boardOf(actions).map((action) => action.id);
    };
    const stored = boardOf(PINNED_BOARD_ACTIONS as Stored[]).map((action) => action.id);
    expect(stored).toEqual(['p-open', 'p-wb_1', 'p-wb_2', 'p-clear', 'p-close']);
    for (const [name, answer] of Object.entries(world.pinned)) {
      expect(boardIds(answer.text), name).toEqual(name.startsWith('preview') ? stored : []);
      if (!name.startsWith('preview')) expect(answer.text).not.toContain('visualValidation');
    }
  });

  describe('C9: what a g5.v16 generation on a stub model writes', () => {
    const tall = writerFixture('W1');
    const plain = writerFixture('W5');

    it.each([
      ['a tall board, as the new instructions ask for it', tall, tall.reply],
      [
        'the same board with no group name and no reference',
        tall,
        withoutBoardAdditions(tall.reply),
      ],
      ['a short board with no group name and no reference', plain, plain.reply],
    ] as const)('%s', async (name, fixture, reply) => {
      const board = await generateBoard(fixture, reply);
      expect(board.calls).toBe(1);
      const screened = screenBoard(fixture, board.actions, board.findings);
      const stored = screened.scene.actions;
      const text = JSON.stringify(stored);
      // A board was stored: an empty list would be "legacy" and would prove nothing.
      expect(drawingsOf(stored).length).toBeGreaterThan(0);
      if (!HAS_GUARD) {
        // The guard of the trunk: the legacy format, whatever the model wrote. By the three
        // marks of the rollback inventory (plan §9.2): no reference, no group id, and no
        // drawing below the base sheet.
        expect(boardFormatOf(asOps(stored))).toBe('legacy');
        expect(text).not.toMatch(/"groupId"|wb_refer/);
        for (const drawing of drawingsOf(stored)) {
          for (const key of ['y', 'startY', 'endY']) {
            if (typeof drawing[key] === 'number') expect(drawing[key]).toBeLessThanOrEqual(542);
          }
        }
        expect(screened.scene.visualValidation?.boardStandalone).toBeUndefined();
        // The short board fits the trunk's own limits, so all three of its drawings stay.
        if (fixture === plain) expect(drawingsOf(stored)).toHaveLength(3);
        return;
      }
      expect(boardFormatOf(asOps(stored))).toBe('expandable');
      for (const drawing of drawingsOf(stored)) expect(drawing.groupId).toMatch(/^wbg_[0-9]+$/);
      expect(screened.scene.visualValidation?.boardStandalone).toBeDefined();
      if (name.startsWith('a tall board')) {
        expect(stored.map((action) => action.type)).toEqual(fixture.expected.types);
        expect(referencesOf(stored)).toEqual(fixture.expected.references);
        expect(drawingsOf(stored).some((drawing) => (drawing.y as number) > 542)).toBe(true);
      } else {
        expect(text).not.toContain('wb_refer');
        expect(drawingsOf(stored)).toHaveLength(fixture.expected.drawings.length);
      }
    });
  });

  it('C10 (b): the checker reads each stored board by its own format', () => {
    // One list twice: a line of a diagram that a geometric transform moves below the base
    // sheet (its end at y 700). The move's end is the one bottom bound the checker has.
    const moved = (group: Record<string, unknown>): Stored[] => [
      { id: 'c-s0', type: 'speech', text: 'نرسم خطا ثم ننقله إلى الأسفل.' },
      { id: 'c-open', type: 'wb_open' },
      {
        id: 'c-wb_1',
        type: 'wb_draw_line',
        elementId: 'wb_1',
        ...group,
        startX: 100,
        startY: 100,
        endX: 400,
        endY: 100,
      },
      { id: 'c-s1', type: 'speech', text: 'هذا هو الخط.' },
      { id: 'c-move', type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dx: 0, dy: 600 },
      { id: 'c-s2', type: 'speech', text: 'نقلناه إلى الأسفل.' },
      { id: 'c-clear', type: 'wb_clear' },
      { id: 'c-close', type: 'wb_close' },
    ];
    const codesOf = (actions: Stored[]) =>
      validateBoardActions(
        actions as never,
        {
          sourceTexts: [],
          canvasLines: [],
          subjectCode: 'MATH',
          cursorLayout: true,
        } as never,
      ).findings.map((finding) => finding.code);
    const expandable = moved({ groupId: 'wbg_1' });
    const legacy = moved({});
    expect(boardFormatOf(asOps(expandable))).toBe('expandable');
    expect(boardFormatOf(asOps(legacy))).toBe('legacy');
    // By hand: the expandable format has no bottom bound; the legacy format keeps y 542.
    expect(codesOf(expandable)).not.toContain('WB_TRANSFORM_GEOMETRY');
    expect(codesOf(legacy)).toContain('WB_TRANSFORM_GEOMETRY');
  });

  describe('C1, C2, C3, C10 (a): read, edit and save through both write endpoints', () => {
    const stage = WB_STAGES.draft;
    const edit = () => mintAuthoringGrantFor(stage, 'edit');
    const change = (actions: Stored[], elementId: string, with_: Record<string, unknown>) =>
      actions.map((action) => (action.elementId === elementId ? { ...action, ...with_ } : action));

    it('C1: the whole-document endpoint: an edited new-format board is accepted and validated again in this state', async () => {
      const fixture = writerFixture('W1');
      const exported = exportedScene(stage.stageId, fixture.sceneId);
      world.jar.cookie = grantCookieOf(edit());
      const document = await openInEditor(stage.stageId);
      // A person rewords the heading and drags the last line further down the board.
      const edited = change(
        change(exported.actions, 'wb_1', { content: 'حل المعادلة خطوة بخطوة' }),
        'wb_8',
        { y: 1100 },
      );
      await world.editor.saveDocument({
        ...document,
        scenes: document.scenes.map((scene) =>
          scene.id === fixture.sceneId ? { ...scene, actions: edited } : scene,
        ),
      } as never);
      expect(world.lastStatus).toBeLessThan(300);

      const after = (await storedScene(stage.stageId, fixture.sceneId))!;
      expect(after.actions).toEqual(edited);
      expect(after.actions.find((a) => a.elementId === 'wb_1')!.content).toBe(
        'حل المعادلة خطوة بخطوة',
      );
      expect(after.actions.find((a) => a.elementId === 'wb_8')!.y).toBe(1100);
      // C10 (a): the checker ran HERE, on the edited board, under the rules of its format.
      // The exported record cannot show that: its digest is the digest of the old actions.
      const record = after.visualValidation!;
      expect(record.boardStandalone).toEqual({
        ...fixture.expected.screen.standalone,
        inputDigest: digestOf(after),
      });
      expect(record.boardStandalone!.inputDigest).not.toBe(
        exported.visualValidation!.boardStandalone!.inputDigest,
      );
      expect(JSON.stringify(record)).not.toMatch(/WB_GROUP_INVALID|WB_REFER_TARGET_INVALID/);
      // The other scenes of the document were saved with it, unchanged.
      expect((await storedScene(stage.stageId, 'scene-w3'))!.actions).toEqual(
        exportedScene(stage.stageId, 'scene-w3').actions,
      );
    });

    it('C2: the per-scene endpoint: the same, and a legacy board beside it keeps its own rules', async () => {
      const fixture = writerFixture('W6');
      const exported = exportedScene(stage.stageId, fixture.sceneId);
      world.jar.cookie = grantCookieOf(edit());
      const document = await openInEditor(stage.stageId);
      const scene = document.scenes.find((entry) => entry.id === fixture.sceneId)!;
      const edited = change(exported.actions, 'wb_3', { content: 'ملاحظة جانبية', y: 740 });
      await world.editor.putScene(stage.stageId, { ...scene, actions: edited } as never);
      expect(world.lastStatus).toBeLessThan(300);

      const after = (await storedScene(stage.stageId, fixture.sceneId))!;
      expect(after.actions).toEqual(edited);
      // By hand: the board still holds formulas, a transform and a delete. Its one text now
      // reads "ملاحظة جانبية", which the sentence of its own step says whole ("نكتب ملاحظة
      // جانبية صغيرة"), so the code for a text that is not spoken is gone. Only a check of
      // the EDITED board gives this.
      expect(fixture.expected.screen.standalone.codes).toContain('WB_STANDALONE_TEXT_NOT_SPOKEN');
      expect(after.visualValidation!.boardStandalone).toEqual({
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY', 'WB_STANDALONE_BOARD_CHANGES'],
        inputDigest: digestOf(after),
      });
      expect(after.visualValidation!.boardStandalone!.inputDigest).not.toBe(
        exported.visualValidation!.boardStandalone!.inputDigest,
      );

      // The legacy-format board of the same document: saved through the same endpoint, it
      // gets no record of the expandable format, and its board is stored as it was.
      const legacy = document.scenes.find((entry) => entry.id === LEGACY_SCENE_ID)!;
      const before = (await storedScene(stage.stageId, LEGACY_SCENE_ID))!;
      await world.editor.putScene(stage.stageId, { ...legacy, title: 'درس 336، مراجعة' } as never);
      expect(world.lastStatus).toBeLessThan(300);
      const saved = (await storedScene(stage.stageId, LEGACY_SCENE_ID))!;
      expect(saved.title).toBe('درس 336، مراجعة');
      expect(saved.actions).toEqual(before.actions);
      expect(saved.visualValidation?.boardStandalone).toBeUndefined();
      expect(saved.visualValidation?.boardPreflight).toBeUndefined();
      expect(saved.visualValidation).toEqual(before.visualValidation);
    });

    it('C3: a malformed reference or group id is refused on both endpoints, and nothing is written', async () => {
      const sceneId = 'scene-w3';
      const stored = (await storedScene(stage.stageId, sceneId))!;
      const types = stored.actions.map((action) => action.type);
      const refer = types.indexOf('wb_refer');
      const drawing = types.indexOf('wb_draw_latex');
      const speech = types.indexOf('speech');
      // By hand: where each case stands, and where the validator must refuse it.
      const cases: [string, number, Record<string, unknown>, string][] = [
        ['a reference with no id', refer, { elementIds: [] }, `/actions/${refer}/elementIds`],
        [
          'a reference by an authored name',
          refer,
          { elementIds: ['rule'] },
          `/actions/${refer}/elementIds/0`,
        ],
        [
          'a group id that is an authored name',
          drawing,
          { groupId: 'law' },
          `/actions/${drawing}/groupId`,
        ],
        ['a group id on a speech', speech, { groupId: 'wbg_1' }, `/actions/${speech}/groupId`],
      ];
      world.jar.cookie = grantCookieOf(edit());
      const document = await openInEditor(stage.stageId);
      const send = async (path: string, body: unknown) => {
        const expected = expectedSceneRevsHeader('PUT', path);
        const response = await revisionAwareFetch(browserFetch)(`/api/persistence${path}`, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            ...(expected ? { 'x-tp-expected-scene-revs': expected } : {}),
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        const error = (
          JSON.parse(text) as { error?: { code?: string; details?: { path: string }[] } }
        ).error;
        return {
          status: response.status,
          code: error?.code,
          where: (error?.details ?? []).map((detail) => detail.path),
        };
      };
      for (const [name, at, fields, place] of cases) {
        const actions = stored.actions.map((action, index) =>
          index === at ? { ...action, ...fields } : action,
        );
        const scene = { ...stored, actions };
        const one = await send(`/documents/${stage.stageId}/scenes/${sceneId}`, scene);
        expect(one, `per-scene: ${name}`).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
        expect(one.where.some((path) => path.endsWith(place))).toBe(true);
        const all = await send(`/documents/${stage.stageId}`, {
          ...document,
          scenes: document.scenes.map((entry) => (entry.id === sceneId ? scene : entry)),
        });
        expect(all, `whole document: ${name}`).toMatchObject({
          status: 400,
          code: 'VALIDATION_FAILED',
        });
        expect(all.where.some((path) => path.endsWith(place))).toBe(true);
        expect(await storedScene(stage.stageId, sceneId)).toEqual(stored);
      }
    });
  });
});

// ── Plan §4.12: a legacy-format board on the expandable runtime ─────────────────────────

/**
 * The rows of the one table of differences (plan §4.12, "An existing legacy-format g5.v16
 * board on the expandable runtime"), each with the test that states it. Only files of the
 * trunk are named (P5, P6, P8), so the list holds in every state. Row 18 is tested and is
 * not yet a row of the plan's table (review of P5, finding 11): it is listed so that it
 * cannot be lost, and reported to the plan's owner.
 */
const DIFFERENCE_TABLE: [number, string, string, string][] = [
  [
    1,
    'Static geometry',
    'tests/components/whiteboard-expandable-geometry.test.ts',
    'puts the sheet where the base sheet is today: centred, at the fit scale',
  ],
  [
    1,
    'Static geometry',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'holds six boards in the legacy format',
  ],
  [
    2,
    'Entry 0',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'entry 0 lands at the cue (%s)',
  ],
  [
    3,
    'Offsets of later entries',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'offsets of later entries: i × 900 ms for a step of four or fewer (%s)',
  ],
  [
    3,
    'Offsets of later entries',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'a step of five, which only a manual edit can store, follows the long-step rule on the expandable runtime',
  ],
  [
    4,
    'When later entries are armed',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'when later entries are armed, and a clip that has not started when an entry’s wall time comes',
  ],
  [
    5,
    'The clip has not started',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'when later entries are armed, and a clip that has not started when an entry’s wall time comes',
  ],
  [
    6,
    'The clip stalls',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'the clip stalls: the drawing is held until the clip reaches it (%s)',
  ],
  [
    7,
    'Browser speech, reading timer',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'browser speech: counted from the cue on the legacy runtime, from the speech’s own start on the expandable',
  ],
  [
    7,
    'Browser speech, reading timer',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'the reading timer is stopped while paused on both; the expandable runtime counts it from its own start',
  ],
  [
    8,
    'A timer that fires out of turn',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'a timer that fires out of turn: the head of the queue on the legacy runtime, earlier entries first on the expandable',
  ],
  [
    9,
    'Sentence end',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'the sentence end: the rest lands at once on both; only the expandable runtime settles a forming element',
  ],
  [
    10,
    'Pause during the load of a clip',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'a pause during the load of a clip: by the wall clock after resume on the legacy runtime; the expandable runtime waits for the clip',
  ],
  [
    11,
    'Seek, replay, resume to sentence N',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'a seek to a sentence: its step already drawn on the legacy runtime; the board of the step’s start on the expandable',
  ],
  [
    12,
    'While a seek rebuilds the board',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'while a seek rebuilds the board: written action by action on the legacy runtime; one publication on the expandable',
  ],
  [
    13,
    'Entrance of an element',
    'tests/components/whiteboard-expandable-canvas.test.ts',
    'animates an element that lands in linear play, from its landing, with no delay for its index',
  ],
  [
    13,
    'Entrance of an element',
    'tests/components/whiteboard-expandable-canvas.test.ts',
    'draws a record of the legacy runtime as today: every element mounted, the same sheet, the same entrance',
  ],
  [
    14,
    'Clear',
    'tests/components/whiteboard-expandable-geometry.test.ts',
    'ends the clear cascade inside the executor’s wait',
  ],
  [
    15,
    'Manual pan and zoom',
    'tests/playback/expandable-board-legacy-runtime.test.ts',
    'manual pan and zoom: always available on the legacy runtime; while not playing on the expandable',
  ],
  [
    16,
    'A board fault',
    'tests/components/expandable-board-render-failure.test.ts',
    'a board of the legacy runtime is not inside the boundary: nothing of P8 acts on it',
  ],
  [
    16,
    'A board fault',
    'tests/playback/expandable-board-legacy-p8.test.ts',
    'no record ever has an owner, a failed state or a runtime',
  ],
  [
    17,
    'A stale board operation; a released or refused re-read',
    'tests/playback/expandable-board-legacy-p8.test.ts',
    'the epoch changes exactly where it changes today, a release and a refused re-read included',
  ],
  [
    17,
    'A stale board operation; a released or refused re-read',
    'tests/playback/expandable-board-legacy-p8.test.ts',
    'every board action is handed to the action engine with the options of today: no token, no bound',
  ],
  [
    18,
    'NOT YET A ROW OF THE PLAN: a board shown again after a minimize or a reopen',
    'tests/components/whiteboard-expandable-presentation.test.ts',
    'the expandable branch shows every element complete; the legacy branch plays every entrance again',
  ],
];

describe(`[${STATE}] plan §4.12: legacy-format boards on the expandable runtime`, () => {
  it('the list of differences is closed: every row of the table has its test, in a file of the trunk', () => {
    expect([...new Set(DIFFERENCE_TABLE.map(([row]) => row))]).toEqual(
      Array.from({ length: 18 }, (_unused, index) => index + 1),
    );
    const sources = new Map<string, string>();
    for (const [row, name, file, title] of DIFFERENCE_TABLE) {
      if (!sources.has(file)) sources.set(file, readFileSync(join(ROOT, file), 'utf8'));
      expect(sources.get(file)!.includes(`'${title}'`), `row ${row} (${name}): ${file}`).toBe(true);
    }
  });

  describe('a stored legacy board, from the Staff Preview read to the player', () => {
    beforeEach(() => {
      world.exchanges.length = 0;
      world.client.signal.resetStageOwnershipSignals();
      startPlayerClock();
    });
    afterEach(() => {
      stopPlayerClock();
      closeTab();
    });

    it('the read selects the runtime, and the board is drawn where the legacy runtime draws it', async () => {
      vi.useRealTimers();
      const frozen = frozenLegacyBoard();
      // S1 and S2: a Staff Preview session. S3 and S4: no learner read carries a board, so
      // the board reaches a player through an authoring session only.
      const stage = WB_STAGES.approved;
      const grant = HAS_P7B
        ? mintStaffPreviewClaimGrant(stage)
        : mintAuthoringGrantFor(stage, 'preview');
      openTab(grant);
      const { signal, stageMeta, documents } = world.client;
      if (!HAS_P7B) {
        const answer = await stageMeta.fetchStageMeta(stage.stageId);
        expect(answer.outcome).toBe('found');
        if (answer.outcome !== 'found') return;
        signal.noteStageOwnership(stage.stageId, true, {
          isOwner: answer.meta.isOwner,
          learnerDelivery: answer.meta.learnerDelivery,
          learnerKey: answer.meta.learnerKey ?? null,
          ...(answer.meta.lectureBoardRuntime
            ? { lectureBoardRuntime: answer.meta.lectureBoardRuntime }
            : {}),
        } as never);
      }
      const document = (await documents
        .getDocumentStore()
        .loadDocument(stage.stageId)) as unknown as AppDocument;
      const exchange = world.exchanges.find(
        (entry) => entry.path === `/documents/${stage.stageId}`,
      )!;
      // The Staff Preview selection comes from the response header and from nothing else.
      expect(exchange.runtime).toBe(HAS_P7B ? WB_RUNTIME_EXPANDABLE : null);
      const runtime = signal.lectureBoardRuntimeFor(stage.stageId);
      expect(runtime).toBe('expandable');
      const delivered = document.scenes.find((scene) => scene.id === LEGACY_SCENE_ID)!
        .actions as unknown as Stored[];
      expect(boardOf(delivered)).toEqual(boardOf(frozen));
      expect(boardFormatOf(asOps(delivered))).toBe('legacy');

      startPlayerClock();
      const expandable = await playLinear(delivered, runtime);
      const states = [...expandable.run.boundary.values()].filter(
        (state): state is BoardState => state !== null,
      );
      // Row 1 of the table, on delivered data: the base sheet, the view at the top, and
      // every drawing a group of one.
      expect(states.length).toBeGreaterThan(0);
      for (const state of states) {
        expect(state.format).toBe('legacy');
        expect(state.extent).toBe(562.5);
        expect(state.view).toBe(0);
        for (const drawing of state.live.values()) expect(drawing.groupId).toBeNull();
      }
      closePlayer(expandable.run);
      endLectureBoard();
      const legacy = await playLinear(delivered, 'legacy');
      expect(legacy.run.state()).toBeNull();
      // The same elements, each at the same place and size, on both runtimes.
      const ids = drawingsOf(frozen).map((action) => action.elementId as string);
      expect(ids.length).toBeGreaterThan(3);
      expect([...expandable.drawn.keys()].filter((id) => ids.includes(id)).sort()).toEqual(
        [...ids].sort(),
      );
      for (const id of ids) {
        expect(expandable.drawn.get(id), id).toEqual(legacy.drawn.get(id));
      }
      // The operations land in stored order on both.
      const stored = boardOf(delivered).map((action) => action.id);
      expect(expandable.run.order()).toEqual(stored);
      closePlayer(legacy.run);
    });
  });
});

// ── Plan §4.14: the legacy runtime with new-format data ─────────────────────────────────

describe(`[${STATE}] plan §4.14: the legacy runtime with new-format data`, () => {
  beforeEach(startPlayerClock);
  afterEach(stopPlayerClock);

  it.each(['W3', 'W6'] as const)(
    'C13, %s: a reference opens and closes nothing, a group id changes nothing, and a drawing below the sheet keeps its place',
    async (id) => {
      const fixture = writerFixture(id);
      expect(world.rows).not.toBeNull();
      const row = world.rows!.document_scenes.find(
        (entry) => entry.stage_id === WB_STAGES.approved.stageId && entry.id === fixture.sceneId,
      )!;
      const actions = (row.data as StoredScene).actions;
      const withoutGroups = actions.map(({ groupId: _groupId, ...rest }) => rest as Stored);
      const withoutReferences = withoutGroups.filter((action) => action.type !== 'wb_refer');

      const stored = await playLinear(actions, 'legacy');
      // The legacy runtime keeps no board state, and its record carries no runtime.
      expect(stored.run.state()).toBeNull();
      const keys = new Set(
        stored.run.writes.flatMap((record) => (record ? Object.keys(record) : [])),
      );
      for (const key of ['runtime', 'extent', 'view', 'owner', 'failed']) {
        expect(keys.has(key), key).toBe(false);
      }
      // Every drawing is drawn at its stored place, also below y 542.
      for (const drawing of fixture.expected.drawings) {
        expect(stored.drawn.get(drawing.elementId), drawing.elementId).toEqual({
          left: drawing.x,
          top: drawing.y,
          width: drawing.width,
          height: drawing.height,
        });
      }
      // A reference is not a slide cue: the board is open at every sentence of its phase
      // and closed only after the last one.
      const sentences = actions.filter((action) => action.type === 'speech').length;
      expect(stored.open).toHaveLength(sentences);
      expect(stored.open).toEqual([false, ...Array(sentences - 1).fill(true)]);
      closePlayer(stored.run);
      endLectureBoard();

      // The same list with no group id, and with no reference: the same drawings at the
      // same places, and the board open at the same sentences.
      const plain = await playLinear(withoutGroups, 'legacy');
      expect([...plain.drawn.entries()]).toEqual([...stored.drawn.entries()]);
      expect(plain.open).toEqual(stored.open);
      closePlayer(plain.run);
      endLectureBoard();
      const bare = await playLinear(withoutReferences, 'legacy');
      expect([...bare.drawn.entries()]).toEqual([...stored.drawn.entries()]);
      expect(bare.open).toEqual(stored.open);
      closePlayer(bare.run);
    },
  );
});

// ── Plan §4.5: every code of the table, through the guard and through the screen ────────

describe(`[${STATE}] plan §4.5: the two classes of guard codes`, () => {
  const table: [string, boolean][] = [
    ...ROUTINE_GUARD_CODES.map((code): [string, boolean] => [code, true]),
    ...NON_ROUTINE_GUARD_CODES.map((code): [string, boolean] => [code, false]),
  ];
  /** The guard series' own list, looked up by name: it leaves with that series. */
  const guardList = (generation as unknown as Record<string, unknown>).isRoutineBoardGuardCode as
    | ((code: string) => boolean)
    | undefined;

  it('the table holds each code once', () => {
    expect(new Set(table.map(([code]) => code)).size).toBe(table.length);
    for (const code of GUARD_CODES_OUTSIDE_THE_TABLE) {
      expect(table.map(([entry]) => entry)).not.toContain(code);
    }
  });

  it.each(table)('%s: the screen’s list gives the class of the table', (code, routine) => {
    expect(isRoutineGuardCode(code)).toBe(routine);
  });

  it.each(table)(
    '%s: through the screen, a finding of this code alone gives the status of its class',
    (code, routine) => {
      // One board that the checker passes, and one guard finding of this code that removed
      // nothing. A routine code leaves the slide as it is; any other makes it `corrected`.
      const actions: Stored[] = [
        { id: 'k-s0', type: 'speech', text: 'نكتب القاعدة.' },
        { id: 'k-open', type: 'wb_open' },
        {
          id: 'k-wb_1',
          type: 'wb_draw_latex',
          elementId: 'wb_1',
          groupId: 'wbg_1',
          latex: 'y = 2x + 3',
          x: 60,
          y: 40,
          width: 400,
          height: 80,
        },
        { id: 'k-s1', type: 'speech', text: 'هذه معادلة مستقيم.' },
        { id: 'k-clear', type: 'wb_clear' },
        { id: 'k-close', type: 'wb_close' },
      ];
      const scene = boardSceneOf('stage-wbpi-codes', 'scene-codes', 1, 'codes', actions);
      const outcome = screenLectureBoardValidation(scene as never, {
        mode: 'enforce',
        sourceTexts: ['y = 2x + 3'],
        subjectCode: 'MATH',
        teachingModel: V16,
        guardFindings: {
          codes: [],
          summary: [
            { code, count: 1, rules: ['pi.one'], elementIds: ['wb_1'], outcome: 'corrected' },
          ],
          details: [
            {
              code,
              rule: 'pi.one',
              reason: 'one finding of this code',
              actionIndex: 2,
              actionType: 'wb_draw_latex',
              elementId: 'a',
              mintedId: 'wb_1',
              outcome: 'corrected',
              original: {},
            },
          ],
        },
      });
      expect(outcome).toBe(routine ? 'pass' : 'corrected');
    },
  );

  it.runIf(HAS_GUARD).each(table)(
    '%s: the guard’s list gives the class of the table',
    (code, routine) => {
      expect(typeof guardList).toBe('function');
      expect(guardList!(code)).toBe(routine);
    },
  );

  it.runIf(HAS_GUARD)(
    'the lists are closed: every code the guard’s source names is classified',
    () => {
      const source = [
        'packages/@openmaic/generation/src/whiteboard-phase-guard.ts',
        'packages/@openmaic/generation/src/whiteboard-layout-v16.ts',
        'packages/@openmaic/generation/src/whiteboard-guard-evidence.ts',
      ]
        .map((file) => readFileSync(join(ROOT, file), 'utf8'))
        .join('\n');
      const named = [...new Set(source.match(/'WB_[A-Z0-9_]+'/g) ?? [])]
        .map((literal) => literal.slice(1, -1))
        // A family named by its prefix (`WB_FORMATION_`) is its members, listed in the table.
        .filter((code) => !code.endsWith('_'))
        .sort();
      const classified = [
        ...ROUTINE_GUARD_CODES,
        ...NON_ROUTINE_GUARD_CODES,
        ...GUARD_CODES_OUTSIDE_THE_TABLE,
      ];
      expect(named.filter((code) => !classified.includes(code))).toEqual([]);
      // Every code outside the table is not routine, for the guard and for the screen.
      for (const code of GUARD_CODES_OUTSIDE_THE_TABLE) {
        expect(guardList!(code), code).toBe(false);
        expect(isRoutineGuardCode(code), code).toBe(false);
      }
    },
  );

  it.runIf(HAS_GUARD)(
    'a finding that is not routine survives a full list of routine ones, and decides the status',
    async () => {
      // Sixty groups, each written over the one before it, so each moves down: sixty routine
      // records, more than the detail list keeps. Then one reference to a drawing that does
      // not exist: the one finding that is not routine, written last.
      const lines: WriterItem[] = [{ type: 'text', content: 'نكتب ستين سطرا ثم نشير إلى سطر.' }];
      for (let n = 0; n <= 60; n += 1) {
        lines.push({
          type: 'action',
          name: 'wb_draw_text',
          params: {
            elementId: `r${n}`,
            groupId: `g${n}`,
            content: `سطر ${n}`,
            x: 60,
            y: 40,
            width: 400,
            height: 60,
          },
        });
        lines.push({ type: 'text', content: `هذا السطر رقم ${n}.` });
      }
      lines.push({ type: 'action', name: 'wb_refer', params: { elementId: 'nothing' } });
      lines.push({
        type: 'action',
        name: 'wb_draw_text',
        params: {
          elementId: 'end',
          groupId: 'g0',
          content: 'النهاية',
          x: 560,
          y: 40,
          width: 380,
          height: 60,
        },
      });
      lines.push({ type: 'text', content: 'وهذه هي النهاية.' });
      const fixture = { ...writerFixture('W2'), reply: lines, source: 'سطر' } as WriterFixture;
      const board = await generateBoard(fixture);
      expect(board.calls).toBe(1);
      const summary = new Map((board.findings.summary ?? []).map((entry) => [entry.code, entry]));
      // By hand: 61 groups stand at y 40; the first stays and each of the other 60 moves
      // under the one before it. The count is exact, whatever the list keeps.
      expect(summary.get('WB_LAYOUT_GROUP_MOVE')?.count).toBe(60);
      expect(summary.get('WB_REF_UNKNOWN')?.count).toBe(1);
      const details = board.findings.details ?? [];
      expect(details.length).toBeLessThan(61);
      // What is not routine is listed first, so the limit cannot remove it.
      expect(details[0]).toMatchObject({ code: 'WB_REF_UNKNOWN', outcome: 'corrected' });
      expect(guardList!(details[0]!.code)).toBe(false);
      // The real screen reads the status from the summary: `corrected`, not `pass`.
      const screened = screenBoard(fixture, board.actions, board.findings);
      expect(screened.outcome).toBe('corrected');
      expect(screened.scene.actions).toEqual(board.actions);
      // And with the one finding taken out of the summary and the list, it is `pass`: the
      // sixty routine records alone never change the status.
      const routineOnly = {
        ...board.findings,
        summary: board.findings.summary!.filter((entry) => entry.code !== 'WB_REF_UNKNOWN'),
        details: details.filter((detail) => detail.code !== 'WB_REF_UNKNOWN'),
      };
      expect(screenBoard(fixture, board.actions, routineOnly).outcome).toBe('pass');
    },
  );
});
