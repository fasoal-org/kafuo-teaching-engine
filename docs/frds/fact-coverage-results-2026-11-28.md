# Fact coverage on g5.v12 — results (28 Nov 2026)

| Attribute | Value |
|---|---|
| Date | 2026-11-28 |
| Scope | Fact-coverage plan, items F-W1 … F-W5, and its follow-ups A1–A7 |
| Branches | TE `slot-5` (`worktrees/OpenMAIC-5`), from `origin/staging` at `58be392d`; backend `slot-5` (`worktrees/zakrly-backend-5`), from `origin/staging` at `38ce95ee` |
| Status | Implemented and committed locally (15 TE commits: 11 of code and tests, and 4 for this note; 3 backend commits). One independent review (19 findings), one re-check of its fixes (8 more); each real one is fixed with a test (§8). Nothing is pushed or deployed; no CI and no full suite ran (§7). | No paid model call was made: every "after" below comes from tests on the lessons' approved book text, with hand-made "before" slides shaped after the teacher's report. |
| Case | Chemistry lesson 309 «قصة مادتين», approved snapshot 59 (unit 5688 «لماذا ندرس الكيمياء؟», part 1; unit 5693, kind-less, part 2: formation, discovery, measurement methods, Dobson, the unit DU, «ثقب الأوزون») |

## 1. What changed for a lesson

**The goal.** Every fact the book prints in a lesson unit reaches at least one teaching slide, and the facts that can be examined reach a quiz question. Before, a unit counted as taught as soon as one slide cited it.

**g5.v12 only.** Teaching models v7–v11 are byte-identical (§6).

| Where | Before | After |
|---|---|---|
| The plan | One slide could cite a whole unit. Unit 5693 counted as taught with one slide on how ozone forms. | One teaching slide per paragraph group, each naming its printed facts (numbers with units, names, methods, lists, definitions). |
| The plan's check | None. | The facts no slide carries are repaired once an attempt: the book's own sentence is added to the teaching slide of that paragraph (at most 3 a slide); a paragraph with no slide gets one through the existing insert path (at most 8 a round). What is left is recorded (`factCoverage`), never a gate. |
| The written slide | Nothing checked a slide against its own plan: the writer could drop a fact the plan named. | Right after a teaching slide is written, the facts its plan named and its canvas dropped are written once more, with the book's own sentences as the correction (at most 3). What the new canvas still leaves out is recorded (`writtenFactGaps`), never a gate. |
| The review | The reviewer read the slides; nothing checked a fact was taught. | The server states every printed fact no written slide carries (S8). The fix loop regenerates that slide once with the book's sentence, or inserts one slide for a paragraph that has none (at most 8 a run). The AI reviewer gets the same rubric item and the server's list as hints. |
| The check quiz | Written from the model's own questions; on g5.v12 keyed only from the teacher guide's items, and dropped when the guide keyed nothing. | Each unit of the quiz's lesson part that no keyed item tests adds its most askable printed fact as a reference (a second one where the planned question count has room). The quiz asks one question a reference, never fewer. The approved answer is the fact as the book prints it, checked by code exactly as a book item's answer (A-32). A unit left untested is named in the run's one regeneration, then recorded (`QUIZ_UNIT_NOT_TESTED`). |

## 2. Lesson 309, before and after

Read from `tests/teaching-package/generation-runner-kafuo.test.ts`, `book-fact-repair.test.ts`, `package-review-fact-coverage.test.ts` and `check-quiz-keys.test.ts`, on the real approved text of snapshot 59.

**The teacher's three points (the case), before and after.**

