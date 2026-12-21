import { beforeTeacherUpdate } from './whiteboard-teacher-fixture';
// Mathematics teaching experience plan (20 Dec 2026). The pins in
// `whiteboard-instructions.test.ts` stay untouched. This file pins what a
// whiteboard instruction profile may and may not change.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import {
  buildSceneSourceContext,
  whiteboardInstructionFeatures,
  whiteboardInstructionProfiles,
} from '@openmaic/generation';
import {
  generateClassroomWhiteboardEpisode,
  type ClassroomWhiteboardWriterOptions,
} from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import type { QuestionScope } from '@/lib/server/teaching-package/whiteboard-episode/questions';
import { sceneRecovery } from '@/lib/server/teaching-package/whiteboard-episode/recovery';
import { resolveFlowSkillPolicies } from '@/lib/server/teaching-package/skill-policy';
import {
  effectiveWhiteboardProfile,
  retainedWhiteboardProfile,
  episodeWhiteboardProfile,
} from '@/lib/server/teaching-package/whiteboard-instruction-profile';
import type { SceneOutline } from '@/lib/types/generation';
import { z } from 'zod';
import {
  boardContract,
  boardSchema,
  type BoardFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';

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
  const options: ClassroomWhiteboardWriterOptions = {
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
  };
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
      options,
    ),
  ).rejects.toBe(stop);
  expect(call).toHaveBeenCalledTimes(1);
  const [, system, user, sent] = call.mock.calls[0]!;
  // Each stored profile must select its own wire format.
  const label = episodeWhiteboardProfile(options.whiteboardInstructionProfile, {
    teachingModelKey: options.flowContext?.teachingModelKey,
    teachingModelVersion: options.flowContext?.teachingModelVersion,
    subjectCode: options.questions?.subject ?? options.subjectCode,
    resolvedSkills: options.resolvedSkills,
  });
  const features = whiteboardInstructionFeatures(label);
  const prefix = features?.guidedBoard
    ? 'episode_placed_blocks_figures_marks_guided'
    : features?.semanticMarks
      ? 'episode_placed_blocks_figures_marks'
      : features?.semanticFigures
        ? 'episode_placed_blocks_figures'
        : features?.blockLayout
          ? 'episode_placed_blocks'
          : features?.relationalLayout
            ? 'episode_placed'
            : features?.timedThinkingStops && format.includes('checks')
              ? 'episode_timed'
              : 'episode';
  expect(sent).toBe(format.replace(/^episode/, prefix));
  const keys = reuse.mock.calls.map(([input]) => input as [string, string]);
  return { system, user, keys };
}

// Plan P0-T05. Captured at 0eb268c2, before any profile exists: the SHA-256 of
// the system and the user string of one mathematics explanation episode per
// output format. The first recovery lookup is exactly that pair.
const baselineMath: Record<(typeof formats)[number], readonly [string, string]> = {
  episode: [
    '7fb73ffa914f269b17d356b2eb185cc4f30642e9c6ce7ced6a2ce5b8a9f2015c',
    'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
  ],
  episode_checks: [
    'b7d2b16ff411091a37e26a2009ce881c369e3d2c58a5908e4e117c762a370731',
    '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
  ],
  episode_reports: [
    '812c9c9161f390ca71467d354009e5aad0ff885bc351a15b89e93e800a19b2b4',
    'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
  ],
  episode_checks_reports: [
    'ea1b3c66f39c5224764939b7ef472fe4a24502a00819d1133c97613909b5cbb6',
    '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
  ],
};

async function mathKeys(overrides: Partial<ClassroomWhiteboardWriterOptions> = {}) {
  const seen: Record<string, readonly [string, string]> = {};
  for (const format of formats) {
    const { system, user, keys } = await capture('MATH', format, {}, overrides);
    expect(keys[0]).toEqual([system, user]);
    seen[format] = [hash(beforeTeacherUpdate(system, 'MATH')), hash(user)];
  }
  return seen;
}

it('keeps the live baseline first with Najdi classroom speech in every format', async () => {
  expect(await mathKeys()).toEqual(baselineMath);
});

