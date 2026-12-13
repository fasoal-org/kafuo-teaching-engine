/**
 * Lecture-whiteboard screenshots of one Stage, as the real classroom player renders them.
 *
 * What it does: opens `/classroom/<stageId>` (the staff player), and for every scene that
 * holds `wb_*` actions selects the scene, opens the Notes tab and clicks the narration line
 * of each board step. That click is the player's own seek (`PlaybackEngine.jumpToAction`):
 * it replays every `wb_*` action before the line silently on the real lecture board
 * (`components/whiteboard`), so the board on screen is the player's render, not a
 * re-drawing. The last narration line before `wb_clear` is the fully drawn board.
 *
 * On the expandable runtime (`BOARD_RUNTIME=expandable`) the same click shows the board
 * where the line's step starts, and the step itself plays through the linear code. A step
 * is therefore captured after its line has played: by a seek to the next narration line
 * when that line's step follows at once (the board there holds this step complete and
 * nothing of the next), and otherwise (the last step before a clear, a close or a delete)
 * by playing the line until the step's drawings are on the board and pausing, which also
 * settles an element that is still forming.
 *
 * Read-only by construction: every non-GET request to the Teaching Engine is aborted in
 * the browser (no document write, no generation, no TTS, no chat, no server action), TTS
 * and autoplay are off, and on the legacy runtime nothing is played: the seek needs no
 * audio. On the expandable runtime a played line is a silent reading timer.
 *
 * Not part of the test suite: it lives outside `e2e/tests`, so the repo's Playwright
 * config and CI never collect it.
 *
 * Privileged local authoring evidence (`README.md`): the document it draws from is the raw
 * authoring document, with no learner projection. It runs only against a Teaching Engine
 * on this machine (`loopback-origin.ts` refuses any other origin), with authorized isolated
 * fixtures or dumps, and it is never Staff Preview acceptance evidence.
 *
 * Inputs (environment):
 *   BOARD_STAGE_ID   the Stage id (required unless BOARD_FIXTURE=1)
 *   BOARD_OUT_DIR    output directory; relative paths resolve from the directory the
 *                    command runs in (the OpenMAIC repo root).
 *                    Default: docs/frds/lecture-whiteboard-214-evidence/screenshots
 *   BOARD_STEPS      "0" = only the fully drawn board per scene (default: every step too)
 *   BOARD_FIXTURE    "1" = the synthetic Stage of `fixture-board-stage.ts`, served from
 *                    memory by route interception (nothing is stored anywhere)
 *                    "long" = the 60- and 300-operation boards of `fixture-long-boards.ts`,
 *                    served the same way. They are in the expandable format: capture them
 *                    only from a build whose player runs the expandable runtime.
 *   BOARD_DOC_FILE   a JSON file holding the Stage's stored document (the document read's
 *                    body, e.g. a read-only psql dump). The browser's document read is
 *                    answered from it. For a Stage the API does not serve (no live
 *                    `stage_meta` row). The Stage id is the file's `stage.id`.
 *   BOARD_RUNTIME    "expandable" = capture on the expandable runtime of the player. The
 *                    spec then answers the stage-meta request itself, in this browser
 *                    only, with the runtime selection an authoring session gets from the
 *                    server (the real answer plus that one field). It needs a build whose
 *                    client reads that selection. No production code reads this option.
 *                    On that runtime a seek shows the board where the line's step starts,
 *                    so each step is captured after its line has played (below).
 *   BOARD_DEBUG_NET  "1" = list every /api request the page made
 *   BOARD_UI_LOCALE  the player's interface language, e.g. "ar-SA" (default: the browser's,
 *                    English). The board's own content does not depend on it.
 *   TE_BASE_URL      the running Teaching Engine (default http://localhost:3005); a
 *                    loopback origin only
 *
 * Output: `scene-<order>-<sceneId>.png` (fully drawn board), `scene-<order>-<sceneId>-stepNN.png`
 * (board after each step), `manifest.json` (what each PNG is, plus warnings). A scene with
 * more than one board phase adds `-b<k>` before the step suffix.
 *
 * Run (OpenMAIC repo root; the spec path is required by the local command guard):
 *   BOARD_STAGE_ID=<stageId> pnpm exec playwright test e2e/board-shots/capture-boards.spec.ts -c e2e/board-shots/playwright.config.ts
 *
 * A Stage the API answers 404 for: dump it read-only, then serve the dump:
 *   psql -d openmaic_te_dev -At -v stage=<stageId> -f e2e/board-shots/dump-stage-document.sql -o <file>.json
 *   BOARD_DOC_FILE=<file>.json pnpm exec playwright test e2e/board-shots/capture-boards.spec.ts -c e2e/board-shots/playwright.config.ts
 *
 * Board inventory of a Stage (read-only):
 *   psql -d openmaic_te_dev -v stage=<stageId> -f e2e/board-shots/board-inventory.sql
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { createSettingsStorage } from '../fixtures/test-data/settings';
import { FIXTURE_STAGE_ID, fixtureBoardDocument } from './fixture-board-stage';
import { LONG_BOARD_STAGE_ID, fixtureLongBoardsDocument } from './fixture-long-boards';
import { loopbackOrigin } from './loopback-origin';

const LONG_FIXTURE = process.env.BOARD_FIXTURE === 'long';
const FIXTURE = process.env.BOARD_FIXTURE === '1' || LONG_FIXTURE;
const DOC_FILE = process.env.BOARD_DOC_FILE ?? '';
const OUT_DIR = path.resolve(
  process.cwd(),
  process.env.BOARD_OUT_DIR ?? 'docs/frds/lecture-whiteboard-214-evidence/screenshots',
);
const WITH_STEPS = process.env.BOARD_STEPS !== '0';
const DEBUG_NET = process.env.BOARD_DEBUG_NET === '1';
const UI_LOCALE = process.env.BOARD_UI_LOCALE ?? '';
const EXPANDABLE_RUNTIME = process.env.BOARD_RUNTIME === 'expandable';
/**
 * Expandable runtime, a step that is played to be captured: how long the spec waits for
 * the step's drawings before it pauses anyway. The entries of a step land up to 900 ms
 * apart, and what is still waiting when the line ends lands then.
 */
