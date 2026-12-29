'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  parseWhiteboardHostMessage,
  parseWhiteboardRuntimeMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { WhiteboardWebRuntimeArtifact } from '@/lib/playback/whiteboard-episode-bridge';
import { withActiveEvidence } from '@/lib/whiteboard/whiteboard-active-evidence';
import type { WhiteboardEvidenceReply } from '@/lib/whiteboard/whiteboard-evidence-capture';
import {
  observeVerifiedWhiteboardDocument,
  readWhiteboardSentenceObservation,
} from '@/lib/whiteboard/whiteboard-sentence-observation';
import {
  reportWhiteboardEpisodeFailure,
  whiteboardRuntimeFailure,
  type WhiteboardEpisodeFailureCode,
  type WhiteboardEpisodeFailureScope,
} from '@/lib/whiteboard/whiteboard-episode-failure';

export const WHITEBOARD_IFRAME_SANDBOX = 'allow-scripts';
export type WhiteboardRuntimeCameraMessage = Extract<
  WhiteboardRuntimeMessage,
  { kind: 'camera-cue' | 'view-painted' | 'size' }
>;
export type WhiteboardRuntimeTraced = Extract<WhiteboardRuntimeMessage, { kind: 'traced' }>;
export type WhiteboardWidgetTransport = {
  readonly deliveryRef: object;
  readonly send: (message: WhiteboardHostMessage) => void;
};
export type WhiteboardWidgetEvent = Extract<WhiteboardRuntimeMessage, { kind: 'widget-event' }>;
const DOCUMENT_TIMEOUT_MS = 8000;
const RUNTIME_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'font-src data:',
  'img-src data:',
  "connect-src 'none'",
  "media-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/** Verify the canonical shared bytes before adding Web sandbox policy. */
export async function verifyWhiteboardRuntimeArtifact(
  artifact: WhiteboardWebRuntimeArtifact,
): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(artifact.sha256) || !artifact.html.startsWith('<!DOCTYPE html>\n')) {
    throw new Error('Invalid whiteboard runtime artifact');
  }
  const bytes = new TextEncoder().encode(artifact.html);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== artifact.sha256 || !artifact.html.includes('<head>')) {
    throw new Error('Whiteboard runtime artifact mismatch');
  }
  return artifact.html.replace(
    '<head>',
    '<head><meta http-equiv="Content-Security-Policy" content="' + RUNTIME_POLICY + '">',
  );
}

// Keep the outer page stable when the camera fits a slightly taller diagram.
// Padding belongs to the web viewport, never to the authored SVG or exported ink.
export function frameWebBoard(verifiedDocument: string, measured = false): string {
  // A measured board was placed for this window. It fills the window at one fixed scale.
  if (measured)
    return verifiedDocument.replace(
      '</head>',
      `<style>
.boardonly { background: #fffefa; }
.boardonly #wrap { box-sizing: border-box; height: 100dvh; padding: 0 !important; }
.boardonly #frame { box-sizing: border-box; height: 100%; }
.boardonly #frame > svg#board { display: block; width: 100%; height: 100%; aspect-ratio: auto; max-height: none; }
</style></head>`,
    );
  return verifiedDocument.replace(
    '</head>',
    `<style>
.boardonly #wrap { box-sizing: border-box; height: 100dvh; padding-block: 0 !important; }
.boardonly #frame { box-sizing: border-box; height: 100%; display: grid; place-items: center; }
.boardonly #frame > svg#board {
  box-sizing: border-box;
  aspect-ratio: 16 / 9;
  width: min(100%, calc((100dvh - 2px) * 16 / 9));
  max-height: 100%;
  height: auto;
  padding: clamp(8px, 2%, 24px);
}
</style></head>`,
  );
}

export function whiteboardRuntimeReply(
  frame: Window | null,
  event: Pick<MessageEvent, 'source' | 'origin' | 'data'>,
): WhiteboardRuntimeMessage | null {
  if (!frame || event.source !== frame || event.origin !== 'null') return null;
  return parseWhiteboardRuntimeMessage(event.data);
}

export interface WhiteboardRuntimeEvidenceCapture {
  readonly key: string;
  readonly retry?: () => void;
  readonly post: (
    episodes: readonly WhiteboardBridgeEpisode[],
    evidence: WhiteboardEvidenceReply,
  ) => Promise<void>;
}

