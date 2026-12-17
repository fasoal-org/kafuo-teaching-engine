// Offline reconciliation for item 224. The reviewer labels opportunities blind.
// No lesson text, identifiers from the source, or model responses enter this sheet.
import { z } from 'zod';

export const primaryScenes = [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 13, 14, 15, 17, 19, 20] as const;
const checks = [
  'given',
  'vertex',
  'visibility',
  'ambiguity',
  'register',
  'repair',
  'answer',
  'reasoning',
] as const;
const occurrence = z.strictObject({
  scene: z.int().refine((n) => primaryScenes.some((s) => s === n)),
  check: z.enum(checks),
  // Frozen blind opportunity index within the scene and check, independent of warning order.
  ordinal: z.int().positive(),
});
const sheet = z.strictObject({
  item: z.literal(224),
  revision: z.literal(61),
  role: z.enum(['teacher', 'superadmin']),
  scenes: z
    .array(z.strictObject({ scene: occurrence.shape.scene, playable: z.boolean() }))
    .length(primaryScenes.length),
  labels: z.array(occurrence.extend({ verdict: z.enum(['defect', 'clear', 'unresolved']) })),
});
const key = (o: z.infer<typeof occurrence>) => [o.scene, o.check, o.ordinal].join('/');
export function auditWhiteboardWarnings(review: unknown, replay: unknown) {
  const { scenes, labels } = sheet.parse(review);
  const { visited, warnings } = sheet
    .pick({ item: true, revision: true })
    .extend({
      visited: z.array(occurrence.shape.scene).length(primaryScenes.length),
      warnings: z.array(occurrence),
    })
    .parse(replay);
  if (new Set(visited).size !== primaryScenes.length) throw new Error('Incomplete replay');
  if (new Set(scenes.map((s) => s.scene)).size !== primaryScenes.length)
    throw new Error('Incomplete control set');
  const unavailable = new Set(scenes.filter((s) => !s.playable).map((s) => s.scene));
  const truth = new Map(labels.map((o) => [key(o), o]));
  if (truth.size !== labels.length) throw new Error('Duplicate independent label');
  const found = new Map(warnings.map((o) => [key(o), o]));
  const summarize = (check?: (typeof checks)[number]) => {
    const applies = (o: z.infer<typeof occurrence>) => !check || check === o.check;
    const unique = [...found.values()].filter(applies);
    const assessed = labels.filter(
      (o) => applies(o) && !unavailable.has(o.scene) && o.verdict !== 'unresolved',
    );
    const negatives = assessed.filter((o) => o.verdict === 'clear');
    const falseWarnings = negatives.filter((o) => found.has(key(o)));
    const adjudicated = assessed.filter((o) => found.has(key(o))).length;
    const ratio = (count: number, total: number) => ({
      count,
      total,
      rate: total ? count / total : null,
    });
    return {
      burden: ratio(falseWarnings.length, adjudicated),
      falsePositiveRate: ratio(falseWarnings.length, negatives.length),
      affectedScenes: ratio(new Set(falseWarnings.map((o) => o.scene)).size, primaryScenes.length),
      missedDefects: assessed.filter((o) => o.verdict === 'defect' && !found.has(key(o))).length,
      unresolvedWarnings: unique.length - adjudicated,
      missingLabels: unique.filter((o) => !truth.has(key(o))).length,
      unresolvedLabels: labels.filter((o) => applies(o) && o.verdict === 'unresolved').length,
      duplicateWarnings: warnings.filter(applies).length - unique.length,
    };
  };
  return {
    unplayableScenes: unavailable.size,
    overall: summarize(),
    byCheck: Object.fromEntries(checks.map((c) => [c, summarize(c)])),
  };
}
