/**
 * g5.v12 (EN-6, critical items 27 Nov 2026): the book's coverage and order, re-checked at
 * Submit.
 *
 * The plan's gates run before any Scene is paid for. From there to Submit a person edits
 * the Stage (add, delete, drag, an AI insert, a review fix), and nothing re-checked the
 * book: Submit re-proved the flow, the games, the essential sections and the Skills, and
 * the AI reviewer's order findings are advisory only. So for a g5.v12 package the live
 * Stage is read as a plan again — each Scene's own citations, role and stage — and
 * diagnosed with the run's own rule set, rebuilt from what the attempt pinned: the typed
 * book, the lesson's parts, and the units the plan had to teach.
 *
 * Two refusals, both with a code the admin panel and the Agent API already read (no new
 * code reaches either):
 * - a section without its teaching slide, a check without its try-it or its solution, a
 *   solution before its try-it, or two checks on one slide is `ESSENTIAL_SECTION_UNCOVERED`
 *   with `details.unitIds`, which the Agent API turns into a "generate slide" fix (so it
 *   names only the units a new slide fixes: never a solution before its try-it), and the
 *   additive `details.findings` (`sceneId?`, `unitId?`, `code`, `message`) for each;
 * - a teaching slide out of the book's order is `TEACHING_MODEL_FLOW_MISMATCH` with
 *   `details.offendingSceneIds` and `reason: "book_order"`, which the editor highlights.
 *
 * Every other Teaching Model is not checked, exactly as before. Nothing here writes, and
 * no finding carries book text: ids, codes and the gate's own sentences only.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  readAllContentUnitsForVersion,
  readRetainedVersionContext,
} from '@/lib/persistence/teaching-package';
import { mixedBoardParts } from './whiteboard-episode/source-advisory';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  findBookCoverageGaps,
  isDevelopmentTeachingModel,
  isBookPartPlacementModel,
  isGuideAnswerModel,
  mergedCheckSlides,
  SUBMIT_RECHECKED_GAP_KINDS,
  withTypedPracticeUnits,
} from '@/lib/server/teaching-package/book-coverage';
import {
  bookOrderFindingsOfBothReadings,
  bookPartMapFor,
  listedPartUnitIds,
  markPlacementOnlyUnits,
} from '@/lib/server/teaching-package/book-part-placement';
import { correctionCoverageBook } from '@/lib/server/teaching-package/outline-correction';
import {
  versionPlacementOnlyUnitIds,
  versionProfileCoverage,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import {
  citedContentUnitIds,
  orderedScenes,
} from '@/lib/server/teaching-package/content-unit-coverage';
import {
  plannerStatementsOf,
  readPlannerJudge,
  type PlannerStage,
} from '@/lib/server/teaching-package/math-planner-delivery';
import { isReplaceable } from '@/lib/server/teaching-package/math-planner-turn';
import { mathPlannerPin } from '@/lib/server/teaching-package/math-planner-version';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import { teachingRoleOf } from '@/lib/server/teaching-package/teaching-scene';
import { readSectionCoverageForVersion } from '@/lib/server/teaching-package/successor-model';
import { outlineFromScene, ownPlanSnapshot } from '@/lib/server/agent-runtime/generation-tools';
import type { AppDocument, AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { SceneOutline } from '@/lib/types/generation';
import type { GenerationInputSnapshot, TeachingModelLineage } from '@/lib/types/teaching-package';
import type { AppScene, Scene } from '@/lib/types/stage';

/** One book finding on the live Stage: the Scene it is about (none for a missing slide). */
export interface SubmitBookFinding {
  sceneId: string | null;
  /** The book unit the finding is about, when it is about one. */
  unitId: string | null;
  code: string;
  message: string;
  /**
   * A new slide cannot fix it (a solution before its try-it: move or delete that slide),
   * so its unit is not one of the refusal's `unitIds`, which the Agent API turns into a
   * "generate slide" fix (wave 1 review, L7).
   */
  notBySlide?: true;
}

