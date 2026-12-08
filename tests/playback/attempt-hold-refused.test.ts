/**
 * `fetchReleasedScene` (`lib/playback/attempt-hold.ts`): the re-read of a held scene
 * reports a refusal (whiteboard plan §4.11 A, "Release and denial"). Access has ended when
 * the server answers 401, 403 or 404; the caller is told, and the result is what it was:
 * nothing. A failure of any other kind, and a scene that is still held, tell nobody.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  ATTEMPT_RELEASE_CAPABILITY,
  CLIENT_CAPABILITIES_HEADER,
  fetchReleasedScene,
} from '@/lib/playback/attempt-hold';

const released = { id: 'scene-1', actions: [{ id: 's0', type: 'speech', text: 'x' }] };
const held = { ...released, attemptBoundary: { state: 'held', activityId: 'a' } };

const answering = (status: number, body: unknown = { error: { code: 'x' } }) =>
  vi.fn(
    async () =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as unknown as Response,
  ) as unknown as typeof fetch;

describe('the re-read of a held scene', () => {
  it.each([401, 403, 404])(
    'refused with %s: the caller is told once, and gets nothing',
    async (status) => {
      const refused = vi.fn();
      const result = await fetchReleasedScene(
        'stage-1',
        'scene-1',
        answering(status),
        ATTEMPT_RELEASE_CAPABILITY,
        refused,
      );
      expect(result).toBeNull();
      expect(refused).toHaveBeenCalledTimes(1);
      expect(refused).toHaveBeenCalledWith();
    },
  );

  it.each([400, 409, 429, 500, 502, 503])(
    'a failure with %s is not a refusal: nobody is told',
    async (status) => {
      const refused = vi.fn();
      expect(
        await fetchReleasedScene('stage-1', 'scene-1', answering(status), undefined, refused),
      ).toBeNull();
      expect(refused).not.toHaveBeenCalled();
    },
  );

  it('a network failure, a scene still held and a released scene tell nobody', async () => {
    const refused = vi.fn();
    const failing = vi.fn(async () => {
      throw new TypeError('the network failed');
    }) as unknown as typeof fetch;
    expect(await fetchReleasedScene('stage-1', 'scene-1', failing, undefined, refused)).toBeNull();
    expect(
      await fetchReleasedScene('stage-1', 'scene-1', answering(200, held), undefined, refused),
    ).toBeNull();
    expect(
      await fetchReleasedScene('stage-1', 'scene-1', answering(200, released), undefined, refused),
    ).toEqual(released);
    expect(refused).not.toHaveBeenCalled();
  });

  it('a caller that passes nothing gets the same results, and the request is the same', async () => {
    const fetchImpl = answering(403);
    expect(await fetchReleasedScene('stage-1', 'scene-1', fetchImpl)).toBeNull();
    expect(await fetchReleasedScene('stage-1', 'scene-1', answering(200, released))).toEqual(
      released,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith('/api/persistence/documents/stage-1/scenes/scene-1', {
      headers: { [CLIENT_CAPABILITIES_HEADER]: ATTEMPT_RELEASE_CAPABILITY },
      cache: 'no-store',
      credentials: 'include',
    });
  });

  it('a report that throws does not change the result', async () => {
    const refused = vi.fn(() => {
      throw new Error('the listener failed');
    });
    expect(
      await fetchReleasedScene('stage-1', 'scene-1', answering(403), undefined, refused),
    ).toBeNull();
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
