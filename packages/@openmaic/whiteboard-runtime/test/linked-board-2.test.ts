import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { linkedArabicItem } from '../src/ext/cues';
import { getRuntimeDocument } from '../scripts/build-document.mjs';

/** Saved lessons, their evidence and installed apps are bound to these bytes. */
const FIRST = {
  'short/still': 'f10d136629e23975446132de2c2694f151d91db65c6bc70acfced74d588cb585',
  'short/ink': '7cb5894506022728ddc3a5ef5c6b865f2b3fe825fc784c6ee3bfd8cf354b0890',
  'long/still': '3c4d7bdca4fe348a1427a5868c40e93bf6d4d3c5b9682badadb7cf1250e06f99',
  'long/ink': '201e9c3a67e952134cdb3256b9f664548fd5521bfd8ea4538301b9eb96f86376',
};

const cue = { sentenceId: 'work', text: 'هنا' };
const write = (id: string, text: string, y: number) =>
  ({ op: 'write', id, text, x: 800, y, size: 40, anchor: 'middle', cue }) as const;
const ops = [
  write('item', '(b) \\(m\\angle 1=90^\\circ\\)، و\\(m\\angle 2=90^\\circ\\)\n\\(1=2\\)', 100),
  write('formula', '(c) \\(m\\angle 1=m\\angle 2\\)', 260),
  write('latin', '(a) Both \\(1\\) and \\(3\\)', 340),
  write('prose', 'نكتب ١٨٠ درجة', 420),
  { op: 'equation', id: 'equation', latex: '90^\\circ+1', x: 800, y: 500, size: 40, cue } as const,
  { op: 'equation', id: 'result', latex: '=91^\\circ', x: 800, y: 600, size: 40, cue } as const,
  write('plain', '(a) أوجد القياس\nAB', 660),
  write('point', '(d) A أوجد \\(x\\)', 795),
];
const episode = {
  episodeId: 'second',
  program: {
    episodeId: 'second',
    title: 'Second linked board',
    lang: 'ar-SA',
    penGestures: true,
    guidedBoard: true,
    boardLinks: {
      v: 1,
      links: [
        {
          id: 'result',
          version: 1,
          sources: [{ target: { id: 'equation', math: '90^\\circ' }, versions: [1] }],
        },
      ],
    },
    steps: [{ id: 's', title: 'x', say: 'هنا', sentences: [{ id: 'work', text: 'هنا' }], ops }],
  },
  timeline: {
    entries: ops.map((_, opIndex) => ({
      kind: 'op',
      stepId: 's',
      opIndex,
      sentenceId: 'work',
      startMs: opIndex * 1000,
      endMs: opIndex * 1000 + 900,
    })),
  },
};

