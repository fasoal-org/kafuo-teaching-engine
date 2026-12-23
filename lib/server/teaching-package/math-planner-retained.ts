/**
 * What a mathematics Planner V3 attempt still proves after its run, read from what it
 * retained: its own Content Units, its book map, its teacher guide and the figures its Stage
 * stores. Every reader after the run (a regeneration, a restore, the review, Submit) starts
 * here, so one lesson never has two readings of its evidence.
 *
 * Nothing is guessed: what the retained rows do not say is absent, and an entry that needs it
 * is then not proved.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  isLearnerFirstModel,
  resolveSacredExerciseUnitIds,
  teacherParityBook,
  withTypedPracticeUnits,
} from '@/lib/server/teaching-package/book-coverage';
import {
  versionCoverageBook,
  type RetainedUnitShape,
  type VersionFactBookInput,
} from '@/lib/server/teaching-package/book-fact-context';
import { factUnitsOf } from '@/lib/server/teaching-package/book-fact-coverage';
import { bookPartMapFor } from '@/lib/server/teaching-package/book-part-placement';
import { resolveTeacherGuide } from '@/lib/server/teaching-package/guide-answers';
import { sourceUnitPromptText } from '@/lib/server/teaching-package/learner-first-source';
import {
  isBoundTo,
  retainedAssessments,
  type QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import {
  isBindingCurrent,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import type { AssessmentFigure } from '@/lib/server/teaching-package/math-planner-figures';
import { plannerGuideOf } from '@/lib/server/teaching-package/math-planner-pin';
import {
  askableFacts,
  type AssessmentPools,
} from '@/lib/server/teaching-package/math-planner-pools';
import { projectMathPlannerInput } from '@/lib/server/teaching-package/math-planner-projection';
import { plannerUnitFactsOf } from '@/lib/server/teaching-package/math-planner-values';
import { readSectionCoverageForVersion } from '@/lib/server/teaching-package/successor-model';
import {
  versionPlacementOnlyUnitIds,
  versionProfileCoverage,
} from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  GenerationInputSnapshot,
  SourceVisualManifestEntry,
} from '@/lib/types/teaching-package';

/** A Content Unit of the producing attempt, with the revision it was read from. */
export type RetainedPlannerUnit = RetainedUnitShape & {
  title?: string | null;
  contentRevisionId?: string | null;
};

/** A saved V3 lesson, by what its producing attempt retained. */
export interface RetainedPlannerLesson {
  version: VersionFactBookInput;
  snapshot: GenerationInputSnapshot;
  /** The producing attempt's own units, in full. */
  retainedUnits: readonly RetainedPlannerUnit[];
  /** The lesson's language: it decides which parser lines the units' text leaves out. */
  language: string | null | undefined;
}

/** A stored figure by what proves it: its bytes, and where the source prints it. */
const figureOf = (entry: SourceVisualManifestEntry): AssessmentFigure => ({
  id: entry.id,
  sha256: entry.sha256,
  ...(entry.sourceContentUnitIds ? { sourceContentUnitIds: entry.sourceContentUnitIds } : {}),
  ...(entry.sourceBlockIds ? { sourceBlockIds: entry.sourceBlockIds } : {}),
  ...(entry.figureLabel ? { figureLabel: entry.figureLabel } : {}),
  ...(entry.caption ? { caption: entry.caption } : {}),
});

/** The one revision the units were read from. Units of several revisions are of none. */
function revisionOf(units: readonly RetainedPlannerUnit[]): string | null {
  const revisions = new Set(units.map((unit) => unit.contentRevisionId ?? null));
  return revisions.size === 1 ? [...revisions][0]! : revisions.size === 0 ? null : 'several';
}

/** The book map as the run typed it, what each unit prints, and the guide resolved on both. */
function bookOf({ version, snapshot, retainedUnits }: RetainedPlannerLesson) {
  const book = withTypedPracticeUnits(
    snapshot.bookStructure,
    retainedUnits.map((unit) => ({
      id: String(unit.unitId),
      order: unit.orderIndex,
      role: unit.role,
      subtype: unit.subtype,
    })),
    version.teachingModel,
  );
  if (!book) return null;
  const facts = plannerUnitFactsOf(
    book,
    retainedUnits.map((unit) => ({ id: String(unit.unitId), text: unit.normalizedText })),
    { inlineQuestions: true },
  );
  const guide = plannerGuideOf(snapshot);
  return { book, facts, resolvedGuide: guide ? resolveTeacherGuide(guide, book, facts) : null };
}

