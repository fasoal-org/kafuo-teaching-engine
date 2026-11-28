import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassroomPersistenceSink } from '@/lib/server/classroom-generation';
import { bankQuizActions } from '@/lib/server/teaching-package/bank-quiz-scene';
import {
  resolveSpeechRegisterPolicy,
  validateSpeechRegister,
} from '@/lib/server/speech/register-policy';
import { validateAppScene } from '@/lib/document-store/validators';

/**
 * W6 one question source (contract item 4): on a run with `bankCheckQuizzes`,
 * the quiz at `outcome_check_understanding` is a deterministic bank
 * placeholder — no quiz-content call, no quiz-narration call, never marked for
 * review. Without the flag (generic generation) the quiz is generated as before.
 * Same real path as the governed-failures test; only the LLM boundary is stubbed.
 */

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  generateSceneOutlinesFromRequirements: vi.fn(),
  callLLM: vi.fn(),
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
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const STAGE_ID = 'stage-w6';

const sink = (): ClassroomPersistenceSink => ({
  reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
  persist: async ({ id, stage, scenes }) => ({
    id,
    url: '',
    stage,
    scenes,
    createdAt: '2026-11-01T00:00:00.000Z',
  }),
  release: async () => {},
});

const flow = [
  { stage: 'lesson_introduction', instructions: 'Open the lesson.' },
  { stage: 'outcome_check_understanding', instructions: 'Check the objective.' },
];

const outlines = [
  {
    id: 'w6o1',
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'example' as const,
    title: 'Opening',
    description: 'Introduce the topic.',
    keyPoints: ['Anchor'],
    order: 1,
    teachingStage: { key: 'lesson_introduction', flowIndex: 0 },
    teachingSkills: { classification: 'instructional' as const },
  },
  {
    id: 'w6o2',
    type: 'quiz' as const,
    title: 'Check',
    description: 'Check the objective.',
    keyPoints: ['Recap'],
    order: 2,
    teachingStage: { key: 'outcome_check_understanding', flowIndex: 1 },
    teachingSkills: { classification: 'non-instructional' as const },
    quizConfig: {
      questionCount: 2,
      difficulty: 'easy' as const,
      questionTypes: ['single' as const],
    },
  },
];

const baseInput = {
  requirement: 'Kafuo run',
  pdfContent: { text: 'pdf body', images: [] },
  teachingFlow: flow,
  governed: {
    contract: 'kafuo.teaching-skills.v1',
    teachingModel: { key: 'g5', version: 'g5.v6' },
    flow,
  },
};

const SLIDE_CONTENT = JSON.stringify({
  elements: [{ type: 'text', content: 'Body', left: 100, top: 100, width: 600, height: 60 }],
  remark: '',
});
const ACTIONS = JSON.stringify([{ type: 'text', content: 'Canonical narration.' }]);

function routeModel() {
  const systems: string[] = [];
  mocks.callLLM.mockImplementation(
    async (request: { messages: Array<{ role: string; content: string }> }) => {
      const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
      systems.push(system);
      if (/Action Generator/.test(system)) return { text: ACTIONS };
      if (/^# Quiz Content Generator/m.test(system)) {
        return {
          text: JSON.stringify([
            {
              id: 'q1',
              type: 'single',
              question: 'Pick one',
              options: [
                { value: 'A', label: 'One' },
                { value: 'B', label: 'Two' },
              ],
              answer: ['A'],
            },
          ]),
        };
      }
      return { text: SLIDE_CONTENT };
    },
  );
  return {
    quizContentCalls: () => systems.filter((s) => /^# Quiz Content Generator/m.test(s)).length,
    quizActionCalls: () => systems.filter((s) => /^# Quiz Action Generator/m.test(s)).length,
  };
}

async function run(input: unknown) {
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  return generateClassroom(input as never, { baseUrl: '', persistence: sink() });
}

beforeEach(() => {
  vi.unstubAllEnvs();
  for (const mock of Object.values(mocks)) mock.mockReset();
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
    data: { languageDirective: 'English.', outlines },
  });
});

