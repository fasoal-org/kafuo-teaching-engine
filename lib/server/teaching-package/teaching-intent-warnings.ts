/**
 * GTP Fix Plan V1.1 D2 follow-up (g5.v16 only): teaching-intent concerns no automatic fix
 * settles become gate warnings on Submit and Approve, which a person fixes or accepts with a
 * reason through the existing warning-acceptance path (`gate-warnings.ts`). No version is
 * blocked forever, and no loss passes silently.
 *
 * - **A fresh finished `package-review-v16` verdict** (A-34: not stale): each open AP1/AP4
 *   finding that "Regenerate flagged" can no longer fix (`intentFindingGate` is `warn`:
 *   `STILL_WRONG` after its one regeneration, a failed re-check press, a hold for a person,
 *   ...). The pressable ones refuse `PACKAGE_REVIEW_INTENT_OPEN` instead, and an
 *   audio-failed one raises nothing (`package-review-freshness.ts`). A stale
 *   verdict raises nothing here: it is refused as stale.
 * - **No finished verdict** (no review, one queued or running, an `unavailable` one), where
 *   the semantic review has not run on what is submitted (D2-rereview M-B: a review on its
 *   way holds nothing, so these are raised meanwhile):
 *   - an `unavailable` review's open AP1/AP4 findings (kept from its first answer);
 *   - a slide EDITED since it was generated (`editedSinceGeneration`) whose live narration
 *     no longer voices a tagged question or thread of its own (the lexical detector, strict:
 *     the tag labels are the "before") -- a teacher's or an agent's narration edit gets no
 *     other check. A slide already marked is skipped: its mark refuses Submit, or warns, by
 *     itself;
 *   - the plan's intent diagnostics over the LIVE slides in play order that an edit
 *     introduced (absent from the stored plan's own diagnostics: a deleted resolve slide
 *     leaves its question unresolved, a reorder puts a resolve before its open).
 * - **Every state** (D2-review B2): a slide carrying the `INTENT_DROPPED_AFTER_FIX` note
 *   (still not voicing its tagged intents after its one regeneration), keyed to the slide's
 *   content and the sorted ids its live narration still drops; none once it voices them.
 *
 * A pure read (`gate-warning-sources.ts` rule): slides through `context.scenes()`, the review
 * row and the stored plan on the caller's own queryable. Messages name slides by position and
 * title and intents by id; never lesson text. Each warning's scope is its slide's content
 * (`slideScopeDigest`), so any later edit of that slide revokes an acceptance.
 */
import { intentDiagnostics, type SceneOutline } from '@openmaic/generation';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { Queryable } from '@openmaic/storage/document/pg';

import { sceneMaterialFingerprint } from '@/lib/server/teaching-package/alignment';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import type { GateWarning, WarningGate } from '@/lib/server/teaching-package/gate-warnings';
import { slideScopeDigest } from '@/lib/server/teaching-package/gate-warnings';
import {
  INTENT_DROPPED_AFTER_FIX,
  droppedIntentIds,
  hasIntentDropMark,
  intentLabelText,
  spokenTextOf,
} from '@/lib/server/teaching-package/intent-preservation';
import {
  intentFindingGate,
  intentFindingSlide,
  isFinishedVerdict,
  isReviewStaleOn,
  openIntentFindings,
} from '@/lib/server/teaching-package/package-review-freshness';
import { reviewSlidesOf } from '@/lib/server/teaching-package/package-review-input';
import {
  readStageReview,
  type StoredFinding,
} from '@/lib/server/teaching-package/package-review-store';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import type { AppScene } from '@/lib/types/stage';

/** An open AP1/AP4 a person must fix or accept. */
export const TEACHING_INTENT_FINDING_OPEN = 'TEACHING_INTENT_FINDING_OPEN';
/** A slide's tagged question or thread its live narration no longer voices (no review ran). */
export const TEACHING_INTENT_NOT_VOICED = 'TEACHING_INTENT_NOT_VOICED';
/** The plan's intents over the live slides: unresolved, opened twice, or resolved unopened. */
export const TEACHING_INTENT_ORDER = 'TEACHING_INTENT_ORDER';
/** A slide still not voicing its tagged intents after its one regeneration (B2 note). */
export const TEACHING_INTENT_DROPPED = 'TEACHING_INTENT_DROPPED';

interface IntentWarningContext {
  gate: WarningGate;
  version: TeachingPackageVersion;
  queryable: Queryable;
  scenes(): Promise<readonly AppScene[]>;
}

