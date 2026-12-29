import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { frameWebBoard } from '@/components/scene-renderers/WhiteboardRuntimeHost';
import { withActiveEvidence } from '@/lib/whiteboard/whiteboard-active-evidence';
import { observeVerifiedWhiteboardDocument } from '@/lib/whiteboard/whiteboard-sentence-observation';
import { getRuntimeDocument } from '@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs';

describe('active evidence in a verified player', () => {
  it('leaves unsupported and ambiguous documents untouched', () => {
    const anchor = '  attachWhiteboardBridge(window, window.__wb);';
    for (const html of ['<html/>', anchor + anchor]) expect(withActiveEvidence(html)).toBe(html);
  });

  it.runIf(existsSync(chromium.executablePath()))(
    'shows only revealed sources outside the board and relinquishes holds and manual views',
    async () => {
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const html = getRuntimeDocument('linked-board', true, true, true).html;
        await page.setContent(
          observeVerifiedWhiteboardDocument(frameWebBoard(withActiveEvidence(html), true)),
        );
        const result = await page.evaluate(async () => {
          type Runtime = {
            loadEpisodes(episodes: unknown[]): Promise<void>;
            setCameraCueListener(fn: () => void, limit: number): void;
            setPaused(flag: boolean): void;
            setView(top: number, height: number): void;
            seekTo(episode: string, sentence: string, ms: number): Promise<void>;
            cancelPlayback(): void;
            getState(): { objects: unknown[] };
          };
          const wb = (window as unknown as { __wb: Runtime }).__wb;
          const render = () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            );
          const copies = () =>
            [...document.querySelectorAll('[data-evidence]')].map((el) =>
              el.getAttribute('data-evidence'),
            );
          const cue = { sentenceId: 's', text: 'هنا' };
          const ops = [
            { op: 'write', id: 'given', x: 300, y: 80, text: 'المعطى', cue },
            { op: 'equation', id: 'other', x: 400, y: 180, latex: 'b=4', cue },
            { op: 'equation', id: 'line', x: 800, y: 1250, latex: 'a=3', cue },
            { op: 'refer', ids: ['given', 'other'], cue },
            { op: 'write', id: 'work', x: 900, y: 1380, text: 'work', cue },
            { op: 'write', id: 'next', x: 700, y: 1520, text: 'next', cue },
          ];
          const episode = {
            episodeId: 'test',
            program: {
              episodeId: 'test',
              title: 'Test',
              lang: 'ar-SA',
              penGestures: true,
              guidedBoard: true,
              boardView: {
                v: 1,
                width: 1600,
                height: 900,
                tops: [0, 900],
                tones: [],
                bottom: 1800,
              },
              boardLinks: {
                v: 1,
                links: [
                  { id: 'line', version: 1, sources: [{ target: { id: 'given' }, versions: [1] }] },
                ],
              },
              steps: [
                {
                  id: 'one',
                  title: 'test',
                  say: 'هنا',
                  sentences: [{ id: 's', text: 'هنا' }],
                  ops,
                },
              ],
            },
            timeline: {
              entries: ops.map((_, opIndex) => ({
                kind: 'op',
                stepId: 'one',
                sentenceId: 's',
                opIndex,
                startMs: opIndex * 1000,
                endMs: opIndex * 1000 + 800,
              })),
            },
          };
          await wb.loadEpisodes([episode]);
          wb.setCameraCueListener(() => {}, 128);
          const seek = async (time: number) => {
            await wb.seekTo('test', 's', time);
            wb.setView(900, 900);
            await render();
            return copies();
          };
          const before = await seek(1850);
          const active = await seek(2850);
          const snapshot = JSON.stringify(wb.getState().objects);
          const clone = document.querySelector('[data-evidence]');
          const visible = clone?.textContent?.includes('المعطى');
          const interactive = clone && getComputedStyle(clone).pointerEvents;
          const duplicates = document.querySelectorAll(
            '[data-evidence] [data-id], #board [data-evidence]',
          ).length;
          wb.setPaused(true);
          const held = copies();
          wb.setView(0, 900);
          wb.setPaused(false);
          await render();
          const scrolled = copies();
          // Resuming starts the clock again. Neither pausing nor resuming edits the original ink.
          const unchanged = snapshot === JSON.stringify(wb.getState().objects);
          const grouped = await seek(4850);
          const next = await seek(5850);
          await seek(2850);
          const laser = document.getElementById('native-laser')!;
          laser.removeAttribute('visibility');
          await render();
          const pointing = copies();
          laser.setAttribute('visibility', 'hidden');
          const full = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          full.setAttribute('y', '900');
          full.setAttribute('width', '1600');
          full.setAttribute('height', '900');
          document.getElementById('layer')!.append(full);
          await render();
          const crowded = copies();
          full.remove();
          const prompt = 'أي علاقة نستخدم؟';
          const start = {
            id: 'start',
            title: 'Do not display',
            say: prompt,
            sentences: [{ id: 'ask', text: prompt + ' لنتأكد بعد المحاولة.' }],
            ops: [],
          };
          const activity = {
            ...episode,
            program: { ...episode.program, steps: [start, ...episode.program.steps] },
          };
          await wb.loadEpisodes([activity]);
          wb.setCameraCueListener(() => {}, 128);
          await wb.seekTo('test', 'ask', 0);
          await render();
          const caption = () =>
            document.querySelector('[data-board-question]')?.textContent ?? null;
          const question = caption();
          wb.setPaused(true);
          await render();
          const heldQuestion = caption();
          // A seek or a resize at the stop builds the board again and leaves it paused.
          wb.setPaused(false);
          await wb.seekTo('test', 'ask', 0);
          wb.setPaused(true);
          await render();
          const rebuiltQuestion = caption();
          wb.setPaused(false);
          await seek(1850);
          const clearedQuestion = !caption();
          wb.cancelPlayback();
          await render();
          return {
            before,
            active,
            visible,
            interactive,
            duplicates,
            held,
            scrolled,
            unchanged,
            grouped,
            next,
            pointing,
            crowded,
            question,
            heldQuestion,
            rebuiltQuestion,
            clearedQuestion,
            ended: copies(),
          };
        });
        expect(errors).toEqual([]);
        expect(result).toEqual({
          before: [],
          active: ['given'],
          visible: true,
          interactive: 'none',
          duplicates: 0,
          held: [],
          scrolled: [],
          unchanged: true,
          grouped: ['given', 'other'],
          next: [],
          pointing: [],
          crowded: [],
          question: null,
          heldQuestion: null,
          rebuiltQuestion: null,
          clearedQuestion: true,
          ended: [],
        });
      } finally {
        await browser.close();
      }
    },
  );
});

