-- One Stage's stored document as the document read returns it (read-only).
-- Privileged local authoring evidence (README.md): the RAW document, with no learner
-- projection. A local development database only, never staging or production. The dump
-- may hold authored content: keep it out of the repository.
-- Run: psql -d openmaic_te_dev -At -v stage=<stageId> -f e2e/board-shots/dump-stage-document.sql -o <stageId>.json
-- Use with BOARD_DOC_FILE=<stageId>.json when the Stage is not readable through the API
-- (no stage_meta row, or a deleted one).
SELECT jsonb_build_object(
  'dslVersion', COALESCE(st.data->>'dslVersion', '0.3.0'),
  'stage', st.data - 'dslVersion',
  'outline', (SELECT o.data FROM document_outlines o WHERE o.stage_id = st.id),
  'scenes', COALESCE(
    (SELECT jsonb_agg(sc.data ORDER BY sc.scene_order, sc.id)
       FROM document_scenes sc WHERE sc.stage_id = st.id),
    '[]'::jsonb
  )
)
FROM document_stages st
WHERE st.id = :'stage';
