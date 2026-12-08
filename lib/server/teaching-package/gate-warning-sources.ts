/**
 * Where a gate's warnings come from, and the one place the gates ask about them
 * (warning acceptance design, 28 Nov 2026).
 *
 * Owner, 28 Nov 2026: the code does not have the last word. A check that finds a problem
 * it cannot fix raises a **warning** (`GateWarning`) instead of refusing; a person fixes it
 * or waives it with a reason, and the waiver is recorded in Kafuo's backend. The rule that
 * says whether a waiver still counts is `gate-warnings.ts`; this module runs a gate's
 * sources through it.
 *
 * Both registries are EMPTY today. No real check is converted by the mechanism itself: each
 * of the owner's decisions (package auto-refusal review, 1–5 and 7) adds a source here, or
 * calls `resolveGateWarnings` where it sits in the gate. The sources are the seam the
 * gate tests use with fake warnings.
 *
 * A source MUST be a pure read: no paid call, no write, no lock. The resolve read answers a
 * person's «سيبها كده» and the reviewer's list, and Submit runs its sources on every attempt.
 *
 * A source reads the slides through `context.scenes()`, never through the owner-scoped
 * document store. Approve runs its sources inside the lifecycle transaction, which holds
 * `stage_meta FOR UPDATE`; the store opens a second connection that waits on that very row
 * and the request hangs until the client times out (`lifecycle.ts`, "WHY OUTSIDE"). PGlite
 * hides it, because its pool hands every caller the same connection, so a test cannot catch
 * it: the rule lives here.
 *
 * g5.v12 only (`isBookPartPlacementModel`). Every other Teaching Model keeps today's
 * refusals, raises no warning, and never reads an acceptance.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  isBookPartPlacementModel,
  isDevelopmentTeachingModel,
  isLessonBudgetModel,
} from '@/lib/server/teaching-package/book-coverage';
import {
  evaluateLessonNarrationBudget,
  LESSON_OVER_BUDGET,
  lessonBudgetLimits,
  type LessonBudgetSnapshotMetrics,
} from '@/lib/server/teaching-package/lesson-budget';
import { readRetainedVersionContext } from '@/lib/persistence/teaching-package';
import {
  resolveGateWarnings,
  slideScopeDigest,
  warningAcceptanceRequired,
  type GateWarning,
  type ResolvedWarning,
  type WarningAcceptanceRef,
  type WarningGate,
} from '@/lib/server/teaching-package/gate-warnings';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import { listInconclusiveScientificIssueReports } from '@/lib/server/teaching-package/scientific-issue-reports';
import { teachingIntentWarnings } from '@/lib/server/teaching-package/teaching-intent-warnings';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import type { AppScene } from '@/lib/types/stage';

/** What a source is given: the gate it serves, the version, the caller's queryable, and the version's live slides. */
export interface WarningContext {
  gate: WarningGate;
  version: TeachingPackageVersion;
  /** The caller's own queryable (pool outside a tx, tx inside Approve: never a second connection). */
  queryable: Queryable;
  /**
   * The live slides of the version's current Stage, read once on the caller's own
   * connection (the pool outside a transaction, the transaction inside one: never a second
   * one). Read on the first call only, so a gate with no source never loads the document.
   */
  scenes(): Promise<readonly AppScene[]>;
}

/** The current warnings of one gate for one version. Empty when it has none. */
export type WarningSource = (context: WarningContext) => Promise<GateWarning[]>;

export const SCIENTIFIC_ISSUE_REPORT_INCONCLUSIVE_WARNING_CODE =
  'SCIENTIFIC_ISSUE_REPORT_INCONCLUSIVE';

/**
 * SCI-02 (29 Nov 2026): inconclusive scientific issue reports surface as gate
 * warnings on g5.v12 only (`isBookPartPlacementModel` in `resolveGate`). On
 * every other Teaching Model, an `inconclusive` report neither refuses nor
 * warns — it remains stored and visible to the reviewer.
 *
 * Pure read: no paid call, no write, no lock. Reads slides ONLY through
 * `context.scenes()` (never through the owner-scoped document store) and names
 * only the slide position, title, and category (never `suspectedContent`).
 */
