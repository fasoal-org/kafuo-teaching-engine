import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import { createSettingsStorage } from './test-data/settings';
import { ClassroomPage } from '../pages/classroom.page';

/**
 * GTP DG5 e2e: one local "GTP DG5 e2e" classroom with a single slide carrying the given
 * actions, posted through `/api/classroom` (as `playback-dg4-lecture-marks.spec.ts` does)
 * and opened with TTS off (every speech runs on the reading timer) and autoplay off.
 */
export async function openDg5Stage(page: Page, stageId: string, actions: unknown[]): Promise<void> {
  await page.addInitScript(
    (settings) => {
      localStorage.setItem('maic:account:settings-storage', settings);
    },
    createSettingsStorage({ autoPlayLecture: false, ttsEnabled: false }),
  );
  const response = await page.request.post('/api/classroom', {
    data: {
      stage: {
        id: stageId,
        name: 'GTP DG5 e2e',
        description: 'GTP DG5 interactive actions fixture',
        createdAt: 1785900000000,
        updatedAt: 1785900000000,
        generatedAgentConfigs: [{ id: 'agent-1', name: 'Agent 1', priority: 1 }],
      },
      scenes: [
        {
          id: `${stageId}-s0`,
          stageId,
          type: 'slide',
          title: 'DG5 slide',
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
                  id: 'el-title',
                  content: '<p>DG5</p>',
                  left: 50,
                  top: 50,
                  width: 900,
                  height: 100,
                },
              ],
            },
          },
          actions,
        },
      ],
    },
  });
  expect(response.ok()).toBe(true);
  const { id } = (await response.json()) as { id: string };
  const classroom = new ClassroomPage(page);
  await classroom.goto(id);
  await classroom.waitForLoaded();
}

/** Starts the lecture from the overlay play control. */
export async function playDg5Stage(page: Page): Promise<void> {
  const overlayPlay = page.locator('div[class*="z-[102]"] div.pointer-events-auto').first();
  await overlayPlay.waitFor({ state: 'visible', timeout: 15_000 });
  await overlayPlay.click();
}

export const dg5Panel = (page: Page) => page.getByTestId('dg5-activity-panel');
export const dg5Feedback = (page: Page) => page.getByTestId('dg5-activity-feedback');
export const DG5_FORMATIVE = 'Practice: this does not count toward a grade or mastery.';
