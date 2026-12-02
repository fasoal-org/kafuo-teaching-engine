/**
 * Experiment C5.6 (owner, 1 Dec 2026, N1 narration): on a g5.v13 MATH run a slide's narration
 * reads no other narration, so narrations run side by side and the loop commits every Scene
 * in plan order. Every other run keeps the serial loop and today's prompts, word for word.
 *
 * Real path: outline LLM stub → REAL generateSceneContent → REAL generateSceneActions →
 * REAL createSceneWithActions. Only the LLM boundary and the retry DELAYS are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ClassroomGenerationProgress,
  ClassroomPersistenceSink,
} from '@/lib/server/classroom-generation';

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
    // Delay-compressing wrapper around the REAL retry loop.
    withGenerationRetry: <T>(
      operation: (attempt: number) => Promise<T>,
      options: Parameters<typeof original.withGenerationRetry>[1],
    ) => original.withGenerationRetry(operation, { ...options, baseDelayMs: 1, maxDelayMs: 1 }),
  };
});
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const STAGE_ID = 'stage-c56';
const sink = (): ClassroomPersistenceSink => ({
  reserve: async (buildStage) => ({ id: STAGE_ID, stage: buildStage(STAGE_ID) }),
  persist: async ({ id, stage, scenes }) => ({
    id,
    url: '',
    stage,
    scenes,
    createdAt: '2026-12-02T00:00:00.000Z',
  }),
  release: async () => {},
});

const flow = [
  { stage: 'lesson_introduction', instructions: 'Open the lesson.' },
  { stage: 'outcome_teaching_cards', instructions: 'Consolidate the outcome.' },
];
const PAGES = 6;
const outlines = Array.from({ length: PAGES }, (_unused, index) => ({
  id: `c56o${index + 1}`,
  type: 'slide' as const,
  slideType: 'content' as const,
  contentRole: 'explanation' as const,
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

const G5_V13 = { key: 'g5', version: 'g5.v13' };
const G5_V12 = { key: 'g5', version: 'g5.v12' };
const inputFor = (
  teachingModel: { key: string; version: string },
  subjectCode: string,
  language: string,
) => ({
  requirement: 'C5.6 narration',
  pdfContent: { text: 'pdf body', images: [] },
  language,
  subjectCode,
  teachingFlow: flow,
  governed: { contract: 'kafuo.teaching-skills.v1', teachingModel, flow },
});

// `SUGGESTED_PAGE_OPENERS` of packages/@openmaic/generation/src/narration-script.ts, by page
// number: the barrel does not export it, and the list is pinned here on purpose.
const OPENERS = ['الحين', 'هذي', 'كذا', 'بعدين', 'عندنا', 'عشان', 'يطلع معنا'];
const suggestedPageOpener = (pageIndex: number) => OPENERS[(pageIndex - 1) % OPENERS.length]!;

const ACTIONS_PROMPT = /^# (Slide|Quiz|Interactive|PBL).*Action Generator/m;
const SPEECH = 'الحين نشوف النقطة الأولى كذا.';
const contentOf = (page: number) =>
  JSON.stringify({
    elements: [
      {
        type: 'text',
        content: `<p><strong>Term ${page}</strong></p><p>Body of page ${page}</p>`,
        left: 100,
        top: 100,
        width: 600,
        height: 60,
      },
    ],
    remark: '',
  });

interface Call {
  kind: 'content' | 'narration';
  page: number;
  start: number;
  end: number;
  prompt: string;
}

/**
 * The stubbed model. A content call answers the page it is asked for (found by its title);
 * a narration call answers one spoken segment (found by its page position). `narrationDelay`
 * is the narration's duration in ms; `narrationFailsOnPage` makes that page's narration call
 * throw.
 */
