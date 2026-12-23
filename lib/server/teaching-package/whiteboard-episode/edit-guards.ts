import type { Queryable } from '@openmaic/storage/document/pg';
import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';

import {
  verifyWhiteboardCameraTarget,
  whiteboardCameraTargetDelta,
} from '@/components/edit/surfaces/whiteboard/timeline/durable-camera-target';
import {
  verifyWhiteboardCueRetime,
  whiteboardCueRetimeDelta,
} from '@/components/edit/surfaces/whiteboard/timeline/durable-cue-retime';
import {
  verifyWhiteboardAdjacentOrder,
  whiteboardAdjacentOrderDelta,
} from '@/components/edit/surfaces/whiteboard/timeline/durable-order';
import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { isMeasuredBoard, whiteboardVisualDelta } from '@/lib/edit/whiteboard-episode-properties';
import { onlyLooks } from '@/lib/whiteboard/whiteboard-board-edit';
import type { AppScene } from '@/lib/types/stage';
import { isDevelopmentTeachingModel } from '../book-coverage';
import type { VerifiedEditorGrant } from '../editor-grant';
import { TeachingPackageError } from '../errors';
import { canonicalJson } from '../package-review-input';
import { readStageScenesOn } from '../package-review-freshness';
import {
  findPinnedSacredTextEdits,
  pinnedQuotesIn,
  readSacredQuotePins,
  shownQuotesIn,
  shownSceneTexts,
} from '../sacred-text';
import type { GuardedPendingOperation } from '../stage-guard';
import { isIncompleteBoardTex, strictTexError } from '../visual-validation/tex-check';
import { expandsProtectedAnchorCoverage } from './checker';
import {
  projectWhiteboardEpisodeParticipation,
  WhiteboardParticipationError,
} from './participation';

type AuthoringGrant = Pick<
  VerifiedEditorGrant,
  'capability' | 'purpose' | 'stageId' | 'tenantId' | 'versionId'
>;

type StageSnapshot = {
  stage: AppStage;
  outline: AppDocumentOutline | null;
  has_native_scene: boolean;
};

export type WhiteboardEditState = {
  refusal?: {
    status: 404 | 422;
    code: 'DOCUMENT_NOT_FOUND' | 'WHITEBOARD_EDIT_REFUSED';
    message: string;
    sceneId?: string;
  };
};

/** A correction of a measured board that this server has worked out from the saved lesson. */
export interface ServerBoardEdit {
  sceneId: string;
  content: WhiteboardEpisodeContent;
  changes: readonly { before: WhiteboardOp; after: WhiteboardOp }[];
  moved: ReadonlySet<string>;
}

class EditRefused extends Error {
  constructor(readonly refusal: NonNullable<WhiteboardEditState['refusal']>) {
    super(refusal.message);
  }
}

