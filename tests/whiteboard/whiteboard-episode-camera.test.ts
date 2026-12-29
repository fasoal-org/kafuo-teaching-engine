import { advanceTeachingView, type WhiteboardProgram } from '@openmaic/dsl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWhiteboardEpisodeCamera,
  planWhiteboardEpisodeViews,
  resolveWhiteboardEpisodeCameraCue,
  type WhiteboardEpisodeCameraFrame,
} from '@/lib/whiteboard/whiteboard-episode-camera';
import { followWhiteboardHold } from '@/lib/playback/whiteboard-hold-card';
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

// Code review fix CR-06. The earlier tests gave the board 9700 units, so there was always
// room to scroll. Here the board is exactly one window tall and the question's ink sits at
// its bottom (800–850): no scroll can lift it above a card docked below.
describe('a learner hold whose ink the card would cover', () => {
  afterEach(() => vi.useRealTimers());

  const short: WhiteboardProgram = {
    episodeId: 'short',
    title: 'تحقق',
    lang: 'ar',
    steps: [
      {
        id: 'ask',
        title: 'سؤال',
        say: 'سؤال.',
        sentences: [{ id: 'ask-s', text: 'سؤال.' }],
        ops: [
          {
            op: 'write',
            id: 'task',
            text: 'سؤال',
            x: 800,
            y: 800,
            size: 38,
            cue: { sentenceId: 'ask-s', text: 'سؤال' },
          },
        ],
      },
      {
        id: 'solve',
        title: 'حل',
        say: 'حل.',
        sentences: [{ id: 'solve-s', text: 'حل.' }],
        ops: [
          {
            op: 'write',
            id: 'answer',
            text: 'حل',
            x: 800,
            y: 860,
            size: 38,
            cue: { sentenceId: 'solve-s', text: 'حل' },
          },
        ],
      },
    ],
  };
  const boxes = {
    task: { id: 'task', x: 600, y: 800, w: 300, h: 50 },
    answer: { id: 'answer', x: 600, y: 860, w: 300, h: 30 },
  };

  function board(extent: number, taskY = boxes.task.y, taskHeight = boxes.task.h) {
    vi.useFakeTimers();
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: short.episodeId,
        program: short,
        timeline: {
          entries: [
            {
              kind: 'op',
              stepId: 'ask',
              opIndex: 0,
              sentenceId: 'ask-s',
              startMs: 100,
              endMs: 300,
            },
            {
              kind: 'op',
              stepId: 'solve',
              opIndex: 0,
              sentenceId: 'solve-s',
              startMs: 1000,
              endMs: 1200,
            },
          ],
        },
      },
      programs: [short],
      send: (message) => sent.push(message),
      onView: vi.fn(),
    });
    camera.start();
    const requestId = sent[0]?.kind === 'camera-follow' ? sent[0].requestId : '';
    const views = () => sent.flatMap((message) => (message.kind === 'view' ? [message] : []));
    const acknowledge = () => {
      const last = views().at(-1);
      if (!last) return;
      camera.painted(
        whiteboardRuntimeMessage('view-painted', {
          top: last.top,
          height: last.height,
          requestId: last.requestId,
        }),
      );
    };
    const cue = (stepId: 'ask' | 'solve') =>
      camera.cue(
        whiteboardRuntimeMessage('camera-cue', {
          episodeId: short.episodeId,
          stepId,
          opIndex: 0,
          requestId,
          height: extent,
          boxes:
            stepId === 'ask'
              ? [{ ...boxes.task, y: taskY, h: taskHeight }]
              : [boxes.task, boxes.answer],
        }),
      );
    /** The band the card leaves free, for the top the board shows after the hold. */
    const free = (covered: number) => {
      acknowledge();
      const top = views().at(-1)?.top ?? 0;
      return camera.holdDock === 'top'
        ? { from: top + covered, to: top + 900 }
        : { from: top, to: top + 900 - covered };
    };
    acknowledge();
    return { camera, views, acknowledge, cue, free };
  }
  const asked = (extent: number) => {
    const made = board(extent);
    made.cue('ask');
    made.camera.tick(100);
    made.acknowledge();
    made.camera.setPaused(true);
    return made;
  };
  const inkIsFree = (band: { from: number; to: number }) => {
    expect(band.from).toBeLessThanOrEqual(800);
    expect(band.to).toBeGreaterThanOrEqual(850);
  };

  it('docks the card above when the board cannot scroll, so the ink stays in view', () => {
    const { camera, free } = asked(900);
    expect(camera.viewHeight).toBe(900);
    expect(camera.hold('ask', 200)).toBe(true);
    // Docked below, the card would take 700–900 and the ink is at 800–850.
    expect(camera.holdDock).toBe('top');
    inkIsFree(free(200));
    camera.dispose();
  });

  it('keeps the card below when nothing is covered or the board can scroll', () => {
    const still = asked(900);
    expect(still.camera.hold('ask', 0)).toBe(true);
    expect(still.camera.holdDock).toBe('bottom');
    still.camera.dispose();
    const tall = asked(2000);
    expect(tall.camera.hold('ask', 200)).toBe(true);
    expect(tall.camera.holdDock).toBe('bottom');
    inkIsFree(tall.free(200));
    tall.camera.dispose();
  });

  it('frames a hold whose step is measured after it opened', () => {
    const { camera, cue, free } = board(900);
    camera.setPaused(true);
    // The card is up before the board reported the step's ink.
    expect(camera.hold('ask', 200)).toBe(false);
    expect(camera.holding).toBe(false);
    cue('ask');
    expect(camera.holding).toBe(true);
    expect(camera.holdDock).toBe('top');
    inkIsFree(free(200));
    camera.dispose();
  });

  it('frames the same hold again when the card is measured again', () => {
    const { camera, free } = asked(2000);
    camera.hold('ask', 200);
    inkIsFree(free(200));
    // A rotation: the card now takes more of the window.
    expect(camera.hold('ask', 400)).toBe(true);
    inkIsFree(free(400));
    camera.dispose();
  });

  it('takes a queued hold view back when the hold ends before it is painted', () => {
    const { camera, views, acknowledge } = asked(2000);
    const before = views().length;
    // The first framing moves the board and waits for its paint.
    camera.hold('ask', 200);
    const issued = views().length;
    expect(issued).toBe(before + 1);
    // Still waiting for that paint: a second framing can only be queued.
    camera.hold('ask', 450);
    expect(views()).toHaveLength(issued);
    camera.release();
    expect(camera.holding).toBe(false);
    expect(camera.holdDock).toBe('bottom');
    acknowledge();
    vi.advanceTimersByTime(5_000);
    // Nothing of the ended hold is painted afterwards.
    expect(views()).toHaveLength(issued);
    camera.dispose();
  });

  it('follows the next cue after the hold, and never reads it during the hold', () => {
    const { camera, views, acknowledge, cue } = asked(2000);
    camera.hold('ask', 200);
    acknowledge();
    const during = views().length;
    const dock = camera.holdDock;
    // The next step's cue arrives while the card is up: the hold is not reframed by it.
    cue('solve');
    expect(views()).toHaveLength(during);
    expect(camera.holdDock).toBe(dock);
    camera.release();
    camera.setPaused(false);
    camera.tick(1000);
    acknowledge();
    expect(camera.holding).toBe(false);
    camera.dispose();
  });

  it('leaves nothing behind after a new scene or an unmount', () => {
    const { camera, views, acknowledge } = asked(2000);
    camera.hold('ask', 200);
    camera.hold('ask', 450);
    const issued = views().length;
    camera.dispose();
    acknowledge();
    vi.advanceTimersByTime(5_000);
    expect(views()).toHaveLength(issued);
    expect(camera.hold('ask', 200)).toBe(false);
    expect(camera.holding).toBe(false);
  });

  // Second review R2-08. The camera reframed a hold on a late measurement and changed its
  // own dock, but nothing told the host: the view moved and the card stayed over the ink
  // until a resize happened to measure it again. These run the host's own follower with
  // the real camera. No resize is ever fired.
  describe('with the host that shows the card', () => {
    // A 900 px board window at 1:1. The card is 184 px tall with a 16 px gap to the edge
    // it docks on: it hides 200 units, the gap counted once.
    function host(extent: number, cardHeight = 184, header = 0, y = 800, taskHeight = 50) {
      const made = board(extent, y, taskHeight);
      const docks: string[] = [];
      let side: 'bottom' | 'top' = 'bottom';
      const paints: (() => void)[] = [];
      const following = followWhiteboardHold({
        camera: made.camera,
        stepId: 'ask',
        board: () => ({ top: header, bottom: header + 900 }),
        container: () => ({ top: 0, bottom: header + 900 }),
        card: () =>
          side === 'top'
            ? { top: 16, bottom: 16 + cardHeight }
            : { top: header + 900 - 16 - cardHeight, bottom: header + 900 - 16 },
        onDock: (dock) => {
          docks.push(dock);
          side = dock;
        },
        afterPaint: (run) => {
          paints.push(run);
          return () => {
            const at = paints.indexOf(run);
            if (at >= 0) paints.splice(at, 1);
          };
        },
      });
      const paint = () => {
        for (const run of paints.splice(0)) run();
      };
      return { ...made, following, docks, paint, side: () => side, queued: () => paints.length };
    }

    it('can fit a tall question in the larger free band on the opposite side', () => {
      const m = host(900, 184, 120, 100, 690);
      m.camera.setPaused(true);
      m.following.frame();
      m.cue('ask');
      m.paint();
      expect(m.side()).toBe('top');
      expect(m.free(80)).toEqual({ from: 80, to: 900 });
      m.following.dispose();
      m.camera.dispose();
    });

    it.each([120, 200, 0])(
      'keeps the question clear after settlement with a %i px header',
      (header) => {
        const m = host(900, 184, header, 740);
        m.camera.setPaused(true);
        m.following.frame();
        m.cue('ask');
        m.paint();
        m.following.frame();
        m.paint();
        expect(m.docks).toEqual(['top']);
        expect(m.queued()).toBe(0);
        const band = m.free(m.side() === 'top' ? Math.max(0, 200 - header) : 200);
        expect(band.from).toBeLessThanOrEqual(740);
        expect(band.to).toBeGreaterThanOrEqual(790);
        m.following.dispose();
        expect(m.side()).toBe('bottom');
        m.camera.dispose();
      },
    );

    it('moves the card above when the step is measured after the hold opened', () => {
      const { camera, cue, free, following, docks, paint, side } = host(900);
      camera.setPaused(true);
      // The hold opens before the board has reported the step's ink: the card is below.
      following.frame();
      expect(camera.holding).toBe(false);
      expect(docks).toEqual([]);
      expect(side()).toBe('bottom');
      // The late cue measures the ink at 800–850, under the card (684–900).
      cue('ask');
      expect(camera.holdDock).toBe('top');
      // The host is told at once, and the card is on the other side.
      expect(docks).toEqual(['top']);
      expect(side()).toBe('top');
      // After the move it is measured there once: 16 + 184 = 200, counted once.
      paint();
      expect(docks).toEqual(['top']);
      expect(camera.holdDock).toBe('top');
      inkIsFree(free(200));
      following.dispose();
      camera.dispose();
    });

    it('measures the card once more after a move, and not again', () => {
      const { camera, cue, following, queued, paint } = host(900);
      camera.setPaused(true);
      following.frame();
      cue('ask');
      expect(queued()).toBe(1);
      paint();
      // The second reading confirmed the side: nothing else is queued.
      expect(queued()).toBe(0);
      following.dispose();
      camera.dispose();
    });

    it('leaves the card below on a board that can scroll', () => {
      const { camera, cue, free, following, docks, paint } = host(2000);
      camera.setPaused(true);
      following.frame();
      cue('ask');
      paint();
      expect(docks).toEqual([]);
      expect(camera.holdDock).toBe('bottom');
      inkIsFree(free(200));
      following.dispose();
      camera.dispose();
    });

    it('docks at once when the step was measured before the hold opened', () => {
      const made = host(900);
      made.cue('ask');
      made.camera.tick(100);
      made.acknowledge();
      made.camera.setPaused(true);
      made.following.frame();
      expect(made.docks).toEqual(['top']);
      made.paint();
      expect(made.docks).toEqual(['top']);
      inkIsFree(made.free(200));
      made.following.dispose();
      made.camera.dispose();
    });

    it('counts a large card as it is, and keeps the ink beside it', () => {
      // A card that hides 600 of the 900 units: more than half the window.
      const { camera, cue, free, following, docks, paint } = host(900, 584);
      camera.setPaused(true);
      following.frame();
      cue('ask');
      paint();
      expect(docks).toEqual(['top']);
      // The free band is 600–900 and the ink is at 800–850.
      inkIsFree(free(600));
      following.dispose();
      camera.dispose();
    });

    it('ignores a late cue after the hold was released, and a paint that comes too late', () => {
      const { camera, cue, following, docks, queued, paint, views } = host(900);
      camera.setPaused(true);
      following.frame();
      following.dispose();
      const before = views().length;
      cue('ask');
      paint();
      expect(docks).toEqual([]);
      expect(camera.holding).toBe(false);
      expect(camera.holdDock).toBe('bottom');
      expect(views().length).toBeGreaterThanOrEqual(before);
      // Released between the move and its paint: the queued reading is dropped.
      const again = host(900);
      again.camera.setPaused(true);
      again.following.frame();
      again.cue('ask');
      expect(again.docks).toEqual(['top']);
      expect(again.queued()).toBe(1);
      again.following.dispose();
      expect(again.queued()).toBe(0);
      // The card goes back below for whatever comes next.
      expect(again.docks).toEqual(['top', 'bottom']);
      expect(again.camera.holding).toBe(false);
      again.paint();
      expect(again.docks).toEqual(['top', 'bottom']);
      expect(queued()).toBe(0);
      again.camera.dispose();
      camera.dispose();
    });

    it('never fights a learner who scrolled away, and tells the host nothing then', () => {
      const { camera, cue, acknowledge, following, docks, views } = host(2000);
      camera.size(2000);
      camera.setPaused(true);
      following.frame();
      camera.explore(300);
      acknowledge();
      cue('ask');
      expect(docks).toEqual([]);
      expect(views().at(-1)?.top).toBe(300);
      following.dispose();
      camera.dispose();
    });

    it('is not told about another step’s cue, and a disposed camera tells no one', () => {
      const made = host(900);
      made.cue('ask');
      made.camera.tick(100);
      made.acknowledge();
      made.camera.setPaused(true);
      made.following.frame();
      made.paint();
      const told = made.docks.length;
      made.cue('solve');
      expect(made.docks).toHaveLength(told);
      made.camera.dispose();
      made.cue('ask');
      expect(made.docks).toHaveLength(told);
      made.following.dispose();
    });
  });

  it('leaves a learner who scrolled away alone, also when the step is measured late', () => {
    const { camera, views, acknowledge, cue } = board(2000);
    camera.size(2000);
    camera.setPaused(true);
    expect(camera.hold('ask', 200)).toBe(false);
    camera.explore(300);
    acknowledge();
    const explored = views().length;
    cue('ask');
    expect(views()).toHaveLength(explored);
    expect(views().at(-1)?.top).toBe(300);
    camera.dispose();
  });
});

