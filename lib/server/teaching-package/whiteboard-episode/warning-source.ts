import { isTeacherCode, teacherIssue } from './teacher-review';
import { boardReviewDetails, registerReview, topicReview } from '@/lib/whiteboard/review-details';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { WHITEBOARD_PREDECESSOR_CHANGED } from '@/lib/server/teaching-package/definition-verbatim-guard';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { WarningContext } from '@/lib/server/teaching-package/gate-warning-sources';
import {
  boardRenderScopeDigest,
  slideScopeDigest,
  type GateWarning,
} from '@/lib/server/teaching-package/gate-warnings';
import {
  isFinishedVerdict,
  readWhiteboardReviewContextOn,
} from '@/lib/server/teaching-package/package-review-freshness';
import { slideInputDigest } from '@/lib/server/teaching-package/package-review-input';
import { readStageReview } from '@/lib/server/teaching-package/package-review-store';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import {
  currentWhiteboardRenderedEvidence,
  whiteboardEvidenceInput,
  whiteboardEvidenceRuntimeHash,
} from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import {
  WHITEBOARD_TIMING_REVIEW,
  WHITEBOARD_UNGRADED_CHECK,
  type AppScene,
} from '@/lib/types/stage';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';

import { sceneMaterialFingerprint } from '../alignment';
import {
  BOARD_OUT_OF_BOUNDS,
  CONCEPT_DIAGRAM_REVIEW,
  isBoardReviewIssue,
  QUIZ_MATH_REVIEW,
  SYMBOL_REVIEW,
} from './review-issues';

export async function boardIssueWarnings({
  gate,
  version,
  scenes: load,
}: WarningContext): Promise<GateWarning[]> {
  if (version.teachingMode !== 'whiteboard' || !isDevelopmentTeachingModel(version.teachingModel))
    return [];
  const scenes = await load();
  const positions = scenePlayPositions(scenes);
  const warnings: GateWarning[] = [];
  const priorBoards: string[] = [];
  for (const scene of [...scenes].sort((a, b) => positions.get(a.id)! - positions.get(b.id)!)) {
    const material = sceneMaterialFingerprint(scene);
    const details = boardReviewDetails(scene);
    const codes = new Set((scene.generationIssues ?? []).map((i) => i.code));
    for (const code of codes) {
      if (!isBoardReviewIssue(scene, code)) continue;
      const position = positions.get(scene.id) ?? scene.order;
      const title = scene.title ?? '';
      if (isTeacherCode(code)) {
        warnings.push({
          code, gate, messageKey: 'teachingPackage.warnings.' + code,
          message: teacherIssue(code).message,
          params: { position, title },
          scenes: [{ id: scene.id, position, title }],
          scope: { kind: 'slides', sceneIds: [scene.id], unitIds: [], key: code, digest: material },
          accepterRole: gate === 'submit' ? 'teacher' : 'reviewer',
          reasonRequired: false,
        });
        continue;
      }
      const pronunciation = code === SYMBOL_REVIEW;
      const timing = code === WHITEBOARD_TIMING_REVIEW;
      const ungraded = code === WHITEBOARD_UNGRADED_CHECK;
      const outOfBounds = code === BOARD_OUT_OF_BOUNDS;
      const quizMath = code === QUIZ_MATH_REVIEW;
      const register = registerReview(code);
      const topic = code === topicReview;
      const findings = details.filter((d) => d.code === code);
      const steps = [...new Set(findings.flatMap((f) => (f.step ? [f.step] : [])))].sort(
        (a, b) => a - b,
      );
      const digest = findings.length
        ? boardRenderScopeDigest(material, [
            ...findings.map((f) => ({ code: f.code, elementIds: [JSON.stringify(f)] })),
            { code: 'units', elementIds: scene.sourceContentUnitIds ?? [] },
            { code: 'prior', elementIds: priorBoards.map((hash, i) => i + ':' + hash) },
          ])
        : material;
      warnings.push({
        code,
        gate,
        scope: {
          kind: 'slides',
          sceneIds: [scene.id],
          unitIds: [],
          digest,
        },
        messageKey:
          code === CONCEPT_DIAGRAM_REVIEW
            ? 'teachingPackage.warnings.boardDiagramReview'
            : register
              ? 'teachingPackage.warnings.boardRegisterReview'
              : topic
                ? 'teachingPackage.warnings.boardTopicReview'
                : timing
                  ? 'teachingPackage.warnings.boardTimingReview'
                  : ungraded
                    ? 'teachingPackage.warnings.boardUngradedCheck'
                    : pronunciation
                      ? 'teachingPackage.warnings.boardSymbolReading'
                      : outOfBounds
                        ? 'teachingPackage.warnings.boardOutOfBounds'
                        : quizMath
                          ? 'teachingPackage.warnings.boardQuizMathReview'
                          : 'teachingPackage.warnings.boardDerivedKey',
        message:
          code === CONCEPT_DIAGRAM_REVIEW
            ? `راجع رسومات الكتاب وترقيم الزوايا عند الشرح في المشهد ${position} «${title}». تأكد من ظهور كل رسم كاملًا قبل الاعتماد.`
            : register
              ? `راجع لهجة الشرح في المشهد ${position} «${title}». عدّل كلام المعلّم عند الحاجة، وأبقِ نصوص الكتاب كما هي.`
              : topic
                ? `راجع بداية المشهد ${position} «${title}». وضّح الموضوع إن لم يتّضح من المقدمة.`
                : timing
                  ? `راجع توقيت الرسم المؤقت في المشهد ${position} «${title}» وعدّله في الخط الزمني قبل التأكيد.`
                  : ungraded
                    ? `راجع السؤال وموضع الوقفة والحل في المشهد ${position} «${title}». صحّح ما يلزم قبل التأكيد. الوقفة للتفكير دون درجات.`
                    : pronunciation
                      ? `راجع نطق الرموز في المشهد ${position} «${title}» واستمع إلى الصوت قبل تأكيد صحته.`
                      : outOfBounds
                        ? `جزء من الرسم في المشهد ${position} «${title}» يتجاوز حدود السبورة. راجع المشهد وعدّل موضع الرسم إن لزم قبل التأكيد.`
                        : quizMath
                          ? `طلب التدقيق الآلي مراجعة أسئلة الاختبار في المشهد ${position} «${title}». راجع نص كل سؤال ودليله وتبريره وصحّح ما يلزم قبل التأكيد.`
                          : `تحقّق من السؤال ومفتاح التصحيح والتبرير في المشهد ${position} «${title}». اجتاز السؤال الحل المستقل من دون مفتاح من دليل المعلم.`,
        params: {
          position,
          title,
          ...(findings.length && { count: findings.length }),
          ...(steps.length === 1 && { step: steps[0] }),
          ...(steps.length > 1 && { steps: steps.join(', ') }),
        },
        scenes: [{ id: scene.id, position, title }],
        accepterRole: gate === 'submit' ? 'teacher' : 'reviewer',
        reasonRequired: true,
      });
    }
    if (scene.type === 'whiteboard-episode') priorBoards.push(material);
  }
  return warnings;
}

