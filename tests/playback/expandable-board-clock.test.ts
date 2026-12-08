/**
 * The playback timing contract on the expandable runtime (`lib/playback/engine.ts`): a
 * step's entries land on the step's own clock, which starts when the narration really
 * starts. A fake clock and a narration player whose start, position and reported length
 * the test controls; every expected time is stated by hand from the schedule
 * (offset ÷ speed after the clock's start).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api/stage-api', () => ({
  createStageAPI: () => ({
    whiteboard: { get: () => ({ success: false }) },
  }),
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
vi.mock('@/lib/i18n', () => ({ getClientTranslation: () => '' }));

import { endLectureBoard } from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import { useSettingsStore } from '@/lib/store/settings';
import type { Action } from '@/lib/types/action';

import {
  act,
  installBrowserSpeech,
  legacyText,
  refer,
  runScene,
  settle,
  speech,
  text,
  type FakeClip,
  type Run,
} from './expandable-board-harness';

/** Three texts and their speech. With a clip of 3,000 ms the offsets are 0, 900, 1800. */
const step = (measuredMs = 3000): Action[] => [
  text(1, 40),
  text(2, 140),
  text(3, 240),
  speech('s1', 'c1', measuredMs),
];
const six = (measuredMs: number): Action[] => [
  ...[1, 2, 3, 4, 5, 6].map((n) => text(n, 40 + n * 70)),
  speech('s1', 'c1', measuredMs),
];
const landings = (r: Run, count: number): (number | undefined)[] =>
  Array.from({ length: count }, (_, k) => r.at(`a-wb_${k + 1}`));

let runs: Run[] = [];
function run(actions: Action[], clips: Record<string, FakeClip>, options = {}): Run {
  const r = runScene(actions, clips, options);
  runs.push(r);
  return r;
}

