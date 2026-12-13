/**
 * GTP Fix Plan V1.1 P6: Real Chromium + real `HTMLAudioElement` D-S timing benchmark &
 * authoring-to-renderer verification (zero paid TTS, zero model calls).
 *
 * Runs when `GTP_P6_BENCHMARK_URL` points to a running OpenMAIC instance
 * (e.g. `GTP_P6_BENCHMARK_URL=http://127.0.0.1:3016 pnpm exec vitest run tests/playback/gtp11-p6-chromium-benchmark.test.ts`).
 *
 * Proves:
 * 1. Authoring-to-renderer execution: every lesson is built through the real `g5.v16`
 *    authoring pipeline (`parseActionsAndReportsFromStructuredOutput` →
 *    `normalizeLectureBoard({ profile: 'g5.v16' })` → `screenDevelopmentVisualActions`),
 *    producing E1 `annotate`/`reveal` `until` targets, RN-55 phrase-split board stages,
 *    speech-held spotlights, and capped lasers.
 * 2. Real Chromium + real `HTMLAudioElement` (synthetic PCM WAV blobs, zero paid TTS) at
 *    0.75×, 1×, and 1.5× with 32 labelled cues per speed (≥ 30).
 * 3. Separate measurement (in both media-time ms and wall-clock ms) of:
 *    - (1) Logical effect clearance (store/ActionEngine transition vs native audio `ended`),
 *    - (2) Visible effect retirement (computed opacity <= 0.1 during exit fade),
 *    - (3) Full DOM removal (MutationObserver detachment after pinned 300 ms / 250 ms fades).
 * 4. ~200 ms short-wait regressions (activity & learner pause) in real Chromium.
 */
import { writeFileSync } from 'fs';

import { describe, expect, it } from 'vitest';
import { chromium } from '@playwright/test';
import type { Action, PPTElement } from '@openmaic/dsl';

import {
  normalizeLectureBoard,
  parseActionsAndReportsFromStructuredOutput,
} from '@/packages/@openmaic/generation/src/index';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import type { ClassroomPlaybackResult } from '@/app/eval/classroom/page';

const V16 = { key: 'g5', version: 'g5.v16' };
const SPEEDS = [0.75, 1, 1.5] as const;
const BENCHMARK_URL = process.env.GTP_P6_BENCHMARK_URL;

const SLIDE_ELEMENTS: PPTElement[] = [
  {
    id: 'el-1',
    type: 'text',
    left: 60,
    top: 40,
    width: 420,
    height: 70,
    rotate: 0,
    defaultFontName: 'Arial',
    defaultColor: '#111827',
    content: '<p style="font-size: 24px;">Concept block A (el-1)</p>',
  } as unknown as PPTElement,
  {
    id: 'el-2',
    type: 'text',
    left: 60,
    top: 140,
    width: 420,
    height: 70,
    rotate: 0,
    defaultFontName: 'Arial',
    defaultColor: '#1d4ed8',
    content: '<p style="font-size: 24px;">Concept block B (el-2)</p>',
  } as unknown as PPTElement,
  {
    id: 'el-3',
    type: 'text',
    left: 520,
    top: 40,
    width: 420,
    height: 70,
    rotate: 0,
    defaultFontName: 'Arial',
    defaultColor: '#047857',
    content: '<p style="font-size: 24px;">Concept block C (el-3)</p>',
  } as unknown as PPTElement,
  {
    id: 'el-4',
    type: 'text',
    left: 520,
    top: 140,
    width: 420,
    height: 70,
    rotate: 0,
    defaultFontName: 'Arial',
    defaultColor: '#7c2d12',
    content: '<p style="font-size: 24px;">Concept block D (el-4)</p>',
  } as unknown as PPTElement,
];

interface ExpectedCue {
  id: string;
  kind: 'spotlight' | 'laser' | 'annotate' | 'reveal' | 'board';
  onsetSpeechId: string;
  endSpeechId?: string;
  endAtStartOfSpeechId?: string;
}

