/**
 * Teaching Package persistence — the Module 1 companion tables beside the
 * document store, following the exact pattern of `stage-meta.ts` and
 * `owner-materials.ts`: exported schema constants, an idempotent
 * `ensureTeachingPackageSchema` registered at server bootstrap, raw-row
 * interfaces, and small typed row helpers that take a `Queryable` (so they work
 * inside any transaction). No class, no store abstraction.
 *
 * Tables (BRD §25 / plan §4.3, Kafuo integration plan §4.1):
 * - `teaching_package_versions`: one row per version; the TENANT-SCOPED
 *   single-approved and single-active partial unique indexes and the
 *   `ON DELETE RESTRICT` `current_stage_id` FK are the database-level floor
 *   under the BRD's absolute invariants. The one canonical aggregate scope is
 *   `(tenant_id, learning_item_type, learning_item_id)` (plan §4.1.2).
 * - `teaching_package_review_events`: append-only (trigger-enforced) history.
 * - `teaching_package_generation_attempts`: job record and lineage record at
 *   once. `input_snapshot` carries the lightweight `GenerationInputSnapshot`
 *   only — never the transient execution input. `produced_stage_id` is the
 *   immutable Stage identity; `stage_id` is the nullable live reference
 *   (`ON DELETE SET NULL`) the future retention policy releases. Kafuo rows
 *   additionally carry the semantic `request_digest`, a `generation_runs`
 *   counter, and structured `error_code`/`error_retryable` columns.
 *
 * No `ON DELETE CASCADE` anywhere: history must outlive hard deletes, and a
 * version's Stage can never be hard-deleted underneath it (RESTRICT).
 *
 * Tenant evolution (plan §4.1.1): `ensureTeachingPackageSchema` runs an
 * idempotent evolution block between the tables and the indexes that adds
 * `tenant_id` to an already-populated pre-tenant database, backfills existing
 * rows to the explicit `__legacy__` namespace, enforces NOT NULL + a
 * non-empty CHECK, drops the obsolete item-scoped unique indexes, creates the
 * canonical tenant-scoped ones, and finally VERIFIES no obsolete index name
 * remains (a failed verification fails boot).
 */
import { randomUUID } from 'node:crypto';
import { splitSqlStatements, type Queryable } from '@openmaic/storage/document/pg';

import { createLogger } from '@/lib/logger';
import { LEGACY_TENANT_ID } from '@/lib/types/teaching-package';
import type {
  GenerationAttempt,
  GenerationAttemptKind,
  GenerationAttemptStatus,
  GenerationInputSnapshot,
  GenerationModelRoute,
  GenerationRouteTarget,
  LearningItemRef,
  ReviewEvent,
  ReviewEventType,
  TeachingModelLineage,
  TeachingPackageAggregateKey,
  TeachingPackageStatus,
  TeachingPackageVersion,
} from '@/lib/types/teaching-package';

const TENANT_CHECK = `tenant_id TEXT NOT NULL CHECK (length(tenant_id) > 0)`;

const log = createLogger('TeachingPackagePersistence');

/**
 * The review-event vocabulary. The `scene_regeneration_*` values record the
 * reviewer-driven single-slide regeneration (single-slide-regeneration-plan
 * §10.3), the `scene_insertion_*` values a reviewer-generated slide for a
 * lesson part (reviewer-generated-slide plan §12 E-2); an existing database
 * is widened by the guarded DO blocks in `TEACHING_PACKAGE_EVOLUTION`, a
 * fresh one gets this text directly.
 */
const REVIEW_EVENT_TYPES = [
  'created',
  'submitted_for_review',
  'review_edit_started',
  'rejected',
  'resubmitted',
  'approved',
  'superseded',
  'discarded',
  'successor_created',
  'stage_replaced',
  'scene_regeneration_started',
  'scene_regeneration_completed',
  'scene_regeneration_failed',
  'scene_regeneration_refused',
  'scene_regeneration_restored',
  'scene_insertion_started',
  'scene_insertion_completed',
  'scene_insertion_failed',
  'scene_insertion_refused',
] as const;
const REVIEW_EVENT_TYPES_SQL = REVIEW_EVENT_TYPES.map((type) => `'${type}'`).join(',');

/**
 * The generation attempt status vocabulary. `awaiting_admin_correction` is the
 * durable, NON-terminal pause of an attempt whose candidate needs a person
 * (slide-classification-admin-correction-plan §3): it counts as in flight,
 * is never reclaimed as stale, and resumes the same attempt. An existing
 * database is widened by the guarded DO block in `TEACHING_PACKAGE_EVOLUTION`.
 */
const ATTEMPT_STATUSES = [
  'queued',
  'running',
  'awaiting_admin_correction',
  'succeeded',
  'failed',
] as const;
const ATTEMPT_STATUSES_SQL = ATTEMPT_STATUSES.map((status) => `'${status}'`).join(',');

/** The in-flight statuses: at most one attempt per aggregate may hold one. */
const IN_FLIGHT_ATTEMPT_STATUSES_SQL = `'queued','running','awaiting_admin_correction'`;

/**
 * Outbound webhook event types (FRD §9.8 plus the admin-correction pause). An
 * existing delivery table is widened by `WEBHOOK_DELIVERY_EVOLUTION`.
 */
const WEBHOOK_EVENT_TYPES = [
  'teaching_package.generation_succeeded',
  'teaching_package.generation_failed',
  'teaching_package.status_changed',
  'teaching_package.generation_awaiting_correction',
  // The AI reviewer layer (ai-reviewer-layer plan §4.5): the reviewer moved
  // between Opus and Sol. It rides on the aggregate of the review that
  // triggered it; Kafuo must accept it (and advance the sequence) first.
  'teaching_engine.reviewer_provider_switched',
  // The terminal result of one package review (plan §4.6): ids, status, counts.
  'teaching_package.review_completed',
  // The terminal result of one question-set review (plan §4.7): per-question verdicts.
  'teaching_question_set.review_completed',
  // Kafuo Agent API wave B (plan §1.6): a package scene write succeeded, and a
  // scene was recorded with failed narration audio. Ids only.
  'teaching_package.scene_changed',
  'teaching_package.narration_audio_failed',
  // Kafuo Agent API D2a: an on-demand agent book review ended. Ids and status only.
  'teaching_package.agent_review_completed',
] as const;
/** The newest event type: the delivery-table evolution is guarded on it. */
const NEWEST_WEBHOOK_EVENT_TYPE = 'teaching_package.agent_review_completed';
const WEBHOOK_EVENT_TYPES_SQL = WEBHOOK_EVENT_TYPES.map((type) => `'${type}'`).join(',\n    ');

/** Tables only — created before the evolution block runs. */
const TEACHING_PACKAGE_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_package_versions (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson','section')),
  learning_item_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  status TEXT NOT NULL CHECK (status IN ('draft','in_review','rejected','approved','superseded','discarded')),
  current_stage_id TEXT NOT NULL REFERENCES document_stages(id) ON DELETE RESTRICT,
  current_attempt_id TEXT,
  teaching_model_key TEXT NOT NULL,
  teaching_model_version TEXT NOT NULL,
  predecessor_version_id TEXT REFERENCES teaching_package_versions(id),
  superseded_by_version_id TEXT REFERENCES teaching_package_versions(id),
  submitted_stage_rev BIGINT,
  created_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL,
  submitted_at DOUBLE PRECISION,
  approved_at DOUBLE PRECISION,
  superseded_at DOUBLE PRECISION,
  discarded_at DOUBLE PRECISION
);

CREATE TABLE IF NOT EXISTS teaching_package_review_events (
  id BIGSERIAL PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (${REVIEW_EVENT_TYPES_SQL})),
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_ref TEXT NOT NULL CHECK (length(btrim(actor_ref)) > 0),
  reason TEXT,
  comment TEXT,
  related_version_id TEXT,
  data JSONB,
  created_at DOUBLE PRECISION NOT NULL,
  CONSTRAINT teaching_package_review_events_rejected_reason_check
    CHECK (event_type <> 'rejected' OR (reason IS NOT NULL AND length(btrim(reason)) > 0))
);

CREATE OR REPLACE FUNCTION teaching_package_review_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'teaching_package_review_events is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS teaching_package_review_events_append_only_trigger
  ON teaching_package_review_events;

CREATE TRIGGER teaching_package_review_events_append_only_trigger
  BEFORE UPDATE OR DELETE ON teaching_package_review_events
  FOR EACH ROW EXECUTE FUNCTION teaching_package_review_events_append_only();

CREATE TABLE IF NOT EXISTS teaching_package_generation_attempts (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson','section')),
  learning_item_id TEXT NOT NULL,
  version_id TEXT REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('initial','regeneration')),
  status TEXT NOT NULL CHECK (status IN (${ATTEMPT_STATUSES_SQL})),
  request_id TEXT,
  request_digest TEXT,
  teaching_skills_contract TEXT,
  skill_policy_digest TEXT,
  generation_runs INTEGER NOT NULL DEFAULT 0,
  requested_by_actor_ref TEXT NOT NULL,
  teaching_model_key TEXT NOT NULL,
  teaching_model_version TEXT NOT NULL,
  input_snapshot JSONB NOT NULL,
  produced_stage_id TEXT,
  stage_id TEXT REFERENCES document_stages(id) ON DELETE SET NULL,
  displaced_at DOUBLE PRECISION,
  stage_released_at DOUBLE PRECISION,
  progress JSONB,
  error TEXT,
  error_code TEXT,
  error_retryable BOOLEAN,
  created_at DOUBLE PRECISION NOT NULL,
  started_at DOUBLE PRECISION,
  completed_at DOUBLE PRECISION
);
`;

/** Webhook delivery rows (plan §4.4.1) — created in their own idempotent block. */
const WEBHOOK_DELIVERY_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_package_webhook_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) > 0),
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson','section')),
  learning_item_id TEXT NOT NULL,
  sequence BIGINT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    ${WEBHOOK_EVENT_TYPES_SQL}
  )),
  occurred_at DOUBLE PRECISION NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','delivered','terminal_failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at DOUBLE PRECISION NOT NULL,
  claimed_by TEXT,
  claimed_until DOUBLE PRECISION,
  last_status INTEGER,
  last_error TEXT,
  first_attempt_at DOUBLE PRECISION,
  last_attempt_at DOUBLE PRECISION,
  delivered_at DOUBLE PRECISION,
  terminal_failed_at DOUBLE PRECISION
);

CREATE UNIQUE INDEX IF NOT EXISTS tpwd_aggregate_sequence_unique
  ON teaching_package_webhook_deliveries (tenant_id, learning_item_type, learning_item_id, sequence);

CREATE INDEX IF NOT EXISTS tpwd_status_next_attempt_idx
  ON teaching_package_webhook_deliveries (status, next_attempt_at);

CREATE INDEX IF NOT EXISTS tpwd_terminal_failed_idx
  ON teaching_package_webhook_deliveries (terminal_failed_at)
  WHERE terminal_failed_at IS NOT NULL;
`;

/**
 * Widen the inline event-type CHECK of an existing delivery table to every
 * type in `WEBHOOK_EVENT_TYPES` (first the admin-correction pause, then the AI
 * reviewer events). Guarded on the constraint's own text holding the newest
 * type, so an older ledger widens once and a re-boot is a no-op. Never narrowed.
 */
const WEBHOOK_DELIVERY_EVOLUTION = `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'teaching_package_webhook_deliveries_event_type_check'
       AND pg_get_constraintdef(oid) LIKE '%${NEWEST_WEBHOOK_EVENT_TYPE}%'
  ) THEN
    ALTER TABLE teaching_package_webhook_deliveries
      DROP CONSTRAINT IF EXISTS teaching_package_webhook_deliveries_event_type_check;
    ALTER TABLE teaching_package_webhook_deliveries
      ADD CONSTRAINT teaching_package_webhook_deliveries_event_type_check
      CHECK (event_type IN (${WEBHOOK_EVENT_TYPES_SQL}));
  END IF;
END;
$$;
`;

/**
 * The admin-correction checkpoint (slide-classification-admin-correction-plan
 * §3.1): one row per paused attempt, updated in place across pauses. It holds
 * the candidate outlines, the blocking and repaired diagnostics, and the
 * secret-free references a resume needs — the flow and request digests, the
 * measured source identity, the exact Content Unit id set the grounding gate
 * used, and the screening verdicts + metadata of the approved source visuals.
 * Never source bytes, never a URL, never a credential. `phase = 'scenes'`
 * additionally names the retained (unbound) Stage and the outlines to
 * regenerate. `revision` is the optimistic-concurrency token of every edit.
 */
const GENERATION_CHECKPOINT_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_whiteboard_recovery (
  attempt_id TEXT NOT NULL REFERENCES teaching_package_generation_attempts(id) ON DELETE CASCADE,
  scope_hash TEXT NOT NULL,
  part TEXT NOT NULL,
  payload TEXT NOT NULL,
  checksum TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  PRIMARY KEY (attempt_id, part)
);
CREATE INDEX IF NOT EXISTS teaching_whiteboard_recovery_expiry ON teaching_whiteboard_recovery(expires_at);

