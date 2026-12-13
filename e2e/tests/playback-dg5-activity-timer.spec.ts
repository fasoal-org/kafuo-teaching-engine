import { test, expect } from '../fixtures/base';
import { dg5Feedback, dg5Panel, openDg5Stage, playDg5Stage } from '../fixtures/dg5-classroom';

/**
 * GTP DG5 (WP2) in a real browser: an activity-scoped timer.
 *
 * - The timer shows while the learner answers; "More time" extends it once (the draft is
 *   kept) and is then offered no more (`maxExtensions: 1`).
 * - Expiry ends the attempt with no answer: "Time is up" and the time-out feedback, never
 *   "not correct". Nothing is released by the expiry; "Continue" resumes the lecture.
 *
 * Written, not run in this change (GTP DG5 run 2).
 */

const STAGE_ID = 'gtp-dg5-e2e-timer';

const ACTIONS = [
  { id: 's0', type: 'speech', text: 'Intro.' },
  {
    id: 'a-timed',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'What is 4 + 4?',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '8' },
    timer: { durationMs: 4_000, extensionMs: 3_000, maxExtensions: 1 },
  },
  { id: 's1', type: 'speech', text: 'After the timer.' },
];

test.describe('DG5 activity timer', () => {
  test.setTimeout(120_000);

  test('more time once, then expiry with no answer (never wrong)', async ({ page }) => {
    await openDg5Stage(page, STAGE_ID, ACTIONS);
    await playDg5Stage(page);

    const panel = dg5Panel(page);
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await expect(panel).toHaveAttribute('data-phase', 'answering');
    await expect(page.getByTestId('dg5-activity-timer')).toBeVisible();

    await panel.locator('input').fill('7');
    await page.getByRole('button', { name: 'More time' }).click();
    // One extension only.
    await expect(page.getByRole('button', { name: 'More time' })).toHaveCount(0);
    // The draft survives the extension.
    await expect(panel.locator('input')).toHaveValue('7');

    // 4 s + 3 s, with margin.
    await expect(panel).toHaveAttribute('data-phase', 'timed_out', { timeout: 15_000 });
    await expect(panel).toContainText('Time is up');
    await expect(dg5Feedback(page)).toContainText(
      'Time ran out with no answer; it does not count against you.',
    );
    await expect(dg5Feedback(page)).not.toContainText('not correct');

    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(panel).toBeHidden({ timeout: 10_000 });
  });
});
