import { describe, expect, it } from 'vitest';
import {
  whiteboardEpisodePlaybackProfile,
  whiteboardEpisodePlaybackRate,
} from '@/lib/playback/whiteboard-episode-rates';

describe('Whiteboard-Only preview playback policy', () => {
  const knownModel = { key: 'g5', version: 'g5.v16' };
  const profile = whiteboardEpisodePlaybackProfile('whiteboard', 1, knownModel)!;

  it('selects the supported mode and format with the governed preview semantics', () => {
    expect(profile).toEqual({
      teachingMode: 'whiteboard',
      formatVersion: 1,
      teachingModel: knownModel,
      rates: [0.75, 1, 1.5],
      defaultRate: 1,
      pausedExploration: 'return-to-taught-view',
      recovery: 'sentence-boundary',
    });
    expect(whiteboardEpisodePlaybackProfile('whiteboard', 1)).toBe(profile);
    expect(whiteboardEpisodePlaybackProfile('slide', 1, knownModel)).toBeNull();
    expect(whiteboardEpisodePlaybackProfile('whiteboard', 2, knownModel)).toBeNull();
    expect(
      whiteboardEpisodePlaybackProfile('whiteboard', 1, { key: 'g5', version: 'g5.v15' }),
    ).toBeNull();
  });

  it('uses the default for unsupported or malformed rate requests', () => {
    for (const request of [0, 0.5, 1.25, 2, 4, '1.5', NaN, Infinity, undefined]) {
      expect(whiteboardEpisodePlaybackRate(profile, request)).toBe(1);
    }
    for (const request of [0.75, 1, 1.5]) {
      expect(whiteboardEpisodePlaybackRate(profile, request)).toBe(request);
    }
  });
});