interface AuthoredLesson {
  name: string;
  actions: Action[];
  clipsMs: Record<string, number>;
  expected: ExpectedCue[];
}

function buildAuthoredLessons(): AuthoredLesson[] {
  const lessons: AuthoredLesson[] = [];

  // Scene A: 5 spotlights + 5 lasers = 10 cues (650 ms clips)
  {
    const rawItems: unknown[] = [];
    for (let i = 1; i <= 5; i++) {
      const el = `el-${((i - 1) % 4) + 1}`;
      rawItems.push({
        type: 'action',
        action_id: `a_sp_${i}`,
        name: 'spotlight',
        params: { elementId: el },
      });
      rawItems.push({ type: 'text', cue_id: `a_sp_s_${i}`, content: `Spotlight cue number ${i}.` });
      rawItems.push({
        type: 'action',
        action_id: `a_ls_${i}`,
        name: 'laser',
        params: { elementId: el, color: '#ef4444' },
      });
      rawItems.push({
        type: 'text',
        cue_id: `a_ls_s_${i}`,
        content: `Laser pointer cue number ${i}.`,
      });
    }
    const parsed = parseActionsAndReportsFromStructuredOutput(JSON.stringify(rawItems), 'slide');
    const screened = screenDevelopmentVisualActions({ actions: parsed.actions }, V16, {
      sacredQuotes: [],
    });
    const clipsMs: Record<string, number> = {};
    const actions = screened.actions.map((a) => {
      if (a.type === 'speech') {
        clipsMs[a.id] = 650;
        return { ...a, audioId: a.id, audioProvenance: { measuredDurationMs: 650 } } as Action;
      }
      return a;
    });
    const expected: ExpectedCue[] = [];
    for (let idx = 0; idx < actions.length; idx++) {
      const act = actions[idx]!;
      if (act.type === 'spotlight' || act.type === 'laser') {
        const nextSpeech = actions[idx + 1]!;
        expected.push({
          id: act.id,
          kind: act.type,
          onsetSpeechId: nextSpeech.id,
          endSpeechId: nextSpeech.id,
        });
      }
    }
    lessons.push({ name: 'A-spotlights-and-lasers', actions, clipsMs, expected });
  }

  // Scene B: 5 E1 `annotate` with `until` + 5 E1 `reveal` with `until` = 10 cues
  {
    const rawItems: unknown[] = [];
    for (let i = 1; i <= 5; i++) {
      const elAnn = `el-${((i - 1) % 2) + 1}`;
      const elRev = `el-${((i - 1) % 2) + 3}`;
      rawItems.push({
        type: 'action',
        action_id: `b_ann_${i}`,
        name: 'annotate',
        params: { elementId: elAnn, mark: i % 2 === 0 ? 'box' : 'underline', until: `b_end_${i}` },
      });
      rawItems.push({
        type: 'action',
        action_id: `b_rev_${i}`,
        name: 'reveal',
        params: { elementIds: [elRev], until: `b_end_${i}` },
      });
      rawItems.push({
        type: 'text',
        cue_id: `b_show_${i}`,
        content: `Showing mark and reveal pair ${i}.`,
      });
      rawItems.push({
        type: 'text',
        cue_id: `b_end_${i}`,
        content: `Clearing mark and re-hiding pair ${i}.`,
      });
    }
    const parsed = parseActionsAndReportsFromStructuredOutput(JSON.stringify(rawItems), 'slide');
    const screened = screenDevelopmentVisualActions({ actions: parsed.actions }, V16, {
      sacredQuotes: [],
    });
    const clipsMs: Record<string, number> = {};
    const actions = screened.actions.map((a) => {
      if (a.type === 'speech') {
        clipsMs[a.id] = 600;
        return { ...a, audioId: a.id, audioProvenance: { measuredDurationMs: 600 } } as Action;
      }
      return a;
    });
    const expected: ExpectedCue[] = [];
    for (let idx = 0; idx < actions.length; idx++) {
      const act = actions[idx] as Action & { until?: string };
      if (act.type === 'annotate' || act.type === 'reveal') {
        expect(act.until, `E1 authoring must preserve until for ${act.id}`).toBeTruthy();
        const showSpeech = actions.slice(idx + 1).find((a) => a.type === 'speech')!;
        expected.push({
          id: act.id,
          kind: act.type,
          onsetSpeechId: showSpeech.id,
          endAtStartOfSpeechId: act.until,
        });
      }
    }
    lessons.push({ name: 'B-e1-authored-until-marks', actions, clipsMs, expected });
  }

  // Scene C: RN-55 phrase-anchored board drawings (2 anchored + 2 base drawings + 2 spotlights = 6 cues)
  {
    const rawItems: unknown[] = [
      { type: 'action', action_id: 'c_sp_1', name: 'spotlight', params: { elementId: 'el-1' } },
      { type: 'text', content: 'Introduce the board problem first.' },
      { type: 'action', name: 'wb_open', params: {} },
      {
        type: 'action',
        name: 'wb_draw_text',
        params: {
          elementId: 'c_step1',
          content: 'Step 1: write equation',
          x: 60,
          y: 40,
          width: 360,
          height: 60,
        },
      },
      {
        type: 'action',
        name: 'wb_draw_latex',
        params: {
          elementId: 'c_eq1',
          latex: 'y = 2x + 3',
          x: 60,
          y: 130,
          width: 340,
          height: 60,
          anchor: { text: 'second formula' },
        },
      },
      { type: 'text', content: 'First write the step and then the second formula appears.' },
      {
        type: 'action',
        name: 'wb_draw_text',
        params: {
          elementId: 'c_step2',
          content: 'Step 2: substitute x = 1',
          x: 60,
          y: 220,
          width: 360,
          height: 60,
        },
      },
      {
        type: 'action',
        name: 'wb_draw_latex',
        params: {
          elementId: 'c_eq2',
          latex: 'y = 5',
          x: 60,
          y: 310,
          width: 240,
          height: 60,
          anchor: { text: 'final answer' },
        },
      },
      { type: 'text', content: 'Now substitute one to get the final answer clearly.' },
      { type: 'action', name: 'wb_close', params: {} },
      { type: 'action', action_id: 'c_sp_2', name: 'spotlight', params: { elementId: 'el-2' } },
      { type: 'text', content: 'Board closed and spotlight returns to slide.' },
    ];
    const parsed = parseActionsAndReportsFromStructuredOutput(JSON.stringify(rawItems), 'slide');
    const guarded = normalizeLectureBoard(parsed.actions, { eligible: true, profile: 'g5.v16' });
    const screened = screenDevelopmentVisualActions({ actions: guarded }, V16, {
      sacredQuotes: [],
    });
    expect(screened.actions.filter((a) => a.type === 'speech').length).toBe(6);
    const clipsMs: Record<string, number> = {};
    const actions = screened.actions.map((a) => {
      if (a.type === 'speech') {
        clipsMs[a.id] = 650;
        return { ...a, audioId: a.id, audioProvenance: { measuredDurationMs: 650 } } as Action;
      }
      return a;
    });
    const expected: ExpectedCue[] = [];
    for (let idx = 0; idx < actions.length; idx++) {
      const act = actions[idx]!;
      if (act.type === 'spotlight') {
        const nextSpeech = actions.slice(idx + 1).find((a) => a.type === 'speech')!;
        expected.push({
          id: act.id,
          kind: 'spotlight',
          onsetSpeechId: nextSpeech.id,
          endSpeechId: nextSpeech.id,
        });
      } else if (act.type.startsWith('wb_draw_')) {
        const elId = (act as { elementId?: string }).elementId ?? act.id;
        const nextSpeech = actions.slice(idx + 1).find((a) => a.type === 'speech')!;
        expected.push({
          id: elId,
          kind: 'board',
          onsetSpeechId: nextSpeech.id,
        });
      }
    }
    lessons.push({ name: 'C-rn55-phrase-anchored-board', actions, clipsMs, expected });
  }

  // Scene D: 6 mixed cues (2 spotlight, 2 laser, 1 annotate+until, 1 reveal+until)
  {
    const rawItems: unknown[] = [
      { type: 'action', action_id: 'd_sp_1', name: 'spotlight', params: { elementId: 'el-1' } },
      { type: 'text', content: 'Mixed scene spotlight one.' },
      { type: 'action', action_id: 'd_ls_1', name: 'laser', params: { elementId: 'el-2' } },
      { type: 'text', content: 'Mixed scene laser one.' },
      {
        type: 'action',
        action_id: 'd_ann_1',
        name: 'annotate',
        params: { elementId: 'el-1', mark: 'circle', until: 'd_clear' },
      },
      {
        type: 'action',
        action_id: 'd_rev_1',
        name: 'reveal',
        params: { elementIds: ['el-3'], until: 'd_clear' },
      },
      { type: 'text', content: 'Mixed scene mark and reveal active.' },
      {
        type: 'text',
        cue_id: 'd_clear',
        content: 'Mixed scene mark removed and element re-hidden.',
      },
      { type: 'action', action_id: 'd_sp_2', name: 'spotlight', params: { elementId: 'el-4' } },
      { type: 'text', content: 'Mixed scene spotlight two.' },
      { type: 'action', action_id: 'd_ls_2', name: 'laser', params: { elementId: 'el-3' } },
      { type: 'text', content: 'Mixed scene laser two.' },
    ];
    const parsed = parseActionsAndReportsFromStructuredOutput(JSON.stringify(rawItems), 'slide');
    const screened = screenDevelopmentVisualActions({ actions: parsed.actions }, V16, {
      sacredQuotes: [],
    });
    const clipsMs: Record<string, number> = {};
    const actions = screened.actions.map((a) => {
      if (a.type === 'speech') {
        clipsMs[a.id] = 650;
        return { ...a, audioId: a.id, audioProvenance: { measuredDurationMs: 650 } } as Action;
      }
      return a;
    });
    const expected: ExpectedCue[] = [];
    for (let idx = 0; idx < actions.length; idx++) {
      const act = actions[idx] as Action & { until?: string };
      if (act.type === 'spotlight' || act.type === 'laser') {
        const nextSpeech = actions.slice(idx + 1).find((a) => a.type === 'speech')!;
        expected.push({
          id: act.id,
          kind: act.type,
          onsetSpeechId: nextSpeech.id,
          endSpeechId: nextSpeech.id,
        });
      } else if (act.type === 'annotate' || act.type === 'reveal') {
        const nextSpeech = actions.slice(idx + 1).find((a) => a.type === 'speech')!;
        expected.push({
          id: act.id,
          kind: act.type,
          onsetSpeechId: nextSpeech.id,
          endAtStartOfSpeechId: act.until,
        });
      }
    }
    lessons.push({ name: 'D-mixed-effects-and-until', actions, clipsMs, expected });
  }

  return lessons;
}

