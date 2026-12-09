import { mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ensureDocumentSchema } from '@openmaic/storage/document/pg';
import type { Page, Request as PageRequest, Response as PageResponse } from '@playwright/test';
import { Pool } from 'pg';

import { test, expect } from '../fixtures/base';
import { startKafuoStub, type KafuoStub } from '../fixtures/gtp11-kafuo-stub';
import { assertPrivateDatabase } from '../fixtures/gtp11-stack';
import { useDisposableGrantSecret } from '../fixtures/signed-grants';
import { createSettingsStorage } from '../fixtures/test-data/settings';
import {
  boardSceneOf,
  LEGACY_SCENE_ID,
  loadStoredRows,
  mintStaffPreviewClaimGrant,
  probeWhiteboardTree,
  seedPackageVersion,
  serviceDocumentStore,
  V16,
  WB_CAPABILITIES_HEADER,
  WB_CAPABILITY_TOKEN,
  WB_RUNTIME_EXPANDABLE,
  WB_RUNTIME_HEADER,
  WB_STAGES,
  writerFixture,
  type StoredRows,
  type WbGrant,
  type WbTarget,
} from '../fixtures/whiteboard-boards';
import { ClassroomPage } from '../pages/classroom.page';
import { ensureStageMetaSchema } from '../../lib/persistence/stage-meta';
import { ensureTeachingPackageSchema } from '../../lib/persistence/teaching-package';
import { TEACHING_PACKAGE_GRANT_COOKIE } from '../../lib/server/teaching-package/editor-grant';
import { lesson336StoredLegacyBoards } from '../../tests/fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards';

