-- GTP DG1-WP3 T3: read-only export of one package Stage as a boundary-detector bundle.
--
-- One JSON object: the Stage's scenes in order, its version's Teaching Model and subject,
-- the producing attempt's book map (each unit with its element and Content Unit text) and
-- its pinned teacher guide. SELECT only; nothing is written to the database.
--
-- Run from the OpenMAIC root, one Stage per file (local TE DB):
--   psql -d openmaic_te_dev -X -A -t -q -v stage=stage-nncoU0GT62lO \
--     -f scripts/gtp/export-boundary-bundle.sql -o OUT_DIR/stage-nncoU0GT62lO.json
select jsonb_build_object(
  'stageId', v.current_stage_id,
  'itemId', v.learning_item_id,
  'versionId', v.id,
  'teachingModel', jsonb_build_object('key', v.teaching_model_key, 'version', v.teaching_model_version),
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
    where s.stage_id = v.current_stage_id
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
from teaching_package_versions v
left join teaching_package_generation_attempts a on a.id = v.current_attempt_id
where v.current_stage_id = :'stage';