function invalid(message: string, sceneId?: string): never {
  throw new EditRefused({ status: 422, code: 'WHITEBOARD_EDIT_REFUSED', message, sceneId });
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

async function snapshot(queryable: Queryable, stageId: string): Promise<StageSnapshot | undefined> {
  const { rows } = await queryable.query<StageSnapshot>(
    `SELECT stage.data AS stage, outline.data AS outline,
            EXISTS(SELECT 1 FROM document_scenes s
                    WHERE s.stage_id = stage.id AND s.data->>'type' = 'whiteboard-episode')
            AS has_native_scene
       FROM document_stages stage LEFT JOIN document_outlines outline ON outline.stage_id = stage.id
      WHERE stage.id = $1`,
    [stageId],
  );
  return rows[0];
}

function native(snapshot: StageSnapshot | undefined): boolean {
  return snapshot?.stage.teachingMode === 'whiteboard' || snapshot?.has_native_scene === true;
}

async function requireExactDraft(queryable: Queryable, grant: AuthoringGrant): Promise<void> {
  if (grant.capability !== 'write' || grant.purpose === 'preview' || grant.purpose === 'learner') {
    invalid('An authoring write grant is required for this whiteboard edit.');
  }
  const { rows } = await queryable.query<{
    teaching_mode: string | null;
    teaching_model_key: string;
    teaching_model_version: string;
  }>(
    `SELECT teaching_mode, teaching_model_key, teaching_model_version FROM teaching_package_versions
      WHERE id = $1 AND tenant_id = $2 AND current_stage_id = $3 FOR SHARE`,
    [grant.versionId, grant.tenantId, grant.stageId],
  );
  const row = rows[0];
  if (!row) {
    throw new EditRefused({
      status: 404,
      code: 'DOCUMENT_NOT_FOUND',
      message: 'The current draft could not be found.',
    });
  }
  if (
    row.teaching_mode !== 'whiteboard' ||
    !isDevelopmentTeachingModel({
      key: row.teaching_model_key,
      version: row.teaching_model_version,
    })
  ) {
    invalid('The current draft does not support a native whiteboard edit.');
  }
}

function stageAuthority(stage: AppStage) {
  const {
    id,
    teachingMode,
    language,
    languageDirective,
    textDirection,
    subjectCode,
    speechReadingMode,
    speechRegister,
    ttsRoute,
  } = stage;
  return {
    id,
    teachingMode,
    language,
    languageDirective,
    textDirection,
    subjectCode,
    speechReadingMode,
    speechRegister,
    ttsRoute,
  };
}

function sceneTopology({ id, stageId, order, type, outlineId }: AppScene) {
  return { id, stageId, order, type, outlineId };
}

function outlineAuthority(outline: AppDocumentOutline | null) {
  if (!outline) return null;
  const { updatedAt: _at, ...authority } = outline;
  return authority;
}

function sceneAuthority(scene: AppScene) {
  const { content: _content, updatedAt: _at, visualValidation, ...authority } = scene;
  // CK02 already restores or removes this server-owned capture. It is not an authored edit.
  const { whiteboardEpisode: _capture, ...otherValidation } = visualValidation ?? {};
  return { ...authority, visualValidation: otherValidation };
}

function isProtectedQuote(op: WhiteboardOp, pins: ReturnType<typeof readSacredQuotePins>) {
  if (op.op !== 'write') return false;
  const text = [op.text];
  return shownQuotesIn(text).length > 0 || (pins !== null && pinnedQuotesIn(text, pins).length > 0);
}

function assertVisualChanges(
  before: WhiteboardEpisodeContent,
  after: WhiteboardEpisodeContent,
  pins: ReturnType<typeof readSacredQuotePins>,
  sceneId: string,
  editedDrawings: Set<string>,
  protectedDrawings: ReadonlySet<string>,
  made?: ServerBoardEdit,
): void {
  if (made && !same(after, made.content))
    invalid('This is not the board that the server has worked out.', sceneId);
  const delta = made
    ? ({ kind: 'visual', changes: made.changes } as const)
    : whiteboardVisualDelta(before, after);
  if (delta.kind === 'episode') {
    invalid('This edit changes the whiteboard episode or its step sequence.', sceneId);
  }
  if (delta.kind === 'step') {
    invalid('This edit changes a whiteboard step, sentence or operation sequence.', sceneId);
  }
  if (delta.kind !== 'visual') {
    invalid('This edit changes a protected drawing, cue or board reference.', sceneId);
  }

  // Other widths, sources and views follow from a change of a measured board. Only the server
  // can work them out, so an ordinary write may change no more than how its ink looks.
  if (
    !made &&
    isMeasuredBoard(before) &&
    delta.changes.some(({ before: oldOp, after: newOp }) => !onlyLooks(oldOp, newOp))
  ) {
    invalid('This board has several widths. Save the change through its board edit.', sceneId);
  }
  // Work that moved down as a whole to make room keeps its form. It is still asked whether it
  // covers a protected source.
  for (const id of made?.moved ?? []) editedDrawings.add(id);

  for (const { before: oldOp, after: newOp } of delta.changes) {
    if (isProtectedQuote(oldOp, pins)) {
      invalid('This edit changes a whiteboard drawing that carries a protected quote.', sceneId);
    }
    if (
      (oldOp.op === 'equation' || oldOp.op === 'transform') &&
      (newOp.op === 'equation' || newOp.op === 'transform') &&
      typeof newOp.latex === 'string' &&
      oldOp.latex !== newOp.latex &&
      (isIncompleteBoardTex(newOp.latex) || strictTexError(newOp.latex))
    ) {
      invalid('This edit contains an invalid whiteboard equation.', sceneId);
    }
    if (oldOp.op === 'transform') {
      if (protectedDrawings.has(oldOp.target)) {
        invalid('This edit changes a transform of protected source material.', sceneId);
      }
      editedDrawings.add(oldOp.target);
    } else if ('id' in oldOp) {
      editedDrawings.add(oldOp.id);
    }
  }
}

/** Compare the committed candidate under the document's existing CAS and Stage guard locks. */
export function whiteboardDraftEditFence(
  grant: AuthoringGrant,
  hasRevisionPrecondition: boolean,
  state: WhiteboardEditState,
  made?: ServerBoardEdit,
) {
  const preimages = new WeakMap<Queryable, { header?: StageSnapshot; scenes: AppScene[] }>();
  return async (
    queryable: Queryable,
    operation: GuardedPendingOperation,
    phase: 'before' | 'after',
  ) => {
    const { mode, scope, stageId, lookup } = operation;
    if (stageId !== grant.stageId || mode === 'read' || scope === 'library' || lookup) return;
    try {
      if (phase === 'before') {
        const header = await snapshot(queryable, stageId);
        preimages.set(queryable, {
          header,
          scenes: native(header) ? await readStageScenesOn(queryable, stageId) : [],
        });
        return;
      }

      const before = preimages.get(queryable);
      if (!before) return;
      preimages.delete(queryable);
      const after = await snapshot(queryable, stageId);
      if (!native(before.header) && !native(after)) return;

      if (
        !before.header ||
        !after ||
        !same(stageAuthority(before.header.stage), stageAuthority(after.stage)) ||
        !same(outlineAuthority(before.header.outline), outlineAuthority(after.outline))
      ) {
        invalid('This edit changes the whiteboard Stage or its approved source outline.');
      }

      const settled = await readStageScenesOn(queryable, stageId);
      if (settled.length !== before.scenes.length) {
        invalid('A whiteboard visual edit cannot add or delete a scene.');
      }
      const pins = readSacredQuotePins(before.header.outline?.sacredQuotes);
      const edited: AppScene[] = [];
      const editedDrawings = new Set<string>();
      const protectedDrawings = new Set(
        before.scenes.flatMap(({ content }) =>
          content.type === 'whiteboard-episode'
            ? content.program.steps.flatMap(({ ops }) =>
                ops.flatMap((op) =>
                  'id' in op && (op.op === 'image' || isProtectedQuote(op, pins)) ? [op.id] : [],
                ),
              )
            : [],
        ),
      );
      let companionEdit: string | undefined;
      for (const [index, previous] of before.scenes.entries()) {
        const next = settled[index]!;
        if (!same(sceneTopology(previous), sceneTopology(next))) {
          invalid('This edit changes a scene’s identity or order.', previous.id);
        }
        const retainsContent = same(previous.content, next.content);
        const retainsAuthority = same(sceneAuthority(previous), sceneAuthority(next));
        if (previous.type !== 'whiteboard-episode' || next.type !== 'whiteboard-episode') {
          if (!retainsContent || !retainsAuthority) companionEdit ??= next.id;
          continue;
        }
        if (!retainsAuthority) {
          invalid(
            'This edit changes a whiteboard episode’s narration, holds or source.',
            previous.id,
          );
        }
        if (retainsContent) continue;
        const own = made?.sceneId === previous.id ? made : undefined;
        const singleScene = operation.sceneId === previous.id && !own;
        const retime = singleScene
          ? whiteboardCueRetimeDelta(previous.content, next.content)
          : null;
        const order =
          singleScene && !retime
            ? whiteboardAdjacentOrderDelta(previous.content, next.content)
            : null;
        const camera =
          singleScene && !retime && !order
            ? whiteboardCameraTargetDelta(previous.content, next.content)
            : null;
        if (retime || order || camera) {
          const retimedOperation = retime?.location.operation;
          if (
            !hasRevisionPrecondition ||
            (retime && isProtectedQuote(retime.location.operation, pins)) ||
            (retimedOperation?.op === 'transform' &&
              protectedDrawings.has(retimedOperation.target)) ||
            (retimedOperation?.op === 'widget' &&
              before.scenes.some((scene) =>
                scene.actions?.some(
                  (action) =>
                    action.type === 'activity' &&
                    action.whiteboardWidgetInput?.widgetId === retimedOperation.id,
                ),
              ))
          ) {
            invalid(
              'This sequence edit touches protected content or lacks a current revision.',
              previous.id,
            );
          }
          const episodes = (scenes: readonly AppScene[]) =>
            scenes.flatMap(({ content }) =>
              content.type === 'whiteboard-episode' ? [content] : [],
            );
          const predecessors = episodes(before.scenes.slice(0, index));
          const timing = camera
            ? await verifyWhiteboardCameraTarget(previous, next.content, camera, predecessors)
            : retime
              ? await verifyWhiteboardCueRetime(previous, next.content, retime, predecessors)
              : await verifyWhiteboardAdjacentOrder(
                  previous,
                  next.content,
                  order!,
                  predecessors,
                  episodes(before.scenes.slice(index + 1)),
                );
          if (!timing) {
            invalid(
              camera
                ? 'This Camera target requires a measured, already drawn independent shape.'
                : retime
                  ? 'This cue does not preserve the measured run and its other board windows.'
                  : 'This reorder does not preserve independent drawings and their measured windows.',
              previous.id,
            );
          }
          try {
            // The projection derives holds only from the saved Actions and unchanged measured runs.
            projectWhiteboardEpisodeParticipation(
              next.content,
              timing.timeMap,
              previous.actions ?? [],
            );
          } catch (error) {
            if (!(error instanceof WhiteboardParticipationError)) throw error;
            invalid(
              'This sequence edit does not preserve the saved participation boundaries.',
              previous.id,
            );
          }
        } else {
          assertVisualChanges(
            previous.content,
            next.content,
            pins,
            previous.id,
            editedDrawings,
            protectedDrawings,
            own,
          );
        }
        edited.push(next);
      }
      // Whole-document and quiz-only saves commonly carry identical native episodes.
      const firstEdited = edited[0];
      if (!firstEdited) return;
      if (companionEdit) {
        invalid(
          'Save the whiteboard visual edit separately from changes to another scene.',
          companionEdit,
        );
      }
      if (
        !hasRevisionPrecondition ||
        before.header.stage.teachingMode !== 'whiteboard' ||
        !before.header.outline?.outlines ||
        !firstEdited.outlineId
      ) {
        invalid(
          'A whiteboard edit requires the current scene revision and saved outline.',
          firstEdited.id,
        );
      }
      await requireExactDraft(queryable, grant);
      if (
        pins &&
        findPinnedSacredTextEdits(
          edited,
          pins,
          pinnedQuotesIn(shownSceneTexts(before.scenes), pins),
        ).length
      ) {
        invalid('This edit changes the lesson’s protected source text.', firstEdited.id);
      }

      // The earliest changed episode makes WR05 replay the whole affected suffix.
      // CK02 and CK04 requalify captures and judgments from these same committed bytes.
      const { validateEpisodeEdit } = await import('./edit');
      try {
        await validateEpisodeEdit(
          settled,
          before.header.outline.outlines,
          firstEdited.outlineId,
          before.scenes,
        );
      } catch (error) {
        if (!(error instanceof TeachingPackageError)) throw error;
        // Infrastructure failures are retryable and do not invalidate the author's edit.
        if (
          (error.details as { reason?: string } | undefined)?.reason ===
          'WHITEBOARD_MEASUREMENT_UNAVAILABLE'
        )
          throw error;
        invalid(
          'This edit would leave a broken reference or invalid episode on the live board.',
          firstEdited.id,
        );
      }
      const episodes = (scenes: readonly AppScene[]) =>
        scenes.flatMap(({ content }) => (content.type === 'whiteboard-episode' ? [content] : []));
      const previous = episodes(before.scenes);
      if (
        expandsProtectedAnchorCoverage(
          previous,
          episodes(settled),
          editedDrawings,
          protectedDrawings,
        )
      ) {
        invalid('This edit could cover a protected source figure or quote.', firstEdited.id);
      }
    } catch (error) {
      if (error instanceof EditRefused) state.refusal = error.refusal;
      throw error;
    }
  };
}