/**
 * Vertical expandable whiteboard, plan v1.4, phase PI: the signed-stub browser journeys of
 * the positive path. A Staff Preview learner session, minted by this file with the shape a
 * redeemed handoff has, opens an approved g5.v16 package in a real browser and the lecture
 * board is delivered, selected and played.
 *
 * A signed-stub journey proves the Teaching Engine's side only. It is not acceptance
 * evidence: whether the backend issues such a handoff is P9's question (plan §7.3).
 *
 * STATUS, 9 December 2026: WRITTEN AND SIZED (`--list`), NEVER EXECUTED. No private database
 * and no branch server existed when it was written. Until it has run, report these journeys
 * as "not executed", and report no headless result in their place.
 *
 * ── How to run ──────────────────────────────────────────────────────────────────────────
 *
 * The journeys need a Teaching Engine started from a build that holds the delivery series
 * and the guard series (code state S2 of plan §9.2), a private PostgreSQL database, and the
 * out-of-process backend stub this file starts. Nothing here may reach a real provider.
 *
 * 1. A private, empty database named exactly `gtp11_te` (any other name is refused by
 *    `assertPrivateDatabase`). It needs the owner's yes, and it is dropped afterwards:
 *
 *      createdb -h localhost -p 5432 gtp11_te
 *
 * 2. The Teaching Engine, from the integration checkout, on a free port that is NOT 3005
 *    (the owner's own server) and with NO provider configured. Never `pnpm dev`: it is
 *    `next dev -p 3005`. The checkout must hold NONE of the files Next reads: `.env`,
 *    `.env.local`, `.env.development`, `.env.development.local` (a value given on the
 *    command line hides only the names it gives; every other name of such a file stays
 *    live). In `worktrees/OpenMAIC-6` the file `.env.local` is a SYMLINK to the owner's
 *    own file: it must be moved aside for the run, with the owner's yes, and put back
 *    afterwards, or another checkout is used. The process starts from an empty
 *    environment, so that every provider variable is unset:
 *
 *      env -i PATH="$PATH" HOME="$HOME" \
 *        DATABASE_URL=postgres://localhost:5432/gtp11_te \
 *        OPENMAIC_CLASSROOMS_DIR=/private/tmp/wb-pi/classrooms \
 *        TEACHING_PACKAGE_GRANT_SECRET=wb-pi-disposable-grant-secret \
 *        TEACHING_ENGINE_SERVICE_KEY=wb-pi-disposable-service-key \
 *        TEACHING_ENGINE_WEBHOOK_SECRET=wb-pi-disposable-webhook-secret \
 *        KAFUO_INTEGRATION_BASE_URL=http://127.0.0.1:4010/internal/teaching-engine \
 *        OPENAI_BASE_URL=http://127.0.0.1:4010/paid \
 *        NEXT_PUBLIC_PERSISTENCE=1 \
 *        TE_ALLOW_OPEN_ACCESS=1 \
 *        pnpm exec next dev -p 3012
 *
 *    What must be EMPTY or unset in that process, whatever else is set (the names are those
 *    of `.env.example`; `env -i` with no env file gives exactly this):
 *    - `ACCESS_CODE`;
 *    - every key: each `*_API_KEY` (`OPENAI_`, `ANTHROPIC_`, `GOOGLE_`, `GLM_`, `QWEN_`,
 *      `DEEPSEEK_`, `MINIMAX_`, `KIMI_`, `SILICONFLOW_`, `DOUBAO_`, `GROK_`, `TENCENT_`,
 *      `XIAOMI_`, `OPENROUTER_`, `ATLASCLOUD_`, `AZURE_OPENAI_`, `BEDROCK_`, `BAIDU_`,
 *      `TAVILY_`, `BRAVE_`, `EXA_`, `BOCHA_`; `TTS_<PROVIDER>_API_KEY`,
 *      `IMAGE_<PROVIDER>_API_KEY`, `VIDEO_<PROVIDER>_API_KEY`, `ASR_<PROVIDER>_API_KEY`,
 *      `PDF_<PROVIDER>_API_KEY`, `WEB_SEARCH_<PROVIDER>_API_KEY`),
 *      `AWS_BEARER_TOKEN_BEDROCK`, `ALIDOCMIND_ACCESS_KEY_ID`,
 *      `ALIDOCMIND_ACCESS_KEY_SECRET`;
 *    - every base URL but the two given above, because a provider that needs no key is
 *      configured by its URL alone: each `*_BASE_URL` (the same prefixes, and
 *      `OLLAMA_BASE_URL`, `LEMONADE_BASE_URL`, `TTS_LEMONADE_BASE_URL`,
 *      `IMAGE_LEMONADE_BASE_URL`, `ASR_LEMONADE_BASE_URL`, `ASR_FUNASR_BASE_URL`,
 *      `SEARXNG_BASE_URL`, `ALIDOCMIND_BASE_URL`);
 *    - `RENDER_SERVICE_URL`, `KAFUO_GROUNDING_DATABASE_URL`, `TEACHING_ENGINE_WEBHOOK_URL`,
 *      `ASSET_S3_BUCKET` and every other storage credential.
 *
 * 3. A scratch Playwright config OUTSIDE the repository (the root config starts its own
 *    server with `pnpm dev`, so it must not be used): `testDir` = this repository's
 *    `e2e/tests`, `use.baseURL` = `http://localhost:3012`, `workers: 1`, no `webServer`.
 *
 * 4. The run, with the same values (this file starts the stub on the port given):
 *
 *      env GTP11_DATABASE_URL=postgres://localhost:5432/gtp11_te \
 *        GTP11_CLASSROOMS_DIR=/private/tmp/wb-pi/classrooms \
 *        GTP11_GRANT_SECRET=wb-pi-disposable-grant-secret \
 *        GTP11_SERVICE_KEY=wb-pi-disposable-service-key \
 *        GTP11_WEBHOOK_SECRET=wb-pi-disposable-webhook-secret \
 *        GTP11_STUB_PORT=4010 \
 *        pnpm exec playwright test e2e/tests/whiteboard-staff-preview.spec.ts \
 *          -c /private/tmp/wb-pi/playwright.wb-pi.config.mjs
 *
 *    The stub must be listening before the first page asks the backend, so start this run
 *    while the server of step 2 is up; the server needs no restart between runs.
 *
 * 5. Afterwards: stop the server, `dropdb -h localhost -p 5432 gtp11_te`, remove
 *    `/private/tmp/wb-pi`.
 *
 * The environment of step 2 was derived by reading the server's code and the F7 journeys'
 * header (`gtp11-f7-signed-journeys.spec.ts`), and has not been tried: its first run may
 * need one more variable, which is then written here.
 *
 * Without the six `GTP11_*` variables the journeys skip, as the F7 journeys do; CI has no
 * such stack and skips them.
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

/** The base sheet of a lecture board, in logical units. */
const BASE_SHEET = 562.5;

