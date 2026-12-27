import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { whiteboardProgramAt, whiteboardBoardWidths } from '@openmaic/dsl';
import { parseWhiteboardEpisodeResponse } from '@openmaic/generation';
import {
  compileGuidedBoardAuthoring,
  normalizeGuidedWriteText,
} from '@/lib/server/teaching-package/whiteboard-episode/guided-board-authoring';
import { normalizeBoardLatex } from '@/lib/server/teaching-package/whiteboard-episode/equation-normalization';
import { resolveBoardPlacement } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import { checkMeasuredEpisode } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import {
  normalizeDigits,
  normalizeDigitsInLatex,
} from '@/lib/server/teaching-package/learner-first-source';

const fixture = process.env.WB_MARGIN_SCENE_212;
it.skipIf(!fixture)(
  'replays the saved lesson 212 scene 4 through placement, parsing and measured checks',
  async () => {
    const { rejected } = JSON.parse(readFileSync(fixture!, 'utf8'));
    const body = JSON.parse(rejected);
    delete body.checks;
    const episodeId = body.program.episodeId;
    expect(episodeId).toBe('angle-addition');
    const style = 'arabic-indic';
    const normalizeLatex = (latex: string) =>
      normalizeDigitsInLatex(normalizeBoardLatex(latex), style);
    const normalizeText = (text: string) =>
      normalizeGuidedWriteText(text, (prose) => normalizeDigits(prose, style), normalizeLatex);
    const authored = compileGuidedBoardAuthoring(JSON.stringify(body), [], normalizeLatex, true);
    const context = {
      episodeId,
      normalizeText,
      normalizeLatex,
      adaptive: true,
      semanticFigures: true,
      semanticMarks: true,
      blockLayout: true,
      repairTables: true,
      guidedBoard: true,
      boardLinks: true,
      boardView: true,
      penGestures: true,
      language: 'ar',
    };
    const result = await resolveBoardPlacement(authored, context);
    const parsed = parseWhiteboardEpisodeResponse(result, context);

    const { program } = parsed.content;
    const widths = whiteboardBoardWidths(program);
    expect(widths).toEqual([1600, 1100, 760]);
    expect(program.steps.length).toBe(body.program.steps.length);
    for (const width of widths) {
      const view = whiteboardProgramAt(program, width);
      const op = view.steps[1]!.ops[1]!;
      if (op.op !== 'write') throw new Error('Expected the postulate');
      expect(op.id).toBe('angle-addition-statement');
      expect(op.text.replace(/\s+/g, ' ')).toBe(normalizeText(body.program.steps[1].ops[1].text));
      expect(op.size).toBeGreaterThanOrEqual(width === 760 ? 31 : 28);
      console.log('scene 4', {
        width,
        steps: view.steps.length,
        size: op.size,
        lines: op.text.split('\n').length,
      });
    }
    const checked = await checkMeasuredEpisode(parsed.content, []);
    expect(checked.findings).toEqual([]);
    expect(checked.verdict).toBe('pass');
  },
  90000,
);
