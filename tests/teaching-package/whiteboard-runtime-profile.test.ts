import { describe, expect, it } from 'vitest';

import { whiteboardRuntimeDocumentForScenes } from '@/lib/server/teaching-package/whiteboard-episode/runtime-profile';
import { getRuntimeDocument } from '@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { AppScene } from '@/lib/types/stage';

const existingDigest = '015d2440d21924d0d3ba4abd77cba9b843777d1e17c83e85b557a9a428ef3ac0';
const effectsDigest = '251ed47152f156ad296d2155f9a9bc110de5447a34ace70105b4db294bb2d8b8';

function episodeWith(...ops: { op: string }[]) {
  return {
    type: 'whiteboard-episode',
    content: { type: 'whiteboard-episode', program: { steps: [{ ops }] } },
  } as unknown as AppScene;
}

describe('Whiteboard runtime negotiated from the exact Stage', () => {
  it('opts into the guided renderer only for an explicitly enabled program, even with no marks', async () => {
    const episode = episodeWith({ op: 'write' });
    if (episode.content.type !== 'whiteboard-episode') throw new Error('Invalid episode fixture');
    episode.content.program.penGestures = true;
    const prior = await whiteboardRuntimeDocumentForScenes([episode]);
    const other = episodeWith({ op: 'equation' });
    const guided = structuredClone(episode);
    if (guided.content.type !== 'whiteboard-episode') throw new Error('Invalid episode fixture');
    guided.content.program.guidedBoard = true;
    const next = await whiteboardRuntimeDocumentForScenes([other, guided]);
    expect(next.sha256).not.toBe(prior.sha256);
    expect((await whiteboardRuntimeDocumentForScenes([episode])).sha256).toBe(prior.sha256);
  });
  it('plays a lesson on the linked board it was measured on, and keeps that through delivery', async () => {
    const linked = episodeWith({ op: 'write' });
    if (linked.content.type !== 'whiteboard-episode') throw new Error('Invalid episode fixture');
    Object.assign(linked.content.program, {
      lang: 'ar-SA',
      penGestures: true,
      guidedBoard: true,
      boardLinks: { v: 1, links: [] },
    });
    const revised = structuredClone(linked);
    if (revised.content.type !== 'whiteboard-episode') throw new Error('Invalid episode fixture');
    revised.content.program.boardRevision = 2;
    const first = await whiteboardRuntimeDocumentForScenes([linked]);
    expect(first.sha256).toBe(getRuntimeDocument('linked-board', true).sha256);
    const second = await whiteboardRuntimeDocumentForScenes([linked, revised]);
    expect(second.sha256).toBe(getRuntimeDocument('linked-board-2', true).sha256);
    const load = (boardRevision: unknown) =>
      parseWhiteboardHostMessage(
        whiteboardHostMessage('load', {
          episodes: [
            {
              episodeId: 'e',
              program: {
                episodeId: 'e',
                title: 't',
                lang: 'ar-SA',
                penGestures: true,
                guidedBoard: true,
                boardRevision,
                steps: [
                  { id: 's', title: 't', say: 'x', sentences: [{ id: 'n', text: 'x' }], ops: [] },
                ],
              } as never,
            },
          ],
        }),
      );
    expect(load(2)).toMatchObject({ episodes: [{ program: { boardRevision: 2 } }] });
    expect(load(3)).toBeNull();
  });
  it('negotiates a profile without crashing on incomplete programs before validation', async () => {
    const partial = {
      type: 'whiteboard-episode',
      content: { type: 'whiteboard-episode', program: {} },
    } as unknown as AppScene;
    expect((await whiteboardRuntimeDocumentForScenes([partial, partial])).sha256).toBe(
      existingDigest,
    );
  });
  it('keeps the previously reviewed artifact for an existing Stage', async () => {
    const document = await whiteboardRuntimeDocumentForScenes([
      episodeWith({ op: 'write' }, { op: 'refer' }),
    ]);
    expect(document.sha256).toBe(existingDigest);
    expect(Buffer.byteLength(document.html, 'utf8')).toBe(1477593);
  });

  it.each(['spotlight', 'laser'])(
    'selects the extended artifact for %s in any native episode',
    async (op) => {
      const original = await whiteboardRuntimeDocumentForScenes([episodeWith({ op: 'write' })]);
      const enhanced = await whiteboardRuntimeDocumentForScenes([
        episodeWith({ op: 'write' }),
        episodeWith({ op }),
      ]);
      expect(enhanced.sha256).not.toBe(original.sha256);
      expect(enhanced.sha256).toBe(effectsDigest);
      expect(enhanced.html).not.toBe(original.html);
    },
  );

  it('selects the long history variant only above the predecessor budget', async () => {
    const rows = Array.from({ length: 18 }, (_, i) => ({
      ...episodeWith({ op: 'image' }),
      order: i,
    }));
    const normal = await whiteboardRuntimeDocumentForScenes(rows.slice(0, 17));
    expect(normal.sha256).toBe((await whiteboardRuntimeDocumentForScenes(rows.slice(0, 1))).sha256);
    expect((await whiteboardRuntimeDocumentForScenes(rows)).sha256).not.toBe(normal.sha256);
  });

  it('selects a third artifact with native effects and local raster resolution', async () => {
    const document = await whiteboardRuntimeDocumentForScenes([
      episodeWith({ op: 'spotlight' }),
      episodeWith({ op: 'image' }),
    ]);
    expect([existingDigest, effectsDigest]).not.toContain(document.sha256);
    expect(document.html).toContain('id="native-spotlight"');
    expect(document.html).toContain('decodeWhiteboardRasterBytes');
  });
});

