/**
 * GTP DG4-WP5 T2 — the board equivalence spike (DG4 TE-J prep §3.3; B-5). Read-only, no
 * model call, no database: it reads a JSON file and prints verdict counts.
 *
 * Usage (from the OpenMAIC root):
 *   pnpm exec tsx scripts/gtp/board-equivalence-spike.mts PAIRS_JSON [OUTPUT_JSON]
 *
 * PAIRS_JSON is an array of `{stageId, sceneId, prev, next}` consecutive board latex lines,
 * as written by `export-board-latex-pairs.sql` (local TE-J board scenes exist only after
 * the DEC-11 landing or the a-1 trials). Each pair goes through the V6 rule
 * (`compareStepPair`: shared variable, substitution lines skipped) and the shared evaluator.
 * Prints the counts by status, verdict and code, the unverifiable share among compared pairs
 * (guide value ≤ 30%, the decision whether g5.v16 keeps-and-flags or refuses unverifiable
 * transforms), and every `not_equivalent` pair with its witness. OUTPUT_JSON, when given,
 * receives the same report as JSON. Board text is printed only for `not_equivalent` pairs,
 * which are generated content (no student data).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The app modules are CommonJS under tsx; load them as `duration-ledger-report.mts` does.
async function load<T>(specifier: string): Promise<T> {
  const mod = (await import(specifier)) as T & { default?: T };
  return (mod.default && typeof mod.default === 'object' ? mod.default : mod) as T;
}
const { compareStepPair } = await load<
  typeof import('@/lib/server/teaching-package/visual-validation/board-math')
>('@/lib/server/teaching-package/visual-validation/board-math');

interface Pair {
  stageId?: string;
  sceneId?: string;
  prev: string;
  next: string;
}

function isPair(value: unknown): value is Pair {
  const pair = value as Partial<Pair> | null;
  return typeof pair?.prev === 'string' && typeof pair?.next === 'string';
}

const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

function main(argv: readonly string[]): number {
  const [inputArg, outputArg] = argv;
  if (!inputArg || argv.length > 2) {
    console.error('usage: board-equivalence-spike.mts PAIRS_JSON [OUTPUT_JSON]');
    return 2;
  }
  const raw = JSON.parse(readFileSync(resolve(inputArg), 'utf8')) as unknown;
  if (!Array.isArray(raw)) {
    console.error('PAIRS_JSON must hold a JSON array');
    return 2;
  }
  const pairs = raw.filter(isPair);
  const byStatus: Record<string, number> = {};
  const byVerdict: Record<string, number> = {};
  const byCode: Record<string, number> = {};
  const notEquivalent: unknown[] = [];
  for (const pair of pairs) {
    const result = compareStepPair(pair.prev, pair.next);
    if (result.status === 'skipped') {
      bump(byStatus, `skipped:${result.reason}`);
      continue;
    }
    bump(byStatus, 'compared');
    bump(byVerdict, result.comparison.verdict);
    bump(byCode, result.comparison.code);
    if (result.comparison.verdict === 'not_equivalent')
      notEquivalent.push({
        ...pair,
        code: result.comparison.code,
        witness: result.comparison.witness,
      });
  }
  const compared = byStatus.compared ?? 0;
  const unverifiableShare = compared === 0 ? null : (byVerdict.unverifiable ?? 0) / compared;
  const report = {
    input: { pairs: pairs.length, ignored: raw.length - pairs.length },
    byStatus,
    byVerdict,
    byCode,
    unverifiableShare,
    guide: 'unverifiable share among compared pairs ≤ 0.30 (DG4 prep §3.3)',
    notEquivalent,
  };
  console.log(JSON.stringify(report, null, 2));
  if (outputArg) writeFileSync(resolve(outputArg), `${JSON.stringify(report, null, 2)}\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
