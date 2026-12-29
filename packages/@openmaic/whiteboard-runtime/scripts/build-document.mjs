/**
 * Builds the Whiteboard runtime document: one self-contained HTML page made from the vendored
 * upstream player (`vendor/upstream/`, never edited in place), the ordered patch set
 * (`patches/`) and a licence notice.
 *
 * 1. Every vendored file is checked against the manifest in `UPSTREAM.md` (size and SHA-256).
 * 2. The patches are applied in file-name order (`010`, `020`, …) to in-memory copies. A patch
 *    must apply exactly; the build stops on the first one that does not.
 * 3. The stylesheet link and the three widget script tags of `player/index.html` are replaced,
 *    in place, by the contents of the files they reference.
 * 4. A comment with the full upstream licence, the repository, the pinned commit and the applied
 *    patches is inserted directly after `<!DOCTYPE html>`, so the doctype stays first.
 *
 * Node built-ins only. No network, no timestamp: the same inputs give the same bytes.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * @typedef {{ name: string, text: string }} Patch
 * @typedef {{ path: string, size: number, sha256: string }} ManifestEntry
 * @typedef {{ html: string, sha256: string, patches: string[], inlined: string[] }} BuiltDocument
 * @typedef {{ from: string | null, to: string | null, hunks: Hunk[] }} FilePatch
 * @typedef {{ oldStart: number, oldCount: number, oldLines: string[], newLines: string[] }} Hunk
 */

export const UPSTREAM_REPOSITORY = 'https://github.com/molly554/whiteboard-ai-tutor';
export const UPSTREAM_COMMIT = 'cfc65a86cce9add1a16d58d0a1a6a5e3ff0f190e';

/** The page that becomes the document, relative to `vendor/upstream/`. */
export const PAGE_PATH = 'player/index.html';

/** The four external references of the pinned page, each replaced in place by its file. */
export const INLINED_RESOURCES = [
  { tag: '<link rel="stylesheet" href="player.css">', path: 'player/player.css', element: 'style' },
  {
    tag: '<script src="widgets/runtime.js"></script>',
    path: 'player/widgets/runtime.js',
    element: 'script',
  },
  {
    tag: '<script src="widgets/supply-demand.js"></script>',
    path: 'player/widgets/supply-demand.js',
    element: 'script',
  },
  {
    tag: '<script src="widgets/seasons.js"></script>',
    path: 'player/widgets/seasons.js',
    element: 'script',
  },
];

/** Optional bridge script placeholder inserted by patch 010 and replaced in place by the compiled bridge. */
export const BRIDGE_TAG = '<script src="kafuo-bridge.js"></script>';
const CLOCK_TAG = '<script src="kafuo-clock.js"></script>';
const STATE_TAG = '<script src="kafuo-state.js"></script>';
const SEMANTIC_RUNTIME_TAG = '<script src="kafuo-semantic-marks.js"></script>';
const GUIDED_RUNTIME_TAG = '<script src="kafuo-guided-board.js"></script>';

// Next explicitly ships the verified inputs via outputFileTracingIncludes.
// Tracing the CLI's variable reads as globs pulls the entire project into each route.
const PACKAGE_ROOT = resolve(
  /* turbopackIgnore: true */ dirname(fileURLToPath(import.meta.url)),
  '..',
);
const VENDOR_DIRECTORY = join(PACKAGE_ROOT, 'vendor', 'upstream');
const PATCH_DIRECTORY = join(PACKAGE_ROOT, 'patches');
const SRC_DIRECTORY = join(PACKAGE_ROOT, 'src');
const DOCTYPE = '<!DOCTYPE html>\n';
const PATCH_NAME = /^(\d{3})-[a-z0-9]+(?:[.-][a-z0-9]+)*\.patch$/;
const MANIFEST_ROW = /^\| `([^`]+)` \| (\d+) \| `([0-9a-f]{64})` \| `([0-9a-f]{40})` \|$/;
const withoutRegions = (source) =>
  source.replace(
    /^[ \t]*\/\/ native-regions:begin\n[\s\S]*?^[ \t]*\/\/ native-regions:end\n/gm,
    '',
  );
const NATIVE_EFFECTS_PATCH = '070-native-effects.patch';
const SEMANTIC_MARKS_PATCH = '090-semantic-marks.patch';
const GUIDED_BOARD_PATCH = '100-guided-board.patch';
const withoutGuidedBoard = source => source.replace(/^[ \t]*\/\/ guided-board:begin\n[\s\S]*?^[ \t]*\/\/ guided-board:end\n/gm,'');
const withoutSemanticMarks = source => source.replace(/^[ \t]*\/\/ semantic-marks:begin\n[\s\S]*?^[ \t]*\/\/ semantic-marks:end\n/gm,'');
/** Links, group marks and tracing. They exist only in the linked board profile. */
const LINKED_BOARD_PATCH = '110-linked-board.patch';
const LINKED_RUNTIME_TAG = '<script src="kafuo-linked-board.js"></script>';
const withoutLinkedBoard = (source) =>
  source.replace(
    /^[ \t]*\/\/ linked-board:begin\n[\s\S]*?^[ \t]*\/\/ linked-board:end\n/gm,
    '',
  );

/**
 * What only the second revision of the linked board has. The first one keeps its bytes, because
 * saved lessons, their evidence and installed apps are bound to its digest.
 */
const withoutLinkedBoard2 = (source) =>
  source.replace(
    /^[ \t]*\/\/ linked-board-2:begin\n[\s\S]*?^[ \t]*\/\/ linked-board-2:end\n/gm,
    '',
  );

/** @param {string | Buffer} data */
function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * The vendored files listed in `UPSTREAM.md`, between the manifest markers.
 * @returns {ManifestEntry[]}
 */
export function readManifest() {
  const text = readFileSync(/* turbopackIgnore: true */ join(PACKAGE_ROOT, 'UPSTREAM.md'), 'utf8');
  const begin = text.indexOf('<!-- manifest:begin -->');
  const end = text.indexOf('<!-- manifest:end -->');
  if (begin < 0 || end < begin) throw new Error('UPSTREAM.md has no manifest block');
  /** @type {ManifestEntry[]} */
  const entries = [];
  for (const line of text.slice(begin, end).split('\n')) {
    if (!line.startsWith('| `')) continue;
    const row = MANIFEST_ROW.exec(line);
    if (!row) throw new Error(`UPSTREAM.md has a malformed manifest row: ${line}`);
    entries.push({ path: row[1], size: Number(row[2]), sha256: row[3] });
  }
  if (entries.length === 0) throw new Error('UPSTREAM.md lists no vendored file');
  return entries;
}

