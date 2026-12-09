import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import {
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { WHITEBOARD_EPISODE_LEARNER_REFUSAL } from '@/lib/server/teaching-package/learner-quiz-delivery';
import { projectWhiteboardEpisodeForLearner } from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';

const runtimeDigest = 'a'.repeat(64);
const allowed = '/api/classroom-media/lesson/media/student.png';
const withheld = '/api/classroom-media/lesson/media/teacher-guide.png';
const capabilities = new Set([
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability(runtimeDigest),
]);
const position = {
  episodeId: 'episode',
  lastVisibleStepId: 'after',
  firstHeldStepId: null as string | null,
};
const options = {
  position,
  capabilities,
  acceptedRuntimeDigests: [runtimeDigest],
  allowedImageRefs: new Set([allowed]),
};

function episode(ops: WhiteboardOp[] = []): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      title: 'Board practice',
      lang: 'en',
      steps: [
        {
          id: 'prompt',
          title: 'Try this',
          say: 'Draw one line.',
          sentences: [{ id: 'start', text: 'Draw one line.' }],
          ops,
        },
        {
          id: 'answer',
          title: 'PROTECTED_TITLE',
          say: 'PROTECTED_ANSWER',
          sentences: [{ id: 'hidden-sentence', text: 'PROTECTED_ANSWER' }],
          ops: [{ op: 'write', id: 'secret-drawing', x: 10, y: 50, text: 'PROTECTED_DRAWING' }],
        },
        {
          id: 'after',
          title: 'Future step',
          say: 'FUTURE_NARRATION',
          sentences: [{ id: 'future-sentence', text: 'FUTURE_NARRATION' }],
          ops: [],
        },
      ],
    },
  };
}

describe('native learner projection', () => {
  it('intersects a verified step with the first active hold and omits the entire protected suffix', () => {
    const result = projectWhiteboardEpisodeForLearner(episode(), {
      ...options,
      position: { ...position, firstHeldStepId: 'answer' },
    });
    expect(result).toMatchObject({
      runtimeDigest,
      episode: { program: { steps: [{ id: 'prompt' }] } },
    });
    expect(JSON.stringify(result)).not.toMatch(/PROTECTED_|FUTURE_|secret-drawing|hidden-sentence/);
    expect(
      projectWhiteboardEpisodeForLearner(episode(), {
        ...options,
        position: { ...position, lastVisibleStepId: 'answer' },
      }),
    ).toMatchObject({ episode: { program: { steps: [{ id: 'prompt' }, { id: 'answer' }] } } });
  });

  it('uses the established unavailable response when the verified position or runtime cannot be used', () => {
    for (const overrides of [
      { position: null },
      { position: { ...position, episodeId: 'another-episode' } },
      { position: { ...position, lastVisibleStepId: 'missing-step' } },
      { position: { ...position, firstHeldStepId: 'missing-hold' } },
      { position: { ...position, firstHeldStepId: 'prompt' } },
      { capabilities: new Set([WHITEBOARD_EPISODE_CAPABILITY]) },
      { acceptedRuntimeDigests: ['b'.repeat(64)] },
    ]) {
      expect(projectWhiteboardEpisodeForLearner(episode(), { ...options, ...overrides })).toEqual(
        WHITEBOARD_EPISODE_LEARNER_REFUSAL,
      );
    }
  });

  it('keeps allowed visuals and omits withheld source bytes and references', () => {
    const input = episode([
      { op: 'image', id: 'allowed-image', x: 10, y: 10, w: 40, h: 40, src: allowed },
      {
        op: 'image',
        id: 'withheld-image',
        x: 70,
        y: 10,
        w: 40,
        h: 40,
        src: withheld,
        alt: 'PRIVATE_ALT',
      },
      {
        op: 'connector',
        id: 'withheld-link',
        from: 'allowed-image',
        to: 'withheld-image',
        label: 'PRIVATE_LABEL',
      },
      {
        op: 'refer',
        ids: [
          'previous-allowed',
          'allowed-image',
          'withheld-image',
          'withheld-link',
          'future-object',
        ],
      },
      { op: 'transform', target: 'withheld-image', kind: 'geometric', dx: 10 },
      { op: 'erase', ids: ['withheld-image', 'allowed-image'] },
    ]);
    const original = structuredClone(input);
    const result = projectWhiteboardEpisodeForLearner(input, {
      ...options,
      position: { ...position, lastVisibleStepId: 'prompt' },
      predecessorObjectIds: new Set(['previous-allowed', 'withheld-image']),
    });
    expect(result).toMatchObject({
      episode: {
        program: {
          steps: [
            {
              ops: [
                { op: 'image', src: allowed },
                { op: 'refer', ids: ['previous-allowed', 'allowed-image'] },
                { op: 'erase', ids: ['allowed-image'] },
              ],
            },
          ],
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/teacher-guide|withheld-|PRIVATE_|future-object/);
    expect(input).toEqual(original);
  });

  it('copies the checked board fields and keeps widget result keys and private metadata server-side', () => {
    const input = episode([
      {
        op: 'widget',
        id: 'approved-widget',
        kind: 'supply-demand',
        params: { demandShift: 1 },
        expect: { private: 'WIDGET_ANSWER' },
      },
      {
        op: 'widget',
        id: 'private-widget',
        kind: 'supply-demand',
        params: { private: 'WIDGET_SECRET' },
      },
      { op: 'refer', ids: ['private-widget'] },
    ]);
    const step = input.program.steps[0]!;
    Object.assign(step, { privateImage: withheld });
    Object.assign(step.sentences[0]!, {
      delivery: { style: 'INTERNAL_VOICE' },
      privateText: 'PRIVATE_SENTENCE',
    });
    Object.assign(step.ops[0]!, { privateMeta: 'PRIVATE_OP' });
    const result = projectWhiteboardEpisodeForLearner(input, {
      ...options,
      position: { ...position, lastVisibleStepId: 'prompt' },
    });
    expect(result).toMatchObject({
      episode: {
        program: {
          steps: [{ ops: [{ op: 'widget', id: 'approved-widget', params: { demandShift: 1 } }] }],
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /WIDGET_|INTERNAL_|PRIVATE_|teacher-guide|private-widget/,
    );
  });
});
