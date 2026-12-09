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
import { useI18n } from '@/lib/hooks/use-i18n';

export const WHITEBOARD_IFRAME_SANDBOX = 'allow-scripts';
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

interface WhiteboardRuntimeHostProps {
  readonly artifact: WhiteboardWebRuntimeArtifact;
  readonly episode: WhiteboardBridgeEpisode;
  readonly onTransport: (transport: ((message: WhiteboardHostMessage) => void) | null) => void;
  readonly onLoaded: () => void;
  readonly onPainted: (sentenceId: string | null) => void;
}

export function WhiteboardRuntimeHost(props: WhiteboardRuntimeHostProps) {
  const { artifact, episode } = props;
  const { t } = useI18n();
  const [html, setHtml] = useState<string | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const load = useMemo(
    () => parseWhiteboardHostMessage(whiteboardHostMessage('load', { episodes: [episode] })),
    [episode],
  );
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  }, [props]);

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
    if (!html || !load) return;
    let state: 'ready' | 'loaded' | 'playing' | 'failed' = 'ready';
    const send = (message: WhiteboardHostMessage) => {
      frame.current?.contentWindow?.postMessage(message, '*');
    };
    const fail = () => {
      state = 'failed';
      clearTimeout(timeout);
      latest.current.onTransport(null);
      setPhase('failed');
    };
    const timeout = setTimeout(fail, DOCUMENT_TIMEOUT_MS);
    const receive = (event: MessageEvent) => {
      const message = whiteboardRuntimeReply(frame.current?.contentWindow ?? null, event);
      if (!message || state === 'failed') return;
      if (message.kind === 'ready' && state === 'ready') {
        state = 'loaded';
        send(load);
      } else if (message.kind === 'loaded' && state === 'loaded') {
        if (message.episodeIds.length !== 1 || message.episodeIds[0] !== episode.episodeId) {
          fail();
          return;
        }
        state = 'playing';
        clearTimeout(timeout);
        latest.current.onTransport(send);
        latest.current.onLoaded();
        setPhase('ready');
      } else if (
        message.kind === 'painted' &&
        state === 'playing' &&
        message.episodeId === episode.episodeId
      ) {
        latest.current.onPainted(message.sentenceId);
      } else if (message.kind === 'error') fail();
    };
    window.addEventListener('message', receive);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      latest.current.onTransport(null);
    };
  }, [episode.episodeId, html, load]);

  if (!load) return <div role="status">{t('whiteboard.episodeUnavailable')}</div>;
  return (
    <div className="relative min-h-0 flex-1" data-whiteboard-host={phase}>
      {phase === 'loading' && <div role="status">{t('whiteboard.episodeLoading')}</div>}
      {phase === 'failed' && <div role="status">{t('whiteboard.episodeUnavailable')}</div>}
      {html && phase !== 'failed' && (
        <iframe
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
