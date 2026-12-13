# Upstream provenance

This package embeds the player of **Whiteboard AI Tutor**.

- Repository: https://github.com/molly554/whiteboard-ai-tutor
- Pinned commit: `cfc65a86cce9add1a16d58d0a1a6a5e3ff0f190e`
- Licence: MIT, `Copyright (c) 2026 Whiteboard AI Tutor contributors`. The licence is kept
  byte-for-byte at `vendor/upstream/LICENSE` and is also the package `LICENSE`.

The files under `vendor/upstream/` are the git blobs of the pinned commit, written with
`git show <commit>:<path>`, so no checkout filter or line-ending conversion touched them. They
keep their upstream paths. They are never edited in place: every change is a patch in
`patches/`, applied by the build.

## What is vendored

The pinned source files of the implementation plan (§3.1, first row): `player/index.html`,
`player/player.css`, `player/widgets/*.js`, `protocol/*`, `lesson-pdf.html`,
`docs/assets/lesson-pdf.*`, `scenarios/*` and `LICENSE`. All of them exist at the pinned
commit. `scenarios/*` includes the folder `scenarios/widgets/`: `scenarios/interactive.json`
points at its four files, and they are the widget conformance fixtures.

Not vendored: `bench/*`, `serve.py` and `results/*` (not shipped), and every other upstream
file.

Known gap, left as found: `lesson-pdf.html` links `docs/assets/gallery.css`, and
`docs/assets/lesson-pdf.js` imports `./review-ui.js` and reads `results/review/results.json`.
None of these is in the pinned set, so the vendored PDF preview is not self-contained. Its
adaptation is planned with the PDF path (TC-15).

## Manifest

One row per vendored file: path under `vendor/upstream/`, size in bytes, SHA-256, and the git
blob id of the file in the pinned commit's tree.

<!-- manifest:begin -->

