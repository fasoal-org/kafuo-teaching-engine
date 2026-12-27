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
import {
  readAllContentUnitsForVersion,
  readRetainedVersionContext,
} from '@/lib/persistence/teaching-package';
import {
  plannerStatementsOf,
  plannerWarningGroupsOf,
  readPlannerJudge,
  type PlannerDefect,
} from '@/lib/server/teaching-package/math-planner-delivery';
import { mathPlannerPin } from '@/lib/server/teaching-package/math-planner-version';
import {
  boardRenderScopeDigest,
  resolveGateWarnings,
  slideScopeDigest,
  unitScopeDigest,
  warningAcceptanceRequired,
  type GateWarning,
  type ResolvedWarning,
  type WarningAcceptanceRef,
  type WarningGate,
} from '@/lib/server/teaching-package/gate-warnings';
import {
  WB_PREFLIGHT_REFER_MISSING,
  WB_PREFLIGHT_REPLAY_FAILED,
  WB_PREFLIGHT_TARGET_KIND,
  WB_PREFLIGHT_TARGET_MISSING,
} from '@/lib/server/teaching-package/lecture-board-preflight';
import {
  boardDerivedValidation,
  boardValidationInputDigest,
  holdsExpandableBoard,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import { liveTeacherWarnings } from './whiteboard-episode/live-teacher-warnings';
import { checkSubmitBookRules } from './submit-book-rules';
import { boardSourceWarnings } from './whiteboard-episode/board-source-warnings';
import { openReviewFindingsWarnings } from '@/lib/server/teaching-package/review-findings-warning';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import { listInconclusiveScientificIssueReports } from '@/lib/server/teaching-package/scientific-issue-reports';
import {
  boardIssueWarnings,
  whiteboardPredecessorWarnings,
  whiteboardRenderedEvidenceWarnings,
} from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import {
  readPlanOutlines,
  teachingIntentWarnings,
} from '@/lib/server/teaching-package/teaching-intent-warnings';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import type {
  AppScene,
  SceneBoardEvidence,
  SceneBoardPreflightFinding,
  SceneVisualValidation,
} from '@/lib/types/stage';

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
  /**
   * The subject of the version's current Stage, read on the caller's own connection on the
   * first call only (`null`: not known). Asked for only when a board in the expandable
   * format has to be validated again, so no other gate reads it.
   */
  subjectCode?(): Promise<string | null>;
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
  // F4 (g5.v13): prefer stored measured TTS minutes from the attempt snapshot when present.
  let storedMeasured: LessonBudgetSnapshotMetrics | undefined;
  // Experiment (owner, 1 Dec 2026): MATH maximum 30 / 30 from the attempt's subject.
  let storedSubjectCode: string | null = null;
  let nativeOutlines: Awaited<ReturnType<typeof readPlanOutlines>> = [];
  const unitRoles = new Map<string, string>();
  if (typeof (context.queryable as { query?: unknown })?.query === 'function') {
    try {
      const retained = await readRetainedVersionContext(context.queryable, context.version.id, {
        tenantId: context.version.tenantId,
      });
      const snapshot = retained?.inputSnapshot as
        | (NonNullable<typeof retained>['inputSnapshot'] & {
            lessonBudgetMeasured?: LessonBudgetSnapshotMetrics;
          })
        | undefined;
      storedMeasured = snapshot?.lessonBudgetMeasured;
      storedSubjectCode = typeof snapshot?.subjectCode === 'string' ? snapshot.subjectCode : null;
      if (scenes.some((scene) => scene.type === 'whiteboard-episode')) {
        for (const unit of snapshot?.bookStructure?.units ?? []) {
          unitRoles.set(String(unit.contentUnitId), unit.element ?? unit.kind ?? '');
        }
        nativeOutlines = await readPlanOutlines(context.queryable, context.version.currentStageId);
      }
    } catch {
      // Fall back to information available on the live scenes.
    }
  }
  const nativeOutlinesById = new Map(
    nativeOutlines
      .filter((outline) => outline.type === 'whiteboard-episode')
      .map((outline) => [outline.id, outline]),
  );
  const meterInput = scenes.map((scene, idx) => {
    const nativeOutline =
      scene.type === 'whiteboard-episode' && scene.outlineId
        ? nativeOutlinesById.get(scene.outlineId)
        : undefined;
    const unitIds = scene.sourceContentUnitIds ?? nativeOutline?.sourceContentUnitIds;
    return {
      id: scene.id,
      outlineId: scene.outlineId,
      order: typeof scene.order === 'number' ? scene.order : idx + 1,
      type: scene.type,
      title: scene.title,
      contentRole: (scene.content as { contentRole?: string } | undefined)?.contentRole,
      teachingRole: nativeOutline?.teachingRole,
      sourceContentUnitIds: unitIds,
      sourceContentUnitRoles: nativeOutline
        ? unitIds?.map((id) => unitRoles.get(String(id)) ?? '')
        : undefined,
      actions: (scene.actions ?? []).map((a) => ({
        type: a.type,
        text: (a as { text?: string }).text,
      })),
    };
  });
  const { metrics: estimatedMetrics } = evaluateLessonNarrationBudget(meterInput);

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
 * The render pre-flight of a board in the expandable format found a defect. Always its own
 * warning: it never rides on a board warning and a board warning never covers it.
 */
export const LECTURE_BOARD_RENDER_DEFECT = 'LECTURE_BOARD_RENDER_DEFECT';

/**
 * The pre-flight findings a render warning names: every finding but those the Whiteboard
 * Checker's own stored findings of the same scene already hold, for the same drawing in
 * the same defect class. Nothing else leaves a finding out. The unit is one pair of a
 * pre-flight code and an id.
 *
 * | Defect class | Pre-flight finding, and the id it stores | Checker finding, and where it stores that id |
 * |---|---|---|
 * | A transform's target is not on the board | `WB_PREFLIGHT_TARGET_MISSING` raised by a `wb_transform`: the target | `WB_REF_UNKNOWN`: the entry is named by the transform's own id and keeps the transform, so the target is its `original.elementId` |
 * | A transform does not fit the kind of its target | `WB_PREFLIGHT_TARGET_KIND`: the target | `WB_TRANSFORM_TARGET_KIND`: the target is the entry's `original.elementId` |
 * | A reference names a drawing that is not on the board | `WB_PREFLIGHT_REFER_MISSING`: the named id | `WB_REFER_TARGET_INVALID`: the named id is the entry's `elementId` |
 *
 * No class, never left out: `WB_LATEX_RENDER_FAILED`, `WB_PREFLIGHT_REPLAY_FAILED`,
 * `WB_PREFLIGHT_NON_FINITE`, `WB_PREFLIGHT_DRAWING_INVALID`, a
 * `WB_PREFLIGHT_TARGET_MISSING` raised by a `wb_delete`, and any finding with no id. A
 * stored finding does not say which operation raised it, so the target of a missing-target
 * finding counts as a transform's only when no `wb_delete` of the scene names that id.
 *
 * "The checker's own stored findings" are the evidence entries with `source: 'validator'`.
 * A guard entry never counts, nor does a code that is only listed in the board's codes, nor
 * an entry the evidence limit left out: the rule errs towards asking.
 */
export function boardRenderFindings(
  findings: readonly SceneBoardPreflightFinding[],
  evidence: readonly SceneBoardEvidence[] | undefined,
  actions: readonly unknown[] | undefined,
): SceneBoardPreflightFinding[] {
  const validator = (evidence ?? []).filter((entry) => entry.source === 'validator');
  const transformTargets = (code: string): Set<string> =>
    new Set(
      validator.flatMap((entry) => {
        const original = entry.original as { type?: unknown; elementId?: unknown } | undefined;
        return entry.code === code &&
          original?.type === 'wb_transform' &&
          typeof original.elementId === 'string'
          ? [original.elementId]
          : [];
      }),
    );
  const unknownTargets = transformTargets('WB_REF_UNKNOWN');
  const wrongKindTargets = transformTargets('WB_TRANSFORM_TARGET_KIND');
  const invalidReferences = new Set(
    validator.flatMap((entry) =>
      entry.code === 'WB_REFER_TARGET_INVALID' && entry.elementId ? [entry.elementId] : [],
    ),
  );
  const deleteTargets = new Set(
    (actions ?? []).flatMap((action) => {
      const record = action as { type?: unknown; elementId?: unknown } | null;
      return record?.type === 'wb_delete' && typeof record.elementId === 'string'
        ? [record.elementId]
        : [];
    }),
  );
  const held = (code: string, id: string): boolean =>
    code === WB_PREFLIGHT_TARGET_MISSING
      ? !deleteTargets.has(id) && unknownTargets.has(id)
      : code === WB_PREFLIGHT_TARGET_KIND
        ? wrongKindTargets.has(id)
        : code === WB_PREFLIGHT_REFER_MISSING && invalidReferences.has(id);
  return findings.flatMap((finding) => {
    if (finding.elementIds.length === 0) return [finding];
    const left = finding.elementIds.filter((id) => !held(finding.code, id));
    return left.length > 0 ? [{ code: finding.code, elementIds: left }] : [];
  });
}

/** The admin's copy key of each board warning. */
const BOARD_WARNING_COPY: Readonly<Record<string, string>> = {
  [LECTURE_BOARD_STRIPPED]: 'lectureBoardStripped',
  [LECTURE_BOARD_UNVERIFIED]: 'lectureBoardUnverified',
  [SLIDE_LATEX_INVALID]: 'slideLatexInvalid',
  [LECTURE_BOARD_RENDER_DEFECT]: 'lectureBoardRenderDefect',
};

/**
 * The board validation in force for one stored scene, at the gate.
 *
 * A scene with no board in the expandable format: its stored record, exactly as before.
 * A scene with one: its stored record while that record was computed from the scene as it
 * is stored (the digest of the checked input is the scene's own). A record that is missing
 * or stale is computed again here by the same validation, in memory: nothing is written,
 * and the result is the one this attempt's warnings are collected from. A validation that
 * cannot be completed is never read as "nothing found".
 */
async function boardValidationInForce(
  scene: AppScene,
  context: WarningContext,
): Promise<{ record: SceneVisualValidation | undefined; inputDigest: string | null }> {
  const stored = scene.visualValidation;
  if (!holdsExpandableBoard(scene.actions)) return { record: stored, inputDigest: null };
  const teachingModel = context.version.teachingModel;
  let inputDigest: string | null = null;
  try {
    inputDigest = boardValidationInputDigest({
      sceneId: scene.id,
      teachingModel,
      actions: scene.actions ?? [],
    });
    if (stored?.boardStandalone?.inputDigest === inputDigest) {
      return { record: stored, inputDigest };
    }
    let subjectCode: string | null = null;
    try {
      subjectCode = (await context.subjectCode?.()) ?? null;
    } catch {
      // The subject narrows two graph rules only; the board is still validated without it.
    }
    const derived = boardDerivedValidation({ scene, previous: stored, teachingModel, subjectCode });
    return {
      record: { ...(stored?.slideLatex ? { slideLatex: stored.slideLatex } : {}), ...derived },
      inputDigest,
    };
  } catch {
    // The board could not be validated here at all. What the stored record says of the
    // board and of the slide still stands, no state supports a `complete` claim, and one
    // finding that names no drawing, which nothing leaves out, asks a person to look.
    return {
      record: {
        ...(stored?.board ? { board: stored.board } : {}),
        ...(stored?.slideLatex ? { slideLatex: stored.slideLatex } : {}),
        boardPreflight: { findings: [{ code: WB_PREFLIGHT_REPLAY_FAILED, elementIds: [] }] },
      },
      inputDigest: inputDigest ?? '',
    };
  }
}

/**
 * GTP DG4-L1 (g5.v16 only, d-14): a slide whose board the validators or the g5.v16 guard
 * stripped, whose board could not be verified, or whose slide LaTeX the strict check
 * flags raises a warning on Submit and Approve, so a person looks at it (or waives it).
 * Every pinned version: none. Pure read of `context.scenes()`; names codes and the slide
 * only, never board text.
 *
 * A third entry, for a board in the expandable format only: `LECTURE_BOARD_RENDER_DEFECT`,
 * under its own key `<scene id>:board-render` and its own digest (the checked board input
 * with the findings it names). It is raised when the render pre-flight left a finding
 * ({@link boardRenderFindings}) and the standalone state of the checked input is not
 * `complete`. An acceptance of a board warning never covers it: the code and the key
 * differ. The two existing entries are raised exactly as before, with or without it.
 */
export const lectureBoardValidationSource: WarningSource = async (context) => {
  if (!isDevelopmentTeachingModel(context.version.teachingModel)) return [];
  const scenes = await context.scenes();
  const positions = scenePlayPositions(scenes);
  const warnings: GateWarning[] = [];
  for (const scene of scenes) {
    const { record, inputDigest } = await boardValidationInForce(scene, context);
    if (!record) continue;
    const position = positions.get(scene.id) ?? 1;
    const title = scene.title ?? '';
    // The pre-flight findings the render warning names. No warning while the narration of
    // the checked input is complete without the board: the findings stay in the record.
    const standalone = record.boardStandalone;
    const complete = standalone?.state === 'complete' && standalone.inputDigest === inputDigest;
    const renderFindings =
      inputDigest === null || complete
        ? []
        : boardRenderFindings(
            record.boardPreflight?.findings ?? [],
            record.board?.evidence,
            scene.actions,
          );
    const entries: Array<{ code: string; codes: string[]; key: string; digest?: string }> = [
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
      ...(inputDigest !== null && renderFindings.length > 0
        ? [
            {
              code: LECTURE_BOARD_RENDER_DEFECT,
              codes: [...new Set(renderFindings.map((finding) => finding.code))],
              key: 'board-render',
              digest: boardRenderScopeDigest(inputDigest, renderFindings),
            },
          ]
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
          digest: entry.digest ?? slideScopeDigest([scene]),
          key: `${scene.id}:${entry.key}`,
        },
        messageKey: `teachingPackage.warnings.${BOARD_WARNING_COPY[entry.code]}`,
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
 * Mathematics Planner V3 only: what the lesson does not deliver and is not refused for. A quiz
 * the run dropped, its key not verified, leaves its objective without an assessment, and a
 * check inside an example may stop for the learner and grade nothing. A person says that the
 * lesson may go on so. Everything else a V3 lesson lacks is a refusal (`plannerDeliveryRefusal`).
 */
export const plannerDeliveryWarnings: WarningSource = async (context) => {
  const { version, queryable, gate } = context;
  // The one Teaching Model V3 is admitted on (`whiteboard-instruction-profile.ts`).
  if (!isDevelopmentTeachingModel(version.teachingModel)) return [];
  const scope = { tenantId: version.tenantId };
  const snapshot = (await readRetainedVersionContext(queryable, version.id, scope))?.inputSnapshot;
  if (!snapshot || mathPlannerPin(snapshot) !== 'v3') return [];
  const scenes = await context.scenes();
  const stageId = version.currentStageId;
  const { units } = await readAllContentUnitsForVersion(queryable, version.id, scope);
  const { defectsOf } = await readPlannerJudge(queryable, version, snapshot, units, {
    outline: await readStoredRecordOn(queryable, 'document_outlines', stageId),
    language: (await readStoredRecordOn(queryable, 'document_stages', stageId))?.language as
      | string
      | undefined,
  });
  const positions = scenePlayPositions(scenes);
  return plannerWarningGroupsOf(defectsOf(scenes)).map((group): GateWarning => {
    const [defect] = group as [PlannerDefect];
    const said = plannerStatementsOf(group, scenes, snapshot.learningObjectives);
    const scene = scenes.find(({ id }) => id === defect.sceneId);
    const unitIds = [...new Set(group.flatMap((entry) => entry.unitIds ?? []))];
    return {
      code: defect.code,
      gate,
      scope: {
        kind: scene ? 'slides' : 'units',
        sceneIds: scene ? [scene.id] : [],
        unitIds: scene ? [] : unitIds,
        digest: scene ? slideScopeDigest([scene]) : unitScopeDigest(unitIds),
        key: `math-planner:${defect.outlineId ?? defect.objectiveRef ?? ''}`.slice(0, 128),
      },
      messageKey: 'teachingPackage.warnings.mathPlannerDelivery',
      message: [...new Set(said.map(({ text }) => text))].join(' '),
      params: { code: defect.code },
      ...(scene
        ? {
            scenes: [
              {
                id: scene.id,
                position: positions.get(scene.id) ?? 1,
                title: scene.title ?? null,
              },
            ],
          }
        : {}),
      accepterRole: gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: true,
    };
  });
};

// Resolve stored and current findings together, once per gate. A missing plan
// must not hide issues recorded by the writer or the whiteboard checker.
export const boardSourceWarningSource: WarningSource = async (context) => {
  const { gate, version, queryable, scenes } = context;
  if (version.teachingMode !== 'whiteboard' || !isDevelopmentTeachingModel(version.teachingModel))
    return [];
  const live = await scenes();
  const stored = live.some(scene => scene.generationIssues?.length)
    ? await boardIssueWarnings({ ...context, scenes: async () => live })
    : [];
  if (!live.some((scene) => scene.type === 'whiteboard-episode')) return stored;
  const raw = await readStoredRecordOn(queryable, 'document_outlines', version.currentStageId);
  if (!raw || !Array.isArray(raw.outlines)) return stored;
  const plan = raw as unknown as AppDocumentOutline;
  const check = await checkSubmitBookRules(queryable, version, live, plan);
  const source = boardSourceWarnings(gate, live, plan, check?.mixedBoards ?? []);
  return liveTeacherWarnings(queryable, version.id, gate, live, plan, check, stored, source);
};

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
    whiteboardRenderedEvidenceWarnings,
    boardSourceWarningSource,
    whiteboardPredecessorWarnings,
    plannerDeliveryWarnings,
    // Owner, 17 Dec 2026: the teacher's approval approves the package, so Submit raises it too.
    openReviewFindingsWarnings,
  ],
  approve: [
    inconclusiveScientificIssueReportsSource,
    lessonBudgetWarningSource,
    lectureBoardValidationSource,
    teachingIntentWarningSource,
    whiteboardRenderedEvidenceWarnings,
    boardSourceWarningSource,
    whiteboardPredecessorWarnings,
    plannerDeliveryWarnings,
    // Decision 5 (owner, 28 Nov and 17 Dec 2026).
    openReviewFindingsWarnings,
  ],
};

/** A Stage's own row or its plan's, read on the caller's own connection (`null`: none stored). */
async function readStoredRecordOn(
  queryable: Queryable,
  table: 'document_stages' | 'document_outlines',
  stageId: string,
): Promise<Record<string, unknown> | null> {
  const result = await queryable.query<{ data: unknown }>(
    table === 'document_stages'
      ? 'SELECT data FROM document_stages WHERE id = $1'
      : 'SELECT data FROM document_outlines WHERE stage_id = $1',
    [stageId],
  );
  const raw = result.rows[0]?.data;
  return ((typeof raw === 'string' ? JSON.parse(raw) : raw) ?? null) as Record<
    string,
    unknown
  > | null;
}

/** The subject of a Stage (`null`: none stored). */
async function readStageSubjectOn(queryable: Queryable, stageId: string): Promise<string | null> {
  const data = await readStoredRecordOn(queryable, 'document_stages', stageId);
  return typeof data?.subjectCode === 'string' ? data.subjectCode : null;
}

async function resolveGate(
  db: Queryable,
  gate: WarningGate,
  version: TeachingPackageVersion,
  acceptances: readonly WarningAcceptanceRef[],
): Promise<ResolvedWarning[]> {
  if (!isBookPartPlacementModel(version.teachingModel)) return [];
  // A source can fall back on absent optional metadata. A rejected SQL
  // statement instead aborts the entire PostgreSQL transaction. Preserve
  // that first failure even if a source catches it and returns a fallback.
  let failed: { error: unknown } | undefined;
  const queryable: Queryable = {
    async query<Row extends Record<string, unknown>>(sql: string, args?: unknown[]) {
      if (failed) throw failed.error;
      try {
        return await db.query<Row>(sql, args);
      } catch (error) {
        failed = { error };
        throw error;
      }
    },
  };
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
    subjectCode: (() => {
      let read: Promise<string | null> | null = null;
      return () => {
        read ??= readStageSubjectOn(queryable, version.currentStageId);
        return read;
      };
    })(),
  };
  // A lifecycle transaction owns a single client. Do not start another source
  // while the previous query is running or after a source failed.
  const raised: GateWarning[] = [];
  for (const source of WARNING_SOURCES[gate]) {
    raised.push(...((await source(context)) ?? []));
    if (failed) throw failed.error;
  }
  // The gate a source serves is the gate its warnings belong to, whatever it wrote.
  // Owner, 17 Dec 2026: the teacher at Submit and the reviewer at Approve confirm a gate's
  // warnings in one step ("approve anyway"), so no warning asks for a reason at either gate.
  return resolveGateWarnings(
    raised.map((warning) => ({ ...warning, gate, reasonRequired: false })),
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
