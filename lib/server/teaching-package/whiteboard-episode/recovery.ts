import type { SaveDispatch } from '../../teaching-model/whiteboard-dispatch';
import type { TimingReview } from './timing-repair';
import type { WriterDiagnostic } from './writer-repair';
import { createHash, randomUUID } from 'node:crypto';
import type { Queryable } from '@openmaic/storage/document/pg';
import type { GenerationAttempt } from '@/lib/types/teaching-package';
import type { SceneOutline } from '@/lib/types/generation';
import { TeachingPackageError } from '../errors';
import { boardHistoryExpiry } from './job-budget';
import { createLogger } from '@/lib/logger';

const log = createLogger('WhiteboardRecovery');

export type RecoveryPlan = {
  outlines: SceneOutline[];
  courseTitle: string | null;
  languageDirective: string;
};
export interface WhiteboardRecovery {
  reserveWriter?: (index: number) => SaveDispatch;
  read(part: string): Promise<string | null>;
  save(part: string, payload: string): Promise<void>;
  discard(part: string): Promise<void>;
}
const recoveryHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ttl = 7 * 86_400_000;
type Row = { payload: string; checksum: string; scope_hash: string };
function verified(row: Row | undefined, part: string) {
  return row && recoveryHash([row.scope_hash, part, row.payload]) === row.checksum
    ? row.payload
    : null;
}
export async function recoverySummary(db: Queryable, id: string) {
  const { rows } = await db.query<{ scenes: string; audio: string; expires: string }>(
    `
 SELECT count(*) FILTER (WHERE part LIKE 'scene:%') AS scenes,
 count(*) FILTER (WHERE part LIKE 'audio:%') AS audio,
 max(expires_at) FILTER (WHERE part='plan') AS expires
 FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND expires_at>$2`,
    [id, Date.now()],
  );
  const r = rows[0];
  if (!r?.expires) return;
  const expiresAt = Math.min(Number(r.expires), await boardHistoryExpiry(db, id));
  return expiresAt > Date.now()
    ? { scenes: Number(r.scenes), audio: Number(r.audio), expiresAt }
    : undefined;
}
// Called in the admission transaction, after inserting the new queued row.
// Move ownership instead of copying potentially large audio. A crash even before
// the source download can then be resumed via the newly reclaimed attempt.
export async function transferRecovery(db: Queryable, previous: string, id: string) {
  const result = await db.query<{ part: string }>(
    `
 UPDATE teaching_whiteboard_recovery r SET attempt_id=$1
 FROM teaching_package_generation_attempts a, teaching_package_generation_attempts n
 WHERE r.attempt_id=$2 AND a.id=r.attempt_id AND n.id=$1
 AND a.status='failed' AND n.status='queued' AND a.tenant_id=n.tenant_id
 AND a.learning_item_type=n.learning_item_type AND a.learning_item_id=n.learning_item_id
 AND a.version_id IS NOT DISTINCT FROM n.version_id AND a.request_digest=n.request_digest AND a.kind=n.kind
 AND a.id=(SELECT p.id FROM teaching_package_generation_attempts p WHERE p.tenant_id=n.tenant_id
 AND p.learning_item_type=n.learning_item_type AND p.learning_item_id=n.learning_item_id AND p.id<>n.id
 ORDER BY p.created_at DESC,p.id DESC LIMIT 1)
 AND r.expires_at>$3 RETURNING r.part`,
    [id, previous, Date.now()],
  );
  if (
    !result.rows.some((r) => r.part === 'plan') ||
    (await boardHistoryExpiry(db, id)) <= Date.now()
  )
    throw new TeachingPackageError(
      'INVALID_REQUEST',
      'Recovery unavailable or inputs changed. Start a fresh build.',
    );
}

// Only for displaying the transferred plan to its own staff before screening.
// The worker still has to match the full recovery scope after confirmation.
// No scene, asset or approval can be read through this access path.
export async function transferredPlanForPause(
  db: Queryable,
  attempt: GenerationAttempt,
  claim: string,
): Promise<RecoveryPlan> {
  const { rows } = await db.query<Row>(
    `SELECT r.payload,r.checksum,r.scope_hash FROM teaching_package_generation_attempts a
     JOIN teaching_whiteboard_recovery r ON r.attempt_id=a.id AND r.part='plan' AND r.expires_at>$4
     WHERE a.id=$1 AND a.tenant_id=$2 AND a.run_claim_id=$3 AND a.status='running'
     AND a.input_snapshot->>'resumeFailedAttemptId' IS NOT NULL`,
    [attempt.id, attempt.tenantId, claim, Date.now()],
  );
  return parsePlan(verified(rows[0], 'plan'), attempt.id);
}

