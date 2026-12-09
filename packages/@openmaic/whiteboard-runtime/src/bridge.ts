/**
 * WB-RT01: Runtime-side bridge for the `kafuo-whiteboard` v1 protocol (C3).
 *
 * Receives host messages (from a Web iframe parent via `postMessage` or from a Flutter WebView
 * host via `__kafuoWhiteboardReceive`), validates every message through `parseWhiteboardHostMessage`
 * (including all R1-09 nested bounds), drives the patched upstream whiteboard player, and emits
 * allowlisted runtime messages (`ready`, `loaded`, `painted`, `view-painted`, `size`, `state`,
 * `evidence`, `widget-event`, `error`).
 *
 * Pure and dependency-free beyond `./host-protocol`. Compiled and inlined into the self-contained
 * runtime HTML document by `scripts/build-document.mjs`.
 */
import {
  WHITEBOARD_BRIDGE_TEXT_MAX,
  parseWhiteboardHostMessage,
  parseWhiteboardRuntimeMessage,
  whiteboardRuntimeMessage,
  type WhiteboardBoardState,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
  type WhiteboardLintResult,
  type WhiteboardMeasuredBox,
  type WhiteboardRuntimeMessage,
  type WhiteboardStepSnapshot,
} from './host-protocol';

/** Minimal surface the patched upstream player exposes to the bridge. */
export interface WhiteboardRuntimeAdapter {
  loadEpisodes(
    episodes: WhiteboardBridgeEpisode[],
  ): Promise<{ episodeIds: string[]; height: number }>;
  seekTo(episodeId: string, sentenceId: string | null): Promise<{ height: number }>;
  playSentence(
    episodeId: string,
    sentenceId: string,
    reducedMotion: boolean,
  ): Promise<{ height: number }>;
  collectEvidence(episodeId: string): {
    boxes: WhiteboardMeasuredBox[];
    lint: WhiteboardLintResult;
    snapshots: WhiteboardStepSnapshot[];
  };
  getState(): Record<string, unknown>;
  setPaused(paused: boolean): void;
  setSpeed(rate: number): void;
  syncClock?(episodeId: string, episodeTimeMs: number): void;
  cancelPlayback?(): void;
  setReducedMotion(reduced: boolean): void;
  setView(top: number, height: number): void;
  getBoardHeight(): number;
  onWidgetEvent(listener: (rawEvent: Record<string, unknown>) => void): void;
}

export interface WhiteboardBridgeTransport {
  send(message: WhiteboardRuntimeMessage): void;
  scheduleFrame?: (callback: () => void) => void;
}

export interface WhiteboardBridgeController {
  start(): void;
  receive(raw: unknown): Promise<void>;
  dispose(): void;
  getLastClock(): { episodeId: string; episodeTimeMs: number } | null;
}

export interface WhiteboardBridgeWindow {
  parent?: {
    postMessage(message: unknown, targetOrigin: string): void;
  } | null;
  KafuoWhiteboard?: {
    postMessage(message: string): void;
  };
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  requestAnimationFrame?: (callback: FrameRequestCallback) => number;
  __kafuoWhiteboardReceive?: (raw: unknown) => Promise<void>;
  __kafuoWhiteboardBridge?: WhiteboardBridgeController;
}

function errorMessageOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.slice(0, WHITEBOARD_BRIDGE_TEXT_MAX);
}

/** Strips explicit `undefined` properties recursively so JSON-like values pass strict checks. */
function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return value;
}

function normalizeStateForBridge(
  rawState: Record<string, unknown>,
  activeEpisodeId: string | null,
): Record<string, unknown> {
  const cleaned = stripUndefined(rawState) as Record<string, unknown>;
  if (!Array.isArray(cleaned.objects)) cleaned.objects = [];
  if (activeEpisodeId && cleaned.episodeId === undefined) {
    cleaned.episodeId = activeEpisodeId;
  }
  return cleaned;
}

/**
 * Pure controller wiring the `kafuo-whiteboard` v1 bridge to a {@link WhiteboardRuntimeAdapter}.
 * Serializes async board operations so rapid host messages never interleave.
 */
