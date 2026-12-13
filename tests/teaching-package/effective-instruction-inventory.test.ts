/**
 * Global Teaching Performance DG2-WP1 T1 + T5: the effective-instruction inventory and the
 * prompt-equality guard for every pinned Teaching Model version.
 *
 * Check mode (default): every prompt the Teaching Engine builds today for g5.v1–g5.v14 ×
 * the routed subjects × each recipient, plus the version-independent recipients (Pi, the
 * Free Chat tutor, Stage Help, the plan reviewer, the default agents), must equal the
 * committed snapshot byte for byte (SHA-256 per cell, and the stored text for a readable
 * diff), with no cell missing and no cell added. Later `g5.v16` work must keep this green.
 *
 * Scoped generator mode (the normal way to add or change a version's cells):
 * `GTP_WRITE_EFFECTIVE_INSTRUCTIONS=g5.v15` (comma-separated versions) writes or replaces
 * ONLY the cells of those versions. Every other committed cell is still checked, and the
 * run refuses to write if any of them drifted. This is the DG2 step-0 path (add g5.v15 on
 * the landed tree, prep doc §1.5) and the path for every g5.v16 checkpoint (C0…C5).
 *
 * Full generator mode: `GTP_WRITE_EFFECTIVE_INSTRUCTIONS=1` rewrites every cell from the
 * current code, pinned versions included. It is NOT the step-0 or checkpoint path; only on
 * purpose, and never to make a pinned-version change pass.
 *
 * Diagnosis: `GTP_DEBUG_DIR=<dir>` writes the last mismatching cell (`now.txt`, `then.txt`)
 * and the T2 conflict-location report (`conflict-locations.md`) into `<dir>`. Run the whole
 * file: the closing check fails a run that skipped any committed cell.
 *
 * How the prompts are produced is described in `effective-instructions/inventory.ts`.
 * The package's prompt builders are loaded from `packages/@openmaic/generation/src` (the
 * committed source), never from its built `dist`, which can be stale (run log R-132).
 */
import { writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '@/lib/orchestration/registry/types';
import type { StatelessChatRequest } from '@/lib/types/chat';

import {
  fixtureOutlines,
  SHARED_MATRIX,
  SOURCE_TEXT,
  UNIT,
  ungovernedOutlines,
  type FixtureOutlineSpec,
} from './effective-instructions/fixture-lesson';
import {
  buildSnapshot,
  cellText,
  generationInputFor,
  oneSlideChecks,
  readSnapshot,
  recipientOf,
  sha256,
  versionProfile,
  writeSnapshot,
  type InventorySnapshot,
  type VersionProfile,
} from './effective-instructions/inventory';

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  callLLM: vi.fn(),
  outline: { calls: [] as Array<{ system: string; user: string }>, plan: [] as unknown[] },
  readAttemptById: vi.fn(),
  runReviewerCall: vi.fn(),
  ids: { next: 0 },
  nanoidModule: () => {
    const nanoid = (size = 21) => {
      mocks.ids.next += 1;
      return `i${String(mocks.ids.next).padStart(size - 1, '0')}`.slice(0, size);
    };
    return { nanoid, customAlphabet: () => nanoid };
  },
}));

// Generated element and action ids appear in later prompts (the narration reads the
// canvas): a counter replaces the random ids, reset for every cell, so a cell's text is a
// function of the code alone. The package resolves its own `nanoid` copy, so both are mocked.
vi.mock('nanoid', () => mocks.nanoidModule());
vi.mock('@/packages/@openmaic/generation/node_modules/nanoid', () => mocks.nanoidModule());

vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));
vi.mock('@/lib/ai/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/llm')>()),
  callLLM: mocks.callLLM,
}));
// Every importer of `@openmaic/generation` (the app's `lib/` included) gets the committed
// source. Only the planner's model call is replaced: the planner prompt is rendered by the
// real `buildOutlinePrompt` from the exact arguments `generateClassroom` passed, and the
// fixture plan is returned as the planner's answer.
vi.mock('@openmaic/generation', async () => {
  const src = await import('@/packages/@openmaic/generation/src/index');
  return {
    ...src,
    generateSceneOutlinesFromRequirements: async (
      requirements: Parameters<typeof src.buildOutlinePrompt>[0],
      pdfText: string | undefined,
      pdfImages: unknown,
      _aiCall: unknown,
      options: Record<string, unknown>,
    ) => {
      const { logger: _logger, ...context } = options;
      mocks.outline.calls.push(
        src.buildOutlinePrompt(requirements, { ...context, pdfText, pdfImages } as never),
      );
      return {
        success: true,
        data: {
          languageDirective: 'Teach in Arabic.',
          outlines: structuredClone(mocks.outline.plan),
        },
      };
    },
    withGenerationRetry: <T>(
      operation: (attempt: number) => Promise<T>,
      options: Parameters<typeof src.withGenerationRetry>[1],
    ) => src.withGenerationRetry(operation, { ...options, baseDelayMs: 1, maxDelayMs: 1 }),
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
// The reviewer's database reads and its model call (the selection logic itself is real).
vi.mock('@/lib/persistence/teaching-package', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/teaching-package')>()),
  readAttemptById: mocks.readAttemptById,
  readContentUnitsForAttempt: async () => [],
}));
vi.mock('@/lib/server/teaching-model/reviewer-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-model/reviewer-call')>()),
  runReviewerCall: mocks.runReviewerCall,
}));

