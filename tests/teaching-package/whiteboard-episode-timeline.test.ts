import {
  whiteboardTimelineIssues,
  type WhiteboardCue,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardProgramStep,
  type WhiteboardTimeMap,
  type WhiteboardWordTiming,
} from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import {
  buildWhiteboardEpisodeTimeline,
  WHITEBOARD_TIMELINE_BUILD_INVALID,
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

function timestamp(
  start: number,
  text: string,
  startMs: number,
  endMs: number,
  source: WhiteboardWordTiming['source'] = 'alignment',
): WhiteboardWordTiming {
  return { start, end: start + text.length, startMs, endMs, source };
}

describe('whiteboard episode op timeline', () => {
  it('holds a measured spotlight through its sentence, caps the laser, and keeps unmeasured effects invisible', () => {
    const content = episode(
      step(
        'step',
        [{ id: 'spoken', text: 'نقرأ الشكل' }],
        [
          write('object'),
          { op: 'spotlight', target: 'object', cue: { sentenceId: 'spoken', text: 'نقرأ' } },
          { op: 'laser', target: 'object', cue: { sentenceId: 'spoken', text: 'الشكل' } },
        ],
      ),
    );
    const timing = timeMap(content, [['spoken', 6000]]);
    timing.runs[0]!.sentences[0]!.words = [
      timestamp(0, 'نقرأ', 500, 1200),
      timestamp(5, 'الشكل', 1400, 2000),
    ];
    const { timeline, unresolvedWordCues } = buildWhiteboardEpisodeTimeline(content, timing);
    expect(timeline.entries.slice(1).map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [500, 6000],
      [1400, 3900],
    ]);
    expect(unresolvedWordCues).toEqual([]);
    const unresolved = buildWhiteboardEpisodeTimeline(
      content,
      timeMap(content, [['spoken', 6000]]),
    );
    expect(
      unresolved.timeline.entries.slice(1).every(({ startMs, endMs }) => startMs === endMs),
    ).toBe(true);
    expect(unresolved.unresolvedWordCues.map(({ opIndex }) => opIndex)).toEqual([1, 2]);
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
    expect(result.unresolvedWordCues).toEqual([]);
    expect(whiteboardTimelineIssues(result.timeline, content, map)).toEqual([]);
  });

  it('uses the authored second whole-word occurrence including its attached Arabic conjunction', () => {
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
    map.runs[0]!.sentences[0]!.words = [
      timestamp(0, 'نربط', 26, 178),
      timestamp(text.indexOf('ونربط'), 'ونربط', 515.125, 677.25),
    ];
    const result = buildWhiteboardEpisodeTimeline(content, map);
    expect(result.timeline.entries.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 515.125],
      [515.125, 677.25],
      [677.25, 900],
    ]);
    expect(result.unresolvedWordCues).toEqual([]);
  });

  it('uses the first and last timestamps of a completely measured phrase with a separately timed clitic', () => {
    const text = 'الآن ونربط الناتج مباشرة.';
    const content = episode(
      step(
        's',
        [{ id: 'spoken', text }],
        [write('phrase', { sentenceId: 'spoken', text: 'نربط الناتج' })],
      ),
    );
    const map = timeMap(content, [['spoken', 1000]]);
    const start = text.indexOf('ونربط');
    map.runs[0]!.sentences[0]!.words = [
      timestamp(start, 'و', 100, 123),
      timestamp(start + 1, 'نربط', 123, 334),
      timestamp(text.indexOf('الناتج'), 'الناتج', 346, 613, 'provider'),
    ];
    const result = buildWhiteboardEpisodeTimeline(content, map);
    expect(result.timeline.entries[0]).toMatchObject({ startMs: 100, endMs: 613 });
    expect(result.unresolvedWordCues).toEqual([]);
  });

  it.each(['missing', 'approximate', 'segment', 'stem only', 'zero window'] as const)(
    'keeps sentence timing and marks %s word evidence as unresolved',
    (evidence) => {
      const text = 'ثم ونربط الناتج.';
      const content = episode(
        step(
          's',
          [{ id: 'spoken', text }],
          [write('before'), write('cue', { sentenceId: 'spoken', text: 'نربط' })],
        ),
      );
      const map = timeMap(content, [['spoken', 750]]);
      const start = text.indexOf('ونربط');
      const words: WhiteboardWordTiming[] =
        evidence === 'missing'
          ? []
          : evidence === 'approximate'
            ? [timestamp(start, 'ونربط', 99, 155, 'approximate')]
            : evidence === 'segment'
              ? [timestamp(start, 'ونربط', 0, 750, 'segment')]
              : evidence === 'stem only'
                ? [timestamp(start + 1, 'نربط', 99, 155)]
                : [timestamp(start, 'ونربط', 99, 99)];
      if (words.length) map.runs[0]!.sentences[0]!.words = words;

      const result = buildWhiteboardEpisodeTimeline(content, map);
      expect(result.timeline.entries[1]).toEqual({
        kind: 'op',
        stepId: 's',
        opIndex: 1,
        sentenceId: 'spoken',
        startMs: 375,
        endMs: 750,
      });
      expect(result.unresolvedWordCues).toEqual([
        {
          stepId: 's',
          opIndex: 1,
          sentenceId: 'spoken',
          reason: 'word_timing_unavailable',
          sentenceTimingSource: 'segment',
        },
      ]);
    },
  );

  it('places intervening untimed ops in the intersection of overlapping exact phrase windows', () => {
    const text = 'نرسم شكلًا ملونًا';
    const content = episode(
      step(
        's',
        [{ id: 'spoken', text }],
        [
          write('first', { sentenceId: 'spoken', text: 'نرسم شكلًا' }),
          write('intermediate'),
          write('second', { sentenceId: 'spoken', text: 'شكلًا ملونًا' }),
        ],
      ),
    );
    const map = timeMap(content, [['spoken', 800]]);
    map.runs[0]!.sentences[0]!.words = [
      timestamp(0, 'نرسم', 10, 140),
      timestamp(text.indexOf('شكلًا'), 'شكلًا', 155, 424),
      timestamp(text.indexOf('ملونًا'), 'ملونًا', 431, 712),
    ];

    const { timeline } = buildWhiteboardEpisodeTimeline(content, map);
    expect(timeline.entries.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [10, 424],
      [155, 424],
      [155, 712],
    ]);
    expect(whiteboardTimelineIssues(timeline, content, map)).toEqual([]);
  });

  it('refuses exact cue order that would require moving the measured times', () => {
    const text = 'نربط طرفين ونربط مثالًا.';
    const content = episode(
      step(
        's',
        [{ id: 'spoken', text }],
        [
          write('later', { sentenceId: 'spoken', text: 'نربط', occurrence: 2 }),
          write('earlier', { sentenceId: 'spoken', text: 'نربط' }),
        ],
      ),
    );
    const map = timeMap(content, [['spoken', 800]]);
    map.runs[0]!.sentences[0]!.words = [
      timestamp(0, 'نربط', 10, 140),
      timestamp(text.indexOf('ونربط'), 'ونربط', 431, 712),
    ];
    expect(() => buildWhiteboardEpisodeTimeline(content, map)).toThrow(
      expect.objectContaining({
        code: WHITEBOARD_TIMELINE_BUILD_INVALID,
        stage: 'timeline',
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: '/entries/1/startMs',
            message: expect.stringContaining('op order broken'),
          }),
        ]),
      }),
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
    expect(result.unresolvedWordCues).toEqual([]);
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
