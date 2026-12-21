import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { AppScene } from '@/lib/types/stage';
import type { WhiteboardPdfExport } from '@/lib/whiteboard/whiteboard-pdf-contract';
import type {
  WhiteboardBoardStateObject,
  WhiteboardBridgeOp,
  WhiteboardBridgeProgram,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { currentWhiteboardRenderedEvidence, whiteboardEvidenceInput } from './rendered-evidence';

export interface WhiteboardStateExport {
  formatVersion: 1;
  episodeId: string;
  stepId: string;
  atStep: number;
  midStep: false;
  objects: WhiteboardBoardStateObject[];
}

interface StateExportInput {
  stageId: string;
  sceneId: string;
  scenes: readonly AppScene[];
  runtimeSha256: string;
  /** Exact programs delivered by the live DL01 projection. */
  programs: ReadonlyMap<string, WhiteboardBridgeProgram>;
}

/** Pass the signed program prefix to the PDF renderer without exposing author captures. */
export function authorizedWhiteboardPdfExport({
  stageId,
  stageRevision,
  sceneId,
  scenes,
  runtimeSha256,
  programs,
}: StateExportInput & { stageRevision: number }): WhiteboardPdfExport | null {
  const scene = scenes.find(({ id }) => id === sceneId);
  const program = programs.get(sceneId);
  if (!scene || !program?.steps.length) return null;
  const input = whiteboardEvidenceInput(stageId, sceneId, scenes, runtimeSha256);
  const evidence = currentWhiteboardRenderedEvidence(stageId, scene, scenes, runtimeSha256);
  if (!input || !evidence) return null;

  const episodes = [];
  for (const { id, content } of input.prefix) {
    const projected = programs.get(id);
    const original = content.program;
    if (
      !projected ||
      projected.episodeId !== original.episodeId ||
      (id !== sceneId && projected.steps.length !== original.steps.length) ||
      projected.steps.some((step, index) => {
        const authored = original.steps[index];
        return (
          step.id !== authored?.id ||
          authored.ops.some(({ op }) => op === 'widget') ||
          step.ops.some(({ op }) => op === 'widget' || op === 'image')
        );
      })
    )
      return null;
    episodes.push({ episodeId: projected.episodeId, program: projected });
  }

  const stepIds = program.steps.map(({ id }) => id);
  if (stepIds.some((id, index) => id !== evidence.snapshots[index]?.stepId)) return null;
  const { episodeId } = program;
  const projection: Omit<WhiteboardPdfExport, 'exportDigest'> = {
    formatVersion: 1,
    stageId,
    sceneId,
    episodeId,
    runtimeSha256,
    stepIds,
    episodes,
  };
  return {
    ...projection,
    exportDigest: sha256Hex(canonicalJson({ ...projection, stageRevision })),
  };
}

/** Compare the mutations that can change geometry or visibility in the export. */
function boardMutations(ops: readonly WhiteboardBridgeOp[], ids: ReadonlySet<string>) {
  return ops.flatMap(({ cue: _cue, ...op }) => {
    if (op.op === 'transform' && ids.has(op.target)) return [canonicalJson(op)];
    if (op.op === 'erase' && 'ids' in op) {
      const visible = op.ids.filter((id) => ids.has(id));
      if (visible.length) return [canonicalJson(visible)];
    }
    return [];
  });
}

/** Reuse the canonical step-end state; authorize each exported object against DL01. */
export function authorizedWhiteboardStateExport({
  stageId,
  sceneId,
  scenes,
  runtimeSha256,
  programs,
}: StateExportInput): WhiteboardStateExport | null {
  const program = programs.get(sceneId);
  const stepId = program?.steps.at(-1)?.id;
  if (!program || !stepId) return null;

  const scene = scenes.find(({ id }) => id === sceneId);
  if (!scene) return null;
  const evidence = currentWhiteboardRenderedEvidence(stageId, scene, scenes, runtimeSha256);
  if (!evidence) return null;
  const input = whiteboardEvidenceInput(stageId, sceneId, scenes, runtimeSha256);
  if (!input) return null;
  const snapshot = evidence.snapshots[program.steps.length - 1];
  if (snapshot?.stepId !== stepId) return null;

  const drawn = new Map(snapshot.objects.map((object) => [object.id, object]));
  if (drawn.size !== snapshot.objects.length) return null;
  const exportable = new Set<string>();
  for (const { id } of input.prefix) {
    for (const step of programs.get(id)?.steps ?? []) {
      for (const op of step.ops) {
        if ('id' in op && op.op !== 'image' && op.op !== 'widget') exportable.add(op.id);
      }
    }
  }
  const widgetNamespaces = new Set(exportable);
  for (const id of exportable) {
    for (let dot = id.indexOf('.', 1); dot !== -1; dot = id.indexOf('.', dot + 1)) {
      widgetNamespaces.add(id.slice(0, dot));
    }
  }
  const allowed = new Map<string, WhiteboardBoardStateObject>();
  let atStep = 0;
  for (const { id, content } of input.prefix) {
    const projected = programs.get(id);
    const authored = content.program.steps;
    if (
      !projected ||
      projected.episodeId !== content.program.episodeId ||
      (id !== sceneId && projected.steps.length !== authored.length) ||
      projected.steps.some((step, index) => step.id !== authored[index]?.id)
    ) {
      return null;
    }
    for (const [index, step] of projected.steps.entries()) {
      atStep += 1;
      const rawOps = authored[index]!.ops;
      const mutations = boardMutations(rawOps, exportable);
      const permittedMutations = boardMutations(step.ops, exportable);
      if (
        mutations.length !== permittedMutations.length ||
        mutations.some((mutation, index) => mutation !== permittedMutations[index]) ||
        rawOps.some(
          (op) =>
            (op.op === 'image' && exportable.has(op.id)) ||
            (op.op === 'widget' && widgetNamespaces.has(op.id)),
        )
      ) {
        // The stored capture may reflect changes absent from the authorized replay.
        return null;
      }
      const occurrences = new Set<string>();
      for (const op of step.ops) {
        if (op.op === 'erase' && 'all' in op) allowed.clear();
        if (op.op === 'erase' && 'ids' in op) {
          for (const id of op.ids) allowed.delete(id);
        }
        if (op.op === 'transform' && op.kind !== 'geometric') {
          const target = allowed.get(op.target);
          if (target) {
            target.type = op.latex === undefined ? 'write' : 'equation';
            target.text = op.latex ?? op.text;
          }
        }
        if (!('id' in op) || op.op === 'image' || op.op === 'widget') continue;
        if (drawn.get(op.id)?.step !== atStep) continue;
        if (occurrences.has(op.id)) return null;
        occurrences.add(op.id);
        if (op.op === 'mark') {
          if (op.persistence === 'persistent')
            allowed.set(op.id, { id: op.id, type: 'mark', step: atStep, color: 'red' });
          continue;
        }
        const text = op.op === 'write' ? op.text : op.op === 'equation' ? op.latex : undefined;
        allowed.set(op.id, {
          id: op.id,
          type: op.op,
          step: atStep,
          color: op.color ?? 'ink',
          ...(op.groupId !== undefined ? { groupId: op.groupId } : {}),
          ...(text !== undefined ? { text } : {}),
        });
      }
    }
  }

  // Only the measured bounds come from evidence; copy and identifiers come from the
  // released program. Never return the capture, widget state, lint, or rendered SVG.
  const objects = snapshot.objects.flatMap(({ id, type, step, bbox }) => {
    const object = allowed.get(id);
    if (
      !object ||
      type !== object.type ||
      step !== object.step ||
      bbox?.length !== 4 ||
      !bbox.every(Number.isFinite)
    ) {
      return [];
    }
    return [{ ...object, bbox }];
  });
  return {
    formatVersion: 1,
    episodeId: program.episodeId,
    stepId,
    atStep,
    midStep: false,
    objects,
  };
}
