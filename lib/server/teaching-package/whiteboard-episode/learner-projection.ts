import {
  isWhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardProgram,
} from '@openmaic/dsl';

import { whiteboardEpisodeCompatibility } from '@/lib/delivery/whiteboard-episode-capability';
import { visibleBoardLinks } from './visible-links';
import { visibleBoardView } from './board-view';
import { boardSpeechCue } from './participation-speech';
import { gestureIds } from './pen-members';
import { GUIDED_PAGE_HEIGHT } from './guided-page-layout';
import {
  isRecord,
  releasedBoardTitle,
  WHITEBOARD_EPISODE_LEARNER_REFUSAL,
} from '@/lib/server/teaching-package/learner-quiz-delivery';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import { widgetParameterError } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import type { LearnerSceneCheckpoint } from '@/lib/server/tutor/kafuo-integration-client';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardBridgeProgram,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

/** The caller supplies a verified episode position and the first step behind an active hold. */
export interface WhiteboardLearnerPosition {
  readonly episodeId: string;
  readonly lastVisibleStepId: string;
  readonly firstHeldStepId: string | null;
  readonly sentenceBoundary?: {
    readonly lastVisibleSentenceId: string;
    readonly allowedOpIndices: ReadonlySet<number>;
    /** A stop after that sentence still waits for the learner. */
    readonly holdOpen?: boolean;
  };
}

interface WhiteboardLearnerProjectionOptions {
  readonly position: WhiteboardLearnerPosition | null;
  readonly capabilities: ReadonlySet<string>;
  readonly acceptedRuntimeDigests: readonly string[];
  /** The exact scene source references that passed the authorized compliance read. */
  readonly allowedImageRefs: ReadonlySet<string>;
  /** Wire references for source paths. The caller owns the corresponding verified bytes. */
  readonly imageRefs?: ReadonlyMap<string, string>;
  /** Object IDs already disclosed by an earlier authorized board prefix, if supplied. */
  readonly predecessorObjectIds?: ReadonlySet<string>;
}

type WhiteboardLearnerProjection =
  | {
      episode: WhiteboardBridgeEpisode;
      runtimeDigest: string;
      sourceStepOpIndices: readonly number[];
      /** By step id: the authored index of each delivered operation. Server only. */
      sourceOpIndices: ReadonlyMap<string, readonly number[]>;
      disclosedObjectIds: ReadonlySet<string>;
    }
  | typeof WHITEBOARD_EPISODE_LEARNER_REFUSAL;

