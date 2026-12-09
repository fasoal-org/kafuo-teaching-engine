# Whiteboard runtime conformance

From the OpenMAIC root, list this spec before running it.

```sh
pnpm exec playwright test -c e2e/whiteboard-runtime/playwright.config.ts --list
pnpm exec playwright test -c e2e/whiteboard-runtime/playwright.config.ts
```

Chromium receives the byte-for-byte vendored player and the current built document on an intercepted loopback origin. The harness fulfills requests from the pinned manifest and aborts other requests. It requires the local Chromium installation and starts no app server. The fixture list comes from both upstream indexes, including the interruption and widget lessons.

The reference follows its own scenario loader. The built runtime receives the corresponding program through the C3 bridge, with interruption context delivered as a predecessor. At each step the harness compares board state, ordered object IDs, step-end SVG, and the distinct frames drawn by the player's existing `CAP` capture hook. Idle frames are collapsed. Temporary text clip IDs are canonicalized while their references and geometry stay intact. SVG hashes keep mismatches small enough to locate by fixture, step and output. The final three cases change a stroke width, an arrow head and an erase target to verify that the comparison detects all three regressions.
