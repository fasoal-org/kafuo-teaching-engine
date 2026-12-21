import type { Queryable } from '@openmaic/storage/document/pg';

// A package is one build, including only its explicitly resumed predecessors.
// A fresh rebuild of the same version starts a separate cost lineage.
export async function packageCostReport(db: Queryable, tenant: string, id: string, rate?: string) {
  const { rows: attempts } = await db.query<{
    id: string;
    status: string;
    version_id: string | null;
    learning_item_id: string;
    produced_stage_id: string | null;
    parent: string | null;
    mode: string | null;
  }>(
    `WITH RECURSIVE lineage AS (
    SELECT id, status, version_id, learning_item_id, learning_item_type, produced_stage_id, kind,request_digest,
      input_snapshot->>'resumeFailedAttemptId' AS parent,coalesce(input_snapshot->>'resolvedTeachingMode',input_snapshot->>'teachingMode') AS mode
    FROM teaching_package_generation_attempts WHERE tenant_id=$1 AND id=$2
    UNION
    SELECT a.id,a.status,a.version_id,a.learning_item_id,a.learning_item_type,a.produced_stage_id,a.kind,a.request_digest,
      a.input_snapshot->>'resumeFailedAttemptId',coalesce(a.input_snapshot->>'resolvedTeachingMode',a.input_snapshot->>'teachingMode')
    FROM teaching_package_generation_attempts a JOIN lineage l ON a.id=l.parent
    WHERE a.tenant_id=$1 AND a.learning_item_id=l.learning_item_id AND a.learning_item_type=l.learning_item_type
      AND (a.version_id IS NOT DISTINCT FROM l.version_id OR
        (l.kind='initial' AND a.kind='initial' AND a.status='failed' AND a.version_id IS NULL
         AND a.request_digest=l.request_digest))
  ) SELECT * FROM lineage`,
    [tenant, id],
  );
  const current = attempts.find((a) => a.id === id);
  if (!current) return null;
  const ids = attempts.map((a) => a.id);
  const { rows: stages } = await db.query<{
    recorded_usd: number | null;
    unpriced: number;
    repeat_usd: number | null;
  }>(
    `
    WITH calls AS (
      SELECT generation_attempt_id,stage,scene_id,model_string,attempt_index,role,cost_usd,accounting_status,
        input_tokens_total,cache_read_tokens,output_tokens_total,row_number() OVER (PARTITION BY stage,scene_id ORDER BY started_at,id) AS seq
      FROM teaching_model_attempts WHERE tenant_id=$1 AND generation_attempt_id=ANY($2::text[])
        AND ttft_unavailable_reason IS DISTINCT FROM 'not_called'
    )
    SELECT generation_attempt_id,stage,model_string,count(*)::int AS calls,
      count(*) FILTER(WHERE attempt_index>1)::int AS retries,
      count(*) FILTER(WHERE role='fallback')::int AS fallbacks,
      count(*) FILTER(WHERE scene_id IS NOT NULL AND seq>1)::int AS repeated_scene_calls,
      sum(cost_usd) FILTER(WHERE scene_id IS NOT NULL AND seq>1)::float8 AS repeat_usd,
      count(*) FILTER(WHERE cost_usd IS NULL OR accounting_status<>'complete')::int AS unpriced,
      sum(input_tokens_total)::float8 AS input_tokens,sum(cache_read_tokens)::float8 AS cached_tokens,
      sum(output_tokens_total)::float8 AS output_tokens,sum(cost_usd)::float8 AS recorded_usd
    FROM calls GROUP BY 1,2,3 ORDER BY 1,2,3`,
    [tenant, ids],
  );
  const { rows: usage } = await db.query<{
    provider: string;
    feature: string;
    characters: number | null;
    missing: number;
    calls: number;
  }>(
    `
    SELECT generation_attempt_id,feature,provider,model,count(*)::int AS calls,
      count(*) FILTER(WHERE retry)::int AS retries,
      count(*) FILTER(WHERE characters IS NULL OR accounting_status<>'complete')::int AS missing,
      sum(characters)::float8 AS characters,sum(seconds)::float8 AS generated_seconds,
      sum(images)::float8 AS images,sum(credits)::float8 AS credits
    FROM generation_usage_events WHERE tenant_id=$1 AND generation_attempt_id=ANY($2::text[])
      AND category='production' AND status<>'not_called' GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`,
    [tenant, ids],
  );
  // Measure delivered audio once, even when a provider synthesized a sentence twice.
  const {
    rows: [size],
  } = await db.query<{ scenes: number; spoken_seconds: number | null; audio_actions: number }>(
    `
    WITH scenes AS (SELECT data FROM document_scenes WHERE stage_id=$1),
    speech AS (
      SELECT CASE WHEN jsonb_typeof(a#>'{audioProvenance,measuredDurationMs}')='number'
        THEN (a#>>'{audioProvenance,measuredDurationMs}')::float8 END AS ms
      FROM scenes CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(data->'actions')='array' THEN data->'actions' ELSE '[]'::jsonb END
      ) a WHERE a->>'type'='speech'
    )
    SELECT (SELECT count(*)::int FROM scenes) AS scenes,count(*)::int AS audio_actions,
      CASE WHEN bool_and(coalesce(ms>0,false)) THEN sum(ms)/1000 END AS spoken_seconds FROM speech`,
    [current.produced_stage_id],
  );
  const price =
    rate?.trim() && Number.isFinite(Number(rate)) && Number(rate) > 0 ? Number(rate) : null;
  const media = usage.map((u) => ({
    ...u,
    estimated_usd:
      u.feature === 'lesson_narration' &&
      u.provider === 'cartesia-tts' &&
      price !== null &&
      u.characters !== null &&
      !u.missing
        ? (u.characters * price) / 1000
        : null,
  }));
  const recorded = stages.reduce((sum, s) => sum + (s.recorded_usd ?? 0), 0);
  const unpriced =
    stages.reduce((sum, s) => sum + s.unpriced, 0) +
    media.reduce((sum, m) => sum + (m.estimated_usd === null ? m.calls : 0), 0);
  const subtotal = recorded + media.reduce((sum, m) => sum + (m.estimated_usd ?? 0), 0);
  const complete =
    current.status === 'succeeded' &&
    stages.length > 0 &&
    !unpriced &&
    attempts.every((a) => !a.parent || ids.includes(a.parent)) &&
    (!size?.audio_actions || media.some((m) => m.feature === 'lesson_narration'));
  const total = complete ? subtotal : null;
  return {
    generation_attempt_id: id,
    // Compare recorded work only. Missing prices never imply a zero bill.
    ...(current.mode === 'whiteboard'
      ? {
          whiteboard_cost_comparison: {
            reference_usd: 5,
            scope: 'attributed_work',
            enforced: false,
            status: subtotal > 5 ? 'above' : total === null ? 'incomplete' : 'within',
          },
        }
      : {}),
    version_id: current.version_id,
    learning_item_id: current.learning_item_id,
    status: current.status,
    attempt_ids: ids,
    size,
    stages,
    media,
    cartesia_usd_per_1000_chars: price,
    recorded_model_usd: recorded,
    unpriced_calls: unpriced,
    priced_subtotal_usd: subtotal,
    priced_subtotal_usd_per_scene: size?.scenes ? subtotal / size.scenes : null,
    priced_subtotal_usd_per_spoken_minute: size?.spoken_seconds
      ? (subtotal * 60) / size.spoken_seconds
      : null,
    estimated_total_usd: total,
    estimated_usd_per_scene: total !== null && size?.scenes ? total / size.scenes : null,
    estimated_usd_per_spoken_minute:
      total !== null && size?.spoken_seconds ? (total * 60) / size.spoken_seconds : null,
  };
}
