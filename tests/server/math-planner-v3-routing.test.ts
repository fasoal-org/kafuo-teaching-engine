// Planner V3 (22 Dec 2026): the V3 pair is the text of the ONE planning request of an attempt
// admitted on it. The real generator and the real server pipeline run; the model boundary is
// a fake that records what it is sent, so no call is ever paid.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPrompt } from '@openmaic/generation';
import type {
  GenerateClassroomInput,
  GenerationCorrectionOptions,
} from '@/lib/server/classroom-generation';
import type { SceneOutline } from '@/lib/types/generation';
import {
  v3Answer,
  v3Flow,
  v3Input,
} from '../../packages/@openmaic/generation/test/fixtures/math-planner-v3';

const mocks = vi.hoisted(() => ({
  resolveModel: vi.fn(),
  isProviderKeyRequired: vi.fn(),
  callLLM: vi.fn(),
  log: vi.fn(),
}));
vi.mock('@/lib/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/ai/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/providers')>()),
  isProviderKeyRequired: mocks.isProviderKeyRequired,
}));
vi.mock('@/lib/ai/llm', () => ({ callLLM: mocks.callLLM }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: mocks.log,
    warn: mocks.log,
    error: mocks.log,
    debug: mocks.log,
  }),
}));

const PAIR_OPENING = loadPrompt('whiteboard-math-lesson-planner-v3')!.systemPrompt.slice(0, 200);
const input = v3Input({ groups: 1 });
const flow = v3Flow(2);
const STOP = {
  code: 'TEST_STOPS_HERE',
  disposition: 'admin_correctable' as const,
  outlineIndex: 0,
  message: 'stop before any Scene',
};

/** Every request the pipeline sent, as the model would read it. */
const sent = () =>
  mocks.callLLM.mock.calls.map(([request]) => {
    const of = (role: string) => {
      const message = request.messages.find((entry: { role: string }) => entry.role === role);
      const { content } = message ?? { content: '' };
      return typeof content === 'string'
        ? content
        : content.map((part: { text?: string }) => part.text ?? '').join('');
    };
    return { system: of('system'), user: of('user') };
  });

async function plan(
  options: {
    v3?: boolean;
    answers: string[];
    profile?: string;
    bind?: boolean;
    correction?: Partial<GenerationCorrectionOptions>;
    input?: typeof input;
  } = { answers: [] },
) {
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  options.answers.forEach((text) => mocks.callLLM.mockResolvedValueOnce({ text }));
  mocks.callLLM.mockResolvedValue({ text: options.answers.at(-1) });
  const planned: SceneOutline[][] = [];
  const problems: string[][] = [];
  const given: Partial<GenerateClassroomInput> = {
    requirement: 'LEGACY-REQUIREMENT plan the lesson',
    pdfContent: { text: 'LEGACY-SOURCE', images: [] },
    language: 'ar-SA',
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
    whiteboardInstructionProfile: options.profile ?? 'math-board-32',
    governed: {
      contract: 'kafuo.teaching-skills.v1',
      teachingModel: { key: 'g5', version: 'g5.v16' },
      flow,
    },
    teachingFlow: flow,
    normalizedGrounding: true,
    assignPlanFields: (outlines) =>
      outlines.map((outline) => {
        const flowIndex = Number(/@(\d+)$/.exec(outline.id)?.[1] ?? 0);
        return { ...outline, teachingStage: { key: flow[flowIndex]!.stage, flowIndex } };
      }) as SceneOutline[],
    ...(options.v3
      ? {
          mathPlannerV3: options.input ?? input,
          planProblems: (outlines) => {
            const found = outlines.flatMap((outline, index) =>
              outline.keyPoints?.some((entry) => entry.includes('[q9-9-unknown]'))
                ? [`entry #${index + 1}: unknown_reference`]
                : [],
            );
            problems.push(found);
            return found;
          },
        }
      : {}),
  } as Partial<GenerateClassroomInput>;
  const outcome = await generateClassroom(given as GenerateClassroomInput, {
    baseUrl: 'http://localhost',
    correction: {
      collectOutlineIssues: (outlines) => {
        planned.push(outlines as SceneOutline[]);
        return [STOP];
      },
      ...options.correction,
    },
  }).then(
    () => null,
    (error: Error & { code?: string }) => error,
  );
  return { outcome, planned, problems, requests: sent() };
}