// Plan §15.5 rows 1 to 5 and 13: an attempt with no label, with the mechanism
// rehearsal profile, or with a label this build does not know, sends and looks
// up exactly the baseline pair.
it.each([undefined, 'math-board-0', 'math-board-999'])(
  'uses the live Najdi baseline for label %s',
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
// Profiles that change the instruction text. Each has its OWN pins. Released profiles keep their original pins.
// ---------------------------------------------------------------------------

const teachingProfiles = whiteboardInstructionProfiles().filter(
  (profile) => whiteboardInstructionFeatures(profile)?.teaching,
);
const methodProfiles = teachingProfiles.filter(
  (profile) => whiteboardInstructionFeatures(profile)!.boardMethod !== null,
);
/** What `nativeQuestionScope` returns for an explanation that cites no learner task. */
const eligibleExplanation: QuestionScope = {
  required: false,
  items: [],
  subject: 'MATH',
  optionalStop: true,
};

// Per profile and format: system code points, SHA-256 of the system string and of the
// user string. A released profile's row never changes: a correction is a new profile.
const profilePins: Record<
  string,
  Record<(typeof formats)[number], readonly [number, string, string]>
> = {
  // The rows below were corrected in place by the code review fixes of 20 Dec 2026
  // (CR-02 and CR-04), while the local database held no attempt admitted on any profile
  // (checked before and after the change). From the first admitted attempt on, a row
  // never changes again: a correction is then a new profile with its own rows.
  'math-board-1': {
    // Phases 3 and 4 of the plan share this profile.
    episode: [
      42417,
      '5fc8713e3b258bcd75af2fdc8493055bab95e5786bf37d25d0e5528a30d53990',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      42706,
      '4b0a46e2bb573ef2e909e38ac13a4b8a1acc22b8c74ed4f0fd914b7383947763',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
    episode_reports: [
      43014,
      '78e8c536cfbc62c4356c049bc7de2a7360d31e55f10afa266bb5972215d92e8e',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks_reports: [
      43303,
      '778dd8b8c689e01f3549e1ac666f445d26b87ebd34218d9bceefbc8b3e231093',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
  },
  'math-board-2': {
    episode: [
      43742,
      'e7e39f76a12959784eae6d4e31ddece69785fec1b1c73218c4904edff6a05000',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      44031,
      '2f48f74665820bf363d3874a91a0b169a4984236a8c0667b20a5a661c4e7bb01',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
    episode_reports: [
      44339,
      'e62faedcda81feed060b426aa94576920bddb02b69c19dd0bcd9e581bec7b992',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks_reports: [
      44628,
      '0e2653c757e57bebb31f802e9435c5a8398f2063130b1c72c1d311cbb524854d',
      '226a0200e54993e0ab7c09f9327293a10b188d355c8a1068cbc9833d2d822ec4',
    ],
  },
  // The first profile whose user string differs from the baseline, in the two formats
  // that carry check instructions. The pinned episode is an explanation that cites no
  // learner task, the one episode invited to hold an optional thinking stop.
  'math-board-3': {
    episode: [
      44199,
      '9ffdbdf01b94bc28620046b79b175e5cdd47ec66425c19c8376dd1ebe43dd6f5',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      44488,
      '2ce4e4210fc1e421ae8325a218588e173b1ca4e44b71a1f40b7f101f418fd071',
      '638ed742aab126af0065e6fbbf7b176711a1d355ade87904601b655b5f8b9278',
    ],
    episode_reports: [
      44796,
      '4abbd9346ad6c5e5da9a169c5ff1505db6b7e2a8cd01fd625554845925b3719f',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks_reports: [
      45085,
      '032584a85cffe33a6119d8666b6dbe0478d055e796b77497cb738699dc6ca792',
      '638ed742aab126af0065e6fbbf7b176711a1d355ade87904601b655b5f8b9278',
    ],
  },
  'math-board-4': {
    episode: [
      42659,
      '742b18e45bfb623691af5c9d9feeba808a446af136195a49a953bdc63153eaa3',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      42948,
      '366c0dd3c6beb18af10f75af41615a41543bc252b3a3cadaf522346b151f5177',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_checks_reports: [
      43545,
      '1356c3e8165afd113862bcd37039441126210951f442fd45f3e574e0d3d7da75',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_reports: [
      43256,
      '76cce0eb9e6192050788cd5b6b04b884c0a240e5db2866df5e09dc74b8a0e19a',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
  },
  'math-board-5': {
    episode: [
      42788,
      '52e08356764e842972d7bc69e56ded236b66572469983f90f24abe9bd45562c0',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      43077,
      'e3e49979ca1cceb6ea47ece75ef7e5be768b782880a4ce36e854009ac3fc33f9',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_checks_reports: [
      43674,
      '9d3032aca740033221e385ad70712e2651e573088bf025013acaa6a953b0042f',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_reports: [
      43385,
      'ae4aeb4f7b964272841f3e809a6b3f2698978b1692f0b795ea3b330207af6427',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
  },
  'math-board-6': {
    episode: [
      42366,
      '53afd0d80c6b2fbbac35b0502f1b3915728c0fc90d239fd8bf105624fc9c9452',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      42655,
      '8a1f2410d660a1d4a713ced780d9a172207c98d06cd617be2e96445e5a55dd57',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_checks_reports: [
      43252,
      '1975eeedb6c7c438c671ca9835a643704a5f354021d2cdfbc923ae754930744f',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_reports: [
      42963,
      'b7bca1ae2956ff24983a1cae7a007cf07c72ee3fe89ca7d7e193d0f8d6f1dd5c',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
  },
  'math-board-7': {
    episode: [
      28685,
      'bb6b886702372be2a4d216afe722b3034eafd0c5d88543e760fcb985996c6aad',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
    episode_checks: [
      29006,
      'ac9c6131b2570c2daf16250f874e5d3da0a96f0040ee056b1112704da363f6c7',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_checks_reports: [
      29603,
      '070feeb09601411a311c8c443264fbdd6fa1f869cbc4728a49bca8521fc45b3c',
      '2df10e0742533933ecab5329d9f1e80c2829f010ccb36df63d3a655c42c151d3',
    ],
    episode_reports: [
      29282,
      '776397f7a1657fbffa8c7089c019f0e17ae248f5858968d4ebf58b0efe059de5',
      'd07b1b2ad887082f68d684898d955baab3ecca6c7089dadc00393b0c0523310c',
    ],
  },
  'math-board-7-persona': {
    episode: [
      27408,
      '479ba9c8ad2c6a7f16bb444e1533d53804443e9047c441d2a2934f75bd3a4128',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks: [
      29921,
      'bf2e1c44ca6571798599a826ffe960e11b8fdacde66822b234fae811ebec34db',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks_reports: [
      30518,
      'a287574c7f9b3511afe3b23cd647ea650e97869fc8c06f3cc7748edd42dfd3ef',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_reports: [
      28005,
      'e1f92bb69ae017da2cd2408160cab9084d83be2068cab14bb6d369b90e37c699',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
  },
  // Relational board, Phase 1 (21 Dec 2026): math-board-7-persona with only the layout
  // instructions and the placed output contract changed. The user string is the same.
  'math-board-8': {
    episode: [
      28659,
      '0f7189a0f623779387c48662852e7d303d7574fbb23dfee8bacf7398a48cf8d6',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks: [
      31172,
      'da19edcd8a74f332fca07ba58e21e335518110b765533d6adf4b5eb0b79d8657',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks_reports: [
      31769,
      'a01c2cf83824944bf01089a288c01fbd83f656a07d09133071301e350de5d5bd',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_reports: [
      29256,
      '27029419b0e56b991386cc85c6695d885e56bd33ad8de09f7872c89b8013dac5',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
  },
  'math-board-9': {
    episode: [
      28783,
      '5886e9eddc71d426ae201481207e63cac1be4682e968aba2e77bd91fc336e9ea',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks: [
      31296,
      '8d3ed52d8f175b1fd63383230b8ea7baab2eebd0a41e36d51ece025160447461',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks_reports: [
      31893,
      '00ad214ddbd9da346a44e6e1f0bb85228c9b17ac56b3b3d92f8c34b502708140',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_reports: [
      29380,
      '9771a2691df463cfcaddf4498e41df4fd7e8138602f2a8dccba264c297b1204f',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
  },
  // Phase 3: semantic figures, keeping the same user message.
  'math-board-10': {
    episode: [
      29672,
      '7cd760dea288b2aa666f8c2a4556340918fac74ff927b4896eb8596fe014d2a7',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks: [
      32185,
      'a5029927146cdac107ebd3ab7ca953d3e32353272938de575fcb0c252eaf6dfd',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks_reports: [
      32782,
      'aed735be7a0cefdda5e7e80919e58a06954849aac9769123da2d561e3dba64b4',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_reports: [
      30269,
      'b17dc5a7068b9c3f91af92a38b2d3893a3e912687decd09db9e6034407ecd5cd',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
  },
  // Phase 4: exact teacher-pen semantics, keeping the user message unchanged.
  'math-board-11': {
    episode: [
      30161,
      'e87f5c7a05854cb026584a947013591b2d31d56aa5018cfdb2d79ae2af171b2b',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks: [
      32674,
      'ca36e2954d47e9d8f2b3d94f09cf5d77fc0fedbf7269dece192a5523fa137ebe',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks_reports: [
      33271,
      '76421cd615f6ea7e1b3d08c47de02c9f50ea155ca732fbb7423d38d3ebe75371',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_reports: [
      30758,
      'dfefc3a97a6b149261f18ca9f62851a59a75e9878fda3398ae7a1365f2e015d3',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
  },
  // Guided board: progressive formulas, inline math and precise contextual gestures.
  'math-board-12': {
    episode: [
      31264,
      'a2d9b703f3714a0d317becec55cdbe86d2c041d7dff0fb8089c213ac9a3e4160',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks: [
      33777,
      'f42624f59707adf49258bfd87cb111bd7f754a32eb87ba95d3c967240f92b00f',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_checks_reports: [
      34374,
      '23e4393f01182ddb9b87f1cd2d8f7707d62769352e9395099773fc2885bd0a29',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
    episode_reports: [
      31861,
      '91c763be70ecb2404ca89bcb938eb5ec0f8929247fea9cc05c96f83c0daa2eb5',
      '6ddbada60fe46b5a25c9e1a8a794877d1a688623b97782a4dc6beae71c37c8e5',
    ],
  },
};

// Live Najdi baseline sizes, excluding the separate shared persona change.
const baselineSizes = {
  episode: 37916,
  episode_checks: 38205,
  episode_reports: 38513,
  episode_checks_reports: 38802,
};

it('preserves the baseline sizes outside the shared teacher update', async () => {
  const seen: Record<string, number> = {};
  for (const format of formats)
    seen[format] = Array.from(
      beforeTeacherUpdate((await capture('MATH', format)).system, 'MATH'),
    ).length;
  expect(seen).toEqual(baselineSizes);
});

it.each(teachingProfiles)('pins the %s instructions in every format', async (profile) => {
  const seen: Record<string, readonly [number, string, string]> = {};
  for (const format of formats) {
    const { system, user, keys } = await capture(
      'MATH',
      format,
      {},
      {
        whiteboardInstructionProfile: profile,
        // The pinned episode is an explanation that cites no learner task: the one episode
        // a thinking-stop profile invites an optional stop in (code review fix CR-02).
        ...(format.includes('checks') ? { questions: eligibleExplanation } : {}),
      },
    );
    // A labelled attempt looks its own text up first.
    expect(keys[0]).toEqual([system, user]);
    expect(system).not.toMatch(/\{\{|\{\{\/if/);
    seen[format] = [Array.from(system).length, hash(system), hash(user)];
  }
  expect(seen).toEqual(profilePins[profile]);
});

// Relational board (math-board-8): the example the prompt shows is valid under the exact
// strict schema the call sends, and so is the placed operation the prompt quotes.
it.each(['math-board-8', 'math-board-9', 'math-board-10', 'math-board-11', 'math-board-12'])(
  'keeps the %s prompt, example and strict wire schema consistent',
  async (profile) => {
    for (const format of formats) {
      const { system } = await capture(
        'MATH',
        format,
        {},
        { whiteboardInstructionProfile: profile },
      );
      const features = whiteboardInstructionFeatures(profile)!;
      const blocks = features.blockLayout === true;
      const placed = format.replace(
        /^episode/,
        features.guidedBoard
          ? 'episode_placed_blocks_figures_marks_guided'
          : features.semanticMarks
            ? 'episode_placed_blocks_figures_marks'
            : features.semanticFigures
              ? 'episode_placed_blocks_figures'
              : blocks
                ? 'episode_placed_blocks'
                : 'episode_placed',
      ) as BoardFormat;
      if (blocks) {
        expect(system).toContain('"column" starts a second column');
        expect(system).toContain('Fill a previously blank cell');
        expect(system).not.toContain('x,y is the top-left corner. rows');
      }
      if (features.semanticFigures) {
        expect(system).toContain('The declaration shows nothing.');
        expect(system).toContain('Never include an inferred answer or reveal a result early.');
        expect(system).toContain('plot.curve-1');
      } else {
        expect(system).not.toContain('The declaration shows nothing.');
      }
      if (features.semanticMarks) {
        expect(system).toContain('double_underline');
        expect(system).toContain('sourceStep and its exact approved matching term');
        expect(system).not.toContain('| spotlight |');
      }
      if (features.guidedBoard) {
        expect(system).toContain('append only the newly taught suffix with extend');
        expect(system).toContain('avoid repeating vague بسّط');
        expect(system).toContain('Choose pen gestures for teaching');
        expect(system).not.toContain('Keep each spoken formula in one part');
      }
      const wire = await boardContract(placed).output.responseFormat;
      if (wire?.type !== 'json' || !wire.schema) throw new Error('Missing episode schema');
      const schema = z.fromJSONSchema(wire.schema as z.core.JSONSchema.JSONSchema);
      const example = JSON.parse(system.match(/^Example episode: (.+)$/m)![1]!);
      expect(schema.parse(example)).toEqual(example);
      expect(boardSchema(placed).safeParse(example).success).toBe(true);
      const quoted = JSON.parse(system.match(/^\{"op":"equation","id":"eq2".+\}$/m)![0]!);
      expect(quoted.place).toEqual({ relation: 'below', target: 'eq1' });
      const withQuoted = structuredClone(example);
      withQuoted.program.steps[0].sentences[0].parts[1].ops.push({ ...quoted, color: null });
      expect(boardSchema(placed).safeParse(withQuoted).success).toBe(true);
      // Placed writes and equations take no coordinates in the instructions either.
      expect(system).toContain('Never give x, y, size or anchor for them');
      expect(system).not.toContain('- write: size defaults to 40.');
    }
  },
);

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

it.each(methodProfiles)(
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
      'Use a background-only real-life link only when it supports the mathematics it is printed beside; otherwise omit it. Always teach a task, definition, summary, caution or study tip printed in one.',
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
      ...(whiteboardInstructionFeatures(profile)?.semanticMarks
        ? ['Only an approved region can name a part of the image.']
        : ['Use them with verified geometry only, and never guess bounds.']),
      'Before solving a new type or a multi-stage problem, write a short plan',
      'Write each meaningful transformation on its own line even on repeats.',
      'withhold all solution guidance until the authorized reveal after all required stops',
      'Never invent misconceptions, claim frequency or attribute a mistake or reply to the learner.',
      'Recheck the corrections and their dependencies against the available evidence.',
    ])
      expect(system.split(kept), kept).toHaveLength(2);
  },
);

it.each(methodProfiles)(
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
      'respecting Learner tasks. Leave a background-only link out of speech and ink when it does not support the mathematics of that element. Always keep a task, definition, summary, caution or study tip printed in it.',
    );
  },
);

const bookBrief = 'اشرح لطلابك على السبورة المحتوى التالي من الكتاب المدرسي.';

it('keeps only the approved brief and cited book in the math-board-7-persona user message', async () => {
  const text = 'مثال ٤\nأوجد قيمة الدالة.\nالحل\nf(6)=60';
  const sourceContext = buildSceneSourceContext(
    { type: 'whiteboard-episode', teachingRole: 'worked_example', sourceContentUnitIds: ['line'] },
    [
      { id: 'line', title: 'مثال', text, contentRevisionId: 'rev1' },
      { id: 'other', text: 'hidden source' },
    ],
    { includeCitations: true },
  );
  const scene = { teachingRole: 'worked_example' as const };
  const options = {
    sourceContext,
    learnerLevel: 'الصف الثاني عشر',
    learnerFirst: true,
    predecessorBoard: [{ id: 'old-ink' }],
    approvedSourceAssets: [{ ref: 'approved-image' }],
    correctiveContext: 'repair-target',
    questions: eligibleExplanation,
  };
  const request = (whiteboardInstructionProfile: string) =>
    capture('MATH', 'episode_checks_reports', scene, { ...options, whiteboardInstructionProfile });
  const { system, user, keys } = await request('math-board-7-persona');
  expect(user).toBe(bookBrief + '\n\n' + text);
  expect(system).toContain('a Saudi Grade 12 maths teacher');
  for (const token of [
    'old-ink',
    'approved-image',
    'repair-target',
    'CONTENT_UNIT',
    'rev1',
    'simpleCalculation',
  ])
    expect(system).toContain(token);
  expect(system).not.toContain('f(6)=60');
  expect(system + user).not.toMatch(
    /hidden source|Use separate rows below existing ink|## Mathematics method|A teacher guide supports/,
  );
  expect(keys.slice(1)).toEqual((await request('math-board-7')).keys.slice(1));
});

it('keeps withheld answers out of both math-board-7-persona messages and uses the lesson grade', async () => {
  const scene = { teachingRole: 'check_understanding' as const };
  const sourceContext = buildSceneSourceContext(
    { type: 'whiteboard-episode', ...scene, sourceContentUnitIds: ['line'] },
    [{ id: 'line', text: 'protected solution text' }],
  );
  const { system, user } = await capture('MATH', 'episode_checks', scene, {
    whiteboardInstructionProfile: 'math-board-7-persona',
    learnerLevel: 'الصف ٩',
    sourceContext,
    questions: { required: true, requireAnswer: false, items: [], subject: 'MATH' },
  });
  expect(system).toContain('a Saudi Grade 9 maths teacher');
  expect(user).toBe(bookBrief);
  expect(system + user).not.toContain('protected solution text');
});

// Keep accuracy, dignity and answer protection independent of humor timing.
const humorLimits = [
  'It stays respectful and age-appropriate',
  'never mocks a learner, a group, a region or a way of speaking',
  'never touches a Quran verse, a hadith or a religious matter',
  'never changes, blurs or exaggerates the scientific meaning, a value or a definition',
  'never hints at an answer the learner has not yet attempted',
  'is left out wherever it would distract from a difficult step',
  'Never copy them mechanically.',
];

it.each(teachingProfiles)(
  'keeps %s teacher safeguards while respecting its humor policy',
  async (profile) => {
    const plain = await capture('MATH', 'episode_checks');
    const { system } = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    if (whiteboardInstructionFeatures(profile)!.minimalPersona) {
      expect(system.split('You’re معلم كفو')).toHaveLength(2);
      expect(system).not.toMatch(
        /## Teacher Behavior and Humor|You are Kafuo's teacher|Grade 12 maths teacher/,
      );
      for (const phrase of [
        'The joke is always on the maths or yourself, never on a student.',
        'what each step is, why we take it, and how to carry it out',
        'Never assume you heard an answer.',
        'The supplied textbook is your sole academic authority.',
        'التشكيل الجزئي',
        'Keep humor away from sensitive or sacred passages.',
        'Give no clues before an authorized reveal.',
      ])
        expect(system).toContain(phrase);
      return;
    }
    const natural = whiteboardInstructionFeatures(profile)!.naturalHumor === true;
    const policy = (text: string) =>
      text.slice(
        text.includes('اللهجة النجدية المعاصرة')
          ? text.indexOf('Speak naturally throughout')
          : text.indexOf('## Spoken Language — Server Policy (Highest Priority)'),
        text.indexOf('## Spoken Script'),
      );
    const classroom = (text: string, heading: string) => {
      const block = policy(text);
      expect(block.split(heading), heading).toHaveLength(2);
      return block.slice(block.indexOf(heading));
    };
    const baseline = plain.keys[1]![0];
    const before = classroom(baseline, '### Educational Humor');
    expect(system.includes('اللهجة النجدية المعاصرة')).toBe(natural);
    expect(Array.from(before)).toHaveLength(1308);
    if (!natural) {
      const after = classroom(system, '### Teacher Presence and Humor');
      expect(policy(system).slice(0, -after.length)).toBe(
        policy(baseline).split('### Educational Humor')[0],
      );
      expect(Array.from(after).length).toBeLessThanOrEqual(Array.from(before).length);
      for (const limit of humorLimits) {
        expect(before.split(limit), limit).toHaveLength(2);
        expect(after.split(limit), limit).toHaveLength(2);
      }
      expect(after).toContain('Sound like a patient teacher the class enjoys');
      expect(after).toContain('a callback to a line said earlier,');
      expect(after).not.toContain('Light educational humor is welcome');
    }
    for (const phrase of [
      'Never force a joke or add one by habit',
      'A lesson may have none.',
      'A playful line is welcome when it carries the idea itself',
      'after the idea has landed',
      'keep a playful observation until the idea has landed',
    ])
      expect(system.includes(phrase), phrase).toBe(!natural);
    expect(system.includes('Humor that is imagined')).toBe(!natural);
    expect(system.includes('## Teacher Behavior and Humor')).toBe(natural);
    if (natural) {
      expect(policy(system)).toEqual(policy(plain.system));
      const behavior = system
        .split('## Teacher Behavior and Humor')[1]!
        .split('## Teaching Mission')[0]!;
      for (const phrase of [
        'without assuming who is listening',
        'without calling it easy',
        'Encourage the effort or strategy',
        'Never praise an unseen answer',
        'a callback to something actually said',
        'an unexpected punchline',
        'Skip humor in sensitive or protected passages',
        'Academic framing limits apply to humor only when it teaches a claim, analogy or example',
        'Never distort a fact, value or definition',
        'hint at a protected answer',
        'Never mock a learner, group, region or accent',
        'Never joke about religion or sacred texts',
      ])
        expect(behavior, phrase).toContain(phrase);
      expect(system).toContain('comic timing, playful misdirection, unexpected punchlines');
      expect(system).not.toContain('### Teacher Presence and Humor');
      expect(system).not.toContain('### Humor in the teacher');
      expect(system).toContain('عطوني فرصة أدخل أول!');
      expect(system).toContain('بتبرد، بس على مهلها.');
      expect(system).toContain('تعبنا ندور على إكس');
      expect(system).toContain('Nothing playful or imagined beside a Quran verse or hadith.');
      expect(system).toContain('one analogy or personification said as an analogy');
      expect(system).toContain('You specialize in Mathematics and Mathematics Education,');
      expect(system).toContain('Actively notice and create funny moments in what you teach');
    }
    expect(system).not.toContain('### Educational Humor');
    expect(plain.system).not.toContain('### Teacher Presence and Humor');
    // No form of address that assumes the audience, no promise of ease.
    expect(system).not.toContain('يا شباب');
    expect(system).not.toMatch(/at least one genuinely amusing moment|each suitable explanation/);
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
    const ops = whiteboardInstructionFeatures(profile)?.blockLayout
      ? [
          {
            op: 'write',
            id: 'title',
            place: { relation: 'next', target: null },
            role: 'title',
            text: 'ميل المستقيم',
          },
        ]
      : [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }];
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
    const baselineOps = [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }];
    await writeOnce(undefined, baselineOps, {}, { recoveryScene: plain.recoveryScene });
    const baselineKey = key(plain.reuse.mock.calls[0]![0]);
    expect(labelledKey).not.toBe(baselineKey);

    // The labelled reply is saved: the same attempt resumes with no call at all.
    const saved = new Map([[labelledKey, plainAnswer(ops)]]);
    const resumed = scene(saved);
    const step = await writeOnce(profile, ops, {}, { recoveryScene: resumed.recoveryScene }, 0);
    expect(step.sentences.map((s) => s.text)).toEqual(plainSentences);
    expect(resumed.reuse).toHaveBeenCalledTimes(1);
    // A baseline attempt never finds it, and a labelled attempt never finds a baseline one.
    await writeOnce(undefined, baselineOps, {}, { recoveryScene: scene(saved).recoveryScene }, 1);
    const baselineOnly = new Map([[baselineKey, plainAnswer(baselineOps)]]);
    await writeOnce(profile, ops, {}, { recoveryScene: scene(baselineOnly).recoveryScene }, 1);
    // And the baseline still resumes from its own reply, exactly as before any profile.
    await writeOnce(
      undefined,
      baselineOps,
      {},
      { recoveryScene: scene(baselineOnly).recoveryScene },
      0,
    );
  },
);

it('reuses the exact governed pair after a transient registry miss, without dispatch', async () => {
  const [skillId, version] = subjects.MATH;
  const ref = { skillId, version };
  const scope = {
    teachingModel: { key: 'g5', version: 'g5.v16' },
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
    teachingFlow: [
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach.',
        skillPolicy: {
          required: [{ role: 'primary', scope: 'every_instructional_scene', skill: ref }],
          allowed: [ref],
          preferred: [],
          combinationRestrictions: [],
        },
      },
    ] as never,
  };
  const label = 'math-board-3';
  const ops = [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }];
  const entries = new Map<string, string>();
  const store = {
    read: async (name: string) => entries.get(name) ?? null,
    save: async (name: string, text: string) => {
      entries.set(name, text);
    },
  };
  const recovery = (id: string) => sceneRecovery(store as never, 0, id);
  const first = recovery('previous');
  const lookups = vi.spyOn(first, 'reuse');
  await writeOnce(label, ops, {}, { recoveryScene: first });
  await first.commit();
  expect(entries.size).toBe(1);
  const pair = lookups.mock.calls[0]![0];
  // Even when an independent registry check would miss, it cannot veto the
  // retained label before the call's governed bodies arrive.
  expect(
    effectiveWhiteboardProfile(label, { ...scope, skillsDir: 'tests/nonexistent-registry' }),
  ).toBeUndefined();
  const retained = retainedWhiteboardProfile(label, scope);
  const resolvedSkills = [...resolveFlowSkillPolicies(scope.teachingFlow).values()].map((d) => ({
    skillId: d.skillId,
    version: d.version,
    definition: d.content,
  }));
  const resumed = recovery('next');
  const hits = vi.spyOn(resumed, 'reuse');
  await writeOnce(retained, ops, {}, { resolvedSkills, recoveryScene: resumed }, 0);
  expect(hits).toHaveBeenCalledTimes(1);
  expect(hits.mock.calls[0]![0]).toEqual(pair);
  const changed = resolvedSkills.map((d) => ({ ...d, definition: d.definition + ' changed' }));
  const other = await capture(
    'MATH',
    'episode',
    {},
    { whiteboardInstructionProfile: retained, resolvedSkills: changed },
  );
  for (const candidate of other.keys)
    expect(await recovery('different').reuse(candidate)).toBeNull();
});

// Fourth review F4-09, WRITER LEVEL. The test above and this one start at the writer: they
// prove what `generateClassroomWhiteboardEpisode` looks up once it holds the retained label
// and the governed definitions. That the runner, a resume, a correction, a regeneration, an
// insertion, an edit and a review repair really hand it both is proved at their own
// boundaries in tests/teaching-package/attempt-instruction-profile.test.ts.
//
// Fails if the lookup pair of a labelled episode depends on anything but the label and the
// call's own definitions, if a candidate is added, dropped or reordered, or if a reply is
// served to another pair (classroom-generation.ts, `episodeProfile` and the `firstPrompt`
// lookup behind it).
it.each(formats)(
  'writer level: finds a saved math-board-3 %s reply by its exact pair with the governed definitions of the same request',
  async (format) => {
    const [skillId, version] = subjects.MATH;
    const ref = { skillId, version };
    const flow = [
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach.',
        skillPolicy: {
          required: [{ role: 'primary', scope: 'every_instructional_scene', skill: ref }],
          allowed: [ref],
          preferred: [],
          combinationRestrictions: [],
        },
      },
    ] as never;
    const scope = {
      teachingModel: { key: 'g5', version: 'g5.v16' },
      subjectCode: 'MATH',
      teachingMode: 'whiteboard',
      teachingFlow: flow,
    };
    const label = 'math-board-3';
    const ops = [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }];
    const shape: Partial<ClassroomWhiteboardWriterOptions> = {
      scientificIssueReporting: format.endsWith('reports'),
      ...(format.includes('checks') ? { questions: eligibleExplanation } : {}),
      sacredText: { mode: 'short', quotes: [] },
    };
    const entries = new Map<string, string>();
    /** One writer call on a store of saved replies: every lookup it made, in order. */
    const write = async (
      profile: string | undefined,
      extra: Partial<ClassroomWhiteboardWriterOptions>,
      calls: number,
      parts = entries,
    ) => {
      const store = {
        read: async (name: string) => parts.get(name) ?? null,
        save: async (name: string, text: string) => void parts.set(name, text),
      };
      const scene = sceneRecovery(store as never, 0, 'stage-' + calls + '-' + parts.size);
      const reuse = vi.spyOn(scene, 'reuse');
      await writeOnce(profile, ops, {}, { ...shape, ...extra, recoveryScene: scene }, calls);
      await scene.commit();
      return reuse.mock.calls.map(([input]) => input as [string, string]);
    };
    const empty = () => new Map<string, string>();

    // The reply is paid for once and saved under the live pair.
    const candidates = await write(label, {}, 1);
    const saved = entries.get('scene:0')!;
    expect(JSON.parse(saved)).toHaveLength(1);
    // The same request later: a standalone look at the registry fails, and it decides
    // nothing. The label is the attempt's, the definitions are the governed resolver's.
    expect(
      effectiveWhiteboardProfile(label, { ...scope, skillsDir: 'tests/nonexistent-registry' }),
    ).toBeUndefined();
    const retained = retainedWhiteboardProfile(label, scope);
    expect(retained).toBe(label);
    const governed = [...resolveFlowSkillPolicies(flow).values()].map((d) => ({
      skillId: d.skillId,
      version: d.version,
      definition: d.content,
    }));
    // One lookup, the first candidate of the original list, no dispatch, nothing rewritten.
    expect(await write(retained, { resolvedSkills: governed }, 0)).toEqual([candidates[0]]);
    expect(entries.get('scene:0')).toBe(saved);

    // On a miss the whole list is the original one: same pairs, same order, same number.
    expect(await write(retained, { resolvedSkills: governed }, 1, empty())).toEqual(candidates);
    // Behind the live pair it is the unlabelled attempt's list, entry for entry (a pair the
    // history holds twice would stay twice: the comparison is positional).
    const plain = await write(undefined, {}, 1, empty());
    expect(candidates).toHaveLength(plain.length);
    expect(candidates.slice(1)).toEqual(plain.slice(1));
    expect(candidates[0]).not.toEqual(plain[0]);

    // Other bytes under the same id and version are not the approved Skill: the baseline
    // list, in which the saved board-3 pair does not appear, and one ordinary request.
    const changed = governed.map((d) => ({ ...d, definition: d.definition + '\nAn edited line.' }));
    const other = await write(retained, { resolvedSkills: changed }, 1, new Map(entries));
    expect(other.some((key) => key[0] === candidates[0]![0] && key[1] === candidates[0]![1])).toBe(
      false,
    );
    // And it is not the board-3 text under another Skill body: no profile rule is sent.
    const profileRule = 'Prepare a new idea briefly from the source';
    expect(candidates[0]![0]).toContain(profileRule);
    expect(other[0]![0]).not.toContain(profileRule);
    expect(plain[0]![0]).not.toContain(profileRule);
    // A baseline attempt does not take the board-3 reply either.
    expect(await write(undefined, {}, 1, new Map(entries))).toEqual(plain);
  },
);

// Negative test N3: nothing checks for a playful line. An episode with none is accepted
// on the first answer, with no retry and no issue.
it.each(teachingProfiles)('accepts a %s episode that has no playful line', async (profile) => {
  const step = await writeOnce(
    profile,
    whiteboardInstructionFeatures(profile)?.blockLayout
      ? [
          {
            op: 'write',
            id: 'title',
            place: { relation: 'next', target: null },
            role: 'title',
            text: 'ميل المستقيم',
          },
        ]
      : [{ op: 'write', x: 20, y: 40, text: 'ميل المستقيم' }],
  );
  expect(step.sentences.map((s) => s.text)).toEqual(plainSentences);
});

// Negative test N2: nothing requires a native drawing. An episode that shows the book's
// image and writes one line is accepted on the first answer under a drawing profile.
it.each(teachingProfiles.filter((profile) => whiteboardInstructionFeatures(profile)!.drawing))(
  'accepts a %s episode with the book image only and no native drawing',
  async (profile) => {
    const step = await writeOnce(
      profile,
      whiteboardInstructionFeatures(profile)?.blockLayout
        ? [
            {
              op: 'image',
              id: 'book-figure',
              place: { relation: 'next', target: null },
              src: '/approved/ten',
            },
            {
              op: 'write',
              id: 'caption',
              text: 'ميل المستقيم',
              role: 'note',
              place: { relation: 'below', target: 'book-figure' },
            },
          ]
        : [
            {
              op: 'image',
              id: 'book-figure',
              x: 160,
              y: 120,
              w: 520,
              h: 340,
              src: '/approved/ten',
            },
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
    if (whiteboardInstructionFeatures(profile)!.unifiedBoardRules) {
      const [board, rest] = system.split('## Teaching Model Flow');
      expect(board).toContain('### Figures and textbook images');
      expect(board).toContain('Draw a figure or schematic only if it fits legibly');
      expect(board).toContain('every relationship, label, marking and value');
      expect(board).toContain('use the approved textbook image as supplied');
      expect(board).toContain('even if cropped or in another language');
      if (whiteboardInstructionFeatures(profile)!.semanticMarks) {
        expect(board).toContain('Target a specific part only by its approved region.');
        expect(board).toContain('never estimate a pixel or guess a target');
        expect(board).toContain(
          'If a region or cancellation has no approval, do not substitute another target.',
        );
      } else {
        expect(board).toContain('Never use focus if the geometry is uncertain.');
      }
      expect(board).toContain('reconstruct it only if the source establishes all those details');
      expect(board).toContain('construct one from its own examples or data');
      expect(board).toContain('A missing drawing is never an error.');
      expect(rest).not.toMatch(
        /Figures: draw natively|Draw a figure natively|If the image is unavailable/,
      );
      expect(rest).toContain('Explain how to read the visual while pointing to its parts.');
    } else if (whiteboardInstructionFeatures(profile)!.drawing) {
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
      ...(whiteboardInstructionFeatures(profile)?.semanticMarks
        ? ['Only an approved region can name a part of the image.']
        : ['Use them with verified geometry only, and never guess bounds.']),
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
    // Owner decision (code review fix CR-02): optional prediction stops are kept apart
    // from required learner attempts.
    const optional =
      'No manual pause instructions. This explanation sets no learner task, so one optional ungraded prediction stop is allowed: {"afterStepId":"...","think":true} at a genuine decision. The question ends its own step, the player waits for the learner, and its answer is said and drawn only in later steps. Never a graded check, an added quiz or guided practice. The episode may have none. One stop per step.';
    const requiredOnly =
      "No manual pause instructions. No check on pure exposition. This episode sets an assigned learner task: use only the stops that task requires and add no prediction stop before or beside it. Show the complete task with its givens and its figure before the task's own stop, and keep every hint, method and solution after it. One stop per step.";
    const scopes: Record<'unknown' | 'eligible' | 'required', QuestionScope> = {
      // No positive evidence that the episode sets no task: never invited.
      unknown: { required: false, items: [], subject: 'MATH' },
      eligible: eligibleExplanation,
      required: { required: true, requireAnswer: false, items: [], subject: 'MATH' },
    };
    const stops = whiteboardInstructionFeatures(profile)!.thinkingStops;
    const expected = {
      unknown: original,
      eligible: whiteboardInstructionFeatures(profile)!.timedThinkingStops
        ? 'No manual pause instructions. In this explanation, allow one optional ungraded thinking stop at a real decision. Never pause for rhetorical questions. Use {"afterStepId":"...","think":"prediction"}. Choose recall, prediction or relationship (5s), simpleCalculation (10s) or deeperReasoning (15s). End the step with the question. Only say or draw the answer in later steps. No extra quiz or guided practice. One stop per step.'
        : optional,
      required: requiredOnly,
    };
    let labelled!: Awaited<ReturnType<typeof capture>>;
    for (const name of ['unknown', 'required', 'eligible'] as const) {
      const scene = name === 'required' ? { teachingRole: 'check_understanding' as const } : {};
      const plain = await capture('MATH', 'episode_checks', scene, { questions: scopes[name] });
      labelled = await capture('MATH', 'episode_checks', scene, {
        questions: scopes[name],
        whiteboardInstructionProfile: profile,
      });
      expect(plain.user.split(original), name).toHaveLength(2);
      if (whiteboardInstructionFeatures(profile)!.minimalPersona) {
        expect(labelled.user, name).toBe(bookBrief);
        expect(labelled.system, name).toContain(expected[name]);
      } else {
        expect(labelled.user, name).toBe(
          stops ? plain.user.replace(original, expected[name]) : plain.user,
        );
      }
      // The reconstructed older inputs never carry either new sentence.
      expect(labelled.keys.length).toBeGreaterThan(1);
      for (const [, user] of labelled.keys.slice(1)) {
        expect(user).not.toContain('optional ungraded prediction');
        expect(user).not.toContain('assigned learner task');
      }
    }
    if (!stops) return;
    if (whiteboardInstructionFeatures(profile)!.boardMethod === null) {
      expect(labelled.system).toContain('no learner attempt and no authorized thinking stop.');
      expect(labelled.system).not.toContain('no learner attempt.');
      expect(labelled.system).not.toContain('One exception: an explanation with no learner task');
    } else {
      expect(labelled.system).toContain(
        'Add no extra quiz, stop or unvalidated guided practice. One exception: an explanation with no learner task may hold one optional ungraded thinking stop at a real decision',
      );
      expect(labelled.system).toContain(
        "An episode with an assigned task keeps that task's stops and adds no prediction stop",
      );
    }
    expect(labelled.system).not.toContain('and no stop except');
    // An episode with no check scope has no check instructions to change.
    const bare = await capture('MATH', 'episode', {}, { whiteboardInstructionProfile: profile });
    expect(bare.user).toBe(
      whiteboardInstructionFeatures(profile)!.minimalPersona
        ? bookBrief
        : (await capture('MATH', 'episode')).user,
    );
  },
);

it('adds only step placement to the math-board-5 worked example', async () => {
  const placement =
    '- Place each step near the part of the question, givens, formula, diagram or previous work it uses so both are readable at once.\n';
  const compare = '- While explaining a link or comparison,';
  const example = (whiteboardInstructionProfile: string) =>
    capture(
      'MATH',
      'episode_checks_reports',
      { teachingRole: 'worked_example' },
      { whiteboardInstructionProfile },
    );
  const prior = await example('math-board-4');
  const current = await example('math-board-5');
  expect(current.system.split(placement)).toHaveLength(2);
  expect(current.system).toBe(prior.system.replace(compare, placement + compare));
  expect(current.user).toBe(prior.user);
  expect(current.keys.slice(1)).toEqual(prior.keys.slice(1));
});

it('keeps writing, drawing and placement together once in the math-board-6 worked example', async () => {
  const example = (whiteboardInstructionProfile: string) =>
    capture(
      'MATH',
      'episode_checks_reports',
      { teachingRole: 'worked_example' },
      { whiteboardInstructionProfile },
    );
  const prior = await example('math-board-5');
  const current = await example('math-board-6');
  const { system } = current;
  const continuity = system.split('### Board continuity')[1]!.split('### Figures')[0]!;
  expect(continuity).toContain('Write, draw or transform one meaningful part at a time.');
  expect(system.split('one meaningful part at a time')).toHaveLength(2);
  expect(continuity).toContain(
    'Keep related elements together and readable in the same view, including each step and what it depends on, diagrams and their expressions, and items being compared.',
  );
  expect(continuity).toContain('the same live object when each pair fits in one view');
  expect(system).not.toMatch(/Place each step near|While explaining a link or comparison/);
  const method = (text: string) =>
    text.split('## Mathematics method')[1]!.split('## Teaching Model Flow')[0]!;
  expect(method(system)).toBe(method(prior.system).replace(/^- Figures: .+\n/m, ''));
  expect(current.user).toBe(prior.user);
  expect(current.keys.slice(1)).toEqual(prior.keys.slice(1));
  expect(system.length).toBeLessThan(prior.system.length);
});

it.each(['explanation', 'worked_example', 'practice', 'summary'] as const)(
  'omits the subject skill and preserves authorized stops in the math-board-7 %s request',
  async (teachingRole) => {
    const request = (whiteboardInstructionProfile: string) =>
      capture('MATH', 'episode_checks_reports', { teachingRole }, { whiteboardInstructionProfile });
    const previous = await request('math-board-6');
    const current = await request('math-board-7');
    const start = previous.system.indexOf('## Mathematics method');
    const end = previous.system.indexOf('## Teaching Model Flow');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const withoutMethod = previous.system.slice(0, start) + previous.system.slice(end);
    expect(current.system).toBe(
      withoutMethod.replace(
        'no learner attempt.',
        'no learner attempt and no authorized thinking stop.',
      ),
    );
    expect(current.system).not.toMatch(
      /## Mathematics method|Teaching Skill Authority|mathematics-academic-teaching/,
    );
    expect(current.user).toBe(previous.user);
    expect(current.keys.slice(1)).toEqual(previous.keys.slice(1));
  },
);

it('omits the full math-board-7 subject skill in a non-compact lesson opener too', async () => {
  const opener = (whiteboardInstructionProfile: string) =>
    capture(
      'MATH',
      'episode',
      { teachingRole: 'orientation' },
      {
        whiteboardInstructionProfile,
        flowContext: {
          ...objective('MATH'),
          stageKey: 'lesson_opener',
          flowIndex: 0,
          instructions: 'Introduce the lesson.',
        },
      },
    );
  const prior = await opener('math-board-6');
  const current = await opener('math-board-7');
  expect(prior.system).toContain('PRIMARY SKILL: mathematics-academic-teaching@v6');
  expect(current.system).not.toMatch(
    /## Mathematics method|Teaching Skill Authority|mathematics-academic-teaching/,
  );
  expect(current.system).toContain('Introduce the lesson.');
  expect(current.user).toBe(prior.user);
  expect(current.keys.slice(1)).toEqual(prior.keys.slice(1));
});

it('keeps independent supporting techniques without restoring the math-board-7 subject skill', async () => {
  const [skillId, version] = subjects.MATH;
  const primary = { skillId, version };
  const supporting = { skillId: 'teach-back', version: 'v1' };
  const definition = readFileSync(
    `skills/agent-runtime/${skillId}/versions/${version}/SKILL.md`,
    'utf8',
  );
  const { system } = await capture(
    'MATH',
    'episode',
    { teachingSkills: { classification: 'instructional', primary, supporting: [supporting] } },
    {
      whiteboardInstructionProfile: 'math-board-7',
      resolvedSkills: [
        { ...primary, definition },
        { ...supporting, definition: 'A short supporting technique.' },
      ],
    },
  );
  expect(system.split('SUPPORTING SKILL: teach-back@v1')).toHaveLength(2);
  expect(system).toContain('A short supporting technique.');
  expect(system).not.toMatch(/## Mathematics method|PRIMARY SKILL:|mathematics-academic-teaching/);
});

it('keeps every profile inside the original mathematics writer budget', async () => {
  // The original episode_checks baseline with the shared teacher. The Najdi
  // rewrite shortens both the live baseline and the new profile. Keep the
  // original ceiling for the three frozen profiles and check the savings too.
  const base = 41436;
  const plain = await capture('MATH', 'episode_checks');
  expect(Array.from(plain.system).length).toBeLessThan(base);
  for (const profile of teachingProfiles) {
    const { system } = await capture(
      'MATH',
      'episode_checks',
      {},
      { whiteboardInstructionProfile: profile },
    );
    if (profile === 'math-board-4') expect(Array.from(system).length).toBeLessThan(43017);
    const growth = (Array.from(system).length - base) / base;
    // A design budget for review, never a runtime check: each revision stays modest.
    // The measured figures are in the implementation report.
    if (whiteboardInstructionFeatures(profile)!.boardMethod === null)
      expect(system.length).toBeLessThan(plain.system.length);
    else expect(growth, profile).toBeGreaterThan(0);
    expect(growth, profile).toBeLessThan(0.1);
  }
});

// Code review (regression evidence 3): the COMPLETE ordered lookup list, duplicates
// kept. A labelled attempt looks its own text up first; every lookup after it is the
// unlabelled attempt's, in the same order and the same number. No lookup is added.
it('keeps the whole ordered lookup list of an unlabelled attempt behind the live pair', async () => {
  for (const format of formats) {
    const plain = await capture('MATH', format);
    expect(plain.keys[0]).toEqual([plain.system, plain.user]);
    for (const whiteboardInstructionProfile of whiteboardInstructionProfiles()) {
      for (const questions of format.includes('checks')
        ? [undefined, eligibleExplanation]
        : [undefined]) {
        const labelled = await capture(
          'MATH',
          format,
          {},
          { whiteboardInstructionProfile, ...(questions ? { questions } : {}) },
        );
        expect(labelled.keys).toHaveLength(plain.keys.length);
        expect(labelled.keys[0]).toEqual([labelled.system, labelled.user]);
        expect(labelled.keys.slice(1)).toEqual(plain.keys.slice(1));
        // A profile with no feature is the baseline in every lookup, the first too.
        if (!whiteboardInstructionFeatures(whiteboardInstructionProfile)!.teaching)
          expect(labelled.keys).toEqual(plain.keys);
      }
    }
  }
});

// Code review fix CR-05: ONE eligibility decision. Where the lesson is not eligible, the
// system text, the check instructions and every lookup are the baseline's, together.
it.each(teachingProfiles)(
  'reads the baseline throughout where %s is not eligible',
  async (profile) => {
    const [skillId, version] = subjects.MATH;
    const definition = readFileSync(
      `skills/agent-runtime/${skillId}/versions/${version}/SKILL.md`,
      'utf8',
    );
    const primary = { skillId, version };
    const cases: Record<
      string,
      [Partial<SceneOutline>, Partial<ClassroomWhiteboardWriterOptions>]
    > = {
      'no resolved Skills': [{ teachingSkills: undefined }, { resolvedSkills: [] }],
      'Skills absent': [{ teachingSkills: undefined }, { resolvedSkills: undefined }],
      'another body under the pinned id': [
        {},
        { resolvedSkills: [{ ...primary, definition: definition + '\nAn edited line.' }] },
      ],
      'another version of the Skill': [
        {
          teachingSkills: { classification: 'instructional', primary: { skillId, version: 'v5' } },
        },
        { resolvedSkills: [{ skillId, version: 'v5', definition }] },
      ],
      'a subject code not in its stored form': [{}, { subjectCode: ' math ' }],
      'a padded subject code': [{}, { subjectCode: ' MATH ' }],
      'another model version': [
        {},
        { flowContext: { ...objective('MATH'), teachingModelVersion: 'g5.v15' } },
      ],
    };
    for (const [name, [scene, overrides]] of Object.entries(cases)) {
      for (const questions of [
        eligibleExplanation,
        { required: true, requireAnswer: false, items: [], subject: 'MATH' } as QuestionScope,
      ]) {
        // The subject the call reads is the scope's when it has one.
        const scope = overrides.subjectCode
          ? { ...questions, subject: overrides.subjectCode }
          : questions;
        const plain = await capture('MATH', 'episode_checks', scene, {
          ...overrides,
          questions: scope,
        });
        const labelled = await capture('MATH', 'episode_checks', scene, {
          ...overrides,
          questions: scope,
          whiteboardInstructionProfile: profile,
        });
        expect(labelled.system, name).toBe(plain.system);
        expect(labelled.user, name).toBe(plain.user);
        expect(labelled.keys, name).toEqual(plain.keys);
        expect(labelled.system, name).not.toContain('Teacher Presence');
        expect(labelled.user, name).not.toContain('optional ungraded prediction');
        expect(labelled.user, name).not.toContain('assigned learner task');
      }
    }
  },
);

it.each(teachingProfiles)(
  'keeps %s on a structural scene of an eligible lesson, which has no Skill of its own',
  async (profile) => {
    const structural = {
      teachingRole: 'orientation' as const,
      teachingSkills: { classification: 'non-instructional' as const },
    };
    const plain = await capture('MATH', 'episode', structural);
    const labelled = await capture('MATH', 'episode', structural, {
      whiteboardInstructionProfile: profile,
    });
    // The lesson's Skills still resolve to the pinned mathematics Skill.
    expect(labelled.system).not.toBe(plain.system);
    expect(labelled.system).toContain(
      whiteboardInstructionFeatures(profile)!.minimalPersona
        ? 'You’re معلم كفو'
        : whiteboardInstructionFeatures(profile)!.naturalHumor
          ? '## Teacher Behavior and Humor'
          : 'Teacher Presence',
    );
    expect(labelled.keys.slice(1)).toEqual(plain.keys.slice(1));
  },
);

it('decides one Writer call from the call’s own model, subject and resolved Skills', () => {
  const [skillId, version] = subjects.MATH;
  const definition = readFileSync(
    `skills/agent-runtime/${skillId}/versions/${version}/SKILL.md`,
    'utf8',
  );
  const call = {
    teachingModelKey: 'g5',
    teachingModelVersion: 'g5.v16',
    subjectCode: 'MATH',
    resolvedSkills: [{ skillId, version, definition }],
  };
  for (const profile of whiteboardInstructionProfiles())
    expect(episodeWhiteboardProfile(profile, call)).toBe(profile);
  // The registry's own shape (`content`) reads the same.
  expect(
    episodeWhiteboardProfile('math-board-3', {
      ...call,
      resolvedSkills: [{ skillId, version, content: definition }],
    }),
  ).toBe('math-board-3');
  for (const other of [
    { ...call, subjectCode: 'PHYSICS' },
    { ...call, subjectCode: 'math' },
    { ...call, subjectCode: ' MATH ' },
    { ...call, subjectCode: null },
    { ...call, subjectCode: undefined },
    { ...call, teachingModelVersion: 'g5.v15' },
    { ...call, teachingModelKey: 'g4' },
    { ...call, resolvedSkills: [] },
    { ...call, resolvedSkills: undefined },
    { ...call, resolvedSkills: [{ skillId, version: 'v5', definition }] },
    { ...call, resolvedSkills: [{ skillId, version, definition: definition + ' ' + 'x' }] },
    { ...call, resolvedSkills: [{ skillId: 'physics-conceptual-teaching', version: 'v4' }] },
  ])
    expect(episodeWhiteboardProfile('math-board-3', other)).toBeUndefined();
  for (const label of [undefined, null, '', 'math-board-999', 'baseline'])
    expect(episodeWhiteboardProfile(label, call)).toBeUndefined();
});

it('holds the same pinned Skill body the generation package holds', () => {
  const guard = readFileSync(
    'lib/server/teaching-package/whiteboard-instruction-profile.ts',
    'utf8',
  );
  const register = readFileSync(
    'packages/@openmaic/generation/src/whiteboard-rule-projection.ts',
    'utf8',
  );
  const pinned = register.match(/'mathematics-academic-teaching@v6':\s*'([0-9a-f]{64})'/)![1]!;
  expect(guard).toContain(`'${pinned}'`);
});
