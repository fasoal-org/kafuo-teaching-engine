import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { SourceUnitText } from '@openmaic/generation';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import { z } from 'zod';
import type { MarkApprovalContext } from './mark-approvals';

const text = z.string().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const source = { contentRevisionId: text, sourceUnitId: text, sourceTextSha256: digest };
const coordinate = z.number().min(0).max(1);
const point = z.strictObject({ x: coordinate, y: coordinate });
const area = z.strictObject({
  ...point.shape,
  w: z.number().positive().max(1),
  h: z.number().positive().max(1),
});
const reviewedArtifact = z.strictObject({
  formatVersion: z.literal(1),
  imageRegions: z.array(
    z.strictObject({
      ...source,
      contentResourceId: text,
      assetId: text,
      assetSha256: digest,
      region: text,
      area,
      path: z.array(point).min(2).max(512).optional(),
    }),
  ),
  cancellationSteps: z.array(
    z.strictObject({
      ...source,
      id: text,
      equationLatex: text,
      terms: z.array(z.strictObject({ math: text, occurrence: z.int().min(1) })).min(2),
    }),
  ),
});
export type ReviewedMarkArtifact = z.infer<typeof reviewedArtifact>;

const sourceHash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Load the server operator's reviewed artifact, never a request or model-supplied path. */
export function loadReviewedMarkApprovals(
  sourceUnits: readonly SourceUnitText[] | undefined,
  visuals: readonly SourceVisualManifestEntry[],
  citedUnitIds: readonly string[] | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): MarkApprovalContext | undefined {
  const file = env.WHITEBOARD_MARK_APPROVALS_FILE;
  if (!file) return undefined;
  if (!isAbsolute(file))
    throw Error('WHITEBOARD_MARK_APPROVALS_FILE must be an absolute server path');
  let artifact: ReviewedMarkArtifact;
  try {
    const result: unknown = JSON.parse(readFileSync(file, 'utf8'));
    artifact = reviewedArtifact.parse(result);
  } catch {
    throw Error('Reviewed mark approval artifact is unavailable or invalid');
  }
  const cited = new Set(citedUnitIds);
  const unit = (entry: {
    contentRevisionId: string;
    sourceUnitId: string;
    sourceTextSha256: string;
  }) =>
    sourceUnits?.find(
      (u) =>
        u.id === entry.sourceUnitId &&
        cited.has(u.id) &&
        u.contentRevisionId === entry.contentRevisionId &&
        sourceHash(u.text) === entry.sourceTextSha256,
    );
  return {
    imageRegions: artifact.imageRegions.flatMap((entry) => {
      if (!unit(entry)) return [];
      const matches = visuals.filter(
        (visual) =>
          visual.id === entry.assetId &&
          visual.contentResourceId === entry.contentResourceId &&
          visual.sha256 === entry.assetSha256 &&
          visual.contentRevisionId === entry.contentRevisionId &&
          visual.sourceContentUnitIds?.includes(entry.sourceUnitId),
      );
      if (matches.length !== 1) return [];
      return [
        {
          assetRef: matches[0]!.servingPath,
          region: entry.region,
          area: entry.area,
          ...(entry.path && { path: entry.path }),
        },
      ];
    }),
    solutionSteps: artifact.cancellationSteps
      .filter(unit)
      .map(({ id, sourceUnitId, equationLatex, terms }) => ({
        id,
        sourceUnitId,
        equationLatex,
        terms,
      })),
  };
}
