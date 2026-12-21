import { exhaustedWriterReason } from './whiteboard-episode/pending-reason';
import type { BoardAICall } from './whiteboard-episode/writer-output';
import { boardOutput } from './whiteboard-episode/writer-repair';
/**
 * The model route of a reviewer-driven slide regeneration
 * (single-slide-regeneration-plan §8).
 *
 * - `enforced` routing (the default): the subject recorded on the version's
 *   producing attempt picks the Primary → Fallback pair, exactly as question
 *   generation does. No recorded subject — or a Stage subject that disagrees
 *   with it — refuses with `SUBJECT_ROUTE_UNAVAILABLE`; `DEFAULT_MODEL` is
 *   never a substitute. Every provider attempt is a ledger row with
 *   `capability = 'scene_regeneration'`, attributed to the producing attempt
 *   AND to this regeneration (`scene_regeneration_id`), so it is reported on
 *   its own and never folds into the attempt's generation cost.
 * - `off`: the server's stage routes, no ledger rows (the runner's off-mode
 *   behaviour).
 *
 * The generators swallow call errors into `null` / fallback Actions, so a
 * route that failed (`TEACHING_MODEL_UNAVAILABLE` / `ACCOUNTING_UNAVAILABLE`)
 * is remembered here and re-raised by {@link RegenerationRoute.assertAvailable}
 * at the service's checkpoints — the classroom pipeline's own pattern.
 */
import { buildVisionUserContent } from '@openmaic/generation';
import type { Queryable } from '@openmaic/storage/document/pg';

import { WHITEBOARD_TIMEOUTS } from '@/lib/server/teaching-model/whiteboard-timeouts';
import { createGenerationAiCallFactory } from '@/lib/server/agent-runtime/generation-ai-call';
import type { LlmStage } from '@/lib/server/model-routes';
import {
  AccountingUnavailableError,
  executeTeachingCall,
  TeachingCallAbortedError,
  TeachingModelUnavailableError,
} from '@/lib/server/teaching-model/execute';
import { resolveFrozenGenerationRoute } from '@/lib/server/teaching-model/frozen-generation-route';
import { readRoutingMode } from '@/lib/server/teaching-model/subject-policy';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';

export interface RegenerationRoute {
  /** The provider-bound call for one ledger stage (`scene-content:slide`, `scene-actions`). */
  aiCallFor(stage: string, whiteboardWriter?: boolean): BoardAICall;
  /** Latest ledger attempt id recorded for a stage (Natural narration W1). */
  lastAttemptIdFor?: (stage: string) => string | null;
  captureBoardRejection?: () => void;
  /** Re-raise a route failure the generators swallowed. */
  assertAvailable(): void;
  /** Diagnostic description stored on the regeneration row. */
  description: Record<string, unknown>;
}

export interface RegenerationRouteInput {
  tenantId: string;
  versionId: string;
  regenerationId: string;
  /** The producing generation attempt (ledger association). */
  generationAttemptId: string | null;
  /** The Scene being regenerated: its ledger rows name it (S5.5 / S8-O1). */
  sceneId?: string | null;
  learningItem: { type: string; id: string } | null;
  /** The producing attempt's snapshot subject. */
  snapshotSubjectCode: string | undefined;
  /**
   * The producing attempt's frozen generation route (`input_snapshot.
   * generationRoute`, teaching-generation-model-admin-config-plan-2026-11-18
   * D-6). Absent → today's table.
   */
  snapshotGenerationRoute?: unknown;
  /** The Stage's recorded subject, when it records one. */
  stageSubjectCode: string | undefined;
  queryable?: Queryable;
  /**
   * The AI reviewer's run signal (review fix LOW-1): every provider call of
   * this regeneration stops with it. Absent (the editor's regeneration) →
   * exactly as before. The `off` routing mode has no ledger route and ignores it.
   */
  signal?: AbortSignal;
  /** Test seams. */
  mode?: 'enforced' | 'off';
  execute?: typeof executeTeachingCall;
}