describe('the second linked board', () => {
  it('has its own documents and leaves the first ones byte-identical', () => {
    for (const [name, digest] of Object.entries(FIRST)) {
      const [long, ink] = [name.startsWith('long'), name.endsWith('/ink')];
      expect(getRuntimeDocument('linked-board', true, long, ink).sha256).toBe(digest);
      expect(getRuntimeDocument('linked-board-2', true, long, ink).sha256).not.toBe(digest);
    }
  }, 60_000);

  it('classifies a whole exercise consistently with and without math', () => {
    expect(linkedArabicItem('(a) AB أوجد القياس')).toBe(true);
    expect(linkedArabicItem('(a) AB أوجد \\(x\\)')).toBe(true);
    expect(linkedArabicItem('(b) \\(x\\) و\\(y\\)')).toBe(true);
    expect(linkedArabicItem('(2) \\(x\\)')).toBe(true);
    expect(linkedArabicItem('(c) Find \\(x\\)')).toBe(false);
    expect(linkedArabicItem('(c) ABC')).toBe(false);
    expect(linkedArabicItem('ABC')).toBe(false);
  });

  it.runIf(existsSync(chromium.executablePath()))(
    'reads a labelled Arabic item from the right, names a degree and keeps the pen off the words',
    async () => {
      const browser = await chromium.launch({ headless: true });
      try {
        const look = async (profile: 'linked-board' | 'linked-board-2', revised = false) => {
          const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          await page.setContent(getRuntimeDocument(profile, true, false, true).html);
          const seen = await page.evaluate(
            async (item) => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const runtime = (window as any).__wb;
              const mixed: string[] = [];
              if (
                (item as unknown as { program: { boardRevision?: number } }).program
                  .boardRevision === 2
              ) {
                const sample = (id: string, lang: string, revision?: 2) => ({
                  episodeId: id,
                  program: {
                    episodeId: id,
                    title: id,
                    lang,
                    penGestures: true,
                    guidedBoard: true,
                    ...(revision && { boardRevision: revision }),
                    steps: [
                      {
                        id: 'step',
                        title: 'Title',
                        say: 'هنا',
                        sentences: [{ id: 'work', text: 'هنا' }],
                        ops: [
                          {
                            op: 'write',
                            id,
                            text: '(a) A أوجد القياس',
                            x: 800,
                            y: 100,
                            size: 40,
                            cue: { sentenceId: 'work', text: 'هنا' },
                          },
                        ],
                      },
                    ],
                  },
                  timeline: {
                    entries: [
                      {
                        kind: 'op',
                        stepId: 'step',
                        opIndex: 0,
                        sentenceId: 'work',
                        startMs: 0,
                        endMs: 900,
                      },
                    ],
                  },
                });
                await runtime.loadEpisodes([
                  sample('older', 'ar-SA'),
                  sample('newer', 'ar-SA', 2),
                  sample('english', 'en', 2),
                ]);
                await runtime.seekTo('english', 'work', 950);
                for (const id of ['older', 'newer', 'english'])
                  mixed.push(
                    document
                      .querySelector('[data-id="' + id + '"] text')
                      ?.getAttribute('direction') ?? '',
                  );
              }
              await runtime.loadEpisodes([item]);
              const pen = document.querySelector('#pen')!;
              const pens: Record<string, string> = {};
              runtime.setPaused(false);
              runtime.syncClock('second', 0);
              void runtime.playSentence('second', 'work', false).catch(() => undefined);
              for (let now = 0; now < 4_950; now += 25) {
                runtime.syncClock('second', now);
                await new Promise((done) => requestAnimationFrame(done));
                const at = now % 1000;
                if (at >= 400 && at < 700)
                  pens[Math.floor(now / 1000)] = pen.getAttribute('transform') ?? '';
              }
              await runtime.seekTo('second', 'work', 7_950);
              const rows = [
                ...document.querySelectorAll<HTMLElement>('[data-wb-inline-direction]'),
              ];
              const spoken = await runtime.trace({
                requestId: 'r',
                episodeId: 'second',
                action: 'select',
                id: 'result',
                version: 1,
              });
              const plain = [...document.querySelectorAll('[data-id="plain"] text')].map((line) =>
                line.getAttribute('direction'),
              );
              return {
                pens,
                mixed,
                plain,
                spoken: JSON.stringify(spoken),
                rows: rows.map((row) => [...row.children].map((line) => (line as HTMLElement).dir)),
                math: rows.flatMap((row) =>
                  [...row.querySelectorAll<HTMLElement>('[data-wb-inline-kind=math]')].map(
                    (span) => span.dir + '/' + span.style.unicodeBidi,
                  ),
                ),
                label: rows.map((row) => {
                  const line = row.firstElementChild!;
                  const box = line.getBoundingClientRect();
                  const first = line.firstElementChild!.getBoundingClientRect();
                  return first.x + first.width / 2 > box.x + box.width / 2 ? 'right' : 'left';
                }),
              };
            },
            (revised
              ? { ...episode, program: { ...episode.program, boardRevision: 2 } }
              : episode) as never,
          );
          expect(errors).toEqual([]);
          await page.close();
          return seen;
        };
        const first = await look('linked-board');
        const legacy = await look('linked-board-2');
        expect(legacy.rows).toEqual(first.rows);
        expect(legacy.plain).toEqual(first.plain);
        expect(legacy.spoken).toEqual(first.spoken);
        const second = await look('linked-board-2', true);
        expect(second.mixed).toEqual(['ltr', 'rtl', 'ltr']);
        expect(second.plain).toEqual(['rtl', 'rtl']);
        expect(first.plain).toEqual(['ltr', 'ltr']);
        expect(second.rows).toEqual([['rtl', 'rtl'], ['rtl'], ['ltr'], ['rtl']]);
        expect(second.label).toEqual(['right', 'right', 'left', 'right']);
        expect(new Set(second.math)).toEqual(new Set(['ltr/isolate']));
        expect(second.spoken).toContain('90°');
        expect(second.spoken).not.toContain('∘');
        expect(first.rows[1]).toEqual(['ltr']);
        // The item, the formula item, the Latin item, Arabic prose, an equation.
        const mirrored = (seen: typeof second) =>
          Object.values(seen.pens).map((value) => /scale\(-/.test(value));
        expect(mirrored(second)).toEqual([true, true, false, true, false]);
        expect(mirrored(first)).toEqual([false, false, false, false, false]);
        expect(mirrored(legacy)).toEqual(mirrored(first));
      } finally {
        await browser.close();
      }
    },
    60_000,
  );
});
