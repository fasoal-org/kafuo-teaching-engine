// Mathematics teaching experience plan (20 Dec 2026). The pins in
// `whiteboard-instructions.test.ts` stay untouched. This file pins what a
// whiteboard instruction profile may and may not change.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { whiteboardInstructionFeatures, whiteboardInstructionProfiles } from '@openmaic/generation';
import {
  generateClassroomWhiteboardEpisode,
  type ClassroomWhiteboardWriterOptions,
} from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import type { SceneOutline } from '@/lib/types/generation';

const subjects = {
  MATH: ['mathematics-academic-teaching', 'v6'],
  PHYSICS: ['physics-conceptual-teaching', 'v4'],
  CHEMISTRY: ['chemistry-scientific-teaching', 'v5'],
  ARABIC: ['arabic-language-teaching', 'v1'],
  BIOLOGY: ['biology-structured-teaching', 'v1'],
} as const;
type Subject = keyof typeof subjects;

const formats = ['episode', 'episode_checks', 'episode_reports', 'episode_checks_reports'] as const;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

// The real g5.v16 objective Flow per subject, as the existing pins read it.
function objective(subject: Subject) {
  return {
    teachingModelKey: 'g5',
    teachingModelVersion: 'g5.v16',
    stageKey: 'outcome_visual_explanations',
    flowIndex: 1,
    instructions: readFileSync(
      'tests/fixtures/whiteboard-writer/g5-v16-' + subject.toLowerCase() + '.txt',
      'utf8',
    ).trimEnd(),
  };
}

async function capture(
  subject: Subject,
  format: (typeof formats)[number],
  scene: Partial<SceneOutline> = {},
  overrides: Partial<ClassroomWhiteboardWriterOptions> = {},
) {
  const [skillId, version] = subjects[subject];
  const primary = { skillId, version };
  const definition = readFileSync(
    `skills/agent-runtime/${skillId}/versions/${version}/SKILL.md`,
    'utf8',
  );
  const policy = resolveSpeechRegisterPolicy({
    language: 'ar',
    subjectCode: subject,
    teachingModelVersion: 'g5.v16',
  })!;
  const reuse = vi.fn().mockResolvedValue(null);
  const stop = new Error('Captured before dispatch');
  const call = vi
    .fn<Parameters<typeof generateClassroomWhiteboardEpisode>[1]>()
    .mockRejectedValue(stop);
  await expect(
    generateClassroomWhiteboardEpisode(
      {
        id: 'outline',
        type: 'whiteboard-episode',
        order: 2,
        title: 'ميل المستقيم',
        teachingRole: 'explanation',
        description: 'Explains the process',
        keyPoints: [],
        sourceContentUnitIds: ['line'],
        teachingSkills: { classification: 'instructional', primary },
        ...scene,
      },
      call,
      {
        episodeId: 'episode',
        language: 'ar-SA',
        digitStyle: 'arabic-indic',
        registerPolicy: policy,
        languageDirective: policy.directive,
        spokenLanguagePolicy: policy.directive,
        subjectCode: subject,
        spokenScript: {
          language: 'arabic',
          register: policy.register,
          chemicalSymbolsByName: true,
          oneSlideCheckPauseRule: subject === 'MATH',
        },
        scientificIssueReporting: format.endsWith('reports'),
        questions: format.includes('checks') ? { required: false, items: [], subject } : undefined,
        sacredText: { mode: 'short', quotes: [] },
        resolvedSkills: [{ ...primary, definition }],
        ctx: {
          pageIndex: 2,
          totalPages: 3,
          allTitles: ['الجبر', 'ميل المستقيم', 'خاتمة'],
          previousSpeeches: [],
        },
        flowContext: objective(subject),
        recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
        ...overrides,
      },
    ),
  ).rejects.toBe(stop);
  expect(call).toHaveBeenCalledTimes(1);
  const [, system, user, sent] = call.mock.calls[0]!;
  expect(sent).toBe(format);
  const keys = reuse.mock.calls.map(([input]) => input as [string, string]);
  return { system, user, keys };
}

