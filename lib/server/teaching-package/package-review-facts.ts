/**
 * g5.v12 fact coverage in the package review (fact-coverage plan, 28 Nov 2026): the
 * written-text check of F-W2, and the server's half of F-W3's rubric item S8.
 *
 * The plan's own check (`book-fact-repair.ts`) reads key points, before a Scene is
 * written. This one reads what the learner sees and hears -- each Scene's title and
 * canvas -- and states, as S8 findings the server writes itself, every printed fact no
 * teaching slide of its lesson part carries (ids `b<n>`, after the reviewer's `f<n>`, the
 * leaks' `g<n>`, the issues' `i<n>` and the labels' `l<n>`):
 *
 * - a paragraph that has a slide: the finding names it, and the fix loop regenerates it
 *   once with the book's own sentence of the fact;
 * - a paragraph with no slide: the finding names no slide, and the fix loop inserts one
 *   there through the insertion service (`insertFactSlide`).
 *
 * The reviewer is told what is already stated, so it reports no fact twice, and what the
 * plan's check left (`factCoverage.missing`) as hints: it sees a paraphrase where the
 * check sees words, and invents nothing.
 *
 * Nothing here blocks a Submit: a finding the fix loop cannot close stays open with its
 * reason, as every finding does. Lesson text is never logged.
 */
