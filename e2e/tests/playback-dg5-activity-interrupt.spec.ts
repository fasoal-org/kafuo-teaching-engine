import { test, expect } from '../fixtures/base';
import { dg5Feedback, dg5Panel, openDg5Stage, playDg5Stage } from '../fixtures/dg5-classroom';

/**
 * GTP DG5 (WP2 T3, WP5 T3) in a real browser: an interrupted activity.
 *
 * - A reload while the activity is open returns to the same activity with the draft kept
 *   (the runtime state is persisted per viewer).
 * - A help rung opened before the reload stays open after it.
 * - The answer is then submitted and graded as usual.
 *
 * Written, not run in this change (GTP DG5 run 2).
 */

const STAGE_ID = 'gtp-dg5-e2e-interrupt';

const ACTIONS = [
  { id: 's0', type: 'speech', text: 'Intro.' },
  {
    id: 'a-open',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'What is 6 + 3?',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '9' },
    timer: { durationMs: 120_000 },
    help: { hint: 'Count on from six.', explanation: 'Six and three make nine.' },
  },
  { id: 's1', type: 'speech', text: 'After the activity.' },
];

test.describe('DG5 activity interruption', () => {
  test.setTimeout(120_000);

  test('a reload keeps the draft and the opened hint; the answer is then graded', async ({
    page,
  }) => {
    await openDg5Stage(page, STAGE_ID, ACTIONS);
    await playDg5Stage(page);

    const panel = dg5Panel(page);
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.locator('input').fill('9');
    await page.getByRole('button', { name: 'Hint' }).click();
    await expect(page.getByTestId('dg5-activity-help')).toContainText('Count on from six.');

    await page.reload();
    await playDg5Stage(page);
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await expect(panel.locator('input')).toHaveValue('9');
    await expect(page.getByTestId('dg5-activity-help')).toContainText('Count on from six.');

    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(dg5Feedback(page)).toContainText('Your answer is correct.');
    // The explanation is offered only after the attempt.
    await expect(dg5Feedback(page)).not.toContainText('Six and three make nine.');
  });
});
