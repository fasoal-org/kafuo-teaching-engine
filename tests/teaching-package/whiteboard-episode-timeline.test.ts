import {
  whiteboardTimelineIssues,
  type WhiteboardCue,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardProgramStep,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import {
  buildWhiteboardEpisodeTimeline,
  WhiteboardTimelineBuildError,
} from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import { buildWhiteboardEpisodeWindows } from '@/lib/server/teaching-package/whiteboard-episode/timeline-windows';

function write(id: string, cue?: WhiteboardCue): WhiteboardOp {
  return { op: 'write', id, text: id, x: 100, y: 140, ...(cue ? { cue } : {}) };
}

function step(
  id: string,
  sentences: WhiteboardProgramStep['sentences'],
  ops: WhiteboardOp[],
): WhiteboardProgramStep {
  return { id, title: id, say: sentences.map(({ text }) => text).join(' '), sentences, ops };
}

function episode(...steps: WhiteboardProgramStep[]): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: { episodeId: 'example', title: 'Test episode', lang: 'ar-SA', steps },
  };
}

/** Fixture boundaries in decoded media time, fed through the AU03 segment-map entry. */
function timeMap(
  content: WhiteboardEpisodeContent,
  ...runs: Array<Array<[sentenceId: string, endMs: number]>>
): WhiteboardTimeMap {
  const maps = runs.map((run) => ({
    durationMs: run.at(-1)![1],
    segments: run.map(([sentenceId, endMs], index) => ({
      sentenceIds: [sentenceId],
      startMs: run[index - 1]?.[1] ?? 0,
      endMs,
    })),
  }));
  const map = episodeSentenceTimeMap(content, maps);
  if (!map) throw new Error('the test fixture must have complete sentence timing');
  return map;
}

