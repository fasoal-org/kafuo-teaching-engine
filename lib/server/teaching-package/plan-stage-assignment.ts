/**
 * Experiment C5.5 (owner, 1 Dec 2026; evaluation §6 "Making the plan smaller"): the planner
 * no longer writes `teachingStage`. On a g5.v13 book-part run the code assigns every outline's
 * stage from the units it cites and the book-part map, with the rules the placement
 * (`placeOutlinesByBookPart`) already places by. It runs through the generation package's
 * `assignPlanFields` hook BEFORE the one outline check, so the flow check sees every carrier;
 * the placement after the plan stays as the safety net.
 *
 * Rules, in the order they are judged (a tail slide before a teaching one, as the placement
 * judges it: a closing summary or an exercise slide that also cites a unit is a tail slide):
 *
 * 1. The opening slide (`contentRole: "orientation"`, else the first `cover` slide): flow
 *    position 0.
 * 2. A check quiz (`type: "quiz"` citing `try_it` units): the `outcome_check_understanding`
 *    position that directly follows the block owning its cited checks — their last, as a
 *    teaching slide is placed by its last check. C5.16: a quiz citing no check takes the
 *    check position after the block of its last cited unit; a quiz citing no mapped unit,
 *    the check position after the block of the outline before it.
 * 3. The exercises transition, an exercise solution slide, the closing summary, the `end`
 *    slide: the last objective block (`isBlockTail`).
 * 4. A teaching slide: the block of its placement anchor (`placementOf`, with the plan's
 *    back-reference set of experiment C5.4): its last check, else its earliest own unit.
 * 5. Anything else (a slide citing no mapped unit, a structural slide): the stage of the
 *    outline before it; the first outline takes flow position 0.
 *
 * These are the fix prompt's rules 1–5, with its rule 4 (the tail) judged before its rule 2
 * (a teaching slide). Where the two do not overlap the result is the same; where they do (a
 * summary or exercise slide that cites a unit) the answer is the placement's own: the tail's.
 *
 * Nothing here logs lesson text. Never mutates its input.
 */
import {
  OBJECTIVE_CHECK_STAGE,
  isBlockTail,
  placementOf,
  taughtAloneUnits,
  type BookPartMap,
  type PlacedUnit,
} from '@/lib/server/teaching-package/book-part-placement';
import { teachingRoleOf } from '@/lib/server/teaching-package/teaching-scene';
import type { SceneOutline } from '@/lib/types/generation';
import type { TeachingFlowEntry, TeachingStageRef } from '@/lib/types/teaching-package';

export interface PlanStageAssignment {
  outlines: SceneOutline[];
  /** How many outlines took the stage of the outline before them (rule 5). */
  followedPrevious: number;
}

/** The parts of the printed lesson, from 1, that the placing units of an outline belong to. */
function citedSections(outline: SceneOutline, map: BookPartMap): number[] {
  const parts = new Set(
    (outline.sourceContentUnitIds ?? []).flatMap((id) => {
      const unit = map.units.get(String(id));
      return unit && !unit.labelOnly ? [unit.partIndex] : [];
    }),
  );
  return map.parts.flatMap(({ partIndex }, at) => (parts.has(partIndex) ? [at + 1] : []));
}

/**
 * The outline of the lesson groups its parts by this. It never places anything. A check on an
 * objective is no part of the printed lesson, so it names none. A part that cites more than one
 * section belongs to the one its neighbours on both sides stand in, when it cites that one, and else to none.
 */
function withBookSections(outlines: SceneOutline[], map: BookPartMap): SceneOutline[] {
  const cited = outlines.map((outline) =>
    outline.teachingStage && outline.teachingStage.key !== OBJECTIVE_CHECK_STAGE
      ? citedSections(outline, map)
      : [],
  );
  const alone = (at: number) => (cited[at]?.length === 1 ? cited[at]![0] : undefined);
  return outlines.map((outline, at) => {
    const before = alone(at - 1);
    const order =
      alone(at) ??
      (before !== undefined && before === alone(at + 1) && cited[at]!.includes(before)
        ? before
        : undefined);
    return order === undefined
      ? outline
      : { ...outline, teachingStage: { ...outline.teachingStage!, bookSection: { order } } };
  });
}