CREATE TABLE IF NOT EXISTS teaching_package_generation_checkpoints (
  attempt_id TEXT PRIMARY KEY
    REFERENCES teaching_package_generation_attempts(id) ON DELETE RESTRICT,
  ${TENANT_CHECK},
  phase TEXT NOT NULL CHECK (phase IN ('outline','scenes')),
  state TEXT NOT NULL CHECK (state IN ('awaiting','resumed','abandoned')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  outlines JSONB NOT NULL,
  course_title TEXT,
  language_directive TEXT NOT NULL,
  diagnostics JSONB NOT NULL,
  repairs JSONB NOT NULL,
  source_refs JSONB NOT NULL,
  reserved_stage_id TEXT,
  pending_outline_ids JSONB,
  edit_log JSONB NOT NULL DEFAULT '[]'::jsonb,
  resumed_revision INTEGER,
  pause_count INTEGER NOT NULL DEFAULT 1,
  paused_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL,
  resumed_at DOUBLE PRECISION,
  abandoned_at DOUBLE PRECISION
);

CREATE INDEX IF NOT EXISTS tpgc_tenant_state_idx
  ON teaching_package_generation_checkpoints (tenant_id, state);
`;

/**
 * Durable lesson source context (Kafuo question-flow closure, B1.2). Layer A
 * extracts the lesson PDF once per attempt and, until now, discarded the text
 * after the classroom runs. Question generation for an APPROVED version needs
 * that grounding later, without the transient presigned URL, so the extracted
 * text (from the existing `extractDocument` output — no second parser) is kept
 * per attempt. Never the PDF binary, never a URL, never a credential.
 */
const SOURCE_CONTEXT_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_package_source_contexts (
  attempt_id TEXT PRIMARY KEY
    REFERENCES teaching_package_generation_attempts(id) ON DELETE RESTRICT,
  ${TENANT_CHECK},
  content_resource_id TEXT NOT NULL,
  measured_sha256 TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'pdf_fallback'
    CHECK (source_kind IN ('pdf_fallback', 'kafuo_normalized')),
  normalized_package_id TEXT,
  normalized_schema_version TEXT,
  content_revision_id TEXT,
  parse_run_id TEXT,
  structure_profile_id TEXT,
  structure_profile_version_id TEXT,
  text TEXT NOT NULL,
  text_length INTEGER NOT NULL,
  truncated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DOUBLE PRECISION NOT NULL
);

CREATE INDEX IF NOT EXISTS tpsc_tenant_resource_idx
  ON teaching_package_source_contexts (tenant_id, content_resource_id);
`;

/**
 * Idempotent evolution for already-populated pre-tenant databases (plan
 * §4.1.1). Every statement is safe to re-run: add column if absent, backfill
 * NULLs to the explicit legacy namespace, tighten to NOT NULL, add the CHECK
 * constraint only when missing, then drop the obsolete item-scoped indexes.
 */
const TEACHING_PACKAGE_EVOLUTION = `
ALTER TABLE teaching_package_versions ADD COLUMN IF NOT EXISTS tenant_id TEXT;
UPDATE teaching_package_versions SET tenant_id = '${LEGACY_TENANT_ID}' WHERE tenant_id IS NULL;
ALTER TABLE teaching_package_versions ALTER COLUMN tenant_id SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'teaching_package_versions_tenant_id_check'
  ) THEN
    ALTER TABLE teaching_package_versions
      ADD CONSTRAINT teaching_package_versions_tenant_id_check CHECK (length(tenant_id) > 0);
  END IF;
END;
$$;
-- Whiteboard Teaching Mode plan v1.2 S1 (WB-C01, K-06): the mode the version's current
-- Stage was made in, written by the generation binding. Additive, nullable, idempotent,
-- no backfill: NULL is every version made before the mode existed and every version
-- whose attempt recorded no used mode. "automatic" is a request, never a stored result.
ALTER TABLE teaching_package_versions ADD COLUMN IF NOT EXISTS teaching_mode TEXT
  CHECK (teaching_mode IN ('slide', 'whiteboard'));

-- WB-BE05 (TC-02 A): one latest candidate of each mode for an aggregate. A
-- candidate keeps its Stage live after a relink without occupying a version slot.
CREATE TABLE IF NOT EXISTS teaching_package_comparison_candidates (
  ${TENANT_CHECK},
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson', 'section')),
  learning_item_id TEXT NOT NULL,
  teaching_mode TEXT NOT NULL CHECK (teaching_mode IN ('slide', 'whiteboard')),
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  stage_id TEXT NOT NULL UNIQUE REFERENCES document_stages(id) ON DELETE RESTRICT,
  revision BIGINT NOT NULL CHECK (revision >= 0),
  PRIMARY KEY (tenant_id, learning_item_type, learning_item_id, teaching_mode)
);

ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS tenant_id TEXT;
UPDATE teaching_package_generation_attempts SET tenant_id = '${LEGACY_TENANT_ID}' WHERE tenant_id IS NULL;
ALTER TABLE teaching_package_generation_attempts ALTER COLUMN tenant_id SET NOT NULL;
-- Teaching Skills governance (Module 2 W6, plan §F — the module's only DDL):
-- additive, nullable, idempotent. NULL teaching_skills_contract ⇒ the attempt
-- was not governed ⇒ legacy. Deliberately NO backfill — absence IS the legacy
-- marker and inferring one would fabricate governance history (AC-TS-034).
ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS teaching_skills_contract TEXT;
ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS skill_policy_digest TEXT;
-- Subject routing (Kafuo R1 plan §5.1): the subject code the attempt ran
-- under, written by the runner once the policy resolved. NULL = the attempt
-- predates routing, is legacy, or ran with TEACHING_SUBJECT_ROUTING=off.
ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS subject_code TEXT;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'teaching_package_attempts_tenant_id_check'
  ) THEN
    ALTER TABLE teaching_package_generation_attempts
      ADD CONSTRAINT teaching_package_attempts_tenant_id_check CHECK (length(tenant_id) > 0);
  END IF;
END;
$$;

DROP INDEX IF EXISTS teaching_package_versions_item_version_unique;
DROP INDEX IF EXISTS teaching_package_versions_single_approved;
DROP INDEX IF EXISTS teaching_package_versions_single_active;
DROP INDEX IF EXISTS teaching_package_versions_item_version_idx;
DROP INDEX IF EXISTS teaching_package_attempts_single_inflight;
DROP INDEX IF EXISTS teaching_package_attempts_request_id_unique;

-- Single-slide regeneration (single-slide-regeneration-plan §10.1): widen the
-- inline event-type CHECK of an existing database. Guarded on the constraint's
-- own text, so a re-run (or a fresh database created with the new text) is a
-- no-op. The CHECK is never narrowed again: review events are append-only.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'teaching_package_review_events_event_type_check'
       AND pg_get_constraintdef(oid) LIKE '%scene_regeneration_restored%'
  ) THEN
    ALTER TABLE teaching_package_review_events
      DROP CONSTRAINT IF EXISTS teaching_package_review_events_event_type_check;
    ALTER TABLE teaching_package_review_events
      ADD CONSTRAINT teaching_package_review_events_event_type_check
      CHECK (event_type IN (${REVIEW_EVENT_TYPES_SQL}));
  END IF;
END;
$$;

-- Reviewer-generated slide insertion (reviewer-generated-slide plan §12 E-2):
-- the same widening for the scene_insertion_* events, guarded on its own
-- newest value. The block above is unchanged; on a very old database it
-- already widens to the full list and this one no-ops. Superset only.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'teaching_package_review_events_event_type_check'
       AND pg_get_constraintdef(oid) LIKE '%scene_insertion_refused%'
  ) THEN
    ALTER TABLE teaching_package_review_events
      DROP CONSTRAINT IF EXISTS teaching_package_review_events_event_type_check;
    ALTER TABLE teaching_package_review_events
      ADD CONSTRAINT teaching_package_review_events_event_type_check
      CHECK (event_type IN (${REVIEW_EVENT_TYPES_SQL}));
  END IF;
END;
$$;

-- Admin-correction pause (slide-classification-admin-correction-plan §3.1):
-- widen the inline attempt status CHECK of an existing database, guarded on the
-- constraint's own text so a re-run (or a fresh database) is a no-op.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'teaching_package_generation_attempts_status_check'
       AND pg_get_constraintdef(oid) LIKE '%awaiting_admin_correction%'
  ) THEN
    ALTER TABLE teaching_package_generation_attempts
      DROP CONSTRAINT IF EXISTS teaching_package_generation_attempts_status_check;
    ALTER TABLE teaching_package_generation_attempts
      ADD CONSTRAINT teaching_package_generation_attempts_status_check
      CHECK (status IN (${ATTEMPT_STATUSES_SQL}));
  END IF;
END;
$$;
-- When a paused attempt last resumed: the stale reclaim measures a resumed
-- attempt from here, never from its original created_at. NULL = never resumed.
ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS last_resumed_at DOUBLE PRECISION;
ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS last_progress_at DOUBLE PRECISION;
-- Private ownership proof for a worker that lost the reply to its claim.
ALTER TABLE teaching_package_generation_attempts ADD COLUMN IF NOT EXISTS run_claim_id UUID;
-- The single-in-flight index must count the paused status, and IF NOT EXISTS
-- never changes an existing index's predicate: the old name is dropped here and
-- the widened index is created under a new name in TEACHING_PACKAGE_INDEXES.
DROP INDEX IF EXISTS tpa_tenant_single_inflight;
`;

const SOURCE_CONTEXT_EVOLUTION = `
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'pdf_fallback';
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS normalized_package_id TEXT;
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS normalized_schema_version TEXT;
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS content_revision_id TEXT;
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS parse_run_id TEXT;
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS structure_profile_id TEXT;
ALTER TABLE teaching_package_source_contexts ADD COLUMN IF NOT EXISTS structure_profile_version_id TEXT;
`;

/**
 * Per-attempt Content Unit retention (Kafuo R1 plan §5.1, HLP-01/02). The
 * approved units of the normalized package an attempt was grounded in, kept
 * so Scene-grounded Help can later resolve a Scene's `sourceContentUnitIds`
 * to the exact text the lesson was generated from — through version lineage
 * (`readContentUnitsForVersion`), never from anything Kafuo resends.
 *
 * Written by `runKafuoAttempt` right after `upsertSourceContext`, only for
 * `kafuo_normalized` sources (a PDF fallback has no units). `ON DELETE
 * RESTRICT`, like the source context: an attempt with retained units is
 * never silently deleted from under a version.
 */
const CONTENT_UNIT_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_package_content_units (
  attempt_id TEXT NOT NULL
    REFERENCES teaching_package_generation_attempts(id) ON DELETE RESTRICT,
  ${TENANT_CHECK},
  unit_id TEXT NOT NULL CHECK (length(unit_id) > 0),
  order_index INTEGER NOT NULL,
  role TEXT NOT NULL,
  subtype TEXT,
  title TEXT,
  normalized_text TEXT NOT NULL,
  text_length INTEGER NOT NULL,
  content_revision_id TEXT,
  approved_snapshot_id TEXT,
  created_at DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (attempt_id, unit_id)
);

CREATE INDEX IF NOT EXISTS tpcu_tenant_attempt_idx
  ON teaching_package_content_units (tenant_id, attempt_id);
`;

/**
 * Reviewer-driven single-slide regeneration (single-slide-regeneration-plan
 * §9.1). One row per request: the idempotency record, the lease of the one
 * running regeneration per Scene, the immutable pre-image and result, and the
 * audit fields (`instruction` is what the model was asked; `reason` is the
 * reviewer's audit justification and never enters a prompt).
 */
const SCENE_REGENERATION_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_package_scene_regenerations (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  stage_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  scene_order DOUBLE PRECISION NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  instruction TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor_ref TEXT NOT NULL CHECK (length(btrim(actor_ref)) > 0),
  session_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed')),
  attempt_token TEXT NOT NULL,
  lease_expires_at DOUBLE PRECISION NOT NULL,
  base_scene_rev BIGINT NOT NULL,
  previous_scene JSONB NOT NULL,
  result_scene JSONB,
  result_scene_rev BIGINT,
  candidate_scene JSONB,
  error_code TEXT,
  register_policy JSONB,
  model_route JSONB,
  requested_at DOUBLE PRECISION NOT NULL,
  completed_at DOUBLE PRECISION,
  restored_at DOUBLE PRECISION
);

CREATE UNIQUE INDEX IF NOT EXISTS tpsr_version_key_unique
  ON teaching_package_scene_regenerations (version_id, idempotency_key);

CREATE UNIQUE INDEX IF NOT EXISTS tpsr_single_running
  ON teaching_package_scene_regenerations (stage_id, scene_id)
  WHERE status = 'running';
`;

/**
 * Reviewer-generated slide for an uncovered lesson part (reviewer-generated-
 * slide plan §11.1, E-1). One row per request: the idempotency record, the
 * lease of the one running insertion per Stage, the planned outline and
 * candidate (kept on failure), and the immutable result. `reason` is the
 * reviewer's audit justification and never enters a prompt.
 * `scene_rev_transitions` is `{ sceneId: { before, after } }` for every Scene
 * the commit rewrote: the client binds a revision by this lineage.
 */
const SCENE_INSERTION_TABLES = `
CREATE TABLE IF NOT EXISTS teaching_package_scene_insertions (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  stage_id TEXT NOT NULL,
  new_scene_id TEXT NOT NULL,
  new_outline_id TEXT NOT NULL,
  unit_ids JSONB NOT NULL,
  after_scene_id TEXT,
  before_scene_id TEXT,
  teaching_stage JSONB NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  instruction TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  actor_ref TEXT NOT NULL CHECK (length(btrim(actor_ref)) > 0),
  session_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed')),
  attempt_token TEXT NOT NULL,
  lease_expires_at DOUBLE PRECISION NOT NULL,
  planned_outline JSONB,
  outline_repairs JSONB,
  candidate_scene JSONB,
  result_scene JSONB,
  result_scene_rev BIGINT,
  scene_rev_transitions JSONB,
  error_code TEXT,
  register_policy JSONB,
  model_route JSONB,
  requested_at DOUBLE PRECISION NOT NULL,
  completed_at DOUBLE PRECISION
);

CREATE UNIQUE INDEX IF NOT EXISTS tpsi_version_key_unique
  ON teaching_package_scene_insertions (version_id, idempotency_key);

CREATE UNIQUE INDEX IF NOT EXISTS tpsi_single_running
  ON teaching_package_scene_insertions (stage_id)
  WHERE status = 'running';
`;

/** Canonical indexes — tenant-scoped unique constraints in their ONLY form. */
const TEACHING_PACKAGE_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS tpv_tenant_item_version_unique
  ON teaching_package_versions (tenant_id, learning_item_type, learning_item_id, version);

CREATE UNIQUE INDEX IF NOT EXISTS tpv_tenant_single_approved
  ON teaching_package_versions (tenant_id, learning_item_type, learning_item_id)
  WHERE status = 'approved';

CREATE UNIQUE INDEX IF NOT EXISTS tpv_tenant_single_active
  ON teaching_package_versions (tenant_id, learning_item_type, learning_item_id)
  WHERE status IN ('draft','in_review','rejected');

CREATE UNIQUE INDEX IF NOT EXISTS teaching_package_versions_current_stage_unique
  ON teaching_package_versions (current_stage_id);

CREATE INDEX IF NOT EXISTS tpv_tenant_item_version_idx
  ON teaching_package_versions (tenant_id, learning_item_type, learning_item_id, version DESC);

CREATE INDEX IF NOT EXISTS teaching_package_review_events_version_idx
  ON teaching_package_review_events (version_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS tpa_tenant_single_inflight_v2
  ON teaching_package_generation_attempts (tenant_id, learning_item_type, learning_item_id)
  WHERE status IN (${IN_FLIGHT_ATTEMPT_STATUSES_SQL});

CREATE UNIQUE INDEX IF NOT EXISTS tpa_tenant_request_id_unique
  ON teaching_package_generation_attempts (
    tenant_id, learning_item_type, learning_item_id, request_id
  )
  WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS teaching_package_attempts_version_created_idx
  ON teaching_package_generation_attempts (version_id, created_at);

CREATE INDEX IF NOT EXISTS teaching_package_attempts_stage_idx
  ON teaching_package_generation_attempts (stage_id)
  WHERE stage_id IS NOT NULL AND stage_released_at IS NULL;

CREATE INDEX IF NOT EXISTS teaching_package_attempts_displaced_idx
  ON teaching_package_generation_attempts (displaced_at)
  WHERE displaced_at IS NOT NULL AND stage_released_at IS NULL;
`;

/** Pre-tenant index names that must never survive `ensureTeachingPackageSchema`. */
const OBSOLETE_INDEX_NAMES = [
  'teaching_package_versions_item_version_unique',
  'teaching_package_versions_single_approved',
  'teaching_package_versions_single_active',
  'teaching_package_versions_item_version_idx',
  'teaching_package_attempts_single_inflight',
  'teaching_package_attempts_request_id_unique',
  // Superseded by tpa_tenant_single_inflight_v2 (counts the paused status).
  'tpa_tenant_single_inflight',
] as const;

/**
 * The AI reviewer layer (ai-reviewer-layer plan §4.5, §4.6).
 *
 * `reviewer_provider_state` is ONE global row (the provider accounts are the
 * TE's, shared by every tenant): which provider the reviewer uses now, when
 * and why it last switched, and when the O-2 probe may next try Opus. No row
 * means the normal route (Opus primary). Epoch milliseconds.
 */
const REVIEWER_TABLES = `
CREATE TABLE IF NOT EXISTS reviewer_provider_state (
  id TEXT PRIMARY KEY CHECK (id = 'reviewer'),
  active_provider TEXT NOT NULL CHECK (active_provider IN ('anthropic','openai')),
  switched_at DOUBLE PRECISION,
  reason TEXT,
  next_probe_at DOUBLE PRECISION,
  updated_at DOUBLE PRECISION NOT NULL
);

-- One AI review per bound Kafuo generation attempt (plan §4.6). Inserted
-- 'queued' in the binding transaction; run by the in-process sweep under a
-- lease; a stale 'queued'/'running' row is resumed, never failed. 'reviewed_at'
-- marks that the paid first review is stored, so a resume never pays twice.
CREATE TABLE IF NOT EXISTS teaching_package_reviews (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson','section')),
  learning_item_id TEXT NOT NULL,
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  attempt_id TEXT NOT NULL,
  stage_id TEXT NOT NULL,
  subject_code TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','running','passed','fixed','needs_teacher','unavailable')),
  provider TEXT CHECK (provider IN ('anthropic','openai')),
  model TEXT,
  summary TEXT,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  fixes JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code TEXT,
  input_tokens BIGINT,
  output_tokens BIGINT,
  cost_usd NUMERIC(14,8),
  book_truncated BOOLEAN NOT NULL DEFAULT FALSE,
  run_attempts INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_until DOUBLE PRECISION,
  reviewed_at DOUBLE PRECISION,
  created_at DOUBLE PRECISION NOT NULL,
  started_at DOUBLE PRECISION,
  completed_at DOUBLE PRECISION,
  updated_at DOUBLE PRECISION NOT NULL
);

-- Review fixes D-8: the reviewer read a cut book, saved with the first answer
-- and read by the teacher report as one warning line.
ALTER TABLE teaching_package_reviews ADD COLUMN IF NOT EXISTS book_truncated BOOLEAN NOT NULL DEFAULT FALSE;

-- A-34 (27 Nov 2026, TE only, never on the wire): the Stage revision the finished
-- review's verdict is about. Set when the review finishes, only when the Stage is still
-- what the review saw; NULL on a queued or running review, on one whose Stage changed
-- under it, and on every row from before this column (all read as stale: fail closed).
-- A submit or an approval refuses PACKAGE_REVIEW_STALE when it is not the current
-- revision; Regenerate flagged then asks one fresh review that only reviews.
ALTER TABLE teaching_package_reviews ADD COLUMN IF NOT EXISTS reviewed_stage_rev BIGINT;
-- A-34b: what the reviewer READ of that Stage (reviewInputDigest). A revision that moved
-- with this unchanged (an editor auto-height pass, a save that changed nothing) is still
-- fresh; NULL is stale, like the revision.
ALTER TABLE teaching_package_reviews ADD COLUMN IF NOT EXISTS reviewed_stage_digest TEXT;
-- A-34 (review MEDIUM-2): what the stored first answer, or the last verdict, read --
-- {"digest": the review input, "slides": {slide id: its review input}}. Kept through a
-- flagged-slide requeue, so a run that starts on an edit made after it (a resume, or an
-- edit between a press and the sweep) never stamps that edit as reviewed.
ALTER TABLE teaching_package_reviews ADD COLUMN IF NOT EXISTS review_baseline JSONB;

CREATE UNIQUE INDEX IF NOT EXISTS tpr_attempt_unique ON teaching_package_reviews (attempt_id);
CREATE INDEX IF NOT EXISTS tpr_version_idx
  ON teaching_package_reviews (tenant_id, version_id, created_at);
CREATE INDEX IF NOT EXISTS tpr_open_idx
  ON teaching_package_reviews (status, lease_until)
  WHERE status IN ('queued','running');

-- A later press replaces the one live review row. Preserve each superseded
-- terminal response for retries without adding it to any worker or gate query.
CREATE TABLE IF NOT EXISTS teaching_package_refix_history (
  ${TENANT_CHECK},
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE CASCADE,
  review_id TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  PRIMARY KEY (tenant_id, version_id, review_id)
);

-- SCI-02: structured scientific error reports emitted by the narration generator.
-- Kept strictly separate from confirmed Scientific Findings and scene.generationIssues.
CREATE TABLE IF NOT EXISTS teaching_package_scientific_issue_reports (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  attempt_id TEXT,
  stage_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  scene_digest TEXT NOT NULL,
  origin_path TEXT NOT NULL CHECK (
    origin_path IN (
      'initial_generation',
      'full_regeneration',
      'narration_regeneration',
      'auto_fix'
    )
  ),
  element_id TEXT,
  category TEXT NOT NULL,
  suspected_content TEXT NOT NULL,
  proposed_correction TEXT NOT NULL,
  explanation TEXT NOT NULL,
  source_evidence TEXT,
  source_unit_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('pending_verification','confirmed','rejected','inconclusive','obsolete')
  ),
  linked_finding_id TEXT,
  linked_review_id TEXT,
  verification_note TEXT,
  auto_trigger_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS tpsir_dedup_unique
  ON teaching_package_scientific_issue_reports (tenant_id, version_id, scene_id, scene_digest, fingerprint);
CREATE INDEX IF NOT EXISTS tpsir_version_status_idx
  ON teaching_package_scientific_issue_reports (tenant_id, version_id, status);
CREATE INDEX IF NOT EXISTS tpsir_stage_scene_idx
  ON teaching_package_scientific_issue_reports (tenant_id, stage_id, scene_id);

-- One AI review of one generated question set (plan §4.7): asked for by Kafuo
-- after it saved the set (202), run by the same in-process sweep under a
-- lease, answered by 'teaching_question_set.review_completed'. 'request_id' is
-- Kafuo's dedup key: a replay answers the same row and never pays twice. The
-- questions are Kafuo's own copy (TE keeps no question bank).
CREATE TABLE IF NOT EXISTS teaching_question_reviews (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson','section')),
  learning_item_id TEXT NOT NULL,
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  request_id TEXT NOT NULL,
  language TEXT NOT NULL,
  objective_ref TEXT NOT NULL,
  objective_text TEXT,
  questions JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','completed','unavailable')),
  provider TEXT CHECK (provider IN ('anthropic','openai')),
  model TEXT,
  results JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code TEXT,
  run_attempts INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_until DOUBLE PRECISION,
  reviewed_at DOUBLE PRECISION,
  created_at DOUBLE PRECISION NOT NULL,
  started_at DOUBLE PRECISION,
  completed_at DOUBLE PRECISION,
  updated_at DOUBLE PRECISION NOT NULL
);

-- Review fixes M-4: the paid answer is stored under the lease before the
-- terminal write, and reviewed_at marks it, so a resume never pays twice.
ALTER TABLE teaching_question_reviews ADD COLUMN IF NOT EXISTS reviewed_at DOUBLE PRECISION;

CREATE UNIQUE INDEX IF NOT EXISTS tqr_tenant_request_unique
  ON teaching_question_reviews (tenant_id, request_id);
CREATE INDEX IF NOT EXISTS tqr_open_idx
  ON teaching_question_reviews (status, lease_until)
  WHERE status IN ('queued','running');

-- Kafuo Agent API D2a: one on-demand "agent book review" of a package version,
-- asked for by the Backend's evaluation (202), run by its own sweep (cap 1)
-- under a lease, answered by 'teaching_package.agent_review_completed'. No fix
-- loop, no review_completed, no gate effect. 'evidence' holds the page text,
-- blocks and constants; the page images are never stored (process memory only).
CREATE TABLE IF NOT EXISTS teaching_package_agent_reviews (
  id TEXT PRIMARY KEY,
  ${TENANT_CHECK},
  learning_item_type TEXT NOT NULL CHECK (learning_item_type IN ('lesson','section')),
  learning_item_id TEXT NOT NULL,
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  stage_id TEXT NOT NULL,
  subject_code TEXT,
  request_id TEXT NOT NULL,
  evaluation_id TEXT,
  run_id TEXT,
  evidence JSONB NOT NULL,
  has_images BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','partial','failed')),
  provider TEXT CHECK (provider IN ('anthropic','openai')),
  model TEXT,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  groups JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code TEXT,
  input_tokens BIGINT,
  output_tokens BIGINT,
  cost_usd NUMERIC(14,8),
  -- Every paid model attempt of the review (failed ones and fallbacks included):
  -- the spend above is their ledger sum, so the Backend can bill each one.
  attempt_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_attempts INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_until DOUBLE PRECISION,
  created_at DOUBLE PRECISION NOT NULL,
  started_at DOUBLE PRECISION,
  completed_at DOUBLE PRECISION,
  updated_at DOUBLE PRECISION NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS tpar_tenant_request_unique
  ON teaching_package_agent_reviews (tenant_id, request_id);
CREATE INDEX IF NOT EXISTS tpar_version_idx
  ON teaching_package_agent_reviews (tenant_id, version_id, created_at);
CREATE INDEX IF NOT EXISTS tpar_open_idx
  ON teaching_package_agent_reviews (status, lease_until)
  WHERE status IN ('queued','running');

-- Kafuo Agent API E3: one keyed record per agent editor op that has no run row of its
-- own (lib/server/teaching-package/agent-op-records.ts). 'delete' is written in the
-- delete's own transaction (with the deleted slide, as the agent read projects it), so a
-- retry after an unknown outcome answers "done" with the backup; 'narration-audio' holds
-- a leased 'running' marker while the voice is synthesized, then 'done'; 'link-dry-run'
-- is D-6's "dry run first" proof for a real part link. Additive; drop to remove.
CREATE TABLE IF NOT EXISTS teaching_package_agent_ops (
  ${TENANT_CHECK},
  version_id TEXT NOT NULL REFERENCES teaching_package_versions(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('delete','narration-audio','link-dry-run')),
  scene_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','done')),
  result JSONB,
  lease_until DOUBLE PRECISION,
  created_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (version_id, op, idempotency_key)
);

-- Kafuo Agent API phase 2 wave F2 (plan §5, §10 R-H4): the direct edit ops and the
-- alignment confirmation. An existing database keeps the CHECK it was created with
-- (CREATE TABLE IF NOT EXISTS), so the CHECK is widened here, guarded on its own text
-- holding the newest op, so a re-boot is a no-op. Never narrowed. The columns are the
-- A8 proof of an edit row: who wrote it, the scene revision it produced, the material
-- fingerprint of the result without narration audio, and whether the slide was aligned
-- (or stale only by this agent's own ops) before it. Nullable: the E3 rows have none.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'teaching_package_agent_ops_op_check'
       AND pg_get_constraintdef(oid) LIKE '%alignment-confirm%'
  ) THEN
    ALTER TABLE teaching_package_agent_ops
      DROP CONSTRAINT IF EXISTS teaching_package_agent_ops_op_check;
    ALTER TABLE teaching_package_agent_ops
      ADD CONSTRAINT teaching_package_agent_ops_op_check
      CHECK (op IN ('delete','narration-audio','link-dry-run','quiz-item-edit',
                    'quiz-item-delete','narration-line','text-element','alignment-confirm'));
  END IF;
END;
$$;
ALTER TABLE teaching_package_agent_ops ADD COLUMN IF NOT EXISTS actor_ref TEXT;
ALTER TABLE teaching_package_agent_ops ADD COLUMN IF NOT EXISTS result_scene_rev BIGINT;
ALTER TABLE teaching_package_agent_ops ADD COLUMN IF NOT EXISTS result_fingerprint TEXT;
ALTER TABLE teaching_package_agent_ops ADD COLUMN IF NOT EXISTS aligned_before BOOLEAN;
CREATE INDEX IF NOT EXISTS tpao_version_scene_idx
  ON teaching_package_agent_ops (version_id, scene_id, created_at);
`;

export const TEACHING_PACKAGE_SCHEMA = `${TEACHING_PACKAGE_TABLES}
${TEACHING_PACKAGE_INDEXES}`;

export async function ensureTeachingPackageSchema(queryable: Queryable): Promise<void> {
  // The trigger/DO bodies are dollar-quoted, so every block must go through
  // splitSqlStatements (see owner-materials.ts) rather than a plain split(';').
  for (const statement of splitSqlStatements(TEACHING_PACKAGE_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(TEACHING_PACKAGE_EVOLUTION)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(TEACHING_PACKAGE_INDEXES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(WEBHOOK_DELIVERY_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(WEBHOOK_DELIVERY_EVOLUTION)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(SOURCE_CONTEXT_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(SOURCE_CONTEXT_EVOLUTION)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(CONTENT_UNIT_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(SCENE_REGENERATION_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(SCENE_INSERTION_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(GENERATION_CHECKPOINT_TABLES)) {
    await queryable.query(statement);
  }
  for (const statement of splitSqlStatements(REVIEWER_TABLES)) {
    await queryable.query(statement);
  }
  // Verification: the canonical tenant-scoped indexes are the ONLY unique
  // authority; a surviving obsolete index would silently re-impose the
  // pre-tenant uniqueness. Failing here fails boot (instrumentation precedent).
  const stale = await queryable.query<{ indexname: string }>(
    `SELECT indexname FROM pg_indexes
      WHERE tablename IN ('teaching_package_versions', 'teaching_package_generation_attempts')
        AND indexname = ANY($1)`,
    [[...OBSOLETE_INDEX_NAMES]],
  );
  if (stale.rows.length > 0) {
    const names = stale.rows.map((row) => row.indexname).join(', ');
    throw new Error(`obsolete pre-tenant teaching package indexes remain: ${names}`);
  }
}

interface RawTeachingPackageVersionRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  learning_item_type: string;
  learning_item_id: string;
  version: number | string;
  status: string;
  current_stage_id: string;
  current_attempt_id: string | null;
  teaching_model_key: string;
  teaching_model_version: string;
  teaching_mode: string | null;
  predecessor_version_id: string | null;
  superseded_by_version_id: string | null;
  submitted_stage_rev: number | string | null;
  created_at: number | string;
  updated_at: number | string;
  submitted_at: number | string | null;
  approved_at: number | string | null;
  superseded_at: number | string | null;
  discarded_at: number | string | null;
}

const VERSION_COLUMNS = `id,
  tenant_id,
  learning_item_type,
  learning_item_id,
  version,
  status,
  current_stage_id,
  current_attempt_id,
  teaching_model_key,
  teaching_model_version,
  teaching_mode,
  predecessor_version_id,
  superseded_by_version_id,
  submitted_stage_rev,
  created_at,
  updated_at,
  submitted_at,
  approved_at,
  superseded_at,
  discarded_at`;

function rowToVersion(row: RawTeachingPackageVersionRow): TeachingPackageVersion {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    learningItem: {
      type: row.learning_item_type as LearningItemRef['type'],
      id: row.learning_item_id,
    },
    version: Number(row.version),
    status: row.status as TeachingPackageStatus,
    currentStageId: row.current_stage_id,
    currentAttemptId: row.current_attempt_id,
    teachingModel: {
      key: row.teaching_model_key,
      version: row.teaching_model_version,
    },
    ...(row.teaching_mode === 'slide' || row.teaching_mode === 'whiteboard'
      ? { teachingMode: row.teaching_mode }
      : {}),
    predecessorVersionId: row.predecessor_version_id,
    supersededByVersionId: row.superseded_by_version_id,
    submittedStageRev: row.submitted_stage_rev === null ? null : Number(row.submitted_stage_rev),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    submittedAt: row.submitted_at === null ? null : Number(row.submitted_at),
    approvedAt: row.approved_at === null ? null : Number(row.approved_at),
    supersededAt: row.superseded_at === null ? null : Number(row.superseded_at),
    discardedAt: row.discarded_at === null ? null : Number(row.discarded_at),
  };
}

const ITEM_PARAMS = 'tenant_id = $1 AND learning_item_type = $2 AND learning_item_id = $3';

function itemValues(aggregate: TeachingPackageAggregateKey): [string, string, string] {
  return [aggregate.tenantId, aggregate.learningItem.type, aggregate.learningItem.id];
}

/** Scope filter for by-id reads: a cross-tenant id behaves exactly like absence. */
const TENANT_SCOPE_PARAM = 'tenant_id = $2';

export interface InsertTeachingPackageVersionInput {
  id: string;
  aggregate: TeachingPackageAggregateKey;
  version: number;
  status: TeachingPackageStatus;
  currentStageId: string;
  currentAttemptId?: string | null;
  teachingModel: TeachingModelLineage;
  teachingMode?: TeachingPackageVersion['teachingMode'];
  predecessorVersionId?: string | null;
  now: number;
}

export async function insertVersion(
  queryable: Queryable,
  input: InsertTeachingPackageVersionInput,
): Promise<TeachingPackageVersion> {
  const inserted = await queryable.query<RawTeachingPackageVersionRow>(
    `INSERT INTO teaching_package_versions
       (id, tenant_id, learning_item_type, learning_item_id, version, status,
        current_stage_id, current_attempt_id, teaching_model_key, teaching_model_version,
        predecessor_version_id, created_at, updated_at, teaching_mode)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13)
     RETURNING ${VERSION_COLUMNS}`,
    [
      input.id,
      input.aggregate.tenantId,
      input.aggregate.learningItem.type,
      input.aggregate.learningItem.id,
      input.version,
      input.status,
      input.currentStageId,
      input.currentAttemptId ?? null,
      input.teachingModel.key,
      input.teachingModel.version,
      input.predecessorVersionId ?? null,
      input.now,
      input.teachingMode ?? null,
    ],
  );
  return rowToVersion(inserted.rows[0]);
}

export async function readVersion(
  queryable: Queryable,
  id: string,
  scope: { tenantId: string },
): Promise<TeachingPackageVersion | null> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `SELECT ${VERSION_COLUMNS}
       FROM teaching_package_versions
      WHERE id = $1 AND ${TENANT_SCOPE_PARAM}`,
    [id, scope.tenantId],
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

export async function readVersionForUpdate(
  queryable: Queryable,
  id: string,
  scope: { tenantId: string },
): Promise<TeachingPackageVersion | null> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `SELECT ${VERSION_COLUMNS}
       FROM teaching_package_versions
      WHERE id = $1 AND ${TENANT_SCOPE_PARAM}
      FOR UPDATE`,
    [id, scope.tenantId],
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

/**
 * By-id read WITHOUT a tenant filter. Temporary internal seam for the handoff
 * redeem route, whose token does not carry the tenant until Phase 4 embeds it;
 * the HMAC token is the capability there. Never expose through a service route.
 */
export async function readVersionById(
  queryable: Queryable,
  id: string,
): Promise<TeachingPackageVersion | null> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM teaching_package_versions WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

export async function listVersionsByItem(
  queryable: Queryable,
  aggregate: TeachingPackageAggregateKey,
): Promise<TeachingPackageVersion[]> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `SELECT ${VERSION_COLUMNS}
       FROM teaching_package_versions
      WHERE ${ITEM_PARAMS}
      ORDER BY version ASC`,
    itemValues(aggregate),
  );
  return result.rows.map(rowToVersion);
}

export async function readApprovedVersion(
  queryable: Queryable,
  aggregate: TeachingPackageAggregateKey,
): Promise<TeachingPackageVersion | null> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `SELECT ${VERSION_COLUMNS}
       FROM teaching_package_versions
      WHERE ${ITEM_PARAMS} AND status = 'approved'
      LIMIT 1`,
    itemValues(aggregate),
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

export async function readActiveVersion(
  queryable: Queryable,
  aggregate: TeachingPackageAggregateKey,
): Promise<TeachingPackageVersion | null> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `SELECT ${VERSION_COLUMNS}
       FROM teaching_package_versions
      WHERE ${ITEM_PARAMS} AND status IN ('draft','in_review','rejected')
      LIMIT 1`,
    itemValues(aggregate),
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

/** Next version number = MAX(version) + 1 under the aggregate's advisory lock. */
export async function nextVersionNumber(
  queryable: Queryable,
  aggregate: TeachingPackageAggregateKey,
): Promise<number> {
  const result = await queryable.query<{ next: number | string | null }>(
    `SELECT COALESCE(MAX(version), 0) + 1 AS next
       FROM teaching_package_versions
      WHERE ${ITEM_PARAMS}`,
    itemValues(aggregate),
  );
  return Number(result.rows[0]?.next ?? 1);
}

export interface UpdateTeachingPackageVersionStatusPatch {
  status: TeachingPackageStatus;
  /** Explicit null clears the column; undefined leaves it untouched. */
  submittedAt?: number | null;
  approvedAt?: number | null;
  supersededAt?: number | null;
  discardedAt?: number | null;
  supersededByVersionId?: string | null;
  submittedStageRev?: number | null;
  now: number;
}

export async function updateVersionStatus(
  queryable: Queryable,
  id: string,
  patch: UpdateTeachingPackageVersionStatusPatch,
): Promise<TeachingPackageVersion | null> {
  const sets: string[] = ['status = $1', 'updated_at = $2'];
  const values: unknown[] = [patch.status, patch.now];
  const addColumn = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };
  if (patch.submittedAt !== undefined) addColumn('submitted_at', patch.submittedAt);
  if (patch.approvedAt !== undefined) addColumn('approved_at', patch.approvedAt);
  if (patch.supersededAt !== undefined) addColumn('superseded_at', patch.supersededAt);
  if (patch.discardedAt !== undefined) addColumn('discarded_at', patch.discardedAt);
  if (patch.supersededByVersionId !== undefined) {
    addColumn('superseded_by_version_id', patch.supersededByVersionId);
  }
  if (patch.submittedStageRev !== undefined) {
    addColumn('submitted_stage_rev', patch.submittedStageRev);
  }
  values.push(id);
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `UPDATE teaching_package_versions
        SET ${sets.join(', ')}
      WHERE id = $${values.length}
      RETURNING ${VERSION_COLUMNS}`,
    values,
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

/** Point a draft/rejected version at a freshly completed Stage (regeneration relink). */
export async function relinkVersionStage(
  queryable: Queryable,
  id: string,
  relink: {
    stageId: string;
    attemptId: string | null;
    teachingModel: TeachingModelLineage;
    now: number;
  },
): Promise<TeachingPackageVersion | null> {
  const result = await queryable.query<RawTeachingPackageVersionRow>(
    `UPDATE teaching_package_versions
        SET current_stage_id = $2,
            current_attempt_id = $3,
            teaching_model_key = $4,
            teaching_model_version = $5,
            updated_at = $6
      WHERE id = $1
      RETURNING ${VERSION_COLUMNS}`,
    [
      id,
      relink.stageId,
      relink.attemptId,
      relink.teachingModel.key,
      relink.teachingModel.version,
      relink.now,
    ],
  );
  const row = result.rows[0];
  return row ? rowToVersion(row) : null;
}

/**
 * Mark a version row with the mode its current Stage was made in (Whiteboard Teaching
 * Mode plan v1.2 S1, WB-C01): `slide` or `whiteboard`, or NULL when the producing
 * attempt recorded none. Written by the generation binding, inside its transaction.
 * Version reads omit the field when the stored mark is NULL.
 */
export async function recordVersionTeachingMode(
  queryable: Queryable,
  versionId: string,
  mode: 'slide' | 'whiteboard' | null,
): Promise<void> {
  await queryable.query(`UPDATE teaching_package_versions SET teaching_mode = $2 WHERE id = $1`, [
    versionId,
    mode,
  ]);
}

interface RawReviewEventRow extends Record<string, unknown> {
  id: number | string;
  version_id: string;
  event_type: string;
  from_status: string | null;
  to_status: string;
  actor_ref: string;
  reason: string | null;
  comment: string | null;
  related_version_id: string | null;
  data: unknown;
  created_at: number | string;
}

const EVENT_COLUMNS = `id,
  version_id,
  event_type,
  from_status,
  to_status,
  actor_ref,
  reason,
  comment,
  related_version_id,
  data,
  created_at`;

function rowToEvent(row: RawReviewEventRow): ReviewEvent {
  return {
    id: Number(row.id),
    versionId: row.version_id,
    eventType: row.event_type as ReviewEventType,
    fromStatus: row.from_status as TeachingPackageStatus | null,
    toStatus: row.to_status as TeachingPackageStatus,
    actorRef: row.actor_ref,
    reason: row.reason,
    comment: row.comment,
    relatedVersionId: row.related_version_id,
    data: row.data && typeof row.data === 'object' ? (row.data as Record<string, unknown>) : null,
    createdAt: Number(row.created_at),
  };
}

export interface AppendReviewEventInput {
  versionId: string;
  eventType: ReviewEventType;
  fromStatus: TeachingPackageStatus | null;
  toStatus: TeachingPackageStatus;
  actorRef: string;
  reason?: string | null;
  comment?: string | null;
  relatedVersionId?: string | null;
  data?: Record<string, unknown> | null;
  createdAt: number;
}

export async function appendReviewEvent(
  queryable: Queryable,
  event: AppendReviewEventInput,
): Promise<ReviewEvent> {
  const inserted = await queryable.query<RawReviewEventRow>(
    `INSERT INTO teaching_package_review_events
       (version_id, event_type, from_status, to_status, actor_ref,
        reason, comment, related_version_id, data, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
     RETURNING ${EVENT_COLUMNS}`,
    [
      event.versionId,
      event.eventType,
      event.fromStatus,
      event.toStatus,
      event.actorRef,
      event.reason ?? null,
      event.comment ?? null,
      event.relatedVersionId ?? null,
      event.data ? JSON.stringify(event.data) : null,
      event.createdAt,
    ],
  );
  return rowToEvent(inserted.rows[0]);
}

export async function listReviewEvents(
  queryable: Queryable,
  versionId: string,
): Promise<ReviewEvent[]> {
  const result = await queryable.query<RawReviewEventRow>(
    `SELECT ${EVENT_COLUMNS}
       FROM teaching_package_review_events
      WHERE version_id = $1
      ORDER BY id ASC`,
    [versionId],
  );
  return result.rows.map(rowToEvent);
}

interface RawAttemptRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  learning_item_type: string;
  learning_item_id: string;
  version_id: string | null;
  kind: string;
  status: string;
  request_id: string | null;
  request_digest: string | null;
  teaching_skills_contract: string | null;
  skill_policy_digest: string | null;
  generation_runs: number | string;
  requested_by_actor_ref: string;
  teaching_model_key: string;
  teaching_model_version: string;
  input_snapshot: unknown;
  produced_stage_id: string | null;
  stage_id: string | null;
  displaced_at: number | string | null;
  stage_released_at: number | string | null;
  progress: unknown;
  error: string | null;
  error_code: string | null;
  error_retryable: boolean | null;
  created_at: number | string;
  started_at: number | string | null;
  completed_at: number | string | null;
}

const ATTEMPT_COLUMNS = `id,
  tenant_id,
  learning_item_type,
  learning_item_id,
  version_id,
  kind,
  status,
  request_id,
  request_digest,
  teaching_skills_contract,
  skill_policy_digest,
  generation_runs,
  requested_by_actor_ref,
  teaching_model_key,
  teaching_model_version,
  input_snapshot,
  produced_stage_id,
  stage_id,
  displaced_at,
  stage_released_at,
  progress,
  error,
  error_code,
  error_retryable,
  created_at,
  started_at,
  completed_at`;

function isStoredRouteTarget(value: unknown): value is GenerationRouteTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { model, thinking } = value as Record<string, unknown>;
  return (
    typeof model === 'string' && model !== '' && typeof thinking === 'string' && thinking !== ''
  );
}

/**
 * The generation route frozen on a stored snapshot (`input_snapshot.
 * generationRoute`, teaching-generation-model-admin-config-plan-2026-11-18
 * D-10), shape-checked on read: exactly `{ primary:{model,thinking},
 * fallback:{model,thinking}, settingKey }`. Absent → `null`. A malformed stored
 * value is treated as absent with a warning, never a crash: the later steps then
 * keep today's table. Catalogue membership is checked when it is resolved.
 */
export function storedGenerationRouteOf(
  raw: unknown,
  field: StoredRouteField = 'generationRoute',
): GenerationModelRoute | null {
  if (raw === undefined) return null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const { primary, fallback, settingKey } = raw as Record<string, unknown>;
    if (
      isStoredRouteTarget(primary) &&
      isStoredRouteTarget(fallback) &&
      typeof settingKey === 'string' &&
      settingKey !== ''
    ) {
      return {
        primary: { model: primary.model, thinking: primary.thinking },
        fallback: { model: fallback.model, thinking: fallback.thinking },
        settingKey,
      };
    }
  }
  log.warn(
    field === 'generationRoute'
      ? 'input_snapshot.generationRoute is malformed and is treated as absent (the code table applies)'
      : 'input_snapshot.planRoute is malformed and is treated as absent (planning follows the generation route)',
  );
  return null;
}

/**
 * The snapshot fields holding a frozen catalogue route: the generation route
 * (D-10) and the planning and review route (package-planner-issue-resolve-plan-
 * 2026-11-22 §3c).
 */
type StoredRouteField = 'generationRoute' | 'planRoute';

/** The snapshot with its frozen routes shape-checked (each dropped when malformed). */
function withStoredGenerationRoute(snapshot: GenerationInputSnapshot): GenerationInputSnapshot {
  let checked = snapshot;
  for (const field of ['generationRoute', 'planRoute'] as const) {
    if (!checked || typeof checked !== 'object' || !(field in checked)) continue;
    const { [field]: raw, ...rest } = checked;
    const route = storedGenerationRouteOf(raw, field);
    checked = (route ? { ...rest, [field]: route } : rest) as GenerationInputSnapshot;
  }
  return checked;
}

/**
 * The attempt record's snapshot WITHOUT the diagnosis-only
 * `outlineAnswerDiagnostics` (lesson 306, F-1): the raw model text stays on the
 * row for an operator and never travels in an attempt record (the aggregate
 * read and the generate replay return it to the backend). The plan review's
 * fixes (`planReview.fixes`, package-planner-issue-resolve-plan-2026-11-22 §3b)
 * travel without their values (`from`, the undo state with a whole removed
 * slide; `to`, a book-repair slide's new text): op, slide, field and reason only.
 */
function attemptSnapshotOf(raw: unknown): GenerationInputSnapshot {
  let snapshot = withStoredGenerationRoute(raw as GenerationInputSnapshot);
  if (snapshot && typeof snapshot === 'object' && Array.isArray(snapshot.planReview?.fixes)) {
    snapshot = {
      ...snapshot,
      planReview: {
        ...(snapshot.planReview.promptVersion
          ? { promptVersion: snapshot.planReview.promptVersion }
          : {}),
        fixes: snapshot.planReview.fixes.map(
          ({ from: _undoState, to: _newValue, ...visible }) => visible,
        ),
      },
    };
  }
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !('outlineAnswerDiagnostics' in snapshot || 'evaluationSpend' in snapshot)
  ) {
    return snapshot;
  }
  const {
    outlineAnswerDiagnostics: _diagnosisOnly,
    evaluationSpend: _internalBudget,
    ...record
  } = snapshot as GenerationInputSnapshot & { evaluationSpend?: unknown };
  return record as GenerationInputSnapshot;
}

function rowToAttempt(row: RawAttemptRow): GenerationAttempt {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    learningItem: {
      type: row.learning_item_type as LearningItemRef['type'],
      id: row.learning_item_id,
    },
    versionId: row.version_id,
    kind: row.kind as GenerationAttemptKind,
    status: row.status as GenerationAttemptStatus,
    requestId: row.request_id,
    requestDigest: row.request_digest,
    teachingSkillsContract: row.teaching_skills_contract,
    skillPolicyDigest: row.skill_policy_digest,
    generationRuns: Number(row.generation_runs ?? 0),
    requestedByActorRef: row.requested_by_actor_ref,
    teachingModel: { key: row.teaching_model_key, version: row.teaching_model_version },
    inputSnapshot: attemptSnapshotOf(row.input_snapshot),
    producedStageId: row.produced_stage_id,
    stageId: row.stage_id,
    displacedAt: row.displaced_at === null ? null : Number(row.displaced_at),
    stageReleasedAt: row.stage_released_at === null ? null : Number(row.stage_released_at),
    progress:
      row.progress && typeof row.progress === 'object'
        ? (row.progress as GenerationAttempt['progress'])
        : null,
    error: row.error,
    errorCode: row.error_code,
    errorRetryable: row.error_retryable === null ? null : row.error_retryable === true,
    createdAt: Number(row.created_at),
    startedAt: row.started_at === null ? null : Number(row.started_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
  };
}

/** Key names that may never appear in a persisted generationContext. */
const SECRET_CONTEXT_KEY = /key|token|secret|password/i;

/**
 * The snapshot persisted per attempt is the lightweight `GenerationInputSnapshot`
 * only. The transient execution input (`webSearchApiKey`, raw `pdfContent`,
 * secret-looking context keys) must never reach any column, so the insert
 * refuses it outright rather than silently persisting it.
 */
/**
 * Keys whose NAME marks a credential-bearing retrieval URL field, wherever
 * they appear (plan §4.4.7). A safe unrelated metadata field named `url`
 * (e.g. a documentation link) is NOT rejected — only the credential-bearing
 * names and URL values carrying signature query parameters are.
 */
const SIGNED_URL_FIELD_NAME = /^(signedUrl|presignedUrl|retrievalUrl|downloadUrl)$/i;
const CREDENTIAL_QUERY_PARAMS = [
  'x-amz-signature',
  'x-amz-credential',
  'signature',
  'sig',
  'token',
  'access_key',
];

function carriesCredentialQuery(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  for (const key of parsed.searchParams.keys()) {
    if (CREDENTIAL_QUERY_PARAMS.includes(key.toLowerCase())) return true;
  }
  return false;
}

/** Reject credential-bearing URL fields anywhere in a JSON-able value. */
function assertNoCredentialUrls(value: unknown, path: string): void {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) && carriesCredentialQuery(value)) {
      throw new Error(`input snapshot must not carry credential-bearing URLs (at ${path})`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoCredentialUrls(entry, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SIGNED_URL_FIELD_NAME.test(key)) {
        throw new Error(
          `input snapshot must not carry ${JSON.stringify(key)} (credential-bearing URL field, at ${path})`,
        );
      }
      assertNoCredentialUrls(entry, path === '' ? key : `${path}.${key}`);
    }
  }
}

function assertSnapshotPersistable(snapshot: GenerationInputSnapshot): void {
  const record = snapshot as unknown as Record<string, unknown>;
  if ('webSearchApiKey' in record) {
    throw new Error('input snapshot must not carry webSearchApiKey (execution-only)');
  }
  if ('pdfContent' in record) {
    throw new Error('input snapshot must not carry pdfContent (execution-only)');
  }
  if (
    record.contentResource &&
    typeof record.contentResource === 'object' &&
    'url' in (record.contentResource as Record<string, unknown>)
  ) {
    throw new Error('input snapshot must not carry contentResource.url (transient credential)');
  }
  if (
    record.normalizedContentResource &&
    typeof record.normalizedContentResource === 'object' &&
    'url' in (record.normalizedContentResource as Record<string, unknown>)
  ) {
    throw new Error(
      'input snapshot must not carry normalizedContentResource.url (transient credential)',
    );
  }
  assertNoCredentialUrls(record, '');
  if (record.generationContext && typeof record.generationContext === 'object') {
    for (const key of Object.keys(record.generationContext as Record<string, unknown>)) {
      if (SECRET_CONTEXT_KEY.test(key)) {
        throw new Error(
          `generation context key ${JSON.stringify(key)} looks like a secret and is not persistable`,
        );
      }
    }
  }
}

export interface InsertTeachingPackageAttemptInput {
  id: string;
  aggregate: TeachingPackageAggregateKey;
  versionId?: string | null;
  kind: GenerationAttemptKind;
  status: GenerationAttemptStatus;
  requestId?: string | null;
  /** Semantic digest of the Kafuo request; null for legacy body callers. */
  requestDigest?: string | null;
  /** Teaching Skills contract marker; null/omitted ⇒ the attempt is legacy (Module 2 W6). */
  teachingSkillsContract?: string | null;
  /** Skill Policy lineage digest — integrity evidence only (Module 2 W6). */
  skillPolicyDigest?: string | null;
  requestedByActorRef: string;
  teachingModel: TeachingModelLineage;
  inputSnapshot: GenerationInputSnapshot;
  now: number;
}

export async function insertAttempt(
  queryable: Queryable,
  input: InsertTeachingPackageAttemptInput,
): Promise<GenerationAttempt> {
  assertSnapshotPersistable(input.inputSnapshot);
  const inserted = await queryable.query<RawAttemptRow>(
    `INSERT INTO teaching_package_generation_attempts
       (id, tenant_id, learning_item_type, learning_item_id, version_id, kind, status,
        request_id, request_digest, teaching_skills_contract, skill_policy_digest,
        requested_by_actor_ref,
        teaching_model_key, teaching_model_version, input_snapshot, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16)
     RETURNING ${ATTEMPT_COLUMNS}`,
    [
      input.id,
      input.aggregate.tenantId,
      input.aggregate.learningItem.type,
      input.aggregate.learningItem.id,
      input.versionId ?? null,
      input.kind,
      input.status,
      input.requestId ?? null,
      input.requestDigest ?? null,
      input.teachingSkillsContract ?? null,
      input.skillPolicyDigest ?? null,
      input.requestedByActorRef,
      input.teachingModel.key,
      input.teachingModel.version,
      JSON.stringify(input.inputSnapshot),
      input.now,
    ],
  );
  return rowToAttempt(inserted.rows[0]);
}

export async function readAttempt(
  queryable: Queryable,
  id: string,
  scope: { tenantId: string },
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS}
       FROM teaching_package_generation_attempts
      WHERE id = $1 AND ${TENANT_SCOPE_PARAM}`,
    [id, scope.tenantId],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

export async function readAttemptForUpdate(
  queryable: Queryable,
  id: string,
  scope: { tenantId: string; runClaimId?: string | null },
): Promise<GenerationAttempt | null> {
  // Admin transitions lock by tenant. Workers must also match their own
  // claim (explicit null only matches an attempt with no claim).
  const worker = scope.runClaimId !== undefined;
  const result = await queryable.query<RawAttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS}
       FROM teaching_package_generation_attempts
      WHERE id = $1 AND ${TENANT_SCOPE_PARAM}
        ${worker ? 'AND run_claim_id IS NOT DISTINCT FROM $3::uuid' : ''}
      FOR UPDATE`,
    worker ? [id, scope.tenantId, scope.runClaimId] : [id, scope.tenantId],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

/**
 * By-id read WITHOUT a tenant filter, for the runner/completion transaction:
 * the attempt id is an internal handle and the aggregate scope (including the
 * tenant) is derived from the row itself. Service routes must use
 * {@link readAttempt} with a caller scope instead.
 */
export async function readAttemptById(
  queryable: Queryable,
  id: string,
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM teaching_package_generation_attempts WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

export async function readAttemptByRequestId(
  queryable: Queryable,
  aggregate: TeachingPackageAggregateKey,
  requestId: string,
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS}
       FROM teaching_package_generation_attempts
      WHERE ${ITEM_PARAMS} AND request_id = $4
      LIMIT 1`,
    [...itemValues(aggregate), requestId],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

/**
 * Reclaim attempts whose runner died in-process: both `queued` (the `after()`
 * never ran) and `running` rows older than `staleBefore` — measured from the
 * latest runner progress, claim, resume or creation — fail with
 * `ATTEMPT_RECLAIMED_STALE`. Returns the reclaimed rows so a caller can emit
 * the Phase 4 `generation_failed` event. `scope = null` reclaims across every
 * aggregate (the periodic sweep); a scoped call reclaims one aggregate under
 * its advisory lock. The execution input was never persisted, so a reclaimed
 * attempt remains terminal. A fresh whiteboard command may recover its validated parts.
 */
export async function reclaimStaleAttempts(
  queryable: Queryable,
  scope: TeachingPackageAggregateKey | null,
  staleBefore: number,
): Promise<GenerationAttempt[]> {
  const now = Date.now();
  const scoped = scope !== null;
  const result = await queryable.query<RawAttemptRow>(
    `UPDATE teaching_package_generation_attempts
        SET status = 'failed',
            error = 'stale',
            error_code = 'ATTEMPT_RECLAIMED_STALE',
            error_retryable = TRUE,
            completed_at = $1
      WHERE status IN ('queued', 'running')
        AND CASE WHEN status = 'running'
                 THEN GREATEST(last_progress_at, started_at, last_resumed_at, created_at)
                 ELSE COALESCE(last_resumed_at, created_at)
            END < $2
        ${scoped ? 'AND tenant_id = $3 AND learning_item_type = $4 AND learning_item_id = $5' : ''}
      RETURNING ${ATTEMPT_COLUMNS}`,
    scoped
      ? [now, staleBefore, scope.tenantId, scope.learningItem.type, scope.learningItem.id]
      : [now, staleBefore],
  );
  return result.rows.map(rowToAttempt);
}
// A paused (`awaiting_admin_correction`) attempt is outside the reclaim set by
// construction: it waits for a person, not for a runner, and survives restarts.

/** +1 on the full-classroom generation run counter (Layer B, plan §4.3.8). */
export async function incrementGenerationRuns(
  queryable: Queryable,
  attemptId: string,
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_generation_attempts
        SET generation_runs = generation_runs + 1
      WHERE id = $1`,
    [attemptId],
  );
}

export interface UpdateAttemptPatch {
  status?: GenerationAttemptStatus;
  progress?: GenerationAttempt['progress'];
  error?: string | null;
  errorCode?: string | null;
  errorRetryable?: boolean | null;
  startedAt?: number | null;
  completedAt?: number | null;
  versionId?: string | null;
}

/**
 * Atomically claim a queued attempt for execution: `queued → running`, once.
 *
 * The status predicate lives in the UPDATE rather than in a read-then-write,
 * so two runners racing the same attempt cannot both proceed — exactly one
 * row is returned, and every other caller gets `null`. A terminal attempt
 * (`succeeded`/`failed`) never matches, so a replayed request can never turn a
 * finished attempt back into a running one.
 *
 * `null` is an ANSWER, not an error: the attempt was already claimed, or it is
 * terminal. Nothing else is written — `completed_at`, the stage bindings and
 * the error columns are untouched by construction, which is what keeps a
 * replay from rewriting a finished attempt's outcome.
 *
 * Return the private token only to the winning invocation. Ordinary attempt
 * reads, API responses and webhook payloads never include the token.
 */
export async function claimQueuedAttemptForRun(
  queryable: Queryable,
  id: string,
  startedAt: number,
  options: { resume?: boolean; expectedRevision?: number } = {},
): Promise<(GenerationAttempt & { runClaimId: string; isolatedEvaluation: boolean }) | null> {
  // A late admission callback cannot claim an admin resume, and a late resume
  // cannot consume a different revision of the same attempt.
  const claimId = randomUUID();
  const claim = () =>
    queryable.query<RawAttemptRow>(
      `UPDATE teaching_package_generation_attempts
        SET status = 'running', started_at = $2, run_claim_id = $5
      WHERE id = $1 AND status = 'queued'
        AND CASE WHEN $3::boolean THEN EXISTS (
          SELECT 1 FROM teaching_package_generation_checkpoints
          WHERE attempt_id = $1 AND state = 'resumed'
            AND resumed_revision = $4::integer
        ) ELSE last_resumed_at IS NULL END
      RETURNING ${ATTEMPT_COLUMNS}`,
      [id, startedAt, options.resume === true, options.expectedRevision ?? null, claimId],
    );
  const result = await claim().catch(async (error: unknown) => {
    // The connection can fail on either side of the commit. Repeat the same
    // queued-only CAS once: it either wins or waits for the first writer.
    // If we missed the response to a successful claim, only this invocation's
    // private token can establish ownership. Another callback can have the
    // same attempt, revision and start time, but a different token.
    const retry = await claim().catch(() => null);
    if (retry?.rows.length) return retry;
    const confirm = () =>
      queryable.query<RawAttemptRow>(
        `SELECT ${ATTEMPT_COLUMNS} FROM teaching_package_generation_attempts
        WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND run_claim_id = $2))
        FOR UPDATE`,
        [id, claimId],
      );
    const confirmed = await confirm().catch(confirm);
    if (confirmed.rows[0]?.status === 'queued') {
      // Two failed writes left a replayable queue entry. A successful
      // no-op instead means the queued revision belongs to a later resume.
      if (!retry) throw error;
      return retry;
    }
    return confirmed;
  });
  const row = result.rows[0];
  if (!row) return null;
  // Only the worker needs to distinguish a previously pinned evaluation.
  // The claim already returned the snapshot, so this requires no extra SQL.
  return {
    ...rowToAttempt(row),
    runClaimId: claimId,
    isolatedEvaluation:
      !!row.input_snapshot && Object.hasOwn(row.input_snapshot, 'evaluationSpend'),
  };
}

/** Only real progress renews a run. A dead runner must still expire. */
export async function recordRunningProgress(
  queryable: Queryable,
  id: string,
  progress: object,
  runClaimId: string,
): Promise<boolean> {
  const result = await queryable.query(
    `UPDATE teaching_package_generation_attempts
        SET progress = $2::jsonb, last_progress_at = $3
      WHERE id = $1 AND status = 'running' AND run_claim_id = $4
      RETURNING id`,
    [id, JSON.stringify(progress), Date.now(), runClaimId],
  );
  return result.rows.length > 0;
}

export async function updateAttempt(
  queryable: Queryable,
  id: string,
  patch: UpdateAttemptPatch,
  runClaimId?: string,
): Promise<GenerationAttempt | null> {
  if ('producedStageId' in (patch as Record<string, unknown>)) {
    throw new Error('producedStageId is immutable once set; use markAttemptSucceeded');
  }
  const sets: string[] = [];
  const values: unknown[] = [];
  const addColumn = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };
  if (patch.status !== undefined) addColumn('status', patch.status);
  if (patch.progress !== undefined) {
    addColumn('progress', patch.progress === null ? null : JSON.stringify(patch.progress));
  }
  if (patch.error !== undefined) addColumn('error', patch.error);
  if (patch.errorCode !== undefined) addColumn('error_code', patch.errorCode);
  if (patch.errorRetryable !== undefined) addColumn('error_retryable', patch.errorRetryable);
  if (patch.startedAt !== undefined) addColumn('started_at', patch.startedAt);
  if (patch.completedAt !== undefined) addColumn('completed_at', patch.completedAt);
  if (patch.versionId !== undefined) addColumn('version_id', patch.versionId);
  if (sets.length === 0) {
    const untouched = await readAttemptById(queryable, id);
    if (!untouched) return null;
    return untouched;
  }
  const idParam = values.push(id);
  // An unclaimed caller may fail an original admission, never a queued
  // resume. Requeue clears the previous claim before a new worker starts.
  const guard =
    runClaimId !== undefined
      ? `AND status = 'running' AND run_claim_id = $${values.push(runClaimId)}`
      : patch.status === 'failed'
        ? "AND status IN ('queued', 'running') AND run_claim_id IS NULL AND last_resumed_at IS NULL"
        : '';
  const result = await queryable.query<RawAttemptRow>(
    `UPDATE teaching_package_generation_attempts
        SET ${sets.join(', ')}
      WHERE id = $${idParam} ${guard}
      RETURNING ${ATTEMPT_COLUMNS}`,
    values,
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

/**
 * Record a successful completion: `produced_stage_id` (immutable lineage) and
 * `stage_id` (live reference) are set to the same generated Stage id together
 * with `status='succeeded'` and `completed_at`. `produced_stage_id` keeps its
 * existing value if one is already present — it is written exactly once.
 */
export async function markAttemptSucceeded(
  queryable: Queryable,
  id: string,
  success: { stageId: string; versionId: string; now: number; runClaimId?: string },
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `UPDATE teaching_package_generation_attempts
        SET status = 'succeeded',
            completed_at = $2,
            version_id = $3,
            produced_stage_id = COALESCE(produced_stage_id, $4),
            stage_id = $4
      WHERE id = $1 AND status = 'running' AND run_claim_id IS NOT DISTINCT FROM $5::uuid
      RETURNING ${ATTEMPT_COLUMNS}`,
    [id, success.now, success.versionId, success.stageId, success.runClaimId ?? null],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

/** Mark the attempt whose Stage stopped being the version's current Stage. */
export async function markAttemptDisplaced(
  queryable: Queryable,
  attemptId: string,
  now: number,
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_generation_attempts
        SET displaced_at = $2
      WHERE id = $1 AND displaced_at IS NULL`,
    [attemptId, now],
  );
}

