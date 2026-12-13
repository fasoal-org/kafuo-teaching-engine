import { chromium } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { buildDocument } from '../scripts/build-document.mjs';
import { computeOpWindowScale, createWhiteboardClock } from '../src/clock';
import { whiteboardHostMessage, type WhiteboardBridgeEpisode } from '../src/host-protocol';

const episode: WhiteboardBridgeEpisode = {
  episodeId: 'clock-fixture',
  program: {
    episodeId: 'clock-fixture',
    title: 'Overlapping lines',
    lang: 'en',
    steps: [
      {
        id: 'step',
        title: 'Drawing',
        say: 'Draw two lines.',
        sentences: [{ id: 'sentence', text: 'Draw two lines.' }],
        ops: [
          { op: 'line', id: 'first', x1: 100, x2: 300, y1: 100, y2: 100 },
          { op: 'line', id: 'second', x1: 100, x2: 310, y1: 150, y2: 150 },
        ],
      },
    ],
  },
  timeline: {
    entries: [
      { kind: 'op', stepId: 'step', opIndex: 0, sentenceId: 'sentence', startMs: 180, endMs: 500 },
      { kind: 'op', stepId: 'step', opIndex: 1, sentenceId: 'sentence', startMs: 300, endMs: 670 },
    ],
  },
};

function manualClock() {
  let wallTime = 0;
  const clock = createWhiteboardClock({ now: () => wallTime, scheduleTimer: () => () => {} });
  const nextFrame = () => new Promise<void>(() => {});
  const advance = async (wallMs: number) => {
    wallTime += wallMs;
    clock.notify();
    await Promise.resolve();
  };
  return { clock, advance, nextFrame };
}

describe('runtime audio clock', () => {
  it('looks up timed operations only in the delivered episodes and replaces old timelines on load', () => {
    const { clock } = manualClock();
    clock.setTimelines([episode]);
    expect(clock.getOpWindow('clock-fixture', 'step', 0)).toEqual({
      sentenceId: 'sentence',
      startMs: 180,
      endMs: 500,
    });
    expect(clock.getOpWindow('clock-fixture', 'step', 2)).toBeNull();
    expect(clock.getOpWindow('undelivered', 'step', 0)).toBeNull();
    clock.setTimelines([]);
    expect(clock.hasTimeline('clock-fixture')).toBe(false);
    expect(clock.getOpWindow('clock-fixture', 'step', 0)).toBeNull();
  });

  it('freezes the clock and the animation while paused and resumes at the new rate', async () => {
    const { clock, advance, nextFrame } = manualClock();
    clock.sync(episode.episodeId, 200);
    const paint = vi.fn();
    const window = computeOpWindowScale({ sentenceId: 'sentence', startMs: 200, endMs: 500 }, 300);
    const running = clock.runAnim({
      ms: 300,
      window,
      fn: paint,
      isCancelled: () => false,
      cancelError: new Error(),
      nextFrame,
    });
    await advance(100);
    const beforePause = paint.mock.calls.length;
    clock.setPaused(true);
    clock.setRate(1.5);
    await advance(1000);
    expect(clock.nowMs()).toBe(300);
    expect(paint).toHaveBeenCalledTimes(beforePause);
    clock.setPaused(false);
    await advance(120);
    await running;
    expect(clock.nowMs()).toBe(480);
    expect(paint).toHaveBeenLastCalledWith(1);
  });

  it('waits for an authorized reading and for resume before starting a due stroke', async () => {
    const { clock, nextFrame } = manualClock();
    const started = vi.fn();
    const waiting = clock.waitUntil(0, () => false, new Error(), nextFrame).then(started);
    await Promise.resolve();
    expect(started).not.toHaveBeenCalled();
    clock.setPaused(true);
    clock.sync(episode.episodeId, 0);
    await Promise.resolve();
    expect(started).not.toHaveBeenCalled();
    clock.setPaused(false);
    await waiting;
    expect(started).toHaveBeenCalledOnce();
  });

  it('wakes a held animation to cancel it without another frame', async () => {
    const { clock, nextFrame } = manualClock();
    clock.sync(episode.episodeId, 200);
    const paint = vi.fn();
    const cancelError = new Error('stale token');
    let stale = false;
    const running = clock.runAnim({
      ms: 400,
      window: null,
      fn: paint,
      isCancelled: () => stale,
      cancelError,
      nextFrame,
    });
    clock.setPaused(true);
    stale = true;
    clock.reset();
    await expect(running).rejects.toBe(cancelError);
    expect(paint.mock.calls).toEqual([[0]]);
  });
});