const WRITE_ENV = process.env.GTP_WRITE_EFFECTIVE_INSTRUCTIONS?.trim() ?? '';
/** Full rewrite (`=1`): no committed cell is checked. */
const WRITE_ALL = WRITE_ENV === '1';
/** Scoped write (`=g5.v15,…`): only these versions' cells are written; the rest are checked. */
const WRITE_SCOPE: ReadonlySet<string> = new Set(
  WRITE_ALL || WRITE_ENV === ''
    ? []
    : WRITE_ENV.split(',')
        .map((version) => version.trim())
        .filter(Boolean),
);
/** A cell key's version is its second segment (`gen/<version>/…`, `reviewer/<version>/…`). */
const inWriteScope = (key: string): boolean =>
  WRITE_ALL || WRITE_SCOPE.has(key.split('/')[1] ?? '');
const VERSIONS = SHARED_MATRIX.versions;
const SUBJECTS = SHARED_MATRIX.subjects;

/** Every cell this run produced. */
const produced = new Map<string, string>();
const profiles: Record<string, VersionProfile> = {};
let committed: InventorySnapshot | null = null;
/** Set by any failed cell check, so a scoped write never lands on top of a red run. */
let checkFailed = false;

function snapshot(): InventorySnapshot {
  committed ??= readSnapshot();
  return committed;
}

function record(key: string, text: string): void {
  if (produced.has(key) && produced.get(key) !== text) {
    throw new Error(`cell ${key} produced twice with different text`);
  }
  produced.set(key, text);
}

/**
 * Check one group of cells (`prefix/…`) against the committed snapshot; cells in a scoped
 * write's versions are the ones being written, so they are left out.
 */
function expectCellsEqual(prefix: string): void {
  if (WRITE_ALL) return;
  const stored = snapshot();
  const checked = (key: string) => key.startsWith(`${prefix}/`) && !inWriteScope(key);
  const mine = [...produced.keys()].filter(checked).sort();
  const theirs = Object.keys(stored.manifest.cells).filter(checked).sort();
  if (mine.join('\n') !== theirs.join('\n')) checkFailed = true;
  expect(mine, `cells under ${prefix}`).toEqual(theirs);
  for (const key of mine) {
    const text = produced.get(key)!;
    if (text !== cellText(stored, key) || sha256(text) !== stored.manifest.cells[key]?.sha256) {
      checkFailed = true;
    }
    if (text !== cellText(stored, key) && process.env.GTP_DEBUG_DIR) {
      writeFileSync(`${process.env.GTP_DEBUG_DIR}/now.txt`, text);
      writeFileSync(`${process.env.GTP_DEBUG_DIR}/then.txt`, cellText(stored, key) ?? '');
    }
    // The readable diff first, then the byte-exact hash.
    expect(text, key).toBe(cellText(stored, key));
    expect(sha256(text), key).toBe(stored.manifest.cells[key]!.sha256);
  }
}

// ── Generation recipients (planner, writers, narration) ──────────────────────

const SAUDI_SPEECH = 'طيب، الحين نشوف هذي النقطة مع بعض.';
const MSA_SPEECH = 'ننظر الآن إلى هذه الفكرة معًا.';
const CONTENT = JSON.stringify({
  elements: [
    { type: 'text', content: '<p>محتوى</p>', left: 100, top: 100, width: 600, height: 60 },
  ],
  remark: '',
});
const QUIZ = JSON.stringify([
  {
    id: 'q1',
    type: 'single',
    question: 'ما التغير؟',
    options: [
      { value: 'A', label: '٥' },
      { value: 'B', label: '٧' },
    ],
    answer: ['A'],
  },
]);
const ASSISTANCE = JSON.stringify({
  hint: 'ابدأ بالقيمة النهائية.',
  help: 'اطرح القيمة الابتدائية من النهائية.',
  explanation: 'التغير يساوي النهائية ناقص الابتدائية.',
});

const TITLE_LINE = /^(?:Title|Slide title|- \*\*Title\*\*): (.+)$/m;

interface Captured {
  recipient: string;
  role: string | null;
  system: string;
  user: string;
}

function messageText(request: { messages: Array<{ role: string; content: unknown }> }) {
  return (role: string): string => {
    const content = request.messages.find((m) => m.role === role)?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .map((part: { type?: string; text?: string }) =>
        part.type === 'text' ? (part.text ?? '') : '',
      )
      .join('');
  };
}

