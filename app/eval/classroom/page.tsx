'use client';

/**
 * GTP Fix Plan V1.1 P6 (E6 complete classroom snapshots + real Chromium HTMLAudioElement
 * D-S timing harness). Zero model calls, zero paid TTS.
 *
 * Renders the real OpenMAIC classroom layers:
 * - Slide canvas (`ScreenElement` with `useLectureMarksView` reveal/re-hide filtering)
 * - Slide annotations & subpart targets (`LectureMarksOverlay`)
 * - Pointer effects (`SpotlightOverlay`, `LaserPointerOverlay`; the pinned 300 ms / 250 ms
 *   exit fades run at the playback speed above 1×, unchanged at 1× and below)
 * - Lecture whiteboard overlay (`useShownBoard`, playback's own rule: while the board covers
 *   the slide, the slide, its marks and the pointer overlays are not rendered)
 *
 * Exposes two Playwright evaluation hooks:
 * - `window.__setClassroomSnapshot(snapshot)` for E6 full-classroom cursor PNG capture
 * - `window.__runClassroomPlayback(config)` for real `PlaybackEngine` + `ActionEngine` +
 *   real `HTMLAudioElement` timing measurement separating logical clearance, visible
 *   retirement, and full DOM removal.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Action, AnnotateAction, PPTElement } from '@openmaic/dsl';

import { LaserPointerOverlay } from '@/components/slide-renderer/Editor/LaserPointerOverlay';
import { LectureMarksOverlay } from '@/components/slide-renderer/Editor/LectureMarksOverlay';
import { ScreenElement } from '@/components/slide-renderer/Editor/ScreenElement';
import { SpotlightOverlay } from '@/components/slide-renderer/Editor/SpotlightOverlay';
import { useLectureMarksView } from '@/components/slide-renderer/Editor/use-lecture-marks';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard } from '@/lib/action/lecture-board';
import type { StageStore } from '@/lib/api/stage-api';
import { SceneProvider, useSceneData, useSceneSelector } from '@/lib/contexts/scene-context';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import { resetLectureMarks, useLectureMarksStore } from '@/lib/store/lecture-marks';
import { useStageStore } from '@/lib/store/stage';
import type { Scene, SlideContent } from '@/lib/types/stage';
import { AudioPlayer } from '@/lib/utils/audio-player';
import { useShownBoard } from '@/lib/whiteboard/shown-board';

const EVAL_STAGE_ID = '__eval_classroom_stage__';
const EVAL_SCENE_ID = '__eval_classroom_scene__';
const CANVAS_WIDTH = 1000;
const CANVAS_HEIGHT = 563;

const DEFAULT_THEME = {
  backgroundColor: '#ffffff',
  themeColors: ['#5b9bd5'],
  fontColor: '#222222',
  fontName: 'Arial',
};

export interface ClassroomSnapshotPayload {
  open?: boolean;
  elements?: PPTElement[];
  slideElements?: PPTElement[];
  actions?: Action[];
  marks?: {
    revealedElementIds?: string[];
    annotations?: AnnotateAction[];
  };
  effects?: Array<{
    index: number;
    id: string;
    type: string;
    elementId?: string;
    dimOpacity?: number;
    color?: string;
    target?: unknown;
  }>;
}

export interface ClassroomPlaybackCueRecord {
  id: string;
  kind: 'spotlight' | 'laser' | 'annotate' | 'reveal' | 'board';
  onsetWallMs: number | null;
  logicalClearWallMs: number | null;
  visibleRetireWallMs: number | null;
  domRemoveWallMs: number | null;
}

export interface ClassroomSpeechEvent {
  id: string;
  audioPlayingWallMs: number;
  audioEndedWallMs: number;
  mediaDurationMs: number;
  playbackRate: number;
}

/**
 * Diagnostic trace only (fix pass, 7 Dec 2026): one step of a clip's start, in the page's
 * `performance.now()` clock. It records what happened; no measured bar reads it.
 */
