/**
 * Global Teaching Performance DG1-WP4 T2, the staging part (g5.v1–g5.v14): the Teaching
 * Engine half of the version × subject compatibility matrix. Spec and evidence:
 * workspace `docs/frds/kafuo-global-teaching-performance-dg1-wp4-evidence-2026-12-04.md`
 * §4 (rows M1, M2, M5, M6, M8) and its "T2 (staging) built" section.
 *
 * One shared expectation table, `tests/fixtures/version-subject-matrix.v1.json`, is
 * mirrored byte-identical in zakrly-backend; the backend half reads the same rows. Since
 * the TE-J/BE-J landing (DEC-11) the table holds g5.v15 and the Math v5 override, and the
 * J rows joined this file: M3 (one digest vector per version with a projected subject
 * Skill: v9, v14, v15), M6 (the board switch and its three readers) and M7 (the learner
 * and export strips). The board versions follow the owner's rule (5 Dec 2026, O-3 / d-10).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSceneFlowContext } from '@openmaic/generation';

import * as bookCoverage from '@/lib/server/teaching-package/book-coverage';
import {
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isOneSlideCheckLesson,
  isTeacherParityModel,
} from '@/lib/server/teaching-package/book-coverage';
import { buildDeterministicKafuoRequirement } from '@/lib/server/teaching-package/kafuo-requirement';
import {
  canonicalRequestDigest,
  parseKafuoGenerationRequest,
} from '@/lib/server/teaching-package/kafuo-request';
import {
  withoutLectureBoard,
  withoutLectureBoardDelivery,
} from '@/lib/whiteboard/lecture-board-delivery';
import {
  SUBJECT_TEACHING_SKILLS,
  subjectTeachingSkillFor,
} from '@/lib/server/teaching-package/subject-teaching-skills';
import { lessonBudgetLimits } from '@/lib/server/speech/narration-style-meter';
import { requirementInput } from './kafuo-requirement-fixture';

interface Matrix {
  contract: string;
  teachingModelKey: string;
  versions: string[];
  switches: Record<string, string[]>;
  switchOwners: { teachingEngine: string[]; backend: string[] };
  identityBumps: [string, string][];
  subjects: string[];
  subjectSkills: Record<string, { skillId: string; version: string } | null>;
  skillVersionOverrides: Record<string, Record<string, { skillId: string; version: string }>>;
  boardSubjects: string[];
  boardExtraSubjects: Record<string, string[]>;
  oneSlideCheckSubjects: string[];
  lessonBudgetCaps: Record<string, { maxScenes: number; maxExplanationMinutes: number }>;
}

const REPO_ROOT = resolve(__dirname, '..', '..');
const MATRIX_PATH = join(REPO_ROOT, 'tests', 'fixtures', 'version-subject-matrix.v1.json');
const MATRIX = JSON.parse(readFileSync(MATRIX_PATH, 'utf8')) as Matrix;
const SKILLS_FIXTURE = JSON.parse(
  readFileSync(join(REPO_ROOT, 'tests', 'fixtures', 'subject-teaching-skills.v1.json'), 'utf8'),
) as { skills: Record<string, { skillId: string; version: string }> };
/** The backend mirror, when the sibling checkout is present (slot 1); absent in worktrees. */
const BACKEND_MIRROR = join(
  REPO_ROOT,
  '..',
  'zakrly-backend',
  'tests',
  'fixtures',
  'version-subject-matrix.v1.json',
);

type Model = { key: string; version: string };
const model = (version: string): Model => ({ key: MATRIX.teachingModelKey, version });

/** The TE switch each `teachingEngine` row of the table is read through. */
const TE_SWITCHES: Record<string, (m: Model) => boolean> = {
  teacherParity: isTeacherParityModel,
  learnerFirst: isLearnerFirstModel,
  guideAnswer: isGuideAnswerModel,
  bookPartPlacement: isBookPartPlacementModel,
  lessonBudget: isLessonBudgetModel,
};