const PLAYED_STEP_TIMEOUT_MS = 12_000;

interface StoredAction {
  id?: string;
  type: string;
  [key: string]: unknown;
}

interface StoredScene {
  id: string;
  order: number;
  title?: string;
  type?: string;
  content?: { contentRole?: string };
  actions?: StoredAction[];
  visualValidation?: unknown;
}

interface BoardShot {
  /** Index of the narration line the player seeks to (the board holds every drawing before it). */
  actionIndex: number;
  /** 0-based position of that line among the scene's speech actions (its Notes button). */
  speechOrdinal: number;
  /** Drawings expected on the board at that line. */
  drawings: number;
  /**
   * The Notes button of the next narration line, when nothing but that line's own step
   * stands between the two lines; null otherwise. On the expandable runtime a seek to it
   * shows this shot's step complete and nothing of the next one.
   */
  nextLine: number | null;
}

/** The operations a step is made of: a run of them right before a speech lands with it. */
const STEP_ENTRIES = new Set([
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_transform',
  'wb_refer',
]);

interface BoardPhase {
  shots: BoardShot[];
  warnings: string[];
}

/** A seek cannot rebuild a prefix that holds one of these (`lib/playback/action-navigation.ts`). */
const UNSAFE_PREFIX = new Set([
  'play_video',
  'discussion',
  'widget_highlight',
  'widget_setState',
  'widget_annotation',
  'widget_reveal',
]);

/**
 * The board phases of one scene: a phase runs from its first drawing to `wb_clear` (or the
 * scene's end). One shot per narration line that follows a board change while the board is
 * open; the phase's last shot is the fully drawn board.
 */