// Plan P0-T05. Captured at 0eb268c2, before any profile exists: the SHA-256 of
// the system and the user string of one mathematics explanation episode per
// output format. The first recovery lookup is exactly that pair.
const baselineMath: Record<(typeof formats)[number], readonly [string, string]> = {
  episode: [
    '7f82057f3d9b91cdd59c325af86d3f6b12e4eaa5635c9118dba50769c7132d4a',
    'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
  ],
  episode_checks: [
    '597ecfd14449b057a5e5b522d8efef1799d27b110beb60da14a5ccc991a7817f',
    '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
  ],
  episode_reports: [
    '326b9c26d14b9185b19ded7e1574ffa78bfe2b5c48a3eb034a3a94b26d7898db',
    'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
  ],
  episode_checks_reports: [
    '79efc1e8ad8ea86be61c4f3dc1a0e3d7a4dd231620d8eaf3c920253622d43334',
    '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
  ],
};

async function mathKeys(overrides: Partial<ClassroomWhiteboardWriterOptions> = {}) {
  const seen: Record<string, readonly [string, string]> = {};
  for (const format of formats) {
    const { system, user, keys } = await capture('MATH', format, {}, overrides);
    expect(keys[0]).toEqual([system, user]);
    seen[format] = [hash(system), hash(user)];
  }
  return seen;
}

it('replays a baseline mathematics episode on its first lookup in every format', async () => {
  expect(await mathKeys()).toEqual(baselineMath);
});

// Plan §15.5 rows 1 to 5 and 13: an attempt with no label, with the mechanism
// rehearsal profile, or with a label this build does not know, sends and looks
// up exactly the baseline pair.
it.each([undefined, 'math-board-0', 'math-board-999'])(
  'keeps the baseline bytes for the label %s',
  async (whiteboardInstructionProfile) => {
    expect(await mathKeys({ whiteboardInstructionProfile })).toEqual(baselineMath);
  },
);

// Row 14 and negative test N8: a label changes nothing for another subject,
// and no historical lookup candidate moves or changes.
it.each(['PHYSICS', 'CHEMISTRY', 'ARABIC', 'BIOLOGY'] as const)(
  'ignores a label on %s and leaves every lookup candidate in place',
  async (subject) => {
    for (const format of formats) {
      const plain = await capture(subject, format);
      for (const whiteboardInstructionProfile of whiteboardInstructionProfiles()) {
        const labelled = await capture(subject, format, {}, { whiteboardInstructionProfile });
        expect(labelled.system).toBe(plain.system);
        expect(labelled.user).toBe(plain.user);
        expect(labelled.keys).toEqual(plain.keys);
      }
    }
  },
);

it('leaves every historical mathematics lookup candidate in place under any profile', async () => {
  for (const format of formats) {
    const plain = await capture('MATH', format);
    for (const whiteboardInstructionProfile of whiteboardInstructionProfiles()) {
      const labelled = await capture('MATH', format, {}, { whiteboardInstructionProfile });
      // The live pair may differ. The recovery inputs behind it never do.
      const history = (keys: [string, string][]) =>
        keys.filter((key) => key[0] !== keys[0]![0] || key[1] !== keys[0]![1]);
      expect(history(labelled.keys).slice(-history(plain.keys).length)).toEqual(
        history(plain.keys),
      );
      expect(labelled.keys.at(-6)).toEqual(plain.keys.at(-6));
      expect(labelled.keys.at(-7)).toEqual(plain.keys.at(-7));
    }
  }
});

// ---------------------------------------------------------------------------
// Profiles that change the instruction text. Each has its OWN pins. The baseline
// pins above, and every pin in `whiteboard-instructions.test.ts`, never move.
// ---------------------------------------------------------------------------

const teachingProfiles = whiteboardInstructionProfiles().filter(
  (profile) => whiteboardInstructionFeatures(profile)?.teaching,
);

