# Package cost report

Use the existing service credentials for a read-only request to
`GET /api/teaching-packages/consumption?mode=package&tenant_id=7&generation_attempt_id=tpa-123456789012`.
Replace both example values. Date filters are excluded because the request covers the whole build.

The attempt selects one package build and its explicit resume history. A fresh
regeneration starts a separate report. Each stage groups model calls by attempt,
stage and model. Provider retries, fallbacks and repeated calls for the same
scene and stage may overlap. Their costs are already included in the recorded
model spend. Repeated calls can include necessary corrections.

Media usage is reported separately. Set `CARTESIA_USD_PER_1000_CHARS` to the
applicable rate to estimate Cartesia narration from recorded characters.
This rate applies at report time, including for historical builds.
The priced subtotal excludes unknown charges. The estimated total stays null
for incomplete builds, missing lineage, or unpriced calls. Neither replaces
provider billing. Per-scene and per-minute values use the retained stage and
measured speech durations, excluding silence between actions and quiz waits.
Missing stages or incomplete durations leave the corresponding rates null.
Edits to a retained stage can change the denominators.

The engine log event `whiteboard.review.input` records text character counts
and image counts by component for a review. Actual token counts come from
the model ledger at call level.
