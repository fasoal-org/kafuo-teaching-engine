import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  expectParity,
  installCapture,
  openReference,
  openRuntime,
  send,
  serveDocuments,
  type PinnedStep,
} from './pinned-player-fixture';

type Point = { x: number; y: number };
type EventTrace = {
  t: string;
  widget: string;
  kind: string;
  event: string;
  param: string;
  from: unknown;
  to: unknown;
  result?: { matched: string; correct: boolean };
  state: unknown;
};
type WidgetState = { id: string; state: Record<string, unknown> };
type Snapshot = { state: { widgets: WidgetState[]; student_events: EventTrace[] } };

test('restores only the exact painted demand-shift instance on a paused board', async ({
  page,
}) => {
  const episodeId = 'episode-widget-input';
  const stepId = 'step-1';
  const widgetId = 'demand';
  await serveDocuments(page.context(), 'native-widget-input');
  await openRuntime(page, {
    episodeId,
    lang: 'en',
    atStep: 0,
    steps: [
      {
        title: 'Demand curve',
        say: 'Move the demand curve.',
        ops: [{ op: 'widget', id: widgetId, kind: 'supply-demand' }],
      },
    ],
  });
  await send(page, 'motion', { reduced: true });
  const restore = { episodeId, stepId, widgetId, opIndex: 0, value: 2 };
  const restoreInput = (fields = {}) =>
    send(page, 'restore-widget-input', { ...restore, ...fields });
  const state = () =>
    page.evaluate(() => {
      const frame = window as unknown as {
        __wb: {
          getState(): {
            widgets: Array<{ params: { demandShift: number } }>;
            student_events: unknown[];
          };
        };
      };
      const { widgets, student_events } = frame.__wb.getState();
      return { shift: widgets[0]?.params.demandShift ?? null, events: student_events.length };
    });

  await send(page, 'pause', {});
  await restoreInput();
  expect(await state()).toEqual({ shift: null, events: 0 });
  await send(page, 'sentence', { episodeId, sentenceId: 'sentence-1', episodeTimeMs: 0 });
  const curve = page.locator('[data-id="demand.d"]');
  await expect(curve).toBeVisible();
  const before = await curve.evaluate((element) => element.innerHTML);
  for (const fields of [
    { opIndex: 1 },
    { stepId: 'future' },
    { widgetId: 'other' },
    { value: 4 },
  ]) {
    await restoreInput(fields);
  }
  expect(await state()).toEqual({ shift: 0, events: 0 });
  await restoreInput();
  expect(await state()).toEqual({ shift: 2, events: 0 });
  expect(await curve.evaluate((element) => element.innerHTML)).not.toEqual(before);

  await send(page, 'resume', {});
  await restoreInput({ value: 1 });
  expect(await state()).toEqual({ shift: 2, events: 0 });
  await send(page, 'seek', { episodeId, sentenceId: null });
  await send(page, 'pause', {});
  await restoreInput();
  expect(await state()).toEqual({ shift: null, events: 0 });
});

const installInteractionTrace = `(() => {
  const handles = renderHandles;
  let revision = 0;
  renderHandles = () => { handles(); revision++; };

  const events = renderEvents;
  let observed = 0;
  const drops = [];
  renderEvents = () => {
    events();
    if (observed > studentEvents.length) drops.length = 0;
    while (observed < studentEvents.length) drops.push(structuredClone(studentEvents[observed++]));
    observed = studentEvents.length;
  };

  const {start} = window.conformanceCapture;
  let motion = [];
  window.conformanceCapture.start = (step, index) => {
    start(step, index);
    motion = [];
    const capture = CAP.frame;
    CAP.frame = () => {
      const demand = widgets.get('sd')?.params.demandShift;
      const earth = objs.get('se.earth')?.spec.cx;
      const value = demand ?? earth;
      if (value !== undefined && motion.at(-1) !== value) motion.push(value);
      return capture();
    };
  };
  window.widgetTrace = { get revision() { return revision; }, drops, get motion() { return motion; } };

  // Both documents receive real pointer input at an identical CSS-to-board scale.
  Object.assign(document.querySelector('#frame').style, {
    position: 'fixed', top: '0', left: '0', width: '800px', margin: '0', border: '0', zIndex: '1',
  });
  Object.assign(document.querySelector('#board').style, { width: '800px', height: '450px' });
})()`;

