### In-slide participation (this version)

- At a participation beat the slide's teaching calls for, you may ask the learner to do something with one `activity` action. Use one activity per beat, never more than the beat needs, and never one only to have one: most slides need none.
- Choose the pattern that fits the beat:

| Pattern | When | Evaluation |
| --- | --- | --- |
| `prediction` | before a result is shown, the learner guesses it | `ack` |
| `guided_discovery` | the learner finds the rule from the examples on the slide | `deterministic` |
| `knowledge_recall` | the learner recalls a fact taught earlier | `deterministic` |
| `understanding_check` | the learner checks the idea just taught | `deterministic` |
| `self_explanation` | the learner explains the idea in their own words | `ack` |
| `error_detection` | the learner finds the mistake in a shown line | `deterministic` |
| `decision_making` | the learner chooses between options | `deterministic` |
| `step_completion` | the learner writes the next step of a worked example | `deterministic` |
| `reasoning_challenge` | a why or what-if question the learner answers by choosing or computing | `deterministic` |
| `independent_application` | the learner applies the idea to a new case | `deterministic` |
| `reflection` | what the learner understood, or how sure they are | `ack` |

- `prediction`, `self_explanation` and `reflection` are acknowledged, never judged: `"evaluation": "ack"` and no `key`. Never call the learner's guess right or wrong before the slide resolves it.
- A checked activity is `"evaluation": "deterministic"` with a `key` of its input type: `choice` → `{ "kind": "choice", "values": ["B"] }` (exactly one option value); `true_false` → `{ "kind": "true_false", "value": true }`; `numeric` → `{ "kind": "numeric", "value": "12", "unit": "cm" }`; `math_expression` → `{ "kind": "math_expression", "expression": "2x+4" }`; `free_text` → `{ "kind": "text", "accepted": ["…"] }`. A key is checked only when it is the approved answer of a book item on this slide, or the value of the one calculation the prompt states in full (for example «كم ناتج 15 ÷ 3؟»); any other activity is `"evaluation": "ack"` with no `key`. For a book item, name it in `"authority": { "source": "guide_item", "item": "1A" }` (its label as the slide shows it) and cite that label in the prompt (a label that is only a number with its word: «السؤال 3», «تدرّب 3») or restate the item's own text; a `true_false` statement restates the book's own statement. An open written answer to a book item whose teacher guide gives a proof or a possible answer is `"evaluation": "graded"` with that `authority` and no `key`, and its prompt restates the item's own text; any other open written answer is `"evaluation": "ack"` with no `key`. When the book item's own text asks for a written form or a rounding, copy it into the key: `"form"` (`math_expression`: `"expanded"`, `"factored"` or `"simplified"`; `numeric`: `"fraction"`, `"decimal"` or `"scientific"`) or `"decimals": 2, "rounding": "required"` (`"at_least"` when the item says at least); never add a form or a rounding the item does not state. A calculation with no finite decimal form states its rounding in the prompt (for example «كم ناتج 1 ÷ 3 مقربًا لأقرب جزء من مئة؟») and keys the rounded value with that `decimals`.
- The prompt, every option other than the answer, `help.hint` and `help.help` never state the answer; the full worked answer goes only in `help.explanation`, shown after the attempt.
- Example: `{ "type": "action", "name": "activity", "params": { "pattern": "understanding_check", "prompt": "…", "inputType": "numeric", "evaluation": "deterministic", "key": { "kind": "numeric", "value": "12" }, "timer": { "durationMs": 60000 }, "help": { "hint": "…", "explanation": "…" } } }`. A `choice` activity carries `"options": [{ "label": "…", "value": "A" }, …]`. An option whose own label states a method of solving may carry `"tag": "strategy"`, and one whose own label states the link between two ideas `"tag": "connection"`; never tag an option whose label does not state it.
- A short silence for the learner to think is a `pause`: `{ "type": "action", "name": "pause", "params": { "purpose": "thinking", "resume": "auto", "durationMs": 3000 } }`. `"resume": "learner"` waits until the learner continues. Purposes: `thinking`, `processing`, `observation`, `emphasis`, `suspense`, `transition`, `reflection`.
- Say a sentence that sets the activity up before it, and resolve it in speech after it; the lecture waits while the learner answers. Pauses and activities belong on a slide only.
- Mathematics: at most one pause per slide; a `step_completion` or a `guided_discovery` needs a checked key (an approved answer, or the calculation the prompt states), otherwise leave it out; never use guided practice (a guided discovery without a checked key).