function parsePlan(saved: string | null, id: string): RecoveryPlan {
  try {
    const candidate = saved && JSON.parse(saved);
    if (!candidate || !Array.isArray(candidate.outlines) || !candidate.outlines.length)
      throw new Error();
    const { outlines, courseTitle, languageDirective } = candidate;
    return { outlines, courseTitle, languageDirective };
  } catch {
    log.warn('WB_RECOVERY_PLAN_INVALID', { attemptId: id });
    throw new TeachingPackageError('INVALID_REQUEST', 'Recovery plan failed integrity checks');
  }
}

export async function openRecovery(
  db: Queryable,
  attempt: GenerationAttempt,
  inputs: unknown,
  previous?: string,
  resumeCurrent = false,
  runClaimId: string | null = null,
  paidResumeRevision?: number,
) {
  const scope = recoveryHash([
    'whiteboard-recovery-v1',
    attempt.tenantId,
    attempt.learningItem.type,
    attempt.learningItem.id,
    attempt.versionId,
    attempt.requestDigest,
    inputs,
  ]);
  const id = attempt.id;
  // A successor may resume the same attempt. Lock its owner row for each
  // mutation, keeping the claim out of the reusable content fingerprint.
  const owner = `SELECT id FROM teaching_package_generation_attempts
    WHERE id=$1 AND status='running' AND run_claim_id IS NOT DISTINCT FROM $2::uuid`;
  function requireOwner(result: { rows: unknown[] }) {
    if (!result.rows.length)
      throw new TeachingPackageError('STALE_STATE', 'Whiteboard generation ownership changed');
  }
  const recovery: WhiteboardRecovery = {
    // Unlike a cached answer this history must also be read on the very
    // first run. Compare the previous checksum under the active owner lock
    // so concurrent sections cannot both spend the last retry.
    reserveWriter: (index) => async (update) => {
      // A confirmed staff resume is a new paid action. Reclaiming its worker
      // or retrying the run keeps the same revision and the same allowance.
      const part =
        'dispatch:' +
        index +
        (paidResumeRevision === undefined ? '' : ':resume:' + paidResumeRevision);
      for (;;) {
        const { rows } = await db.query<Row & { expires_at: string }>(
          'SELECT payload,checksum,scope_hash,expires_at FROM teaching_whiteboard_recovery WHERE attempt_id=$1 AND part=$2',
          [id, part],
        );
        const row = rows[0];
        const previous = verified(row, part);
        if (row && (!previous || row.scope_hash !== scope || Number(row.expires_at) <= Date.now()))
          throw new TeachingPackageError('STALE_STATE', 'Whiteboard dispatch history unavailable');
        const payload = JSON.stringify(update(previous ? JSON.parse(previous) : undefined));
        const result = await db.query(
          `WITH active AS (${owner} FOR UPDATE), written AS (
            INSERT INTO teaching_whiteboard_recovery(attempt_id,scope_hash,part,payload,checksum,expires_at)
            SELECT id,$3,$4,$5,$6,$7 FROM active
            ON CONFLICT (attempt_id,part) DO UPDATE SET payload=EXCLUDED.payload,
              checksum=EXCLUDED.checksum, expires_at=EXCLUDED.expires_at
            WHERE teaching_whiteboard_recovery.scope_hash=$3 AND teaching_whiteboard_recovery.checksum=$8
            RETURNING attempt_id)
           SELECT id, EXISTS(SELECT 1 FROM written) AS saved FROM active`,
          [
            id,
            runClaimId,
            scope,
            part,
            payload,
            recoveryHash([scope, part, payload]),
            Date.now() + ttl,
            row?.checksum ?? null,
          ],
        );
        requireOwner(result);
        if (result.rows[0]?.saved) return;
      }
    },
    async read(part) {
      const { rows } = await db.query<Row>(
        `WITH active AS (${owner} FOR SHARE)
         SELECT r.payload,r.checksum,r.scope_hash FROM active LEFT JOIN teaching_whiteboard_recovery r
           ON r.attempt_id=active.id AND r.part=$3 AND r.scope_hash=$4 AND r.expires_at>$5 AND $6::boolean`,
        [id, runClaimId, part, scope, Date.now(), !!previous || resumeCurrent],
      );
      requireOwner({ rows });
      if (rows[0]?.payload == null) return null;
      const payload = verified(rows[0], part);
      if (rows.length && payload === null) {
        log.warn('WB_CHECKPOINT_CHECKSUM_FAILED', { attemptId: id, kind: part.split(':')[0] });
      }
      return payload;
    },
    async save(part, payload) {
      const result = await db.query(
        `WITH active AS (${owner} FOR UPDATE)
         INSERT INTO teaching_whiteboard_recovery(attempt_id,scope_hash,part,payload,checksum,expires_at)
         SELECT id,$3,$4,$5,$6,$7 FROM active
         ON CONFLICT (attempt_id,part) DO UPDATE SET payload=EXCLUDED.payload,checksum=EXCLUDED.checksum,
           scope_hash=EXCLUDED.scope_hash,expires_at=EXCLUDED.expires_at RETURNING attempt_id`,
        [
          id,
          runClaimId,
          scope,
          part,
          payload,
          recoveryHash([scope, part, payload]),
          Date.now() + ttl,
        ],
      );
      requireOwner(result);
    },
    async discard(part) {
      const result = await db.query(
        `WITH active AS (${owner} FOR UPDATE), discarded AS (
           DELETE FROM teaching_whiteboard_recovery r USING active
           WHERE r.attempt_id=active.id AND r.part=$3 AND r.scope_hash=$4
         ) SELECT id FROM active`,
        [id, runClaimId, part, scope],
      );
      requireOwner(result);
    },
  };
  let plan: RecoveryPlan | undefined;
  if (previous && !resumeCurrent) {
    plan = parsePlan(await recovery.read('plan'), id);
  }
  return { recovery, plan };
}

