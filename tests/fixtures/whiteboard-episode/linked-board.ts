import type { WhiteboardEpisodeContent } from '@openmaic/dsl';

/**
 * A small measured board without mathematics. Each new line names its exact earlier work, one
 * object is erased and written again under the same id, and the last step is still protected.
 */
export function linkedBoardContent(): WhiteboardEpisodeContent {
  const cue = (sentenceId: string, text: string) => ({ sentenceId, text });
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'linked',
      title: 'Linked board',
      lang: 'en',
      penGestures: true,
      guidedBoard: true,
      boardLinks: {
        v: 1,
        links: [
          {
            id: 'effect',
            version: 1,
            sources: [{ target: { id: 'cause', text: 'heat' }, versions: [1] }],
          },
          {
            id: 'result',
            version: 1,
            sources: [
              { target: { id: 'effect' }, versions: [1] },
              { target: { id: 'cause' }, versions: [2] },
            ],
          },
        ],
      },
      boardView: {
        v: 1,
        width: 1600,
        height: 900,
        tops: [0, 900],
        bottom: 1400,
        tones: [
          { id: 'cause', version: 1, tone: 'a', links: [{ id: 'effect', version: 1 }] },
          { id: 'cause', version: 2, tone: 'b', links: [{ id: 'result', version: 1 }] },
          { id: 'result', version: 1, tone: 'result' },
        ],
      },
      boardLayouts: [
        {
          width: 760,
          height: 920,
          tops: [0, 700],
          bottom: 1700,
          steps: {
            ask: [{ x: 40, y: 60 }],
            work: [{ x: 40, y: 200 }, { x: 40, y: 300 }, null, { x: 40, y: 400 }],
            close: [{ x: 40, y: 1100 }],
          },
        },
      ],
      steps: [
        {
          id: 'ask',
          title: 'What moves the air?',
          say: 'What moves the air?',
          sentences: [{ id: 's-ask', text: 'What moves the air?' }],
          ops: [{ op: 'write', id: 'topic', x: 700, y: 60, text: 'air', cue: cue('s-ask', 'air') }],
        },
        {
          id: 'work',
          title: 'Warm and cool air',
          say: 'The heat rises. So air moves up. Cool air sinks.',
          sentences: [
            { id: 's-heat', text: 'The heat rises.' },
            { id: 's-move', text: 'So air moves up.' },
            { id: 's-cool', text: 'Cool air sinks.' },
          ],
          ops: [
            {
              op: 'write',
              id: 'cause',
              x: 200,
              y: 200,
              text: 'heat rises',
              cue: cue('s-heat', 'heat'),
            },
            {
              op: 'write',
              id: 'effect',
              x: 900,
              y: 200,
              text: 'air moves',
              cue: cue('s-move', 'air'),
            },
            { op: 'erase', ids: ['cause'], cue: cue('s-cool', 'Cool') },
            {
              op: 'write',
              id: 'cause',
              x: 200,
              y: 200,
              text: 'cool sinks',
              cue: cue('s-cool', 'sinks'),
            },
          ],
        },
        {
          id: 'close',
          title: 'PROTECTED_TITLE',
          say: 'PROTECTED_ANSWER',
          sentences: [{ id: 's-close', text: 'PROTECTED_ANSWER' }],
          ops: [
            {
              op: 'write',
              id: 'result',
              x: 600,
              y: 1100,
              text: 'PROTECTED_WIND',
              cue: cue('s-close', 'PROTECTED_ANSWER'),
            },
          ],
        },
      ],
    },
  } as WhiteboardEpisodeContent;
}

/** The same board, where one result is an equation wider than its room. */
export function wideLinkedBoardContent(): WhiteboardEpisodeContent {
  const content = linkedBoardContent();
  const { boardView, steps } = content.program;
  const { ops } = steps[1]!;
  const { cue } = ops[1]!;
  ops[1] = { op: 'equation', id: 'effect', x: 900, y: 200, latex: 'pV = nRT', cue };
  boardView!.windows = [{ id: 'effect', version: 1, left: 500, width: 600 }];
  return content;
}

/** One second for each sentence, and each drawing in the middle of its own sentence. */
export const LINKED_BOARD_WINDOWS = ['s-ask', 's-heat', 's-move', 's-cool', 's-close'].map(
  (sentenceId, i) => ({
    sentenceId,
    startMs: i * 1000,
    endMs: (i + 1) * 1000,
    source: 'segment' as const,
  }),
);

export function linkedBoardTimeline() {
  const { steps } = linkedBoardContent().program;
  return {
    formatVersion: 1 as const,
    episodeId: 'linked',
    entries: steps.flatMap((step) =>
      step.ops.map((op, opIndex) => {
        const sentenceId = (op as { cue: { sentenceId: string } }).cue.sentenceId;
        const { startMs } = LINKED_BOARD_WINDOWS.find((w) => w.sentenceId === sentenceId)!;
        const from = startMs + (op.op === 'erase' ? 100 : 300);
        return {
          kind: 'op' as const,
          stepId: step.id,
          opIndex,
          sentenceId,
          startMs: from,
          endMs: from + (op.op === 'erase' ? 100 : 400),
        };
      }),
    ),
  };
}