export const WHITEBOARD_RENDER_EVIDENCE_MISSING = 'WHITEBOARD_RENDER_EVIDENCE_MISSING';
export const WHITEBOARD_RENDER_DEFECT = 'WHITEBOARD_RENDER_DEFECT';

// The pinned upstream benchmark suggests lesson size and bans silent/ink-free
// steps. Native authored programs allow them; raw lint is still retained.
const BENCHMARK_NOTES = new Set(['STEP_COUNT', 'TOO_MANY_OPS', 'NO_SAY', 'EMPTY_STEP']);

/** Native browser evidence and its warnings have no effect on slide packages. */
export async function whiteboardRenderedEvidenceWarnings(
  context: WarningContext,
): Promise<GateWarning[]> {
  if (!isDevelopmentTeachingModel(context.version.teachingModel)) return [];
  const scenes = await context.scenes();
  const native = scenes.filter(({ type }) => type === 'whiteboard-episode');
  if (native.length === 0) return [];
  const stageId = context.version.currentStageId;
  const { rows } = await context.queryable.query<{ teaching_mode: unknown }>(
    "SELECT data->>'teachingMode' AS teaching_mode FROM document_stages WHERE id = $1",
    [stageId],
  );
  if (rows[0]?.teaching_mode !== 'whiteboard') return [];
  const runtimeSha256 = await whiteboardEvidenceRuntimeHash(scenes);
  const positions = scenePlayPositions(scenes);
  const warnings: GateWarning[] = [];
  for (const scene of native) {
    const input = whiteboardEvidenceInput(stageId, scene.id, scenes, runtimeSha256);
    const current = currentWhiteboardRenderedEvidence(stageId, scene, scenes, runtimeSha256);
    const findings = current
      ? [
          ...current.lint.hard,
          ...current.lint.soft.filter(({ code }) => !BENCHMARK_NOTES.has(code)),
        ]
      : [];
    if (current && findings.length === 0) continue;
    const code = current ? WHITEBOARD_RENDER_DEFECT : WHITEBOARD_RENDER_EVIDENCE_MISSING;
    const position = positions.get(scene.id) ?? 1;
    const title = scene.title ?? '';
    const codes = [...new Set(findings.map(({ code }) => code))].sort();
    const scopeDigest = input
      ? boardRenderScopeDigest(
          input.inputDigest,
          findings.map(({ code, step, ids }) => ({
            code: `${step}:${code}`,
            elementIds: ids,
          })),
        )
      : slideScopeDigest([scene]);
    warnings.push({
      code,
      gate: context.gate,
      scope: {
        kind: 'slides',
        sceneIds: [scene.id],
        unitIds: [],
        digest: scopeDigest,
        key: `${scene.id}:whiteboard-render`,
      },
      messageKey: current
        ? 'teachingPackage.warnings.whiteboardRenderDefect'
        : 'teachingPackage.warnings.whiteboardRenderEvidenceMissing',
      message: current
        ? `Whiteboard episode ${position} ("${title}") has a render finding (${codes.join(', ')}).`
        : `لا توجد معاينة مسجّلة حالية للمشهد ${position} «${title}». افتح معاينته في محرر الحزمة لتسجيلها، أو أكّد أنك راجعت المشهد.`,
      params: { position, title, codes: codes.join(',') },
      scenes: [{ id: scene.id, position, title: scene.title ?? null }],
      accepterRole: context.gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: true,
    });
  }
  return warnings;
}

