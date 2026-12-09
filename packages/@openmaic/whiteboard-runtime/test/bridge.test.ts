/**
 * WB-RT01: Focused unit tests for the runtime-side bridge (`src/bridge.ts`) and CLI build output.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  attachWhiteboardBridge,
  createWhiteboardBridge,
  type WhiteboardBridgeWindow,
  type WhiteboardRuntimeAdapter,
} from '../src/bridge';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardRuntimeMessage,
} from '../src/host-protocol';
import { buildDocument } from '../scripts/build-document.mjs';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const EPISODE: WhiteboardBridgeEpisode = {
  episodeId: 'ep-1',
  program: {
    episodeId: 'ep-1',
    title: 'Seasons',
    lang: 'en',
    steps: [
      {
        id: 'step-1',
        title: 'Intro',
        say: 'Earth tilts.',
        sentences: [{ id: 's-1', text: 'Earth tilts.' }],
        ops: [{ op: 'write', id: 't1', x: 40, y: 60, text: 'Earth tilts.' }],
      },
    ],
  },
  timeline: {
    formatVersion: 1,
    episodeId: 'ep-1',
    entries: [
      { kind: 'op', stepId: 'step-1', opIndex: 0, sentenceId: 's-1', startMs: 0, endMs: 400 },
    ],
  },
};

function makeFakeRuntime() {
  let widgetListener: ((raw: Record<string, unknown>) => void) | null = null;
  const calls: string[] = [];

  const adapter: WhiteboardRuntimeAdapter = {
    loadEpisodes: vi.fn(async (episodes: WhiteboardBridgeEpisode[]) => {
      calls.push(`load:${episodes.map((e) => e.episodeId).join(',')}`);
      return { episodeIds: episodes.map((e) => e.episodeId), height: 900 };
    }),
    seekTo: vi.fn(async (epId: string, sentId: string | null) => {
      calls.push(`seek:${epId}:${String(sentId)}`);
      return { height: 900 };
    }),
    playSentence: vi.fn(async (epId: string, sentId: string, reduced: boolean) => {
      calls.push(`sentence:${epId}:${sentId}:${String(reduced)}`);
      return { height: 960 };
    }),
    collectEvidence: vi.fn((epId: string) => {
      calls.push(`evidence:${epId}`);
      return {
        boxes: [{ id: 't1', x: 40, y: 60, w: 120, h: 40 }],
        lint: { hard: [], soft: [] },
        snapshots: [
          {
            stepId: 'step-1',
            state: {
              script: epId,
              atStep: 1,
              midStep: false,
              objects: [
                {
                  id: 't1',
                  type: 'write',
                  bbox: [40, 60, 120, 40] as [number, number, number, number],
                  color: 'ink',
                  step: 1,
                },
              ],
              widgets: [
                { id: 'sd', kind: 'supply-demand', params: { shift: 0 }, state: undefined },
              ],
              student_events: [],
            },
          },
        ],
      };
    }),
    getState: vi.fn(() => ({
      script: 'ep-1',
      atStep: 1,
      midStep: false,
      objects: [{ id: 't1', type: 'write', bbox: [40, 60, 120, 40], color: 'ink', step: 1 }],
      widgets: [{ id: 'sd', kind: 'supply-demand', params: { shift: 0 }, state: undefined }],
      student_events: [],
    })),
    setPaused: vi.fn((flag: boolean) => {
      calls.push(`paused:${String(flag)}`);
    }),
    setSpeed: vi.fn((rate: number) => {
      calls.push(`rate:${rate}`);
    }),
    setReducedMotion: vi.fn((flag: boolean) => {
      calls.push(`motion:${String(flag)}`);
    }),
    setView: vi.fn((top: number, height: number) => {
      calls.push(`view:${top}:${height}`);
    }),
    getBoardHeight: vi.fn(() => 900),
    onWidgetEvent: vi.fn((listener: (raw: Record<string, unknown>) => void) => {
      widgetListener = listener;
    }),
  };

  return {
    adapter,
    calls,
    fireWidgetEvent: (raw: Record<string, unknown>) => widgetListener?.(raw),
  };
}

describe('createWhiteboardBridge', () => {
  it('emits ready once and handles load, seek, sentence, clock, pause, resume, rate, motion, view, state and evidence', async () => {
    const { adapter, calls, fireWidgetEvent } = makeFakeRuntime();
    const sent: WhiteboardRuntimeMessage[] = [];
    const bridge = createWhiteboardBridge(adapter, { send: (msg) => sent.push(msg) });

    bridge.start();
    bridge.start();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'kafuo-whiteboard', v: 1, kind: 'ready' });

    await bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));
    expect(sent.slice(1)).toEqual([
      { channel: 'kafuo-whiteboard', v: 1, kind: 'loaded', episodeIds: ['ep-1'] },
      { channel: 'kafuo-whiteboard', v: 1, kind: 'size', height: 900 },
    ]);

    await bridge.receive(whiteboardHostMessage('motion', { reduced: true }));
    await bridge.receive(whiteboardHostMessage('pause', {}));
    await bridge.receive(whiteboardHostMessage('resume', {}));
    await bridge.receive(whiteboardHostMessage('rate', { rate: 1.5 }));
    await bridge.receive(whiteboardHostMessage('clock', { episodeId: 'ep-1', episodeTimeMs: 250 }));
    expect(bridge.getLastClock()).toEqual({ episodeId: 'ep-1', episodeTimeMs: 250 });

    await bridge.receive(whiteboardHostMessage('seek', { episodeId: 'ep-1', sentenceId: null }));
    await bridge.receive(
      whiteboardHostMessage('sentence', {
        episodeId: 'ep-1',
        sentenceId: 's-1',
        episodeTimeMs: 300,
      }),
    );
    expect(bridge.getLastClock()).toEqual({ episodeId: 'ep-1', episodeTimeMs: 300 });
    expect(calls).toContain('sentence:ep-1:s-1:true');

    await bridge.receive(whiteboardHostMessage('view', { top: 120, height: 900 }));
    expect(sent[sent.length - 1]).toEqual({
      channel: 'kafuo-whiteboard',
      v: 1,
      kind: 'view-painted',
      top: 120,
      height: 900,
    });

    await bridge.receive(whiteboardHostMessage('request-state', { requestId: 'st-1' }));
    const stateMsg = sent.find((m) => m.kind === 'state');
    expect(stateMsg).toMatchObject({
      kind: 'state',
      requestId: 'st-1',
      state: { episodeId: 'ep-1', atStep: 1, objects: [{ id: 't1', type: 'write' }] },
    });

    await bridge.receive(
      whiteboardHostMessage('request-evidence', { requestId: 'ev-1', episodeId: 'ep-1' }),
    );
    const evMsg = sent.find((m) => m.kind === 'evidence');
    expect(evMsg).toMatchObject({
      kind: 'evidence',
      requestId: 'ev-1',
      episodeId: 'ep-1',
      boxes: [{ id: 't1', x: 40, y: 60, w: 120, h: 40 }],
      lint: { hard: [], soft: [] },
    });

    // Upstream widget event uses `widget`; bridge maps it to `widgetId` and drops undefined fields.
    fireWidgetEvent({
      t: '12:00:00',
      widget: 'sd',
      kind: 'supply-demand',
      event: 'drag',
      param: 'demandShift',
      from: 0,
      to: 2,
      result: undefined,
      state: { price: 'up' },
    });
    const widgetMsg = sent.find((m) => m.kind === 'widget-event');
    expect(widgetMsg).toEqual({
      channel: 'kafuo-whiteboard',
      v: 1,
      kind: 'widget-event',
      episodeId: 'ep-1',
      event: {
        widgetId: 'sd',
        kind: 'supply-demand',
        event: 'drag',
        param: 'demandShift',
        from: 0,
        to: 2,
        state: { price: 'up' },
      },
    });
  });

  it('drops invalid, wrong-direction and prototype-polluting host messages without touching runtime', async () => {
    const { adapter } = makeFakeRuntime();
    const sent: WhiteboardRuntimeMessage[] = [];
    const bridge = createWhiteboardBridge(adapter, { send: (msg) => sent.push(msg) });
    bridge.start();
    sent.length = 0;

    await bridge.receive(null);
    await bridge.receive({ channel: 'other', v: 1, kind: 'pause' });
    await bridge.receive({ channel: 'kafuo-whiteboard', v: 1, kind: 'ready' });
    await bridge.receive(
      JSON.parse('{"channel":"kafuo-whiteboard","v":1,"kind":"pause","__proto__":{"p":1}}'),
    );

    expect(adapter.setPaused).not.toHaveBeenCalled();
    expect(adapter.loadEpisodes).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('emits structured error messages for unknown episodes and runtime failures', async () => {
    const { adapter } = makeFakeRuntime();
    adapter.loadEpisodes = vi.fn(async () => {
      throw new Error('boom');
    });
    const sent: WhiteboardRuntimeMessage[] = [];
    const bridge = createWhiteboardBridge(adapter, { send: (msg) => sent.push(msg) });
    bridge.start();
    sent.length = 0;

    await bridge.receive(whiteboardHostMessage('seek', { episodeId: 'missing', sentenceId: null }));
    await bridge.receive(
      whiteboardHostMessage('request-evidence', { requestId: 'ev-9', episodeId: 'missing' }),
    );
    await bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));

    expect(sent.map((m) => (m.kind === 'error' ? m.code : m.kind))).toEqual([
      'unknown_episode',
      'unknown_episode',
      'load_failed',
    ]);
  });

  it('serializes async operations in FIFO order and stops after dispose', async () => {
    const { adapter, calls } = makeFakeRuntime();
    let resolveLoad!: () => void;
    adapter.loadEpisodes = vi.fn(
      (episodes: WhiteboardBridgeEpisode[]) =>
        new Promise<{ episodeIds: string[]; height: number }>((resolve) => {
          resolveLoad = () => {
            calls.push('load:done');
            resolve({ episodeIds: episodes.map((e) => e.episodeId), height: 900 });
          };
        }),
    );

    const sent: WhiteboardRuntimeMessage[] = [];
    const bridge = createWhiteboardBridge(adapter, { send: (msg) => sent.push(msg) });
    bridge.start();

    const p1 = bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));
    const p2 = bridge.receive(
      whiteboardHostMessage('seek', { episodeId: 'ep-1', sentenceId: null }),
    );
    await Promise.resolve();
    expect(adapter.seekTo).not.toHaveBeenCalled();
    resolveLoad();
    await Promise.all([p1, p2]);

    expect(calls).toEqual(['load:done', 'seek:ep-1:null']);

    bridge.dispose();
    const countBefore = sent.length;
    await bridge.receive(whiteboardHostMessage('request-state', { requestId: 'after-dispose' }));
    expect(sent).toHaveLength(countBefore);
  });

  it('delivers the matching clock and playback controls while a sentence is still drawing', async () => {
    const { adapter } = makeFakeRuntime();
    adapter.syncClock = vi.fn();
    let finish!: () => void;
    adapter.playSentence = vi.fn(
      () =>
        new Promise<{ height: number }>((resolve) => {
          finish = () => resolve({ height: 900 });
        }),
    );
    const bridge = createWhiteboardBridge(adapter, { send: () => {} });
    await bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));

    const drawing = bridge.receive(
      whiteboardHostMessage('sentence', {
        episodeId: 'ep-1',
        sentenceId: 's-1',
        episodeTimeMs: 100,
      }),
    );
    await Promise.resolve();
    await bridge.receive(
      whiteboardHostMessage('clock', { episodeId: 'foreign', episodeTimeMs: 300 }),
    );
    await bridge.receive(whiteboardHostMessage('clock', { episodeId: 'ep-1', episodeTimeMs: 250 }));
    await bridge.receive(whiteboardHostMessage('pause', {}));
    await bridge.receive(whiteboardHostMessage('rate', { rate: 0.75 }));
    await bridge.receive(whiteboardHostMessage('resume', {}));

    expect(vi.mocked(adapter.syncClock).mock.calls).toEqual([
      ['ep-1', 100],
      ['ep-1', 250],
    ]);
    expect(vi.mocked(adapter.setPaused).mock.calls).toEqual([[true], [false]]);
    expect(adapter.setSpeed).toHaveBeenCalledWith(0.75);
    finish();
    await drawing;
  });

  it('keeps live Camera cues scoped and presents views while drawing is in flight', async () => {
    const { adapter } = makeFakeRuntime();
    type CameraListener = NonNullable<
      Parameters<NonNullable<WhiteboardRuntimeAdapter['setCameraCueListener']>>[0]
    >;
    let cameraListener: CameraListener | null = null;
    adapter.setCameraCueListener = (listener) => {
      cameraListener = listener;
    };
    let resolveDrawing!: () => void;
    adapter.playSentence = vi.fn(
      () =>
        new Promise<{ height: number }>((resolve) => {
          resolveDrawing = () => resolve({ height: 900 });
        }),
    );
    const sent: WhiteboardRuntimeMessage[] = [];
    const frames: (() => void)[] = [];
    const bridge = createWhiteboardBridge(adapter, {
      send: (msg) => sent.push(msg),
      scheduleFrame: (presented) => frames.push(presented),
    });
    const episode = structuredClone(EPISODE);
    episode.program.steps[0]!.ops[0]!.cue = { sentenceId: 's-1', text: 'Earth' };
    await bridge.receive(whiteboardHostMessage('load', { episodes: [episode] }));
    await bridge.receive(
      whiteboardHostMessage('view', { top: 10, height: 900, requestId: 'unarmed' }),
    );
    expect(adapter.setView).not.toHaveBeenCalled();
    await bridge.receive(
      whiteboardHostMessage('camera-follow', { episodeId: 'foreign', requestId: 'wrong' }),
    );
    expect(cameraListener).toBeNull();
    await bridge.receive(
      whiteboardHostMessage('camera-follow', { episodeId: 'ep-1', requestId: 'scope-1' }),
    );
    const capture = cameraListener as CameraListener | null;
    expect(capture).toBeTypeOf('function');

    const drawing = bridge.receive(
      whiteboardHostMessage('sentence', {
        episodeId: 'ep-1',
        sentenceId: 's-1',
        episodeTimeMs: 1,
      }),
    );
    await Promise.resolve();
    const cue = {
      episodeId: 'ep-1',
      stepId: 'step-1',
      opIndex: 0,
      height: 1200,
      boxes: [{ id: 't1', x: 40.5, y: 1000.25, w: 20, h: 40 }],
    };
    capture?.({ ...cue, opIndex: 1 });
    capture?.({ ...cue, episodeId: 'foreign' });
    capture?.(cue);
    expect(sent.filter(({ kind }) => kind === 'camera-cue')).toEqual([
      { kind: 'camera-cue', channel: 'kafuo-whiteboard', v: 1, requestId: 'scope-1', ...cue },
    ]);
    await bridge.receive(
      whiteboardHostMessage('view', { top: 250, height: 900, requestId: 'view-1' }),
    );
    expect(adapter.setView).toHaveBeenCalledWith(250, 900);
    frames.shift()?.();
    expect(sent.at(-1)).toMatchObject({ kind: 'view-painted', requestId: 'view-1', top: 250 });
    await bridge.receive(
      whiteboardHostMessage('view', { top: 300, height: 900, requestId: 'replaced' }),
    );
    const seeking = bridge.receive(
      whiteboardHostMessage('seek', { episodeId: 'ep-1', sentenceId: null }),
    );
    capture?.(cue);
    frames.shift()?.();
    expect(sent.filter(({ kind }) => kind === 'camera-cue')).toHaveLength(1);
    expect(sent.filter(({ kind }) => kind === 'view-painted')).toHaveLength(1);
    resolveDrawing();
    await Promise.all([drawing, seeking]);
  });

  it('cancels an active sentence on seek, drops queued stale sentences and acknowledges only the seek', async () => {
    const { adapter } = makeFakeRuntime();
    const sent: WhiteboardRuntimeMessage[] = [];
    let interrupt!: () => void;
    adapter.playSentence = vi.fn(
      () =>
        new Promise<{ height: number }>((_, reject) => {
          interrupt = () => reject(new Error('cancelled'));
        }),
    );
    const bridge = createWhiteboardBridge(adapter, { send: (message) => sent.push(message) });
    await bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));
    adapter.cancelPlayback = vi.fn(() => interrupt());
    const sentence = whiteboardHostMessage('sentence', {
      episodeId: 'ep-1',
      sentenceId: 's-1',
      episodeTimeMs: 100,
    });
    const drawing = bridge.receive(sentence);
    const stale = bridge.receive(sentence);
    await Promise.resolve();
    await bridge.receive(whiteboardHostMessage('seek', { episodeId: 'ep-1', sentenceId: null }));
    await Promise.all([drawing, stale]);

    expect(adapter.cancelPlayback).toHaveBeenCalledOnce();
    expect(adapter.playSentence).toHaveBeenCalledOnce();
    expect(sent.filter(({ kind }) => kind === 'painted' || kind === 'error')).toEqual([
      { channel: 'kafuo-whiteboard', v: 1, kind: 'painted', episodeId: 'ep-1', sentenceId: null },
    ]);
  });

  it('drops a pre-seek sentence queued behind a load that has yet to finish', async () => {
    const { adapter } = makeFakeRuntime();
    const bridge = createWhiteboardBridge(adapter, { send: () => {} });
    const loading = bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));
    const stale = bridge.receive(
      whiteboardHostMessage('sentence', {
        episodeId: 'ep-1',
        sentenceId: 's-1',
        episodeTimeMs: 100,
      }),
    );
    const seeking = bridge.receive(
      whiteboardHostMessage('seek', {
        episodeId: 'ep-1',
        sentenceId: null,
      }),
    );
    await Promise.all([loading, stale, seeking]);
    expect(adapter.playSentence).not.toHaveBeenCalled();
    expect(adapter.seekTo).toHaveBeenCalledWith('ep-1', null);
  });

  it('acknowledges only the latest seek and ignores the replaced state request', async () => {
    const { adapter } = makeFakeRuntime();
    const emitted: WhiteboardRuntimeMessage[] = [];
    const bridge = createWhiteboardBridge(adapter, { send: (message) => emitted.push(message) });
    await bridge.receive(whiteboardHostMessage('load', { episodes: [EPISODE] }));
    let completeOldSeek!: (value: { height: number }) => void;
    adapter.seekTo = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ height: number }>((resolve) => {
            completeOldSeek = resolve;
          }),
      )
      .mockResolvedValue({ height: 900 });
    adapter.cancelPlayback = vi.fn(() => completeOldSeek?.({ height: 999 }));

    const oldSeek = bridge.receive(
      whiteboardHostMessage('seek', {
        episodeId: 'ep-1',
        sentenceId: 's-1',
      }),
    );
    const staleState = bridge.receive(whiteboardHostMessage('request-state', { requestId: 'old' }));
    await Promise.resolve();
    const newSeek = bridge.receive(
      whiteboardHostMessage('seek', {
        episodeId: 'ep-1',
        sentenceId: null,
      }),
    );
    await Promise.all([oldSeek, staleState, newSeek]);

    expect(adapter.getState).not.toHaveBeenCalled();
    expect(emitted.filter(({ kind }) => kind === 'painted')).toMatchObject([
      { episodeId: 'ep-1', sentenceId: null },
    ]);
    expect(emitted).not.toContainEqual(expect.objectContaining({ kind: 'size', height: 999 }));
  });
});

describe('attachWhiteboardBridge transports', () => {
  it('enforces event.source === window.parent for iframe postMessage transport', async () => {
    const { adapter } = makeFakeRuntime();
    const listeners: Array<(event: MessageEvent) => void> = [];
    const parentPosted: unknown[] = [];
    const parent = { postMessage: (msg: unknown) => parentPosted.push(msg) };
    const win: WhiteboardBridgeWindow = {
      parent,
      addEventListener: (_type, fn) => listeners.push(fn),
      removeEventListener: (_type, fn) => {
        const idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    };

    const controller = attachWhiteboardBridge(win, adapter);
    expect(parentPosted).toEqual([{ channel: 'kafuo-whiteboard', v: 1, kind: 'ready' }]);

    // Message from foreign window must be ignored.
    listeners[0]!({
      source: {} as MessageEventSource,
      data: whiteboardHostMessage('pause', {}),
    } as MessageEvent);
    await Promise.resolve();
    expect(adapter.setPaused).not.toHaveBeenCalled();

    // Message from parent must be accepted.
    listeners[0]!({
      source: parent as unknown as MessageEventSource,
      data: whiteboardHostMessage('pause', {}),
    } as MessageEvent);
    await new Promise((r) => setTimeout(r, 0));
    expect(adapter.setPaused).toHaveBeenCalledWith(true);

    controller.dispose();
    expect(listeners).toHaveLength(0);
    expect(win.__kafuoWhiteboardReceive).toBeUndefined();
  });

  it('supports Flutter KafuoWhiteboard JavaScriptChannel and JSON string receive', async () => {
    const { adapter } = makeFakeRuntime();
    const flutterPosted: string[] = [];
    const win: WhiteboardBridgeWindow = {
      KafuoWhiteboard: { postMessage: (raw) => flutterPosted.push(raw) },
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const controller = attachWhiteboardBridge(win, adapter);
    expect(JSON.parse(flutterPosted[0]!)).toEqual({
      channel: 'kafuo-whiteboard',
      v: 1,
      kind: 'ready',
    });

    await win.__kafuoWhiteboardReceive!(JSON.stringify(whiteboardHostMessage('rate', { rate: 2 })));
    expect(adapter.setSpeed).toHaveBeenCalledWith(2);

    // Malformed JSON string must never throw.
    await expect(win.__kafuoWhiteboardReceive!('{not-json')).resolves.toBeUndefined();
    controller.dispose();
  });
});

describe('CLI build output', () => {
  it('writes the exact built document to a nested path (e.g. dist/runtime.html)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wb-rt01-'));
    try {
      const outPath = join(tmp, 'dist', 'runtime.html');
      execFileSync(process.execPath, [
        join(PACKAGE_ROOT, 'scripts', 'build-document.mjs'),
        outPath,
      ]);
      expect(readFileSync(outPath, 'utf8')).toBe(buildDocument().html);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