describe('whiteboard episode op timeline', () => {
  it('times the added terms on their own words across sentences without redrawing the previous row', () => {
    const row = '=25c^2+40c+16';
    const text = 'نضيف أربعين وثلاثين';
    const content = episode(
      step(
        's',
        [
          { id: 'a', text: 'الأصل' },
          { id: 'b', text },
        ],
        [
          {
            op: 'equation',
            id: 'line',
            x: 200,
            y: 140,
            latex: row,
            cue: { sentenceId: 'a', text: 'الأصل' },
          },
          {
            op: 'transform',
            kind: 'representation',
            target: 'line',
            latex: row + '+40c',
            cue: { sentenceId: 'b', text: 'أربعين' },
          },
          {
            op: 'transform',
            kind: 'representation',
            target: 'line',
            latex: row + '+40c+32',
            cue: { sentenceId: 'b', text: 'وثلاثين' },
          },
        ],
      ),
    );
    const clock = timeMap(content, [
      ['a', 2300],
      ['b', 9200],
    ]);
    clock.runs[0]!.sentences[1]!.words = ['أربعين', 'وثلاثين'].map((word, i) => ({
      start: text.indexOf(word),
      end: text.indexOf(word) + word.length,
      startMs: 3000 + i * 2900,
      endMs: 3420 + i * 2900,
      source: 'provider' as const,
    }));
    const windows = () =>
      buildWhiteboardEpisodeWindows(content, clock)
        .timeline.entries.slice(1)
        .map((e) => [e.startMs, e.endMs]);
    expect(windows()).toEqual([
      [3000, 5900],
      [5900, 9200],
    ]);
    content.program.penGestures = true;
    content.program.guidedBoard = true;
    const first = windows();
    expect(first).toEqual([
      [3000, 3600],
      [5900, 6500],
    ]);
    expect(windows()).toEqual(first);
  });
  it('schedules Spotlight and Laser in the authored sentence in ink order', () => {
    const content = episode(
      step(
        'step',
        [{ id: 'spoken', text: 'نقرأ الشكل' }],
        [
          write('object'),
          { op: 'spotlight', target: 'object', cue: { sentenceId: 'spoken', text: 'نقرأ' } },
          { op: 'laser', target: 'object', cue: { sentenceId: 'spoken', text: 'الشكل' } },
          write('after'),
        ],
      ),
    );
    const timing = timeMap(content, [['spoken', 12000]]);
    const { timeline } = buildWhiteboardEpisodeTimeline(content, timing);
    expect(timeline.entries.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 3000],
      [3000, 12000],
      [6000, 8500],
      [9000, 12000],
    ]);

    const shortSentence = buildWhiteboardEpisodeTimeline(
      content,
      timeMap(content, [['spoken', 3000]]),
    );
    expect(shortSentence.timeline.entries[2]).toMatchObject({ startMs: 1500, endMs: 3000 });
  });

  it('lets the camera frame the first gesture after a hold within its own stroke', () => {
    const content = episode(
      step('before', [{ id: 'a', text: 'الرسم' }], [write('diagram')]),
      step(
        'after',
        [{ id: 'b', text: 'إذا لاحظنا الشكل' }],
        [
          {
            op: 'laser',
            target: 'diagram',
            part: { id: 'diagram' },
            cue: { sentenceId: 'b', text: 'إذا' },
          },
        ],
      ),
    );
    content.program.penGestures = true;
    const clock = timeMap(content, [['a', 2000]], [['b', 1200]]);
    const word = { start: 0, end: 3, startMs: 166, endMs: 400, source: 'provider' as const };
    clock.runs[1]!.sentences[0]!.words = [word];
    const sources = new WeakMap();
    const { timeline } = buildWhiteboardEpisodeWindows(content, clock, undefined, sources);
    expect(timeline.entries).toMatchObject([
      { startMs: 0, endMs: 2000 },
      { startMs: 350, endMs: 1200 },
    ]);
    expect(sources.has(timeline.entries[1]!)).toBe(false);
    expect(word.startMs).toBe(166);
    const short = timeMap(content, [['a', 2000]], [['b', 529]]);
    short.runs[1]!.sentences[0]!.words = [word];
    expect(() => buildWhiteboardEpisodeWindows(content, short)).toThrow(/frame and draw/);
  });

  it('reserves gesture time on each run clock without shortening ink across a hold', () => {
    const content = episode(
      step(
        'before',
        [{ id: 'a', text: 'نبدأ هنا' }],
        [
          write('first'),
          {
            op: 'laser',
            target: 'first',
            part: { id: 'first' },
            cue: { sentenceId: 'a', text: 'هنا' },
          },
          write('second'),
        ],
      ),
      step(
        'after',
        [{ id: 'b', text: 'والآن هنا' }],
        [
          write('third'),
          {
            op: 'laser',
            target: 'second',
            part: { id: 'second' },
            cue: { sentenceId: 'b', text: 'هنا' },
          },
        ],
      ),
    );
    content.program.penGestures = true;
    const clock = timeMap(content, [['a', 9000]], [['b', 2400]]);
    for (const [i, startMs] of [3000, 1200].entries()) {
      const start = content.program.steps[i]!.sentences[0]!.text.indexOf('هنا');
      clock.runs[i]!.sentences[0]!.words = [
        { start, end: start + 3, startMs, endMs: startMs + 300, source: 'provider' },
      ];
    }
    const { timeline } = buildWhiteboardEpisodeTimeline(content, clock);
    expect(timeline.entries).toMatchObject([
      { startMs: 0, endMs: 2650 },
      { startMs: 3000, endMs: 5500 },
      { startMs: 6000, endMs: 9000 },
      { startMs: 0, endMs: 1200 },
      { startMs: 1200, endMs: 2400 },
    ]);
  });

  it('distributes authored ops deterministically within the actual sentence and hold-bounded run clocks', () => {
    const content = episode(
      step(
        's',
        [
          { id: 'first', text: 'نبدأ هنا.' },
          { id: 'after-hold', text: 'ثم نكمل هنا.' },
        ],
        [write('a'), write('b'), write('c'), write('d')],
      ),
    );
    // The first sentence was synthesized as two parts. AU03 derives the one
    // sentence window from their actual joined offsets.
    const map = episodeSentenceTimeMap(content, [
      {
        durationMs: 999.5,
        segments: [
          { startMs: 0, endMs: 402.5, sentenceIds: ['first'] },
          { startMs: 402.5, endMs: 999.5, sentenceIds: ['first'] },
        ],
      },
      {
        durationMs: 226.25,
        segments: [{ startMs: 0, endMs: 226.25, sentenceIds: ['after-hold'] }],
      },
    ])!;
    const original = JSON.stringify({ content, map });
    const result = buildWhiteboardEpisodeTimeline(content, map);
    expect(buildWhiteboardEpisodeTimeline(content, map)).toEqual(result);
    expect(JSON.stringify({ content, map })).toBe(original);
    expect(result.timeline.entries).toEqual([
      { kind: 'op', stepId: 's', opIndex: 0, sentenceId: 'first', startMs: 0, endMs: 499.75 },
      { kind: 'op', stepId: 's', opIndex: 1, sentenceId: 'first', startMs: 499.75, endMs: 999.5 },
      { kind: 'op', stepId: 's', opIndex: 2, sentenceId: 'after-hold', startMs: 0, endMs: 113.125 },
      {
        kind: 'op',
        stepId: 's',
        opIndex: 3,
        sentenceId: 'after-hold',
        startMs: 113.125,
        endMs: 226.25,
      },
    ]);
    expect(whiteboardTimelineIssues(result.timeline, content, map)).toEqual([]);
  });

  it('anchors the second occurrence to verified Arabic word timing and interpolates surrounding ink', () => {
    const text = 'نربط فكرتين، ونربط النتيجة.';
    const content = episode(
      step(
        's',
        [{ id: 'spoken', text }],
        [
          write('before'),
          write('occurrence-two', { sentenceId: 'spoken', text: 'نربط', occurrence: 2 }),
          write('after'),
        ],
      ),
    );
    const map = timeMap(content, [['spoken', 900]]);
    const expected = buildWhiteboardEpisodeTimeline(content, map);
    const start = text.indexOf('ونربط');
    map.runs[0]!.sentences[0]!.words = [
      { start, end: start + 'ونربط'.length, startMs: 515.125, endMs: 677.25, source: 'alignment' },
    ];
    expect(
      buildWhiteboardEpisodeTimeline(content, map).timeline.entries.map((e) => e.startMs),
    ).toEqual([0, 515.125, 707.5625]);
    map.runs[0]!.sentences[0]!.words![0]!.source = 'approximate';
    expect(buildWhiteboardEpisodeTimeline(content, map)).toEqual(expected);
    expect(expected.timeline.entries.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 300],
      [300, 600],
      [600, 900],
    ]);
  });

  it.each([
    ['«المبرر»', 2538],
    ['المبرر:', 2538],
    ['المبرر+٤', 0],
    ['المبرر:كلمة', 0],
  ] as const)('matches only punctuation around a measured cue in %s', (token, expected) => {
    const text = 'نكتب الآن ' + token;
    const content = episode(
      step('s', [{ id: 'spoken', text }], [write('a', { sentenceId: 'spoken', text: 'المبرر' })]),
    );
    const map = timeMap(content, [['spoken', 4000]]);
    map.runs[0]!.sentences[0]!.words = [
      {
        start: text.indexOf(token),
        end: text.length,
        startMs: 2538,
        endMs: 3200,
        source: 'provider',
      },
    ];
    expect(buildWhiteboardEpisodeTimeline(content, map).timeline.entries[0]!.startMs).toBe(
      expected,
    );
  });

  it('refuses a cue on an earlier sentence after a later cue across a hold', () => {
    const content = episode(
      step(
        's',
        [
          { id: 'first', text: 'نبدأ هنا.' },
          { id: 'later', text: 'نكمل بعد المحاولة.' },
        ],
        [
          write('later', { sentenceId: 'later', text: 'نكمل' }),
          write('first', { sentenceId: 'first', text: 'نبدأ' }),
        ],
      ),
    );
    const map = timeMap(content, [['first', 700]], [['later', 400]]);
    expect(() => buildWhiteboardEpisodeTimeline(content, map)).toThrow(
      expect.objectContaining({
        stage: 'timeline',
        issues: [expect.objectContaining({ path: '/program/steps/0/ops/1/cue/sentenceId' })],
      }),
    );
  });

  it('keeps silent steps under the C2 upstream timing fallback', () => {
    const content = episode(step('silent', [], [write('board-mark')]));
    const result = buildWhiteboardEpisodeTimeline(content, timeMap(content));
    expect(result.timeline.entries).toEqual([]);
  });

  it('refuses a missing sentence window before building any op timings', () => {
    const content = episode(step('s', [{ id: 'spoken', text: 'نبدأ هنا.' }], [write('a')]));
    const map = timeMap(content, [['spoken', 600]]);
    map.runs = [];
    const build = () => buildWhiteboardEpisodeTimeline(content, map);
    expect(build).toThrow(WhiteboardTimelineBuildError);
    expect(build).toThrow(
      expect.objectContaining({
        stage: 'time-map',
        issues: [
          expect.objectContaining({ path: '/runs', message: 'missing sentence id "spoken"' }),
        ],
      }),
    );
  });
});