export interface SubmitBookCheck {
  /** A section, a check pair or a merged check: `ESSENTIAL_SECTION_UNCOVERED`. */
  uncovered: SubmitBookFinding[];
  /** A slide out of the book's order: `TEACHING_MODEL_FLOW_MISMATCH`. */
  outOfOrder: SubmitBookFinding[];
  /** Cross-objective whiteboard references are decided by the teacher at review. */
  mixedBoards?: string[];
}

/**
 * The live Stage as the plan the gates read: each Scene in play order, with its own
 * citations (`citedContentUnitIds`, Help's rule) and its own teaching stage. A Scene's
 * title, type and classification come from its own plan entry, never a neighbour's.
 */
function projectScenes(
  scenes: readonly AppScene[],
  outline: unknown,
): Array<{ scene: AppScene; outline: SceneOutline }> {
  const record = outline as Parameters<typeof citedContentUnitIds>[1];
  const snapshot = outline as AppDocumentOutline | undefined;
  return orderedScenes(scenes).map((scene) => ({
    scene,
    outline: {
      ...outlineFromScene(scene as unknown as Scene, ownPlanSnapshot(scene, snapshot, scenes)),
      id: scene.outlineId ?? scene.id,
      order: scene.order,
      ...(scene.teachingStage ? { teachingStage: scene.teachingStage } : {}),
      sourceContentUnitIds: citedContentUnitIds(scene, record),
      // What a slide says now is its Scene's, not its plan's: no gate here reads them.
      keyPoints: [],
      description: '',
    } as SceneOutline,
  }));
}

/**
 * Re-check a g5.v12 package's book coverage and order on its live Stage. `null` on every
 * other Teaching Model, and on a v12 package whose attempt pinned no book map or flow
 * (then, as for every gate without its authority, nothing is checked).
 */