export async function createRegenerationRoute(
  input: RegenerationRouteInput,
): Promise<RegenerationRoute> {
  const mode = input.mode ?? readRoutingMode();
  if (mode === 'off') {
    const routed = createGenerationAiCallFactory({ abortSignal: input.signal });
    return {
      aiCallFor: (stage) => routed(stage as LlmStage),
      assertAvailable: () => {},
      description: { mode: 'off' },
    };
  }
  const subject = input.snapshotSubjectCode?.trim();
  if (!subject || !input.generationAttemptId) {
    throw new TeachingPackageError(
      'SUBJECT_ROUTE_UNAVAILABLE',
      'this package records no routed subject (it was generated before subject routing); slide regeneration cannot choose a model for it',
      { versionId: input.versionId },
    );
  }
  if (
    input.stageSubjectCode !== undefined &&
    input.stageSubjectCode.trim().toUpperCase() !== subject.toUpperCase()
  ) {
    throw new TeachingPackageError(
      'SUBJECT_ROUTE_UNAVAILABLE',
      'the stage subject disagrees with the subject the package was generated under',
      { versionId: input.versionId },
    );
  }
  // The package's frozen route (D-6); one that can no longer run is replaced
  // by today's table and the switch is recorded on the regeneration row (D-7).
  const { policy, routeReplaced } = await resolveFrozenGenerationRoute({
    subjectCode: subject,
    frozenRoute: input.snapshotGenerationRoute,
    step: `slide regeneration ${input.regenerationId}`,
  });
  const execute = input.execute ?? executeTeachingCall;
  let failure: TeachingPackageError | null = null;
  const generationAttemptId = input.generationAttemptId;
  const lastAttemptIds = new Map<string, string>();
  let captureBoardRejection: (() => Promise<void>) | undefined;

  const aiCallFor =
    (stage: string, whiteboardWriter = false): BoardAICall =>
    async (systemPrompt, userPrompt, images, format) => {
      const withImages = images !== undefined && images.length > 0;
      const board = whiteboardWriter && stage === 'scene-actions';
      try {
        const result = await execute(
          policy,
          {
            tenantId: input.tenantId,
            capability: 'scene_regeneration',
            stage,
            origin: 'openmaic_runtime',
            association: {
              kind: 'generation',
              generationAttemptId,
              generationRun: null,
              versionId: input.versionId,
              learningItemType: input.learningItem?.type ?? null,
              learningItemId: input.learningItem?.id ?? null,
              sceneRegenerationId: input.regenerationId,
              ...(input.sceneId ? { sceneId: input.sceneId } : {}),
            },
          },
          {
            ...(board ? { output: boardOutput(format ?? 'episode') } : {}),
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: withImages
                  ? (buildVisionUserContent(userPrompt, images) as never)
                  : userPrompt,
              },
            ],
          },
          {
            ...(board ? { ...WHITEBOARD_TIMEOUTS, primaryOnly: true } : {}),
            ...(withImages ? { images } : {}),
            ...(input.queryable ? { queryable: input.queryable } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
          },
        );
        const attemptId = result.attemptIds.at(-1);
        if (attemptId) lastAttemptIds.set(stage, attemptId);
        if (stage === 'scene-actions') captureBoardRejection = result.captureBoardRejection;
        return result.text;
      } catch (error) {
        if (input.signal?.aborted && error instanceof TeachingCallAbortedError) {
          // The reviewer run was evicted: stop, never retry. LOW-2: only with
          // a caller signal; without one the editor keeps its old mapping.
          failure ??= new TeachingPackageError(
            'ABORTED',
            'the regeneration was stopped: the review run that asked for it was evicted',
          );
          Object.assign(error, { isRetryable: false });
        } else if (error instanceof TeachingModelUnavailableError) {
          // The caller may keep a previously validated board on a stopped optional edit.
          if (board && exhaustedWriterReason(error)) throw error;
          failure ??= new TeachingPackageError('TEACHING_MODEL_UNAVAILABLE', error.message, {
            subjectCode: policy.subjectCode,
            attemptIds: error.attemptIds,
            retryable: error.retryable,
          });
          // The route was already spent: no per-call retry.
          Object.assign(error, { isRetryable: false });
        } else if (error instanceof AccountingUnavailableError) {
          failure ??= new TeachingPackageError('ACCOUNTING_UNAVAILABLE', error.message);
          Object.assign(error, { isRetryable: false });
        }
        throw error;
      }
    };

  return {
    aiCallFor,
    lastAttemptIdFor: (stage: string) => lastAttemptIds.get(stage) ?? null,
    captureBoardRejection: () => {
      void captureBoardRejection?.();
    },
    assertAvailable: () => {
      if (failure) throw failure;
    },
    description: {
      mode: 'enforced',
      subjectCode: policy.subjectCode,
      policyVersion: policy.policyVersion,
      primary: policy.primary.modelString,
      fallback: policy.fallback.modelString,
      ...(routeReplaced ? { routeReplaced } : {}),
    },
  };
}