describe('generateClassroom — W6 bank check quiz', () => {
  it('keeps the check quiz as a bank placeholder with no quiz model call', async () => {
    const routed = routeModel();

    const result = await run({ ...baseInput, bankCheckQuizzes: true });

    expect(result.scenes).toHaveLength(2);
    const quiz = result.scenes.find((scene) => scene.type === 'quiz')!;
    expect(quiz.content).toEqual({ type: 'quiz', questions: [] });
    expect(quiz.questionSource).toBe('bank');
    expect(quiz.teachingStage).toEqual({ key: 'outcome_check_understanding', flowIndex: 1 });
    // Not a governed failure, not "needing review".
    expect(quiz.generationIssues ?? []).toEqual([]);
    expect(quiz.actions).toHaveLength(1);
    expect(quiz.actions?.[0]).toMatchObject({ type: 'speech' });
    expect(routed.quizContentCalls()).toBe(0);
    expect(routed.quizActionCalls()).toBe(0);
    // The marker passes the document write boundary.
    expect(validateAppScene(quiz)).toEqual({ valid: true });
    // The slide is untouched by the flag.
    expect(result.scenes.find((scene) => scene.type === 'slide')?.questionSource).toBeUndefined();
  });

  it('narrates the placeholder in Arabic for an Arabic lesson', async () => {
    routeModel();

    const result = await run({ ...baseInput, bankCheckQuizzes: true, language: 'ar-SA' });

    const quiz = result.scenes.find((scene) => scene.type === 'quiz')!;
    const speech = quiz.actions?.[0] as { text: string };
    expect(speech.text).toMatch(/[؀-ۿ]/);
    expect(quiz.questionSource).toBe('bank');
  });

  it('without the flag (generic generation) the quiz is generated as before', async () => {
    const routed = routeModel();

    const result = await run(baseInput);

    const quiz = result.scenes.find((scene) => scene.type === 'quiz')!;
    expect(quiz.questionSource).toBeUndefined();
    expect(routed.quizContentCalls()).toBe(1);
    expect(routed.quizActionCalls()).toBe(1);
  });
});