describe.runIf(existsSync(chromium.executablePath()))('measured evidence during writing', () => {
  it.each(['restated', 'unrelated', 'changed', 'diagram', 'protected'])(
    'keeps exact provenance, working ink and trace coordinates (%s)',
    async (mode) => {
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 456, height: 552 } });
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.setContent(
          frameWebBoard(
            withActiveEvidence(getRuntimeDocument('linked-board', true, true, true).html),
            true,
          ),
        );
        const report = await page.evaluate(async (mode) => {
          type Player = {
            setRasterResolver(fn: () => unknown): void;
            loadEpisodes(list: unknown[]): Promise<void>;
            setCameraCueListener(fn: () => void, n: number): void;
            seekTo(id: string, sentence: string, ms: number): Promise<void>;
            setView(top: number, height: number): void;
            setPaused(flag: boolean): void;
            trace(request: object): { items: { id: string }[]; selection?: { id: string } };
          };
          const wb = (window as unknown as { __wb: Player }).__wb;
          const diagram = mode === 'diagram' || mode === 'protected';
          const cue = { sentenceId: 's', text: 'هنا' };
          const source = (id: string) => ({ target: { id }, versions: [1] });
          const ops = [
            diagram
              ? { op: 'image', src: 'picture', id: 'source', x: 40, y: 80, w: 660, h: 540, cue }
              : {
                  op: 'write',
                  id: 'source',
                  x: 380,
                  y: 100,
                  text: 'المعطيات: \\(a=32\\).',
                  anchor: 'middle',
                  cue,
                },
            ...[0, 1, 2, 3, 4, 5, 6].map((i) => ({
              op: 'write',
              id: 'item' + i,
              x: 380,
              y: 960 + i * 103,
              anchor: 'middle',
              text:
                i === 5 && !diagram
                  ? mode === 'changed'
                    ? '\\(a=23\\)'
                    : '\\(a=32\\)'
                  : 'Measured row',
              cue,
            })),
            { op: 'equation', id: 'answer', x: 200, y: 1710, latex: 'a+4=36', cue },
          ];
          const links = [
            ...(!diagram && mode !== 'unrelated'
              ? [{ id: 'item5', version: 1, sources: [source('source')] }]
              : []),
            {
              id: 'answer',
              version: 1,
              sources: [source('source'), source(mode === 'protected' ? 'item0' : 'item6')],
            },
          ];
          wb.setRasterResolver(() => ({
            mime: 'image/png',
            bytes: Uint8Array.from(
              atob(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ97/xHwAEHQJGOJWcdgAAAABJRU5ErkJggg==',
              ),
              (s) => s.charCodeAt(0),
            ),
          }));
          await wb.loadEpisodes([
            {
              episodeId: 'e',
              program: {
                episodeId: 'e',
                lang: 'ar-SA',
                title: 'Test',
                guidedBoard: true,
                penGestures: true,
                boardLinks: { v: 1, links },
                boardView: {
                  v: 1,
                  width: 760,
                  height: 920,
                  tops: [0, 920],
                  tones: [],
                  bottom: 1840,
                },
                steps: [
                  {
                    id: 'one',
                    title: 'test',
                    say: 'هنا',
                    sentences: [{ id: 's', text: 'هنا' }],
                    ops,
                  },
                ],
              },
              timeline: {
                entries: ops.map((_, opIndex) => ({
                  kind: 'op',
                  opIndex,
                  stepId: 'one',
                  sentenceId: 's',
                  startMs: opIndex * 1000,
                  endMs: opIndex * 1000 + 900,
                })),
              },
            },
          ]);
          wb.setCameraCueListener(() => {}, 128);
          const frame = () =>
            new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
          const capture = async (ms: number) => {
            await wb.seekTo('e', 's', ms);
            wb.setView(920, 920);
            await frame();
            const work = document.querySelector('[data-id="answer"]')!.getBoundingClientRect();
            const prior = document.querySelector('[data-id="item6"]')!.getBoundingClientRect();
            const copy = document
              .querySelector('[data-evidence="source"]')
              ?.getBoundingClientRect();
            return {
              y: work.y,
              prior: prior.y,
              copy: copy?.top ?? null,
              bottom: copy?.bottom ?? null,
              end: work.bottom,
              x: work.x,
            };
          };
          const during = await capture(8350);
          const after = await capture(8950);
          if (mode === 'diagram') {
            const listed = wb.trace({ action: 'list' }).items;
            const drag = wb.trace({
              action: 'pan',
              x: 380,
              y: 920 + (after.copy! + 5) / 0.6,
              dx: 40,
            });
            if (!listed.some((item) => item.id === 'answer') || drag.items.length)
              throw new Error('Temporary picture changed trace targets');
            const row = document.querySelector('[data-id="answer"]')!;
            if (row.getBoundingClientRect().y !== after.y)
              throw new Error('Listing or dragging on the picture moved the board');
          }
          const stripHit =
            mode === 'diagram' &&
            wb.trace({
              action: 'at',
              x: 380,
              y: 920 + (after.copy! + 5) / 0.6,
              reach: 200,
            }).selection;
          const hit = wb.trace({
            action: 'at',
            x: (after.x + 6) / 0.6,
            y: 920 + (after.y + 6) / 0.6,
            reach: 12,
          }).selection?.id;
          wb.setPaused(true);
          const restored = document.querySelector('[data-id="answer"]')!.getBoundingClientRect().y;
          return {
            during,
            after,
            hit,
            stripHit,
            restored,
            clean: !document.querySelector('[data-evidence]'),
          };
        }, mode);
        expect(errors).toEqual([]);
        expect(report.clean).toBe(true);
        expect(report.stripHit).toBeFalsy();
        expect(report.hit).toBe('answer');
        for (const sample of [report.during, report.after]) {
          expect(sample.prior).toBeGreaterThan(0);
          if (mode === 'restated' || mode === 'protected') expect(sample.copy).toBeNull();
          else expect(sample.copy).not.toBeNull();
          if (mode === 'diagram') {
            expect(sample.copy!).toBeGreaterThan(sample.end);
            expect(sample.bottom!).toBeLessThan(552);
            expect(report.restored).toBeGreaterThan(sample.y + 100);
          }
        }
        expect(report.during.copy).toEqual(report.after.copy);
      } finally {
        await browser.close();
      }
    },
  );
});

