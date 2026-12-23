'use client';

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import {
  WhiteboardRuntimeHost,
  type WhiteboardRuntimeCameraMessage,
} from '@/components/scene-renderers/WhiteboardRuntimeHost';
import {
  buildResumeMessage,
  buildSeekMessage,
  type WhiteboardWebRuntimeArtifact,
} from '@/lib/playback/whiteboard-episode-bridge';
import type { WhiteboardReplayAudio } from '@/lib/playback/whiteboard-replay-audio';
import {
  createWhiteboardReplay,
  type WhiteboardReplay,
  type WhiteboardReplayEnd,
  type WhiteboardReplayMaterial,
  type WhiteboardReplaySegment,
} from '@/lib/playback/whiteboard-step-replay';
import { whiteboardCameraPrograms } from '@/lib/whiteboard/whiteboard-camera-programs';
import { createWhiteboardEpisodeCamera } from '@/lib/whiteboard/whiteboard-episode-camera';
import type { WhiteboardEpisodeFailureScope } from '@/lib/whiteboard/whiteboard-episode-failure';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeBoardLink,
  type WhiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { BoardScroll, type BoardSlideStart } from './BoardScroll';
import { boardPan, movesSideways } from './use-board-trace';
import type { MeasuredBoard } from './use-measured-board';

/** The longest wait for a loaded page to paint its first view. */
const REVEAL_TIMEOUT_MS = 1000;

/** What to look at again. `still` shows the board as it was, with one source framed. */
export type BoardReviewRequest =
  | {
      readonly kind: 'replay';
      readonly segments: readonly WhiteboardReplaySegment[];
      /** Open it without sound: the lesson was paused when the learner moved. */
      readonly paused?: boolean;
    }
  | {
      readonly kind: 'still';
      readonly atMs: number;
      readonly source: WhiteboardBridgeBoardLink['sources'][number];
    };

export interface BoardReviewControls {
  playPause(): void;
  pause(): void;
  seek(segments: readonly WhiteboardReplaySegment[]): void;
}

/**
 * An earlier, already released part of the lesson on its own board with its own sound. The
 * lesson's board, recording, camera and hold are not touched, so nothing here can finish a
 * step, answer a question or move the learner's saved place.
 */
