// Planner V3 (23 Dec 2026): when a saved board with a stop may be written again. The same
// answer has to serve the regeneration and what Submit promises. On real rows:
// `math-planner-regeneration.test.ts`, "a saved board that gives the learner a turn".
import { describe, expect, it } from 'vitest';

import type { PlannerDefect } from '@/lib/server/teaching-package/math-planner-delivery';
import {
  faultsInPlace,
  hasStop,
  isReplaceable,
  stillTells,
  withoutStops,
} from '@/lib/server/teaching-package/math-planner-turn';
import type { AppScene } from '@/lib/types/stage';

const scene = (id: string, plays: string[], type = 'whiteboard-episode') =>
  ({
    id: `s-${id}`,
    outlineId: id,
    type,
    actions: plays.map((action) => ({ type: action })),
  }) as never as AppScene;
const HELD = scene('host', ['speech', 'pause', 'speech']);
const PLAIN = scene('host', ['speech']);
const defect = (code: string, rest: Partial<PlannerDefect> = {}) =>
  ({ code, outlineId: 'host', message: code, blocking: true, ...rest }) as PlannerDefect;
/** A judge that misses the turn on `host` when its board has no stop. */
const owing =
  (rest: Partial<PlannerDefect> = { rewriteOutlineId: 'host' }) =>
  (scenes: readonly AppScene[]) =>
    scenes.some((entry) => entry.outlineId === 'host' && !hasStop(entry))
      ? [defect('EMBEDDED_CHECK_NOT_HELD', rest)]
      : [];

describe('a board that stops for the learner', () => {
  it('gives way only where the plan owes that turn and a new writing brings it', () => {
    expect(isReplaceable(owing(), [HELD], HELD)).toBe(true);
    // A turn on another episode, one no new writing settles, and a stop nobody asked for.
    expect(isReplaceable(owing({ outlineId: 'other' }), [HELD], HELD)).toBe(false);
    expect(isReplaceable(owing({ rewriteOutlineId: undefined }), [HELD], HELD)).toBe(false);
    expect(isReplaceable(() => [], [HELD], HELD)).toBe(false);
    // Another fault of the board says nothing about its stop.
    const figure = () => [defect('TASK_FIGURE_NOT_SHOWN', { rewriteOutlineId: 'host' })];
    expect(isReplaceable(figure, [HELD], HELD)).toBe(false);
  });

  it('is no concern of a board without one, or of a quiz', () => {
    expect(isReplaceable(() => [], [PLAIN], PLAIN)).toBe(true);
    const quiz = scene('quiz', ['speech', 'pause'], 'quiz');
    expect(isReplaceable(() => [], [quiz], quiz)).toBe(true);
    expect(withoutStops(HELD).actions).toHaveLength(2);
    expect(HELD.actions).toHaveLength(3);
  });

  it('is replaced by none that leaves a fault, or whose turn nothing proves', () => {
    const NEW = { ...HELD, title: 'new' } as AppScene;
    /** What the judge finds with the new board in place, and with the old one. */
    const judged = (found: PlannerDefect, ...had: PlannerDefect[]) =>
      faultsInPlace((scenes) => (scenes.includes(NEW) ? [found] : had), [HELD], NEW);
    const missing = defect('EMBEDDED_CHECK_NOT_HELD', { rewriteOutlineId: 'host' });
    const unproved = defect('PRINTED_CHECK_NOT_PROVED', { blocking: false });
    expect(judged(missing)).toHaveLength(1);
    expect(judged(missing, missing)).toHaveLength(1);
    expect(judged(unproved)).toHaveLength(1);
    // The old turn was proved no more than this one, or was none at all.
    expect(judged(unproved, unproved)).toEqual([]);
    expect(judged(unproved, missing)).toEqual([]);
    // No answer is graded: right, and a person is told. A fault elsewhere is not this board's.
    expect(judged(defect('EMBEDDED_CHECK_UNGRADED', { blocking: false }))).toEqual([]);
    expect(judged(defect('QUIZ_NOT_ON_STAGE', { outlineId: 'quiz' }))).toEqual([]);
  });

  it('is refused at once where it still tells the answer of a check asked after it', () => {
    const OLD = scene('early', ['speech']);
    const NEW = { ...OLD, title: 'new' } as AppScene;
    const told = (outlineId: string) =>
      defect('EMBEDDED_CHECK_NOT_HELD', {
        problem: 'revealed_early',
        rewriteOutlineId: outlineId,
        revealedIn: { outlineId, sceneId: `s-${outlineId}`, ahead: 1 },
      });
    /** What keeps `board` out when the lesson has these defects with it in place. */
    const placed = (board: AppScene, ...found: PlannerDefect[]) =>
      faultsInPlace(
        (scenes) => (scenes.includes(board) ? found : [told('early')]),
        [OLD, HELD],
        board,
      );
    expect(placed(NEW, told('early'))).toHaveLength(1);
    // It tells nothing any more, or another Scene does.
    expect(placed(NEW)).toEqual([]);
    expect(placed(NEW, told('other'))).toEqual([]);
    // A sound board of the turn itself, while the fault is elsewhere.
    expect(placed({ ...HELD, title: 'new' } as AppScene, told('early'))).toEqual([]);
    // A quiz has no turn of its own to be judged by, so this alone holds it back.
    const quiz = scene('early', ['speech'], 'quiz');
    const tells = (...found: PlannerDefect[]) => stillTells(() => found, [quiz, HELD], quiz);
    expect(tells(told('early'))).toHaveLength(1);
    expect(tells(told('other'), defect('QUIZ_NOT_ON_STAGE'))).toEqual([]);
    // A Scene without a plan id goes by its own.
    expect(placed({ ...NEW, outlineId: undefined }, told('s-early'))).toHaveLength(1);
  });
});
