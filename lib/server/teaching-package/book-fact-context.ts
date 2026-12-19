/**
 * g5.v12 fact coverage (fact-coverage plan, 28 Nov 2026): the coverage book of a version's
 * producing attempt, rebuilt as Submit rebuilds the run's own book
 * (`checkSubmitBookRules`): the pinned map, every listed unit with retainable text
 * required, and the lesson's parts. The package review's fact check and a check quiz's
 * regeneration read the same book the run planned with.
 *
 * `null` on every other Teaching Model and on a g5.v12 package whose attempt pinned no
 * book map or flow: then, as for every gate without its authority, nothing is checked.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  isBookPartPlacementModel,
  isGuideAnswerModel,
  withTypedPracticeUnits,
  type CoverageBookStructure,
} from '@/lib/server/teaching-package/book-coverage';
import {
  factUnitsOf,
  factUnitsOfParts,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';
import {
  bookPartMapFor,
  listedPartUnitIds,
} from '@/lib/server/teaching-package/book-part-placement';
import { correctionCoverageBook } from '@/lib/server/teaching-package/outline-correction';
import { versionProfileCoverage } from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import { readSectionCoverageForVersion } from '@/lib/server/teaching-package/successor-model';
import type { GenerationInputSnapshot, TeachingModelLineage } from '@/lib/types/teaching-package';

export interface VersionFactBookInput {
  id: string;
  tenantId: string;
  teachingModel: TeachingModelLineage;
}

/** The retained units a version resolves to, as the typed book and the rule read them. */
export interface RetainedUnitShape {
  orderIndex?: number;
  unitId: string;
  role: string;
  subtype: string | null;
  normalizedText: string;
}

export async function versionCoverageBook(
  pool: Queryable,
  version: VersionFactBookInput,
  snapshot: GenerationInputSnapshot,
  retainedUnits: readonly RetainedUnitShape[],
): Promise<CoverageBookStructure | null> {
  if (!isBookPartPlacementModel(version.teachingModel)) return null;
  const flow = snapshot.teachingFlow;
  if (!snapshot.bookStructure || !flow || flow.length === 0) return null;
  const coverage = await readSectionCoverageForVersion(pool, version.id);
  // The same typed book the run read (an untyped practice unit is an exercise). Without the
  // retained units the parts cannot be rebuilt: only the book map's own required units.
  const book = isGuideAnswerModel(version.teachingModel)
    ? withTypedPracticeUnits(
        snapshot.bookStructure,
        retainedUnits.map((unit) => ({
          id: unit.unitId,
          order: unit.orderIndex,
          role: unit.role,
          subtype: unit.subtype,
        })),
        version.teachingModel,
      )
    : snapshot.bookStructure;
  const parts =
    retainedUnits.length > 0
      ? bookPartMapFor(version.teachingModel, book, snapshot.learningObjectives, flow)
      : null;
  // The run's rule: a listed unit is required taught only when it has retainable text.
  const retainedIds = new Set(retainedUnits.map((unit) => String(unit.unitId)));
  // The run's own rule for a package made on a mathematics whiteboard instruction profile
  // (`whiteboard-profile-coverage.ts`). Empty for every other package.
  const profile = versionProfileCoverage({
    snapshot,
    teachingModel: version.teachingModel,
    book,
    units: retainedUnits,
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
  return (
    correctionCoverageBook(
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
    ) ?? null
  );
}

/**
 * g5.v12 (fact coverage F-W4): the printed facts of the lesson parts `cited` belong to --
 * a check quiz cites its objective block's units -- read off the version's own book and
 * retained text. `undefined` when they cannot be read (no attempt, a failed read): the quiz
 * is then regenerated from its keyed items alone, as before. Never throws: a regeneration is
 * never refused for a record.
 */
export async function versionPartFactUnits(
  pool: Queryable,
  version: VersionFactBookInput,
  snapshot: GenerationInputSnapshot | undefined,
  retainedUnits: readonly RetainedUnitShape[],
  cited: readonly string[],
): Promise<FactUnit[] | undefined> {
  try {
    if (!snapshot) return undefined;
    const book = await versionCoverageBook(pool, version, snapshot, retainedUnits);
    if (!book) return undefined;
    const unitTexts = new Map(
      retainedUnits.map((unit) => [String(unit.unitId), unit.normalizedText]),
    );
    return factUnitsOfParts(book, cited, factUnitsOf(book, unitTexts));
  } catch {
    return undefined;
  }
}
