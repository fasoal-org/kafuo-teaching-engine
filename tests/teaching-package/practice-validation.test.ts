import { describe, expect, it } from 'vitest';
import { analyzeOutlines, blockingOutlineDiagnostics } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import { planForValidation } from '@/lib/server/teaching-package/practice-validation';
import { unsupportedScenes } from '@/lib/server/teaching-package/whiteboard-episode/teacher-review';
import { pendingMathDependents } from '@/lib/server/teaching-package/math-source-resolution';
import { boardResumeRequirements } from '@/lib/server/teaching-package/whiteboard-episode/pending-reason';

const stage = 'outcome_visual_explanations';
const options = {
  teachingMode: 'whiteboard' as const,
  teachingFlow: [{ stage, instructions: 'Teach' }],
};
function rows(): SceneOutline[] {
  return ['one', 'two'].flatMap((id, index) => {
    const base = {
      title: id,
      description: id,
      keyPoints: [id],
      teachingStage: { key: stage, flowIndex: 0 },
      sourceContentUnitIds: [id],
    };
    return [
      {
        ...base,
        id: id + '-attempt',
        type: 'quiz',
        order: index * 2 + 1,
        quizConfig: { questionCount: 1, difficulty: 'easy', questionTypes: ['single'] },
      },
      {
        ...base,
        id,
        type: 'whiteboard-episode',
        order: index * 2 + 2,
        teachingRole: 'worked_example',
        narrationBeats: [id],
        sourceFigureIds: [],
        predecessorEpisodeIds: [],
        cameraNeeds: [],
        boardNeeds: [],
      },
    ] as SceneOutline[];
  });
}
const owns = (id: string) => ['one-attempt', 'two-attempt'].includes(id);
function validate(entries: SceneOutline[], owner = owns) {
  const plan = planForValidation(entries, owner);
  const result = analyzeOutlines(plan.planned, options);
  const restored = plan.restore(result.outlines);
  const unsupported = unsupportedScenes(restored, plan.remap(blockingOutlineDiagnostics(result)));
  return { restored, unsupported, held: pendingMathDependents(unsupported, restored, new Map()) };
}
describe('practice inserted after planning', () => {
  it('uses the same stage rules on generation and resume without losing practice or shifting the saved scene positions', () => {
    const all = rows();
    const before = structuredClone(all);
    const generation = validate(all.filter((r) => r.type !== 'quiz'));
    const resumed = validate(all);
    expect(resumed.unsupported.size).toBe(0);
    expect(resumed.held.size).toBe(0);
    expect(resumed.restored.filter((r) => r.type !== 'quiz').map((r) => r.id)).toEqual(
      generation.restored.map((r) => r.id),
    );
    expect(resumed.restored.map((o) => [o.id, o.order])).toEqual(all.map((o) => [o.id, o.order]));
    expect(resumed.restored[0]).toEqual(before[0]);
    expect(all).toEqual(before);
  });
  it('keeps the type restriction on a lookalike and its own solution only', () => {
    const result = validate(rows(), (id) => id === 'two-attempt');
    expect([...result.unsupported]).toEqual(['one-attempt']);
    expect([...result.held].sort()).toEqual(['one', 'one-attempt']);
  });
  it('does not exempt a detached, moved, wrong-stage, or duplicate practice row', () => {
    const [quiz, solution, other] = rows() as [SceneOutline, SceneOutline, SceneOutline];
    for (const variant of [
      [quiz],
      [solution, quiz],
      [quiz, other, solution],
      [quiz, quiz, solution],
      [quiz, { ...solution, teachingStage: { key: stage, flowIndex: 1 } }],
    ]) {
      expect(planForValidation(variant, owns).practice.size).toBe(0);
    }
  });
  it('remaps an unrelated diagnostic to its actual scene after insertion', () => {
    const p = planForValidation(rows(), owns);
    expect(
      p.remap([
        {
          code: 'SCENE_TYPE_NOT_ALLOWED',
          outlineIndex: 1,
          message: 'test',
          disposition: 'admin_correctable',
        },
      ])[0]?.outlineIndex,
    ).toBe(3);
  });
});

function requirements(
  overrides: { source?: object; owner?: string; notes?: string; incomplete?: boolean } = {},
) {
  const outlines = rows().slice(0, 2);
  const ids = outlines.map((o) => o.id);
  const cp = {
    outlines,
    pendingOutlineIds: overrides.incomplete ? ['one'] : ids,
    sourceRefs: {
      partialWhiteboard: ids.map((outlineId, i) => ({
        pending: true,
        outlineId,
        notes: [
          i
            ? 'المشهد يحتاج إصلاحًا (WB_SOURCE_REVIEW)'
            : (overrides.notes ?? 'نوع المشهد غير مدعوم (WB_UNSUPPORTED_SCENE_TYPE)'),
        ],
      })),
    },
  };
  return boardResumeRequirements(
    cp as never,
    {
      inputSnapshot: {
        whiteboardInstructionProfile: 'math-board-36',
        mathPlannerPromptVersion: 'whiteboard-math-lesson-planner-v3',
        mathSourceReview: {
          digest: 'saved',
          pendingUnitIds: [],
          pendingTaskIds: [],
          figures: [],
          ...overrides.source,
        },
        mathPlannerCounts: {
          origins: { planned: ['one'], inserted: { 'one-attempt': overrides.owner ?? 'attempt' } },
        },
      },
    } as never,
  );
}
describe('lesson 212 mixed checkpoint reasons', () => {
  it('accepts only the verified historical pair without requiring a new source export', () => {
    expect(requirements()).toEqual({});
    expect(requirements({ owner: 'person' }).sourceReviewRequired).toBe(true);
    expect(requirements({ incomplete: true }).sourceReviewRequired).toBe(true);
    expect(
      requirements({ notes: 'other error (WB_UNSUPPORTED_SCENE_TYPE)' }).sourceReviewRequired,
    ).toBe(true);
  });
  it('keeps real source and figure holds in force', () => {
    for (const source of [
      { pendingUnitIds: ['1'] },
      { pendingTaskIds: ['t'] },
      { figures: [{ unitId: 'u' }] },
      { digest: '' },
    ])
      expect(requirements({ source }).sourceReviewRequired).toBe(true);
  });
});
