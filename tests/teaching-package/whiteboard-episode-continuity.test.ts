import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  selectWhiteboardDerivedRendition,
  whiteboardDerivedRenditionDigest,
  whiteboardDerivedRenditionPngMatches,
  type WhiteboardDerivedRendition,
  type WhiteboardDerivedRenditionFence,
} from '@/lib/server/teaching-package/whiteboard-episode/derived-rendition';

const upperPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a11sAAAAASUVORK5CYII=',
  'base64',
);
const upperBand = {
  top: 0,
  height: 900,
  pngSha256: createHash('sha256').update(upperPng).digest('hex'),
};
const lowerBand = { top: 900, height: 900, pngSha256: 'f'.repeat(64) };
const rendition = {
  scope: {
    stageId: 'stage',
    stageRev: 27,
    sceneId: 'scene',
    sceneRev: 8,
    episodeId: 'episode',
    runtimeSha256: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    deliveryDigest: 'sha256:' + 'c'.repeat(64),
    narrationDigest: 'd'.repeat(64),
  },
  steps: [
    { stepId: 'first', boardHeight: 900, bands: [upperBand] },
    { stepId: 'second', boardHeight: 1800, bands: [upperBand, lowerBand] },
    { stepId: 'answer', boardHeight: 1800, bands: [upperBand, lowerBand] },
  ],
} satisfies WhiteboardDerivedRendition;
const review: WhiteboardDerivedRenditionFence = {
  scope: rendition.scope,
  reviewedRenditionDigest: whiteboardDerivedRenditionDigest(rendition)!,
  authorizedStepIds: ['first', 'second'],
  lastCompletedStepId: 'second',
  heldStepId: null,
};

describe('reviewed whiteboard step-end rendition', () => {
  it('selects exactly one authorized completed step with all of its ordered viewport bands', () => {
    expect(selectWhiteboardDerivedRendition(rendition, review)).toEqual(rendition.steps[1]);
    const withExtras = {
      ...rendition,
      steps: rendition.steps.map((step) => ({
        ...step,
        answer: 'unbound content',
        bands: step.bands.map((band) => ({ ...band, url: 'unbound path' })),
      })),
    };
    expect(selectWhiteboardDerivedRendition(withExtras, review)).toEqual(rendition.steps[1]);
    expect(
      selectWhiteboardDerivedRendition(rendition, {
        ...review,
        lastCompletedStepId: 'answer',
      }),
    ).toBeNull();
    expect(
      selectWhiteboardDerivedRendition(rendition, {
        ...review,
        authorizedStepIds: ['second', 'first'],
      }),
    ).toBeNull();
  });

  it('keeps the previous still while a hold falls within a step', () => {
    expect(
      selectWhiteboardDerivedRendition(rendition, {
        ...review,
        heldStepId: 'second',
      }),
    ).toEqual(rendition.steps[0]);
    expect(
      selectWhiteboardDerivedRendition(rendition, {
        ...review,
        heldStepId: 'answer',
      }),
    ).toEqual(rendition.steps[1]);
    for (const heldStepId of ['first', 'foreign']) {
      expect(selectWhiteboardDerivedRendition(rendition, { ...review, heldStepId })).toBeNull();
    }
    expect(
      selectWhiteboardDerivedRendition(rendition, {
        ...review,
        lastCompletedStepId: null,
      }),
    ).toBeNull();
  });

  it('refuses changed revisions, capture input, narration, runtime, and unrelated review digests', () => {
    for (const change of [
      { stageRev: 28 },
      { stageId: 'other-stage' },
      { sceneRev: 9 },
      { sceneId: 'other-scene' },
      { episodeId: 'other-episode' },
      { runtimeSha256: '0'.repeat(64) },
      { inputDigest: '0'.repeat(64) },
      { deliveryDigest: 'sha256:' + '0'.repeat(64) },
      { narrationDigest: '0'.repeat(64) },
    ]) {
      expect(
        selectWhiteboardDerivedRendition(rendition, {
          ...review,
          scope: { ...review.scope, ...change },
        }),
      ).toBeNull();
    }

    expect(
      selectWhiteboardDerivedRendition(rendition, {
        ...review,
        reviewedRenditionDigest: '0'.repeat(64),
      }),
    ).toBeNull();
  });

  it('requires distinct steps and complete nonoverlapping views of each step end', () => {
    const tall = rendition.steps[1]!;
    for (const invalid of [
      { ...tall, bands: [upperBand] },
      { ...tall, bands: [upperBand, { ...lowerBand, top: 901 }] },
      { ...tall, bands: [upperBand, { ...lowerBand, top: 899 }] },
      { ...tall, bands: [{ ...upperBand, pngSha256: 'untrusted-url' }, lowerBand] },
      { ...tall, stepId: 'first' },
    ]) {
      expect(
        whiteboardDerivedRenditionDigest({ ...rendition, steps: [rendition.steps[0]!, invalid] }),
      ).toBeNull();
    }
  });

  it('binds PNG bytes and view order to the reviewed digest', () => {
    expect(whiteboardDerivedRenditionPngMatches(upperBand, upperPng)).toBe(true);
    const modified = Buffer.from(upperPng);
    modified[modified.length - 1] ^= 1;
    expect(whiteboardDerivedRenditionPngMatches(upperBand, modified)).toBe(false);
    const svg = Buffer.from('<svg/>');
    expect(
      whiteboardDerivedRenditionPngMatches(
        {
          ...upperBand,
          pngSha256: createHash('sha256').update(svg).digest('hex'),
        },
        svg,
      ),
    ).toBe(false);

    const changed = {
      ...rendition,
      steps: rendition.steps.map((step) => ({
        ...step,
        bands: step.bands.map((band) => ({
          ...band,
          pngSha256: createHash('sha256').update(modified).digest('hex'),
        })),
      })),
    };
    expect(whiteboardDerivedRenditionDigest(changed)).not.toBe(review.reviewedRenditionDigest);
    expect(selectWhiteboardDerivedRendition(changed, review)).toBeNull();
  });
});
