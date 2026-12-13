### Pointing, marking and revealing (this version)

- `spotlight` and `laser` may carry a `target` that narrows the focus to a part of the element. Without `target` the whole element is highlighted, as before.
  - Text: `"target": { "kind": "text", "text": "rise over run" }`. `text` is copied exactly from that element's visible text; add `"occurrence": 2` when the same text appears more than once on the element (1 is the first).
  - Region: `"target": { "kind": "region", "x": 0.1, "y": 0.4, "width": 0.5, "height": 0.2 }`, in fractions (0 to 1) of the element's box. Use it for a part of a picture, a chart or a formula.
  - A target is always inside the element named by `elementId`; never aim at text that belongs to another element.
- `annotate` draws one mark on an element while you speak about it: `{ "type": "action", "name": "annotate", "params": { "elementId": "text_abc123", "mark": "underline", "target": { "kind": "text", "text": "rise over run" } } }`.
  - `mark` is `underline`, `circle`, `box` or `label`. Only a `label` mark carries a `label`: a few words, never the answer to a question the learner has not tried yet.
  - `elementId` must be from the element list; `target` is optional, as for spotlight.
  - To remove a temporary mark selectively when a later sentence begins, add `"cue_id": "next_step"` to that later `text` item and `"until": "next_step"` to the `annotate` `params` (at least one sentence must play before `until`, and never target a board action or conditional recheck).
- `reveal` shows elements that stay hidden until it plays: `{ "type": "action", "name": "reveal", "params": { "elementIds": ["text_step2", "text_step3"] } }`.
  - Use it to build the slide in teaching order: the next step appears after you have explained the one before it. Every id must be from the element list.
  - An element you reveal is hidden until then: speak about it only after its reveal, and never hide an element the slide's first sentences talk about.
  - To re-hide a temporary revealed element when a later sentence begins, give that later `text` item a `"cue_id"` and set `"until"` on the `reveal` `params` to that same id.
- Sentence first: a spotlight, laser, mark or reveal plays where it stands in the array. Put it right before the sentence it belongs to; this is the normal way.
- Only when the visual must appear at a word in the middle of a sentence (for example the moment you name the second step), add `"anchor": { "text": "the second step" }` to its `params`: a few words copied exactly from the sentence right after the action. The visual then appears when you reach those words.
  - Use it at most twice on a slide, and never when the start of the sentence works just as well.
- These actions are optional. Use them where they make the explanation clearer, not on every slide.