type Stored = Record<string, unknown> & { id: string; type: string };

/** The stored documents written at S2 (W1, W3, W6), under this run's own Stage name. */
function storedRowsFor(target: WbTarget): StoredRows {
  const file = join(process.cwd(), 'e2e/fixtures/whiteboard-stored-documents.s2.json');
  const { rows } = JSON.parse(readFileSync(file, 'utf8')) as { rows: StoredRows };
  const mine: StoredRows = {
    document_stages: rows.document_stages.filter((r) => r.id === WB_STAGES.approved.stageId),
    document_scenes: rows.document_scenes.filter((r) => r.stage_id === WB_STAGES.approved.stageId),
    document_outlines: rows.document_outlines.filter(
      (r) => r.stage_id === WB_STAGES.approved.stageId,
    ),
    stage_meta: rows.stage_meta.filter((r) => r.stage_id === WB_STAGES.approved.stageId),
  };
  return JSON.parse(
    JSON.stringify(mine).split(WB_STAGES.approved.stageId).join(target.stageId),
  ) as StoredRows;
}

/** A stored legacy board of lesson 336 whose slide asks the learner nothing (never held). */
const frozenLegacyBoard = (): Stored[] =>
  lesson336StoredLegacyBoards().find(
    (board) => !board.actions.some((action) => (action.type as string) === 'pause'),
  )!.actions as unknown as Stored[];

/** The Staff Preview session in the page: the grant cookie and its readable companion. */
async function signIn(page: Page, baseURL: string, grant: WbGrant): Promise<void> {
  await page.context().addCookies([
    {
      name: TEACHING_PACKAGE_GRANT_COOKIE,
      value: encodeURIComponent(JSON.stringify([grant.token])),
      url: baseURL,
    },
    {
      name: 'teaching_package_learner_key',
      value: encodeURIComponent(grant.payload.learnerKey),
      url: baseURL,
    },
  ]);
  await page.addInitScript(
    (settings) => localStorage.setItem('maic:account:settings-storage', settings),
    createSettingsStorage({ autoPlayLecture: false, ttsEnabled: false }),
  );
}

/** The lecture board overlay (`components/whiteboard/index.tsx`). */
const boardOverlay = (page: Page) =>
  page.locator('div[class*="z-[120]"]').filter({ has: page.locator('div[dir="ltr"].select-none') });
const sheet = (page: Page) => boardOverlay(page).locator('[data-board-sheet]');
const drawing = (page: Page, elementId: string) =>
  boardOverlay(page).locator(`[id="screen-element-${elementId}"]`);
const sheetHeight = async (page: Page): Promise<number> =>
  Number.parseFloat(await sheet(page).evaluate((node) => (node as HTMLElement).style.height));

async function play(page: Page): Promise<void> {
  const overlayPlay = page.locator('div[class*="z-[102]"] div.pointer-events-auto').first();
  await overlayPlay.waitFor({ state: 'visible', timeout: 15_000 });
  await overlayPlay.click();
}