async function captureGeneration(
  input: Record<string, unknown>,
  plan: FixtureOutlineSpec[],
  speech: string,
): Promise<Captured[]> {
  const captured: Captured[] = [];
  const roleByTitle = new Map(plan.map((spec) => [String(spec.outline.title), spec.role]));
  mocks.ids.next = 0;
  // One scene at a time, so the ids are handed out in plan order.
  vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '1');
  mocks.outline.calls = [];
  mocks.outline.plan = plan.map((spec) => spec.outline);
  mocks.callLLM.mockImplementation(
    async (request: { messages: Array<{ role: string; content: unknown }> }) => {
      const text = messageText(request);
      const system = text('system');
      const user = text('user');
      const recipient = recipientOf(system);
      const title = TITLE_LINE.exec(user)?.[1]?.trim() ?? '';
      captured.push({ recipient, role: roleByTitle.get(title) ?? null, system, user });
      if (recipient === 'narration' || recipient === 'quiz-narration') {
        return { text: JSON.stringify([{ type: 'text', content: speech }]) };
      }
      if (recipient === 'quiz-writer') return { text: QUIZ };
      if (recipient === 'slide-assistance') return { text: ASSISTANCE };
      return { text: CONTENT };
    },
  );
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  await generateClassroom(input as never, {
    baseUrl: '',
    persistence: {
      reserve: async (buildStage: (id: string) => unknown) => ({
        id: 'stage-inv',
        stage: buildStage('stage-inv'),
      }),
      persist: async (args: { id: string; stage: unknown; scenes: unknown }) => ({
        ...args,
        url: '',
        createdAt: '2026-12-05T00:00:00.000Z',
      }),
      release: async () => {},
    } as never,
  });
  return [
    ...mocks.outline.calls.map((call) => ({
      recipient: 'planner',
      role: null,
      system: call.system,
      user: call.user,
    })),
    ...captured,
  ];
}

/** Record the first call of each recipient × role (a re-ask's prompt is not a cell). */
function recordGeneration(prefix: string, captured: Captured[]): Record<string, number> {
  const calls: Record<string, number> = {};
  for (const call of captured) {
    const name = call.role ? `${call.recipient}/${call.role}` : call.recipient;
    calls[name] = (calls[name] ?? 0) + 1;
    if (calls[name] > 1) continue;
    record(`${prefix}/${name}/system`, call.system);
    record(`${prefix}/${name}/user`, call.user);
  }
  return calls;
}

function stubModelRoute(): void {
  mocks.resolveModel.mockResolvedValue({
    model: { id: 'language-model' },
    modelInfo: { capabilities: { vision: true } },
    modelString: 'vision-model',
    providerId: 'test',
    apiKey: '',
  });
  mocks.isProviderKeyRequired.mockReturnValue(false);
}

describe('DG2-WP1 effective-instruction inventory: generation recipients per version × subject', () => {
  for (const version of VERSIONS) {
    it(`${version}: every subject's planner, writer and narration prompts equal the snapshot`, async () => {
      stubModelRoute();
      profiles[version] = versionProfile(version);
      for (const subject of SUBJECTS) {
        const plan = fixtureOutlines(version, subject);
        const captured = await captureGeneration(
          generationInputFor(version, subject),
          plan,
          subject === 'ARABIC' ? MSA_SPEECH : SAUDI_SPEECH,
        );
        const calls = recordGeneration(`gen/${version}/${subject}`, captured);
        // Completeness: one planner call, and every planned scene reached its writer and its
        // narration with no re-ask, so no recipient was silently skipped or corrected.
        expect(calls.planner, `${version}/${subject} planner`).toBe(1);
        for (const spec of plan) {
          const writer = spec.role === 'quiz' ? 'quiz-writer' : 'slide-writer';
          const narration = spec.role === 'quiz' ? 'quiz-narration' : 'narration';
          expect(
            calls[`${writer}/${spec.role}`],
            `${version}/${subject} ${writer}/${spec.role}`,
          ).toBe(1);
          expect(
            calls[`${narration}/${spec.role}`],
            `${version}/${subject} ${narration}/${spec.role}`,
          ).toBe(1);
        }
        expect(
          Object.keys(calls).filter((name) => name.startsWith('other:')),
          `${version}/${subject} unclassified prompts`,
        ).toEqual([]);
      }
      expectCellsEqual(`gen/${version}`);
    }, 300_000);
  }

  it('the fixture reaches each version switch: its marker text appears exactly from its first version', () => {
    const cell = (version: string, subject: string, name: string) =>
      `${produced.get(`gen/${version}/${subject}/${name}/system`) ?? ''}\n${
        produced.get(`gen/${version}/${subject}/${name}/user`) ?? ''
      }`;
    const markers: Array<[string, string, string, string, string]> = [
      // [switch, first version, subject, recipient/role, marker text]
      [
        'subjectSkill',
        'g5.v9',
        'MATH',
        'narration/explanation-definition',
        'mathematics-academic-teaching',
      ],
      [
        'learnerFirst',
        'g5.v10',
        'MATH',
        'narration/explanation-definition',
        'Refer to what is on screen with the same names',
      ],
      [
        'bookPartPlacement',
        'g5.v12',
        'PHYSICS',
        'slide-writer/orientation',
        'Open the lesson the way a teacher does',
      ],
      [
        'lessonBudget (MATH one-slide checks)',
        'g5.v13',
        'MATH',
        'narration/check-understanding',
        'One-slide check narration (g5.v13 MATH)',
      ],
    ];
    for (const [name, first, subject, recipient, marker] of markers) {
      const firstIndex = VERSIONS.indexOf(first);
      for (const [index, version] of VERSIONS.entries()) {
        expect(cell(version, subject, recipient).includes(marker), `${name} on ${version}`).toBe(
          index >= firstIndex,
        );
      }
    }
    // The MATH-only rule never reaches another subject.
    expect(cell('g5.v14', 'PHYSICS', 'narration/check-understanding')).not.toContain(
      'One-slide check narration',
    );
  });

  it('ungoverned (non-Kafuo) generation equals the snapshot', async () => {
    stubModelRoute();
    const captured = await captureGeneration(
      { requirement: 'درس عن التغير بين قيمتين', pdfContent: { text: SOURCE_TEXT, images: [] } },
      ungovernedOutlines(),
      SAUDI_SPEECH,
    );
    const calls = recordGeneration('gen/ungoverned/none', captured);
    expect(calls.planner).toBe(1);
    expectCellsEqual('gen/ungoverned');
  }, 120_000);
});