| Path | Bytes | SHA-256 | Git blob |
| --- | --- | --- | --- |
| `LICENSE` | 1089 | `ed7406a62bcb630f61fef4df17bb1832ac0bcb6dd0404a611f1d17cd606f1c07` | `58e1e3f19ead62933b9744ff118d8e37ce2d5862` |
| `docs/assets/lesson-pdf.css` | 4308 | `837667ef35f9236181ee9e0a6e9a1165f36559277962e1e88bab1b27b490f87e` | `5a12b9ed478bc33acca09bf3a489e4a7b17045ef` |
| `docs/assets/lesson-pdf.js` | 10703 | `c8ce063bf5c9d4dd74387837384b104c78304d2209aafb0863c49191b9024f22` | `9a06feaba0a7459ed176ff3a221e4bad8c7c3ad7` |
| `lesson-pdf.html` | 2650 | `1a4fb8b561bd8c68072919cf17465e0639e7bc80652bb810316b9fbe4800b261` | `850de626f52a3d817911af2c6666be37c46ac24e` |
| `player/index.html` | 43962 | `7a77cf227524c2ef50a92826c5d4a401e3ffdac30c26e6f914825607fdbcfea8` | `cd10146670ce139426805c6e2528f404598b04b6` |
| `player/player.css` | 4135 | `46c5a9a12f3ffb39d6756bd8b5d93d5a3fbec4e10e59331ac270ed1f63468e8f` | `ba16c11be329440b2b691ea13498573a4393c425` |
| `player/widgets/runtime.js` | 7458 | `4f0ed46ef809a78b379b7dcec292e67748606aff342a8064d03dfcafcc2880ef` | `b5a1a6c93475cf75078eb79646f77460c28d3e48` |
| `player/widgets/seasons.js` | 10056 | `2553cfbdccd8688d24cae0b6fe00a07832eabf3c1de1ba0c59f1af95847dfcf4` | `12f2320b6a2d5007dad2e87d13872b0ac96e9e29` |
| `player/widgets/supply-demand.js` | 9443 | `9b603dece7bb01ff102391563b6876cfe6a69853ae63ff69e94f7916e466cccb` | `77ca379af8bd7172c9774efb8377d98b9a4abdab` |
| `protocol/PROTOCOL-v1.1-widgets.md` | 7435 | `34b487fda74dfb1bb0e02e80d5c7f447adc60a27b9a85c9fc39ebfefbacb5366` | `f37efea99e079e08dd68913d4aca6f079f59d949` |
| `protocol/PROTOCOL.en.md` | 3024 | `1e7ff8bbeb5b1357e00ba0f60a16fa669d8250714cb3e95c47b39367a9e74eea` | `2d86fc86e859803d5ba976c8d631bf846fc98c90` |
| `protocol/PROTOCOL.md` | 2922 | `4e51d5dcef2b867adaaf3ab31c4bf994c5eb258a67a71d5b6386e24f5c043f0a` | `50830e9f8fef54443708b29c0fe56d515cd1c120` |
| `scenarios/index.json` | 1927 | `050c08c0f57fd954325f2f6017c1e701476313d862369ddc914e881095f01641` | `043fbbfab716d1a2da6c1eaa28e82b41d7b468e3` |
| `scenarios/interactive.json` | 990 | `b3dc5884325400e2993437d23a263b5653874141fab6c366548c973844dbcbe7` | `141f6e1f9667399e64b676c8f723fbd1460160e5` |
| `scenarios/r1-i1-seasons-distance.json` | 1998 | `c8b6fa52f188cb296643bc0c9753848733bb8e37b19121ca6f01858b064554ff` | `9d52c0e907dc67e6f7d456a7ed82441c70619257` |
| `scenarios/r1-i2-demand-simpler.json` | 2041 | `f2dd2e69bc7ddb38aa54d5cb8e95a69ad2fd063b182c4ae87e3267e4234a9e5f` | `b67609c615a0819cada4547981cf0061fd1c6e32` |
| `scenarios/r1-i3-arrow-meaning.json` | 1150 | `57839eaa344c707b02cbf2e3016f1b888d21e738fd58098355bd24d42f5e7efa` | `65d6879a63a8dc734561e6a5188d3976fde4f505` |
| `scenarios/r1-photosynthesis.json` | 3405 | `544cdf29a235f19c1da2bc72bc26ba62d14b8417403e3eda850b5d3de8143598` | `c609cb788989919bf746c523a6b0ed259cba6b19` |
| `scenarios/r1-pythagoras.json` | 3351 | `9feffe24ba9134cb34d4c935f7f96566689b31bd6c854df47bd9bf312a7be7d3` | `97f6418841f085d040369c2de4d01bbaaf09cfac` |
| `scenarios/r1-quadratic.json` | 3266 | `12d11ed98906c9784960e6dd27761ca2f93e2f2e17753658732eeda897a8381c` | `a1e2c528eefeabe7d8212103e25b5a2eaab3ab6b` |
| `scenarios/r1-seasons.json` | 4438 | `0524df1453c7760bac77cd12b6a690c031d5705bda7635d14d772d8e727378bb` | `af9ab5819fc4454f6598365f9669d8099406f063` |
| `scenarios/r1-supply-demand.json` | 4274 | `152e9cf3c2bf297184b916af7195817b32570945408ef263181d80e744b60206` | `4b7b3461a462151635c600aa3960b4fe6d8e8ed6` |
| `scenarios/state-i1.json` | 1285 | `35bdfe6525f1714620982c36da64090c70be7f13dd1ef2beeb272eebe482aff5` | `84900e0a3e7a8c0cf71761957f389b826815f0cf` |
| `scenarios/state-i2.json` | 2004 | `b927d7179c17f997cee2967b822f690577e6dee1f365e6f7b558c86d10a2ac96` | `c4db9bf73874d7c41b4e174badf30958170c848c` |
| `scenarios/widgets/w1-supply-demand.en.json` | 2106 | `845477dffe02a34bd2401d0e85a19719dc30b112555dd5de26e8e675d61b540c` | `2314916610d17ad128f490ec6dcefc334ec1d19f` |
| `scenarios/widgets/w2-predict-equilibrium.en.json` | 1471 | `5550cca0a9fd5319eb1e89d796d8286b1024eb3aa64006988a23f4df81e00db4` | `4ca49d7837c22797a4f1d3c00be0a9ba9aad0688` |
| `scenarios/widgets/w3-seasons.en.json` | 1993 | `757d40fd5a27ea84e2591a994e941f348f0b2edc57a4364eca64d7014fa4643f` | `e0a1a03a603fb2a340221d8c50ba663eff80b519` |
| `scenarios/widgets/w4-seasons-ask.en.json` | 942 | `2b0b35abf27fd189b7df59c1702043b0677b02751fdf3ae9815217759ccffca0` | `517faef5a80da33d0719def8ff6a46700c77cc2f` |

<!-- manifest:end -->

## How to verify

- In this package: `pnpm exec vitest run test/vendor-integrity.test.ts`. The test checks that
  `vendor/upstream/` holds exactly the files of the manifest, that each has the recorded size,
  SHA-256 and git blob id, and that the package `LICENSE` equals the upstream one. It reads only
  this package's own files.
- By hand, against upstream: in a clone of the repository,
  `git rev-parse cfc65a86cce9add1a16d58d0a1a6a5e3ff0f190e:player/index.html` prints the blob id
  of the table. In this repository, `git hash-object vendor/upstream/player/index.html` prints
  the same id, and `shasum -a 256 vendor/upstream/player/index.html` prints the SHA-256.

To move the pin, write every file again from the new commit's blobs, rewrite this manifest and
the commit above, and run the test. A pin move is never mixed with a patch change.

## The built document

`scripts/build-document.mjs` exports `buildDocument()`. It checks every vendored file against
this manifest, applies the patches of `patches/` in file-name order to in-memory copies,
replaces the stylesheet link of `player/index.html` and its three widget script tags with the
file contents in place, and inserts a notice comment directly after `<!DOCTYPE html>`. The
notice carries the full upstream licence text, the repository URL, the pinned commit and the
names of the applied patches. The build uses Node built-ins only, makes no network request and
adds no timestamp. `buildDocument()` writes no file: it returns the document and its SHA-256.
Run as a script, it prints the document, or writes it to the path given as its one argument.

With zero patches the built page is the upstream page with its four external references
inlined, so it still fetches `../scenarios/index.json` and the lesson files at run time, as
upstream does. The plan replaces those fetches with host-injected steps in patch `010`
(WB-RT01).
