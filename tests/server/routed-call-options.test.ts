/**
 * The lesson-plan (outline) call and full-scene content calls get the longer per-attempt
 * limit; every other teaching stage keeps the executor's 110 s default.
 */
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

  it('fails over a stalled whiteboard primary earlier, preserving the last attempt and quiz budgets', () => {
    expect(routedCallOptions('scene-actions', undefined, true)).toEqual({
      timeoutMs: 360_000,
      primaryTimeoutMs: 2 * DEFAULT_TIMEOUT_MS,
    });
    expect(routedCallOptions('scene-actions', undefined, true, true)).toEqual({
      timeoutMs: 360_000,
      primaryTimeoutMs: DEFAULT_TIMEOUT_MS,
    });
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
