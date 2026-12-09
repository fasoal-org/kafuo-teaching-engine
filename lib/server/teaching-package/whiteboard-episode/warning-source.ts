import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import type { WarningContext } from '@/lib/server/teaching-package/gate-warning-sources';
import {
  boardRenderScopeDigest,
  slideScopeDigest,
  type GateWarning,
} from '@/lib/server/teaching-package/gate-warnings';
import { scenePlayPositions } from '@/lib/server/teaching-package/scene-position';
import {
  whiteboardEvidenceInput,
  whiteboardEvidenceRuntimeHash,
} from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';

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
  const runtimeSha256 = await whiteboardEvidenceRuntimeHash();
  const positions = scenePlayPositions(scenes);
  const warnings: GateWarning[] = [];
  for (const scene of native) {
    const input = whiteboardEvidenceInput(stageId, scene.id, scenes, runtimeSha256);
    const record = scene.visualValidation?.whiteboardEpisode;
    const current =
      record?.inputDigest === input?.inputDigest && record?.runtimeSha256 === runtimeSha256
        ? record
        : null;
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
        : `Open the authoring preview of whiteboard episode ${position} ("${title}") to capture current rendered evidence.`,
      params: { position, title, codes: codes.join(',') },
      scenes: [{ id: scene.id, position, title: scene.title ?? null }],
      accepterRole: context.gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: true,
    });
  }
  return warnings;
}
