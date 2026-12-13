import { test, expect } from '../fixtures/base';
import { createSettingsStorage } from '../fixtures/test-data/settings';
import { ClassroomPage } from '../pages/classroom.page';
import type { Page } from '@playwright/test';

/**
 * GTP DG4-WP3 T2/T3 and WP4 T1/T3 in a real browser (preview surface, TTS off: every
 * speech runs on the no-audio reading timer, 240 ms per word, floor 2 s).
 *
 * - `reveal`: the step element is not rendered before its reveal plays, then it is.
 * - `annotate` + a spotlight with a text `target`: the lecture overlay draws an underline
 *   and a highlight around the subpart, narrower than the whole element.
 * - A seek back before the reveal hides the step again and drops the marks.
 *
 * Bootstrap as `playback-effect-lifetime.spec.ts`: POST the one-slide classroom through
 * `/api/classroom` (local data named "GTP DG4 e2e"), then open the id it returns.
 *
 * Timeline (1×): s0 0–2.0 s · reveal + annotate + spotlight at 2.0 s · s1 2.0–4.4 s ·
 * s2 4.4–6.8 s.
 */

const STAGE_ID = 'gtp-dg4-e2e';
const EQUATION_ID = 'el-eq';
const STEP_ID = 'el-step';
const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(' ');
const LINE_0 = 'Intro.';
const LINE_1 = `${words(9, 'first')} line.`;
const LINE_2 = `${words(9, 'second')} line.`;

const CLASSROOM_PAYLOAD = {
  stage: {
    id: STAGE_ID,
    name: 'GTP DG4 e2e',
    description: 'GTP DG4 lecture marks fixture (reveal, annotate, subpart target)',
    createdAt: 1785900000000,
    updatedAt: 1785900000000,
    generatedAgentConfigs: [{ id: 'agent-1', name: 'Agent 1', priority: 1 }],
  },
  scenes: [
    {
      id: `${STAGE_ID}-s0`,
      stageId: STAGE_ID,
      type: 'slide',
      title: 'Lecture marks slide',
      order: 0,
      createdAt: 1785899990000,
      updatedAt: 1785900000000,
      content: {
        type: 'slide',
        canvas: {
          id: 'slide-0',
          viewportSize: 1000,
          viewportRatio: 0.5625,
          theme: {
            backgroundColor: '#ffffff',
            themeColors: ['#5b9bd5', '#ed7d31', '#a5a5a5', '#ffc000', '#4472c4'],
            fontColor: '#333333',
            fontName: 'Microsoft Yahei',
          },
          elements: [
            {
              type: 'text',
              id: EQUATION_ID,
              content: '<p>The line is y = 2x + 3 and it crosses at three.</p>',
              left: 50,
              top: 50,
              width: 900,
              height: 100,
            },
            {
              type: 'text',
              id: STEP_ID,
              content: '<p>Step two: the slope is two.</p>',
              left: 50,
              top: 250,
              width: 900,
              height: 100,
            },
          ],
        },
      },
      actions: [
        { id: 'act-s0', type: 'speech', text: LINE_0 },
        { id: 'act-reveal', type: 'reveal', elementIds: [STEP_ID] },
        {
          id: 'act-annotate',
          type: 'annotate',
          elementId: EQUATION_ID,
          mark: 'underline',
          target: { kind: 'text', text: 'y = 2x + 3' },
        },
        {
          id: 'act-spot',
          type: 'spotlight',
          elementId: EQUATION_ID,
          target: { kind: 'text', text: '2x + 3' },
        },
        { id: 'act-s1', type: 'speech', text: LINE_1 },
        { id: 'act-s2', type: 'speech', text: LINE_2 },
      ],
    },
  ],
};

const step = (page: Page) => page.locator(`[id="screen-element-${STEP_ID}"]`);
const equation = (page: Page) => page.locator(`[id="screen-element-${EQUATION_ID}"]`);
const mark = (page: Page, kind: string) => page.locator(`[data-lecture-mark="${kind}"]`);

async function openStage(page: Page): Promise<void> {
  await page.addInitScript(
    (settings) => {
      localStorage.setItem('maic:account:settings-storage', settings);
    },
    createSettingsStorage({ autoPlayLecture: false, ttsEnabled: false }),
  );
  const response = await page.request.post('/api/classroom', { data: CLASSROOM_PAYLOAD });
  expect(response.ok()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  const classroom = new ClassroomPage(page);
  await classroom.goto(id);
  await classroom.waitForLoaded();
}

async function play(page: Page) {
  const overlayPlay = page.locator('div[class*="z-[102]"] div.pointer-events-auto').first();
  await overlayPlay.waitFor({ state: 'visible', timeout: 15_000 });
  await overlayPlay.click();
}

async function openNotes(page: Page) {
  await page.getByRole('button', { name: 'Toggle chat' }).click();
  await page.getByRole('tab', { name: 'Notes' }).click();
}

function noteLine(page: Page, text: string) {
  return page
    .getByRole('tabpanel')
    .getByRole('button')
    .filter({ hasText: text.slice(0, 30) })
    .first();
}

test.describe('lecture marks (GTP DG4)', () => {
  test.setTimeout(120_000);

  test('reveal shows the step only when it plays; annotate and a subpart target are drawn', async ({
    page,
  }) => {
    await openStage(page);
    await expect(equation(page)).toBeAttached({ timeout: 15_000 });
    await expect(step(page)).not.toBeAttached();
    await play(page);
    await expect(step(page)).toBeAttached({ timeout: 10_000 });
    await expect(mark(page, 'annotate-underline').first()).toBeAttached({ timeout: 5_000 });
    await expect(mark(page, 'spotlight-target').first()).toBeAttached({ timeout: 5_000 });
    const whole = await equation(page).boundingBox();
    const subpart = await mark(page, 'spotlight-target').first().boundingBox();
    expect(whole && subpart).toBeTruthy();
    // The highlight surrounds "2x + 3", not the whole line.
    expect(subpart!.width).toBeLessThan(whole!.width / 2);
    expect(subpart!.x).toBeGreaterThanOrEqual(whole!.x - 10);
  });

  test('a seek back before the reveal hides the step and drops the marks', async ({ page }) => {
    await openStage(page);
    await play(page);
    await expect(step(page)).toBeAttached({ timeout: 10_000 });
    await page.keyboard.press(' '); // pause, so the notes lines stay put
    await openNotes(page);
    await noteLine(page, LINE_0).click();
    await expect(step(page)).not.toBeAttached({ timeout: 5_000 });
    await expect(mark(page, 'annotate-underline')).toHaveCount(0);
    await noteLine(page, LINE_2).click(); // after the reveal: the prefix shows it again
    await expect(step(page)).toBeAttached({ timeout: 5_000 });
    await expect(mark(page, 'annotate-underline').first()).toBeAttached({ timeout: 5_000 });
  });
});