/**
 * Reads every vendored file and refuses any whose bytes differ from the manifest.
 * @returns {Map<string, string>}
 */
function readVendoredFiles() {
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const entry of readManifest()) {
    const bytes = readFileSync(
      /* turbopackIgnore: true */ join(VENDOR_DIRECTORY, ...entry.path.split('/')),
    );
    if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) {
      throw new Error(`vendor/upstream/${entry.path} does not match its manifest checksum`);
    }
    files.set(entry.path, bytes.toString('utf8'));
  }
  return files;
}

/**
 * Every file of `patches/` except its README and hidden files (`.gitkeep`, `.DS_Store`). Any
 * other file must be a correctly named patch: `orderPatches` refuses the rest.
 * @returns {Patch[]}
 */
function readPatchDirectory() {
  return readdirSync(/* turbopackIgnore: true */ PATCH_DIRECTORY)
    .filter((name) => name !== 'README.md' && !name.startsWith('.'))
    .map((name) => ({
      name,
      text: readFileSync(/* turbopackIgnore: true */ join(PATCH_DIRECTORY, name), 'utf8'),
    }));
}

/**
 * Patches in application order: sorted by file name, one patch per order number.
 * @param {Patch[]} patches
 * @returns {Patch[]}
 */
function orderPatches(patches) {
  const ordered = [...patches].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const numbers = new Set();
  for (const patch of ordered) {
    const name = PATCH_NAME.exec(patch.name);
    if (!name) throw new Error(`patches/${patch.name} is not named NNN-short-name.patch`);
    if (numbers.has(name[1])) throw new Error(`two patches share the order number ${name[1]}`);
    numbers.add(name[1]);
  }
  return ordered;
}

/**
 * @param {string} patchName
 * @param {string} header
 * @param {string} prefix
 * @returns {string | null}
 */
function patchPath(patchName, header, prefix) {
  const raw = header.split('\t')[0];
  if (raw === '/dev/null') return null;
  const path = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  if (
    path === '' ||
    path.startsWith('/') ||
    posix.normalize(path) !== path ||
    path.startsWith('..')
  ) {
    throw new Error(`${patchName}: refuses the path ${JSON.stringify(raw)}`);
  }
  return path;
}

/**
 * Parses a unified diff (the format of `git diff`) into per-file hunks.
 * @param {Patch} patch
 * @returns {FilePatch[]}
 */
function parsePatch(patch) {
  const lines = patch.text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  /** @type {FilePatch[]} */
  const filePatches = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('--- ')) {
      if (lines[i].startsWith('@@')) throw new Error(`${patch.name}: hunk without a file header`);
      i += 1;
      continue;
    }
    if (!(lines[i + 1] ?? '').startsWith('+++ ')) {
      throw new Error(`${patch.name}: line ${i + 1} is not followed by a "+++" header`);
    }
    const from = patchPath(patch.name, lines[i].slice(4), 'a/');
    const to = patchPath(patch.name, lines[i + 1].slice(4), 'b/');
    i += 2;
    /** @type {Hunk[]} */
    const hunks = [];
    while (i < lines.length && lines[i].startsWith('@@')) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
      if (!header) throw new Error(`${patch.name}: malformed hunk header ${lines[i]}`);
      const oldCount = header[2] === undefined ? 1 : Number(header[2]);
      const newCount = header[4] === undefined ? 1 : Number(header[4]);
      /** @type {Hunk} */
      const hunk = { oldStart: Number(header[1]), oldCount, oldLines: [], newLines: [] };
      i += 1;
      while (hunk.oldLines.length < oldCount || hunk.newLines.length < newCount) {
        if (i >= lines.length) throw new Error(`${patch.name}: hunk ends early`);
        const line = lines[i];
        const marker = line === '' ? ' ' : line[0];
        const body = line.slice(1) + '\n';
        /** @type {string[][]} */
        const sides =
          marker === ' '
            ? [hunk.oldLines, hunk.newLines]
            : marker === '-'
              ? [hunk.oldLines]
              : marker === '+'
                ? [hunk.newLines]
                : [];
        if (sides.length === 0) throw new Error(`${patch.name}: unexpected hunk line ${line}`);
        for (const side of sides) side.push(body);
        i += 1;
        if ((lines[i] ?? '').startsWith('\\')) {
          // "\ No newline at end of file" applies to the line just read.
          for (const side of sides) side[side.length - 1] = side[side.length - 1].slice(0, -1);
          i += 1;
        }
      }
      if (hunk.oldLines.length !== oldCount || hunk.newLines.length !== newCount) {
        throw new Error(`${patch.name}: hunk line counts do not match its header`);
      }
      hunks.push(hunk);
    }
    if (hunks.length === 0) throw new Error(`${patch.name}: file header without a hunk`);
    filePatches.push({ from, to, hunks });
  }
  if (filePatches.length === 0) throw new Error(`${patch.name}: contains no change`);
  return filePatches;
}

