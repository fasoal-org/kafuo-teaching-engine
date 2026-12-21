import { readFileSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';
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
const next = { relation: 'next', target: null };
const reveal = (target: string) => ({ op: 'reveal', target });
const figure = (
  id: string,
  spec: unknown,
  place = next as { relation: string; target: string | null },
) => ({ op: 'figure', id, spec, place });
type Sentence = readonly [text: string, ...ops: unknown[]];

async function playFigures(
  episodeId: string,
  title: string,
  sentences: readonly Sentence[],
  inspect: (page: Page, frame: number) => Promise<void>,
  pen = false,
) {
  const response = {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId,
      title,
      lang: 'ar-SA',
      steps: [
        {
          id: 'teaching-step',
          title,
          sentences: sentences.map(([text, ...ops], i) => ({
            id: 's' + i,
            parts: [{ text, ops }],
          })),
        },
      ],
    },
  };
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
    whiteboardInstructionProfile: pen ? 'math-board-11' : 'math-board-10',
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
      if (pen) {
        expect(system).toContain('Target a specific part only by its approved region.');
        expect(system).not.toContain('Point to the whole image');
        expect(system).not.toContain('use `spotlight`');
      }
      const expected = pen
        ? 'episode_placed_blocks_figures_marks'
        : 'episode_placed_blocks_figures';
      expect(format).toBe(expected);
      expect(user).toBe('اشرح لطلابك على السبورة المحتوى التالي من الكتاب المدرسي.');
      expect(boardSchema(expected).safeParse(response).success).toBe(true);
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
  expect(step.ops.some((op) => 'place' in op || 'spec' in op)).toBe(false);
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
      whiteboardHostMessage('load', { episodes: [{ episodeId, program, timeline, rasters: [] }] }),
    );
    await send(whiteboardHostMessage('motion', { reduced: true }));
    for (const [i, s] of step.sentences.entries()) {
      if (pen)
        await send(
          whiteboardHostMessage('seek', {
            episodeId,
            sentenceId: s.id,
            episodeTimeMs: (i + 1) * 2000,
          }),
        );
      else
        await send(
          whiteboardHostMessage('sentence', {
            episodeId,
            sentenceId: s.id,
            episodeTimeMs: i * 2000,
          }),
        );
      await inspect(page, i);
      if (process.env.WHITEBOARD_PREVIEW_DIR) {
        await page.screenshot({
          path: process.env.WHITEBOARD_PREVIEW_DIR + '/' + episodeId + '-step-' + i + '.png',
        });
      }
    }
  } finally {
    await browser.close();
  }
}

const first = (page: Page, target: string) =>
  page.locator('#layer [data-id="wbfig_' + target + '"]').first();
const parts = (page: Page, target: string) =>
  page.locator('#layer [data-id^="wbfig_' + target + '."]');