describe('semantic gesture camera preflight', () => {
  afterEach(() => vi.useRealTimers());
  const marked: WhiteboardProgram = {
    ...program,
    steps: [
      {
        ...program.steps[0]!,
        ops: [
          { op: 'write', id: 'text', text: '٦ ثم ٦', x: 100, y: 2000, groupId: 'wbg_4' },
          { op: 'rect', id: 'context', x: 40, y: 1800, w: 400, h: 100, groupId: 'wbg_4' },
          {
            op: 'mark',
            id: 'mark',
            style: 'double_underline',
            target: { id: 'text', text: '٦', occurrence: 2 },
            persistence: 'persistent',
            cue,
          },
          { op: 'rect', id: 'future', x: 0, y: 6000, w: 100, h: 100, groupId: 'wbg_4' },
        ],
      },
    ],
  };
  const position = { episodeId: 'episode', stepId: 'step', opIndex: 2 };
  const measurement = {
    position,
    phase: 'before' as const,
    boxes: [
      { id: 'text', x: 100, y: 2000, w: 180, h: 50 },
      { id: 'context', x: 40, y: 1800, w: 400, h: 100 },
      { id: 'future', x: 0, y: 6000, w: 100, h: 100 },
    ],
    targetBoxes: [{ id: 'target:0', x: 100, y: 2000, w: 20, h: 40 }],
  };
  it('uses exact selector and only live group context, keeping a visible target stable', () => {
    const framed = resolveWhiteboardEpisodeCameraCue([marked], position, measurement)!;
    expect(framed.target.box).toEqual({ x: 100, y: 2000, width: 20, height: 40 });
    expect(framed.target.group).toEqual({ x: 40, y: 1800, width: 400, height: 250 });
    expect(planWhiteboardEpisodeViews(1950, framed, 900, 7000)).toEqual([1950]);
    expect(
      resolveWhiteboardEpisodeCameraCue([marked], position, { ...measurement, targetBoxes: [] }),
    ).toBeNull();
  });
  it('issues and acknowledges a preflight view immediately before the word clock', () => {
    vi.useFakeTimers();
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: 'episode',
        program: marked,
        timeline: {
          entries: [
            {
              kind: 'op',
              stepId: 'step',
              opIndex: 2,
              sentenceId: 'reference',
              startMs: 1000,
              endMs: 1400,
            },
          ],
        },
      },
      programs: [marked],
      send: (message) => sent.push(message),
      onView: vi.fn(),
    });
    camera.start();
    const requestId = sent[0]?.kind === 'camera-follow' ? sent[0].requestId : '';
    camera.tick(650);
    camera.cue(
      whiteboardRuntimeMessage('camera-cue', {
        ...position,
        requestId,
        height: 7000,
        phase: 'before',
        boxes: measurement.boxes,
        targetBoxes: measurement.targetBoxes,
      }),
    );
    const view = sent.findLast((message) => message.kind === 'view');
    expect(view).toMatchObject({ kind: 'view', top: 1188.4, height: 900 });
    camera.dispose();
  });
});

