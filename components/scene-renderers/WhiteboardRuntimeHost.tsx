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
import type { WhiteboardEvidenceReply } from '@/lib/whiteboard/whiteboard-evidence-capture';
import { useI18n } from '@/lib/hooks/use-i18n';

export const WHITEBOARD_IFRAME_SANDBOX = 'allow-scripts';
export type WhiteboardRuntimeCameraMessage = Extract<
  WhiteboardRuntimeMessage,
  { kind: 'camera-cue' | 'view-painted' | 'size' }
>;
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

export function whiteboardRuntimeReply(
  frame: Window | null,
  event: Pick<MessageEvent, 'source' | 'origin' | 'data'>,
): WhiteboardRuntimeMessage | null {
  if (!frame || event.source !== frame || event.origin !== 'null') return null;
  return parseWhiteboardRuntimeMessage(event.data);
}

export interface WhiteboardRuntimeEvidenceCapture {
  readonly key: string;
  readonly post: (
    episodes: readonly WhiteboardBridgeEpisode[],
    evidence: WhiteboardEvidenceReply,
  ) => Promise<void>;
}

interface WhiteboardRuntimeHostProps {
  readonly artifact: WhiteboardWebRuntimeArtifact;
  readonly episode: WhiteboardBridgeEpisode;
  readonly predecessors?: readonly WhiteboardBridgeEpisode[];
  readonly onTransport: (transport: ((message: WhiteboardHostMessage) => void) | null) => void;
  readonly onLoaded: () => void;
  readonly onPainted: (sentenceId: string | null) => void;
  readonly onCameraMessage?: (message: WhiteboardRuntimeCameraMessage) => void;
  readonly evidenceCapture?: WhiteboardRuntimeEvidenceCapture;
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
  const { artifact, episode, predecessors } = props;
  const { t } = useI18n();
  const [html, setHtml] = useState<string | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [frameRevision, setFrameRevision] = useState(0);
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
  useLayoutEffect(() => {
    latest.current = props;
    desired.current = delivery;
    if (!delivery) return;
    if (failedDelivery.current && failedDelivery.current !== delivery.key) {
      failedDelivery.current = null;
      setPhase('loading');
      setFrameRevision((revision) => revision + 1);
    } else {
      deliver.current?.(delivery);
    }
  }, [props, delivery]);

  useEffect(() => {
    let live = true;
    verifyWhiteboardRuntimeArtifact(artifact).then(
      (document) => {
        if (live) setHtml(document);
      },
      () => {
        if (live) setPhase('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [artifact]);

  useLayoutEffect(() => {
    if (!html || !available) return;
    let state: 'booting' | 'idle' | 'failed' = 'booting';
    let inFlight: PreviewDelivery | null = null;
    let attached: PreviewDelivery | null = null;
    let captureAttemptKey: string | null = null;
    let pendingCapture: {
      requestId: string;
      episodeId: string;
      deliveryKey: string;
      capture: WhiteboardRuntimeEvidenceCapture;
    } | null = null;
    let timeout: ReturnType<typeof setTimeout>;
    const send = (message: WhiteboardHostMessage) => {
      frame.current?.contentWindow?.postMessage(message, '*');
    };
    const fail = () => {
      state = 'failed';
      failedDelivery.current = desired.current?.key ?? null;
      clearTimeout(timeout);
      latest.current.onTransport(null);
      setPhase('failed');
    };
    const publish = () => {
      const current = desired.current;
      if (state !== 'idle' || inFlight || !current || attached?.key === current.key) return;
      clearTimeout(timeout);
      inFlight = current;
      timeout = setTimeout(fail, DOCUMENT_TIMEOUT_MS);
      send(current.load);
    };
    const requestEvidence = () => {
      const capture = latest.current.evidenceCapture;
      if (!capture || !attached || inFlight || attached.key !== desired.current?.key) return;
      const key = capture.key + ':' + attached.key;
      if (captureAttemptKey === key) return;
      captureAttemptKey = key;
      const requestId = crypto.randomUUID();
      const episodeId = latest.current.episode.episodeId;
      pendingCapture = { requestId, episodeId, capture, deliveryKey: attached.key };
      send(whiteboardHostMessage('request-evidence', { requestId, episodeId }));
    };
    const update = (next: PreviewDelivery) => {
      if (state === 'failed') return;
      if (!inFlight && next.key === attached?.key) {
        requestEvidence();
        return;
      }
      pendingCapture = null;
      latest.current.onTransport(null);
      setPhase('loading');
      publish();
    };
    deliver.current = update;
    setPhase('loading');
    timeout = setTimeout(fail, DOCUMENT_TIMEOUT_MS);
    const receive = (event: MessageEvent) => {
      const message = whiteboardRuntimeReply(frame.current?.contentWindow ?? null, event);
      if (!message || state === 'failed') return;
      if (message.kind === 'ready' && state === 'booting') {
        state = 'idle';
        publish();
      } else if (message.kind === 'loaded' && inFlight) {
        if (!whiteboardLoadAcknowledged(inFlight.load, message.episodeIds)) {
          fail();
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
        latest.current.onTransport((outgoing) => {
          if (state === 'idle' && !inFlight && desired.current?.key === scope.key) send(outgoing);
        });
        latest.current.onLoaded();
        setPhase('ready');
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
          pendingCapture = null;
          void capture.post(attached.load.episodes, message).catch(() => {});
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
        attached &&
        attached.key === desired.current?.key &&
        !inFlight &&
        (message.kind === 'camera-cue' ||
          message.kind === 'view-painted' ||
          message.kind === 'size')
      ) {
        latest.current.onCameraMessage?.(message);
      } else if (message.kind === 'error') {
        if (message.code === 'evidence_failed' || message.code === 'evidence_invalid') {
          pendingCapture = null;
          return;
        }
        if (message.code === 'load_failed' && inFlight && inFlight.key !== desired.current?.key) {
          inFlight = null;
          attached = null;
          publish();
        } else {
          fail();
        }
      }
    };
    window.addEventListener('message', receive);
    return () => {
      state = 'failed';
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      deliver.current = null;
      latest.current.onTransport(null);
    };
  }, [html, available, frameRevision]);

  if (!available) return <div role="status">{t('whiteboard.episodeUnavailable')}</div>;
  return (
    <div className="relative min-h-0 flex-1" data-whiteboard-host={phase}>
      {phase === 'loading' && <div role="status">{t('whiteboard.episodeLoading')}</div>}
      {phase === 'failed' && <div role="status">{t('whiteboard.episodeUnavailable')}</div>}
      {html && phase !== 'failed' && (
        <iframe
          key={frameRevision}
          ref={frame}
          title={t('whiteboard.episodeTitle')}
          srcDoc={html}
          referrerPolicy="no-referrer"
          sandbox={WHITEBOARD_IFRAME_SANDBOX}
          className={`absolute inset-0 h-full w-full border-0 ${phase === 'ready' ? '' : 'invisible'}`}
        />
      )}
    </div>
  );
}
