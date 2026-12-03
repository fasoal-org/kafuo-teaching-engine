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
  lessonBudgetLimitsForBook,
  reservedAttemptQuizCount,
} from '@/lib/server/teaching-package/lesson-budget';
import {
  factGroupsOf,
  FactHaystack,
  factSlidesOfOutlines,
  groupSlidesOf,
  type BookFact,
  type FactGap,
} from '@/lib/server/teaching-package/book-fact-coverage';
import type { SceneOutline } from '@/lib/types/generation';

const log = createLogger('BookFactRepair');

/** P2 (g5.v13): plan warning when a required-visible fact overflows the 6-keyPoint cap. */
export interface FactRepairWarning {
  code: 'VISIBLE_KEY_POINTS_CAP_REACHED';
  outlineId: string;
  unitId: string;
  fact: string;
  message: string;
}

/** g5.v12/v13: the facts of a plan after its one repair round, kept on the attempt for the reviewer. */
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
  /** P2 (g5.v13): required-visible facts moved to narrationPoints because the slide reached 6 keyPoints. */
  warnings?: FactRepairWarning[];
}

/** The most book sentences one slide gains in a round (v12). */
export const FACT_AMEND_MAX_POINTS = 3;

/** P2 (g5.v13): maximum visible keyPoints allowed on a v13 teaching slide after plan repair. */
export const V13_MAX_VISIBLE_KEY_POINTS = 6;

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
  /** P2 (g5.v13): plan warnings when required-visible facts could not fit within 6 keyPoints. */
  warnings?: FactRepairWarning[];
}

/**
 * P2 (g5.v13): strip figure labels («الشكل 3-1»), English headings («The Ozone Layer»),
 * and leading Arabic connectors («حيث»، «و») while keeping the book's wording for the fact.
 */
