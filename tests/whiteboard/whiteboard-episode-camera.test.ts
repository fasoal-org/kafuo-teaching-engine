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