const axisRange = { min: -4, max: 4, step: 2 };
for (const [id, part, style, spec] of [
  [
    'circuit',
    'component_L',
    'circle',
    {
      kind: 'series_circuit',
      components: [
        { type: 'battery', id: 'B', label: 'بطارية' },
        { type: 'switch_closed', id: 'S', label: 'مفتاح مغلق' },
        { type: 'lamp', id: 'L', label: 'مصباح' },
      ],
    },
  ],
  [
    'graph',
    'curve-1',
    'trace',
    {
      kind: 'cartesian',
      x: axisRange,
      y: axisRange,
      xLabel: 'x',
      yLabel: 'y',
      points: [],
      curves: [{ kind: 'linear', m: 1, b: 0, label: null }],
      vectors: [],
    },
  ],
  [
    'triangle',
    'AB',
    'trace',
    {
      kind: 'right_triangle',
      vertices: ['A', 'B', 'C'],
      rightAngle: 'A',
      lengths: { AB: 4, AC: 3 },
    },
  ],
] as const) {
  it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
    'keeps persistent ink attached to the moving ' + id,
    async () => {
      const target = {
        id: 'drawing.' + part,
        math: null,
        text: null,
        row: null,
        column: null,
        occurrence: null,
        region: null,
      };
      const sentences: Sentence[] = [
        ['نرسم الشكل.', figure('drawing', spec), reveal('drawing')],
        ['تأمّلوا الشكل.'],
        [
          'نلاحظ هذا الجزء.',
          { op: 'mark', id: 'emphasis', target, style, persistence: 'persistent' },
        ],
        [
          'نحرّك الشكل.',
          { op: 'transform', target: 'drawing', kind: 'geometric', dx: -120, dy: 100 },
        ],
        ['نمسح العلامة.', { op: 'erase', ids: ['emphasis'] }],
      ];
      let original: number[] = [];
      await playFigures(
        'ink-' + id,
        'إشارات القلم',
        sentences,
        async (page, frame) => {
          const mark = page.locator('[data-semantic-mark="emphasis"]');
          if (frame < 2 || frame === 4) {
            expect(await mark.count()).toBe(0);
            return;
          }
          const ink = await mark.boundingBox(),
            object = await first(page, target.id).boundingBox();
          expect(ink).not.toBeNull();
          expect(object).not.toBeNull();
          const pos = [ink!.x, ink!.y, object!.x, object!.y];
          if (frame === 2) {
            original = pos;
            return;
          }
          expect(pos[0]! - original[0]!).toBeLessThan(-1);
          for (const i of [0, 1])
            expect(pos[i]! - original[i]!).toBeCloseTo(pos[i + 2]! - original[i + 2]!, 1);
        },
        true,
      );
    },
    30000,
  );
}

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'moves a circuit including its Arabic labels, then recolors just the lamp and erases the group',
  async () => {
    const sentences: Sentence[] = [
      [
        'نرسم الدائرة الكهربائية.',
        figure('c', {
          kind: 'series_circuit',
          components: [
            { type: 'battery', id: 'B', label: 'بطارية' },
            { type: 'switch_closed', id: 'S', label: 'مفتاح مغلق' },
            { type: 'lamp', id: 'L', label: 'مصباح' },
          ],
        }),
        reveal('c'),
      ],
      [
        'نحرّك الدائرة إلى اليسار.',
        { op: 'transform', target: 'c', kind: 'geometric', dx: -300, dy: 120 },
      ],
      ['نميّز المصباح بالأزرق.', { op: 'recolor', target: 'c.component_L', color: 'blue' }],
      ['نمسح الدائرة.', { op: 'erase', ids: ['c'] }],
    ];
    let original: { x: number; y: number }[] = [];
    await playFigures('circuit', 'الدائرة الكهربائية', sentences, async (page, frame) => {
      const items = parts(page, 'c');
      if (frame === 3) {
        expect(await items.count()).toBe(0);
        return;
      }
      const locations = await items.evaluateAll((nodes) =>
        nodes.map((n) => {
          const svg = n as SVGGraphicsElement;
          const pos = svg.getBBox();
          const p = new DOMPoint(pos.x, pos.y).matrixTransform(svg.getCTM()!);
          return { x: p.x, y: p.y };
        }),
      );
      if (frame === 0) {
        original = locations;
        expect(original.length).toBeGreaterThan(12);
      }
      if (frame === 1) {
        expect(locations.length).toBe(original.length);
        const delta = locations[0]!.x - original[0]!.x;
        expect(delta).toBeLessThan(-1);
        for (const [i, p] of locations.entries())
          expect(p.x - original[i]!.x).toBeCloseTo(delta, 2);
      }
      if (frame === 2) {
        expect(await first(page, 'c.component_L_v1').count()).toBe(1);
        expect(await first(page, 'c.component_L').count()).toBe(0);
        expect(await first(page, 'c.component_B').count()).toBe(1);
      }
    });
  },
  30000,
);

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'plays a right triangle only as its sides are taught, retaining the first side in later frames',
  async () => {
    const sentences: Sentence[] = [
      [
        'نبدأ برسم المثلث القائم.',
        figure('tri', {
          kind: 'right_triangle',
          vertices: ['A', 'B', 'C'],
          rightAngle: 'A',
          lengths: { AB: 4, AC: 3 },
        }),
      ],
      ['طول الضلع الأول أربع وحدات.', reveal('tri.AB')],
      ['وطول الضلع الثاني ثلاث وحدات.', reveal('tri.AC')],
      ['نكمل رسم المثلث.', reveal('tri')],
      ['نلاحظ الضلع الأول.', { op: 'laser', target: 'tri.AB', focus: null }],
    ];
    let firstSideCount: number;
    await playFigures('triangle', 'المثلث القائم', sentences, async (page, frame) => {
      expect(await first(page, 'tri.AB').count()).toBe(frame >= 1 ? 1 : 0);
      expect(await first(page, 'tri.AC').count()).toBe(frame >= 2 ? 1 : 0);
      expect(await first(page, 'tri.BC').count()).toBe(frame >= 3 ? 1 : 0);
      if (frame === 0) expect(await parts(page, 'tri').count()).toBe(0);
      if (frame === 1) firstSideCount = await parts(page, 'tri').count();
      if (frame === 2) expect(await parts(page, 'tri').count()).toBeGreaterThan(firstSideCount);
    });
  },
  30000,
);

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'plays Cartesian axes, the line and a free-body diagram in their own reveal frames and RTL columns',
  async () => {
    const range = { min: -4, max: 4, step: 2 };
    const sentences: Sentence[] = [
      [
        'نرسم محاور التمثيل البياني.',
        figure('graph', {
          kind: 'cartesian',
          x: range,
          y: range,
          xLabel: 'x',
          yLabel: 'y',
          points: [],
          curves: [{ kind: 'linear', m: 1, b: 0, label: null }],
          vectors: [],
        }),
      ],
      ['هذه محاور الإحداثيات.', reveal('graph.axes')],
      ['وهذا تمثيل المستقيم.', reveal('graph.curve-1')],
      [
        'ننظر إلى القوى المؤثرة في الجسم.',
        figure(
          'forces',
          {
            kind: 'free_body_diagram',
            body: 'block',
            surface: 'horizontal',
            forces: [
              { id: 'N', direction: 'up' },
              { id: 'W', direction: 'down' },
              { id: 'F', direction: 'right' },
              { id: 'f', direction: 'left' },
            ],
          },
          { relation: 'column', target: 'graph' },
        ),
      ],
      ['نحدد الجسم أولاً.', reveal('forces.body')],
      ['هذه القوة العمودية.', reveal('forces.force_N')],
      ['ونكمل القوى المؤثرة فيه.', reveal('forces')],
    ];
    await playFigures('graph-forces', 'التمثيل البياني والقوى', sentences, async (page, frame) => {
      expect(await first(page, 'graph.axes').count()).toBe(frame >= 1 ? 1 : 0);
      expect(await first(page, 'graph.curve-1').count()).toBe(frame >= 2 ? 1 : 0);
      expect(await first(page, 'forces.body').count()).toBe(frame >= 4 ? 1 : 0);
      expect(await first(page, 'forces.force_N').count()).toBe(frame >= 5 ? 1 : 0);
      expect(await first(page, 'forces.force_W').count()).toBe(frame >= 6 ? 1 : 0);
      expect(await first(page, 'forces.force_F').count()).toBe(frame >= 6 ? 1 : 0);
      expect(await first(page, 'forces.force_f').count()).toBe(frame >= 6 ? 1 : 0);
      if (frame < 4) expect(await parts(page, 'forces').count()).toBe(0);
      if (frame === 6) {
        expect(await parts(page, 'forces').count()).toBeGreaterThanOrEqual(5);
        // SVG geometry is measured in board coordinates to avoid camera pan/zoom.
        const bounds = async (id: string) =>
          parts(page, id).evaluateAll((nodes) => {
            const boxes = nodes.map((node) => (node as SVGGraphicsElement).getBBox());
            return {
              left: Math.min(...boxes.map((box) => box.x)),
              right: Math.max(...boxes.map((box) => box.x + box.width)),
            };
          });
        const a = await bounds('graph');
        const b = await bounds('forces');
        expect(b.right).toBeLessThan(a.left);
      }
    });
  },
  30000,
);