// ── Reviewer, trim, repair (version-selected builders) ───────────────────────

const REVIEW_SLIDES = [
  {
    id: 'scene-1',
    order: 1,
    title: 'مشهد-3',
    sceneType: 'slide',
    contentRole: 'explanation',
    citedUnitIds: [UNIT.keyConcept],
    visibleText: 'التغير = النهائية - الابتدائية',
    narration: SAUDI_SPEECH,
    visuals: ['رسم يوضح القيمتين'],
    bankQuiz: false,
  },
  {
    id: 'scene-2',
    order: 2,
    title: 'مشهد-9',
    sceneType: 'quiz',
    contentRole: null,
    citedUnitIds: [UNIT.keyConcept],
    visibleText: '',
    narration: SAUDI_SPEECH,
    questions: [
      {
        question: 'ما التغير؟',
        options: [
          { value: 'A', label: '٥' },
          { value: 'B', label: '٧' },
        ],
        answer: ['A'],
      },
    ],
    bankQuiz: false,
  },
];

describe('DG2-WP1 effective-instruction inventory: reviewer, trim and repair per version', () => {
  it('the package reviewer prompt each version selects equals the snapshot', async () => {
    const { callPackageReviewer } = await import('@/lib/server/teaching-package/package-review');
    for (const version of VERSIONS) {
      mocks.readAttemptById.mockResolvedValue({
        id: 'attempt-inv',
        teachingModel: { key: 'g5', version },
        inputSnapshot: {},
      });
      mocks.runReviewerCall.mockImplementation(
        async (call: { system: string; stablePrompt: string; prompt: string }) => {
          record(`reviewer/${version}/system`, call.system);
          record(`reviewer/${version}/book`, call.stablePrompt);
          record(`reviewer/${version}/slides`, call.prompt);
          return {
            parsed: { findings: [] },
            provider: 'test',
            modelString: 'test',
            usage: {},
            attemptIds: [],
          };
        },
      );
      await callPackageReviewer({
        review: {
          id: 'review-inv',
          attemptId: 'attempt-inv',
          tenantId: 'inv-tenant',
          subjectCode: 'MATH',
          versionId: null,
          learningItem: { type: 'lesson', id: '9001' },
        },
        units: [{ id: UNIT.keyConcept, title: null, role: 'concept', text: 'نص الوحدة' }],
        slides: REVIEW_SLIDES,
        pool: {},
      } as never);
    }
    expectCellsEqual('reviewer');
  });

  it('the lesson-budget trim note equals the snapshot on every version that trims', async () => {
    const { runLessonBudgetNarrationTrimPass } =
      await import('@/lib/server/teaching-package/lesson-budget');
    const longSpeech = Array.from({ length: 4500 }, () => 'كلمة').join(' ');
    for (const version of VERSIONS) {
      if (!versionProfile(version).lessonBudget) continue;
      for (const subject of SUBJECTS) {
        const notes: string[] = [];
        await runLessonBudgetNarrationTrimPass({
          scenes: [
            {
              id: 'scene-trim',
              outlineId: 'inv-o3',
              order: 1,
              type: 'slide',
              title: 'مشهد-3',
              content: { type: 'slide', contentRole: 'explanation' },
              sourceContentUnitIds: [UNIT.keyConcept],
              actions: [{ type: 'speech', text: longSpeech }],
            },
          ],
          outlines: [
            {
              id: 'inv-o3',
              type: 'slide',
              title: 'مشهد-3',
              description: '',
              keyPoints: ['التغير = النهائية - الابتدائية'],
              narrationPoints: ['التغير قد يكون سالبًا'],
              order: 1,
            },
          ] as never,
          factUnits: [],
          maxExplanationMinutes: subject === 'MATH' ? 30 : 20,
          // As the runner passes it (`generation-runner.ts`, GTP DG2 C8f).
          teachingModel: { key: 'g5', version },
          regenerateNarration: async (_scene, _outline, fixNote) => {
            notes.push(fixNote);
            return null;
          },
        });
        expect(notes, `${version}/${subject} trim`).toHaveLength(1);
        record(`trim/${version}/${subject}/fix-note`, notes[0]!);
      }
    }
    expectCellsEqual('trim');
  });

  it('the book-coverage repair instructions each version selects equal the snapshot', async () => {
    const { instructionFor } = await import('@/lib/server/teaching-package/book-coverage-repair');
    const unit = (element: string, extra: Record<string, unknown> = {}) => ({
      contentUnitId: UNIT.check,
      kind: 'CHECK',
      element,
      required: true,
      pairedExampleUnitId: UNIT.example,
      ...extra,
    });
    const gaps: Record<string, unknown> = {
      'missing-solution-item': { kind: 'missing_solution', unit: unit('try_it'), itemLabel: '1A' },
      'missing-solution': { kind: 'missing_solution', unit: unit('try_it') },
      'missing-recall': {
        kind: 'missing_recall',
        unit: unit('key_concept'),
        citeUnitIds: [UNIT.keyConcept],
      },
      'missing-try-it': { kind: 'missing_try_it', unit: unit('try_it') },
      'missing-fact-group': {
        kind: 'missing_fact_group',
        unit: unit('key_concept'),
        factGroupIndex: 0,
        facts: [{ text: 'التغير = النهائية - الابتدائية' }],
      },
      'missing-example': { kind: 'missing_example', unit: unit('worked_example') },
      'missing-unit': { kind: 'missing_unit', unit: unit('key_concept') },
    };
    for (const version of VERSIONS) {
      if (!versionProfile(version).bookStructured) continue;
      for (const subject of SUBJECTS) {
        const parity = versionProfile(version).teacherParity;
        const checks = oneSlideChecks(version, subject);
        for (const [name, gap] of Object.entries(gaps)) {
          record(
            `repair/${version}/${subject}/${name}`,
            instructionFor(gap as never, parity, checks),
          );
        }
      }
    }
    expectCellsEqual('repair');
  });
});

