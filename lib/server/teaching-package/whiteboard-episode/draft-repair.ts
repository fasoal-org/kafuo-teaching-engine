import { readStageFreshnessManifest } from '@openmaic/storage';
import type { Queryable } from '@openmaic/storage/document/pg';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { z } from 'zod';
import { withPlainJsonDocumentWrites } from '@/lib/document-store/plain-json-store';
import type {
  AppDocument,
  AppDocumentOutline,
  AppStage,
} from '@/lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import {
  createOwnerBoundDocumentStore,
  type TransactionSource,
} from '@/lib/persistence/owner-bound-document-store';
import { readVersionById } from '@/lib/persistence/teaching-package';
import type { AppScene } from '@/lib/types/stage';
import { TeachingPackageError } from '../errors';
import { TEACHING_PACKAGE_STAGE_OWNER } from '../owner';
import { teachingPackageStageGuardFence } from '../stage-guard';
import type { ResolvedRegenerationGrant } from '../regeneration-grant';
import { listRunningSceneRegenerations } from '../scene-regeneration-store';
import { isDevelopmentTeachingModel } from '../book-coverage';
import { checkWhiteboardEpisode, flowWhiteboardEpisode } from './checker';
import { validateEpisodeEdit } from './edit';
import { rebuildCachedWhiteboardNarration } from './cached-narration-repair';

const value = z.string().trim().min(1).max(3000);
export const draftRepairSchema = z
  .object({
    revision: z.number().int().nonnegative().safe(),
    edits: z
      .array(
        z
          .object({
            sceneId: value,
            id: value,
            kind: z.enum(['sentence', 'write', 'image']),
            previousText: value,
            text: value,
            cueReplacement: z.object({ from: value, to: value }).strict().optional(),
          })
          .strict(),
      )
      .max(24),
  })
  .strict();
type Repair = z.infer<typeof draftRepairSchema>;

function invalid(message: string): never {
  throw new TeachingPackageError('INVALID_REQUEST', message);
}

