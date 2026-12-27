import { describe, expect, it, vi } from 'vitest';
import type { AppScene } from '@/lib/types/stage';
import {
  boardSourceWarningSource,
  WARNING_SOURCES,
} from '@/lib/server/teaching-package/gate-warning-sources';
import { resolveGateWarnings, type WarningGate } from '@/lib/server/teaching-package/gate-warnings';
import { boardIssueWarnings } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import { teacherIssue } from '@/lib/server/teaching-package/whiteboard-episode/teacher-review';

vi.mock('@/lib/server/teaching-package/submit-book-rules', async (original) => ({
  ...(await original<typeof import('@/lib/server/teaching-package/submit-book-rules')>()),
  checkSubmitBookRules: async () => null,
}));
vi.mock('@/lib/server/teaching-package/successor-model', async (original) => ({
  ...(await original<typeof import('@/lib/server/teaching-package/successor-model')>()),
  readSectionCoverageForVersion: async () => null,
}));

const flow = ['a', 'b', 'c'].map((stage) => ({
  stage,
  instructions: 'teach',
  scenePolicy: { cardinality: 'one_or_more' },
}));
function boards(indices: number[]) {
  return indices.map((flowIndex, order) => ({
    id: 's' + order,
    order,
    type: 'whiteboard-episode',
    content: { type: 'whiteboard-episode', program: { steps: [] } },
    teachingStage: { flowIndex, key: flow[flowIndex]!.stage },
    // The original planner puts its package-level sequence note on the first outline.
    generationIssues: order === 0 ? [teacherIssue('WB_REVIEW_FLOW')] : [],
  })) as unknown as AppScene[];
}

async function read(
  scenes: AppScene[],
  gate: WarningGate = 'submit',
  stages = flow,
  outlines: unknown[] = [],
) {
  const context = {
    gate,
    version: {
      id: 'v',
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
    },
    scenes: async () => scenes,
    queryable: {
      query: async (sql: string) => {
        if (sql.includes('document_outlines')) return { rows: [{ data: { outlines } }] };
        if (sql.includes('teaching_package_versions'))
          return { rows: [{ current_attempt_id: 'a' }] };
        if (sql.includes('generation_attempts'))
          return { rows: [{ input_snapshot: { teachingFlow: stages } }] };
        throw new Error(sql);
      },
    },
  };
  const sources = WARNING_SOURCES[gate].filter(
    (s) => s === boardIssueWarnings || s === boardSourceWarningSource,
  );
  return (await Promise.all(sources.map((s) => s(context as never)))).flat();
}

describe('teacher decision on live whiteboard order', () => {
  it('resolves one stored note and one live sequence failure once, on the misplaced scene only', async () => {
    const scenes = boards([0, 2, 1]);
    const warnings = await read(scenes);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ code: 'WB_REVIEW_FLOW', scope: { sceneIds: ['s1'] } });
    const accepted = [{ ...warnings[0]!, acceptanceId: 'teacher' }];
    expect(
      resolveGateWarnings(await read([...scenes].reverse()), accepted).map((w) => w.accepted),
    ).toEqual([true]);
    expect(
      resolveGateWarnings(await read(scenes, 'approve'), accepted).map((w) => w.accepted),
    ).toEqual([false]);
    expect(resolveGateWarnings(await read(boards([0, 2, 1, 2])), accepted)[0]?.accepted).toBe(
      false,
    );
    expect(await read(boards([0, 1, 2]))).toEqual([]);
  });

  it('keeps separate moves and unrelated decisions without marking unaffected scenes', async () => {
    const scenes = boards([2, 0, 2, 1]);
    scenes[0]!.generationIssues!.push(teacherIssue('WB_REVIEW_TURN'));
    const warnings = await read(scenes);
    expect(
      warnings.filter((w) => w.code === 'WB_REVIEW_FLOW').map((w) => w.scope.sceneIds),
    ).toEqual([['s0'], ['s2']]);
    expect(warnings.filter((w) => w.code === 'WB_REVIEW_TURN')).toHaveLength(1);
  });

  it('preserves one warning for excess scenes at an exactly-one position, excluding injected attempts', async () => {
    const stages = flow.map((s, i) =>
      i === 0 ? { ...s, scenePolicy: { cardinality: 'exactly_one' } } : s,
    );
    const scenes = boards([0, 0, 1, 2]);
    expect((await read(scenes, 'submit', stages)).map((w) => w.scope.sceneIds)).toEqual([['s1']]);
    Object.assign(scenes[1]!, { type: 'quiz', content: { type: 'quiz' }, outlineId: 's0-attempt' });
    expect(await read(scenes, 'submit', stages)).toEqual([]);
  });

  it('replaces a generic image note without merging two distinct missing figures', async () => {
    const scenes = boards([0, 1, 2]);
    scenes[0]!.outlineId = 'intro';
    scenes[0]!.generationIssues = [teacherIssue('WB_REVIEW_IMAGE')];
    const warnings = await read(scenes, 'submit', flow, [
      {
        id: 'intro',
        teachingStage: scenes[0]!.teachingStage,
        sourceFigureIds: ['pic-a', 'pic-b'],
      },
    ]);
    expect(warnings.map((w) => w.scope.key)).toEqual(['pic-a', 'pic-b']);
    const accepted = [{ ...warnings[0]!, acceptanceId: 'image-a' }];
    expect(resolveGateWarnings(warnings, accepted).map((w) => w.accepted)).toEqual([true, false]);
  });

  it('keeps stored evidence if no authoritative flow can be read', async () => {
    expect((await read(boards([0, 2, 1]), 'submit', [])).map((w) => w.scope.sceneIds)).toEqual([
      ['s0'],
    ]);
  });
});