/**
 * Release a displaced Stage for the future retention policy: the guard stops
 * protecting the Stage once `stage_released_at` is set.
 */
export async function releaseDisplacedStage(
  queryable: Queryable,
  attemptId: string,
  now: number,
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_generation_attempts
        SET stage_released_at = $2
      WHERE id = $1 AND stage_released_at IS NULL`,
    [attemptId, now],
  );
}

/**
 * Release EVERY attempt row that still retains `stageId`, so the stage guard's
 * retained-displaced protection stops applying to it.
 *
 * Keyed by Stage rather than by attempt id on purpose: a Stage can be retained
 * by more than one attempt row (a reclaimed runner's orphan alongside the
 * version's own producing attempt), and the guard's retention read
 * (`stage_id = $1 AND stage_released_at IS NULL`) refuses while ANY of them
 * still retains it. Releasing one row would leave the Stage protected by the
 * others. The rows themselves are kept — lineage and audit metadata survive;
 * only the retention claim is lifted.
 */
export async function releaseStageRetention(
  queryable: Queryable,
  stageId: string,
  now: number,
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_generation_attempts
        SET stage_released_at = $2
      WHERE stage_id = $1 AND stage_released_at IS NULL`,
    [stageId, now],
  );
}

export interface StageReferences {
  /** Versions referencing the Stage as `current_stage_id`, with their statuses. */
  versions: Array<{ id: string; status: TeachingPackageStatus }>;
  /** True iff an attempt row retains this Stage (`stage_id` set, not released). */
  retainedDisplaced: boolean;
}

