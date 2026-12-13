import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type {
  WhiteboardBridgeEpisode,
  WhiteboardBridgeOp,
} from '../../packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { openRuntime, send, serveDocuments } from './pinned-player-fixture';

interface AuthoredStep {
  readonly title: string;
  readonly ops: WhiteboardBridgeOp[];
}

async function openBoard(
  page: Page,
  context: BrowserContext,
  episodeId: string,
  authored: readonly AuthoredStep[],
) {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await serveDocuments(context);
  await openRuntime(page, {
    episodeId,
    lang: 'ar',
    atStep: 0,
    steps: authored.map(({ title, ops }) => ({
      title,
      say: title,
      ops: ops.map((op) => ({ ...op })),
    })),
  });
  await send(page, 'motion', { reduced: true });

  const step = async (kind: 'sentence' | 'seek', step: number) => {
    const sentenceId = 'sentence-' + step;
    const replies = await send(page, kind, {
      episodeId,
      sentenceId,
      ...(kind === 'sentence' ? { episodeTimeMs: 0 } : {}),
    });
    expect(replies).toContainEqual(
      expect.objectContaining({ kind: 'painted', episodeId, sentenceId }),
    );
    expect(replies.some(({ kind }) => kind === 'error')).toBe(false);
  };

  return {
    play: (index: number) => step('sentence', index),
    seek: (index: number) => step('seek', index),
    assertLocalRequests: () => expect(requests).toEqual([page.url()]),
  };
}

const ink = (page: Page, id: string) => page.locator(`#layer > [data-id="${id}"]`);

