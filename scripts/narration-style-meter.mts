/**
 * W0 Narration-Style Meter — deterministic, read-only analyzer for slide narration style
 * and g5.v13 lesson budget metrics (scene count, explanation vs solution words/duration).
 *
 * Usage:
 *   pnpm exec tsx scripts/narration-style-meter.mts --stage stage-FA-Be8Rt7XKl
 *   pnpm exec tsx scripts/narration-style-meter.mts --attempt tpa-niIfguhTprj6
 *   pnpm exec tsx scripts/narration-style-meter.mts --json path/to/scenes.json
 *   pnpm exec tsx scripts/narration-style-meter.mts --stage stage-FA-Be8Rt7XKl --json-only
 *
 * Environment (for --stage / --attempt):
 *   DATABASE_URL            Postgres connection string (defaults to local openmaic_te_dev)
 *   OPENMAIC_CLASSROOMS_DIR Root dir for stored classroom audio files
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import type { MeterActionInput, MeterSceneInput } from '@/lib/server/speech/narration-style-meter';

type MeterModule = typeof import('@/lib/server/speech/narration-style-meter');
type AudioConcatModule = typeof import('@/lib/server/speech/audio-concat');

async function load<T>(specifier: string): Promise<T> {
  const mod = (await import(specifier)) as T & { default?: T };
  return (mod.default && typeof mod.default === 'object' ? mod.default : mod) as T;
}

const USAGE = `Usage: pnpm exec tsx scripts/narration-style-meter.mts (--stage <stageId> | --attempt <attemptId> | --json <file>) [options]

Options:
  --stage <id>       Read scenes read-only from document_scenes in Postgres
  --attempt <id>     Resolve stage_id from teaching_package_generation_attempts read-only
  --media-root <dir> Root directory containing <stageId>/audio|media files
  --json <path>      Read a JSON list of scenes (or { scenes: [...] }) from disk
  --json-only        Print only the JSON report (omit the table)
  --table-only       Print only the summary table (omit the JSON)
  --help, -h         Show this help
`;

function getArg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function resolveMediaRoots(explicitRoot?: string): string[] {
  const candidates = [
    explicitRoot ? path.resolve(explicitRoot) : undefined,
    process.env.OPENMAIC_CLASSROOMS_DIR
      ? path.resolve(process.env.OPENMAIC_CLASSROOMS_DIR)
      : undefined,
    path.resolve(process.cwd(), 'data', 'classrooms'),
    path.resolve(process.cwd(), '..', '..', 'OpenMAIC', 'data', 'classrooms'),
  ].filter((p): p is string => Boolean(p));
  return Array.from(new Set(candidates)).filter((dir) => existsSync(dir));
}

function formatFromFilename(filePath: string): 'mp3' | 'wav' | 'ogg' | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp3') return 'mp3';
  if (ext === '.wav') return 'wav';
  if (ext === '.ogg') return 'ogg';
  return null;
}

async function resolveActionDurationSeconds(
  action: { audioUrl?: string; audioId?: string; durationSeconds?: number },
  mediaRoots: string[],
  assetDurationMap: Map<string, number>,
  joinAudioFn: AudioConcatModule['joinAudio'],
): Promise<number | null> {
  if (typeof action.durationSeconds === 'number' && Number.isFinite(action.durationSeconds)) {
    return action.durationSeconds;
  }
  const ref = action.audioUrl || action.audioId;
  if (!ref || typeof ref !== 'string') return null;

  if (ref.startsWith('ast_')) {
    return assetDurationMap.get(ref) ?? null;
  }

  const assetMatch = ref.match(/\/api\/assets\/(ast_[^/?#]+)/);
  if (assetMatch?.[1]) {
    return assetDurationMap.get(assetMatch[1]) ?? null;
  }

  const mediaMatch = ref.match(/^\/api\/classroom-media\/([^/]+)\/(audio|media)\/([^/?#]+)$/);
  if (!mediaMatch) return null;
  const [, stageId, subdir, filename] = mediaMatch;
  const format = formatFromFilename(filename);
  if (!format) return null;

  for (const root of mediaRoots) {
    const filePath = path.join(root, stageId, subdir, filename);
    if (!existsSync(filePath)) continue;
    try {
      const bytes = await readFile(filePath);
      const { durationSeconds: seconds } = joinAudioFn([bytes], format);
      if (typeof seconds === 'number' && Number.isFinite(seconds)) {
        return seconds;
      }
    } catch {
      return null;
    }
  }
  return null;
}

interface RawAction {
  type?: string;
  text?: string;
  audioId?: string;
  audioUrl?: string;
  durationSeconds?: number;
  audioProvenance?: unknown;
}

interface RawSceneData {
  type?: string;
  title?: string;
  outlineId?: string;
  contentRole?: string;
  sourceContentUnitIds?: string[];
  actions?: RawAction[];
}

interface RawOutline {
  id?: string;
  teachingRole?: string;
  contentRole?: string;
  sourceContentUnitIds?: string[];
}

async function loadScenesFromDb(
  stageIdInput: string | undefined,
  attemptIdInput: string | undefined,
  explicitMediaRoot: string | undefined,
  measuredSpeechDurationSeconds: MeterModule['measuredSpeechDurationSeconds'],
): Promise<{ stageId: string; scenes: MeterSceneInput[] }> {
  const connectionString =
    process.env.DATABASE_URL?.trim() || 'postgresql://localhost/openmaic_te_dev';
  const pool = new Pool({
    connectionString,
    options: '-c default_transaction_read_only=on',
    max: 1,
  });
  try {
    let stageId = stageIdInput;
    let attemptId = attemptIdInput;

    if (!stageId && attemptId) {
      const res = await pool.query<{ stage_id: string | null }>(
        `SELECT stage_id FROM teaching_package_generation_attempts WHERE id = $1`,
        [attemptId],
      );
      const resolved = res.rows[0]?.stage_id;
      if (!resolved) {
        throw new Error(`No stage_id found for attempt ${attemptId}`);
      }
      stageId = resolved;
    } else if (stageId && !attemptId) {
      const res = await pool.query<{ id: string }>(
        `SELECT id FROM teaching_package_generation_attempts
          WHERE stage_id = $1
          ORDER BY created_at DESC
          LIMIT 1`,
        [stageId],
      );
      attemptId = res.rows[0]?.id;
    }

    if (!stageId) {
      throw new Error('Could not resolve stage_id');
    }

    const [scenesRes, outlinesRes, unitsRes] = await Promise.all([
      pool.query<{ id: string; scene_order: number; data: RawSceneData }>(
        `SELECT id, scene_order, data
           FROM document_scenes
          WHERE stage_id = $1
          ORDER BY scene_order ASC, id ASC`,
        [stageId],
      ),
      pool.query<{ data: { outlines?: RawOutline[] } }>(
        `SELECT data FROM document_outlines WHERE stage_id = $1`,
        [stageId],
      ),
      attemptId
        ? pool.query<{ unit_id: string; role: string }>(
            `SELECT unit_id, role FROM teaching_package_content_units WHERE attempt_id = $1`,
            [attemptId],
          )
        : Promise.resolve({ rows: [] as Array<{ unit_id: string; role: string }> }),
    ]);

    const outlineById = new Map<string, RawOutline>();
    for (const outline of outlinesRes.rows[0]?.data?.outlines ?? []) {
      if (outline?.id) outlineById.set(outline.id, outline);
    }

    const unitRoleById = new Map<string, string>();
    for (const row of unitsRes.rows) {
      unitRoleById.set(row.unit_id, row.role);
    }

    const assetIds = new Set<string>();
    for (const row of scenesRes.rows) {
      for (const action of row.data?.actions ?? []) {
        const ref = action.audioUrl || action.audioId;
        if (typeof ref === 'string') {
          if (ref.startsWith('ast_')) assetIds.add(ref);
          const m = ref.match(/\/api\/assets\/(ast_[^/?#]+)/);
          if (m?.[1]) assetIds.add(m[1]);
        }
      }
    }

    const assetDurationMap = new Map<string, number>();
    if (assetIds.size > 0) {
      const assetRes = await pool.query<{ id: string; meta: { durationSeconds?: number } | null }>(
        `SELECT id, meta FROM asset_entries WHERE id = ANY($1::text[])`,
        [Array.from(assetIds)],
      );
      for (const row of assetRes.rows) {
        const dur = row.meta?.durationSeconds;
        if (typeof dur === 'number' && Number.isFinite(dur)) {
          assetDurationMap.set(row.id, dur);
        }
      }
    }

    const { joinAudio } = await load<AudioConcatModule>('@/lib/server/speech/audio-concat');
    const mediaRoots = resolveMediaRoots(explicitMediaRoot);
    const scenes: MeterSceneInput[] = [];
    for (const row of scenesRes.rows) {
      const outlineId = row.data?.outlineId;
      const outline = outlineId ? outlineById.get(outlineId) : undefined;
      const unitIds = row.data?.sourceContentUnitIds ?? outline?.sourceContentUnitIds ?? [];
      const nativeEpisode = row.data?.type === 'whiteboard-episode';
      const unitRoles = unitIds.map((uid) => unitRoleById.get(uid) ?? '');

      const actions: MeterActionInput[] = [];
      for (const rawAction of row.data?.actions ?? []) {
        if (rawAction?.type === 'speech') {
          const durationSeconds =
            measuredSpeechDurationSeconds(rawAction, nativeEpisode) ??
            (await resolveActionDurationSeconds(
              rawAction,
              mediaRoots,
              assetDurationMap,
              joinAudio,
            ));
          actions.push({
            type: rawAction.type,
            text: rawAction.text,
            durationSeconds,
          });
        } else {
          actions.push({ type: rawAction?.type, text: rawAction?.text });
        }
      }

      scenes.push({
        id: row.id,
        outlineId,
        order: row.scene_order,
        type: row.data?.type,
        title: row.data?.title,
        contentRole: row.data?.contentRole ?? outline?.contentRole,
        teachingRole: outline?.teachingRole,
        sourceContentUnitIds: unitIds,
        sourceContentUnitRoles: nativeEpisode ? unitRoles : unitRoles.filter(Boolean),
        actions,
      });
    }

    return { stageId, scenes };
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
  if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { scenes?: unknown }).scenes)
  ) {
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
  const attemptId = getArg('attempt');
  const jsonPath = getArg('json');
  const mediaRoot = getArg('media-root');

  const sourceCount = (stageId ? 1 : 0) + (attemptId ? 1 : 0) + (jsonPath ? 1 : 0);
  if (sourceCount !== 1) {
    throw new Error(
      'Provide exactly one of --stage <id>, --attempt <id>, or --json <file> (see --help)',
    );
  }

  const { formatNarrationStyleTable, measureNarrationStyle, measuredSpeechDurationSeconds } =
    await load<MeterModule>('@/lib/server/speech/narration-style-meter');
  const scenes = jsonPath
    ? await loadScenesFromJson(jsonPath)
    : (await loadScenesFromDb(stageId, attemptId, mediaRoot, measuredSpeechDurationSeconds)).scenes;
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