describe.runIf(existsSync(chromium.executablePath()))('linked diagram beside a proof', () => {
  it.each([760, 1600])('reserves the active row and maps taps back at width %i', async (width) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      await page.setContent(
        frameWebBoard(
          withActiveEvidence(getRuntimeDocument('linked-board', true, true, true).html),
          true,
        ),
      );
      const result = await page.evaluate(async (width) => {
        type Player = {
          setRasterResolver(fn: () => unknown): void;
          loadEpisodes(episodes: unknown[]): Promise<void>;
          setCameraCueListener(fn: () => void, n: number): void;
          seekTo(id: string, sentence: string, ms: number): Promise<void>;
          setView(top: number, height: number): void;
          setPaused(flag: boolean): void;
          trace(request: object): { items: unknown[]; selection?: { id: string } };
        };
        const wb = (window as unknown as { __wb: Player }).__wb;
        const cue = { sentenceId: 's', text: 'هنا' };
        const wide = width === 1600;
        const left = wide ? 340 : 28;
        const w = width - 2 * left;
        const ops = [
          { op: 'image', id: 'figure', src: 'f', x: 45, y: 40, w: 594, h: 540, cue },
          { op: 'rect', id: 'grid', x: left, y: 964, w, h: 672, width: 2, cue },
          { op: 'write', id: 'known', text: 'المعطى', x: width / 2, y: 985, anchor: 'middle', cue },
          {
            op: 'write',
            id: 'work',
            text: 'النتيجة',
            x: width / 2,
            y: 1178,
            anchor: 'middle',
            cue,
          },
          {
            op: 'write',
            id: 'last',
            text: 'الخاتمة',
            x: width / 2,
            y: 1560,
            anchor: 'middle',
            cue,
          },
        ];
        const follow = ['clue', 'explain', 'recap', 'second', 'unrelated'];
        ops.push(
          ...follow.map((id, i) => ({
            op: 'write',
            id,
            groupId: i === 4 ? 'other' : 'solution',
            text: id,
            x: width / 2,
            y: 1870 + i * 74,
            anchor: 'middle',
            cue,
          })),
        );
        const cells = ['known', 'work', 'last'].map((id, i) => ({
          id,
          row: [0, 2, 6][i],
          column: 0,
        }));
        const grid = {
          id: 'grid',
          lines: [],
          cells,
          columns: [{ left, top: 964, width: w }],
          rowHeight: 96,
        };
        const links = ['work', 'last'].map((id) => ({
          id,
          version: 1,
          sources: [{ target: { id: 'figure' }, versions: [1] }],
        }));
        links.push(
          ...follow.map((id, i) => ({
            id,
            version: 1,
            sources: [
              {
                target: { id: ['figure', 'clue', 'explain', 'figure', 'second'][i]! },
                versions: [1],
              },
            ],
          })),
        );
        const extra = [
          { op: 'equation', id: 'result', groupId: 'solution', x: 50, y: 1940, latex: 'x=4', cue },
          { op: 'write', id: 'reason', groupId: 'solution', x: 120, y: 2020, text: 'reason', cue },
          { op: 'write', id: 'other', groupId: 'other', x: 120, y: 2100, text: 'unrelated', cue },
        ];
        for (const [i, item] of extra.entries())
          links.push({
            id: item.id,
            version: 1,
            sources: [{ target: { id: ['figure', 'result', 'reason'][i]! }, versions: [1] }],
          });
        const allOps = [...ops, ...extra];
        const program = {
          episodeId: 'e',
          lang: 'ar-SA',
          title: 'Proof',
          guidedBoard: true,
          penGestures: true,
          boardLinks: { v: 1, links },
          boardView: {
            v: 1,
            width,
            height: 920,
            tops: [0, 920, 1840],
            tones: [],
            bottom: 2760,
            tables: [grid],
          },
          steps: [
            {
              id: 'one',
              title: 'Proof',
              say: 'هنا',
              sentences: [{ id: 's', text: 'هنا' }],
              ops: allOps,
            },
          ],
        };
        const entries = allOps.map((_, opIndex) => ({
          kind: 'op',
          stepId: 'one',
          sentenceId: 's',
          opIndex,
          startMs: opIndex * 1000,
          endMs: opIndex * 1000 + 900,
        }));
        wb.setRasterResolver(() => ({
          mime: 'image/png',
          bytes: Uint8Array.from(
            atob(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ97/xHwAEHQJGOJWcdgAAAABJRU5ErkJggg==',
            ),
            (s) => s.charCodeAt(0),
          ),
        }));
        await wb.loadEpisodes([{ episodeId: 'e', program, timeline: { entries } }]);
        wb.setCameraCueListener(() => {}, 128);
        const show = async (ms: number) => {
          await wb.seekTo('e', 's', ms);
          wb.setView(ms >= 5000 ? 1840 : 920, 920);
          await new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r())),
          );
        };
        const rect = (id: string) =>
          document.querySelector('[data-id="' + id + '"]')!.getBoundingClientRect();
        // An explicit link to the previous write may keep its picture for one
        // explanation, never a second hop or a different group.
        const carried = [];
        for (const ms of [6950, 7950, 9950, 11950, 12950]) {
          await show(ms);
          carried.push(!!document.querySelector('[data-evidence="figure"]'));
        }
        await show(4950);
        const fits = !!document.querySelector('[data-evidence]');
        await show(3950);
        const picture = document.querySelector('[data-evidence="figure"]')!.getBoundingClientRect();
        const work = rect('work'),
          known = rect('known');
        const safe = wide ? picture.right < known.left : picture.bottom < known.top;
        const drag = wb.trace({ action: 'pan', x: picture.x + 10, y: picture.y + 930, dx: 30 })
          .items.length;
        const hit = wb.trace({ action: 'at', x: work.x + 6, y: work.y + 926, reach: 12 }).selection
          ?.id;
        wb.setPaused(true);
        const clean =
          !document.querySelector('[data-evidence]') &&
          rect('grid').left === left &&
          rect('grid').top === 44;
        return {
          carried,
          safe,
          drag,
          hit,
          clean,
          fits,
          visible: work.right <= width && work.bottom < 920,
        };
      }, width);
      expect(result).toEqual({
        carried: [true, false, false, true, false],
        safe: true,
        drag: 0,
        hit: 'work',
        clean: true,
        fits: width === 1600,
        visible: true,
      });
    } finally {
      await browser.close();
    }
  });
});

