/**
 * GTP DG2-WP2 T2 (prep doc §4.1–§4.2): register 4 on the development Teaching Model only.
 * Register 3 is today's object byte for byte for every pinned version and for a call
 * without a version; register 4 changes the one Saudi clause (light educational humor
 * within limits), adds one MSA humor line, and relabels the policy version.
 */
import { describe, expect, it } from 'vitest';

import {
  resolveSpeechRegisterPolicy,
  SPEECH_REGISTER_POLICY_VERSION,
  SPEECH_REGISTER_POLICY_VERSION_V4,
  speaksRegisterV4,
} from '@/lib/server/speech/register-policy';

const PINNED = Array.from({ length: 15 }, (_, index) => `g5.v${index + 1}`);
const SUBJECTS = ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC', 'ENGLISH', 'SOCIAL_STUDIES'];
const R3_CLAUSE =
  'No city-specific slang, jokes or exaggerated colloquial words, and no connector forced into every sentence.';

describe('register 4 (DG2-WP2)', () => {
  it('only g5.v16 speaks register 4', () => {
    expect(speaksRegisterV4('g5.v16')).toBe(true);
    for (const version of [...PINNED, 'g5.v17', '', null, undefined]) {
      expect(speaksRegisterV4(version), String(version)).toBe(false);
    }
  });

  it('every pinned version, and no version, gets register 3 exactly as today', () => {
    for (const subject of SUBJECTS) {
      const today = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: subject });
      expect(today?.version).toBe(SPEECH_REGISTER_POLICY_VERSION);
      for (const version of [...PINNED, null, undefined]) {
        expect(
          resolveSpeechRegisterPolicy({
            language: 'ar',
            subjectCode: subject,
            teachingModelVersion: version,
          }),
          `${subject} ${version}`,
        ).toEqual(today);
      }
    }
  });

  it('g5.v16 Saudi subjects: only the label and the humor clause change', () => {
    for (const subject of SUBJECTS.filter((s) => s !== 'ARABIC')) {
      const r3 = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: subject })!;
      const r4 = resolveSpeechRegisterPolicy({
        language: 'ar',
        subjectCode: subject,
        teachingModelVersion: 'g5.v16',
      })!;
      expect(r4.version).toBe(SPEECH_REGISTER_POLICY_VERSION_V4);
      expect({ ...r4, version: r3.version, directive: r3.directive }).toEqual(r3);
      expect(r3.directive).toContain(R3_CLAUSE);
      expect(r4.directive).not.toContain(R3_CLAUSE);
      const clause = r4.directive.slice(
        r4.directive.indexOf('No city-specific slang or exaggerated'),
        r4.directive.indexOf('a lesson may have none.') + 'a lesson may have none.'.length,
      );
      expect(clause).toContain('Light educational humor is welcome where it serves the idea');
      expect(clause).toContain('never touches a Quran verse, a hadith or a religious matter');
      expect(clause).toContain('never hints at an answer the learner has not yet attempted');
      expect(
        r4.directive
          .replace(clause, R3_CLAUSE)
          .replace(SPEECH_REGISTER_POLICY_VERSION_V4, SPEECH_REGISTER_POLICY_VERSION),
      ).toBe(r3.directive);
    }
  });

  it('g5.v16 ARABIC (MSA): register 3 relabelled plus one humor line', () => {
    const r3 = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'ARABIC' })!;
    const r4 = resolveSpeechRegisterPolicy({
      language: 'ar',
      subjectCode: 'ARABIC',
      teachingModelVersion: 'g5.v16',
    })!;
    expect(r4.register).toBe('msa');
    const lines = r4.directive.split('\n');
    expect(lines.slice(0, -1).join('\n')).toBe(
      r3.directive.replace(SPEECH_REGISTER_POLICY_VERSION, SPEECH_REGISTER_POLICY_VERSION_V4),
    );
    expect(lines.at(-1)).toMatch(/^- Light educational humor in clear Modern Standard Arabic/);
  });

  it('a non-Arabic lesson has no policy on any version', () => {
    expect(
      resolveSpeechRegisterPolicy({
        language: 'en',
        subjectCode: 'MATH',
        teachingModelVersion: 'g5.v16',
      }),
    ).toBeNull();
  });
});
