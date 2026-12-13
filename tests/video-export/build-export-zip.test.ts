import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import {
  EPISODE_PRIVATE_STRINGS,
  whiteboardEpisodeScene,
} from '../fixtures/whiteboard-episode/episode-scene';
import { NO_ASSETS, NO_PROBE } from './helpers';

const mocks = vi.hoisted(() => ({
  accessDocument: vi.fn(),
  collectVideoAssets: vi.fn(),
  compileVideoTimeline: vi.fn(),
  createVideoTimelineDeps: vi.fn(),
  createQuizLayoutProbe: vi.fn(),
  emitHyperframes: vi.fn(),
  packageVideoZip: vi.fn(),
  stageState: vi.fn(),
  toSrt: vi.fn(),
  toVtt: vi.fn(),
}));

vi.mock('@/lib/video-export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/video-export')>()),
  compileVideoTimeline: mocks.compileVideoTimeline,
  emitHyperframes: mocks.emitHyperframes,
  toSrt: mocks.toSrt,
  toVtt: mocks.toVtt,
}));
vi.mock('@/lib/store', () => ({
  useStageStore: { getState: mocks.stageState },
}));
vi.mock('@/lib/document-store', () => ({
  accessDocument: mocks.accessDocument,
}));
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
  packageVideoZip: mocks.packageVideoZip,
}));

import { buildExportZip, compileSubtitles } from '@/lib/video-export-app/build-export-zip';
import { getVideoExportCoverLabels } from '@/lib/video-export-app/cover-config';

const ENV_KEY = 'NEXT_PUBLIC_VIDEO_EXPORT_CTA_DESTINATION';
const originalEnv = process.env[ENV_KEY];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stageState.mockReturnValue({
    stage: { id: 'stage-1', name: 'Stage' },
    scenes: [{ id: 'scene-1' }],
  });
  mocks.createVideoTimelineDeps.mockResolvedValue({
    timing: {},
    assets: {},
    records: {},
  });
  mocks.createQuizLayoutProbe.mockResolvedValue({ measureQuestionList: vi.fn() });
  mocks.compileVideoTimeline.mockReturnValue({ diagnostics: [] });
  mocks.emitHyperframes.mockReturnValue({ files: [] });
  mocks.collectVideoAssets.mockResolvedValue({ blobs: new Map(), missing: [] });
  mocks.packageVideoZip.mockResolvedValue(new Blob(['zip']));
});

describe('compileSubtitles Quiz timing', () => {
  it('uses the selected resolution/locale Quiz probe while skipping slide geometry only', async () => {
    mocks.accessDocument.mockResolvedValue(undefined);
    const quizLayout = { measureQuestionList: vi.fn() };
    mocks.createQuizLayoutProbe.mockResolvedValue(quizLayout);
    mocks.compileVideoTimeline.mockReturnValue({ diagnostics: [], subtitles: [] });

    await compileSubtitles({ resolution: '1080p', locale: 'en-US' });

    expect(mocks.createVideoTimelineDeps).toHaveBeenCalledWith(
      expect.objectContaining({ skipGeometry: true }),
    );
    expect(mocks.createQuizLayoutProbe).toHaveBeenCalledWith(
      expect.objectContaining({ width: 1920, height: 1080, locale: 'en-US' }),
    );
    expect(mocks.compileVideoTimeline).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ quizLayout }),
    );
  });
});

