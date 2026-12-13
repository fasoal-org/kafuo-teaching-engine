/**
 * g5.v16 (owner DEC-09, 3 Dec 2026; GTP DG2 checkpoint C0): the development Teaching Model,
 * g5.v15 under its own identity. Every switch that is on for g5.v15 is on for g5.v16, the
 * Mathematics v5 depth path and Skill pin apply explicitly, and the version is the one
 * board version (owner O-3 / d-10; BIOLOGY on it only, d-13) and the one development
 * version (DG4/DG5 additions, owner batch e-22). Spec: workspace
 * `docs/frds/kafuo-global-teaching-performance-dg2-te-j-prep-2026-12-04.md` §1.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVELOPMENT_MODEL_VERSIONS, isDevelopmentModelVersion } from '@openmaic/generation';

import {
  BOARD_TEACHING_SUBJECTS,
  isBoardTeachingModel,
  isBookPartPlacementModel,
  isDevelopmentTeachingModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isMathV5Path,
  isOneSlideCheckLesson,
  isTeacherParityModel,
  LESSON_BUDGET_V16_TEACHING_MODEL,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import {
  allowsDevelopmentVisualActions,
  DEVELOPMENT_VISUAL_MODEL_VERSIONS,
} from '@/lib/server/teaching-package/development-visual-actions';
import { subjectTeachingSkillFor } from '@/lib/server/teaching-package/subject-teaching-skills';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

const V15 = { key: 'g5', version: 'g5.v15' };
const V16 = { key: 'g5', version: 'g5.v16' };
const PINNED = Array.from({ length: 15 }, (_, index) => `g5.v${index + 1}`);
const SUBJECTS = ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC', 'ENGLISH', null];

describe('g5.v16 identity (C0)', () => {
  it('is its own constant, assigned to nothing here', () => {
    expect(LESSON_BUDGET_V16_TEACHING_MODEL).toEqual(V16);
  });

  it('every switch on for g5.v15 is on for g5.v16', () => {
    for (const isOn of [
      isTeacherParityModel,
      isLearnerFirstModel,
      isGuideAnswerModel,
      isBookPartPlacementModel,
      isLessonBudgetModel,
    ]) {
      expect(isOn(V15), isOn.name).toBe(true);
      expect(isOn(V16), isOn.name).toBe(true);
    }
    for (const subject of SUBJECTS) {
      expect(isOneSlideCheckLesson(V16, subject)).toBe(isOneSlideCheckLesson(V15, subject));
    }
  });

  it('keeps the g5.v15 MATH depth path (a set, not an equality)', () => {
    expect(isMathV5Path(V16, 'MATH')).toBe(true);
    expect(isMathV5Path(V16, ' math ')).toBe(true);
    expect(isMathV5Path(V15, 'MATH')).toBe(true);
    for (const subject of SUBJECTS.filter((s) => s !== 'MATH')) {
      expect(isMathV5Path(V16, subject)).toBe(false);
    }
    expect(isMathV5Path({ key: 'g5', version: 'g5.v14' }, 'MATH')).toBe(false);
    expect(isMathV5Path({ key: 'other', version: 'g5.v16' }, 'MATH')).toBe(false);
    const book = { units: [] } as unknown as KafuoBookStructure;
    expect(teacherParityBook(book, V16, null, null, 'MATH')).toMatchObject({
      lessonBudget: true,
      oneSlideChecks: true,
      mathV5Depth: true,
    });
    expect(teacherParityBook(book, V16, null, null, 'PHYSICS')).not.toHaveProperty('mathV5Depth');
  });

  it('pins Mathematics Skill v6 explicitly (DEC-12(b)); g5.v15 keeps v5; v14 and older keep v4', () => {
    expect(subjectTeachingSkillFor('MATH', 'g5.v16')).toEqual({
      skillId: 'mathematics-academic-teaching',
      version: 'v6',
    });
    expect(subjectTeachingSkillFor('MATH', 'g5.v15')?.version).toBe('v5');
    for (const version of ['g5.v14', 'g5.v13', null]) {
      expect(subjectTeachingSkillFor('MATH', version)?.version).toBe('v4');
    }
    for (const subject of ['PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC']) {
      expect(subjectTeachingSkillFor(subject, 'g5.v16')).toEqual(
        subjectTeachingSkillFor(subject, 'g5.v15'),
      );
    }
  });

  it('Mathematics Skill v6 is v5 plus exactly the one approved line (C6 text; v5 untouched)', () => {
    const root = join(process.cwd(), 'skills/agent-runtime/mathematics-academic-teaching');
    const v5 = readFileSync(join(root, 'versions/v5/SKILL.md'), 'utf8').split('\n');
    const v6 = readFileSync(join(root, 'versions/v6/SKILL.md'), 'utf8').split('\n');
    const added = v6.filter((line, index) => line !== v5[index - (index > 81 ? 1 : 0)]);
    expect(added).toEqual([
      '- Rhetorical predictions, a single authored pause before a reveal, and non-quiz participation are allowed when they add no quiz, no unvalidated guided practice and no change to R1–R11.',
    ]);
    expect(v6.filter((line) => !added.includes(line))).toEqual(v5);
    const manifest = JSON.parse(readFileSync(join(root, 'skill-versions.json'), 'utf8')) as {
      versions: Record<string, { digest: string }>;
    };
    expect(manifest.versions.v5!.digest).toBe('b960fc7479182bde');
    expect(manifest.versions.v6!.digest).toBe('d8d4319f725fce0f');
  });

  it('is the board version: MATH, PHYSICS, CHEMISTRY and, on g5.v16 only, BIOLOGY', () => {
    expect([...BOARD_TEACHING_SUBJECTS]).toEqual(['MATH', 'PHYSICS', 'CHEMISTRY']);
    for (const subject of ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY']) {
      expect(isBoardTeachingModel(V16, subject), subject).toBe(true);
    }
    for (const subject of ['ARABIC', 'ENGLISH', 'SOCIAL_STUDIES', '', null]) {
      expect(isBoardTeachingModel(V16, subject), String(subject)).toBe(false);
    }
    for (const version of PINNED) {
      for (const subject of SUBJECTS) {
        expect(isBoardTeachingModel({ key: 'g5', version }, subject)).toBe(false);
      }
    }
    expect(isBoardTeachingModel({ key: 'other', version: 'g5.v16' }, 'MATH')).toBe(false);
  });

  it('is the only development version (DG2 switch and DG4/DG5 additions, e-22)', () => {
    expect(isDevelopmentTeachingModel(V16)).toBe(true);
    expect([...DEVELOPMENT_VISUAL_MODEL_VERSIONS]).toEqual(['g5.v16']);
    expect(allowsDevelopmentVisualActions(V16)).toBe(true);
    for (const version of [...PINNED, 'g5.v17', '']) {
      expect(isDevelopmentTeachingModel({ key: 'g5', version }), version).toBe(false);
      expect(allowsDevelopmentVisualActions({ key: 'g5', version }), version).toBe(false);
    }
    expect(isDevelopmentTeachingModel({ key: 'other', version: 'g5.v16' })).toBe(false);
    expect(isDevelopmentTeachingModel(null)).toBe(false);
  });

  it('the generation package names the same development versions', () => {
    expect([...DEVELOPMENT_MODEL_VERSIONS]).toEqual(['g5.v16']);
    for (const version of [...PINNED, 'g5.v16', 'g5.v17']) {
      expect(isDevelopmentModelVersion(version), version).toBe(
        isDevelopmentTeachingModel({ key: 'g5', version }),
      );
    }
  });
});
