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
  ['default', 'e3b5cedb5d8aa3c68bb045803c3a50e685a0942970ad4ffdf5c9d30d5d1236c7'],
  ['laser', '52cd1506048df20a05627cdad0b91271d57a96a60d18d52bf9eb282734476eb5'],
  ['image', 'edaeb361ed9e9d5033fdb7b0510bc5ce09dcc51f0c6bdd6c5282486f22e5f2ba'],
  ['widget', '6ae790cfdba0b854b2dbd3edca2088d327b73210ccc8f3e57526029a72a22c37'],
])('selects the Arabic layout without replacing legacy runtime bytes for %s', async (op, digest) => {
  const stage = {
    type: 'whiteboard-episode',
    content: { type: 'whiteboard-episode', program: {
      lang: 'ar-SA', steps: [{ ops: [{ op: 'table' }, { op: op === 'default' ? 'write' : op }] }],
    }},
    actions: op === 'widget' ? [{ type: 'activity', whiteboardWidgetInput: {} }] : [],
  } as unknown as AppScene;
  const document = await whiteboardRuntimeDocumentForScenes([stage]);
  expect(document.sha256).toBe(digest);
  expect(document.html).toContain('widths.reverse()');
  expect(document.html).toContain('padding-inline:clamp');
  expect((await whiteboardRuntimeDocumentForScenes([episodeWith({op:'write'})])).sha256).toBe(existingDigest);
});