export async function checkSubmitBookRules(
  pool: Queryable,
  version: { id: string; tenantId: string; teachingModel: TeachingModelLineage },
  scenes: readonly AppScene[],
  outline: unknown,
): Promise<SubmitBookCheck | null> {
  if (!isBookPartPlacementModel(version.teachingModel)) return null;
  const scope = { tenantId: version.tenantId };
  const snapshot = (await readRetainedVersionContext(pool, version.id, scope))?.inputSnapshot;
  const flow = snapshot?.teachingFlow;
  if (!snapshot?.bookStructure || !flow || flow.length === 0) return null;
  const [coverage, retained] = await Promise.all([
    readSectionCoverageForVersion(pool, version.id),
    readAllContentUnitsForVersion(pool, version.id, scope),
  ]);
  // The same typed book the run read (an untyped practice unit is an exercise), when the
  // retained units can be read; without them the parts cannot be rebuilt, so only the
  // book map's own required units and checks are checked.
  const book = isGuideAnswerModel(version.teachingModel)
    ? withTypedPracticeUnits(
        snapshot.bookStructure,
        retained.units.map((unit) => ({
          id: unit.unitId,
          order: unit.orderIndex,
          role: unit.role,
          subtype: unit.subtype,
        })),
        version.teachingModel,
      )
    : snapshot.bookStructure;
  const parts =
    retained.units.length > 0
      ? bookPartMapFor(version.teachingModel, book, snapshot.learningObjectives, flow)
      : null;
  // The run's rule (wave 1 review, H1): a listed unit is required taught only when it has
  // retainable text — a retained row, the same rule and the same source the run read.
  const retainedIds = new Set(retained.units.map((unit) => String(unit.unitId)));
  // A package made on a mathematics whiteboard instruction profile was planned without
  // requiring its label-only units and optional side notes, and with an explanation's
  // ideas counted beside a check citation. Re-check it by that same rule. Nothing changes
  // for any other package.
  const whiteboardStage = scenes.some((scene) => scene.type === 'whiteboard-episode');
  const profile = versionProfileCoverage({
    snapshot,
    teachingModel: version.teachingModel,
    teachingMode: whiteboardStage ? 'whiteboard' : undefined,
    book,
    units: retained.units,
    essentialUnitIds: coverage?.essentialContentUnitIds,
  });
  const taughtContentUnitIds = parts
    ? [
        ...new Set([
          ...listedPartUnitIds(parts).filter(
            (id) => retainedIds.has(id) && !profile.notRequiredIds.has(id),
          ),
          ...(coverage?.essentialContentUnitIds ?? []).map(String),
        ]),
      ]
    : undefined;
  const rebuilt = correctionCoverageBook(
    {
      essentialContentUnitIds: coverage?.essentialContentUnitIds,
      bookUnitFacts: undefined,
      ...(taughtContentUnitIds ? { taughtContentUnitIds } : {}),
      ...(profile.explanationKeepsIdeaCredit ? { explanationKeepsIdeaCredit: true } : {}),
    },
    book,
    version.teachingModel,
    undefined,
    parts,
    // Experiment (1 Dec 2026): the same coverage book as the run (MATH one-slide checks).
    snapshot.subjectCode,
  );
  if (!rebuilt) return null;
  // Planner V3: a title cited with its task, and applications typed as examples, are judged
  // as the run judged them. The label says whose run that was, never the record itself.
  const coverageBook =
    mathPlannerPin(snapshot) === 'v3'
      ? { ...rebuilt, ...snapshot.mathPlannerAssessment?.bookUnits }
      : rebuilt;
  const projected = projectScenes(scenes, outline);
  // By play position, never by outline id: two Scenes may share one plan entry (wave 1
  // review, L6).
  const sceneAt = (index: number | undefined): string | null =>
    index === undefined ? null : (projected[index]?.scene.id ?? null);
  const asPlanned = projected.map(({ outline: entry }) => entry);
  const cites = (entry: SceneOutline, unitId: string) =>
    (entry.sourceContentUnitIds ?? []).some((id) => String(id) === unitId);
  // A solution before its try-it is fixed by moving or deleting THAT slide, so the
  // finding names it (wave 1 re-review, N4): the first solution citing the check that
  // comes before the check's first try-it.
  const earlySolutionAt = (unitId: string): number | undefined => {
    const tryAt = asPlanned.findIndex(
      (entry) => teachingRoleOf(entry) === 'check_understanding' && cites(entry, unitId),
    );
    if (tryAt < 0) return undefined;
    const at = asPlanned
      .slice(0, tryAt)
      .findIndex((entry) => teachingRoleOf(entry) === 'worked_example' && cites(entry, unitId));
    return at < 0 ? undefined : at;
  };
  const gaps = findBookCoverageGaps(asPlanned, coverageBook)
    // The gaps that need no unit facts: a section without its slide, a check without its
    // try-it or its solution, a solution before its try-it. The recall and the exercises
    // blocks are judged against facts the attempt pinned only on a checkpoint (which items
    // survived the verse strip), so they are not re-judged here (review 27 Nov 2026, LOW).
    .filter((gap) => SUBMIT_RECHECKED_GAP_KINDS.has(gap.kind))
    .map((gap) => {
      const early = gap.kind === 'solution_before_try_it';
      return {
        sceneId: early ? sceneAt(earlySolutionAt(gap.unit.contentUnitId)) : null,
        unitId: gap.unit.contentUnitId,
        code: 'BOOK_COVERAGE_INCOMPLETE',
        message: gap.message,
        ...(early ? { notBySlide: true as const } : {}),
      };
    });
  const merged = mergedCheckSlides(asPlanned, coverageBook).map((group) => ({
    sceneId: sceneAt(group.index),
    unitId: null,
    code: 'CHECKS_MERGED',
    message: `slide ${group.index + 1} «${group.outline.title ?? ''}» sets or solves the checks ${group.units
      .map((unit) => unit.contentUnitId)
      .join(', ')} on one slide; one try-it slide and one solution slide per check`,
  }));
  // Experiment C5.4: the live Stage as the plan, with the run's own back-reference rule.
  // The order is read on the run's map too: the same placement-only units (a printed
  // section number, a bare example reference), recomputed from the retained rows by the
  // run's rule. Without them a plan the run placed correctly was refused here (its label,
  // printed first, became the episode's anchor).
  // Second review R2-04 (Option B): slide by slide, a slide is reported only when both
  // readings hold THAT slide out of place. So marking a unit can remove a false refusal,
  // can never add one to an order this gate accepted before, and never hides a slide that
  // is out of place whatever the labels say.
  const placementOnly = parts
    ? versionPlacementOnlyUnitIds({
        snapshot,
        teachingMode: whiteboardStage ? 'whiteboard' : undefined,
        units: retained.units,
        coverage: profile,
      }).filter((id) => parts.units.has(id))
    : [];
  const runMap =
    parts && placementOnly.length > 0
      ? markPlacementOnlyUnits(
          bookPartMapFor(version.teachingModel, book, snapshot.learningObjectives, flow),
          placementOnly,
        )
      : null;
  const found = parts
    ? bookOrderFindingsOfBothReadings(asPlanned, runMap ?? parts, runMap ? parts : null, flow)
    : [];
  const mixedBoards: string[] = [];
  const outOfOrder: SubmitBookFinding[] = [];
  for (const diagnostic of found) {
    const index = diagnostic.outlineIndex;
    const sceneId = sceneAt(index);
    if (
      sceneId && index !== undefined && isDevelopmentTeachingModel(version.teachingModel) &&
      mixedBoardParts(diagnostic, asPlanned[index])
    ) {
      mixedBoards.push(sceneId);
    } else {
      outOfOrder.push({ sceneId, unitId: null, code: diagnostic.code, message: diagnostic.message });
    }
  }
  return { uncovered: [...gaps, ...merged], outOfOrder,
    ...(mixedBoards.length ? { mixedBoards } : {}) };
}