export const inconclusiveScientificIssueReportsSource: WarningSource = async (context) => {
  const scenes = await context.scenes();
  if (scenes.length === 0) return [];
  const reports = await listInconclusiveScientificIssueReports(context.queryable, {
    tenantId: context.version.tenantId,
    versionId: context.version.id,
    scenes,
  });
  if (reports.length === 0) return [];
  const positions = scenePlayPositions(scenes);
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const warnings: GateWarning[] = [];
  for (const report of reports) {
    const scene = byId.get(report.sceneId);
    if (!scene) continue;
    const position = positions.get(scene.id) ?? 1;
    const title = scene.title ?? '';
    warnings.push({
      code: SCIENTIFIC_ISSUE_REPORT_INCONCLUSIVE_WARNING_CODE,
      gate: context.gate,
      scope: {
        kind: 'slides',
        sceneIds: [scene.id],
        unitIds: [],
        digest: slideScopeDigest([scene]),
        key: report.id,
      },
      messageKey: 'teachingPackage.warnings.scientificIssueReportInconclusive',
      message: `Slide ${position} ("${title}") has an inconclusive scientific issue report (${report.category}) that could not be verified automatically.`,
      params: {
        position,
        title,
        category: report.category,
        reportId: report.id,
      },
      scenes: [{ id: scene.id, position, title: scene.title ?? null }],
      accepterRole: context.gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: true,
    });
  }
  return warnings;
};

/**
 * W5 (g5.v13 only): surface an open LESSON_OVER_BUDGET warning on Submit and Approve
 * so the admin must correct the lesson or explicitly accept the budget overrun using
 * the existing warning-acceptance path. Never fires on g5.v12 or older.
 */
export const lessonBudgetWarningSource: WarningSource = async (context) => {
  if (!isLessonBudgetModel(context.version.teachingModel)) return [];
  const scenes = await context.scenes();
  if (scenes.length === 0) return [];
  const meterInput = scenes.map((scene, idx) => ({
    id: scene.id,
    outlineId: scene.outlineId,
    order: typeof scene.order === 'number' ? scene.order : idx + 1,
    type: scene.type,
    title: scene.title,
    contentRole: (scene.content as { contentRole?: string } | undefined)?.contentRole,
    sourceContentUnitIds: scene.sourceContentUnitIds,
    actions: (scene.actions ?? []).map((a) => ({
      type: a.type,
      text: (a as { text?: string }).text,
    })),
  }));
  const { metrics: estimatedMetrics } = evaluateLessonNarrationBudget(meterInput);

  // F4 (g5.v13): prefer stored measured TTS minutes from the attempt snapshot when present.
  let storedMeasured: LessonBudgetSnapshotMetrics | undefined;
  // Experiment (owner, 1 Dec 2026): MATH maximum 30 / 30 from the attempt's subject.
  let storedSubjectCode: string | null = null;
  if (typeof (context.queryable as { query?: unknown })?.query === 'function') {
    try {
      const retained = await readRetainedVersionContext(context.queryable, context.version.id, {
        tenantId: context.version.tenantId,
      });
      const snapshot = retained?.inputSnapshot as
        | { lessonBudgetMeasured?: LessonBudgetSnapshotMetrics; subjectCode?: unknown }
        | undefined;
      storedMeasured = snapshot?.lessonBudgetMeasured;
      storedSubjectCode = typeof snapshot?.subjectCode === 'string' ? snapshot.subjectCode : null;
    } catch {
      // Fall back to estimated duration if snapshot cannot be read.
    }
  }

  const measuredExplanation = storedMeasured?.measuredExplanationMinutes ?? null;
  const measuredSolution = storedMeasured?.measuredSolutionMinutes ?? null;
  // Experiment (owner, 2 Dec 2026): the budget ignores audio length for now; the estimate decides.
  const effectiveMinutes = estimatedMetrics.estimatedExplanationMinutes;
  const durationSource: 'measured' | 'estimated' = 'estimated';

  const limits = lessonBudgetLimits(storedSubjectCode);
  const reasons: string[] = [];
  if (scenes.length > limits.maxScenes) {
    reasons.push(`scenes ${scenes.length} > ${limits.maxScenes}`);
  }
  if (effectiveMinutes > limits.maxExplanationMinutes) {
    reasons.push(
      `explanation ${effectiveMinutes} min (${durationSource}) > ${limits.maxExplanationMinutes} min`,
    );
  }
  if (reasons.length === 0) return [];
  return [
    {
      code: LESSON_OVER_BUDGET,
      gate: context.gate,
      scope: {
        kind: 'slides',
        sceneIds: scenes.map((s) => s.id),
        unitIds: [],
        digest: slideScopeDigest(scenes),
        key: `lesson:${context.version.id}`,
      },
      messageKey: 'teachingPackage.warnings.lessonOverBudget',
      message: `Lesson exceeds g5.v13 budget (${reasons.join('; ')})`,
      params: {
        sceneCount: scenes.length,
        explanationWords: estimatedMetrics.explanationWords,
        estimatedExplanationMinutes: estimatedMetrics.estimatedExplanationMinutes,
        measuredExplanationMinutes: measuredExplanation,
        measuredSolutionMinutes: measuredSolution,
        durationSource,
        reasons: reasons.join('; '),
      },
      scenes: [],
      accepterRole: context.gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: true,
    },
  ];
};

