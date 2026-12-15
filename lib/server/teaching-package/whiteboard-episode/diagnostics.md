# Whiteboard generation diagnostics

Start with the attempt ID and run number. In JSON logs, the event label and its fields appear in the logger's message. The public error code can still be `SCENE_RUNTIME_UNAVAILABLE`. The nested fault identifies the local cause. Keep raw model responses, TeX strings, speech and signed URLs out of diagnostics.

## Find the failed operation

- `WB_SCENE_FAILED` gives the one-based plan position including quizzes, the phase and the fault code. For measurement errors, `measurement.element.position` counts only the text, table and equation operations in that measurement batch, starting at one. A browser failure affects the batch and has no individual element. The overall progress count is unreliable for locating a failure during parallel writing.
- `WB_DEPENDENCY_PENDING` identifies a downstream scene waiting for a prerequisite. Investigate the first failed prerequisite.
- `WHITEBOARD_PARTIAL` records the successful pause with pending and retained counts. The stage remains unbound. `WB_CHECKPOINT_NOT_ACTIVE` means the pause did not claim the attempt. Verify its state before proceeding.
- `PACKAGE_RUN_FAILED` includes the run phase, code and whether the runner will retry. The runner compensates a failed reservation. Preflight errors can occur before the run and appear in the outer generation log.

## Choose the recovery action

| Code | Action |
| --- | --- |
| WB_TEX_UNSUPPORTED_COMMAND, WB_TEX_PARSE_FAILED | Check the indicated equation with the player's KaTeX settings. Generated and replayed formulas get conservative notation normalization. Unresolved formulas need correction. |
| WB_INVALID_DIMENSIONS | Inspect empty or zero-size ink. Keep the measurement and overlap checks enabled. |
| WB_BROWSER_TIMEOUT, WB_BROWSER_CLOSED, WB_BROWSER_RESOURCE_LIMIT | A transient failure gets one local retry (WB_MEASUREMENT_RETRY). Check browser health and container limits if it repeats. |
| WB_FONT_UNAVAILABLE, WB_CHROMIUM_UNAVAILABLE, WB_BROWSER_EVALUATION_FAILED | Verify the packaged board font, browser executable and offline page. Arabic preflight can stop generation before model calls. |
| WHITEBOARD_LAYOUT_OVERLAP, WHITEBOARD_OUT_OF_BOUNDS | Correct the affected placement. Rerun measurement and technical checks before binding. |
| WB_CHECKPOINT_CHECKSUM_FAILED, WB_CHECKPOINT_TRANSCRIPT_INVALID | The affected reply cannot be trusted. Inspect storage health. Only matching, verified inputs can be reused. |
| WB_RECOVERY_PLAN_INVALID | Stop. Verify the recovery scope, lifetime and plan integrity. |
| WB_AUDIO_CHECKPOINT_INVALID, WB_AUDIO_CHECKPOINT_READ_FAILED, WB_AUDIO_CHECKPOINT_WRITE_FAILED | Inspect sentence storage and measured durations. Missing or invalid clips may require synthesis. |
| WB_AUDIO_FAILED, TTS_PHASE_FAILED | Check the specific binding, preparation, synthesis, join or write code. Resolve narration gaps before release. |

For a renderer outage, a preserved writer transcript can be reused only when its input hash still matches. An invalid scene response can require a new writer call. Resume can incur costs for missing work. Failure of an authority, spend, storage or dependency check still needs attention. A partial draft requires recovery and full validation before it can be bound.

## Local reproduction

The synthetic regression uses `\polygon ABCD \cong \polygon EFGH`. KaTeX rejects this command. The writer converts the equal-arity pair to `ABCD \cong EFGH` and retains vertex order. The test measures it in Chromium with the Arabic board font. Unknown commands remain errors.

Run from the engine root with locally installed Chromium. These focused tests use fixtures and mocked providers.

```sh
WHITEBOARD_RTL_BROWSER=1 pnpm exec vitest run tests/teaching-package/whiteboard-measured-layout.test.ts
pnpm exec vitest run tests/server/whiteboard-episode-pipeline.test.ts -t 'isolates WB_'
pnpm exec vitest run tests/speech/episode-time-map.test.ts
```
