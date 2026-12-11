/**
 * WB-C06 (L1): the vendored upstream files, their manifest, the licence notice and the build of
 * the runtime document with an empty patch set.
 *
 * What this proves about the built document: it is the pinned upstream page byte for byte,
 * except that its stylesheet link and its three widget script tags are replaced in place by the
 * byte-identical file contents, and a licence comment follows the doctype. Every script and
 * style the browser will run is therefore the upstream one, in the upstream order.
 *
 * What it does not prove: execution, SVG geometry, timing or anything else a browser does.
 * Node has no SVG layout (`getBBox`, `getTotalLength`), so playing a fixture needs a real
 * browser; that is the L2 conformance spec of WB-RT01.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RUNTIME_DOCUMENT_SHA256,
  UPSTREAM_COMMIT,
  UPSTREAM_REPOSITORY,
  buildDocument,
  getRuntimeDocument,
} from '../scripts/build-document.mjs';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = join(PACKAGE_ROOT, 'vendor', 'upstream');
const PINNED_COMMIT = 'cfc65a86cce9add1a16d58d0a1a6a5e3ff0f190e';
const REPOSITORY = 'https://github.com/molly554/whiteboard-ai-tutor';
const DOCTYPE = '<!DOCTYPE html>\n';

/** The pinned set of plan §3.1, expanded at the pinned commit. */
const PINNED_FILES = [
  'LICENSE',
  'docs/assets/lesson-pdf.css',
  'docs/assets/lesson-pdf.js',
  'lesson-pdf.html',
  'player/index.html',
  'player/player.css',
  'player/widgets/runtime.js',
  'player/widgets/seasons.js',
  'player/widgets/supply-demand.js',
  'protocol/PROTOCOL-v1.1-widgets.md',
  'protocol/PROTOCOL.en.md',
  'protocol/PROTOCOL.md',
  'scenarios/index.json',
  'scenarios/interactive.json',
  'scenarios/r1-i1-seasons-distance.json',
  'scenarios/r1-i2-demand-simpler.json',
  'scenarios/r1-i3-arrow-meaning.json',
  'scenarios/r1-photosynthesis.json',
  'scenarios/r1-pythagoras.json',
  'scenarios/r1-quadratic.json',
  'scenarios/r1-seasons.json',
  'scenarios/r1-supply-demand.json',
  'scenarios/state-i1.json',
  'scenarios/state-i2.json',
  'scenarios/widgets/w1-supply-demand.en.json',
  'scenarios/widgets/w2-predict-equilibrium.en.json',
  'scenarios/widgets/w3-seasons.en.json',
  'scenarios/widgets/w4-seasons-ask.en.json',
];

