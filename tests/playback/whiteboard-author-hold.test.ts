// Mathematics teaching experience plan (20 Dec 2026), P1-T03: the hold card only
// displays time. The staff preview keeps ONE owner of an automatic pause's end, and the
// card is told where the hold sits without naming anything after it.
import type { PauseAction, WhiteboardEpisodeContent } from '@openmaic/dsl';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sequence = vi.hoisted(() => ({
  options: undefined as
    | {
        onHold: (hold: {
          entry: { kind: string; actionId: string; runBoundary: number };
          resume: () => boolean;
        }) => void;
      }
    | undefined,
}));

vi.mock('@/lib/playback/whiteboard-preview-run-sequence', () => ({
  createWhiteboardPreviewRunSequence: (options: NonNullable<typeof sequence.options>) => {
    sequence.options = options;
    return { state: 'held', start: vi.fn(), reset: vi.fn(), destroy: vi.fn() };
  },
}));

import { createWhiteboardAuthorPlayer } from '@/lib/playback/whiteboard-author-player';

const content = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: { episodeId: 'episode', title: 't', lang: 'ar', steps: [] },
} as unknown as WhiteboardEpisodeContent;

function player(action: PauseAction, presentHold = vi.fn((..._hold: unknown[]) => vi.fn())) {
  const onPlayback = vi.fn();
  createWhiteboardAuthorPlayer(
    { onPlayback, send: vi.fn(), onAudioFailure: vi.fn(), run: {} } as never,
    {
      content,
      scope: { stageId: 'stage', sceneId: 'scene' },
      plan: {
        timeMap: {
          runs: [
            { durationMs: 10, sentences: [{ sentenceId: 'first' }, { sentenceId: 'asked' }] },
            { durationMs: 10, sentences: [{ sentenceId: 'solved' }] },
          ],
        },
        timeline: { entries: [] },
        speechActionIds: ['a', 'b'],
        actions: [action],
      } as never,
      openRun: vi.fn(),
      presentHold,
    },
  );
  return { presentHold, onPlayback, onHold: sequence.options!.onHold };
}

afterEach(() => vi.useRealTimers());

describe('the staff preview hold', () => {
  it('ends an automatic pause exactly once while the card is on screen', () => {
    vi.useFakeTimers();
    const action: PauseAction = {
      id: 'pause',
      type: 'pause',
      purpose: 'thinking',
      resume: 'auto',
      durationMs: 4000,
    };
    const { presentHold, onHold } = player(action);
    const resume = vi.fn(() => true);
    onHold({ entry: { kind: 'pause', actionId: 'pause', runBoundary: 1 }, resume });
    expect(presentHold).toHaveBeenCalledTimes(1);
    const proceed = presentHold.mock.calls[0]![1] as () => void;
    vi.advanceTimersByTime(3999);
    expect(resume).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(resume).toHaveBeenCalledTimes(1);
    // The card's own button, pressed late, and any later tick change nothing.
    proceed();
    proceed();
    vi.advanceTimersByTime(60_000);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('never ends a learner pause by itself, however long the card stays', () => {
    vi.useFakeTimers();
    const action: PauseAction = {
      id: 'pause',
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    };
    const { presentHold, onHold } = player(action);
    const resume = vi.fn(() => true);
    onHold({ entry: { kind: 'pause', actionId: 'pause', runBoundary: 1 }, resume });
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(resume).not.toHaveBeenCalled();
    (presentHold.mock.calls[0]![1] as () => void)();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('tells the card the last sentence heard, and nothing at the initial boundary', () => {
    const action: PauseAction = {
      id: 'pause',
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    };
    const { presentHold, onHold } = player(action);
    onHold({ entry: { kind: 'pause', actionId: 'pause', runBoundary: 1 }, resume: () => true });
    expect(presentHold.mock.calls[0]![2]).toEqual({ lastSentenceId: 'asked' });
    onHold({ entry: { kind: 'pause', actionId: 'pause', runBoundary: 0 }, resume: () => true });
    expect(presentHold.mock.calls[1]![2]).toEqual({ lastSentenceId: undefined });
  });
});
