import { isWhiteboardEpisodeContent, type WhiteboardOp } from '@openmaic/dsl';

import { whiteboardEpisodeCompatibility } from '@/lib/delivery/whiteboard-episode-capability';
import { WHITEBOARD_EPISODE_LEARNER_REFUSAL } from '@/lib/server/teaching-package/learner-quiz-delivery';
import { widgetParameterError } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

/** The caller supplies a verified episode position and the first step behind an active hold. */
export interface WhiteboardLearnerPosition {
  readonly episodeId: string;
  readonly lastVisibleStepId: string;
  readonly firstHeldStepId: string | null;
}

interface WhiteboardLearnerProjectionOptions {
  readonly position: WhiteboardLearnerPosition | null;
  readonly capabilities: ReadonlySet<string>;
  readonly acceptedRuntimeDigests: readonly string[];
  /** The exact scene source references that passed the authorized compliance read. */
  readonly allowedImageRefs: ReadonlySet<string>;
  /** Object IDs already disclosed by an earlier authorized board prefix, if supplied. */
  readonly predecessorObjectIds?: ReadonlySet<string>;
}

type WhiteboardLearnerProjection =
  | { episode: WhiteboardBridgeEpisode; runtimeDigest: string }
  | typeof WHITEBOARD_EPISODE_LEARNER_REFUSAL;

function learnerOp(
  op: WhiteboardOp,
  disclosed: Set<string>,
  allowedImageRefs: ReadonlySet<string>,
): WhiteboardOp | undefined {
  if (op.op === 'image' && !allowedImageRefs.has(op.src)) {
    disclosed.delete(op.id);
    return undefined;
  }
  if (op.op === 'transform' && !disclosed.has(op.target)) return undefined;
  if (op.op === 'connector' && (!disclosed.has(op.from) || !disclosed.has(op.to))) {
    disclosed.delete(op.id);
    return undefined;
  }
  if (op.op === 'refer' || (op.op === 'erase' && 'ids' in op)) {
    const ids = op.ids.filter((id) => disclosed.has(id));
    if (op.op === 'erase') for (const id of ids) disclosed.delete(id);
    return ids.length ? { ...op, ids } : undefined;
  }
  if (op.op === 'erase' && 'all' in op) disclosed.clear();
  if (op.op === 'widget') {
    const { expect: _answer, ...drawing } = op;
    if (widgetParameterError(drawing)) {
      disclosed.delete(drawing.id);
      return undefined;
    }
    disclosed.add(drawing.id);
    return drawing;
  }
  if ('id' in op) disclosed.add(op.id);
  return op;
}

/**
 * Project the latest fully authorized steps onto the existing C3 allowlist. The caller
 * establishes session, entitlement and hold authority before supplying a position.
 * Audio authorization and timing projection use the protected-media path.
 */
export function projectWhiteboardEpisodeForLearner(
  content: unknown,
  options: WhiteboardLearnerProjectionOptions,
): WhiteboardLearnerProjection {
  const { position } = options;
  const unavailable = WHITEBOARD_EPISODE_LEARNER_REFUSAL;
  if (!position || !isWhiteboardEpisodeContent(content)) return unavailable;
  const { program } = content;
  if (position.episodeId !== program.episodeId) return unavailable;
  const runtime = whiteboardEpisodeCompatibility(
    options.capabilities,
    options.acceptedRuntimeDigests,
  );
  if (!runtime.compatible) return unavailable;

  const visible = program.steps.findIndex(({ id }) => id === position.lastVisibleStepId);
  const held =
    position.firstHeldStepId === null
      ? program.steps.length
      : program.steps.findIndex(({ id }) => id === position.firstHeldStepId);
  const count = Math.min(visible + 1, held);
  if (count <= 0) return unavailable;

  const disclosed = new Set(options.predecessorObjectIds);
  const steps = program.steps.slice(0, count).map((step) => ({
    id: step.id,
    title: step.title,
    say: step.say,
    sentences: step.sentences.map(({ id, text }) => ({ id, text })),
    ops: step.ops.flatMap((op) => learnerOp(op, disclosed, options.allowedImageRefs) ?? []),
  }));
  const delivery = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', {
      episodes: [{ episodeId: program.episodeId, program: { ...program, steps } }],
    }),
  );
  if (delivery?.kind !== 'load' || !delivery.episodes[0]) return unavailable;
  return { episode: delivery.episodes[0], runtimeDigest: runtime.runtimeDigest };
}
