import { describe, it, expect, expectTypeOf } from 'vitest';
import {
  WHITEBOARD_EPISODE_FORMAT_VERSION,
  whiteboardEpisodeIssues,
  type WhiteboardEpisodeContent,
  type WhiteboardProgramStep,
} from '../src/whiteboard-episode.js';
import {
  WHITEBOARD_TIMELINE_ENTRY_KINDS,
  WHITEBOARD_TIMELINE_FORMAT_VERSION,
  WHITEBOARD_TIME_MAP_FORMAT_VERSION,
  WHITEBOARD_TIMING_SOURCES,
  isWhiteboardSegmentMap,
  isWhiteboardTimeMap,
  isWhiteboardTimeline,
  whiteboardSegmentMapIssues,
  whiteboardTimeMapIssues,
  whiteboardTimelineIssues,
  type WhiteboardAudioRun,
  type WhiteboardOpTimelineEntry,
  type WhiteboardSegmentMap,
  type WhiteboardTimeMap,
  type WhiteboardTimeline,
  type WhiteboardTimelineEntry,
  type WhiteboardTimelineEntryKind,
  type WhiteboardTimingSource,
  type WhiteboardWordTiming,
} from '../src/whiteboard-timeline.js';

/**
 * WB-C03: the episode audio, time map and timeline contract (C2). The fixtures are named
 * after the open alternatives they represent (TC-04 A and B, PPD-04 a, b and c), so each
 * alternative is shown to be representable without the contract choosing one.
 */