export function cleanBookFactLine(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').trim();
  // Remove figure/table labels such as «الشكل 3-1», «شكل (1-3)», «الجدول 2-1».
  text = text.replace(
    /(?:^|[\s(])(?:ال)?(?:شكل|جدول|صورة)\s*[(\[]?\s*[\d٠-٩]+(?:\s*[-–—./]\s*[\d٠-٩]+)?\s*[)\]]?\s*[:\-–—]?\s*/gu,
    ' ',
  );
  // Remove multi-word English headings (e.g. «The Ozone Layer») while keeping single
  // technical tokens/acronyms (UVB, DU, CFCs, O3, km).
  text = text.replace(/\b[A-Za-z]{2,}(?:\s+[A-Za-z]{2,})+\b\s*[:\-–—]?\s*/gu, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  // Strip leading connectors repeatedly (e.g. «حيث»، «و»، «كما أن»، «إن»).
  let prev = '';
  while (prev !== text) {
    prev = text;
    text = text
      .replace(
        /^(?:حيث\s+|كما\s+أن\s+|كما\s+|إذ\s+|إن\s+|أن\s+|لذلك\s+|وبالتالي\s+|وكذلك\s+|و\s+|ف\s+)/u,
        '',
      )
      .replace(
        /^و(?=(?:تقاس|يُقاس|يقاس|توجد|يوجد|تتكون|يتكون|يمكن|يتم|في\s|من\s|على\s|عن\s|عند\s|قد\s|لا\s|لذلك\s))/u,
        '',
      )
      .replace(/^[:\-–—،.\s]+/, '')
      .trim();
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * P2 (g5.v13): produce the concise book-worded fact string (not the raw paragraph sentence)
 * while guaranteeing `FactHaystack.taught(fact)` still matches it so coverage never regresses.
 */
export function formatShortBookFact(fact: BookFact): string {
  const preferSentence = fact.kind === 'definition' || fact.kind === 'statement';
  const primary = cleanBookFactLine(preferSentence ? fact.sentence : fact.text);
  if (primary.length > 0 && new FactHaystack([primary]).taught(fact)) {
    return primary;
  }
  const fallbackSentence = cleanBookFactLine(fact.sentence);
  if (fallbackSentence.length > 0 && new FactHaystack([fallbackSentence]).taught(fact)) {
    return fallbackSentence;
  }
  return fact.text.trim() || fact.sentence.trim();
}

function isEquationOrFormula(fact: BookFact): boolean {
  if (/[=→←⇌]/u.test(fact.text)) return true;
  if (fact.kind === 'statement' && /[=→←⇌]/u.test(fact.sentence)) return true;
  return false;
}

function slideHasVisual(outline: SceneOutline): boolean {
  return (
    outline.visualPlan?.mode === 'image' ||
    outline.visualPlan?.mode === 'native' ||
    (outline.suggestedImageIds?.length ?? 0) > 0
  );
}

/**
 * P2 (g5.v13): a repaired fact goes to `narrationPoints` by default, and to `keyPoints`
 * only when it is quiz-cited, a definition, an equation/formula, or a number+unit needed
 * by the slide's visual or a quiz.
 */
function requiresVisibleKeyPoint(
  fact: BookFact,
  outline: SceneOutline,
  isQuizCited: boolean,
): boolean {
  if (isQuizCited) return true;
  if (fact.kind === 'definition') return true;
  if (isEquationOrFormula(fact)) return true;
  if ((fact.kind === 'number' || fact.kind === 'percent') && slideHasVisual(outline)) return true;
  return false;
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
  const warnings: FactRepairWarning[] = [];

  // P2 (g5.v13): map each unit to its book part, and identify quiz-cited parts/units (W3 guard).
  const partOfUnit = new Map<string, number>();
  for (const u of context.book.units) {
    if (u.partIndex !== undefined) partOfUnit.set(String(u.contentUnitId), u.partIndex);
  }
  const quizCitedParts = new Set<number>();
  const quizCitedUnits = new Set<string>();
  if (lessonBudget) {
    for (const outline of current) {
      if (outline.type !== 'quiz') continue;
      for (const rawId of outline.sourceContentUnitIds ?? []) {
        const id = String(rawId);
        quizCitedUnits.add(id);
        const part = partOfUnit.get(id);
        if (part !== undefined) quizCitedParts.add(part);
      }
    }
  }
  const isQuizCitedFact = (unitId: string, fact: BookFact): boolean => {
    if (!fact.examinable) return false;
    const part = partOfUnit.get(unitId);
    return part !== undefined ? quizCitedParts.has(part) : quizCitedUnits.has(unitId);
  };
  const samePartTextsFor = (unitId: string): string[] => {
    const part = partOfUnit.get(unitId);
    const texts: string[] = [];
    current.forEach((outline, idx) => {
      if (!written[idx]?.teaches) return;
      const cited = (outline.sourceContentUnitIds ?? []).map(String);
      const inPart =
        part !== undefined
          ? cited.some((id) => partOfUnit.get(id) === part)
          : cited.includes(unitId);
      if (!inPart) return;
      if (outline.title) texts.push(outline.title);
      for (const kp of outline.keyPoints ?? []) texts.push(kp);
      for (const np of outline.narrationPoints ?? []) texts.push(np);
    });
    return texts;
  };
  /** P2 (g5.v13): apply short, deduplicated, 6-keyPoint-capped amendments to one slide. */
  const amendSlideV13 = (slideIndex: number, unitId: string, slideGaps: readonly FactGap[]) => {
    const outline = current[slideIndex]!;
    const partTexts = samePartTextsFor(unitId);
    const existingKp = [...(outline.keyPoints ?? [])];
    const existingNp = [...(outline.narrationPoints ?? [])];
    let kpRoom = Math.max(0, V13_MAX_VISIBLE_KEY_POINTS - existingKp.length);
    const addedKp: string[] = [];
    const addedNp: string[] = [];

    for (const gap of slideGaps) {
      // No duplicates: skip if already covered in this slide or another slide of the same part
      // (after W1 number-word and digit normalization via FactHaystack).
      if (new FactHaystack(partTexts).taught(gap.fact)) continue;
      const shortFact = formatShortBookFact(gap.fact);
      if (!shortFact) continue;
      const quizCited = isQuizCitedFact(unitId, gap.fact);
      const needsVisible = requiresVisibleKeyPoint(gap.fact, outline, quizCited);
      if (needsVisible && kpRoom > 0) {
        addedKp.push(shortFact);
        kpRoom -= 1;
      } else {
        addedNp.push(shortFact);
        if (needsVisible) {
          warnings.push({
            code: 'VISIBLE_KEY_POINTS_CAP_REACHED',
            outlineId: outline.id,
            unitId,
            fact: shortFact,
            message: `slide ${outline.id} reached ${V13_MAX_VISIBLE_KEY_POINTS} keyPoints; required-visible fact «${shortFact}» moved to narrationPoints`,
          });
        }
      }
      partTexts.push(shortFact);
    }

    if (addedKp.length === 0 && addedNp.length === 0) return;
    current[slideIndex] = {
      ...outline,
      ...(addedKp.length > 0 ? { keyPoints: [...existingKp, ...addedKp] } : {}),
      ...(addedNp.length > 0 ? { narrationPoints: [...existingNp, ...addedNp] } : {}),
    };
    amended += addedKp.length + addedNp.length;
  };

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
    const additionsV12 = new Map<number, string[]>();
    const additionsV13 = new Map<number, FactGap[]>();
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
      if (lessonBudget) {
        const list = additionsV13.get(slide) ?? [];
        list.push(gap);
        additionsV13.set(slide, list);
      } else {
        const list = additionsV12.get(slide) ?? [];
        list.push(gap.fact.sentence);
        additionsV12.set(slide, list);
      }
    }
    if (lessonBudget) {
      for (const [index, slideGaps] of additionsV13) {
        amendSlideV13(index, unitId, slideGaps);
      }
    } else {
      for (const [index, sentences] of additionsV12) {
        const outline = current[index]!;
        // One sentence once, however many facts it prints (v12 unchanged).
        const freshKeyPoints = [...new Set(sentences)]
          .filter((sentence) => !(outline.keyPoints ?? []).includes(sentence))
          .slice(0, FACT_AMEND_MAX_POINTS);
        if (freshKeyPoints.length === 0) continue;
        current[index] = {
          ...outline,
          keyPoints: [...(outline.keyPoints ?? []), ...freshKeyPoints],
        };
        amended += freshKeyPoints.length;
      }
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
    // g5.v15 MATH (owner, 3 Dec 2026, D5/R10): the scene number is a reference, so a repair
    // slide is planned instead of folding the facts into an existing slide at the cap.
    const budgetHeadroom =
      lessonBudget && context.book.mathV5Depth !== true
        ? Math.max(
            0,
            lessonBudgetLimitsForBook(context.book).maxScenes -
              reservedAttemptQuizCount(context.book) -
              current.length -
              toPlan.length,
          )
        : Number.POSITIVE_INFINITY;
    let plannedForUnit = 0;
    for (const [groupIndex, group] of orphans) {
      // W5 + P2 (g5.v13): plan repairs never pass 20 scenes; add concise deduplicated facts
      // to the existing slide's keyPoints (capped at 6) / narrationPoints instead of inserting.
      if (lessonBudget && plannedForUnit >= budgetHeadroom) {
        amendSlideV13(anchorIndex, unitId, group);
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
    return {
      outlines: current,
      blocking: [],
      amended,
      inserted: 0,
      toPlan: 0,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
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
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