// Per profile and format: system code points, SHA-256 of the system string and of the
// user string. A released profile's row never changes: a correction is a new profile.
const profilePins: Record<
  string,
  Record<(typeof formats)[number], readonly [number, string, string]>
> = {
  'math-board-1': {
    // Phases 3 and 4 of the plan share this profile. The rows of all three profiles were
    // set at the end of the run, before any attempt was admitted on a profile.
    episode: [
      42233,
      '3c0c37b8fd8bf2426a6fddc3a5a70c85aeb57fb3e1b0b9a8d545015111ffb5cc',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      42522,
      'fcacd8cc22cfe8d40d9b2a88284ff59b5bd4b972f65e8e0395d1c081f851f4c9',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
    episode_reports: [
      42830,
      'd9a62d6aeb7df0900f9ec7038b2805249b5b639164efc160d18c25deed47745a',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks_reports: [
      43119,
      'd43b1656cd8f3335cda4acf61221e017961d9b7c4fe74c121444814420727492',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
  },
  'math-board-2': {
    episode: [
      43558,
      '15a9964efc1712e554eb7b9babdd34d65e5504c00a1af05c1d6e4cad1cf04e9f',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      43847,
      'd13dd416625973331ff90674c82cb34b5fa7742af6b6cbb84de79ebf2b722ad3',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
    episode_reports: [
      44155,
      'd7c189a898312bb67c0e93272cbc4e4bdd010b5a6ca0d80aa199ebd6ce053aa9',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks_reports: [
      44444,
      'f68b854cec131ba183f29b9a795b0f0bdfc6153bbfe76e0aa5f9d3e153736872',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
  },
  // The first profile whose user string differs from the baseline, in the two formats
  // that carry check instructions.
  'math-board-3': {
    episode: [
      43783,
      '753a5b7f36cea435bab7d0b51b9733a96b1d7168f5b18556cea4651544e97a88',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      44072,
      '4ef690ceb11a6dcf44c6227616d84e882c77da1bf80fa185d55bdd7c4f2b066b',
      '1a4ac13d47511d108b50257ed3c05e8ef2e240a3d4f325b956fa805e0eca18fb',
    ],
    episode_reports: [
      44380,
      'b8a551c4894eee8d0f94ce385cd1510f024e569551584fe84af8e92806fbe091',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks_reports: [
      44669,
      '98dc1a06013cab102f157a1fb3eefcde42d3c033299318eaaa32bee43f1e351b',
      '1a4ac13d47511d108b50257ed3c05e8ef2e240a3d4f325b956fa805e0eca18fb',
    ],
  },
};

// The baseline's system sizes for the same four captures, so a profile's growth can be
// read straight from the two tables.
const baselineSizes = {
  episode: 40212,
  episode_checks: 40501,
  episode_reports: 40809,
  episode_checks_reports: 41098,
};

it('records the baseline sizes the profiles are compared with', async () => {
  const seen: Record<string, number> = {};
  for (const format of formats)
    seen[format] = Array.from((await capture('MATH', format)).system).length;
  expect(seen).toEqual(baselineSizes);
});

it.each(teachingProfiles)('pins the %s instructions in every format', async (profile) => {
  const seen: Record<string, readonly [number, string, string]> = {};
  for (const format of formats) {
    const { system, user, keys } = await capture(
      'MATH',
      format,
      {},
      { whiteboardInstructionProfile: profile },
    );
    // A labelled attempt looks its own text up first.
    expect(keys[0]).toEqual([system, user]);
    expect(system).not.toMatch(/\{\{|\{\{\/if/);
    seen[format] = [Array.from(system).length, hash(system), hash(user)];
  }
  expect(seen).toEqual(profilePins[profile]);
});

// Negative test N7: a reply saved under one set of instructions is never replayed for
// another. Neither side's live pair is among the other's lookup candidates.
it.each(teachingProfiles)(
  'never shares a saved reply between %s and the baseline',
  async (profile) => {
    const same = (a: readonly string[], b: readonly string[]) => a[0] === b[0] && a[1] === b[1];
    for (const format of formats) {
      const plain = await capture('MATH', format);
      const labelled = await capture('MATH', format, {}, { whiteboardInstructionProfile: profile });
      expect(labelled.keys.some((key) => same(key, plain.keys[0]!))).toBe(false);
      expect(plain.keys.some((key) => same(key, labelled.keys[0]!))).toBe(false);
      for (const other of teachingProfiles.filter((name) => name !== profile)) {
        const sibling = await capture('MATH', format, {}, { whiteboardInstructionProfile: other });
        expect(labelled.keys.some((key) => same(key, sibling.keys[0]!))).toBe(false);
      }
    }
  },
);

it.each(teachingProfiles)(
  'teaches the %s concept order and keeps every protection',
  async (profile) => {
    const plain = await capture('MATH', 'episode_checks');
    const { system, user } = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    // The user message of an explanation episode is unchanged by the teaching rules.
    if (!whiteboardInstructionFeatures(profile)!.thinkingStops) expect(user).toBe(plain.user);

    const replaced: [baseline: string, revised: string][] = [
      [
        'Introduce an idea with at most two short, source-grounded sentences in total',
        'Prepare a new idea briefly from the source: what is coming, why it is useful and the one prerequisite it needs. Give none of its meaning and no dependent example before its statement.',
      ],
      [
        'Within the first minute state the new concept, rule or law as printed.',
        'State the new concept, rule or law as printed at its assigned point, right after the brief preparation.',
      ],
      [
        'Explaining what its content means is not an addition. Apply a subject method',
        'Explaining what its content means is not an addition, nor is a calculation from its own numbers said as an illustration.',
      ],
      [
        'Teach every assigned caution, study tip, real-life link, main idea,',
        'Teach every assigned caution, study tip, main idea,',
      ],
      [
        'said as an analogy, with the point where it stops being true, and one qualitative',
        'said as an analogy, with the point where it stops being true when a real misunderstanding is likely, and one qualitative',
      ],
    ];
    for (const [baseline, revised] of replaced) {
      expect(plain.system.split(baseline), baseline).toHaveLength(2);
      expect(plain.system, revised).not.toContain(revised);
      expect(system.split(revised), revised).toHaveLength(2);
      expect(system, baseline).not.toContain(baseline);
    }
    for (const added of [
      'Use a real-life link only when it supports the mathematics it is printed beside. Otherwise omit it.',
      'For a new concept: a brief preparation, the official statement complete and boxed',
      'The preparation recalls the prerequisite only, never the new idea in other words.',
      'said as trying it with numbers and never as printed',
      "never from a learner task's data, never before an attempt, omitted when unsure",
      'When a task asks for all items that meet a condition, give at the authorized reveal every item you can justify',
      'A number line or a fraction bar is an exact representation, not an analogy.',
    ]) {
      expect(system.split(added), added).toHaveLength(2);
      expect(plain.system, added).not.toContain(added);
    }
    // Every protection the profile must not touch is still there, exactly once.
    for (const kept of [
      'Teacher monologue only.',
      'Never praise an unseen answer',
      'Omit general information from speech and ink',
      'box the term and complete formal definition',
      "book's exact wording, including every qualifier, both in the box",
      'Do not advance a later formal definition',
      "At the book's assigned point, before dependent examples, analogies or applications",
      'attach a check to the question step',
      'do not name the method or the result before the attempt',
      'Never steer, hint or show solution steps',
      'Only after the stop and when the plan authorizes it',
      'Never fabricate facts, names, dates, measurements, results',
      'Use them with verified geometry only, and never guess bounds.',
      'Before solving a new type or a multi-stage problem, write a short plan',
      'Write each meaningful transformation on its own line even on repeats.',
      'withhold all solution guidance until the authorized reveal after all required stops',
      'Never invent misconceptions, claim frequency or attribute a mistake or reply to the learner.',
      'Recheck the corrections and their dependencies against the available evidence.',
    ])
      expect(system.split(kept), kept).toHaveLength(2);
  },
);

it.each(teachingProfiles)(
  'renders every role of %s and keeps the role selection',
  async (profile) => {
    for (const teachingRole of ['explanation', 'worked_example', 'practice', 'summary'] as const) {
      const { system } = await capture(
        'MATH',
        'episode_checks_reports',
        { teachingRole },
        { whiteboardInstructionProfile: profile },
      );
      expect(system).not.toMatch(/\{\{|\{\{\/if/);
      expect(system).toContain('## Mathematics method — HOW this episode teaches');
      const role = system.split('### Role')[1]!.split('\n## ')[0]!;
      expect([...role.matchAll(/^- \*\*(.+?):\*\*/gm)].map((match) => match[1])).toEqual([
        {
          explanation: 'Explanation',
          worked_example: 'Worked example',
          practice: 'Check understanding / practice',
          summary: 'Summary',
        }[teachingRole],
      ]);
    }
  },
);

it.each(teachingProfiles)(
  'presents a real-life link under %s only when it supports the mathematics',
  async (profile) => {
    const cited = {
      readingSources: [{ id: 'line', subtype: 'REAL_WORLD_LINK', text: 'ملاحظة من واقع الحياة.' }],
    };
    const plain = await capture(
      'MATH',
      'episode_checks',
      { teachingRole: 'worked_example' },
      cited,
    );
    const { system } = await capture(
      'MATH',
      'episode_checks',
      { teachingRole: 'worked_example' },
      { ...cited, whiteboardInstructionProfile: profile },
    );
    const standard =
      "- Present «الربط مع الحياة» (REAL_WORLD_LINK) alongside its exercise or idea in one or two lines using the book's numbers, respecting Learner tasks.\n";
    expect(plain.system).toContain(standard);
    expect(system).not.toContain(standard);
    expect(system).toContain(
      'respecting Learner tasks, only when it supports the mathematics of that element. Otherwise leave it out of speech and ink.',
    );
  },
);

// Phase 4 (plan rule L08). The prohibition-shaped humor paragraph becomes teacher
// presence for a profile. Every limit of the original paragraph is still there.
const humorLimits = [
  'It stays respectful and age-appropriate',
  'never mocks a learner, a group, a region or a way of speaking',
  'never touches a Quran verse, a hadith or a religious matter',
  'never changes, blurs or exaggerates the scientific meaning, a value or a definition',
  'never hints at an answer the learner has not yet attempted',
  'is left out wherever it would distract from a difficult step',
  'Never force a joke or add one by habit.',
  'A lesson may have none.',
  'Never copy them mechanically.',
];

it.each(teachingProfiles)(
  'gives %s a teacher presence paragraph that keeps every humor limit',
  async (profile) => {
    const plain = await capture('MATH', 'episode_checks');
    const { system } = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    const policy = (text: string) =>
      text.slice(
        text.indexOf('## Spoken Language — Server Policy (Highest Priority)'),
        text.indexOf('## Spoken Script'),
      );
    const classroom = (text: string, heading: string) => {
      const block = policy(text);
      expect(block.split(heading), heading).toHaveLength(2);
      return block.slice(block.indexOf(heading));
    };
    const before = classroom(plain.system, '### Educational Humor');
    const after = classroom(system, '### Teacher Presence and Humor');
    // The register rules above the paragraph are the same text.
    expect(policy(system).slice(0, -after.length)).toBe(
      policy(plain.system).slice(0, -before.length),
    );
    expect(Array.from(before)).toHaveLength(1308);
    // The replacement is not longer than what it replaces.
    expect(Array.from(after).length).toBeLessThanOrEqual(Array.from(before).length);
    for (const limit of humorLimits) {
      expect(before.split(limit), limit).toHaveLength(2);
      expect(after.split(limit), limit).toHaveLength(2);
    }
    expect(after).toContain('Sound like a patient teacher the class enjoys');
    expect(after).toContain('after the idea has landed');
    expect(after).toContain('a callback to a line said earlier,');
    expect(after).not.toContain('Light educational humor is welcome');
    expect(system).not.toContain('### Educational Humor');
    expect(plain.system).not.toContain('### Teacher Presence and Humor');
    // No quota, no form of address that assumes the audience, no promise of ease.
    expect(system).not.toContain('يا شباب');
    expect(system).not.toMatch(/at least (?:one|two|\d+) (?:joke|playful)/i);
  },
);

// P4-T04: the writer's opening rules agree with the profile's hook-first plan.
it.each(teachingProfiles)('keeps the opening rules of %s consistent', async (profile) => {
  const { system } = await capture(
    'MATH',
    'episode_checks',
    {},
    {
      whiteboardInstructionProfile: profile,
      readingSources: [{ id: 'line', subtype: 'LESSON_OPENER', text: 'لماذا؟ سؤال الكتاب.' }],
      ctx: {
        pageIndex: 1,
        totalPages: 3,
        allTitles: ['ميل المستقيم', 'أمثلة', 'خاتمة'],
        previousSpeeches: [],
      },
    },
  );
  expect(system).toContain(
    'Opening episode: greet once (the only greeting of the session) and introduce the lesson or its first topic by name.',
  );
  expect(system).toContain(
    "pose the textbook's exact question without answering or adding a story.",
  );
  expect(system).toContain('Resolve it explicitly on those same numbers only when authorized.');
  expect(system).not.toContain('Within the first minute');
  expect(system).not.toContain('at most two short, source-grounded sentences');
});

// One plain mathematics episode answered once by a stubbed model, through the real writer
// path with the Saudi register policy on. No model, speech or image service is called.
const plainSentences = [
  'ننتقل الحين لميل المستقيم.',
  'الميل يقول لنا وش مقدار ميلان المستقيم.',
  'نشوف الارتفاع ونقسمه على المسافة الأفقية، وكذا يطلع معنا الميل.',
];
const plainAnswer = (ops: Record<string, unknown>[]) =>
  JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      lang: 'ar-SA',
      title: 'ميل المستقيم',
      steps: [
        {
          title: 'معنى الميل',
          say: plainSentences.join(' '),
          sentences: plainSentences.map((text, i) => ({ id: 's' + i, text })),
          ops,
        },
      ],
    },
  });
async function writeOnce(
  profile: string | undefined,
  ops: Record<string, unknown>[],
  scene: Partial<SceneOutline> = {},
  extra: Partial<ClassroomWhiteboardWriterOptions> = {},
  /** How many times the stubbed model is expected to be called. */
  calls = 1,
) {
  const [skillId, version] = subjects.MATH;
  const primary = { skillId, version };
  const policy = resolveSpeechRegisterPolicy({
    language: 'ar',
    subjectCode: 'MATH',
    teachingModelVersion: 'g5.v16',
  })!;
  const call = vi
    .fn<Parameters<typeof generateClassroomWhiteboardEpisode>[1]>()
    .mockResolvedValue(plainAnswer(ops));
  const onAttemptIssues = vi.fn();
  const episode = await generateClassroomWhiteboardEpisode(
    {
      id: 'outline',
      type: 'whiteboard-episode',
      order: 2,
      title: 'ميل المستقيم',
      teachingRole: 'explanation',
      description: 'Explains the process',
      keyPoints: [],
      teachingSkills: { classification: 'instructional', primary },
      ...scene,
    },
    call,
    {
      episodeId: 'episode',
      language: 'ar-SA',
      digitStyle: 'arabic-indic',
      registerPolicy: policy,
      languageDirective: policy.directive,
      spokenLanguagePolicy: policy.directive,
      subjectCode: 'MATH',
      resolvedSkills: [
        {
          ...primary,
          definition: readFileSync(
            `skills/agent-runtime/${skillId}/versions/${version}/SKILL.md`,
            'utf8',
          ),
        },
      ],
      ctx: {
        pageIndex: 2,
        totalPages: 3,
        allTitles: ['الجبر', 'ميل المستقيم', 'خاتمة'],
        previousSpeeches: [],
      },
      flowContext: objective('MATH'),
      whiteboardInstructionProfile: profile,
      onAttemptIssues,
      ...extra,
    },
  );
  expect(call).toHaveBeenCalledTimes(calls);
  expect(onAttemptIssues).not.toHaveBeenCalled();
  return episode.content.program.steps[0]!;
}

// Plan group D and negative test N10. A reply saved under a profile's own instructions is
// found again by an attempt on that profile, so nothing is paid twice. The same store
// never serves it to a baseline attempt, nor a baseline reply to a labelled one.
it.each(teachingProfiles)(
  'resumes a %s episode from its own saved reply and from no other',
  async (profile) => {
    const ops = [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }];
    const key = (input: unknown) => hash(JSON.stringify(input));
    const scene = (store: Map<string, string>) => {
      const reuse = vi.fn(async (input: unknown) => store.get(key(input)) ?? null);
      return {
        reuse,
        recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
      };
    };
    // First run of each kind: nothing saved, one call, and the first lookup is the live pair.
    const first = scene(new Map());
    await writeOnce(profile, ops, {}, { recoveryScene: first.recoveryScene });
    const labelledKey = key(first.reuse.mock.calls[0]![0]);
    const plain = scene(new Map());
    await writeOnce(undefined, ops, {}, { recoveryScene: plain.recoveryScene });
    const baselineKey = key(plain.reuse.mock.calls[0]![0]);
    expect(labelledKey).not.toBe(baselineKey);

    // The labelled reply is saved: the same attempt resumes with no call at all.
    const saved = new Map([[labelledKey, plainAnswer(ops)]]);
    const resumed = scene(saved);
    const step = await writeOnce(profile, ops, {}, { recoveryScene: resumed.recoveryScene }, 0);
    expect(step.sentences.map((s) => s.text)).toEqual(plainSentences);
    expect(resumed.reuse).toHaveBeenCalledTimes(1);
    // A baseline attempt never finds it, and a labelled attempt never finds a baseline one.
    await writeOnce(undefined, ops, {}, { recoveryScene: scene(saved).recoveryScene }, 1);
    const baselineOnly = new Map([[baselineKey, plainAnswer(ops)]]);
    await writeOnce(profile, ops, {}, { recoveryScene: scene(baselineOnly).recoveryScene }, 1);
    // And the baseline still resumes from its own reply, exactly as before any profile.
    await writeOnce(undefined, ops, {}, { recoveryScene: scene(baselineOnly).recoveryScene }, 0);
  },
);

// Negative test N3: nothing checks for a playful line. An episode with none is accepted
// on the first answer, with no retry and no issue.
it.each(teachingProfiles)('accepts a %s episode that has no playful line', async (profile) => {
  const step = await writeOnce(profile, [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }]);
  expect(step.sentences.map((s) => s.text)).toEqual(plainSentences);
});

// Negative test N2: nothing requires a native drawing. An episode that shows the book's
// image and writes one line is accepted on the first answer under a drawing profile.
it.each(teachingProfiles.filter((profile) => whiteboardInstructionFeatures(profile)!.drawing))(
  'accepts a %s episode with the book image only and no native drawing',
  async (profile) => {
    const step = await writeOnce(
      profile,
      [
        { op: 'image', id: 'book-figure', x: 160, y: 120, w: 520, h: 340, src: '/approved/ten' },
        { op: 'write', x: 1200, y: 160, text: 'ميل المستقيم', anchor: 'middle' },
      ],
      { sourceFigureIds: ['src-10'] },
      {
        sectionAssets: new Map([['src-10', '/approved/ten']]),
        approvedSourceAssets: [{ ref: '/approved/ten' }],
      },
    );
    expect(step.ops.map((op) => op.op)).toEqual(['image', 'write']);
  },
);

// Phase 5 (plan rule L21). A drawing profile narrows the preference for the book's figure
// to figures the text does not fully specify. Every guard against guessing stays.
it.each(teachingProfiles)(
  'narrows the figure preference of %s only when it draws',
  async (profile) => {
    const plain = await capture('MATH', 'episode_checks');
    const { system } = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    const standard =
      "either new or already on the board. Use the textbook's approved figure when available. If the image is unavailable,";
    const drawing =
      "either new or already on the board. Draw a figure natively only when the source text states every relationship, label and marking in it. Otherwise use the textbook's approved figure. If the image is unavailable,";
    expect(plain.system.split(standard)).toHaveLength(2);
    if (whiteboardInstructionFeatures(profile)!.drawing) {
      expect(system.split(drawing)).toHaveLength(2);
      expect(system).not.toContain(standard);
      expect(system).toContain('Figures: draw natively, one meaningful part at a time');
      expect(system).toContain('A missing drawing is never an error.');
    } else {
      expect(system.split(standard)).toHaveLength(2);
      expect(system).not.toContain('Draw a figure natively');
      expect(system).not.toContain('Figures: draw natively');
    }
    for (const kept of [
      'Never guess missing geometry or data.',
      'Use them with verified geometry only, and never guess bounds.',
      'A crop cannot hide an answer.',
      'Keep colour meanings consistent and always pair colour with a label, marking or other visible distinction.',
      'Colours: ink (black, default), blue, red, green, gray.',
      'Never replace a required visual with a story.',
    ])
      expect(system.split(kept), kept).toHaveLength(2);
    expect(system).not.toMatch(/\b(?:orange|purple)\b/i);
  },
);

// Phase 6 (plan rule L20). Only a profile with thinking stops changes the check
// instructions, by one sentence. Every older input is still looked up under the
// original sentence, so no saved reply becomes unreachable.
it.each(teachingProfiles)(
  'changes the check instructions of %s only when it has thinking stops',
  async (profile) => {
    const original =
      'No manual pause instructions. No check on pure exposition. One stop per step.';
    const optional =
      'No manual pause instructions. On pure exposition one optional {"afterStepId":"...","think":true} is allowed at a genuine decision: the question ends its own step, and its answer is said and drawn only in later steps. Never a graded check, an added quiz or guided practice there. A lesson may have none. One stop per step.';
    const plain = await capture('MATH', 'episode_checks');
    const labelled = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    expect(plain.user.split(original)).toHaveLength(2);
    if (!whiteboardInstructionFeatures(profile)!.thinkingStops) {
      expect(labelled.user).toBe(plain.user);
      return;
    }
    expect(labelled.user).toBe(plain.user.replace(original, optional));
    expect(labelled.system).toContain(
      'and no stop except one optional thinking stop in an explanation where a prediction helps',
    );
    // The reconstructed older inputs never carry the new sentence.
    expect(labelled.keys.length).toBeGreaterThan(1);
    for (const [, user] of labelled.keys.slice(1)) expect(user).not.toContain('one optional');
    // An episode with no check scope has no check instructions to change.
    const bare = await capture('MATH', 'episode', {}, { whiteboardInstructionProfile: profile });
    expect(bare.user).toBe((await capture('MATH', 'episode')).user);
  },
);

it('measures what each profile adds to the mathematics writer prompt', async () => {
  const plain = await capture('MATH', 'episode_checks');
  const base = Array.from(plain.system).length;
  for (const profile of teachingProfiles) {
    const { system } = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    const growth = (Array.from(system).length - base) / base;
    // A design budget for review, never a runtime check: each revision stays modest.
    // The measured figures are in the implementation report.
    expect(growth, profile).toBeGreaterThan(0);
    expect(growth, profile).toBeLessThan(0.1);
  }
});
