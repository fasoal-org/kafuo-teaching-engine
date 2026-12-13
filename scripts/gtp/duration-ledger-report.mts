/**
 * GTP DG1-WP3 T2/T9 prep — the duration ledger of exported packages (read-only, no model call).
 *
 * Usage (from the OpenMAIC root; both arguments required):
 *   pnpm exec tsx scripts/gtp/duration-ledger-report.ts EXPORTS_DIR OUTPUT_PATH
 *
 * EXPORTS_DIR holds one bundle per Stage (`export-boundary-bundle.sql`). Writes
 * `<OUTPUT_PATH>.md` and `<OUTPUT_PATH>.json`. Measured minutes appear only where the
 * exported scenes carry measured durations or native run provenance.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type {
  DurationLedger,
  LedgerSceneInput,
} from '@/lib/server/teaching-package/duration-ledger';

// The app modules are CommonJS under tsx; load them as `narration-style-meter.mts` does.
async function load<T>(specifier: string): Promise<T> {
  const mod = (await import(specifier)) as T & { default?: T };
  return (mod.default && typeof mod.default === 'object' ? mod.default : mod) as T;
}
const { buildDurationLedger } = await load<
  typeof import('@/lib/server/teaching-package/duration-ledger')
>('@/lib/server/teaching-package/duration-ledger');
const { expectedAnswersFromTeacherGuide } = await load<
  typeof import('@/lib/server/teaching-package/attempt-boundary')
>('@/lib/server/teaching-package/attempt-boundary');
const { parseBoundaryBundle } = await load<typeof import('./boundary-score')>('./boundary-score');

function minutes(seconds: number | null): string {
  return seconds === null ? '—' : (seconds / 60).toFixed(2);
}

function main(argv: readonly string[]): number {
  const [exportsArg, outputArg] = argv;
  if (!exportsArg || !outputArg || argv.length !== 2) {
    console.error(
      'Usage: pnpm exec tsx scripts/gtp/duration-ledger-report.ts EXPORTS_DIR OUTPUT_PATH',
    );
    return 1;
  }
  const exportsDir = resolve(exportsArg);
  const output = resolve(outputArg).replace(/\.(?:md|json)$/u, '');
  const rows: Array<{ file: string; stageId?: string; itemId?: string; ledger: DurationLedger }> =
    [];
  for (const name of readdirSync(exportsDir)
    .filter((file) => file.endsWith('.json'))
    .sort()) {
    const bundle = parseBoundaryBundle(readFileSync(join(exportsDir, name), 'utf8'), name);
    const units = bundle.units ?? [];
    // Scene → meter shape: the unit roles the meter reads come from the book map.
    const roleOf = new Map(units.map((unit) => [String(unit.contentUnitId), unit.element ?? '']));
    const scenes: LedgerSceneInput[] = bundle.scenes.map((scene) => {
      const unitIds = (scene.sourceContentUnitIds ?? []).map(String);
      const unitRoles = unitIds.map((id) => roleOf.get(id) ?? '');
      return {
        ...(scene as unknown as LedgerSceneInput),
        contentRole: scene.content?.contentRole,
        sourceContentUnitIds: unitIds,
        sourceContentUnitRoles:
          scene.type === 'whiteboard-episode' ? unitRoles : unitRoles.filter(Boolean),
      };
    });
    const ledger = buildDurationLedger({
      scenes,
      teachingModel: bundle.teachingModel ?? null,
      subjectCode: bundle.subjectCode ?? null,
      boundaryContext: {
        ...(units.length > 0 ? { units } : {}),
        expectedAnswers: {
          ...expectedAnswersFromTeacherGuide(bundle.teacherGuide ?? null),
          ...(bundle.expectedAnswers ?? {}),
        },
      },
    });
    rows.push({
      file: name,
      ...(bundle.stageId ? { stageId: bundle.stageId } : {}),
      ...(bundle.itemId ? { itemId: String(bundle.itemId) } : {}),
      ledger,
    });
  }
  const includeEpisodes = rows.some(({ ledger }) => ledger.sceneCount.whiteboardEpisodes);
  const episodeHeading = includeEpisodes ? ' Whiteboard episode |' : '';
  const episodeDivider = includeEpisodes ? '---|' : '';
  const lines = [
    '# DG1-WP3 duration ledger (reporting only, DEC-01 (b) / DEC-02 (a))',
    '',
    `| Item | Stage | Policy row | Scenes (max) | Counted est. min | Counted measured min | Legacy explanation est. min | Slide |${episodeHeading} Quiz | Post-attempt sol. (excl.) | One-slide sol. (excl.) | One-slide checks | Over (est.) |`,
    `|---|---|---|---|---|---|---|---|${episodeDivider}---|---|---|---|---|`,
  ];
  for (const { stageId, itemId, ledger } of rows) {
    const c = ledger.categories;
    const episodeCell = includeEpisodes
      ? ` ${minutes(c.whiteboardEpisodeNarration?.estimatedSeconds ?? null)} |`
      : '';
    lines.push(
      `| ${itemId ?? '—'} | ${stageId ?? '—'} | ${ledger.policy.id} | ${ledger.sceneCount.total} (${ledger.sceneCount.max ?? '—'}) | ${ledger.counted.estimatedMinutes} | ${ledger.counted.measuredMinutes ?? '—'} | ${ledger.legacy.explanationEstimatedMinutes} | ${minutes(c.slideNarration.estimatedSeconds)} |${episodeCell} ${minutes(c.quizNarration.estimatedSeconds)} | ${minutes(c.postAttemptSolutionNarration.estimatedSeconds)} | ${minutes(c.oneSlideCheckSolution.estimatedSeconds)} | ${JSON.stringify(ledger.oneSlideChecks)} | ${ledger.counted.limits.map((limit) => `${limit.name} ${limit.minutes}: ${limit.estimateOver ? 'over' : 'within'}`).join('; ')} |`,
    );
  }
  lines.push('');
  writeFileSync(`${output}.md`, lines.join('\n'));
  writeFileSync(`${output}.json`, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(`${rows.length} ledger(s) → ${output}.md / .json`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