/**
 * What the mathematics Planner V3 pinned on a version, or null for every other version. A label
 * this build does not know is refused: its lesson can be judged neither as today's nor as V3.
 */
export async function readSubmitPlanner(
  pool: Queryable,
  version: { id: string; tenantId: string },
): Promise<GenerationInputSnapshot | null> {
  const context = await readRetainedVersionContext(pool, version.id, {
    tenantId: version.tenantId,
  });
  const pin = mathPlannerPin(context?.inputSnapshot);
  if (pin === 'unknown')
    throw new TeachingPackageError(
      'STALE_STATE',
      'the version was planned by a Planner this build does not know, so what its lesson owes cannot be checked; submit it from a build that knows its Planner',
      { reason: 'math_planner_version_unknown' },
    );
  return pin === 'v3' ? context!.inputSnapshot : null;
}

/**
 * Planner V3: the refusal for a lesson that does not deliver what its plan owes, or `null`.
 * What the run dropped and recorded is not refused: it is a warning a person accepts
 * (`plannerDeliveryWarnings`). Ids, codes and slide titles only, never book text.
 */
export async function plannerDeliveryRefusal(
  pool: Queryable,
  version: { id: string; tenantId: string; teachingModel: TeachingModelLineage },
  snapshot: GenerationInputSnapshot | null,
  document: Pick<AppDocument, 'scenes' | 'stage' | 'outline'>,
): Promise<TeachingPackageError | null> {
  if (!snapshot) return null;
  const { units } = await readAllContentUnitsForVersion(pool, version.id, {
    tenantId: version.tenantId,
  });
  const { defectsOf } = await readPlannerJudge(pool, version, snapshot, units, {
    outline: document.outline as PlannerStage['outline'],
    language: document.stage.language,
  });
  const defects = defectsOf(document.scenes).filter(({ blocking }) => blocking);
  if (defects.length === 0) return null;
  const statements = plannerStatementsOf(defects, document.scenes, snapshot.learningObjectives);
  const positions = scenePlayPositions(document.scenes);
  const rewritten = document.scenes.filter((scene) =>
    defects.some(({ rewriteOutlineId }) => rewriteOutlineId === (scene.outlineId ?? scene.id)),
  );
  // The dialog that lists slides says they are to be generated again. It is right only when
  // that settles every defect: otherwise the whole sentence is what a person has to read.
  const settled = defects.every(({ rewriteOutlineId }) =>
    rewritten.some(
      (scene) =>
        (scene.outlineId ?? scene.id) === rewriteOutlineId &&
        // A regeneration leaves a board as it is when the plan does not owe its stop.
        isReplaceable(defectsOf, document.scenes, scene),
    ),
  );
  return new TeachingPackageError(
    'SLIDES_NEED_REGENERATION',
    `لا يمكن إرسال الحزمة لأن الدرس لا يقدّم كل ما خُطّط له: ${statements
      .map(({ text }) => text)
      .join(' ')}`,
    {
      reason: 'math_planner_delivery',
      ...(settled
        ? {
            slides: rewritten.map((scene) => ({
              sceneId: scene.id,
              position: positions.get(scene.id) ?? scene.order,
              title: scene.title ?? '',
              codes: [
                ...new Set(
                  defects.flatMap(({ code, rewriteOutlineId }) =>
                    rewriteOutlineId === (scene.outlineId ?? scene.id) ? [code] : [],
                  ),
                ),
              ],
            })),
          }
        : {}),
      findings: defects.map(({ code, message, sceneId, outlineId, objectiveRef }) => ({
        ...(sceneId ? { sceneId } : {}),
        ...(outlineId ? { outlineId } : {}),
        ...(objectiveRef ? { objectiveRef } : {}),
        code,
        message,
      })),
    },
  );
}