export function createWhiteboardBridge(
  runtime: WhiteboardRuntimeAdapter,
  transport: WhiteboardBridgeTransport,
): WhiteboardBridgeController {
  let disposed = false;
  let started = false;
  let reducedMotion = false;
  let activeEpisodeId: string | null = null;
  let loadedEpisodeIds: string[] = [];
  let deliveredEpisodeIds = new Set<string>();
  let lastClock: { episodeId: string; episodeTimeMs: number } | null = null;
  let playbackGeneration = 0;
  let deliveryGeneration = 0;
  let loading = false;
  let queue: Promise<void> = Promise.resolve();

  const syncClock = (episodeId: string, episodeTimeMs: number): void => {
    lastClock = { episodeId, episodeTimeMs };
    runtime.syncClock?.(episodeId, episodeTimeMs);
  };

  const emit = (message: WhiteboardRuntimeMessage): void => {
    if (disposed) return;
    const checked = parseWhiteboardRuntimeMessage(message);
    if (!checked) return;
    transport.send(checked);
  };

  const emitError = (code: string, message: string): void => {
    emit(
      whiteboardRuntimeMessage('error', {
        code,
        message: message.slice(0, WHITEBOARD_BRIDGE_TEXT_MAX),
      }),
    );
  };

  const emitSize = (height: number): void => {
    if (typeof height === 'number' && Number.isFinite(height) && height > 0) {
      emit(whiteboardRuntimeMessage('size', { height }));
    }
  };

  const scheduleFrame = (cb: () => void): void => {
    if (transport.scheduleFrame) {
      transport.scheduleFrame(cb);
    } else {
      cb();
    }
  };

  runtime.onWidgetEvent((rawEvent) => {
    if (disposed || !activeEpisodeId) return;
    const widgetId =
      typeof rawEvent.widgetId === 'string'
        ? rawEvent.widgetId
        : typeof rawEvent.widget === 'string'
          ? rawEvent.widget
          : '';
    const candidate = stripUndefined({
      widgetId,
      kind: rawEvent.kind,
      event: rawEvent.event,
      param: rawEvent.param,
      from: rawEvent.from,
      to: rawEvent.to,
      result: rawEvent.result,
      state: rawEvent.state,
    });
    const checked = parseWhiteboardRuntimeMessage({
      channel: 'kafuo-whiteboard',
      v: 1,
      kind: 'widget-event',
      episodeId: activeEpisodeId,
      event: candidate,
    });
    if (checked) transport.send(checked);
  });

  const handleParsed = async (
    msg: WhiteboardHostMessage,
    generation: number,
    delivery: number,
  ): Promise<void> => {
    if (disposed) return;

    switch (msg.kind) {
      case 'load': {
        if (delivery !== deliveryGeneration) return;
        loading = true;
        try {
          const result = await runtime.loadEpisodes(msg.episodes);
          if (delivery !== deliveryGeneration) return;
          loadedEpisodeIds = [...result.episodeIds];
          activeEpisodeId = loadedEpisodeIds[loadedEpisodeIds.length - 1] ?? null;
          lastClock = null;
          emit(whiteboardRuntimeMessage('loaded', { episodeIds: loadedEpisodeIds }));
          emitSize(result.height);
        } catch (err) {
          if (delivery === deliveryGeneration) emitError('load_failed', errorMessageOf(err));
        } finally {
          loading = false;
        }
        break;
      }

      case 'seek': {
        if (generation !== playbackGeneration) return;
        if (!loadedEpisodeIds.includes(msg.episodeId)) {
          emitError('unknown_episode', `Episode ${msg.episodeId} is not loaded`);
          return;
        }
        try {
          const result = await runtime.seekTo(msg.episodeId, msg.sentenceId);
          if (generation !== playbackGeneration) return;
          activeEpisodeId = msg.episodeId;
          lastClock = null;
          emit(
            whiteboardRuntimeMessage('painted', {
              episodeId: msg.episodeId,
              sentenceId: msg.sentenceId,
            }),
          );
          emitSize(result.height);
        } catch (err) {
          if (generation === playbackGeneration) emitError('seek_failed', errorMessageOf(err));
        }
        break;
      }

      case 'sentence': {
        if (generation !== playbackGeneration) return;
        if (!loadedEpisodeIds.includes(msg.episodeId)) {
          emitError('unknown_episode', `Episode ${msg.episodeId} is not loaded`);
          return;
        }
        try {
          activeEpisodeId = msg.episodeId;
          syncClock(msg.episodeId, msg.episodeTimeMs);
          const result = await runtime.playSentence(msg.episodeId, msg.sentenceId, reducedMotion);
          if (generation !== playbackGeneration) return;
          emit(
            whiteboardRuntimeMessage('painted', {
              episodeId: msg.episodeId,
              sentenceId: msg.sentenceId,
            }),
          );
          emitSize(result.height);
        } catch (err) {
          if (generation === playbackGeneration) emitError('sentence_failed', errorMessageOf(err));
        }
        break;
      }

      case 'clock': {
        if (msg.episodeId === activeEpisodeId) {
          syncClock(msg.episodeId, msg.episodeTimeMs);
        }
        break;
      }

      case 'pause': {
        runtime.setPaused(true);
        break;
      }

      case 'resume': {
        runtime.setPaused(false);
        break;
      }

      case 'rate': {
        runtime.setSpeed(msg.rate);
        break;
      }

      case 'view': {
        runtime.setView(msg.top, msg.height);
        scheduleFrame(() => {
          emit(whiteboardRuntimeMessage('view-painted', { top: msg.top, height: msg.height }));
        });
        break;
      }

      case 'motion': {
        reducedMotion = msg.reduced;
        runtime.setReducedMotion(msg.reduced);
        break;
      }

      case 'request-state': {
        if (generation !== playbackGeneration) return;
        try {
          const rawState = runtime.getState();
          const normalized = normalizeStateForBridge(rawState, activeEpisodeId);
          const checked = parseWhiteboardRuntimeMessage({
            channel: 'kafuo-whiteboard',
            v: 1,
            kind: 'state',
            requestId: msg.requestId,
            state: normalized,
          });
          if (!checked) {
            emitError('state_invalid', 'Board state failed protocol validation');
            return;
          }
          transport.send(checked);
        } catch (err) {
          emitError('state_failed', errorMessageOf(err));
        }
        break;
      }

      case 'request-evidence': {
        if (generation !== playbackGeneration) return;
        if (!loadedEpisodeIds.includes(msg.episodeId)) {
          emitError('unknown_episode', `Episode ${msg.episodeId} is not loaded`);
          return;
        }
        try {
          const ev = runtime.collectEvidence(msg.episodeId);
          const snapshots = ev.snapshots.map((snap) => ({
            stepId: snap.stepId,
            state: normalizeStateForBridge(
              snap.state as unknown as Record<string, unknown>,
              msg.episodeId,
            ) as unknown as WhiteboardBoardState,
          }));
          const checked = parseWhiteboardRuntimeMessage({
            channel: 'kafuo-whiteboard',
            v: 1,
            kind: 'evidence',
            requestId: msg.requestId,
            episodeId: msg.episodeId,
            boxes: ev.boxes,
            lint: ev.lint,
            snapshots,
          });
          if (!checked) {
            emitError('evidence_invalid', 'Evidence payload failed protocol validation');
            return;
          }
          transport.send(checked);
        } catch (err) {
          emitError('evidence_failed', errorMessageOf(err));
        }
        break;
      }
    }
  };

  return {
    start() {
      if (disposed || started) return;
      started = true;
      emit(whiteboardRuntimeMessage('ready', {}));
    },
    receive(raw: unknown): Promise<void> {
      if (disposed) return Promise.resolve();
      const msg = parseWhiteboardHostMessage(raw);
      if (!msg) return Promise.resolve();
      // Controls unblock an in-flight sentence. Board mutations stay serialized.
      if (
        msg.kind === 'clock' ||
        msg.kind === 'pause' ||
        msg.kind === 'resume' ||
        msg.kind === 'rate'
      ) {
        return handleParsed(msg, playbackGeneration, deliveryGeneration);
      }
      if (msg.kind === 'load') {
        deliveredEpisodeIds = new Set(msg.episodes.map(({ episodeId }) => episodeId));
        loadedEpisodeIds = [];
        activeEpisodeId = null;
        lastClock = null;
        deliveryGeneration += 1;
        playbackGeneration += 1;
        runtime.cancelPlayback?.();
      } else if (msg.kind === 'seek' && deliveredEpisodeIds.has(msg.episodeId)) {
        playbackGeneration += 1;
        // The requested seek needs the load's delivered prefix to finish first.
        if (!loading) runtime.cancelPlayback?.();
      }
      const generation = playbackGeneration;
      const delivery = deliveryGeneration;
      const next = queue.then(() => handleParsed(msg, generation, delivery));
      queue = next.catch(() => {});
      return next;
    },
    dispose() {
      disposed = true;
      playbackGeneration += 1;
      deliveryGeneration += 1;
      runtime.cancelPlayback?.();
    },
    getLastClock() {
      return lastClock ? { ...lastClock } : null;
    },
  };
}