describe.runIf(existsSync(chromium.executablePath()))('completed equation windows', () => {
  it('uses explicit math spaces only after reveal and restores the scrolling original on pause', async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 456, height: 552 } });
      await page.setContent(
        frameWebBoard(
          withActiveEvidence(getRuntimeDocument('linked-board', true, true, true).html),
          true,
        ),
      );
      const result = await page.evaluate(async () => {
        const wb = (
          window as unknown as {
            __wb: {
              loadEpisodes(list: unknown[]): Promise<void>;
              setCameraCueListener(fn: () => void, n: number): void;
              seekTo(id: string, s: string, ms: number): Promise<void>;
              setView(top: number, h: number): void;
              setPaused(flag: boolean): void;
            };
          }
        ).__wb;
        const cue = { sentenceId: 's', text: 'هنا' };
        const eq = {
          op: 'equation',
          id: 'measure',
          x: 28,
          y: 100,
          anchor: 'start',
          size: 31,
          latex: String.raw`m\angle 1=45^\circ,\quad m\angle 2=28^\circ,\quad m\angle 3=62^\circ,\quad m\angle 4=45^\circ`,
          cue,
        };
        await wb.loadEpisodes([
          {
            episodeId: 'e',
            program: {
              episodeId: 'e',
              title: 'Window',
              lang: 'ar-SA',
              guidedBoard: true,
              penGestures: true,
              boardLinks: { v: 1, links: [] },
              boardView: {
                v: 1,
                width: 760,
                height: 920,
                tops: [0],
                tones: [],
                bottom: 920,
                windows: [{ id: eq.id, version: 1, left: 28, width: 704 }],
              },
              steps: [
                {
                  id: 'step',
                  title: 'Step',
                  say: 'هنا',
                  sentences: [{ id: 's', text: 'هنا' }],
                  ops: [eq],
                },
              ],
            },
            timeline: {
              entries: [
                {
                  kind: 'op',
                  stepId: 'step',
                  opIndex: 0,
                  sentenceId: 's',
                  startMs: 0,
                  endMs: 2000,
                },
              ],
            },
          },
        ]);
        wb.setCameraCueListener(() => {}, 128);
        const show = async (ms: number) => {
          await wb.seekTo('e', 's', ms);
          wb.setView(0, 920);
          await new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r())),
          );
          return document.querySelector('[data-fit="measure"] math');
        };
        const early = !!(await show(600));
        const full = await show(2300);
        const original = document.querySelector('[data-id="measure"]')!;
        const b = full?.getBoundingClientRect();
        const visible =
          !!b && b.left >= 0 && b.right <= innerWidth && getComputedStyle(original).opacity === '0';
        const unchanged = original.querySelectorAll('mspace[width="1em"]').length;
        wb.setPaused(true);
        return {
          early,
          visible,
          unchanged,
          restored:
            !document.querySelector('[data-fit]') && getComputedStyle(original).opacity === '1',
        };
      });
      expect(result).toEqual({ early: false, visible: true, unchanged: 3, restored: true });
    } finally {
      await browser.close();
    }
  });
});
