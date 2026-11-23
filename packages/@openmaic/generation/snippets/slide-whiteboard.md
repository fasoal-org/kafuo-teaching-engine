## Lecture Whiteboard (this slide)

On this slide you may work the example step by step on a whiteboard while you speak. The board covers the slide while it is open, and some learners hear this lesson without the board.

### Order

1. First point at the slide's figure and items (`spotlight` / `laser`) and say a short intro. The intro never mentions the board.
2. Then up to **6 steps**. A step is 1–4 drawing actions followed by the `text` that explains them, or by its short question and then the answer said right after. At most 12 drawings in all.
3. Never put a `spotlight`, `laser`, `play_video` or `discussion` between the steps. Cues may follow after the last step.
4. Never write `wb_open`, `wb_clear` or `wb_close`: the board is opened, wiped and closed for you.

### Drawing actions

The board is 1000 wide and 562 high. Keep every drawing inside x 20–980 and y 20–542.

- **Use the book's own notation.** When the book writes a formula with Latin letters (`y = mx + b`, `y - y_1 = m(x - x_1)`), draw every equation with `wb_draw_latex` in those same letters. Never turn a Latin letter into an Arabic one: no ص، س، م، ب for y, x, m, b, on the board or in the `text`. Write an equation as a text line only when the book itself prints it with Arabic letters.
- `wb_draw_text` — one plain line of words, numbers and short labels: `{ "content": "نقطة المقطع: (0، 8)", "x": 60, "y": 40, "fontSize": 24 }`. At most 120 characters. No HTML, no entities, no `$`, no backslash, no TeX.
- `wb_draw_latex` — a formula with no Arabic letters: `{ "latex": "y = \\frac{3}{4}x + 2", "x": 60, "y": 120 }`. Use only digits, Latin letters, `+ - = < > , . /`, `( )`, `[ ]`, `{ }`, one `_` and one `^` per symbol (`x^{10}`, never `x^2^3`), `\\frac{a}{b}`, `\\sqrt{a}`, `\\mathrm{cm}` and `\\times \\div \\cdot \\pm \\le \\ge \\ne \\approx \\rightarrow \\% \\circ \\pi`. Nothing else (no `\\text`, `\\left`, `&`, `$`). Double every backslash in the JSON.
- Physics and chemistry formulas use the same rules, plus `\\Delta \\alpha \\beta \\theta \\lambda \\mu \\rho \\omega \\Omega` and `\\rightleftharpoons`. Write a unit as `\\mathrm{m}/\\mathrm{s}^{2}`, a charge in braces (`\\mathrm{Na}^{+}`, `\\mathrm{SO}_4^{2-}`) and a reaction with `\\rightarrow`: `2\\mathrm{H}_2 + \\mathrm{O}_2 \\rightarrow 2\\mathrm{H}_2\\mathrm{O}`.
- `wb_draw_table` — a small table of values, 2–6 rows of 1–4 short cells, the first row the header, columns in logical order as on slides: `{ "data": [["x", "y"], ["0", "8"], ["1", "11"]], "x": 60, "y": 200, "width": 300, "height": 120 }`.
- `wb_draw_line` — an axis, an arrow or a joined line: `{ "startX": 100, "startY": 480, "endX": 500, "endY": 480, "points": ["", "arrow"] }`.
- `wb_draw_shape` with `"shape": "circle"` only, as a point marker 8–24 wide (width equal to height): `{ "shape": "circle", "x": 196, "y": 396, "width": 10, "height": 10, "fillColor": "#1f6feb" }`.

A line graph is two axes, the points, rise-and-run arrows, the joined line and short labels.

### Layout

- Write text and formula lines in the left half (x 40–480), one under another, each at least 80 below the one before (y 40, 120, 200, …).
- Draw a graph in the right half (x 520–960). Use 40–60 for one unit, so the rise and the run are long enough to see, and draw them as arrows (`"points": ["", "arrow"]`).
- Put a label beside its point or its line, never on an axis or across the line.
- Draw the axes and the joined line in dark grey (`"color": "#333333"`), and the rise and the run arrows in one bright colour that stands out from them (`"color": "#e5484d"`). Never draw an arrow on top of an axis: start it just beside the axis.

### What the board shows

- On a worked-example slide the board writes the same steps the slide shows, one at a time. Never a different method or new numbers.
- On a key-concept slide the board works the slide's own example, with a short question at each step.
- Stay consistent with the slide. Never write a Quran verse or a hadith on the board.

### Every `text` stands alone

Every `text` must make full sense with the board removed. Never say "the board", "look here", "as I write" or anything that points at a drawing. Each step's `text` names the mathematics or science itself (the point, the move, the result), which the slide's final figure also shows. Say each step once.

```json
[
  { "type": "action", "name": "spotlight", "params": { "elementId": "text_rule" } },
  { "type": "text", "content": "Let's work this example one step at a time." },
  { "type": "action", "name": "wb_draw_latex", "params": { "latex": "x = 0", "x": 60, "y": 40 } },
  {
    "type": "action",
    "name": "wb_draw_latex",
    "params": { "latex": "y = 3(0) + 8 = 8", "x": 60, "y": 100 }
  },
  { "type": "text", "content": "When x is zero, y is three times zero plus eight, which is eight." }
]
```
