/**
 * GTP DG2-WP5 (checkpoint C5, g5.v16 only; S4 line DG2-WP2 §4.5): the authored-performance
 * review rubric `package-review-v16`, its parser scope, the plan block and the fix-loop
 * routing of the seeded-fault set (`fixtures/dg2-wp5-seeded-faults.json`). No model call:
 * each case's stub reviewer answer is replayed. Selection per version is pinned by the
 * effective-instruction inventory (`reviewer/<version>/system`) and its g5.v16 ledger.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { plannedIntentsBlock } from '@/lib/server/teaching-package/package-review';
import { teacherOnlyReason } from '@/lib/server/teaching-package/package-review-fix-loop';
import {
  AUTHORED_PERFORMANCE_CHECKS,
  AUTHORED_PERFORMANCE_RULES,
  PACKAGE_REVIEW_CHECKS_V12,
  PACKAGE_REVIEW_CHECKS_V16,
  PACKAGE_REVIEW_PROMPT_VERSION_V16,
  PACKAGE_REVIEW_SCHEMA_V12,
  PACKAGE_REVIEW_SCHEMA_V16,
  PACKAGE_REVIEW_SYSTEM_V12,
  PACKAGE_REVIEW_SYSTEM_V16,
  parseReviewerAnswer,
} from '@/lib/server/teaching-package/package-review-prompt';
import type { StoredFinding } from '@/lib/server/teaching-package/package-review-store';
import type { ReviewSlide } from '@/lib/server/teaching-package/package-review-input';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';

interface SeededCase {
  id: string;
  subject: string;
  role: string;
  narration: string;
  expected: { check: string; severity: string; routing: 'AUTO_FIX' | 'TEACHING_NOTE' } | null;
}

const SEEDED = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'dg2-wp5-seeded-faults.json'), 'utf8'),
) as { contract: string; cases: SeededCase[] };

const S4_V1 =
  '- S4: The Arabic is clear and in the agreed Saudi spoken teaching style, with no English leftovers, no internal labels or ids, and no placeholder text.';

describe('package-review-v16 rubric (DG2-WP5)', () => {
  it('is the v12 rubric with the v16 S4 line and the AP lines after S9, and its own schema', () => {
    expect(PACKAGE_REVIEW_PROMPT_VERSION_V16).toBe('package-review-v16');
    expect(PACKAGE_REVIEW_CHECKS_V16).toEqual([
      ...PACKAGE_REVIEW_CHECKS_V12,
      ...AUTHORED_PERFORMANCE_CHECKS,
    ]);
    const v12Rubric = PACKAGE_REVIEW_SYSTEM_V12.slice(
      0,
      PACKAGE_REVIEW_SYSTEM_V12.lastIndexOf('\n\n'),
    );
    const v16Rubric = PACKAGE_REVIEW_SYSTEM_V16.slice(
      0,
      PACKAGE_REVIEW_SYSTEM_V16.lastIndexOf('\n\n'),
    );
    expect(v12Rubric).toContain(S4_V1);
    expect(v16Rubric).toContain(
      `${S4_V1} Light educational humor that the lesson's register allows`,
    );
    expect(v16Rubric).toContain(AUTHORED_PERFORMANCE_RULES);
    const back = v16Rubric
      .replace(`\n${AUTHORED_PERFORMANCE_RULES}`, '')
      .replace(/ Light educational humor that the lesson's register allows[^\n]*/, '');
    expect(back).toBe(v12Rubric);
    expect(JSON.stringify(PACKAGE_REVIEW_SCHEMA_V16)).toBe(
      JSON.stringify(PACKAGE_REVIEW_SCHEMA_V12).replace(
        JSON.stringify([...PACKAGE_REVIEW_CHECKS_V12]),
        JSON.stringify([...PACKAGE_REVIEW_CHECKS_V16]),
      ),
    );
  });

  it('AP codes are accepted only under the v16 parser scope', () => {
    const answer = JSON.stringify({
      summary: 'x',
      findings: [
        {
          target_id: 's1',
          check: 'AP2',
          severity: 'high',
          book_evidence: { quote: 'q', unit_id: null },
          what_is_wrong: 'w',
          fix_note: 'f',
        },
      ],
    });
    const scope = { slideIds: new Set(['s1']), quizIds: new Set<string>() };
    for (const pinned of [{}, { learnerFirst: true }, { bookFacts: true }]) {
      expect(() => parseReviewerAnswer(answer, { ...scope, ...pinned })).toThrow(
        'unknown check AP2',
      );
    }
    expect(
      parseReviewerAnswer(answer, { ...scope, bookFacts: true, developmentRubric: true }).findings,
    ).toHaveLength(1);
  });
});

