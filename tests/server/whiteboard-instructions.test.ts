import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  generateClassroomWhiteboardEpisode,
  type ClassroomWhiteboardWriterOptions,
} from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import { boardContract } from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import type { SceneOutline } from '@/lib/types/generation';

const subjects = {
  MATH: ['mathematics-academic-teaching', 'v6'],
  PHYSICS: ['physics-conceptual-teaching', 'v4'],
  CHEMISTRY: ['chemistry-scientific-teaching', 'v5'],
  ARABIC: ['arabic-language-teaching', 'v1'],
  BIOLOGY: ['biology-structured-teaching', 'v1'],
} as const;

const formats = ['episode', 'episode_checks', 'episode_reports', 'episode_checks_reports'] as const;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function capture(
  subject: keyof typeof subjects,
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
        order: 1,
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
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v16',
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions:
            subject === 'MATH'
              ? 'Plan 30 scenes. Allocate time across objectives.'
              : 'Teach the assigned textbook concept.',
        },
        recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
        ...overrides,
      },
    ),
  ).rejects.toBe(stop);
  expect(call).toHaveBeenCalledTimes(1);
  const [, system, user, sent] = call.mock.calls[0]!;
  expect(sent).toBe(format);
  const keys = reuse.mock.calls.map(([input]) => input as [string, string]);
  expect(keys[0]).toEqual([system, user]);
  return { system, user, keys };
}

// One digest per subject over the four formats in order. Each entry covers
// the user, strict wire schema and every original recovery input, in order.
const baseline = {
  MATH: 'cda41b60584cdc9d37b7beaf3fc3283f3380e4b0005160fdc2c07c914d9fe7f3',
  PHYSICS: '4f286253dd853f4798dbec719bb007dfb7876a56674f6d7ffde446047cb0f04c',
  CHEMISTRY: 'e0739bbd2d69b4d5c347a31b34e8fc93468a7234c71c9a2c1e74935c6e02492b',
  ARABIC: 'a77baec89534bd57f6dfb1e7b8ff66bd670c4b434c05f7664b40d9b28b52cc3f',
  BIOLOGY: 'b12132bb4871a40d2573c61c354a620663bb18ac478f495c2bcab9ba9bd27890',
};

// R0 family -> canonical conditions. Historical views retain the old
// sentences. Only the sent view should have each consolidated statement.
const conditions = {
  authority: [
    'Flow and plan set content, order, role and assessment',
    'Never add, merge, split, reorder or omit',
    'The primary Skill governs how to teach',
    'Supporting Skills add compatible techniques only',
    'language or native contract',
  ],
  source: [
    'textbook and cited unit kinds',
    'curriculum and scientific content in book order',
    'teacher guide supports',
    'hypotheses, conditions, relationships',
    'examples, figures, markings, data, notation, values, units, methods and answers',
    'Never fabricate facts, names, dates, measurements, results',
    'grounded reasoning and consequences',
    'conclusive evidence contradicts earlier ink',
    'report it when enabled',
    'Omit general information from speech and ink',
    'historical timelines, discovery dates, biographies and awards',
    'mixed units teach only the curricular material',
    'Keep assigned instructional support',
  ],
  attempt: [
    'attach a check to the question step',
    'player stops automatically',
    'Never ask learners to control playback',
    'independent attempts, including those inside worked examples',
    'complete question in order, labels, givens, values, conditions and authorized question visuals',
    "Preserve the book's own question story unchanged",
    'No added framing, analogy or real-world context',
    'speech, ink, labels, hints, jokes, figures, camera targets and widget state or feedback',
    'do not name the method or the result before the attempt',
    'Never steer, hint or show solution steps',
    'never disclose independent quiz or question-bank answers',
    'Only after the stop and when the plan authorizes it',
    'full worked solution to every item',
    'add a story only after the solution',
    'No dialogue, learner replies',
    'Never praise an unseen answer',
  ],
  definition: [
    'at most two short, source-grounded sentences in total',
    'Mention an earlier grade only if printed',
    'clarify its meaning briefly from the book',
    'Do not advance a later formal definition',
    'one-line gloss on first use if undefined',
    "At the book's assigned point, before dependent examples, analogies or applications",
    'box the term and complete formal definition',
    'Underline or enlarge the term',
    "book's exact wording, including every qualifier, both in the box",
    'stating the definition aloud',
    'meaningful or difficult parts plainly',
    'Fulfil promised explanations at the stated point',
  ],
  symbols: [
    'preserving signs, subscripts, grouping, order and meaning',
    'never swap Latin and Arabic letters',
    'x → «إكس»',
    'س → «سين»',
    'Introduce unfamiliar symbols once',
  ],
  working: [
    'state givens and goal, justify the method',
    'write each meaningful intermediate step',
    'through the requested final result',
    'Check it where possible',
  ],
  continuity: [
    'link back briefly only when needed',
    'On continuations never recap or repeat the introduction or definition',
    'Recap as assigned in summaries',
    'Build only on what the live board',
    'Never invent prior teaching or infer mastery',
    'Do not redraw an existing title',
  ],
  board: [
    'Always use "middle" for Arabic text, mixed Arabic and Latin text, and point labels',
    'Every board reference points to a live object when used.',
    'begin the part at the exact spoken word',
    'only simultaneous actions',
    'Keep drawing dependencies in spoken order',
    'Preserve punctuation and never split a word',
    'Keep each spoken formula in one part',
    'A silent step cannot hold spotlight or laser',
    'every step must be narrated',
  ],
  review: [
    '## Before returning',
    'Check internally against available evidence only',
    'does not replace independent validation',
    'Verify assigned scope, role, conditions',
    'Verify live targets, spoken triggers, permitted operation fields',
    'Return only the JSON object, with no review notes.',
  ],
};