interface WhiteboardRuntimeHostProps {
  readonly artifact: WhiteboardWebRuntimeArtifact;
  readonly t: (key: string) => string;
  readonly episode: WhiteboardBridgeEpisode;
  readonly predecessors?: readonly WhiteboardBridgeEpisode[];
  readonly failureScope: WhiteboardEpisodeFailureScope;
  readonly onTransport: (transport: ((message: WhiteboardHostMessage) => void) | null) => void;
  readonly onLoaded: () => void;
  readonly onPainted: (sentenceId: string | null) => void;
  readonly onObservedSentence?: (sentenceId: string | null) => void;
  readonly onFailure?: () => void;
  readonly onCameraMessage?: (message: WhiteboardRuntimeCameraMessage) => void;
  readonly onWidgetTransport?: (transport: WhiteboardWidgetTransport | null) => void;
  readonly onWidgetEvent?: (message: WhiteboardWidgetEvent, deliveryRef: object) => void;
  readonly evidenceCapture?: WhiteboardRuntimeEvidenceCapture;
  /** The delivery is placed for this window (`useMeasuredBoard`). */
  readonly measured?: boolean;
  readonly onTraced?: (message: WhiteboardRuntimeTraced) => void;
}

type LoadMessage = Extract<WhiteboardHostMessage, { kind: 'load' }>;

/** The trusted preview supplies earlier episodes in authored order. */
export function whiteboardPreviewLoad(
  episode: WhiteboardBridgeEpisode,
  predecessors?: readonly WhiteboardBridgeEpisode[],
): LoadMessage | null {
  const load = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', { episodes: [...(predecessors ?? []), episode] }),
  );
  return load?.kind === 'load' ? load : null;
}

export function whiteboardLoadAcknowledged(load: LoadMessage, episodeIds: readonly string[]) {
  return (
    episodeIds.length === load.episodes.length &&
    load.episodes.every(({ episodeId }, index) => episodeIds[index] === episodeId)
  );
}

export function whiteboardEvidenceAcknowledged(
  expected: { requestId: string; episodeId: string },
  reply: WhiteboardEvidenceReply,
): boolean {
  return reply.requestId === expected.requestId && reply.episodeId === expected.episodeId;
}

interface PreviewDelivery {
  readonly load: LoadMessage;
  readonly key: string;
}

