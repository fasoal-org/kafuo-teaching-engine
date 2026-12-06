/**
 * GTP Fix Plan V1.1 Phase 8 numeric bar (plan §5 Phase E, D-S thresholds), on fixtures:
 * `tests/fixtures/phase8-sync-cues.v1.json` holds synthetic lessons with known clip
 * durations and 38 labelled cues (spotlights, lasers, board drawings, and since V1.1 E1/E3 an
 * `until` mark and a split-at-cue spotlight in lesson F). Each lesson is played
 * by the real `PlaybackEngine` + `ActionEngine` + lecture board store against a fake clip
 * player (media time = wall × rate, `ended` at the clip's duration; no bytes, no TTS) at
 * 0.75×, 1× and 1.5×, in four runs:
 * - steady: the whole lesson at one speed;
 * - dynamic: a speed change and a 2 s pause/resume, both landing mid-cue;
 * - media (E-review): every clip starts 400 ms late (loading) and a clip stalls for 1 s, so
 *   wall time and media time differ; an effect's cap does not run while its clip loads;
 * - seek: jumps into each lesson (≥ 30 evaluated cues per speed), then play on; lesson E
 *   has a cap-only effect before an activity and a learner pause (not restored past them)
 *   and a partly used cap (restored with what is left, checked on its own).
 * An activity or a learner pause ends after 4 s of the learner's (wall) time.
 *
 * Observed cue times are read on the lesson's media clock (the clip position, or the reading
 * timer's media time for a speech without audio). Per speed and run:
 * - onset within −500/+300 ms for ≥ 90 % of cues, and none beyond 1 s;
 * - end within ±300 ms for ≥ 90 % of cues with an end;
 * - zero obsolete or lost effects.
 * This proves the mechanism (Phase 8). Real narration and semantic alignment are Phase 9.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { placeAuthoredCues } from '@/lib/choreography/authored-cues';
import { endLectureBoard } from '@/lib/action/lecture-board';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import { resetLectureMarks, useLectureMarksStore } from '@/lib/store/lecture-marks';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import fixture from '../fixtures/phase8-sync-cues.v1.json';
import { FakeMediaAudio } from './fake-media-audio';

vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({ whiteboard: { get: () => ({ success: false }) } }),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ pushSnapshot: vi.fn() }) },
}));
vi.mock('@/lib/store/media-generation', () => ({
  isMediaPlaceholder: () => false,
  useMediaGenerationStore: {
    getState: () => ({ tasks: {}, getTask: vi.fn() }),
    subscribe: vi.fn(),
  },
}));
vi.mock('@/lib/store/settings', () => ({
  useSettingsStore: { getState: () => ({ ttsEnabled: false }) },
}));
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

type FixtureAction = {
  t: string;
  id: string;
  clipMs?: number;
  words?: number;
  formed?: boolean;
  /** V1.1 E1: the action id that ends an annotate mark. */
  until?: string;
};
type Cue = {
  id: string;
  kind: 'spotlight' | 'laser' | 'drawing' | 'mark';
  onsetMs: number;
  endMs?: number;
};
type Lesson = { id: string; seekTo: string[]; actions: FixtureAction[]; cues: Cue[] };
/** GTP V1.1 E-review M1: the learner's time on an activity or a learner pause (wall ms). */
const LEARNER_MS = 4000;

const LESSONS = fixture.lessons as Lesson[];
const SPEEDS = [0.75, 1, 1.5] as const;
/** The dynamic run's second speed, from each first speed. */
const SWITCH_TO: Record<number, number> = { 0.75: 1.5, 1: 0.75, 1.5: 1 };