// Browser binaries are installed only for the browser job. Opt into this focused local fixture.
describe('host clock on the built whiteboard document', () => {
  for (const rate of [0.75, 1, 1.5]) {
    it.runIf(process.env.WHITEBOARD_CLOCK_BROWSER === '1')(
      `paints overlapping strokes inside both delivered windows at ${rate}×`,
      async () => {
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage();
          const requests: string[] = [];
          page.on('request', (request) => requests.push(request.url()));
          await page.route('**/*', (route) => route.abort());
          await page.setContent(buildDocument().html);
          const measured = await page.evaluate(
            async ({ load, changeRate, startSentence, rate }) => {
              const receive = (
                window as unknown as Window & {
                  __kafuoWhiteboardReceive: (value: unknown) => Promise<void>;
                }
              ).__kafuoWhiteboardReceive;
              await receive(load);
              await receive(changeRate);

              const points: Record<string, { start?: number; end?: number }> = {
                first: {},
                second: {},
              };
              const wallStart = performance.now();
              const mediaTime = () => (performance.now() - wallStart) * rate;
              const layer = document.querySelector('#layer')!;
              const observer = new MutationObserver(() => {
                for (const [id, point] of Object.entries(points)) {
                  const path = layer.querySelector<SVGPathElement>(`[data-id="${id}"] path`);
                  if (!path) continue;
                  const offset = path.getAttribute('stroke-dashoffset');
                  if (offset === null || Number(offset) < path.getTotalLength() + 2) {
                    point.start ??= mediaTime();
                  }
                  if (path.getAttribute('stroke-dasharray') === null) point.end ??= mediaTime();
                }
              });
              observer.observe(layer, { subtree: true, childList: true, attributes: true });
              const ticker = window.setInterval(() => {
                void receive({
                  channel: 'kafuo-whiteboard',
                  v: 1,
                  kind: 'clock',
                  episodeId: 'clock-fixture',
                  episodeTimeMs: mediaTime(),
                });
              }, 14);
              const timeout = AbortSignal.timeout(4_000);
              try {
                await Promise.race([
                  receive(startSentence),
                  new Promise<never>((_, reject) =>
                    timeout.addEventListener(
                      'abort',
                      () => {
                        reject(new Error('Whiteboard did not finish the timed sentence'));
                      },
                      { once: true },
                    ),
                  ),
                ]);
                return points;
              } finally {
                clearInterval(ticker);
                observer.disconnect();
              }
            },
            {
              load: whiteboardHostMessage('load', { episodes: [episode] }),
              changeRate: whiteboardHostMessage('rate', { rate }),
              startSentence: whiteboardHostMessage('sentence', {
                episodeId: episode.episodeId,
                sentenceId: 'sentence',
                episodeTimeMs: 0,
              }),
              rate,
            },
          );
          for (const [index, id] of ['first', 'second'].entries()) {
            const bounds = episode.timeline!.entries[index]!;
            expect(measured[id]?.start).toBeGreaterThanOrEqual(bounds.startMs);
            expect(measured[id]?.start).toBeLessThan(bounds.startMs + 60);
            expect(measured[id]?.end).toBeLessThanOrEqual(bounds.endMs);
            expect(measured[id]?.end).toBeGreaterThan(bounds.startMs);
          }
          expect(measured.second?.start).toBeLessThan(measured.first!.end!);
          expect(requests).toEqual([]);
        } finally {
          await browser.close();
        }
      },
      15_000,
    );
  }
});
