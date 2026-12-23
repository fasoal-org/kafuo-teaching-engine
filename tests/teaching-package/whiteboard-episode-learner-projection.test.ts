import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import {
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import {
  sanitizeLearnerDelivery,
  WHITEBOARD_EPISODE_LEARNER_REFUSAL,
} from '@/lib/server/teaching-package/learner-quiz-delivery';
import {
  authorizedWhiteboardSceneProjections,
  projectWhiteboardEpisodeForLearner,
} from '@/lib/server/teaching-package/whiteboard-episode/learner-projection';

import { learnerCheckpointOf } from '@/lib/server/tutor/kafuo-integration-client';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { linkedBoardContent } from '../fixtures/whiteboard-episode/linked-board';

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

describe('a measured board with links', () => {
  type Position = typeof options.position & {
    sentenceBoundary?: {
      lastVisibleSentenceId: string;
      allowedOpIndices: Set<number>;
      holdOpen?: boolean;
    };
  };
  const project = (pos: Partial<Position>, content = linkedBoardContent()) => {
    const projected = projectWhiteboardEpisodeForLearner(content, {
      ...options,
      position: { episodeId: 'linked', lastVisibleStepId: 'work', firstHeldStepId: null, ...pos },
    });
    if (!('episode' in projected)) throw new Error('refused');
    return projected;
  };

  it('sends nothing that names, places or counts the work after the released part', () => {
    const { episode, sourceOpIndices } = project({ firstHeldStepId: 'close' });
    const { boardLinks, boardView, boardLayouts } = episode.program;
    expect(boardLinks!.links.map(({ id }) => id)).toEqual(['effect']);
    expect(boardView).toEqual({
      v: 1,
      width: 1600,
      height: 900,
      tops: [0],
      // The second colour follows from the protected result, so it waits for it.
      tones: [{ id: 'cause', version: 1, tone: 'a' }],
    });
    expect(boardLayouts).toHaveLength(1);
    expect(boardLayouts![0]).toMatchObject({ width: 760, tops: [0] });
    expect(Object.keys(boardLayouts![0]!.steps)).toEqual(['ask', 'work']);
    expect([...sourceOpIndices]).toEqual([
      ['ask', [0]],
      ['work', [0, 1, 2, 3]],
    ]);
    const sent = JSON.stringify(episode);
    expect(sent).not.toMatch(/PROTECTED|bottom|"result"|close/);
  });

  it('cuts links, colours and places at a stop inside a step', () => {
    const { episode, sourceOpIndices } = project({
      sentenceBoundary: { lastVisibleSentenceId: 's-heat', allowedOpIndices: new Set([0]) },
    });
    const { boardLinks, boardView, boardLayouts, steps } = episode.program;
    expect(steps.at(-1)!.ops).toHaveLength(1);
    expect(boardLinks).toEqual({ v: 1, links: [] });
    // Its colour follows from a line that is not out yet. The later use of the same id is a
    // later version: neither its colour nor its place is sent.
    expect(boardView!.tones).toEqual([]);
    expect(boardLayouts![0]!.steps.work).toEqual([{ x: 40, y: 200 }]);
    expect(sourceOpIndices.get('work')).toEqual([0]);
  });

  it.each(['a new', 'an older'])('%s board has no title of its own before its end', (kind) => {
    const content = linkedBoardContent();
    if (kind === 'an older') {
      delete content.program.boardLinks;
      delete content.program.boardView;
      delete content.program.boardLayouts;
    }
    const [program, name] = ['The wind is 7', 'So the wind is 7'];
    content.program.title = program;
    const scene = { id: 's', stageId: 'g', type: 'whiteboard-episode', title: name, order: 2 };
    const stored = { ...scene, content };
    const steps = content.program.steps;
    const sentences = steps.flatMap((step) => step.sentences.map(({ id }) => ({ step, id })));
    const read = (stop: (typeof sentences)[number], holdOpen: boolean) => {
      const { episode } = project(
        {
          lastVisibleStepId: stop.step.id,
          sentenceBoundary: {
            lastVisibleSentenceId: stop.id,
            allowedOpIndices: new Set(stop.step.ops.map((_, i) => i)),
            holdOpen,
          },
        },
        content,
      );
      return sanitizeLearnerDelivery(
        { scenes: [stored] },
        new Map([['s', episode.program]]),
        holdOpen ? 's' : undefined,
      ) as { scenes: { title: string; content: { program: { title: string } } }[] };
    };
    // Refused before anything is out, and held or passing at every sentence.
    const refused = sanitizeLearnerDelivery(stored);
    expect(refused).toEqual({ ...scene, title: '', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
    sentences.forEach((stop, i) => {
      for (const holdOpen of [true, false]) {
        const sent = read(stop, holdOpen);
        if (i + 1 === sentences.length && !holdOpen) {
          expect(sent.scenes[0]).toMatchObject({
            title: name,
            content: { program: { title: program } },
          });
        } else {
          expect(JSON.stringify(sent)).not.toContain('wind is 7');
          expect(sent.scenes[0]!.title).toBe('What moves the air?');
        }
      }
    });
  });

  it('says nothing of which offered answer is right', () => {
    // The same board, stopped at the same place. Only what is stored for later differs.
    const sent = (answer: string) => {
      const content = linkedBoardContent();
      const [ask, work] = content.program.steps;
      ask!.sentences[0]!.text = ask!.say = 'Is air 9 or 12?';
      ask!.title = content.program.title = answer;
      work!.title = content.program.steps[2]!.title = answer;
      const boundary = {
        lastVisibleSentenceId: 's-ask',
        allowedOpIndices: new Set([0]),
        holdOpen: true,
      };
      const { episode } = project(
        { lastVisibleStepId: 'ask', sentenceBoundary: boundary },
        content,
      );
      const scene = { id: 's', stageId: 'g', type: 'whiteboard-episode', title: answer, order: 2 };
      return JSON.stringify(
        sanitizeLearnerDelivery(
          { scenes: [{ ...scene, content }] },
          new Map([['s', episode.program]]),
          's',
        ),
      );
    };
    expect(sent('9')).toBe(sent('12'));
    expect(sent('9')).toContain('Is air 9 or 12?');
  });

  it('keeps the title of a step until its last stop is over', () => {
    const read = (holdOpen: boolean) =>
      project({
        sentenceBoundary: {
          lastVisibleSentenceId: 's-cool',
          allowedOpIndices: new Set([0, 1, 2, 3]),
          holdOpen,
        },
      }).episode.program.steps.map(({ title }) => title);
    expect(read(true)).toEqual(['What moves the air?', 'The heat rises.']);
    expect(read(false)).toEqual(['What moves the air?', 'Warm and cool air']);
    // A cursor that counts whole steps only: the next step is held, so this one ends at a stop.
    const whole = project({ firstHeldStepId: 'close' }).episode.program.steps;
    expect(whole.map(({ title }) => title)).toEqual(['What moves the air?', 'The heat rises.']);
  });

  it('never names protected work in a title, whatever the age of the lesson', () => {
    const content = linkedBoardContent();
    content.program.title = 'PROTECTED_PROGRAM';
    const partial = project({ firstHeldStepId: 'close' }, content).episode.program;
    expect(partial.title).toBe('What moves the air?');
    expect(project({ lastVisibleStepId: 'close' }, content).episode.program.title).toBe(
      'PROTECTED_PROGRAM',
    );
    const scene = { id: 's', stageId: 'g', type: 'whiteboard-episode', order: 2 };
    const refused = { ...scene, title: 'PROTECTED_SCENE', content };
    const sent = sanitizeLearnerDelivery(refused) as Record<string, unknown>;
    expect(sent).toEqual({ ...scene, title: '', content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
    const open = sanitizeLearnerDelivery(refused, new Map([['s', partial]]));
    expect(JSON.stringify(open)).not.toMatch(/PROTECTED/);

    const { boardLinks: _links, ...older } = content.program;
    for (const program of [older, undefined, 'PROTECTED'])
      expect(sanitizeLearnerDelivery({ ...refused, content: { ...content, program } })).toEqual(
        sent,
      );
  });

  it('keeps every place with its own drawing when one drawing is withheld', () => {
    const content = linkedBoardContent();
    content.program.steps[1]!.ops.unshift({
      op: 'image',
      id: 'teacher-only',
      x: 10,
      y: 10,
      w: 20,
      h: 20,
      src: withheld,
      cue: { sentenceId: 's-heat', text: 'The' },
    } as WhiteboardOp);
    content.program.boardLayouts![0]!.steps.work!.unshift({ x: 7, y: 7, w: 5, h: 5 });
    const { episode, sourceOpIndices } = project({ firstHeldStepId: 'close' }, content);
    expect(sourceOpIndices.get('work')).toEqual([1, 2, 3, 4]);
    expect(episode.program.boardLayouts![0]!.steps.work).toEqual([
      { x: 40, y: 200 },
      { x: 40, y: 300 },
      null,
      { x: 40, y: 400 },
    ]);
    expect(JSON.stringify(episode)).not.toContain('teacher-only');
  });

  it('drops a link when one of its sources was withheld, and says nothing of it', () => {
    const content = linkedBoardContent();
    Object.assign(content.program.steps[1]!.ops[0]!, {
      op: 'image',
      src: withheld,
      w: 20,
      h: 20,
      text: undefined,
    });
    content.program.boardLinks!.links[0]!.sources[0]!.target = { id: 'cause' };
    const cleaned = JSON.parse(JSON.stringify(content)) as WhiteboardEpisodeContent;
    const { episode } = project({ firstHeldStepId: 'close' }, cleaned);
    expect(episode.program.boardLinks).toEqual({ v: 1, links: [] });
  });
});

describe('native learner projection', () => {
  it('only sends guided page origins with disclosed ink, including a sentence hold', () => {
    const input = episode([{ op: 'write', id: 'visible', x: 40, y: 130, text: 'first' }]);
    Object.assign(input.program, {
      guidedBoard: true,
      penGestures: true,
      guidedViewTops: [80, 980],
    });
    Object.assign(input.program.steps[1]!.ops[0]!, { y: 1040 });
    const project = (
      pos: typeof options.position & {
        sentenceBoundary?: {
          lastVisibleSentenceId: string;
          allowedOpIndices: Set<number>;
        };
      },
    ) => projectWhiteboardEpisodeForLearner(input, { ...options, position: pos });
    expect(project(position)).toMatchObject({
      episode: { program: { guidedViewTops: [80, 980] } },
    });
    expect(project({ ...position, firstHeldStepId: 'answer' })).toMatchObject({
      episode: { program: { guidedViewTops: [80] } },
    });
    expect(
      project({
        ...position,
        lastVisibleStepId: 'answer',
        sentenceBoundary: {
          lastVisibleSentenceId: 'hidden-sentence',
          allowedOpIndices: new Set(),
        },
      }),
    ).toMatchObject({ episode: { program: { guidedViewTops: [80] } } });
  });
  it('removes a pointing effect when its target was withheld or already erased', () => {
    const cue = { sentenceId: 'start', text: 'Draw' };
    const input = episode([
      { op: 'rect', id: 'present', x: 20, y: 20, w: 20, h: 20 },
      { op: 'image', id: 'withheld-target', x: 50, y: 20, w: 20, h: 20, src: withheld },
      { op: 'spotlight', target: 'present', cue },
      { op: 'laser', target: 'withheld-target', cue },
      { op: 'erase', ids: ['present'] },
      { op: 'laser', target: 'present', cue },
    ]);
    const projected = projectWhiteboardEpisodeForLearner(input, {
      ...options,
      position: { ...position, lastVisibleStepId: 'prompt' },
    });
    expect(projected).toMatchObject({
      sourceStepOpIndices: [0, 2, 4],
      episode: {
        program: {
          steps: [
            {
              ops: [
                { op: 'rect', id: 'present' },
                { op: 'spotlight', target: 'present' },
                { op: 'erase', ids: ['present'] },
              ],
            },
          ],
        },
      },
    });
    expect(JSON.stringify(projected)).not.toContain('withheld-target');
  });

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

describe('completed native scenes at a Staff Preview checkpoint', () => {
  const stageId = 'approved-stage';
  const versionId = 'approved-version';

  function setup() {
    function scene(id: string, order: number, narration: string) {
      const content = episode([
        {
          op: 'write',
          id: 'known-drawing',
          x: 1,
          y: 2,
          text: narration,
          cue: { sentenceId: 'start', text: narration.split(' ')[0]! },
        },
        { op: 'image', id: 'asset-drawing', x: 1, y: 2, w: 8, h: 8, src: 'PRIVATE_IMAGE' },
        { op: 'connector', id: 'asset-link', from: 'known-drawing', to: 'asset-drawing' },
      ]);
      content.program.episodeId = id;
      content.program.steps = [
        {
          ...content.program.steps[0]!,
          say: narration,
          sentences: [{ id: 'start', text: narration }],
        },
      ];
      return {
        id,
        stageId,
        type: 'whiteboard-episode',
        title: id,
        order,
        content,
        actions: [{ type: 'speech', id: 'speech', text: narration, audioId: 'PRIVATE_AUDIO' }],
        visualValidation: 'PRIVATE_REVIEW',
      };
    }
    const first = scene('previous', 1, 'Completed teaching.');
    const second = scene('other-previous', 2, 'Earlier teaching completed.');
    const current = scene('current', 3, 'CURRENT_PRIVATE_NARRATION');
    const future = scene('future', 4, 'FUTURE_PRIVATE_NARRATION');
    const scenes = [first, second, current, future];
    const checkpoint = {
      kind: 'scene-v1' as const,
      stageId,
      versionId,
      currentSceneId: current.id,
      previousSceneIds: [first.id, second.id],
    };
    return {
      first,
      second,
      current,
      future,
      body: { scenes },
      options: {
        stageId,
        versionId,
        checkpoint,
        scenes,
        capabilities,
        heldSceneIds: [],
        runtimeDigestFor: () => runtimeDigest,
      },
    };
  }

  it('keeps every lasting drawing of an earlier board in its own place when a mark is left out', () => {
    const { options, first, current } = setup();
    const linked = (scene: typeof first) => {
      const content = linkedBoardContent();
      content.program.episodeId = scene.id;
      const text = content.program.steps.map(({ say }) => say).join(' ');
      return { ...scene, content, actions: [{ type: 'speech', id: 'speech', text }] };
    };
    const earlier = linked(first);
    const marked = structuredClone(earlier);
    // A temporary mark between two drawings of the same step.
    marked.content.program.steps[1]!.ops.splice(1, 0, {
      op: 'mark',
      id: 'passing',
      target: { id: 'cause' },
      style: 'underline',
      persistence: 'temporary',
      cue: { sentenceId: 's-heat', text: 'rises' },
    } as WhiteboardOp);
    marked.content.program.boardLayouts![0]!.steps.work!.splice(1, 0, null);
    const boardOf = (before: typeof earlier) => {
      const scenes = [before, linked(current)];
      return authorizedWhiteboardSceneProjections(
        { scenes },
        {
          ...options,
          scenes,
          checkpoint: { ...options.checkpoint, previousSceneIds: [first.id] },
          includePredecessors: true,
          currentPosition: {
            episodeId: current.id,
            lastVisibleStepId: 'work',
            firstHeldStepId: null,
          },
        },
      ).get(first.id)!;
    };
    const sent = boardOf(marked);
    expect(sent.steps[1]!.ops.map(({ op }) => op)).toEqual(['write', 'write', 'erase', 'write']);
    expect(sent.boardLayouts![0]!.steps.work).toEqual([
      { x: 40, y: 200 },
      { x: 40, y: 300 },
      null,
      { x: 40, y: 400 },
    ]);
    // The same bytes as a board that never had the mark, and a player reads them.
    expect(sent).toEqual(boardOf(earlier));
    const load = (program: typeof sent) =>
      parseWhiteboardHostMessage(
        whiteboardHostMessage('load', { episodes: [{ episodeId: first.id, program }] }),
      );
    expect(load(sent)?.kind).toBe('load');
    const broken = structuredClone(sent);
    broken.boardLayouts![0]!.steps.work!.pop();
    expect(load(broken)).toBeNull();
  });

  it('projects the exact acknowledged earlier scenes at both response shapes and withholds excess fields', () => {
    const { body, options, first, current } = setup();
    const projections = authorizedWhiteboardSceneProjections(body, options);
    expect([...projections.keys()]).toEqual(['previous', 'other-previous']);
    const full = sanitizeLearnerDelivery(body, projections);
    expect(full).toMatchObject({
      scenes: [
        {
          content: {
            type: 'whiteboard-episode',
            formatVersion: 1,
            program: {
              steps: [{ ops: [{ op: 'write', id: 'known-drawing', text: 'Completed teaching.' }] }],
            },
          },
        },
        { content: { program: { episodeId: 'other-previous' } } },
        { content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
        { content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
      ],
    });
    expect(JSON.stringify(full)).not.toMatch(/PRIVATE_|asset-link|\"cue\"|\"actions\"/);
    expect(
      sanitizeLearnerDelivery(first, authorizedWhiteboardSceneProjections(first, options)),
    ).toMatchObject({ content: { program: { episodeId: first.id } } });
    expect(
      sanitizeLearnerDelivery(current, authorizedWhiteboardSceneProjections(current, options)),
    ).toMatchObject({ content: WHITEBOARD_EPISODE_LEARNER_REFUSAL });
  });

  it('keeps only current signed cues to delivered sentences and withholds the held suffix', () => {
    const { body, options, first, second, current, future } = setup();
    const step = current.content.program.steps[0]!;
    const delivered = { id: 'visible-sentence', text: 'This drawing is visible.' };
    const held = { id: 'held-sentence', text: 'HELD_SENTENCE_TEXT' };
    const cue = { sentenceId: delivered.id, text: 'drawing' };
    const heldCue = { sentenceId: held.id, text: held.text };
    step.say = `${delivered.text} ${held.text}`;
    step.sentences = [delivered, held];
    step.ops = [
      { op: 'rect', id: 'taught-rect', x: 10, y: 20, w: 30, h: 40, cue },
      { op: 'rect', id: 'authorized-uncued', x: 50, y: 20, w: 30, h: 40, cue: heldCue },
      { op: 'write', id: 'held-drawing', x: 90, y: 20, text: 'HELD_INK', cue: heldCue },
    ];
    current.content.program.steps.push({
      id: 'held-step',
      title: 'HELD_STEP',
      say: 'HELD_STEP_NARRATION',
      sentences: [{ id: 'held-step-sentence', text: 'HELD_STEP_NARRATION' }],
      ops: [{ op: 'rect', id: 'held-step-rect', x: 10, y: 20, w: 30, h: 40 }],
    });
    const result = authorizedWhiteboardSceneProjections(body, {
      ...options,
      includePredecessors: true,
      includeCurrentCues: true,
      currentPosition: {
        episodeId: current.id,
        lastVisibleStepId: step.id,
        firstHeldStepId: 'held-step',
        sentenceBoundary: {
          lastVisibleSentenceId: delivered.id,
          allowedOpIndices: new Set([0, 1]),
        },
      },
    });
    expect([...result.keys()]).toEqual([first.id, second.id, current.id]);
    expect(result.has(future.id)).toBe(false);
    expect(JSON.stringify([result.get(first.id), result.get(second.id)])).not.toContain('"cue"');
    expect(result.get(current.id)?.steps).toEqual([
      expect.objectContaining({
        sentences: [delivered],
        ops: [
          expect.objectContaining({ op: 'rect', id: 'taught-rect', cue }),
          { op: 'rect', id: 'authorized-uncued', x: 50, y: 20, w: 30, h: 40 },
        ],
      }),
    ]);
    expect(JSON.stringify(sanitizeLearnerDelivery(body, result))).not.toMatch(
      /HELD_|held-sentence|held-drawing|held-step|FUTURE_PRIVATE_NARRATION/,
    );
  });

  it('refuses duplicate, out-of-order, unknown or foreign checkpoint positions', () => {
    const { body, options } = setup();
    const { checkpoint } = options;
    for (const invalid of [
      { ...checkpoint, stageId: 'foreign' },
      { ...checkpoint, versionId: 'foreign' },
      { ...checkpoint, currentSceneId: 'unknown' },
      { ...checkpoint, previousSceneIds: ['future'] },
      { ...checkpoint, previousSceneIds: ['missing'] },
      { ...checkpoint, previousSceneIds: ['previous', 'previous'] },
      { ...checkpoint, previousSceneIds: ['other-previous', 'previous'] },
    ]) {
      expect(
        authorizedWhiteboardSceneProjections(body, { ...options, checkpoint: invalid }).size,
      ).toBe(0);
    }
  });

  it('carries the measured board into the next signed episode and preserves an earlier erase', () => {
    const { first, second, current, options } = setup();
    first.content.program.steps[0]!.ops = [
      { op: 'rect', id: 'previous-target', x: 1, y: 2, w: 30, h: 30 },
      { op: 'rect', id: 'erased-target', x: 45, y: 2, w: 30, h: 30 },
      { op: 'erase', ids: ['erased-target'] },
    ];
    second.content.program.steps[0]!.ops = [];
    const step = current.content.program.steps[0]!;
    const cue = { sentenceId: step.sentences[0]!.id, text: step.sentences[0]!.text };
    step.ops = [
      { op: 'rect', id: 'new-target', x: 90, y: 2, w: 30, h: 30 },
      { op: 'refer', ids: ['previous-target', 'erased-target'] },
      { op: 'spotlight', target: 'previous-target', cue },
      { op: 'laser', target: 'previous-target', cue },
      { op: 'connector', id: 'cross-episode', from: 'previous-target', to: 'new-target' },
      { op: 'transform', target: 'previous-target', kind: 'geometric', dx: 3 },
    ];
    const result = authorizedWhiteboardSceneProjections(current, {
      ...options,
      includePredecessors: true,
      currentPosition: {
        episodeId: current.id,
        lastVisibleStepId: step.id,
        firstHeldStepId: null,
      },
    });
    expect([...result.keys()]).toEqual([first.id, second.id, current.id]);
    expect(result.get(first.id)?.steps[0]!.ops.at(-1)).toEqual({
      op: 'erase',
      ids: ['erased-target'],
    });
    expect(result.get(current.id)?.steps[0]!.ops).toEqual([
      { op: 'rect', id: 'new-target', x: 90, y: 2, w: 30, h: 30 },
      { op: 'refer', ids: ['previous-target'] },
      { op: 'spotlight', target: 'previous-target' },
      { op: 'laser', target: 'previous-target' },
      { op: 'connector', id: 'cross-episode', from: 'previous-target', to: 'new-target' },
      { op: 'transform', target: 'previous-target', kind: 'geometric', dx: 3 },
    ]);
  });

  it('adds no drawings from a held predecessor or future scene to the signed board', () => {
    const { first, second, current, future, options } = setup();
    first.content.program.steps[0]!.ops = [
      { op: 'rect', id: 'previous-target', x: 1, y: 2, w: 30, h: 30 },
    ];
    second.content.program.steps[0]!.ops = [
      { op: 'rect', id: 'held-target', x: 30, y: 2, w: 30, h: 30 },
    ];
    future.content.program.steps[0]!.ops = [
      { op: 'rect', id: 'later-target', x: 60, y: 2, w: 30, h: 30 },
    ];
    const heldSecond = { ...second, attemptBoundary: {} };
    const step = current.content.program.steps[0]!;
    step.ops = [{ op: 'refer', ids: ['previous-target', 'held-target', 'later-target'] }];
    const result = authorizedWhiteboardSceneProjections(current, {
      ...options,
      scenes: [first, heldSecond, current, future],
      includePredecessors: true,
      currentPosition: {
        episodeId: current.id,
        lastVisibleStepId: step.id,
        firstHeldStepId: null,
      },
    });
    expect([...result.keys()]).toEqual([first.id, current.id]);
    expect(result.get(current.id)?.steps[0]!.ops).toEqual([
      { op: 'refer', ids: ['previous-target'] },
    ]);
  });

  it('stops before any unverified participation or preceding quiz even if the cursor advanced', () => {
    const base = setup();
    expect([
      ...authorizedWhiteboardSceneProjections(base.body, {
        ...base.options,
        heldSceneIds: ['other-previous'],
      }).keys(),
    ]).toEqual(['previous']);

    for (const boundary of [
      { ...base.first, actions: [...base.first.actions, { id: 'hold', type: 'pause' }] },
      { ...base.first, actions: undefined },
      { ...base.first, type: 'quiz', content: { type: 'quiz' } },
      { ...base.first, attemptBoundary: { state: 'unknown' } },
      { ...base.first, actions: [{ id: 'speech', type: 'speech', text: 'قبل ما نشوف الحل' }] },
    ]) {
      const scenes = [boundary, ...base.options.scenes.slice(1)];
      expect(
        authorizedWhiteboardSceneProjections({ scenes }, { ...base.options, scenes }).size,
      ).toBe(0);
    }
  });

  it('carries boards and images across an attempted quiz only with exact learner proof', () => {
    const { first, second, current, future, options } = setup();
    const quiz = {
      id: 'quiz',
      stageId,
      order: 2,
      type: 'quiz',
      content: { type: 'quiz' },
      attemptBoundary: { state: 'recorded' },
    };
    second.order = 3;
    current.order = 4;
    future.order = 5;
    second.content.program.steps[0]!.ops = [
      { op: 'write', id: 'after-quiz', x: 30, y: 30, text: 'Earlier taught reasoning' },
      { op: 'image', id: 'after-quiz-image', src: allowed, x: 50, y: 100, w: 100, h: 100 },
    ];
    const step = current.content.program.steps[0]!;
    step.ops = [{ op: 'refer', ids: ['after-quiz', 'after-quiz-image'] }];
    const learnerRef = 'learner-session-proof';
    const prefix = {
      ...options.checkpoint,
      previousSceneIds: [first.id, quiz.id, second.id],
    };
    const verify = (proof: unknown) =>
      learnerCheckpointOf(
        { ...prefix, quizAttemptProof: proof },
        stageId,
        versionId,
        'scene-v1',
        learnerRef,
      );
    const proof = { learnerRef, sceneIds: [quiz.id] };
    const scoped = {
      ...options,
      scenes: [first, quiz, second, current, future],
      includePredecessors: true,
      currentPosition: {
        episodeId: current.id,
        lastVisibleStepId: step.id,
        firstHeldStepId: null,
      },
      imageRefsFor: (id: string) => (id === second.id ? new Map([[allowed, 'src-1']]) : undefined),
    };
    const checkpoint = verify(proof);
    if (checkpoint?.kind !== 'scene-v1') throw Error('fixture checkpoint invalid');
    const result = authorizedWhiteboardSceneProjections(current, { ...scoped, checkpoint });
    expect([...result.keys()]).toEqual([first.id, second.id, current.id]);
    expect(result.get(second.id)?.steps[0]?.ops).toContainEqual(
      expect.objectContaining({ op: 'image', id: 'after-quiz-image', src: 'src-1' }),
    );
    expect(result.get(current.id)?.steps[0]?.ops).toEqual(step.ops);

    for (const unverified of [
      verify(undefined),
      verify({ ...proof, learnerRef: 'different-learner-session' }),
      verify({ ...proof, sceneIds: ['different-quiz'] }),
      verify({ ...proof, sceneIds: [second.id] }),
    ]) {
      if (unverified?.kind !== 'scene-v1') throw Error('legacy checkpoint invalid');
      const delivered = authorizedWhiteboardSceneProjections(current, {
        ...scoped,
        checkpoint: unverified,
      });
      expect([...delivered.keys()]).toEqual([first.id, current.id]);
      expect(delivered.get(current.id)?.steps[0]?.ops).toEqual([]);
    }
    expect(
      learnerCheckpointOf(
        { ...prefix, stageId: 'different-stage', quizAttemptProof: proof },
        stageId,
        versionId,
        'scene-v1',
        learnerRef,
      ),
    ).toBeNull();
    expect(
      learnerCheckpointOf(
        { ...prefix, versionId: 'different-version', quizAttemptProof: proof },
        stageId,
        versionId,
        'scene-v1',
        learnerRef,
      ),
    ).toBeNull();

    const held = authorizedWhiteboardSceneProjections(current, {
      ...scoped,
      checkpoint,
      heldSceneIds: [second.id],
    });
    expect(held.has(second.id)).toBe(false);
    expect(held.has(current.id)).toBe(false);
    for (const unresolved of [
      { ...second, attemptBoundary: { state: 'held' } },
      { ...second, actions: [...second.actions, { type: 'pause', id: 'unreleased' }] },
      { ...second, actions: [{ type: 'speech', id: 'cue', text: 'قبل ما نشوف الحل' }] },
    ]) {
      const delivered = authorizedWhiteboardSceneProjections(current, {
        ...scoped,
        checkpoint,
        scenes: [first, quiz, unresolved, current, future],
      });
      expect([...delivered.keys()]).toEqual([first.id, current.id]);
      expect(delivered.get(current.id)?.steps[0]?.ops).toEqual([]);
    }
  });

  it('withholds stale response scenes and requires a compatible current reviewed artifact', () => {
    const { body, options, first } = setup();
    const changed = {
      ...first,
      content: { ...first.content, program: { ...first.content.program, title: 'Changed' } },
    };
    expect(authorizedWhiteboardSceneProjections(changed, options).size).toBe(0);
    expect(
      authorizedWhiteboardSceneProjections(body, { ...options, runtimeDigestFor: () => null }).size,
    ).toBe(0);
    expect(
      authorizedWhiteboardSceneProjections(body, {
        ...options,
        runtimeDigestFor: () => 'd'.repeat(64),
      }).size,
    ).toBe(0);
  });

  it('keeps WB-C04 on nested lookalikes and reads without approved programs', () => {
    const { body, options, first } = setup();
    const programs = authorizedWhiteboardSceneProjections(body, options);
    expect(sanitizeLearnerDelivery({ alias: first }, programs)).toMatchObject({
      alias: { content: WHITEBOARD_EPISODE_LEARNER_REFUSAL },
    });
    expect(sanitizeLearnerDelivery(first)).toMatchObject({
      content: WHITEBOARD_EPISODE_LEARNER_REFUSAL,
    });
  });
});
