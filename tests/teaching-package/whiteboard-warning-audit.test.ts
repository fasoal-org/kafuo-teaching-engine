import { expect, it } from 'vitest';
import { auditWhiteboardWarnings, primaryScenes } from '../../scripts/whiteboard-warning-audit';

const replay = (warnings: unknown[]) => ({
  item: 224,
  revision: 61,
  visited: primaryScenes,
  warnings,
});
const a = { scene: 1, check: 'given', ordinal: 1 };
const b = { ...a, ordinal: 2 };
const c = { ...a, scene: 2, check: 'visibility' };
const d = { ...a, scene: 3, check: 'reasoning' };
const review = {
  item: 224,
  revision: 61,
  role: 'teacher',
  scenes: primaryScenes.map((scene) => ({ scene, playable: scene !== 3 })),
  labels: [
    { ...a, verdict: 'clear' },
    { ...b, verdict: 'defect' },
    { ...c, verdict: 'clear' },
    { ...d, verdict: 'clear' },
  ],
};
it('separates burden, negative opportunities, missing labels, duplicates and unplayable controls', () => {
  const result = auditWhiteboardWarnings(review, replay([a, a, d, { ...c, ordinal: 2 }]));
  expect(result.overall).toEqual({
    burden: { count: 1, total: 1, rate: 1 },
    falsePositiveRate: { count: 1, total: 2, rate: 0.5 },
    affectedScenes: { count: 1, total: 16, rate: 1 / 16 },
    missedDefects: 1,
    unresolvedWarnings: 2,
    missingLabels: 1,
    unresolvedLabels: 0,
    duplicateWarnings: 1,
  });
  expect(result.unplayableScenes).toBe(1);
  expect(result.byCheck.given.falsePositiveRate.rate).toBe(1);
  expect(result.byCheck.repair.burden.rate).toBeNull();
  expect(
    auditWhiteboardWarnings({ ...review, role: 'superadmin' }, replay([a, b])).overall.burden.rate,
  ).toBe(0.5);
});
it('excludes unadjudicated warnings from both rate denominators', () => {
  const result = auditWhiteboardWarnings(
    { ...review, labels: [{ ...a, verdict: 'unresolved' }] },
    replay([a]),
  );
  expect(result.overall).toMatchObject({
    unresolvedWarnings: 1,
    unresolvedLabels: 1,
    burden: { rate: null },
    falsePositiveRate: { rate: null },
  });
});
it('rejects stale, incomplete, duplicate and out-of-cohort inputs and lesson text', () => {
  for (const change of [
    { revision: 60 },
    { role: 'model' },
    { scenes: review.scenes.slice(1) },
    { scenes: review.scenes.map(() => review.scenes[0]) },
    { labels: [...review.labels, review.labels[0]] },
  ])
    expect(() => auditWhiteboardWarnings({ ...review, ...change }, replay([]))).toThrow();
  for (const change of [
    { revision: 60 },
    { visited: [1] },
    { visited: primaryScenes.map(() => 1) },
  ])
    expect(() => auditWhiteboardWarnings(review, { ...replay([]), ...change })).toThrow();
  for (const change of [
    { scene: 5 },
    { scene: 12 },
    { scene: 16 },
    { scene: 18 },
    { text: 'private' },
  ])
    expect(() => auditWhiteboardWarnings(review, replay([{ ...a, ...change }]))).toThrow();
});
