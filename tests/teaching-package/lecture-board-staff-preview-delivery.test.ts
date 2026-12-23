/**
 * Vertical expandable whiteboard, plan §4.10 and §4.14 (Staff Preview delivery): which
 * learner read carries the lecture board, and the runtime header that goes with it.
 *
 * The board (`wb_*` Actions) is kept for exactly one read: a grant-covered learner `GET`
 * whose evaluation SUCCEEDED (condition 1), under a staff preview grant (2), of a package
 * whose resolved Teaching Model is g5.v16 (3), from a client that declared
 * `lecture_board_v1` (4). That same response, and no other, carries
 * `x-kafuo-lecture-board-runtime: expandable`. Each condition is taken away in turn here,
 * and every refusal of the evaluation is shown to deliver nothing.
 *
 * Also here, from the review of this phase: the production shape of the grant (the signed
 * model claim decides condition 3), grants that do not cover the Stage, a held scene whose
 * board starts before its boundary, a document read that declares `attempt_release_v1`, and
 * the reviewer's verdict with the four fields of the validation phase in no learner read.
 *
 * Real persistence (PGlite), real grants (the Phase 0 fixture, disposable secret), the real
 * route. The backend's access answer is a stub. No model, grader or TTS call.
 *
 * The capability strings are the web client's own (`lib/playback/attempt-hold.ts`), which
 * declare the token in the same commit that makes the server keep the board for it. "Before"
 * is what the same client sent before this phase, and what any client that cannot play a
 * board still sends.
 */
import { collectFixtureEvidence, fixtureGeometry } from '../fixtures/whiteboard-episode/geometry';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { readStageFreshnessManifest } from '@openmaic/storage';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  WHITEBOARD_EPISODE_CAPABILITY,
  WHITEBOARD_SENTENCE_HOLD_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type {
  AppDocument,
  AppDocumentOutline,
  AppStage,
} from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import {
  TE_WEB_DOCUMENT_CAPABILITIES,
  TE_WEB_LEARNER_CAPABILITIES,
} from '@/lib/playback/attempt-hold';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { WHITEBOARD_EPISODE_LEARNER_REFUSAL } from '@/lib/server/teaching-package/learner-quiz-delivery';
import type {
  LearnerCheckpoint,
  LearnerNativeSentenceCheckpoint,
  LearnerNativeStepCheckpoint,
  LearnerSceneCheckpoint,
} from '@/lib/server/tutor/kafuo-integration-client';
import type { AppScene } from '@/lib/types/stage';
import type { LegacySpeechAction } from '@/lib/types/action';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { F7_ITEM, F7_PROOF, F7_SECRET, heldScene } from '../../e2e/fixtures/gtp11-stack';
import {
  grantCookie,
  mintAuthoringGrant,
  mintLearnerGrant,
  mintStaffPreviewGrant,
  useDisposableGrantSecret,
  type GrantTarget,
} from '../../e2e/fixtures/signed-grants';

const kafuo = vi.hoisted(() => ({
  answer: { allowed: true } as { allowed: true } | { allowed: false; reason: string } | Error,
  /** The backend has recorded a release of every held activity it is asked about. */
  released: false,
  releaseReads: 0,
  checkpoint: null as LearnerSceneCheckpoint | null,
  nativeStepCheckpoint: null as
    | LearnerNativeStepCheckpoint
    | LearnerNativeSentenceCheckpoint
    | null,
  checkpointReads: [] as Array<{
    kind: LearnerCheckpoint['kind'];
    stageId: string;
    learnerRef: string;
  }>,
}));
const faults = vi.hoisted(() => ({ versionRead: false, retainedRun: false }));

vi.mock('@/lib/server/classroom-storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/classroom-storage')>();
  return {
    ...actual,
    get CLASSROOMS_DIR() {
      return process.env.OPENMAIC_CLASSROOMS_DIR ?? actual.CLASSROOMS_DIR;
    },
  };
});

vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>();
  return {
    ...actual,
    getKafuoIntegrationClient: () => ({
      async checkLearnerAccess(request: { checkpoint?: (typeof kafuo.checkpointReads)[number] }) {
        if (kafuo.answer instanceof Error) throw kafuo.answer;
        if (request.checkpoint) {
          kafuo.checkpointReads.push(request.checkpoint);
          const checkpoint =
            request.checkpoint.kind === 'scene-v1' ? kafuo.checkpoint : kafuo.nativeStepCheckpoint;
          if (kafuo.answer.allowed && checkpoint) {
            return { allowed: true, checkpoint };
          }
        }
        return kafuo.answer;
      },
      async activityReleases(request: {
        activities: Array<{ sceneId: string; activityId: string }>;
      }) {
        kafuo.releaseReads += 1;
        return kafuo.released
          ? request.activities.map(({ sceneId, activityId }) => ({
              sceneId,
              activityId,
              reason: 'verified_attempt' as const,
            }))
          : [];
      },
    }),
  };
});
vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/persistence/teaching-package')>();
  return {
    ...actual,
    // The version row cannot be read (the Teaching Model is then unreadable).
    readVersion: async (...args: Parameters<typeof actual.readVersion>) => {
      if (faults.versionRead) throw new Error('injected: the version row cannot be read');
      return actual.readVersion(...args);
    },
    // The retained run cannot be read (the attempt hold cannot be computed).
    readRetainedVersionContext: async (
      ...args: Parameters<typeof actual.readRetainedVersionContext>
    ) => {
      if (faults.retainedRun) throw new Error('injected: the retained run cannot be read');
      return actual.readRetainedVersionContext(...args);
    },
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const RUNTIME_HEADER = 'x-kafuo-lecture-board-runtime';
const TENANT = 'tenant-wb';
const V16: GrantTarget = { tenantId: TENANT, versionId: 'tpv-wb-v16', stageId: 'stage-wb-v16' };
const PINNED: GrantTarget = { tenantId: TENANT, versionId: 'tpv-wb-v15', stageId: 'stage-wb-v15' };
const UNRESOLVED: GrantTarget = {
  tenantId: TENANT,
  versionId: 'tpv-wb-unresolved',
  stageId: 'stage-wb-unresolved',
};

/**
 * What the web client declares: on its document read, and on the re-read of one scene. And
 * what it declared before this phase (the same strings without the token).
 */
const DOCUMENT_WITH_BOARD = TE_WEB_DOCUMENT_CAPABILITIES;
const SCENE_WITH_BOARD = TE_WEB_LEARNER_CAPABILITIES;
const DOCUMENT_TODAY =
  'activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1';
const SCENE_TODAY = `attempt_release_v1,${DOCUMENT_TODAY}`;

/**
 * A board in the expandable format: a group id on each drawing, a drawing below the base
 * sheet, and a reference. Stored exactly like this.
 */
const BOARD_ACTIONS = [
  { id: 'intro', type: 'speech', text: 'نبدأ الحل على السبورة.' },
  { id: 'a-open', type: 'wb_open' },
  {
    id: 'a-wb_1',
    type: 'wb_draw_text',
    elementId: 'wb_1',
    groupId: 'wbg_1',
    content: 'المعطى: س = 2',
    x: 60,
    y: 40,
    width: 400,
    height: 60,
  },
  { id: 'step-1', type: 'speech', text: 'نكتب المعطى.' },
  {
    id: 'a-wb_2',
    type: 'wb_draw_latex',
    elementId: 'wb_2',
    groupId: 'wbg_1',
    latex: 'x^2 = 4',
    x: 60,
    y: 700,
  },
  { id: 'a-refer', type: 'wb_refer', elementIds: ['wb_1'] },
  { id: 'step-2', type: 'speech', text: 'ثم نرجع إلى المعطى.' },
  { id: 'a-close', type: 'wb_close' },
  { id: 'after', type: 'speech', text: 'انتهينا.' },
];
const SPEECH_IDS = ['intro', 'step-1', 'step-2', 'after'];
/**
 * The reviewer's verdict on the board, in the shape `lib/types/stage.ts` gives it, with the
 * four fields the validation phase added: `boardStandalone`, `boardPreflight`,
 * `board.guardSummary` and `board.validatorCodes`. All of it is an author's to read and
 * never a learner's.
 */
const VERDICT = {
  board: {
    outcome: 'corrected',
    codes: ['WB_TEST_CODE'],
    validator: 'test',
    guardSummary: [
      {
        code: 'WB_TEST_GUARD_CODE',
        count: 2,
        rules: ['wb-test-guard-rule'],
        elementIds: ['wb_1'],
        outcome: 'corrected',
      },
    ],
    validatorCodes: ['WB_TEST_VALIDATOR_CODE'],
  },
  boardStandalone: {
    state: 'dependent',
    codes: ['WB_TEST_STANDALONE_CODE'],
    inputDigest: 'wb-test-input-digest',
  },
  boardPreflight: { findings: [{ code: 'WB_TEST_PREFLIGHT_CODE', elementIds: ['wb_2'] }] },
};
/** The verdict's key, its four fields by name, and every value only the verdict holds. */
const VERDICT_NAMES = [
  'visualValidation',
  'boardStandalone',
  'boardPreflight',
  'guardSummary',
  'validatorCodes',
];
const VERDICT_VALUES = [
  'WB_TEST_CODE',
  'WB_TEST_GUARD_CODE',
  'wb-test-guard-rule',
  'WB_TEST_VALIDATOR_CODE',
  'WB_TEST_STANDALONE_CODE',
  'wb-test-input-digest',
  'WB_TEST_PREFLIGHT_CODE',
];
/** No learner read holds any of it. */
function expectNoVerdict(text: string): void {
  for (const word of [...VERDICT_NAMES, ...VERDICT_VALUES]) {
    expect(text, word).not.toContain(word);
  }
}
const QUIZ_KEY = 'the-secret-quiz-explanation';
const ORDINARY_MEDIA_FILE = 'signed-ordinary-figure.png';

const boardScene = (stageId: string): AppScene => {
  const scene = makeSlideScene('scene-board', stageId, 2, 'Board');
  if (stageId === V16.stageId && scene.content.type === 'slide') {
    scene.content.canvas.elements.push({
      type: 'image',
      id: 'ordinary-figure',
      left: 0,
      top: 0,
      width: 20,
      height: 20,
      rotate: 0,
      fixedRatio: true,
      src: `/api/classroom-media/${stageId}/media/${ORDINARY_MEDIA_FILE}`,
    });
  }
  return {
    ...scene,
    actions: BOARD_ACTIONS,
    visualValidation: VERDICT,
  } as unknown as AppScene;
};

const quizScene = (stageId: string): AppScene =>
  ({
    ...makeSlideScene('scene-quiz', stageId, 3, 'Quiz'),
    type: 'quiz',
    content: {
      type: 'quiz',
      questions: [
        {
          id: 'q-1',
          type: 'single',
          question: 'Pick one',
          options: [
            { label: 'Alpha', value: 'A' },
            { label: 'Beta', value: 'B' },
          ],
          answer: ['B'],
          analysis: QUIZ_KEY,
          hasAnswer: true,
          points: 1,
        },
      ],
    },
  }) as unknown as AppScene;

/** The held independent attempt, with a board that starts after its boundary. */
function heldBoardScene(stageId: string): AppScene {
  const scene = heldScene(stageId) as unknown as { actions: Array<{ id: string }> };
  const cue = scene.actions.findIndex((action) => action.id === 's-cue');
  const actions = [
    ...scene.actions.slice(0, cue + 1),
    { id: 'h-open', type: 'wb_open' },
    {
      id: 'h-wb_1',
      type: 'wb_draw_text',
      elementId: 'wb_1',
      groupId: 'wbg_1',
      content: '48 ÷ 4 = 12',
      x: 60,
      y: 40,
    },
    ...scene.actions.slice(cue + 1),
  ];
  return { ...scene, actions, visualValidation: VERDICT } as unknown as AppScene;
}

/**
 * A second held independent attempt of the same book unit, whose board starts BEFORE its
 * boundary: right after the question is read, ahead of the attempt and its cue.
 */
const EARLY_SCENE = 'scene-held-early';
const EARLY_BOARD_TEXT = 'نرسم المربع ونكتب محيطه';
const EARLY_BOARD_ACTIONS = [
  { id: 'e-open', type: 'wb_open' },
  {
    id: 'e-wb_1',
    type: 'wb_draw_text',
    elementId: 'wb_1',
    groupId: 'wbg_1',
    content: EARLY_BOARD_TEXT,
    x: 60,
    y: 40,
  },
];
function heldEarlyBoardScene(stageId: string): AppScene {
  const scene = heldScene(stageId) as unknown as { actions: Array<{ id: string }> };
  const read = scene.actions.findIndex((action) => action.id === 's-read');
  const actions = [
    ...scene.actions.slice(0, read + 1),
    ...EARLY_BOARD_ACTIONS,
    ...scene.actions.slice(read + 1),
  ];
  return {
    ...scene,
    id: EARLY_SCENE,
    order: 4,
    title: 'تطبيق مستقل، السبورة أولا',
    outlineId: 'o-held-early',
    actions,
    visualValidation: VERDICT,
  } as unknown as AppScene;
}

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

let pool: PGlitePool;
let restoreSecret: () => void;

function configureIntegration() {
  vi.stubEnv(
    'KAFUO_INTEGRATION_BASE_URL',
    'https://kafuo.test/api/v2/integrations/teaching-engine',
  );
  vi.stubEnv('TEACHING_ENGINE_WEBHOOK_SECRET', 'whsec-wb');
}

beforeEach(() => freshStore());

async function freshStore() {
  vi.resetModules();
  vi.unstubAllEnvs();
  restoreSecret = useDisposableGrantSecret().restore;
  kafuo.answer = { allowed: true };
  kafuo.released = false;
  kafuo.releaseReads = 0;
  kafuo.checkpoint = null;
  kafuo.nativeStepCheckpoint = null;
  kafuo.checkpointReads.length = 0;
  faults.versionRead = false;
  faults.retainedRun = false;
  vi.stubEnv('DATABASE_URL', `postgres://wb-delivery-${randomUUID()}`);
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'wb-delivery-service-key');
  const db = new PGlite();
  await db.waitReady;
  pool = new PGlitePool(db);
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
    pool: pool as never,
    ownerId: TEACHING_PACKAGE_STAGE_OWNER,
    validateScene: validateAppScene,
    validateStage: validateAppStage,
    mutationFence: teachingPackageStageGuardFence(),
  });

  // The g5.v16 package: a held scene, a board scene with a verdict, a quiz. Its retained run
  // names the held scene's book unit, so the hold is computed as in production.
  const v16Document = makeDocument(V16.stageId, 'WB g5.v16', [
    heldBoardScene(V16.stageId),
    boardScene(V16.stageId),
    quizScene(V16.stageId),
    heldEarlyBoardScene(V16.stageId),
  ]);
  await store.saveDocument({
    ...v16Document,
    stage: { ...v16Document.stage, language: 'ar', subjectCode: 'MATH' },
  } as unknown as AppDocument);
  const learningItem = { type: 'lesson' as const, id: 'li-wb-v16' };
  const v16 = { key: 'g5', version: 'g5.v16' };
  await insertVersion(pool as never, {
    id: V16.versionId,
    aggregate: { tenantId: TENANT, learningItem },
    version: 1,
    status: 'approved',
    currentStageId: V16.stageId,
    teachingModel: v16,
    now: 1,
  });
  await insertAttempt(pool as never, {
    id: 'tpa-wb-v16',
    aggregate: { tenantId: TENANT, learningItem },
    kind: 'initial',
    status: 'succeeded',
    requestedByActorRef: 'actor-wb',
    teachingModel: v16,
    inputSnapshot: {
      learningItem,
      teachingModel: v16,
      learningObjectives: [],
      contentUnitRefs: [],
      sourceRefs: [],
      generationContext: {},
      generationOptions: {},
      requirementDigest: '0'.repeat(64),
      requirementPreview: 'wb delivery',
      pdfContentSummary: null,
      requestedAt: 1,
      subjectCode: 'MATH',
      bookStructure: {
        templateVersionId: '3',
        rules: [],
        units: [
          {
            contentUnitId: 'u-1',
            kind: 'UNDERSTANDING_CHECK',
            element: 'try_it',
            required: true,
            partIndex: 1,
          },
        ],
      },
      teacherGuide: {
        guideId: 'tg-wb',
        items: [
          {
            contentUnitId: 'u-1',
            label: '1A',
            status: 'approved',
            answer: { type: 'number', value: 12, unit: 'سم' },
          },
        ],
      },
    } as never,
    now: 1,
  });
  await pool.query('UPDATE teaching_package_versions SET current_attempt_id = $2 WHERE id = $1', [
    V16.versionId,
    'tpa-wb-v16',
  ]);
  await pool.query(
    'UPDATE teaching_package_generation_attempts SET version_id = $2 WHERE id = $1',
    ['tpa-wb-v16', V16.versionId],
  );
  await upsertSourceContext(pool as never, {
    tenantId: TENANT,
    attemptId: 'tpa-wb-v16',
    contentResourceId: 'cr-wb',
    measuredSha256: '0'.repeat(64),
    text: F7_ITEM,
    sourceKind: 'kafuo_normalized',
    normalizedPackageId: 'np-wb',
    normalizedSchemaVersion: '1',
  });
  await upsertContentUnits(pool as never, {
    tenantId: TENANT,
    attemptId: 'tpa-wb-v16',
    units: [{ unitId: 'u-1', orderIndex: 0, role: 'explanation', normalizedText: F7_ITEM }],
  });

  // A pinned package and one whose Teaching Model cannot be resolved, each with the SAME
  // stored board.
  for (const [target, model] of [
    [PINNED, 'g5.v15'],
    [UNRESOLVED, 'g5.v15'],
  ] as const) {
    await store.saveDocument(
      makeDocument(target.stageId, `WB ${target.versionId}`, [
        boardScene(target.stageId),
        quizScene(target.stageId),
      ]),
    );
    await insertVersion(pool as never, {
      id: target.versionId,
      aggregate: {
        tenantId: TENANT,
        learningItem: { type: 'lesson', id: `li-${target.versionId}` },
      },
      version: 1,
      status: 'approved',
      currentStageId: target.stageId,
      teachingModel: { key: 'g5', version: model },
      now: 1,
    });
  }
  await pool.query(
    `UPDATE teaching_package_versions SET teaching_model_version = '' WHERE id = $1`,
    [UNRESOLVED.versionId],
  );
}

afterEach(() => closeStore());

async function closeStore() {
  restoreSecret();
  vi.unstubAllEnvs();
  await pool.end();
}

async function read(path: string, cookie: string, capabilities?: string): Promise<Response> {
  const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
  return handlePersistenceRequest(
    new Request(`http://localhost/api/persistence${path}`, {
      headers: {
        cookie,
        ...(capabilities === undefined ? {} : { 'x-kafuo-client-capabilities': capabilities }),
      },
    }),
    { poolFactory: () => pool as never },
  );
}
const readDocument = (target: GrantTarget, cookie: string, capabilities?: string) =>
  read(`/documents/${target.stageId}`, cookie, capabilities);
const readScene = (target: GrantTarget, sceneId: string, cookie: string, capabilities?: string) =>
  read(`/documents/${target.stageId}/scenes/${sceneId}`, cookie, capabilities);

interface DeliveredScene {
  id: string;
  actions?: Array<Record<string, unknown> & { id: string; type: string }>;
  attemptBoundary?: { state?: string };
  visualValidation?: unknown;
}
interface DeliveredDocument {
  scenes: DeliveredScene[];
  outline?: unknown;
}
const sceneOf = (document: DeliveredDocument, id: string) =>
  document.scenes.find((scene) => scene.id === id)!;
const boardOf = (scene: DeliveredScene) =>
  (scene.actions ?? []).filter((action) => action.type.startsWith('wb_'));
const idsOf = (scene: DeliveredScene) => (scene.actions ?? []).map((action) => action.id);

const staffPreview = (target: GrantTarget) => grantCookie(mintStaffPreviewGrant(target));
const learner = (target: GrantTarget) => grantCookie(mintLearnerGrant(target));

