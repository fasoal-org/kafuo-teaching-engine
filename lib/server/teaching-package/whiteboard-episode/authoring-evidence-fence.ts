import type { Queryable } from '@openmaic/storage/document/pg';

import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { SceneWhiteboardRenderedEvidence } from '@/lib/types/stage';

interface FenceOperation {
  stageId?: string;
  mode: string;
  scope?: string;
  sceneId?: string;
  lookup?: true;
}

type EvidenceRow = {
  id: string;
  evidence: SceneWhiteboardRenderedEvidence | null;
  content: unknown;
};

const EVIDENCE_PATH = '{visualValidation,whiteboardEpisode}';

async function storedEvidence(
  queryable: Queryable,
  stageId: string,
  sceneId: string | undefined,
  previouslyHeld: readonly string[],
): Promise<EvidenceRow[]> {
  const { rows } = await queryable.query<EvidenceRow>(
    `SELECT id, data#>'${EVIDENCE_PATH}' AS evidence, data->'content' AS content
       FROM document_scenes WHERE stage_id = $1 AND ($2::text IS NULL OR id = $2)
       AND (data#>'${EVIDENCE_PATH}' IS NOT NULL OR id = ANY($3::text[]))`,
    [stageId, sceneId ?? null, previouslyHeld],
  );
  return rows;
}

/**
 * Ordinary authoring saves may carry an old client copy of the Scene. Only the
 * server preimage can supply evidence, and only while its own content is unchanged.
 * A later episode's evidence also verifies the live predecessor prefix when read.
 * Compose after other visual validation and ahead of resulting revision/event reads.
 */
export function whiteboardEvidenceAuthoringFence() {
  const preimages = new WeakMap<Queryable, Map<string, EvidenceRow>>();
  return async (queryable: Queryable, operation: FenceOperation, phase: 'before' | 'after') => {
    const { stageId, mode, sceneId, scope, lookup } = operation;
    if (
      !stageId ||
      lookup ||
      scope === 'library' ||
      (mode !== 'create' && (mode !== 'mutate' || !sceneId))
    ) {
      return;
    }
    if (phase === 'before') {
      const rows = await storedEvidence(queryable, stageId, sceneId, []);
      preimages.set(queryable, new Map(rows.map((row) => [row.id, row])));
      return;
    }
    const preimage = preimages.get(queryable);
    if (!preimage) return;
    preimages.delete(queryable);
    const written = await storedEvidence(queryable, stageId, sceneId, [...preimage.keys()]);
    for (const row of written) {
      const before = preimage.get(row.id);
      const keep =
        before?.evidence && canonicalJson(before.content) === canonicalJson(row.content)
          ? before.evidence
          : null;
      if (canonicalJson(row.evidence) === canonicalJson(keep)) continue;
      if (keep === null) {
        await queryable.query(
          `UPDATE document_scenes SET data = CASE
             WHEN (data->'visualValidation') - 'whiteboardEpisode' = '{}'::jsonb
             THEN data - 'visualValidation'
             ELSE data #- '${EVIDENCE_PATH}' END WHERE stage_id = $1 AND id = $2`,
          [stageId, row.id],
        );
      } else {
        await queryable.query(
          `UPDATE document_scenes SET data = jsonb_set(
             data, '{visualValidation}', (CASE WHEN jsonb_typeof(data->'visualValidation') = 'object' THEN data->'visualValidation' ELSE '{}'::jsonb END) ||
               jsonb_build_object('whiteboardEpisode', $3::jsonb)
           ) WHERE stage_id = $1 AND id = $2`,
          [stageId, row.id, JSON.stringify(keep)],
        );
      }
    }
  };
}