/** GTP DG4-L1: the checked board's warning codes. */
export const LECTURE_BOARD_STRIPPED = 'LECTURE_BOARD_STRIPPED';
export const LECTURE_BOARD_UNVERIFIED = 'LECTURE_BOARD_UNVERIFIED';
export const SLIDE_LATEX_INVALID = 'SLIDE_LATEX_INVALID';

/**
 * GTP DG4-L1 (g5.v16 only, d-14): a slide whose board the validators or the g5.v16 guard
 * stripped, whose board could not be verified, or whose slide LaTeX the strict check
 * flags raises a warning on Submit and Approve, so a person looks at it (or waives it).
 * Every pinned version: none. Pure read of `context.scenes()`; names codes and the slide
 * only, never board text.
 */
export const lectureBoardValidationSource: WarningSource = async (context) => {
  if (!isDevelopmentTeachingModel(context.version.teachingModel)) return [];
  const scenes = await context.scenes();
  const positions = scenePlayPositions(scenes);
  const warnings: GateWarning[] = [];
  for (const scene of scenes) {
    const record = scene.visualValidation;
    if (!record) continue;
    const position = positions.get(scene.id) ?? 1;
    const title = scene.title ?? '';
    const entries: Array<{ code: string; codes: string[]; key: string }> = [
      ...(record.board
        ? [
            {
              // 7 Dec 2026: `partial` (some elements removed) warns like a strip; a
              // `corrected` or `flagged` board is one a person still has to look at.
              code:
                record.board.outcome === 'stripped' || record.board.outcome === 'partial'
                  ? LECTURE_BOARD_STRIPPED
                  : LECTURE_BOARD_UNVERIFIED,
              codes: record.board.codes,
              key: 'board',
            },
          ]
        : []),
      ...(record.slideLatex
        ? [{ code: SLIDE_LATEX_INVALID, codes: record.slideLatex.codes, key: 'slide-latex' }]
        : []),
    ];
    for (const entry of entries) {
      warnings.push({
        code: entry.code,
        gate: context.gate,
        scope: {
          kind: 'slides',
          sceneIds: [scene.id],
          unitIds: [],
          digest: slideScopeDigest([scene]),
          key: `${scene.id}:${entry.key}`,
        },
        messageKey: `teachingPackage.warnings.${
          entry.code === LECTURE_BOARD_STRIPPED
            ? 'lectureBoardStripped'
            : entry.code === LECTURE_BOARD_UNVERIFIED
              ? 'lectureBoardUnverified'
              : 'slideLatexInvalid'
        }`,
        message: `Slide ${position} ("${title}"): ${entry.code} (${entry.codes.join(', ')}).`,
        params: { position, title, codes: entry.codes.join(',') },
        scenes: [{ id: scene.id, position, title: scene.title ?? null }],
        accepterRole: context.gate === 'approve' ? 'reviewer' : 'teacher',
        reasonRequired: true,
      });
    }
  }
  return warnings;
};

