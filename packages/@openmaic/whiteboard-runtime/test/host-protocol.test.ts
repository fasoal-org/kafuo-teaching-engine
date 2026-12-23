/**
 * WB-C05 (C3): the bridge message catalogue. Every message is checked field by field, as the
 * interactive host checks its picker messages, and rebuilt from its known fields; an unknown
 * kind, a kind of the other direction and a malformed field are all dropped.
 */
import { describe, expect, it } from 'vitest';

import {
  WHITEBOARD_BRIDGE_CHANNEL,
  WHITEBOARD_BRIDGE_ID_MAX,
  WHITEBOARD_BRIDGE_JSON_MAX_ARRAY,
  WHITEBOARD_BRIDGE_JSON_MAX_DEPTH,
  WHITEBOARD_BRIDGE_JSON_MAX_KEYS,
  WHITEBOARD_BRIDGE_JSON_MAX_NODES,
  WHITEBOARD_BRIDGE_JSON_STRING_MAX,
  WHITEBOARD_BRIDGE_MAX_BOXES,
  WHITEBOARD_BRIDGE_MAX_DELIVERY_KEYS,
  WHITEBOARD_BRIDGE_MAX_EPISODES,
  WHITEBOARD_BRIDGE_MAX_IDS,
  WHITEBOARD_BRIDGE_MAX_LINT_ENTRIES,
  WHITEBOARD_BRIDGE_MAX_OPS,
  WHITEBOARD_BRIDGE_MAX_SENTENCES,
  WHITEBOARD_BRIDGE_MAX_SNAPSHOTS,
  WHITEBOARD_BRIDGE_MAX_STEPS,
  WHITEBOARD_BRIDGE_MAX_STUDENT_EVENTS,
  WHITEBOARD_BRIDGE_MAX_TABLE_COLS,
  WHITEBOARD_BRIDGE_MAX_TABLE_ROWS,
  WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES,
  WHITEBOARD_BRIDGE_MAX_WIDGETS,
  WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX,
  WHITEBOARD_BRIDGE_TEXT_MAX,
  WHITEBOARD_BRIDGE_VERSION,
  WHITEBOARD_HOST_MESSAGE_KINDS,
  WHITEBOARD_RUNTIME_MESSAGE_KINDS,
  parseWhiteboardHostMessage,
  parseWhiteboardRuntimeMessage,
  whiteboardHostMessage,
  whiteboardRuntimeMessage,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '../src/host-protocol';

type Loose = Record<string, unknown>;

const envelope = { channel: WHITEBOARD_BRIDGE_CHANNEL, v: WHITEBOARD_BRIDGE_VERSION };

const PROGRAM = {
  episodeId: 'ep-1',
  title: 'حل المعادلة',
  lang: 'ar',
  steps: [
    {
      id: 'step-1',
      title: 'المعادلة',
      say: 'نكتب المعادلة.',
      sentences: [{ id: 's-1', text: 'نكتب المعادلة.' }],
      ops: [{ op: 'equation', id: 'eq', x: 100, y: 100, latex: 'x^2=4' }],
    },
  ],
};

/** One valid message of every kind, in each direction. */
const HOST: Record<WhiteboardHostMessage['kind'], Loose> = {
  load: {
    kind: 'load',
    episodes: [
      { episodeId: 'ep-0', program: { ...PROGRAM, episodeId: 'ep-0', steps: [] } },
      { episodeId: 'ep-1', program: PROGRAM, timeline: { entries: [] } },
    ],
  },
  seek: { kind: 'seek', episodeId: 'ep-1', sentenceId: 's-1' },
  sentence: { kind: 'sentence', episodeId: 'ep-1', sentenceId: 's-1', episodeTimeMs: 1200 },
  clock: { kind: 'clock', episodeId: 'ep-1', episodeTimeMs: 0 },
  pause: { kind: 'pause' },
  resume: { kind: 'resume' },
  rate: { kind: 'rate', rate: 1 },
  view: { kind: 'view', top: 0, height: 900 },
  'camera-follow': { kind: 'camera-follow', episodeId: 'ep-1', requestId: 'scope-1' },
  'restore-widget-input': {
    kind: 'restore-widget-input',
    episodeId: 'ep-1',
    stepId: 'step-1',
    opIndex: 0,
    widgetId: 'demand',
    value: 1.5,
  },
  motion: { kind: 'motion', reduced: true },
  'request-state': { kind: 'request-state', requestId: 'r-1' },
  'request-evidence': { kind: 'request-evidence', requestId: 'r-2', episodeId: 'ep-1' },
  trace: {
    kind: 'trace',
    requestId: 'r-3',
    episodeId: 'ep-1',
    action: 'at',
    x: 120.5,
    y: 110,
    reach: 24,
  },
};

const RUNTIME: Record<WhiteboardRuntimeMessage['kind'], Loose> = {
  ready: { kind: 'ready' },
  loaded: { kind: 'loaded', episodeIds: ['ep-0', 'ep-1'] },
  painted: { kind: 'painted', episodeId: 'ep-1', sentenceId: null },
  'view-painted': { kind: 'view-painted', top: 450, height: 900 },
  'camera-cue': {
    kind: 'camera-cue',
    requestId: 'scope-1',
    episodeId: 'ep-1',
    stepId: 'step-1',
    opIndex: 1,
    height: 1200,
    boxes: [{ id: 'eq', x: 10.25, y: 980.5, w: 120.5, h: 60 }],
  },
  size: { kind: 'size', height: 2400 },
  state: { kind: 'state', requestId: 'r-1', state: { atStep: 1, objects: [] } },
  evidence: {
    kind: 'evidence',
    requestId: 'r-2',
    episodeId: 'ep-1',
    boxes: [{ id: 'eq', x: 100, y: 100, w: 220.5, h: 48 }],
    lint: {
      hard: [{ code: 'TEXT_OVERLAP', step: 1, msg: 'text a overlaps text b', ids: ['a', 'b'] }],
      soft: [],
    },
    snapshots: [
      { stepId: 'step-1', state: { atStep: 1, objects: [{ id: 'eq', type: 'equation' }] } },
    ],
  },
  'widget-event': {
    kind: 'widget-event',
    episodeId: 'ep-1',
    event: {
      widgetId: 'sd',
      kind: 'supply-demand',
      event: 'drag',
      param: 'demandShift',
      from: 0,
      to: 2,
      result: 'right',
      state: { price: 'up' },
    },
  },
  error: { kind: 'error', code: 'load_failed', message: 'the program could not be drawn' },
  traced: {
    kind: 'traced',
    requestId: 'r-3',
    episodeId: 'ep-1',
    items: [
      { episodeId: 'ep-1', id: 'eq', version: 2, label: '40c', x: 100, y: 100, w: 60.5, h: 40 },
    ],
    selection: {
      episodeId: 'ep-1',
      id: 'eq',
      version: 2,
      label: '40c',
      x: 100,
      y: 100,
      w: 60.5,
      h: 40,
      sources: [
        { id: 'given', version: 1, label: '8(5c)', live: true, x: 40, y: 50, w: 60, h: 30 },
        { id: 'given', version: 2, label: '5c', live: false },
      ],
    },
  },
};

const host = (kind: keyof typeof HOST, extra: Loose = {}) => ({
  ...envelope,
  ...HOST[kind],
  ...extra,
});
const runtime = (kind: keyof typeof RUNTIME, extra: Loose = {}) => ({
  ...envelope,
  ...RUNTIME[kind],
  ...extra,
});

describe('the catalogue covers both directions', () => {
  it('has a fixture for every kind', () => {
    expect(Object.keys(HOST).sort()).toEqual([...WHITEBOARD_HOST_MESSAGE_KINDS].sort());
    expect(Object.keys(RUNTIME).sort()).toEqual([...WHITEBOARD_RUNTIME_MESSAGE_KINDS].sort());
  });

  it.each(WHITEBOARD_HOST_MESSAGE_KINDS)('accepts a valid host message: %s', (kind) => {
    expect(parseWhiteboardHostMessage(host(kind))).toEqual(host(kind));
  });

  it.each(WHITEBOARD_RUNTIME_MESSAGE_KINDS)('accepts a valid runtime message: %s', (kind) => {
    expect(parseWhiteboardRuntimeMessage(runtime(kind))).toEqual(runtime(kind));
  });

  it.each(WHITEBOARD_HOST_MESSAGE_KINDS)('drops unknown fields of %s (allowlist)', (kind) => {
    expect(parseWhiteboardHostMessage(host(kind, { extra: 'x', __proto__x: 1 }))).toEqual(
      host(kind),
    );
  });

  it.each(WHITEBOARD_RUNTIME_MESSAGE_KINDS)('drops unknown fields of %s (allowlist)', (kind) => {
    expect(parseWhiteboardRuntimeMessage(runtime(kind, { extra: 'x' }))).toEqual(runtime(kind));
  });

  it('builds the same messages it accepts', () => {
    expect(whiteboardHostMessage('rate', { rate: 1.5 })).toEqual({
      ...envelope,
      kind: 'rate',
      rate: 1.5,
    });
    expect(whiteboardRuntimeMessage('ready', {})).toEqual({ ...envelope, kind: 'ready' });
    const built = whiteboardHostMessage('seek', { episodeId: 'ep-1', sentenceId: null });
    expect(parseWhiteboardHostMessage(built)).toEqual(built);
  });
});

describe('dropped messages', () => {
  it('drops anything that is not a message of the channel and version', () => {
    for (const data of [
      null,
      undefined,
      'pause',
      7,
      [],
      { kind: 'pause' },
      { ...host('pause'), channel: 'maic-interactive' },
      { ...host('pause'), v: 2 },
      { ...host('pause'), v: '1' },
    ]) {
      expect(parseWhiteboardHostMessage(data)).toBeNull();
      expect(parseWhiteboardRuntimeMessage(data)).toBeNull();
    }
  });

  it('drops an unknown kind and a kind of the other direction', () => {
    for (const kind of ['play', 'eval', 'navigate', 'toString', '__proto__', 'constructor', '']) {
      expect(parseWhiteboardHostMessage({ ...envelope, kind })).toBeNull();
      expect(parseWhiteboardRuntimeMessage({ ...envelope, kind })).toBeNull();
    }
    expect(parseWhiteboardHostMessage(runtime('ready'))).toBeNull();
    expect(parseWhiteboardHostMessage(runtime('error'))).toBeNull();
    expect(parseWhiteboardRuntimeMessage(host('pause'))).toBeNull();
    expect(parseWhiteboardRuntimeMessage(host('load'))).toBeNull();
  });
});

describe('host → runtime fields', () => {
  it('bounds protected rasters across the load and matches every attachment to its own program', () => {
    const raster = { ref: 'src-1', mime: 'image/png', sha256: 'a'.repeat(64), base64: 'AA==' };
    const episode = (episodeId: string, rasters: unknown) => ({
      episodeId,
      program: {
        ...PROGRAM,
        episodeId,
        steps: [
          {
            ...PROGRAM.steps[0],
            ops: [{ op: 'image', id: 'image', src: 'src-1', x: 100, y: 150, w: 80, h: 60 }],
          },
        ],
      },
      rasters,
    });
    const load = (...episodes: unknown[]) => parseWhiteboardHostMessage(host('load', { episodes }));
    expect(load(episode('a', [raster]), episode('b', [raster]))?.kind).toBe('load');
    expect(load(episode('a', undefined), episode('b', undefined))?.kind).toBe('load');
    expect(load(episode('a', [raster]), episode('b', undefined))).toBeNull();
    expect(load(episode('a', [raster]), episode('b', [{ ...raster, base64: 'AQ==' }]))).toBeNull();
    expect(load(episode('a', [{ ...raster, ref: 'unrelated' }]))).toBeNull();
    expect(load(episode('a', [{ ...raster, ref: '/api/classroom-media/private' }]))).toBeNull();
    expect(load(episode('a', [{ ...raster, mime: 'image/svg+xml' }]))).toBeNull();
    expect(load(episode('a', [{ ...raster, base64: 'data:image/png;base64,AA==' }]))).toBeNull();
    expect(load(episode('a', [raster, raster]))).toBeNull();
    expect(
      load(episode('a', [{ ...raster, base64: Buffer.alloc(1_000_001).toString('base64') }])),
    ).toBeNull();
    const big = { ...raster, base64: Buffer.alloc(1_000_000).toString('base64') };
    expect(load(episode('a', [big]), episode('b', [big]))?.kind).toBe('load');
    expect(load(episode('a', [big]), episode('b', [big]), episode('c', [big]))?.kind).toBe('load');
    expect(load(...['a', 'b', 'c', 'd', 'current'].map((id) => episode(id, [big])))?.kind).toBe(
      'load',
    );
    expect(
      load(...['a', 'b', 'c', 'd', 'e', 'current'].map((id) => episode(id, [big]))),
    ).toBeNull();
  });

  it('separates two board groups while keeping the per-image and current limits', () => {
    const makeEpisode = (episodeId: string, count: number, size = 1) => {
      const rasters = Array.from({ length: count }, (_, index) => ({
        ref: `${episodeId}-source-${index}`,
        mime: 'image/png',
        sha256: 'a'.repeat(64),
        base64: Buffer.alloc(size).toString('base64'),
      }));
      return {
        episodeId,
        program: {
          ...PROGRAM,
          episodeId,
          steps: [
            {
              ...PROGRAM.steps[0],
              ops: rasters.map(({ ref }) => ({
                op: 'image',
                id: ref,
                src: ref,
                x: 100,
                y: 150,
                w: 80,
                h: 60,
              })),
            },
          ],
        },
        rasters,
      };
    };
    const load = (...episodes: unknown[]) => parseWhiteboardHostMessage(host('load', { episodes }));
    expect(load(makeEpisode('earlier', 10), makeEpisode('current', 5))?.kind).toBe('load');
    expect(load(makeEpisode('earlier', 16), makeEpisode('current', 8))?.kind).toBe('load');
    expect(load(makeEpisode('a', 12), makeEpisode('b', 10), makeEpisode('current', 2))?.kind).toBe(
      'load',
    );
    expect(load(makeEpisode('a', 12), makeEpisode('b', 10), makeEpisode('current', 3))).toBeNull();
    expect(
      load(makeEpisode('a', 12, 200000), makeEpisode('b', 10, 200000), makeEpisode('current', 1)),
    ).toBeNull();
    expect(load(makeEpisode('earlier', 17), makeEpisode('current', 1))).toBeNull();
    expect(load(makeEpisode('earlier', 1), makeEpisode('current', 9))).toBeNull();
    expect(load(makeEpisode('earlier', 10), makeEpisode('current', 3, 700_000))).toBeNull();
  });

  const longId = 'x'.repeat(WHITEBOARD_BRIDGE_ID_MAX + 1);

  it.each([
    ['load with no episodes', host('load', { episodes: [] })],
    ['load with episodes not a list', host('load', { episodes: {} })],
    [
      'load with a program of another episode',
      host('load', {
        episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, episodeId: 'ep-2' } }],
      }),
    ],
    [
      'load with the same episode twice',
      host('load', {
        episodes: [
          { episodeId: 'ep-1', program: PROGRAM },
          { episodeId: 'ep-1', program: PROGRAM },
        ],
      }),
    ],
    ['load with no program', host('load', { episodes: [{ episodeId: 'ep-1' }] })],
    [
      'load with steps not a list',
      host('load', { episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, steps: {} } }] }),
    ],
    [
      'load with no title',
      host('load', { episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, title: 7 } }] }),
    ],
    [
      'load with an empty lang',
      host('load', { episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, lang: '' } }] }),
    ],
    [
      'load with a timeline not an object',
      host('load', { episodes: [{ episodeId: 'ep-1', program: PROGRAM, timeline: [] }] }),
    ],
    ['seek with no episode', host('seek', { episodeId: '' })],
    ['seek with an undefined sentence', host('seek', { sentenceId: undefined })],
    ['seek with a numeric sentence', host('seek', { sentenceId: 3 })],
    ['seek with an id over the limit', host('seek', { episodeId: longId })],
    ['sentence with a negative time', host('sentence', { episodeTimeMs: -1 })],
    ['sentence with no sentence', host('sentence', { sentenceId: null })],
    ['clock with NaN', host('clock', { episodeTimeMs: Number.NaN })],
    ['clock with Infinity', host('clock', { episodeTimeMs: Infinity })],
    ['clock with a string time', host('clock', { episodeTimeMs: '10' })],
    ['rate 0', host('rate', { rate: 0 })],
    ['a negative rate', host('rate', { rate: -1 })],
    ['an infinite rate', host('rate', { rate: Infinity })],
    ['a rate as text', host('rate', { rate: '1x' })],
    ['view with a negative top', host('view', { top: -5 })],
    ['view with no height', host('view', { height: 0 })],
    ['motion not a boolean', host('motion', { reduced: 'yes' })],
    ['request-state with no id', host('request-state', { requestId: ' ' })],
    ['request-evidence with no episode', host('request-evidence', { episodeId: undefined })],
  ])('drops %s', (_name, data) => {
    expect(parseWhiteboardHostMessage(data)).toBeNull();
  });

  it('carries any finite positive rate: the approved set is the host’s (PPD-07)', () => {
    for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2, 4, 8]) {
      expect(parseWhiteboardHostMessage(host('rate', { rate }))).toEqual(host('rate', { rate }));
    }
  });

  it('carries episode time only: no asset, range or timestamp source (TC-04, PPD-04)', () => {
    const clock = parseWhiteboardHostMessage(
      host('clock', { assetId: 'a-2', byteRange: [0, 10], source: 'provider' }),
    );
    expect(clock).toEqual(host('clock'));
  });

  it('keeps the delivered program as delivered (its content is the C1 contract)', () => {
    const parsed = parseWhiteboardHostMessage(host('load')) as Extract<
      WhiteboardHostMessage,
      { kind: 'load' }
    >;
    expect(parsed.episodes[1]!.program).toEqual(PROGRAM);
    expect(parsed.episodes[0]!.program.steps).toEqual([]);
  });
});