/** The attempt's evidence, as its run read it. */
export async function readPlannerEvidence(
  db: Queryable,
  input: RetainedPlannerLesson & {
    /** The figures the Stage stores. Absent: no entry that needs a figure is proved. */
    visuals?: readonly SourceVisualManifestEntry[];
  },
): Promise<AssessmentEvidence> {
  const { version, snapshot, retainedUnits, language } = input;
  const { teachingModel } = version;
  const sacredExerciseUnitIds = new Set(
    resolveSacredExerciseUnitIds(snapshot.bookStructure, teachingModel, undefined).unitIds,
  );
  const book = await versionCoverageBook(db, version, snapshot, retainedUnits);
  const unitTexts = new Map(
    retainedUnits.map((unit) => [
      String(unit.unitId),
      sourceUnitPromptText(unit, {
        sacredExerciseUnitIds,
        learnerFirst: isLearnerFirstModel(teachingModel),
        language,
      }),
    ]),
  );
  return {
    guide: bookOf(input)?.resolvedGuide ?? null,
    guideItems: snapshot.teacherGuide?.items ?? [],
    unitTexts,
    // A printed fact is read from the book's own text, as the run reads it.
    factUnits: askableFacts(
      book
        ? factUnitsOf(
            book,
            new Map(retainedUnits.map((unit) => [String(unit.unitId), unit.normalizedText])),
          )
        : [],
      unitTexts,
    ),
    ...(input.visuals ? { figures: input.visuals.map(figureOf) } : {}),
    sourceRevision: revisionOf(retainedUnits),
  };
}

/**
 * What the lesson authorizes today, by the rules of the run: owners, skills, groups and
 * positions read again from the book. No figure is read here. Which of them the planning
 * request attached was not retained, so an item that needs one is withheld for that reason
 * alone, after everything else about it was proved.
 */
export async function readRetainedPools(
  db: Queryable,
  input: RetainedPlannerLesson & {
    evidence: AssessmentEvidence;
    teachingMode: string | null | undefined;
  },
): Promise<AssessmentPools | null> {
  const { version, snapshot, retainedUnits, evidence, teachingMode } = input;
  const { teachingModel } = version;
  const flow = snapshot.teachingFlow ?? [];
  const typed = bookOf(input);
  const required = await versionCoverageBook(db, version, snapshot, retainedUnits);
  const bookParts =
    typed && bookPartMapFor(teachingModel, typed.book, snapshot.learningObjectives, flow);
  const book =
    typed &&
    teacherParityBook(
      required ?? undefined,
      teachingModel,
      typed.facts,
      plannerGuideOf(snapshot),
      snapshot.subjectCode,
    );
  if (!typed || !bookParts || !book) return null;
  const essential = await readSectionCoverageForVersion(db, version.id);
  const coverage = versionProfileCoverage({
    snapshot,
    teachingModel,
    teachingMode,
    book: typed.book,
    units: retainedUnits,
    essentialUnitIds: essential?.essentialContentUnitIds,
  });
  return projectMathPlannerInput({
    lesson: { title: '' },
    subjectCode: snapshot.subjectCode ?? '',
    language: input.language ?? '',
    objectives: snapshot.learningObjectives,
    flow,
    book,
    bookParts,
    units: retainedUnits.map((unit, index) => ({
      id: String(unit.unitId),
      order: unit.orderIndex ?? index,
      title: unit.title ?? null,
      subtype: unit.subtype,
      text: evidence.unitTexts.get(String(unit.unitId)) ?? '',
    })),
    sourceRevision: evidence.sourceRevision ?? null,
    requiredUnitIds: [],
    coverage,
    placementOnlyIds: versionPlacementOnlyUnitIds({
      snapshot,
      teachingMode,
      units: retainedUnits,
      coverage,
    }).filter((id) => bookParts.units.has(id)),
    figures: [],
    withheldFigures: [],
    teacherGuide: snapshot.teacherGuide ?? null,
    resolvedGuide: typed.resolvedGuide,
    factUnits: evidence.factUnits,
    sourceText: '',
  }).pools;
}

/**
 * The binding a saved quiz may be written again from, or null when any of it is no longer
 * proved: the quiz of the plan as it was accepted, after what teaches its skills, on the same
 * evidence, and each item still offered to the same objective by the book itself.
 */
export function standingBinding(
  outlineId: string,
  lesson: {
    snapshot: Pick<GenerationInputSnapshot, 'mathPlannerAssessment' | 'mathPlannerCounts'>;
    /** The plan of the Stage. */
    outlines: readonly SceneOutline[];
    evidence: AssessmentEvidence;
    pools: AssessmentPools | null;
  },
): QuizBinding | null {
  const { snapshot, outlines, evidence, pools } = lesson;
  const record = snapshot.mathPlannerAssessment;
  if (!record || !pools) return null;
  const assessments = retainedAssessments(record, snapshot.mathPlannerCounts?.origins);
  const problems = assessments.problemsOf(assessments.resume(outlines));
  const binding = assessments.bindingOf(outlineId);
  if (problems.some((issue) => issue.outlineId === outlineId)) return null;
  if (!isBindingCurrent(binding, evidence)) return null;
  const pool = pools.objectives.find((entry) => entry.objectiveRef === binding.objectiveRef);
  if (pool?.assessmentPosition !== binding.assessmentPosition) return null;
  const offered = binding.items.every((item) => {
    if (!item.figureIds?.length) return pool.records.some((entry) => isBoundTo(item, entry));
    const { identity } = item;
    // Its figure is proved by the evidence above; the rest by how far the book let it come.
    return (
      identity.kind === 'item' &&
      pools.withheld.some(
        ({ unitId, label, reason }) =>
          unitId === identity.unitId && label === identity.label && reason.startsWith('figure_'),
      )
    );
  });
  return offered ? binding : null;
}
