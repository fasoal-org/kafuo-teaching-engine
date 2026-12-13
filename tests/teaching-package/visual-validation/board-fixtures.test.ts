/**
 * GTP DG4-WP1 W1-8 (+ the pure part of W5-2, V10 and V11): every seeded-fault fixture that
 * the staging validators can judge gives its `expect` through `validateBoardActions`
 * (board rows, on the recorded `guarded` list, else `actions`) or `validateSlideLatex`
 * (`slideElements` rows). Every other fixture is listed with the reason it waits for TE-J.
 *
 * Code-set rule: a pass (N-) or unverifiable (U-) control must give EXACTLY its codes — that
 * is the false-positive measure. A seeded fault (F-) must give its verdict and every
 * expected code; any extra code must be in {@link KNOWN_EXTRAS} with its reason, so a new
 * unexpected extra still fails.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import { validateSlideLatex } from '@/lib/server/teaching-package/visual-validation/tex-check';

import {
  boardInputOf,
  FIXTURE_PATH,
  FIXTURE_SHA256,
  FIXTURES,
  fixtureSha256,
  PREP_COPY_PATH,
  PREP_COPY_SHA256,
  SCHEMA,
  type SeededFixture,
} from './fixture-loader';

/** Judged on staging (pure validators over plain data). */
const STAGING = new Set([
  // WP1 (24 of its 25 seeded faults + 14 controls; R-PIN-01 below)
  'F-TEX-01',
  'F-TEX-02',
  'F-TEX-03',
  'N-TEX-01',
  'F-TEX-04',
  'F-TEX-05',
  'F-NOT-01',
  'F-NOT-02',
  'N-NOT-01',
  'N-NOT-02',
  'F-CHAIN-01',
  'N-CHAIN-01',
  'F-UNIT-01',
  'F-UNIT-02',
  'N-UNIT-01',
  'F-CHEM-01',
  'N-CHEM-01',
  'F-EQ-01',
  'F-EQ-02',
  'N-EQ-01',
  'U-EQ-01',
  'F-EQ-03',
  'N-EQ-02',
  'F-EQ-04',
  'N-EQ-03',
  'N-GRAPH-01',
  'F-GRAPH-01',
  'F-GRAPH-02',
  'F-GRAPH-03',
  'F-GRAPH-04',
  'U-GRAPH-01',
  'N-GRAPH-02',
  'F-LAY-01',
  'F-LAY-02',
  'F-LAY-03',
  'F-LAY-04',
  'F-LAY-05',
  'N-LAY-02',
  // WP2: V10 diagram order
  'F-ORDER-01',
  // WP5: the pure transform kind rules (W5-2) and V11 comparison
  'N-TR-01',
  'F-TR-01',
  'U-TR-01',
  'F-TR-02',
  'F-TR-03',
  'N-REG-01',
  'F-REG-01',
  'F-REG-02',
  'F-REG-03',
]);

