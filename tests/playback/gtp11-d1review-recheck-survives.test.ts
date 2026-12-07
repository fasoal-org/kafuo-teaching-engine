/**
 * GTP fix-plan V1.1 D1-review M1 (6 Dec 2026): an armed or open authored recheck survives a
 * question (interrupt), the board rebuild on the return, and a snapshot restore.
 *
 * - Interrupt: the saved return point keeps the recheck's original (`conditional.after`);
 *   the return re-arms it, so the recheck plays again (not skipped).
 * - Rebuild: a return with lecture-board drawings replays the prefix from an earlier speech;
 *   the armed recheck is carried through that jump. The replay does not ask the original
 *   again (its answer is recorded and its decision was the recheck): it goes to the recheck.
 * - Snapshot: the progress snapshot at the recheck carries the armed id (captured before it
 *   is consumed); an engine restored from it plays the recheck.
 * A plain jump still drops an armed recheck (D1, unchanged).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackEngine } from '@/lib/playback/engine';
import { useLectureMarksStore } from '@/lib/store/lecture-marks';
import type { PlaybackSnapshot } from '@/lib/playback/types';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { ActionEngine } from '@/lib/action/engine';
import type { AudioPlayer } from '@/lib/utils/audio-player';

const speech = (id: string): Action =>
  ({ id, type: 'speech', text: `speech ${id}` }) as unknown as Action;
const activity = (id: string, after?: string): Action =>
  ({
    id,
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'Check',
    inputType: 'numeric',
    evaluation: 'deterministic',
    ...(after ? { conditional: { after, when: 'incorrect' } } : {}),
  }) as unknown as Action;

const sceneOf = (actions: Action[]) =>
  ({
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  }) as unknown as Scene;

const PLAIN = [speech('sp-1'), activity('act'), activity('act-recheck', 'act'), speech('sp-next')];
const BOARD = [
  speech('sp-1'),
  { id: 'wb-open', type: 'wb_open' } as unknown as Action,
  {
    id: 'wb-text',
    type: 'wb_draw_text',
    content: 'x',
    x: 0,
    y: 0,
  } as unknown as Action,
  speech('sp-2'),
  activity('act'),
  activity('act-recheck', 'act'),
  speech('sp-next'),
];

function createActionEngine(): ActionEngine {
  return {
    execute: vi.fn(async () => {}),
    clearEffects: vi.fn(),
    clearCappedEffects: vi.fn(),
    resetPlaybackVisualState: vi.fn(),
    pauseEffects: vi.fn(),
    resumeEffects: vi.fn(),
    releaseSpeechHeldEffects: vi.fn(),
    releaseSpeechHoldsToFallback: vi.fn(),
    setMediaClock: vi.fn(),
    setEffectSpeed: vi.fn(),
    rebaseEffectClocks: vi.fn(),
    holdEffectClocks: vi.fn(),
  } as unknown as ActionEngine;
}

function createAudioPlayer(): AudioPlayer {
  return {
    play: vi.fn(async () => false),
    onEnded: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    isPlaying: vi.fn(() => false),
    hasActiveAudio: vi.fn(() => false),
  } as unknown as AudioPlayer;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

async function settle(): Promise<void> {
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  await flush();
}

function build(actions: Action[] = PLAIN) {
  const onSpeechStart = vi.fn();
  const onActivityStart = vi.fn();
  const snapshots: PlaybackSnapshot[] = [];
  const engine = new PlaybackEngine([sceneOf(actions)], createActionEngine(), createAudioPlayer(), {
    onActivityStart,
    onSpeechStart,
    onProgress: (snapshot) => snapshots.push(snapshot),
  });
  return { engine, onSpeechStart, onActivityStart, snapshots };
}

const started = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map((call) => (call[0] as { id: string }).id);

describe('D1-review M1: an armed or open recheck survives an interrupt, a rebuild, a reload', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('interrupt while the recheck is open: the return plays the recheck again', async () => {
    const { engine, onActivityStart, onSpeechStart } = build();
    engine.start();
    await settle();
    engine.completeActivity('act', { recheck: true });
    await flush();
    expect(engine.getActiveActivityId()).toBe('act-recheck');
    engine.handleUserInterrupt('a question');
    expect(engine.getActiveActivityId()).toBeNull();
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act-recheck', 'act-recheck']);
    expect(engine.getActiveActivityId()).toBe('act-recheck');
    engine.completeActivity('act-recheck');
    await flush();
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-next');
  });

  it('interrupt after the decision while paused: the return plays the recheck', async () => {
    const { engine, onActivityStart } = build();
    engine.start();
    await settle();
    engine.pause();
    engine.completeActivity('act', { recheck: true });
    engine.handleUserInterrupt('a question');
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act-recheck']);
  });

  it('interrupt while the ORIGINAL is open (no decision yet): the return asks it again', async () => {
    const { engine, onActivityStart } = build();
    engine.start();
    await settle();
    engine.handleUserInterrupt('a question');
    engine.handleEndDiscussion();
    engine.continuePlayback();
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act']);
    engine.completeActivity('act');
    await flush();
    expect(started(onActivityStart)).toEqual(['act', 'act']);
  });

  it('rebuild on the return (board drawings): the replay goes to the recheck', async () => {
    const { engine, onActivityStart, onSpeechStart } = build(BOARD);
    engine.start();
    await settle();
    expect(engine.getActiveActivityId()).toBe('act');
    engine.completeActivity('act', { recheck: true });
    await flush();
    expect(engine.getActiveActivityId()).toBe('act-recheck');
    engine.handleUserInterrupt('a question');
    engine.handleEndDiscussion();
    const jump = vi.spyOn(engine, 'jumpToAction');
    engine.continuePlayback();
    // The rebuild path was taken: a jump to the speech before the activities.
    expect(jump).toHaveBeenCalledWith(3, expect.objectContaining({ autoplay: true }));
    await settle();
    expect(onSpeechStart).toHaveBeenCalledWith('speech sp-2');
    expect(started(onActivityStart)).toEqual(['act', 'act-recheck', 'act-recheck']);
    expect(engine.getActiveActivityId()).toBe('act-recheck');
  });

  it('the snapshot at the recheck carries the armed id; a restored engine plays the recheck', async () => {
    const first = build();
    first.engine.start();
    await settle();
    first.engine.completeActivity('act', { recheck: true });
    await flush();
    const atRecheck = first.snapshots.at(-1)!;
    expect(atRecheck.actionIndex).toBe(2);
    expect(atRecheck.armedRecheck).toBe('act');
    // Snapshots elsewhere carry no armed id (no extra key).
    expect(Object.keys(first.snapshots[0]!)).not.toContain('armedRecheck');

    const second = build();
    second.engine.restoreFromSnapshot(atRecheck);
    second.engine.continuePlayback();
    await flush();
    expect(started(second.onActivityStart)).toEqual(['act-recheck']);
  });

  // GTP fix-plan V1.1 F4-review m2: on a replayed prefix the original is passed without asking
  // it again, but only AFTER the cue and mark rules ran for it: a mark whose `until` names the
  // original still ends there (it used to stay on screen through the recheck).
  it('F4-review m2: the passed original still ends the marks whose until names it', async () => {
    const actions = [
      speech('sp-0'),
      {
        id: 'an-1',
        type: 'annotate',
        elementId: 'el-a',
        mark: 'box',
        until: 'act',
      } as unknown as Action,
      speech('sp-1'),
      activity('act'),
      activity('act-recheck', 'act'),
      speech('sp-next'),
    ];
    const { engine, onActivityStart } = build(actions);
    engine.restoreFromSnapshot({
      sceneIndex: 0,
      actionIndex: 2,
      consumedDiscussions: [],
      armedRecheck: 'act',
    });
    expect(useLectureMarksStore.getState().annotations.map((a) => a.id)).toEqual(['an-1']);
    engine.continuePlayback();
    await settle();
    expect(started(onActivityStart)).toEqual(['act-recheck']);
    expect(useLectureMarksStore.getState().annotations).toEqual([]);
  });

  it('a restored snapshot WITHOUT an armed id skips the recheck (unchanged)', async () => {
    const { engine, onActivityStart, onSpeechStart } = build();
    engine.restoreFromSnapshot({ sceneIndex: 0, actionIndex: 2, consumedDiscussions: [] });
    engine.continuePlayback();
    await flush();
    expect(started(onActivityStart)).toEqual([]);
    expect(onSpeechStart).toHaveBeenLastCalledWith('speech sp-next');
  });
});
