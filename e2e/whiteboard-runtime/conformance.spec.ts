import { expect, test, type BrowserContext } from '@playwright/test';

import {
  expectParity,
  fixtures,
  installCapture,
  openReference,
  openRuntime,
  send,
  serveDocuments,
  type PinnedStep,
} from './pinned-player-fixture';

async function driveFixture(
  context: BrowserContext,
  episodeId: string,
  mutate?: (steps: PinnedStep[]) => void,
) {
  await serveDocuments(context);
  const reference = await context.newPage();
  const runtime = await context.newPage();
  const run = await openReference(reference, episodeId);
  const runtimeRun = structuredClone(run);
  mutate?.(runtimeRun.steps);
  await openRuntime(runtime, runtimeRun);
  await Promise.all([reference.evaluate(installCapture), runtime.evaluate(installCapture)]);

  expectParity(
    await reference.evaluate('window.conformanceCapture.snapshot()'),
    await runtime.evaluate('window.conformanceCapture.snapshot()'),
    `${episodeId} initial board`,
  );
  for (let index = run.atStep; index < run.steps.length; index += 1) {
    const step = run.steps[index]!;
    const start = `window.conformanceCapture.start(${JSON.stringify(step)}, ${index + 1})`;
    await Promise.all([reference.evaluate(start), runtime.evaluate(start)]);
    const [, messages] = await Promise.all([
      reference.evaluate('(async () => { await playStep(cursor, TOKEN); cursor++; })()'),
      send(runtime, 'sentence', {
        episodeId,
        sentenceId: `sentence-${index + 1}`,
        episodeTimeMs: 0,
      }),
    ]);
    expect(messages).toContainEqual(
      expect.objectContaining({ kind: 'painted', episodeId, sentenceId: `sentence-${index + 1}` }),
    );
    expectParity(
      await reference.evaluate('window.conformanceCapture.stop()'),
      await runtime.evaluate('window.conformanceCapture.stop()'),
      `${episodeId} step ${index + 1}`,
    );
  }
}

for (const fixture of fixtures) {
  test(`${fixture.id} matches the pinned player`, async ({ context }) => {
    await driveFixture(context, fixture.id);
  });
}

test('detects a changed stroke width', async ({ context }) => {
  await expect(
    driveFixture(context, 'r1-quadratic', (steps) => {
      steps.flatMap(({ ops }) => ops).find(({ id }) => id === 'box')!.width = 11;
    }),
  ).rejects.toThrow(/step 5 (state|step-end SVG)/);
});

test('detects a missing arrow head', async ({ context }) => {
  await expect(
    driveFixture(context, 'r1-quadratic', (steps) => {
      delete steps.flatMap(({ ops }) => ops).find(({ id }) => id === 'xaxis')!.arrow;
    }),
  ).rejects.toThrow(/step 6 (state|step-end SVG)/);
});

test('detects a changed erase target', async ({ context }) => {
  await expect(
    driveFixture(context, 'r1-quadratic', (steps) => {
      steps.flatMap(({ ops }) => ops).find(({ op }) => op === 'erase')!.ids = ['f2', 'faster'];
    }),
  ).rejects.toThrow(/step 3 state/);
});
