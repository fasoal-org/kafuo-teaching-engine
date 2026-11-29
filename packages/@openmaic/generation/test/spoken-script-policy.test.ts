/**
 * The shared TTS-ready spoken-script + topic-signposting policy: ONE source
 * rendered into all four Action prompts, after the server register policy,
 * never duplicated by the slide template's own Arabic formula rules, and
 * absent (byte-identical prompts) when the server does not supply it.
 */
import { describe, expect, test } from 'vitest';
import {
  classifySceneTransition,
  generateSceneActions,
  type AICallFn,
  type SceneGenerationContext,
  type SceneOutline,
  type SpokenScriptOptions,
} from '@openmaic/generation';

const SAUDI_POLICY =
  'Server language policy ar-speech-register-2: an Arabic lesson.\n- Every spoken `text` segment: educated white Saudi dialect («طيب»، «خلونا»).';
const MSA_POLICY =
  'Server language policy ar-speech-register-2: an Arabic-language lesson.\n- Every spoken `text` segment: Modern Standard Arabic.';

const ctx: SceneGenerationContext = {
  pageIndex: 3,
  totalPages: 5,
  allTitles: [
    'مقدمة الدرس',
    'قانون نيوتن الأول',
    'القوة المحصلة',
    'مثال على القوة المحصلة',
    'ملخص',
  ],
  previousSpeeches: [
    'طيب، خلونا الحين نتعرف على قانون نيوتن الأول.',
    'وهذا كل شي عن القصور الذاتي.',
  ],
};

const base = { id: 's', description: 'd', keyPoints: ['القوة المحصلة'], order: 3 };
const SCENES: Array<[string, SceneOutline, unknown]> = [
  [
    'slide',
    {
      ...base,
      type: 'slide',
      slideType: 'content',
      contentRole: 'explanation',
      contentKind: 'concept',
      title: 'القوة المحصلة',
    },
    { elements: [] },
  ],
  ['quiz', { ...base, type: 'quiz', title: 'أسئلة على القوة المحصلة' }, { questions: [] }],
  [
    'interactive',
    { ...base, type: 'interactive', title: 'القوة المحصلة' },
    { html: '<div id="w"></div>' },
  ],
  ['pbl', { ...base, type: 'pbl', title: 'مشروع القوة المحصلة' }, {}],
];

async function capturePrompts(
  outline: SceneOutline,
  content: unknown,
  options: {
    spokenScript?: SpokenScriptOptions;
    spokenLanguagePolicy?: string;
    ctx?: SceneGenerationContext;
    resolvedSkills?: Array<{ skillId: string; version: string; definition: string }>;
  },
): Promise<{ system: string; user: string }> {
  let captured = { system: '', user: '' };
  const aiCall: AICallFn = async (system, user) => {
    captured = { system, user };
    return JSON.stringify([{ type: 'text', content: 'طيب، الحين ننتقل لموضوع القوة المحصلة.' }]);
  };
  await generateSceneActions(outline, content as never, aiCall, {
    ctx: options.ctx ?? ctx,
    languageDirective: options.spokenLanguagePolicy ?? 'Teach in English.',
    ...options,
  });
  return captured;
}

async function systemPrompt(
  outline: SceneOutline,
  content: unknown,
  options: { spokenScript?: SpokenScriptOptions; spokenLanguagePolicy?: string },
): Promise<string> {
  return (await capturePrompts(outline, content, options)).system;
}

const saudi = {
  spokenScript: { language: 'arabic', register: 'saudi-white-spoken' },
  spokenLanguagePolicy: SAUDI_POLICY,
} as const;

describe('all four Action prompts receive the ONE shared spoken-script policy', () => {
  test.each(SCENES)(
    '%s: spoken script + signposting in system (after register policy); scene transition in user',
    async (_type, outline, content) => {
      const { system, user } = await capturePrompts(outline, content, saudi);
      const register = system.indexOf('## Spoken Language — Server Policy (highest priority)');
      const script = system.indexOf('## Spoken Script — TTS-ready narration');
      const signposting = system.indexOf('## Topic Signposting');
      expect(register).toBeGreaterThan(-1);
      // The Saudi register policy stays the first, highest-priority rule.
      expect(register).toBeLessThan(script);
      expect(script).toBeLessThan(signposting);
      expect(system).toContain('«إف يساوي إم في إيه»');
      expect(system).not.toContain('**This Scene:**');
      expect(system).not.toContain('{{');
      expect(user).toContain("## This scene's place in the lesson");
      expect(user).toContain('**This Scene:**');
      expect(user).not.toContain('{{');
    },
  );

  test.each(SCENES)(
    '%s: formula rules appear once and never contradict',
    async (_type, outline, content) => {
      const system = await systemPrompt(outline, content, saudi);
      expect(system.split('«سين تربيع»').length - 1).toBe(1);
      // The slide template's own legacy formula block is withheld.
      expect(system).not.toContain('*Formulas — spoken, never printed.*');
      expect(system).not.toContain('*Wording — white Saudi dialect.*');
      expect(system).not.toContain('«تو»'.replace('«', '"'));
    },
  );

  test.each(SCENES)(
    '%s: without the server policy the prompt has no spoken-script block',
    async (_type, outline, content) => {
      const system = await systemPrompt(outline, content, {});
      expect(system).not.toContain('## Spoken Script');
      expect(system).not.toContain('## Topic Signposting');
    },
  );
});

