### Board build order (this version)

- Build a graph in this order: both axes, then the points, then the rise and run arrows, then the joined line; a label right after its own point.
- To show a line being written part by part, add `"formation": { "parts": [...] }` to `wb_draw_latex` or `wb_draw_text`: 2–6 parts that join to exactly the whole line, each part ending where a reader can pause (`["y =", "3(0) + 8", "= 8"]`). Use it only for the line the step is about.
- Every `text` still stands alone without the board.
