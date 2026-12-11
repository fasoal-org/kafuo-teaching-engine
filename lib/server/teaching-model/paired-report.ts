import { parseArgs } from 'node:util';
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  queryAttemptVoiceUsage,
  type AttemptVoiceUsageTotal,
} from '@/lib/server/consumption/report';

export interface PairedReportFilter {
  tenantId: string;
  attemptIds: readonly [string, string];
  /** Start-time window in epoch seconds, inclusive since and exclusive until. */
  since: number;
  until: number;
}

function exactId(value: string | undefined): value is string {
  return !!value && value.trim() === value;
}

function validateFilter(filter: PairedReportFilter): void {
  const { tenantId, attemptIds, since, until } = filter;
  if (!exactId(tenantId)) throw new Error('Paired reporting requires an exact tenant ID.');
  if (attemptIds.length !== 2 || !attemptIds.every(exactId) || attemptIds[0] === attemptIds[1]) {
    throw new Error('Paired reporting requires two distinct attempt IDs.');
  }
  if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until) {
    throw new Error('Paired reporting requires a capture window with since before until.');
  }
}

function captureTime(value: string | undefined, option: string): number {
  const date = value?.match(/^\d{4}-\d{2}-\d{2}(?=$|T)/)?.[0];
  if (!value || !date || (date !== value && !/(Z|[+-]\d{2}:\d{2})$/u.test(value))) {
    throw new Error(`--${option} requires an ISO date or a timestamp with an explicit offset.`);
  }
  const midnight = new Date(`${date}T00:00:00.000Z`);
  const ms = Date.parse(value);
  if (
    !Number.isFinite(ms) ||
    !Number.isFinite(midnight.valueOf()) ||
    !midnight.toISOString().startsWith(date)
  ) {
    throw new Error(`--${option} requires a valid ISO date or timestamp.`);
  }
  return ms / 1000;
}