describe('guided board comfortable vertical camera', () => {
  it('uses the nearby gap instead of cutting through a previous row when panning', () => {
    const target = {
      guided: true,
      target: { elementIds: ['line'], box: { x: 800, y: 1060, width: 160, height: 60 } },
      liveInk: [
        { x: 400, y: 555, width: 100, height: 50 },
        { x: 550, y: 555, width: 160, height: 54 },
      ],
    };
    const [top] = planWhiteboardEpisodeViews(0, target, 900, 1800);
    expect(top! <= 537 || top! >= 627).toBe(true);
    expect(top! + 900).toBeGreaterThan(1120);
    expect(planWhiteboardEpisodeViews(top!, target, 900, 1800)).toEqual([top]);
  });
  it('moves a low line into view once and holds subsequent nearby lines', () => {
    const target = {
      enhanced: true,
      guided: true,
      target: { elementIds: ['line'], box: { x: 600, y: 820, width: 200, height: 60 } },
      guidedContext: [{ x: 500, y: 360, width: 400, height: 280 }],
    };
    const [top] = planWhiteboardEpisodeViews(0, target, 900, 1240);
    expect(top).toBeGreaterThan(200);
    expect(top).toBeLessThanOrEqual(360);
    expect(top! + 900).toBeGreaterThanOrEqual(880);
    expect(
      planWhiteboardEpisodeViews(
        top!,
        {
          ...target,
          target: { elementIds: ['next'], box: { x: 600, y: 930, width: 200, height: 60 } },
        },
        900,
        1350,
      ),
    ).toEqual([top]);
  });

  it('retains only actual current-step context and never measures future entries', () => {
    const guided: WhiteboardProgram = {
      ...program,
      penGestures: true,
      guidedBoard: true,
    };
    const position = { episodeId: guided.episodeId, stepId: 'step', opIndex: 1 };
    const resolved = resolveWhiteboardEpisodeCameraCue([guided], position, {
      position,
      phase: 'after',
      boxes: [
        { id: 'diagram', x: 15, y: 800, w: 98, h: 80 },
        { id: 'future', x: 0, y: 9000, w: 100, h: 80 },
      ],
    })!;
    expect(resolved.guided).toBe(true);
    expect(resolved.guidedContext?.every((box) => box.y !== 9000)).toBe(true);
  });
});

