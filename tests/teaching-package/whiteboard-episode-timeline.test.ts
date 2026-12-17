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
it('reproduces the late lone write and compares the shared estimate with verified alignment', () => {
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
    const { timeline } = buildWhiteboardEpisodeTimeline(content, map);
    expect(timeline.entries.every((e) => e.endMs <= 6936)).toBe(true);
    return timeline.entries.map((e) => e.startMs);
  };
  const lone = write('mark', cue);
  expect(run([lone], false)).toEqual([0]);
  expect(run([lone], true)).toEqual([5700]);
  // Exercise the existing positional estimate without changing the lone-cue fallback.
  const shared = run([lone, { op: 'spotlight', target: 'mark', cue }], false);
  expect(shared[0]).toBeCloseTo((6936 * 71) / 89);
  expect(shared[1]).toBe(shared[0]);
});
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