/**
 * GTP Fix Plan V1.1 D2 follow-up (g5.v16 only): teaching-intent concerns no automatic fix
 * settles (`teaching-intent-warnings.ts`).
 */
export const teachingIntentWarningSource: WarningSource = (context) =>
  teachingIntentWarnings(context);

/**
 * Each gate's warning sources, in the order the gate reads them.
 * SCI-02 (29 Nov 2026): `inconclusiveScientificIssueReportsSource` is registered
 * on both `submit` and `approve` (g5.v12 only, gated by `resolveGate`).
 * W5 (29 Nov 2026): `lessonBudgetWarningSource` is registered on both `submit` and
 * `approve` (g5.v13 only).
 */
export const WARNING_SOURCES: Record<WarningGate, WarningSource[]> = {
  submit: [
    inconclusiveScientificIssueReportsSource,
    lessonBudgetWarningSource,
    lectureBoardValidationSource,
    teachingIntentWarningSource,
  ],
  approve: [
    inconclusiveScientificIssueReportsSource,
    lessonBudgetWarningSource,
    lectureBoardValidationSource,
    teachingIntentWarningSource,
  ],
};

async function resolveGate(
  queryable: Queryable,
  gate: WarningGate,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[],
): Promise<ResolvedWarning[]> {
  if (!isBookPartPlacementModel(version.teachingModel)) return [];
  const context: WarningContext = {
    gate,
    version,
    queryable,
    scenes: (() => {
      let read: Promise<readonly AppScene[]> | null = null;
      return () => {
        read ??= readStageScenesOn(queryable, version.currentStageId);
        return read;
      };
    })(),
  };
  const raised = await Promise.all(
    WARNING_SOURCES[gate].map(async (source) => (await source(context)) ?? []),
  );
  // The gate a source serves is the gate its warnings belong to, whatever it wrote.
  return resolveGateWarnings(
    raised.flat().map((warning) => ({ ...warning, gate })),
    acceptances,
  );
}

/**
 * Every current warning of both gates, each with the recorded decision in force that
 * covers it: the answer of the resolve read, for Kafuo's backend.
 */
export async function resolveVersionWarnings(
  queryable: Queryable,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[] = [],
): Promise<ResolvedWarning[]> {
  const submit = await resolveGate(queryable, 'submit', version, acceptances);
  const approve = await resolveGate(queryable, 'approve', version, acceptances);
  return [...submit, ...approve];
}

/**
 * The gate's refusal. `WARNING_ACCEPTANCE_REQUIRED` names every warning of `gate` that no
 * valid acceptance covers, so a person sees the whole list and decides each one. A warning
 * whose acceptance went stale (its scope changed) is refused again. Nothing is thrown when
 * every warning is covered, and never off g5.v12.
 *
 * The one entry point of `submitForReview`, `submitBlockers` and `approve`, so the refusal
 * and the blocker list are the same warnings in the same order.
 */
export async function refuseUnacceptedGateWarnings(
  queryable: Queryable,
  gate: WarningGate,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[] = [],
): Promise<void> {
  const resolved = await resolveGate(queryable, gate, version, acceptances);
  const blocking = resolved.filter((warning) => !warning.accepted);
  if (blocking.length > 0) throw warningAcceptanceRequired(gate, blocking);
}
