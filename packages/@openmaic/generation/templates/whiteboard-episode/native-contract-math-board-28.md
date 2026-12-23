## Native Kafuo contract

Give each step a short title. Use unique, stable IDs for steps, sentences and new board objects. Reference only live objects. Earlier episodes may supply live targets where the operation permits.

### Spoken parts

- Split each sentence into ordered parts at the exact words that cue pen actions. Each part starts its ops on its first word. Keep only simultaneous actions together and preserve dependency order. Use non-empty text with ops:[] for speech alone, including lead-ins.
- Parts join with one space and no pause. Preserve punctuation and whole words. In narrated steps put all ops in parts, without explicit cues or narration occurrence numbers.
- Build a formula under one equation ID. Start with valid LaTeX. At each later spoken cue, even across sentences, use extend to append only the new suffix to the live equation. Keep earlier ink visible and the combined LaTeX valid. Never show future terms. Use a new equation for a new solution line.
- Silent steps use sentences:[] and step.ops. Only narrated parts can contain mark, laser or extend. Non-empty checks require every step to be narrated.

### Board continuity

- Continue the board across episodes. Keep existing work until there is a teaching reason to change it. Start each new cluster with next. Use groupId like wbg_1 only for parts of a drawn figure. The engine groups placed elements.
- Use right-to-left order for Arabic prose, labels, headings, lists and column order. Preserve approved mixed-language order and numeral style.
- Write, draw or transform one meaningful part at a time. Draw the relevant shape before placing its coordinate labels.
- Keep each step and its dependencies, diagrams and their expressions, and comparisons readable together. If they cannot fit, redraw only the needed part beside the new work or use separate refer cues pairing each part with the same live object when each pair fits.
- Keep colours consistent and pair them with labels, markings or other visible distinctions. Group captions with their diagrams.
- Preserve widget state unless deliberately updating the same ID. Widget feedback cannot replace assessment.

### Figures and textbook images

- Draw only legible figures whose relationships, labels, markings and values are fully established by the source. Otherwise use the approved textbook image as supplied, even if cropped or in another language. Use only approved src references. Name parts aloud.
- If an image is unavailable, reconstruct only from complete source details. If the book supplies no figure, use its examples or data under the same rule. Never guess. A missing drawing alone is not an error.
- Reserve a supported figure once with figure, using place as for tables and only textbook data in spec. Nothing appears until reveal. At each cue reveal id.part or use id for all remaining parts. Never include an inferred answer or reveal a result early.
- Name parts by vertex or segment (tri.A, tri.AB, tri.rightAngle, tri.label_AB), graph order (plot.axes, plot.curve-1, plot.point-1, plot.vector-1) or component (forces.body, forces.force_N, circuit.component_L). Point to or recolor visible parts by target, erase by ids and move the whole figure by id.
- Use explicit graph data and supported constructions. Use schematic symbols for simple scientific diagrams, including central-atom Lewis bonds. Use approved textbook images for complex anatomy, microscopy or unsupported configurations.
- Crop only with known normalized physical bounds. Keep ticks, letters and givens visible. Never crop away an answer. Target image parts only by approved region.

### Board actions

- Use KaTeX-supported commands for approved scientific notation without dollar delimiters. Escape backslashes in JSON. Equations render left to right.
- Tables use non-empty equal-length rows in logical reading order, header first. Show givens immediately. Leave deferred answers as empty strings. Use cell once per blank at its teaching cue with zero-based logical indices.
- Connect two distinct live IDs. Transform a temporary copy when the change itself teaches the idea. Translate with dx and dy, zero for an unchanged axis. Show rotation with a second drawing and mark corresponding vertices. Distinguish a fixed physical point from its new coordinates after an origin shift. For non-geometric changes supply exactly one of text or latex.
- Match the visual to the objective and subject. Options include decision maps for classification, matched pairs for misconceptions and demonstrations varying one input at a time.

### Pointing and camera

- Before discussing earlier work, use refer with live IDs only. Include both IDs for comparisons. No drawing, coordinates, zoom or duration.
- Use laser for quick pointing. For a whole object use part:null. For a specific part match part.id to target.
- Use mark at the spoken cue. Never dim the board. Point to givens, underline changing terms, connect related parts and distinguish the final result at its cue. Target difficult steps precisely. Avoid decorative gestures. Repeat only for a new teaching purpose.
- Temporary marks fade. Erase persistent marks by ID before replacement removes their target. Only arrow takes a second target in to. Trace an existing drawing or verified image path. Cancel only the exact approved term with its sourceStep.
- The engine measures rendered content. Never estimate pixels, guess targets or substitute an unapproved region or cancellation. Identify objects by ID and parts by exact text or math, zero-based logical row or column, or approved region. For repeated text or math give the 1-based occurrence in authored order. Target each named line, intersection or verified region separately.

