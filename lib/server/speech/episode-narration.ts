import type { WhiteboardProgram } from '@openmaic/dsl';
import { findDeliveryCueLeaks } from './delivery-cue-leak';
import { prepareNarration, type PreparedNarration } from './prepare';

import { evaluationSpendGuardRequired } from '@/lib/server/teaching-package/evaluation-spend';
import { isDeliveryMode, type QualifiedDeliveryRoute } from '@/lib/audio/delivery-mapping';
import { decideDelivery, type DeliveryDecision } from './delivery-provenance';
import {
  boardVoiceEnabled,
  BOARD_VOICE,
  boardPerformance,
  performanceKey,
  type Performance,
} from './board-performance';

export interface PreparedEpisodeSentence extends PreparedNarration {
  stepId: string;
  sentenceId: string;
  boardProfile?: boolean;
  performance?: { settings: Performance; rawKey: string };
  deliveryDecision?: DeliveryDecision;
}

// Resolve before cache lookup. A plain fallback keeps the original audio key.
export function prepareTeachingVoice(
  sentence: PreparedEpisodeSentence,
  mode: unknown,
  qualified?: readonly QualifiedDeliveryRoute[],
): PreparedEpisodeSentence {
  const { profile, route, plan } = sentence;
  if (
    !isDeliveryMode(mode) ||
    evaluationSpendGuardRequired() ||
    !route ||
    route.language !== 'ar' ||
    !['cartesia-tts', 'qwen-tts'].includes(route.providerId) ||
    profile.providerId !== route.providerId ||
    profile.modelId !== route.modelId ||
    profile.voice !== route.voiceId ||
    (!profile.governed && profile.locale !== 'ar')
  )
    return sentence;
  const decision = decideDelivery(
    { ...route, voice: profile.voice, requestedMode: mode },
    qualified,
  );
  return {
    ...sentence,
    deliveryDecision: decision,
    plan:
      decision.kind === 'mapped'
        ? {
            ...plan,
            fingerprint: performanceKey(plan.fingerprint, [mode, decision.controlsDigest]),
          }
        : plan,
  };
}

function refuseDeliveryCueLeak(text: string): void {
  if (findDeliveryCueLeaks(text).length > 0) {
    throw new Error(
      'Remove delivery directions from the whiteboard episode narration before synthesis.',
    );
  }
}

/**
 * Prepare the sentences of an authored board program in narration order. The
 * ids come from the program and survive text edits. Each plan's spans map UTF-16
 * offsets in `context.originalText` to offsets in that sentence's `plan.sentText`.
 */
export async function prepareEpisodeNarration(
  program: WhiteboardProgram,
  input: Omit<Parameters<typeof prepareNarration>[0], 'text'>,
  enablePerformance = boardVoiceEnabled(),
): Promise<PreparedEpisodeSentence[]> {
  // The speech binding also joins these sentences for captions. Check that exact
  // text so a cue split across authored sentence boundaries cannot survive.
  refuseDeliveryCueLeak(
    program.steps.flatMap(({ sentences }) => sentences.map(({ text }) => text)).join(' '),
  );
  const prepared: PreparedEpisodeSentence[] = [];
  const count = program.steps.reduce((sum, s) => sum + s.sentences.length, 0);
  for (const step of program.steps) {
    for (const sentence of step.sentences) {
      const narration = await prepareNarration({ ...input, text: sentence.text });
      if (narration.plan.sentText !== sentence.text) refuseDeliveryCueLeak(narration.plan.sentText);
      const { route, profile, plan } = narration;
      if (
        enablePerformance &&
        route?.language === 'ar' &&
        route.providerId === 'cartesia-tts' &&
        route.modelId === 'sonic-3.6' &&
        route.voiceId === BOARD_VOICE &&
        profile.voice === route.voiceId &&
        profile.providerId === route.providerId &&
        profile.modelId === route.modelId &&
        profile.speed === 1 &&
        plan.readingMode === 'natural' &&
        !evaluationSpendGuardRequired()
      ) {
        const settings = boardPerformance(
          sentence.text,
          sentence.delivery?.mode,
          prepared.length === count - 1,
        );
        // Reuse original audio when there is no audible change. Preserve the
        // run policy so future edits still apply the approved performance.
        if (settings.mode === 'neutral') {
          prepared.push({
            ...narration,
            stepId: step.id,
            sentenceId: sentence.id,
            boardProfile: true,
          });
          continue;
        }
        const rawKey = 'raw_' + performanceKey(plan.fingerprint, settings.speed);
        prepared.push({
          ...narration,
          stepId: step.id,
          sentenceId: sentence.id,
          boardProfile: true,
          performance: { settings, rawKey },
          plan: { ...plan, fingerprint: performanceKey(plan.fingerprint, settings) },
        });
        continue;
      }
      prepared.push(
        prepareTeachingVoice(
          { stepId: step.id, sentenceId: sentence.id, ...narration },
          sentence.delivery?.mode,
        ),
      );
    }
  }
  return prepared;
}