it.each([
  ['default', '5c1f1dffe68158caf5b62e642bae892d313e27c5cda4f9f718e7bc364785f75f'],
  ['laser', 'ee036bb4f1f0c7e64eb0ffa6e547b7b4ceb2bee63c6cfa924c367574d326a699'],
  ['image', '5c0d094ae9da358580b5133aea11b48ce21f2c705150113ffafc64aecb80eefc'],
  ['widget', '340bc22d0eadf765b30fd258a7bb62f1eb7f677742724a2d8a3c708c1625f113'],
])(
  'selects the Arabic layout without replacing legacy runtime bytes for %s',
  async (op, digest) => {
    const stage = {
      type: 'whiteboard-episode',
      content: {
        type: 'whiteboard-episode',
        program: {
          lang: 'ar-SA',
          steps: [{ ops: [{ op: 'table' }, { op: op === 'default' ? 'write' : op }] }],
        },
      },
      actions: op === 'widget' ? [{ type: 'activity', whiteboardWidgetInput: {} }] : [],
    } as unknown as AppScene;
    const document = await whiteboardRuntimeDocumentForScenes([stage]);
    expect(document.sha256).toBe(digest);
    expect(document.html).toContain('widths.reverse()');
    expect(document.html).toContain('padding-inline:clamp');
    expect((await whiteboardRuntimeDocumentForScenes([episodeWith({ op: 'write' })])).sha256).toBe(
      existingDigest,
    );
  },
);

it('selects the region runtime for crops and focused cues independently', async () => {
  const rect = { x: 0.2, y: 0.1, w: 0.4, h: 0.6 };
  for (const op of [
    { op: 'image', crop: rect },
    { op: 'laser', focus: rect },
    { op: 'spotlight', focus: rect },
  ]) {
    const doc = await whiteboardRuntimeDocumentForScenes([episodeWith(op)]);
    expect(doc.html).toContain('function effectBox(target,focus)');
  }
});

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'targets visible cropped pixels after an RTL board view change',
  async () => {
    const { chromium } = await import('playwright-core');
    const { getRuntimeDocument } =
      await import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs');
    const { whiteboardHostMessage: msg } =
      await import('@/packages/@openmaic/whiteboard-runtime/src/host-protocol');
    const html = getRuntimeDocument('native-regions', true).html;
    const browser = await chromium.launch({
      executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
    });
    try {
      const episodeId = 'ep',
        sentenceId = 's',
        stepId = 'step';
      const ops = [
        {
          op: 'image' as const,
          id: 'plot',
          src: 'src-3',
          x: 400,
          y: 200,
          w: 400,
          h: 400,
          crop: { x: 0.1, y: 0.1, w: 0.4, h: 0.8 },
        },
        { op: 'spotlight' as const, target: 'plot', focus: { x: 0.15, y: 0.1, w: 0.1, h: 0.8 } },
      ];
      const episode = {
        episodeId,
        program: {
          episodeId,
          lang: 'ar',
          title: 'الرسم',
          steps: [
            {
              id: stepId,
              title: 'الرسم',
              say: 'انظر',
              sentences: [{ id: sentenceId, text: 'انظر' }],
              ops,
            },
          ],
        },
        timeline: {
          formatVersion: 1 as const,
          episodeId,
          entries: ops.map((_, opIndex) => ({
            kind: 'op' as const,
            stepId,
            opIndex,
            sentenceId,
            startMs: opIndex * 400,
            endMs: opIndex ? 10000 : 400,
          })),
        },
        rasters: [
          {
            ref: 'src-3',
            mime: 'image/png' as const,
            sha256: 'c339e3d36dea9eccd9588a075d3285b3fd7e16aa4013e184dbf68d71ec8a422f',
            base64:
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQsVoKAAFZAPRwhIhtAAAAAElFTkSuQmCC',
          },
        ],
      };
      const page = await browser.newPage({ offline: true });
      await page.setContent(html);
      const send = async (message: unknown) =>
        page.evaluate((value) => {
          const receive = (
            window as unknown as { __kafuoWhiteboardReceive: (m: unknown) => Promise<void> }
          ).__kafuoWhiteboardReceive;
          void receive(value);
        }, message);
      await send(msg('load', { episodes: [episode] }));
      await send(msg('seek', { episodeId, sentenceId: null }));
      await send(msg('sentence', { episodeId, sentenceId, episodeTimeMs: 0 }));
      await page.waitForSelector('svg[data-cropped-image]', { state: 'attached', timeout: 3500 });
      await send(msg('clock', { episodeId, episodeTimeMs: 600 }));
      await page.waitForSelector('#native-spotlight:not([visibility])', { timeout: 3500 });
      for (const [width, height] of [
        [1180, 664],
        [740, 416],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        await send(msg('view', { top: 100, height: 720 }));
        expect(await page.getAttribute('svg[data-cropped-image]', 'viewBox')).toBe(
          '440 240 160 320',
        );
        // The 200-unit cropped frame starts at x=500. Focus starts at 530 with a 12-unit halo.
        expect(await page.getAttribute('#native-spotlight', 'd')).toContain(
          'M518 228H562V572H518Z',
        );
      }
    } finally {
      await browser.close();
    }
  },
  15000,
);
