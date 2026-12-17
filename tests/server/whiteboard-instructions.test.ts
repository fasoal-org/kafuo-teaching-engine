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
        /\| op \| fields|contract is closed|scientific_inaccuracy|suspectedContent/,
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
      expect(system.split('## Board operations')[0]).toBe(original.split('## Board operations')[0]);
      const teaching = (text: string) =>
        text.split('### Transforms')[1]!.split('## Scientific issue reports')[0];
      expect(teaching(system)).toBe(teaching(original));
      for (const rule of [
        'Preserve punctuation and never split a word',
        'Keep drawing dependencies in spoken order',
        'Keep each spoken formula in one part',
        'Always use "middle" for Arabic text',
        'Every board reference points to a live object when used.',
        'Never put reports, source markers or their metadata',
        'PRIMARY SKILL: ' + subjects[subject].join('@'),
      ]) {
        expect(system.split(rule), rule).toHaveLength(2);
      }
      if (subject === 'MATH') {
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
