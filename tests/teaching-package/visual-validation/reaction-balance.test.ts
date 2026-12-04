/**
 * GTP DG4-WP1 W1-7: V9 reaction balance, CHEMISTRY (DG4 TE-J prep §1.2 table, D4-7).
 */
import { describe, expect, it } from 'vitest';

import {
  checkReactionBalance,
  reactionFindings,
} from '@/lib/server/teaching-package/visual-validation/reaction-balance';
import { boardPhases } from '@/lib/server/teaching-package/visual-validation/types';

import { boardInputOf, fixture } from './fixture-loader';

describe('V9 reaction balance', () => {
  it('F-CHEM-01 fails, N-CHEM-01 passes', () => {
    expect(reactionFindings(boardPhases(boardInputOf(fixture('F-CHEM-01')))[0]!)).toEqual([
      { code: 'WB_REACTION_UNBALANCED', verdict: 'fail', drawingIds: ['wb_1'] },
    ]);
    expect(reactionFindings(boardPhases(boardInputOf(fixture('N-CHEM-01')))[0]!)).toEqual([]);
  });

  it.each([
    ['\\mathrm{Na}^{+} + \\mathrm{Cl}^{-} \\rightarrow \\mathrm{NaCl}', 'pass'],
    ['\\mathrm{Ca}(\\mathrm{OH})_2 \\rightarrow \\mathrm{Ca}^{2+} + 2\\mathrm{OH}^{-}', 'pass'],
    [
      '\\mathrm{NaCl}(\\mathrm{aq}) \\rightleftharpoons \\mathrm{Na}^{+} + \\mathrm{Cl}^{-}',
      'pass',
    ],
    [
      '\\mathrm{CH}_4 + 2\\mathrm{O}_2 \\rightarrow \\mathrm{CO}_2 + 2\\mathrm{H}_2\\mathrm{O}',
      'pass',
    ],
    ['\\mathrm{Na} \\rightarrow \\mathrm{Na}^{+}', 'fail'],
    [
      '\\mathrm{CH}_4 + \\mathrm{O}_2 \\rightarrow \\mathrm{CO}_2 + \\mathrm{H}_2\\mathrm{O}',
      'fail',
    ],
    ['\\mathrm{Fe} + \\mathrm{e}^{-} \\rightarrow \\mathrm{Fe}^{-}', 'unverifiable'],
    ['A \\rightarrow B \\rightarrow C', 'unverifiable'],
    ['y = 3x + 8', null],
  ])('%s → %s', (latex, verdict) => {
    expect(checkReactionBalance(latex)).toBe(verdict);
  });
});
