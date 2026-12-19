// Mathematics teaching experience plan (20 Dec 2026), Phase 1: the learner hold card.
// The programs below are modelled on the hold steps of the stored lesson 225 (scenes
// 8, 19, 22 and 24): same operation kinds, object relations and coordinates, with
// placeholder text. They carry no book text, narration or answer.
import type { WhiteboardProgram } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import {
  createHoldElapsedClock,
  describeWhiteboardHold,
  formatHoldTime,
  holdOverlayUnits,
  holdTimeIsSessionOnly,
  signedWhiteboardHoldCard,
  unionHoldSpan,
  whiteboardHoldHeading,
  whiteboardHoldStep,
  whiteboardHoldTarget,
} from '@/lib/playback/whiteboard-hold-card';

const say = (id: string) => ({ say: id, sentences: [{ id, text: id }] });

// Scene 8: the question points at a figure drawn at the end of the previous episode.
const scene8: WhiteboardProgram = {
  episodeId: 'check-exterior',
  title: 'تحقق: الزاوية الخارجية',
  lang: 'ar',
  steps: [
    {
      id: 'check-question',
      title: 'question',
      ...say('q-last'),
      ops: [
        { op: 'write', id: 'check-heading', text: 'h', x: 1376, y: 8720, size: 52 },
        { op: 'spotlight', target: 'check-figure', cue: { sentenceId: 'q-last', text: 'f' } },
        { op: 'write', id: 'check-task-a', text: 'a', x: 1192, y: 8800, size: 38 },
        { op: 'write', id: 'check-task-b', text: 'b', x: 1177, y: 8870, size: 38 },
      ],
    },
    {
      id: 'solution-a-setup',
      title: 'solution',
      ...say('s-1'),
      ops: [
        { op: 'equation', id: 'SOLUTION-EQUATION', latex: 'x', x: 100, y: 9000 },
        { op: 'write', id: 'SOLUTION-ANSWER', text: 'answer', x: 100, y: 9100 },
      ],
    },
  ],
};

// Scene 19: a thinking pause on the whole task, then a timed numeric activity.
const scene19: WhiteboardProgram = {
  episodeId: 'check-rescue',
  title: 'تحقق: سباحو الإنقاذ',
  lang: 'ar',
  steps: [
    {
      id: 'check-rescue-question',
      title: 'question',
      ...say('rescue-q'),
      ops: [
        { op: 'write', id: 'check-rescue-title', text: 't', x: 1333, y: 22088, size: 54 },
        { op: 'write', id: 'check-rescue-story', text: 's', x: 1182, y: 22183, size: 38 },
        { op: 'write', id: 'check-rescue-task', text: 'k', x: 1140, y: 22308, size: 38 },
        { op: 'image', id: 'check-rescue-figure', src: '/f.jpg', x: 490, y: 22443, w: 620, h: 468 },
        {
          op: 'spotlight',
          target: 'check-rescue-figure',
          cue: { sentenceId: 'rescue-q', text: 'f' },
        },
      ],
    },
    {
      id: 'check-rescue-number-question',
      title: 'number',
      ...say('rescue-n'),
      ops: [
        { op: 'write', id: 'check-rescue-number-task', text: 'n', x: 1234, y: 22963, size: 40 },
      ],
    },
    {
      id: 'check-rescue-givens',
      title: 'solution',
      ...say('rescue-s'),
      ops: [
        { op: 'refer', ids: ['check-rescue-figure'] },
        { op: 'write', id: 'RESCUE-PLAN', text: 'plan', x: 1092, y: 23063, size: 36 },
      ],
    },
  ],
};

// Scenes 22 and 24: three holds in one scene, one per exercise.
const scene22: WhiteboardProgram = {
  episodeId: 'exercises-1',
  title: 'تمارين: حل التمارين ١–٣',
  lang: 'ar',
  steps: ['one', 'two', 'three'].flatMap((n, i) => [
    {
      id: 'ask-' + n,
      title: 'ask',
      ...say('ask-' + n + '-end'),
      ops: [{ op: 'write' as const, id: 'task-' + n, text: n, x: 100, y: 30000 + i * 600 }],
    },
    {
      id: 'solve-' + n,
      title: 'solve',
      ...say('solve-' + n + '-end'),
      ops: [
        { op: 'write' as const, id: 'ANSWER-' + n, text: 'answer', x: 100, y: 30200 + i * 600 },
      ],
    },
  ]),
};

