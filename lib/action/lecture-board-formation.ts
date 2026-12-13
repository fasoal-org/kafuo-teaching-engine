/**
 * GTP DG4-L5 (WP2, g5.v16 lecture board): progressive writing ("formation") timing, pure
 * and store-free so the playback engine and the server validation screen share it.
 *
 * A formed drawing shows its parts one every `partMs`, so it takes `(parts − 1) · partMs`
 * after it lands. A step's drawings land one by one while its speech plays; with
 * formation the next drawing waits for the previous one to finish forming:
 * drawing i lands at `Σ_{j<i}(stagger + formationMs_j)` (prep §2.2). Without formation
 * this is `i · stagger`, today's timing.
 */
import type { BoardFormat } from '@openmaic/dsl';

/**
 * Owner, 22 Nov 2026 («the teacher voice is delayed than the board writing»): a step's
 * drawings land one by one, this far apart, while its speech plays.
 */
export const LECTURE_DRAW_STAGGER_MS = 900;

/** The provisional part duration (prep §2.1 T1, 700 ms); the g5.v16 guard writes it. */
export const LECTURE_FORMATION_PART_MS = 700;

/** A checked formation as a lecture drawing carries it, or null. */
export function lectureFormationOf(action: unknown): { parts: string[]; partMs: number } | null {
  if (typeof action !== 'object' || action === null) return null;
  const { type, formation } = action as { type?: unknown; formation?: unknown };
  if (type !== 'wb_draw_latex' && type !== 'wb_draw_text') return null;
  if (typeof formation !== 'object' || formation === null) return null;
  const { parts, partMs } = formation as { parts?: unknown; partMs?: unknown };
  if (!Array.isArray(parts) || parts.length < 2 || parts.length > 6) return null;
  if (!parts.every((part) => typeof part === 'string' && part.trim().length > 0)) return null;
  const ms =
    typeof partMs === 'number' && Number.isFinite(partMs) && partMs > 0 && partMs <= 5000
      ? partMs
      : LECTURE_FORMATION_PART_MS;
  return { parts: parts as string[], partMs: ms };
}

/** How long a drawing forms after it lands (0 without formation). */
export function lectureFormationMs(action: unknown): number {
  const formation = lectureFormationOf(action);
  return formation ? (formation.parts.length - 1) * formation.partMs : 0;
}

/**
 * The landing offsets (ms after the first drawing) of a step's drawings, the first at 0.
 * Without any formation in the step: exactly `i · stagger`.
 */
export function lectureDrawOffsets(
  drawings: readonly unknown[],
  staggerMs: number = LECTURE_DRAW_STAGGER_MS,
): number[] {
  const offsets: number[] = [];
  let at = 0;
  for (const drawing of drawings) {
    offsets.push(at);
    at += staggerMs + lectureFormationMs(drawing);
  }
  return offsets;
}

/**
 * GTP V1.1 E2 (WB01): the factor a formed step's timing (landing offsets and part
 * durations) is scaled by so it finishes forming inside the clip it lands in (`clipMs`, the
 * measured clip duration where present, else the text estimate). 1 when the step has no
 * formation (today's stagger, unchanged) or already fits; never stretches a step.
 */
export function lectureStepFitFactor(
  drawings: readonly unknown[],
  clipMs: number,
  staggerMs: number = LECTURE_DRAW_STAGGER_MS,
): number {
  if (!drawings.some((drawing) => lectureFormationOf(drawing) !== null)) return 1;
  if (!Number.isFinite(clipMs) || clipMs <= 0) return 1;
  const boardMs = lectureStepBoardMs(drawings, staggerMs);
  return boardMs > clipMs ? clipMs / boardMs : 1;
}

/** The media time kept free at the end of a clip a step without formation is fitted to. */
export const LECTURE_STEP_TAIL_MS = 900;

/** The timing of one step's entries on the expandable runtime. */
export interface LectureStepSchedule {
  /** The media ms into the step's clock each entry lands at: the first 0, never decreasing. */
  offsets: number[];
  /** The factor the step's timing is fitted by: never negative, never above 1. */
  factor: number;
  /**
   * The step is fitted to its clip with no formation in it. Only such a step is computed
   * again, once, when its clock starts and the player reports the clip's real length.
   */
  fitted: boolean;
}

