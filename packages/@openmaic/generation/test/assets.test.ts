import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  SLIDE_ROLE_VARIANTS,
  SPOKEN_SCRIPT_ASSETS,
  WORKING_STEP_ASSETS,
  loadSnippet,
} from '@openmaic/generation';
import type { SnippetId } from '@openmaic/generation';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PBL_PROMPT_FILES = [
  'planner-system.md',
  'planner-scenario-single-call-system.md',
  'planner-single-call-system.md',
] as const;

const PROMPT_IDS = [
  'requirements-to-outlines',
  'slide-content',
  'quiz-content',
  'simulation-content',
  'diagram-content',
  'code-content',
  'game-content',
  'visualization3d-content',
  'procedural-skill-content',
  'slide-actions',
  'whiteboard-episode',
  'whiteboard-math-lesson-planner-v3',
  'slide-assistance',
  'quiz-actions',
  'interactive-actions',
  'pbl-actions',
] as const;

const SNIPPET_IDS = [
  'json-output-rules',
  'image-instructions',
  'video-instructions',
  'media-safety-guidelines',
  'slide-image-instructions',
  'slide-generated-image-instructions',
  'slide-video-instructions',
  'slide-classification-contract',
  'spoken-language-policy',
  'sacred-text-policy',
  'sacred-text-short-line',
  'slide-whiteboard',
  // g5.v16 only (slide-actions): DG4-L5 checked board, DG5-W1 participation, challenge 2
  // visual actions.
  'slide-whiteboard-v16',
  'slide-participation-v16',
  'slide-visual-actions-v16',
  'teaching-mission',
  'teaching-single-voice',
  'teaching-speech-accuracy',
  'teaching-quality',
  'teaching-saudi-register',
  'teaching-continuity',
  'teaching-pacing',
  'teaching-self-review',
  'whiteboard-protocol-v1',
  'whiteboard-protocol-v1.1-widgets',
  'whiteboard-kafuo-visual',
] as const satisfies readonly SnippetId[];

const GRANDFATHERED_NON_CAMEL_CASE_PLACEHOLDERS = [
  'slide-content/system.md: {{canvas_height}}',
  'slide-content/system.md: {{canvas_height}}',
  'slide-content/system.md: {{canvas_width}}',
  'slide-content/system.md: {{canvas_width}}',
  'slide-content/system.md: {{canvas_width}}',
  'slide-content/system.md: {{canvas_width}}',
  'slide-content/user.md: {{canvas_height}}',
  'slide-content/user.md: {{canvas_width}}',
].sort();

function listFiles(directory: string): string[] {
  return readdirSync(directory)
    .flatMap((name) => {
      const entry = join(directory, name);
      return statSync(entry).isDirectory() ? listFiles(entry) : [entry];
    })
    .sort();
}