describe('the planning request of a mathematics lesson', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.resolveModel.mockResolvedValue({
      model: { id: 'language-model' },
      modelInfo: { capabilities: {} },
      modelString: 'test:model',
      providerId: 'test',
      apiKey: '',
    });
    mocks.isProviderKeyRequired.mockReturnValue(false);
  });

  it('is the V3 pair once, with none of today’s text, and the plan is read as today', async () => {
    const { outcome, planned, requests } = await plan({ v3: true, answers: [v3Answer(input)] });
    expect(outcome).toMatchObject({ code: 'GENERATION_CORRECTION_REQUIRED' });
    expect(requests).toHaveLength(1);
    const [{ system, user }] = requests as [{ system: string; user: string }];
    expect(system.startsWith(PAIR_OPENING)).toBe(true);
    expect(user).toContain('# Mathematics lesson request');
    expect(system + user).not.toMatch(/LEGACY-|\{\{/);
    expect(planned[0]!.map(({ id }) => id)).toContain('quiz-2@4');
  });

  it('keeps today’s request for every lesson without the V3 data', async () => {
    const { requests } = await plan({ answers: [v3Answer(input)] });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.system.startsWith(PAIR_OPENING)).toBe(false);
    expect(requests[0]!.system + requests[0]!.user).toContain('LEGACY-REQUIREMENT');
    expect(requests[0]!.system + requests[0]!.user).not.toContain('# Mathematics lesson request');
  });

  it('asks the same request again, once, for a quiz tied to nothing', async () => {
    const wrong = v3Answer(input).replaceAll('[q1-1-abc123]', '[q9-9-unknown]');
    const { requests, problems } = await plan({ v3: true, answers: [wrong, v3Answer(input)] });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(problems[0]).toEqual([expect.stringContaining('unknown_reference')]);
    expect(problems.at(-1)).toEqual([]);
  });

  it('makes no third call when the second answer is wrong too', async () => {
    const wrong = v3Answer(input).replaceAll('[q1-1-abc123]', '[q9-9-unknown]');
    const { requests, planned } = await plan({ v3: true, answers: [wrong, wrong] });
    expect(requests).toHaveLength(2);
    // The last answer is read again without a call, and its plan goes to the diagnosis.
    expect(planned).toHaveLength(1);
  });

  it.each([
    ['is refused', (answer: string) => answer.replace('"questionCount":1', '"questionCount":3')],
    [
      'cannot be read at all',
      (answer: string) => `لا توجد خطة ${answer.replace(/[{}"[\]]/g, ' ')}`,
    ],
  ])('keeps no private reference of an answer that %s, stored or logged', async (_name, spoil) => {
    // The form the server really mints; the fixture's own references are shorter.
    const minted = JSON.parse(
      JSON.stringify(input).replaceAll('-1-abc123', '-0123456789'),
    ) as typeof input;
    const answer = spoil(v3Answer(minted));
    expect(answer).toContain('q1-0123456789');
    const stored: unknown[] = [];
    const { requests } = await plan({
      v3: true,
      input: minted,
      answers: [answer],
      correction: { onOutlineAnswer: (capture) => void stored.push(capture) },
    });
    expect(requests.length).toBeLessThanOrEqual(2);
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify([stored, mocks.log.mock.calls])).not.toMatch(/q\d+-[0-9a-f]{10}/i);
  });

  it('stops before any call when the lesson is on another instruction profile', async () => {
    const { outcome, requests } = await plan({
      v3: true,
      profile: 'math-board-31',
      answers: [v3Answer(input)],
    });
    expect(outcome).toMatchObject({ code: 'MATH_PLANNER_INPUT_INVALID', retryable: false });
    expect(requests).toEqual([]);
  });

  it('stops before any call when required data is missing', async () => {
    const whole = input.sourceText;
    try {
      input.sourceText = whole.slice(0, whole.indexOf('[[CONTENT_UNIT id=check-2'));
      const { outcome, requests } = await plan({ v3: true, answers: [v3Answer(input)] });
      expect(outcome).toMatchObject({ code: 'MATH_PLANNER_INPUT_INVALID', retryable: false });
      expect(requests).toEqual([]);
    } finally {
      input.sourceText = whole;
    }
  });
});

describe('what never plans with the pair', () => {
  it('is asked for by the one planning function and by no other caller', () => {
    const callers = [
      'lib/server/teaching-package/plan-inserted-book-episode.ts',
      'lib/server/teaching-package/plan-inserted-slide.ts',
      'lib/server/teaching-package/plan-review-prompt.ts',
      'lib/server/teaching-package/regenerate-one-scene.ts',
      'app/api/generate/scene-outlines-stream/route.ts',
    ];
    for (const path of callers)
      expect([
        path,
        /mathPlannerV3|whiteboard-math-lesson-planner-v3|buildMathPlanner/.test(
          readFileSync(path, 'utf8'),
        ),
      ]).toEqual([path, false]);
  });
});