// Per subject in formats order: live character count, live SHA-256, R1 SHA-256.
const sentControls = {
  MATH: [
    [
      40279,
      '7281e5f5882d0e923086e24fb4d234d0e2541e000a50be7d182e6535e007b932',
      '9bf26392609fb3bfd05d735e87dba4589c4e8d575cb79977ae59747caf2937a2',
    ],
    [
      40568,
      '400a08fd89753cd1eb88a741d18ba500b65692700f964899be8aa8ea7a8d3fd3',
      '3f5adc3e367e83327313c76adac3c904af4a77821086e9771b2cb0b78b5db34c',
    ],
    [
      40876,
      '71bfef064b37e9899945d8988b48929131e6c587dca8b90ec8ec556a0cc5e05e',
      'ddbcb332c559b9b779b975acb7d3bcd8b19a9c69f5025f4dd6c99f2b0963521b',
    ],
    [
      41165,
      'a9338052797100fa8f468e1b78342b2dbb5f6b743551932b3b19204e88997ed8',
      '32f63f2d864f07da25e2e1d40f92d38f10639306a5e992fac4571e76477142e8',
    ],
  ],
  PHYSICS: [
    [
      32525,
      '3fc4bf87fae9f69fad830f3e9058fafb6671e583ff1b99b96afa5c12fd128a5e',
      'c0ab2e6e62d3818f3e9af2d7d4439a5339fa0222bc6f8609bebe890c6a2cc041',
    ],
    [
      32814,
      '0c448dc1c97e336df387521f3cadf9e55464602e1155326a3a144e2cb5f90cf6',
      'a6021dfc240d7b1be2ccc087cadbb1a605c1acf731f46215abd1528e6708285c',
    ],
    [
      33122,
      '6249975e45273bdf2e537c2cdf2ba5682050494af53c12bedb850ac0507a4e99',
      '8e095f018f132858b2af69a761fecb3b60b5bc159dd3c18c0a2f43875484d0da',
    ],
    [
      33411,
      '398eaefd054b79b3fc03c72e6f2c525e1f1b4788b27e6dac357010a6a20d712a',
      'bd7f4f9f884b862a9d3937380a6ee1a741eb5a0dc853f414d8454a6e60cb5be0',
    ],
  ],
  CHEMISTRY: [
    [
      32399,
      'b2bc22c274f011e5ec72ddaa9aef9f2e2ae5af2553313e838ede9e4652a42e20',
      'fab57c570f9ae5a15688b484c29ecb444626ffe2539b499cfdafe555e29bd28b',
    ],
    [
      32688,
      '23b88714b22e554aeca40853c347e007ad524af83e7f67f627e95ab8d17280c2',
      'c889a266e9cc73c9815cae725344f21dc56ae324208878edcbcecda6c21bed32',
    ],
    [
      32996,
      '41ba2abc2c39cd5f39d576f35b001f0803b44cd886b9c6398015c877c77d170b',
      '46a7fca6327f548fdf299938327350f9fd6b5383a634bf7fe60af6e2ab93fb90',
    ],
    [
      33285,
      'd6ec46e8741a6c3b579c675a493acec6c961416186553d7f1d30dc0d021de62e',
      '174224745aa4b6da9cdf6a2bc60c51c3d1f70da7c300461e9238fe7c9378034c',
    ],
  ],
  ARABIC: [
    [
      26093,
      '92af22cd9882df4a8ef8f009a3b194429903c8023e5b347441e3b6988daef13c',
      '5f088b9e5c47c3677a68a8bca73e4671db8e6d0df906cfa45e7dc498f12bff73',
    ],
    [
      26382,
      'fd494d313a0e50e9c4a7ae46470cd880cfa21e342356d9bec91f6adcf2da0ed3',
      '18487fbea12c4ecd3d525b700251a4d630a06b7705f177dbbe33257169cead88',
    ],
    [
      26690,
      '93ef271f8d5325f3cb36a924d8aafa5f9e424758cc568c78014e6d035311bf46',
      '71bdf7710b96177d64ac4d38227019466ed5a74304e49a89007d83bfca2edbfd',
    ],
    [
      26979,
      '269fc8a72d58208016a81681e8082e7538f0c25cfbf45aa7281925c5862c4901',
      '6cb9405070da9e597e1f09a887656a318bebf6a15e9f08195008dce6edf5c3b9',
    ],
  ],
  BIOLOGY: [
    [
      28997,
      '148640d21cc4ce41368be983ea0b8e9b86ed79c391c03d594f9e5c0bb619901a',
      '7385857eb5da2a9313e19e1c32270bf25104dae945037cb20034e0540b18aeb7',
    ],
    [
      29286,
      '8f493c890a6dfcd07ca8fc34771d3ff9277add8900d3344222183c1a8590bfce',
      '60f81419bd295a03513a8985502ea23a9d60417ecd0b6eeb7ddec48d6630e73d',
    ],
    [
      29594,
      'cf61c07c337d605b146cd6edc9b81d43b691b354b98af1f448987215f3927003',
      '46bc4b9cffee8d720ce8216a9b0a88b357fad61e47f4428fe296f7198b8e5ba6',
    ],
    [
      29883,
      'bebe6f9c4ab2d92b93ddb8fe1453a22cf31429332bb2b7ea64e2b269eee154dd',
      '80ac25fe438f61c924cc97b022420eecf7e0b37b6a57b56cb8b49ccdf5a06247',
    ],
  ],
} as const;

