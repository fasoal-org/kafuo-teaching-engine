/**
 * W0 Narration-Style Meter — deterministic, read-only analyzer for slide narration style.
 *
 * Usage:
 *   pnpm exec tsx scripts/narration-style-meter.mts --stage stage-FA-Be8Rt7XKl
 *   pnpm exec tsx scripts/narration-style-meter.mts --json path/to/scenes.json
 *   pnpm exec tsx scripts/narration-style-meter.mts --stage stage-FA-Be8Rt7XKl --json-only
 *
 * Environment (for --stage):
 *   DATABASE_URL  Postgres connection string (defaults to local openmaic_te_dev)
 */
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import type { MeterSceneInput } from '@/lib/server/speech/narration-style-meter';

type MeterModule = typeof import('@/lib/server/speech/narration-style-meter');

async function load<T>(specifier: string): Promise<T> {
  const mod = (await import(specifier)) as T & { default?: T };
  return (mod.default && typeof mod.default === 'object' ? mod.default : mod) as T;
}

const USAGE = `Usage: pnpm exec tsx scripts/narration-style-meter.mts (--stage <stageId> | --json <file>) [options]

Options:
  --stage <id>   Read scenes read-only from document_scenes in Postgres
  --json <path>  Read a JSON list of scenes (or { scenes: [...] }) from disk
  --json-only    Print only the JSON report (omit the table)
  --table-only   Print only the summary table (omit the JSON)
  --help, -h     Show this help
`;

function getArg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function loadScenesFromDb(stageId: string): Promise<MeterSceneInput[]> {
  const connectionString =
    process.env.DATABASE_URL?.trim() || 'postgresql://localhost/openmaic_te_dev';
  const pool = new Pool({
    connectionString,
    options: '-c default_transaction_read_only=on',
    max: 1,
  });
  try {
    const result = await pool.query<{
      id: string;
      scene_order: number;
      data: { type?: string; title?: string; actions?: Array<{ type?: string; text?: string }> };
    }>(
      `SELECT id, scene_order, data
         FROM document_scenes
        WHERE stage_id = $1
        ORDER BY scene_order ASC, id ASC`,
      [stageId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      order: row.scene_order,
      type: row.data?.type,
      title: row.data?.title,
      actions: row.data?.actions,
    }));
  } finally {
    await pool.end();
  }
}

async function loadScenesFromJson(filePath: string): Promise<MeterSceneInput[]> {
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (Array.isArray(parsed)) {
    return parsed as MeterSceneInput[];
  }
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { scenes?: unknown }).scenes)) {
    return (parsed as { scenes: MeterSceneInput[] }).scenes;
  }
  throw new Error(`Expected a JSON array of scenes or { scenes: [...] } in ${filePath}`);
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write(USAGE);
    return;
  }

  const stageId = getArg('stage');
  const jsonPath = getArg('json');
  if ((stageId ? 1 : 0) + (jsonPath ? 1 : 0) !== 1) {
    throw new Error('Provide exactly one of --stage <id> or --json <file> (see --help)');
  }

  const { formatNarrationStyleTable, measureNarrationStyle } = await load<MeterModule>(
    '@/lib/server/speech/narration-style-meter',
  );
  const scenes = stageId ? await loadScenesFromDb(stageId) : await loadScenesFromJson(jsonPath!);
  const report = measureNarrationStyle(scenes);

  const jsonOnly = process.argv.includes('--json-only');
  const tableOnly = process.argv.includes('--table-only');

  if (!jsonOnly) {
    process.stdout.write(`${formatNarrationStyleTable(report)}\n`);
  }
  if (!tableOnly) {
    if (!jsonOnly) process.stdout.write('\n');
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
