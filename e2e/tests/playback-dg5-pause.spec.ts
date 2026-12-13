import { test, expect } from '../fixtures/base';
import { openDg5Stage, playDg5Stage } from '../fixtures/dg5-classroom';

/**
 * GTP DG5 (WP1) in a real browser: authored pauses.
 *
 * - A `resume: 'learner'` pause shows its purpose and waits until the learner continues.
 * - A `resume: 'auto'` pause continues by itself after its duration (wall-clock).
 *
 * Written, not run in this change (GTP DG5 run 2).
 */

const STAGE_ID = 'gtp-dg5-e2e-pause';

const ACTIONS = [
  { id: 's0', type: 'speech', text: 'Intro.' },
  { id: 'p-learner', type: 'pause', purpose: 'thinking', resume: 'learner' },
  { id: 's1', type: 'speech', text: 'After the learner pause.' },
  { id: 'p-auto', type: 'pause', purpose: 'observation', resume: 'auto', durationMs: 2_000 },
  { id: 's2', type: 'speech', text: 'After the automatic pause.' },
];

test.describe('DG5 authored pauses', () => {
  test.setTimeout(120_000);

  test('a learner pause waits for Continue; an automatic pause resumes by itself', async ({
    page,
  }) => {
    await openDg5Stage(page, STAGE_ID, ACTIONS);
    await playDg5Stage(page);

    const pause = page.getByTestId('dg5-authored-pause');
    await expect(pause).toBeVisible({ timeout: 20_000 });
    await expect(pause).toHaveAttribute('data-resume', 'learner');
    await expect(pause).toContainText('Take a moment to think');
    // Still waiting after a while: the learner decides.
    await page.waitForTimeout(3_000);
    await expect(pause).toBeVisible();
    await pause.getByRole('button', { name: 'Continue' }).click();
    await expect(pause).toBeHidden({ timeout: 10_000 });

    // The automatic pause ends on its own and the lecture reaches the last line.
    await expect(page.getByText('After the automatic pause.').first()).toBeVisible({
      timeout: 30_000,
    });
  });
});