export interface ComparisonCandidate {
  teachingMode: NonNullable<TeachingPackageVersion['teachingMode']>;
  versionId: string;
  versionNumber: number;
  stageId: string;
  revision: number;
}

/** Snapshot rows verified against their exact version and aggregate. */
export async function readComparisonCandidates(
  queryable: Queryable,
  { tenantId, learningItem }: TeachingPackageAggregateKey,
): Promise<ComparisonCandidate[]> {
  const { rows } = await queryable.query<{
    teaching_mode: ComparisonCandidate['teachingMode'];
    version_id: string;
    version_number: number;
    stage_id: string;
    revision: number | string;
  }>(
    `SELECT c.teaching_mode, c.version_id, v.version AS version_number, c.stage_id, c.revision
       FROM teaching_package_comparison_candidates c
       JOIN teaching_package_versions v
         ON v.id = c.version_id AND v.tenant_id = c.tenant_id
        AND v.learning_item_type = c.learning_item_type AND v.learning_item_id = c.learning_item_id
      WHERE c.tenant_id = $1 AND c.learning_item_type = $2 AND c.learning_item_id = $3
      ORDER BY c.teaching_mode`,
    [tenantId, learningItem.type, learningItem.id],
  );
  return rows.map((row) => ({
    teachingMode: row.teaching_mode,
    versionId: row.version_id,
    versionNumber: row.version_number,
    stageId: row.stage_id,
    revision: Number(row.revision),
  }));
}

