// Mathematics teaching experience plan (20 Dec 2026), Phase 1: the learner hold card.
// The programs below are modelled on the hold steps of the stored lesson 225 (scenes
// 8, 19, 22 and 24): same operation kinds, object relations and coordinates, with
// placeholder text. They carry no book text, narration or answer.
import type { WhiteboardProgram } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import {
  authorPreviewHold,
  createHoldElapsedClock,
  createHoldRemainingClock,
  describeWhiteboardHold,
  formatHoldTime,
  holdOverlayUnits,
  holdTimeIsSessionOnly,
  releasedHoldStep,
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

// Code review fix CR-03: the staff preview holds the whole program, so the card is built
// from what was heard before the hold only. Every property of every later step is poisoned.
describe('the staff preview card reads the released prefix only', () => {
  const sentence = (id: string) => ({ id, text: id });
  const step = (id: string, sentences: string[], ink = true) => ({
    id,
    title: id,
    say: sentences.join(' '),
    sentences: sentences.map(sentence),
    ops: ink ? [{ op: 'write' as const, id: id + '-ink', text: id, x: 0, y: 0, size: 30 }] : [],
  });
  /** A program whose steps from `from` on throw on ANY property read, and count the reads. */
  function guarded(steps: ReturnType<typeof step>[], from: number) {
    const reads: string[] = [];
    const program = {
      steps: steps.map((candidate, index) =>
        index < from
          ? candidate
          : new Proxy(candidate, {
              get(_target, key) {
                reads.push(`${index}.${String(key)}`);
                throw new Error('A step after the hold was read');
              },
              has(_target, key) {
                reads.push(`${index}.has.${String(key)}`);
                throw new Error('A step after the hold was read');
              },
              ownKeys() {
                reads.push(`${index}.keys`);
                throw new Error('A step after the hold was read');
              },
            }),
      ),
    } as unknown as Pick<WhiteboardProgram, 'steps'>;
    return { program, reads };
  }
  const steps = [step('ask', ['s1', 's2']), step('solve', ['s3']), step('more', ['s4'])];
  const marks = [{ stepId: 'ask' }, { stepId: 'solve' }];
  const generic = { heading: 'turn', hasInk: false, generic: true, inkIds: [], namedIds: [] };

  it('reproduces the old read: the unbounded lookup walked into the next step', () => {
    // What `whiteboardHoldStep` did before: compare every step's last sentence.
    const { program, reads } = guarded(steps, 1);
    expect(() =>
      program.steps.find((candidate) => candidate.sentences.at(-1)?.id === 's1'),
    ).toThrow('A step after the hold was read');
    expect(reads).toEqual(['1.sentences']);
  });

  it('shows the generic card for a hold in the middle of a step, with zero later reads', () => {
    const { program, reads } = guarded(steps, 1);
    expect(releasedHoldStep(program, { sentenceCount: 1, lastSentenceId: 's1' })).toBeUndefined();
    expect(whiteboardHoldStep(program, 's1')).toBeUndefined();
    const hold = authorPreviewHold({
      program,
      sceneTitle: 'شرح',
      released: { sentenceCount: 1, lastSentenceId: 's1' },
      marks,
    });
    // No step, no target and no reviewer mark, even though the step has one.
    expect(hold).toEqual({ card: generic });
    expect(reads).toEqual([]);
  });

  it('describes the hold’s own step at a verified end of step, with zero later reads', () => {
    const { program, reads } = guarded(steps, 1);
    const hold = authorPreviewHold({
      program,
      sceneTitle: 'شرح',
      released: { sentenceCount: 2, lastSentenceId: 's2' },
      marks,
    });
    expect(hold.card).toMatchObject({ stepId: 'ask', inkIds: ['ask-ink'], generic: false });
    expect(hold.staff).toEqual({ position: 1, total: 2 });
    expect(reads).toEqual([]);
    // The last hold of the scene: nothing follows, and the step is still its own.
    expect(releasedHoldStep({ steps }, { sentenceCount: 4, lastSentenceId: 's4' })?.id).toBe(
      'more',
    );
  });

  it.each([
    ['a leading hold', { sentenceCount: 0 }],
    ['a missing sentence id', { sentenceCount: 2 }],
    ['an unknown sentence id', { sentenceCount: 2, lastSentenceId: 'unknown' }],
    ['a stale cursor naming an earlier sentence', { sentenceCount: 2, lastSentenceId: 's1' }],
    ['a count that is not a whole number', { sentenceCount: 1.5, lastSentenceId: 's2' }],
    ['no boundary at all', undefined],
  ])('shows the generic card for %s, with zero later reads', (_, released) => {
    const { program, reads } = guarded(steps, 1);
    expect(authorPreviewHold({ program, sceneTitle: 'شرح', released, marks })).toEqual({
      card: generic,
    });
    expect(reads).toEqual([]);
  });

  it('reads nothing at all for a leading hold, even from the first step', () => {
    const { program, reads } = guarded(steps, 0);
    expect(releasedHoldStep(program, { sentenceCount: 0 })).toBeUndefined();
    expect(releasedHoldStep(program, null)).toBeUndefined();
    expect(reads).toEqual([]);
  });

  it('stays bounded when the count runs past the program', () => {
    expect(releasedHoldStep({ steps }, { sentenceCount: 9, lastSentenceId: 's4' })).toBeUndefined();
  });

  it('holds the same answer on a repeated hold at one boundary', () => {
    const { program, reads } = guarded(steps, 1);
    const released = { sentenceCount: 2, lastSentenceId: 's2' };
    const first = authorPreviewHold({ program, sceneTitle: 'شرح', released, marks });
    const second = authorPreviewHold({ program, sceneTitle: 'شرح', released, marks });
    expect(second).toEqual(first);
    expect(reads).toEqual([]);
  });

  it('never reaches a silent step or an activity’s step that follows the hold', () => {
    const withSilent = [step('ask', ['s1', 's2']), step('quiet', [], true), step('number', ['s3'])];
    const { program, reads } = guarded(withSilent, 1);
    expect(releasedHoldStep(program, { sentenceCount: 2, lastSentenceId: 's2' })?.id).toBe('ask');
    expect(reads).toEqual([]);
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
    // Review fix CR-06: the band runs from the card's top to the board's bottom edge, so
    // the 20 px gap under the card counts too (ink there is not above the card).
    expect(holdOverlayUnits(board, { top: 580, bottom: 680 }, 900)).toBe(180);
    // The reviewed case: a 900-unit window, a card at 700–884 with a 16-unit inset.
    const window900 = { top: 0, bottom: 900 };
    expect(holdOverlayUnits(window900, { top: 700, bottom: 884 }, 900)).toBe(200);
    // Docked above with the same inset, the band is the same height, on the other side.
    expect(holdOverlayUnits(window900, { top: 16, bottom: 200 }, 900, 'top')).toBe(200);
    expect(holdOverlayUnits(board, { top: 120, bottom: 220 }, 900, 'top')).toBe(180);
    // A card that sticks out below the board only covers the part inside it.
    expect(holdOverlayUnits(board, { top: 660, bottom: 760 }, 900)).toBe(60);
    // Portrait: the card sits below the board area.
    expect(holdOverlayUnits(board, { top: 720, bottom: 800 }, 900)).toBe(0);
    expect(holdOverlayUnits(board, null, 900)).toBe(0);
    expect(holdOverlayUnits(undefined, { top: 0, bottom: 10 }, 900)).toBe(0);
  });
});

// Code review fix CR-10: the remaining time of an automatic pause follows what its owner
// says and the clock, never the number of ticks, and never ends the pause.
describe('the display-only remaining time of an automatic pause', () => {
  it('counts down from the clock, however late or rare the ticks are', () => {
    let now = 50_000;
    const clock = createHoldRemainingClock(() => now);
    clock.set('cursor-4', 10_000);
    expect(clock.seconds()).toBe(10);
    // Three ticks that should have come never did; the fourth is late.
    now += 3_700;
    expect(clock.seconds()).toBe(7);
    now += 60_000;
    expect(clock.seconds()).toBe(0);
  });

  it('moves the deadline only when its owner says something new', () => {
    let now = 0;
    const clock = createHoldRemainingClock(() => now);
    clock.set('cursor-4', 10_000);
    now += 4_000;
    // The same value handed over again on a re-render is not news.
    clock.set('cursor-4', 10_000);
    expect(clock.seconds()).toBe(6);
    // The owner corrects the time for the same presentation: the deadline is rebased.
    clock.set('cursor-4', 20_000);
    expect(clock.seconds()).toBe(20);
    now += 5_000;
    expect(clock.seconds()).toBe(15);
  });

  it('starts again for a new cursor that reuses the same pause id', () => {
    let now = 0;
    const clock = createHoldRemainingClock(() => now);
    clock.set(JSON.stringify(['learner', 'stage', 'scene', 'tpv-1', 4, 'pause']), 8_000);
    now += 8_000;
    expect(clock.seconds()).toBe(0);
    // Same pause id and the same number: a new presentation all the same.
    clock.set(JSON.stringify(['learner', 'stage', 'scene', 'tpv-1', 9, 'pause']), 8_000);
    expect(clock.seconds()).toBe(8);
  });

  it('never goes below zero and reads a bad value as no time', () => {
    const clock = createHoldRemainingClock(() => 0);
    for (const bad of [-5_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      clock.set('p' + String(bad), bad);
      expect(clock.seconds()).toBe(0);
    }
  });

  it('can only be read: neither clock holds a way to continue the lesson', () => {
    const remaining = createHoldRemainingClock(() => 0);
    const elapsed = createHoldElapsedClock(() => 0);
    expect(Object.keys(remaining).sort()).toEqual(['seconds', 'set']);
    expect(Object.keys(elapsed).sort()).toEqual(['pause', 'resume', 'seconds']);
    // Reading a clock a thousand times has no effect on anything but its return value.
    for (let i = 0; i < 1000; i++) {
      remaining.seconds();
      elapsed.seconds();
    }
    expect(remaining.set('p', 1_000)).toBeUndefined();
    expect(elapsed.pause()).toBeUndefined();
    expect(elapsed.resume()).toBeUndefined();
  });
});

describe('the display-only hold time', () => {
  it('is not thrown off by late ticks, a background spell or a remount', () => {
    let now = 0;
    const clock = createHoldElapsedClock(() => now);
    // A tick every second was expected; the page was busy and delivered one after 9.4 s.
    now += 9_400;
    expect(clock.seconds()).toBe(9);
    clock.pause(); // background
    now += 120_000;
    clock.resume(); // foreground
    now += 2_600;
    expect(clock.seconds()).toBe(12);
    // A remount is a new presentation: its clock starts at zero and never reads the old one.
    const remounted = createHoldElapsedClock(() => now);
    expect(remounted.seconds()).toBe(0);
    now += 1_000;
    expect(remounted.seconds()).toBe(1);
    expect(clock.seconds()).toBe(13);
  });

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
