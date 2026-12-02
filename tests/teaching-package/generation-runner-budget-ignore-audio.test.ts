import { describe, expect, it } from 'vitest';

import { evaluateRunnerLessonBudget } from '@/lib/server/teaching-package/generation-runner';
import {
  LESSON_OVER_BUDGET,
  lessonBudgetLimits,
} from '@/lib/server/teaching-package/lesson-budget';

function words(count: number): string {
  return Array.from({ length: count }, (_, i) => `كلمة${i}`).join(' ');
}

describe('generation-runner lesson budget (owner, 2 Dec 2026: ignore audio length for now)', () => {
  const mathCaps = lessonBudgetLimits('MATH'); // 30 scenes / 30 min

  it('does not pause when measured audio is 31 min (>30) but word estimate is 27.8 min (<=30), and still stores measured minutes', () => {
    // 3753 / 135 = 27.8 min estimated; 31 * 60 = 1860s measured audio
    const meterInput = [
      {
        id: 'sc1',
        outlineId: 'o1',
        order: 1,
        type: 'slide' as const,
        title: 'الشرح',
        contentRole: 'explanation',
        sourceContentUnitIds: ['u1'],
        sourceContentUnitRoles: ['concept'],
        audioDurationSeconds: 31 * 60,
        actions: [{ type: 'speech', text: words(3753) }],
      },
    ];
    const outlines = [{ id: 'o1', type: 'slide', title: 'الشرح' }] as never;

    const { measuredMetrics, budgetDiagnostic } = evaluateRunnerLessonBudget(
      meterInput,
      outlines,
      mathCaps,
    );

    expect(budgetDiagnostic).toBeNull();
    expect(measuredMetrics.measuredExplanationMinutes).toBe(31);
    expect(measuredMetrics.estimatedExplanationMinutes).toBe(27.8);
  });

  it('pauses with (estimated) in the message when words are over budget, and still stores measured minutes', () => {
    // 4212 / 135 = 31.2 min estimated (>30); 25 * 60 = 1500s measured audio (<=30)
    const meterInput = [
      {
        id: 'sc1',
        outlineId: 'o1',
        order: 1,
        type: 'slide' as const,
        title: 'الشرح',
        contentRole: 'explanation',
        sourceContentUnitIds: ['u1'],
        sourceContentUnitRoles: ['concept'],
        audioDurationSeconds: 25 * 60,
        actions: [{ type: 'speech', text: words(4212) }],
      },
    ];
    const outlines = [{ id: 'o1', type: 'slide', title: 'الشرح' }] as never;

    const { measuredMetrics, budgetDiagnostic } = evaluateRunnerLessonBudget(
      meterInput,
      outlines,
      mathCaps,
    );

    expect(budgetDiagnostic).not.toBeNull();
    expect(budgetDiagnostic?.code).toBe(LESSON_OVER_BUDGET);
    expect(budgetDiagnostic?.message).toContain('(estimated)');
    expect(budgetDiagnostic?.message).not.toContain('(measured)');
    expect(measuredMetrics.measuredExplanationMinutes).toBe(25);
    expect(measuredMetrics.estimatedExplanationMinutes).toBe(31.2);
  });
});