/**
 * The schedule of a step: its drawings, transforms and references in stored order, each
 * with the media time it lands at. A reference takes a slot like a drawing and has no
 * formation. `clipMs` is the length of the clip the step lands in; `format` is the format
 * of the board the step belongs to (`legacy`, or anything else).
 *
 * The base offsets are {@link lectureDrawOffsets}. The factor:
 * - a step with a formation: {@link lectureStepFitFactor}, for every entry of the step;
 * - no formation, one entry, or a legacy-format step of four entries or fewer: 1;
 * - no formation, another format with two entries or more, or a legacy-format step of
 *   five or more: `min(1, (clipMs − tail) ÷ last base offset)` with
 *   `tail = min(LECTURE_STEP_TAIL_MS, clipMs ÷ 2)`, so the last entry lands no later than
 *   `clipMs − tail`. A clip length that is not a finite number above 0 leaves the step
 *   unfitted (factor 1).
 *
 * A step is never stretched. A factor that cannot be formed as a positive finite number
 * is 0: every entry is then due at once, in stored order.
 */
export function lectureStepSchedule(
  entries: readonly unknown[],
  clipMs: number,
  format: BoardFormat,
): LectureStepSchedule {
  const base = lectureDrawOffsets(entries);
  const formed = entries.some((entry) => lectureFormationOf(entry) !== null);
  const fitted = !formed && entries.length >= (format === 'legacy' ? 5 : 2);
  let factor = 1;
  if (formed) {
    factor = lectureStepFitFactor(entries, clipMs);
  } else if (fitted && Number.isFinite(clipMs) && clipMs > 0) {
    const tail = Math.min(LECTURE_STEP_TAIL_MS, clipMs / 2);
    factor = Math.min(1, (clipMs - tail) / base[base.length - 1]!);
  }
  if (!Number.isFinite(factor) || factor < 0) factor = 0;
  return { offsets: base.map((offset) => offset * factor), factor, fitted };
}

/** GTP V1.1 E2: where a forming element stands, in parts, at wall time `at` (`partMs` per part). */
export interface FormationClock {
  at: number;
  progress: number;
  partMs: number;
}

/**
 * GTP V1.1 E2 (lead ruling, 6 Dec): the frame schedule of a forming element when it starts
 * (`previous` null) or when its part time changes (a speed change rescales `partMs`). The
 * progress it had is kept: the frames still to come are scheduled from there at the new
 * part time. Returns the new clock and `[frame, delayMs]` for every frame still to show
 * (frames `1 … last`; frame `k` shows at `k` parts).
 */
export function formationScheduleFrom(
  previous: FormationClock | null,
  now: number,
  partMs: number,
  last: number,
): { clock: FormationClock; timers: [number, number][] } {
  const elapsed =
    previous && previous.partMs > 0 ? previous.progress + (now - previous.at) / previous.partMs : 0;
  const progress = Math.min(Math.max(0, elapsed), last);
  const timers: [number, number][] = [];
  for (let k = Math.floor(progress) + 1; k <= last; k++) {
    timers.push([k, Math.round((k - progress) * partMs)]);
  }
  return { clock: { at: now, progress, partMs }, timers };
}

/**
 * The step's board time as the fit rule reads it: from the first drawing landing (with
 * its speech) until the last one has finished forming, `Σ(stagger + formationMs) − stagger`
 * (the prep's `Σ(900 + (parts − 1) · partMs)` less the first drawing's slot: it lands at
 * once). 0 for no drawings.
 */
export function lectureStepBoardMs(
  drawings: readonly unknown[],
  staggerMs: number = LECTURE_DRAW_STAGGER_MS,
): number {
  if (drawings.length === 0) return 0;
  const total = drawings.reduce<number>(
    (sum, drawing) => sum + staggerMs + lectureFormationMs(drawing),
    0,
  );
  return total - staggerMs;
}
