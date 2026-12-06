import { mkdir } from 'node:fs/promises';

import { request as playwrightRequest, type APIRequestContext, type Page } from '@playwright/test';
import { Pool } from 'pg';

import { test, expect } from '../fixtures/base';
import { startKafuoStub, type KafuoStub } from '../fixtures/gtp11-kafuo-stub';
import {
  journeyAccessCompatibility,
  journeyAssessmentRecovery,
  journeyGovernedEditing,
  journeyIdentitySwitching,
  journeyProtectedAttemptToRelease,
  journeyProtectedMedia,
  journeyRecognitionEvidence,
  journeyTaskGrading,
  type JourneyContext,
  type Transport,
} from '../fixtures/gtp11-journeys';
import {
  assertPrivateDatabase,
  F7_SECRET,
  F7_SOLUTION_ELEMENT,
  seedF7Packages,
  type F7Packages,
} from '../fixtures/gtp11-stack';
import { createSettingsStorage } from '../fixtures/test-data/settings';
import { mintStaffPreviewGrant, useDisposableGrantSecret } from '../fixtures/signed-grants';
import { ClassroomPage } from '../pages/classroom.page';
import { TEACHING_PACKAGE_GRANT_COOKIE } from '../../lib/server/teaching-package/editor-grant';

/**
 * GTP fix-plan V1.1 F7: the connected signed journeys (plan §10.2), browser layer, through a
 * separately started TE on the private stack. The SAME journeys run headless now
 * (`tests/teaching-package/gtp11-f7-journeys.pg.test.ts`, 11 green); this file adds what
 * needs a server and a page.
 *
 * Start the stack first (scratch config `playwright.gtp11.*.config.mjs`, one worker), e.g.:
 *
 *   env PORT=3002 DATABASE_URL=<private gtp11_te URL> \
 *       OPENMAIC_CLASSROOMS_DIR=<scratch>/classrooms-f7 \
 *       TEACHING_PACKAGE_GRANT_SECRET=<disposable secret> \
 *       TEACHING_ENGINE_SERVICE_KEY=<disposable key> \
 *       TEACHING_ENGINE_WEBHOOK_SECRET=<disposable secret> \
 *       KAFUO_INTEGRATION_BASE_URL=http://127.0.0.1:<stub port>/internal/teaching-engine \
 *       OPENAI_BASE_URL=http://127.0.0.1:<stub port>/paid \
 *       NEXT_PUBLIC_PI_CHAT_ENABLED=true pnpm dev
 *
 * with NO provider keys, then run with the same values in `GTP11_DATABASE_URL`,
 * `GTP11_CLASSROOMS_DIR`, `GTP11_GRANT_SECRET`, `GTP11_SERVICE_KEY`, `GTP11_WEBHOOK_SECRET`,
 * `GTP11_STUB_PORT` (this file starts the Kafuo stub on that port). Without them the signed
 * journeys skip; the dynamic visual playback journey needs only the TE.
 *
 * Not here, by decision: the live Help and Pi turns (F3) need the model seam, which a
 * separately started server does not have (no OpenAI-compatible stub): they run headless.
 * D1 (adaptive teaching) is on staging; its SERVER halves now run headless
 * (`gtp11-f7-journeys.pg.test.ts`: `journeyAdaptiveRecheck`, `journeyHelpReturnsToActivity`,
 * `journeyRetakeAndLateSettlement`, F4-review M2). The browser halves below (the engine
 * playing the armed recheck after the panel's decision, the panel returning to the activity
 * after Help, the pending verdict in the panel) stay `fixme`: a pending browser gate.
 */

const env = {
  db: process.env.GTP11_DATABASE_URL,
  classroomsDir: process.env.GTP11_CLASSROOMS_DIR,
  secret: process.env.GTP11_GRANT_SECRET,
  serviceKey: process.env.GTP11_SERVICE_KEY,
  webhookSecret: process.env.GTP11_WEBHOOK_SECRET,
  stubPort: Number(process.env.GTP11_STUB_PORT ?? 0),
};
const stackReady = Boolean(
  env.db && env.classroomsDir && env.secret && env.serviceKey && env.webhookSecret && env.stubPort,
);