type Loose = Record<string, unknown>;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function edit<T>(value: T, change: (copy: T) => void): T {
  const copy = clone(value);
  change(copy);
  return copy;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

// ---------------------------------------------------------------------------
// The episode (C1)
// ---------------------------------------------------------------------------

const S1 = 'نكتب المعادلة أولا.';
const S2 = 'ثم نرسم الشكل ونربط المعادلة بالجدول.';
const S3 = 'العاملين ثم العاملين.';

const STEP_1: WhiteboardProgramStep = {
  id: 'step-1',
  title: 'المعادلة والشكل',
  say: `${S1} ${S2}`,
  sentences: [
    { id: 's-1', text: S1 },
    { id: 's-2', text: S2 },
  ],
  ops: [
    {
      op: 'write',
      id: 'title',
      x: 60,
      y: 40,
      text: 'حل المعادلة',
      cue: { sentenceId: 's-1', text: 'المعادلة' },
    },
    { op: 'line', id: 'l1', x1: 60, y1: 140, x2: 1540, y2: 140 },
    {
      op: 'equation',
      id: 'eq1',
      x: 800,
      y: 500,
      latex: 'x^2 + 3x - 4 = 0',
      cue: { sentenceId: 's-2', text: 'المعادلة' },
    },
    {
      op: 'connector',
      id: 'c1',
      from: 'eq1',
      to: 'title',
      cue: { sentenceId: 's-2', text: 'نربط' },
    },
  ],
};

const STEP_2: WhiteboardProgramStep = {
  id: 'step-2',
  title: 'التحليل',
  say: S3,
  sentences: [{ id: 's-3', text: S3 }],
  ops: [
    {
      op: 'transform',
      target: 'eq1',
      kind: 'equivalence',
      latex: '(x+4)(x-1) = 0',
      cue: { sentenceId: 's-3', text: 'العاملين', occurrence: 2 },
    },
    { op: 'refer', ids: ['eq1'] },
  ],
};

/** A silent step: its op has no sentence window, so it keeps the upstream durations. */
const STEP_3: WhiteboardProgramStep = {
  id: 'step-3',
  title: 'مسح',
  say: '',
  sentences: [],
  ops: [{ op: 'erase', all: true }],
};

const CONTENT: WhiteboardEpisodeContent = {
  type: 'whiteboard-episode',
  formatVersion: WHITEBOARD_EPISODE_FORMAT_VERSION,
  program: {
    episodeId: 'episode-1',
    title: 'حل المعادلة التربيعية',
    lang: 'ar',
    steps: [STEP_1, STEP_2, STEP_3],
  },
};

/** Word units of `text` (words split by single spaces), with the given windows. */
function wordsOf(
  text: string,
  times: readonly (readonly [number, number, WhiteboardTimingSource])[],
): WhiteboardWordTiming[] {
  const words = text.split(' ');
  if (words.length !== times.length) throw new Error('one window per word');
  let at = 0;
  return words.map((word, index) => {
    const start = at;
    at += word.length + 1;
    const [startMs, endMs, source] = times[index];
    return { start, end: start + word.length, startMs, endMs, source };
  });
}

// ---------------------------------------------------------------------------
// Time maps, one per open alternative
// ---------------------------------------------------------------------------

/**
 * TC-04 B (one file per episode): one run, three provider segments. Sentence windows from
 * the measured segment boundaries (the measured fallback of PPD-04 c); no word timing.
 */
const ONE_RUN: WhiteboardTimeMap = {
  formatVersion: WHITEBOARD_TIME_MAP_FORMAT_VERSION,
  episodeId: 'episode-1',
  runs: [
    {
      durationMs: 9000,
      segments: [
        { startMs: 0, endMs: 2500, sentenceIds: ['s-1'] },
        { startMs: 2500, endMs: 6000, sentenceIds: ['s-2'] },
        { startMs: 6000, endMs: 9000, sentenceIds: ['s-3'] },
      ],
      sentences: [
        { sentenceId: 's-1', startMs: 0, endMs: 2500, source: 'segment' },
        { sentenceId: 's-2', startMs: 2500, endMs: 6000, source: 'segment' },
        { sentenceId: 's-3', startMs: 6000, endMs: 9000, source: 'segment' },
      ],
    },
  ],
};

/**
 * TC-04 A (an asset ends at a hold boundary, here between the steps): two runs, each on its
 * own clock. Run 0 timed by provider timestamps (PPD-04 a), run 1 by alignment (PPD-04 b),
 * both with words. Fractional measured durations.
 */
const TWO_RUNS: WhiteboardTimeMap = {
  formatVersion: WHITEBOARD_TIME_MAP_FORMAT_VERSION,
  episodeId: 'episode-1',
  runs: [
    {
      durationMs: 6000.5,
      segments: [
        { startMs: 0, endMs: 2500.25, sentenceIds: ['s-1'] },
        { startMs: 2500.25, endMs: 6000.5, sentenceIds: ['s-2'] },
      ],
      sentences: [
        {
          sentenceId: 's-1',
          startMs: 120,
          endMs: 2400,
          source: 'provider',
          words: wordsOf(S1, [
            [120, 700, 'provider'],
            [760, 1700, 'provider'],
            [1760, 2400, 'provider'],
          ]),
        },
        {
          sentenceId: 's-2',
          startMs: 2600,
          endMs: 5900,
          source: 'provider',
          words: wordsOf(S2, [
            [2600, 2900, 'provider'],
            [2950, 3400, 'provider'],
            [3450, 3900, 'provider'],
            [3950, 4500, 'provider'],
            [4550, 5200, 'provider'],
            [5250, 5900, 'provider'],
          ]),
        },
      ],
    },
    {
      durationMs: 3100,
      segments: [{ startMs: 0, endMs: 3100, sentenceIds: ['s-3'] }],
      sentences: [
        {
          sentenceId: 's-3',
          startMs: 80,
          endMs: 3000,
          source: 'alignment',
          words: wordsOf(S3, [
            [80, 1100, 'alignment'],
            [1150, 1500, 'alignment'],
            [1550, 3000, 'alignment'],
          ]),
        },
      ],
    },
  ],
};

/**
 * TC-04 A with the hold inside a step: run 0 ends after the first sentence of step 1, run 1
 * carries the rest. Word timing absent.
 */
const MID_STEP_RUNS: WhiteboardTimeMap = {
  formatVersion: WHITEBOARD_TIME_MAP_FORMAT_VERSION,
  episodeId: 'episode-1',
  runs: [
    {
      durationMs: 2600,
      segments: [{ startMs: 0, endMs: 2600, sentenceIds: ['s-1'] }],
      sentences: [{ sentenceId: 's-1', startMs: 120, endMs: 2400, source: 'provider' }],
    },
    {
      durationMs: 6500,
      segments: [
        { startMs: 0, endMs: 3600, sentenceIds: ['s-2'] },
        { startMs: 3600, endMs: 6500, sentenceIds: ['s-3'] },
      ],
      sentences: [
        { sentenceId: 's-2', startMs: 100, endMs: 3500, source: 'approximate' },
        { sentenceId: 's-3', startMs: 3700, endMs: 6400, source: 'alignment' },
      ],
    },
  ],
};

/**
 * PPD-04 c (hybrid): one run whose second sentence was cut between two segments (named by
 * both); provider timestamps came back for one segment only, so the cut sentence mixes
 * approximate and provider words, and its window is approximate.
 */
const HYBRID: WhiteboardTimeMap = {
  formatVersion: WHITEBOARD_TIME_MAP_FORMAT_VERSION,
  episodeId: 'episode-1',
  runs: [
    {
      durationMs: 9000,
      segments: [
        { startMs: 0, endMs: 4000, sentenceIds: ['s-1', 's-2'] },
        { startMs: 4000, endMs: 9000, sentenceIds: ['s-2', 's-3'] },
      ],
      sentences: [
        {
          sentenceId: 's-1',
          startMs: 100,
          endMs: 2400,
          source: 'provider',
          words: wordsOf(S1, [
            [100, 700, 'provider'],
            [750, 1700, 'provider'],
            [1750, 2400, 'provider'],
          ]),
        },
        {
          sentenceId: 's-2',
          startMs: 2500,
          endMs: 6000,
          source: 'approximate',
          words: wordsOf(S2, [
            [2500, 2900, 'approximate'],
            [2900, 3400, 'approximate'],
            [3400, 3950, 'approximate'],
            [4050, 4700, 'provider'],
            [4750, 5400, 'provider'],
            [5450, 6000, 'provider'],
          ]),
        },
        { sentenceId: 's-3', startMs: 6100, endMs: 8900, source: 'alignment' },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Timelines
// ---------------------------------------------------------------------------

function entry(
  stepId: string,
  opIndex: number,
  sentenceId: string,
  startMs: number,
  endMs: number,
): WhiteboardOpTimelineEntry {
  return { kind: 'op', stepId, opIndex, sentenceId, startMs, endMs };
}

/** On ONE_RUN. Entries 2 and 3 overlap, in order. The silent step's op has no entry. */
const TIMELINE: WhiteboardTimeline = {
  formatVersion: WHITEBOARD_TIMELINE_FORMAT_VERSION,
  episodeId: 'episode-1',
  entries: [
    entry('step-1', 0, 's-1', 300, 1400),
    entry('step-1', 1, 's-1', 1400, 2400),
    entry('step-1', 2, 's-2', 2600, 4000),
    entry('step-1', 3, 's-2', 3500, 5800),
    entry('step-2', 0, 's-3', 7000, 8000),
    // A camera target reference takes no time.
    entry('step-2', 1, 's-3', 8000, 8000),
  ],
};

/** On TWO_RUNS: step 2 plays on run 1, at media times smaller than step 1's on run 0. */
const TWO_RUN_TIMELINE: WhiteboardTimeline = {
  formatVersion: WHITEBOARD_TIMELINE_FORMAT_VERSION,
  episodeId: 'episode-1',
  entries: [
    entry('step-1', 0, 's-1', 760, 1700),
    entry('step-1', 1, 's-1', 1700, 2400),
    entry('step-1', 2, 's-2', 4550, 5200),
    entry('step-1', 3, 's-2', 4550, 5900),
    entry('step-2', 0, 's-3', 1550, 3000),
    entry('step-2', 1, 's-3', 3000, 3000),
  ],
};

/** On MID_STEP_RUNS: the uncued line of step 1 is placed in the step's second sentence. */
const MID_STEP_TIMELINE: WhiteboardTimeline = {
  formatVersion: WHITEBOARD_TIMELINE_FORMAT_VERSION,
  episodeId: 'episode-1',
  entries: [
    entry('step-1', 0, 's-1', 200, 1200),
    entry('step-1', 1, 's-2', 100, 600),
    entry('step-1', 2, 's-2', 600, 2000),
    entry('step-1', 3, 's-2', 2000, 3500),
    entry('step-2', 0, 's-3', 3700, 5000),
    entry('step-2', 1, 's-3', 5000, 5000),
  ],
};

const CONTENT_PROBLEM_TIME_MAP = {
  path: '',
  message: 'the episode content has problems; a time map is checked only against valid content',
};
const SOURCE_MESSAGE = 'source must be one of provider/alignment/segment/approximate';
const SEGMENT_BOUNDARY = 'a `segment` window starts and ends on segment boundaries';
const WORD_ORDER = 'a word starts after the previous word ends, in the text and in time';
const WORD_SPAN = 'a word spans integer `start` < `end` within its sentence text';
const REPEATS = (id: string) =>
  `sentence id ${JSON.stringify(id)} repeats; only a sentence cut between two neighbouring segments is named by both`;

describe('the fixtures', () => {
  it('rest on a valid board program (C1)', () => {
    expect(whiteboardEpisodeIssues(CONTENT)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The segment map
// ---------------------------------------------------------------------------

describe('whiteboardSegmentMapIssues', () => {
  it.each<[string, WhiteboardSegmentMap]>([
    [
      'one segment (one provider call)',
      { durationMs: 1000, segments: [{ startMs: 0, endMs: 1000, sentenceIds: ['a'] }] },
    ],
    ['the segments of a run (its other fields ignored)', TWO_RUNS.runs[0]],
    ['a sentence cut between two neighbouring segments', HYBRID.runs[0]],
    [
      'a sentence cut across three segments',
      {
        durationMs: 2600,
        segments: [
          { startMs: 0, endMs: 1000, sentenceIds: ['a'] },
          { startMs: 1000, endMs: 2000, sentenceIds: ['a'] },
          { startMs: 2000, endMs: 2600, sentenceIds: ['a', 'b'] },
        ],
      },
    ],
    [
      // 0.1 + 0.2 !== 0.3: contiguity compares stored numbers, it never adds them.
      'offsets whose float sum differs from the stored duration',
      {
        durationMs: 0.3,
        segments: [
          { startMs: 0, endMs: 0.1, sentenceIds: ['a'] },
          { startMs: 0.1, endMs: 0.3, sentenceIds: ['b'] },
        ],
      },
    ],
  ])('accepts %s', (_name, map) => {
    expect(whiteboardSegmentMapIssues(map)).toEqual([]);
    expect(isWhiteboardSegmentMap(map)).toBe(true);
  });

  const holes: unknown[] = new Array(2);
  holes[1] = { startMs: 0, endMs: 1000, sentenceIds: ['a'] };

  it.each<[string, unknown, { path: string; message: string }[]]>([
    ['a map that is not an object', [], [{ path: '', message: 'a segment map must be an object' }]],
    [
      'no measured duration',
      { durationMs: 0, segments: [{ startMs: 0, endMs: 1000, sentenceIds: ['a'] }] },
      [{ path: '/durationMs', message: 'expected a positive, finite `durationMs`' }],
    ],
    [
      'no segment',
      { durationMs: 1000, segments: [] },
      [{ path: '/segments', message: 'expected a non-empty array `segments`' }],
    ],
    [
      'a first segment that does not start at 0',
      { durationMs: 1000, segments: [{ startMs: 10, endMs: 1000, sentenceIds: ['a'] }] },
      [{ path: '/segments/0/startMs', message: 'the first segment starts at 0' }],
    ],
    [
      'a gap between segments',
      {
        durationMs: 1000,
        segments: [
          { startMs: 0, endMs: 500, sentenceIds: ['a'] },
          { startMs: 600, endMs: 1000, sentenceIds: ['b'] },
        ],
      },
      [
        {
          path: '/segments/1/startMs',
          message: 'a segment starts where the previous segment ends',
        },
      ],
    ],
    [
      'overlapping segments',
      {
        durationMs: 1000,
        segments: [
          { startMs: 0, endMs: 500, sentenceIds: ['a'] },
          { startMs: 400, endMs: 1000, sentenceIds: ['b'] },
        ],
      },
      [
        {
          path: '/segments/1/startMs',
          message: 'a segment starts where the previous segment ends',
        },
      ],
    ],
    [
      'offsets that do not reach the measured duration',
      { durationMs: 1000, segments: [{ startMs: 0, endMs: 900, sentenceIds: ['a'] }] },
      [{ path: '/segments/0/endMs', message: 'the last segment ends at `durationMs`' }],
    ],
    [
      'an empty segment',
      {
        durationMs: 1000,
        segments: [
          { startMs: 0, endMs: 0, sentenceIds: ['a'] },
          { startMs: 0, endMs: 1000, sentenceIds: ['b'] },
        ],
      },
      [{ path: '/segments/0/endMs', message: 'a segment ends after it starts' }],
    ],
    [
      'a negative start',
      { durationMs: 1000, segments: [{ startMs: -1, endMs: 1000, sentenceIds: ['a'] }] },
      [{ path: '/segments/0/startMs', message: 'expected a finite, non-negative `startMs`' }],
    ],
    [
      'an infinite end',
      { durationMs: 1000, segments: [{ startMs: 0, endMs: Infinity, sentenceIds: ['a'] }] },
      [{ path: '/segments/0/endMs', message: 'expected a finite, non-negative `endMs`' }],
    ],
    [
      'a segment that is not an object',
      { durationMs: 1000, segments: ['segment'] },
      [{ path: '/segments/0', message: 'segment must be an object' }],
    ],
    [
      'a hole in the segment list',
      { durationMs: 1000, segments: holes },
      [{ path: '/segments/0', message: 'segment must be an object' }],
    ],
    [
      'a segment that voices nothing',
      { durationMs: 1000, segments: [{ startMs: 0, endMs: 1000, sentenceIds: [] }] },
      [{ path: '/segments/0/sentenceIds', message: 'expected a non-empty array of sentence ids' }],
    ],
    [
      'an empty sentence id',
      { durationMs: 1000, segments: [{ startMs: 0, endMs: 1000, sentenceIds: [''] }] },
      [{ path: '/segments/0/sentenceIds/0', message: 'a sentence id is a non-empty string' }],
    ],
    [
      'a sentence named twice in one segment',
      { durationMs: 1000, segments: [{ startMs: 0, endMs: 1000, sentenceIds: ['a', 'a'] }] },
      [{ path: '/segments/0/sentenceIds/1', message: REPEATS('a') }],
    ],
    [
      'a sentence named by segments that are not neighbours',
      {
        durationMs: 1000,
        segments: [
          { startMs: 0, endMs: 500, sentenceIds: ['a'] },
          { startMs: 500, endMs: 800, sentenceIds: ['b'] },
          { startMs: 800, endMs: 1000, sentenceIds: ['a'] },
        ],
      },
      [{ path: '/segments/2/sentenceIds/0', message: REPEATS('a') }],
    ],
    [
      'a cut sentence that is not first in the next segment',
      {
        durationMs: 1000,
        segments: [
          { startMs: 0, endMs: 500, sentenceIds: ['a', 'b'] },
          { startMs: 500, endMs: 1000, sentenceIds: ['c', 'b'] },
        ],
      },
      [{ path: '/segments/1/sentenceIds/1', message: REPEATS('b') }],
    ],
  ])('refuses %s', (_name, map, expected) => {
    expect(whiteboardSegmentMapIssues(map)).toEqual(expected);
    expect(isWhiteboardSegmentMap(map)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The time map
// ---------------------------------------------------------------------------

describe('whiteboardTimeMapIssues — every open alternative is representable', () => {
  it.each<[string, WhiteboardTimeMap]>([
    ['TC-04 B: one run with several segments, measured segment windows, no words', ONE_RUN],
    ['TC-04 A: two runs; PPD-04 a provider words and PPD-04 b alignment words', TWO_RUNS],
    ['TC-04 A with the hold inside a step; word timing absent', MID_STEP_RUNS],
    ['PPD-04 c: a hybrid with a cut sentence and mixed per-word sources', HYBRID],
    [
      'an empty word list',
      edit(ONE_RUN, (map) => {
        map.runs[0].sentences[0].words = [];
      }),
    ],
  ])('accepts %s', (_name, map) => {
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([]);
    expect(isWhiteboardTimeMap(map, CONTENT)).toBe(true);
  });

  it('accepts no run for a program of silent steps', () => {
    const silent: WhiteboardEpisodeContent = {
      ...CONTENT,
      program: { ...CONTENT.program, steps: [STEP_3] },
    };
    const map = { ...ONE_RUN, runs: [] };
    expect(whiteboardTimeMapIssues(map, silent)).toEqual([]);
  });

  it('validates without changing its input, and round-trips through JSON', () => {
    const frozen = deepFreeze(clone(TWO_RUNS));
    expect(whiteboardTimeMapIssues(frozen, deepFreeze(clone(CONTENT)))).toEqual([]);
    expect(frozen).toEqual(TWO_RUNS);
    const back = JSON.parse(JSON.stringify(HYBRID)) as WhiteboardTimeMap;
    expect(back).toEqual(HYBRID);
    expect(whiteboardTimeMapIssues(back, CONTENT)).toEqual([]);
  });
});

describe('whiteboardTimeMapIssues — sentence ids', () => {
  it('refuses a missing sentence id', () => {
    const map = edit(ONE_RUN, (copy) => {
      copy.runs[0].durationMs = 6000;
      copy.runs[0].segments.pop();
      copy.runs[0].sentences.pop();
    });
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
      { path: '/runs', message: 'missing sentence id "s-3"' },
    ]);
  });

  it('refuses a sentence id repeated in another run', () => {
    const map = edit(TWO_RUNS, (copy) => {
      copy.runs[1].segments[0].sentenceIds = ['s-2', 's-3'];
      copy.runs[1].sentences.unshift({
        sentenceId: 's-2',
        startMs: 0,
        endMs: 50,
        source: 'approximate',
      });
    });
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
      { path: '/runs/1/sentences/0/sentenceId', message: 'repeated sentence id "s-2"' },
    ]);
  });

  it('refuses a sentence id repeated in its own run', () => {
    const map = edit(ONE_RUN, (copy) => {
      copy.runs[0].sentences[1].sentenceId = 's-1';
    });
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
      { path: '/runs/0/sentences/1/sentenceId', message: 'repeated sentence id "s-1"' },
      {
        path: '/runs/0/sentences/1',
        message: 'a sentence window lies within the segments that voice it',
      },
      {
        path: '/runs/0/segments',
        message: 'the segments voice exactly the sentences of their run, in order',
      },
      { path: '/runs', message: 'missing sentence id "s-2"' },
    ]);
  });

  it.each(['s-9', 'constructor', '__proto__', 'toString'])(
    'refuses the unknown sentence id %s',
    (id) => {
      const map = edit(ONE_RUN, (copy) => {
        copy.runs[0].segments[2].sentenceIds = [id];
        copy.runs[0].sentences[2].sentenceId = id;
      });
      expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
        {
          path: '/runs/0/sentences/2/sentenceId',
          message: `unknown sentence id ${JSON.stringify(id)}`,
        },
        { path: '/runs', message: 'missing sentence id "s-3"' },
      ]);
    },
  );

  it('refuses an empty sentence id', () => {
    const map = edit(TWO_RUNS, (copy) => {
      copy.runs[1].sentences[0].sentenceId = '';
    });
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
      { path: '/runs/1/sentences/0/sentenceId', message: 'expected non-empty string `sentenceId`' },
      { path: '/runs', message: 'missing sentence id "s-3"' },
    ]);
  });

  it('refuses sentences out of the narration order', () => {
    const map = edit(ONE_RUN, (copy) => {
      copy.runs[0].segments[0].sentenceIds = ['s-2'];
      copy.runs[0].segments[1].sentenceIds = ['s-1'];
      copy.runs[0].sentences[0].sentenceId = 's-2';
      copy.runs[0].sentences[1].sentenceId = 's-1';
    });
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
      {
        path: '/runs/0/sentences/0/sentenceId',
        message: 'sentence out of narration order: expected "s-1"',
      },
    ]);
  });

  it('refuses a run with no sentence, reporting every sentence it leaves out', () => {
    const map = edit(ONE_RUN, (copy) => {
      copy.runs[0].sentences = [];
    });
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual([
      { path: '/runs/0/sentences', message: 'a run voices a non-empty array `sentences`' },
      { path: '/runs', message: 'missing sentence id "s-1"' },
      { path: '/runs', message: 'missing sentence id "s-2"' },
      { path: '/runs', message: 'missing sentence id "s-3"' },
    ]);
  });
});

describe('whiteboardTimeMapIssues — envelope, runs and windows', () => {
  it.each<[string, unknown, unknown, { path: string; message: string }[]]>([
    [
      'content with problems',
      ONE_RUN,
      { ...CONTENT, formatVersion: 2 },
      [CONTENT_PROBLEM_TIME_MAP],
    ],
    ['content that is not an episode', ONE_RUN, null, [CONTENT_PROBLEM_TIME_MAP]],
    [
      'a time map that is not an object',
      'map',
      CONTENT,
      [{ path: '', message: 'a time map must be an object' }],
    ],
    [
      'a newer format',
      { ...ONE_RUN, formatVersion: 2 },
      CONTENT,
      [
        {
          path: '/formatVersion',
          message: 'unsupported time map format: expected `formatVersion` 1',
        },
      ],
    ],
    [
      'the time map of another episode',
      { ...ONE_RUN, episodeId: 'episode-2' },
      CONTENT,
      [{ path: '/episodeId', message: 'expected the program\'s episode id "episode-1"' }],
    ],
    [
      'runs that are not a list',
      { ...ONE_RUN, runs: {} },
      CONTENT,
      [{ path: '/runs', message: 'expected array `runs`' }],
    ],
    [
      'a run that is not an object',
      { ...ONE_RUN, runs: ['run'] },
      CONTENT,
      [
        { path: '/runs/0', message: 'run must be an object' },
        { path: '/runs', message: 'missing sentence id "s-1"' },
        { path: '/runs', message: 'missing sentence id "s-2"' },
        { path: '/runs', message: 'missing sentence id "s-3"' },
      ],
    ],
    [
      'a sentence window that does not end after it starts',
      edit(TWO_RUNS, (copy) => {
        copy.runs[0].sentences[0].endMs = 120;
      }),
      CONTENT,
      [{ path: '/runs/0/sentences/0/endMs', message: 'a sentence window ends after it starts' }],
    ],
    [
      'a sentence window past the end of its run',
      edit(TWO_RUNS, (copy) => {
        copy.runs[1].sentences[0].endMs = 3200;
      }),
      CONTENT,
      [
        {
          path: '/runs/1/sentences/0/endMs',
          message: 'a sentence window ends within its run (`durationMs`)',
        },
      ],
    ],
    [
      'overlapping sentence windows',
      edit(HYBRID, (copy) => {
        copy.runs[0].sentences[1].startMs = 2300;
      }),
      CONTENT,
      [
        {
          path: '/runs/0/sentences/1/startMs',
          message: 'a sentence window starts after the previous sentence of its run ends',
        },
      ],
    ],
    [
      'a sentence window outside the segments that voice it',
      edit(TWO_RUNS, (copy) => {
        copy.runs[0].sentences[0].endMs = 2600;
      }),
      CONTENT,
      [
        {
          path: '/runs/0/sentences/0',
          message: 'a sentence window lies within the segments that voice it',
        },
      ],
    ],
    [
      'a `segment` sentence window off the segment boundaries',
      edit(ONE_RUN, (copy) => {
        copy.runs[0].sentences[0].startMs = 100;
      }),
      CONTENT,
      [{ path: '/runs/0/sentences/0/source', message: SEGMENT_BOUNDARY }],
    ],
    [
      'an unknown timing source',
      edit(TWO_RUNS, (copy) => {
        (copy.runs[1].sentences[0] as unknown as Loose).source = 'captions';
      }),
      CONTENT,
      [{ path: '/runs/1/sentences/0/source', message: SOURCE_MESSAGE }],
    ],
    [
      'segments that voice a sentence of another run',
      edit(TWO_RUNS, (copy) => {
        copy.runs[0].segments[1].sentenceIds = ['s-2', 's-3'];
      }),
      CONTENT,
      [
        {
          path: '/runs/0/segments',
          message: 'the segments voice exactly the sentences of their run, in order',
        },
      ],
    ],
    [
      'segment offsets that do not reach the run duration',
      edit(TWO_RUNS, (copy) => {
        copy.runs[0].durationMs = 7000;
      }),
      CONTENT,
      [{ path: '/runs/0/segments/1/endMs', message: 'the last segment ends at `durationMs`' }],
    ],
    [
      'a sentence timing that is not an object',
      edit(TWO_RUNS, (copy) => {
        (copy.runs[1] as unknown as Loose).sentences = ['s-3'];
      }),
      CONTENT,
      [
        { path: '/runs/1/sentences/0', message: 'sentence timing must be an object' },
        { path: '/runs', message: 'missing sentence id "s-3"' },
      ],
    ],
  ])('refuses %s', (_name, map, content, expected) => {
    expect(whiteboardTimeMapIssues(map, content)).toEqual(expected);
    expect(isWhiteboardTimeMap(map, content)).toBe(false);
  });
});

describe('whiteboardTimeMapIssues — words', () => {
  const withWord = (change: (words: Loose[]) => void, sentence = 0, run = 0): WhiteboardTimeMap =>
    edit(TWO_RUNS, (copy) => {
      change(copy.runs[run].sentences[sentence].words as unknown as Loose[]);
    });

  it.each<[string, WhiteboardTimeMap, { path: string; message: string }[]]>([
    [
      'a word before its sentence window',
      withWord((words) => {
        words[0].startMs = 100;
      }),
      [{ path: '/runs/0/sentences/0/words/0', message: 'a word lies inside its sentence window' }],
    ],
    [
      'a word after its sentence window',
      withWord(
        (words) => {
          words[2].endMs = 3050;
        },
        0,
        1,
      ),
      [{ path: '/runs/1/sentences/0/words/2', message: 'a word lies inside its sentence window' }],
    ],
    [
      'words that overlap in time',
      withWord((words) => {
        words[1].startMs = 650;
      }),
      [{ path: '/runs/0/sentences/0/words/1', message: WORD_ORDER }],
    ],
    [
      'words that overlap in the text',
      withWord((words) => {
        words[1].start = 2;
      }),
      [{ path: '/runs/0/sentences/0/words/1', message: WORD_ORDER }],
    ],
    [
      'a word past the end of its sentence text',
      withWord(
        (words) => {
          words[2].end = S3.length + 1;
        },
        0,
        1,
      ),
      [{ path: '/runs/1/sentences/0/words/2', message: WORD_SPAN }],
    ],
    [
      'a word at a fractional text offset',
      withWord((words) => {
        words[0].start = 0.5;
      }),
      [{ path: '/runs/0/sentences/0/words/0', message: WORD_SPAN }],
    ],
    [
      'an empty word span',
      withWord((words) => {
        words[0].end = words[0].start;
      }),
      [{ path: '/runs/0/sentences/0/words/0', message: WORD_SPAN }],
    ],
    [
      'a word that ends before it starts',
      withWord((words) => {
        words[0].endMs = 110;
      }),
      [
        {
          path: '/runs/0/sentences/0/words/0',
          message: 'a word needs finite `startMs` <= `endMs`',
        },
      ],
    ],
    [
      'a word with an unknown source',
      withWord((words) => {
        words[0].source = 'guess';
      }),
      [{ path: '/runs/0/sentences/0/words/0/source', message: SOURCE_MESSAGE }],
    ],
    [
      'a word with no source',
      withWord((words) => {
        delete words[0].source;
      }),
      [{ path: '/runs/0/sentences/0/words/0/source', message: SOURCE_MESSAGE }],
    ],
    [
      'a `segment` word off the segment boundaries',
      withWord((words) => {
        words[0].source = 'segment';
      }),
      [{ path: '/runs/0/sentences/0/words/0/source', message: SEGMENT_BOUNDARY }],
    ],
    [
      'a word that is not an object',
      withWord((words) => {
        (words as unknown[])[0] = 'نكتب';
      }),
      [{ path: '/runs/0/sentences/0/words/0', message: 'word must be an object' }],
    ],
    [
      'words that are not a list',
      edit(TWO_RUNS, (copy) => {
        (copy.runs[0].sentences[0] as unknown as Loose).words = 'نكتب المعادلة';
      }),
      [{ path: '/runs/0/sentences/0/words', message: '`words` must be an array when present' }],
    ],
  ])('refuses %s', (_name, map, expected) => {
    expect(whiteboardTimeMapIssues(map, CONTENT)).toEqual(expected);
  });

  it('maps a word to its authored text by UTF-16 offsets', () => {
    const word = TWO_RUNS.runs[0].sentences[0].words![1];
    expect(S1.slice(word.start, word.end)).toBe('المعادلة');
  });
});

// ---------------------------------------------------------------------------
// The timeline
// ---------------------------------------------------------------------------

function withEntries(change: (entries: Loose[]) => void, base = TIMELINE): WhiteboardTimeline {
  return edit(base, (copy) => {
    change(copy.entries as unknown as Loose[]);
  });
}

describe('whiteboardTimelineIssues — accepted', () => {
  it.each<[string, WhiteboardTimeline, WhiteboardTimeMap]>([
    ['op entries on one run, two of them overlapping in order (TC-04 B)', TIMELINE, ONE_RUN],
    ['a later step on a later run at smaller media times (TC-04 A)', TWO_RUN_TIMELINE, TWO_RUNS],
    [
      'one step played across a hold (TC-04 A, hold inside a step)',
      MID_STEP_TIMELINE,
      MID_STEP_RUNS,
    ],
    ['no entry: every op keeps the upstream durations', { ...TIMELINE, entries: [] }, ONE_RUN],
    [
      'entries for some ops only',
      withEntries((entries) => {
        entries.splice(1, 2);
      }),
      ONE_RUN,
    ],
    [
      'entries in any array order',
      withEntries((entries) => {
        entries.reverse();
      }),
      ONE_RUN,
    ],
    [
      'two ops that start and end together',
      withEntries((entries) => {
        entries[1].startMs = 300;
        entries[1].endMs = 1400;
      }),
      ONE_RUN,
    ],
  ])('accepts %s', (_name, timeline, timeMap) => {
    expect(whiteboardTimelineIssues(timeline, CONTENT, timeMap)).toEqual([]);
    expect(isWhiteboardTimeline(timeline, CONTENT, timeMap)).toBe(true);
  });

  it('validates without changing its inputs, and round-trips through JSON', () => {
    const frozen = deepFreeze(clone(TIMELINE));
    expect(
      whiteboardTimelineIssues(frozen, deepFreeze(clone(CONTENT)), deepFreeze(clone(ONE_RUN))),
    ).toEqual([]);
    expect(frozen).toEqual(TIMELINE);
    const back = JSON.parse(JSON.stringify(TWO_RUN_TIMELINE)) as WhiteboardTimeline;
    expect(back).toEqual(TWO_RUN_TIMELINE);
    expect(whiteboardTimelineIssues(back, CONTENT, TWO_RUNS)).toEqual([]);
  });
});

describe('whiteboardTimelineIssues — refusals', () => {
  it.each<[string, unknown, unknown, unknown, { path: string; message: string }[]]>([
    [
      'content with problems',
      TIMELINE,
      { ...CONTENT, type: 'slide' },
      ONE_RUN,
      [
        {
          path: '',
          message:
            'the episode content has problems; a timeline is checked only against valid content',
        },
      ],
    ],
    [
      'a time map with problems',
      TIMELINE,
      CONTENT,
      { ...ONE_RUN, formatVersion: 2 },
      [
        {
          path: '',
          message: 'the time map has problems; a timeline is checked only against a valid time map',
        },
      ],
    ],
    [
      'a timeline that is not an object',
      [TIMELINE],
      CONTENT,
      ONE_RUN,
      [{ path: '', message: 'a timeline must be an object' }],
    ],
    [
      'a newer format',
      { ...TIMELINE, formatVersion: 2 },
      CONTENT,
      ONE_RUN,
      [
        {
          path: '/formatVersion',
          message: 'unsupported timeline format: expected `formatVersion` 1',
        },
      ],
    ],
    [
      'the timeline of another episode',
      { ...TIMELINE, episodeId: 'episode-2' },
      CONTENT,
      ONE_RUN,
      [{ path: '/episodeId', message: 'expected the program\'s episode id "episode-1"' }],
    ],
    [
      'entries that are not a list',
      { ...TIMELINE, entries: null },
      CONTENT,
      ONE_RUN,
      [{ path: '/entries', message: 'expected array `entries`' }],
    ],
  ])('refuses %s', (_name, timeline, content, timeMap, expected) => {
    expect(whiteboardTimelineIssues(timeline, content, timeMap)).toEqual(expected);
    expect(isWhiteboardTimeline(timeline, content, timeMap)).toBe(false);
  });

  it.each<[string, WhiteboardTimeline, { path: string; message: string }[], WhiteboardTimeMap?]>([
    [
      'an entry that is not an object',
      withEntries((entries) => {
        (entries as unknown[])[0] = 'op';
      }),
      [{ path: '/entries/0', message: 'timeline entry must be an object' }],
    ],
    [
      'an entry kind the contract does not define yet',
      withEntries((entries) => {
        entries[0].kind = 'pause';
      }),
      [{ path: '/entries/0/kind', message: 'unknown timeline entry kind "pause"' }],
    ],
    [
      'an entry with no kind',
      withEntries((entries) => {
        delete entries[0].kind;
      }),
      [{ path: '/entries/0/kind', message: 'unknown timeline entry kind undefined' }],
    ],
    // Unknown ids.
    [
      'an unknown step id',
      withEntries((entries) => {
        entries[0].stepId = 'step-9';
      }),
      [{ path: '/entries/0/stepId', message: 'unknown step id "step-9"' }],
    ],
    [
      'an inherited name as a step id',
      withEntries((entries) => {
        entries[0].stepId = '__proto__';
      }),
      [{ path: '/entries/0/stepId', message: 'unknown step id "__proto__"' }],
    ],
    [
      'an empty step id',
      withEntries((entries) => {
        entries[0].stepId = '';
      }),
      [{ path: '/entries/0/stepId', message: 'expected non-empty string `stepId`' }],
    ],
    [
      'an op index past the end of its step',
      withEntries((entries) => {
        entries[1].opIndex = 4;
      }),
      [{ path: '/entries/1/opIndex', message: 'unknown op: step "step-1" has 4 ops' }],
    ],
    [
      'a fractional op index',
      withEntries((entries) => {
        entries[1].opIndex = 1.5;
      }),
      [{ path: '/entries/1/opIndex', message: 'expected a non-negative integer `opIndex`' }],
    ],
    [
      'an unknown sentence id',
      withEntries((entries) => {
        entries[1].sentenceId = 's-9';
      }),
      [{ path: '/entries/1/sentenceId', message: 'unknown sentence id "s-9"' }],
    ],
    [
      'an inherited name as a sentence id',
      withEntries((entries) => {
        entries[1].sentenceId = 'constructor';
      }),
      [{ path: '/entries/1/sentenceId', message: 'unknown sentence id "constructor"' }],
    ],
    // Sentence membership.
    [
      'an op placed in a sentence of another step',
      withEntries((entries) => {
        entries[5].sentenceId = 's-2';
        entries[5].startMs = 5000;
        entries[5].endMs = 5000;
      }),
      [{ path: '/entries/5/sentenceId', message: 'an op is placed in a sentence of its own step' }],
    ],
    [
      'an op of a silent step placed in a sentence',
      withEntries((entries) => {
        entries.push({ ...entry('step-3', 0, 's-3', 8500, 8600) });
      }),
      [{ path: '/entries/6/sentenceId', message: 'an op is placed in a sentence of its own step' }],
    ],
    [
      'a cued op placed outside its cue sentence',
      withEntries((entries) => {
        entries[2].sentenceId = 's-1';
        entries[2].startMs = 1000;
        entries[2].endMs = 2000;
      }),
      [
        {
          path: '/entries/2/sentenceId',
          message: "an op with a cue is placed in its cue's sentence",
        },
      ],
    ],
    // Sentence windows.
    [
      'an entry that ends after its sentence window',
      withEntries((entries) => {
        entries[1].endMs = 2600;
      }),
      [{ path: '/entries/1', message: 'a timeline entry lies inside its sentence window' }],
    ],
    [
      'an entry that starts before its sentence window',
      withEntries((entries) => {
        entries[4].startMs = 5900;
      }),
      [{ path: '/entries/4', message: 'a timeline entry lies inside its sentence window' }],
    ],
    [
      'an entry in the window of another run (TC-04 A)',
      withEntries((entries) => {
        entries[4].startMs = 4000;
        entries[4].endMs = 4100;
      }, TWO_RUN_TIMELINE),
      [{ path: '/entries/4', message: 'a timeline entry lies inside its sentence window' }],
      TWO_RUNS,
    ],
    [
      'an entry that ends before it starts',
      withEntries((entries) => {
        entries[1].startMs = 2000;
        entries[1].endMs = 1500;
      }),
      [{ path: '/entries/1/endMs', message: 'an entry does not end before it starts' }],
    ],
    [
      'a negative start',
      withEntries((entries) => {
        entries[0].startMs = -5;
      }),
      [{ path: '/entries/0/startMs', message: 'expected a finite, non-negative `startMs`' }],
    ],
    [
      'a missing end',
      withEntries((entries) => {
        delete entries[0].endMs;
      }),
      [{ path: '/entries/0/endMs', message: 'expected a finite, non-negative `endMs`' }],
    ],
    // One entry per op.
    [
      'two entries for one op',
      withEntries((entries) => {
        entries.push({ ...entries[1] });
      }),
      [{ path: '/entries/6/opIndex', message: 'repeated entry for one op' }],
    ],
    // Op order.
    [
      'a later op that starts before an earlier one',
      withEntries((entries) => {
        entries[1].startMs = 200;
      }),
      [
        {
          path: '/entries/1/startMs',
          message: 'op order broken: this op starts before the op authored before it',
        },
      ],
    ],
    [
      'a later op that finishes before an earlier one',
      withEntries((entries) => {
        entries[3].endMs = 3900;
      }),
      [
        {
          path: '/entries/3/endMs',
          message: 'op order broken: this op ends before the op authored before it ends',
        },
      ],
    ],
    [
      'a later op that starts and finishes inside an earlier one',
      withEntries((entries) => {
        entries[1].startMs = 200;
        entries[1].endMs = 1000;
      }),
      [
        {
          path: '/entries/1/startMs',
          message: 'op order broken: this op starts before the op authored before it',
        },
        {
          path: '/entries/1/endMs',
          message: 'op order broken: this op ends before the op authored before it ends',
        },
      ],
    ],
    [
      'a broken op order, judged in authored order whatever the array order',
      withEntries((entries) => {
        entries[1].startMs = 200;
        entries.reverse();
      }),
      [
        {
          path: '/entries/4/startMs',
          message: 'op order broken: this op starts before the op authored before it',
        },
      ],
    ],
  ])('refuses %s', (_name, timeline, expected, timeMap = ONE_RUN) => {
    expect(whiteboardTimelineIssues(timeline, CONTENT, timeMap)).toEqual(expected);
    expect(isWhiteboardTimeline(timeline, CONTENT, timeMap)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Hostile input, and the type surface
// ---------------------------------------------------------------------------

describe('hostile input', () => {
  const values: unknown[] = [
    undefined,
    null,
    0,
    'x',
    Symbol('x'),
    BigInt(1),
    [],
    Object.create(null),
    { runs: [{ segments: [{ startMs: BigInt(1), sentenceIds: [Symbol('s')] }], sentences: [{}] }] },
    { runs: [Object.create(null)], entries: [Object.create(null)] },
    { ...ONE_RUN, runs: [{ ...ONE_RUN.runs[0], sentences: [{ sentenceId: Symbol('s') }] }] },
    { ...TIMELINE, entries: [{ kind: Symbol('op') }, { kind: 'op', stepId: BigInt(2) }] },
  ];

  it.each(values.map((value, index) => [index, value] as const))(
    'never throws on value %s, and refuses it',
    (_index, value) => {
      expect(() => whiteboardSegmentMapIssues(value)).not.toThrow();
      expect(() => whiteboardTimeMapIssues(value, CONTENT)).not.toThrow();
      expect(() => whiteboardTimeMapIssues(ONE_RUN, value)).not.toThrow();
      expect(() => whiteboardTimelineIssues(value, CONTENT, ONE_RUN)).not.toThrow();
      expect(() => whiteboardTimelineIssues(TIMELINE, CONTENT, value)).not.toThrow();
      expect(whiteboardSegmentMapIssues(value)).not.toEqual([]);
      expect(whiteboardTimeMapIssues(value, CONTENT)).not.toEqual([]);
      expect(whiteboardTimelineIssues(value, CONTENT, ONE_RUN)).not.toEqual([]);
      expect(whiteboardTimelineIssues(TIMELINE, CONTENT, value)).not.toEqual([]);
    },
  );
});

describe('the type surface', () => {
  it('exports the vocabularies and the format versions', () => {
    expect(WHITEBOARD_TIME_MAP_FORMAT_VERSION).toBe(1);
    expect(WHITEBOARD_TIMELINE_FORMAT_VERSION).toBe(1);
    expect([...WHITEBOARD_TIMING_SOURCES]).toEqual([
      'provider',
      'alignment',
      'segment',
      'approximate',
    ]);
    expect([...WHITEBOARD_TIMELINE_ENTRY_KINDS]).toEqual(['op']);
  });

  it('types the shapes', () => {
    expectTypeOf<WhiteboardTimingSource>().toEqualTypeOf<
      'provider' | 'alignment' | 'segment' | 'approximate'
    >();
    expectTypeOf<WhiteboardTimelineEntryKind>().toEqualTypeOf<'op'>();
    expectTypeOf<WhiteboardTimelineEntry>().toEqualTypeOf<WhiteboardOpTimelineEntry>();
    expectTypeOf<WhiteboardTimeMap['formatVersion']>().toEqualTypeOf<1>();
    expectTypeOf<WhiteboardTimeline['formatVersion']>().toEqualTypeOf<1>();
    // A run is a segment map with its sentences.
    const run: WhiteboardAudioRun = TWO_RUNS.runs[0];
    const map: WhiteboardSegmentMap = run;
    expect(whiteboardSegmentMapIssues(map)).toEqual([]);
  });
});