/** Called with the aggregate and candidate Stage locked by generation completion. */
export async function recordComparisonCandidate(
  queryable: Queryable,
  version: TeachingPackageVersion,
  candidate: Pick<ComparisonCandidate, 'teachingMode' | 'stageId' | 'revision'>,
): Promise<void> {
  await queryable.query(
    `INSERT INTO teaching_package_comparison_candidates
       (tenant_id, learning_item_type, learning_item_id, teaching_mode, version_id, stage_id, revision)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, learning_item_type, learning_item_id, teaching_mode)
     DO UPDATE SET version_id = EXCLUDED.version_id, stage_id = EXCLUDED.stage_id,
                   revision = EXCLUDED.revision`,
    [
      version.tenantId,
      version.learningItem.type,
      version.learningItem.id,
      candidate.teachingMode,
      version.id,
      candidate.stageId,
      candidate.revision,
    ],
  );
}

export async function stageIsArchivedComparisonCandidate(
  queryable: Queryable,
  stageId: string,
): Promise<boolean> {
  const { rows } = await queryable.query<{ archived: boolean }>(
    `SELECT EXISTS(
       SELECT 1
         FROM teaching_package_comparison_candidates c
         JOIN teaching_package_versions v ON v.id = c.version_id
        WHERE c.stage_id = $1 AND v.current_stage_id <> c.stage_id
     ) AS archived`,
    [stageId],
  );
  return rows[0]?.archived === true;
}

