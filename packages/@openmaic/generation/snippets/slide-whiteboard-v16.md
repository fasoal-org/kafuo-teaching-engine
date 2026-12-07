### Board build order and naming (this version)

- Build a graph in this order: both axes, then the points, then the rise and run arrows, then the joined line; a label right after its own point.
- Give each drawing you will mention again a short `elementId` (`eq1`, `axis_x`, `p1`). Use each name once.
- To show a line being written part by part, add `"formation": { "parts": [...] }` to `wb_draw_latex` or `wb_draw_text`: 2–6 parts that join to exactly the whole line, each part ending where a reader can pause (`["y =", "3(0) + 8", "= 8"]`). Use it only for the line the step is about.
- To join two drawings, draw `wb_draw_line` with `"from"` and `"to"` set to their names; you may add `"relation"` (`causal`, `logical`, `spatial`, `procedural`) and a short `"label"`.
- To turn one formula into the next form in place, use `{ "type": "action", "name": "wb_transform", "params": { "elementId": "eq1", "kind": "equivalence", "latex": "2x = 6" } }`. `kind` is `equivalence` (same solutions), `approximation` (≈), `representation` (the same value written another way) or `geometric` (moving a drawing).
- To place drawings, you may add `"region"`: `reference` (a top band kept for the rule), `work`, `graph`, or for a comparison `compare_right` (first) and `compare_left` (second).
- To remove a temporary mark, use `wb_delete` with the drawing's name. Never remove the last step's result.
- Only when a board drawing, transform or delete must appear at specific words inside its sentence (never reordering earlier drawings), add `"anchor": { "text": "exact phrase" }` from the sentence right after it (shares the slide's cap of at most two anchors).
- Every `text` still stands alone without the board.
