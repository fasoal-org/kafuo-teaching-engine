// The board capability from the ordinary switch to the student's page, for each subject: the wire
// request, admission, the real runner and generation, the stored lesson, and its loaded player.
// Only the edges are replaced: the source download and the model. Nothing is sent.
//
// What each check below is held against is the approved text on disk, the wire request and the
// bytes the page loaded. It is never what the code under test returned for the same question.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { chromium, type Browser } from '@playwright/test';
import { boardLinksPrompt } from '@openmaic/generation';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseClientCapabilities } from '@/lib/delivery/visual-action-compatibility';
import {
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardEpisodeCompatibility,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { authorizedWhiteboardSceneProjections } from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';
import { whiteboardEvidenceRuntimeHash } from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import { whiteboardRuntimeDocumentForScenes } from '@/lib/server/teaching-package/whiteboard-episode/runtime-profile';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import type { AppScene } from '@/lib/types/stage';
import type { TeachingFlowEntry, TeachingSkillRef } from '@/lib/types/teaching-package';
import {
  whiteboardHostMessage,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import approvedSchema from '../fixtures/whiteboard-writer/board-links-b-plus-mark.schema.json';
import { line, math, part, reply } from '../fixtures/whiteboard-episode/linked-reply';
import { streamReply } from '../fixtures/whiteboard-episode/stream-reply';
import { SHARED_FIXTURE, UBD, V8_POLICIES } from './subject-teaching-skills-fixtures';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const OPENER = 'lesson_opener';
const MAP = 'lesson_learning_map';
const STAGE = 'outcome_visual_explanations';
const EPISODE = 'idea';
/** The episode the plan gives to each stage of a flow. */
const EPISODES: Record<string, string> = { [OPENER]: 'welcome', [MAP]: 'parts', [STAGE]: EPISODE };
const teachingModel = { key: 'g5', version: 'g5.v16' };

class PGlitePool {
  /** Set to lose the storage at the moment the finished lesson is written. */
  refuse: RegExp | null = null;
  constructor(readonly db: PGlite) {}
  async query(text: string, params?: unknown[]) {
    if (this.refuse?.test(text)) throw new Error('storage lost');
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

/** Two lines of a subject's own board. The second one is made from the first. */
const words = (first: string, second: string) => [
  line('first', first),
  line('second', second, [part('first')]),
];
const BOARDS: Record<string, Record<string, unknown>[]> = {
  MATH: [math('first', '3(x+2)=12'), math('second', '3x+6=12', [part('first')])],
  PHYSICS: words('قوة أكبر', 'تسارع أكبر'),
  CHEMISTRY: words('ذرة فقدت إلكترونا', 'أيون موجب'),
  BIOLOGY: words('ضوء وماء', 'غذاء النبات'),
  ARABIC: words('فاعل', 'اسم مرفوع'),
  ENGLISH: words('go', 'went'),
  SOCIAL_STUDIES: words('نهر قريب', 'زراعة أكثر'),
  SCIENCE: words('هواء دافئ', 'هواء يرتفع'),
  HISTORY: words('طريق التجارة', 'مدينة أكبر'),
  GEOGRAPHY: words('جبل عال', 'هواء أبرد'),
};
/** The subject codes that have a model route in this build. */
const ROUTED = ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC', 'ENGLISH', 'SOCIAL_STUDIES'];
const UNROUTED = ['SCIENCE', 'HISTORY', 'GEOGRAPHY'];

/** What the student's page must be able to show, written here and not read from the code. */
const LINKED = {
  capability: 'board-links-1',
  status: 'succeeded',
  links: {
    v: 1,
    links: [{ id: 'second', version: 1, sources: [{ target: { id: 'first' }, versions: [1] }] }],
  },
  origin: { id: 'second', from: ['first'] },
};
const PLAIN = { capability: null, status: 'succeeded', links: undefined, origin: null };

// ---------------------------------------------------------------------------
// The approved text of each subject.
// ---------------------------------------------------------------------------

const approvedFlow = (subject: string) =>
  readFileSync(
    `tests/fixtures/whiteboard-writer/g5-v16-${subject.toLowerCase()}.txt`,
    'utf8',
  ).trim();
/** English and social studies have no approved text of their own here: the flow stage's text. */
const FLOW_TEXT: Record<string, string> = {
  MATH: approvedFlow('MATH'),
  PHYSICS: approvedFlow('PHYSICS'),
  CHEMISTRY: approvedFlow('CHEMISTRY'),
  BIOLOGY: approvedFlow('BIOLOGY'),
  ARABIC: approvedFlow('ARABIC'),
  ENGLISH:
    'Teach the past simple through the verbs of the reading text. Say when the change of form follows a rule and when the verb must be remembered.',
  SOCIAL_STUDIES:
    'Teach how the river of the lesson shaped the work of its people. Tie every consequence to the place the book names on its map.',
};
/** The text of a structural stage. It holds no subject matter, mathematics least of all. */
const STRUCTURAL_TEXT: Record<string, string> = {
  [OPENER]: 'Welcome the class by name and say in one sentence what today is about.',
  [MAP]: 'Show the parts of today in the order the class will meet them.',
};

/** The subject's Teaching Skill as both repositories pin it, or none. */
const pinnedSkill = (subject: string): TeachingSkillRef | undefined =>
  SHARED_FIXTURE.versionOverrides[teachingModel.version]?.[subject] ??
  SHARED_FIXTURE.skills[subject];
function skillText(subject: string) {
  const own = pinnedSkill(subject);
  return own
    ? readFileSync(`skills/agent-runtime/${own.skillId}/versions/${own.version}/SKILL.md`, 'utf8')
    : '';
}
const approvedText = (subject: string) => FLOW_TEXT[subject] + '\n' + skillText(subject);

/** Every explanation of a subject with a Teaching Skill keeps these clauses of its flow text. */
const EXPLANATION = [
  'For each key concept, explain it the way a teacher explains it (role explanation).',
  'Where a real, likely misconception arises, name it there and say why that reasoning fails',
  'Say when the rule applies and where it stops applying, as the book states it',
  'Every teaching slide needs a meaningful visual that explains a relationship, process, comparison, structure or concrete idea from the textbook',
];
/** Chemistry, biology and physics keep one more clause that the Arabic text does not have. */
const SCIENCE_FRAME =
  "A frame around the book's own example never changes its givens and adds no new character.";
/**
 * Clauses of the approved text of each subject that its Writer must read, chosen by hand. The
 * Writer gets a shorter form of the text, so not every approved sentence is there word for word.
 */
const OWN: Record<string, string[]> = {
  // The newest mathematics profile sends no Teaching Skill, and of this text only the rules of
  // a solved example. So the mathematics scene of these lessons is a worked example.
  MATH: [
    "every worked example and every check's solution applies the decision rule to a final answer.",
    'clock times are worked step by step in minutes, crossing noon (صباحًا → مساءً) explicitly',
    'a number pattern shows the difference or ratio between every pair of terms, then the rule, then the next term',
  ],
  PHYSICS: [
    ...EXPLANATION,
    SCIENCE_FRAME,
    '**Physics before mathematics.** Explain what is happening physically before any equation',
    'Say which quantities are vectors and which are scalars when it matters.',
  ],
  CHEMISTRY: [
    ...EXPLANATION,
    SCIENCE_FRAME,
    'Say which level you mean when it could be confused.',
    'Balance the equation when one is required, atom by atom',
  ],
  BIOLOGY: [
    ...EXPLANATION,
    SCIENCE_FRAME,
    'Link each characteristic to the function it serves',
    'Name the inputs, outputs and controlling conditions, such as enzymes, temperature, light or hormones.',
  ],
  ARABIC: [
    ...EXPLANATION,
    "A labelled situation may frame the book's own example sentences; never write new example sentences for the grammar point",
    'Show how a grammatical operator (العامل) such as كان وأخواتها',
    'Explain why an incorrect construction is incorrect: which rule it breaks, and what the correct form is.',
  ],
  ENGLISH: [FLOW_TEXT.ENGLISH!],
  SOCIAL_STUDIES: [FLOW_TEXT.SOCIAL_STUDIES!],
};

/** The sentences of an approved text that are long enough to recognise it by. */
const sentences = (text: string) =>
  text
    .split(/\n|(?<=[.:;]) /)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 40);
/** Every sentence that some other subject's approved text has and this subject's does not. */
const foreign = (subject: string) =>
  ROUTED.filter((other) => other !== subject)
    .flatMap((other) => sentences(approvedText(other)))
    .filter((sentence) => !approvedText(subject).includes(sentence));

// ---------------------------------------------------------------------------
// The checks. Each one is also run on a lesson that must not pass it.
// ---------------------------------------------------------------------------

/** The Writer's request is the subject's own approved text, and no other subject's. */
function expectOwnText(subject: string, request: string) {
  const missing = (text: string) => OWN[subject]!.filter((clause) => !text.includes(clause));
  expect(missing(approvedText(subject)), 'a clause the approved text does not have').toEqual([]);
  expect(missing(request), `the Writer did not read the text of ${subject}`).toEqual([]);
  expectNoOtherText(subject, request);
}
function expectNoOtherText(subject: string, request: string) {
  expect(
    foreign(subject).filter((sentence) => request.includes(sentence)),
    `the Writer of ${subject} read another subject's text`,
  ).toEqual([]);
}

/** Where each written scene stands: its stage, its place in the flow and its Skill. */
const positions = (scenes: readonly AppScene[]) =>
  scenes.map(({ outlineId, teachingStage, teachingSkills }) => ({
    episode: outlineId,
    stage: teachingStage,
    skill: teachingSkills?.primary,
  }));
function expectOwnFlow(subject: string, scenes: readonly AppScene[]) {
  expect(positions(scenes), `the scenes of ${subject} left their place in the flow`).toEqual([
    // A structural scene has the general Skill its own stage prefers, never the subject's.
    { episode: 'welcome', stage: { key: 'lesson_opener', flowIndex: 0 }, skill: UBD },
    {
      episode: 'idea',
      stage: { key: 'outcome_visual_explanations', flowIndex: 1 },
      skill: pinnedSkill(subject) ?? UBD,
    },
  ]);
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** The capability list a client sends, with the digests of the runtimes it says it has. */
const client = (...digests: string[]) =>
  parseClientCapabilities(
    [WHITEBOARD_EPISODE_CAPABILITY, ...digests.map(whiteboardRuntimeCapability)].join(','),
  );

/** The boards of a stored lesson that one client may get, from a server that accepts a digest. */
function deliver(
  { scenes, stageId, versionId }: Stored,
  accepted: string,
  capabilities: ReadonlySet<string>,
) {
  const current = scenes.at(-1)!;
  if (current.content.type !== 'whiteboard-episode') throw new Error('not a board');
  const { program } = current.content;
  return authorizedWhiteboardSceneProjections(
    { scenes },
    {
      stageId,
      versionId,
      checkpoint: {
        kind: 'scene-v1',
        stageId,
        versionId,
        currentSceneId: current.id,
        previousSceneIds: scenes.slice(0, -1).map(({ id }) => id),
      },
      scenes,
      heldSceneIds: [],
      currentPosition: {
        episodeId: program.episodeId,
        lastVisibleStepId: program.steps.at(-1)!.id,
        firstHeldStepId: null,
      },
      includePredecessors: true,
      includeCurrentCues: true,
      capabilities,
      runtimeDigestFor: () => accepted,
    },
  );
}

/** The digest the server accepts for a lesson is the digest of the page the student loaded. */
function expectOwnPlayer(stored: Stored, accepted: string, loaded: string, other: string) {
  expect(other, 'the other digest is not another one').not.toBe(loaded);
  expect(accepted, 'the accepted digest is not the digest of the loaded page').toBe(loaded);
  const all = stored.scenes.map(({ id }) => id);
  expect(whiteboardEpisodeCompatibility(client(loaded), [accepted])).toEqual({
    compatible: true,
    runtimeDigest: loaded,
  });
  expect([...deliver(stored, accepted, client(loaded)).keys()]).toEqual(all);
  // A client with another page, with none, or with no board player gets no board at all.
  for (const [capabilities, reason] of [
    [client(other), 'runtime_mismatch'],
    [client(), 'runtime_not_declared'],
    [parseClientCapabilities(whiteboardRuntimeCapability(loaded)), 'format_not_declared'],
  ] as const) {
    expect(whiteboardEpisodeCompatibility(capabilities, [accepted])).toEqual({
      compatible: false,
      reason,
    });
    expect(deliver(stored, accepted, capabilities).size, reason).toBe(0);
  }
}

// ---------------------------------------------------------------------------
// The edges: the storage, the source download and the model.
// ---------------------------------------------------------------------------

type ModelCall = (
  params: {
    system?: string;
    prompt?: string;
    messages?: { content: string }[];
    output?: { responseFormat: Promise<{ type: string; schema?: unknown }> };
  },
  stage: string,
) => Promise<{ text: string; finishReason: string; totalUsage?: unknown }>;

const MOCKED = [
  '@/lib/ai/llm',
  '@/lib/ai/providers',
  '@/lib/server/resolve-model',
  '@/lib/server/usage-storage',
  '@/lib/server/teaching-package/content-resource',
];

let db: PGlite;
let pool: PGlitePool;
let storage: string;
let browser: Browser;
const llm = vi.fn<ModelCall>();
/** The two model jobs, by subject route and, without one, by the general route. */
const PLANNER = ['scene-outlines-stream', 'generate-classroom'];
const WRITER = ['scene-actions', 'generate-classroom-scene'];
const tx = () => pool as unknown as ConnectableQueryable;

beforeAll(async () => {
  vi.resetModules();
  storage = mkdtempSync(join(tmpdir(), 'wb-board-player-'));
  vi.stubEnv('DATABASE_URL', `postgres://tp-board-player-${randomUUID()}`);
  vi.doMock('@/lib/ai/llm', async (original) => ({
    ...(await original<typeof import('@/lib/ai/llm')>()),
    callLLM: llm,
    streamLLM: (params: Parameters<ModelCall>[0], stage: string) => streamReply(llm(params, stage)),
  }));
  vi.doMock('@/lib/ai/providers', async (original) => ({
    ...(await original<typeof import('@/lib/ai/providers')>()),
    isProviderKeyRequired: () => false,
  }));
  vi.doMock('@/lib/server/resolve-model', async () => {
    const { getModelInfo, parseModelString } = await import('@/lib/ai/providers');
    return {
      resolveModel: async ({ modelString = 'openai:gpt-6-luna' }: { modelString?: string }) => {
        const { providerId, modelId } = parseModelString(modelString);
        return {
          model: { provider: providerId, modelId, modelString },
          modelInfo: getModelInfo(providerId, modelId) ?? {},
          modelString,
          providerId,
          modelId,
          apiKey: 'fixture-only',
        };
      },
    };
  });
  vi.doMock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));
  vi.doMock('@/lib/server/teaching-package/content-resource', () => ({
    acquireContentResource: async () => ({
      text: 'نص الكتاب',
      images: [],
      normalizedImages: [],
      visionImages: [],
      visionMapping: {},
      measuredBytes: 128,
      measuredSha256: 'b'.repeat(64),
    }),
    ContentResourceAcquisitionError: class extends Error {},
    recordPdfContentSummary: (snapshot: unknown) => snapshot,
  }));
  db = new PGlite();
  await db.waitReady;
  pool = new PGlitePool(db);
  const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
  await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await db?.close();
  rmSync(storage, { recursive: true, force: true });
  for (const mocked of MOCKED) vi.doUnmock(mocked);
  vi.unstubAllEnvs();
  vi.resetModules();
});

beforeEach(() => {
  vi.stubEnv('ASSET_S3_BUCKET', '');
  vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
  vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
  // The defaults of a deployment: the newest mathematics profile, and no board capability.
  vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');
  vi.stubEnv('WHITEBOARD_BOARD_CAPABILITY', '');
  vi.stubEnv('TEACHING_SUBJECT_ROUTING', '');
  pool.refuse = null;
});
const turn = (value: 'on' | 'off') =>
  vi.stubEnv('WHITEBOARD_BOARD_CAPABILITY', value === 'on' ? 'board-links-1' : '');

// ---------------------------------------------------------------------------
// One lesson: its flow, its wire request, the saved reply, and its attempt.
// ---------------------------------------------------------------------------

/** The flow of a lesson as Kafuo sends it. A case can give it another subject's text. */
function flowOf(
  subject: string,
  stages = [OPENER, STAGE],
  text = FLOW_TEXT[subject] ?? 'Explain the idea of the lesson.',
): TeachingFlowEntry[] {
  const own = pinnedSkill(subject);
  return stages.map((stage) => {
    const policy = V8_POLICIES[stage]!;
    if (stage !== STAGE)
      return {
        stage,
        instructions: STRUCTURAL_TEXT[stage]!,
        scenePolicy: {
          sceneTypes: ['slide'],
          contentRoles: ['orientation'],
          cardinality: 'exactly_one',
        },
        skillPolicy: policy,
      };
    return {
      stage,
      instructions: text,
      scenePolicy: {
        sceneTypes: ['slide'],
        contentRoles: ['explanation', 'worked_example'],
        cardinality: 'one_or_more',
      },
      skillPolicy: own
        ? {
            ...policy,
            allowed: [...policy.allowed, own],
            required: [{ role: 'primary', scope: 'every_instructional_scene', skill: own }],
          }
        : policy,
    };
  });
}

/** The wire request of one lesson, parsed and built as the generate route does. */
async function wire(subject: string, itemId: string, flow: TeachingFlowEntry[]) {
  const { buildKafuoStartRequest, parseKafuoGenerationRequest, TEACHING_SKILLS_CONTRACT_V1 } =
    await import('@/lib/server/teaching-package/kafuo-request');
  const language = subject === 'ENGLISH' ? 'en' : 'ar';
  const { request, aggregate } = parseKafuoGenerationRequest({
    requestId: `board-${randomUUID()}`,
    tenantContext: { tenantId: 'tenant-board' },
    actorRef: 'actor-1',
    learningItem: {
      type: 'lesson',
      id: itemId,
      title: 'Lesson',
      unit: { id: 'u-1', title: 'Unit' },
      curriculum: { id: 'c-1', name: 'Curriculum' },
      curriculumVersion: { id: 'cv-1', versionLabel: '2026-A' },
      subjectOffering: {
        id: '10',
        name: subject,
        code: subject,
        nameAr: subject,
        nameEn: subject,
        academicLanguage: language,
      },
      language,
    },
    learningObjectives: [{ objectiveRef: 'o1', snapshot: { statement: 's' } }],
    teachingModel: { ...teachingModel, flow },
    teachingSkills: TEACHING_SKILLS_CONTRACT_V1,
    contentResource: {
      id: 'cs-1',
      url: 'https://r2.example.test/lesson.pdf?sig=abc',
      mimeType: 'application/pdf',
    },
    generation: {},
    teachingMode: 'whiteboard',
  });
  return buildKafuoStartRequest(request, aggregate);
}

const systemOf = ({ system, messages }: Parameters<ModelCall>[0]) =>
  system ?? messages![0]!.content;
/** All the model reads, in either form of a call: with a prompt or with messages. */
const requestOf = ({ system, prompt, messages }: Parameters<ModelCall>[0]) =>
  [system, prompt, ...(messages ?? []).map(({ content }) => content)].filter(Boolean).join('\n');
const episodeOf = (request: string) =>
  /(?:Episode ID: |"episodeId":")(welcome|parts|idea)\b/.exec(request)![1]!;

/** The same line as the linked board, the board of before or the coordinate board writes it. */
function inFormOf(system: string, op: Record<string, unknown>, i: number) {
  if (system.includes(boardLinksPrompt().systemSections.placement)) return op;
  const { place, role } = op;
  const rest = { ...op };
  for (const key of ['from', 'place', 'role']) delete rest[key];
  return system.includes('"place"')
    ? { ...rest, place, role }
    : { ...rest, x: 1200, y: 120 + 120 * i, size: 40, anchor: 'middle' };
}

interface Plan {
  /** The role of the subject's own scene. */
  role?: string;
  /** The place in the flow the reply claims for each stage. */
  placed?: (index: number) => number;
}
/**
 * The model: one episode for each stage of the flow, and a board in the form its own request
 * asks for. The reply names no Skill, as the planner is told, so the engine gives each scene its own.
 */
function answer(
  subject: string,
  flow: TeachingFlowEntry[],
  {
    role = subject === 'MATH' ? 'worked_example' : 'explanation',
    placed = (index) => index,
  }: Plan = {},
) {
  const english = subject === 'ENGLISH';
  const titles: Record<string, string> = english
    ? { welcome: 'Welcome', parts: 'Our plan', idea: 'The idea' }
    : { welcome: 'أهلا بكم', parts: 'خطة اليوم', idea: 'فكرة الدرس' };
  const outlines = flow.map(({ stage }, index) => {
    const id = EPISODES[stage]!;
    const title = titles[id]!;
    return {
      id,
      type: 'whiteboard-episode',
      order: index + 1,
      title,
      description: title,
      keyPoints: [title],
      teachingRole: stage === STAGE ? role : 'orientation',
      teachingStage: { key: stage, flowIndex: placed(index) },
      narrationBeats: [title],
      boardNeeds: [title],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    };
  });
  llm.mockReset();
  llm.mockImplementation(async (params, stage) => {
    const done = (value: unknown) => ({
      text: JSON.stringify(value),
      finishReason: 'stop',
      totalUsage: {},
    });
    if (PLANNER.includes(stage))
      return done({ courseTitle: titles.idea, languageDirective: '', outlines });
    if (!WRITER.includes(stage)) throw new Error('Unexpected model call ' + stage);
    const episodeId = episodeOf(requestOf(params));
    const ops =
      episodeId === EPISODE
        ? BOARDS[subject]!
        : [line(episodeId + '-line', english ? 'Good morning' : 'صباح الخير')];
    const board = reply(ops.map((op, i) => inFormOf(systemOf(params), op, i)));
    Object.assign(board.program, {
      episodeId,
      title: titles[episodeId],
      lang: english ? 'en' : 'ar',
    });
    return done(board);
  });
}

/** What the model was asked so far, in the order of the lesson's episodes. */
async function asked() {
  const of = (stages: string[]) => llm.mock.calls.filter(([, stage]) => stages.includes(stage));
  const boards: Record<string, { text: string; schema: unknown }> = {};
  for (const [params] of of(WRITER)) {
    const text = requestOf(params);
    boards[episodeOf(text)] = { text, schema: (await params.output?.responseFormat)?.schema };
  }
  return {
    plan: of(PLANNER).map(([params]) => requestOf(params)),
    boards,
    paid: of(WRITER).length,
  };
}

/** Admits one attempt of the lesson and runs it to its end. */
async function generate(
  subject: string,
  itemId: string,
  flow: TeachingFlowEntry[],
  resumeFailedAttemptId?: string,
) {
  const generation = await import('@/lib/server/teaching-package/generation');
  const runner = await import('@/lib/server/teaching-package/generation-runner');
  const { start, kafuo } = await wire(subject, itemId, flow);
  const { attempt, execution } = await generation.startGenerationAttempt(tx(), {
    ...start,
    ...(resumeFailedAttemptId && { resumeFailedAttemptId }),
  });
  await runner.runGenerationAttempt(attempt.id, execution, kafuo);
  const { rows } = await db.query<{
    id: string;
    status: string;
    error_code: string | null;
    error: string | null;
    version_id: string | null;
    capability: string | null;
    flow: unknown;
  }>(
    `SELECT id, status, error_code, error, version_id,
            input_snapshot->>'whiteboardBoardCapability' AS capability,
            input_snapshot->'teachingFlow' AS flow
       FROM teaching_package_generation_attempts WHERE id = $1`,
    [attempt.id],
  );
  return rows[0]!;
}

interface Stored {
  scenes: AppScene[];
  stageId: string;
  versionId: string;
}

async function read(versionId: string): Promise<Stored> {
  const { readVersion } = await import('@/lib/persistence/teaching-package');
  const { readStageScenesOn } =
    await import('@/lib/server/teaching-package/package-review-freshness');
  const version = await readVersion(pool as never, versionId, { tenantId: 'tenant-board' });
  const stageId = version!.currentStageId;
  const scenes = await readStageScenesOn(pool as never, stageId);
  return { scenes: [...scenes].sort((a, b) => a.order - b.order), stageId, versionId };
}

const PAGE = 'https://player.example.test/';

/**
 * Opens the stored lesson as a student does: the page its own scenes select, what the learner
 * projection gives to a client with that page, and the origin of the second line.
 */
async function open(versionId: string) {
  const stored = await read(versionId);
  const { scenes } = stored;
  const { html } = await whiteboardRuntimeDocumentForScenes(scenes);
  const accepted = await whiteboardEvidenceRuntimeHash(scenes);
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  try {
    await page.route('**/*', (route) =>
      route.request().url() === PAGE
        ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
        : route.abort(),
    );
    // The digest of the bytes the browser received, not of what the server says it sent.
    const loaded = sha256(await (await page.goto(PAGE))!.body());
    const delivered = deliver(stored, accepted, client(loaded));
    const { content } = scenes.at(-1)!;
    if (content.type !== 'whiteboard-episode') throw new Error('not a board');
    const spoken = content.program.steps.flatMap((step) => step.sentences);
    const timing = episodeSentenceTimeMap(content, [
      {
        durationMs: spoken.length * 2000,
        segments: spoken.map(({ id }, i) => ({
          startMs: i * 2000,
          endMs: i * 2000 + 2000,
          sentenceIds: [id],
        })),
      },
    ])!;
    const { timeline } = buildWhiteboardEpisodeTimeline(content, timing);
    const posted = (messages: WhiteboardHostMessage[]) =>
      page.evaluate(async (all) => {
        const host = window as unknown as {
          __kafuoWhiteboardReceive: (message: unknown) => Promise<void>;
          KafuoWhiteboard: { postMessage: (text: string) => void };
        };
        const heard: { kind: string; [key: string]: unknown }[] = [];
        host.KafuoWhiteboard = { postMessage: (text) => void heard.push(JSON.parse(text)) };
        for (const message of all) await host.__kafuoWhiteboardReceive(message);
        return heard;
      }, messages);
    const episodes = scenes.map(({ id }, i) => {
      const program = delivered.get(id)!;
      return {
        episodeId: program.episodeId,
        program,
        ...(i === scenes.length - 1 && { timeline }),
      };
    });
    const heardLoading = await posted([
      whiteboardHostMessage('load', { episodes: episodes as never }),
      whiteboardHostMessage('motion', { reduced: true }),
      ...spoken.map(({ id }, i) =>
        whiteboardHostMessage('sentence', {
          episodeId: EPISODE,
          sentenceId: id,
          episodeTimeMs: 2000 * i + 1999,
        }),
      ),
    ]);
    expect(heardLoading.filter(({ kind }) => kind === 'error')).toEqual([]);
    // Both lines stand on the student's page.
    for (const id of ['first', 'second'])
      expect(await page.locator(`#layer [data-id="${id}"]`).count()).toBeGreaterThan(0);
    const heard = await posted([
      whiteboardHostMessage('trace', {
        requestId: 'r',
        episodeId: EPISODE,
        action: 'select',
        id: 'second',
        version: 1,
      }),
    ]);
    const traced = heard.find(({ kind }) => kind === 'traced') as
      | { selection?: { id: string; sources: { id: string; live: boolean }[] } }
      | undefined;
    const chosen = traced?.selection;
    return {
      stored,
      accepted,
      loaded,
      shown: {
        links: episodes.at(-1)!.program.boardLinks,
        origin: chosen
          ? { id: chosen.id, from: chosen.sources.filter((s) => s.live).map((s) => s.id) }
          : null,
      },
    };
  } finally {
    await page.close();
  }
}

/** What a student gets of a new lesson, from the switch as it stands. */
async function lesson(subject: string, flow = flowOf(subject), plan?: Plan) {
  answer(subject, flow, plan);
  const row = await generate(subject, `li-${randomUUID()}`, flow);
  const { status, capability, error } = row;
  if (!row.version_id) throw new Error(`${subject}: ${status} ${row.error_code} ${error}`);
  const opened = await open(row.version_id);
  return { ...opened, row, ...(await asked()), seen: { capability, status, ...opened.shown } };
}

/** The lesson of a subject with the switch on, written once for all the cases that read it. */
const written = new Map<string, ReturnType<typeof lesson>>();
function linked(subject: string) {
  if (!written.has(subject)) {
    turn('on');
    written.set(subject, lesson(subject));
  }
  return written.get(subject)!;
}
/** A lesson of one stage with the switch off: the board, and the page, of before. */
const unlinked = new Map<string, ReturnType<typeof lesson>>();
function plain(subject: string) {
  if (!unlinked.has(subject)) {
    turn('off');
    unlinked.set(subject, lesson(subject, flowOf(subject, [STAGE])));
  }
  return unlinked.get(subject)!;
}

/** The worker loses its storage after the boards were written, and the lesson is resumed. */
async function restored(subject: string, flow = flowOf(subject)) {
  answer(subject, flow);
  const item = `li-${randomUUID()}`;
  pool.refuse = /INTO document_scenes/;
  const failed = await generate(subject, item, flow);
  expect(failed.status).toBe('failed');
  const before = await asked();
  pool.refuse = null;
  // The switch is off by now. The attempt goes on as it was admitted.
  turn('off');
  const resumed = await generate(subject, item, flow, failed.id);
  const { status, capability, version_id } = resumed;
  const opened = await open(version_id!);
  return {
    ...opened,
    ...before,
    failed,
    resumed,
    again: (await asked()).paid - before.paid,
    seen: { capability, status, ...opened.shown },
  };
}

/** Whole lessons, each with its own browsers: seconds on a free machine, far more on a busy one. */
const LIMIT = 120_000;

describe('from the switch to the loaded player', () => {
  it.each(ROUTED)(
    '%s: a new lesson shows where a line came from, and only with the switch on',
    async (subject) => {
      const { seen, paid, boards } = await linked(subject);
      expect(seen).toEqual(LINKED);
      // One reply for the structural scene and one for the subject's own.
      expect(paid).toBe(2);
      // Each request carried the approved strict schema, whole.
      expect(boards.welcome!.schema).toEqual(approvedSchema);
      expect(boards.idea!.schema).toEqual(approvedSchema);
      const before = await plain(subject);
      expect(before.seen).toEqual(PLAIN);
      expect(before.paid).toBe(1);
    },
    LIMIT,
  );

  it.each(ROUTED)(
    "%s: its Writer reads the subject's approved text, and no other subject's",
    async (subject) => {
      const { plan, boards } = await linked(subject);
      expectOwnText(subject, boards.idea!.text);
      // The planner reads the approved text whole, so it is the wire's text that went in.
      expect(plan).toHaveLength(1);
      expect(plan[0]).toContain(FLOW_TEXT[subject]);
      // Each scene is written from its own stage. The opener holds nothing of any subject.
      expect(boards.welcome!.text).toContain(STRUCTURAL_TEXT[OPENER]);
      expect(boards.idea!.text).not.toContain(STRUCTURAL_TEXT[OPENER]);
      expect(
        ROUTED.flatMap((any) => sentences(approvedText(any))).filter((sentence) =>
          boards.welcome!.text.includes(sentence),
        ),
      ).toEqual([]);
    },
    LIMIT,
  );

  it.each(ROUTED)(
    '%s: its scenes keep the stage, the place and the Skill the request gave them',
    async (subject) => {
      const { row, stored } = await linked(subject);
      expectOwnFlow(subject, stored.scenes);
      expect(row.flow).toEqual(flowOf(subject));
    },
    LIMIT,
  );

  it.each(ROUTED)(
    '%s: only a client with the page of this lesson gets its boards',
    async (subject) => {
      const { stored, accepted, loaded } = await linked(subject);
      // The other digest is a real one: the page this subject had with the switch off.
      expectOwnPlayer(stored, accepted, loaded, (await plain(subject)).loaded);
    },
    LIMIT,
  );

  it.each(ROUTED)(
    '%s: a resumed lesson keeps its text, flow and page, and pays for no second reply',
    async (subject) => {
      turn('on');
      const { seen, paid, again, boards, failed, resumed, stored, accepted, loaded } =
        await restored(subject);
      expect({ seen, paid, again }).toEqual({ seen: LINKED, paid: 2, again: 0 });
      // A saved reply is used again only for the same request, letter for letter.
      expectOwnText(subject, boards.idea!.text);
      for (const { flow, capability } of [failed, resumed])
        expect({ flow, capability }).toEqual({
          flow: flowOf(subject),
          capability: 'board-links-1',
        });
      expectOwnFlow(subject, stored.scenes);
      expectOwnPlayer(stored, accepted, loaded, (await plain(subject)).loaded);
      expect(loaded).toBe((await linked(subject)).loaded);
    },
    LIMIT,
  );

  // The other role of a mathematics scene. Its Writer reads the reviewed rules of the profile
  // in place of the wire's text, so what can be told here is that no other subject's is there.
  it(
    'MATH: an explanation gets the same board, and no other subject’s text',
    async () => {
      turn('on');
      const flow = flowOf('MATH');
      const { seen, boards, plan, stored } = await lesson('MATH', flow, { role: 'explanation' });
      expect(seen).toEqual(LINKED);
      expect(plan[0]).toContain(FLOW_TEXT.MATH);
      expectNoOtherText('MATH', boards.idea!.text);
      expectOwnFlow('MATH', stored.scenes);
    },
    LIMIT,
  );

  // What is stored is held against the request, so a wrong place in the reply cannot hide in it.
  it(
    'ENGLISH: a plan reply with a wrong place does not move the scene',
    async () => {
      turn('on');
      const { seen, stored } = await lesson('ENGLISH', flowOf('ENGLISH'), { placed: () => 0 });
      expect(seen).toEqual(LINKED);
      expectOwnFlow('ENGLISH', stored.scenes);
    },
    LIMIT,
  );
});

describe('the checks above fail for a lesson that is not right', () => {
  it(
    'for a Writer that read the text of any other subject',
    async () => {
      for (const subject of ROUTED)
        for (const other of ROUTED.filter((name) => name !== subject)) {
          const { text } = (await linked(other)).boards.idea!;
          expect(() => expectOwnText(subject, text), `${subject} with ${other}`).toThrow(
            `the Writer did not read the text of ${subject}`,
          );
          // The reverse: its own text is there, and one sentence of the other one with it.
          const own = (await linked(subject)).boards.idea!.text;
          const strange = foreign(subject).find((sentence) => text.includes(sentence))!;
          expect(() => expectOwnText(subject, own + strange), `${subject} and ${other}`).toThrow(
            `the Writer of ${subject} read another subject's text`,
          );
        }
    },
    LIMIT,
  );

  it(
    'for a request that carried the text of another subject under its own name',
    async () => {
      turn('on');
      const flow = flowOf('PHYSICS', [OPENER, STAGE], FLOW_TEXT.ARABIC);
      const { seen, boards, plan, row } = await lesson('PHYSICS', flow);
      // The lesson itself is made, and its player is right. Only the text tells.
      expect(seen).toEqual(LINKED);
      expect(() => expectOwnText('PHYSICS', boards.idea!.text)).toThrow(
        'the Writer did not read the text of PHYSICS',
      );
      expect(plan[0]).not.toContain(FLOW_TEXT.PHYSICS);
      expect(row.flow).not.toEqual(flowOf('PHYSICS'));
    },
    LIMIT,
  );

  it(
    'for a scene at another place of the flow',
    async () => {
      turn('on');
      const { seen, stored } = await lesson('BIOLOGY', flowOf('BIOLOGY', [OPENER, MAP, STAGE]));
      expect(seen).toEqual(LINKED);
      // Without the scene in between, the number of the place is all that is different.
      const scenes = stored.scenes.filter(({ outlineId }) => outlineId !== 'parts');
      expect(positions(scenes).at(-1)!.stage).toEqual({ key: STAGE, flowIndex: 2 });
      expect(() => expectOwnFlow('BIOLOGY', scenes)).toThrow(
        'the scenes of BIOLOGY left their place in the flow',
      );
    },
    LIMIT,
  );

  it(
    'for a digest that the server and the client agree on, of a page that is not loaded',
    async () => {
      const { stored, accepted, loaded } = await linked('CHEMISTRY');
      const wrong = (await plain('CHEMISTRY')).loaded;
      // The two of them agree, so the boards are delivered. Only the page tells.
      expect(deliver(stored, wrong, client(wrong)).size).toBe(2);
      expect(() => expectOwnPlayer(stored, wrong, loaded, wrong)).toThrow(
        'the accepted digest is not the digest of the loaded page',
      );
      expect(() => expectOwnPlayer(stored, accepted, wrong, loaded)).toThrow(
        'the accepted digest is not the digest of the loaded page',
      );
    },
    LIMIT,
  );
});

// Controls. These subjects are outside the routed seven: no approved text, one stage only.
describe('control: a subject without a model route', () => {
  it.each(UNROUTED)('%s: no lesson of it is written at all', async (subject) => {
    const flow = flowOf(subject, [STAGE]);
    answer(subject, flow);
    for (const value of ['off', 'on'] as const) {
      turn(value);
      expect(await generate(subject, `li-${randomUUID()}`, flow)).toMatchObject({
        status: 'failed',
        error_code: 'SUBJECT_ROUTE_UNAVAILABLE',
      });
    }
    expect(llm).not.toHaveBeenCalled();
  });

  it.each(UNROUTED)(
    '%s: the same board once its model is not chosen by subject',
    async (subject) => {
      vi.stubEnv('TEACHING_SUBJECT_ROUTING', 'off');
      const flow = flowOf(subject, [STAGE]);
      turn('on');
      expect((await lesson(subject, flow)).seen).toEqual(LINKED);
      turn('off');
      expect((await lesson(subject, flow)).seen).toEqual(PLAIN);
      turn('on');
      const { paid, again, seen } = await restored(subject, flow);
      expect({ paid, again, seen }).toEqual({ paid: 1, again: 0, seen: LINKED });
    },
    LIMIT,
  );
});