export async function repairDraft({ pool, grant }: ResolvedRegenerationGrant, request: Repair) {
  const { stageId } = grant;
  async function assertCurrent(db: Queryable) {
    const version = await readVersionById(db, grant.versionId);
    if (
      grant.capability !== 'write' ||
      grant.purpose === 'learner' ||
      grant.purpose === 'preview' ||
      !version ||
      version.tenantId !== grant.tenantId ||
      version.currentStageId !== stageId ||
      version.status !== 'draft' ||
      version.teachingMode !== 'whiteboard' ||
      !isDevelopmentTeachingModel(version.teachingModel)
    )
      throw new TeachingPackageError('NOT_FOUND', 'Editable draft required.');
    if ((await readStageFreshnessManifest(stageId, db)).rev !== request.revision)
      throw new TeachingPackageError('SCENE_REVISION_CONFLICT', 'Draft changed.');
    if ((await listRunningSceneRegenerations(db, stageId, Date.now())).length)
      throw new TeachingPackageError(
        'SCENE_REGENERATION_IN_PROGRESS',
        'A scene is being regenerated.',
      );
    return version;
  }
  const version = await assertCurrent(pool);
  const guard = teachingPackageStageGuardFence();
  const store = withPlainJsonDocumentWrites(
    createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as unknown as TransactionSource,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: async (db, op, phase) => {
        await guard(db, op, phase);
        if (phase === 'before' && op.mode !== 'read') await assertCurrent(db);
      },
    }),
  );
  const doc = (await store.loadDocument(stageId)) as AppDocument | null;
  const outline = doc?.outline as AppDocumentOutline | undefined;
  if (
    !doc ||
    doc.stage.teachingMode !== 'whiteboard' ||
    !outline?.outlines?.length ||
    outline.sacredQuotes?.length
  )
    invalid('A complete draft without protected quotations is required.');
  await assertCurrent(pool);
  const scenes = structuredClone(doc.scenes);
  const seen = new Set<string>();
  for (const edit of request.edits) {
    const scene = scenes.find((s) => s.id === edit.sceneId);
    const key = JSON.stringify([edit.sceneId, edit.kind, edit.id]);
    if (scene?.type !== 'whiteboard-episode' || seen.has(key)) invalid('Invalid edit target.');
    seen.add(key);
    const steps = scene.content.program.steps;
    if (edit.kind === 'sentence') {
      if (
        !steps.some((s) =>
          s.sentences.some((t) => t.id === edit.id && t.text === edit.previousText),
        )
      )
        invalid('Sentence changed.');
    } else {
      const op = steps.flatMap((s) => s.ops).find((o) => 'id' in o && o.id === edit.id);
      if (op?.op === 'write' && edit.kind === 'write' && op.text === edit.previousText)
        op.text = edit.text;
      else if (op?.op === 'image' && edit.kind === 'image' && op.alt === edit.previousText)
        op.alt = edit.text;
      else invalid('Label changed.');
    }
  }
  const prior: WhiteboardEpisodeContent[] = [];
  for (const scene of scenes) {
    if (scene.type !== 'whiteboard-episode') continue;
    scene.content = flowWhiteboardEpisode(scene.content, prior);
    const checked = checkWhiteboardEpisode(scene.content, { predecessors: prior });
    if (checked.verdict === 'fail') invalid('Invalid board layout.');
    const retained = scene.generationIssues?.filter(
      (i) => !['WHITEBOARD_LAYOUT_OVERLAP', 'WHITEBOARD_OUT_OF_BOUNDS'].includes(i.code),
    );
    const issues = [
      ...(retained ?? []),
      ...checked.findings
        .filter((f) => ['WHITEBOARD_LAYOUT_OVERLAP', 'WHITEBOARD_OUT_OF_BOUNDS'].includes(f.code))
        .map(({ code, message }) => ({ code, message })),
    ];
    if (issues.length) scene.generationIssues = issues;
    else delete scene.generationIssues;
    prior.push(scene.content);
  }
  const first = scenes.find((s) => s.type === 'whiteboard-episode')?.outlineId;
  if (!first) invalid('No episodes.');
  validateEpisodeEdit(scenes, outline.outlines, first, doc.scenes);
  for (const edit of request.edits) {
    if (edit.kind !== 'sentence') continue;
    const index = scenes.findIndex((s) => s.id === edit.sceneId);
    const scene = scenes[index];
    if (scene?.type !== 'whiteboard-episode') invalid('Missing episode.');
    const step = scene.content.program.steps.find((s) => s.sentences.some((t) => t.id === edit.id));
    const manifest = await readStageFreshnessManifest(stageId, pool);
    const rev = manifest.scenes.find((s) => s.id === scene.id)?.rev;
    if (!step || rev === undefined || manifest.rev !== request.revision) invalid('Stale episode.');
    scenes[index] = await rebuildCachedWhiteboardNarration(
      scene,
      doc.stage,
      {
        stepId: step.id,
        sentenceId: edit.id,
        stageRevision: request.revision,
        sceneRevision: rev,
        text: edit.text,
        previousText: edit.previousText,
        cueReplacement: edit.cueReplacement,
        allowSynthesis: true,
      },
      [],
      {
        tenantId: grant.tenantId,
        learningItemId: version.learningItem.id,
        versionId: grant.versionId,
        generationAttemptId: version.currentAttemptId ?? undefined,
      },
    );
  }
  validateEpisodeEdit(scenes, outline.outlines, first, doc.scenes);
  let changed = 0;
  for (const [index, scene] of scenes.entries()) {
    if (scene.type !== 'whiteboard-episode') continue;
    if (JSON.stringify(scene) !== JSON.stringify(doc.scenes[index])) changed++;
    if (changed) {
      delete scene.visualValidation;
      scene.updatedAt = Date.now();
    }
    if (!validateAppScene(scene).valid) invalid('Invalid saved episode.');
  }
  if (changed) await store.saveDocument({ ...doc, scenes });
  return { changed };
}
