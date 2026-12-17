import { describe, expect, it } from 'vitest';

import {
  OUTLINE_TIMEOUT_MS,
  routedCallOptions,
  SLIDE_CONTENT_TIMEOUT_MS,
} from '@/lib/server/classroom-generation';
import { DEFAULT_TIMEOUT_MS } from '@/lib/server/teaching-model/execute';

describe('routedCallOptions', () => {
  it('gives the outline call 360 s (experiment, 1 Dec 2026)', () => {
    expect(OUTLINE_TIMEOUT_MS).toBe(360_000);
    expect(OUTLINE_TIMEOUT_MS).toBeGreaterThan(DEFAULT_TIMEOUT_MS);
    expect(routedCallOptions('scene-outlines-stream', undefined)).toEqual({ timeoutMs: 360_000 });
  });

  it('gives slide-content calls 360 s (owner, 2 Dec 2026), images passed through', () => {
    const images = [{ id: 'src-1', src: 'x' }];
    expect(SLIDE_CONTENT_TIMEOUT_MS).toBe(360_000);
    expect(routedCallOptions('scene-content:slide', images)).toEqual({
      images,
      timeoutMs: 360_000,
    });
    expect(routedCallOptions('scene-content:slide', undefined)).toEqual({ timeoutMs: 360_000 });
  });

  it('sets the board primary and final deadlines without changing quizzes or narration', () => {
    const images = [{ id: 'figure', src: 'image' }];
    for (const input of [undefined, images]) {
      expect(routedCallOptions('scene-actions', input, true)).toEqual({
        ...(input ? { images: input } : {}),
        timeoutMs: 120_000,
        primaryTimeoutMs: 120_000,
        primaryOnly: true,
      });
    }
    expect(routedCallOptions('scene-actions', undefined, false)).toEqual({});
    expect(routedCallOptions('scene-content:quiz', undefined, true)).toEqual({});
  });

  it('keeps the default for every other stage, images passed through', () => {
    const images = [{ id: 'src-1', src: 'x' }];
    expect(routedCallOptions('scene-content', images)).toEqual({ images });
    expect(routedCallOptions('scene-content:quiz', undefined)).toEqual({});
    expect(routedCallOptions('scene-actions', undefined)).toEqual({});
  });
});