describe('runtime → host fields', () => {
  it('requires finite bounded live measurements and keeps optional Camera view correlation', () => {
    const view = host('view', { top: 15.5, height: 900, requestId: 'view-1' });
    expect(parseWhiteboardHostMessage(view)).toEqual(view);
    const ack = runtime('view-painted', { top: 15.5, height: 900, requestId: 'view-1' });
    expect(parseWhiteboardRuntimeMessage(ack)).toEqual(ack);
    const valid = RUNTIME['camera-cue'];
    const box = { id: 'duplicate', x: 10, y: -4, w: 120, h: 50 };
    for (const fields of [
      { opIndex: -1 },
      { opIndex: WHITEBOARD_BRIDGE_MAX_OPS },
      { requestId: '' },
      { boxes: [] },
      { boxes: [box, box] },
      { boxes: [{ ...box, w: -1 }] },
      { boxes: [{ ...box, x: Number.MAX_VALUE, w: Number.MAX_VALUE }] },
    ]) {
      expect(
        parseWhiteboardRuntimeMessage(runtime('camera-cue', { ...valid, ...fields })),
      ).toBeNull();
    }
  });

  it.each(['state', 'evidence'] as const)(
    'round-trips rendered program text up to the write limit in %s',
    (kind) => {
      const messageWithText = (text: string) => {
        const state = { objects: [{ id: 'text-1', type: 'write', text }] };
        return kind === 'state'
          ? runtime('state', { state })
          : runtime('evidence', { snapshots: [{ stepId: 'step-1', state }] });
      };
      const text = 'ع'.repeat(WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX);
      const exact = messageWithText(text);
      expect(parseWhiteboardRuntimeMessage(exact)).toEqual(exact);
      expect(parseWhiteboardRuntimeMessage(messageWithText(`${text}ع`))).toBeNull();
    },
  );

  it.each([
    ['loaded with no episode', runtime('loaded', { episodeIds: [] })],
    ['loaded with a numeric id', runtime('loaded', { episodeIds: ['ep-1', 2] })],
    ['loaded with a hole', runtime('loaded', { episodeIds: [, 'ep-1'] })],
    ['painted with no episode', runtime('painted', { episodeId: undefined })],
    ['size 0', runtime('size', { height: 0 })],
    ['view-painted with a negative top', runtime('view-painted', { top: -1 })],
    ['view-painted with no height', runtime('view-painted', { height: 0 })],
    ['view-painted with a string top', runtime('view-painted', { top: '450' })],
    ['evidence with no snapshots', runtime('evidence', { snapshots: undefined })],
    ['evidence with a snapshot with no step', runtime('evidence', { snapshots: [{ state: {} }] })],
    [
      'evidence with a snapshot state not an object',
      runtime('evidence', { snapshots: [{ stepId: 'step-1', state: 'x' }] }),
    ],
    ['state not an object', runtime('state', { state: [] })],
    ['state with no request', runtime('state', { requestId: '' })],
    [
      'evidence with a box with no id',
      runtime('evidence', { boxes: [{ x: 0, y: 0, w: 1, h: 1 }] }),
    ],
    [
      'evidence with a negative width',
      runtime('evidence', { boxes: [{ id: 'a', x: 0, y: 0, w: -1, h: 1 }] }),
    ],
    [
      'evidence with a NaN coordinate',
      runtime('evidence', { boxes: [{ id: 'a', x: Number.NaN, y: 0, w: 1, h: 1 }] }),
    ],
    ['evidence with no lint', runtime('evidence', { lint: undefined })],
    [
      'evidence with lint step 0',
      runtime('evidence', { lint: { hard: [{ code: 'X', step: 0, msg: '', ids: [] }], soft: [] } }),
    ],
    [
      'evidence with lint ids not a list',
      runtime('evidence', {
        lint: { hard: [], soft: [{ code: 'X', step: 1, msg: '', ids: 'a' }] },
      }),
    ],
    [
      'widget-event with no widget',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), widgetId: '' },
      }),
    ],
    [
      'widget-event with no from',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), from: undefined },
      }),
    ],
    [
      'widget-event with a function',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), to: () => 1 },
      }),
    ],
    ['error with no code', runtime('error', { code: '' })],
    ['error with a message not text', runtime('error', { message: { text: 'x' } })],
  ])('drops %s', (_name, data) => {
    expect(parseWhiteboardRuntimeMessage(data)).toBeNull();
  });

  it('cuts free text to its limit and never an id', () => {
    const long = 'm'.repeat(WHITEBOARD_BRIDGE_TEXT_MAX + 50);
    const parsed = parseWhiteboardRuntimeMessage(runtime('error', { message: long })) as Extract<
      WhiteboardRuntimeMessage,
      { kind: 'error' }
    >;
    expect(parsed.message).toHaveLength(WHITEBOARD_BRIDGE_TEXT_MAX);
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('error', { code: 'c'.repeat(WHITEBOARD_BRIDGE_ID_MAX + 1) }),
      ),
    ).toBeNull();
  });

  it('carries the evidence whoever hosts the runtime (TC-03)', () => {
    // The same request and answer serve an authoring browser and a controlled browser job.
    const request = whiteboardHostMessage('request-evidence', {
      requestId: 'job-7',
      episodeId: 'ep-1',
    });
    expect(parseWhiteboardHostMessage(request)).toEqual(request);
    expect(parseWhiteboardRuntimeMessage(runtime('evidence', { requestId: 'job-7' }))).toEqual(
      runtime('evidence', { requestId: 'job-7' }),
    );
  });

  it('keeps an optional widget result and state only when present', () => {
    const event = { ...(RUNTIME['widget-event'].event as Loose) };
    delete event.result;
    delete event.state;
    expect(parseWhiteboardRuntimeMessage(runtime('widget-event', { event }))).toEqual(
      runtime('widget-event', { event }),
    );
  });
});

