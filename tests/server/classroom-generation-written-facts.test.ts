import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassroomPersistenceSink } from '@/lib/server/classroom-generation';
import { factUnitsOf } from '@/lib/server/teaching-package/book-fact-coverage';
import { validateAppScene } from '@/lib/document-store/validators';
import type { AppScene } from '@/lib/types/stage';

/**
 * A4 (fact coverage F-W2, the written slide; g5.v12): right after a teaching slide's
 * content is written, the facts its PLAN named and its canvas dropped are written once more,
 * with the book's own sentences as the correction. Same real path as the governed-failures
 * test; only the LLM boundary is stubbed.
 *
 * The facts are lesson 309's (approved snapshot 59): unit 5693 prints «… وهي 300 دوبسون
 * (DU)». A slide whose plan carries that sentence is written by the model without it.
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

const STAGE_ID = 'stage-a4';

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

const flow = [{ stage: 'lesson_introduction', instructions: 'Open the lesson.' }];

/** The book's own sentence of unit 5693: the unit and its normal value. */
const SENTENCE =
  'لقد ساعدت قياسات دوبسون العلماء على تقدير كمية غاز الأوزون التي يجب أن توجد في الجو، وهي 300 دوبسون (DU)';

/** A teaching slide of unit 5693 whose plan carries the sentence. */
const outlines = [
  {
    id: 'o1',
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'explanation' as const,
    title: 'قياس الأوزون',
    description: 'How ozone is measured.',
    keyPoints: [SENTENCE],
    order: 1,
    sourceContentUnitIds: ['5693'],
    teachingStage: { key: 'lesson_introduction', flowIndex: 0 },
    teachingSkills: { classification: 'instructional' as const },
  },
];

const baseInput = {
  requirement: 'Kafuo run',
  pdfContent: { text: 'pdf body', images: [] },
  teachingFlow: flow,
  governed: {
    contract: 'kafuo.teaching-skills.v1',
    teachingModel: { key: 'g5', version: 'g5.v12' },
    flow,
  },
};

const ACTIONS = JSON.stringify([{ type: 'text', content: 'Canonical narration.' }]);

interface Lesson309 {
  units: Array<{ contentUnitId: string; partIndex?: number }>;
  texts: Record<string, string>;
}

/** Lesson 309's fact units, as a g5.v12 run reads them: every listed part unit required. */
const factUnits = (): ReturnType<typeof factUnitsOf> => {
  const lesson = JSON.parse(
    readFileSync(
      join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
      'utf8',
    ),
  ) as Lesson309;
  return factUnitsOf(
    {
      templateVersionId: '7',
      rules: [],
      units: lesson.units.map((unit) =>
        unit.partIndex !== undefined ? { ...unit, required: true } : unit,
      ),
    } as never,
    new Map(Object.entries(lesson.texts)),
  );
};

type Message = { role: string; content: string };

/**
 * The slide writer: its first canvas is `first`, every later one `again`. Every user
 * prompt the slide writer and the narration writer read is kept.
 */
function writer(
  first: string[],
  again: string[],
): { slidePrompts: string[]; actionPrompts: string[] } {
  const slidePrompts: string[] = [];
  const actionPrompts: string[] = [];
  mocks.callLLM.mockImplementation(async (request: { messages: Message[] }) => {
    const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
    const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
    if (/Action Generator/.test(system)) {
      actionPrompts.push(user);
      return { text: ACTIONS };
    }
    if (/^# Slide Content Generator/m.test(system)) {
      slidePrompts.push(user);
      const lines = slidePrompts.length === 1 ? first : again;
      return {
        text: JSON.stringify({
          elements: lines.map((content, index) => ({
            type: 'text',
            content,
            left: 100,
            top: 100 + index * 60,
            width: 600,
            height: 60,
          })),
          remark: '',
        }),
      };
    }
    return { text: '[]' };
  });
  return { slidePrompts, actionPrompts };
}

