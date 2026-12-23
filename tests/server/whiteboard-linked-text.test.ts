import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { measureBoardInk } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import { boardMeasurement } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { getRuntimeDocument } from '@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs';

const TEXTS = {
  label: 'push',
  unit: 'R = 12 Ω → I',
  arabic: 'المقاومة ٣ Ω',
  mixed: 'normal ثم weight',
  math: 'القوة \\(F\\) → ΔV',
};
const ops = () =>
  Object.entries(TEXTS).map(([id, text], i) => ({
    op: 'write' as const,
    id,
    text,
    x: 800,
    y: 100 + i * 120,
    size: 40,
    anchor: 'middle' as const,
    cue: { sentenceId: 's', text: 'هنا' },
  }));

describe.runIf(existsSync(chromium.executablePath()))('text of a linked board', () => {
  it('is drawn in the bundled faces, as wide as it was measured', async () => {
    const measured = ops();
    await measureBoardInk(
      measured.map((op) => ({ op, guidedBoard: true })),
      true,
    );
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await page.setContent(getRuntimeDocument('linked-board', true, false, true).html);
      await page.evaluate(
        async (episode) => {
          type Runtime = {
            loadEpisodes(episodes: unknown[]): Promise<void>;
            setPaused(paused: boolean): void;
            seekTo(episodeId: string, sentenceId: string, ms: number): Promise<void>;
          };
          const runtime = (window as never as { __wb: Runtime }).__wb;
          await runtime.loadEpisodes([episode]);
          runtime.setPaused(true);
          await runtime.seekTo('text', 's', 9_000);
        },
        {
          episodeId: 'text',
          program: {
            episodeId: 'text',
            title: 'Text',
            lang: 'ar-SA',
            penGestures: true,
            guidedBoard: true,
            boardLinks: { v: 1, links: [] },
            steps: [
              {
                id: 'step',
                title: 'Text',
                say: 'هنا',
                sentences: [{ id: 's', text: 'هنا' }],
                ops: ops(),
              },
            ],
          },
          timeline: {
            entries: ops().map((_, opIndex) => ({
              kind: 'op',
              stepId: 'step',
              opIndex,
              sentenceId: 's',
              startMs: opIndex * 1000,
              endMs: opIndex * 1000 + 900,
            })),
          },
        },
      );
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      const { root } = await cdp.send('DOM.getDocument');
      for (const op of measured) {
        const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
          nodeId: root.nodeId,
          selector: ['text', 'span', 'mi'].map((name) => `[data-id="${op.id}"] ${name}`).join(),
        });
        const reports = await Promise.all(
          nodeIds.map((nodeId) => cdp.send('CSS.getPlatformFontsForNode', { nodeId })),
        );
        const fonts = reports.flatMap((report) => report.fonts);
        expect(fonts.length, op.id).toBeGreaterThan(0);
        expect(
          fonts.filter((font) => !font.isCustomFont).map((font) => font.familyName),
          op.id,
        ).toEqual([]);
        const width = await page
          .locator(`[data-id="${op.id}"]`)
          .evaluate((node) => (node as unknown as SVGGraphicsElement).getBBox().width);
        expect(Math.abs(width - boardMeasurement(op)!.width), op.id).toBeLessThan(1);
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});