// ── Version-independent recipients ───────────────────────────────────────────

const TUTOR_POLICY = {
  primary: { counterKind: 'proxy' as const, modelString: 'qwen:qwen3.7-flash' },
  fallback: { counterKind: 'exact' as const, modelString: 'openai:gpt-5-nano' },
};
const ACADEMIC = {
  subjectNameAr: 'الرياضيات',
  subjectNameEn: 'Mathematics',
  curriculumName: 'المنهج',
  curriculumVersionLabel: '2026',
  gradeLabel: 'الصف العاشر',
  academicLanguage: 'ar',
};

function piBody(): StatelessChatRequest {
  return {
    messages: [{ id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'ما معنى التغير؟' }] }],
    storeState: {
      stage: {
        id: 'stage-inv',
        name: 'التغير بين قيمتين',
        languageDirective: 'Server language policy (stored on the Stage).',
      },
      scenes: [],
      currentSceneId: null,
      whiteboardOpen: false,
    },
    config: { agentIds: [], sessionType: 'qa' },
    apiKey: '',
  } as unknown as StatelessChatRequest;
}

describe('DG2-WP1 effective-instruction inventory: version-independent recipients', () => {
  it('the default agents, Pi, the tutor, Stage Help, the plan reviewer and the register directives equal the snapshot', async () => {
    const { getDefaultAgents } = await import('@/lib/orchestration/registry/store');
    const pi = await import('@/lib/chat/pi/prompts');
    const tutor = await import('@/lib/server/tutor/tutor-rules');
    const { assembleTutorPrompt } = await import('@/lib/server/tutor/prompt-assembly');
    const { buildPlanReviewSystemPrompt } =
      await import('@/lib/server/teaching-package/plan-review-prompt');
    const { resolveSpeechRegisterPolicy } = await import('@/lib/server/speech/register-policy');

    const agents = getDefaultAgents();
    for (const agent of agents) {
      record(`all/agents/${agent.id}`, `${agent.name}\n${agent.role}\n${agent.persona}`);
    }
    const configs: AgentConfig[] = agents.map((agent, index) => ({
      ...agent,
      persona: agent.persona ?? '',
      avatar: '',
      color: '#000000',
      allowedActions: [],
      priority: 10 - index,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      isDefault: true,
    }));
    const body = piBody();
    record('all/pi/director', pi.buildDirectorPrompt(body, configs, 3));
    for (const agent of configs) {
      record(`all/pi/child/${agent.id}`, pi.buildChildPrompt(body, agent, [], [], ['spotlight']));
      record(
        `all/pi/native-child/${agent.id}`,
        pi.buildNativeChildPrompt(body, agent, [], ['spotlight']),
      );
      record(
        `all/pi/child-turn/${agent.id}`,
        pi.buildChildTurnPrompt('Explain the change.', agent.role, { scene: 'scene evidence' }),
      );
      record(
        `all/pi/native-child-turn/${agent.id}`,
        pi.buildNativeChildTurnPrompt('Explain the change.', agent.role, {
          scene: 'scene evidence',
        }),
      );
    }
    record('all/pi/user', pi.buildUserPrompt(body));
    // The non-Pi live classroom chat (director graph) builds its agent prompt here.
    const { buildStructuredPrompt } = await import('@/lib/orchestration/prompt-builder');
    for (const agent of configs) {
      record(`all/chat/structured/${agent.id}`, buildStructuredPrompt(agent, body.storeState));
    }

    record('all/tutor/rules', `${tutor.TUTOR_RULES_VERSION}\n${tutor.TUTOR_RULES_TEXT}`);
    const joined = (result: ReturnType<typeof assembleTutorPrompt>) =>
      result.messages.map((m) => `[${m.role}]\n${String(m.content)}`).join('\n\n');
    record(
      'all/tutor/free-chat',
      joined(
        assembleTutorPrompt({
          academic: ACADEMIC,
          grounding: {
            mode: 'retrieved',
            lessonTitle: 'التغير بين قيمتين',
            units: [{ title: 'المفهوم', text: 'التغير هو الفرق بين القيمتين.' }],
          },
          history: { turns: [] },
          message: 'ما معنى التغير؟',
          policy: TUTOR_POLICY,
        }),
      ),
    );
    record(
      'all/tutor/stage-help',
      joined(
        assembleTutorPrompt({
          academic: ACADEMIC,
          grounding: {
            mode: 'scene',
            sceneTitle: 'مشهد-3',
            sceneText: 'التغير = النهائية - الابتدائية',
            units: [{ title: 'المفهوم', text: 'التغير هو الفرق بين القيمتين.' }],
          },
          history: { turns: [] },
          message: 'ما معنى التغير؟',
          policy: TUTOR_POLICY,
          helpMode: true,
          directives: { intentHint: 'explain' },
        }),
      ),
    );

    record('all/plan-review/system-full', buildPlanReviewSystemPrompt('full'));
    record('all/plan-review/system-short', buildPlanReviewSystemPrompt('short'));

    for (const subject of SUBJECTS) {
      const policy = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: subject });
      record(`all/register/${subject}`, `${policy?.version}\n${policy?.directive}`);
    }
    expectCellsEqual('all');
  });
});