async function openPair(context: BrowserContext, episodeId: string, eraseId: string) {
  await serveDocuments(context);
  const reference = await context.newPage();
  const runtime = await context.newPage();
  const errors: Error[] = [];
  const requests: string[] = [];
  runtime.on('request', (request) => requests.push(request.url()));
  for (const page of [reference, runtime]) {
    page.on('pageerror', (error) => errors.push(error));
    await page.clock.setFixedTime(new Date('2026-12-09T10:15:30Z'));
  }

  const run = await openReference(reference, episodeId);
  const erase: PinnedStep = {
    title: 'Erase a widget detail',
    say: 'Remove this detail from the board.',
    ops: [{ op: 'erase', ids: [eraseId] }],
  };
  await openRuntime(runtime, { ...run, steps: [...run.steps, erase] });
  await reference.evaluate((step) => {
    const harness = window as unknown as { __wb: { S: { steps: PinnedStep[] } } };
    harness.__wb.S.steps.push(step);
  }, erase);

  await Promise.all(
    [reference, runtime].map(async (page) => {
      await page.evaluate(installCapture);
      await page.evaluate(installInteractionTrace);
    }),
  );
  return { reference, runtime, steps: [...run.steps, erase], episodeId, errors, requests };
}

type Pair = Awaited<ReturnType<typeof openPair>>;

async function paint(pair: Pair, stepNumber: number, morph = false) {
  const { reference, runtime, episodeId } = pair;
  const step = pair.steps[stepNumber - 1]!;
  const start = `window.conformanceCapture.start(${JSON.stringify(step)}, ${stepNumber})`;
  await Promise.all([reference.evaluate(start), runtime.evaluate(start)]);
  const [, messages] = await Promise.all([
    reference.evaluate('(async () => { await playStep(cursor, TOKEN); cursor++; })()'),
    send(runtime, 'sentence', {
      episodeId,
      sentenceId: 'sentence-' + stepNumber,
      episodeTimeMs: 0,
    }),
  ]);
  expect(messages).toContainEqual(
    expect.objectContaining({
      kind: 'painted',
      episodeId,
      sentenceId: 'sentence-' + stepNumber,
    }),
  );
  expectParity(
    await reference.evaluate('window.conformanceCapture.stop()'),
    await runtime.evaluate('window.conformanceCapture.stop()'),
    episodeId + ' step ' + stepNumber,
  );
  if (morph) {
    const expected = await reference.evaluate<number[]>('window.widgetTrace.motion');
    expect(new Set(expected).size).toBeGreaterThan(2);
    expect(await runtime.evaluate('window.widgetTrace.motion')).toEqual(expected);
  }
}

async function drag(page: Page, handle: string, destination: Point) {
  await expect(page.locator('body')).toHaveClass(/\bcanDrag\b/);
  const target = page.locator(handle);
  await expect(target).toBeVisible();
  const { start, end } = await target.evaluate((element, end) => {
    const board = element.closest('svg')!;
    const point = (x: number, y: number) => {
      const svgPoint = board.createSVGPoint();
      svgPoint.x = x;
      svgPoint.y = y;
      const { x: px, y: py } = svgPoint.matrixTransform(board.getScreenCTM()!);
      return { x: px, y: py };
    };
    let from: Point;
    if (element instanceof SVGLineElement) {
      from = {
        x: element.x1.baseVal.value * 0.75 + element.x2.baseVal.value * 0.25,
        y: element.y1.baseVal.value * 0.75 + element.y2.baseVal.value * 0.25,
      };
    } else if (element instanceof SVGCircleElement) {
      from = { x: element.cx.baseVal.value, y: element.cy.baseVal.value };
    } else {
      throw new Error('Expected an upstream widget handle');
    }
    return { start: point(from.x, from.y), end: point(end.x, end.y) };
  }, destination);
  const revision = await page.evaluate<number>('window.widgetTrace.revision');

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // A real excursion also covers dropping the marker on its original point.
  await page.mouse.move(start.x + 4, start.y - 4);
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction('window.widgetTrace.revision > ' + revision);
}

async function requestState(runtime: Page) {
  const messages = await send(runtime, 'request-state', { requestId: 'widget-state' });
  const reply = messages.find(
    ({ kind, requestId }) => kind === 'state' && requestId === 'widget-state',
  );
  expect(reply).toBeDefined();
  return (reply as unknown as Snapshot).state;
}