describe('language and register', () => {
  const [, slide, slideContent] = SCENES[0]!;

  test('Saudi lessons get Saudi opening guidance (W3)', async () => {
    const system = await systemPrompt(slide, slideContent, saudi);
    expect(system).toContain('How to open naturally in educated white Saudi Arabic');
    expect(system).toContain('example of the idea, not a phrase to copy');
    expect(system).toContain('«شوفوا معاي الرسمة: هذي القوة المحصلة لما تتعاكس القوى.»');
    expect(system).toContain(SAUDI_POLICY);
  });

  test('subject ARABIC stays MSA: MSA opening guidance, no Saudi opening guidance (W3)', async () => {
    const system = await systemPrompt(slide, slideContent, {
      spokenScript: { language: 'arabic', register: 'msa' },
      spokenLanguagePolicy: MSA_POLICY,
    });
    expect(system).toContain(MSA_POLICY);
    expect(system).toContain('How to open naturally in clear Modern Standard Arabic');
    expect(system).toContain('example of the idea, not a phrase to copy');
    expect(system).not.toContain('educated white Saudi Arabic');
    expect(system).not.toContain('شوفوا معاي');
    expect(system).not.toContain('خلونا نشوف');
    expect(system).not.toContain('white Saudi dialect');
  });

  test('English narration is never told to pronounce formulas in Arabic', async () => {
    const system = await systemPrompt(slide, slideContent, { spokenScript: { language: 'other' } });
    expect(system).toContain('## Spoken Script — TTS-ready narration');
    expect(system).toContain('"x squared"');
    expect(system).toContain('never in Arabic words');
    expect(system).not.toContain('سين تربيع');
    expect(system).not.toContain('إتش اثنين أو');
    expect(system).not.toContain('## Spoken Language — Server Policy');
  });
});

