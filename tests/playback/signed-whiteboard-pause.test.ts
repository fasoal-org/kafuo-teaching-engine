import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  parseLeadingWhiteboardPause,
  signedContinuationCursor,
  signedWhiteboardPauseReached,
  startSignedWhiteboardAutoPause,
  type SignedWhiteboardPause,
} from '@/lib/playback/signed-whiteboard-step';

vi.mock('@/lib/persistence/grant-session', () => ({
  readGrantLearnerKeyCookie: () => 'tp:learner',
}));

const pause: SignedWhiteboardPause = {
  stageId: 'stage',
  sceneId: 'scene',
  position: { versionId: 'version', cursorVersion: 3 },
  action: { id: 'pause', type: 'pause', purpose: 'thinking', resume: 'auto' },
  autoPauseRemainingMs: null,
};

function response(cursorVersion: number, autoPauseRemainingMs: number | null) {
  return Response.json({
    checkpoint: {
      kind: 'native-step-v2',
      stageId: pause.stageId,
      currentSceneId: pause.sceneId,
      versionId: pause.position.versionId,
      nativeEpisode: {
        cursorVersion,
        activeHoldActionId: cursorVersion === 3 ? pause.action.id : null,
        activePauseResume: cursorVersion === 3 ? 'auto' : undefined,
        autoPauseRemainingMs,
      },
    },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('G2-11 protected native pauses', () => {
  it('starts optional time only after both receipts and cancels the deadline on removal', async () => {
    vi.useFakeTimers();
    const next = vi.fn();
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    const optional = {
      ...pause,
      action: { ...pause.action, durationMs: 5000, allowContinue: true },
    };
    const present = (ready: boolean) =>
      startSignedWhiteboardAutoPause(optional, 'tp:learner', ready, vi.fn(), next);
    const unready = present(false);
    await vi.advanceTimersByTimeAsync(6000);
    unready();
    const detach = present(true);
    await vi.advanceTimersByTimeAsync(2000);
    detach();
    await vi.advanceTimersByTimeAsync(5000);
    const stop = present(true);
    await vi.advanceTimersByTimeAsync(4999);
    expect(next).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(next).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    stop();
  });

  it('never lets the countdown or Continue pass a stop that is not saved as optional', async () => {
    vi.useFakeTimers();
    const next = vi.fn();
    const onThinking = vi.fn();
    const send = vi.fn().mockImplementation(async () => response(3, 5000));
    vi.stubGlobal('fetch', send);
    const present = (action: Partial<SignedWhiteboardPause['action']>) =>
      startSignedWhiteboardAutoPause(
        { ...pause, action: { ...pause.action, durationMs: 5000, ...action } },
        'tp:learner',
        true,
        vi.fn(),
        next,
        onThinking,
      );
    // A stop that waits for the learner has no clock here at all.
    const waiting = present({ resume: 'learner', allowContinue: true });
    await vi.advanceTimersByTimeAsync(60_000);
    waiting();
    expect(send).not.toHaveBeenCalled();
    // A timed stop with no mark asks the server, which counts the time itself.
    const timed = present({});
    await vi.advanceTimersByTimeAsync(60_000);
    timed();
    const commands = send.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands)
      expect(command).toMatchObject({
        activeHoldActionId: 'pause',
        autoPause: expect.stringMatching(/^(arrive|resume)$/),
      });
    expect(next).not.toHaveBeenCalled();
    expect(onThinking).not.toHaveBeenCalled();
  });

  it('needs the exact audio and paint receipts and waits for a newer server cursor', async () => {
    vi.useFakeTimers();
    const send = vi
      .fn()
      .mockResolvedValueOnce(response(3, 600))
      .mockResolvedValueOnce(response(3, 200))
      .mockResolvedValueOnce(response(4, null));
    vi.stubGlobal('fetch', send);
    const recheck = vi.fn();

    const reachedWithWrongPaint = signedWhiteboardPauseReached(
      false,
      'cursor-3',
      'cursor-3',
      'cursor-2',
    );
    const stopUnready = startSignedWhiteboardAutoPause(
      pause,
      'tp:learner',
      reachedWithWrongPaint,
      recheck,
    );
    expect(send).not.toHaveBeenCalled();
    stopUnready();
    const reached = signedWhiteboardPauseReached(false, 'cursor-3', 'cursor-3', 'cursor-3');
    const stop = startSignedWhiteboardAutoPause(pause, 'tp:learner', reached, recheck);

    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(send.mock.calls[0]![1].body)).toMatchObject({
      stageId: 'stage',
      sceneId: 'scene',
      learnerKey: 'tp:learner',
      versionId: 'version',
      expectedVersion: 3,
      activeHoldActionId: 'pause',
      autoPause: 'arrive',
    });
    await vi.advanceTimersByTimeAsync(599);
    expect(send).toHaveBeenCalledTimes(1);
    expect(recheck).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(recheck).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(send).toHaveBeenCalledTimes(3);
    const commands = send.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(commands.map(({ autoPause }) => autoPause)).toEqual(['arrive', 'resume', 'resume']);
    expect(new Set(commands.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(3);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(recheck).toHaveBeenCalledWith(4);
    stop();
  });

  it('recognizes a signed leading control with no program or audio and cancels on detach', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValueOnce(response(3, 1000));
    vi.stubGlobal('fetch', send);
    const content = {
      type: 'whiteboard-episode',
      unavailable: 'not_yet_supported',
      pauseHold: { ...pause.position, action: pause.action, autoPauseRemainingMs: null },
    };
    const input = { stageId: 'stage', id: 'scene', type: 'whiteboard-episode', content };
    const leading = parseLeadingWhiteboardPause(input, 'stage', 'scene');
    expect(leading).toEqual(pause);
    expect(parseLeadingWhiteboardPause(input, 'stage', 'different-scene')).toBeNull();
    expect(
      parseLeadingWhiteboardPause(
        { ...input, content: { ...content, narration: {} } },
        'stage',
        'scene',
      ),
    ).toBeNull();
    const recheck = vi.fn();
    const stop = startSignedWhiteboardAutoPause(
      leading!,
      'tp:learner',
      signedWhiteboardPauseReached(true, null, null, null),
      recheck,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(1200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(recheck).not.toHaveBeenCalled();
  });
});

it('only follows a newer checkpoint in the same signed board scope', async () => {
  const result = await response(4, null).json();
  expect(signedContinuationCursor(result, pause)).toBe(4);
  for (const change of [
    { kind: 'legacy' },
    { stageId: 'other' },
    { currentSceneId: 'other' },
    { versionId: 'other' },
    { nativeEpisode: null },
  ]) {
    expect(
      signedContinuationCursor({ checkpoint: { ...result.checkpoint, ...change } }, pause),
    ).toBeUndefined();
  }
  for (const cursor of [3, 2, 3.5]) {
    expect(signedContinuationCursor(await response(cursor, null).json(), pause)).toBeUndefined();
  }
});
