'use client';

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useReducedMotion } from 'motion/react';
import type { Scene } from '@/lib/types/stage';
import {
  createWhiteboardWebPlayer,
  validateWhiteboardWebRun,
  type WhiteboardWebAudio,
  type WhiteboardWebNarrationRun,
  type WhiteboardWebPlaybackMode,
  type WhiteboardWebPlayer,
  type WhiteboardWebRuntimeArtifact,
} from '@/lib/playback/whiteboard-episode-bridge';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { useI18n } from '@/lib/hooks/use-i18n';
import { localeDirection } from '@/lib/i18n/locales';
import { WhiteboardRuntimeHost } from './WhiteboardRuntimeHost';
import { Button } from '@/components/ui/button';

export type WhiteboardEpisodeScene = Extract<Scene, { type: 'whiteboard-episode' }>;

export interface WhiteboardEpisodePlaybackContextValue {
  readonly artifact?: WhiteboardWebRuntimeArtifact;
  readonly run: WhiteboardWebNarrationRun | undefined;
  readonly predecessors?: readonly WhiteboardBridgeEpisode[];
  readonly audio: WhiteboardWebAudio;
  readonly rate: number;
  readonly register: (player: WhiteboardWebPlayer | null) => void;
  readonly onPlayback: (mode: WhiteboardWebPlaybackMode) => void;
  readonly onSpeech: (text: string) => void;
}

export const WhiteboardEpisodePlaybackContext =
  createContext<WhiteboardEpisodePlaybackContextValue | null>(null);

export function whiteboardEpisodeForWeb(
  scene: WhiteboardEpisodeScene,
  run: WhiteboardWebNarrationRun | undefined,
): WhiteboardBridgeEpisode | null {
  const content = scene.content;
  if (content?.type !== 'whiteboard-episode' || content.formatVersion !== 1 || !content.program) {
    return null;
  }
  const load = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', {
      episodes: [
        {
          episodeId: content.program.episodeId,
          program: content.program,
          timeline: run?.timeline,
        },
      ],
    }),
  );
  return load?.kind === 'load' ? (load.episodes[0] ?? null) : null;
}

export function WhiteboardEpisodeRenderer({ scene }: { readonly scene: WhiteboardEpisodeScene }) {
  const { t, locale } = useI18n();
  const context = useContext(WhiteboardEpisodePlaybackContext);
  const episode = useMemo(
    () => whiteboardEpisodeForWeb(scene, context?.run),
    [scene, context?.run],
  );
  const validRun = context?.run && episode && validateWhiteboardWebRun(episode, context.run);
  if (!context || !episode || !validRun) {
    const empty =
      episode &&
      episode.program.steps.every(({ ops, sentences }) => !ops.length && !sentences.length);
    return (
      <div role="status">
        {t(empty ? 'whiteboard.episodeEmpty' : 'whiteboard.episodeUnavailable')}
      </div>
    );
  }
  return (
    <EpisodePlayer
      key={scene.stageId}
      episode={episode}
      context={context}
      rtl={localeDirection(locale) === 'rtl'}
    />
  );
}

function EpisodePlayer({
  context,
  episode,
  rtl,
}: {
  readonly context: WhiteboardEpisodePlaybackContextValue;
  readonly episode: WhiteboardBridgeEpisode;
  readonly rtl: boolean;
}) {
  const { t } = useI18n();
  const transport = useRef<((message: WhiteboardHostMessage) => void) | null>(null);
  const latest = useRef(context);
  useLayoutEffect(() => {
    latest.current = context;
  }, [context]);
  const player = useRef<WhiteboardWebPlayer | null>(null);
  const [mode, setMode] = useState<WhiteboardWebPlaybackMode>('idle');
  const [audioFailed, setAudioFailed] = useState(false);
  const [auto, setAuto] = useState(true);
  const reduced = useReducedMotion() === true;
  const { run, audio } = context;

  useLayoutEffect(() => {
    if (!run) return;
    setAudioFailed(false);
    setAuto(true);
    setMode('idle');
    const controller = createWhiteboardWebPlayer({
      episode,
      run,
      audio,
      send: (message) => transport.current?.(message),
      onPlayback: (next) => {
        setMode(next);
        latest.current.onPlayback(next);
      },
      onSentence: (_id, text) => latest.current.onSpeech(text),
      onAudioFailure: () => setAudioFailed(true),
    });
    player.current = controller;
    latest.current.register(controller);
    return () => {
      controller.destroy();
      latest.current.register(null);
      player.current = null;
    };
  }, [audio, episode, run]);

  useEffect(() => player.current?.setReducedMotion(reduced), [reduced, episode]);
  useEffect(() => player.current?.setRate(context.rate), [context.rate, episode]);

  const playPause = () => {
    setAudioFailed(false);
    player.current?.playPause();
  };
  return (
    <div className="flex h-full flex-col" dir={rtl ? 'rtl' : 'ltr'}>
      {context.artifact ? (
        <WhiteboardRuntimeHost
          key={context.artifact.sha256}
          artifact={context.artifact}
          episode={episode}
          predecessors={context.predecessors}
          onTransport={(send) => {
            transport.current = send;
          }}
          onLoaded={() => player.current?.reattachBoard()}
          onPainted={(sentenceId) => player.current?.painted(sentenceId)}
        />
      ) : (
        <div role="status" className="flex-1">
          {t('whiteboard.episodeUnavailable')}
        </div>
      )}
      {audioFailed && <div role="status">{t('whiteboard.episodeAudioUnavailable')}</div>}
      <div className="flex flex-wrap items-center gap-2 p-2">
        <Button type="button" variant="secondary" size="sm" onClick={playPause}>
          {t(mode === 'playing' ? 'whiteboard.episodePause' : 'whiteboard.episodePlay')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => player.current?.next()}
          disabled={mode === 'finished'}
        >
          {t('whiteboard.episodeNext')}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => player.current?.restart()}>
          {t('whiteboard.episodeRestart')}
        </Button>
        {run?.canFinish && (
          <Button type="button" variant="ghost" size="sm" onClick={() => player.current?.finish()}>
            {t('whiteboard.episodeFinish')}
          </Button>
        )}
        <label className="flex items-center gap-1 text-sm">
          <input
            type="checkbox"
            checked={auto}
            onChange={(event) => {
              setAuto(event.target.checked);
              player.current?.setAuto(event.target.checked);
            }}
          />
          {t('whiteboard.episodeAuto')}
        </label>
      </div>
    </div>
  );
}
