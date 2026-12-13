/**
 * GTP Fix Plan V1.1 E6 (L3 snapshots, FR-E3-02): the per-cursor lecture state, built only
 * from existing parts.
 *
 * - {@link seekSnapshots}: for each cursor, a fresh `PlaybackEngine.jumpToAction(cursor)`
 *   (the silent prefix replay), then `lectureBoardElements()` (the board as drawn),
 *   `lectureMarksBefore()` (annotations and revealed elements) and `effectsAliveAt()` (the
 *   spotlight and laser on screen, media time at 1×).
 * - {@link linearSnapshots}: the same scene played through (fake timers, a clip player that
 *   ends on demand); each speech is held until its landing drawings and formation have
 *   finished, then the board is read before the speech ends. That is the state a jump to
 *   that speech must rebuild (WB08 invariant: seek == linear minus formation).
 * - {@link boardProjection}: an element without its formation-only fields (`formation`,
 *   `transformFrom`), the "minus formation" of the invariant.
 *
 * The caller's test file holds the module mocks (stage API, history, media store, i18n)
 * and the fake timers, as every playback test does. No audio, no model, no network.
 */
import { vi } from 'vitest';

import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { endLectureBoard, lectureBoardElements } from '@/lib/action/lecture-board';
import { actionMediaMs } from '@/lib/choreography';
import { effectsAliveAt } from '@/lib/choreography/effect-lifetime';
import { lectureMarksBefore, type LectureMarksState } from '@/lib/choreography/lecture-marks';
import { PlaybackEngine } from '@/lib/playback/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import { resetLectureMarks, useLectureMarksStore } from '@/lib/store/lecture-marks';
import type { Action } from '@/lib/types/action';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

export interface CursorEffect {
  index: number;
  id: string;
  type: string;
  elementId?: string;
  target?: unknown;
  dimOpacity?: number;
  color?: string;
}

export interface CursorSnapshot {
  cursor: number;
  actionId: string;
  open: boolean;
  elements: Record<string, unknown>[];
  marks: LectureMarksState;
  effects: CursorEffect[];
  slideElements?: Record<string, unknown>[];
}

/** Long enough for any step's landing drawings and formation to finish. */
const SETTLE_MS = 20_000;
/** A lecture open (500 ms) or a clear animation after a speech ends. */
const BETWEEN_MS = 3_000;

const FORMATION_ONLY = new Set(['formation', 'transformFrom']);

export function boardProjection(
  elements: readonly unknown[] | null | undefined,
): Record<string, unknown>[] {
  return (elements ?? []).map((element) =>
    Object.fromEntries(
      Object.entries(element as Record<string, unknown>).filter(
        ([key]) => !FORMATION_ONLY.has(key),
      ),
    ),
  );
}

/** The seekable cursors of a scene: its speech actions. */
export function speechCursors(actions: readonly Action[]): number[] {
  return actions.flatMap((action, index) => (action.type === 'speech' ? [index] : []));
}

function resetPlaybackStores(): void {
  endLectureBoard();
  resetLectureMarks();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
}

function harness(actions: Action[]) {
  let ended: (() => void) | null = null;
  const audio = {
    play: vi.fn(async () => true),
    onEnded: vi.fn((cb: () => void) => (ended = cb)),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    isPlaying: vi.fn(() => false),
    hasActiveAudio: vi.fn(() => false),
  } as unknown as AudioPlayer;
  const scene = {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: {} },
    actions,
  } as unknown as Scene;
  const stage = { getState: () => ({ stage: null, scenes: [], currentSceneId: null }) };
  const actionEngine = new ActionEngine(stage as unknown as StageStore, audio);
  const spoken: string[] = [];
  const engine = new PlaybackEngine([scene], actionEngine, audio, {
    onSpeechStart: (text) => spoken.push(text),
  });
  const end = () => {
    const callback = ended;
    ended = null;
    callback?.();
  };
  return { engine, spoken, end };
}

function boardNow(): { open: boolean; elements: Record<string, unknown>[] } {
  return {
    open: useCanvasStore.getState().lectureBoard?.open === true,
    elements: boardProjection(lectureBoardElements()),
  };
}

function effectsAt(actions: readonly Action[], cursor: number): CursorEffect[] {
  const mediaOf = (action: Action, index: number) => actionMediaMs(action, 1, { actions, index });
  return effectsAliveAt(actions, cursor, mediaOf).map((alive) => {
    const action = actions[alive.index] as
      | (Action & { elementId?: string; target?: unknown; dimOpacity?: number; color?: string })
      | undefined;
    return {
      index: alive.index,
      id: String(action?.id ?? ''),
      type: String(action?.type ?? ''),
      ...(typeof action?.elementId === 'string' ? { elementId: action.elementId } : {}),
      ...(action?.target !== undefined ? { target: action.target } : {}),
      ...(typeof action?.dimOpacity === 'number' ? { dimOpacity: action.dimOpacity } : {}),
      ...(typeof action?.color === 'string' ? { color: action.color } : {}),
    };
  });
}

/** The state a jump to each cursor builds (silent prefix replay). Needs fake timers. */
export async function seekSnapshots(
  actions: Action[],
  cursors: readonly number[] = speechCursors(actions),
): Promise<CursorSnapshot[]> {
  const out: CursorSnapshot[] = [];
  for (const cursor of cursors) {
    resetPlaybackStores();
    const { engine } = harness(actions);
    const jumped = await engine.jumpToAction(cursor, { autoplay: false });
    if (!jumped) throw new Error(`cursor ${cursor} is not seekable`);
    await vi.advanceTimersByTimeAsync(0);
    out.push({
      cursor,
      actionId: String(actions[cursor]?.id ?? ''),
      ...boardNow(),
      marks: lectureMarksBefore(actions, cursor),
      effects: effectsAt(actions, cursor),
    });
    engine.stop();
  }
  return out;
}

/** The state linear play reaches at each speech once its step has landed. Needs fake timers. */
export async function linearSnapshots(actions: Action[]): Promise<CursorSnapshot[]> {
  resetPlaybackStores();
  const cursors = speechCursors(actions);
  const run = harness(actions);
  run.engine.start();
  await vi.advanceTimersByTimeAsync(0);
  const out: CursorSnapshot[] = [];
  for (const cursor of cursors) {
    const text = (actions[cursor] as { text?: string }).text;
    if (run.spoken[run.spoken.length - 1] !== text) {
      throw new Error(`linear play is not at cursor ${cursor}`);
    }
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const live = useLectureMarksStore.getState();
    out.push({
      cursor,
      actionId: String(actions[cursor]?.id ?? ''),
      ...boardNow(),
      marks: { revealedElementIds: live.revealedElementIds, annotations: live.annotations },
      // Live effects are timed (E2 and the Phase 8 bar measure them); not part of WB08.
      effects: [],
    });
    run.end();
    await vi.advanceTimersByTimeAsync(BETWEEN_MS);
  }
  run.engine.stop();
  return out;
}