/**
 * The stage guard's read: versions are taken `FOR SHARE` so a write waits for
 * an in-flight lifecycle transaction on the same version to commit and then
 * sees the committed status (lock order stays `stage_meta → versions`; this
 * helper never takes the advisory lock and never locks `stage_meta` itself).
 */
export async function readStageReferences(
  queryable: Queryable,
  stageId: string,
): Promise<StageReferences> {
  const versions = await queryable.query<{ id: string; status: string }>(
    `SELECT id, status
       FROM teaching_package_versions
      WHERE current_stage_id = $1
      ORDER BY id
      FOR SHARE`,
    [stageId],
  );
  const retained = await queryable.query<{ retained: boolean }>(
    `SELECT EXISTS(
       SELECT 1
         FROM teaching_package_generation_attempts
        WHERE stage_id = $1 AND stage_released_at IS NULL
     ) AS retained`,
    [stageId],
  );
  return {
    versions: versions.rows.map((row) => ({
      id: row.id,
      status: row.status as TeachingPackageStatus,
    })),
    retainedDisplaced: retained.rows[0]?.retained === true,
  };
}

// ---------------------------------------------------------------------------
// Webhook delivery rows (plan §4.4.1).
// ---------------------------------------------------------------------------

export interface WebhookDeliveryRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  learning_item_type: string;
  learning_item_id: string;
  sequence: number | string;
  event_type: string;
  occurred_at: number | string;
  payload: unknown;
  status: string;
  attempts: number | string;
  next_attempt_at: number | string;
  claimed_by: string | null;
  claimed_until: number | string | null;
  last_status: number | null;
  last_error: string | null;
  first_attempt_at: number | string | null;
  last_attempt_at: number | string | null;
  delivered_at: number | string | null;
  terminal_failed_at: number | string | null;
}