const roles = [
  'orientation',
  'explanation',
  'example',
  'worked_example',
  'procedure',
  'activity',
  'practice',
  'check_understanding',
  'summary',
] as const;

it.each(Object.keys(subjects) as (keyof typeof subjects)[])(
  'pins %s wire, teaching and recovery controls',
  async (subject) => {
    const evidence = [];
    for (const format of formats) {
      const { system, user, keys } = await capture(subject, format);
      expect([Array.from(system).length, hash(system), hash(keys.at(-6)![0])]).toEqual(
        sentControls[subject][formats.indexOf(format)],
      );
      expect(keys.at(-6)![1]).toBe(user);
      const wire = await boardContract(format).output.responseFormat;
      if (wire?.type !== 'json' || !wire.schema) throw new Error('Missing episode schema');
      evidence.push([
        hash(user),
        hash(JSON.stringify(wire.schema)),
        keys.slice(-5).map((k) => hash(JSON.stringify(k))),
      ]);
      const schema = z.fromJSONSchema(wire.schema as z.core.JSONSchema.JSONSchema);
      const example = JSON.parse(system.match(/^Example episode: (.+)$/m)![1]!);
      expect(system).not.toMatch(
        /\| op \| fields|contract is closed|The complete response follows|scientific_inaccuracy|suspectedContent/,
      );
      const original = keys.at(-5)![0];
      for (const [, op, note] of original.matchAll(/^\| (\w+) \| [^|]+ \| ([^|]+) \|$/gm)) {
        if (op === 'op') continue;
        const meaning = note!.replace('dx, dy or both', 'dx and dy (zero if unchanged)');
        const rows = system.split('\n').filter((line) => line.startsWith('- ' + op + ': '));
        expect(rows, op).toHaveLength(1);
        expect(rows[0], op).toContain(meaning);
      }
      if (format.endsWith('reports')) {
        expect(system).toContain('Unsupported IDs invalidate the response.');
        expect(system).toContain('Give sourceEvidence only when directly supported.');
      }
      expect(schema.parse(example)).toEqual(example);
    }
    expect(hash(JSON.stringify(evidence))).toBe(baseline[subject]);
  },
);