describe('the hold card of a whiteboard learner pause', () => {
  it('names a book check from its scene title and every other hold as the learner’s turn', () => {
    for (const title of [
      'تحقق: الزاوية الخارجية',
      'تحقق: ترتيب الزوايا',
      'تحقق: الزوايا والأضلاع',
      'تحقق: سباحو الإنقاذ',
      '  تحقق من فهمك',
    ])
      expect(whiteboardHoldHeading(title)).toBe('check');
    for (const title of ['دعائم الطائرة الشراعية', 'تمارين: حل التمارين ١–٣', '', undefined, null])
      expect(whiteboardHoldHeading(title)).toBe('turn');
  });

  it('describes scene 8 from its own step: its ink, and the earlier figure it points at', () => {
    const step = whiteboardHoldStep(scene8, 'q-last');
    expect(describeWhiteboardHold({ sceneTitle: scene8.title, step })).toEqual({
      heading: 'check',
      hasInk: true,
      generic: false,
      stepId: 'check-question',
      inkIds: ['check-heading', 'check-task-a', 'check-task-b'],
      namedIds: ['check-figure'],
    });
  });

  it('reads one step per hold in scene 19, so the pause never borrows the activity’s step', () => {
    const first = describeWhiteboardHold({
      sceneTitle: scene19.title,
      step: whiteboardHoldStep(scene19, 'rescue-q'),
    });
    expect(first.stepId).toBe('check-rescue-question');
    expect(first.inkIds).toContain('check-rescue-figure');
    expect(first.namedIds).toEqual([]);
    expect(JSON.stringify(first)).not.toContain('check-rescue-number-task');
    const second = describeWhiteboardHold({
      sceneTitle: scene19.title,
      step: whiteboardHoldStep(scene19, 'rescue-n'),
    });
    expect(second.inkIds).toEqual(['check-rescue-number-task']);
  });

  it('tells the three holds of scenes 22 and 24 apart by their own step', () => {
    const steps = ['one', 'two', 'three'].map(
      (n) =>
        describeWhiteboardHold({
          sceneTitle: scene22.title,
          step: whiteboardHoldStep(scene22, 'ask-' + n + '-end'),
        }).stepId,
    );
    expect(steps).toEqual(['ask-one', 'ask-two', 'ask-three']);
  });

  it('shows the generic card for an initial pause, a shifted hold and a spoken-only question', () => {
    const generic = { heading: 'check', hasInk: false, generic: true, inkIds: [], namedIds: [] };
    // An initial pause has no preceding sentence.
    expect(
      describeWhiteboardHold({
        sceneTitle: scene8.title,
        step: whiteboardHoldStep(scene8, undefined),
      }),
    ).toEqual(generic);
    // A shifted hold ends on a sentence that is not the last of any step.
    const shifted: WhiteboardProgram = {
      ...scene8,
      steps: [
        {
          ...scene8.steps[0]!,
          say: 'first second',
          sentences: [
            { id: 'first', text: 'first' },
            { id: 'second', text: 'second' },
          ],
        },
      ],
    };
    expect(whiteboardHoldStep(shifted, 'first')).toBeUndefined();
    expect(whiteboardHoldStep(shifted, 'unknown')).toBeUndefined();
    // A question that was only spoken painted nothing: generic line, the step still known.
    const spoken = describeWhiteboardHold({
      sceneTitle: 'شرح',
      step: {
        id: 'spoken',
        ops: [{ op: 'spotlight', target: 'older', cue: { sentenceId: 'asked', text: 'f' } }],
      },
    });
    expect(spoken).toMatchObject({
      heading: 'turn',
      hasInk: false,
      generic: true,
      stepId: 'spoken',
    });
  });

  // Negative test N9: nothing of a later step can reach the card.
  it('never reads or returns anything from a later step', () => {
    for (const [program, last] of [
      [scene8, 'q-last'],
      [scene19, 'rescue-q'],
      [scene22, 'ask-one-end'],
    ] as const) {
      const step = whiteboardHoldStep(program, last)!;
      const later = program.steps.slice(program.steps.indexOf(step) + 1);
      expect(later.length).toBeGreaterThan(0);
      // The describer's input type accepts one step only. Poison every later step: a
      // reader that walked on would throw.
      const guarded = {
        ...program,
        steps: program.steps.map((candidate) =>
          later.includes(candidate)
            ? new Proxy(candidate, {
                get(target, key) {
                  if (key === 'ops') throw new Error('A later step was read');
                  return Reflect.get(target, key);
                },
              })
            : candidate,
        ),
      };
      const card = describeWhiteboardHold({
        sceneTitle: program.title,
        step: whiteboardHoldStep(guarded, last),
      });
      const text = JSON.stringify(card);
      for (const { id, ops } of later) {
        expect(text).not.toContain(id);
        for (const op of ops) if ('id' in op) expect(text).not.toContain(op.id);
      }
    }
  });
});

