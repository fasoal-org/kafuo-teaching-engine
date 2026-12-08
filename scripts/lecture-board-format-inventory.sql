-- Lecture board format inventory. Read-only: SELECT statements only.
--
-- Lists every stored scene that holds expandable-format lecture board data:
--   1. an action of type `wb_refer`;
--   2. an action that carries a `groupId`;
--   3. a drawing action placed below the base sheet (`y`, `startY` or `endY` greater than 542).
--
-- The result decides the rollback scenario of the expandable whiteboard: no row means no
-- new-format data in that database; any row means new-format data exists and the readers stay.
--
-- A person runs it against a named database, one environment at a time:
--   psql -d <database> -f scripts/lecture-board-format-inventory.sql
-- It reads and counts. It changes nothing.

-- 1. One row per stored scene that meets at least one condition.
SELECT
  s.stage_id AS document_id,
  s.id AS scene_id,
  bool_or(a.action ->> 'type' = 'wb_refer') AS has_wb_refer,
  bool_or(a.action ? 'groupId') AS has_group_id,
  bool_or(
    a.action ->> 'type' LIKE 'wb_draw_%'
    AND (
      CASE WHEN jsonb_typeof(a.action -> 'y') = 'number'
        THEN (a.action ->> 'y')::numeric > 542 ELSE false END
      OR CASE WHEN jsonb_typeof(a.action -> 'startY') = 'number'
        THEN (a.action ->> 'startY')::numeric > 542 ELSE false END
      OR CASE WHEN jsonb_typeof(a.action -> 'endY') = 'number'
        THEN (a.action ->> 'endY')::numeric > 542 ELSE false END
    )
  ) AS has_drawing_below_base_sheet
FROM document_scenes AS s
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(s.data -> 'actions') = 'array'
    THEN s.data -> 'actions' ELSE '[]'::jsonb END
) AS a(action)
WHERE jsonb_typeof(a.action) = 'object'
GROUP BY s.stage_id, s.id
HAVING
  bool_or(a.action ->> 'type' = 'wb_refer')
  OR bool_or(a.action ? 'groupId')
  OR bool_or(
    a.action ->> 'type' LIKE 'wb_draw_%'
    AND (
      CASE WHEN jsonb_typeof(a.action -> 'y') = 'number'
        THEN (a.action ->> 'y')::numeric > 542 ELSE false END
      OR CASE WHEN jsonb_typeof(a.action -> 'startY') = 'number'
        THEN (a.action ->> 'startY')::numeric > 542 ELSE false END
      OR CASE WHEN jsonb_typeof(a.action -> 'endY') = 'number'
        THEN (a.action ->> 'endY')::numeric > 542 ELSE false END
    )
  )
ORDER BY s.stage_id, s.id;

-- 2. Totals, so that an empty first result is still a visible answer.
SELECT
  count(*) AS stored_scenes,
  count(*) FILTER (WHERE jsonb_typeof(s.data -> 'actions') = 'array') AS scenes_with_actions,
  (
    SELECT count(*)
    FROM document_scenes AS s2
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s2.data -> 'actions') = 'array'
        THEN s2.data -> 'actions' ELSE '[]'::jsonb END
    ) AS a2(action)
    WHERE jsonb_typeof(a2.action) = 'object' AND a2.action ->> 'type' = 'wb_refer'
  ) AS wb_refer_actions,
  (
    SELECT count(*)
    FROM document_scenes AS s3
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s3.data -> 'actions') = 'array'
        THEN s3.data -> 'actions' ELSE '[]'::jsonb END
    ) AS a3(action)
    WHERE jsonb_typeof(a3.action) = 'object' AND a3.action ? 'groupId'
  ) AS actions_with_group_id
FROM document_scenes AS s;
