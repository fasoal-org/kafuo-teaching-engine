import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { AppScene } from '@/lib/types/stage';
import { citedContentUnitIds } from '../content-unit-coverage';
import { boardSourceDigest, type GateWarning, type WarningGate } from '../gate-warnings';
import { scenePlayPositions } from '../scene-position';

// Derive warnings from the current document and the original approved manifest.
// A correction-screen ignore is never a teacher acceptance.
export function boardSourceWarnings(
  gate: WarningGate,
  scenes: readonly AppScene[],
  plan: AppDocumentOutline,
  mixedBoardIds: readonly string[],
): GateWarning[] {
  const positions = scenePlayPositions(scenes);
  const outlines = new Map(plan.outlines.map((entry) => [entry.id, entry]));
  const manifest = new Map((plan.sourceVisuals ?? []).map((entry) => [entry.id, entry]));
  const mixed = new Set(mixedBoardIds);
  const warnings: GateWarning[] = [];
  for (const scene of scenes) {
    if (scene.type !== 'whiteboard-episode') continue;
    const entry = scene.outlineId ? outlines.get(scene.outlineId) : undefined;
    const position = positions.get(scene.id) ?? 1;
    const title = scene.title || entry?.title || '';
    const units = [...new Set(citedContentUnitIds(scene, plan))].sort();
    const figures = [...new Set(entry?.sourceFigureIds ?? [])].sort();
    const evidence = {
      units,
      figures: figures.map((id) => [id, manifest.get(id)?.sha256 ?? null]),
      position,
      stage: scene.teachingStage ?? entry?.teachingStage ?? null,
    };
    const common = {
      gate,
      ...(gate === 'submit' && { fixActions: [{ id: 'edit', kind: 'edit_board_source' }] }),
      scenes: [{ id: scene.id, position, title }],
      accepterRole: gate === 'submit' ? ('teacher' as const) : ('reviewer' as const),
      reasonRequired: false,
    };
    if (mixed.has(scene.id)) {
      warnings.push({
        ...common,
        code: 'SLIDE_OUT_OF_BOOK_ORDER',
        messageKey: 'teachingPackage.warnings.mixedBoardParts',
        message: `Scene ${position} combines material from different lesson objectives. Check whether the connection is intentional.`,
        params: { position, title },
        scope: {
          kind: 'slides',
          sceneIds: [scene.id],
          unitIds: [],
          key: 'mixed-board-parts',
          digest: boardSourceDigest(scene, evidence),
        },
      });
    }
    for (const id of figures) {
      const figure = manifest.get(id);
      if (!figure) {
        warnings.push({
          ...common,
          code: 'WB_REVIEW_IMAGE',
          messageKey: 'teachingPackage.warnings.boardMissingImage',
          message: 'الصورة المشار إليها مش موجودة في صور الدرس المعتمدة. راجع المشهد من غيرها.',
          params: { position, title },
          scope: {
            kind: 'slides', sceneIds: [scene.id], unitIds: [], key: id,
            digest: boardSourceDigest(scene, { ...evidence, id }),
          },
        });
        continue;
      }
      if (
        !figure?.sourceContentUnitIds?.length ||
        figure.sourceContentUnitIds.some((unit) => units.includes(unit))
      )
        continue;
      const owners = [...figure.sourceContentUnitIds].sort();
      const label = figure.figureLabel || id;
      warnings.push({
        ...common,
        code: 'WHITEBOARD_FIGURE_UNIT_MISMATCH',
        messageKey: 'teachingPackage.warnings.boardFigureUnit',
        message: `Figure ${label} in scene ${position} comes from another part of this lesson. Check it against the explanation.`,
        params: { position, title, figure: label },
        scope: {
          kind: 'slides',
          sceneIds: [scene.id],
          unitIds: [],
          key: id,
          digest: boardSourceDigest(scene, { ...evidence, id, owners, sha256: figure.sha256 }),
        },
      });
    }
  }
  return warnings;
}