it('points at two objects on their own measured words and preserves the unaligned fallback', () => {
  const text = 'من الشجرة إلى العمود';
  const content = episode(
    step(
      's',
      [{ id: 'spoken', text }],
      [
        write('tree'),
        write('lamp'),
        { op: 'laser', target: 'tree', cue: { sentenceId: 'spoken', text: 'الشجرة' } },
        { op: 'laser', target: 'lamp', cue: { sentenceId: 'spoken', text: 'العمود' } },
      ],
    ),
  );
  const map = timeMap(content, [['spoken', 3500]]);
  const starts = () =>
    buildWhiteboardEpisodeTimeline(content, map).timeline.entries.map((e) => e.startMs);
  expect(starts()).toEqual([0, 875, 1750, 2625]);
  map.runs[0]!.sentences[0]!.words = ['الشجرة', 'العمود'].map((word, i) => ({
    start: text.indexOf(word),
    end: text.indexOf(word) + word.length,
    startMs: i ? 2650 : 520,
    endMs: i ? 3220 : 1000,
    source: 'provider' as const,
  }));
  expect(starts()).toEqual([0, 260, 520, 2650]);
});

it('keeps writing out of the thinking pause even without word anchors', () => {
  const content = episode(
    step('s', [{ id: 'spoken', text: 'وش تلاحظ؟' }], [write('a'), write('b')]),
  );
  const map = episodeSentenceTimeMap(content, [
    {
      durationMs: 3500,
      segments: [{ startMs: 0, endMs: 3500, speechEndMs: 2000, sentenceIds: ['spoken'] }],
    },
  ])!;
  expect(
    buildWhiteboardEpisodeTimeline(content, map).timeline.entries.map((e) => [e.startMs, e.endMs]),
  ).toEqual([
    [0, 1000],
    [1000, 2000],
  ]);
  map.runs[0]!.sentences[0]!.speechEndMs = 4000;
  expect(() => buildWhiteboardEpisodeTimeline(content, map)).toThrow();
});