function stub(script: { narrationDelay: (page: number) => number; narrationFailsOnPage?: number }) {
  const calls: Call[] = [];
  const t0 = performance.now();
  let narrationInFlight = 0;
  let narrationMaxInFlight = 0;
  mocks.callLLM.mockImplementation(
    async (request: { messages: Array<{ role: string; content: string }> }) => {
      const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
      const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
      const kind = ACTIONS_PROMPT.test(system) ? 'narration' : 'content';
      const page =
        kind === 'narration'
          ? /Position: This is the FIRST page/.test(user)
            ? 1
            : /Position: This is the LAST page/.test(user)
              ? PAGES
              : Number(/Position: Page (\d+) of/.exec(user)?.[1] ?? 0)
          : Number(/\*\*Title\*\*: Page (\d+)/.exec(user)?.[1] ?? 0);
      const call: Call = { kind, page, start: performance.now() - t0, end: -1, prompt: user };
      calls.push(call);
      if (kind === 'narration') {
        narrationInFlight += 1;
        narrationMaxInFlight = Math.max(narrationMaxInFlight, narrationInFlight);
      }
      const wait = kind === 'narration' ? script.narrationDelay(page) : 5;
      try {
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (kind === 'narration' && script.narrationFailsOnPage === page) {
          throw new Error(`narration route down on page ${page}`);
        }
        return {
          text:
            kind === 'narration'
              ? JSON.stringify([{ type: 'text', content: SPEECH }])
              : contentOf(page),
        };
      } finally {
        call.end = performance.now() - t0;
        if (kind === 'narration') narrationInFlight -= 1;
      }
    },
  );
  return {
    calls,
    narration: () => calls.filter((call) => call.kind === 'narration'),
    narrationMaxInFlight: () => narrationMaxInFlight,
  };
}

async function run(input: ReturnType<typeof inputFor>) {
  mocks.generateSceneOutlinesFromRequirements.mockResolvedValue({
    success: true,
    data: { languageDirective: 'Write in the lesson language.', outlines },
  });
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  const progress: ClassroomGenerationProgress[] = [];
  const result = await generateClassroom(input as never, {
    baseUrl: '',
    persistence: sink(),
    onProgress: (event) => {
      progress.push({ ...event });
    },
  });
  return { result: result as { scenes: Array<{ title: string }> }, progress };
}

/** The "already shown" block of one narration prompt: the taughtSoFar list of the pages before. */
function shownBlock(prompt: string): string[] | null {
  const lines = prompt.split('\n');
  const first = lines.findIndex((line) => line.startsWith('Already shown on earlier pages'));
  if (first < 0) return null;
  const block: string[] = [];
  for (
    let index = first;
    index < lines.length && (index === first || lines[index]!.startsWith('  '));
    index += 1
  ) {
    block.push(lines[index]!);
  }
  return block;
}

const PREVIOUS_PAGE_LABEL = 'Previous page (title and what it showed), for the transition:';
const TODAY_VARIETY = "the previous scene's narration included";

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
});