describe('saved guided board pages', () => {
  const planned: WhiteboardProgram = {
    ...program,
    guidedBoard: true,
    penGestures: true,
    guidedViewTops: [180, 1080],
    steps: [
      {
        ...program.steps[0]!,
        ops: [
          { op: 'write', id: 'first', text: 'أ', x: 1100, y: 240, cue },
          { op: 'write', id: 'second', text: 'ب', x: 400, y: 980, cue },
          { op: 'write', id: 'next', text: 'ج', x: 1100, y: 1140, cue },
          { op: 'write', id: 'result', text: 'نتيجة', x: 800, y: 1890, cue },
          { op: 'refer', ids: ['result', 'first', 'next'], cue },
        ],
      },
    ],
  };
  const boxes = [
    { id: 'first', x: 1100, y: 205, w: 150, h: 60 },
    { id: 'second', x: 400, y: 950, w: 500, h: 70 },
    { id: 'next', x: 1100, y: 1110, w: 180, h: 65 },
    { id: 'result', x: 700, y: 1860, w: 300, h: 75 },
  ];
  function target(opIndex: number) {
    const position = { episodeId: planned.episodeId, stepId: 'step', opIndex };
    return resolveWhiteboardEpisodeCameraCue([planned], position, {
      position,
      phase: 'after',
      boxes,
    })!;
  }

  it('keeps each whole fitting page in view and preserves oversized reference order', () => {
    expect(planWhiteboardEpisodeViews(180, target(0), 900, 1980)).toEqual([180]);
    expect(planWhiteboardEpisodeViews(180, target(1), 900, 1980)).toEqual([180]);
    expect(planWhiteboardEpisodeViews(180, target(2), 900, 1980)).toEqual([1080]);
    expect(planWhiteboardEpisodeViews(1080, target(3), 900, 1980)).toEqual([1080]);
    expect(planWhiteboardEpisodeViews(1080, target(4), 900, 1980)).toEqual([1080, 180, 1080]);
  });

  it('returns from a citation without bringing the previous example into the new case', () => {
    const active = { ...target(0), boardTops: [0, 180, 1080], episodeTop: 180 };
    expect(planWhiteboardEpisodeViews(0, active, 900, 1980)).toEqual([180]);
    const earlier = {
      ...active,
      target: { ...active.target, box: { ...active.target.box, y: 90 } },
    };
    expect(planWhiteboardEpisodeViews(180, earlier, 900, 1980)).toEqual([0]);
  });

  it('reserves space for linked algebra without stepping down again on the next line', () => {
    const page: WhiteboardProgram = {
      ...planned,
      boardView: { v: 1, width: 1600, height: 900, tops: [0, 900], tones: [], bottom: 1800 },
      boardLinks: {
        v: 1,
        links: ['work', 'result'].map((id) => ({
          id,
          version: 1,
          sources: [{ target: { id: 'given' }, versions: [1] }],
        })),
      },
      steps: [
        {
          ...planned.steps[0]!,
          ops: [
            { op: 'write', id: 'given', x: 120, y: 620, text: 'given', cue },
            { op: 'equation', id: 'work', x: 120, y: 960, latex: 'x=1', cue },
            { op: 'equation', id: 'result', x: 120, y: 1060, latex: 'x=1', cue },
          ],
        },
      ],
    };
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: page.episodeId,
        program: page,
        timeline: {
          entries: [0, 600, 1200].map((startMs, opIndex) => ({
            kind: 'op',
            stepId: 'step',
            sentenceId: cue.sentenceId,
            opIndex,
            startMs,
            endMs: startMs + 300,
          })),
        },
      },
      programs: [page],
      send: (m) => sent.push(m),
      onView: vi.fn(),
      viewHeight: 900,
    });
    const start = (ms: number) => {
      camera.start(ms, cue.sentenceId);
      return sent.findLast((m) => m.kind === 'view')!.top;
    };
    const first = start(700);
    expect(first).toBeGreaterThan(228);
    expect(first).toBeLessThan(600);
    expect(start(1300)).toBe(first);
    camera.dispose();
  });

  it.each([true, false])(
    'uses the final pair for a hold only if both images are named (%s)',
    (matches) => {
      const ids = ['old', 'left', 'right'];
      const drawing = ids.map((id, i) => ({
        op: 'image' as const,
        id,
        src: '/api/classroom-media/sample/media/' + id + '.png',
        x: i === 2 ? 850 : 70,
        y: i === 0 ? 120 : 1120,
        w: 400,
        h: 320,
        cue,
      }));
      const page: WhiteboardProgram = {
        ...planned,
        boardView: { v: 1, width: 1600, height: 900, tops: [0, 900], tones: [], bottom: 1800 },
        steps: [
          {
            ...planned.steps[0]!,
            ops: [
              ...drawing,
              { op: 'refer', ids: matches ? ['left', 'right'] : ['old', 'right'], cue },
            ],
          },
        ],
      };
      const sent: WhiteboardHostMessage[] = [];
      const camera = createWhiteboardEpisodeCamera({
        episode: {
          episodeId: page.episodeId,
          program: page,
          timeline: {
            entries: page.steps[0]!.ops.map((_, opIndex) => ({
              kind: 'op',
              stepId: 'step',
              sentenceId: cue.sentenceId,
              opIndex,
              startMs: opIndex * 500,
              endMs: opIndex * 500 + 400,
            })),
          },
        },
        programs: [page],
        send: (m) => sent.push(m),
        onView: vi.fn(),
        viewHeight: 900,
      });
      camera.start(0);
      const requestId = sent.findLast((m) => m.kind === 'camera-follow')!.requestId;
      const latest = () => sent.findLast((m) => m.kind === 'view')!;
      const ack = () => {
        const { top, height, requestId } = latest();
        camera.painted(whiteboardRuntimeMessage('view-painted', { top, height, requestId }));
      };
      ack();
      for (let opIndex = 0; opIndex <= 3; opIndex++) {
        camera.cue(
          whiteboardRuntimeMessage('camera-cue', {
            episodeId: page.episodeId,
            stepId: 'step',
            opIndex,
            requestId,
            height: 1800,
            phase: 'after',
            boxes: drawing.slice(0, opIndex + 1).map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
          }),
        );
        camera.tick(opIndex * 500 + 400);
        const first = latest();
        ack();
        // A split reference has a second painted frame before the hold.
        if (latest() !== first) ack();
      }
      camera.setPaused(true);
      expect(camera.hold('step')).toBe(true);
      if (matches) expect(latest().top).toBe(900);
      else expect(latest().top).toBeLessThan(900);
      camera.dispose();
    },
  );

  it('reserves the whole destination page before its first line and restores it on seek', () => {
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: planned.episodeId,
        program: planned,
        timeline: {
          entries: planned.steps[0]!.ops.map((_, opIndex) => ({
            kind: 'op',
            stepId: 'step',
            opIndex,
            sentenceId: cue.sentenceId,
            startMs: opIndex * 200,
            endMs: (opIndex + 1) * 200,
          })),
        },
      },
      programs: [planned],
      send: (message) => sent.push(message),
      onView: vi.fn(),
    });
    const latest = () => sent.findLast((message) => message.kind === 'view')!;
    const acknowledge = () => {
      const { top, height, requestId } = latest();
      camera.painted(whiteboardRuntimeMessage('view-painted', { top, height, requestId }));
    };
    camera.start(0);
    expect(latest().top).toBe(180);
    acknowledge();
    const follow = sent.findLast((message) => message.kind === 'camera-follow')!;
    camera.cue(
      whiteboardRuntimeMessage('camera-cue', {
        episodeId: planned.episodeId,
        stepId: 'step',
        opIndex: 2,
        phase: 'after',
        requestId: follow.requestId,
        height: 1200,
        boxes: boxes.slice(0, 3),
      }),
    );
    expect(latest().top).toBe(1080);
    acknowledge();
    camera.start(450);
    expect(latest().top).toBe(1080);
    camera.start();
    expect(latest().top).toBe(180);
    acknowledge();
    camera.setPaused(true);
    camera.frameReview();
    expect(latest().top).toBe(1080);
    acknowledge();
    camera.dispose();
  });

  it.each(['linked', 'inline', 'erased', 'moved', 'measured', 'stale', 'unrelated', 'crowded'])(
    'keeps only verified nearby evidence with the line on live entry and seek (%s)',
    (kind) => {
      const page: WhiteboardProgram = {
        ...planned,
        boardView: { v: 1, width: 1600, height: 900, tops: [0, 900], tones: [], bottom: 1800 },
        ...(kind !== 'unrelated' &&
          kind !== 'inline' && {
            boardLinks: {
              v: 1,
              links: [
                {
                  id: 'work',
                  version: 1,
                  sources: [{ target: { id: 'given' }, versions: [kind === 'stale' ? 2 : 1] }],
                },
              ],
            },
          }),
        steps: [
          {
            ...planned.steps[0]!,
            ops: [
              { op: 'write', id: 'given', text: 'a', x: 200, y: 600, cue },
              kind === 'inline'
                ? { op: 'refer', ids: ['given'], cue }
                : kind === 'moved'
                  ? { op: 'transform', kind: 'geometric', target: 'given', dx: 30, cue }
                  : kind === 'erased'
                    ? { op: 'erase', ids: ['given'], cue }
                    : {
                        op: 'rect',
                        id: 'other',
                        x: 50,
                        y: 40,
                        w: 200,
                        h: kind === 'crowded' ? 580 : 30,
                        cue,
                      },
              { op: 'equation', id: 'work', x: 1200, y: 1160, latex: 'a=1', cue },
            ],
          },
        ],
      };
      const sent: WhiteboardHostMessage[] = [];
      const camera = createWhiteboardEpisodeCamera({
        episode: {
          episodeId: page.episodeId,
          program: page,
          timeline: {
            entries: [0, 600, 900].map((startMs, opIndex) => ({
              kind: 'op',
              stepId: 'step',
              sentenceId: cue.sentenceId,
              opIndex,
              startMs,
              endMs: startMs + 200,
            })),
          },
        },
        programs: [page],
        send: (m) => sent.push(m),
        onView: vi.fn(),
        viewHeight: 900,
      });
      camera.start(950, cue.sentenceId);
      const top = sent.findLast((m) => m.kind === 'view')!.top;
      if (kind === 'linked' || kind === 'inline' || kind === 'measured') {
        expect(top).toBeLessThanOrEqual(588);
        expect(top + 900).toBeGreaterThanOrEqual(1215);
      } else expect(top).toBe(900);
      camera.start(0, cue.sentenceId);
      const view = sent.findLast((m) => m.kind === 'view')!;
      camera.painted(
        whiteboardRuntimeMessage('view-painted', {
          requestId: view.requestId!,
          top: view.top,
          height: 900,
        }),
      );
      camera.cue(
        whiteboardRuntimeMessage('camera-cue', {
          episodeId: page.episodeId,
          stepId: 'step',
          opIndex: 2,
          phase: 'after',
          requestId: sent.findLast((m) => m.kind === 'camera-follow')!.requestId,
          height: 1800,
          boxes: [
            { id: 'work', x: 1200, y: 1168, w: 90, h: 47 },
            ...(kind === 'measured' ? [{ id: 'given', x: 200, y: 50, w: 100, h: 50 }] : []),
          ],
        }),
      );
      expect(sent.findLast((m) => m.kind === 'view')!.top).toBe(kind === 'measured' ? 900 : top);
      camera.dispose();
    },
  );

  it('stays on the working page during an inline reference but follows a longer one', () => {
    const page: WhiteboardProgram = {
      ...planned,
      boardView: { v: 1, width: 1600, height: 900, tops: [0, 1000], tones: [], bottom: 1900 },
      steps: [
        {
          ...planned.steps[0]!,
          ops: [
            { op: 'write', id: 'a', x: 40, y: 100, text: 'a', cue },
            { op: 'write', id: 'b', x: 40, y: 1200, text: 'b', cue },
            { op: 'refer', ids: ['a'], cue },
            { op: 'write', id: 'c', x: 40, y: 1300, text: 'c', cue },
            { op: 'refer', ids: ['a'], cue },
            { op: 'write', id: 'd', x: 40, y: 1400, text: 'd', cue },
          ],
        },
      ],
    };
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: page.episodeId,
        program: page,
        timeline: {
          entries: [100, 1500, 3100, 3550, 5200, 8000].map((startMs, opIndex) => ({
            kind: 'op' as const,
            stepId: page.steps[0]!.id,
            sentenceId: cue.sentenceId,
            opIndex,
            startMs,
            endMs: startMs + 200,
          })),
        },
      },
      programs: [page],
      send: (message) => sent.push(message),
      onView: vi.fn(),
      viewHeight: 900,
    });
    camera.start(3250, cue.sentenceId);
    expect(sent.findLast((m) => m.kind === 'view')!.top).toBe(1000);
    camera.start(5350, cue.sentenceId);
    expect(sent.findLast((m) => m.kind === 'view')!.top).toBe(0);
    camera.dispose();
  });

  it.each([true, false])(
    'starts a downward page change during a related diagram cue only (%s)',
    (related) => {
      const page: WhiteboardProgram = {
        ...planned,
        boardView: {
          v: 1,
          width: 1600,
          height: 900,
          tops: [0, 900, 1400],
          tones: [],
          bottom: 2300,
        },
        steps: [
          {
            ...planned.steps[0]!,
            ops: [
              { op: 'image', id: 'source', src: 'img', x: 40, y: 40, w: 350, h: 200, cue },
              { op: 'equation', id: 'prior', latex: 'x=4', groupId: 'wbg_1', x: 40, y: 1640, cue },
              { op: 'refer', ids: ['source'], cue },
              {
                op: 'equation',
                id: 'answer',
                latex: 'y=x',
                groupId: related ? 'wbg_1' : 'wbg_2',
                x: 40,
                y: 1860,
                cue,
              },
            ],
          },
        ],
      };
      const sent: WhiteboardHostMessage[] = [];
      const camera = createWhiteboardEpisodeCamera({
        episode: {
          episodeId: page.episodeId,
          program: page,
          timeline: {
            entries: [100, 1100, 2200, 2650].map((startMs, opIndex) => ({
              kind: 'op' as const,
              stepId: 'step',
              sentenceId: cue.sentenceId,
              opIndex,
              startMs,
              endMs: startMs + 400,
            })),
          },
        },
        programs: [page],
        send: (m) => sent.push(m),
        onView: vi.fn(),
        viewHeight: 900,
      });
      const at = (ms: number) => {
        camera.start(ms, cue.sentenceId);
        return sent.findLast((m) => m.kind === 'view')!.top;
      };
      expect(at(2000)).toBe(900);
      expect(at(2300)).toBe(related ? 1400 : 900);
      expect(at(2800)).toBe(1400);
      camera.dispose();
    },
  );

  it('opens the view of a later recording, whose times start at zero again', () => {
    const twoRuns: WhiteboardProgram = {
      ...planned,
      boardView: { v: 1, width: 1600, height: 900, tops: [0, 1000], tones: [], bottom: 1900 },
      steps: [
        {
          ...planned.steps[0]!,
          id: 'first',
          sentences: [{ id: 'one', text: 'one' }],
          ops: [
            { op: 'write', id: 'a', x: 40, y: 100, text: 'a' },
            { op: 'write', id: 'b', x: 40, y: 300, text: 'b' },
          ],
        },
        {
          ...planned.steps[0]!,
          id: 'second',
          sentences: [{ id: 'two', text: 'two' }],
          ops: [
            { op: 'write', id: 'c', x: 40, y: 1200, text: 'c' },
            { op: 'write', id: 'd', x: 40, y: 300, text: 'd' },
          ],
        },
      ],
    };
    const entry = (stepId: string, opIndex: number, sentenceId: string, startMs: number) => ({
      kind: 'op' as const,
      stepId,
      opIndex,
      sentenceId,
      startMs,
      endMs: startMs + 200,
    });
    const sent: WhiteboardHostMessage[] = [];
    const camera = createWhiteboardEpisodeCamera({
      episode: {
        episodeId: twoRuns.episodeId,
        program: twoRuns,
        timeline: {
          entries: [
            entry('first', 0, 'one', 100),
            entry('first', 1, 'one', 9000),
            entry('second', 0, 'two', 200),
            entry('second', 1, 'two', 5000),
          ],
        },
      },
      programs: [twoRuns],
      send: (message) => sent.push(message),
      onView: vi.fn(),
      viewHeight: 900,
    });
    const top = () => sent.findLast((message) => message.kind === 'view')!.top;
    camera.start(400, 'one');
    expect(top()).toBe(0);
    camera.start(400, 'two');
    expect(top()).toBe(1000);
    camera.start(5100, 'two');
    expect(top()).toBe(0);
    camera.dispose();
  });

  describe('a jump on a measured board', () => {
    const at = (sentenceId: string) => ({ sentenceId, text: sentenceId, occurrence: 1 });
    const board: WhiteboardProgram = {
      ...planned,
      penGestures: true,
      guidedBoard: true,
      boardView: { v: 1, width: 1600, height: 900, tops: [0, 1000], tones: [], bottom: 2400 },
      steps: [
        {
          ...planned.steps[0]!,
          id: 'first',
          sentences: [{ id: 'one', text: 'one' }],
          ops: [
            { op: 'equation', id: 'a', x: 40, y: 100, latex: 'a', cue: at('one') },
            { op: 'equation', id: 'b', x: 40, y: 1100, latex: 'b', cue: at('one') },
          ],
        },
        {
          ...planned.steps[0]!,
          id: 'second',
          sentences: [{ id: 'two', text: 'two' }],
          ops: [
            // Below what a 600 unit window shows from the last safe start.
            { op: 'equation', id: 'c', x: 40, y: 1700, latex: 'c', cue: at('two') },
            {
              op: 'mark',
              id: 'm',
              style: 'underline',
              persistence: 'temporary',
              target: { id: 'a' },
              cue: at('two'),
            },
            { op: 'rect', id: 'r', x: 40, y: 1300, w: 200, h: 300, cue: at('two') },
            {
              op: 'mark',
              id: 'n',
              style: 'underline',
              persistence: 'temporary',
              target: { id: 'b' },
              cue: at('two'),
            },
          ],
        },
      ],
    };
    const all = [
      ['first', 0, 'one', 100],
      ['first', 1, 'one', 3000],
      ['second', 0, 'two', 200],
      ['second', 1, 'two', 4000],
      ['second', 2, 'two', 8000],
      ['second', 3, 'two', 9000],
    ] as const;
    const open = (
      viewHeight: number,
      times: readonly (typeof all)[number][] = all,
      placed: WhiteboardProgram = board,
    ) => {
      const sent: WhiteboardHostMessage[] = [];
      const camera = createWhiteboardEpisodeCamera({
        episode: {
          episodeId: placed.episodeId,
          program: placed as never,
          timeline: {
            entries: times.map(([stepId, opIndex, sentenceId, startMs]) => ({
              kind: 'op' as const,
              stepId,
              opIndex,
              sentenceId,
              startMs,
              endMs: startMs + 200,
            })),
          },
        },
        programs: [placed],
        send: (message) => sent.push(message),
        onView: vi.fn(),
        viewHeight,
      });
      const jump = (ms: number, sentenceId?: string) => {
        camera.start(ms, sentenceId);
        return sent.findLast((message) => message.kind === 'view')!.top;
      };
      return { camera, jump, sent };
    };

    it('returns to the measured proof and figure after citing a distant premise on revision two', () => {
      const cue = at('two');
      const proof: WhiteboardProgram = {
        ...board,
        boardView: {
          ...board.boardView!,
          bottom: 1800,
          tables: [
            {
              id: 'proof',
              lines: [],
              columns: [{ left: 20, top: 1230, width: 700 }],
              rowHeight: 80,
              cells: [
                { id: 'a', row: 5, column: 0 },
                { id: 'b', row: 6, column: 0 },
              ],
            },
          ],
        },
        boardLinks: {
          v: 1,
          links: [{ id: 'b', version: 1, sources: [{ target: { id: 'a' }, versions: [1] }] }],
        },
        steps: [
          {
            ...board.steps[1]!,
            ops: [
              { op: 'write', id: 'given', x: 40, y: 120, text: 'given', cue },
              { op: 'image', id: 'diagram', src: 'img', x: 40, y: 1030, w: 350, h: 170, cue },
              { op: 'rect', id: 'proof', x: 20, y: 1230, w: 700, h: 560, cue },
              { op: 'write', id: 'a', x: 40, y: 1670, text: 'a', cue },
              { op: 'refer', ids: ['given'], cue },
              { op: 'write', id: 'b', x: 40, y: 1750, text: 'b', cue },
            ],
          },
        ],
      };
      const times = proof.steps[0]!.ops.map((_, i) => ['second', i, 'two', i * 1500] as const);
      const legacy = open(900, times as never, proof);
      expect(legacy.jump(7700, 'two')).toBeGreaterThan(1200);
      legacy.camera.dispose();
      const revised = open(900, times as never, { ...proof, boardRevision: 2 });
      expect(revised.jump(6200, 'two')).toBe(0);
      expect(revised.jump(7700, 'two')).toBe(1000);
      revised.camera.dispose();
    });

    it('gives a learner their own place back, also on a board of another width', () => {
      const paint = (
        camera: ReturnType<typeof open>['camera'],
        sent: readonly WhiteboardHostMessage[],
      ) => {
        const view = sent.findLast((message) => message.kind === 'view')!;
        camera.painted(whiteboardRuntimeMessage('view-painted', view) as never);
        return view.top;
      };
      const { camera, jump, sent } = open(900);
      jump(3500, 'one');
      paint(camera, sent);
      camera.setPaused(true);
      // The lesson's own view is not a place the learner chose.
      expect(camera.ownView).toBeNull();
      camera.explore(80);
      expect(paint(camera, sent)).toBe(80);
      const own = camera.ownView!;
      camera.explore(400);
      paint(camera, sent);
      camera.showOwnView(own);
      expect(paint(camera, sent)).toBe(80);

      // The same lines, placed lower on a narrow board.
      const narrow = {
        ...board,
        steps: board.steps.map((step) => ({
          ...step,
          ops: step.ops.map((op) => ('y' in op ? { ...op, y: op.y! + 300 } : op)),
        })),
      } as WhiteboardProgram;
      const turned = open(900, all, narrow);
      turned.jump(3500, 'one');
      paint(turned.camera, turned.sent);
      turned.camera.setPaused(true);
      turned.camera.showOwnView(own);
      expect(paint(turned.camera, turned.sent)).toBe(380);
    });

    it('shows the current line in a window shorter than the planned view', () => {
      const { camera, jump } = open(600);
      const top = jump(400, 'two');
      expect(top).toBeGreaterThan(1755 - 600);
      expect(top).toBeLessThan(1700);
      camera.dispose();
    });

    it.each([260, 330, 420, 600, 739, 900])(
      'opens exactly the view that playing reached, in a window of %i units',
      (viewHeight) => {
        // Eight lines and a gesture back. What the page measures is never quite the estimate.
        const lines = Array.from({ length: 8 }, (_, i) => ({
          op: 'equation' as const,
          id: 'l' + i,
          x: 40,
          y: 100 + 130 * i,
          latex: 'l' + i,
          cue: at('two'),
        }));
        const back = {
          op: 'mark' as const,
          id: 'm',
          style: 'underline' as const,
          persistence: 'temporary' as const,
          target: { id: 'l2' },
          cue: at('two'),
        };
        const long: WhiteboardProgram = {
          ...board,
          boardView: { ...board.boardView!, tops: [0, 560], bottom: 1200 },
          steps: [
            { ...board.steps[1]!, ops: [...lines, back, { ...lines[7]!, id: 'l8', y: 1140 }] },
          ],
        };
        const { ops } = long.steps[0]!;
        const times = ops.map((_, i) => ['second', i, 'two', 1000 * i + 100] as const);
        const measured = (i: number, n: number) => ({
          id: 'l' + i,
          x: 40,
          y: 108 + 130 * i + ((n * 7 + i * 5) % 13) - 6,
          w: 60,
          h: 47 + ((n + i) % 5),
        });
        const played = open(viewHeight, times as never, long);
        const last = () => played.sent.findLast((message) => message.kind === 'view')!;
        const paint = () =>
          played.camera.painted(whiteboardRuntimeMessage('view-painted', last()) as never);
        played.jump(0, 'two');
        paint();
        ops.forEach((op, i) => {
          const gesture = op.op === 'mark';
          const boxes = ops
            .slice(0, i + 1)
            .flatMap((item, k) => (item.op === 'mark' ? [] : [measured(k > 8 ? 8 : k, i)]));
          played.camera.cue(
            whiteboardRuntimeMessage('camera-cue', {
              requestId: played.sent.findLast((message) => message.kind === 'camera-follow')!
                .requestId,
              episodeId: board.episodeId,
              stepId: 'second',
              opIndex: i,
              height: 1200,
              phase: gesture ? 'before' : 'after',
              boxes,
              ...(gesture && { targetBoxes: [{ ...measured(2, i), id: 'target:0' }] }),
            }),
          );
          paint();
          const jumped = open(viewHeight, times as never, long);
          expect({ i, top: last().top }).toEqual({ i, top: jumped.jump(1000 * i + 150, 'two') });
          jumped.camera.dispose();
        });
        played.camera.dispose();
      },
    );

    describe('with a wide table', () => {
      const grid = (
        columns: { left: number; top: number; width: number }[],
        frame: { x: number; w: number; h: number },
        rows: number[],
        room?: { left: number; width: number; side: 'right' },
      ): WhiteboardProgram => ({
        ...board,
        boardView: {
          ...board.boardView!,
          tops: [0, 900],
          bottom: 2600,
          tables: [
            { id: 'grid', lines: [], cells: [], columns, rowHeight: 80, ...(room && { room }) },
          ],
        },
        steps: [
          {
            ...board.steps[1]!,
            ops: [
              { op: 'rect', id: 'grid', y: 1000, ...frame, cue: at('two') },
              ...rows.map((row) => ({
                op: 'mark' as const,
                id: 'row' + row,
                style: 'box' as const,
                persistence: 'temporary' as const,
                // As a lesson stores it: the frame is the only member, and the share of the frame
                // is that of the main board.
                target: {
                  id: 'grid',
                  row,
                  members: ['grid'],
                  area: { x: 0, y: 0.9, w: 1, h: 0.1 },
                },
                cue: at('two'),
              })),
            ],
          },
        ],
      });
      /** Teaches each operation, and gives the view of it and the one a jump there opens. */
      const both = (
        placed: WhiteboardProgram,
        viewHeight: number,
        frame: { x: number; w: number; h: number },
        shows: (row: number) => number[],
      ) => {
        const { ops } = placed.steps[0]!;
        const times = ops.map((_, i) => ['second', i, 'two', 1000 * i + 100] as const);
        const played = open(viewHeight, times as never, placed);
        const last = () => played.sent.findLast((message) => message.kind === 'view')!;
        const paint = () =>
          played.camera.painted(whiteboardRuntimeMessage('view-painted', last()) as never);
        played.jump(0, 'two');
        paint();
        const views = ops.map((op, i) => {
          const row =
            op.op === 'mark' && 'target' in op ? (op.target as { row: number }).row : null;
          played.camera.cue(
            whiteboardRuntimeMessage('camera-cue', {
              requestId: played.sent.findLast((message) => message.kind === 'camera-follow')!
                .requestId,
              episodeId: board.episodeId,
              stepId: 'second',
              opIndex: i,
              height: 2600,
              phase: row === null ? 'after' : 'before',
              boxes: [{ id: 'grid', x: frame.x, y: 1000, w: frame.w, h: frame.h }],
              ...(row !== null && {
                targetBoxes: shows(row).map((y) => ({
                  id: 'target:0',
                  x: frame.x,
                  y,
                  w: frame.w,
                  h: 80,
                })),
              }),
            }),
          );
          paint();
          const jumped = open(viewHeight, times as never, placed);
          const jump = jumped.jump(1000 * i + 150, 'two');
          jumped.camera.dispose();
          return { row, played: last().top, jump };
        });
        played.camera.dispose();
        return views;
      };

      it.each([600, 900])('shows the row that is named, in a window of %i units', (viewHeight) => {
        const frame = { x: -300, w: 1860, h: 720 };
        const columns = [
          { left: 1300, top: 1000, width: 260 },
          { left: -300, top: 1000, width: 1600 },
        ];
        const placed = grid(columns, frame, [0, 8, 4], { left: 40, width: 1520, side: 'right' });
        const row = (n: number) => 1000 + 80 * n;
        for (const { row: named, played, jump } of both(
          placed,
          viewHeight,
          { x: 40, w: 1520, h: 720 },
          (n) => [row(n)],
        )) {
          expect([named, jump]).toEqual([named, played]);
          if (named === null) continue;
          expect(played).toBeLessThanOrEqual(row(named));
          expect(played + viewHeight).toBeGreaterThanOrEqual(row(named) + 80);
        }
      });

      it('shows a row of a table in parts at each of its places', () => {
        // Two parts of three rows, 300 units apart, and the second row marked.
        const frame = { x: 40, w: 1160, h: 240 };
        const columns = [
          { left: 40, top: 1000, width: 260 },
          { left: 300, top: 1000, width: 900 },
          { left: 300, top: 1300, width: 900 },
        ];
        const [, named] = both(grid(columns, frame, [1]), 420, frame, () => [1080, 1380]);
        expect(named!.jump).toBe(named!.played);
        expect(named!.played).toBeLessThanOrEqual(1080);
        expect(named!.played + 420).toBeGreaterThanOrEqual(1460);
      });
    });

    it('trusts what was measured when the line would not be in the window', () => {
      const { camera, jump, sent } = open(600);
      const taught = jump(400, 'two');
      const tall = { id: 'r', x: 40, y: 1900, w: 200, h: 300 };
      camera.cue(
        whiteboardRuntimeMessage('camera-cue', {
          requestId: sent.findLast((message) => message.kind === 'camera-follow')!.requestId,
          episodeId: board.episodeId,
          stepId: 'second',
          opIndex: 2,
          height: 2400,
          phase: 'after',
          boxes: [
            { id: 'a', x: 40, y: 108, w: 60, h: 47 },
            { id: 'b', x: 40, y: 1108, w: 60, h: 47 },
            { id: 'c', x: 40, y: 1708, w: 60, h: 47 },
            tall,
          ],
        }),
      );
      camera.painted(
        whiteboardRuntimeMessage(
          'view-painted',
          sent.findLast((message) => message.kind === 'view')!,
        ) as never,
      );
      const { top } = sent.findLast((message) => message.kind === 'view')!;
      expect(top).not.toBe(taught);
      expect(top).toBeLessThanOrEqual(1900);
      expect(top + 600).toBeGreaterThanOrEqual(2200);
      camera.dispose();
    });

    it('goes where a gesture and a drawing took the lesson', () => {
      const { camera, jump } = open(900);
      expect(jump(400, 'two')).toBe(1000);
      expect(jump(4100, 'two')).toBe(0);
      expect(jump(8100, 'two')).toBe(1000);
      camera.dispose();
    });

    it('keeps the taught view when the next gesture is measured before it is painted', () => {
      const { camera, jump, sent } = open(1300);
      expect(jump(8100, 'two')).toBe(1000);
      const b = { x: 40, y: 1108, w: 60, h: 47 };
      camera.cue(
        whiteboardRuntimeMessage('camera-cue', {
          requestId: sent.findLast((message) => message.kind === 'camera-follow')!.requestId,
          episodeId: board.episodeId,
          stepId: 'second',
          opIndex: 3,
          height: 2400,
          phase: 'before',
          boxes: [
            { id: 'a', x: 40, y: 108, w: 60, h: 47 },
            { id: 'b', ...b },
            { id: 'c', x: 40, y: 1708, w: 60, h: 47 },
            { id: 'r', x: 40, y: 1300, w: 200, h: 300 },
          ],
          targetBoxes: [{ id: 'target:0', ...b }],
        }),
      );
      // The window still shows the first view, which holds the gesture but not the work.
      expect(sent.findLast((message) => message.kind === 'view')!.top).toBe(1000);
      camera.dispose();
    });

    it('opens the taught view when only the current step is timed', () => {
      const signed = open(900, all.slice(2));
      expect(signed.jump(0)).toBe(1000);
      expect(signed.jump(400, 'two')).toBe(1000);
      expect(signed.jump(4100, 'two')).toBe(0);
      signed.camera.dispose();
    });
  });
});
