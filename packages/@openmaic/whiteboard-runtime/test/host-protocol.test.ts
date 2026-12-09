/**
 * WB-C05 (C3): the bridge message catalogue. Every message is checked field by field, as the
 * interactive host checks its picker messages, and rebuilt from its known fields; an unknown
 * kind, a kind of the other direction and a malformed field are all dropped.
 */
import { describe, expect, it } from 'vitest';

import {
  WHITEBOARD_BRIDGE_CHANNEL,
  WHITEBOARD_BRIDGE_ID_MAX,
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
  motion: { kind: 'motion', reduced: true },
  'request-state': { kind: 'request-state', requestId: 'r-1' },
  'request-evidence': { kind: 'request-evidence', requestId: 'r-2', episodeId: 'ep-1' },
};

const RUNTIME: Record<WhiteboardRuntimeMessage['kind'], Loose> = {
  ready: { kind: 'ready' },
  loaded: { kind: 'loaded', episodeIds: ['ep-0', 'ep-1'] },
  painted: { kind: 'painted', episodeId: 'ep-1', sentenceId: null },
  'view-painted': { kind: 'view-painted', top: 450, height: 900 },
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