describe('a hold under a signed cursor', () => {
  const pause = { versionId: 'tpv-1', cursorVersion: 4 };
  // Signed delivery withholds later steps: the delivered program ends at the hold's step.
  const delivered = {
    ...pause,
    lastVisibleSentenceId: 'q-last',
    program: { steps: scene8.steps.slice(0, 1) },
  };

  it('describes the hold on continuous arrival and on direct entry alike', () => {
    const card = signedWhiteboardHoldCard({
      sceneTitle: scene8.title,
      leading: false,
      pause,
      delivered,
    });
    expect(card).toMatchObject({ heading: 'check', generic: false, stepId: 'check-question' });
  });

  it('falls back to the generic card for a leading pause, a missing step or a stale cursor', () => {
    for (const input of [
      { leading: true, delivered },
      { leading: false, delivered: null },
      { leading: false, delivered: { ...delivered, cursorVersion: 3 } },
      { leading: false, delivered: { ...delivered, versionId: 'tpv-other' } },
      { leading: false, delivered: { ...delivered, lastVisibleSentenceId: 'expired' } },
    ])
      expect(signedWhiteboardHoldCard({ sceneTitle: scene8.title, pause, ...input })).toEqual({
        heading: 'check',
        hasInk: false,
        generic: true,
        inkIds: [],
        namedIds: [],
      });
  });
});

describe('what the camera frames during a hold', () => {
  // Stored coordinates of scene 8 (plan §13.3): the figure 8250–8620, the question ink
  // 8720–8922. Together 672 units.
  const figure = { top: 8250, bottom: 8620 };
  const question = unionHoldSpan([
    { top: 8720, bottom: 8788 },
    { top: 8800, bottom: 8850 },
    { top: 8870, bottom: 8922 },
  ])!;

  it('frames the question with its figure when both fit, and the question alone otherwise', () => {
    expect(question).toEqual({ top: 8720, bottom: 8922 });
    expect(whiteboardHoldTarget(question, figure, 900)).toEqual({
      span: { top: 8250, bottom: 8922 },
      scope: 'question-and-figure',
    });
    expect(whiteboardHoldTarget(question, figure, 650)).toEqual({
      span: question,
      scope: 'question',
    });
    expect(whiteboardHoldTarget(undefined, undefined, 900)).toBeNull();
    expect(whiteboardHoldTarget(question, figure, 0)).toBeNull();
  });

  it('counts the band a docked card covers once, in board units, and nothing for a card outside', () => {
    const board = { top: 100, bottom: 700 }; // 600 px tall, showing 900 units
    expect(holdOverlayUnits(board, { top: 580, bottom: 680 }, 900)).toBe(150);
    // A card that sticks out below the board only covers the part inside it.
    expect(holdOverlayUnits(board, { top: 660, bottom: 760 }, 900)).toBe(60);
    // Portrait: the card sits below the board area.
    expect(holdOverlayUnits(board, { top: 720, bottom: 800 }, 900)).toBe(0);
    expect(holdOverlayUnits(board, null, 900)).toBe(0);
    expect(holdOverlayUnits(undefined, { top: 0, bottom: 10 }, 900)).toBe(0);
  });
});

describe('the display-only hold time', () => {
  it('counts only while the page is visible and never below zero', () => {
    let now = 1_000;
    const clock = createHoldElapsedClock(() => now);
    now += 12_400;
    expect(clock.seconds()).toBe(12);
    clock.pause(); // background
    now += 60_000;
    expect(clock.seconds()).toBe(12);
    clock.pause();
    clock.resume(); // foreground
    now += 3_700;
    expect(clock.seconds()).toBe(16);
    now -= 100_000;
    expect(clock.seconds()).toBe(0);
  });

  it('formats minutes and seconds', () => {
    expect([0, 5, 65, 600, 3599, -4, Number.NaN].map(formatHoldTime)).toEqual([
      '0:00',
      '0:05',
      '1:05',
      '10:00',
      '59:59',
      '0:00',
      '0:00',
    ]);
  });

  it('labels the time as this session’s only for the first hold after a reload', () => {
    expect(holdTimeIsSessionOnly('reload', true)).toBe(true);
    expect(holdTimeIsSessionOnly('back_forward', true)).toBe(true);
    expect(holdTimeIsSessionOnly('reload', false)).toBe(false);
    expect(holdTimeIsSessionOnly('navigate', true)).toBe(false);
    expect(holdTimeIsSessionOnly(undefined, true)).toBe(false);
  });
});
