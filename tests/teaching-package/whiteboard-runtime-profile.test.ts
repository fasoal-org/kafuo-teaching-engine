import { describe, expect, it } from 'vitest';

import { whiteboardRuntimeDocumentForScenes } from '@/lib/server/teaching-package/whiteboard-episode/runtime-profile';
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
  ['default', '41aca0d15339c734556023c7ceb5293eb004a040568f7ca66c090e337c03a471'],
  ['laser', 'b0b1ce8d4ac8a426398f3b63661643155f96f3a1460af17abdf89991462605e3'],
  ['image', 'cfb30bbd433fb0ceda7c29d2614cd221818b800893bf82483fbc6e5864ded20c'],
  ['widget', 'e0258ee79571f302830302f5bdea8a0cca28cc6af0c8d8d73a85accee04af306'],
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
