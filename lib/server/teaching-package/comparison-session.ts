import type { Queryable } from '@openmaic/storage/document/pg';
import {
  readComparisonCandidates,
  readVersion,
  type ComparisonCandidate,
} from '@/lib/persistence/teaching-package';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { queryAttemptVoiceUsage } from '@/lib/server/consumption/report';
import { readTeachingAttemptModelLedger } from '@/lib/server/teaching-model/paired-report';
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
  return readExactComparisonReviewOn(pool, tenantId, candidate);
}

export async function readExactComparisonReviewOn(
  pool: Queryable,
  tenantId: string,
  candidate: ComparisonCandidate,
) {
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

export async function readComparisonEvidence(tenantId: string, candidate: ComparisonCandidate) {
  const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
  const [notes, attempts] = await Promise.all([
    pool.query<{ reason: string | null; comment: string | null }>(
      `SELECT reason, comment FROM teaching_package_review_events
        WHERE version_id = $1 AND data->'comparisonSnapshot'->>'stageId' = $2
          AND data->'comparisonSnapshot'->>'revision' = $3
          AND event_type IN ('approved', 'rejected')
          AND (reason IS NOT NULL OR comment IS NOT NULL)
        ORDER BY id DESC LIMIT 5`,
      [candidate.versionId, candidate.stageId, String(candidate.revision)],
    ),
    pool.query<{ id: string; duration_ms: number | null }>(
      `SELECT a.id,
              CASE WHEN a.completed_at >= a.started_at THEN a.completed_at - a.started_at END AS duration_ms
          FROM teaching_package_generation_attempts a
        WHERE a.tenant_id = $1 AND a.version_id = $2 AND a.produced_stage_id = $3
          AND a.status = 'succeeded'
        LIMIT 2`,
      [tenantId, candidate.versionId, candidate.stageId],
    ),
  ]);
  const attempt = attempts.rows.length === 1 ? attempts.rows[0] : undefined;
  const attemptIds = attempt ? [attempt.id] : [];
  const since = 0;
  const until = Number.MAX_SAFE_INTEGER;
  const [models, spoken] = attempt
    ? await Promise.all([
        readTeachingAttemptModelLedger(pool, { tenantId, attemptIds, since, until }).catch(
          () => [],
        ),
        queryAttemptVoiceUsage(pool, {
          tenant_id: tenantId,
          attempt_ids: attemptIds,
          since,
          until,
        }).catch(() => null),
      ])
    : ([[], null] as const);
  const phaseCost = (phase: 'generation' | 'review' | 'corrections') =>
    models.find((row) => row.phase === phase && row.stage === null)?.recordedModelUsd ?? null;
  return {
    notes: notes.rows.flatMap(({ reason, comment }) =>
      [reason, comment].flatMap((value) => (value?.trim() ? [value.trim().slice(0, 4000)] : [])),
    ),
    durationMs: attempt?.duration_ms ?? null,
    recordedModelUsd: models.find((row) => row.phase === null)?.recordedModelUsd ?? null,
    modelPhases: {
      generation: phaseCost('generation'),
      review: phaseCost('review'),
      corrections: phaseCost('corrections'),
    },
    voice: spoken?.attempts[0] ?? null,
  };
}
