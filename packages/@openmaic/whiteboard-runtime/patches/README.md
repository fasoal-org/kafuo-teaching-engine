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

The set is empty today: the build reproduces the upstream page unchanged.