function toAction(a: FixtureAction): Action {
  switch (a.t) {
    case 'speech': {
      const text = a.words
        ? Array.from({ length: a.words }, (_, i) => (i === 0 ? `line-${a.id}` : 'word')).join(' ')
        : `line-${a.id} spoken`;
      return {
        id: a.id,
        type: 'speech',
        text,
        ...(a.clipMs ? { audioId: a.id, audioProvenance: { measuredDurationMs: a.clipMs } } : {}),
      } as unknown as Action;
    }
    case 'spotlight':
    case 'laser':
      return { id: a.id, type: a.t, elementId: a.id } as Action;
    case 'annotate':
      return {
        id: a.id,
        type: 'annotate',
        elementId: a.id,
        mark: 'circle',
        ...(a.until ? { until: a.until } : {}),
      } as Action;
    case 'wb_open':
      return { id: a.id, type: 'wb_open' } as Action;
    case 'text':
      return {
        id: a.id,
        type: 'wb_draw_text',
        elementId: a.id,
        content: a.id,
        x: 60,
        y: 60,
      } as Action;
    case 'latex':
      return {
        id: a.id,
        type: 'wb_draw_latex',
        elementId: a.id,
        latex: 'y = 3(0) + 8 = 8',
        x: 60,
        y: 200,
        ...(a.formed ? { formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 } } : {}),
      } as Action;
    case 'activity':
      return { id: a.id, type: 'activity' } as unknown as Action;
    case 'learner_pause':
      return { id: a.id, type: 'pause', purpose: 'think', resume: 'learner' } as unknown as Action;
    default:
      throw new Error(`unknown fixture action ${a.t}`);
  }
}

/** Lesson media start (ms) and duration of each speech, from the fixture alone. */
function speechTimes(lesson: Lesson) {
  const times = new Map<string, { start: number; duration: number }>();
  let at = 0;
  for (const a of lesson.actions) {
    if (a.t !== 'speech') continue;
    const duration = a.clipMs ?? Math.max(2000, (a.words ?? 0) * fixture.rules.readingMsPerWord);
    times.set(a.id, { start: at, duration });
    at += duration;
  }
  return times;
}

type Observed = { on: number[]; off: number[] };

class Run {
  readonly audio: FakeMediaAudio;
  readonly engine: PlaybackEngine;
  readonly events = new Map<string, Observed>();
  readonly stray: string[] = [];
  completed = false;
  private speed: number;
  private segment: { id: string; start: number; voiced: boolean } | null = null;
  private lastEnd = 0;
  private acc = 0; // reading-timer media ms of the current segment
  private mark = 0;
  private running = true;
  private learnerDone: (() => void) | null = null; // the learner finished while paused
  private unsubscribe: () => void;

  /**
   * `startDelayMs`: wall ms each clip takes to start (loading). The learner ends an
   * activity or a learner pause after {@link LEARNER_MS} wall ms (on resume, if paused then).
   */
  constructor(
    private readonly lesson: Lesson,
    speed: number,
    startDelayMs = 0,
  ) {
    this.speed = speed;
    const times = speechTimes(lesson);
    const byText = new Map<string, string>();
    const actions = lesson.actions.map((a) => {
      const action = toAction(a);
      if (action.type === 'speech') byText.set((action as { text: string }).text, a.id);
      return action;
    });
    const clips: Record<string, number> = {};
    for (const a of lesson.actions) if (a.clipMs) clips[a.id] = a.clipMs;
    this.audio = new FakeMediaAudio(clips, startDelayMs);
    this.audio.setPlaybackRate(speed);
    const scene = {
      id: `scene-${lesson.id}`,
      stageId: 'stage-p8',
      type: 'slide',
      title: lesson.id,
      order: 1,
      content: { type: 'slide', canvas: {} },
      actions,
    } as unknown as Scene;
    const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
    const actionEngine = new ActionEngine(stage as unknown as StageStore);
    this.engine = new PlaybackEngine([scene], actionEngine, this.audio.asPlayer(), {
      getPlaybackSpeed: () => this.speed,
      onSpeechStart: (text) => {
        const id = byText.get(text)!;
        const voiced = lesson.actions.find((a) => a.id === id)?.clipMs !== undefined;
        this.segment = { id, start: times.get(id)!.start, voiced };
        this.acc = 0;
        this.mark = Date.now();
      },
      onSpeechEnd: () => {
        if (this.segment) {
          const t = times.get(this.segment.id)!;
          this.lastEnd = t.start + t.duration;
        }
        this.segment = null;
      },
      onComplete: () => {
        this.completed = true;
      },
      onActivityStart: (activity) => this.learner(() => this.engine.completeActivity(activity.id)),
      onAuthoredPauseStart: (pause) => {
        if (pause.resume === 'learner') this.learner(() => this.engine.continueAfterPause());
      },
    });
    const cueIds = new Set(lesson.cues.map((cue) => cue.id));
    let previous = this.snapshot();
    this.unsubscribe = useCanvasStore.subscribe(() => {
      const next = this.snapshot();
      const at = this.clock();
      for (const key of ['spotlight', 'laser'] as const) {
        if (next[key] === previous[key]) continue;
        if (previous[key]) this.observed(previous[key]).off.push(at);
        if (next[key]) {
          if (!cueIds.has(next[key])) this.stray.push(next[key]);
          this.observed(next[key]).on.push(at);
        }
      }
      for (const id of next.board) {
        if (!previous.board.includes(id)) this.observed(id).on.push(at);
      }
      previous = next;
    });
    // V1.1 E1: an annotate mark is on from the moment it is drawn until removed.
    let marks: string[] = [];
    const unsubscribeMarks = useLectureMarksStore.subscribe((state) => {
      const next = state.annotations.map((a) => a.id);
      const at = this.clock();
      for (const id of next) if (!marks.includes(id)) this.observed(id).on.push(at);
      for (const id of marks) if (!next.includes(id)) this.observed(id).off.push(at);
      marks = next;
    });
    const unsubscribeCanvas = this.unsubscribe;
    this.unsubscribe = () => {
      unsubscribeCanvas();
      unsubscribeMarks();
    };
  }

