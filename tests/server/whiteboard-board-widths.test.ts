// The stored widths of a planned board, checked with the ink a browser really draws. A width ends
// where its own work first fails, and the board of an upright phone must hold the whole lesson.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import {
  whiteboardBoardWidths,
  type WhiteboardEpisodeContent,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  checkMeasuredEpisode,
  layoutEpisode,
} from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import { compileReply, math, reply, spot } from '../fixtures/whiteboard-episode/linked-reply';

describe.runIf(existsSync(chromium.executablePath()))('the widths of one lesson', () => {
  const content = async (): Promise<WhiteboardEpisodeContent> => {
    const program = await compileReply(
      reply(
        [math('a', 'x=1')],
        [math('b', 'x=2', null, { place: spot('below', 'a') })],
        [math('c', 'x=3', null, { place: spot('below', 'b') })],
      ),
    );
    return {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        ...program,
        steps: program.steps.map((step) => ({
          ...step,
          say: step.sentences.map(({ text }) => text).join(' '),
        })),
      },
    };
  };
  const at = (program: WhiteboardProgram, width: number) =>
    program.boardLayouts!.find((layout) => layout.width === width)!;

  it('ends at the work that fails, also when the error names no work', async () => {
    const saved = await content();
    expect(whiteboardBoardWidths(saved.program)).toEqual([1600, 1100, 760]);
    // The room of the last line reaches out of this board. The error is about the board's view.
    at(saved.program, 1100).windows = [{ id: 'c', version: 1, left: 900, width: 400 }];
    const { program } = await layoutEpisode(saved, []);
    expect(whiteboardBoardWidths(program)).toEqual([1600, 760]);
    const { steps } = at(program, 1100);
    const [one, two, three] = program.steps.map(({ id }) => steps[id]!);
    // The lines before it keep their places, so nothing tells a student that this width ends.
    expect([one![0], two![0], three![0]]).toEqual([expect.anything(), expect.anything(), null]);
  }, 60_000);

  it('warns the teacher if only the complete wider views can be used', async () => {
    const saved = await content();
    saved.program.boardLayouts = saved.program.boardLayouts!.filter(({ width }) => width !== 760);
    const checked = await checkMeasuredEpisode(saved, []);
    expect(checked.verdict).toBe('pass');
    expect(checked.findings).toContainEqual(
      expect.objectContaining({ code: 'WHITEBOARD_OUT_OF_BOUNDS', severity: 'warning' }),
    );
  }, 60_000);

  it('does not pass a lesson that an upright phone cannot show to its end', async () => {
    const saved = await content();
    expect((await checkMeasuredEpisode(saved, [])).verdict).toBe('pass');
    const last = saved.program.steps[2]!.id;
    at(saved.program, 1100).steps[last] = [null];
    // Another width may end: a phone held sideways or a tablet has a narrower one.
    expect((await checkMeasuredEpisode(saved, [])).verdict).toBe('pass');
    at(saved.program, 760).steps[last] = [null];
    const { verdict, findings } = await checkMeasuredEpisode(saved, []);
    expect(verdict).toBe('fail');
    expect(findings.filter(({ severity }) => severity === 'error')).toMatchObject([
      { path: '/program/steps/2/ops/0' },
    ]);
    // The stored lesson itself is still valid: older readers show its main board.
    expect(checkWhiteboardEpisode(saved).verdict).toBe('pass');
  }, 60_000);
});