/** The four tags the build replaces, with the file each one references. */
const INLINED = [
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

type ManifestRow = { path: string; size: number; sha256: string; blob: string };

function vendored(path: string): Buffer {
  return readFileSync(join(VENDOR, ...path.split('/')));
}

function vendoredText(path: string): string {
  return vendored(path).toString('utf8');
}

function listFiles(directory: string, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(directory, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

/** Read independently of the build script, so the two cannot share a parsing mistake. */
function manifest(): ManifestRow[] {
  const text = readFileSync(join(PACKAGE_ROOT, 'UPSTREAM.md'), 'utf8');
  const block = text.slice(
    text.indexOf('<!-- manifest:begin -->'),
    text.indexOf('<!-- manifest:end -->'),
  );
  return block
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .map((line) => {
      const row = /^\| `([^`]+)` \| (\d+) \| `([0-9a-f]{64})` \| `([0-9a-f]{40})` \|$/.exec(line);
      if (!row) throw new Error(`malformed manifest row: ${line}`);
      return { path: row[1], size: Number(row[2]), sha256: row[3], blob: row[4] };
    });
}

/** The id git gives a file's contents: SHA-1 of "blob <size>\0" followed by the bytes. */
function gitBlobId(bytes: Buffer): string {
  return createHash('sha1')
    .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
    .digest('hex');
}

/** Element contents as the HTML tokenizer reads them: up to the first end tag. */
function elementContents(html: string, element: 'script' | 'style'): string[] {
  const contents: string[] = [];
  const open = new RegExp(`<${element}(?:\\s[^>]*)?>`, 'gi');
  for (let match = open.exec(html); match; match = open.exec(html)) {
    const start = match.index + match[0].length;
    const end = html.toLowerCase().indexOf(`</${element}`, start);
    contents.push(html.slice(start, end));
    open.lastIndex = end;
  }
  return contents;
}

function withoutNotice(html: string): string {
  expect(html.startsWith(`${DOCTYPE}<!--\n`)).toBe(true);
  const end = html.indexOf('\n-->\n') + '\n-->\n'.length;
  return DOCTYPE + html.slice(end);
}

function noticeOf(html: string): string {
  return html.slice(DOCTYPE.length, html.indexOf('\n-->\n') + '\n-->'.length);
}

describe('vendored upstream files', () => {
  it('names the upstream repository and the full pinned commit', () => {
    const upstream = readFileSync(join(PACKAGE_ROOT, 'UPSTREAM.md'), 'utf8');
    expect(upstream).toContain(REPOSITORY);
    expect(upstream).toContain(`\`${PINNED_COMMIT}\``);
    expect(UPSTREAM_COMMIT).toBe(PINNED_COMMIT);
    expect(UPSTREAM_REPOSITORY).toBe(REPOSITORY);
  });

  it('holds exactly the pinned set, and the manifest lists exactly those files', () => {
    expect(listFiles(VENDOR).sort()).toEqual(PINNED_FILES);
    expect(manifest().map((row) => row.path)).toEqual(PINNED_FILES);
  });

  it('every vendored file matches its upstream checksum at cfc65a86', () => {
    const rows = manifest();
    expect(rows).toHaveLength(28);
    for (const row of rows) {
      const bytes = vendored(row.path);
      expect({ path: row.path, size: bytes.length }).toEqual({ path: row.path, size: row.size });
      expect({ path: row.path, sha256: createHash('sha256').update(bytes).digest('hex') }).toEqual({
        path: row.path,
        sha256: row.sha256,
      });
      expect({ path: row.path, blob: gitBlobId(bytes) }).toEqual({
        path: row.path,
        blob: row.blob,
      });
    }
  });

  it('the package LICENSE is the upstream MIT licence with its copyright line', () => {
    const license = readFileSync(join(PACKAGE_ROOT, 'LICENSE'));
    expect(license.equals(vendored('LICENSE'))).toBe(true);
    expect(license.toString('utf8')).toMatch(
      /^MIT License\n\nCopyright \(c\) 2026 Whiteboard AI Tutor contributors\n/,
    );
    expect(JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).license).toBe(
      'MIT',
    );
  });
});

