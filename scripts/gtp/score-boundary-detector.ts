/**
 * GTP DG1-WP3 T3 — boundary detector accuracy against blind labels (read-only, no model call).
 *
 * Usage (from the OpenMAIC root; all three arguments required, no defaults):
 *   pnpm exec tsx scripts/gtp/score-boundary-detector.ts LABELS_FILE EXPORTS_DIR OUTPUT_PATH
 *
 * - LABELS_FILE: the labels (schema in `boundary-score.ts`).
 * - EXPORTS_DIR: one bundle per Stage, `*.json`, made by `export-boundary-bundle.sql`
 *   (or a bare scene array per file). Files are read; nothing is written there.
 * - OUTPUT_PATH: the report path; `<OUTPUT_PATH>.md` and `<OUTPUT_PATH>.json` are written
 *   (a trailing `.md` / `.json` is dropped first).
 *
 * Exit code 0 when labels matched and there is no clean misclassification, 2 when there is
 * one or more, 1 on bad input or when no label matched any scene (a run that proves nothing).
 * Missed candidates (labelled check/solution, detected `not-applicable`) are reported apart.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import {
  detectBundle,
  formatBoundaryScoreMarkdown,
  parseBoundaryBundle,
  parseBoundaryLabels,
  scoreBoundaryDetector,
  type BundleDetection,
} from './boundary-score';

const USAGE =
  'Usage: pnpm exec tsx scripts/gtp/score-boundary-detector.ts LABELS_FILE EXPORTS_DIR OUTPUT_PATH';

function main(argv: readonly string[]): number {
  const [labelsArg, exportsArg, outputArg] = argv;
  if (!labelsArg || !exportsArg || !outputArg || argv.length !== 3) {
    console.error(USAGE);
    return 1;
  }
  const labelsFile = resolve(labelsArg);
  const exportsDir = resolve(exportsArg);
  const output = resolve(outputArg).replace(/\.(?:md|json)$/u, '');

  const { labels, rejected } = parseBoundaryLabels(readFileSync(labelsFile, 'utf8'));
  const bundleFiles = readdirSync(exportsDir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  if (bundleFiles.length === 0) {
    console.error(`No *.json bundle in ${exportsDir}`);
    return 1;
  }
  const detections: BundleDetection[] = [];
  const bundles: string[] = [];
  for (const name of bundleFiles) {
    try {
      const bundle = parseBoundaryBundle(readFileSync(join(exportsDir, name), 'utf8'), name);
      detections.push(...detectBundle(bundle));
      bundles.push(name);
    } catch (error) {
      console.warn(`Skipped ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const report = scoreBoundaryDetector(labels, detections, rejected);
  const generatedAt = new Date().toISOString();
  writeFileSync(
    `${output}.md`,
    formatBoundaryScoreMarkdown(report, { labelsFile, exportsDir, bundles, generatedAt }),
  );
  writeFileSync(
    `${output}.json`,
    `${JSON.stringify(
      {
        generatedAt,
        labelsFile,
        exportsDir,
        bundles,
        report,
        detections: detections.map(({ stageId, file, result }) => ({ stageId, file, ...result })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `${basename(output)}: ${report.labelsMatched} labels matched (${report.labelsUnmatched.length} unmatched), ` +
      `accuracy ${report.accuracy ?? '—'}, clean misclassifications ${report.cleanMisclassifications.length}, ` +
      `missed candidates ${report.missedCandidates.length} → ${output}.md / .json`,
  );
  if (report.labelsMatched === 0) {
    console.error('No label matched any scene: the run proves nothing (check the label keys).');
    return 1;
  }
  return report.cleanMisclassifications.length === 0 ? 0 : 2;
}

process.exitCode = main(process.argv.slice(2));
