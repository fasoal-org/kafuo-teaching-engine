import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { expect, it, vi } from 'vitest';
import {
  generateClassroomWhiteboardEpisode,
  type ClassroomWhiteboardWriterOptions,
} from '@/lib/server/classroom-generation';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import {
  checkMeasuredEpisode,
  layoutEpisode,
} from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import { whiteboardRuntimeDocumentForScenes } from '@/lib/server/teaching-package/whiteboard-episode/runtime-profile';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import { boardSchema } from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import {
  whiteboardHostMessage,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
const title = 'مساحة المربّع';
const episodeId = 'compare';
const ref = 'squares';
const next = { relation: 'next', target: null };
const heading = (id: string, text: string, place: unknown) => ({
  op: 'write',
  id,
  text,
  role: 'title',
  place,
  color: null,
  underline: null,
});
const reveal = (row: number, text: string) => ({
  op: 'cell',
  target: 'values',
  row,
  column: 1,
  text,
});
const sentences = [
  ['نقارن بين طول الضلع والمساحة.', heading('right', 'جدول القيم', next)],
  [
    'نكتب المعطيات في الجدول.',
    {
      op: 'table',
      id: 'values',
      rows: [
        ['طول الضلع', 'المساحة'],
        ['2', ''],
        ['3', ''],
      ],
      color: null,
      place: { relation: 'below', target: 'right' },
    },
  ],
  ['نرسم المربّعين.', heading('left', 'التمثيل بالرسم', { relation: 'column', target: 'right' })],
  [
    'نعدّ الوحدات المربّعة.',
    {
      op: 'image',
      id: 'diagram',
      src: ref,
      alt: 'مربّعان مقسّمان إلى وحدات',
      crop: null,
      place: { relation: 'below', target: 'left' },
    },
  ],
  ['مساحة المربّع الأول أربع وحدات مربّعة.', reveal(1, '4')],
  ['مساحة المربّع الثاني تسع وحدات مربّعة.', reveal(2, '9')],
] as const;
const response = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    episodeId,
    title,
    lang: 'ar-SA',
    steps: [
      {
        id: 'compare-step',
        title,
        sentences: sentences.map(([text, op], i) => ({
          id: 's' + i,
          parts: [{ text, ops: [op] }],
        })),
      },
    ],
  },
};

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'plays a math-board-9 comparison with stable RTL cells, an approved image and no early answers',
  async () => {
    const options: ClassroomWhiteboardWriterOptions = {
      episodeId,
      language: 'ar-SA',
      digitStyle: 'western',
      subjectCode: 'MATH',
      registerPolicy: resolveSpeechRegisterPolicy({
        language: 'ar',
        subjectCode: 'MATH',
        teachingModelVersion: 'g5.v16',
      }),
      whiteboardInstructionProfile: 'math-board-9',
      approvedSourceAssets: [{ ref, width: 600, height: 300 }],
      sectionAssets: new Map([['fig', ref]]),
      resolvedSkills: [
        {
          ...primary,
          definition: readFileSync(
            'skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
            'utf8',
          ),
        },
      ],
      flowContext: {
        teachingModelKey: 'g5',
        teachingModelVersion: 'g5.v16',
        stageKey: 'outcome_visual_explanations',
        flowIndex: 1,
        instructions: readFileSync('tests/fixtures/whiteboard-writer/g5-v16-math.txt', 'utf8'),
      },
    };
    const writer = vi.fn<Parameters<typeof generateClassroomWhiteboardEpisode>[1]>(
      async (_, system, user, format) => {
        expect(format).toBe('episode_placed_blocks');
        expect(system).toContain('previously blank cell');
        expect(user).toBe('اشرح لطلابك على السبورة المحتوى التالي من الكتاب المدرسي.');
        expect(boardSchema('episode_placed_blocks').safeParse(response).success).toBe(true);
        return JSON.stringify(response);
      },
    );
    const { content } = await generateClassroomWhiteboardEpisode(
      {
        id: episodeId,
        title,
        order: 1,
        type: 'whiteboard-episode',
        description: title,
        keyPoints: [title],
        teachingRole: 'explanation',
        sourceContentUnitIds: ['unit'],
        sourceFigureIds: ['fig'],
        teachingSkills: { classification: 'instructional', primary },
      },
      writer,
      options,
    );
    expect(writer).toHaveBeenCalledTimes(1);
    const saved = await layoutEpisode(content, [], false, 'initial');
    expect((await checkMeasuredEpisode(saved, [])).findings).toEqual([]);
    const { program } = saved;
    const step = program.steps[0]!;
    expect(step.sentences.map((s) => s.text)).toEqual(sentences.map(([text]) => text));
    const timing = episodeSentenceTimeMap(saved, [
      {
        durationMs: sentences.length * 2000,
        segments: step.sentences.map(({ id }, i) => ({
          startMs: i * 2000,
          endMs: i * 2000 + 2000,
          sentenceIds: [id],
        })),
      },
    ])!;
    const { timeline } = buildWhiteboardEpisodeTimeline(saved, timing);
    expect(step.ops.some((op) => 'place' in op || 'role' in op)).toBe(false);
    for (const [text, index] of [
      ['4', 4],
      ['9', 5],
    ] as const) {
      const at = step.ops.findIndex((op) => op.op === 'write' && op.text === text);
      expect(timeline.entries[at]).toMatchObject({
        sentenceId: 's' + index,
        startMs: 2000 * index,
      });
    }
    const { html } = await whiteboardRuntimeDocumentForScenes([
      {
        id: episodeId,
        stageId: 'test',
        order: 1,
        title,
        type: 'whiteboard-episode',
        content: saved,
      },
    ]);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      await page.route('**/*', (route) => route.abort());
      await page.setContent(html);
      // A local, synthetic 2:1 raster exercises the same delivery path as a book image.
      const base64 = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 600;
        canvas.height = 300;
        const ctx = canvas.getContext('2d')!;
        for (const [n, x, y, c] of [
          [2, 382, 88, '#2378be'],
          [3, 40, 57, '#19816e'],
        ] as const) {
          ctx.fillStyle = c;
          for (let i = 0; i < n; i++)
            for (let j = 0; j < n; j++) ctx.fillRect(x + 64 * i, y + 64 * j, 60, 60);
        }
        return canvas.toDataURL().split(',')[1]!;
      });
      const sha256 = createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
      const send = (message: WhiteboardHostMessage) =>
        page.evaluate(async (m) => {
          const host = window as unknown as {
            __kafuoWhiteboardReceive: (m: WhiteboardHostMessage) => Promise<void>;
            KafuoWhiteboard: { postMessage: (s: string) => void };
          };
          host.KafuoWhiteboard = {
            postMessage: (s) => {
              if (JSON.parse(s).kind === 'error') throw Error(s);
            },
          };
          await host.__kafuoWhiteboardReceive(m);
        }, message);
      await send(
        whiteboardHostMessage('load', {
          episodes: [
            { episodeId, program, timeline, rasters: [{ ref, mime: 'image/png', base64, sha256 }] },
          ],
        }),
      );
      await send(whiteboardHostMessage('motion', { reduced: true }));
      const box = async (id: string) =>
        (await page
          .locator('[data-id="' + id + '"]')
          .first()
          .boundingBox())!;
      let grid;
      for (const [i, s] of step.sentences.entries()) {
        await send(
          whiteboardHostMessage('sentence', {
            episodeId,
            sentenceId: s.id,
            episodeTimeMs: 2000 * i,
          }),
        );
        if (i < 3) continue;
        const cells = await page.locator('#layer text').allTextContents();
        expect(cells.includes('4')).toBe(i >= 4);
        expect(cells.includes('9')).toBe(i >= 5);
        grid ??= await box('values');
        expect(await box('values')).toEqual(grid);
        const image = await box('diagram');
        expect(image.x + image.width).toBeLessThan(grid.x);
        expect(image.width / image.height).toBeCloseTo(2, 1);
        const lengths = await box('values_cell_0_0');
        const areas = await box('values_cell_0_1');
        expect(lengths.x).toBeGreaterThan(areas.x + areas.width);
        if (process.env.WHITEBOARD_PREVIEW_DIR)
          await page.screenshot({
            path: process.env.WHITEBOARD_PREVIEW_DIR + '/step-' + i + '.png',
          });
      }
    } finally {
      await browser.close();
    }
  },
  30000,
);