const WEBHOOK_COLUMNS = `id,
  tenant_id,
  learning_item_type,
  learning_item_id,
  sequence,
  event_type,
  occurred_at,
  payload,
  status,
  attempts,
  next_attempt_at,
  claimed_by,
  claimed_until,
  last_status,
  last_error,
  first_attempt_at,
  last_attempt_at,
  delivered_at,
  terminal_failed_at`;

export interface InsertWebhookDeliveryInput {
  id: string;
  aggregate: TeachingPackageAggregateKey;
  sequence: number;
  eventType: string;
  occurredAt: number;
  payload: Record<string, unknown>;
  now: number;
}

export async function insertWebhookDelivery(
  queryable: Queryable,
  input: InsertWebhookDeliveryInput,
): Promise<WebhookDeliveryRow> {
  const inserted = await queryable.query<WebhookDeliveryRow>(
    `INSERT INTO teaching_package_webhook_deliveries
       (id, tenant_id, learning_item_type, learning_item_id, sequence,
        event_type, occurred_at, payload, status, attempts, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'pending', 0, $7)
     RETURNING ${WEBHOOK_COLUMNS}`,
    [
      input.id,
      input.aggregate.tenantId,
      input.aggregate.learningItem.type,
      input.aggregate.learningItem.id,
      input.sequence,
      input.eventType,
      input.occurredAt,
      JSON.stringify(input.payload),
    ],
  );
  return inserted.rows[0]!;
}

/** Highest allocated sequence for the aggregate (0 when none). */
export async function readLatestWebhookSequence(
  queryable: Queryable,
  aggregate: TeachingPackageAggregateKey,
): Promise<number> {
  const result = await queryable.query<{ latest: number | string | null }>(
    `SELECT MAX(sequence) AS latest
       FROM teaching_package_webhook_deliveries
      WHERE tenant_id = $1 AND learning_item_type = $2 AND learning_item_id = $3`,
    itemValues(aggregate),
  );
  return Number(result.rows[0]?.latest ?? 0);
}

/**
 * Claim due rows under a lease. Ordering per aggregate is preserved by the
 * NOT EXISTS guard: an event is claimable only when no older pending row for
 * the same aggregate exists, so later events can never overtake older ones.
 */
export async function claimPendingWebhookDeliveries(
  queryable: Queryable,
  options: { workerId: string; batch: number; leaseUntil: number; now: number },
): Promise<WebhookDeliveryRow[]> {
  const claimed = await queryable.query<WebhookDeliveryRow>(
    `UPDATE teaching_package_webhook_deliveries AS d
        SET claimed_by = $1, claimed_until = $2
      WHERE d.id IN (
        SELECT candidate.id
          FROM teaching_package_webhook_deliveries AS candidate
         WHERE candidate.status = 'pending'
           AND candidate.next_attempt_at <= $3
           AND (candidate.claimed_until IS NULL OR candidate.claimed_until < $3)
           AND NOT EXISTS (
             SELECT 1
               FROM teaching_package_webhook_deliveries AS older
              WHERE older.tenant_id = candidate.tenant_id
                AND older.learning_item_type = candidate.learning_item_type
                AND older.learning_item_id = candidate.learning_item_id
                AND older.sequence < candidate.sequence
                AND older.status = 'pending'
           )
         ORDER BY candidate.tenant_id, candidate.learning_item_type, candidate.learning_item_id, candidate.sequence
         LIMIT $4
         FOR UPDATE SKIP LOCKED
      )
      RETURNING ${WEBHOOK_COLUMNS}`,
    [options.workerId, options.leaseUntil, options.now, options.batch],
  );
  return claimed.rows;
}

export async function markWebhookDelivered(
  queryable: Queryable,
  id: string,
  now: number,
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_webhook_deliveries
        SET status = 'delivered',
            attempts = attempts + 1,
            last_attempt_at = $2,
            delivered_at = $2,
            claimed_by = NULL,
            claimed_until = NULL
      WHERE id = $1`,
    [id, now],
  );
}

export async function markWebhookRetry(
  queryable: Queryable,
  id: string,
  options: {
    nextAttemptAt: number;
    lastStatus: number | null;
    lastError: string | null;
    now: number;
  },
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_webhook_deliveries
        SET attempts = attempts + 1,
            next_attempt_at = $2,
            last_status = $3,
            last_error = $4,
            last_attempt_at = $5,
            claimed_by = NULL,
            claimed_until = NULL
      WHERE id = $1`,
    [id, options.nextAttemptAt, options.lastStatus, options.lastError, options.now],
  );
}

export async function markWebhookTerminalFailed(
  queryable: Queryable,
  id: string,
  options: { lastStatus: number | null; lastError: string | null; now: number },
): Promise<void> {
  await queryable.query(
    `UPDATE teaching_package_webhook_deliveries
        SET status = 'terminal_failed',
            attempts = attempts + 1,
            last_status = $2,
            last_error = $3,
            last_attempt_at = $4,
            terminal_failed_at = $4,
            claimed_by = NULL,
            claimed_until = NULL
      WHERE id = $1`,
    [id, options.lastStatus, options.lastError, options.now],
  );
}

/**
 * Grant tenant validation (plan §4.4.5): the Stage must belong to the grant's
 * tenant through either a version's `current_stage_id` or an attempt row
 * retaining the Stage under that tenant.
 */
export async function stageBelongsToTenant(
  queryable: Queryable,
  stageId: string,
  tenantId: string,
): Promise<boolean> {
  const result = await queryable.query<{ ok: boolean }>(
    `SELECT (
       EXISTS(
         SELECT 1 FROM teaching_package_versions
          WHERE tenant_id = $2 AND current_stage_id = $1
       ) OR EXISTS(
         SELECT 1 FROM teaching_package_generation_attempts
          WHERE tenant_id = $2 AND stage_id = $1 AND stage_released_at IS NULL
       )
     ) AS ok`,
    [stageId, tenantId],
  );
  return result.rows[0]?.ok === true;
}

/**
 * Same-lesson Stage (Roles Module phase 1, D-O1-6, owner 19 Oct 2026): whether
 * `stageId` belongs to the same tenant AND the same learning item as the
 * grant's version `versionId`, through any version's `current_stage_id` or an
 * attempt row retaining the Stage (the rule of {@link stageBelongsToTenant},
 * narrowed to one learning item). A successor Stage copies its scenes as they
 * are, so its inherited media still names an earlier Stage of the same lesson.
 */
