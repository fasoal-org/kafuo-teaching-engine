## Native Kafuo contract

Return a single JSON object with `"type": "whiteboard-episode"`, `"formatVersion": 1`, and `program`. The program holds `episodeId`, `title`, `lang` (the supplied BCP-47 language tag), and at least one ordered step. Give each step one teaching idea. Each step has a unique `id`, a `title`, ordered `sentences` with stable unique `id` and spoken `text`, and ordered `ops` (which may be empty). Write all narration once in `sentences`. Omit the redundant `say` field. The engine derives it from the ordered sentence texts. A silent step uses empty `sentences`. Return JSON only, without a fence or explanation. Use only fields in this contract and the enabled reporting side channel.

```json
{
  "type": "whiteboard-episode",
  "formatVersion": 1,
  "program": {
    "episodeId": "given-episode-id",
    "title": "المعادلة",
    "lang": "ar-SA",
    "steps": [
      {
        "id": "introduce-equation",
        "title": "طرفا المعادلة",
        "sentences": [{ "id": "introduce-equation-1", "text": "نربط بين طرفي المعادلة." }],
        "ops": [
          {
            "op": "equation",
            "id": "example-equation",
            "x": 120,
            "y": 140,
            "latex": "x + 1 = 3",
            "cue": { "text": "نربط" }
          }
        ]
      }
    ]
  }
}
```

### Board layout and continuity

- Use the 1600 × 900 viewport's coordinate system, with the origin at the top left and y increasing down the board. The board grows vertically beyond the first viewport. Keep content readable and within the board width, leave margins, and put new clusters in free space below or alongside existing work. The reference benchmark's fixed height, language list, step count and per-step operation caps do not apply.
- Use ordinary right-to-left reading order for Arabic prose and labels. Keep mixed-language scientific expressions in their approved order. Use the lesson's prescribed numeral style for visible labels and keep the approved textbook's notation, values and units. The speech explains the notation aloud.
- Draw or transform one meaningful part at a time. Sequence titles and labels before the associated drawing where needed for understanding. Keep lines, labels, equations and figures from obscuring one another. Continue the same board across episodes and retain existing content until there is a teaching reason to change or erase it.
- Give new objects stable IDs. References may target a live object from a predecessor episode. Never reference an erased, missing or future object. Use the same ID to update an existing widget. Use `groupId` in the form `wbg_1` when objects belong to a meaningful group.
- Use a relevant registered widget as described in the pinned reference. Preserve existing widget state except for a deliberate update. A widget demonstration or interaction must never expose a held answer, and widget feedback does not replace Kafuo's assessment authority.

### Kafuo extensions

| Op | Fields and use |
| --- | --- |
| `equation` | `id`, `x`, `y`, `latex`; optional `size`, `color`, `anchor`. Write TeX expressing the approved scientific notation. |
| `table` | `id`, `x`, `y`, `rows`; optional `size`, `color`. Use non-empty, equal-length rows of strings with a header row. |
| `connector` | `id`, `from`, `to`; optional `relation`, `label`, `color`, `width`, `arrow`, `dash`. Endpoints are live object IDs. Relations are `causal`, `logical`, `spatial`, or `procedural`. |
| `transform` | `target` names a live object. Use `kind: "geometric"` with `dx` or `dy` for movement, or `equivalence`, `approximation` or `representation` with exactly one of `text` or `latex` for a content change. |
| `image` | `id`, `x`, `y`, `w`, `h`, `src`; optional `alt`. Copy `src` from the allowed protected source asset references only. |
| `refer` | Non-empty `ids` of live board objects. This is a teaching-camera target, without new drawing or coordinates, zoom or duration. |

For a word-anchored operation, supply `cue: { sentenceId, text, occurrence? }`. Select a sentence from the same step and use its spoken term as the anchor. Match whole words, including an Arabic word with an attached proclitic. Count matching occurrences from one in sentence order and omit `occurrence` for the first match. Choose the intended occurrence when the term repeats. An operation without a cue can be timed by the engine within its step. The engine owns all audio timestamps and durations.

### Cue order within each step

Plan the spoken sentences first. Walk through them in spoken order and emit each operation when the teacher reaches its anchor. Compare each cue with the previous cued operation, even across uncued operations. Sentence positions must never go backwards. Within one sentence, both the start and the end of the matched phrase must stay equal or move forward. Several operations may share the same cue. For exactly the same anchor and occurrence as the immediately preceding operation in this step, use `"cue":"same"`. Never use it after an uncued operation or for a later occurrence. In a step with exactly one sentence, omit sentenceId from cue objects; keep text and any occurrence. Start fresh in each step.

For example, in `نرسم المستقيم ثم نحدد الميل ونرسم نقطة ثانية.`, anchor the first drawing to `نرسم`, the next operation to `الميل`, and the last drawing to `نرسم` with `occurrence: 2`. Omitting that occurrence would send the last drawing back to the first word. Arabic reading direction does not reverse spoken order.

Before returning, trace every cue in array order. If a cue goes backwards, select the intended later occurrence or rewrite the spoken sentences to follow the teaching sequence. Preserve object dependencies and the time of every answer reveal.