export function WhiteboardRuntimeHost(props: WhiteboardRuntimeHostProps) {
  const { artifact, episode, predecessors, t, measured = false } = props;
  const { html: artifactHtml, sha256 } = artifact;
  const [verified, setVerified] = useState<{
    html: string;
    sha256: string;
    document: string;
  } | null>(null);
  const observed = Boolean(props.onObservedSentence);
  const verifiedDocument =
    verified?.html === artifactHtml && verified.sha256 === sha256 ? verified.document : null;
  const verifiedHtml = useMemo(
    () => verifiedDocument && frameWebBoard(withActiveEvidence(verifiedDocument), measured),
    [verifiedDocument, measured],
  );
  const html = useMemo(
    () =>
      verifiedHtml && observed ? observeVerifiedWhiteboardDocument(verifiedHtml) : verifiedHtml,
    [observed, verifiedHtml],
  );
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [frameRevision, setFrameRevision] = useState(0);
  const [evidenceFailure, setEvidenceFailure] = useState<string | null>(null);
  const delivery = useMemo(() => {
    const load = whiteboardPreviewLoad(episode, predecessors);
    return load && { load, key: JSON.stringify(load) };
  }, [episode, predecessors]);
  const available = delivery !== null;
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  const desired = useRef(delivery);
  const deliver = useRef<((next: PreviewDelivery) => void) | null>(null);
  const failedDelivery = useRef<string | null>(null);
  const invalidDelivery = useRef<WhiteboardEpisodeFailureScope | null>(null);
  useLayoutEffect(() => {
    latest.current = props;
    desired.current = delivery;
    if (!delivery) {
      const scope = props.failureScope;
      if (
        invalidDelivery.current?.sceneId !== scope.sceneId ||
        invalidDelivery.current?.stageId !== scope.stageId ||
        invalidDelivery.current?.episodeId !== scope.episodeId
      ) {
        invalidDelivery.current = scope;
        props.onFailure?.();
        reportWhiteboardEpisodeFailure('invalid_delivery', scope);
      }
      return;
    }
    invalidDelivery.current = null;
    if (failedDelivery.current && failedDelivery.current !== delivery.key) {
      queueMicrotask(() => {
        if (!failedDelivery.current || desired.current?.key !== delivery.key) return;
        failedDelivery.current = null;
        setPhase('loading');
        setFrameRevision((revision) => revision + 1);
      });
    } else {
      deliver.current?.(delivery);
    }
  }, [props, delivery]);

  useEffect(() => {
    let pending = true;
    queueMicrotask(() => {
      if (pending) setPhase('loading');
    });
    const finishVerification = () => {
      if (!pending) return false;
      pending = false;
      clearTimeout(timeout);
      return true;
    };
    const reject = (code: 'artifact_invalid' | 'artifact_verification_timeout') => {
      if (!finishVerification()) return;
      setPhase('failed');
      latest.current.onFailure?.();
      reportWhiteboardEpisodeFailure(code, latest.current.failureScope);
    };
    const timeout = setTimeout(() => reject('artifact_verification_timeout'), DOCUMENT_TIMEOUT_MS);
    verifyWhiteboardRuntimeArtifact({ html: artifactHtml, sha256 }).then(
      (document) => {
        if (finishVerification()) setVerified({ html: artifactHtml, sha256, document });
      },
      () => reject('artifact_invalid'),
    );
    return () => {
      finishVerification();
    };
  }, [artifactHtml, sha256]);

  useLayoutEffect(() => {
    if (!html || !available) return;
    const element = frame.current;
    const frameWindow = element?.contentWindow;
    if (!element || !frameWindow) return;
    let state: 'booting' | 'idle' | 'failed' = 'booting';
    let inFlight: PreviewDelivery | null = null;
    let attached: PreviewDelivery | null = null;
    let captureAttempt: { key: string; delivery: PreviewDelivery } | null = null;
    let evidenceTimeout: ReturnType<typeof setTimeout> | undefined;
    const sentenceTickets = new Map<string, { episodeId: string; sentenceId: string }>();
    const resetObservation = () => {
      sentenceTickets.clear();
      latest.current.onObservedSentence?.(null);
    };
    let pendingCapture: {
      requestId: string;
      episodeId: string;
      deliveryKey: string;
      capture: WhiteboardRuntimeEvidenceCapture;
    } | null = null;
    const clearCapture = () => {
      clearTimeout(evidenceTimeout);
      pendingCapture = null;
    };
    const captureFailed = (attempt: typeof captureAttempt) => {
      // A late reply from an old iframe must never interrupt the new selection.
      if (
        attempt &&
        attempt === captureAttempt &&
        attempt.delivery === attached &&
        attempt.delivery.key === desired.current?.key &&
        attempt.key === latest.current.evidenceCapture?.key
      ) {
        clearCapture();
        setEvidenceFailure(attempt.key);
      }
    };
    let timeout: ReturnType<typeof setTimeout>;
    const conceal = () => {
      element.style.visibility = 'hidden';
      element.inert = true;
    };
    const retire = () => {
      if (state === 'failed') return;
      state = 'failed';
      resetObservation();
      // Stop exposing the previous surface before React commits its removal.
      conceal();
      clearCapture();
      captureAttempt = null;
      inFlight = null;
      attached = null;
      clearTimeout(timeout);
      latest.current.onTransport(null);
      latest.current.onWidgetTransport?.(null);
    };
    const fail = (code: WhiteboardEpisodeFailureCode) => {
      if (state === 'failed') return;
      failedDelivery.current = desired.current?.key ?? null;
      retire();
      setPhase('failed');
      latest.current.onFailure?.();
      reportWhiteboardEpisodeFailure(code, latest.current.failureScope);
    };
    const send = (message: WhiteboardHostMessage) => {
      try {
        if (message.kind === 'load' || message.kind === 'seek') resetObservation();
        if (message.kind === 'sentence' && observed) {
          const ticket = crypto.randomUUID();
          sentenceTickets.set(ticket, {
            episodeId: message.episodeId,
            sentenceId: message.sentenceId,
          });
          frameWindow.postMessage({ ...message, observationTicket: ticket }, '*');
        } else frameWindow.postMessage(message, '*');
      } catch {
        fail('transport_failed');
      }
    };
    const restartFrame = () => {
      retire();
      setFrameRevision((revision) => revision + 1);
    };
    const publish = () => {
      const current = desired.current;
      if (state !== 'idle' || inFlight || !current || attached?.key === current.key) return;
      clearTimeout(timeout);
      inFlight = current;
      timeout = setTimeout(() => {
        if (current.key === desired.current?.key) fail('load_timeout');
        else restartFrame();
      }, DOCUMENT_TIMEOUT_MS);
      send(current.load);
    };
    const requestEvidence = () => {
      const capture = latest.current.evidenceCapture;
      if (!capture || !attached || inFlight || attached.key !== desired.current?.key) return;
      if (captureAttempt?.key === capture.key && captureAttempt.delivery === attached) return;
      clearCapture();
      const attempt = { key: capture.key, delivery: attached };
      captureAttempt = attempt;
      setEvidenceFailure(null);
      const requestId = crypto.randomUUID();
      const episodeId = latest.current.episode.episodeId;
      pendingCapture = { requestId, episodeId, capture, deliveryKey: attached.key };
      evidenceTimeout = setTimeout(() => captureFailed(attempt), DOCUMENT_TIMEOUT_MS);
      send(whiteboardHostMessage('request-evidence', { requestId, episodeId }));
    };
    const update = (next: PreviewDelivery) => {
      if (state === 'failed') return;
      if (!inFlight && next.key === attached?.key) {
        requestEvidence();
        return;
      }
      clearCapture();
      captureAttempt = null;
      conceal();
      latest.current.onTransport(null);
      latest.current.onWidgetTransport?.(null);
      setPhase('loading');
      publish();
    };
    deliver.current = update;
    conceal();
    queueMicrotask(() => {
      if (state === 'booting') setPhase('loading');
    });
    timeout = setTimeout(() => fail('bootstrap_timeout'), DOCUMENT_TIMEOUT_MS);
    const handle = (message: WhiteboardRuntimeMessage) => {
      if (message.kind === 'ready' && state === 'booting') {
        state = 'idle';
        publish();
      } else if (message.kind === 'loaded' && inFlight) {
        if (!whiteboardLoadAcknowledged(inFlight.load, message.episodeIds)) {
          fail('load_ack_mismatch');
          return;
        }
        clearTimeout(timeout);
        attached = inFlight;
        inFlight = null;
        // A selection can change while the opaque iframe is rebuilding. Only the
        // latest exact delivery may expose transport or notify its audio player.
        if (attached.key !== desired.current?.key) {
          publish();
          return;
        }
        const scope = attached;
        const transport = (outgoing: WhiteboardHostMessage) => {
          if (state === 'idle' && !inFlight && desired.current?.key === scope.key) send(outgoing);
        };
        latest.current.onTransport(transport);
        latest.current.onWidgetTransport?.({ deliveryRef: scope, send: transport });
        element.style.removeProperty('visibility');
        element.inert = false;
        setPhase('ready');
        latest.current.onLoaded();
        requestEvidence();
      } else if (message.kind === 'evidence') {
        if (
          pendingCapture &&
          attached &&
          !inFlight &&
          pendingCapture.deliveryKey === attached.key &&
          attached.key === desired.current?.key &&
          pendingCapture.capture.key === latest.current.evidenceCapture?.key &&
          whiteboardEvidenceAcknowledged(pendingCapture, message)
        ) {
          const { capture } = pendingCapture;
          const attempt = captureAttempt;
          clearCapture();
          void capture.post(attached.load.episodes, message).catch(() => captureFailed(attempt));
        }
      } else if (
        message.kind === 'painted' &&
        attached &&
        !inFlight &&
        attached.key === desired.current?.key &&
        message.episodeId === latest.current.episode.episodeId
      ) {
        latest.current.onPainted(message.sentenceId);
      } else if (
        message.kind === 'widget-event' &&
        attached &&
        !inFlight &&
        attached.key === desired.current?.key &&
        message.episodeId === latest.current.episode.episodeId
      ) {
        latest.current.onWidgetEvent?.(message, attached);
      } else if (
        message.kind === 'traced' &&
        attached &&
        !inFlight &&
        attached.key === desired.current?.key &&
        message.episodeId === latest.current.episode.episodeId
      ) {
        latest.current.onTraced?.(message);
      } else if (
        attached &&
        attached.key === desired.current?.key &&
        !inFlight &&
        (message.kind === 'camera-cue' ||
          message.kind === 'view-painted' ||
          message.kind === 'size')
      ) {
        latest.current.onCameraMessage?.(message);
      } else if (message.kind === 'error') {
        if (message.code === 'semantic_target_failed') {
          // The runtime refuses an unavailable or late exact gesture. The
          // narration media clock must continue; keep a review diagnostic.
          reportWhiteboardEpisodeFailure('semantic_target_failed', latest.current.failureScope);
          return;
        }
        const code = whiteboardRuntimeFailure(message.code);
        if (!code) {
          if (pendingCapture) captureFailed(captureAttempt);
          return;
        }
        if (code === 'load_failed' && inFlight && inFlight.key !== desired.current?.key) {
          restartFrame();
          return;
        }
        // Playback cannot be sent for a pending delivery. Its errors can only
        // belong to the previously attached, already hidden surface.
        if ((code === 'seek_failed' || code === 'sentence_failed') && inFlight) return;
        fail(code);
      }
    };
    const receive = (event: MessageEvent) => {
      if (state === 'failed') return;
      if (
        observed &&
        event.source === frameWindow &&
        event.origin === 'null' &&
        attached &&
        attached.key === desired.current?.key &&
        !inFlight
      ) {
        const observedSentence = readWhiteboardSentenceObservation(event.data);
        if (observedSentence) {
          const pending = sentenceTickets.get(observedSentence.ticket);
          sentenceTickets.delete(observedSentence.ticket);
          if (
            pending?.episodeId === observedSentence.episodeId &&
            pending.sentenceId === observedSentence.sentenceId
          )
            latest.current.onObservedSentence?.(observedSentence.sentenceId);
          return;
        }
      }
      const message = whiteboardRuntimeReply(frameWindow, event);
      if (!message) return;
      try {
        handle(message);
      } catch {
        fail('host_render_failed');
      }
    };
    const documentError = () => fail('document_error');
    element.addEventListener('error', documentError);
    window.addEventListener('message', receive);
    // Install the listener before navigation. A fast local document can signal
    // readiness before React runs the parent layout effect.
    if (element.srcdoc !== html) element.srcdoc = html;
    return () => {
      retire();
      element.removeEventListener('error', documentError);
      window.removeEventListener('message', receive);
      deliver.current = null;
    };
  }, [html, available, frameRevision, observed]);

  if (!available) return <div role="status">{t('whiteboard.episodeUnavailable')}</div>;
  return (
    <div className="relative min-h-0 flex-1" data-whiteboard-host={phase}>
      {phase === 'loading' && <div role="status">{t('whiteboard.episodeLoading')}</div>}
      {phase === 'failed' && <div role="status">{t('whiteboard.episodeUnavailable')}</div>}
      {phase === 'ready' && evidenceFailure === props.evidenceCapture?.key && (
        <div
          role="alert"
          className="absolute inset-x-2 top-2 z-10 mx-auto flex w-fit items-center gap-3 rounded-md border bg-background px-3 py-2 text-sm shadow"
        >
          {t('whiteboard.evidenceSaveFailed')}
          {props.evidenceCapture.retry && (
            <button type="button" className="underline" onClick={props.evidenceCapture.retry}>
              {t('common.retry')}
            </button>
          )}
        </div>
      )}
      {html && phase !== 'failed' && (
        <iframe
          key={frameRevision}
          ref={frame}
          title={t('whiteboard.episodeTitle')}
          referrerPolicy="no-referrer"
          sandbox={WHITEBOARD_IFRAME_SANDBOX}
          className={`absolute inset-0 h-full w-full border-0 ${phase === 'ready' ? '' : 'invisible'}`}
        />
      )}
    </div>
  );
}