/**
 * Every outline with the stage the code assigns it (the header rules). A plan without a
 * book-part block, or a flow position that does not exist, leaves that outline as it is.
 */
export function assignTeachingStages(
  outlines: readonly SceneOutline[],
  map: BookPartMap,
  flow: readonly TeachingFlowEntry[],
  /**
   * Mathematics Planner V3 only: the check position of the objective a quiz is bound to. An
   * exercise a quiz tests may be printed in another objective's part, so its citations do
   * not say whose quiz it is. Absent, or undefined for a quiz → rule 2 below.
   */
  boundQuizPosition?: (outlineId: string) => number | undefined,
): PlanStageAssignment {
  const stageAt = (flowIndex: number): TeachingStageRef | undefined =>
    flow[flowIndex] ? { key: flow[flowIndex]!.stage, flowIndex } : undefined;
  // The plan's back-references (C5.4): a cited unit taught alone in its own block does not
  // place the slide that cites it.
  const taughtAlone = taughtAloneUnits(outlines, map);
  const lastBlock = map.blocks[map.blocks.length - 1];
  const checkAfter = (block: number): number | undefined => {
    const nextBlock = map.blocks.find((other) => other > block) ?? Infinity;
    const at = flow.findIndex(
      (entry, index) => index > block && entry.stage === OBJECTIVE_CHECK_STAGE,
    );
    return at >= 0 && at < nextBlock ? at : undefined;
  };
  const orientation = outlines.findIndex((outline) => teachingRoleOf(outline) === 'orientation');
  const opener =
    orientation >= 0 ? orientation : outlines.findIndex((outline) => outline.slideType === 'cover');

  let followedPrevious = 0;
  const assigned: SceneOutline[] = [];
  outlines.forEach((outline, index) => {
    let stage: TeachingStageRef | undefined;
    // 1. The opening slide.
    if (index === opener) stage = stageAt(0);
    const bound = outline.type === 'quiz' ? boundQuizPosition?.(outline.id) : undefined;
    if (!stage && bound !== undefined) stage = stageAt(bound);
    // 2. A check quiz: the block of its last cited check, then the check position after it.
    if (!stage && outline.type === 'quiz') {
      const cited = (outline.sourceContentUnitIds ?? [])
        .map((id) => map.units.get(String(id)))
        .filter((unit): unit is PlacedUnit => unit !== undefined);
      const checks = cited.filter((unit) => unit.element === 'try_it');
      // C5.16 (code review HIGH-1, owner 2 Dec 2026): a quiz that cites no check (only key
      // concepts or worked examples) takes the check position after the block of its last
      // cited unit. An objective block allows slides only, so rule 5 would leave the quiz in
      // a slide-only position and the block's one check position empty.
      const pool = checks.length > 0 ? checks : cited;
      if (pool.length > 0) {
        const last = pool.reduce((chosen, unit) =>
          unit.position > chosen.position ? unit : chosen,
        );
        const at = checkAfter(last.flowIndex);
        if (at !== undefined) stage = stageAt(at);
      }
      // A quiz citing no mapped unit: the check position after the block of the outline before it.
      if (!stage) {
        const previous = assigned[index - 1]?.teachingStage?.flowIndex;
        if (previous !== undefined && map.blocks.includes(previous)) {
          const at = checkAfter(previous);
          if (at !== undefined) stage = stageAt(at);
        }
      }
    }
    // 3. The exercises transition, an exercise slide, the closing summary, the end slide.
    if (!stage && lastBlock !== undefined && isBlockTail(outline, outlines[index + 1], map)) {
      stage = stageAt(lastBlock);
    }
    // 4. A teaching slide: the block of its placement anchor.
    if (!stage) {
      const place = placementOf(outline, map, taughtAlone);
      if (place) stage = stageAt(place.anchor.flowIndex);
    }
    // 5. Anything else: the stage of the outline before it.
    if (!stage) {
      followedPrevious += 1;
      stage = assigned[index - 1]?.teachingStage ?? stageAt(0);
    }
    assigned.push(stage ? { ...outline, teachingStage: { ...stage } } : { ...outline });
  });
  return { outlines: withBookSections(assigned, map), followedPrevious };
}