/** The Notes tab: one button for each narration line; a click is the player's seek. */
async function openNotes(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Toggle chat' }).click();
  await page.getByRole('tab', { name: 'Notes' }).click();
}
const noteLine = (page: Page, text: string) =>
  page
    .getByRole('tabpanel')
    .getByRole('button')
    .filter({ hasText: text.slice(0, 24) })
    .first();

test.describe('Whiteboard: Staff Preview plays the lecture board (signed stubs, positive path)', () => {
  test.skip(!stackReady, 'needs the signed stack: see "How to run" at the top of this file');
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(180_000);

  let stub: KafuoStub;
  let pool: Pool;
  let restoreSecret: () => void;
  let target: WbTarget;
  let documentReads: { capabilities: string | null }[] = [];
  let documentAnswers: { status: number; runtime: string | null }[] = [];

  test.beforeAll(async () => {
    // The journeys are for the tip: the delivery series and the guard series together.
    const tree = probeWhiteboardTree(process.cwd());
    expect(tree.state, `this checkout is ${tree.state}; ${tree.problems.join(' ')}`).toBe('S2');

    const url = assertPrivateDatabase(env.db);
    process.env.DATABASE_URL = url;
    restoreSecret = useDisposableGrantSecret(env.secret).restore;
    stub = await startKafuoStub({ secret: env.webhookSecret!, port: env.stubPort });
    pool = new Pool({ connectionString: url, max: 3 });
    await mkdir(env.classroomsDir!, { recursive: true });

    // One approved g5.v16 package of this run: the stored documents written at S2, loaded
    // as rows, and beside them a stored legacy board of lesson 336.
    const run = `pw-${Date.now().toString(36)}`;
    target = {
      tenantId: `tenant-wbpi-${run}`,
      versionId: `tpv-wbpi-${run}`,
      stageId: `stage-wbpi-${run}`,
    };
    // The rows are loaded as rows, so the tables must exist first (an empty private
    // database has none until the server's first request made them). Idempotent.
    await ensureDocumentSchema(pool as never);
    await ensureStageMetaSchema(pool as never);
    await ensureTeachingPackageSchema(pool as never);
    await loadStoredRows(pool, storedRowsFor(target));
    await serviceDocumentStore(pool).putScene(
      target.stageId,
      boardSceneOf(target.stageId, LEGACY_SCENE_ID, 9, 'درس 336', frozenLegacyBoard()),
    );
    await seedPackageVersion(pool, target, { model: V16, status: 'approved' });
  });

  test.afterAll(async () => {
    restoreSecret?.();
    await stub?.close();
    await pool?.end();
  });

  test.beforeEach(async ({ page, baseURL }) => {
    documentReads = [];
    documentAnswers = [];
    const isDocumentRead = (url: string) =>
      new URL(url).pathname === `/api/persistence/documents/${target.stageId}`;
    page.on('request', (request: PageRequest) => {
      if (request.method() === 'GET' && isDocumentRead(request.url())) {
        documentReads.push({ capabilities: request.headers()[WB_CAPABILITIES_HEADER] ?? null });
      }
    });
    page.on('response', (response: PageResponse) => {
      if (response.request().method() === 'GET' && isDocumentRead(response.url())) {
        documentAnswers.push({
          status: response.status(),
          runtime: response.headers()[WB_RUNTIME_HEADER] ?? null,
        });
      }
    });
    await signIn(page, baseURL!, mintStaffPreviewClaimGrant(target));
  });

  test.afterEach(() => {
    // Every journey: nothing paid, every backend call correctly signed.
    expect(stub.paidCalls).toBe(0);
    expect(stub.badSignatures).toBe(0);
  });

  test('J1: the page’s own document read declares the board, the server selects the runtime, and the board grows below the base sheet', async ({
    page,
  }) => {
    const fixture = writerFixture('W1');
    const classroom = new ClassroomPage(page);
    await classroom.goto(target.stageId);
    await classroom.waitForLoaded();

    // The client's own header, and the server's answer on the same read.
    expect(documentReads.length).toBeGreaterThan(0);
    for (const read of documentReads) {
      expect(read.capabilities?.split(',')).toContain(WB_CAPABILITY_TOKEN);
    }
    expect(documentAnswers[0]).toEqual({ status: 200, runtime: WB_RUNTIME_EXPANDABLE });
    // The read was a learner's: the access check ran on the stub.
    expect(stub.callsTo('/learner-access/check')).toBeGreaterThan(0);

    // The first slide is W1. Its board opens with its first drawing.
    await play(page);
    await expect(drawing(page, 'wb_1')).toBeAttached({ timeout: 30_000 });
    expect(await sheetHeight(page)).toBeCloseTo(BASE_SHEET, 0);

    // By hand (the fixture's states): `wb_6` stands at y 600 to 680, below the base sheet,
    // and the board is then 700.5 high; the last line ends at 960, and the board at 980.5.
    const sixth = fixture.expected.drawings.find((entry) => entry.elementId === 'wb_6')!;
    expect(sixth.y).toBe(600);
    await expect(drawing(page, 'wb_6')).toBeAttached({ timeout: 90_000 });
    expect(await sheetHeight(page)).toBeGreaterThan(BASE_SHEET);
    await expect(drawing(page, 'wb_8')).toBeAttached({ timeout: 60_000 });
    expect(await sheetHeight(page)).toBeCloseTo(980.5, 0);
  });

  test('J2: a seek to the last sentence and back rebuilds the board of each', async ({ page }) => {
    const fixture = writerFixture('W1');
    const classroom = new ClassroomPage(page);
    await classroom.goto(target.stageId);
    await classroom.waitForLoaded();
    await play(page);
    await expect(drawing(page, 'wb_1')).toBeAttached({ timeout: 30_000 });
    await page.keyboard.press(' ');
    await openNotes(page);

    // The sentences of W1, as the Writer wrote them.
    const sentences = fixture.reply.flatMap((item) => (item.type === 'text' ? [item.content] : []));
    const last = sentences[sentences.length - 1]!;
    const third = sentences[2]!;
    // The last sentence: its step starts with all eight drawings on the board.
    await noteLine(page, last).click();
    await expect(drawing(page, 'wb_8')).toBeAttached({ timeout: 15_000 });
    expect(await sheetHeight(page)).toBeCloseTo(980.5, 0);
    // Back to the third sentence: the board of its step's start holds the first drawing
    // only, and the board keeps no drawing of a later sentence.
    await noteLine(page, third).click();
    await expect(drawing(page, 'wb_1')).toBeAttached({ timeout: 15_000 });
    await expect(drawing(page, 'wb_8')).not.toBeAttached({ timeout: 15_000 });
    await expect(drawing(page, 'wb_3')).not.toBeAttached();
  });

  test('J3: a stored legacy board of the same package is delivered and drawn on the base sheet', async ({
    page,
  }) => {
    const classroom = new ClassroomPage(page);
    await classroom.goto(target.stageId);
    await classroom.waitForLoaded();
    expect(documentAnswers[0]).toEqual({ status: 200, runtime: WB_RUNTIME_EXPANDABLE });

    // The legacy board is the last scene of the package (order 9).
    const scenes = classroom.sidebarScenes;
    if (!(await scenes.first().isVisible())) {
      await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    }
    await expect(scenes).toHaveCount(4, { timeout: 30_000 });
    await scenes.nth(3).click();
    await play(page);
    const first = frozenLegacyBoard().find((action) => action.type.startsWith('wb_draw_'))!;
    await expect(drawing(page, String(first.elementId))).toBeAttached({ timeout: 60_000 });
    // A legacy-format board never grows: the sheet is the base sheet.
    expect(await sheetHeight(page)).toBeCloseTo(BASE_SHEET, 0);
  });
});
