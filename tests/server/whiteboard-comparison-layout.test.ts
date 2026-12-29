import { expect, it, vi } from 'vitest';
import { whiteboardBoardWidths, whiteboardProgramAt } from '@openmaic/dsl';
import {
  compileReply,
  line,
  math,
  part,
  reply,
  spot,
} from '../fixtures/whiteboard-episode/linked-reply';

vi.mock(
  '@/lib/server/teaching-package/whiteboard-episode/measured-layout',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >()),
    measureBoardInk: async (entries: { op: unknown }[]) =>
      (await import('../fixtures/whiteboard-episode/linked-reply')).plainMetrics(entries),
  }),
);

const below = (id: string) => ({ place: spot('below', id) });

it.each(['ar-SA', 'en'])(
  'keeps a shared title above both tracks and the conclusion below (%s)',
  async (lang) => {
    const first = [
      line('heading', 'Two alternative paths to the answer', null, { role: 'title' }),
      math('first', 'a+5=8', null, below('heading')),
      math('a', 'a=3', [part('first')], { ...below('first'), role: 'result' }),
    ];
    const input = reply(
      first,
      [
        math('second', '2b-1=7', null, { place: spot('column', 'first') }),
        math('middle', '2b=8', [part('second')], below('second')),
        math('b', 'b=4', [part('middle')], { ...below('middle'), role: 'result' }),
      ],
      [
        line('conclusion', 'Compare both answers', [part('a'), part('b')], {
          role: 'note',
          ...below('heading'),
        }),
      ],
    );
    const prefix = reply(first);
    input.program.lang = prefix.program.lang = lang;
    const before = await compileReply(prefix);
    const full = await compileReply(input);
    expect(whiteboardBoardWidths(full)).toHaveLength(3);
    for (const width of whiteboardBoardWidths(full)) {
      const board = whiteboardProgramAt(full, width);
      expect(board.steps[0]).toEqual(whiteboardProgramAt(before, width).steps[0]);
      const [title, left, answer, right, , result, summary] = board.steps.flatMap((s) => s.ops);
      if (
        title?.op !== 'write' ||
        left?.op !== 'equation' ||
        right?.op !== 'equation' ||
        answer?.op !== 'equation' ||
        result?.op !== 'equation' ||
        summary?.op !== 'write'
      )
        throw Error('incomplete comparison');
      expect(left.y).toBeGreaterThan(title.y);
      if (width === 1600) {
        expect(left.y).toBe(right.y);
        expect(Math.abs(right.x - left.x)).toBeGreaterThan(100);
      } else if (width === 760) {
        expect(right.y).toBeGreaterThan(answer.y);
      }
      expect(summary.y).toBeGreaterThan(Math.max(answer.y, result.y) + 40);
    }
  },
);
