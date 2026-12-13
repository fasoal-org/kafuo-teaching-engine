# Patch set

This folder holds the ordered patches that `scripts/build-document.mjs` applies to the
vendored upstream files. The files under `vendor/upstream/` are never edited in place.

- One change per patch file, named `NNN-short-name.patch` with a three-digit order number:
  `010`, `020`, `030`, and so on.
- Patches are applied in file-name order, in memory, before the styles and scripts are
  inlined. Paths in a patch are relative to `vendor/upstream/` (`a/player/index.html`,
  `b/player/index.html`).
- A patch must apply exactly: every context and removed line must match. The build stops on
  the first patch that does not apply.

## Deliberate Kafuo augmentations

| Patch               | Change to the upstream player                                                         | Reason                                                                                           | Authority                                   |
| ------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| 010-host-steps      | Accept steps over the host bridge and remove URL, fetch and clipboard loading.        | The sandbox must play only the material the host delivers, without network access.               | WB-RT01                                     |
| 020-clock           | Drive drawing durations, pause, speed and cancellation from the host clock.           | Ink must follow the audio timeline and stale callbacks must stop drawing.                        | WB-RT02                                     |
| 030-reconstruct     | Rebuild the delivered prefix at a sentence boundary and expose bounded snapshots.     | Seeking must restore exactly the ink due without revealing future steps.                         | WB-RT03                                     |
| 040-rtl-text        | Add directional text runs, end anchoring, font support and native drawing operations. | Arabic and mixed text need reading-order reveal with the pen at the moving edge.                 | WB-RT04                                     |
| 050-viewbox         | Grow the SVG vertically and clip it to the requested viewport.                        | Long boards and objects spanning bands must retain their original geometry.                      | WB-CM03                                     |
| 055-widget-feedback | Move prediction feedback into the board frame and clear it on dismissal.              | Learners need the result even when the embedded player hides the upstream panel.                 | WB-WG01                                     |
| 060-camera-cues     | Resolve targets and animate the viewport at authored cues with paint acknowledgments. | The camera must follow the narration and return after paused exploration without blocking audio. | WB-CM04                                     |
| 070-native-effects  | Paint and clear Spotlight and Laser overlays on scheduled media windows.              | Emphasis ends with its sentence, with a 2.5-second maximum for Laser.                            | WB-RT04 and sentence-timing draft, option 1 |