function httpTransport(api: APIRequestContext): Transport {
  return {
    async call(method, path, init = {}) {
      const headers: Record<string, string> = { ...(init.headers ?? {}) };
      if (init.cookie) headers.cookie = init.cookie;
      const response = await api.fetch(path, {
        method,
        headers,
        ...(init.body !== undefined ? { data: init.body } : {}),
        maxRedirects: 0,
      });
      return {
        status: response.status(),
        headers: response.headers(),
        text: await response.text(),
      };
    },
  };
}

test.describe('GTP11 F7 signed journeys over HTTP (TE + Kafuo stub + private PG)', () => {
  test.skip(!stackReady, 'needs the signed stack: see the file header');
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(120_000);

  let api: APIRequestContext;
  let stub: KafuoStub;
  let pool: Pool;
  let packages: F7Packages;
  let restoreSecret: () => void;
  const ctx = (): JourneyContext => ({
    transport: httpTransport(api),
    stub,
    packages,
    serviceKey: env.serviceKey!,
  });

  test.beforeAll(async ({ baseURL }) => {
    const url = assertPrivateDatabase(env.db);
    // The seeding store resolves its pool from DATABASE_URL: the private database only.
    process.env.DATABASE_URL = url;
    restoreSecret = useDisposableGrantSecret(env.secret).restore;
    stub = await startKafuoStub({ secret: env.webhookSecret!, port: env.stubPort });
    pool = new Pool({ connectionString: url, max: 3 });
    await mkdir(env.classroomsDir!, { recursive: true });
    packages = await seedF7Packages(pool as never, `pw-${Date.now().toString(36)}`, {
      classroomsDir: env.classroomsDir,
    });
    api = await playwrightRequest.newContext({ baseURL });
  });

  test.afterAll(async () => {
    restoreSecret?.();
    await api?.dispose();
    await stub?.close();
    await pool?.end();
  });

  test.afterEach(() => {
    // Every journey: nothing paid, every backend call correctly signed.
    expect(stub.paidCalls).toBe(0);
    expect(stub.badSignatures).toBe(0);
  });

  test('A+B+C+E: protected attempt → task grading → authorized release → timed reveal', async () => {
    await journeyProtectedAttemptToRelease(ctx());
  });
  test('A: version and access compatibility (g5.v16 staff preview only, pinned unchanged)', async () => {
    await journeyAccessCompatibility(ctx());
  });
  test('A: direct protected-media access', async () => {
    await journeyProtectedMedia(ctx());
  });
  test('B: learner identity switching', async () => {
    await journeyIdentitySwitching(ctx());
  });
  test('B: assessment recovery', async () => {
    await journeyAssessmentRecovery(ctx());
  });
  test('C: task-specific grading', async () => {
    await journeyTaskGrading(ctx());
  });
  test('D2: governed authoring and editing', async () => {
    await journeyGovernedEditing(ctx());
  });
  test('D3: recognition evidence (recorded only, never from correctness alone)', async () => {
    await journeyRecognitionEvidence(ctx());
  });

  test('A in the page: the held scene shows no solution to a staff-preview learner', async ({
    page,
    baseURL,
  }) => {
    const grant = mintStaffPreviewGrant(packages.v16.target);
    await page.context().addCookies([
      {
        name: TEACHING_PACKAGE_GRANT_COOKIE,
        value: encodeURIComponent(JSON.stringify([grant.token])),
        url: baseURL!,
      },
    ]);
    await page.addInitScript(
      (settings) => localStorage.setItem('maic:account:settings-storage', settings),
      createSettingsStorage({ autoPlayLecture: false, ttsEnabled: false }),
    );
    const classroom = new ClassroomPage(page);
    await classroom.goto(packages.v16.target.stageId);
    await classroom.waitForLoaded();
    const content = await page.content();
    expect(content).not.toContain(F7_SECRET);
    expect(content).not.toContain(F7_SOLUTION_ELEMENT);
    // The page read the Stage as this learner (the access check ran on the stub).
    expect(stub.callsTo('/learner-access/check')).toBeGreaterThan(0);
  });
});

// F4-review M2: D1 is landed; these are the browser halves (server halves run headless).
test.describe('GTP11 F7 pending: D1 adaptive teaching (browser half) and F3 over HTTP', () => {
  test.fixme('D1: a wrong choice with an authored rationale → remediation → recheck → continue', () => {});
  test.fixme('D1: a Help request returns playback to the same activity', () => {});
  test.fixme('D1: uncertain grading keeps the answer pending and is never treated as misunderstanding', () => {});
  test.fixme('F3 over HTTP: live Help and Pi turns need an OpenAI-compatible model stub at the provider base URL', () => {});
});

