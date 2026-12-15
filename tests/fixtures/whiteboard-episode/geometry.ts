import {
  whiteboardRuntimeMessage,
  type WhiteboardBridgeEpisode,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { WhiteboardEvidenceReply } from '@/lib/whiteboard/whiteboard-evidence-capture';
import type { WhiteboardProgram } from '@openmaic/dsl';
import type { SceneWhiteboardRenderedEvidence } from '@/lib/types/stage';

import { replayDigest } from '@/lib/server/teaching-package/whiteboard-episode/ink-replay';

type Snapshot = SceneWhiteboardRenderedEvidence['snapshots'][number];

/** Synthetic positions for simple fixtures. Regions and transforms have
 * explicit before/after fixtures in the evidence and export tests. */
export function fixtureGeometry(
  prefix: readonly { content: { program: WhiteboardProgram } }[],
  inputDigest?: string,
) {
  const objects: Snapshot['objects'] = [];
  const widgets: Snapshot['widgets'] = [];
  const snapshots: Snapshot[] = [];
  let step = 0;
  for (const entry of prefix) {
    for (const { id, ops } of entry.content.program.steps) {
      step++;
      for (const op of ops) {
        if (op.op === 'erase') {
          if ('all' in op) objects.length = 0;
          else if ('ids' in op)
            for (const id of op.ids) {
              const at = objects.findIndex((o) => o.id === id);
              if (at !== -1) objects.splice(at, 1);
            }
          continue;
        }
        if (!('id' in op)) continue;
        if (op.op === 'widget') {
          widgets.push({ id: op.id, kind: op.kind });
          // Upstream supply-demand children for the axes/curves fixture in CM06.
          for (const name of ['xaxis', 'yaxis', 'ylab', 'xlab', 'd', 'dl', 's', 'sl']) {
            objects.push({
              id: op.id + '.' + name,
              type: ['xaxis', 'yaxis', 'd', 's'].includes(name) ? 'line' : 'write',
              step,
              bbox: [0, 40 * (step - 1), 100, 30],
            });
          }
          continue;
        }
        objects.push({
          id: op.id,
          type: op.op,
          step,
          bbox: [0, 40 * (step - 1), 100, 30 + 40 * (step - 1)],
        });
      }
      if (entry === prefix.at(-1))
        snapshots.push({ stepId: id, objects: [...objects], widgets: [...widgets] });
    }
  }
  const geometry = {
    snapshots,
    boxes: objects.map(({ id, bbox }) => {
      const [x, y, w, h] = bbox!;
      return { id, x, y, w, h };
    }),
  };
  return inputDigest
    ? {
        ...geometry,
        replayDigest: replayDigest(inputDigest, { ...geometry, lint: { hard: [], soft: [] } }),
      }
    : geometry;
}

// Use actual browser geometry for writes. Synthetic positions are only for
// tests of consumers reading an already verified record.
export async function collectFixtureEvidence(
  html: string,
  delivery: readonly WhiteboardBridgeEpisode[],
) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
  });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
    await page.setContent(html);
    const actual = await page.evaluate(async (episodes) => {
      const player = (
        window as unknown as {
          __wb: {
            setRasterResolver(resolve: (ref: string) => unknown): void;
            loadEpisodes(input: typeof episodes): Promise<void>;
            collectEvidence(
              id: string,
            ): Pick<WhiteboardEvidenceReply, 'lint' | 'boxes' | 'snapshots'>;
          };
        }
      ).__wb;
      const rasters = episodes.flatMap((ep) => ep.rasters ?? []);
      player.setRasterResolver((ref) => {
        const raster = rasters.find((r) => r.ref === ref);
        if (!raster) return undefined;
        return { ...raster, bytes: Uint8Array.from(atob(raster.base64), (c) => c.charCodeAt(0)) };
      });
      await player.loadEpisodes(episodes);
      return player.collectEvidence(episodes.at(-1)!.episodeId);
    }, delivery);
    return whiteboardRuntimeMessage('evidence', {
      requestId: 'proof-1',
      episodeId: delivery.at(-1)!.episodeId,
      ...actual,
    });
  } finally {
    await browser.close();
  }
}