afterAll(() => {
  if (originalEnv === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = originalEnv;
});

describe('buildExportZip CTA boundary', () => {
  it('does not expose a runtime diagnostics sidecar that cannot be updated after packaging', async () => {
    mocks.accessDocument.mockResolvedValue(undefined);

    const result = await buildExportZip({ resolution: '720p', locale: 'en-US' });

    expect(result).not.toHaveProperty('runtimeDiagnosticsPath');
  });
});

describe('buildExportZip app boundary', () => {
  it('WB-DL03 packages a marker-only native Stage with empty sidecars and no authored assets', async () => {
    const actualVideo =
      await vi.importActual<typeof import('@/lib/video-export')>('@/lib/video-export');
    const { collectVideoAssets } = await vi.importActual<
      typeof import('@/lib/video-export-app/collect')
    >('@/lib/video-export-app/collect');
    const { packageVideoZip } = await vi.importActual<
      typeof import('@/lib/video-export-app/package-zip')
    >('@/lib/video-export-app/package-zip');
    const audioUrl = '/api/classroom-media/stage-1/audio/private-native-run.mp3';
    const native = {
      ...whiteboardEpisodeScene('native-scene', 'stage-1', 0),
      sourceContentUnitIds: ['private-native-source'],
      actions: [
        {
          id: 'private-native-speech',
          type: 'speech',
          text: EPISODE_PRIVATE_STRINGS[7],
          audioId: 'private-native-audio',
          audioUrl,
        },
      ],
    };
    const original = structuredClone(native);
    const marker = {
      id: native.id,
      stageId: native.stageId,
      title: native.title,
      order: native.order,
      type: 'whiteboard-episode',
      actions: [],
    };
    const records = { mediaByElementId: new Map() };
    mocks.accessDocument.mockResolvedValue(undefined);
    mocks.stageState.mockReturnValue({
      stage: { id: native.stageId, name: 'Marker only' },
      scenes: [native],
    });
    mocks.createVideoTimelineDeps.mockResolvedValue({
      timing: NO_PROBE,
      assets: NO_ASSETS,
      records,
    });
    mocks.compileVideoTimeline.mockImplementation(actualVideo.compileVideoTimeline);
    mocks.emitHyperframes.mockImplementation(actualVideo.emitHyperframes);
    mocks.toSrt.mockImplementationOnce(actualVideo.toSrt);
    mocks.toVtt.mockImplementationOnce(actualVideo.toVtt);
    mocks.collectVideoAssets.mockImplementation(collectVideoAssets);
    mocks.packageVideoZip.mockImplementation((project, blobs) =>
      packageVideoZip(project, blobs, { gsapSource: '/* local test fixture */' }),
    );

    const built = await buildExportZip({
      resolution: '720p',
      locale: 'en-US',
      burnInSubtitles: true,
    });
    expect(built).toMatchObject({ stageName: 'Marker only', missingCount: 0, errorCount: 1 });
    const sidecars = await compileSubtitles({ resolution: '720p', locale: 'en-US' });
    expect(sidecars).toMatchObject({ cueCount: 0, srt: '', vtt: 'WEBVTT\n\n' });
    expect(mocks.compileVideoTimeline.mock.calls.map(([input]) => input.scenes)).toEqual([
      [marker],
      [marker],
    ]);
    expect(mocks.createVideoTimelineDeps.mock.calls.map(([input]) => input.scenes)).toEqual([
      [],
      [],
    ]);
    expect(mocks.createQuizLayoutProbe.mock.calls.map(([input]) => input.scenes)).toEqual([[], []]);
    expect(mocks.collectVideoAssets).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      [],
      records,
      { frameWidth: 1280 },
    );

    const zip = await JSZip.loadAsync(await built.zipBlob.arrayBuffer());
    const manifest = await zip.file('openmaic-video-manifest.json')!.async('string');
    expect(JSON.parse(manifest)).toMatchObject({
      scenes: [
        {
          id: native.id,
          supported: false,
          markers: [{ kind: 'unsupported-scene' }, { kind: 'empty-scene' }],
        },
      ],
      assets: { entries: [] },
      subtitles: [],
    });
    expect(await zip.file('subtitles.srt')!.async('string')).toBe(sidecars.srt);
    expect(await zip.file('subtitles.vtt')!.async('string')).toBe(sidecars.vtt);
    const assets = zip.file(/^assets\//).map(({ name }) => name);
    expect(assets).toEqual(['assets/vendor/gsap.min.js']);
    for (const file of Object.values(zip.files).filter(({ dir }) => !dir)) {
      expect(file.name).not.toContain('private-native-');
      const text = await file.async('string');
      for (const withheld of [...EPISODE_PRIVATE_STRINGS, 'private-native-', audioUrl]) {
        expect(text).not.toContain(withheld);
      }
    }
    expect(native).toEqual(original);
  });

  it.each([
    ['persisted name', { document: { stage: { name: 'Renamed course' } } }, 'Renamed course'],
    ['missing document', undefined, 'Stage'],
    ['empty persisted name', { document: { stage: { name: '' } } }, 'Stage'],
  ])(
    'uses the same resolved name for the compiler and download: %s',
    async (_case, document, name) => {
      mocks.accessDocument.mockResolvedValue(document);
      const result = await buildExportZip({ resolution: '720p', locale: 'en-US' });
      expect(result.stageName).toBe(name);
      expect(mocks.compileVideoTimeline).toHaveBeenCalledWith(
        expect.objectContaining({ stage: { id: 'stage-1', name } }),
        expect.anything(),
      );
    },
  );

  it('preserves the in-memory name fallback when document storage is unavailable', async () => {
    mocks.accessDocument.mockRejectedValue(new Error('offline'));
    const result = await buildExportZip({ resolution: '720p', locale: 'en-US' });
    expect(result.stageName).toBe('Stage');
  });

  it('premeasures Quiz layout with the selected resolution/locale and injects the sync probe', async () => {
    mocks.accessDocument.mockResolvedValue(undefined);
    const quizLayout = { measureQuestionList: vi.fn() };
    mocks.createQuizLayoutProbe.mockResolvedValue(quizLayout);

    await buildExportZip({ resolution: '4k', locale: 'zh-CN' });

    expect(mocks.createQuizLayoutProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        scenes: [{ id: 'scene-1' }],
        width: 3840,
        height: 2160,
        locale: 'zh-CN',
        labels: getVideoExportCoverLabels('zh-CN'),
      }),
    );
    expect(mocks.compileVideoTimeline).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ quizLayout }),
    );
  });

  it('freezes the configured CTA and complete locale labels before its first await', async () => {
    let releaseDocument!: (value: unknown) => void;
    mocks.accessDocument.mockReturnValue(
      new Promise((resolve) => {
        releaseDocument = resolve;
      }),
    );
    process.env[ENV_KEY] = 'https://Courses.Example.com/start/';

    const building = buildExportZip({ resolution: '720p', locale: 'en-US' });
    process.env[ENV_KEY] = 'off';
    releaseDocument({ document: { stage: { name: 'Resolved stage' } } });
    await building;

    expect(mocks.emitHyperframes).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        cta: { destination: 'courses.example.com/start' },
        labels: expect.objectContaining({
          quizCtaPrompt: 'Want to try an interactive quiz?',
          pblCtaPrompt: 'Want to explore project-based learning?',
          ctaVisit: 'Visit',
        }),
        locale: 'en-US',
      }),
    );
  });

  it('does not warn for an explicitly disabled CTA', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.accessDocument.mockResolvedValue(undefined);
    process.env[ENV_KEY] = ' OFF ';

    await buildExportZip({ resolution: '720p', locale: 'zh-CN' });

    expect(warn).not.toHaveBeenCalled();
    expect(mocks.emitHyperframes.mock.calls[0][1]).toMatchObject({ cta: null });
    warn.mockRestore();
  });

  it('warns once per process for invalid environment values and disables the CTA', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.accessDocument.mockResolvedValue(undefined);
    process.env[ENV_KEY] = 'ftp://unsafe.example';

    await buildExportZip({ resolution: '720p', locale: 'en-US' });
    await buildExportZip({ resolution: '1080p', locale: 'en-US' });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('NEXT_PUBLIC_VIDEO_EXPORT_CTA_DESTINATION'),
    );
    expect(mocks.emitHyperframes.mock.calls[0][1]).toMatchObject({ cta: null });
    expect(mocks.emitHyperframes.mock.calls[1][1]).toMatchObject({ cta: null });
    warn.mockRestore();
  });
});
