import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import {
  whiteboardBoardViewError,
  whiteboardBoardWidths,
  whiteboardProgramAt,
} from '@openmaic/dsl';
import { compileReply, reply, spot } from '../fixtures/whiteboard-episode/linked-reply';

it.runIf(existsSync(chromium.executablePath()))(
  'keeps an unbreakable first column in the phone room with the board font',
  async () => {
    const word = 'W'.repeat(19);
    const program = await compileReply(
      reply([
        {
          op: 'table',
          id: 'data',
          rows: [
            ['A', 'B'],
            [word, word],
          ],
          color: null,
          place: spot(),
        },
      ]),
    );
    expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
    expect(whiteboardBoardViewError(program)).toBeNull();
    const phone = whiteboardProgramAt(program, 760);
    const table = phone.boardView!.tables!.find(({ id }) => id === 'data')!;
    expect(table.room).toMatchObject({ scrollFirst: true });
    const words = phone.steps
      .flatMap(({ ops }) => ops)
      .filter((op) => op.op === 'write' && op.text === word);
    expect(words).toHaveLength(2);
    for (const op of words) expect(op.op === 'write' && op.size).toBeGreaterThanOrEqual(31);
  },
  30_000,
);