describe('R1-09: nested payload validation, allowlist cloning and bounds', () => {
  const fullProgram = {
    episodeId: 'ep-full',
    title: 'Quadratic Equations',
    lang: 'en',
    steps: [
      {
        id: 'step-1',
        title: 'All ops',
        say: 'First sentence. Second sentence.',
        sentences: [
          { id: 's-1', text: 'First sentence.', delivery: { tone: 'calm', pace: 1, pause: false } },
          { id: 's-2', text: 'Second sentence.' },
        ],
        ops: [
          {
            op: 'write',
            id: 't1',
            x: 40,
            y: 60,
            text: 'Solve x^2 = 4',
            size: 36,
            color: 'ink',
            anchor: 'end',
            underline: true,
            groupId: 'wbg_1',
            cue: { sentenceId: 's-1', text: 'First', occurrence: 1 },
          },
          { op: 'line', id: 'l1', x1: 0, y1: 0, x2: 100, y2: 100, arrow: 'both', dash: true },
          {
            op: 'rect',
            id: 'r1',
            x: 10,
            y: 20,
            w: 80,
            h: 40,
            color: 'blue',
            fill: 'sun',
            width: 3,
          },
          { op: 'ellipse', id: 'e1', cx: 50, cy: 50, rx: 20, ry: 10, rotate: 15 },
          { op: 'path', id: 'p1', d: 'M 0 0 L 10 10 Z', color: 'green', arrow: true },
          { op: 'equation', id: 'eq1', x: 100, y: 120, latex: 'x = \\pm 2', anchor: 'end' },
          {
            op: 'table',
            id: 'tb1',
            x: 10,
            y: 200,
            rows: [
              ['x', 'x^2'],
              ['2', '4'],
            ],
          },
          {
            op: 'connector',
            id: 'c1',
            from: 't1',
            to: 'eq1',
            relation: 'logical',
            label: 'implies',
          },
          { op: 'transform', target: 'eq1', kind: 'equivalence', latex: 'x \\in \\{-2, 2\\}' },
          { op: 'transform', target: 'r1', kind: 'geometric', dx: 12, dy: -4 },
          { op: 'image', id: 'im1', x: 10, y: 300, w: 200, h: 120, src: 'asset_123', alt: 'graph' },
          { op: 'refer', ids: ['t1', 'eq1'] },
          {
            op: 'widget',
            id: 'w1',
            kind: 'supply-demand',
            params: { demandShift: 0, labels: ['S', 'D'], meta: { active: true } },
            expect: { price: 'up' },
          },
          { op: 'erase', ids: ['p1'] },
          { op: 'erase', region: { x: 0, y: 0, w: 50, h: 50 } },
          { op: 'erase', all: true },
        ],
      },
    ],
  };

  const fullTimeline = {
    formatVersion: 1,
    episodeId: 'ep-full',
    entries: [
      { kind: 'op', stepId: 'step-1', opIndex: 0, sentenceId: 's-1', startMs: 0, endMs: 400 },
      { kind: 'op', stepId: 'step-1', opIndex: 1, sentenceId: 's-2', startMs: 400, endMs: 900 },
    ],
  };

  it('rebuilds valid nested load program and timeline cleanly without passing raw references or extra keys', () => {
    const dirtyProgram = {
      ...fullProgram,
      extraProgramKey: 'strip-me',
      steps: [
        {
          ...fullProgram.steps[0],
          extraStepKey: 123,
          sentences: [
            { ...fullProgram.steps[0]!.sentences[0], extraSentenceKey: true },
            fullProgram.steps[0]!.sentences[1],
          ],
          ops: [
            {
              ...fullProgram.steps[0]!.ops[0],
              extraOpKey: 'drop',
              cue: { sentenceId: 's-1', text: 'First', occurrence: 1, extraCueKey: 'drop' },
            },
            ...fullProgram.steps[0]!.ops.slice(1),
          ],
        },
      ],
    };
    const dirtyTimeline = {
      ...fullTimeline,
      extraTimelineKey: 'drop',
      entries: [{ ...fullTimeline.entries[0], extraEntryKey: 'drop' }, fullTimeline.entries[1]],
    };

    const parsed = parseWhiteboardHostMessage(
      host('load', {
        episodes: [
          {
            episodeId: 'ep-full',
            program: dirtyProgram,
            timeline: dirtyTimeline,
            extraEpisodeKey: 'drop',
          },
        ],
      }),
    ) as Extract<WhiteboardHostMessage, { kind: 'load' }>;

    expect(parsed).not.toBeNull();
    expect(parsed.episodes[0]!.program).toEqual(fullProgram);
    expect(parsed.episodes[0]!.timeline).toEqual(fullTimeline);
    // Reconstructed clones — never raw references from the untrusted message.
    expect(parsed.episodes[0]!.program).not.toBe(dirtyProgram);
    expect(parsed.episodes[0]!.program.steps).not.toBe(dirtyProgram.steps);
    expect(parsed.episodes[0]!.timeline).not.toBe(dirtyTimeline);
    expect(parsed.episodes[0]!.timeline!.entries).not.toBe(dirtyTimeline.entries);
  });

  it('rebuilds valid state, evidence snapshots and widget-event values cleanly without raw references', () => {
    const richState = {
      script: 'ep-1',
      episodeId: 'ep-1',
      stepId: 'step-1',
      sentenceId: 's-1',
      atStep: 1,
      midStep: false,
      objects: [
        {
          id: 'eq',
          type: 'equation',
          bbox: [10, 20, 120, 40],
          color: 'blue',
          step: 1,
          text: 'x^2=4',
          groupId: 'wbg_1',
        },
      ],
      widgets: [
        {
          id: 'sd',
          kind: 'supply-demand',
          params: { shift: 1, labels: ['S', 'D'] },
          state: { price: 'up', equilibrium: [3, 4] },
        },
      ],
      student_events: [
        {
          t: '12:00:00',
          widget: 'sd',
          kind: 'supply-demand',
          event: 'drag',
          param: 'demandShift',
          from: 0,
          to: 2,
          result: 'right',
          state: { price: 'up' },
        },
      ],
    };

    const dirtyState = {
      ...richState,
      unexpectedBlob: 'x'.repeat(50_000),
      objects: [{ ...richState.objects[0], extraObjKey: true }],
      widgets: [{ ...richState.widgets[0], extraWidgetKey: true }],
      student_events: [{ ...richState.student_events[0], extraEventKey: true }],
    };

    const stateMsg = parseWhiteboardRuntimeMessage(
      runtime('state', { state: dirtyState }),
    ) as Extract<WhiteboardRuntimeMessage, { kind: 'state' }>;
    expect(stateMsg).not.toBeNull();
    expect(stateMsg.state).toEqual(richState);
    expect(stateMsg.state).not.toBe(dirtyState);
    expect(stateMsg.state.objects).not.toBe(dirtyState.objects);
    expect(stateMsg.state.widgets![0]!.params).not.toBe(dirtyState.widgets[0]!.params);

    const evidenceMsg = parseWhiteboardRuntimeMessage(
      runtime('evidence', {
        snapshots: [{ stepId: 'step-1', state: dirtyState, extraSnapKey: 1 }],
      }),
    ) as Extract<WhiteboardRuntimeMessage, { kind: 'evidence' }>;
    expect(evidenceMsg).not.toBeNull();
    expect(evidenceMsg.snapshots[0]!.state).toEqual(richState);
    expect(evidenceMsg.snapshots[0]!.state).not.toBe(dirtyState);

    const nestedWidgetState = { price: 'up', history: [0, 1, null, true] };
    const widgetMsg = parseWhiteboardRuntimeMessage(
      runtime('widget-event', {
        event: {
          ...(RUNTIME['widget-event'].event as Loose),
          from: null,
          to: { shift: 2 },
          state: nestedWidgetState,
          extraEventField: 'drop',
        },
      }),
    ) as Extract<WhiteboardRuntimeMessage, { kind: 'widget-event' }>;
    expect(widgetMsg).not.toBeNull();
    expect(widgetMsg.event.from).toBeNull();
    expect(widgetMsg.event.to).toEqual({ shift: 2 });
    expect(widgetMsg.event.state).toEqual(nestedWidgetState);
    expect(widgetMsg.event.state).not.toBe(nestedWidgetState);
  });

  it.each([
    [
      'program step not an object',
      host('load', { episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, steps: ['bad'] } }] }),
    ],
    [
      'program with duplicate step ids',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                PROGRAM.steps[0],
                { ...PROGRAM.steps[0], sentences: [{ id: 's-2', text: 'b' }] },
              ],
            },
          },
        ],
      }),
    ],
    [
      'program with duplicate sentence ids across steps',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [PROGRAM.steps[0], { ...PROGRAM.steps[0], id: 'step-2' }],
            },
          },
        ],
      }),
    ],
    [
      'program with unknown op kind',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [{ ...PROGRAM.steps[0], ops: [{ op: 'eval', id: 'x', code: 'alert(1)' }] }],
            },
          },
        ],
      }),
    ],
    [
      'program with non-finite op coordinate',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                {
                  ...PROGRAM.steps[0],
                  ops: [{ op: 'equation', id: 'eq', x: Infinity, y: 100, latex: 'x=1' }],
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'program with image URL instead of asset ref',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                {
                  ...PROGRAM.steps[0],
                  ops: [
                    {
                      op: 'image',
                      id: 'im1',
                      x: 0,
                      y: 0,
                      w: 10,
                      h: 10,
                      src: 'https://evil.example/x.png',
                    },
                  ],
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'program with ragged table rows',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                {
                  ...PROGRAM.steps[0],
                  ops: [{ op: 'table', id: 't1', x: 0, y: 0, rows: [['a', 'b'], ['c']] }],
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'program with invalid erase combining ids and all',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [{ ...PROGRAM.steps[0], ops: [{ op: 'erase', ids: ['a'], all: true }] }],
            },
          },
        ],
      }),
    ],
    [
      'program with geometric transform carrying text',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                {
                  ...PROGRAM.steps[0],
                  ops: [{ op: 'transform', target: 'eq', kind: 'geometric', dx: 5, text: 'bad' }],
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'program with invalid cue occurrence 0',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                {
                  ...PROGRAM.steps[0],
                  ops: [
                    {
                      op: 'equation',
                      id: 'eq',
                      x: 10,
                      y: 10,
                      latex: 'x=1',
                      cue: { sentenceId: 's-1', text: 'x', occurrence: 0 },
                    },
                  ],
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'program with sparse steps array',
      host('load', {
        episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, steps: [, PROGRAM.steps[0]] } }],
      }),
    ],
    [
      'program with bad sentence delivery value',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: {
              ...PROGRAM,
              steps: [
                {
                  ...PROGRAM.steps[0],
                  sentences: [{ id: 's-1', text: 'hi', delivery: { rate: Number.NaN } }],
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'timeline missing entries',
      host('load', { episodes: [{ episodeId: 'ep-1', program: PROGRAM, timeline: {} }] }),
    ],
    [
      'timeline with unsupported formatVersion',
      host('load', {
        episodes: [
          { episodeId: 'ep-1', program: PROGRAM, timeline: { formatVersion: 2, entries: [] } },
        ],
      }),
    ],
    [
      'timeline with mismatched episodeId',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: PROGRAM,
            timeline: { formatVersion: 1, episodeId: 'ep-other', entries: [] },
          },
        ],
      }),
    ],
    [
      'timeline entry with endMs < startMs',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: PROGRAM,
            timeline: {
              entries: [
                {
                  kind: 'op',
                  stepId: 'step-1',
                  opIndex: 0,
                  sentenceId: 's-1',
                  startMs: 500,
                  endMs: 400,
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'timeline entry with unknown kind',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: PROGRAM,
            timeline: {
              entries: [
                {
                  kind: 'pause',
                  stepId: 'step-1',
                  opIndex: 0,
                  sentenceId: 's-1',
                  startMs: 0,
                  endMs: 100,
                },
              ],
            },
          },
        ],
      }),
    ],
    [
      'timeline entry with negative opIndex',
      host('load', {
        episodes: [
          {
            episodeId: 'ep-1',
            program: PROGRAM,
            timeline: {
              entries: [
                {
                  kind: 'op',
                  stepId: 'step-1',
                  opIndex: -1,
                  sentenceId: 's-1',
                  startMs: 0,
                  endMs: 100,
                },
              ],
            },
          },
        ],
      }),
    ],
  ])('drops malformed host nested payload: %s', (_name, data) => {
    expect(parseWhiteboardHostMessage(data)).toBeNull();
  });

  it.each([
    ['loaded with duplicate episodeIds', runtime('loaded', { episodeIds: ['ep-1', 'ep-1'] })],
    ['state missing objects array', runtime('state', { state: { atStep: 1 } })],
    [
      'state with malformed object bbox',
      runtime('state', {
        state: { objects: [{ id: 'eq', type: 'equation', bbox: [0, 0, -5, 10] }] },
      }),
    ],
    [
      'state with non-finite atStep',
      runtime('state', { state: { atStep: Number.NaN, objects: [] } }),
    ],
    [
      'state with invalid widget params (not object)',
      runtime('state', {
        state: { objects: [], widgets: [{ id: 'w1', kind: 'seasons', params: [1, 2] }] },
      }),
    ],
    [
      'state with student_events missing widget/widgetId',
      runtime('state', {
        state: {
          objects: [],
          student_events: [{ kind: 'seasons', event: 'drag', param: 'day', from: 0, to: 1 }],
        },
      }),
    ],
    [
      'evidence with sparse boxes array',
      runtime('evidence', { boxes: [, { id: 'eq', x: 0, y: 0, w: 10, h: 10 }] }),
    ],
    [
      'evidence with duplicate snapshot stepId',
      runtime('evidence', {
        snapshots: [
          { stepId: 'step-1', state: { objects: [] } },
          { stepId: 'step-1', state: { objects: [] } },
        ],
      }),
    ],
    [
      'evidence with snapshot state missing objects',
      runtime('evidence', { snapshots: [{ stepId: 'step-1', state: { atStep: 1 } }] }),
    ],
    [
      'widget-event with nested function inside state',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), state: { fn: () => 1 } },
      }),
    ],
    [
      'widget-event with nested NaN inside to',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), to: { x: Number.NaN } },
      }),
    ],
    [
      'widget-event with Date instance inside result',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), result: new Date() },
      }),
    ],
    [
      'widget-event with sparse array inside state',
      runtime('widget-event', {
        event: { ...(RUNTIME['widget-event'].event as Loose), state: [, 1] },
      }),
    ],
  ])('drops malformed runtime nested payload: %s', (_name, data) => {
    expect(parseWhiteboardRuntimeMessage(data)).toBeNull();
  });

  it('enforces upper bounds on every collection, text field and JSON structure', () => {
    // Host bounds
    const tooManyEpisodes = Array.from({ length: WHITEBOARD_BRIDGE_MAX_EPISODES + 1 }, (_, i) => ({
      episodeId: `ep-${i}`,
      program: { ...PROGRAM, episodeId: `ep-${i}`, steps: [] },
    }));
    expect(parseWhiteboardHostMessage(host('load', { episodes: tooManyEpisodes }))).toBeNull();

    const tooManySteps = Array.from({ length: WHITEBOARD_BRIDGE_MAX_STEPS + 1 }, (_, i) => ({
      id: `step-${i}`,
      title: 't',
      say: '',
      sentences: [],
      ops: [],
    }));
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [{ episodeId: 'ep-1', program: { ...PROGRAM, steps: tooManySteps } }],
        }),
      ),
    ).toBeNull();

    const tooManySentences = Array.from(
      { length: WHITEBOARD_BRIDGE_MAX_SENTENCES + 1 },
      (_, i) => ({ id: `s-${i}`, text: 'a' }),
    );
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: {
                ...PROGRAM,
                steps: [{ ...PROGRAM.steps[0], sentences: tooManySentences, ops: [] }],
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    const tooManyOps = Array.from({ length: WHITEBOARD_BRIDGE_MAX_OPS + 1 }, (_, i) => ({
      op: 'write',
      id: `w-${i}`,
      x: 0,
      y: i,
      text: 'x',
    }));
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: { ...PROGRAM, steps: [{ ...PROGRAM.steps[0], ops: tooManyOps }] },
            },
          ],
        }),
      ),
    ).toBeNull();

    const tooLongProgramText = 'a'.repeat(WHITEBOARD_BRIDGE_PROGRAM_TEXT_MAX + 1);
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            { episodeId: 'ep-1', program: { ...PROGRAM, title: tooLongProgramText, steps: [] } },
          ],
        }),
      ),
    ).toBeNull();

    const tooManyDeliveryKeys: Record<string, string> = {};
    for (let i = 0; i < WHITEBOARD_BRIDGE_MAX_DELIVERY_KEYS + 1; i += 1) {
      tooManyDeliveryKeys[`k${i}`] = 'v';
    }
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: {
                ...PROGRAM,
                steps: [
                  {
                    ...PROGRAM.steps[0],
                    sentences: [{ id: 's-1', text: 'hi', delivery: tooManyDeliveryKeys }],
                    ops: [],
                  },
                ],
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    const tooManyTableRows = Array.from({ length: WHITEBOARD_BRIDGE_MAX_TABLE_ROWS + 1 }, () => [
      'a',
    ]);
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: {
                ...PROGRAM,
                steps: [
                  {
                    ...PROGRAM.steps[0],
                    ops: [{ op: 'table', id: 'tb', x: 0, y: 0, rows: tooManyTableRows }],
                  },
                ],
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    const tooManyTableCols = [
      Array.from({ length: WHITEBOARD_BRIDGE_MAX_TABLE_COLS + 1 }, () => 'a'),
    ];
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: {
                ...PROGRAM,
                steps: [
                  {
                    ...PROGRAM.steps[0],
                    ops: [{ op: 'table', id: 'tb', x: 0, y: 0, rows: tooManyTableCols }],
                  },
                ],
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    const tooManyTimelineEntries = Array.from(
      { length: WHITEBOARD_BRIDGE_MAX_TIMELINE_ENTRIES + 1 },
      () => ({
        kind: 'op',
        stepId: 'step-1',
        opIndex: 0,
        sentenceId: 's-1',
        startMs: 0,
        endMs: 10,
      }),
    );
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            { episodeId: 'ep-1', program: PROGRAM, timeline: { entries: tooManyTimelineEntries } },
          ],
        }),
      ),
    ).toBeNull();

    // Runtime bounds
    const tooManyLoaded = Array.from(
      { length: WHITEBOARD_BRIDGE_MAX_EPISODES + 1 },
      (_, i) => `ep-${i}`,
    );
    expect(
      parseWhiteboardRuntimeMessage(runtime('loaded', { episodeIds: tooManyLoaded })),
    ).toBeNull();

    const tooManyBoxes = Array.from({ length: WHITEBOARD_BRIDGE_MAX_BOXES + 1 }, (_, i) => ({
      id: `b-${i}`,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    }));
    expect(parseWhiteboardRuntimeMessage(runtime('evidence', { boxes: tooManyBoxes }))).toBeNull();

    const tooManySnapshots = Array.from(
      { length: WHITEBOARD_BRIDGE_MAX_SNAPSHOTS + 1 },
      (_, i) => ({
        stepId: `step-${i}`,
        state: { objects: [] },
      }),
    );
    expect(
      parseWhiteboardRuntimeMessage(runtime('evidence', { snapshots: tooManySnapshots })),
    ).toBeNull();

    const tooManyLint = Array.from({ length: WHITEBOARD_BRIDGE_MAX_LINT_ENTRIES + 1 }, () => ({
      code: 'OVERLAP',
      step: 1,
      msg: 'x',
      ids: [],
    }));
    expect(
      parseWhiteboardRuntimeMessage(runtime('evidence', { lint: { hard: tooManyLint, soft: [] } })),
    ).toBeNull();

    const tooManyLintIds = Array.from(
      { length: WHITEBOARD_BRIDGE_MAX_IDS + 1 },
      (_, i) => `id-${i}`,
    );
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('evidence', {
          lint: { hard: [{ code: 'OVERLAP', step: 1, msg: 'x', ids: tooManyLintIds }], soft: [] },
        }),
      ),
    ).toBeNull();

    const tooManyObjects = Array.from({ length: WHITEBOARD_BRIDGE_MAX_BOXES + 1 }, (_, i) => ({
      id: `o-${i}`,
      type: 'write',
    }));
    expect(
      parseWhiteboardRuntimeMessage(runtime('state', { state: { objects: tooManyObjects } })),
    ).toBeNull();

    const tooManyWidgets = Array.from({ length: WHITEBOARD_BRIDGE_MAX_WIDGETS + 1 }, (_, i) => ({
      id: `w-${i}`,
      kind: 'seasons',
    }));
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('state', { state: { objects: [], widgets: tooManyWidgets } }),
      ),
    ).toBeNull();

    const tooManyStudentEvents = Array.from(
      { length: WHITEBOARD_BRIDGE_MAX_STUDENT_EVENTS + 1 },
      () => ({ widget: 'w1', kind: 'seasons', event: 'drag', param: 'day', from: 0, to: 1 }),
    );
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('state', { state: { objects: [], student_events: tooManyStudentEvents } }),
      ),
    ).toBeNull();

    // JSON value sanitizer bounds on widget-event
    let deep: unknown = 'leaf';
    for (let i = 0; i < WHITEBOARD_BRIDGE_JSON_MAX_DEPTH + 1; i += 1) {
      deep = { child: deep };
    }
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('widget-event', {
          event: { ...(RUNTIME['widget-event'].event as Loose), state: deep },
        }),
      ),
    ).toBeNull();

    const tooManyKeys: Record<string, number> = {};
    for (let i = 0; i < WHITEBOARD_BRIDGE_JSON_MAX_KEYS + 1; i += 1) {
      tooManyKeys[`k${i}`] = i;
    }
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('widget-event', {
          event: { ...(RUNTIME['widget-event'].event as Loose), state: tooManyKeys },
        }),
      ),
    ).toBeNull();

    const tooLongArray = Array.from({ length: WHITEBOARD_BRIDGE_JSON_MAX_ARRAY + 1 }, (_, i) => i);
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('widget-event', {
          event: { ...(RUNTIME['widget-event'].event as Loose), to: tooLongArray },
        }),
      ),
    ).toBeNull();

    // Wide + shallow tree that respects depth/keys/array caps individually but exceeds total node cap.
    const wideTree: Record<string, number[]> = {};
    const rowsNeeded = Math.ceil(WHITEBOARD_BRIDGE_JSON_MAX_NODES / 32) + 1;
    for (let i = 0; i < rowsNeeded; i += 1) {
      wideTree[`r${i}`] = Array.from({ length: 32 }, (_, j) => j);
    }
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('widget-event', {
          event: { ...(RUNTIME['widget-event'].event as Loose), state: wideTree },
        }),
      ),
    ).toBeNull();

    expect(
      parseWhiteboardRuntimeMessage(
        runtime('widget-event', {
          event: {
            ...(RUNTIME['widget-event'].event as Loose),
            result: 's'.repeat(WHITEBOARD_BRIDGE_JSON_STRING_MAX + 1),
          },
        }),
      ),
    ).toBeNull();

    expect(
      parseWhiteboardRuntimeMessage(
        runtime('widget-event', {
          event: {
            ...(RUNTIME['widget-event'].event as Loose),
            state: { ['k'.repeat(WHITEBOARD_BRIDGE_ID_MAX + 1)]: 1 },
          },
        }),
      ),
    ).toBeNull();
  });

  it('rejects prototype-pollution keys and non-plain objects at every nesting level', () => {
    const protoPolluted = JSON.parse('{"__proto__":{"polluted":true}}') as Loose;
    const ctorPolluted = JSON.parse('{"constructor":{"prototype":{"polluted":true}}}') as Loose;
    const prototypeKeyObj = JSON.parse('{"prototype":{"polluted":true}}') as Loose;
    const customProto = Object.create({ inherited: true }) as Loose;
    customProto.objects = [];

    // Widget event nested payloads
    for (const bad of [protoPolluted, ctorPolluted, prototypeKeyObj, new Map()]) {
      expect(
        parseWhiteboardRuntimeMessage(
          runtime('widget-event', {
            event: { ...(RUNTIME['widget-event'].event as Loose), state: bad },
          }),
        ),
      ).toBeNull();
      expect(
        parseWhiteboardRuntimeMessage(
          runtime('widget-event', {
            event: { ...(RUNTIME['widget-event'].event as Loose), from: { nested: bad } },
          }),
        ),
      ).toBeNull();
    }

    // Board state & snapshots
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('state', { state: JSON.parse('{"objects":[],"__proto__":{"polluted":true}}') }),
      ),
    ).toBeNull();
    expect(parseWhiteboardRuntimeMessage(runtime('state', { state: customProto }))).toBeNull();
    expect(
      parseWhiteboardRuntimeMessage(
        runtime('evidence', {
          snapshots: [{ stepId: 'step-1', state: JSON.parse('{"objects":[],"constructor":{}}') }],
        }),
      ),
    ).toBeNull();

    // Load program, widget op params & timeline
    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: {
                ...PROGRAM,
                steps: [
                  {
                    ...PROGRAM.steps[0],
                    ops: [{ op: 'widget', id: 'w1', kind: 'seasons', params: protoPolluted }],
                  },
                ],
              },
            },
          ],
        }),
      ),
    ).toBeNull();

    expect(
      parseWhiteboardHostMessage(
        host('load', {
          episodes: [
            {
              episodeId: 'ep-1',
              program: PROGRAM,
              timeline: JSON.parse('{"entries":[],"__proto__":{"polluted":true}}'),
            },
          ],
        }),
      ),
    ).toBeNull();

    // Top-level prototype-pollution key
    expect(
      parseWhiteboardHostMessage(
        JSON.parse(
          '{"channel":"kafuo-whiteboard","v":1,"kind":"pause","__proto__":{"polluted":true}}',
        ),
      ),
    ).toBeNull();

    // Verify Object.prototype was never polluted.
    expect(({} as Loose).polluted).toBeUndefined();
  });
});

