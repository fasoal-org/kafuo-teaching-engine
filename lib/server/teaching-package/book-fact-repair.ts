/**
 * g5.v12 fact coverage (fact-coverage plan, 28 Nov 2026): ONE repair round for the facts
 * no teaching slide of the plan carries.
 *
 * `book-fact-coverage.ts` reads each concept unit's printed facts and names the ones no
 * slide of the unit's lesson part prints ({@link FACT_NOT_TAUGHT}). This module repairs
 * them once, on the plan the gates passed, before any Scene is generated:
 *
 * - A paragraph group that HAS a slide (the one sharing most of the group's own words,
 *   `groupSlidesOf`) gets the book's own sentence of each missing fact added to that
 *   slide's key points. No model call: the sentence is the book's, so nothing is invented
 *   (F-4) and the slide writer, who writes from the key points, teaches it.
 * - A paragraph group with NO slide gets one slide through the existing insert path
 *   (`repairBookCoverageGaps`, `planInsertedSlide`): the planner is told the paragraph and
 *   the facts its key points must name, and the slide goes after the last slide citing
 *   the unit, in book order.
 *
 * One round, inside the existing correction caps (F-3): the planner is asked once per
 * group with no slide. What is still missing is returned to the runner, which keeps it on
 * the attempt as a record for the AI package reviewer (`factCoverage`): a lexical miss
 * alone never blocks Submit.
 *
 * Lesson text is never logged.
 */
import type { AICallFn, OutlineDiagnostic } from '@openmaic/generation';

import { createLogger } from '@/lib/logger';

import type { BookCoverageGap } from '@/lib/server/teaching-package/book-coverage';
import {
  repairBookCoverageGaps,
  type BookCoverageRepairContext,
} from '@/lib/server/teaching-package/book-coverage-repair';
import {
  LESSON_BUDGET_MAX_SCENES,
  reservedAttemptQuizCount,
} from '@/lib/server/teaching-package/lesson-budget';
import {
  factGroupsOf,
  factSlidesOfOutlines,
  groupSlidesOf,
  type FactGap,
} from '@/lib/server/teaching-package/book-fact-coverage';
import type { SceneOutline } from '@/lib/types/generation';

const log = createLogger('BookFactRepair');

/** g5.v12: the facts of a plan after its one repair round, kept on the attempt for the reviewer. */
export interface FactCoverageRecord {
  /** Every fact the lesson's concept units print. */
  checked: number;
  /** Of them, the ones a teaching slide of the plan carries. */
  taught: number;
  /** What no slide carries: the unit, its paragraph group, and the fact as printed. */
  missing: Array<{ unitId: string; groupIndex: number; kind: string; fact: string }>;
  /** The book sentences added to slides that teach their paragraph. */
  amended: number;
  /** The slides the insert planner gave to paragraphs that had none. */
  inserted: number;
}

/** The most book sentences one slide gains in a round. */
export const FACT_AMEND_MAX_POINTS = 3;

/**
 * The most paragraph groups one round hands to the insert planner, in book order. A
 * planner that ignored the one-slide-a-group rule leaves many; the rest stay missing on the
 * record and the reviewer inserts them, a few a press.
 */
export const FACT_GROUPS_MAX_PER_ROUND = 8;

export interface FactRepairResult {
  outlines: SceneOutline[];
  /** What the plan still fails after the round; the runner then keeps the plan as it was. */
  blocking: OutlineDiagnostic[];
  /** The book sentences added to slides that already taught the group. */
  amended: number;
  /** The slides the insert planner gave to paragraph groups that had none. */
  inserted: number;
  /** The paragraph groups handed to the insert path (with a slide or not). */
  toPlan: number;
}

type FactGapSlide = BookCoverageGap & {
  placedRole: 'explanation';
  anchorIndex: number;
  itemLabel: string;
  facts: readonly { text: string }[];
  factGroupIndex: number;
  factGroupText: string;
};

/**
 * The one repair round. Never mutates its input. The insert planner is called once for
 * each paragraph group with no slide of its own; a group whose slide the planner fails to
 * give is left to the returned gaps.
 */