// ── E: dynamic visual playback (TE only; local classroom, TTS off) ──────────────────────

const STAGE_ID = 'gtp11-f7-until-e2e';
const STEP_ID = 'el-step';
const EQUATION_ID = 'el-eq';
const words = (n: number, w: string) => Array.from({ length: n }, () => w).join(' ');
const LINE_0 = 'Intro.';
const LINE_1 = `${words(9, 'first')} line.`;
const LINE_2 = `${words(9, 'second')} line.`;
const LINE_3 = `${words(9, 'third')} line.`;

/**
 * Timeline (1×, 240 ms per word, floor 2 s): s0 0–2.0 s · reveal + circle (until s2) at
 * 2.0 s · s1 2.0–4.4 s · s2 4.4–6.8 s (the step re-hides, the circle ends) · s3 6.8–9.2 s.
 */
const UNTIL_PAYLOAD = {
  stage: {
    id: STAGE_ID,
    name: 'GTP11 F7 until e2e',
    description: 'GTP V1.1 E1 selective removal fixture',
    createdAt: 1785900000000,
    updatedAt: 1785900000000,
    generatedAgentConfigs: [{ id: 'agent-1', name: 'Agent 1', priority: 1 }],
  },
  scenes: [
    {
      id: `${STAGE_ID}-s0`,
      stageId: STAGE_ID,
      type: 'slide',
      title: 'Until slide',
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
              content: '<p>The line is y = 2x + 3.</p>',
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
        { id: 'act-reveal', type: 'reveal', elementIds: [STEP_ID], until: 'act-s2' },
        {
          id: 'act-circle',
          type: 'annotate',
          elementId: EQUATION_ID,
          mark: 'circle',
          until: 'act-s2',
        },
        { id: 'act-s1', type: 'speech', text: LINE_1 },
        { id: 'act-s2', type: 'speech', text: LINE_2 },
        { id: 'act-s3', type: 'speech', text: LINE_3 },
      ],
    },
  ],
};

const step = (page: Page) => page.locator(`[id="screen-element-${STEP_ID}"]`);
const circle = (page: Page) => page.locator('[data-lecture-mark="annotate-circle"]');

async function openUntilStage(page: Page): Promise<void> {
  await page.addInitScript(
    (settings) => localStorage.setItem('maic:account:settings-storage', settings),
    createSettingsStorage({ autoPlayLecture: false, ttsEnabled: false }),
  );
  const response = await page.request.post('/api/classroom', { data: UNTIL_PAYLOAD });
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

function noteLine(page: Page, text: string) {
  return page
    .getByRole('tabpanel')
    .getByRole('button')
    .filter({ hasText: text.slice(0, 30) })
    .first();
}

test.describe('E: dynamic visual playback — selective removal (E1 until)', () => {
  test.setTimeout(120_000);

  test('the step and the circle show at their cue and are removed when the until speech starts', async ({
    page,
  }) => {
    await openUntilStage(page);
    await expect(step(page)).not.toBeAttached();
    await play(page);
    await expect(step(page)).toBeAttached({ timeout: 10_000 });
    await expect(circle(page).first()).toBeAttached({ timeout: 5_000 });
    await expect(step(page)).not.toBeAttached({ timeout: 10_000 });
    await expect(circle(page)).toHaveCount(0);
  });

  test('seek restores the marks between the cue and the until, and never after it', async ({
    page,
  }) => {
    await openUntilStage(page);
    await play(page);
    await expect(step(page)).toBeAttached({ timeout: 10_000 });
    await page.keyboard.press(' ');
    await page.getByRole('button', { name: 'Toggle chat' }).click();
    await page.getByRole('tab', { name: 'Notes' }).click();
    await noteLine(page, LINE_3).click();
    await expect(step(page)).not.toBeAttached({ timeout: 5_000 });
    await expect(circle(page)).toHaveCount(0);
    await noteLine(page, LINE_1).click();
    await expect(step(page)).toBeAttached({ timeout: 5_000 });
    await expect(circle(page).first()).toBeAttached({ timeout: 5_000 });
    await noteLine(page, LINE_2).click();
    await expect(step(page)).not.toBeAttached({ timeout: 5_000 });
    await expect(circle(page)).toHaveCount(0);
  });
});