describe('C5.6: a g5.v13 MATH run narrates slides side by side and commits in plan order', () => {
  it('narrations overlap (the first page answers last) and the Scenes are still committed in plan order', async () => {
    // Page 1 is the slowest narration, page 6 the fastest: a serial loop would show max 1.
    const routed = stub({ narrationDelay: (page) => (PAGES + 1 - page) * 20 });
    const { result, progress } = await run(inputFor(G5_V13, 'MATH', 'en'));

    expect(routed.narrationMaxInFlight()).toBe(4);
    expect(routed.narration().map((call) => call.page)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.scenes.map((scene) => scene.title)).toEqual(
      outlines.map((outline) => outline.title),
    );
    // Progress never moves backwards, and the "Generated" counts still climb in order.
    const values = progress.map((event) => event.progress);
    expect(values.every((value, index) => index === 0 || value >= values[index - 1]!)).toBe(true);
    expect(
      progress.flatMap(
        (event) => /^Generated (\d+)\/\d+ scenes/.exec(event.message)?.slice(1) ?? [],
      ),
    ).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it("a slide's narration prompt carries the previous page from its outline and a fixed opener, never another narration", async () => {
    const routed = stub({ narrationDelay: () => 5 });
    await run(inputFor(G5_V13, 'MATH', 'ar'));
    const prompts = new Map(routed.narration().map((call) => [call.page, call.prompt]));

    expect([...prompts.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const [page, prompt] of prompts) {
      expect(prompt).not.toContain('Previous page speech');
      expect(prompt).not.toContain(TODAY_VARIETY);
      if (page === 1) {
        expect(prompt).not.toContain(PREVIOUS_PAGE_LABEL);
        expect(prompt).not.toContain('For variety, open this scene with');
        continue;
      }
      expect(prompt).toContain(`${PREVIOUS_PAGE_LABEL}\n  Page ${page - 1}\n  - Point ${page - 1}`);
      expect(prompt).toContain(`For variety, open this scene with «${suggestedPageOpener(page)}»`);
    }
    // Neighbouring pages never share an opener.
    const openers = [...prompts].map(([page]) => suggestedPageOpener(page));
    expect(openers.every((opener, index) => index === 0 || opener !== openers[index - 1])).toBe(
      true,
    );
  });

  it('taughtSoFar is the serial loop’s: the same "already shown" list on every page', async () => {
    const pooled = stub({ narrationDelay: (page) => (PAGES + 1 - page) * 20 });
    await run(inputFor(G5_V13, 'MATH', 'en'));
    // C5.15: the serial reference is a g5.v13 non-MATH run (taughtSoFar is g5.v13 only).
    const serial = stub({ narrationDelay: () => 5 });
    await run(inputFor(G5_V13, 'PHYSICS', 'en'));

    const shown = (calls: Call[]) =>
      Object.fromEntries(calls.map((call) => [call.page, shownBlock(call.prompt)]));
    const pooledShown = shown(pooled.narration());
    const serialShown = shown(serial.narration());
    expect(pooledShown).toEqual(serialShown);
    expect(pooledShown[1]).toBeNull();
    expect(pooledShown[6]).toEqual([
      'Already shown on earlier pages of this lesson (read from the generated slides; it says what was shown, never that the learner understood or answered anything). Build on it: refer back where it helps, do not re-teach a definition or re-read a symbol list already given, and say each symbol and term the same way as before:',
      '  1. Page 1 — shown: Term 1',
      '  2. Page 2 — shown: Term 2',
      '  3. Page 3 — shown: Term 3',
      '  4. Page 4 — shown: Term 4',
      '  5. Page 5 — shown: Term 5',
    ]);
  });

  // C5.15 (code review HIGH-2, owner 2 Dec 2026): the C2 context never reaches an older model.
  it('a g5.v12 run gets no taughtSoFar: no "already shown" list, the old outline header and the 150-character speech tail', async () => {
    const routed = stub({ narrationDelay: () => 5 });
    await run(inputFor(G5_V12, 'MATH', 'en'));
    const prompts = routed.narration().map((call) => call.prompt);
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) {
      expect(shownBlock(prompt)).toBeNull();
      expect(prompt).not.toContain('Course Outline (planned pages):');
    }
    const tail = prompts
      .map(
        (prompt) =>
          /Previous page speech \(for transition reference\):\n {2}"\.\.\.([^"]*)"/.exec(
            prompt,
          )?.[1],
      )
      .find((text): text is string => text !== undefined);
    if (tail !== undefined) expect(tail.length).toBeLessThanOrEqual(150);
  });

  it('a failed narration fails the run and starts no narration past the pool', async () => {
    const routed = stub({
      narrationDelay: (page) => (PAGES + 1 - page) * 20,
      narrationFailsOnPage: 2,
    });
    await expect(run(inputFor(G5_V13, 'MATH', 'en'))).rejects.toThrow(
      'narration route down on page 2',
    );

    const narrated = routed.narration().map((call) => call.page);
    expect(narrated).toContain(1);
    expect(narrated).not.toContain(5);
    expect(narrated).not.toContain(6);
    expect(narrated.length).toBeLessThanOrEqual(4);
  });
});

describe('C5.6: every other run keeps the serial narration and today’s prompts', () => {
  const others: Array<[string, { key: string; version: string }, string]> = [
    ['g5.v12 MATH', G5_V12, 'MATH'],
    ['g5.v13 CHEMISTRY', G5_V13, 'CHEMISTRY'],
  ];

  for (const [label, teachingModel, subjectCode] of others) {
    it(`${label}: one narration at a time, each after the previous page's`, async () => {
      const routed = stub({ narrationDelay: (page) => (PAGES + 1 - page) * 20 });
      const { result } = await run(inputFor(teachingModel, subjectCode, 'ar'));

      expect(routed.narrationMaxInFlight()).toBe(1);
      const narrations = routed.narration();
      for (let index = 1; index < narrations.length; index += 1) {
        expect(narrations[index]!.start).toBeGreaterThanOrEqual(narrations[index - 1]!.end);
      }
      expect(result.scenes.map((scene) => scene.title)).toEqual(
        outlines.map((outline) => outline.title),
      );
      for (const call of narrations) {
        expect(call.prompt).not.toContain(PREVIOUS_PAGE_LABEL);
        expect(call.prompt).not.toContain('For variety, open this scene with');
        if (call.page === 1) expect(call.prompt).not.toContain('Previous page speech');
        else {
          expect(call.prompt).toContain('Previous page speech (for transition reference):');
          expect(call.prompt).toContain(`  "...${SPEECH.slice(-300)}"`);
          expect(call.prompt).toContain(TODAY_VARIETY);
        }
      }
    });
  }

  it('a failed narration stops the run at that Scene, as before', async () => {
    const routed = stub({ narrationDelay: () => 5, narrationFailsOnPage: 2 });
    await expect(run(inputFor(G5_V12, 'MATH', 'en'))).rejects.toThrow(
      'narration route down on page 2',
    );
    expect(routed.narration().map((call) => call.page)).toEqual([1, 2]);
  });
});