describe('generateClassroom — g5.v12 check quiz keys (QZ-2, Q-AK)', () => {
  // The approved answer of the one book item the check quiz cites: the text «One».
  const REFERENCE = {
    tag: 'ITEM_1',
    item: {
      contentUnitId: 'u2',
      label: '1',
      element: 'try_it' as const,
      number: 1,
      letter: null,
      display: '1',
      answer: { type: 'text' as const, value: 'One' },
    },
    question: 'Which one?',
  };
  const keyed = (keys: string[]) => {
    const systems: string[] = [];
    const users: string[] = [];
    let quizCalls = 0;
    mocks.callLLM.mockImplementation(
      async (request: { messages: Array<{ role: string; content: string }> }) => {
        const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
        systems.push(system);
        if (/Action Generator/.test(system)) return { text: ACTIONS };
        if (/^# Quiz Content Generator/m.test(system)) {
          users.push(request.messages.find((m) => m.role === 'user')?.content ?? '');
          const key = keys[Math.min(quizCalls, keys.length - 1)]!;
          quizCalls += 1;
          return {
            text: JSON.stringify([
              {
                id: 'q1',
                type: 'single',
                question: 'Pick one',
                reference: 'ITEM_1',
                options: [
                  { value: 'A', label: 'One' },
                  { value: 'B', label: 'Two' },
                ],
                answer: [key],
              },
            ]),
          };
        }
        return { text: SLIDE_CONTENT };
      },
    );
    return { quizCalls: () => quizCalls, users };
  };
  const gated = (references: unknown[]) => ({
    referencesOf: (outline: { type: string }) => (outline.type === 'quiz' ? references : null),
  });

  // Decision A-32: an unverifiable check quiz is DROPPED as a Scene, its plan entry marked.
  const droppedPlan = (result: { outlines: Array<{ id: string; checkQuizDropped?: unknown }> }) =>
    result.outlines.find((outline) => outline.id === 'w6o2')?.checkQuizDropped;

  it('A-32: no reference — the check quiz is never generated and is dropped, its plan entry marked', async () => {
    const routed = keyed(['A']);

    const result = await run({ ...baseInput, checkQuizKeys: gated([]) });

    expect(routed.quizCalls()).toBe(0);
    // No quiz Scene, so no key at all reaches the Stage (or the bank); the slide stays.
    expect(result.scenes.some((scene) => scene.type === 'quiz')).toBe(false);
    expect(result.scenes.some((scene) => scene.type === 'slide')).toBe(true);
    expect(droppedPlan(result)).toEqual({
      reason: 'unverified_answer_key',
      sceneId: expect.any(String),
    });
    for (const scene of result.scenes) expect(scene.generationIssues ?? []).toEqual([]);
  });

  it('a verified key is kept, its tag stripped, in one call that names the approved answer', async () => {
    const routed = keyed(['A']);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE]) });

    const quiz = result.scenes.find((scene) => scene.type === 'quiz')!;
    expect(routed.quizCalls()).toBe(1);
    expect(routed.users[0]).toContain('ANSWER KEYS ARE CHECKED BY CODE');
    expect(routed.users[0]).toContain('Approved answer: One');
    const questions = (quiz.content as unknown as { questions: Array<Record<string, unknown>> })
      .questions;
    expect(questions).toHaveLength(1);
    expect(questions[0]!.answer).toEqual(['A']);
    expect(questions[0]).not.toHaveProperty('reference');
    expect(quiz.generationIssues ?? []).toEqual([]);
  });

  it('a wrong key (the fixture) is regenerated once with the correction; a right second key is kept', async () => {
    const routed = keyed(['B', 'A']);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE]) });

    const quiz = result.scenes.find((scene) => scene.type === 'quiz')!;
    expect(routed.quizCalls()).toBe(2);
    expect(routed.users[1]).toContain('could not be verified');
    expect((quiz.content as { questions: unknown[] }).questions).toHaveLength(1);
    expect(quiz.generationIssues ?? []).toEqual([]);
  });

  it('A-32: a key still wrong after the one regeneration drops the quiz as a Scene, never saved', async () => {
    const routed = keyed(['B', 'B']);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE]) });

    expect(routed.quizCalls()).toBe(2);
    expect(result.scenes.some((scene) => scene.type === 'quiz')).toBe(false);
    expect(droppedPlan(result)).toMatchObject({ reason: 'unverified_answer_key' });
  });

  // g5.v12 (fact coverage F-W4): a printed fact of a unit no keyed item tests is a
  // reference too; the quiz must test each unit of its lesson part, QUIZ_UNIT_NOT_TESTED.
  const FACT = {
    tag: 'FACT_1',
    item: {
      contentUnitId: 'u3',
      display: 'printed fact' as const,
      number: null,
      answer: { type: 'text' as const, value: 'Dobson' },
    },
    question: null,
    fact: { unitId: 'u3', kind: 'name', text: 'Dobson' },
  };
  const option = (value: string, label: string) => ({ value, label });
  /** A question keyed on the book item, verified. */
  const onItem = {
    id: 'q1',
    type: 'single',
    question: 'Pick one',
    reference: 'ITEM_1',
    options: [option('A', 'One'), option('B', 'Two')],
    answer: ['A'],
  };
  /** A question keyed on the printed fact, verified. */
  const onFact = {
    id: 'q2',
    type: 'single',
    question: 'Who measured it?',
    reference: 'FACT_1',
    options: [option('A', 'Dobson'), option('B', 'Davis')],
    answer: ['A'],
  };
  /** The quiz model's answer on each call: `perCall[n]`, the last one repeating. */
  const scripted = (perCall: Array<Array<Record<string, unknown>>>) => {
    const users: string[] = [];
    let quizCalls = 0;
    mocks.callLLM.mockImplementation(
      async (request: { messages: Array<{ role: string; content: string }> }) => {
        const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
        if (/Action Generator/.test(system)) return { text: ACTIONS };
        if (/^# Quiz Content Generator/m.test(system)) {
          users.push(request.messages.find((m) => m.role === 'user')?.content ?? '');
          const answer = perCall[Math.min(quizCalls, perCall.length - 1)]!;
          quizCalls += 1;
          return { text: JSON.stringify(answer) };
        }
        return { text: SLIDE_CONTENT };
      },
    );
    return { quizCalls: () => quizCalls, users };
  };
  const quizOf = (result: { scenes: Array<{ type: string; content: unknown }> }) =>
    (
      result.scenes.find((scene) => scene.type === 'quiz')!.content as unknown as {
        questions: unknown[];
      }
    ).questions;
  const untestedOf = (result: { outlines: Array<{ id: string; checkQuizUntested?: unknown }> }) =>
    result.outlines.find((outline) => outline.id === 'w6o2')?.checkQuizUntested;

  it('F-W4: every key verified but a unit untested — regenerated once naming its facts; tested then, no record', async () => {
    const routed = scripted([
      [onItem],
      [
        onItem,
        {
          ...onFact,
          options: [option('A', 'Dobson'), option('B', 'Davis')],
          answer: ['A'],
        },
      ],
    ]);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE, FACT]) });

    expect(routed.quizCalls()).toBe(2);
    // The one regeneration names the facts no question tested, beside the book item.
    expect(routed.users[1]).toContain('No question tests these printed facts');
    expect(routed.users[1]).toContain('FACT_1 «Dobson»');
    // The fact's question is verified against the fact as printed, and kept without its tag.
    expect(quizOf(result)).toHaveLength(2);
    expect(quizOf(result)[1]).toMatchObject({ question: 'Who measured it?', answer: ['A'] });
    expect(quizOf(result)[1]).not.toHaveProperty('reference');
    expect(untestedOf(result)).toBeUndefined();
  });

  it('F-W4: a unit still untested after the one regeneration is recorded on the plan entry — the quiz is kept', async () => {
    const routed = scripted([[onItem], [onItem]]);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE, FACT]) });

    expect(routed.quizCalls()).toBe(2);
    expect(quizOf(result)).toHaveLength(1);
    // A record, never a gate: the quiz is on the Stage with its verified question.
    expect(untestedOf(result)).toEqual(['u3']);
    expect(droppedPlan(result)).toBeUndefined();
  });

  it('F-W4: a fact question whose key is not the fact as printed is dropped, and its unit recorded untested', async () => {
    const scripted_ = scripted([
      [
        onItem,
        { ...onFact, options: [option('A', 'Davis'), option('B', 'Dobson')], answer: ['A'] },
      ],
      [
        onItem,
        { ...onFact, options: [option('A', 'Davis'), option('B', 'Dobson')], answer: ['A'] },
      ],
    ]);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE, FACT]) });

    expect(scripted_.quizCalls()).toBe(2);
    // «Davis» keys nothing: the question never reaches the Stage (no unverified key).
    expect(quizOf(result)).toHaveLength(1);
    expect(untestedOf(result)).toEqual(['u3']);
  });

  it('review H1: a check quiz asks one question a reference, never fewer than the references', async () => {
    // The plan said ONE question; the quiz has three references (a book item, two units' facts).
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: {
        languageDirective: 'English.',
        outlines: outlines.map((outline) =>
          outline.id === 'w6o2'
            ? { ...outline, quizConfig: { ...outline.quizConfig, questionCount: 1 } }
            : outline,
        ),
      },
    });
    const FACT2 = {
      ...FACT,
      tag: 'FACT_2',
      item: {
        ...FACT.item,
        contentUnitId: 'u4',
        answer: { type: 'text' as const, value: 'Davis' },
      },
      fact: { unitId: 'u4', kind: 'name', text: 'Davis' },
    };
    const routed = scripted([
      [
        onItem,
        onFact,
        {
          ...onFact,
          id: 'q3',
          reference: 'FACT_2',
          options: [option('A', 'Davis'), option('B', 'Dobson')],
          answer: ['A'],
        },
      ],
    ]);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE, FACT, FACT2]) });

    // One call: every reference has its question, so no unit is left untested.
    expect(routed.quizCalls()).toBe(1);
    expect(routed.users[0]).toContain('Question Count: 3');
    expect(quizOf(result)).toHaveLength(3);
    expect(untestedOf(result)).toBeUndefined();
  });

  it('F-W4: every unit tested in the first answer — one call, no record', async () => {
    const routed = scripted([
      [
        onItem,
        { ...onFact, options: [option('A', 'Dobson'), option('B', 'Davis')], answer: ['A'] },
      ],
    ]);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE, FACT]) });

    expect(routed.quizCalls()).toBe(1);
    expect(quizOf(result)).toHaveLength(2);
    expect(untestedOf(result)).toBeUndefined();
    // The writer is told what a printed fact is.
    expect(routed.users[0]).toContain(
      'A printed fact (FACT_1, …) is a fact the book prints in its text',
    );
  });

  it('A-32: a later slide’s narration never counts the dropped quiz as a page', async () => {
    const closing = {
      ...outlines[0]!,
      id: 'w6o3',
      title: 'Closing',
      order: 3,
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 1 },
    };
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: { languageDirective: 'English.', outlines: [...outlines, closing] },
    });
    keyed(['B', 'B']);

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE]) });

    expect(droppedPlan(result)).toMatchObject({ reason: 'unverified_answer_key' });
    const narration = (
      mocks.callLLM.mock.calls as unknown as Array<
        [{ messages: Array<{ role: string; content: string }> }]
      >
    )
      .map(([request]) => request.messages)
      .filter((messages) => /Action Generator/.test(messages[0]?.content ?? ''))
      .map((messages) => messages.find((m) => m.role === 'user')?.content ?? '')
      .find((user) => user.includes('Closing ← current'));
    expect(narration).toBeDefined();
    expect(narration).toContain('2. Closing ← current');
    expect(narration).toContain('Position: This is the LAST page.');
    expect(narration).not.toContain('Check');
  });

  it('A-32 (review MEDIUM-1): the slide before a dropped final quiz is the LAST page, however slow the quiz', async () => {
    const second = {
      ...outlines[0]!,
      id: 'w6o1b',
      title: 'Closing',
      order: 2,
    };
    const quiz = { ...outlines[1]!, order: 3 };
    mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
      success: true,
      data: { languageDirective: 'English.', outlines: [outlines[0]!, second, quiz] },
    });
    keyed(['B', 'B']);
    // The quiz's key calls settle well after the slides' narration would have run.
    const inner = mocks.callLLM.getMockImplementation()!;
    mocks.callLLM.mockImplementation(
      async (request: { messages: Array<{ role: string; content: string }> }) => {
        const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
        if (/^# Quiz Content Generator/m.test(system)) {
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        return inner(request);
      },
    );

    const result = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE]) });

    expect(droppedPlan(result)).toMatchObject({ reason: 'unverified_answer_key' });
    const narration = (
      mocks.callLLM.mock.calls as unknown as Array<
        [{ messages: Array<{ role: string; content: string }> }]
      >
    )
      .map(([request]) => request.messages)
      .filter((messages) => /Action Generator/.test(messages[0]?.content ?? ''))
      .map((messages) => messages.find((m) => m.role === 'user')?.content ?? '')
      .find((user) => user.includes('Closing ← current'));
    expect(narration).toContain('2. Closing ← current');
    expect(narration).toContain('Position: This is the LAST page.');
    expect(narration).not.toContain('Check');
  });

  // Fresh review finding 5: a `scenes` resume of a run that dropped the quiz.
  const resumeDropped = async (regenerateOutlineIds: string[]) => {
    keyed(['B', 'B']);
    const first = await run({ ...baseInput, checkQuizKeys: gated([REFERENCE]) });
    expect(droppedPlan(first)).toMatchObject({ reason: 'unverified_answer_key' });
    const routed = keyed(['A']);
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const resumed = await generateClassroom(
      { ...baseInput, checkQuizKeys: gated([REFERENCE]) } as never,
      {
        baseUrl: '',
        persistence: sink(),
        correction: {
          resumeOutlines: {
            outlines: first.outlines as never,
            courseTitle: null,
            languageDirective: 'English.',
          },
          resumeScenes: {
            stageId: first.id,
            stage: first.stage,
            scenes: first.scenes,
            regenerateOutlineIds,
            sourceServingMapping: {},
            sourceManifest: [],
          },
        },
      },
    );
    return { routed, resumed };
  };

  it('A-32: a scenes resume keeps the dropped quiz dropped and never pays for it again', async () => {
    const { routed, resumed } = await resumeDropped([]);

    expect(routed.quizCalls()).toBe(0);
    expect(resumed.scenes.some((scene) => scene.type === 'quiz')).toBe(false);
    expect(droppedPlan(resumed)).toMatchObject({ reason: 'unverified_answer_key' });
  });

  it('A-32: a resume that lists the dropped quiz again generates it, and a verified key clears the mark', async () => {
    const { routed, resumed } = await resumeDropped(['w6o2']);

    expect(routed.quizCalls()).toBe(1);
    expect(resumed.scenes.some((scene) => scene.type === 'quiz')).toBe(true);
    expect(droppedPlan(resumed)).toBeUndefined();
  });

  it('without checkQuizKeys (every model before g5.v12) the quiz is generated exactly as before', async () => {
    const routed = keyed(['B']);

    const result = await run(baseInput);

    const quiz = result.scenes.find((scene) => scene.type === 'quiz')!;
    expect(routed.quizCalls()).toBe(1);
    expect(routed.users[0]).not.toContain('ANSWER KEYS ARE CHECKED BY CODE');
    expect(
      (quiz.content as { questions: Array<{ answer: unknown }> }).questions[0]!.answer,
    ).toEqual(['B']);
  });
});

describe('bank placeholder narration', () => {
  it('is Arabic for ar lessons, English otherwise', () => {
    expect((bankQuizActions('ar')[0] as { text: string }).text).toMatch(/[؀-ۿ]/);
    expect((bankQuizActions('en-US')[0] as { text: string }).text).toMatch(/^Let's check/);
    expect((bankQuizActions(undefined)[0] as { text: string }).text).toMatch(/^Let's check/);
  });

  it.each(['MATH', 'SCIENCE', 'CHEMISTRY', 'ARABIC'])(
    'passes the Arabic spoken-register policy for %s',
    (subjectCode) => {
      const policy = resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode });
      expect(policy).not.toBeNull();
      const texts = bankQuizActions('ar-SA', subjectCode).map((action) => action.text);
      expect(validateSpeechRegister(texts, policy!)).toEqual([]);
    },
  );
});