/**
 * Broken measured ink cannot be waived with a warning acceptance.
 *
 * Owner, 17 Dec 2026: an episode with no current capture no longer refuses here. It is
 * the `WHITEBOARD_RENDER_EVIDENCE_MISSING` warning above, which a person accepts with a
 * reason at each gate.
 */
export async function refuseBrokenWhiteboardRenderedEvidence(
  version: Pick<TeachingPackageVersion, 'teachingMode' | 'currentStageId'>,
  scenes: readonly AppScene[],
): Promise<void> {
  if (version.teachingMode !== 'whiteboard') return;
  const native = scenes.filter(({ type }) => type === 'whiteboard-episode');
  if (native.length === 0) return;
  const runtime = await whiteboardEvidenceRuntimeHash(scenes).catch(() => null);
  if (!runtime) return;
  const broken = native
    .filter(
      (scene) =>
        currentWhiteboardRenderedEvidence(version.currentStageId, scene, scenes, runtime)?.lint.hard
          .length,
    )
    .map(({ id }) => id);
  if (broken.length)
    throw new TeachingPackageError(
      'SCENE_RUNTIME_UNAVAILABLE',
      'Correct the measured whiteboard layout defects and capture fresh preview evidence.',
      { reason: WHITEBOARD_RENDER_DEFECT, sceneIds: broken },
    );
}

/** A finished review resolves a predecessor advisory only for the exact episode input it read. */
export async function whiteboardPredecessorWarnings({
  gate,
  version,
  scenes: loadScenes,
  queryable,
}: WarningContext): Promise<GateWarning[]> {
  if (version.teachingMode !== 'whiteboard' || !isDevelopmentTeachingModel(version.teachingModel))
    return [];
  const scenes = await loadScenes();
  const marked = scenes.filter(
    (scene) =>
      scene.type === 'whiteboard-episode' &&
      scene.generationIssues?.some(({ code }) => code === WHITEBOARD_PREDECESSOR_CHANGED),
  );
  if (marked.length === 0) return [];
  const stageId = version.currentStageId;
  const context = await readWhiteboardReviewContextOn(queryable, stageId, scenes);
  if (!context) return [];
  const review = await readStageReview(queryable, {
    tenantId: version.tenantId,
    versionId: version.id,
    stageId,
  });
  const baseline =
    context.runtimeSha256 &&
    review &&
    isFinishedVerdict(review.status) &&
    review.reviewedStageRev !== null &&
    review.reviewBaseline?.digest === review.reviewedStageDigest
      ? review.reviewBaseline
      : null;
  const positions = scenePlayPositions(scenes);
  return marked.flatMap((scene) => {
    const digest = slideInputDigest(scene, context, scenes);
    if (baseline?.slides[scene.id] === digest) return [];
    const position = positions.get(scene.id) ?? 1;
    const title = scene.title ?? '';
    return [
      {
        code: WHITEBOARD_PREDECESSOR_CHANGED,
        gate,
        scope: {
          kind: 'slides',
          sceneIds: [scene.id],
          unitIds: [],
          digest,
          key: `${scene.id}:whiteboard-predecessor`,
        },
        messageKey: 'teachingPackage.warnings.whiteboardPredecessorChanged',
        message: `Review whiteboard episode ${position} ("${title}") against the changed earlier board.`,
        params: { position, title },
        scenes: [{ id: scene.id, position, title: scene.title ?? null }],
        accepterRole: gate === 'approve' ? 'reviewer' : 'teacher',
        reasonRequired: true,
      },
    ];
  });
}
