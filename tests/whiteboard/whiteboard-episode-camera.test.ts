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
});
