import type { WhiteboardOp } from '@openmaic/dsl';
import { readStageFreshnessManifest } from '@openmaic/storage';

import { readVersionById } from '@/lib/persistence/teaching-package';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { isBoardReviewIssue } from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  fixIdempotencyKey,
  fixRetryIdempotencyKey,
  fixWorseRetryIdempotencyKey,
  PACKAGE_REVIEWER_ACTOR,
  reviewEvidenceOf,
  reviewerRegenerationLeaseSeconds,
  teacherOnlyReason,
  worseningFindings,
} from '@/lib/server/teaching-package/package-review-fix-loop';
import {
  canonicalJson,
  namedBookImages,
  reviewSlidesOf,
  sceneEditDigest,
  type ReviewBookUnit,
  type ReviewSlide,
} from '@/lib/server/teaching-package/package-review-input';
import type { ReviewerFinding } from '@/lib/server/teaching-package/package-review-prompt';
import {
  readPackageReview,
  saveReviewProgress,
  type StoredFinding,
  type StoredFix,
  type TeacherReason,
} from '@/lib/server/teaching-package/package-review-store';
import type {
  FixLoop,
  FixLoopContext,
  ReviewCallAnswer,
} from '@/lib/server/teaching-package/package-review';
import {
  regenerateSlideScene,
  SCENE_REGENERATION_LIMITS,
  type NativeReviewRegenerationCandidate,
} from '@/lib/server/teaching-package/scene-regeneration';
import type { AppScene } from '@/lib/types/stage';

const STATIC_ACADEMIC_CHECKS = new Set(['S1', 'S2', 'S3', 'S4']);
const INTERRUPTED_REGENERATION = new Set(['ABORTED', 'LEASE_EXPIRED', 'REGENERATION_LEASE_LOST']);

function isPinnedTextFinding(
  finding: StoredFinding,
  slide: ReviewSlide,
  units: readonly ReviewBookUnit[],
): boolean {
  const { unitId, quote } = finding.bookEvidence;
  const excerpt = quote.trim().replace(/\s+/g, ' ');
  return (
    STATIC_ACADEMIC_CHECKS.has(finding.check) &&
    !!unitId &&
    slide.citedUnitIds.includes(unitId) &&
    excerpt.length > 0 &&
    namedBookImages(quote).length === 0 &&
    units.some((unit) => unit.id === unitId && unit.text.replace(/\s+/g, ' ').includes(excerpt))
  );
}

function withoutStaticLiteral(op: WhiteboardOp): WhiteboardOp {
  if (op.op === 'write') return { ...op, text: '' };
  if (op.op === 'equation') return { ...op, latex: '' };
  return op;
}

/** A source-backed literal correction keeps every step, operation and playable action in place. */
function isStaticRepair(previous: AppScene, scene: AppScene): boolean {
  const before = previous.content;
  const after = scene.content;
  if (before.type !== 'whiteboard-episode' || after.type !== 'whiteboard-episode') return false;
  if (
    canonicalJson(previous.actions ?? []) !== canonicalJson(scene.actions ?? []) ||
    canonicalJson(previous.sourceContentUnitIds ?? []) !==
      canonicalJson(scene.sourceContentUnitIds ?? []) ||
    (previous.actions ?? []).some(({ type }) => type !== 'speech')
  )
    return false;
  const mask = (content: typeof before) => ({
    ...content,
    program: {
      ...content.program,
      steps: content.program.steps.map((step) => ({
        ...step,
        ops: step.ops.map(withoutStaticLiteral),
      })),
    },
  });
  if (canonicalJson(mask(before)) !== canonicalJson(mask(after))) return false;
  const oldOps = before.program.steps.flatMap(({ ops }) => ops);
  const newOps = after.program.steps.flatMap(({ ops }) => ops);
  return (
    oldOps.filter((op, index) => canonicalJson(op) !== canonicalJson(newOps[index])).length === 1
  );
}

function instructionFor(findings: readonly StoredFinding[], avoid: readonly ReviewerFinding[]) {
  const fix = findings.map(({ check, fixNote }) => `- (${check}) ${fixNote}`);
  const regressions = avoid.map(({ whatIsWrong }) => `- ${whatIsWrong}`);
  const instruction = [
    'Correct one existing written text or equation literal in this whiteboard episode using the cited source. Keep the narration, board layout, cue, and every other operation unchanged.',
    ...fix,
    ...(regressions.length
      ? ['Avoid the regressions found in the previous candidate:', ...regressions]
      : []),
  ].join('\n');
  return instruction.slice(0, SCENE_REGENERATION_LIMITS.instruction.max);
}