/** Parse only the explicitly requested paired mode. The ordinary report has its own options. */
export function parsePairedReportArgs(
  args: string[],
): (PairedReportFilter & { json: boolean }) | null {
  if (!args.includes('--paired')) {
    if (args.some((arg) => arg === '--attempt' || arg.startsWith('--attempt='))) {
      throw new Error('--attempt requires --paired.');
    }
    return null;
  }
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      paired: { type: 'boolean' },
      tenant: { type: 'string' },
      attempt: { type: 'string', multiple: true },
      since: { type: 'string' },
      until: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name === 'attempt') continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} may only be specified once.`);
    seen.add(token.name);
  }
  const attempts = values.attempt ?? [];
  if (attempts.length !== 2) throw new Error('Specify --attempt exactly twice with --paired.');
  const filter: PairedReportFilter = {
    tenantId: values.tenant ?? '',
    attemptIds: [attempts[0]!, attempts[1]!],
    since: captureTime(values.since, 'since'),
    until: captureTime(values.until, 'until'),
  };
  validateFilter(filter);
  return { ...filter, json: values.json ?? false };
}

type TeachingMode = 'slide' | 'whiteboard';
type Phase = 'generation' | 'review' | 'corrections';

type AttemptRow = {
  id: string;
  lessonId: string;
  mode: TeachingMode | null;
  status: string;
  runs: number;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
};

type ModelAggregate = {
  attempts: number;
  succeeded: number;
  failedWork: number;
  incomplete: number;
  providerRetries: number;
  providerFallbacks: number;
  laterRuns: number;
  recordedCostRows: number;
  upperBoundRows: number;
  unpricedCompleteRows: number;
  recordedModelUsd: string | null;
  cacheUpperBoundUsd: string | null;
  failedRecordedModelUsd: string | null;
  failedCacheUpperBoundUsd: string | null;
  inputTokens: string | null;
  outputTokens: string | null;
  cacheReadTokens: string | null;
  cacheWriteTokens: string | null;
  cacheReadReported: number;
  cacheWriteReported: number;
  usageUnavailable: number;
  timedCalls: number;
  providerWorkMs: number | null;
  callP50Ms: number | null;
  callP95Ms: number | null;
};

type ModelRow = ModelAggregate & { attemptId: string; phase: Phase | null; stage: string | null };

interface PairedModeReport {
  attemptId: string;
  mode: TeachingMode;
  status: string;
  generationRuns: number;
  elapsed: { queuedToFinishMs: number | null; lastClaimToFinishMs: number | null };
  model: {
    totals: ModelAggregate;
    phases: Array<ModelAggregate & { phase: Phase }>;
    stages: Array<ModelAggregate & { phase: Phase; stage: string }>;
  };
  voice: AttemptVoiceUsageTotal;
  audioReuse: null;
  voiceProviderWorkMs: number | null;
  combinedUsd: null;
}

export interface PairedTeachingModelReport {
  tenantId: string;
  lessonId: string;
  window: { since: number; until: number };
  slide: PairedModeReport;
  whiteboard: PairedModeReport;
  combinedCostComparison: null;
}

const MODEL_ROWS_SQL = `
WITH work AS (
  SELECT a.id AS producing_attempt_id, l.id, l.stage, l.outcome, l.accounting_status,
    l.attempt_index, l.role, l.generation_run, l.cost_usd, l.total_ms, l.usage_available,
    l.input_tokens_total, l.output_tokens_total, l.cache_read_tokens, l.cache_write_tokens,
    l.cache_read_reported, l.cache_write_reported,
    CASE WHEN l.id IS NULL THEN NULL
      WHEN l.capability IN ('package_review', 'question_review', 'outline_review') THEN 'review'
      WHEN l.capability IN ('scene_regeneration', 'scene_insertion') THEN 'corrections'
      ELSE 'generation' END AS phase,
    (l.outcome <> 'succeeded' OR regen.status = 'failed' OR ins.status = 'failed'
      OR r.status = 'unavailable' OR (a.status = 'failed' AND l.capability = 'package_generation')) AS failed_work,
    l.accounting_status = 'complete' AND l.cost_usd IS NOT NULL
      AND l.cost_basis IS DISTINCT FROM 'no_cache_detail' AS recorded_cost,
    l.accounting_status = 'complete' AND l.cost_usd IS NOT NULL
      AND l.cost_basis = 'no_cache_detail' AS upper_bound
  FROM teaching_package_generation_attempts a
  LEFT JOIN teaching_model_attempts l ON l.tenant_id = a.tenant_id AND l.generation_attempt_id = a.id
    AND l.started_at >= $2 AND l.started_at < $3
    AND l.capability IN ('package_generation', 'question_generation', 'package_review', 'question_review',
      'outline_review', 'scene_regeneration', 'scene_insertion')
  LEFT JOIN teaching_package_scene_regenerations regen
    ON regen.id = l.scene_regeneration_id AND regen.tenant_id = l.tenant_id AND regen.version_id = l.version_id
  LEFT JOIN teaching_package_scene_insertions ins
    ON ins.id = l.scene_insertion_id AND ins.tenant_id = l.tenant_id AND ins.version_id = l.version_id
  LEFT JOIN teaching_package_reviews r
    ON r.id = l.review_id AND r.tenant_id = l.tenant_id AND r.version_id = l.version_id
  WHERE a.tenant_id = $1 AND a.id = ANY($4::text[])
)
SELECT producing_attempt_id AS "attemptId", phase, stage,
  count(id)::int AS attempts,
  count(*) FILTER (WHERE outcome = 'succeeded')::int AS succeeded,
  count(*) FILTER (WHERE failed_work)::int AS "failedWork",
  count(id) FILTER (WHERE accounting_status <> 'complete')::int AS incomplete,
  count(*) FILTER (WHERE attempt_index > 1)::int AS "providerRetries",
  count(*) FILTER (WHERE role = 'fallback')::int AS "providerFallbacks",
  count(*) FILTER (WHERE generation_run > 1)::int AS "laterRuns",
  count(*) FILTER (WHERE recorded_cost)::int AS "recordedCostRows",
  count(*) FILTER (WHERE upper_bound)::int AS "upperBoundRows",
  count(*) FILTER (WHERE accounting_status = 'complete' AND cost_usd IS NULL)::int AS "unpricedCompleteRows",
  (sum(cost_usd) FILTER (WHERE recorded_cost))::text AS "recordedModelUsd",
  (sum(cost_usd) FILTER (WHERE upper_bound))::text AS "cacheUpperBoundUsd",
  (sum(cost_usd) FILTER (WHERE recorded_cost AND failed_work))::text AS "failedRecordedModelUsd",
  (sum(cost_usd) FILTER (WHERE upper_bound AND failed_work))::text AS "failedCacheUpperBoundUsd",
  (sum(input_tokens_total) FILTER (WHERE accounting_status = 'complete'))::text AS "inputTokens",
  (sum(output_tokens_total) FILTER (WHERE accounting_status = 'complete'))::text AS "outputTokens",
  (sum(cache_read_tokens) FILTER (WHERE accounting_status = 'complete' AND cache_read_reported))::text AS "cacheReadTokens",
  (sum(cache_write_tokens) FILTER (WHERE accounting_status = 'complete' AND cache_write_reported))::text AS "cacheWriteTokens",
  count(*) FILTER (WHERE accounting_status = 'complete' AND cache_read_reported)::int AS "cacheReadReported",
  count(*) FILTER (WHERE accounting_status = 'complete' AND cache_write_reported)::int AS "cacheWriteReported",
  count(*) FILTER (WHERE accounting_status = 'complete' AND usage_available IS NOT TRUE)::int AS "usageUnavailable",
  count(total_ms)::int AS "timedCalls", sum(total_ms)::double precision AS "providerWorkMs",
  percentile_cont(0.5) WITHIN GROUP (ORDER BY total_ms) AS "callP50Ms",
  percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms) AS "callP95Ms"