/** Today's read of the board scene: every `wb_*` Action removed, no verdict, no header. */
function expectStrippedBoardScene(response: Response, scene: DeliveredScene): void {
  expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
  expect(idsOf(scene)).toEqual(SPEECH_IDS);
  expect(scene).not.toHaveProperty('visualValidation');
}

describe('WB-DL01 signed Staff Preview scene checkpoint projection', () => {
  const target: GrantTarget = {
    tenantId: TENANT,
    versionId: 'tpv-dl01-native',
    stageId: 'stage-dl01-native',
  };
  const gate = 'TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED';

  async function nativeFixture(
    quizPlacement?: 'before-first' | 'between-episodes',
    withStepProgress = false,
    configureCurrent?: (scene: Extract<AppScene, { type: 'whiteboard-episode' }>) => void,
    _withStateSnapshots = false,
    outline?: AppDocumentOutline,
    configurePrevious?: (scene: Extract<AppScene, { type: 'whiteboard-episode' }>) => void,
    configureAdditionalBoard?: (scene: Extract<AppScene, { type: 'whiteboard-episode' }>) => void,
  ) {
    const { whiteboardEvidenceInput, whiteboardEvidenceRuntimeHash } =
      await import('@/lib/server/teaching-package/whiteboard-episode/rendered-evidence');
    const nativeScene = (id: string, order: number, text: string): AppScene => ({
      ...makeSlideScene(id, target.stageId, order, `Board ${order}`),
      outlineId: id,
      type: 'whiteboard-episode',
      actions: [{ id: `speech-${id}`, type: 'speech', text, audioId: 'DL01_PRIVATE_AUDIO' }],
      content: {
        type: 'whiteboard-episode',
        formatVersion: 1,
        program: {
          episodeId: id,
          title: `Program ${order}`,
          lang: 'en',
          steps: [
            {
              id: `step-${id}`,
              title: `Step ${order}`,
              say: text,
              sentences: [
                { id: `sentence-${id}`, text, delivery: { private: 'DL01_PRIVATE_VOICE' } },
              ],
              ops: [
                { op: 'write', id: `ink-${id}`, text, x: 20, y: 40 },
                {
                  op: 'image',
                  id: `image-${id}`,
                  x: 20,
                  y: 70,
                  w: 100,
                  h: 40,
                  src: 'DL01_PRIVATE_ASSET',
                },
              ],
            },
          ],
        },
      },
    });
    const betweenEpisodes = quizPlacement === 'between-episodes';
    const previous = nativeScene('previous', 1, 'Completed board evidence.');
    if (previous.type === 'whiteboard-episode') configurePrevious?.(previous);
    const additional = configureAdditionalBoard
      ? nativeScene('additional', 2, 'Additional completed board.')
      : null;
    if (additional?.type === 'whiteboard-episode') configureAdditionalBoard?.(additional);
    const current = nativeScene(
      'current',
      betweenEpisodes || additional ? 3 : 2,
      'DL01_PRIVATE_CURRENT',
    );
    if (withStepProgress && current.content.type === 'whiteboard-episode') {
      current.content.program.steps.push({
        id: 'step-current-next',
        title: 'DL01_UNAUTHORIZED_NEXT_TITLE',
        say: 'DL01_UNAUTHORIZED_NEXT_NARRATION',
        sentences: [{ id: 'sentence-current-next', text: 'DL01_UNAUTHORIZED_NEXT_NARRATION' }],
        ops: [
          { op: 'write', id: 'ink-current-next', text: 'DL01_UNAUTHORIZED_NEXT_INK', x: 20, y: 40 },
        ],
      });
      current.actions = [
        {
          id: 'speech-current',
          type: 'speech',
          text: 'DL01_PRIVATE_CURRENT DL01_UNAUTHORIZED_NEXT_NARRATION',
        },
      ];
    }
    if (current.type === 'whiteboard-episode') configureCurrent?.(current);
    const future = nativeScene(
      'future',
      betweenEpisodes || additional ? 4 : 3,
      'DL01_PRIVATE_FUTURE',
    );
    const quiz = {
      ...quizScene(target.stageId),
      order: betweenEpisodes ? 2 : 0,
      outlineId: 'dl01-exercise-attempt',
      sourceContentUnitIds: ['native-exercise'],
    };
    if (betweenEpisodes) current.sourceContentUnitIds = ['native-exercise'];
    const scenes = [
      ...(quizPlacement === 'before-first' ? [quiz] : []),
      previous,
      ...(betweenEpisodes ? [quiz] : []),
      ...(additional ? [additional] : []),
      current,
      future,
    ];
    const runtimeSha256 = await whiteboardEvidenceRuntimeHash(scenes);
    // Qualify both episodes so the protected one cannot be refused because of missing evidence.
    for (const scene of betweenEpisodes || withStepProgress
      ? [previous, ...(additional ? [additional] : []), current]
      : [previous]) {
      const input = whiteboardEvidenceInput(target.stageId, scene.id, scenes, runtimeSha256)!;
      scene.visualValidation = {
        whiteboardEpisode: {
          inputDigest: input.inputDigest,
          runtimeSha256,
          captureStageRev: 1,
          captureSceneRev: 1,
          ...fixtureGeometry(input.prefix, input.inputDigest),
          lint: { hard: [], soft: [] },
        },
      };
    }
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    const doc = makeDocument(target.stageId, 'Native Staff Preview', scenes, outline);
    await store.saveDocument({ ...doc, stage: { ...doc.stage, teachingMode: 'whiteboard' } });
    await insertVersion(pool as never, {
      id: target.versionId,
      aggregate: { tenantId: target.tenantId, learningItem: { type: 'lesson', id: 'dl01' } },
      version: 1,
      status: 'approved',
      currentStageId: target.stageId,
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
      now: 1,
    });
    const { rev } = await readStageFreshnessManifest(target.stageId, pool as never);
    await pool.query(
      'UPDATE teaching_package_versions SET submitted_stage_rev = $2 WHERE id = $1',
      [target.versionId, rev],
    );
    configureIntegration();
    const learnerRef = 'signed-staff-learning-session';
    const cookie = grantCookie(mintStaffPreviewGrant(target, { learnerRef }));
    kafuo.checkpoint = {
      kind: 'scene-v1',
      stageId: target.stageId,
      versionId: target.versionId,
      currentSceneId: betweenEpisodes ? future.id : current.id,
      previousSceneIds: betweenEpisodes
        ? [previous.id, current.id]
        : [previous.id, ...(additional ? [additional.id] : [])],
    };
    return {
      cookie,
      learnerRef,
      stageRevision: rev,
      current,
      caps: `${WHITEBOARD_EPISODE_CAPABILITY},${whiteboardRuntimeCapability(runtimeSha256)}`,
    };
  }

  const firstSentence = { id: 'sentence-current', text: 'DL01_PRIVATE_CURRENT' };
  const laterSentence = { id: 'sentence-current-next', text: 'DL01_UNAUTHORIZED_NEXT_NARRATION' };
  const sentenceDurationMs = 120;

  function stepTimeline(stepId: string, sentenceId: string, startMs: number, endMs: number) {
    return {
      formatVersion: 1,
      episodeId: 'current',
      entries: [{ kind: 'op', stepId, opIndex: 0, sentenceId, startMs, endMs }],
    };
  }

  function measuredStepRun(id: string, ...sentences: { id: string; text: string }[]) {
    const text = sentences.map(({ text }) => text).join(' ');
    const digest = sha256Hex(text);
    const fingerprint = 'fp1:' + Buffer.from(sha256Hex(id), 'hex').toString('base64url');
    const durationMs = sentenceDurationMs * sentences.length;
    const fileName = narrationAudioFileName(id, fingerprint, 'wav');
    const audioUrl = `/api/classroom-media/${target.stageId}/audio/${fileName}`;
    const action: LegacySpeechAction = {
      id,
      type: 'speech',
      text,
      audioId: `PRIVATE_RUN_${id}`,
      audioUrl,
      audioProvenance: {
        fingerprint,
        policyVersion: null,
        originalDigest: digest,
        preparedDigest: digest,
        providerId: 'fixture',
        modelId: 'recorded',
        voice: 'local',
        speed: 1,
        responseFormat: 'wav',
        segments: sentences.length,
        preparedChars: text.length,
        originalChars: text.length,
        warningCount: 0,
        generatedAt: '2026-12-09T00:00:00Z',
        reason: 'initial',
        measuredDurationMs: durationMs,
        episodeSegmentMap: {
          durationMs,
          segments: sentences.map(({ id: sentenceId }, index) => ({
            startMs: index * sentenceDurationMs,
            endMs: (index + 1) * sentenceDurationMs,
            sentenceIds: [sentenceId],
          })),
        },
      },
    };
    return { action, fileName, audioUrl, fingerprint, durationMs };
  }

  function fixtureWav(durationMs: number, sample: number): Buffer {
    const size = durationMs * 48;
    const bytes = Buffer.alloc(44 + size);
    bytes.write('RIFF', 0);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(24_000, 24);
    bytes.writeUInt32LE(48_000, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(size, 40);
    for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(sample, offset);
    return bytes;
  }

  async function acceptNarrationStep(scene: AppScene, stageRevision: number, stepId: string) {
    const { deriveNativeEpisodeProgressMetadata } =
      await import('@/lib/server/teaching-package/whiteboard-episode/progress-metadata');
    const metadata = deriveNativeEpisodeProgressMetadata(scene, {
      stageId: target.stageId,
      stageRevision,
      submittedStageRevision: stageRevision,
    })!;
    const proof: LearnerNativeStepCheckpoint = {
      ...kafuo.checkpoint!,
      kind: 'native-step-v1',
      nativeEpisode: {
        episodeId: metadata.episodeId,
        stageRevision,
        programDigest: metadata.programDigest,
        lastVisibleStepId: stepId,
      },
    };
    kafuo.nativeStepCheckpoint = proof;
    return proof;
  }

  async function fetchNarration(url: string, cookie: string, range: string | null = 'bytes=44-49') {
    const { GET } = await import('@/app/api/classroom-media/[classroomId]/[...path]/route');
    const request = new NextRequest(new URL(url, 'http://localhost'), {
      headers: { cookie, ...(range ? { range } : {}) },
    });
    const [, , , classroomId, ...path] = request.nextUrl.pathname.split('/');
    return GET(request, { params: Promise.resolve({ classroomId: classroomId!, path }) });
  }

  it('G2-11 returns only exact pause controls before the first sentence', async () => {
    vi.stubEnv(gate, 'true');
    const { cookie, caps, current, stageRevision } = await nativeFixture(
      undefined,
      true,
      (scene) => {
        scene.actions = [
          {
            id: 'lead-pause',
            type: 'pause',
            purpose: 'thinking',
            resume: 'auto',
            durationMs: 1000,
          },
          measuredStepRun('leading-run', firstSentence, laterSentence).action,
        ];
      },
    );
    const base = await acceptNarrationStep(current, stageRevision, 'step-current');
    const { deriveNativeEpisodeProgressMetadata } =
      await import('@/lib/server/teaching-package/whiteboard-episode/progress-metadata');
    expect(
      deriveNativeEpisodeProgressMetadata(current, {
        stageId: target.stageId,
        stageRevision,
        submittedStageRevision: stageRevision,
      })?.sentenceHolds,
    ).toEqual([
      {
        actionId: 'lead-pause',
        kind: 'pause',
        afterSentenceId: null,
        resume: 'auto',
        durationMs: 1000,
      },
    ]);
    const checkpoint: LearnerNativeSentenceCheckpoint = {
      ...base,
      kind: 'native-step-v2',
      nativeEpisode: {
        ...base.nativeEpisode,
        lastVisibleStepId: null,
        lastVisibleSentenceId: null,
        activeHoldActionId: 'lead-pause',
        activePauseResume: 'auto',
        autoPauseRemainingMs: null,
        cursorVersion: 2,
      },
    };
    kafuo.nativeStepCheckpoint = checkpoint;
    const declared = `${caps},${WHITEBOARD_SENTENCE_HOLD_CAPABILITY}`;
    const held = await readScene(target, current.id, cookie, declared);
    expect(held.status).toBe(200);
    expect(held.headers.get('cache-control')).toBe('private, no-store');
    expect((await held.json()).content).toEqual({
      ...WHITEBOARD_EPISODE_LEARNER_REFUSAL,
      pauseHold: {
        versionId: target.versionId,
        cursorVersion: 2,
        autoPauseRemainingMs: null,
        action: { id: 'lead-pause', type: 'pause', purpose: 'thinking', resume: 'auto' },
      },
    });
    const absent = await readScene(target, current.id, cookie, caps);
    expect((await absent.json()).content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);
    const wrongRuntime = await readScene(
      target,
      current.id,
      cookie,
      `${WHITEBOARD_EPISODE_CAPABILITY},${WHITEBOARD_SENTENCE_HOLD_CAPABILITY}`,
    );
    expect((await wrongRuntime.json()).content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);
    kafuo.nativeStepCheckpoint = {
      ...checkpoint,
      nativeEpisode: { ...checkpoint.nativeEpisode, activeHoldActionId: 'wrong' },
    };
    expect((await (await readScene(target, current.id, cookie, declared)).json()).content).toEqual(
      WHITEBOARD_EPISODE_LEARNER_REFUSAL,
    );
  });

  it.each(['WB-AS01', 'WB-WG02'])(
    '%s projects only the authorized same-step hold and narration',
    async (feature) => {
      const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'as01-sentence-prefix-')));
      try {
        vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
        vi.stubEnv(gate, 'true');
        const widget = feature === 'WB-WG02';
        const prompt = widget ? 'احسب ٣ - ١' : 'احسب ٣ + ٤';
        const releasedText = 'WG02_HELD_TRANSFORM_RESULT';
        const before = measuredStepRun('as01-before-activity', firstSentence);
        const after = measuredStepRun('as01-after-activity', laterSentence);
        const { cookie, caps, current, stageRevision } = await nativeFixture(
          undefined,
          true,
          (scene) => {
            const [step, tail] = scene.content.program.steps;
            scene.content.program.steps = [
              {
                ...step!,
                title: 'DL01_UNAUTHORIZED_NEXT_TITLE',
                say: [firstSentence.text, laterSentence.text].join(' '),
                sentences: [firstSentence, laterSentence],
                ops: widget
                  ? [
                      step!.ops[1]!,
                      {
                        op: 'widget',
                        id: 'demand',
                        kind: 'supply-demand',
                        params: { demandShift: 0, interactive: 'curves' },
                        expect: { price: 'same', quantity: 'same' },
                      },
                      step!.ops[0]!,
                      tail!.ops[0]!,
                      {
                        op: 'transform',
                        target: 'ink-current',
                        kind: 'equivalence',
                        text: releasedText,
                      },
                    ]
                  : [step!.ops[0]!, tail!.ops[0]!],
              },
            ];
            scene.actions = [
              before.action,
              {
                id: 'prove-addition',
                type: 'activity',
                pattern: 'independent_application',
                prompt,
                inputType: 'numeric',
                evaluation: 'deterministic',
                key: { kind: 'numeric', value: widget ? '2' : '7' },
                authority: { source: 'calculation' },
                help: { explanation: 'AS01_HELD_EXPLANATION' },
                ...(widget && {
                  whiteboardWidgetInput: { stepId: 'step-current', widgetId: 'demand' },
                }),
              },
              after.action,
            ];
          },
          widget,
        );
        const directory = join(mediaRoot, target.stageId, 'audio');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, before.fileName), fixtureWav(before.durationMs, 71));
        await writeFile(join(directory, after.fileName), fixtureWav(after.durationMs, 193));
        const base = await acceptNarrationStep(current, stageRevision, 'step-current');
        const proof: LearnerNativeSentenceCheckpoint = {
          ...base,
          kind: 'native-step-v2',
          nativeEpisode: {
            ...base.nativeEpisode,
            lastVisibleSentenceId: firstSentence.id,
            activeHoldActionId: 'prove-addition',
            cursorVersion: 2,
          },
        };
        kafuo.nativeStepCheckpoint = proof;
        const read = (
          capabilities = `${caps},${WHITEBOARD_SENTENCE_HOLD_CAPABILITY}`,
          query = '',
        ) => readScene(target, current.id + query, cookie, capabilities);
        const response = await read();
        expect(response.status).toBe(200);
        const limited = await response.json();
        expect(limited.content.narration).toMatchObject({
          stepId: 'step-current',
          lastVisibleSentenceId: firstSentence.id,
          activeHold: { kind: 'activity', action: { id: 'prove-addition', prompt } },
          sentences: [{ sentenceId: firstSentence.id }],
        });
        expect(JSON.stringify(limited)).not.toMatch(
          /DL01_UNAUTHORIZED|AS01_HELD_EXPLANATION|"key"/,
        );
        const oldUrl = limited.content.narration.audioUrl;
        expect((await fetchNarration(oldUrl, cookie)).status).toBe(206);
        expect((await fetchNarration(after.audioUrl, cookie)).status).toBe(404);
        expect(JSON.stringify(await (await read(caps)).json())).not.toContain(laterSentence.text);
        const { readEditorGrant } = await import('@/lib/server/teaching-package/editor-grant');
        const { readObservedWhiteboardSentence } =
          await import('@/lib/server/tutor/whiteboard-observed-sentence');
        const headers = new Headers({ cookie });
        const grant = readEditorGrant(headers, target.stageId)!;
        const scope = {
          tenantId: grant.tenantId,
          studentRef: grant.student!.studentRef,
          versionId: grant.versionId,
          learningItemId: 'dl01',
          learningItemType: 'lesson' as const,
        };
        const heldObservation = { audioUrl: oldUrl, sentenceId: firstSentence.id };
        expect(
          await readObservedWhiteboardSentence(
            heldObservation,
            current,
            stageRevision,
            grant,
            scope,
          ),
        ).toEqual({
          text: firstSentence.text,
          heldAnswers: expect.arrayContaining([
            expect.objectContaining({ answer: { type: 'number', value: widget ? 2 : 7 } }),
          ]),
        });

        const { resolvePiProtection } = await import('@/lib/server/tutor/pi-held-answer');
        const piProtection = await resolvePiProtection(
          headers,
          { stage: { id: target.stageId, language: 'ar' }, currentSceneId: current.id },
          async () => ({ pool, loadStageDocument: async () => ({ scenes: [current] }) }) as never,
          {
            teachingModelVersion: 'g5.v16',
            failed: false,
            version: {
              id: target.versionId,
              currentStageId: target.stageId,
              status: 'approved',
              submittedStageRev: stageRevision,
            },
          },
          heldObservation,
        );
        expect(piProtection.observedWhiteboard?.sentence).toBe(firstSentence.text);
        expect(piProtection.guard?.check(`الناتج هو ${widget ? 2 : 7}.`)).toBe(true);

        if (widget) {
          const { program, narration } = limited.content;
          expect(program.steps[0].ops).toEqual([
            expect.objectContaining({ op: 'widget', id: 'demand', kind: 'supply-demand' }),
            expect.objectContaining({ op: 'write', id: 'ink-current' }),
          ]);
          expect(narration.activeHold.widgetInput).toEqual({
            stepId: 'step-current',
            widgetId: 'demand',
            opIndex: 0,
          });
          expect(JSON.stringify(limited)).not.toMatch(
            /"expect"|"authority"|WG02_HELD_TRANSFORM_RESULT/,
          );
          expect((await read(undefined, '?whiteboardState=1')).status).toBe(404);
          expect((await read(undefined, '?whiteboardPdf=1')).status).toBe(404);

          // A released activity no longer grants a widget input at the same viewing cursor.
          kafuo.nativeStepCheckpoint = {
            ...proof,
            nativeEpisode: { ...proof.nativeEpisode, activeHoldActionId: null },
          };
          const cleared = await (await read()).json();
          expect(cleared.content.narration).not.toHaveProperty('activeHold');
          expect(cleared.content.program.steps[0].sentences).toEqual([firstSentence]);
          expect((await read(undefined, '?whiteboardState=1')).status).toBe(404);
        }

        kafuo.nativeStepCheckpoint = {
          ...proof,
          nativeEpisode: {
            ...proof.nativeEpisode,
            lastVisibleSentenceId: laterSentence.id,
            activeHoldActionId: null,
            cursorVersion: 3,
          },
        };
        const resumed = await (await read()).json();
        expect(resumed.content.program.steps[0].sentences).toEqual([firstSentence, laterSentence]);
        expect(resumed.content.narration).toMatchObject({
          stepId: 'step-current',
          lastVisibleSentenceId: laterSentence.id,
          sentences: [{ sentenceId: laterSentence.id }],
          timeline: {
            entries: [
              { sentenceId: firstSentence.id, startMs: 0, endMs: 0 },
              ...(widget ? [{ sentenceId: firstSentence.id, startMs: 0, endMs: 0 }] : []),
              { sentenceId: laterSentence.id },
              ...(widget ? [{ sentenceId: laterSentence.id }] : []),
            ],
          },
        });
        expect(resumed.content.narration).not.toHaveProperty('activeHold');
        expect(
          await readObservedWhiteboardSentence(
            { audioUrl: resumed.content.narration.audioUrl, sentenceId: laterSentence.id },
            current,
            stageRevision,
            grant,
            scope,
          ),
        ).toEqual({ text: laterSentence.text });
        expect((await fetchNarration(resumed.content.narration.audioUrl, cookie)).status).toBe(206);
        const released = kafuo.nativeStepCheckpoint;
        // Reuse the URL issued at a legitimately released position while the live position is held.
        kafuo.nativeStepCheckpoint = proof;
        const stillHeld = await fetchNarration(resumed.content.narration.audioUrl, cookie);
        expect(stillHeld.status).toBe(404);
        expect(stillHeld.headers.get('cache-control')).toBe('no-store');
        expect(stillHeld.headers.get('content-range')).toBeNull();
        kafuo.nativeStepCheckpoint = released;
        expect((await fetchNarration(oldUrl, cookie)).status).toBe(404);
        if (widget) {
          expect(JSON.stringify(resumed)).toContain(releasedText);
          const state = await read(undefined, '?whiteboardState=1');
          expect(state.status).toBe(200);
          const exported = await state.json();
          expect(exported.objects).toContainEqual(
            expect.objectContaining({ id: 'ink-current', text: releasedText }),
          );
          expect(JSON.stringify(exported)).not.toMatch(/demandShift|widgetInput|"widgets"/);
        }
      } finally {
        await rm(mediaRoot, { recursive: true, force: true });
      }
    },
  );

  it.each(['plain', 'raster', 'widget'])(
    'WB-CM06 serves one reviewed completed still under the same signed prefix only (%s)',
    async (kind) => {
      const hasRaster = kind === 'raster';
      const widget = kind === 'widget';
      const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'cm06-fallback-')));
      try {
        vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
        vi.stubEnv('ACCESS_CODE', '');
        vi.stubEnv(gate, 'true');
        const {
          readReviewRenditionCapture,
          saveWhiteboardRenderedEvidence,
          whiteboardEvidenceInput,
          whiteboardEvidenceRuntimeHash,
        } = await import('@/lib/server/teaching-package/whiteboard-episode/rendered-evidence');
        const { writeNarrationAudio } = await import('@/lib/server/speech/narration-audio-store');
        const { whiteboardDerivedRenditionDigest } =
          await import('@/lib/server/teaching-package/whiteboard-episode/derived-rendition');
        const { whiteboardEvidenceDeliveryDigest } =
          await import('@/lib/whiteboard/whiteboard-evidence-capture');
        const { whiteboardRuntimeMessage } =
          await import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol');
        const { claimReview, finishReview, insertQueuedReview } =
          await import('@/lib/server/teaching-package/package-review-store');
        const { reviewBaselineOf } =
          await import('@/lib/server/teaching-package/package-review-input');
        const { loadWhiteboardAcademicReviewSnapshot } =
          await import('@/lib/server/teaching-package/package-review');
        const { handlePersistenceRequest } = await import('@/app/api/persistence/[...path]/route');
        const { default: sharp } = await import('sharp');
        const sourceImage = hasRaster
          ? await sharp({
              create: {
                width: 16,
                height: 16,
                channels: 3,
                background: '#484',
              },
            })
              .png()
              .toBuffer()
          : null;
        const sourceDigest = sourceImage
          ? createHash('sha256').update(sourceImage).digest('hex')
          : '';
        const sourceFile = `src_1_${sourceDigest.slice(0, 8)}.png`;
        const sourcePath = `/api/classroom-media/${target.stageId}/media/${sourceFile}`;
        const sourceRef = 'src-1';
        const raster = sourceImage && {
          ref: sourceRef,
          mime: 'image/png' as const,
          sha256: sourceDigest,
          base64: sourceImage.toString('base64'),
        };
        const setRasterVerdict = async (verdict: 'approved' | 'unresolved') => {
          const { getVerdictStore } = await import('@/lib/server/visual-compliance');
          const { resolveMoeBrandProfile } =
            await import('@/lib/server/visual-compliance/brand-profile');
          const verdicts = await getVerdictStore();
          await verdicts.put({
            profileId: resolveMoeBrandProfile().id,
            checksum: sourceDigest,
            verdict,
            reasons: [],
            method: 'operator',
            screenedAt: 1,
          });
        };
        const holdSentence = { id: 'cm06-held-sentence', text: 'Answer after the activity.' };
        const run = measuredStepRun('cm06-allowed-run', firstSentence, laterSentence);
        const held = measuredStepRun('cm06-held-run', holdSentence);
        const steps = [firstSentence, laterSentence, holdSentence].map((sentence, index) => ({
          id: `cm06-step-${index}`,
          title: sentence.text,
          say: sentence.text,
          sentences: [sentence],
          ops: [
            ...(hasRaster && index === 1
              ? [
                  {
                    op: 'image' as const,
                    id: 'cm06-raster',
                    src: sourcePath,
                    x: 20,
                    y: 150,
                    w: 200,
                    h: 200,
                  },
                ]
              : []),
            ...(widget && index === 1
              ? [
                  {
                    op: 'widget' as const,
                    id: 'cm06-demand',
                    kind: 'supply-demand' as const,
                    params: {
                      show: ['axes', 'demand', 'supply'],
                      demandShift: 0,
                      interactive: 'curves',
                    },
                    expect: { price: 'same', quantity: 'same' },
                  },
                ]
              : []),
            {
              op: 'write' as const,
              id: `cm06-ink-${index}`,
              text: sentence.text,
              x: 30,
              y: 50 + index * 50,
            },
          ],
        }));
        const current: Extract<AppScene, { type: 'whiteboard-episode' }> = {
          ...makeSlideScene('cm06-board', target.stageId, 0, 'Reviewed fallback'),
          outlineId: 'cm06-board',
          type: 'whiteboard-episode',
          ...(hasRaster && { sourceContentUnitIds: ['u-source'] }),
          actions: [
            run.action,
            widget
              ? {
                  id: 'hold',
                  type: 'activity',
                  pattern: 'independent_application',
                  prompt: 'احسب ٣ - ١',
                  inputType: 'numeric',
                  evaluation: 'deterministic',
                  key: { kind: 'numeric', value: '2' },
                  authority: { source: 'calculation' },
                  whiteboardWidgetInput: { stepId: steps[1]!.id, widgetId: 'cm06-demand' },
                }
              : {
                  id: 'hold',
                  type: 'pause',
                  purpose: 'observation',
                  resume: 'auto',
                  durationMs: 1000,
                },
            held.action,
          ],
          content: {
            type: 'whiteboard-episode',
            formatVersion: 1,
            program: { episodeId: 'cm06-board', title: 'Reviewed fallback', lang: 'ar', steps },
          },
        };
        const aggregate = {
          tenantId: target.tenantId,
          learningItem: { type: 'lesson' as const, id: 'dl01' },
        };
        const teachingModel = { key: 'g5', version: 'g5.v16' } as const;
        const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
          pool: pool as never,
          ownerId: TEACHING_PACKAGE_STAGE_OWNER,
          validateScene: validateAppScene,
          validateStage: validateAppStage,
        });
        const outline = {
          requirement: 'Approved source figure',
          generationComplete: true,
          createdAt: 1,
          updatedAt: 1,
          outlines: [
            {
              id: current.id,
              type: 'whiteboard-episode',
              order: 0,
              title: current.title,
              description: 'Approved source figure',
              keyPoints: [],
              sourceContentUnitIds: ['u-source'],
              sourceFigureIds: [sourceRef],
            },
          ],
          sourceVisuals: [
            {
              id: sourceRef,
              servingPath: sourcePath,
              sha256: sourceDigest,
              mimeType: 'image/png',
              pageNumber: 1,
              contentResourceId: 'source-book',
              contentRevisionId: 'book-revision-1',
              sourceContentUnitIds: ['u-source'],
            },
          ],
        };
        const document = makeDocument(
          target.stageId,
          current.title,
          [current],
          hasRaster ? (outline as unknown as AppDocumentOutline) : undefined,
        );
        await store.saveDocument({
          ...document,
          stage: { ...document.stage, teachingMode: 'whiteboard' },
        });
        await insertVersion(pool as never, {
          id: target.versionId,
          aggregate,
          version: 1,
          status: 'draft',
          currentStageId: target.stageId,
          teachingMode: 'whiteboard',
          teachingModel,
          now: 1,
        });
        for (const track of [run, held])
          await writeNarrationAudio({
            rootDir: mediaRoot,
            stageId: target.stageId,
            actionId: track.action.id,
            fingerprint: track.fingerprint,
            format: 'wav',
            bytes: fixtureWav(track.durationMs, 1000),
          });
        const before = await readStageFreshnessManifest(target.stageId, pool as never);
        const runtime = await whiteboardEvidenceRuntimeHash([current]);
        const inputs = whiteboardEvidenceInput(target.stageId, current.id, [current], runtime)!;
        let authorDelivery = inputs.delivery;
        if (sourceImage) {
          const directory = join(mediaRoot, target.stageId, 'media');
          await mkdir(directory, { recursive: true });
          await writeFile(join(directory, sourceFile), sourceImage);
          await setRasterVerdict('approved');
          // A raw URL digest cannot stand in for a capture of the authorized pixels.
          await expect(
            saveWhiteboardRenderedEvidence(
              pool as never,
              { ...target, purpose: 'edit', capability: 'write' },
              current.id,
              {
                stageRev: before.rev,
                sceneRev: before.scenes[0]!.rev,
                runtimeSha256: runtime,
                deliveryDigest: await whiteboardEvidenceDeliveryDigest(inputs.delivery),
                evidence: whiteboardRuntimeMessage('evidence', {
                  requestId: 'raw-capture',
                  episodeId: current.id,
                  boxes: [],
                  lint: { hard: [], soft: [] },
                  snapshots: [],
                }),
              },
            ),
          ).rejects.toMatchObject({ code: 'STALE_STATE' });
          const preview = await readScene(
            target,
            `${current.id}?whiteboardAuthorPreview=1&revision=${before.rev}`,
            grantCookie(mintAuthoringGrant(target, { purpose: 'edit' })),
          );
          expect(preview.status).toBe(200);
          expect(preview.headers.get('cache-control')).toBe('private, no-store');
          const payload = await preview.json();
          expect(payload.rasters).toEqual([raster]);
          expect(payload.scene.content.program.steps[1].ops[0].src).toBe(sourceRef);
          expect(JSON.stringify(payload)).not.toContain(sourcePath);
          authorDelivery = [
            {
              episodeId: current.id,
              program: payload.scene.content.program,
              rasters: payload.rasters,
            },
          ];
        }
        const rendition = await Promise.all(
          steps.map(async ({ id }, index) => ({
            stepId: id,
            boardHeight: 900,
            bands: [
              {
                top: 0,
                width: 1600,
                height: 900,
                pngBase64: (
                  await sharp({
                    create: {
                      width: 1600,
                      height: 900,
                      channels: 3,
                      background: ['#eee', '#484', '#f33'][index]!,
                    },
                  })
                    .png()
                    .toBuffer()
                ).toString('base64'),
              },
            ],
          })),
        );
        const { whiteboardRuntimeDocumentForScenes } =
          await import('@/lib/server/teaching-package/whiteboard-episode/runtime-profile');
        const evidence = await collectFixtureEvidence(
          (await whiteboardRuntimeDocumentForScenes([current])).html,
          authorDelivery,
        );
        const saved = await saveWhiteboardRenderedEvidence(
          pool as never,
          {
            ...target,
            purpose: 'edit',
            capability: 'write',
          },
          current.id,
          {
            stageRev: before.rev,
            sceneRev: before.scenes[0]!.rev,
            runtimeSha256: runtime,
            deliveryDigest: await whiteboardEvidenceDeliveryDigest(authorDelivery),
            evidence,
            rendition,
          },
        );
        if (hasRaster) {
          const author = grantCookie(mintAuthoringGrant(target, { purpose: 'edit' }));
          const resumePreview = (revision: number) =>
            readScene(
              target,
              `${current.id}?whiteboardAuthorPreview=1&revision=${revision}&run=1`,
              author,
            );
          expect((await resumePreview(before.rev)).status).toBe(404);
          const resumed = await resumePreview(saved.stageRev);
          expect(resumed.status).toBe(200);
          expect(await resumed.json()).toMatchObject({
            runIndex: 1,
            speechActionId: held.action.id,
            run: { audioId: held.audioUrl, startSentenceId: holdSentence.id },
          });
        }
        const snapshot = (await loadWhiteboardAcademicReviewSnapshot(
          pool as never,
          target.stageId,
        ))!;
        const manifest = snapshot.scenes[0]!.visualValidation!.whiteboardEpisode!.rendition!;
        if (hasRaster) {
          expect(manifest.scope.rasterStepDigests).toHaveLength(steps.length);
          expect(
            await readReviewRenditionCapture(pool as never, manifest, snapshot.scenes),
          ).toEqual(rendition);
        }
        const reviewBaseline = reviewBaselineOf(snapshot.scenes, snapshot.context);
        const reviewId = await insertQueuedReview(pool as never, {
          id: 'cm06-reviewed',
          aggregate,
          versionId: target.versionId,
          attemptId: 'cm06-review-attempt',
          stageId: target.stageId,
          subjectCode: null,
          now: 1,
        });
        await claimReview(pool as never, reviewId, { workerId: 'fixture', now: 2, leaseMs: 1000 });
        await finishReview(
          pool as never,
          reviewId,
          'fixture',
          {
            status: 'passed',
            reviewedStageRev: saved.stageRev,
            reviewedStageDigest: reviewBaseline.digest,
            reviewBaseline: {
              ...reviewBaseline,
              renditionDigests: [whiteboardDerivedRenditionDigest(manifest)!],
            },
          },
          3,
        );
        await pool.query(
          `UPDATE teaching_package_versions SET status = 'approved', submitted_stage_rev = $2 WHERE id = $1`,
          [target.versionId, saved.stageRev],
        );
        configureIntegration();
        kafuo.checkpoint = {
          kind: 'scene-v1',
          stageId: target.stageId,
          versionId: target.versionId,
          currentSceneId: current.id,
          previousSceneIds: [],
        };
        const staff = grantCookie(
          mintStaffPreviewGrant(target, { learnerRef: 'signed-staff-learning-session' }),
        );
        const caps = [
          WHITEBOARD_EPISODE_CAPABILITY,
          whiteboardRuntimeCapability(runtime),
          ...(widget ? [WHITEBOARD_SENTENCE_HOLD_CAPABILITY] : []),
        ].join(',');
        const authorize = async (index: number, rev = saved.stageRev) => {
          const base = await acceptNarrationStep(current, rev, steps[index]!.id);
          if (widget)
            kafuo.nativeStepCheckpoint = {
              ...base,
              kind: 'native-step-v2',
              nativeEpisode: {
                ...base.nativeEpisode,
                lastVisibleSentenceId: steps[index]!.sentences[0]!.id,
                activeHoldActionId: index === 1 ? 'hold' : null,
                cursorVersion: index + 1,
              },
            };
        };
        const still = (audioUrl: string, sentenceId: string, cookie = staff) =>
          handlePersistenceRequest(
            new Request(
              `http://localhost/api/persistence/documents/${target.stageId}/scenes/${current.id}?whiteboardFallback=1`,
              {
                headers: {
                  cookie,
                  'x-kafuo-client-capabilities': caps,
                  'x-kafuo-whiteboard-completion': JSON.stringify({ audioUrl, sentenceId }),
                },
              },
            ),
            { poolFactory: () => pool as never },
          );
        await authorize(0);
        const first = await (await readScene(target, current.id, staff, caps)).json();
        const firstAudio = first.content.narration.audioUrl;
        const initial = await still(firstAudio, firstSentence.id);
        expect(initial.status).toBe(200);
        expect(initial.headers.get('cache-control')).toBe('private, no-store');
        expect(await initial.json()).toEqual(rendition[0]);
        expect((await still(firstAudio, laterSentence.id)).status).toBe(404);
        const another = grantCookie(
          mintStaffPreviewGrant(target, { learnerRef: 'other-staff-learning-session' }),
        );
        expect((await still(firstAudio, firstSentence.id, another)).status).toBe(404);

        await authorize(1);
        const afterAdvance = await still(firstAudio, firstSentence.id);
        expect(afterAdvance.status).toBe(200);
        expect(await afterAdvance.json()).toEqual(rendition[0]);
        expect((await fetchNarration(firstAudio, staff)).status).toBe(404);
        if (hasRaster) {
          const second = await (await readScene(target, current.id, staff, caps)).json();
          const secondAudio = second.content.narration.audioUrl;
          expect(second.content.rasters).toEqual([raster]);
          expect(await (await still(secondAudio, laterSentence.id)).json()).toEqual(rendition[1]);
          await setRasterVerdict('unresolved');
          expect(
            await readReviewRenditionCapture(pool as never, manifest, snapshot.scenes),
          ).toBeNull();
          expect((await still(secondAudio, laterSentence.id)).status).toBe(404);
          expect(await (await still(firstAudio, firstSentence.id)).json()).toEqual(rendition[0]);
        }
        if (widget) {
          const second = await (await readScene(target, current.id, staff, caps)).json();
          const { audioUrl, activeHold } = second.content.narration;
          expect(activeHold.widgetInput).toEqual({
            stepId: steps[1]!.id,
            widgetId: 'cm06-demand',
            opIndex: 0,
          });
          expect(second.content.program.steps).toHaveLength(2);
          expect(JSON.stringify(second)).not.toMatch(/Answer after the activity|"expect"|"key"/);
          expect(await (await still(audioUrl, laterSentence.id)).json()).toEqual(rendition[1]);
          expect((await still(audioUrl, holdSentence.id)).status).toBe(404);
          expect((await fetchNarration(held.audioUrl, staff)).status).toBe(404);
        } else {
          const heldProof = await acceptNarrationStep(current, saved.stageRev, steps[2]!.id);
          expect((await still(firstAudio, firstSentence.id)).status).toBe(200);
          const { readEditorGrant } = await import('@/lib/server/teaching-package/editor-grant');
          const { signNativeStepAudio } =
            await import('@/lib/server/teaching-package/whiteboard-episode/step-narration');
          const heldAudio = signNativeStepAudio(
            readEditorGrant(new Headers({ cookie: staff }), target.stageId)!,
            {
              sceneId: current.id,
              stepId: steps[2]!.id,
              stageRevision: saved.stageRev,
              programDigest: heldProof.nativeEpisode.programDigest,
            },
            held.fileName,
          );
          expect(heldAudio).toBeTruthy();
          expect((await still(heldAudio!, holdSentence.id)).status).toBe(404);
        }

        await authorize(1, saved.stageRev + 1);
        expect((await still(firstAudio, firstSentence.id)).status).toBe(404);
        await authorize(1);
        await pool.query(
          `UPDATE teaching_package_reviews SET review_baseline = review_baseline - 'renditionDigests' WHERE id = $1`,
          [reviewId],
        );
        expect((await still(firstAudio, firstSentence.id)).status).toBe(404);
      } finally {
        await rm(mediaRoot, { recursive: true, force: true });
      }
    },
  );

  it('WB-RT05 previews a measured saved draft only with its current author write grant', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'rt05-author-preview-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv('ACCESS_CODE', '');
      const recorded = measuredStepRun('author-preview-run', firstSentence, laterSentence);
      const scene: Extract<AppScene, { type: 'whiteboard-episode' }> = {
        ...makeSlideScene('author-board', target.stageId, 0, 'السبورة'),
        outlineId: 'author-board',
        type: 'whiteboard-episode',
        actions: [recorded.action],
        content: {
          type: 'whiteboard-episode',
          formatVersion: 1,
          program: {
            episodeId: 'author-board',
            title: 'السبورة',
            lang: 'ar',
            steps: [firstSentence, laterSentence].map(({ id, text }, index) => ({
              id: `author-step-${index}`,
              title: text,
              say: text,
              sentences: [{ id, text }],
              ops: [{ op: 'write', id: `author-ink-${index}`, text, x: 20, y: 40 }],
            })),
          },
        },
      };
      const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
        pool: pool as never,
        ownerId: TEACHING_PACKAGE_STAGE_OWNER,
        validateScene: validateAppScene,
        validateStage: validateAppStage,
        mutationFence: teachingPackageStageGuardFence(),
      });
      const draft = makeDocument(target.stageId, 'Author saved draft', [scene]);
      await store.saveDocument({ ...draft, stage: { ...draft.stage, teachingMode: 'whiteboard' } });
      await insertVersion(pool as never, {
        id: target.versionId,
        aggregate: { tenantId: target.tenantId, learningItem: { type: 'lesson', id: 'rt05' } },
        version: 1,
        status: 'draft',
        currentStageId: target.stageId,
        teachingMode: 'whiteboard',
        teachingModel: { key: 'g5', version: 'g5.v16' },
        now: 1,
      });
      const { rev } = await readStageFreshnessManifest(target.stageId, pool as never);
      const author = grantCookie(mintAuthoringGrant(target, { purpose: 'edit' }));
      const url = `${scene.id}?whiteboardAuthorPreview=1&revision=${rev}`;
      const assertUnavailable = async (sceneUrl: string, cookie: string) => {
        const response = await readScene(target, sceneUrl, cookie);
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(await response.text()).toBe('');
      };

      await assertUnavailable(url, author); // A timing map alone can't play missing audio.
      const { writeNarrationAudio } = await import('@/lib/server/speech/narration-audio-store');
      const bytes = fixtureWav(recorded.durationMs, 1000);
      await writeNarrationAudio({
        rootDir: mediaRoot,
        stageId: target.stageId,
        actionId: recorded.action.id,
        fingerprint: recorded.fingerprint,
        format: 'wav',
        bytes,
      });

      const response = await readScene(target, url, author);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const json = await response.json();
      expect(json).toMatchObject({
        scene: { id: scene.id, stageId: scene.stageId, actions: [] },
        artifact: { html: expect.any(String), sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
        teachingModel: { key: 'g5', version: 'g5.v16' },
        run: {
          audioId: recorded.audioUrl,
          canFinish: true,
          windows: [
            { sentenceId: firstSentence.id, startMs: 0, endMs: sentenceDurationMs },
            {
              sentenceId: laterSentence.id,
              startMs: sentenceDurationMs,
              endMs: recorded.durationMs,
            },
          ],
        },
        predecessors: [],
      });
      expect((await fetchNarration(recorded.audioUrl, author)).status).toBe(206);
      expect((await fetchNarration(recorded.audioUrl, '')).status).toBe(404);
      const readOnlyUrl = url.replace('whiteboardAuthorPreview', 'whiteboardStaffPreview');
      const viewer = grantCookie(mintAuthoringGrant(target, { purpose: 'preview' }));
      const readOnly = await readScene(target, readOnlyUrl, viewer);
      expect(readOnly.status).toBe(200);
      const saved = await readOnly.json();
      expect(saved.run.audioId).toBe(recorded.audioUrl);
      expect(saved).not.toHaveProperty('versionId');
      await assertUnavailable(readOnlyUrl, author);
      await assertUnavailable(readOnlyUrl, grantCookie(mintStaffPreviewGrant(target)));
      await assertUnavailable(readOnlyUrl, '');
      await assertUnavailable(readOnlyUrl + '&whiteboardAuthorPreview=1', viewer);
      await assertUnavailable(
        readOnlyUrl.replace('revision=' + rev, 'revision=' + (rev + 1)),
        viewer,
      );
      await assertUnavailable(url, '');
      await assertUnavailable(url, grantCookie(mintAuthoringGrant(target)));
      await assertUnavailable(url, grantCookie(mintStaffPreviewGrant(target)));
      await assertUnavailable(
        url,
        grantCookie(mintAuthoringGrant({ ...target, tenantId: 'other' }, { purpose: 'edit' })),
      );
      await assertUnavailable(`${scene.id}?whiteboardAuthorPreview=1&revision=${rev + 1}`, author);
      const assertUnsupported = async (unsupported: typeof scene) => {
        await store.putScene(target.stageId, unsupported);
        const fresh = await readStageFreshnessManifest(target.stageId, pool as never);
        await assertUnavailable(
          `${scene.id}?whiteboardAuthorPreview=1&revision=${fresh.rev}`,
          author,
        );
      };
      const firstRun = measuredStepRun('author-observe', firstSentence);
      const secondRun = measuredStepRun('author-explain', laterSentence);
      const hold = {
        id: 'observe',
        type: 'pause',
        purpose: 'observation',
        resume: 'auto',
        durationMs: 1000,
      } as const;
      await store.putScene(target.stageId, {
        ...scene,
        actions: [firstRun.action, hold, secondRun.action],
      });
      const held = await readStageFreshnessManifest(target.stageId, pool as never);
      const heldUrl = `${scene.id}?whiteboardAuthorPreview=1&revision=${held.rev}`;
      for (const clip of [firstRun, secondRun])
        await writeNarrationAudio({
          rootDir: mediaRoot,
          stageId: target.stageId,
          actionId: clip.action.id,
          fingerprint: clip.fingerprint,
          format: 'wav',
          bytes: fixtureWav(clip.durationMs, 1000),
        });
      const authorRun = await readScene(target, heldUrl, author);
      expect(authorRun.status).toBe(200);
      const plan = await authorRun.json();
      expect(plan).toMatchObject({
        run: { audioId: firstRun.audioUrl, startSentenceId: firstSentence.id, canFinish: false },
        participation: {
          speechActionIds: [firstRun.action.id, secondRun.action.id],
          actions: [hold],
          timeline: { participation: [{ kind: 'pause', actionId: hold.id, runBoundary: 1 }] },
        },
      });
      expect(JSON.stringify(plan)).not.toContain(secondRun.audioUrl);
      const next = await readScene(target, `${heldUrl}&run=1`, author);
      expect(next.status).toBe(200);
      expect(await next.json()).toMatchObject({
        runIndex: 1,
        speechActionId: secondRun.action.id,
        run: { audioId: secondRun.audioUrl, startSentenceId: laterSentence.id, canFinish: false },
      });
      await assertUnavailable(`${heldUrl}&run=1`, grantCookie(mintStaffPreviewGrant(target)));
      await assertUnavailable(`${heldUrl}&run=2`, author);
      const picture = structuredClone(scene);
      picture.content.program.steps[0]!.ops.push({
        op: 'image',
        id: 'protected-book-image',
        src: 'fixture-image',
        x: 20,
        y: 80,
        w: 100,
        h: 60,
      });
      await assertUnsupported(picture);
      await store.putScene(target.stageId, scene);
      const restored = await readStageFreshnessManifest(target.stageId, pool as never);
      await pool.query("UPDATE teaching_package_versions SET status = 'approved' WHERE id = $1", [
        target.versionId,
      ]);
      await assertUnavailable(
        `${scene.id}?whiteboardAuthorPreview=1&revision=${restored.rev}`,
        author,
      );
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  it('discloses only completed scene program data on both protected GET shapes', async () => {
    const { cookie, caps, learnerRef } = await nativeFixture();
    vi.stubEnv(gate, 'true');
    const full = await readDocument(target, cookie, caps);
    expect(full.status).toBe(200);
    expect(full.headers.get('Cache-Control')).toBe('private, no-store');
    const text = await full.text();
    expect(text).not.toMatch(/DL01_PRIVATE_|visualValidation|audioId|outline|actions|timeline/);
    const { scenes } = JSON.parse(text);
    expect(scenes).toMatchObject([
      {
        id: 'previous',
        content: {
          formatVersion: 1,
          program: { steps: [{ ops: [{ op: 'write', text: 'Completed board evidence.' }] }] },
        },
      },
      { id: 'current', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
      { id: 'future', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
    ]);
    const previous = await readScene(target, 'previous', cookie, caps);
    expect(previous.status).toBe(200);
    expect(await previous.json()).toEqual(scenes[0]);
    const future = await readScene(target, '%66uture?currentSceneId=future', cookie, caps);
    expect(future.status).toBe(200);
    expect(await future.json()).toEqual(scenes[2]);
    expect(
      kafuo.checkpointReads.every(
        (read) => read.learnerRef === learnerRef && read.stageId === target.stageId,
      ),
    ).toBe(true);
    expect(kafuo.checkpointReads.filter(({ kind }) => kind === 'scene-v1')).toHaveLength(3);
  });

  it('G2-03 delivers a prior held episode in full only after the live v2 checkpoint lists it', async () => {
    const priorFirst = { id: 'sentence-previous', text: 'Completed board evidence.' };
    const priorLast = { id: 'sentence-previous-after', text: 'Previous episode released ink.' };
    const holdId = 'previous-activity';
    const { deriveNativeEpisodeProgressMetadata } =
      await import('@/lib/server/teaching-package/whiteboard-episode/progress-metadata');
    let previous!: AppScene;
    const { cookie, caps, stageRevision, current } = await nativeFixture(
      undefined,
      true,
      (scene) => {
        scene.actions = [measuredStepRun('g2-current', firstSentence, laterSentence).action];
      },
      false,
      undefined,
      (scene) => {
        previous = scene;
        const step = scene.content.program.steps[0]!;
        step.sentences = [priorFirst, priorLast];
        step.say = `${priorFirst.text} ${priorLast.text}`;
        step.ops.push({ op: 'write', id: 'released-ink', text: priorLast.text, x: 20, y: 100 });
        scene.actions = [
          measuredStepRun('g2-prior-first', priorFirst).action,
          {
            id: holdId,
            type: 'activity',
            pattern: 'independent_application',
            prompt: 'احسب ٣ + ٤',
            inputType: 'numeric',
            evaluation: 'deterministic',
            key: { kind: 'numeric', value: '7' },
            authority: { source: 'calculation' },
          },
          measuredStepRun('g2-prior-last', priorLast).action,
        ];
      },
    );
    vi.stubEnv(gate, 'true');
    const read = () =>
      readDocument(target, cookie, `${caps},${WHITEBOARD_SENTENCE_HOLD_CAPABILITY}`);
    const position = (
      scene: AppScene,
      stepId: string,
      sentenceId: string,
      activeHoldActionId: string | null,
      previousSceneIds: string[],
    ) => {
      const metadata = deriveNativeEpisodeProgressMetadata(scene, {
        stageId: target.stageId,
        stageRevision,
        submittedStageRevision: stageRevision,
        sentenceContinuation: true,
      })!;
      if (scene.id === previous.id) {
        expect(metadata.sentenceHolds).toEqual([
          expect.objectContaining({ kind: 'activity', actionId: holdId }),
        ]);
        expect(metadata.firstUnverifiedSentenceId).toBeNull();
      }
      kafuo.checkpoint = { ...kafuo.checkpoint!, currentSceneId: scene.id, previousSceneIds };
      kafuo.nativeStepCheckpoint = {
        ...kafuo.checkpoint,
        kind: 'native-step-v2',
        nativeEpisode: {
          episodeId: metadata.episodeId,
          stageRevision,
          programDigest: metadata.programDigest,
          lastVisibleStepId: stepId,
          lastVisibleSentenceId: sentenceId,
          activeHoldActionId,
          cursorVersion: 3,
        },
      };
    };

    position(previous, 'step-previous', priorFirst.id, holdId, []);
    const held = await read();
    expect(held.status).toBe(200);
    const heldBytes = await held.text();
    expect(heldBytes).toContain(priorFirst.text);
    expect(heldBytes).not.toContain(priorLast.text);

    position(current, 'step-current', firstSentence.id, null, []);
    const missing = await read();
    expect(missing.status).toBe(200);
    expect(await missing.text()).not.toContain(priorLast.text);

    position(current, 'step-current', firstSentence.id, null, [previous.id]);
    const passed = await read();
    expect(passed.status).toBe(200);
    const completed = (await passed.json()).scenes.find(
      ({ id }: { id: string }) => id === previous.id,
    );
    expect(completed.content.program.steps[0].sentences).toEqual([priorFirst, priorLast]);
    expect(completed.content.program.steps[0].ops).toContainEqual(
      expect.objectContaining({ id: 'released-ink', text: priorLast.text }),
    );
  });

  it.each([
    { scenario: 'without a preceding quiz', quizPlacement: undefined },
    { scenario: 'after a linked quiz', quizPlacement: 'between-episodes' as const },
  ])('projects only the last signed current step $scenario', async ({ quizPlacement }) => {
    const { cookie, caps, stageRevision, current, learnerRef } = await nativeFixture(
      quizPlacement,
      true,
    );
    vi.stubEnv(gate, 'true');
    if (quizPlacement) {
      kafuo.checkpoint = {
        ...kafuo.checkpoint!,
        currentSceneId: current.id,
        previousSceneIds: ['previous'],
      };
    }
    const unopened = await readScene(target, 'current?stepId=step-current-next', cookie, caps);
    expect(await unopened.json()).toMatchObject({ content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
    const { deriveNativeEpisodeProgressMetadata } =
      await import('@/lib/server/teaching-package/whiteboard-episode/progress-metadata');
    const metadata = deriveNativeEpisodeProgressMetadata(current, {
      stageId: target.stageId,
      stageRevision,
      submittedStageRevision: stageRevision,
    })!;
    expect(metadata.stepIds).toEqual(['step-current', 'step-current-next']);
    expect(metadata.firstUnverifiedStepId).toBeNull();
    const proof = {
      ...kafuo.checkpoint!,
      kind: 'native-step-v1',
      nativeEpisode: {
        episodeId: metadata.episodeId,
        stageRevision,
        programDigest: metadata.programDigest,
        lastVisibleStepId: 'step-current',
      },
    } as const;
    kafuo.nativeStepCheckpoint = proof;
    const scene = await readScene(target, 'current?stepId=step-current-next', cookie, caps);
    expect(scene.status).toBe(200);
    const text = await scene.text();
    expect(text).toContain('DL01_PRIVATE_CURRENT');
    expect(text).not.toMatch(/DL01_UNAUTHORIZED_NEXT|DL01_PRIVATE_(AUDIO|ASSET|VOICE)/);
    expect(JSON.parse(text).content.program.steps.map(({ id }: { id: string }) => id)).toEqual([
      'step-current',
    ]);
    expect(kafuo.checkpointReads).toContainEqual({
      kind: 'native-step-v1',
      stageId: target.stageId,
      learnerRef,
    });
    const full = await readDocument(target, cookie, caps);
    expect(await full.text()).not.toContain('DL01_UNAUTHORIZED_NEXT');
    for (const invalid of [
      { ...proof, nativeEpisode: { ...proof.nativeEpisode, lastVisibleStepId: null } },
      { ...proof, nativeEpisode: { ...proof.nativeEpisode, stageRevision: stageRevision + 1 } },
      { ...proof, nativeEpisode: { ...proof.nativeEpisode, programDigest: 'f'.repeat(64) } },
      { ...proof, currentSceneId: 'future' },
      { ...proof, previousSceneIds: [] },
      null,
    ]) {
      kafuo.nativeStepCheckpoint = invalid;
      const withheld = await readScene(target, 'current', cookie, caps);
      expect(await withheld.json()).toMatchObject({ content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
    }
  });

  it('WB-DL01 delivers only approved exact rasters in the signed prefix and protects the raw paths', async () => {
    const classroomsDir = await realpath(await mkdtemp(join(tmpdir(), 'dl01-native-rasters-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', classroomsDir);
      vi.stubEnv('ACCESS_CODE', '');
      vi.stubEnv(gate, 'true');
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+NMd4AAAAASUVORK5CYII=',
        'base64',
      );
      const originalBytes = new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
      const makeFigure = (number: number, sourceUnit = 'u-source') => {
        const bytes = new Uint8Array(originalBytes.length + (number === 1 ? 0 : 1));
        bytes.set(originalBytes);
        if (number !== 1) bytes[originalBytes.length] = number;
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const file = `src_${number}_${sha256.slice(0, 8)}.png`;
        return {
          bytes,
          file,
          source: {
            id: `src-${number}`,
            servingPath: `/api/classroom-media/${target.stageId}/media/${file}`,
            sha256,
            mimeType: 'image/png',
            pageNumber: 1,
            contentResourceId: 'source-book',
            contentRevisionId: 'book-revision-1',
            sourceContentUnitIds: [sourceUnit],
          },
        };
      };
      const allowed = makeFigure(1);
      const unresolved = makeFigure(2);
      const mismatch = makeFigure(3);
      const unrelated = makeFigure(4, 'u-unrelated');
      const later = makeFigure(5);
      const rejected = makeFigure(6);
      const guide = makeFigure(7);
      const answerFigure = {
        ...guide,
        source: { ...guide.source, sourceRole: 'answer_figure' as const },
      };
      const figures = [allowed, unresolved, mismatch, unrelated, rejected, answerFigure, later];
      const storedMedia = join(classroomsDir, target.stageId, 'media');
      await mkdir(storedMedia, { recursive: true });
      for (const { file, bytes } of figures) {
        await writeFile(join(storedMedia, file), file === mismatch.file ? originalBytes : bytes);
      }
      const legacyMedia = join(classroomsDir, PINNED.stageId, 'media');
      await mkdir(legacyMedia, { recursive: true });
      await writeFile(join(legacyMedia, allowed.file), originalBytes);
      const { getVerdictStore } = await import('@/lib/server/visual-compliance');
      const { resolveMoeBrandProfile } =
        await import('@/lib/server/visual-compliance/brand-profile');
      const store = await getVerdictStore();
      for (const { source } of figures) {
        await store.put({
          profileId: resolveMoeBrandProfile().id,
          checksum: source.sha256,
          verdict:
            source === rejected.source
              ? 'rejected'
              : source === unresolved.source
                ? 'unresolved'
                : 'approved',
          reasons: [],
          method: 'operator',
          screenedAt: 1,
        });
      }
      const outline: AppDocumentOutline = {
        requirement: 'Signed textbook figure checkout',
        generationComplete: true,
        createdAt: 1,
        updatedAt: 1,
        outlines: [
          {
            id: 'current',
            type: 'whiteboard-episode',
            order: 2,
            title: 'Planned book figures',
            description: 'Only the cited book unit may supply images',
            keyPoints: [],
            sourceFigureIds: figures.map(({ source }) => source.id),
            sourceContentUnitIds: ['u-source'],
          },
        ],
        sourceVisuals: figures.map(({ source }) => source),
      };
      const { cookie, caps, stageRevision, current } = await nativeFixture(
        undefined,
        true,
        (scene) => {
          scene.sourceContentUnitIds = ['u-source'];
          const [first, second] = scene.content.program.steps;
          const rasterOp = ({ source }: typeof allowed) => ({
            op: 'image' as const,
            id: `image-${source.id}`,
            x: 20,
            y: 70,
            w: 100,
            h: 40,
            src: source.servingPath,
          });
          first.ops.push(...figures.slice(0, -1).map(rasterOp));
          second.ops.push(rasterOp(later));
        },
        false,
        outline,
      );
      await acceptNarrationStep(current, stageRevision, 'step-current');
      const expectedRaster = {
        ref: allowed.source.id,
        mime: 'image/png',
        sha256: allowed.source.sha256,
        base64: png.toString('base64'),
      };
      const expectedImage = expect.objectContaining({
        op: 'image',
        id: 'image-src-1',
        src: 'src-1',
      });
      const signedScene = await readScene(target, current.id, cookie, caps);
      expect(signedScene.status).toBe(200);
      expect(signedScene.headers.get('cache-control')).toBe('private, no-store');
      const text = await signedScene.text();
      const content = JSON.parse(text).content;
      expect(content.rasters).toEqual([expectedRaster]);
      expect(content.program.steps).toHaveLength(1);
      expect(content.program.steps[0].ops).not.toContainEqual(
        expect.objectContaining({ id: 'image-src-6' }),
      );
      expect(content.program.steps[0].ops).not.toContainEqual(
        expect.objectContaining({ id: 'image-src-7' }),
      );
      expect(
        content.program.steps[0].ops.filter(({ op }: { op: string }) => op === 'image'),
      ).toEqual([expectedImage]);
      for (const figure of figures) expect(text).not.toContain(figure.source.servingPath);
      for (const figure of figures.slice(1)) expect(text).not.toContain(figure.source.sha256);
      const full = await readDocument(target, cookie, caps);
      expect(full.headers.get('cache-control')).toBe('private, no-store');
      expect(
        (await full.json()).scenes.find(({ id }: { id: string }) => id === current.id).content,
      ).toEqual(content);

      const withoutRuntime = await readScene(target, current.id, cookie, SCENE_TODAY);
      expect((await withoutRuntime.json()).content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);
      expect((await fetchNarration(allowed.source.servingPath, '', null)).status).toBe(404);
      expect((await fetchNarration(later.source.servingPath, cookie, null)).status).toBe(404);
      const author = grantCookie(mintAuthoringGrant(target));
      const authorizedRaw = await fetchNarration(allowed.source.servingPath, author, null);
      expect(authorizedRaw.status).toBe(200);
      expect(authorizedRaw.headers.get('cache-control')).toBe('private, no-store');
      expect(Buffer.from(await authorizedRaw.arrayBuffer())).toEqual(png);
      const legacy = await fetchNarration(
        `/api/classroom-media/${PINNED.stageId}/media/${allowed.file}`,
        '',
        null,
      );
      expect(legacy.status).toBe(200);
      expect(legacy.headers.get('cache-control')).toContain('public');

      await acceptNarrationStep(current, stageRevision, 'step-current-next');
      const advanced = await readScene(target, current.id, cookie, caps);
      expect(
        (await advanced.json()).content.rasters.map(({ ref }: { ref: string }) => ref),
      ).toEqual(['src-1', 'src-5']);
      kafuo.answer = { allowed: false, reason: 'staff_preview_only' };
      const revoked = await readScene(target, current.id, cookie, caps);
      expect(revoked.status).toBe(404);
      expect(await revoked.text()).not.toContain(expectedRaster.base64);
      expect((await fetchNarration(allowed.source.servingPath, cookie, null)).status).toBe(404);
    } finally {
      await rm(classroomsDir, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'ten earlier plus five current', prior: 10, priorBytes: 100, dropped: [] },
    {
      name: 'two earlier boards borrowing all eight slots when the current board has no images',
      prior: 14,
      additional: 10,
      currentCount: 0,
      priorBytes: 100,
      dropped: [],
    },
    {
      name: 'two earlier boards borrowing six slots with two current images',
      prior: 12,
      additional: 10,
      currentCount: 2,
      priorBytes: 100,
      dropped: [],
    },
    {
      name: 'two earlier boards competing for five spare slots with three current images',
      prior: 12,
      additional: 10,
      currentCount: 3,
      priorBytes: 100,
      dropped: [1],
    },
    {
      name: 'twenty earlier, with eight current',
      prior: 20,
      currentCount: 8,
      priorBytes: 100,
      dropped: [1, 2, 3, 4],
    },
    { name: 'earlier byte limit', prior: 6, priorBytes: 1_000_000, dropped: [1, 2] },
    {
      name: 'erased newest image is dropped first',
      prior: 17,
      priorBytes: 100,
      eraseLast: true,
      dropped: [17],
    },
    {
      name: 'image erased on the next earlier board is dropped first',
      prior: 17,
      priorBytes: 100,
      eraseOnNextBoard: true,
      dropped: [17],
    },
  ])(
    'C-01 bounds $name while retaining current board images',
    async ({
      prior,
      additional = 0,
      currentCount = 5,
      priorBytes,
      eraseLast,
      eraseOnNextBoard,
      dropped,
    }) => {
      const classroomsDir = await realpath(await mkdtemp(join(tmpdir(), 'c01-native-rasters-')));
      try {
        vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', classroomsDir);
        vi.stubEnv('ACCESS_CODE', '');
        vi.stubEnv(gate, 'true');
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+NMd4AAAAASUVORK5CYII=',
          'base64',
        );
        const makeFigure = (number: number, size: number) => {
          const bytes = Buffer.alloc(size);
          png.copy(bytes);
          bytes.writeUInt16LE(number, bytes.length - 2);
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          const file = `src_${number}_${sha256.slice(0, 8)}.png`;
          return {
            bytes,
            file,
            number,
            source: {
              id: `src-${number}`,
              servingPath: `/api/classroom-media/${target.stageId}/media/${file}`,
              sha256,
              mimeType: 'image/png',
              pageNumber: 1,
              contentResourceId: 'source-book',
              contentRevisionId: 'book-revision-1',
              sourceContentUnitIds: ['u-source'],
            },
          };
        };
        const earlier = Array.from({ length: prior }, (_, index) =>
          makeFigure(index + 1, priorBytes),
        );
        const middle = Array.from({ length: additional }, (_, index) =>
          makeFigure(prior + index + 1, priorBytes),
        );
        const now = Array.from({ length: currentCount }, (_, index) =>
          makeFigure(index + 101, 250_000),
        );
        const media = join(classroomsDir, target.stageId, 'media');
        await mkdir(media, { recursive: true });
        const { getVerdictStore } = await import('@/lib/server/visual-compliance');
        const { resolveMoeBrandProfile } =
          await import('@/lib/server/visual-compliance/brand-profile');
        const store = await getVerdictStore();
        for (const { file, bytes, source } of [...earlier, ...middle, ...now]) {
          await writeFile(join(media, file), bytes);
          await store.put({
            profileId: resolveMoeBrandProfile().id,
            checksum: source.sha256,
            verdict: 'approved',
            reasons: [],
            method: 'operator',
            screenedAt: 1,
          });
        }
        const outline: AppDocumentOutline = {
          requirement: 'Render the signed synthetic board and its source figures',
          generationComplete: true,
          createdAt: 1,
          updatedAt: 1,
          outlines: [
            { id: 'previous', figures: earlier },
            ...(additional ? [{ id: 'additional', figures: middle }] : []),
            { id: 'current', figures: now },
          ].map(({ id, figures }, index) => ({
            id,
            type: 'whiteboard-episode',
            order: index + 1,
            title: id,
            description: 'Approved synthetic images',
            keyPoints: [],
            sourceFigureIds: figures.map(({ source }) => source.id),
            sourceContentUnitIds: ['u-source'],
          })),
          sourceVisuals: [...earlier, ...middle, ...now].map(({ source }) => source),
        };
        const attach = (
          scene: Extract<AppScene, { type: 'whiteboard-episode' }>,
          figures: typeof earlier,
        ) => {
          scene.sourceContentUnitIds = ['u-source'];
          const ops = scene.content.program.steps[0]!.ops;
          ops.splice(
            1,
            1,
            ...figures.map(({ source }) => ({
              op: 'image' as const,
              id: `image-${source.id}`,
              x: 20,
              y: 70,
              w: 100,
              h: 40,
              src: source.servingPath,
            })),
          );
        };
        const earlierFirst = `image-src-${eraseLast || eraseOnNextBoard ? prior : 1}`;
        const firstRun = measuredStepRun('c01-current', firstSentence, laterSentence);
        const { writeNarrationAudio } = await import('@/lib/server/speech/narration-audio-store');
        await writeNarrationAudio({
          rootDir: classroomsDir,
          stageId: target.stageId,
          actionId: firstRun.action.id,
          fingerprint: firstRun.fingerprint,
          format: 'wav',
          bytes: fixtureWav(firstRun.durationMs, 1000),
        });
        const { cookie, caps, stageRevision, current } = await nativeFixture(
          undefined,
          true,
          (scene) => {
            attach(scene, now);
            scene.actions = [firstRun.action];
            scene.content.program.steps[0]!.ops.push(
              { op: 'refer', ids: [earlierFirst, 'ink-previous'] },
              {
                op: 'spotlight',
                target: earlierFirst,
                cue: { sentenceId: firstSentence.id, text: firstSentence.text },
              },
              {
                op: 'laser',
                target: earlierFirst,
                cue: { sentenceId: firstSentence.id, text: firstSentence.text },
              },
              { op: 'transform', target: earlierFirst, kind: 'geometric', dx: 10 },
              { op: 'connector', id: 'current-link', from: earlierFirst, to: 'ink-current' },
            );
          },
          false,
          outline,
          (scene) => {
            attach(scene, earlier);
            if (eraseLast) {
              scene.content.program.steps[0]!.ops.push({ op: 'erase', ids: [earlierFirst] });
            }
          },
          additional
            ? (scene) => attach(scene, middle)
            : eraseOnNextBoard
              ? (scene) => {
                  scene.content.program.steps[0]!.ops.splice(1, 1, {
                    op: 'erase',
                    ids: [earlierFirst],
                  });
                }
              : undefined,
        );
        await acceptNarrationStep(current, stageRevision, 'step-current');
        const response = await readScene(target, current.id, cookie, caps);
        expect(response.status).toBe(200);
        const { content } = await response.json();
        expect(content.narration).toBeDefined();
        expect(content.predecessors).toHaveLength(additional || eraseOnNextBoard ? 2 : 1);
        const { readStageScenesOn } =
          await import('@/lib/server/teaching-package/package-review-freshness');
        const { whiteboardEvidenceInput, whiteboardEvidenceRuntimeHash } =
          await import('@/lib/server/teaching-package/whiteboard-episode/rendered-evidence');
        const { readRenditionRasterDelivery } =
          await import('@/lib/server/teaching-package/whiteboard-episode/rendition-rasters');
        const saved = await readStageScenesOn(pool as never, target.stageId);
        const runtime = await whiteboardEvidenceRuntimeHash(saved);
        const input = whiteboardEvidenceInput(target.stageId, current.id, saved, runtime)!;
        const prefix = input.prefix.map(({ id }, i) => ({ id, episode: input.delivery[i]! }));
        const resolve = (mode: 'preview' | 'exact') =>
          readRenditionRasterDelivery(pool as never, target.stageId, runtime, saved, prefix, mode);
        const preview = await resolve('preview');
        expect(preview).not.toBeNull();
        const refs = ({ rasters }: { rasters?: { ref: string }[] }) =>
          (rasters ?? []).map(({ ref }) => ref).sort();
        expect(preview!.episodes.map(refs)).toEqual([...content.predecessors, content].map(refs));
        expect(preview!.currentOpIndices.size).toBe(dropped.length ? 1 : 0);
        expect(preview!.episodes.at(-1)!.program.steps[0]!.ops).toEqual(
          content.program.steps[0].ops,
        );
        // Every dropped image here has a dependency in the current board.
        // Preview remains playable but the proof cannot certify the loss.
        expect(!!(await resolve('exact'))).toBe(!dropped.length);
        if (dropped.length) {
          const step = prefix.at(-1)!.episode.program.steps[0]!;
          step.ops = step.ops.filter(({ op }) => op === 'write' || op === 'image');
          expect(!!(await resolve('exact'))).toBe(!!(eraseLast || eraseOnNextBoard));
        }
        if (additional) {
          expect(content.predecessors[1].rasters.map(({ ref }: { ref: string }) => ref)).toEqual(
            expect.arrayContaining(middle.map(({ source }) => source.id)),
          );
        }
        const previous = content.predecessors[0];
        expect(previous.rasters).toHaveLength(prior - dropped.length);
        expect(previous.rasters.map(({ ref }: { ref: string }) => ref)).toEqual(
          expect.arrayContaining(
            earlier
              .filter(({ number }) => !dropped.includes(number))
              .map(({ source }) => source.id),
          ),
        );
        expect((content.rasters ?? []).map(({ ref }: { ref: string }) => ref)).toEqual(
          now.map(({ source }) => source.id),
        );
        const { parseWhiteboardHostMessage, whiteboardHostMessage } =
          await import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol');
        const load = parseWhiteboardHostMessage(
          whiteboardHostMessage('load', {
            episodes: [
              ...content.predecessors,
              { episodeId: current.id, program: content.program, rasters: content.rasters ?? [] },
            ],
          }),
        );
        expect(load?.kind).toBe('load');
        const serialized = JSON.stringify({ program: content.program, previous });
        for (const number of dropped) {
          expect(serialized).not.toContain(`image-src-${number}"`);
          expect(serialized).not.toContain(earlier[number - 1]!.source.sha256);
        }
        if (dropped.length) {
          expect(content.program.steps[0].ops).not.toContainEqual(
            expect.objectContaining({ id: 'current-link' }),
          );
          expect(content.program.steps[0].ops).toContainEqual(
            expect.objectContaining({ op: 'refer', ids: ['ink-previous'] }),
          );
        } else {
          expect(content.program.steps[0].ops).toContainEqual(
            expect.objectContaining({ id: 'current-link' }),
          );
        }
      } finally {
        await rm(classroomsDir, { recursive: true, force: true });
      }
    },
  );

  it('names a restricted board only after its last stop, and never a later one', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'held-title-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv(gate, 'true');
      const before = measuredStepRun('title-before', firstSentence);
      const after = measuredStepRun('title-after', laterSentence);
      const stop = (id: string) =>
        ({ id, type: 'pause', purpose: 'thinking', resume: 'learner' }) as const;
      const { cookie, caps, current, stageRevision } = await nativeFixture(
        undefined,
        true,
        (scene) => {
          scene.title = 'DL01_HIDDEN_SCENE_TITLE';
          scene.content.program.title = 'DL01_HIDDEN_PROGRAM_TITLE';
          scene.actions = [before.action, stop('stop-1'), after.action, stop('stop-2')];
        },
      );
      const directory = join(mediaRoot, target.stageId, 'audio');
      await mkdir(directory, { recursive: true });
      for (const run of [before, after])
        await writeFile(join(directory, run.fileName), fixtureWav(run.durationMs, 71));
      const declared = `${caps},${WHITEBOARD_SENTENCE_HOLD_CAPABILITY}`;
      const read = async (stepId: string, sentenceId: string, holdId: string | null) => {
        const base = await acceptNarrationStep(current, stageRevision, stepId);
        kafuo.nativeStepCheckpoint = {
          ...base,
          kind: 'native-step-v2',
          nativeEpisode: {
            ...base.nativeEpisode,
            lastVisibleSentenceId: sentenceId,
            activeHoldActionId: holdId,
            ...(holdId && { activePauseResume: 'learner' as const }),
            cursorVersion: 2,
          },
        };
        const document = await readDocument(target, cookie, declared);
        const scene = await readScene(target, current.id, cookie, declared);
        expect([document.status, scene.status]).toEqual([200, 200]);
        const { scenes } = await document.json();
        const [previous, board, future] = scenes;
        expect(previous).toMatchObject({
          title: 'Board 1',
          content: { program: { title: 'Program 1' } },
        });
        expect(future).toMatchObject({ title: '', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
        const single = await scene.json();
        expect(single.title).toBe(board.title);
        expect(board.content.program.steps.at(-1).id).toBe(stepId);
        return JSON.stringify([board, single]);
      };
      const first = ['step-current', firstSentence.id] as const;
      const last = ['step-current-next', laterSentence.id] as const;
      expect(await read(...first, 'stop-1')).not.toContain('DL01_HIDDEN');
      expect(await read(...first, null)).not.toContain('DL01_HIDDEN');
      expect(await read(...last, 'stop-2')).not.toContain('DL01_HIDDEN');
      const finished = await read(...last, null);
      expect(finished).toContain('DL01_HIDDEN_SCENE_TITLE');
      expect(finished).toContain('DL01_HIDDEN_PROGRAM_TITLE');
      // The board is refused as a whole for a player that cannot show it.
      expect(await (await readScene(target, current.id, cookie)).json()).toMatchObject({
        title: '',
        content: WHITEBOARD_EPISODE_LEARNER_REFUSAL,
      });
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  it('delivers a timed optional thinking pause without the next ink or speech', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'thinking-hold-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv(gate, 'true');
      const before = measuredStepRun('thinking-before', firstSentence);
      const after = measuredStepRun('thinking-after', laterSentence);
      const hold = {
        id: 'think',
        type: 'pause',
        purpose: 'thinking',
        resume: 'auto',
        durationMs: 5000,
        allowContinue: true,
      } as const;
      const { cookie, caps, current, stageRevision } = await nativeFixture(
        undefined,
        true,
        (scene) => {
          scene.actions = [before.action, hold, after.action];
        },
      );
      const directory = join(mediaRoot, target.stageId, 'audio');
      await mkdir(directory, { recursive: true });
      for (const run of [before, after])
        await writeFile(join(directory, run.fileName), fixtureWav(run.durationMs, 71));
      const base = await acceptNarrationStep(current, stageRevision, 'step-current');
      kafuo.nativeStepCheckpoint = {
        ...base,
        kind: 'native-step-v2',
        nativeEpisode: {
          ...base.nativeEpisode,
          lastVisibleSentenceId: firstSentence.id,
          activeHoldActionId: hold.id,
          activePauseResume: 'learner',
          cursorVersion: 2,
        },
      };
      const response = await readScene(
        target,
        current.id,
        cookie,
        caps + ',' + WHITEBOARD_SENTENCE_HOLD_CAPABILITY,
      );
      expect(response.status).toBe(200);
      const limited = await response.json();
      expect(limited.content.narration.activeHold).toMatchObject({ kind: 'pause', action: hold });
      expect(limited.content.program.steps).toHaveLength(1);
      expect(JSON.stringify(limited)).not.toContain(laterSentence.text);
      expect((await fetchNarration(after.audioUrl, cookie)).status).toBe(404);
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  it.each([true, undefined])(
    'opens the work after a spoken attempt only past a stop saved as optional: %s',
    async (allowContinue) => {
      const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'optional-attempt-')));
      try {
        vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
        vi.stubEnv(gate, 'true');
        const ask = { id: firstSentence.id, text: 'خذ خمس ثوانٍ وفكّر، ثم جرّبها بنفسك.' };
        const before = measuredStepRun('attempt-before', ask);
        const after = measuredStepRun('attempt-after', laterSentence);
        const { cookie, caps, current, stageRevision } = await nativeFixture(
          undefined,
          true,
          (scene) => {
            Object.assign(scene.content.program.steps[0]!, { say: ask.text, sentences: [ask] });
            scene.actions = [
              before.action,
              {
                id: 'think',
                type: 'pause',
                purpose: 'thinking',
                resume: 'auto',
                durationMs: 5000,
                ...(allowContinue && { allowContinue }),
              },
              after.action,
            ];
          },
        );
        const directory = join(mediaRoot, target.stageId, 'audio');
        await mkdir(directory, { recursive: true });
        for (const run of [before, after])
          await writeFile(join(directory, run.fileName), fixtureWav(run.durationMs, 71));
        const at = async (stepId: string, sentenceId: string, holdId: string | null) => {
          const base = await acceptNarrationStep(current, stageRevision, stepId);
          kafuo.nativeStepCheckpoint = {
            ...base,
            kind: 'native-step-v2',
            nativeEpisode: {
              ...base.nativeEpisode,
              lastVisibleSentenceId: sentenceId,
              activeHoldActionId: holdId,
              ...(holdId && { activePauseResume: 'learner' as const }),
              cursorVersion: 2,
            },
          };
          const declared = `${caps},${WHITEBOARD_SENTENCE_HOLD_CAPABILITY}`;
          return (await readScene(target, current.id, cookie, declared)).json();
        };
        const held = await at('step-current', ask.id, 'think');
        expect(JSON.stringify(held)).not.toContain('DL01_UNAUTHORIZED_NEXT');
        const next = await at('step-current-next', laterSentence.id, null);
        if (!allowContinue) {
          expect(held.content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);
          expect(next.content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);
          return;
        }
        expect(held.content.narration.activeHold).toMatchObject({ action: { id: 'think' } });
        expect(next.content.program.steps.map(({ id }: { id: string }) => id)).toEqual([
          'step-current',
          'step-current-next',
        ]);
        expect((await fetchNarration(next.content.narration.audioUrl, cookie)).status).toBe(206);
      } finally {
        await rm(mediaRoot, { recursive: true, force: true });
      }
    },
  );

  it('WB-DL02 issues and redeems only the single authorized current-step narration run', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'dl02-native-step-media-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv('ACCESS_CODE', '');
      vi.stubEnv(gate, 'true');
      const lead = measuredStepRun('allowed-run', firstSentence);
      const later = measuredStepRun('held-run', laterSentence);
      const { cookie, caps, stageRevision, current } = await nativeFixture(
        undefined,
        true,
        (scene) => {
          scene.actions = [
            lead.action,
            {
              id: 'observe',
              type: 'pause',
              purpose: 'observation',
              resume: 'auto',
              durationMs: 1000,
            },
            later.action,
          ];
        },
      );
      const { writeNarrationAudio } = await import('@/lib/server/speech/narration-audio-store');
      const leadBytes = fixtureWav(lead.durationMs, 1000);
      for (const [run, bytes] of [
        [lead, leadBytes],
        [later, fixtureWav(later.durationMs, 5000)],
      ] as const) {
        const saved = await writeNarrationAudio({
          rootDir: mediaRoot,
          stageId: target.stageId,
          actionId: run.action.id,
          fingerprint: run.fingerprint,
          format: 'wav',
          bytes,
        });
        expect(saved.relativeUrl).toBe(run.audioUrl);
      }
      const proof = await acceptNarrationStep(current, stageRevision, 'step-current');
      const response = await readScene(target, 'current?stepId=step-current-next', cookie, caps);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(
        /DL01_UNAUTHORIZED_NEXT|PRIVATE_RUN_|audioProvenance|episodeSegmentMap|held-run/,
      );
      const projected = JSON.parse(text);
      const { audioUrl } = projected.content.narration;
      const issued = new URL(audioUrl, 'http://localhost');
      expect(issued.origin).toBe('http://localhost');
      expect(issued.pathname).toBe(lead.audioUrl);
      expect([...issued.searchParams.keys()]).toEqual(['wbAudio']);
      expect(issued.searchParams.get('wbAudio')).toBeTruthy();
      expect(projected.content.narration).toEqual({
        stepId: 'step-current',
        audioUrl,
        durationMs: sentenceDurationMs,
        timeline: stepTimeline('step-current', firstSentence.id, 0, sentenceDurationMs / 2),
        sentences: [
          {
            sentenceId: firstSentence.id,
            startMs: 0,
            endMs: sentenceDurationMs,
            source: 'segment',
          },
        ],
      });
      const full = await readDocument(target, cookie, caps);
      expect(full.status).toBe(200);
      const { scenes } = await full.json();
      expect(scenes[0].content).not.toHaveProperty('narration');
      expect(scenes[1]).toEqual(projected);
      expect(scenes[2].content).toEqual(WHITEBOARD_EPISODE_LEARNER_REFUSAL);

      const { readEditorGrant } = await import('@/lib/server/teaching-package/editor-grant');
      const { readObservedWhiteboardSentence } =
        await import('@/lib/server/tutor/whiteboard-observed-sentence');
      const grant = readEditorGrant(new Headers({ cookie }), target.stageId)!;
      const observed = { audioUrl, sentenceId: firstSentence.id };
      const scope = {
        tenantId: grant.tenantId,
        studentRef: grant.student!.studentRef,
        versionId: grant.versionId,
        learningItemId: 'signed-fixture',
        learningItemType: 'lesson' as const,
      };
      expect(
        await readObservedWhiteboardSentence(observed, current, stageRevision, grant, scope),
      ).toEqual({ text: firstSentence.text });
      const { readVersion } = await import('@/lib/persistence/teaching-package');
      const version = await readVersion(pool as never, grant.versionId, {
        tenantId: grant.tenantId,
      });
      const { readLegacyHelpSlide } = await import('@/lib/server/tutor/legacy-help-service');
      const help = {
        tenantId: grant.tenantId,
        studentRef: grant.student!.studentRef,
        academic: grant.student!.academic,
        subject: grant.student!.subject,
        lesson: {
          learningItemType: version!.learningItem.type,
          learningItemId: version!.learningItem.id,
          title: 'Arabic Whiteboard',
        },
        helpScope: {
          kind: 'help_card' as const,
          label: null,
          cardKey: current.id,
          stepNumber: null,
          intent: null,
          slide: { versionId: grant.versionId, sceneId: current.id },
          intentHint: null,
          question: null,
          whiteboardObservation: { ...observed, learnerRef: grant.learnerRef! },
        },
      };
      expect(await readLegacyHelpSlide(help, pool as never)).toEqual({
        sceneTitle: '',
        sceneText: firstSentence.text,
        observedWhiteboard: true,
      });
      expect(
        await readObservedWhiteboardSentence(
          { ...observed, sentenceId: laterSentence.id },
          current,
          stageRevision,
          grant,
          scope,
        ),
      ).toBeNull();

      await acceptNarrationStep(current, stageRevision, 'step-current-next');
      const clipped = await (await readScene(target, 'current', cookie, caps)).json();
      expect(clipped.content.program.steps.map(({ id }: { id: string }) => id)).toEqual([
        'step-current',
      ]);
      expect(clipped.content).not.toHaveProperty('narration');
      expect(
        await readObservedWhiteboardSentence(observed, current, stageRevision, grant, scope),
      ).toBeNull();
      expect(await readLegacyHelpSlide(help, pool as never)).toMatchObject({ unreadable: true });
      kafuo.nativeStepCheckpoint = proof;

      const playback = await fetchNarration(audioUrl, cookie);
      expect(playback.status).toBe(206);
      expect(playback.headers.get('cache-control')).toBe('private, no-store');
      expect(playback.headers.get('content-range')).toBe(`bytes 44-49/${leadBytes.length}`);
      expect(Buffer.from(await playback.arrayBuffer())).toEqual(leadBytes.subarray(44, 50));

      const assertNoMedia = async (url: string, credentials: string) => {
        const refused = await fetchNarration(url, credentials);
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(refused.status).toBeLessThan(500);
        expect(refused.headers.get('cache-control')).toBe('no-store');
        expect(refused.headers.get('content-range')).toBeNull();
        expect(refused.headers.get('content-type') ?? '').not.toMatch(/^audio\//);
      };
      await assertNoMedia(later.audioUrl, cookie);
      await assertNoMedia(`${later.audioUrl}${issued.search}`, cookie);
      await assertNoMedia(audioUrl, staffPreview(target));

      kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
      await assertNoMedia(audioUrl, cookie);
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  it('WB-DL02 serves the exact measured step bytes from an existing mixed run', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'dl02-measured-steps-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv('ACCESS_CODE', '');
      vi.stubEnv(gate, 'true');
      const mixed = measuredStepRun('mixed-run', firstSentence, laterSentence);
      const { cookie, caps, stageRevision, current } = await nativeFixture(
        undefined,
        true,
        (scene) => {
          scene.actions = [mixed.action];
          // Drop the first source op, then address the remaining op by its delivered index.
          if (scene.content.type === 'whiteboard-episode')
            scene.content.program.steps[0]?.ops.reverse();
        },
      );
      const firstBytes = fixtureWav(sentenceDurationMs, 1000);
      const laterBytes = fixtureWav(sentenceDurationMs, 5000);
      const combined = fixtureWav(mixed.durationMs, 1000);
      laterBytes.copy(combined, firstBytes.length, 44);
      const { writeNarrationAudio } = await import('@/lib/server/speech/narration-audio-store');
      const saved = await writeNarrationAudio({
        rootDir: mediaRoot,
        stageId: target.stageId,
        actionId: mixed.action.id,
        fingerprint: mixed.fingerprint,
        format: 'wav',
        bytes: combined,
      });
      expect(saved.relativeUrl).toBe(mixed.audioUrl);

      const assertDenied = async (url: string, requestCookie = cookie) => {
        const refused = await fetchNarration(url, requestCookie);
        expect(refused.status).toBe(404);
        expect(refused.headers.get('cache-control')).toBe('no-store');
        expect(refused.headers.get('content-range')).toBeNull();
      };
      const assertClip = async (url: string, bytes: Buffer) => {
        const response = await fetchNarration(url, cookie, null);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      };

      await acceptNarrationStep(current, stageRevision, 'step-current');
      const response = await readScene(target, 'current', cookie, caps);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(/mixed-run|PRIVATE_RUN_|DL01_UNAUTHORIZED_NEXT|sourceFileName/);
      const { content } = JSON.parse(text);
      expect(content.program.steps.map(({ id }: { id: string }) => id)).toEqual(['step-current']);
      const firstUrl = content.narration.audioUrl as string;
      expect(content.narration).toEqual({
        stepId: 'step-current',
        audioUrl: firstUrl,
        durationMs: sentenceDurationMs,
        timeline: stepTimeline(
          'step-current',
          firstSentence.id,
          sentenceDurationMs / 2,
          sentenceDurationMs,
        ),
        sentences: [
          {
            sentenceId: firstSentence.id,
            startMs: 0,
            endMs: sentenceDurationMs,
            source: 'segment',
          },
        ],
      });
      const firstLink = new URL(firstUrl, 'http://localhost');
      expect(firstLink.pathname).not.toBe(mixed.audioUrl);
      await assertClip(firstUrl, firstBytes);
      const start = firstBytes.length - 2;
      const partial = await fetchNarration(
        firstUrl,
        cookie,
        `bytes=${start}-${combined.length - 1}`,
      );
      expect(partial.status).toBe(206);
      expect(partial.headers.get('content-range')).toBe(
        `bytes ${start}-${firstBytes.length - 1}/${firstBytes.length}`,
      );
      expect(Buffer.from(await partial.arrayBuffer())).toEqual(firstBytes.subarray(start));
      vi.stubEnv(gate, 'false');
      await assertDenied(firstUrl);
      vi.stubEnv(gate, 'true');

      await pool.query(
        'UPDATE teaching_package_versions SET submitted_stage_rev = $2 WHERE id = $1',
        [target.versionId, stageRevision + 1],
      );
      await assertDenied(firstUrl);
      await pool.query(
        'UPDATE teaching_package_versions SET submitted_stage_rev = $2 WHERE id = $1',
        [target.versionId, stageRevision],
      );

      const { readEditorGrant } = await import('@/lib/server/teaching-package/editor-grant');
      const originalGrant = readEditorGrant(new Headers({ cookie }), target.stageId)!;
      await assertDenied(firstUrl, staffPreview(target));
      await assertDenied(
        firstUrl,
        grantCookie(
          mintStaffPreviewGrant(V16, {
            learnerRef: originalGrant.learnerRef,
            student: originalGrant.student!,
          }),
        ),
      );
      await assertDenied(mixed.audioUrl);
      await assertDenied(`${mixed.audioUrl}${firstLink.search}`);

      await acceptNarrationStep(current, stageRevision, 'step-current-next');
      await assertDenied(firstUrl);
      const laterResponse = await readScene(target, 'current', cookie, caps);
      expect(laterResponse.status).toBe(200);
      const { content: later } = await laterResponse.json();
      const laterUrl = later.narration.audioUrl as string;
      const laterLink = new URL(laterUrl, 'http://localhost');
      expect(laterLink.pathname).not.toBe(firstLink.pathname);
      expect(laterLink.pathname).not.toBe(mixed.audioUrl);
      expect(later.narration).toEqual({
        stepId: 'step-current-next',
        audioUrl: laterUrl,
        durationMs: sentenceDurationMs,
        timeline: stepTimeline('step-current-next', laterSentence.id, 0, sentenceDurationMs),
        sentences: [
          {
            sentenceId: laterSentence.id,
            startMs: 0,
            endMs: sentenceDurationMs,
            source: 'segment',
          },
        ],
      });
      await assertClip(laterUrl, laterBytes);
      await assertDenied(mixed.audioUrl);

      kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
      await assertDenied(laterUrl);
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  /** The linked fixture as the current board: two recordings with one pause between them. */
  async function linkedFixture(
    mediaRoot: string,
    runs: readonly (readonly string[])[],
    change?: (program: WhiteboardEpisodeContent['program']) => void,
    title?: string,
  ) {
    const { linkedBoardContent } = await import('../fixtures/whiteboard-episode/linked-board');
    const { program } = linkedBoardContent();
    change?.(program);
    const said = program.steps.flatMap(({ sentences }) => sentences);
    const measured = runs.map((ids, i) =>
      measuredStepRun('linked-run-' + i, ...said.filter(({ id }) => ids.includes(id))),
    );
    const fixture = await nativeFixture(undefined, true, (scene) => {
      scene.content = { ...scene.content, program: { ...program, episodeId: 'current' } };
      if (title !== undefined) scene.title = title;
      scene.actions = measured.flatMap(({ action }, i) => [
        ...(i
          ? [
              {
                id: 'think-' + i,
                type: 'pause',
                purpose: 'thinking',
                resume: 'auto',
                durationMs: 5000,
                allowContinue: true,
              } as const,
            ]
          : []),
        action,
      ]);
    });
    const directory = join(mediaRoot, target.stageId, 'audio');
    await mkdir(directory, { recursive: true });
    for (const [i, run] of measured.entries()) {
      const bytes = fixtureWav(run.durationMs, 0);
      // Every sentence has its own sound, so a clip shows which words it really holds.
      runs[i]!.forEach((id, k) => {
        const sample = 1000 * (1 + said.findIndex((sentence) => sentence.id === id));
        fixtureWav(sentenceDurationMs, sample).copy(bytes, 44 + k * sentenceDurationMs * 48, 44);
      });
      await writeFile(join(directory, run.fileName), bytes);
    }
    const heard = async (url: string, cookie: string) => {
      const response = await fetchNarration(url, cookie, null);
      if (response.status !== 200) return response.status;
      const bytes = Buffer.from(await response.arrayBuffer());
      return Array.from(
        { length: (bytes.length - 44) / (sentenceDurationMs * 48) },
        (_, k) => bytes.readInt16LE(44 + k * sentenceDurationMs * 48) / 1000,
      );
    };
    return { ...fixture, heard };
  }
  type Replayed = { stepId: string; audioUrl: string; sentences: { sentenceId: string }[] };

  it.each([
    ['the answer', '9', '12', (_: string) => ({})],
    ['more work and another width', 'short', 'long', (kind: string) => ({ kind })],
  ])('the whole answer is the same whatever is still hidden: %s', async (_name, a, b, extra) => {
    const answers: { body: unknown; headers: [string, string][]; sizes: number[] }[] = [];
    for (const ending of [a, b]) {
      // Each ending is a lesson of its own in a store of its own.
      if (answers.length) {
        await closeStore();
        await freshStore();
      }
      const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'same-prefix-')));
      try {
        vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
        vi.stubEnv('ACCESS_CODE', '');
        vi.stubEnv(gate, 'true');
        const { cookie, caps, stageRevision, current } = await linkedFixture(
          mediaRoot,
          [['s-ask', 's-heat', 's-move', 's-cool'], ['s-close']],
          (program) => {
            const last = program.steps[2]!;
            program.title = last.title = ending;
            Object.assign(last.ops[0]!, { text: ending });
            if (!extra(ending).kind) return;
            // Another ending: more ink, later views, and a width that ends with the lesson.
            last.ops.push({
              ...last.ops[0]!,
              id: 'more',
              y: ending === 'long' ? 2600 : 1200,
              text: ending.repeat(ending === 'long' ? 9 : 1),
            } as never);
            program.boardView!.bottom = ending === 'long' ? 2700 : 1400;
            program.boardView!.tops = ending === 'long' ? [0, 900, 1800] : [0, 900];
            program.boardLayouts![0]!.steps.close = [
              { x: 40, y: 1100 },
              ending === 'long' ? null : { x: 40, y: 1200 },
            ];
          },
          ending,
        );
        await acceptNarrationStep(current, stageRevision, 'work');
        const reads = [
          await readDocument(target, cookie, caps),
          await readScene(target, 'current', cookie, caps),
          // A player that cannot show it is refused, and that says nothing more either.
          await readScene(target, 'current', cookie),
        ];
        const texts = await Promise.all(reads.map((read) => read.text()));
        expect(reads.map(({ status }) => status)).toEqual([200, 200, 200]);
        for (const text of texts) expect(text).not.toContain('"' + ending);
        // These belong to one request or one stored revision: links, pins and times. Their
        // form is compared, never their value.
        const formOf = (text: string) =>
          text
            .replace(/(wbAudio|wbReplay|wbRaster)=[^"&]+/g, (all, key) => `${key}=<${all.length}>`)
            .replace(/[0-9a-f]{64}/g, '<digest>')
            .replace(/tts-[A-Za-z0-9_-]+/g, 'tts-<file>')
            .replace(/"(updatedAt|createdAt)":\d+/g, '"$1":0');
        answers.push({
          body: texts.map((text) => JSON.parse(formOf(text))),
          sizes: texts.map((text) => formOf(text).length),
          headers: reads.flatMap((read) =>
            [...read.headers].map(([name, value]) => [
              name,
              value.replace(/anonymous_id=[^;]+/, 'anonymous_id=<new>'),
            ]),
          ),
        });
      } finally {
        await rm(mediaRoot, { recursive: true, force: true });
      }
    }
    expect(answers[1]).toEqual(answers[0]);
  });

  it('WB-DL02 lets a learner hear only released steps of a measured board again', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'dl02-replay-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv('ACCESS_CODE', '');
      vi.stubEnv(gate, 'true');
      const { cookie, caps, stageRevision, current, heard } = await linkedFixture(mediaRoot, [
        ['s-ask', 's-heat', 's-move', 's-cool'],
        ['s-close'],
      ]);
      const read = async () => {
        const response = await readScene(target, 'current', cookie, caps);
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(text).not.toMatch(/PROTECTED|s-close|"close"|linked-run|PRIVATE_RUN_|"bottom"/);
        return JSON.parse(text).content;
      };

      await acceptNarrationStep(current, stageRevision, 'ask');
      const first = await read();
      expect(first.narration.replay.clips.map(({ stepId }: Replayed) => stepId)).toEqual(['ask']);
      expect(first.program.boardLinks).toEqual({ v: 1, links: [] });
      expect(JSON.stringify(first)).not.toMatch(/s-heat|effect|heat rises/);

      const proof = await acceptNarrationStep(current, stageRevision, 'work');
      const content = await read();
      expect(content.program.boardLinks.links.map(({ id }: { id: string }) => id)).toEqual([
        'effect',
      ]);
      const [ask, work] = content.narration.replay.clips as Replayed[];
      expect(content.narration.replay.clips).toHaveLength(2);
      expect(work!.sentences.map(({ sentenceId }) => sentenceId)).toEqual([
        's-heat',
        's-move',
        's-cool',
      ]);
      expect(await heard(ask!.audioUrl, cookie)).toEqual([1]);
      expect(await heard(work!.audioUrl, cookie)).toEqual([2, 3, 4]);

      // The link says which kind of read it is. It never becomes the other kind.
      const link = new URL(work!.audioUrl, 'http://localhost');
      expect([...link.searchParams.keys()]).toEqual(['wbReplay']);
      const token = link.searchParams.get('wbReplay')!;
      expect(await heard(`${link.pathname}?wbAudio=${token}`, cookie)).toBe(404);
      const live = new URL(content.narration.audioUrl, 'http://localhost');
      expect(
        await heard(`${live.pathname}?wbReplay=${live.searchParams.get('wbAudio')}`, cookie),
      ).toBe(404);
      expect(await heard(ask!.audioUrl.split('?')[0] + link.search, cookie)).toBe(404);
      expect(await heard(work!.audioUrl, staffPreview(target))).toBe(404);

      // Kept from later, a link opens nothing at an earlier position.
      await acceptNarrationStep(current, stageRevision, 'ask');
      expect(await heard(work!.audioUrl, cookie)).toBe(404);
      expect(await heard(ask!.audioUrl, cookie)).toEqual([1]);

      kafuo.nativeStepCheckpoint = proof;
      kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
      expect(await heard(ask!.audioUrl, cookie)).toBe(404);
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  it('WB-DL02 cuts the replay of a step at an open hold inside it', async () => {
    const mediaRoot = await realpath(await mkdtemp(join(tmpdir(), 'dl02-replay-hold-')));
    try {
      vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', mediaRoot);
      vi.stubEnv('ACCESS_CODE', '');
      vi.stubEnv(gate, 'true');
      const fixture = await linkedFixture(mediaRoot, [
        ['s-ask', 's-heat'],
        ['s-move', 's-cool', 's-close'],
      ]);
      const { cookie, stageRevision, current, heard } = fixture;
      const caps = fixture.caps + ',' + WHITEBOARD_SENTENCE_HOLD_CAPABILITY;
      const base = await acceptNarrationStep(current, stageRevision, 'work');
      const at = (sentence: string, hold: string | null, cursorVersion: number) => {
        kafuo.nativeStepCheckpoint = {
          ...base,
          kind: 'native-step-v2',
          nativeEpisode: {
            ...base.nativeEpisode,
            lastVisibleSentenceId: sentence,
            activeHoldActionId: hold,
            ...(hold && { activePauseResume: 'learner' }),
            cursorVersion,
          },
        } as unknown as LearnerNativeStepCheckpoint;
      };
      const read = async () => {
        const response = await readScene(target, 'current', cookie, caps);
        expect(response.status).toBe(200);
        return response.json();
      };

      at('s-cool', null, 5);
      const { content: later } = await read();
      const whole = (later.narration.replay.clips as Replayed[]).filter((c) => c.stepId === 'work');
      expect(whole.map(({ sentences }) => sentences.map((s) => s.sentenceId))).toEqual([
        ['s-heat'],
        ['s-move', 's-cool'],
      ]);
      expect(await heard(whole[1]!.audioUrl, cookie)).toEqual([3, 4]);
      expect(later.narration.replay.sections).toEqual([
        { stepId: 'ask', title: 'What moves the air?' },
        { stepId: 'work', title: 'Warm and cool air' },
      ]);

      at('s-heat', 'think-1', 4);
      const { content: held } = await read();
      expect(held.narration.activeHold.action.id).toBe('think-1');
      expect(JSON.stringify(held)).not.toMatch(/s-move|s-cool|air moves|cool sinks|PROTECTED/);
      const clips = held.narration.replay.clips as Replayed[];
      expect(clips.map(({ sentences }) => sentences.map((s) => s.sentenceId))).toEqual([
        ['s-ask'],
        ['s-heat'],
      ]);
      expect(await heard(clips[1]!.audioUrl, cookie)).toEqual([2]);
      // Hearing an earlier part never opens what stands behind the hold.
      expect(await heard(whole[1]!.audioUrl, cookie)).toBe(404);
    } finally {
      await rm(mediaRoot, { recursive: true, force: true });
    }
  });

  it('WB-DL03 exports only the freshly authorized current step state as a private attachment', async () => {
    const { cookie, caps, stageRevision, current } = await nativeFixture(
      undefined,
      true,
      undefined,
      true,
    );
    const exportPath = `/documents/${target.stageId}/scenes/current?whiteboardState=1`;
    const requestState = () => read(exportPath, cookie, caps);
    const expectRefused = async (response: Promise<Response>) => {
      const rejected = await response;
      expect(rejected.status).toBe(404);
      expect(rejected.headers.get('cache-control')).toBe('private, no-store');
      expect(rejected.headers.get('content-disposition')).toBeNull();
    };
    await acceptNarrationStep(current, stageRevision, 'step-current');
    vi.stubEnv(gate, 'false');
    await expectRefused(requestState());
    vi.stubEnv(gate, 'true');
    await expectRefused(read(exportPath, '', caps));
    await expectRefused(read(`/documents/${target.stageId}?whiteboardState=1`, cookie, caps));
    await expectRefused(read(exportPath.replace('/current?', '/future?'), cookie, caps));
    await expectRefused(read(exportPath, cookie));

    const first = await requestState();
    expect(first.status).toBe(200);
    expect(first.headers.get('content-disposition')).toBe(
      'attachment; filename="whiteboard-state.json"',
    );
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(await first.json()).toEqual({
      formatVersion: 1,
      episodeId: 'current',
      stepId: 'step-current',
      atStep: 2,
      midStep: false,
      objects: [
        {
          id: 'ink-previous',
          type: 'write',
          step: 1,
          bbox: [0, 0, 100, 30],
          color: 'ink',
          text: 'Completed board evidence.',
        },
        {
          id: 'ink-current',
          type: 'write',
          step: 2,
          bbox: [0, 40, 100, 70],
          color: 'ink',
          text: firstSentence.text,
        },
      ],
    });

    await acceptNarrationStep(current, stageRevision, 'step-current-next');
    const later = await requestState();
    expect(later.status).toBe(200);
    expect(await later.json()).toMatchObject({
      stepId: 'step-current-next',
      objects: [{ id: 'ink-previous' }, { id: 'ink-current' }, { id: 'ink-current-next' }],
    });
    kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
    await expectRefused(requestState());
  });

  it('WB-DL03 PDF gives the capture only the two authorized steps and denies revoked reads', async () => {
    const { cookie, caps, stageRevision, current } = await nativeFixture(
      undefined,
      true,
      (scene) => {
        const held = 'توقف هنا';
        scene.content.program.steps.push({
          id: 'step-pdf-held',
          title: 'PDF_PRIVATE_HELD_TITLE',
          say: held,
          sentences: [{ id: 'pdf-held-sentence', text: held }],
          ops: [{ op: 'write', id: 'pdf-held-answer', text: 'PDF_PRIVATE_ANSWER', x: 25, y: 120 }],
        });
        scene.actions = [
          {
            id: 'speech-current',
            type: 'speech',
            text: scene.content.program.steps.map(({ say }) => say).join(' '),
          },
        ];
      },
      true,
    );
    const path = `/documents/${target.stageId}/scenes/current?whiteboardPdf=1`;
    const readPdf = () => read(path, cookie, caps);
    await acceptNarrationStep(current, stageRevision, 'step-current');
    vi.stubEnv(gate, 'false');
    expect((await readPdf()).status).toBe(404);
    vi.stubEnv(gate, 'true');
    expect((await read(path, '', caps)).status).toBe(404);
    const first = await readPdf();
    expect(first.status).toBe(200);
    const firstProjection = await first.json();
    expect(firstProjection.stepIds).toEqual(['step-current']);

    await acceptNarrationStep(current, stageRevision, 'step-current-next');
    const second = await readPdf();
    expect(second.status).toBe(200);
    expect(second.headers.get('cache-control')).toBe('private, no-store');
    const text = await second.text();
    expect(text).not.toMatch(
      /pdf-held|PDF_PRIVATE|DL01_PRIVATE_ASSET|DL01_PRIVATE_VOICE|DL01_PRIVATE_FUTURE|\b(audioUrl|visualValidation|answers)\b/,
    );
    const projection = JSON.parse(text);
    expect(projection).toMatchObject({
      formatVersion: 1,
      stageId: target.stageId,
      sceneId: current.id,
      episodeId: 'current',
      stepIds: ['step-current', 'step-current-next'],
    });
    expect(projection.episodes.map(({ episodeId }: { episodeId: string }) => episodeId)).toEqual([
      'previous',
      'current',
    ]);
    expect(projection.exportDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(projection.exportDigest).not.toBe(firstProjection.exportDigest);
    expect((await (await readPdf()).json()).exportDigest).toBe(projection.exportDigest);

    await acceptNarrationStep(current, stageRevision, 'step-pdf-held');
    expect((await (await readPdf()).json()).stepIds).toEqual(projection.stepIds);
    kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
    const revoked = await readPdf();
    expect(revoked.status).toBe(404);
    expect(revoked.headers.get('cache-control')).toBe('private, no-store');
  });

  it('defaults closed and withholds incompatible, unavailable or stale reads', async () => {
    const { cookie, caps } = await nativeFixture();
    vi.stubEnv(gate, '');
    const assertRefusal = async (capabilities: string) => {
      const response = await readScene(target, 'previous', cookie, capabilities);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
    };
    await assertRefusal(caps);
    expect(kafuo.checkpointReads).toHaveLength(0);
    vi.stubEnv(gate, 'true');
    await assertRefusal(WHITEBOARD_EPISODE_CAPABILITY);
    const checkpoint = kafuo.checkpoint;
    kafuo.checkpoint = null;
    await assertRefusal(caps);
    kafuo.checkpoint = checkpoint;
    await pool.query(
      'UPDATE teaching_package_versions SET submitted_stage_rev = submitted_stage_rev + 1 WHERE id = $1',
      [target.versionId],
    );
    await assertRefusal(caps);
    expect((await readDocument(target, learner(target), caps)).status).toBe(404);
  });

  it('withholds scenes beyond a quiz without release proof, preserving the author read', async () => {
    const { cookie, caps } = await nativeFixture('before-first');
    vi.stubEnv(gate, 'true');
    const preview = await readScene(target, 'previous', cookie, caps);
    expect(await preview.json()).toMatchObject({ content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
    const authors = await readScene(
      target,
      'previous',
      grantCookie(mintAuthoringGrant(target)),
      caps,
    );
    expect(await authors.text()).toContain('DL01_PRIVATE_VOICE');
  });

  it('WB-AS02 keeps the prior board and quiz prompt while the checkpoint cannot release the next episode', async () => {
    const { cookie, caps } = await nativeFixture('between-episodes');
    vi.stubEnv(gate, 'true');
    const document = await readDocument(target, cookie, caps);
    expect(document.status).toBe(200);
    const text = await document.text();
    expect(text).not.toContain(QUIZ_KEY);
    expect(text).not.toContain('DL01_PRIVATE_CURRENT');
    const { scenes } = JSON.parse(text);
    expect(scenes).toMatchObject([
      { id: 'previous', content: { program: { episodeId: 'previous' } } },
      { id: 'scene-quiz', content: { type: 'quiz', questions: [{ question: 'Pick one' }] } },
      { id: 'current', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
      { id: 'future', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
    ]);
    expect(scenes[1].content.questions).toEqual([
      {
        id: 'q-1',
        type: 'single',
        question: 'Pick one',
        points: 1,
        options: [
          { label: 'Alpha', value: 'A' },
          { label: 'Beta', value: 'B' },
        ],
      },
    ]);

    for (const [id, expected] of [
      ['previous', scenes[0]],
      ['scene-quiz', scenes[1]],
      ['current', scenes[2]],
    ]) {
      const single = await readScene(target, id, cookie, caps);
      expect(single.status).toBe(200);
      expect(await single.json()).toEqual(expected);
    }
    expect(kafuo.checkpointReads.filter(({ kind }) => kind === 'scene-v1')).toHaveLength(3);
  });
});

it('G2-02 rechecks the issued ordinary v3 media link after access is revoked or unavailable', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'g2-ordinary-media-')));
  try {
    configureIntegration();
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', directory);
    vi.stubEnv('ACCESS_CODE', 'ordinary-media-test-access');
    const segments = ['media', ORDINARY_MEDIA_FILE];
    const stageMedia = join(directory, V16.stageId, 'media');
    await mkdir(stageMedia, { recursive: true });
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+NMd4AAAAASUVORK5CYII=',
      'base64',
    );
    await writeFile(join(stageMedia, ORDINARY_MEDIA_FILE), image);
    const document = await readDocument(V16, staffPreview(V16), DOCUMENT_WITH_BOARD);
    expect(document.status).toBe(200);
    const board = (await document.json()).scenes.find(
      ({ id }: { id: string }) => id === 'scene-board',
    );
    const issued = new URL(board.content.canvas.elements[0].src, 'http://localhost');
    const { readClassroomMediaSignature } =
      await import('@/lib/server/teaching-package/classroom-media-signature');
    expect(
      readClassroomMediaSignature({
        classroomId: V16.stageId,
        segments,
        searchParams: issued.searchParams,
      }),
    ).toMatchObject({ kind: 'v3', versionId: V16.versionId });

    const { GET } = await import('@/app/api/classroom-media/[classroomId]/[...path]/route');
    // Only the issued learner link travels with the request. There is no admin access cookie.
    const fetchOrdinary = () =>
      GET(new NextRequest(issued), {
        params: Promise.resolve({ classroomId: V16.stageId, path: segments }),
      });
    const allowed = await fetchOrdinary();
    expect(allowed.status).toBe(200);
    expect(Buffer.from(await allowed.arrayBuffer())).toEqual(image);

    const { KafuoUnreachableError } = await import('@/lib/server/tutor/kafuo-integration-client');
    for (const [answer, status, code] of [
      [{ allowed: false, reason: 'paid_ended_lesson_locked' }, 403, 'LEARNER_ACCESS_REVOKED'],
      [new KafuoUnreachableError('unavailable'), 503, 'LEARNER_ACCESS_UNAVAILABLE'],
    ] as const) {
      kafuo.answer = answer;
      const denied = await fetchOrdinary();
      expect(denied.status).toBe(status);
      expect(denied.headers.get('cache-control')).toBe('no-store');
      expect(denied.headers.get('content-range')).toBeNull();
      expect(await denied.json()).toMatchObject({ error: { code } });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('all four conditions: the board is delivered, with the runtime header', () => {
  it('the document read: the stored board field by field, the header on the same response', async () => {
    const response = await readDocument(V16, staffPreview(V16), DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const text = await response.text();
    const document = JSON.parse(text) as DeliveredDocument;

    // The board scene: every Action as stored, `groupId` and `wb_refer` included.
    const board = sceneOf(document, 'scene-board');
    expect(board.actions).toEqual(BOARD_ACTIONS);
    expect(boardOf(board).map((action) => action.id)).toEqual([
      'a-open',
      'a-wb_1',
      'a-wb_2',
      'a-refer',
      'a-close',
    ]);

    // What every learner read still lacks: the verdict, the planner outline, the quiz keys.
    expect(text).not.toContain('visualValidation');
    expect(text).not.toContain('WB_TEST_CODE');
    expect(document).not.toHaveProperty('outline');
    expect(text).not.toContain(QUIZ_KEY);
    const question = (
      sceneOf(document, 'scene-quiz') as unknown as {
        content: { questions: Array<Record<string, unknown>> };
      }
    ).content.questions[0]!;
    expect(question).not.toHaveProperty('answer');
    expect(question).not.toHaveProperty('analysis');
  });

  it('the per-scene read: the same board and the same header', async () => {
    const response = await readScene(V16, 'scene-board', staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const scene = (await response.json()) as DeliveredScene;
    expect(scene.actions).toEqual(BOARD_ACTIONS);
    expect(scene).not.toHaveProperty('visualValidation');
  });

  it('a held scene carries the header and no board action: the hold decides the body', async () => {
    const response = await readDocument(V16, staffPreview(V16), DOCUMENT_WITH_BOARD);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await response.text();
    const held = sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-held');
    expect(held.attemptBoundary?.state).toBe('held');
    // Nothing of its board, which starts after the boundary, and nothing of its solution.
    expect(boardOf(held)).toEqual([]);
    expect(idsOf(held)).not.toContain('h-wb_1');
    expect(text).not.toContain('48 ÷ 4 = 12');
    expect(text).not.toContain(F7_SECRET);

    // The gated per-scene read of the same scene, before any release: still held, still no
    // board action, and the header (the session's eligibility) is there.
    const scene = await readScene(V16, 'scene-held', staffPreview(V16), SCENE_WITH_BOARD);
    expect(scene.status).toBe(200);
    expect(scene.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const sceneText = await scene.text();
    const heldAgain = JSON.parse(sceneText) as DeliveredScene;
    expect(heldAgain.attemptBoundary?.state).toBe('held');
    expect(boardOf(heldAgain)).toEqual([]);
    expect(sceneText).not.toContain('48 ÷ 4 = 12');
    expect(sceneText).not.toContain(F7_SECRET);
  });
});

/**
 * The held scene after its release. The backend records the release (a verified attempt, or
 * "show solution"); the player then reads that one scene again, with its learner string.
 * That re-read is where a held scene's board reaches the player, under the same predicate
 * and with the same header as the document read.
 */
describe('a held scene, before and after its release', () => {
  const HELD_BOARD_IDS = ['h-open', 'h-wb_1'];

  it('before the release the re-read still works and delivers no board; after it, the board and the header', async () => {
    configureIntegration();
    const cookie = staffPreview(V16);

    // Not released yet: the re-read answers the held scene, and the backend was asked.
    const before = await readScene(V16, 'scene-held', cookie, SCENE_WITH_BOARD);
    expect(before.status).toBe(200);
    const heldBefore = (await before.json()) as DeliveredScene;
    expect(heldBefore.attemptBoundary?.state).toBe('held');
    expect(boardOf(heldBefore)).toEqual([]);
    expect(kafuo.releaseReads).toBe(1);

    // The backend records the release. The same re-read now delivers the whole scene.
    kafuo.released = true;
    const after = await readScene(V16, 'scene-held', cookie, SCENE_WITH_BOARD);
    expect(after.status).toBe(200);
    expect(after.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await after.text();
    const released = JSON.parse(text) as DeliveredScene;
    expect(released).not.toHaveProperty('attemptBoundary');
    // Its board, as stored, where it stands in the list: after the cue.
    expect(boardOf(released).map((action) => action.id)).toEqual(HELD_BOARD_IDS);
    expect(boardOf(released)).toEqual([
      { id: 'h-open', type: 'wb_open' },
      {
        id: 'h-wb_1',
        type: 'wb_draw_text',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        content: '48 ÷ 4 = 12',
        x: 60,
        y: 40,
      },
    ]);
    const ids = idsOf(released);
    expect(ids.indexOf('h-open')).toBe(ids.indexOf('s-cue') + 1);
    // The solution is released with it, and the reviewer's verdict never is.
    expect(text).toContain(F7_SECRET);
    expect(text).not.toContain('visualValidation');
  });

  it('the document read never releases: it still holds the scene, with no board action of it', async () => {
    configureIntegration();
    kafuo.released = true;
    const response = await readDocument(V16, staffPreview(V16), DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const held = sceneOf((await response.json()) as DeliveredDocument, 'scene-held');
    expect(held.attemptBoundary?.state).toBe('held');
    expect(boardOf(held)).toEqual([]);
  });

  it('a released scene for a client that did not declare the token: the scene without its board, and no header', async () => {
    configureIntegration();
    kafuo.released = true;
    const response = await readScene(V16, 'scene-held', staffPreview(V16), SCENE_TODAY);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
    const text = await response.text();
    const released = JSON.parse(text) as DeliveredScene;
    expect(released).not.toHaveProperty('attemptBoundary');
    expect(boardOf(released)).toEqual([]);
    expect(text).not.toContain('"wb_');
    // The released solution is still delivered, as before this phase.
    expect(text).toContain(F7_SECRET);
  });

  it('a release that is refused meanwhile delivers nothing', async () => {
    configureIntegration();
    kafuo.released = true;
    kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
    const response = await readScene(V16, 'scene-held', staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(403);
    expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
    const text = await response.text();
    expect(text).not.toContain('wb_');
    expect(text).not.toContain(F7_SECRET);
  });
});

describe('condition 4 missing: the client did not declare the token', () => {
  it.each([
    // Changed in pass 2, labelled: the web client's own strings declare the token now, so
    // "not declared" is the strings it sent before this phase.
    ['the strings the web client sent before this phase', DOCUMENT_TODAY],
    ['no declaration at all', undefined],
    ['a token of another name', `${DOCUMENT_TODAY},lecture_board,lecture_board_v2`],
  ])('%s: today’s stripped read, and no header', async (_name, capabilities) => {
    const response = await readDocument(V16, staffPreview(V16), capabilities);
    expect(response.status).toBe(200);
    const text = await response.text();
    expectStrippedBoardScene(
      response,
      sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-board'),
    );
    expect(text).not.toContain('"wb_');
    expect(text).not.toContain('visualValidation');

    const scene = await readScene(V16, 'scene-board', staffPreview(V16), capabilities);
    expect(scene.status).toBe(200);
    expectStrippedBoardScene(scene, (await scene.json()) as DeliveredScene);
  });
});

describe('condition 3 missing: the model is not g5.v16', () => {
  it('a pinned version never delivers a board, whatever the capability header says', async () => {
    const cookie = staffPreview(PINNED);
    const declared = await readDocument(PINNED, cookie, DOCUMENT_WITH_BOARD);
    expect(declared.status).toBe(200);
    const declaredText = await declared.text();
    expectStrippedBoardScene(
      declared,
      sceneOf(JSON.parse(declaredText) as DeliveredDocument, 'scene-board'),
    );
    expect(declaredText).not.toContain('"wb_');
    // Byte for byte the read of a client that declares nothing of the board.
    const today = await readDocument(PINNED, cookie, DOCUMENT_TODAY);
    expect(declaredText).toBe(await today.text());

    const scene = await readScene(PINNED, 'scene-board', cookie, SCENE_WITH_BOARD);
    const sceneToday = await readScene(PINNED, 'scene-board', cookie, SCENE_TODAY);
    expect(scene.headers.get(RUNTIME_HEADER)).toBeNull();
    const sceneText = await scene.text();
    expect(sceneText).toBe(await sceneToday.text());
    expect(sceneText).not.toContain('"wb_');
  });

  it('a Teaching Model that cannot be resolved: stripped, and no header (fail closed)', async () => {
    const response = await readDocument(UNRESOLVED, staffPreview(UNRESOLVED), DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    const text = await response.text();
    expectStrippedBoardScene(
      response,
      sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-board'),
    );
    expect(text).not.toContain('"wb_');
  });
});

describe('condition 2 missing: the grant is not a staff preview grant', () => {
  it('an ordinary learner on g5.v16 is refused with 404, as today: no body, no header', async () => {
    const cookie = learner(V16);
    for (const response of [
      await readDocument(V16, cookie, DOCUMENT_WITH_BOARD),
      await readScene(V16, 'scene-board', cookie, SCENE_WITH_BOARD),
    ]) {
      expect(response.status).toBe(404);
      expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        error: { code: 'NOT_FOUND', message: 'no learner anchor for this stage' },
      });
      expect(text).not.toContain('wb_');
    }
  });

  it('an ordinary learner on a pinned version: today’s stripped read, no header', async () => {
    const response = await readDocument(PINNED, learner(PINNED), DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    const text = await response.text();
    expectStrippedBoardScene(
      response,
      sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-board'),
    );
    expect(text).not.toContain('"wb_');
  });
});

describe('every refusal of the evaluation delivers nothing', () => {
  async function expectRefusal(response: Response, status: number, code: string): Promise<void> {
    expect(response.status).toBe(status);
    expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
    const text = await response.text();
    const body = JSON.parse(text) as { error?: { code?: string }; scenes?: unknown };
    expect(body.error?.code).toBe(code);
    expect(body).not.toHaveProperty('scenes');
    expect(body).not.toHaveProperty('actions');
    expect(text).not.toContain('wb_');
  }
  const both = async (cookie: string) => [
    await readDocument(V16, cookie, DOCUMENT_WITH_BOARD),
    await readScene(V16, 'scene-board', cookie, SCENE_WITH_BOARD),
  ];

  it('the model cannot be read: 503', async () => {
    faults.versionRead = true;
    for (const response of await both(staffPreview(V16))) {
      await expectRefusal(response, 503, 'LEARNER_ACCESS_UNAVAILABLE');
    }
  });

  it('access revoked: 403', async () => {
    configureIntegration();
    kafuo.answer = { allowed: false, reason: 'paid_ended_lesson_locked' };
    for (const response of await both(staffPreview(V16))) {
      await expectRefusal(response, 403, 'LEARNER_ACCESS_REVOKED');
    }
  });

  it('account inactive: 403', async () => {
    configureIntegration();
    kafuo.answer = { allowed: false, reason: 'account_inactive' };
    for (const response of await both(staffPreview(V16))) {
      await expectRefusal(response, 403, 'ACCOUNT_INACTIVE');
    }
  });

  it('the access check is unavailable: 503', async () => {
    configureIntegration();
    const { KafuoUnreachableError } = await import('@/lib/server/tutor/kafuo-integration-client');
    kafuo.answer = new KafuoUnreachableError('down');
    for (const response of await both(staffPreview(V16))) {
      await expectRefusal(response, 503, 'LEARNER_ACCESS_UNAVAILABLE');
    }
  });

  it('the same reads, once the backend allows them again, carry the board and the header', async () => {
    configureIntegration();
    kafuo.answer = { allowed: true };
    const response = await readScene(V16, 'scene-board', staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    expect(((await response.json()) as DeliveredScene).actions).toEqual(BOARD_ACTIONS);
  });

  it('a hold that cannot be computed: 503, no body and no header', async () => {
    faults.retainedRun = true;
    const response = await readDocument(V16, staffPreview(V16), DOCUMENT_WITH_BOARD);
    await expectRefusal(response, 503, 'ATTEMPT_HOLD_UNAVAILABLE');
  });

  it('a scene that does not exist: 404 and no header', async () => {
    const response = await readScene(V16, 'scene-none', staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(404);
    expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
  });
});

/**
 * Every redeemed learner grant carries the pinned version's Teaching Model as a signed claim,
 * and the admission reads the model from that claim before the version row. The cases above
 * use a grant without one; these two use the production shape, on the SAME g5.v16 package,
 * so the claim is what decides.
 */
describe('the production shape: a Staff Preview grant that carries the signed model claim', () => {
  it('claim g5.v16: the board and the header', async () => {
    const grant = mintStaffPreviewGrant(V16, { teachingModelVersion: 'g5.v16' });
    expect(grant.payload.teachingModelVersion).toBe('g5.v16');
    const cookie = grantCookie(grant);

    const response = await readDocument(V16, cookie, DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await response.text();
    expect(sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-board').actions).toEqual(
      BOARD_ACTIONS,
    );
    expectNoVerdict(text);
    expect(text).not.toContain(QUIZ_KEY);

    const scene = await readScene(V16, 'scene-board', cookie, SCENE_WITH_BOARD);
    expect(scene.status).toBe(200);
    expect(scene.headers.get(RUNTIME_HEADER)).toBe('expandable');
    expect(((await scene.json()) as DeliveredScene).actions).toEqual(BOARD_ACTIONS);
  });

  it('claim g5.v15 with the token declared: the stripped body and no header, though the package is g5.v16', async () => {
    const grant = mintStaffPreviewGrant(V16, { teachingModelVersion: 'g5.v15' });
    expect(grant.payload.teachingModelVersion).toBe('g5.v15');
    const cookie = grantCookie(grant);

    const response = await readDocument(V16, cookie, DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    const text = await response.text();
    expectStrippedBoardScene(
      response,
      sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-board'),
    );
    expect(text).not.toContain('"wb_');
    expectNoVerdict(text);

    const scene = await readScene(V16, 'scene-board', cookie, SCENE_WITH_BOARD);
    expect(scene.status).toBe(200);
    const sceneText = await scene.text();
    expectStrippedBoardScene(scene, JSON.parse(sceneText) as DeliveredScene);
    expect(sceneText).not.toContain('"wb_');
  });

  it('a grant without the claim is the case every other test here uses: the model is the version row’s', async () => {
    expect(mintStaffPreviewGrant(V16).payload).not.toHaveProperty('teachingModelVersion');
  });
});

describe('a grant that does not cover the Stage: no header, no board, nothing of the Stage', () => {
  async function expectNothing(response: Response, what: string): Promise<void> {
    expect(response.ok, what).toBe(false);
    expect(response.headers.get(RUNTIME_HEADER), what).toBeNull();
    const text = await response.text();
    expect(text, what).not.toContain('wb_');
    expect(text, what).not.toContain('scenes');
    expect(text, what).not.toContain('actions');
    expectNoVerdict(text);
  }
  const both = async (cookie: string) => [
    await readDocument(V16, cookie, DOCUMENT_WITH_BOARD),
    await readScene(V16, 'scene-board', cookie, SCENE_WITH_BOARD),
  ];

  it('a Staff Preview grant of another tenant, for this Stage and version', async () => {
    const cookie = grantCookie(mintStaffPreviewGrant({ ...V16, tenantId: 'tenant-other' }));
    for (const response of await both(cookie)) await expectNothing(response, 'another tenant');
  });

  it('a Staff Preview grant of another Stage', async () => {
    for (const response of await both(staffPreview(PINNED))) {
      await expectNothing(response, 'another Stage');
    }
  });

  it('an expired Staff Preview grant', async () => {
    const cookie = grantCookie(mintStaffPreviewGrant(V16, { now: 0 }));
    for (const response of await both(cookie)) await expectNothing(response, 'expired');
  });

  it('a Staff Preview grant with an altered signature', async () => {
    const [body, signature] = mintStaffPreviewGrant(V16).token.split('.') as [string, string];
    const altered = `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`;
    for (const response of await both(grantCookie(`${body}.${altered}`))) {
      await expectNothing(response, 'altered signature');
    }
  });

  it('an ordinary learner grant rewritten to a Staff Preview grant, under its own signature', async () => {
    const [body, signature] = mintLearnerGrant(V16).token.split('.') as [string, string];
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as object;
    const edited = Buffer.from(
      JSON.stringify({ ...payload, audience: 'staff_preview', teachingModelVersion: 'g5.v16' }),
    ).toString('base64url');
    for (const response of await both(grantCookie(`${edited}.${signature}`))) {
      await expectNothing(response, 'edited payload');
    }
  });

  it('the list of documents, with a Staff Preview grant and the token', async () => {
    const response = await read('/documents', staffPreview(V16), DOCUMENT_WITH_BOARD);
    await expectNothing(response, 'the list');
  });
});

describe('a held scene whose board starts BEFORE its boundary', () => {
  const EARLY_BOARD_IDS = EARLY_BOARD_ACTIONS.map((action) => action.id);

  it('before its release: held, and no board action of it on either read', async () => {
    const cookie = staffPreview(V16);
    const response = await readDocument(V16, cookie, DOCUMENT_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await response.text();
    const held = sceneOf(JSON.parse(text) as DeliveredDocument, EARLY_SCENE);
    // The hold itself calls a board before the boundary unsafe to split, and protects it.
    expect(held.attemptBoundary).toMatchObject({ state: 'held', boundaryClass: 'unsafe-split' });
    // What is delivered before the release goes around the board, which stands between the
    // first two of these.
    expect(idsOf(held)).toEqual(['s-read', F7_PROOF, 's-cue']);
    expect(boardOf(held)).toEqual([]);
    for (const id of EARLY_BOARD_IDS) expect(idsOf(held)).not.toContain(id);
    expect(text).not.toContain(EARLY_BOARD_TEXT);
    expect(text).not.toContain(F7_SECRET);

    const scene = await readScene(V16, EARLY_SCENE, cookie, SCENE_WITH_BOARD);
    expect(scene.status).toBe(200);
    expect(scene.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const sceneText = await scene.text();
    const heldAgain = JSON.parse(sceneText) as DeliveredScene;
    expect(heldAgain.attemptBoundary?.state).toBe('held');
    expect(boardOf(heldAgain)).toEqual([]);
    expect(sceneText).not.toContain('"wb_');
    expect(sceneText).not.toContain(EARLY_BOARD_TEXT);
    expect(sceneText).not.toContain(F7_SECRET);
  });

  it('after its release: the re-read delivers the scene with its board where it stands, and the header', async () => {
    configureIntegration();
    kafuo.released = true;
    const response = await readScene(V16, EARLY_SCENE, staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await response.text();
    const released = JSON.parse(text) as DeliveredScene;
    expect(released).not.toHaveProperty('attemptBoundary');
    expect(boardOf(released)).toEqual(EARLY_BOARD_ACTIONS);
    const ids = idsOf(released);
    expect(ids.indexOf('e-open')).toBe(ids.indexOf('s-read') + 1);
    expect(text).toContain(F7_SECRET);
    expectNoVerdict(text);
  });

  it('after its release, for a client that did not declare the token: the scene without its board, and no header', async () => {
    configureIntegration();
    kafuo.released = true;
    const response = await readScene(V16, EARLY_SCENE, staffPreview(V16), SCENE_TODAY);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
    const text = await response.text();
    expect(JSON.parse(text) as DeliveredScene).not.toHaveProperty('attemptBoundary');
    expect(text).not.toContain('"wb_');
    expect(text).not.toContain(EARLY_BOARD_TEXT);
  });
});

/**
 * The project's client does not declare `attempt_release_v1` on its document read. A client
 * that does (the same string as the per-scene re-read) is answered by the same code: the hold
 * decides which scenes are whole, and the board step only keeps or strips.
 */
describe('a document read that declares attempt_release_v1 together with the token', () => {
  it('not released: both held scenes stay held, with no board action; the board scene has its board', async () => {
    configureIntegration();
    const response = await readDocument(V16, staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await response.text();
    const document = JSON.parse(text) as DeliveredDocument;
    for (const id of ['scene-held', EARLY_SCENE]) {
      const held = sceneOf(document, id);
      expect(held.attemptBoundary?.state, id).toBe('held');
      expect(boardOf(held), id).toEqual([]);
    }
    expect(sceneOf(document, 'scene-board').actions).toEqual(BOARD_ACTIONS);
    expect(text).not.toContain('48 ÷ 4 = 12');
    expect(text).not.toContain(EARLY_BOARD_TEXT);
    expect(text).not.toContain(F7_SECRET);
    expectNoVerdict(text);
  });

  it('released: both held scenes are delivered whole, each with its board; no verdict, no quiz key', async () => {
    configureIntegration();
    kafuo.released = true;
    const response = await readDocument(V16, staffPreview(V16), SCENE_WITH_BOARD);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBe('expandable');
    const text = await response.text();
    const document = JSON.parse(text) as DeliveredDocument;
    const held = sceneOf(document, 'scene-held');
    expect(held).not.toHaveProperty('attemptBoundary');
    expect(boardOf(held).map((action) => action.id)).toEqual(['h-open', 'h-wb_1']);
    const early = sceneOf(document, EARLY_SCENE);
    expect(early).not.toHaveProperty('attemptBoundary');
    expect(boardOf(early)).toEqual(EARLY_BOARD_ACTIONS);
    expect(sceneOf(document, 'scene-board').actions).toEqual(BOARD_ACTIONS);
    expect(text).toContain(F7_SECRET);
    expectNoVerdict(text);
    expect(text).not.toContain(QUIZ_KEY);
  });

  it('released, without the token: no board action anywhere, and no header', async () => {
    configureIntegration();
    kafuo.released = true;
    const response = await readDocument(V16, staffPreview(V16), SCENE_TODAY);
    expect(response.status).toBe(200);
    expect(response.headers.get(RUNTIME_HEADER)).toBeNull();
    const text = await response.text();
    expect(text).not.toContain('"wb_');
    expect(sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-held')).not.toHaveProperty(
      'attemptBoundary',
    );
    expectNoVerdict(text);
  });
});

describe('the reviewer’s verdict, with the four fields of the validation phase, reaches no learner read', () => {
  it('the control: an author’s read holds every one of them, by name and by value', async () => {
    const response = await readDocument(V16, grantCookie(mintAuthoringGrant(V16)));
    const text = await response.text();
    for (const word of [...VERDICT_NAMES, ...VERDICT_VALUES]) expect(text, word).toContain(word);
    const board = sceneOf(JSON.parse(text) as DeliveredDocument, 'scene-board');
    expect(board.visualValidation).toEqual(VERDICT);
  });

  it('no learner read holds any of them: every grant, every declaration, held and released', async () => {
    configureIntegration();
    const reads: Array<[string, () => Promise<Response>]> = [];
    for (const released of [false, true]) {
      for (const [name, capabilities] of [
        ['the token', DOCUMENT_WITH_BOARD],
        ['the token and attempt_release_v1', SCENE_WITH_BOARD],
        ['no token', DOCUMENT_TODAY],
        ['no declaration', undefined],
      ] as const) {
        const label = `g5.v16 staff preview, ${name}, ${released ? 'released' : 'not released'}`;
        const release = async <T>(run: () => Promise<T>): Promise<T> => {
          kafuo.released = released;
          return run();
        };
        reads.push([
          `${label}: the document`,
          () => release(() => readDocument(V16, staffPreview(V16), capabilities)),
        ]);
        for (const sceneId of ['scene-board', 'scene-held', EARLY_SCENE]) {
          reads.push([
            `${label}: ${sceneId}`,
            () => release(() => readScene(V16, sceneId, staffPreview(V16), capabilities)),
          ]);
        }
      }
    }
    for (const [name, cookie] of [
      ['a pinned version, staff preview', staffPreview(PINNED)],
      ['a pinned version, an ordinary learner', learner(PINNED)],
    ] as const) {
      reads.push([
        `${name}: the document`,
        () => readDocument(PINNED, cookie, DOCUMENT_WITH_BOARD),
      ]);
      reads.push([
        `${name}: the board scene`,
        () => readScene(PINNED, 'scene-board', cookie, SCENE_WITH_BOARD),
      ]);
    }
    reads.push([
      'an unresolved model: the document',
      () => readDocument(UNRESOLVED, staffPreview(UNRESOLVED), DOCUMENT_WITH_BOARD),
    ]);
    reads.push([
      'the claim g5.v16: the document',
      () =>
        readDocument(
          V16,
          grantCookie(mintStaffPreviewGrant(V16, { teachingModelVersion: 'g5.v16' })),
          DOCUMENT_WITH_BOARD,
        ),
    ]);

    for (const [name, run] of reads) {
      const response = await run();
      expect(response.status, name).toBe(200);
      const text = await response.text();
      for (const word of [...VERDICT_NAMES, ...VERDICT_VALUES]) {
        expect(text, `${name}: ${word}`).not.toContain(word);
      }
    }
    expect(reads.length).toBe(38);
  }, 60_000);
});

describe('a preview read and an edit read are what they were', () => {
  it.each([
    ['preview', 'g5.v16', V16],
    ['edit', 'g5.v16', V16],
    ['preview', 'pinned', PINNED],
    ['edit', 'pinned', PINNED],
  ] as const)(
    'a %s grant on a %s package reads the stored Stage, with no header, whatever it declares',
    async (purpose, _model, target) => {
      const cookie = grantCookie(mintAuthoringGrant(target, { purpose }));
      const plain = await readDocument(target, cookie);
      expect(plain.status).toBe(200);
      expect(plain.headers.get(RUNTIME_HEADER)).toBeNull();
      const plainText = await plain.text();
      const document = JSON.parse(plainText) as DeliveredDocument;

      // The stored board scene: every Action and the reviewer's verdict.
      const board = sceneOf(document, 'scene-board');
      expect(board.actions).toEqual(BOARD_ACTIONS);
      expect(board.visualValidation).toEqual(VERDICT);
      // The planner outline and the quiz keys are an author's to read.
      expect(document).toHaveProperty('outline');
      expect(plainText).toContain(QUIZ_KEY);

      // Declaring the token changes not one byte, and adds no header.
      const declared = await readDocument(target, cookie, DOCUMENT_WITH_BOARD);
      expect(declared.headers.get(RUNTIME_HEADER)).toBeNull();
      expect(await declared.text()).toBe(plainText);

      const scene = await readScene(target, 'scene-board', cookie, SCENE_WITH_BOARD);
      expect(scene.headers.get(RUNTIME_HEADER)).toBeNull();
      const stored = (await scene.json()) as DeliveredScene;
      expect(stored.actions).toEqual(BOARD_ACTIONS);
      expect(stored.visualValidation).toEqual(VERDICT);
    },
  );

  it('a preview read and an edit read of the same Stage are the same bytes', async () => {
    const preview = await readDocument(V16, grantCookie(mintAuthoringGrant(V16)));
    const edit = await readDocument(V16, grantCookie(mintAuthoringGrant(V16, { purpose: 'edit' })));
    expect(await preview.text()).toBe(await edit.text());
  });
});
