import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import {
  downloadWhiteboardPdf,
  packWhiteboardPdf,
  type WhiteboardPdfSession,
} from '@/lib/whiteboard/whiteboard-pdf-download';
import type {
  WhiteboardPdfBand,
  WhiteboardPdfExport,
  WhiteboardPdfStepCapture,
} from '@/lib/whiteboard/whiteboard-pdf-contract';

const tinyPngs = [
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGOYqaAARAAG6AGzb/WAWAAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNQmKkARAwQCgAXygNlpRZvwAAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGNQUJgJRAwoFAAypgUXem8sOAAAAABJRU5ErkJggg==',
];

function band(top: number, height: number): WhiteboardPdfBand {
  return { top, width: 2, height, pngBase64: tinyPngs[height - 1]! };
}

const captures: readonly WhiteboardPdfStepCapture[] = [
  { stepId: 'first', boardHeight: 1, bands: [band(0, 1)] },
  { stepId: 'second', boardHeight: 5, bands: [band(0, 2), band(2, 3)] },
];

const session: WhiteboardPdfSession = {
  stageId: 'stage',
  sceneId: 'scene',
  learnerKey: 'tp:fixture',
  artifact: { html: '<!doctype html>', sha256: '1'.repeat(64) },
};

const projection: WhiteboardPdfExport = {
  formatVersion: 1,
  stageId: session.stageId,
  sceneId: session.sceneId,
  episodeId: 'episode',
  runtimeSha256: session.artifact.sha256,
  exportDigest: '2'.repeat(64),
  stepIds: ['first', 'second'],
  episodes: [
    {
      episodeId: 'episode',
      program: {
        episodeId: 'episode',
        lang: 'ar',
        title: 'لوحة',
        steps: ['first', 'second'].map((id) => ({
          id,
          title: 'خطوة',
          say: '',
          sentences: [],
          ops: [],
        })),
      },
    },
  ],
};

describe('Whiteboard PDF pages', () => {
  it('embeds both steps and all vertical bands in order', async () => {
    const pdf = await PDFDocument.load(await packWhiteboardPdf(projection.stepIds, captures));
    const embeddedHeights = pdf.getPages().map((page) => {
      const resources = page.node.Resources();
      const images = resources!.lookup(PDFName.of('XObject'), PDFDict);
      expect(images.entries()).toHaveLength(1);
      const image = pdf.context.lookup(images.values()[0]!);
      if (!(image instanceof PDFRawStream)) throw new Error('Expected an embedded PDF image');
      return image.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber();
    });
    expect(embeddedHeights).toEqual([1, 2, 3]);
  });

  it('rejects changed step order, missing bands, and mislabeled PNGs', async () => {
    await expect(packWhiteboardPdf(projection.stepIds, captures.toReversed())).rejects.toThrow();
    await expect(
      packWhiteboardPdf(projection.stepIds, [
        captures[0]!,
        {
          stepId: 'second',
          boardHeight: 5,
          bands: [band(0, 2), band(3, 3)],
        },
      ]),
    ).rejects.toThrow();
    await expect(
      packWhiteboardPdf(
        ['first'],
        [
          {
            stepId: 'first',
            boardHeight: 2,
            bands: [{ ...band(0, 1), height: 2 }],
          },
        ],
      ),
    ).rejects.toThrow();
  });
});

describe('signed Whiteboard PDF download', () => {
  it('starts only after signed projection and saves only after reading the same projection again', async () => {
    const captured = vi.fn(async () => captures);
    const saved = vi.fn();
    const signedFetch = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json(projection));
    const signal = new AbortController().signal;
    await expect(
      downloadWhiteboardPdf(session, captured, signal, {
        fetch: signedFetch,
        readLearnerKey: () => session.learnerKey,
        save: saved,
      }),
    ).resolves.toBe(true);

    expect(signedFetch).toHaveBeenCalledTimes(2);
    expect(signedFetch).toHaveBeenNthCalledWith(
      1,
      '/api/persistence/documents/stage/scenes/scene?whiteboardPdf=1',
      expect.objectContaining({
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
        headers: expect.objectContaining({
          'x-learner-key': session.learnerKey,
          'x-kafuo-client-capabilities': expect.stringContaining(projection.runtimeSha256),
        }),
      }),
    );
    expect(captured.mock.invocationCallOrder[0]).toBeGreaterThan(
      signedFetch.mock.invocationCallOrder[0]!,
    );
    expect(saved.mock.invocationCallOrder[0]).toBeGreaterThan(
      signedFetch.mock.invocationCallOrder[1]!,
    );
    expect(saved).toHaveBeenCalledOnce();
    const pdf = await PDFDocument.load(saved.mock.calls[0]![0]);
    expect(pdf.getPageCount()).toBe(3);
  });

  it.each([
    { status: 403, body: { error: 'REVOKED' } },
    { status: 200, body: { ...projection, exportDigest: '3'.repeat(64) } },
  ])(
    'does not save after a refused or changed signed reread ($status)',
    async ({ status, body }) => {
      const signedFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(projection))
        .mockResolvedValueOnce(Response.json(body, { status }));
      const saved = vi.fn();
      await expect(
        downloadWhiteboardPdf(session, async () => captures, new AbortController().signal, {
          fetch: signedFetch,
          readLearnerKey: () => session.learnerKey,
          save: saved,
        }),
      ).resolves.toBe(false);
      expect(signedFetch).toHaveBeenCalledTimes(2);
      expect(saved).not.toHaveBeenCalled();
    },
  );

  it.each(['aborted selection', 'new signed learner'] as const)(
    'stops after capture if the context changed (%s)',
    async (change) => {
      const controller = new AbortController();
      let learnerKey = session.learnerKey;
      const signedFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(projection));
      const saved = vi.fn();
      const captured = async () => {
        if (change === 'aborted selection') controller.abort();
        else learnerKey = 'tp:another';
        return captures;
      };
      await expect(
        downloadWhiteboardPdf(session, captured, controller.signal, {
          fetch: signedFetch,
          readLearnerKey: () => learnerKey,
          save: saved,
        }),
      ).resolves.toBe(false);
      expect(signedFetch).toHaveBeenCalledOnce();
      expect(saved).not.toHaveBeenCalled();
    },
  );
});