describe('packaged prompt assets', () => {
  const expectedTemplateFiles = [
    'templates/whiteboard-episode/board-links-b-plus-mark.json',
    'templates/whiteboard-episode/flow-worked-example-math-board-29.md',
    'templates/whiteboard-episode/mathematics-v6-math-board-1.md',
    'templates/whiteboard-episode/mathematics-v6-math-board-2.md',
    'templates/whiteboard-episode/mathematics-v6-math-board-3.md',
    'templates/whiteboard-episode/mathematics-v6-math-board-4.md',
    'templates/whiteboard-episode/mathematics-v6.md',
    'templates/whiteboard-episode/native-contract-math-board-28.md',
    'templates/whiteboard-episode/clarity-math-board-41.md',
    'templates/whiteboard-math-lesson-planner-v3/clarity-math-board-41.md',
    'templates/whiteboard-episode/pacing-math-board-37.md',
    'templates/whiteboard-episode/pacing-math-board-38.md',
    'templates/whiteboard-episode/pacing-math-board-39.md',
    'templates/whiteboard-episode/pacing-math-board-40.md',
    'templates/whiteboard-math-lesson-planner-v3/pacing-math-board-37.md',
    'templates/whiteboard-math-lesson-planner-v3/pacing-math-board-39.md',
    'templates/whiteboard-math-lesson-planner-v3/pacing-math-board-40.md',
    'templates/whiteboard-episode/recovery-v1.md',
    'templates/whiteboard-episode/recovery-v2.md',
    'templates/whiteboard-episode/remaining-current-math-board-31.md',
    'templates/whiteboard-episode/remaining-proposal-math-board-31.md',
    'templates/whiteboard-episode/teaching-narration-math-board-15.md',
    ...PROMPT_IDS.flatMap((promptId) => [
      `templates/${promptId}/system.md`,
      `templates/${promptId}/user.md`,
    ]),
  ].sort();
  const expectedSnippetFiles = SNIPPET_IDS.map((snippetId) => `snippets/${snippetId}.md`).sort();
  // Per-role guidance is resolved in TypeScript (`slide-role-guidance.ts`), not
  // via `{{snippet:…}}`: one file per approved variant (20) plus `structural`.
  const expectedRoleFiles = [...SLIDE_ROLE_VARIANTS, 'structural'].map(
    (variant) => `snippets/slide-roles/${variant}.md`,
  );
  // The spoken-script and signposting policy is likewise resolved in TypeScript
  // (`narration-script.ts`).
  const expectedFiles = [
    ...expectedTemplateFiles,
    ...expectedSnippetFiles,
    'templates/whiteboard-episode/LICENSE',
    ...expectedRoleFiles,
    ...SPOKEN_SCRIPT_ASSETS,
    // The hidden-step catalogue (g5.v8 visible working), resolved in TypeScript.
    ...WORKING_STEP_ASSETS,
  ].sort();

  test('contains exactly the generation-owned templates and referenced snippets', () => {
    const actualFiles = [
      ...listFiles(join(PACKAGE_ROOT, 'templates')),
      ...listFiles(join(PACKAGE_ROOT, 'snippets')),
    ]
      .map((file) => relative(PACKAGE_ROOT, file))
      .sort();

    expect(actualFiles).toEqual(expectedFiles);
  });

  // The mathematics Planner V3 pair is packaged byte for byte. A changed digest means the
  // wording was edited here instead of being revised by its owner.
  test.each([
    ['system.md', '10747ea9a7e8c69d0aa450ab7a59c4aed5e9e83ba0952164615109397b7bbf3d'],
    ['user.md', '4623bb608de973923d54aac685d601699d3e63cbe60679260747c15b9f785c36'],
  ])('ships the approved whiteboard-math-lesson-planner-v3/%s bytes', (filename, digest) => {
    const bytes = readFileSync(
      join(PACKAGE_ROOT, 'templates', 'whiteboard-math-lesson-planner-v3', filename),
    );
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
  });

  test('instructs Pyodide widgets to load micropip before importing it', () => {
    const source = readFileSync(
      join(PACKAGE_ROOT, 'templates', 'code-content', 'system.md'),
      'utf8',
    );
    const loadIndex = source.search(
      /await pyodide\.loadPackage\(\s*(?:['"]micropip['"]|\[[^\]]*['"]micropip['"][^\]]*\])\s*\)/,
    );
    const firstImportIndex = source.indexOf('import micropip');
    const orderedExample =
      /await pyodide\.loadPackage\(\s*(?:['"]micropip['"]|\[[^\]]*['"]micropip['"][^\]]*\])\s*\);\s*await pyodide\.runPythonAsync\(`\s*import micropip\b/;

    expect(loadIndex).toBeGreaterThanOrEqual(0);
    expect(firstImportIndex).toBeGreaterThan(loadIndex);
    expect(source).toMatch(orderedExample);
  });

  test.each(PBL_PROMPT_FILES)('ships prompts-pbl/%s', (filename) => {
    expect(
      readFileSync(join(PACKAGE_ROOT, 'prompts-pbl', filename), 'utf8').length,
    ).toBeGreaterThan(100);
  });

  test('every referenced snippet is packaged and represented by SnippetId', () => {
    const references = new Set<string>();
    for (const templateFile of expectedTemplateFiles) {
      const source = readFileSync(join(PACKAGE_ROOT, templateFile), 'utf8');
      for (const match of source.matchAll(/\{\{snippet:(\w[\w.-]*)\}\}/g)) {
        references.add(match[1]);
      }
    }

    expect([...references].sort()).toEqual([...SNIPPET_IDS].sort());
    for (const snippetId of SNIPPET_IDS) {
      expect(loadSnippet(snippetId, PACKAGE_ROOT).length).toBeGreaterThan(0);
    }
  });

  // The loader only interpolates `\w+` names. Pin the app's grandfathered
  // slide dimensions exactly, while preventing any new non-camelCase names.
  test('templates use the supported placeholder naming convention', () => {
    const offenders: string[] = [];
    for (const promptId of PROMPT_IDS) {
      for (const filename of ['system.md', 'user.md']) {
        const source = readFileSync(join(PACKAGE_ROOT, 'templates', promptId, filename), 'utf8');
        const matches = source.match(/\{\{(?!snippet:|#if |\/if)([^}]+)\}\}/g) ?? [];
        for (const placeholder of matches) {
          const name = placeholder.slice(2, -2);
          if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) {
            offenders.push(`${promptId}/${filename}: ${placeholder}`);
          }
        }
      }
    }

    expect(offenders.sort()).toEqual(GRANDFATHERED_NON_CAMEL_CASE_PLACEHOLDERS);
  });
});
