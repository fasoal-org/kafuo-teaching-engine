/**
 * Lecture whiteboard plan rev 4 W3 (owner D-5): a board Stage is exported, never
 * refused. Every export consumer reads each scene without its `wb_*` Actions and with
 * every speech in order; the Stage in the store is untouched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  collectVideoAssets: vi.fn(),
  compileVideoTimeline: vi.fn(),
  createVideoTimelineDeps: vi.fn(),
  createQuizLayoutProbe: vi.fn(),
  stageState: vi.fn(),
}));

vi.mock('@/lib/video-export', () => ({
  compileVideoTimeline: mocks.compileVideoTimeline,
  emitHyperframes: vi.fn(() => ({ files: [] })),
  toSrt: vi.fn(() => ''),
  toVtt: vi.fn(() => ''),
}));
vi.mock('@/lib/store', () => ({ useStageStore: { getState: mocks.stageState } }));
vi.mock('@/lib/document-store', () => ({ accessDocument: vi.fn(async () => undefined) }));
vi.mock('@/lib/video-export-app/timeline-deps', () => ({
  createVideoTimelineDeps: mocks.createVideoTimelineDeps,
}));
vi.mock('@/lib/video-export-app/quiz-layout', () => ({
  createQuizLayoutProbe: mocks.createQuizLayoutProbe,
}));
vi.mock('@/lib/video-export-app/collect', () => ({
  collectVideoAssets: mocks.collectVideoAssets,
}));
vi.mock('@/lib/video-export-app/package-zip', () => ({
  packageVideoZip: vi.fn(async () => new Blob(['zip'])),
}));

import { buildExportZip, compileSubtitles } from '@/lib/video-export-app/build-export-zip';

const board = {
  id: 'scene-board',
  type: 'slide',
  actions: [
    { id: 'cue', type: 'spotlight', elementId: 'rule' },
    { id: 's1', type: 'speech', text: 'intro', audioId: 'aud-1' },
    { id: 'b1', type: 'wb_open' },
    { id: 'b2', type: 'wb_draw_latex', latex: 'y = 3x + 8', x: 60, y: 120 },
    { id: 's2', type: 'speech', text: 'the step in words', audioId: 'aud-2' },
    { id: 'b3', type: 'wb_clear' },
    { id: 'b4', type: 'wb_close' },
    { id: 's3', type: 'speech', text: 'the end' },
  ],
};
const plain = { id: 'scene-plain', type: 'slide', actions: [{ id: 's4', type: 'speech' }] };
const stored = () => [structuredClone(board), plain];

type Scene = { id: string; actions: Array<{ id: string; type: string }> };
const compiledScenes = () =>
  (mocks.compileVideoTimeline.mock.calls[0]![0] as { scenes: Scene[] }).scenes;

let scenes: ReturnType<typeof stored>;
beforeEach(() => {
  vi.clearAllMocks();
  scenes = stored();
  mocks.stageState.mockReturnValue({ stage: { id: 'stage-1', name: 'Stage' }, scenes });
  mocks.createVideoTimelineDeps.mockResolvedValue({ timing: {}, assets: {}, records: {} });
  mocks.createQuizLayoutProbe.mockResolvedValue({ measureQuestionList: vi.fn() });
  mocks.compileVideoTimeline.mockReturnValue({ diagnostics: [], subtitles: [] });
  mocks.collectVideoAssets.mockResolvedValue({ blobs: new Map(), missing: [] });
});

describe('video export without the lecture board (D-5)', () => {
  it('every consumer reads every speech and no board Action; the store is untouched', async () => {
    const result = await buildExportZip({ resolution: '720p', locale: 'en-US' });

    const exported = compiledScenes();
    expect(exported[0]!.actions.map((action) => action.id)).toEqual(['cue', 's1', 's2', 's3']);
    expect(exported[0]!.actions).toEqual(
      board.actions.filter((action) => !action.type.startsWith('wb_')),
    );
    // A board-free scene is the same object.
    expect(exported[1]).toBe(plain);
    for (const consumerScenes of [
      mocks.createVideoTimelineDeps.mock.calls[0]![0].scenes,
      mocks.createQuizLayoutProbe.mock.calls[0]![0].scenes,
      mocks.collectVideoAssets.mock.calls[0]![1],
    ]) {
      expect(consumerScenes).toHaveLength(exported.length);
      for (const [index, scene] of exported.entries()) expect(consumerScenes[index]).toBe(scene);
    }
    expect(scenes[0]).toEqual(board);
    expect(result.lectureBoardRemoved).toBe(true);
  });

  it('the subtitles path reads the same board-free scenes, so its cues match the video', async () => {
    await compileSubtitles({ resolution: '720p', locale: 'en-US' });
    const exported = compiledScenes();
    expect(exported[0]!.actions.some((action) => action.type.startsWith('wb_'))).toBe(false);
    expect(exported[0]!.actions.filter((action) => action.type === 'speech')).toHaveLength(3);
  });
});