export async function repairFactGaps(
  outlines: readonly SceneOutline[],
  gaps: readonly FactGap[],
  aiCall: AICallFn,
  context: BookCoverageRepairContext,
  unitTexts: ReadonlyMap<string, string>,
): Promise<FactRepairResult> {
  const lessonBudget = context.book.lessonBudget === true;
  const current: SceneOutline[] = [...outlines];
  const written = factSlidesOfOutlines(current, { includeNarrationPoints: lessonBudget });
  let amended = 0;
  const byUnit = new Map<string, FactGap[]>();
  for (const gap of gaps) {
    const own = byUnit.get(gap.unitId) ?? [];
    own.push(gap);
    byUnit.set(gap.unitId, own);
  }
  const toPlan: FactGapSlide[] = [];
  for (const [unitId, own] of byUnit) {
    const unit = context.book.units.find((candidate) => String(candidate.contentUnitId) === unitId);
    const text = unitTexts.get(unitId);
    if (!unit || text === undefined) continue;
    // The slides that TEACH this unit (never an orientation, a summary or a check: the
    // same rule the gap check and the review read), and which paragraph group each one teaches.
    const citing = current.flatMap((outline, index) => {
      const slide = written[index]!;
      return slide.teaches &&
        (outline.sourceContentUnitIds ?? []).some((id) => String(id) === unitId)
        ? [{ outline, index, slide }]
        : [];
    });
    const owners = groupSlidesOf(
      text,
      citing.map(({ slide }) => slide),
    );
    const additions = new Map<number, { keyPoints: string[]; narrationPoints: string[] }>();
    const orphans = new Map<number, FactGap[]>();
    for (const gap of own) {
      const owner = owners[gap.groupIndex];
      if (owner === undefined) {
        const group = orphans.get(gap.groupIndex) ?? [];
        group.push(gap);
        orphans.set(gap.groupIndex, group);
        continue;
      }
      const slide = citing[owner]!.index;
      const bucket = additions.get(slide) ?? { keyPoints: [], narrationPoints: [] };
      // W3 (g5.v13): supporting non-examinable / statement facts may go into narrationPoints
      // instead of crowding keyPoints. Numbers, definitions, terms, acronyms, lists stay visible.
      if (lessonBudget && gap.fact.kind === 'statement') {
        bucket.narrationPoints.push(gap.fact.sentence);
      } else {
        bucket.keyPoints.push(gap.fact.sentence);
      }
      additions.set(slide, bucket);
    }
    for (const [index, bucket] of additions) {
      const outline = current[index]!;
      // One sentence once, however many facts it prints.
      const freshKeyPoints = [...new Set(bucket.keyPoints)]
        .filter((sentence) => !(outline.keyPoints ?? []).includes(sentence))
        .slice(0, FACT_AMEND_MAX_POINTS);
      const freshNarrationPoints = lessonBudget
        ? [...new Set(bucket.narrationPoints)]
            .filter(
              (sentence) =>
                !(outline.keyPoints ?? []).includes(sentence) &&
                !(outline.narrationPoints ?? []).includes(sentence),
            )
            .slice(0, FACT_AMEND_MAX_POINTS)
        : [];
      if (freshKeyPoints.length === 0 && freshNarrationPoints.length === 0) continue;
      current[index] = {
        ...outline,
        ...(freshKeyPoints.length > 0
          ? { keyPoints: [...(outline.keyPoints ?? []), ...freshKeyPoints] }
          : {}),
        ...(freshNarrationPoints.length > 0
          ? { narrationPoints: [...(outline.narrationPoints ?? []), ...freshNarrationPoints] }
          : {}),
      };
      amended += freshKeyPoints.length + freshNarrationPoints.length;
    }
    if (orphans.size === 0) continue;
    // A group with no slide goes after the last teaching slide citing the unit.
    let anchorIndex = -1;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      const outline = current[index]!;
      if (
        written[index]!.teaches &&
        (outline.sourceContentUnitIds ?? []).some((id) => String(id) === unitId)
      ) {
        anchorIndex = index;
        break;
      }
    }
    if (anchorIndex < 0) continue;
    const budgetHeadroom = lessonBudget
      ? Math.max(
          0,
          LESSON_BUDGET_MAX_SCENES -
            reservedAttemptQuizCount(context.book) -
            current.length -
            toPlan.length,
        )
      : Number.POSITIVE_INFINITY;
    let plannedForUnit = 0;
    for (const [groupIndex, group] of orphans) {
      // W5 (g5.v13): plan repairs never pass 20 scenes; add the fact to the existing
      // slide's keyPoints / narrationPoints instead of inserting a new slide.
      if (lessonBudget && plannedForUnit >= budgetHeadroom) {
        const target = current[anchorIndex]!;
        const kpAdds: string[] = [];
        const npAdds: string[] = [];
        for (const gap of group) {
          if (gap.fact.kind === 'statement') {
            npAdds.push(gap.fact.sentence);
          } else {
            kpAdds.push(gap.fact.sentence);
          }
        }
        const freshKp = [...new Set(kpAdds)]
          .filter((s) => !(target.keyPoints ?? []).includes(s))
          .slice(0, FACT_AMEND_MAX_POINTS);
        const freshNp = [...new Set(npAdds)]
          .filter(
            (s) =>
              !(target.keyPoints ?? []).includes(s) &&
              !(target.narrationPoints ?? []).includes(s),
          )
          .slice(0, FACT_AMEND_MAX_POINTS);
        if (freshKp.length > 0 || freshNp.length > 0) {
          current[anchorIndex] = {
            ...target,
            ...(freshKp.length > 0 ? { keyPoints: [...(target.keyPoints ?? []), ...freshKp] } : {}),
            ...(freshNp.length > 0
              ? { narrationPoints: [...(target.narrationPoints ?? []), ...freshNp] }
              : {}),
          };
          amended += freshKp.length + freshNp.length;
        }
        continue;
      }
      plannedForUnit += 1;
      const facts = [...new Set(group.map((gap) => gap.fact.text))].map((text) => ({ text }));
      toPlan.push({
        kind: 'missing_fact_group',
        unit,
        message: `unit ${unitId} prints ${facts.map((fact) => `«${fact.text}»`).join(', ')} in paragraph ${groupIndex + 1}, and no slide teaches that paragraph`,
        anchorIndex,
        placedRole: 'explanation',
        itemLabel: `g${groupIndex}`,
        facts,
        factGroupIndex: groupIndex,
        // The paragraph as THIS text groups it (the text the facts were read in): the
        // fallback slide is built from it, never from another grouping (re-check N4).
        factGroupText: factGroupsOf(text)[groupIndex]?.text ?? '',
      });
    }
  }
  if (amended === 0 && toPlan.length === 0) {
    return { outlines: current, blocking: [], amended, inserted: 0, toPlan: 0 };
  }
  // A round plans at most {@link FACT_GROUPS_MAX_PER_ROUND} groups, in book order; the rest
  // stay missing on the record, for the reviewer (review M8).
  const planned = toPlan.slice(0, FACT_GROUPS_MAX_PER_ROUND);
  // The existing insert path: each group's slide is planned after its anchor, last anchor
  // first, and the plan is diagnosed again.
  const repaired =
    planned.length > 0
      ? await repairBookCoverageGaps(current, [], aiCall, context, { factGaps: planned })
      : null;
  log.info(
    `fact coverage repair: ${amended} book sentence(s) added to slide(s) that teach their paragraph, ${planned.length} paragraph group(s) with no slide handed to the insert planner (${toPlan.length - planned.length} left for the reviewer), ${repaired?.inserted ?? 0} slide(s) inserted`,
  );
  return {
    outlines: repaired?.outlines ?? current,
    blocking: repaired?.blocking ?? [],
    amended,
    inserted: repaired?.inserted ?? 0,
    toPlan: planned.length,
  };
}