it('retains bounded regions and refuses invalid crops and pointers', () => {
  const region = { x: 0.3, y: 0.1, w: 0.05, h: 0.8 };
  const load = (focus: unknown, crop: unknown) =>
    host('load', {
      episodes: [
        {
          episodeId: 'ep-1',
          program: {
            ...PROGRAM,
            steps: [
              {
                ...PROGRAM.steps[0],
                ops: [
                  { op: 'image', id: 'plot', src: 'graph', x: 50, y: 40, w: 200, h: 200, crop },
                  { op: 'laser', target: 'plot', focus },
                ],
              },
            ],
          },
        },
      ],
    });
  expect(parseWhiteboardHostMessage(load(region, region))).toEqual(load(region, region));
  for (const other of [
    { ...region, x: 1 },
    { ...region, h: 0 },
    { ...region, x: NaN },
    { ...region, url: 'x' },
  ]) {
    expect(parseWhiteboardHostMessage(load(other, region))).toBeNull();
    expect(parseWhiteboardHostMessage(load(region, other))).toBeNull();
  }
});

describe('the tables of a measured board', () => {
  const table = {
    id: 'grid',
    lines: ['grid_grid_0'],
    cells: [
      { id: 'grid_cell_0_0', row: 0, column: 0 },
      { id: 'grid_cell_0_1', row: 0, column: 1 },
    ],
    columns: [
      { left: 400, top: 200, width: 200 },
      { left: -100, top: 200, width: 500 },
    ],
    rowHeight: 80,
  };
  const room = { left: 100, width: 500, side: 'right' };
  const repeats = [{ id: 'grid', dx: 0, dy: 280 }];
  const load = (tables: unknown, changes: Loose = {}) =>
    parseWhiteboardHostMessage({
      ...envelope,
      kind: 'load',
      episodes: [
        {
          episodeId: 'ep-1',
          program: {
            ...PROGRAM,
            penGestures: true,
            guidedBoard: true,
            boardLinks: { v: 1, links: [] },
            boardView: { v: 1, width: 1600, height: 900, tops: [0], tones: [], tables },
            boardLayouts: [
              {
                width: 760,
                height: 920,
                tops: [0],
                tables,
                steps: { 'step-1': [{ x: 40, y: 100 }] },
              },
            ],
            ...changes,
          },
        },
      ],
    });

  it('keeps a plain table, one that moves in a room and one that stands in parts', () => {
    for (const tables of [[], [table], [{ ...table, room }], [{ ...table, repeats }]]) {
      const program = (load(tables) as unknown as { episodes: { program: Loose }[] }).episodes[0]!
        .program;
      expect(program.boardView).toMatchObject({ tables });
      expect(program.boardLayouts).toMatchObject([{ tables }]);
    }
  });

  it('refuses them on a board that is not guided', () => {
    const plain = { guidedBoard: undefined, boardLinks: undefined, boardLayouts: undefined };
    expect(load([table], plain)).toBeNull();
  });

  it.each([
    ['no list', table],
    ['no table', [null]],
    ['an unknown field', [{ ...table, note: 'x' }]],
    ['an id that is no name', [{ ...table, id: ' ' }]],
    ['a line without a name', [{ ...table, lines: [7] }]],
    ['ink that is named twice', [{ ...table, lines: ['grid_cell_0_0'] }]],
    ['a table without columns', [{ ...table, columns: [] }]],
    ['a column without a width', [{ ...table, columns: [table.columns[0], { left: 0, top: 0 }] }]],
    ['a column that is empty', [{ ...table, columns: [{ ...table.columns[0], width: 0 }] }]],
    ['a column with an unknown field', [{ ...table, columns: [{ ...table.columns[0], x: 1 }] }]],
    ['a cell outside its columns', [{ ...table, cells: [{ id: 'c', row: 0, column: 2 }] }]],
    ['a row that is no count', [{ ...table, cells: [{ id: 'c', row: -1, column: 0 }] }]],
    ['a cell with an unknown field', [{ ...table, cells: [{ id: 'c', row: 0, column: 0, t: 1 }] }]],
    ['a row without a height', [{ ...table, rowHeight: 0 }]],
    ['a place that is no number', [{ ...table, rowHeight: Number.NaN }]],
    ['a room that starts before the board', [{ ...table, room: { ...room, left: -1 } }]],
    ['a room that ends after the board', [{ ...table, room: { ...room, left: 1200 } }]],
    ['a room with no side', [{ ...table, room: { left: 100, width: 500 } }]],
    ['a room only for the first column', [{ ...table, room: { ...room, width: 200 } }]],
    ['a room with an unknown field', [{ ...table, room: { ...room, top: 0 } }]],
    ['a repeat of other ink', [{ ...table, repeats: [{ id: 'eq', dx: 0, dy: 280 }] }]],
    ['a repeat without a place', [{ ...table, repeats: [{ id: 'grid', dx: 0 }] }]],
    ['a repeat with an unknown field', [{ ...table, repeats: [{ ...repeats[0], text: 'x' }] }]],
  ])('refuses %s', (_name, tables) => {
    expect(load(tables)).toBeNull();
    expect(load([table], { boardView: undefined, boardLayouts: undefined })).not.toBeNull();
  });

  it('checks the room against the width of its own layout', () => {
    // It fits the main board of 1600 and not the narrow one of 760.
    const wide = [{ ...table, room: { ...room, left: 700 } }];
    const view = { v: 1, width: 1600, height: 900, tops: [0], tones: [], tables: wide };
    expect(load([table], { boardView: view })).not.toBeNull();
    expect(load(wide)).toBeNull();
  });
});