  private snapshot() {
    const state = useCanvasStore.getState();
    return {
      spotlight: state.spotlightElementId,
      laser: state.laserElementId,
      board: (state.lectureBoard?.whiteboard.elements ?? []).map((el) => el.id),
    };
  }

  private observed(id: string): Observed {
    let entry = this.events.get(id);
    if (!entry) {
      entry = { on: [], off: [] };
      this.events.set(id, entry);
    }
    return entry;
  }

  /** The learner ends the wait after LEARNER_MS wall ms (on resume if playback is paused). */
  private learner(done: () => void): void {
    setTimeout(() => {
      if (this.running) done();
      else this.learnerDone = done;
    }, LEARNER_MS);
  }

  /**
   * The lesson's media clock: the clip position, or the reading timer's media time. A voiced
   * segment whose clip has not started yet (loading) is at its start.
   */
  clock(): number {
    const seg = this.segment;
    if (!seg) return this.lastEnd;
    if (seg.voiced) {
      return seg.start + (this.audio.currentClip() === seg.id ? this.audio.getCurrentTime() : 0);
    }
    return seg.start + this.acc + (this.running ? (Date.now() - this.mark) * this.speed : 0);
  }

  private settle(): void {
    if (this.running) this.acc += (Date.now() - this.mark) * this.speed;
    this.mark = Date.now();
  }

  setSpeed(next: number): void {
    this.settle();
    this.speed = next;
    this.audio.setPlaybackRate(next);
    this.engine.setPlaybackSpeed(next);
  }

  pause(): void {
    this.settle();
    this.running = false;
    this.engine.pause();
  }

  resume(): void {
    this.settle();
    this.running = true;
    this.engine.resume();
    const done = this.learnerDone;
    this.learnerDone = null;
    done?.();
  }

  async seek(speechId: string): Promise<number> {
    const index = this.lesson.actions.findIndex((a) => a.id === speechId);
    this.lastEnd = speechTimes(this.lesson).get(speechId)!.start;
    this.segment = null;
    this.events.clear();
    this.stray.length = 0;
    expect(await this.engine.jumpToAction(index, { autoplay: true })).toBe(true);
    return index;
  }