export function BoardReview({
  ref,
  request,
  artifact,
  board,
  material,
  audio,
  rate,
  reduced,
  label,
  t,
  failureScope,
  onTime,
  onSentence,
  onPlaying,
  onInterrupted,
  onEnd,
}: {
  readonly ref?: Ref<BoardReviewControls>;
  readonly request: BoardReviewRequest;
  readonly artifact: WhiteboardWebRuntimeArtifact;
  readonly board: MeasuredBoard;
  readonly material: WhiteboardReplayMaterial;
  readonly audio: WhiteboardReplayAudio;
  readonly rate: number;
  readonly reduced: boolean;
  readonly label: string;
  readonly t: (key: string) => string;
  readonly failureScope: WhiteboardEpisodeFailureScope;
  readonly onTime: (ms: number) => void;
  readonly onSentence: (sentenceId: string) => void;
  readonly onPlaying: (playing: boolean) => void;
  readonly onInterrupted: () => void;
  readonly onEnd: (end: WhiteboardReplayEnd) => void;
}) {
  const episode = useMemo(
    () => ({ ...board.episode, timeline: material.timeline }),
    [board.episode, material.timeline],
  );
  const { viewHeight } = board.size;
  const now = { onTime, onSentence, onPlaying, onInterrupted, onEnd, rate, request, viewHeight };
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  });
  const transport = useRef<((message: WhiteboardHostMessage) => void) | null>(null);
  const camera = useRef<ReturnType<typeof createWhiteboardEpisodeCamera> | null>(null);
  const replay = useRef<WhiteboardReplay | null>(null);
  /** What the learner asked for while the page was still opening. */
  const waits = useRef(request.kind !== 'still' && request.paused);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const lastView = useRef<string | undefined>(undefined);
  const shownTop = useRef(0);
  const playing = useRef(false);
  const windows = useMemo(() => material.clips.flatMap((clip) => clip.windows), [material]);

  const send = (message: WhiteboardHostMessage) => {
    transport.current?.(message);
    if (message.kind === 'seek')
      camera.current?.start(
        'episodeTimeMs' in message ? message.episodeTimeMs : 0,
        message.sentenceId,
      );
  };
  const showStill = (still: Extract<BoardReviewRequest, { kind: 'still' }>) => {
    const window = windows.findLast(({ startMs }) => startMs <= still.atMs) ?? windows[0]!;
    const { episodeId } = episode;
    send(whiteboardHostMessage('motion', { reduced: true }));
    const seek = buildSeekMessage(episodeId, window.sentenceId, still.atMs);
    if (seek) send(seek);
    send(buildResumeMessage());
    send(whiteboardHostMessage('pause', {}));
    send(
      whiteboardHostMessage('trace', {
        requestId: crypto.randomUUID(),
        episodeId,
        action: 'show',
        source: still.source,
      }),
    );
  };
  const attachCamera = () => {
    camera.current?.dispose();
    camera.current = null;
    const programs = whiteboardCameraPrograms(episode, board.predecessors);
    const post = transport.current;
    if (!programs || !post) return;
    camera.current = createWhiteboardEpisodeCamera({
      episode,
      programs,
      send: (message) => {
        if (message.kind === 'view') lastView.current = message.requestId;
        post(message);
      },
      onView: ({ top }) => {
        shownTop.current = top;
      },
      viewHeight: latest.current.viewHeight,
    });
    camera.current.start();
  };
  /** Start, or continue on a rebuilt board. The sound goes on through a rotation. */
  const show = () => {
    attachCamera();
    const now = latest.current.request;
    if (now.kind === 'still') {
      showStill(now);
      return;
    }
    if (replay.current) {
      replay.current.reattachBoard();
      return;
    }
    send(whiteboardHostMessage('motion', { reduced }));
    const created = createWhiteboardReplay({
      episodeId: episode.episodeId,
      material,
      segments: now.segments,
      audio,
      rate: latest.current.rate,
      paused: waits.current,
      send,
      onTime: (ms) => {
        camera.current?.tick(ms);
        latest.current.onTime(ms);
      },
      onSentence: (id) => latest.current.onSentence(id),
      onPlaying: (next) => {
        playing.current = next;
        camera.current?.setPaused(!next);
        latest.current.onPlaying(next);
      },
      onInterrupted: () => latest.current.onInterrupted(),
      onEnd: (end) => latest.current.onEnd(end),
    });
    replay.current = created;
    created.start();
  };
  const showLatest = useRef(show);
  useEffect(() => {
    showLatest.current = show;
  });

  useEffect(
    () => () => {
      replay.current?.destroy();
      replay.current = null;
      camera.current?.dispose();
      camera.current = null;
    },
    [],
  );
  // The lesson's board stays in sight until this one stands on its own moment. A page that
  // never reports its view is shown all the same.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => setReady(true), REVEAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
  useEffect(() => replay.current?.setRate(rate), [rate]);
  // The same board in a window of another height: state its new window on the same moment.
  const lastHeight = useRef(viewHeight);
  useEffect(() => {
    if (lastHeight.current === viewHeight) return;
    lastHeight.current = viewHeight;
    if (transport.current) showLatest.current();
  }, [viewHeight]);
  const lastStill = useRef(request);
  useEffect(() => {
    if (lastStill.current === request) return;
    lastStill.current = request;
    if (request.kind === 'still' && transport.current) showLatest.current();
  }, [request]);
  useImperativeHandle(ref, () => {
    const playPause = () => {
      if (replay.current) return replay.current.playPause();
      waits.current = !waits.current;
      latest.current.onPlaying(!waits.current);
    };
    return {
      playPause,
      pause: () => {
        if (replay.current) replay.current.pause();
        else if (!waits.current) playPause();
      },
      seek: (segments) => replay.current?.seek(segments),
    };
  }, []);

  const slide = (from: BoardSlideStart, dx: number) => {
    const request = !playing.current && boardPan(board, { ...from, top: shownTop.current }, dx);
    if (!request) return;
    const { episodeId } = episode;
    send(whiteboardHostMessage('trace', { requestId: crypto.randomUUID(), episodeId, ...request }));
  };

  return (
    <section
      aria-label={label}
      className={`absolute inset-0 z-20 flex flex-col bg-[#fffefa] ${ready ? '' : 'invisible'}`}
      data-testid="board-review"
    >
      <WhiteboardRuntimeHost
        artifact={artifact}
        t={t}
        episode={episode}
        predecessors={board.predecessors}
        failureScope={failureScope}
        measured
        onTransport={(next) => {
          transport.current = next;
          if (!next) {
            camera.current?.dispose();
            camera.current = null;
          }
        }}
        onLoaded={() => {
          show();
          if (!camera.current) setReady(true);
          setLoaded(true);
        }}
        onPainted={() => {}}
        onFailure={() => latest.current.onEnd('failed')}
        onCameraMessage={(message: WhiteboardRuntimeCameraMessage) => {
          if (message.kind === 'size') camera.current?.size(message.height);
          else if (message.kind === 'view-painted') {
            camera.current?.painted(message);
            if (message.requestId === lastView.current) setReady(true);
          } else camera.current?.cue(message);
        }}
      />
      {movesSideways(board) && (
        // Only wide work moves here. The view itself follows what is reviewed.
        <BoardScroll
          view={{ top: 0, maxTop: 0 }}
          interactive={episode.program.steps.some(({ ops }) =>
            ops.some(({ op }) => op === 'widget'),
          )}
          label={label}
          explore={() => {}}
          onSlide={slide}
        />
      )}
    </section>
  );
}
