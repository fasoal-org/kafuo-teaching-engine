import { beforeTeacherUpdate } from './whiteboard-teacher-fixture';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getEncoding } from 'js-tiktoken';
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

// Per format, pin live and R3 sizes and SHA-256 digests, then the R1 and R2 digests.
const sentControls = {
  MATH: [
    [
      38280,
      '5074c887bba97b96c0baaf3007814833765bad2a20bd1194bdf2d4b611e795c0',
      39485,
      'bedd0fe6673eea32e5611e817c272e3660f42806e49d1880a63a2de2dacb1427',
      '9bf26392609fb3bfd05d735e87dba4589c4e8d575cb79977ae59747caf2937a2',
      '7281e5f5882d0e923086e24fb4d234d0e2541e000a50be7d182e6535e007b932',
    ],
    [
      38569,
      'e04f8b4a9830b70340d9eb6850866258bddc582d8259fa8be2184df1f8201d51',
      39774,
      'e303ef52daf7e13e34d9016428a88d69ba4d261342c34316556bb0b1db2530f8',
      '3f5adc3e367e83327313c76adac3c904af4a77821086e9771b2cb0b78b5db34c',
      '400a08fd89753cd1eb88a741d18ba500b65692700f964899be8aa8ea7a8d3fd3',
    ],
    [
      38877,
      '5cc0ef0d3690137799a915af88529c568e8f462cf5c57b99cbb21a5de5519f7d',
      40082,
      '8e06d6a977db694287a98aa3f8f70a7fa85efc1ae338eb9683d703de80069be2',
      'ddbcb332c559b9b779b975acb7d3bcd8b19a9c69f5025f4dd6c99f2b0963521b',
      '71bfef064b37e9899945d8988b48929131e6c587dca8b90ec8ec556a0cc5e05e',
    ],
    [
      39166,
      '06ddbd30076840ad0f23b92e32c0cd2cc48f03b4cc5d05c260160e39db726151',
      40371,
      'ee04d1930fdf9bc16a286ec7b9066c26846e12262832c0b8cc6793f23f7e3e9c',
      '32f63f2d864f07da25e2e1d40f92d38f10639306a5e992fac4571e76477142e8',
      'a9338052797100fa8f468e1b78342b2dbb5f6b743551932b3b19204e88997ed8',
    ],
  ],
  PHYSICS: [
    [
      30831,
      '36ac0f230137d75c1f3d009e756bca0419eb5687bce56b36058c673f000b361a',
      32059,
      '89f7b97d16f5169b2c712707e52458bd9e5c7ec5f7d11da6269664f8949ce9aa',
      'c0ab2e6e62d3818f3e9af2d7d4439a5339fa0222bc6f8609bebe890c6a2cc041',
      '3fc4bf87fae9f69fad830f3e9058fafb6671e583ff1b99b96afa5c12fd128a5e',
    ],
    [
      31120,
      'a5d3b9f1f7d080eac473a6839d2af73e010c63c6e879e3b641258dd36c9ffe7c',
      32348,
      '33b040883962b55f288f96d9cd2415e9915f1f845087bbae538390c93a8c8713',
      'a6021dfc240d7b1be2ccc087cadbb1a605c1acf731f46215abd1528e6708285c',
      '0c448dc1c97e336df387521f3cadf9e55464602e1155326a3a144e2cb5f90cf6',
    ],
    [
      31428,
      '3990602837b3a0871e113bae6ed88279efeeef44a77918048e78c04f92bdb1a1',
      32656,
      '24cca204be6230ca8f0b9c6455529615694cd42b5420ab8dda6bd26770dc503d',
      '8e095f018f132858b2af69a761fecb3b60b5bc159dd3c18c0a2f43875484d0da',
      '6249975e45273bdf2e537c2cdf2ba5682050494af53c12bedb850ac0507a4e99',
    ],
    [
      31717,
      '4ca8952ded33d4a49f11204105c256e1a9b65aef7288289e69814773bf7093bd',
      32945,
      '06a14c2d9e1fe1b73337e458bc38d2db455adc4d133570cf0c9a4165d26aa4ee',
      'bd7f4f9f884b862a9d3937380a6ee1a741eb5a0dc853f414d8454a6e60cb5be0',
      '398eaefd054b79b3fc03c72e6f2c525e1f1b4788b27e6dac357010a6a20d712a',
    ],
  ],
  CHEMISTRY: [
    [
      31167,
      '647e41882d629c1cfee6d899e8593167a634d44135e9e798a413480c4c9e3556',
      31961,
      '4f1c261910ae77ef015331b56a511bec101d6b66329a5d6997637006d81bd3c0',
      'fab57c570f9ae5a15688b484c29ecb444626ffe2539b499cfdafe555e29bd28b',
      'b2bc22c274f011e5ec72ddaa9aef9f2e2ae5af2553313e838ede9e4652a42e20',
    ],
    [
      31456,
      '300a16eb8b92b2713097eec0cd191339cf519aaf45b5224c3ab6d9d55ec45dfa',
      32250,
      '4671a228aceda1fbd129c60e53c75f90096ecb5fe59c58101fd27a4b9e6f9e0f',
      'c889a266e9cc73c9815cae725344f21dc56ae324208878edcbcecda6c21bed32',
      '23b88714b22e554aeca40853c347e007ad524af83e7f67f627e95ab8d17280c2',
    ],
    [
      31764,
      '3d997474a681958e821708af5b450d12e5a7a830a658d93863f6adb4de996e88',
      32558,
      'cd2242cf185a96bc3255da7d9239d62a131e7c4f406c69e5d034e8bf38f47dcb',
      '46a7fca6327f548fdf299938327350f9fd6b5383a634bf7fe60af6e2ab93fb90',
      '41ba2abc2c39cd5f39d576f35b001f0803b44cd886b9c6398015c877c77d170b',
    ],
    [
      32053,
      'ce46c7ddf25a8ad841ce948c0cad0bc7de00202dcb5b1b8be01f0d73069b9a03',
      32847,
      '1ab4bfd88f7cbfa3c710411be232c06c78093e9ea0ef073ef119ee0bae9b7255',
      '174224745aa4b6da9cdf6a2bc60c51c3d1f70da7c300461e9238fe7c9378034c',
      'd6ec46e8741a6c3b579c675a493acec6c961416186553d7f1d30dc0d021de62e',
    ],
  ],
  ARABIC: [
    [
      26872,
      '60b497dd8df51e0613d062c3f53e070708d9a840afbcd4be92a375fd08007f11',
      25619,
      'f91091971338ea30c6337669292a2ee2819ee5cd242a8f4ce975e662385a7c27',
      '5f088b9e5c47c3677a68a8bca73e4671db8e6d0df906cfa45e7dc498f12bff73',
      '92af22cd9882df4a8ef8f009a3b194429903c8023e5b347441e3b6988daef13c',
    ],
    [
      27161,
      '482a018afc5553cfbb7ad91cc379ef710bad3cf13b7779bb093a53e15c34cac5',
      25908,
      '3f1874906099148295ff29be7063e6a046137a089a1b3f71e9fc4b2ba7a4fca6',
      '18487fbea12c4ecd3d525b700251a4d630a06b7705f177dbbe33257169cead88',
      'fd494d313a0e50e9c4a7ae46470cd880cfa21e342356d9bec91f6adcf2da0ed3',
    ],
    [
      27469,
      'b34d58ba5e55373377bad2ca5c6b1c428eca17f1049c466c19fa9e38c8d754a0',
      26216,
      '7bed6ddfbc9a8b33f787cd46e0950a264d2f36ef977b1825949cf1e5e198d518',
      '71bdf7710b96177d64ac4d38227019466ed5a74304e49a89007d83bfca2edbfd',
      '93ef271f8d5325f3cb36a924d8aafa5f9e424758cc568c78014e6d035311bf46',
    ],
    [
      27758,
      '40f1fced491daa3651c876a5938ffb6b602fc6cd1571ccd3bde96b33211f0682',
      26505,
      '459448c42ffbb95303e45b7be660300f49a10b018fdbf4b1404a2737003842c1',
      '6cb9405070da9e597e1f09a887656a318bebf6a15e9f08195008dce6edf5c3b9',
      '269fc8a72d58208016a81681e8082e7538f0c25cfbf45aa7281925c5862c4901',
    ],
  ],
  BIOLOGY: [
    [
      27345,
      'f979ffebb1b2a4b7787b921e9a50b6a77fa4d9c8291c914d7dafef2d66fefee8',
      28520,
      '58c48425d9657a0c88ca03211c6bff9fd569fb751981e1ab855c4ce58948dc26',
      '7385857eb5da2a9313e19e1c32270bf25104dae945037cb20034e0540b18aeb7',
      '148640d21cc4ce41368be983ea0b8e9b86ed79c391c03d594f9e5c0bb619901a',
    ],
    [
      27634,
      '92294392812d1550a9d888da163bbac47fc9a2e78f14769ed39dd28a1eadd3af',
      28809,
      '78670ded4e49bff0cd48895f16b77325fe43cb09ea1edbf521ad91ad28c2c64a',
      '60f81419bd295a03513a8985502ea23a9d60417ecd0b6eeb7ddec48d6630e73d',
      '8f493c890a6dfcd07ca8fc34771d3ff9277add8900d3344222183c1a8590bfce',
    ],
    [
      27942,
      '400150d105df3c0c46dcced1970124218536a1beef9b0b5eade4626bf622c8f6',
      29117,
      'e16a916b292040cee5ce1c34b86bf11d822c37f9d148d56fe2fb50e1bda363b9',
      '46bc4b9cffee8d720ce8216a9b0a88b357fad61e47f4428fe296f7198b8e5ba6',
      'cf61c07c337d605b146cd6edc9b81d43b691b354b98af1f448987215f3927003',
    ],
    [
      28231,
      '9fd0fbe5153d89cb1da80cc0d9c35f9721d5eb44a9fa66ca675ee1af49039fc1',
      29406,
      'a4731a46af6d4abc8a555051e8a22b545d369221396eb86a549b874e17e6bbce',
      '80ac25fe438f61c924cc97b022420eecf7e0b37b6a57b56cb8b49ccdf5a06247',
      'bebe6f9c4ab2d92b93ddb8fe1453a22cf31429332bb2b7ea64e2b269eee154dd',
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

// The old chemistry and Arabic input repeated the entire slide policy in the user message.
// Compare the rest of that input byte for byte, including every recovery key.
function currentUser(user: string, subject: string) {
  if (subject !== 'CHEMISTRY' && subject !== 'ARABIC') return user;
  const policy = resolveSpeechRegisterPolicy({
    language: 'ar',
    subjectCode: subject,
    teachingModelVersion: 'g5.v16',
  })!;
  expect(user).toContain(policy.directive);
  return user.replace(policy.directive, 'Follow the server language policy in the system message.');
}

it.each(Object.keys(subjects) as (keyof typeof subjects)[])(
  'pins %s wire, teaching and recovery controls',
  async (subject) => {
    const evidence = [];
    for (const format of formats) {
      const { system, user, keys } = await capture(subject, format);
      const historical = beforeTeacherUpdate(system, subject);
      expect([
        Array.from(historical).length,
        hash(historical),
        Array.from(keys[1]![0]).length,
        hash(keys[1]![0]),
        hash(keys.at(-6)![0]),
        hash(keys.at(-7)![0]),
      ]).toEqual(sentControls[subject][formats.indexOf(format)]);
      expect(currentUser(keys[1]![1], subject)).toBe(user);
      expect(system).toContain('Recheck the corrections and their dependencies');
      expect(currentUser(keys.at(-6)![1], subject)).toBe(user);
      expect(currentUser(keys.at(-7)![1], subject)).toBe(user);
      const wire = await boardContract(format).output.responseFormat;
      if (wire?.type !== 'json' || !wire.schema) throw new Error('Missing episode schema');
      evidence.push([
        hash(keys[1]![1]),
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
      if (
        ['example', 'worked_example', 'practice', 'check_understanding', 'summary'].includes(
          teachingRole,
        )
      )
        expect(system).not.toContain(topicOverride);
      const original = keys.at(-5)![0];
      const dialect = (text: string) =>
        text.split('## Spoken Script')[0]!.split('## Spoken Language')[1];
      if (subject === 'ARABIC') {
        expect(dialect(system)).toContain('Use clear Modern Standard Arabic');
        expect(system).not.toContain('Delivery examples only');
        expect(system).not.toContain('اللهجة النجدية المعاصرة');
      } else {
        expect(system.split('اللهجة النجدية المعاصرة')).toHaveLength(2);
        expect(system).not.toMatch(
          /white.? Saudi|Saudi whiteboard classroom speech|A phrase like/i,
        );
        expect(original).not.toContain('اللهجة النجدية المعاصرة');
      }
      expect(system.split('## Teacher Persona')).toHaveLength(2);
      expect(system.split('## Teacher Behavior and Humor')).toHaveLength(2);
      expect(system).not.toMatch(
        /Humor that is imagined|A lesson may have none|after the idea has landed/,
      );
      expect(dialect(system)).not.toMatch(/humor|playful|reassur|callback|joke|anxiety|praise/i);
      expect(original).not.toContain('## Teacher Behavior and Humor');
      const parts = (text: string) =>
        text
          .split('### Spoken parts')[1]!
          .split('A silent step cannot hold spotlight or laser.')[0];
      expect(parts(system)).toEqual(parts(keys.at(-6)![0]));
      const r3 = keys[1]![0];
      for (const [family, rules] of Object.entries(conditions)) {
        if (family === 'authority' && subject === 'MATH') {
          for (const rule of rules) expect(r3.split(rule), rule).toHaveLength(2);
          expect(system).toContain(
            'The Teaching Model Flow and plan set content, order, role and assessment',
          );
          expect(system).toContain('Never add, merge, split, reorder or omit');
          expect(system).toContain(
            'This primary method governs mathematics. Supporting techniques may only complement it.',
          );
          expect(system).toContain(
            'Both respect scope, source, definitions, learner protection, language and the board contract.',
          );
          continue;
        }
        for (const rule of rules)
          expect(system.split(rule).length - 1, [teachingRole, family, rule].join(' ')).toBe(1);
      }
      expect(system).not.toMatch(
        /Internal self-review|Never reveal an answer early|with the term in bold|HISTORY_NOTE|nothing imagined or real-world before|Every supporting unit listed|never skip one|a definition box on the first slide|and centre point labels/,
      );
      for (const rule of [
        'Never put reports, source markers or their metadata',
        subject === 'MATH'
          ? '## Mathematics method'
          : 'PRIMARY SKILL: ' + subjects[subject].join('@'),
      ]) {
        expect(system.split(rule), rule).toHaveLength(2);
      }
      // Keep the R3 assertions on the replay input. The new method's exact
      // text and all five selectable lines are pinned separately below.
      const skillInput = subject === 'MATH' ? r3 : system;
      const skillRoles = (text: string) =>
        text.split(/## (?:8\. By scene role|By slide role)/)[1]!.split('\n## ')[0]!;
      const rows = (text: string) =>
        skillRoles(text)
          .split('\n')
          .filter((line) => line.startsWith('- **'));
      const all = rows(keys.at(-7)![0]);
      expect(all).toHaveLength(subject === 'MATH' ? 5 : 4);
      const role = {
        explanation: 'explanation',
        worked_example: 'worked example',
        example: 'worked example',
        practice: 'check understanding',
        check_understanding: 'check understanding',
        summary: 'summary',
        orientation: '',
        procedure: '',
        activity: '',
      }[teachingRole];
      const expected = all.filter((line) =>
        line
          .toLowerCase()
          .replaceAll('_', ' ')
          .startsWith('- **' + role),
      );
      expect(rows(skillInput)).toEqual(expected);
      expect(rows(skillInput)).toHaveLength(role ? 1 : all.length);
      expect(system.includes('F = ma →')).toBe(subject === 'PHYSICS');
      expect(r3.includes('9.8 m/s² →')).toBe(subject === 'PHYSICS');
      expect(system.split('9.8 m/s² →')).toHaveLength(2);
      const globalRule = {
        MATH: 'Rhetorical predictions, a single authored pause',
        PHYSICS: 'For conceptual physics lessons',
        CHEMISTRY: 'Do not require experiments or calculations',
        ARABIC: 'Do not apply the grammar teaching sequence',
        BIOLOGY: 'Do not force a process-based explanation',
      }[subject];
      expect(skillRoles(skillInput)).toContain(globalRule);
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
          'Before solving a new type or a multi-stage problem',
          'stages joined by arrows',
          'Write each meaningful transformation on its own line even on repeats.',
          'Keep equations balanced',
          'Say why each transformation works',
          'Mathematics: check notation, givens, theorem citations',
          'Check summaries cover the whole lesson',
          'ص هي واي، س هي إكس',
          'Algebra and functions.',
          'Analytic geometry.',
          'Geometry. Name the figure',
          'Proof and classification.',
          'Transformations and constructions.',
        ])
          expect(system.split(rule), rule).toHaveLength(2);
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
          expect(r3.split(rule).length - 1, rule).toBe(1);
        }
        for (const domain of [
          'Algebra and functions',
          'Analytic geometry and graphs',
          'Geometry and theorem application',
          'Proof and classification',
          'Transformations and constructions',
        ]) {
          expect(r3.split('**' + domain + ':**'), domain).toHaveLength(2);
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
  expect(system).toContain('**Worked example:**');
  expect(system).toContain('**Check understanding / practice:**');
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

const topicInstruction = 'Follow the case in the user message.';
const topicOverride =
  "Follow the case in the user message. One exception: it separates a new topic from a continuation by comparing titles. If it says continuation but this episode's content starts a topic the lesson has not taught yet, follow the New topic line. Never treat a new topic as a continuation.";
const assignedSupport =
  'Teach every assigned caution, study tip, real-life link, main idea, lab, experiment, critical-thinking question and challenge problem where the book prints it. Never skip one.';
const boardGuidance =
  'Read “slide” or “scene” as episode, “on the slide” as on the board and “slide elements” as live board objects. Use only native drawing, attention and assessment tools. “R1–R11” is an internal rubric requiring no extra action.';

const signposts = [
  'Opening episode',
  'New topic',
  'Continuation of the same topic',
  'Worked example',
  'Practice or questions',
  'Summary',
];
const openings = (system: string) =>
  system
    .split('## Topic Signposting')[1]!
    .split('- Saying the topic name')[0]!
    .split('\n')
    .filter((line) => line.startsWith('- '));
const samples = (system: string) =>
  system
    .split('\n')
    .filter((line) => /^- (New topic|Continuation|Worked example|Practice|Summary): «/.test(line));

it.each([
  ['orientation', 1, 'الجبر', 0],
  ['explanation', 2, 'الجبر', 1],
  ['explanation', 2, 'ميل المستقيم', 2],
  ['worked_example', 2, 'الجبر', 3],
  ['practice', 2, 'الجبر', 4],
  ['summary', 2, 'الجبر', 5],
] as const)(
  'keeps the opening guidance without prescribing a dialect example for %s page %i after %s',
  async (teachingRole, pageIndex, previous, selected) => {
    const ctx = {
      pageIndex,
      totalPages: 2,
      allTitles: [previous, 'ميل المستقيم'],
      previousSpeeches: [],
    };
    const { system, user, keys } = await capture('MATH', 'episode', { teachingRole }, { ctx });
    const [unselected, priorUser] = keys.at(-7)!;
    expect(user).toBe(priorUser);
    expect(user).toContain("This episode's place in the lesson");
    expect(openings(unselected)).toHaveLength(6);
    expect(samples(unselected)).toHaveLength(5);
    const previousSystem = keys[1]![0];
    expect(openings(previousSystem)).toEqual([openings(unselected)[selected]]);
    expect(samples(previousSystem)).toEqual(selected ? [samples(unselected)[selected - 1]] : []);
    expect(previousSystem).toContain(topicInstruction + '\n');
    expect(previousSystem).not.toContain(topicOverride);
    expect(system.split(topicOverride)).toHaveLength(selected === 1 || selected === 2 ? 2 : 1);
    const choices = selected === 1 || selected === 2 ? [1, 2] : [selected];
    expect(openings(system)).toEqual(choices.map((i) => openings(unselected)[i]));
    expect(openings(previousSystem)[0]).toContain(signposts[selected]!);
    expect(samples(system)).toEqual([]);
    expect(system).not.toMatch(/\{\{|\{\{\/if/);
  },
);

it('fails open on missing role, incomplete page context, unclassified subjects and custom skills', async () => {
  const ctx = { pageIndex: 2, totalPages: 3, allTitles: [], previousSpeeches: [] };
  const { system } = await capture(
    'PHYSICS',
    'episode',
    { teachingRole: undefined },
    { ctx, subjectCode: 'UNKNOWN' },
  );
  expect(openings(system)).toHaveLength(6);
  expect(system).toContain('F = ma →');
  expect(system).toContain('**summary:**');
  expect(system).toContain('**worked_example:**');
  const definition =
    '## By slide role\n\n- **summary:** Custom text\n- **explanation:** Other text';
  const custom = await capture(
    'BIOLOGY',
    'episode',
    {},
    { resolvedSkills: [{ skillId: subjects.BIOLOGY[0], version: 'v1', definition }] },
  );
  expect(custom.system).toContain(definition);
});

it('retains only the explanation and transition role bullets when both apply', async () => {
  const { system } = await capture('MATH', 'episode', {
    teachingRole: 'explanation',
    transition: 'Connect the previous graph to its equation.',
  });
  const section = system.split('### Role')[1]!.split('\n## ')[0]!;
  expect([...section.matchAll(/^- \*\*(.+?):\*\*/gm)].map((match) => match[1])).toEqual([
    'Explanation',
    'Transition',
  ]);
  expect(section).toContain('ask for a rhetorical prediction');
});

// Real g5.v16 outcome_visual_explanations projected with project_g5_v16_subject_addendum,
// objective 1, "Understand the concept." No lesson, student or provider data.
function objective(subject: keyof typeof subjects) {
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

it('pins the teacher and language changes in the pre-F1/F5 math opener even with incomplete page context', async () => {
  const primary = { skillId: 'understanding-by-design', version: 'v1' };
  const definition = readFileSync(
    'skills/agent-runtime/understanding-by-design/versions/v1/SKILL.md',
    'utf8',
  );
  for (const ctx of [
    {
      pageIndex: 1,
      totalPages: 3,
      allTitles: ['ميل المستقيم', 'مثال', 'خاتمة'],
      previousSpeeches: [],
    },
    undefined,
  ]) {
    const { system } = await capture(
      'MATH',
      'episode_checks_reports',
      {
        teachingRole: 'orientation',
        teachingSkills: { classification: 'instructional', primary },
      },
      {
        ctx,
        resolvedSkills: [{ ...primary, definition }],
        flowContext: {
          ...objective('MATH'),
          stageKey: 'lesson_opener',
          flowIndex: 0,
          instructions: 'Introduce the lesson.',
        },
      },
    );
    // The opener uses the live language guidance and its own primary skill.
    expect(hash(beforeTeacherUpdate(system, 'MATH'))).toBe(
      ctx
        ? '7ec2a6242f4b5bdc58d018e8064c5160028570e4b4330bff4afeed88f3accc4c'
        : '49bea8394b1adea0df42e63d11534d5623cff2344ae6ca447e6d885c967d952e',
    );
  }
});

// System messages captured from an isolated export of 777d7959, before the new math method.
it.each([
  ['MATH', 'explanation', 'ea4243eb791530e5adb20044b68f1396281325b0a8053a495db88ae3689681a5'],
  ['MATH', 'worked_example', 'd26ca56317ccd78fd9b4def85bad2e5181fa165af2079f1811f1c38a07c1fdbe'],
  ['MATH', 'practice', '73a8088b9b8dd54469643131e1b2e986fa85c1d24c6fb4460685d76f32d35ec9'],
  ['MATH', 'summary', '8e4f5944b2ffa64198b76f80998b4dc49b0157a389750f2a4689d721feb508c3'],
  ['MATH', 'attempt', 'c8844491d3971dae702635b7084441f969cb42c87dbc3f97abfef4c2814dd5a3'],
  ['MATH', 'unknown', '8235799380839f7fa08b6849eca6a99d907c20114e2a5f304cb87c069f880d9e'],
  ['PHYSICS', 'explanation', '8e08378af911be2d5fc73860fdd065fd3d7d69b2b983e1ef8abe51b916c23a4d'],
  ['CHEMISTRY', 'explanation', '62804eb13381607b73224c1290517a5320c54810362b9e24438e13c531fed65d'],
  ['ARABIC', 'explanation', '03c571be5d235cab314d6eb1cbd4fdeb66ac7a493c8d631be02f8a82f110eac5'],
  ['BIOLOGY', 'explanation', 'd61370219ac484ea2217629457f3692d0d05acc22ff2fe3d4d56a0a336d4f0f5'],
] as const)('replays the original R3 %s %s with the actual Flow', async (subject, role, digest) => {
  const { system, keys } = await capture(
    subject,
    'episode_checks_reports',
    { teachingRole: role === 'unknown' ? undefined : role === 'attempt' ? 'practice' : role },
    {
      ctx: {
        pageIndex: 2,
        totalPages: 3,
        allTitles: ['الجبر', 'ميل المستقيم', 'خاتمة'],
        previousSpeeches: [],
      },
      flowContext: objective(subject),
      ...(role === 'attempt' && { questions: { required: true, items: [], subject } }),
    },
  );
  expect(hash(keys[1]![0])).toBe(digest);
  expect(system.split(topicOverride)).toHaveLength(
    role === 'explanation' || role === 'unknown' ? 2 : 1,
  );
});

it.each(Object.keys(subjects) as (keyof typeof subjects)[])(
  'applies shared board rules once for %s and preserves non-language user instructions',
  async (subject) => {
    const { system, keys, user } = await capture(
      subject,
      'episode_checks_reports',
      {},
      { flowContext: objective(subject) },
    );
    for (const rule of [
      "Use only the book's definitions, examples and methods.",
      'Never add a step, case or method it does not support.',
      'Apply a subject method only where the cited content supports it.',
      assignedSupport,
      '9.8 m/s² → «تسعة فاصلة ثمانية متر لكل ثانية تربيع»',
      'While explaining a link or comparison, keep the needed parts together and readable',
      'the same live object when each pair fits in one view',
      'Keep colour meanings consistent and always pair colour',
      'Before output, correct any error in your draft',
      'Recheck the corrections and their dependencies against the available evidence.',
    ])
      expect(system.split(rule), rule).toHaveLength(2);
    expect(system.includes('## Mathematics method')).toBe(subject === 'MATH');
    expect(system.includes('check notation, givens, theorem citations')).toBe(subject === 'MATH');
    expect(currentUser(keys[1]![1], subject)).toBe(user);
    expect(keys[1]![0]).not.toContain('Before output, correct any error in your draft');
    for (const [replay] of keys.slice(1)) {
      expect(replay).not.toContain(assignedSupport);
      expect(replay).not.toContain(topicOverride);
    }
    const prior = await capture(
      subject,
      'episode_checks_reports',
      {},
      {
        flowContext: { ...objective(subject), teachingModelVersion: 'g5.v15' },
      },
    );
    expect(prior.system).toContain(topicInstruction + '\n');
    expect(prior.system).not.toContain(topicOverride);
    expect(prior.system).not.toContain(assignedSupport);
  },
);

it('pins the approved math method and measures the complete writer inputs on seven g5.v16 scenes', async () => {
  const encoding = getEncoding('o200k_base');
  const sizes = (value: string) => [Array.from(value).length, encoding.encode(value).length];
  const method = readFileSync(
    'packages/@openmaic/generation/templates/whiteboard-episode/mathematics-v6.md',
    'utf8',
  ).trim();
  expect(hash(method)).toBe('ed15da4fac39987a5806835597bc3ec5e066b5e80093bee76cf52df9dfe48e7e');
  const lines = method.split('\n');
  const roleLines = lines.slice(-5);
  const base = lines.slice(0, -5);
  const all = [0, 1, 2, 3, 4];
  // Keep the full protocol, tags and topic guidance here. No favourable
  // lesson-level omissions are assumed at the dispatch boundary.
  const cases = [
    ['explanation', [0], [11410, 2162], [38802, 8068]],
    ['worked_example', [1], [11360, 2157], [39480, 8227]],
    ['practice', [2], [11411, 2169], [39443, 8218]],
    ['summary', [3], [11950, 2273], [38658, 8038]],
    ['hold', all, [12647, 2397], [40679, 8446]],
    ['transition', [0, 4], [11526, 2182], [38918, 8088]],
    ['unknown', all, [12647, 2397], [39540, 8201]],
  ] as const;
  for (const [kind, indices, blockSize, total] of cases) {
    const teachingRole =
      kind === 'unknown'
        ? undefined
        : kind === 'transition'
          ? 'explanation'
          : kind === 'hold'
            ? 'practice'
            : kind;
    const { system, user, keys } = await capture(
      'MATH',
      'episode_checks_reports',
      {
        title: 'الكسور المتكافئة',
        order: 2,
        teachingRole,
        ...(kind === 'transition' && { transition: 'connect' }),
      },
      {
        ctx: {
          pageIndex: 2,
          totalPages: 3,
          allTitles: ['الهندسة', 'الكسور المتكافئة', 'خاتمة'],
          previousSpeeches: [],
        },
        flowContext: objective('MATH'),
        questions: { required: kind === 'hold', items: [], subject: 'MATH' },
      },
    );
    const block = system.slice(
      system.indexOf('## Mathematics method'),
      system.indexOf('## Teaching Model Flow'),
    );
    expect(block, kind).toBe([...base, ...indices.map((i) => roleLines[i])].join('\n') + '\n\n');
    expect(user).toBe(keys[1]![1]);
    expect(system).not.toMatch(
      /PRIMARY SKILL: mathematics|## 8\. By scene role|## 9\. Depth|\{\{|Awaiting written/,
    );
    expect(system.includes('CLOSING: the closing slide gathers every formal definition')).toBe(
      kind === 'summary',
    );
    expect(system).not.toContain('Read “slide” or “scene” as episode');
    expect(system).not.toContain('Use only native drawing, attention and assessment tools.');
    expect(sizes(block), kind).toEqual(blockSize);
    expect.soft(sizes(beforeTeacherUpdate(system, 'MATH')), kind).toEqual(total);
  }
});

it('keeps supporting skills separate and selects only the assigned mathematics role', async () => {
  const [skillId, version] = subjects.MATH;
  const primary = { skillId, version };
  const supporting = { skillId: 'teach-back', version: 'v1' };
  const definition = readFileSync(
    'skills/agent-runtime/' + skillId + '/versions/' + version + '/SKILL.md',
    'utf8',
  );
  const { system } = await capture(
    'MATH',
    'episode',
    {
      teachingRole: 'example',
      teachingSkills: { classification: 'instructional', primary, supporting: [supporting] },
    },
    {
      resolvedSkills: [
        { ...primary, definition },
        { ...supporting, definition: 'Technique with ## 8. By scene role inside it.' },
      ],
    },
  );
  expect(system).toContain('**Worked example:** at the authorized solution');
  expect(system).not.toContain('**Explanation:**');
  expect(system.split('SUPPORTING SKILL: teach-back@v1')).toHaveLength(2);
  expect(system).toContain('Technique with ## 8. By scene role inside it.');
  expect(system.split(boardGuidance)).toHaveLength(2);
  expect(system).toContain(boardGuidance + '\n\nSUPPORTING SKILL: teach-back@v1');
});

it('keeps older flows and customised primary definitions outside the approved math method', async () => {
  const [skillId, version] = subjects.MATH;
  const definition = readFileSync(
    'skills/agent-runtime/' + skillId + '/versions/' + version + '/SKILL.md',
    'utf8',
  );
  const custom = await capture(
    'MATH',
    'episode',
    {},
    { resolvedSkills: [{ skillId, version, definition: definition + '\nCustom teaching rule.' }] },
  );
  expect(custom.system).toContain('Custom teaching rule.');
  expect(custom.system).not.toContain('## Mathematics method');
  const prior = await capture(
    'MATH',
    'episode',
    {},
    { flowContext: { ...objective('MATH'), teachingModelVersion: 'g5.v15' } },
  );
  expect(prior.system).not.toContain('## Mathematics method');
  expect(prior.system).not.toContain('Recheck the corrections and their dependencies');
});
