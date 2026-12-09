/**
 * WB-C04: one valid whiteboard episode scene (the WB-C02 board program contract), for the
 * reader-audit tests: the write boundary, the learner refusal, review, compliance and
 * export. It carries an extension op, a cue, a protected source image and narration, so a
 * test can assert that none of them leaks where the episode is refused.
 */
import type { AppScene, WhiteboardEpisodeContent } from '@/lib/types/stage';

/** Strings that only the episode's content and narration carry (a leak test searches for them). */
export const EPISODE_PRIVATE_STRINGS = [
  'episode-wb-1',
  'step-wb-1',
  'sentence-wb-1',
  'eq-wb-1',
  'img-wb-1',
  'x^2 = 4',
  'src_wb_1.png',
  'نكتب المعادلة الأولى.',
] as const;

export function whiteboardEpisodeContent(stageId: string): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode-wb-1',
      title: 'حل المعادلة',
      lang: 'ar',
      steps: [
        {
          id: 'step-wb-1',
          title: 'المعادلة',
          say: 'نكتب المعادلة الأولى.',
          sentences: [{ id: 'sentence-wb-1', text: 'نكتب المعادلة الأولى.' }],
          ops: [
            {
              op: 'equation',
              id: 'eq-wb-1',
              x: 100,
              y: 100,
              latex: 'x^2 = 4',
              cue: { sentenceId: 'sentence-wb-1', text: 'المعادلة' },
            },
            {
              op: 'image',
              id: 'img-wb-1',
              x: 900,
              y: 100,
              w: 300,
              h: 200,
              src: `/api/classroom-media/${stageId}/media/src_wb_1.png`,
            },
          ],
        },
      ],
    },
  };
}

export function whiteboardEpisodeScene(id: string, stageId: string, order: number): AppScene {
  return {
    id,
    stageId,
    type: 'whiteboard-episode',
    title: 'Episode 1',
    order,
    content: whiteboardEpisodeContent(stageId),
    actions: [{ id: `${id}-speech`, type: 'speech', text: 'نكتب المعادلة الأولى.' }],
    createdAt: 1,
    updatedAt: 1,
  };
}