test('native Spotlight and Laser follow their independent media windows and never become ink', async ({
  page,
  context,
}) => {
  const episodeId = 'native-effects';
  await serveDocuments(context, 'native-effects');
  const sentence = 'نقرأ الشكل معًا';
  await openRuntime(page, {
    episodeId,
    lang: 'ar',
    atStep: 0,
    steps: [{ title: sentence, say: sentence, ops: [] }],
  });
  const episode: WhiteboardBridgeEpisode = {
    episodeId,
    program: {
      episodeId,
      lang: 'ar',
      title: sentence,
      steps: [
        {
          id: 'point',
          title: sentence,
          say: sentence,
          sentences: [{ id: 'spoken', text: sentence }],
          ops: [
            { op: 'rect', id: 'existing', x: 200, y: 300, w: 60, h: 80 },
            { op: 'spotlight', target: 'existing' },
            { op: 'laser', target: 'existing' },
          ],
        },
        {
          id: 'erase',
          title: sentence,
          say: sentence,
          sentences: [{ id: 'next', text: sentence }],
          ops: [
            { op: 'erase', ids: ['existing'] },
            { op: 'laser', target: 'existing' },
          ],
        },
      ],
    },
    timeline: {
      formatVersion: 1,
      episodeId,
      entries: [
        { kind: 'op', stepId: 'point', opIndex: 0, sentenceId: 'spoken', startMs: 0, endMs: 100 },
        {
          kind: 'op',
          stepId: 'point',
          opIndex: 1,
          sentenceId: 'spoken',
          startMs: 100,
          endMs: 4200,
        },
        {
          kind: 'op',
          stepId: 'point',
          opIndex: 2,
          sentenceId: 'spoken',
          startMs: 200,
          endMs: 2700,
        },
        { kind: 'op', stepId: 'erase', opIndex: 0, sentenceId: 'next', startMs: 4200, endMs: 4300 },
        { kind: 'op', stepId: 'erase', opIndex: 1, sentenceId: 'next', startMs: 4400, endMs: 4600 },
      ],
    },
  };
  expect(await send(page, 'load', { episodes: [episode] })).toContainEqual(
    expect.objectContaining({ kind: 'loaded', episodeIds: [episodeId] }),
  );
  await send(page, 'motion', { reduced: true });
  const spotlight = page.locator('#native-spotlight');
  const laser = page.locator('#native-laser');
  const clock = (episodeTimeMs: number) => send(page, 'clock', { episodeId, episodeTimeMs });
  const paint = async (sentenceId: string, episodeTimeMs: number) => {
    expect(await send(page, 'sentence', { episodeId, sentenceId, episodeTimeMs })).toContainEqual(
      expect.objectContaining({ kind: 'painted', sentenceId }),
    );
  };
  await paint('spoken', 200);
  await send(page, 'pause', {});
  await expect(spotlight).toBeVisible();
  await expect(laser).toHaveAttribute('cx', '230');
  await expect(laser).toHaveAttribute('cy', '340');
  const snapshot = await page.evaluate('window.__wb.boardSVG()');
  expect(snapshot).not.toMatch(/native-spotlight|native-laser|#15212a/);
  await expect(page.locator('#layer [data-id]')).toHaveCount(1);
  await clock(2699);
  await expect(laser).toBeVisible();
  await clock(2700);
  await expect(laser).toBeHidden();
  await expect(spotlight).toBeVisible();
  await clock(4200);
  await expect(spotlight).toBeHidden();
  await send(page, 'resume', {});
  await paint('next', 4500);
  await expect(laser).toBeHidden();
  await expect(ink(page, 'existing')).toHaveCount(0);
  await send(page, 'seek', { episodeId, sentenceId: 'spoken' });
  await expect(spotlight).toBeHidden();
  await expect(laser).toBeHidden();
});

test('selectively reveals Arabic work at each sentence boundary of one step', async ({
  page,
  context,
}) => {
  const episodeId = 'selective-reveal';
  const stepId = 'solve';
  const given = 'نقرأ المعطى أولًا';
  const result = 'نكشف الناتج بعد شرح المعطى';
  const ops: WhiteboardBridgeOp[] = [
    { op: 'rect', id: 'frame', x: 160, y: 120, w: 580, h: 260, color: 'blue' },
    { op: 'write', id: 'given', x: 680, y: 180, text: given },
    { op: 'equation', id: 'result', x: 615, y: 310, latex: 'x=12' },
  ];
  const board = await openBoard(page, context, episodeId, [{ title: given, ops: [] }]);
  const delivered: WhiteboardBridgeEpisode = {
    episodeId,
    program: {
      episodeId,
      title: given,
      lang: 'ar',
      steps: [
        {
          id: stepId,
          title: given,
          say: `${given} ${result}`,
          ops,
          sentences: [
            { id: 'given', text: given },
            { id: 'result', text: result },
          ],
        },
      ],
    },
    timeline: {
      formatVersion: 1,
      episodeId,
      entries: [
        { kind: 'op', stepId, opIndex: 0, sentenceId: 'given', startMs: 0, endMs: 200 },
        { kind: 'op', stepId, opIndex: 1, sentenceId: 'given', startMs: 200, endMs: 400 },
        { kind: 'op', stepId, opIndex: 2, sentenceId: 'result', startMs: 800, endMs: 1200 },
      ],
    },
  };
  expect(await send(page, 'load', { episodes: [delivered] })).toContainEqual(
    expect.objectContaining({ kind: 'loaded', episodeIds: [episodeId] }),
  );

  async function paint(kind: 'seek' | 'sentence', sentenceId: string, episodeTimeMs?: number) {
    const replies = await send(page, kind, {
      episodeId,
      sentenceId,
      ...(episodeTimeMs === undefined ? {} : { episodeTimeMs }),
    });
    expect(replies).toContainEqual(
      expect.objectContaining({ kind: 'painted', episodeId, sentenceId }),
    );
    expect(replies.some((reply) => reply.kind === 'error')).toBe(false);
  }

  await paint('sentence', 'given', 400);
  await expect(ink(page, 'given')).toHaveText(given);
  await expect(ink(page, 'result')).toHaveCount(0);
  const frame = await ink(page, 'frame').innerHTML();
  const givenMarkup = await ink(page, 'given').innerHTML();
  await send(page, 'clock', { episodeId, episodeTimeMs: 900 });
  await expect(ink(page, 'result')).toHaveCount(0);

  await paint('sentence', 'result', 1200);
  await expect(ink(page, 'result').locator('math')).toHaveCount(1);
  expect(await ink(page, 'frame').innerHTML()).toEqual(frame);
  expect(await ink(page, 'given').innerHTML()).toEqual(givenMarkup);

  await paint('seek', 'result');
  await expect(ink(page, 'result')).toHaveCount(0);
  expect(await ink(page, 'frame').innerHTML()).toEqual(frame);
  expect(await ink(page, 'given').innerHTML()).toEqual(givenMarkup);
  board.assertLocalRequests();
});

test('replays independent arrow and Arabic text annotations while retaining the original drawing', async ({
  page,
  context,
}) => {
  const board = await openBoard(page, context, 'annotation', [
    {
      title: 'نرسم الشكل الأساسي ونضع علامة داخلَه',
      ops: [
        { op: 'rect', id: 'diagram', x: 80, y: 160, w: 460, h: 280, color: 'blue' },
        { op: 'ellipse', id: 'diagram-point', cx: 450, cy: 260, rx: 12, ry: 12, color: 'blue' },
      ],
    },
    {
      title: 'نضيف سهمًا وتعليقًا عند النقطة',
      ops: [
        {
          op: 'line',
          id: 'annotation-arrow',
          x1: 675,
          y1: 260,
          x2: 473,
          y2: 260,
          arrow: true,
          color: 'green',
          width: 4,
        },
        {
          op: 'write',
          id: 'annotation-text',
          x: 705,
          y: 238,
          text: 'النقطة A',
          size: 32,
          anchor: 'end',
          color: 'green',
        },
      ],
    },
    { title: 'نزيل السهم فقط', ops: [{ op: 'erase', ids: ['annotation-arrow'] }] },
    { title: 'نزيل التعليق ونُبقي الرسم', ops: [{ op: 'erase', ids: ['annotation-text'] }] },
    { title: 'لم نرسم هذه العلامة', ops: [{ op: 'erase', ids: ['unknown-mark'] }] },
  ]);
  const diagram = ink(page, 'diagram');
  const point = ink(page, 'diagram-point');
  const arrow = ink(page, 'annotation-arrow');
  const note = ink(page, 'annotation-text');
  const expectAnnotation = async (arrowCount: number, noteCount: number) => {
    await expect(arrow).toHaveCount(arrowCount);
    await expect(note).toHaveCount(noteCount);
  };

  await board.play(1);
  await expectAnnotation(0, 0);
  const source = [await diagram.innerHTML(), await point.innerHTML()];
  await board.play(2);
  await expectAnnotation(1, 1);
  await expect(arrow.locator('path')).toHaveCount(2);
  await expect(arrow.locator('path').nth(1)).toHaveAttribute('d', / L 473 260 L /);
  await expect(note.locator('text')).toHaveText('النقطة A');
  await expect(note.locator('text')).toHaveAttribute('direction', 'rtl');
  const annotation = [await arrow.innerHTML(), await note.innerHTML()];

  await board.play(3);
  await expectAnnotation(0, 1);
  await board.play(4);
  await expectAnnotation(0, 0);
  await board.play(5);
  await expectAnnotation(0, 0);
  expect([await diagram.innerHTML(), await point.innerHTML()]).toEqual(source);

  await board.seek(2);
  await expectAnnotation(0, 0);
  await board.seek(3);
  await expectAnnotation(1, 1);
  expect([await arrow.innerHTML(), await note.innerHTML()]).toEqual(annotation);
  await board.seek(4);
  await expectAnnotation(0, 1);
  await board.seek(5);
  await expectAnnotation(0, 0);
  expect([await diagram.innerHTML(), await point.innerHTML()]).toEqual(source);
  board.assertLocalRequests();
});

test('preserves the exact connector endpoints, arrow direction and label after a transform and seek', async ({
  page,
  context,
}) => {
  const board = await openBoard(page, context, 'connector-transform', [
    {
      title: 'نصل الشكل A بالشكل B',
      ops: [
        { op: 'rect', id: 'from', x: 100, y: 100, w: 120, h: 80 },
        { op: 'rect', id: 'to', x: 500, y: 100, w: 160, h: 80 },
        { op: 'connector', id: 'connection', from: 'from', to: 'to', label: 'إلى B', arrow: true },
      ],
    },
    {
      title: 'ننقل الشكل A إلى اليمين',
      ops: [{ op: 'transform', target: 'from', kind: 'geometric', dx: 80 }],
    },
    { title: 'نتتبع العلاقة نفسها', ops: [{ op: 'refer', ids: ['from', 'to'] }] },
  ]);
  const arrow = ink(page, 'connection');
  const from = ink(page, 'from');
  const target = ink(page, 'to');
  const assertConnection = async (startX: number, endX: number, labelX: number) => {
    const path = arrow.locator('path').first();
    const ends = await path.evaluate((element) => {
      const stroke = element as SVGPathElement;
      const start = stroke.getPointAtLength(0);
      const end = stroke.getPointAtLength(stroke.getTotalLength());
      return [start.x, start.y, end.x, end.y];
    });
    for (const [index, coordinate] of [startX, 140, endX, 140].entries()) {
      expect(ends[index]).toBeCloseTo(coordinate, 3);
    }
    const head = await arrow.locator('path').nth(1).getAttribute('d');
    const tip = head?.match(/ L ([^ ]+) ([^ ]+) L /);
    expect(Number(tip?.[1])).toBeCloseTo(endX, 3);
    expect(Number(tip?.[2])).toBeCloseTo(140, 3);
    const label = arrow.locator('text');
    await expect(label).toHaveText('إلى B');
    expect(Number(await label.getAttribute('x'))).toBeCloseTo(labelX, 3);
    expect(Number(await label.getAttribute('y'))).toBeCloseTo(132, 3);
    await expect(label).toHaveAttribute('text-anchor', 'middle');
    await expect(label).toHaveAttribute('direction', 'rtl');
  };

  await board.play(1);
  await expect(from).not.toHaveAttribute('transform');
  await assertConnection(220, 500, 368);
  const targetBefore = await target.innerHTML();
  await board.play(2);
  await expect(from).toHaveAttribute('transform', 'translate(80 0)');
  await assertConnection(300, 500, 408);
  expect(await target.innerHTML()).toBe(targetBefore);

  await board.seek(2);
  await expect(from).not.toHaveAttribute('transform');
  await assertConnection(220, 500, 368);
  await board.seek(3);
  await expect(from).toHaveAttribute('transform', 'translate(80 0)');
  await assertConnection(300, 500, 408);
  expect(await target.innerHTML()).toBe(targetBefore);
  board.assertLocalRequests();
});

const unitsPerTick = 70;
const digits = ['٠', '١', '٢', '٣', '٤', '٥', '٦'] as const;
const legendRows = [
  ['المقياس', 'القيمة', 'الوحدة'],
  ['كل علامة', '١', 'سم'],
  ['المجال', '٦', 'سم'],
] as const;

function scalePanel(
  prefix: string,
  left: number,
  groupId: 'wbg_1' | 'wbg_2',
): WhiteboardBridgeOp[] {
  return [
    {
      op: 'write',
      id: prefix + '-title',
      x: left + 210,
      y: 90,
      text: 'العينة ' + prefix,
      size: 38,
      anchor: 'middle',
      groupId,
    },
    {
      op: 'write',
      id: prefix + '-units',
      x: left + 210,
      y: 195,
      text: 'الطول (سم)',
      size: 32,
      anchor: 'middle',
      groupId,
    },
    {
      op: 'line',
      id: prefix + '-axis',
      x1: left,
      y1: 310,
      x2: left + unitsPerTick * 6,
      y2: 310,
      groupId,
    },
    ...digits.flatMap((digit, index): WhiteboardBridgeOp[] => {
      const x = left + index * unitsPerTick;
      return [
        { op: 'line', id: prefix + '-tick-' + index, x1: x, y1: 300, x2: x, y2: 320, groupId },
        {
          op: 'write',
          id: prefix + '-digit-' + index,
          x,
          y: 333,
          text: digit,
          size: 30,
          anchor: 'middle',
          groupId,
        },
      ];
    }),
    ...legendRows.flatMap((row, rowIndex) =>
      row.map(
        (text, column): WhiteboardBridgeOp => ({
          op: 'write',
          id: prefix + '-legend-' + rowIndex + '-' + column,
          x: left + 55 + (row.length - 1 - column) * 145,
          y: 570 + rowIndex * 83,
          size: 30,
          text,
          anchor: 'middle',
          groupId,
        }),
      ),
    ),
  ];
}

function bar(
  prefix: string,
  left: number,
  units: 2 | 4 | 6,
  groupId: 'wbg_1' | 'wbg_2',
): WhiteboardBridgeOp[] {
  return [
    {
      op: 'rect',
      id: prefix + '-bar-' + units,
      x: left,
      y: 405,
      w: units * unitsPerTick,
      h: 38,
      color: 'blue',
      fill: 'blue',
      groupId,
    },
    {
      op: 'write',
      id: prefix + '-value-' + units,
      x: left + 55,
      y: 465,
      text: digits[units] + ' سم',
      size: 32,
      anchor: 'middle',
      groupId,
    },
  ];
}

test('updates a staged comparison on one shared scale and keeps dense Arabic panels readable', async ({
  page,
  context,
}, testInfo) => {
  const leftA = 120;
  const leftB = 915;
  const left = scalePanel('A', leftA, 'wbg_1');
  const right = scalePanel('B', leftB, 'wbg_2');
  const board = await openBoard(page, context, 'scale-comparison', [
    { title: 'نستخدم التدريج نفسه ووحدة السنتيمتر', ops: [...left, ...right] },
    {
      title: 'نقارن بين طولَي العينتين A وB',
      ops: [...bar('A', leftA, 2, 'wbg_1'), ...bar('B', leftB, 4, 'wbg_2')],
    },
    {
      title: 'يزداد طول العينة B ويبقى طول A مرجعًا',
      ops: [{ op: 'erase', ids: ['B-bar-4', 'B-value-4'] }, ...bar('B', leftB, 6, 'wbg_2')],
    },
    {
      title: 'نقرأ المقارنة مع التدريج الثابت',
      ops: [{ op: 'refer', ids: ['A-bar-2', 'B-bar-6'] }],
    },
  ]);

  const axis = (prefix: string) => ink(page, prefix + '-axis').locator('path');
  const rulerPaths = async () =>
    Promise.all(
      ['A', 'B'].map(async (prefix) => [
        await axis(prefix).getAttribute('d'),
        ...(await Promise.all(
          digits.map((_, index) =>
            ink(page, prefix + '-tick-' + index)
              .locator('path')
              .getAttribute('d'),
          ),
        )),
      ]),
    );
  const width = (id: string) =>
    ink(page, id)
      .locator('path')
      .last()
      .evaluate((path) => (path as SVGGraphicsElement).getBBox().width);

  await board.play(1);
  for (const [prefix, origin] of [
    ['A', leftA],
    ['B', leftB],
  ] as const) {
    await expect(axis(prefix)).toHaveAttribute(
      'd',
      `M ${origin} 310 L ${origin + 6 * unitsPerTick} 310`,
    );
    await expect(ink(page, prefix + '-units').locator('text')).toHaveText('الطول (سم)');
    for (let index = 0; index < digits.length; index++) {
      const x = origin + index * unitsPerTick;
      await expect(ink(page, prefix + '-tick-' + index).locator('path')).toHaveAttribute(
        'd',
        `M ${x} 300 L ${x} 320`,
      );
      await expect(ink(page, prefix + '-digit-' + index).locator('text')).toHaveText(
        digits[index]!,
      );
    }
    await expect(page.locator(`#layer > [data-id^="${prefix}-legend-"] text`)).toHaveText(
      legendRows.flat(),
    );
    const columns = await page
      .locator(`#layer > [data-id^="${prefix}-legend-0-"] text`)
      .evaluateAll((labels) => labels.map((label) => Number(label.getAttribute('x'))));
    expect(columns).toEqual([origin + 345, origin + 200, origin + 55]);
  }
  await expect(ink(page, 'B-bar-4')).toHaveCount(0);
  await expect(ink(page, 'B-bar-6')).toHaveCount(0);
  const rulers = await rulerPaths();

  await board.play(2);
  expect(await width('A-bar-2')).toBe(2 * unitsPerTick);
  expect(await width('B-bar-4')).toBe(4 * unitsPerTick);
  await expect(ink(page, 'B-value-4')).toHaveText('٤ سم');
  const reference = await ink(page, 'A-bar-2').innerHTML();
  await board.play(3);
  await expect(ink(page, 'B-bar-4')).toHaveCount(0);
  await expect(ink(page, 'B-value-4')).toHaveCount(0);
  expect(await width('B-bar-6')).toBe(6 * unitsPerTick);
  await expect(ink(page, 'B-value-6')).toHaveText('٦ سم');
  expect(await ink(page, 'A-bar-2').innerHTML()).toBe(reference);
  expect(await rulerPaths()).toEqual(rulers);

  const layout = await page.locator('#layer > g text').evaluateAll((elements) => {
    const boxes = elements.map((element) => {
      const box = (element as SVGTextElement).getBBox();
      return {
        text: element.textContent,
        x: box.x,
        y: box.y,
        right: box.x + box.width,
        bottom: box.y + box.height,
        height: box.height,
      };
    });
    const overlapping: string[][] = [];
    for (const [index, box] of boxes.entries()) {
      for (const other of boxes.slice(index + 1)) {
        if (
          Math.min(box.right, other.right) > Math.max(box.x, other.x) &&
          Math.min(box.bottom, other.bottom) > Math.max(box.y, other.y)
        )
          overlapping.push([box.text ?? '', other.text ?? '']);
      }
    }
    return {
      count: boxes.length,
      overlapping,
      allInside: boxes.every(
        ({ x, y, right, bottom }) => x >= 0 && y >= 0 && right <= 1600 && bottom <= 900,
      ),
      smallest: Math.min(...boxes.map(({ height }) => height)),
    };
  });
  expect(layout).toMatchObject({ count: 38, overlapping: [], allInside: true });
  expect(layout.smallest).toBeGreaterThan(20);
  const imagePath = testInfo.outputPath('comparison.png');
  await page.locator('#board').screenshot({ path: imagePath });
  await testInfo.attach('Arabic comparison panels', { path: imagePath, contentType: 'image/png' });
  const replies = await send(page, 'request-state', { requestId: 'comparison' });
  const state = replies.find(({ kind }) => kind === 'state')?.state as
    | { objects: { id: string; groupId?: string }[] }
    | undefined;
  expect(state?.objects).toHaveLength(left.length + right.length + 4);
  expect(
    state?.objects.every(
      ({ id, groupId }) => groupId === (id.startsWith('A-') ? 'wbg_1' : 'wbg_2'),
    ),
  ).toBe(true);

  await board.seek(3);
  expect(await width('B-bar-4')).toBe(4 * unitsPerTick);
  await expect(ink(page, 'B-bar-6')).toHaveCount(0);
  await board.seek(4);
  expect(await width('B-bar-6')).toBe(6 * unitsPerTick);
  expect(await ink(page, 'A-bar-2').innerHTML()).toBe(reference);
  expect(await rulerPaths()).toEqual(rulers);
  board.assertLocalRequests();
});