it('shares word onset with a spotlight and keeps later anchors through a reversed cue', () => {
  const text = 'أول ثاني ثالث';
  const cue = (word: string) => ({ sentenceId: 'spoken', text: word });
  const content = episode(
    step(
      's',
      [{ id: 'spoken', text }],
      [
        write('a', cue('ثاني')),
        { op: 'spotlight', target: 'a', cue: cue('ثاني') },
        write('b', cue('أول')),
        write('c', cue('ثالث')),
      ],
    ),
  );
  const map = timeMap(content, [['spoken', 5000]]);
  map.runs[0]!.sentences[0]!.words = text.split(' ').map((word, i) => ({
    start: text.indexOf(word),
    end: text.indexOf(word) + word.length,
    startMs: 100 + 1000 * i,
    endMs: 500 + 1000 * i,
    source: 'provider' as const,
  }));
  const { entries } = buildWhiteboardEpisodeTimeline(content, map).timeline;
  expect(entries.map((e) => e.startMs)).toEqual([1100, 1100, 1600, 2100]);
  expect(entries.map((e) => e.endMs)).toEqual([1600, 5000, 2100, 2700]);
});

it.each(['word', 'sentence', 'uncued'])(
  'moves a rectangle and its two members together on %s timing without delaying other ink',
  (mode) => {
    const cue = mode === 'uncued' ? undefined : { sentenceId: 'move', text: 'نحرّك' };
    const move = (target: string): WhiteboardOp => ({
      op: 'transform',
      kind: 'geometric',
      target,
      dx: 200,
      dy: 50,
      cue,
    });
    const content = episode(
      step(
        'draw',
        [{ id: 'intro', text: 'هنا' }],
        [
          { op: 'rect', id: 'box', x: 40, y: 40, w: 500, h: 200, groupId: 'wbg_1' },
          { op: 'write', id: 'a', x: 100, y: 100, text: 'س', groupId: 'wbg_1' },
          { op: 'equation', id: 'b', x: 100, y: 160, latex: 'x=1', groupId: 'wbg_1' },
          { op: 'write', id: 'other', x: 900, y: 140, text: 'ن', groupId: 'wbg_2' },
        ],
      ),
      step(
        'shift',
        [{ id: 'move', text: 'نحرّك الآن' }],
        [move('box'), move('a'), move('b'), move('other'), write('next')],
      ),
    );
    const map = timeMap(content, [
      ['intro', 3000],
      ['move', 6000],
    ]);
    if (mode === 'word')
      map.runs[0]!.sentences[1]!.words = [
        { start: 0, end: 5, startMs: 3300, endMs: 3900, source: 'provider' },
      ];
    const times = () =>
      buildWhiteboardEpisodeTimeline(content, map)
        .timeline.entries.slice(4)
        .map(({ startMs, endMs }) => [startMs, endMs]);
    const actual = times();
    content.program.steps[1]!.ops.splice(1, 2);
    const [parent, other, next] = times();
    expect(actual).toEqual([parent, parent, parent, other, next]);
    expect(other![0]).toBeGreaterThan(parent![0]!);
    if (mode === 'word') expect(parent![0]).toBe(3300);
  },
);