export async function cleanRecovery(db: Queryable, id?: string) {
  await db.query(
    'DELETE FROM teaching_whiteboard_recovery WHERE expires_at <= $1 OR attempt_id=$2',
    [Date.now(), id ?? null],
  );
}

// Replay only exact inputs. A new Stage gets new protected paths for the same
// content-addressed book images. Never transfer an old Stage's media URL.
export function sceneRecovery(store: WhiteboardRecovery, index: number, stageId: string) {
  return {
    ...transcript(store, index, stageId),
    section: (n: number) => transcript(store, index, stageId, n),
  };
}
function transcript(store: WhiteboardRecovery, index: number, stageId: string, section?: number) {
  const slot = section === undefined ? String(index) : index + ':' + section;
  const part = (section === undefined ? 'scene:' : 'section:') + slot;
  const prefix = '/api/classroom-media/' + stageId + '/media/';
  const neutral = '/api/classroom-media/{current-stage}/media/';
  const normalize = (value: string) => value.replaceAll(prefix, neutral);
  const key = (input: unknown) => recoveryHash(normalize(JSON.stringify(input)));
  type Answer = { key: string; text: string; timingReview?: TimingReview[] };
  let loaded: Promise<Answer[]> | undefined;
  const replies: Answer[] = [];
  let committedLength = 0;
  return {
    // Private diagnostic rows are never valid scene transcripts. Keep the
    // recovery scope, checksum and expiry. Do not collect production responses.
    async captureRejected(diagnostic: WriterDiagnostic, response: string, candidate?: string) {
      if (process.env.NODE_ENV === 'production' || !response) return;
      const scrub = (text: string) =>
        normalize(text)
          .replace(/(?:https?:\/\/|data:)[^\s"<>]+/giu, '[redacted]')
          .replace(/(?:bearer\s+|\bsk-)[\w.-]+/giu, '[redacted]');
      const limit = 256 * 1024;
      const safe = (text: string) => (Buffer.byteLength(text) <= limit ? scrub(text) : undefined);
      const saved = safe(response);
      if (!saved) return;
      // Append distinct failures on resume without replacing an earlier response
      // in the same slot. Identical replays share the same private diagnostic.
      const payload = JSON.stringify({
        diagnostic,
        response: saved,
        candidate: candidate && candidate !== response ? safe(candidate) : undefined,
      });
      const suffix = diagnostic.speechOnly ? ':speech:' + randomUUID() : ':' + recoveryHash(payload);
      await store.save('rejected:' + slot + ':' + diagnostic.attempt + suffix, payload);
    },
    async reuse(input: unknown, onTimingReview?: (review: TimingReview[]) => void) {
      loaded ??= store.read(part).then((text) => {
        if (text === null) return [];
        try {
          const saved = JSON.parse(text);
          if (
            Array.isArray(saved) &&
            saved.every((row) => typeof row?.key === 'string' && typeof row.text === 'string')
          )
            return saved;
        } catch {
          // Only discard the corrupt transcript. Store failures still propagate.
        }
        log.warn('WB_CHECKPOINT_TRANSCRIPT_INVALID', {
          scene: index + 1,
          section: section === undefined ? undefined : section + 1,
        });
        return [];
      });
      const answer = (await loaded)[replies.length];
      if (answer?.key !== key(input)) return null;
      if (answer.timingReview) onTimingReview?.(answer.timingReview);
      return answer.text.replaceAll(neutral, prefix);
    },
    // Quiz creation, audit and narration share one ordered transcript. Reuse
    // must advance it without overwriting a longer checkpoint on interruption.
    async replayQuizCall(input: unknown) {
      const text = await this.reuse(input);
      if (text !== null) {
        const cleanPrefix = replies.length === committedLength;
        this.record(input, text);
        if (cleanPrefix) committedLength = replies.length;
      }
      return text;
    },
    record(input: unknown, text: string, timingReview?: TimingReview[]) {
      replies.push({ key: key(input), text: normalize(text), timingReview });
    },
    async commit() {
      if (replies.length <= committedLength) return;
      const length = replies.length;
      await store.save(part, JSON.stringify(replies));
      committedLength = length;
    },
  };
}
export type SceneRecovery = ReturnType<typeof sceneRecovery>;