type CandidateDecision = 'refused' | 'still_wrong' | 'worse' | 'unavailable' | 'stopped';
class UnacceptedNativeCandidate extends TeachingPackageError {
  constructor(readonly decision: CandidateDecision) {
    super(
      'SCENE_RUNTIME_UNAVAILABLE',
      'The candidate requires review before a native draft can change',
    );
  }
}

interface Dependencies {
  regenerate?: typeof regenerateSlideScene;
  readVersion?: typeof readVersionById;
}

/** Native academic repairs use the existing Writer and regeneration transaction only after re-review. */
export function createNativePackageReviewFixLoop(deps: Dependencies = {}): FixLoop {
  const regenerate = deps.regenerate ?? regenerateSlideScene;
  const readVersion = deps.readVersion ?? readVersionById;
  return async (context) => {
    const { native, review, pool, units, slides, signal } = context;
    const findings = context.findings.map((finding) => ({ ...finding }));
    const fixes: StoredFix[] = [...review.fixes];
    const recorded = new Set(fixes.map(({ sceneId }) => sceneId));
    const tryLease = async () => !signal?.aborted && (await context.heartbeat());
    const finish = (
      sceneFindings: StoredFinding[],
      fix: StoredFix,
      reason: TeacherReason | null,
    ) => {
      for (const finding of sceneFindings) {
        finding.teacherReason = reason;
        if (reason === null) finding.status = 'fixed';
      }
      fixes.push(fix);
      return context.recordProgress(findings, fixes);
    };
    const version = await readVersion(pool, review.versionId);
    const eligible =
      !!native?.input.runtimeSha256 &&
      version?.status === 'draft' &&
      version.teachingMode === 'whiteboard' &&
      version.tenantId === review.tenantId &&
      version.currentStageId === review.stageId &&
      isDevelopmentTeachingModel(version.teachingModel);

    const sceneById = new Map(context.scenes.map((scene) => [scene.id, scene]));
    function supported(finding: StoredFinding, slide: ReviewSlide) {
      const outline = native?.input.outline?.outlines.find(
        (entry) => entry.id === slide.whiteboardEpisode?.episodeId,
      );
      return (
        eligible &&
        !review.bookTruncated &&
        !finding.recheckOnly &&
        !sceneById.get(slide.id)?.actions?.some(({ type }) => type !== 'speech') &&
        slide.sceneType === 'whiteboard-episode' &&
        !slide.whiteboardInputPartial &&
        outline?.type === 'whiteboard-episode' &&
        outline.teachingRole !== 'check_understanding' &&
        isPinnedTextFinding(finding, slide, units)
      );
    }
    const slideById = new Map(slides.map((slide) => [slide.id, slide]));
    for (const finding of findings) {
      if (finding.status !== 'open' || finding.teacherReason !== null) continue;
      const slide = slideById.get(finding.targetId);
      if (!slide || !supported(finding, slide)) {
        finding.teacherReason = teacherOnlyReason(finding, slides) ?? 'REGENERATION_REFUSED';
      }
    }
    if (!eligible || !native) return { findings, fixes };

    for (const slide of slides) {
      if (recorded.has(slide.id)) continue;
      const targeted = findings.filter(
        (finding) =>
          finding.targetId === slide.id &&
          finding.status === 'open' &&
          finding.teacherReason === null,
      );
      if (targeted.length === 0) continue;
      if (!(await tryLease())) break;
      const reviewed = sceneById.get(slide.id);
      if (!reviewed) continue;
      const reviewedDigest = sceneEditDigest(reviewed);
      const { input, stageRev, workerId } = native;
      const outside = new Set(
        findings
          .filter(
            (finding) =>
              finding.targetId === slide.id &&
              finding.status === 'open' &&
              !targeted.includes(finding),
          )
          .map(({ check }) => check),
      );
      const checks = new Set(targeted.map(({ check }) => check));
      const entry = { sceneId: slide.id, findingIds: targeted.map(({ id }) => id) };
      let avoid: ReviewerFinding[] = [];
      let actorAnswer: ReviewCallAnswer | undefined;
      let candidateDigest: string | undefined;

      // The worker may lose its lease just after the scene COMMIT. Store the
      // accepted progress inside that transaction, before notifying observers.
      const accepted = (regenerationId: string) => ({
        fixes: [
          ...fixes,
          {
            ...entry,
            outcome: 'fixed' as const,
            code: null,
            regenerationId,
            reviewProvider: actorAnswer?.call.provider,
            reviewModel: actorAnswer?.call.modelString,
          },
        ],
        findings: findings.map(
          (finding): StoredFinding =>
            targeted.includes(finding)
              ? { ...finding, status: 'fixed', teacherReason: null, sceneDigest: candidateDigest }
              : finding.status === 'open' && finding.teacherReason === null
                ? { ...finding, teacherReason: 'NOT_ATTEMPTED' }
                : finding,
        ),
      });
      async function verify(candidate: NativeReviewRegenerationCandidate) {
        if (!(await tryLease()))
          throw new TeachingPackageError('REGENERATION_LEASE_LOST', 'The review lease moved');
        if ((await readStageFreshnessManifest(review.stageId, pool)).rev !== stageRev)
          throw new UnacceptedNativeCandidate('stopped');
        if (candidate.unchanged) throw new UnacceptedNativeCandidate('still_wrong');
        if (
          candidate.dependentSceneIds.length > 0 ||
          candidate.scientificIssueReports.length > 0 ||
          !isStaticRepair(candidate.previous, candidate.scene) ||
          candidate.scene.generationIssues?.some(
            (issue) =>
              !isAdvisorySceneIssue(issue) && !isBoardReviewIssue(candidate.scene, issue.code),
          )
        ) {
          throw new UnacceptedNativeCandidate('refused');
        }
        if (sceneEditDigest(candidate.previous) !== reviewedDigest) {
          throw new UnacceptedNativeCandidate('stopped');
        }
        const proposed = candidate.scenes.map((scene) =>
          scene.id === candidate.scene.id ? candidate.scene : scene,
        );
        const projected = reviewSlidesOf(proposed, input);
        const index = projected.findIndex(({ id }) => id === slide.id);
        if (
          index < 0 ||
          projected[index]!.whiteboardInputPartial ||
          projected[index]!.whiteboardEpisode?.rendered.state !== 'unqualified'
        ) {
          throw new UnacceptedNativeCandidate('refused');
        }
        actorAnswer = await rereviewNativeCandidate(
          context,
          projected.slice(Math.max(index - 1, 0), index + 2),
          slide.id,
        );
        if (!(await tryLease()))
          throw new TeachingPackageError('REGENERATION_LEASE_LOST', 'The review lease moved');
        const rereview = actorAnswer.answer.findings.filter(
          ({ targetId }) => targetId === slide.id,
        );
        avoid = worseningFindings(rereview, targeted, outside);
        if (avoid.length > 0) throw new UnacceptedNativeCandidate('worse');
        if (rereview.some(({ check }) => checks.has(check) || !outside.has(check))) {
          throw new UnacceptedNativeCandidate('still_wrong');
        }
        candidateDigest = sceneEditDigest(candidate.scene);
      }
      const attempt = (idempotencyKey: string) =>
        regenerate(
          {
            tenantId: review.tenantId,
            versionId: review.versionId,
            stageId: review.stageId,
            learnerKey: PACKAGE_REVIEWER_ACTOR,
          },
          slide.id,
          {
            idempotencyKey,
            instruction: instructionFor(targeted, avoid),
            reason: `Package review ${review.id}`,
            reviewEvidence: reviewEvidenceOf(targeted),
          },
          {
            pool,
            actor: { actorRef: PACKAGE_REVIEWER_ACTOR, sessionRef: null },
            originPath: 'auto_fix',
            existingFindings: findings,
            existingReviewId: review.id,
            signal,
            now: context.now,
            leaseSeconds: reviewerRegenerationLeaseSeconds(),
            nativeReview: {
              expectedStageRev: stageRev,
              lease: {
                reviewId: review.id,
                workerId,
                recordFix: async (tx, scene, regenerationId) => {
                  if (!candidateDigest || sceneEditDigest(scene) !== candidateDigest)
                    throw new UnacceptedNativeCandidate('stopped');
                  const saved = await saveReviewProgress(
                    tx,
                    review.id,
                    workerId,
                    accepted(regenerationId),
                    context.now(),
                  );
                  if (!saved)
                    throw new TeachingPackageError(
                      'REGENERATION_LEASE_LOST',
                      'The review lease moved',
                    );
                },
              },
              verify,
            },
          },
        );
      let result: Awaited<ReturnType<typeof regenerate>>;
      try {
        const baseKey = fixIdempotencyKey(review.id, slide.id);
        result = await attempt(baseKey).catch(async (error: unknown) => {
          const details =
            error instanceof TeachingPackageError
              ? (error.details as { replayed?: boolean; failureCode?: string } | undefined)
              : undefined;
          const retry =
            error instanceof UnacceptedNativeCandidate && error.decision === 'worse'
              ? fixWorseRetryIdempotencyKey(review.id, slide.id)
              : details?.replayed && INTERRUPTED_REGENERATION.has(details.failureCode ?? '')
                ? fixRetryIdempotencyKey(review.id, slide.id)
                : undefined;
          if (!retry || !(await tryLease())) throw error;
          return attempt(retry);
        });
      } catch (error) {
        if (!(await tryLease())) break;
        if (candidateDigest) {
          // A transport error after COMMIT is not a failed repair. Do not
          // overwrite the durable verdict or retry a paid call in this case.
          const saved = await readPackageReview(pool, review.id, { tenantId: review.tenantId });
          if (
            saved?.stageId === review.stageId &&
            saved.versionId === review.versionId &&
            saved.fixes.some(
              (fix) => fix.sceneId === slide.id && fix.outcome === 'fixed' && fix.regenerationId,
            )
          ) {
            return { findings: saved.findings, fixes: saved.fixes, requiresFreshReview: true };
          }
        }
        const decision = error instanceof UnacceptedNativeCandidate ? error.decision : null;
        const errorCode = error instanceof TeachingPackageError ? error.code : null;
        const stillWrong = decision === 'worse' || decision === 'still_wrong';
        const stopped =
          decision === 'stopped' ||
          errorCode === 'SCENE_CHANGED_DURING_REGENERATION' ||
          errorCode === 'STAGE_LOCKED' ||
          errorCode === 'REGENERATION_LEASE_LOST';
        const reason = stopped
          ? 'VERSION_CHANGED'
          : stillWrong
            ? 'STILL_WRONG'
            : decision === 'unavailable'
              ? 'NOT_ATTEMPTED'
              : 'REGENERATION_REFUSED';
        const code =
          decision === 'worse'
            ? 'NATIVE_CANDIDATE_WORSENED'
            : decision === 'unavailable'
              ? 'REREVIEW_UNAVAILABLE'
              : errorCode;
        await finish(
          targeted,
          { ...entry, outcome: stopped ? 'stopped' : stillWrong ? 'still_wrong' : 'refused', code },
          reason,
        );
        if (stopped) break;
        continue;
      }
      if (
        result.status !== 200 ||
        candidateDigest === undefined ||
        sceneEditDigest(result.body.scene) !== candidateDigest
      ) {
        await finish(
          targeted,
          { ...entry, outcome: 'stopped', code: 'SCENE_CHANGED_DURING_REGENERATION' },
          'VERSION_CHANGED',
        );
        break;
      }
      const progress = accepted(result.body.regenerationId);
      await context.recordProgress(progress.findings, progress.fixes);
      // Changing a prefix invalidates the remaining review, even on replay.
      return { ...progress, requiresFreshReview: true };
    }
    for (const finding of findings) {
      if (finding.status === 'open' && finding.teacherReason === null)
        finding.teacherReason = 'NOT_ATTEMPTED';
    }
    return { findings, fixes };
  };
}

async function rereviewNativeCandidate(
  context: FixLoopContext,
  slides: ReviewSlide[],
  sceneId: string,
) {
  try {
    return await context.callReviewer({
      review: context.review,
      units: context.units,
      slides,
      focusIds: new Set([sceneId]),
    });
  } catch {
    if (context.signal?.aborted || !(await context.heartbeat())) {
      throw new TeachingPackageError('REGENERATION_LEASE_LOST', 'The review lease moved');
    }
    throw new UnacceptedNativeCandidate('unavailable');
  }
}
