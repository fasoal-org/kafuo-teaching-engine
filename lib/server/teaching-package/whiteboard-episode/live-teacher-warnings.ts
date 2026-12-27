import { scenePolicyFor } from '@openmaic/generation';
import { isAttemptOutline } from '../attempt-quizzes';
import { flowProblemDetails } from '../plan-auto-fixes';
import type { Queryable } from '@openmaic/storage/document/pg';
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { AppScene } from '@/lib/types/stage';
import {
  findUntaughtEssentialSections,
  citedContentUnitIds,
  orderedScenes,
} from '../content-unit-coverage';
import { readInsertedSlideUnits } from '../scene-insertion-store';
import { readSectionCoverageForVersion } from '../successor-model';
import { readFlowForVersion, validateExactTeachingFlow } from '../exact-flow';
import {
  validateRequiredSkillSatisfaction,
  validateSceneClassifications,
} from '../skill-validators';
import { boardSourceDigest, type GateWarning, type WarningGate } from '../gate-warnings';
import { scenePlayPositions } from '../scene-position';
import type { SubmitBookCheck } from '../submit-book-rules';
import {
  isTeacherCode,
  reviewableSequence,
  teacherIssue,
  type TeacherCode,
} from './teacher-review';

export async function uncoveredUnits(
  pool: Queryable,
  versionId: string,
  scenes: readonly AppScene[],
  outline: unknown,
): Promise<string[]> {
  const record = await readSectionCoverageForVersion(pool, versionId);
  if (!record || record.essentialContentUnitIds.length === 0) return [];
  const gaps =
    record.gapContentUnitIds.length > 0
      ? {
          gapUnitIds: new Set(record.gapContentUnitIds),
          insertedSlideUnits: await readInsertedSlideUnits(pool, versionId),
        }
      : undefined;
  return findUntaughtEssentialSections(
    record.essentialContentUnitIds,
    scenes,
    outline as Parameters<typeof findUntaughtEssentialSections>[2],
    gaps,
  );
}

export async function liveTeacherWarnings(
  pool: Queryable,
  versionId: string,
  gate: WarningGate,
  scenes: readonly AppScene[],
  plan: AppDocumentOutline,
  book?: SubmitBookCheck | null,
  stored: GateWarning[] = [],
  source: GateWarning[] = [],
): Promise<GateWarning[]> {
  const positions = scenePlayPositions(scenes);
  const warnings = new Map<string, GateWarning>();
  const first = scenes.find((scene) => scene.type === 'whiteboard-episode');
  if (!first) return [...stored, ...source];
  function add(code: TeacherCode, scene: AppScene, unit?: string | null, evidence?: unknown) {
    const position = positions.get(scene.id) ?? scene.order;
    const title = scene.title ?? '';
    const key = JSON.stringify([scene.id, code, unit ?? null]);
    const message = teacherIssue(code).message + (unit ? ' (' + unit + ')' : '');
    warnings.set(key, {
      code,
      gate,
      messageKey: 'teachingPackage.warnings.' + code,
      message,
      params: { position, title, unit: unit ?? '' },
      scenes: [{ id: scene.id, position, title }],
      scope: {
        kind: 'slides',
        sceneIds: [scene.id],
        unitIds: unit ? [unit] : [],
        key: code,
        digest: boardSourceDigest(scene, {
          position,
          unit,
          evidence,
          skills: scene.teachingSkills,
        }),
      },
      accepterRole: gate === 'submit' ? 'teacher' : 'reviewer',
      reasonRequired: false,
    });
  }
  const gaps = await uncoveredUnits(pool, versionId, scenes, plan);
  const findings = [...(book?.uncovered ?? []), ...(book?.outOfOrder ?? [])];
  for (const unit of gaps) {
    if (!findings.some((f) => f.unitId === unit)) add('WB_REVIEW_BOOK', first, unit);
  }
  for (const f of findings) {
    const scene =
      scenes.find((s) => s.id === f.sceneId) ??
      scenes.find((s) => f.unitId && citedContentUnitIds(s, plan).includes(f.unitId)) ??
      first;
    add(f.code.startsWith('CHECK') ? 'WB_REVIEW_CHECK' : 'WB_REVIEW_BOOK', scene, f.unitId, f.code);
  }
  const flow = await readFlowForVersion(pool, versionId);
  if (flow?.length) {
    const check = validateExactTeachingFlow(scenes, flow, plan.outlines);
    // Exact-flow failures name every scene. Use the same minimum set of moves
    // as the editor, in play order, instead of asking about the whole package.
    const misplaced = new Set(
      !check.valid && reviewableSequence(check)
        ? flowProblemDetails(scenes, flow).misplacedSceneIds
        : [],
    );
    const ordered = orderedScenes(scenes);
    const order = ordered.map((s) => [s.id, s.teachingStage?.flowIndex]);
    const seen = new Set<number>();
    for (const scene of ordered) {
      const index = scene.teachingStage?.flowIndex;
      if (index === undefined) continue;
      // POSITION_CARDINALITY shares the sequence code. Recheck it on planned
      // scenes only, since practice attempts are inserted after planning.
      const attempt = isAttemptOutline({ type: scene.type, id: scene.outlineId ?? '' });
      const excess =
        !attempt && seen.has(index) && scenePolicyFor(flow[index])?.cardinality === 'exactly_one';
      if (!attempt) seen.add(index);
      if (misplaced.has(scene.id) || excess)
        add('WB_REVIEW_FLOW', scene, null, { order, misplaced: misplaced.has(scene.id), excess });
    }
    if (flow.some((stage) => stage.skillPolicy)) {
      const failure = validateRequiredSkillSatisfaction(scenes, flow);
      for (const scene of scenes) {
        if (
          validateSceneClassifications([scene]) ||
          failure?.details.offendingSceneIds.includes(scene.id) ||
          (failure &&
            !failure.details.offendingSceneIds.length &&
            failure.details.flowIndex === scene.teachingStage?.flowIndex)
        )
          add('WB_REVIEW_TEACHING', scene, null, failure?.details);
      }
    }
  }
  // A planner sequence mark may point to the first outline, even after a
  // move fixed the order. Only the current flow can identify its targets.
  // Other generic notes yield to their concrete finding on the same scene.
  // Keep separate units and figures, and never reuse another gate's decision.
  const current = [...source, ...warnings.values()];
  const retained = stored.filter((w) => {
    if (w.code === 'WB_REVIEW_FLOW' && flow?.length) return false;
    if (!isTeacherCode(w.code)) return true;
    return !current.some((c) => c.code === w.code && c.scope.sceneIds[0] === w.scope.sceneIds[0]);
  });
  return [...retained, ...current];
}