/**
 * @param {string} text
 * @returns {string[]} lines that keep their line feed
 */
function splitLines(text) {
  if (text === '') return [];
  const lines = text.split('\n').map((line) => line + '\n');
  if (text.endsWith('\n')) lines.pop();
  else lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1);
  return lines;
}

/**
 * Applies one patch to the in-memory files. Exact match only: no fuzz, no offset search.
 * @param {Map<string, string>} files
 * @param {Patch} patch
 */
function applyPatch(files, patch) {
  for (const filePatch of parsePatch(patch)) {
    const { from, to } = filePatch;
    if (to === null) throw new Error(`${patch.name}: deleting ${from} is not supported`);
    if (from !== null && from !== to) throw new Error(`${patch.name}: renaming is not supported`);
    const current = from === null ? undefined : files.get(from);
    if (from === null && files.has(to)) throw new Error(`${patch.name}: ${to} already exists`);
    if (from !== null && current === undefined) {
      throw new Error(`${patch.name}: ${from} is not a vendored file`);
    }
    const lines = splitLines(current ?? '');
    let offset = 0;
    let floor = 0;
    for (const hunk of filePatch.hunks) {
      const at = (hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1) + offset;
      const matches =
        at >= floor && hunk.oldLines.every((line, index) => lines[at + index] === line);
      if (!matches) {
        throw new Error(`${patch.name}: hunk @@ -${hunk.oldStart} does not apply to ${to}`);
      }
      lines.splice(at, hunk.oldLines.length, ...hunk.newLines);
      offset += hunk.newLines.length - hunk.oldLines.length;
      floor = at + hunk.newLines.length;
    }
    files.set(to, lines.join(''));
  }
}

/**
 * The licence notice. An HTML comment must not contain "--".
 * @param {string} license
 * @param {string[]} patchNames
 */
function notice(license, patchNames) {
  const body = [
    'Kafuo Whiteboard runtime document, built by @openmaic/whiteboard-runtime.',
    `It contains the Whiteboard AI Tutor player from ${UPSTREAM_REPOSITORY}`,
    `at commit ${UPSTREAM_COMMIT}, with its stylesheet and widget scripts inlined.`,
    `Patches applied in order: ${patchNames.length > 0 ? patchNames.join(', ') : 'none'}.`,
    '',
    'Upstream licence:',
    '',
    license.trimEnd(),
  ].join('\n');
  if (body.includes('--')) throw new Error('the notice cannot contain "--"');
  return `<!--\n${body}\n-->\n`;
}

/**
 * Wraps a file in the element that replaces its tag, refusing content that would end the
 * element early or change how the HTML parser reads it.
 * @param {string} element
 * @param {string} path
 * @param {string} content
 */
function inlineElement(element, path, content) {
  const lower = content.toLowerCase();
  if (element === 'script' && (lower.includes('</script') || content.includes('<!--'))) {
    throw new Error(`${path} contains "</script" or "<!--" and cannot be inlined`);
  }
  if (element === 'style' && (lower.includes('</style') || lower.includes('@import'))) {
    throw new Error(`${path} contains "</style" or "@import" and cannot be inlined`);
  }
  if (element === 'style' && lower.includes('url(') && path !== ARABIC_FONT_PATH) {
    throw new Error(`${path} references a url() and cannot be inlined`);
  }
  return `<${element}>${content}</${element}>`;
}

/**
 * Compiles `src/host-protocol.ts` and `src/bridge.ts` into one classic IIFE script using only
 * Node's built-in type stripper, so the self-contained runtime document has zero external imports
 * and shares the exact R1-09 host-protocol validators.
 * @param {boolean} nativeEffects
 * @param {boolean} nativeRasters
 * @param {boolean} widgetInput
 * @returns {string}
 */
