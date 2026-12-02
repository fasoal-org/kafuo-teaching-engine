/**
 * Experiment (owner, 1 Dec 2026): conceptual-teaching-quality corrections C5 (definition
 * guidance reaches the first slide of a key concept), C7 (advisory conceptual review,
 * clarified source fidelity) and C3 (the planner's meaning channel).
 */
import { describe, expect, it } from 'vitest';

import type { SceneOutline } from '@openmaic/generation';
import {
  DEFINITION_FIRST_NOTE,
  DEFINITION_NOT_FIRST,
  withDefinitionFirstNotes,
} from '@/lib/server/teaching-package/book-coverage';
import { correctionCoverageBook } from '@/lib/server/teaching-package/outline-correction';
import { teacherOnlyReason } from '@/lib/server/teaching-package/package-review-fix-loop';
import {
  CONCEPT_TEACHING_CHECK,
  CONCEPT_TEACHING_RULE,
  PACKAGE_REVIEW_CHECKS_V2,
  PACKAGE_REVIEW_CHECKS_V12,
  PACKAGE_REVIEW_SYSTEM_V11,
  PACKAGE_REVIEW_SYSTEM_V12,
  SOURCE_FIDELITY_RULE,
} from '@/lib/server/teaching-package/package-review-prompt';

const outline = (id: string, extra: Partial<SceneOutline> = {}): SceneOutline =>
  ({
    id,
    type: 'slide',
    title: id,
    description: `plan of ${id}`,
    keyPoints: [],
    order: 1,
    contentRole: 'explanation',
    contentKind: 'rule',
    ...extra,
  }) as SceneOutline;

describe('C5: the first slide of a key concept gets the definition note, nothing else changes', () => {
  const warnings = [{ code: DEFINITION_NOT_FIRST, outlineId: 's2', message: 'x' }];

  it('adds the note once to the named outline and keeps its role and kind', () => {
    const [first, second] = withDefinitionFirstNotes([outline('s2'), outline('s3')], warnings);
    expect(first!.description).toContain(DEFINITION_FIRST_NOTE);
    expect(first!.contentKind).toBe('rule');
    expect(first!.contentRole).toBe('explanation');
    expect(second!.description).toBe('plan of s3');
    const again = withDefinitionFirstNotes([first!], warnings);
    expect(again[0]!.description.split(DEFINITION_FIRST_NOTE)).toHaveLength(2);
  });

  it('ignores other warnings', () => {
    const [only] = withDefinitionFirstNotes(
      [outline('s2')],
      [{ code: 'NO_CLOSING_SUMMARY', outlineId: 's2', message: 'x' }],
    );
    expect(only!.description).toBe('plan of s2');
  });
});

describe("experiment 1 Dec 2026: the correction re-check builds the run's math coverage book", () => {
  it('passes the subject, so a g5.v13 MATH book carries one-slide checks', () => {
    const book = {
      templateVersionId: 't',
      rules: [],
      units: [
        { contentUnitId: 'c1', kind: 'CHECK', element: 'try_it', required: true, partIndex: 0 },
      ],
    } as never;
    const sourceRefs = { contentUnitIds: ['c1'], essentialContentUnitIds: ['c1'] } as never;
    const v13 = { key: 'g5', version: 'g5.v13' };
    const math = correctionCoverageBook(sourceRefs, book, v13, undefined, null, 'MATH');
    const physics = correctionCoverageBook(sourceRefs, book, v13, undefined, null, 'PHYSICS');
    const none = correctionCoverageBook(sourceRefs, book, v13, undefined, null);
    expect(math?.oneSlideChecks).toBe(true);
    expect(physics?.oneSlideChecks).toBeUndefined();
    expect(none?.oneSlideChecks).toBeUndefined();
  });
});

describe('C7: conceptual review is advisory; a wrong reason stays a blocking error', () => {
  it('S9 is a g5.v12/v13 code only', () => {
    expect(PACKAGE_REVIEW_CHECKS_V12).toContain(CONCEPT_TEACHING_CHECK);
    expect(PACKAGE_REVIEW_CHECKS_V2).not.toContain(CONCEPT_TEACHING_CHECK);
  });

  it('the v12 rubric carries both rules; the v11 rubric does not', () => {
    expect(PACKAGE_REVIEW_SYSTEM_V12).toContain(SOURCE_FIDELITY_RULE);
    expect(PACKAGE_REVIEW_SYSTEM_V12).toContain(CONCEPT_TEACHING_RULE);
    expect(PACKAGE_REVIEW_SYSTEM_V11).not.toContain('S9');
    expect(SOURCE_FIDELITY_RULE).toContain('is NOT an addition');
    expect(CONCEPT_TEACHING_RULE).toContain('A wrong explanation is never S9');
  });

  it('an S9 finding goes to the teacher and is never regenerated', () => {
    const finding = {
      id: 'f1',
      check: CONCEPT_TEACHING_CHECK,
      targetId: 's2',
      severity: 'medium',
      status: 'open',
      teacherReason: null,
    } as never;
    const slides = [{ id: 's2', sceneType: 'slide' }] as never;
    expect(teacherOnlyReason(finding, slides)).toBe('TEACHING_NOTE');
  });
});