/** The refusal for a section or a check pair the live Stage no longer has, or `null`. */
export function uncoveredSectionsRefusal(
  check: SubmitBookCheck | null,
): TeachingPackageError | null {
  if (!check || check.uncovered.length === 0) return null;
  const unitIds = [
    ...new Set(
      check.uncovered
        .filter((finding) => finding.notBySlide !== true)
        .map((finding) => finding.unitId)
        .filter((unitId): unitId is string => unitId !== null),
    ),
  ];
  return new TeachingPackageError(
    'ESSENTIAL_SECTION_UNCOVERED',
    `${check.uncovered.length} book section(s) are missing a slide the lesson must have (a teaching slide, a check's try-it or solution, or one check per slide); fix each before submitting`,
    {
      unitIds,
      findings: check.uncovered.map(({ sceneId, unitId, code, message }) => ({
        ...(sceneId ? { sceneId } : {}),
        ...(unitId ? { unitId } : {}),
        code,
        message,
      })),
    },
  );
}

/** The refusal for a slide the live Stage holds out of the book's order, or `null`. */
export function bookOrderRefusal(check: SubmitBookCheck | null): TeachingPackageError | null {
  if (!check || check.outOfOrder.length === 0) return null;
  const offendingSceneIds = [
    ...new Set(
      check.outOfOrder
        .map((finding) => finding.sceneId)
        .filter((sceneId): sceneId is string => sceneId !== null),
    ),
  ];
  return new TeachingPackageError(
    'TEACHING_MODEL_FLOW_MISMATCH',
    `the scene sequence does not follow the book (${check.outOfOrder[0]!.message}${
      check.outOfOrder.length > 1 ? `; +${check.outOfOrder.length - 1} more` : ''
    }); move each listed slide to its place in the book`,
    {
      reason: 'book_order',
      offendingSceneIds,
      findings: check.outOfOrder.map(({ sceneId, code, message }) => ({
        ...(sceneId ? { sceneId } : {}),
        code,
        message,
      })),
    },
  );
}
