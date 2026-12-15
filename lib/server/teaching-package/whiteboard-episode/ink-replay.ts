import { createHash } from 'node:crypto';
import type { SceneWhiteboardRenderedEvidence } from '@/lib/types/stage';
import type {
  WhiteboardBridgeEpisode,
  WhiteboardStepSnapshot,
  WhiteboardLintResult,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { canonicalJson } from '../package-review-input';
import { TeachingPackageError } from '../errors';

type Measurements = Pick<SceneWhiteboardRenderedEvidence, 'snapshots' | 'boxes' | 'lint'>;

// Bound to the runtime and entire ordered prefix through inputDigest. Only the
// server evidence write may set this field, never an ordinary editor save.
export function replayDigest(inputDigest: string, { snapshots, boxes, lint }: Measurements) {
  return createHash('sha256')
    .update(canonicalJson(['ink-v2', inputDigest, snapshots, boxes, lint.hard]))
    .digest('hex');
}

let active = 0;
function unavailable() {
  return new TeachingPackageError(
    'SCENE_RUNTIME_UNAVAILABLE',
    'Could not verify the visible whiteboard objects. Retry the preview.',
  );
}

// Replay the pinned player outside the Stage lock. Reconstruct each frame from
// the authored operations, never from the capture's coordinates or verdict.
export async function verifyInkReplay(
  html: string,
  episodes: readonly WhiteboardBridgeEpisode[],
  measured: Measurements,
) {
  if (active >= 2) throw unavailable();
  active++;
  try {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({
      headless: true,
      timeout: 5000,
      executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = async () => {
        const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
        await page.setContent(html, { waitUntil: 'domcontentloaded' });
        return page.evaluate(async (episodes) => {
          const runtime = (
            window as unknown as {
              __wb: {
                setRasterResolver?: (resolve: (ref: string) => unknown) => void;
                loadEpisodes: (input: readonly WhiteboardBridgeEpisode[]) => Promise<unknown>;
                collectEvidence: (id: string) => {
                  snapshots: WhiteboardStepSnapshot[];
                  lint: WhiteboardLintResult;
                };
              };
            }
          ).__wb;
          const rasters = new Map();
          for (const episode of episodes)
            for (const raster of episode.rasters ?? []) {
              const binary = atob(raster.base64);
              const bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
              if (!rasters.has(raster.ref))
                rasters.set(raster.ref, { bytes, mime: raster.mime, sha256: raster.sha256 });
            }
          runtime.setRasterResolver?.((ref) => rasters.get(ref));
          await runtime.loadEpisodes(episodes);
          const target = episodes[episodes.length - 1]!;
          const evidence = runtime.collectEvidence(target.episodeId);
          return {
            hard: evidence.lint.hard.map(({ code, step, ids }) => ({ code, step, ids })),
            snapshots: evidence.snapshots.map(({ stepId, state }) => ({
              stepId,
              objects: state.objects.map(({ id, type, step, bbox }) => ({ id, type, step, bbox })),
              widgets: (state.widgets ?? []).map(({ id, kind }) => ({ id, kind })),
            })),
          };
        }, episodes);
      };
      const expected = await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(unavailable()), 8000);
        }),
      ]);
      return (
        canonicalJson(expected.hard) === canonicalJson(measured.lint.hard) &&
        expected.snapshots.length === measured.snapshots.length &&
        expected.snapshots.every((step, index) => {
          const snapshot = measured.snapshots[index]!;
          const objects = new Map(snapshot.objects.map((o) => [o.id, o]));
          const widgets = new Map(snapshot.widgets.map((o) => [o.id, o.kind]));
          return (
            snapshot.stepId === step.stepId &&
            step.objects.length === objects.size &&
            step.objects.every(({ id, type, step, bbox }) => {
              const actual = objects.get(id);
              // SVG uses unrounded values, then the snapshot rounds each edge.
              // Allow one unit for subpixel variation between browser builds.
              return (
                actual?.type === type &&
                actual.step === step &&
                bbox?.length === 4 &&
                bbox.every((v, i) => Math.abs(actual.bbox![i]! - v) <= 1)
              );
            }) &&
            step.widgets.length === widgets.size &&
            step.widgets.every(({ id, kind }) => widgets.get(id) === kind)
          );
        })
      );
    } finally {
      clearTimeout(timer);
      await browser.close().catch(() => undefined);
    }
  } catch {
    throw unavailable();
  } finally {
    active--;
  }
}
