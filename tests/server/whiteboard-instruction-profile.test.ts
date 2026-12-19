// Mathematics teaching experience plan (20 Dec 2026). The pins in
// `whiteboard-instructions.test.ts` stay untouched. This file pins what a
// whiteboard instruction profile may and may not change.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { whiteboardInstructionProfiles } from '@openmaic/generation';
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