function learnerOp(
  op: WhiteboardOp,
  disclosed: Set<string>,
  allowedImageRefs: ReadonlySet<string>,
  imageRefs?: ReadonlyMap<string, string>,
): WhiteboardOp | undefined {
  if (op.op === 'mark' || (op.op === 'laser' && op.part)) {
    if (!gestureIds(op).every((id) => disclosed.has(id))) return undefined;
    if (op.op === 'mark' && op.persistence === 'persistent') disclosed.add(op.id);
    return op;
  }
  if (op.op === 'image') {
    const ref = imageRefs?.get(op.src) ?? (allowedImageRefs.has(op.src) ? op.src : undefined);
    if (!ref) {
      disclosed.delete(op.id);
      return undefined;
    }
    disclosed.add(op.id);
    return { ...op, src: ref };
  }
  if (op.op === 'transform' && !disclosed.has(op.target)) return undefined;
  if ((op.op === 'spotlight' || op.op === 'laser') && !disclosed.has(op.target)) return undefined;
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

/** Never disclose future page origins through a step or sentence hold. */
export function visibleBoardProgram(
  program: WhiteboardBridgeProgram,
  steps: WhiteboardBridgeProgram['steps'],
  predecessorObjectIds?: ReadonlySet<string>,
  sourceOps?: ReadonlyMap<string, readonly number[]>,
  holdOpen = false,
): WhiteboardBridgeProgram {
  const {
    guidedViewTops: tops,
    boardLinks: _all,
    boardView: _view,
    boardLayouts: _layouts,
    ...shared
  } = program;
  // A link names a result and its sources. Deliver it only with all of them.
  const boardLinks = visibleBoardLinks(program, steps, predecessorObjectIds);
  const rest = {
    ...shared,
    ...(boardLinks && { boardLinks }),
    ...(visibleBoardView(
      program as unknown as WhiteboardProgram,
      steps as unknown as WhiteboardProgram['steps'],
      sourceOps,
      predecessorObjectIds,
    ) as Pick<WhiteboardBridgeProgram, 'boardView' | 'boardLayouts'>),
    // No board names work that is still to come.
    title: releasedBoardTitle(program.title, program, steps, holdOpen),
  };
  if (!tops) return { ...rest, steps };
  const visible = new Set<number>();
  for (const step of steps)
    for (const op of step.ops)
      if (op.op === 'write' || op.op === 'equation')
        visible.add(Math.floor((op.y - tops[0]!) / GUIDED_PAGE_HEIGHT));
  const origins = tops.filter((_, i) => visible.has(i));
  // A non-contiguous projection can still follow measured ink without page anchors.
  if (
    !origins.length ||
    origins.some((top, i) => Math.abs(top - origins[0]! - i * GUIDED_PAGE_HEIGHT) >= 1e-6)
  )
    return { ...rest, steps };
  return { ...rest, steps, guidedViewTops: origins };
}

/**
 * Project the latest fully authorized steps onto the existing C3 allowlist. The caller
 * establishes session, entitlement and hold authority before supplying a position.
 * Audio authorization and timing projection use the protected-media path.
 */
export function projectWhiteboardEpisodeForLearner(
  content: unknown,
  options: WhiteboardLearnerProjectionOptions,
  onSourceOps?: (ops: readonly WhiteboardOp[]) => void,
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
  const boundary = position.sentenceBoundary;
  const last = program.steps[count - 1]!;
  const lastSentence = boundary
    ? last.sentences.findIndex(({ id }) => id === boundary.lastVisibleSentenceId)
    : last.sentences.length - 1;
  if (boundary && (count !== visible + 1 || lastSentence < 0)) return unavailable;

  // Without a sentence cursor, a step that ends at a held one ends at an open stop.
  const holdOpen = boundary
    ? boundary.holdOpen === true
    : count === held && held < program.steps.length;
  const disclosed = new Set(options.predecessorObjectIds);
  const sourceStepOpIndices: number[] = [];
  const sourceOps: WhiteboardOp[] = [];
  const deliveredOps = new Map<string, number[]>();
  const steps = program.steps.slice(0, count).map((step, index) => {
    const isLast = index === count - 1;
    const partial = isLast && lastSentence < step.sentences.length - 1;
    const sentences = (partial ? step.sentences.slice(0, lastSentence + 1) : step.sentences).map(
      ({ id, text }) => ({ id, text }),
    );
    const indices: number[] = [];
    deliveredOps.set(step.id, indices);
    return {
      id: step.id,
      // A title can say what the step comes to. It is out when nothing of the step is left.
      title: partial || (isLast && holdOpen) ? sentences[0]!.text : step.title,
      say: partial ? sentences.map(({ text }) => text).join(' ') : step.say,
      sentences,
      ops: step.ops.flatMap((op, sourceIndex) => {
        if (isLast && boundary && !boundary.allowedOpIndices.has(sourceIndex)) return [];
        if (onSourceOps) sourceOps.push(op);
        const projected = learnerOp(op, disclosed, options.allowedImageRefs, options.imageRefs);
        if (!projected) return [];
        indices.push(sourceIndex);
        if (isLast) sourceStepOpIndices.push(sourceIndex);
        return projected;
      }),
    };
  });
  const delivery = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', {
      episodes: [
        {
          episodeId: program.episodeId,
          program: visibleBoardProgram(
            program,
            steps,
            options.predecessorObjectIds ?? new Set<string>(),
            deliveredOps,
            holdOpen,
          ),
        },
      ],
    }),
  );
  if (delivery?.kind !== 'load' || !delivery.episodes[0]) return unavailable;
  onSourceOps?.(sourceOps);
  return {
    episode: delivery.episodes[0],
    runtimeDigest: runtime.runtimeDigest,
    sourceStepOpIndices,
    sourceOpIndices: deliveredOps,
    disclosedObjectIds: disclosed,
  };
}

