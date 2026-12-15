import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { parseRenditionCapture } from '@/lib/server/teaching-package/whiteboard-episode/rendition-capture';
import { postWhiteboardEvidence } from '@/lib/whiteboard/post-whiteboard-evidence';
import { fetchWhiteboardFallback } from '@/lib/playback/whiteboard-fallback';
import { whiteboardRuntimeMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('accepts tall steps but still limits all steps together to 64 bands', async () => {
  const pngBase64 = (
    await sharp({
      create: { width: 1600, height: 900, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer()
  ).toString('base64');
  const step = (stepId: string, count: number) => ({
    stepId,
    boardHeight: count * 900,
    bands: Array.from({ length: count }, (_, i) => ({
      top: i * 900,
      width: 1600,
      height: 900,
      pngBase64,
    })),
  });
  expect(parseRenditionCapture([step('a', 41), step('b', 23)])).toHaveLength(2);
  expect(parseRenditionCapture([step('a', 41), step('b', 24)])).toBeNull();
  expect(parseRenditionCapture([step('a', 65)])).toBeNull();
});

it('enforces the same bounded fallback in the learner player', async () => {
  vi.stubGlobal('document', { cookie: 'teaching_package_learner_key=tp:learner' });
  const read = async (number: number, pngBase64 = 'iVBORw0KGgoA') => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        stepId: 'step',
        boardHeight: number * 900,
        bands: Array.from({ length: number }, (_, i) => ({
          top: i * 900,
          width: 1600,
          height: 900,
          pngBase64,
        })),
      }),
    );
    return fetchWhiteboardFallback(
      'stage',
      'scene',
      'tp:learner',
      'a'.repeat(64),
      { stepId: 'step', audioUrl: 'clip', sentenceId: 'sentence' },
      new AbortController().signal,
    );
  };
  expect(await read(64)).toHaveLength(64);
  expect(await read(65)).toBeNull();
  expect(await read(1, 'iVBORw0KGgoA' + 'A'.repeat(2 * 1024 * 1024))).toBeNull();
});

it('saves measured evidence and emits a bounded diagnostic if a still cannot fit', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const write = vi.fn().mockResolvedValue(Response.json({ stageRev: 2, sceneRev: 2 }));
  vi.stubGlobal('fetch', write);
  await postWhiteboardEvidence(
    { stageId: 'stage', sceneId: 'scene', stageRev: 1, sceneRev: 1 },
    { html: '', sha256: 'a'.repeat(64) },
    [
      {
        episodeId: 'episode',
        program: {
          episodeId: 'episode',
          lang: 'en',
          title: 'Private text',
          steps: Array.from({ length: 65 }, (_, index) => ({
            id: 'step-' + index,
            say: '',
            title: 'Step',
            sentences: [],
            ops: [],
          })),
        },
      },
    ],
    whiteboardRuntimeMessage('evidence', {
      episodeId: 'episode',
      requestId: 'request',
      boxes: [],
      lint: { hard: [], soft: [] },
      snapshots: [],
    }),
  );
  expect(warn).toHaveBeenCalledWith(
    JSON.stringify({
      event: 'whiteboard_rendition_skipped',
      reason: 'band_limit',
      steps: 65,
    }),
  );
  const body = JSON.parse(write.mock.calls[0]![1].body);
  expect(body.evidence.episodeId).toBe('episode');
  expect(body.rendition).toBeUndefined();
});