/**
 * Attaches the bridge to a browser window (iframe parent `postMessage` or Flutter WebView
 * `KafuoWhiteboard` JavaScriptChannel) and emits `ready`.
 */
export function attachWhiteboardBridge(
  win: WhiteboardBridgeWindow,
  runtime: WhiteboardRuntimeAdapter,
): WhiteboardBridgeController {
  const send = (message: WhiteboardRuntimeMessage): void => {
    if (win.KafuoWhiteboard && typeof win.KafuoWhiteboard.postMessage === 'function') {
      win.KafuoWhiteboard.postMessage(JSON.stringify(message));
      return;
    }
    if (win.parent && win.parent !== (win as unknown)) {
      win.parent.postMessage(message, '*');
    }
  };

  const controller = createWhiteboardBridge(runtime, {
    send,
    scheduleFrame:
      typeof win.requestAnimationFrame === 'function'
        ? (cb) => {
            win.requestAnimationFrame!(() => cb());
          }
        : undefined,
  });

  const onMessage = (event: MessageEvent): void => {
    const embedded = Boolean(win.parent && win.parent !== (win as unknown));
    if (embedded && event.source !== (win.parent as unknown)) return;
    if (!embedded && event.source !== null && event.source !== (win as unknown)) return;
    void controller.receive(event.data);
  };

  win.addEventListener('message', onMessage);
  win.__kafuoWhiteboardReceive = (raw: unknown): Promise<void> => {
    if (typeof raw === 'string') {
      try {
        return controller.receive(JSON.parse(raw));
      } catch {
        return Promise.resolve();
      }
    }
    return controller.receive(raw);
  };

  const originalDispose = controller.dispose.bind(controller);
  controller.dispose = () => {
    win.removeEventListener('message', onMessage);
    delete win.__kafuoWhiteboardReceive;
    originalDispose();
  };

  win.__kafuoWhiteboardBridge = controller;
  controller.start();
  return controller;
}