// ── GT-12: the g5.v16 persona recipients ─────────────────────────────────────

describe('GT-12: the g5.v16 persona recipients (Stage Help with the teacher identity, Pi)', () => {
  it('the g5.v16 Stage Help prompt and Pi persona prompts equal the snapshot', async () => {
    const { getDefaultAgents } = await import('@/lib/orchestration/registry/store');
    const pi = await import('@/lib/chat/pi/prompts');
    const { assembleTutorPrompt } = await import('@/lib/server/tutor/prompt-assembly');
    const { teacherIdentityFor } = await import('@/lib/orchestration/teacher-identity');
    const configs: AgentConfig[] = getDefaultAgents().map((agent, index) => ({
      ...agent,
      persona: agent.persona ?? '',
      avatar: '',
      color: '#000000',
      allowedActions: [],
      priority: 10 - index,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      isDefault: true,
    }));
    const base = piBody();
    const body = {
      ...base,
      storeState: { ...base.storeState, teachingModelVersion: 'g5.v16' },
    } as StatelessChatRequest;
    for (const agent of configs) {
      record(
        `pi/g5.v16/child/${agent.id}`,
        pi.buildChildPrompt(body, agent, [], [], ['spotlight']),
      );
      record(
        `pi/g5.v16/native-child/${agent.id}`,
        pi.buildNativeChildPrompt(body, agent, [], ['spotlight']),
      );
    }
    // Stage Help on a g5.v16 package: the same assembly as `all/tutor/stage-help`, with the
    // teacher identity `help-service` resolves from the version (`teacherIdentityFor`).
    const identity = teacherIdentityFor('g5.v16');
    expect(identity).not.toBeNull();
    const joined = (result: ReturnType<typeof assembleTutorPrompt>) =>
      result.messages.map((m) => `[${m.role}]\n${String(m.content)}`).join('\n\n');
    record(
      'tutor/g5.v16/stage-help',
      joined(
        assembleTutorPrompt({
          academic: ACADEMIC,
          grounding: {
            mode: 'scene',
            sceneTitle: 'مشهد-3',
            sceneText: 'التغير = النهائية - الابتدائية',
            units: [{ title: 'المفهوم', text: 'التغير هو الفرق بين القيمتين.' }],
          },
          history: { turns: [] },
          message: 'ما معنى التغير؟',
          policy: TUTOR_POLICY,
          helpMode: true,
          directives: { intentHint: 'explain' },
          teacherIdentity: identity,
        }),
      ),
    );
    expectCellsEqual('pi');
    expectCellsEqual('tutor');
  });
});

// ── DG2-WP2 T4: Pi selection by Stage Teaching Model version ─────────────────

