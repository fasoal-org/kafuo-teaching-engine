-- GTP DG4-WP5 T2: read-only export of consecutive board latex pairs for the equivalence spike
-- (`board-equivalence-spike.mts`). SELECT only; nothing is written to the database.
--
-- One JSON array of {stageId, sceneId, prev, next}: within each scene, each `wb_draw_latex`
-- action and the next one in action order, restarting at `wb_clear` / `wb_close` (one board
-- phase). Board scenes exist locally only on TE-J data (after the DEC-11 landing or the a-1
-- trials); on staging data the array is empty.
--
-- Run from the OpenMAIC root (local TE DB):
--   psql -d openmaic_te_dev -X -A -t -q -f scripts/gtp/export-board-latex-pairs.sql -o OUT.json
with actions as (
  select
    s.stage_id,
    s.id as scene_id,
    a.ord,
    a.action ->> 'type' as type,
    a.action ->> 'latex' as latex
  from document_scenes s
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.data -> 'actions') = 'array' then s.data -> 'actions' else '[]'::jsonb end
  ) with ordinality as a(action, ord)
),
phased as (
  select
    *,
    sum(case when type in ('wb_clear', 'wb_close') then 1 else 0 end)
      over (partition by scene_id order by ord) as phase
  from actions
),
latex as (
  select
    stage_id,
    scene_id,
    phase,
    ord,
    latex,
    lead(latex) over (partition by scene_id, phase order by ord) as next_latex
  from phased
  where type = 'wb_draw_latex' and latex is not null
)
select coalesce(
  jsonb_agg(
    jsonb_build_object('stageId', stage_id, 'sceneId', scene_id, 'prev', latex, 'next', next_latex)
    order by stage_id, scene_id, ord
  ),
  '[]'::jsonb
)
from latex
where next_latex is not null;