import type { Queryable } from '@openmaic/storage/document/pg';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import type { AppDocument, AppStage } from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createLogger } from '@/lib/logger';
import {
  createOwnerBoundDocumentStore,
  type TransactionSource,
} from '@/lib/persistence/owner-bound-document-store';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import {
  readAllContentUnitsForVersion,
  readContentUnitsForAttempt,
  readVersionById,
} from '@/lib/persistence/teaching-package';
import { versionCoverageBook } from '@/lib/server/teaching-package/book-fact-context';
import {
  checkQuizReferences,
  factQuizReferences,
  isBankedCheckQuiz,
  quizUnitsNotTestedOf,
  QUIZ_UNIT_NOT_TESTED,
  type WrittenQuestionText,
} from '@/lib/server/teaching-package/check-quiz-keys';
import { guideAnswerContextOf } from '@/lib/server/teaching-package/guide-answer-context';
import type { BoundAssessment } from '@/lib/server/teaching-package/math-planner-assessment';
import {
  plannerStatementsOf,
  readPlannerJudge,
  type PlannerStage,
  type PlannerStatement,
} from '@/lib/server/teaching-package/math-planner-delivery';
import type { AssessmentEvidence } from '@/lib/server/teaching-package/math-planner-evidence';
import { printedItemOf, shortDigest } from '@/lib/server/teaching-package/math-planner-items';
import { mathPlannerPin } from '@/lib/server/teaching-package/math-planner-version';
import {
  factGapsInScenes,
  factNamedIn,
  factSlidesOfScenes,
  factUnitsOf,
  factUnitsOfParts,
  groupSlidesOf,
  structuralSceneIds,
  type FactGap,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';
import { insertionRequestFor } from '@/lib/server/teaching-package/agent-ops';
import {
  BOOK_FACT_CHECK,
  type ReviewerFinding,
  type ReviewFactCheck,
  type ReviewFactHint,
} from '@/lib/server/teaching-package/package-review-prompt';
import type {
  PackageReview,
  StoredFinding,
} from '@/lib/server/teaching-package/package-review-store';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import {
  insertGeneratedSlide,
  readInsertionContext,
  type InsertionGrant,
} from '@/lib/server/teaching-package/scene-insertion';
import { readLiveScene } from '@/lib/server/teaching-package/scene-regeneration-store';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import type { GenerationInputSnapshot, TeachingModelLineage } from '@/lib/types/teaching-package';
import type { AppScene } from '@/lib/types/stage';
import type { SceneOutline } from '@/lib/types/generation';

const log = createLogger('PackageReviewFacts');

/** One review's fact check: what the server states, what it hints, how it re-checks. */
export interface FactCheckOf {
  /** The server's own S8 findings of the first answer (ids `b<n>`). */
  stated: StoredFinding[];
  /** What the reviewer is told after the slides. */
  check: ReviewFactCheck;
  /** The facts no teaching slide of these Scenes carries (the fix loop's re-check). */
  gapsOf: (scenes: readonly AppScene[]) => FactGap[];
  /** unit id → the lesson part that owns it: the place of a slide the loop inserts. */
  parts: ReadonlyMap<string, number>;
  /**
   * g5.v12 (fact coverage F-W4): for each check quiz among these Scenes, the units of its
   * lesson part whose printed facts none of its questions names (the fix loop's re-check).
   */
  quizUntestedOf: (scenes: readonly AppScene[]) => QuizUntested[];
  /** The Scenes whose plan entry is structural: never the anchor of an inserted slide. */
  structuralSceneIds: ReadonlySet<string>;
  /** Mathematics Planner V3 only: the one judge of what the lesson owes of its plan. */
  planner?: PlannerCheck;
}

/** A check quiz and the units of its lesson part it tests no printed fact of. */
export interface QuizUntested {
  sceneId: string;
  unitIds: string[];
}

/** A quiz the question bank imports, as a written Scene (its plan entry names it). */
function bankedCheckQuizOf(scene: AppScene): boolean {
  return (
    (scene.content as { type?: unknown } | undefined)?.type === 'quiz' &&
    isBankedCheckQuiz({
      id: scene.outlineId ?? scene.id,
      type: (scene as { type?: unknown }).type as 'quiz',
      teachingStage: scene.teachingStage,
    })
  );
}

export function quizFindingsOf(
  untested: readonly QuizUntested[],
  scenes: readonly AppScene[],
  factUnits: readonly FactUnit[],
  idStart: number,
): StoredFinding[] {
  const positions = scenePlayPositions(scenes);
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const findings: StoredFinding[] = [];
  for (const quiz of untested) {
    const scene = byId.get(quiz.sceneId);
    const position = scene ? (positions.get(scene.id) ?? scene.order ?? 0) : null;
    const title = scene?.title ?? '';
    for (const unitId of quiz.unitIds) {
      const unit = factUnits.find(({ unit }) => String(unit.contentUnitId) === unitId);
      if (!unit) continue;
      // The facts a run keys the quiz on for this unit.
      const facts = factQuizReferences([unit], new Set()).map((own) => own.fact!.text);
      if (facts.length === 0) continue;
      const printed = facts.map((fact) => `«${fact}»`).join('، ');
      findings.push({
        id: `b${idStart + findings.length + 1}`,
        targetId: quiz.sceneId,
        targetTitle: title,
        targetOrder: scene?.order ?? null,
        check: QUIZ_UNIT_NOT_TESTED,
        severity: 'high',
        bookEvidence: { quote: '', unitId },
        whatIsWrong: `الاختبار ${position}: «${title}» لا يسأل عن ما يطبعه الكتاب: ${printed}.`,
        fixNote: `أعد كتابة الاختبار ليسأل سؤالًا إجابته كما يطبعها الكتاب: ${printed}. لا تسأل عن أي شيء لا يطبعه الكتاب.`,
        status: 'open',
        teacherReason: null,
        quizOf: { unitId },
      });
    }
  }
  return findings;
}

/** The bound question or fact as the book prints it, for the person who reads the finding. */
function printedNameOf(item: BoundAssessment, evidence: AssessmentEvidence): string {
  const { identity } = item;
  if (identity.kind === 'item') {
    const keyed = evidence.guide?.keyed.find(
      (entry) => String(entry.contentUnitId) === identity.unitId && entry.label === identity.label,
    );
    const text = evidence.unitTexts.get(identity.unitId);
    const siblings = evidence.guideItems.filter(
      (record) => String(record.contentUnitId) === identity.unitId,
    );
    const own = keyed && text ? printedItemOf(text, keyed, siblings)?.own : undefined;
    return [keyed?.display ?? identity.label, own?.replace(/\s+/gu, ' ').trim()]
      .filter(Boolean)
      .join(': ');
  }
  if (identity.kind === 'concept') return item.unitIds.join('، ');
  const facts = evidence.factUnits.filter(
    ({ unit }) => String(unit.contentUnitId) === identity.unitId,
  );
  return (
    factQuizReferences(facts, new Set())
      .map((reference) => reference.fact!.text)
      .find((text) => shortDigest(text) === identity.fact) ?? identity.unitId
  );
}

/** The mathematics Planner V3 judge of one version, for every state of its Scenes. */
export interface PlannerCheck {
  /** What these Scenes do not deliver of their plan, one finding per statement. */
  findingsOf: (
    scenes: readonly AppScene[],
    idStart?: number,
    plan?: PlannerStage['outline'],
  ) => StoredFinding[];
  /** The same as the fix loop asks it: which Scenes still have something wrong. */
  untestedOf: (scenes: readonly AppScene[]) => QuizUntested[];
  /** The lesson could not be judged: that is stated, and no finding is settled by it. */
  unchecked?: true;
}

/** A finding a person reads and no step of the review writes again. */
const forPerson = (
  id: string,
  finding: Pick<StoredFinding, 'targetId' | 'targetTitle' | 'targetOrder' | 'whatIsWrong'>,
): StoredFinding => ({
  ...finding,
  id,
  check: QUIZ_UNIT_NOT_TESTED,
  severity: 'high',
  bookEvidence: { quote: '', unitId: null },
  fixNote: finding.whatIsWrong,
  status: 'open',
  teacherReason: 'REGENERATION_REFUSED',
  quizOf: { unitId: '' },
});

/** What the review says when it could not check a V3 lesson: never silence, never a pass. */
export const plannerUncheckedFinding = (id = 'b1'): StoredFinding =>
  forPerson(id, {
    targetId: '',
    targetTitle: '',
    targetOrder: null,
    whatIsWrong:
      'تعذّر التحقق من أن الدرس يقدّم الاختبارات والوقفات المخطط لها. راجعها بنفسك قبل إرسال الحزمة أو اعتمادها.',
  });

/** What a person reads of each statement. Only one a new writing settles is ever written again. */
function plannerFindingsOf(
  statements: readonly PlannerStatement[],
  scenes: readonly AppScene[],
  idStart: number,
): StoredFinding[] {
  return statements.map((statement, index) => {
    const scene = scenes.find(({ id }) => id === statement.sceneId);
    const finding = forPerson(`b${idStart + index + 1}`, {
      targetId: statement.sceneId,
      targetTitle: scene?.title ?? '',
      targetOrder: scene?.order ?? null,
      whatIsWrong: statement.text,
    });
    const printed = statement.items.map((entry) => `«${entry}»`).join('، ');
    return {
      ...finding,
      severity: statement.blocking ? 'high' : 'medium',
      bookEvidence: { quote: '', unitId: statement.unitId || null },
      quizOf: { unitId: statement.unitId },
      ...(statement.rewritable
        ? {
            teacherReason: null,
            // The writer reads this line: the wording it already has, and nothing new.
            fixNote: `${printed ? `أعد كتابة الاختبار ليسأل سؤالًا إجابته كما يطبعها الكتاب: ${printed}. ` : ''}لا تسأل عن أي شيء لا يطبعه الكتاب.`,
          }
        : {}),
    };
  });
}

/** The saved lesson a V3 version is judged on. */
export async function loadPlannerStage(
  pool: ConnectableQueryable,
  versionId: string,
): Promise<PlannerStage> {
  const version = await readVersionById(pool as unknown as Queryable, versionId);
  const document =
    version &&
    ((await documentStore(pool).loadDocument(version.currentStageId)) as AppDocument | null);
  if (!document) throw new TeachingPackageError('STAGE_NOT_LIVE', 'the package stage is not live');
  return {
    outline: document.outline as PlannerStage['outline'],
    language: document.stage.language,
  };
}

/** The judge of a V3 version, or null for a version V3 did not plan. */
async function loadPlannerCheck(
  pool: ConnectableQueryable,
  version: { id: string; tenantId: string; teachingModel: TeachingModelLineage },
  snapshot: GenerationInputSnapshot,
  units: Parameters<typeof readPlannerJudge>[3],
  loadStage: () => Promise<PlannerStage>,
): Promise<PlannerCheck | null> {
  const pin = mathPlannerPin(snapshot);
  if (pin === 'none') return null;
  // A Planner this build does not know, or a lesson that could not be read: nothing here can
  // say what it owes, so nothing is settled and a person is told.
  const judge =
    pin === 'v3' &&
    (await loadStage()
      .then((stage) =>
        readPlannerJudge(pool as unknown as Queryable, version, snapshot, units, stage),
      )
      .catch((error: unknown) => {
        log.warn(
          `version ${version.id}: the lesson could not be checked against its plan`,
          JSON.stringify(describeErrorSafely(error)),
        );
        return null;
      }));
  if (!judge) {
    const planned = snapshot.mathPlannerAssessment?.bindings ?? [];
    const owned = planned.flatMap(({ items }) => items.flatMap(({ unitIds }) => unitIds));
    return {
      unchecked: true,
      findingsOf: (_scenes, idStart = 0) => [plannerUncheckedFinding(`b${idStart + 1}`)],
      untestedOf: (scenes) =>
        scenes.map(({ id, sourceContentUnitIds }) => ({
          sceneId: id,
          unitIds: ['', ...owned, ...(sourceContentUnitIds ?? []).map(String)],
        })),
    };
  }
  const { evidence, defectsOf } = judge;
  const statementsOf = (scenes: readonly AppScene[], plan?: PlannerStage['outline']) =>
    plannerStatementsOf(defectsOf(scenes, plan), scenes, snapshot.learningObjectives, (item) =>
      printedNameOf(item, evidence),
    );
  return {
    findingsOf: (scenes, idStart = 0, plan) =>
      plannerFindingsOf(statementsOf(scenes, plan), scenes, idStart),
    untestedOf: (scenes) =>
      statementsOf(scenes).map(({ sceneId, unitId }) => ({ sceneId, unitIds: [unitId] })),
  };
}

/**
 * The findings of a review once its repairs are done, against the judgement of the lesson as it
 * is now: what still stands stays with its own story, what is settled is closed, and what a
 * repair or a restored slide broke is added. In a V3 review every finding with `quizOf` is the
 * planner's. `now` is null when the lesson could not be checked again: that is said, and
 * nothing is closed.
 */
export function settlePlannerFindings(
  findings: readonly StoredFinding[],
  now: readonly StoredFinding[] | null,
): StoredFinding[] {
  const unchecked = plannerUncheckedFinding();
  const said = ({ targetId, whatIsWrong }: StoredFinding) => `${targetId}\u0000${whatIsWrong}`;
  const left = [...(now ?? [unchecked])];
  const take = (match: (finding: StoredFinding) => boolean) => {
    const at = left.findIndex(match);
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
  const open = (finding: StoredFinding) =>
    finding.quizOf !== undefined && finding.status === 'open';
  // The same sentence first, then the same quiz with another thing wrong.
  const exact = new Map(
    findings
      .filter(open)
      .map((finding) => [finding.id, take((entry) => said(entry) === said(finding))]),
  );
  const kept = findings.map((finding): StoredFinding => {
    if (!open(finding) || exact.get(finding.id)) return finding;
    const same = take(
      (entry) =>
        entry.targetId !== '' &&
        entry.targetId === finding.targetId &&
        entry.quizOf!.unitId === finding.quizOf!.unitId,
    );
    if (same)
      return {
        ...same,
        id: finding.id,
        teacherReason: same.teacherReason ?? finding.teacherReason,
      };
    // Its questions are right and its sound failed: that is still a person's.
    return now === null || finding.teacherReason === 'NARRATION_AUDIO_FAILED'
      ? finding
      : { ...finding, status: 'fixed', teacherReason: null };
  });
  const used = new Set(findings.map(({ id }) => id));
  const freshId = () => {
    let n = 1;
    while (used.has(`b${n}`)) n += 1;
    used.add(`b${n}`);
    return `b${n}`;
  };
  return [
    ...kept,
    ...left.map((finding) => ({
      ...finding,
      id: freshId(),
      teacherReason: finding.teacherReason ?? ('NOT_ATTEMPTED' as const),
    })),
  ];
}

const hintOf = (finding: StoredFinding): ReviewFactHint | null =>
  finding.factOf
    ? {
        unitId: finding.factOf.unitId,
        groupIndex: finding.factOf.groupIndex,
        kind: finding.factOf.kind,
        fact: finding.factOf.fact,
      }
    : null;

/**
 * The facts no written slide carries, as the S8 findings the server states. Each names
 * the slide that teaches the paragraph the book prints the fact in (the one sharing most
 * of the paragraph's words among the teaching slides citing its unit), or no slide when
 * the paragraph has none. Its severity is high when the fact could be examined.
 */
export function bookFactFindingsOf(
  gaps: readonly FactGap[],
  scenes: readonly AppScene[],
  unitTexts: ReadonlyMap<string, string>,
  outlines: readonly SceneOutline[] = [],
): StoredFinding[] {
  const positions = scenePlayPositions(scenes);
  // The same reading as the gap check's: a cover or a transition teaches nothing (review L5).
  const written = factSlidesOfScenes(scenes, outlines);
  const findings: StoredFinding[] = [];
  for (const gap of gaps) {
    const text = unitTexts.get(gap.unitId);
    const citing = scenes.flatMap((scene, index) => {
      const slide = written[index];
      return slide?.teaches && slide.unitIds.includes(gap.unitId) ? [{ scene, slide }] : [];
    });
    const owner =
      text === undefined
        ? undefined
        : groupSlidesOf(
            text,
            citing.map((one) => one.slide),
          )[gap.groupIndex];
    const scene = owner === undefined ? undefined : citing[owner]?.scene;
    const position = scene ? (positions.get(scene.id) ?? scene.order ?? 0) : null;
    const title = scene?.title ?? '';
    findings.push({
      id: `b${findings.length + 1}`,
      targetId: scene?.id ?? '',
      targetTitle: title,
      targetOrder: scene?.order ?? null,
      check: BOOK_FACT_CHECK,
      severity: gap.fact.examinable ? 'high' : 'medium',
      bookEvidence: { quote: gap.fact.sentence, unitId: gap.unitId },
      whatIsWrong: scene
        ? `الشريحة ${position}: «${title}» لا تعلّم ما يطبعه الكتاب: «${gap.fact.text}».`
        : `لا توجد شريحة تعلّم ما يطبعه الكتاب: «${gap.fact.text}».`,
      fixNote: scene
        ? `أضف إلى الشريحة جملة الكتاب كما هي: «${gap.fact.sentence}»`
        : `أضف شريحة تعلّم ما يطبعه الكتاب هنا: «${gap.fact.sentence}»`,
      status: 'open',
      teacherReason: null,
      factOf: {
        unitId: gap.unitId,
        groupIndex: gap.groupIndex,
        kind: gap.fact.kind,
        fact: gap.fact.text,
        sentence: gap.fact.sentence,
      },
    });
  }
  return findings;
}

/**
 * The plan's own record (`factCoverage.missing`, what its one repair round left) as the
 * reviewer's hints: every fact of it, less the ones the server states here.
 */
export function planFactHintsOf(
  record: unknown,
  stated: readonly StoredFinding[],
): ReviewFactHint[] {
  const missing = (record as { missing?: unknown } | null | undefined)?.missing;
  if (!Array.isArray(missing)) return [];
  const hints: ReviewFactHint[] = [];
  for (const entry of missing) {
    if (!entry || typeof entry !== 'object') continue;
    const { unitId, groupIndex, kind, fact } = entry as Record<string, unknown>;
    if (typeof unitId !== 'string' || typeof groupIndex !== 'number' || typeof fact !== 'string') {
      continue;
    }
    if (
      stated.some((finding) => finding.factOf?.unitId === unitId && finding.factOf.fact === fact)
    ) {
      continue;
    }
    hints.push({ unitId, groupIndex, kind: typeof kind === 'string' ? kind : '', fact });
  }
  return hints;
}

/**
 * Whether the reviewer's own S8 finding is a fact the server already states: a
 * duplicate, dropped so one fact is one finding.
 */
export function duplicateStatedFact(
  finding: ReviewerFinding,
  stated: readonly StoredFinding[],
): boolean {
  return (
    finding.check === BOOK_FACT_CHECK &&
    stated.some(
      (own) =>
        own.factOf !== undefined &&
        factNamedIn(
          { text: own.factOf.fact, aliases: [] },
          `${finding.whatIsWrong} ${finding.bookEvidence.quote}`,
        ),
    )
  );
}

/**
 * The fact check of one review, or `null` on every other Teaching Model and on a g5.v12
 * package whose attempt pinned no book map or flow (nothing is checked, as for every
 * gate without its authority). The run's coverage book is rebuilt as Submit rebuilds it
 * (`checkSubmitBookRules`); the unit texts are the producing attempt's, in full.
 */
export async function loadFactCheck(
  pool: ConnectableQueryable,
  review: Pick<PackageReview, 'tenantId' | 'versionId'>,
  attempt: { teachingModel: TeachingModelLineage; inputSnapshot: GenerationInputSnapshot } | null,
  sourceAttemptId: string,
  scenes: readonly AppScene[],
  outlines: readonly SceneOutline[],
  /** Read for a V3 version only. */
  loadStage: () => Promise<PlannerStage> = () => loadPlannerStage(pool, review.versionId),
): Promise<FactCheckOf | null> {
  if (!attempt) return null;
  const snapshot = attempt.inputSnapshot;
  const scope = { tenantId: review.tenantId };
  const [retained, texts] = await Promise.all([
    readAllContentUnitsForVersion(pool as unknown as Queryable, review.versionId, scope),
    readContentUnitsForAttempt(pool as unknown as Queryable, sourceAttemptId, scope),
  ]);
  const version = {
    id: review.versionId,
    tenantId: review.tenantId,
    teachingModel: attempt.teachingModel,
  };
  const coverageBook = await versionCoverageBook(
    pool as unknown as Queryable,
    version,
    snapshot,
    retained.units,
  );
  // Mathematics Planner V3: the label decides. Its lesson is answered for even where the
  // book map cannot be read again: what cannot be proved is said, never passed over.
  const planner = await loadPlannerCheck(pool, version, snapshot, retained.units, loadStage);
  if (!coverageBook && !planner) return null;
  const unitTexts = new Map(texts.map((unit) => [String(unit.unitId), unit.normalizedText]));
  const gapsOf = (live: readonly AppScene[]) =>
    coverageBook ? factGapsInScenes(live, outlines, coverageBook, unitTexts) : [];
  const slideFindings = bookFactFindingsOf(gapsOf(scenes), scenes, unitTexts, outlines);
  // g5.v12 (fact coverage F-W4): each check quiz tests a printed fact of each unit of its
  // lesson part. A unit one of ITS OWN keyed items tests (a cited, non-choice item, as in
  // the run) is tested by the book's own question.
  const factUnits = coverageBook ? factUnitsOf(coverageBook, unitTexts) : [];
  const guide = guideAnswerContextOf({
    teachingModel: attempt.teachingModel,
    snapshot,
    units: texts as never,
    // Only the resolved items are read here, never the unit texts.
    language: null,
  })?.resolved;
  const quizUntestedOf = (live: readonly AppScene[]): QuizUntested[] =>
    planner?.untestedOf(live) ??
    live.flatMap((scene) => {
      if (!coverageBook || !bankedCheckQuizOf(scene)) return [];
      const unitIds = quizUnitsNotTestedOf(
        (scene.content as { questions?: WrittenQuestionText[] } | undefined)?.questions,
        factUnitsOfParts(coverageBook, scene.sourceContentUnitIds, factUnits),
        new Set(
          (
            checkQuizReferences(
              { sourceContentUnitIds: scene.sourceContentUnitIds ?? [] },
              guide,
              undefined,
              undefined,
              undefined,
              // Experiment (1 Dec 2026): the same part fallback as the run.
              coverageBook,
            ) as Array<{ item: { contentUnitId: string } }>
          ).map((reference) => String(reference.item.contentUnitId)),
        ),
      );
      return unitIds.length > 0 ? [{ sceneId: scene.id, unitIds }] : [];
    });
  const stated = [
    ...slideFindings,
    ...(planner
      ? planner.findingsOf(scenes, slideFindings.length)
      : quizFindingsOf(quizUntestedOf(scenes), scenes, factUnits, slideFindings.length)),
  ];
  const partOf = new Map<string, number>();
  for (const unit of coverageBook?.units ?? []) {
    if (unit.partIndex !== undefined) partOf.set(String(unit.contentUnitId), unit.partIndex);
  }
  return {
    stated,
    check: {
      stated: stated.map(hintOf).filter((hint): hint is ReviewFactHint => hint !== null),
      hints: planFactHintsOf((snapshot as { factCoverage?: unknown }).factCoverage, stated),
    },
    gapsOf,
    parts: partOf,
    quizUntestedOf,
    structuralSceneIds: structuralSceneIds(scenes, outlines),
    ...(planner ? { planner } : {}),
  };
}

/** What the fix loop asks the insert path for one paragraph the lesson has no slide for. */
export interface FactSlideInsertRequest {
  review: Pick<PackageReview, 'id' | 'tenantId' | 'versionId' | 'stageId'>;
  /** The unit whose paragraph has no slide. */
  unitId: string;
  /** The paragraph group of the unit (0-based); absent when the reviewer's quote named none. */
  groupIndex?: number;
  /** The slide the new one goes after (`null`: the service places it). */
  afterSceneId: string | null;
  /** Deterministic: a resumed run replays the insertion instead of paying for it again. */
  idempotencyKey: string;
  /** The instruction the planner reads: the book's own sentences of the facts. */
  instruction: string;
  reason: string;
  /** The system actor the insertion is recorded under (`PACKAGE_REVIEWER_ACTOR`). */
  actorRef: string;
}

/** Inserts one slide and answers it as it is live now. */
export type InsertFactSlide = (request: FactSlideInsertRequest) => Promise<AppScene>;

function documentStore(pool: ConnectableQueryable) {
  return createOwnerBoundDocumentStore<AppScene, AppStage>({
    pool: pool as unknown as TransactionSource,
    ownerId: TEACHING_PACKAGE_STAGE_OWNER,
    validateScene: validateAppScene,
    validateStage: validateAppStage,
  });
}

/**
 * Production (`defaultReviewDeps`): one slide for a paragraph the lesson has none,
 * through the insertion service the editor and the Agent API use (`insertGeneratedSlide`).
 * The service runs to completion -- plan, content, actions, voice -- and commits it under
 * the Stage mutex; a request whose key already names a run replays it. The slide is
 * answered as it is live now, never as an earlier run stored it.
 */
export async function insertFactSlide(request: FactSlideInsertRequest): Promise<AppScene> {
  const pool = (await getServerPersistenceProvider(process.env.DATABASE_URL ?? '')).pool;
  const { review } = request;
  // Never a learner: the actor is the reviewer's own (through `actor`).
  const grant: InsertionGrant = {
    tenantId: review.tenantId,
    versionId: review.versionId,
    stageId: review.stageId,
    learnerKey: request.actorRef,
  };
  const context = await readInsertionContext(pool, grant);
  if (context.unsupportedReason || !context.flow) {
    throw new TeachingPackageError(
      'INSERTION_NOT_SUPPORTED',
      'a slide cannot be generated for this package',
      { reason: context.unsupportedReason ?? 'no_flow' },
    );
  }
  const document = (await documentStore(pool).loadDocument(review.stageId)) as AppDocument | null;
  if (!document) throw new TeachingPackageError('STAGE_NOT_LIVE', 'the package stage is not live');
  const parsed = insertionRequestFor(
    {
      unitIds: [request.unitId],
      afterSceneId: request.afterSceneId,
      instruction: request.instruction,
      reason: request.reason,
      idempotencyKey: request.idempotencyKey,
    },
    document.scenes,
    context.flow,
    Date.now(),
    context.blocks,
  );
  const response = await insertGeneratedSlide(
    grant,
    {
      ...parsed,
      // The one insertion a cited unit allows: a slide for one of its paragraph groups.
      // The reviewer's own finding may name no paragraph (-1): it is still a printed
      // fact's slide, and a unit that already has slides must not refuse it (review M1).
      factGroup: { unitId: request.unitId, groupIndex: request.groupIndex ?? -1 },
    },
    { pool, actor: { actorRef: request.actorRef, sessionRef: null } },
  );
  const inserted = response.body.insertion;
  if (response.status !== 200 || inserted.status !== 'succeeded') {
    throw new TeachingPackageError(
      'SCENE_INSERTION_IN_PROGRESS',
      'the inserted slide is not on the Stage yet',
    );
  }
  // The slide as it is live now, never the stored copy (a person may have changed it
  // since an earlier run inserted it).
  const live = await readLiveScene(
    pool as unknown as Queryable,
    review.stageId,
    inserted.newSceneId,
  );
  if (!live) {
    throw new TeachingPackageError('NOT_FOUND', 'the inserted slide is no longer on the Stage');
  }
  log.info(
    `review ${review.id}: a slide was inserted for unit ${request.unitId} paragraph ${
      request.groupIndex === undefined ? '?' : request.groupIndex + 1
    } (S8)`,
  );
  return live.scene;
}