describe('seeded-fault set (DG2-WP5 T3): parser and fix-loop routing', () => {
  const slides = SEEDED.cases.map(
    (seeded) =>
      ({
        id: seeded.id,
        order: 1,
        title: seeded.id,
        sceneType: 'slide',
        contentRole: seeded.role,
        citedUnitIds: [],
        visibleText: '',
        narration: seeded.narration,
        bankQuiz: false,
      }) as unknown as ReviewSlide,
  );

  it('holds CF-01…CF-17 with 7 negative controls', () => {
    expect(SEEDED.contract).toBe('kafuo.dg2-wp5-seeded-faults.v1');
    expect(SEEDED.cases.map((seeded) => seeded.id)).toEqual(
      Array.from({ length: 17 }, (_, i) => `CF-${String(i + 1).padStart(2, '0')}`),
    );
    expect(SEEDED.cases.filter((seeded) => seeded.expected === null).map((s) => s.id)).toEqual([
      'CF-02',
      'CF-05',
      'CF-07',
      'CF-09',
      'CF-12',
      'CF-14',
      'CF-17',
    ]);
  });

  for (const seeded of SEEDED.cases.filter((c) => c.expected !== null)) {
    it(`${seeded.id}: ${seeded.expected!.check} parses and routes to ${seeded.expected!.routing}`, () => {
      const answer = JSON.stringify({
        summary: 'stub',
        findings: [
          {
            target_id: seeded.id,
            check: seeded.expected!.check,
            severity: seeded.expected!.severity,
            book_evidence: { quote: 'q', unit_id: null },
            what_is_wrong: seeded.narration,
            fix_note: 'fix',
          },
        ],
      });
      const [finding] = parseReviewerAnswer(answer, {
        slideIds: new Set(SEEDED.cases.map((c) => c.id)),
        quizIds: new Set(),
        bookFacts: true,
        developmentRubric: true,
      }).findings;
      expect(finding).toMatchObject({ check: seeded.expected!.check, targetId: seeded.id });
      const reason = teacherOnlyReason(finding as unknown as StoredFinding, slides);
      expect(reason).toBe(seeded.expected!.routing === 'TEACHING_NOTE' ? 'TEACHING_NOTE' : null);
    });
  }
});

describe('PLANNED QUESTIONS AND THREADS block (DG2-WP5 input)', () => {
  it('names where each id opens and resolves, and is empty for a plan without tags', () => {
    const outlines = [
      { id: 'o1', description: 'افتتاح [open Q1: لماذا يتغير الميل؟]' },
      { id: 'o2', description: 'شرح [thread T1: الدرج]' },
      { id: 'o3', description: 'جواب [resolve Q1]' },
    ] as unknown as SceneOutline[];
    const scenes = [
      { id: 's1', outlineId: 'o1' },
      { id: 's2', outlineId: 'o2' },
      { id: 's3', outlineId: 'o3' },
    ] as unknown as AppScene[];
    expect(plannedIntentsBlock(outlines, scenes)).toBe(
      [
        'PLANNED QUESTIONS AND THREADS (from the lesson plan):',
        'Q1, opened on slide s1, resolved on slide s3: لماذا يتغير الميل؟',
        'T1, opened on slide s2, resolved on slide none planned: الدرج',
      ].join('\n'),
    );
    expect(
      plannedIntentsBlock(
        [{ id: 'o1', description: 'بلا وسوم' }] as unknown as SceneOutline[],
        scenes,
      ),
    ).toBe('');
  });
});
