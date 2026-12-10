import {
  readComparisonCandidates,
  readVersion,
  type ComparisonCandidate,
} from '@/lib/persistence/teaching-package';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { matchesComparisonPreview } from '@/lib/server/teaching-package/comparison-candidate';
import {
  isComparisonRevision,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import {
  isFinishedVerdict,
  isReviewStaleOn,
} from '@/lib/server/teaching-package/package-review-freshness';
import {
  packageReviewWire,
  readStageReview,
} from '@/lib/server/teaching-package/package-review-store';

const ID = /^[A-Za-z0-9_-]{1,200}$/;

export interface ComparisonSelection {
  versionId: string;
  stageId: string;
  revision: number;
}

export interface ComparisonProof extends ComparisonSelection {
  tenantId: string;
}

export function parseComparisonSelection(value: string): ComparisonSelection | null {
  const [versionId, stageId, revision, extra] = value.split(':');
  const numericRevision = Number(revision);
  if (
    extra !== undefined ||
    !ID.test(versionId ?? '') ||
    !ID.test(stageId ?? '') ||
    !/^\d+$/.test(revision ?? '') ||
    !isComparisonRevision(numericRevision)
  ) {
    return null;
  }
  return { versionId, stageId, revision: numericRevision };
}

export function serializeComparisonSelection(selection: ComparisonSelection): string {
  return `${selection.versionId}:${selection.stageId}:${selection.revision}`;
}

export function comparisonProof(
  grant: Pick<
    VerifiedEditorGrant,
    'capability' | 'comparisonRevision' | 'purpose' | 'tenantId' | 'versionId' | 'stageId'
  >,
): ComparisonProof | null {
  if (
    grant.purpose !== 'preview' ||
    grant.capability !== 'read' ||
    grant.comparisonRevision === undefined
  ) {
    return null;
  }
  const selection = parseComparisonSelection(
    serializeComparisonSelection({
      versionId: grant.versionId,
      stageId: grant.stageId,
      revision: grant.comparisonRevision,
    }),
  );
  return selection ? { ...selection, tenantId: grant.tenantId } : null;
}

export async function resolveComparisonPair([left, right]: readonly [
  ComparisonProof,
  ComparisonProof,
]): Promise<[ComparisonCandidate, ComparisonCandidate] | null> {
  if (left.tenantId !== right.tenantId || left.stageId === right.stageId) return null;
  const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
  const scope = { tenantId: left.tenantId };
  const version = await readVersion(pool, left.versionId, scope);
  if (!version) return null;

  const candidates = await readComparisonCandidates(pool, version);
  const candidateFor = (proof: ComparisonProof) =>
    candidates.find(
      (candidate) =>
        serializeComparisonSelection(candidate) === serializeComparisonSelection(proof),
    );
  const leftCandidate = candidateFor(left);
  const rightCandidate = candidateFor(right);
  if (!leftCandidate || !rightCandidate) return null;

  const [leftLive, rightLive] = await Promise.all([
    matchesComparisonPreview(pool, left.tenantId, left.versionId, left),
    matchesComparisonPreview(pool, right.tenantId, right.versionId, right),
  ]);
  return leftLive && rightLive ? [leftCandidate, rightCandidate] : null;
}

export async function readExactComparisonReview(tenantId: string, candidate: ComparisonCandidate) {
  const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
  const review = await readStageReview(pool, {
    tenantId,
    versionId: candidate.versionId,
    stageId: candidate.stageId,
  });
  if (
    !review ||
    !isFinishedVerdict(review.status) ||
    review.reviewedStageRev !== candidate.revision ||
    (await isReviewStaleOn(pool, review, candidate.revision, {
      id: candidate.versionId,
      tenantId,
      currentStageId: candidate.stageId,
      teachingMode: candidate.teachingMode,
    }))
  ) {
    return null;
  }
  const { status, summary, counts } = packageReviewWire(review);
  return { status, summary, counts };
}
