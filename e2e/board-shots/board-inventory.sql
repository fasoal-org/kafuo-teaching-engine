-- Lecture-board inventory of one Stage (read-only).
-- Privileged local authoring evidence (README.md): a local development database only,
-- never staging or production.
-- Run: psql -d openmaic_te_dev -v stage=<stageId> -f e2e/board-shots/board-inventory.sql
SELECT
  s.scene_order                                              AS "order",
  s.id                                                       AS scene_id,
  s.data->>'type'                                            AS type,
  left(s.data->>'title', 40)                                 AS title,
  s.data->'content'->>'contentRole'                          AS content_role,
  s.data->'teachingStage'->>'key'                            AS teaching_stage,
  COALESCE(wb.total, 0)                                      AS wb_actions,
  COALESCE(wb.by_type, '{}'::jsonb)                          AS wb_by_type,
  COALESCE(wb.boards, 0)                                     AS wb_clear_count,
  (s.data ? 'visualValidation')                              AS has_visual_validation,
  s.data->'visualValidation'->'board'->>'outcome'            AS board_outcome,
  s.data->'visualValidation'->'board'->'codes'               AS board_codes,
  s.data->'visualValidation'->'board'->>'validator'          AS board_validator,
  jsonb_array_length(
    COALESCE(s.data->'visualValidation'->'board'->'removed', '[]'::jsonb)
  )                                                          AS board_removed,
  s.data->'visualValidation'->'slideLatex'->'codes'          AS slide_latex_codes
FROM document_scenes s
LEFT JOIN LATERAL (
  SELECT
    sum(t.n)::int                                            AS total,
    jsonb_object_agg(t.type, t.n ORDER BY t.type)            AS by_type,
    COALESCE(max(t.n) FILTER (WHERE t.type = 'wb_clear'), 0)::int AS boards
  FROM (
    SELECT a->>'type' AS type, count(*)::int AS n
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.data->'actions') = 'array' THEN s.data->'actions' ELSE '[]'::jsonb END
    ) AS a
    WHERE a->>'type' LIKE 'wb\_%'
    GROUP BY 1
  ) t
) wb ON true
WHERE s.stage_id = :'stage'
ORDER BY s.scene_order, s.id;