| The teacher's point | Before | After |
|---|---|---|
| «دور الكيمياء في رفاهية الحياة»: refrigeration, air conditioning, sunscreen creams (unit 5688) | One slide named the comfort of life without what chemistry does for it; 4 of the paragraph's printed facts were on no slide. | The slide gains the book's own sentences (the plan's repair, then the review). The check reads «الراحة», «الرفاهية», «التبريد», «الثلاجات», «المكيفات» and «الكريمات» as printed facts of the unit. |
| How ozone is measured, and by which methods (unit 5693) | One slide on how ozone forms passed for the whole unit. | One slide a paragraph group: the repair inserts 7 slides and leaves no fact missing. The slides name «أجهزة موجودة على الأرض», «بالونات», «أقمار اصطناعية», «صواريخ» and «مطياف بريور». |
| The scientist Dobson and the unit DU (300 DU is normal, 125–200 DU over Antarctica) | On no slide. | Slides name «دوبسون», «300 دوبسون (DU)», «DU» and «125-200 DU». The part-2 check quiz asks a question keyed on «300 دوبسون (DU)» and one on «دوبسون». |

**The plan.** With the real text of unit 5693 on a run whose one slide on it is about how ozone forms:

- before: 1 slide on the unit; the facts of six of its seven paragraph groups are on no slide;
- after: the one repair round inserts 7 slides (one per paragraph group) and leaves nothing missing: `factCoverage = { checked: 16, inserted: 7, amended: 0, missing: [] }`. The key points of the new slides name «دوبسون», «300 دوبسون (DU)», «بالونات», «أقمار اصطناعية», «مطياف بريور».

**A slide that teaches its paragraph.** The slide on 5688 «لماذا ندرس الكيمياء؟» that names the comfort of life without what chemistry does for it gains three book sentences, verbatim: «وتوفر دراستها الكثير من الراحة والرفاهية للناس.», «ومن ذلك استعمالها في التبريد، كما في الثلاجات التي تستعمل في حفظ الأطعمة من التلف، والمكيفات في المنازل والمدارس وأماكن العمل.», «كما تُعنى الكيمياء بصناعة الكريمات التي تستعمل في الوقاية من بعض أشعة الشمس الضارة.» The rest of that paragraph's facts are left for the review (the cap).

**The written slides.** On a Stage shaped after the teacher's report (a cover; the 5688 slide; the one formation slide on 5693; a check quiz), the review's word-for-word check states 47 facts no written slide carries: 4 on the 5688 slide (it is regenerated once with the book's sentences) and the facts of the paragraph groups of 5693 with no slide («دوبسون», «300 دوبسون (DU)», «أجهزة موجودة على الأرض», «بالونات», «أقمار اصطناعية», «صواريخ», «مطياف بريور», …), for which the fix loop inserts one slide per paragraph, after the unit's last slide, in book order. A fact the narration only says is taught.

**In the run itself (A4).** A slide of 5693 whose plan carries «… وهي 300 دوبسون (DU)» and whose canvas drops the unit is rewritten once, its correction `- «…»`, the book's own sentence; the narration is then written from the new canvas. Written without the unit again, it is still one rewrite and the missing facts are recorded on the plan entry (`classroom-generation-written-facts.test.ts`).

**The check quiz of part 2.** The lesson has no keyed teacher guide in the pilot data, so on g5.v12 its check quiz was dropped. It is now written from references: `FACT_1` «90%» (unit 5691), `FACT_2` «300 دوبسون (DU)» (unit 5693), then a second fact of each where the planned count has room — «المخلوقات الحية» and «دوبسون». A question's correct option must be the fact as printed; «300 وحدة دوبسون» is refused as a paraphrase.

## 3. The fact check against a hand check

**The run (A7).** `extractUnitFacts` (A2) was run again on the five test lessons, read fresh and read-only from `kafuo_s5_pilot` on 28 Nov 2026: chemistry 309 (snapshot 59), 349 (79), biology 310 (45), maths 329 (61) and 334 (66). The text is byte-identical to the fixtures the tests read, and A2 prints exactly what the module prints on each unit. The lessons have 22 fact units (a required concept unit of a lesson part, 200 characters or more), and A2 prints 158 facts on them. All 158 are the book's own words: 124 are a literal part of the text, 18 are the same with a formula or a unit rendered from LaTeX (`O_3` → O₃, `1085^\circ C` → 1085 °C), and 16 are a definition whose bold term is joined to its sentence.

`tests/fixtures/fact-coverage/hand-check.json`: every fact the extractor prints, read by hand against each unit's text. Precision = printed facts ÷ everything it prints; recall = printed facts ÷ (printed facts + facts the hand check found and it missed), over the units the check reads.

| Lesson | Subject | Fact units | Facts extracted | Precision | Recall | Hand-checked in the units read | Outside the units read |
|---|---|---|---|---|---|---|---|
| 309 | Chemistry | 5 | 55 | 98 % (54/55) | 77 % (54/70) | 71 | — |
| 349 | Chemistry / Biology | 9 | 58 | 100 % (58/58) | 75 % (58/77) | 77 | — |
| 310 | Chemistry / Biology | 5 | 39 | 100 % (39/39) | 58 % (39/67) | 67 | — |
| 329 | Maths | 1 | 1 | 100 % (1/1) | 25 % (1/4) | 4 | 10 concept facts, 7 of exercises |
| 334 | Maths | 2 | 5 | 100 % (5/5) | 29 % (5/17) | 17 | 8 concept facts |

- The one false positive on the five lessons is 309's «المخلوقات الحية».
- **20 facts a lesson.** The sciences were hand-checked whole (71, 77 and 67 facts). The maths lessons print fewer than 20 in the units the check reads (4 and 17), so each was read whole there and then beyond: 21 and 25 facts for the two lessons. The maths hand check was corrected in the doing: the first one counted 3 and 9, and one "missed" fact of 329 sat in a unit the check never reads.
- A missed fact is a fact the checks never see: it is neither repaired nor reported. The AI reviewer's S8 is the second net for it.
- Known limits of the matcher: a synonym is not a match («اصطناعية» printed, «الصناعية» written reads as missing, and the slide is regenerated with the book's sentence — harmless, one regeneration).

**Maths: what the hand check found.** Maths does not flood (1 and 5 facts), but not because a maths lesson prints few facts. The check reads almost none of a maths lesson's named results:

1. **By shape, the extractor reads none of them.** A theorem with a numbered label («1.6 نظرية تطابق المكملات: …»), a property heading («خاصية التماثل للتطابق»), a postulate name («مسلمة المنقلة»), a definition with «هو» («التبرير الاستقرائي هو تبرير …») and a bare theorem statement («جميع الزوايا القائمة متطابقة») all print nothing: 0 of 8 shapes tried. It reads a term after «يُسمى» and a number with its unit.
2. **Unit 6359 of 334 prints nothing.** It is a key concept of 994 characters with five numbered theorems, and it is in scope.
3. **The scope leaves out the rest.** In the maths template a lesson's concept development, its theorems and its study guidance are `supporting` units: 329's «التخمين» (6190) and «برهان» (6201), 334's theorems 1.3 and 1.4 (6345) and the vertical-angles theorem inside a check (6353). Two key-concept postulates are under 200 characters (329's 6202, 334's 6343). `outOfScope` in the fixture lists them: 10 facts for 329 and 8 for 334.

A precision of 100 % on 1 and 5 facts is no evidence. On a maths lesson the fact check covers a «يُسمى» term and degree numbers today; its theorems and postulates are repaired by nobody but the reviewer.

## 4. Per item

| Item | Status | What was done | Acceptance |
|---|---|---|---|
| F-W1 planner rule | Done | TE `BOOK_PART_RULES` and the backend's `g5_v12.py` carry the same words: one slide per paragraph group, its printed facts named. The parts list and the unit markers name the paragraph count. | The planner-prompt test on 309's real book shows the rule on v12 and not on v11; the coverage gate passes a plan giving 5693 three slides. Backend: the v7–v11 stage texts are pinned by hash and unchanged. |
| F-W2 deterministic gate | Done | The pure module (`book-fact-coverage.ts`) extracts and matches the facts; `findFactGaps` names `{ unitId, fact, groupIndex }`; one repair round on the plan (insert only when the paragraph has no slide); the record on the attempt. **The written slide (A4, `a1643de9`):** right after a teaching slide's content is written, the facts its plan named and its canvas dropped are rewritten once in the generation run, through the pipeline's existing single-scene regeneration, with the book's own sentences as the correction; what is still missing is recorded (`writtenFactGaps`), never a gate. The review's fix loop stays as the second net. | Acceptance on 309 (§2). A4: the writer drops «300 DU» from a slide whose plan carries the book's sentence, and there is exactly one regeneration, its correction that sentence. |
| F-W3 AI reviewer | Done | Rubric item **S8** in `package-review-v12` only (S6 was the brief's example; S6 is taken). Severity high when the fact could be examined. Its fix may add the fact to the slide or add one slide through the insert path; the "must not add slides" rule is relaxed for S8 alone. The server states S8 findings on the written slides and the reviewer reads them, with the plan's record as hints. | A reviewer-input test on 309 shows the S8 item and the hints on v12 only; on v11 there is no S8, no fact block and no stated finding. The fix loop adds a slide for an S8 finding (one per paragraph, after the unit's last slide). |
| F-W4 quiz coverage | Done | Printed facts as references; the writer sentence; `QUIZ_UNIT_NOT_TESTED`; one regeneration; a non-blocking record on the attempt; the same references in a regeneration. | 309's part-2 quiz has questions keyed on «300 دوبسون (DU)» and «دوبسون». |
| F-W5 independent review | Done | One read-only reviewer over both ranges (19 findings), and one re-check of the fixes (8 more: one it introduced itself); each real one fixed with a test (§8). | — |

Decisions kept: no extra paid call in a check itself; repairs use the existing insert and regeneration paths (with a bound of 8 paragraph groups a plan round and 8 slides a review run); facts only from the approved book text (the repair adds the book's own sentence, a quiz key is the fact as printed, exactly — a paraphrase is refused); opening boxes and `ignore` units are out of scope; a unit's own figure captions count as its text.

## 5. Commits

**Teaching Engine** (`worktrees/OpenMAIC-5`, branch `slot-5`, 15 commits on `origin/staging` `58be392d`: 11 of code and tests, and 4 for this note):

| Commit | Item |
|---|---|
| `45535622` | F-W1: the planner rule, the paragraph count in the parts list and the markers |
| `a07ebdb6` | F-W2: the pure module (extraction, normalisation, matching, the hand-check pins) |
| `877e88ba` | F-W2: the one repair round on the plan, and the record |
| `e43140e9` | F-W3 and the written-text check: S8, the server's findings, the fix loop's insert, the insertion service's `factGroup` |
| `85c89719` | F-W4: printed facts as check-quiz references, `QUIZ_UNIT_NOT_TESTED`, the review and the fix loop; generation `0.3.20` |
| `fe2f9dd4` | F-W5: the independent review's fixes, each with a test |
| `cf087f2f` | F-W5: this note |
| `5258aad5` | F-W5: the re-check's fixes, each with a test |
| `b9ea06a0` | A1: the v12 planner rule is the agreed sentence itself, word for word |
| `e73a3e9c` | A2: `extractUnitFacts` and `factTaught`, a thin surface over the one extractor and matcher |
| `a1643de9` | A4: the written slide's dropped facts are rewritten once in the run, and recorded when still missing |
| `70ca7089` | A7: the hand check of the maths lessons, read whole; its recall with it |

A3 (the fact gate on the plan and its one repair), A5 (the reviewer item) and A6 (the quiz coverage) needed no commit: all three were already on the branch — A3 from `877e88ba`, A5 from `e43140e9`, A6 from `85c89719`, each with the review's fixes — and their acceptance was run again against it (§7). A5 was assigned to slot-4, which has none of this work; it was closed on this branch instead, and slot-4 was left as it was.

**Backend** (`worktrees/zakrly-backend-5`, branch `slot-5`, 3 commits on `origin/staging` `38ce95ee`):

| Commit | Item |
|---|---|
| `47da80ba` | F-W1: the v12 planner words, with the v7–v11 stage texts pinned |
| `21721806` | The Agent API's evaluation check reads `SLIDE_NOT_INSERTED` as a teacher decision |
| `79f776c2` | A1: the v12 planner rule is the agreed sentence itself, word for word; v7–v11 pinned unchanged |

## 6. Byte identity of v7–v11

- **Backend flows.** 45 flows fingerprinted before and after `47da80ba`: exactly one differs, the g5.v12 teaching flow (sha256 `f45e3e36…` → `726be6c9…`, 8235 → 8515 characters). v7–v11 are identical, and `tests/unit/teaching_engine/test_g5_v12_paragraph_groups.py` pins their stage texts.
- **TE prompts and requests.** The pinned tests pass unchanged: `kafuo-request` (70), `learner-first-model` (13), `book-coverage` (15), `book-coverage-v8` (54), `book-part-placement` (24), `book-part-rules-v12` (49), and `generation-runner-kafuo`'s "g5.v11 is unchanged".
- **A4.** The written-slide check hangs on an input the runner sets under the v12 book-part gate only; `generation-runner-kafuo` pins that g5.v11 is handed none, and the pipeline's test pins that a run without it writes the canvas as given, in one prompt. No prompt template, package or backend file changed.
- **The reviewer rubric.** sha256 of `package-review-v1`, `-v2` and the g5.v11 rubric are pinned in `package-review-v12-figures.test.ts` and unchanged: `e6d48f61…`, `72f0be06…`, `20760c0d…`.
- **The quiz prompt.** The generation package's prompt golden (`scene-prompt-golden.test.ts.snap`) is byte-unchanged: a quiz written without the book context, which is every model before g5.v12, renders as before. The new sentence is a sibling `{{#if}}` block — the template renderer nests no conditional; a nested block leaked a literal `{{/if}}` into every such prompt, and the golden caught it.

## 7. Tests and static checks

At most 3 test files a command; no full suite, by rule. `vitest` 4 has no `--collect-only`: each selection was sized with `vitest list` first.

**F-W1 and F-W2 (the earlier commands).** Three TE commands of 80, 190 and 81 tests, and three backend commands of 57, 64 and 79 tests (200). The files and their counts: `fact-coverage-planner-rule` 7, `kafuo-request` 70, `learner-first-model` 13, `book-coverage` 15, `book-coverage-v8` 54, `classroom-generation-planner-reask` 12, `book-part-placement` 24, `book-part-rules-v12` 49; `book-fact-coverage` 30; `book-fact-repair` 6 with `book-coverage-repair` 31 (67); `generation-runner-kafuo` 109; `book-part-rules-v12`, `correction-insert-book-slide` 14 and `plan-inserted-slide` 13 (76). Backend `test_g5_v12_paragraph_groups.py` 7.

**F-W3 and F-W4 (this sitting).** One line a command:

| Files | Tests |
|---|---|
| `package-review-v12-figures`, `package-review`, `package-review-v2` | 79 |
| `package-review-v11`, `package-review-fix-loop`, `package-review-dead-ends` | 101 |
| `package-review-page-names`, `package-review-freshness`, `question-review` | 52 |
| `scene-insertion-book-part`, `scene-insertion-route`, `scene-insertion-store` | 59 |
| `package-review-fact-coverage` (19), `scene-insertion-book-part` (10) | 29 |
| backend `test_evaluation_checks.py`, `test_evaluation_model_step.py`, `test_agent_evaluations.py` | 111 |
| package `source-unit-context`, `scene-prompt-golden`, `template-unconditional-golden` | 25 |
| `check-quiz-keys` | 19 |
| `classroom-generation-bank-quiz` | 21 |
| `generation-runner-kafuo` | 111 |
| `regenerate-one-scene`, `scene-regeneration-route`, `check-quiz-keys` | 112 |
| `generation-runner-kafuo`, `check-quiz-keys`, `regenerate-one-scene` | 188 |
| `classroom-generation-bank-quiz`, `package-review-fact-coverage` (22), `package-review-fix-loop` | 87 |
| `package-review-v12-figures`, `package-review-dead-ends`, `package-review-v11` | 100 |
| `book-fact-coverage`, `book-fact-repair`, `fact-coverage-planner-rule` | 43 |
| `kafuo-request`, `learner-first-model`, `book-part-rules-v12` | 132 |
| `book-coverage`, `book-coverage-v8`, `book-part-placement` | 93 |
| `correction-insert-book-slide`, `plan-inserted-slide`, `scene-insertion-book-part` | 37 |
| `classroom-generation-guide-answers`, `question-review`, `agent-book-review` | 70 |
| `package-review`, `package-review-v2`, `package-review-page-names` | 45 |
| `lifecycle`, `scene-regeneration-route`, `package-review-freshness` | 116 |

After the review's fixes (`fe2f9dd4`):

| Files | Tests |
|---|---|
| `package-review-fact-coverage` (30), `package-review-fix-loop`, `package-review-dead-ends` | 107 |
| `package-review-v12-figures`, `package-review-v11`, `package-review` | 97 |
| `check-quiz-keys` (20), `regenerate-one-scene`, `scene-regeneration-route` | 113 |
| `book-fact-coverage` (32), `book-fact-repair` (9), `fact-coverage-planner-rule` | 48 |
| `book-coverage-repair`, `correction-insert-book-slide`, `plan-inserted-slide` | 58 |
| `kafuo-request`, `learner-first-model`, `book-part-rules-v12` | 132 |
| `package-review-v2`, `package-review-freshness`, `package-review-page-names` | 33 |
| package `source-unit-context`, `scene-prompt-golden`, `template-unconditional-golden` | 25 |
| `classroom-generation-guide-answers`, `question-review`, `agent-book-review` | 70 |
| `generation-runner-kafuo` (113), `classroom-generation-bank-quiz` (22), `book-fact-repair` | 143 |

After the re-check's fixes (`5258aad5`):

| Files | Tests |
|---|---|
| `check-quiz-keys` (22), `book-fact-coverage` (32), `package-review-fact-coverage` (30) | 84 |
| `package-review-fix-loop`, `package-review-dead-ends`, `package-review-v12-figures` | 120 |
| `book-fact-repair` (9), `fact-coverage-planner-rule`, `book-coverage-repair` | 47 |
| `classroom-generation-bank-quiz` (22), `regenerate-one-scene`, `scene-regeneration-route` | 115 |
| `generation-runner-kafuo` (113), `package-review-v11`, `package-review` | 167 |
| `kafuo-request`, `learner-first-model`, `book-part-rules-v12` | 132 |
| `book-coverage`, `book-coverage-v8`, `plan-inserted-slide` | 82 |
| `correction-insert-book-slide`, `package-review-v2`, `package-review-freshness` | 38 |

After A4 (`a1643de9`), every test file that imports a changed module, and the files that pin the requests and gates around them (40 files, sized first with `vitest list`: 877 cases); one line a command:

| Files | Tests |
|---|---|
| `classroom-generation-written-facts` (4), `classroom-generation-bank-quiz` (22), `classroom-generation-guide-answers` (13) | 39 |
| `classroom-generation-governed-failures` (10), `classroom-generation-planner-reask` (12), `classroom-generation-outline-reroll` (7) | 29 |
| `book-fact-coverage` (36), `book-fact-extractor` (21), `package-review-fact-coverage` (30) | 87 |
| `generation-runner-kafuo` | 115 |
| `exact-flow` (17), `flow-problem-details` (8), `submit-book-rules` (15) | 40 |
| `kafuo-request` (70), `learner-first-model` (13), `book-part-rules-v12` (49) | 132 |
| `classroom-generation-action-repair` (2), `classroom-generation-governed-flow-context` (2), `classroom-generation-outline-gate` (21) | 25 |
| `classroom-generation-retry` (12), `classroom-generation-sink` (11), `classroom-generation-source-visual-resolution` (2) | 25 |
| `classroom-generation-source-visuals` (23), `classroom-generation-speech-register` (12), `classroom-generation-subject-routing` (29) | 64 |
| `classroom-generation-teaching-skills-persistence` (2), `governed-flow-context` (7), `outline-answer-capture` (2) | 11 |
| `routed-call-options` (2), `learner-first-narration` (22), `agent-correction-routes` (20) | 44 |
| `book-fact-repair` (9), `check-quiz-keys` (22), `correction-routes` (62) | 93 |
| `generate-route` (49), `generation-correction` (33), `routed-plan-review-call` (4) | 86 |
| `generation` (39), `scene-narration-audio` (20), `submit-skill-gate` (28) | 87 |

The follow-ups A5–A7, 28 Nov 2026 (sized first with `vitest list`):

| For | Files | Tests |
|---|---|---|
| A5, the reviewer item | `package-review-fact-coverage` (30), `package-review-v12-figures` (43), `package-review-fix-loop` (44) | 117 |
| A5 | `package-review-v11` (24), `package-review-v2` (6), `package-review` (30) | 60 |
| A6, the quiz coverage | `check-quiz-keys` (22), `classroom-generation-bank-quiz` (22), `generation-runner-kafuo` (115) | 159 |
| A6 | package `source-unit-context`, `scene-prompt-golden`, `template-unconditional-golden` | 25 |
| A7, the maths hand check (`70ca7089`) | `book-fact-coverage` (36), `book-fact-extractor` (21) | 57 |

A7's static checks on its two changed files: `tsc --noEmit` at the same 69, all under `packages/`; `eslint` 0 errors; `prettier --check` clean. No UI text changed, so `check:i18n-keys` was not needed.

Static checks on every changed file: `tsc --noEmit` — 69 errors, all the known ones under `packages/`, none elsewhere; `eslint` — 0 errors (the warnings are pre-existing); `prettier --check` clean; `node scripts/check-package-version-bumps.mjs 58be392d` passed (generation `0.3.20`); backend `ruff check` on its two files passed. No UI text changed, so `check:i18n-keys` was not needed.

**Not run:** the `.pg.test.ts` files (they need a database), CI, and any full suite. The merge gates stay pending.

## 8. Independent review

One read-only reviewer (`general-purpose` agent) read both ranges from the code, with the requirements and none of the author's conclusions. It reported 2 HIGH, 8 MEDIUM and 9 LOW findings, and listed what it checked and found correct (v7–v11 bytes on every path, logging, the wire, the insertion digest, the template's conditionals, the non-blocking records, the rollback).

**Fixed in `fe2f9dd4`, each with a test:**

| Finding | What was wrong | The fix |
|---|---|---|
| H1 | A check quiz asked at most its planned count of questions, so a part whose references outnumbered it could never test each of its units — and the run paid a regeneration that could not succeed. | One question a reference, whatever the plan said; a unit's second fact is a reference only where the planned count has room beyond one question a unit. |
| H2 | When the insert planner failed, the fallback built the unit's whole text as a slide, once per paragraph group — six identical slides for 5693. | A group's fallback slide is built from its own lines. |
| M1 | The reviewer's own S8 with no slide was refused by the insertion service for a unit that already had a slide. | Its paragraph is read from its quote; every such slide is a fact slide for the service. |
| M2 | An insertion was saved only at its slide's re-check, so a run evicted before it asked for it again; a still-running insertion or a lost lease read as a refusal. | Saved at once; a resumed run finds and only re-checks the slide an earlier run inserted; what a run cannot judge waits for the next press. |
| M3 | An orientation or a check slide could be the slide that gained the book's sentences, or the anchor of a new one. | Only teaching slides are. |
| M4 | The plan's repair round ran again on every corrected-plan resume, over a person's edit. | Once an attempt (marked when its plan is kept). |
| M5 | The quiz writer's new line reached every g5.v12 quiz, an attempt quiz too. | An explicit option, set for a keyed check quiz only. |
| M6 | A re-check's S8 could roll a valid fix back, and repeat a fact the server states elsewhere. | It is a finding of its own; a duplicate is dropped. |
| M8 | Nothing bounded the insertions. | 8 paragraph groups a plan round; 8 slides a review run. |
| L1–L9 | A substring match; a distractor counted as testing; a press could not fix an orphan; two findings of one quiz collapsed; the owner search ignored the plan; an unprinted quote was called the book's; no re-check closed a fact on the reviewer's silence; a check's question lines counted as paragraphs; a phrase could span two slides. | Each fixed as the reviewer advised. |

**Kept as a design choice — M7.** A fact's key is the fact as printed, exactly: «300 DU» does not verify «300 دوبسون (DU)», and «٩٠٪» does not verify «90%». The alternative (typing numbers, with the comparator's tolerance and units) would let a wrong unit verify, and a unit alias could fail the same way; the key being the book's own words is the safer side of F-4. A question refused for its key is recorded as untested and regenerated once.

**Found while testing, and fixed:** a stated fact that the regenerated slide carried was left `STILL_WRONG` when the re-check reported an unrelated S8. A server-stated finding is now decided by its word-for-word re-check alone.

**The re-check (`5258aad5`).** The same reviewer then read the fix commit once, from the code. Its verdict: 12 findings fixed, 3 fixed in part (H1, M2, L9), M7 kept by design and agreed to leave no correctness defect. It found 8 defects the fix commit had left or introduced, each fixed with a test:

| Finding | What was wrong | The fix |
|---|---|---|
| N1 (HIGH) | A check quiz whose part had a fact unit printing no fact a question can be keyed on threw while building its references — in the run, outside any catch. | Such a unit adds nothing. |
| N2 (MEDIUM) | The slide a resumed review found as an earlier run's insertion was listed twice; the second listing was regenerated with an empty instruction. | Listed once; a slide with nothing left open is skipped. |
| N3 | With facts the quiz's question count could exceed its references, a spare question that is dropped and paid for again. | The count is the references' own. |
| N4 | The fallback slide read its paragraph from another grouping of the unit's text. | The paragraph's own text, as the fact check grouped it, is carried on the gap. |
| N5 | A phrase could still cross two slides through the one word a phrase may skip; the test could not fail. | The slide's end is never that word. |
| N6 | An insertion refused because the Stage kept changing read as final. | It waits for the next press. |
| N7 | On a corrected-plan resume the record of missing facts was the first run's. | It is the live one. |
| N8 | A hold that waited for no figure was recorded as a figure hold; a transition could be the anchor of a new slide. | A plain re-check; never a structural anchor. |

**Accepted residual (N7, second half).** The repair round is marked once an attempt has kept a repaired plan. A plan of a *later* run of the same attempt that never had the round would then go without it, its missing facts recorded. That needs a second generation run in one attempt, which the runner does not do today (`MAX_GENERATION_RUNS = 1`); it is noted here for if that changes.

The reviewer also confirmed, from the code: v7–v11 bytes unchanged on every new path, no lesson text in any new log line, `packageReviewWire` still keeping the TE-only fields off the wire, and the extra `decidedByRecheck` fix correct.

## 9. What an owner sees

- **More slides.** A unit with several paragraph groups gets one slide per group: 309's unit 5693 goes from 1 slide to 7. A long lesson grows by the number of its paragraph groups.
- **Quiz questions from printed facts.** On g5.v12 a check quiz asks at most two fact questions for each unit of its lesson part that the teacher guide does not key. A lesson with no keyed guide keeps its check quiz when its units print facts (it was dropped before). The key is the fact as printed; a distractor is the model's own, as for a keyed item.
- **New findings and reasons.** The review can report `S8` (a printed fact taught nowhere) and `QUIZ_UNIT_NOT_TESTED` (a unit's facts no question tests); a fix can end `FACT_SLIDE_INSERTED`; a refused insertion leaves `SLIDE_NOT_INSERTED` (the teacher's; a press does not pay for it again).
- **Prompt sizes.** The planner rule adds 280 characters to the g5.v12 teaching flow. The reviewer's v12 system prompt gains about 810 characters (the S8 rule and its two relaxations); a first review adds one fact block after the slides: 390 characters plus at most 60 lines a list. The quiz writer gains one sentence, g5.v12 only.
- **Paid calls.** No check calls a model. A repair is bounded: at most 8 paragraph groups a plan round and 8 slides a review run get an inserted slide (the rest wait for the next press or the reviewer); one regeneration per flagged slide, one per flagged quiz, and at most one re-review of each. The plan's repair round runs once an attempt. In the run itself, a teaching slide whose canvas drops a fact its plan named is rewritten at most once more (g5.v12); its correction names at most 3 book sentences.
- **A maths lesson is hardly covered by the fact check today (§3).** The extractor reads none of its theorems, postulates or properties, and the maths template keeps many of them in units the check does not read.

## 10. Pending

- CI, the full suites, push and deploy: the owner's.
- M7 (§8): if the owner wants a number fact to verify by its value and unit rather than by its printed words, that is a comparator decision to take deliberately.
- The in-run check (A4) reads the canvas alone, before the narration exists, and its correction names at most 3 book sentences: a slide that drops more is rewritten for three and the rest is recorded. The review (S8) remains the second net, narration included.
- The extractor's recall (§3): 58–77 % on the science lessons. A missed fact is repaired by nobody but the reviewer.
- **Maths recall (A7, §3).** Two decisions are the owner's: (a) whether the extractor reads the shapes a maths lesson prints its named results in (a numbered or labelled theorem, a property heading, a postulate name, a definition with «هو»); (b) which maths units are concept units — a `THEOREM`, a maths `CONCEPT_DEVELOPMENT`, a theorem stated inside a check — and whether a key-concept unit under 200 characters is read (334's postulate 1.11 has 140). Until then, the fact check on a maths lesson covers a «يُسمى» term and its numbers.
