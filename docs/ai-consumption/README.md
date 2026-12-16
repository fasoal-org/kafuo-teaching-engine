# AI consumption reporting integration

The dashboard lives in Kafuo Admin. This repository supplies only the service-key protected
`GET /api/teaching-packages/consumption` endpoint. It uses existing `DATABASE_URL` and
`TEACHING_ENGINE_SERVICE_KEY`; browser access-code cookies and student grants do not authorize it.

Required query: `tenant_id`, epoch-second `since` (inclusive), `until` (exclusive, at most
366 days). Modes: `summary`, `records`, `groups`. Records use descending `(occurred_at,id)`
keyset cursors, at most 200 records plus an internal lookahead. Groups are allowlisted,
at most 366 buckets (daily reporting), and the Backend labels bounded group results when truncated.

The `teaching_model_attempts` ledger remains authoritative. Current model policy/rates are
never applied to historical rows. Origin `kafuo_backend` is still a Teaching Engine
provider call and appears once in this ledger. Unique, tenant-qualified lineage joins
recover version/Learning Item identifiers without multiplying events. Learning Item IDs
are never treated as Lesson IDs. Kafuo resolves those identities through its own hierarchy.

`generation_usage_events` is the durable extension of existing quantity observations for
new narration, query embeddings, and package image/video provider attempts. No historical
JSONL import or backfill. `server-provider.ts` ensures its schema using existing boot DDL
conventions. Model calls already owned by `teaching_model_attempts` are never mirrored.
Production media carries tenant/item/generation-attempt scope before generation finishes;
the later attempt→version relation supports historical version reports. Submitted
characters/images are labelled `submitted_quantity`, not billed credits or generated
quantities. Video duration, Cartesia credits and all media prices remain NULL without
authoritative evidence. Failed/retried calls retain separate records. Reused audio makes
no provider attempt/event. Unscoped standalone workbench calls cannot be assigned to a tenant.

Observation writes use the same database/role through a separate pool capped at one
connection per process (150 ms acquisition/statement limit, 200 ms client query timeout).
An idle pool error logs a fixed category. Query embedding observation work is asynchronous,
so it does not extend the existing retrieval deadline; a crash may leave accounting
incomplete or lose that asynchronous observation. This is explicitly partial coverage.

Reporting SELECTs use a read-only transaction and 5-second statement timeout. Initial
provider resolution can run existing schema ensure logic as it already does elsewhere;
no cross-database privileges are introduced. Tables are deployment-owned: no environment
filter can reach another deployment. See the Backend `docs/ai-consumption/investigation.md`
and final implementation report for the full ownership audit and rollout gates.

## OpenAI whiteboard stream diagnostics

For a suspected stalled board, use the generation attempt ID and tenant ID from the lesson workflow. Run this read-only query in the Teaching Engine database with an authorized diagnostic connection. Bind both psql variables. It returns one row per provider attempt, including fallbacks, without returning lesson text.

```sql
SELECT a.scene_id, a.id AS attempt_id, a.role, a.model_id,
       to_timestamp(a.started_at) AS started_at, a.outcome, a.ttft_ms, a.total_ms,
       a.provider_request_id, a.provider_response_id, a.narration_rejection_codes,
       d.metrics, d.failure_text IS NOT NULL AS has_sample, d.truncated
FROM teaching_model_attempts a
LEFT JOIN teaching_whiteboard_stream_diagnostics d
  ON d.attempt_id = a.id AND d.expires_at > extract(epoch FROM now())
WHERE a.tenant_id = :'tenant_id' AND a.generation_attempt_id = :'attempt_id'
  AND a.stage = 'scene-actions'
ORDER BY a.started_at, a.attempt_index;
```

Only buffered OpenAI board generation streams have observations. A missing observation can also mean expiry, an interrupted process, or a failed diagnostic write. Request and response IDs are read from the provider headers and metadata if available and saved at attempt completion. The monitor never cancels a request or changes the answer, validator, fallback, timeouts, or token limits.

### Read the signals

- Compare `lastTextMs`, `lastNonWhitespaceMs` and `lastStructureMs` with the ledger's `total_ms`. Times are relative to dispatch. They describe when the application observed text. They cannot establish when the provider generated it.
- `whitespace` flags a run of at least 256 whitespace characters. Character counts use UTF-16 code units. `whitespaceRatio` counts whitespace anywhere, including inside strings.
- `repetition` estimates recurring text after ignoring whitespace. Every 96 non-space units and at the end, the monitor looks for at least four copies of a period up to 256 units covering at least 96 units. `sampledRepetitionRatio` is the fraction of non-space units in flagged blocks.
- `structureStall` flags a gap of at least 30 seconds without structural JSON punctuation outside strings. Measurement starts at first text and ends at the closing bracket of the root or the end of the stream. Long legitimate strings can trigger it.
- `afterJson` flags non-whitespace or at least 256 trailing units after a parseable root. A closing brace alone does not establish success. Check `finishReason`, `abortCause`, `providerFailureCode` and the ledger outcome together.
- Compare against successful calls of the same role. A flag alone does not diagnose a provider failure.

### Private evidence

The table has row-level security with no end-user policy. Access is restricted to the table owner and privileged database roles. The accounting sweep deletes observations after seven days. No sample is part of lesson replay or a reporting API.

Only failed streams or Writer-rejected responses with visible output get a text sample. Known URL, media path and credential patterns are scrubbed. Samples above 256 KiB keep the beginning and end. Treat them as sensitive even after scrubbing. Inspect only the specific authorized attempt in place and keep samples out of logs and tickets. The monitor records no input messages or reasoning events.