describe('DG2-WP2 T4: a Pi request carrying any pinned version gets exactly today’s prompts', () => {
  it('every pinned version (and an unknown one) renders the no-version prompt, default and custom teacher alike', async () => {
    const { getDefaultAgents } = await import('@/lib/orchestration/registry/store');
    const pi = await import('@/lib/chat/pi/prompts');
    const defaults: AgentConfig[] = getDefaultAgents().map((agent, index) => ({
      ...agent,
      persona: agent.persona ?? '',
      avatar: '',
      color: '#000000',
      allowedActions: [],
      priority: 10 - index,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      isDefault: true,
    }));
    // A teacher the user customized: its own name and persona must pass through unchanged.
    const custom: AgentConfig = {
      ...defaults[0]!,
      id: 'custom-teacher',
      name: 'أستاذة سارة',
      persona: 'A custom persona the user wrote.',
      isDefault: false,
    };
    const withVersion = (version: string | undefined): StatelessChatRequest => {
      const body = piBody();
      return version === undefined
        ? body
        : { ...body, storeState: { ...body.storeState, teachingModelVersion: version } };
    };
    for (const agent of [...defaults, custom]) {
      const today = {
        child: pi.buildChildPrompt(withVersion(undefined), agent, [], [], ['spotlight']),
        native: pi.buildNativeChildPrompt(withVersion(undefined), agent, [], ['spotlight']),
      };
      if (agent.id !== custom.id) {
        if (!WRITE_ALL) {
          expect(today.child).toBe(cellText(snapshot(), `all/pi/child/${agent.id}`));
          expect(today.native).toBe(cellText(snapshot(), `all/pi/native-child/${agent.id}`));
        }
      } else {
        expect(today.child).toContain('You are أستاذة سارة.\nA custom persona the user wrote.');
        expect(today.native).toContain('You are أستاذة سارة.\nA custom persona the user wrote.');
      }
      // GTP DG2-WP2 T4: the development version (g5.v16) has its own live teacher; every
      // other version renders the no-version prompt.
      for (const version of [...VERSIONS.filter((v) => v !== 'g5.v16'), 'g5.v17', 'other', '']) {
        const body = withVersion(version);
        expect(
          pi.buildChildPrompt(body, agent, [], [], ['spotlight']),
          `${agent.id} ${version}`,
        ).toBe(today.child);
        expect(
          pi.buildNativeChildPrompt(body, agent, [], ['spotlight']),
          `${agent.id} ${version}`,
        ).toBe(today.native);
      }
      // g5.v16: a teacher speaks as «معلم كفو» with the identity's live persona, in place
      // of its own name and persona and nothing else; a student agent is unchanged.
      const v16 = {
        child: pi.buildChildPrompt(withVersion('g5.v16'), agent, [], [], ['spotlight']),
        native: pi.buildNativeChildPrompt(withVersion('g5.v16'), agent, [], ['spotlight']),
      };
      if (agent.role === 'teacher') {
        const { kafuoTeacherIdentityFor } =
          await import('@/packages/@openmaic/generation/src/index');
        const identity = kafuoTeacherIdentityFor('g5.v16')!;
        const swap = (text: string) =>
          text
            .split(`You are ${agent.name}.\n${agent.persona}`)
            .join(`You are ${identity.liveName}.\n${identity.livePersona}`);
        expect(v16.child).toBe(swap(today.child));
        expect(v16.native).toBe(swap(today.native));
        expect(v16.child).not.toBe(today.child);
      } else {
        expect(v16).toEqual(today);
      }
    }
  });
});

// ── T2: the conflict rows located in the inventory ───────────────────────────

/**
 * The Teaching-Engine-owned text of each DG2-WP1 conflict row (prep doc §2), as a literal
 * substring, with the cell that must carry it. Backend-owned Flow text (C1d, the C2 Flow
 * side, C3's policy, R-1…R-4) is not in this inventory: the fixture Flow carries
 * placeholders, so those rows are located in the Backend source only (evidence record).
 */
const CONFLICT_ROWS: Array<{ id: string; text: string; mustContain: string }> = [
  {
    id: 'C1a',
    text: 'About 4–6 sentences (roughly 20–35 seconds)',
    mustContain: 'gen/g5.v12/PHYSICS/narration/orientation/user',
  },
  {
    id: 'C1b',
    text: 'On this lesson the first page is its light lesson intro instead: about 4–6 sentences',
    mustContain: 'gen/g5.v12/PHYSICS/narration/orientation/system',
  },
  {
    id: 'C1c',
    text: "Position: This is the FIRST page, the lesson's light intro: about 4–6 sentences",
    mustContain: 'gen/g5.v12/PHYSICS/narration/orientation/user',
  },
  {
    id: 'C2 (planner user)',
    text: "It never tells an opening story or the book's hook question",
    mustContain: 'gen/g5.v12/PHYSICS/planner/user',
  },
  {
    id: 'C2 (planner system)',
    text: '(no hook, no learning-objectives list',
    mustContain: 'gen/g5.v12/PHYSICS/planner/system',
  },
  {
    id: 'C3',
    text: '**H — Hook**：用真实、有冲突的情境或问题引出基本问题。',
    mustContain: 'gen/g5.v14/PHYSICS/narration/orientation/system',
  },
  {
    id: 'C4',
    text: 'No city-specific slang, jokes or exaggerated colloquial words',
    mustContain: 'gen/g5.v14/PHYSICS/narration/explanation-definition/system',
  },
  {
    id: 'C5',
    text: 'Insert parenthetical stage directions, emotion cues, or action cues.',
    mustContain: 'gen/g5.v14/PHYSICS/narration/explanation-definition/system',
  },
  {
    id: 'C6',
    text: 'Create no extra questions, pauses, or activities.',
    mustContain: 'gen/g5.v14/MATH/narration/check-understanding/system',
  },
  {
    id: 'C7 (engine try line)',
    text: 'وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل',
    mustContain: 'gen/g5.v14/MATH/narration/check-understanding/system',
  },
  {
    id: 'C8a/C8b',
    text: 'No repetition, no filler, no forced questions',
    mustContain: 'gen/g5.v14/PHYSICS/narration/explanation-definition/system',
  },
  {
    id: 'C8c',
    text: '- No repetition, no filler.',
    mustContain: 'gen/g5.v14/BIOLOGY/narration/explanation-definition/system',
  },
  {
    id: 'C8d (template)',
    text: 'repeat yourself or fill time with praise',
    mustContain: 'gen/g5.v14/PHYSICS/narration/explanation-definition/system',
  },
  {
    id: 'C8d (signposting)',
    text: 'without artificial enthusiasm',
    mustContain: 'gen/g5.v14/PHYSICS/narration/explanation-definition/system',
  },
  {
    id: 'C8e',
    text: 'Do not invent a new example, fact, analogy or context',
    mustContain: 'gen/g5.v14/PHYSICS/slide-writer/explanation-definition/user',
  },
  {
    id: 'C8f',
    text: 'trim only filler, repetition, and wordiness',
    mustContain: 'trim/g5.v14/PHYSICS/fix-note',
  },
  {
    id: 'C9 (narrator)',
    text: 'You are an expert teacher at Kafuo, with deep subject knowledge',
    mustContain: 'gen/g5.v14/PHYSICS/narration/explanation-definition/system',
  },
  {
    id: 'C9 (DEFAULT_AGENTS → canvas writer, Pi)',
    text: 'You teach with clarity, warmth, and genuine enthusiasm for the subject matter.',
    mustContain: 'all/pi/child/default-1',
  },
  {
    id: 'C9 (tutor)',
    text: 'Your name is "Kafuo Tutor" («معلم كفو»).',
    mustContain: 'all/tutor/rules',
  },
];