async function readPlanOutlines(queryable: Queryable, stageId: string): Promise<SceneOutline[]> {
  const result = await queryable.query<{ data: unknown }>(
    'SELECT data FROM document_outlines WHERE stage_id = $1',
    [stageId],
  );
  const raw = result.rows[0]?.data;
  const data = (typeof raw === 'string' ? JSON.parse(raw) : raw) as
    | { outlines?: unknown }
    | null
    | undefined;
  return Array.isArray(data?.outlines) ? (data.outlines as SceneOutline[]) : [];
}

export async function teachingIntentWarnings(
  context: IntentWarningContext,
): Promise<GateWarning[]> {
  if (!isDevelopmentTeachingModel(context.version.teachingModel)) return [];
  const { version, queryable } = context;
  const scenes = await context.scenes();
  if (scenes.length === 0) return [];
  const positions = scenePlayPositions(scenes);
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const warning = (
    code: string,
    scene: AppScene,
    key: string,
    messageKey: string,
    message: string,
    params: Record<string, unknown>,
  ): GateWarning => {
    const position = positions.get(scene.id) ?? 1;
    return {
      code,
      gate: context.gate,
      scope: {
        kind: 'slides',
        sceneIds: [scene.id],
        unitIds: [],
        digest: slideScopeDigest([scene]),
        key,
      },
      messageKey,
      message,
      params: { position, title: scene.title ?? '', ...params },
      scenes: [{ id: scene.id, position, title: scene.title ?? null }],
      accepterRole: context.gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: true,
    };
  };
  const findingWarnings = (reviewId: string, findings: readonly StoredFinding[]) =>
    findings.flatMap((finding) => {
      const scene = byId.get(finding.targetId);
      if (!scene) return [];
      return [
        warning(
          TEACHING_INTENT_FINDING_OPEN,
          scene,
          `${reviewId}:${finding.id}`,
          'teachingPackage.warnings.teachingIntentFindingOpen',
          `The AI review still reports ${
            finding.check === 'AP1'
              ? 'a question the lesson never answers'
              : 'an analogy or joke that changes the meaning'
          } (${finding.check}) on ${intentFindingSlide(finding)} after its automatic fix. Fix the slide, or accept it with a reason.`,
          { check: finding.check, findingId: finding.id },
        ),
      ];
    });

  const planOutlines = await readPlanOutlines(queryable, version.currentStageId);
  const plan = new Map(planOutlines.map((outline) => [outline.id, outline]));
  const ordered = [...scenes]
    .sort((a, b) => (positions.get(a.id) ?? 0) - (positions.get(b.id) ?? 0))
    .filter((scene) => scene.outlineId !== undefined && plan.has(scene.outlineId));
  const live = ordered.map((scene) => plan.get(scene.outlineId!)!);

  // D2-review B2: the note a slide keeps after its one regeneration, in every review state.
  const noteWarnings: GateWarning[] = [];
  for (const scene of scenes) {
    if (!(scene.generationIssues ?? []).some((i) => i.code === INTENT_DROPPED_AFTER_FIX)) {
      continue;
    }
    const inPlan = scene.outlineId !== undefined && plan.has(scene.outlineId);
    const ids = inPlan
      ? droppedIntentIds(
          live,
          scene.outlineId!,
          intentLabelText(live, scene.outlineId!),
          spokenTextOf(scene.actions as never),
        )
      : null;
    if (ids !== null && ids.length === 0) continue;
    const sorted = [...(ids ?? [])].sort().join(',');
    const position = positions.get(scene.id) ?? 1;
    noteWarnings.push(
      warning(
        TEACHING_INTENT_DROPPED,
        scene,
        `${scene.id}:intent-dropped:${sorted}`,
        'teachingPackage.warnings.teachingIntentDropped',
        `Slide ${position} ("${scene.title ?? ''}") still does not say its planned question or thread${sorted ? ` ${sorted}` : ''} after its automatic regeneration. Fix the narration, or accept it with a reason.`,
        { intentIds: sorted },
      ),
    );
  }

  const review = await readStageReview(queryable, {
    tenantId: version.tenantId,
    versionId: version.id,
    stageId: version.currentStageId,
  });
  if (review && isFinishedVerdict(review.status)) {
    const currentRev = (await readStageFreshnessManifest(version.currentStageId, queryable))?.rev;
    if (await isReviewStaleOn(queryable, review, currentRev ?? 0, version)) return noteWarnings;
    const slides = reviewSlidesOf(scenes as AppScene[]);
    return [
      ...findingWarnings(
        review.id,
        openIntentFindings(review).filter(
          (finding) => intentFindingGate(finding, review.fixes, slides) === 'warn',
        ),
      ),
      ...noteWarnings,
    ];
  }

  // No finished verdict: the semantic review did not run on what is submitted.
  const warnings: GateWarning[] = [
    ...(review && review.status === 'unavailable'
      ? findingWarnings(
          review.id,
          openIntentFindings(review).filter(
            (finding) => finding.teacherReason !== 'NARRATION_AUDIO_FAILED',
          ),
        )
      : []),
    ...noteWarnings,
  ];
  // D2-rereview M-B: a review still queued or running holds neither Submit nor Approve (a
  // stuck queue would be a dead end), so an edit's loss is raised here meanwhile too.
  for (const scene of ordered) {
    // A marked slide has its own refusal (`INTENT_DROPPED`) or warning (the note).
    if (hasIntentDropMark(scene)) continue;
    // D2-review M1: only a slide edited since it was generated; a generated one was checked
    // by its run (and a regenerated one by its regeneration).
    if (!editedSinceGeneration(scene)) continue;
    const ids = droppedIntentIds(
      live,
      scene.outlineId!,
      intentLabelText(live, scene.outlineId!),
      spokenTextOf(scene.actions as never),
    );
    if (ids.length === 0) continue;
    const sorted = [...ids].sort().join(',');
    const position = positions.get(scene.id) ?? 1;
    warnings.push(
      warning(
        TEACHING_INTENT_NOT_VOICED,
        scene,
        `${scene.id}:not-voiced:${sorted}`,
        'teachingPackage.warnings.teachingIntentNotVoiced',
        `Slide ${position} ("${scene.title ?? ''}") was edited and no longer says its planned question or thread ${sorted}, and no AI review checked it. Fix the narration, or accept it with a reason.`,
        { intentIds: sorted },
      ),
    );
  }
  // D2-review M1: only what an edit introduced -- a diagnostic of the live slides the stored
  // plan does not have already (by code and id; a reorder moves pages).
  const planned = new Set(
    intentDiagnostics(planOutlines).map((diagnostic) => `${diagnostic.code}:${diagnostic.id}`),
  );
  for (const diagnostic of intentDiagnostics(live)) {
    if (planned.has(`${diagnostic.code}:${diagnostic.id}`)) continue;
    const scene = ordered[diagnostic.page - 1];
    if (!scene) continue;
    const position = positions.get(scene.id) ?? 1;
    // m2: a `Tn` is a thread, never a planned question.
    const thread = diagnostic.id.startsWith('T');
    const what =
      diagnostic.code === 'INTENT_UNRESOLVED'
        ? thread
          ? 'is opened and never resolved later in the lesson'
          : 'is opened and never answered later in the lesson'
        : diagnostic.code === 'INTENT_DUPLICATE_OPEN'
          ? 'is opened twice'
          : thread
            ? 'is resolved but never opened before'
            : 'is answered but never opened before';
    warnings.push(
      warning(
        TEACHING_INTENT_ORDER,
        scene,
        `${scene.id}:${diagnostic.code}:${diagnostic.id}`,
        'teachingPackage.warnings.teachingIntentOrder',
        `The planned ${thread ? 'thread' : 'question'} ${diagnostic.id} on slide ${position} ("${scene.title ?? ''}") ${what} after an edit, and no AI review checked it. Fix the lesson, or accept it with a reason.`,
        { intentId: diagnostic.id, diagnostic: diagnostic.code },
      ),
    );
  }
  return warnings;
}

/**
 * D2-review M1: whether a slide was changed since it was generated (or regenerated). Its
 * generation baseline (`alignmentBaseline`, origin `generation`) records the material
 * fingerprint it was generated with; a narration-audio pass carries it forward only when
 * nothing else changed. No baseline, or one a person confirmed after a change
 * (`reviewer-confirmation`), counts as edited: fail closed (the warning can be accepted).
 * The generated narration itself is not stored, so the "said before" rule cannot run: the
 * slide's tag labels stay the "before" (strict) on an edited slide.
 */
function editedSinceGeneration(scene: AppScene): boolean {
  const baseline = scene.alignmentBaseline;
  if (!baseline || baseline.origin !== 'generation') return true;
  return baseline.fingerprint !== sceneMaterialFingerprint(scene);
}
