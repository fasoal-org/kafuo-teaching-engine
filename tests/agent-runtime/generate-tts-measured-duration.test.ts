/**
 * GTP Fix Plan V1.1 E4: the agent-runtime `generate_tts` tool records each new clip's
 * measured duration (`audioProvenance.measuredDurationMs`) on the current Stage of a
 * development (g5.v16) package version, as the package build's batch does. Pinned or
 * unbound Stages, and a failed lineage read, keep today's provenance. No TTS call: the
 * synthesis is a stub with a call counter.
 */
import { describe, expect, it, vi } from 'vitest';

import { buildCourseAudioAndDeckTools } from '@/lib/server/agent-runtime/course-edit/tools';
import type { CourseDocument, CourseStore } from '@/lib/server/agent-runtime/course-tools';
import type { Scene } from '@/lib/types/stage';

const scene = {
  id: 'scene-a',
  stageId: 'stage-a',
  order: 1,
  title: 'A',
  type: 'slide',
  content: { type: 'slide' },
  actions: [{ id: 'speech-a', type: 'speech', text: 'Hello' }],
} as Scene;

function doc(): CourseDocument {
  return {
    stage: { id: 'stage-a', name: 'A', generatedAgentConfigs: [] },
    scenes: [structuredClone(scene)],
  } as unknown as CourseDocument;
}

async function runGenerateTts(isDevelopmentModelStage: (stageId: string) => Promise<boolean>) {
  const synthesizeTts = vi.fn(async (_input: unknown) => ({
    available: true,
    changed: false,
    generated: 0,
    skipped: 1,
    failed: [],
  }));
  const tools = buildCourseAudioAndDeckTools({
    store: {
      loadDocument: vi.fn(async () => doc()),
      putScene: vi.fn(async () => {}),
      saveDocument: vi.fn(async () => {}),
    } as unknown as CourseStore,
    onCheckpoint: vi.fn(),
    synthesizeTts,
    isDevelopmentModelStage: vi.fn(isDevelopmentModelStage),
  } as never);
  const tool = tools.find((item) => item.name === 'generate_tts')!;
  await tool.execute('call-1', { stageId: 'stage-a', order: 1 } as never, undefined);
  expect(synthesizeTts).toHaveBeenCalledTimes(1);
  return synthesizeTts.mock.calls[0]![0] as { recordMeasuredDuration?: boolean };
}

describe('GTP V1.1 E4: generate_tts measured durations', () => {
  it('records measured durations on a g5.v16 package Stage', async () => {
    expect((await runGenerateTts(async () => true)).recordMeasuredDuration).toBe(true);
  });

  it('keeps today’s provenance on a pinned or unbound Stage', async () => {
    expect(await runGenerateTts(async () => false)).not.toHaveProperty('recordMeasuredDuration');
  });

  it('records nothing when the lineage read fails', async () => {
    const input = await runGenerateTts(async () => {
      throw new Error('db down');
    });
    expect(input).not.toHaveProperty('recordMeasuredDuration');
  });
});
