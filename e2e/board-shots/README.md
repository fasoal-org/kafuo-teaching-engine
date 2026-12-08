# Board shots: lecture whiteboard screenshot harness

A developer tool that captures screenshots of the lecture whiteboards of one Stage, as the
staff classroom player renders them. It is an evidence tool, not a test suite.

## What it reads

- `dump-stage-document.sql` reads a Stage's raw stage, outline and scenes straight from the
  database, by Stage id. `board-inventory.sql` reads the same scenes' board actions and
  validation records.
- `capture-boards.spec.ts` opens the staff player and can answer the player's document read
  from such a dump (`BOARD_DOC_FILE`) or from the synthetic fixture (`BOARD_FIXTURE=1`).
- `fixture-long-boards.ts` holds two long boards, of 60 and of 300 operations, served the
  same way (`BOARD_FIXTURE=long`). They are in the expandable format, far higher than one
  sheet: capture them only from a build whose player runs the expandable runtime. The same
  file feeds the deterministic stress tests under `tests/`, so it is type-checked with them.

- `BOARD_RUNTIME=expandable` captures on the expandable runtime of the player. The spec
  then answers the player's stage-meta request itself, in its own browser, with the
  runtime selection an authoring session gets (the server's own answer plus that one
  field). It needs a build whose client reads that selection; no production code reads
  the option. On that runtime a click on a narration line shows the board where the line's
  step starts, so a step is captured after its line has played: by a seek to the next line
  where that shows it, and otherwise by playing the line until its drawings are on the
  board and pausing.

In every case the data is the raw authoring document. No learner projection is applied: the
`wb_*` board actions, the validation records and their evidence are all present. This is
privileged local authoring evidence. It does not show what a student receives.

## Rules of use

- Run it only on a developer machine, against a Teaching Engine running on that machine.
  The harness refuses any origin that is not loopback (`localhost`, `127.0.0.1`, `[::1]`):
  see `loopback-origin.ts`. The check runs when the Playwright config loads and again in
  the spec.
- Use only authorized, isolated fixtures or dumps: the synthetic fixture, or a dump of a
  local development database that you are allowed to read.
- Never run it against staging or production, and never point the SQL files at a staging
  or production database.
- It is never part of CI. It lives outside `e2e/tests`, so the repository's Playwright
  config does not collect it, and no workflow runs it. Do not add it to one.
- Its output never counts as Staff Preview acceptance evidence: the harness can serve the
  document from a file, so it does not exercise the access path a real preview uses.
- Dumps, screenshots and `manifest.json` may contain authored lesson content. Do not commit
  them. Screenshots go to `BOARD_OUT_DIR`; its default is under `docs/`, which git ignores.
  A dump written with `psql -o <file>.json` lands wherever you point it: keep it outside
  the repository or under an ignored folder, and delete it when you are done.

## Limits to know

- The browser guard aborts every non-GET request to the Teaching Engine origin. Requests
  the page makes to other origins are not intercepted.
- Nothing here is linted or type-checked by CI (`e2e/` is outside the root ESLint and
  TypeScript scope).

## Running it

The commands and every environment variable are listed at the top of
`capture-boards.spec.ts`. From the OpenMAIC repository root:

```
BOARD_FIXTURE=1 pnpm exec playwright test e2e/board-shots/capture-boards.spec.ts -c e2e/board-shots/playwright.config.ts
```