async function run(input: unknown) {
  const { generateClassroom } = await import('@/lib/server/classroom-generation');
  return generateClassroom(input as never, { baseUrl: '', persistence: sink() }) as Promise<{
    scenes: AppScene[];
    outlines: Array<{ id: string; writtenFactsDropped?: Array<{ unitId: string; fact: string }> }>;
  }>;
}

/** What a slide shows. */
const shown = (scene: AppScene): string =>
  JSON.stringify(
    (scene.content as { canvas?: { elements?: Array<{ content?: string }> } }).canvas?.elements ??
      [],
  );

const WITHOUT = ['ساعدت قياسات دوبسون العلماء على تقدير كمية غاز الأوزون في الجو'];
const WITH = [
  'ساعدت قياسات دوبسون العلماء على تقدير كمية غاز الأوزون في الجو، وهي 300 دوبسون (DU)',
];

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

describe('A4: the written slide, g5.v12 — a fact the plan named and the canvas dropped', () => {
  it('the writer drops «300 DU»: ONE regeneration, its correction the book’s own sentence; the new canvas shows it', async () => {
    const routed = writer(WITHOUT, WITH);

    const result = await run({ ...baseInput, writtenFactUnits: factUnits() });

    // The first canvas kept the scientist and dropped the unit with its value; the second
    // shows it. No third call.
    expect(routed.slidePrompts).toHaveLength(2);
    expect(routed.slidePrompts[0]).not.toContain('Correction Required');
    expect(routed.slidePrompts[1]).toContain('## Correction Required');
    expect(routed.slidePrompts[1]).toContain(
      'اكتب على هذه الشريحة ما يطبعه الكتاب ولم تكتبه الشريحة',
    );
    // The missing fact is the directive, by the book's own words.
    expect(routed.slidePrompts[1]).toContain(`- «${SENTENCE}.»`);
    expect(routed.slidePrompts[1]).toContain('300 دوبسون (DU)');
    // The narration is written once, from the corrected canvas.
    expect(routed.actionPrompts).toHaveLength(1);
    expect(routed.actionPrompts[0]).toContain('300 دوبسون (DU)');
    // The saved slide shows the fact, and nothing is left to record.
    expect(result.scenes).toHaveLength(1);
    expect(validateAppScene(result.scenes[0]!).valid).toBe(true);
    expect(shown(result.scenes[0]!)).toContain('300 دوبسون (DU)');
    expect(result.outlines[0]!.writtenFactsDropped).toBeUndefined();
  });

  it('the writer drops it again: still ONE regeneration, and the fact is recorded on the plan entry', async () => {
    const routed = writer(WITHOUT, WITHOUT);

    const result = await run({ ...baseInput, writtenFactUnits: factUnits() });

    expect(routed.slidePrompts).toHaveLength(2);
    expect(routed.slidePrompts[1]).toContain(`- «${SENTENCE}.»`);
    // A record, never a gate: the scene is saved, and the plan entry names what is missing.
    expect(result.scenes).toHaveLength(1);
    expect(shown(result.scenes[0]!)).not.toContain('300 دوبسون');
    expect(result.outlines[0]!.writtenFactsDropped).toEqual([
      { unitId: '5693', fact: '300 دوبسون (DU)' },
      { unitId: '5693', fact: 'DU' },
    ]);
  });

  it('a canvas that shows the plan’s facts is not rewritten', async () => {
    const routed = writer(WITH, WITH);

    const result = await run({ ...baseInput, writtenFactUnits: factUnits() });

    expect(routed.slidePrompts).toHaveLength(1);
    expect(result.outlines[0]!.writtenFactsDropped).toBeUndefined();
  });

  it('without the lesson’s fact units (every earlier model) nothing is checked: the canvas as written', async () => {
    const routed = writer(WITHOUT, WITH);

    const result = await run(baseInput);

    expect(routed.slidePrompts).toHaveLength(1);
    expect(shown(result.scenes[0]!)).not.toContain('300 دوبسون');
    expect(result.outlines[0]).not.toHaveProperty('writtenFactsDropped');
  });
});