/** Fixtures that need TE-J code (guard profile, screen, engine, readers), with the reason. */
const TE_J_ONLY: Readonly<Record<string, string>> = {
  'F-STRIP-01': 'guard profile g5.v16 (WB_GUARD_PROJECTION, guardedV16) — W1-9',
  'R-PIN-02': 'default guard profile byte-identity — W1-10',
  'N-FORM-01': 'formation rules live in the guard projectDrawing — W2-1',
  'N-FORM-02': 'formation rules live in the guard projectDrawing — W2-1',
  'F-FORM-01': 'formation rules live in the guard projectDrawing — W2-1',
  'F-FORM-02': 'formation rules live in the guard projectDrawing — W2-1',
  'F-FORM-03': 'formation rules live in the guard projectDrawing — W2-1',
  'F-FORM-04': 'formation rules live in the guard projectDrawing — W2-1',
  'F-FORM-05': 'the formation fit rule lives in the validation screen — W2-2',
  'R-FORM-PIN': 'default guard projection + prompt bytes — W2-1/W2-6',
  'R-FORM-SEEK': 'playback replay — W2-5',
  'N-CONN-01': 'element-bound connectors are routed by the guard — W5-1',
  'F-REF-01': 'phase-local refs are resolved by the guard — W5-1',
  'F-REF-02': 'phase-local refs are resolved by the guard — W5-1',
  'F-REF-03': 'phase-local refs are resolved by the guard — W5-1',
  'F-REF-04': 'phase-local refs are resolved by the guard — W5-1',
  'F-CONN-01': 'connector rules live in the guard — W5-1',
  'F-TR-04': 'guide-answer guard reader spoken() must read wb_transform — W5-3',
  'F-TR-05': 'sacred-screen reader must read wb_transform — W5-3',
  'N-DEL-01': 'wb_delete ownership in the guard + replay — W5-1/W5-7',
  'F-DEL-01': 'wb_delete ownership in the guard — W5-1',
  'F-DEL-02': 'wb_delete ownership in the guard — W5-1',
  'F-DEL-03': 'engine executeWbDelete — W5-5',
  'F-NAV-01': 'action-navigation WHITEBOARD_ACTION_TYPES — W5-6',
};

/** Extra codes a seeded fault also (correctly) raises, each with its reason. */
const KNOWN_EXTRAS: Readonly<Record<string, readonly string[]>> = {
  // The board writes `y` and `z`, but the fixture's source is only «2x + 4 = 10»: V2 (a) is
  // right that they are not in the allowed notation. The fixture targets V7 only.
  'F-LAY-01': ['WB_NOTATION_SYMBOL_NOT_IN_SOURCE'],
};

const ctxOf = (entry: SeededFixture) => ({
  sourceTexts: entry.source ?? [],
  subjectCode: entry.subject,
});

interface Row {
  id: string;
  expected: string;
  expectedCodes: string[];
  verdict: string;
  codes: string[];
}

function judge(entry: SeededFixture): Row {
  const expectedCodes = [...(entry.expect.codes ?? [])].sort();
  const expectedVerdict = entry.id === 'R-PIN-01' ? 'fail' : String(entry.expect.verdict ?? 'pass');
  if (entry.slideElements) {
    const result = validateSlideLatex(entry.slideElements);
    return {
      id: entry.id,
      expected: expectedVerdict,
      expectedCodes,
      verdict: result.verdict,
      codes: [...new Set(result.findings.map((finding) => finding.code))].sort(),
    };
  }
  const result = validateBoardActions(boardInputOf(entry), ctxOf(entry));
  return {
    id: entry.id,
    expected: expectedVerdict,
    expectedCodes: entry.id === 'R-PIN-01' ? ['WB_CHAIN_VALUE'] : expectedCodes,
    verdict: result.verdict,
    codes: [...new Set(result.findings.map((finding) => finding.code))].sort(),
  };
}

describe('DG4 seeded-fault fixture file', () => {
  it('is pinned by its hash', () => {
    expect(SCHEMA).toBe('dg4-board-seeded-faults.v1');
    expect(fixtureSha256()).toBe(FIXTURE_SHA256);
  });

  it.skipIf(!existsSync(PREP_COPY_PATH))(
    'holds the same JSON as the prep Appendix A file (sha256 43a056c9…)',
    () => {
      const prep = readFileSync(PREP_COPY_PATH);
      expect(createHash('sha256').update(prep).digest('hex')).toBe(PREP_COPY_SHA256);
      expect(JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'))).toEqual(
        JSON.parse(prep.toString('utf8')),
      );
    },
  );

  it('accounts for every fixture: judged on staging or waiting for TE-J with a reason', () => {
    const ids = FIXTURES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids)
      expect(STAGING.has(id) || id === 'R-PIN-01' || id in TE_J_ONLY, id).toBe(true);
    for (const id of STAGING) expect(ids).toContain(id);
    // 48 seeded faults in all; 31 are judged here (24 WP1 + F-ORDER-01 + F-TR-01…03 + F-REG-01…03).
    expect(ids.filter((id) => id.startsWith('F-'))).toHaveLength(48);
  });
});