describe('GTP V1.1 P6: Real Chromium + HTMLAudioElement D-S benchmark & authoring-to-renderer check', () => {
  it('builds 32 diverse authored cues through the real g5.v16 pipeline (E1 until + RN-55 board anchors)', () => {
    const lessons = buildAuthoredLessons();
    const total = lessons.reduce((sum, l) => sum + l.expected.length, 0);
    expect(total).toBe(32);
  });

  it.runIf(Boolean(BENCHMARK_URL))(
    'meets D-S thresholds across 0.75x, 1x, 1.5x with separate logical/visible/DOM retirement and 200 ms short-wait parity',
    async () => {
      const lessons = buildAuthoredLessons();
      // Diagnostic only (unset by default): extra Chromium launch arguments, comma-separated,
      // used to attribute a slow first-clip start to the host audio output. The default
      // launch, the bars, and the absence of warm-ups and exclusions are unchanged.
      const diagnosticArgs = (process.env.GTP_P6_BENCHMARK_CHROMIUM_ARGS ?? '')
        .split(',')
        .map((arg) => arg.trim())
        .filter(Boolean);
      const browser = await chromium.launch({
        headless: true,
        args: ['--autoplay-policy=no-user-gesture-required', ...diagnosticArgs],
      });
      try {
        const context = await browser.newContext({ viewport: { width: 1000, height: 563 } });
        const page = await context.newPage();
        await page.goto(`${BENCHMARK_URL}/eval/classroom`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(
          () => (window as unknown as Record<string, unknown>).__evalClassroomReady === true,
          null,
          { timeout: 30_000 },
        );

        const summaryBySpeed: Record<string, unknown> = {};
        // Diagnostic trace (fix pass, 7 Dec 2026): per-cue values and each clip's start
        // sequence, written after every speed BEFORE its bars are asserted, so a failing
        // run leaves its data. No bar reads the trace.
        const traceBySpeed: Record<string, unknown> = {};

        for (const speed of SPEEDS) {
          const lessonTraces: Array<Record<string, unknown>> = [];
          const cueMetrics: Array<{
            id: string;
            kind: ExpectedCue['kind'];
            onsetWallMs: number;
            onsetMediaMs: number;
            logicalEndWallMs: number | null;
            logicalEndMediaMs: number | null;
            visibleEndWallMs: number | null;
            visibleEndMediaMs: number | null;
            domEndWallMs: number | null;
            domEndMediaMs: number | null;
          }> = [];
          let totalStray = 0;
          let totalLost = 0;

          for (const lesson of lessons) {
            const runResult = (await page.evaluate(
              async (payload) => {
                const runner = (
                  window as unknown as Record<
                    string,
                    (cfg: unknown) => Promise<ClassroomPlaybackResult>
                  >
                ).__runClassroomPlayback;
                return await runner(payload);
              },
              {
                slideElements: SLIDE_ELEMENTS,
                actions: lesson.actions,
                clipsMs: lesson.clipsMs,
                speed,
              },
            )) as ClassroomPlaybackResult;

            lessonTraces.push({
              lesson: lesson.name,
              completed: runResult.completed,
              speeches: runResult.speeches,
              cues: runResult.cues,
              audioTrace: runResult.audioTrace ?? [],
              longTasks: runResult.longTasks ?? [],
              stray: runResult.stray,
            });
            expect(runResult.completed, `${lesson.name} @ ${speed}x`).toBe(true);
            totalStray += runResult.stray.length;

            const speechById = new Map(runResult.speeches.map((s) => [s.id, s]));
            for (const exp of lesson.expected) {
              const rec = runResult.cues[exp.id];
              const onsetSpeech = speechById.get(exp.onsetSpeechId);
              if (!rec || rec.onsetWallMs === null || !onsetSpeech) {
                totalLost += 1;
                continue;
              }
              const onsetWall = rec.onsetWallMs - onsetSpeech.audioPlayingWallMs;
              const onsetMedia = onsetWall * speed;

              let logicalEndWall: number | null = null;
              let visibleEndWall: number | null = null;
              let domEndWall: number | null = null;

              const expectedEndWall = exp.endSpeechId
                ? speechById.get(exp.endSpeechId)?.audioEndedWallMs
                : exp.endAtStartOfSpeechId
                  ? speechById.get(exp.endAtStartOfSpeechId)?.audioPlayingWallMs
                  : undefined;

              if (expectedEndWall !== undefined) {
                if (rec.logicalClearWallMs === null) {
                  totalLost += 1;
                  continue;
                }
                logicalEndWall = rec.logicalClearWallMs - expectedEndWall;
                visibleEndWall =
                  rec.visibleRetireWallMs !== null
                    ? rec.visibleRetireWallMs - expectedEndWall
                    : null;
                domEndWall =
                  rec.domRemoveWallMs !== null ? rec.domRemoveWallMs - expectedEndWall : null;
              }

              cueMetrics.push({
                id: exp.id,
                kind: exp.kind,
                onsetWallMs: Math.round(onsetWall),
                onsetMediaMs: Math.round(onsetMedia),
                logicalEndWallMs: logicalEndWall !== null ? Math.round(logicalEndWall) : null,
                logicalEndMediaMs:
                  logicalEndWall !== null ? Math.round(logicalEndWall * speed) : null,
                visibleEndWallMs: visibleEndWall !== null ? Math.round(visibleEndWall) : null,
                visibleEndMediaMs:
                  visibleEndWall !== null ? Math.round(visibleEndWall * speed) : null,
                domEndWallMs: domEndWall !== null ? Math.round(domEndWall) : null,
                domEndMediaMs: domEndWall !== null ? Math.round(domEndWall * speed) : null,
              });
            }
          }

          const onsetWithin = cueMetrics.filter(
            (m) => m.onsetMediaMs >= -500 && m.onsetMediaMs <= 300,
          ).length;
          const onsetBeyond1s = cueMetrics.filter((m) => Math.abs(m.onsetMediaMs) > 1000).length;
          const withEnd = cueMetrics.filter((m) => m.logicalEndMediaMs !== null);
          const logicalEndWithin = withEnd.filter(
            (m) => Math.abs(m.logicalEndMediaMs!) <= 300,
          ).length;
          const visibleEndWithin = withEnd.filter(
            (m) => m.visibleEndMediaMs !== null && Math.abs(m.visibleEndMediaMs) <= 300,
          ).length;
          const domEndWithin = withEnd.filter(
            (m) => m.domEndMediaMs !== null && Math.abs(m.domEndMediaMs) <= 300,
          ).length;

          const spotlightCues = withEnd.filter((m) => m.kind === 'spotlight');
          const laserCues = withEnd.filter((m) => m.kind === 'laser');
          const avg = (vals: number[]) =>
            vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
          const maxAbs = (vals: number[]) =>
            vals.length ? Math.max(...vals.map((v) => Math.abs(v))) : null;

          const stats = {
            cues: cueMetrics.length,
            onsetWithin,
            onsetPct: Math.round((onsetWithin / cueMetrics.length) * 1000) / 10,
            onsetBeyond1s,
            ends: withEnd.length,
            logicalClearance: {
              within300MediaMs: logicalEndWithin,
              pct: Math.round((logicalEndWithin / withEnd.length) * 1000) / 10,
              maxAbsMediaMs: maxAbs(withEnd.map((m) => m.logicalEndMediaMs!)),
              maxAbsWallMs: maxAbs(withEnd.map((m) => m.logicalEndWallMs!)),
            },
            visibleRetirement: {
              within300MediaMs: visibleEndWithin,
              pct: Math.round((visibleEndWithin / withEnd.length) * 1000) / 10,
              maxAbsMediaMs: maxAbs(
                withEnd.map((m) => m.visibleEndMediaMs).filter((v): v is number => v !== null),
              ),
              // Every ending outside the bar (or never seen to retire), named.
              outside: withEnd
                .filter((m) => m.visibleEndMediaMs === null || Math.abs(m.visibleEndMediaMs) > 300)
                .map((m) => `${m.kind}:${m.id}:${m.visibleEndMediaMs ?? 'never'}`),
              spotlightAvgWallMs: avg(
                spotlightCues.map((m) => m.visibleEndWallMs!).filter((v) => v !== null),
              ),
              laserAvgWallMs: avg(
                laserCues.map((m) => m.visibleEndWallMs!).filter((v) => v !== null),
              ),
            },
            fullDomRemoval: {
              within300MediaMs: domEndWithin,
              pct: Math.round((domEndWithin / withEnd.length) * 1000) / 10,
              spotlightAvgWallMs: avg(
                spotlightCues.map((m) => m.domEndWallMs!).filter((v) => v !== null),
              ),
              spotlightAvgMediaMs: avg(
                spotlightCues.map((m) => m.domEndMediaMs!).filter((v) => v !== null),
              ),
              laserAvgWallMs: avg(laserCues.map((m) => m.domEndWallMs!).filter((v) => v !== null)),
              laserAvgMediaMs: avg(
                laserCues.map((m) => m.domEndMediaMs!).filter((v) => v !== null),
              ),
            },
            lost: totalLost,
            obsoleteOrStray: totalStray,
          };
          summaryBySpeed[`${speed}x`] = stats;
          traceBySpeed[`${speed}x`] = { stats, cueMetrics, lessons: lessonTraces };
          if (process.env.GTP_P6_BENCHMARK_TRACE) {
            writeFileSync(
              process.env.GTP_P6_BENCHMARK_TRACE,
              `${JSON.stringify(traceBySpeed, null, 2)}\n`,
            );
          }

          expect(stats.cues).toBeGreaterThanOrEqual(30);
          expect(stats.onsetPct).toBeGreaterThanOrEqual(90);
          expect(stats.onsetBeyond1s).toBe(0);
          // P6 blocker 1: assert RENDERED visible retirement >= 90% at every speed (0.75×, 1×, 1.5×),
          // while keeping logicalClearance and fullDomRemoval as separate diagnostics.
          expect(
            stats.visibleRetirement.pct,
            `visible retirement @ ${speed}x`,
          ).toBeGreaterThanOrEqual(90);
          expect(
            stats.logicalClearance.pct,
            `logical clearance @ ${speed}x`,
          ).toBeGreaterThanOrEqual(90);
          expect(stats.lost).toBe(0);
          expect(stats.obsoleteOrStray).toBe(0);
        }

        // P6 blocker 3: verify E6 classroom layers match playback visibility rules —
        // slide marks and pointer overlays are hidden while the lecture board is open,
        // and return according to cursor state when the board closes.
        // What is RENDERED is asserted (a slide element, an annotation mark, the spotlight's
        // svg, the laser's dot, a board element), not the presence of an empty host.
        const layerVisibility = await page.evaluate(async () => {
          const setter = (
            window as unknown as Record<string, (payload: Record<string, unknown>) => void>
          ).__setClassroomSnapshot;
          // Longer than the pinned 300 ms exit fade, like the capture script's settle.
          const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 500));
          const rendered = () => ({
            boardElement:
              document.querySelector('#eval-lecture-board-layer #screen-element-wb_eq') !== null,
            slideElement: document.getElementById('screen-element-el-1') !== null,
            annotation: document.querySelector('[data-lecture-mark^="annotate-"]') !== null,
            spotlight: document.querySelector('#eval-spotlight-host svg') !== null,
            laserDot: document.querySelector('#eval-laser-host > div > div') !== null,
          });
          const mark = { id: 'mark', type: 'annotate', elementId: 'el-1', mark: 'underline' };
          const spot = { index: 0, id: 'spot', type: 'spotlight', elementId: 'el-1' };
          const laser = { index: 1, id: 'las', type: 'laser', elementId: 'el-2' };
          const boardElements = [
            {
              id: 'wb_eq',
              type: 'text',
              left: 60,
              top: 40,
              width: 300,
              height: 60,
              content: '<p style="font-size: 24px;">y = 8</p>',
            },
          ];
          const marks = { revealedElementIds: ['el-2'], annotations: [mark] };

          // 1. Open board; the cursor state ALSO holds slide marks, a spotlight and a laser.
          setter({ open: true, elements: boardElements, marks, effects: [spot, laser] });
          await settle();
          const openWithEverything = rendered();

          // 2. The board closes: marks + spotlight return, and no laser (the cursor has none).
          setter({ open: false, elements: [], marks, effects: [spot] });
          await settle();
          const closedMarksAndSpotlight = rendered();

          // 3. Closed, the cursor holds a laser only.
          setter({ open: false, elements: [], effects: [laser] });
          await settle();
          const closedLaserOnly = rendered();

          // 4. Open again over that laser, then closed with nothing held.
          setter({ open: true, elements: boardElements, effects: [laser] });
          await settle();
          const openOverLaser = rendered();
          setter({ open: false, elements: [] });
          await settle();
          const closedEmpty = rendered();

          return {
            openWithEverything,
            closedMarksAndSpotlight,
            closedLaserOnly,
            openOverLaser,
            closedEmpty,
          };
        });

        const boardOnly = {
          boardElement: true,
          slideElement: false,
          annotation: false,
          spotlight: false,
          laserDot: false,
        };
        expect(layerVisibility.openWithEverything).toEqual(boardOnly);
        expect(layerVisibility.closedMarksAndSpotlight).toEqual({
          boardElement: false,
          slideElement: true,
          annotation: true,
          spotlight: true,
          laserDot: false,
        });
        expect(layerVisibility.closedLaserOnly).toEqual({
          boardElement: false,
          slideElement: true,
          annotation: false,
          spotlight: false,
          laserDot: true,
        });
        expect(layerVisibility.openOverLaser).toEqual(boardOnly);
        expect(layerVisibility.closedEmpty).toEqual({
          boardElement: false,
          slideElement: true,
          annotation: false,
          spotlight: false,
          laserDot: false,
        });

        // ~200 ms short-wait regressions in real Chromium
        const shortWait: Record<string, unknown> = {};
        for (const waitType of ['activity', 'learner_pause'] as const) {
          const waitAction: Action =
            waitType === 'activity'
              ? ({ id: 'sw_act', type: 'activity' } as unknown as Action)
              : ({
                  id: 'sw_pause',
                  type: 'pause',
                  purpose: 'think',
                  resume: 'learner',
                } as unknown as Action);
          const actions: Action[] = [
            { id: 'sw_laser', type: 'laser', elementId: 'el-1', color: '#ef4444' } as Action,
            waitAction,
            {
              id: 'sw_after',
              type: 'speech',
              text: 'Speech right after short 200 ms wait.',
              audioId: 'sw_after',
              audioProvenance: { measuredDurationMs: 650 },
            } as unknown as Action,
          ];
          const res = (await page.evaluate(
            async (payload) => {
              const runner = (
                window as unknown as Record<
                  string,
                  (cfg: unknown) => Promise<ClassroomPlaybackResult>
                >
              ).__runClassroomPlayback;
              return await runner(payload);
            },
            {
              slideElements: SLIDE_ELEMENTS,
              actions,
              clipsMs: { sw_after: 650 },
              speed: 1,
              waitMs: 200,
              shortWaitCaptureAfterSpeechId: 'sw_after',
            },
          )) as ClassroomPlaybackResult;
          shortWait[waitType] = res.afterShortWaitState;
          expect(res.afterShortWaitState?.laserElementId).toBeNull();
        }

        const summary = JSON.stringify(
          { speeds: summaryBySpeed, e6Layers: layerVisibility, shortWait200ms: shortWait },
          null,
          2,
        );
        // Evidence file for the handoff (optional): the same summary the log prints.
        if (process.env.GTP_P6_BENCHMARK_OUT) {
          writeFileSync(process.env.GTP_P6_BENCHMARK_OUT, `${summary}\n`);
        }
        console.log('[p6-chromium-benchmark]', summary);
      } finally {
        await browser.close();
      }
    },
    180_000,
  );
});