  async playToEnd(): Promise<void> {
    for (let i = 0; i < 2000 && !this.completed; i++) {
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(this.completed).toBe(true);
  }

  dispose(): void {
    this.unsubscribe();
    this.engine.stop();
    resetLectureMarks();
  }
}

type Scored = { cue: Cue; onsetErr: number | null; endErr: number | null; extraOns: number };

/**
 * `fromMs`: the seek target. EXPECTATION CHANGED (E-review minor): an effect restored by a
 * seek is due at the target, not at its original onset before it (a cue at or after the
 * target is scored as before). Needed once a seek lands mid-effect (lesson F, f2__cue1: the
 * mark m1 began at 3,000 and is restored at 5,000); earlier restored cues began at their
 * target, so their scores do not change.
 */
function score(run: Run, cues: Cue[], fromMs = 0): Scored[] {
  return cues.map((cue) => {
    const seen = run.events.get(cue.id);
    const onset = seen?.on[0];
    const end = onset === undefined ? undefined : seen!.off.find((t) => t >= onset);
    return {
      cue,
      onsetErr: onset === undefined ? null : onset - Math.max(cue.onsetMs, fromMs),
      endErr: cue.endMs === undefined || end === undefined ? null : end - cue.endMs,
      extraOns: cue.kind === 'drawing' ? 0 : Math.max(0, (seen?.on.length ?? 0) - 1),
    };
  });
}

type Summary = {
  cues: number;
  onsetWithin: number;
  onsetBeyond1s: number;
  ends: number;
  endWithin: number;
  lost: number;
  obsolete: number;
};

function summarize(scored: Scored[], stray: number): Summary {
  const withEnd = scored.filter((s) => s.cue.endMs !== undefined);
  return {
    cues: scored.length,
    onsetWithin: scored.filter(
      (s) => s.onsetErr !== null && s.onsetErr >= -500 && s.onsetErr <= 300,
    ).length,
    onsetBeyond1s: scored.filter((s) => s.onsetErr !== null && Math.abs(s.onsetErr) > 1000).length,
    ends: withEnd.length,
    endWithin: withEnd.filter((s) => s.endErr !== null && Math.abs(s.endErr) <= 300).length,
    // Lost: a cue never shown, or an effect that never cleared.
    lost:
      scored.filter((s) => s.onsetErr === null).length +
      withEnd.filter((s) => s.onsetErr !== null && s.endErr === null).length,
    obsolete: stray + scored.reduce((n, s) => n + s.extraOns, 0),
  };
}

function expectBar(label: string, summary: Summary): void {
  const detail = `${label}: ${JSON.stringify(summary)}`;
  process.stdout.write(`[phase8-bar] ${detail}\n`);
  expect(summary.onsetWithin / summary.cues, detail).toBeGreaterThanOrEqual(0.9);
  expect(summary.onsetBeyond1s, detail).toBe(0);
  if (summary.ends > 0)
    expect(summary.endWithin / summary.ends, detail).toBeGreaterThanOrEqual(0.9);
  expect(summary.lost, detail).toBe(0);
  expect(summary.obsolete, detail).toBe(0);
}

/**
 * E-review minor: the E1 `until` mark (m1) and the E3 split cue (c1) are each checked on
 * their own, so the aggregate bar cannot hide a miss on either. Returns how many it checked.
 */
const PER_CUE_IDS: ReadonlySet<string> = new Set(['m1', 'c1']);

function expectPerCue(label: string, scored: Scored[]): number {
  let checked = 0;
  for (const s of scored) {
    if (!PER_CUE_IDS.has(s.cue.id)) continue;
    checked += 1;
    const detail = `${label} ${s.cue.id}: ${JSON.stringify(s)}`;
    expect(s.onsetErr, detail).not.toBeNull();
    expect(s.onsetErr!, detail).toBeGreaterThanOrEqual(-500);
    expect(s.onsetErr!, detail).toBeLessThanOrEqual(300);
    if (s.cue.endMs !== undefined) {
      expect(s.endErr, detail).not.toBeNull();
      expect(Math.abs(s.endErr!), detail).toBeLessThanOrEqual(300);
    }
    expect(s.extraOns, detail).toBe(0);
  }
  return checked;
}

function add(into: Summary, s: Summary): Summary {
  return {
    cues: into.cues + s.cues,
    onsetWithin: into.onsetWithin + s.onsetWithin,
    onsetBeyond1s: into.onsetBeyond1s + s.onsetBeyond1s,
    ends: into.ends + s.ends,
    endWithin: into.endWithin + s.endWithin,
    lost: into.lost + s.lost,
    obsolete: into.obsolete + s.obsolete,
  };
}

const EMPTY: Summary = {
  cues: 0,
  onsetWithin: 0,
  onsetBeyond1s: 0,
  ends: 0,
  endWithin: 0,
  lost: 0,
  obsolete: 0,
};

describe('Phase 8 numeric bar (fixtures, no spend)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    endLectureBoard();
    useCanvasStore.getState().clearAllEffects();
    useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
    resetLectureMarks();
  });
  afterEach(() => vi.useRealTimers());

  it('the fixture holds at least 30 labelled cues', () => {
    expect(LESSONS.reduce((n, lesson) => n + lesson.cues.length, 0)).toBeGreaterThanOrEqual(30);
  });

  it('V1.1 E3: lesson F is the list the authored-cue split produces (c1 at the clip boundary)', () => {
    const authored = [
      { id: 'f1', type: 'speech', text: 'first sentence.' },
      { id: 'm1', type: 'annotate', elementId: 'm1', mark: 'circle', until: 'f3' },
      { id: 'c1', type: 'spotlight', elementId: 'c1', anchor: { text: 'second half' } },
      { id: 'f2', type: 'speech', text: 'first half then second half.' },
      { id: 'f3', type: 'speech', text: 'last sentence.' },
    ] as unknown as Parameters<typeof placeAuthoredCues>[0];
    const placed = placeAuthoredCues(authored);
    const lesson = LESSONS.find((item) => item.id === 'F-split-cue-and-until')!;
    expect(placed.split).toBe(1);
    expect(placed.actions.map((action) => action.id)).toEqual(lesson.actions.map((a) => a.id));
  });

  it('a pause inside a landing step: the waiting drawings land with the media time they had left', async () => {
    const lesson = LESSONS.find((item) => item.id === 'B-board-steps')!;
    const run = new Run(lesson, 1);
    run.engine.start();
    // b0 ends at 2,000 ms, the board opens (500 ms), t1 lands and b1 starts at wall 2,500.
    await vi.advanceTimersByTimeAsync(2950); // media 2,450: t2 (2,900) is still waiting
    run.pause();
    await vi.advanceTimersByTimeAsync(2000);
    expect(run.events.has('t2')).toBe(false); // a paused step lands nothing
    run.resume();
    await run.playToEnd();
    const scored = score(
      run,
      lesson.cues.filter((cue) => cue.id === 't2' || cue.id === 't3'),
    );
    for (const s of scored)
      expect(Math.abs(s.onsetErr ?? Infinity), s.cue.id).toBeLessThanOrEqual(50);
    run.dispose();
  });

  for (const speed of SPEEDS) {
    it(`steady ${speed}×: onset, end, lost and obsolete within the bar`, async () => {
      let total = EMPTY;
      let perCue = 0;
      for (const lesson of LESSONS) {
        const run = new Run(lesson, speed);
        run.engine.start();
        await run.playToEnd();
        const scored = score(run, lesson.cues);
        perCue += expectPerCue(`steady ${speed}× ${lesson.id}`, scored);
        total = add(total, summarize(scored, run.stray.length));
        run.dispose();
        endLectureBoard();
      }
      expect(total.cues).toBeGreaterThanOrEqual(30);
      expectBar(`steady ${speed}×`, total);
      expect(perCue).toBe(2);
    });

    it(`dynamic ${speed}× → ${SWITCH_TO[speed]}× with a pause: within the bar`, async () => {
      let total = EMPTY;
      let perCue = 0;
      for (const lesson of LESSONS) {
        const run = new Run(lesson, speed);
        run.engine.start();
        await vi.advanceTimersByTimeAsync(2600);
        run.setSpeed(SWITCH_TO[speed]!);
        await vi.advanceTimersByTimeAsync(3500);
        run.pause();
        await vi.advanceTimersByTimeAsync(2000);
        run.resume();
        await run.playToEnd();
        const scored = score(run, lesson.cues);
        perCue += expectPerCue(`dynamic ${speed}× ${lesson.id}`, scored);
        total = add(total, summarize(scored, run.stray.length));
        run.dispose();
        endLectureBoard();
      }
      expect(total.cues).toBeGreaterThanOrEqual(30);
      expectBar(`dynamic ${speed}×`, total);
      expect(perCue).toBe(2);
    });

    it(`media ${speed}×: clips start 400 ms late and one stalls 1 s: within the bar`, async () => {
      let total = EMPTY;
      let perCue = 0;
      for (const lesson of LESSONS) {
        const run = new Run(lesson, speed, 400);
        run.engine.start();
        await vi.advanceTimersByTimeAsync(2600);
        run.audio.stall(true); // buffering: wall time runs, media time does not
        await vi.advanceTimersByTimeAsync(1000);
        run.audio.stall(false);
        await run.playToEnd();
        const scored = score(run, lesson.cues);
        perCue += expectPerCue(`media ${speed}× ${lesson.id}`, scored);
        total = add(total, summarize(scored, run.stray.length));
        run.dispose();
        endLectureBoard();
      }
      expect(total.cues).toBeGreaterThanOrEqual(30);
      expectBar(`media ${speed}×`, total);
      expect(perCue).toBe(2);
    });

    it(`seek ${speed}×: restored and later cues within the bar, nothing obsolete`, async () => {
      let total = EMPTY;
      const partial: Scored[] = [];
      // E-review minor: per-cue m1/c1 checks per seek target (f2, f2__cue1: both alive or
      // later; f3: both finished, so neither may show).
      const perCue: Record<string, number> = {};
      const finishedShown: Record<string, string[]> = {};
      // The only restored cue that began before its target (so the only score `fromMs` moves).
      const restoredEarly: string[] = [];
      for (const lesson of LESSONS)
        for (const seekTo of lesson.seekTo) {
          const run = new Run(lesson, speed);
          const index = await run.seek(seekTo);
          const target = speechTimes(lesson).get(seekTo)!.start;
          const position = (id: string) => lesson.actions.findIndex((a) => a.id === id);
          // After the target: full evaluation. Before it: an effect still alive at the target
          // is restored (onset and end checked); a finished one must not show; drawings before
          // the target are rebuilt at once by design and are not cues of this run.
          const evaluated = lesson.cues.filter((cue) =>
            position(cue.id) > index
              ? true
              : cue.kind !== 'drawing' && cue.endMs !== undefined && cue.endMs > target,
          );
          const finished = lesson.cues.filter(
            (cue) =>
              position(cue.id) < index &&
              cue.kind !== 'drawing' &&
              cue.endMs !== undefined &&
              cue.endMs <= target,
          );
          await run.playToEnd();
          const shownFinished = finished.filter((cue) => run.events.has(cue.id)).length;
          restoredEarly.push(
            ...evaluated.filter((cue) => cue.onsetMs < target).map((cue) => `${seekTo}:${cue.id}`),
          );
          const scored = score(run, evaluated, target);
          if (seekTo === 'e3') partial.push(...scored.filter((s) => s.cue.id === 'lp'));
          if (lesson.id === 'F-split-cue-and-until') {
            perCue[seekTo] = expectPerCue(`seek ${speed}× ${seekTo}`, scored);
            finishedShown[seekTo] = finished
              .filter((cue) => PER_CUE_IDS.has(cue.id) && run.events.has(cue.id))
              .map((cue) => cue.id);
          }
          total = add(total, summarize(scored, run.stray.length + shownFinished));
          run.dispose();
          endLectureBoard();
        }
      expect(total.cues).toBeGreaterThanOrEqual(30);
      expectBar(`seek ${speed}×`, total);
      // E-review M1: the partly used cap (a board open took 500 of its 2,500 media ms) is
      // restored with what is left, exactly, not hidden by the aggregate bar.
      expect(partial).toHaveLength(1);
      expect(Math.abs(partial[0]!.endErr ?? Infinity)).toBeLessThanOrEqual(50);
      expect(perCue).toEqual({ f2: 2, f2__cue1: 2, f3: 0 });
      expect(restoredEarly).toEqual(['f2__cue1:m1']);
      expect(finishedShown).toEqual({ f2: [], f2__cue1: [], f3: [] });
    });
  }
});