it('serializes vertex labels on a shared first word without stretching them through the sentence', () => {
  const cue = { sentenceId: 'spoken', text: 'نرسم' };
  const content = episode(
    step(
      's',
      [{ id: 'spoken', text: 'نرسم مثلثاً' }],
      [write('A', cue), write('B', cue), write('C', cue)],
    ),
  );
  const map = timeMap(content, [['spoken', 6000]]);
  map.runs[0]!.sentences[0]!.words = [
    { start: 0, end: 4, startMs: 0, endMs: 550, source: 'provider' },
  ];
  const { entries } = buildWhiteboardEpisodeTimeline(content, map).timeline;
  expect(entries.map((e) => e.startMs)).toEqual([0, 160, 320]);
  expect(entries.every((e) => e.endMs > e.startMs)).toBe(true);
  expect(entries.at(-1)!.endMs).toBeLessThan(1000);
});

// W5 control. Same sentence duration and cue offsets as the late lone write,
// entirely synthetic words. No inference about the missing provider map.
it('estimates a late lone write on the same clock as a shared cue and prefers verified alignment', () => {
  const text =
    'نراجع الخطوة الأولى ونقارن بين القيمتين، وبعد ما نتأكد من الحساب هنكتب النتيجة على اللوحة';
  const cue = { sentenceId: 'spoken', text: 'النتيجة' };
  expect([text.indexOf(cue.text), text.length]).toEqual([71, 89]);
  const run = (ops: WhiteboardOp[], aligned: boolean) => {
    const content = episode(step('s', [{ id: 'spoken', text }], ops));
    const map = episodeSentenceTimeMap(content, [
      {
        durationMs: 9000,
        segments: [{ startMs: 0, endMs: 9000, speechEndMs: 6936, sentenceIds: ['spoken'] }],
      },
    ])!;
    if (aligned)
      map.runs[0]!.sentences[0]!.words = [
        { start: 71, end: 78, startMs: 5700, endMs: 6100, source: 'alignment' },
      ];
    const sources = new WeakMap<object, string>();
    const { timeline } = buildWhiteboardEpisodeWindows(content, map, undefined, sources);
    expect(sources.get(timeline.entries[0]!)).toBe(aligned ? 'alignment' : undefined);
    expect(timeline.entries.every((e) => e.endMs <= 6936)).toBe(true);
    return timeline.entries.map((e) => e.startMs);
  };
  const lone = write('mark', cue);
  const [estimated] = run([lone], false);
  expect(estimated).toBeCloseTo((6936 * 71) / 89);
  expect(run([lone], true)).toEqual([5700]);
  const shared = run([lone, { op: 'spotlight', target: 'mark', cue }], false);
  expect(shared[0]).toBe(estimated);
  expect(shared[1]).toBe(shared[0]);
});

