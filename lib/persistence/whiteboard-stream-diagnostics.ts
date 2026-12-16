import type { Queryable } from '@openmaic/storage/document/pg';
import { createLogger } from '@/lib/logger';

const log = createLogger('WhiteboardStreamDiagnostics');
const RETENTION_S = 7 * 86400;
const LIMIT = 256 * 1024;

// One atomic DDL statement: never create a readable table if enabling RLS
// fails. No read policy for application clients, no API, recovery or ledger export.
export async function ensureStreamDiagnosticsSafely(db: Queryable) {
  try {
    await db.query(`DO $$
    BEGIN
      CREATE TABLE IF NOT EXISTS teaching_whiteboard_stream_diagnostics (
        attempt_id TEXT PRIMARY KEY REFERENCES teaching_model_attempts(id) ON DELETE CASCADE,
        metrics JSONB NOT NULL,
        failure_text TEXT CHECK (octet_length(failure_text) <= 262144),
        truncated BOOLEAN NOT NULL DEFAULT FALSE,
        expires_at DOUBLE PRECISION NOT NULL
      );
      IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='teaching_whiteboard_stream_diagnostics'::regclass) THEN
        ALTER TABLE teaching_whiteboard_stream_diagnostics ENABLE ROW LEVEL SECURITY;
      END IF;
      CREATE INDEX IF NOT EXISTS whiteboard_stream_expiry_idx
        ON teaching_whiteboard_stream_diagnostics (expires_at);
    END;
    $$`);
  } catch {
    log.warn('Whiteboard stream diagnostic schema unavailable');
  }
}

// Only the visible answer. Scrub before truncating so a cut through a URL
// or a token cannot leave an unredacted tail. Preserve whitespace evidence.
export function privateFailureText(text: string) {
  const safe = text
    .replace(/\0/g, '�')
    .replace(/(?:https?:\/\/|data:|\/api\/classroom-media\/)[^\s"<>]+/giu, '[url]')
    .replace(/(?:bearer\s+|\bsk-)[\w.-]+/giu, '[key]')
    .replace(
      /("(?:api[_-]?key|access_token|password|authorization)"\s*:\s*")[^"]*/giu,
      '$1[redacted]',
    );
  const bytes = Buffer.from(safe);
  if (bytes.length <= LIMIT) return { body: safe, truncated: false };
  const marker = '\n[... truncated ...]\n';
  const half = Math.floor((LIMIT - marker.length) / 2);
  let head = half;
  let tail = bytes.length - half;
  while ((bytes[head] & 0xc0) === 0x80) head--;
  while ((bytes[tail] & 0xc0) === 0x80) tail++;
  return {
    body: bytes.toString('utf8', 0, head) + marker + bytes.toString('utf8', tail),
    truncated: true,
  };
}

// Do not log the DB error: driver errors may contain the row or SQL parameters.
export async function saveStreamDiagnostic(
  db: Queryable,
  id: string,
  nowS: number,
  metrics: object,
  failureText?: string,
) {
  try {
    const sample = failureText ? privateFailureText(failureText) : undefined;
    await db.query(
      `INSERT INTO teaching_whiteboard_stream_diagnostics
       (attempt_id, metrics, failure_text, truncated, expires_at)
       VALUES ($1,$2::jsonb,$3,$4,$5)`,
      [
        id,
        JSON.stringify(metrics),
        sample?.body ?? null,
        sample?.truncated ?? false,
        nowS + RETENTION_S,
      ],
    );
  } catch {
    log.warn('Whiteboard stream monitoring unavailable', { attemptId: id });
  }
}

// A syntactically valid provider response can still fail the writer's checks.
// Attach it to the same observation only, without extending its expiration.
export async function saveWriterRejection(db: Queryable, id: string, text: string) {
  try {
    const sample = privateFailureText(text);
    await db.query(
      `UPDATE teaching_whiteboard_stream_diagnostics SET failure_text=$2, truncated=$3
       WHERE attempt_id=$1 AND failure_text IS NULL`,
      [id, sample.body, sample.truncated],
    );
  } catch {
    log.warn('Whiteboard rejection monitoring unavailable', { attemptId: id });
  }
}

export async function purgeStreamDiagnostics(db: Queryable, nowS: number) {
  const result = await db.query<{ deleted: string }>(
    `WITH expired AS (DELETE FROM teaching_whiteboard_stream_diagnostics
      WHERE expires_at <= $1 RETURNING 1) SELECT count(*) AS deleted FROM expired`,
    [nowS],
  );
  return Number(result.rows[0].deleted);
}
