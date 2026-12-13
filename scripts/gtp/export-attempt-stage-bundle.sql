-- GTP DG1-WP3 T3: read-only variant of `export-boundary-bundle.sql` for a Stage that a
-- generation attempt produced but that is no longer a version's current Stage (for example
-- the g5.v13 attempt of lesson 214). Same output shape. SELECT only; nothing is written.
-- (Adopted from the lead's docs/frds/dg1-wp3-score/export-attempt-stage-bundle.sql.)
--
-- Run from the OpenMAIC root, one Stage per file (local TE DB):
--   psql -d openmaic_te_dev -X -A -t -q -v stage=<stageId> \
--     -f scripts/gtp/export-attempt-stage-bundle.sql -o OUT_DIR/<stageId>.json
select jsonb_build_object(
  'stageId', a.produced_stage_id,
  'itemId', a.learning_item_id,
  'versionId', a.version_id,
  'teachingModel', jsonb_build_object('key', a.teaching_model_key, 'version', a.teaching_model_version),
  'subjectCode', coalesce(a.subject_code, a.input_snapshot ->> 'subjectCode'),
  'scenes', (
    select coalesce(jsonb_agg(
      case when s.data ->> 'type' = 'whiteboard-episode'
        then s.data || coalesce((
          select jsonb_build_object('teachingRole', min(outline ->> 'teachingRole'))
          from jsonb_array_elements(o.data -> 'outlines') outline
          where outline ->> 'id' = s.data ->> 'outlineId'
            and outline ->> 'type' = 'whiteboard-episode'
          having count(*) = 1
        ), '{}'::jsonb)
        else s.data
      end order by s.scene_order, s.id
    ), '[]'::jsonb)
    from document_scenes s
    left join document_outlines o on o.stage_id = s.stage_id
    where s.stage_id = a.produced_stage_id
  ),
  'units', (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'contentUnitId', u.unit ->> 'contentUnitId',
          'element', u.unit ->> 'element',
          'kind', u.unit ->> 'kind',
          'text', cu.normalized_text
        )
        order by u.ord
      ),
      '[]'::jsonb
    )
    from jsonb_array_elements(coalesce(a.input_snapshot -> 'bookStructure' -> 'units', '[]'::jsonb))
      with ordinality as u(unit, ord)
    left join teaching_package_content_units cu
      on cu.attempt_id = a.id and cu.unit_id = u.unit ->> 'contentUnitId'
  ),
  'teacherGuide', a.input_snapshot -> 'teacherGuide'
)
from teaching_package_generation_attempts a
where a.produced_stage_id = :'stage'
order by a.created_at desc
limit 1;
