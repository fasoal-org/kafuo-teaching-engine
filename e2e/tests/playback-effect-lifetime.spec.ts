import { test, expect } from '../fixtures/base';
import { createSettingsStorage } from '../fixtures/test-data/settings';
import { ClassroomPage } from '../pages/classroom.page';
import type { Page } from '@playwright/test';

/**
 * DG1-WP2 T6 (FR-DG1-03/04): the playback matrix for spotlight lifetime in a real
 * browser. TTS is off, so every speech runs on the no-audio reading timer (240 ms per
 * word) — the "unavailable audio" path. The spotlight is observed through its overlay
 * mask (`#mask-<elementId>`, `SpotlightOverlay.tsx`).
 *
 * Bootstrap: POST the one-slide classroom through the file-backed `/api/classroom`
 * route (as `classroom-complete-adaptive.spec.ts` does), then open the id it returns.
 *
 * Timeline of the seeded slide (1×): s0 0–2.0 s · spotlight at 2.0 s · s2 2.0–9.2 s
 * (30 words) · s3 9.2–11.6 s · s4 11.6–14.0 s. Before WP2 the spotlight cleared at
 * 7.0 s (a flat 5 s); now it stays until s2 ends at 9.2 s.
 */

const STAGE_ID = 'effect-lifetime-e2e';
const ELEMENT_ID = 'el-spot';
const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(' ');
const LINE_2 = `${words(29, 'second')} line.`;
const LINE_3 = `${words(9, 'third')} line.`;
const LINE_4 = `${words(9, 'fourth')} line.`;

const CLASSROOM_PAYLOAD = {
  stage: {
    id: STAGE_ID,
    name: 'Effect lifetime e2e',
    description: 'DG1-WP2 spotlight lifetime fixture',
    createdAt: 1785900000000,
    updatedAt: 1785900000000,
    generatedAgentConfigs: [{ id: 'agent-1', name: 'Agent 1', priority: 1 }],
  },
  scenes: [
    {
      id: `${STAGE_ID}-s0`,
      stageId: STAGE_ID,
      type: 'slide',
      title: 'Spotlight slide',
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
              id: ELEMENT_ID,
              content: 'Spotlight target',
              left: 50,
              top: 50,
              width: 900,
              height: 100,
            },
          ],
        },
      },
      actions: [
        { id: 'act-s0', type: 'speech', text: 'Intro.' },
        { id: 'act-spot', type: 'spotlight', elementId: ELEMENT_ID },
        { id: 'act-s2', type: 'speech', text: LINE_2 },
        { id: 'act-s3', type: 'speech', text: LINE_3 },
        { id: 'act-s4', type: 'speech', text: LINE_4 },
      ],
    },
  ],
};

const spotlight = (page: Page) => page.locator(`[id="mask-${ELEMENT_ID}"]`);

async function openStage(page: Page): Promise<string> {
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
  return id;
}

async function play(page: Page) {
  const overlayPlay = page.locator('div[class*="z-[102]"] div.pointer-events-auto').first();
  await overlayPlay.waitFor({ state: 'visible', timeout: 15_000 });
  await overlayPlay.click();
}

/** Open the chat panel on its Notes tab, where each speech line is a seek button. */
async function openNotes(page: Page) {
  await page.getByRole('button', { name: 'Toggle chat' }).click();
  await page.getByRole('tab', { name: 'Notes' }).click();
}

/** A lecture-notes line, found by its text; clicking it seeks there. */
function noteLine(page: Page, text: string) {
  return page
    .getByRole('tabpanel')
    .getByRole('button')
    .filter({ hasText: text.slice(0, 30) })
    .first();
}

test.describe('spotlight lifetime (DG1-WP2)', () => {
  test.setTimeout(120_000);

  test('stays through its following sentence, past the old 5 s, and clears after it', async ({
    page,
  }) => {
    await openStage(page);
    await play(page);
    await expect(spotlight(page)).toBeAttached({ timeout: 15_000 });
    const seenAt = Date.now();
    // 6 s after it appeared: the old rule cleared it at 5 s; s2 still has ~1.2 s to run.
    await page.waitForTimeout(6000 - (Date.now() - seenAt));
    await expect(spotlight(page)).toBeAttached();
    // s2 ends ~7.2 s after the spotlight; s3/s4 are not its sentence.
    await expect(spotlight(page)).not.toBeAttached({ timeout: 5_000 });
    expect(Date.now() - seenAt).toBeGreaterThan(6500);
  });

  test('survives a 6 s pause and clears at the end of its sentence after resume', async ({
    page,
  }) => {
    await openStage(page);
    await play(page);
    await expect(spotlight(page)).toBeAttached({ timeout: 15_000 });
    await page.waitForTimeout(1000);
    await page.keyboard.press(' '); // pause
    await page.waitForTimeout(6000);
    await expect(spotlight(page)).toBeAttached();
    const resumedAt = Date.now();
    await page.keyboard.press(' '); // resume; ~6.2 s of s2 remain
    await page.waitForTimeout(4000);
    await expect(spotlight(page)).toBeAttached();
    await expect(spotlight(page)).not.toBeAttached({ timeout: 6_000 });
    expect(Date.now() - resumedAt).toBeGreaterThan(5000);
  });

  test('a seek restores the spotlight inside its cue and not beyond it; rapid seeks settle', async ({
    page,
  }) => {
    await openStage(page);
    await play(page);
    await expect(spotlight(page)).toBeAttached({ timeout: 15_000 });
    await page.keyboard.press(' '); // pause, so the notes lines stay put
    await openNotes(page);

    await noteLine(page, LINE_3).click(); // beyond the cue
    await expect(spotlight(page)).not.toBeAttached({ timeout: 5_000 });

    await noteLine(page, LINE_2).click(); // inside the cue (the spotlight's sentence)
    await expect(spotlight(page)).toBeAttached({ timeout: 5_000 });

    // Rapid seeks: the final target decides.
    await noteLine(page, LINE_3).click();
    await noteLine(page, LINE_2).click();
    await noteLine(page, LINE_4).click();
    await expect(spotlight(page)).not.toBeAttached({ timeout: 5_000 });
    await noteLine(page, LINE_3).click();
    await noteLine(page, LINE_2).click();
    await expect(spotlight(page)).toBeAttached({ timeout: 5_000 });
    // Held while paused: no timer clears it.
    await page.waitForTimeout(6000);
    await expect(spotlight(page)).toBeAttached();
  });

  test('a reload never brings back a stale spotlight beyond its sentence', async ({ page }) => {
    await openStage(page);
    await play(page);
    await expect(spotlight(page)).toBeAttached({ timeout: 15_000 });
    await expect(spotlight(page)).not.toBeAttached({ timeout: 12_000 }); // now in s3 / s4
    await page.reload();
    await new ClassroomPage(page).waitForLoaded();
    await page.waitForTimeout(2000);
    await expect(spotlight(page)).not.toBeAttached();
  });
});