export function planBoardPhases(actions: readonly StoredAction[]): BoardPhase[] {
  const phases: BoardPhase[] = [];
  let phase: BoardPhase | null = null;
  let open = false;
  let drawings = 0;
  let dirty = false;
  let speechOrdinal = -1;
  let unsafe: string | null = null;
  // The shot of the last narration line, while only step entries have followed it.
  let lastShot: BoardShot | null = null;

  const endPhase = (reason: string) => {
    if (phase && dirty && drawings > 0) {
      phase.warnings.push(
        `board changes after the last narration line (before ${reason}) are in no screenshot`,
      );
    }
  };

  actions.forEach((action, actionIndex) => {
    const type = action.type;
    if (type === 'speech') {
      speechOrdinal += 1;
      // This line's step starts right after the earlier shot's line: a seek here shows
      // that shot's step complete.
      if (lastShot && !unsafe) lastShot.nextLine = speechOrdinal;
      lastShot = null;
      if (phase && open && drawings > 0 && dirty) {
        if (unsafe) {
          phase.warnings.push(
            `line ${speechOrdinal + 1} skipped: the player cannot seek past an earlier ${unsafe}`,
          );
        } else {
          lastShot = { actionIndex, speechOrdinal, drawings, nextLine: null };
          phase.shots.push(lastShot);
        }
        dirty = false;
      }
      return;
    }
    // Anything but an entry of the next line's step changes the board before that step.
    if (!STEP_ENTRIES.has(type)) lastShot = null;
    if (UNSAFE_PREFIX.has(type)) unsafe = type;
    if (!type.startsWith('wb_')) {
      open = false; // a slide cue closes the lecture board (the drawings stay)
      return;
    }
    if (type === 'wb_open') open = true;
    else if (type === 'wb_close') open = false;
    else if (type === 'wb_clear') {
      endPhase('wb_clear');
      drawings = 0;
      dirty = false;
      phase = null;
    } else if (type === 'wb_delete') {
      drawings = Math.max(0, drawings - 1);
      dirty = true;
    } else if (type === 'wb_transform' || type === 'wb_edit_code') {
      dirty = true;
    } else if (type.startsWith('wb_draw_')) {
      open = true;
      drawings += 1;
      dirty = true;
      if (!phase) {
        phase = { shots: [], warnings: [] };
        phases.push(phase);
      }
    }
  });
  endPhase('the end of the scene');
  return phases;
}

const orderLabel = (order: number) =>
  Number.isInteger(order) ? String(order).padStart(2, '0') : String(order);

/** The lecture board overlay (`components/whiteboard/index.tsx`): header + sheet. */
const boardOverlay = (page: Page): Locator =>
  page.locator('div[class*="z-[120]"]').filter({ has: page.locator('div[dir="ltr"].select-none') });

/** Two equal consecutive frames: the entrance animations are over. */
async function stableScreenshot(page: Page, target: Locator): Promise<Buffer> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  let previous = await target.screenshot({ animations: 'allow' });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.waitForTimeout(300);
    const next = await target.screenshot({ animations: 'allow' });
    if (next.equals(previous)) return next;
    previous = next;
  }
  return previous;
}