describe('DG2-WP1 T2: the conflict rows located in the inventory', () => {
  it('every Teaching-Engine-owned conflict text is in the cell the table names', () => {
    const report: string[] = [];
    for (const row of CONFLICT_ROWS) {
      const cells = [...produced.keys()].filter((key) => produced.get(key)!.includes(row.text));
      expect(produced.get(row.mustContain) ?? '', `${row.id} in ${row.mustContain}`).toContain(
        row.text,
      );
      const families = [
        ...new Set(cells.map((key) => key.split('/').slice(0, 2).join('/'))),
      ].sort();
      const recipients = [
        ...new Set(
          cells.map((key) =>
            key.startsWith('gen/') ? key.split('/').slice(3, -1).join('/') : key.split('/')[0],
          ),
        ),
      ].sort();
      report.push(
        `| ${row.id} | ${cells.length} | ${families.join(', ')} | ${recipients.join(', ')} |`,
      );
    }
    // C10 ("words/120") is a report label, never prompt text: no cell carries it.
    expect([...produced.values()].some((text) => text.includes('(words/120)'))).toBe(false);
    if (process.env.GTP_DEBUG_DIR) {
      writeFileSync(`${process.env.GTP_DEBUG_DIR}/conflict-locations.md`, report.join('\n'));
    }
  });

  it('C7: the try-cue detector recognises both engine try lines on staging (R-101)', async () => {
    const { asksForTry } = await import('@/lib/server/teaching-package/try-prompt');
    const { TRY_IT_NEUTRAL_LINE } = await import('@/lib/server/teaching-package/sacred-text');
    expect(asksForTry('وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل')).toBe(true);
    expect(asksForTry(TRY_IT_NEUTRAL_LINE)).toBe(true);
  });
});

afterAll(() => {
  if (process.env.GTP_DEBUG_DIR) {
    const built = buildSnapshot(produced, profiles);
    const rawBytes = Object.values(built.manifest.cells).reduce((sum, cell) => sum + cell.bytes, 0);
    const sectionBytes = Object.values(built.sections).reduce(
      (sum, text) => sum + Buffer.byteLength(text, 'utf8'),
      0,
    );
    writeFileSync(
      `${process.env.GTP_DEBUG_DIR}/inventory-stats.txt`,
      `cells ${produced.size}\nraw prompt bytes ${rawBytes}\nunique sections ${Object.keys(built.sections).length}\nunique section bytes ${sectionBytes}\n`,
    );
  }
  if (WRITE_ALL) {
    writeSnapshot(buildSnapshot(produced, profiles));
    return;
  }
  const stored = snapshot();
  // No committed cell outside the write scope may be left unproduced (a deleted recipient
  // is a change too), added, or changed; checked again here so a scoped write never lands
  // on top of a failed check.
  const missing = Object.keys(stored.manifest.cells).filter(
    (key) => !inWriteScope(key) && !produced.has(key),
  );
  expect(missing, 'committed cells this run did not produce').toEqual([]);
  const drifted = [...produced.entries()]
    .filter(
      ([key, text]) => !inWriteScope(key) && stored.manifest.cells[key]?.sha256 !== sha256(text),
    )
    .map(([key]) => key);
  expect(drifted, 'cells outside the write scope that differ from the snapshot').toEqual([]);
  for (const version of Object.keys({ ...stored.manifest.profiles, ...profiles })) {
    if (WRITE_SCOPE.has(version)) continue;
    expect(profiles[version], `profile of ${version}`).toEqual(stored.manifest.profiles[version]);
  }
  if (WRITE_SCOPE.size === 0) return;
  expect(checkFailed, 'a cell check outside the write scope failed: nothing written').toBe(false);
  // Scoped write: every cell outside the scope equals the snapshot (checked above), so
  // writing what this run produced replaces exactly the scoped versions' cells.
  writeSnapshot(buildSnapshot(produced, { ...stored.manifest.profiles, ...profiles }));
});