export async function stageBelongsToVersionLesson(
  queryable: Queryable,
  stageId: string,
  versionId: string,
  tenantId: string,
): Promise<boolean> {
  const result = await queryable.query<{ ok: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM teaching_package_versions g
        WHERE g.id = $2 AND g.tenant_id = $3
          AND (
            EXISTS(
              SELECT 1 FROM teaching_package_versions v
               WHERE v.tenant_id = g.tenant_id
                 AND v.learning_item_type = g.learning_item_type
                 AND v.learning_item_id = g.learning_item_id
                 AND v.current_stage_id = $1
            ) OR EXISTS(
              SELECT 1 FROM teaching_package_generation_attempts a
               WHERE a.tenant_id = g.tenant_id
                 AND a.learning_item_type = g.learning_item_type
                 AND a.learning_item_id = g.learning_item_id
                 AND a.stage_id = $1 AND a.stage_released_at IS NULL
            )
          )
     ) AS ok`,
    [stageId, versionId, tenantId],
  );
  return result.rows[0]?.ok === true;
}

// ---------------------------------------------------------------------------
// Durable lesson source context (Kafuo question-flow closure, B1.2)
// ---------------------------------------------------------------------------

const DEFAULT_SOURCE_CONTEXT_MAX_CHARS = 400_000;

export function sourceContextMaxChars(): number {
  const raw = Number(process.env.TEACHING_PACKAGE_SOURCE_CONTEXT_MAX_CHARS);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_SOURCE_CONTEXT_MAX_CHARS;
}

export interface SourceContextInput {
  tenantId: string;
  attemptId: string;
  contentResourceId: string;
  measuredSha256: string;
  text: string;
  sourceKind?: 'pdf_fallback' | 'kafuo_normalized';
  normalizedPackageId?: string;
  normalizedSchemaVersion?: string;
  contentRevisionId?: string;
  parseRunId?: string;
  structureProfile?: { id: string; versionId: string };
}

/** Idempotent per attempt: a re-run of Layer A for the same attempt keeps one row. */
export async function upsertSourceContext(
  queryable: Queryable,
  input: SourceContextInput,
): Promise<void> {
  const max = sourceContextMaxChars();
  const truncated = input.text.length > max;
  const text = truncated ? input.text.slice(0, max) : input.text;
  await queryable.query(
    `INSERT INTO teaching_package_source_contexts
       (attempt_id, tenant_id, content_resource_id, measured_sha256, text,
        text_length, truncated, created_at, source_kind, normalized_package_id,
        normalized_schema_version, content_revision_id, parse_run_id,
        structure_profile_id, structure_profile_version_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (attempt_id) DO UPDATE SET
       content_resource_id = EXCLUDED.content_resource_id,
       measured_sha256 = EXCLUDED.measured_sha256,
       text = EXCLUDED.text,
       text_length = EXCLUDED.text_length,
       truncated = EXCLUDED.truncated
       , source_kind = EXCLUDED.source_kind
       , normalized_package_id = EXCLUDED.normalized_package_id
       , normalized_schema_version = EXCLUDED.normalized_schema_version
       , content_revision_id = EXCLUDED.content_revision_id
       , parse_run_id = EXCLUDED.parse_run_id
       , structure_profile_id = EXCLUDED.structure_profile_id
       , structure_profile_version_id = EXCLUDED.structure_profile_version_id
     WHERE teaching_package_source_contexts.tenant_id = EXCLUDED.tenant_id`,
    [
      input.attemptId,
      input.tenantId,
      input.contentResourceId,
      input.measuredSha256,
      text,
      input.text.length,
      truncated,
      Date.now(),
      input.sourceKind ?? 'pdf_fallback',
      input.normalizedPackageId ?? null,
      input.normalizedSchemaVersion ?? null,
      input.contentRevisionId ?? null,
      input.parseRunId ?? null,
      input.structureProfile?.id ?? null,
      input.structureProfile?.versionId ?? null,
    ],
  );
}

export interface RetainedVersionContext {
  /** The generated attempt whose context the version's current Stage descends from. */
  attemptId: string;
  inputSnapshot: GenerationInputSnapshot;
  sourceText: string | null;
  sourceTruncated: boolean;
}

/**
 * The retained generation context for a version: its `current_attempt_id`, or —
 * for a successor clone that has no attempt of its own — the nearest
 * predecessor's generated attempt (the `readFlowForVersion` walk, tenant-scoped
 * at every hop). `sourceText` is `null` when the attempt predates source-context
 * retention.
 */
export async function readRetainedVersionContext(
  queryable: Queryable,
  versionId: string,
  scope: { tenantId: string },
): Promise<RetainedVersionContext | null> {
  const visited = new Set<string>();
  let currentId: string | null = versionId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const versionResult: { rows: Array<Record<string, unknown>> } = await queryable.query(
      `SELECT current_attempt_id, predecessor_version_id
         FROM teaching_package_versions
        WHERE id = $1 AND ${TENANT_SCOPE_PARAM}`,
      [currentId, scope.tenantId],
    );
    const row = versionResult.rows[0] as
      | { current_attempt_id: string | null; predecessor_version_id: string | null }
      | undefined;
    if (!row) return null;
    if (row.current_attempt_id) {
      const attempt = await queryable.query<Record<string, unknown>>(
        `SELECT a.id, a.input_snapshot - 'evaluationSpend' AS input_snapshot,
                c.text AS source_text, c.truncated AS source_truncated
           FROM teaching_package_generation_attempts a
           LEFT JOIN teaching_package_source_contexts c
             ON c.attempt_id = a.id AND c.tenant_id = a.tenant_id
          WHERE a.id = $1 AND a.tenant_id = $2`,
        [row.current_attempt_id, scope.tenantId],
      );
      const hit = attempt.rows[0];
      if (!hit) return null;
      return {
        attemptId: String(hit.id),
        // The frozen generation route is shape-checked here too: slide
        // regeneration, slide insertion and package questions read it (D-6).
        inputSnapshot: withStoredGenerationRoute(hit.input_snapshot as GenerationInputSnapshot),
        sourceText: typeof hit.source_text === 'string' ? hit.source_text : null,
        sourceTruncated: hit.source_truncated === true,
      };
    }
    currentId = row.predecessor_version_id;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Content Unit retention and lineage (Kafuo R1 plan §5.1, §8.3)
// ---------------------------------------------------------------------------

export interface ContentUnitInput {
  unitId: string;
  orderIndex: number;
  role: string;
  subtype?: string | null;
  title?: string | null;
  normalizedText: string;
  contentRevisionId?: string | null;
  approvedSnapshotId?: string | null;
}

export interface ContentUnitRow {
  attemptId: string;
  tenantId: string;
  unitId: string;
  orderIndex: number;
  role: string;
  subtype: string | null;
  title: string | null;
  normalizedText: string;
  textLength: number;
  contentRevisionId: string | null;
  approvedSnapshotId: string | null;
  createdAt: number;
}

/**
 * Retain the manifest's Content Units for one attempt. Idempotent per
 * `(attempt_id, unit_id)`: a re-run of Layer A for the same attempt rewrites
 * the same rows. Rows belonging to a different tenant are never overwritten
 * (the `WHERE` on the conflict path mirrors `upsertSourceContext`).
 */
export async function upsertContentUnits(
  queryable: Queryable,
  input: { tenantId: string; attemptId: string; units: ContentUnitInput[] },
): Promise<void> {
  const now = Date.now();
  for (const unit of input.units) {
    await queryable.query(
      `INSERT INTO teaching_package_content_units
         (attempt_id, tenant_id, unit_id, order_index, role, subtype, title,
          normalized_text, text_length, content_revision_id, approved_snapshot_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (attempt_id, unit_id) DO UPDATE SET
         order_index = EXCLUDED.order_index,
         role = EXCLUDED.role,
         subtype = EXCLUDED.subtype,
         title = EXCLUDED.title,
         normalized_text = EXCLUDED.normalized_text,
         text_length = EXCLUDED.text_length,
         content_revision_id = EXCLUDED.content_revision_id,
         approved_snapshot_id = EXCLUDED.approved_snapshot_id
       WHERE teaching_package_content_units.tenant_id = EXCLUDED.tenant_id`,
      [
        input.attemptId,
        input.tenantId,
        unit.unitId,
        unit.orderIndex,
        unit.role,
        unit.subtype ?? null,
        unit.title ?? null,
        unit.normalizedText,
        unit.normalizedText.length,
        unit.contentRevisionId ?? null,
        unit.approvedSnapshotId ?? null,
        now,
      ],
    );
  }
}

function rowToContentUnit(row: Record<string, unknown>): ContentUnitRow {
  return {
    attemptId: String(row.attempt_id),
    tenantId: String(row.tenant_id),
    unitId: String(row.unit_id),
    orderIndex: Number(row.order_index),
    role: String(row.role),
    subtype: typeof row.subtype === 'string' ? row.subtype : null,
    title: typeof row.title === 'string' ? row.title : null,
    normalizedText: String(row.normalized_text),
    textLength: Number(row.text_length),
    contentRevisionId: typeof row.content_revision_id === 'string' ? row.content_revision_id : null,
    approvedSnapshotId:
      typeof row.approved_snapshot_id === 'string' ? row.approved_snapshot_id : null,
    createdAt: Number(row.created_at),
  };
}

/** All retained units of one attempt, in manifest order (tenant-scoped). */
export async function readContentUnitsForAttempt(
  queryable: Queryable,
  attemptId: string,
  scope: { tenantId: string },
): Promise<ContentUnitRow[]> {
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT * FROM teaching_package_content_units
      WHERE attempt_id = $1 AND ${TENANT_SCOPE_PARAM}
      ORDER BY order_index ASC`,
    [attemptId, scope.tenantId],
  );
  return result.rows.map(rowToContentUnit);
}

export type ContentUnitLineageStatus =
  | 'own_attempt'
  | 'predecessor_attempt'
  | 'partial'
  | 'unavailable';

export interface ContentUnitsForVersion {
  /**
   * `own_attempt`: the version's own `current_attempt_id` holds every cited
   * unit; `predecessor_attempt`: an ancestor's attempt does (an edit-only
   * successor); `partial`: the resolved attempt holds some cited ids but not
   * all; `unavailable`: no reachable attempt with retained units
   * (pdf_fallback, pre-retention, unknown version, tenant mismatch, or none
   * of the cited ids resolve).
   */
  lineageStatus: ContentUnitLineageStatus;
  /** The attempt whose units were read, or null when unavailable. */
  resolvedAttemptId: string | null;
  /** The cited units that resolved, in manifest order. */
  units: ContentUnitRow[];
}

/**
 * Resolve a Scene's cited Content Units for the version a learner grant PINS
 * (plan §8.3, F7). The walk is exactly `readRetainedVersionContext`'s: start
 * at `versionId`; a version with `current_attempt_id` resolves to that
 * attempt, otherwise follow `predecessor_version_id`; every hop is
 * tenant-scoped and cycle-guarded. The resolved attempt must be a
 * `kafuo_normalized` source with retained rows — a `pdf_fallback` attempt
 * has no units and is `unavailable`, never "the nearest one that has some".
 *
 * Which lifecycle case produced the version does not matter here: a
 * regeneration (`current_attempt_id = attempt.id`) resolves to its own
 * attempt; a review-edit successor (`currentAttemptId: null`, scenes cloned
 * with their ids) resolves through its predecessor; a pinned superseded
 * version resolves through ITS chain even when a newer approved version
 * cites different units.
 */
export async function readContentUnitsForVersion(
  queryable: Queryable,
  versionId: string,
  unitIds: readonly string[],
  scope: { tenantId: string },
): Promise<ContentUnitsForVersion> {
  const unavailable: ContentUnitsForVersion = {
    lineageStatus: 'unavailable',
    resolvedAttemptId: null,
    units: [],
  };
  const visited = new Set<string>();
  let currentId: string | null = versionId;
  let hops = 0;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const versionResult: { rows: Array<Record<string, unknown>> } = await queryable.query(
      `SELECT current_attempt_id, predecessor_version_id
         FROM teaching_package_versions
        WHERE id = $1 AND ${TENANT_SCOPE_PARAM}`,
      [currentId, scope.tenantId],
    );
    const row = versionResult.rows[0] as
      | { current_attempt_id: string | null; predecessor_version_id: string | null }
      | undefined;
    if (!row) return unavailable;
    if (row.current_attempt_id) {
      const attempt = await queryable.query<{ id: string; source_kind: string | null }>(
        `SELECT a.id, c.source_kind
           FROM teaching_package_generation_attempts a
           LEFT JOIN teaching_package_source_contexts c
             ON c.attempt_id = a.id AND c.tenant_id = a.tenant_id
          WHERE a.id = $1 AND a.tenant_id = $2`,
        [row.current_attempt_id, scope.tenantId],
      );
      const hit = attempt.rows[0];
      if (!hit || hit.source_kind !== 'kafuo_normalized') return unavailable;
      const retained = await readContentUnitsForAttempt(queryable, hit.id, scope);
      if (retained.length === 0) return unavailable;
      const cited = new Set(unitIds);
      const units = retained.filter((unit) => cited.has(unit.unitId));
      if (units.length === 0) return { ...unavailable, resolvedAttemptId: hit.id };
      const resolvedIds = new Set(units.map((unit) => unit.unitId));
      const missing = unitIds.some((id) => !resolvedIds.has(id));
      return {
        lineageStatus: missing ? 'partial' : hops === 0 ? 'own_attempt' : 'predecessor_attempt',
        resolvedAttemptId: hit.id,
        units,
      };
    }
    currentId = row.predecessor_version_id;
    hops += 1;
  }
  return unavailable;
}

export interface AllContentUnitsForVersion {
  /** `own_attempt` / `predecessor_attempt` as above; `unavailable` when no attempt holds units. */
  lineageStatus: Exclude<ContentUnitLineageStatus, 'partial'>;
  resolvedAttemptId: string | null;
  /** Every retained unit of the resolved attempt, in manifest order. */
  units: ContentUnitRow[];
}

/**
 * EVERY retained unit of the attempt a version resolves to (reviewer-
 * generated-slide plan §8.1). The walk mirrors {@link readContentUnitsForVersion}
 * exactly — tenant-scoped, cycle-guarded, stopping at the FIRST version with a
 * producing attempt, which must be `kafuo_normalized` with retained rows, else
 * `unavailable`; it never falls through to an older attempt. That reader is
 * unchanged.
 */
export async function readAllContentUnitsForVersion(
  queryable: Queryable,
  versionId: string,
  scope: { tenantId: string },
): Promise<AllContentUnitsForVersion> {
  const unavailable: AllContentUnitsForVersion = {
    lineageStatus: 'unavailable',
    resolvedAttemptId: null,
    units: [],
  };
  const visited = new Set<string>();
  let currentId: string | null = versionId;
  let hops = 0;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const versionResult: { rows: Array<Record<string, unknown>> } = await queryable.query(
      `SELECT current_attempt_id, predecessor_version_id
         FROM teaching_package_versions
        WHERE id = $1 AND ${TENANT_SCOPE_PARAM}`,
      [currentId, scope.tenantId],
    );
    const row = versionResult.rows[0] as
      | { current_attempt_id: string | null; predecessor_version_id: string | null }
      | undefined;
    if (!row) return unavailable;
    if (row.current_attempt_id) {
      const attempt = await queryable.query<{ id: string; source_kind: string | null }>(
        `SELECT a.id, c.source_kind
           FROM teaching_package_generation_attempts a
           LEFT JOIN teaching_package_source_contexts c
             ON c.attempt_id = a.id AND c.tenant_id = a.tenant_id
          WHERE a.id = $1 AND a.tenant_id = $2`,
        [row.current_attempt_id, scope.tenantId],
      );
      const hit = attempt.rows[0];
      if (!hit || hit.source_kind !== 'kafuo_normalized') return unavailable;
      const units = await readContentUnitsForAttempt(queryable, hit.id, scope);
      if (units.length === 0) return unavailable;
      return {
        lineageStatus: hops === 0 ? 'own_attempt' : 'predecessor_attempt',
        resolvedAttemptId: hit.id,
        units,
      };
    }
    currentId = row.predecessor_version_id;
    hops += 1;
  }
  return unavailable;
}

/**
 * Reject anything a checkpoint must never hold: credential-bearing retrieval
 * URLs (the same rule as the attempt snapshot) and inline `data:` payloads —
 * a checkpoint carries references and metadata, never source bytes.
 */
export function assertCheckpointPersistable(value: unknown, path = 'checkpoint'): void {
  assertNoCredentialUrls(value, path);
  const visit = (entry: unknown, at: string): void => {
    if (typeof entry === 'string') {
      if (/^data:/i.test(entry)) {
        throw new Error(`a generation checkpoint must not carry inline data (at ${at})`);
      }
      return;
    }
    if (Array.isArray(entry)) {
      entry.forEach((item, index) => visit(item, `${at}[${index}]`));
      return;
    }
    if (entry && typeof entry === 'object') {
      for (const [key, item] of Object.entries(entry as Record<string, unknown>)) {
        visit(item, `${at}.${key}`);
      }
    }
  };
  visit(value, path);
}

// ---------------------------------------------------------------------------
// Admin-correction pause / resume transitions (slide-classification-admin-
// correction-plan §3). Each is a compare-and-set: the status predicate lives in
// the UPDATE, so a racing caller changes nothing and gets `null`.
// ---------------------------------------------------------------------------

/** `running → awaiting_admin_correction` (the runner's pause, inside its transaction). */
export async function markAttemptAwaitingCorrection(
  queryable: Queryable,
  id: string,
  progress: GenerationAttempt['progress'],
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `UPDATE teaching_package_generation_attempts
        SET status = 'awaiting_admin_correction',
            progress = $2::jsonb
      WHERE id = $1 AND status = 'running'
      RETURNING ${ATTEMPT_COLUMNS}`,
    [id, progress === null ? null : JSON.stringify(progress)],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

/**
 * `awaiting_admin_correction → queued` for a resume of the SAME attempt. Stamps
 * `last_resumed_at`, from which the stale reclaim measures the resumed run.
 */
export async function requeueAttemptForResume(
  queryable: Queryable,
  id: string,
  now: number,
  progress: GenerationAttempt['progress'],
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `UPDATE teaching_package_generation_attempts
        SET status = 'queued',
            run_claim_id = NULL,
            last_resumed_at = $2,
            progress = $3::jsonb,
            error = NULL,
            error_code = NULL,
            error_retryable = NULL
      WHERE id = $1 AND status = 'awaiting_admin_correction'
      RETURNING ${ATTEMPT_COLUMNS}`,
    [id, now, progress === null ? null : JSON.stringify(progress)],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}

/** `awaiting_admin_correction → failed` when an administrator abandons the candidate. */
export async function markAttemptAbandoned(
  queryable: Queryable,
  id: string,
  input: { message: string; code: string; now: number; retryable?: boolean },
): Promise<GenerationAttempt | null> {
  const result = await queryable.query<RawAttemptRow>(
    `UPDATE teaching_package_generation_attempts
        SET status = 'failed',
            error = $2,
            error_code = $3,
            error_retryable = $5,
            completed_at = $4
      WHERE id = $1 AND status = 'awaiting_admin_correction'
      RETURNING ${ATTEMPT_COLUMNS}`,
    [id, input.message.slice(0, 2000), input.code, input.now, input.retryable ?? true],
  );
  const row = result.rows[0];
  return row ? rowToAttempt(row) : null;
}