test('capture every lecture whiteboard of the stage', async ({ page, baseURL }) => {
  const started = Date.now();
  // A document served from memory (the synthetic fixture, or a stored document's dump).
  let served: { stage?: { id?: string }; scenes?: StoredScene[] } | null = null;
  if (LONG_FIXTURE) served = fixtureLongBoardsDocument() as typeof served;
  else if (FIXTURE) served = fixtureBoardDocument() as typeof served;
  else if (DOC_FILE) {
    served = JSON.parse(await fs.readFile(path.resolve(process.cwd(), DOC_FILE), 'utf8'));
  }
  const STAGE_ID = LONG_FIXTURE
    ? LONG_BOARD_STAGE_ID
    : FIXTURE
      ? FIXTURE_STAGE_ID
      : (served?.stage?.id ?? process.env.BOARD_STAGE_ID ?? '');
  expect(STAGE_ID, 'set BOARD_STAGE_ID (or BOARD_DOC_FILE, or BOARD_FIXTURE=1)').not.toBe('');
  // Loopback only, whichever config ran this spec: nothing below runs for another origin.
  const origin = loopbackOrigin(baseURL ?? 'http://localhost:3005');
  const documentPath = `/api/persistence/documents/${STAGE_ID}`;
  const stageMetaPath = `/api/stage-meta/${encodeURIComponent(STAGE_ID)}`;
  const blocked: string[] = [];
  const seen: string[] = [];

  // Read-only guard: no write, no generation, no TTS, no chat and no server action
  // (a POST to a page path) can reach the Teaching Engine from this browser.
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.origin !== origin) return route.continue();
    const api = url.pathname.startsWith('/api/');
    if (DEBUG_NET && api) seen.push(`${method} ${url.pathname}`);
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      blocked.push(`${method} ${url.pathname}`);
      return route.abort('blockedbyclient');
    }
    if (served && url.pathname === documentPath) return route.fulfill({ json: served });
    // The runtime selection of an authoring session, answered here for this browser only:
    // the server's own stage-meta answer plus the one field. A Stage the server does not
    // know (a document served from memory) gets a plain viewer's answer with it.
    if (EXPANDABLE_RUNTIME && url.pathname === stageMetaPath) {
      let meta: Record<string, unknown> = {
        isOwner: false,
        isPublic: false,
        publishedAt: null,
        generationComplete: true,
      };
      try {
        const response = await route.fetch();
        if (response.ok()) meta = (await response.json()) as Record<string, unknown>;
      } catch {
        // No answer from the server: the plain answer above.
      }
      return route.fulfill({ json: { ...meta, lectureBoardRuntime: 'expandable' } });
    }
    return route.continue();
  });

  await page.addInitScript(
    ({ settings, locale }) => {
      localStorage.setItem('maic:account:settings-storage', settings);
      // The one-time «AI voice» notice pops up over the board's lower edge: start as a
      // browser that already dismissed it (`components/canvas/ai-voice-disclosure.tsx`).
      localStorage.setItem('satts_ai_voice_notice_v1', '1');
      if (locale) localStorage.setItem('locale', locale);
    },
    {
      settings: createSettingsStorage({ autoPlayLecture: false, ttsEnabled: false }),
      locale: UI_LOCALE,
    },
  );

  // The same document read the player makes (same cookies), to plan the shots.
  let scenes: StoredScene[];
  if (served) {
    scenes = served.scenes ?? [];
  } else {
    const response = await page.request.get(documentPath);
    expect(response.ok(), `document read of ${STAGE_ID}: HTTP ${response.status()}`).toBe(true);
    scenes = ((await response.json()) as { scenes?: StoredScene[] }).scenes ?? [];
  }
  scenes = [...scenes].sort((a, b) => a.order - b.order);
  const plans = scenes.map((scene, index) => ({
    scene,
    index,
    phases: planBoardPhases(scene.actions ?? []),
  }));
  const withBoard = plans.filter((plan) => plan.phases.length > 0);
  expect(
    withBoard.length,
    'no scene holds wb_draw_* actions in this document read (no board, or a learner session)',
  ).toBeGreaterThan(0);
  const shotCount = withBoard.reduce(
    (sum, plan) =>
      sum + plan.phases.reduce((n, phase) => n + (WITH_STEPS ? phase.shots.length + 1 : 1), 0),
    0,
  );
  test.setTimeout(120_000 + withBoard.length * 30_000 + shotCount * 15_000);

  await fs.mkdir(OUT_DIR, { recursive: true });
  await page.goto(`/classroom/${STAGE_ID}`);

  const sceneItems = page.locator('[data-testid="scene-item"]');
  await expect(sceneItems, 'the scene sidebar lists every scene once').toHaveCount(scenes.length, {
    timeout: 60_000,
  });

  // The scene sidebar may start collapsed: open it, so a scene is selected by a real click.
  if (!(await sceneItems.first().isVisible())) {
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await expect(sceneItems.first()).toBeVisible({ timeout: 10_000 });
  }

  // Notes tab: one button per narration line; a click is the player's seek.
  await page.getByRole('button', { name: 'Toggle chat' }).click();
  await page.locator('[role="tab"][id$="-trigger-lecture"]').click();

  const manifest: Record<string, unknown>[] = [];
  const overlay = boardOverlay(page);

  for (const { scene, index, phases } of withBoard) {
    await sceneItems.nth(index).scrollIntoViewIfNeeded();
    await sceneItems.nth(index).click({ timeout: 15_000 });
    const note = page.locator(`[data-scene-id="${scene.id}"]`);
    await note.waitFor({ state: 'attached', timeout: 15_000 });
    const lines = note.locator('button');
    const base = `scene-${orderLabel(scene.order)}-${scene.id}`;

    for (const [phaseIndex, phase] of phases.entries()) {
      const phaseBase = phases.length > 1 ? `${base}-b${phaseIndex + 1}` : base;
      const entry = {
        sceneId: scene.id,
        order: scene.order,
        title: scene.title ?? '',
        contentRole: scene.content?.contentRole ?? null,
        boardPhase: phaseIndex + 1,
        visualValidation: scene.visualValidation ?? null,
        final: null as string | null,
        steps: [] as Record<string, unknown>[],
        warnings: [...phase.warnings],
      };
      if (phase.shots.length === 0) {
        entry.warnings.push('no narration line follows a drawing: nothing to seek to');
        manifest.push(entry);
        continue;
      }
      for (const [shotIndex, shot] of phase.shots.entries()) {
        const isFinal = shotIndex === phase.shots.length - 1;
        if (!isFinal && !WITH_STEPS) continue;
        const shotStarted = Date.now();
        // Legacy runtime: a seek to the step's line draws the step. Expandable runtime:
        // a seek shows the board where the line's step starts, so the step is captured
        // after its line has played. A seek to the next line shows exactly that when the
        // next line's step follows at once; otherwise the line is played and paused.
        const seekTo =
          EXPANDABLE_RUNTIME && shot.nextLine !== null ? shot.nextLine : shot.speechOrdinal;
        const line = lines.nth(seekTo);
        await expect(line, `narration line ${seekTo + 1} is seekable`).toBeEnabled({
          timeout: 15_000,
        });
        await line.click();
        const drawn = overlay.locator('[id^="screen-element-"]');
        if (EXPANDABLE_RUNTIME && shot.nextLine === null) {
          // The line is played until its step's drawings are on the board, then paused:
          // a pause settles an element that is still forming.
          await page.getByRole('button', { name: 'Play', exact: true }).click();
          try {
            await expect(drawn).toHaveCount(shot.drawings, { timeout: PLAYED_STEP_TIMEOUT_MS });
          } catch {
            // Not all of them came (or a tall board mounts only what is on screen): the
            // count below records it as a warning.
          }
          await page.getByRole('button', { name: 'Pause', exact: true }).click();
        }
        await overlay.waitFor({ state: 'visible', timeout: 15_000 });
        try {
          await expect(drawn).toHaveCount(shot.drawings, { timeout: 8_000 });
        } catch {
          entry.warnings.push(
            `step ${shotIndex + 1}: ${await drawn.count()} drawings on the board, ${shot.drawings} expected`,
          );
        }
        await page.mouse.move(2, 2);
        const png = await stableScreenshot(page, overlay);
        const files: string[] = [];
        if (WITH_STEPS) {
          files.push(`${phaseBase}-step${String(shotIndex + 1).padStart(2, '0')}.png`);
        }
        if (isFinal) {
          files.push(`${phaseBase}.png`);
          entry.final = `${phaseBase}.png`;
        }
        for (const file of files) await fs.writeFile(path.join(OUT_DIR, file), png);
        entry.steps.push({
          step: shotIndex + 1,
          actionIndex: shot.actionIndex,
          narrationLine: shot.speechOrdinal + 1,
          // How the step came to be on the board (the expandable runtime only).
          ...(EXPANDABLE_RUNTIME
            ? {
                captured:
                  shot.nextLine !== null ? `seek to line ${shot.nextLine + 1}` : 'played, paused',
              }
            : {}),
          drawings: shot.drawings,
          drawingsOnScreen: await drawn.count(),
          files,
          ms: Date.now() - shotStarted,
        });
      }
      manifest.push(entry);
    }
  }

  const summary = {
    stageId: STAGE_ID,
    baseURL: origin,
    runtime: EXPANDABLE_RUNTIME ? 'expandable' : 'legacy',
    documentSource: LONG_FIXTURE
      ? 'synthetic fixture (long boards)'
      : FIXTURE
        ? 'synthetic fixture'
        : DOC_FILE
          ? `file ${DOC_FILE}`
          : 'api',
    capturedAt: new Date().toISOString(),
    scenes: scenes.length,
    scenesWithBoard: withBoard.length,
    boards: manifest.length,
    totalMs: Date.now() - started,
    blockedWrites: [...new Set(blocked)],
    boardsDetail: manifest,
  };
  await fs.writeFile(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(summary, null, 2)}\n`);
  if (DEBUG_NET) console.log(`API requests:\n${[...new Set(seen)].sort().join('\n')}`);
  console.log(
    `boards: ${manifest.length} in ${withBoard.length} scenes, ${summary.totalMs} ms, output: ${OUT_DIR}`,
  );
  console.log(`blocked writes: ${summary.blockedWrites.join(', ') || 'none'}`);

  for (const entry of manifest) {
    expect(
      entry.final,
      `scene ${String(entry.sceneId)}: the fully drawn board was saved`,
    ).not.toBeNull();
  }
});