describe('the scene transition the prompt announces', () => {
  const outline = (title: string, extra: Partial<SceneOutline> = {}): SceneOutline => ({
    id: 'o',
    type: 'slide',
    title,
    description: '',
    keyPoints: [],
    order: 1,
    ...extra,
  });
  const at = (pageIndex: number, allTitles: string[]) => ({
    pageIndex,
    totalPages: allTitles.length,
    allTitles,
  });

  test('first page → opening; new title → new topic; shared topic → continuation', () => {
    const titles = [
      'مقدمة',
      'قانون نيوتن الأول',
      'القوة المحصلة',
      'القوة المحصلة على جسم مائل',
      'تابع: القوة المحصلة',
    ];
    expect(classifySceneTransition(outline(titles[0]!), at(1, titles))?.kind).toBe('opening');
    expect(classifySceneTransition(outline(titles[2]!), at(3, titles))?.kind).toBe('new-topic');
    expect(classifySceneTransition(outline(titles[3]!), at(4, titles))?.kind).toBe('continuation');
    expect(classifySceneTransition(outline(titles[4]!), at(5, titles))?.kind).toBe('continuation');
  });

  test('roles: worked example, practice (and every quiz), summary', () => {
    const titles = ['a', 'b'];
    expect(
      classifySceneTransition(outline('b', { contentRole: 'worked_example' }), at(2, titles))?.kind,
    ).toBe('worked-example');
    expect(
      classifySceneTransition(
        outline('b', { contentRole: 'practice', contentKind: 'guided' }),
        at(2, titles),
      )?.kind,
    ).toBe('practice');
    expect(classifySceneTransition(outline('b', { type: 'quiz' }), at(2, titles))?.kind).toBe(
      'practice',
    );
    expect(
      classifySceneTransition(outline('b', { contentRole: 'summary' }), at(2, titles))?.kind,
    ).toBe('summary');
  });

  test('no page context → no transition is asked for', () => {
    expect(classifySceneTransition(outline('x'), undefined)).toBeNull();
  });

  test("the prompt names this scene's transition and the previous opening in user, not system", async () => {
    const [, slide, slideContent] = SCENES[0]!;
    const { system, user } = await capturePrompts(slide, slideContent, saudi);
    expect(system).not.toContain('**This Scene:**');
    expect(system).not.toContain('NEW TOPIC (page 3 of 5)');
    expect(system).not.toContain('open this scene with different wording');
    expect(user).toContain('**This Scene:** NEW TOPIC (page 3 of 5)');
    expect(user).toContain('This is a new topic: «القوة المحصلة»');
    expect(user).not.toContain('The previous scene was «قانون نيوتن الأول»');
    expect(user).toContain('Do not restate or summarise the previous slide');
    expect(user).toContain('open this scene with different wording');
  });

  test('consecutive slides with the same policy and skills share an identical system prompt while scene lines live in user', async () => {
    const resolvedSkills = [
      { skillId: 'lecture-style', version: 'v1', definition: '# Lecture Style\nTeach clearly.' },
    ];
    const slide2: SceneOutline = {
      ...base,
      id: 's2',
      type: 'slide',
      slideType: 'content',
      contentRole: 'explanation',
      contentKind: 'concept',
      title: 'قانون نيوتن الأول',
      order: 2,
      teachingSkills: {
        classification: 'instructional',
        primary: { skillId: 'lecture-style', version: 'v1' },
        supporting: [],
      },
    };
    const slide3: SceneOutline = {
      ...slide2,
      id: 's3',
      title: 'القوة المحصلة',
      order: 3,
    };

    const p2 = await capturePrompts(
      slide2,
      { elements: [] },
      {
        ...saudi,
        resolvedSkills,
        ctx: { ...ctx, pageIndex: 2, previousSpeeches: ['أهلاً يا شباب في درس اليوم.'] },
      },
    );
    const p3 = await capturePrompts(
      slide3,
      { elements: [] },
      {
        ...saudi,
        resolvedSkills,
        ctx: {
          ...ctx,
          pageIndex: 3,
          previousSpeeches: ['طيب، خلونا الحين نتعرف على قانون نيوتن الأول.'],
        },
      },
    );

    expect(p2.system).toBe(p3.system);
    expect(p2.system).not.toContain('**This Scene:**');
    expect(p3.system).not.toContain('**This Scene:**');
    expect(p2.user).toContain('**This Scene:** NEW TOPIC (page 2 of 5)');
    expect(p2.user).toContain('أهلاً يا شباب في درس اليوم.');
    expect(p3.user).toContain('**This Scene:** NEW TOPIC (page 3 of 5)');
    expect(p3.user).toContain('طيب، خلونا الحين نتعرف على قانون نيوتن الأول.');
  });

  test('consecutive slides with different skills share an identical system prefix up to Teaching Skill Authority', async () => {
    const resolvedSkills = [
      { skillId: 'lecture-style', version: 'v1', definition: '# Lecture Style\nTeach clearly.' },
      { skillId: 'feynman-learning', version: 'v1', definition: '# Feynman\nUse analogies.' },
    ];
    const slide2: SceneOutline = {
      ...base,
      id: 's2',
      type: 'slide',
      slideType: 'content',
      contentRole: 'explanation',
      contentKind: 'concept',
      title: 'قانون نيوتن الأول',
      order: 2,
      teachingSkills: {
        classification: 'instructional',
        primary: { skillId: 'lecture-style', version: 'v1' },
        supporting: [],
      },
    };
    const slide3: SceneOutline = {
      ...slide2,
      id: 's3',
      title: 'القوة المحصلة',
      order: 3,
      teachingSkills: {
        classification: 'instructional',
        primary: { skillId: 'feynman-learning', version: 'v1' },
        supporting: [],
      },
    };

    const p2 = await capturePrompts(
      slide2,
      { elements: [] },
      {
        ...saudi,
        resolvedSkills,
        ctx: { ...ctx, pageIndex: 2, previousSpeeches: ['أهلاً يا شباب في درس اليوم.'] },
      },
    );
    const p3 = await capturePrompts(
      slide3,
      { elements: [] },
      {
        ...saudi,
        resolvedSkills,
        ctx: {
          ...ctx,
          pageIndex: 3,
          previousSpeeches: ['طيب، خلونا الحين نتعرف على قانون نيوتن الأول.'],
        },
      },
    );

    const skillIdx2 = p2.system.indexOf('## Teaching Skill Authority');
    const skillIdx3 = p3.system.indexOf('## Teaching Skill Authority');
    expect(skillIdx2).toBeGreaterThan(0);
    expect(skillIdx2).toBe(skillIdx3);
    expect(p2.system.slice(0, skillIdx2)).toBe(p3.system.slice(0, skillIdx3));
    expect(p2.system).not.toContain('**This Scene:**');
    expect(p3.system).not.toContain('**This Scene:**');
    expect(p2.user).toContain('**This Scene:**');
    expect(p3.user).toContain('**This Scene:**');
  });
});