async function dragPair(
  pair: Pair,
  handle: string,
  destination: Point,
  expected: Pick<EventTrace, 'param'> & { result?: EventTrace['result'] },
  feedbackClass?: 'ok' | 'bad',
) {
  const { reference, runtime, episodeId } = pair;
  await runtime.evaluate('window.conformanceMessages.length = 0');
  await drag(reference, handle, destination);
  await drag(runtime, handle, destination);

  expectParity(
    await reference.evaluate('window.conformanceCapture.snapshot()'),
    await runtime.evaluate('window.conformanceCapture.snapshot()'),
    episodeId + ' after ' + expected.param,
  );
  const initial = await reference.evaluate<EventTrace>('window.widgetTrace.drops.at(-1)');
  const { t: _timestamp, widget, ...event } = initial;
  expect(event).toMatchObject({ event: 'drag', ...expected });
  const emitted = await runtime.evaluate<Array<Record<string, unknown>>>(
    'window.conformanceMessages.filter(({ kind }) => kind === "widget-event")',
  );
  expect(emitted).toEqual([
    {
      channel: 'kafuo-whiteboard',
      v: 1,
      kind: 'widget-event',
      episodeId,
      event: { widgetId: widget, ...event },
    },
  ]);
  const state = await requestState(runtime);
  const referenceState = await reference.evaluate<Snapshot['state']>('window.__wb.getState()');
  expect(state.widgets).toEqual(referenceState.widgets);
  expect(state.student_events).toEqual(referenceState.student_events);

  const expectedFeedback = reference.locator('#fb');
  const actualFeedback = runtime.locator('#fb');
  if (feedbackClass) {
    await expect(expectedFeedback).toHaveClass(feedbackClass);
    await expect(actualFeedback).toHaveClass(feedbackClass);
    await expect(actualFeedback).toBeVisible();
    await expect(actualFeedback).toHaveText((await expectedFeedback.textContent())!);
    await expect(actualFeedback).toHaveCSS('pointer-events', 'none');
  } else {
    await expect(expectedFeedback).toBeEmpty();
    await expect(actualFeedback).toBeEmpty();
  }
  expect(pair.errors).toEqual([]);
  return state.widgets[0]!.state;
}

async function eraseDetail(pair: Pair, id: string) {
  for (const page of [pair.reference, pair.runtime]) {
    expect(
      await page.evaluate((key) => {
        const view = window as unknown as { __wb: { objs: Map<string, unknown> } };
        return view.__wb.objs.has(key);
      }, id),
    ).toBe(true);
  }
  await paint(pair, pair.steps.length);
  const state = await requestState(pair.runtime);
  expect(state.widgets).toHaveLength(1);
  expect(state).toMatchObject({
    objects: expect.not.arrayContaining([expect.objectContaining({ id })]),
  });
  await expect(pair.runtime.locator('#fb')).toBeHidden();
  expect(pair.requests).toEqual([pair.runtime.url()]);
}

const demandHandle = '#hit line.whit >> nth=0';
const predictionHandle = '#hit circle.whit';

test('w1 supply and demand preserves the authored shift, curve drag and group state', async ({
  context,
}) => {
  const pair = await openPair(context, 'w1-supply-demand.en', 'sd.xaxis');
  for (let step = 1; step <= 6; step++) await paint(pair, step, step === 5);
  const state = await dragPair(pair, demandHandle, { x: 802, y: 512 }, { param: 'demandShift' });
  expect(state).toMatchObject({ demand_shift: 1, equilibrium: { price: 5.5, quantity: 5.5 } });
  await eraseDetail(pair, 'sd.xaxis');
});

