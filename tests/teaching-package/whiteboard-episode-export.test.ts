import type { WhiteboardProgram } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import {
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import {
  authorizedWhiteboardPdfExport,
  authorizedWhiteboardStateExport,
} from '@/lib/server/teaching-package/whiteboard-episode/export';
import { projectWhiteboardEpisodeForLearner } from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';
import { replayDigest } from '@/lib/server/teaching-package/whiteboard-episode/ink-replay';
import { whiteboardEvidenceInput } from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import { makeScene } from '@/lib/types/stage';

const stageId = 'native-state-export';
const runtimeSha256 = 'a'.repeat(64);
const bbox = [20, 30, 100, 40] as [number, number, number, number];

function step(id: string, ops: WhiteboardProgram['steps'][number]['ops']) {
  return {
    id,
    title: `title-${id}`,
    say: `narration-${id}`,
    sentences: [{ id: `sentence-${id}`, text: `narration-${id}` }],
    ops,
  };
}

function episode(id: string, order: number, steps: WhiteboardProgram['steps']) {
  return makeScene(
    { id, stageId, outlineId: id, order, title: id, createdAt: 1, updatedAt: 1, actions: [] },
    {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: { episodeId: id, title: id, lang: 'en', steps },
    },
  );
}

function fixture(firstHeldStepId: string | null = 'step-two') {
  const previous = episode('previous', 0, [
    step('start', [{ op: 'write', id: 'previous-ink', x: 20, y: 40, text: 'Earlier board' }]),
  ]);
  const scene = episode('current', 1, [
    step('step-one', [
      { op: 'line', id: 'line', x1: 20, x2: 40, y1: 80, y2: 100 },
      { op: 'image', id: 'teacher-art', x: 0, y: 0, w: 40, h: 20, src: 'GUIDE_SECRET' },
    ]),
    step('step-two', [
      { op: 'erase', ids: ['line'] },
      { op: 'transform', target: 'previous-ink', kind: 'equivalence', latex: '1+1=2' },
      { op: 'write', id: 'next-drawing', x: 0, y: 0, text: 'LATER_INK' },
    ]),
  ]);
  const scenes = [scene, previous];
  const input = whiteboardEvidenceInput(stageId, scene.id, scenes, runtimeSha256)!;
  const measurements = {
    inputDigest: input.inputDigest,
    runtimeSha256,
    captureSceneRev: 1,
    captureStageRev: 1,
    boxes: ['previous-ink', 'teacher-art', 'next-drawing'].map((id) => ({
      id,
      x: 20,
      y: 30,
      w: 100,
      h: 40,
    })),
    lint: { hard: [], soft: [] },
    snapshots: [
      {
        stepId: 'step-one',
        objects: [
          { id: 'previous-ink', type: 'write', step: 1, bbox },
          { id: 'line', type: 'line', step: 2, bbox, color: 'ARBITRARY_CAPTURE_COPY' },
          { id: 'teacher-art', type: 'image', step: 2, bbox },
        ],
        widgets: [],
      },
      {
        stepId: 'step-two',
        objects: [
          { id: 'previous-ink', type: 'equation', step: 1, bbox },
          { id: 'teacher-art', type: 'image', step: 2, bbox },
          { id: 'next-drawing', type: 'write', step: 3, bbox },
        ],
        widgets: [],
      },
    ],
  };
  const evidence = {
    ...measurements,
    replayDigest: replayDigest(input.inputDigest, measurements),
  };
  scene.visualValidation = { whiteboardEpisode: evidence };
  const projections = scenes.map((candidate) => {
    const allowed = projectWhiteboardEpisodeForLearner(candidate.content, {
      position: {
        episodeId: candidate.id,
        lastVisibleStepId: candidate === previous ? 'start' : 'step-two',
        firstHeldStepId: candidate === previous ? null : firstHeldStepId,
      },
      capabilities: new Set([
        WHITEBOARD_EPISODE_CAPABILITY,
        whiteboardRuntimeCapability(runtimeSha256),
      ]),
      acceptedRuntimeDigests: [runtimeSha256],
      allowedImageRefs: new Set(),
      predecessorObjectIds: candidate === scene ? new Set(['previous-ink']) : undefined,
    });
    if (!('episode' in allowed)) throw new Error('Fixture needs a projected board');
    return [candidate.id, allowed.episode.program] as const;
  });
  const programs = new Map(projections);
  return { stageId, sceneId: scene.id, scenes, runtimeSha256, programs, evidence };
}

describe('WB-DL03 authorized native state export', () => {
  it('exports the measured end of the permitted prefix without later, image or widget data', () => {
    const result = authorizedWhiteboardStateExport(fixture());
    expect(result).toEqual({
      formatVersion: 1,
      episodeId: 'current',
      stepId: 'step-one',
      atStep: 2,
      midStep: false,
      objects: [
        { id: 'previous-ink', type: 'write', step: 1, bbox, color: 'ink', text: 'Earlier board' },
        { id: 'line', type: 'line', step: 2, bbox, color: 'ink' },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /LATER_INK|next-drawing|GUIDE_SECRET|teacher-art|WIDGET_SECRET|widget|ARBITRARY_CAPTURE_COPY|narration/,
    );
  });

  it('refuses a stored capture containing a ghost widget child or later drawing', () => {
    for (const id of ['widget.secret-child', 'next-drawing']) {
      const baseline = fixture();
      baseline.evidence.snapshots[0]!.objects.push({ id, type: 'write', step: 3, bbox });
      expect(authorizedWhiteboardStateExport(baseline)).toBeNull();
    }
  });

  it('uses the later step-end visibility, including erasure and authorized transformed text', () => {
    const result = authorizedWhiteboardStateExport(fixture(null));
    expect(result).toMatchObject({
      stepId: 'step-two',
      atStep: 3,
      objects: [
        { id: 'previous-ink', type: 'equation', text: '1+1=2', step: 1, bbox },
        { id: 'next-drawing', text: 'LATER_INK', step: 3, bbox },
      ],
    });
  });

  it('refuses evidence for geometry changed by a mutation absent from the authorized replay', () => {
    const baseline = fixture(null);
    const { programs } = baseline;
    const current = programs.get('current')!;
    current.steps[1]!.ops = current.steps[1]!.ops.filter((op) => op.op !== 'transform');
    expect(authorizedWhiteboardStateExport(baseline)).toBeNull();
  });

  it('refuses stale, missing, mismatched or partially authorized capture inputs', () => {
    const baseline = fixture();
    expect(
      authorizedWhiteboardStateExport({ ...baseline, runtimeSha256: 'b'.repeat(64) }),
    ).toBeNull();
    expect(authorizedWhiteboardStateExport({ ...baseline, sceneId: 'missing' })).toBeNull();
    expect(authorizedWhiteboardStateExport({ ...baseline, programs: new Map() })).toBeNull();
    baseline.programs.delete('previous');
    expect(authorizedWhiteboardStateExport(baseline)).toBeNull();
    const stale = fixture();
    stale.evidence.inputDigest = '0'.repeat(64);
    expect(authorizedWhiteboardStateExport(stale)).toBeNull();
    const swapped = fixture();
    swapped.evidence.snapshots.reverse();
    expect(authorizedWhiteboardStateExport(swapped)).toBeNull();
  });
});

describe('WB-DL03 PDF export projection', () => {
  it('binds the visible replay to the runtime and revision and refuses visible widgets', () => {
    const input = fixture();
    const first = authorizedWhiteboardPdfExport({ ...input, stageRevision: 1 });
    const revised = authorizedWhiteboardPdfExport({ ...input, stageRevision: 2 });
    expect(first?.stepIds).toEqual(['step-one']);
    expect(first?.runtimeSha256).toBe(runtimeSha256);
    expect(first?.exportDigest).not.toBe(revised?.exportDigest);
    expect(JSON.stringify(first)).not.toMatch(
      /GUIDE_SECRET|LATER_INK|ARBITRARY_CAPTURE_COPY|WIDGET_SECRET/,
    );
    const visible = input.programs.get('current')!.steps[0]!;
    visible.ops.push({ op: 'widget', id: 'widget', kind: 'supply-demand' });
    expect(authorizedWhiteboardPdfExport({ ...input, stageRevision: 1 })).toBeNull();
  });
});