export interface ClassroomAudioTraceEvent {
  clipId: string;
  /** `play_called`, `play_resolved`, or a native media event name. */
  event: string;
  wallMs: number;
  currentTimeMs: number | null;
}

export interface ClassroomPlaybackResult {
  speed: number;
  completed: boolean;
  speeches: ClassroomSpeechEvent[];
  cues: Record<string, ClassroomPlaybackCueRecord>;
  /** Diagnostic only: every clip's start sequence and native media events. */
  audioTrace?: ClassroomAudioTraceEvent[];
  /** Diagnostic only: main-thread long tasks (> 50 ms) seen during the run. */
  longTasks?: Array<{ startMs: number; durationMs: number }>;
  afterShortWaitState?: {
    laserElementId: string | null;
    spotlightElementId: string | null;
  };
  stray: string[];
}

/** Synthesize a real mono 16-bit PCM WAV Blob of exact `durationMs` (gentle 440 Hz tone at low gain). */
function createSyntheticWavBlob(durationMs: number, sampleRate = 8000): Blob {
  const numSamples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // linear PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 600);
    view.setInt16(44 + i * 2, sample, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Real HTMLAudioElement-backed AudioPlayer subclass that plays local synthetic PCM WAV
 * Blob URLs through native `HTMLAudioElement` (zero paid TTS, real media clock and
 * native `playing`/`ended` events).
 */
class EvalHtmlAudioPlayer extends AudioPlayer {
  private evalAudio: HTMLAudioElement | null = null;
  private evalEnded: (() => void) | null = null;
  private evalRate = 1;
  /** Diagnostic trace of every clip start (see {@link ClassroomAudioTraceEvent}). */
  public readonly trace: ClassroomAudioTraceEvent[] = [];
  private readonly clipUrls: Map<string, string>;
  private readonly onNativeEvent: (
    clipId: string,
    event: 'playing' | 'ended',
    el: HTMLAudioElement,
  ) => void;

  constructor(
    clipUrls: Map<string, string>,
    onNativeEvent: (clipId: string, event: 'playing' | 'ended', el: HTMLAudioElement) => void,
  ) {
    super();
    this.clipUrls = clipUrls;
    this.onNativeEvent = onNativeEvent;
  }

  public override setPlaybackRate(rate: number): void {
    this.evalRate = rate > 0 && Number.isFinite(rate) ? rate : 1;
    if (this.evalAudio) {
      this.evalAudio.defaultPlaybackRate = this.evalRate;
      this.evalAudio.playbackRate = this.evalRate;
    }
  }

  public override onEnded(callback: () => void): void {
    this.evalEnded = callback;
  }

  public override async play(audioId: string): Promise<boolean> {
    const url = this.clipUrls.get(audioId);
    if (!url) return false;
    this.stop();
    const mark = (event: string, el: HTMLAudioElement | null) => {
      this.trace.push({
        clipId: audioId,
        event,
        wallMs: performance.now(),
        currentTimeMs: el && Number.isFinite(el.currentTime) ? el.currentTime * 1000 : null,
      });
    };
    mark('play_called', null);
    const audio = new Audio(url);
    audio.volume = 0; // Silent in headless Chromium while running real audio decode/clock
    audio.defaultPlaybackRate = this.evalRate;
    audio.playbackRate = this.evalRate;
    this.evalAudio = audio;
    for (const name of ['loadedmetadata', 'canplay', 'playing', 'waiting', 'stalled', 'pause']) {
      audio.addEventListener(name, () => mark(name, audio));
    }
    audio.addEventListener('ended', () => mark('ended', audio));
    audio.addEventListener('playing', () => {
      if (this.evalAudio === audio) this.onNativeEvent(audioId, 'playing', audio);
    });
    audio.addEventListener('ended', () => {
      if (this.evalAudio === audio) {
        this.onNativeEvent(audioId, 'ended', audio);
        this.evalAudio = null;
        this.evalEnded?.();
      }
    });
    await audio.play();
    mark('play_resolved', audio);
    audio.playbackRate = this.evalRate;
    return true;
  }

  public override pause(): void {
    if (this.evalAudio && !this.evalAudio.paused) this.evalAudio.pause();
  }

  public override resume(): void {
    if (this.evalAudio?.paused) {
      this.evalAudio.playbackRate = this.evalRate;
      void this.evalAudio.play();
    }
  }

  public override stop(): void {
    if (this.evalAudio) {
      this.evalAudio.pause();
      this.evalAudio.currentTime = 0;
      this.evalAudio = null;
    }
  }

  public override isPlaying(): boolean {
    return this.evalAudio !== null && !this.evalAudio.paused;
  }

  public override hasActiveAudio(): boolean {
    return this.evalAudio !== null;
  }

  public override getCurrentTime(): number {
    return this.evalAudio ? this.evalAudio.currentTime * 1000 : 0;
  }

  public override getDuration(): number {
    return this.evalAudio && !Number.isNaN(this.evalAudio.duration)
      ? this.evalAudio.duration * 1000
      : 0;
  }
}

function defaultSlideElements(): PPTElement[] {
  return [
    {
      id: 'el-1',
      type: 'text',
      left: 60,
      top: 50,
      width: 420,
      height: 70,
      rotate: 0,
      defaultFontName: 'Arial',
      defaultColor: '#1f2937',
      content: '<p style="font-size: 26px; font-weight: 600;">Primary concept on slide (el-1)</p>',
    } as unknown as PPTElement,
    {
      id: 'el-2',
      type: 'text',
      left: 60,
      top: 160,
      width: 420,
      height: 70,
      rotate: 0,
      defaultFontName: 'Arial',
      defaultColor: '#1d4ed8',
      content: '<p style="font-size: 22px;">Revealed step element (el-2)</p>',
    } as unknown as PPTElement,
  ];
}

function ClassroomStageInner() {
  const elements = useSceneSelector<SlideContent, PPTElement[]>(
    (content) => content.canvas.elements,
  );
  const { sceneId } = useSceneData<SlideContent>();
  const { hiddenElementIds, annotations } = useLectureMarksView(sceneId);
  const spotlightElementId = useCanvasStore.use.spotlightElementId();
  const spotlightOptions = useCanvasStore.use.spotlightOptions();
  const laserElementId = useCanvasStore.use.laserElementId();
  const laserOptions = useCanvasStore.use.laserOptions();
  // GTP V1.1 P6 blocker 3: the SAME source playback resolves (`useShownBoard`, read by
  // `PlaybackChromeRoot` as `whiteboardOpen` and by the canvas area to drop the scene).
  const shownBoard = useShownBoard();

  const shownElements = useMemo(
    () =>
      hiddenElementIds ? elements.filter((el) => !hiddenElementIds.includes(el.id)) : elements,
    [elements, hiddenElementIds],
  );

  const spotlightMark = useMemo(
    () =>
      spotlightOptions?.target && spotlightElementId
        ? { elementId: spotlightElementId, target: spotlightOptions.target }
        : null,
    [spotlightElementId, spotlightOptions],
  );
  const laserMark = useMemo(
    () =>
      laserOptions?.target && laserElementId
        ? { elementId: laserElementId, target: laserOptions.target, color: laserOptions.color }
        : null,
    [laserElementId, laserOptions],
  );
  const hasMarks = !!(spotlightMark || laserMark || (annotations && annotations.length > 0));
  // Playback's rule (`components/canvas/canvas-area.tsx`): while the shown board covers the
  // slide, the scene (slide, marks, pointer overlays) is not rendered at all; when it
  // closes, the scene returns with whatever marks and effects the cursor state holds.
  const boardOpen = shownBoard.visible;
  const boardElements = (shownBoard.whiteboard?.elements ?? []) as PPTElement[];

  return (
    <div
      id="eval-classroom-root"
      style={{
        position: 'relative',
        width: CANVAS_WIDTH,
        height: CANVAS_HEIGHT,
        backgroundColor: '#f8fafc',
        overflow: 'hidden',
      }}
    >
      {/* Slide surface + marks + pointer overlays: hidden while lecture board is open */}
      {!boardOpen && (
        <>
          <div
            id="eval-slide-layer"
            style={{ position: 'absolute', inset: 0, backgroundColor: '#ffffff' }}
          >
            {shownElements.map((element, index) => (
              <ScreenElement key={element.id} elementInfo={element} elementIndex={index + 1} />
            ))}
          </div>

          {/* Real spotlight & laser overlays (exit fades scale above 1× to preserve media-time retirement) */}
          <div id="eval-spotlight-host" className="absolute inset-0 pointer-events-none">
            <SpotlightOverlay />
          </div>
          <div id="eval-laser-host" className="absolute inset-0 pointer-events-none">
            <LaserPointerOverlay />
          </div>

          {/* Real lecture marks overlay (annotate & subpart targets) */}
          {hasMarks && (
            <div id="eval-marks-host" className="absolute inset-0 pointer-events-none">
              <LectureMarksOverlay
                spotlight={spotlightMark}
                laser={laserMark}
                annotations={annotations}
              />
            </div>
          )}
        </>
      )}

      {/* Lecture whiteboard overlay when open */}
      {boardOpen && (
        <div
          id="eval-lecture-board-layer"
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: '#ffffff',
            zIndex: 300,
            border: '2px solid #cbd5e1',
          }}
        >
          {boardElements.map((element, index) => (
            <ScreenElement key={element.id} elementInfo={element} elementIndex={index + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

function ClassroomEvalCanvas() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const store = useStageStore.getState();
    store.setStage({
      id: EVAL_STAGE_ID,
      name: 'eval-classroom',
      createdAt: 0,
      updatedAt: 0,
    });
    const setSceneData = (slideElements: PPTElement[], actions: Action[] = []) => {
      const scene: Scene = {
        id: EVAL_SCENE_ID,
        stageId: EVAL_STAGE_ID,
        type: 'slide',
        title: 'eval-classroom',
        order: 0,
        content: {
          type: 'slide',
          canvas: {
            id: EVAL_SCENE_ID,
            viewportSize: CANVAS_WIDTH,
            viewportRatio: CANVAS_HEIGHT / CANVAS_WIDTH,
            theme: DEFAULT_THEME,
            elements: slideElements,
          },
        },
        actions,
      };
      useStageStore.getState().setScenes([scene]);
      useStageStore.getState().setCurrentSceneId(EVAL_SCENE_ID);
      return scene;
    };
    setSceneData(defaultSlideElements(), []);

    // E6 complete rendered classroom snapshot hook (zero model calls)
    (window as unknown as Record<string, unknown>).__setClassroomSnapshot = (
      payload: ClassroomSnapshotPayload,
    ) => {
      endLectureBoard();
      resetLectureMarks();
      useCanvasStore.getState().clearAllEffects();

      const slideElements =
        Array.isArray(payload.slideElements) && payload.slideElements.length > 0
          ? payload.slideElements
          : defaultSlideElements();
      const syntheticRevealActions: Action[] = payload.actions
        ? payload.actions
        : payload.marks?.revealedElementIds && payload.marks.revealedElementIds.length > 0
          ? [
              {
                id: 'rev-synthetic',
                type: 'reveal',
                elementIds: payload.marks.revealedElementIds,
              } as Action,
            ]
          : [];
      setSceneData(slideElements, syntheticRevealActions);

      useLectureMarksStore.setState({
        sceneId: EVAL_SCENE_ID,
        revealedElementIds: payload.marks?.revealedElementIds ?? [],
        annotations: payload.marks?.annotations ?? [],
      });

      for (const eff of payload.effects ?? []) {
        if (eff.type === 'spotlight' && eff.elementId) {
          useCanvasStore.getState().setSpotlight(eff.elementId, {
            dimness: eff.dimOpacity ?? 0.6,
            ...(eff.target ? { target: eff.target as never } : {}),
          });
        } else if (eff.type === 'laser' && eff.elementId) {
          useCanvasStore.getState().setLaser(eff.elementId, {
            color: eff.color ?? '#ef4444',
            ...(eff.target ? { target: eff.target as never } : {}),
          });
        }
      }

      if (payload.open === true) {
        useCanvasStore.getState().setLectureBoard({
          sceneId: EVAL_SCENE_ID,
          open: true,
          clearing: false,
          minimized: false,
          settle: 0,
          whiteboard: {
            id: 'eval-lecture-board',
            viewportSize: CANVAS_WIDTH,
            viewportRatio: 9 / 16,
            elements: (payload.elements ?? []) as PPTElement[],
            background: { type: 'solid', color: '#ffffff' },
            animations: [],
          },
        });
      } else {
        useCanvasStore.getState().setLectureBoard(null);
      }
    };

    // Real Chromium + real HTMLAudioElement playback & 3-stage retirement benchmark hook
    (window as unknown as Record<string, unknown>).__runClassroomPlayback = async (config: {
      slideElements: PPTElement[];
      actions: Action[];
      clipsMs: Record<string, number>;
      speed: number;
      waitMs?: number;
      shortWaitCaptureAfterSpeechId?: string;
    }): Promise<ClassroomPlaybackResult> => {
      endLectureBoard();
      resetLectureMarks();
      useCanvasStore.getState().clearAllEffects();

      const scene = setSceneData(config.slideElements, config.actions);
      const clipUrls = new Map<string, string>();
      for (const [clipId, ms] of Object.entries(config.clipsMs)) {
        clipUrls.set(clipId, URL.createObjectURL(createSyntheticWavBlob(ms)));
      }

      const speeches: ClassroomSpeechEvent[] = [];
      // Diagnostic only: main-thread long tasks during the run (no bar reads them).
      const longTasks: Array<{ startMs: number; durationMs: number }> = [];
      let longTaskObserver: PerformanceObserver | null = null;
      try {
        longTaskObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
          }
        });
        longTaskObserver.observe({ type: 'longtask', buffered: false });
      } catch {
        longTaskObserver = null;
      }
      const activeSpeechStart = new Map<string, number>();
      const cues: Record<string, ClassroomPlaybackCueRecord> = {};
      const stray: string[] = [];
      const cueMeta = new Map<string, { id: string; kind: ClassroomPlaybackCueRecord['kind'] }>();

      for (const action of config.actions) {
        if (action.type === 'spotlight' || action.type === 'laser') {
          const key = `${action.type}:${action.elementId}`;
          cueMeta.set(key, { id: action.id, kind: action.type });
          cues[action.id] = {
            id: action.id,
            kind: action.type,
            onsetWallMs: null,
            logicalClearWallMs: null,
            visibleRetireWallMs: null,
            domRemoveWallMs: null,
          };
        } else if (action.type === 'annotate') {
          cues[action.id] = {
            id: action.id,
            kind: 'annotate',
            onsetWallMs: null,
            logicalClearWallMs: null,
            visibleRetireWallMs: null,
            domRemoveWallMs: null,
          };
        } else if (action.type === 'reveal') {
          cues[action.id] = {
            id: action.id,
            kind: 'reveal',
            onsetWallMs: null,
            logicalClearWallMs: null,
            visibleRetireWallMs: null,
            domRemoveWallMs: null,
          };
        } else if (action.type.startsWith('wb_draw_') || action.type === 'wb_transform') {
          const elId = (action as { elementId?: string }).elementId ?? action.id;
          cues[elId] = {
            id: elId,
            kind: 'board',
            onsetWallMs: null,
            logicalClearWallMs: null,
            visibleRetireWallMs: null,
            domRemoveWallMs: null,
          };
        }
      }

      // Track visible retirement (opacity <= 0.1) and full DOM removal for fading spotlight/laser overlays
      const pendingVisualRetire: Array<{
        cueId: string;
        hostId: string;
        selector: string;
        startedAt: number;
      }> = [];
      const pendingDomObservers: MutationObserver[] = [];

      const watchFadeRetirement = (cueId: string, kind: 'spotlight' | 'laser') => {
        const hostId = kind === 'spotlight' ? 'eval-spotlight-host' : 'eval-laser-host';
        const selector = kind === 'spotlight' ? 'svg' : 'div[style], svg';
        const host = document.getElementById(hostId);
        if (!host) return;
        const target = host.querySelector(selector);
        if (!target) {
          const now = performance.now();
          if (cues[cueId] && cues[cueId]!.visibleRetireWallMs === null) {
            cues[cueId]!.visibleRetireWallMs = now;
          }
          if (cues[cueId] && cues[cueId]!.domRemoveWallMs === null) {
            cues[cueId]!.domRemoveWallMs = now;
          }
          return;
        }
        // MutationObserver for exact full DOM removal. Watched from the classroom root and
        // by `isConnected`: when the board opens, playback drops the whole scene (this host
        // included) at once, which removes the overlay without a mutation inside the host.
        const root = document.getElementById('eval-classroom-root') ?? host;
        const observer = new MutationObserver(() => {
          if (!target.isConnected) {
            const now = performance.now();
            if (cues[cueId] && cues[cueId]!.domRemoveWallMs === null) {
              cues[cueId]!.domRemoveWallMs = now;
            }
            if (cues[cueId] && cues[cueId]!.visibleRetireWallMs === null) {
              cues[cueId]!.visibleRetireWallMs = now;
            }
            observer.disconnect();
          }
        });
        observer.observe(root, { childList: true, subtree: true });
        pendingDomObservers.push(observer);

        // rAF opacity watcher for visible retirement (computed opacity <= 0.1)
        const animatedNode = (
          kind === 'spotlight'
            ? target.parentElement
            : (target.closest('[style*="opacity"]') ?? target)
        ) as HTMLElement | null;
        pendingVisualRetire.push({
          cueId,
          hostId,
          selector,
          startedAt: performance.now(),
        });
        const pollOpacity = () => {
          const rec = cues[cueId];
          if (!rec || rec.visibleRetireWallMs !== null) return;
          if (!animatedNode || !target.isConnected) {
            rec.visibleRetireWallMs = performance.now();
            return;
          }
          const opacity = Number.parseFloat(getComputedStyle(animatedNode).opacity || '1');
          if (opacity <= 0.1) {
            rec.visibleRetireWallMs = performance.now();
            return;
          }
          requestAnimationFrame(pollOpacity);
        };
        requestAnimationFrame(pollOpacity);
      };

      // Map currently active spotlight/laser elementId -> cueId
      const activeByKind: { spotlight: string | null; laser: string | null } = {
        spotlight: null,
        laser: null,
      };
      const queuedCueByElement = new Map<string, string[]>();
      for (const action of config.actions) {
        if (action.type === 'spotlight' || action.type === 'laser') {
          const key = `${action.type}:${action.elementId}`;
          queuedCueByElement.set(key, [...(queuedCueByElement.get(key) ?? []), action.id]);
        }
      }

      let prevSpotlight = '';
      let prevLaser = '';
      let prevBoardIds: string[] = [];
      const unsubCanvas = useCanvasStore.subscribe((state) => {
        const now = performance.now();
        const nextSpot = state.spotlightElementId || '';
        if (nextSpot !== prevSpotlight) {
          if (prevSpotlight && activeByKind.spotlight) {
            const cueId = activeByKind.spotlight;
            if (cues[cueId] && cues[cueId]!.logicalClearWallMs === null) {
              cues[cueId]!.logicalClearWallMs = now;
            }
            watchFadeRetirement(cueId, 'spotlight');
            activeByKind.spotlight = null;
          }
          if (nextSpot) {
            const list = queuedCueByElement.get(`spotlight:${nextSpot}`);
            const cueId = list?.shift() ?? null;
            if (cueId && cues[cueId]) {
              cues[cueId]!.onsetWallMs = now;
              activeByKind.spotlight = cueId;
            } else {
              stray.push(`spotlight:${nextSpot}`);
            }
          }
          prevSpotlight = nextSpot;
        }

        const nextLaser = state.laserElementId || '';
        if (nextLaser !== prevLaser) {
          if (prevLaser && activeByKind.laser) {
            const cueId = activeByKind.laser;
            if (cues[cueId] && cues[cueId]!.logicalClearWallMs === null) {
              cues[cueId]!.logicalClearWallMs = now;
            }
            watchFadeRetirement(cueId, 'laser');
            activeByKind.laser = null;
          }
          if (nextLaser) {
            const list = queuedCueByElement.get(`laser:${nextLaser}`);
            const cueId = list?.shift() ?? null;
            if (cueId && cues[cueId]) {
              cues[cueId]!.onsetWallMs = now;
              activeByKind.laser = cueId;
            } else {
              stray.push(`laser:${nextLaser}`);
            }
          }
          prevLaser = nextLaser;
        }

        const nextBoardIds = (state.lectureBoard?.whiteboard?.elements ?? []).map((e) => e.id);
        for (const id of nextBoardIds) {
          if (!prevBoardIds.includes(id) && cues[id] && cues[id]!.onsetWallMs === null) {
            cues[id]!.onsetWallMs = now;
          }
        }
        prevBoardIds = nextBoardIds;
      });

      // Track annotate & reveal logical + visual + DOM timestamps (instant, no exit fade)
      const queuedRevealByElement = new Map<string, string[]>();
      const activeRevealByElement = new Map<string, string>();
      for (const action of config.actions) {
        if (action.type === 'reveal') {
          for (const elId of (action as { elementIds?: string[] }).elementIds ?? []) {
            queuedRevealByElement.set(elId, [
              ...(queuedRevealByElement.get(elId) ?? []),
              action.id,
            ]);
          }
        }
      }
      let prevAnnIds: string[] = [];
      let prevRevIds: string[] = [];
      const unsubMarks = useLectureMarksStore.subscribe((state) => {
        const now = performance.now();
        const nextAnnIds = state.annotations.map((a) => a.id);
        for (const id of nextAnnIds) {
          if (!prevAnnIds.includes(id) && cues[id] && cues[id]!.onsetWallMs === null) {
            cues[id]!.onsetWallMs = now;
          }
        }
        for (const id of prevAnnIds) {
          if (!nextAnnIds.includes(id) && cues[id] && cues[id]!.logicalClearWallMs === null) {
            cues[id]!.logicalClearWallMs = now;
            requestAnimationFrame(() => {
              const rafNow = performance.now();
              if (cues[id]!.visibleRetireWallMs === null) cues[id]!.visibleRetireWallMs = rafNow;
              if (cues[id]!.domRemoveWallMs === null) cues[id]!.domRemoveWallMs = rafNow;
            });
          }
        }
        prevAnnIds = nextAnnIds;

        const nextRevIds = state.revealedElementIds;
        for (const elId of nextRevIds) {
          if (!prevRevIds.includes(elId)) {
            const revId = queuedRevealByElement.get(elId)?.shift();
            if (revId && cues[revId] && cues[revId]!.onsetWallMs === null) {
              cues[revId]!.onsetWallMs = now;
              activeRevealByElement.set(elId, revId);
            }
          }
        }
        for (const elId of prevRevIds) {
          if (!nextRevIds.includes(elId)) {
            const revId = activeRevealByElement.get(elId);
            if (revId && cues[revId] && cues[revId]!.logicalClearWallMs === null) {
              cues[revId]!.logicalClearWallMs = now;
              activeRevealByElement.delete(elId);
              requestAnimationFrame(() => {
                const rafNow = performance.now();
                if (cues[revId]!.visibleRetireWallMs === null)
                  cues[revId]!.visibleRetireWallMs = rafNow;
                if (cues[revId]!.domRemoveWallMs === null) cues[revId]!.domRemoveWallMs = rafNow;
              });
            }
          }
        }
        prevRevIds = nextRevIds;
      });

      const audioPlayer = new EvalHtmlAudioPlayer(clipUrls, (clipId, event, el) => {
        const now = performance.now();
        if (event === 'playing') {
          activeSpeechStart.set(clipId, now);
        } else if (event === 'ended') {
          speeches.push({
            id: clipId,
            audioPlayingWallMs: activeSpeechStart.get(clipId) ?? now,
            audioEndedWallMs: now,
            mediaDurationMs: Number.isFinite(el.duration)
              ? el.duration * 1000
              : (config.clipsMs[clipId] ?? 0),
            playbackRate: el.playbackRate,
          });
        }
      });
      audioPlayer.setPlaybackRate(config.speed);

      const stageApi = {
        getState: () => ({
          stage: useStageStore.getState().stage,
          scenes: useStageStore.getState().scenes,
          currentSceneId: EVAL_SCENE_ID,
        }),
      } as unknown as StageStore;
      const actionEngine = new ActionEngine(stageApi, audioPlayer);

      let completed = false;
      let afterShortWaitState: ClassroomPlaybackResult['afterShortWaitState'];
      const waitMs = config.waitMs ?? 200;

      const finished = new Promise<void>((resolve) => {
        const engine = new PlaybackEngine([scene], actionEngine, audioPlayer, {
          getPlaybackSpeed: () => config.speed,
          onSpeechStart: (_text) => {
            if (config.shortWaitCaptureAfterSpeechId) {
              const matched = config.actions.find(
                (a) =>
                  a.type === 'speech' &&
                  a.id === config.shortWaitCaptureAfterSpeechId &&
                  (a as { text?: string }).text === _text,
              );
              if (matched) {
                setTimeout(() => {
                  const s = useCanvasStore.getState();
                  afterShortWaitState = {
                    laserElementId: s.laserElementId || null,
                    spotlightElementId: s.spotlightElementId || null,
                  };
                }, 50);
              }
            }
          },
          onActivityStart: (activity) => {
            setTimeout(() => engine.completeActivity(activity.id), waitMs);
          },
          onAuthoredPauseStart: (pause) => {
            if (pause.resume === 'learner') {
              setTimeout(() => engine.continueAfterPause(), waitMs);
            }
          },
          onComplete: () => {
            completed = true;
            resolve();
          },
        });
        engine.start();
      });

      await finished;
      // Wait 500 ms so any trailing 300 ms Framer Motion exit fade finishes full DOM detachment.
      await new Promise((r) => setTimeout(r, 500));

      unsubCanvas();
      unsubMarks();
      for (const obs of pendingDomObservers) obs.disconnect();
      for (const url of clipUrls.values()) URL.revokeObjectURL(url);
      // Reference pendingVisualRetire to keep strict lint happy
      void pendingVisualRetire.length;
      longTaskObserver?.disconnect();

      return {
        speed: config.speed,
        completed,
        speeches,
        cues,
        audioTrace: audioPlayer.trace,
        longTasks,
        ...(afterShortWaitState ? { afterShortWaitState } : {}),
        stray,
      };
    };

    (window as unknown as Record<string, unknown>).__evalClassroomReady = true;
    queueMicrotask(() => setReady(true));
  }, []);

  if (!ready) return null;

  return (
    <SceneProvider>
      <ClassroomStageInner />
    </SceneProvider>
  );
}

export default function EvalClassroomPage() {
  return <ClassroomEvalCanvas />;
}