it.each(Object.keys(subjects) as (keyof typeof subjects)[])(
  'retains %s rule occurrences across roles and unknown domains',
  async (subject) => {
    for (const teachingRole of roles) {
      const { system, keys } = await capture(subject, 'episode_checks_reports', { teachingRole });
      const original = keys.at(-5)![0];
      const dialect = (text: string) =>
        text.split('## Spoken Script')[0]!.split('## Spoken Language')[1];
      expect(dialect(system)).toBe(dialect(original));
      const parts = (text: string) =>
        text
          .split('### Spoken parts')[1]!
          .split('A silent step cannot hold spotlight or laser.')[0];
      expect(parts(system)).toEqual(parts(keys.at(-6)![0]));
      for (const [family, rules] of Object.entries(conditions)) {
        for (const rule of rules)
          expect(system.split(rule).length - 1, [teachingRole, family, rule].join(' ')).toBe(1);
      }
      expect(system).not.toMatch(
        /Internal self-review|Never reveal an answer early|with the term in bold|HISTORY_NOTE|nothing imagined or real-world before|Every supporting unit listed|never skip one|a definition box on the first slide|and centre point labels/,
      );
      for (const rule of [
        'Never put reports, source markers or their metadata',
        'PRIMARY SKILL: ' + subjects[subject].join('@'),
      ]) {
        expect(system.split(rule), rule).toHaveLength(2);
      }
      if (subject === 'ARABIC') {
        for (const phrase of [
          'never write new example sentences for the grammar point',
          'Do not apply the grammar teaching sequence',
        ])
          expect(system).toContain(phrase);
      }
      if (teachingRole === 'practice' || teachingRole === 'check_understanding')
        expect(system).toContain('After the solution allow at most one sentence');
      if (subject === 'MATH') {
        for (const rule of [
          'Within the first minute',
          'For a new problem type or a multi-stage problem',
          'stages joined by arrows',
          'Write every mathematically meaningful intermediate transformation',
          'Keep equations balanced',
          'Mathematics: check theorem citations',
          'Check summaries cover the whole lesson',
          'ص هي واي، س هي إكس',
        ]) {
          expect(system.split(rule).length - 1, rule).toBe(1);
        }
        for (const domain of [
          'Algebra and functions',
          'Analytic geometry and graphs',
          'Geometry and theorem application',
          'Proof and classification',
          'Transformations and constructions',
        ]) {
          expect(system.split('**' + domain + ':**'), domain).toHaveLength(2);
        }
      }
    }
  },
);

it('keeps printed tasks in order and excludes added stories even inside a worked example', async () => {
  const { system, user, keys } = await capture(
    'MATH',
    'episode_checks_reports',
    { teachingRole: 'worked_example', description: 'قصة الكتاب وسؤالها' },
    { questions: { required: true, items: [], subject: 'MATH' } },
  );
  expect(user).toContain('قصة الكتاب وسؤالها');
  expect(user).toBe(keys.at(-6)![1]);
  expect(system).toContain("Preserve the book's own question story unchanged. No added framing");
  expect(system).toContain('add a story only after the solution');
  expect(system).toContain('After the solution allow at most one sentence');
  expect(system).not.toContain('On a worked example: an imagined frame');
});

it('preserves adjacent assigned work and removes the old g5.v16 story permission only on boards', async () => {
  const old =
    "An everyday story is optional and only closes the slide as an application or the check question, and only when it fits the book's own example unchanged; when the example would have to change or the story would make no sense, tell no story.";
  const { system, keys } = await capture(
    'PHYSICS',
    'episode',
    {},
    {
      flowContext: {
        teachingModelKey: 'g5',
        teachingModelVersion: 'g5.v16',
        stageKey: 'outcome_visual_explanations',
        flowIndex: 1,
        instructions: 'Show the two vectors. ' + old + ' Label each direction.',
      },
    },
  );
  expect(system).toContain('Show the two vectors.');
  expect(system).toContain('Label each direction.');
  expect(system).not.toContain(old);
  expect(keys.at(-6)![0]).toContain(old);
});
