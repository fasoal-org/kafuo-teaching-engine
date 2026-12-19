import { advanceTeachingView, type WhiteboardProgram } from '@openmaic/dsl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWhiteboardEpisodeCamera,
  planWhiteboardEpisodeViews,
  resolveWhiteboardEpisodeCameraCue,
  type WhiteboardEpisodeCameraFrame,
} from '@/lib/whiteboard/whiteboard-episode-camera';
import {
  whiteboardRuntimeMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

const cue = { sentenceId: 'reference', text: 'الشكل', occurrence: 2 };
const program: WhiteboardProgram = {
  episodeId: 'episode',
  title: 'شكل',
  lang: 'ar',
  steps: [
    {
      id: 'step',
      title: 'الشكل',
      say: 'الشكل ثم الشكل.',
      sentences: [{ id: 'reference', text: 'الشكل ثم الشكل.' }],
      ops: [
        { op: 'rect', id: 'diagram', x: 0, y: 24, w: 100, h: 80 },
        { op: 'refer', ids: ['diagram'], cue },
        { op: 'rect', id: 'future', x: 0, y: 900, w: 100, h: 80 },
      ],
    },
  ],
};
const position = { episodeId: 'episode', stepId: 'step', opIndex: 1 };
const frame: WhiteboardEpisodeCameraFrame = {
  position,
  boxes: [{ id: 'diagram', x: 15, y: 800, w: 98, h: 80 }],
};

const grouped: WhiteboardProgram = {
  ...program,
  steps: [
    {
      ...program.steps[0]!,
      ops: [
        { op: 'rect', id: 'low', groupId: 'wbg_1', x: 0, y: 2000, w: 100, h: 100 },
        { op: 'rect', id: 'high', groupId: 'wbg_1', x: 0, y: 50, w: 100, h: 100 },
        { op: 'rect', id: 'mid', groupId: 'wbg_1', x: 0, y: 1200, w: 100, h: 100 },
        { op: 'refer', ids: ['low', 'high', 'mid'], cue },
      ],
    },
  ],
};
const groupedFrame: WhiteboardEpisodeCameraFrame = {
  position: { ...position, opIndex: 3 },
  boxes: [
    { id: 'mid', x: 0, y: 1200, w: 100, h: 100 },
    { id: 'high', x: 0, y: 50, w: 100, h: 100 },
    { id: 'low', x: 0, y: 2000, w: 100, h: 100 },
  ],
};
const withTimeline: WhiteboardBridgeEpisode = {
  episodeId: grouped.episodeId,
  program: grouped,
  timeline: {
    entries: [
      {
        kind: 'op',
        stepId: 'step',
        opIndex: 3,
        sentenceId: 'reference',
        startMs: 100,
        endMs: 700,
      },
    ],
  },
};

describe('the whiteboard episode Camera cue adapter', () => {
  it('returns a measured target and its authored cue for the existing Camera policy', () => {
    const resolved = resolveWhiteboardEpisodeCameraCue([program], position, frame)!;
    expect(resolved).toEqual({
      cue,
      target: { elementIds: ['diagram'], box: { x: 15, y: 800, width: 98, height: 80 } },
    });
    expect(advanceTeachingView(500, resolved.target, { height: 300 }, 1500)).toEqual({
      view: 604,
      box: resolved.target.box,
    });
  });

  it('refuses a stale frame from a different episode, step or op', () => {
    for (const wrongPosition of [
      { ...position, episodeId: 'foreign' },
      { ...position, stepId: 'foreign' },
      { ...position, opIndex: 0 },
    ]) {
      expect(
        resolveWhiteboardEpisodeCameraCue([program], position, {
          ...frame,
          position: wrongPosition,
        }),
      ).toBeNull();
    }
  });

  it('returns no movement target for a missing or forward reference', () => {
    expect(
      resolveWhiteboardEpisodeCameraCue([program], position, { ...frame, boxes: [] }),
    ).toBeNull();
    const withForwardReference: WhiteboardProgram = {
      ...program,
      steps: [
        {
          ...program.steps[0]!,
          ops: [
            program.steps[0]!.ops[0]!,
            { op: 'refer', ids: ['diagram', 'future'], cue },
            program.steps[0]!.ops[2]!,
          ],
        },
      ],
    };
    expect(
      resolveWhiteboardEpisodeCameraCue([withForwardReference], position, {
        ...frame,
        boxes: [...frame.boxes, { id: 'future', x: 0, y: 900, w: 100, h: 80 }],
      }),
    ).toBeNull();
  });

  it('frames a fitting group once, and sequences an oversized group in authored reference order', () => {
    const resolved = resolveWhiteboardEpisodeCameraCue(
      [grouped],
      groupedFrame.position,
      groupedFrame,
    )!;
    expect(resolved.orderedTargets?.map(({ elementIds }) => elementIds)).toEqual([
      ['low'],
      ['high'],
      ['mid'],
    ]);
    expect(planWhiteboardEpisodeViews(0, resolved, 2200, 2300)).toEqual([0]);
    const views = planWhiteboardEpisodeViews(0, resolved, 900, 2300);
    expect(views[0]).toBeCloseTo(1238.4);
    expect(views[1]).toBeCloseTo(11.6);
    expect(views[2]).toBeCloseTo(438.4);
  });
});

describe('the episode Camera and its independent presentation queue', () => {
  afterEach(() => vi.useRealTimers());

  it('opens a later section at its own first drawing before a word cue arrives', () => {
    const sent: WhiteboardHostMessage[] = [];
    const onView = vi.fn();
    const camera = createWhiteboardEpisodeCamera({
      episode: withTimeline,
      programs: [program, grouped],
      send: (m) => sent.push(m),
      onView,
    });
    camera.start();
    expect(sent[1]).toMatchObject({ kind: 'view', top: 1960 });
    camera.size(2100);
    expect(onView).toHaveBeenLastCalledWith(expect.objectContaining({ maxTop: 1960 }));
    camera.dispose();
  });

  it('keeps the Arabic heading and the bottom of its graph in one view', () => {
    const sent: WhiteboardHostMessage[] = [];
    const section: WhiteboardProgram = {
      ...grouped,
      steps: [
        {
          ...grouped.steps[0]!,
          ops: [
            {
              op: 'write',
              id: 'title',
              text: 'المستقيمات الأفقية والرأسية',
              x: 800,
              y: 19664,
              size: 52,
            },
            { op: 'image', id: 'graph', src: '/graph.png', x: 580, y: 20104, w: 440, h: 460 },
          ],
        },
      ],
    };
    const camera = createWhiteboardEpisodeCamera({
      episode: { episodeId: section.episodeId, program: section },
      programs: [program, section],
      send: (m) => sent.push(m),
      onView: vi.fn(),
    });
    camera.start();
    expect(sent[1]).toMatchObject({ kind: 'view', top: 19604, height: 960 });
    camera.dispose();
  });

  function harness() {
    vi.useFakeTimers();
    const sent: WhiteboardHostMessage[] = [];
    const received = vi.fn();
    const camera = createWhiteboardEpisodeCamera({
      episode: withTimeline,
      programs: [grouped],
      send: (message) => sent.push(message),
      onView: received,
    });
    camera.start();
    const requestId = sent[0]?.kind === 'camera-follow' ? sent[0].requestId : '';
    const reply = whiteboardRuntimeMessage('camera-cue', {
      ...groupedFrame.position,
      requestId,
      height: 2300,
      boxes: [...groupedFrame.boxes],
    });
    const views = () => sent.flatMap((message) => (message.kind === 'view' ? [message] : []));
    const acknowledge = (request = views().at(-1)!) => {
      const { top, height, requestId } = request;
      camera.painted(whiteboardRuntimeMessage('view-painted', { top, height, requestId }));
    };
    return { camera, received, reply, views, acknowledge };
  }

  it('uses exact cue and acknowledgment identities and continues after a missing frame', () => {
    const { camera, reply, views, acknowledge } = harness();
    camera.cue({ ...reply, requestId: 'other-generation' });
    camera.cue({ ...reply, opIndex: 0 });
    expect(views()).toEqual([]);
    camera.cue(reply);
    expect(views()).toHaveLength(1);
    const first = views()[0]!;
    camera.tick(550);
    camera.painted(
      whiteboardRuntimeMessage('view-painted', {
        top: first.top,
        height: first.height,
        requestId: 'obsolete',
      }),
    );
    expect(views()).toHaveLength(1);
    vi.advanceTimersByTime(350);
    expect(views()[1]?.top).toBeCloseTo(11.6);
    acknowledge(first);
    expect(views()).toHaveLength(2);
    acknowledge();
    expect(views()[2]?.top).toBeCloseTo(438.4);
    camera.dispose();
  });

  it('returns to the teacher without resuming audio after browsing', () => {
    const { camera, reply, views, acknowledge } = harness();
    camera.cue(reply);
    const taught = views()[0]!.top;
    acknowledge();
    camera.setPaused(true);
    camera.explore(9000);
    expect(views().at(-1)?.top).toBe(1400);
    acknowledge();
    camera.returnToTeacher();
    expect(views().at(-1)?.top).toBe(taught);
    camera.dispose();
  });

  it('lets a paused viewer explore and restores the last taught target on resume', () => {
    const { camera, received, reply, views, acknowledge } = harness();
    camera.cue(reply);
    const taught = views()[0]!.top;
    acknowledge();
    camera.setPaused(true);
    camera.explore(100);
    expect(views().at(-1)?.top).toBe(100);
    acknowledge();
    expect(received).toHaveBeenLastCalledWith({ top: 100, maxTop: 1400 });
    camera.setPaused(false);
    expect(views().at(-1)?.top).toBe(taught);
    acknowledge();
    expect(received).toHaveBeenLastCalledWith({ top: taught, maxTop: 1400 });
    camera.dispose();
  });
});

// Mathematics teaching experience plan §13.3 (D14). Modelled on scene 8 of lesson 225:
// the question's own ink at 8720–8922 points at a figure the previous episode drew at
// 8250–8620. Placeholder text only.
describe('the episode Camera during a learner hold', () => {
  afterEach(() => vi.useRealTimers());

  const sentence = 'question';
  const at = (text: string) => ({ sentenceId: sentence, text });
  const previous: WhiteboardProgram = {
    episodeId: 'example',
    title: 'مثال',
    lang: 'ar',
    steps: [
      {
        id: 'next-figure',
        title: 'شكل',
        say: 'شكل.',
        sentences: [{ id: 'figure-sentence', text: 'شكل.' }],
        ops: [{ op: 'image', id: 'check-figure', src: '/f.jpg', x: 400, y: 8250, w: 700, h: 370 }],
      },
    ],
  };
  const check: WhiteboardProgram = {
    episodeId: 'check',
    title: 'تحقق',
    lang: 'ar',
    steps: [
      {
        id: 'check-question',
        title: 'سؤال',
        say: 'عنوان شكل أ ب.',
        sentences: [{ id: sentence, text: 'عنوان شكل أ ب.' }],
        ops: [
          {
            op: 'write',
            id: 'heading',
            text: 'عنوان',
            x: 1376,
            y: 8720,
            size: 52,
            cue: at('عنوان'),
          },
          { op: 'spotlight', target: 'check-figure', cue: at('شكل') },
          { op: 'write', id: 'task-a', text: 'أ', x: 1192, y: 8800, size: 38, cue: at('أ') },
          { op: 'write', id: 'task-b', text: 'ب', x: 1177, y: 8870, size: 38, cue: at('ب') },
        ],
      },
      {
        id: 'solution',
        title: 'حل',
        say: 'حل.',
        sentences: [{ id: 'solution-sentence', text: 'حل.' }],
        ops: [
          {
            op: 'write',
            id: 'answer',
            text: 'حل',
            x: 800,
            y: 9300,
            cue: { sentenceId: 'solution-sentence', text: 'حل' },
          },
        ],
      },
    ],
  };
  const measured = [
    { id: 'heading', x: 1100, y: 8720, w: 300, h: 68 },
    { id: 'check-figure', x: 400, y: 8250, w: 700, h: 370 },
    { id: 'task-a', x: 600, y: 8800, w: 700, h: 50 },
    { id: 'task-b', x: 600, y: 8870, w: 700, h: 52 },
    { id: 'answer', x: 700, y: 9300, w: 200, h: 52 },
  ];
  const entries = [0, 1, 2, 3].map((opIndex) => ({
    kind: 'op' as const,
    stepId: 'check-question',
    opIndex,
    sentenceId: sentence,
    startMs: 100 + opIndex * 200,
    endMs: 200 + opIndex * 200,
  }));

  function taughtToTheHold() {
    vi.useFakeTimers();
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: check.episodeId,
        program: check,
        timeline: {
          entries: [
            ...entries,
            {
              kind: 'op',
              stepId: 'solution',
              opIndex: 0,
              sentenceId: 'solution-sentence',
              startMs: 2000,
              endMs: 2400,
            },
          ],
        },
      },
      programs: [previous, check],
      send: (message) => sent.push(message),
      onView: vi.fn(),
    });
    camera.start();
    const requestId = sent[0]?.kind === 'camera-follow' ? sent[0].requestId : '';
    const views = () => sent.flatMap((message) => (message.kind === 'view' ? [message] : []));
    const acknowledge = () => {
      const { top, height, requestId } = views().at(-1)!;
      camera.painted(whiteboardRuntimeMessage('view-painted', { top, height, requestId }));
    };
    const cueAt = (stepId: string, opIndex: number, painted: number) =>
      camera.cue(
        whiteboardRuntimeMessage('camera-cue', {
          episodeId: check.episodeId,
          stepId,
          opIndex,
          requestId,
          height: 9700,
          boxes: [measured[1]!, ...measured.filter((_, index) => index !== 1).slice(0, painted)],
        }),
      );
    acknowledge();
    for (const opIndex of [0, 1, 2, 3]) {
      cueAt('check-question', opIndex, opIndex === 0 ? 1 : opIndex);
      camera.tick(entries[opIndex]!.startMs);
      if (views().at(-1)) acknowledge();
    }
    camera.setPaused(true);
    return { camera, views, acknowledge, cueAt };
  }

  it('keeps the question and the earlier figure in one 900-unit window', () => {
    const { camera, views } = taughtToTheHold();
    const before = views().length;
    expect(camera.viewHeight).toBe(900);
    expect(camera.hold('check-question')).toBe(true);
    expect(camera.holding).toBe(true);
    // The pointer alone never moved the view, so the figure had scrolled out above.
    // One smallest move brings it back beside the question.
    expect(views()).toHaveLength(before + 1);
    const top = views().at(-1)!.top;
    // The existing entering margin: 24 base units at the board's fixed scale.
    expect(top).toBeCloseTo(8250 - 24 * 1.6);
    expect(top + 900).toBeGreaterThanOrEqual(8922);
    camera.dispose();
  });

  it('frames the question alone above a card that leaves 650 units, without scaling', () => {
    const { camera, views } = taughtToTheHold();
    expect(camera.hold('check-question', 250)).toBe(true);
    const { top, height } = views().at(-1)!;
    expect(height).toBe(900);
    expect(top).toBeLessThanOrEqual(8720);
    expect(top + 650).toBeGreaterThanOrEqual(8922);
    // The figure no longer fits beside it. The learner scrolls up to it.
    expect(top).toBeGreaterThan(8250);
    camera.dispose();
  });

  it('counts the covered band once and never trusts more than half a window', () => {
    const { camera, views } = taughtToTheHold();
    camera.hold('check-question', 5000);
    const { top } = views().at(-1)!;
    expect(top + 450).toBeGreaterThanOrEqual(8922);
    camera.dispose();
  });

  it('leaves today’s view when the hold’s step was never measured', () => {
    const { camera, views } = taughtToTheHold();
    const before = views().length;
    for (const stepId of ['solution', 'missing', '', null, undefined])
      expect(camera.hold(stepId, 250)).toBe(false);
    expect(views()).toHaveLength(before);
    expect(camera.holding).toBe(false);
    camera.dispose();
  });

  it('lets the learner scroll during the hold and follows the teacher again after it', () => {
    const { camera, views, acknowledge, cueAt } = taughtToTheHold();
    camera.hold('check-question');
    acknowledge();
    const held = views().at(-1)!.top;
    camera.explore(8400);
    expect(views().at(-1)?.top).toBe(8400);
    acknowledge();
    // A hold never fights a learner who is looking elsewhere.
    expect(camera.hold('check-question')).toBe(false);
    camera.release();
    expect(camera.holding).toBe(false);
    camera.setPaused(false);
    acknowledge();
    cueAt('solution', 0, 4);
    camera.tick(2000);
    const followed = views().at(-1)!.top;
    expect(followed).not.toBe(held);
    expect(followed).toBeLessThanOrEqual(9300);
    expect(followed + 900).toBeGreaterThanOrEqual(9352);
    camera.dispose();
  });
});