interface ScopedSceneProjectionOptions {
  readonly stageId: string;
  readonly versionId: string;
  readonly checkpoint: LearnerSceneCheckpoint;
  /** Full, authoritative Stage scenes from the pinned immutable version. */
  readonly scenes: readonly unknown[];
  readonly heldSceneIds: readonly string[];
  /** Exact current-scene proof, verified against the same approved program by the caller. */
  readonly currentPosition?: WhiteboardLearnerPosition;
  /** Preceding scenes with valid static hold metadata. The Backend v2 cursor cannot pass an unreleased hold. */
  readonly verifiedNativePredecessors?: ReadonlySet<string>;
  /** Include completed boards with an exact read of the current playable episode. */
  readonly includePredecessors?: boolean;
  /** The signed current episode can follow cues to its delivered sentences. */
  readonly includeCurrentCues?: boolean;
  readonly capabilities: ReadonlySet<string>;
  readonly runtimeDigestFor: (sceneId: string) => string | null;
  readonly imageRefsFor?: (sceneId: string) => ReadonlyMap<string, string> | undefined;
  /** Exact authorized source operations for the server's raster lookup. Never delivered. */
  readonly onSourceOps?: (sceneId: string, ops: readonly WhiteboardOp[]) => void;
}

function orderedScenes(stageId: string, values: readonly unknown[]) {
  const byId = new Map<string, { order: number; scene: Record<string, unknown> }>();
  const orders = new Set<number>();
  for (const scene of values) {
    if (!isRecord(scene) || scene.stageId !== stageId) return null;
    const { id, order } = scene;
    if (
      typeof id !== 'string' ||
      !id ||
      byId.has(id) ||
      typeof order !== 'number' ||
      !Number.isSafeInteger(order) ||
      order < 0 ||
      orders.has(order)
    )
      return null;
    byId.set(id, { order, scene });
    orders.add(order);
  }
  return byId;
}

function isWhiteboardScene(scene: Record<string, unknown>): boolean {
  return (
    scene.type === 'whiteboard-episode' ||
    (isRecord(scene.content) && scene.content.type === 'whiteboard-episode')
  );
}

function hasUnverifiedNativeBoundary(scene: Record<string, unknown>): boolean {
  if (!isWhiteboardScene(scene)) return false;
  return (
    !isWhiteboardEpisodeContent(scene.content) ||
    scene.content.program.steps.some(({ say }) => !!boardSpeechCue(say)) ||
    !Array.isArray(scene.actions) ||
    scene.actions.some(
      (action: unknown) =>
        !isRecord(action) ||
        action.type !== 'speech' ||
        action.conditional !== undefined ||
        typeof action.text !== 'string' ||
        !!boardSpeechCue(action.text),
    )
  );
}

/** A scene checkpoint bounds earlier scenes. The current scene also needs signed step
 * authority bound to its pinned program. Only exact root scenes in this read are projected.
 */