describe('DG1-WP4 T2 matrix (TE half, staging g5.v1–g5.v14)', () => {
  it('reads the shared table it is pinned to', () => {
    expect(MATRIX.contract).toBe('kafuo.version-subject-matrix.v1');
    expect(new Set(MATRIX.versions).size).toBe(MATRIX.versions.length);
    for (const name of [...MATRIX.switchOwners.teachingEngine, ...MATRIX.switchOwners.backend]) {
      expect(MATRIX.switches[name], name).toBeDefined();
      for (const version of MATRIX.switches[name]!) expect(MATRIX.versions).toContain(version);
    }
  });

  it.skipIf(!existsSync(BACKEND_MIRROR))(
    'M2: the table is byte-identical to the backend mirror',
    () => {
      expect(readFileSync(BACKEND_MIRROR)).toEqual(readFileSync(MATRIX_PATH));
    },
  );

  describe('M5: every behaviour switch answers exactly the table, per version', () => {
    for (const [name, isOn] of Object.entries(TE_SWITCHES)) {
      it(name, () => {
        expect(MATRIX.switchOwners.teachingEngine).toContain(name);
        const on = new Set(MATRIX.switches[name]);
        for (const version of MATRIX.versions) {
          expect(isOn(model(version)), `${name} @ ${version}`).toBe(on.has(version));
        }
        // An unknown version, a version string under another key, and no model: never on.
        expect(isOn(model('g5.v99'))).toBe(false);
        expect(isOn({ key: 'other', version: MATRIX.switches[name]![0] ?? 'g5.v14' })).toBe(false);
      });
    }

    it('every TE-owned switch of the table has a TE switch (board below)', () => {
      expect(Object.keys(TE_SWITCHES).sort()).toEqual(
        MATRIX.switchOwners.teachingEngine.filter((name) => name !== 'boardTeaching').sort(),
      );
    });
  });

  describe('M1 and the subject rows', () => {
    it('the subject Skill per subject is the table, with the version overrides it names', () => {
      // Since the DEC-11 landing: g5.v15 MATH pins Mathematics Skill v5 (owner X2).
      for (const [version, bySubject] of Object.entries(MATRIX.skillVersionOverrides)) {
        expect(MATRIX.versions).toContain(version);
        for (const [subject, ref] of Object.entries(bySubject)) {
          expect(subjectTeachingSkillFor(subject, version), `${version} ${subject}`).toEqual(ref);
        }
      }
      for (const subject of MATRIX.subjects) {
        expect(subjectTeachingSkillFor(subject), subject).toEqual(MATRIX.subjectSkills[subject]);
        expect(subjectTeachingSkillFor(` ${subject.toLowerCase()} `), subject).toEqual(
          MATRIX.subjectSkills[subject],
        );
      }
      expect(subjectTeachingSkillFor(null)).toBeNull();
      expect(subjectTeachingSkillFor('')).toBeNull();
    });

    it('the table agrees with the code map and the subject-teaching-skills fixture', () => {
      const routed = Object.fromEntries(
        Object.entries(MATRIX.subjectSkills).filter(([, ref]) => ref !== null),
      );
      expect(routed).toEqual(SKILLS_FIXTURE.skills);
      expect(routed).toEqual(
        Object.fromEntries(
          Object.entries(SUBJECT_TEACHING_SKILLS).map(([code, ref]) => [
            code,
            { skillId: ref.skillId, version: ref.version },
          ]),
        ),
      );
    });

    it('one-slide checks: a lesson-budget version and a table subject only', () => {
      const budget = new Set(MATRIX.switches.lessonBudget);
      for (const version of MATRIX.versions) {
        for (const subject of [...MATRIX.subjects, null]) {
          const expected =
            budget.has(version) &&
            subject !== null &&
            MATRIX.oneSlideCheckSubjects.includes(subject);
          expect(isOneSlideCheckLesson(model(version), subject), `${version} ${subject}`).toBe(
            expected,
          );
        }
      }
    });

    it('the lesson budget caps per subject are the table (MATH 30/30, others 20/20)', () => {
      for (const subject of [...MATRIX.subjects, null]) {
        const caps =
          (subject !== null ? MATRIX.lessonBudgetCaps[subject] : undefined) ??
          MATRIX.lessonBudgetCaps.default;
        expect(lessonBudgetLimits(subject), String(subject)).toEqual(caps);
      }
    });
  });

  describe('M3: one digest vector per version with a projected subject Skill', () => {
    // DG1-WP4 T2 J rows (landing): v9 and v14 pin Mathematics Skill v4, v15 pins v5. The
    // backend's `canonical_request_digest` pins the same bytes (mirrored fixture).
    const VECTORS = JSON.parse(
      readFileSync(join(REPO_ROOT, 'tests', 'fixtures', 'kafuo-digest-vectors.json'), 'utf8'),
    ) as { vectors: Array<{ request: Record<string, unknown>; digest: string }> };
    const objectiveSkillVector = (version: string) =>
      VECTORS.vectors.find((vector) => {
        const tm = vector.request.teachingModel as { version: string; flow: unknown[] };
        return (
          tm.version === version &&
          vector.request.teachingSkills === 'kafuo.teaching-skills.v1' &&
          (vector.request.learningItem as { subjectOffering?: { code?: string } }).subjectOffering
            ?.code === 'MATH'
        );
      });

    for (const version of ['g5.v9', 'g5.v14', 'g5.v15']) {
      it(`${version}: the vector parses, pins the version's MATH Skill and keeps its digest`, () => {
        const vector = objectiveSkillVector(version);
        expect(vector, version).toBeDefined();
        const { request } = parseKafuoGenerationRequest(structuredClone(vector!.request));
        expect(canonicalRequestDigest(request)).toBe(vector!.digest);
        const objective = request.teachingModel.flow.find(
          (entry) => entry.stage === 'outcome_visual_explanations',
        );
        const pinned = subjectTeachingSkillFor('MATH', version);
        expect(objective?.skillPolicy?.required).toContainEqual({
          skill: pinned,
          scope: 'every_instructional_scene',
          role: 'primary',
        });
      });
    }

    it('negative cell: a g5.v15 PHYSICS request naming the Math v5 Skill is refused', () => {
      const body = structuredClone(objectiveSkillVector('g5.v15')!.request);
      (body.learningItem as { subjectOffering: { code: string } }).subjectOffering.code = 'PHYSICS';
      expect(() => parseKafuoGenerationRequest(body)).toThrow(
        expect.objectContaining({ code: 'SKILL_POLICY_INVALID' }),
      );
    });
  });

  describe('M6: the lecture board', () => {
    const isBoard = bookCoverage.isBoardTeachingModel;

    it('the board switch answers exactly the table on every version × subject', () => {
      // Owner, 5 Dec 2026 (GTP run 2, O-3 / d-10): the board is on the development
      // version only; every pinned version stays off on every subject, unrouted included.
      // d-13: BIOLOGY is a board subject on g5.v16 only (`boardExtraSubjects`).
      expect(MATRIX.switches.boardTeaching).toEqual(['g5.v16']);
      expect(MATRIX.boardSubjects).toEqual([...bookCoverage.BOARD_TEACHING_SUBJECTS]);
      const on = new Set(MATRIX.switches.boardTeaching);
      for (const version of MATRIX.versions) {
        const subjects = [...MATRIX.boardSubjects, ...(MATRIX.boardExtraSubjects[version] ?? [])];
        for (const subject of [...MATRIX.subjects, null]) {
          const expected = on.has(version) && subjects.includes(subject ?? '');
          expect(isBoard(model(version), subject), `${version} ${subject}`).toBe(expected);
        }
      }
      for (const version of MATRIX.versions.filter((v) => v !== 'g5.v16')) {
        expect(on.has(version), version).toBe(false);
      }
      expect(isBoard(model('g5.v16'), 'BIOLOGY')).toBe(true);
      expect(isBoard(model('g5.v15'), 'BIOLOGY')).toBe(false);
      expect(isBoard(model('g5.v99'), 'MATH')).toBe(false);
      expect(isBoard({ key: 'other', version: 'g5.v16' }, 'MATH')).toBe(false);
      expect(isBoard(null, 'MATH')).toBe(false);
    });

    it('DG4 L0: the checked board (isBoardV16Model) is g5.v16 × its board subjects only', () => {
      const checked = bookCoverage.isBoardV16Model;
      for (const version of MATRIX.versions) {
        for (const subject of [...MATRIX.subjects, null]) {
          const expected =
            version === 'g5.v16' &&
            ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY'].includes(subject ?? '');
          expect(checked(model(version), subject), `${version} ${subject}`).toBe(expected);
        }
      }
      expect(checked({ key: 'other', version: 'g5.v16' }, 'MATH')).toBe(false);
      expect(checked(null, 'MATH')).toBe(false);
    });

    it('generation, insert and regenerate read the one board switch', () => {
      for (const file of [
        'lib/server/teaching-package/generation-runner.ts',
        'lib/server/teaching-package/insert-one-scene.ts',
        'lib/server/teaching-package/regenerate-one-scene.ts',
      ]) {
        const source = readFileSync(join(REPO_ROOT, file), 'utf8');
        expect(source, file).toMatch(/isBoardTeachingModel\(/);
        // `boardTeaching: true` is only ever set behind that switch.
        const sets = source.match(/boardTeaching: true/g) ?? [];
        const guarded = source.match(
          /isBoardTeachingModel\([^)]*\)\s*\?\s*\{\s*boardTeaching: true/g,
        );
        expect(guarded?.length ?? 0, file).toBe(sets.length);
      }
    });
  });

  describe('M7: learner reads and the video export never carry the lecture board', () => {
    const boardScene = (version: string) => ({
      id: `scene-${version}`,
      teachingModelVersion: version,
      actions: [
        { id: 'a1', type: 'speech', text: 'نشوف' },
        { id: 'a2', type: 'wb_open', origin: 'lecture' },
        { id: 'a3', type: 'wb_draw_text', origin: 'lecture', content: 'x' },
        { id: 'a4', type: 'spotlight', elementId: 'e1' },
      ],
    });
    const hasBoard = (scene: unknown) =>
      ((scene as { actions?: Array<{ type: string }> }).actions ?? []).some((action) =>
        action.type.startsWith('wb_'),
      );

    it('every version: a learner document, a learner scene and the export lose every wb_* action', () => {
      for (const version of [...MATRIX.versions, 'g5.v16', 'g5.v99']) {
        const doc = withoutLectureBoardDelivery({ id: 'doc', scenes: [boardScene(version)] }) as {
          scenes: unknown[];
        };
        expect(doc.scenes.some(hasBoard), version).toBe(false);
        expect(hasBoard(withoutLectureBoardDelivery(boardScene(version))), version).toBe(false);
        const exported = withoutLectureBoard(boardScene(version));
        expect(hasBoard(exported), version).toBe(false);
        expect(exported.actions.map((action) => action.id)).toEqual(['a1', 'a4']);
      }
    });

    it('the export builder reads every scene through the strip', () => {
      const source = readFileSync(
        join(REPO_ROOT, 'lib', 'video-export-app', 'build-export-zip.ts'),
        'utf8',
      );
      expect(source).toMatch(
        /stored\.map\(\(scene\) => \{\s*const marker = whiteboardVideoPlaceholder\(scene\);\s*if \(marker\) return marker;[^{}]*const withoutBoard = withoutLectureBoard\(scene\);\s*assetScenes.push\(withoutBoard\);\s*return withoutBoard;/,
      );
    });
  });

  describe('M8: an identity bump changes only the identity label of a prompt', () => {
    const lines = (text: string) => text.split('\n');

    for (const [before, after] of MATRIX.identityBumps) {
      it(`planner requirement ${before} → ${after}: the flow header line only`, () => {
        const a = buildDeterministicKafuoRequirement(requirementInput(before));
        const b = buildDeterministicKafuoRequirement(requirementInput(after));
        const header = (version: string) =>
          `## TEACHING MODEL FLOW (authoritative; model ${MATRIX.teachingModelKey} @ ${version})`;
        expect(lines(a)).toContain(header(before));
        expect(lines(b)).toContain(header(after));
        expect(b).toBe(a.split(header(before)).join(header(after)));
      });

      it(`per-scene Flow block ${before} → ${after}: the identity line only`, () => {
        const context = (version: string) => ({
          teachingModelKey: MATRIX.teachingModelKey,
          teachingModelVersion: version,
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions: 'For Learning Objective 244: teach the content units in book order.',
        });
        for (const role of [undefined, 'explanation', 'worked_example', 'practice'] as const) {
          const a = buildSceneFlowContext(context(before), role ? { role } : undefined);
          const b = buildSceneFlowContext(context(after), role ? { role } : undefined);
          expect(a.hasFlowContext).toBe(true);
          const label = (version: string) =>
            `Teaching Model: ${MATRIX.teachingModelKey}@${version}`;
          expect(lines(a.flowContextText)).toContain(label(before));
          expect(b.flowContextText).toBe(a.flowContextText.split(label(before)).join(label(after)));
        }
      });
    }

    it('g5.v14 planner requirement is the C5.8 g5.v13 golden with only its label changed', () => {
      const golden = readFileSync(
        join(__dirname, 'goldens', 'kafuo-requirement-v13-c58.txt'),
        'utf8',
      );
      expect(buildDeterministicKafuoRequirement(requirementInput('g5.v14'))).toBe(
        golden.split('model g5 @ g5.v13)').join('model g5 @ g5.v14)'),
      );
    });
  });
});