beforeEach(() => {
  vi.useFakeTimers();
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
});
afterEach(() => {
  for (const r of runs) r.dispose();
  runs = [];
  endLectureBoard();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the clip clock', () => {
  it('a start at once: entry 0 at the cue, the later entries at their offsets', async () => {
    const r = run(step(), { c1: { mediaMs: 3000 } });
    r.engine.start();
    await settle();
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    await vi.advanceTimersByTimeAsync(899);
    expect(r.at('a-wb_2')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(landings(r, 3)).toEqual([0, 900, 1800]);
    // The elements are in the store at those same moments, in stored order.
    expect([...r.landed.entries()]).toEqual([
      ['wb_1', 0],
      ['wb_2', 900],
      ['wb_3', 1800],
    ]);
    expect(r.started.get('s1')).toBe(0);
  });

  it('a late start: nothing after entry 0 lands before the clock starts', async () => {
    // The clip takes 1,200 ms to start: longer than the first offset.
    const r = run(step(), { c1: { mediaMs: 3000, start: 1200 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1199);
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    // The speech was asked to play at the cue: the board never held it back.
    expect(r.started.get('s1')).toBe(0);
    await vi.advanceTimersByTimeAsync(3000);
    // Clock start at 1,200: offsets 900 and 1,800 after it.
    expect(landings(r, 3)).toEqual([0, 2100, 3000]);
  });

  it('a position that stops in the middle of the clip: no landing until it moves, no catch-up', async () => {
    const r = run(step(), { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(300);
    r.audio.stall(true); // the clip stands at 300 ms
    await vi.advanceTimersByTimeAsync(3000); // wall 3,300
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    r.audio.stall(false);
    await vi.advanceTimersByTimeAsync(3000);
    // The clip reaches 900 at wall 3,900 and 1,800 at wall 4,800: each entry lands as the
    // clip reaches it, and the second is not pulled forward by the time lost.
    expect(landings(r, 3)).toEqual([0, 3900, 4800]);
  });

  it('a stalled clip is checked again no sooner than 50 ms later: never a tight loop', async () => {
    // Offsets 0, 112.5, 225 (a 450 ms clip). The clip stands at 100 ms: 12.5 ms short.
    const r = run(step(450), { c1: { mediaMs: 450, reportedMs: 0 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(100);
    r.audio.stall(true);
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.at('a-wb_2')).toBeUndefined();
    const delays = timeouts.mock.calls.map((call) => Number(call[1]));
    // The first wake-up sees the position for the first time; every later one waits 50 ms.
    expect(delays.length).toBeGreaterThan(4);
    expect(delays.length).toBeLessThan(50);
    expect(delays.slice(2).every((delay) => delay >= 50)).toBe(true);
    timeouts.mockRestore();
  });

  it('a reported length that differs from the estimate replaces it once, at clock start', async () => {
    // At the cue the clip is taken as 6,000 ms: offsets 0, 900, …, 4500. The player reports
    // 3,000 ms: tail 900, factor 2,100 ÷ 4,500, so the entries are 420 ms apart.
    const r = run(six(6000), { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(3100);
    expect(landings(r, 6)).toEqual([0, 420, 840, 1260, 1680, 2100]);
  });

  it.each([
    ['0', 0],
    ['infinite', Number.POSITIVE_INFINITY],
    ['not a number', Number.NaN],
  ])('a reported length that is %s leaves the estimate of the cue', async (_name, reportedMs) => {
    // 450 ms at the cue: tail 225, factor 0.05, the entries 45 ms apart.
    const r = run(six(450), { c1: { mediaMs: 3000, reportedMs } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(400);
    expect(landings(r, 6)).toEqual([0, 45, 90, 135, 180, 225]);
  });

  it('a step with a formation is never computed again at clock start', async () => {
    // A formula of three parts (1,400 ms) and a text in a 1,150 ms clip: board time 2,300,
    // factor 0.5, the text at 1,150. The player reports 4,600 ms, which changes nothing.
    const formula = act('a-wb_1', 'wb_draw_latex', {
      elementId: 'wb_1',
      groupId: 'wbg_1',
      latex: 'y = 3(0) + 8 = 8',
      x: 60,
      y: 40,
      formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 700 },
    });
    const r = run([formula, text(2, 200), speech('s1', 'c1', 1150)], {
      c1: { mediaMs: 1150, reportedMs: 4600 },
    });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1200);
    expect(landings(r, 2)).toEqual([0, 1150]);
    // Its parts form at the fitted time: 700 × 0.5.
    const element = r.record()!.whiteboard.elements[0] as unknown as {
      formation?: { partMs: number };
    };
    expect(element.formation?.partMs).toBe(350);
  });

  it('a legacy-format step of three keeps its offsets and its 20 ms tolerance', async () => {
    const r = run(
      [legacyText('d1', 40), legacyText('d2', 140), legacyText('d3', 240), speech('s1', 'c1', 450)],
      { c1: { mediaMs: 3000 } },
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(880);
    expect(r.at('d2')).toBeUndefined();
    // The clip stands 20 ms before the offset: a legacy-format entry is due there.
    r.audio.stall(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(r.at('d2')).toBe(900);
    r.audio.stall(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.at('d3')).toBe(1900);
  });

  it('an expandable-format entry is due only when the clock has reached its offset', async () => {
    const r = run(step(), { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(880);
    r.audio.stall(true); // 20 ms before the offset
    await vi.advanceTimersByTimeAsync(500);
    expect(r.at('a-wb_2')).toBeUndefined();
  });
});

describe('no signal, no clock', () => {
  it('a start that never resolves: nothing is armed; the rest lands when the sentence ends', async () => {
    const r = run([...step(), speech('s2')], { c1: { mediaMs: 3000, start: 'never' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    r.audio.end(); // the sentence ends
    await settle();
    // The flush: at once, in stored order.
    expect(landings(r, 3)).toEqual([0, 5000, 5000]);
    expect(r.order()).toEqual(['a-wb_1', 'a-wb_2', 'a-wb_3']);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });

  it('a step that is cancelled before its clock started never lands its later entries', async () => {
    const r = run([...step(), speech('s2')], { c1: { mediaMs: 3000, start: 'never' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    r.engine.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
  });
});

describe('the fallback clocks', () => {
  it('a refused start: the reading timer is the clock, counted from its own start', async () => {
    const r = run(step(), { c1: { mediaMs: 3000, start: 'refused' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2100);
    // The reading timer of this speech is 2,000 ms: the third entry is flushed at its end.
    expect(landings(r, 3)).toEqual([0, 900, 1800]);
  });

  it('a start that is rejected falls back to the reading timer the same way', async () => {
    const r = run(step(), { c1: { mediaMs: 3000, start: 'rejected' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2100);
    expect(landings(r, 3)).toEqual([0, 900, 1800]);
  });

  it('the reading timer with a pause: the clock stops, and runs on when the timer starts again', async () => {
    const r = run(step(), { c1: { mediaMs: 3000, start: 'refused' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(2000); // paused from 500 to 2,500
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    r.engine.resume();
    await vi.advanceTimersByTimeAsync(2000);
    // The clock stood at 500: 400 more to the first offset, 1,300 to the second.
    expect(landings(r, 3)).toEqual([0, 2900, 3800]);
  });

  describe('browser speech', () => {
    const TWO_CHUNKS = act('s1', 'speech', { text: 'First chunk here. Second chunk here.' });
    const spoken = (): Action[] => [
      text(1, 40),
      text(2, 140),
      text(3, 240),
      { ...TWO_CHUNKS, audioProvenance: { measuredDurationMs: 3000 } } as Action,
      speech('s2'),
    ];

    beforeEach(() => {
      const settings = useSettingsStore.getState();
      useSettingsStore.setState({
        ttsEnabled: true,
        ttsProviderId: 'browser-native-tts',
        ttsProvidersConfig: {
          ...settings.ttsProvidersConfig,
          'browser-native-tts': { enabled: true },
        },
      } as never);
    });

    it('starts the clock at the first utterance’s `onstart`, and a later chunk never sets it back', async () => {
      const browser = installBrowserSpeech();
      const r = run(spoken(), {});
      r.engine.start();
      await settle();
      expect(browser.spoken.map((utterance) => utterance.text)).toEqual(['First chunk here.']);
      // The browser has not spoken yet: 2,000 ms pass and nothing after entry 0 lands.
      await vi.advanceTimersByTimeAsync(2000);
      expect(landings(r, 3)).toEqual([0, undefined, undefined]);
      browser.current().onstart!(); // clock start at 2,000
      await vi.advanceTimersByTimeAsync(500);
      browser.current().onend!(); // the first chunk ends at 2,500
      await settle();
      expect(browser.spoken).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(100);
      browser.current().onstart!(); // the second chunk speaks at 2,600: the clock runs on
      await vi.advanceTimersByTimeAsync(2000);
      expect(landings(r, 3)).toEqual([0, 2900, 3800]);
    });

    it('with a pause: the clock stops, and runs on at the first `onstart` after the resume', async () => {
      const browser = installBrowserSpeech();
      const r = run(spoken(), {});
      r.engine.start();
      await settle();
      browser.current().onstart!(); // clock start at 0
      await vi.advanceTimersByTimeAsync(1000);
      expect(landings(r, 3)).toEqual([0, 900, undefined]);
      r.engine.pause(); // the clock stands at 1,000
      expect(browser.cancels()).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(4000); // paused until 5,000
      r.engine.resume();
      await settle();
      // The chunk is spoken again, and has not started: nothing lands yet.
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.at('a-wb_3')).toBeUndefined();
      browser.current().onstart!(); // at 6,000 the clock runs on from 1,000
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.at('a-wb_3')).toBe(6800);
    });

    it('without `onstart`: no clock; the rest lands when the speech ends', async () => {
      const browser = installBrowserSpeech();
      const r = run(spoken(), {});
      r.engine.start();
      await settle();
      await vi.advanceTimersByTimeAsync(3000);
      browser.current().onend!();
      await settle();
      await vi.advanceTimersByTimeAsync(1000);
      expect(landings(r, 3)).toEqual([0, undefined, undefined]);
      browser.current().onend!(); // the last chunk ends at 4,000: the sentence ends
      await settle();
      expect(landings(r, 3)).toEqual([0, 4000, 4000]);
      expect(r.order()).toEqual(['a-wb_1', 'a-wb_2', 'a-wb_3']);
    });
  });
});

describe('pause and resume', () => {
  it('a pause keeps each offset, not a wall-clock remainder', async () => {
    const r = run(step(), { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(400);
    r.engine.pause(); // the clip stands at 400
    await vi.advanceTimersByTimeAsync(5000);
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    r.engine.resume(); // at 5,400
    await vi.advanceTimersByTimeAsync(2000);
    expect(landings(r, 3)).toEqual([0, 5900, 6800]);
  });

  it('a pause during the load of the clip: the resume is the clock start, and entries wait for the clip', async () => {
    // The clip takes 600 ms to load. The engine never pauses a clip that is loading, so it
    // starts at 600 while the lecture is paused, and the engine has recorded no clip.
    const r = run(step(), { c1: { mediaMs: 6000, start: 600 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(200);
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(500); // wall 700: the clip plays since 600
    r.audio.stall(true); // and now stands at 100 ms
    await vi.advanceTimersByTimeAsync(300);
    r.engine.resume(); // wall 1,000: the step takes the audio the player holds
    await vi.advanceTimersByTimeAsync(3000); // wall 4,000, the clip still at 100
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    r.audio.stall(false);
    await vi.advanceTimersByTimeAsync(3000);
    // The clip reaches 900 at wall 4,800 and 1,800 at wall 5,700.
    expect(landings(r, 3)).toEqual([0, 4800, 5700]);
  });

  it('a pause before the clock started leaves the later entries without a timer', async () => {
    const r = run([...step(), speech('s2')], { c1: { mediaMs: 3000, start: 'never' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(200);
    r.engine.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
  });
});

describe('speed', () => {
  it.each([
    [0.75, [0, 1200, 2400]],
    [1, [0, 900, 1800]],
    [1.5, [0, 600, 1200]],
    [2, [0, 450, 900]],
  ])('at %s× the entries land at offset ÷ speed', async (value, expected) => {
    const r = run(step(), { c1: { mediaMs: 3000 } }, { speed: { value } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(landings(r, 3)).toEqual(expected);
  });

  it('a change of speed in a step changes no offset: each entry is armed again from the position', async () => {
    const r = run(step(), { c1: { mediaMs: 3000 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(450);
    r.speed.value = 2;
    r.audio.setPlaybackRate(2);
    r.engine.setPlaybackSpeed(2);
    await vi.advanceTimersByTimeAsync(2000);
    // The clip stood at 450: 450 media ms to the first offset at 2× is 225 of wall time.
    expect(landings(r, 3)).toEqual([0, 675, 1125]);
  });

  it('the fallback stopwatch counts at the new speed from that moment', async () => {
    const r = run(step(), { c1: { mediaMs: 3000, start: 'refused' } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(450);
    r.speed.value = 2;
    r.engine.setPlaybackSpeed(2);
    await vi.advanceTimersByTimeAsync(2000);
    // 450 media ms at 1×, then 2×: 900 is reached at 675 and the reading timer (2,000 ms
    // of media, 1,550 left at 2×) ends at 1,225, after the third entry's 1,125.
    expect(landings(r, 3)).toEqual([0, 675, 1125]);
  });
});

describe('order', () => {
  it('a timer firing out of turn lands the earlier entries first, then its own', async () => {
    // Offsets 0, 112.5, 225. The clip stalls at 50 ms, so both waiting entries are armed
    // again, the second for longer. At 380 the clip jumps to 300: the next timer to fire
    // is the third entry's, at 400, and the second entry has not landed.
    const r = run(step(450), { c1: { mediaMs: 3000, reportedMs: 0 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(50);
    r.audio.stall(true);
    await vi.advanceTimersByTimeAsync(330); // wall 380
    expect(landings(r, 3)).toEqual([0, undefined, undefined]);
    r.audio.seek(300);
    r.audio.stall(false);
    await vi.advanceTimersByTimeAsync(20); // wall 400: the third entry's timer
    expect(landings(r, 3)).toEqual([0, 400, 400]);
    expect(r.order()).toEqual(['a-wb_1', 'a-wb_2', 'a-wb_3']);
    await vi.advanceTimersByTimeAsync(1000);
    // The second entry's own timer, which was still armed, lands nothing again.
    expect(r.order()).toEqual(['a-wb_1', 'a-wb_2', 'a-wb_3']);
  });

  it('equal offsets land in stored order', async () => {
    // A clip length so small that the factor is 0: every entry is due at clock start.
    const r = run(six(Number.MIN_VALUE), { c1: { mediaMs: 3000, reportedMs: 0, start: 200 } });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(199);
    expect(landings(r, 6)).toEqual([0, undefined, undefined, undefined, undefined, undefined]);
    await vi.advanceTimersByTimeAsync(10);
    // Each is armed for 0 ms at clock start (200) and lands at its wake-up, which the timer
    // scheduler gives no sooner than its own minimum delay: all five at the same moment.
    const at = r.at('a-wb_2')!;
    expect(at).toBeGreaterThanOrEqual(200);
    expect(at).toBeLessThanOrEqual(201);
    expect(landings(r, 6)).toEqual([0, at, at, at, at, at]);
    expect(r.order()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `a-wb_${n}`));
    expect(r.elementIds()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `wb_${n}`));
  });

  it('a reference is an entry with a slot of its own, between two drawings', async () => {
    const r = run(
      [
        text(1, 40),
        speech('s0', 'c0', 2000),
        text(2, 140),
        refer('r', 'wb_1'),
        text(3, 240),
        speech('s1', 'c1', 3000),
      ],
      { c0: { mediaMs: 1000 }, c1: { mediaMs: 3000 } },
    );
    r.engine.start();
    await vi.advanceTimersByTimeAsync(4000);
    // The second step's cue is the end of the first clip, at 1,000.
    expect([r.at('a-wb_2'), r.at('r'), r.at('a-wb_3')]).toEqual([1000, 1900, 2800]);
    expect(r.elementIds()).toEqual(['wb_1', 'wb_2', 'wb_3']);
  });
});

describe('the sentence end', () => {
  it('settles the board: an element still forming shows its final value at the boundary', async () => {
    const formula = act('a-wb_1', 'wb_draw_latex', {
      elementId: 'wb_1',
      groupId: 'wbg_1',
      latex: 'y = 3(0) + 8 = 8',
      x: 60,
      y: 40,
      formation: { parts: ['y =', '3(0) + 8', '= 8'], partMs: 5000 },
    });
    // The formula would form for 10,000 ms; the fit brings it into the 1,000 ms clip.
    const r = run([formula, speech('s1', 'c1', 1000), speech('s2', 'c2', 1000)], {
      c1: { mediaMs: 1000 },
      c2: { mediaMs: 1000 },
    });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(500);
    const before = r.record()!.settle;
    await vi.advanceTimersByTimeAsync(600); // the sentence ended at 1,000
    expect(r.record()!.settle).toBe(before + 1);
  });

  it('entries the flush lands are written in their final form', async () => {
    const formula = act('a-wb_2', 'wb_draw_latex', {
      elementId: 'wb_2',
      groupId: 'wbg_1',
      latex: 'x = 1',
      x: 60,
      y: 200,
      formation: { parts: ['x', '= 1'], partMs: 700 },
    });
    const r = run([text(1, 40), formula, speech('s1', 'c1', 3000), speech('s2')], {
      c1: { mediaMs: 3000, start: 'never' },
    });
    r.engine.start();
    await vi.advanceTimersByTimeAsync(1000);
    r.audio.end();
    await settle();
    const element = r.record()!.whiteboard.elements[1] as unknown as { formation?: unknown };
    expect(element.formation).toBeUndefined();
  });
});