it('keeps a late equation inside its speech window after a hold and leaves time for the stroke', () => {
  const text = 'نكتب المعطيات وبعد المقارنة نكتب';
  const content = episode(
    step(
      's',
      [
        { id: 'before', text: 'كم الناتج؟' },
        { id: 'intro', text: 'نراجع.' },
        { id: 'spoken', text },
      ],
      [
        write('lead', { sentenceId: 'before', text: 'كم' }),
        {
          op: 'equation',
          id: 'answer',
          x: 120,
          y: 200,
          latex: '2+2=4',
          cue: { sentenceId: 'spoken', text: 'نكتب', occurrence: 2 },
        },
      ],
    ),
  );
  const map = timeMap(
    content,
    [['before', 9000]],
    [
      ['intro', 500],
      ['spoken', 3000],
    ],
  );
  const timing = map.runs[1]!.sentences[1]!;
  timing.speechEndMs = 2500;
  const entries = () => buildWhiteboardEpisodeTimeline(content, map).timeline.entries;
  expect(entries().map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [0, 9000],
    [1900, 2500],
  ]);
  timing.speechEndMs = 950;
  expect(entries()[1]).toMatchObject({ startMs: 500, endMs: 950 });
});

it('keeps ambiguous, missing, first-word and partially timed lone cues at sentence start', () => {
  const text = '«نبدأ» هنا ثم نبدأ الحل';
  const cue = (word: string, occurrence?: number) => ({
    sentenceId: 'spoken',
    text: word,
    occurrence,
  });
  for (const anchor of [undefined, cue('نبدأ'), cue('نبدأ', 1)]) {
    const content = episode(step('s', [{ id: 'spoken', text }], [write('a', anchor)]));
    const map = timeMap(content, [['spoken', 4000]]);
    expect(buildWhiteboardEpisodeTimeline(content, map).timeline.entries[0]).toMatchObject({
      startMs: 0,
      endMs: 4000,
    });
  }
  const content = episode(step('s', [{ id: 'spoken', text }], [write('a', cue('الحل'))]));
  const map = timeMap(content, [['spoken', 4000]]);
  for (const anchor of [cue('نبدأ', 3), cue('غائب')]) {
    const invalid = episode(step('s', [{ id: 'spoken', text }], [write('a', anchor)]));
    expect(() => buildWhiteboardEpisodeTimeline(invalid, map)).toThrow(
      WhiteboardTimelineBuildError,
    );
  }
  map.runs[0]!.sentences[0]!.source = 'approximate';
  expect(buildWhiteboardEpisodeTimeline(content, map).timeline.entries[0]!.startMs).toBe(0);
  map.runs[0]!.sentences[0]!.source = 'segment';
  map.runs[0]!.sentences[0]!.words = [
    { start: 1, end: 5, startMs: 100, endMs: 400, source: 'provider' },
  ];
  expect(buildWhiteboardEpisodeTimeline(content, map).timeline.entries[0]!.startMs).toBe(0);
});