function buildBridgeScript(
  nativeEffects,
  nativeRasters,
  widgetInput,
  regions = false,
  rtlLayout = false,
  longHistory = false,
  semanticMarks = false,
  guidedBoard = false,
  linkedBoard = false,
  linkedBoard2 = false,
) {
  const readSource = (name) => {
    let source = readFileSync(/* turbopackIgnore: true */ join(SRC_DIRECTORY, name), 'utf8');
    if (!semanticMarks) source = withoutSemanticMarks(source);
    if (!linkedBoard2) source = withoutLinkedBoard2(source);
    if (!linkedBoard) source = withoutLinkedBoard(source);
    if (!guidedBoard) source = withoutGuidedBoard(source);
    if (!longHistory)
      source = source.replace(
        /^[ \t]*\/\/ long-history:begin\n[\s\S]*?^[ \t]*\/\/ long-history:end\n/gm,
        '',
      );
    if (!rtlLayout)
      source = source.replace(
        /^[ \t]*\/\/ rtl-layout:begin\n[\s\S]*?^[ \t]*\/\/ rtl-layout:end\n/gm,
        '',
      );
    if (!regions) source = withoutRegions(source);
    if (!widgetInput)
      source = source.replace(
        /^[ \t]*\/\/ widget-input:begin\n[\s\S]*?^[ \t]*\/\/ widget-input:end\n/gm,
        '',
      );
    return nativeRasters
      ? source
      : source.replace(
          /^[ \t]*\/\/ native-rasters:begin\n[\s\S]*?^[ \t]*\/\/ native-rasters:end\n/gm,
          '',
        );
  };
  // Camera framing is owned by the web/native hosts. Keep it out of the
  // embedded ink renderer, including its byte-pinned guided document.
  let source = readSource('host-protocol.ts').replace(
    /^[ \t]*\/\/ host-camera:begin\n[\s\S]*?^[ \t]*\/\/ host-camera:end\n/gm, '',
  );
  if (!semanticMarks) {
    // The seek time added in semantic-marks requires a distributive host type.
    // Its erased source whitespace must retain the previously approved bytes.
    source = source.replace(
      "// Distribute over each variant so a precise seek retains its media time.\ntype FieldsOf<M, K> = M extends { kind: K } ? Omit<M, 'channel' | 'v' | 'kind'> : never;",
      "type FieldsOf<M, K> = Omit<Extract<M, { kind: K }>, 'channel' | 'v' | 'kind'>;",
    );
  }
  // The type stripper preserves source whitespace. Remove the entire extension
  // ranges before compilation so approved legacy artifacts can keep their exact SHA.
  const protocolTs = nativeEffects
    ? source
    : source.replace(
        /^[ \t]*\/\/ native-effects:begin\n[\s\S]*?^[ \t]*\/\/ native-effects:end\n/gm,
        '',
      );
  const bridgeTs = readSource('bridge.ts');

  const protocolJs = stripTypeScriptTypes(protocolTs, { mode: 'strip' }).replace(
    /^export (?=(?:const|let|var|function|async function)\b)/gm,
    '',
  );
  const bridgeJs = stripTypeScriptTypes(bridgeTs, { mode: 'strip' })
    .replace(/^import\s+[\s\S]*?from\s+['"]\.\/host-protocol['"];\s*$/gm, '')
    .replace(/^export (?=(?:const|let|var|function|async function)\b)/gm, '');

  const bundled = [
    '(function () {',
    "'use strict';",
    protocolJs.trimEnd(),
    bridgeJs.trimEnd(),
    ...(widgetInput
      ? [
          readFileSync(
            /* turbopackIgnore: true */ join(SRC_DIRECTORY, 'widget-input-restore.js'),
            'utf8',
          ).trimEnd(),
        ]
      : []),
    "if (typeof window !== 'undefined' && window.__wb) {",
    '  attachWhiteboardBridge(window, window.__wb);',
    '}',
    '})();',
    '',
  ].join('\n');

  // Verify the stripped classic script parses cleanly before inlining it into HTML.
  new Function(bundled);
  return bundled;
}

/** @param {string} filename @param {string} attach @returns {string} */
function buildRuntimeHelper(filename, attach) {
  const source = readFileSync(/* turbopackIgnore: true */ join(SRC_DIRECTORY, filename), 'utf8');
  const scriptJs = stripTypeScriptTypes(source, { mode: 'strip' }).replace(
    /^export (?=function\b)/gm,
    '',
  );
  const script = ['(function () {', "'use strict';", scriptJs.trimEnd(), attach, '})();'].join(
    '\n',
  );
  new Function(script);
  return script;
}

const ARABIC_FONT_PATH = 'assets/fonts/PlaypenSansArabic[wght].ttf';
const KATEX_PATH = 'assets/katex/katex.min.js';
const EXTENSION_FONT_HOOK = 'if(EXT)await EXT.fontReady;';
const EXTENSION_SOURCE_PATH = 'src/ext/cues.ts';

/** @param {string} path @param {string} expected */
function verifiedAsset(path, expected) {
  const bytes = readFileSync(/* turbopackIgnore: true */ join(PACKAGE_ROOT, path));
  if (sha256(bytes) !== expected)
    throw new Error(`Whiteboard runtime asset checksum mismatch: ${path}`);
  return bytes;
}

/** The bundled math faces of the linked board, and the plain symbols they are used for. */
export function linkedMathCss() {
  const face = (name, file, digest) =>
    '@font-face{font-family:"' +
    name +
    '";font-display:block;src:url(data:font/woff2;base64,' +
    verifiedAsset('assets/katex/fonts/' + file, digest).toString('base64') +
    ') format("woff2")}';
  return (
    face(
      'Kafuo Math',
      'KaTeX_Main-Regular.woff2',
      'c2342cd8b869e01752a9321dc17213fc40d4d04c79688c1d43f2cf316abd7866',
    ) +
    face(
      'Kafuo Math Italic',
      'KaTeX_Math-Italic.woff2',
      '7af58c5ec8f132a2ddde9027c6d7814decce4d3b822a11192a42a20e2e973264',
    ) +
    // Stretched fences, roots and large operators keep the math face of the platform.
    'math mn,math mi,math mo:not([fence="true"]):not([largeop]):not([minsize]){font-family:"Kafuo Math",math}' +
    'math mi[data-wb-italic]{font-family:"Kafuo Math Italic",math}'
  );
}

function buildWhiteboardExtensions(
  rtlLayout,
  regions = false,
  semanticMarks = false,
  guidedBoard = false,
  linkedBoard = false,
  linkedBoard2 = false,
) {
  const modules = [
    'cues',
    ...(rtlLayout ? ['frames'] : []),
    'equation',
    'table',
    'connector',
    'transform',
    'image',
    ...(semanticMarks ? ['marks'] : []),
    ...(guidedBoard ? ['guided'] : []),
    ...(linkedBoard ? ['linked'] : []),
  ];
  const sources = modules.map((name) => {
    let ts = readFileSync(
      /* turbopackIgnore: true */ join(SRC_DIRECTORY, 'ext', name + '.ts'),
      'utf8',
    );
    if (!regions) ts = withoutRegions(ts);
    if (!semanticMarks) ts = withoutSemanticMarks(ts);
    if (!linkedBoard2) ts = withoutLinkedBoard2(ts);
    if (!linkedBoard) ts = withoutLinkedBoard(ts);
    if (!guidedBoard) ts = withoutGuidedBoard(ts);
    if (!rtlLayout) {
      ts = ts.replace(/^[ \t]*\/\/ rtl-layout:begin\n[\s\S]*?^[ \t]*\/\/ rtl-layout:end\n/gm, '');
    }
    return stripTypeScriptTypes(ts, { mode: 'strip' }).replace(/^export (?=function\b)/gm, '');
  });
  const script = [
    '(function(){',
    "'use strict';",
    ...sources,
    'const fontReady = document.fonts.load(\'400 40px "Playpen Sans Arabic"\', "العربية").then((faces) => {',
    '  if (!faces.length) throw new Error("Whiteboard Arabic font unavailable");',
    ...(linkedBoard
      ? [
          '  return Promise.all([',
          '    document.fonts.load(\'40px "Kafuo Math"\', "1+2"),',
          '    document.fonts.load(\'40px "Kafuo Math Italic"\', "x"),',
          '  ]).then((math) => {',
          '    if (math.some((face) => !face.length)) throw new Error("Whiteboard math font unavailable");',
          '  });',
        ]
      : []),
    '});',
    'void fontReady.catch(() => {});',
    'window.__wb.setExtensionDriver({',
    '  fontReady,',
    ...(linkedBoard2 ? ['  itemRows: linkedArabicItem,'] : []),
    ...(rtlLayout ? ['  fitEpisodes: fitWhiteboardEpisodes,'] : []),
    ...(linkedBoard2
      ? [
          '  textLayout: (text, font) => {',
          '    const layout = linkedTextLayout(text, font);',
          '    return document.documentElement.dataset.wbItemRows === "item" ? { ...layout, direction: "rtl" } : layout;',
          '  }, arabicRuns: whiteboardArabicRuns,',
        ]
      : [`  textLayout: ${linkedBoard ? 'linkedTextLayout' : 'whiteboardTextLayout'}, arabicRuns: whiteboardArabicRuns,`]),
    '  unseenReference: whiteboardForeignReference, replacement: whiteboardTransformReplacement,',
    ...(linkedBoard
      ? [
          '  semantic: { resolve: resolveWhiteboardMarkTarget, nodes: whiteboardLinkedNodes, text: whiteboardMathText, latex: whiteboardLatexText, count: whiteboardPartCount,',
          '    paths: (op, target, to) => target.linkedPaths?.() ?? whiteboardMarkPaths(op, target, to) },',
          '  linked: { union: linkedUnion, brace: linkedBracePaths, distribution: linkedDistributionPaths, route: linkedRoute, arrow: linkedArrow, clear: linkedClear },',
        ]
      : semanticMarks
        ? ['  semantic: { resolve: resolveWhiteboardMarkTarget, paths: whiteboardMarkPaths },']
        : []),
    ...(guidedBoard ? ['  guided: { equation: drawGuidedEquation, inline: drawGuidedInlineWrite, paint: paintGuidedInk, bounds: guidedInkBounds, inlineClip: guidedPrepareInlineClip, finishInline: finishGuidedInline' + (linkedBoard ? ', range: linkedRange, ink: linkedInk' : '') + ' },'] : []),
    '  builders: { equation: drawWhiteboardEquation, table: drawWhiteboardTable,',
    '    connector: drawWhiteboardConnector, image: drawWhiteboardImage },',
    '});',
    '})();',
  ].join('\n');
  new Function(script);
  return script;
}

/** @param {string} page @param {boolean} rtlLayout */
function extensionResources(
  page,
  rtlLayout,
  regions = false,
  semanticMarks = false,
  guidedBoard = false,
  linkedBoard = false,
  linkedBoard2 = false,
) {
  const fontTag = '<link rel="stylesheet" href="kafuo-arabic-font.css">';
  const katexTag = '<script src="kafuo-katex.js"></script>';
  const extensionTag = '<script src="kafuo-extensions.js"></script>';
  const tags = [fontTag, katexTag, extensionTag];
  if (!tags.some((tag) => page.includes(tag))) return { resources: [], licenses: '' };
  for (const tag of tags) {
    const at = page.indexOf(tag);
    if (at < 0 || page.indexOf(tag, at + 1) >= 0) {
      throw new Error(`${PAGE_PATH} must contain ${tag} exactly once with the extensions`);
    }
  }
  const font = verifiedAsset(
    ARABIC_FONT_PATH,
    '31122f11b6aa8a36a283f95797663a575afffbe2d52b69e496f3a2440942a226',
  );
  const fontLicense = verifiedAsset(
    'assets/fonts/OFL.txt',
    '59440310cc2c539b53c835306f74ac8c01f1ece58bf4c65e556fca275b80a730',
  );
  const katex = verifiedAsset(
    KATEX_PATH,
    '1b68624f8f96870496011de546fad33805b112e1e1c0f7fa675ede6baa47136c',
  );
  const katexLicense = verifiedAsset(
    'assets/katex/LICENSE',
    '766ccc1f306c885aa45542a9846bbd0a505b27a0374f146778171c2254ce18e3',
  );
  const fontCss =
    '@font-face{font-family:"Playpen Sans Arabic";font-style:normal;font-weight:400;font-display:block;src:url(data:font/ttf;base64,' +
    font.toString('base64') +
    ') format("truetype")}' +
    // A linked board fills its measured space: the host maps points and heights on it.
    (rtlLayout && !linkedBoard
      ? '@media(max-width:799px){.boardonly #wrap{padding-inline:clamp(8px,calc(5vw - 12px),28px)!important}}'
      : '') +
    (linkedBoard ? linkedMathCss() : '');
  return {
    resources: [
      {
        tag: fontTag,
        at: page.indexOf(fontTag),
        path: ARABIC_FONT_PATH,
        element: 'style',
        content: fontCss,
      },
      {
        tag: katexTag,
        at: page.indexOf(katexTag),
        path: KATEX_PATH,
        element: 'script',
        content: katex.toString('utf8'),
      },
      {
        tag: extensionTag,
        at: page.indexOf(extensionTag),
        path: EXTENSION_SOURCE_PATH,
        element: 'script',
        content: buildWhiteboardExtensions(
          rtlLayout,
          regions,
          semanticMarks,
          guidedBoard,
          linkedBoard,
          linkedBoard2,
        ),
      },
    ],
    licenses: (
      '\n\nPlaypen Sans Arabic license:\n' +
      fontLicense +
      '\n\nKaTeX license:\n' +
      katexLicense
    ).replace(/-(?=-)/g, '- '),
  };
}

/**
 * Builds the runtime document.
 * @param {{ patches?: Patch[], stepInk?: boolean, longHistory?: boolean, regions?:boolean, nativeEffects?: boolean, nativeRasters?: boolean, widgetInput?: boolean, rtlLayout?: boolean, semanticMarks?: boolean, guidedBoard?: boolean, linkedBoard?: boolean, linkedBoard2?: boolean }} [options] `patches` replaces the contents of `patches/`
 *   (used by the tests to exercise ordering and refusal without writing patch files).
 * @returns {BuiltDocument}
 */
export function buildDocument(options = {}) {
  const pristine = readVendoredFiles();
  const files = new Map(pristine);
  const linkedBoard = options.linkedBoard === true || options.linkedBoard2 === true;
  const guidedBoard = linkedBoard || options.guidedBoard === true;
  const semanticMarks = guidedBoard || options.semanticMarks === true;
  if (semanticMarks) options = {...options, nativeRasters:true, regions:true, widgetInput:true};
  const nativeRasters = options.nativeRasters === true;
  const nativeEffects = nativeRasters || options.nativeEffects === true;
  const patches = orderPatches(
    options.patches ??
      readPatchDirectory().filter(({ name }) =>
        name === LINKED_BOARD_PATCH
          ? linkedBoard
          : name === GUIDED_BOARD_PATCH
          ? guidedBoard
          : name === SEMANTIC_MARKS_PATCH
          ? semanticMarks
          : name === '080-regions.patch'
          ? options.regions
          : nativeEffects || name !== NATIVE_EFFECTS_PATCH,
      ),
  );
  for (const patch of patches) applyPatch(files, patch);

  let page = files.get(PAGE_PATH);
  // Preserve pinned legacy documents. Fit callouts before preparing either
  // the visible steps or the reconstruction used after a seek.
  if (options.rtlLayout && page?.includes(EXTENSION_FONT_HOOK))
    page = page.replace(
      EXTENSION_FONT_HOOK,
      "if(EXT){await EXT.fontReady;episodes=EXT.fitEpisodes(episodes,$('#board'),appendBoardText);}",
    );
  if (page === undefined || !page.startsWith(DOCTYPE)) {
    throw new Error(`${PAGE_PATH} must start with ${JSON.stringify(DOCTYPE)}`);
  }

  // Preserve existing pinned documents for stages without mutable ink. In
  // the dynamic profile, measure collisions once on the expanded step state
  // instead of using lintSim's insertion-time coordinates.
  if (options.stepInk) {
    const init = 'const lint=lintSim(allSteps,true);';
    const capture = 'if(st.episodeId===episodeId){\n        snapshots.push({';
    const pairLoop = 'for(const p of present.values()){\n        if(p===o)continue;';
    for (const hook of [init, capture, pairLoop]) {
      if (page.split(hook).length !== 2)
        throw new Error('Missing or ambiguous whiteboard ink hook');
    }
    const helper = buildRuntimeHelper('step-ink.ts', 'checkStepInk=createStepInkCheck(lint.hard);');
    page = page
      .replace(
        'function lintSim(steps,expandable=false){',
        'function lintSim(steps,expandable=false,stepInk=false){',
      )
      .replace(pairLoop, 'if(stepInk)return;\n      ' + pairLoop)
      .replace(init, () => 'const lint=lintSim(allSteps,true,true);let checkStepInk;\n' + helper)
      .replace(
        capture,
        'if(st.episodeId===episodeId){\n        checkStepInk(present,si+1);\n        snapshots.push({',
      );
  }

  // Locate every tag first, on the page itself, so no inlined content is searched.
  /** @type {Array<{ tag: string, path: string, element: string, at: number, content?: string }>} */
  const located = INLINED_RESOURCES.map((resource) => {
    const at = page.indexOf(resource.tag);
    if (at < 0 || page.indexOf(resource.tag, at + 1) >= 0) {
      throw new Error(`${PAGE_PATH} must contain ${resource.tag} exactly once`);
    }
    return { ...resource, at };
  });

  const hasBridge = page.includes(BRIDGE_TAG);
  const inlined = INLINED_RESOURCES.map((resource) => resource.path);
  if (options.stepInk) inlined.push('src/step-ink.ts');
  const extensions = extensionResources(
    page,
    options.rtlLayout === true,
    options.regions,
    semanticMarks,
    guidedBoard,
    linkedBoard,
    options.linkedBoard2 === true,
  );
  located.push(...extensions.resources);
  inlined.push(...extensions.resources.map((resource) => resource.path));
  const helpers = [
    {
      tag: CLOCK_TAG,
      filename: 'clock.ts',
      attach:
        'window.__wb.setClockDriver(createWhiteboardClock(), computeOpWindowScale, estimateOpUpstreamMs);',
    },
    {
      tag: STATE_TAG,
      filename: 'state.ts',
      attach:
        'window.__wb.setStateDriver({ deliveredWhiteboardEpisodePrefix, locateWhiteboardSentenceBoundary, whiteboardOpSentenceId });',
    },
  ];
  for (const { tag, filename, attach } of helpers) {
    const at = page.indexOf(tag);
    if (at < 0) continue;
    if (page.indexOf(tag, at + 1) >= 0) {
      throw new Error(`${PAGE_PATH} must contain ${tag} at most once`);
    }
    const path = `src/${filename}`;
    located.push({
      tag,
      path,
      element: 'script',
      at,
      content: buildRuntimeHelper(filename, attach),
    });
    inlined.push(path);
  }
  if (semanticMarks) {
    const at = page.indexOf(SEMANTIC_RUNTIME_TAG);
    if(at<0||page.indexOf(SEMANTIC_RUNTIME_TAG,at+1)>=0)throw new Error('Missing or ambiguous semantic runtime tag');
    const path='src/semantic-marks-runtime.js';
    const source=readFileSync(/* turbopackIgnore: true */ join(SRC_DIRECTORY,'semantic-marks-runtime.js'),'utf8');
    const ranged=linkedBoard?source:withoutLinkedBoard(source);
    const content=guidedBoard?ranged:withoutGuidedBoard(ranged);
    new Function(content);
    located.push({tag:SEMANTIC_RUNTIME_TAG,path,element:'script',at,content});
    inlined.push(path,'src/ext/marks.ts');
  }
  if (guidedBoard) {
    const at=page.indexOf(GUIDED_RUNTIME_TAG);
    if(at<0||page.indexOf(GUIDED_RUNTIME_TAG,at+1)>=0)throw new Error('Missing or ambiguous guided runtime tag');
    const path='src/guided-board-runtime.js';
    const source=readFileSync(/* turbopackIgnore: true */ join(SRC_DIRECTORY,'guided-board-runtime.js'),'utf8');
    const content=linkedBoard?source:withoutLinkedBoard(source);
    new Function(content);
    located.push({tag:GUIDED_RUNTIME_TAG,path,element:'script',at,content});
    inlined.push(path,'src/ext/guided.ts');
  }
  if (linkedBoard) {
    const at = page.indexOf(LINKED_RUNTIME_TAG);
    if (at < 0 || page.indexOf(LINKED_RUNTIME_TAG, at + 1) >= 0)
      throw new Error('Missing or ambiguous linked runtime tag');
    const path = 'src/linked-board-runtime.js';
    const source = linkedBoardSource();
    const content = options.linkedBoard2 === true ? source : withoutLinkedBoard2(source);
    new Function(content);
    located.push({ tag: LINKED_RUNTIME_TAG, path, element: 'script', at, content });
    inlined.push(path, 'src/ext/linked.ts');
  }
  if (hasBridge) {
    const at = page.indexOf(BRIDGE_TAG);
    if (page.indexOf(BRIDGE_TAG, at + 1) >= 0) {
      throw new Error(`${PAGE_PATH} must contain ${BRIDGE_TAG} at most once`);
    }
    located.push({
      tag: BRIDGE_TAG,
      path: 'src/bridge.ts',
      element: 'script',
      at,
      content: buildBridgeScript(
        nativeEffects,
        nativeRasters,
        options.widgetInput === true,
        options.regions,
        options.rtlLayout,
        options.longHistory,
        semanticMarks,
        guidedBoard,
        linkedBoard,
        options.linkedBoard2 === true,
      ),
    });
  }
  located.sort((a, b) => a.at - b.at);

  let markup = page;
  for (const resource of located) markup = markup.split(resource.tag).join('');
  if (/<script\b[^>]*\bsrc\s*=/i.test(markup) || /<link\b[^>]*\bstylesheet\b/i.test(markup)) {
    throw new Error(`${PAGE_PATH} references a script or stylesheet this build does not inline`);
  }

  let body = '';
  let cursor = 0;
  for (const resource of located) {
    const content = resource.content ?? files.get(resource.path);
    if (content === undefined) throw new Error(`${resource.path} is not a vendored file`);
    body +=
      page.slice(cursor, resource.at) + inlineElement(resource.element, resource.path, content);
    cursor = resource.at + resource.tag.length;
  }
  body += page.slice(cursor);

  const license = pristine.get('LICENSE');
  if (license === undefined) throw new Error('the upstream LICENSE is not vendored');
  const patchNames = patches.map((patch) => patch.name);
  const html =
    DOCTYPE + notice(license + extensions.licenses, patchNames) + body.slice(DOCTYPE.length);
  if (hasBridge) inlined.push('src/host-protocol.ts', 'src/bridge.ts');
  return {
    html,
    sha256: sha256(html),
    patches: patchNames,
    inlined,
  };
}

/** @type {BuiltDocument | null} */
let cachedRuntimeDocument = null;
/** @type {BuiltDocument | null} */
let cachedNativeEffectsDocument = null;
/** @type {BuiltDocument | null} */
let cachedNativeRastersDocument = null;
/** @type {BuiltDocument | null} */
let cachedNativeWidgetInputDocument = null;

const rtlDocuments = new Map();
const linkedDocuments = new Map();

function linkedBoardSource() {
  return readFileSync(
    /* turbopackIgnore: true */ join(SRC_DIRECTORY, 'linked-board-runtime.js'),
    'utf8',
  );
}

/**
 * Returns the cached approved runtime profile.
 * @param {'default' | 'native-effects' | 'native-rasters' | 'native-widget-input' | 'native-regions' | 'semantic-marks' | 'guided-board' | 'linked-board' | 'linked-board-2'} [profile]
 * @param {boolean} [rtlLayout]
 * @param {boolean} [longHistory]
 * @param {boolean} [stepInk]
 * @returns {BuiltDocument}
 */
export function getRuntimeDocument(
  profile = 'default',
  rtlLayout = false,
  longHistory = false,
  stepInk = false,
) {
  if (profile === 'linked-board' || profile === 'linked-board-2') {
    const key = JSON.stringify([profile, rtlLayout, longHistory, stepInk]);
    // Local previews read the renderer outside the module graph. Replace a stale
    // document in place after an edit, without retaining past versions.
    const revision = process.env.NODE_ENV === 'development' ? sha256(linkedBoardSource()) : null;
    const cached = linkedDocuments.get(key);
    if (cached && cached.revision === revision) return cached.document;
    const document = buildDocument({
      linkedBoard: true,
      linkedBoard2: profile === 'linked-board-2',
      rtlLayout,
      longHistory,
      stepInk,
    });
    linkedDocuments.set(key, { revision, document });
    return document;
  }
  if (profile === 'guided-board') {
    const key=JSON.stringify([profile,rtlLayout,longHistory,stepInk]);
    if(!rtlDocuments.has(key))rtlDocuments.set(key,buildDocument({guidedBoard:true,rtlLayout,longHistory,stepInk}));
    return rtlDocuments.get(key);
  }
  if (profile === 'semantic-marks') {
    const key = JSON.stringify([profile, rtlLayout, longHistory, stepInk]);
    if (!rtlDocuments.has(key)) rtlDocuments.set(key,buildDocument({semanticMarks:true,rtlLayout,longHistory,stepInk}));
    return rtlDocuments.get(key);
  }
  if (stepInk) {
    const key = JSON.stringify([profile, rtlLayout, longHistory, stepInk]);
    if (!rtlDocuments.has(key)) {
      rtlDocuments.set(
        key,
        buildDocument({
          rtlLayout,
          longHistory,
          stepInk,
          nativeEffects: profile !== 'default',
          nativeRasters: profile !== 'default' && profile !== 'native-effects',
          widgetInput: profile === 'native-widget-input' || profile === 'native-regions',
          regions: profile === 'native-regions',
        }),
      );
    }
    return rtlDocuments.get(key);
  }
  if (
    longHistory &&
    ['native-rasters', 'native-widget-input', 'native-regions'].includes(profile)
  ) {
    const key = profile + String(rtlLayout) + '-long';
    if (!rtlDocuments.has(key))
      rtlDocuments.set(
        key,
        buildDocument({
          rtlLayout,
          longHistory,
          nativeRasters: true,
          widgetInput: profile !== 'native-rasters',
          regions: profile === 'native-regions',
        }),
      );
    return rtlDocuments.get(key);
  }
  if (profile === 'native-regions') {
    const key = profile + String(rtlLayout);
    if (!rtlDocuments.has(key))
      rtlDocuments.set(
        key,
        buildDocument({ rtlLayout, nativeRasters: true, widgetInput: true, regions: true }),
      );
    return rtlDocuments.get(key);
  }
  if (rtlLayout) {
    if (!rtlDocuments.has(profile)) {
      rtlDocuments.set(
        profile,
        buildDocument({
          rtlLayout: true,
          nativeEffects: profile === 'native-effects',
          nativeRasters: profile === 'native-rasters' || profile === 'native-widget-input',
          widgetInput: profile === 'native-widget-input',
        }),
      );
    }
    return rtlDocuments.get(profile);
  }
  if (profile === 'native-widget-input') {
    if (!cachedNativeWidgetInputDocument)
      cachedNativeWidgetInputDocument = buildDocument({ nativeRasters: true, widgetInput: true });
    return cachedNativeWidgetInputDocument;
  }
  if (profile === 'native-rasters') {
    if (!cachedNativeRastersDocument)
      cachedNativeRastersDocument = buildDocument({ nativeRasters: true });
    return cachedNativeRastersDocument;
  }
  if (profile === 'native-effects') {
    if (!cachedNativeEffectsDocument)
      cachedNativeEffectsDocument = buildDocument({ nativeEffects: true });
    return cachedNativeEffectsDocument;
  }
  if (!cachedRuntimeDocument) cachedRuntimeDocument = buildDocument();
  return cachedRuntimeDocument;
}

/** Lowercase hex SHA-256 of the default built runtime document (used by delivery capability tokens). */
export const RUNTIME_DOCUMENT_SHA256 = getRuntimeDocument().sha256;

// CLI input/output paths are unrelated to the files the Next server ships.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(/* turbopackIgnore: true */ process.argv[1])).href
) {
  const { html } = buildDocument();
  if (process.argv[2]) {
    const outPath = resolve(/* turbopackIgnore: true */ process.argv[2]);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, html);
  } else {
    process.stdout.write(html);
  }
}
