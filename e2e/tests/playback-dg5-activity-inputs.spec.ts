import { test, expect } from '../fixtures/base';
import {
  DG5_FORMATIVE,
  dg5Feedback,
  dg5Panel,
  openDg5Stage,
  playDg5Stage,
} from '../fixtures/dg5-classroom';
import type { Page } from '@playwright/test';

/**
 * GTP DG5 (WP4 T2, WP5) in a real browser: one in-slide activity per input type, each
 * answered in the panel over the slide while the lecture waits.
 *
 * - `choice` (deterministic): the right option → "Your answer is correct."
 * - `true_false` (deterministic): the wrong value → "not correct this time".
 * - `numeric` (deterministic) typed in Arabic-Indic digits (٥) → correct.
 * - `free_text` on an `ack` pattern (prediction) → acknowledged, never judged.
 * Every feedback carries the formative note; "Continue" resumes the lecture.
 *
 * Preview surface (a local classroom, not a learner grant): the action carries its key, so
 * the panel evaluates in the browser. Written, not run in this change (GTP DG5 run 2).
 */

const STAGE_ID = 'gtp-dg5-e2e-inputs';

const ACTIONS = [
  { id: 's0', type: 'speech', text: 'Intro.' },
  {
    id: 'a-choice',
    type: 'activity',
    pattern: 'decision_making',
    prompt: 'Which process happens when vapour cools?',
    inputType: 'choice',
    options: [
      { label: 'Evaporation', value: 'A' },
      { label: 'Condensation', value: 'B' },
    ],
    evaluation: 'deterministic',
    key: { kind: 'choice', values: ['B'] },
  },
  { id: 's1', type: 'speech', text: 'Next one.' },
  {
    id: 'a-tf',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'Four is an odd number.',
    inputType: 'true_false',
    evaluation: 'deterministic',
    key: { kind: 'true_false', value: false },
  },
  { id: 's2', type: 'speech', text: 'Next one.' },
  {
    id: 'a-num',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'What is 2 + 3?',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '5' },
  },
  { id: 's3', type: 'speech', text: 'Next one.' },
  {
    id: 'a-text',
    type: 'activity',
    pattern: 'prediction',
    prompt: 'What do you expect to happen?',
    inputType: 'free_text',
    evaluation: 'ack',
  },
  { id: 's4', type: 'speech', text: 'Done.' },
];

async function submitAndContinue(page: Page, expected: string) {
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(dg5Feedback(page)).toContainText(expected);
  await expect(dg5Feedback(page)).toContainText(DG5_FORMATIVE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(dg5Panel(page)).toBeHidden({ timeout: 10_000 });
}

test.describe('DG5 activity inputs', () => {
  test.setTimeout(120_000);

  test('choice, true/false, numeric (Arabic digits) and an acknowledged prediction', async ({
    page,
  }) => {
    await openDg5Stage(page, STAGE_ID, ACTIONS);
    await playDg5Stage(page);

    // choice: the right option.
    await expect(dg5Panel(page)).toBeVisible({ timeout: 20_000 });
    await expect(dg5Panel(page)).toContainText('Which process happens when vapour cools?');
    await dg5Panel(page).getByRole('radio', { name: 'Condensation' }).click();
    await submitAndContinue(page, 'Your answer is correct.');

    // true/false: the wrong value is incorrect, never more.
    await expect(dg5Panel(page)).toBeVisible({ timeout: 20_000 });
    await dg5Panel(page).getByRole('radio', { name: 'True' }).click();
    await submitAndContinue(page, 'Your answer is not correct this time.');

    // numeric in Arabic-Indic digits.
    await expect(dg5Panel(page)).toBeVisible({ timeout: 20_000 });
    await dg5Panel(page).locator('input').fill('٥');
    await submitAndContinue(page, 'Your answer is correct.');

    // a prediction is acknowledged, never judged.
    await expect(dg5Panel(page)).toBeVisible({ timeout: 20_000 });
    await dg5Panel(page).locator('textarea').fill('It turns into water.');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(dg5Feedback(page)).toContainText('Your prediction is noted.');
    await expect(dg5Feedback(page)).not.toContainText('correct');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(dg5Panel(page)).toBeHidden({ timeout: 10_000 });
  });
});