it.each(['underline', 'extension'])(
  'reserves time for a shared guided %s and mark without using the next cue',
  (first) => {
    const cue = { sentenceId: 'cue', text: 'هنا' };
    const underline = (id: string, math: string): WhiteboardOp => ({
      op: 'mark',
      id,
      style: 'underline',
      target: { id: 'eq', math },
      persistence: 'temporary',
      cue,
    });
    const content = episode(
      step(
        's',
        [
          { id: 'base', text: 'المعادلة' },
          { id: 'cue', text: 'هنا' },
          { id: 'next', text: 'التالي' },
        ],
        [
          {
            op: 'equation',
            id: 'eq',
            x: 150,
            y: 180,
            latex: 'x+2',
            cue: { sentenceId: 'base', text: 'المعادلة' },
          },
          first === 'underline'
            ? underline('first', 'x')
            : { op: 'transform', target: 'eq', kind: 'representation', latex: 'x+2=4', cue },
          underline('second', first === 'underline' ? '2' : '4'),
          write('next_line', { sentenceId: 'next', text: 'التالي' }),
        ],
      ),
    );
    content.program.guidedBoard = true;
    content.program.penGestures = true;
    const run = (end: number) =>
      buildWhiteboardEpisodeWindows(
        content,
        timeMap(content, [
          ['base', 2000],
          ['cue', end],
          ['next', 6000],
        ]),
      ).timeline.entries;
    const [, a, b, c] = run(3180);
    expect(a!.startMs).toBe(2000);
    expect(a!.endMs - a!.startMs).toBeGreaterThanOrEqual(180);
    expect(a!.endMs + 350).toBeLessThanOrEqual(b!.startMs);
    expect(b!.endMs - b!.startMs).toBeGreaterThanOrEqual(180);
    expect(b!.endMs).toBeLessThanOrEqual(3180);
    expect(c!.startMs).toBe(3180);
    expect(() => run(2500)).toThrow(/share this cue/);
  },
);

it('keeps a repeated writing and spotlight cue together even on sentence-only audio', () => {
  const cue = { sentenceId: 'spoken', text: 'نكتب' };
  const content = episode(
    step(
      's',
      [{ id: 'spoken', text: 'نكتب هنا' }],
      [write('a', cue), { op: 'spotlight', target: 'a', cue }],
    ),
  );
  const map = timeMap(content, [['spoken', 3000]]);
  expect(
    buildWhiteboardEpisodeTimeline(content, map).timeline.entries.map((e) => e.startMs),
  ).toEqual([0, 0]);
});

it('finishes a same-cue figure before framing its laser without moving the next cue or the audio', () => {
  const text = 'draw B now';
  const cue = (word: string) => ({ sentenceId: 'draw', text: word });
  const members = Array.from({ length: 11 }, (_, i) => 'p' + i);
  const paint = members.map((id) => write(id, cue('draw')));
  const content = episode(
    step(
      's',
      [{ id: 'draw', text }],
      [
        ...paint,
        { op: 'laser', target: 'figure', part: { id: 'figure', members }, cue: cue('B') },
        { op: 'refer', ids: members, cue: cue('now') },
      ],
    ),
  );
  content.program.penGestures = true;
  content.program.guidedBoard = true;
  const clock = timeMap(content, [['draw', 6500]]);
  const words = ['draw', 'B', 'now'].map((word, index) => ({
    start: text.indexOf(word),
    end: text.indexOf(word) + word.length,
    startMs: [0, 1234, 3803][index]!,
    endMs: [400, 1500, 4120][index]!,
    source: 'provider' as const,
  }));
  clock.runs[0]!.sentences[0]!.words = words;
  const sources = new WeakMap();
  const run = () =>
    buildWhiteboardEpisodeWindows(content, clock, undefined, sources).timeline.entries;
  const entries = run();
  const laser = entries[11]!;
  for (const ink of entries.slice(0, 11)) {
    expect(ink.endMs - ink.startMs).toBeGreaterThanOrEqual(180);
    expect(ink.endMs + 350).toBeLessThanOrEqual(laser.startMs);
  }
  expect(laser.endMs - laser.startMs).toBeGreaterThanOrEqual(180);
  expect(laser.endMs).toBeLessThanOrEqual(entries[12]!.startMs);
  expect(sources.has(laser)).toBe(false);
  expect(sources.get(entries[0]!)).toBe('provider');
  expect(entries[12]!.startMs).toBe(3803);
  expect(words[1]!.startMs).toBe(1234);
  expect(run()).toEqual(entries);
  words[2]!.startMs = 1700;
  expect(run).toThrow(/not visible/);
});
