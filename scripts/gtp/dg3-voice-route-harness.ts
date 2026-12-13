/**
 * GTP DG3-WP1 T2 — voice route harness CLI. Logic and tests: `dg3-voice-harness-core.ts`,
 * `tests/scripts/gtp-dg3-voice-harness.test.ts`.
 *
 * Dry run (default; free, no network, no key):
 *   npm exec -- tsx --tsconfig tsconfig.json scripts/gtp/dg3-voice-route-harness.ts \
 *     --phase A --routes R1,R2,R3,R4,R5,R6 --set all --takes 2 --speeds 1,0.85,1.15
 *
 * Live run — **COSTS MONEY** (paid TTS calls). Only for an owner-approved owner-batch row
 * (a-DG3-1 Phase A, estimate $0.13–1.10, cap $2), after EV-01 fixed the route list and
 * the `.env.local` key-name check passed (prep §2.2):
 *   npm exec -- tsx --env-file=.env.local --tsconfig tsconfig.json \
 *     scripts/gtp/dg3-voice-route-harness.ts --phase A --routes <EV-01 list> --set all \
 *     --takes 2 --speeds 1,0.85,1.15 --run --cap-usd 2 --owner-yes "<YYYY-MM-DD> a-DG3-1"
 *
 * Output: `scripts/spikes/satts/out/gtp-dg3/<runId>/` (git-ignored): `plan.json`,
 * `payloads.jsonl` (dry run) or `clips/`, `meta/`, `ledger.jsonl` (live run).
 */
import { runHarnessCli } from './dg3-voice-harness-core';

runHarnessCli(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
