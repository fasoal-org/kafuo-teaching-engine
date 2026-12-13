# Isolated Lesson 214 launcher

Start a pre-provisioned macOS loopback lane with `launcher.py`. The lane has dedicated PostgreSQL databases `zakrly_wave3_lesson214` and `openmaic_wave3_lesson214` in one local cluster, a dedicated Redis listener, and private local storage. Restore only synthetic or owner-reviewed inputs into the isolated stores. Use a private run directory and a disposable Engine checkout with its own installed workspace packages. Build the existing workspace package entries there if the installed artifacts predate the browser exports.

Create a mode-0600 `config.json` under the run directory with these fields.

| Field | Value |
| --- | --- |
| `backendDatabaseUrl`, `backendSyncDatabaseUrl` | The same numeric loopback Backend DSN, with the `postgresql+asyncpg` and `postgresql+psycopg2` schemes respectively |
| `engineDatabaseUrl` | The isolated Engine DSN, with the `postgresql` scheme and a separate local role |
| `redisUrl` | Numeric loopback Redis listener using database 0 |
| `engineOrigin`, `backendEngineOrigin` | Both `http://127.0.0.1:47132` |
| `serviceKey`, `webhookSecret`, `jwtSecret` | Independent random loopback credentials in hex |
| `mfaKey` | A URL-safe base64 encoded, randomly generated 32-byte key |
| `pins` | Object with `actorRef`, `requestDigest`, `limitMicros` and `requestBoundsMicros`. The private probe seeder fills this object. |
| `backendObjectStore` | Owner launch only. Object with `endpoint`, `bucket`, `region`, `accessKey` and `secretKey` for the dedicated loopback object store. Use bucket prefix `wave3-lesson214-`. |
| `reviewedHeads` | Owner launch only. Object with `engine` and `backend`, each the full commit ID from the independent review and owner sign-off. |

Run the following from a clean environment. `BACKEND` points to the Backend checkout and `PYTHON` to its virtualenv interpreter. `NODE` points to the installed Node executable. `LANE` is the private absolute run path and `SCRIPTS` is this directory. Use a fresh lane to avoid mixing logs from separate launches.

```sh
python3 "$SCRIPTS/launcher.py" probe \
  --config "$LANE/config.json" --run-dir "$LANE" \
  --engine-copy "$LANE/engine" --backend-source "$BACKEND" \
  --backend-python "$PYTHON" --node "$NODE"
```

For the admission probe, first copy the three Python scripts and a synthetic local PDF named `lesson214-admission-test-only.pdf` to the lane. The seeder derives the actual g5.v16 Mathematics Flow and Skill policy through Backend functions. It issues a short-lived token for a synthetic system superadmin and writes the semantic digest to the local configuration.

```sh
PYTHONPATH="$BACKEND" "$PYTHON" "$LANE/lesson214_probe_backend.py"
```

In the disposable Engine copy only, change the startup call in `lib/server/instrumentation-node.ts` from `validateSubjectRoutingConfig();` to `validateSubjectRoutingConfig({ enforceable: false });`. This lets the no-key Engine report the unavailable external routes and start. Request admission still runs with `TEACHING_SUBJECT_ROUTING=enforced`. This fixture stops before model or voice dispatch. The real Backend handles authentication, claims the generation command, sends it over HTTP and matches the Engine's attempt. The fixture supplies only the synthetic semantic inputs and a local PDF endpoint. Its source grant returns 404 if reached.

With both local HTTP listeners up, run the probe in a separate local shell.

```sh
PYTHONPATH="$BACKEND" "$PYTHON" "$LANE/lesson214_probe.py"
```

The result includes the guarded Engine's four refusals, persisted Backend and Engine ID agreement, synthetic actor and digest, attempt reservation state and ledger row counts. Stop the launcher with SIGTERM, then stop the dedicated Redis and PostgreSQL processes. Remove the private test data and credentials after keeping the sanitized output.

For the owner's eventual run after independent GE and owner sign-off, prepare a clean disposable Engine Git checkout and a clean Backend Git checkout at the two commits named in the review. Set `reviewedHeads` to those commit IDs. The launcher checks both source roots, worktree changes and HEAD values before it reads the credential file. Keep the Backend working directory `$LANE/backend-runtime` free of dotenv files in both modes.

Use the reviewed route bounds, approved voice, same scoped request and the local source store. Run mode `owner` with the documented `WAVE3_GE_SIGNOFF` value and `--provider-env` pointing to the owner's private, mode-0600 JSON credential file. Only the owner Engine receives those explicit keys. Starting the launcher sends zero generation requests.