test('w2 equilibrium prediction matches incorrect and correct feedback and starts a fresh question', async ({
  context,
}) => {
  const pair = await openPair(context, 'w2-predict-equilibrium.en', 'sd.xaxis');
  await paint(pair, 1);
  await paint(pair, 2, true);
  await dragPair(
    pair,
    predictionHandle,
    { x: 630, y: 460 },
    {
      param: 'marker',
      result: { matched: 'stay', correct: false },
    },
    'bad',
  );
  const correct = await dragPair(
    pair,
    predictionHandle,
    { x: 716, y: 408 },
    {
      param: 'marker',
      result: { matched: 'correct', correct: true },
    },
    'ok',
  );
  expect(correct).toMatchObject({ answered: true, equilibrium: { price: 6, quantity: 6 } });
  await expect(pair.runtime.locator(predictionHandle)).toHaveCount(0);
  await paint(pair, 3);
  await expect(pair.runtime.locator('#fb')).toBeHidden();
  await dragPair(
    pair,
    predictionHandle,
    { x: 544, y: 408 },
    {
      param: 'marker',
      result: { matched: 'correct', correct: true },
    },
    'ok',
  );
  await eraseDetail(pair, 'sd.xaxis');
});

test('w3 seasons preserves the authored orbit morph, drag snap and season state', async ({
  context,
}) => {
  const pair = await openPair(context, 'w3-seasons.en', 'se.orbit');
  for (let step = 1; step <= 5; step++) await paint(pair, step, step === 3 || step === 4);
  const state = await dragPair(pair, predictionHandle, { x: 200, y: 480 }, { param: 'angle' });
  expect(state).toMatchObject({ angle_deg: 180, season_north: 'summer', season_south: 'winter' });
  await eraseDetail(pair, 'se.orbit');
});

test('w4 seasons prediction matches both hemispheres and clears feedback on seek', async ({
  context,
}) => {
  const pair = await openPair(context, 'w4-seasons-ask.en', 'se.orbit');
  await paint(pair, 1);
  await dragPair(
    pair,
    predictionHandle,
    { x: 920, y: 480 },
    {
      param: 'angle',
      result: { matched: 'winter', correct: false },
    },
    'bad',
  );
  const north = await dragPair(
    pair,
    predictionHandle,
    { x: 200, y: 480 },
    {
      param: 'angle',
      result: { matched: 'summer', correct: true },
    },
    'ok',
  );
  expect(north).toMatchObject({ ask: 'north-summer', answered: true });
  await paint(pair, 2);
  const south = await dragPair(
    pair,
    predictionHandle,
    { x: 920, y: 480 },
    {
      param: 'angle',
      result: { matched: 'winter', correct: true },
    },
    'ok',
  );
  expect(south).toMatchObject({ ask: 'south-summer', answered: true });
  await eraseDetail(pair, 'se.orbit');

  const { episodeId, runtime } = pair;
  await send(runtime, 'motion', { reduced: true });
  await send(runtime, 'seek', { episodeId, sentenceId: 'sentence-1' });
  await send(runtime, 'sentence', { episodeId, sentenceId: 'sentence-1', episodeTimeMs: 0 });
  await drag(runtime, predictionHandle, { x: 920, y: 480 });
  await expect(runtime.locator('#fb')).toHaveClass('bad');
  await expect(runtime.locator('#fb')).toBeVisible();
  expect(await send(runtime, 'seek', { episodeId, sentenceId: null })).toContainEqual(
    expect.objectContaining({ kind: 'painted', episodeId, sentenceId: null }),
  );
  await expect(runtime.locator('#fb')).toBeHidden();
  expect((await requestState(runtime)).student_events).toEqual([]);

  await send(runtime, 'sentence', { episodeId, sentenceId: 'sentence-1', episodeTimeMs: 0 });
  await drag(runtime, predictionHandle, { x: 920, y: 480 });
  await expect(runtime.locator('#fb')).toBeVisible();
  expect(
    await send(runtime, 'load', {
      episodes: [
        {
          episodeId: 'arabic-next',
          program: {
            episodeId: 'arabic-next',
            title: 'الدرس التالي',
            lang: 'ar',
            steps: [
              {
                id: 'intro',
                title: 'مقدمة',
                say: 'نبدأ الدرس التالي.',
                sentences: [{ id: 'start', text: 'نبدأ الدرس التالي.' }],
                ops: [],
              },
            ],
          },
        },
      ],
    }),
  ).toContainEqual(expect.objectContaining({ kind: 'loaded', episodeIds: ['arabic-next'] }));
  await expect(runtime.locator('#fb')).toBeHidden();
  const next = await requestState(runtime);
  expect(next.widgets).toEqual([]);
  expect(next.student_events).toEqual([]);
  expect(pair.requests).toEqual([runtime.url()]);
  expect(pair.errors).toEqual([]);
});