export function authorizedWhiteboardSceneProjections(
  body: unknown,
  options: ScopedSceneProjectionOptions,
  onCurrentProjection?: (
    sourceStepOpIndices: readonly number[],
    sourceOpIndices: ReadonlyMap<string, readonly number[]>,
  ) => void,
): ReadonlyMap<string, WhiteboardBridgeProgram> {
  const projections = new Map<string, WhiteboardBridgeProgram>();
  const { checkpoint, stageId, versionId } = options;
  if (
    checkpoint.kind !== 'scene-v1' ||
    checkpoint.stageId !== stageId ||
    checkpoint.versionId !== versionId ||
    checkpoint.previousSceneIds.length > 512 ||
    !isRecord(body)
  )
    return projections;

  const scenes = orderedScenes(stageId, options.scenes);
  const current = scenes?.get(checkpoint.currentSceneId);
  if (!scenes || !current) return projections;
  let previousOrder = -1;
  for (const id of checkpoint.previousSceneIds) {
    const previous = scenes.get(id);
    if (!previous || previous.order <= previousOrder || previous.order >= current.order) {
      return projections;
    }
    previousOrder = previous.order;
  }

  const heldIds = new Set(options.heldSceneIds);
  const previousIds = new Set(checkpoint.previousSceneIds);
  const gradedQuizzes = new Set(checkpoint.quizAttemptProof?.sceneIds);

  const currentHasLegacyHold = options.heldSceneIds.some((id) => {
    const scene = scenes.get(id);
    return !scene || scene.order <= current.order;
  });
  let firstUnverifiedOrder = current.order;
  for (const [id, { order, scene }] of scenes) {
    const passedQuiz =
      previousIds.has(id) &&
      gradedQuizzes.has(id) &&
      scene.type === 'quiz' &&
      isRecord(scene.content) &&
      scene.content.type === 'quiz';
    const unverifiedQuizOrAttempt =
      (scene.type === 'quiz' || scene.attemptBoundary !== undefined) && !passedQuiz;
    if (
      heldIds.has(id) ||
      unverifiedQuizOrAttempt ||
      (hasUnverifiedNativeBoundary(scene) && !options.verifiedNativePredecessors?.has(id))
    ) {
      firstUnverifiedOrder = Math.min(firstUnverifiedOrder, order);
    }
  }

  const responseScenes: unknown[] = Array.isArray(body.scenes) ? body.scenes : [body];
  const requested = new Set<string>();
  for (const delivered of responseScenes) {
    if (!isRecord(delivered) || typeof delivered.id !== 'string') continue;
    const candidate = scenes.get(delivered.id);
    if (candidate && canonicalJson(delivered) === canonicalJson(candidate.scene))
      requested.add(delivered.id);
  }
  const includePredecessors =
    options.includePredecessors &&
    options.currentPosition &&
    !currentHasLegacyHold &&
    requested.has(checkpoint.currentSceneId);

  let disclosed: ReadonlySet<string> = new Set();
  for (const id of [...checkpoint.previousSceneIds, checkpoint.currentSceneId]) {
    const candidate = scenes.get(id)!;
    const content = candidate.scene.content;
    if (candidate.scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(content))
      continue;
    const isCurrent = id === checkpoint.currentSceneId;
    let position: WhiteboardLearnerPosition | undefined;
    if (isCurrent && requested.has(id) && !currentHasLegacyHold) {
      position = options.currentPosition;
    } else if (!isCurrent && candidate.order < firstUnverifiedOrder) {
      const lastStep = content.program.steps.at(-1);
      if (lastStep) {
        position = {
          episodeId: content.program.episodeId,
          lastVisibleStepId: lastStep.id,
          firstHeldStepId: null,
        };
      }
    }
    if (!position) continue;
    const runtimeDigest = options.runtimeDigestFor(id);
    if (!runtimeDigest) continue;
    const deliver = requested.has(id) || includePredecessors;
    const onSourceOps = options.onSourceOps;
    const projected = projectWhiteboardEpisodeForLearner(
      content,
      {
        position,
        capabilities: options.capabilities,
        acceptedRuntimeDigests: [runtimeDigest],
        allowedImageRefs: new Set(),
        imageRefs: options.imageRefsFor?.(id),
        predecessorObjectIds: disclosed,
      },
      deliver && onSourceOps ? (ops) => onSourceOps(id, ops) : undefined,
    );
    if ('episode' in projected) {
      const { program } = projected.episode;
      disclosed = projected.disclosedObjectIds;
      if (isCurrent) {
        onCurrentProjection?.(projected.sourceStepOpIndices, projected.sourceOpIndices);
      }
      if (!deliver) continue;
      // An earlier board keeps only its lasting marks. Its places on other widths follow.
      const kept = new Map(
        program.steps.map((step) => [
          step.id,
          step.ops.flatMap((op, i) =>
            isCurrent || op.op !== 'mark' || op.persistence === 'persistent' ? [i] : [],
          ),
        ]),
      );
      projections.set(id, {
        ...program,
        ...(program.boardLayouts && {
          boardLayouts: program.boardLayouts.map((layout) => ({
            ...layout,
            steps: Object.fromEntries(
              Object.entries(layout.steps).map(([stepId, places]) => [
                stepId,
                kept.get(stepId)!.map((i) => places[i]!),
              ]),
            ),
          })),
        }),
        steps: program.steps.map((step) => {
          const cueSentences =
            isCurrent && options.includeCurrentCues
              ? new Set(step.sentences.map(({ id }) => id))
              : undefined;
          return {
            ...step,
            ops: kept.get(step.id)!.map((i) => {
              const { cue, ...drawing } = step.ops[i]!;
              return cue && cueSentences?.has(cue.sentenceId) ? { ...drawing, cue } : drawing;
            }),
          };
        }),
      });
    }
  }
  return projections;
}