describe('W1-8: staging-judgeable fixtures give their expect', () => {
  const rows = FIXTURES.filter((entry) => STAGING.has(entry.id));

  it.each(rows.map((entry) => [entry.id, entry] as const))('%s', (_id, entry) => {
    const row = judge(entry);
    expect(row.verdict).toBe(row.expected);
    if (entry.id.startsWith('F-')) {
      for (const code of row.expectedCodes) expect(row.codes).toContain(code);
      const extras = row.codes.filter((code) => !row.expectedCodes.includes(code));
      expect(extras).toEqual(
        extras.filter((code) => (KNOWN_EXTRAS[entry.id] ?? []).includes(code)),
      );
    } else {
      expect(row.codes).toEqual(row.expectedCodes);
    }
  });

  it('R-PIN-01: the validators find WB_CHAIN_VALUE (the code the warn-only screen logs on g5.v15)', () => {
    const row = judge(FIXTURES.find((entry) => entry.id === 'R-PIN-01')!);
    expect(row.codes).toEqual(['WB_CHAIN_VALUE']);
  });

  it('slide latex rows name the failing element', () => {
    const entry = FIXTURES.find((item) => item.id === 'F-TEX-01')!;
    const result = validateSlideLatex(entry.slideElements!);
    expect(result.findings).toEqual([{ code: 'TEX_PARSE_ERROR', elementIds: ['latex_rule'] }]);
  });

  it('graph frames are inferred as the fixtures state', () => {
    const graph = validateBoardActions(
      boardInputOf(FIXTURES.find((entry) => entry.id === 'N-GRAPH-01')!),
      ctxOf(FIXTURES.find((entry) => entry.id === 'N-GRAPH-01')!),
    );
    expect(graph.frames).toEqual([{ region: null, origin: [560, 480], sx: 30, sy: 30 }]);
    const compare = FIXTURES.find((entry) => entry.id === 'F-REG-01')!;
    const regions = validateBoardActions(boardInputOf(compare), ctxOf(compare));
    expect(regions.frames).toEqual([
      { region: 'compare_right', origin: [560, 480], sx: 30, sy: 30 },
      { region: 'compare_left', origin: [100, 480], sx: 40, sy: 40 },
    ]);
  });

  it('false-positive rate on the staging controls is zero', () => {
    const controls = rows.filter((entry) => !entry.id.startsWith('F-'));
    const wrong = controls
      .map(judge)
      .filter(
        (row) => row.verdict !== row.expected || row.codes.join() !== row.expectedCodes.join(),
      );
    expect(controls).toHaveLength(17);
    expect(wrong).toEqual([]);
  });

  // Evidence helper: GTP_DG4_VERDICT_TABLE=<path> writes the verdict table there.
  it.runIf(Boolean(process.env.GTP_DG4_VERDICT_TABLE))('writes the verdict table', () => {
    const lines = [
      '| Fixture | Expected | Codes expected | Verdict | Codes | Extras |',
      '|---|---|---|---|---|---|',
    ];
    for (const entry of [...rows, FIXTURES.find((item) => item.id === 'R-PIN-01')!]) {
      const row = judge(entry);
      const extras = row.codes.filter((code) => !row.expectedCodes.includes(code));
      lines.push(
        `| ${row.id} | ${row.expected} | ${row.expectedCodes.join(', ') || '—'} | ${row.verdict} | ${row.codes.join(', ') || '—'} | ${extras.join(', ') || '—'} |`,
      );
    }
    writeFileSync(process.env.GTP_DG4_VERDICT_TABLE!, `${lines.join('\n')}\n`);
  });
});