describe('the built document with the empty patch set', () => {
  const built = buildDocument({ patches: [] });
  const page = vendoredText('player/index.html');

  it('applies no patch when given an empty patch list', () => {
    expect(built.patches).toEqual([]);
  });

  it('carries the notice: the full upstream licence, the repository and the pinned commit', () => {
    const notice = noticeOf(built.html);
    expect(notice).toContain(vendoredText('LICENSE').trimEnd());
    expect(notice).toContain(REPOSITORY);
    expect(notice).toContain(PINNED_COMMIT);
    expect(notice).toContain('Patches applied in order: none.');
    expect(notice.slice('<!--'.length, -'-->'.length)).not.toContain('--');
  });

  it('is the upstream page with only its stylesheet and widget scripts inlined', () => {
    let restored = withoutNotice(built.html);
    for (const resource of INLINED) {
      const block = `<${resource.element}>${vendoredText(resource.path)}</${resource.element}>`;
      expect(restored.split(block)).toHaveLength(2);
      restored = restored.split(block).join(resource.tag);
    }
    expect(restored).toBe(page);
  });

  it('inlines every script and style byte-identical to its vendored source, in upstream order', () => {
    const pageScripts = elementContents(page, 'script');
    const pageStyles = elementContents(page, 'style');
    expect(elementContents(built.html, 'script')).toEqual([
      vendoredText('player/widgets/runtime.js'),
      vendoredText('player/widgets/supply-demand.js'),
      vendoredText('player/widgets/seasons.js'),
      pageScripts[3],
    ]);
    expect(pageScripts.slice(0, 3)).toEqual(['', '', '']);
    expect(elementContents(built.html, 'style')).toEqual([
      pageStyles[0],
      vendoredText('player/player.css'),
    ]);
    for (const resource of INLINED) {
      const content = vendoredText(resource.path).toLowerCase();
      expect(content).not.toContain(`</${resource.element}`);
      expect(content).not.toContain('<!--');
    }
    expect(built.html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(built.html).not.toMatch(/<link\b[^>]*\bstylesheet\b/i);
  });

  it('fixture r1-seasons (the default lesson) loads through the unchanged upstream code', () => {
    const index = JSON.parse(vendoredText('scenarios/index.json'));
    expect(index.scripts[0]).toMatchObject({ id: 'r1-seasons', file: 'scenarios/r1-seasons.json' });
    expect(JSON.parse(vendoredText('scenarios/r1-seasons.json')).steps).toHaveLength(6);
    const player = elementContents(built.html, 'script')[3];
    expect(player).toBe(elementContents(page, 'script')[3]);
    expect(player).toContain("const idx=await fetchJSON(BASE+'scenarios/index.json');");
    expect(player).toContain('const first=(want&&INDEX.find(e=>e.id===want))?want:INDEX[0].id;');
  });

  it('is reproducible: the same inputs give the same bytes and digest', () => {
    const again = buildDocument({ patches: [] });
    expect(again.html).toBe(built.html);
    expect(built.sha256).toBe(createHash('sha256').update(built.html).digest('hex'));
    expect(again.sha256).toBe(built.sha256);
  });
});

const HOST_PATCH = '010-host-steps.patch';
const CLOCK_PATCH = '020-clock.patch';
const patch = (name: string) => ({
  name,
  text: readFileSync(join(PACKAGE_ROOT, 'patches', name), 'utf8'),
});

describe('the built document with patch 010 (WB-RT01)', () => {
  const built = buildDocument({ patches: [patch(HOST_PATCH)] });
  const page = vendoredText('player/index.html');

  it('applies 010-host-steps.patch and inlines the bridge alongside the upstream assets', () => {
    expect(built.patches).toEqual([HOST_PATCH]);
    expect(built.inlined).toEqual([
      'player/player.css',
      'player/widgets/runtime.js',
      'player/widgets/supply-demand.js',
      'player/widgets/seasons.js',
      'src/host-protocol.ts',
      'src/bridge.ts',
    ]);
    const notice = noticeOf(built.html);
    expect(notice).toContain(vendoredText('LICENSE').trimEnd());
    expect(notice).toContain(REPOSITORY);
    expect(notice).toContain(PINNED_COMMIT);
    expect(notice).toContain('Patches applied in order: 010-host-steps.patch.');
  });

  it('has zero external resource tags and zero fetch, location or clipboard calls', () => {
    expect(built.html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(built.html).not.toMatch(/<link\b[^>]*\bstylesheet\b/i);
    const scripts = elementContents(built.html, 'script');
    expect(scripts).toHaveLength(5);
    const playerScript = scripts[3]!;
    const bridgeScript = scripts[4]!;
    expect(playerScript).not.toMatch(/\bfetch\s*\(/);
    expect(playerScript).not.toMatch(/\blocation\./);
    expect(playerScript).not.toContain('navigator.clipboard');
    expect(bridgeScript).not.toMatch(/\bfetch\s*\(/);
    expect(bridgeScript).not.toMatch(/\blocation\./);
    expect(bridgeScript).not.toContain('navigator.clipboard');
    // Bridge script must parse as valid classic JS.
    expect(() => new Function(bridgeScript)).not.toThrow();
  });

  it('keeps core upstream drawing, erase, state and lint functions byte-identical (plan §3.1)', () => {
    const upstreamPlayer = elementContents(page, 'script')[3]!;
    const patchedPlayer = elementContents(built.html, 'script')[3]!;
    const extractBlock = (src: string, startMarker: string, endMarker: string) => {
      const start = src.indexOf(startMarker);
      const end = src.indexOf(endMarker, start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      return src.slice(start, end);
    };
    // validateOp through getState
    expect(
      extractBlock(
        patchedPlayer,
        'function validateOp(op){',
        '/* ───────── loading scripts ───────── */',
      ),
    ).toBe(
      extractBlock(
        upstreamPlayer,
        'function validateOp(op){',
        '/* ───────── loading scripts ───────── */',
      ),
    );
    // prepareBoard
    expect(
      extractBlock(
        patchedPlayer,
        'async function prepareBoard(){',
        'async function loadEntry(id){',
      ),
    ).toBe(
      extractBlock(
        upstreamPlayer,
        'async function prepareBoard(){',
        'async function loadEntry(id){',
      ),
    );
    // lintSim and boardSVG
    expect(extractBlock(patchedPlayer, 'function lintSim(steps){', 'function issueHTML(r){')).toBe(
      extractBlock(upstreamPlayer, 'function lintSim(steps){', 'function issueHTML(r){'),
    );
    expect(
      extractBlock(patchedPlayer, 'function boardSVG(cap){', 'async function svgToPNG(svg,w,h){'),
    ).toBe(
      extractBlock(upstreamPlayer, 'function boardSVG(cap){', 'async function svgToPNG(svg,w,h){'),
    );
  });
});

describe('the clock patch', () => {
  it('inlines the clock before the bridge and keeps the original CAP and untimed anim branches', () => {
    const built = buildDocument({ patches: [patch(HOST_PATCH), patch(CLOCK_PATCH)] });
    expect(built.patches).toEqual([HOST_PATCH, CLOCK_PATCH]);
    expect(built.inlined).toContain('src/clock.ts');
    expect(built.html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    const scripts = elementContents(built.html, 'script');
    expect(scripts[4]).toContain('setClockDriver(createWhiteboardClock()');
    expect(scripts[5]).toContain('attachWhiteboardBridge(window, window.__wb)');

    const upstream = elementContents(vendoredText('player/index.html'), 'script')[3]!;
    const animationBody = (script: string) =>
      script.slice(
        script.indexOf('  if(INSTANT){fn(1);return;}'),
        script.indexOf('const wait=(ms,tok)'),
      );
    const adapted = animationBody(scripts[3]!).replace(/^  if\(timing\)return .*\n/m, '');
    expect(adapted).toBe(animationBody(upstream));
  });

  it('builds the default document reproducibly and matches RUNTIME_DOCUMENT_SHA256', () => {
    const built = buildDocument();
    expect(RUNTIME_DOCUMENT_SHA256).toBe(built.sha256);
    expect(getRuntimeDocument().html).toBe(built.html);
    expect(buildDocument().sha256).toBe(built.sha256);
  });

  it('keeps the existing approval pin while building the distinct native effects profile', () => {
    const baseline = getRuntimeDocument();
    const effects = getRuntimeDocument('native-effects');
    expect(baseline.sha256).toBe(
      '015d2440d21924d0d3ba4abd77cba9b843777d1e17c83e85b557a9a428ef3ac0',
    );
    expect(baseline.html).not.toContain('id="native-spotlight"');
    expect(effects.html).toContain('id="native-spotlight"');
    expect(effects.html).toContain('id="native-laser"');
    expect(effects.sha256).not.toBe(baseline.sha256);
    expect(effects.patches.at(-1)).toBe('070-native-effects.patch');
  });
  it.each([
    ['native-rasters', '21f5c28c24abfad840c2e31e0c8fcf90ae43085d1c6856e30497f038137e0d15'],
    ['native-widget-input', '911c7b6fb61e171648914d44b1e4ccdb3476f83a8b1858ff4e700010dddc2d57'],
  ] as const)('pins the split raster limit runtime document for %s', (profile, digest) => {
    const built = getRuntimeDocument(profile);
    expect(built.sha256).toBe(digest);
    expect(createHash('sha256').update(built.html).digest('hex')).toBe(digest);
  });
});

describe('patch application', () => {
  const titlePatch = (name: string, from: string, to: string) => ({
    name,
    text: [
      '--- a/player/index.html',
      '+++ b/player/index.html',
      '@@ -5,3 +5,3 @@',
      ' <meta name="viewport" content="width=device-width,initial-scale=1">',
      `-<title>${from}</title>`,
      `+<title>${to}</title>`,
      ' <style>',
      '',
    ].join('\n'),
  });

  it('applies patches in file-name order to in-memory copies only', () => {
    const before = vendored('player/index.html');
    const built = buildDocument({
      patches: [
        titlePatch('020-second.patch', 'Patched by 010', 'Patched by 020'),
        titlePatch('010-first.patch', 'Whiteboard AI Tutor · player', 'Patched by 010'),
      ],
    });
    expect(built.patches).toEqual(['010-first.patch', '020-second.patch']);
    expect(built.html).toContain('<title>Patched by 020</title>');
    expect(noticeOf(built.html)).toContain(
      'Patches applied in order: 010-first.patch, 020-second.patch.',
    );
    expect(vendored('player/index.html').equals(before)).toBe(true);
  });

  it('stops on a patch that does not apply exactly, or that is misnamed', () => {
    expect(() =>
      buildDocument({ patches: [titlePatch('010-stale.patch', 'Not the title', 'X')] }),
    ).toThrow(/does not apply/);
    expect(() =>
      buildDocument({ patches: [titlePatch('title.patch', 'Whiteboard AI Tutor · player', 'X')] }),
    ).toThrow(/NNN-short-name\.patch/);
  });
});