FROM work
GROUP BY GROUPING SETS ((producing_attempt_id), (producing_attempt_id, phase), (producing_attempt_id, phase, stage))
HAVING GROUPING(phase) = 1 OR count(id) > 0
ORDER BY producing_attempt_id, phase NULLS FIRST, stage NULLS FIRST`;

/** Shared phase totals for exact producing attempts in a tenant. */
export async function readTeachingAttemptModelLedger(
  db: Queryable,
  filter: Omit<PairedReportFilter, 'attemptIds'> & { attemptIds: readonly string[] },
) {
  const { rows } = await db.query<ModelRow>(MODEL_ROWS_SQL, [
    filter.tenantId,
    filter.since,
    filter.until,
    filter.attemptIds,
  ]);
  return rows;
}

function elapsed(start: number | null, end: number | null): number | null {
  return start !== null && end !== null && end >= start ? end - start : null;
}

/** The caller supplies an exact tenant and capture window, ideally under a read-only snapshot. */
export async function buildPairedTeachingModelReport(
  db: Queryable,
  filter: PairedReportFilter,
): Promise<PairedTeachingModelReport> {
  validateFilter(filter);
  const { tenantId, attemptIds, since, until } = filter;
  const { rows: pair } = await db.query<AttemptRow>(
    `SELECT id, learning_item_id AS "lessonId", input_snapshot->>'resolvedTeachingMode' AS mode, status,
            generation_runs AS runs, created_at AS "createdAt", started_at AS "startedAt", completed_at AS "completedAt"
       FROM teaching_package_generation_attempts
      WHERE tenant_id = $1 AND learning_item_type = 'lesson' AND id = ANY($2::text[])`,
    [tenantId, attemptIds],
  );
  if (pair.length !== 2 || pair[0]!.lessonId !== pair[1]!.lessonId) {
    throw new Error('Paired reporting requires two tenant-owned attempts for the same lesson.');
  }
  const slide = pair.find(({ mode }) => mode === 'slide');
  const whiteboard = pair.find(({ mode }) => mode === 'whiteboard');
  if (!slide || !whiteboard)
    throw new Error('The attempts must record opposite resolved teaching modes.');

  const rows = await readTeachingAttemptModelLedger(db, filter);
  const voice = await queryAttemptVoiceUsage(db, {
    tenant_id: tenantId,
    attempt_ids: attemptIds,
    since,
    until,
  });
  const reportFor = (attempt: AttemptRow, mode: TeachingMode): PairedModeReport => {
    const model = rows
      .filter(({ attemptId }) => attemptId === attempt.id)
      .map(({ attemptId: _id, ...row }) => row);
    const total = model.find(({ phase }) => phase === null);
    const spoken = voice.attempts.find(
      ({ generation_attempt_id }) => generation_attempt_id === attempt.id,
    );
    if (!total || !spoken || spoken.teaching_mode !== mode)
      throw new Error('The reporting pair changed during the read.');
    const { phase: _phase, stage: _stage, ...totals } = total;
    return {
      attemptId: attempt.id,
      mode,
      status: attempt.status,
      generationRuns: attempt.runs,
      elapsed: {
        queuedToFinishMs: elapsed(attempt.createdAt, attempt.completedAt),
        lastClaimToFinishMs: elapsed(attempt.startedAt, attempt.completedAt),
      },
      model: {
        totals,
        phases: model.flatMap(({ phase, stage, ...group }) =>
          phase && stage === null ? [{ phase, ...group }] : [],
        ),
        stages: model.flatMap(({ phase, stage, ...group }) =>
          phase && stage !== null ? [{ phase, stage, ...group }] : [],
        ),
      },
      voice: spoken,
      audioReuse: null,
      voiceProviderWorkMs: spoken.provider_work_ms,
      combinedUsd: null,
    };
  };
  return {
    tenantId,
    lessonId: slide.lessonId,
    window: { since, until },
    slide: reportFor(slide, 'slide'),
    whiteboard: reportFor(whiteboard, 'whiteboard'),
    combinedCostComparison: null,
  };
}

const shown = (value: string | number | null) => value ?? 'unavailable';

export function renderPairedTeachingModelReport(report: PairedTeachingModelReport): string {
  const lines = [
    `# Paired teaching-attempt report for lesson ${report.lessonId}`,
    '',
    `Tenant ${report.tenantId}. Capture starts at ${new Date(report.window.since * 1_000).toISOString()} and ends before ${new Date(report.window.until * 1_000).toISOString()}.`,
    '',
    'The capture window applies to model and voice ledger rows. Generation wall times cover the whole attempt.',
    'Combined USD and the paired cost verdict are unavailable.',
  ];
  for (const attempt of [report.slide, report.whiteboard]) {
    const { totals, phases, stages } = attempt.model;
    const voice = attempt.voice;
    lines.push(
      '',
      `## ${attempt.mode === 'slide' ? 'Slide-Based' : 'Whiteboard-Only'} (${attempt.attemptId})`,
      '',
      `Generation status is ${attempt.status} with ${attempt.generationRuns} recorded runs. Queue-to-finish wall time including pauses is ${shown(attempt.elapsed.queuedToFinishMs)} ms. Last claim-to-finish wall time is ${shown(attempt.elapsed.lastClaimToFinishMs)} ms.`,
      `Model provider work is ${shown(totals.providerWorkMs)} ms over ${totals.timedCalls}/${totals.attempts} timed rows, with p50/p95 ${shown(totals.callP50Ms)}/${shown(totals.callP95Ms)} ms. Parallel calls can overlap.`,
      `${totals.providerRetries} later provider attempts, ${totals.providerFallbacks} fallback rows and ${totals.laterRuns} rows on later generation runs. These counts overlap and their cost is included once in the total.`,
      `Model tokens include ${shown(totals.inputTokens)} input and ${shown(totals.outputTokens)} output. Cache read/write tokens are ${shown(totals.cacheReadTokens)}/${shown(totals.cacheWriteTokens)}, reported on ${totals.cacheReadReported}/${totals.cacheWriteReported} rows. Usage is unavailable for ${totals.usageUnavailable} complete rows.`,
      `Model cost coverage includes ${totals.recordedCostRows} recorded, ${totals.upperBoundRows} cache upper-bound and ${totals.unpricedCompleteRows} unpriced complete rows. Failed work includes failed provider calls, failed builds and linked failed operations.`,
      '',
      '| Phase | Stage | Rows | Failed work | Incomplete | Recorded model USD | Cache upper-bound USD | Failed work recorded USD | Failed work upper-bound USD | Provider work ms |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const group of [
      { ...totals, phase: 'Total', stage: null },
      ...phases.map((group) => ({ ...group, stage: null })),
      ...stages,
    ]) {
      lines.push(
        `| ${group.phase} | ${group.stage ?? 'All'} | ${group.attempts} | ${group.failedWork} | ${group.incomplete} | ${shown(group.recordedModelUsd)} | ${shown(group.cacheUpperBoundUsd)} | ${shown(group.failedRecordedModelUsd)} | ${shown(group.failedCacheUpperBoundUsd)} | ${shown(group.providerWorkMs)} |`,
      );
    }
    lines.push(
      '',
      `Recorded voice coverage includes ${voice.provider_calls} calls, ${voice.succeeded_calls} successful, ${voice.failed_calls} failed, ${voice.incomplete_calls} incomplete and ${voice.retries} retries. Measured output is ${shown(voice.seconds)} audio seconds across ${voice.measured_calls} calls, with ${shown(voice.characters)} submitted characters and ${shown(voice.input_tokens)}/${shown(voice.output_tokens)} input/output tokens.`,
      `Voice provider work is ${shown(attempt.voiceProviderWorkMs)} ms over ${voice.timed_calls}/${voice.provider_calls} timed rows. Parallel calls can overlap.`,
      'Voice billing and audio reuse counts are unavailable from this ledger.',
    );
  }
  return lines.join('\n');
}
